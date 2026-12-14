import { nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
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
import { state } from '@/store'
import { clampDodgedRegionX, computeDodgeReturnEnvelope, type LogicalRect } from '../cursorDodge'
import {
  advanceMotionEnvelope,
  resolveThreeStageSpring,
  shouldBypassShellMotion,
  type MotionEnvelope
} from '../motionEnvelope'
import type { IslandVariant } from '../motion/LiquidSkin.vue'
import type { NotchAnchor } from '../notchPath'
import type { CapsuleStatusView } from './useCapsuleTelemetry'
import { CLEAR_RESTING_LAYER_PROPS, SPLIT_GAP } from './useIslandLayout'
import { shouldHideCapsuleTopText } from '../capsuleLayoutRules'
import { createCrystalMenuGrowController } from '@/lib/liquidGlass/crystalMenuGrow'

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
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛外层视口元素。 */
  viewport: Ref<HTMLElement | null>
  /** 灵动岛命中区根元素。 */
  element: Ref<HTMLElement | null>
  /** 主外壳面板元素。 */
  panel: Ref<HTMLElement | null>
  /** 顶壳容器元素（split 母舰顶栏）。 */
  topShellEl: Ref<HTMLElement | null>
  /** 底卡容器元素（split 悬浮卡片）。 */
  cardShellEl: Ref<HTMLElement | null>
  /** 微信提醒条元素。 */
  attentionEl: Ref<HTMLElement | null>
  /** 胶囊主文案元素。 */
  capsuleTextEl: Ref<HTMLElement | null>
  /** 胶囊状态文字元素（用于乱码动效）。 */
  capsuleStatusLabelEl: Ref<HTMLElement | null>
  /** 一键验证码文字元素（用于乱码动效）。 */
  quickCodeTextEl: Ref<HTMLElement | null>
  /** 展开态顶栏包裹元素。 */
  chrome: Ref<HTMLElement | null>
  /** 展开态正文包裹元素。 */
  content: Ref<HTMLElement | null>
  /** 常规功能页容器元素。 */
  ordinaryPaneEl: Ref<HTMLElement | null>
  /** 顶栏模式导航容器元素。 */
  modeNav: Ref<HTMLElement | null>
  /** 应用网格容器元素。 */
  appGridEl: Ref<HTMLElement | null>
  /** 是否处于流晶（crystal）主题。 */
  isCrystal?: ComputedRef<boolean>
  /** 流晶贴顶分层（split）是否启用官网 GlassSelect stretch 缩颈拉断物理。 */
  crystalSplitStretchActive?: ComputedRef<boolean>
  /** 流晶一体形态（floating / notch）单弹簧倾泻每帧同步回调，用于零滞后驱动 WebGL2 玻璃卡重绘。 */
  onCrystalGrowFrame?: () => void
  /** 当前外壳主题变体。 */
  variant: Ref<IslandVariant>
  /** 当前外壳形态。 */
  islandShape: ComputedRef<IslandShape>
  /** 当前导航形态（dock / dual / rail）。 */
  islandNavLayout: ComputedRef<IslandNavLayout>
  /** 是否为悬浮形态。 */
  isFloating: ComputedRef<boolean>
  /** 是否为贴顶一体刘海形态。 */
  isNotch: ComputedRef<boolean>
  /** 是否为贴顶分层形态。 */
  isSplit: ComputedRef<boolean>
  /** 是否为贴顶形态（notch / split）。 */
  isDockedTop: ComputedRef<boolean>
  /** 当前停靠锚点。 */
  notchAnchor: ComputedRef<NotchAnchor>
  /** 当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 当前是否处于细线态。 */
  tucked: ComputedRef<boolean>
  /** 当前是否处于拖拽靠近张口投放舱态（收起态专用）。 */
  dropZoneMorphActive?: ComputedRef<boolean>
  /** 当前是否处于全屏抑制态。 */
  suppressed: ComputedRef<boolean>
  /** 当前是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 系统减弱动效开关。 */
  reducedMotion: Ref<boolean>
  /** 动效档位。 */
  motionMode: ComputedRef<MotionMode>
  /** 合并后的动效预设。 */
  motionPreset: ComputedRef<MotionPreset>
  /** 展开时长（ms）。 */
  expandMs: ComputedRef<number>
  /** 收起时长（ms）。 */
  collapseMs: ComputedRef<number>
  /** 外壳过渡规格。 */
  shellTransition: ComputedRef<GsapTransitionSpec>
  /** 胶囊滑块过渡规格。 */
  pillTransition: ComputedRef<GsapTransitionSpec>
  /** 页面切换过渡规格。 */
  paneTransition: ComputedRef<GsapTransitionSpec>
  /** 正文显隐过渡规格。 */
  contentRevealTransition: ComputedRef<GsapTransitionSpec>
  /** 正文隐藏初始姿态。 */
  contentHiddenPose: ComputedRef<{ opacity: number; y: number; scaleX: number; scaleY: number; filter?: string }>
  /** 常规页切换入场姿态。 */
  paneInitial: ComputedRef<false | { opacity: number; x: number; y: number; scaleX: number; scaleY: number; filter?: string }>
  /** 胶囊文案过渡规格。 */
  capsuleTextTransition: ComputedRef<GsapTransitionSpec>
  /** 几何过渡进行中标记。 */
  geometryMoving: Ref<boolean>
  /** 展开→收起过渡进行中标记。 */
  closingFromExpanded: Ref<boolean>
  /** 切页动画进行中标记。 */
  pageSwitching: Ref<boolean>
  /** 获取切页持续时长（ms）。 */
  pageSwitchDuration: () => number
  /** 顶壳宽度。 */
  topShellWidth: ComputedRef<number>
  /** 顶壳高度。 */
  topShellHeight: ComputedRef<number>
  /** split 卡片宽度。 */
  splitCardWidth: ComputedRef<number>
  /** split 卡片高度。 */
  splitCardHeight: ComputedRef<number>
  /** 外壳可见高度。 */
  visibleHeight: ComputedRef<number>
  /** 外壳圆角半径。 */
  cornerRadius: ComputedRef<number>
  /** 贴顶耳翼几何尺寸。 */
  topEarMetrics: ComputedRef<{ earLeft: number; earRight: number; earHeight: number; bottomCorner: number }>
  /** 展开态最大外宽。 */
  expandedOuterWidth: ComputedRef<number>
  /** 当前外壳包围盒目标尺寸。 */
  bounds: ComputedRef<{ width: number; height: number }>
  /** 桌面端稳态定帧窗口尺寸计算函数。 */
  computeDesktopStageSize: (target: { width: number; height: number }, currentHeight?: number, currentWidth?: number) => { width: number; height: number }
  /** 桌面舞台尺寸 ref。 */
  viewportSize: Ref<{ width: number; height: number }>
  /** 测量的正文高度。 */
  contentHeight: Ref<number>
  /** 测量的顶栏高度。 */
  chromeHeight: Ref<number>
  /** 测量的微信提醒条高度。 */
  attentionHeight: Ref<number>
  /** 当前功能页。 */
  page: ComputedRef<typeof state.ui.islandPage>
  /** 阻塞直答/审批项。 */
  blockingApproval: ComputedRef<unknown>
  /** 正在查看邮件视图。 */
  viewingMail: ComputedRef<boolean>
  /** 邮件面板开关。 */
  mailSelected: Ref<boolean>
  /** 正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** Orca 动态开关。 */
  orcaActivityOpen: Ref<boolean>
  /** 正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: ComputedRef<boolean>
  /** 是否进入顶栏紧凑图标模式。 */
  compactModeNavLabels: ComputedRef<boolean>
  /** 胶囊是否为提醒态。 */
  isNoticeStatus: ComputedRef<boolean>
  /** 活跃通知脉冲横幅。 */
  activePulseBanner: ComputedRef<unknown>
  /** 是否显示收起态一键验证码浮钮。 */
  showQuickCode: ComputedRef<boolean>
  /** 最新邮件验证码对象。 */
  quickMailCode: ComputedRef<MailNotice | null>
  /** 胶囊状态对象。 */
  capsuleStatus: ComputedRef<CapsuleStatusView>
  /** 过滤后的应用列表。 */
  filteredApps: ComputedRef<HubApp[]>
  /** 当前鼠标是否悬停。 */
  hovering: Ref<boolean>
  /** 避让舞台最小宽度。 */
  dodgeStageMinWidth: ComputedRef<number>
  /** 避让有效偏移量。 */
  effectiveDodgeOffsetPx: ComputedRef<number>
  /** 避让视觉过渡标记。 */
  dodgeVisualActive: Ref<boolean>
  /** 避让滑出过渡标记。 */
  dodgeSlidingOut: Ref<boolean>
  /** 收起态胶囊未偏移基准矩形。 */
  capsuleBaseRect: ComputedRef<LogicalRect>
  /** 读取最近一次非零避让偏移量。 */
  getLastDodgeOffsetPx: () => number
  /** 窗口拖动复位回调（预览态锚点切换时调用）。 */
  resetWindowDrag: () => void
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
  /** 查询右键菜单是否打开（收起态或矮面板弹出右键菜单引起外壳保底扩容时立即同步到位，杜绝过渡期菜单被 overflow:hidden 裁切）。 */
  isContextMenuOpen?: () => boolean
  /** 四维日常生命感：左右液态分裂小圆岛 DOM 引用，精准纳入 Win32 HRGN 绝不裁切。 */
  leftSatEl?: Ref<HTMLElement | null>
  rightSatEl?: Ref<HTMLElement | null>
}

/**
 * 灵动岛桌面 Win32 HRGN 区域计算、防死锁队列上报（queueGeometry / sendGeometry）、
 * 两阶段无黑影扩容、外壳稳态层清理（applyShellImmediate / settleGeometry / reserveGeometry）
 * 与 GSAP 外壳/正文/滑块动画编排。
 */
export function useIslandGeometry(options: UseIslandGeometryOptions) {
  const {
    isDesktop,
    viewport,
    element,
    panel,
    topShellEl,
    cardShellEl,
    attentionEl,
    capsuleTextEl,
    capsuleStatusLabelEl,
    quickCodeTextEl,
    chrome,
    content,
    ordinaryPaneEl,
    modeNav,
    appGridEl,
    isCrystal,
    crystalSplitStretchActive,
    onCrystalGrowFrame,
    variant,
    islandShape,
    islandNavLayout,
    isFloating,
    isNotch,
    isSplit,
    isDockedTop,
    notchAnchor,
    expanded,
    tucked,
    dropZoneMorphActive,
    suppressed,
    motionReduced,
    reducedMotion,
    motionMode,
    motionPreset,
    expandMs,
    collapseMs,
    shellTransition,
    pillTransition,
    paneTransition,
    contentRevealTransition,
    contentHiddenPose,
    paneInitial,
    capsuleTextTransition,
    geometryMoving,
    closingFromExpanded,
    pageSwitching,
    pageSwitchDuration,
    topShellWidth,
    topShellHeight,
    splitCardWidth,
    splitCardHeight,
    visibleHeight,
    cornerRadius,
    topEarMetrics,
    expandedOuterWidth,
    bounds,
    computeDesktopStageSize,
    viewportSize,
    contentHeight,
    chromeHeight,
    attentionHeight,
    page,
    blockingApproval,
    viewingMail,
    mailSelected,
    viewingOrcaActivity,
    orcaActivityOpen,
    ocrPanelOpen,
    compactModeNavLabels,
    isNoticeStatus,
    activePulseBanner,
    showQuickCode,
    quickMailCode,
    capsuleStatus,
    filteredApps,
    hovering,
    dodgeStageMinWidth,
    effectiveDodgeOffsetPx,
    dodgeVisualActive,
    dodgeSlidingOut,
    capsuleBaseRect,
    getLastDodgeOffsetPx,
    resetWindowDrag,
    isHoverExpanding,
    setHoverExpanding,
    isDirectJumpActive,
    setDirectJumpActive,
    expand,
    resetDismissStateAfterMotion,
    clearDismissVisual,
    isContextMenuOpen,
    leftSatEl,
    rightSatEl
  } = options

  /** split 模式闭合动画期间保持悬浮卡片可见，待滑回母舰下方后再隐藏。 */
  const splitCardVisible = ref(false)
  const dismissProxy = { y: 0, scaleY: 1 }
  let dismissSession: DismissDragSession | undefined

  /** 桌面端两阶段无闪黑扩容标志：窗口已扩容但 HRGN 暂锁在旧面板轮廓内，待 WebView2 提交透明新帧后再放开。 */
  let expandStaging = false
  let expandStageGen = 0
  let expandStageFrameA = 0
  let expandStageFrameB = 0
  /** 标记当前几何动画处于收缩方向：桌面定帧窗口下直接复用展开态 HRGN，收缩启动零 Win32 调用。 */
  let geometryShrinking = false
  /** 运动期单调不缩包络：在 geometryMoving 期间只增不减，杜绝矮 HRGN 腰斩尚未收完的展开面板。 */
  let activeMotionEnvelope: MotionEnvelope | null = null
  /** 收缩期间推迟到 settleGeometry 再执行的收尾清理标记。 */
  let pendingDismissReset = false
  let pendingMailClose = false
  let pendingOrcaActivityClose = false

  let shellTween: gsap.core.Tween | gsap.core.Timeline | null = null
  let pendingShellPlayRaf = 0

  function cancelPendingShellPlay(): void {
    if (pendingShellPlayRaf) {
      cancelAnimationFrame(pendingShellPlayRaf)
      pendingShellPlayRaf = 0
    }
  }

  function killShellTween(): void {
    cancelPendingShellPlay()
    shellTween?.kill()
    shellTween = null
  }

  /** 将收起外壳补间对齐到下一渲染帧从 progress=0 起步，防止 GSAP 把 DOM 提交耗时计入首帧进度造成掉高跳变。 */
  function scheduleShellTweenPlay(tween: gsap.core.Tween | gsap.core.Timeline): void {
    cancelPendingShellPlay()
    if (typeof requestAnimationFrame !== 'function') {
      tween.play(0)
      return
    }
    pendingShellPlayRaf = requestAnimationFrame(() => {
      pendingShellPlayRaf = 0
      if (!disposed && shellTween === tween) {
        tween.play(0)
      }
    })
  }
  let splitCardTween: gsap.core.Tween | gsap.core.Timeline | null = null
  let capsuleTween: gsap.core.Tween | null = null
  let chromeTween: gsap.core.Tween | null = null
  let contentTween: gsap.core.Tween | null = null
  let paneTween: gsap.core.Tween | null = null
  let navFlipTween: gsap.core.Timeline | null = null
  /** 流晶一体形态（floating / notch）官网 GlassMenu(grow) 单轮廓单弹簧控制器。 */
  const crystalMenuGrow = createCrystalMenuGrowController()
  let lastShellExpanded = expanded.value
  const lastCollapsedShell = { width: 168, height: 32, radius: 16 }
  const lastExpandedShell = { width: 504, height: 310, radius: 14 }

  /** 获取当前挂载的左侧竖轨元素（rail 导航形态），便于展开/收起同步显隐与清理。 */
  function getRailEl(): HTMLElement | null {
    return panel.value?.querySelector<HTMLElement>('.mode-nav.is-rail') ?? null
  }

  /** 清理内容区磁贴与分类按钮可能因中断而残留的内联透明度/变换，杜绝图标永久隐身。 */
  function clearContentTileProps(root?: HTMLElement | null): void {
    const host = root ?? content.value
    if (!host) return
    const tiles = host.querySelectorAll<HTMLElement>('.app-tile, .categories button')
    if (tiles.length) {
      gsap.killTweensOf(tiles)
      gsap.set(tiles, { clearProps: 'transform,opacity,translate,rotate,scale' })
    }
  }

  /** 清理 `.expanded-content` 上可能残留的内联显隐样式（如 split 缩颈中断或跨形态切换）。 */
  function clearExpandedContentInline(): void {
    const inner = cardShellEl.value?.querySelector<HTMLElement>('.expanded-content')
    if (!inner) return
    inner.style.opacity = ''
    inner.style.transform = ''
    inner.style.filter = ''
  }

  /** 将顶栏、左轨、正文与胶囊文本立即收敛到与当前 `expanded` 状态一致的稳态可见性。 */
  function syncRestingVisibilityForCurrentState(): void {
    clearExpandedContentInline()
    clearContentTileProps(content.value)
    const railEl = getRailEl()
    if (capsuleTextEl.value) {
      const hide = shouldHideCapsuleTopText(expanded.value)
      if (hide) gsap.set(capsuleTextEl.value, { opacity: 0, y: -3, scale: 0.96, clearProps: 'filter' })
      else {
        clearRestingLayerProps(capsuleTextEl.value, 1)
        capsuleTextEl.value.style.filter = ''
      }
    }
    if (chrome.value) {
      if (expanded.value) {
        clearRestingLayerProps(chrome.value, 1)
        chrome.value.style.filter = ''
      } else {
        gsap.set(chrome.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(chrome.value, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
    }
    if (content.value) {
      if (expanded.value || isSplit.value) {
        clearRestingLayerProps(content.value, 1)
        content.value.style.filter = ''
      } else {
        gsap.set(content.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(content.value, contentHiddenPose.value)
      }
    }
    if (railEl) {
      if (expanded.value || isSplit.value) {
        railEl.style.opacity = ''
        railEl.style.filter = ''
      } else {
        railEl.style.opacity = '0'
        railEl.style.filter = ''
      }
    }
  }

  let geometryTimer: ReturnType<typeof setTimeout> | undefined
  let observer: ResizeObserver | undefined
  let contentObserver: ResizeObserver | undefined
  let frame = 0
  let measureFrame = 0
  let sending = false
  let sendingPromise: Promise<void> | null = null
  let disposed = false
  let queued: { width: number; height: number; regions: BarRegion[] } | undefined
  let sent = ''

  function dismissSurfaceEl(): HTMLElement | null {
    return isSplit.value ? cardShellEl.value : panel.value
  }

  function syncDismissTransform(): void {
    const surface = dismissSurfaceEl()
    if (!surface) return
    if (Math.abs(dismissProxy.y) <= 0.05 && Math.abs(dismissProxy.scaleY - 1) <= 0.001) {
      gsap.set(surface, { clearProps: 'transform,translate,x,y,scale,scaleX,scaleY' })
      return
    }
    gsap.set(surface, { y: dismissProxy.y, scaleY: dismissProxy.scaleY })
  }

  function cancelExpandStaging(): void {
    expandStageGen++
    expandStaging = false
    if (expandStageFrameA) {
      cancelAnimationFrame(expandStageFrameA)
      expandStageFrameA = 0
    }
    if (expandStageFrameB) {
      cancelAnimationFrame(expandStageFrameB)
      expandStageFrameB = 0
    }
  }

  /** 立即同步当前形态（floating / notch / split）外壳与卡片内联几何样式，清除跨形态残留属性。 */
  function applyShellImmediate(): void {
    const rootPanel = panel.value
    const topEl = topShellEl.value
    const cardEl = cardShellEl.value
    if (isSplit.value) {
      if (rootPanel) gsap.set(rootPanel, { clearProps: `width,height,borderRadius,${CLEAR_RESTING_LAYER_PROPS}` })
      if (topEl) {
        gsap.set(topEl, {
          width: `${topShellWidth.value}px`,
          height: `${topShellHeight.value}px`,
          clearProps: `borderRadius,${CLEAR_RESTING_LAYER_PROPS}`
        })
      }
      splitCardVisible.value = expanded.value
      if (cardEl) {
        if (expanded.value) {
          clearRestingLayerProps(cardEl, 1)
          gsap.set(cardEl, {
            width: `${splitCardWidth.value}px`,
            height: `${splitCardHeight.value}px`
          })
        } else {
          gsap.set(cardEl, {
            clearProps: 'filter,willChange',
            width: `${splitCardWidth.value}px`,
            height: `${splitCardHeight.value}px`,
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

    splitCardVisible.value = false
    if (topEl) gsap.set(topEl, { clearProps: `width,height,borderRadius,${CLEAR_RESTING_LAYER_PROPS}` })
    if (cardEl) gsap.set(cardEl, { clearProps: `width,height,opacity,${CLEAR_RESTING_LAYER_PROPS}` })
    if (rootPanel) {
      if (!dismissSession && Math.abs(dismissProxy.y) <= 0.05 && Math.abs(dismissProxy.scaleY - 1) <= 0.001) {
        clearRestingLayerProps(rootPanel)
      }
      gsap.set(rootPanel, {
        width: `${topShellWidth.value}px`,
        height: `${visibleHeight.value}px`,
        borderRadius: isNotch.value ? '0px' : `${cornerRadius.value}px`
      })
    }
  }

  function measureLiveShellEnvelope(): { width: number; height: number } {
    if (isSplit.value) {
      const topW = topShellEl.value?.offsetWidth ?? 0
      const topH = topShellEl.value?.offsetHeight ?? 0
      const cardW = splitCardVisible.value ? (cardShellEl.value?.offsetWidth ?? 0) : 0
      const cardH = splitCardVisible.value ? (cardShellEl.value?.offsetHeight ?? 0) : 0
      return {
        width: Math.max(topW, cardW),
        height: topH + (cardH > 0 ? SPLIT_GAP + cardH : 0)
      }
    }
    return {
      width: panel.value?.offsetWidth ?? 0,
      height: panel.value?.offsetHeight ?? 0
    }
  }

  function settleGeometry(): void {
    clearTimeout(geometryTimer)
    geometryTimer = undefined
    const wasStaging = expandStaging
    const wasCrystalGrowing = crystalMenuGrow.isActive()
    cancelExpandStaging()
    crystalMenuGrow.stop()
    geometryShrinking = false
    closingFromExpanded.value = false
    activeMotionEnvelope = null
    // 若两阶段扩容被打断或定时器兜底触发，确保外壳尺寸与最新目标严丝合缝后再测量 HRGN。
    if ((wasStaging || wasCrystalGrowing || (!shellTween && !splitCardTween)) && panel.value) {
      killShellTween()
      splitCardTween?.kill()
      splitCardTween = null
      applyShellImmediate()
    }
    if (wasCrystalGrowing) {
      syncRestingVisibilityForCurrentState()
    }
    const hasStaleDismissOffset = Math.abs(dismissProxy.y) > 0.05 || Math.abs(dismissProxy.scaleY - 1) > 0.001
    if ((pendingDismissReset || (expanded.value && hasStaleDismissOffset)) && !dismissSession) {
      pendingDismissReset = false
      resetDismissStateAfterMotion()
    }
    if (expanded.value && !dismissSession) {
      // 动画结算兜底：确保展开稳态下卡片与内容容器完全退出 GPU 离屏合成层，保持像素级文字与图片锐利度。
      clearExpandedContentInline()
      if (isSplit.value && !shellTween && !splitCardTween && cardShellEl.value) {
        clearRestingLayerProps(cardShellEl.value, 1)
      } else if (!isSplit.value && !shellTween && panel.value && Math.abs(dismissProxy.y) <= 0.05 && Math.abs(dismissProxy.scaleY - 1) <= 0.001) {
        clearRestingLayerProps(panel.value)
      }
      if (!contentTween && content.value) {
        clearRestingLayerProps(content.value, 1)
        clearContentTileProps(content.value)
      }
      if (!chromeTween && chrome.value) clearRestingLayerProps(chrome.value, 1)
      const railEl = getRailEl()
      if (railEl) {
        railEl.style.opacity = ''
        railEl.style.filter = ''
      }
    }
    if (pendingMailClose) {
      pendingMailClose = false
      if (!expanded.value) {
        mailSelected.value = false
      }
    }
    if (pendingOrcaActivityClose) {
      pendingOrcaActivityClose = false
      if (!expanded.value) {
        orcaActivityOpen.value = false
      }
    }
    viewportSize.value = isDesktop
      ? computeDesktopStageSize(bounds.value, viewportSize.value.height, viewportSize.value.width)
      : { ...bounds.value }
    geometryMoving.value = false
    setDirectJumpActive(false)
    queueGeometry()
  }

  function reserveGeometry(prevWidth?: number, prevHeight?: number, prevExpanded?: boolean): void {
    clearTimeout(geometryTimer)
    cancelExpandStaging()
    const target = bounds.value
    const wasExpanded = prevExpanded === true
    if (expanded.value) {
      closingFromExpanded.value = false
      pendingMailClose = false
      pendingOrcaActivityClose = false
      if (!dismissSession && (pendingDismissReset || Math.abs(dismissProxy.y) > 0.05 || Math.abs(dismissProxy.scaleY - 1) > 0.001)) {
        pendingDismissReset = false
        resetDismissStateAfterMotion()
      }
    } else if (wasExpanded) {
      closingFromExpanded.value = true
    }
    const bypass = shouldBypassShellMotion({
      isDesktop,
      tucked: tucked.value,
      reducedMotion: state.ui.islandReducedMotion || reducedMotion.value,
      wasExpanded,
      expanded: expanded.value,
      closingFromExpanded: closingFromExpanded.value
    })
    if (bypass) {
      geometryMoving.value = false
      geometryShrinking = false
      closingFromExpanded.value = false
      activeMotionEnvelope = null
      viewportSize.value = isDesktop
        ? computeDesktopStageSize(target, viewportSize.value.height, viewportSize.value.width)
        : { ...target }
      queueGeometry()
      return
    }
    const headroom = expanded.value && !pageSwitching.value && !pageMorphActive ? motionPreset.value.bounceHeadroom : 0
    if (isDesktop) {
      const live = measureLiveShellEnvelope()
      const envelopeStep = advanceMotionEnvelope({
        current: activeMotionEnvelope,
        prevWidth,
        prevHeight,
        targetWidth: target.width + headroom,
        targetHeight: target.height + headroom,
        domWidth: live.width,
        domHeight: live.height
      })
      activeMotionEnvelope = envelopeStep.envelope
      const stage = computeDesktopStageSize(
        activeMotionEnvelope,
        viewportSize.value.height,
        viewportSize.value.width
      )
      const stageGrowing = stage.width > viewportSize.value.width || stage.height > viewportSize.value.height
      const isShrinking = !stageGrowing && !envelopeStep.needsExpandRegion
      geometryMoving.value = true
      geometryShrinking = isShrinking
      viewportSize.value = stage
      if (stageGrowing) {
        // 仅在极少数超高面板突破定帧水位时执行两阶段无黑影扩容。
        stageDesktopExpandGeometry(stage.width, stage.height)
      } else if (envelopeStep.needsExpandRegion) {
        // 仅发送单调不缩的运动包络 HRGN：即便收起胶囊更宽或途中增宽，高度仍完整罩住收缩轨迹。
        sendDesktopExpandRegionNow(stage.width, stage.height, activeMotionEnvelope.width, activeMotionEnvelope.height)
      }
      // 收缩方向且未超出当前包络：当前展开态 HRGN 已完全包含收缩轨迹，不触发任何 Win32 调用。
    } else {
      const nextWidth = Math.max(viewportSize.value.width, target.width + headroom)
      const nextHeight = Math.max(viewportSize.value.height, target.height + headroom)
      geometryMoving.value = true
      geometryShrinking = false
      viewportSize.value = { width: nextWidth, height: nextHeight }
    }
    const isCrystalPopupMode = Boolean(
      isCrystal?.value && !tucked.value && !motionReduced.value && motionMode.value !== 'flicker'
    )
    const durationMs = Math.max(
      expanded.value ? expandMs.value : collapseMs.value,
      pageSwitching.value ? pageSwitchDuration() : 0,
      pageMorphActive ? 420 : 0,
      isCrystalPopupMode ? 1050 : 0
    )
    geometryTimer = setTimeout(settleGeometry, durationMs + 180)
  }

  function onShellAnimationComplete(): void {
    if (geometryMoving.value && !dismissSession) settleGeometry()
  }

  /** 将区域裁剪到视口有效范围内，确保传入 Rust SetWindowRgn 永不因浮点越界被拒。 */
  function pushSafeRegion(
    regions: BarRegion[],
    rectW: number,
    rectH: number,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number
  ): void {
    const cx = Math.max(0, Math.min(rectW - 1, Math.round(x)))
    const cy = Math.max(0, Math.min(rectH - 1, Math.round(y)))
    const cw = Math.min(Math.ceil(width), rectW - cx)
    const ch = Math.min(Math.ceil(height), rectH - cy)
    if (cw <= 0 || ch <= 0) return
    const cr = Math.max(0, Math.min(radius, cw / 2, ch / 2))
    regions.push({ x: cx, y: cy, width: cw, height: ch, radius: cr })
  }

  /**
   * 为贴顶形态（notch / split 母舰）生成 2/3 段合并 HRGN：
   * 1. 顶部肩带矩形（radius = 0）：完整罩住左右外扩融合肩部，杜绝圆角裁切耳朵；
   * 2. 主体圆角区域：覆盖肩部内侧至底边，使耳朵下方透明区完整穿透给桌面；
   * 3. 靠左/靠右贴屏停靠时追加贴屏侧无圆角垂直带（radius = 0），补齐贴屏侧 90° 底角。
   */
  function appendNotchRegions(
    regions: BarRegion[],
    box: DOMRect,
    rect: DOMRect,
    rectW: number,
    rectH: number
  ): void {
    const x = Math.max(0, Math.round(box.left - rect.left))
    const y = Math.max(0, Math.round(box.top - rect.top))
    const w = Math.min(Math.ceil(box.width), rectW - x)
    const h = Math.min(Math.ceil(box.height), rectH - y)
    if (w <= 0 || h <= 0) return
    const metrics = topEarMetrics.value
    const earBandH = Math.min(h, Math.max(12, Math.ceil(metrics.earHeight) + 4))
    // 顶带：保证左右融合肩部 0px 裁切
    pushSafeRegion(regions, rectW, rectH, x, y, w, earBandH, 0)
    // 主体：仅保留底角外包圆角，耳朵下方区域彻底点击穿透
    const earL = Math.floor(metrics.earLeft)
    const earR = Math.floor(metrics.earRight)
    const bodyW = Math.max(2, w - earL - earR)
    const bodyR = variant.value === 'mecha' || variant.value === 'pixel'
      ? 4
      : variant.value === 'blueprint'
        ? 2
        : Math.round(metrics.bottomCorner)
    pushSafeRegion(regions, rectW, rectH, x + earL, y, bodyW, h, bodyR)
    // 靠左/靠右贴屏停靠时，贴屏侧底角应保持 90° 平直贴边，追加无圆角矩形带补齐对称 CreateRoundRectRgn 裁去的贴屏侧底角。
    if (bodyR > 0 && notchAnchor.value === 'left') {
      pushSafeRegion(regions, rectW, rectH, x, y, Math.min(bodyW, bodyR + 2), h, 0)
    } else if (bodyR > 0 && notchAnchor.value === 'right') {
      const stripW = Math.min(bodyW, bodyR + 2)
      pushSafeRegion(regions, rectW, rectH, x + w - stripW, y, stripW, h, 0)
    }
  }

  /** 计算当前可见外壳在目标新视口坐标系中的精确贴合区域，用于扩容首帧遮罩未渲染的透明区。 */
  function computeLockedPanelRegion(viewportW: number, viewportH: number): BarRegion | null {
    const surface = isSplit.value ? topShellEl.value : panel.value
    if (!surface) return null
    const box = surface.getBoundingClientRect()
    const w = Math.min(Math.ceil(box.width), Math.ceil(viewportW))
    const h = Math.min(Math.ceil(box.height), Math.ceil(viewportH))
    if (w <= 0 || h <= 0) return null
    const anchor = state.ui.islandAnchor
    const x = anchor === 'left'
      ? 0
      : anchor === 'right'
        ? Math.max(0, Math.round(viewportW - w))
        : Math.max(0, Math.round((viewportW - w) / 2))
    const y = Math.min(suppressed.value || isDockedTop.value ? 0 : 2, Math.max(0, Math.ceil(viewportH) - h))
    const radius = isDockedTop.value
      ? 0
      : Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, w / 2, h / 2)
    return { x, y, width: Math.min(w, Math.ceil(viewportW) - x), height: Math.min(h, Math.ceil(viewportH) - y), radius }
  }

  /**
   * 桌面端两阶段无黑影扩容：
   * 1. 先以旧面板紧贴区域作为 HRGN 扩大原生窗口，外部未提交的新区域被系统完全裁掉；
   * 2. 等待扩容 IPC 落地并经过两帧 rAF，确保 WebView2 透明合成帧就绪后再放开 HRGN 并启动展开动效。
   */
  function stageDesktopExpandGeometry(width: number, height: number): void {
    if (disposed) return
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    const w = Math.ceil(width)
    const h = Math.ceil(height)
    const locked = computeLockedPanelRegion(w, h)
    if (!locked) {
      queued = { width: w, height: h, regions: [{ x: 0, y: 0, width: w, height: h, radius: 0 }] }
      void sendGeometry()
      return
    }
    const gen = ++expandStageGen
    expandStaging = true
    // 先终止旧外壳补间，避免旧动画 onComplete 在两阶段扩容期间提前触发 settleGeometry 打断展开。
    killShellTween()
    queued = { width: w, height: h, regions: [locked] }
    void sendGeometry().then(() => {
      if (gen !== expandStageGen || disposed) return
      expandStageFrameA = requestAnimationFrame(() => {
        expandStageFrameA = 0
        if (gen !== expandStageGen || disposed) return
        expandStageFrameB = requestAnimationFrame(() => {
          expandStageFrameB = 0
          if (gen !== expandStageGen || disposed) return
          if (isHoverExpanding() && !hovering.value) {
            setHoverExpanding(false)
            expandStaging = false
            expand(false)
            // 由 runShellResize 接管平滑收起补间，不再直接 settleGeometry() 走 applyShellImmediate 瞬切。
            runShellResize()
            return
          }
          setHoverExpanding(false)
          expandStaging = false
          queued = { width: w, height: h, regions: [{ x: 0, y: 0, width: w, height: h, radius: 0 }] }
          void sendGeometry()
          runShellResize()
        })
      })
    })
  }

  /** 计算动画扩张期间在定帧窗口内的最小包围盒，只放开动画需要覆盖的区域。 */
  function computeMovingEnvelopeRegion(stageW: number, stageH: number, targetW: number, targetH: number): BarRegion {
    const w = Math.min(Math.ceil(stageW), Math.max(1, Math.ceil(targetW)))
    const h = Math.min(Math.ceil(stageH), Math.max(1, Math.ceil(targetH)))
    const anchor = state.ui.islandAnchor
    const x = anchor === 'left'
      ? 0
      : anchor === 'right'
        ? Math.max(0, Math.ceil(stageW) - w)
        : Math.max(0, Math.round((stageW - w) / 2))
    return { x, y: 0, width: Math.min(w, Math.ceil(stageW) - x), height: h, radius: 0 }
  }

  /** 定帧窗口尺寸不变时，展开瞬间同步放开目标动画包络 HRGN，避免等待 rAF 产生裁切。 */
  function sendDesktopExpandRegionNow(stageW: number, stageH: number, targetW: number, targetH: number): void {
    if (disposed) return
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    const w = Math.ceil(stageW)
    const h = Math.ceil(stageH)
    queued = {
      width: w,
      height: h,
      regions: [computeMovingEnvelopeRegion(w, h, targetW, targetH)]
    }
    void sendGeometry()
  }

  function queueGeometry(): void {
    if (frame || disposed || expandStaging) return
    if (isDesktop && geometryMoving.value && geometryShrinking) return
    frame = requestAnimationFrame(() => {
      frame = 0
      if (expandStaging) return
      if (isDesktop && geometryMoving.value && geometryShrinking) return
      const rect = viewport.value?.getBoundingClientRect()
      if (!rect) return
      const rectW = Math.ceil(rect.width)
      const rectH = Math.ceil(rect.height)
      const regions: BarRegion[] = []
      if (geometryMoving.value) {
        // 运动期内始终使用单调不缩包络，绝不用变窄/变矮后的即时 bounds 提前裁切展开面板。
        const env = activeMotionEnvelope ?? bounds.value
        regions.push(computeMovingEnvelopeRegion(rectW, rectH, env.width, env.height))
      } else if (tucked.value) {
        // 全屏避让细线态：用 HRGN 精准裁切为顶部 140×14 热区，其余透明区域完全穿透给全屏应用。
        const hit = element.value?.getBoundingClientRect()
        if (hit && hit.width > 0 && hit.height > 0) {
          const x = Math.max(0, Math.round(hit.left - rect.left))
          const y = Math.max(0, Math.round(hit.top - rect.top))
          const width = Math.min(Math.ceil(hit.width), rectW - x)
          const height = Math.min(Math.ceil(hit.height), rectH - y)
          if (width > 0 && height > 0) regions.push({ x, y, width, height, radius: 0 })
        }
      } else if (!expanded.value && effectiveDodgeOffsetPx.value !== 0 && !dropZoneMorphActive?.value) {
        // 光标避让滑开态：滑出动画进行中（0..180ms）使用起止水平并集包络防止滑行前半程被 HRGN 硬裁切；
        // 滑开落地后立即收紧为滑开目标位轮廓（纯收缩零闪烁），彻底释放原胶囊位置供底层窗口直接点击。
        const base = capsuleBaseRect.value
        if (dodgeSlidingOut.value) {
          const env = computeDodgeReturnEnvelope(base, rectW, effectiveDodgeOffsetPx.value)
          pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
        } else {
          const targetW = Math.min(rectW, Math.max(1, base.width))
          const targetH = Math.min(rectH, Math.max(1, base.height))
          const targetX = clampDodgedRegionX(base.x, targetW, rectW, effectiveDodgeOffsetPx.value)
          const targetY = Math.max(0, Math.min(Math.max(0, rectH - targetH), base.y))
          if (isNotch.value || isSplit.value) {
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
            const surface = panel.value
            const radius = surface
              ? Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, targetW / 2, targetH / 2)
              : Math.min(cornerRadius.value, targetW / 2, targetH / 2)
            pushSafeRegion(regions, rectW, rectH, targetX, targetY, targetW, targetH, radius)
          }
        }
      } else if (!expanded.value && dodgeVisualActive.value && getLastDodgeOffsetPx() !== 0 && !dropZoneMorphActive?.value) {
        // 回弹过渡期间（SlideAway -> Idle 180ms）：禁止采样半途 getBoundingClientRect()，
        // 使用原位与前次偏移位的确定性水平并集包络作为临时 HRGN，确保滑回全程 0px 裁切。
        const lastDodgeOffsetPx = getLastDodgeOffsetPx()
        const env = computeDodgeReturnEnvelope(capsuleBaseRect.value, rectW, lastDodgeOffsetPx)
        pushSafeRegion(regions, rectW, rectH, env.x, env.y, env.width, env.height, 0)
      } else if (isSplit.value) {
        // split（B+C）模式：母舰双段 HRGN + 8px 透明缝隙指针桥接 HRGN + 下方独立悬浮卡片 HRGN。
        const topBox = topShellEl.value?.getBoundingClientRect()
        if (topBox && topBox.width > 0 && topBox.height > 0) {
          appendNotchRegions(regions, topBox, rect, rectW, rectH)
        }
        if (expanded.value && cardShellEl.value) {
          const cardBox = cardShellEl.value.getBoundingClientRect()
          if (cardBox.width > 0 && cardBox.height > 0) {
            const cardX = Math.max(0, Math.round(cardBox.left - rect.left))
            const cardY = Math.max(0, Math.round(cardBox.top - rect.top))
            const cardW = Math.min(Math.ceil(cardBox.width), rectW - cardX)
            const cardH = Math.min(Math.ceil(cardBox.height), rectH - cardY)
            if (topBox && topBox.height > 0) {
              const bridgeTop = Math.max(0, Math.floor(topBox.bottom - rect.top) - 2)
              const bridgeBottom = Math.min(rectH, Math.ceil(cardBox.top - rect.top) + 2)
              if (bridgeBottom > bridgeTop) {
                // 将两层间 8px 透明视觉缝隙纳入 Win32 命中区，防止鼠标跨缝触发 mouseleave 误收起。
                pushSafeRegion(regions, rectW, rectH, cardX, bridgeTop, cardW, bridgeBottom - bridgeTop, 0)
              }
            }
            const cardRadius = variant.value === 'pixel'
              ? 0
              : variant.value === 'mecha'
                ? 4
                : variant.value === 'blueprint'
                  ? 2
                  : variant.value === 'telemetry'
                    ? 12
                    : variant.value === 'neon'
                      ? 20
                      : 18
            pushSafeRegion(regions, rectW, rectH, cardX, cardY, cardW, cardH, cardRadius)
          }
        }
      } else if (isNotch.value) {
        const box = panel.value?.getBoundingClientRect()
        if (box && box.width > 0 && box.height > 0) {
          appendNotchRegions(regions, box, rect, rectW, rectH)
        }
      } else {
        for (const surface of [panel.value]) {
          if (!surface) continue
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
      // 将收起态可见的左右液态小圆岛精准纳入 Win32 HRGN，杜绝 DWM 透明窗口裁切并保证 100% 悬停/点击命中
      if (!expanded.value && !tucked.value && !geometryMoving.value) {
        for (const satEl of [leftSatEl?.value, rightSatEl?.value]) {
          if (!satEl || satEl.classList.contains('is-hidden')) continue
          const satBox = satEl.getBoundingClientRect()
          if (satBox.width < 8 || satBox.height < 8) continue
          // 为右上角任务数字角标留出 4px 安全外框，避免圆角裁掉角标边缘
          const pad = 4
          const sx = Math.max(0, Math.floor(satBox.left - rect.left) - pad)
          const sy = Math.max(0, Math.floor(satBox.top - rect.top) - pad)
          const sw = Math.min(Math.ceil(satBox.width) + pad * 2, rectW - sx)
          const sh = Math.min(Math.ceil(satBox.height) + pad * 2, rectH - sy)
          if (sw > 0 && sh > 0) {
            pushSafeRegion(regions, rectW, rectH, sx, sy, sw, sh, Math.min(sw, sh) / 2)
          }
        }
      }
      queued = { width: rectW, height: rectH, regions }
      void sendGeometry()
    })
  }

  function sendGeometry(): Promise<void> {
    if (disposed) return Promise.resolve()
    if (sending && sendingPromise) return sendingPromise
    if (!queued) return Promise.resolve()
    const run = async (): Promise<void> => {
      try {
        while (queued && !disposed) {
          const next = queued
          queued = undefined
          const key = JSON.stringify(next)
          if (sent === key) continue
          try {
            await resizeBar(next.width, next.height, next.regions)
            sent = key
          } catch {
            sent = ''
          }
        }
      } finally {
        sending = false
        sendingPromise = null
      }
    }
    // 先置发送中标志再启动异步循环：若循环内所有项同步命中去重而未经过任何 await，
    // finally 会同步将 sending 复位为 false，避免把已完成 Promise 写回 sendingPromise 造成永久锁死。
    sending = true
    const task = run()
    if (sending) sendingPromise = task
    return task
  }

  function measureContent(natural = false): void {
    const el = content.value as HTMLElement | null
    // 切页形变锁定期：新页尚未挂载完成前绝不回写任何高度；就绪后只接受自然 scrollHeight，
    // 因为此时 .expanded-content 正被旧面板高度裁切，offsetHeight 会读出偏矮的假高度并引发反向塌陷。
    if (pageMorphActive && !pageMorphMeasureReady && !natural) return
    let height: number | undefined
    if (pageMorphActive && pageMorphMeasureReady) {
      // 增高立即采纳；变矮须连续两帧读数一致才放行——新页列表/字体异步铺满时先矮后高，
      // 若首帧矮值立刻下探壳体就会形成「下塌→回弹」橡皮筋，稳定门槛把这类瞬时矮值全部过滤。
      const naturalH = Math.ceil(el?.scrollHeight ?? 0)
      if (naturalH > 0) {
        if (naturalH >= contentHeight.value) {
          height = naturalH
          pageMorphStableFrames = 0
        } else if (pageMorphLastNatural > 0 && Math.abs(naturalH - pageMorphLastNatural) <= 2) {
          if (++pageMorphStableFrames >= 1) height = naturalH
        } else {
          pageMorphStableFrames = 0
          // 被拒的矮值下一帧再测一次：真变矮会在 1 帧内稳定放行，加载中的抖动则持续被过滤。
          if (!pageMorphRemeasure) {
            pageMorphRemeasure = requestAnimationFrame(() => {
              pageMorphRemeasure = 0
              if (pageMorphActive) measureContent(true)
            })
          }
        }
        pageMorphLastNatural = naturalH
      }
    } else {
      height = el?.offsetHeight
    }
    // 保留内容真实布局高度（不再硬封顶 478px），交由 useIslandLayout 的面板上限与 needsOuterScroll 协同判定滚动。
    if (height) contentHeight.value = height
    const hdr = chrome.value as HTMLElement | null
    const header = hdr?.offsetHeight
    if (header && !isSplit.value) chromeHeight.value = header
    const att = attentionEl.value
    attentionHeight.value = att && state.ui.wechatAttention ? att.offsetHeight + 12 : 0
  }

  /** 运行时切换 islandShape/islandAnchor 同轮由立即定位收敛，跳过同轮 post-flush 的 runShellResize 补间防第 0 帧误采 HRGN。 */
  let skipNextShellTween = false

  // 切页高度形变锁：新页挂载后先量自然 scrollHeight，再以 180~300ms 连续补间直达目标高度。
  // 锁定期内拒绝一切被父级高度裁切后的 offsetHeight 回写，彻底消除「量矮→面板塌→内容更矮」的反馈回路。
  let pageMorphActive = false
  let pageMorphMeasureReady = false
  let pageMorphLastNatural = 0
  let pageMorphStableFrames = 0
  let pageMorphTimer: ReturnType<typeof setTimeout> | undefined
  let pageMorphRafA = 0
  let pageMorphRafB = 0
  let pageMorphRafC = 0
  let pageMorphRemeasure = 0

  function cancelPageMorph(): void {
    if (pageMorphTimer !== undefined) {
      clearTimeout(pageMorphTimer)
      pageMorphTimer = undefined
    }
    if (pageMorphRafA) {
      cancelAnimationFrame(pageMorphRafA)
      pageMorphRafA = 0
    }
    if (pageMorphRafB) {
      cancelAnimationFrame(pageMorphRafB)
      pageMorphRafB = 0
    }
    if (pageMorphRafC) {
      cancelAnimationFrame(pageMorphRafC)
      pageMorphRafC = 0
    }
    if (pageMorphRemeasure) {
      cancelAnimationFrame(pageMorphRemeasure)
      pageMorphRemeasure = 0
    }
    pageMorphActive = false
    pageMorphMeasureReady = false
    pageMorphLastNatural = 0
    pageMorphStableFrames = 0
  }

  /** 切页高度形变：等新页完成挂载与首轮布局后量自然高度，并保持形变锁 420ms（补间上限 300ms + 余量）。 */
  function beginPageMorph(): void {
    cancelPageMorph()
    pageMorphActive = true
    pageMorphMeasureReady = false
    pageMorphLastNatural = 0
    pageMorphStableFrames = 0
    pageMorphRafA = requestAnimationFrame(() => {
      pageMorphRafA = 0
      pageMorphRafB = requestAnimationFrame(() => {
        pageMorphRafB = 0
        if (!pageMorphActive) return
        // 新页首帧布局往往尚未铺满（列表/字体异步就位），再等一帧取更稳定的自然高度，
        // 把「先量矮→壳体下探→再长高」的残留回弹压到 1~2px。
        pageMorphRafC = requestAnimationFrame(() => {
          pageMorphRafC = 0
          if (!pageMorphActive) return
          pageMorphMeasureReady = true
          measureContent(true)
          queueGeometry()
          pageMorphTimer = setTimeout(() => {
            pageMorphTimer = undefined
            pageMorphActive = false
            pageMorphMeasureReady = false
            pageMorphLastNatural = 0
            pageMorphStableFrames = 0
            measureContent()
            queueGeometry()
          }, 420)
        })
      })
    })
  }

  /** 切页高度补间规格：clamp(180ms, Δh / 500, 300ms)，强缓出曲线，连续形变不跳步。 */
  function pageMorphSpec(fromHeight: number, toHeight: number): { duration: number; ease: string } {
    const delta = Math.abs(toHeight - fromHeight)
    return {
      duration: Math.max(0.18, Math.min(0.3, delta / 500)),
      ease: 'cubic-bezier(0.23, 1, 0.32, 1)'
    }
  }

  function runShellResize(): void {
    // 两阶段桌面扩容暂锁期绝不提前消费 lastShellExpanded，确保放开后 expandToggled 保持准确
    if (expandStaging) return
    // 收起时立即终止切页形变锁，避免其 420ms 计时器在面板已收起后回写高度/排几何。
    if (!expanded.value) cancelPageMorph()

    const prevExpandedState = lastShellExpanded
    lastShellExpanded = expanded.value
    const expandToggled = expanded.value !== prevExpandedState

    if (skipNextShellTween) {
      skipNextShellTween = false
      crystalMenuGrow.stop()
      killShellTween()
      splitCardTween?.kill()
      splitCardTween = null
      applyShellImmediate()
      syncRestingVisibilityForCurrentState()
      return
    }
    if (!expandToggled && crystalMenuGrow.isActive()) {
      // 单弹簧展开中途若因 ResizeObserver 内容测量更新了最终宽高，原位平滑重定向目标尺寸，绝不截断弹簧导致内容卡在 opacity: 0
      if (expanded.value && crystalMenuGrow.isExpanding() && !isSplit.value) {
        lastExpandedShell.width = topShellWidth.value
        lastExpandedShell.height = visibleHeight.value
        lastExpandedShell.radius = isNotch.value ? 0 : cornerRadius.value
        crystalMenuGrow.updateTargetSize(topShellWidth.value, visibleHeight.value, isNotch.value ? 0 : cornerRadius.value)
        return
      }
      crystalMenuGrow.stop()
      syncRestingVisibilityForCurrentState()
    }
    killShellTween()
    splitCardTween?.kill()
    splitCardTween = null

    const bypassMotion =
      (!expandToggled && !tucked.value && Boolean(isContextMenuOpen?.())) ||
      shouldBypassShellMotion({
        isDesktop,
        tucked: tucked.value,
        reducedMotion: motionReduced.value,
        wasExpanded: false,
        expanded: expanded.value,
        closingFromExpanded: closingFromExpanded.value
      })

    if (isSplit.value) {
      const topEl = topShellEl.value
      const cardEl = cardShellEl.value
      if (!topEl) return
      const targetTopW = `${topShellWidth.value}px`
      const targetTopH = `${topShellHeight.value}px`
      const targetCardW = `${splitCardWidth.value}px`
      const targetCardH = `${splitCardHeight.value}px`

      if (bypassMotion || motionMode.value === 'flicker') {
        setDirectJumpActive(false)
        applyShellImmediate()
        onShellAnimationComplete()
        return
      }

      // 流晶（crystal）+ split 形态：展开/收起交由官网 GlassSelect(stretch) WebGL2 缩颈拉断物理引擎驱动
      const useCrystalStretch = Boolean(crystalSplitStretchActive?.value) && expandToggled
      if (useCrystalStretch) {
        if (expanded.value) {
          splitCardVisible.value = true
          if (cardEl) {
            clearRestingLayerProps(cardEl, 1)
            gsap.set(cardEl, { width: targetCardW, height: targetCardH })
          }
          shellTween = gsap.to(topEl, {
            width: targetTopW,
            height: targetTopH,
            duration: motionMode.value === 'focus' ? 0.22 : 0.3,
            ease: 'power3.out',
            onComplete: () => {
              shellTween = null
            }
          })
        } else {
          // 收起期保持 splitCardVisible=true 供 stretch 连续回吸进母舰；顶栏零死延迟即刻与卡片同步缩窄，彻底消除宽白翼条滞留
          shellTween = gsap.to(topEl, {
            width: targetTopW,
            height: targetTopH,
            duration: motionMode.value === 'focus' ? 0.15 : 0.2,
            delay: 0,
            ease: 'power3.out',
            onComplete: () => {
              shellTween = null
            }
          })
        }
        return
      }

      const tl = gsap.timeline({
        onComplete: () => {
          shellTween = null
          setDirectJumpActive(false)
          if (!expanded.value) {
            splitCardVisible.value = false
          } else if (cardEl && !dismissSession) {
            // 展开动画结束立即退出 GPU 离屏合成层，确保文字与图片像素级清晰。
            clearRestingLayerProps(cardEl, 1)
          }
          onShellAnimationComplete()
        }
      })

      if (expanded.value) {
        const wasHidden = !splitCardVisible.value
        splitCardVisible.value = true
        const directSpec = isDirectJumpActive()
          ? resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
          : null
        const expandEase = directSpec
          ? directSpec.ease
          : motionMode.value === 'bounce'
            ? 'back.out(1.42)'
            : motionMode.value === 'sweep'
              ? 'back.out(1.28)'
              : motionMode.value === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const topDur = directSpec
          ? Math.max(0.16, directSpec.duration * 0.82)
          : Math.max(0.18, Math.min(0.44, (expandMs.value / 1000) * 0.8))
        const cardDur = directSpec
          ? directSpec.duration
          : Math.max(0.22, Math.min(0.5, (expandMs.value / 1000) * 0.92))
        const cardDelay = directSpec ? 0.025 : motionMode.value === 'sweep' ? 0.08 : 0.055
        // 1) 母舰顶栏先顺滑扩宽并切换为紧凑导航栏
        tl.to(topEl, { width: targetTopW, height: targetTopH, duration: topDur, ease: expandEase }, 0)
        if (cardEl) {
          if (wasHidden) {
            gsap.set(cardEl, {
              width: targetCardW,
              height: targetCardH,
              opacity: 0,
              y: -14,
              scale: 0.96,
              filter: motionMode.value === 'focus' ? 'blur(5px)' : 'blur(2.5px)'
            })
            // 2) 独立悬浮卡片从母舰下方错峰滑出并伴随轻柔缩放/聚焦浮现，完成后清空 transform/filter/will-change。
            tl.to(cardEl, {
              opacity: 1,
              y: 0,
              scale: 1,
              filter: 'blur(0px)',
              duration: cardDur,
              ease: expandEase,
              clearProps: CLEAR_RESTING_LAYER_PROPS
            }, cardDelay)
          } else {
            // 已展开稳态切页仅过渡布局尺寸，不触碰 transform/filter 避免切页瞬间触发离屏重采样；
            // 若从收起中途打断重入（残留 transform/filter/低不透明度），则补回满态并在尾帧清空层属性。
            const alreadyResting = !cardEl.style.transform && !cardEl.style.filter && (cardEl.style.opacity === '' || cardEl.style.opacity === '1')
            const splitMorph = pageMorphActive && !expandToggled
            const morphSpec = splitMorph
              ? pageMorphSpec(cardEl?.getBoundingClientRect().height ?? splitCardHeight.value, splitCardHeight.value)
              : null
            const resizeDur = morphSpec
              ? morphSpec.duration
              : pageSwitching.value
                ? Math.max(0.16, motionPreset.value.shellResize.duration)
                : cardDur
            const resizeEase = morphSpec
              ? morphSpec.ease
              : pageSwitching.value
                ? motionPreset.value.shellResize.ease
                : expandEase
            if (alreadyResting) {
              tl.to(cardEl, {
                width: targetCardW,
                height: targetCardH,
                duration: resizeDur,
                ease: resizeEase
              }, 0)
            } else {
              tl.to(cardEl, {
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
              }, 0)
            }
          }
        }
      } else {
        // 闭合时零回弹：下方悬浮卡片先以 150–200ms 平滑收叠回母舰下方，母舰随即缩回紧凑贴顶胶囊或细线。
        const cardCloseDur = Math.max(0.15, Math.min(0.2, (collapseMs.value / 1000) * 0.72))
        const topCloseDur = Math.max(0.16, Math.min(0.25, (collapseMs.value / 1000) * 0.9))
        const cardTargetY = Math.min(-14, dismissProxy.y - 12)
        if (cardEl && splitCardVisible.value) {
          tl.to(cardEl, {
            opacity: 0,
            y: cardTargetY,
            scale: 0.95,
            scaleY: 0.95,
            filter: 'blur(2px)',
            duration: cardCloseDur,
            ease: 'power2.out',
            onComplete: () => {
              if (!expanded.value) splitCardVisible.value = false
            }
          }, 0)
        }
        tl.to(topEl, {
          width: targetTopW,
          height: targetTopH,
          duration: topCloseDur,
          ease: 'power3.out'
        }, splitCardVisible.value ? 0.06 : 0)
      }

      shellTween = tl
      return
    }

    const el = panel.value
    if (!el) return
    const targetW = `${topShellWidth.value}px`
    const targetH = `${visibleHeight.value}px`
    const targetRadius = isNotch.value ? '0px' : `${cornerRadius.value}px`
    const clearPanelTransform = () => {
      if (!dismissSession && Math.abs(dismissProxy.y) <= 0.05 && Math.abs(dismissProxy.scaleY - 1) <= 0.001) {
        clearRestingLayerProps(el)
      }
    }
    if (bypassMotion) {
      crystalMenuGrow.stop()
      setDirectJumpActive(false)
      clearPanelTransform()
      gsap.set(el, { width: targetW, height: targetH, borderRadius: targetRadius })
      onShellAnimationComplete()
      return
    }

    // 流晶（crystal）+ 一体形态（floating / notch）：展开与收起采用官网 GlassMenu(grow) 单轮廓单弹簧倾泻生长物理
    const useCrystalGrow = Boolean(
      isCrystal?.value &&
      !isSplit.value &&
      !tucked.value &&
      motionMode.value !== 'flicker' &&
      !pageSwitching.value &&
      !pageMorphActive &&
      expandToggled
    )
    if (useCrystalGrow) {
      const railEl = getRailEl()
      if (expanded.value) {
        // 捕获当前收起态胶囊真实几何作为单弹簧生长起点，同时登记最新展开目标供半途反向收起使用
        if (!crystalMenuGrow.isActive()) {
          const rect = el.getBoundingClientRect()
          if (rect.width > 16 && rect.height > 12) {
            lastCollapsedShell.width = Math.round(rect.width)
            lastCollapsedShell.height = Math.round(rect.height)
            lastCollapsedShell.radius = isNotch.value
              ? 0
              : Math.min(parseFloat(getComputedStyle(el).borderTopLeftRadius) || 16, rect.height / 2)
          }
        }
        lastExpandedShell.width = topShellWidth.value
        lastExpandedShell.height = visibleHeight.value
        lastExpandedShell.radius = isNotch.value ? 0 : cornerRadius.value
        capsuleTween?.kill()
        chromeTween?.kill()
        chromeTween = null
        contentTween?.kill()
        contentTween = null
        clearExpandedContentInline()
        clearContentTileProps(content.value)
        if (chrome.value) clearRestingLayerProps(chrome.value)
        if (content.value) clearRestingLayerProps(content.value)
        crystalMenuGrow.transitionTo({
          expanded: true,
          isNotch: isNotch.value,
          mode: motionMode.value,
          collapsedWidth: lastCollapsedShell.width,
          collapsedHeight: lastCollapsedShell.height,
          collapsedRadius: lastCollapsedShell.radius,
          expandedWidth: topShellWidth.value,
          expandedHeight: visibleHeight.value,
          expandedRadius: isNotch.value ? 0 : cornerRadius.value,
          panelEl: el,
          capsuleTextEl: capsuleTextEl.value,
          chromeEl: chrome.value,
          contentEl: content.value,
          railEl,
          onFrame: onCrystalGrowFrame,
          onComplete: () => {
            setDirectJumpActive(false)
            clearPanelTransform()
            clearExpandedContentInline()
            clearContentTileProps(content.value)
            if (chrome.value) clearRestingLayerProps(chrome.value, 1)
            if (content.value) clearRestingLayerProps(content.value, 1)
            const settledRail = getRailEl()
            if (settledRail) {
              settledRail.style.opacity = ''
              settledRail.style.filter = ''
            }
            onCrystalGrowFrame?.()
            onShellAnimationComplete()
          }
        })
      } else {
        // 静止态收起：展开端取当前实时 DOM 矩形，控制器据此反推 p=1，首帧尺寸零回跳。
        // 半途反向：必须沿用最初展开目标端，保持既有弹簧进度 p 的几何映射一致，绝不以中途尺寸重算。
        const currentRect = el.getBoundingClientRect()
        const wasGrowing = crystalMenuGrow.isActive()
        const fromW = wasGrowing
          ? Math.max(topShellWidth.value + 16, lastExpandedShell.width)
          : Math.max(topShellWidth.value, Math.round(currentRect.width))
        const fromH = wasGrowing
          ? Math.max(visibleHeight.value + 16, lastExpandedShell.height)
          : Math.max(visibleHeight.value, Math.round(currentRect.height))
        lastCollapsedShell.width = topShellWidth.value
        lastCollapsedShell.height = visibleHeight.value
        lastCollapsedShell.radius = isNotch.value ? 0 : cornerRadius.value
        capsuleTween?.kill()
        chromeTween?.kill()
        chromeTween = null
        contentTween?.kill()
        contentTween = null
        crystalMenuGrow.transitionTo({
          expanded: false,
          isNotch: isNotch.value,
          mode: motionMode.value,
          collapsedWidth: topShellWidth.value,
          collapsedHeight: visibleHeight.value,
          collapsedRadius: isNotch.value ? 0 : cornerRadius.value,
          expandedWidth: fromW,
          expandedHeight: fromH,
          expandedRadius: isNotch.value ? 0 : lastExpandedShell.radius,
          panelEl: el,
          capsuleTextEl: capsuleTextEl.value,
          chromeEl: chrome.value,
          contentEl: content.value,
          railEl,
          onFrame: onCrystalGrowFrame,
          onComplete: () => {
            setDirectJumpActive(false)
            clearPanelTransform()
            if (capsuleTextEl.value) clearRestingLayerProps(capsuleTextEl.value, 1)
            onCrystalGrowFrame?.()
            onShellAnimationComplete()
          }
        })
      }
      return
    }

    const lockStartShellEnvelope = () => {
      const fromRect = el.getBoundingClientRect()
      const startW = el.style.width || (fromRect.width > 0 ? `${Math.round(fromRect.width)}px` : targetW)
      const startH = el.style.height || (fromRect.height > 0 ? `${Math.round(fromRect.height)}px` : targetH)
      gsap.set(el, { width: startW, height: startH })
    }

    // notch 模式：宽/高解耦平滑过渡（展开宽度先行、高度紧随垂展；闭合从当前高度连续缓入缓出，杜绝首帧掉高）
    if (isNotch.value && !pageSwitching.value && !pageMorphActive && motionMode.value !== 'flicker') {
      if (expanded.value) {
        const tl = gsap.timeline({
          onComplete: () => {
            shellTween = null
            setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        const directSpec = isDirectJumpActive()
          ? resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
          : null
        const widthEase = directSpec
          ? directSpec.ease
          : motionMode.value === 'bounce'
            ? 'back.out(1.38)'
            : motionMode.value === 'sweep'
              ? 'back.out(1.28)'
              : motionMode.value === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const heightEase = directSpec
          ? directSpec.ease
          : motionMode.value === 'bounce'
            ? 'back.out(1.32)'
            : motionMode.value === 'sweep'
              ? 'back.out(1.24)'
              : motionMode.value === 'focus'
                ? 'expo.out'
                : 'power3.out'
        const wDur = directSpec
          ? Math.max(0.18, directSpec.duration * 0.82)
          : Math.max(0.22, Math.min(0.44, (expandMs.value / 1000) * 0.82))
        const hDur = directSpec
          ? directSpec.duration
          : Math.max(0.26, Math.min(0.52, (expandMs.value / 1000) * 0.96))
        const hDelay = directSpec ? 0.02 : (motionMode.value === 'sweep' ? 0.085 : 0.035)
        tl.to(el, { width: targetW, borderRadius: '0px', y: 0, scaleY: 1, duration: wDur, ease: widthEase }, 0)
          .to(el, { height: targetH, duration: hDur, ease: heightEase }, hDelay)
        shellTween = tl
      } else {
        lockStartShellEnvelope()
        const hDur = Math.max(0.2, Math.min(0.26, (collapseMs.value / 1000) * 1.0))
        const wDur = Math.max(0.21, Math.min(0.27, (collapseMs.value / 1000) * 1.05))
        const tl = gsap.timeline({
          paused: true,
          onComplete: () => {
            shellTween = null
            setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: hDur, ease: 'power2.inOut' }, 0)
          .to(el, { width: targetW, borderRadius: '0px', duration: wDur, ease: 'power2.inOut' }, 0.03)
        shellTween = tl
        scheduleShellTweenPlay(tl)
      }
      return
    }

    if (motionMode.value === 'sweep' && !pageSwitching.value && !pageMorphActive) {
      if (expanded.value) {
        const tl = gsap.timeline({
          onComplete: () => {
            shellTween = null
            setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        if (isDirectJumpActive()) {
          const directSpec = resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
          tl.to(el, { width: targetW, borderRadius: targetRadius, y: 0, scaleY: 1, duration: Math.max(0.18, directSpec.duration * 0.85), ease: directSpec.ease }, 0)
            .to(el, { height: targetH, duration: directSpec.duration, ease: directSpec.ease }, 0.03)
        } else {
          // 粘液蠕虫特征：先横向拉开，慢半拍再垂展高度，圆角随同一时间轴过渡
          tl.to(el, { width: targetW, borderRadius: targetRadius, y: 0, scaleY: 1, duration: 0.28, ease: 'back.out(1.25)' }, 0)
            .to(el, { height: targetH, duration: 0.36, ease: 'back.out(1.2)' }, 0.085)
        }
        shellTween = tl
      } else {
        // 收起先压扁，再缩窄，对齐下一帧从零起动避免首帧跳变
        lockStartShellEnvelope()
        const tl = gsap.timeline({
          paused: true,
          onComplete: () => {
            shellTween = null
            setDirectJumpActive(false)
            clearPanelTransform()
            onShellAnimationComplete()
          }
        })
        tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: 0.2, ease: 'power2.inOut' }, 0)
          .to(el, { width: targetW, borderRadius: targetRadius, duration: 0.23, ease: 'power2.inOut' }, 0.04)
        shellTween = tl
        scheduleShellTweenPlay(tl)
      }
      return
    }

    const stage = expanded.value
      ? (isDirectJumpActive() ? 'direct-jump' : 'expand')
      : activePulseBanner.value
        ? 'pulse'
        : 'collapse'
    const threeStageSpec = resolveThreeStageSpring(motionMode.value, stage, motionReduced.value)
    // 切页高度形变优先：从当前实时面板高度直达新页目标高度，时长随 Δh 自适应（180~300ms）。
    const pageMorphing = pageMorphActive && expanded.value && !expandToggled
    const smoothFloatingCollapse =
      !expanded.value && !activePulseBanner.value && expandToggled && !motionReduced.value && motionMode.value !== 'flicker'
    const spec = pageMorphing
      ? pageMorphSpec(el.getBoundingClientRect().height, visibleHeight.value)
      : pageSwitching.value && expanded.value
        ? shellTransition.value
        : smoothFloatingCollapse
          ? {
              duration: Math.max(0.2, threeStageSpec.duration),
              ease: 'power2.inOut'
            }
          : {
              duration: threeStageSpec.duration,
              ease: threeStageSpec.ease
            }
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
        shellTween = null
        setDirectJumpActive(false)
        clearPanelTransform()
        onShellAnimationComplete()
      }
    })
    shellTween = nextTween
    if (smoothFloatingCollapse) {
      scheduleShellTweenPlay(nextTween)
    }
  }

  watch(
    () => dropZoneMorphActive?.value,
    () => {
      void nextTick(queueGeometry)
    },
    { flush: 'post' }
  )

  watch(geometryMoving, () => queueGeometry(), { flush: 'post' })

  // 仅监听数值标量而非 bounds 对象引用，防止展开稳态下无关重算重复触发窗口扩容或闪跳。
  watch(
    [() => bounds.value.width, () => bounds.value.height, expanded, () => state.ui.islandReducedMotion, reducedMotion],
    ([w, h, exp, redA, redB], [prevW, prevH, prevExp, prevRedA, prevRedB]) => {
      if (
        w === prevW &&
        h === prevH &&
        exp === prevExp &&
        redA === prevRedA &&
        redB === prevRedB
      ) {
        return
      }
      reserveGeometry(prevW, prevH, prevExp)
    },
    { flush: 'sync' }
  )

  // 缩放比例、屏幕宽度、避让滑行通道或贴顶形态变化时同步更新桌面定帧窗口宽度。
  watch(expandedOuterWidth, () => {
    if (!isDesktop) return
    viewportSize.value = computeDesktopStageSize(bounds.value, viewportSize.value.height)
    queueGeometry()
  }, { flush: 'post' })

  watch(
    [() => state.ui.islandAppearance.avoidFullscreen, notchAnchor, dodgeStageMinWidth],
    ([avoid, anchor, minDodgeW], [prevAvoid, prevAnchor]) => {
      if (!isDesktop) return
      const resetWatermark = avoid !== prevAvoid || anchor !== prevAnchor
      if (!resetWatermark && minDodgeW <= viewportSize.value.width) return
      const nextStage = computeDesktopStageSize(
        bounds.value,
        viewportSize.value.height,
        resetWatermark ? 0 : viewportSize.value.width
      )
      if (nextStage.width !== viewportSize.value.width || nextStage.height !== viewportSize.value.height) {
        const stageGrowing = nextStage.width > viewportSize.value.width
        viewportSize.value = nextStage
        // 避让舞台扩容或避让模式切换期间清除旧收缩阻断标记，确保 set_bar_size 必达不被静默吞掉。
        if (stageGrowing || resetWatermark) {
          geometryShrinking = false
        }
        void nextTick(queueGeometry)
      }
    },
    { flush: 'post' }
  )

  watch(islandShape, () => {
    cancelExpandStaging()
    crystalMenuGrow.stop()
    clearTimeout(geometryTimer)
    geometryTimer = undefined
    clearDismissVisual()
    killShellTween()
    splitCardTween?.kill()
    splitCardTween = null
    chromeTween?.kill()
    chromeTween = null
    contentTween?.kill()
    contentTween = null
    capsuleTween?.kill()
    clearExpandedContentInline()
    clearContentTileProps(content.value)
    geometryMoving.value = false
    geometryShrinking = false
    closingFromExpanded.value = false
    activeMotionEnvelope = null
    pendingDismissReset = false
    pendingMailClose = false
    pendingOrcaActivityClose = false
    if (!expanded.value) {
      mailSelected.value = false
      orcaActivityOpen.value = false
    }
    skipNextShellTween = true
    applyShellImmediate()
    if (capsuleTextEl.value) {
      // 展开态顶部抓手区严禁展示任何状态文案，统一由模块内部或底部内联提示条承载。
      const hide = shouldHideCapsuleTopText(expanded.value)
      if (hide) gsap.set(capsuleTextEl.value, { opacity: 0, y: -3, scale: 0.96 })
      else clearRestingLayerProps(capsuleTextEl.value, 1)
    }
    if (chrome.value) {
      if (expanded.value) clearRestingLayerProps(chrome.value, 1)
      else {
        gsap.set(chrome.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(chrome.value, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
    }
    if (content.value) {
      if (expanded.value || isSplit.value) clearRestingLayerProps(content.value, 1)
      else {
        gsap.set(content.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(content.value, contentHiddenPose.value)
      }
    }
    viewportSize.value = isDesktop
      ? computeDesktopStageSize(bounds.value, viewportSize.value.height, viewportSize.value.width)
      : { ...bounds.value }
    void nextTick(() => {
      skipNextShellTween = false
      measureContent()
      queueGeometry()
    })
  }, { flush: 'post' })

  watch(islandNavLayout, () => {
    void nextTick(() => {
      clearExpandedContentInline()
      clearContentTileProps(content.value)
      measureContent()
      applyShellImmediate()
      syncRestingVisibilityForCurrentState()
      viewportSize.value = isDesktop
        ? computeDesktopStageSize(bounds.value, viewportSize.value.height, viewportSize.value.width)
        : { ...bounds.value }
      queueGeometry()
    })
  }, { flush: 'post' })

  watch(chrome, (nextEl, prevEl) => {
    if (prevEl) contentObserver?.unobserve(prevEl)
    if (nextEl) {
      contentObserver?.observe(nextEl)
      if (expanded.value) clearRestingLayerProps(nextEl, 1)
      else {
        gsap.set(nextEl, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(nextEl, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
      void nextTick(() => {
        measureContent()
        queueGeometry()
      })
    }
  }, { flush: 'post' })

  watch(() => state.ui.islandAnchor, () => {
    cancelExpandStaging()
    crystalMenuGrow.stop()
    clearTimeout(geometryTimer)
    geometryTimer = undefined
    killShellTween()
    splitCardTween?.kill()
    splitCardTween = null
    geometryMoving.value = false
    geometryShrinking = false
    closingFromExpanded.value = false
    activeMotionEnvelope = null
    pendingDismissReset = false
    pendingMailClose = false
    pendingOrcaActivityClose = false
    if (!expanded.value) {
      mailSelected.value = false
      orcaActivityOpen.value = false
    }
    skipNextShellTween = true
    applyShellImmediate()
    if (isDesktop) {
      viewportSize.value = computeDesktopStageSize(bounds.value, viewportSize.value.height, 0)
      void nextTick(() => {
        skipNextShellTween = false
        queueGeometry()
      })
    } else {
      viewportSize.value = { ...bounds.value }
      void nextTick(() => {
        skipNextShellTween = false
      })
      resetWindowDrag()
    }
  }, { flush: 'post' })

  watch([ocrPanelOpen, () => state.ocr.status, () => state.ocr.text, page, () => state.ui.wechatAttention, () => state.ui.islandAppearance.showAppNames], () => {
    void nextTick(() => {
      measureContent()
      queueGeometry()
    })
  })

  watch(page, (nextPage, prevPage) => {
    // 普通功能页切换走连续高度形变；审批/邮件/OCR/Orca 动态等特殊视图保持原有即时测量。
    if (expanded.value && !blockingApproval.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !viewingMail.value) {
      beginPageMorph()
    } else {
      measureContent()
    }
    paneTween?.kill()
    paneTween = null
    if (!expanded.value || blockingApproval.value || viewingOrcaActivity.value || ocrPanelOpen.value || viewingMail.value) return
    if (!prevPage || nextPage === prevPage || motionReduced.value || !paneInitial.value) return
    const target = ordinaryPaneEl.value?.firstElementChild as HTMLElement | null
    if (!target) return
    const toVars: gsap.TweenVars = {
      opacity: 1,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      duration: Math.max(0.001, Math.min(0.32, paneTransition.value.duration)),
      ease: paneTransition.value.ease,
      clearProps: 'transform,opacity,filter',
      onComplete: () => {
        paneTween = null
        measureContent()
      }
    }
    if (paneInitial.value.filter) toVars.filter = 'blur(0px)'
    paneTween = gsap.fromTo(target, paneInitial.value, toVars)
  }, { flush: 'post' })

  watch([topShellWidth, topShellHeight, splitCardWidth, splitCardHeight, expanded], runShellResize, { flush: 'post' })
  watch(cornerRadius, radius => {
    if (!shellTween && !crystalMenuGrow.isActive() && panel.value && isFloating.value) {
      gsap.set(panel.value, { borderRadius: `${radius}px` })
    }
  }, { flush: 'post' })

  watch([expanded, isNoticeStatus, isSplit, () => !!blockingApproval.value], ([open]) => {
    if (crystalMenuGrow.isActive()) return
    const el = capsuleTextEl.value
    if (!el) return
    capsuleTween?.kill()
    // 展开态顶部区域一律隐藏胶囊文本，禁止任何状态提示出现在展开面板顶部。
    const hide = shouldHideCapsuleTopText(open)
    const spec = capsuleTextTransition.value
    if (motionReduced.value) {
      if (hide) gsap.set(el, { opacity: 0, y: -3, scale: 0.96 })
      else clearRestingLayerProps(el, 1)
      return
    }
    // 流晶 split 收起时在顶栏按钮淡出尾段（85ms）精准接力浮现胶囊读数，既无纯白空条空窗也无文字叠字冲突
    const isCrystalSplitClose = !hide && Boolean(crystalSplitStretchActive?.value)
    const splitStretchCloseDelay = isCrystalSplitClose
      ? (motionMode.value === 'focus' ? 0.065 : 0.085)
      : (spec.delay ?? 0)
    const splitStretchCloseDur = isCrystalSplitClose
      ? (motionMode.value === 'focus' ? 0.085 : 0.1)
      : Math.max(0.001, spec.duration)
    capsuleTween = gsap.to(el, {
      opacity: hide ? 0 : 1,
      y: hide ? -3 : 0,
      scale: hide ? 0.96 : 1,
      duration: splitStretchCloseDur,
      delay: splitStretchCloseDelay,
      ease: isCrystalSplitClose ? 'power2.out' : spec.ease,
      ...(hide ? {} : { clearProps: CLEAR_RESTING_LAYER_PROPS })
    })
  }, { flush: 'post' })

  watch(expanded, open => {
    if (crystalMenuGrow.isActive()) return
    const ch = chrome.value
    const co = content.value
    const railEl = getRailEl()
    chromeTween?.kill()
    chromeTween = null
    contentTween?.kill()
    contentTween = null
    clearContentTileProps(co)
    if (open) clearExpandedContentInline()
    const spec = contentRevealTransition.value
    const hidden = contentHiddenPose.value
    if (motionReduced.value) {
      if (ch) {
        if (open) clearRestingLayerProps(ch, 1)
        else gsap.set(ch, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
      if (co) {
        if (open || isSplit.value) clearRestingLayerProps(co, 1)
        else gsap.set(co, hidden)
      }
      if (railEl) railEl.style.opacity = (open || isSplit.value) ? '' : '0'
      return
    }

    if (isSplit.value) {
      // split 模式下悬浮卡片整体执行错峰滑出与收叠，这里仅负责母舰顶栏导航的淡入淡出及非流晶模式应用磁贴轻错峰。
      if (open) {
        if (ch) {
          const isCrystalSplitOpen = Boolean(crystalSplitStretchActive?.value)
          chromeTween = gsap.to(ch, {
            opacity: 1,
            y: 0,
            scaleX: 1,
            scaleY: 1,
            duration: isCrystalSplitOpen
              ? (motionMode.value === 'focus' ? 0.1 : 0.14)
              : Math.max(0.001, Math.min(0.2, spec.duration)),
            delay: isCrystalSplitOpen ? 0 : 0.04,
            ease: isCrystalSplitOpen ? 'power2.out' : spec.ease,
            clearProps: CLEAR_RESTING_LAYER_PROPS,
            onComplete: () => { chromeTween = null }
          })
        }
        if (co) {
          clearRestingLayerProps(co, 1)
          if (!crystalSplitStretchActive?.value) {
            const tiles = co.querySelectorAll<HTMLElement>('.app-tile, .categories button')
            if (tiles.length && tiles.length <= 28 && motionMode.value !== 'flicker') {
              contentTween = gsap.fromTo(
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
                  onComplete: () => { contentTween = null }
                }
              )
            }
          }
        }
        if (railEl) {
          railEl.style.opacity = ''
          railEl.style.filter = ''
        }
      } else if (ch) {
        if (motionMode.value === 'flicker') {
          gsap.set(ch, { opacity: 0, y: -3, scaleX: 0.98, scaleY: 0.98 })
        } else if (crystalSplitStretchActive?.value) {
          // 流晶 split 收起：顶栏按钮前半段保持高可见度（power1.in）并在 85~105ms 干脆让位给胶囊遥测，零白横条、零叠字
          chromeTween = gsap.to(ch, {
            opacity: 0,
            y: -2,
            scaleX: 0.98,
            scaleY: 0.98,
            duration: motionMode.value === 'focus' ? 0.08 : 0.105,
            delay: 0,
            ease: 'power1.in',
            onComplete: () => { chromeTween = null }
          })
        } else {
          chromeTween = gsap.to(ch, {
            opacity: 0,
            y: -3,
            scaleX: 0.98,
            scaleY: 0.98,
            duration: Math.max(0.001, Math.min(0.09, spec.duration * 0.75)),
            delay: 0.02,
            ease: 'power2.out',
            onComplete: () => { chromeTween = null }
          })
        }
      }
      return
    }

    if (open) {
      const tl = gsap.timeline({
        onComplete: () => {
          contentTween = null
          clearContentTileProps(co)
        }
      })
      const useRevealBlur = (isNotch.value && motionMode.value !== 'flicker') || motionPreset.value.contentBlurPx > 0
      const revealBlur = isNotch.value && motionMode.value !== 'flicker'
        ? 'blur(2.5px)'
        : hidden.filter
      if (ch) {
        tl.to(ch, {
          opacity: 1,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          duration: Math.max(0.001, spec.duration),
          delay: spec.delay ?? 0,
          ease: spec.ease,
          clearProps: CLEAR_RESTING_LAYER_PROPS
        }, 0)
      }
      if (railEl) {
        tl.to(railEl, {
          opacity: 1,
          duration: Math.max(0.001, spec.duration),
          delay: spec.delay ?? 0,
          ease: spec.ease,
          clearProps: 'opacity,filter'
        }, 0)
      }
      if (co) {
        if (useRevealBlur && revealBlur) {
          gsap.set(co, { filter: revealBlur })
        }
        const revealVars: gsap.TweenVars = {
          opacity: 1,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          duration: Math.max(0.001, spec.duration),
          delay: (spec.delay ?? 0) + (isNotch.value ? 0.025 : 0),
          ease: spec.ease,
          clearProps: CLEAR_RESTING_LAYER_PROPS
        }
        if (useRevealBlur) revealVars.filter = 'blur(0px)'
        tl.to(co, revealVars, 0.02)
        const tiles = co.querySelectorAll<HTMLElement>('.app-tile, .categories button')
        if (tiles.length && tiles.length <= 28 && motionMode.value !== 'flicker') {
          tl.fromTo(
            tiles,
            { y: 5, scale: 0.97 },
            { y: 0, scale: 1, duration: 0.18, stagger: 0.008, ease: spec.ease, clearProps: 'transform,translate,x,y,scale,scaleX,scaleY' },
            (spec.delay ?? 0) + 0.02
          )
        }
      }
      contentTween = tl as unknown as gsap.core.Tween
      return
    }

    if (ch) {
      // 顶部工具栏贴近胶囊区，收起时先干净退场，避免与胶囊文字重叠及外壳收缩挤压。
      chromeTween = gsap.to(ch, {
        opacity: 0,
        y: -4,
        scaleX: 0.98,
        scaleY: 0.98,
        duration: Math.max(0.001, spec.duration * 0.72),
        ease: 'power2.out',
        onComplete: () => { chromeTween = null }
      })
    }
    if (railEl) {
      gsap.to(railEl, {
        opacity: 0,
        duration: Math.max(0.001, spec.duration * 0.72),
        ease: 'power2.out'
      })
    }
    if (co) {
      const hideVars: gsap.TweenVars = {
        opacity: 0,
        y: -8,
        scaleX: 0.97,
        scaleY: 0.97,
        duration: Math.max(0.001, spec.duration * 0.85),
        ease: 'power2.out',
        onComplete: () => { contentTween = null }
      }
      if (hidden.filter) hideVars.filter = hidden.filter
      contentTween = gsap.to(co, hideVars)
    }
  }, { flush: 'post' })

  watch(() => [showQuickCode.value, quickMailCode.value?.code], ([visible, code]) => {
    if (!visible || typeof code !== 'string') return
    void nextTick(() => {
      animateScrambleText(quickCodeTextEl.value, code, motionReduced.value, { chars: '0123456789', duration: 0.42 })
    })
  }, { flush: 'post' })

  watch(() => [capsuleStatus.value.kind, capsuleStatus.value.text], ([kind, text]) => {
    if (kind !== 'feedback' || !text) return
    void nextTick(() => {
      animateScrambleText(capsuleStatusLabelEl.value, text, motionReduced.value, { chars: '✓✦01·', duration: 0.28, speed: 0.8 })
    })
  }, { flush: 'post' })

  watch(() => filteredApps.value.map(item => item.id).join('|'), () => {
    if (!expanded.value || page.value !== 'applications') return
    const snap = captureFlipSnapshot(appGridEl.value, '.app-tile', motionReduced.value, 36)
    if (!snap) return
    void nextTick(() => playFlipSnapshot(snap, appGridEl.value, '.app-tile', pillTransition.value, { stagger: 0.01, maxItems: 36 }))
  }, { flush: 'pre' })

  watch([page, expanded, viewingMail, viewingOrcaActivity, ocrPanelOpen, compactModeNavLabels], () => {
    const nav = modeNav.value
    if (!nav || motionReduced.value) return
    if (navFlipTween) {
      navFlipTween.progress(1).kill()
      navFlipTween = null
    }
    const prev = nav.querySelector<HTMLElement>('.mode-selection')
    if (!prev) return
    const flipState = Flip.getState(prev)
    void nextTick(() => {
      const next = nav.querySelector<HTMLElement>('.mode-selection')
      if (next) navFlipTween = animateFlipFromState(flipState, next, pillTransition.value, { absolute: true })
    })
  }, { flush: 'pre' })

  onMounted(() => {
    applyShellImmediate()
    if (capsuleTextEl.value) {
      // 展开态顶部抓手区严禁展示任何状态文案，统一由模块内部或底部内联提示条承载。
      const hide = shouldHideCapsuleTopText(expanded.value)
      if (hide) gsap.set(capsuleTextEl.value, { opacity: 0, y: -3, scale: 0.96 })
      else clearRestingLayerProps(capsuleTextEl.value, 1)
    }
    if (chrome.value) {
      if (expanded.value) clearRestingLayerProps(chrome.value, 1)
      else {
        gsap.set(chrome.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(chrome.value, { opacity: 0, y: -4, scaleX: 0.98, scaleY: 0.98 })
      }
    }
    if (content.value) {
      if (expanded.value || isSplit.value) clearRestingLayerProps(content.value, 1)
      else {
        gsap.set(content.value, { clearProps: CLEAR_RESTING_LAYER_PROPS })
        gsap.set(content.value, contentHiddenPose.value)
      }
    }
    observer = new ResizeObserver(queueGeometry)
    contentObserver = new ResizeObserver(() => {
      if (measureFrame || disposed) return
      measureFrame = requestAnimationFrame(() => {
        measureFrame = 0
        measureContent()
      })
    })
    if (viewport.value) observer.observe(viewport.value)
    if (content.value) contentObserver.observe(content.value)
    if (chrome.value) contentObserver.observe(chrome.value)
    queueGeometry()
  })

  onBeforeUnmount(() => {
    disposed = true
    cancelExpandStaging()
    cancelPageMorph()
    crystalMenuGrow.stop()
    killShellTween()
    splitCardTween?.kill()
    capsuleTween?.kill()
    chromeTween?.kill()
    contentTween?.kill()
    paneTween?.kill()
    navFlipTween?.kill()
    observer?.disconnect()
    contentObserver?.disconnect()
    cancelAnimationFrame(frame)
    cancelAnimationFrame(measureFrame)
    clearTimeout(geometryTimer)
  })

  /** 流晶 split 缩颈拉断物理结算回调：收起完毕隐藏悬浮卡，统一触发几何收口。 */
  function onCrystalSplitStretchSettled(isOpen: boolean): void {
    setDirectJumpActive(false)
    if (!isOpen && !expanded.value) {
      splitCardVisible.value = false
    } else if (isOpen && cardShellEl.value && !dismissSession) {
      clearRestingLayerProps(cardShellEl.value, 1)
    }
    onShellAnimationComplete()
  }

  return {
    splitCardVisible,
    dismissProxy,
    get dismissSession(): DismissDragSession | undefined {
      return dismissSession
    },
    set dismissSession(value: DismissDragSession | undefined) {
      dismissSession = value
    },
    get expandStaging(): boolean {
      return expandStaging
    },
    get pendingDismissReset(): boolean {
      return pendingDismissReset
    },
    set pendingDismissReset(value: boolean) {
      pendingDismissReset = value
    },
    get pendingMailClose(): boolean {
      return pendingMailClose
    },
    set pendingMailClose(value: boolean) {
      pendingMailClose = value
    },
    get pendingOrcaActivityClose(): boolean {
      return pendingOrcaActivityClose
    },
    set pendingOrcaActivityClose(value: boolean) {
      pendingOrcaActivityClose = value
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
    runShellResize,
    onCrystalSplitStretchSettled
  }
}
