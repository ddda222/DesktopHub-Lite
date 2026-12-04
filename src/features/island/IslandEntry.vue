<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import { closeAnyOpenThemedSelect, hasOpenThemedSelect } from '@/components/ThemedSelect.vue'
import CapsuleMorphGlyph from './CapsuleMorphGlyph.vue'
import OrcaAccountRing from './OrcaAccountRing.vue'
import CapsuleOrbitTrack from './motion/CapsuleOrbitTrack.vue'
import { animateFlipFromState, animateScrambleText, captureFlipSnapshot, Flip, gsap, playFlipSnapshot, vGsapHover, vGsapPress } from '@/lib/gsapMotion'
import Icon from '@/components/Icon.vue'
import InlineToastBar from '@/components/InlineToastBar.vue'
import GlassLight from '@/components/GlassLight.vue'
import LiquidGlassBackdrop from './motion/LiquidGlassBackdrop.vue'
import LiquidSkin, { type IslandVariant } from './motion/LiquidSkin.vue'
import {
  buildNotchPath,
  computeNotchEarMetrics,
  normalizeNotchAnchor,
  resolveAutoEarTension,
  type NotchAnchor
} from './notchPath'
import { isLiquidGlassTransitioning } from './liquidGlassShader'
import { normalizeIslandShape, type IslandShape } from '@/lib/islandShapes'
import ApprovalPrompt from './ApprovalPrompt.vue'
import OrcaActivityCard from './OrcaActivityCard.vue'
import OcrResultPanel from '@/features/ocr/OcrResultPanel.vue'
import MailNotices from '@/features/mail/MailNotices.vue'
import { providerName, useMailList, type MailNotice } from '@/features/mail/mail'
import { useApprovals, type ApprovalAnswer } from './useApprovals'
import {
  clearOrcaActivities,
  countUnreadOrcaActivities,
  formatOrcaPulseSegments,
  formatQuestionCapsulePrompt,
  markAllOrcaActivitiesRead,
  markOrcaActivityRead,
  pushOrcaActivity,
  shouldAutoExpandForPrompt,
  type OrcaActivityRecord
} from './orcaActivity'
import { useIslandEffects, type IslandCue } from './motion/useIslandEffects'
import { getMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { activeThemeMode, applyThemeMotionPreset, readActiveThemeMotionOverride } from '@/lib/themeMotion'
import {
  computeDismissPull,
  shouldAutoCollapseOnWindowBlur,
  shouldCommitDismiss,
  shouldKeepTranslationOpen
} from './dismissGesture'
import {
  computeContextMenuPosition,
  exceedsAppDragThreshold,
  isEditableContextTarget
} from './contextMenuPosition'
import {
  ceilEvenPx,
  computeTopShellWidth,
  estimateContextMenuSize,
  resolveCapsuleTucked,
  roundEvenPx
} from './capsuleVisibility'
import {
  advanceMotionEnvelope,
  computeAsymmetricCenterCompensation,
  resolveTabSwitchDelay,
  resolveEffectiveExpanded,
  resolveThreeStageSpring,
  selectShellTransition,
  shouldBypassShellMotion,
  shouldSkipIntermediateHide,
  type MotionEnvelope
} from './motionEnvelope'
import {
  advanceNotificationPulse,
  clearNotificationPulse,
  estimatePulseCapsuleWidth,
  setNotificationPulsePaused,
  shouldRevealCapsuleForPulse,
  shouldShowSilentPulseBadge,
  triggerNotificationPulse,
  type NotificationPulseInput,
  type NotificationPulseItem,
  type PulseSource
} from './notificationPulse'
import { resolveDisplayedOrcaAccounts } from '@/features/settings/orcaAccountSelection'
import {
  buildTelemetryReadout,
  countTelemetryMetrics,
  normalizeTelemetryPrefs,
  normalizeTelemetryStyle,
  stepSmartTelemetry,
  type TelemetrySnapshot
} from './telemetryReadout'
import TelemetryCapsuleReadout from './TelemetryCapsuleReadout.vue'
import ClipboardPopover from '@/features/clipboard/ClipboardPopover.vue'
import TranslationPanel from '@/features/translation/TranslationPanel.vue'
import FileShelf from '@/features/files/FileShelf.vue'
import AudioMixer from '@/features/audio/AudioMixer.vue'
import { addShelfFiles, refreshShelf, shelf, subscribeShelf } from '@/features/files/shelf'
import PackConsole from '@/features/pack/PackConsole.vue'
import {
  calcTaskProgress,
  capsuleTaskText,
  clock,
  extractKeyLogSummary,
  formatMinuteDuration,
  resolvePackPhase,
  useTaskRunner
} from '@/features/pack/useTaskRunner'
import type { IconName } from '@/components/icon-data'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { useWindowDrag } from '@/lib/useWindowDrag'
import {
  activateOrcaWorktree,
  fetchLiquidGlassSnapshot,
  fetchOrcaAccountsSnapshot,
  invokeHost,
  isDesktop,
  listenHost,
  onCursorDodgeState,
  refreshOrcaAccounts,
  resizeBar,
  selectOrcaAccount,
  syncCursorDodgeContext,
  syncProviderDemand,
  type BarRegion,
  type LiquidGlassFrame,
  type OrcaAccountItem,
  type OrcaAccountsSnapshot,
  type OrcaPulseNotice,
  type OrcaStatusSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'
import {
  classifyDomApproach,
  clampDodgedRegionX,
  computeCapsuleBaseRect,
  computeDodgeReturnEnvelope,
  computeDodgeStageMinWidth,
  evalDodgeEaseOut,
  idleDodgeState,
  shouldAcceptDodgeStateSeq,
  shouldAllowHoverExpand,
  shouldEnableCursorDodge,
  type ApproachSide,
  type DodgeStatePayload,
  type LogicalPoint
} from './cursorDodge'
import type { AudioDevice, HubApp } from '@/lib/desktop/types'
import { mockDevices } from '@/features/audio/mock'
import {
  applyOcrError,
  applyOcrResult,
  bootstrap,
  closeOcrPanel,
  openOcrPanel,
  type OcrResultEvent,
  reorderAppsByAnchor,
  runClipboardOcr,
  startScreenOcr,
  isDarkTheme,
  pushToast,
  iconFor,
  launchApp,
  openSettings,
  selectIslandPage,
  setAppCategory,
  setCategory,
  setKeepCapsuleVisible,
  setPaused,
  state,
  toggleAppHidden,
  visibleApps
} from '@/store'
import { MOTION_TIMINGS, normalizeMotionMode, type MotionMode } from '@/lib/motions'

// [theme:letterpress] begin
import { provide } from 'vue'
/** 方印「压印」状态：状态切换时 3 帧 opacity 1 → .55 → 1（共 90ms），不做缩放动画。
    只放状态本身；watch 依赖 capsuleStatus / variant / motionReduced，必须等它们定义之后
    才能注册（见 setup 末尾的新增标记块），否则 watch 首次求值会撞 TDZ。 */
const lpStampPressed = ref(false)
let lpStampTimer: ReturnType<typeof setTimeout> | null = null
// [theme:letterpress] end

// [theme:clay] begin
// [theme:clay] end

// [theme:cassette] begin
import { buildCassetteContour, CASSETTE_BODY_RADIUS } from './contours/cassette'

/**
 * 磁带随身听侧耳 HRGN 补区：带轴耳（贴顶在侧壁中线、悬浮在顶边两端）位于主体圆角区域之外，
 * 必须额外 pushSafeRegion 一块覆盖侧耳外包矩形的命中区（radius 0），否则耳朵会被 SetWindowRgn 裁掉。
 * HRGN 恒为「不小于可见轮廓」的外包区域；贴屏侧的带轴耳为 0（轮廓生成函数已处理）。
 */
function pushCassetteEarRegions(
  regions: BarRegion[],
  rect: DOMRect,
  rectW: number,
  rectH: number,
  box: DOMRect,
  docked: boolean,
  line: boolean
): void {
  if (line || box.width <= 0 || box.height <= 0) return
  const x = Math.max(0, Math.round(box.left - rect.left))
  const y = Math.max(0, Math.round(box.top - rect.top))
  const contour = buildCassetteContour({
    width: Math.min(Math.ceil(box.width), rectW - x),
    height: Math.min(Math.ceil(box.height), rectH - y),
    expandRatio: Math.max(0, Math.min(1, (box.height - 34) / 86)),
    anchor: notchAnchor.value,
    line: false,
    docked
  })
  for (const ear of contour.earBoxes) {
    pushSafeRegion(regions, rectW, rectH, x + ear.x - 0.5, y + ear.y - 0.5, ear.width + 1, ear.height + 1, 0)
  }
}
// [theme:cassette] end

// [theme:bamboo] begin
/** 竹简「简签」槽位顺序：页码在 4 个槽位间步进移动。 */
const BAMBOO_SLIP_PAGES = ['applications', 'clipboard', 'translation', 'files'] as const
// [theme:bamboo] end

// [theme:racing] begin
// 疾速赛车右翼计时器（rc-lap）：0:00.0 等宽斜体数字，显示当前任务已运行秒数（runTask 运行中）或遥测段数。
// 1s 定时器只在 working 态挂载；离开 working 态或组件卸载立即清理，稳态零定时器。
const rcLapSeconds = ref(0)
function rcFormatLap(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}.0`
}
const rcLapText = computed(() => rcFormatLap(rcLapSeconds.value))
/** level-hot（任一遥测段告警为 hot）时计时器变黄并加粗。 */
const rcLapHot = computed(() => !!telemetryReadout.value?.segments.some(seg => seg.alertLevel === 'hot'))
function rcLapTick(): void {
  const running = runTask.value.stage === 'running'
  const readout = telemetryReadout.value
  rcLapSeconds.value = running ? (runTask.value.elapsedMs || runElapsed.value) / 1000 : readout ? readout.segments.length : 0
}
let rcLapTimer: ReturnType<typeof setInterval> | undefined
function rcLapStop(): void {
  if (rcLapTimer !== undefined) {
    clearInterval(rcLapTimer)
    rcLapTimer = undefined
  }
}
// 顶层声明位于其余 computed 之前，watch 的取值函数不可在 setup 同步阶段求值，故在 onMounted 内注册。
onMounted(() => {
  watch(
    () => variant.value === 'racing' && !expanded.value && capsuleStatus.value.kind === 'working',
    active => {
      rcLapStop()
      rcLapTick()
      if (active) rcLapTimer = setInterval(rcLapTick, 1000)
    },
    { immediate: true }
  )
  watch(
    () => telemetryReadout.value,
    () => {
      if (rcLapTimer === undefined) rcLapTick()
    }
  )
})
onBeforeUnmount(() => rcLapStop())
// [theme:racing] end

const props = defineProps<{
  previewFeedback?: { kind: string; sequence: number }
  previewKeepOpen?: boolean
  previewCue?: IslandCue
  previewTelemetry?: TelemetrySnapshot | null
  previewMail?: MailNotice[]
}>()
const element = ref<HTMLElement | null>(null)
const viewport = ref<HTMLElement | null>(null)
const windowDragging = ref(false)
const windowDrag = useWindowDrag(viewport, {
  native: () => isDesktop,
  topMargin: () => (isDockedTop.value ? 0 : 8),
  onPress: () => {
    closeContextMenu()
    windowDragging.value = true
    pressed.value = true
    cancelHover()
    clearTimeout(leaveTimer)
    cancelHoverClose()
  },
  onEnd: () => {
    windowDragging.value = false
    pressed.value = false
    if (!hovering.value && leftAfterExpand) leave()
  },
  onError: error => pushToast(`无法拖动窗口：${String(error)}`, 'error')
})
const panel = ref<HTMLElement | null>(null)
const topShellEl = ref<HTMLElement | null>(null)
const splitBridgeEl = ref<HTMLElement | null>(null)
const cardShellEl = ref<HTMLElement | null>(null)
const attentionEl = ref<HTMLElement | null>(null)
const capsuleTextEl = ref<HTMLElement | null>(null)
const capsuleStatusLabelEl = ref<HTMLElement | null>(null)
const quickCodeTextEl = ref<HTMLElement | null>(null)
const appGridEl = ref<HTMLElement | null>(null)
const islandShape = computed<IslandShape>(() => normalizeIslandShape(state.ui.islandShape))
const isFloating = computed(() => islandShape.value === 'floating')
const isNotch = computed(() => islandShape.value === 'notch')
const isSplit = computed(() => islandShape.value === 'split')
const isDockedTop = computed(() => islandShape.value !== 'floating')
const notchAnchor = computed<NotchAnchor>(() => normalizeNotchAnchor(state.ui.islandAnchor))
/** split 模式下底部悬浮卡片与顶部母舰之间的视觉透明缝隙（8px 偶数像素，避免高 DPI 亚像素重采样发虚）。 */
const SPLIT_GAP = 8
/** split 模式闭合动画期间保持悬浮卡片可见，待滑回母舰下方后再隐藏。 */
const splitCardVisible = ref(false)
/** 展开稳态需清除的合成层与滤镜内联属性，防止高 DPI WebView2 锁死离屏光栅化层导致文字与图片发虚。 */
const CLEAR_RESTING_LAYER_PROPS = 'transform,translate,xPercent,yPercent,x,y,scale,scaleX,scaleY,filter,willChange'
const roundEven = roundEvenPx
const ceilEven = ceilEvenPx
function clearRestingLayerProps(el: HTMLElement | null | undefined, opacity?: number): void {
  if (!el) return
  gsap.set(el, { clearProps: CLEAR_RESTING_LAYER_PROPS })
  if (opacity !== undefined) gsap.set(el, { opacity })
}
function resolveVariant(mode = state.settings.theme): IslandVariant {
  if (mode === 'midnight') return 'telemetry'
  if (mode === 'mecha') return 'mecha'
  if (mode === 'pixel') return 'pixel'
  if (mode === 'blueprint') return 'blueprint'
  if (mode === 'neon') return 'neon'
  if (mode === 'liquid-glass') return 'liquid-glass'
  // [theme:letterpress] begin
  if (mode === 'letterpress') return 'letterpress'
  // [theme:letterpress] end
  // [theme:clay] begin
  if (mode === 'clay') return 'clay'
  // [theme:clay] end
  // [theme:cassette] begin
  if (mode === 'cassette') return 'cassette'
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (mode === 'bamboo') return 'bamboo'
  // [theme:bamboo] end
  // [theme:racing] begin
  if (mode === 'racing') return 'racing'
  // [theme:racing] end
  return 'standard'
}
const systemDark = window.matchMedia('(prefers-color-scheme: dark)')
const dark = ref(isDarkTheme())
const variant = ref<IslandVariant>(resolveVariant())
const telemetry = computed(() => variant.value === 'telemetry')
const isLiquidGlass = computed(() => variant.value === 'liquid-glass')
const liquidGlassFrame = ref<LiquidGlassFrame | null>(null)
const glassPalette = computed<'cool' | 'amber' | 'lime' | 'chalk' | 'neon'>(() => {
  if (variant.value === 'mecha') return 'amber'
  if (variant.value === 'pixel') return 'lime'
  if (variant.value === 'blueprint') return 'chalk'
  if (variant.value === 'neon') return 'neon'
  // 第 0 步底座：5 套新主题的边缘光调色先回退到现有调色，第 1 步各主题 worker 可在自己标记块内改成专属调色。
  // [theme:letterpress] begin
  // 活字铅印：边缘光沿用现有 amber 调色（朱砂红偏暖，GlassLight paletteMap 无需扩）。
  if (variant.value === 'letterpress') return 'amber'
  // [theme:letterpress] end
  // [theme:clay] begin
  if (variant.value === 'clay') return 'lime'
  // [theme:clay] end
  // [theme:cassette] begin
  if (variant.value === 'cassette') return 'amber'
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (variant.value === 'bamboo') return 'lime'
  // [theme:bamboo] end
  // [theme:racing] begin
  if (variant.value === 'racing') return 'neon'
  // [theme:racing] end
  return 'cool'
})
/** 霓虹招牌随胶囊状态切换，只做装饰，读屏仍以状态文字为准。 */
const neonSign = computed(() => ({ working: '加班中', paused: '打烊', feedback: '好嘞', mail: '来信', approval: '请示', files: '寄存', 'quick-ocr': '识字' } as Record<string, string>)[capsuleStatus.value.kind] ?? '营业中')
const hostExpanded = computed(() => state.ui.islandExpanded)
const hostMailNotices = useMailList<MailNotice>('bar', 'mail_notices', 'mail-notices-changed', message => pushToast(message, 'error'))
const mailNotices = computed(() => (isDesktop ? hostMailNotices.value : (props.previewMail?.length ? props.previewMail : hostMailNotices.value)))
const mailSelected = ref(false)
const viewingMail = computed(() => mailSelected.value && mailNotices.value.length > 0)
const seenMail = ref<string[]>([])
const newMail = computed(() => mailNotices.value.filter(item => !seenMail.value.includes(item.id)))
const quickMailCode = computed(() => newMail.value.find(item => !!item.code?.trim()) ?? null)
const copyingQuickCode = ref(false)
interface QuickImageOcrPayload {
  clipId: string
  width?: number | null
  height?: number | null
}
const quickOcrClip = ref<QuickImageOcrPayload | null>(null)
const hoveringQuickAction = ref(false)
const pinned = ref(false)
const quickMenuOpen = ref(false)
const quickAudioDevices = ref<AudioDevice[]>([])
const switchingQuickDeviceId = ref('')
const visibleQuickAudioDevices = computed(() => {
  const hidden = state.ui.mixerVisibility.devices
  // 隐藏设备不出现在快捷切换行，但当前系统默认设备始终保留。
  return quickAudioDevices.value.filter(dev => dev.isDefault || !Object.hasOwn(hidden, dev.id))
})
const showQuickAudioRow = computed(() => visibleQuickAudioDevices.value.length >= 2)
const previewVolume = ref(72)
let volumeBusy = false
const appSearch = ref('')
const appSearchEl = ref<HTMLInputElement | null>(null)
const showAppNames = computed(() => state.ui.islandAppearance.showAppNames !== false)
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
const { current: approval, items: approvalItems, busy: answering, answer: answerApproval } =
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
let stopCursorDodge: (() => void) | undefined
/** 宿主光标避让状态机快照（仅在 avoidFullscreen === false 收起态胶囊下激活）。 */
const dodgeState = ref<DodgeStatePayload>(idleDodgeState())
/** 避让位移/回弹动画活跃标记：回正完成后清空，确保稳态零 transform / will-change 残留。 */
const dodgeVisualActive = ref(false)
/** 滑开动画进行中标记（0..180ms 期间以起止并集包络作为临时 HRGN，落地后立即收紧至目标位释放原位）。 */
const dodgeSlidingOut = ref(false)
/** 液态玻璃主题下与 180ms 避让过渡实时同步的视觉偏移量（逻辑像素），避免过渡期间背景采图先行瞬切。 */
const dodgeVisualOffsetPx = ref(0)
let dodgeSliceRaf = 0
let dodgeSettleTimer: ReturnType<typeof setTimeout> | undefined
/** 最近一次非零避让偏移量，用于 `SlideAway -> Idle` 180ms 回弹期间生成确定性水平并集 HRGN 包络。 */
let lastDodgeOffsetPx = 0
/** 已接受的后端 `island-dodge-state` 最大单调序号，丢弃乱序旧事件。 */
let lastAppliedDodgeSeq = 0
let lastDomPointer: LogicalPoint | null = null
let lastDomApproach: ApproachSide = 'none'
function clearDirectJumpHold(): void {
  clearTimeout(directJumpHoldTimer)
  directJumpHoldTimer = undefined
  directJumpHold.value = false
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

/* ==================== 6.18 秒黄金通知脉冲 → 坍缩静默角标（零独立 Toast） ==================== */
const notificationPulse = ref<NotificationPulseItem | null>(null)
let pulseTickTimer: ReturnType<typeof setInterval> | undefined
let pulseLastTickAt = 0
const pulsedMailIds = new Set<string>()
let lastWechatEventSeen = state.ui.wechatEvent

function stopPulseTicker(): void {
  if (pulseTickTimer !== undefined) {
    clearInterval(pulseTickTimer)
    pulseTickTimer = undefined
  }
}

function ensurePulseTicker(): void {
  if (pulseTickTimer !== undefined) return
  pulseLastTickAt = performance.now()
  pulseTickTimer = setInterval(() => {
    const now = performance.now()
    const elapsed = Math.max(0, now - pulseLastTickAt)
    pulseLastTickAt = now
    const current = notificationPulse.value
    if (!current || current.phase !== 'pulse') {
      stopPulseTicker()
      return
    }
    const next = advanceNotificationPulse(current, elapsed)
    notificationPulse.value = next
    if (!next || next.phase !== 'pulse') {
      stopPulseTicker()
    }
  }, 100)
}

function pushNotificationPulse(input: NotificationPulseInput): void {
  if (expanded.value) {
    pushToast(input.summary, input.tone === 'warning' ? 'info' : 'success')
    return
  }
  // 若鼠标当前已悬停在胶囊内，新到达或跨源替换的脉冲直接继承暂停态，避免悬停阅读时仍继续倒计时。
  const { next } = triggerNotificationPulse(notificationPulse.value, input, Date.now(), hovering.value)
  notificationPulse.value = next
  ensurePulseTicker()
}

function pausePulseCountdown(paused: boolean): void {
  if (!notificationPulse.value || notificationPulse.value.phase !== 'pulse') return
  notificationPulse.value = setNotificationPulsePaused(notificationPulse.value, paused)
  pulseLastTickAt = performance.now()
}

function clearPulse(source?: PulseSource): void {
  notificationPulse.value = clearNotificationPulse(notificationPulse.value, source)
  if (!notificationPulse.value || notificationPulse.value.phase !== 'pulse') {
    stopPulseTicker()
  }
}

const activePulseBanner = computed(() =>
  !expanded.value && !blockingApproval.value && notificationPulse.value?.phase === 'pulse'
    ? notificationPulse.value
    : null
)
const silentPulseBadge = computed(() =>
  shouldShowSilentPulseBadge(notificationPulse.value, expanded.value) ? notificationPulse.value : null
)
const hasHairlinePulseDot = computed(() =>
  tucked.value && !expanded.value && (!!silentPulseBadge.value || (state.ui.wechatEnabled && state.ui.wechatAttention))
)

/* ==================== 纯 Orca 无头双账号同心环与一键切号微卡 ==================== */
const PREVIEW_ORCA_ACCOUNTS: OrcaAccountItem[] = [
  {
    id: 'preview-orca-1',
    email: 'zhengdong2524@gmail.com',
    shortLabel: 'zhengd',
    authMethod: 'consumer',
    active: true,
    selected: true,
    quota: {
      source: 'local',
      fiveHourPercent: 34,
      sevenDayPercent: 52,
      localFiveHourSteps: 14,
      localSevenDaySteps: 86,
      resetAtMs: null,
      resetLabel: '本地统计',
      rateLimited: false
    }
  },
  {
    id: 'preview-orca-2',
    email: 'potirafgag@gmail.com',
    shortLabel: 'potira',
    authMethod: 'consumer',
    active: false,
    selected: false,
    quota: {
      source: 'local',
      fiveHourPercent: 12,
      sevenDayPercent: 24,
      localFiveHourSteps: 3,
      localSevenDaySteps: 22,
      resetAtMs: null,
      resetLabel: '本地统计 · 备用可用',
      rateLimited: false
    }
  }
]
const orcaAccountsSnapshot = ref<OrcaAccountsSnapshot>(
  isDesktop
    ? { available: false, accounts: [], activeAccountId: null, checkedAtMs: 0, error: null }
    : { available: true, accounts: PREVIEW_ORCA_ACCOUNTS, activeAccountId: 'preview-orca-1', checkedAtMs: Date.now(), error: null }
)
const orcaAccountCardOpen = ref(false)
const switchingOrcaAccountId = ref('')
const refreshingOrcaAccounts = ref(false)
let orcaRingHoverTimer: ReturnType<typeof setTimeout> | undefined
const showOrcaAccountsPref = computed(() => state.ui.islandAppearance.showOrcaAccounts !== false)
const trackedOrcaAccounts = computed<OrcaAccountItem[]>(() => {
  if (!showOrcaAccountsPref.value) return []
  return resolveDisplayedOrcaAccounts(
    orcaAccountsSnapshot.value.accounts,
    state.ui.islandAppearance.orcaTrackedAccountIds
  )
})
const activeOrcaAccount = computed<OrcaAccountItem | null>(() =>
  trackedOrcaAccounts.value.find(item => item.active) ?? trackedOrcaAccounts.value[0] ?? null
)
const standbyOrcaAccount = computed<OrcaAccountItem | null>(() => {
  const primary = activeOrcaAccount.value
  return trackedOrcaAccounts.value.find(item => item.id !== primary?.id) ?? null
})
const showOrcaAccountRing = computed(() =>
  !expanded.value &&
  !tucked.value &&
  !blockingApproval.value &&
  !showQuickOcr.value &&
  !activePulseBanner.value &&
  trackedOrcaAccounts.value.length > 0
)

function cancelOrcaRingHover(): void {
  clearTimeout(orcaRingHoverTimer)
  orcaRingHoverTimer = undefined
}

function toggleOrcaAccountCard(): void {
  if (expanded.value || tucked.value || blockingApproval.value || !trackedOrcaAccounts.value.length) return
  cancelHover()
  cancelOrcaRingHover()
  quickMenuOpen.value = false
  orcaAccountCardOpen.value = !orcaAccountCardOpen.value
}

function onOrcaRingHoverEnter(): void {
  hoveringQuickAction.value = true
  cancelHover()
  if (orcaAccountCardOpen.value || expanded.value || tucked.value) return
  cancelOrcaRingHover()
  orcaRingHoverTimer = setTimeout(() => {
    orcaRingHoverTimer = undefined
    if (!expanded.value && !tucked.value && hoveringQuickAction.value && trackedOrcaAccounts.value.length) {
      quickMenuOpen.value = false
      orcaAccountCardOpen.value = true
    }
  }, 180)
}

function onOrcaRingHoverLeave(): void {
  cancelOrcaRingHover()
  hoveringQuickAction.value = false
}

function formatOrcaAccountQuotaLine(account: OrcaAccountItem): string {
  const q = account.quota
  if (q.rateLimited) return q.resetLabel || '限额冷却中'
  if (q.source === 'official' && q.fiveHourPercent !== null) {
    const seven = q.sevenDayPercent !== null ? ` · 7d ${q.sevenDayPercent}%` : ''
    return `5h ${q.fiveHourPercent}%${seven}`
  }
  if (q.localFiveHourSteps > 0 || q.localSevenDaySteps > 0) {
    return `本地 5h:${q.localFiveHourSteps} · 7d:${q.localSevenDaySteps}`
  }
  return q.resetLabel || (account.active ? '本地统计' : '备用可用')
}

async function handleRefreshOrcaAccounts(): Promise<void> {
  if (refreshingOrcaAccounts.value) return
  refreshingOrcaAccounts.value = true
  try {
    if (!isDesktop) {
      orcaAccountsSnapshot.value = { ...orcaAccountsSnapshot.value, checkedAtMs: Date.now() }
      return
    }
    const snap = await refreshOrcaAccounts()
    if (snap && !disposed) {
      // 刷新失败或返回空列表时保留已有缓存列表，避免短暂超时/异常误清空界面账号卡片。
      if (snap.accounts.length > 0 || orcaAccountsSnapshot.value.accounts.length === 0) {
        orcaAccountsSnapshot.value = snap
      } else if (snap.error) {
        orcaAccountsSnapshot.value = {
          ...orcaAccountsSnapshot.value,
          checkedAtMs: snap.checkedAtMs,
          error: snap.error
        }
        showFeedback('app-error', '刷新 Orca 账号失败', snap.error)
      }
    }
  } catch (error) {
    showFeedback('app-error', '刷新 Orca 账号失败', String(error))
  } finally {
    refreshingOrcaAccounts.value = false
  }
}

async function handleSwitchOrcaAccount(account: OrcaAccountItem): Promise<void> {
  if (account.active || switchingOrcaAccountId.value) return
  switchingOrcaAccountId.value = account.id
  try {
    if (!isDesktop) {
      orcaAccountsSnapshot.value = {
        ...orcaAccountsSnapshot.value,
        activeAccountId: account.id,
        accounts: orcaAccountsSnapshot.value.accounts.map(item => ({
          ...item,
          active: item.id === account.id,
          selected: item.id === account.id
        }))
      }
      orcaAccountCardOpen.value = false
      showFeedback('copied', `已切至 ${account.shortLabel}`, `预览模拟无头切号：${account.email}`)
      return
    }
    const snap = await selectOrcaAccount(account.id)
    if (snap && !disposed) {
      // 若后端切号成功但二次列表刷新受限，保留已有账号列表避免前端卡片被误清空
      if (snap.accounts.length > 0 || orcaAccountsSnapshot.value.accounts.length === 0) {
        orcaAccountsSnapshot.value = snap
      }
    }
    orcaAccountCardOpen.value = false
    if (snap?.error) {
      showFeedback('app-error', `已切至 ${account.shortLabel}（刷新受限）`, snap.error)
    } else {
      showFeedback('copied', `已切至 ${account.shortLabel}`, `Orca 已无头切换至 ${account.email}`)
    }
  } catch (error) {
    showFeedback('app-error', 'Orca 切号失败', String(error))
  } finally {
    switchingOrcaAccountId.value = ''
  }
}

/* ==================== 顶栏 Tab 150ms 悬停防误触（点击 0ms 即时响应） ==================== */
let tabHoverTimer: ReturnType<typeof setTimeout> | undefined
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
  if (appDrag.value.active || contextMenu.value.open || target === page.value) return
  const delay = resolveTabSwitchDelay('hover', motionReduced.value)
  tabHoverTimer = setTimeout(() => {
    tabHoverTimer = undefined
    if (expanded.value && !blockingApproval.value && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !appDrag.value.active && !contextMenu.value.open && page.value !== target) {
      void selectPage(target)
    }
  }, delay)
}

/** 标记本次展开是从脉冲/微卡/收起中途发起的 skipIntermediateHides 直跳。 */
let directJumpActive = false
const feedbackIsError = ref(false)
const packStripDismissedKey = ref('')
const packHighlightTone = ref<'success' | 'error' | null>(null)
let packHighlightTimer: ReturnType<typeof setTimeout> | undefined
const packInfoTextEl = ref<HTMLElement | null>(null)
const runKey = computed(() => `${runTask.value.startedAt}:${runTask.value.stage}`)
const runProgress = computed(() => calcTaskProgress(runTask.value, runElapsed.value))
const runPercentText = computed(() => runProgress.value === null ? '' : `${Math.round(runProgress.value * 100)}%`)
const runOvertime = computed(() =>
  runTask.value.stage === 'running' && !!runTask.value.estimateSec && runElapsed.value >= runTask.value.estimateSec * 1000
)
const runDurationMinuteText = computed(() => formatMinuteDuration(runTask.value.elapsedMs || runElapsed.value))
const packPhase = computed(() => resolvePackPhase(runTask.value))
const runLatestLog = computed(() => extractKeyLogSummary(runTask.value, runLog.value))
const packLiveBadge = computed<'INFO' | 'LOG' | 'WARN' | 'ERR' | 'DONE'>(() => {
  if (runTask.value.stage === 'error') return 'ERR'
  if (runTask.value.stage === 'done') return 'DONE'
  const raw = runLog.value[runLog.value.length - 1] ?? ''
  if (/^\[(ERR|ERROR)\]/i.test(raw)) return 'ERR'
  if (/^\[WARN\]/i.test(raw)) return 'WARN'
  if (/^\[INFO\]/i.test(raw)) return 'INFO'
  return 'LOG'
})
const packLiveSummary = computed(() => {
  if (runTask.value.stage === 'error') {
    return runLatestLog.value || '执行出错，点击查看详情'
  }
  if (runTask.value.stage === 'done') {
    const verb = runTask.value.kind === 'pack' ? '打包完成' : '执行完成'
    return `${verb} · 用时 ${runDurationMinuteText.value}${runLatestLog.value ? ` · ${runLatestLog.value}` : ''}`
  }
  return runLatestLog.value || packPhase.value.label || '准备中'
})
watch([mailNotices, viewingMail, expanded, blockingApproval], ([items, selected, open, prompt]) => {
  if (!items.length) mailSelected.value = false
  const ids = items.map(item => item.id)
  seenMail.value = selected && open && !prompt ? ids : seenMail.value.filter(id => ids.includes(id))
  if (selected && open) clearPulse('mail')
  if (!items.length) {
    pulsedMailIds.clear()
    clearPulse('mail')
  }
})
// 收到新邮件（且未展开查看）时触发 6.18s 黄金通知脉冲，绝不强行展开大面板。
watch(newMail, items => {
  if (!items.length) return
  const fresh = items.filter(item => !pulsedMailIds.has(item.id))
  if (!fresh.length) return
  for (const item of fresh) pulsedMailIds.add(item.id)
  if (viewingMail.value || expanded.value) return
  const latest = fresh[0]
  pushNotificationPulse({
    id: `mail-${latest.id}`,
    source: 'mail',
    summary: mailSummary.value || `${providerName[latest.provider]} · 新邮件`,
    tooltip: `${latest.sender || providerName[latest.provider]}：${latest.subject || '新邮件'}（点击直达邮件视图）`,
    tone: 'accent',
    action: 'open-mail'
  })
})
// 微信任务栏闪烁到达时触发 6.18s 黄金脉冲，切回微信或清除待关注后自动撤除角标。
watch(() => [state.ui.wechatEvent, state.ui.wechatAttention] as const, ([eventSeq, attention]) => {
  if (!attention) {
    clearPulse('wechat')
    return
  }
  if (eventSeq && eventSeq !== lastWechatEventSeen) {
    lastWechatEventSeen = eventSeq
    pushNotificationPulse({
      id: `wechat-${eventSeq}`,
      source: 'wechat',
      summary: '微信 · 收到新提醒',
      tooltip: '微信有待关注提醒，点击切回微信查看',
      tone: 'success',
      action: 'open-wechat'
    })
  }
})
// 兜底：若上游审批队列收到普通通知类卡片（kind === 'notice'），直接转为 6.18s 脉冲并放行，绝不强行弹开大面板。
watch(approvalItems, items => {
  const noticeCard = items.find(card => card.kind === 'notice')
  if (!noticeCard) return
  const source: PulseSource = noticeCard.source === 'Orca' ? 'orca' : 'notice'
  pushNotificationPulse({
    id: `notice-${noticeCard.id}`,
    source,
    summary: noticeCard.projectName ? `${noticeCard.projectName} · ${noticeCard.title}` : noticeCard.title,
    tooltip: noticeCard.context ? `${noticeCard.title} · ${noticeCard.context}` : noticeCard.title,
    tone: noticeCard.tool === '等待处理' ? 'warning' : 'success',
    action: noticeCard.source === 'Orca' ? 'focus-orca' : 'open-panel'
  })
  void answerApproval(noticeCard.id, 'delegate')
})
// 待回答队列清空时自动结束直答卡并平滑收起，恢复稳态无残留。
watch(pendingPromptCount, count => {
  if (count === 0 && questionCardOpen.value) {
    questionCardOpen.value = false
    if (hostExpanded.value) {
      collapseNow(false)
    }
  }
})
// 避让只决定收起形态；细线也能悬停展开，紧急提醒、6.18s 黄金通知脉冲或待回答轻提示期间临时轻柔浮出胶囊。
const urgentFeedback = ref(false)
const keepCapsuleVisible = computed(() => Boolean(state.ui.islandAppearance.keepCapsuleVisible))
const togglingKeepCapsule = ref(false)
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
const expandMs = computed(() => MOTION_TIMINGS[motionMode.value].expandMs)
const collapseMs = computed(() => MOTION_TIMINGS[motionMode.value].collapseMs)
const geometryMoving = ref(false)
/** 标记当前是否正在执行「展开态 → 收起/细线态」过渡，供补间时长与 HRGN 包络共同判定，避免全屏避让或途中 suppressed 斩断收起动画。 */
const closingFromExpanded = ref(false)
const systemMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = ref(systemMotion.matches)
const motionReduced = computed(() => state.ui.islandReducedMotion || reducedMotion.value)
const materialRequested = computed(() => state.ui.islandAppearance.webgl !== false)
const { active: effectsActive, quality, plainMaterial } = useIslandEffects(panel, tucked, motionReduced, materialRequested)
const shape = computed(() => tucked.value ? 'line' : expanded.value ? 'expanded' : 'compact')
const glassAvailable = ref(true)
const clockText = ref(formatTime())
const feedbackText = ref('')
const feedbackTooltip = ref('')
const telemetrySample = ref<TelemetrySnapshot | null>(null)
const peripheralDevices = ref<PeripheralBattery[]>([])
const orcaStatus = ref<OrcaStatusSnapshot>({
  enabled: false,
  running: false,
  workingCount: 0,
  blockedCount: 0,
  waitingCount: 0,
  phase: 'idle',
  label: '',
  tooltip: ''
})
const showPeripherals = computed(() => appearance.value.telemetryPeripherals !== false)
const visiblePeripherals = computed(() =>
  showPeripherals.value ? peripheralDevices.value.slice(0, 2) : []
)
function peripheralTransportLabel(transport: PeripheralBattery['transport']): string {
  if (transport === 'logitech-hidpp') return 'Logitech 2.4G / HID++'
  if (transport === 'vgn-24g') return '2.4G 接收器'
  return '蓝牙'
}
function peripheralTooltip(dev: PeripheralBattery): string {
  const chargeText = dev.charging ? ' · 充电/外接供电' : dev.percent <= 20 ? ' · 电量偏低' : ''
  const staleText = dev.stale ? ' · 休眠前缓存' : ''
  return `${dev.name} ${dev.percent}%（${peripheralTransportLabel(dev.transport)}${chargeText}${staleText}）`
}
const telemetryHold = ref(0)
const telemetryActive = ref(false)
const telemetryPrefs = computed(() => normalizeTelemetryPrefs(state.ui.islandAppearance))
function applyTelemetrySample(sample: TelemetrySnapshot | null): void {
  telemetrySample.value = sample
  const next = stepSmartTelemetry(sample, telemetryPrefs.value, telemetryHold.value)
  telemetryHold.value = next.nextHold
  telemetryActive.value = next.active
}
watch(telemetryPrefs, prefs => {
  if (prefs.telemetryMode === 'off' || countTelemetryMetrics(prefs) === 0) {
    telemetrySample.value = null
    telemetryHold.value = 0
    telemetryActive.value = false
    return
  }
  const next = stepSmartTelemetry(telemetrySample.value, prefs, telemetryHold.value)
  telemetryHold.value = next.nextHold
  telemetryActive.value = next.active
})
watch(tucked, value => {
  if (value) {
    telemetryHold.value = 0
    telemetryActive.value = false
  }
})
const telemetryReadout = computed(() =>
  telemetryActive.value ? buildTelemetryReadout(telemetrySample.value, telemetryPrefs.value) : null
)
// [theme:bamboo] begin
/** 简签槽位（0..3）：随当前页码步进，移动用 transform 步进、无回弹。 */
const bambooSlipSlot = computed(() => {
  const idx = BAMBOO_SLIP_PAGES.indexOf(page.value as typeof BAMBOO_SLIP_PAGES[number])
  return idx < 0 ? 0 : idx
})
// [theme:bamboo] end
const telemetryStyle = computed(() => normalizeTelemetryStyle(appearance.value.telemetryStyle))
const showQuickOcr = computed(() =>
  !expanded.value && !tucked.value && !blockingApproval.value && !questionCapsulePrompt.value && !quickMenuOpen.value && !orcaAccountCardOpen.value && !!quickOcrClip.value
)
const capsuleStatus = computed<{
  text: string
  ariaText?: string
  tooltip?: string
  icon: IconName | null
  kind: string
  projectName?: string
  statusLabel?: string
  oneLineSummary?: string
}>(() => {
  if (blockingApproval.value) return { text: blockingApproval.value.kind === 'approval' ? '待审批' : '等待回答', ariaText: blockingApproval.value.title, icon: 'info', kind: 'question' }
  // 存在待回答子代理/任务提问时，收起态先以「项目名 · 等待回答 · N」轻提示，点击后再展开岛内直答卡。
  if (!expanded.value && questionCapsulePrompt.value) {
    const prompt = questionCapsulePrompt.value
    return {
      text: prompt.label,
      projectName: prompt.projectName,
      statusLabel: '等待回答',
      ariaText: prompt.ariaText,
      tooltip: `${prompt.ariaText}（点击展开岛内直答卡）`,
      icon: 'info',
      kind: 'question'
    }
  }
  // 打包/联调任务运行中：胶囊中间实时显示「任务名 · 约剩 mm:ss」
  if (runTask.value.stage === 'running') return { text: capsuleTaskText(runTask.value, runElapsed.value), ariaText: `${runTask.value.name}：${runTask.value.message}`, tooltip: `${runTask.value.name} · ${packLiveSummary.value}`, icon: 'terminal', kind: 'working' }
  if (receivingFiles.value) return { text: '松开暂存', icon: 'folder', kind: 'working' }
  if (shelf.busy) return { text: shelf.activity || '文件处理中', icon: 'folder', kind: 'working' }
  const pending = Math.max(state.ui.translationPending, state.translation.status === 'loading' ? 1 : 0)
  if (pending) return { text: pending > 1 ? `翻译中 · ${pending}` : '翻译中', icon: 'translate', kind: 'working' }
  if (activePulseBanner.value) {
    const p = activePulseBanner.value
    const icon: IconName = p.source === 'orca' ? 'bot' : p.source === 'mail' ? 'mail' : p.source === 'wechat' ? 'info' : 'check'
    return {
      text: p.summary,
      projectName: p.projectName,
      statusLabel: p.statusLabel,
      oneLineSummary: p.oneLineSummary,
      ariaText: p.tooltip || p.summary,
      tooltip: `${p.tooltip || p.summary}（悬停暂停倒计时 · 点击查看详情）`,
      icon,
      kind: 'pulse'
    }
  }
  if (feedbackText.value) {
    return {
      text: feedbackText.value,
      ariaText: feedbackTooltip.value || feedbackText.value,
      tooltip: feedbackTooltip.value || undefined,
      icon: feedbackIsError.value ? 'info' : 'check',
      kind: 'feedback'
    }
  }
  if (showQuickOcr.value) {
    return {
      text: '已截屏',
      ariaText: '检测到新截图，可点击右侧识字按钮识别文字',
      tooltip: '刚捕获新截图 · 点击右侧「识字」直接提取文字',
      icon: 'image',
      kind: 'quick-ocr'
    }
  }
  if (telemetryReadout.value) {
    return {
      text: telemetryReadout.value.text,
      ariaText: telemetryReadout.value.ariaText,
      tooltip: telemetryReadout.value.tooltip,
      icon: null,
      kind: 'telemetry'
    }
  }
  return { text: clockText.value, icon: null, kind: 'idle' }
})
interface CapsuleBadgeItem {
  id: string
  icon: IconName
  text: string
  title: string
  tone?: 'accent' | 'paused' | 'warn' | 'charging' | 'orca-working' | 'orca-waiting' | 'orca-blocked'
  action?: 'focus-orca' | 'pulse-badge'
}

/** 收起态右侧副舱徽标：与时钟/微读数并存，不再互相挤掉。 */
const capsuleBadges = computed<CapsuleBadgeItem[]>(() => {
  if (expanded.value || tucked.value || blockingApproval.value || questionCapsulePrompt.value || receivingFiles.value || shelf.busy || feedbackText.value || showQuickOcr.value || activePulseBanner.value) return []
  const list: CapsuleBadgeItem[] = []
  if (
    orcaStatus.value.enabled &&
    orcaStatus.value.running &&
    orcaStatus.value.phase !== 'idle' &&
    orcaStatus.value.label
  ) {
    const phase = orcaStatus.value.phase
    list.push({
      id: 'orca-status',
      icon: 'bot',
      text: orcaStatus.value.label,
      title: orcaStatus.value.tooltip || `${orcaStatus.value.label} · 点击切回 Orca`,
      tone: phase === 'blocked' ? 'orca-blocked' : phase === 'waiting' ? 'orca-waiting' : 'orca-working',
      action: 'focus-orca'
    })
  }
  for (const dev of visiblePeripherals.value.slice(0, 2)) {
    const tone = dev.charging ? 'charging' : dev.percent <= 20 ? 'paused' : dev.percent <= 35 ? 'warn' : undefined
    list.push({
      id: `periph-${dev.id}`,
      icon: dev.kind === 'keyboard' ? 'keyboard' : 'mouse',
      text: `${dev.percent}%${dev.charging ? '⚡' : ''}`,
      title: peripheralTooltip(dev),
      tone
    })
  }
  if (newMail.value.length && !quickMailCode.value) {
    list.push({ id: 'mail', icon: 'mail', text: String(newMail.value.length), title: mailSummary.value || '未读邮件', tone: 'accent' })
  }
  if (shelf.entries.length) {
    list.push({ id: 'files', icon: 'folder', text: shelf.entries.length > 99 ? '99+' : String(shelf.entries.length), title: `暂存 ${shelf.entries.length} 个文件` })
  }
  if (state.ui.paused) {
    list.push({ id: 'paused', icon: 'pause', text: '暂停', title: '剪贴板已暂停记录', tone: 'paused' })
  }
  if (silentPulseBadge.value) {
    const p = silentPulseBadge.value
    const alreadyCovered =
      (p.source === 'mail' && list.some(item => item.id === 'mail')) ||
      (p.source === 'orca' && list.some(item => item.id === 'orca-status'))
    if (!alreadyCovered) {
      list.push({
        id: `pulse-badge-${p.source}`,
        icon: p.source === 'orca' ? 'bot' : p.source === 'mail' ? 'mail' : 'info',
        text: p.count > 1 ? String(p.count) : '•',
        title: `${p.tooltip || p.summary}（点击查看）`,
        tone: p.tone === 'warning' ? 'orca-blocked' : p.tone === 'success' ? 'charging' : 'accent',
        action: 'pulse-badge'
      })
    }
  }
  return list
})
const showQuickCode = computed(() => !expanded.value && !tucked.value && !blockingApproval.value && !questionCapsulePrompt.value && !feedbackText.value && !showQuickOcr.value && !activePulseBanner.value && !!quickMailCode.value)
const showPackStrip = computed(() =>
  !expanded.value &&
  !tucked.value &&
  !blockingApproval.value &&
  !quickMenuOpen.value &&
  !orcaAccountCardOpen.value &&
  (runTask.value.stage === 'running' || (packHighlightTone.value !== null && packStripDismissedKey.value !== runKey.value))
)
watch(() => runTask.value.stage, (stage, before) => {
  clearTimeout(packHighlightTimer)
  if (stage === 'running') {
    packStripDismissedKey.value = ''
    packHighlightTone.value = null
    return
  }
  if (before === 'idle' || stage === 'idle') {
    packHighlightTone.value = null
    return
  }
  if (stage === 'done') {
    packHighlightTone.value = 'success'
    const verb = runTask.value.kind === 'pack' ? '打包完成' : '执行完成'
    showFeedback('task-done', `${verb} · ${runDurationMinuteText.value}`)
    packHighlightTimer = setTimeout(() => { packHighlightTone.value = null }, 5500)
  } else if (stage === 'cancelled') {
    packHighlightTone.value = null
    showFeedback('task-cancelled', '已取消')
  } else if (stage === 'error') {
    packHighlightTone.value = 'error'
    showFeedback('task-error', runTask.value.kind === 'pack' ? '打包出错' : '执行失败')
    packHighlightTimer = setTimeout(() => { packHighlightTone.value = null }, 7000)
  }
})
watch([packLiveSummary, showPackStrip], ([text, visible]) => {
  if (!visible || !text) return
  void nextTick(() => {
    animateScrambleText(packInfoTextEl.value, text, motionReduced.value, { chars: '01·INFO_', duration: 0.24, speed: 0.85 })
  })
}, { flush: 'post' })
const isNoticeStatus = computed(() => capsuleStatus.value.kind !== 'idle' && capsuleStatus.value.kind !== 'telemetry')
const orbitActive = computed(() =>
  !motionReduced.value &&
  !tucked.value &&
  (capsuleStatus.value.kind === 'working' ||
    capsuleStatus.value.kind === 'quick-ocr' ||
    capsuleStatus.value.kind === 'approval' ||
    urgentFeedback.value ||
    packHighlightTone.value !== null)
)
const orbitTone = computed<'accent' | 'success' | 'error' | 'warning'>(() => {
  if (urgentFeedback.value) return feedbackIsError.value ? 'error' : 'warning'
  if (packHighlightTone.value) return packHighlightTone.value
  if (runTask.value.stage === 'running' && runOvertime.value) return 'warning'
  return 'accent'
})
const orbitSpeed = computed(() => {
  if (packHighlightTone.value === 'error') return 1.5
  if (packHighlightTone.value === 'success') return 1.25
  if (runTask.value.stage === 'running') {
    if (runOvertime.value) return 1.65
    return runTask.value.env === 'remote' ? 1.35 : 1.05
  }
  return 1
})
const taskSignal = computed(() => {
  if (capsuleStatus.value.kind === 'idle') return 'idle'
  if (capsuleStatus.value.kind === 'telemetry') return 'telemetry'
  return `${capsuleStatus.value.kind}:${capsuleStatus.value.text}`
})
/** 单路径 SVG 边缘微呼吸高光状态：静默时为 idle（零功耗），仅在提问/跑活/展开瞬间激活。 */
const skinBreathState = computed<'idle' | 'expanding' | 'working' | 'question'>(() => {
  if (motionReduced.value || tucked.value) return 'idle'
  if (capsuleStatus.value.kind === 'question' || pendingPromptCount.value > 0) return 'question'
  if (capsuleStatus.value.kind === 'working' || runTask.value.stage === 'running') return 'working'
  if (expanded.value && geometryMoving.value) return 'expanding'
  return 'idle'
})
/** 液态玻璃光学画布是否处于真正过渡动画期（方案 A 仅覆盖滑出与回弹 180ms，侧边停驻稳态立即停帧实现 0% GPU 空转）。 */
const liquidGlassTransitioning = computed(() =>
  isLiquidGlassTransitioning({
    geometryMoving: geometryMoving.value,
    pageSwitching: pageSwitching.value,
    dodgeSlidingOut: dodgeSlidingOut.value,
    dodgeVisualActive: dodgeVisualActive.value,
    effectiveDodgeOffsetPx: effectiveDodgeOffsetPx.value
  })
)
const glassFullBackdropRef = ref<InstanceType<typeof LiquidGlassBackdrop> | null>(null)
const glassSplitTopBackdropRef = ref<InstanceType<typeof LiquidGlassBackdrop> | null>(null)
const glassSplitCardBackdropRef = ref<InstanceType<typeof LiquidGlassBackdrop> | null>(null)
let lastGlassRippleTs = 0

/** 向当前可见的液态玻璃底层光学画布投递归一化指针坐标，驱动阻尼水波折射。 */
function emitLiquidGlassRipple(
  event: PointerEvent | MouseEvent,
  strength: number,
  throttleMs = 0
): void {
  if (!isLiquidGlass.value || motionReduced.value || tucked.value) return
  const now = performance.now()
  if (throttleMs > 0 && now - lastGlassRippleTs < throttleMs) return
  const tryPush = (
    hostEl: HTMLElement | null,
    backdrop: InstanceType<typeof LiquidGlassBackdrop> | null
  ): boolean => {
    if (!hostEl || !backdrop) return false
    const rect = hostEl.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    const nx = (event.clientX - rect.left) / rect.width
    const ny = (event.clientY - rect.top) / rect.height
    if (nx < -0.05 || nx > 1.05 || ny < -0.05 || ny > 1.05) return false
    backdrop.triggerRipple(Math.max(0, Math.min(1, nx)), Math.max(0, Math.min(1, ny)), strength)
    return true
  }
  let dispatched = false
  if (!isSplit.value) {
    dispatched = tryPush(panel.value, glassFullBackdropRef.value)
  } else {
    dispatched =
      tryPush(topShellEl.value, glassSplitTopBackdropRef.value) ||
      tryPush(cardShellEl.value, glassSplitCardBackdropRef.value)
  }
  if (dispatched) {
    lastGlassRippleTs = now
  }
}
const hovering = ref(false)
const composing = ref(false)
const pressed = ref(false)
const receivingFiles = ref(false)
let stopFileDrop: (() => void) | undefined
let stopShelf: (() => void) | undefined
const content = ref<HTMLElement | null>(null)
const chrome = ref<HTMLElement | null>(null)
const modeNav = ref<HTMLElement | null>(null)
const paneDir = ref<1 | -1>(1)
const contentHeight = ref(330)
const chromeHeight = ref(56)
const attentionHeight = ref(0)
const availableWidth = ref(window.screen.availWidth)
const revealed = computed(() => !tucked.value)
const page = computed(() => state.ui.islandPage)
const readingExplanation = ref(false)
let readingSync = Promise.resolve()
function setReadingExplanation(active: boolean) {
  if (readingExplanation.value === active) return
  readingExplanation.value = active
  if (isDesktop) readingSync = readingSync.then(() => invokeHost<void>('set_island_reading_explanation', { active }))
    .catch(() => pushToast('无法同步灵动岛的展开状态', 'error'))
}
const ocrPanelOpen = computed(() => state.ocr.open)
/** 顶栏 OCR 按钮是否持有可回看的上次识字缓存。 */
const hasOcrCache = computed(() => !ocrPanelOpen.value && state.ocr.status === 'done' && Boolean(state.ocr.text.trim()))
/** 顶栏右侧可见状态信号数（用于多信号或窄缩放下自动切入紧凑胶囊模式，确保永不挤压导航或裁切控制按钮）。 */
const toolbarSignalCount = computed(() => {
  let count = 0
  if ((runTask.value.stage === 'running' || packHighlightTone.value !== null) && (viewingMail.value || ocrPanelOpen.value || page.value !== 'pack')) count += 1
  if (pendingPromptCount.value > 0) count += 1
  if (orcaActivities.value.length > 0) count += 1
  if (mailNotices.value.length > 0) count += 1
  return count
})
/** 顶栏右侧状态信号组是否存在任一可见胶囊（用于按需渲染分组与竖线）。 */
const hasToolbarSignals = computed(() => toolbarSignalCount.value > 0)
/** 多信号并存或 85% 及以下缩放时启用紧凑信号模式，保障 .mode-nav 与最右侧窗口控制按钮 100% 可见可点。 */
const compactToolbarSignals = computed(() => toolbarSignalCount.value >= 2 || expandedWidth.value < 480)
/** 3 枚及以上信号同框或窄缩放时收起 .mode-nav 展开文字，防止导航栏与右侧工具区互抢宽度。 */
const compactModeNavLabels = computed(() => toolbarSignalCount.value >= 3 || expandedWidth.value < 480)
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
const keepTaskOpen = computed(() => ocrPanelOpen.value || viewingOrcaActivity.value || (!viewingMail.value &&
  ((page.value === 'translation' && shouldKeepTranslationOpen(state.translation)) ||
   (page.value === 'clipboard' && readingExplanation.value))))
const appearance = computed(() => state.ui.islandAppearance)
const motionMode = computed<MotionMode>(() => normalizeMotionMode(appearance.value.motion))
// 先按 motionMode 查，再按当前主题覆盖（第十二轮）。读 activeThemeMode 让主题切换也触发重算：
// data-theme 只是 DOM 属性，不经过任何 Vue 响应式源。
const motionPreset = computed(() => {
  void activeThemeMode.value
  return applyThemeMotionPreset(getMotionPreset(motionMode.value), readActiveThemeMotionOverride())
})
const shellTransition = computed(() => selectShellTransition({
  isDesktop,
  tucked: tucked.value,
  reducedMotion: motionReduced.value,
  expanded: expanded.value,
  pageSwitching: pageSwitching.value,
  closingFromExpanded: closingFromExpanded.value,
  instant: INSTANT_TRANSITION,
  expand: motionPreset.value.shellExpand,
  collapse: motionPreset.value.shellCollapse,
  resize: motionPreset.value.shellResize
}))
const pillTransition = computed(() => (motionReduced.value ? INSTANT_TRANSITION : motionPreset.value.pill))
const paneTransition = computed(() => (motionReduced.value ? INSTANT_TRANSITION : motionPreset.value.paneTransition))
const contentRevealTransition = computed(() => {
  if (motionReduced.value) return INSTANT_TRANSITION
  if (expanded.value) return motionPreset.value.contentRevealTransition
  if (motionMode.value === 'flicker') return { duration: 0.03, delay: 0, ease: 'none' }
  // 收起时正文与工具栏快速干净退场（强缓出前段迅速降透明），避免收缩外壳底边残留淡淡灰字与叠层。
  return {
    duration: Math.min(0.11, Math.max(0.07, (collapseMs.value / 1000) * 0.36)),
    delay: 0,
    ease: 'power2.out'
  }
})
const contentHiddenPose = computed(() => {
  const preset = motionPreset.value
  const pose: {
    opacity: number
    y: number
    scaleX: number
    scaleY: number
    filter?: string
  } = {
    opacity: 0,
    y: preset.contentOffsetY,
    scaleX: preset.contentScaleX,
    scaleY: preset.contentScaleY
  }
  if (preset.contentBlurPx > 0) pose.filter = `blur(${preset.contentBlurPx}px)`
  return pose
})
const paneInitial = computed(() => {
  if (motionReduced.value) return false
  const preset = motionPreset.value
  return {
    opacity: motionMode.value === 'flicker' ? 0.18 : 0,
    x: paneDir.value * preset.paneOffsetX,
    y: preset.paneOffsetY,
    scaleX: preset.paneScaleX,
    scaleY: preset.paneScaleY
  }
})
const capsuleTextTransition = computed(() => {
  if (motionReduced.value) return INSTANT_TRANSITION
  if (motionMode.value === 'flicker') return { duration: 0.035, delay: 0, ease: 'none' }
  // 收起时等顶部工具栏基本淡出后再浮现胶囊读数，避免两者同帧上下重叠。
  return expanded.value
    ? { duration: 0.08, ease: 'power3.out' }
    : {
        duration: 0.13,
        delay: Math.min(0.12, Math.max(0.08, (collapseMs.value / 1000) * 0.42)),
        ease: 'power3.out'
      }
})
const actionHoverPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.tileHover))
const actionTapPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.buttonTap))
const tileTapPose = computed(() => (motionReduced.value ? undefined : motionPreset.value.tileTap))
const materialAllowed = computed(() => materialRequested.value && !motionReduced.value && !plainMaterial.value)
const materialReady = ref(false)
watch([effectsActive, materialAllowed], ([active, allowed]) => {
  if (!allowed) { materialReady.value = false; glassAvailable.value = true }
  else if (active) materialReady.value = true
}, { immediate: true })
const scale = computed(() => appearance.value.scale / 100)
// 所有页面共用外壳宽度；统一对齐偶数整数像素（528px 留足 6 枚顶栏工具按钮与 6 枚导航按钮），杜绝高 DPI 与居中布局产生 0.5px 亚像素发虚。
const expandedWidth = computed(() => {
  const maxAvail = Math.max(280, Math.floor((availableWidth.value - 24) / 2) * 2)
  return Math.max(280, Math.min(roundEven(528 * scale.value), maxAvail))
})
/** 细线态外壳宽度：standard / liquid-glass 为 80px，其余器物主题为 min(134, 118×缩放)。5 套新主题走 134/118 分支。 */
const tuckedBaseWidths: Record<IslandVariant, number> = {
  standard: 80, telemetry: 118, mecha: 118, pixel: 118, blueprint: 118, neon: 118, 'liquid-glass': 80,
  // [theme:letterpress] begin
  letterpress: 118,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 118,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 118,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 118,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 118,
  // [theme:racing] end
}
const tuckedWidth = computed(() => {
  const base = tuckedBaseWidths[variant.value]
  return base === 80 ? 80 * scale.value : Math.min(134, base * scale.value)
})
function estimateBadgeWidth(text: string): number {
  let textPx = 0
  for (const ch of text) textPx += ch.charCodeAt(0) > 127 ? 11.5 : 6.8
  // 包含图标、左右内边距、描边以及徽标间距，防止重工/像素/蓝图主题下多徽标右侧被裁切。
  return Math.ceil(textPx + 34)
}

/** 计算居中收起态两翼不对称视觉居中补偿（保持偶数像素，防 0.5px 亚像素发虚）。 */
/** 居中收起态左翼视觉宽度（px），用于两翼不对称视觉居中补偿。 */
const leftWingWidths: Record<IslandVariant, number> = {
  standard: 0, telemetry: 12, mecha: 36, pixel: 36, blueprint: 42, neon: 42, 'liquid-glass': 0,
  // [theme:letterpress] begin
  letterpress: 36,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 36,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 36,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 36,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 42,
  // [theme:racing] end
}
const wingCompensation = computed(() => {
  const leftWingPx = leftWingWidths[variant.value]
  const ringPx = showOrcaAccountRing.value ? 26 : 0
  const badgesPx = capsuleBadges.value.reduce((acc, item) => acc + estimateBadgeWidth(item.text), 0)
  return computeAsymmetricCenterCompensation({
    anchor: notchAnchor.value,
    expanded: expanded.value,
    tucked: tucked.value,
    leftWingPx,
    rightWingPx: ringPx + badgesPx,
    maxCompensationPx: 14
  })
})

const visibleWidth = computed(() => {
  if (expanded.value) return expandedWidth.value - 24
  if (tucked.value) return tuckedWidth.value
  const orcaRingExtra = showOrcaAccountRing.value ? 28 * scale.value : 0
  const badgeExtra = showQuickOcr.value
    ? 128 * scale.value
    : showQuickCode.value
      ? 132 * scale.value
      : capsuleBadges.value.reduce((acc, item) => acc + estimateBadgeWidth(item.text) * scale.value, 0) + orcaRingExtra
  // 快捷操作条 5 个按钮 / Orca 双账号切号微卡的宽度下限。
  const menuFloor = quickMenuOpen.value ? 412 * scale.value : orcaAccountCardOpen.value ? 344 * scale.value : 0
  const centerExtra = wingCompensation.value.totalExtraWidthPx
  if (capsuleStatus.value.kind === 'question' && questionCapsulePrompt.value) {
    const variantExtra = variant.value === 'standard' ? 96 : variant.value === 'telemetry' ? 108 : 138
    const promptW = estimatePulseCapsuleWidth(questionCapsulePrompt.value.label, scale.value, variantExtra)
    const promptCap = Math.min(availableWidth.value - 24, expandedWidth.value - 24, Math.round(440 * scale.value))
    return ceilEven(Math.min(promptCap, Math.max(menuFloor, promptW)))
  }
  if (capsuleStatus.value.kind === 'pulse' && activePulseBanner.value) {
    const variantExtra = variant.value === 'standard' ? 84 : variant.value === 'telemetry' ? 96 : 126
    const pulseW = estimatePulseCapsuleWidth(activePulseBanner.value.summary, scale.value, variantExtra)
    const pulseCap = Math.min(availableWidth.value - 24, expandedWidth.value - 24, Math.round(436 * scale.value))
    return ceilEven(Math.min(pulseCap, Math.max(menuFloor, pulseW)))
  }
  if (capsuleStatus.value.kind === 'telemetry' && telemetryReadout.value) {
    const count = telemetryReadout.value.metricCount
    const table: Record<IslandVariant, [number, number][]> = {
      standard: [[140, 118], [188, 168], [240, 218], [296, 274]],
      telemetry: [[158, 136], [204, 184], [256, 234], [312, 290]],
      mecha: [[190, 168], [240, 220], [292, 270], [344, 322]],
      pixel: [[204, 182], [258, 238], [312, 290], [362, 340]],
      blueprint: [[196, 174], [248, 228], [300, 280], [350, 328]],
      neon: [[200, 178], [252, 232], [304, 284], [354, 332]],
      'liquid-glass': [[140, 118], [188, 168], [240, 218], [296, 274]],
      // [theme:letterpress] begin
      letterpress: [[196, 174], [248, 228], [300, 280], [350, 328]],
      // [theme:letterpress] end
      // [theme:clay] begin
      clay: [[204, 182], [258, 238], [312, 290], [362, 340]],
      // [theme:clay] end
      // [theme:cassette] begin
      cassette: [[204, 182], [258, 238], [312, 290], [362, 340]],
      // [theme:cassette] end
      // [theme:bamboo] begin
      bamboo: [[190, 168], [240, 220], [292, 270], [344, 322]],
      // [theme:bamboo] end
      // [theme:racing] begin
      racing: [[196, 174], [248, 228], [300, 280], [350, 328]],
      // [theme:racing] end
    }
    const [base, floor] = table[variant.value][Math.min(3, Math.max(0, count - 1))]
    const visualCount =
      Number(telemetryPrefs.value.telemetryCpu) +
      Number(telemetryPrefs.value.telemetryGpu) +
      Number(telemetryPrefs.value.telemetryMemory)
    const barUnit = count >= 4 ? 27 : 34
    const stylePerMetric = telemetryStyle.value === 'bar' ? barUnit : telemetryStyle.value === 'ring' ? 18 : telemetryStyle.value === 'pulse' ? 20 : 0
    const styleExtra = visualCount * stylePerMetric * scale.value
    // 4 项遥测叠加 Orca 与无线键鼠电量徽标时允许收起胶囊按内容平滑拓宽，避免右侧徽标溢出裁切。
    const capMax = Math.min(availableWidth.value - 24, Math.max(expandedWidth.value - 24, Math.round(700 * scale.value)))
    return ceilEven(Math.min(capMax, Math.max(floor, menuFloor, Math.round(base * scale.value + badgeExtra + styleExtra + centerExtra))))
  }
  const idle = capsuleStatus.value.kind === 'idle'
  let baseWidth = (idle ? 128 : 168) * scale.value
  if (variant.value === 'telemetry') baseWidth = (idle ? 148 : 186) * scale.value
  else if (variant.value === 'mecha' || variant.value === 'pixel') baseWidth = (idle ? 176 : 208) * scale.value
  else if (variant.value === 'blueprint' || variant.value === 'neon') baseWidth = (idle ? 184 : 216) * scale.value
  if (capsuleStatus.value.kind === 'feedback' && feedbackText.value) {
    // 按反馈文案估算胶囊宽度，让「已打开 XXX」在灵动岛内完整展示且不超出定帧窗口。
    let textPx = 0
    for (const ch of feedbackText.value) textPx += ch.charCodeAt(0) > 127 ? 13 : 7.8
    const variantExtra = variant.value === 'standard' ? 68 : variant.value === 'telemetry' ? 84 : 118
    const needed = Math.round((textPx + variantExtra) * scale.value)
    const feedbackCap = Math.min(availableWidth.value - 24, expandedWidth.value - 24, Math.round(388 * scale.value))
    baseWidth = Math.max(baseWidth, Math.min(feedbackCap, needed))
  }
  if (runTask.value.stage === 'running') {
    const runningFloor = (variant.value === 'standard' ? 276 : variant.value === 'telemetry' ? 294 : 332) * scale.value
    baseWidth = Math.max(baseWidth, runningFloor)
  }
  if (showPackStrip.value) {
    baseWidth = Math.max(baseWidth, 392 * scale.value)
  }
  const capMax = Math.min(availableWidth.value - 24, Math.max(expandedWidth.value - 24, Math.round(580 * scale.value)))
  return ceilEven(Math.min(capMax, Math.max(menuFloor, Math.round(baseWidth + badgeExtra + centerExtra))))
})
// 内容高度已经来自实际布局；再次乘缩放比例会让小尺寸裁切、大尺寸多出留白。
const lineHeights: Record<IslandVariant, number> = {
  standard: 5, telemetry: 7, mecha: 8, pixel: 9, blueprint: 8, neon: 6, 'liquid-glass': 5,
  // [theme:letterpress] begin
  letterpress: 7,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 6,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 8,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 6,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 6,
  // [theme:racing] end
}
const compactHeights: Record<IslandVariant, number> = {
  standard: 32, telemetry: 32, mecha: 34, pixel: 36, blueprint: 34, neon: 34, 'liquid-glass': 32,
  // [theme:letterpress] begin
  letterpress: 34,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 36,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 36,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 34,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 34,
  // [theme:racing] end
}
/** split 模式下展开态母舰顶栏紧凑高度（44/48px；叠加 8px 缝隙后卡片顶边恒为 52/56px 即 4 的倍数，在 100%–200% Windows DPI 下全整数物理像素对齐）。 */
const splitTopExpandedHeights: Record<IslandVariant, number> = {
  standard: 44, telemetry: 44, mecha: 48, pixel: 48, blueprint: 48, neon: 48, 'liquid-glass': 44,
  // [theme:letterpress] begin
  letterpress: 48,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 48,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 48,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 44,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 48,
  // [theme:racing] end
}
const maxExpandedHeight = computed(() => Math.max(220, window.screen.availHeight - 60))
const onClipboardList = computed(() =>
  !blockingApproval.value && !viewingOrcaActivity.value && !viewingMail.value && !ocrPanelOpen.value && page.value === 'clipboard' && !state.ui.detailId
)
const activeAttentionHeight = computed(() =>
  state.ui.wechatAttention && !blockingApproval.value ? attentionHeight.value : 0
)
const rawExpandedHeight = computed(() => {
  // pixel 主题 .island-content 自带 2px 边框 + 10px 内边距（纵向共 +24px），剪贴板固定 420px 时需计入防止底部翻页栏被裁切。
  const clipboardExtra = onClipboardList.value && variant.value === 'pixel' ? 24 : 0
  return (variant.value === 'blueprint' ? 58 : 48) +
    (blockingApproval.value ? 0 : chromeHeight.value) +
    activeAttentionHeight.value +
    (onClipboardList.value ? 420 + clipboardExtra : contentHeight.value)
})
const splitTopHeight = computed(() => {
  if (tucked.value) return Math.round(lineHeights[variant.value] * scale.value)
  if (expanded.value) {
    return blockingApproval.value ? roundEven(compactHeights[variant.value] * scale.value) : splitTopExpandedHeights[variant.value]
  }
  const quickMenuExtra = quickMenuOpen.value ? (showQuickAudioRow.value ? 76 : 42) : 0
  const orcaCardExtra = orcaAccountCardOpen.value && !quickMenuOpen.value ? (variant.value === 'pixel' ? 96 : 94) : 0
  return Math.round(compactHeights[variant.value] * scale.value) + quickMenuExtra + orcaCardExtra + (showPackStrip.value ? Math.round(32 * scale.value) : 0)
})
const splitCardWidth = computed(() => expandedWidth.value - 24)
const rawSplitCardHeight = computed(() => {
  const topPad = variant.value === 'pixel' ? 10 : 12
  // blueprint 底部需为尺寸标注线（h - 22）与收起拉条（h - 15）留足 32px，其余主题留 22px 保证拉条与剪贴板分页零重叠。
  const bottomPad = variant.value === 'blueprint' ? 32 : 22
  return topPad + bottomPad + activeAttentionHeight.value + (onClipboardList.value ? 420 : contentHeight.value)
})
const maxSplitCardHeight = computed(() =>
  Math.max(180, maxExpandedHeight.value - splitTopExpandedHeights[variant.value] - SPLIT_GAP)
)
const splitCardHeight = computed(() => Math.round(Math.min(rawSplitCardHeight.value, maxSplitCardHeight.value)))
const needsOuterScroll = computed(() =>
  expanded.value &&
  !geometryMoving.value &&
  !pageSwitching.value &&
  (isSplit.value ? rawSplitCardHeight.value > maxSplitCardHeight.value : rawExpandedHeight.value > maxExpandedHeight.value)
)
const visibleHeight = computed(() => {
  if (expanded.value) {
    return Math.min(rawExpandedHeight.value, maxExpandedHeight.value)
  }
  if (tucked.value) return lineHeights[variant.value] * scale.value
  const quickMenuExtra = quickMenuOpen.value ? (showQuickAudioRow.value ? 76 : 42) : 0
  const orcaCardExtra = orcaAccountCardOpen.value && !quickMenuOpen.value ? (variant.value === 'pixel' ? 96 : 94) : 0
  return compactHeights[variant.value] * scale.value + quickMenuExtra + orcaCardExtra + (showPackStrip.value ? Math.round(32 * scale.value) : 0)
})
const topShellHeight = computed(() => (isSplit.value ? splitTopHeight.value : visibleHeight.value))
const topExpandRatio = computed(() => {
  if (tucked.value) return 0
  return Math.max(0, Math.min(1, (topShellHeight.value - 34) / 86))
})
const topEarMetrics = computed(() => {
  if (isFloating.value) {
    return { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: cornerRadius.value }
  }
  return computeNotchEarMetrics(
    topShellHeight.value,
    variant.value,
    notchAnchor.value,
    topExpandRatio.value,
    tucked.value
  )
})
/** 外壳真实总宽：展开态全形态全锚点统一偶数像素对齐，杜绝 split 卡片或居中布局半像素发虚。 */
const topShellWidth = computed(() =>
  computeTopShellWidth({
    shape: islandShape.value,
    anchor: notchAnchor.value,
    expanded: expanded.value,
    visibleWidth: visibleWidth.value,
    earLeft: topEarMetrics.value.earLeft,
    earRight: topEarMetrics.value.earRight,
    availableWidth: availableWidth.value
  })
)
const totalVisibleHeight = computed(() => {
  if (!isSplit.value) return visibleHeight.value
  if (expanded.value) return splitTopHeight.value + SPLIT_GAP + splitCardHeight.value
  return splitTopHeight.value
})
/** 避让有效偏移量（逻辑像素）：仅在 avoidFullscreen 关闭且收起胶囊避让态生效。 */
const effectiveDodgeOffsetPx = computed(() => {
  if (state.ui.islandAppearance.avoidFullscreen || expanded.value || tucked.value) return 0
  if (dodgeState.value.mode === 'slide-away' || dodgeState.value.mode === 'passthrough') {
    return dodgeState.value.offsetPx
  }
  return 0
})
/** 避让兜底半透点击穿透视觉态（与 Rust set_ignore_cursor_events 同步）。 */
const dodgePassthrough = computed(() =>
  !state.ui.islandAppearance.avoidFullscreen &&
  !expanded.value &&
  !tucked.value &&
  dodgeState.value.passthrough
)
/** 液态玻璃背景帧空间切片：与原生窗口坐标系精准对齐，split 模式下顶栏与独立卡片各切对应位置，中间 8px 缝隙彻底镂空。 */
const liquidGlassFullSlice = computed(() => {
  const stageW = Math.max(1, viewportSize.value.width)
  const stageH = Math.max(1, viewportSize.value.height)
  const w = Math.min(stageW, topShellWidth.value)
  const h = Math.min(stageH, visibleHeight.value)
  const baseX = notchAnchor.value === 'left'
    ? 0
    : notchAnchor.value === 'right'
      ? Math.max(0, stageW - w)
      : Math.max(0, (stageW - w) / 2)
  const x = Math.max(0, Math.min(Math.max(0, stageW - w), baseX + dodgeVisualOffsetPx.value))
  const y = isDockedTop.value || suppressed.value ? 0 : 2
  return {
    x: x / stageW,
    y: y / stageH,
    w: w / stageW,
    h: h / stageH
  }
})
const liquidGlassSplitTopSlice = computed(() => {
  const stageW = Math.max(1, viewportSize.value.width)
  const stageH = Math.max(1, viewportSize.value.height)
  const w = Math.min(stageW, topShellWidth.value)
  const h = Math.min(stageH, splitTopHeight.value)
  const baseX = notchAnchor.value === 'left'
    ? 0
    : notchAnchor.value === 'right'
      ? Math.max(0, stageW - w)
      : Math.max(0, (stageW - w) / 2)
  const x = Math.max(0, Math.min(Math.max(0, stageW - w), baseX + dodgeVisualOffsetPx.value))
  return {
    x: x / stageW,
    y: 0,
    w: w / stageW,
    h: h / stageH
  }
})
const liquidGlassSplitCardSlice = computed(() => {
  const stageW = Math.max(1, viewportSize.value.width)
  const stageH = Math.max(1, viewportSize.value.height)
  const w = Math.min(stageW, splitCardWidth.value)
  const h = Math.min(stageH, splitCardHeight.value)
  const x = notchAnchor.value === 'left'
    ? 0
    : notchAnchor.value === 'right'
      ? Math.max(0, stageW - w)
      : Math.max(0, (stageW - w) / 2)
  const y = splitTopHeight.value + SPLIT_GAP
  return {
    x: x / stageW,
    y: Math.min(0.95, y / stageH),
    w: w / stageW,
    h: Math.min(1, h / stageH)
  }
})
/** 贴顶形态任务巡航光粒专用单路径轮廓，与 LiquidSkin / LiquidGlassBackdrop 共享耳翼张力确保零微差贴合。 */
const topOrbitPath = computed(() => {
  if (isFloating.value || !orbitActive.value) return ''
  return buildNotchPath({
    width: topShellWidth.value,
    height: topShellHeight.value,
    variant: variant.value,
    anchor: notchAnchor.value,
    expandRatio: topExpandRatio.value,
    line: tucked.value,
    earTension: resolveAutoEarTension({
      line: tucked.value,
      expanded: expanded.value,
      moving: geometryMoving.value || pageSwitching.value,
      expandRatio: topExpandRatio.value
    })
  }).strokePath
})
/** notch 模式下限定 GlassLight 严格对齐主体侧壁并渐隐顶部肩部带，彻底避免非圆角肩部漏光错位。 */
const notchGlassStyle = computed(() => {
  if (!isNotch.value) return undefined
  const { earLeft, earRight, earHeight } = topEarMetrics.value
  const fadeTop = Math.max(0, Math.round(earHeight))
  const fadeEnd = fadeTop + 8
  const mask = `linear-gradient(to bottom, transparent 0px, transparent ${fadeTop}px, #000 ${fadeEnd}px)`
  return {
    left: `${earLeft}px`,
    right: 'auto',
    // <canvas> 属于 HTML 替换元素，width: auto 会回退到内在位图宽（约 300px）而非拉伸，必须用显式 calc 铺满主体宽。
    width: `calc(100% - ${earLeft + earRight}px)`,
    maskImage: mask,
    WebkitMaskImage: mask
  }
})
/**
 * 悬浮形态下各变体传给 GlassLight / LiquidGlassBackdrop / CapsuleOrbitTrack 的圆角入参（px）。
 * 第 0 步底座：5 套新主题先沿用 standard 的取值（GlassLight 为 undefined，即沿用宿主实测圆角）；
 * 第 1 步各主题 worker 只改自己标记块内那一行。
 */
const glassLightRadius: Record<IslandVariant, number | undefined> = {
  standard: undefined, telemetry: undefined, mecha: 4, pixel: 4, blueprint: 2, neon: undefined, 'liquid-glass': undefined,
  // [theme:letterpress] begin
  letterpress: 3,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 16,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 5,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 3,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 2,
  // [theme:racing] end
}
const floatingShellRadius: Record<IslandVariant, number> = {
  standard: 18, telemetry: 12, mecha: 4, pixel: 4, blueprint: 2, neon: 20, 'liquid-glass': 18,
  // [theme:letterpress] begin
  letterpress: 3,
  // [theme:letterpress] end
  // [theme:clay] begin
  clay: 16,
  // [theme:clay] end
  // [theme:cassette] begin
  cassette: 5,
  // [theme:cassette] end
  // [theme:bamboo] begin
  bamboo: 3,
  // [theme:bamboo] end
  // [theme:racing] begin
  racing: 2,
  // [theme:racing] end
}

const cornerRadius = computed(() => {
  if (variant.value === 'mecha' || variant.value === 'pixel') return 4
  if (variant.value === 'blueprint') return 2
  // 第 0 步底座：5 套新主题的收起 / 展开圆角先取设计文档 x.8 节给出的单一数值（此时剪影仍同 standard）。
  // [theme:letterpress] begin
  // 活字铅印：收起 / 展开 / 细线一律 3px 小圆角（撕边由 SVG 承担，宿主只保留 3px 外包圆角）。
  if (variant.value === 'letterpress') return Math.min(3, visibleHeight.value / 2, visibleWidth.value / 2)
  // [theme:letterpress] end
  // [theme:clay] begin
  if (variant.value === 'clay') return Math.min(expanded.value ? 20 : 16, visibleHeight.value / 2, visibleWidth.value / 2)
  // [theme:clay] end
  // [theme:cassette] begin
  // 磁带随身听：收起 / 展开统一 5px 圆角（卡带仓门的硬朗小圆角）
  if (variant.value === 'cassette') return Math.min(5, visibleHeight.value / 2, visibleWidth.value / 2)
  // [theme:cassette] end
  // [theme:bamboo] begin
  // 竹简：卷轴圆头完全由 SVG 绘制，宿主保持 3px 外包矩形（不用 border-radius 贴合，避免上下直边被 HRGN 裁掉）。
  if (variant.value === 'bamboo') return 3
  // [theme:bamboo] end
  // [theme:racing] begin
  // 疾速赛车：悬浮剪影由 SVG 承担（前倾平行四边形），宿主圆角取 2px 硬角，避免圆角底板从斜边外露。
  if (variant.value === 'racing') return Math.min(2, visibleHeight.value / 2, visibleWidth.value / 2)
  // [theme:racing] end
  const base = expanded.value
    ? (telemetry.value ? 12 : variant.value === 'neon' ? 20 : 18)
    : tucked.value ? (telemetry.value ? 4 : 5) : quickMenuOpen.value ? 16 : (telemetry.value ? 10 : 24)
  return Math.min(base, visibleHeight.value / 2, visibleWidth.value / 2)
})

// [theme:cassette] begin
/** 带轴只在非 idle 态旋转：working 加速，question 慢转，idle / 收起态停转保持当前角度（零开销）。 */
const casReelFast = computed(() => capsuleStatus.value.kind === 'working')
const casReelSpinning = computed(() =>
  !motionReduced.value && (casReelFast.value || capsuleStatus.value.kind === 'question' || capsuleStatus.value.kind === 'pulse')
)
/** level-hot（卡带被拉断）：带轴停转并变红。 */
const casReelHot = computed(() => !!telemetryReadout.value?.segments.some(seg => seg.alertLevel === 'hot'))
/** 三位机械计数器：优先取任务进度百分比，其次取遥测段数（每段 12），缺省 000。 */
const casCounterDigits = computed<number[]>(() => {
  const progress = runTask.value.stage === 'running' ? runProgress.value : null
  const raw = progress !== null
    ? Math.floor(progress * 100)
    : telemetryReadout.value ? Math.min(999, telemetryReadout.value.segments.length * 12) : 0
  const n = Math.max(0, Math.min(999, Math.floor(raw)))
  return [Math.floor(n / 100) % 10, Math.floor(n / 10) % 10, n % 10]
})
// [theme:cassette] end
const expandedOuterWidth = computed(() => {
  if (isFloating.value) return expandedWidth.value
  const sampleH = isSplit.value ? splitTopExpandedHeights[variant.value] : 300
  const sampleRatio = isSplit.value ? Math.max(0, Math.min(1, (sampleH - 34) / 86)) : 1
  const maxEars = computeNotchEarMetrics(sampleH, variant.value, notchAnchor.value, sampleRatio, false)
  return Math.min(availableWidth.value, Math.ceil(expandedWidth.value + maxEars.earLeft + maxEars.earRight))
})
const bounds = computed(() => {
  if (isFloating.value) {
    return {
      width: Math.max(140, ceilEven(expanded.value ? expandedWidth.value : visibleWidth.value + (tucked.value ? 0 : 4))),
      // 展开态与收起态共用 2px 顶部边距，底部保留 14px 余量以容纳弹性微过冲，开合零上下跳动。
      height: Math.max(14, Math.ceil(visibleHeight.value) + (expanded.value ? 16 : tucked.value ? 0 : 4))
    }
  }
  const outerW = Math.max(topShellWidth.value, isSplit.value && expanded.value ? splitCardWidth.value : 0)
  return {
    width: Math.max(140, ceilEven(outerW + (tucked.value ? 0 : 4))),
    height: Math.max(14, Math.ceil(totalVisibleHeight.value) + (expanded.value ? 14 : tucked.value ? 0 : 4))
  }
})
// 覆盖剪贴板面板（420）+ 导航栏 + 微信提醒条与底部余量，日常开合与切页零 SetWindowPos 扩容。
const DESKTOP_MIN_STAGE_HEIGHT = 620
/** 开启方案 A 水平避让（avoidFullscreen === false）时，为收起态胶囊预留的透明滑行舞台最小偶数宽度。 */
const dodgeStageMinWidth = computed(() => {
  if (!isDesktop || state.ui.islandAppearance.avoidFullscreen || expanded.value || tucked.value) return 0
  return computeDodgeStageMinWidth({
    avoidFullscreen: false,
    capsuleWidth: topShellWidth.value,
    anchor: notchAnchor.value,
    availableWidth: availableWidth.value,
    maxStageWidth: 2400
  })
})
/** 计算桌面端稳态定帧窗口尺寸：按宽高双高水位稳定画布，并在开启鼠标避让时预留充足滑行通道，仅改 HRGN 不遮挡桌面。 */
function computeDesktopStageSize(
  target: { width: number; height: number },
  currentHeight = DESKTOP_MIN_STAGE_HEIGHT,
  currentWidth = 0
): { width: number; height: number } {
  const maxStageW = Math.max(140, Math.floor(Math.min(2400, availableWidth.value) / 2) * 2)
  const desiredW = Math.max(140, ceilEven(expandedOuterWidth.value), ceilEven(target.width), dodgeStageMinWidth.value)
  const width = Math.min(maxStageW, Math.max(ceilEven(currentWidth), desiredW))
  const maxStageH = Math.min(1180, Math.max(DESKTOP_MIN_STAGE_HEIGHT, Math.ceil(maxExpandedHeight.value + 16)))
  const desiredH = Math.max(DESKTOP_MIN_STAGE_HEIGHT, Math.ceil(target.height))
  const height = Math.min(maxStageH, Math.max(currentHeight, desiredH))
  return { width, height }
}
// 桌面端使用定帧稳定画布避免跨进程 resize/横移闪烁；浏览器样稿保持贴合内容尺寸。
const viewportSize = ref(isDesktop ? computeDesktopStageSize(bounds.value) : { ...bounds.value })
const viewportStyle = computed(() => ({
  width: `${viewportSize.value.width}px`, height: `${viewportSize.value.height}px`
}))
const rootStyle = computed(() => {
  const dodgeStyle = effectiveDodgeOffsetPx.value !== 0
    ? {
        transform: `translate3d(${effectiveDodgeOffsetPx.value}px, 0, 0)`,
        willChange: 'transform, opacity'
      }
    : dodgeVisualActive.value
      ? {
          transform: 'translate3d(0px, 0, 0)',
          willChange: 'transform, opacity'
        }
      : {}
  return {
    width: `${bounds.value.width}px`,
    height: `${bounds.value.height}px`,
    '--collapse-time': `${collapseMs.value}ms`,
    '--expand-time': `${expandMs.value}ms`,
    '--content-width': `${expandedWidth.value - 24}px`,
    '--capsule-height': `${compactHeights[variant.value] * scale.value}px`,
    '--ear-left': `${topEarMetrics.value.earLeft}px`,
    '--ear-right': `${topEarMetrics.value.earRight}px`,
    '--wing-pad-left': `${wingCompensation.value.padLeftPx}px`,
    '--wing-pad-right': `${wingCompensation.value.padRightPx}px`,
    '--split-gap': `${SPLIT_GAP}px`,
    '--split-card-height': `${splitCardHeight.value}px`,
    '--split-outer-width': `${Math.max(topShellWidth.value, expanded.value ? splitCardWidth.value : 0)}px`,
    '--page-index': Math.max(0, sections.findIndex(section => section.value === page.value)),
    '--section-count': sections.length,
    ...dodgeStyle
  }
})
const sections = [
  { value: 'applications', label: '应用', icon: 'grid' },
  { value: 'clipboard', label: '剪贴板', icon: 'clipboard' },
  { value: 'translation', label: '翻译', icon: 'translate' },
  { value: 'files', label: '文件中转', icon: 'folder' },
  { value: 'audio', label: '调音台', icon: 'volume' },
  { value: 'pack', label: '打包', icon: 'terminal' }
] as const
const pageSwitching = ref(false)
let pageSwitchTimer: ReturnType<typeof setTimeout> | undefined
const pageSwitchDuration = () => (
  motionMode.value === 'flicker'
    ? 60
    : motionMode.value === 'focus'
      ? 165
      : motionMode.value === 'sweep'
        ? 185
        : motionMode.value === 'bounce'
          ? 210
          : 170
)
function revealSelectedPage(): void {
  const nav = modeNav.value
  const selected = nav?.querySelector<HTMLElement>('button.selected')
  if (!nav || !selected) return
  if (selected.offsetLeft < nav.scrollLeft) nav.scrollLeft = selected.offsetLeft
  else if (selected.offsetLeft + selected.offsetWidth > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = selected.offsetLeft + selected.offsetWidth - nav.clientWidth
}
function syncSelectedIndicator(): void {
  void nextTick(revealSelectedPage)
}
watch([page, expanded, variant, viewingMail, viewingOrcaActivity], syncSelectedIndicator, { flush: 'post' })
watch(scale, syncSelectedIndicator, { flush: 'post' })
onMounted(syncSelectedIndicator)
let hoverTimer: ReturnType<typeof setTimeout> | undefined
let leaveTimer: ReturnType<typeof setTimeout> | undefined
let closeTimer: ReturnType<typeof setTimeout> | undefined
let manualCollapseUntil = 0
let closeCommitted = false
let reenterAfterClose = false
/** 标记本次展开后指针是否确实从灵动岛区域移出过，避免非悬停展开在岛内操作时被误自动收起。 */
let leftAfterExpand = false
/** 标记悬停触发的展开正处于 IPC 在途或首帧静默准备期，指针快速移开时直接撤销避免闪展黑影。 */
let hoverExpanding = false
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
let clockTimer: ReturnType<typeof setTimeout> | undefined
let feedbackTimer: ReturnType<typeof setTimeout> | undefined
let quickOcrTimer: ReturnType<typeof setTimeout> | undefined
let stopFeedback: (() => void) | undefined
let stopTelemetry: (() => void) | undefined
let stopPeripherals: (() => void) | undefined
let stopOrcaStatus: (() => void) | undefined
let stopOrcaPulse: (() => void) | undefined
let stopOrcaAccounts: (() => void) | undefined
let stopLiquidGlass: (() => void) | undefined
let stopWindowBlur: (() => void) | undefined
let stopOcrResult: (() => void) | undefined
let stopOcrError: (() => void) | undefined
let stopQuickImageOcr: (() => void) | undefined
let stopAudioDevices: (() => void) | undefined
const dismissHandle = ref<HTMLButtonElement | null>(null)
const ordinaryPaneEl = ref<HTMLElement | null>(null)
const dismissProxy = { y: 0, scaleY: 1 }
let dismissTween: gsap.core.Tween | null = null
let shellTween: gsap.core.Tween | gsap.core.Timeline | null = null
let splitCardTween: gsap.core.Tween | gsap.core.Timeline | null = null
let capsuleTween: gsap.core.Tween | null = null
let chromeTween: gsap.core.Tween | null = null
let contentTween: gsap.core.Tween | null = null
let paneTween: gsap.core.Tween | null = null
let navFlipTween: gsap.core.Timeline | null = null
let dismissCurrentY = 0
let suppressDismissClick = false
let dismissSession: {
  pointerId: number
  handle: HTMLButtonElement
  startX: number
  startY: number
  baseOffsetY: number
  moved: boolean
  samples: { y: number; ts: number }[]
  lastOffsetY: number
} | undefined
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
let visibilityIntent = Promise.resolve()
function formatTime(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}
function updateClock(): void {
  clearTimeout(clockTimer)
  clockText.value = formatTime()
  clockTimer = setTimeout(updateClock, 60000 - Date.now() % 60000 + 20)
}
type HostFeedbackPayload = string | { kind?: string; label?: string; tooltip?: string; urgent?: boolean }

function showFeedback(kind: string, customLabel?: string, customTooltip?: string, urgent = false): void {
  const isUrgent = urgent || kind === 'battery-low' || kind === 'battery-critical' || kind === 'gpu-overheat'
  if (tucked.value && !isUrgent) return
  if (!customLabel && !['copied', 'translated', 'translation-error'].includes(kind)) return
  clearTimeout(feedbackTimer)
  urgentFeedback.value = isUrgent && !expanded.value
  feedbackIsError.value =
    kind === 'translation-error' ||
    kind === 'task-error' ||
    kind === 'task-cancelled' ||
    kind === 'app-error' ||
    kind === 'battery-low' ||
    kind === 'battery-critical' ||
    kind === 'gpu-overheat'
  feedbackText.value = customLabel ?? (kind === 'copied' ? '已复制' : kind === 'translated' ? '翻译完成' : '翻译失败')
  feedbackTooltip.value = customTooltip ?? ''
  const duration = isUrgent ? 4200 : (kind.startsWith('task-') || kind === 'app-error' ? 3400 : 2400)
  feedbackTimer = setTimeout(() => {
    feedbackText.value = ''
    feedbackTooltip.value = ''
    feedbackIsError.value = false
    urgentFeedback.value = false
  }, duration)
}

function handleHostFeedback(payload: HostFeedbackPayload): void {
  if (typeof payload === 'string') {
    if (expanded.value) {
      const label = payload === 'copied' ? '已复制' : payload === 'translated' ? '翻译完成' : payload === 'translation-error' ? '翻译失败' : ''
      if (label) pushToast(label, payload === 'translation-error' ? 'error' : 'success')
    } else {
      showFeedback(payload)
    }
    return
  }
  if (!payload || typeof payload !== 'object') return
  const kind = payload.kind || 'copied'
  const isError = kind === 'translation-error' || kind === 'task-error' || kind === 'task-cancelled' || kind === 'app-error' || kind === 'battery-low' || kind === 'battery-critical' || kind === 'gpu-overheat'
  if (expanded.value && payload.label) {
    pushToast(payload.label, isError ? 'error' : 'success')
  } else {
    showFeedback(kind, payload.label, payload.tooltip, !!payload.urgent)
  }
}

// 灵动岛自治反馈分流：展开态直接展示在岛内底部轻提示条；收起态/细线态消费并转入胶囊原位反馈（细线态仅错误紧急短浮）。
let lastHandledToastId = 0
watch(
  () => state.toasts.map(item => item.id),
  () => {
    if (!isDesktop || expanded.value || !state.toasts.length) return
    const latest = state.toasts[state.toasts.length - 1]
    if (!latest || latest.id === lastHandledToastId) return
    lastHandledToastId = latest.id
    const kind = latest.kind === 'error' ? 'app-error' : latest.kind === 'success' ? 'copied' : 'app-launched'
    showFeedback(kind, latest.text, latest.text, latest.kind === 'error')
    state.toasts.splice(0, state.toasts.length)
  },
  { flush: 'sync' }
)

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
    fromInlineCard: quickMenuOpen.value || orcaAccountCardOpen.value,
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
    fromInlineCard: quickMenuOpen.value || orcaAccountCardOpen.value,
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
      fromInlineCard: quickMenuOpen.value || orcaAccountCardOpen.value,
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
      quickMenuOpen.value = false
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
      quickMenuOpen.value = false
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

/** 提取更紧凑易读的音频输出设备简称，供右键快捷条使用。 */
function compactAudioDeviceName(name: string): string {
  const match = /\(([^()]+)\)/.exec(name)
  if (match && match[1]) {
    const inner = match[1].trim()
    if (inner.length >= 2) return inner.length > 14 ? `${inner.slice(0, 13)}…` : inner
  }
  return name.length > 14 ? `${name.slice(0, 13)}…` : name
}

async function refreshQuickAudioDevices(): Promise<void> {
  if (!isDesktop) {
    if (!quickAudioDevices.value.length) {
      quickAudioDevices.value = mockDevices.map(item => ({ ...item }))
    }
    return
  }
  try {
    const snapshot = await invokeHost<{ devices: AudioDevice[] }>('list_audio_sessions')
    if (!disposed) quickAudioDevices.value = snapshot.devices ?? []
  } catch {
    if (!disposed) quickAudioDevices.value = []
  }
}

async function switchQuickAudioDevice(device: AudioDevice): Promise<void> {
  if (device.isDefault || switchingQuickDeviceId.value) return
  switchingQuickDeviceId.value = device.id
  try {
    if (!isDesktop) {
      quickAudioDevices.value = quickAudioDevices.value.map(item => ({
        ...item,
        isDefault: item.id === device.id
      }))
    } else {
      const snapshot = await invokeHost<{ devices: AudioDevice[] }>('set_default_audio_device', { deviceId: device.id })
      if (!disposed) quickAudioDevices.value = snapshot.devices ?? []
    }
    quickMenuOpen.value = false
    showFeedback('copied', `已切至 ${compactAudioDeviceName(device.name)}`, `默认音频输出设备已切换为：${device.name}`)
  } catch (error) {
    showFeedback('app-error', '切换设备失败', String(error))
  } finally {
    switchingQuickDeviceId.value = ''
  }
}

async function openPackConsoleFromCapsule(): Promise<void> {
  closeOcrPanel()
  mailSelected.value = false
  quickMenuOpen.value = false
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
  clearTimeout(feedbackTimer)
  feedbackText.value = ''
  quickOcrClip.value = payload
  scheduleQuickOcrExpire(15000)
}

async function triggerQuickImageOcr(): Promise<void> {
  const target = quickOcrClip.value
  clearQuickOcr()
  if (!target?.clipId) return
  mailSelected.value = false
  quickMenuOpen.value = false
  manualCollapseUntil = 0
  expand(true, true)
  await runClipboardOcr(target.clipId)
}

function toggleQuickMenu(): void {
  if (expanded.value || tucked.value || blockingApproval.value) return
  cancelHover()
  orcaAccountCardOpen.value = false
  quickMenuOpen.value = !quickMenuOpen.value
  if (quickMenuOpen.value) void refreshQuickAudioDevices()
}

async function runQuickAction(action: 'pause' | 'pin-open' | 'audio' | 'settings' | 'ocr'): Promise<void> {
  if (action === 'pause') {
    quickMenuOpen.value = false
    await setPaused(!state.ui.paused)
    showFeedback('copied', state.ui.paused ? '已暂停剪贴板' : '已恢复剪贴板')
  } else if (action === 'pin-open') {
    pinned.value = true
    // 保持 quickMenuOpen === true 进入 expand(true, true)，先锁定 directJumpHold 再统一清空浮卡。
    expand(true, true)
  } else if (action === 'audio') {
    // 先锁定 directJumpHold 直跳展开，再异步切换至音频页，避免收起回缩闪烁。
    expand(true, true)
    void selectPage('audio')
  } else if (action === 'ocr') {
    quickMenuOpen.value = false
    await startScreenOcr()
  } else {
    quickMenuOpen.value = false
    openSettings()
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
watch(() => props.previewFeedback, value => {
  if (isDesktop || !value) return
  clearTimeout(feedbackTimer)
  feedbackText.value = ''
  if (value.kind) showFeedback(value.kind)
})
watch(() => props.previewTelemetry, value => {
  if (!isDesktop) applyTelemetrySample(value ?? null)
}, { immediate: true })
function updateTheme(): void {
  dark.value = isDarkTheme()
  variant.value = resolveVariant()
}

watch(() => state.settings.theme, updateTheme)
watch(geometryMoving, () => queueGeometry(), { flush: 'post' })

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
  cancelExpandStaging()
  geometryShrinking = false
  closingFromExpanded.value = false
  activeMotionEnvelope = null
  // 若两阶段扩容被打断或定时器兜底触发，确保外壳尺寸与最新目标严丝合缝后再测量 HRGN。
  if ((wasStaging || (!shellTween && !splitCardTween)) && panel.value) {
    shellTween?.kill()
    shellTween = null
    splitCardTween?.kill()
    splitCardTween = null
    applyShellImmediate()
  }
  const hasStaleDismissOffset = Math.abs(dismissProxy.y) > 0.05 || Math.abs(dismissProxy.scaleY - 1) > 0.001
  if ((pendingDismissReset || (expanded.value && hasStaleDismissOffset)) && !dismissSession) {
    pendingDismissReset = false
    resetDismissStateAfterMotion()
  }
  if (expanded.value && !dismissSession) {
    // 动画结算兜底：确保展开稳态下卡片与内容容器完全退出 GPU 离屏合成层，保持像素级文字与图片锐利度。
    if (isSplit.value && !shellTween && !splitCardTween && cardShellEl.value) {
      clearRestingLayerProps(cardShellEl.value, 1)
    } else if (!isSplit.value && !shellTween && panel.value && Math.abs(dismissProxy.y) <= 0.05 && Math.abs(dismissProxy.scaleY - 1) <= 0.001) {
      clearRestingLayerProps(panel.value)
    }
    if (!contentTween && content.value) clearRestingLayerProps(content.value, 1)
    if (!chromeTween && chrome.value) clearRestingLayerProps(chrome.value, 1)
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
  directJumpActive = false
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
  const headroom = expanded.value && !pageSwitching.value ? motionPreset.value.bounceHeadroom : 0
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
  const durationMs = Math.max(
    expanded.value ? expandMs.value : collapseMs.value,
    pageSwitching.value ? pageSwitchDuration() : 0
  )
  geometryTimer = setTimeout(settleGeometry, durationMs + 180)
}

function onShellAnimationComplete(): void {
  if (geometryMoving.value && !dismissSession) settleGeometry()
}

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
  clearTimeout(geometryTimer)
  geometryTimer = undefined
  clearDismissVisual()
  shellTween?.kill()
  shellTween = null
  splitCardTween?.kill()
  splitCardTween = null
  chromeTween?.kill()
  contentTween?.kill()
  capsuleTween?.kill()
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
  applyShellImmediate()
  if (capsuleTextEl.value) {
    const hide = expanded.value && (isSplit.value ? !blockingApproval.value : !isNoticeStatus.value)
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
    measureContent()
    queueGeometry()
  })
}, { flush: 'post' })
function updateMotion(): void { reducedMotion.value = systemMotion.matches }

function cancelHover(): void { clearTimeout(hoverTimer) }

function cancelHoverClose(): void {
  clearTimeout(closeTimer)
  hoverClosing.value = false
}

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

function expand(value: boolean, focus = false): void {
  if (value) {
    const skipIntermediate = directJumpActive || shouldSkipIntermediateHide({
      targetExpanded: true,
      fromPulse: !!activePulseBanner.value,
      fromInlineCard: quickMenuOpen.value || orcaAccountCardOpen.value,
      hoverClosing: hoverClosing.value
    })
    directJumpActive = skipIntermediate
    if (skipIntermediate && !hostExpanded.value) {
      // 先激活乐观展开锁定，再清空脉冲/浮卡，杜绝宿主异步回执前跌回普通胶囊或细线态。
      directJumpHold.value = true
      clearTimeout(directJumpHoldTimer)
      directJumpHoldTimer = setTimeout(() => {
        directJumpHoldTimer = undefined
        directJumpHold.value = false
      }, 1200)
    }
    urgentFeedback.value = false
    orcaAccountCardOpen.value = false
    quickMenuOpen.value = false
    clearPulse()
    if (!hostExpanded.value && !mailSelected.value && !orcaActivityOpen.value && !questionCardOpen.value) mailSelected.value = newMail.value.length > 0
    closeCommitted = false
    reenterAfterClose = false
    leftAfterExpand = false
    cancelHoverClose()
  } else {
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
  visibilityIntent = visibilityIntent.catch(() => {}).then(async () => {
    if (disposed) return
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

function applyDismissVisual(offsetY: number, scaleY: number, dragging: boolean, ready: boolean): void {
  dismissProxy.y = offsetY
  dismissProxy.scaleY = scaleY
  syncDismissTransform()
  const surface = dismissSurfaceEl()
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
  stopDismissSpring()
  dismissCurrentY = 0
  dismissSession = undefined
  dismissProxy.y = 0
  dismissProxy.scaleY = 1
  if (!isSplit.value || expanded.value) {
    syncDismissTransform()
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
  stopDismissSpring()
  dismissCurrentY = 0
  dismissSession = undefined
  pendingDismissReset = false
  dismissProxy.y = 0
  dismissProxy.scaleY = 1
  if (!isSplit.value || expanded.value) {
    syncDismissTransform()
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
  stopDismissSpring()
  if (motionReduced.value || Math.abs(dismissCurrentY) < 0.05) {
    clearDismissVisual()
    return
  }
  const snapTransition = motionPreset.value.dismissSnap
  dismissTween = gsap.to(dismissProxy, {
    y: 0,
    scaleY: 1,
    duration: Math.max(0.001, snapTransition.duration),
    ease: snapTransition.ease,
    onUpdate: syncDismissTransform,
    onComplete: () => {
      dismissTween = null
      if (!disposed && !dismissSession) {
        dismissCurrentY = 0
        applyDismissVisual(0, 1, false, false)
      }
    }
  })
}

function collapseNow(clearPin = true, preserveDismissOffset = false): void {
  closeContextMenu()
  cancelAppDrag(true)
  closeAnyOpenThemedSelect(element.value)
  stopDismissSpring()
  dismissSession = undefined
  panel.value?.classList.remove('dismiss-dragging')
  cardShellEl.value?.classList.remove('dismiss-dragging')
  const handle = dismissHandle.value
  if (handle) {
    handle.classList.remove('dragging')
    handle.classList.remove('ready')
  }
  if (preserveDismissOffset && Math.abs(dismissProxy.y) > 0.05) {
    // 保留拉条当前上推偏移，交由收起补间自然衔接并推迟到 settleGeometry 复位，消除松手瞬弹回 0。
    pendingDismissReset = true
  } else if (Math.abs(dismissProxy.y) > 0.05 || Math.abs(dismissProxy.scaleY - 1) > 0.001) {
    clearDismissVisual()
  } else {
    dismissCurrentY = 0
    pendingDismissReset = true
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
  cancelAppDrag(true)
  cancelTabHover()
  closeAnyOpenThemedSelect(element.value)
  if (quickMenuOpen.value) quickMenuOpen.value = false
  if (orcaAccountCardOpen.value) orcaAccountCardOpen.value = false
  const allowed = shouldAutoCollapseOnWindowBlur({
    expanded: expanded.value,
    pinned: pinned.value,
    hasApproval: !!blockingApproval.value,
    shelfBusy: shelf.busy,
    receivingFiles: receivingFiles.value,
    composing: composing.value,
    translationLoading: state.translation.status === 'loading' || (ocrPanelOpen.value && state.ocr.status === 'loading'),
    previewKeepOpen: !isDesktop && !!props.previewKeepOpen
  })
  if (!allowed) return
  collapseNow(false)
}

function handlePreviewOutsidePointerDown(event: PointerEvent): void {
  if (isDesktop || !expanded.value) return
  const target = event.target instanceof Element ? event.target : null
  if (!target) return
  if (target.closest('.island-hit-area, .themed-select-menu, .preview-tools, .preview-lab, dialog')) return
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
  closeContextMenu()
  cancelAppDrag(true)
  const handle = event.currentTarget as HTMLButtonElement | null
  if (!handle) return
  const liveOffset = dismissProxy.y
  dismissCurrentY = liveOffset
  stopDismissSpring()
  pressed.value = true
  cancelHover()
  clearTimeout(leaveTimer)
  cancelHoverClose()
  suppressDismissClick = false
  const ts = event.timeStamp || performance.now()
  dismissSession = {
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
  const session = dismissSession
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
  const session = dismissSession
  if (!session || event.pointerId !== session.pointerId) return
  dismissSession = undefined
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
    quickMenuOpen.value = false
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
  if (!hostExpanded.value || hoverClosing.value || editing()) return
  if (state.ui.islandReducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    expand(false)
    return
  }

  // 先收起视觉外壳。鼠标有机会在实际关闭（会取消翻译）之前反向展开。
  hoverClosing.value = true
  closeTimer = setTimeout(() => {
    if (!hoverClosing.value) return
    if (hovering.value || editing()) cancelHoverClose()
    else expand(false)
  }, collapseMs.value + 34)
}

/** 聪明防误触（Hover Intent）：高速甩过顶边时重置计时，停住满延时后稳定展开。 */
let lastPointerSample: { x: number; y: number; ts: number } | null = null
function trackPointerSpeed(event: PointerEvent): void {
  // 指针移动且未按住主按键时自愈清理可能残留的 windowDragging，杜绝 WebView2 焦点抖动永久锁死方案 A 避让。
  if (windowDragging.value && !(event.buttons & 1)) {
    windowDragging.value = false
    pressed.value = false
  }
  const vpRect = viewport.value?.getBoundingClientRect()
  if (vpRect) {
    lastDomPointer = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
  }
  const now = performance.now()
  if (lastPointerSample) {
    const dt = Math.max(8, now - lastPointerSample.ts)
    const dist = Math.hypot(event.clientX - lastPointerSample.x, event.clientY - lastPointerSample.y)
    const velocity = dist / dt
    const threshold = tucked.value ? 0.45 : 0.9
    // 仅在移动期间顺延倒计时；细线模式下光标路过时不立即触发，停稳后必定按时展开
    if (velocity > threshold && hovering.value && !hostExpanded.value && !quickMenuOpen.value && !orcaAccountCardOpen.value && !hoveringQuickAction.value) {
      cancelHover()
      scheduleHoverOpen()
    }
  }
  lastPointerSample = { x: event.clientX, y: event.clientY, ts: now }
  emitLiquidGlassRipple(event, 0.42, 95)
}

function scheduleHoverOpen(): void {
  if (quickMenuOpen.value || orcaAccountCardOpen.value || hoveringQuickAction.value || activePulseBanner.value || questionCapsulePrompt.value || performance.now() < manualCollapseUntil) return
  if (!shouldAllowHoverExpand({
    avoidFullscreen: state.ui.islandAppearance.avoidFullscreen,
    expanded: expanded.value,
    tucked: tucked.value,
    isDesktop,
    dodgeMode: dodgeState.value.mode,
    domApproach: lastDomApproach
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
      dodgeMode: dodgeState.value.mode,
      domApproach: lastDomApproach
    })) return
    if (!pressed.value && !quickMenuOpen.value && !orcaAccountCardOpen.value && !hoveringQuickAction.value && !activePulseBanner.value && !questionCapsulePrompt.value && performance.now() >= manualCollapseUntil) {
      hoverExpanding = true
      expand(true)
    }
  }, delayMs)
}

function enter(event?: MouseEvent): void {
  const avoidOff = !state.ui.islandAppearance.avoidFullscreen
  if (avoidOff && !expanded.value && !tucked.value) {
    // 避让态下立即阻断悬停展开
    if (dodgeState.value.mode === 'slide-away' || dodgeState.value.mode === 'passthrough') {
      hovering.value = false
      cancelHover()
      return
    }
    const vpRect = viewport.value?.getBoundingClientRect()
    if (event && vpRect) {
      const enterPoint: LogicalPoint = { x: event.clientX - vpRect.left, y: event.clientY - vpRect.top }
      lastDomApproach = classifyDomApproach(lastDomPointer, enterPoint, capsuleBaseRect.value)
      lastDomPointer = enterPoint
    } else {
      lastDomApproach = 'none'
    }
  } else {
    lastDomApproach = 'bottom'
  }
  hovering.value = true
  leftAfterExpand = false
  availableWidth.value = window.screen.availWidth
  cancelHover()
  clearTimeout(leaveTimer)
  pausePulseCountdown(true)
  if (blockingApproval.value) return
  if (closeCommitted) {
    // 提交关闭后已经无法撤回，请等宿主确认再按正常悬停处理。
    reenterAfterClose = true
    return
  }
  if (hoverClosing.value) cancelHoverClose()
  if (!hostExpanded.value && !quickMenuOpen.value && !orcaAccountCardOpen.value && !hoveringQuickAction.value && !activePulseBanner.value && !questionCapsulePrompt.value) scheduleHoverOpen()
}

function onMouseLeave(): void {
  lastDomPointer = null
  lastDomApproach = 'none'
  pausePulseCountdown(false)
  cancelTabHover()
  cancelOrcaRingHover()
  if (hostExpanded.value || hoverExpanding) leftAfterExpand = true
  // 悬停展开尚在 IPC 途中或静默准备阶段，指针已快速移开则立即撤回，杜绝展开黑影一闪而过。
  if (hoverExpanding && (!hostExpanded.value || expandStaging)) {
    hoverExpanding = false
    hovering.value = false
    cancelHover()
    clearTimeout(leaveTimer)
    cancelExpandStaging()
    expand(false)
    return
  }
  leave()
}

function editing(): boolean {
  if (blockingApproval.value || keepTaskOpen.value || pinned.value || appDrag.value.active || contextMenu.value.open || !!switchingOrcaAccountId.value) return true
  if (hasOpenThemedSelect(element.value)) return true
  if (!isDesktop && props.previewKeepOpen) return true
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
    if (disposed || !expanded.value) return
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
  lastDomPointer = null
  lastDomApproach = 'none'
  cancelHover()
  clearTimeout(leaveTimer)
  leaveTimer = setTimeout(() => {
    if (!hovering.value && quickMenuOpen.value) quickMenuOpen.value = false
    // 正在执行无头切号期间保留账号浮卡，避免移开鼠标 450ms 后在切号结果返回前被提前关闭。
    if (!hovering.value && orcaAccountCardOpen.value && !switchingOrcaAccountId.value) orcaAccountCardOpen.value = false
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

watch(hostExpanded, value => {
  lastDomPointer = null
  lastDomApproach = 'none'
  const shouldReopen = !value && hovering.value && reenterAfterClose
  clearDirectJumpHold()
  closeCommitted = false
  reenterAfterClose = false
  cancelHoverClose()
  if (value) {
    // 悬停展开的宿主广播返回时，若指针已提前移开，直接静默撤回而不展示空壳动画。
    if (hoverExpanding && !hovering.value) {
      hoverExpanding = false
      cancelExpandStaging()
      expand(false)
    }
    return
  }
  hoverExpanding = false
  leftAfterExpand = false
  closeContextMenu()
  cancelAppDrag(true)
  closeAnyOpenThemedSelect(element.value)
  if (geometryMoving.value || closingFromExpanded.value) {
    // 收缩补间进行中禁止用 clearDismissVisual() 覆写 transform，避免砸断 split 卡片退场；
    // 同样推迟卸载邮件/动态页直到收起完成，杜绝首帧白屏抽空。
    pendingDismissReset = true
    if (mailSelected.value) pendingMailClose = true
    if (orcaActivityOpen.value) pendingOrcaActivityClose = true
  } else {
    clearDismissVisual()
    mailSelected.value = false
    orcaActivityOpen.value = false
  }
  cancelHover()
  clearTimeout(leaveTimer)
  composing.value = false
  pressed.value = false
  if (shouldReopen && !quickMenuOpen.value && !hoveringQuickAction.value) {
    hoverExpanding = true
    expand(true)
  }
})

watch(page, (nextPage, prevPage) => {
  closeContextMenu()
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

watch(page, (nextPage, prevPage) => {
  measureContent()
  paneTween?.kill()
  paneTween = null
  if (!expanded.value || blockingApproval.value || viewingOrcaActivity.value || ocrPanelOpen.value || viewingMail.value) return
  if (!prevPage || nextPage === prevPage || motionReduced.value || !paneInitial.value) return
  const target = ordinaryPaneEl.value?.firstElementChild as HTMLElement | null
  if (!target) return
  paneTween = gsap.fromTo(
    target,
    paneInitial.value,
    {
      opacity: 1,
      x: 0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      duration: Math.max(0.001, Math.min(0.18, paneTransition.value.duration)),
      ease: paneTransition.value.ease,
      clearProps: 'transform,opacity',
      onComplete: () => {
        paneTween = null
        measureContent()
      }
    }
  )
}, { flush: 'post' })
watch(() => props.previewKeepOpen, value => { if (!value && !hovering.value) leave() })
watch(() => state.ui.islandAnchor, () => {
  cancelExpandStaging()
  clearTimeout(geometryTimer)
  geometryTimer = undefined
  shellTween?.kill()
  shellTween = null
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
  applyShellImmediate()
  if (isDesktop) {
    viewportSize.value = computeDesktopStageSize(bounds.value, viewportSize.value.height, 0)
    void nextTick(queueGeometry)
  } else {
    viewportSize.value = { ...bounds.value }
    windowDrag.reset()
  }
}, { flush: 'post' })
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
    pendingDismissReset = true
  } else {
    clearDismissVisual()
    cancelHoverClose()
  }
  clearQuickOcr()
  cancelHover()
  clearTimeout(leaveTimer)
  if (!urgentFeedback.value) {
    clearTimeout(feedbackTimer)
    feedbackText.value = ''
    feedbackTooltip.value = ''
    feedbackIsError.value = false
  }
  receivingFiles.value = false
  hovering.value = false
  pausePulseCountdown(false)
  pressed.value = false
  composing.value = false
  reenterAfterClose = false
  orcaAccountCardOpen.value = false
  quickMenuOpen.value = false
})

async function selectPage(value: typeof page.value): Promise<void> {
  mailSelected.value = false
  orcaActivityOpen.value = false
  closeOcrPanel()
  await selectIslandPage(value, !document.hasFocus())
}

async function openWechat(): Promise<void> {
  if (!isDesktop) { pushToast('浏览器样稿不打开微信', 'info'); return }
  try { await invokeHost('open_existing_wechat') }
  catch (error) { pushToast(String(error), 'error') }
}

async function openSeparateTranslation(): Promise<void> {
  if (!isDesktop) { pushToast('独立窗口请在桌面版中使用', 'info'); return }
  try { await invokeHost('open_translation_window') }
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

/* ==================== 展开态自绘右键菜单（HRGN 边界内 Clamp & Flip） ==================== */
const contextMenuEl = ref<HTMLElement | null>(null)
const contextMenu = ref<{
  open: boolean
  mode: 'general' | 'app'
  host: 'panel' | 'card' | 'top'
  appId: string | null
  anchorX: number
  anchorY: number
  left: number
  top: number
  maxWidth: number
  maxHeight: number
}>({
  open: false,
  mode: 'general',
  host: 'panel',
  appId: null,
  anchorX: 0,
  anchorY: 0,
  left: 8,
  top: 8,
  maxWidth: 220,
  maxHeight: 240
})
const contextMenuApp = computed(() =>
  contextMenu.value.appId ? state.apps.find(item => item.id === contextMenu.value.appId) ?? null : null
)
const contextMenuCategories = computed(() => [
  ...state.categories.filter(cat => cat.id !== 'all'),
  { id: 'all', name: '未分类' }
])
let refreshingIsland = false

function normalizedAppCategoryId(app: { categoryId: string }): string {
  return state.categories.some(cat => cat.id !== 'all' && cat.id === app.categoryId)
    ? app.categoryId
    : 'all'
}

function closeContextMenu(): void {
  if (!contextMenu.value.open) return
  contextMenu.value.open = false
  contextMenu.value.appId = null
  // 与 handleThemedSelectClosed 对齐：关闭菜单后若指针此前已离开展开面板，按需补触发收起。
  void nextTick(() => {
    if (disposed || !expanded.value) return
    if (element.value?.matches(':hover')) {
      hovering.value = true
      clearTimeout(leaveTimer)
    } else if (leftAfterExpand && !editing()) {
      leave()
    }
  })
}

function contextMenuHostEl(host: 'panel' | 'card' | 'top'): HTMLElement | null {
  if (host === 'top') return topShellEl.value
  if (host === 'card') return cardShellEl.value
  return panel.value
}

function contextMenuSafePadding(host: 'panel' | 'card' | 'top') {
  const earL = (isNotch.value || (isSplit.value && host === 'top')) ? Math.ceil(topEarMetrics.value.earLeft) : 0
  const earR = (isNotch.value || (isSplit.value && host === 'top')) ? Math.ceil(topEarMetrics.value.earRight) : 0
  if (host === 'top') {
    return {
      top: 4,
      right: earR + 8,
      bottom: 4,
      left: earL + 8
    }
  }
  return {
    top: host === 'panel' ? 6 : 8,
    right: earR + 8,
    bottom: 22,
    left: earL + 8
  }
}

function repositionContextMenu(): void {
  if (!contextMenu.value.open) return
  const panelEl = panel.value
  const hostEl = contextMenuHostEl(contextMenu.value.host)
  if (!panelEl || !hostEl) return
  const panelRect = panelEl.getBoundingClientRect()
  const hostRect = hostEl.getBoundingClientRect()
  if (hostRect.width <= 0 || hostRect.height <= 0) return
  const estimated = estimateContextMenuSize(contextMenu.value.mode, contextMenu.value.host)
  const measuredW = contextMenuEl.value?.offsetWidth || estimated.width
  const measuredH = contextMenuEl.value?.offsetHeight || estimated.height
  const pos = computeContextMenuPosition({
    anchorX: contextMenu.value.anchorX,
    anchorY: contextMenu.value.anchorY,
    containerWidth: hostRect.width,
    containerHeight: hostRect.height,
    menuWidth: measuredW,
    menuHeight: measuredH,
    padding: contextMenuSafePadding(contextMenu.value.host)
  })
  contextMenu.value.left = Math.round((hostRect.left - panelRect.left) + pos.left)
  contextMenu.value.top = Math.round((hostRect.top - panelRect.top) + pos.top)
  contextMenu.value.maxWidth = pos.maxWidth
  contextMenu.value.maxHeight = pos.maxHeight
}

function onIslandContextMenu(event: MouseEvent): void {
  // 仅在灵动岛展开态接管右键菜单；收起态胶囊沿用原快捷操作条。
  if (!expanded.value) return
  // 拖拽进行中点右键：立即取消拖拽并拦截原生菜单，绝不误提交排序或弹出干扰菜单。
  if (appDrag.value.active || appDrag.value.tracking) {
    event.preventDefault()
    event.stopPropagation()
    cancelAppDrag(true)
    return
  }
  // 输入框豁免：可编辑控件放行原生右键菜单（复制/粘贴/剪切）。
  if (isEditableContextTarget(event.target)) {
    closeContextMenu()
    return
  }
  event.preventDefault()
  event.stopPropagation()

  const panelEl = panel.value
  if (!panelEl) return

  // 按三形态 HRGN 精确选择挂载与定位容器：
  // - floating / notch 一体形态：整块 panel 同属一块连续 HRGN，顶栏与正文均就地弹出；
  // - split 贴顶分层形态：顶栏锚定在 topShellEl 内弹紧凑刷新菜单，下方卡片锚定在 cardShellEl 内，绝不跨 8px 缝隙跳变。
  let host: 'panel' | 'card' | 'top' = 'panel'
  const targetNode = event.target instanceof Node ? event.target : null
  if (isSplit.value) {
    if (targetNode && topShellEl.value?.contains(targetNode)) {
      host = 'top'
    } else if (targetNode && cardShellEl.value?.contains(targetNode)) {
      host = 'card'
    } else {
      // 透明桥接缝隙仅屏蔽原生菜单，不跨区弹窗。
      closeContextMenu()
      return
    }
  }

  const hostEl = contextMenuHostEl(host)
  if (!hostEl) return
  const panelRect = panelEl.getBoundingClientRect()
  const hostRect = hostEl.getBoundingClientRect()
  const anchorX = event.clientX - hostRect.left
  const anchorY = event.clientY - hostRect.top

  const onAppsPage = host !== 'top' && page.value === 'applications' && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !blockingApproval.value
  const tileEl = onAppsPage && event.target instanceof Element
    ? event.target.closest<HTMLElement>('.app-tile[data-app-id]')
    : null
  const appId = tileEl?.dataset.appId ?? null
  const targetApp = appId ? state.apps.find(item => item.id === appId) ?? null : null
  const mode: 'general' | 'app' = targetApp ? 'app' : 'general'

  const estimated = estimateContextMenuSize(mode, host)
  const pos = computeContextMenuPosition({
    anchorX,
    anchorY,
    containerWidth: hostRect.width,
    containerHeight: hostRect.height,
    menuWidth: estimated.width,
    menuHeight: estimated.height,
    padding: contextMenuSafePadding(host)
  })
  contextMenu.value = {
    open: true,
    mode,
    host,
    appId: targetApp?.id ?? null,
    anchorX,
    anchorY,
    left: Math.round((hostRect.left - panelRect.left) + pos.left),
    top: Math.round((hostRect.top - panelRect.top) + pos.top),
    maxWidth: pos.maxWidth,
    maxHeight: pos.maxHeight
  }
  void nextTick(repositionContextMenu)
}

function handleContextOutsidePointerDown(event: PointerEvent): void {
  if (!contextMenu.value.open) return
  const target = event.target instanceof Node ? event.target : null
  if (target && contextMenuEl.value?.contains(target)) return
  closeContextMenu()
}

function handleContextEscapeKey(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (appDrag.value.active) {
    event.preventDefault()
    event.stopPropagation()
    cancelAppDrag(true)
    return
  }
  if (!contextMenu.value.open) return
  event.preventDefault()
  event.stopPropagation()
  closeContextMenu()
}

function handleGlobalScrollCloseMenu(event: Event): void {
  if (!contextMenu.value.open) return
  const target = event.target instanceof Node ? event.target : null
  if (target && contextMenuEl.value?.contains(target)) return
  closeContextMenu()
}

function handleNativeWindowBlur(): void {
  closeContextMenu()
  cancelAppDrag(true)
}

async function toggleKeepCapsuleVisible(): Promise<void> {
  if (togglingKeepCapsule.value) return
  togglingKeepCapsule.value = true
  const next = !keepCapsuleVisible.value
  try {
    const ok = await setKeepCapsuleVisible(next)
    if (!ok || disposed) return
    const msg = next ? '已开启胶囊常驻' : '已恢复自动隐藏细线'
    // 严格在灵动岛内联反馈（展开态底部轻提示条 / 收起态胶囊原位提示），绝不弹出独立 Toast 窗口。
    if (expanded.value) {
      pushToast(msg, 'success')
    } else {
      showFeedback('copied', msg)
    }
  } finally {
    togglingKeepCapsule.value = false
  }
}

async function handleContextToggleKeepCapsule(): Promise<void> {
  closeContextMenu()
  await toggleKeepCapsuleVisible()
}

async function handleContextRefresh(): Promise<void> {
  closeContextMenu()
  if (refreshingIsland) return
  refreshingIsland = true
  try {
    await Promise.allSettled([
      bootstrap(true),
      refreshShelf(),
      refreshQuickAudioDevices(),
      isDesktop
        ? invokeHost<PeripheralBatterySnapshot>('peripheral_batteries').then(snap => {
            if (!disposed) peripheralDevices.value = snap.devices
          })
        : Promise.resolve(),
      isDesktop
        ? invokeHost<OrcaStatusSnapshot>('orca_status').then(snap => {
            if (!disposed) orcaStatus.value = snap
          })
        : Promise.resolve()
    ])
    if (!disposed) pushToast('已刷新', 'success')
  } finally {
    refreshingIsland = false
  }
}

async function handleContextSetCategory(categoryId: string): Promise<void> {
  const app = contextMenuApp.value
  closeContextMenu()
  if (!app) return
  const catName = contextMenuCategories.value.find(c => c.id === categoryId)?.name ?? '未分类'
  if (normalizedAppCategoryId(app) === categoryId) {
    pushToast(`已在「${catName}」分类`, 'info')
    return
  }
  const ok = await setAppCategory(app.id, categoryId)
  if (ok && !disposed) {
    pushToast(`已移至「${catName}」`, 'success')
  }
}

async function handleContextHideApp(): Promise<void> {
  const app = contextMenuApp.value
  closeContextMenu()
  if (!app) return
  const ok = await toggleAppHidden(app.id)
  if (ok && !disposed) {
    pushToast(`已隐藏「${app.name}」，可在「设置 → 应用管理」恢复`, 'info')
  }
}

watch(expanded, value => {
  if (!value) {
    closeContextMenu()
    cancelAppDrag(true)
  }
})
watch(() => state.ui.activeCategoryId, () => {
  closeContextMenu()
  cancelAppDrag(true)
})
watch(appSearch, () => {
  closeContextMenu()
  cancelAppDrag(true)
})
watch([islandShape, () => state.ui.islandAnchor, blockingApproval, viewingMail, viewingOrcaActivity, ocrPanelOpen], () => {
  closeContextMenu()
  cancelAppDrag(true)
})

/* ==================== 启动台应用 Pointer 拖拽排序（6px 防误触 + 稳态防模糊） ==================== */
const canDragApps = computed(() =>
  expanded.value &&
  page.value === 'applications' &&
  !viewingMail.value &&
  !viewingOrcaActivity.value &&
  !ocrPanelOpen.value &&
  !blockingApproval.value &&
  !appSearch.value.trim() &&
  filteredApps.value.length > 1
)
const appDrag = ref<{
  tracking: boolean
  active: boolean
  pointerId: number
  appId: string
  appName: string
  appTarget: string
  appColor: string
  appInitials: string
  startX: number
  startY: number
  ghostX: number
  ghostY: number
  overId: string | null
  overEdge: 'before' | 'after' | null
}>({
  tracking: false,
  active: false,
  pointerId: -1,
  appId: '',
  appName: '',
  appTarget: '',
  appColor: '',
  appInitials: '',
  startX: 0,
  startY: 0,
  ghostX: 0,
  ghostY: 0,
  overId: null,
  overEdge: null
})
let suppressAppClickUntil = 0
let appReorderSaving = false
let appDragSettleTimer: ReturnType<typeof setTimeout> | undefined
let appDragCaptureEl: HTMLElement | null = null
let appDragCapturePointerId = -1

function clearAllAppTileRestingLayers(): void {
  const grid = appGridEl.value
  if (!grid) return
  const tiles = Array.from(grid.querySelectorAll<HTMLElement>('.app-tile'))
  if (!tiles.length) return
  gsap.killTweensOf(tiles)
  gsap.set(tiles, { clearProps: CLEAR_RESTING_LAYER_PROPS })
}

function releaseAppDragCapture(): void {
  const el = appDragCaptureEl
  const pid = appDragCapturePointerId
  appDragCaptureEl = null
  appDragCapturePointerId = -1
  if (el && pid >= 0) {
    try {
      if (el.hasPointerCapture(pid)) el.releasePointerCapture(pid)
    } catch {
      // 元素卸载或指针已释放时静默忽略
    }
  }
}

function detachAppDragListeners(): void {
  window.removeEventListener('pointermove', onAppDragPointerMove)
  window.removeEventListener('pointerup', onAppDragPointerUp)
  window.removeEventListener('pointercancel', onAppDragPointerCancel)
  releaseAppDragCapture()
}

function resetAppDragState(): void {
  appDrag.value.tracking = false
  appDrag.value.active = false
  appDrag.value.pointerId = -1
  appDrag.value.appId = ''
  appDrag.value.appName = ''
  appDrag.value.appTarget = ''
  appDrag.value.appColor = ''
  appDrag.value.appInitials = ''
  appDrag.value.overId = null
  appDrag.value.overEdge = null
}

function cancelAppDrag(clearLayers = false): void {
  const wasActive = appDrag.value.active
  if (appDrag.value.tracking) {
    detachAppDragListeners()
    resetAppDragState()
  }
  if (wasActive || clearLayers) {
    void nextTick(clearAllAppTileRestingLayers)
  }
}

function hitTestAppTile(clientX: number, clientY: number): string | null {
  const grid = appGridEl.value
  if (!grid) return null
  const gridRect = grid.getBoundingClientRect()
  if (
    clientX < gridRect.left - 18 ||
    clientX > gridRect.right + 18 ||
    clientY < gridRect.top - 18 ||
    clientY > gridRect.bottom + 18
  ) {
    return null
  }
  const tiles = Array.from(grid.querySelectorAll<HTMLElement>('.app-tile[data-app-id]'))
  let nearestId: string | null = null
  let nearestDist = Number.POSITIVE_INFINITY
  for (const tile of tiles) {
    const id = tile.dataset.appId
    if (!id) continue
    const r = tile.getBoundingClientRect()
    if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 4 && clientY <= r.bottom + 4) {
      return id
    }
    const cx = (r.left + r.right) / 2
    const cy = (r.top + r.bottom) / 2
    const d = Math.hypot(clientX - cx, clientY - cy)
    if (d < nearestDist) {
      nearestDist = d
      nearestId = id
    }
  }
  return nearestDist <= 46 ? nearestId : null
}

function onAppTilePointerDown(event: PointerEvent, app: HubApp): void {
  if (event.button !== 0 || !event.isPrimary) return
  if (!canDragApps.value || appReorderSaving) return
  closeContextMenu()
  detachAppDragListeners()
  const tileEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  if (tileEl) {
    try {
      tileEl.setPointerCapture(event.pointerId)
      appDragCaptureEl = tileEl
      appDragCapturePointerId = event.pointerId
    } catch {
      appDragCaptureEl = null
      appDragCapturePointerId = -1
    }
  }
  appDrag.value = {
    tracking: true,
    active: false,
    pointerId: event.pointerId,
    appId: app.id,
    appName: app.name,
    appTarget: app.target,
    appColor: app.color,
    appInitials: app.initials,
    startX: event.clientX,
    startY: event.clientY,
    ghostX: 0,
    ghostY: 0,
    overId: null,
    overEdge: null
  }
  window.addEventListener('pointermove', onAppDragPointerMove)
  window.addEventListener('pointerup', onAppDragPointerUp)
  window.addEventListener('pointercancel', onAppDragPointerCancel)
}

function onAppTileLostPointerCapture(event: PointerEvent): void {
  if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
  // 丢失指针捕获（如系统切窗/弹窗抢焦）时按取消处理，绝不误提交排序。
  finishAppDrag(true)
}

function onAppDragPointerMove(event: PointerEvent): void {
  const drag = appDrag.value
  if (!drag.tracking || event.pointerId !== drag.pointerId) return
  if (!(event.buttons & 1)) {
    // 拖出窗口外松开左键后再移回时 buttons 不含左键：必须按取消处理，绝不误提交残留 overId。
    finishAppDrag(true)
    return
  }
  if (!drag.active) {
    if (!exceedsAppDragThreshold(drag.startX, drag.startY, event.clientX, event.clientY, 6)) return
    drag.active = true
    closeContextMenu()
    clearAllAppTileRestingLayers()
  }
  const container = cardShellEl.value
  if (container) {
    const rect = container.getBoundingClientRect()
    const padX = (isNotch.value ? Math.ceil(Math.max(topEarMetrics.value.earLeft, topEarMetrics.value.earRight)) : 0) + 26
    drag.ghostX = Math.round(Math.min(Math.max(event.clientX - rect.left, padX), Math.max(padX, rect.width - padX)))
    drag.ghostY = Math.round(Math.min(Math.max(event.clientY - rect.top, 20), Math.max(20, rect.height - 26)))
  }
  const hitId = hitTestAppTile(event.clientX, event.clientY)
  if (!hitId || hitId === drag.appId) {
    drag.overId = null
    drag.overEdge = null
    return
  }
  const ids = filteredApps.value.map(item => item.id)
  const fromIdx = ids.indexOf(drag.appId)
  const toIdx = ids.indexOf(hitId)
  if (fromIdx < 0 || toIdx < 0) {
    drag.overId = null
    drag.overEdge = null
    return
  }
  drag.overId = hitId
  drag.overEdge = fromIdx < toIdx ? 'after' : 'before'
}

function onAppDragPointerUp(event: PointerEvent): void {
  if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
  // 严格仅响应左键释放；中键/右键释放按取消处理，杜绝左键拖拽中途点右键误提交重排。
  if (event.button !== 0) {
    finishAppDrag(true)
    return
  }
  finishAppDrag(false)
}

function onAppDragPointerCancel(event: PointerEvent): void {
  if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
  finishAppDrag(true)
}

function finishAppDrag(cancelled: boolean): void {
  detachAppDragListeners()
  const wasActive = appDrag.value.active
  const fromId = appDrag.value.appId
  const toId = appDrag.value.overId
  resetAppDragState()
  if (!wasActive) return

  // 一旦进入拖拽重排态，松手立即吞掉随后的 click 事件，绝不误启动应用。
  suppressAppClickUntil = performance.now() + 450
  clearAllAppTileRestingLayers()
  if (!cancelled && fromId && toId && fromId !== toId) {
    void commitAppDragReorder(fromId, toId)
  } else {
    void nextTick(clearAllAppTileRestingLayers)
  }
}

async function commitAppDragReorder(fromId: string, toId: string): Promise<void> {
  if (appReorderSaving) return
  appReorderSaving = true
  const visibleIds = filteredApps.value.map(item => item.id)
  let ok = false
  try {
    ok = await reorderAppsByAnchor(visibleIds, fromId, toId)
  } finally {
    appReorderSaving = false
    clearTimeout(appDragSettleTimer)
    // 若重排成功且未减弱动态，放行 watch(filteredApps) 的平滑 Flip 重排动画，
    // 由 playFlipSnapshot.onComplete 与下方兜底定时器负责清空 transform/filter/willChange，避免同帧掐断动效。
    if (!ok || motionReduced.value) {
      await nextTick()
      clearAllAppTileRestingLayers()
    } else {
      appDragSettleTimer = setTimeout(() => {
        if (!disposed) clearAllAppTileRestingLayers()
      }, 420)
    }
  }
}

function onAppTileClick(id: string, event: MouseEvent): void {
  if (performance.now() < suppressAppClickUntil) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  closeContextMenu()
  void launch(id)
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
    event.stopPropagation()
    if (appDrag.value.active) { event.preventDefault(); cancelAppDrag(true); return }
    if (contextMenu.value.open) { closeContextMenu(); return }
    if (orcaAccountCardOpen.value) { orcaAccountCardOpen.value = false; return }
    if (quickMenuOpen.value) { quickMenuOpen.value = false; return }
    if (viewingOrcaActivity.value) { orcaActivityOpen.value = false; return }
    if (onApplicationsPage && appSearch.value) { appSearch.value = ''; return }
    collapseNow(true)
    return
  }
  if (!expanded.value) return
  const target = event.target instanceof HTMLElement ? event.target : null
  const inTextField = !!target?.closest('input, textarea, select, [contenteditable="true"]')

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
  if (onApplicationsPage && !inTextField && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1 && /\S/.test(event.key)) {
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

function launchFirstFilteredApp(): void {
  const first = filteredApps.value[0]
  if (first) void launch(first.id)
}

function scrollWheel(event: WheelEvent): void {
  const boundary = element.value
  if (!boundary || event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey) return
  // 收起态胶囊滚轮快速调音
  if (!expanded.value) {
    if (!tucked.value && !blockingApproval.value && Math.abs(event.deltaY) > 0) {
      event.preventDefault()
      void adjustCapsuleVolume(event.deltaY)
    }
    return
  }
  // 嵌套面板里不可滚动的内层会截住 WebView 的默认滚动链。
  // 从命中元素向外找能沿当前方向滚动的容器；只处理岛内，不改变窗口焦点。
  let target = event.target instanceof Element ? event.target : null
  if (contextMenu.value.open && !(target && contextMenuEl.value?.contains(target))) {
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
  // 第 0 步底座：5 套新主题的贴顶主体底角取设计文档 x.8 节给出的 bodyR；HRGN 恒为不小于可见轮廓的外包区域。
  // [theme:letterpress] begin
  // 活字铅印：贴顶主体底角取 3（最小圆角）。computeNotchEarMetrics 已把 letterpress 的 bottomCorner
  // 钳到 3，故下方共用的 bodyR = Math.round(metrics.bottomCorner) 天然等于 3，无需改动标记块外的行。
  // 底边撕边只在 5px 带内且全部向内凹，主体外包矩形恒 ≥ 可见轮廓：撕边缺口处仍属命中区
  // （多出 ≤ 4px 透明命中），不裁耳朵、不裁底、不裁徽标（design 1.3「对 HRGN 的影响」）。
  // [theme:letterpress] end
  // [theme:clay] begin
  // [theme:clay] end
  // [theme:cassette] begin
  const casBodyR = variant.value === 'cassette' ? CASSETTE_BODY_RADIUS : -1
  // [theme:cassette] end
  // [theme:bamboo] begin
  // [theme:bamboo] end
  // [theme:racing] begin
  // 疾速赛车：轮廓为前倾平行四边形，斜边只向内收，HRGN 保持不小于可见轮廓的外包矩形（bodyR = 2）。
  // 绝不为贴合斜边缩小 HRGN，否则会裁掉右侧徽标。
  // [theme:racing] end
  // 合并（第十二轮）：clay 取 14、cassette 取 CASSETTE_BODY_RADIUS，其余沿用原有表达式。
  const bodyR = variant.value === 'clay'
    ? 14
    : casBodyR >= 0
      ? casBodyR
      : variant.value === 'mecha' || variant.value === 'pixel'
    ? 4
    : variant.value === 'blueprint'
      ? 2
      : Math.round(metrics.bottomCorner)
  // [theme:clay] end
  pushSafeRegion(regions, rectW, rectH, x + earL, y, bodyW, h, bodyR)
  // [theme:cassette] begin
  // 贴顶（notch / split 母舰顶栏）侧耳补区：耳朵位于主体圆角区域之外，单独补一块无圆角矩形。
  if (variant.value === 'cassette') {
    pushCassetteEarRegions(regions, rect, rectW, rectH, box, true, tucked.value)
  }
  // [theme:cassette] end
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
  shellTween?.kill()
  shellTween = null
  queued = { width: w, height: h, regions: [locked] }
  void sendGeometry().then(() => {
    if (gen !== expandStageGen || disposed) return
    expandStageFrameA = requestAnimationFrame(() => {
      expandStageFrameA = 0
      if (gen !== expandStageGen || disposed) return
      expandStageFrameB = requestAnimationFrame(() => {
        expandStageFrameB = 0
        if (gen !== expandStageGen || disposed) return
        if (hoverExpanding && !hovering.value) {
          hoverExpanding = false
          expandStaging = false
          expand(false)
          // 由 runShellResize 接管平滑收起补间，不再直接 settleGeometry() 走 applyShellImmediate 瞬切。
          runShellResize()
          return
        }
        hoverExpanding = false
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
    } else if (!expanded.value && effectiveDodgeOffsetPx.value !== 0) {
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
    } else if (!expanded.value && dodgeVisualActive.value && lastDodgeOffsetPx !== 0) {
      // 回弹过渡期间（SlideAway -> Idle 180ms）：禁止采样半途 getBoundingClientRect()，
      // 使用原位与前次偏移位的确定性水平并集包络作为临时 HRGN，确保滑回全程 0px 裁切。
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
          // 第 0 步底座：5 套新主题的 split 悬浮卡片圆角取设计文档 x.8 节给出的 cardRadius。
          // [theme:letterpress] begin
          // 活字铅印：split 悬浮卡片圆角取 3（最小圆角）；底边撕边只向内凹，HRGN 外包矩形恒 ≥ 可见轮廓，
          // 撕边缺口处仍属命中区，不裁底、不裁内容。
          // [theme:letterpress] end
          // [theme:clay] begin
          // [theme:clay] end
          // [theme:cassette] begin
          const casCardRadius = variant.value === 'cassette' ? 4 : -1
          // [theme:cassette] end
          // [theme:bamboo] begin
          // [theme:bamboo] end
          // [theme:racing] begin
          // [theme:racing] end
          // [theme:bamboo] begin
          /** 竹简 split 悬浮卡片 HRGN 的起始下标：只用来定位下面这一块卡片区域，不改动它之前的任何区域。 */
          const bambooCardRegionIndex = regions.length
          // [theme:bamboo] end
          // 合并（第十二轮）：clay 取 16、cassette 取 4，其余沿用原有表达式。
          const cardRadius = variant.value === 'clay'
            ? 16
            : casCardRadius >= 0
              ? casCardRadius
              : variant.value === 'mecha' || variant.value === 'pixel'
            ? 4
            : variant.value === 'blueprint'
              ? 2
              : variant.value === 'telemetry'
                ? 12
                : variant.value === 'neon'
                  ? 20
                  : 18
          // [theme:clay] end
          pushSafeRegion(regions, rectW, rectH, cardX, cardY, cardW, cardH, cardRadius)
          // [theme:letterpress] begin
          // 撕边缺口补区：卡片底部 5px 撕边带用 0 圆角矩形覆盖，HRGN 只增不减（不缩小、不裁切）。
          if (variant.value === 'letterpress') {
            pushSafeRegion(regions, rectW, rectH, cardX, cardY + Math.max(0, cardH - 5), cardW, 5, 0)
          }
          // [theme:letterpress] end
          // [theme:bamboo] begin
          // 竹简 split 悬浮卡片：两端半圆卷轴由 SVG 绘制，HRGN 只取 2px 外包圆角（不小于可见轮廓，不裁卷轴）。
          // 只改这一块卡片区域的 radius，坐标 / 尺寸 / 合并顺序与其它区域一律不动。
          if (variant.value === 'bamboo') {
            const bambooCardRegion = regions[bambooCardRegionIndex]
            if (bambooCardRegion) {
              bambooCardRegion.radius = Math.min(2, bambooCardRegion.width / 2, bambooCardRegion.height / 2)
            }
          }
          // [theme:bamboo] end
          // [theme:racing] begin
          // 疾速赛车 split 悬浮卡片：剪影是前倾平行四边形（硬角），上方通用分支的圆角 HRGN 会把四角裁成点击穿透，
          // 这里补一块 2px 硬角的同尺寸命中区取并集，保证 HRGN 不小于可见轮廓。
          if (variant.value === 'racing') {
            pushSafeRegion(regions, rectW, rectH, cardX, cardY, cardW, cardH, 2)
          }
          // [theme:racing] end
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
        if (width > 0 && height > 0) regions.push({ x, y, width, height,
          radius: Math.min(parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 0, width / 2, height / 2) })
      }
      // [theme:cassette] begin
      // 悬浮形态侧耳补区：侧耳画在 panel 内的 SVG 里（位于 panel 包围盒内），这里再显式补两块无圆角命中区，
      // 保证侧耳凸出顶边的 3px 永不被 SetWindowRgn 裁掉。
      if (variant.value === 'cassette' && panel.value) {
        pushCassetteEarRegions(regions, rect, rectW, rectH, panel.value.getBoundingClientRect(), false, tucked.value)
      }
      // [theme:cassette] end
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

function measureContent(): void {
  // offsetHeight 读取布局高度，不受父级动画的亚像素位移影响，避免 ceil 把 188 算成 189。
  const el = content.value as HTMLElement | null
  const height = el?.offsetHeight
  if (height) contentHeight.value = Math.min(478, height)
  const hdr = chrome.value as HTMLElement | null
  const header = hdr?.offsetHeight
  if (header && !isSplit.value) chromeHeight.value = header
  const att = attentionEl.value
  attentionHeight.value = att && state.ui.wechatAttention ? att.offsetHeight + 12 : 0
}

watch([ocrPanelOpen, () => state.ocr.status, () => state.ocr.text, page, () => state.ui.wechatAttention], () => {
  void nextTick(measureContent)
})

function runShellResize(): void {
  if (expandStaging) return
  shellTween?.kill()
  shellTween = null
  splitCardTween?.kill()
  splitCardTween = null

  const bypassMotion = shouldBypassShellMotion({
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
      directJumpActive = false
      applyShellImmediate()
      onShellAnimationComplete()
      return
    }

    const tl = gsap.timeline({
      onComplete: () => {
        shellTween = null
        directJumpActive = false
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
      const directSpec = directJumpActive
        ? resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
        : null
      const expandEase = directSpec
        ? directSpec.ease
        : motionMode.value === 'bounce'
          ? 'back.out(1.16)'
          : motionMode.value === 'focus'
            ? 'expo.out'
            : 'power3.out'
      const topDur = directSpec
        ? Math.max(0.16, directSpec.duration * 0.82)
        : Math.max(0.18, Math.min(0.32, (expandMs.value / 1000) * 0.78))
      const cardDur = directSpec
        ? directSpec.duration
        : Math.max(0.22, Math.min(0.36, (expandMs.value / 1000) * 0.88))
      const cardDelay = directSpec ? 0.025 : 0.055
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
          const resizeDur = pageSwitching.value ? Math.max(0.16, motionPreset.value.shellResize.duration) : cardDur
          const resizeEase = pageSwitching.value ? motionPreset.value.shellResize.ease : expandEase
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
    directJumpActive = false
    clearPanelTransform()
    gsap.set(el, { width: targetW, height: targetH, borderRadius: targetRadius })
    onShellAnimationComplete()
    return
  }

  // notch 模式：宽/高解耦平滑过渡（展开宽度先行、高度紧随垂展；闭合更快、高度先收且零回弹）
  if (isNotch.value && !pageSwitching.value && motionMode.value !== 'flicker') {
    const tl = gsap.timeline({
      onComplete: () => {
        shellTween = null
        directJumpActive = false
        clearPanelTransform()
        onShellAnimationComplete()
      }
    })
    if (expanded.value) {
      const directSpec = directJumpActive
        ? resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
        : null
      const widthEase = directSpec
        ? directSpec.ease
        : motionMode.value === 'bounce'
          ? 'back.out(1.14)'
          : motionMode.value === 'sweep'
            ? 'back.out(1.2)'
            : motionMode.value === 'focus'
              ? 'expo.out'
              : 'power3.out'
      const heightEase = directSpec
        ? directSpec.ease
        : motionMode.value === 'bounce'
          ? 'back.out(1.1)'
          : motionMode.value === 'sweep'
            ? 'back.out(1.16)'
            : motionMode.value === 'focus'
              ? 'expo.out'
              : 'power3.out'
      const wDur = directSpec
        ? Math.max(0.18, directSpec.duration * 0.82)
        : Math.max(0.22, Math.min(0.34, (expandMs.value / 1000) * 0.78))
      const hDur = directSpec
        ? directSpec.duration
        : Math.max(0.26, Math.min(0.42, (expandMs.value / 1000) * 0.96))
      const hDelay = directSpec ? 0.02 : (motionMode.value === 'sweep' ? 0.075 : 0.035)
      tl.to(el, { width: targetW, borderRadius: '0px', y: 0, scaleY: 1, duration: wDur, ease: widthEase }, 0)
        .to(el, { height: targetH, duration: hDur, ease: heightEase }, hDelay)
    } else {
      const hDur = Math.max(0.15, Math.min(0.22, (collapseMs.value / 1000) * 0.78))
      const wDur = Math.max(0.17, Math.min(0.25, (collapseMs.value / 1000) * 0.92))
      tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: hDur, ease: 'power3.out' }, 0)
        .to(el, { width: targetW, borderRadius: '0px', duration: wDur, ease: 'power3.out' }, 0.04)
    }
    shellTween = tl
    return
  }

  if (motionMode.value === 'sweep' && !pageSwitching.value) {
    const tl = gsap.timeline({
      onComplete: () => {
        shellTween = null
        directJumpActive = false
        clearPanelTransform()
        onShellAnimationComplete()
      }
    })
    if (expanded.value) {
      if (directJumpActive) {
        const directSpec = resolveThreeStageSpring(motionMode.value, 'direct-jump', motionReduced.value)
        tl.to(el, { width: targetW, borderRadius: targetRadius, y: 0, scaleY: 1, duration: Math.max(0.18, directSpec.duration * 0.85), ease: directSpec.ease }, 0)
          .to(el, { height: targetH, duration: directSpec.duration, ease: directSpec.ease }, 0.03)
      } else {
        // 粘液蠕虫特征：先横向拉开，慢半拍再垂展高度，圆角随同一时间轴过渡
        tl.to(el, { width: targetW, borderRadius: targetRadius, y: 0, scaleY: 1, duration: 0.28, ease: 'back.out(1.25)' }, 0)
          .to(el, { height: targetH, duration: 0.36, ease: 'back.out(1.2)' }, 0.085)
      }
    } else {
      // 收起先压扁，再缩窄
      tl.to(el, { height: targetH, y: 0, scaleY: 1, duration: 0.16, ease: 'power3.inOut' }, 0)
        .to(el, { width: targetW, borderRadius: targetRadius, duration: 0.22, ease: 'power3.out' }, 0.065)
    }
    shellTween = tl
    return
  }
  const stage = expanded.value
    ? (directJumpActive ? 'direct-jump' : 'expand')
    : activePulseBanner.value
      ? 'pulse'
      : 'collapse'
  const threeStageSpec = resolveThreeStageSpring(motionMode.value, stage, motionReduced.value)
  const spec = pageSwitching.value && expanded.value ? shellTransition.value : {
    duration: threeStageSpec.duration,
    ease: threeStageSpec.ease
  }
  shellTween = gsap.to(el, {
    width: targetW,
    height: targetH,
    borderRadius: targetRadius,
    y: 0,
    scaleY: 1,
    duration: Math.max(0.001, spec.duration),
    ease: spec.ease,
    onComplete: () => {
      shellTween = null
      directJumpActive = false
      clearPanelTransform()
      onShellAnimationComplete()
    }
  })
}

watch([topShellWidth, topShellHeight, splitCardWidth, splitCardHeight, expanded], runShellResize, { flush: 'post' })
watch(cornerRadius, radius => {
  if (!shellTween && panel.value && isFloating.value) {
    gsap.set(panel.value, { borderRadius: `${radius}px` })
  }
}, { flush: 'post' })

watch([expanded, isNoticeStatus, isSplit, () => !!blockingApproval.value], ([open, notice, splitMode, hasApproval]) => {
  const el = capsuleTextEl.value
  if (!el) return
  capsuleTween?.kill()
  // split 模式展开时（非审批态）母舰顶栏切为功能页签导航，胶囊文本让位隐藏。
  const hide = open && (splitMode ? !hasApproval : !notice)
  const spec = capsuleTextTransition.value
  if (motionReduced.value) {
    if (hide) gsap.set(el, { opacity: 0, y: -3, scale: 0.96 })
    else clearRestingLayerProps(el, 1)
    return
  }
  capsuleTween = gsap.to(el, {
    opacity: hide ? 0 : 1,
    y: hide ? -3 : 0,
    scale: hide ? 0.96 : 1,
    duration: Math.max(0.001, spec.duration),
    delay: spec.delay ?? 0,
    ease: spec.ease,
    clearProps: hide ? undefined : CLEAR_RESTING_LAYER_PROPS
  })
}, { flush: 'post' })

watch(expanded, (open) => {
  const ch = chrome.value
  const co = content.value
  chromeTween?.kill()
  contentTween?.kill()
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
    return
  }

  if (isSplit.value) {
    // split 模式下悬浮卡片整体执行错峰滑出与收叠，这里仅负责母舰顶栏导航的淡入淡出及应用磁贴轻错峰。
    if (open) {
      if (ch) {
        chromeTween = gsap.to(ch, {
          opacity: 1,
          y: 0,
          scaleX: 1,
          scaleY: 1,
          duration: Math.max(0.001, Math.min(0.2, spec.duration)),
          delay: 0.04,
          ease: spec.ease,
          clearProps: CLEAR_RESTING_LAYER_PROPS,
          onComplete: () => { chromeTween = null }
        })
      }
      if (co) {
        clearRestingLayerProps(co, 1)
        const tiles = co.querySelectorAll<HTMLElement>('.app-tile, .categories button')
        if (tiles.length && tiles.length <= 28 && motionMode.value !== 'flicker') {
          contentTween = gsap.fromTo(
            tiles,
            { opacity: 0, y: 6, scale: 0.96 },
            {
              opacity: 1,
              y: 0,
              scale: 1,
              duration: 0.2,
              stagger: 0.01,
              delay: 0.08,
              ease: spec.ease,
              clearProps: 'transform,opacity',
              onComplete: () => { contentTween = null }
            }
          )
        }
      }
    } else if (ch) {
      if (motionMode.value === 'flicker') {
        gsap.set(ch, { opacity: 0, y: -3, scaleX: 0.98, scaleY: 0.98 })
      } else {
        chromeTween = gsap.to(ch, {
          opacity: 0,
          y: -3,
          scaleX: 0.98,
          scaleY: 0.98,
          duration: Math.max(0.001, Math.min(0.09, spec.duration * 0.75)),
          delay: 0.04,
          ease: 'power2.out',
          onComplete: () => { chromeTween = null }
        })
      }
    }
    return
  }

  if (open) {
    const tl = gsap.timeline({
      onComplete: () => { contentTween = null }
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
          { opacity: 0, y: 6, scale: 0.95 },
          { opacity: 1, y: 0, scale: 1, duration: 0.22, stagger: 0.012, ease: spec.ease, clearProps: 'transform,opacity' },
          (spec.delay ?? 0) + 0.03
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

watch([page, expanded, viewingMail, viewingOrcaActivity, ocrPanelOpen], () => {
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
    const hide = expanded.value && (isSplit.value ? !blockingApproval.value : !isNoticeStatus.value)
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
  void subscribeShelf().then(off => { if (disposed) off(); else stopShelf = off })
    .catch(() => { shelf.error = '暂时无法同步中转文件状态' })
  if (isDesktop) {
    void getCurrentWebview().onDragDropEvent(async ({ payload }) => {
      if (shelf.busy || blockingApproval.value) return
      if (payload.type === 'enter' || payload.type === 'over') {
        if (receivingFiles.value) return
        receivingFiles.value = true
        mailSelected.value = false
        cancelHover(); clearTimeout(leaveTimer); cancelHoverClose()
        try { await invokeHost('select_island_page', { page: 'files', focus: false }) }
        catch (error) { receivingFiles.value = false; pushToast(String(error), 'error') }
      } else if (payload.type === 'drop') {
        receivingFiles.value = false
        await addShelfFiles(payload.paths)
      } else {
        receivingFiles.value = false
        if (!hovering.value) leave()
      }
    }).then(off => { if (disposed) off(); else stopFileDrop = off })
      .catch(() => pushToast('文件拖入暂不可用，请使用添加文件', 'error'))
  }
  updateClock()
  document.addEventListener('visibilitychange', updateClock)
  void listenHost<HostFeedbackPayload>('island-feedback', handleHostFeedback).then(off => {
    if (disposed) off()
    else stopFeedback = off
  }).catch(() => pushToast('胶囊操作提示暂不可用', 'error'))
  void listenHost<TelemetrySnapshot>('island-telemetry', applyTelemetrySample).then(off => {
    if (disposed) off()
    else stopTelemetry = off
  }).catch(() => {})
  if (isDesktop) {
    void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries').then(snap => {
      if (!disposed) peripheralDevices.value = snap.devices
    }).catch(() => {})
    void listenHost<PeripheralBatterySnapshot>('island-peripherals', snap => {
      if (!disposed) peripheralDevices.value = snap.devices
    }).then(off => {
      if (disposed) off()
      else stopPeripherals = off
    }).catch(() => {})
    void invokeHost<OrcaStatusSnapshot>('orca_status').then(snap => {
      if (!disposed) orcaStatus.value = snap
    }).catch(() => {})
    void listenHost<OrcaStatusSnapshot>('island-orca-status', snap => {
      if (!disposed) orcaStatus.value = snap
    }).then(off => {
      if (disposed) off()
      else stopOrcaStatus = off
    }).catch(() => {})
    void listenHost<OrcaPulseNotice>('island-orca-pulse', notice => {
      if (disposed || !notice) return
      const { items, record } = pushOrcaActivity(orcaActivities.value, notice)
      orcaActivities.value = items
      selectedOrcaActivityId.value = record.id
      const { projectName, statusLabel, oneLineSummary } = formatOrcaPulseSegments(notice)
      pushNotificationPulse({
        id: record.id,
        source: 'orca',
        summary: `${projectName} · ${statusLabel} · ${oneLineSummary}`,
        projectName,
        statusLabel,
        oneLineSummary,
        activityId: record.id,
        tooltip: notice.tooltip || `${projectName} · ${statusLabel}\n${oneLineSummary}`,
        tone: notice.phase === 'blocked' ? 'warning' : notice.phase === 'waiting' ? 'accent' : 'success',
        action: 'open-orca-activity'
      })
    }).then(off => {
      if (disposed) off()
      else stopOrcaPulse = off
    }).catch(() => {})
    void fetchOrcaAccountsSnapshot().then(snap => {
      if (snap && !disposed) orcaAccountsSnapshot.value = snap
    }).catch(() => {})
    void listenHost<OrcaAccountsSnapshot>('island-orca-accounts', snap => {
      if (snap && !disposed) orcaAccountsSnapshot.value = snap
    }).then(off => {
      if (disposed) off()
      else stopOrcaAccounts = off
    }).catch(() => {})
    void fetchLiquidGlassSnapshot().then(frame => {
      if (frame && !disposed) liquidGlassFrame.value = frame
    }).catch(() => {})
    void listenHost<LiquidGlassFrame>('island-liquid-glass', frame => {
      if (!disposed) liquidGlassFrame.value = frame
    }).then(off => {
      if (disposed) off()
      else stopLiquidGlass = off
    }).catch(() => {})
  }
  void listenHost<OcrResultEvent>('island-ocr-result', payload => {
    mailSelected.value = false
    applyOcrResult(payload)
  }).then(off => {
    if (disposed) off()
    else stopOcrResult = off
  }).catch(() => {})
  void listenHost<string>('island-ocr-error', message => {
    mailSelected.value = false
    applyOcrError(message, 'screen')
  }).then(off => {
    if (disposed) off()
    else stopOcrError = off
  }).catch(() => {})
  void listenHost<QuickImageOcrPayload>('island-quick-image-ocr', showQuickImageOcr).then(off => {
    if (disposed) off()
    else stopQuickImageOcr = off
  }).catch(() => {})
  if (isDesktop) {
    void listenHost<void>('audio-devices-changed', () => {
      if (!disposed && quickMenuOpen.value) void refreshQuickAudioDevices()
    }).then(off => {
      if (disposed) off()
      else stopAudioDevices = off
    }).catch(() => {})
    void listenHost<void>('island-window-blur', handleWindowBlur).then(off => {
      if (disposed) off()
      else stopWindowBlur = off
    }).catch(() => {})
    void listenHost<boolean>('island-visibility', visible => {
      if (!disposed) barWindowVisible.value = visible !== false
    }).then(off => {
      if (disposed) off()
      else stopIslandVisibility = off
    }).catch(() => {})
    void onCursorDodgeState(next => {
      if (disposed) return
      applyIncomingDodgeState(next)
    }).then(off => {
      if (disposed) off()
      else stopCursorDodge = off
    }).catch(() => {})
  } else {
    document.addEventListener('pointerdown', handlePreviewOutsidePointerDown)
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
  window.addEventListener('hub:themed-select-closed', handleThemedSelectClosed)
  document.addEventListener('pointerdown', handleContextOutsidePointerDown, true)
  window.addEventListener('keydown', handleContextEscapeKey, true)
  window.addEventListener('scroll', handleGlobalScrollCloseMenu, true)
  window.addEventListener('resize', closeContextMenu)
  window.addEventListener('blur', handleNativeWindowBlur)
  window.addEventListener('pointerup', handlePointerUp)
  window.addEventListener('pointercancel', handlePointerUp)
  systemDark.addEventListener('change', updateTheme)
  systemMotion.addEventListener('change', updateMotion)
  updateTheme()
  queueGeometry()
})

// 计算收起态胶囊在舞台坐标系中的未偏移基准边界，以及当前是否满足光标避让激活条件。
const capsuleBaseRect = computed(() =>
  computeCapsuleBaseRect({
    stageWidth: viewportSize.value.width,
    capsuleWidth: topShellWidth.value,
    capsuleHeight: isSplit.value ? splitTopHeight.value : visibleHeight.value,
    anchor: notchAnchor.value,
    topInset: isDockedTop.value || suppressed.value ? 0 : 2
  })
)
const dodgeEnabled = computed(() =>
  shouldEnableCursorDodge({
    avoidFullscreen: state.ui.islandAppearance.avoidFullscreen,
    expanded: expanded.value,
    tucked: tucked.value,
    dragging: windowDragging.value || appDrag.value.active,
    modalOpen: Boolean(contextMenu.value.open || orcaAccountCardOpen.value || quickMenuOpen.value || blockingApproval.value || viewingOrcaActivity.value),
    barVisible: barWindowVisible.value
  })
)

/** 将液态玻璃切片偏移量与避让目标偏移同步：液态玻璃且未降动画时按 180ms 平滑插值，其余路径零 rAF 立即到位。 */
function syncDodgeVisualOffset(targetOffset: number, immediate = false): void {
  if (dodgeSliceRaf) {
    cancelAnimationFrame(dodgeSliceRaf)
    dodgeSliceRaf = 0
  }
  const from = dodgeVisualOffsetPx.value
  if (immediate || !isLiquidGlass.value || motionReduced.value || Math.abs(targetOffset - from) < 0.5) {
    dodgeVisualOffsetPx.value = targetOffset
    return
  }
  const start = performance.now()
  const duration = 180
  const tick = (now: number): void => {
    dodgeSliceRaf = 0
    if (disposed) return
    const progress = Math.min(1, (now - start) / duration)
    dodgeVisualOffsetPx.value = from + (targetOffset - from) * evalDodgeEaseOut(progress)
    if (progress < 1) {
      dodgeSliceRaf = requestAnimationFrame(tick)
    } else {
      dodgeVisualOffsetPx.value = targetOffset
    }
  }
  dodgeSliceRaf = requestAnimationFrame(tick)
}

function finishDodgeSlideOutSettle(): void {
  clearTimeout(dodgeSettleTimer)
  dodgeSettleTimer = undefined
  if (disposed || !dodgeSlidingOut.value) return
  dodgeSlidingOut.value = false
  queueGeometry()
}

/** 回弹过渡结算：清除 inline transform/will-change 恢复稳态像素级清晰，并将 HRGN 精确收紧为原位轮廓。 */
function finishDodgeReturnSettle(): void {
  clearTimeout(dodgeSettleTimer)
  dodgeSettleTimer = undefined
  if (disposed || effectiveDodgeOffsetPx.value !== 0) return
  dodgeSlidingOut.value = false
  dodgeVisualActive.value = false
  lastDodgeOffsetPx = 0
  syncDodgeVisualOffset(0, true)
  clearRestingLayerProps(element.value)
  queueGeometry()
  void nextTick(queueGeometry)
}

function onDodgeTransitionEnd(event: TransitionEvent): void {
  if (event.target !== element.value || event.propertyName !== 'transform') return
  if (dodgeSlidingOut.value && effectiveDodgeOffsetPx.value !== 0) {
    finishDodgeSlideOutSettle()
    return
  }
  if (dodgeVisualActive.value && effectiveDodgeOffsetPx.value === 0) {
    finishDodgeReturnSettle()
  }
}

function applyIncomingDodgeState(next: DodgeStatePayload): void {
  if (!shouldAcceptDodgeStateSeq(next.stateSeq, lastAppliedDodgeSeq)) return
  if (next.stateSeq && next.stateSeq > lastAppliedDodgeSeq) {
    lastAppliedDodgeSeq = next.stateSeq
  }
  const prev = dodgeState.value
  dodgeState.value = next
  clearTimeout(dodgeSettleTimer)
  dodgeSettleTimer = undefined

  if (next.mode === 'slide-away' || next.mode === 'passthrough') {
    cancelHover()
    hovering.value = false
    lastDomPointer = null
    lastDomApproach = 'none'
    const offsetChanged = next.offsetPx !== prev.offsetPx
    if (next.offsetPx !== 0) {
      lastDodgeOffsetPx = next.offsetPx
      dodgeVisualActive.value = true
      dodgeSlidingOut.value = !motionReduced.value && offsetChanged
    } else {
      dodgeSlidingOut.value = false
    }
    syncDodgeVisualOffset(effectiveDodgeOffsetPx.value)
    queueGeometry()
    // 滑开过渡完成后立即收紧 HRGN 到新胶囊位置并释放原位。
    const settleDelay = motionReduced.value ? 0 : 195
    dodgeSettleTimer = setTimeout(() => {
      dodgeSettleTimer = undefined
      if (disposed) return
      dodgeSlidingOut.value = false
      queueGeometry()
    }, settleDelay)
    return
  }

  dodgeSlidingOut.value = false
  if (prev.offsetPx !== 0 || dodgeVisualActive.value || lastDodgeOffsetPx !== 0) {
    if (prev.offsetPx !== 0) lastDodgeOffsetPx = prev.offsetPx
    syncDodgeVisualOffset(0)
    if (motionReduced.value) {
      finishDodgeReturnSettle()
    } else {
      // 从偏移态回归原位：先以并集包络 HRGN 罩住 180ms 回弹轨迹，结束后彻底清除 transform/will-change 并收紧 HRGN。
      dodgeVisualActive.value = true
      queueGeometry()
      dodgeSettleTimer = setTimeout(finishDodgeReturnSettle, 220)
    }
  } else if (prev.passthrough !== next.passthrough) {
    queueGeometry()
  }

  // 消除 DOM mouseenter 早于 Rust 16ms 轮询一拍到达的竞态：收到底部上滑放行时立即补触发悬停展开。
  if (
    next.mode === 'bottom-hover-allowed' &&
    hovering.value &&
    !hostExpanded.value &&
    !expanded.value &&
    !hoverTimer &&
    !quickMenuOpen.value &&
    !orcaAccountCardOpen.value &&
    !hoveringQuickAction.value &&
    !activePulseBanner.value &&
    !questionCapsulePrompt.value
  ) {
    scheduleHoverOpen()
  }
}

// 同步光标避让上下文给 Rust 后端（去重并带单调序号），禁用时同步复位前端状态并立即刷新 HRGN。
let lastDodgeContextKey = ''
let dodgeContextSeq = 0
watch(
  () => ({
    enabled: dodgeEnabled.value,
    capsuleX: capsuleBaseRect.value.x,
    capsuleY: capsuleBaseRect.value.y,
    capsuleWidth: capsuleBaseRect.value.width,
    capsuleHeight: capsuleBaseRect.value.height,
    stageWidth: viewportSize.value.width,
    stageHeight: viewportSize.value.height,
    anchor: notchAnchor.value
  }),
  context => {
    if (!context.enabled && (dodgeState.value.mode !== 'idle' || dodgeVisualActive.value || dodgeSlidingOut.value || lastDodgeOffsetPx !== 0)) {
      clearTimeout(dodgeSettleTimer)
      dodgeSettleTimer = undefined
      dodgeState.value = idleDodgeState()
      dodgeSlidingOut.value = false
      dodgeVisualActive.value = false
      lastDodgeOffsetPx = 0
      lastDomPointer = null
      lastDomApproach = 'none'
      syncDodgeVisualOffset(0, true)
      clearRestingLayerProps(element.value)
      // 禁用避让本地复位后必须立即同步 Win32 HRGN，杜绝 HRGN 停留在偏移坐标裁切原位胶囊。
      queueGeometry()
      void nextTick(queueGeometry)
    }
    if (!isDesktop) return
    const key = JSON.stringify(context)
    if (key === lastDodgeContextKey) return
    lastDodgeContextKey = key
    dodgeContextSeq += 1
    void syncCursorDodgeContext({ ...context, seq: dodgeContextSeq })
  },
  { immediate: true }
)

// 同步按需 Provider 订阅需求给 Rust 后端，细线态、托盘隐藏或关闭对应维度时彻底跳过昂贵采集调用。
let lastProviderDemandKey = ''
let providerDemandSeq = 0
watch(
  () => ({
    barVisible: barWindowVisible.value,
    tucked: tucked.value,
    expanded: expanded.value,
    wantNet: telemetryPrefs.value.telemetryMode !== 'off' && telemetryPrefs.value.telemetryNet && !tucked.value,
    wantCpu: telemetryPrefs.value.telemetryMode !== 'off' && telemetryPrefs.value.telemetryCpu && !tucked.value,
    wantGpu: telemetryPrefs.value.telemetryMode !== 'off' && telemetryPrefs.value.telemetryGpu && !tucked.value,
    wantMemory: telemetryPrefs.value.telemetryMode !== 'off' && telemetryPrefs.value.telemetryMemory && !tucked.value,
    wantPeripherals: showPeripherals.value,
    wantOrcaAccounts: showOrcaAccountsPref.value && !tucked.value
  }),
  demand => {
    if (!isDesktop) return
    const key = JSON.stringify(demand)
    if (key === lastProviderDemandKey) return
    lastProviderDemandKey = key
    providerDemandSeq += 1
    void syncProviderDemand({ ...demand, seq: providerDemandSeq })
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  disposed = true
  clearDirectJumpHold()
  cancelExpandStaging()
  shellTween?.kill()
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
  cancelHover()
  clearTimeout(leaveTimer)
  clearTimeout(clockTimer)
  clearTimeout(feedbackTimer)
  clearTimeout(packHighlightTimer)
  clearTimeout(quickOcrTimer)
  stopPulseTicker()
  cancelOrcaRingHover()
  cancelTabHover()
  stopFeedback?.()
  stopTelemetry?.()
  stopPeripherals?.()
  stopOrcaStatus?.()
  stopOrcaPulse?.()
  stopOrcaAccounts?.()
  stopLiquidGlass?.()
  stopOcrResult?.()
  stopOcrError?.()
  stopQuickImageOcr?.()
  stopAudioDevices?.()
  stopWindowBlur?.()
  stopIslandVisibility?.()
  stopCursorDodge?.()
  clearTimeout(dodgeSettleTimer)
  if (dodgeSliceRaf) {
    cancelAnimationFrame(dodgeSliceRaf)
    dodgeSliceRaf = 0
  }
  if (isDesktop) {
    // 卸载时发送 seq: 0 哨兵包归零后端 last_seq 水位，防止 WebView 重载后前端从 seq=1 重计被丢弃。
    void syncCursorDodgeContext({
      enabled: false,
      capsuleX: 0,
      capsuleY: 0,
      capsuleWidth: 0,
      capsuleHeight: 0,
      stageWidth: 0,
      stageHeight: 0,
      anchor: notchAnchor.value,
      seq: 0
    })
  }
  stopFileDrop?.()
  stopShelf?.()
  clearDismissVisual()
  if (!isDesktop) document.removeEventListener('pointerdown', handlePreviewOutsidePointerDown)
  document.removeEventListener('visibilitychange', updateClock)
  clearTimeout(closeTimer)
  clearTimeout(geometryTimer)
  clearTimeout(pageSwitchTimer)
  clearTimeout(appDragSettleTimer)
  detachAppDragListeners()
  window.removeEventListener('hub:themed-select-closed', handleThemedSelectClosed)
  document.removeEventListener('pointerdown', handleContextOutsidePointerDown, true)
  window.removeEventListener('keydown', handleContextEscapeKey, true)
  window.removeEventListener('scroll', handleGlobalScrollCloseMenu, true)
  window.removeEventListener('resize', closeContextMenu)
  window.removeEventListener('blur', handleNativeWindowBlur)
  window.removeEventListener('pointerup', handlePointerUp)
  window.removeEventListener('pointercancel', handlePointerUp)
  systemDark.removeEventListener('change', updateTheme)
  systemMotion.removeEventListener('change', updateMotion)
})
// [theme:letterpress] begin
/** 方印「压印」：胶囊状态 kind 变化时置位 90ms；reduce-motion 下不触发。
    放在 setup 末尾注册：watch 的 getter 会立即求值，而 capsuleStatus 依赖的
    receivingFiles 等 ref 在文件中部才定义，提前注册会撞 TDZ。 */
watch(
  () => capsuleStatus.value.kind,
  () => {
    if (variant.value !== 'letterpress') return
    if (lpStampTimer !== null) clearTimeout(lpStampTimer)
    if (motionReduced.value) {
      lpStampPressed.value = false
      return
    }
    lpStampPressed.value = true
    lpStampTimer = setTimeout(() => {
      lpStampTimer = null
      lpStampPressed.value = false
    }, 90)
  }
)
onBeforeUnmount(() => {
  if (lpStampTimer !== null) clearTimeout(lpStampTimer)
})
/** 湿墨晕散触发信号：LiquidSkin 按 idle → telemetry / question / pulse 判定（design 1.7）。 */
provide('letterpress-ink-kind', computed(() => capsuleStatus.value.kind))
// [theme:letterpress] end
</script>

<template>
  <div ref="viewport" class="island-viewport" :class="[`anchor-${state.ui.islandAnchor}`, `shape-${islandShape}`, { 'desktop-shell': isDesktop }]" :style="viewportStyle">
  <section ref="element" class="island-hit-area"
    :class="[{ expanded, 'page-switching': pageSwitching, moving: geometryMoving, desktop: isDesktop, dark, telemetry, compact: expandedWidth < 620, narrow: expandedWidth < 440, tucked: !revealed, reduced: state.ui.islandReducedMotion || reducedMotion, suppressed: tucked, avoiding: suppressed, 'has-quick-menu': quickMenuOpen && !expanded, 'dodge-sliding': dodgeVisualActive || effectiveDodgeOffsetPx !== 0, 'dodge-passthrough': dodgePassthrough }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`]"
    :style="rootStyle" aria-label="顶部灵动岛"
    @mouseenter="enter($event); emitLiquidGlassRipple($event, 0.62)" @mouseleave="onMouseLeave" @pointermove="trackPointerSpeed" @transitionend="onDodgeTransitionEnd" @focusout="focusout" @keydown="keydown" @wheel="scrollWheel" @contextmenu="onIslandContextMenu"
    @pointerdown="pressed = true; emitLiquidGlassRipple($event, 0.92)" @compositionstart="composing = true" @compositionend="composing = false">
    <button v-if="!revealed" class="tuck-trigger" type="button" aria-label="展开灵动岛" @click="expand(true, true)">
      <span v-if="hasHairlinePulseDot" class="tuck-pulse-dot" :class="silentPulseBadge ? `tone-${silentPulseBadge.tone}` : 'tone-success'" aria-hidden="true" />
    </button>
    <div
      ref="panel"
      class="island solid-surface"
      :data-motion="motionMode"
      :data-shape="islandShape"
      :class="[{ expanded, 'page-switching': pageSwitching, tucked: !revealed, telemetry, 'has-quick-menu': quickMenuOpen && !expanded, 'no-physics': !(effectsActive && quality === 'full') && !motionReduced }, `variant-${variant}`, `motion-${motionMode}`, `shape-${islandShape}`]"
    >
      <LiquidGlassBackdrop
        v-if="isLiquidGlass && !isSplit"
        ref="glassFullBackdropRef"
        :width="topShellWidth"
        :height="visibleHeight"
        :shape="shape"
        :contour-mode="isNotch ? 'notch' : 'floating'"
        :anchor="notchAnchor"
        :radius="isNotch ? topEarMetrics.bottomCorner : cornerRadius"
        :frame="liquidGlassFrame"
        :slice-x="liquidGlassFullSlice.x"
        :slice-y="liquidGlassFullSlice.y"
        :slice-w="liquidGlassFullSlice.w"
        :slice-h="liquidGlassFullSlice.h"
        :reduced="motionReduced"
        :moving="geometryMoving || pageSwitching"
        :active-transition="liquidGlassTransitioning"
      />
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
        v-if="!isSplit && !isLiquidGlass && materialReady && glassAvailable"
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
        <LiquidGlassBackdrop
          v-if="isLiquidGlass && isSplit"
          ref="glassSplitTopBackdropRef"
          :width="topShellWidth"
          :height="topShellHeight"
          :shape="shape"
          contour-mode="notch"
          :anchor="notchAnchor"
          :radius="topEarMetrics.bottomCorner"
          :frame="liquidGlassFrame"
          :slice-x="liquidGlassSplitTopSlice.x"
          :slice-y="liquidGlassSplitTopSlice.y"
          :slice-w="liquidGlassSplitTopSlice.w"
          :slice-h="liquidGlassSplitTopSlice.h"
          :reduced="motionReduced"
          :moving="geometryMoving || pageSwitching"
          :active-transition="liquidGlassTransitioning"
        />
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
          :title="expanded ? '单击收起 · 按住拖动位置' : (capsuleStatus.tooltip || '单击展开 · 右键快操 · 滚轮调音')"
          :aria-label="blockingApproval ? blockingApproval.title : `${capsuleStatus.ariaText || capsuleStatus.text}，${expanded ? '收起面板' : '展开面板'}`"
          :inert="!revealed" aria-description="按住拖动位置，单击展开或收起，右键打开快捷操作"
          @pointerdown.stop="windowDrag.begin" @click="activateCapsule" @contextmenu.prevent="toggleQuickMenu">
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
            <!-- 第 0 步底座：5 套新主题的状态微组件节点留空；第 1 步各主题 worker 在自己标记块内追加 v-else-if 节点。 -->
    <!-- [theme:letterpress] begin -->
            <!-- 活字铅印左翼：「印」字方印（10×10 朱砂底 + 纸白字，四角各缺 1px）；telemetry 态让位给 TelemetryCapsuleReadout，question / pulse 态变空心「待批」 -->
            <span v-else-if="variant === 'letterpress' && !expanded && capsuleStatus.kind !== 'telemetry'" class="lp-stamp" :class="{ 'is-hollow': capsuleStatus.kind === 'question' || capsuleStatus.kind === 'pulse', 'is-pressed': lpStampPressed }" aria-hidden="true">印</span>
    <!-- [theme:letterpress] end -->
    <!-- [theme:clay] begin -->
            <span v-else-if="variant === 'clay' && !expanded" class="clay-bead" :class="capsuleStatus.kind" aria-hidden="true"><i v-if="capsuleStatus.kind === 'working'" /><i v-if="capsuleStatus.kind === 'working'" /><i v-if="capsuleStatus.kind === 'working'" /></span>
    <!-- [theme:clay] end -->
    <!-- [theme:cassette] begin -->
            <span v-else-if="variant === 'cassette' && !expanded" class="cas-reel" :class="{ 'is-spinning': casReelSpinning, 'is-fast': casReelFast, 'is-hot': casReelHot, 'is-reduced': motionReduced }" aria-hidden="true"><i /><i /></span>
    <!-- [theme:cassette] end -->
    <!-- [theme:bamboo] begin -->
            <span v-else-if="variant === 'bamboo' && !expanded" class="bm-slip" :class="{ 'is-hot': telemetryReadout?.segments.some(seg => seg.alertLevel === 'hot') }" :style="{ '--bm-slot': bambooSlipSlot }" aria-hidden="true"><i class="bm-slip-knot" /></span>
    <!-- [theme:bamboo] end -->
    <!-- [theme:racing] begin -->
            <!-- 起跑灯：5 个 5px 方点，纯 CSS 类名切换；减弱动效时停在常亮态不闪烁 -->
            <span v-else-if="variant === 'racing' && !expanded" class="rc-lights" :class="[capsuleStatus.kind, { 'is-reduced': motionReduced }]" aria-hidden="true"><i /><i /><i /><i /><i /></span>
    <!-- [theme:racing] end -->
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
            <!-- 第 0 步底座：5 套新主题的角标微组件节点留空；第 1 步各主题 worker 在自己标记块内追加 v-else-if 节点。 -->
    <!-- [theme:letterpress] begin -->
            <!-- 活字铅印右翼：校对符号条（3 道 2px 竖向「铅空」刻痕），有徽标时隐藏 -->
            <span v-else-if="variant === 'letterpress' && !expanded && !capsuleBadges.length" class="lp-proof" aria-hidden="true"><i /><i /><i /></span>
    <!-- [theme:letterpress] end -->
    <!-- [theme:clay] begin -->
            <span v-else-if="variant === 'clay' && !expanded && !capsuleBadges.length" class="clay-thumb" aria-hidden="true" />
    <!-- [theme:clay] end -->
    <!-- [theme:cassette] begin -->
            <span v-else-if="variant === 'cassette' && !expanded && !capsuleBadges.length" class="cas-counter" aria-hidden="true">
              <span v-for="(digit, index) in casCounterDigits" :key="index" class="cas-digit"><i :style="{ transform: `translateY(${-digit * 9}px)` }">{{ digit }}</i></span>
            </span>
    <!-- [theme:cassette] end -->
    <!-- [theme:bamboo] begin -->
            <span v-else-if="variant === 'bamboo' && !expanded && !capsuleBadges.length" class="bm-knots" aria-hidden="true"><i /><i /></span>
    <!-- [theme:bamboo] end -->
    <!-- [theme:racing] begin -->
            <!-- 计时器：0:00.0 等宽斜体数字（沿用现有角标约定：与右侧徽标互斥，避免被斜边视觉裁切） -->
            <span v-else-if="variant === 'racing' && !expanded && !capsuleBadges.length" class="rc-lap" :class="{ 'is-hot': rcLapHot }">{{ rcLapText }}</span>
    <!-- [theme:racing] end -->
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
          v-if="orcaAccountCardOpen && !expanded && !tucked && !quickMenuOpen && trackedOrcaAccounts.length"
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
      <!-- 右键胶囊免展开快捷操作条 -->
      <GsapPresence
        :initial="motionReduced ? false : { opacity: 0, y: -4, scale: 0.96 }"
        :animate="{ opacity: 1, y: 0, scale: 1 }"
        :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }"
        :transition="pillTransition"
      >
        <div
          v-if="quickMenuOpen && !expanded && !tucked"
          key="quick-menu"
          class="capsule-quick-menu"
          role="toolbar"
          aria-label="胶囊快捷操作"
        >
          <div class="quick-actions-row">
            <button v-gsap-press="actionTapPose" type="button" @click="runQuickAction('pause')">
              <Icon :name="state.ui.paused ? 'play' : 'pause'" :size="12" />{{ state.ui.paused ? '恢复剪贴板' : '暂停剪贴板' }}
            </button>
            <button v-gsap-press="actionTapPose" type="button" @click="runQuickAction('ocr')"><Icon name="scan-text" :size="12" />截图识字</button>
            <button v-gsap-press="actionTapPose" type="button" @click="runQuickAction('pin-open')"><Icon name="pin" :size="12" />钉住展开</button>
            <button v-gsap-press="actionTapPose" type="button" @click="runQuickAction('audio')"><Icon name="volume" :size="12" />调音台</button>
            <button v-gsap-press="actionTapPose" type="button" @click="runQuickAction('settings')"><Icon name="settings" :size="12" />设置</button>
          </div>
          <div v-if="showQuickAudioRow" class="quick-audio-row" role="group" aria-label="快速切换音频输出设备">
            <span class="quick-audio-label" title="一键切换默认音频输出设备">
              <Icon name="speaker" :size="11" />
              <span>输出</span>
            </span>
            <div class="quick-audio-chips">
              <button
                v-for="device in visibleQuickAudioDevices"
                :key="device.id"
                v-gsap-press="actionTapPose"
                type="button"
                class="quick-audio-chip"
                :class="{ active: device.isDefault }"
                :aria-pressed="!!device.isDefault"
                :disabled="!!switchingQuickDeviceId"
                :title="device.isDefault ? `当前默认输出：${device.name}` : `点击切换默认输出：${device.name}`"
                @click="switchQuickAudioDevice(device)"
              >
                <span class="quick-audio-dot" aria-hidden="true" />
                <span class="quick-audio-name">{{ compactAudioDeviceName(device.name) }}</span>
              </button>
            </div>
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
              'is-tight-pack': toolbarSignalCount >= 3 && expandedWidth < 480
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
                  <Icon name="scan-text" :size="15" />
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
                ><Icon name="external" :size="15" /></button>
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
                ><Icon name="eye" :size="15" /></button>
                <button v-gsap-press="actionTapPose" class="round-action pin-action" type="button" :title="pinned ? '已钉住展开（点击或按 Esc 取消）' : '钉住展开，移开鼠标不自动收起（Alt+P）'" aria-label="钉住灵动岛" :aria-pressed="pinned" @click="pinned = !pinned"><Icon name="pin" :size="15" /></button>
                <button v-gsap-press="actionTapPose" class="round-action" type="button" title="设置" aria-label="设置" @click="openSettings()"><Icon name="settings" :size="15" /></button>
                <button v-gsap-press="actionTapPose" class="round-action collapse-action" type="button" title="收起（Esc）" aria-label="收起灵动岛" @click="collapseNow(true)"><Icon name="chevron-down" :size="15" /></button>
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
        <LiquidGlassBackdrop
          v-if="isLiquidGlass && isSplit && splitCardVisible"
          ref="glassSplitCardBackdropRef"
          :width="splitCardWidth"
          :height="splitCardHeight"
          shape="expanded"
          contour-mode="floating"
          :radius="floatingShellRadius[variant]"
          :frame="liquidGlassFrame"
          :slice-x="liquidGlassSplitCardSlice.x"
          :slice-y="liquidGlassSplitCardSlice.y"
          :slice-w="liquidGlassSplitCardSlice.w"
          :slice-h="liquidGlassSplitCardSlice.h"
          :reduced="motionReduced"
          :moving="geometryMoving || pageSwitching"
          :active-transition="liquidGlassTransitioning"
        />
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
          v-if="isSplit && !isLiquidGlass && expanded && materialReady && glassAvailable"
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
                @scroll.passive="closeContextMenu"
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
                  :title="app.broken ? `${app.name}（目标已失效，可在设置中修复或移除）` : app.name"
                  :aria-label="app.broken ? `${app.name}（目标已失效）` : app.name"
                  @pointerdown="onAppTilePointerDown($event, app)"
                  @lostpointercapture="onAppTileLostPointerCapture"
                  @dragstart.prevent
                  @click="onAppTileClick(app.id, $event)"
                >
                  <span v-if="app.broken" class="broken-dot" aria-hidden="true" />
                  <img v-if="iconFor(app.target)" :src="iconFor(app.target)" alt="" draggable="false" />
                  <span v-else class="fallback" :style="{ background: app.color }">{{ app.initials }}</span>
                  <span v-if="showAppNames" class="app-name">{{ app.name }}</span>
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
  </section>
  </div>
</template>

<style scoped>
/* 材质作用于主浮层；顶部图标导航与内容共用外壳。 */
.island-viewport { position: relative; z-index: 2; flex: none; background: transparent; }
/* 桌面态居中/右停靠时随真实原生窗口宽度自动对齐，杜绝收起尾帧窗口缩容前的瞬间水平闪跳。 */
.island-viewport.desktop-shell.anchor-center { margin-inline: auto; }
.island-viewport.desktop-shell.anchor-right { margin-left: auto; }
.island-viewport > .island-hit-area { position: absolute; top: 0; left: 0; right: 0; margin-inline: auto; }
.island-viewport.anchor-left > .island-hit-area { left: 0; right: auto; margin-inline: 0; }
.island-viewport.anchor-right > .island-hit-area { left: auto; right: 0; margin-inline: 0; }
.island-hit-area, .island {
  --size-transition: width var(--geometry-time) var(--width-ease, var(--geometry-ease)), height var(--geometry-time) var(--height-ease, var(--geometry-ease));
}
.island-hit-area {
  --geometry-time: var(--expand-time);
  --geometry-ease: var(--ease-out);
  --island-shadow: rgb(0 0 0 / .2);
  --island-outline: rgb(0 0 0 / .16);
  --surface-inset: 2px;
  position: relative;
  flex: none;
  transition: opacity 110ms ease;
}
.island-hit-area.dark { --island-shadow: rgb(0 0 0 / .5); --island-outline: rgb(255 255 255 / .14); }
/* 桌面原生窗口稳态由 SetWindowRgn 紧贴面板圆角裁切，外投影稳态不可见，
   只会在切页/开合临时放开矩形窗口区域时露出黑影；因此桌面态仅保留内高光与内描边。 */
.island-hit-area.desktop {
  --glass-backdrop: none;
  --island-drop-shadow: inset 0 1px 0 var(--island-top-sheen), inset 0 0 0 1px var(--island-rim, var(--island-outline));
}
/* 展开态与收起态保持统一的 2px 顶部边距，消除开合瞬间 10px 纵向跳动。 */
.island-hit-area.expanded { --surface-inset: 2px; }
/* 从细线展开时顶边不下移，避免窗口裁切热区后把原位置的鼠标判为移出。 */
.island-hit-area.desktop.avoiding { --surface-inset: 0px; }
.island-hit-area:not(.expanded) { --geometry-time: var(--collapse-time); --geometry-ease: var(--ease-drawer); }
.island-hit-area.reduced { --geometry-time: 0ms; transition: none; }
/* 方案 A 鼠标横向避让：平滑水平滑开与遇边/追逐兜底半透态；稳态移除类后零 transform / will-change 残留。 */
.island-hit-area.dodge-sliding {
  transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease;
}
.island-hit-area.dodge-sliding.reduced {
  transition: none;
}
.island-hit-area.dodge-passthrough {
  opacity: 0.2;
}
.island-hit-area.suppressed { --surface-inset: 0px; }
.island-hit-area.desktop.suppressed { --geometry-time: 0ms; }
/* Windows 立即释放外围鼠标热区，剩余可见轮廓仍能在 140×14 窗口内收成细线。 */
.island-hit-area.desktop.suppressed:not(.reduced) > .island { --geometry-time: var(--collapse-time); }
/* 预览的三种形态保持同一顶部位置，避免变形时整体上下漂移。 */
.island-hit-area:not(.desktop) { --surface-inset: 2px; }
/* 贴顶一体刘海（notch）与贴顶分层（split）彻底贴死屏幕顶沿（y = 0），无顶部空缝。 */
.island-hit-area.shape-notch,
.island-hit-area.shape-split { --surface-inset: 0px; }
.tuck-trigger { position: absolute; inset: 0; z-index: 3; width: 100%; height: 100%; }
.tuck-pulse-dot {
  position: absolute;
  right: 8px;
  top: 50%;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  transform: translateY(-50%);
  background: var(--accent);
  box-shadow: 0 0 6px var(--accent);
  pointer-events: none;
}
.tuck-pulse-dot.tone-success {
  background: var(--success, #22c55e);
  box-shadow: 0 0 6px var(--success, #22c55e);
}
.tuck-pulse-dot.tone-warning {
  background: var(--warning, #f59e0b);
  box-shadow: 0 0 6px var(--warning, #f59e0b);
}
.solid-surface {
  background: transparent;
  isolation: isolate;
}
.island.shape-floating.variant-standard {
  background: var(--surface-glass);
  backdrop-filter: var(--glass-backdrop);
  box-shadow: var(--island-drop-shadow);
}
.island.shape-floating.variant-telemetry {
  background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--island-rim, var(--island-outline)), inset 0 1px 0 var(--island-top-sheen);
}
/* 独立液态玻璃主题：底图严格由底层独立 LiquidGlassBackdrop <canvas> + LiquidSkin 1px 菲涅尔折光描边呈现，绝不在内容容器常驻 filter: blur() 或 will-change */
.island.shape-floating.variant-liquid-glass {
  background: transparent;
  backdrop-filter: none;
  box-shadow: inset 0 1px 0 var(--glass-specular, rgba(255, 255, 255, 0.44));
}
.island.shape-split.variant-liquid-glass .is-split-card {
  border-radius: 18px;
  background: transparent;
  backdrop-filter: none;
  box-shadow: inset 0 1px 0 var(--glass-specular, rgba(255, 255, 255, 0.44));
}
.variant-liquid-glass .mode-nav {
  background: rgba(8, 12, 22, 0.36);
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.28);
}
.variant-liquid-glass .mode-selection {
  background: rgba(255, 255, 255, 0.18);
  border: 1px solid rgba(255, 255, 255, 0.34);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.42), 0 2px 8px rgba(0, 0, 0, 0.22);
}
.variant-liquid-glass .app-tile {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}
.variant-liquid-glass .app-tile:hover {
  background: rgba(255, 255, 255, 0.13);
  border-color: rgba(255, 255, 255, 0.24);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.26);
}
.variant-liquid-glass .round-action:hover {
  background: rgba(255, 255, 255, 0.14);
  border-color: rgba(255, 255, 255, 0.28);
}
.variant-liquid-glass .categories .selected {
  background: rgba(255, 255, 255, 0.18);
  border-color: rgba(255, 255, 255, 0.32);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.36);
}
.variant-liquid-glass .island-ctx-menu {
  background: rgba(14, 20, 32, 0.94);
  border-color: rgba(255, 255, 255, 0.24);
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.48), inset 0 1px 0 rgba(255, 255, 255, 0.26);
}
.variant-liquid-glass .orca-account-chip {
  background: rgba(255, 255, 255, 0.09);
  border-color: rgba(255, 255, 255, 0.18);
}
.variant-liquid-glass .orca-account-chip.is-active {
  background: rgba(140, 196, 255, 0.24);
  border-color: rgba(140, 196, 255, 0.54);
}
.variant-liquid-glass .capsule-badge {
  background: rgba(255, 255, 255, 0.12);
  border-color: rgba(255, 255, 255, 0.22);
  color: #f4f8ff;
}
.island {
  --content-gutter: 18px;
  position: absolute; top: var(--surface-inset); left: -320px; right: -320px; margin-inline: auto; transform-origin: 50% 0;
  overflow: hidden; border-radius: 24px; color: var(--text); contain: layout;
  box-shadow: inset 0 1px 0 var(--island-top-sheen);
}
.narrow .island { --content-gutter: 14px; }
.island.expanded:not(.shape-split) {
  display: flex;
  flex-direction: column;
}
.island.expanded:not(.shape-split) > .island-top-shell {
  flex: none;
}
.island.expanded:not(.shape-split) > .island-body-shell {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.island.expanded:not(.shape-split) > .island-body-shell > .expanded-content {
  flex: 1 1 auto;
  min-height: 0;
  max-height: 100%;
}
.island.shape-notch {
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  clip-path: none !important;
}
.island.shape-split {
  width: var(--split-outer-width);
  height: auto;
  overflow: visible !important;
  border-radius: 0 !important;
  background: transparent !important;
  box-shadow: none !important;
  clip-path: none !important;
  contain: none;
  display: flex;
  flex-direction: column;
  align-items: center;
}
.island-viewport.anchor-left .island.shape-split { align-items: flex-start; }
.island-viewport.anchor-right .island.shape-split { align-items: flex-end; }
.island-top-shell {
  position: relative;
  z-index: 3;
  width: 100%;
}
.island-top-shell.is-mothership {
  flex: none;
  overflow: hidden;
  isolation: isolate;
}
.island-top-shell.is-mothership.is-mothership-expanded .capsule-bar {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
}
.split-pointer-bridge {
  position: relative;
  z-index: 2;
  flex: none;
  width: var(--content-width);
  height: calc(var(--split-gap) + 4px);
  margin: -2px 0;
  background: transparent;
  pointer-events: auto;
}
.split-pointer-bridge.is-inactive {
  pointer-events: none;
}
.island-body-shell {
  position: relative;
  z-index: 3;
  width: 100%;
}
.island-body-shell.is-split-card {
  flex: none;
  width: var(--content-width);
  height: var(--split-card-height);
  overflow: hidden;
  transform-origin: 50% 0;
  isolation: isolate;
}
.moving .island-body-shell.is-split-card,
.island-body-shell.is-split-card.dismiss-dragging {
  will-change: transform, opacity;
}
.island-body-shell.is-split-card.is-split-hidden {
  position: absolute;
  top: 100%;
  visibility: hidden;
  pointer-events: none;
}
.island.shape-split.variant-standard .is-split-card {
  border-radius: 18px;
  background: var(--surface-glass);
  backdrop-filter: var(--glass-backdrop);
  box-shadow: var(--island-drop-shadow);
}
.island.shape-split.variant-telemetry .is-split-card {
  border-radius: 12px;
  background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--island-rim, var(--island-outline)), inset 0 1px 0 var(--island-top-sheen);
}
.island.shape-split.variant-mecha .is-split-card {
  border-radius: 2px;
  background: transparent;
  box-shadow: none;
  clip-path: polygon(13px 0, calc(100% - 13px) 0, 100% 13px, 100% calc(100% - 13px), calc(100% - 13px) 100%, 13px 100%, 0 calc(100% - 13px), 0 13px);
}
.island.shape-split.variant-pixel .is-split-card {
  border-radius: 0;
  background: #1c221e;
  box-shadow: inset 0 0 0 2px #0f0d1a, inset 0 4px 0 rgba(0, 0, 0, .42);
}
.island.shape-split.variant-blueprint .is-split-card {
  border-radius: 2px;
  background: transparent;
  box-shadow: none;
}
.island.shape-split.variant-neon .is-split-card {
  border-radius: 20px;
  background: var(--surface);
  box-shadow:
    inset 0 0 0 1px rgba(255, 43, 214, .75),
    inset 0 0 14px rgba(255, 43, 214, .18);
}
.island-hit-area:not(.desktop) .island.shape-split.variant-neon .is-split-card {
  box-shadow:
    inset 0 0 0 1px rgba(255, 43, 214, .75),
    inset 0 0 14px rgba(255, 43, 214, .18),
    0 0 18px rgba(255, 43, 214, .22),
    0 0 28px rgba(0, 240, 255, .14);
}
.island.shape-split .is-split-card > .expanded-content {
  height: 100%;
  max-height: 100%;
  padding: 12px 16px 22px;
}
.island.shape-split.variant-pixel .is-split-card > .expanded-content {
  padding: 10px 14px 22px;
}
.island.shape-split.variant-blueprint .is-split-card > .expanded-content {
  padding-bottom: 32px;
}
.island.shape-split .is-split-card .island-content {
  left: 0;
  margin-left: 0;
  translate: none;
  width: 100%;
}
.island.shape-split.variant-pixel .is-split-card .island-content {
  background: transparent;
  border: 0;
  padding: 0;
  box-shadow: none;
}
/* 贴顶刘海与母舰顶栏内容水平安全区：精确让出左右融合肩部，杜绝任何收起/展开内容裁切。 */
.shape-notch .capsule-bar,
.shape-split .is-mothership .capsule-bar {
  padding-left: var(--ear-left);
  padding-right: var(--ear-right);
}
.shape-notch .capsule-bar.has-quick-code,
.shape-split .is-mothership .capsule-bar.has-quick-code {
  padding-left: calc(var(--ear-left) + 8px);
  padding-right: calc(var(--ear-right) + 7px);
}
.shape-notch .capsule-pack-strip,
.shape-split .is-mothership .capsule-pack-strip {
  margin-left: calc(var(--ear-left) + 8px);
  margin-right: calc(var(--ear-right) + 8px);
}
.shape-notch .capsule-quick-menu,
.shape-split .is-mothership .capsule-quick-menu {
  padding-left: calc(var(--ear-left) + 8px);
  padding-right: calc(var(--ear-right) + 8px);
}
.shape-notch .island-chrome,
.shape-notch .island-content {
  left: calc(50% + (var(--ear-left) - var(--ear-right)) / 2);
}
.shape-notch .dismiss-handle {
  left: var(--ear-left);
  right: var(--ear-right);
  width: auto;
}
.shape-notch :deep(.inline-toast-stack) {
  left: calc(50% + (var(--ear-left) - var(--ear-right)) / 2);
}
.island-chrome.is-split-chrome {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  margin-left: 0;
  translate: none;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  padding: 0 calc(var(--ear-right) + 12px) 0 calc(var(--ear-left) + 12px);
  cursor: grab;
  pointer-events: none;
}
.is-mothership-expanded .island-chrome.is-split-chrome {
  position: relative;
  pointer-events: auto;
}
.island-chrome.is-split-chrome .toolbar {
  width: 100%;
  margin-bottom: 0;
  padding: 0;
  border-bottom: 0;
  background: transparent;
}
.variant-pixel .island-chrome.is-split-chrome .mode-nav {
  padding: 2px 2px 3px;
}
.island-viewport.anchor-left > .island-hit-area > .island { left: 0; right: auto; margin-inline: 0; transform-origin: 0 0; }
.island-viewport.anchor-right > .island-hit-area > .island { left: auto; right: 0; margin-inline: 0; transform-origin: 100% 0; }
.island.dismiss-dragging,
.island-body-shell.dismiss-dragging { transition: none !important; }
.island.expanded { border-radius: 18px; }
.island.tucked { border-radius: 5px; box-shadow: none; }
.island.tucked .capsule-bar,
.island.tucked .capsule { visibility: hidden; }
.island.tucked :deep(.glass-light) { visibility: hidden; }
.capsule-bar {
  position: relative; z-index: 3; display: flex; align-items: center; justify-content: center; width: 100%;
}
.capsule-bar.has-quick-code { justify-content: space-between; padding: 0 7px 0 8px; gap: 6px; }
.capsule {
  position: relative; z-index: 3; display: flex; align-items: center; justify-content: center;
  height: 24px; width: min(260px, calc(100% - 32px)); margin: 0 auto; white-space: nowrap; font-size: 12px;
  cursor: grab; touch-action: none; user-select: none;
  transition: height var(--geometry-time) var(--height-ease, var(--geometry-ease)), opacity 110ms ease-out 40ms;
}
.capsule-bar.has-quick-code .capsule { flex: 1; width: auto; margin: 0; justify-content: flex-start; min-width: 0; overflow: hidden; }
.capsule:active { transform: none; }
.window-dragging .capsule { cursor: grabbing; }
.island:not(.expanded) .capsule { height: var(--capsule-height); width: 100%; }
.island:not(.expanded) .capsule-bar.has-quick-code .capsule { width: auto; }
.capsule-badges {
  display: inline-flex; align-items: center; gap: 4px; margin-left: 4px;
}
.capsule-badge {
  display: inline-flex; align-items: center; gap: 3px; height: 18px; padding: 0 6px;
  border-radius: 999px; font-size: 10.5px; font-weight: 650; line-height: 1;
  background: var(--surface-3); color: var(--text-2); border: 1px solid var(--line);
}
.capsule-badge.tone-accent { background: var(--accent-weak); color: var(--accent); border-color: var(--accent); }
.capsule-badge.tone-paused { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 50%, var(--line)); background: var(--danger-weak); }
.capsule-badge.tone-warn { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 52%, var(--line)); background: var(--warning-weak); }
.capsule-badge.tone-charging { color: var(--success); border-color: color-mix(in srgb, var(--success) 48%, var(--line)); background: var(--success-weak); }
.capsule-badge.tone-orca-working { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 52%, var(--line)); background: var(--accent-weak); }
.capsule-badge.tone-orca-waiting { color: var(--warning); border-color: color-mix(in srgb, var(--warning) 55%, var(--line)); background: var(--warning-weak); }
.capsule-badge.tone-orca-blocked { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 55%, var(--line)); background: var(--danger-weak); }
.capsule-badge.is-clickable { cursor: pointer; transition: background-color 120ms ease, border-color 120ms ease, filter 120ms ease; }
.capsule-badge.is-clickable:hover { filter: brightness(1.12); border-color: currentColor; }
.capsule-pct {
  display: inline-flex; align-items: center; height: 17px; padding: 0 5px; margin-left: 2px;
  border-radius: 999px; font-family: var(--font-mono); font-size: 10px; font-weight: 700;
  font-variant-numeric: tabular-nums;
  background: var(--accent-weak); color: var(--accent);
}
.capsule-pack-strip {
  position: relative; z-index: 3; display: flex; align-items: center; gap: 6px;
  height: 28px; margin: 0 8px 4px; padding: 0 8px;
  border-radius: 10px; border: 1px solid var(--line);
  background: var(--surface-2); color: var(--text-2);
  font-size: 11px; cursor: pointer; overflow: hidden;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.capsule-pack-strip:hover { border-color: var(--line-strong); color: var(--text); }
.capsule-pack-strip.is-err { border-color: color-mix(in srgb, var(--danger) 48%, var(--line)); background: color-mix(in srgb, var(--danger) 10%, var(--surface-2)); }
.capsule-pack-strip.is-done { border-color: color-mix(in srgb, var(--success) 48%, var(--line)); background: color-mix(in srgb, var(--success) 10%, var(--surface-2)); }
.pack-badge {
  flex: none; padding: 1px 5px; border-radius: 5px;
  font-family: var(--font-mono); font-size: 9.5px; font-weight: 700; letter-spacing: .04em;
  background: var(--accent-weak); color: var(--accent);
}
.capsule-pack-strip.is-warn .pack-badge { background: var(--warning-weak); color: var(--warning); }
.capsule-pack-strip.is-err .pack-badge { background: var(--danger-weak); color: var(--danger); }
.capsule-pack-strip.is-done .pack-badge { background: var(--success-weak); color: var(--success); }
.pack-msg { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-size: 11px; }
.pack-jump { flex: none; font-size: 10.5px; font-weight: 650; color: var(--danger); }
.pack-dismiss {
  flex: none; display: grid; place-items: center; width: 18px; height: 18px; border-radius: 99px;
  color: var(--text-3);
}
.pack-dismiss:hover { background: var(--hover); color: var(--text); }
.pack-bar {
  position: absolute; left: 0; right: 0; bottom: 0; height: 2px; background: color-mix(in srgb, var(--line) 50%, transparent);
}
.pack-bar i {
  display: block; height: 100%; border-radius: 99px; background: var(--accent);
  transition: width 360ms var(--ease-out);
}
.pack-bar i.indeterminate { animation: pack-bar-slide 1.2s ease-in-out infinite alternate; }
@keyframes pack-bar-slide { from { transform: translateX(0); } to { transform: translateX(160%); } }
.capsule-code-btn {
  flex: none; display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px;
  border-radius: 999px; border: 1px solid var(--accent); background: var(--accent-weak); color: var(--text);
  font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: .04em; cursor: pointer;
  transform-origin: right center;
  touch-action: manipulation;
  transition: background-color 120ms ease, color 120ms ease;
}
.capsule-code-btn:hover { background: var(--accent); color: var(--accent-text); }
.capsule-ocr-actions {
  position: relative; z-index: 3; flex: none; display: inline-flex; align-items: center; gap: 4px;
  transform-origin: right center;
}
.capsule-ocr-btn { font-family: var(--font-sans); letter-spacing: 0; }
.capsule-ocr-dismiss {
  flex: none; display: grid; place-items: center; width: 20px; height: 20px; padding: 0;
  border-radius: 999px; border: 1px solid var(--line); background: var(--surface-2); color: var(--text-2);
  cursor: pointer;
}
.capsule-ocr-dismiss:hover { background: var(--hover); border-color: var(--line-strong); color: var(--text); }
.capsule-quick-menu {
  position: relative; z-index: 3; display: flex; flex-direction: column; align-items: stretch; gap: 5px;
  padding: 4px 8px 7px; border-top: 1px solid var(--line);
  transform-origin: top center;
}
.quick-actions-row {
  display: flex; align-items: center; justify-content: center; gap: 4px;
}
.capsule-quick-menu button {
  display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px;
  border-radius: 8px; border: 1px solid transparent; background: var(--surface-2); color: var(--text-2);
  font-size: 11px; font-weight: 550; white-space: nowrap; cursor: pointer;
}
.capsule-quick-menu button:hover:not(:disabled) { background: var(--hover); color: var(--text); border-color: var(--line); }
.quick-audio-row {
  display: flex; align-items: center; gap: 6px; padding-top: 5px; border-top: 1px dashed var(--line);
  min-width: 0;
}
.quick-audio-label {
  flex: none; display: inline-flex; align-items: center; gap: 3px;
  font-size: 10.5px; font-weight: 600; color: var(--text-3); white-space: nowrap;
}
.quick-audio-chips {
  display: flex; align-items: center; gap: 4px; flex: 1; min-width: 0;
  overflow-x: auto; scrollbar-width: none;
}
.quick-audio-chips::-webkit-scrollbar { display: none; }
.capsule-quick-menu .quick-audio-chip {
  flex: none; height: 23px; padding: 0 7px; border-radius: 999px;
  font-size: 10.5px;
}
.capsule-quick-menu .quick-audio-chip.active {
  background: var(--accent-weak); color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 52%, var(--line));
  font-weight: 650;
}
.quick-audio-dot {
  width: 5px; height: 5px; border-radius: 50%; background: var(--text-3); opacity: .45; flex: none;
}
.capsule-quick-menu .quick-audio-chip.active .quick-audio-dot { background: var(--accent); opacity: 1; box-shadow: 0 0 6px var(--accent); }
.quick-audio-name { max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.island-hit-area:not(.desktop) .island.tucked .capsule {
  visibility: visible;
  opacity: 0;
  transition: opacity 75ms ease-out;
}
.capsule-text {
  display: inline-flex; align-items: center; gap: 6px; min-width: 0; max-width: 100%; overflow: hidden;
  font-size: 13px; line-height: 18px;
  font-weight: 600; letter-spacing: .22px; font-variant-numeric: tabular-nums; color: var(--text);
  padding-left: var(--wing-pad-left, 0px);
  padding-right: var(--wing-pad-right, 0px);
}
.orca-ring-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: transparent;
  cursor: pointer;
  flex: none;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.orca-ring-trigger:hover,
.orca-ring-trigger.is-open {
  background: var(--surface-3);
  border-color: var(--line-strong);
}
.capsule-orca-accounts {
  position: relative;
  z-index: 3;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 6px 10px 8px;
  border-top: 1px solid var(--line);
  transform-origin: top center;
}
.shape-notch .capsule-orca-accounts,
.shape-split .is-mothership .capsule-orca-accounts {
  padding-left: calc(var(--ear-left) + 10px);
  padding-right: calc(var(--ear-right) + 10px);
}
.orca-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.orca-card-title {
  font-size: 10.5px;
  font-weight: 650;
  color: var(--text-3);
  letter-spacing: 0.02em;
}
.orca-card-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.orca-card-icon-btn {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}
.orca-card-icon-btn:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--line);
  color: var(--text);
}
.orca-card-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}
.orca-account-chip {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  padding: 6px 8px;
  border-radius: 9px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  cursor: pointer;
  min-width: 0;
  transition: background-color 140ms ease, border-color 140ms ease;
}
.orca-account-chip:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--accent);
}
.orca-account-chip.is-active {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  cursor: default;
}
.orca-account-chip.is-limited {
  border-color: color-mix(in srgb, var(--warning, #f59e0b) 55%, var(--line));
}
.orca-chip-top {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
}
.orca-chip-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text);
}
.orca-chip-tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 999px;
  font-size: 9.5px;
  font-weight: 650;
  background: var(--accent);
  color: var(--accent-text, #fff);
}
.orca-chip-tag.switchable {
  background: var(--surface-3);
  color: var(--text-2);
}
.orca-chip-meta {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.telemetry .orca-account-chip { border-radius: 6px; font-family: var(--font-mono); }
.variant-mecha .orca-account-chip {
  border-radius: 2px;
  border-color: rgba(245, 158, 11, .28);
  clip-path: polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px);
}
.variant-pixel .capsule-orca-accounts { border-top: 2px solid #0f0d1a; background: #2b2742; }
.variant-pixel .orca-account-chip {
  border-radius: 0;
  border: 2px solid #0f0d1a;
  background: #1c221e;
  box-shadow: 0 2px 0 #0f0d1a;
  font-family: var(--font-mono);
}
.variant-pixel .orca-account-chip.is-active {
  background: #36443a;
  border-color: #a3e635;
}
.variant-pixel .orca-chip-tag { border-radius: 0; background: #facc15; color: #0f0d1a; }
.capsule-text.feedback { font-size: 12px; letter-spacing: .2px; }
.capsule-announcement { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.grip {
  position: absolute; width: 32px; height: 3px; border-radius: 8px;
  background: currentColor; opacity: 0; transform: scaleX(.72);
  transition: opacity calc(var(--geometry-time) * .36) ease-out, transform calc(var(--geometry-time) * .52) var(--geometry-ease);
}
.expanded .grip { opacity: .28; transform: scaleX(1); transition-delay: calc(var(--geometry-time) * .18); }
.expanded .capsule:hover .grip { opacity: .62; transform: scaleX(1.12); }
.capsule.has-feedback .grip { opacity: 0; }
.expanded-content {
  position: relative; z-index: 3; width: 100%; max-height: calc(100% - 24px);
  overflow: clip; padding: 0 var(--content-gutter) 18px;
}
.expanded-content > .attention-strip {
  position: relative; left: 50%;
  margin-left: calc((var(--content-width) - 2 * var(--content-gutter)) / -2);
  width: calc(var(--content-width) - 2 * var(--content-gutter));
}
.shape-notch .expanded-content > .attention-strip {
  left: calc(50% + (var(--ear-left) - var(--ear-right)) / 2);
}
.shape-split .is-split-card .expanded-content > .attention-strip {
  left: 0; margin-left: 0; translate: none; width: 100%;
}
.expanded .expanded-content.can-scroll { overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; }
.expanded .expanded-content.can-scroll .island-chrome,
.expanded .expanded-content.can-scroll .island-content { max-width: 100%; }
/* 仅在收起动画期间隐去内部滚动条；展开时让滚动条随正文透明度自然浮现，避免尾帧突兀闪现。 */
.island-hit-area:not(.expanded).moving :deep(::-webkit-scrollbar-thumb) { background: transparent !important; }
.island-hit-area:not(.expanded).moving .feature-pane,
.island-hit-area:not(.expanded).moving .app-grid { scrollbar-color: transparent transparent; }
.moving .island-chrome,
.moving .island-content { will-change: transform, opacity; }
/* 工具栏与正文共同锁定展开态最终内容宽并水平居中（用负 margin-left 代替 CSS translate，避免 GSAP 缓存 xPercent:-50 导致运行中切换 split/notch 偏移）。 */
.island-chrome {
  position: relative; left: 50%;
  margin-left: calc((var(--content-width) - 2 * var(--content-gutter)) / -2);
  display: flow-root;
  width: calc(var(--content-width) - 2 * var(--content-gutter));
}
.island-content {
  position: relative; left: 50%;
  margin-left: calc((var(--content-width) - 2 * var(--content-gutter)) / -2);
  width: calc(var(--content-width) - 2 * var(--content-gutter));
}
.ordinary-pane { position: relative; display: block; overflow: visible; }
.applications { padding: 4px 6px 6px; margin: -4px -6px -6px; }
.toolbar {
  display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between;
  gap: 6px; margin-bottom: 8px; padding: 0 0 7px; border-bottom: 1px solid var(--line);
  min-width: 0; overflow: visible;
}
.tools { display: flex; align-items: center; gap: 6px; flex: 0 1 auto; min-width: 0; }
.tool-group { display: inline-flex; align-items: center; gap: 2px; flex: none; }
.tool-group.is-signals { min-width: 0; flex: 0 1 auto; }
.tool-group.is-controls { flex: none; }
.tool-divider {
  width: 1px; height: 14px; flex: none;
  background: var(--line-strong, rgba(255, 255, 255, 0.12));
  opacity: 0.9;
}
.signal-pill {
  position: relative;
  display: inline-flex; align-items: center; justify-content: center; gap: 4px; flex: none;
  height: 26px; min-width: 26px; padding: 0 7px;
  border-radius: 999px; border: 1px solid var(--line);
  background: var(--surface-2); color: var(--text-2);
  font-size: 11px; font-weight: 600;
  cursor: pointer;
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}
.signal-pill:hover { background: var(--surface-3); border-color: var(--line-strong); color: var(--text); }
.signal-pill[aria-pressed='true'] {
  color: var(--accent); border-color: color-mix(in srgb, var(--accent) 52%, var(--line));
  background: var(--accent-weak);
}
.signal-dot {
  width: 6px; height: 6px; border-radius: 50%; flex: none;
}
.signal-dot.is-accent { background: var(--accent); }
.signal-dot.is-warn { background: var(--warning); }
.signal-dot.is-success { background: var(--success); }
.signal-count {
  font-family: var(--font-mono); font-size: 10px; font-weight: 700;
  font-variant-numeric: tabular-nums; line-height: 1;
}
/* 多信号并存或 <=85% 缩放窄态：将状态胶囊自动收敛为紧凑角标钮，确保 .mode-nav 与最右侧窗口控制钮零挤压零裁切 */
.toolbar.is-dense-signals { gap: 4px; }
.toolbar.is-dense-signals .tools { gap: 4px; }
.toolbar.is-dense-signals .tool-group { gap: 1px; }
.toolbar.is-dense-signals .round-action { width: 25px; height: 25px; }
.tool-group.is-signals.is-compact { gap: 2px; }
.tool-group.is-signals.is-compact .signal-pill {
  width: 25px; min-width: 25px; height: 25px; padding: 0; gap: 0;
  border-radius: 8px; overflow: visible;
}
.tool-group.is-signals.is-compact .signal-dot {
  position: absolute; top: 3px; right: 3px; width: 5px; height: 5px;
}
.tool-group.is-signals.is-compact .signal-count {
  position: absolute; right: -2px; top: -2px;
  min-width: 13px; height: 13px; padding: 0 3px;
  display: inline-flex; align-items: center; justify-content: center;
  border-radius: 999px; background: var(--accent); color: var(--accent-text);
  font-size: 9px; line-height: 1; pointer-events: none; z-index: 2;
}
.tool-group.is-signals.is-compact .signal-pill.is-prompt .signal-count {
  background: var(--warning); color: #111318;
}
.tool-group.is-signals.is-compact .signal-pill.is-mail .signal-count {
  background: var(--success); color: var(--accent-text);
}
.tool-group.is-signals.is-compact .signal-pill:has(.signal-count) .signal-dot {
  display: none;
}
.tool-group.is-signals.is-compact .toolbar-pack-pill {
  height: 25px; padding: 0 6px; gap: 4px; font-size: 10.5px;
}
.tool-group.is-signals.is-compact .toolbar-pack-pill .pill-time {
  display: none;
}
.tool-group.is-signals.is-compact .toolbar-pack-pill .pill-text {
  max-width: 30px; overflow: hidden; text-overflow: ellipsis;
}
/* 85%/75% 极窄态且 3+ 信号并存：打包胶囊收为纯状态彩点钮，保障 6 枚导航与最右侧窗口控制钮 0px 溢出 */
.toolbar.is-tight-pack .round-action { width: 23px; height: 23px; }
.toolbar.is-tight-pack .tool-group.is-signals.is-compact .signal-pill { width: 23px; min-width: 23px; height: 23px; }
.toolbar.is-tight-pack .tool-group.is-signals.is-compact .toolbar-pack-pill {
  width: 23px; min-width: 23px; height: 23px; padding: 0; justify-content: center; gap: 0;
}
.toolbar.is-tight-pack .tool-group.is-signals.is-compact .toolbar-pack-pill .pill-text { display: none; }
.toolbar.is-tight-pack .mode-nav button,
.toolbar.is-tight-pack .mode-nav button.selected { min-width: 22px; padding: 0 3px; }
.toolbar-pack-pill {
  display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px;
  border-radius: 999px; border: 1px solid color-mix(in srgb, var(--accent) 42%, var(--line));
  background: var(--surface-2); color: var(--accent); font-size: 11px; font-weight: 600;
  white-space: nowrap; cursor: pointer;
}
.toolbar-pack-pill.is-done {
  border-color: color-mix(in srgb, var(--success) 48%, var(--line));
  background: var(--success-weak); color: var(--success);
}
.toolbar-pack-pill.is-err {
  border-color: color-mix(in srgb, var(--danger) 50%, var(--line));
  background: color-mix(in srgb, var(--danger) 12%, var(--surface)); color: var(--danger);
}
.toolbar-pack-pill .pill-dot {
  width: 6px; height: 6px; border-radius: 50%; background: currentColor; flex: none;
}
.toolbar-pack-pill.is-run .pill-dot {
  box-shadow: 0 0 6px currentColor;
}
.toolbar-pack-pill .pill-time {
  font-family: var(--font-mono); font-size: 10px; font-variant-numeric: tabular-nums; opacity: .88;
}
.round-action {
  position: relative;
  display: grid; place-items: center; flex: none; width: 28px; height: 28px;
  border-radius: 8px; border: 1px solid transparent; background: transparent; color: var(--text-3);
  transition: background 120ms ease-out, border-color 120ms ease-out, color 120ms ease-out;
}
.tool-group.is-controls .round-action { color: var(--text-3); }
.round-action.has-ocr-cache { color: var(--text-2); }
.ocr-cache-dot {
  position: absolute; top: 4px; right: 4px; width: 5px; height: 5px; border-radius: 50%;
  background: var(--accent); pointer-events: none;
}
.collapse-action svg { transform: rotate(180deg); }
.round-action:hover { background: var(--hover); border-color: var(--line); color: var(--text); }
.tools .round-action[aria-pressed='true'] { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 46%, var(--line)); background: var(--accent-weak); }
.categories { display: flex; align-items: center; flex-wrap: wrap; gap: 5px; max-height: 76px; overflow-y: auto; overflow-x: hidden; margin: 0 0 8px; padding: 3px 4px 5px; }
.categories button { flex: none; padding: 3px 10px; border-radius: 20px; border: 1px solid transparent; min-height: 26px; font-size: 12px; color: var(--text-2); transition: background 140ms ease, color 140ms ease, box-shadow 140ms ease, border-color 140ms ease; }
.categories .selected { color: var(--text); background: var(--tile-surface); font-weight: 600; border-color: var(--line); box-shadow: var(--tile-shadow); }
.categories button:hover:not(.selected) { color: var(--text); background: var(--hover); border-color: var(--line); }
.app-toolbar {
  display: flex; align-items: center; gap: 6px; margin-bottom: 6px;
}
.app-search-box {
  flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px;
  height: 31px; padding: 0 10px; border-radius: 10px;
  background: var(--well-bg); border: 1px solid var(--line); color: var(--text-2);
  box-shadow: var(--well-shadow);
  transition: border-color 140ms ease, box-shadow 140ms ease, background 140ms ease;
}
.app-search-box:focus-within { border-color: var(--accent); background: var(--surface); box-shadow: 0 0 0 2px var(--accent-weak), var(--well-shadow); color: var(--text); }
.app-search-box input {
  flex: 1; min-width: 0; border: 0; background: transparent; color: var(--text); font: inherit; font-size: 12.5px; outline: none;
}
.app-search-box input::placeholder { color: var(--text-3); }
.app-search-clear {
  display: grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; color: var(--text-2);
}
.app-search-clear:hover { background: var(--hover); color: var(--text); }
.app-grid {
  --app-icon-size: 28px; --app-cell-size: 46px; --app-gap: 8px;
  display: grid; grid-template-columns: repeat(auto-fill, var(--app-cell-size));
  grid-auto-rows: var(--app-cell-size); justify-content: start; align-content: start;
  max-height: calc(var(--app-cell-size) * 3 + var(--app-gap) * 2 + 6px); overflow-y: auto; overflow-x: hidden; gap: var(--app-gap); padding: 3px 4px 6px;
  scrollbar-width: thin; scrollbar-color: transparent transparent;
}
.app-grid.with-names {
  --app-cell-size: 62px;
  grid-template-columns: repeat(auto-fill, minmax(62px, 1fr));
  grid-auto-rows: 62px;
  max-height: 220px;
}
.app-tile {
  position: relative;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
  width: 100%; height: 100%; padding: 6px;
  border-radius: 12px; border: 1px solid transparent; min-width: 0;
  transition: background 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
}
.app-tile.is-broken img,
.app-tile.is-broken .fallback {
  filter: grayscale(0.75);
  opacity: 0.58;
}
.app-tile.is-broken .app-name { color: var(--text-3); }
.broken-dot {
  position: absolute; top: 5px; right: 5px; width: 6px; height: 6px; border-radius: 50%;
  background: var(--danger); box-shadow: 0 0 0 1.5px var(--surface); pointer-events: none; z-index: 2;
}
.variant-standard .app-tile {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}
.app-name {
  width: 100%; font-size: 11px; line-height: 1.25; color: var(--text-2); text-align: center;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.app-tile:hover .app-name { color: var(--text); }
.app-tile:hover { background: var(--hover); border-color: var(--line); box-shadow: none; }
.app-grid.is-reordering { user-select: none; cursor: grabbing; }
.app-grid.is-reordering .app-tile { cursor: grabbing; }
.app-tile.is-drag-source {
  opacity: .34;
  border-style: dashed;
  border-color: var(--accent);
  box-shadow: none;
}
.app-tile.is-drag-over-before,
.app-tile.is-drag-over-after {
  border-color: var(--accent);
  background: var(--accent-weak);
}
.app-tile.is-drag-over-before {
  box-shadow: inset 3px 0 0 var(--accent);
}
.app-tile.is-drag-over-after {
  box-shadow: inset -3px 0 0 var(--accent);
}
.app-drag-ghost {
  position: absolute;
  z-index: 48;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 156px;
  padding: 5px 9px;
  margin-left: -24px;
  margin-top: -18px;
  border-radius: 10px;
  border: 1px solid var(--accent);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 8px 20px rgb(0 0 0 / .34);
  pointer-events: none;
}
.app-drag-ghost img,
.app-drag-ghost .fallback {
  width: 20px;
  height: 20px;
  flex: none;
  border-radius: 5px;
  font-size: 10px;
}
.app-drag-ghost-name {
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ==================== 展开态自绘右键菜单（严守 HRGN 内边界，无 filter: blur()） ==================== */
.island .island-ctx-menu {
  position: absolute;
  z-index: 60;
  min-width: 116px;
  width: max-content;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  overflow-y: auto;
  overscroll-behavior: contain;
  border-radius: 11px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text);
  box-shadow: 0 10px 28px rgb(0 0 0 / .34), inset 0 1px 0 var(--island-top-sheen);
}
.island .island-ctx-menu.is-app-menu {
  min-width: 184px;
  width: 196px;
}
.island .island-ctx-menu.is-compact-top {
  min-width: 0;
  flex-direction: row;
  align-items: center;
  padding: 3px 4px;
  gap: 3px;
  overflow-y: hidden;
}
.island .island-ctx-menu.is-compact-top .island-ctx-item {
  width: auto;
  min-height: 24px;
  padding: 2px 8px;
  gap: 5px;
  font-size: 11.5px;
  white-space: nowrap;
}
.island .island-ctx-head {
  flex: none;
  padding: 4px 8px 3px;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.island .island-ctx-section-label {
  flex: none;
  padding: 2px 8px 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--text-3);
}
.island .island-ctx-cats {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 112px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}
.island .island-ctx-sep {
  height: 1px;
  margin: 4px 4px;
  background: var(--line);
  flex: none;
}
.island .island-ctx-menu .island-ctx-item,
.island .island-ctx-menu .island-ctx-cat-btn {
  flex: none;
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  box-shadow: none;
  transition: background-color 110ms ease, color 110ms ease, border-color 110ms ease;
}
.island .island-ctx-menu .island-ctx-cat-btn {
  justify-content: space-between;
  min-height: 26px;
  font-size: 11.5px;
}
.island .island-ctx-cat-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.island .island-ctx-menu .island-ctx-item:hover,
.island .island-ctx-menu .island-ctx-cat-btn:hover {
  background: var(--hover);
  color: var(--text);
  border-color: var(--line);
}
.island .island-ctx-menu .island-ctx-cat-btn.is-current,
.island .island-ctx-menu .island-ctx-item.is-active {
  background: var(--accent-weak);
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 46%, var(--line));
  font-weight: 650;
}
.island .island-ctx-menu .island-ctx-cat-btn.is-current svg,
.island .island-ctx-menu .island-ctx-item.is-active svg {
  flex: none;
  color: currentColor;
}
.island .island-ctx-menu .island-ctx-item svg {
  flex: none;
  color: var(--text-3);
}
.island .island-ctx-menu .island-ctx-item:hover svg {
  color: var(--text);
}
.app-grid:hover, .app-grid:focus-within { scrollbar-color: var(--line-strong) transparent; }
.app-tile img, .fallback { flex: none; width: var(--app-icon-size); height: var(--app-icon-size); object-fit: contain; }
.app-tile img { filter: drop-shadow(0 3px 2px rgba(0,0,0,.08)); }
.fallback { display: grid; place-items: center; border-radius: 8px; color: #fff; font-size: 12px; font-weight: 600; box-shadow: inset 0 1px 1px rgba(255,255,255,.4), 0 3px 5px -3px var(--island-shadow); }
.no-physics .app-tile img, .no-physics .app-tile .fallback {
  transition: transform 160ms var(--ease-out);
}
@media (hover: hover) and (pointer: fine) {
  .no-physics .app-tile:hover img, .no-physics .app-tile:hover .fallback {
    transform: scale(1.03);
  }
}
.empty-guide-card {
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 5px;
  margin: 4px 0 2px; padding: 18px 14px;
  border-radius: var(--r-card, 12px); background: var(--surface-2); text-align: center;
}
.empty-guide-icon {
  display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: 2px;
  border-radius: var(--r-chip, 8px); background: var(--surface-3); color: var(--text-3);
}
.empty-guide-title { font-size: 13px; font-weight: 600; color: var(--text); }
.empty-guide-desc {
  margin: 0; max-width: 268px; font-size: 11.5px; line-height: 1.5; color: var(--text-2);
}
.empty-guide-cta {
  display: inline-flex; align-items: center; justify-content: center; gap: 5px;
  min-height: 29px; margin-top: 6px; padding: 4px 12px;
  border: 1px solid var(--accent); border-radius: var(--r-chip, 8px);
  background: var(--accent); color: var(--accent-text);
  font-size: 12px; font-weight: 600; cursor: pointer;
  transition: background 120ms ease-out, border-color 120ms ease-out;
}
.empty-guide-cta:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
.mode-nav {
  position: relative; display: flex; flex: 1; align-items: center; gap: 2px;
  min-width: 0; width: auto; height: 36px; padding: 3px;
  overflow-x: auto; overflow-y: hidden; color: var(--text);
  border-radius: 10px;
}
/* 显式压过各主题通配符的 scrollbar-width: thin，确保顶部导航栏永不露出原生横向滚动条。 */
.island .mode-nav {
  scrollbar-width: none !important;
  scrollbar-color: transparent transparent !important;
}
.variant-standard .mode-nav {
  background: var(--well-bg);
  box-shadow: none;
  border: 1px solid var(--line);
}
.island .mode-nav::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }
.mode-selection {
  position: absolute; inset: 0; z-index: 0;
  border-radius: 8px;
  background: var(--tile-surface);
  border: 1px solid transparent;
  pointer-events: none;
}
.variant-standard .mode-selection {
  background: var(--text);
  border-color: var(--text);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22);
}
.mode-nav button {
  position: relative; z-index: 1; display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 0;
  height: 30px; min-width: 32px; padding: 0 7px; border-radius: 8px; color: var(--text-2); font-size: 12.5px;
  transition: background-color 120ms ease-out, color 120ms ease-out;
}
.mode-nav button > svg,
.mode-nav .mode-label { position: relative; z-index: 1; }
.mode-nav .mode-label {
  max-width: 0; opacity: 0; overflow: hidden; white-space: nowrap; font-size: 12px; font-weight: 650;
  transition: opacity 140ms ease;
}
.mode-nav button.selected { gap: 5px; padding: 0 10px; color: var(--text); font-weight: 650; }
.variant-standard .mode-nav button.selected { color: var(--surface); }
.variant-standard .mode-nav button.selected svg { color: var(--surface); }
.mode-nav button.selected .mode-label { max-width: 64px; opacity: 1; }
.toolbar.is-compact-nav .mode-nav button,
.toolbar.is-compact-nav .mode-nav button.selected { min-width: 26px; padding: 0 4px; gap: 0; }
.toolbar.is-compact-nav .mode-nav button.selected .mode-label { max-width: 0; opacity: 0; }
.narrow .toolbar { gap: 3px; }
.narrow .mode-nav { height: 32px; padding: 2px; gap: 1px; min-width: 96px; }
.narrow .mode-nav button,
.narrow .mode-nav button.selected { height: 26px; min-width: 22px; padding: 0 3px; gap: 0; }
.narrow .mode-nav button.selected .mode-label { max-width: 0; opacity: 0; }
.narrow .tools { gap: 3px; }
.narrow .tool-group { gap: 1px; }
.narrow .toolbar.is-dense-signals .tool-divider { display: none; }
.narrow .round-action { width: 22px; height: 22px; }
.narrow .tool-group.is-signals.is-compact .signal-pill { width: 22px; min-width: 22px; height: 22px; }
.narrow .tool-group.is-signals.is-compact .toolbar-pack-pill { width: 22px; min-width: 22px; height: 22px; padding: 0; justify-content: center; gap: 0; }
.narrow .tool-group.is-signals.is-compact .toolbar-pack-pill .pill-text { display: none; }
.narrow .signal-pill { height: 24px; padding: 0 5px; }
.mode-nav .selected svg { color: var(--accent); }
.mode-nav button:hover:not(.selected) { background: var(--hover); color: var(--text); }
button {
  touch-action: manipulation;
  transition: background-color 110ms ease, color 110ms ease, border-color 110ms ease;
}
.feature-pane button:active:not(:disabled):not(.row-trigger),
.attention-strip button:active:not(:disabled) {
  transform: scale(.97);
}
button:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.attention-dot { position: absolute; right: 8px; top: 0; width: 5px; height: 5px; z-index: 4; background: var(--success); border-radius: 50%; }
.island:not(.tucked) > .attention-dot,
.island:not(.tucked) .island-top-shell > .attention-dot { right: 16px; top: 50%; transform: translateY(-50%); background: var(--success); }
.island.expanded > .attention-dot { right: 20px; top: 12px; transform: none; }
.island.shape-notch:not(.tucked) > .attention-dot,
.island.shape-split:not(.tucked) .island-top-shell > .attention-dot { right: calc(var(--ear-right) + 12px); }
.island.shape-notch.expanded > .attention-dot { right: calc(var(--ear-right) + 16px); }
.attention-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 10px; margin-bottom: 12px; border-radius: 12px; background: var(--surface-2); font-size: 12px; }
.attention-strip > span { flex: 1; }
.attention-strip button { padding: 5px 8px; border-radius: 8px; background: var(--hover); }
/* 采用对称安全出血带保护全部功能页的按钮发光、状态蓝点光晕、聚焦环与像素 3D 硬阴影，底部预留空间避免分页条与底部拉条热区重叠。 */
.feature-pane { max-height: 430px; padding: 4px 6px 14px; margin: -4px -6px -2px; overflow-y: auto; overflow-x: hidden; }
.feature-pane :deep(.pop), .feature-pane :deep(.panel) { width: 100%; max-height: none; border: 0; border-radius: 0; box-shadow: none; background: transparent; overflow: visible; }
.feature-pane :deep(.panel > .head) { display: none; }
.feature-pane :deep(button:disabled) { cursor: not-allowed; }
.feature-pane :deep(.pop > .mode-bar), .feature-pane :deep(.pop > .head), .feature-pane :deep(.pop > .detail), .feature-pane :deep(.pop > .foot), .feature-pane :deep(.panel > .content) { padding-left: 0; padding-right: 0; }
.feature-pane :deep(.panel > .content) { overflow: visible; scrollbar-gutter: auto; }
.feature-pane :deep(.pop > .mode-bar) { padding-top: 0; }
.feature-pane { --r-chip: 8px; --r-tile: 10px; }
.feature-pane :deep(.search) { height: 32px; border-radius: 9px; background: var(--surface-2); border: 1px solid var(--line); transition: border-color 120ms ease, box-shadow 120ms ease; }
.feature-pane :deep(.search:hover) { border-color: var(--line-strong); }
.feature-pane :deep(.search:focus-within) { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-weak); }
.feature-pane :deep(.pause) { height: 32px; border-radius: 9px; border: 1px solid var(--line); background: var(--surface-2); }
.feature-pane :deep(.filter-bar) { padding: 0 0 6px; }
.feature-pane :deep(.chips) { gap: 4px; padding: 1px; }
.feature-pane :deep(.chip) { height: 26px; padding: 0 10px; }
.feature-pane :deep(.filter-bar .chip) { height: 24px; padding: 0 8px; }
.feature-pane :deep(.var-bar .chip) { height: 22px; padding: 0 7px; }
.feature-pane :deep(.chips .chip:not(.is-on)) { border-color: transparent; background: var(--surface-2); }
.feature-pane :deep(.chips .chip:not(.is-on):hover) { background: var(--hover); border-color: var(--line); }
.feature-pane :deep(.chips .chip.is-on) { box-shadow: inset 0 0 0 1px var(--accent-weak); }
.feature-pane :deep(.list) { padding-left: 0; padding-right: 0; }
.feature-pane :deep(.row) { padding: 7px 8px; border-radius: 9px; border-bottom: 1px solid var(--line); }
.feature-pane :deep(.row.is-active) { background: var(--accent-weak); box-shadow: inset 2px 0 0 var(--accent); }
.feature-pane :deep(.seg) { padding: 3px; border-radius: 14px; background: var(--surface-2); border: 1px solid var(--line); }
.feature-pane :deep(.seg-btn) { height: 26px; border-radius: 11px; }
.feature-pane :deep(.seg-btn.is-active) { box-shadow: inset 0 0 0 1px var(--line-strong), 0 1px 2px rgb(0 0 0 / .06); }
.feature-pane :deep(.textarea) { border-radius: 14px; background: var(--surface-2); border: 1px solid var(--line); transition: border-color 120ms ease, box-shadow 120ms ease; }
.feature-pane :deep(.textarea:focus-visible) { border-color: var(--accent); box-shadow: 0 0 0 2px var(--accent-weak); }
.narrow .expanded-content { --content-gutter: 14px; }
.narrow .categories { gap: 2px; }
.narrow .categories button { padding: 5px 10px; }
.narrow .feature-pane :deep(.filter-bar .chip) { padding: 0 6px; font-size: 11px; }

/* 星舰仪表主题：三态专属轮廓圆角、遥测状态灯、扫描光束与方正秩序控件 */
@keyframes telemetryPulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: .42; transform: scale(.8); }
}
.island.telemetry { border-radius: 10px; }
.island.telemetry.expanded { border-radius: 12px; }
.island.telemetry.tucked { border-radius: 4px; }
.telemetry .capsule-text { font-family: var(--font-mono); font-size: 12px; letter-spacing: .06em; }
.telemetry-led {
  flex: none; width: 6px; height: 6px; border-radius: 50%;
  background: var(--accent); box-shadow: 0 0 8px var(--accent);
  animation: telemetryPulse 2.2s ease-in-out infinite;
}
.telemetry-led.working { background: var(--accent-hover); box-shadow: 0 0 10px var(--accent-hover); animation-duration: .95s; }
.telemetry-led.telemetry { background: var(--accent); box-shadow: 0 0 9px var(--accent); animation-duration: 1.5s; }
.telemetry-led.feedback { background: var(--success); box-shadow: 0 0 8px var(--success); animation: none; }
.telemetry-led.paused { background: var(--text-3); box-shadow: none; animation: none; opacity: .75; }
.telemetry .grip { height: 2px; width: 34px; border-radius: 1px; background: var(--accent); }
.telemetry .mode-selection {
  border-radius: 6px;
  background: rgba(109, 182, 255, .14);
  box-shadow: inset 0 -2px 0 var(--accent), inset 0 0 0 1px rgba(109, 182, 255, .36);
}
.telemetry .mode-nav button { border-radius: 6px; }
.telemetry .round-action { border-radius: 6px; border: 1px solid rgba(145, 180, 235, .14); }
.telemetry .tools .round-action[aria-pressed='true'] {
  color: var(--accent);
  border-color: var(--accent);
  background: rgba(109, 182, 255, .2);
  box-shadow: inset 0 0 8px rgba(109, 182, 255, .22);
}
.telemetry .categories button { border-radius: 6px; font-size: 12px; }
.telemetry .categories .selected { background: rgba(109, 182, 255, .16); box-shadow: inset 0 0 0 1px rgba(109, 182, 255, .42); }
.telemetry .app-tile {
  border-radius: 7px;
  background: transparent;
  border-color: transparent;
  box-shadow: none;
}
.telemetry .app-tile:hover {
  background: rgba(109, 182, 255, .12);
  border-color: rgba(109, 182, 255, .3);
  box-shadow: none;
}
.telemetry .attention-strip {
  border-radius: 6px;
  border: 1px solid rgba(109, 182, 255, .24);
  box-shadow: inset 2px 0 0 var(--accent);
}
.telemetry .attention-strip button { border-radius: 5px; border: 1px solid rgba(109, 182, 255, .2); }
.telemetry .app-grid:hover, .telemetry .app-grid:focus-within { scrollbar-color: rgba(109, 182, 255, .5) rgba(109, 182, 255, .06); }
.telemetry .feature-pane { --r-chip: 6px; --r-tile: 7px; }
.telemetry .feature-pane :deep(.search),
.telemetry .feature-pane :deep(.pause) {
  border-radius: 6px;
  border: 1px solid rgba(109, 182, 255, .2);
}
.telemetry .feature-pane :deep(.search:focus-within) {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px rgba(109, 182, 255, .36), 0 0 12px rgba(109, 182, 255, .14);
}
.telemetry .feature-pane :deep(.chip) { border-radius: 5px; }
.telemetry .feature-pane :deep(.chip.is-on) {
  border-color: rgba(109, 182, 255, .46);
  box-shadow: inset 0 0 0 1px rgba(109, 182, 255, .18);
}
.telemetry .feature-pane :deep(.row) {
  border-radius: 6px;
  border-bottom-color: rgba(109, 182, 255, .1);
}
.telemetry .feature-pane :deep(.row:hover) {
  box-shadow: inset 2px 0 0 rgba(109, 182, 255, .48);
}
.telemetry .feature-pane :deep(.row.is-active) {
  box-shadow: inset 2px 0 0 var(--accent), inset 0 0 0 1px rgba(109, 182, 255, .26);
}
.telemetry .feature-pane :deep(.seg) {
  padding: 3px;
  border-radius: 7px;
  border: 1px solid rgba(109, 182, 255, .18);
}
.telemetry .feature-pane :deep(.seg-btn) { height: 28px; border-radius: 5px; }
.telemetry .feature-pane :deep(.textarea) {
  border-radius: 8px;
  border-color: rgba(109, 182, 255, .2);
}
.telemetry .feature-pane :deep(.textarea:focus-visible) {
  border-color: var(--accent);
  box-shadow: 0 0 12px rgba(109, 182, 255, .14);
}
.telemetry .capsule-badge {
  border-radius: 5px;
  font-family: var(--font-mono);
}
.telemetry .capsule-quick-menu {
  border-top-color: rgba(109, 182, 255, .2);
}
.telemetry .capsule-quick-menu button {
  border-radius: 6px;
  border-color: rgba(109, 182, 255, .18);
  background: var(--tile-surface);
}
.telemetry .capsule-quick-menu button:hover:not(:disabled) {
  border-color: rgba(109, 182, 255, .48);
  background: var(--hover);
}
.telemetry .capsule-quick-menu .quick-audio-chip {
  border-radius: 5px;
  font-family: var(--font-mono);
}
.telemetry .capsule-quick-menu .quick-audio-chip.active {
  box-shadow: inset 0 -2px 0 var(--accent);
}
.telemetry .island-ctx-menu {
  border-radius: 7px;
  border-color: rgba(109, 182, 255, .34);
  background: var(--surface);
  box-shadow: 0 10px 26px rgb(0 0 0 / .5), inset 0 0 0 1px rgba(109, 182, 255, .12);
}
.telemetry .island-ctx-head,
.telemetry .island-ctx-section-label { font-family: var(--font-mono); }
.telemetry .island-ctx-menu .island-ctx-item,
.telemetry .island-ctx-menu .island-ctx-cat-btn { border-radius: 5px; }
.telemetry .island-ctx-menu .island-ctx-item:hover,
.telemetry .island-ctx-menu .island-ctx-cat-btn:hover {
  background: rgba(109, 182, 255, .14);
  border-color: rgba(109, 182, 255, .42);
  color: var(--text);
}
.telemetry .island-ctx-menu .island-ctx-cat-btn.is-current,
.telemetry .island-ctx-menu .island-ctx-item.is-active {
  background: rgba(109, 182, 255, .2);
  border-color: rgba(109, 182, 255, .52);
  color: var(--accent);
  box-shadow: inset 2px 0 0 var(--accent);
}
.telemetry .island-ctx-menu .island-ctx-item.is-active svg { color: var(--accent); }
.telemetry .app-drag-ghost { border-radius: 6px; border-color: rgba(109, 182, 255, .58); }
.capsule-label {
  display: inline-flex; align-items: center; gap: 5px;
  min-width: 0; max-width: 100%; overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
}
.capsule-status-text {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.capsule-project-name {
  flex-shrink: 0; font-weight: 700; white-space: nowrap; color: var(--text);
}
.capsule-sep {
  flex-shrink: 0; opacity: 0.52;
}
.capsule-pulse-status {
  flex-shrink: 0; white-space: nowrap; font-weight: 600; color: var(--success);
}
.capsule-pulse-status.is-warn {
  color: var(--danger);
}
.capsule-pulse-summary {
  min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font-weight: 500; color: var(--text-2);
}
.capsule-prompt-tail {
  flex-shrink: 0; white-space: nowrap; font-weight: 650; color: var(--accent);
  font-variant-numeric: tabular-nums;
}
.capsule-prompt-dot {
  flex-shrink: 0; width: 6px; height: 6px; border-radius: 50%;
  background: var(--accent);
  animation: capsule-prompt-breathe 1.6s ease-in-out infinite;
}
.capsule-prompt-dot.is-reduced { animation: none; }
@keyframes capsule-prompt-breathe {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.32; }
}
.round-action.has-prompt-badge,
.round-action.has-orca-activity { position: relative; }
.tool-count-dot {
  position: absolute; top: -2px; right: -2px; min-width: 14px; height: 14px; padding: 0 3px;
  border-radius: 999px; background: var(--accent); color: var(--accent-text);
  font: 700 9.5px/14px var(--font-mono); font-style: normal; text-align: center;
  pointer-events: none;
}
.variant-pixel:not(.expanded) .capsule-project-name { color: #fef08a; }
.variant-pixel:not(.expanded) .capsule-pulse-status { color: #86efac; }
.variant-pixel:not(.expanded) .capsule-pulse-summary { color: #bef264; }
.variant-pixel:not(.expanded) .capsule-prompt-tail { color: #fde047; }
.capsule-label.is-telemetry { gap: 4px; font-size: 12px; letter-spacing: 0; font-variant-numeric: tabular-nums; }
.variant-pixel:not(.expanded) .capsule-label.is-telemetry { padding: 1px 6px; font-size: 11.5px; }
.variant-pixel:not(.expanded) :deep(.tel-seg:not(.is-thermal-alert) .tel-pre) { color: #86efac; }
.variant-pixel:not(.expanded) :deep(.tel-pre.accent) { color: #facc15; }
.variant-pixel:not(.expanded) :deep(.tel-seg:not(.level-warm):not(.level-hot) .tel-val) { color: #bef264; }
.variant-pixel:not(.expanded) :deep(.tel-bar-track),
.variant-pixel:not(.expanded) :deep(.tel-pulse-bar) { border-radius: 0; }

/* ==================== 琥珀重工（variant-mecha：45° 倒角装甲与液压导轨） ==================== */
.island.shape-floating.variant-mecha {
  border-radius: 2px;
  box-shadow: none;
  clip-path: polygon(8px 0, calc(100% - 8px) 0, 100% 8px, 100% calc(100% - 8px), calc(100% - 8px) 100%, 8px 100%, 0 calc(100% - 8px), 0 8px);
}
.island.shape-floating.variant-mecha.expanded {
  clip-path: polygon(13px 0, calc(100% - 13px) 0, 100% 13px, 100% calc(100% - 13px), calc(100% - 13px) 100%, 13px 100%, 0 calc(100% - 13px), 0 13px);
}
.island.variant-mecha.tucked { clip-path: none; }
.variant-mecha:not(.expanded) .capsule-text { width: 100%; justify-content: space-between; padding: 0 calc(12px + var(--wing-pad-right, 0px)) 0 calc(12px + var(--wing-pad-left, 0px)); font-family: var(--font-mono); font-size: 12px; }
.mecha-badge {
  padding: 1px 5px; font-size: 10px; font-weight: 800; letter-spacing: .04em;
  background: var(--accent); color: #111318;
  clip-path: polygon(4px 0, 100% 0, 100% 100%, 0 100%, 0 4px);
}
.mecha-ribs { display: inline-flex; gap: 2px; opacity: .75; }
.mecha-ribs i { display: block; width: 2px; height: 10px; background: var(--accent); }
.variant-mecha .grip {
  width: 38px; height: 3px; border-radius: 0;
  background: repeating-linear-gradient(90deg, var(--accent) 0 8px, transparent 8px 12px);
}
.variant-mecha .mode-selection {
  border-radius: 0; background: var(--accent); box-shadow: none;
  clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px);
}
.variant-mecha .mode-nav .selected,
.variant-mecha .mode-nav .selected svg { color: #111318; }
.variant-mecha .round-action,
.variant-mecha .signal-pill {
  border-radius: 2px; border-color: transparent;
  clip-path: polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px);
}
.variant-mecha .signal-pill {
  border-color: rgba(245, 158, 11, 0.2);
}
/* 紧凑信号角标模式下关闭 clip-path，避免切角裁掉右上角计数徽标 */
.variant-mecha .tool-group.is-signals.is-compact .signal-pill {
  clip-path: none;
  border-radius: 3px;
}
.variant-mecha .signal-pill:hover {
  border-color: rgba(245, 158, 11, 0.45);
}
.variant-mecha .tools .round-action[aria-pressed='true'],
.variant-mecha .tools .signal-pill[aria-pressed='true'] {
  background: var(--accent);
  border-color: var(--accent);
  color: #111318;
  box-shadow: none;
}
.variant-mecha .tools .round-action[aria-pressed='true']:hover,
.variant-mecha .tools .signal-pill[aria-pressed='true']:hover {
  background: var(--accent-hover);
  color: #111318;
}
.variant-mecha .round-action:focus-visible,
.variant-mecha .categories button:focus-visible,
.variant-mecha .app-tile:focus-visible,
.variant-mecha .capsule-quick-menu button:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--accent), inset 0 0 10px rgba(245, 158, 11, .32);
}
.variant-mecha .categories .selected:focus-visible,
.variant-mecha .capsule-quick-menu .quick-audio-chip.active:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px #fff7ed;
}
.variant-mecha .categories button {
  border-radius: 2px; font-family: var(--font-mono); font-size: 12px;
  clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
}
.variant-mecha .categories .selected { background: var(--accent); color: #111318; box-shadow: none; }
.variant-mecha .app-tile {
  position: relative; border-radius: 0; background: transparent; border-color: transparent;
  clip-path: polygon(6px 0, 100% 0, 100% calc(100% - 6px), calc(100% - 6px) 100%, 0 100%, 0 6px);
}
.variant-mecha .app-tile::after {
  content: ''; position: absolute; bottom: 3px; left: 50%; width: 12px; height: 2px;
  transform: translateX(-50%); background: transparent; pointer-events: none;
  transition: background 120ms ease-out;
}
.variant-mecha .app-tile:hover { border-color: rgba(245, 158, 11, .42); background: var(--surface-2); }
.variant-mecha .app-tile:hover::after { background: var(--accent); }
.variant-mecha .feature-pane { --r-chip: 3px; --r-tile: 4px; }
.variant-mecha .feature-pane :deep(.search),
.variant-mecha .feature-pane :deep(.pause),
.variant-mecha .feature-pane :deep(.seg),
.variant-mecha .feature-pane :deep(.seg-btn),
.variant-mecha .feature-pane :deep(.textarea),
.variant-mecha .feature-pane :deep(.row) { border-radius: 3px; }
.variant-mecha .feature-pane :deep(.row:hover) { box-shadow: inset 3px 0 0 rgba(245, 158, 11, .55); }
.variant-mecha .feature-pane :deep(.seg-btn.is-active) { background: transparent; color: #111318; box-shadow: none; }
.variant-mecha .feature-pane :deep(.seg-btn.is-active .mode-seg-pill) {
  border-radius: 2px; background: var(--accent); border-color: var(--accent); box-shadow: none;
  clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
}
.variant-mecha .feature-pane :deep(.seg-btn.is-active .seg-count) { background: rgba(17, 19, 24, .22); color: #111318; }
.variant-mecha .capsule-badge {
  border-radius: 2px; font-family: var(--font-mono);
  clip-path: polygon(3px 0, 100% 0, 100% calc(100% - 3px), calc(100% - 3px) 100%, 0 100%, 0 3px);
}
.variant-mecha .capsule-quick-menu {
  border-top-color: rgba(245, 158, 11, .28);
}
.variant-mecha .capsule-quick-menu button {
  border-radius: 2px; border-color: rgba(245, 158, 11, .26); background: var(--tile-surface);
  clip-path: polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px);
}
.variant-mecha .capsule-quick-menu button:hover:not(:disabled) {
  border-color: rgba(245, 158, 11, .62); background: var(--hover);
}
.variant-mecha .capsule-quick-menu .quick-audio-chip {
  border-radius: 2px; font-family: var(--font-mono);
}
.variant-mecha .capsule-quick-menu .quick-audio-chip.active {
  background: var(--accent); color: #111318; border-color: var(--accent);
}
.variant-mecha .capsule-quick-menu .quick-audio-chip.active .quick-audio-dot {
  background: #111318; box-shadow: none;
}
.variant-mecha .island-ctx-menu {
  border-radius: 2px;
  border: 1px solid rgba(245, 158, 11, .52);
  background: #14171f;
  box-shadow: 0 10px 26px rgb(0 0 0 / .58), inset 2px 0 0 rgba(245, 158, 11, .45);
}
.variant-mecha .island-ctx-head,
.variant-mecha .island-ctx-section-label { font-family: var(--font-mono); }
.variant-mecha .island-ctx-menu .island-ctx-item,
.variant-mecha .island-ctx-menu .island-ctx-cat-btn {
  border-radius: 2px;
  clip-path: polygon(4px 0, 100% 0, 100% calc(100% - 4px), calc(100% - 4px) 100%, 0 100%, 0 4px);
}
.variant-mecha .island-ctx-menu .island-ctx-item:hover,
.variant-mecha .island-ctx-menu .island-ctx-cat-btn:hover {
  background: rgba(245, 158, 11, .16);
  border-color: rgba(245, 158, 11, .55);
  color: #fef3c7;
}
.variant-mecha .island-ctx-menu .island-ctx-cat-btn.is-current,
.variant-mecha .island-ctx-menu .island-ctx-item.is-active {
  background: var(--accent);
  color: #111318;
  border-color: var(--accent);
  font-weight: 700;
}
.variant-mecha .island-ctx-menu .island-ctx-item.is-active svg { color: #111318; }
.variant-mecha .island-ctx-menu .island-ctx-item:focus-visible,
.variant-mecha .island-ctx-menu .island-ctx-cat-btn:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px var(--accent), inset 0 0 10px rgba(245, 158, 11, .32);
}
.variant-mecha .island-ctx-menu .island-ctx-cat-btn.is-current:focus-visible {
  outline: none;
  box-shadow: inset 0 0 0 2px #fff7ed;
}
.variant-mecha .app-drag-ghost {
  border-radius: 2px;
  border-color: var(--accent);
  background: #14171f;
  clip-path: polygon(5px 0, 100% 0, 100% calc(100% - 5px), calc(100% - 5px) 100%, 0 100%, 0 5px);
}

/* ==================== 像素掌机（variant-pixel：锯齿外壳、双层液晶内屏与 3D 厚底按键） ==================== */
.island.shape-floating.variant-pixel {
  border-radius: 2px; box-shadow: none;
  clip-path: polygon(
    6px 0, calc(100% - 6px) 0, calc(100% - 6px) 3px, calc(100% - 3px) 3px, calc(100% - 3px) 6px, 100% 6px,
    100% calc(100% - 6px), calc(100% - 3px) calc(100% - 6px), calc(100% - 3px) calc(100% - 3px), calc(100% - 6px) calc(100% - 3px), calc(100% - 6px) 100%,
    6px 100%, 6px calc(100% - 3px), 3px calc(100% - 3px), 3px calc(100% - 6px), 0 calc(100% - 6px),
    0 6px, 3px 6px, 3px 3px, 6px 3px
  );
}
.island.variant-pixel.tucked { clip-path: none; }
.variant-pixel:not(.expanded) .capsule-text { width: 100%; justify-content: space-between; padding: 0 calc(11px + var(--wing-pad-right, 0px)) 0 calc(11px + var(--wing-pad-left, 0px)); font-family: var(--font-mono); font-size: 12px; }
.variant-pixel:not(.expanded) .capsule-label {
  padding: 1px 7px; background: #1c221e; border: 2px solid #0f0d1a; color: #bef264; font-weight: 700;
}
.pixel-hp { color: #a3e635; font-size: 11px; font-weight: 700; }
.pixel-lv { color: #facc15; font-size: 10px; font-weight: 700; }
.variant-pixel .grip {
  width: 34px; height: 4px; border-radius: 0;
  background: repeating-linear-gradient(90deg, #0f0d1a 0 6px, transparent 6px 10px); opacity: .75;
}
.variant-pixel .toolbar { border-bottom: 0; margin-bottom: 8px; padding-bottom: 2px; }
.variant-pixel .mode-selection { display: none; }
.variant-pixel .mode-nav { gap: 4px; padding: 2px 2px 5px; }
.variant-pixel .mode-nav button,
.variant-pixel .round-action,
.variant-pixel .signal-pill {
  border-radius: 0; background: #4a436b; color: #e2e8f0;
  border: 2px solid #0f0d1a; box-shadow: 0 3px 0 #0f0d1a;
}
.variant-pixel .mode-nav button:hover,
.variant-pixel .round-action:hover,
.variant-pixel .signal-pill:hover { background: #5a5280; color: #fff; }
.variant-pixel .tools .round-action[aria-pressed='true'],
.variant-pixel .tools .signal-pill[aria-pressed='true'] {
  background: #facc15;
  color: #0f0d1a;
  border: 2px solid #0f0d1a;
  box-shadow: 0 2px 0 #0f0d1a;
}
.variant-pixel .tools .round-action[aria-pressed='true']:hover,
.variant-pixel .tools .signal-pill[aria-pressed='true']:hover {
  background: #fde047;
  color: #0f0d1a;
}
.variant-pixel .mode-nav .selected {
  background: var(--accent); color: #0f0d1a;
  box-shadow: 0 2px 0 #0f0d1a;
}
.variant-pixel .mode-nav .selected svg { color: #0f0d1a; }
.variant-pixel .mode-nav button:active,
.variant-pixel .round-action:active { box-shadow: none; }
.variant-pixel .island-content {
  background: #1c221e; border: 2px solid #0f0d1a; padding: 10px;
  box-shadow: inset 0 3px 0 rgba(0, 0, 0, .45);
}
.variant-pixel .categories button {
  border-radius: 0; font-family: var(--font-mono); font-size: 12px;
  background: #2b352e; border: 2px solid #0f0d1a; box-shadow: 0 2px 0 #0f0d1a; color: #cbd5e1;
}
.variant-pixel .categories .selected { background: #facc15; color: #0f0d1a; border-color: #0f0d1a; box-shadow: 0 1px 0 #0f0d1a; }
.variant-pixel .app-tile {
  border-radius: 0; background: #2b352e; border: 2px solid #0f0d1a; box-shadow: 0 3px 0 #0f0d1a;
}
.variant-pixel .app-tile:hover { background: #36443a; border-color: #0f0d1a; }
.variant-pixel .app-tile:active { box-shadow: none; }
.variant-pixel .feature-pane { --r-chip: 0px; --r-tile: 0px; font-family: var(--font-mono); }
.variant-pixel .feature-pane :deep(.search),
.variant-pixel .feature-pane :deep(.pause),
.variant-pixel .feature-pane :deep(.seg),
.variant-pixel .feature-pane :deep(.seg-btn),
.variant-pixel .feature-pane :deep(.snippet-input),
.variant-pixel .feature-pane :deep(.snippet-select),
.variant-pixel .feature-pane :deep(.textarea) {
  border-radius: 0; border: 2px solid #0f0d1a; background: #252e27; box-shadow: inset 0 2px 0 rgba(0, 0, 0, .35);
}
.variant-pixel .feature-pane :deep(.seg-btn.is-active) {
  background: transparent; color: #0f0d1a; border-color: transparent; box-shadow: none;
}
.variant-pixel .feature-pane :deep(.seg-btn.is-active .mode-seg-pill) {
  border-radius: 0; background: var(--accent); border: 2px solid #0f0d1a; box-shadow: none;
}
.variant-pixel .feature-pane :deep(.seg-btn.is-active .seg-count) {
  background: #0f0d1a; color: #facc15; border-radius: 0;
}
.variant-pixel .feature-pane :deep(.row) {
  border-radius: 0; border: 2px solid #0f0d1a; background: #252e27; margin-bottom: 4px;
}
.variant-pixel .feature-pane :deep(.row.is-active) {
  background: var(--accent); color: #0f0d1a; box-shadow: none;
}
.variant-pixel .feature-pane :deep(.row.is-active .row-title),
.variant-pixel .feature-pane :deep(.row.is-active .row-meta-text),
.variant-pixel .feature-pane :deep(.row.is-active .snippet-title-text) { color: #0f0d1a; }
.variant-pixel .feature-pane :deep(.row.is-active .thumb) { background: #0f0d1a; color: #a3e635; border-color: #0f0d1a; }
.variant-pixel .feature-pane :deep(.row.is-active .index-kbd),
.variant-pixel .feature-pane :deep(.row.is-active .smart-tag) { background: #0f0d1a; color: #facc15; border-color: #0f0d1a; opacity: 1; }
.variant-pixel .feature-pane :deep(.row.is-active .row-actions .chip) {
  background: #0f0d1a; color: #facc15; border: 1.5px solid #0f0d1a;
}
.variant-pixel .feature-pane :deep(.row.is-active .row-actions .chip:disabled) {
  background: #1c221e; color: #cbd5e1; border-color: #0f0d1a;
}
.variant-pixel .feature-pane :deep(.row.is-active .row-actions .icon-btn) { color: #0f0d1a; }
.variant-pixel .feature-pane :deep(.row.is-active .row-actions .icon-btn:hover) { background: rgba(15, 13, 26, .16); color: #0f0d1a; }
.variant-pixel .capsule-badge {
  border-radius: 0; border-width: 1.5px; font-family: var(--font-mono); background: #141915;
}
.variant-pixel .capsule-quick-menu {
  border-top: 2px solid #0f0d1a; background: #2b2742;
}
.variant-pixel .capsule-quick-menu button {
  border-radius: 0; border: 2px solid #0f0d1a; background: #4a436b; color: #f8fafc;
  box-shadow: 0 2px 0 #0f0d1a; font-family: var(--font-mono);
}
.variant-pixel .capsule-quick-menu button:hover:not(:disabled) {
  background: #5b5282; color: #ffffff; border-color: #0f0d1a;
}
.variant-pixel .capsule-quick-menu .quick-audio-row {
  border-top: 2px solid #0f0d1a;
}
.variant-pixel .capsule-quick-menu .quick-audio-chip {
  border-radius: 0; font-family: var(--font-mono);
}
.variant-pixel .capsule-quick-menu .quick-audio-chip.active {
  background: var(--accent); color: #0f0d1a; border-color: #0f0d1a; font-weight: 700; box-shadow: 0 1px 0 #0f0d1a;
}
.variant-pixel .capsule-quick-menu .quick-audio-chip.active .quick-audio-dot {
  border-radius: 0; background: #0f0d1a; box-shadow: none;
}
.variant-pixel .island-ctx-menu {
  border-radius: 0;
  border: 2px solid #0f0d1a;
  background: #2b2742;
  box-shadow: 3px 3px 0 #0f0d1a;
  font-family: var(--font-mono);
}
.variant-pixel .island-ctx-head { color: #facc15; }
.variant-pixel .island-ctx-section-label { color: #a3e635; }
.variant-pixel .island-ctx-sep { height: 2px; background: #0f0d1a; }
.variant-pixel .island-ctx-menu .island-ctx-item,
.variant-pixel .island-ctx-menu .island-ctx-cat-btn {
  border-radius: 0;
  border: 1.5px solid transparent;
  background: #1c221e;
  color: #e2e8f0;
}
.variant-pixel .island-ctx-menu .island-ctx-item:hover,
.variant-pixel .island-ctx-menu .island-ctx-cat-btn:hover {
  background: #4a436b;
  border-color: #0f0d1a;
  color: #ffffff;
}
.variant-pixel .island-ctx-menu .island-ctx-cat-btn.is-current,
.variant-pixel .island-ctx-menu .island-ctx-item.is-active {
  background: #facc15;
  color: #0f0d1a;
  border-color: #0f0d1a;
  font-weight: 700;
}
.variant-pixel .island-ctx-menu .island-ctx-item svg { color: #a3e635; }
.variant-pixel .island-ctx-menu .island-ctx-item:hover svg { color: #ffffff; }
.variant-pixel .island-ctx-menu .island-ctx-item.is-active svg { color: #0f0d1a; }
.variant-pixel .app-drag-ghost {
  border-radius: 0;
  border: 2px solid #0f0d1a;
  background: #2b2742;
  color: #facc15;
  box-shadow: 3px 3px 0 #0f0d1a;
  font-family: var(--font-mono);
}

.dismiss-handle {
  position: absolute; left: 0; right: 0; bottom: 0; z-index: 4;
  display: flex; align-items: center; justify-content: center;
  height: 18px; width: 100%; padding: 0; border: 0; background: transparent;
  color: var(--text); cursor: grab; touch-action: none; user-select: none;
}
.dismiss-handle::before {
  content: ''; position: absolute; left: 0; right: 0; top: -4px; bottom: 0;
}
.dismiss-handle:active, .dismiss-handle.dragging { cursor: grabbing; }
.dismiss-pill {
  position: relative; z-index: 1;
  width: 40px; height: 3.5px; border-radius: 999px;
  background: currentColor; opacity: .22;
  transition: width 150ms cubic-bezier(.22, 1, .36, 1), opacity 140ms ease, background-color 140ms ease, transform 150ms cubic-bezier(.22, 1, .36, 1);
}
@media (hover: hover) and (pointer: fine) {
  .dismiss-handle:hover .dismiss-pill { width: 52px; opacity: .52; }
}
.dismiss-handle.dragging .dismiss-pill { width: 56px; opacity: .68; transform: translateY(-1px); }
.dismiss-handle.ready .dismiss-pill { background: var(--accent); opacity: .92; width: 62px; }
.variant-mecha .dismiss-pill,
.variant-pixel .dismiss-pill,
.variant-blueprint .dismiss-pill { border-radius: 0; }

.reduced :deep(*), .reduced :deep(*::before), .reduced :deep(*::after) { transition: none !important; animation: none !important; filter: none !important; }
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation:none !important; filter: none !important; } }
@media (prefers-contrast: more) {
  .mode-selection, .categories .selected { box-shadow: inset 0 0 0 2px var(--accent); }
}

/* 高权重拖拽占位与插入竖线收口：置于全部主题规则之后，确保四大主力主题下拖拽反馈绝不被覆写 */
.island .app-grid .app-tile.is-drag-source,
.island .app-grid .app-tile.is-drag-source:hover {
  opacity: .34;
  border-style: dashed;
  border-color: var(--accent);
  box-shadow: none;
}
.island .app-grid .app-tile.is-drag-over-before,
.island .app-grid .app-tile.is-drag-over-before:hover {
  border-style: solid;
  border-color: var(--accent);
  background: var(--accent-weak);
  box-shadow: inset 3px 0 0 var(--accent);
}
.island .app-grid .app-tile.is-drag-over-after,
.island .app-grid .app-tile.is-drag-over-after:hover {
  border-style: solid;
  border-color: var(--accent);
  background: var(--accent-weak);
  box-shadow: inset -3px 0 0 var(--accent);
}
.island.variant-pixel .app-grid .app-tile.is-drag-source,
.island.variant-pixel .app-grid .app-tile.is-drag-source:hover {
  opacity: .42;
  background: #1c221e;
  border: 2px dashed #facc15;
  box-shadow: none;
}
.island.variant-pixel .app-grid .app-tile.is-drag-over-before,
.island.variant-pixel .app-grid .app-tile.is-drag-over-before:hover {
  border: 2px solid #0f0d1a;
  background: #36443a;
  box-shadow: 0 3px 0 #0f0d1a, inset 4px 0 0 #a3e635;
}
.island.variant-pixel .app-grid .app-tile.is-drag-over-after,
.island.variant-pixel .app-grid .app-tile.is-drag-over-after:hover {
  border: 2px solid #0f0d1a;
  background: #36443a;
  box-shadow: 0 3px 0 #0f0d1a, inset -4px 0 0 #a3e635;
}
</style>

<style scoped>
.expanded-content.fixed-search { display: flex; flex-direction: column; overflow: hidden; }
.fixed-search .island-chrome { flex: none; }
.fixed-search .island-content { min-height: 0; display: flex; flex-direction: column; }
.fixed-search .feature-pane { min-height: 0; overflow: hidden; scrollbar-gutter: auto; display: flex; flex-direction: column; }
.fixed-search .feature-pane :deep(.pop) { height: 420px; min-height: 0; max-height: 420px; }
</style>

<!-- 各套特色主题的灵动岛外形（每套主题在自己的标记块内实现） -->
<style scoped src="./bold-variants.css"></style>
<style scoped src="./letterpress-variants.css"></style>
<style scoped src="./clay-variants.css"></style>
<style scoped src="./cassette-variants.css"></style>
<style scoped src="./bamboo-variants.css"></style>
<style scoped src="./racing-variants.css"></style>
