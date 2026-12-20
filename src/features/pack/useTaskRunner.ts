import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'

export type TaskStage = 'idle' | 'running' | 'done' | 'error' | 'cancelled'

export type PackPhaseKey =
  | 'idle'
  | 'prepare'
  | 'compile'
  | 'upload'
  | 'queue'
  | 'cloud'
  | 'download'
  | 'install'
  | 'done'
  | 'error'
  | 'cancelled'

export interface TaskState {
  stage: TaskStage
  scriptId: string
  name: string
  env: 'local' | 'remote'
  kind: 'command' | 'pack'
  message: string
  detail: string
  startedAt: number
  elapsedMs: number
  estimateSec: number | null
  apkPath: string
  cancelable: boolean
}

export const EMPTY_TASK: TaskState = {
  stage: 'idle',
  scriptId: '',
  name: '',
  env: 'local',
  kind: 'command',
  message: '',
  detail: '',
  startedAt: 0,
  elapsedMs: 0,
  estimateSec: null,
  apkPath: '',
  cancelable: false
}

export const PACK_PIPELINE_STEPS = [
  { key: 'compile', label: '编译' },
  { key: 'upload', label: '上传' },
  { key: 'cloud', label: '云打包' },
  { key: 'finish', label: '产出' }
] as const

export function resolvePackPhase(task: TaskState): {
  key: PackPhaseKey
  label: string
  stepIndex: number
} {
  if (task.stage === 'idle') return { key: 'idle', label: '', stepIndex: -1 }
  if (task.stage === 'done') return { key: 'done', label: '完成', stepIndex: 4 }
  if (task.stage === 'error') return { key: 'error', label: '出错', stepIndex: -1 }
  if (task.stage === 'cancelled') return { key: 'cancelled', label: '已取消', stepIndex: -1 }

  const msg = (task.message || '').trim()
  if (task.kind === 'command') {
    if (msg.includes('编译')) return { key: 'compile', label: '在编译', stepIndex: 0 }
    if (msg.includes('同步') || msg.includes('推送')) return { key: 'upload', label: '在同步', stepIndex: 1 }
    if (msg.includes('校验') || msg.includes('检查')) return { key: 'cloud', label: '在校验', stepIndex: 2 }
    return { key: 'compile', label: '在执行', stepIndex: 0 }
  }

  if (msg.includes('安装') || msg.includes('端口') || msg.includes('手机')) {
    return { key: 'install', label: '在安装', stepIndex: 3 }
  }
  if (msg.includes('下载') || msg.includes('回写') || msg.includes('保存')) {
    return { key: 'download', label: '在下载', stepIndex: 3 }
  }
  if (msg === '完成' || msg.includes('打包成功') || msg.includes('打包完成')) {
    return { key: 'download', label: '在收尾', stepIndex: 3 }
  }
  if (msg.includes('云端打包') || msg.includes('在打包') || msg.includes('签名')) {
    return { key: 'cloud', label: '在打包', stepIndex: 2 }
  }
  if (msg.includes('等待') || msg.includes('排队')) {
    return { key: 'queue', label: '在等待', stepIndex: 2 }
  }
  if (msg.includes('上传') || msg.includes('压缩') || msg.includes('提交')) {
    return { key: 'upload', label: '在上传', stepIndex: 1 }
  }
  if (msg.includes('唤醒') || msg.includes('启动') || msg.includes('就绪')) {
    return { key: 'prepare', label: '唤醒引擎', stepIndex: 0 }
  }
  if (msg.includes('准备') || msg.includes('切换') || msg.includes('打开') || msg.includes('校验')) {
    return { key: 'prepare', label: '准备配置', stepIndex: 0 }
  }
  return { key: 'compile', label: '在编译', stepIndex: 0 }
}

function cleanRawLogLine(raw: string): string {
  let line = raw
    .replace(/^\[(INFO|LOG|WARN|ERR|ERROR)\]\s*/i, '')
    .replace(/^\d{1,2}:\d{2}:\d{2}\s*/, '')
    .trim()
  if (!line) return ''
  line = line
    .replace(/[,，、;；]?\s*预计\s*\d+\s*分钟(?:内|后|左右)?进入打包(?:状态|队列)?/g, '')
    .replace(/^[,，、;；\s]+|[,，、;；\s]+$/g, '')
    .trim()
  return line
}

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? filePath
}

export function extractKeyLogSummary(task: TaskState, logLines: string[]): string {
  if (task.stage === 'error') {
    const errLine = [...logLines]
      .reverse()
      .find((line) => /^\[(ERR|ERROR)\]/i.test(line) || /失败|error|exception/i.test(line))
    const cleaned = errLine ? cleanRawLogLine(errLine) : ''
    const summary = task.detail || cleaned || task.message || '执行出错，请展开日志排查'
    return [...summary].length > 76 ? `${[...summary].slice(0, 75).join('')}…` : summary
  }
  if (task.stage === 'done') {
    const file = task.apkPath ? fileBaseName(task.apkPath) : ''
    if (file) return `已生成 ${file}`
    return task.message || (task.kind === 'pack' ? 'APK 已保存至输出目录' : '命令执行成功')
  }
  if (task.stage === 'cancelled') return '任务已手动取消'

  for (let i = logLines.length - 1; i >= 0; i--) {
    const candidate = cleanRawLogLine(logLines[i] ?? '')
    if (!candidate) continue
    if (/^(chunk|asset|built at|---+|===+)/i.test(candidate)) continue
    return [...candidate].length > 56 ? `${[...candidate].slice(0, 55).join('')}…` : candidate
  }
  return resolvePackPhase(task).label || task.message || '准备执行…'
}

export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

export function formatMinuteDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000))
  const mins = Math.floor(totalSec / 60)
  const secs = totalSec % 60
  if (mins <= 0) return `${totalSec}秒`
  return secs > 0 ? `${mins}分${secs}秒` : `${mins}分钟`
}

export function calcTaskProgress(task: TaskState, elapsedMs: number): number | null {
  if (task.stage === 'done') return 1
  if (task.stage === 'running') {
    if (!task.estimateSec || task.estimateSec <= 0) return null
    return Math.min(0.99, Math.max(0, elapsedMs / (task.estimateSec * 1000)))
  }
  if (task.estimateSec && task.estimateSec > 0) {
    return Math.min(1, Math.max(0, task.elapsedMs / (task.estimateSec * 1000)))
  }
  return null
}

export function capsuleTaskText(task: TaskState, elapsedMs: number): string {
  const phase = resolvePackPhase(task)
  if (task.stage === 'done') {
    const verb = task.kind === 'pack' ? '打包完成' : '执行完成'
    return `${verb} · ${formatMinuteDuration(task.elapsedMs || elapsedMs)}`
  }
  if (task.stage === 'error') return task.kind === 'pack' ? '打包出错' : '执行出错'
  if (task.stage === 'cancelled') return '已取消'
  if (task.stage !== 'running') return task.name || '任务'

  const label = phase.label || '在执行'
  const showEstimate =
    phase.key !== 'prepare' &&
    !!task.estimateSec &&
    task.estimateSec > 0 &&
    elapsedMs < task.estimateSec * 1000
  if (showEstimate && task.estimateSec) {
    return `${label} · 约剩 ${clock(task.estimateSec * 1000 - elapsedMs)}`
  }
  return `${label} · ${clock(elapsedMs)}`
}

interface SharedTaskStoreState {
  task: TaskState
  log: string[]
  nowMs: number
  /** 运行中最近一次已知的流水线步骤下标，用于出错时定位失败步骤 */
  lastStepIndex: number
  lastStepStartedAt: number
}

export const useTaskRunnerStore = create<SharedTaskStoreState>()(() => ({
  task: { ...EMPTY_TASK },
  log: [],
  nowMs: Date.now(),
  lastStepIndex: 0,
  lastStepStartedAt: 0
}))

function applyTaskState(next: TaskState): void {
  if (next.stage === 'running') {
    const step = Math.max(0, Math.min(3, resolvePackPhase(next).stepIndex))
    useTaskRunnerStore.setState({
      task: next,
      lastStepIndex: step,
      lastStepStartedAt: next.startedAt
    })
    return
  }
  useTaskRunnerStore.setState({ task: next })
}

/** 任务出错时返回真实失败步骤下标（0-3），不再固定回退到第 0 步。 */
export function resolvePackFailedStepIndex(task: TaskState): number {
  if (task.stage !== 'error') return -1
  const state = useTaskRunnerStore.getState()
  if (state.lastStepStartedAt && state.lastStepStartedAt === task.startedAt) {
    return Math.max(0, Math.min(3, state.lastStepIndex))
  }
  const text = `${task.message || ''} ${task.detail || ''}`
  if (/安装|下载|回写|保存|产出/.test(text)) return 3
  if (/云端|打包|签名|排队|等待/.test(text)) return 2
  if (/上传|压缩|提交|同步/.test(text)) return 1
  return 0
}

let sharedTicker: ReturnType<typeof setInterval> | undefined

function readSafeWindowLabel(): string {
  try {
    return getCurrentWindow().label
  } catch {
    return ''
  }
}

function ensureTicker(running: boolean): void {
  if (running && !sharedTicker) {
    useTaskRunnerStore.setState({ nowMs: Date.now() })
    sharedTicker = setInterval(() => {
      useTaskRunnerStore.setState({ nowMs: Date.now() })
    }, 1000)
  } else if (!running && sharedTicker) {
    clearInterval(sharedTicker)
    sharedTicker = undefined
  }
}

export interface SharedTaskSubscriptionDeps {
  listenState: (cb: (next: TaskState) => void) => Promise<() => void>
  listenLog: (cb: (payload: string | string[]) => void) => Promise<() => void>
  onStopAll?: () => void
}

export function createSharedTaskSubscription(
  deps: SharedTaskSubscriptionDeps,
  handlers: {
    onState: (next: TaskState) => void
    onLog: (payload: string | string[]) => void
  }
) {
  let listenerCount = 0
  let stopSharedState: (() => void) | undefined
  let stopSharedLog: (() => void) | undefined
  let stateInitPromise: Promise<void> | undefined
  let logInitPromise: Promise<void> | undefined

  function clearSharedListeners(): void {
    const prevState = stopSharedState
    const prevLog = stopSharedLog
    stopSharedState = undefined
    stopSharedLog = undefined
    prevState?.()
    prevLog?.()
  }

  function ensureStateListener(): Promise<void> {
    if (stopSharedState) return Promise.resolve()
    if (!stateInitPromise) {
      const current = (async () => {
        const unlisten = await deps.listenState(handlers.onState)
        if (listenerCount <= 0 || stopSharedState !== undefined) {
          unlisten()
          if (listenerCount <= 0) clearSharedListeners()
          return
        }
        stopSharedState = unlisten
      })().finally(() => {
        if (stateInitPromise === current) stateInitPromise = undefined
      })
      stateInitPromise = current
    }
    return stateInitPromise
  }

  function ensureLogListener(): Promise<void> {
    if (stopSharedLog) return Promise.resolve()
    if (!logInitPromise) {
      const current = (async () => {
        const unlisten = await deps.listenLog(handlers.onLog)
        if (listenerCount <= 0 || stopSharedLog !== undefined) {
          unlisten()
          if (listenerCount <= 0) clearSharedListeners()
          return
        }
        stopSharedLog = unlisten
      })().finally(() => {
        if (logInitPromise === current) logInitPromise = undefined
      })
      logInitPromise = current
    }
    return logInitPromise
  }

  return {
    acquire() {
      listenerCount++
    },
    async subscribe(withLog: boolean, isDisposed: () => boolean) {
      await ensureStateListener()
      if (!isDisposed() && listenerCount > 0 && withLog) {
        await ensureLogListener()
      }
    },
    release() {
      listenerCount = Math.max(0, listenerCount - 1)
      if (listenerCount === 0) {
        clearSharedListeners()
        deps.onStopAll?.()
      }
    },
    getCount: () => listenerCount,
    hasStateListener: () => Boolean(stopSharedState),
    hasLogListener: () => Boolean(stopSharedLog)
  }
}

async function refreshShared(withLog: boolean): Promise<void> {
  const next = await invokeHost<TaskState | null>('task_state')
  if (!next) return
  applyTaskState(next)
  ensureTicker(next.stage === 'running')
  if (withLog) {
    const lines = await invokeHost<string[] | null>('task_log')
    if (Array.isArray(lines)) useTaskRunnerStore.setState({ log: lines })
  }
}

const sharedSubscription = createSharedTaskSubscription(
  {
    listenState: (cb) => listenHost<TaskState>('task-state', cb),
    listenLog: (cb) => listenHost<string | string[]>('task-log', cb),
    onStopAll: () => ensureTicker(false)
  },
  {
    onState: (next) => {
      if (!next) return
      applyTaskState(next)
      ensureTicker(next.stage === 'running')
      if (next.stage !== 'running') {
        void invokeHost<string[] | null>('task_log')
          .then((lines) => {
            if (Array.isArray(lines)) useTaskRunnerStore.setState({ log: lines })
          })
          .catch(() => {})
      }
    },
    onLog: (payload) => {
      const incoming = Array.isArray(payload) ? payload : [payload]
      if (incoming.length) {
        useTaskRunnerStore.setState((prev) => ({
          log: [...prev.log, ...incoming].slice(-200)
        }))
      }
    }
  }
)

const EMPTY_LOG_LIST: string[] = []

export function useTaskRunner(report: (message: string) => void, options: { withLog?: boolean } = {}) {
  const withLog = Boolean(options.withLog)
  const task = useTaskRunnerStore((s) => s.task)
  const log = useTaskRunnerStore((s) => (withLog ? s.log : EMPTY_LOG_LIST))
  const nowMs = useTaskRunnerStore((s) => s.nowMs)
  const lastStepIndex = useTaskRunnerStore((s) => s.lastStepIndex)
  const lastStepStartedAt = useTaskRunnerStore((s) => s.lastStepStartedAt)
  const [busy, setBusy] = useState(false)
  const reportRef = useRef(report)
  reportRef.current = report

  useEffect(() => {
    let disposed = false
    sharedSubscription.acquire()
    if (readSafeWindowLabel() === 'bar') {
      void (async () => {
        try {
          await sharedSubscription.subscribe(withLog, () => disposed)
          if (!disposed && sharedSubscription.getCount() > 0) {
            await refreshShared(withLog)
          }
        } catch {
          // 保持空闲
        }
      })()
    }
    return () => {
      disposed = true
      sharedSubscription.release()
    }
  }, [withLog])

  const elapsedMs = useMemo(
    () => (task.stage === 'running' && task.startedAt ? Math.max(0, nowMs - task.startedAt) : task.elapsedMs),
    [task.stage, task.startedAt, task.elapsedMs, nowMs]
  )

  const refresh = useCallback(async () => {
    await refreshShared(withLog)
  }, [withLog])

  const start = useCallback(
    async (id: string): Promise<boolean> => {
      if (useTaskRunnerStore.getState().task.stage === 'running' || busy) return false
      setBusy(true)
      try {
        await invokeHost('start_pack_task', { id })
        await refresh()
        return true
      } catch (error) {
        reportRef.current(String(error))
        return false
      } finally {
        setBusy(false)
      }
    },
    [busy, refresh]
  )

  const cancel = useCallback(async () => {
    try {
      await invokeHost('cancel_pack_task')
    } catch (error) {
      reportRef.current(String(error))
    }
  }, [])

  return { task, log, elapsedMs, busy, lastStepIndex, lastStepStartedAt, start, cancel, refresh }
}
