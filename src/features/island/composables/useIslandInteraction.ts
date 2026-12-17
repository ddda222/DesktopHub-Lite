import { nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { closeAnyOpenThemedSelect, hasOpenThemedSelect } from '@/components/ThemedSelect.vue'
import { addShelfFiles, closeShelfPreview, shelf, subscribeShelf } from '@/features/files/shelf'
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
  state,
  trayDrawerOpening,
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
  dodgeState: Ref<DodgeStatePayload>
  capsuleBaseRect: ComputedRef<LogicalRect>
  lastDomPointer: LogicalPoint | null
  lastDomApproach: ApproachSide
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

export interface UseIslandInteractionOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛外层视口元素。 */
  viewport: Ref<HTMLElement | null>
  /** 灵动岛命中区根元素。 */
  element: Ref<HTMLElement | null>
  /** 主外壳面板元素。 */
  panel: Ref<HTMLElement | null>
  /** 底卡容器元素。 */
  cardShellEl: Ref<HTMLElement | null>
  /** 底部拉条按钮元素。 */
  dismissHandle: Ref<HTMLButtonElement | null>
  /** 右键菜单元素。 */
  contextMenuEl: Ref<HTMLElement | null>
  /** 应用搜索输入框元素。 */
  appSearchEl: Ref<HTMLInputElement | null>
  /** 顶栏功能分区表。 */
  sections: typeof ISLAND_SECTIONS
  /** 窗口拖动控制器。 */
  windowDrag: { consumeClick: (event: MouseEvent) => boolean }
  /** 窗口拖动中标记。 */
  windowDragging: Ref<boolean>
  /** 屏幕可用宽度。 */
  availableWidth: Ref<number>
  /** 当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 宿主展开态。 */
  hostExpanded: ComputedRef<boolean>
  /** 当前是否处于细线收起态。 */
  tucked: ComputedRef<boolean>
  /** 当前是否处于全屏抑制态。 */
  suppressed: ComputedRef<boolean>
  /** 当前是否为 split 形态。 */
  isSplit: ComputedRef<boolean>
  /** 悬停预关闭标记。 */
  hoverClosing: Ref<boolean>
  /** 直跳展开乐观锁定。 */
  directJumpHold: Ref<boolean>
  /** 清除直跳乐观锁定。 */
  clearDirectJumpHold: () => void
  /** 设置直跳乐观锁定定时。 */
  armDirectJumpHold: () => void
  /** 钉住展开标记。 */
  pinned: Ref<boolean>
  /** 鼠标悬停标记。 */
  hovering: Ref<boolean>
  /** 胶囊快捷区悬停标记。 */
  hoveringQuickAction: Ref<boolean>
  /** 输入法组字标记。 */
  composing: Ref<boolean>
  /** 鼠标按压标记。 */
  pressed: Ref<boolean>
  /** 外部拖拽靠近自动张口状态通道（Rust 轮询靠近 / OLE 进入 / 合并开关） */
  dropZoneProximityActive?: Ref<boolean>
  dropZoneOleActive?: Ref<boolean>
  dropZoneMorphActive?: ComputedRef<boolean>
  /** 文件拖入中标记。 */
  receivingFiles: Ref<boolean>
  /** 几何过渡进行中标记。 */
  geometryMoving: Ref<boolean>
  /** 展开→收起过渡中标记。 */
  closingFromExpanded: Ref<boolean>
  /** 切页动画进行中标记。 */
  pageSwitching: Ref<boolean>
  /** 获取切页持续时长（ms）。 */
  pageSwitchDuration: () => number
  /** 切页方向。 */
  paneDir: Ref<1 | -1>
  /** 当前功能页。 */
  page: ComputedRef<typeof state.ui.islandPage>
  /** 是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 收起时长（ms）。 */
  collapseMs: ComputedRef<number>
  /** 动效预设。 */
  motionPreset: ComputedRef<MotionPreset>
  /** 预览页保活开关。 */
  previewKeepOpen: () => boolean | undefined
  /** 当前任务保活标记（OCR/Orca动态/翻译/剪贴板解释）。 */
  keepTaskOpen: ComputedRef<boolean>
  /** 阻塞直答/审批项。 */
  blockingApproval: ComputedRef<{ id: string } | null>
  /** 待回答提问队列。 */
  pendingPrompts: ComputedRef<Array<{ id: string }>>
  /** 待回答提问数量。 */
  pendingPromptCount: ComputedRef<number>
  /** 收起态待回答轻提示摘要。 */
  questionCapsulePrompt: ComputedRef<ReturnType<typeof formatQuestionCapsulePrompt>>
  /** 岛内直答卡开关。 */
  questionCardOpen: Ref<boolean>
  /** 审批回复动作。 */
  answerApproval: (id: string, decision: ApprovalAnswer) => Promise<boolean>
  /** Orca 动态历史列表。 */
  orcaActivities: Ref<OrcaActivityRecord[]>
  /** 当前选中的 Orca 动态 ID。 */
  selectedOrcaActivityId: Ref<string | null>
  /** Orca 动态详情卡开关。 */
  orcaActivityOpen: Ref<boolean>
  /** 是否正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** Orca 双账号切号微卡开关。 */
  orcaAccountCardOpen: Ref<boolean>
  /** 四维日常生命感：Orca 任务速览微卡是否打开（getter 解耦初始化顺序）。 */
  isOrcaQuickCardOpen?: () => boolean
  closeOrcaQuickCard?: () => void
  /** 四维日常生命感：收起态是否存在原地微回执（音量条/复制回执等）。 */
  hasLivingReceipt?: () => boolean
  /** 四维日常生命感：收起态滚轮快调系统主音量处理（启用生命感时接管滚轮弹出横向音量条）。 */
  onLivingWheelVolume?: (deltaY: number) => Promise<void> | void
  /** Orca 正在切换中的账号 ID。 */
  switchingOrcaAccountId: Ref<string>
  /** 取消 Orca 同心环悬停计时。 */
  cancelOrcaRingHover: () => void
  /** 邮件面板开关。 */
  mailSelected: Ref<boolean>
  /** 是否正在查看邮件视图。 */
  viewingMail: ComputedRef<boolean>
  /** 已读邮件 ID 列表。 */
  seenMail: Ref<string[]>
  /** 未读新邮件列表。 */
  newMail: ComputedRef<MailNotice[]>
  /** 最新邮件验证码。 */
  quickMailCode: ComputedRef<MailNotice | null>
  /** 复制验证码中标记。 */
  copyingQuickCode: Ref<boolean>
  /** 一键截图识字负载。 */
  quickOcrClip: Ref<QuickImageOcrPayload | null>
  /** 是否显示收起态一键 OCR 浮钮。 */
  showQuickOcr: ComputedRef<boolean>
  /** 是否正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: ComputedRef<boolean>
  /** 顶栏 OCR 按钮是否有可回看缓存。 */
  hasOcrCache: ComputedRef<boolean>
  /** 当前通知脉冲对象。 */
  notificationPulse: Ref<NotificationPulseItem | null>
  /** 当前活跃脉冲横幅。 */
  activePulseBanner: ComputedRef<NotificationPulseItem | null>
  /** 暂停/恢复脉冲倒计时。 */
  pausePulseCountdown: (paused: boolean) => void
  /** 清理通知脉冲。 */
  clearPulse: (source?: PulseSource) => void
  /** 紧急反馈标记。 */
  urgentFeedback: Ref<boolean>
  /** 触发胶囊原位反馈。 */
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
  /** 清空胶囊原位反馈。 */
  clearFeedback: () => void
  /** 启动台应用搜索词。 */
  appSearch: Ref<string>
  /** 过滤后的应用列表。 */
  filteredApps: ComputedRef<HubApp[]>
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
 * 胶囊快捷动作、全局快捷键与滚轮处理。
 */
export function useIslandInteraction(options: UseIslandInteractionOptions) {
  const {
    isDesktop,
    viewport,
    element,
    panel,
    cardShellEl,
    dismissHandle,
    contextMenuEl,
    appSearchEl,
    sections,
    windowDrag,
    windowDragging,
    availableWidth,
    expanded,
    hostExpanded,
    tucked,
    suppressed,
    isSplit,
    hoverClosing,
    clearDirectJumpHold,
    armDirectJumpHold,
    pinned,
    hovering,
    hoveringQuickAction,
    composing,
    pressed,
    dropZoneProximityActive,
    dropZoneOleActive,
    dropZoneMorphActive,
    receivingFiles,
    geometryMoving,
    closingFromExpanded,
    pageSwitching,
    pageSwitchDuration,
    paneDir,
    page,
    motionReduced,
    collapseMs,
    motionPreset,
    previewKeepOpen,
    keepTaskOpen,
    blockingApproval,
    pendingPrompts,
    pendingPromptCount,
    questionCapsulePrompt,
    questionCardOpen,
    answerApproval,
    orcaActivities,
    selectedOrcaActivityId,
    orcaActivityOpen,
    viewingOrcaActivity,
    orcaAccountCardOpen,
    isOrcaQuickCardOpen,
    closeOrcaQuickCard,
    hasLivingReceipt,
    onLivingWheelVolume,
    switchingOrcaAccountId,
    cancelOrcaRingHover,
    mailSelected,
    viewingMail,
    seenMail,
    newMail,
    quickMailCode,
    copyingQuickCode,
    quickOcrClip,
    showQuickOcr,
    ocrPanelOpen,
    hasOcrCache,
    notificationPulse,
    activePulseBanner,
    pausePulseCountdown,
    clearPulse,
    urgentFeedback,
    showFeedback,
    clearFeedback,
    appSearch,
    filteredApps,
    hideAppNameTip,
    isContextMenuOpen,
    closeContextMenu,
    onWindowBlur,
    isAppDragActive,
    cancelAppDrag,
    dodge,
    getGeometry,
    isDisposed
  } = options

  const previewVolume = ref(72)
  let volumeBusy = false
  let directJumpActive = false
  let tabHoverTimer: ReturnType<typeof setTimeout> | undefined
  let hoverTimer: ReturnType<typeof setTimeout> | undefined
  let leaveTimer: ReturnType<typeof setTimeout> | undefined
  let postDropCollapseTimer: ReturnType<typeof setTimeout> | undefined
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  let pageSwitchTimer: ReturnType<typeof setTimeout> | undefined
  let quickOcrTimer: ReturnType<typeof setTimeout> | undefined
  let manualCollapseUntil = 0
  let closeCommitted = false
  let reenterAfterClose = false
  /** 标记本次展开后指针是否确实从灵动岛区域移出过，避免非悬停展开在岛内操作时被误自动收起。 */
  let leftAfterExpand = false
  /** 标记悬停触发的展开正处于 IPC 在途或首帧静默准备期，指针快速移开时直接撤销避免闪展黑影。 */
  let hoverExpanding = false
  let dismissTween: gsap.core.Tween | null = null
  let dismissCurrentY = 0
  let suppressDismissClick = false
  let visibilityIntent = Promise.resolve()
  let lastPointerSample: { x: number; y: number; ts: number } | null = null

  let stopFileDrop: (() => void) | undefined
  let stopNativeFileDrop: (() => void) | undefined
  let stopDragProximity: (() => void) | undefined
  let stopShelf: (() => void) | undefined
  let lastDropRecord: LastDropRecord | null = null
  let fileDropSwitchInFlight = false
  let stopWindowBlur: (() => void) | undefined
  let stopOcrResult: (() => void) | undefined
  let stopOcrError: (() => void) | undefined
  let stopQuickImageOcr: (() => void) | undefined

  /* ==================== 顶栏 Tab 150ms 悬停防误触（点击 0ms 即时响应） ==================== */
  function cancelTabHover(): void {
    clearTimeout(tabHoverTimer)
    tabHoverTimer = undefined
  }
  function onTabClick(target: typeof page.value): void {
    cancelTabHover()
    void selectPage(target)
  }
  function onTabHoverEnter(target: typeof page.value): void {
    cancelTabHover()
    if (!expanded.value || blockingApproval.value || viewingMail.value || viewingOrcaActivity.value || ocrPanelOpen.value) return
    if (isAppDragActive() || isContextMenuOpen() || target === page.value) return
    const delay = resolveTabSwitchDelay('hover', motionReduced.value)
    tabHoverTimer = setTimeout(() => {
      tabHoverTimer = undefined
      if (expanded.value && !blockingApproval.value && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !isAppDragActive() && !isContextMenuOpen() && page.value !== target) {
        void selectPage(target)
      }
    }, delay)
  }

  /** 点击顶栏识字按钮：有缓存时先回看上次结果，无缓存或面板已开时直接启动截图识字；右键始终重新截图。 */
  function handleOcrToolbarClick(): void {
    if (hasOcrCache.value) {
      mailSelected.value = false
      orcaActivityOpen.value = false
      openOcrPanel()
      return
    }
    void startScreenOcr()
  }

  async function focusOrcaFromBadge(): Promise<void> {
    clearPulse('orca')
    if (!isDesktop) {
      showFeedback('app-launched', '已切回 Orca', '浏览器样稿模拟切回 Orca 主窗口')
      return
    }
    try {
      await invokeHost('focus_orca_window')
    } catch (error) {
      showFeedback('app-error', '切回 Orca 失败', String(error))
    }
  }

  /** 打开岛内提问直答卡（以 skipIntermediateHides 平滑过渡，展开后自动挂起方案 A 避让）。 */
  function openQuestionCard(): void {
    if (!pendingPrompts.value.length) return
    mailSelected.value = false
    orcaActivityOpen.value = false
    closeOcrPanel()
    questionCardOpen.value = true
    manualCollapseUntil = 0
    directJumpActive = shouldSkipIntermediateHide({
      targetExpanded: true,
      fromPulse: !!activePulseBanner.value,
      fromInlineCard: orcaAccountCardOpen.value,
      hoverClosing: hoverClosing.value
    })
    expand(true, true)
  }

  /** 收起岛内提问直答卡，恢复收起态胶囊轻提示而不丢弃未回答问题。 */
  function closeQuestionCard(): void {
    questionCardOpen.value = false
    collapseNow(true)
  }

  /** 打开岛内 Orca 任务动态详情卡（自动定位并标记所选记录已读）。 */
  function openOrcaActivityCard(activityId?: string): void {
    const targetId = activityId || selectedOrcaActivityId.value || orcaActivities.value[0]?.id || null
    if (targetId) {
      selectedOrcaActivityId.value = targetId
      orcaActivities.value = markOrcaActivityRead(orcaActivities.value, targetId)
    }
    mailSelected.value = false
    questionCardOpen.value = false
    closeOcrPanel()
    orcaActivityOpen.value = true
    manualCollapseUntil = 0
    directJumpActive = shouldSkipIntermediateHide({
      targetExpanded: true,
      fromPulse: !!activePulseBanner.value,
      fromInlineCard: orcaAccountCardOpen.value,
      hoverClosing: hoverClosing.value
    })
    expand(true, true)
  }

  function selectOrcaActivity(id: string): void {
    selectedOrcaActivityId.value = id
    orcaActivities.value = markOrcaActivityRead(orcaActivities.value, id)
  }

  function markAllOrcaRead(): void {
    orcaActivities.value = markAllOrcaActivitiesRead(orcaActivities.value)
  }

  function clearAllOrcaActivities(): void {
    orcaActivities.value = clearOrcaActivities()
    selectedOrcaActivityId.value = null
    orcaActivityOpen.value = false
  }

  async function handleActivateOrcaProject(selector: string | null, projectName: string): Promise<void> {
    if (!isDesktop) {
      showFeedback('app-launched', `已切至 ${projectName}`, '浏览器样稿模拟切换 Orca 项目')
      return
    }
    try {
      await activateOrcaWorktree(selector)
      showFeedback('app-launched', `已切至 ${projectName}`)
    } catch (error) {
      showFeedback('app-error', `切至 ${projectName} 失败`, String(error))
    }
  }

  async function handleApprovalAnswer(
    id: string,
    decision: ApprovalAnswer,
    meta?: {
      replyMode: 'direct' | 'jump-confirm'
      answersText?: string
      worktreeSelector?: string | null
      roleLabel?: string
    }
  ): Promise<void> {
    const ok = await answerApproval(id, decision)
    if (!ok) return
    const isJump = meta?.replyMode === 'jump-confirm' && decision !== 'delegate'
    if (isJump) {
      void activateOrcaWorktree(meta?.worktreeSelector ?? null).catch(error => {
        pushToast(String(error), 'error')
      })
    }
    if (pendingPrompts.value.length === 0) {
      questionCardOpen.value = false
      collapseNow(false)
      if (decision !== 'delegate') {
        const doneText = isJump
          ? '已复制答案并跳转项目'
          : meta?.roleLabel?.includes('子代理')
            ? '已回复 · 已唤醒子代理'
            : meta?.roleLabel?.includes('决策门')
              ? '已放行决策门'
              : '已提交回答'
        showFeedback('copied', doneText)
      }
    }
  }

  /** 点击 6.18s 黄金通知脉冲或静默未读角标：清除角标并以 skipIntermediateHides 平滑直跳至对应视图。 */
  async function handlePulseAction(item: NotificationPulseItem | null = notificationPulse.value): Promise<void> {
    if (!item) return
    const fromPulse = item.phase === 'pulse'
    if (item.action === 'open-orca-activity') {
      openOrcaActivityCard(item.activityId)
      return
    }
    if (item.action === 'open-mail') {
      mailSelected.value = true
      orcaActivityOpen.value = false
      closeOcrPanel()
      manualCollapseUntil = 0
      directJumpActive = shouldSkipIntermediateHide({
        targetExpanded: true,
        fromPulse,
        fromInlineCard: orcaAccountCardOpen.value,
        hoverClosing: hoverClosing.value
      })
      // 由 expand(true, true) 先锁住 directJumpHold 再统一清空脉冲与浮卡，杜绝 sync watcher 触发中间回缩帧。
      expand(true, true)
      return
    }
    if (item.action === 'open-wechat') {
      if (isDesktop) {
        clearPulse(item.source)
        orcaAccountCardOpen.value = false
        await openWechat()
      } else {
        directJumpActive = fromPulse
        expand(true, true)
      }
      return
    }
    if (item.action === 'focus-orca') {
      if (isDesktop) {
        clearPulse(item.source)
        orcaAccountCardOpen.value = false
        await focusOrcaFromBadge()
      } else {
        directJumpActive = fromPulse
        expand(true, true)
      }
      return
    }
    manualCollapseUntil = 0
    directJumpActive = fromPulse
    expand(true, true)
  }

  async function openPackConsoleFromCapsule(): Promise<void> {
    closeOcrPanel()
    mailSelected.value = false
    await selectPage('pack')
    manualCollapseUntil = 0
    if (!expanded.value) expand(true, true)
  }

  /** 收起态一键直拷最新邮件验证码，不打断当前窗口工作流。 */
  async function copyQuickMailCode(): Promise<void> {
    const item = quickMailCode.value
    if (!item?.code || copyingQuickCode.value) return
    copyingQuickCode.value = true
    try {
      if (isDesktop) {
        await invokeHost('mail_action', { id: item.id, action: 'copy-code' })
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(item.code).catch(() => {})
      }
      if (!seenMail.value.includes(item.id)) seenMail.value = [...seenMail.value, item.id]
      showFeedback('copied', `验证码 ${item.code} 已复制`)
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      copyingQuickCode.value = false
    }
  }

  function clearQuickOcr(): void {
    clearTimeout(quickOcrTimer)
    quickOcrTimer = undefined
    quickOcrClip.value = null
    hoveringQuickAction.value = false
  }

  function scheduleQuickOcrExpire(delayMs = 15000): void {
    clearTimeout(quickOcrTimer)
    quickOcrTimer = setTimeout(() => {
      if (hoveringQuickAction.value || hovering.value) {
        scheduleQuickOcrExpire(4000)
        return
      }
      clearQuickOcr()
    }, delayMs)
  }

  function showQuickImageOcr(payload: QuickImageOcrPayload): void {
    if (!payload?.clipId || tucked.value || blockingApproval.value) return
    clearFeedback()
    quickOcrClip.value = payload
    scheduleQuickOcrExpire(15000)
  }

  async function triggerQuickImageOcr(): Promise<void> {
    const target = quickOcrClip.value
    clearQuickOcr()
    if (!target?.clipId) return
    mailSelected.value = false
    manualCollapseUntil = 0
    expand(true, true)
    await runClipboardOcr(target.clipId)
  }

  async function triggerQuickImagePin(): Promise<void> {
    const target = quickOcrClip.value
    clearQuickOcr()
    if (!target?.clipId) return
    if (!isDesktop) {
      showFeedback('copied', '桌面版将弹出置顶贴图浮窗')
      return
    }
    try {
      await invokeHost('open_pin_image', { source: 'clipboard', id: target.clipId })
    } catch (error) {
      showFeedback('app-error', '贴图失败', String(error))
    }
  }

  /** 收起态胶囊滚轮快调音量（桌面版调用真实活动音频会话，浏览器态模拟演示）。 */
  async function adjustCapsuleVolume(deltaY: number): Promise<void> {
    const step = deltaY < 0 ? 5 : -5
    if (!isDesktop) {
      previewVolume.value = Math.max(0, Math.min(100, previewVolume.value + step))
      showFeedback('copied', `模拟音量 ${previewVolume.value}%`)
      return
    }
    if (volumeBusy) return
    volumeBusy = true
    try {
      const snapshot = await invokeHost<{ sessions: { id: string; name: string; volume: number; muted: boolean }[] }>('list_audio_sessions')
      const target = snapshot.sessions[0]
      if (!target) {
        showFeedback('translation-error', '暂无活动音频')
        return
      }
      const nextVol = Math.max(0, Math.min(100, Math.round(target.volume + step)))
      const actual = await invokeHost<{ volume: number }>('update_audio_session', { id: target.id, volume: nextVol, muted: nextVol === 0 ? true : false })
      showFeedback('copied', `${target.name} ${Math.round(actual.volume)}%`)
    } catch {
      showFeedback('translation-error', '音量读取失败')
    } finally {
      volumeBusy = false
    }
  }

  function cancelHover(): void {
    clearTimeout(hoverTimer)
    hoverTimer = undefined
  }

  /** 托盘抽屉打开期间（含点击到 Rust 广播回来前的同步在途窗口）严禁任何路径触发主岛悬停展开。 */
  function trayDrawerBlocksHover(): boolean {
    return trayBlocksHover(state.ui.panel, trayDrawerOpening.value)
  }

  function cancelHoverClose(): void {
    clearTimeout(closeTimer)
    hoverClosing.value = false
  }

  function clearPostDropCollapseTimer(): void {
    clearTimeout(postDropCollapseTimer)
    postDropCollapseTimer = undefined
  }

  function schedulePostDropCollapse(delayMs: number): void {
    clearPostDropCollapseTimer()
    if (delayMs <= 0) return
    if (!shouldSchedulePostDropCollapse({
      expanded: hostExpanded.value || expanded.value,
      hovering: hovering.value,
      pinned: pinned.value,
      editing: editing()
    })) {
      return
    }
    postDropCollapseTimer = setTimeout(() => {
      postDropCollapseTimer = undefined
      if (isDisposed()) return
      if (!shouldSchedulePostDropCollapse({
        expanded: hostExpanded.value || expanded.value,
        hovering: hovering.value,
        pinned: pinned.value,
        editing: editing()
      })) {
        return
      }
      startHoverClose()
    }, delayMs)
  }

  function clearLeaveTimer(): void {
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
  }

  function expand(value: boolean, focus = false): void {
    if (value) {
      // 展开开始即把灵动岛提到 topmost 组最前，避免其它置顶窗口盖住面板（不抢焦点，不阻塞几何）。
      if (isDesktop) void invokeHost('raise_island_topmost').catch(() => {})
      const skipIntermediate = directJumpActive || shouldSkipIntermediateHide({
        targetExpanded: true,
        fromPulse: !!activePulseBanner.value,
        fromInlineCard: orcaAccountCardOpen.value,
        hoverClosing: hoverClosing.value
      })
      directJumpActive = skipIntermediate
      if (skipIntermediate && !hostExpanded.value) {
        // 先激活乐观展开锁定，再清空脉冲/浮卡，杜绝宿主异步回执前跌回普通胶囊或细线态。
        armDirectJumpHold()
      }
      urgentFeedback.value = false
      orcaAccountCardOpen.value = false
      clearPulse()
      if (!hostExpanded.value && !mailSelected.value && !orcaActivityOpen.value && !questionCardOpen.value) mailSelected.value = newMail.value.length > 0
      closeCommitted = false
      reenterAfterClose = false
      leftAfterExpand = false
      cancelHoverClose()
    } else {
      hideAppNameTip()
      clearDirectJumpHold()
      directJumpActive = false
      cancelTabHover()
      if (closeCommitted) return
      clearTimeout(closeTimer)
      hoverClosing.value = true
      closeCommitted = true
    }
    cancelHover()
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
    visibilityIntent = visibilityIntent.catch(() => {}).then(async () => {
      if (isDisposed()) return
      if (!isDesktop) { state.ui.islandExpanded = value; return }
      await invokeHost('set_island_expanded', { expanded: value, focus })
    }).catch(error => {
      clearDirectJumpHold()
      directJumpActive = false
      closeCommitted = false
      reenterAfterClose = false
      cancelHoverClose()
      pushToast(String(error), 'error')
    })
  }

  function applyDismissVisual(offsetY: number, scaleY: number, dragging: boolean, ready: boolean): void {
    const geom = getGeometry()
    geom.dismissProxy.y = offsetY
    geom.dismissProxy.scaleY = scaleY
    geom.syncDismissTransform()
    const surface = geom.dismissSurfaceEl()
    if (surface) surface.classList.toggle('dismiss-dragging', dragging)
    const handle = dismissHandle.value
    if (handle) {
      handle.classList.toggle('dragging', dragging)
      handle.classList.toggle('ready', ready)
    }
  }

  function stopDismissSpring(): void {
    dismissTween?.kill()
    dismissTween = null
  }

  function resetDismissStateAfterMotion(): void {
    const geom = getGeometry()
    stopDismissSpring()
    dismissCurrentY = 0
    geom.dismissSession = undefined
    geom.dismissProxy.y = 0
    geom.dismissProxy.scaleY = 1
    if (!isSplit.value || expanded.value) {
      geom.syncDismissTransform()
    }
    panel.value?.classList.remove('dismiss-dragging')
    cardShellEl.value?.classList.remove('dismiss-dragging')
    const handle = dismissHandle.value
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
  }

  function clearDismissVisual(): void {
    const geom = getGeometry()
    stopDismissSpring()
    dismissCurrentY = 0
    geom.dismissSession = undefined
    geom.pendingDismissReset = false
    geom.dismissProxy.y = 0
    geom.dismissProxy.scaleY = 1
    if (!isSplit.value || expanded.value) {
      geom.syncDismissTransform()
    } else if (panel.value) {
      gsap.set(panel.value, { clearProps: 'transform,translate,x,y,scale,scaleX,scaleY' })
    }
    panel.value?.classList.remove('dismiss-dragging')
    cardShellEl.value?.classList.remove('dismiss-dragging')
    const handle = dismissHandle.value
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
  }

  function startDismissSnapBack(_initialVelocityPxPerSec: number): void {
    const geom = getGeometry()
    stopDismissSpring()
    if (motionReduced.value || Math.abs(dismissCurrentY) < 0.05) {
      clearDismissVisual()
      return
    }
    const snapTransition = motionPreset.value.dismissSnap
    dismissTween = gsap.to(geom.dismissProxy, {
      y: 0,
      scaleY: 1,
      duration: Math.max(0.001, snapTransition.duration),
      ease: snapTransition.ease,
      onUpdate: geom.syncDismissTransform,
      onComplete: () => {
        dismissTween = null
        if (!isDisposed() && !geom.dismissSession) {
          dismissCurrentY = 0
          applyDismissVisual(0, 1, false, false)
        }
      }
    })
  }

  function collapseNow(clearPin = true, preserveDismissOffset = false): void {
    const geom = getGeometry()
    closeContextMenu()
    cancelAppDrag(true)
    closeAnyOpenThemedSelect(element.value)
    stopDismissSpring()
    geom.dismissSession = undefined
    panel.value?.classList.remove('dismiss-dragging')
    cardShellEl.value?.classList.remove('dismiss-dragging')
    const handle = dismissHandle.value
    if (handle) {
      handle.classList.remove('dragging')
      handle.classList.remove('ready')
    }
    if (preserveDismissOffset && Math.abs(geom.dismissProxy.y) > 0.05) {
      // 保留拉条当前上推偏移，交由收起补间自然衔接并推迟到 settleGeometry 复位，消除松手瞬弹回 0。
      geom.pendingDismissReset = true
    } else if (Math.abs(geom.dismissProxy.y) > 0.05 || Math.abs(geom.dismissProxy.scaleY - 1) > 0.001) {
      clearDismissVisual()
    } else {
      dismissCurrentY = 0
      geom.pendingDismissReset = true
    }
    if (clearPin) pinned.value = false
    const active = document.activeElement
    if (active instanceof HTMLElement && element.value?.contains(active)) active.blur()
    manualCollapseUntil = performance.now() + 420
    expand(false)
  }

  function handleWindowBlur(): void {
    // 无论是否钉住，窗口失焦时一律立即关闭自绘右键菜单、账号微卡并中止进行中的拖拽，杜绝残留浮标卡死。
    closeContextMenu()
    onWindowBlur?.()
    cancelAppDrag(true)
    cancelTabHover()
    closeAnyOpenThemedSelect(element.value)
    if (orcaAccountCardOpen.value) orcaAccountCardOpen.value = false
    const allowed = shouldAutoCollapseOnWindowBlur({
      expanded: expanded.value,
      pinned: pinned.value,
      hasApproval: !!blockingApproval.value,
      shelfBusy: shelf.busy,
      receivingFiles: receivingFiles.value,
      composing: composing.value,
      translationLoading: state.translation.status === 'loading' || (ocrPanelOpen.value && state.ocr.status === 'loading'),
      previewKeepOpen: !isDesktop && !!previewKeepOpen()
    })
    if (!allowed) return
    collapseNow(false)
  }

  function handlePreviewOutsidePointerDown(event: PointerEvent): void {
    if (isDesktop || !expanded.value) return
    const target = event.target instanceof Element ? event.target : null
    if (!target) return
    if (target.closest('.island-hit-area, .themed-select-menu, .preview-tools, .preview-lab, .ql-modal-backdrop, dialog')) return
    handleWindowBlur()
  }

  function computeDismissVelocity(samples: { y: number; ts: number }[], now: number): number {
    const recent = samples.filter(item => now - item.ts <= 110)
    const latest = recent.at(-1)
    if (!latest || now - latest.ts > 80 || recent.length < 2) return 0
    const first = recent[0]
    const dt = Math.max(8, latest.ts - first.ts)
    const velocity = ((latest.y - first.y) / dt) * 1000
    return Math.max(-2000, Math.min(2000, velocity))
  }

  function beginDismissDrag(event: PointerEvent): void {
    if (event.button !== 0 || !event.isPrimary || !expanded.value || blockingApproval.value) return
    const geom = getGeometry()
    closeContextMenu()
    cancelAppDrag(true)
    const handle = event.currentTarget as HTMLButtonElement | null
    if (!handle) return
    const liveOffset = geom.dismissProxy.y
    dismissCurrentY = liveOffset
    stopDismissSpring()
    pressed.value = true
    cancelHover()
    clearTimeout(leaveTimer)
    cancelHoverClose()
    suppressDismissClick = false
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
  }

  function moveDismissDrag(event: PointerEvent): void {
    const session = getGeometry().dismissSession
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
    dismissCurrentY = pull.offsetY
    session.lastOffsetY = pull.offsetY
    const visualY = motionReduced.value ? 0 : pull.offsetY
    const visualScale = motionReduced.value ? 1 : pull.scaleY
    applyDismissVisual(visualY, visualScale, true, pull.ready)
  }

  function endDismissDrag(event: PointerEvent, cancelled = false): void {
    const geom = getGeometry()
    const session = geom.dismissSession
    if (!session || event.pointerId !== session.pointerId) return
    geom.dismissSession = undefined
    if (session.handle.hasPointerCapture(session.pointerId)) {
      session.handle.releasePointerCapture(session.pointerId)
    }
    pressed.value = false
    const now = event.timeStamp || performance.now()
    const velocityPxPerSec = cancelled ? 0 : computeDismissVelocity(session.samples, now)

    if (!cancelled && !session.moved && Math.abs(session.baseOffsetY) < 2) {
      suppressDismissClick = true
      collapseNow(true)
      return
    }

    if (!cancelled && shouldCommitDismiss(session.lastOffsetY, velocityPxPerSec, session.moved, motionReduced.value)) {
      suppressDismissClick = true
      collapseNow(true, true)
      return
    }

    suppressDismissClick = session.moved
    startDismissSnapBack(velocityPxPerSec)
    if (!hovering.value && leftAfterExpand) leave()
  }

  function onDismissClick(): void {
    if (suppressDismissClick) {
      suppressDismissClick = false
      return
    }
    collapseNow(true)
  }

  function activateCapsule(event: MouseEvent): void {
    if (windowDrag.consumeClick(event)) return
    if (blockingApproval.value) return
    if (!expanded.value && questionCapsulePrompt.value) {
      openQuestionCard()
      return
    }
    if (!expanded.value && activePulseBanner.value) {
      void handlePulseAction(activePulseBanner.value)
      return
    }
    if (expanded.value) {
      orcaAccountCardOpen.value = false
      collapseNow(true)
    } else {
      clearQuickOcr()
      manualCollapseUntil = 0
      // 保留浮卡状态进入 expand(true, true)，先锁定 directJumpHold 再统一清空浮卡以防中间回缩。
      expand(true, true)
    }
  }

  function startHoverClose(): void {
    clearPostDropCollapseTimer()
    if (!hostExpanded.value || hoverClosing.value || editing()) return

    // 减少动画只允许把收起补间缩短为瞬时，绝不能把「离开即收起」提前成行为门控：
    // 瞬时收起会与重新进入的 hover 展开赛跑（hostExpanded 尚未回执时不再排展开计时器），
    // 让小幅抖动永久压掉悬停展开。这里统一走延时收起，视觉时长仍由 motion 层决定。
    // 先收起视觉外壳。鼠标有机会在实际关闭（会取消翻译）之前反向展开。
    hoverClosing.value = true
    closeTimer = setTimeout(() => {
      if (!hoverClosing.value) return
      if (hovering.value || editing()) cancelHoverClose()
      else expand(false)
    }, collapseMs.value + 34)
  }

  /** 聪明防误触（Hover Intent）：高速甩过顶边时重置计时，停住满延时后稳定展开。 */
  function trackPointerSpeed(event: PointerEvent): void {
    // 指针移动且未按住主按键时自愈清理可能残留的 windowDragging，杜绝 WebView2 焦点抖动永久锁死方案 A 避让。
    if (windowDragging.value && !(event.buttons & 1)) {
      windowDragging.value = false
      pressed.value = false
    }
    const vpRect = viewport.value?.getBoundingClientRect()
    if (vpRect) {
      dodge.lastDomPointer = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
    }
    const now = performance.now()
    if (lastPointerSample) {
      const dt = Math.max(8, now - lastPointerSample.ts)
      const dist = Math.hypot(event.clientX - lastPointerSample.x, event.clientY - lastPointerSample.y)
      const velocity = dist / dt
      const threshold = tucked.value ? 0.45 : 0.9
      // 仅在移动期间顺延倒计时；细线模式下光标路过时不立即触发，停稳后必定按时展开
      if (velocity > threshold && hovering.value && !hostExpanded.value && !trayDrawerBlocksHover() && !orcaAccountCardOpen.value && !isOrcaQuickCardOpen?.() && !hoveringQuickAction.value) {
        cancelHover()
        scheduleHoverOpen()
      }
    }
    lastPointerSample = { x: event.clientX, y: event.clientY, ts: now }
  }

  function scheduleHoverOpen(): void {
    if (trayDrawerBlocksHover() || dropZoneMorphActive?.value || receivingFiles.value || orcaAccountCardOpen.value || isOrcaQuickCardOpen?.() || hasLivingReceipt?.() || hoveringQuickAction.value || activePulseBanner.value || questionCapsulePrompt.value || performance.now() < manualCollapseUntil) return
    if (!shouldAllowHoverExpand({
      avoidFullscreen: state.ui.islandAppearance.avoidFullscreen,
      expanded: expanded.value,
      tucked: tucked.value,
      isDesktop,
      dodgeMode: dodge.dodgeState.value.mode,
      domApproach: dodge.lastDomApproach
    })) return
    const delayMs = tucked.value
      ? Math.max(state.ui.islandHoverMs, 420)
      : showQuickOcr.value
        ? Math.max(state.ui.islandHoverMs, 900)
        : state.ui.islandHoverMs
    hoverTimer = setTimeout(() => {
      hoverTimer = undefined
      // 触发前再次校验真实 :hover 与方向门控，避免指针快速滑出顶边或已进入避让态导致误展开。
      const stillHovering = hovering.value && (!element.value || element.value.matches(':hover'))
      if (!stillHovering) {
        hovering.value = false
        return
      }
      if (!shouldAllowHoverExpand({
        avoidFullscreen: state.ui.islandAppearance.avoidFullscreen,
        expanded: expanded.value,
        tucked: tucked.value,
        isDesktop,
        dodgeMode: dodge.dodgeState.value.mode,
        domApproach: dodge.lastDomApproach
      })) return
      if (!trayDrawerBlocksHover() && !dropZoneMorphActive?.value && !receivingFiles.value && !pressed.value && !isContextMenuOpen() && !orcaAccountCardOpen.value && !isOrcaQuickCardOpen?.() && !hasLivingReceipt?.() && !hoveringQuickAction.value && !activePulseBanner.value && !questionCapsulePrompt.value && performance.now() >= manualCollapseUntil) {
        hoverExpanding = true
        expand(true)
      }
    }, delayMs)
  }

  function enter(event?: MouseEvent): void {
    const avoidOff = !state.ui.islandAppearance.avoidFullscreen
    if (avoidOff && !expanded.value && !tucked.value) {
      // 避让态下立即阻断悬停展开
      if (dodge.dodgeState.value.mode === 'slide-away' || dodge.dodgeState.value.mode === 'passthrough') {
        hovering.value = false
        cancelHover()
        return
      }
      const vpRect = viewport.value?.getBoundingClientRect()
      if (event && vpRect) {
        const enterPoint: LogicalPoint = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
        dodge.lastDomApproach = classifyDomApproach(dodge.lastDomPointer, enterPoint, dodge.capsuleBaseRect.value)
        dodge.lastDomPointer = enterPoint
      } else {
        dodge.lastDomApproach = 'none'
      }
    } else {
      dodge.lastDomApproach = 'bottom'
    }
    hovering.value = true
    leftAfterExpand = false
    availableWidth.value = window.screen.availWidth
    cancelHover()
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
    pausePulseCountdown(true)
    if (blockingApproval.value) return
    if (closeCommitted) {
      // 提交关闭后已经无法撤回，请等宿主确认再按正常悬停处理；
      // 但系统舱抽屉打开/在途时不得记下重入，否则迟到的 hostExpanded=false 会顶掉抽屉。
      reenterAfterClose = shouldRecordReenterAfterClose(trayDrawerBlocksHover())
      return
    }
    if (hoverClosing.value) cancelHoverClose()
    if (!trayDrawerBlocksHover() && !hostExpanded.value && !dropZoneMorphActive?.value && !receivingFiles.value && !isContextMenuOpen() && !orcaAccountCardOpen.value && !isOrcaQuickCardOpen?.() && !hasLivingReceipt?.() && !hoveringQuickAction.value && !activePulseBanner.value && !questionCapsulePrompt.value) scheduleHoverOpen()
  }

  function onMouseLeave(): void {
    dodge.lastDomPointer = null
    dodge.lastDomApproach = 'none'
    pausePulseCountdown(false)
    cancelTabHover()
    cancelOrcaRingHover()
    if (hostExpanded.value || hoverExpanding) leftAfterExpand = true
    // 悬停展开尚在 IPC 途中或静默准备阶段，指针已快速移开则立即撤回，杜绝展开黑影一闪而过。
    const geom = getGeometry()
    if (hoverExpanding && (!hostExpanded.value || geom.expandStaging)) {
      hoverExpanding = false
      hovering.value = false
      cancelHover()
      clearTimeout(leaveTimer)
      geom.cancelExpandStaging()
      expand(false)
      return
    }
    leave()
  }

  function editing(): boolean {
    if (blockingApproval.value || keepTaskOpen.value || pinned.value || isAppDragActive() || isContextMenuOpen() || !!switchingOrcaAccountId.value) return true
    if (hasOpenThemedSelect(element.value)) return true
    if (!isDesktop && previewKeepOpen()) return true
    const active = document.activeElement
    return composing.value || pressed.value || receivingFiles.value || shelf.busy || !!shelf.previewItem ||
      (document.hasFocus() && active instanceof HTMLElement && !!element.value?.contains(active) &&
        (active instanceof HTMLTextAreaElement || active instanceof HTMLSelectElement ||
         active.isContentEditable ||
         (active instanceof HTMLInputElement && !['button', 'checkbox', 'radio', 'range', 'submit'].includes(active.type))))
  }

  function handleThemedSelectClosed(event: Event): void {
    const detail = (event as CustomEvent<{ trigger?: HTMLElement | null }>).detail
    if (!detail?.trigger || !element.value?.contains(detail.trigger)) return
    void nextTick(() => {
      if (isDisposed() || !expanded.value) return
      if (element.value?.matches(':hover')) {
        hovering.value = true
        clearTimeout(leaveTimer)
      } else if (!editing()) {
        leave()
      }
    })
  }

  function leave(): void {
    hovering.value = false
    hoveringQuickAction.value = false
    reenterAfterClose = false
    manualCollapseUntil = 0
    lastPointerSample = null
    dodge.lastDomPointer = null
    dodge.lastDomApproach = 'none'
    cancelHover()
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
    leaveTimer = setTimeout(() => {
      // 正在执行无头切号期间保留账号浮卡，避免移开鼠标 450ms 后在切号结果返回前被提前关闭。
      if (!hovering.value && orcaAccountCardOpen.value && !switchingOrcaAccountId.value) orcaAccountCardOpen.value = false
      if (!hovering.value && isOrcaQuickCardOpen?.()) closeOrcaQuickCard?.()
      if (hovering.value || editing()) return
      startHoverClose()
    }, state.ui.islandLeaveMs)
  }

  function handlePointerUp(): void {
    const wasPressed = pressed.value
    pressed.value = false
    if (wasPressed && !hovering.value && leftAfterExpand) leave()
  }

  function focusout(event: FocusEvent): void {
    const nextFocused = event.relatedTarget as Node | null
    // 焦点仍在灵动岛内部流转（如点击分类、切换标签或按钮获焦），不视为离开。
    if (nextFocused && element.value?.contains(nextFocused)) return
    queueMicrotask(() => {
      if (!document.hasFocus()) composing.value = false
      const active = document.activeElement
      if (active instanceof Node && element.value?.contains(active)) return
      // 仅当指针此前确实移出过灵动岛（被输入态暂缓收起）时，失焦后补触发收起。
      if (!hovering.value && leftAfterExpand) leave()
    })
  }

  async function selectPage(value: typeof page.value): Promise<void> {
    mailSelected.value = false
    orcaActivityOpen.value = false
    closeOcrPanel()
    await selectIslandPage(value, !document.hasFocus())
  }

  async function openWechat(): Promise<void> {
    state.ui.wechatAttention = false
    if (!isDesktop) { pushToast('浏览器样稿不打开微信', 'info'); return }
    try { await invokeHost('open_existing_wechat') }
    catch (error) { pushToast(String(error), 'error') }
  }

  async function openSeparateTranslation(): Promise<void> {
    if (!isDesktop) { pushToast('浏览器样稿不打开独立翻译窗口', 'info'); return }
    try { await invokeHost('open_translation_window', { focus: true }) }
    catch (error) { pushToast(String(error), 'error') }
  }

  async function launch(id: string): Promise<void> {
    const application = state.apps.find(item => item.id === id)
    if (!application) return
    if (!isDesktop) {
      showFeedback('app-launched', `已打开 ${application.name}`, `已提交启动请求：${application.name}（浏览器样稿）`)
      expand(false)
      return
    }
    if (await launchApp(application)) expand(false)
  }

  function launchFirstFilteredApp(): void {
    const first = filteredApps.value[0]
    if (first) void launch(first.id)
  }

  function keydown(event: KeyboardEvent): void {
    if (event.defaultPrevented) return
    if (blockingApproval.value) {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeQuestionCard()
      }
      return
    }
    if (event.isComposing || event.keyCode === 229) return
    const onApplicationsPage = page.value === 'applications' && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value
    if (event.key === 'Escape') {
      // Quick Look 浮层打开时把 Esc 完全交给 QuickLookViewer 处理，关闭预览后停留在当前 Tab 不误收起灵动岛
      if (shelf.quickLookOpen) return
      event.stopPropagation()
      if (isAppDragActive()) { event.preventDefault(); cancelAppDrag(true); return }
      if (isContextMenuOpen()) { closeContextMenu(); return }
      if (orcaAccountCardOpen.value) { orcaAccountCardOpen.value = false; return }
      if (isOrcaQuickCardOpen?.()) { closeOrcaQuickCard?.(); return }
      if (viewingOrcaActivity.value) { orcaActivityOpen.value = false; return }
      if (onApplicationsPage && appSearch.value) { appSearch.value = ''; return }
      collapseNow(true)
      return
    }
    if (!expanded.value) return
    const target = event.target instanceof HTMLElement ? event.target : null
    const inTextField = !!target?.closest('input, textarea, select, [contenteditable="true"]')
    const inMenuOrControl = !!target?.closest('button, a, [role="menu"], [role="menuitem"], [role="menuitemcheckbox"], [role="separator"]')

    // 应用页仅允许 Alt+1~N 快捷切页，把普通数字键留给应用首字搜索；其余页面兼容非输入态 1~N 与 Alt+1~N
    const digit = Number(event.key)
    if ((event.altKey || (!inTextField && !onApplicationsPage)) && !event.ctrlKey && !event.metaKey && Number.isInteger(digit) && digit >= 1 && digit <= sections.length) {
      const section = sections[digit - 1]
      if (section) {
        event.preventDefault()
        void selectPage(section.value)
      }
      return
    }
    // Alt+左右方向键循环切页
    if (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault()
      const currentIdx = Math.max(0, sections.findIndex(item => item.value === page.value))
      const delta = event.key === 'ArrowRight' ? 1 : -1
      const next = sections[(currentIdx + delta + sections.length) % sections.length]
      if (next) void selectPage(next.value)
      return
    }
    // Alt+P 一键切换钉住展开
    if (event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault()
      pinned.value = !pinned.value
      showFeedback('copied', pinned.value ? '已钉住展开' : '已取消钉住')
      return
    }
    // 在应用页未聚焦输入框时键入普通字符（含数字），直接聚焦搜索框并写入首字符，避免首字丢失
    if (onApplicationsPage && !inTextField && !inMenuOrControl && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1 && /\S/.test(event.key)) {
      event.preventDefault()
      appSearch.value += event.key
      const input = appSearchEl.value
      if (input) {
        input.focus()
        void nextTick(() => {
          const end = appSearch.value.length
          input.setSelectionRange(end, end)
        })
      }
    }
  }

  function scrollWheel(event: WheelEvent): void {
    const boundary = element.value
    if (!boundary || event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey) return
    // 收起态胶囊滚轮快速调音
    if (!expanded.value) {
      if (!tucked.value && !blockingApproval.value && Math.abs(event.deltaY) > 0) {
        event.preventDefault()
        if (state.ui.islandAppearance.livingMotion !== false && onLivingWheelVolume) {
          void onLivingWheelVolume(event.deltaY)
        } else {
          void adjustCapsuleVolume(event.deltaY)
        }
      }
      return
    }
    // 嵌套面板里不可滚动的内层会截住 WebView 的默认滚动链。
    // 从命中元素向外找能沿当前方向滚动的容器；只处理岛内，不改变窗口焦点。
    let target = event.target instanceof Element ? event.target : null
    if (isContextMenuOpen() && !(target && contextMenuEl.value?.contains(target))) {
      closeContextMenu()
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
        const canX = /^(auto|scroll)$/.test(style.overflowX) && maxX > 1 &&
          (dx > 0 ? target.scrollLeft < maxX - .5 : dx < 0 && target.scrollLeft > .5)
        const canY = /^(auto|scroll)$/.test(style.overflowY) && maxY > 1 &&
          (dy > 0 ? target.scrollTop < maxY - .5 : dy < 0 && target.scrollTop > .5)
        if (canX || canY) {
          event.preventDefault()
          target.scrollBy({ left: canX ? dx : 0, top: canY ? dy : 0, behavior: 'instant' })
          return
        }
      }
      target = target.parentElement
    }
  }

  // 待回答队列清空时自动结束直答卡并平滑收起，恢复稳态无残留。
  watch(pendingPromptCount, count => {
    if (count === 0 && questionCardOpen.value) {
      questionCardOpen.value = false
      if (hostExpanded.value) {
        collapseNow(false)
      }
    }
  })

  watch(keepTaskOpen, keep => {
    if (keep) {
      clearTimeout(leaveTimer)
      if (!closeCommitted) cancelHoverClose()
    } else if (hostExpanded.value && !hovering.value && leftAfterExpand) leave()
  }, { flush: 'sync' })

  watch(() => blockingApproval.value?.id, id => {
    if (!id) return
    cancelHover()
    clearTimeout(leaveTimer)
    cancelHoverClose()
  })

  watch(hostExpanded, value => {
    dodge.lastDomPointer = null
    dodge.lastDomApproach = 'none'
    const shouldReopen = shouldReopenAfterHostCollapse({
      hostExpanded: value,
      hovering: hovering.value,
      reenterAfterClose,
      hoveringQuickAction: hoveringQuickAction.value,
      trayBlocked: trayDrawerBlocksHover()
    })
    clearDirectJumpHold()
    closeCommitted = false
    reenterAfterClose = false
    cancelHoverClose()
    if (value) {
      // 展开后自愈校准一次原生拖放目标，覆盖 WebView2 扩容或子窗口重建场景。
      if (isDesktop) {
        void invokeHost('ensure_bar_drop_target').catch(() => {})
      }
      // 悬停展开的宿主广播返回时，若指针已提前移开，直接静默撤回而不展示空壳动画。
      if (hoverExpanding && !hovering.value) {
        hoverExpanding = false
        getGeometry().cancelExpandStaging()
        expand(false)
      }
      return
    }
    hoverExpanding = false
    leftAfterExpand = false
    closeContextMenu()
    cancelAppDrag(true)
    closeAnyOpenThemedSelect(element.value)
    const geom = getGeometry()
    if (geometryMoving.value || closingFromExpanded.value) {
      // 收缩补间进行中禁止用 clearDismissVisual() 覆写 transform，避免砸断 split 卡片退场；
      // 同样推迟卸载邮件/动态页直到收起完成，杜绝首帧白屏抽空。
      geom.pendingDismissReset = true
      if (mailSelected.value) geom.pendingMailClose = true
      if (orcaActivityOpen.value) geom.pendingOrcaActivityClose = true
    } else {
      clearDismissVisual()
      mailSelected.value = false
      orcaActivityOpen.value = false
    }
    cancelHover()
    clearTimeout(leaveTimer)
    composing.value = false
    pressed.value = false
    if (shouldReopen) {
      hoverExpanding = true
      expand(true)
    }
  })

  watch(page, (nextPage, prevPage) => {
    closeContextMenu()
    hideAppNameTip()
    cancelAppDrag(true)
    mailSelected.value = false
    orcaActivityOpen.value = false
    if (prevPage && nextPage !== prevPage) {
      const prevIdx = sections.findIndex(item => item.value === prevPage)
      const nextIdx = sections.findIndex(item => item.value === nextPage)
      if (prevIdx >= 0 && nextIdx >= 0) paneDir.value = nextIdx >= prevIdx ? 1 : -1
    }
    if (!closeCommitted) cancelHoverClose()
    if (expanded.value && prevPage && nextPage !== prevPage && !motionReduced.value) {
      pageSwitching.value = true
      clearTimeout(pageSwitchTimer)
      pageSwitchTimer = setTimeout(() => { pageSwitching.value = false }, pageSwitchDuration())
    }
  }, { flush: 'sync' })

  watch(previewKeepOpen, value => { if (!value && !hovering.value) leave() })

  watch(() => shelf.busy, busy => {
    if (!busy) {
      pressed.value = false
      if (!hovering.value && leftAfterExpand) leave()
    }
  })

  watch(suppressed, () => {
    const closingInProgress = closingFromExpanded.value || (geometryMoving.value && !expanded.value)
    if (closingInProgress) {
      // 收起动画途中收到后台全屏/最大化监测广播：不打断正在播放的补间，仅延后收尾复位。
      getGeometry().pendingDismissReset = true
    } else {
      clearDismissVisual()
      cancelHoverClose()
    }
    clearQuickOcr()
    cancelHover()
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
    if (!urgentFeedback.value) {
      clearFeedback()
    }
    // 外部文件正在拖入中转站时不清空拖入状态，避免最大化资源管理器触发占用变化时误打断落盘。
    if (!receivingFiles.value) {
      hovering.value = false
    }
    pausePulseCountdown(false)
    pressed.value = false
    composing.value = false
    reenterAfterClose = false
    orcaAccountCardOpen.value = false
  })

  watch(
    () => dropZoneMorphActive?.value,
    active => {
      if (active) {
        cancelHover()
        clearTimeout(leaveTimer)
      }
    }
  )

  watch(hostExpanded, value => {
    if (value) {
      if (dropZoneProximityActive) dropZoneProximityActive.value = false
      if (dropZoneOleActive) dropZoneOleActive.value = false
    }
  })

  // 方案 A 系统舱：点击系统舱打开抽屉或切换面板的第一帧立即取消悬停展开计时器（点击/面板切换路径）；
  // 抽屉打开与在途期间由 trayDrawerBlocksHover 持续拦截鼠标移动与重新进入后的排程。
  watch(trayDrawerOpening, opening => {
    if (!opening) return
    cancelHover()
    if (hoverExpanding && !hostExpanded.value) hoverExpanding = false
  }, { flush: 'sync' })

  watch(() => state.ui.panel, (panel, prevPanel) => {
    cancelHover()
    if (panel === 'tray' && hoverExpanding && !hostExpanded.value) hoverExpanding = false
    if (shouldRescheduleHoverAfterTrayClose({
      prevPanel: prevPanel ?? null,
      panel: panel ?? null,
      hovering: hovering.value,
      hostExpanded: hostExpanded.value,
      hoveringQuickAction: hoveringQuickAction.value,
      trayBlocked: trayDrawerBlocksHover()
    })) scheduleHoverOpen()
  }, { flush: 'sync' })

  /** 统一处理来自 Win32 自愈原生通道与 Tauri Webview 兜底通道的外部文件拖放事件。 */
  async function handleExternalFileDrop(event: FileDropEventPayload): Promise<void> {
    if (!canAcceptFileDrop({ shelfBusy: shelf.busy, blockingApproval: !!blockingApproval.value })) return

    if (event.kind === 'drop') {
      const now = performance.now()
      if (shouldIgnoreDuplicateDrop(lastDropRecord, event.paths ?? [], now)) {
        receivingFiles.value = false
        if (dropZoneProximityActive) dropZoneProximityActive.value = false
        if (dropZoneOleActive) dropZoneOleActive.value = false
        return
      }
    }

    const decision = reduceFileDropEvent(
      {
        receivingFiles: receivingFiles.value,
        expanded: hostExpanded.value,
        page: page.value,
        hovering: hovering.value,
        editing: editing()
      },
      event
    )

    // 收起态（未展开面板）被外部文件拖拽靠近/进入：保持克制张口投放舱，落盘后就地胶囊回执，不强弹大面板。
    const useDropZonePod = Boolean(
      dropZoneMorphActive?.value || (!hostExpanded.value && !expanded.value && !blockingApproval.value)
    )
    if (useDropZonePod) {
      if (event.kind === 'enter' || event.kind === 'over') {
        receivingFiles.value = true
        if (event.kind === 'enter' && dropZoneOleActive) dropZoneOleActive.value = true
        cancelHover()
        clearTimeout(leaveTimer)
        clearPostDropCollapseTimer()
        cancelHoverClose()
        closeCommitted = false
        reenterAfterClose = false
        hoverExpanding = false
        leftAfterExpand = false
        manualCollapseUntil = 0
        mailSelected.value = false
        orcaActivityOpen.value = false
        orcaAccountCardOpen.value = false
        closeOcrPanel()
        closeContextMenu()
        cancelAppDrag(true)
        closeShelfPreview()
        return
      }
      if (event.kind === 'leave') {
        receivingFiles.value = false
        if (dropZoneOleActive) dropZoneOleActive.value = false
        return
      }
      receivingFiles.value = false
      if (dropZoneProximityActive) dropZoneProximityActive.value = false
      if (dropZoneOleActive) dropZoneOleActive.value = false
      if (decision.pathsToAdd.length) {
        lastDropRecord = {
          signature: buildDropSignature(decision.pathsToAdd),
          atMs: performance.now()
        }
        closeShelfPreview()
        await addShelfFiles(decision.pathsToAdd)
        if (isDisposed()) return
        if (shelf.error) {
          pushToast(shelf.error, 'error')
        } else {
          pushToast(`已收入 ${decision.pathsToAdd.length} 个文件`, 'success')
        }
      }
      return
    }

    receivingFiles.value = decision.nextReceivingFiles

    if (decision.shouldCancelCollapseAndOverlays) {
      cancelHover()
      clearTimeout(leaveTimer)
      clearPostDropCollapseTimer()
      cancelHoverClose()
      closeCommitted = false
      reenterAfterClose = false
      hoverExpanding = false
      leftAfterExpand = false
      manualCollapseUntil = 0
      mailSelected.value = false
      orcaActivityOpen.value = false
      orcaAccountCardOpen.value = false
      closeOcrPanel()
      closeContextMenu()
      cancelAppDrag(true)
    }

    if (decision.shouldSwitchToFiles && !fileDropSwitchInFlight) {
      fileDropSwitchInFlight = true
      if (!hostExpanded.value) {
        armDirectJumpHold()
      }
      // 串行挂到 visibilityIntent 尾部，防止在途的 expand(false) 晚于切页返回把中转站重新收起。
      visibilityIntent = visibilityIntent.catch(() => {}).then(async () => {
        if (isDisposed()) return
        await invokeHost('select_island_page', { page: 'files', focus: false })
      }).catch(error => {
        clearDirectJumpHold()
        receivingFiles.value = false
        pushToast(String(error), 'error')
      }).finally(() => {
        fileDropSwitchInFlight = false
      })
      await visibilityIntent
    } else if (decision.shouldSwitchToFiles && fileDropSwitchInFlight) {
      await visibilityIntent
    }

    if (decision.shouldClosePreview) {
      closeShelfPreview()
    }

    if (decision.pathsToAdd.length) {
      lastDropRecord = {
        signature: buildDropSignature(decision.pathsToAdd),
        atMs: performance.now()
      }
      leftAfterExpand = false
      await addShelfFiles(decision.pathsToAdd)
      if (isDisposed()) return
      // 外部拖放以 focus=false 展开且 OLE 期间 hovering=false，落盘后留短时内联反馈窗口再自动收起。
      schedulePostDropCollapse(decision.postDropCollapseDelayMs)
      return
    }

    if (event.kind === 'drop' && shouldSchedulePostDropCollapse({
      expanded: hostExpanded.value || expanded.value,
      hovering: hovering.value,
      pinned: pinned.value,
      editing: editing()
    })) {
      leave()
      return
    }

    if (decision.shouldScheduleLeave) {
      leave()
    }
  }

  onMounted(() => {
    void subscribeShelf().then(off => { if (isDisposed()) off(); else stopShelf = off })
      .catch(() => { shelf.error = '暂时无法同步中转文件状态' })
    if (isDesktop) {
      void invokeHost('ensure_bar_drop_target').catch(() => {})
      void listenHost<{ kind: 'enter' | 'over' | 'drop' | 'leave'; paths?: string[] }>('island-file-drop', payload => {
        void handleExternalFileDrop({ kind: payload.kind, paths: payload.paths })
      }).then(off => { if (isDisposed()) off(); else stopNativeFileDrop = off })
        .catch(() => {})
      void listenHost<{ active: boolean; source?: string }>('island-drag-proximity', payload => {
        if (payload.source === 'ole') {
          if (dropZoneOleActive) dropZoneOleActive.value = Boolean(payload.active)
        } else if (dropZoneProximityActive) {
          dropZoneProximityActive.value = Boolean(payload.active)
        }
      }).then(off => { if (isDisposed()) off(); else stopDragProximity = off })
        .catch(() => {})
      void getCurrentWebview().onDragDropEvent(async ({ payload }) => {
        if (payload.type === 'enter') {
          await handleExternalFileDrop({ kind: 'enter', paths: payload.paths })
        } else if (payload.type === 'over') {
          await handleExternalFileDrop({ kind: 'over' })
        } else if (payload.type === 'drop') {
          await handleExternalFileDrop({ kind: 'drop', paths: payload.paths })
        } else {
          await handleExternalFileDrop({ kind: 'leave' })
        }
      }).then(off => { if (isDisposed()) off(); else stopFileDrop = off })
        .catch(() => {})
    }
    void listenHost<OcrResultEvent>('island-ocr-result', payload => {
      mailSelected.value = false
      applyOcrResult(payload)
    }).then(off => {
      if (isDisposed()) off()
      else stopOcrResult = off
    }).catch(() => {})
    void listenHost<string>('island-ocr-error', message => {
      mailSelected.value = false
      applyOcrError(message, 'screen')
    }).then(off => {
      if (isDisposed()) off()
      else stopOcrError = off
    }).catch(() => {})
    void listenHost<QuickImageOcrPayload>('island-quick-image-ocr', showQuickImageOcr).then(off => {
      if (isDisposed()) off()
      else stopQuickImageOcr = off
    }).catch(() => {})
    if (isDesktop) {
      void listenHost<void>('island-window-blur', handleWindowBlur).then(off => {
        if (isDisposed()) off()
        else stopWindowBlur = off
      }).catch(() => {})
    } else {
      document.addEventListener('pointerdown', handlePreviewOutsidePointerDown)
    }
    window.addEventListener('hub:themed-select-closed', handleThemedSelectClosed)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)
  })

  onBeforeUnmount(() => {
    cancelHover()
    clearTimeout(leaveTimer)
    clearPostDropCollapseTimer()
    clearTimeout(quickOcrTimer)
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
    if (!isDesktop) document.removeEventListener('pointerdown', handlePreviewOutsidePointerDown)
    clearTimeout(closeTimer)
    clearTimeout(pageSwitchTimer)
    window.removeEventListener('hub:themed-select-closed', handleThemedSelectClosed)
    window.removeEventListener('pointerup', handlePointerUp)
    window.removeEventListener('pointercancel', handlePointerUp)
  })

  return {
    get leftAfterExpand(): boolean {
      return leftAfterExpand
    },
    get hoverExpanding(): boolean {
      return hoverExpanding
    },
    set hoverExpanding(value: boolean) {
      hoverExpanding = value
    },
    get directJumpActive(): boolean {
      return directJumpActive
    },
    set directJumpActive(value: boolean) {
      directJumpActive = value
    },
    hasHoverTimer: () => hoverTimer !== undefined,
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
  }
}
