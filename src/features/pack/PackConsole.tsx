/**
 * 打包 / 联调台。
 *
 * 信息优先级：
 * P0 活动任务（仅在运行或刚完成未收起时置顶为唯一焦点）
 * P1 脚本清单（扁平高密度列表，每行唯一主按钮「运行」）
 * P2 ADB 环境条（轻量单行状态 + 端口映射）
 * P3 底部配置页脚（自动装机开关 + 摘要直达「设置 → 打包与联调」）
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import SlidingTabs from '@/components/SlidingTabs'
import { GlassSearch, LiquidSurface } from '@/components/liquid-glass'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { RbCounter, RbStatusMark } from '@/components/rb'
import { parseCountdownParts } from '@/components/rb/rollingFormat'
import PortSentinel, { type PortSentinelHandle } from './PortSentinel'
import { gsap } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost, listenHost, pickApplicationTarget } from '@/lib/desktop/desktop'
import { openSettings, pushToast, useActiveMotionPreset, useHubStore } from '@/store'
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
  useTaskRunner
} from './useTaskRunner'
import {
  DEFAULT_PACK_SETTINGS,
  DEFAULT_REVERSE_PORT,
  EMPTY_SCRIPT,
  estimateSeconds,
  type AdbStatus,
  type InstallApkResult,
  type PackScript,
  type PackSettings,
  type ScriptEnv,
  type ScriptKind
} from './types'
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

function estimateText(script: PackScript): string {
  const seconds = estimateSeconds(script)
  if (seconds === null) return '首次'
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

export function PackConsole() {
  const reduced = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const reportError = useCallback((message: string) => {
    pushToast(message, 'error')
  }, [])
  const runner = useTaskRunner(reportError, { withLog: true })
  const { task, log, elapsedMs, nowMs } = runner

  const [scripts, setScripts] = useState<PackScript[]>([])
  const [settings, setSettings] = useState<PackSettings | null>(null)
  const [reversePort, setReversePort] = useState<number>(DEFAULT_REVERSE_PORT)
  const [adb, setAdb] = useState<AdbStatus | null>(null)
  const [adbBusy, setAdbBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [subTab, setSubTab] = useState<'scripts' | 'ports'>('scripts')
  const [editing, setEditing] = useState<PackScript | null>(null)
  const [confirmRun, setConfirmRun] = useState<PackScript | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [savingSettings, setSavingSettings] = useState(false)
  const [savingScript, setSavingScript] = useState(false)
  const savingScriptRef = useRef(false)
  const [installingApk, setInstallingApk] = useState(false)
  const [dismissedRunKey, setDismissedRunKey] = useState('')
  const [logExpanded, setLogExpanded] = useState(false)
  const [portSummary, setPortSummary] = useState('')
  const [portDevOnly, setPortDevOnly] = useState(true)
  const [portQuery, setPortQuery] = useState('')
  const [portCounts, setPortCounts] = useState({ devCount: 0, totalCount: 0, loading: false })

  const progressFillRef = useRef<HTMLSpanElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const portSentinelRef = useRef<PortSentinelHandle | null>(null)
  const scriptListRef = useRef<HTMLUListElement | null>(null)
  const subTabDir = useDirectionalTabDir(subTab, PACK_SUBTAB_ORDER)

  useDirectionalStagger(bodyRef, {
    activeKey: subTab,
    dir: subTabDir,
    reducedMotion: reduced
  })
  const logRef = useRef<HTMLPreElement | null>(null)
  const logFollowRef = useRef(true)
  const settingsRef = useRef<PackSettings | null>(null)
  settingsRef.current = settings

  const running = task.stage === 'running'
  const logLines = useMemo(() => log.slice(-80), [log])
  const runKey = `${task.startedAt}:${task.stage}`
  const showRunCard = task.stage !== 'idle' && (running || dismissedRunKey !== runKey)
  const scriptPageSize = useContainerPageSize(
    scriptListRef,
    50,
    0,
    showRunCard ? 3 : 6,
    2,
    10,
    `${showRunCard}:${scripts.length > 0}:${Boolean(editing)}`,
    true
  )
  const scriptPager = usePagedItems(scripts, scriptPageSize, showRunCard)
  useDirectionalStagger(scriptListRef, {
    activeKey: scriptPager.pageTurnSeq,
    dir: scriptPager.pageTurnDir,
    reducedMotion: reduced,
    enabled: subTab === 'scripts' && scripts.length > 0,
    animateOnMount: true,
    replayWhenReady: true
  })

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

  useEffect(() => {
    setLogExpanded(false)
  }, [task.startedAt])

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
    progress ?? (task.stage === 'error' || task.stage === 'cancelled' ? 1 : null)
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

  const keySummary = useMemo(() => extractKeyLogSummary(task, log), [task, log])
  const summaryTag = useMemo<'INFO' | 'ERR' | 'DONE' | 'STOP'>(() => {
    if (task.stage === 'error') return 'ERR'
    if (task.stage === 'done') return 'DONE'
    if (task.stage === 'cancelled') return 'STOP'
    return 'INFO'
  }, [task.stage])

  useEffect(() => {
    const el = progressFillRef.current
    if (!el) return
    if (displayProgress === null) {
      gsap.set(el, { clearProps: 'transform' })
      return
    }
    const scaleX = Math.max(0, Math.min(1, displayProgress))
    if (reduced) {
      gsap.set(el, { scaleX, transformOrigin: 'left center' })
    } else {
      gsap.to(el, {
        scaleX,
        transformOrigin: 'left center',
        duration: 0.42,
        ease: 'power2.out',
        overwrite: 'auto'
      })
    }
  }, [displayProgress, reduced])

  useEffect(() => {
    if (!logExpanded) {
      logFollowRef.current = true
      return
    }
    const el = logRef.current
    if (el && logFollowRef.current) el.scrollTop = el.scrollHeight
  }, [logExpanded, logLines])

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
    if (!adbReady) return ''
    if (adb?.error) return adb.error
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
  const displayPort = useMemo(() => {
    const port = Math.trunc(Number(reversePort))
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_REVERSE_PORT
  }, [reversePort])

  const packConfigured = Boolean(settings?.project && settings?.packagename && settings?.outputDir)
  const remoteIgnoreFiles = useMemo(() => settings?.remoteIgnoreFiles ?? [], [settings?.remoteIgnoreFiles])
  const remoteIgnorePreview = useMemo(() => {
    if (!remoteIgnoreFiles.length) return ''
    const head = remoteIgnoreFiles.slice(0, 4).join(' · ')
    return remoteIgnoreFiles.length > 4 ? `${head} 等共 ${remoteIgnoreFiles.length} 项` : head
  }, [remoteIgnoreFiles])

  const projectShortName = useMemo(() => {
    const raw = settings?.project?.trim() ?? ''
    if (!raw) return ''
    const parts = raw.split(/[\\/]+/).filter(Boolean)
    return parts[parts.length - 1] ?? raw
  }, [settings?.project])

  const configTooltip = useMemo(() => {
    const s = settings
    return [
      `项目：${s?.project || '未配置'}`,
      `包名：${s?.packagename || '未配置'}`,
      `输出：${s?.outputDir || '未配置'}`,
      `端口：${displayPort}`,
      `远程忽略：${s?.remoteIgnoreFiles?.length ?? 0} 个文件`,
      '点击前往「设置 → 打包与联调」'
    ].join('\n')
  }, [settings, displayPort])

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
      pushToast(`ADB 状态读取失败：${String(error)}`, 'error')
    } finally {
      setAdbBusy(false)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      await Promise.all([loadScripts(), loadSettings(), loadAdb()])
    } catch (error) {
      pushToast(`联调台读取失败：${String(error)}`, 'error')
    } finally {
      setLoading(false)
    }
  }, [loadScripts, loadSettings, loadAdb])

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
      pushToast('转发端口需在 1～65535 之间，已恢复原值', 'error')
      return
    }
    setReversePort(port)
    await persistReversePort(port)
  }, [reversePort, persistReversePort])

  const reversePortNow = useCallback(async () => {
    if (adbBusy) return
    const port = Math.trunc(Number(reversePort))
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      pushToast('转发端口需在 1～65535 之间', 'error')
      return
    }
    setAdbBusy(true)
    try {
      const next = await invokeHost<AdbStatus>('adb_reverse', { port })
      setAdb(next)
      await persistReversePort(port)
      pushToast(`已建立 tcp:${port} 端口映射`, 'success')
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setAdbBusy(false)
    }
  }, [adbBusy, reversePort, persistReversePort])

  const chooseDevice = useCallback(async (serial: string) => {
    try {
      const next = await invokeHost<AdbStatus>('adb_set_device', { serial })
      setAdb(next)
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  /* ---------- 脚本 ---------- */

  const doStart = useCallback(
    async (script: PackScript) => {
      setConfirmRun(null)
      setDismissedRunKey('')
      await runner.start(script.id)
    },
    [runner]
  )

  const startScript = useCallback(
    (script: PackScript) => {
      if (running) {
        pushToast('已有任务在运行', 'info')
        return
      }
      if (runner.busy) return
      if (script.env === 'remote' && script.kind === 'pack') {
        setConfirmRun(script)
        return
      }
      void doStart(script)
    },
    [running, runner.busy, doStart]
  )

  const stopTask = useCallback(async () => {
    await runner.cancel()
  }, [runner])

  const dismissRunCard = useCallback(() => {
    if (!running) setDismissedRunKey(runKey)
  }, [running, runKey])

  const newScript = useCallback(() => {
    setEditing({ ...EMPTY_SCRIPT, name: '', estimateSec: 60 })
  }, [])

  const editScript = useCallback((script: PackScript) => {
    setEditing({ ...script })
  }, [])

  const cancelEdit = useCallback(() => {
    setEditing(null)
  }, [])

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
      pushToast('脚本已保存', 'success')
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      savingScriptRef.current = false
      setSavingScript(false)
    }
  }, [editing])

  const removeScript = useCallback(async (id: string) => {
    setConfirmDelete(null)
    try {
      const updated = await invokeHost<PackScript[]>('delete_pack_script', { id })
      setScripts(updated)
      pushToast('已删除脚本', 'success')
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  const resetScriptHistory = useCallback(async (id: string) => {
    if (!id) return
    try {
      const updated = await invokeHost<PackScript[]>('reset_pack_script_history', { id })
      setScripts(updated)
      setEditing((prev) => (prev && prev.id === id ? { ...prev, history: [], estimateSec: 0 } : prev))
      pushToast('已清空历史耗时样本，后续将重新统计中位数', 'success')
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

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
      pushToast(
        saved.autoInstall ? '打包完成后会自动装机' : '打包完成后只保存 APK，不装手机',
        'info'
      )
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setSavingSettings(false)
    }
  }, [savingSettings, applyPackSettings])

  const openApkDir = useCallback(async () => {
    try {
      await invokeHost('open_pack_dir', { apkPath: task.apkPath || null })
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [task.apkPath])

  const installCurrentApk = useCallback(async () => {
    if (!task.apkPath || installingApk) return
    setInstallingApk(true)
    try {
      const result = await invokeHost<InstallApkResult>('install_pack_apk', {
        apkPath: task.apkPath,
        env: task.env
      })
      setAdb(result.adb)
      pushToast(
        result.reversedPort
          ? `已安装到 ${result.device} 并建立 :${result.reversedPort} 端口映射`
          : `已安装到 ${result.device}`,
        'success'
      )
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setInstallingApk(false)
    }
  }, [task.apkPath, task.env, installingApk])

  const openPackSettings = useCallback(() => {
    openSettings('pack')
  }, [])

  const stageDotClass =
    task.stage === 'done'
      ? 'bg-success'
      : task.stage === 'error'
        ? 'bg-danger'
        : task.stage === 'cancelled'
          ? 'bg-ink-3'
          : 'bg-accent'

  const stagePillClass =
    task.stage === 'done'
      ? 'bg-success-weak text-success'
      : task.stage === 'error'
        ? 'bg-danger-weak text-danger'
        : task.stage === 'cancelled'
          ? 'bg-[var(--glass-chip-bg)] text-ink-2'
          : 'bg-accent-weak text-accent-ink'

  const fieldInput =
    'lg-glass-input w-full h-7 px-2 rounded-control text-ink text-body placeholder:text-ink-3'

  return (
    <div data-dhl-part="console-panel" className="pack-console flex flex-1 h-full min-h-0 flex-col gap-2 min-w-0 overflow-hidden text-ink">
      <div data-fx-fixed="true" className="dhl-page-toolbar justify-between gap-2 min-w-0">
        <SlidingTabs
          activeKey={subTab}
          ariaLabel="控制台视图"
          className="console-subtabs gap-2.5"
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

        {subTab === 'scripts' ? (
          <button
            type="button"
            className="add-script dhl-btn-verb dhl-btn-verb-md px-1.5"
            title="新增脚本"
            aria-label="新增脚本"
            onClick={newScript}
          >
            <Icon name="plus" size={13} />
            <span>新增脚本</span>
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
            <SlidingTabs
              compact
              role="group"
              activeKey={portDevOnly ? 'dev' : 'all'}
              ariaLabel="端口范围"
              className="filter-pills"
              measureKey={`${portCounts.devCount}:${portCounts.totalCount}`}
            >
              <button
                type="button"
                aria-pressed={portDevOnly}
                className={`pill-btn dhl-tab-text px-1${portDevOnly ? ' is-active is-on' : ''}`}
                onClick={() => setPortDevOnly(true)}
              >
                <span>仅开发</span>
                <span className="dhl-tab-count">{portCounts.devCount}</span>
              </button>
              <button
                type="button"
                aria-pressed={!portDevOnly}
                className={`pill-btn dhl-tab-text px-1${!portDevOnly ? ' is-active is-on' : ''}`}
                onClick={() => setPortDevOnly(false)}
              >
                <span>全部</span>
                <span className="dhl-tab-count">{portCounts.totalCount}</span>
              </button>
            </SlidingTabs>

            <GlassSearch
              className="search-box min-w-[80px] flex-1 max-w-[152px]"
              value={portQuery}
              placeholder="端口 / 进程…"
              ariaLabel="筛选端口或进程"
              clearAriaLabel="清空端口搜索"
              onChange={setPortQuery}
            />

            <button
              type="button"
              className="refresh-btn dhl-btn-verb dhl-btn-verb-md w-7 px-0"
              disabled={portCounts.loading}
              title="刷新本地监听端口"
              aria-label="刷新端口列表"
              onClick={() => void portSentinelRef.current?.refresh()}
            >
              <Icon name="refresh" size={14} className={portCounts.loading ? 'spin' : undefined} />
            </button>
          </div>
        )}
      </div>

      <div ref={bodyRef} className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
      {subTab === 'ports' ? (
        <div className="pack-scroll flex flex-1 min-h-0 flex-col overflow-hidden">
          <PortSentinel
            ref={portSentinelRef}
            devOnly={portDevOnly}
            query={portQuery}
            onDevOnlyChange={setPortDevOnly}
            onQueryChange={setPortQuery}
            onCountsChange={handlePortCountsChange}
            onSummary={setPortSummary}
          />
        </div>
      ) : (
        <>
          <div
            className={`pack-scroll flex-1 min-h-0 flex flex-col gap-2 ${
              editing || logExpanded ? 'overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable]' : 'overflow-hidden'
            }`}
            onWheel={scriptPager.onWheel}
          >
          {showRunCard ? (
            <LiquidSurface
              flat
              variant="card"
              data-fx-row="item"
              className={`run-focus is-${task.stage} flex flex-col gap-2 p-2.5 rounded-card`}
              aria-label="当前任务状态"
            >
              <div className="run-top flex items-center justify-between gap-2 min-w-0">
                <div className="run-title flex items-center gap-1.5 min-w-0">
                  <RbStatusMark
                    status={
                      task.stage === 'running'
                        ? 'running'
                        : task.stage === 'done'
                          ? 'success'
                          : task.stage === 'error'
                            ? 'error'
                            : 'cancelled'
                    }
                    size={14}
                    className={`run-dot is-${task.stage} flex-none`}
                  />
                  <span
                    className={`phase-pill is-${task.stage} flex-none px-1.5 py-0.5 rounded-pill text-meta font-medium ${stagePillClass}`}
                  >
                    {heroStatusText}
                  </span>
                  <strong className="text-body font-semibold text-ink truncate">
                    {task.name || '任务'}
                  </strong>
                  {task.env === 'remote' ? (
                    <span className="risk-tag flex-none px-1.5 py-0.5 rounded-badge bg-warning-weak text-warning text-meta font-medium">
                      正式
                    </span>
                  ) : null}
                </div>
                <div className="run-right flex-none inline-flex items-center gap-1.5">
                  <span className="run-time tnum min-w-[92px] text-right whitespace-nowrap text-ctrl font-mono text-ink-2 tabular-nums">
                    {(() => {
                      const raw = running
                        ? remainText || `已用 ${elapsedText}`
                        : `总耗时 ${doneDurationText}`
                      const match = raw.match(/^(.*?)(\d+:\d{2}(?::\d{2})?)(.*)$/)
                      const parts = match ? parseCountdownParts(match[2]!) : null
                      if (!match || !parts) return raw
                      return (
                        <span className="inline-flex items-center justify-end gap-0">
                          {match[1] ? <span>{match[1]}</span> : null}
                          {parts.hours !== null ? (
                            <>
                              <RbCounter value={parts.hours} compact throttleMs={120} />
                              <span>:</span>
                            </>
                          ) : null}
                          <RbCounter value={parts.minutes} padTo={2} compact throttleMs={120} />
                          <span>:</span>
                          <RbCounter value={parts.seconds} padTo={2} compact throttleMs={120} />
                          {match[3] ? <span>{match[3]}</span> : null}
                        </span>
                      )
                    })()}
                  </span>
                  {running ? (
                    <UiButton
                      variant="danger"
                      size="sm"
                      leadingIcon={<Icon name="stop" size={11} />}
                      onClick={() => void stopTask()}
                    >
                      取消
                    </UiButton>
                  ) : (
                    <>
                      {task.apkPath ? (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          disabled={installingApk}
                          leadingIcon={<Icon name="download" size={11} />}
                          title={
                            task.env === 'local'
                              ? '覆盖安装到手机并自动转发端口'
                              : '覆盖安装到手机（不转发端口）'
                          }
                          onClick={() => void installCurrentApk()}
                        >
                          {installingApk ? '安装中…' : '装到手机'}
                        </UiButton>
                      ) : null}
                      {task.kind === 'pack' || task.apkPath ? (
                        <UiButton
                          variant="secondary"
                          size="sm"
                          leadingIcon={<Icon name="folder" size={11} />}
                          onClick={() => void openApkDir()}
                        >
                          打开目录
                        </UiButton>
                      ) : null}
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title="收起任务状态"
                        aria-label="收起任务状态"
                        onClick={dismissRunCard}
                      >
                        <Icon name="close" size={12} />
                      </UiButton>
                    </>
                  )}
                </div>
              </div>

              {task.kind === 'pack' ? (
                <ol
                  className="pack-stepper list-none m-0 p-0 flex items-center justify-between gap-1.5"
                  aria-label="云打包流水线"
                >
                  {PACK_PIPELINE_STEPS.map((step, idx) => {
                    const isError = task.stage === 'error' && idx === failedStepIndex
                    const isDone =
                      task.stage === 'done' ||
                      (task.stage === 'error'
                        ? idx < failedStepIndex
                        : phaseInfo.stepIndex > idx)
                    const isCurrent = running && phaseInfo.stepIndex === idx
                    return (
                      <li
                        key={step.key}
                        className={`step-item flex-1 min-w-0 inline-flex items-center gap-1 text-meta ${
                          isError
                            ? 'is-error text-danger font-semibold'
                            : isCurrent
                              ? 'is-current text-accent-ink font-semibold'
                              : isDone
                                ? 'is-done text-success font-medium'
                                : 'text-ink-2'
                        }`}
                      >
                        <span
                          className={`step-dot flex-none w-1.5 h-1.5 rounded-full ${
                            isError
                              ? 'bg-danger'
                              : isCurrent
                                ? 'bg-accent ring-2 ring-accent/25'
                                : isDone
                                  ? 'bg-success'
                                  : 'bg-line-strong'
                          }`}
                          aria-hidden="true"
                        />
                        <span className="step-label truncate">{step.label}</span>
                      </li>
                    )
                  })}
                </ol>
              ) : null}

              <div className="flex items-center gap-2">
                <div
                  className={`progress relative h-1.5 flex-1 min-w-0 rounded-full bg-[var(--capsule-track)] overflow-hidden${
                    running && progress === null ? ' is-indeterminate' : ''
                  }${task.stage === 'done' ? ' is-done' : ''}${
                    task.stage === 'error' ? ' is-error' : ''
                  }${task.stage === 'cancelled' ? ' is-cancelled' : ''}`}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={
                    displayProgress !== null ? Math.round(displayProgress * 100) : undefined
                  }
                >
                  <span
                    ref={progressFillRef}
                    className={`block h-full rounded-full ${
                      displayProgress !== null ? 'w-full origin-left ' : ''
                    }${
                      task.stage === 'done'
                        ? 'bg-success'
                        : task.stage === 'error'
                          ? 'bg-danger'
                          : task.stage === 'cancelled'
                            ? 'bg-ink-3'
                            : 'bg-accent'
                    }`}
                    style={
                      displayProgress !== null
                        ? { transformOrigin: 'left center' }
                        : undefined
                    }
                  />
                </div>
                {displayProgress !== null ? (
                  <span className="w-[34px] flex-none text-right font-mono text-meta font-semibold text-ink-2 tabular-nums">
                    <RbCounter value={Math.round(displayProgress * 100)} decimals={0} suffix="%" compact throttleMs={140} />
                  </span>
                ) : null}
              </div>

              <div
                className={`run-summary-card lg-glass-card is-${summaryTag.toLowerCase()} flex items-center gap-2 px-3 py-1.5 rounded-control text-ctrl`}
              >
                <span className="summary-badge flex-none px-1.5 py-0.5 rounded-badge bg-[var(--glass-chip-bg)] border border-[var(--glass-chip-border)] text-meta font-mono font-medium text-ink-2">
                  {summaryTag}
                </span>
                <span className="summary-text flex-1 min-w-0 text-ink-2 truncate" title={keySummary}>
                  {keySummary}
                </span>
              </div>

              {logLines.length ? (
                <div className="log-box flex flex-col gap-1.5">
                  <UiButton
                    variant="ghost"
                    size="sm"
                    className="log-toggle justify-between w-full"
                    aria-expanded={logExpanded}
                    onClick={() => setLogExpanded((v) => !v)}
                  >
                    <span className="log-preview truncate">
                      {task.kind === 'pack' ? '构建日志' : '运行日志'}
                    </span>
                    <span className="log-count flex-none inline-flex items-center gap-1 font-medium text-ink-2 tabular-nums">
                      {logExpanded ? '收起' : `展开 (${log.length})`}
                      <Icon
                        name="chevron-down"
                        size={11}
                        className={logExpanded ? 'rotated' : undefined}
                      />
                    </span>
                  </UiButton>
                  {logExpanded ? (
                    <pre
                      ref={logRef}
                      role="log"
                      aria-live="polite"
                      onScroll={(e) => {
                        const el = e.currentTarget
                        logFollowRef.current =
                          el.scrollHeight - el.scrollTop - el.clientHeight < 24
                      }}
                      className="log scroll-y m-0 p-2.5 pr-3 max-h-[160px] overflow-auto rounded-control lg-glass-chip font-mono text-xs leading-relaxed text-ink-2 whitespace-pre-wrap break-all select-text"
                    >
                      {logLines.join('\n')}
                    </pre>
                  ) : null}
                </div>
              ) : null}
            </LiquidSurface>
          ) : null}

          <div
            data-fx-row="item"
            className={`adb-strip dhl-live-strip${adbReady ? ' is-ok' : ''}`}
            aria-label="设备连接状态"
          >
            <div className="status-bar flex flex-1 items-center gap-2 min-w-0">
              <RbStatusMark
                status={
                  adbBusy
                    ? 'running'
                    : adbStateTone === 'is-on'
                      ? 'success'
                      : adbStateTone === 'is-err'
                        ? 'error'
                        : 'idle'
                }
                size={12}
                className={`status-dot flex-none${adbStateTone ? ` ${adbStateTone}` : ''}`}
              />
              <div className="status-copy flex-1 min-w-0 flex items-center gap-2">
                {adbReady && (adb?.devices.length ?? 0) > 1 ? (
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
                  <span
                    className="status-title text-ctrl font-medium text-ink truncate"
                    title={adbReady ? adb?.serial : undefined}
                  >
                    {adbReady ? connectedDeviceLabel : '未连接设备'}
                  </span>
                )}
                {statusNote ? (
                  <small className="status-note text-meta font-mono text-ink-2 truncate tabular-nums">{statusNote}</small>
                ) : null}
              </div>

              {adbReady ? (
                <div className="adb-port flex-none inline-flex items-center gap-1">
                  <label
                    className="port-box inline-flex items-center h-6 px-1.5 rounded-inner bg-[var(--well-bg)] border border-[var(--line)] font-mono text-ctrl text-ink-2"
                    title="本地反向转发端口（1～65535）"
                  >
                    <span className="port-prefix text-ink-3">:</span>
                    <input
                      value={reversePort}
                      onChange={(e) => setReversePort(Number(e.target.value))}
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={65535}
                      aria-label="ADB 转发端口"
                      className="w-12 bg-transparent border-0 text-ctrl font-mono text-ink tabular-nums outline-none"
                      onBlur={() => void onPortCommit()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void onPortCommit()
                        }
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="dhl-btn-verb px-1.5"
                    disabled={adbBusy}
                    onClick={() => void reversePortNow()}
                  >
                    转发
                  </button>
                </div>
              ) : null}

              <button
                type="button"
                className="status-refresh dhl-btn-verb w-6 px-0"
                disabled={adbBusy}
                title="重新检测设备"
                aria-label="重新检测设备"
                onClick={() => void loadAdb()}
              >
                <Icon name="refresh" size={13} className={adbBusy ? 'spin' : undefined} />
              </button>
            </div>
          </div>

          <section className="scripts-section flex flex-1 min-h-0 flex-col gap-1.5 min-w-0" aria-label="脚本">

            {editing ? (
              <div
                className="editor lg-glass-panel flex flex-col gap-2 p-3 rounded-card"
                role="region"
                aria-label="编辑脚本"
              >
                <div className="editor-head flex items-center justify-between">
                  <strong className="text-sm font-semibold text-ink">
                    {editing.id ? '编辑脚本' : '新增脚本'}
                  </strong>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    aria-label="关闭编辑"
                    onClick={cancelEdit}
                  >
                    <Icon name="close" size={12} />
                  </UiButton>
                </div>

                <label className="field flex flex-col gap-1 text-xs text-ink-2">
                  <span>名称</span>
                  <input
                    value={editing.name}
                    onChange={(e) =>
                      setEditing((prev) => (prev ? { ...prev, name: e.target.value } : prev))
                    }
                    type="text"
                    maxLength={40}
                    placeholder="名称"
                    className={fieldInput}
                  />
                </label>

                <div className="field-row grid grid-cols-3 gap-2">
                  <div className="field flex flex-col gap-1 text-xs text-ink-2">
                    <span>环境</span>
                    <ThemedSelect
                      value={editing.env}
                      size="sm"
                      options={SCRIPT_ENV_OPTIONS}
                      ariaLabel="脚本运行环境"
                      onChange={(val) =>
                        setEditing((prev) =>
                          prev
                            ? {
                                ...prev,
                                env: (String(val) === 'remote' ? 'remote' : 'local') as ScriptEnv
                              }
                            : prev
                        )
                      }
                    />
                  </div>
                  <div className="field flex flex-col gap-1 text-xs text-ink-2">
                    <span>类型</span>
                    <ThemedSelect
                      value={editing.kind}
                      size="sm"
                      options={SCRIPT_KIND_OPTIONS}
                      ariaLabel="脚本类型"
                      onChange={(val) =>
                        setEditing((prev) =>
                          prev
                            ? {
                                ...prev,
                                kind: (String(val) === 'pack' ? 'pack' : 'command') as ScriptKind
                              }
                            : prev
                        )
                      }
                    />
                  </div>
                  <label className="field flex flex-col gap-1 text-xs text-ink-2">
                    <span>预估（秒）</span>
                    <input
                      value={editing.estimateSec}
                      onChange={(e) =>
                        setEditing((prev) =>
                          prev ? { ...prev, estimateSec: Number(e.target.value) } : prev
                        )
                      }
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={7200}
                      className={`${fieldInput} tabular-nums`}
                    />
                  </label>
                </div>

                {editing.kind === 'pack' && editing.env === 'remote' ? (
                  <label className="inline-flex items-center gap-2 text-xs text-ink-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={Boolean(editing.skipRemoteIgnore)}
                      onChange={(e) =>
                        setEditing((prev) =>
                          prev ? { ...prev, skipRemoteIgnore: e.target.checked } : prev
                        )
                      }
                    />
                    <span>不忽略本地更改文件（按当前工作区打包）</span>
                  </label>
                ) : null}

                {editing.kind === 'command' ? (
                  <>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>命令</span>
                      <input
                        value={editing.command}
                        onChange={(e) =>
                          setEditing((prev) => (prev ? { ...prev, command: e.target.value } : prev))
                        }
                        type="text"
                        placeholder="命令"
                        className={`${fieldInput} font-mono`}
                      />
                    </label>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>脚本文件</span>
                      <span className="with-button flex items-center gap-1.5">
                        <input
                          value={editing.scriptPath}
                          onChange={(e) =>
                            setEditing((prev) =>
                              prev ? { ...prev, scriptPath: e.target.value } : prev
                            )
                          }
                          type="text"
                          placeholder="脚本路径"
                          className={`${fieldInput} flex-1 font-mono`}
                        />
                        <UiButton
                          variant="secondary"
                          size="md"
                          onClick={() => void pickScriptFile()}
                        >
                          选择
                        </UiButton>
                      </span>
                    </label>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>工作目录</span>
                      <span className="with-button flex items-center gap-1.5">
                        <input
                          value={editing.workDir}
                          onChange={(e) =>
                            setEditing((prev) =>
                              prev ? { ...prev, workDir: e.target.value } : prev
                            )
                          }
                          type="text"
                          placeholder="工作目录"
                          className={`${fieldInput} flex-1 font-mono`}
                        />
                        <UiButton
                          variant="secondary"
                          size="md"
                          onClick={() => void pickWorkDir()}
                        >
                          选择
                        </UiButton>
                      </span>
                    </label>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>前置命令</span>
                      <input
                        value={editing.preCommand}
                        onChange={(e) =>
                          setEditing((prev) =>
                            prev ? { ...prev, preCommand: e.target.value } : prev
                          )
                        }
                        type="text"
                        placeholder="前置命令"
                        className={`${fieldInput} font-mono`}
                      />
                    </label>
                  </>
                ) : null}

                <div className="editor-actions flex items-center gap-2 pt-1">
                  <UiButton
                    variant="primary"
                    size="md"
                    loading={savingScript}
                    onClick={() => void saveScript()}
                  >
                    {savingScript ? '保存中…' : '保存'}
                  </UiButton>
                  {editing.id && editing.history.length ? (
                    <UiButton
                      variant="secondary"
                      size="md"
                      title="清空已记录的历史耗时样本，消除偶发卡顿导致的预估偏差"
                      onClick={() => void resetScriptHistory(editing.id)}
                    >
                      清空历史耗时 ({editing.history.length}次)
                    </UiButton>
                  ) : null}
                  <UiButton variant="secondary" size="md" onClick={cancelEdit}>
                    取消
                  </UiButton>
                </div>
              </div>
            ) : null}

            {loading && !scripts.length ? (
              <p data-fx-row="item" className="empty-hint m-0 py-5 text-center text-xs text-ink-2">读取中…</p>
            ) : !scripts.length ? (
              <p data-fx-row="item" className="empty-hint m-0 py-5 text-center text-xs text-ink-2">暂无脚本</p>
            ) : (
              <div className="flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                <ul ref={scriptListRef} className="script-list list-none m-0 p-0 flex flex-1 min-h-0 flex-col overflow-hidden">
                  {scriptPager.pageItems.map((script) => {
                    const isPromptOpen = confirmDelete === script.id || confirmRun?.id === script.id
                    return (
                  <li
                    key={script.id}
                    data-fx-row="item"
                    className={`script-row dhl-row-flat group flex flex-col flex-none${
                      script.env === 'remote' ? ' is-remote' : ''
                    }${isPromptOpen ? ' is-menu-open' : ''}`}
                  >
                    <div className="script-line flex items-center justify-between gap-2 px-1.5 py-2">
                      <div className="script-info flex-1 min-w-0 flex flex-col gap-0.5" title={scriptMetaTitle(script)}>
                        <div className="script-name-row flex items-center gap-1.5 min-w-0">
                          <strong className="text-body font-medium text-ink truncate">
                            {script.name}
                          </strong>
                          {script.env === 'remote' ? (
                            <span className="risk-tag flex-none px-1.5 py-0.5 rounded-badge bg-warning-weak text-warning text-meta font-medium">
                              正式
                            </span>
                          ) : null}
                          {script.kind === 'pack' ? (
                            <span className="kind-tag flex-none px-1.5 py-0.5 rounded-badge bg-[var(--glass-chip-bg)] text-ink-2 text-meta font-medium">
                              云打包
                            </span>
                          ) : null}
                        </div>
                        <p className="script-sub m-0 flex items-center gap-1 text-meta text-ink-3 truncate">
                          <span className="tnum flex-none font-mono tabular-nums">
                            {estimateText(script)}
                          </span>
                          {script.kind === 'pack' ? (
                            script.env === 'local' ? (
                              <span className="pre-frag truncate">· 按当前工作区</span>
                            ) : script.skipRemoteIgnore ? (
                              <span className="pre-frag truncate">· 不忽略任何更改</span>
                            ) : (
                              <span className="pre-frag truncate">
                                ·{' '}
                                {remoteIgnoreFiles.length
                                  ? `忽略 ${remoteIgnoreFiles.length} 项更改`
                                  : '未配忽略文件'}
                              </span>
                            )
                          ) : (
                            <>
                              {script.command || script.scriptPath ? (
                                <span className="cmd-frag font-mono truncate">
                                  · {script.command || script.scriptPath}
                                </span>
                              ) : null}
                              {script.preCommand ? (
                                <span className="pre-frag flex-none">· 含前置</span>
                              ) : null}
                            </>
                          )}
                        </p>
                      </div>

                      <div className="script-ops flex-none inline-flex items-center gap-1">
                        <div className="script-secondary dhl-row-hover-actions inline-flex items-center gap-0.5">
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            title="编辑"
                            aria-label={`编辑 ${script.name}`}
                            onClick={() => editScript(script)}
                          >
                            <Icon name="edit" size={12} />
                          </UiButton>
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            className="hover:!bg-danger-weak hover:!text-danger"
                            title="删除"
                            aria-label={`删除 ${script.name}`}
                            onClick={() => setConfirmDelete(script.id)}
                          >
                            <Icon name="trash" size={12} />
                          </UiButton>
                        </div>
                        <UiButton
                          variant="secondary"
                          size="sm"
                          className="btn-run"
                          disabled={running || runner.busy}
                          onClick={() => startScript(script)}
                        >
                          运行
                        </UiButton>
                      </div>
                    </div>

                    <GsapPresence
                      mode="out-in"
                      initial={reduced ? false : { opacity: 0, y: -4 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={reduced ? INSTANT_TRANSITION : motionPreset.popTransition}
                    >
                      {confirmDelete === script.id ? (
                        <div
                          key={`del-${script.id}`}
                          className="confirm-bar flex items-center justify-between gap-2 px-3 py-2 lg-glass-chip rounded-control text-xs text-ink-2"
                        >
                          <span>删除「{script.name}」？</span>
                          <div className="confirm-actions flex-none inline-flex items-center gap-1.5">
                            <UiButton
                              variant="danger"
                              size="sm"
                              onClick={() => void removeScript(script.id)}
                            >
                              删除
                            </UiButton>
                            <UiButton
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmDelete(null)}
                            >
                              取消
                            </UiButton>
                          </div>
                        </div>
                      ) : confirmRun?.id === script.id ? (
                        <div
                          key={`run-${script.id}`}
                          className="confirm-bar is-remote flex items-center justify-between gap-2 px-3 py-2 bg-warning-weak/60 border-t border-warning/25 text-xs text-ink"
                        >
                          <div className="confirm-text flex-1 min-w-0 flex flex-col gap-0.5">
                            {confirmRun.skipRemoteIgnore ? (
                              <span>
                                <b className="font-semibold">正式远程</b> · 不忽略文件更改（按当前工作区打包）
                              </span>
                            ) : remoteIgnoreFiles.length ? (
                              <>
                                <span>
                                  忽略 <b className="font-semibold tabular-nums">{remoteIgnoreFiles.length}</b> 个文件
                                </span>
                                <span
                                  className="confirm-files font-mono text-meta text-ink-2 truncate"
                                  title={remoteIgnoreFiles.join('\n')}
                                >
                                  {remoteIgnorePreview}
                                </span>
                              </>
                            ) : (
                              <span>
                                未配置远程忽略文件 · <b className="font-semibold">正式远程</b>
                              </span>
                            )}
                          </div>
                          <div className="confirm-actions flex-none inline-flex items-center gap-1.5">
                            {!confirmRun.skipRemoteIgnore && !remoteIgnoreFiles.length ? (
                              <UiButton
                                variant="secondary"
                                size="sm"
                                onClick={() => {
                                  setConfirmRun(null)
                                  openPackSettings()
                                }}
                              >
                                去配置
                              </UiButton>
                            ) : null}
                            <UiButton
                              variant="primary"
                              size="sm"
                              className="btn-run is-remote"
                              disabled={running || runner.busy}
                              onClick={() => void doStart(script)}
                            >
                              继续
                            </UiButton>
                            <UiButton
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmRun(null)}
                            >
                              取消
                            </UiButton>
                          </div>
                        </div>
                      ) : null}
                    </GsapPresence>
                  </li>
                    )
                  })}
                </ul>
                <PagedStrip
                  page={scriptPager.page}
                  totalPages={scriptPager.totalPages}
                  totalItems={scripts.length}
                  onPageChange={scriptPager.setPage}
                  ariaLabel="脚本分页导航"
                />
              </div>
            )}
          </section>
          </div>

          <footer
            data-fx-row="item"
            className="pack-footer shrink-0 flex items-center justify-between gap-2 pr-2 pt-1.5 pb-1 border-t border-line text-ctrl text-ink-2"
            aria-label="打包配置摘要"
          >
            <button
              className="toggle inline-flex items-center gap-1.5 bg-transparent border-0 p-0 text-ctrl text-ink-2 hover:text-ink disabled:opacity-50"
              type="button"
              aria-pressed={autoInstall}
              disabled={savingSettings}
              title="关闭时只保存 APK 到输出目录，不覆盖手机上已安装的应用"
              onClick={() => void toggleAutoInstall()}
            >
              <MotionSwitch checked={autoInstall} asDecorative size="compact" />
              <span>自动装机</span>
            </button>

            <button
              className={`config-link inline-flex items-center gap-1 min-w-0 bg-transparent border-0 p-0 text-ctrl transition-colors hover:text-ink ${
                !packConfigured ? 'is-missing text-warning font-medium' : 'text-ink-2'
              }`}
              type="button"
              title={configTooltip}
              onClick={openPackSettings}
            >
              <span className="config-summary truncate text-ctrl">
                {packConfigured ? (
                  <>
                    <span className="font-sans">{projectShortName}</span>
                    <span className="font-mono tnum"> · {displayPort}</span>
                  </>
                ) : (
                  '未配置 · 配置'
                )}
              </span>
              <Icon name="settings" size={12} className="flex-none" />
            </button>
          </footer>
        </>
      )}
      </div>
    </div>
  )
}

export default PackConsole
