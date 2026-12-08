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
import { glassOptics } from '@/lib/liquidGlass/opticsConfig'
import type { MotionMode } from '@/lib/motions'

/** 官网 `glass-popup.tsx` 颈部粘连与断裂释放弹簧常数。 */
const ATTACH = { omega: 28, zeta: 1 }
const LET_GO = { omega: 16, zeta: 1 }
const NEAR_EDGE = 0.3
const LIST_OUT = 0.07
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
}>()

const emit = defineEmits<{
  /** 过渡进行中状态变化（true 时宿主挂起上下两块静态 LiquidGlassCard，由本统一 SDF 画布绘制）。 */
  'animating-change': [value: boolean]
  /** 展开或收起物理过程彻底结算完成（收起完成时宿主据此隐藏 splitCardVisible）。 */
  settled: [expanded: boolean]
}>()

const canvasRef = useTemplateRef<HTMLCanvasElement>('canvasEl')
const shadowRef = useTemplateRef<HTMLElement>('shadowEl')
const isAnimating = ref(false)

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
  let safetyTimer: ReturnType<typeof setTimeout> | undefined
  let joined = false
  let wasJoined = false
  let pushed = props.expanded
  let snapped = props.expanded
  let contentOut = props.expanded ? 1 : 0
  let rec: { t: number; open: number; bridge: number; rc: number; snapped: boolean }[] = []
  let recT = 0
  let rewind: number | null = null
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

  const finishTransition = (finalOpen: boolean) => {
    clearSafetyTimer()
    running = false
    hasPainted = false
    rewind = null
    open.x = finalOpen ? 1 : 0
    open.v = 0
    bridge.x = bridge.v = 0
    recoil.x = recoil.v = 0
    joined = wasJoined = false
    pushed = snapped = finalOpen
    contentOut = finalOpen ? 1 : 0
    clearCardContentVisual()
    setAnimating(false)
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    if (view) {
      view.dirty = true
      e.wake()
    }
    emit('settled', finalOpen)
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
    const scaledDt = Math.min(dt, 0.05) * (goal === 1 ? tune.openPace : tune.closePace)

    // 收起触发精确倒带回放（忠实还原 glass-popup.tsx:1097-1146，让卡片反向拉丝融合吸回母舰）
    if (goal === 0 && rewind === null && rec.length > 1 && open.x > 0.01) {
      let i = rec.length - 1
      while (i > 0 && rec[i].open >= 0.992 && rec[i].bridge <= 0.025 && Math.abs(rec[i].rc) < 0.015) i--
      rewind = rec[Math.min(i + 1, rec.length - 1)].t
    }
    if (goal === 1 && rewind !== null) {
      // 倒带中途再次展开：从当前帧无跳变续演
      const at = rewind
      rec = rec.filter((f) => f.t <= at)
      recT = at
      rewind = null
      open.v = bridge.v = recoil.v = 0
      pushed = open.x > 0.02
    }

    if (rewind !== null) {
      const ratio = GOOEY.closeSpeed / Math.max(GOOEY.openSpeed, 0.1)
      rewind -= scaledDt * ratio
      contentOut = Math.max(0, contentOut - dt / LIST_OUT)
      if (rewind <= 0) {
        rec = []
        finishTransition(false)
        return false
      }
      let j = rec.length - 2
      while (j > 0 && rec[j].t > rewind) j--
      const f0 = rec[j]
      const f1 = rec[j + 1]
      const u = clamp((rewind - f0.t) / Math.max(f1.t - f0.t, 1e-4))
      open.x = lerp(f0.open, f1.open, u)
      bridge.x = lerp(f0.bridge, f1.bridge, u)
      recoil.x = lerp(f0.rc, f1.rc, u)
      open.v = bridge.v = recoil.v = 0
      snapped = f0.snapped
      wasJoined = joined
      syncCardContentVisual(contentOut, 0.75 * tune.panelJolt * recoil.x * smooth(0, 0.35, clamp(open.x)), (1 - contentOut) * 3.5)
      return true
    }

    const weight = Math.max(GOOEY.weight, 0.1)
    const kick = tune.kick / weight
    const m1 = stepSpring(
      open,
      goal,
      goal === 1 ? { omega: GOOEY.openSpeed, zeta: tune.openDamping } : { omega: GOOEY.closeSpeed, zeta: 0.75 },
      scaledDt,
    )
    const attached = goal === 1 ? open.x < tune.detachAt : true
    const m2 = stepSpring(
      bridge,
      attached ? 1 : 0,
      attached || goal === 0 ? ATTACH : snapped ? LET_GO : { omega: tune.snapSpeed, zeta: 1 },
      scaledDt,
    )

    if (goal === 1 && !pushed && open.x > 0.02) {
      pushed = true
      recoil.v += kick * 0.5
    }
    if (goal === 0) pushed = snapped = false
    if (wasJoined && !joined && goal === 1 && !snapped) {
      snapped = true
      recoil.v += kick
    }
    if (!wasJoined && joined && goal === 0) {
      recoil.v += kick * 0.5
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

    // 内容在卡片跨过 8px 间隙且已充分伸展后（open.x > 0.42）顺滑聚焦显现，杜绝图标探出液态玻璃底沿
    if (goal === 1) {
      contentOut = smooth(0.42, 0.9, clamp(open.x))
    } else {
      contentOut = Math.max(0, contentOut - dt / LIST_OUT)
    }
    const rideY = 0.65 * tune.panelJolt * recoil.x * smooth(0, 0.35, clamp(open.x))
    syncCardContentVisual(contentOut, rideY, contentOut < 0.99 ? (1 - contentOut) * 3.2 : 0)

    const moving = m1 || m2 || m3 || (goal === 1 && contentOut < 0.99)
    if (goal === 1 && rec.length < 1200) {
      recT += scaledDt
      rec.push({ t: recT, open: open.x, bridge: bridge.x, rc: recoil.x, snapped })
    }

    const landedOpen =
      goal === 1 &&
      Math.abs(open.x - 1) < 0.018 &&
      Math.abs(open.v) < 0.16 &&
      bridge.x < 0.03 &&
      Math.abs(recoil.x) < 0.035 &&
      contentOut >= 0.985

    if (!moving || landedOpen) {
      finishTransition(goal === 1)
      return false
    }
    if (goal === 0 && open.x < 0.014) {
      finishTransition(false)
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

      // 下方悬浮主卡几何（从母舰底沿内部拉出，带粘滞颈部牵引与断裂微弹）
      const edge = a.bottom
      const jolt = tune.panelJolt * rc * smooth(0, 0.35, t)
      const near = lerp(edge - 6, c.top - tune.neckPull * b, smooth(0, NEAR_EDGE, t)) + jolt
      const far = lerp(edge - 1, c.bottom, y) + jolt * 0.5
      const blobHx = Math.max(24, lerp(a.width * 0.34, c.width / 2, y) * (1 - 0.012 * rc))
      const blobHy = Math.max(Math.abs(far - near) / 2, 1)
      const blobCx = lerp(bodyCx, c.left + c.width / 2, t)
      const blobCy = (near + far) / 2
      const blobR = Math.min(lerp(props.cardRadius, props.cardRadius * 1.85, b), blobHx, blobHy)

      // 精确计算 SDF 融合半径 k 与是否仍处于粘连桥接态（glass-popup.tsx:604-606）
      const stickOut = Math.max(0, far - edge)
      const k = Math.max(tune.neckSoftness * b * smooth(0, 90, stickOut), 0.05)
      joined = k > 2 * Math.max(near - (bodyCy + bodyHy), 0)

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

      const collapsedTint = clamp(glassOptics.collapsedAlpha * 0.88, 0.14, 0.96)
      const expandedTint = clamp(glassOptics.expandedAlpha * 0.96, 0.5, 0.99)
      const specular = clamp(glassOptics.specular, 0, 2.2)
      const blurPx = Math.max(0, 3.5 + glassOptics.frost * 14)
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
            frost: expandedTint,
            blur: blurPx,
            bendCurve: 12,
            bendDepth: 0.7,
            borderAlpha: clamp(0.74 * specular, 0.1, 0.95),
            borderWidth: 0.95,
            color: [1, 1, 1],
            saturation: 1.5,
            borderShade: 1,
          },
        },
        bevel: DESIGN_HEIGHT * 0.42,
        shadow: 0.04,
        shadowSoftness: 24,
        shadowOffset: 10,
        strength: Math.max(0.28 * specular, 0.05),
        color: [1, 1, 1],
        surface,
        edgeClear: 0.2,
        border: [1, 1, 1],
        borderAlpha: clamp(0.78 * specular, 0.12, 0.96),
        borderWidth: 1.0,
        outline: { color: [15 / 255, 23 / 255, 42 / 255], alpha: 0.14, width: 1.0 },
        cursorLight: false,
        pointerLight: false,
        tune: {
          rim: 0.92 * specular,
          fresnel: 0.56 * specular,
          inner: 0.16,
          reflection: 0.52 * specular,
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
          frost: collapsedTint,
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
    goal = nextGoal
    if (openGoal) {
      if (!running) {
        open.x = 0
        open.v = 0
        bridge.x = 1
        bridge.v = 0
        recoil.x = recoil.v = 0
        pushed = snapped = joined = wasJoined = false
        contentOut = 0
        rec = []
        recT = 0
        rewind = null
        if (props.cardShellEl) {
          props.cardShellEl.style.clipPath = `inset(0px 0px 100% 0px round ${props.cardRadius}px)`
        }
        syncCardContentVisual(0, 0, 3.2)
      }
      page.stale = true
    } else if (!running) {
      open.x = 1
      open.v = 0
      bridge.x = 0
      bridge.v = 0
      contentOut = 1
    }
    running = true
    hasPainted = false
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
    triggerGoalFn = null
    clearCardContentVisual()
    setAnimating(false)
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
