import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
  animateFlipFromState,
  animateScrambleText,
  captureFlipSnapshot,
  Flip,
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
  resolveThreeStageSpring,
  shouldBypassShellMotion,
  type MotionEnvelope
} from '../motionEnvelope'
import type { IslandInnerLitLayerHandle } from '../components/IslandInnerLitLayer'
import type { IslandVariant, LiquidSkinHandle } from '../motion/LiquidSkin'
import type { NotchAnchor } from '../notchPath'
import type { CapsuleStatusView } from './useCapsuleTelemetry'
import { CLEAR_RESTING_LAYER_PROPS, ISLAND_SECTIONS } from './useIslandLayout'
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

/** 展开稳态清除合成层与滤镜内联属性，防止高 DPI WebView2 锁死离屏光栅化层导致文字与图片发虚。 */
export function clearRestingLayerProps(el: HTMLElement | null | undefined, opacity?: number): void {
  if (!el) return
  gsap.set(el, { clearProps: CLEAR_RESTING_LAYER_PROPS })
  if (opacity !== undefined) gsap.set(el, { opacity })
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
    capsuleTween: null as gsap.core.Tween | null,
    chromeTween: null as gsap.core.Tween | null,
    contentTween: null as gsap.core.Tween | null,
    navFlipTween: null as gsap.core.Timeline | null,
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
    pendingAppsFlipSnap: null as ReturnType<typeof captureFlipSnapshot> | null,
    pendingNavFlipState: null as ReturnType<typeof Flip.getState> | null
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
    if (tiles.length) {
      gsap.killTweensOf(tiles)
      gsap.set(tiles, { clearProps: 'transform,opacity,translate,rotate,scale' })
    }
  }, [])

  const clearExpandedContentInline = useCallback((): void => {
    const inner = optRef.current.cardShellElRef.current?.querySelector<HTMLElement>('.expanded-content')
    if (!inner) return
    inner.style.opacity = ''
    inner.style.transform = ''
    inner.style.filter = ''
  }, [])

  const syncRestingVisibilityForCurrentState = useCallback((): void => {
    const o = optRef.current
    clearExpandedContentInline()
    clearContentTileProps(o.contentRef.current)
    const railEl = getRailEl()
    if (o.capsuleTextElRef.current) {
      const hide = shouldHideCapsuleTopText(o.expanded)
      if (hide) gsap.set(o.capsuleTextElRef.current, { opacity: 0, y: -3, scale: 0.96, clearProps: 'filter' })
      else {
        clearRestingLayerProps(o.capsuleTextElRef.current, 1)
        o.capsuleTextElRef.current.style.filter = ''
      }
    }
    if (o.chromeRef.current) {
      if (o.expanded) {
        o.chromeRef.current.style.visibility = ''
        clearRestingLayerProps(o.chromeRef.current, 1)
        o.chromeRef.current.style.filter = ''
      } else {
        gsap.set(o.chromeRef.current, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(o.chromeRef.current, { opacity: 0 })
        o.chromeRef.current.style.visibility = 'hidden'
      }
    }
    if (o.contentRef.current) {
      if (o.expanded) {
        clearRestingLayerProps(o.contentRef.current, 1)
        o.contentRef.current.style.filter = ''
      } else {
        gsap.set(o.contentRef.current, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(o.contentRef.current, o.contentHiddenPose)
      }
    }
    if (railEl) {
      if (o.expanded) {
        railEl.style.opacity = ''
        railEl.style.filter = ''
      } else {
        railEl.style.opacity = '0'
        railEl.style.filter = ''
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
      gsap.set(surface, { clearProps: 'transform,translate,x,y,scale,scaleX,scaleY' })
      return
    }
    gsap.set(surface, { y, scaleY })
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
    if (topEl) gsap.set(topEl, { clearProps: `width,height,borderRadius,${CLEAR_RESTING_LAYER_PROPS}` })
    if (cardEl) gsap.set(cardEl, { clearProps: `width,height,opacity,${CLEAR_RESTING_LAYER_PROPS}` })
    if (rootPanel) {
      if (
        !rt.dismissSession &&
        Math.abs(rt.dismissProxy.y) <= 0.05 &&
        Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001
      ) {
        clearRestingLayerProps(rootPanel)
      }
      gsap.set(rootPanel, {
        width: `${o.topShellWidth}px`,
        height: `${o.visibleHeight}px`,
        borderRadius: o.isNotch ? '0px' : `${o.cornerRadius}px`
      })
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

  const measureLiveShellEnvelope = useCallback((): { width: number; height: number } => {
    const o = optRef.current
    return {
      width: o.panelRef.current?.offsetWidth ?? 0,
      height: o.panelRef.current?.offsetHeight ?? 0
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
    const surface = o.panelRef.current
    if (!surface) return null
    const box = surface.getBoundingClientRect()
    const w = Math.min(Math.ceil(box.width), Math.ceil(viewportW))
    const h = Math.min(Math.ceil(box.height), Math.ceil(viewportH))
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
    const radius = o.isDockedTop
      ? 0
      : Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, w / 2, h / 2)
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
      const rect = cur.viewportRef.current?.getBoundingClientRect()
      if (!rect) return
      const rectW = Math.ceil(rect.width)
      const rectH = Math.ceil(rect.height)
      const regions: BarRegion[] = []
      if (cur.geometryMoving) {
        const env = rt.activeMotionEnvelope ?? cur.bounds
        regions.push(computeMovingEnvelopeRegion(rectW, rectH, env.width, env.height))
      } else if (cur.tucked) {
        const hit = cur.elementRef.current?.getBoundingClientRect()
        if (hit && hit.width > 0 && hit.height > 0) {
          const x = Math.max(0, Math.round(hit.left - rect.left))
          const y = Math.max(0, Math.round(hit.top - rect.top))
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
              left: rect.left + targetX,
              top: rect.top + targetY,
              width: targetW,
              height: targetH,
              right: rect.left + targetX + targetW,
              bottom: rect.top + targetY + targetH,
              x: rect.left + targetX,
              y: rect.top + targetY,
              toJSON: () => ({})
            } as DOMRect
            appendNotchRegions(regions, syntheticBox, rect, rectW, rectH)
          } else {
            const surface = cur.panelRef.current
            const radius = surface
              ? Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, targetW / 2, targetH / 2)
              : Math.min(cur.cornerRadius, targetW / 2, targetH / 2)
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
        const box = cur.panelRef.current?.getBoundingClientRect()
        if (box && box.width > 0 && box.height > 0) {
          appendNotchRegions(regions, box, rect, rectW, rectH)
        }
      } else {
        const surface = cur.panelRef.current
        if (surface) {
          const box = surface.getBoundingClientRect()
          const x = Math.max(0, Math.round(box.left - rect.left))
          const y = Math.max(0, Math.round(box.top - rect.top))
          const width = Math.min(Math.ceil(box.width), rectW - x)
          const height = Math.min(Math.ceil(box.height), rectH - y)
          if (width > 0 && height > 0) {
            regions.push({
              x,
              y,
              width,
              height,
              radius: Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, width / 2, height / 2)
            })
          }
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
      if (!rt.contentTween && o.contentRef.current) {
        clearRestingLayerProps(o.contentRef.current, 1)
        clearContentTileProps(o.contentRef.current)
      }
      if (!rt.chromeTween && o.chromeRef.current) clearRestingLayerProps(o.chromeRef.current, 1)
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

  const pageMorphSpec = (fromHeight: number, toHeight: number): { duration: number; ease: string } => {
    const delta = Math.abs(toHeight - fromHeight)
    return {
      duration: Math.max(0.18, Math.min(0.3, delta / 500)),
      ease: 'cubic-bezier(0.23, 1, 0.32, 1)'
    }
  }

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
      gsap.set(el, { width: targetW, height: targetH, borderRadius: targetRadius })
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
      const fromRect = el.getBoundingClientRect()
      const parsedW = Number.parseFloat(el.style.width)
      const parsedH = Number.parseFloat(el.style.height)
      const parsedR = Number.parseFloat(el.style.borderRadius)
      const startW = Number.isFinite(parsedW) && parsedW > 0 ? parsedW : fromRect.width > 0 ? fromRect.width : targetWNum
      const startH = Number.isFinite(parsedH) && parsedH > 0 ? parsedH : fromRect.height > 0 ? fromRect.height : targetHNum
      const startR = o.isNotch ? 0 : Number.isFinite(parsedR) ? parsedR : targetRNum
      rt.shellSpringW.x = startW
      rt.shellSpringW.v = 0
      rt.shellSpringH.x = startH
      rt.shellSpringH.v = 0
      rt.shellSpringR.x = startR
      rt.shellSpringR.v = 0
      el.style.width = `${startW}px`
      el.style.height = `${startH}px`
      el.style.borderRadius = `${startR}px`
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
      gsap.set(el, { y: 0, scaleY: 1 })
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
      if (o.panelRef.current && o.expanded) {
        o.panelRef.current.style.setProperty(
          '--expanded-body-height',
          `${Math.max(200, Math.round(target.height - 48))}px`
        )
      }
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
        gsap.killTweensOf(capText)
        gsap.fromTo(
          capText,
          { opacity: 0 },
          { opacity: 1, duration: 0.16, delay: 0.15, ease: 'power2.out', clearProps: 'opacity' }
        )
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
    rt.chromeTween?.kill()
    rt.chromeTween = null
    rt.contentTween?.kill()
    rt.contentTween = null
    rt.capsuleTween?.kill()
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
      reducedMotion: o.motionReduced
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
      gsap.set(o.panelRef.current, { borderRadius: `${options.cornerRadius}px` })
      rtRef.current.shellSpringR.x = options.cornerRadius
      rtRef.current.shellSpringR.target = options.cornerRadius
      rtRef.current.shellSpringR.v = 0
    }
  }, [options.cornerRadius])

  // Capsule top text fade（首帧绘制前同步定帧，杜绝展开/收起切换闪帧）
  useLayoutEffect(() => {
    const o = optRef.current
    const rt = rtRef.current
    const el = o.capsuleTextElRef.current
    if (!el) return
    rt.capsuleTween?.kill()
    const hide = shouldHideCapsuleTopText(o.expanded)
    const spec = o.capsuleTextTransition
    if (o.motionReduced) {
      if (hide) gsap.set(el, { opacity: 0, y: -3, scale: 0.96 })
      else clearRestingLayerProps(el, 1)
      return
    }
    rt.capsuleTween = gsap.to(el, {
      opacity: hide ? 0 : 1,
      y: hide ? -3 : 0,
      scale: hide ? 0.96 : 1,
      duration: Math.max(0.001, spec.duration),
      delay: hide ? (spec.delay ?? 0) : Math.max(spec.delay ?? 0, 0.11),
      ease: spec.ease,
      ...(hide ? {} : { clearProps: CLEAR_RESTING_LAYER_PROPS })
    })
  }, [options.expanded, options.isNoticeStatus, !!options.blockingApproval])

  // Expanded chrome / rail / content reveal & hide（迁至 useLayoutEffect + 纯合成层 opacity/y，移除模糊滤镜防闪）
  useLayoutEffect(() => {
    if (rtRef.current.prevExpandedForContent === options.expanded) return
    rtRef.current.prevExpandedForContent = options.expanded
    const o = optRef.current
    const rt = rtRef.current
    const open = options.expanded
    const ch = o.chromeRef.current
    const co = o.contentRef.current
    const railEl = getRailEl()
    rt.chromeTween?.kill()
    rt.chromeTween = null
    rt.contentTween?.kill()
    rt.contentTween = null
    clearContentTileProps(co)
    if (open) clearExpandedContentInline()
    else cancelDirectionalStagger(o.ordinaryPaneElRef.current)
    const spec = o.contentRevealTransition
    const hidden = o.contentHiddenPose

    if (o.motionReduced) {
      if (ch) {
        if (open) {
          ch.style.visibility = ''
          clearRestingLayerProps(ch, 1)
        } else {
          gsap.set(ch, { clearProps: CLEAR_RESTING_LAYER_PROPS, opacity: 0 })
          ch.style.visibility = 'hidden'
        }
      }
      if (co) {
        if (open) clearRestingLayerProps(co, 1)
        else gsap.set(co, hidden)
      }
      if (railEl) railEl.style.opacity = open ? '' : '0'
      return
    }

    if (open) {
      const tl = gsap.timeline({
        onComplete: () => {
          rt.contentTween = null
          clearContentTileProps(co)
        }
      })
      if (ch) {
        ch.style.visibility = ''
        gsap.set(ch, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        tl.to(
          ch,
          {
            opacity: 1,
            duration: Math.max(0.001, spec.duration),
            delay: spec.delay ?? 0,
            ease: 'power3.out'
          },
          0
        )
      }
      if (railEl) {
        tl.to(
          railEl,
          {
            opacity: 1,
            duration: Math.max(0.001, spec.duration),
            delay: spec.delay ?? 0,
            ease: 'power3.out',
            clearProps: 'opacity,filter'
          },
          0
        )
      }
      if (co) {
        tl.fromTo(
          co,
          {
            opacity: 0,
            y: 4
          },
          {
            opacity: 1,
            y: 0,
            duration: Math.max(0.16, spec.duration),
            delay: Math.max(0.04, spec.delay ?? 0),
            ease: 'power3.out',
            clearProps: CLEAR_RESTING_LAYER_PROPS
          },
          0
        )
      }
      rt.contentTween = tl as unknown as gsap.core.Tween
      return
    }

    // 收起态极速退场（85ms），避免外壳收缩裁切到未消失的内部控件
    const hideDur = 0.085
    if (ch) {
      rt.chromeTween = gsap.to(ch, {
        opacity: 0,
        duration: hideDur,
        ease: 'power2.out',
        onComplete: () => {
          if (!optRef.current.expanded && optRef.current.chromeRef.current) {
            optRef.current.chromeRef.current.style.visibility = 'hidden'
          }
          rt.chromeTween = null
        }
      })
    }
    if (railEl) {
      gsap.to(railEl, { opacity: 0, duration: hideDur, ease: 'power2.out' })
    }
    if (co) {
      const hideVars: gsap.TweenVars = {
        opacity: 0,
        y: -4,
        duration: hideDur,
        ease: 'power2.out',
        onComplete: () => {
          rt.contentTween = null
        }
      }
      rt.contentTween = gsap.to(co, hideVars)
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

  // App grid Flip animation on filter changes
  const filteredAppKey = options.filteredApps.map(item => item.id).join('|')
  useLayoutEffect(() => {
    const o = optRef.current
    const snap = rtRef.current.pendingAppsFlipSnap
    rtRef.current.pendingAppsFlipSnap = null
    if (snap && o.expanded && o.page === 'applications') {
      playFlipSnapshot(snap, o.appGridElRef.current, '.app-tile', o.pillTransition, { stagger: 0.01, maxItems: 36 })
    }
    return () => {
      const cur = optRef.current
      if (cur.expanded && cur.page === 'applications') {
        rtRef.current.pendingAppsFlipSnap = captureFlipSnapshot(
          cur.appGridElRef.current,
          '.app-tile',
          cur.motionReduced,
          36
        )
      }
    }
  }, [filteredAppKey])

  // Mode nav active selection Flip animation
  useLayoutEffect(() => {
    const o = optRef.current
    const rt = rtRef.current
    const prevState = rt.pendingNavFlipState
    rt.pendingNavFlipState = null
    const nav = o.modeNavRef.current
    if (prevState && nav && !o.motionReduced) {
      const next = nav.querySelector<HTMLElement>('.mode-selection')
      if (next) {
        rt.navFlipTween = animateFlipFromState(
          prevState,
          next,
          { duration: Math.max(0.24, o.pillTransition.duration), ease: 'back.out(1.24)' },
          { absolute: true }
        )
      }
    }
    return () => {
      const cur = optRef.current
      const curNav = cur.modeNavRef.current
      if (!curNav || cur.motionReduced) return
      if (rt.navFlipTween) {
        rt.navFlipTween.progress(1).kill()
        rt.navFlipTween = null
      }
      const prev = curNav.querySelector<HTMLElement>('.mode-selection')
      if (prev) rt.pendingNavFlipState = Flip.getState(prev)
    }
  }, [
    options.page,
    options.expanded,
    options.viewingOrcaActivity,
    options.ocrPanelOpen,
    options.compactModeNavLabels
  ])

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
      rt.capsuleTween?.kill()
      rt.chromeTween?.kill()
      rt.contentTween?.kill()
      cancelDirectionalStagger(o.ordinaryPaneElRef.current)
      rt.navFlipTween?.kill()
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
      else {
        gsap.set(nextEl, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(nextEl, { opacity: 0 })
      }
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
