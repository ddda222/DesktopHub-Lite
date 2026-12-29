/**
 * 控制台内嵌「本地端口哨兵」视图：
 * - 实时扫描本机 TCP LISTEN 监听端口，支持「仅开发服务 / 全部端口」切换与搜索；
 * - 等宽数字展示端口、进程名、PID、内存占用，悬停可查完整命令行；
 * - 每行提供浏览器打开、复制地址、安全结束进程（行内轻确认，绝不弹阻塞弹窗或独立 Toast）。
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { UiButton } from '@/components/UiButton'
import { RbStatusMark } from '@/components/rb'
import { invokeHost } from '@/lib/desktop/desktop'
import { useReducedMotion } from '@/store'
import {
  buildLocalPortUrl,
  filterListeningPorts,
  formatListenAddress,
  formatMemoryMb,
  type ListeningPortEntry
} from './portSentinelLogic'
import './pack.css'

const PORT_SCOPE_ORDER = ['dev', 'all'] as const

export interface PortSentinelProps {
  devOnly: boolean
  query: string
  onDevOnlyChange: (value: boolean) => void
  onQueryChange: (value: string) => void
  onCountsChange?: (info: { devCount: number; totalCount: number; loading: boolean }) => void
  /** 向控制台回传一句摘要，用作灵动岛左上角实时状态（「端口哨兵 · N 个开发服务」）。 */
  onSummary?: (text: string) => void
}

export interface PortSentinelHandle {
  refresh: () => Promise<void>
}

export const PortSentinel = forwardRef<PortSentinelHandle, PortSentinelProps>(
  function PortSentinel(
    { devOnly, query, onDevOnlyChange, onCountsChange, onSummary },
    ref
  ) {
    const reducedMotion = useReducedMotion()
    const portBodyRef = useRef<HTMLDivElement | null>(null)
    const portListRef = useRef<HTMLUListElement | null>(null)
    const scopeKey = devOnly ? 'dev' : 'all'
    const scopeDir = useDirectionalTabDir(scopeKey, PORT_SCOPE_ORDER)
    const [entries, setEntries] = useState<ListeningPortEntry[]>([])
    const [loading, setLoading] = useState(false)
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
    const onCountsChangeRef = useRef(onCountsChange)
    onCountsChangeRef.current = onCountsChange

    const devCount = useMemo(
      () => entries.filter((item) => item.isDevLikely).length,
      [entries]
    )
    const filteredPorts = useMemo(
      () => filterListeningPorts(entries, devOnly, query),
      [entries, devOnly, query]
    )
    const portPageSize = useContainerPageSize(
      portListRef,
      36,
      0,
      8,
      4,
      12,
      `${devOnly}:${query}:${filteredPorts.length > 0}`,
      true
    )
    const portPager = usePagedItems(filteredPorts, portPageSize, `${devOnly}::${query}`)
    const portMotion = useListDirectionalSignal(
      scopeKey,
      scopeDir,
      portPager.pageTurnSeq,
      portPager.pageTurnDir
    )
    useDirectionalStagger(portBodyRef, {
      activeKey: portMotion.activeKey,
      dir: portMotion.dir,
      reducedMotion,
      animateOnMount: true,
      replayWhenReady: true
    })

    useEffect(() => {
      onCountsChangeRef.current?.({
        devCount,
        totalCount: entries.length,
        loading
      })
    }, [devCount, entries.length, loading])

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

  useImperativeHandle(ref, () => ({ refresh: refreshPorts }), [refreshPorts])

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
      {inlineStatus ? (
        <div
          className={`inline-status is-${inlineStatus.tone} flex items-center justify-between gap-2 px-3 py-1.5 rounded-control text-xs font-medium ${
            inlineStatus.tone === 'error'
              ? 'bg-danger-weak text-danger border border-danger/25'
              : inlineStatus.tone === 'success'
                ? 'bg-success-weak text-success border border-success/25'
                : 'bg-[var(--glass-chip-bg)] text-ink-2 border border-line'
          }`}
          role={inlineStatus.tone === 'error' ? 'alert' : 'status'}
        >
          <span className="min-w-0 break-words">{inlineStatus.text}</span>
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            className="status-close flex-none"
            aria-label="关闭提示"
            onClick={() => setInlineStatus(null)}
          >
            <Icon name="close" size={11} />
          </UiButton>
        </div>
      ) : null}

      <div ref={portBodyRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {loading && !entries.length ? (
        <p data-fx-row="item" className="empty-hint m-0 py-6 text-center text-xs text-ink-2">正在扫描…</p>
      ) : !filteredPorts.length ? (
        <div data-fx-row="item" className="empty-box lg-glass-card flex flex-col items-center justify-center gap-2 py-6 px-4 rounded-card text-center">
          <p className="empty-hint m-0 text-xs text-ink-2">
            {query.trim()
              ? '无匹配端口'
              : devOnly && entries.length
                ? `无开发服务 · 共 ${entries.length} 个`
                : '未检测到监听端口'}
          </p>
          {devOnly && !query.trim() && entries.length ? (
            <UiButton variant="secondary" size="sm" onClick={() => onDevOnlyChange(false)}>
              查看全部端口
            </UiButton>
          ) : null}
        </div>
      ) : (
        <div
          className="flex flex-1 min-h-0 flex-col gap-1 overflow-hidden"
          onWheel={portPager.onWheel}
        >
          <ul ref={portListRef} className="port-list flex-1 min-h-0 flex flex-col gap-0 list-none m-0 p-0 overflow-hidden">
            {portPager.pageItems.map((item) => {
            const address = formatListenAddress(item.addr, item.port)
            const isConfirming = confirmKillPid === item.pid
            const isCopied = copiedPort === item.port
            return (
            <li
              key={`${item.addr}-${item.port}-${item.pid}`}
              data-fx-row="item"
              className={`port-row dhl-row-flat${isConfirming ? '' : ' dhl-row-swap-on-hover'} group relative flex flex-none items-center justify-between gap-2 px-1.5 h-[36px]${
                item.isDevLikely ? ' is-dev' : ''
              }${item.protected ? ' is-protected opacity-80' : ''}${
                isConfirming || isCopied ? ' is-menu-open' : ''
              }`}
            >
              <div
                className="port-main flex-1 min-w-0 flex items-center gap-2"
                title={item.commandLine ? `${item.processName} (${address})
${item.commandLine}` : `${item.processName} (${address})`}
              >
                <RbStatusMark
                  status={
                    killingPid === item.pid
                      ? 'running'
                      : item.protected
                        ? 'warning'
                        : 'success'
                  }
                  size={12}
                />
                <span
                  className="port-badge tnum flex-none inline-flex items-center justify-center min-w-[52px] h-5 px-1.5 rounded-badge font-mono text-ctrl font-medium tabular-nums text-ink bg-[var(--glass-chip-bg)] border border-[var(--line)]"
                >
                  :{item.port}
                </span>
                <strong className="proc-name min-w-0 flex-1 text-body font-medium text-ink truncate" title={item.processName}>
                  {item.processName}
                </strong>
                {item.protected ? (
                  <span
                    className="prot-tag flex-none px-1.5 py-px rounded-badge bg-[var(--glass-chip-bg)] text-ink-2 text-meta font-medium"
                    title="受保护"
                  >
                    系统
                  </span>
                ) : item.requiresElevation ? (
                  <span
                    className="prot-tag is-admin flex-none px-1.5 py-px rounded-badge bg-warning-weak text-warning text-meta font-medium"
                    title="需管理员授权"
                  >
                    授权
                  </span>
                ) : null}
                {!isConfirming && (
                  <span className="proc-meta dhl-row-rest-meta tnum flex-none text-meta font-mono text-ink-3 tabular-nums transition-opacity duration-[var(--dur-fast)]">
                    PID {item.pid} · {formatMemoryMb(item.memoryMb)}
                  </span>
                )}
              </div>

              {isConfirming ? (
                <div className="port-ops flex-none inline-flex items-center gap-1">
                  <UiButton
                    variant="danger"
                    size="sm"
                    disabled={killingPid === item.pid}
                    onClick={() => void confirmKill(item)}
                  >
                    确认结束
                  </UiButton>
                  <UiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setConfirmKillPid(null)}
                  >
                    取消
                  </UiButton>
                </div>
              ) : (
                <div className="port-ops dhl-row-hover-actions absolute right-1 top-1/2 -translate-y-1/2 flex-none inline-flex items-center gap-0.5">
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    title={`在浏览器打开 http://127.0.0.1:${item.port}`}
                    aria-label={`浏览器打开端口 ${item.port}`}
                    onClick={() => void openInBrowser(item.port)}
                  >
                    <Icon name="external" size={12} />
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    active={isCopied}
                    className={isCopied ? '!text-success' : ''}
                    title={`复制 http://127.0.0.1:${item.port}`}
                    aria-label={`复制端口 ${item.port} 地址`}
                    onClick={() => void copyPortUrl(item.port)}
                  >
                    <Icon name={isCopied ? 'check' : 'copy'} size={12} />
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="hover:!bg-danger-weak hover:!text-danger"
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
                  </UiButton>
                </div>
              )}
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
      </div>
    </section>
  )
})

export default PortSentinel
