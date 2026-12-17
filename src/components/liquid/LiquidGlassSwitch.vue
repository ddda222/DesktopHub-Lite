<script setup lang="ts">
/**
 * LiquidGlassSwitch — 流晶主题主角机关 #2（Flip 液滴穿越开关）
 *
 * 直连 `controls/glass/runtime.ts`（零 DOM 快照、零 Three.js）：
 * - 静止为干净纯白旋钮；
 * - 拨动跨越轨道瞬间鼓胀为清透玻璃透镜折射下方彩色导轨，落位收白；
 * - Canvas 外边距收紧在安全容器内，严防越界触发 HRGN 裁切；
 * - 完整保留 role="switch"、aria-checked、键盘 Space/Enter 切换与指针拖拽/轻甩交互。
 */
import { computed, shallowRef, useTemplateRef, watch } from 'vue'
import { drawTrack, scaleOptics } from '@/lib/liquidGlass/vendor/controls/glass/draw'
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
    modelValue: boolean
    disabled?: boolean
    decorative?: boolean
    ariaLabel?: string
    ariaLabelledby?: string
    /** sm 26px / md 28px 为原有药丸旋钮外观；compact 为 32×18 紧凑轨道 + 正圆旋钮。 */
    size?: 'sm' | 'md' | 'compact'
    color?: string
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    disabled: false,
    decorative: false,
    size: 'sm',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  change: [value: boolean]
}>()

// 对齐试验台原味 iOS 比例设计单位：轨道 137x60，旋钮 81x51；给予舒展 26px / 28px 高度与充裕折射画布空间
// compact：32x18 紧凑轨道（设计单位 106.7x60）+ 51x51 正圆旋钮，整体等比缩放，旋钮不会被压成椭圆。
interface GlassBox { w: number; h: number }
const TRACK_H = 60
const PILL_GEOMETRY: { track: GlassBox; knob: GlassBox } = { track: { w: 137, h: TRACK_H }, knob: { w: 81, h: 51 } }
const ROUND_GEOMETRY: { track: GlassBox; knob: GlassBox } = { track: { w: (TRACK_H * 32) / 18, h: TRACK_H }, knob: { w: 51, h: 51 } }
const PAD = (TRACK_H - 51) / 2
const MARGIN = { x: 46, top: 38, bottom: 86 }
/** 静止态水平画布留白（CSS px）：仅容纳静止旋钮边缘与柔影，防止静止态撑大父容器 scrollWidth。 */
const REST_MARGIN_X_PX = 3
const HEIGHTS = { sm: 26, md: 28, compact: 18 } as const
const FLICK = { speed: 0.11, window: 80 }
const LENS_SCALE = 1.55
const KNOB_BOUNCE = 0.3

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const webglFailed = shallowRef(false)
/** 是否处于按下/跨越拨动阶段；归位静止后收紧水平画布留白避免水平溢出。 */
const lensExpanded = shallowRef(false)
const useCanvas = computed(() => isCrystal.value && !webglFailed.value)

const geometry = computed(() => (props.size === 'compact' ? ROUND_GEOMETRY : PILL_GEOMETRY))
const unit = computed(() => HEIGHTS[props.size] / TRACK_H)
const marginX = computed(() => (lensExpanded.value ? MARGIN.x : REST_MARGIN_X_PX / unit.value))
const trackW = computed(() => Math.round(geometry.value.track.w * unit.value))
const trackH = computed(() => HEIGHTS[props.size])
const travel = computed(() => geometry.value.track.w - geometry.value.knob.w - PAD * 2)

const canvasStyle = computed(() => {
  const u = unit.value
  const mx = marginX.value
  return {
    left: `${-mx * u}px`,
    top: `${-MARGIN.top * u}px`,
    width: `${(geometry.value.track.w + mx * 2) * u}px`,
    height: `${(TRACK_H + MARGIN.top + MARGIN.bottom) * u}px`,
  }
})

const sim = {
  pos: { x: props.modelValue ? 1 : 0, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  pressed: false,
  dragPos: null as number | null,
}

let drag: {
  id: number
  startX: number
  startPos: number
  moved: boolean
  trail: { x: number; t: number }[]
} | null = null

const { ready, invalidate } = useGlassControlCanvas({
  canvasRef,
  enabled: useCanvas,
  onError: () => {
    webglFailed.value = true
  },
  spec: () => {
    const u = unit.value
    const mx = marginX.value
    const TRACK = geometry.value.track
    const KNOB = geometry.value.knob
    const w = TRACK.w * u
    const h = TRACK.h * u
    return {
      width: (TRACK.w + mx * 2) * u,
      height: (TRACK.h + MARGIN.top + MARGIN.bottom) * u,
      unit: u,
      cursorLight: true,
      step(dt, reduced) {
        const target = sim.dragPos ?? (props.modelValue ? 1 : 0)
        if (reduced || reducedMotion.value) {
          sim.pos = { x: target, v: 0 }
          sim.press = { x: sim.pressed ? 1 : 0, v: 0 }
          if (lensExpanded.value !== sim.pressed) lensExpanded.value = sim.pressed
          return false
        }
        const travelling = sim.dragPos === null && Math.abs(sim.pos.x - target) > 0.08
        const a =
          sim.dragPos !== null
            ? stepSpring(sim.pos, target, 40, 1, dt)
            : stepSpring(sim.pos, target, 15, 1 - KNOB_BOUNCE, dt)
        const b = stepSpring(sim.press, sim.pressed || travelling ? 1 : 0, PRESS.omega, PRESS.zeta, dt)
        const active = a || b
        const wantExpanded = sim.pressed || travelling || sim.press.x > 0.01 || sim.dragPos !== null
        if (wantExpanded && !lensExpanded.value) lensExpanded.value = true
        else if (!active && !wantExpanded && lensExpanded.value) lensExpanded.value = false
        return active
      },
      draw(bg, _fg, tokens) {
        drawTrack(bg, {
          x: mx * u,
          y: (MARGIN.top + TRACK.h / 2) * u,
          length: w,
          height: h,
          fillEnd: (mx + TRACK.w) * u,
          track: tokens.track,
          accent: props.color ?? tokens.accent,
          fillOpacity: saturate(sim.pos.x),
        })
        const cfg = resolveGlassOptics(props.optics)
        const k = (KNOB.h * LENS_SCALE) / 120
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
        const lens = pressedLens(sim.press.x, KNOB, { w: KNOB.w * LENS_SCALE, h: KNOB.h * LENS_SCALE }, 1, o)
        return {
          ...lens,
          x: mx + PAD + KNOB.w / 2 + sim.pos.x * travel.value,
          y: MARGIN.top + TRACK.h / 2,
          stretchX: 1,
          stretchY: 1,
          shiftX: 0,
          frostCenter: '#ffffff',
          frostEdge: '#e9ebef',
        }
      },
    }
  },
})

watch(
  [() => props.modelValue, lensExpanded, () => props.color, () => props.size, () => props.optics, () => ({ ...glassOptics })],
  () => {
    invalidate()
  },
  { deep: true },
)

function commitValue(next: boolean) {
  if (props.disabled || next === props.modelValue) return
  if (!reducedMotion.value) lensExpanded.value = true
  emit('update:modelValue', next)
  emit('change', next)
  invalidate()
}

function localX(e: PointerEvent) {
  const el = e.currentTarget as HTMLElement
  return e.clientX - el.getBoundingClientRect().left
}

function onPointerDown(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || drag) return
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  sim.pressed = true
  lensExpanded.value = true
  const x = localX(e)
  drag = { id: e.pointerId, startX: x, startPos: props.modelValue ? 1 : 0, moved: false, trail: [{ x, t: e.timeStamp }] }
  invalidate()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return
  const x = localX(e)
  drag.trail.push({ x, t: e.timeStamp })
  while (drag.trail.length > 2 && e.timeStamp - drag.trail[0].t > FLICK.window) drag.trail.shift()
  const dx = x - drag.startX
  if (!drag.moved && Math.abs(dx) < 3) return
  drag.moved = true
  sim.dragPos = saturate(drag.startPos + dx / (travel.value * unit.value))
  invalidate()
}

function onPointerUp(e: PointerEvent) {
  const current = drag
  if (current && e.pointerId !== current.id) return
  drag = null
  sim.pressed = false
  if (!current) return
  if (e.type === 'pointercancel') {
    sim.dragPos = null
    invalidate()
    return
  }
  const first = current.trail[0]
  const span = e.timeStamp - first.t
  const speed = span > 0 && span <= FLICK.window * 2 ? (localX(e) - first.x) / span : 0
  const next = !current.moved ? !props.modelValue : Math.abs(speed) >= FLICK.speed ? speed > 0 : (sim.dragPos ?? 0) > 0.5
  sim.dragPos = null
  commitValue(next)
}

function onKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    commitValue(!props.modelValue)
  }
}
</script>

<template>
  <span
    v-if="decorative"
    class="liquid-glass-switch is-decorative"
    :class="{ 'is-on': modelValue, 'is-canvas-ready': ready, 'is-disabled': disabled, 'is-compact': size === 'compact' }"
    :style="{ width: `${trackW}px`, height: `${trackH}px` }"
    aria-hidden="true"
  >
    <span class="liquid-switch-fallback">
      <span class="liquid-switch-knob" />
    </span>
    <canvas
      v-if="useCanvas"
      ref="canvas"
      class="liquid-switch-canvas"
      :style="canvasStyle"
      aria-hidden="true"
    />
  </span>
  <button
    v-else
    type="button"
    role="switch"
    class="liquid-glass-switch"
    :class="{ 'is-on': modelValue, 'is-canvas-ready': ready, 'is-compact': size === 'compact' }"
    :style="{ width: `${trackW}px`, height: `${trackH}px` }"
    :aria-checked="modelValue"
    :aria-label="ariaLabel"
    :aria-labelledby="ariaLabelledby"
    :disabled="disabled"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @keydown="onKeydown"
  >
    <span class="liquid-switch-fallback" aria-hidden="true">
      <span class="liquid-switch-knob" />
    </span>
    <canvas
      v-if="useCanvas"
      ref="canvas"
      class="liquid-switch-canvas"
      :style="canvasStyle"
      aria-hidden="true"
    />
  </button>
</template>

<style scoped>
.liquid-glass-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
  touch-action: none;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
}

.liquid-glass-switch:disabled,
.liquid-glass-switch.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.liquid-glass-switch:focus-visible {
  outline: 2px solid var(--accent, #7dd3fc);
  outline-offset: 3px;
}

.liquid-switch-fallback {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--crystal-glass-track, #1e2e42);
  border: 1px solid rgba(186, 230, 253, 0.22);
  transition: background 140ms ease, opacity 120ms ease;
}

.liquid-glass-switch.is-on .liquid-switch-fallback {
  background: var(--crystal-glass-accent, #7dd3fc);
  border-color: rgba(224, 242, 254, 0.4);
}

.liquid-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: calc(56% - 2px);
  height: calc(100% - 4px);
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.36);
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1);
}

.liquid-glass-switch.is-on .liquid-switch-knob {
  transform: translateX(76%);
}

/* compact 32×18：降级兜底同样为 14×14 正圆旋钮，行程 14px */
.liquid-glass-switch.is-compact .liquid-switch-knob {
  top: 1px;
  left: 1px;
  width: 14px;
  height: 14px;
}

.liquid-glass-switch.is-compact.is-on .liquid-switch-knob {
  transform: translateX(14px);
}

.liquid-glass-switch.is-canvas-ready .liquid-switch-fallback {
  opacity: 0;
}

.liquid-switch-canvas {
  position: absolute;
  pointer-events: none;
  z-index: 2;
}
</style>
