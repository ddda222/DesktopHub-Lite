import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import {
  EMPTY_TASK,
  PACK_PIPELINE_STEPS,
  calcTaskProgress,
  capsuleTaskText,
  cleanRawLogLine,
  clock,
  extractKeyLogSummary,
  formatCountdownClock,
  formatMinuteDuration,
  parseCloudQueueFromLogLine,
  resolvePackPhase,
  resolvePackRemainText,
  resolveQueueCountdown,
  type CloudQueueInfo,
  type PackPhaseKey,
  type QueueCountdownState,
  type TaskStage,
  type TaskState
} from './packProgress'

export {
  EMPTY_TASK,
  PACK_PIPELINE_STEPS,
  calcTaskProgress,
  capsuleTaskText,
  cleanRawLogLine,
  clock,
  extractKeyLogSummary,
  formatCountdownClock,
  formatMinuteDuration,
  parseCloudQueueFromLogLine,
  resolvePackPhase,
  resolvePackRemainText,
  resolveQueueCountdown
}
export type { CloudQueueInfo, PackPhaseKey, QueueCountdownState, TaskStage, TaskState }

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

  return { task, log, elapsedMs, nowMs, busy, lastStepIndex, lastStepStartedAt, start, cancel, refresh }
}
