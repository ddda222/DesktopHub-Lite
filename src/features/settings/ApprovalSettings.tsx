import { useEffect, useMemo, useState } from 'react'
import MotionSwitch from '@/components/MotionSwitch'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { setAgentNotifyPrefs, useHubStore } from '@/store'

type Agent = 'codex' | 'dsh' | 'orca'

interface AgentRow {
  agent: Agent
  state: 'available' | 'registered' | 'repair' | 'disabled' | 'missing' | 'unknown' | 'unsupported'
  detail: string
}

const NAMES: Record<Agent, string> = {
  codex: 'Codex',
  dsh: 'DSH',
  orca: 'Orca'
}

const AGENTS: Agent[] = ['orca', 'codex', 'dsh']

function shortAgentStateLabel(row: AgentRow | undefined, isConnected: boolean): string {
  if (isConnected) return '已连接'
  if (!row) return '未检测'
  switch (row.state) {
    case 'registered':
      return '已接入'
    case 'available':
      return '可接入'
    case 'repair':
      return '待更新'
    case 'disabled':
      return '未启用'
    case 'missing':
      return '未安装'
    case 'unsupported':
      return '不支持'
    default:
      return '待检测'
  }
}

export function ApprovalSettings() {
  const completionNotify = useHubStore((s) => s.ui.agentCompletionNotify !== false)
  const questionNotify = useHubStore((s) => s.ui.agentQuestionNotify !== false)
  const [rows, setRows] = useState<AgentRow[]>([])
  const [connected, setConnected] = useState<Set<Agent>>(() => new Set())
  const [reading, setReading] = useState(false)
  const [installing, setInstalling] = useState<Agent | null>(null)
  const [error, setError] = useState('')

  const entries = useMemo(
    () => AGENTS.map((agent) => ({ agent, row: rows.find((row) => row.agent === agent) })),
    [rows]
  )

  async function detect(): Promise<void> {
    if (reading || installing) return
    setReading(true)
    setError('')
    try {
      const next = await invokeHost<AgentRow[]>('list_approval_agents')
      setRows(next)
    } catch (e) {
      setError(String(e))
    } finally {
      setReading(false)
    }
  }

  async function connect(row: AgentRow): Promise<void> {
    if (installing || reading) return
    setInstalling(row.agent)
    setError('')
    try {
      const result = await invokeHost<AgentRow>('connect_approval_agent', { agent: row.agent })
      setRows((prev) => prev.map((item) => (item.agent === result.agent ? result : item)))
      if (result.agent === 'orca' && result.state === 'registered') {
        setConnected((prev) => {
          const next = new Set(prev)
          next.add('orca')
          return next
        })
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setInstalling(null)
    }
  }

  async function disconnect(row: AgentRow): Promise<void> {
    if (installing || reading) return
    setInstalling(row.agent)
    setError('')
    try {
      const result = await invokeHost<AgentRow>('disconnect_approval_agent', { agent: row.agent })
      setRows((prev) => prev.map((item) => (item.agent === result.agent ? result : item)))
      setConnected((prev) => {
        const next = new Set(prev)
        next.delete(result.agent)
        return next
      })
    } catch (e) {
      setError(String(e))
    } finally {
      setInstalling(null)
    }
  }

  useEffect(() => {
    let stop: (() => void) | undefined
    let disposed = false
    void (async () => {
      try {
        stop = await listenHost<Agent>('approval-agent-connected', (agent) => {
          setConnected((prev) => {
            if (prev.has(agent)) return prev
            const next = new Set(prev)
            next.add(agent)
            return next
          })
        })
        if (disposed) {
          stop()
          return
        }
        const history = await invokeHost<Agent[]>('connected_approval_agents')
        if (!disposed && history.length) {
          setConnected((prev) => {
            const next = new Set(prev)
            for (const agent of history) next.add(agent)
            return next
          })
        }
      } catch (e) {
        if (!disposed) setError(String(e))
      }
    })()
    return () => {
      disposed = true
      stop?.()
    }
  }, [])

  return (
    <section className="sec-group flex flex-col" aria-label="智能体通知">
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">智能体通知</div>
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">任务完成提醒</span>
          <MotionSwitch
            checked={completionNotify}
            label="任务完成提醒"
            onToggle={() => void setAgentNotifyPrefs({ completionNotify: !completionNotify })}
          />
        </div>
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">提问提醒</span>
          <MotionSwitch
            checked={questionNotify}
            label="提问提醒"
            onToggle={() => void setAgentNotifyPrefs({ questionNotify: !questionNotify })}
          />
        </div>
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">本机智能体</span>
          <button
            className="btn btn-sm min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-chip bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)]"
            type="button"
            disabled={reading || Boolean(installing)}
            onClick={() => void detect()}
          >
            {reading ? '检测中…' : rows.length ? '重新检测' : '检测'}
          </button>
        </div>
        {entries.map(({ agent, row }) => {
          const isConnected = connected.has(agent)
          const statusLabel = installing === agent ? '更新中…' : shortAgentStateLabel(row, isConnected)
          return (
            <div key={agent} className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
              <div className="flex min-w-0 items-center gap-2">
                <strong className="set-label text-base font-medium text-ink whitespace-nowrap">{NAMES[agent]}</strong>
                <span
                  className={`tag border border-transparent rounded-full py-0.5 px-2 shrink-0 text-xs font-medium text-ink-2 bg-[var(--glass-chip-bg)]${isConnected ? ' !bg-success-weak !text-success' : ''}`}
                  role="status"
                >
                  {statusLabel}
                </span>
              </div>
              <div className="agent-trail">
                {row && (row.state === 'available' || row.state === 'repair') ? (
                  <button
                    className="btn btn-sm min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-chip bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)]"
                    type="button"
                    disabled={reading || Boolean(installing)}
                    aria-label={
                      (row.state === 'repair' ? '更新接入：' : agent === 'orca' ? '启用监听：' : '添加钩子：') +
                      NAMES[agent]
                    }
                    onClick={() => void connect(row)}
                  >
                    {row.state === 'repair' ? '更新接入' : agent === 'orca' ? '启用监听' : '添加钩子'}
                  </button>
                ) : row && agent === 'orca' && row.state === 'registered' ? (
                  <button
                    className="btn btn-sm min-h-[26px] py-1 px-2 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-chip bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)]"
                    type="button"
                    disabled={reading || Boolean(installing)}
                    aria-label="停用监听：Orca"
                    onClick={() => void disconnect(row)}
                  >
                    停用监听
                  </button>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
      {error ? (
        <p className="inline-feedback error my-2 py-2 px-3 bg-[var(--glass-chip-bg)] border border-line border-l-2 border-l-current rounded-chip text-sm text-danger break-words" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  )
}

export default ApprovalSettings
