<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import CapsuleMorphGlyph from './CapsuleMorphGlyph.vue'
import OrcaAccountRing from './OrcaAccountRing.vue'
import CapsuleOrbitTrack from './motion/CapsuleOrbitTrack.vue'
import { vGsapHover, vGsapPress } from '@/lib/gsapMotion'
import Icon from '@/components/Icon.vue'
import InlineToastBar from '@/components/InlineToastBar.vue'
import GlassLight from '@/components/GlassLight.vue'
import LiquidSkin, { type IslandVariant } from './motion/LiquidSkin.vue'
import ApprovalPrompt from './ApprovalPrompt.vue'
import OrcaActivityCard from './OrcaActivityCard.vue'
import OcrResultPanel from '@/features/ocr/OcrResultPanel.vue'
import MailNotices from '@/features/mail/MailNotices.vue'
import { providerName, useMailList, type MailNotice } from '@/features/mail/mail'
import { useApprovals } from './useApprovals'
import {
  countUnreadOrcaActivities,
  formatQuestionCapsulePrompt,
  shouldAutoExpandForPrompt,
  type OrcaActivityRecord
} from './orcaActivity'
import { useIslandEffects, type IslandCue } from './motion/useIslandEffects'
import { shouldKeepTranslationOpen } from './dismissGesture'
import { resolveCapsuleTucked } from './capsuleVisibility'
import { resolveEffectiveExpanded } from './motionEnvelope'
import { shouldRevealCapsuleForPulse } from './notificationPulse'
import type { TelemetrySnapshot } from './telemetryReadout'
import TelemetryCapsuleReadout from './TelemetryCapsuleReadout.vue'
import ClipboardPopover from '@/features/clipboard/ClipboardPopover.vue'
import TranslationPanel from '@/features/translation/TranslationPanel.vue'
import FileShelf from '@/features/files/FileShelf.vue'
import AudioMixer from '@/features/audio/AudioMixer.vue'
import PackConsole from '@/features/pack/PackConsole.vue'
import { clock, useTaskRunner } from '@/features/pack/useTaskRunner'
import { useWindowDrag } from '@/lib/useWindowDrag'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import type { HubApp } from '@/lib/desktop/types'
import {
  closeOcrPanel,
  iconFor,
  isDarkTheme,
  openSettings,
  pushToast,
  setCategory,
  startScreenOcr,
  state,
  visibleApps
} from '@/store'
import { useNotificationPulse } from './composables/useNotificationPulse'
import { useCapsuleTelemetry } from './composables/useCapsuleTelemetry'
import { useOrcaAccounts } from './composables/useOrcaAccounts'
import { CLEAR_RESTING_LAYER_PROPS, useIslandLayout } from './composables/useIslandLayout'
import { useCursorDodge } from './composables/useCursorDodge'
import { useIslandContextMenu } from './composables/useIslandContextMenu'
import { useAppDragReorder } from './composables/useAppDragReorder'
import { useIslandInteraction, type QuickImageOcrPayload } from './composables/useIslandInteraction'
import { clearRestingLayerProps, useIslandGeometry } from './composables/useIslandGeometry'

const props = defineProps<{
  previewFeedback?: { kind: string; sequence: number }
  previewKeepOpen?: boolean
  previewCue?: IslandCue
  previewTelemetry?: TelemetrySnapshot | null
  previewMail?: MailNotice[]
}>()

const element = ref<HTMLElement | null>(null)
const viewport = ref<HTMLElement | null>(null)
const panel = ref<HTMLElement | null>(null)
const topShellEl = ref<HTMLElement | null>(null)
const splitBridgeEl = ref<HTMLElement | null>(null)
const cardShellEl = ref<HTMLElement | null>(null)
const attentionEl = ref<HTMLElement | null>(null)
const capsuleTextEl = ref<HTMLElement | null>(null)
const capsuleStatusLabelEl = ref<HTMLElement | null>(null)
const quickCodeTextEl = ref<HTMLElement | null>(null)
const appGridEl = ref<HTMLElement | null>(null)
const content = ref<HTMLElement | null>(null)
const chrome = ref<HTMLElement | null>(null)
const modeNav = ref<HTMLElement | null>(null)
const ordinaryPaneEl = ref<HTMLElement | null>(null)
const dismissHandle = ref<HTMLButtonElement | null>(null)

const windowDragging = ref(false)
const windowDrag = useWindowDrag(viewport, {
  native: () => isDesktop,
  topMargin: () => (isDockedTop.value ? 0 : 8),
  onPress: () => {
    closeContextMenu()
    windowDragging.value = true
    pressed.value = true
    cancelHover()
    clearLeaveTimer()
    cancelHoverClose()
  },
  onEnd: () => {
    windowDragging.value = false
    pressed.value = false
    if (!hovering.value && interaction.leftAfterExpand) leave()
  },
  onError: error => pushToast(`无法拖动窗口：${String(error)}`, 'error')
})

function resolveVariant(mode = state.settings.theme): IslandVariant {
  if (mode === 'midnight') return 'telemetry'
  if (mode === 'mecha') return 'mecha'
  if (mode === 'pixel') return 'pixel'
  if (mode === 'blueprint') return 'blueprint'
  if (mode === 'neon') return 'neon'
  return 'standard'
}

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const dark = ref(isDarkTheme())
const variant = ref<IslandVariant>(resolveVariant())
const telemetry = computed(() => variant.value === 'telemetry')
const glassPalette = computed<'cool' | 'amber' | 'lime' | 'chalk' | 'neon'>(() => {
  if (variant.value === 'mecha') return 'amber'
  if (variant.value === 'pixel') return 'lime'
  if (variant.value === 'blueprint') return 'chalk'
  if (variant.value === 'neon') return 'neon'
  return 'cool'
})

const hostExpanded = computed(() => state.ui.islandExpanded)
const hostMailNotices = useMailList<MailNotice>('bar', 'mail_notices', 'mail-notices-changed', message => pushToast(message, 'error'))
const mailNotices = computed(() => (isDesktop ? hostMailNotices.value : (props.previewMail?.length ? props.previewMail : hostMailNotices.value)))
const mailSelected = ref(false)
const viewingMail = computed(() => mailSelected.value && mailNotices.value.length > 0)
const seenMail = ref<string[]>([])
const newMail = computed(() => mailNotices.value.filter(item => !seenMail.value.includes(item.id)))
const quickMailCode = computed(() => newMail.value.find(item => !!item.code?.trim()) ?? null)
const copyingQuickCode = ref(false)
const quickOcrClip = ref<QuickImageOcrPayload | null>(null)
const hoveringQuickAction = ref(false)
const pinned = ref(false)
const appSearch = ref('')
const appSearchEl = ref<HTMLInputElement | null>(null)
const showAppNames = computed(() => state.ui.islandAppearance.showAppNames !== false)
const appNameTip = ref<{ text: string; x: number; y: number } | null>(null)

function showAppNameTip(app: HubApp, event: MouseEvent | FocusEvent): void {
  if (showAppNames.value) return
  const target = event.currentTarget
  if (!(target instanceof HTMLElement)) return
  const rect = target.getBoundingClientRect()
  const surface = geometry.dismissSurfaceEl()
  const surfaceRect = surface?.getBoundingClientRect()
  const radius = surface ? parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 16 : 16
  // 垂直方向按圆角半径留白；水平方向只在贴边时用极小安全距，保证常规图标下方精确居中。
  const vPad = Math.max(12, radius)
  const hPad = 4
  const left = surfaceRect?.left ?? 0
  const right = surfaceRect?.right ?? window.innerWidth
  const top = surfaceRect?.top ?? 0
  const bottom = surfaceRect?.bottom ?? window.innerHeight
  const textWidth = Array.from(app.name).reduce((w, ch) => w + (ch.charCodeAt(0) > 127 ? 12 : 6.6), 0)
  const tipWidth = Math.min(160, textWidth + 18)
  const tipHeight = 24.5
  const half = tipWidth / 2
  const centerX = rect.left + rect.width / 2
  const minX = left + hPad + half
  const maxX = right - hPad - half
  const x = minX <= maxX ? Math.min(Math.max(centerX, minX), maxX) : (left + right) / 2
  // 优先显示在图标下方；空间不足翻到上方；仍不足则夹紧在面板内边距内。
  const below = rect.bottom + 6
  const above = rect.top - tipHeight - 6
  const y = below + tipHeight <= bottom - vPad
    ? below
    : above >= top + vPad
      ? above
      : Math.min(Math.max(below, top + vPad), bottom - vPad - tipHeight)
  appNameTip.value = { text: app.name, x, y }
}

function hideAppNameTip(): void {
  appNameTip.value = null
}

const filteredApps = computed(() => {
  const q = appSearch.value.trim().toLowerCase()
  if (!q) return visibleApps.value
  return visibleApps.value.filter(app =>
    app.name.toLowerCase().includes(q) || app.target.toLowerCase().includes(q)
  )
})
const mailSummary = computed(() => {
  const [first] = newMail.value
  if (!first) return ''
  if (newMail.value.length > 1) return `${newMail.value.length} 封新邮件`
  return `${providerName[first.provider]} · ${first.code ? '验证码' : '新邮件'}`
})

const { items: approvalItems, busy: answering, answer: answerApproval } =
  useApprovals(message => pushToast(message, 'error'))
/** 所有待用户交互回答/审批的队列项（普通通知 notice 单独走 6.18s 脉冲）。 */
const pendingPrompts = computed(() => approvalItems.value.filter(item => item.kind !== 'notice'))
const pendingPromptCount = computed(() => pendingPrompts.value.length)
/** 收起态胶囊轻提示摘要（格式：「项目名 · 等待回答 · N」），默认绝不强弹大面板。 */
const questionCapsulePrompt = computed(() => formatQuestionCapsulePrompt(pendingPrompts.value))
/** 仅在用户主动点击收起态轻提示（或展开态入口）时打开岛内直答卡。 */
const questionCardOpen = ref(shouldAutoExpandForPrompt())
/** Orca 最近 15 条任务动态历史记录与岛内详情卡开关。 */
const orcaActivities = ref<OrcaActivityRecord[]>([])
const selectedOrcaActivityId = ref<string | null>(null)
const orcaActivityOpen = ref(false)
const unreadOrcaActivityCount = computed(() => countUnreadOrcaActivities(orcaActivities.value))
// 打包 / 联调台的任务状态与实时日志流：与灵动岛胶囊、副条及 07 轨道联动。
const { task: runTask, log: runLog, elapsedMs: runElapsed } = useTaskRunner(
  message => pushToast(message, 'error'),
  { withLog: true }
)

const suppressed = computed(() => state.ui.fullscreenSuppressed)
const hoverClosing = ref(false)
/** 从脉冲/微卡/收起中途发起 skipIntermediateHides 直跳展开时的乐观锁定，避免宿主异步回执前出现 1–2 帧中间回缩或细线瞬切。 */
const directJumpHold = ref(false)
let directJumpHoldTimer: ReturnType<typeof setTimeout> | undefined
/** 宿主真实灵动岛窗口可见性（由 island-visibility 同步），供按需 Provider 采集判定。 */
const barWindowVisible = ref(true)
let stopIslandVisibility: (() => void) | undefined

function clearDirectJumpHold(): void {
  clearTimeout(directJumpHoldTimer)
  directJumpHoldTimer = undefined
  directJumpHold.value = false
}

function armDirectJumpHold(): void {
  directJumpHold.value = true
  clearTimeout(directJumpHoldTimer)
  directJumpHoldTimer = setTimeout(() => {
    directJumpHoldTimer = undefined
    directJumpHold.value = false
  }, 1200)
}

/** 仅当用户主动点击展开直答卡且仍有待处理项时，进入岛内直答/审批视图；绝不在收到提问时自动强弹大面板。 */
const blockingApproval = computed(() =>
  questionCardOpen.value && pendingPrompts.value.length > 0 ? pendingPrompts.value[0] : null
)
const viewingOrcaActivity = computed(() => orcaActivityOpen.value && !blockingApproval.value)
const expanded = computed(() =>
  resolveEffectiveExpanded({
    blockingApproval: !!blockingApproval.value,
    hostExpanded: hostExpanded.value,
    hoverClosing: hoverClosing.value,
    directJumpHold: directJumpHold.value
  })
)

let disposed = false
onBeforeUnmount(() => { disposed = true })

const hovering = ref(false)
const composing = ref(false)
const pressed = ref(false)
const receivingFiles = ref(false)
const geometryMoving = ref(false)
/** 标记当前是否正在执行「展开态 → 收起/细线态」过渡，供补间时长与 HRGN 包络共同判定，避免全屏避让或途中 suppressed 斩断收起动画。 */
const closingFromExpanded = ref(false)
const systemMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(systemMotion.matches)
const motionReduced = computed(() => state.ui.islandReducedMotion || reducedMotion.value)
const keepCapsuleVisible = computed(() => Boolean(state.ui.islandAppearance.keepCapsuleVisible))
const paneDir = ref<1 | -1>(1)
const contentHeight = ref(330)
const chromeHeight = ref(56)
const attentionHeight = ref(0)
const availableWidth = ref(window.screen.availWidth)
const page = computed(() => state.ui.islandPage)
const readingExplanation = ref(false)
let readingSync = Promise.resolve()

function setReadingExplanation(active: boolean) {
  if (readingExplanation.value === active) return
  readingExplanation.value = active
  if (isDesktop) {
    readingSync = readingSync
      .then(() => invokeHost<void>('set_island_reading_explanation', { active }))
      .catch(() => pushToast('无法同步灵动岛的展开状态', 'error'))
  }
}

const ocrPanelOpen = computed(() => state.ocr.open)
/** 顶栏 OCR 按钮是否持有可回看的上次识字缓存。 */
const hasOcrCache = computed(() => !ocrPanelOpen.value && state.ocr.status === 'done' && Boolean(state.ocr.text.trim()))
const keepTaskOpen = computed(() =>
  ocrPanelOpen.value ||
  viewingOrcaActivity.value ||
  (!viewingMail.value &&
    ((page.value === 'translation' && shouldKeepTranslationOpen(state.translation)) ||
      (page.value === 'clipboard' && readingExplanation.value)))
)

/* ==================== 1. 通知脉冲、遥测与 Orca 双账号 Composables ==================== */
const {
  notificationPulse,
  activePulseBanner,
  silentPulseBadge,
  hasHairlinePulseDot,
  pausePulseCountdown,
  clearPulse
} = useNotificationPulse({
  isDesktop,
  expanded,
  isTucked: () => tucked.value,
  hovering,
  blockingApproval,
  mailNotices,
  newMail,
  viewingMail,
  mailSelected,
  seenMail,
  mailSummary,
  approvalItems,
  answerApproval,
  orcaActivities,
  selectedOrcaActivityId,
  isDisposed: () => disposed
})

const {
  appearance,
  feedbackText,
  urgentFeedback,
  packStripDismissedKey,
  packHighlightTone,
  packInfoTextEl,
  runKey,
  runProgress,
  runPercentText,
  packPhase,
  packLiveBadge,
  packLiveSummary,
  peripheralDevices,
  orcaStatus,
  showPeripherals,
  telemetryPrefs,
  telemetryReadout,
  telemetryStyle,
  showQuickOcr,
  showQuickCode,
  showPackStrip,
  capsuleStatus,
  neonSign,
  capsuleBadges,
  isNoticeStatus,
  orbitActive,
  orbitTone,
  orbitSpeed,
  taskSignal,
  skinBreathState,
  showFeedback,
  clearFeedback
} = useCapsuleTelemetry({
  isDesktop,
  expanded,
  isTucked: () => tucked.value,
  blockingApproval,
  questionCapsulePrompt,
  pendingPromptCount,
  activePulseBanner,
  silentPulseBadge,
  isOrcaAccountCardOpen: () => orcaAccountCardOpen.value,
  quickOcrClip,
  quickMailCode,
  newMail,
  mailSummary,
  receivingFiles,
  runTask,
  runLog,
  runElapsed,
  motionReduced,
  geometryMoving,
  previewFeedback: () => props.previewFeedback,
  previewTelemetry: () => props.previewTelemetry,
  isDisposed: () => disposed
})

// 避让只决定收起形态；细线也能悬停展开，紧急提醒、6.18s 黄金通知脉冲或待回答轻提示期间临时轻柔浮出胶囊。
const tucked = computed(() =>
  resolveCapsuleTucked({
    fullscreenSuppressed: suppressed.value,
    keepCapsuleVisible: keepCapsuleVisible.value,
    expanded: expanded.value,
    urgentFeedback: urgentFeedback.value,
    pulseRevealing: shouldRevealCapsuleForPulse(notificationPulse.value),
    promptRevealing: !!questionCapsulePrompt.value
  })
)
const revealed = computed(() => !tucked.value)
const materialRequested = computed(() => state.ui.islandAppearance.webgl !== false)
const { active: effectsActive, quality, plainMaterial } = useIslandEffects(panel, tucked, motionReduced, materialRequested)
const shape = computed(() => tucked.value ? 'line' : expanded.value ? 'expanded' : 'compact')
const glassAvailable = ref(true)
const materialAllowed = computed(() => materialRequested.value && !motionReduced.value && !plainMaterial.value)
const materialReady = ref(false)
watch([effectsActive, materialAllowed], ([active, allowed]) => {
  if (!allowed) { materialReady.value = false; glassAvailable.value = true }
  else if (active) materialReady.value = true
}, { immediate: true })

const {
  orcaAccountCardOpen,
  switchingOrcaAccountId,
  refreshingOrcaAccounts,
  trackedOrcaAccounts,
  activeOrcaAccount,
  standbyOrcaAccount,
  showOrcaAccountRing,
  cancelOrcaRingHover,
  toggleOrcaAccountCard,
  onOrcaRingHoverEnter,
  onOrcaRingHoverLeave,
  formatOrcaAccountQuotaLine,
  handleRefreshOrcaAccounts,
  handleSwitchOrcaAccount
} = useOrcaAccounts({
  isDesktop,
  expanded,
  isTucked: () => tucked.value,
  blockingApproval,
  isShowQuickOcr: () => showQuickOcr.value,
  isActivePulseBanner: () => !!activePulseBanner.value,
  hoveringQuickAction,
  barWindowVisible,
  getTelemetryPrefs: () => telemetryPrefs.value,
  isShowPeripherals: () => showPeripherals.value,
  cancelHover: () => cancelHover(),
  showFeedback: (...args) => showFeedback(...args),
  isDisposed: () => disposed
})

/* ==================== 2. 布局、预算与方案 A 光标避让 Composables ==================== */
const layout = useIslandLayout({
  isDesktop,
  variant,
  telemetry,
  appearance,
  expanded,
  tucked,
  motionReduced,
  geometryMoving,
  closingFromExpanded,
  availableWidth,
  page,
  paneDir,
  contentHeight,
  chromeHeight,
  attentionHeight,
  modeNav,
  blockingApproval,
  pendingPromptCount,
  questionCapsulePrompt,
  viewingMail,
  viewingOrcaActivity,
  ocrPanelOpen,
  mailNotices,
  orcaActivities,
  runTask,
  packHighlightTone,
  showPackStrip,
  showOrcaAccountRing,
  orcaAccountCardOpen,
  showQuickOcr,
  showQuickCode,
  activePulseBanner,
  capsuleStatus,
  capsuleBadges,
  feedbackText,
  telemetryPrefs,
  telemetryReadout,
  telemetryStyle,
  orbitActive,
  getDodgeStageMinWidth: () => dodgeStageMinWidth.value,
  getEffectiveDodgeOffsetPx: () => effectiveDodgeOffsetPx.value,
  isDodgeVisualActive: () => dodgeVisualActive.value
})
const {
  sections,
  islandShape,
  isFloating,
  isNotch,
  isSplit,
  isDockedTop,
  notchAnchor,
  pageSwitching,
  pageSwitchDuration,
  motionMode,
  expandMs,
  collapseMs,
  motionPreset,
  shellTransition,
  pillTransition,
  paneTransition,
  contentRevealTransition,
  contentHiddenPose,
  paneInitial,
  capsuleTextTransition,
  actionHoverPose,
  actionTapPose,
  tileTapPose,
  expandedWidth,
  hasToolbarSignals,
  compactToolbarSignals,
  compactModeNavLabels,
  isTightPack,
  splitTopHeight,
  splitCardWidth,
  splitCardHeight,
  needsOuterScroll,
  visibleHeight,
  topShellHeight,
  cornerRadius,
  topEarMetrics,
  topShellWidth,
  topOrbitPath,
  notchGlassStyle,
  glassLightRadius,
  floatingShellRadius,
  expandedOuterWidth,
  bounds,
  computeDesktopStageSize,
  viewportSize,
  viewportStyle,
  rootStyle
} = layout

const dodge = useCursorDodge({
  isDesktop,
  element,
  expanded,
  hostExpanded,
  tucked,
  suppressed,
  isDockedTop,
  isSplit,
  notchAnchor,
  availableWidth,
  topShellWidth,
  splitTopHeight,
  visibleHeight,
  getViewportSize: () => viewportSize.value,
  motionReduced,
  hovering,
  hoveringQuickAction,
  windowDragging,
  barWindowVisible,
  isAppDragging: () => appDrag.value.active,
  isContextMenuOpen: () => contextMenu.value.open,
  orcaAccountCardOpen,
  blockingApproval,
  viewingOrcaActivity,
  activePulseBanner,
  questionCapsulePrompt,
  hasHoverTimer: () => interaction.hasHoverTimer(),
  cancelHover: () => cancelHover(),
  scheduleHoverOpen: () => scheduleHoverOpen(),
  clearRestingLayerProps,
  queueGeometry: () => geometry.queueGeometry(),
  isDisposed: () => disposed
})
const {
  dodgeVisualActive,
  dodgeSlidingOut,
  effectiveDodgeOffsetPx,
  dodgePassthrough,
  dodgeStageMinWidth,
  capsuleBaseRect,
  onDodgeTransitionEnd
} = dodge

layout.initViewportSize()
dodge.startDodgeContextSync()

/* ==================== 3. 右键菜单、应用拖拽、交互手势与 HRGN 几何 Composables ==================== */
const {
  contextMenuEl,
  contextMenu,
  contextMenuApp,
  contextMenuCategories,
  togglingKeepCapsule,
  normalizedAppCategoryId,
  closeContextMenu,
  onIslandContextMenu,
  toggleKeepCapsuleVisible,
  handleContextToggleKeepCapsule,
  handleContextRefresh,
  handleContextSetCategory,
  handleContextHideApp
} = useIslandContextMenu({
  isDesktop,
  element,
  panel,
  topShellEl,
  cardShellEl,
  expanded,
  hovering,
  keepCapsuleVisible,
  isNotch,
  isSplit,
  islandShape,
  topEarMetrics,
  page,
  appSearch,
  blockingApproval,
  viewingMail,
  viewingOrcaActivity,
  ocrPanelOpen,
  peripheralDevices,
  orcaStatus,
  isAppDragActive: () => appDrag.value.active,
  isAppDragTracking: () => appDrag.value.tracking,
  cancelAppDrag: clearLayers => cancelAppDrag(clearLayers),
  isLeftAfterExpand: () => interaction.leftAfterExpand,
  clearLeaveTimer: () => clearLeaveTimer(),
  editing: () => editing(),
  leave: () => leave(),
  showFeedback: (...args) => showFeedback(...args),
  isDisposed: () => disposed
})

const {
  canDragApps,
  appDrag,
  cancelAppDrag,
  onAppTilePointerDown,
  onAppTileLostPointerCapture,
  onAppTileClick
} = useAppDragReorder({
  appGridEl,
  cardShellEl,
  expanded,
  page,
  viewingMail,
  viewingOrcaActivity,
  ocrPanelOpen,
  blockingApproval,
  appSearch,
  filteredApps,
  isNotch,
  topEarMetrics,
  motionReduced,
  clearRestingLayerPropsSpec: CLEAR_RESTING_LAYER_PROPS,
  closeContextMenu,
  launch: id => launch(id),
  isDisposed: () => disposed
})

const interaction = useIslandInteraction({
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
  directJumpHold,
  clearDirectJumpHold,
  armDirectJumpHold,
  pinned,
  hovering,
  hoveringQuickAction,
  composing,
  pressed,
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
  previewKeepOpen: () => props.previewKeepOpen,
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
  isContextMenuOpen: () => contextMenu.value.open,
  closeContextMenu,
  isAppDragActive: () => appDrag.value.active,
  cancelAppDrag,
  dodge,
  getGeometry: () => geometry,
  isDisposed: () => disposed
})
const {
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
  openWechat,
  openSeparateTranslation,
  launch,
  launchFirstFilteredApp,
  keydown,
  scrollWheel
} = interaction

const geometry = useIslandGeometry({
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
  variant,
  islandShape,
  isFloating,
  isNotch,
  isSplit,
  isDockedTop,
  notchAnchor,
  expanded,
  tucked,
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
  getLastDodgeOffsetPx: () => dodge.getLastDodgeOffsetPx(),
  resetWindowDrag: () => windowDrag.reset(),
  isHoverExpanding: () => interaction.hoverExpanding,
  setHoverExpanding: value => { interaction.hoverExpanding = value },
  isDirectJumpActive: () => interaction.directJumpActive,
  setDirectJumpActive: value => { interaction.directJumpActive = value },
  expand,
  resetDismissStateAfterMotion,
  clearDismissVisual
})
const { splitCardVisible } = geometry

function updateTheme(): void {
  dark.value = isDarkTheme()
  variant.value = resolveVariant()
}
function updateMotion(): void {
  reducedMotion.value = systemMotion.matches
}
watch(() => state.settings.theme, updateTheme)

onMounted(() => {
  if (isDesktop) {
    void listenHost<boolean>('island-visibility', visible => {
      if (!disposed) barWindowVisible.value = visible !== false
    }).then(off => {
      if (disposed) off()
      else stopIslandVisibility = off
    }).catch(() => {})
  }
  systemDark.addEventListener('change', updateTheme)
  systemMotion.addEventListener('change', updateMotion)
  updateTheme()
})

onBeforeUnmount(() => {
  clearDirectJumpHold()
  stopIslandVisibility?.()
  systemDark.removeEventListener('change', updateTheme)
  systemMotion.removeEventListener('change', updateMotion)
})
</script>

<template>
  <div ref="viewport" class="island-viewport" :class="[`anchor-${state.ui.islandAnchor}`, `shape-${islandShape}`, { 'desktop-shell': isDesktop }]" :style="viewportStyle">
  <section ref="element" class="island-hit-area"
    :class="[{ expanded, 'page-switching': pageSwitching, moving: geometryMoving, desktop: isDesktop, dark, telemetry, compact: expandedWidth < 620, narrow: expandedWidth < 440, tucked: !revealed, reduced: state.ui.islandReducedMotion || reducedMotion, suppressed: tucked, avoiding: suppressed, 'dodge-sliding': dodgeVisualActive || effectiveDodgeOffsetPx !== 0, 'dodge-passthrough': dodgePassthrough }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`]"
    :style="rootStyle" aria-label="顶部灵动岛"
    @mouseenter="enter($event)" @mouseleave="onMouseLeave" @pointermove="trackPointerSpeed" @transitionend="onDodgeTransitionEnd" @focusout="focusout" @keydown="keydown" @wheel="scrollWheel" @contextmenu="onIslandContextMenu"
    @pointerdown="pressed = true" @compositionstart="composing = true" @compositionend="composing = false">
    <button v-if="!revealed" class="tuck-trigger" type="button" aria-label="展开灵动岛" @click="expand(true, true)">
      <span v-if="hasHairlinePulseDot" class="tuck-pulse-dot" :class="silentPulseBadge ? `tone-${silentPulseBadge.tone}` : 'tone-success'" aria-hidden="true" />
    </button>
    <div
      ref="panel"
      class="island solid-surface"
      :data-motion="motionMode"
      :data-shape="islandShape"
      :class="[{ expanded, 'page-switching': pageSwitching, tucked: !revealed, telemetry, 'no-physics': !(effectsActive && quality === 'full') && !motionReduced }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`]"
    >
      <LiquidSkin
        v-if="!isSplit"
        :width="topShellWidth"
        :height="visibleHeight"
        :shape="shape"
        :variant="variant"
        :contour-mode="isNotch ? 'notch' : 'floating'"
        :anchor="notchAnchor"
        :radius="isNotch ? topEarMetrics.bottomCorner : cornerRadius"
        :moving="geometryMoving || pageSwitching"
        :breath-state="skinBreathState"
        :reduced="motionReduced"
      />
      <GlassLight
        v-if="!isSplit && materialReady && glassAvailable"
        :style="notchGlassStyle"
        :light-surface="!dark"
        :signal="taskSignal"
        :quality="quality"
        :active="effectsActive"
        :paused="pageSwitching"
        :corner-radius="isNotch ? topEarMetrics.bottomCorner : glassLightRadius[variant]"
        :palette="glassPalette"
        @unavailable="glassAvailable = false"
      />
      <CapsuleOrbitTrack
        v-if="!isSplit"
        :width="topShellWidth"
        :height="visibleHeight"
        :corner-radius="cornerRadius"
        :custom-path="isNotch ? topOrbitPath : ''"
        :active="orbitActive"
        :tone="orbitTone"
        :speed="orbitSpeed"
        :reduced="motionReduced"
      />
      <span v-if="state.ui.wechatEnabled && state.ui.wechatAttention && !tucked && !isSplit" class="attention-dot" role="img" title="微信有待关注提醒" aria-label="微信有待关注提醒" />

      <div
        ref="topShellEl"
        class="island-top-shell"
        :class="{ 'is-mothership': isSplit, 'is-mothership-expanded': isSplit && expanded && !blockingApproval }"
      >
        <LiquidSkin
          v-if="isSplit"
          :width="topShellWidth"
          :height="topShellHeight"
          :shape="shape"
          :variant="variant"
          contour-mode="notch"
          :anchor="notchAnchor"
          :moving="geometryMoving || pageSwitching"
          :breath-state="skinBreathState"
          :reduced="motionReduced"
        />
        <CapsuleOrbitTrack
          v-if="isSplit"
          :width="topShellWidth"
          :height="topShellHeight"
          :corner-radius="cornerRadius"
          :custom-path="topOrbitPath"
          :active="orbitActive"
          :tone="orbitTone"
          :speed="orbitSpeed"
          :reduced="motionReduced"
        />
        <span v-if="state.ui.wechatEnabled && state.ui.wechatAttention && !tucked && isSplit" class="attention-dot" role="img" title="微信有待关注提醒" aria-label="微信有待关注提醒" />
        <div class="capsule-bar" :class="{ 'has-quick-code': showQuickOcr || showQuickCode }">
        <button class="capsule" :class="{ 'has-feedback': isNoticeStatus }" type="button" :aria-expanded="expanded"
          :title="expanded ? '单击收起 · 按住拖动位置' : (capsuleStatus.tooltip || '单击展开 · 滚轮调音')"
          :aria-label="blockingApproval ? blockingApproval.title : `${capsuleStatus.ariaText || capsuleStatus.text}，${expanded ? '收起面板' : '展开面板'}`"
          :inert="!revealed" aria-description="按住拖动位置，单击展开或收起"
          @pointerdown.stop="windowDrag.begin" @click="activateCapsule" @contextmenu.prevent>
          <span
            ref="capsuleTextEl"
            class="capsule-text"
            :class="{ feedback: isNoticeStatus }"
            aria-hidden="true"
          >
            <span v-if="telemetry && !expanded" class="telemetry-led" :class="capsuleStatus.kind" />
            <span v-else-if="variant === 'mecha' && !expanded" class="mecha-badge">U·06</span>
            <span v-else-if="variant === 'pixel' && !expanded" class="pixel-hp">♥HP</span>
            <span v-else-if="variant === 'blueprint' && !expanded" class="bp-tag">图 01</span>
            <span v-else-if="variant === 'neon' && !expanded" class="neon-sign">{{ neonSign }}</span>
            <span class="capsule-label" :class="{ 'is-telemetry': capsuleStatus.kind === 'telemetry', 'is-pulse': capsuleStatus.kind === 'pulse', 'is-question': capsuleStatus.kind === 'question' }">
              <TelemetryCapsuleReadout
                v-if="capsuleStatus.kind === 'telemetry' && telemetryReadout"
                :readout="telemetryReadout"
                :style-mode="telemetryStyle"
                :reduced="motionReduced"
              />
              <template v-else-if="capsuleStatus.kind === 'question' && capsuleStatus.projectName">
                <CapsuleMorphGlyph
                  kind="question"
                  :reduced="motionReduced"
                />
                <span class="capsule-prompt-dot" :class="{ 'is-reduced': motionReduced }" aria-hidden="true" />
                <strong class="capsule-project-name">{{ capsuleStatus.projectName }}</strong>
                <span class="capsule-sep" aria-hidden="true">·</span>
                <span class="capsule-prompt-tail">等待回答 · {{ questionCapsulePrompt?.count ?? pendingPromptCount }}</span>
              </template>
              <template v-else-if="capsuleStatus.kind === 'pulse' && capsuleStatus.projectName">
                <CapsuleMorphGlyph
                  kind="pulse"
                  :error="activePulseBanner?.tone === 'warning'"
                  :reduced="motionReduced"
                />
                <strong class="capsule-project-name">{{ capsuleStatus.projectName }}</strong>
                <span class="capsule-sep" aria-hidden="true">·</span>
                <span class="capsule-pulse-status" :class="{ 'is-warn': activePulseBanner?.tone === 'warning' }">{{ capsuleStatus.statusLabel || '已完成' }}</span>
                <template v-if="capsuleStatus.oneLineSummary">
                  <span class="capsule-sep" aria-hidden="true">·</span>
                  <span class="capsule-pulse-summary">{{ capsuleStatus.oneLineSummary }}</span>
                </template>
              </template>
              <template v-else>
                <CapsuleMorphGlyph
                  v-if="capsuleStatus.kind !== 'idle'"
                  :kind="capsuleStatus.kind"
                  :error="capsuleStatus.icon === 'info'"
                  :progress="runTask.stage === 'running' ? runProgress : null"
                  :reduced="motionReduced"
                />
                <span ref="capsuleStatusLabelEl" class="capsule-status-text">{{ capsuleStatus.text }}</span>
                <span v-if="runTask.stage === 'running' && runPercentText" class="capsule-pct">{{ runPercentText }}</span>
              </template>
            </span>
            <!-- 纯 Orca 无头双账号双层微缩同心环：点击/悬停展开岛内双账号一键切号微卡 -->
            <span
              v-if="showOrcaAccountRing"
              class="orca-ring-trigger"
              :class="{ 'is-open': orcaAccountCardOpen }"
              role="button"
              tabindex="-1"
              :title="`Orca 账号：${activeOrcaAccount?.email || '托管账号'}（点击或悬停快速无头切号）`"
              @pointerdown.stop
              @pointerenter.stop="onOrcaRingHoverEnter"
              @pointerleave.stop="onOrcaRingHoverLeave"
              @click.stop="toggleOrcaAccountCard"
            >
              <OrcaAccountRing
                :primary="activeOrcaAccount"
                :secondary="standbyOrcaAccount"
                :switching="!!switchingOrcaAccountId"
                :active="orcaAccountCardOpen"
              />
            </span>
            <!-- 右侧副舱微徽标：与时钟/微读数和平并存 -->
            <span v-if="capsuleBadges.length && !expanded" class="capsule-badges">
              <span
                v-for="badge in capsuleBadges"
                :key="badge.id"
                class="capsule-badge"
                :class="[badge.tone ? `tone-${badge.tone}` : '', { 'is-clickable': badge.action === 'focus-orca' || badge.action === 'pulse-badge' }]"
                :title="badge.title"
                @pointerdown="badge.action ? $event.stopPropagation() : undefined"
                @click="badge.action === 'focus-orca' ? ($event.stopPropagation(), focusOrcaFromBadge()) : badge.action === 'pulse-badge' ? ($event.stopPropagation(), handlePulseAction(silentPulseBadge)) : undefined"
              >
                <Icon :name="badge.icon" :size="11" />{{ badge.text }}
              </span>
            </span>
            <span v-if="variant === 'mecha' && !expanded && !capsuleBadges.length" class="mecha-ribs"><i /><i /><i /></span>
            <span v-else-if="variant === 'pixel' && !expanded && !capsuleBadges.length" class="pixel-lv">1UP</span>
            <span v-else-if="variant === 'blueprint' && !expanded && !capsuleBadges.length" class="bp-scale">1:1</span>
            <span v-else-if="variant === 'neon' && !expanded && !capsuleBadges.length" class="neon-hours">24H</span>
          </span>
          <span class="grip" aria-hidden="true" />
        </button>
        <!-- 检测到 Win+Shift+S 等新截图进入剪贴板时：收起态浮现一键识字按钮 -->
        <GsapPresence
          :initial="motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }"
          :animate="{ opacity: 1, x: 0, scale: 1 }"
          :exit="motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }"
          :transition="pillTransition"
        >
          <div
            v-if="showQuickOcr && quickOcrClip"
            key="quick-ocr"
            class="capsule-ocr-actions"
            @pointerenter="hoveringQuickAction = true; cancelHover(); scheduleQuickOcrExpire(15000)"
            @pointerleave="hoveringQuickAction = false"
          >
            <button
              v-gsap-press="actionTapPose"
              class="capsule-code-btn capsule-ocr-btn"
              type="button"
              title="识别刚刚截取的图片中的文字"
              @click.stop="triggerQuickImageOcr"
            >
              <Icon name="scan-text" :size="11" />
              <span>识字</span>
            </button>
            <button
              v-gsap-press="actionTapPose"
              class="capsule-ocr-dismiss"
              type="button"
              title="关闭提示"
              aria-label="关闭截图识字提示"
              @click.stop="clearQuickOcr"
            >
              <Icon name="close" :size="10" />
            </button>
          </div>
        </GsapPresence>
        <!-- 检测到新邮件验证码时：收起态直接露出一键直拷按钮 -->
        <GsapPresence
          :initial="motionReduced ? false : { opacity: 0, x: -4, scale: 0.94 }"
          :animate="{ opacity: 1, x: 0, scale: 1 }"
          :exit="motionReduced ? { opacity: 0 } : { opacity: 0, x: -4, scale: 0.94 }"
          :transition="pillTransition"
        >
          <button
            v-if="showQuickCode && quickMailCode"
            key="quick-code"
            v-gsap-press="actionTapPose"
            class="capsule-code-btn"
            type="button"
            :disabled="copyingQuickCode"
            :title="`一键复制来自 ${quickMailCode.sender || '邮件'} 的验证码`"
            @click.stop="copyQuickMailCode"
          >
            <Icon name="copy" :size="11" />
            <span ref="quickCodeTextEl">{{ quickMailCode.code }}</span>
          </button>
        </GsapPresence>
      </div>
      <!-- 打包/联调实时日志、INFO、出错详情与剩余分钟副条 -->
      <GsapPresence
        :initial="motionReduced ? false : { opacity: 0, y: -4 }"
        :animate="{ opacity: 1, y: 0 }"
        :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4 }"
        :transition="pillTransition"
      >
        <div
          v-if="showPackStrip"
          key="pack-live-strip"
          class="capsule-pack-strip"
          :class="`is-${packLiveBadge.toLowerCase()}`"
          role="status"
          @click="openPackConsoleFromCapsule"
        >
          <span class="pack-badge">{{ packLiveBadge }}</span>
          <span ref="packInfoTextEl" class="pack-msg" :title="packLiveSummary">{{ packLiveSummary }}</span>
          <span v-if="runTask.stage === 'error'" class="pack-jump">查看日志 ↗</span>
          <button
            v-else-if="runTask.stage !== 'running'"
            type="button"
            class="pack-dismiss"
            title="收起提示"
            aria-label="收起打包状态条"
            @click.stop="packStripDismissedKey = runKey; packHighlightTone = null"
          >
            <Icon name="close" :size="10" />
          </button>
          <span v-if="runTask.stage === 'running'" class="pack-bar">
            <i :style="{ width: runProgress !== null ? `${Math.round(runProgress * 100)}%` : '38%' }" :class="{ indeterminate: runProgress === null }" />
          </span>
        </div>
      </GsapPresence>
      <!-- 纯 Orca 双账号一键无头切号微卡（严格落在顶栏 HRGN 内，零独立弹窗、零外网请求） -->
      <GsapPresence
        :initial="motionReduced ? false : { opacity: 0, y: -4, scale: 0.96 }"
        :animate="{ opacity: 1, y: 0, scale: 1 }"
        :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }"
        :transition="pillTransition"
      >
        <div
          v-if="orcaAccountCardOpen && !expanded && !tucked && trackedOrcaAccounts.length"
          key="orca-accounts-card"
          class="capsule-orca-accounts"
          role="region"
          aria-label="Orca 双账号一键无头切换"
          @pointerdown.stop
          @pointerenter="hoveringQuickAction = true; cancelHover()"
          @pointerleave="hoveringQuickAction = false"
        >
          <div class="orca-card-head">
            <span class="orca-card-title">Orca 无头双账号</span>
            <div class="orca-card-head-actions">
              <button
                type="button"
                class="orca-card-icon-btn"
                :disabled="refreshingOrcaAccounts || !!switchingOrcaAccountId"
                title="立即刷新 Orca 托管账号状态"
                aria-label="刷新 Orca 账号"
                @click.stop="handleRefreshOrcaAccounts"
              >
                <Icon name="refresh" :size="11" />
              </button>
              <button
                type="button"
                class="orca-card-icon-btn"
                title="收起账号卡"
                aria-label="关闭 Orca 账号切换卡"
                @click.stop="orcaAccountCardOpen = false"
              >
                <Icon name="close" :size="11" />
              </button>
            </div>
          </div>
          <div class="orca-card-grid">
            <button
              v-for="acc in trackedOrcaAccounts"
              :key="acc.id"
              v-gsap-press="actionTapPose"
              type="button"
              class="orca-account-chip"
              :class="{ 'is-active': acc.active, 'is-limited': acc.quota.rateLimited, 'is-switching': switchingOrcaAccountId === acc.id }"
              :disabled="acc.active || !!switchingOrcaAccountId"
              :title="acc.active ? `当前活跃账号：${acc.email}` : `点击无头切换至 ${acc.email}`"
              @click.stop="handleSwitchOrcaAccount(acc)"
            >
              <div class="orca-chip-top">
                <OrcaAccountRing
                  :primary="acc"
                  :secondary="null"
                  :switching="switchingOrcaAccountId === acc.id"
                  :active="acc.active"
                />
                <span class="orca-chip-name">{{ acc.shortLabel }}</span>
                <span v-if="acc.active" class="orca-chip-tag">当前</span>
                <span v-else-if="switchingOrcaAccountId === acc.id" class="orca-chip-tag">切换中</span>
                <span v-else class="orca-chip-tag switchable">切换</span>
              </div>
              <span class="orca-chip-meta">{{ formatOrcaAccountQuotaLine(acc) }}</span>
            </button>
          </div>
        </div>
      </GsapPresence>
      <span class="capsule-announcement" role="status" aria-atomic="true">{{ !tucked && isNoticeStatus ? capsuleStatus.text : '' }}</span>
        <div
          ref="chrome"
          v-show="!blockingApproval"
          class="island-chrome"
          :class="{ 'is-split-chrome': isSplit }"
          :inert="!expanded"
          @pointerdown="isSplit ? windowDrag.begin($event) : undefined"
          @click="isSplit ? windowDrag.consumeClick($event) : undefined"
        >
          <header
            class="toolbar choreo-tier-1"
            :class="{
              'is-dense-signals': compactToolbarSignals,
              'is-compact-nav': compactModeNavLabels,
              'is-tight-pack': isTightPack
            }"
          >
            <nav ref="modeNav" class="mode-nav" aria-label="灵动岛功能" @mouseleave="cancelTabHover">
              <button v-for="(section, idx) in sections" :key="section.value" v-gsap-press="actionTapPose" type="button"
                :title="`${section.label}（Alt+${idx + 1}）`" :aria-label="section.label" :aria-pressed="!viewingMail && !viewingOrcaActivity && !ocrPanelOpen && page === section.value"
                :class="{ selected: !viewingMail && !viewingOrcaActivity && !ocrPanelOpen && page === section.value }"
                @mouseenter="onTabHoverEnter(section.value)"
                @mouseleave="cancelTabHover"
                @click="onTabClick(section.value)">
                <span
                  v-if="!viewingMail && !viewingOrcaActivity && !ocrPanelOpen && page === section.value"
                  data-flip-id="island-nav-pill"
                  class="mode-selection"
                  aria-hidden="true"
                />
                <Icon :name="section.icon" :size="19" :stroke="1.7" />
                <span class="mode-label">{{ section.label }}</span>
              </button>
            </nav>
            <span class="tool-divider nav-tools-divider" aria-hidden="true" />
            <div class="tools">
              <!-- 分组 1：状态信号组（带 6px 彩点暗底胶囊：打包 / 待答 / Orca / 邮件） -->
              <template v-if="hasToolbarSignals">
                <div
                  class="tool-group is-signals"
                  :class="{ 'is-compact': compactToolbarSignals }"
                  role="group"
                  aria-label="状态信号"
                >
                  <button
                    v-if="(runTask.stage === 'running' || packHighlightTone !== null) && (viewingMail || ocrPanelOpen || page !== 'pack')"
                    v-gsap-press="actionTapPose"
                    class="toolbar-pack-pill"
                    :class="runTask.stage === 'error' ? 'is-err' : runTask.stage === 'done' ? 'is-done' : 'is-run'"
                    type="button"
                    :title="`${runTask.name || '打包'}：${packLiveSummary}（点击切回打包台）`"
                    @click="openPackConsoleFromCapsule"
                  >
                    <span class="pill-dot" aria-hidden="true" />
                    <span class="pill-text">{{ packPhase.label || '打包' }}</span>
                    <span v-if="runTask.stage === 'running'" class="pill-time">{{ clock(runElapsed) }}</span>
                  </button>
                  <button
                    v-if="pendingPromptCount > 0"
                    v-gsap-press="actionTapPose"
                    class="signal-pill is-prompt"
                    type="button"
                    :title="`有 ${pendingPromptCount} 条待回答提问，点击展开直答卡`"
                    :aria-label="`有 ${pendingPromptCount} 条待回答提问`"
                    @click="openQuestionCard"
                  >
                    <span class="signal-dot is-warn" aria-hidden="true" />
                    <Icon name="info" :size="13" />
                    <span class="signal-count">{{ pendingPromptCount > 9 ? '9+' : pendingPromptCount }}</span>
                  </button>
                  <button
                    v-if="orcaActivities.length > 0"
                    v-gsap-press="actionTapPose"
                    class="signal-pill is-orca"
                    :class="{ 'has-unread': unreadOrcaActivityCount > 0 }"
                    type="button"
                    :title="viewingOrcaActivity ? '返回当前功能' : `查看 Orca 任务动态（${orcaActivities.length} 条）`"
                    aria-label="Orca 任务动态"
                    :aria-pressed="viewingOrcaActivity"
                    @click="viewingOrcaActivity ? (orcaActivityOpen = false) : openOrcaActivityCard()"
                  >
                    <span v-if="unreadOrcaActivityCount > 0" class="signal-dot is-accent" aria-hidden="true" />
                    <Icon name="bot" :size="14" />
                    <span v-if="unreadOrcaActivityCount > 0" class="signal-count">{{ unreadOrcaActivityCount > 9 ? '9+' : unreadOrcaActivityCount }}</span>
                  </button>
                  <button
                    v-if="mailNotices.length"
                    v-gsap-press="actionTapPose"
                    class="signal-pill is-mail"
                    type="button"
                    :title="viewingMail ? '返回当前功能' : mailSummary || '查看最近邮件'"
                    aria-label="最近邮件"
                    :aria-pressed="viewingMail"
                    @click="orcaActivityOpen = false; closeOcrPanel(); mailSelected = !viewingMail"
                  >
                    <span class="signal-dot is-success" aria-hidden="true" />
                    <Icon name="mail" :size="14" />
                    <span class="signal-count">{{ mailNotices.length > 9 ? '9+' : mailNotices.length }}</span>
                  </button>
                </div>
                <span class="tool-divider" aria-hidden="true" />
              </template>

              <!-- 分组 2：快捷动作组（截图识字合并缓存角标、独立翻译窗） -->
              <div class="tool-group is-actions" role="group" aria-label="快捷动作">
                <button
                  v-gsap-press="actionTapPose"
                  class="round-action"
                  :class="{ 'has-ocr-cache': hasOcrCache }"
                  type="button"
                  :title="hasOcrCache ? `点击回看上次识字结果，右键或按 ${state.shortcuts.ocr || 'Ctrl+Shift+O'} 重新截图识字` : `截图识字（${state.shortcuts.ocr || 'Ctrl+Shift+O'}）`"
                  :aria-label="hasOcrCache ? '回看上次识字结果或重新截图识字' : '截图识字'"
                  :aria-pressed="ocrPanelOpen"
                  @click="handleOcrToolbarClick"
                  @contextmenu.prevent="startScreenOcr"
                >
                  <Icon name="scan-text" :size="18" />
                  <i v-if="hasOcrCache" class="ocr-cache-dot" aria-hidden="true" />
                </button>
                <button
                  v-if="!viewingMail && !viewingOrcaActivity && !ocrPanelOpen && page === 'translation'"
                  v-gsap-press="actionTapPose"
                  class="round-action"
                  type="button"
                  title="独立翻译窗口"
                  aria-label="独立翻译窗口"
                  @click="openSeparateTranslation"
                ><Icon name="external" :size="18" /></button>
              </div>
              <span class="tool-divider" aria-hidden="true" />

              <!-- 分组 3：窗口控制组（常驻 / 钉住 / 设置 / 收起，常态低饱和灰、hover 提亮） -->
              <div class="tool-group is-controls" role="group" aria-label="窗口控制">
                <button
                  v-gsap-press="actionTapPose"
                  class="round-action keep-capsule-action"
                  type="button"
                  :disabled="togglingKeepCapsule"
                  :title="keepCapsuleVisible ? '胶囊常驻：开（点击恢复闲置自动缩成细线）' : '胶囊常驻：关（点击让收起胶囊常驻顶部）'"
                  aria-label="收起态胶囊常驻显示"
                  :aria-pressed="keepCapsuleVisible"
                  @click="toggleKeepCapsuleVisible"
                ><Icon name="eye" :size="18" /></button>
                <button v-gsap-press="actionTapPose" class="round-action pin-action" type="button" :title="pinned ? '已钉住展开（点击或按 Esc 取消）' : '钉住展开，移开鼠标不自动收起（Alt+P）'" aria-label="钉住灵动岛" :aria-pressed="pinned" @click="pinned = !pinned"><Icon name="pin" :size="18" /></button>
                <button v-gsap-press="actionTapPose" class="round-action" type="button" title="设置" aria-label="设置" @click="openSettings()"><Icon name="settings" :size="18" /></button>
                <button v-gsap-press="actionTapPose" class="round-action collapse-action" type="button" title="收起（Esc）" aria-label="收起灵动岛" @click="collapseNow(true)"><Icon name="chevron-down" :size="18" /></button>
              </div>
            </div>
          </header>
        </div>
      </div>

      <!-- split 模式透明无视觉指针桥接层：覆盖 8px 视觉缝隙并纳入 SetWindowRgn，跨缝移动绝不误触发 mouseleave -->
      <div
        v-if="isSplit && splitCardVisible"
        ref="splitBridgeEl"
        class="split-pointer-bridge"
        :class="{ 'is-inactive': !expanded }"
        aria-hidden="true"
      />

      <div
        ref="cardShellEl"
        class="island-body-shell"
        :class="{ 'is-split-card': isSplit, 'is-split-hidden': isSplit && !splitCardVisible }"
      >
        <LiquidSkin
          v-if="isSplit"
          :width="splitCardWidth"
          :height="splitCardHeight"
          shape="expanded"
          :variant="variant"
          contour-mode="floating"
          :split-card="true"
          :moving="geometryMoving || pageSwitching"
          :breath-state="skinBreathState"
          :reduced="motionReduced"
        />
        <GlassLight
          v-if="isSplit && expanded && materialReady && glassAvailable"
          :light-surface="!dark"
          :signal="taskSignal"
          :quality="quality"
          :active="effectsActive"
          :paused="pageSwitching"
          :corner-radius="floatingShellRadius[variant]"
          :palette="glassPalette"
          @unavailable="glassAvailable = false"
        />
        <div class="expanded-content choreo-tier-2" :class="{ 'can-scroll': needsOuterScroll, 'fixed-search': !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'clipboard' && !state.ui.detailId }" :inert="!expanded" @scroll.passive="closeContextMenu">
          <div v-if="state.ui.wechatAttention && !blockingApproval" ref="attentionEl" class="attention-strip" role="status">
            <span>微信有新提醒</span>
            <button type="button" @click="openWechat">打开微信</button>
            <button type="button" @click="invokeHost('clear_wechat_attention')">清除待关注</button>
          </div>
          <div
            ref="content"
            class="island-content"
          >
          <ApprovalPrompt
            v-if="blockingApproval"
            :items="pendingPrompts"
            :card="blockingApproval"
            :count="pendingPromptCount"
            :busy="answering"
            @answer="handleApprovalAnswer"
            @close="closeQuestionCard"
          />
          <OrcaActivityCard
            v-else-if="viewingOrcaActivity && (expanded || geometryMoving)"
            :items="orcaActivities"
            :selected-id="selectedOrcaActivityId"
            @select="selectOrcaActivity"
            @mark-all-read="markAllOrcaRead"
            @clear-all="clearAllOrcaActivities"
            @close="orcaActivityOpen = false"
            @open-settings="openSettings('notifications')"
            @activate-project="handleActivateOrcaProject"
            @copied="name => showFeedback('copied', `已复制 ${name} 详情`)"
          />
          <OcrResultPanel v-else-if="ocrPanelOpen && (expanded || geometryMoving)" />
          <MailNotices v-else-if="viewingMail && (expanded || geometryMoving)" :notices="mailNotices" @error="pushToast($event, 'error')" />
          <div v-show="!blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail" ref="ordinaryPaneEl" class="ordinary-pane" :style="{ '--pane-dir': paneDir }">
            <div
              v-if="page === 'applications'"
              key="applications"
              class="applications"
            >
              <div class="app-toolbar">
                <div class="app-search-box">
                  <Icon name="search" :size="13" />
                  <input
                    ref="appSearchEl"
                    v-model="appSearch"
                    type="text"
                    spellcheck="false"
                    autocomplete="off"
                    placeholder="打字筛选应用，回车启动首项…"
                    aria-label="筛选应用"
                    @keydown.enter.prevent="launchFirstFilteredApp"
                  />
                  <button v-if="appSearch" class="app-search-clear" type="button" aria-label="清空应用搜索" @click="appSearch = ''">
                    <Icon name="close" :size="12" />
                  </button>
                </div>
              </div>
              <nav class="categories" aria-label="应用分类">
                <button v-for="category in state.categories" :key="category.id" v-gsap-press="actionTapPose" type="button"
                  :class="{ selected: state.ui.activeCategoryId === category.id }" :aria-pressed="state.ui.activeCategoryId === category.id"
                  @click="setCategory(category.id)">{{ category.name }}</button>
              </nav>
              <div v-if="!filteredApps.length" class="empty-guide-card" role="status">
                <span class="empty-guide-icon" aria-hidden="true">
                  <Icon :name="appSearch ? 'search' : 'grid'" :size="20" />
                </span>
                <strong class="empty-guide-title">{{ appSearch ? '未找到匹配的应用' : '当前分类暂无应用' }}</strong>
                <p class="empty-guide-desc">
                  {{ appSearch ? '尝试缩短搜索关键词，或清空筛选查看全部分类。' : '在应用管理中添加常用软件、目录或网址，展开灵动岛即可一键启动。' }}
                </p>
                <button
                  v-gsap-press="actionTapPose"
                  type="button"
                  class="empty-guide-cta"
                  @click="appSearch ? (appSearch = '') : openSettings('apps')"
                >
                  <Icon :name="appSearch ? 'close' : 'plus'" :size="13" />
                  <span>{{ appSearch ? '清空筛选' : '添加常用应用' }}</span>
                </button>
              </div>
              <div
                v-else
                ref="appGridEl"
                class="app-grid scroll-y"
                :class="{ 'with-names': showAppNames, 'is-reordering': appDrag.active }"
                @scroll.passive="closeContextMenu(); hideAppNameTip()"
              >
                <button
                  v-for="app in filteredApps"
                  :key="app.id"
                  v-gsap-hover="appDrag.active ? undefined : actionHoverPose"
                  v-gsap-press="appDrag.active ? undefined : tileTapPose"
                  :data-app-id="app.id"
                  draggable="false"
                  class="app-tile"
                  :class="{
                    'is-broken': !!app.broken,
                    'is-draggable': canDragApps,
                    'is-drag-source': appDrag.active && appDrag.appId === app.id,
                    'is-drag-over-before': appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'before',
                    'is-drag-over-after': appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'after'
                  }"
                  type="button"
                  :aria-label="app.broken ? `${app.name}（目标已失效）` : app.name"
                  @pointerdown="onAppTilePointerDown($event, app)"
                  @lostpointercapture="onAppTileLostPointerCapture"
                  @mouseenter="showAppNameTip(app, $event)"
                  @mouseleave="hideAppNameTip"
                  @focus="showAppNameTip(app, $event)"
                  @blur="hideAppNameTip"
                  @dragstart.prevent
                  @click="onAppTileClick(app.id, $event)"
                >
                  <span v-if="app.broken" class="broken-dot" aria-hidden="true" />
                  <img v-if="iconFor(app.target)" :src="iconFor(app.target)" alt="" draggable="false" />
                  <span v-else class="fallback" :style="{ background: app.color }">{{ app.initials }}</span>
                  <span class="app-name" :class="{ 'is-inline': showAppNames }">{{ app.name }}</span>
                </button>
              </div>
            </div>
            <div
              v-else
              :key="page"
              class="feature-pane scroll-y"
              @scroll.passive="closeContextMenu"
            >
              <ClipboardPopover v-if="page === 'clipboard'" @reading-explanation="setReadingExplanation" />
              <TranslationPanel v-else-if="page === 'translation'" />
              <FileShelf v-else-if="page === 'files'" :drag-over="receivingFiles" />
              <AudioMixer v-else-if="page === 'audio'" :active="expanded" />
              <PackConsole v-else-if="page === 'pack'" />
            </div>
          </div>
        </div>
        </div>
        <div
          v-if="expanded && appDrag.active"
          class="app-drag-ghost"
          :style="{ left: `${appDrag.ghostX}px`, top: `${appDrag.ghostY}px` }"
          aria-hidden="true"
        >
          <img v-if="iconFor(appDrag.appTarget)" :src="iconFor(appDrag.appTarget)" alt="" draggable="false" />
          <span v-else class="fallback" :style="{ background: appDrag.appColor }">{{ appDrag.appInitials }}</span>
          <span class="app-drag-ghost-name">{{ appDrag.appName }}</span>
        </div>
        <InlineToastBar v-if="expanded && !state.ui.settingsOpen" compact :items="state.toasts" />
        <button
          v-if="expanded && !blockingApproval"
          ref="dismissHandle"
          class="dismiss-handle"
          type="button"
          title="单击或向上轻推收起"
          aria-label="收起灵动岛（底部拉条）"
          @pointerdown.stop="beginDismissDrag"
          @pointermove.stop="moveDismissDrag"
          @pointerup.stop="endDismissDrag($event, false)"
          @pointercancel.stop="endDismissDrag($event, true)"
          @lostpointercapture.stop="endDismissDrag($event, true)"
          @click.stop="onDismissClick"
        >
          <span class="dismiss-pill" aria-hidden="true" />
        </button>
      </div>
      <!-- 展开态自绘右键菜单：挂载于 panel 顶层，floating/notch 直接复用一体 HRGN，split 按触发区精准夹紧在 topShellEl 或 cardShellEl 各自 HRGN 内，绝不跨 8px 缝隙跳变 -->
      <div
        v-if="expanded && contextMenu.open"
        ref="contextMenuEl"
        class="island-ctx-menu"
        :class="{
          'is-app-menu': contextMenu.mode === 'app' && !!contextMenuApp,
          'is-compact-top': contextMenu.host === 'top'
        }"
        role="menu"
        :aria-label="contextMenu.mode === 'app' && contextMenuApp ? `${contextMenuApp.name} 操作菜单` : '灵动岛快捷菜单'"
        :style="{
          left: `${contextMenu.left}px`,
          top: `${contextMenu.top}px`,
          maxWidth: `${contextMenu.maxWidth}px`,
          maxHeight: `${contextMenu.maxHeight}px`
        }"
        @pointerdown.stop
        @contextmenu.prevent.stop
      >
        <template v-if="contextMenu.mode === 'app' && contextMenuApp">
          <div class="island-ctx-head" :title="contextMenuApp.name">{{ contextMenuApp.name }}</div>
          <div class="island-ctx-section-label">切换分类</div>
          <div class="island-ctx-cats scroll-y" role="group" aria-label="切换应用分类">
            <button
              v-for="cat in contextMenuCategories"
              :key="cat.id"
              type="button"
              role="menuitemradio"
              class="island-ctx-cat-btn"
              :class="{ 'is-current': normalizedAppCategoryId(contextMenuApp) === cat.id }"
              :aria-checked="normalizedAppCategoryId(contextMenuApp) === cat.id"
              @click="handleContextSetCategory(cat.id)"
            >
              <span class="island-ctx-cat-name">{{ cat.name }}</span>
              <Icon v-if="normalizedAppCategoryId(contextMenuApp) === cat.id" name="check" :size="12" />
            </button>
          </div>
          <div class="island-ctx-sep" aria-hidden="true" />
          <button type="button" role="menuitem" class="island-ctx-item" @click="handleContextHideApp">
            <Icon name="eye-off" :size="13" />
            <span>隐藏应用</span>
          </button>
          <button
            type="button"
            role="menuitemcheckbox"
            class="island-ctx-item"
            :class="{ 'is-active': keepCapsuleVisible }"
            :aria-checked="keepCapsuleVisible"
            :title="keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'"
            @click="handleContextToggleKeepCapsule"
          >
            <Icon :name="keepCapsuleVisible ? 'check' : 'eye'" :size="13" />
            <span>{{ keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊' }}</span>
          </button>
          <button type="button" role="menuitem" class="island-ctx-item" @click="handleContextRefresh">
            <Icon name="refresh" :size="13" />
            <span>刷新</span>
          </button>
        </template>
        <template v-else>
          <button
            type="button"
            role="menuitemcheckbox"
            class="island-ctx-item"
            :class="{ 'is-active': keepCapsuleVisible }"
            :aria-checked="keepCapsuleVisible"
            :title="keepCapsuleVisible ? '点击恢复闲置自动缩成细线' : '点击让收起胶囊常驻顶部'"
            @click="handleContextToggleKeepCapsule"
          >
            <Icon :name="keepCapsuleVisible ? 'check' : 'eye'" :size="13" />
            <span>{{ keepCapsuleVisible ? '恢复自动隐藏' : '常驻胶囊' }}</span>
          </button>
          <button type="button" role="menuitem" class="island-ctx-item" @click="handleContextRefresh">
            <Icon name="refresh" :size="13" />
            <span>刷新</span>
          </button>
        </template>
      </div>
    </div>
    <Teleport to="body">
      <div
        v-if="appNameTip && !showAppNames"
        class="app-name-tip"
        :style="{ left: `${appNameTip.x}px`, top: `${appNameTip.y}px` }"
        aria-hidden="true"
      >{{ appNameTip.text }}</div>
    </Teleport>
  </section>
  </div>
</template>

<!-- 灵动岛外置样式层（基础壳体 → 通用控件 → 主题覆写 → 特色主题末位收口，严格维持既有层叠顺序） -->
<style src="./styles/island-base.css"></style>
<style src="./styles/island-controls.css"></style>
<style src="./styles/island-variants.css"></style>
<style scoped src="./bold-variants.css"></style>
