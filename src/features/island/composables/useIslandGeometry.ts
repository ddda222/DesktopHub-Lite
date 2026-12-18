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
import { useHubStore } from '@/store'
import { clampDodgedRegionX, computeDodgeReturnEnvelope, type LogicalRect } from '../cursorDodge'
import {
  advanceMotionEnvelope,
  resolveThreeStageSpring,
  shouldBypassShellMotion,
  type MotionEnvelope
} from '../motionEnvelope'
import type { IslandVariant } from '../motion/LiquidSkin'
import type { NotchAnchor } from '../notchPath'
import type { CapsuleStatusView } from './useCapsuleTelemetry'
import { CLEAR_RESTING_LAYER_PROPS, SPLIT_GAP } from './useIslandLayout'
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
  /** 顶壳容器元素（split 母舰顶栏）。 */
  topShellElRef: RefObject<HTMLElement | null>
  /** 底卡容器元素（split 悬浮卡片）。 */
  cardShellElRef: RefObject<HTMLElement | null>
  /** 微信提醒条元素。 */
  attentionElRef: RefObject<HTMLElement | null>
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
  /** 是否为贴顶分层形态。 */
  isSplit: boolean
  /** 是否为贴顶形态（notch / split）。 */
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
  paneInitial: false | { opacity: number; x: number; y: number; scaleX: number; scaleY: number; filter?: string }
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
  /** split 卡片宽度。 */
  splitCardWidth: number
  /** split 卡片高度。 */
  splitCardHeight: number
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
    currentWidth?: number
  ) => { width: number; height: number }
  /** 桌面舞台尺寸。 */
  viewportSize: { width: number; height: number }
  setViewportSize: (next: { width: number; height: number }) => void
  /** 测量的正文高度。 */
  contentHeight: number
  setContentHeight: (h: number) => void
  /** 测量的顶栏高度。 */
  setChromeHeight: (h: number) => void
  /** 测量的微信提醒条高度。 */
  setAttentionHeight: (h: number) => void
  /** 当前功能页。 */
  page: IslandPageKey
  /** 阻塞直答/审批项。 */
  blockingApproval: unknown
  /** 正在查看邮件视图。 */
  viewingMail: boolean
  /** 邮件面板开关。 */
  setMailSelected: (value: boolean) => void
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

  const [splitCardVisible, setSplitCardVisibleState] = useState(false)
  const splitCardVisibleRef = useRef(false)
  const setSplitCardVisible = useCallback((value: boolean) => {
    splitCardVisibleRef.current = value
    setSplitCardVisibleState(value)
  }, [])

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
    pendingDismissReset: false,
    pendingMailClose: false,
    pendingOrcaActivityClose: false,
    shellTween: null as gsap.core.Tween | gsap.core.Timeline | null,
    pendingShellPlayRaf: 0,
    splitCardTween: null as gsap.core.Tween | gsap.core.Timeline | null,
    capsuleTween: null as gsap.core.Tween | null,
    chromeTween: null as gsap.core.Tween | null,
    contentTween: null as gsap.core.Tween | null,
    paneTween: null as gsap.core.Tween | null,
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
    prevExpandedForContent: options.expanded,
    prevChromeEl: null as HTMLElement | null,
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
        clearRestingLayerProps(o.chromeRef.current, 1)
        o.chromeRef.current.style.filter = ''
      } else {
        gsap.set(o.chromeRef.current, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(o.chromeRef.current, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
    }
    if (o.contentRef.current) {
      if (o.expanded || o.isSplit) {
        clearRestingLayerProps(o.contentRef.current, 1)
        o.contentRef.current.style.filter = ''
      } else {
        gsap.set(o.contentRef.current, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(o.contentRef.current, o.contentHiddenPose)
      }
    }
    if (railEl) {
      if (o.expanded || o.isSplit) {
        railEl.style.opacity = ''
        railEl.style.filter = ''
      } else {
        railEl.style.opacity = '0'
        railEl.style.filter = ''
      }
    }
  }, [clearContentTileProps, clearExpandedContentInline, getRailEl])

  const dismissSurfaceEl = useCallback((): HTMLElement | null => {
    return optRef.current.isSplit ? optRef.current.cardShellElRef.current : optRef.current.panelRef.current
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
    if (o.isSplit) {
      if (rootPanel) gsap.set(rootPanel, { clearProps: `width,height,borderRadius,${CLEAR_RESTING_LAYER_PROPS}` })
      if (topEl) {
        gsap.set(topEl, {
          width: `${o.topShellWidth}px`,
          height: `${o.topShellHeight}px`,
          clearProps: `borderRadius,${CLEAR_RESTING_LAYER_PROPS}`
        })
      }
      setSplitCardVisible(o.expanded)
      if (cardEl) {
        if (o.expanded) {
          clearRestingLayerProps(cardEl, 1)
          gsap.set(cardEl, {
            width: `${o.splitCardWidth}px`,
            height: `${o.splitCardHeight}px`
          })
        } else {
          gsap.set(cardEl, {
            clearProps: 'filter,willChange',
            width: `${o.splitCardWidth}px`,
            height: `${o.splitCardHeight}px`,
            opacity: 0,
            y: -12,
            scale: 0.96,
            scaleX: 1,
            scaleY: 1
          })
        }
      }
      return
    }

    setSplitCardVisible(false)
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
    }
  }, [setSplitCardVisible])

  const measureLiveShellEnvelope = useCallback((): { width: number; height: number } => {
    const o = optRef.current
    if (o.isSplit) {
      const topW = o.topShellElRef.current?.offsetWidth ?? 0
      const topH = o.topShellElRef.current?.offsetHeight ?? 0
      const cardW = splitCardVisibleRef.current ? (o.cardShellElRef.current?.offsetWidth ?? 0) : 0
      const cardH = splitCardVisibleRef.current ? (o.cardShellElRef.current?.offsetHeight ?? 0) : 0
      return {
        width: Math.max(topW, cardW),
        height: topH + (cardH > 0 ? SPLIT_GAP + cardH : 0)
      }
    }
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
    const surface = o.isSplit ? o.topShellElRef.current : o.panelRef.current
    if (!surface) return null
    const box = surface.getBoundingClientRect()
    const w = Math.min(Math.ceil(box.width), Math.ceil(viewportW))
    const h = Math.min(Math.ceil(box.height), Math.ceil(viewportH))
    if (w <= 0 || h <= 0) return null
    const anchor = useHubStore.getState().ui.islandAnchor
    const x =
      anchor === 'left'
        ? 0
        : anchor === 'right'
          ? Math.max(0, Math.round(viewportW - w))
          : Math.max(0, Math.round((viewportW - w) / 2))
    const y = Math.min(o.suppressed || o.isDockedTop ? 0 : 2, Math.max(0, Math.ceil(viewportH) - h))
    const radius = o.isDockedTop
      ? 0
      : Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, w / 2, h / 2)
    return { x, y, width: Math.min(w, Math.ceil(viewportW) - x), height: Math.min(h, Math.ceil(viewportH) - y), radius }
  }, [])

  const computeMovingEnvelopeRegion = useCallback(
    (stageW: number, stageH: number, targetW: number, targetH: number): BarRegion => {
      const w = Math.min(Math.ceil(stageW), Math.max(1, Math.ceil(targetW)))
      const h = Math.min(Math.ceil(stageH), Math.max(1, Math.ceil(targetH)))
      const anchor = useHubStore.getState().ui.islandAnchor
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
    if (rt.frame || rt.disposed || rt.expandStaging) return
    if (o.geometryMoving && rt.geometryShrinking) return
    rt.frame = requestAnimationFrame(() => {
      rt.frame = 0
      const cur = optRef.current
      if (rt.expandStaging) return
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
        if (cur.dodgeSlidingOut) {
          const env = computeDodgeReturnEnvelope(base, rectW, cur.effectiveDodgeOffsetPx)
          pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
        } else {
          const targetW = Math.min(rectW, Math.max(1, base.width))
          const targetH = Math.min(rectH, Math.max(1, base.height))
          const targetX = clampDodgedRegionX(base.x, targetW, rectW, cur.effectiveDodgeOffsetPx)
          const targetY = Math.max(0, Math.min(Math.max(0, rectH - targetH), base.y))
          if (cur.isNotch || cur.isSplit) {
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
      } else if (!cur.expanded && cur.dodgeVisualActive && cur.getLastDodgeOffsetPx() !== 0 && !cur.dropZoneMorphActive) {
        const lastDodgeOffsetPx = cur.getLastDodgeOffsetPx()
        const env = computeDodgeReturnEnvelope(cur.capsuleBaseRect, rectW, lastDodgeOffsetPx)
        pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
      } else if (cur.isSplit) {
        const topBox = cur.topShellElRef.current?.getBoundingClientRect()
        if (topBox && topBox.width > 0 && topBox.height > 0) {
          appendNotchRegions(regions, topBox, rect, rectW, rectH)
        }
        if (cur.expanded && cur.cardShellElRef.current) {
          const cardBox = cur.cardShellElRef.current.getBoundingClientRect()
          if (cardBox.width > 0 && cardBox.height > 0) {
            const cardX = Math.max(0, Math.round(cardBox.left - rect.left))
            const cardY = Math.max(0, Math.round(cardBox.top - rect.top))
            const cardW = Math.min(Math.ceil(cardBox.width), rectW - cardX)
            const cardH = Math.min(Math.ceil(cardBox.height), rectH - cardY)
            if (topBox && topBox.height > 0) {
              const bridgeTop = Math.max(0, Math.floor(topBox.bottom - rect.top) - 2)
              const bridgeBottom = Math.min(rectH, Math.ceil(cardBox.top - rect.top) + 2)
              if (bridgeBottom > bridgeTop) {
                pushSafeRegion(regions, rectW, rectH, cardX, bridgeTop, cardW, bridgeBottom - bridgeTop, 0)
              }
            }
            pushSafeRegion(regions, rectW, rectH, cardX, cardY, cardW, cardH, 18)
          }
        }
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
    if ((wasStaging || (!rt.shellTween && !rt.splitCardTween)) && o.panelRef.current) {
      killShellTween()
      rt.splitCardTween?.kill()
      rt.splitCardTween = null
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
      if (o.isSplit && !rt.shellTween && !rt.splitCardTween && o.cardShellElRef.current) {
        clearRestingLayerProps(o.cardShellElRef.current, 1)
      } else if (
        !o.isSplit &&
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
    if (rt.pendingMailClose) {
      rt.pendingMailClose = false
      if (!o.expanded) o.setMailSelected(false)
    }
    if (rt.pendingOrcaActivityClose) {
      rt.pendingOrcaActivityClose = false
      if (!o.expanded) o.setOrcaActivityOpen(false)
    }
    o.setViewportSize(o.computeDesktopStageSize(o.bounds, o.viewportSize.height, o.viewportSize.width))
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
    } else {
      height = el?.offsetHeight
    }
    if (height) o.setContentHeight(height)
    const hdr = o.chromeRef.current
    const header = hdr?.offsetHeight
    if (header && !o.isSplit) o.setChromeHeight(header)
    const att = o.attentionElRef.current
    o.setAttentionHeight(att && useHubStore.getState().ui.wechatAttention ? att.offsetHeight + 12 : 0)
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
      rt.splitCardTween?.kill()
      rt.splitCardTween = null
      applyShellImmediate()
      syncRestingVisibilityForCurrentState()
      return
    }
    killShellTween()
    rt.splitCardTween?.kill()
    rt.splitCardTween = null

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

    if (o.isSplit) {
      const topEl = o.topShellElRef.current
      const cardEl = o.cardShellElRef.current
      if (!topEl) return
      const targetTopW = `${o.topShellWidth}px`
      const targetTopH = `${o.topShellHeight}px`
      const targetCardW = `${o.splitCardWidth}px`
      const targetCardH = `${o.splitCardHeight}px`

      if (bypassMotion || o.motionMode === 'flicker') {
        o.setDirectJumpActive(false)
        applyShellImmediate()
        onShellAnimationComplete()
        return
      }

      const tl = gsap.timeline({
        onComplete: () => {
          rt.shellTween = null
          optRef.current.setDirectJumpActive(false)
          if (!optRef.current.expanded) {
            setSplitCardVisible(false)
          } else if (cardEl && !rt.dismissSession) {
            clearRestingLayerProps(cardEl, 1)
          }
          onShellAnimationComplete()
        }
      })

      if (o.expanded) {
        const wasHidden = !splitCardVisibleRef.current
        setSplitCardVisible(true)
        const directSpec = o.isDirectJumpActive()
          ? resolveThreeStageSpring(o.motionMode, 'direct-jump', o.motionReduced)
          : null
        const expandEase = directSpec
          ? directSpec.ease
          : o.motionMode === 'bounce'
            ? 'back.out(1.42)'
            : o.motionMode === 'sweep'
              ? 'back.out(1.28)'
              : o.motionMode === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const topDur = directSpec
          ? Math.max(0.16, directSpec.duration * 0.82)
          : Math.max(0.18, Math.min(0.44, (o.expandMs / 1000) * 0.8))
        const cardDur = directSpec
          ? directSpec.duration
          : Math.max(0.22, Math.min(0.5, (o.expandMs / 1000) * 0.92))
        const cardDelay = directSpec ? 0.025 : o.motionMode === 'sweep' ? 0.08 : 0.055
        tl.to(topEl, { width: targetTopW, height: targetTopH, duration: topDur, ease: expandEase }, 0)
        if (cardEl) {
          if (wasHidden) {
            gsap.set(cardEl, {
              width: targetCardW,
              height: targetCardH,
              opacity: 0,
              y: -14,
              scale: 0.96,
              filter: o.motionMode === 'focus' ? 'blur(5px)' : 'blur(2.5px)'
            })
            tl.to(
              cardEl,
              {
                opacity: 1,
                y: 0,
                scale: 1,
                filter: 'blur(0px)',
                duration: cardDur,
                ease: expandEase,
                clearProps: CLEAR_RESTING_LAYER_PROPS
              },
              cardDelay
            )
          } else {
            const alreadyResting =
              !cardEl.style.transform &&
              !cardEl.style.filter &&
              (cardEl.style.opacity === '' || cardEl.style.opacity === '1')
            const splitMorph = rt.pageMorphActive && !expandToggled
            const morphSpec = splitMorph
              ? pageMorphSpec(cardEl.getBoundingClientRect().height ?? o.splitCardHeight, o.splitCardHeight)
              : null
            const resizeDur = morphSpec
              ? morphSpec.duration
              : o.pageSwitching
                ? Math.max(0.16, o.motionPreset.shellResize.duration)
                : cardDur
            const resizeEase = morphSpec
              ? morphSpec.ease
              : o.pageSwitching
                ? o.motionPreset.shellResize.ease
                : expandEase
            if (alreadyResting) {
              tl.to(cardEl, { width: targetCardW, height: targetCardH, duration: resizeDur, ease: resizeEase }, 0)
            } else {
              tl.to(
                cardEl,
                {
                  width: targetCardW,
                  height: targetCardH,
                  opacity: 1,
                  y: 0,
                  scale: 1,
                  scaleX: 1,
                  scaleY: 1,
                  filter: 'blur(0px)',
                  duration: resizeDur,
                  ease: resizeEase,
                  clearProps: CLEAR_RESTING_LAYER_PROPS
                },
                0
              )
            }
          }
        }
      } else {
        const cardCloseDur = Math.max(0.15, Math.min(0.2, (o.collapseMs / 1000) * 0.72))
        const topCloseDur = Math.max(0.16, Math.min(0.25, (o.collapseMs / 1000) * 0.9))
        const cardTargetY = Math.min(-14, rt.dismissProxy.y - 12)
        if (cardEl && splitCardVisibleRef.current) {
          tl.to(
            cardEl,
            {
              opacity: 0,
              y: cardTargetY,
              scale: 0.95,
              scaleY: 0.95,
              filter: 'blur(2px)',
              duration: cardCloseDur,
              ease: 'power2.out',
              onComplete: () => {
                if (!optRef.current.expanded) setSplitCardVisible(false)
              }
            },
            0
          )
        }
        tl.to(
          topEl,
          { width: targetTopW, height: targetTopH, duration: topCloseDur, ease: 'power3.out' },
          splitCardVisibleRef.current ? 0.06 : 0
        )
      }

      rt.shellTween = tl
      return
    }

    const el = o.panelRef.current
    if (!el) return
    const targetW = `${o.topShellWidth}px`
    const targetH = `${o.visibleHeight}px`
    const targetRadius = o.isNotch ? '0px' : `${o.cornerRadius}px`
    const clearPanelTransform = () => {
      if (
        !rt.dismissSession &&
        Math.abs(rt.dismissProxy.y) <= 0.05 &&
        Math.abs(rt.dismissProxy.scaleY - 1) <= 0.001
      ) {
        clearRestingLayerProps(el)
      }
    }
    if (bypassMotion) {
      o.setDirectJumpActive(false)
      clearPanelTransform()
      gsap.set(el, { width: targetW, height: targetH, borderRadius: targetRadius })
      onShellAnimationComplete()
      return
    }

    const lockStartShellEnvelope = () => {
      const fromRect = el.getBoundingClientRect()
      const startW = el.style.width || (fromRect.width > 0 ? `${Math.round(fromRect.width)}px` : targetW)
      const startH = el.style.height || (fromRect.height > 0 ? `${Math.round(fromRect.height)}px` : targetH)
      gsap.set(el, { width: startW, height: startH })
    }

    if (o.isNotch && !o.pageSwitching && !rt.pageMorphActive && o.motionMode !== 'flicker') {
      if (o.expanded) {
        const tl = gsap.timeline({
          onComplete: () => {
            rt.shellTween = null
            optRef.current.setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        const directSpec = o.isDirectJumpActive()
          ? resolveThreeStageSpring(o.motionMode, 'direct-jump', o.motionReduced)
          : null
        const widthEase = directSpec
          ? directSpec.ease
          : o.motionMode === 'bounce'
            ? 'back.out(1.38)'
            : o.motionMode === 'sweep'
              ? 'back.out(1.28)'
              : o.motionMode === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const heightEase = directSpec
          ? directSpec.ease
          : o.motionMode === 'bounce'
            ? 'back.out(1.32)'
            : o.motionMode === 'sweep'
              ? 'back.out(1.24)'
              : o.motionMode === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const wDur = directSpec
          ? Math.max(0.18, directSpec.duration * 0.82)
          : Math.max(0.22, Math.min(0.44, (o.expandMs / 1000) * 0.82))
        const hDur = directSpec
          ? directSpec.duration
          : Math.max(0.26, Math.min(0.52, (o.expandMs / 1000) * 0.96))
        const hDelay = directSpec ? 0.02 : o.motionMode === 'sweep' ? 0.085 : 0.035
        tl.to(el, { width: targetW, borderRadius: '0px', y: 0, scaleY: 1, duration: wDur, ease: widthEase }, 0).to(
          el,
          { height: targetH, duration: hDur, ease: heightEase },
          hDelay
        )
        rt.shellTween = tl
      } else {
        lockStartShellEnvelope()
        const hDur = Math.max(0.2, Math.min(0.26, (o.collapseMs / 1000) * 1.0))
        const wDur = Math.max(0.21, Math.min(0.27, (o.collapseMs / 1000) * 1.05))
        const tl = gsap.timeline({
          paused: true,
          onComplete: () => {
            rt.shellTween = null
            optRef.current.setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: hDur, ease: 'power2.inOut' }, 0).to(
          el,
          { width: targetW, borderRadius: '0px', duration: wDur, ease: 'power2.inOut' },
          0.03
        )
        rt.shellTween = tl
        scheduleShellTweenPlay(tl)
      }
      return
    }

    if (o.motionMode === 'sweep' && !o.pageSwitching && !rt.pageMorphActive) {
      if (o.expanded) {
        const tl = gsap.timeline({
          onComplete: () => {
            rt.shellTween = null
            optRef.current.setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        if (o.isDirectJumpActive()) {
          const directSpec = resolveThreeStageSpring(o.motionMode, 'direct-jump', o.motionReduced)
          tl.to(
            el,
            {
              width: targetW,
              borderRadius: targetRadius,
              y: 0,
              scaleY: 1,
              duration: Math.max(0.18, directSpec.duration * 0.85),
              ease: directSpec.ease
            },
            0
          ).to(el, { height: targetH, duration: directSpec.duration, ease: directSpec.ease }, 0.03)
        } else {
          tl.to(
            el,
            { width: targetW, borderRadius: targetRadius, y: 0, scaleY: 1, duration: 0.28, ease: 'back.out(1.25)' },
            0
          ).to(el, { height: targetH, duration: 0.36, ease: 'back.out(1.2)' }, 0.085)
        }
        rt.shellTween = tl
      } else {
        lockStartShellEnvelope()
        const tl = gsap.timeline({
          paused: true,
          onComplete: () => {
            rt.shellTween = null
            optRef.current.setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: 0.2, ease: 'power2.inOut' }, 0).to(
          el,
          { width: targetW, borderRadius: targetRadius, duration: 0.23, ease: 'power2.inOut' },
          0.04
        )
        rt.shellTween = tl
        scheduleShellTweenPlay(tl)
      }
      return
    }

    const stage = o.expanded
      ? o.isDirectJumpActive()
        ? 'direct-jump'
        : 'expand'
      : o.activePulseBanner
        ? 'pulse'
        : 'collapse'
    const threeStageSpec = resolveThreeStageSpring(o.motionMode, stage, o.motionReduced)
    const pageMorphing = rt.pageMorphActive && o.expanded && !expandToggled
    const smoothFloatingCollapse =
      !o.expanded && !o.activePulseBanner && expandToggled && !o.motionReduced && o.motionMode !== 'flicker'
    const spec = pageMorphing
      ? pageMorphSpec(el.getBoundingClientRect().height, o.visibleHeight)
      : o.pageSwitching && o.expanded
        ? o.shellTransition
        : smoothFloatingCollapse
          ? { duration: Math.max(0.2, threeStageSpec.duration), ease: 'power2.inOut' }
          : { duration: threeStageSpec.duration, ease: threeStageSpec.ease }
    if (smoothFloatingCollapse) {
      lockStartShellEnvelope()
    }
    const nextTween = gsap.to(el, {
      width: targetW,
      height: targetH,
      borderRadius: targetRadius,
      y: 0,
      scaleY: 1,
      paused: smoothFloatingCollapse,
      duration: Math.max(0.001, spec.duration),
      ease: spec.ease,
      onComplete: () => {
        rt.shellTween = null
        optRef.current.setDirectJumpActive(false)
        clearPanelTransform()
        onShellAnimationComplete()
      }
    })
    rt.shellTween = nextTween
    if (smoothFloatingCollapse) {
      scheduleShellTweenPlay(nextTween)
    }
  }, [
    applyShellImmediate,
    cancelPageMorph,
    killShellTween,
    onShellAnimationComplete,
    scheduleShellTweenPlay,
    setSplitCardVisible,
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
        rt.queued = { width: w, height: h, regions: [{ x: 0, y: 0, width: w, height: h, radius: 0 }] }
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
          rt.expandStageFrameB = requestAnimationFrame(() => {
            rt.expandStageFrameB = 0
            if (gen !== rt.expandStageGen || rt.disposed) return
            const cur = optRef.current
            if (cur.isHoverExpanding() && !cur.hovering) {
              cur.setHoverExpanding(false)
              rt.expandStaging = false
              cur.expand(false)
              runShellResize()
              return
            }
            cur.setHoverExpanding(false)
            rt.expandStaging = false
            rt.queued = { width: w, height: h, regions: [{ x: 0, y: 0, width: w, height: h, radius: 0 }] }
            void sendGeometry()
            runShellResize()
          })
        })
      })
    },
    [computeLockedPanelRegion, killShellTween, runShellResize, sendGeometry]
  )

  const reserveGeometry = useCallback(
    (prevWidth?: number, prevHeight?: number, prevExpanded?: boolean): void => {
      const o = optRef.current
      const rt = rtRef.current
      clearTimeout(rt.geometryTimer)
      cancelExpandStaging()
      const target = o.bounds
      const wasExpanded = prevExpanded === true
      if (o.expanded) {
        o.setClosingFromExpanded(false)
        rt.pendingMailClose = false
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
        o.setViewportSize(o.computeDesktopStageSize(target, o.viewportSize.height, o.viewportSize.width))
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

  // Drop-zone morph / geometryMoving -> queueGeometry
  useEffect(() => {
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
    o.setViewportSize(o.computeDesktopStageSize(o.bounds, o.viewportSize.height))
    queueGeometry()
  }, [options.expandedOuterWidth, queueGeometry])

  // Avoid fullscreen / anchor / dodge stage min width
  useEffect(() => {
    const [prevAvoid, prevAnchor] = rtRef.current.prevAvoidAnchor
    rtRef.current.prevAvoidAnchor = [avoidFullscreen, options.notchAnchor]
    const resetWatermark = avoidFullscreen !== prevAvoid || options.notchAnchor !== prevAnchor
    const o = optRef.current
    if (!resetWatermark && options.dodgeStageMinWidth <= o.viewportSize.width) return
    const nextStage = o.computeDesktopStageSize(
      o.bounds,
      o.viewportSize.height,
      resetWatermark ? 0 : o.viewportSize.width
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
    rt.splitCardTween?.kill()
    rt.splitCardTween = null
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
    rt.pendingMailClose = false
    rt.pendingOrcaActivityClose = false
    if (!o.expanded) {
      o.setMailSelected(false)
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
    rt.splitCardTween?.kill()
    rt.splitCardTween = null
    o.setGeometryMoving(false)
    rt.geometryShrinking = false
    o.setClosingFromExpanded(false)
    rt.activeMotionEnvelope = null
    rt.pendingDismissReset = false
    rt.pendingMailClose = false
    rt.pendingOrcaActivityClose = false
    if (!o.expanded) {
      o.setMailSelected(false)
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
  }, [options.ocrPanelOpen, ocrStatus, ocrText, options.page, wechatAttention, showAppNames, measureContent, queueGeometry])

  // Page switch morph & pane enter animation
  useEffect(() => {
    const prevPage = rtRef.current.prevPage
    rtRef.current.prevPage = options.page
    if (prevPage === options.page) return
    const o = optRef.current
    const rt = rtRef.current
    if (o.expanded && !o.blockingApproval && !o.viewingOrcaActivity && !o.ocrPanelOpen && !o.viewingMail) {
      beginPageMorph()
    } else {
      measureContent()
    }
    rt.paneTween?.kill()
    rt.paneTween = null
    if (!o.expanded || o.blockingApproval || o.viewingOrcaActivity || o.ocrPanelOpen || o.viewingMail) return
    if (!prevPage || o.motionReduced || !o.paneInitial) return
    const target = o.ordinaryPaneElRef.current?.firstElementChild as HTMLElement | null
    if (!target) return
    const toVars: gsap.TweenVars = {
      opacity: 1,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      duration: Math.max(0.001, Math.min(0.32, o.paneTransition.duration)),
      ease: o.paneTransition.ease,
      clearProps: 'transform,opacity,filter',
      onComplete: () => {
        rt.paneTween = null
        measureContent()
      }
    }
    if (o.paneInitial.filter) toVars.filter = 'blur(0px)'
    rt.paneTween = gsap.fromTo(target, o.paneInitial, toVars)
  }, [options.page, beginPageMorph, measureContent])

  // Shell dimensions / expanded -> runShellResize
  useEffect(() => {
    runShellResize()
  }, [options.topShellWidth, options.topShellHeight, options.splitCardWidth, options.splitCardHeight, options.expanded, runShellResize])

  // Floating corner radius sync when resting
  useEffect(() => {
    const o = optRef.current
    if (!rtRef.current.shellTween && o.panelRef.current && o.isFloating) {
      gsap.set(o.panelRef.current, { borderRadius: `${options.cornerRadius}px` })
    }
  }, [options.cornerRadius])

  // Capsule top text fade
  useEffect(() => {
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
      delay: spec.delay ?? 0,
      ease: spec.ease,
      ...(hide ? {} : { clearProps: CLEAR_RESTING_LAYER_PROPS })
    })
  }, [options.expanded, options.isNoticeStatus, options.isSplit, !!options.blockingApproval])

  // Expanded chrome / rail / content reveal & hide
  useEffect(() => {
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
    const spec = o.contentRevealTransition
    const hidden = o.contentHiddenPose

    if (o.motionReduced) {
      if (ch) {
        if (open) clearRestingLayerProps(ch, 1)
        else gsap.set(ch, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
      if (co) {
        if (open || o.isSplit) clearRestingLayerProps(co, 1)
        else gsap.set(co, hidden)
      }
      if (railEl) railEl.style.opacity = open || o.isSplit ? '' : '0'
      return
    }

    if (o.isSplit) {
      if (open) {
        if (ch) {
          rt.chromeTween = gsap.to(ch, {
            opacity: 1,
            y: 0,
            scaleX: 1,
            scaleY: 1,
            duration: Math.max(0.001, Math.min(0.2, spec.duration)),
            delay: 0.04,
            ease: spec.ease,
            clearProps: CLEAR_RESTING_LAYER_PROPS,
            onComplete: () => {
              rt.chromeTween = null
            }
          })
        }
        if (co) {
          clearRestingLayerProps(co, 1)
          const tiles = co.querySelectorAll<HTMLElement>('.app-tile, .categories button')
          if (tiles.length && tiles.length <= 28 && o.motionMode !== 'flicker') {
            rt.contentTween = gsap.fromTo(
              tiles,
              { y: 5, scale: 0.97 },
              {
                y: 0,
                scale: 1,
                duration: 0.18,
                stagger: 0.008,
                delay: 0.04,
                ease: spec.ease,
                clearProps: 'transform,translate,x,y,scale,scaleX,scaleY',
                onComplete: () => {
                  rt.contentTween = null
                }
              }
            )
          }
        }
        if (railEl) {
          railEl.style.opacity = ''
          railEl.style.filter = ''
        }
      } else if (ch) {
        if (o.motionMode === 'flicker') {
          gsap.set(ch, { opacity: 0, y: -3, scaleX: 0.98, scaleY: 0.98 })
        } else {
          rt.chromeTween = gsap.to(ch, {
            opacity: 0,
            y: -3,
            scaleX: 0.98,
            scaleY: 0.98,
            duration: Math.max(0.001, Math.min(0.09, spec.duration * 0.75)),
            delay: 0.02,
            ease: 'power2.out',
            onComplete: () => {
              rt.chromeTween = null
            }
          })
        }
      }
      return
    }

    if (open) {
      const tl = gsap.timeline({
        onComplete: () => {
          rt.contentTween = null
          clearContentTileProps(co)
        }
      })
      const useRevealBlur = (o.isNotch && o.motionMode !== 'flicker') || o.motionPreset.contentBlurPx > 0
      const revealBlur = o.isNotch && o.motionMode !== 'flicker' ? 'blur(2.5px)' : hidden.filter
      if (ch) {
        tl.to(
          ch,
          {
            opacity: 1,
            y: 0,
            scaleX: 1,
            scaleY: 1,
            duration: Math.max(0.001, spec.duration),
            delay: spec.delay ?? 0,
            ease: spec.ease,
            clearProps: CLEAR_RESTING_LAYER_PROPS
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
            ease: spec.ease,
            clearProps: 'opacity,filter'
          },
          0
        )
      }
      if (co) {
        if (useRevealBlur && revealBlur) gsap.set(co, { filter: revealBlur })
        const revealVars: gsap.TweenVars = {
          opacity: 1,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          duration: Math.max(0.001, spec.duration),
          delay: (spec.delay ?? 0) + (o.isNotch ? 0.025 : 0),
          ease: spec.ease,
          clearProps: CLEAR_RESTING_LAYER_PROPS
        }
        if (useRevealBlur) revealVars.filter = 'blur(0px)'
        tl.to(co, revealVars, 0.02)
        const tiles = co.querySelectorAll<HTMLElement>('.app-tile, .categories button')
        if (tiles.length && tiles.length <= 28 && o.motionMode !== 'flicker') {
          tl.fromTo(
            tiles,
            { y: 5, scale: 0.97 },
            {
              y: 0,
              scale: 1,
              duration: 0.18,
              stagger: 0.008,
              ease: spec.ease,
              clearProps: 'transform,translate,x,y,scale,scaleX,scaleY'
            },
            (spec.delay ?? 0) + 0.02
          )
        }
      }
      rt.contentTween = tl as unknown as gsap.core.Tween
      return
    }

    if (ch) {
      rt.chromeTween = gsap.to(ch, {
        opacity: 0,
        y: -4,
        scaleX: 0.98,
        scaleY: 0.98,
        duration: Math.max(0.001, spec.duration * 0.72),
        ease: 'power2.out',
        onComplete: () => {
          rt.chromeTween = null
        }
      })
    }
    if (railEl) {
      gsap.to(railEl, { opacity: 0, duration: Math.max(0.001, spec.duration * 0.72), ease: 'power2.out' })
    }
    if (co) {
      const hideVars: gsap.TweenVars = {
        opacity: 0,
        y: -8,
        scaleX: 0.97,
        scaleY: 0.97,
        duration: Math.max(0.001, spec.duration * 0.85),
        ease: 'power2.out',
        onComplete: () => {
          rt.contentTween = null
        }
      }
      if (hidden.filter) hideVars.filter = hidden.filter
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
      if (next) rt.navFlipTween = animateFlipFromState(prevState, next, o.pillTransition, { absolute: true })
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
    options.viewingMail,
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
      if (rt.measureFrame || rt.disposed) return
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
      rt.splitCardTween?.kill()
      rt.capsuleTween?.kill()
      rt.chromeTween?.kill()
      rt.contentTween?.kill()
      rt.paneTween?.kill()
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
        gsap.set(nextEl, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
      queueMicrotask(() => {
        measureContent()
        queueGeometry()
      })
    }
  })

  return useMemo(
    () => ({
      splitCardVisible,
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
      get pendingMailClose(): boolean {
        return rtRef.current.pendingMailClose
      },
      set pendingMailClose(value: boolean) {
        rtRef.current.pendingMailClose = value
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
      measureContent,
      runShellResize
    }),
    [
      applyShellImmediate,
      cancelExpandStaging,
      dismissSurfaceEl,
      measureContent,
      queueGeometry,
      reserveGeometry,
      runShellResize,
      sendGeometry,
      settleGeometry,
      splitCardVisible,
      syncDismissTransform
    ]
  )
}
