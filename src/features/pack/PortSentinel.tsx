/**
 * 控制台内嵌「本地端口哨兵」视图（安静列表 + 预览侧板）：
 * - 实时扫描本机 TCP LISTEN 监听端口，支持「仅开发服务 / 全部端口」切换与搜索；
 * - 行：等宽端口 + 进程名 + 系统/授权标记，行尾 PID · 内存；↵ 在浏览器打开，悬停出复制地址与长按结束进程；
 * - 单击只选中；空格 / 预览钮打开详情侧板（地址、PID、内存、权限、命令行）；
 * - 所有反馈都在面板内（列表上方一行或侧板底栏），绝不弹阻塞弹窗或独立 Toast。
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietField,
  QuietFields,
  QuietIconButton,
  QuietPreviewSheet
} from '@/components/quiet/QuietPreviewSheet'
import { QuietRow, QuietRowButton, QuietRowTitle } from '@/components/quiet/QuietRow'
import type { QuietPreviewMode } from '@/components/quiet/types'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { RbHoldButton, RbStatusMark } from '@/components/rb'
import { invokeHost } from '@/lib/desktop/desktop'
import { useEscapeLayer } from '@/lib/escapeLayers'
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
/** 列表宽度够放分栏侧板时用 split，否则覆盖式 */
const SPLIT_PREVIEW_MIN_WIDTH = 420
/** mini 行 32px + 列表行距 2px */
const PORT_ROW_HEIGHT = 32
const PORT_ROW_GAP = 2

type StatusTone = 'info' | 'success' | 'error'

function portKey(entry: ListeningPortEntry): string {
  return `${entry.addr}-${entry.port}-${entry.pid}`
}

function killTitle(entry: ListeningPortEntry): string {
  return entry.requiresElevation
    ? `按住结束进程 ${entry.processName} (PID ${entry.pid})，需要管理员授权`
    : `按住结束进程 ${entry.processName} (PID ${entry.pid})`
}

export function usePanePreviewMode(
  ref: { current: HTMLElement | null },
  rebindKey: unknown = true
): QuietPreviewMode {
  const [mode, setMode] = useState<QuietPreviewMode>('split')
  useEffect(() => {
    if (rebindKey === false) return
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const apply = () => {
      const next: QuietPreviewMode = el.clientWidth >= SPLIT_PREVIEW_MIN_WIDTH ? 'split' : 'overlay'
      setMode((prev) => (prev === next ? prev : next))
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, rebindKey])
  return mode
}

export interface PortSentinelProps {
  devOnly: boolean
  query: string
  onDevOnlyChange: (value: boolean) => void
  onQueryChange: (value: string) => void
  onCountsChange?: (info: { devCount: number; totalCount: number; loading: boolean }) => void
  /** 向控制台回传一句摘要，用作灵动岛左上角实时状态（「端口哨兵 · N 个开发服务」）。 */
  onSummary?: (text: string) => void
  /** 顶栏搜索框：空格在搜索框里是打字，方向键把焦点移进列表 */
  searchRef?: { current: HTMLInputElement | null }
}

export interface PortSentinelHandle {
  refresh: () => Promise<void>
  /** 顶栏搜索框的按键交给列表导航（↑↓ / Enter / Esc） */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean
  notifyTyping: () => void
}

export const PortSentinel = forwardRef<PortSentinelHandle, PortSentinelProps>(
  function PortSentinel(
    { devOnly, query, onDevOnlyChange, onCountsChange, onSummary, searchRef },
    ref
  ) {
    const reducedMotion = useReducedMotion()
    const sectionRef = useRef<HTMLElement | null>(null)
    const portBodyRef = useRef<HTMLDivElement | null>(null)
    const portListRef = useRef<HTMLDivElement | null>(null)
    const scopeKey = devOnly ? 'dev' : 'all'
    const scopeDir = useDirectionalTabDir(scopeKey, PORT_SCOPE_ORDER)
    const previewMode = usePanePreviewMode(sectionRef)
    const [entries, setEntries] = useState<ListeningPortEntry[]>([])
    const [loading, setLoading] = useState(false)
    const [killingPid, setKillingPid] = useState<number | null>(null)
    const [copiedKey, setCopiedKey] = useState<string | null>(null)
    const [sel, setSel] = useState(0)
    const [detailKey, setDetailKey] = useState<string | null>(null)
    const [inlineStatus, setInlineStatus] = useState<{ tone: StatusTone; text: string } | null>(null)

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
    const selSafe = filteredPorts.length ? Math.min(sel, filteredPorts.length - 1) : 0
    const detailEntry = useMemo(
      () => (detailKey ? filteredPorts.find((item) => portKey(item) === detailKey) ?? null : null),
      [detailKey, filteredPorts]
    )
    const previewOpen = detailEntry !== null
    const compactRows = previewMode === 'split' && previewOpen

    const portPageSize = useContainerPageSize(
      portListRef,
      PORT_ROW_HEIGHT,
      PORT_ROW_GAP,
      8,
      4,
      12,
      `${devOnly}:${query}:${filteredPorts.length > 0}:${Boolean(inlineStatus && !previewOpen)}`,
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

    // 范围 / 搜索变化：选中回到第一行并清理旧详情，防止清空搜索后旧侧板重弹
    useEffect(() => {
      setSel(0)
      setDetailKey(null)
    }, [devOnly, query])

    useEffect(() => {
      if (detailKey && !detailEntry) setDetailKey(null)
    }, [detailKey, detailEntry])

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
    (text: string, tone: StatusTone = 'info', ttlMs = 3600) => {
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

  const copyText = useCallback(
    async (key: string, text: string, okText: string) => {
      try {
        await invokeHost('copy_island_text', { text })
        setCopiedKey(key)
        clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => {
          setCopiedKey(null)
        }, 1400)
        setStatus(okText, 'success')
      } catch (error) {
        setStatus(error instanceof Error ? error.message : String(error), 'error')
      }
    },
    [setStatus]
  )

  const copyPortUrl = useCallback(
    (port: number) => {
      const url = buildLocalPortUrl(port)
      void copyText(`url:${port}`, url, `已复制 ${url}`)
    },
    [copyText]
  )

  const restorePortFocus = useCallback(
    (unmountingEl?: HTMLElement | null) => {
      const restore = (allowFallback: boolean) => {
        const ae = document.activeElement
        const lost =
          !ae || ae === document.body || ae === document.documentElement || !ae.isConnected
        const inPane = Boolean(ae?.closest?.('.quiet-pv-pane'))
        const inUnmounting = Boolean(unmountingEl && ae && unmountingEl.contains(ae))
        if (!lost && !inPane && !inUnmounting) return
        const listEl = portListRef.current
        if (listEl && listEl.isConnected && !listEl.closest('[inert]')) {
          listEl.focus({ preventScroll: true })
          return
        }
        if (!allowFallback) return
        const candidates: Array<HTMLElement | null | undefined> = [
          sectionRef.current?.querySelector<HTMLElement>('button:not(:disabled)'),
          searchRef?.current
        ]
        const target = candidates.find(
          (el): el is HTMLElement => Boolean(el && el.isConnected && !el.closest('[inert]'))
        )
        target?.focus({ preventScroll: true })
      }
      restore(false)
      requestAnimationFrame(() => restore(true))
    },
    [searchRef]
  )

  const closeDetail = useCallback(() => {
    setDetailKey(null)
    restorePortFocus()
  }, [restorePortFocus])

  useEscapeLayer(previewOpen, closeDetail)

  const confirmKill = useCallback(
    async (entry: ListeningPortEntry): Promise<boolean> => {
      if (killingPidRef.current !== null) return false
      killingPidRef.current = entry.pid
      // 禁用按钮前先将焦点迁回列表，避免禁用/刷新期间焦点瞬态跌落至 body
      const ae = document.activeElement
      if (ae?.closest?.('.port-kill, .port-kill-sheet')) {
        portListRef.current?.focus({ preventScroll: true })
      }
      setKillingPid(entry.pid)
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
            setStatus(typeof msg === 'string' && msg ? msg : `已结束 ${label}`, 'success')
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
        if (!disposedRef.current) {
          setKillingPid(null)
          restorePortFocus()
        }
      }
    },
    [refreshPorts, setStatus, restorePortFocus]
  )

  const requestKill = useCallback(
    (entry: ListeningPortEntry) => {
      if (entry.protected) {
        setStatus(`受保护的系统核心进程（${entry.processName}），不可结束`, 'error')
        return
      }
      void confirmKill(entry)
    },
    [confirmKill, setStatus]
  )

  const setPreviewOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        closeDetail()
        return
      }
      const entry = filteredPorts[selSafe]
      setDetailKey(entry ? portKey(entry) : null)
    },
    [closeDetail, filteredPorts, selSafe]
  )

  const nav = useQuietListNav({
    count: filteredPorts.length,
    index: selSafe,
    setIndex: (next) => {
      setSel(next)
      if (detailKey) {
        const entry = filteredPorts[next]
        setDetailKey(entry ? portKey(entry) : null)
      }
    },
    onActivate: (index) => {
      const entry = filteredPorts[index]
      if (entry) void openInBrowser(entry.port)
    },
    previewOpen,
    setPreviewOpen,
    searchRef,
    listRef: portListRef,
    query,
    onIndexChangeByKey: (next) => portPager.ensureIndexVisible(next)
  })

  useImperativeHandle(
    ref,
    () => ({ refresh: refreshPorts, handleKeyDown: nav.handleKeyDown, notifyTyping: nav.notifyTyping }),
    [refreshPorts, nav]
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

  const onSectionKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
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
    const listEl = portListRef.current
    const inList = Boolean(target && listEl?.contains(target))
    if (!inList && target !== searchRef?.current) return
    if (nav.handleKeyDown(event)) event.stopPropagation()
  }

  const listStatus = previewOpen ? null : inlineStatus
  const listInert = previewMode === 'overlay' && previewOpen

  const list = (
    <div
      ref={portBodyRef}
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      inert={listInert ? true : undefined}
      aria-hidden={listInert ? true : undefined}
    >
      {loading && !entries.length ? (
        <p data-fx-row="item" className="empty-hint m-0 py-6 text-center text-xs text-ink-2">正在扫描…</p>
      ) : !filteredPorts.length ? (
        query.trim() ? (
          <QuietEmptyState
            compact
            art={null}
            title="无匹配端口"
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'port-empty' }}
          />
        ) : devOnly && entries.length ? (
          <QuietEmptyState
            art={<QuietCardStackArt cards={['80', '443', '22']} />}
            title={`无开发服务 · 共 ${entries.length} 个`}
            action={{ label: '查看全部端口', onClick: () => onDevOnlyChange(false) }}
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'port-empty' }}
          />
        ) : (
          <QuietEmptyState
            art={<QuietCardStackArt cards={['80', '443', '22']} />}
            title="未检测到监听端口"
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'port-empty' }}
          />
        )
      ) : (
        <div
          className="flex flex-1 min-h-0 flex-col gap-1 overflow-hidden"
          onWheel={portPager.onWheel}
        >
          <div
            ref={portListRef}
            className="port-list quiet-list flex-1 min-h-0 overflow-hidden"
            role="listbox"
            aria-label="监听端口列表"
            tabIndex={0}
            data-quiet-focus-root=""
          >
            {portPager.pageItems.map((item, offset) => {
              const index = portPager.pageStartIndex + offset
              const key = portKey(item)
              const address = formatListenAddress(item.addr, item.port)
              const killing = killingPid === item.pid
              const previewing = detailKey === key
              return (
                <QuietRow
                  key={key}
                  index={index}
                  selected={index === selSafe}
                  size="mini"
                  compact={compactRows}
                  className={`port-row${item.isDevLikely ? ' is-dev' : ''}${item.protected ? ' is-protected' : ''}`}
                  lead={
                    <RbStatusMark
                      status={killing ? 'running' : item.protected ? 'warning' : 'success'}
                      size={12}
                    />
                  }
                  main={
                    <QuietRowTitle
                      trailing={
                        item.protected ? (
                          <span className="pack-tag" title="受保护">系统</span>
                        ) : item.requiresElevation ? (
                          <span className="pack-tag" data-tone="warning" title="需管理员授权">授权</span>
                        ) : undefined
                      }
                    >
                      <span className="font-mono tabular-nums">:{item.port}</span>
                      <span className="pack-row-proc text-ink-2 font-medium"> {item.processName}</span>
                    </QuietRowTitle>
                  }
                  meta={
                    <span className="font-mono tabular-nums">
                      PID {item.pid} · {formatMemoryMb(item.memoryMb)}
                    </span>
                  }
                  primaryLabel="打开"
                  onActivate={() => void openInBrowser(item.port)}
                  onSelect={() => {
                    setSel(index)
                    if (detailKey) setDetailKey(key)
                  }}
                  activateOnDoubleClick={false}
                  onTogglePreview={() => {
                    setSel(index)
                    setDetailKey(previewing ? null : key)
                  }}
                  previewOpen={previewing}
                  busy={killing}
                  actions={
                    <>
                      <QuietRowButton
                        icon="copy"
                        iconOnly
                        done={copiedKey === `url:${item.port}`}
                        title={`复制 ${buildLocalPortUrl(item.port)}`}
                        aria-label={`复制端口 ${item.port} 地址`}
                        onClick={(event) => {
                          event.stopPropagation()
                          copyPortUrl(item.port)
                        }}
                      />
                      {item.protected ? null : (
                        <RbHoldButton
                          iconOnly
                          stopPropagation
                          variant="verb-danger"
                          doneLabel="已结束"
                          disabled={killing}
                          className="port-kill"
                          title={killTitle(item)}
                          ariaLabel={`结束进程 ${item.processName}`}
                          onHold={() => requestKill(item)}
                        >
                          <Icon name="stop" size={13} />
                        </RbHoldButton>
                      )}
                    </>
                  }
                  ariaLabel={`端口 ${item.port}：${item.processName}（${address}）`}
                  dataAttrs={{
                    'data-fx-row': 'item',
                    'data-port': String(item.port),
                    'data-pid': String(item.pid),
                    'data-protected': item.protected ? 'true' : undefined
                  }}
                />
              )
            })}
          </div>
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
  )

  const preview = detailEntry ? (
    <PortPreview
      entry={detailEntry}
      mode={previewMode}
      killing={killingPid === detailEntry.pid}
      copiedKey={copiedKey}
      status={inlineStatus?.text ?? null}
      onClose={closeDetail}
      onOpen={() => void openInBrowser(detailEntry.port)}
      onCopyUrl={() => copyPortUrl(detailEntry.port)}
      onCopyCommand={() =>
        void copyText(`cmd:${detailEntry.pid}`, detailEntry.commandLine, '已复制命令行')
      }
      onKill={() => requestKill(detailEntry)}
    />
  ) : null

  return (
    <section
      ref={sectionRef}
      className="port-sentinel flex flex-1 min-h-0 flex-col gap-1 min-w-0 text-ink"
      aria-label="本地端口哨兵"
      onKeyDown={onSectionKeyDown}
    >
      {listStatus ? (
        <div
          className="pack-inline-status inline-status"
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
              setInlineStatus(null)
              restorePortFocus(ae)
            }}
          />
        </div>
      ) : null}

      <QuietPreviewLayout
        mode={previewMode}
        open={previewOpen}
        reducedMotion={reducedMotion}
        returnFocusRef={portListRef}
        className="port-pv-layout flex-1 min-h-0"
        dataAttrs={{ 'data-dhl-part': 'port-preview-layout' }}
        list={list}
        preview={preview}
      />
    </section>
  )
})

interface PortPreviewProps {
  entry: ListeningPortEntry
  mode: QuietPreviewMode
  killing: boolean
  copiedKey: string | null
  status: string | null
  onClose: () => void
  onOpen: () => void
  onCopyUrl: () => void
  onCopyCommand: () => void
  onKill: () => void
}

function PortPreview({
  entry,
  mode,
  killing,
  copiedKey,
  status,
  onClose,
  onOpen,
  onCopyUrl,
  onCopyCommand,
  onKill
}: PortPreviewProps) {
  const address = formatListenAddress(entry.addr, entry.port)
  const url = buildLocalPortUrl(entry.port)
  return (
    <QuietPreviewSheet
      mode={mode}
      title="端口"
      onClose={onClose}
      contentKey={portKey(entry)}
      footMeta={<span className="font-mono tabular-nums">{address}</span>}
      primary={{ label: '在浏览器打开', icon: 'external', onClick: onOpen }}
      status={status}
      dataAttrs={{ 'data-dhl-part': 'port-preview', 'data-port': String(entry.port) }}
    >
      <div className="pack-pv-head">
        <span className="pack-pv-port tabular-nums">:{entry.port}</span>
        <span className="pack-pv-proc" title={entry.processName}>{entry.processName}</span>
        {entry.protected ? (
          <span className="pack-tag">系统</span>
        ) : entry.requiresElevation ? (
          <span className="pack-tag" data-tone="warning">授权</span>
        ) : null}
      </div>
      <QuietFields className="pack-fields">
        <QuietField
          label="地址"
          value={url}
          variant="num"
          actions={
            <QuietIconButton
              icon="copy"
              label={`复制 ${url}`}
              done={copiedKey === `url:${entry.port}`}
              onClick={onCopyUrl}
            />
          }
        />
        <QuietField label="PID" value={entry.pid} variant="num" />
        <QuietField label="内存" value={formatMemoryMb(entry.memoryMb)} variant="num" />
        {entry.protected ? (
          <QuietField label="权限" value="受保护的系统进程" variant="dim" />
        ) : entry.requiresElevation ? (
          <QuietField label="权限" value="需管理员授权" variant="dim" />
        ) : null}
      </QuietFields>
      {entry.commandLine ? (
        <div className="pack-block">
          <div className="pack-block-head">
            <span className="pack-block-label">命令行</span>
            <QuietIconButton
              icon="copy"
              label="复制命令行"
              done={copiedKey === `cmd:${entry.pid}`}
              onClick={onCopyCommand}
            />
          </div>
          <pre className="pack-mono-well">{entry.commandLine}</pre>
        </div>
      ) : null}
      {entry.protected ? null : (
        <div className="pack-pv-actions">
          <RbHoldButton
            size="md"
            variant="verb-danger"
            doneLabel="已结束"
            disabled={killing}
            className="port-kill-sheet"
            title={killTitle(entry)}
            onHold={onKill}
          >
            {entry.requiresElevation ? '按住结束（需授权）' : '按住结束进程'}
          </RbHoldButton>
        </div>
      )}
    </QuietPreviewSheet>
  )
}

export default PortSentinel
