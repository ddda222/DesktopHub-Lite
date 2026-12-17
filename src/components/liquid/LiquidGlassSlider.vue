<script setup lang="ts">
/**
 * LiquidGlassSlider — 流晶主题主角机关 #3（Slide 广角流体推子）
 *
 * 直连 `controls/glass/runtime.ts`（零 DOM 快照、零 Three.js）：
 * - 平时呈现极简纯白胶囊；
 * - 按住拖动瞬间张开为广角透镜实时折弯下方彩色进度条，并随拖动速度产生流体拉伸，松手弹簧回弹；
 * - 完整支持指针点击定位、拖拽、键盘微调（方向键 / PageUp / PageDown / Home / End）与无障碍 role="slider"。
 *
 * variant：
 * - `default`（默认）：原有外观（size=sm 10px / md 12px 画布轨道 + 白色胶囊），旧调用保持原样；
 * - `spec`：compare-v2 统一规格——轨道静止 4px / 悬停 6px，14px 圆点，填充从起点连续到圆点中心，
 *   不发光；悬停 120ms、改值位移 200ms，缓动 cubic-bezier(.23,1,.32,1)；按住拖动仍张开同一枚广角透镜。
 *   画布按 devicePixelRatio 1:1 分配并对齐整数设备像素，轨道与填充共用同一矩形，高 DPI / 缩放下不出断口。
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { drawTrack, roundRect } from '@/lib/liquidGlass/vendor/controls/glass/draw'
import {
  PRESS,
  lerp,
  pressedLens,
  saturate,
  sliderOptics,
  stepSpring,
  type Spring,
} from '@/lib/liquidGlass/vendor/controls/glass/physics'
import type { GlassViewSpec } from '@/lib/liquidGlass/vendor/controls/glass/runtime'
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
    /** 填充色。spec 变体下可传 `var(--x)`，会经探针解析成实际颜色再交给画布。 */
    color?: string
    size?: 'sm' | 'md'
    /** `default` 保持原外观；`spec` 开启 compare-v2 统一规格尺寸。 */
    variant?: 'default' | 'spec'
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    min: 0,
    max: 100,
    step: 1,
    disabled: false,
    size: 'sm',
    variant: 'default',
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
/** 静止态水平画布留白（CSS px）：仅保留圆点投影与抗锯齿，避免未按住时撑大自身/父容器 scrollWidth。 */
const REST_MARGIN_X_PX = 3
const TRACK_HEIGHTS = { sm: 10, md: 12 } as const

/** compare-v2 统一规格（CSS px / 秒）。 */
const SPEC = { height: 24, track: 4, trackHover: 6, thumb: 14, hoverSec: 0.12, moveSec: 0.2 } as const
/** spec 透镜沿用 sm 的设计单位：按住张开的广角透镜与设置页同款大小与折射。 */
const SPEC_UNIT = TRACK_HEIGHTS.sm / TRACK
/** 静止形态 = 14px 正圆点（设计单位）。 */
const SPEC_REST = { w: SPEC.thumb / SPEC_UNIT, h: SPEC.thumb / SPEC_UNIT }
/** 静止圆点只带 0 1px 3px 级别的暗色投影（设计单位），不发光；按住时过渡回透镜原投影。 */
const SPEC_REST_SHADOW = { opacity: 0.22, softness: 3 / SPEC_UNIT, offset: 1 / SPEC_UNIT }
const SPEC_EASE = cubicBezier(0.23, 1, 0.32, 1)

const trackEl = useTemplateRef<HTMLDivElement>('track')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const probeEl = useTemplateRef<HTMLSpanElement>('probe')
const areaW = shallowRef(140)
const hovered = shallowRef(false)
const pressed = shallowRef(false)
/** 是否处于按住/广角透镜张开阶段；静止归位后收紧画布水平边距防止水平溢出。 */
const lensExpanded = shallowRef(false)
/** spec：画布对齐整数设备像素所需的 dpr 与宿主左上角的设备像素小数部分。 */
const align = shallowRef({ dpr: 1, fx: 0, fy: 0 })
const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const webglFailed = shallowRef(false)
const useCanvas = computed(() => isCrystal.value && !webglFailed.value)
const isSpec = computed(() => props.variant === 'spec')

const unit = computed(() => (isSpec.value ? SPEC_UNIT : TRACK_HEIGHTS[props.size] / TRACK))
const marginX = computed(() => (lensExpanded.value ? MARGIN.x : REST_MARGIN_X_PX / unit.value))
const areaH = computed(() => (isSpec.value ? SPEC.height : Math.max(20, Math.round(REST.h * unit.value + 8))))
const lengthUnits = computed(() => Math.max(areaW.value / unit.value, 1))
const fraction = computed(() => (props.max > props.min ? saturate((props.modelValue - props.min) / (props.max - props.min)) : 0))

/**
 * spec 画布布局（CSS px，画布坐标系）：四边留白取整到设备像素，再补上宿主自身的设备像素小数偏移，
 * 让画布左上角落在整数设备像素上，且 width/height × dpr 恰为整数，runtime 分配的位图与屏幕 1:1。
 */
const specLayout = computed(() => {
  const { dpr, fx, fy } = align.value
  const mx = Math.ceil(marginX.value * SPEC_UNIT * dpr)
  const mt = Math.ceil((MARGIN.top * SPEC_UNIT - SPEC.height / 2) * dpr)
  const mb = Math.ceil((MARGIN.bottom * SPEC_UNIT - SPEC.height / 2) * dpr)
  const ox = (mx + fx) / dpr
  const oy = (mt + fy) / dpr
  const devW = Math.ceil((ox + areaW.value) * dpr) + mx
  const devH = Math.ceil((oy + SPEC.height) * dpr) + mb
  return { dpr, ox, oy, width: devW / dpr, height: devH / dpr }
})

const canvasStyle = computed(() => {
  if (isSpec.value) {
    const L = specLayout.value
    return {
      left: `${-L.ox}px`,
      top: `${-L.oy}px`,
      width: `${L.width}px`,
      height: `${L.height}px`,
    }
  }
  const u = unit.value
  const mx = marginX.value
  return {
    left: `${-mx * u}px`,
    top: `${areaH.value / 2 - MARGIN.top * u}px`,
    width: `${areaW.value + mx * 2 * u}px`,
    height: `${(MARGIN.top + MARGIN.bottom) * u}px`,
  }
})

/** spec 下圆点中心在 [r, W - r] 内线性移动，填充恰好止于圆点中心。 */
function specThumbCalc(f: number) {
  return `calc(${SPEC.thumb / 2}px + ${f} * (100% - ${SPEC.thumb}px))`
}

const fallbackFillStyle = computed(() => {
  if (!isSpec.value) return { width: `${fraction.value * 100}%` }
  const f = fraction.value
  return {
    width: f > 0 ? specThumbCalc(f) : '0px',
    ...(props.color ? { background: props.color } : {}),
  }
})

const fallbackThumbStyle = computed(() =>
  isSpec.value ? { left: specThumbCalc(fraction.value) } : { left: `${fraction.value * 100}%` },
)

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

type Tween = { x: number; from: number; to: number; t: number }
type MoveTween = { active: boolean; from: number; to: number; t: number }

const sim = {
  value: { x: fraction.value, v: 0 } as Spring,
  press: { x: 0, v: 0 } as Spring,
  stretch: 0,
  pressed: false,
  /** spec：轨道 4→6px 的悬停进度（0…1）。 */
  hover: { x: 0, from: 0, to: 0, t: 1 } as Tween,
  /** spec：非拖动改值（点击跳转 / 键盘 / 外部回写）时圆点的 200ms 缓动位移。 */
  move: { active: false, from: 0, to: 0, t: 1 } as MoveTween,
}

let drag: { id: number; startX: number; startFraction: number; before: number; moved: boolean } | null = null
let ro: ResizeObserver | null = null
let listening = false
let measureRaf = 0

/** CSS cubic-bezier 求值（牛顿迭代 + 二分兜底）。 */
function cubicBezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t
  const sy = (t: number) => ((ay * t + by) * t + cy) * t
  const dsx = (t: number) => (3 * ax * t + 2 * bx) * t + cx
  return (x: number) => {
    if (x <= 0) return 0
    if (x >= 1) return 1
    let t = x
    for (let i = 0; i < 8; i++) {
      const err = sx(t) - x
      if (Math.abs(err) < 1e-6) return sy(t)
      const d = dsx(t)
      if (Math.abs(d) < 1e-6) break
      t -= err / d
    }
    let lo = 0
    let hi = 1
    t = x
    for (let i = 0; i < 24; i++) {
      if (sx(t) < x) lo = t
      else hi = t
      t = (lo + hi) / 2
    }
    return sy(t)
  }
}

function stepTween(tw: Tween, target: number, dt: number, dur: number) {
  if (tw.to !== target) {
    tw.from = tw.x
    tw.to = target
    tw.t = 0
  }
  if (tw.t >= 1) {
    tw.x = tw.to
    return false
  }
  tw.t = Math.min(1, tw.t + dt / dur)
  tw.x = lerp(tw.from, tw.to, SPEC_EASE(tw.t))
  return tw.t < 1
}

function snapTween(tw: Tween, target: number) {
  tw.x = tw.from = tw.to = target
  tw.t = 1
}

function stepMove(target: number, dt: number) {
  const m = sim.move
  if (!m.active || m.to !== target) {
    if (Math.abs(sim.value.x - target) < 1e-5) {
      sim.value.x = target
      sim.value.v = 0
      m.active = false
      m.to = target
      return false
    }
    m.active = true
    m.from = sim.value.x
    m.to = target
    m.t = 0
  }
  m.t = Math.min(1, m.t + dt / SPEC.moveSec)
  sim.value.x = lerp(m.from, m.to, SPEC_EASE(m.t))
  sim.value.v = 0
  if (m.t >= 1) {
    m.active = false
    return false
  }
  return true
}

/** spec 填充色：`color` 经隐藏探针解析（支持 var()），解析失败则保留主题强调色。 */
function applyFill(ctx: CanvasRenderingContext2D, fallback: string) {
  ctx.fillStyle = fallback
  if (!props.color) return
  const probe = probeEl.value
  const resolved = probe ? getComputedStyle(probe).color : props.color
  if (resolved) ctx.fillStyle = resolved
}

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

function defaultViewSpec(): GlassViewSpec {
  const u = unit.value
  const w = areaW.value
  const mx = marginX.value
  return {
    width: w + mx * 2 * u,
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
        if (lensExpanded.value !== sim.pressed) lensExpanded.value = sim.pressed
        return false
      }
      const moving = stepSpring(sim.value, target, 30, 1, dt)
      const speed = sim.value.v * lengthUnits.value
      const stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * 3))
      sim.stretch += (stretch - sim.stretch) * Math.min(1, dt * 18)
      const pressing = stepSpring(sim.press, pressTarget, PRESS.omega, PRESS.zeta, dt)
      const active = moving || pressing || Math.abs(sim.stretch) > 1e-4
      const wantExpanded = sim.pressed || sim.press.x > 0.01
      if (wantExpanded && !lensExpanded.value) lensExpanded.value = true
      else if (!active && !wantExpanded && lensExpanded.value) lensExpanded.value = false
      return active
    },
    draw(bg, _fg, tokens) {
      drawTrack(bg, {
        x: mx * u,
        y: MARGIN.top * u,
        length: w,
        height: TRACK * u,
        fillEnd: (mx + sim.value.x * lengthUnits.value) * u,
        track: tokens.track,
        accent: props.color ?? tokens.accent,
      })
      const { lens, x } = glassCenter()
      return {
        ...lens,
        x: mx + x,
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

function specViewSpec(): GlassViewSpec {
  const L = specLayout.value
  const u = SPEC_UNIT
  return {
    width: L.width,
    height: L.height,
    unit: u,
    cursorLight: true,
    step(dt, reduced) {
      const target = fraction.value
      const pressTarget = sim.pressed ? 1 : 0
      const hoverTarget = !props.disabled && (hovered.value || sim.pressed) ? 1 : 0
      if (reduced || reducedMotion.value) {
        sim.value = { x: target, v: 0 }
        sim.press = { x: pressTarget, v: 0 }
        sim.stretch = 0
        sim.move.active = false
        snapTween(sim.hover, hoverTarget)
        if (lensExpanded.value !== sim.pressed) lensExpanded.value = sim.pressed
        return false
      }
      let moving: boolean
      if (sim.pressed) {
        // 拖动中保留原透镜的弹簧跟手与流体拉伸
        sim.move.active = false
        moving = stepSpring(sim.value, target, 30, 1, dt)
      } else {
        moving = stepMove(target, dt)
      }
      const speed = sim.value.v * lengthUnits.value
      const stretch = Math.max(-0.04, Math.min(0.04, speed * 3e-5 * 3))
      sim.stretch += (stretch - sim.stretch) * Math.min(1, dt * 18)
      const pressing = stepSpring(sim.press, pressTarget, PRESS.omega, PRESS.zeta, dt)
      const hovering = stepTween(sim.hover, hoverTarget, dt, SPEC.hoverSec)
      const active = moving || pressing || hovering || Math.abs(sim.stretch) > 1e-4
      const wantExpanded = sim.pressed || sim.press.x > 0.01
      if (wantExpanded && !lensExpanded.value) lensExpanded.value = true
      else if (!active && !wantExpanded && lensExpanded.value) lensExpanded.value = false
      return active
    },
    draw(bg, _fg, tokens) {
      const lay = specLayout.value
      const snap = (v: number) => Math.round(v * lay.dpr) / lay.dpr
      // 轨道端点、上下沿全部落在整数设备像素上；填充与轨道共用同一圆角矩形（裁剪后填充），
      // 填充右端直接画到圆点中心，被圆点 / 透镜盖住，任何 dpr 下都不会露出断口。
      const x0 = snap(lay.ox)
      const x1 = Math.max(x0 + 1, snap(lay.ox + areaW.value))
      const len = x1 - x0
      const th = Math.max(1 / lay.dpr, snap(lerp(SPEC.track, SPEC.trackHover, sim.hover.x)))
      const ty = snap(lay.oy + SPEC.height / 2 - th / 2)
      const cy = ty + th / 2
      const r = SPEC.thumb / 2
      const thumbX = x0 + r + sim.value.x * Math.max(len - 2 * r, 0)

      roundRect(bg, x0, ty, len, th, th / 2)
      bg.fillStyle = tokens.track
      bg.fill()
      if (sim.value.x > 1e-4) {
        bg.save()
        bg.clip()
        applyFill(bg, tokens.accent)
        bg.fillRect(x0, ty, thumbX - x0, th)
        bg.restore()
      }

      const pc = saturate(sim.press.x)
      const lens = pressedLens(sim.press.x, SPEC_REST, LENS, 1, buildSliderOptics())
      const inset = lens.hx * u * (1 - 0.44 * pc)
      const lensX = Math.min(x1 - inset, Math.max(x0 + inset, thumbX - PRESS_LEAD * pc * u))
      return {
        ...lens,
        radius: lerp(SPEC_REST.h / 2, lens.radius, pc),
        shadowOpacity: lerp(SPEC_REST_SHADOW.opacity, lens.shadowOpacity, pc),
        shadowSoftness: lerp(SPEC_REST_SHADOW.softness, lens.shadowSoftness, pc),
        shadowOffset: lerp(SPEC_REST_SHADOW.offset, lens.shadowOffset, pc),
        x: lensX / u,
        y: cy / u,
        stretchX: 1 + Math.abs(sim.stretch),
        stretchY: 1 - Math.abs(sim.stretch) * 0.45,
        shiftX: sim.stretch * -60,
        frostCenter: '#ffffff',
        frostEdge: '#e9ebef',
      }
    },
  }
}

const { ready, invalidate } = useGlassControlCanvas({
  canvasRef,
  enabled: useCanvas,
  onError: () => {
    webglFailed.value = true
  },
  spec: () => (isSpec.value ? specViewSpec() : defaultViewSpec()),
})

watch(
  [fraction, areaW, lensExpanded, () => props.color, () => props.size, () => props.variant, align, () => props.optics, () => ({ ...glassOptics })],
  () => {
    invalidate()
  },
  { deep: true },
)

watch(hovered, () => {
  if (isSpec.value) invalidate()
})

function fracPx(v: number) {
  const f = v - Math.floor(v)
  return f < 0.001 || f > 0.999 ? 0 : f
}

/** spec：量取 dpr 与宿主位置的设备像素小数部分，供画布整数像素对齐。 */
function measure() {
  const el = trackEl.value
  if (!el || !isSpec.value) return
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const rect = el.getBoundingClientRect()
  // 祖先带 transform 缩放时位图本就会被重采样，只保留 1/dpr 网格对齐，不做小数补偿。
  const scale = el.offsetWidth > 0 ? rect.width / el.offsetWidth : 1
  const exact = Math.abs(scale - 1) < 0.01
  const fx = exact ? fracPx(rect.left * dpr) : 0
  const fy = exact ? fracPx(rect.top * dpr) : 0
  const cur = align.value
  if (cur.dpr !== dpr || Math.abs(cur.fx - fx) > 1e-3 || Math.abs(cur.fy - fy) > 1e-3) {
    align.value = { dpr, fx, fy }
  }
}

function scheduleMeasure() {
  if (measureRaf) return
  measureRaf = requestAnimationFrame(() => {
    measureRaf = 0
    measure()
  })
}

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

/** 指针位移 → 比例换算所用的行程长度。 */
function travelPx() {
  return isSpec.value ? Math.max(areaW.value - SPEC.thumb, 1) : areaW.value
}

function onPointerEnter() {
  hovered.value = true
}

function onPointerLeave() {
  hovered.value = false
}

function onPointerDown(e: PointerEvent) {
  if (props.disabled || e.button !== 0 || drag) return
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  sim.pressed = true
  pressed.value = true
  lensExpanded.value = true
  const x = localX(e)
  let start = fraction.value
  if (isSpec.value) {
    measure()
    const r = SPEC.thumb / 2
    const travel = travelPx()
    const thumb = r + fraction.value * travel
    if (Math.abs(x - thumb) > r + 4 && areaW.value > 0) {
      start = saturate((x - r) / travel)
      setFromFraction(start)
    }
  } else {
    const { lens, x: gx } = glassCenter()
    if (Math.abs(x / unit.value - gx) > lens.hx + 8 && areaW.value > 0) {
      start = saturate(x / areaW.value)
      setFromFraction(start)
    }
  }
  drag = { id: e.pointerId, startX: x, startFraction: start, before: props.modelValue, moved: false }
  e.preventDefault()
  invalidate()
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id || areaW.value <= 0) return
  const dx = localX(e) - drag.startX
  if (Math.abs(dx) > 2) drag.moved = true
  setFromFraction(drag.startFraction + dx / travelPx())
}

function onPointerUp(e: PointerEvent) {
  if (drag && e.pointerId !== drag.id) return
  const current = drag
  drag = null
  sim.pressed = false
  pressed.value = false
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
    measure()
  }
  updateWidth()
  ro = new ResizeObserver(updateWidth)
  ro.observe(el)
  if (isSpec.value) {
    listening = true
    window.addEventListener('resize', scheduleMeasure, { passive: true })
    window.addEventListener('scroll', scheduleMeasure, { passive: true, capture: true })
  }
})

onBeforeUnmount(() => {
  ro?.disconnect()
  ro = null
  if (listening) {
    window.removeEventListener('resize', scheduleMeasure)
    window.removeEventListener('scroll', scheduleMeasure, { capture: true })
    listening = false
  }
  if (measureRaf) cancelAnimationFrame(measureRaf)
  measureRaf = 0
})
</script>

<template>
  <div
    ref="track"
    role="slider"
    class="liquid-glass-slider"
    :class="{ 'is-disabled': disabled, 'is-canvas-ready': ready, 'is-spec': isSpec, 'is-pressed': pressed }"
    :style="{ height: `${areaH}px` }"
    :tabindex="disabled ? -1 : 0"
    :aria-label="ariaLabel"
    :aria-valuemin="min"
    :aria-valuemax="max"
    :aria-valuenow="modelValue"
    :aria-valuetext="ariaValuetext"
    :aria-disabled="disabled || undefined"
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
    @keydown="onKeydown"
  >
    <span class="liquid-slider-fallback" aria-hidden="true">
      <span class="liquid-slider-fill" :style="fallbackFillStyle" />
      <span class="liquid-slider-thumb" :style="fallbackThumbStyle" />
    </span>
    <span v-if="isSpec && color" ref="probe" class="liquid-slider-probe" :style="{ color }" aria-hidden="true" />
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

/* ---- variant="spec"：compare-v2 统一规格（仅新尺寸调用生效，default 不受影响） ---- */
.liquid-glass-slider.is-spec {
  --lgs-ease: cubic-bezier(0.23, 1, 0.32, 1);
  min-width: 0;
  cursor: pointer;
}

.liquid-glass-slider.is-spec.is-disabled {
  opacity: 0.55;
}

.liquid-glass-slider.is-spec:focus-visible {
  outline: none;
  border-radius: 6px;
  box-shadow: 0 0 0 2px var(--accent-weak, rgba(50, 145, 255, 0.18));
}

.liquid-glass-slider.is-spec .liquid-slider-fallback {
  height: 4px;
  background: var(--crystal-glass-track, var(--fill-2, rgba(127, 127, 127, 0.22)));
  transition:
    height 120ms var(--lgs-ease),
    opacity 200ms var(--lgs-ease);
}

.liquid-glass-slider.is-spec:is(:hover, .is-pressed):not(.is-disabled) .liquid-slider-fallback {
  height: 6px;
}

.liquid-glass-slider.is-spec .liquid-slider-fill {
  background: var(--crystal-glass-accent, var(--accent, #3291ff));
}

.liquid-glass-slider.is-spec .liquid-slider-thumb {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.24);
}

.liquid-slider-probe {
  position: absolute;
  width: 0;
  height: 0;
  overflow: hidden;
  visibility: hidden;
  pointer-events: none;
}

@media (prefers-reduced-motion: reduce) {
  .liquid-glass-slider.is-spec .liquid-slider-fallback {
    transition: none;
  }
}
</style>
