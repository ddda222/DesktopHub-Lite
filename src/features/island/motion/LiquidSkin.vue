<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { gsap } from '@/lib/gsapMotion'
import { buildNotchPath, resolveAutoEarTension, type NotchAnchor } from '../notchPath'

// [theme:letterpress] begin
import { inject } from 'vue'
import { deckleEdgeCommands } from '../notchPath'
// [theme:letterpress] end

// [theme:clay] begin
import { buildClayFloatingContour, type ClayCorner, type ClayDent } from '../contours/clay'
// [theme:clay] end

// [theme:cassette] begin
import { buildCassetteContour } from '../notchPath'
// [theme:cassette] end

// [theme:bamboo] begin
import { buildBambooContour } from '../notchPath'
// [theme:bamboo] end

// [theme:racing] begin
/** 疾速赛车悬浮形态：闭合前倾平行四边形（与贴顶轮廓同一套几何，四边参与描边）。 */
function buildRacingFacePath(w: number, h: number, expandRatio: number, line: boolean, inset = 0.5): string {
  const s = Math.max(0.25, inset)
  const yTop = s
  const yLip = Math.max(yTop + 1, h - s)
  const lip = Math.min(line ? 0 : 4, (yLip - yTop) * 0.3)
  const yMain = yLip - lip
  const slant = Math.max(2, Math.min(line ? 6 : 14 + 8 * expandRatio, (w - 4) / 2, (yLip - yTop) * 0.9))
  const chamfer = Math.min(4, slant * 0.5)
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - chamfer - 2))
  const segs = [`M ${s} ${yTop}`, `H ${w - s}`, `L ${w - s - slant} ${yMain}`, `H ${s + lipW + chamfer}`]
  if (lip > 0) segs.push(`L ${s + lipW} ${yLip}`, `H ${s}`)
  segs.push('Z')
  return segs.join(' ')
}
/** 悬浮形态顶边 1px 亮边（切面深度策略的一部分）。 */
function buildRacingSheenPath(w: number, expandRatio: number, inset = 0.5): string {
  const s = Math.max(0.25, inset)
  const x1 = s + 2
  const x2 = Math.max(x1, w - s - (14 + 8 * expandRatio) - 2)
  return `M ${x1} ${s + 0.9} H ${x2}`
}
/** 悬浮形态底边微光高光线（避开下护板与进气口斜切）。 */
function buildRacingHemPath(w: number, h: number, expandRatio: number, inset = 0.5): string {
  const s = Math.max(0.25, inset)
  const slant = 14 + 8 * expandRatio
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - 6))
  const x1 = s + lipW + 6
  const x2 = Math.max(x1, w - s - slant - 6)
  return x2 > x1 ? `M ${x1} ${h - s - 4.8} H ${x2}` : ''
}
// [theme:racing] end

export type IslandVariant =
  | 'standard'
  | 'telemetry'
  | 'mecha'
  | 'pixel'
  | 'blueprint'
  | 'neon'
  | 'liquid-glass'
  // [theme:letterpress] begin
  | 'letterpress'
  // [theme:letterpress] end
  // [theme:clay] begin
  | 'clay'
  // [theme:clay] end
  // [theme:cassette] begin
  | 'cassette'
  // [theme:cassette] end
  // [theme:bamboo] begin
  | 'bamboo'
  // [theme:bamboo] end
  // [theme:racing] begin
  | 'racing'
  // [theme:racing] end
export type BreathState = 'idle' | 'expanding' | 'working' | 'question'

/** 悬浮形态下，标准圆角底座在几何运动时交由 CSS 图层承担；贴顶刘海形态与所有器物主题均逐帧绘制单路径 SVG。 */
const SUSPENDED_FLOATING_VARIANTS = new Set<IslandVariant>(['standard'])

const props = withDefaults(defineProps<{
  width: number
  height: number
  shape: 'line' | 'compact' | 'expanded'
  variant?: IslandVariant
  moving?: boolean
  /** 外壳轮廓模式：floating 为经典悬浮胶囊/卡片，notch 为单路径零接缝贴顶刘海 */
  contourMode?: 'floating' | 'notch'
  /** 停靠位置（贴顶模式下决定左右肩部是否平直贴屏边） */
  anchor?: NotchAnchor
  /** 可选自定义圆角半径（px）；floating 标准/液态玻璃分支优先采用，与 LiquidGlassBackdrop 对齐 */
  radius?: number
  /** split 模式下方悬浮卡片样式（pixel 主题呈现暗绿液晶内屏硬边框） */
  splitCard?: boolean
  /** 可选流体耳翼张力系数（未传时按展开度与运动态自动微调） */
  earTension?: number
  /** 单路径边缘微呼吸高光状态（idle 态零渲染零功耗） */
  breathState?: BreathState
  /** 减弱动效模式开关 */
  reduced?: boolean
}>(), {
  variant: 'standard',
  moving: false,
  contourMode: 'floating',
  anchor: 'center',
  splitCard: false,
  breathState: 'idle',
  reduced: false
})


/* ── 陶土手作活性机关（全部只在运动期 / 任务期挂载，稳态零 rAF、零常驻属性） ── */

/** 按压凹陷：稳态为 null（路径不含凹陷，零额外开销）；仅按下 120ms / 回弹 380ms 期间非空。 */
const clayDent = shallowRef<ClayDent | null>(null)
const clayDentProxy = { depth: 0, corner: 'topLeft' as ClayCorner }
let clayDentTween: gsap.core.Tween | null = null

/** 釉面流光：仅在 working 态挂载的 1.5px 高光描边（每 2.4s 沿轮廓走一圈）。 */
const clayGlazeActive = ref(false)
const clayGlazeEl = ref<SVGPathElement | null>(null)
let clayGlazeLoop: gsap.core.Timeline | null = null
let clayWatchStop: (() => void) | null = null
let clayHost: HTMLElement | null = null

function applyClayDent(): void {
  clayDent.value = clayDentProxy.depth > 0.05
    ? { corner: clayDentProxy.corner, depth: clayDentProxy.depth }
    : null
}

function onClayPointerDown(event: PointerEvent): void {
  if (props.variant !== 'clay' || props.shape !== 'expanded' || isNotchContour.value || isMotionReduced()) return
  if (event.button !== 0 || !clayHost) return
  const box = clayHost.getBoundingClientRect()
  if (box.width <= 0 || box.height <= 0) return
  const vertical = event.clientY - box.top < box.height / 2 ? 'top' : 'bottom'
  const horizontal = event.clientX - box.left < box.width / 2 ? 'Left' : 'Right'
  clayDentTween?.kill()
  clayDentProxy.corner = `${vertical}${horizontal}` as ClayCorner
  // 按下：120ms 局部内凹 3px（改写被按那一角的两枚贝塞尔控制点）
  clayDentTween = gsap.to(clayDentProxy, { depth: 3, duration: 0.12, ease: 'power2.out', overwrite: true, onUpdate: applyClayDent })
}

function releaseClayDent(): void {
  if (!clayDentTween && clayDentProxy.depth === 0) return
  clayDentTween?.kill()
  // 松手：380ms elastic.out 回弹，回弹结束后回到稳态 null
  clayDentTween = gsap.to(clayDentProxy, {
    depth: 0,
    duration: 0.38,
    ease: 'elastic.out(1, 0.55)',
    overwrite: true,
    onUpdate: applyClayDent,
    onComplete: () => {
      clayDentTween = null
      clayDent.value = null
    }
  })
}

function stopClayGlazeLoop(): void {
  clayGlazeLoop?.kill()
  clayGlazeLoop = null
  if (clayGlazeEl.value) {
    gsap.killTweensOf(clayGlazeEl.value)
    gsap.set(clayGlazeEl.value, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,willChange' })
  }
  clayGlazeActive.value = false
}

function startClayGlazeLoop(): void {
  if (isMotionReduced() || props.shape === 'line') return
  stopClayGlazeLoop()
  clayGlazeActive.value = true
  void nextTick(() => {
    const el = clayGlazeEl.value
    if (!el || unmounted) {
      clayGlazeActive.value = false
      return
    }
    let totalLen = 360
    try {
      const measured = el.getTotalLength()
      if (Number.isFinite(measured) && measured > 0) totalLen = Math.max(48, Math.round(measured))
    } catch {
      totalLen = 360
    }
    const dashLen = Math.max(24, Math.round(totalLen * 0.22))
    gsap.set(el, { strokeDasharray: `${dashLen} ${totalLen}`, strokeDashoffset: dashLen, opacity: 0 })
    // 一圈 1.8s + 0.6s 间歇 = 2.4s 循环
    clayGlazeLoop = gsap.timeline({ repeat: -1, repeatDelay: 0.6 })
    clayGlazeLoop
      .to(el, { opacity: 0.9, duration: 0.12, ease: 'power2.out' }, 0)
      .to(el, { strokeDashoffset: -totalLen, duration: 1.8, ease: 'sine.inOut' }, 0)
      .to(el, { opacity: 0, duration: 0.24, ease: 'power2.in' }, 1.56)
  })
}

// 顶层标记块位于 props 声明之前：副作用一律延后到 onMounted 里注册（此时 props / contours 均已就绪）。
onMounted(() => {
  clayHost = svg.value?.parentElement ?? null
  clayHost?.addEventListener('pointerdown', onClayPointerDown, { capture: true, passive: true })
  window.addEventListener('pointerup', releaseClayDent, { passive: true })
  window.addEventListener('pointercancel', releaseClayDent, { passive: true })
  window.addEventListener('blur', releaseClayDent)
  clayWatchStop = watch(
    () => [props.breathState, props.shape, props.variant, props.reduced] as const,
    ([state, shape, variant, reduced]) => {
      if (variant !== 'clay' || reduced || isMotionReduced() || shape === 'line') {
        stopClayGlazeLoop()
        return
      }
      if (state === 'working') startClayGlazeLoop()
      else stopClayGlazeLoop()
    },
    { flush: 'post' }
  )
  if (props.variant === 'clay' && props.breathState === 'working' && !isMotionReduced() && props.shape !== 'line') {
    startClayGlazeLoop()
  }
})
onBeforeUnmount(() => {
  clayWatchStop?.()
  clayWatchStop = null
  clayHost?.removeEventListener('pointerdown', onClayPointerDown, { capture: true })
  window.removeEventListener('pointerup', releaseClayDent)
  window.removeEventListener('pointercancel', releaseClayDent)
  window.removeEventListener('blur', releaseClayDent)
  clayHost = null
  clayDentTween?.kill()
  clayDentTween = null
  stopClayGlazeLoop()
})

const isNotchContour = computed(() => props.contourMode === 'notch')
const suspendDuringMotion = computed(() =>
  !isNotchContour.value && props.moving && SUSPENDED_FLOATING_VARIANTS.has(props.variant)
)

// 外壳的宽和高在动画期间同帧跟踪实际 DOM 尺寸，使单路径轮廓、仪表准星与霓虹灯管严丝合缝跟随缩放。
const svg = ref<SVGSVGElement | null>(null)
const reticlesEl = ref<SVGPathElement | null>(null)
const neonTubeEl = ref<SVGPathElement | null>(null)
const breathRimEl = ref<SVGPathElement | null>(null)
const expandSweepActive = ref(false)
const drawnSize = shallowRef({ width: Math.max(4, props.width), height: Math.max(4, props.height) })
let resize: ResizeObserver | undefined
let hasObserved = false
let unmounted = false
let breathTimeline: gsap.core.Timeline | null = null
let breathTween: gsap.core.Tween | null = null

function isMotionReduced(): boolean {
  return props.reduced ||
    document.documentElement.dataset.reducedMotion === '1' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

const showBreathRim = computed(() => {
  if (props.reduced || props.shape === 'line') return false
  return expandSweepActive.value || props.breathState !== 'idle'
})

function killBreathAnimation(): void {
  breathTimeline?.kill()
  breathTimeline = null
  breathTween?.kill()
  breathTween = null
  if (breathRimEl.value) {
    gsap.killTweensOf(breathRimEl.value)
    gsap.set(breathRimEl.value, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,transform,willChange' })
  }
}

function startBreathLoop(mode: 'working' | 'question'): void {
  const el = breathRimEl.value
  if (!el || isMotionReduced() || props.shape === 'line') return
  killBreathAnimation()
  const isQuestion = mode === 'question'
  breathTween = gsap.fromTo(
    el,
    { opacity: isQuestion ? 0.2 : 0.12 },
    {
      opacity: isQuestion ? 0.66 : 0.38,
      duration: isQuestion ? 1.15 : 1.55,
      repeat: -1,
      yoyo: true,
      ease: 'sine.inOut'
    }
  )
}

function playExpandSweep(): void {
  const el = breathRimEl.value
  if (!el || isMotionReduced() || props.shape === 'line') {
    expandSweepActive.value = false
    return
  }
  killBreathAnimation()
  let totalLen = 360
  try {
    const measured = el.getTotalLength()
    if (Number.isFinite(measured) && measured > 0) {
      totalLen = Math.max(48, Math.round(measured))
    }
  } catch {
    totalLen = 360
  }
  const dashLen = Math.max(24, Math.round(totalLen * 0.28))
  gsap.set(el, {
    strokeDasharray: `${dashLen} ${totalLen}`,
    strokeDashoffset: dashLen,
    opacity: 0
  })
  breathTimeline = gsap.timeline({
    onComplete: () => {
      breathTimeline = null
      expandSweepActive.value = false
      if (breathRimEl.value) {
        gsap.set(breathRimEl.value, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,transform,willChange' })
      }
      if (!isMotionReduced() && props.shape !== 'line' && (props.breathState === 'working' || props.breathState === 'question')) {
        startBreathLoop(props.breathState)
      }
    }
  })
  breathTimeline
    .to(el, { opacity: 0.86, duration: 0.09, ease: 'power2.out' }, 0)
    .to(el, { strokeDashoffset: -totalLen * 0.85, duration: 0.42, ease: 'power2.out' }, 0)
    .to(el, { opacity: 0, duration: 0.18, ease: 'power2.in' }, 0.24)
}

function applyObservedSize(nextW: number, nextH: number): void {
  if (nextW <= 0 || nextH <= 0) return
  if (suspendDuringMotion.value) return
  const threshold = props.moving ? 0.35 : 0.2
  if (
    Math.abs(nextW - drawnSize.value.width) >= threshold ||
    Math.abs(nextH - drawnSize.value.height) >= threshold
  ) {
    drawnSize.value = { width: nextW, height: nextH }
  }
}

watch(
  () => [props.width, props.height] as const,
  ([w, h]) => {
    if (!hasObserved && w > 0 && h > 0) {
      drawnSize.value = { width: w, height: h }
    }
  }
)

watch(
  () => props.moving,
  isMoving => {
    if (!isMoving && svg.value) {
      const box = svg.value.getBoundingClientRect()
      if (box.width > 0 && box.height > 0) {
        drawnSize.value = { width: box.width, height: box.height }
      }
    }
  },
  { flush: 'post' }
)

watch(
  () => props.shape,
  (nextShape, prevShape) => {
    if (nextShape === prevShape) return
    if (nextShape === 'line' || isMotionReduced()) {
      expandSweepActive.value = false
      killBreathAnimation()
      return
    }
    // 展开瞬间触发单次 420ms 边缘轻扫高光；若中途收起打断，立即中止残留扫光并恢复既有状态
    if (prevShape === 'compact' && nextShape === 'expanded') {
      expandSweepActive.value = true
      nextTick(() => {
        if (!unmounted && expandSweepActive.value) playExpandSweep()
      })
    } else if (prevShape === 'expanded' && nextShape === 'compact' && expandSweepActive.value) {
      expandSweepActive.value = false
      killBreathAnimation()
      if (props.breathState === 'working' || props.breathState === 'question') {
        startBreathLoop(props.breathState)
      }
    }
    if (prevShape === 'line') return
    // 展开与收起过渡时为星舰准星与霓虹内环增加顺滑呼吸流光，避免硬切换感。
    if (props.variant === 'telemetry' && reticlesEl.value) {
      gsap.fromTo(
        reticlesEl.value,
        { opacity: 0.48 },
        { opacity: 0.86, duration: 0.34, ease: 'power2.out', overwrite: 'auto' }
      )
    } else if (props.variant === 'neon' && neonTubeEl.value) {
      gsap.fromTo(
        neonTubeEl.value,
        { strokeDashoffset: nextShape === 'expanded' ? 24 : -24, opacity: 0.48 },
        { strokeDashoffset: 0, opacity: 0.76, duration: 0.38, ease: 'power2.out', overwrite: 'auto' }
      )
    }
  },
  { flush: 'post' }
)

watch(
  () => [props.breathState, props.shape, props.reduced] as const,
  ([state, shape, reduced]) => {
    if (reduced || isMotionReduced() || shape === 'line') {
      expandSweepActive.value = false
      killBreathAnimation()
      return
    }
    if (state === 'expanding') {
      expandSweepActive.value = true
      playExpandSweep()
    } else if (state === 'working' || state === 'question') {
      if (!expandSweepActive.value) {
        startBreathLoop(state)
      }
    } else if (!expandSweepActive.value) {
      killBreathAnimation()
    }
  },
  { flush: 'post' }
)

// [theme:racing] begin
// 拉花流光：一条 3px 白色斜纹带沿顶边自左向右高速掠过（strokeDashoffset 420 → 0，260ms power3.out）。
// 仅在展开瞬间与状态切换时挂载，动画结束立即卸载，稳态零开销。
const rcStripeEl = ref<SVGPathElement | null>(null)
const rcStripeActive = ref(false)
let rcStripeTween: gsap.core.Tween | null = null

function killRacingStripe(): void {
  rcStripeTween?.kill()
  rcStripeTween = null
  if (rcStripeEl.value) {
    gsap.killTweensOf(rcStripeEl.value)
    gsap.set(rcStripeEl.value, { clearProps: 'strokeDasharray,strokeDashoffset,opacity' })
  }
  rcStripeActive.value = false
}

function playRacingStripe(): void {
  if (props.variant !== 'racing' || props.shape === 'line' || isMotionReduced()) {
    killRacingStripe()
    return
  }
  killRacingStripe()
  rcStripeActive.value = true
  void nextTick(() => {
    const el = rcStripeEl.value
    if (!el || unmounted) {
      rcStripeActive.value = false
      return
    }
    gsap.set(el, { strokeDasharray: '120 420', strokeDashoffset: 420, opacity: 0.95 })
    rcStripeTween = gsap.to(el, {
      strokeDashoffset: 0,
      duration: 0.26,
      ease: 'power3.out',
      onComplete: () => {
        rcStripeTween = null
        rcStripeActive.value = false
      }
    })
  })
}

watch(
  () => [props.variant, props.shape, props.breathState] as const,
  ([variant, shape, state], prev) => {
    if (variant !== 'racing') return
    if (shape === 'line' || state === 'idle') {
      killRacingStripe()
      return
    }
    // 展开瞬间与每次状态切换各触发一次；同一状态内不重复。
    if (!prev || prev[1] !== shape || prev[2] !== state) playRacingStripe()
  },
  { flush: 'post' }
)
// [theme:racing] end

onMounted(() => {
  if (!svg.value) return
  const initialBox = svg.value.getBoundingClientRect()
  if (initialBox.width > 0 && initialBox.height > 0) {
    hasObserved = true
    drawnSize.value = { width: initialBox.width, height: initialBox.height }
  }
  resize = new ResizeObserver(([entry]) => {
    if (!entry) return
    hasObserved = true
    // ResizeObserver 在浏览器每帧绘制前触发，直接同步 drawnSize 可实现零帧滞后的单路径变形。
    applyObservedSize(entry.contentRect.width, entry.contentRect.height)
  })
  resize.observe(svg.value)
  if (!isMotionReduced() && props.shape !== 'line') {
    if (props.breathState === 'expanding') {
      expandSweepActive.value = true
      playExpandSweep()
    } else if (props.breathState === 'working' || props.breathState === 'question') {
      startBreathLoop(props.breathState)
    }
  }
})
onBeforeUnmount(() => {
  unmounted = true
  resize?.disconnect()
  killBreathAnimation()
  // [theme:letterpress] begin
  killInkAnimation()
  // [theme:letterpress] end
  if (reticlesEl.value) gsap.killTweensOf(reticlesEl.value)
  if (neonTubeEl.value) gsap.killTweensOf(neonTubeEl.value)
  // [theme:racing] begin
  killRacingStripe()
  // [theme:racing] end
})

// [theme:bamboo] begin
/** 竹缝间距（px）：竹片之间每 26px 一道 1px 竖向竹缝。 */
const BAMBOO_SEAM_PITCH = 26
/** 竹缝扫光单次最多点亮 14 条。 */
const BAMBOO_SWEEP_MAX = 14
const bambooSweepGroup = ref<SVGGElement | null>(null)
const bambooSweepActive = ref(false)
let bambooSweepTimeline: gsap.core.Timeline | null = null

/** 竹简的竖向竹缝、上下竹片边线与细线态绳结（纯视觉，坐标随实际外壳尺寸逐帧跟随）。 */
const bambooSeams = computed(() => {
  const f = (n: number): number => Math.round(n * 100) / 100
  const w = Math.max(4, drawnSize.value.width)
  const h = Math.max(4, drawnSize.value.height)
  const line = props.shape === 'line'
  const midX = f(w / 2)
  const midY = f(h / 2)
  if (line) {
    // 细线态：退化为一条 2px 竹片 + 中点一个 4px 绳结。
    const x1 = 4
    const x2 = Math.max(x1, w - 4)
    return {
      seams: [] as string[],
      rails: `M ${x1} ${midY} H ${f(midX - 3.5)} M ${f(midX + 3.5)} ${midY} H ${x2}`,
      railHi: '',
      knotX: midX,
      knotY: midY,
      seamLen: 0
    }
  }
  const notch = isNotchContour.value
  const r = notch ? 0 : Math.max(0, Math.min(22, h / 2, (h - 1) / 2, (w - 3) / 2))
  const y1 = f(Math.min(3, h / 2 - 0.5))
  const y2 = f(Math.max(y1 + 1, h - y1))
  const rx1 = f(0.5 + r + 3)
  const rx2 = f(Math.max(rx1, w - 0.5 - r - 3))
  const rails = `M ${rx1} ${y1} H ${rx2} M ${rx1} ${y2} H ${rx2}`
  const railHi = y2 - y1 > 3 ? `M ${rx1} ${f(y1 + 1)} H ${rx2} M ${rx1} ${f(y2 - 1)} H ${rx2}` : ''
  const sx1 = rx1 + 6
  const sx2 = rx2 - 6
  const count = sx2 > sx1 ? Math.floor((sx2 - sx1) / BAMBOO_SEAM_PITCH) + 1 : 0
  const start = midX - ((count - 1) * BAMBOO_SEAM_PITCH) / 2
  const seams: string[] = []
  for (let i = 0; i < count; i++) seams.push(`M ${f(start + i * BAMBOO_SEAM_PITCH)} ${y1} V ${y2}`)
  return { seams, rails, railHi, knotX: midX, knotY: midY, seamLen: f(y2 - y1) }
})

/** 扫光只点亮至多 14 条竹缝（超过时等距抽取），保证从左到右一次扫完。 */
const bambooSweepSeams = computed(() => {
  const all = bambooSeams.value.seams
  if (all.length <= BAMBOO_SWEEP_MAX) return all
  const stride = Math.ceil(all.length / BAMBOO_SWEEP_MAX)
  return all.filter((_, i) => i % stride === 0)
})

function killBambooSweep(): void {
  bambooSweepTimeline?.kill()
  bambooSweepTimeline = null
  bambooSweepActive.value = false
}

/** 展开瞬间的竹缝扫光：1px 亮线从左到右逐条点亮（逐条延迟 ≤24ms，总时长 ≤280ms），只在展开瞬间运行一次。 */
function playBambooSweep(): void {
  if (isMotionReduced() || props.shape === 'line') {
    bambooSweepActive.value = false
    return
  }
  bambooSweepActive.value = true
  nextTick(() => {
    if (unmounted || !bambooSweepActive.value) return
    const group = bambooSweepGroup.value
    const els = group ? Array.from(group.querySelectorAll('path')) : []
    if (!els.length) {
      bambooSweepActive.value = false
      return
    }
    const len = Math.max(2, bambooSeams.value.seamLen)
    const step = Math.min(24, Math.floor(140 / Math.max(1, els.length - 1))) / 1000
    const timeline = gsap.timeline({
      onComplete: () => {
        bambooSweepTimeline = null
        bambooSweepActive.value = false
      }
    })
    els.forEach((el, i) => {
      gsap.set(el, { strokeDasharray: `${len} ${len}`, strokeDashoffset: len, opacity: 1 })
      timeline.to(el, { strokeDashoffset: 0, duration: 0.08, ease: 'none' }, i * step)
      timeline.to(el, { opacity: 0, duration: 0.06, ease: 'power1.out' }, i * step + 0.08)
    })
    bambooSweepTimeline = timeline
  })
}

watch(
  () => props.shape,
  (nextShape, prevShape) => {
    if (props.variant !== 'bamboo' || nextShape === prevShape) return
    if (nextShape === 'line' || isMotionReduced()) {
      killBambooSweep()
      return
    }
    if (prevShape === 'compact' && nextShape === 'expanded') playBambooSweep()
    else if (nextShape === 'compact') killBambooSweep()
  },
  { flush: 'post' }
)
onBeforeUnmount(killBambooSweep)
// [theme:bamboo] end

const uid = useId().replace(/[^a-z0-9-]/gi, '')
const gradient = 'island-hem-' + uid
const gridPattern = 'island-grid-' + uid
const neonGradient = 'island-neon-' + uid
const glassRimGradient = 'island-glass-rim-' + uid

/** 圆角矩形轮廓；霓虹灯管等圆角样式共用，半径按可用尺寸收紧。 */
function roundedRect(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2))
  return `M ${x + rr} ${y} H ${x + w - rr} A ${rr} ${rr} 0 0 1 ${x + w} ${y + rr} V ${y + h - rr} A ${rr} ${rr} 0 0 1 ${x + w - rr} ${y + h} H ${x + rr} A ${rr} ${rr} 0 0 1 ${x} ${y + h - rr} V ${y + rr} A ${rr} ${rr} 0 0 1 ${x + rr} ${y} Z`
}

const contours = computed(() => {
  const w = Math.max(4, drawnSize.value.width)
  const h = Math.max(4, drawnSize.value.height)
  const expanded = props.shape === 'expanded'
  const line = props.shape === 'line'
  const v = props.variant
  const midY = h / 2
  // 基于实际高度平滑插值 0..1 展开进度，消除展开/收起临界高度的边角参数阶跃。
  const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
  // 与 LiquidGlassBackdrop / CapsuleOrbitTrack 共享同一耳翼张力公式，零曲线微差
  const autoEarTension = resolveAutoEarTension({
    line,
    expanded,
    moving: props.moving,
    expandRatio
  })
  const earTension = typeof props.earTension === 'number' && Number.isFinite(props.earTension)
    ? props.earTension
    : autoEarTension

  if (isNotchContour.value) {
    const notch = buildNotchPath({
      width: w,
      height: h,
      variant: v,
      anchor: props.anchor,
      expandRatio,
      line,
      earTension
    })
    const { earLeft, earRight, earHeight, bodyWidth } = notch.metrics
    const bodyX1 = earLeft
    const bodyX2 = Math.max(bodyX1 + 4, w - earRight)
    const bodyMidX = bodyX1 + bodyWidth / 2

    let extra = ''
    let ruler = ''

    if (v === 'blueprint') {
      if (line) {
        ruler = `M ${bodyX1 + 4} ${midY} H ${Math.max(bodyX1 + 4, bodyX2 - 4)}`
      } else {
        const i = expanded ? 7 : 5
        const a = expanded ? 4 : 2.5
        const cross = (x: number, y: number) => `M ${x - a} ${y} H ${x + a} M ${x} ${y - a} V ${y + a} `
        const topCrossY = Math.min(h - i - 2, Math.max(i + 2, 6))
        extra = cross(bodyX1 + i, topCrossY) + cross(bodyX2 - i, topCrossY) + cross(bodyX1 + i, h - i - 2) + cross(bodyX2 - i, h - i - 2)
        if (expanded && h >= 80) {
          // 尺寸标注线放在底部拉条上方独立带（h - 22），彻底错开底部 dismiss-handle
          const y = h - 22
          const x1 = bodyX1 + 16
          const x2 = Math.max(x1 + 20, bodyX2 - 16)
          const gap = 38
          ruler = `M ${x1} ${y - 3.5} V ${y + 3.5} M ${x2} ${y - 3.5} V ${y + 3.5} ` +
            `M ${x1} ${y} H ${bodyMidX - gap} M ${bodyMidX + gap} ${y} H ${x2} ` +
            `M ${x1 + 5} ${y - 2.5} L ${x1} ${y} L ${x1 + 5} ${y + 2.5} M ${x2 - 5} ${y - 2.5} L ${x2} ${y} L ${x2 - 5} ${y + 2.5}`
        } else {
          const parts: string[] = []
          for (let x = bodyX1 + 14, n = 0; x < bodyX2 - 13; x += 6, n++) {
            parts.push(`M ${x} ${h - 1.5} V ${h - (n % 5 === 0 ? 5.5 : 3.5)}`)
          }
          ruler = parts.join(' ')
        }
      }
    } else if (v === 'neon') {
      if (line) {
        ruler = `M ${bodyX1 + 6} ${midY} H ${Math.max(bodyX1 + 6, bodyX2 - 6)}`
      } else {
        const inset = 4 + expandRatio
        const innerR = Math.max(2, notch.metrics.bottomCorner - inset + 1)
        const ix1 = bodyX1 + inset
        const ix2 = Math.max(ix1 + 4, bodyX2 - inset)
        const iy1 = Math.min(h - inset - 2, Math.max(4, earHeight * 0.45))
        const iy2 = Math.max(iy1 + 2, h - inset)
        extra = `M ${ix1} ${iy1} V ${Math.max(iy1, iy2 - innerR)} A ${innerR} ${innerR} 0 0 0 ${Math.min(ix2, ix1 + innerR)} ${iy2} H ${Math.max(ix1 + innerR, ix2 - innerR)} A ${innerR} ${innerR} 0 0 0 ${ix2} ${Math.max(iy1, iy2 - innerR)} V ${iy1}`
      }
    } else if (v === 'mecha') {
      if (line) {
        ruler = `M ${bodyX1 + 6} ${midY} H ${Math.max(bodyX1 + 6, bodyMidX - 6)} M ${bodyMidX - 3} ${midY - 2.2} V ${midY + 2.2} M ${bodyMidX + 3} ${midY - 2.2} V ${midY + 2.2} M ${Math.min(bodyX2 - 6, bodyMidX + 6)} ${midY} H ${bodyX2 - 6}`
      } else if (expanded && h >= 80) {
        const railTop = Math.max(18, earHeight + 6)
        const railBot = Math.max(railTop, h - 18)
        extra = `M ${bodyX1 + 4.5} ${railTop} V ${railBot} M ${bodyX2 - 4.5} ${railTop} V ${railBot}`
      }
    } else if (v === 'pixel') {
      if (line) {
        ruler = `M ${bodyMidX - 12} ${midY} H ${bodyMidX - 5} M ${bodyMidX - 2} ${midY} H ${bodyMidX + 5} M ${bodyMidX + 8} ${midY} H ${bodyMidX + 15}`
      }
    } else if (v === 'telemetry') {
      if (line) {
        ruler = `M ${bodyX1 + 9} ${midY - 2} V ${midY + 2} M ${bodyX1 + 14} ${midY} H ${Math.max(bodyX1 + 14, bodyX2 - 14)} M ${Math.max(bodyX1 + 14, bodyX2 - 9)} ${midY - 2} V ${midY + 2}`
      } else {
        const inset = 4 + 1.5 * expandRatio
        const arm = 5 + 2.5 * expandRatio
        const rx1 = bodyX1 + inset
        const rx2 = Math.max(rx1 + arm, bodyX2 - inset)
        const ry1 = Math.max(4, inset)
        const ry2 = Math.max(ry1 + arm, h - inset)
        extra = `M ${rx1} ${ry1 + arm} V ${ry1} H ${rx1 + arm} M ${rx2 - arm} ${ry1} H ${rx2} V ${ry1 + arm} M ${rx1} ${ry2 - arm} V ${ry2} H ${rx1 + arm} M ${rx2 - arm} ${ry2} H ${rx2} V ${ry2 - arm}`
      }
    }

    // 第 0 步底座：5 套新主题贴顶形态的 extra / ruler 机关留空，轮廓走 notchPath.ts 的圆弧族。
    // 第 1 步各主题 worker 只在自己标记块内追加 `else if (v === 'x') { ... }` 形态的独立分支。
    // [theme:letterpress] begin
    // 活字铅印贴顶：轮廓与撕边已在 notchPath.ts 内完成；这里只补细线态的「带 3 个缺口的长短划」
    // 与非细线态沿底边的湿墨线（extra = 底边撕边折线，与描边严格共线，仅状态切换时挂载）。
    else if (v === 'letterpress') {
      if (line) {
        const gap = 3
        const seg = Math.max(4, (bodyX2 - bodyX1 - 2 * gap) / 4)
        ruler = `M ${bodyX1} ${midY} H ${bodyX1 + seg} M ${bodyX1 + seg + gap} ${midY} H ${bodyX1 + 2 * seg + gap} M ${bodyX1 + 2 * seg + 2 * gap} ${midY} H ${bodyX1 + 3 * seg + 2 * gap} M ${bodyX1 + 3 * seg + 3 * gap} ${midY} H ${bodyX2}`
      } else {
        const x1 = bodyX1 + notch.metrics.bottomCorner
        const x2 = Math.max(x1, bodyX2 - notch.metrics.bottomCorner)
        extra = x2 - x1 >= 8 ? deckleInkPath(deckleEdgeCommands(h - 0.5, x1, x2, w)) : ''
      }
    }
    // [theme:letterpress] end
    // [theme:clay] begin
    if (v === 'clay') {
      // 贴顶形态：厚耳轮廓由 notchPath.ts 给出；extra = 底边中段的釉面厚底（一条略低于底边的短弧），ruler = 细线态泥条高光
      const sag = line ? 0 : 3 * (1 - expandRatio)
      const yBase = h - 0.5 - sag
      const sx1 = Math.max(bodyX1 + 4, bodyMidX - bodyWidth * 0.22)
      const sx2 = Math.min(bodyX2 - 4, bodyMidX + bodyWidth * 0.22)
      extra = !line && sx2 - sx1 > 16
        ? `M ${sx1} ${Math.max(1, yBase - 2.2)} Q ${bodyMidX} ${yBase + 1.4} ${sx2} ${Math.max(1, yBase - 2.2)}`
        : ''
      ruler = line ? `M ${bodyX1 + 5} ${midY} H ${Math.max(bodyX1 + 5, bodyX2 - 5)}` : ''
    }
    // [theme:clay] end
    // [theme:cassette] begin
    else if (v === 'cassette') {
      if (line) {
        // 细线态：一条 2px 磁带线 + 中间 6px 带轴方块（ruler 以 2px 线宽描边）
        const x1 = bodyX1 + 4
        const x2 = Math.max(x1, bodyX2 - 4)
        ruler = `M ${x1} ${midY} H ${bodyMidX - 3} M ${bodyMidX + 3} ${midY} H ${x2} M ${bodyMidX - 3} ${midY - 3} h6 v6 h-6 Z`
      } else if (expanded && h >= 80) {
        // 展开态：仓窗两侧的带轴刻线（不旋转，静态）
        const cx1 = bodyX1 + 14
        const cx2 = Math.max(cx1, bodyX2 - 14)
        const cy = Math.min(h - 30, Math.max(22, h * 0.3))
        extra = `M ${cx1 - 5} ${cy} h10 M ${cx1} ${cy - 5} v10 M ${cx2 - 5} ${cy} h10 M ${cx2} ${cy - 5} v10`
      }
    }
    // [theme:cassette] end
    // [theme:bamboo] begin
    else if (v === 'bamboo') {
      // 贴顶竹简：顶边贴屏平直，extra = 竖向竹缝，ruler = 上下竹片边线（细线态为 2px 竹片）。
      extra = bambooSeams.value.seams.join(' ')
      ruler = bambooSeams.value.rails
    }
    // [theme:bamboo] end
    // [theme:racing] begin
    else if (v === 'racing') {
      if (line) {
        // 细线态：一条 2px 白色拉花线，右端带 6px 斜切（镜像锚点下在左端）。
        const sx1 = props.anchor === 'right' ? bodyX2 - 6 : bodyX1 + 2
        ruler = `M ${sx1} ${midY} H ${Math.max(sx1, props.anchor === 'right' ? bodyX1 + 6 : bodyX2 - 6)}`
      } else {
        // 速度线：左右两侧各 3 条 1px 水平短线，长度随 expandRatio 增长（收起 0 → 展开 18px），静止不动。
        const len = 18 * expandRatio
        if (len >= 1) {
          const rows = [0.3, 0.5, 0.7]
          const parts: string[] = []
          for (const r of rows) {
            const y = Math.round(h * r * 10) / 10
            parts.push(`M ${bodyX1 + 3} ${y} H ${bodyX1 + 3 + len}`)
            parts.push(`M ${Math.max(bodyX1 + 3 + len, bodyX2 - 3 - len)} ${y} H ${bodyX2 - 3}`)
          }
          extra = parts.join(' ')
        }
        // 拉花：3px 白色斜纹带沿顶边自左向右掠过（仅运动期挂载，见模板 .rc-stripe）。
        const sx1 = bodyX1 + 4
        const sx2 = Math.max(sx1, bodyX2 - 10)
        ruler = `M ${sx1} ${Math.max(2.5, h * 0.5 - 1.5)} H ${sx2}`
      }
    }
    // [theme:racing] end

    return {
      isNotch: true,
      fillPath: notch.fillPath,
      strokePath: notch.strokePath,
      face: '',
      facePath: '',
      sheen: '',
      hem: notch.hemPath,
      extra,
      ruler,
      bodyMidX,
      bodyX1,
      bodyX2,
      showDim: v === 'blueprint' && expanded && h >= 80
    }
  }

  // ==================== 悬浮形态（floating 与 split 下方悬浮卡片） ====================
  if (v === 'blueprint') {
    const face = roundedRect(.75, .75, w - 1.5, h - 1.5, line ? 1 : 2)
    if (line) {
      return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('M 0 0 H 0')`, hem: `path('M 0 0 H 0')`, extra: '', ruler: `M 4 ${midY} H ${Math.max(4, w - 4)}`, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
    }
    const i = expanded ? 7 : 5, a = expanded ? 4 : 2.5
    const cross = (x: number, y: number) => `M ${x - a} ${y} H ${x + a} M ${x} ${y - a} V ${y + a} `
    const marks = cross(i, i) + cross(w - i, i) + cross(i, h - i) + cross(w - i, h - i)
    let ruler = ''
    if (expanded) {
      const y = h - 22, x1 = 16, x2 = Math.max(x1 + 20, w - 16), gap = 38, cx = w / 2
      ruler = `M ${x1} ${y - 3.5} V ${y + 3.5} M ${x2} ${y - 3.5} V ${y + 3.5} ` +
        `M ${x1} ${y} H ${cx - gap} M ${cx + gap} ${y} H ${x2} ` +
        `M ${x1 + 5} ${y - 2.5} L ${x1} ${y} L ${x1 + 5} ${y + 2.5} M ${x2 - 5} ${y - 2.5} L ${x2} ${y} L ${x2 - 5} ${y + 2.5}`
    } else {
      const parts: string[] = []
      for (let x = 14, n = 0; x < w - 13; x += 6, n++) parts.push(`M ${x} ${h - 1.5} V ${h - (n % 5 === 0 ? 5.5 : 3.5)}`)
      ruler = parts.join(' ')
    }
    return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('M 0 0 H 0')`, hem: `path('M 0 0 H 0')`, extra: marks, ruler, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: expanded }
  }

  if (v === 'neon') {
    const r = Math.min(line ? 3 : 24 - 4 * expandRatio, h / 2, w / 2)
    const face = roundedRect(1, 1, w - 2, h - 2, r)
    if (line) {
      return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('M 0 0 H 0')`, hem: `path('M 0 0 H 0')`, extra: '', ruler: `M 6 ${midY} H ${Math.max(6, w - 6)}`, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
    }
    const inset = 4 + expandRatio
    const tube = roundedRect(inset, inset, Math.max(2, w - inset * 2), Math.max(2, h - inset * 2), Math.max(0, r - inset + 1))
    return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('M 0 0 H 0')`, hem: `path('M 0 0 H 0')`, extra: tube, ruler: '', bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
  }

  if (v === 'mecha') {
    const cut = Math.min(line ? 2 : 8 + 5 * expandRatio, h / 2 - .5, w / 2 - .5)
    const face = `M ${cut} .75 H ${w - cut} L ${w - .75} ${cut} V ${h - cut} L ${w - cut} ${h - .75} H ${cut} L .75 ${h - cut} V ${cut} Z`
    const sheen = `M ${cut + 2} 1.8 H ${Math.max(cut + 2, w - cut - 2)}`
    const hem = `M ${cut + 6} ${h - 1.5} H ${Math.max(cut + 6, w - cut - 6)}`
    const rails = `M 4.5 18 V ${Math.max(18, h - 18)} M ${w - 4.5} 18 V ${Math.max(18, h - 18)}`
    const seam = `M 6 ${midY} H ${Math.max(6, w / 2 - 6)} M ${w / 2 - 3} ${midY - 2.2} V ${midY + 2.2} M ${w / 2 + 3} ${midY - 2.2} V ${midY + 2.2} M ${Math.min(w - 6, w / 2 + 6)} ${midY} H ${w - 6}`
    return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('${sheen}')`, hem: `path('${hem}')`, extra: rails, ruler: seam, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
  }

  if (v === 'pixel') {
    if (props.splitCard) {
      // split 悬浮卡片：暗绿液晶内屏硬边框风格，直角硬边 + 外框可见亮边
      const x1 = 1, y1 = 1, x2 = Math.round(w) - 1, y2 = Math.round(h) - 1
      const face = `M ${x1} ${y1} H ${x2} V ${y2} H ${x1} Z`
      const sheen = `M ${x1 + 2} 3 H ${Math.max(x1 + 2, x2 - 2)}`
      const hem = `M ${x1 + 2} ${y2 - 2} H ${Math.max(x1 + 2, x2 - 2)}`
      return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('${sheen}')`, hem: `path('${hem}')`, extra: '', ruler: '', bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
    }
    const s = line ? 1.5 : 3
    const x1 = 1, y1 = 1, x2 = w - 1, y2 = h - 1
    const face = `M ${x1 + 2 * s} ${y1} H ${x2 - 2 * s} V ${y1 + s} H ${x2 - s} V ${y1 + 2 * s} H ${x2} V ${y2 - 2 * s} H ${x2 - s} V ${y2 - s} H ${x2 - 2 * s} V ${y2} H ${x1 + 2 * s} V ${y2 - s} H ${x1 + s} V ${y2 - 2 * s} H ${x1} V ${y1 + 2 * s} H ${x1 + s} V ${y1 + s} H ${x1 + 2 * s} Z`
    const sheen = `M ${x1 + 2 * s} 2.5 H ${x2 - 2 * s}`
    const hem = `M ${x1 + 2 * s} ${y2 - 1.5} H ${x2 - 2 * s}`
    const slots = `M ${w / 2 - 12} ${midY} H ${w / 2 - 5} M ${w / 2 - 2} ${midY} H ${w / 2 + 5} M ${w / 2 + 8} ${midY} H ${w / 2 + 15}`
    return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('${sheen}')`, hem: `path('${hem}')`, extra: '', ruler: slots, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
  }

  // 第 0 步底座：5 套新主题的悬浮形态分支留空，暂落到下方 standard 逻辑。
  // 第 1 步各主题 worker 在自己的标记块内 `return { ... }`（facePath / strokePath / extra / ruler）即可接管。
  // [theme:letterpress] begin
  // 活字铅印悬浮 / split 卡片：3px 小圆角 + 底边撕边（只向内凹，全部点落在外壳包围盒内）。
  // 轮廓完全由 SVG 承担，HRGN 保持不小于可见轮廓的外包矩形。
  if (v === 'letterpress') {
    const r = Math.min(line ? 2 : 3, h / 2, w / 2)
    const x1 = r
    const x2 = Math.max(x1, w - r)
    const yb = h - 0.5
    const deckle = !line && x2 - x1 >= 8 ? deckleEdgeCommands(yb, x1, x2, w) : `H ${x2}`
    const face = `M ${x1} .5 H ${x2} A ${r} ${r} 0 0 1 ${w - .5} ${r} V ${yb - r} A ${r} ${r} 0 0 1 ${x2} ${yb} ` +
      // 撕边折线自右向左回程：把同一条折线镜像成从 x2 回到 x1 的 L 点列
      deckle
        .split(' L ')
        .map((seg, i, arr) => (i === 0 ? seg.replace(/^L\s+/, '') : `L ${seg}`))
        .reverse()
        .slice(1)
        .join(' ') +
      // 撕边反向走完后必须先回到左下角基点，再接圆弧；否则圆弧两端距离大于直径，
      // 半径会被 SVG 规范自动撑大，弧线鼓出外壳底边（越出外包矩形）。
      ` L ${x1} ${yb} A ${r} ${r} 0 0 1 .5 ${yb - r} V ${r} A ${r} ${r} 0 0 1 ${x1} .5 Z`
    const sheen = `M ${x1} 1.35 H ${x2}`
    const hem = `M ${Math.max(x1, w * .16)} ${yb - 4.6} H ${Math.min(x2, w * .84)}`
    // extra 交给湿墨线（.lp-ink）：与外壳底边同一条撕边折线，自左向右；细线态不给墨线。
    return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('${sheen}')`, hem: `path('${hem}')`, extra: line ? '' : deckleInkPath(deckle), ruler: `M 6 ${midY} H ${Math.max(6, w - 6)}`, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
  }
  // [theme:letterpress] end
  // [theme:clay] begin
  if (v === 'clay') {
    // 悬浮形态：手捏不规则圆（四段半径各异 + 底边下垂），轮廓全部落在 CSS border-radius: 16px 的圆角矩形内。
    const clay = buildClayFloatingContour({
      width: w,
      height: h,
      expandRatio,
      anchor: props.anchor,
      line,
      inset: 0.5,
      dent: clayDent.value
    })
    // 厚底：一条紧贴底边、略深于面色的实心泥条（不模糊），与「厚度」深度策略一致
    const claySag = line ? 0 : 3 * (1 - expandRatio)
    const clayBottomY = h - 0.5 - claySag
    const hem = line
      ? `M 4 ${midY} H ${Math.max(4, w - 4)}`
      : `M ${Math.max(18, w * 0.16)} ${Math.max(1, clayBottomY - 1.4)} H ${Math.min(w - 18, w * 0.84)}`
    return {
      isNotch: false,
      fillPath: '',
      strokePath: '',
      face: `path('${clay.strokePath}')`,
      facePath: clay.strokePath,
      sheen: `path('${clay.hemPath || 'M 0 0 H 0'}')`,
      hem: `path('${hem}')`,
      extra: '',
      ruler: line ? `M 6 ${midY} H ${Math.max(6, w - 6)}` : '',
      bodyMidX: w / 2,
      bodyX1: 0,
      bodyX2: w,
      showDim: false
    }
  }
  // [theme:clay] end
  // [theme:cassette] begin
  if (v === 'cassette') {
    const cas = buildCassetteContour({
      width: w,
      height: h,
      expandRatio,
      anchor: props.anchor,
      line,
      docked: false,
      // split 下方悬浮卡片不画侧耳（避免顶进 8px 缝隙）
      ears: !props.splitCard,
      radius: typeof props.radius === 'number' && Number.isFinite(props.radius) ? props.radius : 5,
      strokeInset: 0.6
    })
    const tapeY = Math.max(4, h - 12)
    const tape = props.shape === 'expanded' && h >= 80
      ? `M 14 ${tapeY} H ${Math.max(14, w - 14)}`
      : ''
    return {
      isNotch: false,
      fillPath: '',
      strokePath: '',
      face: `path('${cas.fillPath}')`,
      facePath: cas.fillPath,
      sheen: `path('M 0 0 H 0')`,
      hem: `path('M 0 0 H 0')`,
      extra: tape,
      ruler: '',
      bodyMidX: w / 2,
      bodyX1: 0,
      bodyX2: w,
      showDim: false
    }
  }
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (v === 'bamboo') {
    // 悬浮竹简卷：上下平直竹片 + 左右半圆卷轴（SVG 绘制，HRGN 保持外包矩形）。
    const contour = buildBambooContour({ width: w, height: h, anchor: props.anchor, floating: true, line, inset: 0.5 })
    const face = contour.strokePath
    const hidden = `path('M 0 0 H 0')`
    return { isNotch: false, fillPath: '', strokePath: contour.strokePath, face: `path('${face}')`, facePath: face, sheen: hidden, hem: hidden, extra: bambooSeams.value.seams.join(' '), ruler: bambooSeams.value.rails, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
  }
  // [theme:bamboo] end
  // [theme:racing] begin
  if (v === 'racing') {
    // 悬浮形态：与贴顶轮廓同一套前倾平行四边形几何，四边参与描边（fillPath / strokePath 共用 facePath）。
    const facePath = buildRacingFacePath(w, h, expandRatio, line, 0.5)
    const sheen = buildRacingSheenPath(w, expandRatio, 0.5)
    const hem = line ? '' : buildRacingHemPath(w, h, expandRatio, 0.5)
    const slant = line ? 6 : 14 + 8 * expandRatio
    const extra = line ? '' : `M ${slant + 6} ${h - 6} L ${slant + 2} ${h - 2} M ${slant + 11} ${h - 6} L ${slant + 7} ${h - 2} M ${slant + 16} ${h - 6} L ${slant + 12} ${h - 2}`
    const ruler = line
      ? `M 4 ${midY} H ${Math.max(4, w - slant - 4)}`
      : `M 6 ${Math.max(3, h * 0.5 - 1.5)} H ${Math.max(6, w - slant - 8)}`
    return {
      isNotch: false,
      fillPath: '',
      strokePath: '',
      face: `path('${facePath}')`,
      facePath,
      sheen: `path('${sheen}')`,
      hem: hem ? `path('${hem}')` : `path('M 0 0 H 0')`,
      extra,
      ruler,
      bodyMidX: w / 2,
      bodyX1: 0,
      bodyX2: w,
      showDim: false
    }
  }
  // [theme:racing] end

  // standard / telemetry / liquid-glass（第 0 步：5 套新主题同样落在这里）
  const defaultBaseRadius = v === 'telemetry'
    ? (line ? 4 : 10 + 2 * expandRatio)
    : (expanded ? 18 : line ? 5 : 24)
  const baseRadius = v !== 'telemetry' && typeof props.radius === 'number' && Number.isFinite(props.radius)
    ? Math.max(0, props.radius)
    : defaultBaseRadius
  const radius = Math.min(baseRadius, h / 2, w / 2)
  const right = Math.max(radius, w - radius)
  const bottomY = Math.max(radius, h - radius)
  const low = h - .5
  const face = `M ${radius} .5 H ${right} Q ${w - .5} .5 ${w - .5} ${radius} V ${bottomY} Q ${w - .5} ${low} ${right} ${low} H ${radius} Q .5 ${low} .5 ${bottomY} V ${radius} Q .5 .5 ${radius} .5 Z`
  const sheen = `M ${radius} 1.35 H ${right}`
  const hem = `M ${Math.max(radius, w * .16)} ${low - .2} H ${Math.min(right, w * .84)}`

  const inset = 4 + 1.5 * expandRatio
  const arm = 5 + 2.5 * expandRatio
  const rx1 = inset, ry1 = inset, rx2 = Math.max(inset + arm, w - inset), ry2 = Math.max(inset + arm, h - inset)
  const reticles = `M ${rx1} ${ry1 + arm} V ${ry1} H ${rx1 + arm} M ${rx2 - arm} ${ry1} H ${rx2} V ${ry1 + arm} M ${rx1} ${ry2 - arm} V ${ry2} H ${rx1 + arm} M ${rx2 - arm} ${ry2} H ${rx2} V ${ry2 - arm}`
  const ruler = `M 9 ${midY - 2} V ${midY + 2} M 14 ${midY} H ${Math.max(14, w - 14)} M ${Math.max(14, w - 9)} ${midY - 2} V ${midY + 2}`
  return { isNotch: false, fillPath: '', strokePath: '', face: `path('${face}')`, facePath: face, sheen: `path('${sheen}')`, hem: `path('${hem}')`, extra: reticles, ruler, bodyMidX: w / 2, bodyX1: 0, bodyX2: w, showDim: false }
})

const breathRimPath = computed(() => (contours.value.isNotch ? contours.value.strokePath : contours.value.facePath))

// [theme:letterpress] begin
/**
 * 撕边折线在轮廓里是接在已有当前点之后的 `L` 指令串；单独当 <path d> 用时必须先有 `M`，
 * 否则浏览器直接丢弃整条路径（控制台报 "Expected moveto path command"）。
 */
function deckleInkPath(cmds: string): string {
  return cmds.startsWith('L ') ? `M ${cmds.slice(2)}` : cmds
}
/**
 * 湿墨晕散：一条沿底边撕边的墨线，仅在胶囊状态从 idle 变为 telemetry / question / pulse 时触发。
 * 160ms 内 strokeDashoffset 由满长归零，opacity .9 → .35 后保持；稳态零 rAF、零常驻节点。
 *
 * 触发信号由 IslandEntry 通过 provide 传入真实的 capsuleStatus.kind（'letterpress-ink-kind'）；
 * breathState 只有 idle / expanding / working / question，telemetry 与 pulse 恒为 idle，无法区分，
 * 所以不能用它当触发源。没有 provide（其它宿主）时不触发，零开销。
 */
const lpInkKind = inject<{ readonly value: string } | null>('letterpress-ink-kind', null)
const inkEl = ref<SVGPathElement | null>(null)
const inkActive = ref(false)
let inkTween: gsap.core.Tween | null = null
let inkTimer: ReturnType<typeof setTimeout> | null = null

function killInkAnimation(): void {
  inkTween?.kill()
  inkTween = null
  if (inkTimer !== null) {
    clearTimeout(inkTimer)
    inkTimer = null
  }
  if (inkEl.value) {
    gsap.killTweensOf(inkEl.value)
    gsap.set(inkEl.value, { clearProps: 'strokeDasharray,strokeDashoffset,opacity,willChange' })
  }
}

/** 墨线只在脉冲期挂载：播完 160ms 归零后停留 1.4s 淡出并卸载，稳态不留节点。 */
function playInkBleed(): void {
  if (!inkActive.value) return
  const el = inkEl.value
  if (!el) return
  killInkAnimation()
  if (isMotionReduced()) {
    gsap.set(el, { opacity: 0.35 })
    inkTimer = setTimeout(() => {
      inkTimer = null
      inkActive.value = false
    }, 1400)
    return
  }
  let totalLen = 240
  try {
    const measured = el.getTotalLength()
    if (Number.isFinite(measured) && measured > 0) totalLen = Math.max(24, Math.round(measured))
  } catch {
    totalLen = 240
  }
  gsap.set(el, { strokeDasharray: `${totalLen} ${totalLen}`, strokeDashoffset: totalLen, opacity: 0.9 })
  inkTween = gsap.to(el, { strokeDashoffset: 0, duration: 0.16, ease: 'power2.out' })
  gsap.to(el, { opacity: 0.35, duration: 0.16, ease: 'power1.out' })
  inkTimer = setTimeout(() => {
    inkTimer = null
    const node = inkEl.value
    if (node && !isMotionReduced()) {
      gsap.to(node, {
        opacity: 0,
        duration: 0.24,
        ease: 'power1.in',
        onComplete: () => {
          inkActive.value = false
        }
      })
    } else {
      inkActive.value = false
    }
  }, 1400)
}

const showInkBleed = computed(() =>
  props.variant === 'letterpress' && props.shape !== 'line' && inkActive.value && Boolean(contours.value.extra)
)

watch(
  () => lpInkKind?.value ?? 'idle',
  (next, prev) => {
    if (props.variant !== 'letterpress') return
    if (props.shape === 'line' || isMotionReduced()) {
      killInkAnimation()
      inkActive.value = false
      return
    }
    // 触发条件（design 1.7）：胶囊状态从 idle 变为 telemetry / question / pulse。
    const triggered = prev === 'idle' && (next === 'telemetry' || next === 'question' || next === 'pulse')
    if (!triggered) return
    inkActive.value = true
    nextTick(() => {
      if (!unmounted) playInkBleed()
    })
  },
  { flush: 'post' }
)
// [theme:letterpress] end

// [theme:cassette] begin
const casGlareGradient = 'island-cas-glare-' + uid
const casClip = 'island-cas-clip-' + uid
const casGlareActive = ref(false)
let casGlareTween: gsap.core.Tween | null = null

function stopCasGlare(): void {
  casGlareTween?.kill()
  casGlareTween = null
  casGlareActive.value = false
}

/** 仓门反光：14px 宽斜向高光带从左扫到右，260ms power2.out；只改 linearGradient 的 gradientTransform。 */
function playCasGlare(): void {
  if (props.variant !== 'cassette' || isMotionReduced() || props.shape === 'line') {
    stopCasGlare()
    return
  }
  const grad = svg.value?.querySelector(`#${casGlareGradient}`)
  const w = drawnSize.value.width
  const from = -20
  const to = w + 20
  if (!grad) return
  stopCasGlare()
  casGlareActive.value = true
  void nextTick(() => {
    const g = svg.value?.querySelector(`#${casGlareGradient}`)
    if (!g || !casGlareActive.value) return
    g.setAttribute('gradientTransform', `translate(${from} 0)`)
    casGlareTween = gsap.to({ x: from }, {
      x: to,
      duration: 0.26,
      ease: 'power2.out',
      onUpdate() {
        g.setAttribute('gradientTransform', `translate(${Math.round((this.targets()[0] as { x: number }).x * 100) / 100} 0)`)
      },
      onComplete: stopCasGlare
    })
  })
}

watch(
  () => [props.shape, props.breathState] as const,
  ([shape, state], prev) => {
    if (!prev || shape === prev[0] && state === prev[1]) return
    playCasGlare()
  },
  { flush: 'post' }
)
onBeforeUnmount(stopCasGlare)
// [theme:cassette] end
</script>

<template>
  <svg
    ref="svg"
    class="liquid-skin"
    :class="[
      `variant-${props.variant}`,
      `contour-${props.contourMode}`,
      { 'is-suspended': suspendDuringMotion, 'is-split-card': props.splitCard }
    ]"
    :viewBox="`0 0 ${drawnSize.width} ${drawnSize.height}`"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <defs>
      <linearGradient :id="gradient">
        <stop stop-color="var(--island-hem-a)" stop-opacity="0"/>
        <stop offset=".32" stop-color="var(--island-hem-a)" stop-opacity=".45"/>
        <stop offset=".68" stop-color="var(--island-hem-b)" stop-opacity=".75"/>
        <stop offset="1" stop-color="var(--island-hem-a)" stop-opacity="0"/>
      </linearGradient>
      <pattern v-if="props.variant === 'blueprint'" :id="gridPattern" width="24" height="24" patternUnits="userSpaceOnUse">
        <path d="M 8 0 V 24 M 16 0 V 24 M 0 8 H 24 M 0 16 H 24" stroke="rgba(186, 220, 255, 0.08)" stroke-width="0.6" />
        <path d="M 24 0 V 24 M 0 24 H 24" stroke="rgba(186, 220, 255, 0.19)" stroke-width="0.85" />
      </pattern>
      <linearGradient v-if="props.variant === 'neon'" :id="neonGradient" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#ff2bd6" />
        <stop offset="52%" stop-color="#a855f7" />
        <stop offset="100%" stop-color="#00f0ff" />
      </linearGradient>
      <linearGradient v-if="props.variant === 'liquid-glass'" :id="glassRimGradient" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="rgba(255, 255, 255, 0.56)" />
        <stop offset="35%" stop-color="rgba(196, 224, 255, 0.24)" />
        <stop offset="68%" stop-color="rgba(255, 255, 255, 0.14)" />
        <stop offset="100%" stop-color="rgba(220, 238, 255, 0.42)" />
      </linearGradient>
    </defs>

    <!-- 贴顶单路径：底色填充与外描边共享同一数学连续曲线，顶边无描边，零接缝 -->
    <template v-if="contours.isNotch">
      <path class="skin-fill" :d="contours.fillPath" />
      <path v-if="props.variant === 'blueprint' && props.shape !== 'line'" class="bp-grid" :fill="`url(#${gridPattern})`" :d="contours.fillPath" />
      <path
        class="skin-stroke"
        :stroke="props.variant === 'neon' ? `url(#${neonGradient})` : props.variant === 'liquid-glass' ? `url(#${glassRimGradient})` : undefined"
        :d="contours.strokePath"
      />
      <path v-if="contours.hem" class="hem" :stroke="`url(#${gradient})`" :d="contours.hem" />
    </template>

    <!-- 悬浮形态（保持既有渲染零回归） -->
    <template v-else>
      <path class="skin"
        :stroke="props.variant === 'neon' ? `url(#${neonGradient})` : props.variant === 'liquid-glass' ? `url(#${glassRimGradient})` : undefined"
        :style="{ d: contours.face }" />
      <path v-if="props.variant === 'blueprint' && props.shape !== 'line'" class="bp-grid" :fill="`url(#${gridPattern})`" :style="{ d: contours.face }" />
      <path v-if="props.shape !== 'line' && props.variant !== 'blueprint' && props.variant !== 'neon'" class="sheen" :style="{ d: contours.sheen }" />
      <path v-if="props.shape !== 'line' && props.variant !== 'blueprint' && props.variant !== 'neon'" class="hem" :stroke="`url(#${gradient})`" :style="{ d: contours.hem }" />
    </template>

    <!-- 星舰仪表准星与标尺 -->
    <path v-if="props.variant === 'telemetry' && props.shape !== 'line'" ref="reticlesEl" class="reticles" :d="contours.extra" />
    <path v-if="props.variant === 'telemetry' && props.shape === 'line'" class="ruler" :d="contours.ruler" />

    <!-- 琥珀重工导轨与合拢缝 -->
    <path v-if="props.variant === 'mecha' && props.shape === 'expanded' && contours.extra" class="mecha-rails" :d="contours.extra" />
    <path v-if="props.variant === 'mecha' && props.shape === 'line'" class="mecha-seam" :d="contours.ruler" />

    <!-- 像素掌机卡带细线指示灯 -->
    <template v-if="props.variant === 'pixel' && props.shape === 'line'">
      <rect :x="contours.bodyX1 + 6" :y="drawnSize.height / 2 - 2" width="5" height="4" fill="#fb7185" />
      <path class="pixel-slots" :d="contours.ruler" />
      <rect :x="Math.max(contours.bodyX1 + 16, contours.bodyX2 - 11)" :y="drawnSize.height / 2 - 2" width="5" height="4" fill="#a3e635" />
    </template>

    <!-- 蓝晒图纸套准十字、比例尺与展开尺寸标注（上移避开底部收起拉条） -->
    <path v-if="props.variant === 'blueprint' && props.shape !== 'line'" class="bp-marks" :d="contours.extra" />
    <path v-if="props.variant === 'blueprint'" class="bp-ruler" :class="{ 'is-line': props.shape === 'line' }" :d="contours.ruler" />
    <text v-if="contours.showDim" :x="contours.bodyMidX" :y="drawnSize.height - 19" text-anchor="middle" class="bp-dim">{{ Math.round(props.width) }} × {{ Math.round(props.height) }}</text>

    <!-- 霓虹夜行双色灯管与细线流光 -->
    <path v-if="props.variant === 'neon' && props.shape !== 'line' && contours.extra" ref="neonTubeEl" class="neon-tube" :stroke="`url(#${neonGradient})`" :d="contours.extra" />
    <path v-if="props.variant === 'neon' && props.shape === 'line'" class="neon-line" :stroke="`url(#${neonGradient})`" :d="contours.ruler" />

    <!-- 第 0 步底座：5 套新主题的专属 SVG 机关节点留空；第 1 步各主题 worker 只在自己标记块内追加 <path class="x-…">。 -->
    <!-- [theme:letterpress] begin -->
    <!-- 活字铅印：细线态 3 缺口长短划（静态）；湿墨晕散仅在状态切换脉冲期挂载，稳态零开销 -->
    <path v-if="props.variant === 'letterpress' && props.shape === 'line'" class="lp-line" :d="contours.ruler" />
    <path v-if="showInkBleed && contours.extra" ref="inkEl" class="lp-ink" :d="contours.extra" />
    <!-- [theme:letterpress] end -->
    <!-- [theme:clay] begin -->
    <!-- 陶土手作：贴顶厚底泥条 / 细线态泥条高光 / 悬浮厚底 -->
    <path v-if="props.variant === 'clay' && contours.isNotch && props.shape !== 'line' && contours.extra" class="clay-thick" :d="contours.extra" />
    <path v-if="props.variant === 'clay' && contours.isNotch && props.shape === 'line' && contours.ruler" class="clay-line" :d="contours.ruler" />
    <path v-if="props.variant === 'clay' && !contours.isNotch && props.shape !== 'line' && contours.hem" class="clay-thick" :style="{ d: contours.hem }" />
    <!-- 釉面流光：仅 working 态挂载，1.5px 奶油釉高光沿轮廓走一圈（每 2.4s） -->
    <path v-if="props.variant === 'clay' && clayGlazeActive && breathRimPath" ref="clayGlazeEl" class="clay-glaze" :d="breathRimPath" />
    <!-- [theme:clay] end -->
    <!-- [theme:cassette] begin -->
    <defs v-if="props.variant === 'cassette'">
      <linearGradient :id="casGlareGradient" gradientUnits="userSpaceOnUse" :x1="0" :y1="0" :x2="14" :y2="10">
        <stop offset="0" stop-color="#8fd3d6" stop-opacity="0" />
        <stop offset=".5" stop-color="#8fd3d6" stop-opacity=".34" />
        <stop offset="1" stop-color="#8fd3d6" stop-opacity="0" />
      </linearGradient>
      <clipPath :id="casClip"><path :d="contours.isNotch ? contours.fillPath : contours.facePath" /></clipPath>
    </defs>
    <!-- 走带：展开态底部 2px 磁带线，仅任务期（working / question）挂载并流动 -->
    <path
      v-if="props.variant === 'cassette' && contours.extra"
      class="cas-tape"
      :class="{ 'is-running': props.breathState === 'working' || props.breathState === 'question', 'is-question': props.breathState === 'question' }"
      :d="contours.extra"
    />
    <!-- 仓门反光：展开瞬间与每次状态切换扫过一次，仅扫光期挂载 -->
    <rect
      v-if="props.variant === 'cassette' && casGlareActive"
      class="cas-glare"
      :width="drawnSize.width"
      :height="drawnSize.height"
      :fill="`url(#${casGlareGradient})`"
      :clip-path="`url(#${casClip})`"
    />
    <!-- 细线态：2px 磁带线 + 6px 带轴方块 -->
    <path v-if="props.variant === 'cassette' && props.shape === 'line' && contours.ruler" class="cas-line" :d="contours.ruler" />
    <!-- [theme:cassette] end -->
    <!-- [theme:bamboo] begin -->
    <!-- 竹简：竖向竹缝、上下竹片边线与细线态绳结（纯视觉） -->
    <template v-if="props.variant === 'bamboo'">
      <path v-if="props.shape !== 'line' && contours.extra" class="bm-seams" :d="contours.extra" />
      <path v-if="bambooSeams.railHi" class="bm-rail-hi" :d="bambooSeams.railHi" />
      <path class="bm-rails" :class="{ 'is-line': props.shape === 'line' }" :d="contours.ruler" />
      <circle v-if="props.shape === 'line'" class="bm-knot" :cx="bambooSeams.knotX" :cy="bambooSeams.knotY" r="2" />
      <!-- 竹缝扫光：仅在展开瞬间挂载，扫完即卸载 -->
      <g v-if="bambooSweepActive" ref="bambooSweepGroup">
        <path v-for="(d, i) in bambooSweepSeams" :key="i" class="bm-sweep" :d="d" />
      </g>
    </template>
    <!-- [theme:bamboo] end -->
    <!-- [theme:racing] begin -->
    <!-- 疾速赛车：速度线（静止）与拉花流光（仅运动期挂载）；细线态为常驻 2px 白色拉花线 -->
    <path v-if="props.variant === 'racing' && props.shape !== 'line' && contours.extra" class="rc-speedlines" :d="contours.extra" />
    <path v-if="props.variant === 'racing' && props.shape !== 'line' && rcStripeActive && contours.ruler" ref="rcStripeEl" class="rc-stripe" :d="contours.ruler" />
    <path v-if="props.variant === 'racing' && props.shape === 'line'" class="rc-stripe is-line" :d="contours.ruler" />
    <!-- [theme:racing] end -->

    <!-- 单路径边缘微呼吸高光层（仅在展开轻扫 / working / question 态按需挂载） -->
    <path
      v-if="showBreathRim && breathRimPath"
      ref="breathRimEl"
      class="breath-rim"
      :class="{
        'is-working': props.breathState === 'working',
        'is-question': props.breathState === 'question'
      }"
      :d="breathRimPath"
    />
  </svg>
</template>

<style scoped>
.liquid-skin { position:absolute; inset:0; width:100%; height:100%; z-index:0; pointer-events:none; overflow:hidden; }
.liquid-skin.is-suspended { visibility: hidden; }
.skin { fill:var(--surface); stroke:var(--island-rim, var(--island-outline)); stroke-width:1px; }
.contour-floating.variant-standard .skin { fill:transparent; stroke:none; }
.skin-fill { fill:var(--surface); stroke:none; }
.skin-stroke { fill:none; stroke:var(--island-rim, var(--island-outline)); stroke-width:1px; stroke-linejoin:round; stroke-linecap:butt; }
.variant-mecha .skin,
.variant-mecha .skin-stroke { stroke-width:1.4px; stroke-linejoin:miter; }
.variant-pixel { shape-rendering:crispEdges; }
.variant-pixel .skin,
.variant-pixel .skin-stroke { stroke:var(--island-rim, #7c72ad); stroke-width:2px; stroke-linejoin:miter; }
.variant-pixel.is-split-card .skin { fill:#1c221e; stroke:var(--island-rim, #7c72ad); stroke-width:2px; }
.variant-blueprint .skin,
.variant-blueprint .skin-stroke { stroke:rgba(219, 238, 255, .74); stroke-width:1.25px; stroke-dasharray:7 3; stroke-linejoin:miter; }
.variant-neon .skin,
.variant-neon .skin-stroke { stroke-width:1.8px; }
/* 液态玻璃主题底色完全交由独立底层 LiquidGlassBackdrop <canvas> 渲染，SVG 仅负责 1px 菲涅尔折光描边与顶/底镜面高光 */
.variant-liquid-glass .skin,
.variant-liquid-glass .skin-fill { fill:transparent; }
.variant-liquid-glass .skin,
.variant-liquid-glass .skin-stroke { stroke-width:1px; }
.variant-liquid-glass .sheen { stroke:var(--glass-specular, rgba(255, 255, 255, 0.5)); stroke-width:1px; opacity:.95; }
.sheen { fill:none; stroke:var(--island-top-sheen); stroke-width:1px; opacity:.85; }
.hem { fill:none; stroke-width:1.2px; }
.reticles { fill:none; stroke:var(--accent); stroke-width:1.35px; opacity:.82; stroke-linecap:square; }
.ruler { fill:none; stroke:var(--accent); stroke-width:1.25px; opacity:.9; stroke-linecap:round; }
.mecha-rails { fill:none; stroke:var(--accent); stroke-width:2px; stroke-dasharray:5 4; opacity:.72; }
.mecha-seam { fill:none; stroke:var(--accent); stroke-width:1.4px; opacity:.92; }
.pixel-slots { fill:none; stroke:#94a3b8; stroke-width:2px; }
.bp-marks { fill:none; stroke:#fde047; stroke-width:1.1px; opacity:.88; }
.bp-ruler { fill:none; stroke:rgba(224, 242, 254, .62); stroke-width:1px; }
.bp-ruler.is-line { stroke:#fde047; stroke-dasharray:4 3; stroke-width:1.2px; }
.bp-dim { fill:#fde047; font-family:var(--font-mono); font-size:9px; font-weight:700; letter-spacing:.08em; }
.neon-tube { fill:none; stroke-width:1.1px; stroke-dasharray:18 6; opacity:.72; }
.neon-line { fill:none; stroke-width:2.2px; stroke-linecap:round; }
/* 单路径边缘微呼吸高光：按主题语义色适配，仅驱动 stroke-dashoffset 与 opacity */
.breath-rim { fill:none; stroke:var(--accent, #8bb8ff); stroke-width:1.35px; stroke-linecap:round; stroke-linejoin:round; pointer-events:none; opacity:0; }
.variant-telemetry .breath-rim { stroke:#7dd3fc; }
.variant-mecha .breath-rim { stroke:#fbbf24; stroke-width:1.5px; stroke-linecap:square; stroke-linejoin:miter; }
.variant-pixel .breath-rim { stroke:#a3e635; stroke-width:2px; stroke-linecap:square; stroke-linejoin:miter; }
.variant-blueprint .breath-rim { stroke:#fde047; stroke-width:1.35px; stroke-linecap:square; stroke-linejoin:miter; }
.variant-neon .breath-rim { stroke:#00f0ff; stroke-width:1.6px; }
.variant-liquid-glass .breath-rim { stroke:rgba(240, 248, 255, 0.88); stroke-width:1.25px; }
/* 第 0 步底座：5 套新主题的描边与 breath-rim 颜色留空；第 1 步各主题 worker 只在自己标记块内追加 .variant-x 规则。 */
/* [theme:letterpress] begin */
/* 活字铅印：描边与湿墨线只用朱砂 / 纸白，不使用任何 filter 或投影 */
.variant-letterpress .skin,
.variant-letterpress .skin-stroke { stroke: var(--island-rim, rgba(244, 239, 228, .32)); stroke-width: 1px; stroke-linejoin: round; }
.variant-letterpress .sheen { stroke: rgba(244, 239, 228, .16); }
.variant-letterpress .hem { stroke-width: 1px; }
.variant-letterpress .breath-rim { stroke: #d9432f; stroke-width: 1.35px; stroke-linejoin: round; }
.variant-letterpress .lp-ink { fill: none; stroke: #d9432f; stroke-width: 1.6px; stroke-linejoin: round; stroke-linecap: round; opacity: 0; pointer-events: none; }
.variant-letterpress .lp-line { fill: none; stroke: rgba(244, 239, 228, .78); stroke-width: 1.4px; stroke-linecap: butt; }
/* [theme:letterpress] end */
/* [theme:clay] begin */
/* 陶土手作：厚底描边（无模糊）+ 奶油釉高光 + 釉面流光 */
.variant-clay .skin,
.variant-clay .skin-stroke { stroke:var(--island-rim, #a8937b); stroke-width:1.4px; stroke-linejoin:round; stroke-linecap:round; }
.variant-clay .skin-fill { fill:var(--surface); }
.variant-clay .sheen { stroke:var(--island-top-sheen, rgba(243, 230, 210, .34)); stroke-width:1px; opacity:.9; }
.variant-clay .hem { stroke-width:1.2px; opacity:.8; }
.variant-clay .breath-rim { stroke:#f3e6d2; stroke-width:1.5px; }
.clay-thick { fill:none; stroke:var(--clay-thick, #1a120f); stroke-width:2.2px; stroke-linecap:round; opacity:.9; }
.clay-line { fill:none; stroke:var(--island-hem-b, #f3e6d2); stroke-width:1px; stroke-linecap:round; opacity:.85; }
.clay-glaze { fill:none; stroke:#f3e6d2; stroke-width:1.5px; stroke-linecap:round; stroke-linejoin:round; opacity:0; pointer-events:none; }
/* [theme:clay] end */
/* [theme:cassette] begin */
.variant-cassette .skin { stroke:rgba(143, 211, 214, .34); stroke-width:1.2px; stroke-linejoin:round; }
.variant-cassette .skin-fill { fill:var(--surface); }
.variant-cassette .skin-stroke { stroke:rgba(143, 211, 214, .34); stroke-width:1.2px; stroke-linejoin:round; }
.variant-cassette .breath-rim { stroke:#ff7a1a; stroke-width:1.4px; stroke-linecap:butt; stroke-linejoin:round; }
.cas-tape { fill:none; stroke:rgba(143, 211, 214, .42); stroke-width:2px; stroke-dasharray:6 6; stroke-linecap:butt; }
.cas-tape.is-running { stroke:#ff7a1a; animation:cas-tape-run 620ms linear infinite; }
.cas-tape.is-running.is-question { stroke:#ffc145; animation-duration:1100ms; }
.cas-line { fill:none; stroke:#ff7a1a; stroke-width:2px; stroke-linejoin:miter; }
.cas-glare { pointer-events:none; }
@keyframes cas-tape-run { to { stroke-dashoffset:-12; } }
/* [theme:cassette] end */
/* [theme:bamboo] begin */
.variant-bamboo .skin,
.variant-bamboo .skin-stroke { stroke:var(--island-rim, #5d6b3a); stroke-width:1px; stroke-linejoin:round; }
.variant-bamboo .skin-fill { fill:var(--surface); }
.bm-seams { fill:none; stroke:#5d6b3a; stroke-width:1px; opacity:.9; }
.bm-rails { fill:none; stroke:#5d6b3a; stroke-width:1px; opacity:.9; }
.bm-rails.is-line { stroke-width:2px; opacity:1; }
.bm-rail-hi { fill:none; stroke:rgba(233, 236, 207, .13); stroke-width:1px; }
.bm-knot { fill:#c8452f; }
.bm-sweep { fill:none; stroke:#e9eccf; stroke-width:1px; opacity:0; }
.variant-bamboo .breath-rim { stroke:#b8c47a; stroke-width:1.25px; }
/* [theme:bamboo] end */
/* [theme:racing] begin */
.variant-racing .skin,
.variant-racing .skin-stroke { stroke:#f5f7fa; stroke-width:1px; stroke-linejoin:miter; stroke-linecap:butt; }
.variant-racing .rc-speedlines { fill:none; stroke:#f5f7fa; stroke-width:1px; opacity:.34; stroke-linecap:butt; }
.variant-racing .rc-stripe { fill:none; stroke:#f5f7fa; stroke-width:3px; stroke-linecap:butt; }
.variant-racing .rc-stripe.is-line { stroke-width:2px; }
.variant-racing .breath-rim { stroke:#ff2a2a; stroke-width:1.5px; stroke-linecap:square; stroke-linejoin:miter; }
/* [theme:racing] end */
.breath-rim.is-question { stroke:var(--warning, #fbbf24); }
.variant-blueprint .breath-rim.is-question { stroke:#fde047; }
.variant-pixel .breath-rim.is-question { stroke:#facc15; }
@media (forced-colors:active) {
  .skin, .skin-fill { fill:Canvas; }
  .skin, .skin-stroke { stroke:CanvasText; }
  .sheen, .hem, .reticles, .ruler, .mecha-rails, .mecha-seam, .pixel-slots,
  .bp-grid, .bp-marks, .bp-ruler, .bp-dim, .neon-tube, .neon-line, .breath-rim { display:none; }
}
</style>
