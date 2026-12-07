<script setup lang="ts">
/**
 * LiquidGlassSlider — 流晶主题主角机关 #3（Slide 广角流体推子）
 *
 * 直连 `controls/glass/runtime.ts`（零 DOM 快照、零 Three.js）：
 * - 平时呈现极简纯白胶囊；
 * - 按住拖动瞬间张开为广角透镜实时折弯下方彩色进度条，并随拖动速度产生流体拉伸，松手弹簧回弹；
 * - 完整支持指针点击定位、拖拽、键盘微调（方向键 / PageUp / PageDown / Home / End）与无障碍 role="slider"。
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { drawTrack } from '@/lib/liquidGlass/vendor/controls/glass/draw'
import {
  PRESS,
  pressedLens,
  saturate,
  sliderOptics,
  stepSpring,
  type Spring,
} from '@/lib/liquidGlass/vendor/controls/glass/physics'
import {
  useCrystalThemeActive,
  useGlassControlCanvas,
  useGlassReducedMotion,
} from '@/lib/liquidGlass/useGlassHost'
import { glassOptics, resolveGlassOptics, type GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'

const props = withDefaults(
  defineProps<{
    modelValue: number
    min?: number
    max?: number
    step?: number
    disabled?: boolean
    ariaLabel?: string
    ariaValuetext?: string
    color?: string
    size?: 'sm' | 'md'
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    min: 0,
    max: 100,
    step: 1,
    disabled: false,
    size: 'sm',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: number]
  input: [value: number]
  change: [value: number]
}>()

// 对齐试验台原味 RangeSlider 舒展比例与广角透镜折射
const TRACK = 32
const LENS = { w: 245, h: 120 }
const REST = { w: 132, h: 68 }
const PRESS_LEAD = 22
const MARGIN = { x: 70, top: 68, bottom: 150 }
const TRACK_HEIGHTS = { sm: 10, md: 12 } as const

const trackEl = useTemplateRef<HTMLDivElement>('track')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const areaW = shallowRef(140)
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const webglFailed = shallowRef(false)
const useCanvas = computed(() => isCrystal.value && !webglFailed.value)

const unit = computed(() => TRACK_HEIGHTS[props.size] / TRACK)
const areaH = computed(() => Math.max(20, Math.round(REST.h * unit.value + 8)))
const lengthUnits = computed(() => Math.max(areaW.value / unit.value, 1))
const fraction = computed(() => (props.max > props.min ? saturate((props.modelValue - props.min) / (props.max - props.min)) : 0))

const canvasStyle = computed(() => {
  const u = unit.value
  return {
    left: `${-MARGIN.x * u}px`,
    top: `${areaH.value / 2 - MARGIN.top * u}px`,
    width: `${areaW.value + MARGIN.x * 2 * u}px`,
    height: `${(MARGIN.top + MARGIN.bottom) * u}px`,
  }
})

function buildSliderOptics() {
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

const sim = {
  value: { x: fraction.value, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  stretch: 0,
  pressed: false,
}

let drag: { id: number; startX: number; startFraction: number; before: number; moved: boolean } | null = null
let ro: ResizeObserver | null = null

function glassCenter() {
  const lens = pressedLens(sim.press.x, REST, LENS, 1, buildSliderOptics())
  const pc = saturate(sim.press.x)
  const inset = lens.hx * (1 - 0.44 * pc)
  const len = lengthUnits.value
  return {
    lens,
    x: Math.min(len - inset, Math.max(inset, sim.value.x * len - PRESS_LEAD * pc)),
  }
}

const { ready, invalidate } = useGlassControlCanvas({
  canvasRef,
  enabled: useCanvas,
  onError: () => {
    webglFailed.value = true
  },
  spec: () => {
    const u = unit.value
    const w = areaW.value
    return {
      width: w + MARGIN.x * 2 * u,
      height: (MARGIN.top + MARGIN.bottom) * u,
      unit: u,
      cursorLight: true,
      step(dt, reduced) {
        const target = fraction.value
        const pressTarget = sim.pressed ? 1 : 0
        if (reduced || reducedMotion.value) {
          sim.value = { x: target, v: 0 }
          sim.press = { x: pressTarget, v: 0 }
          sim.stretch = 0
          return false
        }
        const moving = stepSpring(sim.value, target, 30, 1, dt)
        const speed = sim.value.v * lengthUnits.value
        const stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * 3))
        sim.stretch += (stretch - sim.stretch) * Math.min(1, dt * 18)
        const pressing = stepSpring(sim.press, pressTarget, PRESS.omega, PRESS.zeta, dt)
        return moving || pressing || Math.abs(sim.stretch) > 1e-4
      },
      draw(bg, _fg, tokens) {
        drawTrack(bg, {
          x: MARGIN.x * u,
          y: MARGIN.top * u,
          length: w,
          height: TRACK * u,
          fillEnd: (MARGIN.x + sim.value.x * lengthUnits.value) * u,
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
  },
})

watch(
  [fraction, areaW, () => props.color, () => props.size, () => props.optics, () => ({ ...glassOptics })],
  () => {
    invalidate()
  },
  { deep: true },
)

function quantize(val: number): number {
  const s = props.step > 0 ? props.step : 1
  const snapped = Math.round((val - props.min) / s) * s + props.min
  const decimals = s < 1 ? String(s).split('.')[1]?.length ?? 2 : 0
  return Number(Math.min(props.max, Math.max(props.min, snapped)).toFixed(decimals))
}

function setFromFraction(f: number, emitChange = false) {
  const next = quantize(props.min + saturate(f) * (props.max - props.min))
  if (next !== props.modelValue) {
    emit('update:modelValue', next)
    emit('input', next)
  }
  if (emitChange) emit('change', next)
  invalidate()
}

function localX(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  return e.clientX - el.getBoundingClientRect().left
}

function onPointerDown(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || drag) return
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  sim.pressed = true
  const x = localX(e)
  const { lens, x: gx } = glassCenter()
  let start = fraction.value
  if (Math.abs(x / unit.value - gx) > lens.hx + 8 && areaW.value > 0) {
    start = saturate(x / areaW.value)
    setFromFraction(start)
  }
  drag = { id: e.pointerId, startX: x, startFraction: start, before: props.modelValue, moved: false }
  e.preventDefault()
  invalidate()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id || areaW.value <= 0) return
  const dx = localX(e) - drag.startX
  if (Math.abs(dx) > 2) drag.moved = true
  setFromFraction(drag.startFraction + dx / areaW.value)
}

function onPointerUp(e: PointerEvent) {
  if (drag && e.pointerId !== drag.id) return
  const current = drag
  drag = null
  sim.pressed = false
  if (current) {
    if (e.type === 'pointercancel' && !current.moved) {
      emit('update:modelValue', current.before)
      emit('input', current.before)
    } else {
      emit('change', props.modelValue)
    }
  }
  invalidate()
}

function onKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  const s = props.step > 0 ? props.step : 1
  const large = Math.max(s, (props.max - props.min) / 10)
  let next: number | null = null
  if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = props.modelValue + s
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = props.modelValue - s
  else if (e.key === 'PageUp') next = props.modelValue + large
  else if (e.key === 'PageDown') next = props.modelValue - large
  else if (e.key === 'Home') next = props.min
  else if (e.key === 'End') next = props.max
  if (next === null) return
  e.preventDefault()
  const clamped = quantize(next)
  emit('update:modelValue', clamped)
  emit('input', clamped)
  emit('change', clamped)
  invalidate()
}

onMounted(() => {
  const el = trackEl.value
  if (!el) return
  const updateWidth = () => {
    const w = el.clientWidth
    if (w > 4) areaW.value = w
  }
  updateWidth()
  ro = new ResizeObserver(updateWidth)
  ro.observe(el)
})

onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
})
</script>

<template>
  <div
    ref="track"
    role="slider"
    class="liquid-glass-slider"
    :class="{ 'is-disabled': disabled, 'is-canvas-ready': ready }"
    :style="{ height: `${areaH}px` }"
    :tabindex="disabled ? -1 : 0"
    :aria-label="ariaLabel"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="modelValue"
    :aria-valuetext="ariaValuetext"
    :aria-disabled="disabled || undefined"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @keydown="onKeydown"
  >
    <span class="liquid-slider-fallback" aria-hidden="true">
      <span class="liquid-slider-fill" :style="{ width: `${fraction * 100}%` }" />
      <span class="liquid-slider-thumb" :style="{ left: `${fraction * 100}%` }" />
    </span>
    <canvas
      v-if="useCanvas"
      ref="canvas"
      class="liquid-slider-canvas"
      :style="canvasStyle"
      aria-hidden="true"
    />
  </div>
</template>

<style scoped>
.liquid-glass-slider {
  position: relative;
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 72px;
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
  border-radius: 999px;
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.liquid-glass-slider:active {
  cursor: grabbing;
}

.liquid-glass-slider.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.liquid-glass-slider:focus-visible {
  outline: 2px solid var(--accent, #7dd3fc);
  outline-offset: 3px;
}

.liquid-slider-fallback {
  position: relative;
  display: block;
  width: 100%;
  height: 6px;
  border-radius: 999px;
  background: var(--crystal-glass-track, #1e2e42);
  transition: opacity 120ms ease;
}

.liquid-slider-fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: 999px;
  background: var(--crystal-glass-accent, #7dd3fc);
}

.liquid-slider-thumb {
  position: absolute;
  top: 50%;
  width: 18px;
  height: 12px;
  border-radius: 999px;
  background: #ffffff;
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.36);
}

.liquid-glass-slider.is-canvas-ready .liquid-slider-fallback {
  opacity: 0;
}

.liquid-slider-canvas {
  position: absolute;
  pointer-events: none;
  z-index: 2;
}
</style>
