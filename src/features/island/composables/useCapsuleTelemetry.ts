import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { IconName } from '@/components/icon-data'
import { useShelfStore } from '@/features/files/shelf'
import type { MailNotice } from '@/features/mail/mail'
import { formatMailSenderLabel } from '@/features/mail/mailFormat'
import {
  calcTaskProgress,
  capsuleTaskText,
  extractKeyLogSummary,
  formatMinuteDuration,
  resolvePackPhase,
  type TaskState
} from '@/features/pack/useTaskRunner'
import {
  EMPTY_WEATHER,
  getWeatherSnapshot,
  invokeHost,
  listenHost,
  onWeatherChanged,
  type OrcaStatusSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot,
  type WeatherSnapshot
} from '@/lib/desktop/desktop'
import { animateScrambleText } from '@/lib/gsapMotion'
import {
  emitIslandSoundEvent,
  type IslandSoundEventKind
} from '@/lib/islandSoundEvents'
import { pushToast, useHubStore } from '@/store'
import { HIGH_SPEED_DOWNLOAD_BPS } from '../livingMotion'
import type { NotificationPulseItem } from '../notificationPulse'
import type { formatQuestionCapsulePrompt } from '../orcaActivity'
import {
  areTelemetryReadoutsVisuallyEqual,
  buildTelemetryReadout,
  countTelemetryMetrics,
  normalizeTelemetryPrefs,
  normalizeTelemetryStyle,
  stepSmartTelemetry,
  type TelemetryReadout,
  type TelemetrySnapshot
} from '../telemetryReadout'

export type HostFeedbackPayload =
  | string
  | { kind?: string; label?: string; tooltip?: string; urgent?: boolean }

export interface CapsuleBadgeItem {
  id: string
  icon: IconName
  text: string
  title: string
  ariaLabel?: string
  compactIndicator?: boolean
  count?: number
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
  expanded: boolean
  urgentFeedback: boolean
  setUrgentFeedback: (value: boolean) => void
  tucked: boolean
  blockingApproval: { kind: string; title: string } | null
  questionCapsulePrompt: ReturnType<typeof formatQuestionCapsulePrompt>
  pendingPromptCount: number
  activePulseBanner: NotificationPulseItem | null
  silentPulseBadge: NotificationPulseItem | null
  quickOcrClip: { clipId: string } | null
  quickMailCode: MailNotice | null
  receivingFiles: boolean
  runTask: TaskState
  runLog: string[]
  runElapsed: number
  runNowMs?: number
  motionReduced: boolean
  geometryMoving: boolean
  isOrcaSatelliteActive?: boolean
  hasLivingReceipt?: boolean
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

const EMPTY_ORCA_STATUS: OrcaStatusSnapshot = {
  enabled: false,
  running: false,
  workingCount: 0,
  blockedCount: 0,
  waitingCount: 0,
  phase: 'idle',
  label: '',
  tooltip: ''
}

/**
 * 灵动岛胶囊时钟、原位反馈、遥测微读数、外设/Orca 状态徽标、打包进度副条与状态文案计算。
 */
export function useCapsuleTelemetry(options: UseCapsuleTelemetryOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const appearance = useHubStore((s) => s.ui.islandAppearance)
  const appearanceRef = useRef(appearance)
  appearanceRef.current = appearance
  const toasts = useHubStore((s) => s.toasts)
  const paused = useHubStore((s) => s.ui.paused)
  const translationPending = useHubStore((s) => s.ui.translationPending)
  const translationStatus = useHubStore((s) => s.translation.status)
  const wechatEnabled = useHubStore((s) => s.ui.wechatEnabled)
  const wechatAttention = useHubStore((s) => s.ui.wechatAttention)
  const shelfBusy = useShelfStore((s) => s.busy)
  const shelfActivity = useShelfStore((s) => s.activity)

  const [clockText, setClockText] = useState(formatTime)
  const [feedbackText, setFeedbackText] = useState('')
  const [feedbackTooltip, setFeedbackTooltip] = useState('')
  const [feedbackIsError, setFeedbackIsError] = useState(false)
  const [packStripDismissedKey, setPackStripDismissedKey] = useState('')
  const [packHighlightTone, setPackHighlightTone] = useState<'success' | 'error' | null>(null)
  const packInfoTextRef = useRef<HTMLElement | null>(null)

  const [telemetrySample, setTelemetrySample] = useState<TelemetrySnapshot | null>(null)
  const [weatherSnapshot, setWeatherSnapshot] = useState<WeatherSnapshot>(EMPTY_WEATHER)
  const [peripheralDevices, setPeripheralDevices] = useState<PeripheralBattery[]>([])
  const [orcaStatus, setOrcaStatus] = useState<OrcaStatusSnapshot>(EMPTY_ORCA_STATUS)
  const [telemetryActive, setTelemetryActive] = useState(false)

  const telemetryHoldRef = useRef(0)
  const telemetrySampleRef = useRef<TelemetrySnapshot | null>(null)
  const stabilizedReadoutRef = useRef<TelemetryReadout | null>(null)
  const disposedRef = useRef(false)
  const clockTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const packHighlightTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastHandledToastIdRef = useRef(0)
  const prevRunStageRef = useRef(options.runTask.stage)

  const telemetryPrefs = useMemo(() => normalizeTelemetryPrefs(appearance), [appearance])
  const telemetryPrefsRef = useRef(telemetryPrefs)
  telemetryPrefsRef.current = telemetryPrefs

  const clearFeedback = useCallback(() => {
    clearTimeout(feedbackTimerRef.current)
    setFeedbackText('')
    setFeedbackTooltip('')
    setFeedbackIsError(false)
  }, [])

  const showFeedback = useCallback(
    (
      kind: string,
      customLabel?: string,
      customTooltip?: string,
      urgent = false,
      durationMs?: number
    ) => {
      const cur = optsRef.current
      const isUrgent =
        urgent || kind === 'battery-low' || kind === 'battery-critical' || kind === 'gpu-overheat'
      if (cur.tucked && !isUrgent) return
      if (!customLabel && !['copied', 'translated', 'translation-error'].includes(kind)) return
      const isError =
        kind === 'translation-error' ||
        kind === 'task-error' ||
        kind === 'task-cancelled' ||
        kind === 'app-error' ||
        kind === 'battery-low' ||
        kind === 'battery-critical' ||
        kind === 'gpu-overheat'
      const resolvedLabel =
        customLabel ??
        (kind === 'copied' ? '已复制' : kind === 'translated' ? '翻译完成' : '翻译失败')
      const mapFeedbackToSoundKind = (k: string, errFlag: boolean): IslandSoundEventKind => {
        if (k === 'copied') return 'copy-success'
        if (k === 'translated') return 'translated'
        if (k === 'translation-error') return 'translation-error'
        if (k === 'task-done') return 'pack-done'
        if (k === 'task-error' || k === 'task-cancelled') return 'pack-error'
        if (k === 'battery-low' || k === 'battery-critical' || k === 'gpu-overheat') {
          return k === 'battery-low' ? 'alert-warning' : 'alert-error'
        }
        return errFlag ? 'alert-error' : 'notification-received'
      }
      if (cur.expanded) {
        // 展开态严禁把反馈转成遮挡顶栏 9 分类的浮条，改为发射音效事件供批次 2 提示音引擎订阅
        emitIslandSoundEvent(mapFeedbackToSoundKind(kind, isError), {
          summary: resolvedLabel,
          source: kind,
          expanded: true
        })
        return
      }
      emitIslandSoundEvent(mapFeedbackToSoundKind(kind, isError), {
        summary: resolvedLabel,
        source: kind,
        expanded: false
      })
      clearTimeout(feedbackTimerRef.current)
      cur.setUrgentFeedback(isUrgent && !cur.expanded)
      setFeedbackIsError(isError)
      setFeedbackText(resolvedLabel)
      setFeedbackTooltip(customTooltip ?? '')
      const duration =
        typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
          ? durationMs
          : isUrgent
            ? 4200
            : kind.startsWith('task-') || kind === 'app-error'
              ? 3400
              : kind === 'copied'
                ? 1650
                : 2400
      feedbackTimerRef.current = setTimeout(() => {
        setFeedbackText('')
        setFeedbackTooltip('')
        setFeedbackIsError(false)
        optsRef.current.setUrgentFeedback(false)
      }, duration)
    },
    []
  )

  const handleHostFeedback = useCallback(
    (payload: HostFeedbackPayload) => {
      const cur = optsRef.current
      if (typeof payload === 'string') {
        if (cur.expanded) {
          const soundKind: IslandSoundEventKind =
            payload === 'copied'
              ? 'copy-success'
              : payload === 'translated'
                ? 'translated'
                : payload === 'translation-error'
                  ? 'translation-error'
                  : 'notification-received'
          emitIslandSoundEvent(soundKind, { source: payload, expanded: true })
        } else {
          showFeedback(payload)
        }
        return
      }
      if (!payload || typeof payload !== 'object') return
      const kind = payload.kind || 'copied'
      const isError =
        kind === 'translation-error' ||
        kind === 'task-error' ||
        kind === 'task-cancelled' ||
        kind === 'app-error' ||
        kind === 'battery-low' ||
        kind === 'battery-critical' ||
        kind === 'gpu-overheat'
      if (cur.expanded && payload.label) {
        const soundKind: IslandSoundEventKind =
          kind === 'copied'
            ? 'copy-success'
            : kind === 'translated'
              ? 'translated'
              : kind === 'translation-error'
                ? 'translation-error'
                : kind === 'task-done'
                  ? 'pack-done'
                  : kind === 'task-error' || kind === 'task-cancelled'
                    ? 'pack-error'
                    : isError
                      ? 'alert-error'
                      : 'notification-received'
        emitIslandSoundEvent(soundKind, {
          summary: payload.label,
          source: kind,
          expanded: true
        })
      } else {
        showFeedback(kind, payload.label, payload.tooltip, !!payload.urgent)
      }
    },
    [showFeedback]
  )

  // 展开态静默消费 store.toasts 转为音效事件（绝不积压到收起后补弹遮挡条）；收起态转为胶囊原位反馈
  useEffect(() => {
    if (!toasts.length) return
    const latest = toasts[toasts.length - 1]
    if (!latest || latest.id === lastHandledToastIdRef.current) return
    lastHandledToastIdRef.current = latest.id
    if (options.expanded) {
      emitIslandSoundEvent(
        latest.kind === 'error'
          ? 'alert-error'
          : latest.kind === 'success'
            ? 'copy-success'
            : 'notification-received',
        { summary: latest.text, source: 'toast', expanded: true }
      )
      useHubStore.setState({ toasts: [] })
      return
    }
    const kind =
      latest.kind === 'error' ? 'app-error' : latest.kind === 'success' ? 'copied' : 'app-launched'
    showFeedback(kind, latest.text, latest.text, latest.kind === 'error')
    useHubStore.setState({ toasts: [] })
  }, [toasts, options.expanded, showFeedback])

  const applyTelemetrySample = useCallback((sample: TelemetrySnapshot | null) => {
    const prevSample = telemetrySampleRef.current
    telemetrySampleRef.current = sample
    const prefs = telemetryPrefsRef.current
    const curAppearance = appearanceRef.current
    const curOpts = optsRef.current
    const next = stepSmartTelemetry(sample, prefs, telemetryHoldRef.current)
    telemetryHoldRef.current = next.nextHold
    setTelemetryActive(next.active)

    const livingEnabled = curAppearance.livingMotion !== false
    const highDownChanged =
      livingEnabled &&
      ((prevSample?.downBps ?? 0) >= HIGH_SPEED_DOWNLOAD_BPS) !==
        ((sample?.downBps ?? 0) >= HIGH_SPEED_DOWNLOAD_BPS)

    // 展开态或贴边隐藏态下胶囊微读数不可见：仅更新缓存，待回到收起态再同步，避免每秒重渲染整棵树
    if ((curOpts.expanded || curOpts.tucked) && !highDownChanged) {
      return
    }

    const style = normalizeTelemetryStyle(curAppearance.telemetryStyle)
    if (style !== 'wave' && !highDownChanged) {
      const nextReadout = next.active ? buildTelemetryReadout(sample, prefs) : null
      if (areTelemetryReadoutsVisuallyEqual(stabilizedReadoutRef.current, nextReadout)) {
        return
      }
      stabilizedReadoutRef.current = nextReadout
    }
    setTelemetrySample(sample)
  }, [])

  useEffect(() => {
    if (!options.expanded && !options.tucked) {
      const latest = telemetrySampleRef.current
      const next = stepSmartTelemetry(
        latest,
        telemetryPrefsRef.current,
        telemetryHoldRef.current
      )
      telemetryHoldRef.current = next.nextHold
      setTelemetryActive(next.active)
      setTelemetrySample((prev) => (prev === latest ? prev : latest))
    }
  }, [options.expanded, options.tucked])

  useEffect(() => {
    if (telemetryPrefs.telemetryMode === 'off' || countTelemetryMetrics(telemetryPrefs) === 0) {
      telemetrySampleRef.current = null
      stabilizedReadoutRef.current = null
      setTelemetrySample(null)
      telemetryHoldRef.current = 0
      setTelemetryActive(false)
      return
    }
    const next = stepSmartTelemetry(
      telemetrySampleRef.current,
      telemetryPrefs,
      telemetryHoldRef.current
    )
    telemetryHoldRef.current = next.nextHold
    setTelemetryActive(next.active)
    if (!telemetrySampleRef.current) {
      void invokeHost<TelemetrySnapshot | null>('get_telemetry_snapshot')
        .then((snap) => {
          if (!disposedRef.current && snap) applyTelemetrySample(snap)
        })
        .catch(() => {})
    }
  }, [telemetryPrefs, applyTelemetrySample])

  useEffect(() => {
    if (options.tucked) {
      telemetryHoldRef.current = 0
      setTelemetryActive(false)
    }
  }, [options.tucked])

  const runKey = `${options.runTask.startedAt}:${options.runTask.stage}`
  const runProgress = useMemo(
    () => calcTaskProgress(options.runTask, options.runElapsed, options.runNowMs, options.runLog),
    [options.runTask, options.runElapsed, options.runNowMs, options.runLog]
  )
  const runPercentText = runProgress === null ? '' : `${Math.round(runProgress * 100)}%`
  const runOvertime =
    options.runTask.stage === 'running' &&
    !!options.runTask.estimateSec &&
    options.runElapsed >= options.runTask.estimateSec * 1000
  const runDurationMinuteText = formatMinuteDuration(
    options.runTask.elapsedMs || options.runElapsed
  )
  const packPhase = useMemo(() => resolvePackPhase(options.runTask), [options.runTask])
  const runLatestLog = useMemo(
    () => extractKeyLogSummary(options.runTask, options.runLog),
    [options.runTask, options.runLog]
  )

  const packLiveBadge: 'INFO' | 'LOG' | 'WARN' | 'ERR' | 'DONE' = useMemo(() => {
    if (options.runTask.stage === 'error') return 'ERR'
    if (options.runTask.stage === 'done') return 'DONE'
    const raw = options.runLog[options.runLog.length - 1] ?? ''
    if (/^\[(ERR|ERROR)\]/i.test(raw)) return 'ERR'
    if (/^\[WARN\]/i.test(raw)) return 'WARN'
    if (/^\[INFO\]/i.test(raw)) return 'INFO'
    return 'LOG'
  }, [options.runTask.stage, options.runLog])

  const packLiveSummary = useMemo(() => {
    if (options.runTask.stage === 'error') {
      return runLatestLog || '执行出错，点击查看详情'
    }
    if (options.runTask.stage === 'done') {
      const verb = options.runTask.kind === 'pack' ? '打包完成' : '执行完成'
      return `${verb} · 用时 ${runDurationMinuteText}${runLatestLog ? ` · ${runLatestLog}` : ''}`
    }
    return runLatestLog || packPhase.label || '准备中'
  }, [options.runTask.stage, options.runTask.kind, runLatestLog, runDurationMinuteText, packPhase.label])

  const showClock = appearance.showClock !== false
  const visibleClockText = showClock ? clockText : ''
  const showWeather = appearance.showWeather !== false
  const visibleWeather =
    showWeather && weatherSnapshot.available && weatherSnapshot.temperatureC !== null
      ? weatherSnapshot
      : null

  const showPeripherals = appearance.telemetryPeripherals !== false
  const visiblePeripherals = useMemo(
    () => (showPeripherals ? peripheralDevices.slice(0, 2) : []),
    [showPeripherals, peripheralDevices]
  )

  const telemetryStyle = useMemo(
    () => normalizeTelemetryStyle(appearance.telemetryStyle),
    [appearance.telemetryStyle]
  )
  const telemetryReadout = useMemo(() => {
    const computed = telemetryActive ? buildTelemetryReadout(telemetrySample, telemetryPrefs) : null
    if (
      telemetryStyle !== 'wave' &&
      areTelemetryReadoutsVisuallyEqual(stabilizedReadoutRef.current, computed)
    ) {
      return stabilizedReadoutRef.current
    }
    stabilizedReadoutRef.current = computed
    return computed
  }, [telemetryActive, telemetrySample, telemetryPrefs, telemetryStyle])

  const translationBusy = Math.max(translationPending, translationStatus === 'loading' ? 1 : 0) > 0
  const hasWorkingTask =
    options.runTask.stage === 'running' ||
    options.receivingFiles ||
    shelfBusy ||
    translationBusy

  const hasBlockingOrWorkingHero = Boolean(
    options.blockingApproval ||
      options.questionCapsulePrompt ||
      hasWorkingTask ||
      options.hasLivingReceipt ||
      feedbackText
  )

  const hasHighPriorityCapsuleHero = Boolean(
    hasBlockingOrWorkingHero || options.activePulseBanner
  )

  // 含验证码邮件优先级高于 6.18s 脉冲横幅，确保收起态立即露出一键复制
  const showQuickCode =
    !options.expanded &&
    !options.tucked &&
    !hasBlockingOrWorkingHero &&
    !!options.quickMailCode

  const showQuickOcr =
    !options.expanded &&
    !options.tucked &&
    !hasHighPriorityCapsuleHero &&
    !showQuickCode &&
    !!options.quickOcrClip

  const capsuleStatus = useMemo<CapsuleStatusView>(() => {
    if (options.blockingApproval) {
      return {
        text: options.blockingApproval.kind === 'approval' ? '待审批' : '等待回答',
        ariaText: options.blockingApproval.title,
        icon: 'info',
        kind: 'question'
      }
    }
    if (!options.expanded && options.questionCapsulePrompt) {
      const prompt = options.questionCapsulePrompt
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
    if (options.runTask.stage === 'running') {
      return {
        text: capsuleTaskText(options.runTask, options.runElapsed, options.runNowMs, options.runLog),
        ariaText: `${options.runTask.name}：${options.runTask.message}`,
        tooltip: `${options.runTask.name} · ${packLiveSummary}`,
        icon: 'terminal',
        kind: 'working'
      }
    }
    if (options.receivingFiles) return { text: '松开暂存', icon: 'folder', kind: 'working' }
    if (shelfBusy) return { text: shelfActivity || '文件处理中', icon: 'folder', kind: 'working' }
    const pending = Math.max(translationPending, translationStatus === 'loading' ? 1 : 0)
    if (pending) {
      return { text: pending > 1 ? `翻译中 · ${pending}` : '翻译中', icon: 'translate', kind: 'working' }
    }
    if (feedbackText) {
      return {
        text: feedbackText,
        ariaText: feedbackTooltip || feedbackText,
        tooltip: feedbackTooltip || undefined,
        icon: feedbackIsError ? 'info' : 'check',
        kind: 'feedback'
      }
    }
    if (showQuickCode && options.quickMailCode) {
      const senderLabel = formatMailSenderLabel(options.quickMailCode)
      const subject = options.quickMailCode.subject?.trim()
      return {
        text: senderLabel,
        ariaText: `${senderLabel} 验证码 ${options.quickMailCode.code ?? ''}`,
        tooltip: subject ? `${senderLabel}：${subject}` : `${senderLabel} 验证码`,
        icon: 'mail',
        kind: 'quick-code'
      }
    }
    if (options.activePulseBanner) {
      const p = options.activePulseBanner
      const icon: IconName =
        p.source === 'orca'
          ? 'bot'
          : p.source === 'mail'
            ? 'mail'
            : p.source === 'wechat'
              ? 'wechat'
              : 'check'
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
    if (showQuickOcr) {
      return {
        text: '已截屏',
        ariaText: '检测到新截图，可点击右侧识字或贴图按钮快速处理',
        tooltip: '刚捕获新截图 · 点击右侧「识字」或「贴图」快速处理',
        icon: 'image',
        kind: 'quick-ocr'
      }
    }
    if (telemetryReadout) {
      return {
        text: telemetryReadout.text,
        ariaText: telemetryReadout.ariaText,
        tooltip: telemetryReadout.tooltip,
        icon: null,
        kind: 'telemetry'
      }
    }
    return { text: visibleClockText, icon: null, kind: 'idle' }
  }, [
    options.blockingApproval,
    options.expanded,
    options.questionCapsulePrompt,
    options.runTask,
    options.runElapsed,
    options.runNowMs,
    options.runLog,
    options.receivingFiles,
    options.activePulseBanner,
    packLiveSummary,
    shelfBusy,
    shelfActivity,
    translationPending,
    translationStatus,
    feedbackText,
    feedbackTooltip,
    feedbackIsError,
    showQuickCode,
    options.quickMailCode,
    showQuickOcr,
    telemetryReadout,
    visibleClockText
  ])

  const capsuleBadges = useMemo<CapsuleBadgeItem[]>(() => {
    if (
      options.expanded ||
      options.tucked ||
      options.blockingApproval ||
      options.questionCapsulePrompt ||
      options.receivingFiles ||
      shelfBusy ||
      feedbackText ||
      showQuickCode ||
      showQuickOcr ||
      options.activePulseBanner
    ) {
      return []
    }
    const list: CapsuleBadgeItem[] = []
    if (
      !options.isOrcaSatelliteActive &&
      orcaStatus.enabled &&
      orcaStatus.running &&
      orcaStatus.phase !== 'idle' &&
      orcaStatus.label
    ) {
      const phase = orcaStatus.phase
      const tooltipText = orcaStatus.tooltip || `${orcaStatus.label} · 点击切回 Orca`
      if (phase === 'working') {
        list.push({
          id: 'orca-status',
          icon: 'bot',
          text: '',
          compactIndicator: true,
          count: orcaStatus.workingCount > 1 ? orcaStatus.workingCount : undefined,
          ariaLabel: tooltipText,
          title: tooltipText,
          tone: 'orca-working',
          action: 'focus-orca'
        })
      } else {
        const count = phase === 'blocked' ? orcaStatus.blockedCount : orcaStatus.waitingCount
        const compactLabel =
          phase === 'blocked'
            ? count > 1
              ? `待处理·${count}`
              : '待处理'
            : count > 1
              ? `待回复·${count}`
              : '待回复'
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
    for (const dev of visiblePeripherals.slice(0, 2)) {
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
    if (paused) {
      list.push({
        id: 'paused',
        icon: 'pause',
        text: '暂停',
        title: '剪贴板已暂停记录',
        tone: 'paused'
      })
    }
    if (options.silentPulseBadge) {
      const p = options.silentPulseBadge
      const alreadyCovered =
        p.source === 'mail' ||
        (p.source === 'orca' && list.some((item) => item.id === 'orca-status')) ||
        (p.source === 'wechat' && wechatEnabled && wechatAttention)
      if (!alreadyCovered) {
        list.push({
          id: `pulse-badge-${p.source}`,
          icon:
            p.source === 'orca'
              ? 'bot'
              : p.source === 'mail'
                ? 'mail'
                : p.source === 'wechat'
                  ? 'wechat'
                  : 'info',
          text: p.count > 1 ? String(p.count) : '•',
          title: `${p.tooltip || p.summary}（点击查看）`,
          tone:
            p.tone === 'warning' ? 'orca-blocked' : p.tone === 'success' ? 'charging' : 'accent',
          action: 'pulse-badge'
        })
      }
    }
    return list
  }, [
    options.expanded,
    options.tucked,
    options.blockingApproval,
    options.questionCapsulePrompt,
    options.receivingFiles,
    options.activePulseBanner,
    options.isOrcaSatelliteActive,
    options.silentPulseBadge,
    shelfBusy,
    feedbackText,
    showQuickCode,
    showQuickOcr,
    orcaStatus,
    visiblePeripherals,
    paused,
    wechatEnabled,
    wechatAttention
  ])

  const showPackStrip =
    !options.expanded &&
    !options.tucked &&
    !options.blockingApproval &&
    (options.runTask.stage === 'running' ||
      (packHighlightTone !== null && packStripDismissedKey !== runKey))

  useEffect(() => {
    const stage = options.runTask.stage
    const before = prevRunStageRef.current
    prevRunStageRef.current = stage
    if (stage === before) return

    clearTimeout(packHighlightTimerRef.current)
    if (stage === 'running') {
      setPackStripDismissedKey('')
      setPackHighlightTone(null)
      return
    }
    if (before === 'idle' || stage === 'idle') {
      setPackHighlightTone(null)
      return
    }
    if (stage === 'done') {
      setPackHighlightTone('success')
      const verb = options.runTask.kind === 'pack' ? '打包完成' : '执行完成'
      showFeedback('task-done', `${verb} · ${runDurationMinuteText}`)
      packHighlightTimerRef.current = setTimeout(() => setPackHighlightTone(null), 5500)
    } else if (stage === 'cancelled') {
      setPackHighlightTone(null)
      showFeedback('task-cancelled', '已取消')
    } else if (stage === 'error') {
      setPackHighlightTone('error')
      showFeedback('task-error', options.runTask.kind === 'pack' ? '打包出错' : '执行失败')
      packHighlightTimerRef.current = setTimeout(() => setPackHighlightTone(null), 7000)
    }
  }, [options.runTask.stage, options.runTask.kind, runDurationMinuteText, showFeedback])

  useEffect(() => {
    if (!showPackStrip || !packLiveSummary) return
    animateScrambleText(packInfoTextRef.current, packLiveSummary, options.motionReduced, {
      chars: '01·INFO_',
      duration: 0.24,
      speed: 0.85
    })
  }, [packLiveSummary, showPackStrip, options.motionReduced])

  const isNoticeStatus = capsuleStatus.kind !== 'idle' && capsuleStatus.kind !== 'telemetry'

  const taskSignal =
    capsuleStatus.kind === 'idle'
      ? 'idle'
      : capsuleStatus.kind === 'telemetry'
        ? 'telemetry'
        : `${capsuleStatus.kind}:${capsuleStatus.text}`

  useEffect(() => {
    disposedRef.current = false
    const updateClock = () => {
      clearTimeout(clockTimerRef.current)
      setClockText(formatTime())
      clockTimerRef.current = setTimeout(updateClock, 60000 - (Date.now() % 60000) + 20)
    }
    updateClock()
    document.addEventListener('visibilitychange', updateClock)

    const unlisteners: Array<() => void> = []
    const register = (promise: Promise<() => void>, onErr?: () => void) => {
      void promise
        .then((off) => {
          if (disposedRef.current) off()
          else unlisteners.push(off)
        })
        .catch(() => onErr?.())
    }

    register(listenHost<HostFeedbackPayload>('island-feedback', handleHostFeedback), () =>
      pushToast('胶囊操作提示暂不可用', 'error')
    )
    register(listenHost<TelemetrySnapshot>('island-telemetry', applyTelemetrySample))
    register(
      listenHost<PeripheralBatterySnapshot>('island-peripherals', (snap) => {
        if (!disposedRef.current) setPeripheralDevices(snap.devices)
      })
    )
    register(
      listenHost<OrcaStatusSnapshot>('island-orca-status', (snap) => {
        if (!disposedRef.current) setOrcaStatus(snap)
      })
    )
    register(
      onWeatherChanged((snap) => {
        if (!disposedRef.current && snap) setWeatherSnapshot(snap)
      })
    )

    void getWeatherSnapshot()
      .then((snap) => {
        if (!disposedRef.current && snap) setWeatherSnapshot(snap)
      })
      .catch(() => {})
    void invokeHost<PeripheralBatterySnapshot>('peripheral_batteries')
      .then((snap) => {
        if (!disposedRef.current) setPeripheralDevices(snap.devices)
      })
      .catch(() => {})
    void invokeHost<OrcaStatusSnapshot>('orca_status')
      .then((snap) => {
        if (!disposedRef.current) setOrcaStatus(snap)
      })
      .catch(() => {})
    void invokeHost<TelemetrySnapshot | null>('get_telemetry_snapshot')
      .then((snap) => {
        if (!disposedRef.current && snap) applyTelemetrySample(snap)
      })
      .catch(() => {})

    return () => {
      disposedRef.current = true
      clearTimeout(clockTimerRef.current)
      clearTimeout(feedbackTimerRef.current)
      clearTimeout(packHighlightTimerRef.current)
      document.removeEventListener('visibilitychange', updateClock)
      for (const off of unlisteners) off()
    }
  }, [handleHostFeedback, applyTelemetrySample])

  return {
    appearance,
    clockText: visibleClockText,
    showClock,
    feedbackText,
    feedbackTooltip,
    feedbackIsError,
    packStripDismissedKey,
    setPackStripDismissedKey,
    packHighlightTone,
    setPackHighlightTone,
    packInfoTextRef,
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
    weatherSnapshot: visibleWeather,
    showWeather,
    peripheralDevices,
    setPeripheralDevices,
    orcaStatus,
    setOrcaStatus,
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
    capsuleBadges,
    isNoticeStatus,
    taskSignal,
    showFeedback,
    clearFeedback,
    applyTelemetrySample
  }
}
