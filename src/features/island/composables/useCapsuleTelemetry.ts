import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
import type { IconName } from '@/components/icon-data'
import { shelf } from '@/features/files/shelf'
import type { MailNotice } from '@/features/mail/mail'
import {
  calcTaskProgress,
  capsuleTaskText,
  extractKeyLogSummary,
  formatMinuteDuration,
  resolvePackPhase,
  type TaskState
} from '@/features/pack/useTaskRunner'
import {
  invokeHost,
  listenHost,
  type OrcaStatusSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'
import { animateScrambleText } from '@/lib/gsapMotion'
import { pushToast, state } from '@/store'
import type { NotificationPulseItem } from '../notificationPulse'
import type { formatQuestionCapsulePrompt } from '../orcaActivity'
import {
  buildTelemetryReadout,
  countTelemetryMetrics,
  normalizeTelemetryPrefs,
  normalizeTelemetryStyle,
  stepSmartTelemetry,
  type TelemetrySnapshot
} from '../telemetryReadout'

export type HostFeedbackPayload = string | { kind?: string; label?: string; tooltip?: string; urgent?: boolean }

export interface CapsuleBadgeItem {
  id: string
  icon: IconName
  text: string
  title: string
  /** 无障碍读屏文案（紧凑图标态无正文时提供完整状态说明） */
  ariaLabel?: string
  /** 极简呼吸图标指示态（如 Orca 工作中，避免直白大段文字撑胖胶囊） */
  compactIndicator?: boolean
  /** 多并发任务计数角标（>1 时在图标旁极简展示数字） */
  count?: number
  /** 外设电量轻盈微电槽元数据（键盘/鼠标专属渲染） */
  peripheral?: {
    kind: 'keyboard' | 'mouse'
    percent: number
    charging: boolean
    low: boolean
  }
  tone?: 'accent' | 'paused' | 'warn' | 'charging' | 'orca-working' | 'orca-waiting' | 'orca-blocked'
  action?: 'focus-orca' | 'pulse-badge'
}

export interface CapsuleStatusView {
  text: string
  ariaText?: string
  tooltip?: string
  icon: IconName | null
  kind: string
  projectName?: string
  statusLabel?: string
  oneLineSummary?: string
}

export interface UseCapsuleTelemetryOptions {
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 紧急提醒标志（与宿主外层 tucked 状态共享，消除初始化时序环）。 */
  urgentFeedback: Ref<boolean>
  /** 获取当前是否处于细线收起态（通过 getter 解耦初始化顺序）。 */
  isTucked: () => boolean
  /** 当前正在展示的阻塞直答/审批项。 */
  blockingApproval: ComputedRef<{ kind: string; title: string } | null>
  /** 收起态待回答轻提示摘要。 */
  questionCapsulePrompt: ComputedRef<ReturnType<typeof formatQuestionCapsulePrompt>>
  /** 待处理提问数量。 */
  pendingPromptCount: ComputedRef<number>
  /** 当前活跃的 6.18s 通知脉冲。 */
  activePulseBanner: ComputedRef<NotificationPulseItem | null>
  /** 脉冲坍缩后的静默未读角标。 */
  silentPulseBadge: ComputedRef<NotificationPulseItem | null>
  /** 获取 Orca 双账号微卡是否打开（通过 getter 解耦初始化顺序）。 */
  isOrcaAccountCardOpen: () => boolean
  /** 当前是否有刚捕获的剪贴板截图待一键识字。 */
  quickOcrClip: Ref<{ clipId: string } | null>
  /** 当前是否有可一键直拷的邮件验证码。 */
  quickMailCode: ComputedRef<MailNotice | null>
  /** 未读新邮件列表。 */
  newMail: ComputedRef<MailNotice[]>
  /** 邮件摘要文案。 */
  mailSummary: ComputedRef<string>
  /** 文件拖入悬停标记。 */
  receivingFiles: Ref<boolean>
  /** 打包/联调任务状态。 */
  runTask: Ref<TaskState>
  /** 打包/联调实时日志。 */
  runLog: Ref<string[]>
  /** 打包/联调已运行时长（ms）。 */
  runElapsed: Ref<number>
  /** 是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 外壳几何动画是否进行中。 */
  geometryMoving: Ref<boolean>
  /** 预览页传入的模拟反馈。 */
  previewFeedback: () => { kind: string; sequence: number } | undefined
  /** 预览页传入的模拟遥测样本。 */
  previewTelemetry: () => TelemetrySnapshot | null | undefined
  /** 预览页传入的模拟 Orca 状态快照。 */
  previewOrcaStatus?: () => OrcaStatusSnapshot | null | undefined
  /** 预览页传入的模拟外设电量列表。 */
  previewPeripherals?: () => PeripheralBattery[] | null | undefined
  /** 四维日常生命感：是否由右侧小圆岛接管 Orca 指示器（接管时隐藏冗余内联徽标）。 */
  isOrcaSatelliteActive?: () => boolean
  /** 四维日常生命感：当前是否正在播放瞬态生命回执（复制/音量/分流/任务完成）。 */
  hasLivingReceipt?: () => boolean
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

function formatTime(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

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

/**
 * 灵动岛胶囊时钟、原位反馈、遥测微读数、外设/Orca 状态徽标、打包进度副条与状态文案计算。
 */
export function useCapsuleTelemetry(options: UseCapsuleTelemetryOptions) {
  const {
    isDesktop,
    expanded,
    urgentFeedback,
    isTucked,
    blockingApproval,
    questionCapsulePrompt,
    pendingPromptCount,
    activePulseBanner,
    silentPulseBadge,
    isOrcaAccountCardOpen,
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
    previewFeedback,
    previewTelemetry,
    previewOrcaStatus,
    previewPeripherals,
    isOrcaSatelliteActive,
    hasLivingReceipt,
    isDisposed
  } = options

  const appearance = computed(() => state.ui.islandAppearance)
  const clockText = ref(formatTime())
  const feedbackText = ref('')
  const feedbackTooltip = ref('')
  const feedbackIsError = ref(false)

  let clockTimer: ReturnType<typeof setTimeout> | undefined
  let feedbackTimer: ReturnType<typeof setTimeout> | undefined
  let packHighlightTimer: ReturnType<typeof setTimeout> | undefined
  let stopFeedback: (() => void) | undefined
  let stopTelemetry: (() => void) | undefined
  let stopPeripherals: (() => void) | undefined
  let stopOrcaStatus: (() => void) | undefined

  function updateClock(): void {
    clearTimeout(clockTimer)
    clockText.value = formatTime()
    clockTimer = setTimeout(updateClock, 60000 - Date.now() % 60000 + 20)
  }

  function clearFeedback(): void {
    clearTimeout(feedbackTimer)
    feedbackText.value = ''
    feedbackTooltip.value = ''
    feedbackIsError.value = false
  }

  function showFeedback(kind: string, customLabel?: string, customTooltip?: string, urgent = false): void {
    const isUrgent = urgent || kind === 'battery-low' || kind === 'battery-critical' || kind === 'gpu-overheat'
    if (isTucked() && !isUrgent) return
    if (!customLabel && !['copied', 'translated', 'translation-error'].includes(kind)) return
    const isError =
      kind === 'translation-error' ||
      kind === 'task-error' ||
      kind === 'task-cancelled' ||
      kind === 'app-error' ||
      kind === 'battery-low' ||
      kind === 'battery-critical' ||
      kind === 'gpu-overheat'
    const resolvedLabel = customLabel ?? (kind === 'copied' ? '已复制' : kind === 'translated' ? '翻译完成' : '翻译失败')
    // 展开态反馈严禁出现在面板顶部抓手区，统一分流至岛内底部轻量内联提示条，绝不弹出独立 Toast 窗。
    if (expanded.value) {
      pushToast(resolvedLabel, isError ? 'error' : 'success')
      return
    }
    clearTimeout(feedbackTimer)
    urgentFeedback.value = isUrgent && !expanded.value
    feedbackIsError.value = isError
    feedbackText.value = resolvedLabel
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

  const packStripDismissedKey = ref('')
  const packHighlightTone = ref<'success' | 'error' | null>(null)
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

  watch(isTucked, value => {
    if (value) {
      telemetryHold.value = 0
      telemetryActive.value = false
    }
  })

  const telemetryReadout = computed(() =>
    telemetryActive.value ? buildTelemetryReadout(telemetrySample.value, telemetryPrefs.value) : null
  )
  const telemetryStyle = computed(() => normalizeTelemetryStyle(appearance.value.telemetryStyle))
  // 收起态「单主角」严格互斥优先级：
  // 阻断审批/待回答提问 > 打包/翻译/拖入处理中 > 6.18s 通知脉冲 > 瞬态生命回执 > 传统反馈提示 > 截图快捷[识字][贴图]/验证码直拷 > 常态遥测/时钟
  const translationBusy = computed(() =>
    Math.max(state.ui.translationPending, state.translation.status === 'loading' ? 1 : 0) > 0
  )
  const hasWorkingTask = computed(() =>
    runTask.value.stage === 'running' ||
    receivingFiles.value ||
    shelf.busy ||
    translationBusy.value
  )
  const hasHighPriorityCapsuleHero = computed(() =>
    Boolean(
      blockingApproval.value ||
      questionCapsulePrompt.value ||
      hasWorkingTask.value ||
      activePulseBanner.value ||
      hasLivingReceipt?.() ||
      feedbackText.value
    )
  )
  const showQuickOcr = computed(() =>
    !expanded.value &&
    !isTucked() &&
    !isOrcaAccountCardOpen() &&
    !hasHighPriorityCapsuleHero.value &&
    !!quickOcrClip.value
  )

  const capsuleStatus = computed<CapsuleStatusView>(() => {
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
      const icon: IconName = p.source === 'orca' ? 'bot' : p.source === 'mail' ? 'mail' : p.source === 'wechat' ? 'wechat' : 'check'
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
        ariaText: '检测到新截图，可点击右侧识字或贴图按钮快速处理',
        tooltip: '刚捕获新截图 · 点击右侧「识字」或「贴图」快速处理',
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

  /** 霓虹招牌随胶囊状态切换，只做装饰，读屏仍以状态文字为准。 */
  const neonSign = computed(() =>
    ({ working: '加班中', paused: '打烊', feedback: '好嘞', mail: '来信', approval: '请示', files: '寄存', 'quick-ocr': '识字' } as Record<string, string>)[capsuleStatus.value.kind] ?? '营业中'
  )

  /** 收起态右侧副舱徽标：与时钟/微读数并存，不再互相挤掉。 */
  const capsuleBadges = computed<CapsuleBadgeItem[]>(() => {
    if (expanded.value || isTucked() || blockingApproval.value || questionCapsulePrompt.value || receivingFiles.value || shelf.busy || feedbackText.value || showQuickOcr.value || activePulseBanner.value) return []
    const list: CapsuleBadgeItem[] = []
    if (
      !isOrcaSatelliteActive?.() &&
      orcaStatus.value.enabled &&
      orcaStatus.value.running &&
      orcaStatus.value.phase !== 'idle' &&
      orcaStatus.value.label
    ) {
      const phase = orcaStatus.value.phase
      const tooltipText = orcaStatus.value.tooltip || `${orcaStatus.value.label} · 点击切回 Orca`
      if (phase === 'working') {
        // 工作中改为克制精致的呼吸图标指示器，详细状态保留在悬停 tooltip 中，避免「Orca 思考中」直白文案撑胖胶囊。
        list.push({
          id: 'orca-status',
          icon: 'bot',
          text: '',
          compactIndicator: true,
          count: orcaStatus.value.workingCount > 1 ? orcaStatus.value.workingCount : undefined,
          ariaLabel: tooltipText,
          title: tooltipText,
          tone: 'orca-working',
          action: 'focus-orca'
        })
      } else {
        const count = phase === 'blocked' ? orcaStatus.value.blockedCount : orcaStatus.value.waitingCount
        const compactLabel = phase === 'blocked'
          ? (count > 1 ? `待处理·${count}` : '待处理')
          : (count > 1 ? `待回复·${count}` : '待回复')
        list.push({
          id: 'orca-status',
          icon: 'bot',
          text: compactLabel,
          ariaLabel: tooltipText,
          title: tooltipText,
          tone: phase === 'blocked' ? 'orca-blocked' : 'orca-waiting',
          action: 'focus-orca'
        })
      }
    }
    for (const dev of visiblePeripherals.value.slice(0, 2)) {
      const pct = Math.max(0, Math.min(100, Math.round(dev.percent)))
      const low = !dev.charging && pct <= 20
      const tone = dev.charging ? 'charging' : low ? 'paused' : pct <= 35 ? 'warn' : undefined
      list.push({
        id: `periph-${dev.id}`,
        icon: dev.kind === 'keyboard' ? 'keyboard' : 'mouse',
        text: `${pct}%${dev.charging ? '⚡' : ''}`,
        title: peripheralTooltip(dev),
        tone,
        peripheral: {
          kind: dev.kind,
          percent: pct,
          charging: Boolean(dev.charging),
          low
        }
      })
    }
    if (newMail.value.length && !quickMailCode.value) {
      list.push({ id: 'mail', icon: 'mail', text: String(newMail.value.length), title: mailSummary.value || '未读邮件', tone: 'accent' })
    }
    if (state.ui.paused) {
      list.push({ id: 'paused', icon: 'pause', text: '暂停', title: '剪贴板已暂停记录', tone: 'paused' })
    }
    if (silentPulseBadge.value) {
      const p = silentPulseBadge.value
      const alreadyCovered =
        (p.source === 'mail' && list.some(item => item.id === 'mail')) ||
        (p.source === 'orca' && list.some(item => item.id === 'orca-status')) ||
        (p.source === 'wechat' && state.ui.wechatEnabled && state.ui.wechatAttention)
      if (!alreadyCovered) {
        list.push({
          id: `pulse-badge-${p.source}`,
          icon: p.source === 'orca' ? 'bot' : p.source === 'mail' ? 'mail' : p.source === 'wechat' ? 'wechat' : 'info',
          text: p.count > 1 ? String(p.count) : '•',
          title: `${p.tooltip || p.summary}（点击查看）`,
          tone: p.tone === 'warning' ? 'orca-blocked' : p.tone === 'success' ? 'charging' : 'accent',
          action: 'pulse-badge'
        })
      }
    }
    return list
  })

  const showQuickCode = computed(() =>
    !expanded.value &&
    !isTucked() &&
    !isOrcaAccountCardOpen() &&
    !hasHighPriorityCapsuleHero.value &&
    !showQuickOcr.value &&
    !!quickMailCode.value
  )
  const showPackStrip = computed(() =>
    !expanded.value &&
    !isTucked() &&
    !blockingApproval.value &&
    !isOrcaAccountCardOpen() &&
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

  watch(previewFeedback, value => {
    if (isDesktop || !value) return
    clearFeedback()
    if (value.kind) showFeedback(value.kind)
  })

  watch(previewTelemetry, value => {
    if (!isDesktop) applyTelemetrySample(value ?? null)
  }, { immediate: true })

  if (previewOrcaStatus) {
    watch(previewOrcaStatus, value => {
      if (isDesktop) return
      orcaStatus.value = value ?? {
        enabled: false,
        running: false,
        workingCount: 0,
        blockedCount: 0,
        waitingCount: 0,
        phase: 'idle',
        label: '',
        tooltip: ''
      }
    }, { immediate: true })
  }

  if (previewPeripherals) {
    watch(previewPeripherals, value => {
      if (isDesktop) return
      peripheralDevices.value = value ? [...value] : []
    }, { immediate: true })
  }

  const isNoticeStatus = computed(() => capsuleStatus.value.kind !== 'idle' && capsuleStatus.value.kind !== 'telemetry')
  const orbitActive = computed(() =>
    !motionReduced.value &&
    !isTucked() &&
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
    if (motionReduced.value || isTucked()) return 'idle'
    if (capsuleStatus.value.kind === 'question' || pendingPromptCount.value > 0) return 'question'
    if (capsuleStatus.value.kind === 'working' || runTask.value.stage === 'running') return 'working'
    if (expanded.value && geometryMoving.value) return 'expanding'
    return 'idle'
  })

  onMounted(() => {
    updateClock()
    document.addEventListener('visibilitychange', updateClock)
    void listenHost<HostFeedbackPayload>('island-feedback', handleHostFeedback).then(off => {
      if (isDisposed()) off()
      else stopFeedback = off
    }).catch(() => pushToast('胶囊操作提示暂不可用', 'error'))
    void listenHost<TelemetrySnapshot>('island-telemetry', applyTelemetrySample).then(off => {
      if (isDisposed()) off()
      else stopTelemetry = off
    }).catch(() => {})
    if (isDesktop) {
      void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries').then(snap => {
        if (!isDisposed()) peripheralDevices.value = snap.devices
      }).catch(() => {})
      void listenHost<PeripheralBatterySnapshot>('island-peripherals', snap => {
        if (!isDisposed()) peripheralDevices.value = snap.devices
      }).then(off => {
        if (isDisposed()) off()
        else stopPeripherals = off
      }).catch(() => {})
      void invokeHost<OrcaStatusSnapshot>('orca_status').then(snap => {
        if (!isDisposed()) orcaStatus.value = snap
      }).catch(() => {})
      void listenHost<OrcaStatusSnapshot>('island-orca-status', snap => {
        if (!isDisposed()) orcaStatus.value = snap
      }).then(off => {
        if (isDisposed()) off()
        else stopOrcaStatus = off
      }).catch(() => {})
    }
  })

  onBeforeUnmount(() => {
    clearTimeout(clockTimer)
    clearTimeout(feedbackTimer)
    clearTimeout(packHighlightTimer)
    stopFeedback?.()
    stopTelemetry?.()
    stopPeripherals?.()
    stopOrcaStatus?.()
    document.removeEventListener('visibilitychange', updateClock)
  })

  return {
    appearance,
    clockText,
    feedbackText,
    feedbackTooltip,
    feedbackIsError,
    urgentFeedback,
    packStripDismissedKey,
    packHighlightTone,
    packInfoTextEl,
    runKey,
    runProgress,
    runPercentText,
    runOvertime,
    runDurationMinuteText,
    packPhase,
    runLatestLog,
    packLiveBadge,
    packLiveSummary,
    telemetrySample,
    peripheralDevices,
    orcaStatus,
    showPeripherals,
    visiblePeripherals,
    telemetryPrefs,
    telemetryReadout,
    telemetryStyle,
    showQuickOcr,
    showQuickCode,
    showPackStrip,
    hasWorkingTask,
    hasHighPriorityCapsuleHero,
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
    clearFeedback,
    applyTelemetrySample
  }
}
