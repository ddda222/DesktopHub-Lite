/**
 * 打包 / 联调台（脚本任务 + 端口哨兵）。
 *
 * 信息优先级：
 * P0 活动任务：运行中的那一行常驻读数 + 行内进度发丝线；完整流水线 / 进度 / 摘要 / 日志在任务侧板
 * P1 脚本清单：安静列表，单击只选中，↵ / 行尾「运行」才执行；正式远程云打包先在侧板里确认
 * P2 ADB 设备行：状态点 + 设备 + 端口映射
 * 低频项（重新检测手机 / 自动装机 / 打包配置、端口范围 / 刷新）收在页签同一行的「···」里
 * 所有反馈都写在面板内（侧板底栏或列表上方一行），不弹独立提示。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import SlidingTabs from '@/components/SlidingTabs'
import { GlassSearch } from '@/components/liquid-glass'
import ThemedSelect from '@/components/ThemedSelect'
import UiButton from '@/components/UiButton'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietListSkeleton } from '@/components/quiet/QuietListSkeleton'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietField,
  QuietFields,
  QuietIconButton,
  QuietPill,
  QuietPreviewSheet
} from '@/components/quiet/QuietPreviewSheet'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowTitle,
  QuietSwapLabel
} from '@/components/quiet/QuietRow'
import type { QuietMenuItem } from '@/components/quiet/types'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { RbCounter, RbHoldButton, RbStatusMark } from '@/components/rb'
import type { RbStatusKind } from '@/components/rb/RbStatusMark'
import { parseCountdownParts } from '@/components/rb/rollingFormat'
import PortSentinel, { type PortSentinelHandle } from './PortSentinel'
import { invokeHost, listenHost, pickApplicationTarget } from '@/lib/desktop/desktop'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { openSettings, useHubStore } from '@/store'
import { setIslandPageStatus } from '../island/pageStatus'
import {
  PACK_PIPELINE_STEPS,
  calcTaskProgress,
  clock,
  extractKeyLogSummary,
  formatMinuteDuration,
  resolvePackFailedStepIndex,
  resolvePackPhase,
  resolvePackRemainText,
  resolveQueueCountdown,
  useTaskRunner,
  type TaskState
} from './useTaskRunner'
import {
  DEFAULT_PACK_SETTINGS,
  DEFAULT_REVERSE_PORT,
  ENV_LABEL,
  EMPTY_SCRIPT,
  estimateSeconds,
  kindLabel,
  type AdbStatus,
  type InstallApkResult,
  type PackScript,
  type PackSettings,
  type ScriptEnv,
  type ScriptKind
} from './types'
import '@/components/quiet/quiet-calm.css'
import './pack.css'

const SCRIPT_ENV_OPTIONS = [
  { value: 'local', label: '本地联调' },
  { value: 'remote', label: '正式远程' }
] as const

const SCRIPT_KIND_OPTIONS = [
  { value: 'command', label: '短命令' },
  { value: 'pack', label: '云打包长任务' }
] as const
const PACK_SUBTAB_ORDER = ['scripts', 'ports'] as const
/** 云打包停止的二次确认窗口 */
const STOP_CONFIRM_MS = 3000

type StatusTone = 'info' | 'success' | 'error'
type SheetState = { kind: 'task' } | { kind: 'script'; id: string } | { kind: 'edit' } | null

function estimateText(script: PackScript): string {
  const seconds = estimateSeconds(script)
  if (seconds === null) return '还没运行过'
  const prefix = script.history.length ? '约 ' : '预 '
  if (seconds < 10) return `${prefix}${seconds.toFixed(1)}s`
  return `${prefix}${clock(seconds * 1000)}`
}

function scriptMetaTitle(script: PackScript): string {
  if (script.kind !== 'command') return `${script.name}（云打包流水线）`
  const parts: string[] = []
  if (script.command) parts.push(`命令：${script.command}`)
  else if (script.scriptPath) parts.push(`脚本：${script.scriptPath}`)
  if (script.preCommand) parts.push(`前置：${script.preCommand}`)
  return parts.join('\n') || script.name
}

function stageMark(stage: TaskState['stage']): RbStatusKind {
  if (stage === 'running') return 'running'
  if (stage === 'done') return 'success'
  if (stage === 'error') return 'error'
  if (stage === 'cancelled') return 'cancelled'
  return 'idle'
}

function stageTone(stage: TaskState['stage']): 'accent' | 'success' | 'error' | 'muted' {
  if (stage === 'done') return 'success'
  if (stage === 'error') return 'error'
  if (stage === 'cancelled') return 'muted'
  return 'accent'
}

/** 「剩余 02:14」「已用 1:05:09」：数字段用 RbCounter 滚动，其余原样 */
function ClockReadout({ text }: { text: string }) {
  const match = text.match(/^(.*?)(\d+:\d{2}(?::\d{2})?)(.*)$/)
  const parts = match ? parseCountdownParts(match[2]!) : null
  if (!match || !parts) return <>{text}</>
  return (
    <span className="inline-flex items-center justify-end gap-0">
      {match[1] ? <span className="whitespace-pre">{match[1]}</span> : null}
      {parts.hours !== null ? (
        <>
          <RbCounter value={parts.hours} compact throttleMs={120} />
          <span>:</span>
        </>
      ) : null}
      <RbCounter value={parts.minutes} padTo={2} compact throttleMs={120} />
      <span>:</span>
      <RbCounter value={parts.seconds} padTo={2} compact throttleMs={120} />
      {match[3] ? <span className="whitespace-pre">{match[3]}</span> : null}
    </span>
  )
}

export function PackConsole() {
  const reduced = useHubStore((s) => s.ui.islandReducedMotion)

  const [status, setStatusState] = useState<{ text: string; tone: StatusTone } | null>(null)
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const flash = useCallback((text: string, tone: StatusTone = 'info', ttlMs = 3600) => {
    setStatusState({ text, tone })
    clearTimeout(statusTimerRef.current)
    if (ttlMs > 0) {
      statusTimerRef.current = setTimeout(() => setStatusState(null), ttlMs)
    }
  }, [])

  const reportError = useCallback((message: string) => {
    flash(message, 'error', 6000)
  }, [flash])
  const runner = useTaskRunner(reportError, { withLog: true })
  const { task, log, elapsedMs, nowMs } = runner

  const [scripts, setScripts] = useState<PackScript[]>([])
  const [settings, setSettings] = useState<PackSettings | null>(null)
  const [reversePort, setReversePort] = useState<number>(DEFAULT_REVERSE_PORT)
  const [adb, setAdb] = useState<AdbStatus | null>(null)
  const [adbBusy, setAdbBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [subTab, setSubTab] = useState<'scripts' | 'ports'>('scripts')
  const [sheet, setSheet] = useState<SheetState>(null)
  const [editing, setEditing] = useState<PackScript | null>(null)
  const [editReturn, setEditReturn] = useState<SheetState>(null)
  const [scriptSel, setScriptSel] = useState(0)
  const [savingSettings, setSavingSettings] = useState(false)
  const [savingScript, setSavingScript] = useState(false)
  const savingScriptRef = useRef(false)
  const [installingApk, setInstallingApk] = useState(false)
  const [dismissedRunKey, setDismissedRunKey] = useState('')
  const [stopArmed, setStopArmed] = useState(false)
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [portSummary, setPortSummary] = useState('')
  const [portDevOnly, setPortDevOnly] = useState(true)
  const [portQuery, setPortQuery] = useState('')
  const [portCounts, setPortCounts] = useState({ devCount: 0, totalCount: 0, loading: false })

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const scriptsAreaRef = useRef<HTMLDivElement | null>(null)
  const portSentinelRef = useRef<PortSentinelHandle | null>(null)
  const portSearchRef = useRef<HTMLInputElement | null>(null)
  const scriptListRef = useRef<HTMLDivElement | null>(null)
  const subTabDir = useDirectionalTabDir(subTab, PACK_SUBTAB_ORDER)
  const previewMode = 'overlay' as const

  useDirectionalStagger(bodyRef, {
    activeKey: subTab,
    dir: subTabDir,
    reducedMotion: reduced
  })
  const logRef = useRef<HTMLPreElement | null>(null)
  const logFollowRef = useRef(true)
  const settingsRef = useRef<PackSettings | null>(null)
  settingsRef.current = settings
  const editingIdRef = useRef('')
  editingIdRef.current = editing?.id ?? ''
  const editorNameRef = useRef<HTMLInputElement | null>(null)
  const editorOpen = sheet?.kind === 'edit'
  // 编辑侧板打开后把焦点交给名称框（侧板入场首帧处于 inert，需等进入过渡开始后再聚焦）
  useEffect(() => {
    if (!editorOpen) return
    const timer = setTimeout(() => editorNameRef.current?.focus({ preventScroll: true }), 60)
    return () => clearTimeout(timer)
  }, [editorOpen])

  const running = task.stage === 'running'
  const logLines = useMemo(() => log.slice(-80), [log])
  const runKey = `${task.startedAt}:${task.stage}`
  const taskVisible = task.stage !== 'idle' && (running || dismissedRunKey !== runKey)
  const sheetScript = useMemo(
    () => (sheet?.kind === 'script' ? scripts.find((s) => s.id === sheet.id) ?? null : null),
    [sheet, scripts]
  )
  const sheetOpen =
    sheet?.kind === 'task' ? task.stage !== 'idle' : sheet?.kind === 'edit' ? editing !== null : sheetScript !== null
  const compactRows = false

  useDirectionalStagger(scriptListRef, {
    activeKey: 'scripts',
    dir: subTabDir,
    reducedMotion: reduced,
    enabled: subTab === 'scripts' && scripts.length > 0,
    animateOnMount: true,
    replayWhenReady: true
  })
  const scriptSelSafe = scripts.length ? Math.min(scriptSel, scripts.length - 1) : 0

  const handlePortCountsChange = useCallback(
    (info: { devCount: number; totalCount: number; loading: boolean }) => {
      setPortCounts((prev) =>
        prev.devCount === info.devCount &&
        prev.totalCount === info.totalCount &&
        prev.loading === info.loading
          ? prev
          : info
      )
    },
    []
  )

  // 新任务开始：自动打开任务侧板（编辑中不打断）；同一次任务只自动打开一次
  const autoOpenedRef = useRef(0)
  useEffect(() => {
    if (task.stage !== 'running' || !task.startedAt) return
    if (autoOpenedRef.current === task.startedAt) return
    autoOpenedRef.current = task.startedAt
    logFollowRef.current = true
    setSheet((prev) => (prev?.kind === 'edit' ? prev : { kind: 'task' }))
  }, [task.stage, task.startedAt])

  // 任务结束或换了一次任务：停止确认复位
  useEffect(() => {
    clearTimeout(stopTimerRef.current)
    setStopArmed(false)
  }, [task.startedAt, running])

  const elapsedText = useMemo(() => clock(elapsedMs), [elapsedMs])
  const phaseInfo = useMemo(() => resolvePackPhase(task), [task])
  const queueCountdown = useMemo(
    () => resolveQueueCountdown(task, nowMs, log),
    [task, nowMs, log]
  )
  const failedStepIndex = useMemo(() => {
    if (task.stage !== 'error') return -1
    if (runner.lastStepStartedAt && runner.lastStepStartedAt === task.startedAt) {
      return Math.max(0, Math.min(3, runner.lastStepIndex))
    }
    return resolvePackFailedStepIndex(task)
  }, [task, runner.lastStepIndex, runner.lastStepStartedAt])
  const remainText = useMemo(
    () => resolvePackRemainText(task, elapsedMs, nowMs, log),
    [task, elapsedMs, nowMs, log]
  )

  const doneDurationText = useMemo(
    () => formatMinuteDuration(task.elapsedMs || elapsedMs),
    [task.elapsedMs, elapsedMs]
  )
  const progress = useMemo(
    () => calcTaskProgress(task, elapsedMs, nowMs, log),
    [task, elapsedMs, nowMs, log]
  )
  const displayProgress =
    progress ?? (task.stage === 'error' || task.stage === 'cancelled' || task.stage === 'done' ? 1 : null)
  const heroStatusText = useMemo(() => {
    if (task.stage === 'running') {
      if (phaseInfo.key === 'queue' && queueCountdown?.position) {
        return `排队 #${queueCountdown.position}`
      }
      return phaseInfo.label || '在执行'
    }
    if (task.stage === 'done') return '完成'
    if (task.stage === 'cancelled') return '已取消'
    if (task.stage === 'error') return '出错'
    return ''
  }, [task.stage, phaseInfo.key, phaseInfo.label, queueCountdown?.position])
  const runReadout = running ? remainText || `已用 ${elapsedText}` : `总耗时 ${doneDurationText}`
  const rowReadout =
    running && phaseInfo.key === 'queue' && queueCountdown?.position
      ? `排队 #${queueCountdown.position}`
      : runReadout

  const keySummary = useMemo(() => extractKeyLogSummary(task, log), [task, log])
  const summaryTag = useMemo<'INFO' | 'ERR' | 'DONE' | 'STOP'>(() => {
    if (task.stage === 'error') return 'ERR'
    if (task.stage === 'done') return 'DONE'
    if (task.stage === 'cancelled') return 'STOP'
    return 'INFO'
  }, [task.stage])

  useEffect(() => {
    const el = logRef.current
    if (el && logFollowRef.current) el.scrollTop = el.scrollHeight
  }, [logLines, sheet])

  const adbReady = Boolean(adb?.serial)
  const adbDeviceOptions = useMemo(
    () => [
      { value: '', label: '选择设备…' },
      ...(adb?.devices ?? []).map((device) => ({
        value: device.serial,
        label: `${device.model || device.serial} · ${device.serial}`
      }))
    ],
    [adb?.devices]
  )

  const adbStateTone = useMemo(() => {
    if (adbReady) return 'is-on'
    if (adb?.error && !adb.devices.length) return 'is-err'
    return ''
  }, [adbReady, adb?.error, adb?.devices.length])

  const connectedDeviceLabel = useMemo(() => {
    const dev = adb?.devices.find((d) => d.serial === adb?.serial)
    return dev?.model || adb?.serial || '已连接'
  }, [adb?.devices, adb?.serial])

  const statusNote = useMemo(() => {
    if (adb?.error) return adb.error
    if (!adbReady) return ''
    if (adb?.reverse.length) return `已映射：${adb.reverse.join(' · ')}`
    return ''
  }, [adbReady, adb?.error, adb?.reverse])

  const packIslandStatus = useMemo(() => {
    if (subTab === 'ports') return portSummary ? `端口哨兵 · ${portSummary}` : '端口哨兵'
    if (running) return `脚本任务 · 运行中${task.name ? ` · ${task.name}` : ''}`
    if (!adb && (adbBusy || loading)) return '脚本任务 · 检测设备…'
    if (adbReady) return `脚本任务 · ${connectedDeviceLabel} 已连接`
    return '脚本任务 · 设备未连接'
  }, [subTab, portSummary, running, task.name, adb, adbBusy, loading, adbReady, connectedDeviceLabel])

  const packIslandStatusShort = useMemo(() => {
    if (subTab === 'ports') return '端口'
    if (running) return '运行中'
    if (!adb && (adbBusy || loading)) return '检测中'
    return adbReady ? '已连接' : '未连接'
  }, [subTab, running, adb, adbBusy, loading, adbReady])

  useEffect(() => {
    setIslandPageStatus('pack', packIslandStatus, packIslandStatusShort)
  }, [packIslandStatus, packIslandStatusShort])

  const autoInstall = settings?.autoInstall ?? false
  const packConfigured = Boolean(settings?.project && settings?.packagename && settings?.outputDir)
  const remoteIgnoreFiles = useMemo(() => settings?.remoteIgnoreFiles ?? [], [settings?.remoteIgnoreFiles])

  const applyPackSettings = useCallback((next: PackSettings) => {
    const normalized: PackSettings = {
      ...DEFAULT_PACK_SETTINGS,
      ...next,
      reversePort: next.reversePort > 0 ? next.reversePort : DEFAULT_REVERSE_PORT,
      remoteIgnoreFiles: Array.isArray(next.remoteIgnoreFiles) ? next.remoteIgnoreFiles : []
    }
    setSettings(normalized)
    setReversePort(normalized.reversePort)
  }, [])

  const loadScripts = useCallback(async () => {
    const list = await invokeHost<PackScript[]>('list_pack_scripts')
    setScripts(list)
  }, [])

  const loadSettings = useCallback(async () => {
    applyPackSettings(await invokeHost<PackSettings>('pack_settings'))
  }, [applyPackSettings])

  const loadAdb = useCallback(async () => {
    setAdbBusy(true)
    try {
      const next = await invokeHost<AdbStatus>('adb_status')
      setAdb(next)
    } catch (error) {
      flash(`ADB 状态读取失败：${String(error)}`, 'error', 6000)
    } finally {
      setAdbBusy(false)
    }
  }, [flash])

  const loadAll = useCallback(async () => {
    setLoading(true)
    setLoadFailed(false)
    try {
      await Promise.all([loadScripts(), loadSettings(), loadAdb()])
    } catch (error) {
      setLoadFailed(true)
      flash(`联调台读取失败：${String(error)}`, 'error', 6000)
    } finally {
      setLoading(false)
    }
  }, [loadScripts, loadSettings, loadAdb, flash])

  useEffect(() => {
    let active = true
    let stopSettingsListener: (() => void) | null = null

    void (async () => {
      await loadAll()
      if (!active) return
      stopSettingsListener = await listenHost<PackSettings>(
        'pack-settings-changed',
        applyPackSettings
      )
      if (!active) {
        stopSettingsListener?.()
        stopSettingsListener = null
      }
    })()

    return () => {
      active = false
      stopSettingsListener?.()
      stopSettingsListener = null
      setIslandPageStatus('pack', '')
    }
  }, [loadAll, applyPackSettings])

  useEffect(() => {
    return () => {
      clearTimeout(statusTimerRef.current)
      clearTimeout(stopTimerRef.current)
      clearTimeout(copiedTimerRef.current)
    }
  }, [])

  /* ---------- ADB ---------- */

  const persistReversePort = useCallback(
    async (port: number) => {
      if (settingsRef.current?.reversePort === port) return
      if (!Number.isInteger(port) || port < 1 || port > 65535) return
      try {
        const saved = await invokeHost<PackSettings>('save_pack_reverse_port', { port })
        applyPackSettings(saved)
      } catch {
        // 端口持久化失败不阻断本次转发流程
      }
    },
    [applyPackSettings]
  )

  const onPortCommit = useCallback(async () => {
    const port = Math.trunc(Number(reversePort))
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      const fallback =
        settingsRef.current?.reversePort && settingsRef.current.reversePort > 0
          ? settingsRef.current.reversePort
          : DEFAULT_REVERSE_PORT
      setReversePort(fallback)
      flash('转发端口需在 1～65535 之间，已恢复原值', 'error')
      return
    }
    setReversePort(port)
    await persistReversePort(port)
  }, [reversePort, persistReversePort, flash])

  const reversePortNow = useCallback(async () => {
    if (adbBusy) return
    const port = Math.trunc(Number(reversePort))
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      flash('转发端口需在 1～65535 之间', 'error')
      return
    }
    setAdbBusy(true)
    try {
      const next = await invokeHost<AdbStatus>('adb_reverse', { port })
      setAdb(next)
      await persistReversePort(port)
      flash(`已建立 tcp:${port} 端口映射`, 'success')
    } catch (error) {
      flash(String(error), 'error', 6000)
    } finally {
      setAdbBusy(false)
    }
  }, [adbBusy, reversePort, persistReversePort, flash])

  const chooseDevice = useCallback(async (serial: string) => {
    try {
      const next = await invokeHost<AdbStatus>('adb_set_device', { serial })
      setAdb(next)
    } catch (error) {
      flash(String(error), 'error', 6000)
    }
  }, [flash])

  /* ---------- 脚本 ---------- */

  const isTaskRow = useCallback(
    (script: PackScript) => taskVisible && task.scriptId === script.id,
    [taskVisible, task.scriptId]
  )
  const sheetFor = useCallback(
    (script: PackScript): SheetState => (isTaskRow(script) ? { kind: 'task' } : { kind: 'script', id: script.id }),
    [isTaskRow]
  )
  const isSheetOf = (script: PackScript) =>
    sheetOpen &&
    ((sheet?.kind === 'task' && isTaskRow(script)) || (sheet?.kind === 'script' && sheet.id === script.id))

  const doStart = useCallback(
    async (script: PackScript) => {
      setDismissedRunKey('')
      await runner.start(script.id)
    },
    [runner]
  )

  const startScript = useCallback(
    (script: PackScript) => {
      if (running) {
        flash('已有任务在运行')
        return
      }
      if (runner.busy) return
      if (script.env === 'remote' && script.kind === 'pack') {
        // 正式远程云打包：先在侧板里看清忽略文件，再「确认运行」
        setSheet({ kind: 'script', id: script.id })
        return
      }
      void doStart(script)
    },
    [running, runner.busy, doStart, flash]
  )

  const requestStop = useCallback(() => {
    if (!running) return
    if (task.kind !== 'pack' || stopArmed) {
      clearTimeout(stopTimerRef.current)
      setStopArmed(false)
      void runner.cancel()
      return
    }
    setStopArmed(true)
    clearTimeout(stopTimerRef.current)
    stopTimerRef.current = setTimeout(() => setStopArmed(false), STOP_CONFIRM_MS)
  }, [running, task.kind, stopArmed, runner])

  const restoreScriptFocus = useCallback((unmountingEl?: HTMLElement | null) => {
    const restore = (allowFallback: boolean) => {
      const ae = document.activeElement
      const lost =
        !ae || ae === document.body || ae === document.documentElement || !ae.isConnected
      const inPane = Boolean(ae?.closest?.('.quiet-pv-pane'))
      const inUnmounting = Boolean(unmountingEl && ae && unmountingEl.contains(ae))
      if (!lost && !inPane && !inUnmounting) return
      const listEl = scriptListRef.current
      if (listEl && listEl.isConnected && !listEl.closest('[inert]')) {
        listEl.focus({ preventScroll: true })
        return
      }
      if (!allowFallback) return
      const candidates: Array<HTMLElement | null | undefined> = [
        scriptsAreaRef.current?.querySelector<HTMLElement>('button:not(:disabled)'),
        bodyRef.current?.querySelector<HTMLElement>('button:not(:disabled)')
      ]
      const target = candidates.find(
        (el): el is HTMLElement => Boolean(el && el.isConnected && !el.closest('[inert]'))
      )
      target?.focus({ preventScroll: true })
    }
    // 同步仅在列表未处于旧帧 inert 时直接聚焦；否则等提交去 inert 后在下一帧归还，避免误落到 ADB 端口输入框
    restore(false)
    requestAnimationFrame(() => restore(true))
  }, [])

  // 运行结束或分栏收起导致行尾「停止」按钮卸载时，补交还焦点防掉回 body
  const prevRunningRef = useRef(running)
  const prevCompactRef = useRef(compactRows)
  useEffect(() => {
    const stopped = prevRunningRef.current && !running
    const collapsedTrail = !prevCompactRef.current && compactRows
    prevRunningRef.current = running
    prevCompactRef.current = compactRows
    if (!stopped && !collapsedTrail) return
    const ae = document.activeElement
    if (!ae || ae === document.body || ae === document.documentElement || !ae.isConnected) {
      restoreScriptFocus()
    }
  }, [running, compactRows, restoreScriptFocus])

  const closeSheet = useCallback(() => {
    if (sheet?.kind === 'task' && !running) setDismissedRunKey(runKey)
    setSheet(null)
    restoreScriptFocus()
  }, [sheet, running, runKey, restoreScriptFocus])

  const openEditor = useCallback((draft: PackScript) => {
    setEditReturn(sheet?.kind === 'edit' ? null : sheet)
    setEditing(draft)
    setSheet({ kind: 'edit' })
  }, [sheet])

  const newScript = useCallback(() => {
    openEditor({ ...EMPTY_SCRIPT, name: '', estimateSec: 60 })
  }, [openEditor])

  const editScript = useCallback((script: PackScript) => {
    openEditor({ ...script })
  }, [openEditor])

  const cancelEdit = useCallback(() => {
    setEditing(null)
    setSheet(editReturn)
    setEditReturn(null)
    if (editReturn) {
      requestAnimationFrame(() => {
        scriptsAreaRef.current
          ?.querySelector<HTMLElement>('.quiet-pv-pane')
          ?.focus({ preventScroll: true })
      })
    } else {
      restoreScriptFocus()
    }
  }, [editReturn, restoreScriptFocus])

  const closeTopSheet = useCallback(() => {
    if (sheet?.kind === 'edit') cancelEdit()
    else closeSheet()
  }, [sheet?.kind, cancelEdit, closeSheet])

  useEscapeLayer(subTab === 'scripts' && sheetOpen, closeTopSheet)

  const saveScript = useCallback(async () => {
    if (!editing || savingScriptRef.current) return
    savingScriptRef.current = true
    setSavingScript(true)
    const rawEstimate = Number(editing.estimateSec)
    const estimateSec = Number.isFinite(rawEstimate)
      ? Math.max(0, Math.min(7200, Math.trunc(rawEstimate)))
      : 0
    const isPack = editing.kind === 'pack'
    try {
      const updated = await invokeHost<PackScript[]>('save_pack_script', {
        script: {
          ...editing,
          name: editing.name.trim(),
          command: isPack ? '' : editing.command.trim(),
          scriptPath: isPack ? '' : editing.scriptPath.trim(),
          workDir: isPack ? '' : editing.workDir.trim(),
          preCommand: isPack ? '' : editing.preCommand.trim(),
          estimateSec
        }
      })
      setScripts(updated)
      setEditing(null)
      setSheet(editReturn)
      setEditReturn(null)
      if (editReturn) {
        requestAnimationFrame(() => {
          scriptsAreaRef.current
            ?.querySelector<HTMLElement>('.quiet-pv-pane')
            ?.focus({ preventScroll: true })
        })
      } else {
        restoreScriptFocus()
      }
      flash('脚本已保存', 'success')
    } catch (error) {
      flash(String(error), 'error', 6000)
    } finally {
      savingScriptRef.current = false
      setSavingScript(false)
    }
  }, [editing, editReturn, flash, restoreScriptFocus])

  const removeScript = useCallback(async (id: string) => {
    const ae = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const unmountingEl = ae?.closest<HTMLElement>('.script-row, .quiet-pv-pane') ?? null
    try {
      const updated = await invokeHost<PackScript[]>('delete_pack_script', { id })
      setScripts(updated)
      if (editingIdRef.current === id) {
        setEditing(null)
        setEditReturn(null)
        setSheet(null)
      } else {
        setSheet((prev) => (prev?.kind === 'script' && prev.id === id ? null : prev))
      }
      restoreScriptFocus(unmountingEl)
      flash('已删除脚本', 'success')
    } catch (error) {
      flash(String(error), 'error', 6000)
    }
  }, [flash, restoreScriptFocus])

  const resetScriptHistory = useCallback(async (id: string) => {
    if (!id) return
    try {
      const updated = await invokeHost<PackScript[]>('reset_pack_script_history', { id })
      setScripts(updated)
      setEditing((prev) => (prev && prev.id === id ? { ...prev, history: [], estimateSec: 0 } : prev))
      flash('已清空历史耗时样本，后续将重新统计中位数', 'success')
    } catch (error) {
      flash(String(error), 'error', 6000)
    }
  }, [flash])

  const pickScriptFile = useCallback(async () => {
    const picked = await pickApplicationTarget('file')
    if (picked) {
      setEditing((prev) => (prev ? { ...prev, scriptPath: picked } : prev))
    }
  }, [])

  const pickWorkDir = useCallback(async () => {
    const picked = await pickApplicationTarget('folder')
    if (picked) {
      setEditing((prev) => (prev ? { ...prev, workDir: picked } : prev))
    }
  }, [])

  const copyText = useCallback(async (key: string, text: string) => {
    try {
      await invokeHost('copy_island_text', { text })
      setCopiedKey(key)
      clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setCopiedKey(null), 1400)
      flash('已复制', 'success', 1400)
    } catch (error) {
      flash(String(error), 'error', 6000)
    }
  }, [flash])

  /* ---------- 打包设置 ---------- */

  const toggleAutoInstall = useCallback(async () => {
    const cur = settingsRef.current
    if (!cur || savingSettings) return
    setSavingSettings(true)
    try {
      const nextAuto = !cur.autoInstall
      const saved = await invokeHost<PackSettings>('save_pack_settings', {
        settings: { ...cur, autoInstall: nextAuto }
      })
      applyPackSettings(saved)
    } catch (error) {
      flash(String(error), 'error', 6000)
    } finally {
      setSavingSettings(false)
    }
  }, [savingSettings, applyPackSettings, flash])

  const openApkDir = useCallback(async () => {
    try {
      await invokeHost('open_pack_dir', { apkPath: task.apkPath || null })
    } catch (error) {
      flash(String(error), 'error', 6000)
    }
  }, [task.apkPath, flash])

  const installCurrentApk = useCallback(async () => {
    if (!task.apkPath || installingApk) return
    setInstallingApk(true)
    try {
      const result = await invokeHost<InstallApkResult>('install_pack_apk', {
        apkPath: task.apkPath,
        env: task.env
      })
      setAdb(result.adb)
      flash(
        result.reversedPort
          ? `已安装到 ${result.device} 并建立 :${result.reversedPort} 端口映射`
          : `已安装到 ${result.device}`,
        'success'
      )
    } catch (error) {
      flash(String(error), 'error', 6000)
    } finally {
      setInstallingApk(false)
    }
  }, [task.apkPath, task.env, installingApk, flash])

  const openPackSettings = useCallback(() => {
    openSettings('pack')
  }, [])

  /* ---------- 本页「···」 ---------- */

  const pageMenuItems = useMemo<QuietMenuItem[]>(
    () =>
      subTab === 'scripts'
        ? [
            {
              type: 'action',
              id: 'adb-refresh',
              label: adbBusy ? '正在检测手机…' : '重新检测手机',
              icon: 'refresh',
              disabled: adbBusy,
              onSelect: () => void loadAdb()
            },
            {
              type: 'toggle',
              id: 'auto-install',
              label: '打包后自动装机',
              icon: 'download',
              checked: autoInstall,
              disabled: savingSettings || !settings,
              onToggle: () => void toggleAutoInstall()
            },
            { type: 'separator', id: 'sep-config' },
            {
              type: 'action',
              id: 'pack-settings',
              label: packConfigured ? '打包配置' : '打包配置（未配置）',
              icon: 'settings',
              onSelect: openPackSettings
            }
          ]
        : [
            {
              type: 'radio-group',
              id: 'scope',
              label: '显示范围',
              value: portDevOnly ? 'dev' : 'all',
              options: [
                { value: 'dev', label: `仅开发服务 · ${portCounts.devCount}` },
                { value: 'all', label: `全部端口 · ${portCounts.totalCount}` }
              ],
              onChange: (value) => setPortDevOnly(value === 'dev')
            },
            { type: 'separator', id: 'sep-refresh' },
            {
              type: 'action',
              id: 'ports-refresh',
              label: portCounts.loading ? '正在扫描…' : '刷新列表',
              icon: 'refresh',
              disabled: portCounts.loading,
              onSelect: () => void portSentinelRef.current?.refresh()
            }
          ],
    [
      subTab,
      adbBusy,
      loadAdb,
      autoInstall,
      savingSettings,
      settings,
      toggleAutoInstall,
      packConfigured,
      openPackSettings,
      portDevOnly,
      portCounts
    ]
  )

  /* ---------- 键盘 ---------- */

  const setScriptPreviewOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        closeSheet()
        return
      }
      const script = scripts[scriptSelSafe]
      if (script) setSheet(sheetFor(script))
    },
    [closeSheet, scripts, scriptSelSafe, sheetFor]
  )

  const scriptNav = useQuietListNav({
    count: scripts.length,
    index: scriptSelSafe,
    setIndex: (next) => {
      setScriptSel(next)
      const script = scripts[next]
      if (script && sheetOpen && sheet?.kind !== 'edit') setSheet(sheetFor(script))
    },
    onActivate: (index) => {
      const script = scripts[index]
      if (script) startScript(script)
    },
    canActivate: () => !running && !runner.busy,
    previewOpen: sheetOpen,
    setPreviewOpen: setScriptPreviewOpen,
    listRef: scriptListRef,
    onIndexChangeByKey: (next) =>
      scriptListRef.current
        ?.querySelector(`.quiet-row[data-index="${next}"]`)
        ?.scrollIntoView({ block: 'nearest' }),
    disabled: subTab !== 'scripts' || sheet?.kind === 'edit'
  })

  const onScriptsKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null
    // 长按蓄力中按 Esc 只取消蓄力，不冒泡关闭侧板或折叠灵动岛
    if (
      event.key === 'Escape' &&
      !event.nativeEvent.isComposing &&
      target?.closest?.('.rb-hold-btn[data-phase="holding"]')
    ) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (sheet?.kind === 'edit') return
    // 列表外按钮与侧板文本/日志区按键不进入列表导航
    const listEl = scriptListRef.current
    if (!listEl || !target || !listEl.contains(target)) return
    if (scriptNav.handleKeyDown(event)) event.stopPropagation()
  }

  /* ---------- 渲染：脚本行 ---------- */

  const scriptRowMenu = (script: PackScript, index: number): QuietMenuItem[] => [
    {
      type: 'action',
      id: 'preview',
      label: isSheetOf(script) ? '收起详情' : '详情',
      icon: 'eye',
      onSelect: () => {
        setScriptSel(index)
        if (isSheetOf(script)) {
          closeSheet()
          return
        }
        // 分栏后行会变窄、··· 随之卸载，先把焦点交还列表
        scriptListRef.current?.focus({ preventScroll: true })
        setSheet(sheetFor(script))
      }
    },
    { type: 'action', id: 'edit', label: '编辑', icon: 'edit', onSelect: () => editScript(script) },
    { type: 'separator', id: 'sep-danger' },
    {
      type: 'action',
      id: 'delete',
      label: '删除',
      icon: 'trash',
      danger: true,
      confirmLabel: '再点一次确认删除',
      onSelect: () => void removeScript(script.id)
    }
  ]

  const renderScriptRow = (script: PackScript, index: number) => {
    const taskRow = isTaskRow(script)
    const runningRow = taskRow && running
    const remotePack = script.env === 'remote' && script.kind === 'pack'
    const tone = stageTone(task.stage)
    const lineStyle =
      displayProgress !== null
        ? ({ '--pack-p': Math.max(0, Math.min(1, displayProgress)).toFixed(4) } as CSSProperties)
        : undefined
    const sub =
      script.kind === 'pack' ? (
        <QuietRowSub>
          {script.env === 'remote' ? '正式 · ' : null}
          {script.env === 'local'
            ? '按当前工作区'
            : script.skipRemoteIgnore
              ? '不忽略任何更改'
              : remoteIgnoreFiles.length
                ? `忽略 ${remoteIgnoreFiles.length} 项更改`
                : '未配忽略文件'}
        </QuietRowSub>
      ) : (
        <QuietRowSub>
          {script.env === 'remote' ? '正式 · ' : null}
          {script.command || script.scriptPath ? (
            <span className="pack-row-sub-mono">{script.command || script.scriptPath}</span>
          ) : (
            '短命令'
          )}
          {script.preCommand ? <QuietRowSubEm> · 含前置</QuietRowSubEm> : null}
        </QuietRowSub>
      )

    return (
      <QuietRow
        key={script.id}
        index={index}
        selected={index === scriptSelSafe}
        size="dense"
        compact={compactRows}
        className={`script-row${script.env === 'remote' ? ' is-remote' : ''}`}
        lead={
          taskRow ? (
            <RbStatusMark status={stageMark(task.stage)} size={14} />
          ) : (
            <QuietRowGlyph icon={script.kind === 'pack' ? 'download' : 'terminal'} />
          )
        }
        main={
          <>
            <div title={scriptMetaTitle(script)}>
              <QuietRowTitle>{script.name}</QuietRowTitle>
              {sub}
            </div>
            {taskRow ? (
              <span
                className="pack-run-line"
                data-tone={tone === 'accent' ? undefined : tone}
                data-indeterminate={runningRow && displayProgress === null ? 'true' : undefined}
                style={lineStyle}
                aria-hidden="true"
              >
                <span />
              </span>
            ) : null}
          </>
        }
        meta={
          runningRow ? undefined : taskRow && !running ? (
            <span className="pack-row-result" data-tone={tone}>
              {task.stage === 'done' ? `完成 · ${doneDurationText}` : heroStatusText}
            </span>
          ) : (
            <span className="tabular-nums">{estimateText(script)}</span>
          )
        }
        fixedTrail={
          runningRow && !compactRows ? (
            <>
              <span className="pack-run-time tnum min-w-[92px] text-right whitespace-nowrap" aria-live="off">
                <ClockReadout text={rowReadout} />
              </span>
              <QuietRowButton
                  icon="stop"
                  pressed={stopArmed}
                  className="pack-row-stop"
                  aria-label={stopArmed ? '再点一次停止' : `停止 ${script.name}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    requestStop()
                  }}
                >
                  {task.kind === 'pack' ? <QuietSwapLabel on={stopArmed} rest="停止" done="再点一次停止" /> : '停止'}
                </QuietRowButton>
            </>
          ) : undefined
        }
        primaryLabel={remotePack ? '运行…' : '运行'}
        primaryDisabled={running || runner.busy}
        onActivate={() => startScript(script)}
        onSelect={() => {
          setScriptSel(index)
          if (sheetOpen && sheet?.kind !== 'edit') setSheet(sheetFor(script))
        }}
        activateOnDoubleClick={false}
        onTogglePreview={() => {
          setScriptSel(index)
          if (isSheetOf(script)) closeSheet()
          else setSheet(sheetFor(script))
        }}
        previewOpen={isSheetOf(script)}
        previewInMenu={!runningRow}
        stackedTrail={!runningRow && !compactRows}
        actions={
          runningRow ? undefined : (
            <QuietRowButton
              className="calm-primary"
              disabled={running || runner.busy}
              aria-label={`运行 ${script.name}`}
              onClick={(event) => {
                event.stopPropagation()
                setScriptSel(index)
                startScript(script)
              }}
            >
              {remotePack ? '运行…' : '运行'}
            </QuietRowButton>
          )
        }
        menuSlot={
          runningRow ? undefined : (
            <QuietMoreMenu variant="row" ariaLabel={`${script.name} 更多操作`} items={scriptRowMenu(script, index)} />
          )
        }
        ariaLabel={`${ENV_LABEL[script.env]}${kindLabel(script.kind)}：${script.name}`}
        dataAttrs={{
          'data-fx-row': 'item',
          'data-script-id': script.id,
          'data-env': script.env,
          'data-kind': script.kind,
          'data-run-stage': taskRow ? task.stage : undefined
        }}
      />
    )
  }

  /* ---------- 渲染：侧板 ---------- */

  const sheetStatus = status?.text ?? null

  const taskSheet =
    sheet?.kind === 'task' && task.stage !== 'idle' ? (
      <QuietPreviewSheet
        mode={previewMode}
        title={kindLabel(task.kind)}
        onClose={closeSheet}
        contentKey={`task:${task.startedAt}`}
        footMeta={<span className="font-mono tabular-nums">{runReadout}</span>}
        status={sheetStatus}
        primary={
          running
            ? { label: stopArmed ? '再点一次停止' : '停止', icon: 'stop', onClick: requestStop }
            : task.apkPath
              ? {
                  label: installingApk ? '安装中…' : '装到手机',
                  icon: 'download',
                  onClick: () => void installCurrentApk()
                }
              : task.kind === 'pack'
                ? { label: '打开目录', icon: 'folder', onClick: () => void openApkDir() }
                : undefined
        }
        dataAttrs={{
          'data-dhl-part': 'console-task-preview',
          'data-run-stage': task.stage,
          'data-stop-armed': stopArmed ? 'true' : undefined
        }}
      >
        <div className="pack-pv-head run-focus" aria-label="当前任务状态">
          <RbStatusMark status={stageMark(task.stage)} size={14} />
          <span className="pack-pv-name" title={task.name}>{task.name || '任务'}</span>
          {task.env === 'remote' ? <span className="pack-tag" data-tone="warning">正式</span> : null}
          <span className="pack-pv-stage" data-tone={stageTone(task.stage)}>{heroStatusText}</span>
        </div>

        {task.kind === 'pack' ? (
          <ol className="pack-steps" aria-label="云打包流水线">
            {PACK_PIPELINE_STEPS.map((step, idx) => {
              const isError = task.stage === 'error' && idx === failedStepIndex
              const isDone =
                task.stage === 'done' ||
                (task.stage === 'error' ? idx < failedStepIndex : phaseInfo.stepIndex > idx)
              const isCurrent = running && phaseInfo.stepIndex === idx
              const state = isError ? 'error' : isCurrent ? 'current' : isDone ? 'done' : 'todo'
              return (
                <li key={step.key} className="pack-step" data-state={state}>
                  <span className="pack-step-dot" aria-hidden="true" />
                  <span>{step.label}</span>
                </li>
              )
            })}
          </ol>
        ) : null}

        <div className="pack-progress-row">
          <div
            className="pack-progress"
            role="progressbar"
            aria-label="任务进度"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={displayProgress !== null ? Math.round(displayProgress * 100) : undefined}
            data-tone={stageTone(task.stage) === 'accent' ? undefined : stageTone(task.stage)}
            data-indeterminate={running && displayProgress === null ? 'true' : undefined}
            style={
              displayProgress !== null
                ? ({ '--pack-p': Math.max(0, Math.min(1, displayProgress)).toFixed(4) } as CSSProperties)
                : undefined
            }
          >
            <span />
          </div>
          {displayProgress !== null ? (
            <span className="pack-progress-pct">
              <RbCounter value={Math.round(displayProgress * 100)} decimals={0} suffix="%" compact throttleMs={140} />
            </span>
          ) : null}
        </div>

        <div className="pack-summary">
          <span className="pack-summary-tag" data-tone={stageTone(task.stage)}>{summaryTag}</span>
          <span className="pack-summary-text">{keySummary}</span>
        </div>

        <QuietFields className="pack-fields">
          <QuietField label="环境" value={ENV_LABEL[task.env]} variant="dim" />
          {running && remainText ? (
            <QuietField label="已用" value={<ClockReadout text={elapsedText} />} variant="num" />
          ) : null}
          {task.apkPath ? (
            <QuietField
              label="APK"
              value={<span title={task.apkPath}>{task.apkPath}</span>}
              variant="num"
              actions={
                <>
                  <QuietIconButton
                    icon="copy"
                    label="复制 APK 路径"
                    done={copiedKey === 'apk'}
                    onClick={() => void copyText('apk', task.apkPath)}
                  />
                  <QuietIconButton icon="folder" label="打开目录" onClick={() => void openApkDir()} />
                </>
              }
            />
          ) : null}
        </QuietFields>

        {logLines.length ? (
          <div className="pack-block">
            <div className="pack-block-head">
              <span className="pack-block-label">{task.kind === 'pack' ? '构建日志' : '运行日志'}</span>
              <span className="pack-block-count">{log.length}</span>
              <QuietIconButton
                icon="copy"
                label="复制日志"
                done={copiedKey === 'log'}
                onClick={() => void copyText('log', log.join('\n'))}
              />
            </div>
            <pre
              ref={logRef}
              role="log"
              aria-live="polite"
              onScroll={(e) => {
                const el = e.currentTarget
                logFollowRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
              }}
              className="log pack-log pack-mono-well overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable]"
            >
              {logLines.join('\n')}
            </pre>
          </div>
        ) : null}
      </QuietPreviewSheet>
    ) : null

  const scriptSheet = sheetScript ? (
    <QuietPreviewSheet
      mode={previewMode}
      title={kindLabel(sheetScript.kind)}
      onClose={closeSheet}
      contentKey={`script:${sheetScript.id}`}
      footMeta={<span className="font-mono tabular-nums">{estimateText(sheetScript)}</span>}
      status={sheetStatus}
      primary={
        running || runner.busy
          ? undefined
          : {
              label: sheetScript.env === 'remote' && sheetScript.kind === 'pack' ? '确认运行' : '运行',
              icon: 'play',
              submit: sheetScript.env === 'remote' && sheetScript.kind === 'pack',
              onClick: () => void doStart(sheetScript)
            }
      }
      dataAttrs={{
        'data-dhl-part': 'console-script-preview',
        'data-script-id': sheetScript.id,
        'data-env': sheetScript.env,
        'data-kind': sheetScript.kind
      }}
    >
      <div className="pack-pv-head">
        <QuietRowGlyph icon={sheetScript.kind === 'pack' ? 'download' : 'terminal'} />
        <span className="pack-pv-name" title={sheetScript.name}>{sheetScript.name}</span>
        {sheetScript.env === 'remote' ? <span className="pack-tag" data-tone="warning">正式</span> : null}
      </div>
      <QuietFields className="pack-fields">
        <QuietField label="环境" value={ENV_LABEL[sheetScript.env]} variant="dim" />
        {sheetScript.kind === 'pack' ? (
          <QuietField
            label="工作区"
            value={
              sheetScript.env === 'local'
                ? '按当前工作区'
                : sheetScript.skipRemoteIgnore
                  ? '不忽略任何更改'
                  : remoteIgnoreFiles.length
                    ? `忽略 ${remoteIgnoreFiles.length} 个文件`
                    : '未配置远程忽略文件'
            }
            variant="dim"
            actions={
              sheetScript.env === 'remote' && !sheetScript.skipRemoteIgnore && !remoteIgnoreFiles.length ? (
                <QuietIconButton icon="settings" label="去配置" onClick={openPackSettings} />
              ) : undefined
            }
          />
        ) : (
          <>
            {sheetScript.command ? (
              <QuietField
                label="命令"
                value={<span title={sheetScript.command}>{sheetScript.command}</span>}
                variant="num"
                actions={
                  <QuietIconButton
                    icon="copy"
                    label="复制命令"
                    done={copiedKey === 'cmd'}
                    onClick={() => void copyText('cmd', sheetScript.command)}
                  />
                }
              />
            ) : null}
            {sheetScript.scriptPath ? (
              <QuietField
                label="脚本文件"
                value={<span title={sheetScript.scriptPath}>{sheetScript.scriptPath}</span>}
                variant="num"
              />
            ) : null}
            {sheetScript.workDir ? (
              <QuietField
                label="工作目录"
                value={<span title={sheetScript.workDir}>{sheetScript.workDir}</span>}
                variant="num"
              />
            ) : null}
            {sheetScript.preCommand ? (
              <QuietField
                label="前置命令"
                value={<span title={sheetScript.preCommand}>{sheetScript.preCommand}</span>}
                variant="num"
              />
            ) : null}
          </>
        )}
      </QuietFields>
      {sheetScript.env === 'remote' &&
      sheetScript.kind === 'pack' &&
      !sheetScript.skipRemoteIgnore &&
      remoteIgnoreFiles.length ? (
        <div className="pack-block">
          <div className="pack-block-head">
            <span className="pack-block-label">忽略文件</span>
            <span className="pack-block-count">{remoteIgnoreFiles.length}</span>
          </div>
          <ul className="pack-mono-well pack-ignore-list confirm-files">
            {remoteIgnoreFiles.map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="pack-pv-actions">
        <QuietPill icon="edit" onClick={() => editScript(sheetScript)}>编辑</QuietPill>
      </div>
    </QuietPreviewSheet>
  ) : null

  const editorSheet =
    sheet?.kind === 'edit' && editing ? (
      <QuietPreviewSheet
        mode="overlay"
        title={editing.id ? '编辑脚本' : '新增脚本'}
        onClose={cancelEdit}
        contentKey={`edit:${editing.id || 'new'}`}
        status={sheetStatus}
        primary={{
          label: savingScript ? '保存中…' : '保存',
          icon: 'save',
          submit: true,
          onClick: () => void saveScript()
        }}
        dataAttrs={{ 'data-dhl-part': 'console-script-editor' }}
      >
        <div className="pack-form editor" role="group" aria-label="编辑脚本">
          <div className="pack-form-title">{editing.id ? '编辑脚本' : '新增脚本'}</div>
          <label className="pack-form-row">
            <span className="pack-form-label">名称</span>
            <span className="pack-form-ctl">
              <input
                value={editing.name}
                onChange={(e) => setEditing((prev) => (prev ? { ...prev, name: e.target.value } : prev))}
                type="text"
                maxLength={40}
                placeholder="名称"
                ref={editorNameRef}
                className="pack-input"
              />
            </span>
          </label>
          <div className="pack-form-row">
            <span className="pack-form-label">环境</span>
            <span className="pack-form-ctl">
              <ThemedSelect
                value={editing.env}
                size="sm"
                options={SCRIPT_ENV_OPTIONS}
                ariaLabel="脚本运行环境"
                onChange={(val) =>
                  setEditing((prev) =>
                    prev ? { ...prev, env: (String(val) === 'remote' ? 'remote' : 'local') as ScriptEnv } : prev
                  )
                }
              />
            </span>
          </div>
          <div className="pack-form-row">
            <span className="pack-form-label">类型</span>
            <span className="pack-form-ctl">
              <ThemedSelect
                value={editing.kind}
                size="sm"
                options={SCRIPT_KIND_OPTIONS}
                ariaLabel="脚本类型"
                onChange={(val) =>
                  setEditing((prev) =>
                    prev ? { ...prev, kind: (String(val) === 'pack' ? 'pack' : 'command') as ScriptKind } : prev
                  )
                }
              />
            </span>
          </div>
          <label className="pack-form-row">
            <span className="pack-form-label">预估（秒）</span>
            <span className="pack-form-ctl">
              <input
                value={editing.estimateSec}
                onChange={(e) =>
                  setEditing((prev) => (prev ? { ...prev, estimateSec: Number(e.target.value) } : prev))
                }
                type="number"
                inputMode="numeric"
                min={0}
                max={7200}
                className="pack-input is-num"
              />
            </span>
          </label>

          {editing.kind === 'pack' && editing.env === 'remote' ? (
            <div className="pack-form-row">
              <span className="pack-form-label">工作区</span>
              <label className="pack-form-check">
                <input
                  type="checkbox"
                  checked={Boolean(editing.skipRemoteIgnore)}
                  onChange={(e) =>
                    setEditing((prev) => (prev ? { ...prev, skipRemoteIgnore: e.target.checked } : prev))
                  }
                />
                <span>不忽略本地更改文件（按当前工作区打包）</span>
              </label>
            </div>
          ) : null}

          {editing.kind === 'command' ? (
            <>
              <label className="pack-form-row">
                <span className="pack-form-label">命令</span>
                <span className="pack-form-ctl">
                  <input
                    value={editing.command}
                    onChange={(e) => setEditing((prev) => (prev ? { ...prev, command: e.target.value } : prev))}
                    type="text"
                    placeholder="命令"
                    className="pack-input is-mono"
                  />
                </span>
              </label>
              <div className="pack-form-row">
                <span className="pack-form-label">脚本文件</span>
                <span className="pack-form-ctl">
                  <input
                    value={editing.scriptPath}
                    onChange={(e) => setEditing((prev) => (prev ? { ...prev, scriptPath: e.target.value } : prev))}
                    type="text"
                    placeholder="脚本路径"
                    aria-label="脚本文件"
                    className="pack-input is-mono"
                  />
                  <QuietRowButton onClick={() => void pickScriptFile()}>选择</QuietRowButton>
                </span>
              </div>
              <div className="pack-form-row">
                <span className="pack-form-label">工作目录</span>
                <span className="pack-form-ctl">
                  <input
                    value={editing.workDir}
                    onChange={(e) => setEditing((prev) => (prev ? { ...prev, workDir: e.target.value } : prev))}
                    type="text"
                    placeholder="工作目录"
                    aria-label="工作目录"
                    className="pack-input is-mono"
                  />
                  <QuietRowButton onClick={() => void pickWorkDir()}>选择</QuietRowButton>
                </span>
              </div>
              <label className="pack-form-row">
                <span className="pack-form-label">前置命令</span>
                <span className="pack-form-ctl">
                  <input
                    value={editing.preCommand}
                    onChange={(e) => setEditing((prev) => (prev ? { ...prev, preCommand: e.target.value } : prev))}
                    type="text"
                    placeholder="前置命令"
                    className="pack-input is-mono"
                  />
                </span>
              </label>
            </>
          ) : null}
        </div>

        {editing.id ? (
          <div className="pack-pv-actions">
            {editing.history.length ? (
              <QuietPill icon="refresh" onClick={() => void resetScriptHistory(editing.id)}>
                清空历史耗时 ({editing.history.length}次)
              </QuietPill>
            ) : null}
            <RbHoldButton
              size="md"
              variant="verb-danger"
              doneLabel="已删除"
              className="script-delete-sheet"
              title={`按住删除「${editing.name}」`}
              onHold={() => void removeScript(editing.id)}
            >
              删除
            </RbHoldButton>
          </div>
        ) : null}
      </QuietPreviewSheet>
    ) : null

  const preview = editorSheet ?? taskSheet ?? scriptSheet
  const listStatus = sheetOpen ? null : status

  return (
    <div data-dhl-part="console-panel" className="pack-console quiet-calm flex flex-1 h-full min-h-0 flex-col min-w-0 overflow-hidden text-ink">
      <div data-fx-fixed="true" className="dhl-page-toolbar calm-head">
        <SlidingTabs
          activeKey={subTab}
          ariaLabel="控制台视图"
          className="console-subtabs quiet-tabs"
        >
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={subTab === 'scripts' ? 'true' : 'false'}
            className={`subtab-btn dhl-tab-text${subTab === 'scripts' ? ' is-active is-on' : ''}`}
            aria-selected={subTab === 'scripts'}
            onClick={() => setSubTab('scripts')}
          >
            脚本任务
          </button>
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={subTab === 'ports' ? 'true' : 'false'}
            className={`subtab-btn dhl-tab-text${subTab === 'ports' ? ' is-active is-on' : ''}`}
            aria-selected={subTab === 'ports'}
            onClick={() => setSubTab('ports')}
          >
            端口哨兵
          </button>
        </SlidingTabs>

        <div className="calm-head-end">
          {subTab === 'scripts' ? (
            <UiButton
              variant="ghost"
              size="md"
              className="add-script quiet-head-btn"
              aria-label="新增脚本"
              leadingIcon={<Icon name="plus" size={14} />}
              onClick={newScript}
            >
              <span>新增</span>
            </UiButton>
          ) : (
            <GlassSearch
              className="search-box min-w-[80px] flex-1 max-w-[200px]"
              value={portQuery}
              placeholder="端口 / 进程…"
              ariaLabel="筛选端口或进程"
              clearAriaLabel="清空端口搜索"
              inputRef={portSearchRef}
              onChange={(value) => {
                portSentinelRef.current?.notifyTyping()
                setPortQuery(value)
              }}
              onKeyDown={(event) => {
                if (portSentinelRef.current?.handleKeyDown(event)) event.stopPropagation()
              }}
            />
          )}
          <QuietMoreMenu
            variant="toolbar"
            className="quiet-head-btn"
            ariaLabel={subTab === 'scripts' ? '脚本任务更多操作' : '端口哨兵更多操作'}
            items={pageMenuItems}
            active={subTab === 'ports' && !portDevOnly}
          />
        </div>
      </div>

      <div ref={bodyRef} className="pack-body relative flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
      {subTab === 'ports' ? (
        <div className="pack-scroll flex flex-1 min-h-0 flex-col overflow-hidden">
          <PortSentinel
            ref={portSentinelRef}
            devOnly={portDevOnly}
            query={portQuery}
            searchRef={portSearchRef}
            onDevOnlyChange={setPortDevOnly}
            onQueryChange={setPortQuery}
            onCountsChange={handlePortCountsChange}
            onSummary={setPortSummary}
          />
        </div>
      ) : (
        <>
          <div
            data-fx-row="item"
            className={`adb-strip pack-device${adbReady ? ' is-ok' : ''}`}
            role="group"
            aria-label="设备连接状态"
          >
            <span
              className={`pack-device-dot status-dot${adbStateTone ? ` ${adbStateTone}` : ''}`}
              data-busy={adbBusy ? 'true' : undefined}
              aria-hidden="true"
            />
            {adbReady ? (
              <>
                <div className="pack-device-main">
                  {(adb?.devices.length ?? 0) > 1 ? (
                    <ThemedSelect
                      className="device-select"
                      variant="ghost"
                      size="sm"
                      value={adb?.serial ?? ''}
                      options={adbDeviceOptions}
                      ariaLabel="选择调试设备"
                      onChange={(val) => void chooseDevice(String(val))}
                    />
                  ) : (
                    <span className="pack-device-name" title={adb?.serial}>{connectedDeviceLabel}</span>
                  )}
                  {statusNote ? (
                    <span className="pack-device-note status-note" title={statusNote}>{statusNote}</span>
                  ) : null}
                </div>
                <div className="pack-device-end">
                  <label className="pack-port-box port-box" title="本地反向转发端口（1～65535）">
                    <span>:</span>
                    <input
                      value={reversePort}
                      onChange={(e) => setReversePort(Number(e.target.value))}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={65535}
                      aria-label="ADB 转发端口"
                      onBlur={() => void onPortCommit()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void onPortCommit()
                        }
                      }}
                    />
                  </label>
                  <QuietRowButton disabled={adbBusy} onClick={() => void reversePortNow()}>
                    转发
                  </QuietRowButton>
                </div>
              </>
            ) : (
              <span className="pack-device-note status-note" title={statusNote || undefined}>
                {adbBusy && !adb ? '正在检测手机…' : statusNote || '手机未连接'}
              </span>
            )}
          </div>

          {listStatus ? (
            <div
              className="pack-inline-status"
              data-tone={listStatus.tone}
              role={listStatus.tone === 'error' ? 'alert' : 'status'}
            >
              <span className="pack-status-dot" aria-hidden="true" />
              <span className="pack-status-text" title={listStatus.text}>{listStatus.text}</span>
              <QuietIconButton
                icon="close"
                label="关闭提示"
                onClick={() => {
                  const ae = document.activeElement instanceof HTMLElement ? document.activeElement : null
                  setStatusState(null)
                  restoreScriptFocus(ae)
                }}
              />
            </div>
          ) : null}

          <div
            ref={scriptsAreaRef}
            className="pack-scroll scripts-section flex flex-1 min-h-0 flex-col overflow-hidden min-w-0"
            aria-label="脚本"
            onKeyDown={onScriptsKeyDown}
          >
            <QuietPreviewLayout
              mode={previewMode}
              open={sheetOpen}
              reducedMotion={reduced}
              returnFocusRef={scriptListRef}
              className="pack-pv-layout"
              dataAttrs={{ 'data-dhl-part': 'console-preview-layout' }}
              list={
                <div
                  className="flex flex-1 min-h-0 flex-col overflow-hidden"
                  inert={sheetOpen ? true : undefined}
                  aria-hidden={sheetOpen ? true : undefined}
                >
                  {loading && !scripts.length ? (
                    <QuietListSkeleton label="正在读取脚本" />
                  ) : !scripts.length && loadFailed ? (
                    <QuietEmptyState
                      compact
                      art={null}
                      title="脚本读取失败"
                      action={{ label: '重试', icon: 'refresh', onClick: () => void loadAll() }}
                      dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'console-load-error' }}
                    />
                  ) : !scripts.length ? (
                    <QuietEmptyState
                      art={<QuietCardStackArt cards={['js', 'sh', 'py']} />}
                      title="暂无脚本"
                      action={{ label: '新增脚本', icon: 'plus', onClick: newScript }}
                      dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'console-empty' }}
                    />
                  ) : (
                    <div className="relative isolate flex flex-1 min-h-0 flex-col overflow-hidden">
                      <div
                        ref={scriptListRef}
                        className="script-list quiet-list calm-scroll dhl-overlay-scroll-hide flex-1 min-h-0"
                        role="listbox"
                        aria-label="脚本列表"
                        tabIndex={0}
                        data-quiet-focus-root=""
                      >
                        {scripts.map(renderScriptRow)}
                      </div>
                      <OverlayScrollbarRail scrollRef={scriptListRef} compact />
                    </div>
                  )}
                </div>
              }
              preview={sheetOpen ? preview : null}
            />
          </div>

        </>
      )}
      </div>
    </div>
  )
}

export default PackConsole
