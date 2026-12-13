<script setup lang="ts">
/**
 * IslandCrystalSplitStretch — 流晶主题贴顶分层（`split`）专属的官网 `GlassSelect`（`stretch` 液态缩颈拉断）引擎。
 *
 * 100% 忠实移植官网 `glass-popup.tsx` (`opening: 'stretch'`) 与 `engine.ts` (`GOOEY`, `QUICK.stretch`, `uBlob`, `uBlobNeck`)：
 * 1. 展开时：下方悬浮玻璃主卡从顶部贴顶母舰内部涌出，通过 `engine.ts` 的 `blob` + `blob.neck`（`uBlobNeck`）
 *    在母舰与悬浮卡之间拉出液态玻璃粘滞颈部 → 向下伸展 → 到达 8px 间隙后颈部收细弹性拉断（`ATTACH` → `snapSpeed` → `LET_GO`），
 *    两块独立玻璃承接细腻弹性微震（`recoil`）回稳，悬浮卡内容错峰显现；
 * 2. 收起时：将展开轨迹按 `rec` 帧序列精确倒带回放（`rewind`），悬浮卡先淡出内容并向上回弹，
 *    再次与母舰拉出粘滞液态颈部融汇，完整吸回顶部母舰；
 * 3. 静止稳态（完全展开或完全收起）立即退出并通知宿主切回各自独立的 `LiquidGlassCard` 休眠（0% GPU 占用），
 *    完整保留 8px `.split-pointer-bridge` 桥接防误收起交互。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue'
import { drawAround, drawDom } from '@/lib/liquidGlass/vendor/dom-snapshot'
import {
  DESIGN_HEIGHT,
  GOOEY,
  QUICK,
  clamp,
  getGlassEngine,
  lerp,
  rgbCss,
  smooth,
  stepSpring,
  surfaceColorOf,
  type GlassEngine,
  type GlassLens,
  type GlassView,
  type Rgb,
  type Spring,
} from '@/lib/liquidGlass/vendor/engine'
import { isDesktop } from '@/lib/desktop/desktop'
import { hasDesktopBackdropFrame, paintDesktopBackdropRegion } from '@/lib/liquidGlass/desktopBackdrop'
import { glassOptics } from '@/lib/liquidGlass/opticsConfig'
import type { MotionMode } from '@/lib/motions'

/** 官网 `glass-popup.tsx` 颈部粘连与断裂释放弹簧常数。 */
const ATTACH = { omega: 28, zeta: 1 }
const LET_GO = { omega: 16, zeta: 1 }
const NEAR_EDGE = 0.3
const PAD_X = 28
const PAD_TOP = 16
const PAD_BOTTOM = 44

const props = defineProps<{
  /** 是否激活（仅流晶主题 + split 形态 + 非细线态 + 非减弱动效 + 非瞬切）。 */
  active: boolean
  /** 灵动岛当前是否展开。 */
  expanded: boolean
  /** 顶部贴顶母舰 DOM 引用。 */
  topShellEl: HTMLElement | null
  /** 下方悬浮主卡 DOM 引用。 */
  cardShellEl: HTMLElement | null
  /** 下方悬浮主卡圆角半径（px）。 */
  cardRadius: number
  /** 当前动效节奏（与设置页 5 项动效节奏联动）。 */
  motionMode: MotionMode
  /** 是否开启彩光折射底板（与静态 LiquidGlassCard 保持一致，消除收起态先闪白再切回彩光流晶的底色跳变）。 */
  auroraMode?: boolean
  /** 彩光折射光斑浓度（0~1）。 */
  auroraIntensity?: number
  /** 是否开启路线 1B 桌面折射底板（动画期间直接复用最新桌面穿透帧，零白闪衔接）。 */
  desktopBackdropMode?: boolean
  /** 顶栏母舰自适应背景极性（深色桌面背后采用暗烟熏折射色，杜绝展开/收起瞬间闪白）。 */
  topTone?: 'light' | 'dark'
  /** 下方悬浮卡自适应背景极性（支持跨亮暗交界分别着色）。 */
  cardTone?: 'light' | 'dark'
  /** 静止态顶栏玻璃的 tint（与静态 LiquidGlassCard 同一参数，用于让过渡材质承接结算参数）。 */
  topTint?: number
  /** 静止态下卡玻璃的 tint（同上）。 */
  cardTint?: number
}>()

const emit = defineEmits<{
  /** 过渡进行中状态变化（true 时宿主挂起上下两块静态 LiquidGlassCard，由本统一 SDF 画布绘制）。 */
  'animating-change': [value: boolean]
  /** 拉伸画布托底覆盖期（含物理运动期 + 结算交接淡出期），期间宿主压制 CSS 降级底色杜绝交接闪白。 */
  'covering-change': [value: boolean]
  /** 展开或收起物理过程彻底结算完成（收起完成时宿主据此隐藏 splitCardVisible）。 */
  settled: [expanded: boolean]
}>()

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvasEl')
const shadowRef = useTemplateRef<HTMLElement>('shadowEl')
const isAnimating = ref(false)
const isCovering = ref(false)

/** 根据动效节奏微调官网 `GOOEY` 参数，既保留原味缩颈拉断物理，又清晰区分 5 套节奏。 */
const stretchTune = computed(() => {
  switch (props.motionMode) {
    case 'bounce':
      return {
        openPace: 1.24,
        closePace: 1.18,
        openDamping: 0.76,
        detachAt: 0.16,
        snapSpeed: 5.6,
        neckSoftness: 52,
        neckPull: 13,
        kick: 6.2,
        panelJolt: 8.5,
        triggerJolt: 3.0,
        maxDurationMs: 920,
      }
    case 'sweep':
      return {
        openPace: 1.12,
        closePace: 1.12,
        openDamping: 0.85,
        detachAt: 0.22,
        snapSpeed: 4.8,
        neckSoftness: 58,
        neckPull: 14,
        kick: 5.5,
        panelJolt: 7.0,
        triggerJolt: 2.5,
        maxDurationMs: 880,
      }
    case 'focus':
      return {
        openPace: Math.max(1.65, QUICK.stretch.open),
        closePace: Math.max(1.45, QUICK.stretch.close * 1.15),
        openDamping: 0.96,
        detachAt: GOOEY.detachAt,
        snapSpeed: 6.8,
        neckSoftness: 42,
        neckPull: 9,
        kick: 4.5,
        panelJolt: 4.5,
        triggerJolt: 1.8,
        maxDurationMs: 650,
      }
    case 'glide':
    default:
      return {
        openPace: 1.56,
        closePace: 1.32,
        openDamping: 0.91,
        detachAt: 0.16,
        snapSpeed: Math.max(5.8, GOOEY.snapSpeed),
        neckSoftness: 48,
        neckPull: 11,
        kick: 5.2,
        panelJolt: 5.5,
        triggerJolt: 2.2,
        maxDurationMs: 760,
      }
  }
})

let engine: GlassEngine | null = null
let view: GlassView | null = null
let teardown: (() => void) | null = null
let triggerGoalFn: ((openGoal: boolean) => void) | null = null

function setAnimating(next: boolean): void {
  if (isAnimating.value === next) return
  isAnimating.value = next
  emit('animating-change', next)
}

function setCovering(next: boolean): void {
  if (isCovering.value === next) return
  isCovering.value = next
  emit('covering-change', next)
}

function mountStretch(): void {
  unmountStretch()
  if (!props.active) return
  const canvas = canvasRef.value
  const host = canvas?.parentElement
  const ctx = canvas?.getContext('2d')
  engine = getGlassEngine()
  if (!canvas || !host || !ctx || !engine) return
  const e = engine

  const open: Spring = { x: props.expanded ? 1 : 0, v: 0 }
  const bridge: Spring = { x: 0, v: 0 }
  const recoil: Spring = { x: 0, v: 0 }

  let goal = props.expanded ? 1 : 0
  let running = false
  let hasPainted = false
  let transitionGen = 0
  let safetyTimer: ReturnType<typeof setTimeout> | undefined
  let joined = false
  let wasJoined = false
  let pushed = props.expanded
  let snapped = props.expanded
  let contentOut = props.expanded ? 1 : 0
  let lastStickOutPx = props.expanded ? 240 : 0
  let surface: Rgb = [0.95, 0.96, 0.98]

  const page = {
    canvas: document.createElement('canvas'),
    ctx: null as CanvasRenderingContext2D | null,
    key: '',
    stale: true,
    fill: '',
  }

  const syncCardContentVisual = (alpha: number, rideY: number, blurPx: number) => {
    const card = props.cardShellEl
    if (!card) return
    const inner = card.querySelector<HTMLElement>('.expanded-content')
    if (inner) {
      inner.style.opacity = alpha.toFixed(3)
      inner.style.transform = Math.abs(rideY) > 0.15 ? `translate3d(0, ${rideY.toFixed(2)}px, 0)` : ''
      inner.style.filter = blurPx >= 0.5 ? `blur(${blurPx.toFixed(1)}px)` : ''
    }
  }

  /** 无论展开还是收起结束或卸载，一律彻底清空 `.expanded-content` 与卡片裁切内联样式，严禁残留污染其他主题与形态。 */
  const clearCardContentVisual = () => {
    const card = props.cardShellEl
    if (!card) return
    card.style.clipPath = ''
    const inner = card.querySelector<HTMLElement>('.expanded-content')
    if (inner) {
      inner.style.opacity = ''
      inner.style.transform = ''
      inner.style.filter = ''
    }
    if (shadowRef.value) {
      shadowRef.value.style.opacity = '0'
    }
  }

  const clearSafetyTimer = () => {
    if (safetyTimer !== undefined) {
      clearTimeout(safetyTimer)
      safetyTimer = undefined
    }
  }

  /**
   * 结算交接分两段：先让静止玻璃在画布底下淡入（HANDOFF_HOLD_MS），再把画布淡出（HANDOFF_FADE_MS）。
   * 过渡材质（SDF blob）与静止材质（LiquidGlassCard 的 WebGL 玻璃）是两套独立渲染，
   * 通透度/高光不可能逐像素一致；同帧换材质会整壳跳一档亮度（实测掉 43 luma）。
   * 若两层同时淡入淡出，两个半透明层叠在同一个背景上会「中间塌陷」：
   * 合成亮度 = 背景 + 差值 ×((1-t)+t²)，t=0.5 时只剩 75%，实测顶栏在结算瞬间掉 29 luma。
   * 因此改成先让静止玻璃在仍完全不透明的画布底下淡入，再单独淡出画布。
   *
   * HOLD 必须盖住静止玻璃自己的 200ms 淡入（它解除挂起后还要 ~90ms 重抓桌面背景才收敛，
   * 见 LiquidGlassCard 的 watch(() => props.suspended)），否则画布先淡出、静止玻璃还没成形，
   * 中间会露出裸桌面。实测 hold 130ms 时结算段仍有 +5.7 的单帧跳变，故取 210ms。
   */
  const HANDOFF_HOLD_MS = 210
  const HANDOFF_FADE_MS = 120
  let handoffHoldTimer: ReturnType<typeof setTimeout> | undefined
  let handoffFadeTimer: ReturnType<typeof setTimeout> | undefined
  let handoffGen = 0

  /** 取消正在进行的交接淡出（新过渡开始/组件卸载时调用），并立即恢复画布不透明度。 */
  const cancelHandoff = () => {
    if (handoffHoldTimer !== undefined) {
      clearTimeout(handoffHoldTimer)
      handoffHoldTimer = undefined
    }
    if (handoffFadeTimer !== undefined) {
      clearTimeout(handoffFadeTimer)
      handoffFadeTimer = undefined
    }
    handoffGen++
    const canvas = canvasRef.value
    if (canvas) {
      canvas.style.transition = ''
      canvas.style.opacity = ''
    }
  }

  /** 结算交接：先等静止玻璃淡入到位（画布仍全不透明），再线性淡出画布，淡出结束后清空画布。 */
  const beginHandoff = (gen: number) => {
    cancelHandoff()
    const myGen = handoffGen
    handoffHoldTimer = setTimeout(() => {
      handoffHoldTimer = undefined
      if (myGen !== handoffGen) return
      const canvas = canvasRef.value
      if (!canvas) return
      canvas.style.transition = `opacity ${HANDOFF_FADE_MS}ms cubic-bezier(0.33, 0, 0.2, 1)`
      canvas.style.opacity = '0'
      handoffFadeTimer = setTimeout(() => {
        handoffFadeTimer = undefined
        if (myGen !== handoffGen) return
        canvas.style.transition = ''
        canvas.style.opacity = ''
        // 淡出期间若又开始了新过渡，画布已被引擎接管，不能清空。
        if (gen !== transitionGen || running) return
        setCovering(false)
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        if (view) {
          view.dirty = true
          e.wake()
        }
      }, HANDOFF_FADE_MS + 40)
    }, HANDOFF_HOLD_MS)
  }

  const finishTransition = (finalOpen: boolean) => {
    clearSafetyTimer()
    running = false
    hasPainted = false
    open.x = finalOpen ? 1 : 0
    open.v = 0
    bridge.x = bridge.v = 0
    recoil.x = recoil.v = 0
    joined = wasJoined = false
    pushed = snapped = finalOpen
    contentOut = finalOpen ? 1 : 0
    const gen = ++transitionGen
    // 收起完成时先通知宿主将 splitCardVisible 置 false（加上 .is-split-hidden），再清理卡片 clipPath 与恢复静态顶卡，杜绝收尾帧卡片裸露闪现
    if (!finalOpen) {
      emit('settled', false)
    }
    clearCardContentVisual()
    setAnimating(false)
    beginHandoff(gen)
    if (finalOpen) {
      emit('settled', true)
    }
  }

  const shouldSkipEl = (el: Element): boolean => {
    if (el === canvas || el.hasAttribute('data-glass-skip')) return true
    if (el.matches('.island-hit-area')) return true
    return false
  }

  const measureBoxes = () => {
    const topEl = props.topShellEl
    const cardEl = props.cardShellEl
    if (!topEl || !cardEl || cardEl.classList.contains('is-split-hidden')) return null
    const a = topEl.getBoundingClientRect()
    const c = cardEl.getBoundingClientRect()
    if (a.width < 8 || a.height < 8 || c.width < 8 || c.height < 8) return null
    return { a, c }
  }

  const stepPhysics = (dt: number, still: boolean): boolean => {
    if (!running) return false
    if (still) {
      finishTransition(goal === 1)
      return false
    }

    const tune = stretchTune.value
    const scaledDt = Math.min(dt, 0.04) * (goal === 1 ? tune.openPace : tune.closePace)

    // 关闭阶段直接启动干脆利落的连续回吸（~105ms 前完全没入母舰，彻底消除 F2 125~140ms 底部 15~20px 残留白舌）：
    // 卡片从第 1 帧立即向上紧贴母舰并连续压收回吸；内容可见度直接锁定真实探出高度 lastStickOutPx，
    // 只要卡片仍在母舰底沿下方探出 >18px 就保持 1.0→0.68 清晰可见，探出 <=4.5px 立即干净收口交回静态 GlassCard。
    if (goal === 0) {
      const closeOmega = props.motionMode === 'focus' ? 28 : props.motionMode === 'bounce' ? 22 : 25
      const m1 = stepSpring(open, 0, { omega: closeOmega, zeta: 0.98 }, scaledDt)
      const reattach = open.x < 0.88 && open.x > 0.05
      const m2 = stepSpring(
        bridge,
        reattach ? 1 : 0,
        reattach ? { omega: 26, zeta: 1 } : LET_GO,
        scaledDt,
      )
      const m3 = stepSpring(recoil, 0, { omega: 18, zeta: 0.96 }, scaledDt)
      if (!wasJoined && joined) {
        recoil.v += 1.2
      }
      wasJoined = joined

      if ((!m1 && !m2 && !m3) || open.x <= 0.004 || (hasPainted && lastStickOutPx <= 2)) {
        finishTransition(false)
        return false
      }
      return true
    }

    const weight = Math.max(GOOEY.weight, 0.1)
    const kick = tune.kick / weight
    const m1 = stepSpring(
      open,
      goal,
      { omega: GOOEY.openSpeed, zeta: tune.openDamping },
      scaledDt,
    )
    const attached = open.x < tune.detachAt
    const m2 = stepSpring(
      bridge,
      attached ? 1 : 0,
      attached ? ATTACH : snapped ? LET_GO : { omega: tune.snapSpeed, zeta: 1 },
      scaledDt,
    )

    if (!pushed && open.x > 0.02) {
      pushed = true
      recoil.v += kick * 0.5
    }
    if (wasJoined && !joined && !snapped) {
      snapped = true
      recoil.v += kick
    }
    wasJoined = joined

    let m3 = stepSpring(
      recoil,
      0,
      { omega: 14, zeta: 0.88 },
      scaledDt,
    )
    if (m3 && Math.abs(recoil.x) < 0.02 && Math.abs(recoil.v) < 0.06) {
      recoil.x = recoil.v = 0
      m3 = false
    }

    // 展开时内容随卡片一探出母舰底沿即保持 0.55→1.0 清晰可见（被 cardEl.style.clipPath 严格裁在玻璃内，杜绝展开中段白舌）
    contentOut = 0.55 + 0.45 * smooth(0.0, 0.32, clamp(open.x))
    const rideY = 0.65 * tune.panelJolt * recoil.x * smooth(0, 0.35, clamp(open.x))
    syncCardContentVisual(contentOut, rideY, contentOut < 0.99 ? (1 - contentOut) * 1.8 : 0)

    const moving = m1 || m2 || m3 || contentOut < 0.99
    const landedOpen =
      Math.abs(open.x - 1) < 0.004 &&
      Math.abs(open.v) < 0.06 &&
      bridge.x < 0.02 &&
      Math.abs(recoil.x) < 0.02 &&
      contentOut >= 0.99

    if (!moving || landedOpen) {
      finishTransition(true)
      return false
    }
    return true
  }

  const glassView: GlassView = {
    canvas,
    ctx,
    dirty: true,
    visible: true,
    button: false,
    pull: false,
    choices: false,
    step: stepPhysics,
    lens: (refresh): GlassLens | null => {
      if (!running) return null
      const boxes = measureBoxes()
      if (!boxes) return null
      const { a, c } = boxes
      const hostRect = host.getBoundingClientRect()
      if (refresh || page.stale) {
        const s = e.resolveColor(surfaceColorOf(host.parentElement))
        const lum = 0.2126 * s[0] + 0.7152 * s[1] + 0.0722 * s[2]
        surface = lum < 0.25 ? [0.95, 0.97, 0.99] : [s[0], s[1], s[2]]
      }

      const tune = stretchTune.value
      const y = clamp(open.x, -0.04, 1.12)
      const t = clamp(y)
      const b = clamp(bridge.x, 0, 1.1)
      const rc = Math.round(recoil.x * 128) / 128
      const hold = b * smooth(0, 0.6, t)

      // 顶部母舰几何（带拉丝期轻微下坠张力与断裂回弹微震）
      const bodyCx = a.left + a.width / 2
      const bodyCy = a.top + a.height / 2 + (GOOEY.triggerSag * 0.55 * hold - tune.triggerJolt * rc)
      const bodyHx = a.width / 2 - 1.5 * hold + 2.4 * rc
      const bodyHy = a.height / 2 + 0.85 * hold - 1.4 * rc

      // 下方悬浮主卡几何：展开期从母舰底沿内部拉出并保持粘滞颈部；收起期顶边立即向上贴紧母舰底沿避免悬吊空档
      const edge = a.bottom
      const jolt = tune.panelJolt * rc * smooth(0, 0.35, t)
      const near =
        goal === 0
          ? lerp(edge - 4, c.top, smooth(0.05, 0.92, t)) + jolt
          : lerp(edge - 6, c.top - tune.neckPull * b, smooth(0, NEAR_EDGE, t)) + jolt
      const far = lerp(edge - 1, c.bottom, y) + jolt * 0.5
      const blobHx = Math.max(24, lerp(a.width * 0.34, c.width / 2, y) * (1 - 0.012 * rc))
      const blobHy = Math.max(Math.abs(far - near) / 2, 1)
      const blobCx = lerp(bodyCx, c.left + c.width / 2, t)
      const blobCy = (near + far) / 2
      const blobR = Math.min(lerp(props.cardRadius, props.cardRadius * 1.85, b), blobHx, blobHy)

      // 精确计算 SDF 融合半径 k 与是否仍处于粘连桥接态（glass-popup.tsx:604-606）
      const stickOut = Math.max(0, far - edge)
      lastStickOutPx = stickOut
      const k = Math.max(tune.neckSoftness * b * smooth(0, 90, stickOut), 0.05)
      joined = k > 2 * Math.max(near - (bodyCy + bodyHy), 0)

      // 关闭期按真实探出高度 stickOut 连续收束内容：72px→4px 提前干净淡出，
      // 避免壳体只剩窄条时仍残留半截列表/文字形成“锯齿拖影”，玻璃本体由拉伸画布完整承接。
      if (goal === 0) {
        contentOut = smooth(4, 72, stickOut)
        const rideY = -(1 - t) * 10
        syncCardContentVisual(contentOut, rideY, contentOut < 0.96 ? (1 - contentOut) * 1.6 : 0)
      }

      // 将卡片 DOM（含正文与底部收起拉条）严格裁切在实时伸展的液态玻璃轮廓之内，杜绝任意中间帧图标或拉条探出壳外
      const cardEl = props.cardShellEl
      if (cardEl) {
        const clipTop = clamp(near - c.top, 0, c.height)
        const clipRight = clamp(c.right - (blobCx + blobHx), 0, c.width)
        const clipBottom = clamp(c.bottom - far, 0, c.height)
        const clipLeft = clamp(blobCx - blobHx - c.left, 0, c.width)
        cardEl.style.clipPath = `inset(${clipTop.toFixed(1)}px ${clipRight.toFixed(1)}px ${clipBottom.toFixed(1)}px ${clipLeft.toFixed(1)}px round ${blobR.toFixed(1)}px)`
      }

      // 更新紧贴拉出中玻璃轮廓的柔和 CSS 阴影
      if (shadowRef.value) {
        const outShadow = smooth(0, 48, stickOut)
        shadowRef.value.style.left = `${(blobCx - blobHx - hostRect.left).toFixed(1)}px`
        shadowRef.value.style.top = `${(blobCy - blobHy - hostRect.top).toFixed(1)}px`
        shadowRef.value.style.width = `${(blobHx * 2).toFixed(1)}px`
        shadowRef.value.style.height = `${(blobHy * 2).toFixed(1)}px`
        shadowRef.value.style.borderRadius = `${blobR.toFixed(1)}px`
        shadowRef.value.style.opacity = outShadow.toFixed(3)
      }

      // 计算包含母舰 + 颈部 + 悬浮卡的统一 WebGL2 画布包围盒
      const L = Math.floor(Math.min(a.left, c.left, blobCx - blobHx) - PAD_X)
      const T = Math.floor(Math.min(a.top, bodyCy - bodyHy) - PAD_TOP)
      const R = Math.ceil(Math.max(a.right, c.right, blobCx + blobHx) + PAD_X)
      const B = Math.ceil(Math.max(a.bottom, c.bottom, blobCy + blobHy) + PAD_BOTTOM)
      const W = Math.max(32, R - L)
      const H = Math.max(32, B - T)

      const isAurora = Boolean(props.auroraMode)
      const isDesktopRefract = Boolean(props.desktopBackdropMode)
      const topDark = props.topTone === 'dark'
      const cardDark = props.cardTone === 'dark'
      const darkTintRgb: Rgb = [26 / 255, 31 / 255, 42 / 255]
      const topTintColor: Rgb = topDark ? darkTintRgb : [1, 1, 1]
      const cardTintColor: Rgb = cardDark ? darkTintRgb : [1, 1, 1]
      if (topDark || cardDark) {
        surface = [0.14, 0.16, 0.21]
      }
      const desktopTint = clamp(0.18 + (glassOptics.acrylicTintAlpha / 210) * 0.5, 0.16, 0.74)
      const collapsedTint = isDesktopRefract
        ? desktopTint
        : isAurora
          ? 0.2
          : clamp(glassOptics.collapsedAlpha * 0.88, 0.14, 0.96)
      const expandedTint = isDesktopRefract
        ? clamp(desktopTint + 0.04, 0.2, 0.78)
        : isAurora
          ? 0.24
          : clamp(glassOptics.expandedAlpha * 0.96, 0.5, 0.99)
      // 桌面折射下过渡材质必须与静止玻璃同覆盖度：结算瞬间画布让位给静态 LiquidGlassCard，
      // 两者覆盖度不同就会在单帧里整壳跳一档亮度（旧实现过渡 0.37 / 静止 0.70，掉档 33 或回弹 21）。
      // 公式与 LiquidGlassCard 的 tintCover 一字不差，改那边必须同步这里。
      const staticCover = (tint: number | undefined, dark: boolean) => {
        const requested = clamp(tint ?? (isAurora ? 0.42 : dark ? 0.62 : 0.85), 0.04, 0.99)
        return dark
          ? clamp(0.32 + requested * 0.42, 0.36, 0.66)
          : clamp(0.34 + requested * 0.5, 0.34, 0.7)
      }
      const topFrost = isDesktopRefract ? staticCover(props.topTint, topDark) : collapsedTint
      const cardFrost = isDesktopRefract ? staticCover(props.cardTint, cardDark) : expandedTint
      const specular = clamp(glassOptics.specular, 0, 2.2)
      const blurPx = isDesktopRefract
        ? clamp(1.6 + glassOptics.cardFrost * 9.5 + glassOptics.frost * 8, 0.5, 14)
        : Math.max(0, 3.5 + glassOptics.frost * 14)
      const refractPx = clamp(glassOptics.refract * 1.45, 8, 56)

      return {
        left: L - hostRect.left,
        top: T - hostRect.top,
        width: W,
        height: H,
        unit: Math.max(24, a.height) / DESIGN_HEIGHT,
        cx: bodyCx - L,
        cy: bodyCy - T,
        hx: bodyHx,
        hy: bodyHy,
        radius: Math.min(14, bodyHy),
        corners: [0, 0, Math.min(14, bodyHy), Math.min(14, bodyHy)],
        bodyX: 0,
        blob: {
          x: blobCx - bodyCx,
          y: blobCy - bodyCy,
          hx: blobHx,
          hy: blobHy,
          r: blobR,
          k,
          // 官网核心：将桥接融汇收拢到中轴形成真实缩颈（uBlobNeck），随后拉断分裂
          neck: { x: 0, w: Math.max(36, a.width * lerp(0.2, 0.6, clamp(b))) },
          material: {
            frost: cardFrost,
            blur: blurPx,
            bendCurve: 12,
            bendDepth: 0.7,
            borderAlpha: cardDark ? clamp(0.16 * specular, 0.06, 0.24) : clamp(0.56 * specular, 0.1, 0.78),
            borderWidth: 0.95,
            color: cardTintColor,
            saturation: 1.5,
            borderShade: 1,
          },
        },
        bevel: DESIGN_HEIGHT * 0.42,
        shadow: 0.04,
        shadowSoftness: 24,
        shadowOffset: 10,
        strength: Math.max(0.22 * specular, 0.04),
        color: topTintColor,
        surface,
        edgeClear: 0.2,
        border: [1, 1, 1],
        borderAlpha: topDark ? clamp(0.16 * specular, 0.06, 0.24) : clamp(0.56 * specular, 0.12, 0.78),
        borderWidth: 1.0,
        outline: {
          color: topDark ? [1, 1, 1] : [15 / 255, 23 / 255, 42 / 255],
          alpha: topDark ? 0.07 : 0.12,
          width: 1.0,
        },
        cursorLight: false,
        pointerLight: false,
        tune: {
          rim: (topDark || cardDark ? 0.24 : 0.72) * specular,
          fresnel: (topDark || cardDark ? 0.18 : 0.46) * specular,
          inner: topDark || cardDark ? 0.08 : 0.14,
          reflection: (topDark || cardDark ? 0.2 : 0.48) * specular,
          caustic: 0.28 * clamp(glassOptics.caustic, 0, 2.2),
          mirror: 0.42 * clamp(glassOptics.mirror, 0, 2),
          bendCurve: 10,
          bendDepth: 0.72,
          saturation: 1.5,
          frostEdge: 1.1,
        },
        reflection:
          glassOptics.mirror > 0.02
            ? {
                height: a.height,
                paint: (around, reach) => {
                  drawAround(around, document.body, { left: L, top: T, width: W, height: H }, reach, {
                    skip: shouldSkipEl,
                    onStale: () => {
                      page.stale = true
                      if (view) view.dirty = true
                      e.wake()
                    },
                  })
                },
              }
            : undefined,
        refraction: {
          paint: (back) => {
            if (isDesktopRefract && (isDesktop || topDark || cardDark)) {
              if (isDesktop && hasDesktopBackdropFrame()) {
                paintDesktopBackdropRegion(
                  back,
                  { left: L, top: T, width: W, height: H },
                  0,
                  0,
                  W,
                  H,
                  0,
                  0,
                  topDark || cardDark,
                )
              } else {
                paintDesktopBackdropRegion(
                  back,
                  { left: L, top: T, width: W, height: H },
                  0,
                  0,
                  W,
                  H,
                  0,
                  0,
                  topDark || cardDark,
                )
              }
              return true
            }
            if (isAurora) {
              // 彩光折射模式同源底层柔彩光斑（支持深/浅双极性基底）：与静态 LiquidGlassCard 完全无缝衔接，零闪白跳变
              const alpha = clamp(props.auroraIntensity ?? glassOptics.auroraIntensity, 0, 1)
              const baseGrad = back.createLinearGradient(0, 0, W, H)
              if (topDark || cardDark) {
                baseGrad.addColorStop(0, '#121723')
                baseGrad.addColorStop(0.5, '#0f1420')
                baseGrad.addColorStop(1, '#141322')
              } else {
                baseGrad.addColorStop(0, '#f7faff')
                baseGrad.addColorStop(0.5, '#f3f6fc')
                baseGrad.addColorStop(1, '#f8f5fb')
              }
              back.fillStyle = baseGrad
              back.fillRect(0, 0, W, H)
              if (alpha > 0.01) {
                const span = Math.max(W, H)
                const blobs = [
                  { x: W * 0.18, y: H * 0.22, r: span * 0.45, c0: `rgba(96, 165, 250, ${(0.52 * alpha).toFixed(3)})`, c1: `rgba(129, 140, 248, ${(0.24 * alpha).toFixed(3)})` },
                  { x: W * 0.84, y: H * 0.2, r: span * 0.42, c0: `rgba(251, 191, 36, ${(0.42 * alpha).toFixed(3)})`, c1: `rgba(251, 146, 60, ${(0.2 * alpha).toFixed(3)})` },
                  { x: W * 0.28, y: H * 0.84, r: span * 0.44, c0: `rgba(56, 189, 248, ${(0.45 * alpha).toFixed(3)})`, c1: `rgba(45, 212, 191, ${(0.2 * alpha).toFixed(3)})` },
                  { x: W * 0.8, y: H * 0.82, r: span * 0.44, c0: `rgba(167, 139, 250, ${(0.46 * alpha).toFixed(3)})`, c1: `rgba(232, 121, 249, ${(0.22 * alpha).toFixed(3)})` },
                ]
                for (const bl of blobs) {
                  const g = back.createRadialGradient(bl.x, bl.y, 0, bl.x, bl.y, Math.max(24, bl.r))
                  g.addColorStop(0, bl.c0)
                  g.addColorStop(0.55, bl.c1)
                  g.addColorStop(1, 'rgba(255, 255, 255, 0)')
                  back.fillStyle = g
                  back.fillRect(0, 0, W, H)
                }
              }
              return true
            }
            const fill = rgbCss(surface)
            const recoloured = fill !== page.fill
            page.fill = fill
            back.fillStyle = fill
            back.fillRect(0, 0, W, H)
            const target = back.canvas
            const key = `${target.width}:${target.height}:${L}:${T}:${Math.round(scrollX)}:${Math.round(scrollY)}`
            if (!page.ctx) page.ctx = page.canvas.getContext('2d')
            // 过渡期间仅在画布扩张或标记过期时重拍底层壁纸，确保 60fps 丝滑无掉帧
            const again = !!page.ctx && (page.stale || key !== page.key)
            if (page.ctx && again) {
              page.stale = false
              page.key = key
              if (page.canvas.width !== target.width || page.canvas.height !== target.height) {
                page.canvas.width = target.width
                page.canvas.height = target.height
              }
              page.ctx.setTransform(1, 0, 0, 1, 0, 0)
              page.ctx.clearRect(0, 0, target.width, target.height)
              page.ctx.setTransform(back.getTransform())
              drawDom(page.ctx, document.body, {
                origin: { left: L, top: T },
                region: { left: L, top: T, right: L + W, bottom: T + H },
                skip: shouldSkipEl,
                onStale: () => {
                  page.stale = true
                  if (view) view.dirty = true
                  e.wake()
                },
              })
            }
            back.save()
            back.setTransform(1, 0, 0, 1, 0, 0)
            back.drawImage(page.canvas, 0, 0)
            back.restore()
            return again || recoloured
          },
          refract: refractPx,
          magnify: 0,
          dispersion: clamp(glassOptics.dispersion * 0.45, 0, 0.25),
          blurCenter: 0.28,
          blurEdge: 1.8,
          frost: topFrost,
          blur: blurPx,
          blurMix: 0.92,
        },
        screenX: bodyCx,
        screenY: bodyCy,
      }
    },
    drawn: () => {
      // 仅在统一 SDF 画布真正绘出首帧后再隐藏上下静态壳体，彻底杜绝 WebGL2 异常时壳体凭空消失
      if (running && !hasPainted) {
        hasPainted = true
        setAnimating(true)
      }
    },
    lost: () => {
      finishTransition(goal === 1)
    },
  }

  view = glassView
  e.add(glassView)

  triggerGoalFn = (openGoal: boolean) => {
    const nextGoal = openGoal ? 1 : 0
    if (nextGoal === goal && !running) return
    clearSafetyTimer()
    // 新过渡立即接管画布：取消上一轮结算的淡出，恢复不透明度 1 由引擎重新绘制。
    cancelHandoff()
    transitionGen++
    goal = nextGoal
    if (openGoal) {
      if (!running) {
        open.x = 0
        open.v = 0
        bridge.x = 1
        bridge.v = 0
        recoil.x = recoil.v = 0
        pushed = snapped = joined = wasJoined = false
        contentOut = 0.55
        lastStickOutPx = 0
        if (props.cardShellEl) {
          props.cardShellEl.style.clipPath = `inset(0px 0px 100% 0px round ${props.cardRadius}px)`
        }
        syncCardContentVisual(0.55, 0, 1.0)
      }
      page.stale = true
    } else if (!running) {
      // 收起从真实静止态（完全展开、速度 0）起步，绝不注入人为初速度或颈部位移：
      // 弹簧自然加速回吸，既保留 Apple 流体的连续感，也避免首帧卡片/颈部硬跳。
      open.x = 1
      open.v = 0
      bridge.x = 0
      bridge.v = 0
      recoil.x = recoil.v = 0
      pushed = snapped = joined = wasJoined = false
      contentOut = 1
      lastStickOutPx = props.cardShellEl?.offsetHeight || 240
    }
    // 半途反向：完整继承当前位移与速度，由同一弹簧自然掉头；第 0 帧即刻挂起静态壳体并进入托底覆盖，消除等待首次 rAF drawn() 的空窗闪白帧
    running = true
    hasPainted = false
    setCovering(true)
    setAnimating(true)
    glassView.dirty = true
    glassView.repaint = true
    e.wake()
    // 安全兜底超时：即便 WebGL2 暂停或引擎未唤醒，也保证在规定时限内干净结算不卡死
    const limitMs = stretchTune.value.maxDurationMs
    safetyTimer = setTimeout(() => {
      if (running) finishTransition(goal === 1)
    }, limitMs)
  }

  teardown = () => {
    clearSafetyTimer()
    cancelHandoff()
    triggerGoalFn = null
    clearCardContentVisual()
    setAnimating(false)
    setCovering(false)
    e.remove(glassView)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    view = null
  }
}

function unmountStretch(): void {
  teardown?.()
  teardown = null
}

watch(
  () => props.active,
  (on) => {
    if (on) void nextTick(mountStretch)
    else unmountStretch()
  },
)

watch(
  () => props.expanded,
  (next) => {
    if (!props.active) return
    if (!triggerGoalFn) mountStretch()
    if (triggerGoalFn) {
      triggerGoalFn(next)
    } else {
      emit('settled', next)
    }
  },
  { flush: 'post' },
)

onMounted(() => {
  if (props.active) mountStretch()
})

onBeforeUnmount(unmountStretch)
</script>

<template>
  <div v-if="active" class="crystal-split-stretch-layer" :class="{ 'is-animating': isAnimating }" aria-hidden="true">
    <span ref="shadowEl" class="crystal-split-stretch-shadow" aria-hidden="true" />
    <canvas ref="canvasEl" class="crystal-split-stretch-canvas" aria-hidden="true" />
  </div>
</template>

<style scoped>
.crystal-split-stretch-layer {
  position: absolute;
  inset: 0;
  z-index: 1;
  pointer-events: none;
  overflow: visible;
}

.crystal-split-stretch-canvas {
  position: absolute;
  z-index: 1;
  max-width: none;
  pointer-events: none;
  width: 0;
  height: 0;
}

.crystal-split-stretch-shadow {
  position: absolute;
  z-index: 0;
  pointer-events: none;
  opacity: 0;
  box-shadow:
    0 18px 42px rgba(15, 23, 42, 0.11),
    0 4px 12px rgba(15, 23, 42, 0.055);
}
</style>
