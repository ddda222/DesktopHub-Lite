import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type RefObject
} from 'react'
import type { MailNotice } from '@/features/mail/mail'
import { resizeBar, type BarRegion } from '@/lib/desktop/desktop'
import type { HubApp } from '@/lib/desktop/types'
import {
  cancelDirectionalStagger,
  resolveDirectionalNavDir,
  runDirectionalStagger
} from '@/lib/directionalDeepList'
import {
  animateScrambleText,
  captureFlipSnapshot,
  gsap,
  playFlipSnapshot
} from '@/lib/gsapMotion'
import type { IslandShape } from '@/lib/islandShapes'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import type { MotionMode } from '@/lib/motions'
import type { GsapTransitionSpec, MotionPreset } from '@/lib/motionPresets'
import { createAppleSpring, retuneAppleSpring, stepAppleSpring, type AppleSpring } from '@/lib/appleSpring'
import { useHubStore } from '@/store'
import {
  clampDodgedRegionX,
  computeDodgedMovingEnvelope,
  computeDodgeReturnEnvelope,
  DODGE_RETURN_OVERSHOOT_PAD_PX,
  type LogicalRect
} from '../cursorDodge'
import {
  advanceMotionEnvelope,
  shouldBypassShellMotion,
  type MotionEnvelope
} from '../motionEnvelope'
import type { IslandInnerLitLayerHandle } from '../components/IslandInnerLitLayer'
import type { IslandVariant, LiquidSkinHandle } from '../motion/LiquidSkin'
import type { NotchAnchor } from '../notchPath'
import type { CapsuleStatusView } from './useCapsuleTelemetry'
import { ISLAND_SECTIONS } from './useIslandLayout'
import { shouldHideCapsuleTopText } from '../capsuleLayoutRules'
import type { IslandPageKey } from './useIslandInteraction'

export interface DismissDragSession {
  pointerId: number
  handle: HTMLButtonElement
  startX: number
  startY: number
  baseOffsetY: number
  moved: boolean
  samples: { y: number; ts: number }[]
  lastOffsetY: number
}

const ISLAND_SECTION_VALUES = ISLAND_SECTIONS.map((item) => item.value)
const WAAPI_EASE_OUT_CUBIC = 'cubic-bezier(0.22, 1, 0.36, 1)'
const WAAPI_EASE_OUT_QUAD = 'cubic-bezier(0.33, 1, 0.68, 1)'

function markGsapUncache(el: HTMLElement): void {
  const gs = (el as HTMLElement & { _gsap?: { uncache?: number } })._gsap
  if (gs) gs.uncache = 1
}

function cancelWebAnimation(anim: Animation | null): void {
  if (!anim) return
  try {
    anim.onfinish = null
    anim.oncancel = null
    anim.cancel()
  } catch {
    // 忽略已卸载节点异常
  }
}

/** 展开稳态清除合成层与滤镜内联属性（纯 DOM 零回流，禁止调用 gsap.set(clearProps) 触发同步 getComputedStyle）。 */
export function clearRestingLayerProps(el: HTMLElement | null | undefined, opacity?: number): void {
  if (!el) return
  const st = el.style
  if (st.transform) st.transform = ''
  if (st.translate) st.translate = ''
  if (st.rotate) st.rotate = ''
  if (st.scale) st.scale = ''
  if (st.filter) st.filter = ''
  if (st.willChange) st.willChange = ''
  markGsapUncache(el)
  if (opacity !== undefined) {
    const nextOp = String(opacity)
    if (st.opacity !== nextOp) st.opacity = nextOp
  }
}

export interface UseIslandGeometryOptions {
  /** 灵动岛外层视口元素。 */
  viewportRef: RefObject<HTMLElement | null>
  /** 灵动岛命中区根元素。 */
  elementRef: RefObject<HTMLElement | null>
  /** 主外壳面板元素。 */
  panelRef: RefObject<HTMLElement | null>
  /** 刘海 SVG 外壳命令式句柄（用于在物理弹簧每帧直接同步 SVG 路径，避免触发 React 重渲染）。 */
  liquidSkinRef?: RefObject<LiquidSkinHandle | null>
  /** 流光内照 WebGL2 层命令式句柄（用于在物理弹簧每帧同步画布尺寸与刘海 SDF 参数）。 */
  innerLitRef?: RefObject<IslandInnerLitLayerHandle | null>
  /** 顶壳容器元素（split 母舰顶栏）。 */
  topShellElRef: RefObject<HTMLElement | null>
  /** 底卡容器元素（split 悬浮卡片）。 */
  cardShellElRef: RefObject<HTMLElement | null>
  /** 胶囊主文案元素。 */
  capsuleTextElRef: RefObject<HTMLElement | null>
  /** 胶囊状态文字元素（用于乱码动效）。 */
  capsuleStatusLabelElRef: RefObject<HTMLElement | null>
  /** 一键验证码文字元素（用于乱码动效）。 */
  quickCodeTextElRef: RefObject<HTMLElement | null>
  /** 展开态顶栏包裹元素。 */
  chromeRef: RefObject<HTMLElement | null>
  /** 展开态正文包裹元素。 */
  contentRef: RefObject<HTMLElement | null>
  /** 常规功能页容器元素。 */
  ordinaryPaneElRef: RefObject<HTMLElement | null>
  /** 顶栏模式导航容器元素。 */
  modeNavRef: RefObject<HTMLElement | null>
  /** 应用网格容器元素。 */
  appGridElRef: RefObject<HTMLElement | null>
  /** 当前外壳主题变体。 */
  variant: IslandVariant
  /** 当前外壳形态。 */
  islandShape: IslandShape
  /** 当前导航形态（dock / dual / rail）。 */
  islandNavLayout: IslandNavLayout
  /** 是否为悬浮形态。 */
  isFloating: boolean
  /** 是否为贴顶一体刘海形态。 */
  isNotch: boolean
  /** 是否为贴顶形态（notch）。 */
  isDockedTop: boolean
  /** 当前停靠锚点。 */
  notchAnchor: NotchAnchor
  /** 当前是否处于展开态。 */
  expanded: boolean
  /** 当前是否处于细线态。 */
  tucked: boolean
  /** 当前是否处于拖拽靠近张口投放舱态（收起态专用）。 */
  dropZoneMorphActive?: boolean
  /** 当前是否处于全屏抑制态。 */
  suppressed: boolean
  /** 当前是否处于减弱动效模式。 */
  motionReduced: boolean
  /** 系统减弱动效开关。 */
  reducedMotion: boolean
  /** 动效档位。 */
  motionMode: MotionMode
  /** 合并后的动效预设。 */
  motionPreset: MotionPreset
  /** 展开时长（ms）。 */
  expandMs: number
  /** 收起时长（ms）。 */
  collapseMs: number
  /** 外壳过渡规格。 */
  shellTransition: GsapTransitionSpec
  /** 胶囊滑块过渡规格。 */
  pillTransition: GsapTransitionSpec
  /** 页面切换过渡规格。 */
  paneTransition: GsapTransitionSpec
  /** 正文显隐过渡规格。 */
  contentRevealTransition: GsapTransitionSpec
  /** 正文隐藏初始姿态。 */
  contentHiddenPose: { opacity: number; y: number; scaleX: number; scaleY: number; filter?: string }
  /** 常规页切换入场姿态。 */
  paneInitial: false | { opacity: number; x: number; y: number; scaleX?: number; scaleY?: number; filter?: string }
  /** 胶囊文案过渡规格。 */
  capsuleTextTransition: GsapTransitionSpec
  /** 几何过渡进行中标记。 */
  geometryMoving: boolean
  setGeometryMoving: (value: boolean) => void
  /** 展开→收起过渡中标记。 */
  closingFromExpanded: boolean
  setClosingFromExpanded: (value: boolean) => void
  /** 切页动画进行中标记。 */
  pageSwitching: boolean
  /** 获取切页持续时长（ms）。 */
  pageSwitchDuration: () => number
  /** 顶壳宽度。 */
  topShellWidth: number
  /** 顶壳高度。 */
  topShellHeight: number
  /** 外壳可见高度。 */
  visibleHeight: number
  /** 外壳圆角半径。 */
  cornerRadius: number
  /** 贴顶耳翼几何尺寸。 */
  topEarMetrics: { earLeft: number; earRight: number; earHeight: number; bottomCorner: number }
  /** 展开态最大外宽。 */
  expandedOuterWidth: number
  /** 当前外壳包围盒目标尺寸。 */
  bounds: { width: number; height: number }
  /** 桌面端稳态定帧窗口尺寸计算函数。 */
  computeDesktopStageSize: (
    target: { width: number; height: number },
    currentHeight?: number,
    currentWidth?: number,
    preferExpandedFloor?: boolean
  ) => { width: number; height: number }
  /** 桌面舞台尺寸。 */
  viewportSize: { width: number; height: number }
  setViewportSize: (next: { width: number; height: number }) => void
  /** 测量的正文高度。 */
  contentHeight: number
  setContentHeight: (h: number) => void
  /** 测量的顶栏高度。 */
  setChromeHeight: (h: number) => void
  /** 当前功能页。 */
  page: IslandPageKey
  /** 是否采用统一固定展开高度（为 true 时切页跳过冗余 scrollHeight 轮询与 resizeBar IPC）。 */
  useUniformExpandedFrame: boolean
  /** 阻塞直答/审批项。 */
  blockingApproval: unknown
  /** 正在查看 Orca 动态视图。 */
  viewingOrcaActivity: boolean
  /** Orca 动态开关。 */
  setOrcaActivityOpen: (value: boolean) => void
  /** 正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: boolean
  /** 是否进入顶栏紧凑图标模式。 */
  compactModeNavLabels: boolean
  /** 胶囊是否为提醒态。 */
  isNoticeStatus: boolean
  /** 活跃通知脉冲横幅。 */
  activePulseBanner: unknown
  /** 是否显示收起态一键验证码浮钮。 */
  showQuickCode: boolean
  /** 最新邮件验证码对象。 */
  quickMailCode: MailNotice | null
  /** 胶囊状态对象。 */
  capsuleStatus: CapsuleStatusView
  /** 过滤后的应用列表。 */
  filteredApps: HubApp[]
  /** 应用搜索框当前是否处于输入检索状态（搜索连打期间跳过 Flip 避免击键回流）。 */
  appSearchActive?: boolean
  /** 当前鼠标是否悬停。 */
  hovering: boolean
  /** 避让舞台最小宽度。 */
  dodgeStageMinWidth: number
  /** 避让有效偏移量。 */
  effectiveDodgeOffsetPx: number
  /** 避让视觉过渡标记。 */
  dodgeVisualActive: boolean
  /** 避让滑出过渡标记。 */
  dodgeSlidingOut: boolean
  /** 收起态胶囊未偏移基准矩形。 */
  capsuleBaseRect: LogicalRect
  /** 读取最近一次非零避让偏移量。 */
  getLastDodgeOffsetPx: () => number
  /** 实时读取避让滑行动画状态（绕过 React 渲染滞后）。 */
  isDodgeSlidingOut?: () => boolean
  /** 实时读取避让包络起止参考偏移量（覆盖当前弹簧位置与目标位置）。 */
  getDodgeEnvelopeOffsetPx?: () => number
  /** 实时读取避让双向包络极值（兼容中途从一侧直接反转到另一侧）。 */
  getDodgeEnvelopeBounds?: () => { minOffsetPx: number; maxOffsetPx: number }
  /** 读取并清理悬停展开准备标记。 */
  isHoverExpanding: () => boolean
  setHoverExpanding: (value: boolean) => void
  /** 读取并更新直跳展开标记。 */
  isDirectJumpActive: () => boolean
  setDirectJumpActive: (value: boolean) => void
  /** 触发收起（两阶段扩容中断撤回时调用）。 */
  expand: (value: boolean, focus?: boolean) => void
  /** 动效结束后复位拉条状态。 */
  resetDismissStateAfterMotion: () => void
  /** 立即清理拉条视觉状态。 */
  clearDismissVisual: () => void
  /** 查询右键菜单是否打开。 */
  isContextMenuOpen?: () => boolean
}

/**
 * 灵动岛桌面 Win32 HRGN 区域计算、防死锁队列上报（queueGeometry / sendGeometry）、
 * 两阶段无黑影扩容、外壳稳态层清理（applyShellImmediate / settleGeometry / reserveGeometry）
 * 与 GSAP 外壳/正文/滑块动画编排（纯 Tauri 桌面端单浅色主题路径）。
 */
export function useIslandGeometry(options: UseIslandGeometryOptions) {
  const optRef = useRef(options)
  optRef.current = options

  const islandReducedMotion = useHubStore(s => s.ui.islandReducedMotion)
  const avoidFullscreen = useHubStore(s => s.ui.islandAppearance.avoidFullscreen)
  const islandAnchor = useHubStore(s => s.ui.islandAnchor)
  const wechatAttention = useHubStore(s => s.ui.wechatAttention)
  const showAppNames = useHubStore(s => s.ui.islandAppearance.showAppNames)
  const ocrStatus = useHubStore(s => s.ocr.status)
  const ocrText = useHubStore(s => s.ocr.text)

  const rtRef = useRef({
    dismissProxy: { y: 0, scaleY: 1 },
    dismissSession: undefined as DismissDragSession | undefined,
    expandStaging: false,
    expandStageGen: 0,
    expandStageFrameA: 0,
    expandStageFrameB: 0,
    geometryShrinking: false,
    activeMotionEnvelope: null as MotionEnvelope | null,
    coalesceEnvelope: null as { width: number; height: number; region: BarRegion } | null,
    pendingDismissReset: false,
    pendingOrcaActivityClose: false,
    shellTween: null as gsap.core.Tween | gsap.core.Timeline | null,
    shellSpringW: createAppleSpring(options.topShellWidth, 0.34, 0.04) as AppleSpring,
    shellSpringH: createAppleSpring(options.visibleHeight, 0.4, 0.14) as AppleSpring,
    shellSpringR: createAppleSpring(options.isNotch ? 0 : options.cornerRadius, 0.36, 0.05) as AppleSpring,
    shellSpringRaf: 0,
    shellSpringLastTs: 0,
    shellSpringActive: false,
    pendingShellPlayRaf: 0,
    capsuleAnim: null as Animation | null,
    chromeAnim: null as Animation | null,
    railAnim: null as Animation | null,
    contentAnim: null as Animation | null,
    lastShellExpanded: options.expanded,
    geometryTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    observer: undefined as ResizeObserver | undefined,
    contentObserver: undefined as ResizeObserver | undefined,
    frame: 0,
    measureFrame: 0,
    sending: false,
    sendingPromise: null as Promise<void> | null,
    disposed: false,
    queued: undefined as { width: number; height: number; regions: BarRegion[] } | undefined,
    sent: '',
    skipNextShellTween: false,
    pageMorphActive: false,
    pageMorphMeasureReady: false,
    pageMorphLastNatural: 0,
    pageMorphStableFrames: 0,
    pageMorphTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    pageMorphRafA: 0,
    pageMorphRafB: 0,
    pageMorphRafC: 0,
    pageMorphRemeasure: 0,
    prevBoundsTuple: [
      options.bounds.width,
      options.bounds.height,
      options.expanded,
      islandReducedMotion,
      options.reducedMotion
    ] as [number, number, boolean, boolean, boolean],
    prevAvoidAnchor: [avoidFullscreen, options.notchAnchor] as [boolean, NotchAnchor],
    prevShape: options.islandShape,
    prevNavLayout: options.islandNavLayout,
    prevAnchor: islandAnchor,
    prevPage: options.page,
    prevExpandedForStagger: options.expanded,
    prevExpandedForContent: options.expanded,
    prevChromeEl: null as HTMLElement | null,
    prevDropZoneActive: Boolean(options.dropZoneMorphActive),
    pendingAppsFlipSnap: null as ReturnType<typeof captureFlipSnapshot> | null
  })

  const cancelPendingShellPlay = useCallback((): void => {
    const rt = rtRef.current
    if (rt.pendingShellPlayRaf) {
      cancelAnimationFrame(rt.pendingShellPlayRaf)
      rt.pendingShellPlayRaf = 0
    }
  }, [])

  const killShellTween = useCallback((): void => {
    const rt = rtRef.current
    cancelPendingShellPlay()
    if (rt.shellSpringRaf) {
      cancelAnimationFrame(rt.shellSpringRaf)
      rt.shellSpringRaf = 0
    }
    rt.shellSpringActive = false
    rt.shellSpringLastTs = 0
    rt.shellTween?.kill()
    rt.shellTween = null
  }, [cancelPendingShellPlay])

  const scheduleShellTweenPlay = useCallback(
    (tween: gsap.core.Tween | gsap.core.Timeline): void => {
      const rt = rtRef.current
      cancelPendingShellPlay()
      if (typeof requestAnimationFrame !== 'function') {
        tween.play(0)
        return
      }
      rt.pendingShellPlayRaf = requestAnimationFrame(() => {
        rt.pendingShellPlayRaf = 0
        if (!rt.disposed && rt.shellTween === tween) {
          tween.play(0)
        }
      })
    },
    [cancelPendingShellPlay]
  )

  const getRailEl = useCallback((): HTMLElement | null => {
    return optRef.current.panelRef.current?.querySelector<HTMLElement>('.mode-nav.is-rail') ?? null
  }, [])

  const clearContentTileProps = useCallback((root?: HTMLElement | null): void => {
    const host = root ?? optRef.current.contentRef.current
    if (!host) return
    const tiles = host.querySelectorAll<HTMLElement>('.app-tile, .categories button')
    // 零回流清理：仅对实际带有内联变换/透明或 GSAP 缓存的节点做纯写清理，杜绝逐项 getComputedStyle
    for (let i = 0; i < tiles.length; i += 1) {
      const tile = tiles[i]
      const st = tile.style
      const gs = (tile as HTMLElement & { _gsap?: { uncache?: number } })._gsap
      if (!st.transform && !st.opacity && !st.translate && !st.rotate && !st.scale && !gs) continue
      if (gs) {
        gsap.killTweensOf(tile)
        gs.uncache = 1
      }
      if (st.transform) st.transform = ''
      if (st.opacity) st.opacity = ''
      if (st.translate) st.translate = ''
      if (st.rotate) st.rotate = ''
      if (st.scale) st.scale = ''
    }
  }, [])

  const clearExpandedContentInline = useCallback((): void => {
    const inner = optRef.current.cardShellElRef.current?.querySelector<HTMLElement>('.expanded-content')
    if (!inner) return
    if (inner.style.opacity) inner.style.opacity = ''
    if (inner.style.transform) inner.style.transform = ''
    if (inner.style.filter) inner.style.filter = ''
  }, [])

  const syncRestingVisibilityForCurrentState = useCallback((): void => {
    const o = optRef.current
    clearExpandedContentInline()
    clearContentTileProps(o.contentRef.current)
    const railEl = getRailEl()
    if (o.capsuleTextElRef.current) {
      const capEl = o.capsuleTextElRef.current
      const hide = shouldHideCapsuleTopText(o.expanded)
      if (hide) {
        capEl.style.opacity = '0'
        capEl.style.transform = 'translate3d(0px, -3px, 0px) scale(0.96)'
        if (capEl.style.filter) capEl.style.filter = ''
        markGsapUncache(capEl)
      } else {
        clearRestingLayerProps(capEl, 1)
      }
    }
    if (o.chromeRef.current) {
      const ch = o.chromeRef.current
      if (o.expanded) {
        if (ch.style.visibility) ch.style.visibility = ''
        clearRestingLayerProps(ch, 1)
      } else {
        clearRestingLayerProps(ch, 0)
        ch.style.visibility = 'hidden'
      }
    }
    if (o.contentRef.current) {
      const co = o.contentRef.current
      if (o.expanded) {
        clearRestingLayerProps(co, 1)
      } else {
        clearRestingLayerProps(co, o.contentHiddenPose.opacity)
        co.style.transform = o.contentHiddenPose.y
          ? `translate3d(0px, ${o.contentHiddenPose.y}px, 0px)`
          : ''
      }
    }
    if (railEl) {
      if (o.expanded) {
        if (railEl.style.opacity) railEl.style.opacity = ''
        if (railEl.style.filter) railEl.style.filter = ''
      } else {
        railEl.style.opacity = '0'
        if (railEl.style.filter) railEl.style.filter = ''
      }
    }
  }, [clearContentTileProps, clearExpandedContentInline, getRailEl])

  const dismissSurfaceEl = useCallback((): HTMLElement | null => {
    return optRef.current.panelRef.current
  }, [])

  const syncDismissTransform = useCallback((): void => {
    const surface = dismissSurfaceEl()
    if (!surface) return
    const { y, scaleY } = rtRef.current.dismissProxy
    if (Math.abs(y) <= 0.05 && Math.abs(scaleY - 1) <= 0.001) {
      if (surface.style.transform) surface.style.transform = ''
      if (surface.style.translate) surface.style.translate = ''
      if (surface.style.scale) surface.style.scale = ''
      markGsapUncache(surface)
      return
    }
    surface.style.transform = `translate3d(0px, ${y.toFixed(2)}px, 0px) scaleY(${scaleY.toFixed(4)})`
    markGsapUncache(surface)
  }, [dismissSurfaceEl])

  const cancelExpandStaging = useCallback((): void => {
    const rt = rtRef.current
    rt.expandStageGen++
    rt.expandStaging = false
    if (rt.expandStageFrameA) {
      cancelAnimationFrame(rt.expandStageFrameA)
      rt.expandStageFrameA = 0
    }
    if (rt.expandStageFrameB) {
      cancelAnimationFrame(rt.expandStageFrameB)
      rt.expandStageFrameB = 0
    }
  }, [])

  const applyShellImmediate = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    const rootPanel = o.panelRef.current
    const topEl = o.topShellElRef.current
    const cardEl = o.cardShellElRef.current
    if (topEl) {
      if (topEl.style.width) topEl.style.width = ''
      if (topEl.style.height) topEl.style.height = ''
      if (topEl.style.borderRadius) topEl.style.borderRadius = ''
      clearRestingLayerProps(topEl)
    }
    if (cardEl) {
      if (cardEl.style.width) cardEl.style.width = ''
      if (cardEl.style.height) cardEl.style.height = ''
      if (cardEl.style.opacity) cardEl.style.opacity = ''
      clearRestingLayerProps(cardEl)
    }
    if (rootPanel) {
      if (
        !rt.dismissSession &&
        Math.abs(rt.dismissProxy.y) <= 0.05 &&
        Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001
      ) {
        clearRestingLayerProps(rootPanel)
      }
      const nextW = `${o.topShellWidth}px`
      const nextH = `${o.visibleHeight}px`
      const nextR = o.isNotch ? '0px' : `${o.cornerRadius}px`
      if (rootPanel.style.width !== nextW) rootPanel.style.width = nextW
      if (rootPanel.style.height !== nextH) rootPanel.style.height = nextH
      if (rootPanel.style.borderRadius !== nextR) rootPanel.style.borderRadius = nextR
      rt.shellSpringW.x = o.topShellWidth
      rt.shellSpringW.target = o.topShellWidth
      rt.shellSpringW.v = 0
      rt.shellSpringH.x = o.visibleHeight
      rt.shellSpringH.target = o.visibleHeight
      rt.shellSpringH.v = 0
      const r = o.isNotch ? 0 : o.cornerRadius
      rt.shellSpringR.x = r
      rt.shellSpringR.target = r
      rt.shellSpringR.v = 0
      if (o.isNotch) {
        o.liquidSkinRef?.current?.syncGeometry(o.topShellWidth, o.visibleHeight)
      }
      o.innerLitRef?.current?.syncGeometry(o.topShellWidth, o.visibleHeight)
    }
  }, [])

  // 直接从外壳物理弹簧状态读取实时几何包络，彻底消除 useLayoutEffect 中读取 offsetWidth/offsetHeight 引发的 295ms 强制同步回流
  const measureLiveShellEnvelope = useCallback((): { width: number; height: number } => {
    const o = optRef.current
    const rt = rtRef.current
    const w = Number.isFinite(rt.shellSpringW.x) && rt.shellSpringW.x > 0 ? rt.shellSpringW.x : o.topShellWidth
    const h = Number.isFinite(rt.shellSpringH.x) && rt.shellSpringH.x > 0 ? rt.shellSpringH.x : o.visibleHeight
    return {
      width: Math.ceil(w),
      height: Math.ceil(h)
    }
  }, [])

  const sendGeometry = useCallback((): Promise<void> => {
    const rt = rtRef.current
    if (rt.disposed) return Promise.resolve()
    if (rt.sending && rt.sendingPromise) return rt.sendingPromise
    if (!rt.queued) return Promise.resolve()
    const run = async (): Promise<void> => {
      try {
        while (rt.queued && !rt.disposed) {
          const next = rt.queued
          rt.queued = undefined
          const key = JSON.stringify(next)
          if (rt.sent === key) continue
          try {
            await resizeBar(next.width, next.height, next.regions)
            rt.sent = key
          } catch {
            rt.sent = ''
          }
        }
      } finally {
        rt.sending = false
        rt.sendingPromise = null
      }
    }
    rt.sending = true
    const task = run()
    if (rt.sending) rt.sendingPromise = task
    return task
  }, [])

  const pushSafeRegion = (
    regions: BarRegion[],
    rectW: number,
    rectH: number,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number
  ): void => {
    const cx = Math.max(0, Math.min(rectW - 1, Math.round(x)))
    const cy = Math.max(0, Math.min(rectH - 1, Math.round(y)))
    const cw = Math.min(Math.ceil(width), rectW - cx)
    const ch = Math.min(Math.ceil(height), rectH - cy)
    if (cw <= 0 || ch <= 0) return
    const cr = Math.max(0, Math.min(radius, cw / 2, ch / 2))
    regions.push({ x: cx, y: cy, width: cw, height: ch, radius: cr })
  }

  const appendNotchRegions = useCallback(
    (regions: BarRegion[], box: DOMRect, rect: DOMRect, rectW: number, rectH: number): void => {
      const o = optRef.current
      const x = Math.max(0, Math.round(box.left - rect.left))
      const y = Math.max(0, Math.round(box.top - rect.top))
      const w = Math.min(Math.ceil(box.width), rectW - x)
      const h = Math.min(Math.ceil(box.height), rectH - y)
      if (w <= 0 || h <= 0) return
      const metrics = o.topEarMetrics
      const earBandH = Math.min(h, Math.max(12, Math.ceil(metrics.earHeight) + 4))
      pushSafeRegion(regions, rectW, rectH, x, y, w, earBandH, 0)
      const earL = Math.floor(metrics.earLeft)
      const earR = Math.floor(metrics.earRight)
      const bodyW = Math.max(2, w - earL - earR)
      const bodyR = Math.round(metrics.bottomCorner)
      pushSafeRegion(regions, rectW, rectH, x + earL, y, bodyW, h, bodyR)
      if (bodyR > 0 && o.notchAnchor === 'left') {
        pushSafeRegion(regions, rectW, rectH, x, y, Math.min(bodyW, bodyR + 2), h, 0)
      } else if (bodyR > 0 && o.notchAnchor === 'right') {
        const stripW = Math.min(bodyW, bodyR + 2)
        pushSafeRegion(regions, rectW, rectH, x + w - stripW, y, stripW, h, 0)
      }
    },
    []
  )

  const computeLockedPanelRegion = useCallback((viewportW: number, viewportH: number): BarRegion | null => {
    const o = optRef.current
    const rt = rtRef.current
    if (!o.panelRef.current) return null
    const liveW = Number.isFinite(rt.shellSpringW.x) && rt.shellSpringW.x > 0 ? rt.shellSpringW.x : o.topShellWidth
    const liveH = Number.isFinite(rt.shellSpringH.x) && rt.shellSpringH.x > 0 ? rt.shellSpringH.x : o.visibleHeight
    const w = Math.min(Math.ceil(liveW), Math.ceil(viewportW))
    const h = Math.min(Math.ceil(liveH), Math.ceil(viewportH))
    if (w <= 0 || h <= 0) return null
    const anchor = useHubStore.getState().ui.islandAnchor
    let x =
      anchor === 'left'
        ? 0
        : anchor === 'right'
          ? Math.max(0, Math.round(viewportW - w))
          : Math.max(0, Math.round((viewportW - w) / 2))
    if (!o.expanded && !o.tucked && !o.dropZoneMorphActive && o.effectiveDodgeOffsetPx !== 0) {
      x = clampDodgedRegionX(x, w, Math.ceil(viewportW), o.effectiveDodgeOffsetPx)
    }
    const y = Math.min(o.suppressed || o.isDockedTop ? 0 : 2, Math.max(0, Math.ceil(viewportH) - h))
    const liveR = Number.isFinite(rt.shellSpringR.x) ? rt.shellSpringR.x : o.cornerRadius
    const radius = o.isDockedTop ? 0 : Math.min(Math.max(0, liveR), w / 2, h / 2)
    return { x, y, width: Math.min(w, Math.ceil(viewportW) - x), height: Math.min(h, Math.ceil(viewportH) - y), radius }
  }, [])

  const computeMovingEnvelopeRegion = useCallback(
    (stageW: number, stageH: number, targetW: number, targetH: number): BarRegion => {
      const o = optRef.current
      const anchor = useHubStore.getState().ui.islandAnchor
      if (
        !o.expanded &&
        !o.tucked &&
        !o.dropZoneMorphActive &&
        (o.effectiveDodgeOffsetPx !== 0 || o.dodgeVisualActive || Boolean(o.isDodgeSlidingOut?.()))
      ) {
        const safeAnchor = anchor === 'left' || anchor === 'right' ? anchor : 'center'
        return computeDodgedMovingEnvelope({
          stageWidth: stageW,
          stageHeight: stageH,
          anchor: safeAnchor,
          envWidth: targetW,
          envHeight: targetH,
          effectiveOffsetPx: o.effectiveDodgeOffsetPx,
          sliding: Boolean(o.isDodgeSlidingOut ? o.isDodgeSlidingOut() : o.dodgeSlidingOut),
          visualActive: o.dodgeVisualActive,
          envelopeBounds: o.getDodgeEnvelopeBounds?.(),
          overshootPadPx: DODGE_RETURN_OVERSHOOT_PAD_PX
        })
      }
      const w = Math.min(Math.ceil(stageW), Math.max(1, Math.ceil(targetW)))
      const h = Math.min(Math.ceil(stageH), Math.max(1, Math.ceil(targetH)))
      const x =
        anchor === 'left'
          ? 0
          : anchor === 'right'
            ? Math.max(0, Math.ceil(stageW) - w)
            : Math.max(0, Math.round((stageW - w) / 2))
      return { x, y: 0, width: Math.min(w, Math.ceil(stageW) - x), height: h, radius: 0 }
    },
    []
  )

  const sendDesktopExpandRegionNow = useCallback(
    (stageW: number, stageH: number, targetW: number, targetH: number): void => {
      const rt = rtRef.current
      if (rt.disposed) return
      if (rt.frame) {
        cancelAnimationFrame(rt.frame)
        rt.frame = 0
      }
      const w = Math.ceil(stageW)
      const h = Math.ceil(stageH)
      rt.queued = {
        width: w,
        height: h,
        regions: [computeMovingEnvelopeRegion(w, h, targetW, targetH)]
      }
      void sendGeometry()
    },
    [computeMovingEnvelopeRegion, sendGeometry]
  )

  const queueGeometry = useCallback((): void => {
    const rt = rtRef.current
    const o = optRef.current
    if (rt.frame || rt.disposed || rt.expandStaging || rt.coalesceEnvelope) return
    if (o.geometryMoving && rt.geometryShrinking) return
    rt.frame = requestAnimationFrame(() => {
      rt.frame = 0
      const cur = optRef.current
      if (rt.expandStaging || rt.coalesceEnvelope) return
      if (cur.geometryMoving && rt.geometryShrinking) return

      const hasKnownViewport = cur.viewportSize.width > 0 && cur.viewportSize.height > 0
      // 优先复用已知舞台尺寸，杜绝每帧或每次动画态变更时触发 viewportRef.getBoundingClientRect() 强制回流
      let rectLeft = 0
      let rectTop = 0
      let rectW = 0
      let rectH = 0
      let domViewportRect: DOMRect | null = null
      const ensureDomViewportRect = (): DOMRect | null => {
        if (!domViewportRect) {
          domViewportRect = cur.viewportRef.current?.getBoundingClientRect() ?? null
        }
        return domViewportRect
      }
      if (hasKnownViewport && !cur.tucked) {
        rectW = Math.ceil(cur.viewportSize.width)
        rectH = Math.ceil(cur.viewportSize.height)
      } else {
        const rect = ensureDomViewportRect()
        if (!rect) return
        rectLeft = rect.left
        rectTop = rect.top
        rectW = Math.ceil(rect.width)
        rectH = Math.ceil(rect.height)
      }
      if (rectW <= 0 || rectH <= 0) return

      const anchor = useHubStore.getState().ui.islandAnchor
      const liveW = Number.isFinite(rt.shellSpringW.x) && rt.shellSpringW.x > 0 ? rt.shellSpringW.x : cur.topShellWidth
      const liveH = Number.isFinite(rt.shellSpringH.x) && rt.shellSpringH.x > 0 ? rt.shellSpringH.x : cur.visibleHeight
      const liveR = Number.isFinite(rt.shellSpringR.x) ? rt.shellSpringR.x : cur.cornerRadius
      const synthViewportRect = { left: rectLeft, top: rectTop } as DOMRect

      const regions: BarRegion[] = []
      if (cur.geometryMoving) {
        const env = rt.activeMotionEnvelope ?? cur.bounds
        regions.push(computeMovingEnvelopeRegion(rectW, rectH, env.width, env.height))
      } else if (cur.tucked) {
        const hit = cur.elementRef.current?.getBoundingClientRect()
        if (hit && hit.width > 0 && hit.height > 0) {
          const x = Math.max(0, Math.round(hit.left - rectLeft))
          const y = Math.max(0, Math.round(hit.top - rectTop))
          const width = Math.min(Math.ceil(hit.width), rectW - x)
          const height = Math.min(Math.ceil(hit.height), rectH - y)
          if (width > 0 && height > 0) regions.push({ x, y, width, height, radius: 0 })
        }
      } else if (!cur.expanded && cur.effectiveDodgeOffsetPx !== 0 && !cur.dropZoneMorphActive) {
        const base = cur.capsuleBaseRect
        const slidingNow = cur.isDodgeSlidingOut ? cur.isDodgeSlidingOut() : cur.dodgeSlidingOut
        if (slidingNow) {
          const bounds = cur.getDodgeEnvelopeBounds?.()
          if (bounds) {
            const leftEnv = computeDodgeReturnEnvelope(base, rectW, bounds.minOffsetPx, 0)
            const rightEnv = computeDodgeReturnEnvelope(base, rectW, bounds.maxOffsetPx, 0)
            const envX = Math.min(leftEnv.x, rightEnv.x)
            const envRight = Math.max(leftEnv.x + leftEnv.width, rightEnv.x + rightEnv.width)
            pushSafeRegion(regions, rectW, rectH, envX, base.y, envRight - envX, base.height, 0)
          } else {
            const envOffset = cur.getDodgeEnvelopeOffsetPx
              ? cur.getDodgeEnvelopeOffsetPx()
              : cur.effectiveDodgeOffsetPx
            const env = computeDodgeReturnEnvelope(base, rectW, envOffset, 0)
            pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
          }
        } else {
          const targetW = Math.min(rectW, Math.max(1, base.width))
          const targetH = Math.min(rectH, Math.max(1, base.height))
          const targetX = clampDodgedRegionX(base.x, targetW, rectW, cur.effectiveDodgeOffsetPx)
          const targetY = Math.max(0, Math.min(Math.max(0, rectH - targetH), base.y))
          if (cur.isNotch) {
            const syntheticBox = {
              left: rectLeft + targetX,
              top: rectTop + targetY,
              width: targetW,
              height: targetH,
              right: rectLeft + targetX + targetW,
              bottom: rectTop + targetY + targetH,
              x: rectLeft + targetX,
              y: rectTop + targetY,
              toJSON: () => ({})
            } as DOMRect
            appendNotchRegions(regions, syntheticBox, synthViewportRect, rectW, rectH)
          } else {
            const radius = Math.min(Math.max(0, liveR), targetW / 2, targetH / 2)
            pushSafeRegion(regions, rectW, rectH, targetX, targetY, targetW, targetH, radius)
          }
        }
      } else if (
        !cur.expanded &&
        (cur.dodgeVisualActive || Boolean(cur.isDodgeSlidingOut?.())) &&
        (cur.getDodgeEnvelopeOffsetPx?.() ?? cur.getLastDodgeOffsetPx()) !== 0 &&
        !cur.dropZoneMorphActive
      ) {
        const lastDodgeOffsetPx = cur.getDodgeEnvelopeOffsetPx?.() ?? cur.getLastDodgeOffsetPx()
        const env = computeDodgeReturnEnvelope(
          cur.capsuleBaseRect,
          rectW,
          lastDodgeOffsetPx,
          DODGE_RETURN_OVERSHOOT_PAD_PX
        )
        pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
      } else if (cur.isNotch) {
        const w = Math.min(Math.ceil(liveW), rectW)
        const h = Math.min(Math.ceil(liveH), rectH)
        const x =
          anchor === 'left'
            ? 0
            : anchor === 'right'
              ? Math.max(0, Math.round(rectW - w))
              : Math.max(0, Math.round((rectW - w) / 2))
        const y = Math.min(cur.suppressed || cur.isDockedTop ? 0 : 2, Math.max(0, rectH - h))
        if (w > 0 && h > 0) {
          const syntheticBox = {
            left: rectLeft + x,
            top: rectTop + y,
            width: w,
            height: h,
            right: rectLeft + x + w,
            bottom: rectTop + y + h,
            x: rectLeft + x,
            y: rectTop + y,
            toJSON: () => ({})
          } as DOMRect
          appendNotchRegions(regions, syntheticBox, synthViewportRect, rectW, rectH)
        }
      } else {
        const w = Math.min(Math.ceil(liveW), rectW)
        const h = Math.min(Math.ceil(liveH), rectH)
        const x =
          anchor === 'left'
            ? 0
            : anchor === 'right'
              ? Math.max(0, Math.round(rectW - w))
              : Math.max(0, Math.round((rectW - w) / 2))
        const y = Math.min(cur.suppressed || cur.isDockedTop ? 0 : 2, Math.max(0, rectH - h))
        if (w > 0 && h > 0) {
          regions.push({
            x,
            y,
            width: Math.min(w, rectW - x),
            height: Math.min(h, rectH - y),
            radius: Math.min(Math.max(0, liveR), w / 2, h / 2)
          })
        }
      }
      rt.queued = { width: rectW, height: rectH, regions }
      void sendGeometry()
    })
  }, [appendNotchRegions, computeMovingEnvelopeRegion, sendGeometry])

  const settleGeometry = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    clearTimeout(rt.geometryTimer)
    rt.geometryTimer = undefined
    const wasStaging = rt.expandStaging
    cancelExpandStaging()
    rt.geometryShrinking = false
    o.setClosingFromExpanded(false)
    rt.activeMotionEnvelope = null
    if ((wasStaging || !rt.shellTween) && o.panelRef.current) {
      killShellTween()
      applyShellImmediate()
    }
    const hasStaleDismissOffset =
      Math.abs(rt.dismissProxy.y) > 0.05 || Math.abs(rt.dismissProxy.scaleY - 1) > 0.001
    if ((rt.pendingDismissReset || (o.expanded && hasStaleDismissOffset)) && !rt.dismissSession) {
      rt.pendingDismissReset = false
      o.resetDismissStateAfterMotion()
    }
    if (o.expanded && !rt.dismissSession) {
      clearExpandedContentInline()
      if (
        !rt.shellTween &&
        o.panelRef.current &&
        Math.abs(rt.dismissProxy.y) <= 0.05 &&
        Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001
      ) {
        clearRestingLayerProps(o.panelRef.current)
      }
      if (!rt.contentAnim && o.contentRef.current) {
        clearRestingLayerProps(o.contentRef.current, 1)
        clearContentTileProps(o.contentRef.current)
      }
      if (!rt.chromeAnim && o.chromeRef.current) clearRestingLayerProps(o.chromeRef.current, 1)
      const railEl = getRailEl()
      if (railEl) {
        railEl.style.opacity = ''
        railEl.style.filter = ''
      }
    }
    if (rt.pendingOrcaActivityClose) {
      rt.pendingOrcaActivityClose = false
      if (!o.expanded) o.setOrcaActivityOpen(false)
    }
    if (rt.coalesceEnvelope) {
      o.setGeometryMoving(false)
      o.setDirectJumpActive(false)
      return
    }
    o.setViewportSize(
      o.expanded
        ? o.computeDesktopStageSize(o.bounds, o.viewportSize.height, o.viewportSize.width, true)
        : o.computeDesktopStageSize(o.bounds, 0, 0, false)
    )
    o.setGeometryMoving(false)
    o.setDirectJumpActive(false)
    queueGeometry()
  }, [
    applyShellImmediate,
    cancelExpandStaging,
    clearContentTileProps,
    clearExpandedContentInline,
    getRailEl,
    killShellTween,
    queueGeometry
  ])

  const onShellAnimationComplete = useCallback((): void => {
    if (optRef.current.geometryMoving && !rtRef.current.dismissSession) settleGeometry()
  }, [settleGeometry])

  const cancelPageMorph = useCallback((): void => {
    const rt = rtRef.current
    if (rt.pageMorphTimer !== undefined) {
      clearTimeout(rt.pageMorphTimer)
      rt.pageMorphTimer = undefined
    }
    if (rt.pageMorphRafA) {
      cancelAnimationFrame(rt.pageMorphRafA)
      rt.pageMorphRafA = 0
    }
    if (rt.pageMorphRafB) {
      cancelAnimationFrame(rt.pageMorphRafB)
      rt.pageMorphRafB = 0
    }
    if (rt.pageMorphRafC) {
      cancelAnimationFrame(rt.pageMorphRafC)
      rt.pageMorphRafC = 0
    }
    if (rt.pageMorphRemeasure) {
      cancelAnimationFrame(rt.pageMorphRemeasure)
      rt.pageMorphRemeasure = 0
    }
    rt.pageMorphActive = false
    rt.pageMorphMeasureReady = false
    rt.pageMorphLastNatural = 0
    rt.pageMorphStableFrames = 0
  }, [])

  const measureContent = useCallback((natural = false): void => {
    const o = optRef.current
    const rt = rtRef.current
    // 固定高度展开框（528×456）无需读取 scrollHeight / offsetHeight，避免切页帧内同步回流与整树重渲染
    if (o.useUniformExpandedFrame) return
    const el = o.contentRef.current
    if (rt.pageMorphActive && !rt.pageMorphMeasureReady && !natural) return
    let height: number | undefined
    if (rt.pageMorphActive && rt.pageMorphMeasureReady) {
      const naturalH = Math.ceil(el?.scrollHeight ?? 0)
      if (naturalH > 0) {
        if (naturalH >= o.contentHeight) {
          height = naturalH
          rt.pageMorphStableFrames = 0
        } else if (rt.pageMorphLastNatural > 0 && Math.abs(naturalH - rt.pageMorphLastNatural) <= 2) {
          if (++rt.pageMorphStableFrames >= 1) height = naturalH
        } else {
          rt.pageMorphStableFrames = 0
          if (!rt.pageMorphRemeasure) {
            rt.pageMorphRemeasure = requestAnimationFrame(() => {
              rt.pageMorphRemeasure = 0
              if (rt.pageMorphActive) measureContent(true)
            })
          }
        }
        rt.pageMorphLastNatural = naturalH
      }
    } else if (el) {
      // 展开动画期间容器高度尚在拉升，offsetHeight 会被当前容器裁切；优先取 scrollHeight 与 offsetHeight 较大值避免第三行图标被截断
      const measuredH = Math.max(el.offsetHeight, Math.ceil(el.scrollHeight))
      height = measuredH > 0 ? measuredH : undefined
    }
    if (height) o.setContentHeight(height)
    const hdr = o.chromeRef.current
    const header = hdr?.offsetHeight
    if (header) o.setChromeHeight(header)
  }, [])

  const beginPageMorph = useCallback((): void => {
    const rt = rtRef.current
    cancelPageMorph()
    rt.pageMorphActive = true
    rt.pageMorphMeasureReady = false
    rt.pageMorphLastNatural = 0
    rt.pageMorphStableFrames = 0
    rt.pageMorphRafA = requestAnimationFrame(() => {
      rt.pageMorphRafA = 0
      rt.pageMorphRafB = requestAnimationFrame(() => {
        rt.pageMorphRafB = 0
        if (!rt.pageMorphActive) return
        rt.pageMorphRafC = requestAnimationFrame(() => {
          rt.pageMorphRafC = 0
          if (!rt.pageMorphActive) return
          rt.pageMorphMeasureReady = true
          measureContent(true)
          queueGeometry()
          rt.pageMorphTimer = setTimeout(() => {
            rt.pageMorphTimer = undefined
            rt.pageMorphActive = false
            rt.pageMorphMeasureReady = false
            rt.pageMorphLastNatural = 0
            rt.pageMorphStableFrames = 0
            measureContent()
            queueGeometry()
          }, 420)
        })
      })
    })
  }, [cancelPageMorph, measureContent, queueGeometry])

  const runShellResize = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (rt.expandStaging) return
    if (!o.expanded) cancelPageMorph()

    const prevExpandedState = rt.lastShellExpanded
    rt.lastShellExpanded = o.expanded
    const expandToggled = o.expanded !== prevExpandedState

    if (rt.skipNextShellTween) {
      rt.skipNextShellTween = false
      killShellTween()
      applyShellImmediate()
      syncRestingVisibilityForCurrentState()
      return
    }
    const bypassMotion =
      (!expandToggled && !o.tucked && Boolean(o.isContextMenuOpen?.())) ||
      shouldBypassShellMotion({
        isDesktop: true,
        tucked: o.tucked,
        reducedMotion: o.motionReduced,
        wasExpanded: false,
        expanded: o.expanded,
        closingFromExpanded: o.closingFromExpanded
      })

    const el = o.panelRef.current
    if (!el) return
    const targetWNum = o.topShellWidth
    const targetHNum = o.visibleHeight
    const targetRNum = o.isNotch ? 0 : o.cornerRadius
    const targetW = `${targetWNum}px`
    const targetH = `${targetHNum}px`
    const targetRadius = `${targetRNum}px`
    const clearPanelTransform = () => {
      if (
        !rt.dismissSession &&
        Math.abs(rt.dismissProxy.y) <= 0.05 &&
        Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001
      ) {
        clearRestingLayerProps(el)
      }
    }
    if (bypassMotion || typeof requestAnimationFrame !== 'function') {
      killShellTween()
      o.setDirectJumpActive(false)
      clearPanelTransform()
      if (el.style.width !== targetW) el.style.width = targetW
      if (el.style.height !== targetH) el.style.height = targetH
      if (el.style.borderRadius !== targetRadius) el.style.borderRadius = targetRadius
      rt.shellSpringW.x = targetWNum
      rt.shellSpringW.target = targetWNum
      rt.shellSpringW.v = 0
      rt.shellSpringH.x = targetHNum
      rt.shellSpringH.target = targetHNum
      rt.shellSpringH.v = 0
      rt.shellSpringR.x = targetRNum
      rt.shellSpringR.target = targetRNum
      rt.shellSpringR.v = 0
      if (o.isNotch) {
        o.liquidSkinRef?.current?.syncGeometry(targetWNum, targetHNum)
      }
      o.innerLitRef?.current?.syncGeometry(targetWNum, targetHNum)
      syncRestingVisibilityForCurrentState()
      onShellAnimationComplete()
      queueGeometry()
      return
    }

    // 仅清理旧 GSAP 补间；若双轴物理弹簧已在飞行中则保留瞬时速度，实现 100% 丝滑打断衔接
    cancelPendingShellPlay()
    rt.shellTween?.kill()
    rt.shellTween = null

    if (!rt.shellSpringActive) {
      const parsedW = Number.parseFloat(el.style.width)
      const parsedH = Number.parseFloat(el.style.height)
      const parsedR = Number.parseFloat(el.style.borderRadius)
      // 仅在内联尺寸缺失时兜底 getBoundingClientRect，常态零同步回流
      const needRect = !(Number.isFinite(parsedW) && parsedW > 0 && Number.isFinite(parsedH) && parsedH > 0)
      const fromRect = needRect ? el.getBoundingClientRect() : null
      const startW = Number.isFinite(parsedW) && parsedW > 0 ? parsedW : fromRect && fromRect.width > 0 ? fromRect.width : targetWNum
      const startH = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : fromRect && fromRect.height > 0 ? fromRect.height : targetHNum
      const startR = o.isNotch ? 0 : Number.isFinite(parsedR) ? parsedR : targetRNum
      rt.shellSpringW.x = startW
      rt.shellSpringW.v = 0
      rt.shellSpringH.x = startH
      rt.shellSpringH.v = 0
      rt.shellSpringR.x = startR
      rt.shellSpringR.v = 0
      const startWStr = `${startW}px`
      const startHStr = `${startH}px`
      const startRStr = `${startR}px`
      if (el.style.width !== startWStr) el.style.width = startWStr
      if (el.style.height !== startHStr) el.style.height = startHStr
      if (el.style.borderRadius !== startRStr) el.style.borderRadius = startRStr
    }

    if (o.expanded && expandToggled) {
      // 展开：水平略快于垂直的液态双轴微弹弹簧（WWDC 2023 fluid spring）
      const directJump = o.isDirectJumpActive()
      retuneAppleSpring(rt.shellSpringW, directJump ? 0.3 : 0.34, 0.04)
      retuneAppleSpring(rt.shellSpringH, directJump ? 0.35 : 0.4, directJump ? 0.12 : 0.14)
      retuneAppleSpring(rt.shellSpringR, 0.36, 0.05)
    } else if (!o.expanded && expandToggled) {
      // 收起：近临界阻尼干净利落归位，垂直略快于水平
      retuneAppleSpring(rt.shellSpringH, 0.27, 0.02)
      retuneAppleSpring(rt.shellSpringW, 0.31, 0.03)
      retuneAppleSpring(rt.shellSpringR, 0.28, 0)
    } else {
      // 展开态内切页高度形变或胶囊脉冲变宽：灵巧微弹
      retuneAppleSpring(rt.shellSpringW, 0.28, 0.03)
      retuneAppleSpring(rt.shellSpringH, 0.32, 0.1)
      retuneAppleSpring(rt.shellSpringR, 0.28, 0.04)
    }

    rt.shellSpringW.target = targetWNum
    rt.shellSpringH.target = targetHNum
    rt.shellSpringR.target = targetRNum

    if (Math.abs(rt.dismissProxy.y) <= 0.05 && Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001) {
      if (el.style.transform) {
        el.style.transform = ''
        markGsapUncache(el)
      }
    }

    if (rt.shellSpringActive) return

    rt.shellSpringActive = true
    rt.shellSpringLastTs = 0

    const stepShellSpring = (ts: number): void => {
      if (rt.disposed || !rt.shellSpringActive) {
        rt.shellSpringRaf = 0
        return
      }
      const cur = optRef.current
      const panelEl = cur.panelRef.current
      if (!panelEl) {
        rt.shellSpringActive = false
        rt.shellSpringRaf = 0
        return
      }
      const dt = rt.shellSpringLastTs ? Math.min(0.05, Math.max(0.001, (ts - rt.shellSpringLastTs) / 1000)) : 1 / 60
      rt.shellSpringLastTs = ts

      const wMoving = stepAppleSpring(rt.shellSpringW, dt, { positionEpsilon: 0.12, velocityEpsilon: 0.35 })
      const hMoving = stepAppleSpring(rt.shellSpringH, dt, { positionEpsilon: 0.12, velocityEpsilon: 0.35 })
      const rMoving = cur.isNotch
        ? false
        : stepAppleSpring(rt.shellSpringR, dt, { positionEpsilon: 0.08, velocityEpsilon: 0.25 })

      const rawW = Math.max(2, rt.shellSpringW.x)
      const w = Math.max(2, Math.round(rawW / 2) * 2)
      const h = Math.max(1, rt.shellSpringH.x)
      panelEl.style.width = `${w}px`
      panelEl.style.height = `${h.toFixed(2)}px`
      if (cur.isNotch) {
        panelEl.style.borderRadius = '0px'
        cur.liquidSkinRef?.current?.syncGeometry(w, h)
      } else {
        panelEl.style.borderRadius = `${Math.max(0, rt.shellSpringR.x).toFixed(2)}px`
      }
      cur.innerLitRef?.current?.syncGeometry(w, h)

      if (wMoving || hMoving || rMoving) {
        rt.shellSpringRaf = requestAnimationFrame(stepShellSpring)
        return
      }

      rt.shellSpringActive = false
      rt.shellSpringRaf = 0
      rt.shellSpringLastTs = 0
      panelEl.style.width = `${rt.shellSpringW.target}px`
      panelEl.style.height = `${rt.shellSpringH.target}px`
      panelEl.style.borderRadius = cur.isNotch ? '0px' : `${rt.shellSpringR.target}px`
      if (cur.isNotch) {
        cur.liquidSkinRef?.current?.syncGeometry(rt.shellSpringW.target, rt.shellSpringH.target)
      }
      cur.innerLitRef?.current?.syncGeometry(rt.shellSpringW.target, rt.shellSpringH.target)
      cur.setDirectJumpActive(false)
      clearPanelTransform()
      onShellAnimationComplete()
    }

    rt.shellSpringRaf = requestAnimationFrame(stepShellSpring)
  }, [
    applyShellImmediate,
    cancelPageMorph,
    killShellTween,
    onShellAnimationComplete,
    scheduleShellTweenPlay,
    syncRestingVisibilityForCurrentState
  ])

  const stageDesktopExpandGeometry = useCallback(
    (width: number, height: number): void => {
      const rt = rtRef.current
      if (rt.disposed) return
      if (rt.frame) {
        cancelAnimationFrame(rt.frame)
        rt.frame = 0
      }
      const w = Math.ceil(width)
      const h = Math.ceil(height)
      const locked = computeLockedPanelRegion(w, h)
      if (!locked) {
        const cur = optRef.current
        const env = rt.activeMotionEnvelope ?? cur.bounds
        const fallbackRegion = cur.expanded
          ? { x: 0, y: 0, width: w, height: h, radius: 0 }
          : computeMovingEnvelopeRegion(w, h, env.width, env.height)
        rt.queued = { width: w, height: h, regions: [fallbackRegion] }
        void sendGeometry()
        return
      }
      const gen = ++rt.expandStageGen
      rt.expandStaging = true
      killShellTween()
      rt.queued = { width: w, height: h, regions: [locked] }
      void sendGeometry().then(() => {
        if (gen !== rt.expandStageGen || rt.disposed) return
        rt.expandStageFrameA = requestAnimationFrame(() => {
          rt.expandStageFrameA = 0
          if (gen !== rt.expandStageGen || rt.disposed) return
          const cur = optRef.current
          // 放开完整展开 HRGN 后再交由正常 leaveTimer 结算，禁止在 staging 细条阶段暴力闪撤回
          cur.setHoverExpanding(false)
          rt.expandStaging = false
          const env = rt.activeMotionEnvelope ?? cur.bounds
          const stageRegion = cur.expanded
            ? { x: 0, y: 0, width: w, height: h, radius: 0 }
            : computeMovingEnvelopeRegion(w, h, env.width, env.height)
          rt.queued = { width: w, height: h, regions: [stageRegion] }
          void sendGeometry()
          runShellResize()
        })
      })
    },
    [computeLockedPanelRegion, computeMovingEnvelopeRegion, killShellTween, runShellResize, sendGeometry]
  )

  const reserveGeometry = useCallback(
    (prevWidth?: number, prevHeight?: number, prevExpanded?: boolean): void => {
      const o = optRef.current
      const rt = rtRef.current
      if (rt.coalesceEnvelope && !o.expanded) return
      clearTimeout(rt.geometryTimer)
      cancelExpandStaging()
      const target = o.bounds
      const wasExpanded = prevExpanded === true
      if (o.expanded) {
        o.setClosingFromExpanded(false)
        rt.pendingOrcaActivityClose = false
        if (
          !rt.dismissSession &&
          (rt.pendingDismissReset ||
            Math.abs(rt.dismissProxy.y) > 0.05 ||
            Math.abs(rt.dismissProxy.scaleY - 1) > 0.001)
        ) {
          rt.pendingDismissReset = false
          o.resetDismissStateAfterMotion()
        }
      } else if (wasExpanded) {
        o.setClosingFromExpanded(true)
      }
      const bypass = shouldBypassShellMotion({
        isDesktop: true,
        tucked: o.tucked,
        reducedMotion: useHubStore.getState().ui.islandReducedMotion || o.reducedMotion,
        wasExpanded,
        expanded: o.expanded,
        closingFromExpanded: o.closingFromExpanded || (!o.expanded && wasExpanded)
      })
      if (bypass) {
        o.setGeometryMoving(false)
        rt.geometryShrinking = false
        o.setClosingFromExpanded(false)
        rt.activeMotionEnvelope = null
        o.setViewportSize(
          o.expanded
            ? o.computeDesktopStageSize(target, o.viewportSize.height, o.viewportSize.width, true)
            : o.computeDesktopStageSize(target, 0, 0, false)
        )
        queueGeometry()
        return
      }
      const headroom = o.expanded && !o.pageSwitching && !rt.pageMorphActive ? o.motionPreset.bounceHeadroom : 0
      const live = measureLiveShellEnvelope()
      const envelopeStep = advanceMotionEnvelope({
        current: rt.activeMotionEnvelope,
        prevWidth,
        prevHeight,
        targetWidth: target.width + headroom,
        targetHeight: target.height + headroom,
        domWidth: live.width,
        domHeight: live.height
      })
      rt.activeMotionEnvelope = envelopeStep.envelope
      const stage = o.computeDesktopStageSize(
        rt.activeMotionEnvelope,
        o.viewportSize.height,
        o.viewportSize.width
      )
      const stageGrowing = stage.width > o.viewportSize.width || stage.height > o.viewportSize.height
      const isShrinking = !stageGrowing && !envelopeStep.needsExpandRegion
      o.setGeometryMoving(true)
      rt.geometryShrinking = isShrinking
      o.setViewportSize(stage)
      if (stageGrowing) {
        stageDesktopExpandGeometry(stage.width, stage.height)
      } else if (envelopeStep.needsExpandRegion) {
        sendDesktopExpandRegionNow(stage.width, stage.height, rt.activeMotionEnvelope.width, rt.activeMotionEnvelope.height)
      }
      // --expanded-body-height 已由祖先 .island-hit-area 稳定提供，严禁在展开帧内重复写入 panelRef 继承变量导致千节点样式全量重算
      const durationMs = Math.max(
        o.expanded ? o.expandMs : o.collapseMs,
        o.pageSwitching ? o.pageSwitchDuration() : 0,
        rt.pageMorphActive ? 420 : 0
      )
      rt.geometryTimer = setTimeout(settleGeometry, durationMs + 180)
    },
    [
      cancelExpandStaging,
      measureLiveShellEnvelope,
      queueGeometry,
      sendDesktopExpandRegionNow,
      settleGeometry,
      stageDesktopExpandGeometry
    ]
  )

  // Drop-zone morph / geometryMoving -> queueGeometry（退出投放舱时延迟淡入遥测文本，防回弹途中 GPU 被硬裁撞电池）
  useEffect(() => {
    const wasDrop = rtRef.current.prevDropZoneActive
    const nowDrop = Boolean(options.dropZoneMorphActive)
    rtRef.current.prevDropZoneActive = nowDrop
    if (wasDrop && !nowDrop && !optRef.current.motionReduced) {
      const capText = optRef.current.capsuleTextElRef.current
      if (capText) {
        cancelWebAnimation(rtRef.current.capsuleAnim)
        rtRef.current.capsuleAnim = null
        if (typeof capText.animate === 'function') {
          const anim = capText.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: 160,
            delay: 150,
            easing: WAAPI_EASE_OUT_QUAD,
            fill: 'backwards'
          })
          rtRef.current.capsuleAnim = anim
          anim.onfinish = () => {
            if (rtRef.current.capsuleAnim === anim) rtRef.current.capsuleAnim = null
            capText.style.opacity = ''
          }
        } else {
          capText.style.opacity = ''
        }
      }
    }
    queueGeometry()
  }, [options.dropZoneMorphActive, options.geometryMoving, queueGeometry])

  // Scalar bounds / expanded / reducedMotion -> reserveGeometry
  useLayoutEffect(() => {
    const [prevW, prevH, prevExp, prevRedA, prevRedB] = rtRef.current.prevBoundsTuple
    const w = options.bounds.width
    const h = options.bounds.height
    const exp = options.expanded
    const redA = islandReducedMotion
    const redB = options.reducedMotion
    if (w === prevW && h === prevH && exp === prevExp && redA === prevRedA && redB === prevRedB) {
      return
    }
    rtRef.current.prevBoundsTuple = [w, h, exp, redA, redB]
    reserveGeometry(prevW, prevH, prevExp)
  }, [options.bounds.width, options.bounds.height, options.expanded, islandReducedMotion, options.reducedMotion, reserveGeometry])

  // Expanded outer width -> sync desktop stage width
  useEffect(() => {
    const o = optRef.current
    if (rtRef.current.coalesceEnvelope && !o.expanded) return
    // 收起态不得携带旧展开高度作为 currentHeight 下限，避免 C5->C6 切换时锁死展开高度
    o.setViewportSize(
      o.computeDesktopStageSize(
        o.bounds,
        o.expanded ? o.viewportSize.height : 0,
        0,
        o.expanded
      )
    )
    queueGeometry()
  }, [options.expandedOuterWidth, queueGeometry])

  // 视口尺寸提交到 DOM 后强制下发最新窗口几何，避免 reducedMotion 收起时 OS 高度滞留
  useEffect(() => {
    queueGeometry()
  }, [options.viewportSize.width, options.viewportSize.height, queueGeometry])

  // Avoid fullscreen / anchor / dodge stage min width
  useEffect(() => {
    const [prevAvoid, prevAnchor] = rtRef.current.prevAvoidAnchor
    rtRef.current.prevAvoidAnchor = [avoidFullscreen, options.notchAnchor]
    const resetWatermark = avoidFullscreen !== prevAvoid || options.notchAnchor !== prevAnchor
    const o = optRef.current
    if (!resetWatermark && options.dodgeStageMinWidth <= o.viewportSize.width) return
    const nextStage = o.computeDesktopStageSize(
      o.bounds,
      o.expanded ? o.viewportSize.height : 0,
      resetWatermark ? 0 : o.viewportSize.width,
      o.expanded
    )
    if (nextStage.width !== o.viewportSize.width || nextStage.height !== o.viewportSize.height) {
      const stageGrowing = nextStage.width > o.viewportSize.width
      o.setViewportSize(nextStage)
      if (stageGrowing || resetWatermark) {
        rtRef.current.geometryShrinking = false
      }
      queueMicrotask(queueGeometry)
    }
  }, [avoidFullscreen, options.notchAnchor, options.dodgeStageMinWidth, queueGeometry])

  // Island shape change -> immediate reset
  useEffect(() => {
    if (rtRef.current.prevShape === options.islandShape) return
    rtRef.current.prevShape = options.islandShape
    const o = optRef.current
    const rt = rtRef.current
    cancelExpandStaging()
    clearTimeout(rt.geometryTimer)
    rt.geometryTimer = undefined
    o.clearDismissVisual()
    killShellTween()
    cancelWebAnimation(rt.chromeAnim)
    rt.chromeAnim = null
    cancelWebAnimation(rt.railAnim)
    rt.railAnim = null
    cancelWebAnimation(rt.contentAnim)
    rt.contentAnim = null
    cancelWebAnimation(rt.capsuleAnim)
    rt.capsuleAnim = null
    clearExpandedContentInline()
    clearContentTileProps(o.contentRef.current)
    o.setGeometryMoving(false)
    rt.geometryShrinking = false
    o.setClosingFromExpanded(false)
    rt.activeMotionEnvelope = null
    rt.pendingDismissReset = false
    rt.pendingOrcaActivityClose = false
    if (!o.expanded) {
      o.setOrcaActivityOpen(false)
    }
    rt.skipNextShellTween = true
    applyShellImmediate()
    syncRestingVisibilityForCurrentState()
    o.setViewportSize(o.computeDesktopStageSize(o.bounds, o.viewportSize.height, o.viewportSize.width))
    queueMicrotask(() => {
      rt.skipNextShellTween = false
      measureContent()
      queueGeometry()
    })
  }, [
    options.islandShape,
    applyShellImmediate,
    cancelExpandStaging,
    clearContentTileProps,
    clearExpandedContentInline,
    killShellTween,
    measureContent,
    queueGeometry,
    syncRestingVisibilityForCurrentState
  ])

  // Island nav layout change
  useEffect(() => {
    if (rtRef.current.prevNavLayout === options.islandNavLayout) return
    rtRef.current.prevNavLayout = options.islandNavLayout
    queueMicrotask(() => {
      const o = optRef.current
      clearExpandedContentInline()
      clearContentTileProps(o.contentRef.current)
      measureContent()
      applyShellImmediate()
      syncRestingVisibilityForCurrentState()
      o.setViewportSize(o.computeDesktopStageSize(o.bounds, o.viewportSize.height, o.viewportSize.width))
      queueGeometry()
    })
  }, [
    options.islandNavLayout,
    applyShellImmediate,
    clearContentTileProps,
    clearExpandedContentInline,
    measureContent,
    queueGeometry,
    syncRestingVisibilityForCurrentState
  ])

  // Island anchor change
  useEffect(() => {
    if (rtRef.current.prevAnchor === islandAnchor) return
    rtRef.current.prevAnchor = islandAnchor
    const o = optRef.current
    const rt = rtRef.current
    cancelExpandStaging()
    clearTimeout(rt.geometryTimer)
    rt.geometryTimer = undefined
    killShellTween()
    o.setGeometryMoving(false)
    rt.geometryShrinking = false
    o.setClosingFromExpanded(false)
    rt.activeMotionEnvelope = null
    rt.pendingDismissReset = false
    rt.pendingOrcaActivityClose = false
    if (!o.expanded) {
      o.setOrcaActivityOpen(false)
    }
    rt.skipNextShellTween = true
    applyShellImmediate()
    o.setViewportSize(o.computeDesktopStageSize(o.bounds, o.viewportSize.height, 0))
    queueMicrotask(() => {
      rt.skipNextShellTween = false
      queueGeometry()
    })
  }, [islandAnchor, applyShellImmediate, cancelExpandStaging, killShellTween, queueGeometry])

  // Content-impacting state changes -> measure & queueGeometry
  useEffect(() => {
    queueMicrotask(() => {
      measureContent()
      queueGeometry()
    })
  }, [options.ocrPanelOpen, ocrStatus, ocrText, wechatAttention, showAppNames, measureContent, queueGeometry])

  // 分类切页与首次/同页重展：单一事实源翻页视角逐行 85ms 错峰横向滑入（纯 GPU 合成层 WAAPI，同帧仅触发一次）
  useLayoutEffect(() => {
    const prevPage = rtRef.current.prevPage
    const prevExpanded = rtRef.current.prevExpandedForStagger
    rtRef.current.prevPage = options.page
    rtRef.current.prevExpandedForStagger = options.expanded
    const pageChanged = prevPage !== options.page
    const justExpanded = options.expanded && !prevExpanded
    if (!pageChanged && !justExpanded) return
    const o = optRef.current
    if (pageChanged) {
      cancelDirectionalStagger(o.ordinaryPaneElRef.current)
      if (!o.useUniformExpandedFrame) {
        if (o.expanded && !o.blockingApproval && !o.viewingOrcaActivity && !o.ocrPanelOpen) {
          beginPageMorph()
        } else {
          measureContent()
        }
      }
    }
    if (!o.expanded || o.blockingApproval || o.viewingOrcaActivity || o.ocrPanelOpen) return
    if (o.motionReduced) return
    const dir = pageChanged && prevPage
      ? resolveDirectionalNavDir(ISLAND_SECTION_VALUES, prevPage, options.page, 1)
      : 1
    runDirectionalStagger(o.ordinaryPaneElRef.current, {
      dir,
      reducedMotion: o.motionReduced,
      deferAfterLayout: true
    })
  }, [options.page, options.expanded, beginPageMorph, measureContent])

  // Shell dimensions / expanded -> runShellResize
  useEffect(() => {
    runShellResize()
  }, [options.topShellWidth, options.topShellHeight, options.expanded, runShellResize])

  // Floating corner radius sync when resting
  useEffect(() => {
    const o = optRef.current
    if (!rtRef.current.shellTween && !rtRef.current.shellSpringActive && o.panelRef.current && o.isFloating) {
      const nextR = `${options.cornerRadius}px`
      if (o.panelRef.current.style.borderRadius !== nextR) {
        o.panelRef.current.style.borderRadius = nextR
      }
      rtRef.current.shellSpringR.x = options.cornerRadius
      rtRef.current.shellSpringR.target = options.cornerRadius
      rtRef.current.shellSpringR.v = 0
    }
  }, [options.cornerRadius])

  // Capsule top text fade（纯合成层 WAAPI，零 getComputedStyle 同步回流、零主线程 GSAP tick 争抢）
  useLayoutEffect(() => {
    const o = optRef.current
    const rt = rtRef.current
    const el = o.capsuleTextElRef.current
    if (!el) return
    cancelWebAnimation(rt.capsuleAnim)
    rt.capsuleAnim = null
    const hide = shouldHideCapsuleTopText(o.expanded)
    const spec = o.capsuleTextTransition
    const applyFinal = () => {
      if (hide) {
        el.style.opacity = '0'
        el.style.transform = 'translate3d(0px, -3px, 0px) scale(0.96)'
        if (el.style.filter) el.style.filter = ''
        markGsapUncache(el)
      } else {
        clearRestingLayerProps(el, 1)
      }
    }
    if (o.motionReduced || typeof el.animate !== 'function') {
      applyFinal()
      return
    }
    const durationMs = Math.max(1, Math.round(spec.duration * 1000))
    const delayMs = Math.max(0, Math.round((hide ? (spec.delay ?? 0) : Math.max(spec.delay ?? 0, 0.11)) * 1000))
    const fromKf: Keyframe = hide
      ? { opacity: 1, transform: 'translate3d(0px, 0px, 0px) scale(1)' }
      : { opacity: 0, transform: 'translate3d(0px, -3px, 0px) scale(0.96)' }
    const toKf: Keyframe = hide
      ? { opacity: 0, transform: 'translate3d(0px, -3px, 0px) scale(0.96)' }
      : { opacity: 1, transform: 'translate3d(0px, 0px, 0px) scale(1)' }
    // 先把终态写入内联样式再用 backwards 填充 WAAPI，避免动画结束后闪烁或残留合成层
    applyFinal()
    const anim = el.animate([fromKf, toKf], {
      duration: durationMs,
      delay: delayMs,
      easing: WAAPI_EASE_OUT_CUBIC,
      fill: 'backwards'
    })
    rt.capsuleAnim = anim
    anim.onfinish = () => {
      if (rt.capsuleAnim !== anim) return
      rt.capsuleAnim = null
      applyFinal()
    }
  }, [options.expanded, options.isNoticeStatus, !!options.blockingApproval])

  // Expanded chrome / rail / content reveal & hide（纯合成层 WAAPI，彻底脱离 GSAP getComputedStyle 回流与主线程 ticker）
  useLayoutEffect(() => {
    if (rtRef.current.prevExpandedForContent === options.expanded) return
    rtRef.current.prevExpandedForContent = options.expanded
    const o = optRef.current
    const rt = rtRef.current
    const open = options.expanded
    const ch = o.chromeRef.current
    const co = o.contentRef.current
    const railEl = getRailEl()
    cancelWebAnimation(rt.chromeAnim)
    rt.chromeAnim = null
    cancelWebAnimation(rt.railAnim)
    rt.railAnim = null
    cancelWebAnimation(rt.contentAnim)
    rt.contentAnim = null
    clearContentTileProps(co)
    if (open) clearExpandedContentInline()
    else cancelDirectionalStagger(o.ordinaryPaneElRef.current)
    const spec = o.contentRevealTransition
    const hidden = o.contentHiddenPose

    if (o.motionReduced) {
      if (ch) {
        if (open) {
          if (ch.style.visibility) ch.style.visibility = ''
          clearRestingLayerProps(ch, 1)
        } else {
          clearRestingLayerProps(ch, 0)
          ch.style.visibility = 'hidden'
        }
      }
      if (co) {
        if (open) clearRestingLayerProps(co, 1)
        else {
          clearRestingLayerProps(co, hidden.opacity)
          co.style.transform = hidden.y ? `translate3d(0px, ${hidden.y}px, 0px)` : ''
        }
      }
      if (railEl) railEl.style.opacity = open ? '' : '0'
      return
    }

    if (open) {
      const chDur = Math.max(1, Math.round(spec.duration * 1000))
      const chDelay = Math.max(0, Math.round((spec.delay ?? 0) * 1000))
      if (ch) {
        if (ch.style.visibility) ch.style.visibility = ''
        clearRestingLayerProps(ch, 1)
        if (typeof ch.animate === 'function') {
          const anim = ch.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: chDur,
            delay: chDelay,
            easing: WAAPI_EASE_OUT_CUBIC,
            fill: 'backwards'
          })
          rt.chromeAnim = anim
          anim.onfinish = () => {
            if (rt.chromeAnim === anim) rt.chromeAnim = null
            clearRestingLayerProps(ch, 1)
          }
        }
      }
      if (railEl) {
        railEl.style.opacity = ''
        if (railEl.style.filter) railEl.style.filter = ''
        if (typeof railEl.animate === 'function') {
          const anim = railEl.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: chDur,
            delay: chDelay,
            easing: WAAPI_EASE_OUT_CUBIC,
            fill: 'backwards'
          })
          rt.railAnim = anim
          anim.onfinish = () => {
            if (rt.railAnim === anim) rt.railAnim = null
            railEl.style.opacity = ''
            if (railEl.style.filter) railEl.style.filter = ''
          }
        }
      }
      if (co) {
        clearRestingLayerProps(co, 1)
        if (typeof co.animate === 'function') {
          const coDur = Math.max(160, Math.round(spec.duration * 1000))
          const coDelay = Math.max(40, Math.round((spec.delay ?? 0) * 1000))
          const anim = co.animate(
            [
              { opacity: 0, transform: 'translate3d(0px, 4px, 0px)' },
              { opacity: 1, transform: 'translate3d(0px, 0px, 0px)' }
            ],
            {
              duration: coDur,
              delay: coDelay,
              easing: WAAPI_EASE_OUT_CUBIC,
              fill: 'backwards'
            }
          )
          rt.contentAnim = anim
          anim.onfinish = () => {
            if (rt.contentAnim !== anim) return
            rt.contentAnim = null
            clearRestingLayerProps(co, 1)
            clearContentTileProps(co)
          }
        }
      }
      return
    }

    // 收起态极速退场（85ms），避免外壳收缩裁切到未消失的内部控件
    const hideDurMs = 85
    if (ch) {
      if (typeof ch.animate === 'function') {
        ch.style.opacity = '0'
        const anim = ch.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: hideDurMs,
          easing: WAAPI_EASE_OUT_QUAD,
          fill: 'backwards'
        })
        rt.chromeAnim = anim
        anim.onfinish = () => {
          if (rt.chromeAnim === anim) rt.chromeAnim = null
          if (!optRef.current.expanded && optRef.current.chromeRef.current) {
            optRef.current.chromeRef.current.style.opacity = '0'
            optRef.current.chromeRef.current.style.visibility = 'hidden'
          }
        }
      } else {
        ch.style.opacity = '0'
        ch.style.visibility = 'hidden'
      }
    }
    if (railEl) {
      railEl.style.opacity = '0'
      if (typeof railEl.animate === 'function') {
        const anim = railEl.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration: hideDurMs,
          easing: WAAPI_EASE_OUT_QUAD,
          fill: 'backwards'
        })
        rt.railAnim = anim
        anim.onfinish = () => {
          if (rt.railAnim === anim) rt.railAnim = null
        }
      }
    }
    if (co) {
      co.style.opacity = '0'
      co.style.transform = 'translate3d(0px, -4px, 0px)'
      if (typeof co.animate === 'function') {
        const anim = co.animate(
          [
            { opacity: 1, transform: 'translate3d(0px, 0px, 0px)' },
            { opacity: 0, transform: 'translate3d(0px, -4px, 0px)' }
          ],
          {
            duration: hideDurMs,
            easing: WAAPI_EASE_OUT_QUAD,
            fill: 'backwards'
          }
        )
        rt.contentAnim = anim
        anim.onfinish = () => {
          if (rt.contentAnim === anim) rt.contentAnim = null
        }
      }
    }
  }, [options.expanded, clearContentTileProps, clearExpandedContentInline, getRailEl])

  // Scramble text for quick code & capsule feedback
  useEffect(() => {
    const code = options.quickMailCode?.code
    if (!options.showQuickCode || typeof code !== 'string') return
    animateScrambleText(options.quickCodeTextElRef.current, code, options.motionReduced, {
      chars: '0123456789',
      duration: 0.42
    })
  }, [options.showQuickCode, options.quickMailCode?.code, options.motionReduced])

  useEffect(() => {
    if (options.capsuleStatus.kind !== 'feedback' || !options.capsuleStatus.text) return
    animateScrambleText(
      options.capsuleStatusLabelElRef.current,
      options.capsuleStatus.text,
      options.motionReduced,
      { chars: '✓✦01·', duration: 0.28, speed: 0.8 }
    )
  }, [options.capsuleStatus.kind, options.capsuleStatus.text, options.motionReduced])

  // App grid Flip animation on filter changes（搜索连续键入期间跳过 Flip，消除 P04b 每击键 36 项 getBoundingClientRect/getComputedStyle 回流）
  const filteredAppKey = options.filteredApps.map(item => item.id).join('|')
  useLayoutEffect(() => {
    const o = optRef.current
    const snap = rtRef.current.pendingAppsFlipSnap
    rtRef.current.pendingAppsFlipSnap = null
    if (o.appSearchActive) return
    if (snap && o.expanded && o.page === 'applications') {
      playFlipSnapshot(snap, o.appGridElRef.current, '.app-tile', o.pillTransition, { stagger: 0.01, maxItems: 36 })
    }
    return () => {
      const cur = optRef.current
      if (cur.expanded && cur.page === 'applications' && !cur.appSearchActive) {
        rtRef.current.pendingAppsFlipSnap = captureFlipSnapshot(
          cur.appGridElRef.current,
          '.app-tile',
          cur.motionReduced,
          36
        )
      }
    }
  }, [filteredAppKey, options.appSearchActive])

  // Mount & ResizeObserver lifecycle
  useEffect(() => {
    const o = optRef.current
    const rt = rtRef.current
    rt.disposed = false
    applyShellImmediate()
    syncRestingVisibilityForCurrentState()

    rt.observer = new ResizeObserver(() => queueGeometry())
    rt.contentObserver = new ResizeObserver(() => {
      if (rt.measureFrame || rt.disposed || optRef.current.useUniformExpandedFrame) return
      rt.measureFrame = requestAnimationFrame(() => {
        rt.measureFrame = 0
        measureContent()
      })
    })

    if (o.viewportRef.current) rt.observer.observe(o.viewportRef.current)
    if (o.contentRef.current) rt.contentObserver.observe(o.contentRef.current)
    if (o.chromeRef.current) {
      rt.contentObserver.observe(o.chromeRef.current)
      rt.prevChromeEl = o.chromeRef.current
    }
    queueGeometry()

    return () => {
      rt.disposed = true
      cancelExpandStaging()
      cancelPageMorph()
      killShellTween()
      cancelWebAnimation(rt.capsuleAnim)
      cancelWebAnimation(rt.chromeAnim)
      cancelWebAnimation(rt.railAnim)
      cancelWebAnimation(rt.contentAnim)
      cancelDirectionalStagger(o.ordinaryPaneElRef.current)
      rt.observer?.disconnect()
      rt.contentObserver?.disconnect()
      cancelAnimationFrame(rt.frame)
      cancelAnimationFrame(rt.measureFrame)
      clearTimeout(rt.geometryTimer)
    }
  }, [
    applyShellImmediate,
    cancelExpandStaging,
    cancelPageMorph,
    killShellTween,
    measureContent,
    queueGeometry,
    syncRestingVisibilityForCurrentState
  ])

  // 非固定高度态（剪贴板详情 / OCR / 审批卡）切换时补测一次真实高度，固定高度态零开销
  const prevUniformRef = useRef(options.useUniformExpandedFrame)
  useEffect(() => {
    const wasUniform = prevUniformRef.current
    prevUniformRef.current = options.useUniformExpandedFrame
    if (wasUniform && !options.useUniformExpandedFrame) {
      queueMicrotask(() => {
        measureContent()
        queueGeometry()
      })
    }
  }, [options.useUniformExpandedFrame, measureContent, queueGeometry])

  // Re-observe chrome element if DOM node swaps
  useEffect(() => {
    const rt = rtRef.current
    const nextEl = options.chromeRef.current
    if (nextEl === rt.prevChromeEl) return
    if (rt.prevChromeEl) rt.contentObserver?.unobserve(rt.prevChromeEl)
    rt.prevChromeEl = nextEl
    if (nextEl) {
      rt.contentObserver?.observe(nextEl)
      if (options.expanded) clearRestingLayerProps(nextEl, 1)
      else clearRestingLayerProps(nextEl, 0)
      queueMicrotask(() => {
        measureContent()
        queueGeometry()
      })
    }
  })

  /** 纳米战甲粒子汇聚期间一次性扩开舞台与 HRGN，全程屏蔽帧内 ResizeObserver IPC。 */
  const beginCoalesceEnvelope = useCallback(
    (width: number, height: number, region: BarRegion): Promise<void> => {
      const rt = rtRef.current
      const o = optRef.current
      if (rt.disposed) return Promise.resolve()
      clearTimeout(rt.geometryTimer)
      rt.geometryTimer = undefined
      cancelExpandStaging()
      if (rt.frame) {
        cancelAnimationFrame(rt.frame)
        rt.frame = 0
      }
      const w = Math.max(140, Math.ceil(width / 2) * 2)
      const h = Math.max(120, Math.ceil(height / 2) * 2)
      rt.coalesceEnvelope = { width: w, height: h, region }
      o.setViewportSize({ width: w, height: h })
      rt.queued = { width: w, height: h, regions: [region] }
      return sendGeometry()
    },
    [cancelExpandStaging, sendGeometry]
  )

  /** 粒子汇聚完成后一次性恢复紧凑胶囊舞台尺寸与 HRGN。 */
  const endCoalesceEnvelope = useCallback((): void => {
    const rt = rtRef.current
    if (!rt.coalesceEnvelope) return
    rt.coalesceEnvelope = null
    const o = optRef.current
    o.setViewportSize(
      o.computeDesktopStageSize(o.bounds, o.expanded ? o.viewportSize.height : 0, 0, o.expanded)
    )
    queueGeometry()
  }, [queueGeometry])

  const isCoalesceEnvelopeActive = useCallback((): boolean => {
    return rtRef.current.coalesceEnvelope !== null
  }, [])

  return useMemo(
    () => ({
      dismissProxy: rtRef.current.dismissProxy,
      get dismissSession(): DismissDragSession | undefined {
        return rtRef.current.dismissSession
      },
      set dismissSession(value: DismissDragSession | undefined) {
        rtRef.current.dismissSession = value
      },
      get expandStaging(): boolean {
        return rtRef.current.expandStaging
      },
      get pendingDismissReset(): boolean {
        return rtRef.current.pendingDismissReset
      },
      set pendingDismissReset(value: boolean) {
        rtRef.current.pendingDismissReset = value
      },
      get pendingOrcaActivityClose(): boolean {
        return rtRef.current.pendingOrcaActivityClose
      },
      set pendingOrcaActivityClose(value: boolean) {
        rtRef.current.pendingOrcaActivityClose = value
      },
      dismissSurfaceEl,
      syncDismissTransform,
      cancelExpandStaging,
      applyShellImmediate,
      settleGeometry,
      reserveGeometry,
      queueGeometry,
      sendGeometry,
      beginCoalesceEnvelope,
      endCoalesceEnvelope,
      isCoalesceEnvelopeActive,
      measureContent,
      runShellResize
    }),
    [
      applyShellImmediate,
      beginCoalesceEnvelope,
      cancelExpandStaging,
      dismissSurfaceEl,
      endCoalesceEnvelope,
      isCoalesceEnvelopeActive,
      measureContent,
      queueGeometry,
      reserveGeometry,
      runShellResize,
      sendGeometry,
      settleGeometry,
      syncDismissTransform
    ]
  )
}
