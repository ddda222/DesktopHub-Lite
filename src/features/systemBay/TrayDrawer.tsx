/**
 * 系统舱托盘抽屉（PopWindow 的 `tray` 面板，点击系统舱时间 / 铃铛后自正下方展开）。
 *
 * 布局：大号时间 + 日期 + 中/英两态切换 → 5 列托盘网格（真实图标 / 首字兜底 / 系统矢量图标）
 * → 可展开的隐藏溢出区 → 通知区（授权行 / 勿扰一行提示 / 通知卡片列表）。
 * 红线：不在图标上叠加 ::after 浮层 Tooltip，悬停或聚焦时仅在「托盘」右侧固定标题行显示完整名称。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { LiquidSurface } from '@/components/liquid-glass'
import { closePanel } from '@/store'
import type { TrayItem } from '@/lib/desktop/desktop'
import {
  accessButtonLabel,
  formatRelativeTime,
  formatTrayGlyph,
  formatTrayTitle,
  hiddenEmptyHint,
  resolveTrayCaption,
  sanitizePreview,
  shouldRequestAccess,
  shouldShowDndHint,
  systemGlyphName
} from './trayFormat'
import {
  clearAllNotifyItems,
  dismissNotifyItem,
  ensureSystemBayReady,
  invokeTray,
  openNotifyItem,
  openNotifySettings,
  openTrayContextMenu,
  refreshDnd,
  refreshNotificationList,
  refreshTray,
  requestNotifyAccess,
  setImeLanguage,
  toggleHiddenTray,
  useSystemBayStore
} from './systemBayStore'
import './systemBay.css'

function SystemGlyphIcon({ item }: { item: TrayItem }) {
  const name = systemGlyphName(item.id)
  if (name === 'network') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M4 9.5a12 12 0 0 1 16 0" />
        <path d="M7.2 13a7.6 7.6 0 0 1 9.6 0" />
        <circle cx="12" cy="17" r="1.1" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (name === 'volume') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 9.5h3l4-3.5v12l-4-3.5H5z" />
        <path d="M15.5 9a4.2 4.2 0 0 1 0 6" />
        <path d="M18 6.5a7.6 7.6 0 0 1 0 11" />
      </svg>
    )
  }
  if (name === 'bluetooth') {
    return (
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M7 7l10 10-5 3.5V3.5L17 7 7 17" />
      </svg>
    )
  }
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 12h8" />
    </svg>
  )
}

export function TrayDrawer() {
  const clockText = useSystemBayStore((s) => s.clockText)
  const clockDate = useSystemBayStore((s) => s.clockDate)
  const ime = useSystemBayStore((s) => s.ime)
  const trayItems = useSystemBayStore((s) => s.trayItems)
  const trayLoaded = useSystemBayStore((s) => s.trayLoaded)
  const trayLoading = useSystemBayStore((s) => s.trayLoading)
  const hiddenItems = useSystemBayStore((s) => s.hiddenItems)
  const hiddenLoaded = useSystemBayStore((s) => s.hiddenLoaded)
  const hiddenLoading = useSystemBayStore((s) => s.hiddenLoading)
  const hiddenOpen = useSystemBayStore((s) => s.hiddenOpen)
  const hiddenAutoHideTaskbar = useSystemBayStore((s) => s.hiddenAutoHideTaskbar)
  const snapshot = useSystemBayStore((s) => s.notifications)

  const rootElRef = useRef<HTMLDivElement | null>(null)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const hiddenTray = useMemo(() => (hiddenOpen ? hiddenItems : []), [hiddenOpen, hiddenItems])
  const notifItems = snapshot.items
  const notifCount = notifItems.length

  const hoveredName = useMemo(
    () =>
      trayItems.find((item) => item.id === hoveredId)?.name ??
      hiddenItems.find((item) => item.id === hoveredId)?.name ??
      '',
    [trayItems, hiddenItems, hoveredId]
  )

  const focusedName = useMemo(
    () =>
      trayItems.find((item) => item.id === focusedId)?.name ??
      hiddenItems.find((item) => item.id === focusedId)?.name ??
      '',
    [trayItems, hiddenItems, focusedId]
  )

  const caption = useMemo(
    () => resolveTrayCaption(focusedName, hoveredName),
    [focusedName, hoveredName]
  )

  const dndHint = useMemo(() => shouldShowDndHint(snapshot), [snapshot])
  const needAccess = useMemo(() => shouldRequestAccess(snapshot), [snapshot])
  const accessLabel = useMemo(
    () => accessButtonLabel(snapshot.access) || '允许读取系统通知',
    [snapshot.access]
  )

  const hiddenHint = useMemo(() => {
    if (hiddenLoading && !hiddenLoaded) return '读取中…'
    if (hiddenEmptyHint(hiddenAutoHideTaskbar, hiddenLoaded, hiddenItems.length)) {
      return '任务栏已自动隐藏 · 无法读取隐藏图标'
    }
    if (hiddenLoaded && hiddenItems.length === 0) return '暂无隐藏图标'
    return ''
  }, [hiddenLoading, hiddenLoaded, hiddenAutoHideTaskbar, hiddenItems.length])

  const onTileEnter = useCallback((id: string) => {
    setHoveredId(id)
  }, [])

  const onTileLeave = useCallback((id: string) => {
    setHoveredId((prev) => (prev === id ? null : prev))
  }, [])

  const onTileFocus = useCallback((id: string) => {
    setFocusedId(id)
  }, [])

  const onTileBlur = useCallback((id: string) => {
    setFocusedId((prev) => (prev === id ? null : prev))
  }, [])

  const onTileClick = useCallback((id: string) => {
    void invokeTray(id)
  }, [])

  /** 右键托盘项：先收起置顶抽屉让出焦点，短暂等待后由宿主向 Windows 原生托盘项发送右键点击。 */
  const onTileContextMenu = useCallback((id: string) => {
    closePanel()
    setTimeout(() => {
      void openTrayContextMenu(id)
    }, 40)
  }, [])

  useEffect(() => {
    void ensureSystemBayReady()
    setNowMs(Date.now())
    const nowTimer = setInterval(() => {
      setNowMs(Date.now())
    }, 20_000)
    void refreshTray()
    void refreshNotificationList()
    void refreshDnd()

    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePanel()
      }
    }

    const onDocPointerDown = (event: PointerEvent) => {
      const root = rootElRef.current
      if (!root) return
      const target = event.target as Node | null
      if (target && root.contains(target)) return
      closePanel()
    }

    window.addEventListener('keydown', onKeydown)
    document.addEventListener('pointerdown', onDocPointerDown, true)

    return () => {
      clearInterval(nowTimer)
      window.removeEventListener('keydown', onKeydown)
      document.removeEventListener('pointerdown', onDocPointerDown, true)
    }
  }, [])

  const imeBtnCls = (active: boolean) =>
    [
      'sb-ime-opt w-[30px] h-6 inline-flex items-center justify-center border-0 rounded-chip text-[11.5px] font-semibold cursor-pointer transition-[background,color,box-shadow] duration-[180ms] ease-out',
      active
        ? 'active lg-glass-selected text-ink font-semibold'
        : 'bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink'
    ].join(' ')

  const tileBaseCls =
    'sb-tile lg-glass-chip min-w-0 inline-flex items-center justify-center p-0 text-ink-2 cursor-pointer transition-[background-color,box-shadow,color,transform] duration-[160ms] ease-out hover:bg-[var(--hover)] hover:text-ink hover:-translate-y-px focus-visible:bg-[var(--hover)] focus-visible:text-ink focus-visible:outline-none focus-visible:-translate-y-px active:scale-95'

  return (
    <div
      ref={rootElRef}
      className="w-[300px] box-border"
      role="dialog"
      aria-label="系统舱"
    >
      <LiquidSurface
        variant="card"
        flat
        className="sb-drawer w-full box-border pt-[13px] px-3.5 pb-3 rounded-card text-ink font-sans overflow-hidden"
      >
      <div className="sb-head flex justify-between items-start gap-3 pt-px px-px">
        <div className="sb-clock">
          <div className="sb-time tnum tabular-nums text-[26px] leading-none font-semibold tracking-[-0.02em] text-ink">
            {clockText}
          </div>
          <div className="sb-date mt-1 text-xs text-ink-3 tracking-[0.03em]">{clockDate}</div>
        </div>
        <div className="sb-ime-switch flex flex-col items-end gap-1.5">
          <span className="sb-ime-label text-2xs tracking-[0.06em] text-ink-3">输入法</span>
          <div
            className="sb-ime-toggle lg-glass-chip inline-flex p-0.5 gap-0.5 rounded-[9px]"
            role="group"
            aria-label="输入法中英文切换"
          >
            <button
              type="button"
              className={imeBtnCls(ime.zh)}
              onClick={() => void setImeLanguage('zh')}
            >
              中
            </button>
            <button
              type="button"
              className={imeBtnCls(!ime.zh)}
              onClick={() => void setImeLanguage('en')}
            >
              英
            </button>
          </div>
        </div>
      </div>

      <div className="sb-divider-line border-t border-line mt-2.5 mb-[9px]" />

      <section className="sb-section">
        <div className="sb-sec-head flex justify-between items-center gap-2.5 mb-2 min-h-[18px]">
          <span className="sb-sec-title text-[10.5px] font-semibold tracking-[0.08em] text-ink-3 whitespace-nowrap">
            托盘
          </span>
          <div className="sb-sec-tools flex items-center gap-1.5 min-w-0">
            <span className="sb-tray-caption text-[10.5px] text-ink-2 whitespace-nowrap truncate max-w-[190px] min-h-4 text-right leading-4">
              {caption}
            </span>
            <button
              type="button"
              className={[
                'sb-more-btn shrink-0 w-6 h-[22px] inline-flex items-center justify-center border-0 rounded-[7px] text-md leading-none cursor-pointer transition-[background,color] duration-[160ms] ease-out',
                hiddenOpen
                  ? 'open lg-glass-selected text-ink font-semibold'
                  : 'bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink'
              ].join(' ')}
              aria-label="隐藏图标"
              aria-expanded={hiddenOpen}
              onClick={() => toggleHiddenTray()}
            >
              ⋯
            </button>
          </div>
        </div>

        {trayItems.length ? (
          <div className="sb-tray-grid grid grid-cols-5 gap-1.5" role="group" aria-label="托盘图标">
            {trayItems.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`${tileBaseCls} h-[38px] rounded-[9px]`}
                data-tray-id={item.id}
                aria-label={item.name}
                onClick={() => onTileClick(item.id)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  onTileContextMenu(item.id)
                }}
                onMouseEnter={() => onTileEnter(item.id)}
                onMouseLeave={() => onTileLeave(item.id)}
                onFocus={() => onTileFocus(item.id)}
                onBlur={() => onTileBlur(item.id)}
              >
                {item.icon ? (
                  <span className="sb-app-icon w-[22px] h-[22px] rounded-chip overflow-hidden inline-flex items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.14)] pointer-events-none">
                    <img className="w-full h-full object-contain block" src={item.icon} alt="" draggable={false} />
                  </span>
                ) : item.kind === 'system' ? (
                  <span className="sb-glyph w-5 h-5 inline-flex items-center justify-center text-ink pointer-events-none">
                    <SystemGlyphIcon item={item} />
                  </span>
                ) : (
                  <span className="sb-glyph sb-glyph-text w-5 h-5 inline-flex items-center justify-center text-ink text-[11.5px] font-semibold tracking-[0.01em] pointer-events-none">
                    {formatTrayGlyph(item.name)}
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : !trayLoaded || trayLoading ? (
          <div className="sb-tray-hint text-xs text-ink-3 py-1 px-0.5">读取托盘…</div>
        ) : (
          <div className="sb-tray-hint text-xs text-ink-3 py-1 px-0.5">暂无托盘图标</div>
        )}

        <div
          className={`sb-hidden-wrap grid transition-[grid-template-rows,margin-top] duration-[280ms] ease-[var(--ease)] ${
            hiddenOpen ? 'open grid-rows-[1fr] mt-[7px]' : 'grid-rows-[0fr]'
          }`}
        >
          <div className="sb-hidden-inner overflow-hidden min-h-0">
            <div className="sb-hidden-box lg-glass-chip p-2 rounded-tile">
              <div className="sb-hidden-head flex justify-between items-center gap-2.5 mb-1.5 px-px text-2xs text-ink-3 tracking-[0.06em]">
                <span>隐藏图标</span>
                <span className="tnum tabular-nums">{hiddenItems.length}</span>
              </div>
              {hiddenHint ? (
                <div className="sb-hidden-hint text-xs text-ink-3 py-1 px-0.5 text-center">
                  {hiddenHint}
                </div>
              ) : (
                <div className="sb-hidden-grid grid grid-cols-4 gap-1.5" role="group" aria-label="隐藏托盘图标">
                  {hiddenTray.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={`${tileBaseCls} sb-tile-sm h-8 rounded-[7px]`}
                      data-tray-id={item.id}
                      aria-label={item.name}
                      onClick={() => onTileClick(item.id)}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        onTileContextMenu(item.id)
                      }}
                      onMouseEnter={() => onTileEnter(item.id)}
                      onMouseLeave={() => onTileLeave(item.id)}
                      onFocus={() => onTileFocus(item.id)}
                      onBlur={() => onTileBlur(item.id)}
                    >
                      {item.icon ? (
                        <span className="sb-app-icon w-[22px] h-[22px] rounded-chip overflow-hidden inline-flex items-center justify-center shadow-[0_1px_2px_rgba(0,0,0,0.14)] pointer-events-none">
                          <img className="w-full h-full object-contain block" src={item.icon} alt="" draggable={false} />
                        </span>
                      ) : (
                        <span className="sb-glyph sb-glyph-text w-5 h-5 inline-flex items-center justify-center text-ink text-[11.5px] font-semibold tracking-[0.01em] pointer-events-none">
                          {formatTrayGlyph(item.name)}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      <div className="sb-divider-line border-t border-line mt-2.5 mb-[9px]" />

      <section className="sb-section sb-notes">
        <div className="sb-notes-head flex justify-between items-center gap-2.5 mb-2 min-h-[18px]">
          <span className="sb-sec-title text-[10.5px] font-semibold tracking-[0.08em] text-ink-3 whitespace-nowrap">
            通知
            {notifCount ? (
              <span className="sb-note-count tnum tabular-nums text-[10.5px] font-medium tracking-[0.02em] text-ink-3">
                {' '}· {notifCount}
              </span>
            ) : null}
          </span>
          <button
            type="button"
            className="sb-clear-all border-0 bg-transparent py-[3px] px-1.5 rounded-chip text-[10.5px] font-semibold text-ink-2 cursor-pointer transition-[background,opacity,color] duration-[160ms] ease-out hover:bg-[var(--hover)] hover:text-ink disabled:opacity-0 disabled:pointer-events-none"
            disabled={!notifCount}
            onClick={() => void clearAllNotifyItems()}
          >
            全部清除
          </button>
        </div>

        {needAccess ? (
          <div className="sb-inline-row lg-glass-chip flex items-center justify-between gap-2 py-2 px-2.5 mb-2.5 rounded-tile text-[10.5px] text-ink-3 tracking-[0.01em] whitespace-nowrap">
            <span className="sb-hint-text min-w-0 truncate">尚未授权读取系统通知</span>
            <button
              type="button"
              className="sb-inline-action shrink-0 border-0 bg-transparent py-0.5 px-[5px] rounded-[5px] text-[10.5px] font-semibold text-ink cursor-pointer transition-[background] duration-[160ms] ease-out hover:bg-[var(--hover)]"
              onClick={() => void requestNotifyAccess()}
            >
              {accessLabel}
            </button>
          </div>
        ) : null}

        {dndHint ? (
          <div className="sb-inline-row lg-glass-chip flex items-center justify-between gap-2 py-2 px-2.5 mb-2.5 rounded-tile text-[10.5px] text-ink-3 tracking-[0.01em] whitespace-nowrap">
            <span className="sb-hint-text min-w-0 truncate">未开勿扰 · 原生横幅仍会弹出</span>
            <button
              type="button"
              className="sb-inline-action shrink-0 border-0 bg-transparent py-0.5 px-[5px] rounded-[5px] text-[10.5px] font-semibold text-ink cursor-pointer transition-[background] duration-[160ms] ease-out hover:bg-[var(--hover)]"
              onClick={() => openNotifySettings()}
            >
              去开启
            </button>
          </div>
        ) : null}

        {notifItems.length ? (
          <div className="sb-note-list max-h-[240px] flex flex-col gap-2 overflow-y-auto pr-1 pb-3">
            {notifItems.map((item) => (
              <div
                key={item.id}
                className="sb-note lg-glass-chip group relative flex items-start gap-2 py-2 px-2.5 rounded-tile cursor-pointer transition-[background-color,box-shadow,border-color] duration-[160ms] ease-out active:scale-[0.99]"
                role="button"
                tabIndex={0}
                onClick={() => void openNotifyItem(item.id)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    void openNotifyItem(item.id)
                  }
                }}
              >
                <span className="sb-note-glyph shrink-0 w-6 h-6 rounded-chip inline-flex items-center justify-center overflow-hidden lg-glass-chip text-ink-2 text-[10.5px] font-semibold">
                  {formatTrayGlyph(item.appName || '通知')}
                </span>
                <div className="sb-note-body flex-1 min-w-0">
                  <div className="sb-note-top flex items-center justify-between gap-2 pr-5">
                    <span className="sb-note-app flex-1 min-w-0 text-[10.5px] font-semibold tracking-[0.03em] text-ink-2 truncate">
                      {item.appName || '通知'}
                    </span>
                    <span className="sb-note-time tnum tabular-nums shrink-0 text-2xs text-ink-3">
                      {formatRelativeTime(item.createdAt, nowMs)}
                    </span>
                  </div>
                  {item.title ? (
                    <div className="sb-note-title mt-[3px] text-[12.5px] font-semibold leading-[1.4] text-ink pr-4 line-clamp-2 break-words">
                      {formatTrayTitle(item.title)}
                    </div>
                  ) : null}
                  {item.body ? (
                    <div className="sb-note-text mt-0.5 text-[11.5px] leading-[1.55] text-ink-2 line-clamp-2 break-words no-underline">
                      {sanitizePreview(item.body)}
                    </div>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="sb-note-close absolute top-[7px] right-[7px] shrink-0 w-[18px] h-[18px] m-0 inline-flex items-center justify-center border-0 bg-transparent rounded-chip text-ink-3 text-base leading-none cursor-pointer opacity-0 transition-[opacity,background,color] duration-[140ms] ease-out group-hover:opacity-85 group-focus-within:opacity-85 focus-visible:opacity-85 hover:!opacity-100 hover:bg-[var(--hover)] hover:text-ink focus-visible:bg-[var(--hover)] focus-visible:text-ink"
                  aria-label="清除通知"
                  onKeyDown={(e) => {
                    e.stopPropagation()
                  }}
                  onClick={(e) => {
                    e.stopPropagation()
                    void dismissNotifyItem(item.id)
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        ) : snapshot.access === 'allowed' ? (
          <div className="sb-notes-empty pt-5 px-0.5 pb-3 text-center text-xs text-ink-3">
            暂无通知
          </div>
        ) : snapshot.access === 'unavailable' ? (
          <div className="sb-notes-empty pt-5 px-0.5 pb-3 text-center text-xs text-ink-3">
            系统不支持通知读取
          </div>
        ) : null}
      </section>
      </LiquidSurface>
    </div>
  )
}

export default TrayDrawer
