<script setup lang="ts">
/**
 * GlassSliderExact — 官网 `controls/RangeSlider.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整保留原版舒展比例、物理常数与流体拉伸交互：
 * - 设计单位：TRACK = 32，LENS = 245 × 120，REST = 132 × 68，PRESS_LEAD = 22，
 *   trackHeights = { sm: 8, md: 12, lg: 18, xl: 26 }
 * - 按下 / 拖动瞬间张开广角清透透镜折射彩色进度条，带拖动速度流体拉伸（stretchX / stretchY / shiftX）
 *   与松手弹簧回弹；
 * - 直连 `vendor/controls/glass/runtime.ts`（共享 1 个 WebGL2 Context，零 Three.js），
 *   接入 `acquireGlassTestLab()` 摆脱主题门控，并实时联动全局 `opticsConfig`。
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import { drawTrack } from '@/lib/liquidGlass/vendor/controls/glass/draw'
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from '@/lib/liquidGlass/vendor/controls/glass/physics'
import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from '@/lib/liquidGlass/vendor/controls/glass/runtime'
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'

const props = withDefaults(
  defineProps<{
    modelValue: number
    min?: number
    max?: number
    step?: number
    label?: string
    /** 显式指定亮/暗视觉上下文，对齐官网 `data-theme`。 */
    appearance?: 'light' | 'dark'
    /** 进度条填充色（hex / rgb）。 */
    color?: string
    size?: 'sm' | 'md' | 'lg' | 'xl'
    startIcon?: IconName
    endIcon?: IconName
    showValue?: boolean
    /** 静止态磨砂度：1 = 原版纯白胶囊，0 = 常驻清透玻璃。 */
    restFrost?: number
    motionStretch?: number
    motionSmoothing?: number
    pressSpeed?: number
    pressBounce?: number
    /** 可选局部光学覆盖，缺省跟随全局 glassOptics。 */
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    min: 0,
    max: 100,
    step: 1,
    appearance: 'light',
    size: 'md',
    showValue: true,
    restFrost: 1,
    motionStretch: 3,
    motionSmoothing: 30,
    pressSpeed: PRESS.omega,
    pressBounce: 1 - PRESS.zeta,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
}>()

// 1:1 官网 RangeSlider.tsx 设计单位
const TRACK = 32
const LENS = { w: 245, h: 120 }
const REST = { w: 132, h: 68 }
const PRESS_LEAD = 22
const MARGIN = { x: 80, top: 80, bottom: 220 }
const TRACK_HEIGHTS = { sm: 8, md: 12, lg: 18, xl: 26 } as const

const areaRef = useTemplateRef<HTMLDivElement>('area')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const areaW = shallowRef(260)

const unit = computed(() => TRACK_HEIGHTS[props.size] / TRACK)
const lengthUnits = computed(() => Math.max(areaW.value / unit.value, 1))
const areaH = computed(() => REST.h * unit.value + 8)
const fraction = computed(() =>
  props.max > props.min ? saturate((props.modelValue - props.min) / (props.max - props.min)) : 0,
)
const iconSize = computed(() => Math.max(14, TRACK_HEIGHTS[props.size] + 4))

const sim = {
  value: { x: fraction.value, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  stretch: 0,
  pressed: false,
}

let drag: { id: number; startX: number; startFraction: number; before: number; moved: boolean } | null = null
let handle: GlassViewHandle | null = null
let ro: ResizeObserver | null = null
let disposed = false
let labAcquired = false

function buildOptics() {
  const cfg = resolveGlassOptics(props.optics)
  return {
    ...sliderOptics,
    refraction: cfg.refract * 1.45,
    dispersion: cfg.dispersion,
    magnification: cfg.magnify,
    bevelWidth: sliderOptics.bevelWidth * (cfg.bevel / 54),
    rimIntensity: sliderOptics.rimIntensity * cfg.specular,
    topReflection: sliderOptics.topReflection * cfg.specular,
    causticStrength: sliderOptics.causticStrength * cfg.caustic,
    blurCenter: sliderOptics.blurCenter + cfg.frost * 2.4,
    blurEdge: sliderOptics.blurEdge + cfg.frost * 2.8,
  }
}

function glassCenter() {
  const opt = buildOptics()
  const lens = pressedLens(sim.press.x, REST, LENS, props.restFrost, opt)
  const pc = saturate(sim.press.x)
  const inset = lens.hx * (1 - 0.44 * pc)
  const len = lengthUnits.value
  return { lens, x: Math.min(len - inset, Math.max(inset, sim.value.x * len - PRESS_LEAD * pc)) }
}

function buildSpec(): GlassViewSpec {
  const u = unit.value
  const w = areaW.value
  const len = lengthUnits.value
  return {
    width: w + MARGIN.x * 2 * u,
    height: (MARGIN.top + MARGIN.bottom) * u,
    unit: u,
    cursorLight: true,
    step(dt, reduced) {
      const pressTarget = sim.pressed ? 1 : 0
      const targetFrac = fraction.value
      if (reduced) {
        sim.value = { x: targetFrac, v: 0 }
        sim.press = { x: pressTarget, v: 0 }
        sim.stretch = 0
        return false
      }
      const moving = stepSpring(sim.value, targetFrac, Math.max(props.motionSmoothing, 0.01), 1, dt)
      // 拖动速度驱动流体拉伸与挤压
      const speed = sim.value.v * len
      const stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * props.motionStretch))
      sim.stretch += (stretch - sim.stretch) * Math.min(1, dt * 18)
      const zeta = Math.min(1, Math.max(0.05, 1 - props.pressBounce))
      const pressing = stepSpring(sim.press, pressTarget, Math.max(props.pressSpeed, 0.01), zeta, dt)
      return moving || pressing || Math.abs(sim.stretch) > 1e-4
    },
    draw(bg, _fg, tokens) {
      drawTrack(bg, {
        x: MARGIN.x * u,
        y: MARGIN.top * u,
        length: w,
        height: TRACK * u,
        fillEnd: (MARGIN.x + sim.value.x * len) * u,
        track: tokens.track,
        accent: props.color ?? tokens.accent,
      })
      const { lens, x } = glassCenter()
      return {
        ...lens,
        x: MARGIN.x + x,
        y: MARGIN.top,
        stretchX: 1 + Math.abs(sim.stretch),
        stretchY: 1 - Math.abs(sim.stretch) * 0.45,
        shiftX: sim.stretch * -60,
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  }
}

function setValue(next: number) {
  const clamped = Math.min(props.max, Math.max(props.min, next))
  if (clamped !== props.modelValue) {
    emit('update:modelValue', clamped)
  }
  handle?.invalidate()
}

function setFraction(f: number) {
  const raw = props.min + saturate(f) * (props.max - props.min)
  setValue(Math.round(raw / props.step) * props.step)
}

function localX(e: PointerEvent) {
  return e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left
}

function onPointerDown(e: PointerEvent) {
  if (e.button !== 0 || drag || areaW.value <= 1) return
  try {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  } catch {
    // 合成事件安全忽略
  }
  sim.pressed = true
  const x = localX(e)
  const { lens, x: gx } = glassCenter()
  let start = fraction.value
  // 点在轨道非拇指区域时直接跳至点击位置，再相对拖动
  if (Math.abs(x / unit.value - gx) > lens.hx + 8) {
    start = x / areaW.value
    setFraction(start)
  }
  drag = { id: e.pointerId, startX: x, startFraction: start, before: props.modelValue, moved: false }
  handle?.invalidate()
  e.preventDefault()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id || areaW.value <= 1) return
  const dx = localX(e) - drag.startX
  if (Math.abs(dx) > 3) drag.moved = true
  setFraction(drag.startFraction + dx / areaW.value)
}

function onPointerUp(e: PointerEvent) {
  if (drag && e.pointerId !== drag.id) return
  if (drag && e.type === 'pointercancel' && !drag.moved) setValue(drag.before)
  drag = null
  sim.pressed = false
  handle?.invalidate()
}

function onKeydown(e: KeyboardEvent) {
  const large = Math.max(props.step, (props.max - props.min) / 10)
  let delta = 0
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') delta = props.step
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') delta = -props.step
  else if (e.key === 'PageUp') delta = large
  else if (e.key === 'PageDown') delta = -large
  else if (e.key === 'Home') {
    e.preventDefault()
    setValue(props.min)
    return
  } else if (e.key === 'End') {
    e.preventDefault()
    setValue(props.max)
    return
  } else {
    return
  }
  e.preventDefault()
  setValue(props.modelValue + delta)
}

function invalidate() {
  handle?.invalidate()
}

defineExpose({ invalidate })

onMounted(() => {
  const area = areaRef.value
  const canvas = canvasRef.value
  if (!area || !canvas) return
  const syncSize = () => {
    const nextW = area.offsetWidth
    if (nextW > 0 && nextW !== areaW.value) {
      areaW.value = nextW
      handle?.invalidate()
    }
  }
  syncSize()
  ro = new ResizeObserver(syncSize)
  ro.observe(area)

  disposed = false
  acquireGlassTestLab()
  labAcquired = true
  void getGlassRuntime()
    .then((runtime) => runtime.createView(canvas, buildSpec))
    .then((view) => {
      if (disposed) {
        view.dispose()
      } else {
        handle = view
        view.invalidate()
      }
    })
    .catch((err) => {
      console.warn('[GlassSliderExact] WebGL2 runtime 不可用', err)
    })
})

onBeforeUnmount(() => {
  disposed = true
  ro?.disconnect()
  ro = null
  if (handle) {
    handle.dispose()
    handle = null
  }
  if (labAcquired) {
    labAcquired = false
    releaseGlassTestLab()
  }
})

watch(
  [
    () => props.modelValue,
    () => props.appearance,
    () => props.color,
    () => props.size,
    () => props.restFrost,
    () => props.optics,
    () => ({ ...glassOptics }),
  ],
  () => {
    handle?.invalidate()
  },
  { deep: true },
)
</script>

<template>
  <div :data-theme="appearance" class="gsl-field" :class="`is-${appearance}`">
    <div v-if="label || showValue" class="gsl-head">
      <span class="gsl-label">{{ label }}</span>
      <span v-if="showValue" class="gsl-value">{{ Math.round(modelValue) }}</span>
    </div>
    <div class="gsl-row">
      <span v-if="startIcon" class="gsl-icon">
        <Icon :name="startIcon" :size="iconSize" :stroke="1.9" />
      </span>
      <div
        ref="area"
        role="slider"
        tabindex="0"
        :aria-label="label || '滑块'"
        :aria-valuemin="min"
        :aria-valuemax="max"
        :aria-valuenow="Math.round(modelValue)"
        class="gsl-track"
        :style="{ height: `${areaH}px` }"
        @pointerdown="onPointerDown"
        @pointermove="onPointerMove"
        @pointerup="onPointerUp"
        @pointercancel="onPointerUp"
        @keydown="onKeydown"
      >
        <canvas
          ref="canvas"
          aria-hidden="true"
          class="gsl-canvas"
          :style="{
            left: `${-MARGIN.x * unit}px`,
            top: `${areaH / 2 - MARGIN.top * unit}px`,
            width: `${areaW + MARGIN.x * 2 * unit}px`,
            height: `${(MARGIN.top + MARGIN.bottom) * unit}px`,
          }"
        />
      </div>
      <span v-if="endIcon" class="gsl-icon">
        <Icon :name="endIcon" :size="iconSize" :stroke="1.9" />
      </span>
    </div>
  </div>
</template>

<style scoped>
.gsl-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  max-width: 360px;
}

.gsl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  font-size: 13px;
  font-weight: 550;
}

.gsl-label {
  color: #171717;
}

.gsl-field.is-dark .gsl-label {
  color: #ffffff;
}

.gsl-value {
  font-variant-numeric: tabular-nums;
  color: #737373;
}

.gsl-field.is-dark .gsl-value {
  color: #a3a3a3;
}

.gsl-row {
  display: flex;
  align-items: center;
  gap: 14px;
  color: #737373;
}

.gsl-field.is-dark .gsl-row {
  color: #a3a3a3;
}

.gsl-icon {
  position: relative;
  z-index: 10;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.gsl-track {
  position: relative;
  flex: 1;
  min-width: 120px;
  border-radius: 9999px;
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.gsl-track:active {
  cursor: grabbing;
}

.gsl-track:focus-visible {
  outline: 2px solid #3291ff;
  outline-offset: 4px;
}

.gsl-canvas {
  position: absolute;
  max-width: none;
  pointer-events: none;
}
</style>
