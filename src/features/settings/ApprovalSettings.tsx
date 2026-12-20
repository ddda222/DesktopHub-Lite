import { useEffect, useMemo, useState } from 'react'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'

type Agent = 'codex' | 'dsh' | 'orca'

interface AgentRow {
  agent: Agent
  state: 'available' | 'registered' | 'repair' | 'disabled' | 'missing' | 'unknown' | 'unsupported'
  detail: string
}

const NAMES: Record<Agent, string> = {
  codex: 'Codex',
  dsh: 'DSH（DeepSeek Harness）',
  orca: 'Orca'
}

const AGENTS: Agent[] = ['codex', 'dsh', 'orca']

export function ApprovalSettings() {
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
    <section className="sec-group flex flex-col" aria-label="智能体连接">
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">智能体连接</div>
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">本机智能体</span>
          <button
            className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
            type="button"
            disabled={reading || Boolean(installing)}
            onClick={() => void detect()}
          >
            {rows.length ? '重新检测' : '检测本机智能体'}
          </button>
        </div>
        {reading ? (
          <div className="row-note">
            <p className="hint hint-flush my-1 text-sm text-ink-3 leading-[1.5] break-words !m-0" role="status">
              正在检测本机应用…
            </p>
          </div>
        ) : null}
        {entries.map(({ agent, row }) => (
          <div key={agent} className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
            <div className="set-text flex-1 min-w-0 flex flex-col gap-px">
              <div className="agent-title-line">
                <strong className="set-label text-base font-medium text-ink whitespace-nowrap">{NAMES[agent]}</strong>
                {connected.has(agent) ? (
                  <span className="tag tag-ok border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium tabular-nums text-ink-2 bg-[var(--glass-chip-bg)] !bg-success-weak !text-success !border-[color-mix(in_srgb,var(--success)_32%,transparent)]" role="status">
                    已连接
                  </span>
                ) : null}
              </div>
              {installing === agent ? (
                <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words" role="status">
                  正在更新…
                </span>
              ) : row &&
                (!connected.has(agent) || row.state !== 'registered' || agent === 'dsh' || agent === 'orca') ? (
                <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words" role="status">
                  {row.detail}
                </span>
              ) : !connected.has(agent) ? (
                <span className="set-desc text-xs font-normal text-ink-3 leading-[1.45] break-words">尚未检测</span>
              ) : null}
            </div>
            <div className="agent-trail">
              {row && (row.state === 'available' || row.state === 'repair') ? (
                <button
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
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
                  className="btn btn-sm min-h-[30px] py-1 px-3 inline-flex items-center justify-center gap-1 shrink-0 text-ink text-sm font-medium border border-line-strong rounded-tile bg-surface-2 shadow-none cursor-pointer transition-[background,border-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease)] hover:enabled:bg-[var(--hover)] hover:enabled:border-line-strong active:enabled:scale-[0.98] !min-h-[26px] !py-1 !px-2 !rounded-chip"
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
        ))}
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
