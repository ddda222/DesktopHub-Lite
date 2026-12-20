import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type MutableRefObject,
  type RefObject
} from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { closeAnyOpenThemedSelect, hasOpenThemedSelect } from '@/components/ThemedSelect'
import { addShelfFiles, closeShelfPreview, subscribeShelf, useShelfStore } from '@/features/files/shelf'
import {
  buildDropSignature,
  canAcceptFileDrop,
  reduceFileDropEvent,
  shouldIgnoreDuplicateDrop,
  shouldSchedulePostDropCollapse,
  type FileDropEventPayload,
  type LastDropRecord
} from '@/features/files/fileDropState'
import type { MailNotice } from '@/features/mail/mail'
import { activateOrcaWorktree, invokeHost, listenHost } from '@/lib/desktop/desktop'
import type { HubApp } from '@/lib/desktop/types'
import { runTopEscapeLayer } from '@/lib/escapeLayers'
import { gsap } from '@/lib/gsapMotion'
import type { MotionPreset } from '@/lib/motionPresets'
import {
  applyOcrError,
  applyOcrResult,
  closeOcrPanel,
  launchApp,
  openOcrPanel,
  pushToast,
  runClipboardOcr,
  selectIslandPage,
  startScreenOcr,
  useHubStore,
  type OcrResultEvent
} from '@/store'
import {
  classifyDomApproach,
  shouldAllowHoverExpand,
  type ApproachSide,
  type DodgeStatePayload,
  type LogicalPoint,
  type LogicalRect
} from '../cursorDodge'
import {
  computeDismissPull,
  shouldAutoCollapseOnWindowBlur,
  shouldCommitDismiss
} from '../dismissGesture'
import { resolveTabSwitchDelay, shouldSkipIntermediateHide } from '../motionEnvelope'
import type { NotificationPulseItem, PulseSource } from '../notificationPulse'
import {
  clearOrcaActivities,
  markAllOrcaActivitiesRead,
  markOrcaActivityRead,
  type formatQuestionCapsulePrompt,
  type OrcaActivityRecord
} from '../orcaActivity'
import type { ApprovalAnswer } from '../useApprovals'
import type { DismissDragSession } from './useIslandGeometry'
import type { ISLAND_SECTIONS } from './useIslandLayout'
import {
  shouldRecordReenterAfterClose,
  shouldReopenAfterHostCollapse,
  shouldRescheduleHoverAfterTrayClose,
  trayBlocksHover
} from './trayDrawerHover'

export interface QuickImageOcrPayload {
  clipId: string
  width?: number | null
  height?: number | null
}

export interface DodgeInteractionBridge {
  dodgeState: DodgeStatePayload
  capsuleBaseRect: LogicalRect
  lastDomPointerRef: MutableRefObject<LogicalPoint | null>
  lastDomApproachRef: MutableRefObject<ApproachSide>
}

export interface GeometryInteractionBridge {
  dismissProxy: { y: number; scaleY: number }
  dismissSession: DismissDragSession | undefined
  readonly expandStaging: boolean
  pendingDismissReset: boolean
  pendingMailClose: boolean
  pendingOrcaActivityClose: boolean
  dismissSurfaceEl: () => HTMLElement | null
  syncDismissTransform: () => void
  cancelExpandStaging: () => void
}

export type IslandPageKey =
  | 'applications'
  | 'clipboard'
  | 'translation'
  | 'files'
  | 'audio'
  | 'pack'
  | 'routing'
  | 'sticky'

export interface UseIslandInteractionOptions {
  /** 灵动岛外层视口元素。 */
  viewportRef: RefObject<HTMLElement | null>
  /** 灵动岛命中区根元素。 */
  elementRef: RefObject<HTMLElement | null>
  /** 主外壳面板元素。 */
  panelRef: RefObject<HTMLElement | null>
  /** 底卡容器元素。 */
  cardShellElRef: RefObject<HTMLElement | null>
  /** 底部拉条按钮元素。 */
  dismissHandleRef: RefObject<HTMLButtonElement | null>
  /** 右键菜单元素。 */
  contextMenuElRef: RefObject<HTMLElement | null>
  /** 应用搜索输入框元素。 */
  appSearchElRef: RefObject<HTMLInputElement | null>
  /** 顶栏功能分区表。 */
  sections: typeof ISLAND_SECTIONS
  /** 窗口拖动控制器。 */
  windowDrag: { consumeClick: (event: MouseEvent) => boolean }
  /** 窗口拖动中标记。 */
  windowDragging: boolean
  setWindowDragging: (value: boolean) => void
  /** 屏幕可用宽度更新函数。 */
  setAvailableWidth: (value: number) => void
  /** 当前是否处于展开态。 */
  expanded: boolean
  /** 宿主展开态。 */
  hostExpanded: boolean
  /** 当前是否处于细线收起态。 */
  tucked: boolean
  /** 当前是否处于全屏抑制态。 */
  suppressed: boolean
  /** 当前是否为 split 形态。 */
  isSplit: boolean
  /** 悬停预关闭标记。 */
  hoverClosing: boolean
  setHoverClosing: (value: boolean) => void
  /** 清除直跳乐观锁定。 */
  clearDirectJumpHold: () => void
  /** 设置直跳乐观锁定定时。 */
  armDirectJumpHold: () => void
  /** 钉住展开标记。 */
  pinned: boolean
  setPinned: (value: boolean) => void
  /** 鼠标悬停标记。 */
  hovering: boolean
  setHovering: (value: boolean) => void
  /** 胶囊快捷区悬停标记。 */
  hoveringQuickAction: boolean
  setHoveringQuickAction: (value: boolean) => void
  /** 输入法组字标记。 */
  composing: boolean
  setComposing: (value: boolean) => void
  /** 鼠标按压标记。 */
  pressed: boolean
  setPressed: (value: boolean) => void
  /** 外部拖拽靠近自动张口状态通道（Rust 轮询靠近 / OLE 进入 / 合并开关）。 */
  setDropZoneProximityActive?: (value: boolean) => void
  setDropZoneOleActive?: (value: boolean) => void
  dropZoneMorphActive?: boolean
  /** 文件拖入中标记。 */
  receivingFiles: boolean
  setReceivingFiles: (value: boolean) => void
  /** 几何过渡进行中标记。 */
  geometryMoving: boolean
  /** 展开→收起过渡中标记。 */
  closingFromExpanded: boolean
  /** 切页动画进行中标记。 */
  setPageSwitching: (value: boolean) => void
  /** 获取切页持续时长（ms）。 */
  pageSwitchDuration: () => number
  /** 切页方向更新。 */
  setPaneDir: (dir: 1 | -1) => void
  /** 当前功能页。 */
  page: IslandPageKey
  /** 是否处于减弱动效模式。 */
  motionReduced: boolean
  /** 收起时长（ms）。 */
  collapseMs: number
  /** 动效预设。 */
  motionPreset: MotionPreset
  /** 当前任务保活标记（OCR/Orca动态/翻译/剪贴板解释）。 */
  keepTaskOpen: boolean
  /** 阻塞直答/审批项。 */
  blockingApproval: { id: string } | null
  /** 待回答提问队列。 */
  pendingPrompts: Array<{ id: string }>
  /** 待回答提问数量。 */
  pendingPromptCount: number
  /** 收起态待回答轻提示摘要。 */
  questionCapsulePrompt: ReturnType<typeof formatQuestionCapsulePrompt>
  /** 岛内直答卡开关。 */
  questionCardOpen: boolean
  setQuestionCardOpen: (value: boolean) => void
  /** 审批回复动作。 */
  answerApproval: (id: string, decision: ApprovalAnswer) => Promise<boolean>
  /** Orca 动态历史列表。 */
  orcaActivities: OrcaActivityRecord[]
  setOrcaActivities: (next: OrcaActivityRecord[]) => void
  /** 当前选中的 Orca 动态 ID。 */
  selectedOrcaActivityId: string | null
  setSelectedOrcaActivityId: (id: string | null) => void
  /** Orca 动态详情卡开关。 */
  orcaActivityOpen: boolean
  setOrcaActivityOpen: (value: boolean) => void
  /** 是否正在查看 Orca 动态视图。 */
  viewingOrcaActivity: boolean
  /** Orca 双账号切号微卡开关。 */
  orcaAccountCardOpen: boolean
  setOrcaAccountCardOpen: (value: boolean) => void
  /** 四维日常生命感：Orca 任务速览微卡是否打开。 */
  isOrcaQuickCardOpen?: () => boolean
  closeOrcaQuickCard?: () => void
  /** 四维日常生命感：收起态是否存在原地微回执。 */
  hasLivingReceipt?: () => boolean
  /** 四维日常生命感：收起态滚轮快调系统主音量处理。 */
  onLivingWheelVolume?: (deltaY: number) => Promise<void> | void
  /** Orca 正在切换中的账号 ID。 */
  switchingOrcaAccountId: string
  /** 取消 Orca 同心环悬停计时。 */
  cancelOrcaRingHover: () => void
  /** 邮件面板开关。 */
  mailSelected: boolean
  setMailSelected: (value: boolean) => void
  /** 是否正在查看邮件视图。 */
  viewingMail: boolean
  /** 已读邮件 ID 列表。 */
  seenMail: string[]
  setSeenMail: (next: string[]) => void
  /** 未读新邮件列表。 */
  newMail: MailNotice[]
  /** 最新邮件验证码。 */
  quickMailCode: MailNotice | null
  /** 复制验证码中标记。 */
  copyingQuickCode: boolean
  setCopyingQuickCode: (value: boolean) => void
  /** 一键截图识字负载。 */
  quickOcrClip: QuickImageOcrPayload | null
  setQuickOcrClip: (payload: QuickImageOcrPayload | null) => void
  /** 是否显示收起态一键 OCR 浮钮。 */
  showQuickOcr: boolean
  /** 是否正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: boolean
  /** 顶栏 OCR 按钮是否有可回看缓存。 */
  hasOcrCache: boolean
  /** 当前通知脉冲对象。 */
  notificationPulse: NotificationPulseItem | null
  /** 当前活跃脉冲横幅。 */
  activePulseBanner: NotificationPulseItem | null
  /** 暂停/恢复脉冲倒计时。 */
  pausePulseCountdown: (paused: boolean) => void
  /** 清理通知脉冲。 */
  clearPulse: (source?: PulseSource) => void
  /** 紧急反馈标记。 */
  urgentFeedback: boolean
  setUrgentFeedback: (value: boolean) => void
  /** 触发胶囊原位反馈。 */
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
  /** 清空胶囊原位反馈。 */
  clearFeedback: () => void
  /** 启动台应用搜索词。 */
  appSearch: string
  setAppSearch: (value: string) => void
  /** 过滤后的应用列表。 */
  filteredApps: HubApp[]
  /** 隐藏应用名悬浮提示。 */
  hideAppNameTip: () => void
  /** 右键菜单打开态查询。 */
  isContextMenuOpen: () => boolean
  /** 关闭自绘右键菜单。 */
  closeContextMenu: () => void
  /** 窗口失焦时的附加清理（由顶栏组件注册，例如收起 ⋯ 菜单）。 */
  onWindowBlur?: () => void
  /** 启动台拖拽激活态查询。 */
  isAppDragActive: () => boolean
  /** 取消启动台拖拽。 */
  cancelAppDrag: (clearLayers?: boolean) => void
  /** 光标避让桥接对象。 */
  dodge: DodgeInteractionBridge
  /** 几何/动效桥接对象。 */
  getGeometry: () => GeometryInteractionBridge
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 灵动岛展开/折叠状态机、底部拉条物理手势、悬停防误触、失焦保护、
 * 胶囊快捷动作、全局快捷键与滚轮处理（纯 Tauri 桌面端路径）。
 */
export function useIslandInteraction(options: UseIslandInteractionOptions) {
  const optRef = useRef(options)
  optRef.current = options

  const uiPanel = useHubStore(s => s.ui.panel)
  const trayDrawerOpening = useHubStore(s => s.trayDrawerOpening)
  const shelfBusy = useShelfStore(s => s.busy)

  const rtRef = useRef({
    volumeBusy: false,
    directJumpActive: false,
    tabHoverTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    hoverTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    leaveTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    postDropCollapseTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    closeTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    pageSwitchTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    quickOcrTimer: undefined as ReturnType<typeof setTimeout> | undefined,
    manualCollapseUntil: 0,
    closeCommitted: false,
    reenterAfterClose: false,
    leftAfterExpand: false,
    hoverExpanding: false,
    dismissTween: null as gsap.core.Tween | null,
    dismissCurrentY: 0,
    suppressDismissClick: false,
    visibilityIntent: Promise.resolve(),
    lastPointerSample: null as { x: number; y: number; ts: number } | null,
    lastDropRecord: null as LastDropRecord | null,
    fileDropSwitchInFlight: false,
    prevPage: options.page as IslandPageKey,
    prevHostExpanded: options.hostExpanded,
    prevPanel: uiPanel,
    prevSuppressed: options.suppressed,
    prevBlockingId: options.blockingApproval?.id
  })

  const trayDrawerBlocksHover = useCallback((): boolean => {
    const hub = useHubStore.getState()
    return trayBlocksHover(hub.ui.panel, hub.trayDrawerOpening)
  }, [])

  const cancelHover = useCallback((): void => {
    clearTimeout(rtRef.current.hoverTimer)
    rtRef.current.hoverTimer = undefined
  }, [])

  const cancelHoverClose = useCallback((): void => {
    clearTimeout(rtRef.current.closeTimer)
    optRef.current.setHoverClosing(false)
  }, [])

  const clearPostDropCollapseTimer = useCallback((): void => {
    clearTimeout(rtRef.current.postDropCollapseTimer)
    rtRef.current.postDropCollapseTimer = undefined
  }, [])

  const clearLeaveTimer = useCallback((): void => {
    clearTimeout(rtRef.current.leaveTimer)
    clearPostDropCollapseTimer()
  }, [clearPostDropCollapseTimer])

  const cancelTabHover = useCallback((): void => {
    clearTimeout(rtRef.current.tabHoverTimer)
    rtRef.current.tabHoverTimer = undefined
  }, [])

  const editing = useCallback((): boolean => {
    const o = optRef.current
    const shelf = useShelfStore.getState()
    if (
      o.blockingApproval ||
      o.keepTaskOpen ||
      o.pinned ||
      o.isAppDragActive() ||
      o.isContextMenuOpen() ||
      !!o.switchingOrcaAccountId
    ) {
      return true
    }
    if (hasOpenThemedSelect(o.elementRef.current)) return true
    const active = document.activeElement
    return (
      o.composing ||
      o.pressed ||
      o.receivingFiles ||
      shelf.busy ||
      !!shelf.previewItem ||
      (document.hasFocus() &&
        active instanceof HTMLElement &&
        !!o.elementRef.current?.contains(active) &&
        (active instanceof HTMLTextAreaElement ||
          active instanceof HTMLSelectElement ||
          active.isContentEditable ||
          (active instanceof HTMLInputElement &&
            !['button', 'checkbox', 'radio', 'range', 'submit'].includes(active.type))))
    )
  }, [])

  const expand = useCallback((value: boolean, focus = false): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (value) {
      void invokeHost('raise_island_topmost').catch(() => {})
      const skipIntermediate =
        rt.directJumpActive ||
        shouldSkipIntermediateHide({
          targetExpanded: true,
          fromPulse: !!o.activePulseBanner,
          fromInlineCard: o.orcaAccountCardOpen,
          hoverClosing: o.hoverClosing
        })
      rt.directJumpActive = skipIntermediate
      if (skipIntermediate && !o.hostExpanded) {
        o.armDirectJumpHold()
      }
      o.setUrgentFeedback(false)
      o.setOrcaAccountCardOpen(false)
      o.clearPulse()
      if (!o.hostExpanded && !o.mailSelected && !o.orcaActivityOpen && !o.questionCardOpen) {
        o.setMailSelected(o.newMail.length > 0)
      }
      rt.closeCommitted = false
      rt.reenterAfterClose = false
      rt.leftAfterExpand = false
      cancelHoverClose()
    } else {
      o.hideAppNameTip()
      o.clearDirectJumpHold()
      rt.directJumpActive = false
      cancelTabHover()
      if (rt.closeCommitted) return
      clearTimeout(rt.closeTimer)
      o.setHoverClosing(true)
      rt.closeCommitted = true
    }
    cancelHover()
    clearTimeout(rt.leaveTimer)
    clearPostDropCollapseTimer()
    rt.visibilityIntent = rt.visibilityIntent
      .catch(() => {})
      .then(async () => {
        if (optRef.current.isDisposed()) return
        await invokeHost('set_island_expanded', { expanded: value, focus })
      })
      .catch(error => {
        optRef.current.clearDirectJumpHold()
        rt.directJumpActive = false
        rt.closeCommitted = false
        rt.reenterAfterClose = false
        cancelHoverClose()
        pushToast(String(error), 'error')
      })
  }, [cancelHover, cancelHoverClose, cancelTabHover, clearPostDropCollapseTimer])

  const startHoverClose = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    clearPostDropCollapseTimer()
    if (!o.hostExpanded || o.hoverClosing || editing()) return
    o.setHoverClosing(true)
    rt.closeTimer = setTimeout(() => {
      const cur = optRef.current
      if (!cur.hoverClosing) return
      if (cur.hovering || editing()) cancelHoverClose()
      else expand(false)
    }, o.collapseMs + 34)
  }, [cancelHoverClose, clearPostDropCollapseTimer, editing, expand])

  const schedulePostDropCollapse = useCallback((delayMs: number): void => {
    const o = optRef.current
    const rt = rtRef.current
    clearPostDropCollapseTimer()
    if (delayMs <= 0) return
    if (
      !shouldSchedulePostDropCollapse({
        expanded: o.hostExpanded || o.expanded,
        hovering: o.hovering,
        pinned: o.pinned,
        editing: editing()
      })
    ) {
      return
    }
    rt.postDropCollapseTimer = setTimeout(() => {
      rt.postDropCollapseTimer = undefined
      const cur = optRef.current
      if (cur.isDisposed()) return
      if (
        !shouldSchedulePostDropCollapse({
          expanded: cur.hostExpanded || cur.expanded,
          hovering: cur.hovering,
          pinned: cur.pinned,
          editing: editing()
        })
      ) {
        return
      }
      startHoverClose()
    }, delayMs)
  }, [clearPostDropCollapseTimer, editing, startHoverClose])

  const selectPage = useCallback(async (value: IslandPageKey): Promise<void> => {
    const o = optRef.current
    o.setMailSelected(false)
    o.setOrcaActivityOpen(false)
    closeOcrPanel()
    await selectIslandPage(value, document.hasFocus())
  }, [])

  const onTabClick = useCallback((target: IslandPageKey): void => {
    cancelTabHover()
    void selectPage(target)
  }, [cancelTabHover, selectPage])

  const onTabHoverEnter = useCallback((target: IslandPageKey): void => {
    const o = optRef.current
    const rt = rtRef.current
    cancelTabHover()
    if (!o.expanded || o.blockingApproval || o.viewingMail || o.viewingOrcaActivity || o.ocrPanelOpen) return
    if (o.isAppDragActive() || o.isContextMenuOpen() || target === o.page) return
    const delay = resolveTabSwitchDelay('hover', o.motionReduced)
    rt.tabHoverTimer = setTimeout(() => {
      rt.tabHoverTimer = undefined
      const cur = optRef.current
      if (
        cur.expanded &&
        !cur.blockingApproval &&
        !cur.viewingMail &&
        !cur.viewingOrcaActivity &&
        !cur.ocrPanelOpen &&
        !cur.isAppDragActive() &&
        !cur.isContextMenuOpen() &&
        cur.page !== target
      ) {
        void selectPage(target)
      }
    }, delay)
  }, [cancelTabHover, selectPage])

  const handleOcrToolbarClick = useCallback((): void => {
    const o = optRef.current
    if (o.hasOcrCache) {
      o.setMailSelected(false)
      o.setOrcaActivityOpen(false)
      openOcrPanel()
      return
    }
    void startScreenOcr()
  }, [])

  const focusOrcaFromBadge = useCallback(async (): Promise<void> => {
    const o = optRef.current
    o.clearPulse('orca')
    try {
      await invokeHost('focus_orca_window')
    } catch (error) {
      o.showFeedback('app-error', '切回 Orca 失败', String(error))
    }
  }, [])

  const openQuestionCard = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (!o.pendingPrompts.length) return
    o.setMailSelected(false)
    o.setOrcaActivityOpen(false)
    closeOcrPanel()
    o.setQuestionCardOpen(true)
    rt.manualCollapseUntil = 0
    rt.directJumpActive = shouldSkipIntermediateHide({
      targetExpanded: true,
      fromPulse: !!o.activePulseBanner,
      fromInlineCard: o.orcaAccountCardOpen,
      hoverClosing: o.hoverClosing
    })
    expand(true, true)
  }, [expand])

  const stopDismissSpring = useCallback((): void => {
    rtRef.current.dismissTween?.kill()
    rtRef.current.dismissTween = null
  }, [])

  const applyDismissVisual = useCallback((offsetY: number, scaleY: number, dragging: boolean, ready: boolean): void => {
    const o = optRef.current
    const geom = o.getGeometry()
    geom.dismissProxy.y = offsetY
    geom.dismissProxy.scaleY = scaleY
    geom.syncDismissTransform()
    const surface = geom.dismissSurfaceEl()
    if (surface) surface.classList.toggle('dismiss-dragging', dragging)
    const handle = o.dismissHandleRef.current
    if (handle) {
      handle.classList.toggle('dragging', dragging)
      handle.classList.toggle('ready', ready)
    }
  }, [])

  const resetDismissStateAfterMotion = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    const geom = o.getGeometry()
    stopDismissSpring()
    rt.dismissCurrentY = 0
    geom.dismissSession = undefined
    geom.dismissProxy.y = 0
    geom.dismissProxy.scaleY = 1
    if (!o.isSplit || o.expanded) {
      geom.syncDismissTransform()
    }
    o.panelRef.current?.classList.remove('dismiss-dragging')
    o.cardShellElRef.current?.classList.remove('dismiss-dragging')
    const handle = o.dismissHandleRef.current
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
  }, [stopDismissSpring])

  const clearDismissVisual = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    const geom = o.getGeometry()
    stopDismissSpring()
    rt.dismissCurrentY = 0
    geom.dismissSession = undefined
    geom.pendingDismissReset = false
    geom.dismissProxy.y = 0
    geom.dismissProxy.scaleY = 1
    if (!o.isSplit || o.expanded) {
      geom.syncDismissTransform()
    } else if (o.panelRef.current) {
      gsap.set(o.panelRef.current, { clearProps: 'transform,translate,x,y,scale,scaleX,scaleY' })
    }
    o.panelRef.current?.classList.remove('dismiss-dragging')
    o.cardShellElRef.current?.classList.remove('dismiss-dragging')
    const handle = o.dismissHandleRef.current
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
  }, [stopDismissSpring])

  const collapseNow = useCallback((clearPin = true, preserveDismissOffset = false): void => {
    const o = optRef.current
    const rt = rtRef.current
    const geom = o.getGeometry()
    o.closeContextMenu()
    o.cancelAppDrag(true)
    closeAnyOpenThemedSelect(o.elementRef.current)
    stopDismissSpring()
    geom.dismissSession = undefined
    o.panelRef.current?.classList.remove('dismiss-dragging')
    o.cardShellElRef.current?.classList.remove('dismiss-dragging')
    const handle = o.dismissHandleRef.current
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
    if (preserveDismissOffset && Math.abs(geom.dismissProxy.y) > 0.05) {
      geom.pendingDismissReset = true
    } else if (Math.abs(geom.dismissProxy.y) > 0.05 || Math.abs(geom.dismissProxy.scaleY - 1) > 0.001) {
      clearDismissVisual()
    } else {
      rt.dismissCurrentY = 0
      geom.pendingDismissReset = true
    }
    if (clearPin) o.setPinned(false)
    const active = document.activeElement
    if (active instanceof HTMLElement && o.elementRef.current?.contains(active)) active.blur()
    rt.manualCollapseUntil = performance.now() + 420
    expand(false)
  }, [clearDismissVisual, expand, stopDismissSpring])

  const closeQuestionCard = useCallback((): void => {
    optRef.current.setQuestionCardOpen(false)
    collapseNow(true)
  }, [collapseNow])

  const openOrcaActivityCard = useCallback((activityId?: string): void => {
    const o = optRef.current
    const rt = rtRef.current
    const targetId = activityId || o.selectedOrcaActivityId || o.orcaActivities[0]?.id || null
    if (targetId) {
      o.setSelectedOrcaActivityId(targetId)
      o.setOrcaActivities(markOrcaActivityRead(o.orcaActivities, targetId))
    }
    o.setMailSelected(false)
    o.setQuestionCardOpen(false)
    closeOcrPanel()
    o.setOrcaActivityOpen(true)
    rt.manualCollapseUntil = 0
    rt.directJumpActive = shouldSkipIntermediateHide({
      targetExpanded: true,
      fromPulse: !!o.activePulseBanner,
      fromInlineCard: o.orcaAccountCardOpen,
      hoverClosing: o.hoverClosing
    })
    expand(true, true)
  }, [expand])

  const selectOrcaActivity = useCallback((id: string): void => {
    const o = optRef.current
    o.setSelectedOrcaActivityId(id)
    o.setOrcaActivities(markOrcaActivityRead(o.orcaActivities, id))
  }, [])

  const markAllOrcaRead = useCallback((): void => {
    const o = optRef.current
    o.setOrcaActivities(markAllOrcaActivitiesRead(o.orcaActivities))
  }, [])

  const clearAllOrcaActivities = useCallback((): void => {
    const o = optRef.current
    o.setOrcaActivities(clearOrcaActivities())
    o.setSelectedOrcaActivityId(null)
    o.setOrcaActivityOpen(false)
  }, [])

  const handleActivateOrcaProject = useCallback(async (selector: string | null, projectName: string): Promise<void> => {
    const o = optRef.current
    try {
      await activateOrcaWorktree(selector)
      o.showFeedback('app-launched', `已切至 ${projectName}`)
    } catch (error) {
      o.showFeedback('app-error', `切至 ${projectName} 失败`, String(error))
    }
  }, [])

  const handleApprovalAnswer = useCallback(
    async (
      id: string,
      decision: ApprovalAnswer,
      meta?: {
        replyMode: 'direct' | 'jump-confirm'
        answersText?: string
        worktreeSelector?: string | null
        roleLabel?: string
      }
    ): Promise<void> => {
      const o = optRef.current
      const ok = await o.answerApproval(id, decision)
      if (!ok) return
      const isJump = meta?.replyMode === 'jump-confirm' && decision !== 'delegate'
      if (isJump) {
        void activateOrcaWorktree(meta?.worktreeSelector ?? null).catch(error => {
          pushToast(String(error), 'error')
        })
      }
      const remaining = optRef.current.pendingPrompts.filter(p => p.id !== id).length
      if (remaining === 0) {
        optRef.current.setQuestionCardOpen(false)
        collapseNow(false)
        if (decision !== 'delegate') {
          const doneText = isJump
            ? '已复制答案并跳转项目'
            : meta?.roleLabel?.includes('子代理')
              ? '已回复 · 已唤醒子代理'
              : meta?.roleLabel?.includes('决策门')
                ? '已放行决策门'
                : '已提交回答'
          optRef.current.showFeedback('copied', doneText)
        }
      }
    },
    [collapseNow]
  )

  const openWechat = useCallback(async (): Promise<void> => {
    useHubStore.setState(prev => ({ ui: { ...prev.ui, wechatAttention: false } }))
    try {
      await invokeHost('open_existing_wechat')
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  const handlePulseAction = useCallback(
    async (item: NotificationPulseItem | null = optRef.current.notificationPulse): Promise<void> => {
      const o = optRef.current
      const rt = rtRef.current
      if (!item) return
      const fromPulse = item.phase === 'pulse'
      if (item.action === 'open-orca-activity') {
        openOrcaActivityCard(item.activityId)
        return
      }
      if (item.action === 'open-mail') {
        o.setMailSelected(true)
        o.setOrcaActivityOpen(false)
        closeOcrPanel()
        rt.manualCollapseUntil = 0
        rt.directJumpActive = shouldSkipIntermediateHide({
          targetExpanded: true,
          fromPulse,
          fromInlineCard: o.orcaAccountCardOpen,
          hoverClosing: o.hoverClosing
        })
        expand(true, true)
        return
      }
      if (item.action === 'open-wechat') {
        o.clearPulse(item.source)
        o.setOrcaAccountCardOpen(false)
        await openWechat()
        return
      }
      if (item.action === 'focus-orca') {
        o.clearPulse(item.source)
        o.setOrcaAccountCardOpen(false)
        await focusOrcaFromBadge()
        return
      }
      rt.manualCollapseUntil = 0
      rt.directJumpActive = fromPulse
      expand(true, true)
    },
    [expand, focusOrcaFromBadge, openOrcaActivityCard, openWechat]
  )

  const openPackConsoleFromCapsule = useCallback(async (): Promise<void> => {
    const o = optRef.current
    const rt = rtRef.current
    closeOcrPanel()
    o.setMailSelected(false)
    await selectPage('pack')
    rt.manualCollapseUntil = 0
    if (!optRef.current.expanded) expand(true, true)
  }, [expand, selectPage])

  const copyQuickMailCode = useCallback(async (): Promise<void> => {
    const o = optRef.current
    const item = o.quickMailCode
    if (!item?.code || o.copyingQuickCode) return
    o.setCopyingQuickCode(true)
    try {
      await invokeHost('mail_action', { id: item.id, action: 'copy-code' })
      const curSeen = optRef.current.seenMail
      if (!curSeen.includes(item.id)) optRef.current.setSeenMail([...curSeen, item.id])
      optRef.current.showFeedback('copied', `验证码 ${item.code} 已复制`)
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      optRef.current.setCopyingQuickCode(false)
    }
  }, [])

  const clearQuickOcr = useCallback((): void => {
    clearTimeout(rtRef.current.quickOcrTimer)
    rtRef.current.quickOcrTimer = undefined
    optRef.current.setQuickOcrClip(null)
    optRef.current.setHoveringQuickAction(false)
  }, [])

  const scheduleQuickOcrExpire = useCallback((delayMs = 15000): void => {
    clearTimeout(rtRef.current.quickOcrTimer)
    rtRef.current.quickOcrTimer = setTimeout(() => {
      const cur = optRef.current
      if (cur.hoveringQuickAction || cur.hovering) {
        scheduleQuickOcrExpire(4000)
        return
      }
      clearQuickOcr()
    }, delayMs)
  }, [clearQuickOcr])

  const showQuickImageOcr = useCallback((payload: QuickImageOcrPayload): void => {
    const o = optRef.current
    if (!payload?.clipId || o.tucked || o.blockingApproval) return
    o.clearFeedback()
    o.setQuickOcrClip(payload)
    scheduleQuickOcrExpire(15000)
  }, [scheduleQuickOcrExpire])

  const triggerQuickImageOcr = useCallback(async (): Promise<void> => {
    const target = optRef.current.quickOcrClip
    clearQuickOcr()
    if (!target?.clipId) return
    optRef.current.setMailSelected(false)
    rtRef.current.manualCollapseUntil = 0
    expand(true, true)
    await runClipboardOcr(target.clipId)
  }, [clearQuickOcr, expand])

  const triggerQuickImagePin = useCallback(async (): Promise<void> => {
    const target = optRef.current.quickOcrClip
    clearQuickOcr()
    if (!target?.clipId) return
    try {
      await invokeHost('open_pin_image', { source: 'clipboard', id: target.clipId })
    } catch (error) {
      optRef.current.showFeedback('app-error', '贴图失败', String(error))
    }
  }, [clearQuickOcr])

  const adjustCapsuleVolume = useCallback(async (deltaY: number): Promise<void> => {
    const rt = rtRef.current
    const step = deltaY < 0 ? 5 : -5
    if (rt.volumeBusy) return
    rt.volumeBusy = true
    try {
      const snapshot = await invokeHost<{
        sessions: { id: string; name: string; volume: number; muted: boolean }[]
      }>('list_audio_sessions')
      const target = snapshot.sessions[0]
      if (!target) {
        optRef.current.showFeedback('translation-error', '暂无活动音频')
        return
      }
      const nextVol = Math.max(0, Math.min(100, Math.round(target.volume + step)))
      const actual = await invokeHost<{ volume: number }>('update_audio_session', {
        id: target.id,
        volume: nextVol,
        muted: nextVol === 0
      })
      optRef.current.showFeedback('copied', `${target.name} ${Math.round(actual.volume)}%`)
    } catch {
      optRef.current.showFeedback('translation-error', '音量读取失败')
    } finally {
      rt.volumeBusy = false
    }
  }, [])

  const leave = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    o.setHovering(false)
    o.setHoveringQuickAction(false)
    rt.reenterAfterClose = false
    rt.manualCollapseUntil = 0
    rt.lastPointerSample = null
    o.dodge.lastDomPointerRef.current = null
    o.dodge.lastDomApproachRef.current = 'none'
    cancelHover()
    clearTimeout(rt.leaveTimer)
    clearPostDropCollapseTimer()
    const leaveMs = useHubStore.getState().ui.islandLeaveMs
    rt.leaveTimer = setTimeout(() => {
      const cur = optRef.current
      if (!cur.hovering && cur.orcaAccountCardOpen && !cur.switchingOrcaAccountId) {
        cur.setOrcaAccountCardOpen(false)
      }
      if (!cur.hovering && cur.isOrcaQuickCardOpen?.()) {
        cur.closeOrcaQuickCard?.()
      }
      if (cur.hovering || editing()) return
      startHoverClose()
    }, leaveMs)
  }, [cancelHover, clearPostDropCollapseTimer, editing, startHoverClose])

  const startDismissSnapBack = useCallback((_initialVelocityPxPerSec: number): void => {
    const o = optRef.current
    const rt = rtRef.current
    const geom = o.getGeometry()
    stopDismissSpring()
    if (o.motionReduced || Math.abs(rt.dismissCurrentY) < 0.05) {
      clearDismissVisual()
      return
    }
    const snapTransition = o.motionPreset.dismissSnap
    rt.dismissTween = gsap.to(geom.dismissProxy, {
      y: 0,
      scaleY: 1,
      duration: Math.max(0.001, snapTransition.duration),
      ease: snapTransition.ease,
      onUpdate: geom.syncDismissTransform,
      onComplete: () => {
        rt.dismissTween = null
        if (!optRef.current.isDisposed() && !geom.dismissSession) {
          rt.dismissCurrentY = 0
          applyDismissVisual(0, 1, false, false)
        }
      }
    })
  }, [applyDismissVisual, clearDismissVisual, stopDismissSpring])

  const computeDismissVelocity = (samples: { y: number; ts: number }[], now: number): number => {
    const recent = samples.filter(item => now - item.ts <= 110)
    const latest = recent.at(-1)
    if (!latest || now - latest.ts > 80 || recent.length < 2) return 0
    const first = recent[0]
    const dt = Math.max(8, latest.ts - first.ts)
    const velocity = ((latest.y - first.y) / dt) * 1000
    return Math.max(-2000, Math.min(2000, velocity))
  }

  const beginDismissDrag = useCallback((event: PointerEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (event.button !== 0 || !event.isPrimary || !o.expanded || o.blockingApproval) return
    const geom = o.getGeometry()
    o.closeContextMenu()
    o.cancelAppDrag(true)
    const handle = event.currentTarget as HTMLButtonElement | null
    if (!handle) return
    const liveOffset = geom.dismissProxy.y
    rt.dismissCurrentY = liveOffset
    stopDismissSpring()
    o.setPressed(true)
    cancelHover()
    clearTimeout(rt.leaveTimer)
    cancelHoverClose()
    rt.suppressDismissClick = false
    const ts = event.timeStamp || performance.now()
    geom.dismissSession = {
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      baseOffsetY: liveOffset,
      moved: Math.abs(liveOffset) > 1,
      samples: [{ y: event.clientY, ts }],
      lastOffsetY: liveOffset
    }
    handle.setPointerCapture(event.pointerId)
    handle.classList.add('dragging')
  }, [cancelHover, cancelHoverClose, stopDismissSpring])

  const endDismissDrag = useCallback((event: PointerEvent, cancelled = false): void => {
    const o = optRef.current
    const rt = rtRef.current
    const geom = o.getGeometry()
    const session = geom.dismissSession
    if (!session || event.pointerId !== session.pointerId) return
    geom.dismissSession = undefined
    if (session.handle.hasPointerCapture(session.pointerId)) {
      session.handle.releasePointerCapture(session.pointerId)
    }
    o.setPressed(false)
    const now = event.timeStamp || performance.now()
    const velocityPxPerSec = cancelled ? 0 : computeDismissVelocity(session.samples, now)

    if (!cancelled && !session.moved && Math.abs(session.baseOffsetY) < 2) {
      rt.suppressDismissClick = true
      collapseNow(true)
      return
    }

    if (!cancelled && shouldCommitDismiss(session.lastOffsetY, velocityPxPerSec, session.moved, o.motionReduced)) {
      rt.suppressDismissClick = true
      collapseNow(true, true)
      return
    }

    rt.suppressDismissClick = session.moved
    startDismissSnapBack(velocityPxPerSec)
    if (!o.hovering && rt.leftAfterExpand) leave()
  }, [collapseNow, leave, startDismissSnapBack])

  const moveDismissDrag = useCallback((event: PointerEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    const session = o.getGeometry().dismissSession
    if (!session || event.pointerId !== session.pointerId) return
    if (!(event.buttons & 1)) {
      endDismissDrag(event, false)
      return
    }
    const dx = event.clientX - session.startX
    const dy = event.clientY - session.startY
    if (!session.moved) {
      if (Math.abs(dy) < 6 && Math.hypot(dx, dy) < 6) return
      if (Math.abs(dy) < 6 && Math.abs(dx) >= 6) return
      session.moved = true
    }
    const ts = event.timeStamp || performance.now()
    session.samples.push({ y: event.clientY, ts })
    if (session.samples.length > 10) session.samples.shift()
    const pull = computeDismissPull(session.baseOffsetY + dy)
    rt.dismissCurrentY = pull.offsetY
    session.lastOffsetY = pull.offsetY
    const visualY = o.motionReduced ? 0 : pull.offsetY
    const visualScale = o.motionReduced ? 1 : pull.scaleY
    applyDismissVisual(visualY, visualScale, true, pull.ready)
  }, [applyDismissVisual, endDismissDrag])

  const onDismissClick = useCallback((): void => {
    if (rtRef.current.suppressDismissClick) {
      rtRef.current.suppressDismissClick = false
      return
    }
    collapseNow(true)
  }, [collapseNow])

  const activateCapsule = useCallback((event: MouseEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (o.windowDrag.consumeClick(event)) return
    if (o.blockingApproval) return
    if (!o.expanded && o.questionCapsulePrompt) {
      openQuestionCard()
      return
    }
    if (!o.expanded && o.activePulseBanner) {
      void handlePulseAction(o.activePulseBanner)
      return
    }
    if (o.expanded) {
      o.setOrcaAccountCardOpen(false)
      collapseNow(true)
    } else {
      clearQuickOcr()
      rt.manualCollapseUntil = 0
      expand(true, true)
    }
  }, [clearQuickOcr, collapseNow, expand, handlePulseAction, openQuestionCard])

  const scheduleHoverOpen = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    const hub = useHubStore.getState()
    if (
      trayDrawerBlocksHover() ||
      o.dropZoneMorphActive ||
      o.receivingFiles ||
      o.orcaAccountCardOpen ||
      o.isOrcaQuickCardOpen?.() ||
      o.hasLivingReceipt?.() ||
      o.hoveringQuickAction ||
      o.activePulseBanner ||
      o.questionCapsulePrompt ||
      performance.now() < rt.manualCollapseUntil
    ) {
      return
    }
    if (
      !shouldAllowHoverExpand({
        avoidFullscreen: hub.ui.islandAppearance.avoidFullscreen,
        expanded: o.expanded,
        tucked: o.tucked,
        isDesktop: true,
        dodgeMode: o.dodge.dodgeState.mode,
        domApproach: o.dodge.lastDomApproachRef.current
      })
    ) {
      return
    }
    const delayMs = o.tucked
      ? Math.max(hub.ui.islandHoverMs, 420)
      : o.showQuickOcr
        ? Math.max(hub.ui.islandHoverMs, 900)
        : hub.ui.islandHoverMs
    rt.hoverTimer = setTimeout(() => {
      rt.hoverTimer = undefined
      const cur = optRef.current
      const curHub = useHubStore.getState()
      const stillHovering = cur.hovering && (!cur.elementRef.current || cur.elementRef.current.matches(':hover'))
      if (!stillHovering) {
        cur.setHovering(false)
        return
      }
      if (
        !shouldAllowHoverExpand({
          avoidFullscreen: curHub.ui.islandAppearance.avoidFullscreen,
          expanded: cur.expanded,
          tucked: cur.tucked,
          isDesktop: true,
          dodgeMode: cur.dodge.dodgeState.mode,
          domApproach: cur.dodge.lastDomApproachRef.current
        })
      ) {
        return
      }
      if (
        !trayDrawerBlocksHover() &&
        !cur.dropZoneMorphActive &&
        !cur.receivingFiles &&
        !cur.pressed &&
        !cur.isContextMenuOpen() &&
        !cur.orcaAccountCardOpen &&
        !cur.isOrcaQuickCardOpen?.() &&
        !cur.hasLivingReceipt?.() &&
        !cur.hoveringQuickAction &&
        !cur.activePulseBanner &&
        !cur.questionCapsulePrompt &&
        performance.now() >= rt.manualCollapseUntil
      ) {
        rt.hoverExpanding = true
        expand(true)
      }
    }, delayMs)
  }, [expand, trayDrawerBlocksHover])

  const trackPointerSpeed = useCallback((event: PointerEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    if (o.windowDragging && !(event.buttons & 1)) {
      o.setWindowDragging(false)
      o.setPressed(false)
    }
    const vpRect = o.viewportRef.current?.getBoundingClientRect()
    if (vpRect) {
      o.dodge.lastDomPointerRef.current = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
    }
    const now = performance.now()
    if (rt.lastPointerSample) {
      const dt = Math.max(8, now - rt.lastPointerSample.ts)
      const dist = Math.hypot(event.clientX - rt.lastPointerSample.x, event.clientY - rt.lastPointerSample.y)
      const velocity = dist / dt
      const threshold = o.tucked ? 0.45 : 0.9
      if (
        velocity > threshold &&
        o.hovering &&
        !o.hostExpanded &&
        !trayDrawerBlocksHover() &&
        !o.orcaAccountCardOpen &&
        !o.isOrcaQuickCardOpen?.() &&
        !o.hoveringQuickAction
      ) {
        cancelHover()
        scheduleHoverOpen()
      }
    }
    rt.lastPointerSample = { x: event.clientX, y: event.clientY, ts: now }
  }, [cancelHover, scheduleHoverOpen, trayDrawerBlocksHover])

  const enter = useCallback((event?: MouseEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    const avoidOff = !useHubStore.getState().ui.islandAppearance.avoidFullscreen
    if (avoidOff && !o.expanded && !o.tucked) {
      if (o.dodge.dodgeState.mode === 'slide-away' || o.dodge.dodgeState.mode === 'passthrough') {
        o.setHovering(false)
        cancelHover()
        return
      }
      const vpRect = o.viewportRef.current?.getBoundingClientRect()
      if (event && vpRect) {
        const enterPoint: LogicalPoint = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
        o.dodge.lastDomApproachRef.current = classifyDomApproach(
          o.dodge.lastDomPointerRef.current,
          enterPoint,
          o.dodge.capsuleBaseRect
        )
        o.dodge.lastDomPointerRef.current = enterPoint
      } else {
        o.dodge.lastDomApproachRef.current = 'none'
      }
    } else {
      o.dodge.lastDomApproachRef.current = 'bottom'
    }
    o.setHovering(true)
    rt.leftAfterExpand = false
    o.setAvailableWidth(window.screen.availWidth)
    cancelHover()
    clearTimeout(rt.leaveTimer)
    clearPostDropCollapseTimer()
    o.pausePulseCountdown(true)
    if (o.blockingApproval) return
    if (rt.closeCommitted) {
      rt.reenterAfterClose = shouldRecordReenterAfterClose(trayDrawerBlocksHover())
      return
    }
    if (o.hoverClosing) cancelHoverClose()
    if (
      !trayDrawerBlocksHover() &&
      !o.hostExpanded &&
      !o.dropZoneMorphActive &&
      !o.receivingFiles &&
      !o.isContextMenuOpen() &&
      !o.orcaAccountCardOpen &&
      !o.isOrcaQuickCardOpen?.() &&
      !o.hasLivingReceipt?.() &&
      !o.hoveringQuickAction &&
      !o.activePulseBanner &&
      !o.questionCapsulePrompt
    ) {
      scheduleHoverOpen()
    }
  }, [cancelHover, cancelHoverClose, clearPostDropCollapseTimer, scheduleHoverOpen, trayDrawerBlocksHover])

  const onMouseLeave = useCallback((): void => {
    const o = optRef.current
    const rt = rtRef.current
    o.dodge.lastDomPointerRef.current = null
    o.dodge.lastDomApproachRef.current = 'none'
    o.pausePulseCountdown(false)
    cancelTabHover()
    o.cancelOrcaRingHover()
    if (o.hostExpanded || rt.hoverExpanding) rt.leftAfterExpand = true
    const geom = o.getGeometry()
    if (rt.hoverExpanding && (!o.hostExpanded || geom.expandStaging)) {
      rt.hoverExpanding = false
      o.setHovering(false)
      cancelHover()
      clearTimeout(rt.leaveTimer)
      geom.cancelExpandStaging()
      expand(false)
      return
    }
    leave()
  }, [cancelHover, cancelTabHover, expand, leave])

  const focusout = useCallback((event: FocusEvent): void => {
    const o = optRef.current
    const rt = rtRef.current
    const nextFocused = event.relatedTarget as Node | null
    if (nextFocused && o.elementRef.current?.contains(nextFocused)) return
    queueMicrotask(() => {
      const cur = optRef.current
      if (!document.hasFocus()) cur.setComposing(false)
      const active = document.activeElement
      if (active instanceof Node && cur.elementRef.current?.contains(active)) return
      if (!cur.hovering && rt.leftAfterExpand) leave()
    })
  }, [leave])

  const openSeparateTranslation = useCallback(async (): Promise<void> => {
    try {
      await invokeHost('open_translation_window', { focus: true })
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  const launch = useCallback(async (id: string): Promise<void> => {
    const application = useHubStore.getState().apps.find(item => item.id === id)
    if (!application) return
    if (await launchApp(application)) expand(false)
  }, [expand])

  const launchFirstFilteredApp = useCallback((): void => {
    const first = optRef.current.filteredApps[0]
    if (first) void launch(first.id)
  }, [launch])

  const keydown = useCallback((event: KeyboardEvent): void => {
    const o = optRef.current
    if (event.defaultPrevented) return
    if (o.blockingApproval) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeQuestionCard()
      }
      return
    }
    if (event.isComposing || event.keyCode === 229) return
    const onApplicationsPage =
      o.page === 'applications' && !o.viewingMail && !o.viewingOrcaActivity && !o.ocrPanelOpen
    if (event.key === 'Escape') {
      if (useShelfStore.getState().quickLookOpen) return
      if (runTopEscapeLayer()) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      event.stopPropagation()
      if (o.isAppDragActive()) {
        event.preventDefault()
        o.cancelAppDrag(true)
        return
      }
      if (o.isContextMenuOpen()) {
        o.closeContextMenu()
        return
      }
      if (o.orcaAccountCardOpen) {
        o.setOrcaAccountCardOpen(false)
        return
      }
      if (o.isOrcaQuickCardOpen?.()) {
        o.closeOrcaQuickCard?.()
        return
      }
      if (o.viewingOrcaActivity) {
        o.setOrcaActivityOpen(false)
        return
      }
      if (onApplicationsPage && o.appSearch) {
        o.setAppSearch('')
        return
      }
      collapseNow(true)
      return
    }
    if (!o.expanded) return
    const target = event.target instanceof HTMLElement ? event.target : null
    const inTextField = !!target?.closest('input, textarea, select, [contenteditable="true"]')
    const inMenuOrControl = !!target?.closest(
      'button, a, [role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="separator"]'
    )

    const digit = Number(event.key)
    if (
      (event.altKey || (!inTextField && !onApplicationsPage)) &&
      !event.ctrlKey &&
      !event.metaKey &&
      Number.isInteger(digit) &&
      digit >= 1 &&
      digit <= o.sections.length
    ) {
      const section = o.sections[digit - 1]
      if (section) {
        event.preventDefault()
        void selectPage(section.value)
      }
      return
    }
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      const currentIdx = Math.max(0, o.sections.findIndex(item => item.value === o.page))
      const delta = event.key === 'ArrowRight' ? 1 : -1
      const next = o.sections[(currentIdx + delta + o.sections.length) % o.sections.length]
      if (next) void selectPage(next.value)
      return
    }
    if (event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      const nextPinned = !o.pinned
      o.setPinned(nextPinned)
      o.showFeedback('copied', nextPinned ? '已钉住展开' : '已取消钉住')
      return
    }
    if (
      onApplicationsPage &&
      !inTextField &&
      !inMenuOrControl &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      event.key.length === 1 &&
      /\S/.test(event.key)
    ) {
      event.preventDefault()
      const nextQuery = o.appSearch + event.key
      o.setAppSearch(nextQuery)
      const input = o.appSearchElRef.current
      if (input) {
        input.focus()
        queueMicrotask(() => {
          const end = nextQuery.length
          input.setSelectionRange(end, end)
        })
      }
    }
  }, [closeQuestionCard, collapseNow, selectPage])

  const scrollWheel = useCallback((event: WheelEvent): void => {
    const o = optRef.current
    const boundary = o.elementRef.current
    if (!boundary || event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey) return
    if (!o.expanded) {
      if (!o.tucked && !o.blockingApproval && Math.abs(event.deltaY) > 0) {
        event.preventDefault()
        if (useHubStore.getState().ui.islandAppearance.livingMotion !== false && o.onLivingWheelVolume) {
          void o.onLivingWheelVolume(event.deltaY)
        } else {
          void adjustCapsuleVolume(event.deltaY)
        }
      }
      return
    }
    let target = event.target instanceof Element ? event.target : null
    if (o.isContextMenuOpen() && !(target && o.contextMenuElRef.current?.contains(target))) {
      o.closeContextMenu()
    }
    if (target?.closest('select, input[type="number"], input[type="range"]')) return
    const horizontal = event.deltaX || (event.shiftKey ? event.deltaY : 0)
    const vertical = event.shiftKey ? 0 : event.deltaY
    while (target && boundary.contains(target)) {
      if (target instanceof HTMLElement) {
        const style = getComputedStyle(target)
        const line = parseFloat(style.lineHeight) || 16
        const dx = horizontal * (event.deltaMode === 1 ? line : event.deltaMode === 2 ? target.clientWidth : 1)
        const dy = vertical * (event.deltaMode === 1 ? line : event.deltaMode === 2 ? target.clientHeight : 1)
        const maxX = target.scrollWidth - target.clientWidth
        const maxY = target.scrollHeight - target.clientHeight
        const canX =
          /^(auto|scroll)$/.test(style.overflowX) &&
          maxX > 1 &&
          (dx > 0 ? target.scrollLeft < maxX - 0.5 : dx < 0 && target.scrollLeft > 0.5)
        const canY =
          /^(auto|scroll)$/.test(style.overflowY) &&
          maxY > 1 &&
          (dy > 0 ? target.scrollTop < maxY - 0.5 : dy < 0 && target.scrollTop > 0.5)
        if (canX || canY) {
          event.preventDefault()
          target.scrollBy({ left: canX ? dx : 0, top: canY ? dy : 0, behavior: 'instant' })
          return
        }
      }
      target = target.parentElement
    }
  }, [adjustCapsuleVolume])

  const handleExternalFileDrop = useCallback(async (event: FileDropEventPayload): Promise<void> => {
    const o = optRef.current
    const rt = rtRef.current
    const shelf = useShelfStore.getState()
    if (!canAcceptFileDrop({ shelfBusy: shelf.busy, blockingApproval: !!o.blockingApproval })) return

    if (event.kind === 'drop') {
      const now = performance.now()
      if (shouldIgnoreDuplicateDrop(rt.lastDropRecord, event.paths ?? [], now)) {
        o.setReceivingFiles(false)
        o.setDropZoneProximityActive?.(false)
        o.setDropZoneOleActive?.(false)
        return
      }
    }

    const decision = reduceFileDropEvent(
      {
        receivingFiles: o.receivingFiles,
        expanded: o.hostExpanded,
        page: o.page,
        hovering: o.hovering,
        editing: editing()
      },
      event
    )

    const useDropZonePod = Boolean(
      o.dropZoneMorphActive || (!o.hostExpanded && !o.expanded && !o.blockingApproval)
    )
    if (useDropZonePod) {
      if (event.kind === 'enter' || event.kind === 'over') {
        o.setReceivingFiles(true)
        if (event.kind === 'enter') o.setDropZoneOleActive?.(true)
        cancelHover()
        clearTimeout(rt.leaveTimer)
        clearPostDropCollapseTimer()
        cancelHoverClose()
        rt.closeCommitted = false
        rt.reenterAfterClose = false
        rt.hoverExpanding = false
        rt.leftAfterExpand = false
        rt.manualCollapseUntil = 0
        o.setMailSelected(false)
        o.setOrcaActivityOpen(false)
        o.setOrcaAccountCardOpen(false)
        closeOcrPanel()
        o.closeContextMenu()
        o.cancelAppDrag(true)
        closeShelfPreview()
        return
      }
      if (event.kind === 'leave') {
        o.setReceivingFiles(false)
        o.setDropZoneOleActive?.(false)
        return
      }
      o.setReceivingFiles(false)
      o.setDropZoneProximityActive?.(false)
      o.setDropZoneOleActive?.(false)
      if (decision.pathsToAdd.length) {
        rt.lastDropRecord = {
          signature: buildDropSignature(decision.pathsToAdd),
          atMs: performance.now()
        }
        closeShelfPreview()
        await addShelfFiles(decision.pathsToAdd)
        if (optRef.current.isDisposed()) return
        const latestShelf = useShelfStore.getState()
        if (latestShelf.error) {
          pushToast(latestShelf.error, 'error')
        } else {
          pushToast(`已收入 ${decision.pathsToAdd.length} 个文件`, 'success')
        }
      }
      return
    }

    o.setReceivingFiles(decision.nextReceivingFiles)

    if (decision.shouldCancelCollapseAndOverlays) {
      cancelHover()
      clearTimeout(rt.leaveTimer)
      clearPostDropCollapseTimer()
      cancelHoverClose()
      rt.closeCommitted = false
      rt.reenterAfterClose = false
      rt.hoverExpanding = false
      rt.leftAfterExpand = false
      rt.manualCollapseUntil = 0
      o.setMailSelected(false)
      o.setOrcaActivityOpen(false)
      o.setOrcaAccountCardOpen(false)
      closeOcrPanel()
      o.closeContextMenu()
      o.cancelAppDrag(true)
    }

    if (decision.shouldSwitchToFiles && !rt.fileDropSwitchInFlight) {
      rt.fileDropSwitchInFlight = true
      if (!o.hostExpanded) {
        o.armDirectJumpHold()
      }
      rt.visibilityIntent = rt.visibilityIntent
        .catch(() => {})
        .then(async () => {
          if (optRef.current.isDisposed()) return
          await invokeHost('select_island_page', { page: 'files', focus: false })
        })
        .catch(error => {
          optRef.current.clearDirectJumpHold()
          optRef.current.setReceivingFiles(false)
          pushToast(String(error), 'error')
        })
        .finally(() => {
          rt.fileDropSwitchInFlight = false
        })
      await rt.visibilityIntent
    } else if (decision.shouldSwitchToFiles && rt.fileDropSwitchInFlight) {
      await rt.visibilityIntent
    }

    if (decision.shouldClosePreview) {
      closeShelfPreview()
    }

    if (decision.pathsToAdd.length) {
      rt.lastDropRecord = {
        signature: buildDropSignature(decision.pathsToAdd),
        atMs: performance.now()
      }
      rt.leftAfterExpand = false
      await addShelfFiles(decision.pathsToAdd)
      if (optRef.current.isDisposed()) return
      schedulePostDropCollapse(decision.postDropCollapseDelayMs)
      return
    }

    if (
      event.kind === 'drop' &&
      shouldSchedulePostDropCollapse({
        expanded: optRef.current.hostExpanded || optRef.current.expanded,
        hovering: optRef.current.hovering,
        pinned: optRef.current.pinned,
        editing: editing()
      })
    ) {
      leave()
      return
    }

    if (decision.shouldScheduleLeave) {
      leave()
    }
  }, [cancelHover, cancelHoverClose, clearPostDropCollapseTimer, editing, leave, schedulePostDropCollapse])

  // Reactive watchers (ported from Vue watch effects)
  useEffect(() => {
    if (options.pendingPromptCount === 0 && options.questionCardOpen) {
      options.setQuestionCardOpen(false)
      if (options.hostExpanded) {
        collapseNow(false)
      }
    }
  }, [options.pendingPromptCount, options.questionCardOpen, options.hostExpanded, collapseNow])

  useEffect(() => {
    if (options.keepTaskOpen) {
      clearTimeout(rtRef.current.leaveTimer)
      if (!rtRef.current.closeCommitted) cancelHoverClose()
    } else if (options.hostExpanded && !options.hovering && rtRef.current.leftAfterExpand) {
      leave()
    }
  }, [options.keepTaskOpen, options.hostExpanded, options.hovering, cancelHoverClose, leave])

  useEffect(() => {
    const id = options.blockingApproval?.id
    if (id && id !== rtRef.current.prevBlockingId) {
      cancelHover()
      clearTimeout(rtRef.current.leaveTimer)
      cancelHoverClose()
    }
    rtRef.current.prevBlockingId = id
  }, [options.blockingApproval?.id, cancelHover, cancelHoverClose])

  useEffect(() => {
    const prev = rtRef.current.prevHostExpanded
    rtRef.current.prevHostExpanded = options.hostExpanded
    if (prev === options.hostExpanded) return

    const o = optRef.current
    const rt = rtRef.current
    const value = options.hostExpanded

    if (value) {
      o.setDropZoneProximityActive?.(false)
      o.setDropZoneOleActive?.(false)
    }

    o.dodge.lastDomPointerRef.current = null
    o.dodge.lastDomApproachRef.current = 'none'
    const shouldReopen = shouldReopenAfterHostCollapse({
      hostExpanded: value,
      hovering: o.hovering,
      reenterAfterClose: rt.reenterAfterClose,
      hoveringQuickAction: o.hoveringQuickAction,
      trayBlocked: trayDrawerBlocksHover()
    })
    o.clearDirectJumpHold()
    rt.closeCommitted = false
    rt.reenterAfterClose = false
    cancelHoverClose()

    if (value) {
      void invokeHost('ensure_bar_drop_target').catch(() => {})
      if (rt.hoverExpanding && !o.hovering) {
        rt.hoverExpanding = false
        o.getGeometry().cancelExpandStaging()
        expand(false)
      }
      return
    }

    rt.hoverExpanding = false
    rt.leftAfterExpand = false
    o.closeContextMenu()
    o.cancelAppDrag(true)
    closeAnyOpenThemedSelect(o.elementRef.current)
    const geom = o.getGeometry()
    if (o.geometryMoving || o.closingFromExpanded) {
      geom.pendingDismissReset = true
      if (o.mailSelected) geom.pendingMailClose = true
      if (o.orcaActivityOpen) geom.pendingOrcaActivityClose = true
    } else {
      clearDismissVisual()
      o.setMailSelected(false)
      o.setOrcaActivityOpen(false)
    }
    cancelHover()
    clearTimeout(rt.leaveTimer)
    o.setComposing(false)
    o.setPressed(false)
    if (shouldReopen) {
      rt.hoverExpanding = true
      expand(true)
    }
  }, [options.hostExpanded, cancelHover, cancelHoverClose, clearDismissVisual, expand, trayDrawerBlocksHover])

  useEffect(() => {
    const prevPage = rtRef.current.prevPage
    rtRef.current.prevPage = options.page
    if (prevPage === options.page) return

    const o = optRef.current
    const rt = rtRef.current
    o.closeContextMenu()
    o.hideAppNameTip()
    o.cancelAppDrag(true)
    o.setMailSelected(false)
    o.setOrcaActivityOpen(false)
    const prevIdx = o.sections.findIndex(item => item.value === prevPage)
    const nextIdx = o.sections.findIndex(item => item.value === options.page)
    if (prevIdx >= 0 && nextIdx >= 0) o.setPaneDir(nextIdx >= prevIdx ? 1 : -1)
    if (!rt.closeCommitted) cancelHoverClose()
    if (o.expanded && !o.motionReduced) {
      o.setPageSwitching(true)
      clearTimeout(rt.pageSwitchTimer)
      rt.pageSwitchTimer = setTimeout(() => {
        optRef.current.setPageSwitching(false)
      }, o.pageSwitchDuration())
    }
  }, [options.page, cancelHoverClose])

  useEffect(() => {
    if (!shelfBusy) {
      optRef.current.setPressed(false)
      if (!optRef.current.hovering && rtRef.current.leftAfterExpand) leave()
    }
  }, [shelfBusy, leave])

  useEffect(() => {
    if (rtRef.current.prevSuppressed === options.suppressed) return
    rtRef.current.prevSuppressed = options.suppressed
    const o = optRef.current
    const rt = rtRef.current
    const closingInProgress = o.closingFromExpanded || (o.geometryMoving && !o.expanded)
    if (closingInProgress) {
      o.getGeometry().pendingDismissReset = true
    } else {
      clearDismissVisual()
      cancelHoverClose()
    }
    clearQuickOcr()
    cancelHover()
    clearTimeout(rt.leaveTimer)
    clearPostDropCollapseTimer()
    if (!o.urgentFeedback) {
      o.clearFeedback()
    }
    if (!o.receivingFiles) {
      o.setHovering(false)
    }
    o.pausePulseCountdown(false)
    o.setPressed(false)
    o.setComposing(false)
    rt.reenterAfterClose = false
    o.setOrcaAccountCardOpen(false)
  }, [options.suppressed, cancelHover, cancelHoverClose, clearDismissVisual, clearPostDropCollapseTimer, clearQuickOcr])

  useEffect(() => {
    if (options.dropZoneMorphActive) {
      cancelHover()
      clearTimeout(rtRef.current.leaveTimer)
    }
  }, [options.dropZoneMorphActive, cancelHover])

  useEffect(() => {
    if (!trayDrawerOpening) return
    cancelHover()
    if (rtRef.current.hoverExpanding && !optRef.current.hostExpanded) {
      rtRef.current.hoverExpanding = false
    }
  }, [trayDrawerOpening, cancelHover])

  useEffect(() => {
    const prevPanel = rtRef.current.prevPanel
    rtRef.current.prevPanel = uiPanel
    if (prevPanel === uiPanel) return
    cancelHover()
    const o = optRef.current
    if (uiPanel === 'tray' && rtRef.current.hoverExpanding && !o.hostExpanded) {
      rtRef.current.hoverExpanding = false
    }
    if (
      shouldRescheduleHoverAfterTrayClose({
        prevPanel: prevPanel ?? null,
        panel: uiPanel ?? null,
        hovering: o.hovering,
        hostExpanded: o.hostExpanded,
        hoveringQuickAction: o.hoveringQuickAction,
        trayBlocked: trayDrawerBlocksHover()
      })
    ) {
      scheduleHoverOpen()
    }
  }, [uiPanel, cancelHover, scheduleHoverOpen, trayDrawerBlocksHover])

  // Native Tauri & window event listeners
  useEffect(() => {
    let cancelled = false
    let stopFileDrop: (() => void) | undefined
    let stopNativeFileDrop: (() => void) | undefined
    let stopDragProximity: (() => void) | undefined
    let stopShelf: (() => void) | undefined
    let stopWindowBlur: (() => void) | undefined
    let stopOcrResult: (() => void) | undefined
    let stopOcrError: (() => void) | undefined
    let stopQuickImageOcr: (() => void) | undefined

    const handleWindowBlur = () => {
      const o = optRef.current
      o.closeContextMenu()
      o.onWindowBlur?.()
      o.cancelAppDrag(true)
      cancelTabHover()
      closeAnyOpenThemedSelect(o.elementRef.current)
      if (o.orcaAccountCardOpen) o.setOrcaAccountCardOpen(false)
      const hub = useHubStore.getState()
      const shelf = useShelfStore.getState()
      const allowed = shouldAutoCollapseOnWindowBlur({
        expanded: o.expanded,
        pinned: o.pinned,
        hasApproval: !!o.blockingApproval,
        shelfBusy: shelf.busy,
        receivingFiles: o.receivingFiles,
        composing: o.composing,
        translationLoading:
          hub.translation.status === 'loading' || (o.ocrPanelOpen && hub.ocr.status === 'loading'),
        previewKeepOpen: false
      })
      if (!allowed) return
      collapseNow(false)
    }

    const handleThemedSelectClosed = (event: Event) => {
      const o = optRef.current
      const detail = (event as CustomEvent<{ trigger?: HTMLElement | null }>).detail
      if (!detail?.trigger || !o.elementRef.current?.contains(detail.trigger)) return
      queueMicrotask(() => {
        const cur = optRef.current
        if (cur.isDisposed() || !cur.expanded) return
        if (cur.elementRef.current?.matches(':hover')) {
          cur.setHovering(true)
          clearTimeout(rtRef.current.leaveTimer)
        } else if (!editing()) {
          leave()
        }
      })
    }

    const handlePointerUp = () => {
      const o = optRef.current
      const wasPressed = o.pressed
      o.setPressed(false)
      if (wasPressed && !o.hovering && rtRef.current.leftAfterExpand) leave()
    }

    void subscribeShelf()
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopShelf = off
      })
      .catch(() => {
        useShelfStore.setState({ error: '暂时无法同步中转文件状态' })
      })

    void invokeHost('ensure_bar_drop_target').catch(() => {})

    void listenHost<{ kind: 'enter' | 'over' | 'drop' | 'leave'; paths?: string[] }>(
      'island-file-drop',
      payload => {
        void handleExternalFileDrop({ kind: payload.kind, paths: payload.paths })
      }
    )
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopNativeFileDrop = off
      })
      .catch(() => {})

    void listenHost<{ active: boolean; source?: string }>('island-drag-proximity', payload => {
      if (payload.source === 'ole') {
        optRef.current.setDropZoneOleActive?.(Boolean(payload.active))
      } else {
        optRef.current.setDropZoneProximityActive?.(Boolean(payload.active))
      }
    })
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopDragProximity = off
      })
      .catch(() => {})

    void getCurrentWebview()
      .onDragDropEvent(async ({ payload }) => {
        if (payload.type === 'enter') {
          await handleExternalFileDrop({ kind: 'enter', paths: payload.paths })
        } else if (payload.type === 'over') {
          await handleExternalFileDrop({ kind: 'over' })
        } else if (payload.type === 'drop') {
          await handleExternalFileDrop({ kind: 'drop', paths: payload.paths })
        } else {
          await handleExternalFileDrop({ kind: 'leave' })
        }
      })
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopFileDrop = off
      })
      .catch(() => {})

    void listenHost<OcrResultEvent>('island-ocr-result', payload => {
      optRef.current.setMailSelected(false)
      applyOcrResult(payload)
    })
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopOcrResult = off
      })
      .catch(() => {})

    void listenHost<string>('island-ocr-error', message => {
      optRef.current.setMailSelected(false)
      applyOcrError(message, 'screen')
    })
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopOcrError = off
      })
      .catch(() => {})

    void listenHost<QuickImageOcrPayload>('island-quick-image-ocr', showQuickImageOcr)
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopQuickImageOcr = off
      })
      .catch(() => {})

    void listenHost<void>('island-window-blur', handleWindowBlur)
      .then(off => {
        if (cancelled || optRef.current.isDisposed()) off()
        else stopWindowBlur = off
      })
      .catch(() => {})

    window.addEventListener('hub:themed-select-closed', handleThemedSelectClosed)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)

    return () => {
      cancelled = true
      const rt = rtRef.current
      cancelHover()
      clearTimeout(rt.leaveTimer)
      clearPostDropCollapseTimer()
      clearTimeout(rt.quickOcrTimer)
      cancelTabHover()
      stopOcrResult?.()
      stopOcrError?.()
      stopQuickImageOcr?.()
      stopWindowBlur?.()
      stopNativeFileDrop?.()
      stopDragProximity?.()
      stopFileDrop?.()
      stopShelf?.()
      clearDismissVisual()
      clearTimeout(rt.closeTimer)
      clearTimeout(rt.pageSwitchTimer)
      window.removeEventListener('hub:themed-select-closed', handleThemedSelectClosed)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
    }
  }, [
    cancelHover,
    cancelTabHover,
    clearDismissVisual,
    clearPostDropCollapseTimer,
    collapseNow,
    editing,
    handleExternalFileDrop,
    leave,
    showQuickImageOcr
  ])

  return useMemo(
    () => ({
      get leftAfterExpand(): boolean {
        return rtRef.current.leftAfterExpand
      },
      get hoverExpanding(): boolean {
        return rtRef.current.hoverExpanding
      },
      set hoverExpanding(value: boolean) {
        rtRef.current.hoverExpanding = value
      },
      get directJumpActive(): boolean {
        return rtRef.current.directJumpActive
      },
      set directJumpActive(value: boolean) {
        rtRef.current.directJumpActive = value
      },
      hasHoverTimer: () => rtRef.current.hoverTimer !== undefined,
      cancelTabHover,
      onTabClick,
      onTabHoverEnter,
      handleOcrToolbarClick,
      focusOrcaFromBadge,
      openQuestionCard,
      closeQuestionCard,
      openOrcaActivityCard,
      selectOrcaActivity,
      markAllOrcaRead,
      clearAllOrcaActivities,
      handleActivateOrcaProject,
      handleApprovalAnswer,
      handlePulseAction,
      openPackConsoleFromCapsule,
      copyQuickMailCode,
      clearQuickOcr,
      scheduleQuickOcrExpire,
      triggerQuickImageOcr,
      triggerQuickImagePin,
      cancelHover,
      cancelHoverClose,
      clearLeaveTimer,
      expand,
      resetDismissStateAfterMotion,
      clearDismissVisual,
      collapseNow,
      beginDismissDrag,
      moveDismissDrag,
      endDismissDrag,
      onDismissClick,
      activateCapsule,
      trackPointerSpeed,
      scheduleHoverOpen,
      enter,
      onMouseLeave,
      editing,
      leave,
      focusout,
      selectPage,
      openWechat,
      openSeparateTranslation,
      launch,
      launchFirstFilteredApp,
      keydown,
      scrollWheel
    }),
    [
      activateCapsule,
      beginDismissDrag,
      cancelHover,
      cancelHoverClose,
      cancelTabHover,
      clearAllOrcaActivities,
      clearDismissVisual,
      clearLeaveTimer,
      clearQuickOcr,
      closeQuestionCard,
      collapseNow,
      copyQuickMailCode,
      editing,
      endDismissDrag,
      enter,
      expand,
      focusOrcaFromBadge,
      focusout,
      handleActivateOrcaProject,
      handleApprovalAnswer,
      handleOcrToolbarClick,
      handlePulseAction,
      keydown,
      launch,
      launchFirstFilteredApp,
      leave,
      markAllOrcaRead,
      moveDismissDrag,
      onDismissClick,
      onMouseLeave,
      onTabClick,
      onTabHoverEnter,
      openOrcaActivityCard,
      openPackConsoleFromCapsule,
      openQuestionCard,
      openSeparateTranslation,
      openWechat,
      resetDismissStateAfterMotion,
      scheduleHoverOpen,
      scheduleQuickOcrExpire,
      scrollWheel,
      selectOrcaActivity,
      selectPage,
      trackPointerSpeed,
      triggerQuickImageOcr,
      triggerQuickImagePin
    ]
  )
}
