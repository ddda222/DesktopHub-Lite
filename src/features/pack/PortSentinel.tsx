/**
 * 控制台内嵌「本地端口哨兵」视图：
 * - 实时扫描本机 TCP LISTEN 监听端口，支持「仅开发服务 / 全部端口」切换与搜索；
 * - 等宽数字展示端口、进程名、PID、内存占用，悬停可查完整命令行；
 * - 每行提供浏览器打开、复制地址、安全结束进程（行内轻确认，绝不弹阻塞弹窗或独立 Toast）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '@/components/Icon'
import { PagedStrip, usePagedItems } from '@/components/PagedStrip'
import { GlassLens, LiquidSurface } from '@/components/liquid-glass'
import { useReducedMotion } from '@/store'
import { invokeHost } from '@/lib/desktop/desktop'
import {
  buildLocalPortUrl,
  filterListeningPorts,
  formatListenAddress,
  formatMemoryMb,
  type ListeningPortEntry
} from './portSentinelLogic'
import './pack.css'

export interface PortSentinelProps {
  /** 向控制台回传一句摘要，用作灵动岛左上角实时状态（「端口哨兵 · N 个开发服务」）。 */
  onSummary?: (text: string) => void
}

export function PortSentinel({ onSummary }: PortSentinelProps) {
  const reducedMotion = useReducedMotion()
  const filterSegRef = useRef<HTMLDivElement | null>(null)
  const [entries, setEntries] = useState<ListeningPortEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [devOnly, setDevOnly] = useState(true)
  const [query, setQuery] = useState('')
  const [confirmKillPid, setConfirmKillPid] = useState<number | null>(null)
  const [killingPid, setKillingPid] = useState<number | null>(null)
  const [copiedPort, setCopiedPort] = useState<number | null>(null)
  const [inlineStatus, setInlineStatus] = useState<{
    tone: 'info' | 'success' | 'error'
    text: string
  } | null>(null)

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const disposedRef = useRef(false)
  const loadingRef = useRef(false)
  const pendingRefreshRef = useRef(false)
  const killingPidRef = useRef<number | null>(null)
  const onSummaryRef = useRef(onSummary)
  onSummaryRef.current = onSummary

  const devCount = useMemo(
    () => entries.filter((item) => item.isDevLikely).length,
    [entries]
  )
  const filteredPorts = useMemo(
    () => filterListeningPorts(entries, devOnly, query),
    [entries, devOnly, query]
  )
  const portPager = usePagedItems(filteredPorts, 6, `${devOnly}::${query}`)

  useEffect(() => {
    if (loading && !entries.length) {
      onSummaryRef.current?.('扫描中…')
      return
    }
    onSummaryRef.current?.(
      devOnly ? `${devCount} 个开发服务` : `${entries.length} 个监听端口`
    )
  }, [loading, entries.length, devOnly, devCount])

  const setStatus = useCallback(
    (text: string, tone: 'info' | 'success' | 'error' = 'info', ttlMs = 3600) => {
      setInlineStatus({ text, tone })
      clearTimeout(statusTimerRef.current)
      if (ttlMs > 0) {
        statusTimerRef.current = setTimeout(() => {
          setInlineStatus(null)
        }, ttlMs)
      }
    },
    []
  )

  const refreshPorts = useCallback(async () => {
    if (loadingRef.current) {
      // 正在扫描时收到新的刷新请求（例如刚结束某进程），标记排队待本轮结束后立即补刷
      pendingRefreshRef.current = true
      return
    }
    loadingRef.current = true
    setLoading(true)
    setConfirmKillPid(null)
    try {
      do {
        pendingRefreshRef.current = false
        const list = await invokeHost<ListeningPortEntry[]>('list_listening_ports')
        if (!disposedRef.current) {
          setEntries(list)
        }
      } while (pendingRefreshRef.current && !disposedRef.current)
    } catch (error) {
      if (!disposedRef.current) {
        setStatus(error instanceof Error ? error.message : String(error), 'error')
      }
    } finally {
      if (!disposedRef.current) {
        loadingRef.current = false
        setLoading(false)
        if (pendingRefreshRef.current) {
          pendingRefreshRef.current = false
          void refreshPorts()
        }
      } else {
        loadingRef.current = false
        pendingRefreshRef.current = false
      }
    }
  }, [setStatus])

  const openInBrowser = useCallback(
    async (port: number) => {
      const url = buildLocalPortUrl(port)
      try {
        await invokeHost('open_external_url', { url })
        setStatus(`已在浏览器打开 ${url}`, 'success')
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [setStatus]
  )

  const copyPortUrl = useCallback(
    async (port: number) => {
      const url = buildLocalPortUrl(port)
      try {
        await invokeHost('copy_island_text', { text: url })
        setCopiedPort(port)
        clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => {
          setCopiedPort(null)
        }, 1400)
        setStatus(`已复制 ${url}`, 'success')
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [setStatus]
  )

  const requestKill = useCallback(
    (entry: ListeningPortEntry) => {
      if (entry.protected) {
        setStatus(`受保护的系统核心进程（${entry.processName}），不可结束`, 'error')
        return
      }
      setConfirmKillPid((prev) => (prev === entry.pid ? null : entry.pid))
    },
    [setStatus]
  )

  const confirmKill = useCallback(
    async (entry: ListeningPortEntry): Promise<boolean> => {
      if (killingPidRef.current !== null) return false
      killingPidRef.current = entry.pid
      setKillingPid(entry.pid)
      setConfirmKillPid(null)
      let ok = false
      try {
        const label = `${entry.processName}（PID ${entry.pid}）`
        // 高权限 / 跨账户目标会触发系统管理员授权（UAC），先提示正在等待授权
        setStatus(
          entry.requiresElevation ? `正在请求管理员授权结束 ${label}…` : `正在结束 ${label}…`,
          'info',
          0
        )
        try {
          const msg = await invokeHost<string>('kill_port_process', {
            pid: entry.pid,
            expectedProcessName: entry.processName
          })
          ok = true
          if (!disposedRef.current) {
            setStatus(msg || `已结束 ${label}`, 'success')
            await refreshPorts()
          }
        } catch (error) {
          if (!disposedRef.current) {
            // 失败也刷新列表（目标可能已自行退出），并在原面板内保留失败原因
            await refreshPorts()
            if (!disposedRef.current) {
              setStatus(error instanceof Error ? error.message : String(error), 'error', 6000)
            }
          }
        }
        return ok
      } finally {
        killingPidRef.current = null
        if (!disposedRef.current) setKillingPid(null)
      }
    },
    [refreshPorts, setStatus]
  )

  useEffect(() => {
    disposedRef.current = false
    void refreshPorts()
    return () => {
      disposedRef.current = true
      pendingRefreshRef.current = false
      clearTimeout(copiedTimerRef.current)
      clearTimeout(statusTimerRef.current)
    }
  }, [refreshPorts])

  return (
    <section className="port-sentinel flex flex-1 min-h-0 flex-col gap-2 min-w-0 text-ink" aria-label="本地端口哨兵">
      <LiquidSurface flat variant="card" className="sentinel-bar flex flex-wrap items-center gap-1.5 min-w-0 rounded-tile p-1.5">
        <div
          ref={filterSegRef}
          className="filter-pills lg-glass-trough relative flex-none inline-flex items-center gap-0.5 p-0.5 rounded-tile"
          role="group"
          aria-label="端口范围"
        >
          {!reducedMotion && (
            <GlassLens
              containerRef={filterSegRef}
              activeKey={devOnly ? 'dev' : 'all'}
              activeSelector=".pill-btn.is-active"
              radius={8}
            />
          )}
          <button
            type="button"
            aria-pressed={devOnly}
            className={`pill-btn relative z-[1] inline-flex items-center gap-1 h-6 px-2 rounded-[8px] text-xs whitespace-nowrap transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.97] ${
              devOnly
                ? reducedMotion
                  ? 'is-active lg-glass-selected text-ink font-semibold'
                  : 'is-active text-ink font-semibold'
                : 'bg-transparent text-ink-2 font-medium hover:text-ink'
            }`}
            onClick={() => setDevOnly(true)}
          >
            仅开发服务
            <span className="pill-count tnum px-1 rounded bg-[var(--glass-chip-bg)] text-2xs font-mono text-ink-2 tabular-nums">
              {devCount}
            </span>
          </button>
          <button
            type="button"
            aria-pressed={!devOnly}
            className={`pill-btn relative z-[1] inline-flex items-center gap-1 h-6 px-2 rounded-[8px] text-xs whitespace-nowrap transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.97] ${
              !devOnly
                ? reducedMotion
                  ? 'is-active lg-glass-selected text-ink font-semibold'
                  : 'is-active text-ink font-semibold'
                : 'bg-transparent text-ink-2 font-medium hover:text-ink'
            }`}
            onClick={() => setDevOnly(false)}
          >
            全部端口
            <span className="pill-count tnum px-1 rounded bg-[var(--glass-chip-bg)] text-2xs font-mono text-ink-2 tabular-nums">
              {entries.length}
            </span>
          </button>
        </div>

        <label className="search-box lg-glass-input flex-1 min-w-[110px] inline-flex items-center gap-1.5 h-7 px-2 rounded-tile text-ink-2 transition-shadow">
          <Icon name="search" size={12} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            placeholder="端口 / 进程名…"
            aria-label="筛选端口或进程"
            className="w-full min-w-0 bg-transparent border-0 text-xs text-ink placeholder:text-ink-2"
          />
        </label>

        <button
          type="button"
          className="refresh-btn lg-glass-chip flex-none inline-flex items-center justify-center w-7 h-7 rounded-tile text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:text-ink active:enabled:scale-[0.97] disabled:opacity-45 disabled:pointer-events-none"
          disabled={loading}
          title="刷新本地监听端口"
          aria-label="刷新端口列表"
          onClick={() => void refreshPorts()}
        >
          <Icon name="refresh" size={12} className={loading ? 'spin' : undefined} />
        </button>
      </LiquidSurface>

      {inlineStatus ? (
        <div
          className={`inline-status is-${inlineStatus.tone} flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-chip text-xs font-medium ${
            inlineStatus.tone === 'error'
              ? 'bg-danger-weak text-danger border border-danger/25'
              : inlineStatus.tone === 'success'
                ? 'bg-success-weak text-success border border-success/25'
                : 'bg-[var(--glass-chip-bg)] text-ink-2 border border-line'
          }`}
          role={inlineStatus.tone === 'error' ? 'alert' : 'status'}
        >
          <span className="min-w-0 break-words">{inlineStatus.text}</span>
          <button
            type="button"
            className="status-close flex-none inline-flex items-center justify-center w-5 h-5 rounded transition-[background-color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] active:enabled:scale-[0.97]"
            aria-label="关闭提示"
            onClick={() => setInlineStatus(null)}
          >
            <Icon name="close" size={11} />
          </button>
        </div>
      ) : null}

      {loading && !entries.length ? (
        <p className="empty-hint m-0 py-6 text-center text-xs text-ink-2">正在扫描…</p>
      ) : !filteredPorts.length ? (
        <div className="empty-box lg-glass-card flex flex-col items-center justify-center gap-1.5 py-6 px-4 rounded-card text-center">
          <p className="empty-hint m-0 text-xs text-ink-2">
            {query.trim()
              ? '无匹配端口'
              : devOnly && entries.length
                ? `无开发服务 · 共 ${entries.length} 个`
                : '未检测到监听端口'}
          </p>
          {devOnly && !query.trim() && entries.length ? (
            <button
              type="button"
              className="link-btn text-xs font-medium text-ink hover:underline"
              onClick={() => setDevOnly(false)}
            >
              查看全部端口
            </button>
          ) : null}
        </div>
      ) : (
        <div
          className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden"
          onWheel={portPager.onWheel}
        >
          <ul className="port-list flex-1 min-h-0 flex flex-col gap-1 list-none m-0 p-0 overflow-hidden">
            {portPager.pageItems.map((item) => {
            const address = formatListenAddress(item.addr, item.port)
            const badgeTint = {
              color: 'var(--text)',
              bg: 'var(--glass-chip-bg)',
              border: 'var(--line)'
            }
            return (
            <li
              key={`${item.addr}-${item.port}-${item.pid}`}
              className={`port-row lg-glass-card group flex items-center justify-between gap-2 px-2.5 h-[36px] rounded-tile transition-colors hover:bg-[var(--glass-chip-hover-bg)]${
                item.isDevLikely ? ' is-dev' : ''
              }${item.protected ? ' is-protected opacity-80' : ''}`}
            >
              <div
                className="port-main flex-1 min-w-0 flex items-center gap-2"
                title={item.commandLine ? `${item.processName} (${address})
${item.commandLine}` : `${item.processName} (${address})`}
              >
                <span
                  className="w-1.5 h-1.5 rounded-full flex-none"
                  style={{
                    background: item.protected ? 'var(--warning)' : 'var(--success)',
                    boxShadow: item.protected ? 'none' : '0 0 5px color-mix(in srgb, var(--success) 55%, transparent)'
                  }}
                  aria-hidden="true"
                />
                <span
                  className="port-badge tnum flex-none inline-flex items-center justify-center min-w-[52px] h-5 px-1.5 rounded-[5px] font-mono text-[11px] font-semibold tabular-nums"
                  style={{
                    color: badgeTint.color,
                    background: badgeTint.bg,
                    border: `1px solid ${badgeTint.border}`
                  }}
                >
                  :{item.port}
                </span>
                <strong className="proc-name min-w-0 flex-1 text-xs font-medium text-ink truncate" title={item.processName}>
                  {item.processName}
                </strong>
                <span className="proc-meta tnum flex-none text-[10.5px] font-mono text-ink-3 tabular-nums">
                  PID {item.pid} · {formatMemoryMb(item.memoryMb)}
                </span>
                {item.protected ? (
                  <span
                    className="prot-tag flex-none px-1.5 py-px rounded bg-[var(--glass-chip-bg)] text-ink-3 text-[10px] font-medium"
                    title="受保护"
                  >
                    系统
                  </span>
                ) : item.requiresElevation ? (
                  <span
                    className="prot-tag is-admin flex-none px-1.5 py-px rounded bg-warning-weak text-warning text-[10px] font-medium"
                    title="需管理员授权"
                  >
                    授权
                  </span>
                ) : null}
              </div>

              <div className="port-ops flex-none inline-flex items-center gap-1">
                {confirmKillPid === item.pid ? (
                  <>
                    <button
                      type="button"
                      className="op-confirm-danger h-6 px-2 rounded-chip bg-[var(--danger-solid)] text-[var(--danger-solid-text)] text-xs font-semibold transition-[opacity,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:opacity-90 active:enabled:scale-[0.97] disabled:opacity-45"
                      disabled={killingPid === item.pid}
                      onClick={() => void confirmKill(item)}
                    >
                      确认结束
                    </button>
                    <button
                      type="button"
                      className="op-confirm-cancel lg-glass-chip h-6 px-2 rounded-chip text-ink-2 text-xs font-medium transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:text-ink active:enabled:scale-[0.97]"
                      onClick={() => setConfirmKillPid(null)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="op-icon inline-flex items-center justify-center w-6 h-6 rounded-chip text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-[var(--hover)] hover:text-ink active:enabled:scale-[0.97]"
                      title={`在浏览器打开 http://127.0.0.1:${item.port}`}
                      aria-label={`浏览器打开端口 ${item.port}`}
                      onClick={() => void openInBrowser(item.port)}
                    >
                      <Icon name="external" size={12} />
                    </button>
                    <button
                      type="button"
                      className={`op-icon inline-flex items-center justify-center w-6 h-6 rounded-chip transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97] ${
                        copiedPort === item.port
                          ? 'is-ok bg-success-weak text-success'
                          : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                      }`}
                      title={`复制 http://127.0.0.1:${item.port}`}
                      aria-label={`复制端口 ${item.port} 地址`}
                      onClick={() => void copyPortUrl(item.port)}
                    >
                      <Icon name={copiedPort === item.port ? 'check' : 'copy'} size={12} />
                    </button>
                    <button
                      type="button"
                      className="op-icon op-kill inline-flex items-center justify-center w-6 h-6 rounded-chip text-ink-2 transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:bg-danger-weak hover:text-danger active:enabled:scale-[0.97] disabled:opacity-40 disabled:pointer-events-none"
                      disabled={item.protected || killingPid === item.pid}
                      title={
                        item.protected
                          ? '受保护进程不可结束'
                          : item.requiresElevation
                            ? `结束进程 ${item.processName} (PID ${item.pid})，需要管理员授权`
                            : `结束进程 ${item.processName} (PID ${item.pid})`
                      }
                      aria-label={
                        item.protected ? '受保护系统进程' : `结束进程 ${item.processName}`
                      }
                      onClick={() => requestKill(item)}
                    >
                      <Icon name="stop" size={12} />
                    </button>
                  </>
                )}
              </div>
            </li>
            )
          })}
          </ul>
          <PagedStrip
            page={portPager.page}
            totalPages={portPager.totalPages}
            totalItems={filteredPorts.length}
            onPageChange={portPager.setPage}
            ariaLabel="端口列表分页导航"
          />
        </div>
      )}
    </section>
  )
}

export default PortSentinel
