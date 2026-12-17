<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import GlassLight from '@/components/GlassLight.vue'
import LiquidSkin, { type IslandVariant } from './motion/LiquidSkin.vue'
import CapsuleOrbitTrack from './motion/CapsuleOrbitTrack.vue'
import CapsuleEdgeProgress from './components/CapsuleEdgeProgress.vue'
import ApprovalPrompt from './ApprovalPrompt.vue'
import OrcaActivityCard from './OrcaActivityCard.vue'
import OcrResultPanel from '@/features/ocr/OcrResultPanel.vue'
import StickyNotesView from '@/features/sticky/StickyNotesView.vue'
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
import { resolveEffectiveExpanded } from './motionEnvelope'
import { shouldRevealCapsuleForPulse } from './notificationPulse'
import type { TelemetrySnapshot } from './telemetryReadout'
import ClipboardPopover from '@/features/clipboard/ClipboardPopover.vue'
import TranslationPanel from '@/features/translation/TranslationPanel.vue'
import FileShelf from '@/features/files/FileShelf.vue'
import QuickLookModal from '@/features/files/QuickLookModal.vue'
import { addBrowserLocalFiles } from '@/features/files/shelf'
import AudioMixer from '@/features/audio/AudioMixer.vue'
import PackConsole from '@/features/pack/PackConsole.vue'
import FlClashRoutingPanel from '@/features/routing/FlClashRoutingPanel.vue'
import { clock, useTaskRunner } from '@/features/pack/useTaskRunner'
import { useWindowDrag } from '@/lib/useWindowDrag'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { resolveMatchedCategoryId, searchAppsAcrossCategories } from './appSearch'
import { disposeAllGlass, setGlassPaused } from '@/lib/liquidGlass/lifecycle'
import {
  closeOcrPanel,
  isDarkTheme,
  openSettings,
  pushToast,
  selectIslandPage,
  setCategory,
  startScreenOcr,
  state,
  toggleTrayDrawer,
  trayDrawerOpening,
  visibleApps
} from '@/store'
import { useNotificationPulse } from './composables/useNotificationPulse'
import { useCapsuleTelemetry } from './composables/useCapsuleTelemetry'
import { useCapsuleEdgeProgress } from './composables/useCapsuleEdgeProgress'
import { useOrcaAccounts } from './composables/useOrcaAccounts'
import { CLEAR_RESTING_LAYER_PROPS, SPLIT_GAP, useIslandLayout } from './composables/useIslandLayout'
import { useCursorDodge } from './composables/useCursorDodge'
import { useIslandContextMenu } from './composables/useIslandContextMenu'
import { useAppDragReorder } from './composables/useAppDragReorder'
import { useIslandInteraction, type QuickImageOcrPayload } from './composables/useIslandInteraction'
import { clearRestingLayerProps, useIslandGeometry } from './composables/useIslandGeometry'
import { useIslandLivingMotion } from './composables/useIslandLivingMotion'
import { resolveLivingState, type ActiveSiteExitContext, type LivingReceipt } from './livingMotion'
import { createOwnedElementBinder } from './refOwnership'
import IslandCapsuleBar from './components/IslandCapsuleBar.vue'
import { systemBayWidthFor } from './systemBayMetrics'
import IslandDropZoneMorph from './components/IslandDropZoneMorph.vue'
import IslandPackStrip from './components/IslandPackStrip.vue'
import OrcaAccountCard from './components/OrcaAccountCard.vue'
import OrcaQuickCard from './components/OrcaQuickCard.vue'
import IslandToolbar, { type IslandSectionValue } from './components/IslandToolbar.vue'
import IslandNavRail from './components/IslandNavRail.vue'
import IslandAppLauncher from './components/IslandAppLauncher.vue'
import IslandContextMenu from './components/IslandContextMenu.vue'
import CrystalCausticBackdrop from '@/components/liquid/CrystalCausticBackdrop.vue'
import DecayNeuroBackdrop from '@/components/surface/DecayNeuroBackdrop.vue'
import LiquidGlassCard from '@/components/liquid/LiquidGlassCard.vue'
import IslandCrystalSplitStretch from '@/components/liquid/IslandCrystalSplitStretch.vue'
import IslandLiquidChargeFill, { type IslandChargeTone } from '@/components/liquid/IslandLiquidChargeFill.vue'
import { buildNotchPath, computeNotchEarMetrics } from './notchPath'
import { computeTopShellWidth, resolveCapsuleTucked } from './capsuleVisibility'
import { glassOptics } from '@/lib/liquidGlass/opticsConfig'
import { inkDecayState } from '@/lib/inkDecayConfig'
import {
  CRYSTAL_CAPTURE_MIN_HEIGHT_CSS,
  clampBackdropToneContentRect,
  clampBackdropToneSampleRect,
  desktopBackdropRevision,
  hasDesktopBackdropFrame,
  kickDesktopBackdropCapture,
  notifyDesktopBackdropToneChanged,
  pauseDesktopBackdropLoop,
  resolveBackdropToneWithHysteresis,
  stabilizeBackdropCaptureRect,
  sampleDesktopBackdropLuma,
  startDesktopBackdropLoop,
  stopDesktopBackdropLoop,
  type CrystalBackdropTone,
  type DesktopBackdropRect,
} from '@/lib/liquidGlass/desktopBackdrop'

export interface IslandPreviewCharge {
  progress: number
  label: string
  tone: IslandChargeTone
  complete?: boolean
}

const props = defineProps<{
  previewFeedback?: { kind: string; sequence: number }
  previewKeepOpen?: boolean
  previewCue?: IslandCue
  previewTelemetry?: TelemetrySnapshot | null
  previewMail?: MailNotice[]
  previewOrcaStatus?: import('@/lib/desktop/desktop').OrcaStatusSnapshot | null
  previewPeripherals?: import('@/lib/desktop/desktop').PeripheralBattery[] | null
  previewQuickOcr?: QuickImageOcrPayload | null
  previewOrcaActivities?: OrcaActivityRecord[] | null
  previewCharge?: IslandPreviewCharge | null
}>()

// 壳层与子组件透传 DOM 引用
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
const appSearchEl = ref<HTMLInputElement | null>(null)
const appLauncherRef = ref<InstanceType<typeof IslandAppLauncher> | null>(null)
const toolbarRef = ref<InstanceType<typeof IslandToolbar> | null>(null)
const content = ref<HTMLElement | null>(null)
const chrome = ref<HTMLElement | null>(null)
const modeNav = ref<HTMLElement | null>(null)
// 多宿主分支（top/body 工具栏、dock/dual/rail 导航）使用带源标识绑定器，防止旧分支晚卸载清零新元素。
const chromeRefBinder = createOwnedElementBinder(chrome)
const modeNavRefBinder = createOwnedElementBinder(modeNav)
const bindTopChromeEl = chromeRefBinder.bind('top-toolbar')
const bindBodyChromeEl = chromeRefBinder.bind('body-toolbar')
const bindTopModeNavEl = (el: HTMLElement | null, slot: 'dock' | 'dual' | 'segment' = 'dock') => {
  modeNavRefBinder.set(`top-${slot}`, el)
}
const bindRailModeNavEl = modeNavRefBinder.bind('nav-rail')
const noopBindModeNavEl = () => {}
const ordinaryPaneEl = ref<HTMLElement | null>(null)
const dismissHandle = ref<HTMLButtonElement | null>(null)

const windowDragging = ref(false)
const windowDrag = useWindowDrag(viewport, {
  native: () => isDesktop,
  topMargin: () => (isDockedTop.value ? 0 : 8),
  onPress: () => {
    ctx.closeContextMenu()
    windowDragging.value = true
    pressed.value = true
    interaction.cancelHover()
    interaction.clearLeaveTimer()
    interaction.cancelHoverClose()
  },
  onEnd: () => {
    windowDragging.value = false
    pressed.value = false
    if (!hovering.value && interaction.leftAfterExpand) interaction.leave()
  },
  onError: error => pushToast(`无法拖动窗口：${String(error)}`, 'error')
})

const VARIANT_MAP: Record<string, IslandVariant> = {
  midnight: 'telemetry', mecha: 'mecha', pixel: 'pixel', blueprint: 'blueprint', neon: 'neon'
}
const GLASS_PALETTE_MAP: Record<IslandVariant, 'cool' | 'amber' | 'lime' | 'chalk' | 'neon'> = {
  standard: 'cool', telemetry: 'cool', mecha: 'amber', pixel: 'lime', blueprint: 'chalk', neon: 'neon'
}
const resolveVariant = (mode = state.settings.theme): IslandVariant => VARIANT_MAP[mode] ?? 'standard'

const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const dark = ref(isDarkTheme())
const variant = ref<IslandVariant>(resolveVariant())
const telemetry = computed(() => variant.value === 'telemetry')
const isCrystal = computed(() => state.settings.theme === 'crystal')
const isInk = computed(() => state.settings.theme === 'ink')
const mainInkBackdropRef = ref<{ burst: (strength?: number) => void } | null>(null)
const splitTopInkBackdropRef = ref<{ burst: (strength?: number) => void } | null>(null)
const splitCardInkBackdropRef = ref<{ burst: (strength?: number) => void } | null>(null)
/** 墨融「底纹+过渡联动」瞬态壳层滤镜（仅爆发/快速划过瞬态非 none，静止 100% none 零糊字）。 */
const inkShellFilter = ref('none')
/** 流晶灵动岛玻璃背景三模式（纯净丝纸 / 彩光折射 / 桌面折射），严格限定仅 crystal 主题消费。 */
const crystalBackdropMode = computed(() => glassOptics.glassBackdropMode)
const isCrystalCaustic = computed(() => isCrystal.value && crystalBackdropMode.value === 'caustic')
const isCrystalAurora = computed(() => isCrystal.value && crystalBackdropMode.value === 'aurora')
const isCrystalAcrylic = computed(() => isCrystal.value && crystalBackdropMode.value === 'acrylic')
/** 桌面折射自适应背景明暗极性（冷启动无抓帧缓存时若系统为暗色则默认以 dark 起步，杜绝首帧闪白）。 */
const initialCrystalTone: CrystalBackdropTone = isDesktop && systemDark.matches ? 'dark' : 'light'
const crystalTopBackdropTone = ref<CrystalBackdropTone>(initialCrystalTone)
const crystalCardBackdropTone = ref<CrystalBackdropTone>(initialCrystalTone)
const glassPalette = computed(() => GLASS_PALETTE_MAP[variant.value])

// 邮件、快捷动作、应用筛选与待答队列状态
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
const showAppNames = computed(() => state.ui.islandAppearance.showAppNames !== false)
const appSearchQuery = computed(() => appSearch.value.trim())
const appSearchMatches = computed(() => {
  const query = appSearchQuery.value
  if (!query) return []
  return searchAppsAcrossCategories(state.apps, query, state.ui.activeCategoryId)
})
const filteredApps = computed(() => {
  if (!appSearchQuery.value) return visibleApps.value
  return appSearchMatches.value.map(hit => hit.app)
})
const matchedCategoryId = computed<string | null>(() => {
  return resolveMatchedCategoryId(appSearchQuery.value, appSearchMatches.value, state.categories)
})
/** 进入搜索前所在的分类 ID，用于清空搜索时恢复原分类（手动点击分类后清除记忆）。 */
const preSearchCategoryId = ref<string | null>(null)
/** 搜索期间用户是否手动切换过分类芯片；为 true 时保留用户手动选择且不再自动改切分类。 */
const manualCategoryDuringSearch = ref(false)

watch(
  [() => Boolean(appSearchQuery.value), matchedCategoryId],
  ([active, nextMatchedCategoryId], [wasActive]) => {
    if (active && !wasActive) {
      // 仅在从空搜索进入搜索态时记录一次原分类，并重置本次搜索的手动锁
      preSearchCategoryId.value = state.ui.activeCategoryId
      manualCategoryDuringSearch.value = false
    }
    if (active) {
      if (!manualCategoryDuringSearch.value && nextMatchedCategoryId && nextMatchedCategoryId !== state.ui.activeCategoryId) {
        setCategory(nextMatchedCategoryId)
      }
      return
    }
    const hadManualOverride = manualCategoryDuringSearch.value
    manualCategoryDuringSearch.value = false
    if (!hadManualOverride && wasActive && preSearchCategoryId.value) {
      const restoreId = preSearchCategoryId.value
      preSearchCategoryId.value = null
      const restoreExists =
        restoreId === 'all' || state.categories.some(cat => cat.id === restoreId)
      if (restoreExists && restoreId !== state.ui.activeCategoryId) {
        setCategory(restoreId)
      }
    } else {
      preSearchCategoryId.value = null
    }
  }
)

function handleSelectCategory(categoryId: string): void {
  // 用户手动点击分类芯片时清除搜索前分类记忆；若仍在搜索态则锁定以保留手动选择
  preSearchCategoryId.value = null
  if (appSearchQuery.value) {
    manualCategoryDuringSearch.value = true
  }
  setCategory(categoryId)
}
const mailSummary = computed(() => {
  const [first] = newMail.value
  if (!first) return ''
  return newMail.value.length > 1 ? `${newMail.value.length} 封新邮件` : `${providerName[first.provider]} · ${first.code ? '验证码' : '新邮件'}`
})

const { items: approvalItems, busy: answering, answer: answerApproval } = useApprovals(message => pushToast(message, 'error'))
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
const { task: runTask, log: runLog, elapsedMs: runElapsed } = useTaskRunner(message => pushToast(message, 'error'), { withLog: true })

// 展开态、可见性与材质基础信号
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
const urgentFeedback = ref(false)
const orcaAccountCardOpen = ref(false)
// 四维日常生命感单一响应式源：提前于 useCapsuleTelemetry / useIslandLayout 声明，彻底杜绝闭包初始化竞态漏依赖
const orcaQuickCardOpen = ref(false)
const livingReceipt = ref<LivingReceipt | null>(null)
const audioPlaying = ref(false)
const activeSiteExit = ref<ActiveSiteExitContext | null>(null)
const previewDownloadBps = ref(0)
const pulse = useNotificationPulse({
  isDesktop, expanded, isTucked: () => tucked.value, hovering, blockingApproval,
  mailNotices, newMail, viewingMail, mailSelected, seenMail, mailSummary,
  approvalItems, answerApproval, orcaActivities, selectedOrcaActivityId, isDisposed: () => disposed
})

// 避让只决定收起形态；细线也能悬停展开，拖拽靠近张口、紧急提醒、6.18s 黄金通知脉冲或待回答轻提示期间临时浮出胶囊。
const dropZoneProximityActive = ref(false)
const dropZoneOleActive = ref(false)
const dropZoneMorphActive = computed(() =>
  !expanded.value &&
  !blockingApproval.value &&
  (dropZoneProximityActive.value || dropZoneOleActive.value || (!isDesktop && receivingFiles.value))
)
const rawTucked = computed(() =>
  resolveCapsuleTucked({
    fullscreenSuppressed: suppressed.value,
    keepCapsuleVisible: keepCapsuleVisible.value,
    expanded: expanded.value,
    urgentFeedback: urgentFeedback.value,
    pulseRevealing: shouldRevealCapsuleForPulse(pulse.notificationPulse.value),
    promptRevealing: !!questionCapsulePrompt.value
  })
)
const tucked = computed(() => rawTucked.value && !dropZoneMorphActive.value)

/** 方案 A 一体式系统舱仅在收起态（非展开、非细线态）接出；全主题 v6 统一把时钟放回胶囊左侧，系统舱仅留中/英与铃铛。 */
const systemBayActive = computed(() => state.ui.showSystemBay !== false && !expanded.value && !tucked.value)
const isWorkbenchTheme = true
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

let geometryApi: ReturnType<typeof useIslandGeometry> | undefined
let interactionApi: ReturnType<typeof useIslandInteraction> | undefined

const capsule = useCapsuleTelemetry({
  isDesktop, expanded, urgentFeedback, isTucked: () => tucked.value, blockingApproval, questionCapsulePrompt, pendingPromptCount,
  activePulseBanner: pulse.activePulseBanner, silentPulseBadge: pulse.silentPulseBadge,
  isOrcaAccountCardOpen: () => orcaAccountCardOpen.value,
  quickOcrClip, quickMailCode, newMail, mailSummary, receivingFiles, runTask, runLog, runElapsed,
  motionReduced, geometryMoving, previewFeedback: () => props.previewFeedback, previewTelemetry: () => props.previewTelemetry,
  previewOrcaStatus: () => props.previewOrcaStatus,
  previewPeripherals: () => props.previewPeripherals,
  isOrcaSatelliteActive: () => state.ui.islandAppearance.livingMotion !== false,
  hasLivingReceipt: () => Boolean(livingReceipt.value),
  isDisposed: () => disposed
})

if (!isDesktop) {
  watch(() => props.previewQuickOcr, val => {
    quickOcrClip.value = val ? { ...val } : null
  }, { immediate: true })
  watch(() => props.previewOrcaActivities, val => {
    if (Array.isArray(val)) {
      orcaActivities.value = val.map(item => ({ ...item }))
      selectedOrcaActivityId.value = val[0]?.id ?? null
    }
  }, { immediate: true })
}

const orca = useOrcaAccounts({
  isDesktop, expanded, orcaAccountCardOpen,
  isOrcaQuickCardOpen: () => orcaQuickCardOpen.value,
  isTucked: () => tucked.value, blockingApproval,
  isShowQuickOcr: () => capsule.showQuickOcr.value,
  isActivePulseBanner: () => !!pulse.activePulseBanner.value,
  hoveringQuickAction, barWindowVisible,
  getTelemetryPrefs: () => capsule.telemetryPrefs.value,
  isShowPeripherals: () => capsule.showPeripherals.value,
  cancelHover: () => interaction.cancelHover(),
  showFeedback: (...args) => capsule.showFeedback(...args),
  isDisposed: () => disposed
})

/** 胶囊瞬态回执同步：收起态驱动胶囊平滑形变与 HRGN 扩展，展开态直接在顶壳呈现药丸回执。 */
const activeReceipt = computed(() => state.capsuleReceipt)
const hasExpandedReceipt = computed(() => expanded.value && Boolean(activeReceipt.value))
let receiptFeedbackOwned = false

watch(
  activeReceipt,
  (receipt) => {
    if (!receipt) {
      if (receiptFeedbackOwned && !expanded.value) {
        receiptFeedbackOwned = false
        capsule.clearFeedback()
        capsule.urgentFeedback.value = false
      } else {
        receiptFeedbackOwned = false
      }
      return
    }
    if (!expanded.value) {
      if (tucked.value && receipt.kind !== 'error') return
      receiptFeedbackOwned = true
      const feedbackKind =
        receipt.kind === 'error'
          ? 'app-error'
          : receipt.kind === 'success'
            ? 'copied'
            : 'app-launched'
      capsule.showFeedback(feedbackKind, receipt.text, receipt.text, receipt.kind === 'error')
    }
  },
  { flush: 'sync' }
)

/* ==================== 2. 布局、预算与方案 A 光标避让 Composables ==================== */
/** 打包/联调任务刚完成时短暂保持 100% 满格翡翠绿柔光展示窗（2.8s 后自动退场停帧，零功耗）。 */
const chargeDoneHold = ref(false)
let chargeDoneTimer: ReturnType<typeof setTimeout> | undefined

watch(() => runTask.value.stage, (stage, prev) => {
  clearTimeout(chargeDoneTimer)
  if (stage === 'done' && prev === 'running') {
    chargeDoneHold.value = true
    chargeDoneTimer = setTimeout(() => {
      chargeDoneHold.value = false
    }, 2800)
  } else {
    chargeDoneHold.value = false
  }
})

/** 归一化液态充能水波进度数据源：优先网页预览模拟，其次真实打包/命令任务运行与完成展示窗。 */
const activeChargeProgress = computed<IslandPreviewCharge | null>(() => {
  if (props.previewCharge) return props.previewCharge
  if (runTask.value.stage === 'running') {
    const raw = capsule.runProgress.value
    const pct = raw !== null ? Math.min(99, Math.max(2, Math.round(raw * 100))) : 52
    const phaseText = capsule.packPhase.value.label || (runTask.value.kind === 'pack' ? '打包构建中' : '执行中')
    return {
      progress: pct,
      label: raw !== null ? `${phaseText} · ${pct}%` : `${phaseText}…`,
      tone: runTask.value.kind === 'pack' ? 'amber' : 'ice',
      complete: false,
    }
  }
  if (chargeDoneHold.value && runTask.value.stage === 'done') {
    const verb = runTask.value.kind === 'pack' ? '打包完成' : '执行完成'
    return {
      progress: 100,
      label: `${verb} · 100%`,
      tone: 'charge',
      complete: true,
    }
  }
  return null
})

/** 仅在收起态且存在真实/模拟进度任务时激活液态充能层，无进度时彻底卸载 0% 功耗。 */
const liquidChargeActive = computed(() =>
  !expanded.value &&
  !tucked.value &&
  !dropZoneMorphActive.value &&
  !blockingApproval.value &&
  !orca.orcaAccountCardOpen.value &&
  activeChargeProgress.value !== null
)

/** 提前声明右键菜单展开标记，消除 useIslandLayout 与 useIslandContextMenu 间的初始化先后顺序依赖。 */
const contextMenuOpen = ref(false)
const appContextMenuOpen = ref(false)

/** 四维日常生命感归并态（提前于 useIslandLayout 声明，确保 layout.visibleWidth/visibleHeight/bounds 100% 响应式追踪）。 */
const livingState = computed(() =>
  resolveLivingState({
    enabled: state.ui.islandAppearance.livingMotion !== false,
    expanded: expanded.value,
    tucked: tucked.value,
    blockingApproval: Boolean(blockingApproval.value),
    hasQuestionPrompt: Boolean(questionCapsulePrompt.value),
    dropZoneMorphActive: dropZoneMorphActive.value,
    liquidChargeActive: liquidChargeActive.value,
    showQuickOcr: capsule.showQuickOcr.value,
    showQuickCode: capsule.showQuickCode.value,
    orcaAccountCardOpen: orcaAccountCardOpen.value,
    orcaQuickCardOpen: orcaQuickCardOpen.value,
    hasActivePulseBanner: Boolean(pulse.activePulseBanner.value),
    hasLegacyFeedback: Boolean(capsule.feedbackText.value),
    hasWorkingTask: capsule.hasWorkingTask.value,
    livingReceipt: livingReceipt.value,
    audioPlaying: audioPlaying.value,
    orcaStatus: capsule.orcaStatus.value,
    pendingPromptCount: pendingPromptCount.value,
    downBps: Math.max(capsule.telemetrySample.value?.downBps ?? 0, previewDownloadBps.value),
    activeSiteExit: activeSiteExit.value
  })
)

const layout = useIslandLayout({
  isDesktop, variant, telemetry, appearance: capsule.appearance,
  expanded, tucked, motionReduced, geometryMoving, closingFromExpanded, availableWidth, page, paneDir,
  contentHeight, chromeHeight, attentionHeight, modeNav,
  blockingApproval, pendingPromptCount, questionCapsulePrompt,
  viewingMail, viewingOrcaActivity, ocrPanelOpen, mailNotices, orcaActivities, runTask,
  packHighlightTone: capsule.packHighlightTone, showPackStrip: capsule.showPackStrip,
  chargeActive: liquidChargeActive,
  showOrcaAccountRing: orca.showOrcaAccountRing, orcaAccountCardOpen: orca.orcaAccountCardOpen,
  orcaQuickCardOpen,
  livingReceipt,
  livingState,
  showQuickOcr: capsule.showQuickOcr, showQuickCode: capsule.showQuickCode,
  activePulseBanner: pulse.activePulseBanner, capsuleStatus: capsule.capsuleStatus,
  capsuleBadges: capsule.capsuleBadges, feedbackText: capsule.feedbackText,
  telemetryPrefs: capsule.telemetryPrefs, telemetryReadout: capsule.telemetryReadout,
  telemetryStyle: capsule.telemetryStyle, orbitActive: capsule.orbitActive,
  isContextMenuOpen: () => contextMenuOpen.value,
  isAppContextMenuOpen: () => appContextMenuOpen.value,
  getDodgeStageMinWidth: () => dodgeStageMinWidth.value,
  getEffectiveDodgeOffsetPx: () => dodge.effectiveDodgeOffsetPx.value,
  isDodgeVisualActive: () => dodge.dodgeVisualActive.value
})
const {
  islandShape, islandNavLayout, isNotch, isSplit, isDockedTop, notchAnchor, pageSwitching, motionMode,
  cornerRadius: baseCornerRadius, topEarMetrics: baseTopEarMetrics, topShellWidth: baseTopShellWidth, floatingShellRadius
} = layout
const isRailLayout = computed(() => islandNavLayout.value === 'rail')

/** 收起常态下岛内紧凑微信翠绿 wx 微图标显隐（严格服从单主角互斥，彻底取代旧版绝对定位裸绿点）。 */
const showInlineWechatAttention = computed(() =>
  !expanded.value &&
  !tucked.value &&
  state.ui.wechatEnabled &&
  state.ui.wechatAttention &&
  !dropZoneMorphActive.value &&
  !liquidChargeActive.value &&
  !orcaAccountCardOpen.value &&
  !capsule.hasWorkingTask.value &&
  !blockingApproval.value &&
  !questionCapsulePrompt.value &&
  !pulse.activePulseBanner.value &&
  !capsule.feedbackText.value &&
  !capsule.showQuickOcr.value &&
  !capsule.showQuickCode.value
)

/** 整岛外轮廓沿边倒计时进度环状态与倒计时循环（挂载于 .island / .island-top-shell 同级，贴合整岛外轮廓）。 */
const edgeProgress = useCapsuleEdgeProgress({
  expanded,
  revealed,
  variant,
  motionReduced,
  liquidChargeActive,
  capsuleReceipt: activeReceipt,
  capsuleStatus: capsule.capsuleStatus,
  activePulseBanner: pulse.activePulseBanner
})

const livingMotion = useIslandLivingMotion({
  isDesktop,
  panelEl: panel,
  expanded,
  tucked,
  barWindowVisible,
  motionReduced,
  showQuickOcr: capsule.showQuickOcr,
  quickOcrClip,
  orcaAccountCardOpen: orca.orcaAccountCardOpen,
  orcaQuickCardOpen,
  livingReceipt,
  audioPlaying,
  activeSiteExit,
  previewDownloadBps,
  livingState,
  orcaStatus: capsule.orcaStatus,
  getCurrentCapsuleWidth: () => layout.visibleWidth.value,
  onCancelOrcaRingHover: () => orca.cancelOrcaRingHover(),
  onRequestQueueGeometry: () => { geometryApi?.queueGeometry() },
  onOpenRoutingPanel: () => {
    void selectIslandPage('routing', false)
    interactionApi?.expand(true, true)
  },
  onFocusOrca: () => interactionApi?.focusOrcaFromBadge(),
  onOpenQuestionCard: () => interactionApi?.openQuestionCard(),
  onApplyPreviewTelemetry: sample => capsule.applyTelemetrySample(sample),
  onApplyPreviewPeripherals: devices => {
    capsule.peripheralDevices.value = devices ? [...devices] : []
  },
  isDisposed: () => disposed
})

// 拖拽靠近自动张口投放舱尺寸覆盖（约 300×76，保持双通道零裁切且适配全部形态与 DPI）
const dropZoneWidth = computed(() => {
  const base = Math.round(300 * layout.scale.value)
  return Math.min(availableWidth.value - 24, Math.max(248, Math.ceil(base / 2) * 2))
})
const dropZoneHeight = computed(() => Math.max(68, Math.round(76 * layout.scale.value)))
const dropZoneCornerRadius = computed(() => {
  if (variant.value === 'mecha' || variant.value === 'pixel') return 4
  if (variant.value === 'blueprint') return 2
  const base = telemetry.value ? 12 : variant.value === 'neon' ? 20 : 18
  return Math.min(base, dropZoneHeight.value / 2, dropZoneWidth.value / 2)
})
const effectiveVisibleWidth = computed(() => (dropZoneMorphActive.value ? dropZoneWidth.value : layout.visibleWidth.value))
const effectiveVisibleHeight = computed(() => (dropZoneMorphActive.value ? dropZoneHeight.value : layout.visibleHeight.value))
const effectiveTopShellHeight = computed(() =>
  isSplit.value ? (dropZoneMorphActive.value ? dropZoneHeight.value : layout.topShellHeight.value) : effectiveVisibleHeight.value
)
const cornerRadius = computed(() => (dropZoneMorphActive.value ? dropZoneCornerRadius.value : baseCornerRadius.value))
const topEarMetrics = computed(() => {
  if (!dropZoneMorphActive.value) return baseTopEarMetrics.value
  if (layout.isFloating.value) {
    return { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: cornerRadius.value }
  }
  const expandRatio = Math.max(0, Math.min(1, (effectiveTopShellHeight.value - 34) / 86))
  return computeNotchEarMetrics(effectiveTopShellHeight.value, variant.value, notchAnchor.value, expandRatio, false)
})
const topShellWidth = computed(() => {
  if (!dropZoneMorphActive.value) return baseTopShellWidth.value
  return computeTopShellWidth({
    shape: islandShape.value,
    anchor: notchAnchor.value,
    expanded: false,
    visibleWidth: effectiveVisibleWidth.value,
    earLeft: topEarMetrics.value.earLeft,
    earRight: topEarMetrics.value.earRight,
    availableWidth: availableWidth.value
  })
})
const effectiveTopOrbitPath = computed(() => (dropZoneMorphActive.value ? '' : layout.topOrbitPath.value))
const effectiveTopEdgeContourPath = computed(() => (dropZoneMorphActive.value ? '' : layout.topEdgeContourPath.value))
const effectiveBounds = computed(() => {
  if (!dropZoneMorphActive.value) return layout.bounds.value
  const outerW = layout.isFloating.value ? effectiveVisibleWidth.value : topShellWidth.value
  return {
    width: Math.max(140, Math.ceil((outerW + 4) / 2) * 2),
    height: Math.max(14, Math.ceil(effectiveVisibleHeight.value) + 4)
  }
})
const effectiveRootStyle = computed(() => {
  if (!dropZoneMorphActive.value) return layout.rootStyle.value
  return {
    ...layout.rootStyle.value,
    width: `${effectiveBounds.value.width}px`,
    height: `${effectiveBounds.value.height}px`,
    '--ear-left': `${topEarMetrics.value.earLeft}px`,
    '--ear-right': `${topEarMetrics.value.earRight}px`,
    '--capsule-height': `${effectiveVisibleHeight.value}px`,
    '--split-outer-width': `${topShellWidth.value}px`
  }
})

// 流晶专属派生信号统一置于 layout / expanded / tucked / motionReduced 之后声明，杜绝冷启动即处于 crystal 主题时触发 TDZ 引用崩溃。
/** 流晶 GlassCard 实时双态底透度（纯净丝纸 / 彩光折射 / 桌面折射三底板均实时联动光学预设与滑块）。 */
const crystalMainTint = computed(() => {
  if (isCrystalAcrylic.value) {
    const frostVeil = Math.min(0.74, Math.max(0.16, 0.18 + (glassOptics.acrylicTintAlpha / 210) * 0.5))
    return expanded.value ? Math.min(0.78, frostVeil + 0.04) : frostVeil
  }
  const baseAlpha = expanded.value ? glassOptics.expandedAlpha : glassOptics.collapsedAlpha
  if (isCrystalAurora.value) {
    const aurora = Math.min(1, Math.max(0, glassOptics.auroraIntensity))
    return Math.min(0.88, Math.max(0.08, 0.1 + (1 - aurora) * 0.62 + (baseAlpha - 0.72) * 0.42))
  }
  return expanded.value
    ? Math.min(0.99, Math.max(0.5, baseAlpha * 0.96))
    : Math.min(0.96, Math.max(0.14, baseAlpha * 0.88))
})
const crystalExpandedTint = computed(() => {
  if (isCrystalAcrylic.value) {
    return Math.min(0.78, Math.max(0.18, 0.22 + (glassOptics.acrylicTintAlpha / 210) * 0.5))
  }
  if (isCrystalAurora.value) {
    const aurora = Math.min(1, Math.max(0, glassOptics.auroraIntensity))
    return Math.min(0.9, Math.max(0.1, 0.12 + (1 - aurora) * 0.62 + (glassOptics.expandedAlpha - 0.78) * 0.4))
  }
  return Math.min(0.99, Math.max(0.5, glassOptics.expandedAlpha * 0.96))
})
/** 流晶 + split 贴顶分层形态启用官网 GlassSelect(stretch) 液态缩颈拉断展开物理（三底板均无缝支持）。 */
const crystalSplitStretchActive = computed(() =>
  isCrystal.value && isSplit.value && !tucked.value && !motionReduced.value && motionMode.value !== 'flicker'
)
/** 缩颈拉断物理进行中时挂起上下两块静态 GlassCard，交由单一 SDF 融汇画布零重影绘制。 */
const crystalSplitStretching = ref(false)
/** 缩颈拉断画布托底覆盖期（含物理运动期 + 结算交接淡出期），期间压制壳体 CSS 降级底色防闪白。 */
const crystalSplitCovering = ref(false)
/** 流晶一体壳层主 WebGL2 LiquidGlassCard 实例引用，供单弹簧倾泻生长逐帧零滞后同步。 */
const mainGlassCardRef = ref<{ repaint: (forceSnapshot?: boolean) => void; syncFrame: () => void } | null>(null)
watch(crystalSplitStretchActive, active => {
  if (!active) {
    crystalSplitStretching.value = false
    crystalSplitCovering.value = false
  }
})
/** 仅在流晶「纯净丝纸」模式展开且未收线时挂载丝纸焦散水光微层；收起态/细线态/其余模式彻底卸载，0% GPU 占用。 */
const showCrystalExpandedCaustic = computed(() => isCrystalCaustic.value && expanded.value && !tucked.value)
const crystalNotchClipPath = computed(() => {
  if (!isNotch.value || !showCrystalExpandedCaustic.value) return ''
  const w = Math.max(40, topShellWidth.value)
  const h = Math.max(24, layout.visibleHeight.value)
  const expandRatio = Math.max(0, Math.min(1, (h - 34) / 86))
  return buildNotchPath({
    width: w,
    height: h,
    variant: 'standard',
    anchor: notchAnchor.value,
    expandRatio,
    strokeInset: 0.5,
  }).fillPath
})
// 已按视觉规范彻底拔除未经要求的鼠标跟随径向发光光斑（crystal-pointer-sheen），保持面板纯净克制。
/** 当前指针悬停的主导航项，供 dock 旁侧文字槽与 rail 顶部标题位做无气泡原位轻预览。 */
const hoveredNavSection = ref<IslandSectionValue | null>(null)
watch([expanded, islandNavLayout], ([isOpen]) => {
  if (!isOpen || hoveredNavSection.value !== null) {
    hoveredNavSection.value = null
  }
})

const chargeLabelHeight = computed(() =>
  capsule.showPackStrip.value ? Math.round(34 * layout.scale.value) : undefined
)

const dodge = useCursorDodge({
  isDesktop, element, expanded, hostExpanded, tucked, suppressed, isDockedTop, isSplit, notchAnchor,
  availableWidth, topShellWidth: baseTopShellWidth, splitTopHeight: layout.splitTopHeight, visibleHeight: layout.visibleHeight,
  getViewportSize: () => layout.viewportSize.value,
  motionReduced, hovering, hoveringQuickAction, windowDragging, receivingFiles, barWindowVisible,
  isAppDragging: () => drag.appDrag.value.active,
  isContextMenuOpen: () => ctx.contextMenu.value.open,
  isTrayDrawerOpen: () => state.ui.panel === 'tray' || trayDrawerOpening.value,
  orcaAccountCardOpen: orca.orcaAccountCardOpen,
  blockingApproval, viewingOrcaActivity, activePulseBanner: pulse.activePulseBanner, questionCapsulePrompt,
  showQuickOcr: capsule.showQuickOcr, showQuickCode: capsule.showQuickCode, showPackStrip: capsule.showPackStrip,
  chargeActive: liquidChargeActive,
  hasHoverTimer: () => interaction.hasHoverTimer(),
  cancelHover: () => interaction.cancelHover(),
  scheduleHoverOpen: () => interaction.scheduleHoverOpen(),
  clearRestingLayerProps,
  queueGeometry: () => geometry.queueGeometry(),
  isDisposed: () => disposed
})
const { dodgeStageMinWidth, onDodgeTransitionEnd } = dodge

layout.initViewportSize()

/* ==================== 3. 右键菜单、应用拖拽、交互手势与 HRGN 几何 Composables ==================== */
const ctx = useIslandContextMenu({
  isDesktop, element, panel, topShellEl, cardShellEl, expanded, tucked, hovering, keepCapsuleVisible,
  isNotch, isSplit, islandShape, topEarMetrics,
  visibleHeight: effectiveVisibleHeight, topShellHeight: effectiveTopShellHeight, splitCardHeight: layout.splitCardHeight, topShellWidth,
  page, appSearch,
  blockingApproval, viewingMail, viewingOrcaActivity, ocrPanelOpen,
  peripheralDevices: capsule.peripheralDevices, orcaStatus: capsule.orcaStatus,
  isAppDragActive: () => drag.appDrag.value.active,
  isAppDragTracking: () => drag.appDrag.value.tracking,
  cancelAppDrag: clearLayers => drag.cancelAppDrag(clearLayers),
  isLeftAfterExpand: () => interaction.leftAfterExpand,
  cancelHover: () => interaction.cancelHover(),
  clearLeaveTimer: () => interaction.clearLeaveTimer(),
  editing: () => interaction.editing(),
  leave: () => interaction.leave(),
  showFeedback: (...args) => capsule.showFeedback(...args),
  isDisposed: () => disposed
})
watch(
  () => [ctx.contextMenu.value.open, ctx.contextMenu.value.mode] as const,
  ([open, mode]) => {
    contextMenuOpen.value = open
    appContextMenuOpen.value = open && mode === 'app'
  },
  { immediate: true, flush: 'sync' }
)

const drag = useAppDragReorder({
  appGridEl, cardShellEl, expanded, page, viewingMail, viewingOrcaActivity, ocrPanelOpen, blockingApproval,
  appSearch, filteredApps, isNotch, topEarMetrics, motionReduced,
  clearRestingLayerPropsSpec: CLEAR_RESTING_LAYER_PROPS,
  closeContextMenu: ctx.closeContextMenu,
  launch: id => interaction.launch(id),
  isDisposed: () => disposed
})

const interaction = useIslandInteraction({
  isDesktop, viewport, element, panel, cardShellEl, dismissHandle, contextMenuEl: ctx.contextMenuEl, appSearchEl,
  sections: layout.sections, windowDrag, windowDragging, availableWidth, expanded, hostExpanded, tucked, suppressed, isSplit,
  hoverClosing, directJumpHold, clearDirectJumpHold, armDirectJumpHold,
  pinned, hovering, hoveringQuickAction, composing, pressed,
  dropZoneProximityActive, dropZoneOleActive, dropZoneMorphActive, receivingFiles, geometryMoving, closingFromExpanded,
  pageSwitching, pageSwitchDuration: layout.pageSwitchDuration, paneDir, page,
  motionReduced, collapseMs: layout.collapseMs, motionPreset: layout.motionPreset,
  previewKeepOpen: () => props.previewKeepOpen, keepTaskOpen,
  blockingApproval, pendingPrompts, pendingPromptCount, questionCapsulePrompt, questionCardOpen, answerApproval,
  orcaActivities, selectedOrcaActivityId, orcaActivityOpen, viewingOrcaActivity,
  orcaAccountCardOpen: orca.orcaAccountCardOpen, switchingOrcaAccountId: orca.switchingOrcaAccountId,
  isOrcaQuickCardOpen: () => livingMotion.orcaQuickCardOpen.value,
  closeOrcaQuickCard: () => livingMotion.closeOrcaQuickCard(),
  hasLivingReceipt: () => Boolean(livingMotion.livingReceipt.value),
  onLivingWheelVolume: deltaY => livingMotion.adjustMasterVolumeByStep(deltaY),
  cancelOrcaRingHover: orca.cancelOrcaRingHover,
  mailSelected, viewingMail, seenMail, newMail, quickMailCode, copyingQuickCode,
  quickOcrClip, showQuickOcr: capsule.showQuickOcr, ocrPanelOpen, hasOcrCache,
  notificationPulse: pulse.notificationPulse, activePulseBanner: pulse.activePulseBanner,
  pausePulseCountdown: pulse.pausePulseCountdown, clearPulse: pulse.clearPulse,
  urgentFeedback: capsule.urgentFeedback, showFeedback: capsule.showFeedback, clearFeedback: capsule.clearFeedback,
  appSearch, filteredApps,
  hideAppNameTip: () => appLauncherRef.value?.hideAppNameTip(),
  isContextMenuOpen: () => ctx.contextMenu.value.open,
  closeContextMenu: ctx.closeContextMenu,
  onWindowBlur: () => toolbarRef.value?.closeMoreMenu(false),
  isAppDragActive: () => drag.appDrag.value.active,
  cancelAppDrag: drag.cancelAppDrag,
  dodge, getGeometry: () => geometry, isDisposed: () => disposed
})
interactionApi = interaction

/** 指针从系统舱移回左侧主胶囊（仍停在命中区内且未展开）时，温和补排一次正常悬停展开。 */
function rescheduleHoverOnSystemBayLeave(): void {
  if (
    !disposed &&
    systemBayActive.value &&
    hovering.value &&
    !expanded.value &&
    !hostExpanded.value &&
    !interaction.hasHoverTimer()
  ) {
    interaction.scheduleHoverOpen()
  }
}

const geometry = useIslandGeometry({
  isDesktop, viewport, element, panel, topShellEl, cardShellEl, attentionEl,
  capsuleTextEl, capsuleStatusLabelEl, quickCodeTextEl, chrome, content, ordinaryPaneEl, modeNav, appGridEl,
  isCrystal, crystalSplitStretchActive,
  onCrystalGrowFrame: () => mainGlassCardRef.value?.syncFrame(),
  variant, islandShape, islandNavLayout, isFloating: layout.isFloating, isNotch, isSplit, isDockedTop, notchAnchor,
  expanded, tucked, dropZoneMorphActive, suppressed, motionReduced, reducedMotion,
  motionMode, motionPreset: layout.motionPreset, expandMs: layout.expandMs, collapseMs: layout.collapseMs,
  shellTransition: layout.shellTransition, pillTransition: layout.pillTransition,
  paneTransition: layout.paneTransition, contentRevealTransition: layout.contentRevealTransition,
  contentHiddenPose: layout.contentHiddenPose, paneInitial: layout.paneInitial,
  capsuleTextTransition: layout.capsuleTextTransition,
  geometryMoving, closingFromExpanded, pageSwitching, pageSwitchDuration: layout.pageSwitchDuration,
  topShellWidth, topShellHeight: effectiveTopShellHeight,
  splitCardWidth: layout.splitCardWidth, splitCardHeight: layout.splitCardHeight,
  visibleHeight: effectiveVisibleHeight, cornerRadius, topEarMetrics,
  expandedOuterWidth: layout.expandedOuterWidth, bounds: effectiveBounds,
  computeDesktopStageSize: layout.computeDesktopStageSize, viewportSize: layout.viewportSize,
  contentHeight, chromeHeight, attentionHeight, page,
  blockingApproval, viewingMail, mailSelected, viewingOrcaActivity, orcaActivityOpen, ocrPanelOpen,
  compactModeNavLabels: layout.compactModeNavLabels, isNoticeStatus: capsule.isNoticeStatus,
  activePulseBanner: pulse.activePulseBanner, showQuickCode: capsule.showQuickCode, quickMailCode,
  capsuleStatus: capsule.capsuleStatus, filteredApps, hovering,
  dodgeStageMinWidth, effectiveDodgeOffsetPx: dodge.effectiveDodgeOffsetPx,
  dodgeVisualActive: dodge.dodgeVisualActive, dodgeSlidingOut: dodge.dodgeSlidingOut,
  capsuleBaseRect: dodge.capsuleBaseRect, getLastDodgeOffsetPx: () => dodge.getLastDodgeOffsetPx(),
  resetWindowDrag: () => windowDrag.reset(),
  isHoverExpanding: () => interaction.hoverExpanding,
  setHoverExpanding: value => { interaction.hoverExpanding = value },
  isDirectJumpActive: () => interaction.directJumpActive,
  setDirectJumpActive: value => { interaction.directJumpActive = value },
  expand: interaction.expand,
  resetDismissStateAfterMotion: interaction.resetDismissStateAfterMotion,
  clearDismissVisual: interaction.clearDismissVisual,
  isContextMenuOpen: () => ctx.contextMenu.value.open
})
geometryApi = geometry
const { splitCardVisible } = geometry
dodge.startDodgeContextSync()

function onWebIslandDragOver(event: DragEvent): void {
  if (isDesktop) return
  if (!event.dataTransfer?.types?.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
  receivingFiles.value = true
  if (expanded.value && page.value !== 'files') {
    void selectIslandPage('files', false)
  }
}

function onWebIslandDragLeave(event: DragEvent): void {
  if (isDesktop) return
  const related = event.relatedTarget as Node | null
  if (related && element.value?.contains(related)) return
  receivingFiles.value = false
}

function onWebIslandDrop(event: DragEvent): void {
  if (isDesktop) return
  const files = event.dataTransfer?.files
  if (!files?.length) {
    receivingFiles.value = false
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const wasCollapsed = !expanded.value
  receivingFiles.value = false
  const added = addBrowserLocalFiles(files)
  if (wasCollapsed) {
    if (added > 0) pushToast(`已收入 ${added} 个文件`, 'success')
  } else {
    void selectIslandPage('files', false)
  }
}

function openTrayDrawerFromToolbar(): void {
  interactionApi?.cancelHover()
  if (!isDesktop) {
    state.ui.islandExpanded = false
  }
  void toggleTrayDrawer()
}

function updateTheme(): void {
  dark.value = isDarkTheme()
  variant.value = resolveVariant()
}
function updateMotion(): void {
  reducedMotion.value = systemMotion.matches
}
watch(
  [
    () => state.settings.theme,
    () => inkDecayState.activeTemplateId,
    () => inkDecayState.params.colorBack,
    () => inkDecayState.params.toneMode,
  ],
  updateTheme,
)

function triggerInkTransitionBurst(strength = 1.0): void {
  if (!isInk.value || tucked.value || motionReduced.value) return
  if (!isSplit.value) {
    mainInkBackdropRef.value?.burst(strength)
  } else {
    splitTopInkBackdropRef.value?.burst(strength * 0.92)
    void nextTick(() => {
      splitCardInkBackdropRef.value?.burst(strength * 1.05)
    })
  }
}

watch(expanded, () => {
  triggerInkTransitionBurst(1.0)
})

watch(page, (nextPage, prevPage) => {
  if (expanded.value && nextPage !== prevPage) {
    triggerInkTransitionBurst(0.82)
  }
})

watch(isInk, (active) => {
  if (!active) inkShellFilter.value = 'none'
})

// 统筹流晶主题的 WebGL2 休眠门控与退出清理：细线态、窗口隐藏或切离流晶主题时彻底停帧与回收显存
watch(
  [isCrystal, tucked, barWindowVisible],
  ([crystal, isTucked, winVisible]) => {
    if (!crystal) {
      setGlassPaused(true)
      disposeAllGlass()
      return
    }
    setGlassPaused(isTucked || !winVisible)
  },
  { immediate: true }
)

/** 计算当前灵动岛（含分体双岛）在 `bar` 客户端坐标系中的精确包络矩形，供路线 1B 抓帧对齐。 */
function resolveCrystalCaptureRegion(): DesktopBackdropRect | null {
  const nodes: HTMLElement[] = []
  if (isSplit.value) {
    if (topShellEl.value) nodes.push(topShellEl.value)
    if (splitCardVisible.value && cardShellEl.value && !cardShellEl.value.classList.contains('is-split-hidden')) {
      nodes.push(cardShellEl.value)
    }
  } else if (panel.value) {
    nodes.push(panel.value)
  }
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const el of nodes) {
    const r = el.getBoundingClientRect()
    if (r.width < 8 || r.height < 8) continue
    if (r.left < left) left = r.left
    if (r.top < top) top = r.top
    if (r.right > right) right = r.right
    if (r.bottom > bottom) bottom = r.bottom
  }
  if (!Number.isFinite(left) || right - left < 8 || bottom - top < 8) return null
  // 横向同时预包络展开态目标宽度（居中扩展），使从窄胶囊展开瞬间左右新扩区域的桌面像素与极性早已就绪
  const rawW = right - left
  const targetW = Math.max(rawW, layout.expandedOuterWidth.value)
  const centerX = (left + right) / 2
  const availW = window.innerWidth > 0 ? window.innerWidth : (window.screen?.availWidth ?? Number.POSITIVE_INFINITY)
  const paddedLeft = Math.max(0, Math.min(left, centerX - targetW / 2))
  const paddedRight = Math.min(availW, Math.max(right, centerX + targetW / 2))
  // 抓帧高度恒定覆盖展开态最大包络（不随矮页收缩），切高页或分体下拉时底部像素早已在帧内就绪
  return stabilizeBackdropCaptureRect(
    { left: paddedLeft, top, width: Math.max(8, paddedRight - paddedLeft), height: bottom - top },
    CRYSTAL_CAPTURE_MIN_HEIGHT_CSS,
    window.screen?.availHeight ?? Number.POSITIVE_INFINITY,
  )
}

// 仅在「流晶」主题且选择「桌面折射」模式、且灵动岛可见未收线时启动路线 1B Magnification API 穿透抓帧；
// 细线休眠仅暂停轮询保留最后一帧（杜绝唤醒展开首帧闪白），切离主题/模式或卸载时彻底清空并释放后台线程。
watch(
  [isCrystal, () => glassOptics.glassBackdropMode, tucked, barWindowVisible],
  ([crystal, mode, isTucked, winVisible]) => {
    if (!isDesktop) return
    const wantsAcrylic = crystal && mode === 'acrylic'
    if (!wantsAcrylic) {
      stopDesktopBackdropLoop()
      return
    }
    if (!isTucked && winVisible) {
      startDesktopBackdropLoop({
        getRegion: resolveCrystalCaptureRegion,
        isHighRate: () => expanded.value || geometryMoving.value || pageSwitching.value || crystalSplitStretching.value,
      })
    } else {
      pauseDesktopBackdropLoop()
    }
  },
  { immediate: true }
)

/**
 * 宿主矩形 → 极性亮度：优先采样「正文带」，宿主太矮（顶栏母舰）时退回「顶带」。
 *
 * 顶带只覆盖面板头部。真实桌面剪贴板出现过「顶部压在亮青壁纸上、正文区压在深色终端上」，
 * 只按顶带判定会得到 light 极性，深色正文压在深色玻璃上几乎不可读。两条带都锚定宿主顶部
 * 的固定区间（0~96 / 96~336），页面高度变化不会把新的明暗区域拉进采样，极性依旧稳定。
 */
function sampleToneLuma(rect: DesktopBackdropRect | DOMRect | null | undefined): number | null {
  if (!rect || rect.width < 8 || rect.height < 8) return null
  const contentLuma = sampleDesktopBackdropLuma(clampBackdropToneContentRect(rect))
  if (contentLuma !== null) return contentLuma
  return sampleDesktopBackdropLuma(clampBackdropToneSampleRect(rect))
}

/** 采样当前桌面折射帧背后区域亮度并按滞回阈值更新顶栏/下卡各自明暗极性（耗时 < 0.02ms）。 */
function syncCrystalBackdropTone(): void {
  if (!isCrystal.value) return
  const rootOverride = document.documentElement.dataset.crystalPreviewTone
  if (rootOverride === 'dark' || rootOverride === 'light') {
    if (rootOverride !== crystalTopBackdropTone.value || rootOverride !== crystalCardBackdropTone.value) {
      crystalTopBackdropTone.value = rootOverride
      crystalCardBackdropTone.value = rootOverride
      notifyDesktopBackdropToneChanged()
    }
    return
  }

  if (!isDesktop) {
    const previewDark = isCrystalAcrylic.value && Boolean(panel.value?.closest('.preview.dark'))
    const webTone: CrystalBackdropTone = previewDark ? 'dark' : 'light'
    if (webTone !== crystalTopBackdropTone.value || webTone !== crystalCardBackdropTone.value) {
      crystalTopBackdropTone.value = webTone
      crystalCardBackdropTone.value = webTone
      notifyDesktopBackdropToneChanged()
    }
    return
  }

  if (!isCrystalAcrylic.value) {
    if (crystalTopBackdropTone.value !== 'light' || crystalCardBackdropTone.value !== 'light') {
      crystalTopBackdropTone.value = 'light'
      crystalCardBackdropTone.value = 'light'
      notifyDesktopBackdropToneChanged()
    }
    return
  }

  // 细线休眠或尚未回传首帧期间保留上一已知明暗极性，严禁回退 light 造成唤醒展开首帧白闪
  if (tucked.value || !barWindowVisible.value || !hasDesktopBackdropFrame()) {
    return
  }

  let nextTop: CrystalBackdropTone = crystalTopBackdropTone.value
  let nextCard: CrystalBackdropTone = crystalCardBackdropTone.value

  if (isSplit.value) {
    const topRect = topShellEl.value?.getBoundingClientRect() ?? null
    const topLuma = sampleToneLuma(topRect)
    nextTop = resolveBackdropToneWithHysteresis(topLuma, crystalTopBackdropTone.value, true)

    const cardVisible = splitCardVisible.value && cardShellEl.value && !cardShellEl.value.classList.contains('is-split-hidden')
    const liveCardRect = cardVisible ? cardShellEl.value?.getBoundingClientRect() : null
    if (liveCardRect && liveCardRect.width >= 8 && liveCardRect.height >= 8) {
      const cardLuma = sampleToneLuma(liveCardRect)
      nextCard = resolveBackdropToneWithHysteresis(cardLuma, crystalCardBackdropTone.value, true)
    } else if (topRect && topRect.width >= 8) {
      // 收起态及展开第 0 帧即提前预采样下方悬浮卡落点区域亮度，保证 .is-split-card 挂载第 0 帧直出准确极性
      const cardW = Math.max(120, layout.splitCardWidth.value)
      const cardH = Math.max(120, layout.splitCardHeight.value)
      const centerX = topRect.left + topRect.width / 2
      const predictedRect: DesktopBackdropRect = {
        left: centerX - cardW / 2,
        top: topRect.bottom + SPLIT_GAP,
        width: cardW,
        height: cardH,
      }
      const predictedLuma = sampleToneLuma(predictedRect)
      nextCard = predictedLuma !== null
        ? resolveBackdropToneWithHysteresis(predictedLuma, crystalCardBackdropTone.value, true)
        : nextTop
    } else {
      nextCard = nextTop
    }
  } else {
    const mainLuma = sampleToneLuma(panel.value?.getBoundingClientRect())
    nextTop = resolveBackdropToneWithHysteresis(mainLuma, crystalTopBackdropTone.value, true)
    nextCard = nextTop
  }

  if (nextTop !== crystalTopBackdropTone.value || nextCard !== crystalCardBackdropTone.value) {
    crystalTopBackdropTone.value = nextTop
    crystalCardBackdropTone.value = nextCard
    notifyDesktopBackdropToneChanged()
  }
}

watch(
  [desktopBackdropRevision, isCrystal, isCrystalAcrylic, isSplit, expanded, splitCardVisible, tucked, barWindowVisible],
  () => {
    syncCrystalBackdropTone()
  },
  { flush: 'post', immediate: true }
)

watch([expanded, isSplit, splitCardVisible], () => {
  if (isDesktop && isCrystalAcrylic.value && !tucked.value && barWindowVisible.value) {
    kickDesktopBackdropCapture()
  }
})

let previewToneMo: MutationObserver | null = null

onMounted(() => {
  if (isDesktop) {
    void listenHost<boolean>('island-visibility', visible => {
      if (!disposed) barWindowVisible.value = visible !== false
    }).then(off => {
      if (disposed) off()
      else stopIslandVisibility = off
    }).catch(() => {})
  } else {
    previewToneMo = new MutationObserver(() => syncCrystalBackdropTone())
    previewToneMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-crystal-preview-tone', 'data-theme'],
    })
    const previewRoot = panel.value?.closest('.preview')
    if (previewRoot) {
      previewToneMo.observe(previewRoot, { attributes: true, attributeFilter: ['class'] })
    }
  }
  systemDark.addEventListener('change', updateTheme)
  systemMotion.addEventListener('change', updateMotion)
  updateTheme()
  syncCrystalBackdropTone()
})

onBeforeUnmount(() => {
  clearTimeout(chargeDoneTimer)
  clearDirectJumpHold()
  previewToneMo?.disconnect()
  previewToneMo = null
  stopDesktopBackdropLoop()
  disposeAllGlass()
  stopIslandVisibility?.()
  systemDark.removeEventListener('change', updateTheme)
  systemMotion.removeEventListener('change', updateMotion)
})
</script>

<template>
  <div ref="viewport" class="island-viewport" :class="[`anchor-${state.ui.islandAnchor}`, `shape-${islandShape}`, { 'desktop-shell': isDesktop }]" :style="layout.viewportStyle.value">
    <section
      ref="element"
      class="island-hit-area"
      :class="[{ expanded, 'page-switching': pageSwitching, moving: geometryMoving, 'pre-collapse': hoverClosing, 'drop-zone-morph-active': dropZoneMorphActive, desktop: isDesktop, dark, telemetry, compact: layout.expandedWidth.value < 620, narrow: layout.expandedWidth.value < 440, tucked: !revealed, reduced: state.ui.islandReducedMotion || reducedMotion, suppressed: tucked, avoiding: suppressed, 'dodge-sliding': dodge.dodgeVisualActive.value || dodge.effectiveDodgeOffsetPx.value !== 0, 'dodge-passthrough': dodge.dodgePassthrough.value }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`]"
      :style="effectiveRootStyle"
      aria-label="顶部灵动岛"
      @mouseenter="interaction.enter($event)"
      @mouseleave="interaction.onMouseLeave"
      @pointermove="interaction.trackPointerSpeed"
      @transitionend="onDodgeTransitionEnd"
      @focusout="interaction.focusout"
      @keydown="interaction.keydown"
      @wheel="interaction.scrollWheel"
      @contextmenu="ctx.onIslandContextMenu"
      @pointerdown="$event.button === 0 && (pressed = true)"
      @compositionstart="composing = true"
      @compositionend="composing = false"
      @dragover="onWebIslandDragOver"
      @dragleave="onWebIslandDragLeave"
      @drop="onWebIslandDrop"
    >
      <button v-if="!revealed" class="tuck-trigger" type="button" aria-label="展开灵动岛" @click="interaction.expand(true, true)">
        <span v-if="pulse.hasHairlinePulseDot.value" class="tuck-pulse-dot" :class="pulse.silentPulseBadge.value ? `tone-${pulse.silentPulseBadge.value.tone}` : 'tone-success'" aria-hidden="true" />
      </button>

      <div
        ref="panel"
        class="island solid-surface"
        :data-motion="motionMode"
        :data-shape="islandShape"
        :data-nav-layout="islandNavLayout"
        :data-crystal-backdrop="isCrystal ? crystalBackdropMode : undefined"
        :data-crystal-backdrop-tone="isCrystal ? crystalTopBackdropTone : undefined"
        :class="[{ expanded, 'page-switching': pageSwitching, tucked: !revealed, 'is-drop-zone-active': dropZoneMorphActive, 'has-orca-quick-card': !expanded && orcaQuickCardOpen, 'has-living-motion': livingMotion.hasMainMotion.value, telemetry, 'has-split-card': isSplit && splitCardVisible, 'has-ctx-menu': ctx.contextMenu.value.open, 'is-crystal-split-stretching': crystalSplitStretching, 'is-crystal-split-covering': crystalSplitCovering, 'no-physics': !(effectsActive && quality === 'full') && !motionReduced }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`, `nav-layout-${islandNavLayout}` ]"
      >
        <!-- 流晶（crystal）贴顶分层（split）官网 GlassSelect stretch 液态缩颈拉断物理层 -->
        <IslandCrystalSplitStretch
          v-if="crystalSplitStretchActive"
          :active="crystalSplitStretchActive"
          :expanded="expanded"
          :top-shell-el="topShellEl"
          :card-shell-el="cardShellEl"
          :card-radius="floatingShellRadius[variant]"
          :motion-mode="motionMode"
          :aurora-mode="isCrystalAurora"
          :aurora-intensity="glassOptics.auroraIntensity"
          :desktop-backdrop-mode="isCrystalAcrylic"
          :top-tone="crystalTopBackdropTone"
          :card-tone="crystalCardBackdropTone"
          :top-tint="crystalMainTint"
          :card-tint="crystalExpandedTint"
          @animating-change="crystalSplitStretching = $event"
          @covering-change="crystalSplitCovering = $event"
          @settled="geometry.onCrystalSplitStretchSettled($event)"
        />
        <!-- 流晶（crystal）一体壳层真 WebGL2 GlassCard（radial 边缘折射 + 32-tap 螺旋磨砂 + 1.5x 饱和度；三底板均由 WebGL2 承载） -->
        <LiquidGlassCard
          v-if="isCrystal && !isSplit && !tucked"
          ref="mainGlassCardRef"
          surface-only
          :tone="crystalTopBackdropTone"
          :tint="crystalMainTint"
          :aurora-mode="isCrystalAurora"
          :aurora-intensity="glassOptics.auroraIntensity"
          :desktop-backdrop-mode="isCrystalAcrylic"
          :live="isCrystalAurora && expanded && !motionReduced"
          :radius="isNotch ? topEarMetrics.bottomCorner : undefined"
          :notch-anchor="isNotch ? notchAnchor : null"
          :moving="geometryMoving || pageSwitching"
          :slack="64"
          except=".island-hit-area"
        />
        <!-- 墨融（ink）一体壳层 Paper Shaders Neuro Noise × Vue Bits DecayCard 双算法 WebGL2 画布 -->
        <DecayNeuroBackdrop
          v-if="!isSplit && isInk && !tucked"
          ref="mainInkBackdropRef"
          class="island-ink-backdrop"
          :contour-mode="isNotch ? 'notch' : 'floating'"
          :anchor="notchAnchor"
          :radius="isNotch ? topEarMetrics.bottomCorner : cornerRadius"
          :ear-width="isNotch ? Math.max(topEarMetrics.earLeft, topEarMetrics.earRight) : 0"
          :ear-height="isNotch ? topEarMetrics.earHeight : 0"
          :expanded="expanded"
          :moving="geometryMoving || pageSwitching"
          :reduced="motionReduced"
          :paused="tucked || !barWindowVisible"
          :emit-shell-filter="true"
          @shell-filter-change="inkShellFilter = $event"
        />
        <LiquidSkin
          v-if="!isSplit"
          :width="topShellWidth"
          :height="effectiveVisibleHeight"
          :shape="shape"
          :variant="variant"
          :contour-mode="isNotch ? 'notch' : 'floating'"
          :anchor="notchAnchor"
          :radius="isNotch ? topEarMetrics.bottomCorner : cornerRadius"
          :moving="geometryMoving || pageSwitching"
          :breath-state="capsule.skinBreathState.value"
          :reduced="motionReduced"
          :crystal="isCrystal"
        />
        <!-- 流晶展开态同源丝纸焦散水光微层（收起态/细线态彻底卸载 0% GPU；notch 态按 G1 耳翼严格裁切） -->
        <svg v-if="!isSplit && isNotch && showCrystalExpandedCaustic && crystalNotchClipPath" class="crystal-notch-clip-defs" width="0" height="0" aria-hidden="true">
          <defs>
            <clipPath id="island-crystal-notch-caustic-clip" clipPathUnits="userSpaceOnUse">
              <path :d="crystalNotchClipPath" />
            </clipPath>
          </defs>
        </svg>
        <div
          v-if="!isSplit && showCrystalExpandedCaustic"
          class="island-crystal-caustic"
          :style="isNotch && crystalNotchClipPath ? { clipPath: 'url(#island-crystal-notch-caustic-clip)' } : undefined"
          aria-hidden="true"
        >
          <CrystalCausticBackdrop
            :variant="crystalTopBackdropTone"
            :intensity="glassOptics.causticIntensity * 0.88"
            :speed="glassOptics.causticSpeed"
          />
        </div>
        <IslandLiquidChargeFill
          v-if="!isSplit && liquidChargeActive && activeChargeProgress"
          :progress="activeChargeProgress.progress"
          :label="activeChargeProgress.label"
          :tone="activeChargeProgress.tone"
          :complete="activeChargeProgress.complete"
          :contour-mode="isNotch ? 'notch' : 'floating'"
          :anchor="notchAnchor"
          :corner-radius="cornerRadius"
          :width="topShellWidth"
          :height="layout.visibleHeight.value"
          :label-height="chargeLabelHeight"
          :dark="dark"
          :reduced="motionReduced"
        />
        <GlassLight
          v-if="!isSplit && !isCrystal && !isInk && materialReady && glassAvailable"
          :style="layout.notchGlassStyle.value"
          :light-surface="!dark"
          :signal="capsule.taskSignal.value"
          :quality="quality"
          :active="effectsActive"
          :paused="pageSwitching"
          :corner-radius="isNotch ? topEarMetrics.bottomCorner : layout.glassLightRadius[variant]"
          :palette="glassPalette"
          @unavailable="glassAvailable = false"
        />
        <CapsuleOrbitTrack
          v-if="!isSplit"
          :width="topShellWidth"
          :height="effectiveVisibleHeight"
          :corner-radius="cornerRadius"
          :custom-path="isNotch ? effectiveTopOrbitPath : ''"
          :active="capsule.orbitActive.value && !dropZoneMorphActive && !isInk"
          :tone="capsule.orbitTone.value"
          :speed="capsule.orbitSpeed.value"
          :reduced="motionReduced"
        />
        <CapsuleEdgeProgress
          v-if="!isSplit && !isInk"
          :state="edgeProgress.edgeProgressState.value"
          :theme="edgeProgress.resolvedTheme.value"
          :reduced="motionReduced"
          :visible="!expanded && revealed && !dropZoneMorphActive && !isInk"
          :width="topShellWidth"
          :height="effectiveVisibleHeight"
          :corner-radius="cornerRadius"
          :custom-path="isNotch ? effectiveTopEdgeContourPath : ''"
        />

        <div
          ref="topShellEl"
          class="island-top-shell"
          :data-crystal-backdrop-tone="isCrystal && isSplit ? crystalTopBackdropTone : undefined"
          :class="{ 'is-mothership': isSplit, 'is-mothership-expanded': isSplit && expanded && !blockingApproval, 'is-drop-zone-active': dropZoneMorphActive }"
        >
          <!-- 流晶（crystal）贴顶分层母舰真 WebGL2 GlassCard（按实时 G1 耳翼精确裁切） -->
          <LiquidGlassCard
            v-if="isCrystal && isSplit && !tucked"
            surface-only
            :tone="crystalTopBackdropTone"
            :tint="crystalMainTint"
            :aurora-mode="isCrystalAurora"
            :aurora-intensity="glassOptics.auroraIntensity"
            :desktop-backdrop-mode="isCrystalAcrylic"
            :live="isCrystalAurora && expanded && !motionReduced"
            :radius="topEarMetrics.bottomCorner"
            :notch-anchor="notchAnchor"
            :moving="geometryMoving || pageSwitching"
            :suspended="crystalSplitStretching"
            :slack="48"
            except=".island-hit-area"
          />
          <!-- 墨融（ink）贴顶分层顶栏 WebGL2 Neuro × Decay 画布（顶边锁死 + G1 耳翼） -->
          <DecayNeuroBackdrop
            v-if="isSplit && isInk && !tucked"
            ref="splitTopInkBackdropRef"
            class="island-ink-backdrop is-split-top"
            contour-mode="notch"
            :anchor="notchAnchor"
            :radius="topEarMetrics.bottomCorner"
            :ear-width="Math.max(topEarMetrics.earLeft, topEarMetrics.earRight)"
            :ear-height="topEarMetrics.earHeight"
            :expanded="expanded"
            :moving="geometryMoving || pageSwitching"
            :reduced="motionReduced"
            :paused="tucked || !barWindowVisible"
          />
          <LiquidSkin
            v-if="isSplit"
            :width="topShellWidth"
            :height="effectiveTopShellHeight"
            :shape="shape"
            :variant="variant"
            contour-mode="notch"
            :anchor="notchAnchor"
            :moving="geometryMoving || pageSwitching"
            :breath-state="capsule.skinBreathState.value"
            :reduced="motionReduced"
            :crystal="isCrystal"
          />
          <IslandLiquidChargeFill
            v-if="isSplit && liquidChargeActive && activeChargeProgress"
            :progress="activeChargeProgress.progress"
            :label="activeChargeProgress.label"
            :tone="activeChargeProgress.tone"
            :complete="activeChargeProgress.complete"
            contour-mode="notch"
            :anchor="notchAnchor"
            :corner-radius="cornerRadius"
            :width="topShellWidth"
            :height="effectiveTopShellHeight"
            :label-height="chargeLabelHeight"
            :dark="dark"
            :reduced="motionReduced"
          />
          <CapsuleOrbitTrack
            v-if="isSplit"
            :width="topShellWidth"
            :height="effectiveTopShellHeight"
            :corner-radius="cornerRadius"
            :custom-path="effectiveTopOrbitPath"
            :active="capsule.orbitActive.value && !dropZoneMorphActive && !isInk"
            :tone="capsule.orbitTone.value"
            :speed="capsule.orbitSpeed.value"
            :reduced="motionReduced"
          />
          <CapsuleEdgeProgress
            v-if="isSplit && !isInk"
            :state="edgeProgress.edgeProgressState.value"
            :theme="edgeProgress.resolvedTheme.value"
            :reduced="motionReduced"
            :visible="!expanded && revealed && !dropZoneMorphActive && !isInk"
            :width="topShellWidth"
            :height="effectiveTopShellHeight"
            :corner-radius="cornerRadius"
            :custom-path="effectiveTopEdgeContourPath"
          />

          <IslandCapsuleBar
            :expanded="expanded" :revealed="revealed" :telemetry="telemetry" :variant="variant" :motion-reduced="motionReduced"
            :liquid-charge-active="liquidChargeActive"
            :capsule-receipt="activeReceipt" :has-expanded-receipt="hasExpandedReceipt"
            :is-notice-status="capsule.isNoticeStatus.value" :capsule-status="capsule.capsuleStatus.value"
            :blocking-approval-title="blockingApproval ? blockingApproval.title : null"
            :system-bay="systemBayActive" :clock-text="isWorkbenchTheme || !systemBayActive ? capsule.clockText.value : ''"
            :telemetry-readout="capsule.telemetryReadout.value" :telemetry-style="capsule.telemetryStyle.value"
            :question-prompt-count="questionCapsulePrompt?.count ?? pendingPromptCount"
            :active-pulse-banner="pulse.activePulseBanner.value" :silent-pulse-badge="pulse.silentPulseBadge.value"
            :run-task-stage="runTask.stage" :run-progress="capsule.runProgress.value" :run-percent-text="capsule.runPercentText.value"
            :neon-sign="capsule.neonSign.value" :capsule-badges="capsule.capsuleBadges.value"
            :show-orca-account-ring="orca.showOrcaAccountRing.value" :orca-account-card-open="orca.orcaAccountCardOpen.value"
            :active-orca-account="orca.activeOrcaAccount.value" :standby-orca-account="orca.standbyOrcaAccount.value"
            :switching-orca-account-id="orca.switchingOrcaAccountId.value"
            :show-quick-ocr="capsule.showQuickOcr.value" :quick-ocr-clip="quickOcrClip"
            :show-quick-code="capsule.showQuickCode.value" :quick-mail-code="quickMailCode" :copying-quick-code="copyingQuickCode"
            :living-receipt="livingMotion.livingReceipt.value"
            :capsule-width="layout.visibleWidth.value - (systemBayActive ? systemBayWidthFor(layout.scale.value, isWorkbenchTheme) : 0)"
            :volume-dragging="livingMotion.volumeDragging.value"
            :volume-fill-percent="livingMotion.volFill.value"
            :volume-percent-text="livingMotion.volumePercentText.value"
            :show-inline-orca-bot="livingMotion.living.value.showInlineOrcaBot"
            :orca-quick-card-open="orcaQuickCardOpen"
            :orca-waiting="livingMotion.living.value.orcaWaiting"
            :orca-count="livingMotion.living.value.orcaCount"
            :show-site-exit-chip="livingMotion.living.value.showSiteExitChip"
            :active-site-exit="livingMotion.activeSiteExit.value"
            :show-inline-audio-equalizer="livingMotion.living.value.showInlineAudioEqualizer"
            :audio-muted="livingMotion.audioMuted.value"
            :eq-scales="livingMotion.eqScales.value"
            :show-inline-wechat-attention="showInlineWechatAttention"
            :pill-transition="layout.pillTransition.value" :action-tap-pose="layout.actionTapPose.value"
            :bind-capsule-text-el="el => (capsuleTextEl = el)"
            :bind-capsule-status-label-el="el => (capsuleStatusLabelEl = el)"
            :bind-quick-code-text-el="el => (quickCodeTextEl = el)"
            @begin-window-drag="windowDrag.begin" @activate-capsule="interaction.activateCapsule"
            @orca-ring-hover-enter="orca.onOrcaRingHoverEnter" @orca-ring-hover-leave="orca.onOrcaRingHoverLeave"
            @toggle-orca-account-card="orca.toggleOrcaAccountCard" @focus-orca-from-badge="interaction.focusOrcaFromBadge"
            @pulse-badge-action="interaction.handlePulseAction(pulse.silentPulseBadge.value)"
            @quick-ocr-hover-enter="hoveringQuickAction = true; interaction.cancelHover(); interaction.scheduleQuickOcrExpire(15000)"
            @quick-ocr-hover-leave="hoveringQuickAction = false"
            @system-bay-hover-enter="hoveringQuickAction = true; interaction.cancelHover()"
            @system-bay-hover-leave="hoveringQuickAction = false; rescheduleHoverOnSystemBayLeave()"
            @trigger-quick-image-ocr="interaction.triggerQuickImageOcr"
            @trigger-quick-image-pin="interaction.triggerQuickImagePin"
            @clear-quick-ocr="interaction.clearQuickOcr"
            @copy-quick-mail-code="interaction.copyQuickMailCode"
            @volume-track-pointer-down="hoveringQuickAction = true; interaction.cancelHover(); livingMotion.onVolumeTrackPointerDown($event)"
            @volume-track-pointer-move="livingMotion.onVolumeTrackPointerMove($event)"
            @volume-track-pointer-up="hoveringQuickAction = false; livingMotion.onVolumeTrackPointerUp($event)"
            @toggle-audio-mute="livingMotion.handleToggleAudioMute"
            @cycle-site-exit="livingMotion.handleCycleSiteExit"
            @open-orca-quick-card="livingMotion.toggleOrcaQuickCard"
            @open-wechat="interaction.openWechat"
          />

          <IslandDropZoneMorph
            :active="dropZoneMorphActive"
            :receiving="receivingFiles || dropZoneOleActive"
            :variant="variant"
            :motion-reduced="motionReduced"
            :crystal-tone="isCrystalAcrylic ? crystalTopBackdropTone : 'light'"
          />

          <!-- 展开态顶部原生胶囊回执药丸（不置于底栏下方，1.6s/2.8s 后丝滑淡出） -->
          <GsapPresence
            :initial="motionReduced ? false : { opacity: 0, y: -4, scale: 0.92 }"
            :animate="{ opacity: 1, y: 0, scale: 1 }"
            :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -3, scale: 0.94 }"
            :transition="layout.pillTransition.value"
          >
            <div
              v-if="hasExpandedReceipt && activeReceipt"
              :key="activeReceipt.id"
              class="capsule-receipt-stage"
              :class="{
                'is-split-expanded': isSplit,
                'is-split-dual': isSplit && (islandNavLayout === 'dual' || islandNavLayout === 'segment')
              }"
              role="status"
              aria-live="polite"
            >
              <div class="capsule-receipt-pill" :class="`is-${activeReceipt.kind}`">
                <svg
                  class="capsule-receipt-svg"
                  :class="[`is-${activeReceipt.kind}`, { 'is-reduced': motionReduced }]"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2.2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  aria-hidden="true"
                >
                  <template v-if="activeReceipt.kind === 'success'">
                    <circle class="receipt-ring" cx="12" cy="12" r="9" />
                    <path class="receipt-mark" d="M8 12.4 L10.8 15.2 L16.4 9.2" />
                  </template>
                  <template v-else-if="activeReceipt.kind === 'error'">
                    <circle class="receipt-ring" cx="12" cy="12" r="9" />
                    <path class="receipt-mark" d="M12 8.2 V12.8" />
                    <circle cx="12" cy="16.2" r="0.9" fill="currentColor" stroke="none" />
                  </template>
                  <template v-else>
                    <circle class="receipt-ring" cx="12" cy="12" r="9" />
                    <path class="receipt-mark" d="M12 11.2 V16" />
                    <circle cx="12" cy="8" r="0.9" fill="currentColor" stroke="none" />
                  </template>
                </svg>
                <span class="capsule-receipt-text">{{ activeReceipt.text }}</span>
              </div>
            </div>
          </GsapPresence>

          <IslandPackStrip
            :show="capsule.showPackStrip.value" :motion-reduced="motionReduced" :pill-transition="layout.pillTransition.value"
            :pack-live-badge="capsule.packLiveBadge.value" :pack-live-summary="capsule.packLiveSummary.value"
            :run-task-stage="runTask.stage" :run-progress="capsule.runProgress.value"
            :bind-pack-info-text-el="el => (capsule.packInfoTextEl.value = el)"
            @open-pack-console="interaction.openPackConsoleFromCapsule"
            @dismiss="capsule.packStripDismissedKey.value = capsule.runKey.value; capsule.packHighlightTone.value = null"
          />

          <OrcaAccountCard
            :open="orca.orcaAccountCardOpen.value" :expanded="expanded" :tucked="tucked" :motion-reduced="motionReduced"
            :pill-transition="layout.pillTransition.value" :action-tap-pose="layout.actionTapPose.value"
            :accounts="orca.trackedOrcaAccounts.value" :refreshing="orca.refreshingOrcaAccounts.value"
            :switching-account-id="orca.switchingOrcaAccountId.value" :error="orca.orcaAccountsSnapshot.value.error ?? ''"
            :format-quota-line="orca.formatOrcaAccountQuotaLine"
            @hover-enter="hoveringQuickAction = true; interaction.cancelHover()" @hover-leave="hoveringQuickAction = false"
            @refresh="orca.handleRefreshOrcaAccounts" @close="orca.orcaAccountCardOpen.value = false"
            @switch-account="orca.handleSwitchOrcaAccount"
          />

          <OrcaQuickCard
            :open="livingMotion.orcaQuickCardOpen.value"
            :expanded="expanded"
            :tucked="tucked"
            :motion-reduced="motionReduced"
            :pill-transition="layout.pillTransition.value"
            :orca-status="capsule.orcaStatus.value"
            :orca-waiting="livingMotion.living.value.orcaWaiting"
            :orca-count="livingMotion.living.value.orcaCount"
            :stopwatch-text="livingMotion.orcaStopwatchText.value"
            :pending-prompts="pendingPrompts"
            :recent-activities="orcaActivities"
            :pull-y="livingMotion.quickCardPullY.value"
            @hover-enter="hoveringQuickAction = true; interaction.cancelHover(); livingMotion.onQuickCardHoverEnter()"
            @hover-leave="hoveringQuickAction = false; livingMotion.onQuickCardHoverLeave()"
            @close="livingMotion.closeOrcaQuickCard"
            @focus-orca="livingMotion.closeOrcaQuickCard(); interaction.focusOrcaFromBadge()"
            @open-question-card="livingMotion.closeOrcaQuickCard(); interaction.openQuestionCard()"
            @open-activity-card="livingMotion.closeOrcaQuickCard(); interaction.openOrcaActivityCard()"
            @drag-start="livingMotion.onQuickCardDragStart"
            @drag-move="livingMotion.onQuickCardDragMove"
            @drag-end="livingMotion.onQuickCardDragEnd"
          />

          <span class="capsule-announcement" role="status" aria-atomic="true">{{ !tucked && capsule.isNoticeStatus.value ? capsule.capsuleStatus.value.text : '' }}</span>

          <IslandToolbar
            v-if="!isRailLayout || isSplit"
            ref="toolbarRef"
            :blocking-approval="!!blockingApproval" :is-split="isSplit" :expanded="expanded"
            :nav-layout="islandNavLayout"
            :compact-toolbar-signals="layout.compactToolbarSignals.value" :compact-mode-nav-labels="layout.compactModeNavLabels.value"
            :is-tight-pack="layout.isTightPack.value" :sections="layout.sections" :page="page"
            :hovered-section="hoveredNavSection"
            :viewing-mail="viewingMail" :viewing-orca-activity="viewingOrcaActivity" :ocr-panel-open="ocrPanelOpen"
            :has-toolbar-signals="layout.hasToolbarSignals.value" :run-task-stage="runTask.stage" :run-task-name="runTask.name"
            :pack-highlight-tone="capsule.packHighlightTone.value" :pack-phase-label="capsule.packPhase.value.label"
            :pack-live-summary="capsule.packLiveSummary.value" :run-elapsed-text="clock(runElapsed)"
            :pending-prompt-count="pendingPromptCount" :orca-activity-count="orcaActivities.length"
            :unread-orca-activity-count="unreadOrcaActivityCount" :mail-notice-count="mailNotices.length" :mail-summary="mailSummary"
            :has-ocr-cache="hasOcrCache" :ocr-shortcut="state.shortcuts.ocr"
            :toggling-keep-capsule="ctx.togglingKeepCapsule.value" :keep-capsule-visible="keepCapsuleVisible" :pinned="pinned"
            :action-tap-pose="layout.actionTapPose.value"
            :bind-chrome-el="bindTopChromeEl" :bind-mode-nav-el="bindTopModeNavEl"
            @split-pointer-down="windowDrag.begin" @split-click="windowDrag.consumeClick"
            @tab-hover-enter="interaction.onTabHoverEnter" @tab-hover-cancel="interaction.cancelTabHover" @nav-hover-change="hoveredNavSection = $event" @tab-click="interaction.onTabClick($event)"
            @open-pack-console="interaction.openPackConsoleFromCapsule()" @open-question-card="interaction.openQuestionCard()"
            @toggle-orca-activity="viewingOrcaActivity ? (orcaActivityOpen = false) : interaction.openOrcaActivityCard()"
            @toggle-mail="orcaActivityOpen = false; closeOcrPanel(); mailSelected = !viewingMail"
            @ocr-click="interaction.handleOcrToolbarClick()" @ocr-context-menu="startScreenOcr()"
            @toggle-keep-capsule="ctx.toggleKeepCapsuleVisible" @toggle-pinned="pinned = !pinned"
            @open-tray-drawer="openTrayDrawerFromToolbar"
            @open-settings="openSettings()" @collapse="interaction.collapseNow(true)"
          />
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
          :data-crystal-backdrop-tone="isCrystal && isSplit ? crystalCardBackdropTone : undefined"
          :class="{ 'is-split-card': isSplit, 'is-split-hidden': isSplit && !splitCardVisible }"
        >
          <!-- 流晶（crystal）贴顶分层下方独立悬浮主卡真 WebGL2 GlassCard（常驻预热、收起态 suspended 零功耗休眠，杜绝展开/收起交接帧闪现 CSS 白底） -->
          <LiquidGlassCard
            v-if="isCrystal && isSplit && !tucked"
            surface-only
            :tone="crystalCardBackdropTone"
            :tint="crystalExpandedTint"
            :aurora-mode="isCrystalAurora"
            :aurora-intensity="glassOptics.auroraIntensity"
            :desktop-backdrop-mode="isCrystalAcrylic"
            :live="isCrystalAurora && expanded && !motionReduced"
            :radius="floatingShellRadius[variant]"
            :moving="geometryMoving || pageSwitching"
            :suspended="!splitCardVisible || crystalSplitStretching"
            :slack="64"
            except=".island-hit-area"
          />
          <!-- 墨融（ink）贴顶分层下方独立悬浮展开卡 WebGL2 Neuro × Decay 画布 -->
          <DecayNeuroBackdrop
            v-if="isSplit && isInk && !tucked && splitCardVisible"
            ref="splitCardInkBackdropRef"
            class="island-ink-backdrop is-split-card-bg"
            contour-mode="floating"
            :radius="floatingShellRadius[variant]"
            :expanded="true"
            :reduced="motionReduced"
            :paused="!splitCardVisible || tucked || !barWindowVisible"
            :emit-shell-filter="true"
            @shell-filter-change="inkShellFilter = $event"
          />
          <LiquidSkin
            v-if="isSplit"
            :width="layout.splitCardWidth.value"
            :height="layout.splitCardHeight.value"
            shape="expanded"
            :variant="variant"
            contour-mode="floating"
            :radius="floatingShellRadius[variant]"
            :split-card="true"
            :moving="geometryMoving || pageSwitching"
            :breath-state="capsule.skinBreathState.value"
            :reduced="motionReduced"
            :crystal="isCrystal"
          />
          <div
            v-if="isSplit && showCrystalExpandedCaustic && splitCardVisible"
            class="island-crystal-caustic is-split-caustic"
            aria-hidden="true"
          >
            <CrystalCausticBackdrop
              :variant="crystalCardBackdropTone"
              :intensity="glassOptics.causticIntensity * 0.88"
              :speed="glassOptics.causticSpeed"
            />
          </div>
          <GlassLight
            v-if="isSplit && !isCrystal && !isInk && expanded && materialReady && glassAvailable"
            :light-surface="!dark"
            :signal="capsule.taskSignal.value"
            :quality="quality"
            :active="effectsActive"
            :paused="pageSwitching"
            :corner-radius="floatingShellRadius[variant]"
            :palette="glassPalette"
            @unavailable="glassAvailable = false"
          />
          <div class="expanded-content choreo-tier-2" :style="isInk && inkShellFilter !== 'none' ? { filter: inkShellFilter } : undefined" :class="{ 'can-scroll': layout.needsOuterScroll.value, 'fixed-search': !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'clipboard' && !state.ui.detailId, 'has-audio-pane': !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'audio', 'has-routing-pane': !blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail && page === 'routing', 'has-left-rail': isRailLayout && !blockingApproval }" :inert="!expanded" @scroll.passive="ctx.closeContextMenu">
            <div class="island-body-frame" :class="{ 'is-rail-frame': isRailLayout && !blockingApproval }">
              <IslandNavRail
                v-if="isRailLayout && !blockingApproval"
                :sections="layout.sections"
                :page="page"
                :auxiliary-active="viewingMail || viewingOrcaActivity || ocrPanelOpen"
                :expanded="expanded"
                :action-tap-pose="layout.actionTapPose.value"
                :bind-mode-nav-el="bindRailModeNavEl"
                @tab-hover-enter="interaction.onTabHoverEnter"
                @tab-hover-cancel="interaction.cancelTabHover"
                @nav-hover-change="hoveredNavSection = $event"
                @tab-click="interaction.onTabClick($event)"
              />
              <div class="island-body-main" :class="{ 'is-rail-main': isRailLayout && !blockingApproval }">
                <IslandToolbar
                  v-if="isRailLayout && !isSplit"
                  :blocking-approval="!!blockingApproval" :is-split="false" :expanded="expanded"
                  nav-layout="rail"
                  :compact-toolbar-signals="layout.compactToolbarSignals.value" :compact-mode-nav-labels="layout.compactModeNavLabels.value"
                  :is-tight-pack="layout.isTightPack.value" :sections="layout.sections" :page="page"
                  :hovered-section="hoveredNavSection"
                  :viewing-mail="viewingMail" :viewing-orca-activity="viewingOrcaActivity" :ocr-panel-open="ocrPanelOpen"
                  :has-toolbar-signals="layout.hasToolbarSignals.value" :run-task-stage="runTask.stage" :run-task-name="runTask.name"
                  :pack-highlight-tone="capsule.packHighlightTone.value" :pack-phase-label="capsule.packPhase.value.label"
                  :pack-live-summary="capsule.packLiveSummary.value" :run-elapsed-text="clock(runElapsed)"
                  :pending-prompt-count="pendingPromptCount" :orca-activity-count="orcaActivities.length"
                  :unread-orca-activity-count="unreadOrcaActivityCount" :mail-notice-count="mailNotices.length" :mail-summary="mailSummary"
                  :has-ocr-cache="hasOcrCache" :ocr-shortcut="state.shortcuts.ocr"
                  :toggling-keep-capsule="ctx.togglingKeepCapsule.value" :keep-capsule-visible="keepCapsuleVisible" :pinned="pinned"
                  :action-tap-pose="layout.actionTapPose.value"
                  :bind-chrome-el="bindBodyChromeEl" :bind-mode-nav-el="noopBindModeNavEl"
                  @split-pointer-down="windowDrag.begin" @split-click="windowDrag.consumeClick"
                  @tab-hover-enter="interaction.onTabHoverEnter" @tab-hover-cancel="interaction.cancelTabHover" @nav-hover-change="hoveredNavSection = $event" @tab-click="interaction.onTabClick($event)"
                  @open-pack-console="interaction.openPackConsoleFromCapsule()" @open-question-card="interaction.openQuestionCard()"
                  @toggle-orca-activity="viewingOrcaActivity ? (orcaActivityOpen = false) : interaction.openOrcaActivityCard()"
                  @toggle-mail="orcaActivityOpen = false; closeOcrPanel(); mailSelected = !viewingMail"
                  @ocr-click="interaction.handleOcrToolbarClick()" @ocr-context-menu="startScreenOcr()"
                  @toggle-keep-capsule="ctx.toggleKeepCapsuleVisible" @toggle-pinned="pinned = !pinned"
                  @open-tray-drawer="openTrayDrawerFromToolbar"
                  @open-settings="openSettings()" @collapse="interaction.collapseNow(true)"
                />
                <div v-if="state.ui.wechatAttention && !blockingApproval" ref="attentionEl" class="attention-strip" role="status">
                  <span>微信有新提醒</span>
                  <button type="button" @click="interaction.openWechat">打开微信</button>
                  <button type="button" @click="invokeHost('clear_wechat_attention')">清除待关注</button>
                </div>
                <div ref="content" class="island-content">
                  <ApprovalPrompt
                    v-if="blockingApproval"
                    :items="pendingPrompts"
                    :card="blockingApproval"
                    :count="pendingPromptCount"
                    :busy="answering"
                    @answer="interaction.handleApprovalAnswer"
                    @close="interaction.closeQuestionCard"
                  />
                  <OrcaActivityCard
                    v-else-if="viewingOrcaActivity && (expanded || geometryMoving)"
                    :items="orcaActivities"
                    :selected-id="selectedOrcaActivityId"
                    @select="interaction.selectOrcaActivity"
                    @mark-all-read="interaction.markAllOrcaRead"
                    @clear-all="interaction.clearAllOrcaActivities"
                    @close="orcaActivityOpen = false"
                    @open-settings="openSettings('notifications')"
                    @activate-project="interaction.handleActivateOrcaProject"
                  />
                  <OcrResultPanel v-else-if="ocrPanelOpen && (expanded || geometryMoving)" />
                  <MailNotices v-else-if="viewingMail && (expanded || geometryMoving)" :notices="mailNotices" @error="pushToast($event, 'error')" />
                  <div v-show="!blockingApproval && !viewingOrcaActivity && !ocrPanelOpen && !viewingMail" ref="ordinaryPaneEl" class="ordinary-pane" :style="{ '--pane-dir': paneDir }">
                    <IslandAppLauncher
                      v-if="page === 'applications'" ref="appLauncherRef" key="applications" v-model="appSearch"
                      :categories="state.categories" :active-category-id="state.ui.activeCategoryId"
                      :filtered-apps="filteredApps" :show-app-names="showAppNames"
                      :can-drag-apps="drag.canDragApps.value" :app-drag="drag.appDrag.value"
                      :expanded="expanded" :ghost-target="cardShellEl"
                      :crystal="isCrystal" :reduced-motion="motionReduced"
                      :search-active="Boolean(appSearch.trim())" :matched-category-id="matchedCategoryId"
                      :action-tap-pose="layout.actionTapPose.value" :action-hover-pose="layout.actionHoverPose.value" :tile-tap-pose="layout.tileTapPose.value"
                      :get-dismiss-surface="geometry.dismissSurfaceEl"
                      :bind-app-search-el="el => (appSearchEl = el)" :bind-app-grid-el="el => (appGridEl = el)"
                      @launch-first="interaction.launchFirstFilteredApp" @select-category="handleSelectCategory"
                      @open-apps-settings="openSettings('apps')" @close-context-menu="ctx.closeContextMenu"
                      @tile-pointer-down="drag.onAppTilePointerDown" @tile-lost-pointer-capture="drag.onAppTileLostPointerCapture" @tile-click="drag.onAppTileClick"
                    />
                    <div
                      v-else
                      :key="page"
                      class="feature-pane"
                      :class="page === 'audio' ? 'feature-pane--audio' : page === 'routing' ? 'feature-pane--routing' : 'scroll-y'"
                      @scroll.passive="ctx.closeContextMenu"
                    >
                      <ClipboardPopover v-if="page === 'clipboard'" @reading-explanation="setReadingExplanation" />
                      <TranslationPanel v-else-if="page === 'translation'" />
                      <FileShelf v-else-if="page === 'files'" :drag-over="receivingFiles" />
                      <AudioMixer v-else-if="page === 'audio'" :active="expanded" />
                      <PackConsole v-else-if="page === 'pack'" />
                      <FlClashRoutingPanel v-else-if="page === 'routing'" :active="expanded" />
                      <StickyNotesView v-else-if="page === 'sticky'" :embedded="true" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <button
            v-if="expanded && !blockingApproval"
            ref="dismissHandle"
            class="dismiss-handle"
            type="button"
            title="单击或向上轻推收起"
            aria-label="收起灵动岛（底部拉条）"
            @pointerdown.stop="interaction.beginDismissDrag"
            @pointermove.stop="interaction.moveDismissDrag"
            @pointerup.stop="interaction.endDismissDrag($event, false)"
            @pointercancel.stop="interaction.endDismissDrag($event, true)"
            @lostpointercapture.stop="interaction.endDismissDrag($event, true)"
            @click.stop="interaction.onDismissClick"
          >
            <span class="dismiss-pill" aria-hidden="true" />
          </button>
        </div>

        <IslandContextMenu
          :expanded="expanded" :tucked="tucked" :context-menu="ctx.contextMenu.value"
          :context-menu-app="ctx.contextMenuApp.value" :context-menu-categories="ctx.contextMenuCategories.value"
          :keep-capsule-visible="keepCapsuleVisible" :normalized-app-category-id="ctx.normalizedAppCategoryId"
          :crystal-backdrop-tone="isCrystal ? (ctx.contextMenu.value.host === 'card' ? crystalCardBackdropTone : crystalTopBackdropTone) : undefined"
          :bind-context-menu-el="el => (ctx.contextMenuEl.value = el)"
          @set-category="ctx.handleContextSetCategory" @hide-app="ctx.handleContextHideApp"
          @toggle-keep-capsule="ctx.handleContextToggleKeepCapsule" @refresh="ctx.handleContextRefresh"
        />
      </div>
    </section>
    <QuickLookModal v-if="!isDesktop" />
  </div>
</template>

<!-- 灵动岛外置样式层（基础壳体 → 通用控件 → 主题覆写 → 特色主题末位收口，严格维持既有层叠顺序） -->
<style src="./styles/island-base.css"></style>
<style src="./styles/island-controls.css"></style>
<style src="./styles/island-variants.css"></style>
<style src="./bold-variants.css"></style>

<style scoped>
/* 音频与分流面板高度锁死为内容自然上限（禁止 height:100% 与 ResizeObserver 互相拉长形成无限伸展回路），仅内部列表独立滚动、杜绝双滚动条 */
.island .expanded-content.has-audio-pane,
.island .expanded-content.has-routing-pane {
  display: flex;
  flex-direction: column;
  overflow: hidden !important;
}
.island .expanded-content.has-audio-pane .island-chrome,
.island .expanded-content.has-routing-pane .island-chrome {
  flex: none;
}
.island .expanded-content.has-audio-pane .island-body-frame.is-rail-frame,
.island .expanded-content.has-routing-pane .island-body-frame.is-rail-frame {
  flex: 0 0 auto;
  min-height: 0;
}
.island .expanded-content.has-audio-pane .island-body-main.is-rail-main,
.island .expanded-content.has-routing-pane .island-body-main.is-rail-main {
  flex: 1 1 0;
  min-width: 0;
  min-height: 0;
}
.island .expanded-content.has-audio-pane .island-content,
.island .expanded-content.has-routing-pane .island-content {
  flex: 0 0 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.island .expanded-content.has-audio-pane .ordinary-pane,
.island .expanded-content.has-routing-pane .ordinary-pane {
  flex: 0 0 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.island .feature-pane.feature-pane--audio {
  flex: 0 0 auto;
  min-height: 0;
  height: auto;
  max-height: 368px;
  overflow: hidden;
  scrollbar-gutter: auto;
  display: flex;
  flex-direction: column;
}
.island .feature-pane.feature-pane--audio > :deep(.audio-mixer) {
  flex: 0 1 auto;
  min-height: 0;
  max-height: 368px;
  display: flex;
  flex-direction: column;
}
.island .feature-pane.feature-pane--routing {
  flex: 0 0 auto;
  min-height: 0;
  height: auto;
  max-height: 416px;
  overflow: hidden;
  scrollbar-gutter: auto;
  display: flex;
  flex-direction: column;
}
.island .feature-pane.feature-pane--routing > :deep(.routing-panel) {
  flex: 0 1 auto;
  min-height: 0;
  height: auto;
  max-height: 416px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

/* 展开态顶部原生胶囊内联回执药丸 */
.island .capsule-receipt-stage {
  position: absolute;
  top: 2px;
  left: calc(var(--ear-left, 0px) + 12px);
  right: calc(var(--ear-right, 0px) + 12px);
  height: 20px;
  z-index: 25;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}
.island .capsule-receipt-stage.is-split-expanded {
  top: 0;
  bottom: 0;
  height: auto;
}
.island .capsule-receipt-stage.is-split-expanded.is-split-dual {
  top: 5px;
  bottom: auto;
  height: 24px;
}

.island .capsule-receipt-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: min(280px, 100%);
  height: 20px;
  padding: 0 9px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  box-shadow: 0 2px 8px rgb(0 0 0 / 0.16);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
}
.island .capsule-receipt-pill.is-success {
  border-color: color-mix(in srgb, var(--success) 52%, var(--line-strong));
}
.island .capsule-receipt-pill.is-error {
  border-color: color-mix(in srgb, var(--danger) 56%, var(--line-strong));
}
.island .capsule-receipt-pill.is-info {
  border-color: color-mix(in srgb, var(--accent) 48%, var(--line-strong));
}
.island .capsule-receipt-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.island .capsule-receipt-svg {
  flex: none;
  display: block;
}
.island .capsule-receipt-svg.is-success { color: var(--success); }
.island .capsule-receipt-svg.is-error { color: var(--danger); }
.island .capsule-receipt-svg.is-info { color: var(--accent); }

.island .capsule-receipt-svg:not(.is-reduced) .receipt-ring {
  stroke-dasharray: 60;
  stroke-dashoffset: 60;
  animation: island-receipt-draw 0.26s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
.island .capsule-receipt-svg:not(.is-reduced) .receipt-mark {
  stroke-dasharray: 24;
  stroke-dashoffset: 24;
  animation: island-receipt-draw 0.22s cubic-bezier(0.22, 1, 0.36, 1) 0.07s forwards;
}

@keyframes island-receipt-draw {
  to {
    stroke-dashoffset: 0;
  }
}

/* 特色器物主题与流晶双极性清晰可读覆盖 */
.island.variant-pixel .capsule-receipt-pill {
  border-radius: 0;
  background: #1c221e;
  color: #f1f5f9;
  border: 2px solid #0f0d1a;
  box-shadow: 2px 2px 0 #0f0d1a;
  font-family: var(--font-mono);
}
.island.variant-mecha .capsule-receipt-pill {
  border-radius: 2px;
  background: #1d212c;
  color: #f5f7fa;
  border-color: rgba(245, 158, 11, 0.48);
  font-family: var(--font-mono);
}
.island.variant-blueprint .capsule-receipt-pill {
  border-radius: 1px;
  background: #0d2b4e;
  color: #f0f9ff;
  border: 1px dashed #fde047;
  font-family: var(--font-mono);
}
.island.variant-neon .capsule-receipt-pill {
  background: #180c2e;
  color: #fdf4ff;
  border-color: rgba(0, 240, 255, 0.65);
  box-shadow: 0 0 10px rgba(0, 240, 255, 0.24);
}
@media (prefers-reduced-motion: reduce) {
  .island .capsule-receipt-svg .receipt-ring,
  .island .capsule-receipt-svg .receipt-mark {
    stroke-dasharray: none;
    stroke-dashoffset: 0;
    animation: none;
  }
}

/* 拖拽靠近自动张口投放舱期间让顶壳铺满并柔隐原有胶囊内容，零形状跳变 */
.island.is-drop-zone-active:not(.shape-split) > .island-top-shell {
  height: 100%;
}
.island .island-top-shell.is-drop-zone-active :deep(.capsule-bar),
.island .island-top-shell.is-drop-zone-active :deep(.capsule-pack-strip),
.island .island-top-shell.is-drop-zone-active :deep(.orca-account-card),
.island .island-top-shell.is-drop-zone-active > .capsule-announcement {
  opacity: 0 !important;
  pointer-events: none !important;
  transition: opacity 90ms ease;
}
</style>

<style>
:root[data-theme='crystal'] .island .capsule-receipt-pill {
  background: rgba(255, 255, 255, 0.9);
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.14);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.96),
    0 4px 12px rgba(15, 23, 42, 0.12);
}
:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .island-top-shell[data-crystal-backdrop-tone='dark']
) .capsule-receipt-pill {
  background: rgba(20, 26, 38, 0.88);
  color: #f8fafc;
  border-color: rgba(255, 255, 255, 0.28);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.2),
    0 4px 14px rgba(0, 0, 0, 0.34);
}
</style>
