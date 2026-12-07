<script setup lang="ts">
/**
 * GlassSwitchExact — 官网 `controls/Switch.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整保留原版 iOS 舒展比例、物理常数与全部交互动词：
 * - 设计单位：TRACK = 137 × 60，KNOB = 81 × 51，PAD = 4.5，heights = { sm: 22, md: 28, lg: 36 }
 * - 静止纯白旋钮（#ffffff / #e9ebef），按下 / 拨动 / 轻甩（FLICK = 0.11px/ms）瞬间鼓胀 1.55×
 *   化作清透折射液态玻璃透镜滑过彩色导轨；
 * - 直连 `vendor/controls/glass/runtime.ts`（共享 1 个 WebGL2 Context，零 Three.js），
 *   接入 `acquireGlassTestLab()` 摆脱主题门控，并实时联动全局 `opticsConfig`。
 */
import { computed, onBeforeUnmount, onMounted, useId, useTemplateRef, watch } from 'vue'
import { drawTrack, scaleOptics } from '@/lib/liquidGlass/vendor/controls/glass/draw'
import { PRESS, pressedLens, saturate, sliderOptics, stepSpring, type Spring } from '@/lib/liquidGlass/vendor/controls/glass/physics'
import { getGlassRuntime, type GlassViewHandle, type GlassViewSpec } from '@/lib/liquidGlass/vendor/controls/glass/runtime'
import { acquireGlassTestLab, releaseGlassTestLab } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    label?: string
    description?: string
    /** 显式指定亮/暗视觉上下文，对齐官网 `data-theme`。 */
    appearance?: 'light' | 'dark'
    /** 开启态轨道主题色（hex / rgb）。 */
    color?: string
    size?: 'sm' | 'md' | 'lg'
    labelSide?: 'left' | 'right'
    disabled?: boolean
    /** 按下透镜相对静止旋钮的放大倍率（官网默认 1.55）。 */
    lensScale?: number
    /** 旋钮归位弹跳度（官网默认 0.3）。 */
    knobBounce?: number
    /** 可选局部光学覆盖，缺省跟随全局 glassOptics。 */
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    appearance: 'light',
    size: 'md',
    labelSide: 'right',
    disabled: false,
    lensScale: 1.55,
    knobBounce: 0.3,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

// 1:1 官网 Switch.tsx 设计单位与交互常量
const TRACK = { w: 137, h: 60 }
const KNOB = { w: 81, h: 51 }
const PAD = (TRACK.h - KNOB.h) / 2
const MARGIN = { x: 60, top: 50, bottom: 130 }
const HEIGHTS = { sm: 22, md: 28, lg: 36 } as const
const FLICK = { speed: 0.11, window: 80 }

const switchId = useId()
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')

const unit = computed(() => HEIGHTS[props.size] / TRACK.h)
const trackW = computed(() => TRACK.w * unit.value)
const trackH = computed(() => TRACK.h * unit.value)
const canvasW = computed(() => (TRACK.w + MARGIN.x * 2) * unit.value)
const canvasH = computed(() => (TRACK.h + MARGIN.top + MARGIN.bottom) * unit.value)
const travel = TRACK.w - KNOB.w - PAD * 2

const sim = {
  pos: { x: props.modelValue ? 1 : 0, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  pressed: false,
  dragPos: null as number | null,
}

let drag: { id: number; startX: number; startPos: number; moved: boolean; trail: { x: number; t: number }[] } | null = null
let handle: GlassViewHandle | null = null
let disposed = false
let labAcquired = false

function buildSpec(): GlassViewSpec {
  const u = unit.value
  const w = trackW.value
  const h = trackH.value
  return {
    width: canvasW.value,
    height: canvasH.value,
    unit: u,
    cursorLight: true,
    step(dt, reduced) {
      const target = sim.dragPos ?? (props.modelValue ? 1 : 0)
      if (reduced) {
        sim.pos = { x: target, v: 0 }
        sim.press = { x: sim.pressed ? 1 : 0, v: 0 }
        return false
      }
      // 旋钮横跨轨道时鼓胀为清透玻璃透镜，落位后平滑收敛
      const travelling = sim.dragPos === null && Math.abs(sim.pos.x - target) > 0.08
      const a =
        sim.dragPos !== null
          ? stepSpring(sim.pos, target, 40, 1, dt)
          : stepSpring(sim.pos, target, 15, 1 - props.knobBounce, dt)
      const b = stepSpring(sim.press, sim.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
      return a || b
    },
    draw(bg, _fg, tokens) {
      drawTrack(bg, {
        x: MARGIN.x * u,
        y: (MARGIN.top + TRACK.h / 2) * u,
        length: w,
        height: h,
        fillEnd: (MARGIN.x + TRACK.w) * u,
        track: tokens.track,
        accent: props.color ?? tokens.accent,
        fillOpacity: saturate(sim.pos.x),
      })
      const cfg = resolveGlassOptics(props.optics)
      const k = (KNOB.h * props.lensScale) / 120
      const base = scaleOptics(sliderOptics, k)
      const o = {
        ...base,
        refraction: cfg.refract * 1.3,
        dispersion: cfg.dispersion,
        magnification: cfg.magnify * 0.65,
        bevelWidth: base.bevelWidth * (cfg.bevel / 54),
        rimIntensity: base.rimIntensity * cfg.specular,
        topReflection: base.topReflection * cfg.specular,
        causticStrength: base.causticStrength * cfg.caustic,
        blurCenter: base.blurCenter + cfg.frost * 2.4,
        blurEdge: base.blurEdge + cfg.frost * 2.8,
        cornerRadius: 999,
      }
      const lens = pressedLens(sim.press.x, KNOB, { w: KNOB.w * props.lensScale, h: KNOB.h * props.lensScale }, 1, o)
      return {
        ...lens,
        x: MARGIN.x + PAD + KNOB.w / 2 + sim.pos.x * travel,
        y: MARGIN.top + TRACK.h / 2,
        stretchX: 1,
        stretchY: 1,
        shiftX: 0,
        // 静止旋钮在浅深两种主题下均保持纯白胶囊
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  }
}

function setChecked(next: boolean) {
  if (next !== props.modelValue) {
    emit('update:modelValue', next)
  }
  handle?.invalidate()
}

function localX(e: PointerEvent) {
  return e.clientX - (e.currentTarget as HTMLElement).getBoundingClientRect().left
}

function onPointerDown(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || drag) return
  try {
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  } catch {
    // 合成指针事件无 capture 时安全忽略
  }
  sim.pressed = true
  const x = localX(e)
  drag = { id: e.pointerId, startX: x, startPos: props.modelValue ? 1 : 0, moved: false, trail: [{ x, t: e.timeStamp }] }
  handle?.invalidate()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const x = localX(e)
  drag.trail.push({ x, t: e.timeStamp })
  while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > FLICK.window) drag.trail.shift()
  const dx = x - drag.startX
  if (!drag.moved && Math.abs(dx) < 3) return
  drag.moved = true
  sim.dragPos = saturate(drag.startPos + dx / (travel * unit.value))
  handle?.invalidate()
}

function onPointerUp(e: PointerEvent) {
  if (drag && e.pointerId !== drag.id) return
  const d = drag
  drag = null
  sim.pressed = false
  if (!d) {
    handle?.invalidate()
    return
  }
  if (e.type === 'pointercancel') {
    sim.dragPos = null
    handle?.invalidate()
    return
  }
  const first = d.trail[0]
  const span = e.timeStamp - first.t
  const speed = span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0
  const next = !d.moved ? !props.modelValue : Math.abs(speed) >= FLICK.speed ? speed > 0 : (sim.dragPos ?? 0) > 0.5
  sim.dragPos = null
  setChecked(next)
}

function onKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    setChecked(!props.modelValue)
  }
}

function onLabelClick() {
  if (!props.disabled) setChecked(!props.modelValue)
}

function invalidate() {
  handle?.invalidate()
}

defineExpose({ invalidate })

onMounted(() => {
  const canvas = canvasRef.value
  if (!canvas) return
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
      console.warn('[GlassSwitchExact] WebGL2 runtime 不可用', err)
    })
})

onBeforeUnmount(() => {
  disposed = true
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
    () => props.lensScale,
    () => props.knobBounce,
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
  <div
    :data-theme="appearance"
    class="gs-wrap"
    :class="[`is-${appearance}`, { 'is-reverse': labelSide === 'left', 'is-disabled': disabled }]"
  >
    <button
      :id="switchId"
      type="button"
      role="switch"
      :aria-checked="modelValue"
      :aria-label="label || '开关'"
      :disabled="disabled"
      class="gs-control"
      :style="{ width: `${trackW}px`, height: `${trackH}px` }"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKeydown"
    >
      <canvas
        ref="canvas"
        aria-hidden="true"
        class="gs-canvas"
        :style="{
          left: `${-MARGIN.x * unit}px`,
          top: `${-MARGIN.top * unit}px`,
          width: `${canvasW}px`,
          height: `${canvasH}px`,
        }"
      />
    </button>
    <label v-if="label" :for="switchId" class="gs-label" @click.prevent="onLabelClick">
      <span class="gs-label-main">{{ label }}</span>
      <span v-if="description" class="gs-label-desc">{{ description }}</span>
    </label>
  </div>
</template>

<style scoped>
.gs-wrap {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.gs-wrap.is-reverse {
  flex-direction: row-reverse;
}

.gs-wrap.is-disabled {
  opacity: 0.45;
}

.gs-control {
  position: relative;
  flex-shrink: 0;
  border: 0;
  padding: 0;
  border-radius: 9999px;
  background: transparent;
  cursor: pointer;
  touch-action: none;
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.gs-control:disabled {
  cursor: not-allowed;
}

.gs-control:focus-visible {
  outline: 2px solid #3291ff;
  outline-offset: 2px;
}

.gs-canvas {
  position: absolute;
  max-width: none;
  pointer-events: none;
}

.gs-label {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 1px;
  cursor: pointer;
  user-select: none;
}

.gs-label-main {
  font-size: 13px;
  font-weight: 550;
  line-height: 1.25;
  color: #171717;
}

.gs-wrap.is-dark .gs-label-main {
  color: #ffffff;
}

.gs-label-desc {
  font-size: 11.5px;
  color: #737373;
}

.gs-wrap.is-dark .gs-label-desc {
  color: #a3a3a3;
}
</style>
