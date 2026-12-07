<script setup lang="ts">
/**
 * LiquidGlassSlideConfirm — 流晶主题主角机关 #5（Drag 薄膜拉丝滑轨）
 *
 * 紧凑 34–36px 高度清透确认滑轨，直连 `engine.ts` 与 `dom-snapshot.ts`：
 * - 拖动拇指化作透明折射玻璃透镜，随速度拉伸形变；
 * - 尾部彩色填充拉丝缩颈（NECK_SLOPE / NECK_PINCH）+ 轨道薄膜鼓包（BULGE / MEMBRANE 欠阻尼弹簧）；
 * - 中途松手弹簧回弹并轻撞起始壁缓冲压缩；
 * - 拉满（>= 90%）或轻甩过半自动触发确认回调，收拢轨道并绘出对勾，支持键盘方向键 / End / 长按 Space 确认。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  SPRINGS,
  clamp,
  getGlassEngine,
  lerp,
  mixRgb,
  smooth,
  stepSpring,
  surfaceColorOf,
  type GlassEngine,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { isGlassReducedMotion } from '@/lib/liquidGlass/lifecycle'
import { glassOptics, resolveGlassOptics } from '@/lib/liquidGlass/opticsConfig'
import { useCrystalThemeActive, useGlassReducedMotion } from '@/lib/liquidGlass/useGlassHost'

export type SlideConfirmState = 'idle' | 'pending' | 'success'

const props = withDefaults(
  defineProps<{
    /** 滑轨内简短指令文案（例如「右滑恢复默认」「右滑结束进程」）。 */
    label: string
    /** 执行中状态文案。 */
    pendingLabel?: string
    /** 确认完成状态文案。 */
    successLabel?: string
    /** 视觉色调：danger 用于高危破坏操作，accent 用于普通确认。 */
    tone?: 'danger' | 'accent'
    /** 触发确认比例阈值（0..1）。 */
    threshold?: number
    /** 确认成功后自动复位时间（ms），0 表示保持完成态。 */
    resetAfter?: number
    /** 是否禁用。 */
    disabled?: boolean
    /** 紧凑高度（34px），用于端口哨兵底部确认条。 */
    compact?: boolean
    /** 异步或同步确认回调。 */
    onConfirm?: () => unknown | Promise<unknown>
  }>(),
  {
    pendingLabel: '执行中',
    successLabel: '已确认',
    tone: 'danger',
    threshold: 0.9,
    resetAfter: 1200,
    disabled: false,
    compact: false,
  },
)

const emit = defineEmits<{
  confirm: []
}>()

const rootRef = useTemplateRef<HTMLDivElement>('root')
const canvasRef = useTemplateRef<HTMLCanvasElement>('canvas')
const trackRef = useTemplateRef<HTMLSpanElement>('track')
const bedRef = useTemplateRef<HTMLSpanElement>('bed')
const fillRef = useTemplateRef<HTMLSpanElement>('fill')
const copyRef = useTemplateRef<HTMLSpanElement>('copy')
const labelRef = useTemplateRef<HTMLSpanElement>('labelEl')
const statusRef = useTemplateRef<HTMLSpanElement>('statusEl')
const thumbRef = useTemplateRef<HTMLSpanElement>('thumb')
const discRef = useTemplateRef<HTMLSpanElement>('disc')
const doneRef = useTemplateRef<HTMLSpanElement>('done')

const isCrystal = useCrystalThemeActive()
const reducedMotion = useGlassReducedMotion()
const status = shallowRef<SlideConfirmState>('idle')
const lastStatus = shallowRef('')

// 上游 GlassSlideToConfirm 真实物理常数
const OPTION_UNITS = 80
const OPTICS = (OPTION_UNITS * 1.25) / 120
const FLICK = { speed: 0.55, from: 0.5, window: 80 }
const SWELL = 0.12
const STRETCH_W = 0.18
const STRETCH_H = 0.11
const TAIL = { omega: 17, zeta: 0.8 }
const NECK_SLOPE = 0.2
const NECK_PINCH = 0.74
const BULGE = 0.043
const BULGE_REACH = 1.35
const BULGE_SPEED = 0.75
const MEMBRANE = { omega: 24, zeta: 0.32 }
const OVERFLOW = 10
const WALL_GIVE = 0.72
const SQUASH_RATE = 1.15
const SQUASH = 0.2
const SQUASH_TALL = 0.6
const FILL_BULGE = 0.8
const FILL_SHOWN = 6
const REST_CLIP = 'inset(6px 0 round 999px)'
const HOLD_SECONDS = 0.75
const DRAW_SPRING = { omega: 13.4, zeta: 1 }
const HOME_SPRING = { omega: 22, zeta: 0.75 }
const DISSOLVE = { omega: 40, zeta: 1 }
const DRAWN = 0.98
const REOPEN = 0.09

const statusText = computed(() => {
  if (status.value === 'pending') return props.pendingLabel
  if (status.value === 'success') return props.successLabel
  return ''
})

let resetTimer = 0
let teardown: (() => void) | null = null
let unlockController: (() => void) | null = null
let wakeController: (() => void) | null = null
let alive = true

async function runConfirm() {
  if (status.value !== 'idle' || props.disabled) return
  status.value = 'pending'
  lastStatus.value = props.pendingLabel
  wakeController?.()
  try {
    if (props.onConfirm) await props.onConfirm()
    emit('confirm')
    if (!alive) return
    status.value = 'success'
    lastStatus.value = props.successLabel
    wakeController?.()
    if (props.resetAfter > 0) {
      clearTimeout(resetTimer)
      resetTimer = window.setTimeout(() => {
        if (!alive) return
        status.value = 'idle'
        unlockController?.()
      }, props.resetAfter)
    }
  } catch {
    if (!alive) return
    status.value = 'idle'
    unlockController?.()
  }
}

function mountSlide() {
  unmountSlide()
  const root = rootRef.value
  const canvas = canvasRef.value
  const track = trackRef.value
  const bed = bedRef.value
  const fill = fillRef.value
  const copy = copyRef.value
  const labelEl = labelRef.value
  const statusEl = statusRef.value
  const thumb = thumbRef.value
  const disc = discRef.value
  const done = doneRef.value
  const ctx = canvas?.getContext('2d')
  if (!root || !canvas || !ctx || !track || !bed || !fill || !copy || !labelEl || !statusEl || !thumb || !disc || !done) {
    return
  }

  let engine: GlassEngine | null = isCrystal.value ? getGlassEngine() : null
  let W = 0
  let h = 0
  let d = 0
  let pad = 0
  let travel = 1
  let margin = 6
  let rim = 6
  let color: Rgb = [1, 1, 1]
  let fillColor: Rgb = props.tone === 'danger' ? [0.94, 0.27, 0.37] : [0.2, 0.57, 1]
  let surface: Rgb = [0.95, 0.96, 0.98]

  let input: 'none' | 'drag' | 'hold' | 'keys' = 'none'
  let locked = status.value !== 'idle'
  let arrived = locked
  let reopening = false
  let homing = false
  let dragGoal = 0
  let grab = 0
  let finger = -1
  let trail: { x: number; t: number }[] = []
  let hold = 0
  let keyValue = 0
  let lensOn = false
  let shown = 0
  let stretchX = 1
  let stretchY = 1
  let shaped = false
  let bulged = false
  let fillVeil = ''

  const x: Spring = { x: 0, v: 0 }
  const tail: Spring = { x: 0, v: 0 }
  const swell: Spring = { x: 0, v: 0 }
  const press: Spring = { x: 0, v: 0 }
  const collapse: Spring = { x: locked ? 1 : 0, v: 0 }
  const dissolve: Spring = { x: 0, v: 0 }

  const measure = () => {
    W = root.offsetWidth
    h = root.offsetHeight
    d = thumb.offsetWidth
    pad = (h - d) / 2
    travel = Math.max(1, W - h)
    margin = Math.max(0, -bed.offsetTop)
    rim = Math.max(0, pad - fill.offsetTop)
    copy.style.width = `${Math.max(20, W - h)}px`
    if (arrived && input === 'none') x.x = tail.x = travel
    if (engine) {
      const c = engine.resolveColor(getComputedStyle(disc).backgroundColor)
      color = [c[0], c[1], c[2]]
      const f = engine.resolveColor(getComputedStyle(done).backgroundColor)
      fillColor = [f[0], f[1], f[2]]
      const page = engine.resolveColor(surfaceColorOf(root.parentElement))
      surface = [page[0], page[1], page[2]]
    }
  }

  const writeDom = () => {
    const p = clamp(x.x / travel)
    const c = clamp(collapse.x)
    const off = c * travel
    const r = d / 2
    const push = input === 'drag' ? 0 : Math.max(0, -x.x)
    const squash = Math.min(SQUASH, (SQUASH_RATE * push) / Math.max(1, d))
    const at = Math.max(x.x, -(pad + r * squash))
    shown = at
    const back = Math.min(0, shown + r * squash)
    const tailAt = Math.max(0, tail.x - off - back)
    const headAt = Math.max(0, shown - off - back)
    const gap = headAt - tailAt
    const shift = 10 * p
    const speed = clamp(Math.abs(x.v) / (22 * Math.max(1, d)))
    const lead = Math.min(OVERFLOW, WALL_GIVE * Math.min(pad, Math.max(0, -at)))
    const stretch = Math.min(OVERFLOW, 0.72 * Math.max(0, at - travel))
    stretchX = (1 + STRETCH_W * speed) * (1 - squash)
    stretchY = (1 - STRETCH_H * speed) * (1 + SQUASH_TALL * squash)
    disc.style.scale =
      Math.abs(stretchX - 1) > 0.004 || Math.abs(stretchY - 1) > 0.004
        ? `${stretchX.toFixed(3)} ${stretchY.toFixed(3)}`
        : ''
    const fade = String(+((1 - 0.72 * p) * (1 - smooth(0, 1 / 3, c))).toFixed(3))
    const amp = Math.max(0, swell.x) * BULGE * h * (1 + BULGE_SPEED * speed)
    const reach = (BULGE_REACH * d) / 2
    thumb.style.translate = `${shown.toFixed(2)}px`
    track.style.left = `${(off - lead).toFixed(2)}px`
    track.style.right = `${(-stretch).toFixed(2)}px`
    fill.style.translate = `${(off + back).toFixed(2)}px`
    fill.style.width = `${(Math.max(tailAt, headAt) + d).toFixed(2)}px`

    // 尾部拉丝缩颈贝塞尔路径
    const lift = amp * FILL_BULGE
    if (gap > 0.5 || lift > 0.02) {
      const a = tailAt + r
      const b = headAt + r
      const rise = (pos: number) => lift * Math.exp(-(((pos - b) / Math.max(1, reach)) ** 2))
      const steps = Math.max(1, Math.round((a - r) / 6))
      let upper = ''
      let lower = ''
      for (let i = 0; i <= steps; i++) {
        const pos = r + ((a - r) * i) / steps
        const up = rise(pos)
        upper += `L${pos.toFixed(1)} ${(rim - up).toFixed(2)}`
        lower = `L${pos.toFixed(1)} ${(rim + d + up).toFixed(2)}${lower}`
      }
      let end = a
      let over = ''
      let under = ''
      if (gap > 0.5) {
        const waist = Math.min(NECK_SLOPE * gap, NECK_PINCH * r)
        const mid = (a + gap / 2).toFixed(1)
        const top = (rim + waist).toFixed(2)
        const low = (rim + d - waist).toFixed(2)
        over = `C${mid} ${top} ${mid} ${top} ${b.toFixed(1)} ${(rim - rise(b)).toFixed(2)}`
        under = `C${mid} ${low} ${mid} ${low} ${a.toFixed(1)} ${(rim + d + rise(a)).toFixed(2)}`
        end = b
      }
      const first = rise(r)
      const last = rise(end)
      const cap = (by: number) => `A${r} ${(r + by).toFixed(2)} 0 0 1 `
      fill.style.clipPath = `path('M${r} ${(rim - first).toFixed(2)}${upper}${over}${cap(last)}${end.toFixed(1)} ${(rim + d + last).toFixed(2)}${under}${lower}${cap(first)}${r} ${(rim - first).toFixed(2)}Z')`
      shaped = true
    } else if (shaped) {
      fill.style.clipPath = REST_CLIP
      shaped = false
    }

    const out = Math.max(tailAt, headAt) - 0.5
    const show = lerp(lensOn ? clamp(press.x) : 0, 1, clamp(out / FILL_SHOWN))
    const veil = show < 0.01 ? 'hidden' : show > 0.99 ? '' : String(+show.toFixed(3))
    if (veil !== fillVeil) {
      fillVeil = veil
      fill.style.visibility = veil === 'hidden' ? 'hidden' : ''
      fill.style.opacity = veil === 'hidden' ? '' : veil
    }

    // 轨道薄膜随拇指位置动态鼓包
    const width = W - off + lead + stretch
    if (amp > 0.02 && width - h > 1) {
      const R = h / 2
      const centre = pad + shown + d / 2 - off + lead
      const rise = (pos: number) => amp * Math.exp(-(((pos - centre) / Math.max(1, reach)) ** 2))
      const steps = Math.max(2, Math.round((width - h) / 6))
      let upper = ''
      let lower = ''
      for (let i = 0; i <= steps; i++) {
        const pos = R + ((width - h) * i) / steps
        const up = rise(pos)
        upper += `L${pos.toFixed(1)} ${(margin - up).toFixed(2)}`
        lower = `L${pos.toFixed(1)} ${(margin + h + up).toFixed(2)}${lower}`
      }
      const start = rise(R)
      const end = rise(width - R)
      const cap = (by: number) => `A${R} ${(R + by).toFixed(2)} 0 0 1 `
      bed.style.clipPath = `path('M${R} ${(margin - start).toFixed(2)}${upper}${cap(end)}${(width - R).toFixed(1)} ${(margin + h + end).toFixed(2)}${lower}${cap(start)}${R} ${(margin - start).toFixed(2)}Z')`
      bulged = true
    } else if (bulged) {
      bed.style.clipPath = REST_CLIP
      bulged = false
    }

    labelEl.style.translate = `${shift.toFixed(2)}px`
    labelEl.style.opacity = fade
    copy.style.translate = `${(shift - off - back).toFixed(2)}px`
    copy.style.opacity = fade
    statusEl.style.opacity = String(+smooth(0.5, 1, c).toFixed(3))

    const u = +clamp(dissolve.x).toFixed(3)
    done.style.opacity = lensOn ? '0' : String(+Math.sqrt(u).toFixed(3))
    bed.style.opacity = u > 0 ? String(+(1 - u).toFixed(3)) : ''
    disc.style.opacity = u > 0 && !lensOn ? String(+(1 - u).toFixed(3)) : ''
    root.setAttribute('aria-valuenow', String(Math.round(p * 100)))
  }

  const stopLens = () => {
    if (!lensOn) return
    lensOn = false
    press.x = press.v = 0
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
    view.dirty = true
  }

  const startLens = () => {
    if (lensOn || !engine || !view.visible || isGlassReducedMotion()) return
    measure()
    lensOn = true
  }

  const commit = () => {
    locked = true
    input = 'none'
    root.style.cursor = ''
  }

  const tick = (dt: number, still: boolean) => {
    let goal = locked ? travel : 0
    if (input === 'drag') {
      goal = dragGoal < 0 ? (pad * dragGoal) / (d / 2 - dragGoal) : Math.min(dragGoal, travel)
    } else if (input === 'keys') {
      goal = keyValue * travel
    } else if (input === 'hold') {
      hold = still ? 1 : Math.min(1, hold + dt / HOLD_SECONDS)
      goal = hold * travel
      if (hold >= 1) commit()
    }
    let moving = false
    if (still || reducedMotion.value) {
      x.x = tail.x = goal
      x.v = tail.v = swell.x = swell.v = 0
      stopLens()
    } else {
      const following = input === 'drag' || input === 'hold'
      if (input !== 'none') homing = false
      const a = stepSpring(x, goal, following ? SPRINGS.drag : homing ? HOME_SPRING : SPRINGS.slide, dt)
      if (!a) homing = false
      const open = lensOn && (following || Math.abs(x.x - goal) > d * 0.06)
      const b = lensOn && stepSpring(press, open ? 1 : 0, SPRINGS.press, dt)
      if (lensOn) {
        if (!open) delete root.dataset.glassTraveling
        else if ('glassMoving' in root.dataset) root.dataset.glassTraveling = ''
      }
      const c = stepSpring(tail, x.x, TAIL, dt)
      const e = stepSpring(swell, following ? 1 : 0, MEMBRANE, dt)
      moving = a || b || c || e
    }
    if (locked && !arrived && !reopening && Math.abs(x.x - travel) <= Math.max(2, d * 0.08)) {
      arrived = true
      void runConfirm()
    }
    const collapseTarget = arrived ? 1 : 0
    const closing = still || reducedMotion.value
      ? ((collapse.x = collapseTarget), (collapse.v = 0), false)
      : stepSpring(collapse, collapseTarget, DRAW_SPRING, dt)
    let freed = false
    if (reopening && collapse.x <= REOPEN) {
      reopening = locked = false
      freed = homing = true
    }
    const confirmed = status.value === 'success' && input === 'none' && collapse.x > DRAWN
    const dissolveGoal = confirmed ? 1 : 0
    const dissolving = still || reducedMotion.value
      ? ((dissolve.x = dissolveGoal), (dissolve.v = 0), false)
      : stepSpring(dissolve, dissolveGoal, DISSOLVE, dt)
    writeDom()
    return moving || closing || dissolving || freed || (input === 'hold' && !still)
  }

  let raf = 0
  let last = 0
  const fallbackLoop = (now: number) => {
    raf = 0
    const dt = last ? Math.min((now - last) / 1000, 1 / 30) : 1 / 60
    last = now
    if (tick(dt, isGlassReducedMotion())) raf = requestAnimationFrame(fallbackLoop)
    else last = 0
  }
  const wake = () => {
    if (engine) engine.wake()
    else if (!raf) raf = requestAnimationFrame(fallbackLoop)
  }

  const view: GlassView = {
    canvas,
    ctx,
    dirty: false,
    visible: true,
    step: tick,
    lens: (refresh) => {
      if (!lensOn || !engine) return null
      if (refresh) measure()
      const cfg = resolveGlassOptics()
      const p = clamp(press.x, -0.1, 1.12)
      const pc = clamp(press.x)
      const baseFrost = clamp(cfg.frost, 0, 0.6)
      const frost = clamp(1 - pc + baseFrost * 0.2 * pc)
      // 收紧外扩画布安全边界，不向轨道外溢光晕，防止贴边被 HRGN 裁切
      const padX = Math.round(d * 0.45 + 8)
      const padTop = Math.round(d * 0.22 + 5)
      const padBottom = Math.round(d * 0.52 + 6)
      const box = root.getBoundingClientRect()
      const cx = pad + shown + d / 2
      const gl = engine
      const bevelScale = clamp(cfg.bevel / 54, 0.25, 1.6)
      return {
        left: -padX,
        top: -padTop,
        width: W + 2 * padX,
        height: h + padTop + padBottom,
        unit: Math.max(12, d) / OPTION_UNITS,
        cx: padX + cx,
        cy: padTop + h / 2,
        hx: (d / 2) * (1 + SWELL * p) * stretchX,
        hy: (d / 2) * (1 + SWELL * p) * stretchY,
        radius: 999,
        bodyX: 0,
        bevel: lerp(OPTION_UNITS * 0.42, 62 * OPTICS, pc) * bevelScale,
        shadow: 0.11 * lerp(0.55, 1, pc),
        shadowSoftness: 24 * OPTICS * lerp(0.6, 1, pc),
        shadowOffset: 14 * OPTICS * lerp(0.5, 1, pc),
        strength: 1,
        tune: {
          mirror: cfg.mirror,
          rim: cfg.specular,
          fresnel: cfg.specular,
          reflection: cfg.specular,
          caustic: cfg.caustic,
          frostEdge: baseFrost > 0.001 ? 1.65 : 1,
        },
        color: mixRgb(color, fillColor, clamp(dissolve.x)),
        surface,
        edgeClear: 0,
        refraction: {
          paint: (back) => {
            back.translate(padX, padTop)
            drawDom(back, root, {
              origin: box,
              skip: (el) => el === canvas || el === thumb,
              onStale: () => {
                view.dirty = true
                gl.wake()
              },
            })
          },
          refract: lerp(6, cfg.refract * 1.32, pc) * OPTICS * lerp(0.06, 1, pc),
          magnify: cfg.magnify * pc,
          dispersion: cfg.dispersion * pc,
          blurCenter: lerp(0.35, 3.6, frost),
          blurEdge: lerp(2.0 + baseFrost * 2.0, 3.6, frost),
          blur: baseFrost > 0.001 ? baseFrost * 4.5 * pc : 0,
          blurMix: baseFrost > 0.001 ? clamp(baseFrost * 1.4, 0, 0.85) : 1,
          frost,
          part: true,
        },
        cursorLight: true,
        pointerLight: false,
        screenX: box.left + cx,
        screenY: box.top + h / 2,
      }
    },
    drawn: () => {
      if (!lensOn || 'glassMoving' in root.dataset) return
      root.dataset.glassMoving = ''
      if (input !== 'none' || press.x > 0.05) root.dataset.glassTraveling = ''
    },
    lost: () => {
      engine = null
      stopLens()
      wake()
    },
  }

  const usable = () => !locked && !props.disabled && status.value === 'idle'
  const localX = (e: PointerEvent) => e.clientX - root.getBoundingClientRect().left

  const onDown = (e: PointerEvent) => {
    if (e.button !== 0 || input === 'drag' || !usable()) return
    const at = localX(e)
    const left = pad + x.x
    if (at < left - 12 || at > left + d + 12) return
    input = 'drag'
    finger = e.pointerId
    grab = at - x.x
    dragGoal = x.x
    trail = [{ x: x.x, t: e.timeStamp }]
    try {
      root.setPointerCapture(e.pointerId)
    } catch {
      // 忽略脚本合成事件捕获失败
    }
    root.style.cursor = 'grabbing'
    startLens()
    wake()
  }

  const onMove = (e: PointerEvent) => {
    if (input !== 'drag' || e.pointerId !== finger) return
    dragGoal = localX(e) - grab
    const t = e.timeStamp
    trail.push({ x: dragGoal, t })
    while (trail.length > 2 && t - trail[0].t > FLICK.window) trail.shift()
    if (dragGoal >= travel) commit()
    wake()
  }

  const onUp = (e: PointerEvent) => {
    if (input !== 'drag' || e.pointerId !== finger) return
    finger = -1
    root.style.cursor = ''
    const way = clamp(dragGoal, 0, travel) / travel
    const first = trail[0]
    const span = first ? e.timeStamp - first.t : 0
    const speed = first && span > 0 && span <= FLICK.window * 2 ? (dragGoal - first.x) / span : 0
    trail = []
    if (e.type === 'pointerup' && (way >= props.threshold || (way >= FLICK.from && speed >= FLICK.speed))) {
      commit()
    } else {
      input = 'none'
    }
    wake()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (!usable()) return
    const k = e.key
    const step = k === 'ArrowRight' || k === 'ArrowUp' ? 0.15 : k === 'ArrowLeft' || k === 'ArrowDown' ? -0.15 : 0
    const holds = k === ' ' || k === 'Enter'
    if (!step && !holds && k !== 'Home' && k !== 'End') return
    e.preventDefault()
    if (input === 'drag' || (holds && e.repeat)) return
    if (holds) {
      input = 'hold'
      hold = clamp(x.x / travel)
    } else {
      keyValue = k === 'Home' ? 0 : k === 'End' ? 1 : clamp((input === 'keys' ? keyValue : 0) + step)
      input = 'keys'
      if (keyValue >= 0.999) commit()
      else if (keyValue <= 0.001) input = 'none'
    }
    startLens()
    wake()
  }

  const letGo = () => {
    if (input !== 'hold' && input !== 'keys') return
    input = 'none'
    wake()
  }

  const onKeyUp = (e: KeyboardEvent) => {
    if (input === 'hold' && (e.key === ' ' || e.key === 'Enter')) letGo()
  }

  unlockController = () => {
    if (!locked) return
    arrived = false
    reopening = true
    input = 'none'
    wake()
  }
  wakeController = wake

  root.addEventListener('pointerdown', onDown)
  root.addEventListener('pointermove', onMove)
  root.addEventListener('pointerup', onUp)
  root.addEventListener('pointercancel', onUp)
  root.addEventListener('keydown', onKeyDown)
  root.addEventListener('keyup', onKeyUp)
  root.addEventListener('blur', letGo)

  const io = new IntersectionObserver(([entry]) => {
    view.visible = entry.isIntersecting
    if (view.visible) {
      startLens()
      view.dirty = true
      wake()
    }
  })
  io.observe(root)

  const ro = new ResizeObserver(() => {
    measure()
    writeDom()
    if (lensOn) view.dirty = true
    wake()
  })
  ro.observe(root)

  measure()
  writeDom()
  engine?.add(view)

  teardown = () => {
    engine?.remove(view)
    cancelAnimationFrame(raf)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    io.disconnect()
    ro.disconnect()
    root.removeEventListener('pointerdown', onDown)
    root.removeEventListener('pointermove', onMove)
    root.removeEventListener('pointerup', onUp)
    root.removeEventListener('pointercancel', onUp)
    root.removeEventListener('keydown', onKeyDown)
    root.removeEventListener('keyup', onKeyUp)
    root.removeEventListener('blur', letGo)
    root.style.cursor = ''
    delete root.dataset.glassMoving
    delete root.dataset.glassTraveling
    unlockController = null
    wakeController = null
  }
}

function unmountSlide() {
  if (teardown) {
    teardown()
    teardown = null
  }
}

watch(isCrystal, () => {
  void nextTick(mountSlide)
})

watch(
  () => ({ ...glassOptics }),
  () => {
    wakeController?.()
  },
  { deep: true },
)

onMounted(() => {
  alive = true
  void nextTick(mountSlide)
})

onBeforeUnmount(() => {
  alive = false
  clearTimeout(resetTimer)
  unmountSlide()
})
</script>

<template>
  <div
    ref="root"
    role="slider"
    class="liquid-slide-confirm"
    :class="[`is-${tone}`, `is-${status}`, { 'is-compact': compact, 'is-disabled': disabled }]"
    :tabindex="disabled ? -1 : 0"
    :aria-label="label"
    :aria-valuemin="0"
    :aria-valuemax="100"
    :aria-valuenow="status === 'idle' ? 0 : 100"
    :aria-valuetext="statusText || undefined"
    :aria-busy="status === 'pending' || undefined"
    :aria-disabled="disabled || status !== 'idle' || undefined"
  >
    <canvas ref="canvas" class="liquid-slide-canvas" aria-hidden="true" />
    <span ref="track" class="liquid-slide-track" aria-hidden="true">
      <span ref="bed" class="liquid-slide-bed" :style="{ clipPath: REST_CLIP }" />
      <span ref="done" class="liquid-slide-done" />
      <span ref="statusEl" class="liquid-slide-status">{{ lastStatus }}</span>
    </span>
    <span ref="labelEl" class="liquid-slide-label" aria-hidden="true">
      {{ label }}
    </span>
    <span ref="fill" class="liquid-slide-fill" :style="{ clipPath: REST_CLIP }" aria-hidden="true">
      <span ref="copy" class="liquid-slide-copy">{{ label }}</span>
    </span>
    <span ref="thumb" class="liquid-slide-thumb" aria-hidden="true">
      <span ref="disc" class="liquid-slide-disc" />
      <svg
        v-if="status === 'pending'"
        class="liquid-slide-icon is-spin"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.4"
        stroke-linecap="round"
      >
        <path d="M21 12a9 9 0 1 1-6.22-8.56" />
      </svg>
      <svg
        v-else-if="status === 'success'"
        class="liquid-slide-icon is-check"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.5"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M4.5 12.75l6 6 9-13.5" />
      </svg>
      <svg
        v-else
        class="liquid-slide-icon"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.25"
        stroke-linecap="round"
        stroke-linejoin="round"
      >
        <path d="M9.5 5.5L16 12L9.5 18.5" />
      </svg>
    </span>
  </div>
</template>

<style scoped>
.liquid-slide-confirm {
  --slide-fill-bg: #ef4444;
  --slide-fill-ink: #ffffff;
  position: relative;
  display: block;
  width: 100%;
  min-width: 156px;
  height: 38px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 550;
  color: var(--text-2, #4b5565);
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
  outline: none;
  -webkit-tap-highlight-color: transparent;
}

.liquid-slide-confirm.is-compact {
  height: 36px;
  font-size: 11.5px;
}

.liquid-slide-confirm.is-accent {
  --slide-fill-bg: #3291ff;
  --slide-fill-ink: #ffffff;
}

.liquid-slide-confirm.is-disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.liquid-slide-confirm:focus-visible {
  outline: 2px solid var(--accent, #7dd3fc);
  outline-offset: 2px;
}

.liquid-slide-canvas {
  position: absolute;
  z-index: 30;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}

.liquid-slide-track {
  position: absolute;
  inset: 0;
}

.liquid-slide-bed {
  position: absolute;
  left: 0;
  right: 0;
  top: -6px;
  bottom: -6px;
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.06);
  border: 1px solid rgba(15, 23, 42, 0.08);
}

.liquid-slide-done {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: var(--slide-fill-bg);
  opacity: 0;
}

.liquid-slide-status {
  position: absolute;
  top: 0;
  right: 100%;
  height: 100%;
  padding-right: 10px;
  display: inline-flex;
  align-items: center;
  white-space: nowrap;
  color: var(--text, #141923);
  opacity: 0;
}

.liquid-slide-label {
  position: absolute;
  inset: 0 8px 0 34px;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  white-space: nowrap;
  pointer-events: none;
}

.liquid-slide-fill {
  position: absolute;
  top: -2px;
  left: 4px;
  width: 30px;
  height: 42px;
  border-radius: 999px;
  background: var(--slide-fill-bg);
  color: var(--slide-fill-ink);
  overflow: hidden;
  pointer-events: none;
}

.liquid-slide-confirm.is-compact .liquid-slide-fill {
  width: 28px;
  height: 40px;
}

.liquid-slide-copy {
  position: absolute;
  top: 2px;
  left: 32px;
  height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
  white-space: nowrap;
  overflow: hidden;
}

.liquid-slide-confirm.is-compact .liquid-slide-copy {
  height: 36px;
}

.liquid-slide-thumb {
  position: absolute;
  top: 4px;
  left: 4px;
  width: 30px;
  height: 30px;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #141923;
  pointer-events: none;
  transition: color 140ms ease;
}

.liquid-slide-confirm.is-compact .liquid-slide-thumb {
  width: 28px;
  height: 28px;
}

.liquid-slide-confirm[data-glass-traveling] .liquid-slide-thumb,
.liquid-slide-confirm.is-success .liquid-slide-thumb {
  color: var(--slide-fill-ink);
}

.liquid-slide-disc {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: #ffffff;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.18), 0 3px 8px rgba(15, 23, 42, 0.1);
  transition: opacity 120ms ease;
}

.liquid-slide-confirm[data-glass-moving] .liquid-slide-disc {
  opacity: 0;
}

.liquid-slide-icon {
  position: relative;
  z-index: 1;
  width: 14px;
  height: 14px;
  flex: none;
}

.liquid-slide-icon.is-spin {
  animation: liquid-slide-spin 0.85s linear infinite;
}

@keyframes liquid-slide-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
