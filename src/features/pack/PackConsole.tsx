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
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import MotionSwitch from '@/components/MotionSwitch'
import ThemedSelect from '@/components/ThemedSelect'
import PortSentinel from './PortSentinel'
import { gsap, startPulseLoop } from '@/lib/gsapMotion'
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
  resolvePackPhase,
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
  const { task, log, elapsedMs } = runner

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
  const [installingApk, setInstallingApk] = useState(false)
  const [dismissedRunKey, setDismissedRunKey] = useState('')
  const [logExpanded, setLogExpanded] = useState(false)
  const [portSummary, setPortSummary] = useState('')

  const progressFillRef = useRef<HTMLSpanElement | null>(null)
  const runDotRef = useRef<HTMLSpanElement | null>(null)
  const settingsRef = useRef<PackSettings | null>(null)
  settingsRef.current = settings

  const running = task.stage === 'running'
  const logLines = useMemo(() => log.slice(-80), [log])
  const runKey = `${task.startedAt}:${task.stage}`
  const showRunCard = task.stage !== 'idle' && (running || dismissedRunKey !== runKey)

  useEffect(() => {
    setLogExpanded(false)
  }, [task.startedAt])

  const elapsedText = useMemo(() => clock(elapsedMs), [elapsedMs])
  const phaseInfo = useMemo(() => resolvePackPhase(task), [task])
  const remainText = useMemo(() => {
    const estimate = task.estimateSec
    if (!estimate || phaseInfo.key === 'prepare') return ''
    const remain = estimate * 1000 - elapsedMs
    return remain > 0 ? `约剩 ${clock(remain)}` : `收尾中 · ${clock(elapsedMs)}`
  }, [task.estimateSec, phaseInfo.key, elapsedMs])

  const doneDurationText = useMemo(
    () => formatMinuteDuration(task.elapsedMs || elapsedMs),
    [task.elapsedMs, elapsedMs]
  )
  const progress = useMemo(() => calcTaskProgress(task, elapsedMs), [task, elapsedMs])
  const heroStatusText = useMemo(() => {
    if (task.stage === 'running') return phaseInfo.label || '在执行'
    if (task.stage === 'done') return '完成'
    if (task.stage === 'cancelled') return '已取消'
    if (task.stage === 'error') return '出错'
    return ''
  }, [task.stage, phaseInfo.label])

  const keySummary = useMemo(() => extractKeyLogSummary(task, log), [task, log])
  const summaryTag = useMemo<'INFO' | 'ERR' | 'DONE' | 'STOP'>(() => {
    if (task.stage === 'error') return 'ERR'
    if (task.stage === 'done') return 'DONE'
    if (task.stage === 'cancelled') return 'STOP'
    return 'INFO'
  }, [task.stage])

  useEffect(() => {
    const el = progressFillRef.current
    if (!el || progress === null) return
    if (reduced) {
      gsap.set(el, { width: `${Math.round(progress * 100)}%` })
    } else {
      gsap.to(el, {
        width: `${Math.round(progress * 100)}%`,
        duration: 0.42,
        ease: 'power2.out',
        overwrite: 'auto'
      })
    }
  }, [progress, reduced])

  useEffect(() => {
    const el = runDotRef.current
    if (!el || !running || reduced) return
    const tween = startPulseLoop(el, { scale: [1, 1.38], opacity: [0.75, 1], duration: 1.2 })
    return () => {
      tween?.kill()
      gsap.set(el, { clearProps: 'transform,opacity' })
    }
  }, [running, reduced, showRunCard])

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
    if (!adbReady) return '用数据线连接手机，并在手机上允许 USB 调试'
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
        pushToast('已有任务在运行，请先等它结束或取消', 'info')
        return
      }
      if (script.env === 'remote' && script.kind === 'pack') {
        setConfirmRun(script)
        return
      }
      void doStart(script)
    },
    [running, doStart]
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
    if (!editing) return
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
          ? 'bg-surface-3 text-ink-2'
          : 'bg-accent-weak text-accent-ink'

  const btnInline =
    'btn-inline inline-flex items-center justify-center gap-1 h-6 px-2 rounded-chip border border-line-strong bg-surface-2 text-ink-2 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none'
  const btnInlineDanger =
    'btn-inline danger inline-flex items-center justify-center gap-1 h-6 px-2 rounded-chip border border-danger/30 bg-danger-weak text-danger text-xs font-semibold whitespace-nowrap transition-colors hover:bg-danger hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40 disabled:opacity-45 disabled:pointer-events-none'
  const iconAction =
    'icon-action inline-flex items-center justify-center w-6 h-6 rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none'
  const fieldInput =
    'lg-glass-chip w-full h-7 px-2 rounded-chip text-ink text-xs placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-accent/35 focus:border-accent'

  return (
    <div className="pack-console flex flex-col gap-2.5 min-w-0 text-ink">
      <div
        className="console-subtabs flex items-center gap-4 border-b border-line px-0.5"
        role="tablist"
        aria-label="控制台视图"
      >
        <button
          type="button"
          role="tab"
          className={`subtab-btn relative pb-1.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-none ${
            subTab === 'scripts'
              ? 'is-active text-ink font-semibold after:content-[""] after:absolute after:left-0 after:right-0 after:-bottom-px after:h-0.5 after:rounded-full after:bg-accent'
              : 'text-ink-3 font-medium hover:text-ink'
          }`}
          aria-selected={subTab === 'scripts'}
          onClick={() => setSubTab('scripts')}
        >
          脚本任务
        </button>
        <button
          type="button"
          role="tab"
          className={`subtab-btn relative pb-1.5 text-sm whitespace-nowrap transition-colors focus-visible:outline-none ${
            subTab === 'ports'
              ? 'is-active text-ink font-semibold after:content-[""] after:absolute after:left-0 after:right-0 after:-bottom-px after:h-0.5 after:rounded-full after:bg-accent'
              : 'text-ink-3 font-medium hover:text-ink'
          }`}
          aria-selected={subTab === 'ports'}
          onClick={() => setSubTab('ports')}
        >
          端口哨兵
        </button>
      </div>

      {subTab === 'ports' ? (
        <PortSentinel onSummary={setPortSummary} />
      ) : (
        <>
          {showRunCard ? (
            <LiquidSurface
              variant="card"
              className={`run-focus is-${task.stage} flex flex-col gap-2 p-2.5 rounded-card`}
              aria-label="当前任务状态"
            >
              <div className="run-top flex items-center justify-between gap-2 min-w-0">
                <div className="run-title flex items-center gap-1.5 min-w-0">
                  <span
                    ref={runDotRef}
                    className={`run-dot is-${task.stage} flex-none w-2 h-2 rounded-full ${stageDotClass}`}
                    aria-hidden="true"
                  />
                  <span
                    className={`phase-pill is-${task.stage} flex-none px-1.5 py-0.5 rounded-chip text-2xs font-semibold ${stagePillClass}`}
                  >
                    {heroStatusText}
                  </span>
                  <strong className="text-sm font-semibold text-ink truncate">
                    {task.name || '任务'}
                  </strong>
                  {task.env === 'remote' ? (
                    <span className="risk-tag flex-none px-1.5 py-0.5 rounded bg-warning-weak text-warning text-2xs font-semibold">
                      正式
                    </span>
                  ) : null}
                </div>
                <div className="run-right flex-none inline-flex items-center gap-1.5">
                  <span className="run-time tnum text-2xs font-mono text-ink-3 tabular-nums">
                    {running
                      ? remainText || `已用 ${elapsedText}`
                      : `总耗时 ${doneDurationText}`}
                  </span>
                  {running ? (
                    <button className={btnInlineDanger} type="button" onClick={() => void stopTask()}>
                      <Icon name="stop" size={11} />
                      取消
                    </button>
                  ) : (
                    <>
                      {task.apkPath ? (
                        <button
                          className={btnInline}
                          type="button"
                          disabled={installingApk}
                          title={
                            task.env === 'local'
                              ? '覆盖安装到手机并自动转发端口'
                              : '覆盖安装到手机（不转发端口）'
                          }
                          onClick={() => void installCurrentApk()}
                        >
                          <Icon name="download" size={11} />
                          {installingApk ? '安装中…' : '装到手机'}
                        </button>
                      ) : null}
                      {task.kind === 'pack' || task.apkPath ? (
                        <button
                          className={btnInline}
                          type="button"
                          onClick={() => void openApkDir()}
                        >
                          <Icon name="folder" size={11} />
                          打开目录
                        </button>
                      ) : null}
                      <button
                        className={iconAction}
                        type="button"
                        title="收起任务状态"
                        aria-label="收起任务状态"
                        onClick={dismissRunCard}
                      >
                        <Icon name="close" size={12} />
                      </button>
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
                    const isDone = task.stage === 'done' || phaseInfo.stepIndex > idx
                    const isCurrent = running && phaseInfo.stepIndex === idx
                    const isError =
                      task.stage === 'error' && idx === Math.max(0, phaseInfo.stepIndex)
                    return (
                      <li
                        key={step.key}
                        className={`step-item flex-1 min-w-0 inline-flex items-center gap-1 text-2xs ${
                          isError
                            ? 'is-error text-danger font-semibold'
                            : isCurrent
                              ? 'is-current text-accent-ink font-semibold'
                              : isDone
                                ? 'is-done text-success font-medium'
                                : 'text-ink-3'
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

              <div
                className={`progress relative h-1.5 w-full rounded-full bg-well overflow-hidden${
                  running && progress === null ? ' is-indeterminate' : ''
                }${task.stage === 'done' ? ' is-done' : ''}${
                  task.stage === 'error' ? ' is-error' : ''
                }${task.stage === 'cancelled' ? ' is-cancelled' : ''}`}
              >
                <span
                  ref={progressFillRef}
                  className={`block h-full rounded-full transition-[width] duration-200 ${
                    task.stage === 'done'
                      ? 'bg-success'
                      : task.stage === 'error'
                        ? 'bg-danger'
                        : task.stage === 'cancelled'
                          ? 'bg-ink-3'
                          : 'bg-accent'
                  }`}
                  style={
                    progress !== null ? { width: `${Math.round(progress * 100)}%` } : undefined
                  }
                />
              </div>

              <div
                className={`run-summary-card lg-glass-card is-${summaryTag.toLowerCase()} flex items-center gap-2 px-2.5 py-1.5 rounded-tile text-xs`}
              >
                <span className="summary-badge flex-none px-1.5 py-0.5 rounded bg-surface-2 border border-line text-2xs font-mono font-semibold text-ink-2">
                  {summaryTag}
                </span>
                <span className="summary-text flex-1 min-w-0 text-ink-2 truncate" title={keySummary}>
                  {keySummary}
                </span>
              </div>

              {logLines.length ? (
                <div className="log-box flex flex-col gap-1.5">
                  <button
                    className="log-toggle flex items-center justify-between gap-2 w-full px-2 py-1 rounded-chip bg-transparent text-2xs text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                    type="button"
                    aria-expanded={logExpanded}
                    onClick={() => setLogExpanded((v) => !v)}
                  >
                    <span className="log-preview truncate">
                      {logExpanded ? '收起完整构建日志' : '点击展开完整日志（默认折叠）'}
                    </span>
                    <span className="log-count flex-none inline-flex items-center gap-1 font-medium text-ink-2">
                      {logExpanded ? '收起日志' : `展开日志 (${logLines.length})`}
                      <Icon
                        name="chevron-down"
                        size={11}
                        className={logExpanded ? 'rotated' : undefined}
                      />
                    </span>
                  </button>
                  {logExpanded ? (
                    <pre className="log scroll-y m-0 p-2.5 max-h-[160px] overflow-auto rounded-tile bg-well border border-line font-mono text-2xs leading-relaxed text-ink-2 whitespace-pre-wrap break-all select-text">
                      {logLines.join('\n')}
                    </pre>
                  ) : null}
                </div>
              ) : null}
            </LiquidSurface>
          ) : null}

          <LiquidSurface
            variant="card"
            className={`adb-strip px-2.5 py-1.5 rounded-card${
              adbReady ? ' is-ok' : ''
            }`}
            aria-label="设备连接状态"
          >
            <div className="status-bar flex items-center gap-2 min-w-0">
              <span
                className={`status-dot flex-none w-2 h-2 rounded-full ${
                  adbStateTone === 'is-on'
                    ? 'is-on bg-success'
                    : adbStateTone === 'is-err'
                      ? 'is-err bg-danger'
                      : 'bg-ink-3/50'
                }`}
                aria-hidden="true"
              />
              <div className="status-copy flex-1 min-w-0 flex items-center gap-2">
                {adbReady && (adb?.devices.length ?? 0) > 1 ? (
                  <ThemedSelect
                    className="device-select"
                    size="sm"
                    value={adb?.serial ?? ''}
                    options={adbDeviceOptions}
                    ariaLabel="选择调试设备"
                    onChange={(val) => void chooseDevice(String(val))}
                  />
                ) : (
                  <b
                    className="status-title text-sm font-semibold text-ink truncate"
                    title={adbReady ? adb?.serial : undefined}
                  >
                    {adbReady ? connectedDeviceLabel : '未连接设备'}
                  </b>
                )}
                {statusNote ? (
                  <small className="status-note text-xs text-ink-3 truncate">{statusNote}</small>
                ) : null}
              </div>

              {adbReady ? (
                <div className="adb-port flex-none inline-flex items-center gap-1">
                  <label
                    className="port-box inline-flex items-center h-6 px-1.5 rounded-chip bg-well shadow-[var(--well-shadow)] font-mono text-xs text-ink-2"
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
                      className="w-12 bg-transparent border-0 text-xs font-mono text-ink tabular-nums focus:outline-none"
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
                    className={btnInline}
                    type="button"
                    disabled={adbBusy}
                    onClick={() => void reversePortNow()}
                  >
                    转发
                  </button>
                </div>
              ) : null}

              <button
                className={`${iconAction} status-refresh`}
                type="button"
                disabled={adbBusy}
                title="重新检测设备"
                aria-label="重新检测设备"
                onClick={() => void loadAdb()}
              >
                <Icon name="refresh" size={13} className={adbBusy ? 'spin' : undefined} />
              </button>
            </div>
          </LiquidSurface>

          <section className="scripts-section flex flex-col gap-1.5 min-w-0" aria-label="脚本">
            <header className="section-head flex items-center justify-between px-0.5">
              <h3 className="m-0 text-xs font-semibold text-ink-3 tracking-wide">脚本</h3>
              <button
                className={`${iconAction} add-script`}
                type="button"
                title="新增脚本"
                aria-label="新增脚本"
                onClick={newScript}
              >
                <Icon name="plus" size={14} />
              </button>
            </header>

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
                  <button
                    className={iconAction}
                    type="button"
                    aria-label="关闭编辑"
                    onClick={cancelEdit}
                  >
                    <Icon name="close" size={12} />
                  </button>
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
                    placeholder="例如：本地联调"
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
                        placeholder={`adb reverse tcp:${displayPort} tcp:${displayPort}`}
                        className={`${fieldInput} font-mono`}
                      />
                    </label>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>或脚本（.ps1 / .bat）</span>
                      <span className="with-button flex items-center gap-1.5">
                        <input
                          value={editing.scriptPath}
                          onChange={(e) =>
                            setEditing((prev) =>
                              prev ? { ...prev, scriptPath: e.target.value } : prev
                            )
                          }
                          type="text"
                          placeholder="留空则用上面的命令"
                          className={`${fieldInput} flex-1 font-mono`}
                        />
                        <button
                          className={btnInline}
                          type="button"
                          onClick={() => void pickScriptFile()}
                        >
                          选择
                        </button>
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
                          placeholder="留空：脚本用自身目录"
                          className={`${fieldInput} flex-1 font-mono`}
                        />
                        <button
                          className={btnInline}
                          type="button"
                          onClick={() => void pickWorkDir()}
                        >
                          选择
                        </button>
                      </span>
                    </label>
                    <label className="field flex flex-col gap-1 text-xs text-ink-2">
                      <span>前置命令（可选，失败则不继续）</span>
                      <input
                        value={editing.preCommand}
                        onChange={(e) =>
                          setEditing((prev) =>
                            prev ? { ...prev, preCommand: e.target.value } : prev
                          )
                        }
                        type="text"
                        placeholder={`例如：adb reverse tcp:${displayPort} tcp:${displayPort}`}
                        className={`${fieldInput} font-mono`}
                      />
                    </label>
                  </>
                ) : (
                  <p className="editor-note m-0 px-2.5 py-2 rounded-chip bg-surface-2 border border-line text-xs text-ink-2">
                    云打包走内置 HBuilderX CLI 流水线；项目与输出目录可在「设置 → 打包与联调」修改。
                  </p>
                )}

                <div className="editor-actions flex items-center gap-1.5 pt-1">
                  <button
                    className="btn-primary inline-flex items-center justify-center h-7 px-3 rounded-chip bg-accent text-accent-text text-xs font-semibold hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    type="button"
                    onClick={() => void saveScript()}
                  >
                    保存
                  </button>
                  {editing.id && editing.history.length ? (
                    <button
                      className={btnInline}
                      type="button"
                      title="清空已记录的历史耗时样本，消除偶发卡顿导致的预估偏差"
                      onClick={() => void resetScriptHistory(editing.id)}
                    >
                      清空历史耗时 ({editing.history.length}次)
                    </button>
                  ) : null}
                  <button className={btnInline} type="button" onClick={cancelEdit}>
                    取消
                  </button>
                </div>
              </div>
            ) : null}

            {loading && !scripts.length ? (
              <p className="empty-hint m-0 py-5 text-center text-xs text-ink-3">读取中…</p>
            ) : !scripts.length ? (
              <p className="empty-hint m-0 py-5 text-center text-xs text-ink-3">
                还没有脚本，点右上角「新增」。
              </p>
            ) : (
              <ul className="script-list list-none m-0 p-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)] overflow-hidden">
                {scripts.map((script) => (
                  <li
                    key={script.id}
                    className={`script-row group flex flex-col border-b border-line last:border-b-0 transition-colors hover:bg-[var(--hover)]${
                      script.env === 'remote' ? ' is-remote' : ''
                    }`}
                  >
                    <div className="script-line flex items-center justify-between gap-2 px-3 py-2">
                      <div className="script-info flex-1 min-w-0 flex flex-col gap-0.5" title={scriptMetaTitle(script)}>
                        <div className="script-name-row flex items-center gap-1.5 min-w-0">
                          <strong className="text-sm font-medium text-ink truncate">
                            {script.name}
                          </strong>
                          {script.env === 'remote' ? (
                            <span className="risk-tag flex-none px-1.5 py-0.5 rounded bg-warning-weak text-warning text-2xs font-semibold">
                              正式
                            </span>
                          ) : null}
                          {script.kind === 'pack' ? (
                            <span className="kind-tag flex-none px-1.5 py-0.5 rounded bg-surface-3 text-ink-2 text-2xs font-medium">
                              云打包
                            </span>
                          ) : null}
                        </div>
                        <p className="script-sub m-0 flex items-center gap-1 text-2xs text-ink-3 truncate">
                          <span className="tnum flex-none font-mono tabular-nums">
                            {estimateText(script)}
                          </span>
                          {script.kind === 'pack' ? (
                            script.env === 'local' ? (
                              <span className="pre-frag truncate">· 按当前工作区</span>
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

                      <div className="script-ops flex-none inline-flex items-center gap-1.5">
                        <div className="script-secondary inline-flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                          <button
                            className={iconAction}
                            type="button"
                            title="编辑"
                            aria-label={`编辑 ${script.name}`}
                            onClick={() => editScript(script)}
                          >
                            <Icon name="edit" size={12} />
                          </button>
                          <button
                            className={`${iconAction} danger hover:bg-danger-weak hover:text-danger`}
                            type="button"
                            title="删除"
                            aria-label={`删除 ${script.name}`}
                            onClick={() => setConfirmDelete(script.id)}
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </div>
                        <button
                          className={`btn-run inline-flex items-center justify-center h-6 px-2.5 rounded-chip text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none ${
                            script.env === 'remote'
                              ? 'is-remote bg-warning-weak text-warning border border-warning/30 hover:bg-warning hover:text-white'
                              : 'bg-accent text-accent-text hover:bg-accent-hover'
                          }`}
                          type="button"
                          disabled={running}
                          onClick={() => startScript(script)}
                        >
                          运行
                        </button>
                        <span className="run-arrow hidden" aria-hidden="true">
                          <svg
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.6"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="M5 12h14M13 6l6 6-6 6" />
                          </svg>
                        </span>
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
                          className="confirm-bar flex items-center justify-between gap-2 px-3 py-2 bg-well border-t border-line text-xs text-ink-2"
                        >
                          <span>删除「{script.name}」及其历史耗时？</span>
                          <div className="confirm-actions flex-none inline-flex items-center gap-1.5">
                            <button
                              className={btnInlineDanger}
                              type="button"
                              onClick={() => void removeScript(script.id)}
                            >
                              删除
                            </button>
                            <button
                              className={btnInline}
                              type="button"
                              onClick={() => setConfirmDelete(null)}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : confirmRun?.id === script.id ? (
                        <div
                          key={`run-${script.id}`}
                          className="confirm-bar is-remote flex items-center justify-between gap-2 px-3 py-2 bg-warning-weak/60 border-t border-warning/25 text-xs text-ink"
                        >
                          <div className="confirm-text flex-1 min-w-0 flex flex-col gap-0.5">
                            {remoteIgnoreFiles.length ? (
                              <>
                                <span>
                                  将临时忽略 <b>{remoteIgnoreFiles.length}</b>{' '}
                                  个文件的本地更改（云端排队后自动还原）：
                                </span>
                                <span
                                  className="confirm-files font-mono text-2xs text-ink-2 truncate"
                                  title={remoteIgnoreFiles.join('\n')}
                                >
                                  {remoteIgnorePreview}
                                </span>
                              </>
                            ) : (
                              <span>
                                未配置「远程忽略文件」，将按当前工作区直接提交
                                <b>正式远程</b>云打包。
                              </span>
                            )}
                          </div>
                          <div className="confirm-actions flex-none inline-flex items-center gap-1.5">
                            {!remoteIgnoreFiles.length ? (
                              <button
                                className={btnInline}
                                type="button"
                                onClick={() => {
                                  setConfirmRun(null)
                                  openPackSettings()
                                }}
                              >
                                去配置
                              </button>
                            ) : null}
                            <button
                              className="btn-run is-remote inline-flex items-center justify-center h-6 px-2.5 rounded-chip bg-warning text-white text-xs font-semibold hover:opacity-90 disabled:opacity-45"
                              type="button"
                              disabled={running}
                              onClick={() => void doStart(script)}
                            >
                              继续
                            </button>
                            <button
                              className={btnInline}
                              type="button"
                              onClick={() => setConfirmRun(null)}
                            >
                              取消
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </GsapPresence>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <footer
            className="pack-footer flex items-center justify-between gap-2 pt-1.5 border-t border-line text-xs text-ink-2"
            aria-label="打包配置摘要"
          >
            <button
              className="toggle inline-flex items-center gap-1.5 bg-transparent border-0 p-0 text-xs text-ink-2 hover:text-ink disabled:opacity-50"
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
              className={`config-link inline-flex items-center gap-1 min-w-0 bg-transparent border-0 p-0 text-xs transition-colors hover:text-ink ${
                !packConfigured ? 'is-missing text-warning font-medium' : 'text-ink-3'
              }`}
              type="button"
              title={configTooltip}
              onClick={openPackSettings}
            >
              <span className="config-summary truncate font-mono text-2xs">
                {packConfigured
                  ? `${projectShortName} · :${displayPort}`
                  : '未配置打包路径 · 配置'}
              </span>
              <Icon name="settings" size={12} />
            </button>
          </footer>
        </>
      )}
    </div>
  )
}

export default PackConsole
