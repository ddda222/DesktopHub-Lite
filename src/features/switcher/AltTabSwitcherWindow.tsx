/**
 * Alt+Tab 自定义窗口切换器业务视图：
 * - 两段式零延迟呈现：首帧即时绘制图标与窗口名，异步增量接收真实 16:10 缩略图平滑淡入；
 * - 极简搜索框进入聚焦/输入即通知后端切换为「搜索驻留态」，松开 Alt 不关闭；
 * - 单击卡片直切，悬停右上 × 关闭窗口并弹性收拢补位，点击外部透明区或 Esc 秒取消。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import { RbGradualBlur } from '@/components/rb'
import {
  activateSwitchWindow,
  cancelSwitchWindow,
  closeSwitchWindow,
  listSwitchWindows,
  onAltTabFocusSearch,
  onAltTabSelectionChanged,
  onAltTabSessionClosed,
  onAltTabSessionOpen,
  onAltTabThumbnailsBatch,
  onAltTabWindowRemoved,
  onUiState,
  readUiState,
  setTakeoverSwitcherPinned,
  type SwitchWindowItem
} from '@/lib/desktop/desktop'
import { syncThemeCustomVarsForTheme } from '@/lib/themeCustomVars'
import { normalizeThemeMode } from '@/lib/themes'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useHubStore } from '@/store'
import './alt-tab-switcher.css'

export function AltTabSwitcherView() {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const [windows, setWindows] = useState<SwitchWindowItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [columns, setColumns] = useState(4)
  const [generation, setGeneration] = useState(0)
  const [search, setSearch] = useState('')
  const [pinnedSearch, setPinnedSearch] = useState(false)

  const gridRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const cardRefs = useRef<Array<HTMLDivElement | null>>([])
  const genRef = useRef(0)
  genRef.current = generation

  const applyThemeFromUi = useCallback((themeRaw: string, isReduced: boolean) => {
    const nextTheme = normalizeThemeMode(themeRaw)
    document.documentElement.dataset.theme = nextTheme
    syncThemeCustomVarsForTheme(nextTheme)
    useHubStore.setState((prev) => ({
      settings: { ...prev.settings, theme: nextTheme },
      ui: { ...prev.ui, islandReducedMotion: isReduced }
    }))
  }, [])

  useEffect(() => {
    let active = true
    const offs: Array<() => void> = []

    const register = (p: Promise<() => void>) => {
      void p
        .then((off) => {
          if (!active) off()
          else offs.push(off)
        })
        .catch(() => {})
    }

    void readUiState()
      .then((ui) => {
        if (active && ui) applyThemeFromUi(ui.theme, Boolean(ui.islandReducedMotion))
      })
      .catch(() => {})

    // 预热/直接打开时拉取一次当前窗口快照，确保不出现空白窗。
    void listSwitchWindows(false)
      .then((snap) => {
        if (!active) return
        setGeneration(snap.generation)
        setWindows(snap.windows)
        setSelectedIndex(snap.selectedIndex)
        setColumns(Math.max(1, snap.columns))
        setPinnedSearch(Boolean(snap.pinnedSearch))
      })
      .catch(() => {})

    register(
      onUiState((ui) => {
        applyThemeFromUi(ui.theme, Boolean(ui.islandReducedMotion))
      })
    )
    register(
      onAltTabSessionOpen((snap) => {
        setGeneration(snap.generation)
        setWindows(snap.windows)
        setSelectedIndex(snap.selectedIndex)
        setColumns(Math.max(1, snap.columns))
        setSearch('')
        setPinnedSearch(Boolean(snap.pinnedSearch))
      })
    )
    register(
      onAltTabSelectionChanged((payload) => {
        if (payload.generation !== genRef.current) return
        setSelectedIndex(payload.selectedIndex)
      })
    )
    register(
      onAltTabThumbnailsBatch((batch) => {
        if (batch.generation !== genRef.current) return
        const patchMap = new Map(batch.items.map((it) => [it.hwnd, it]))
        setWindows((prev) =>
          prev.map((w) => {
            const patch = patchMap.get(w.hwnd)
            if (!patch) return w
            return {
              ...w,
              thumbnailDataUrl: patch.thumbnailDataUrl ?? w.thumbnailDataUrl,
              iconDataUrl: patch.iconDataUrl ?? w.iconDataUrl
            }
          })
        )
      })
    )
    register(
      onAltTabWindowRemoved((payload) => {
        if (payload.generation !== genRef.current) return
        setWindows((prev) => prev.filter((w) => w.hwnd !== payload.hwnd))
        setSelectedIndex(payload.selectedIndex)
      })
    )
    register(
      onAltTabFocusSearch((gen) => {
        if (gen !== genRef.current) return
        setPinnedSearch(true)
        window.requestAnimationFrame(() => {
          searchRef.current?.focus()
          searchRef.current?.select()
        })
      })
    )
    register(
      onAltTabSessionClosed(() => {
        setSearch('')
        setPinnedSearch(false)
      })
    )

    return () => {
      active = false
      offs.forEach((off) => off())
    }
  }, [applyThemeFromUi])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return windows
    return windows.filter(
      (w) =>
        w.title.toLowerCase().includes(q) ||
        w.appName.toLowerCase().includes(q) ||
        w.exeName.toLowerCase().includes(q)
    )
  }, [windows, search])

  const clampedIndex = filtered.length > 0 ? Math.min(selectedIndex, filtered.length - 1) : 0

  useEffect(() => {
    cardRefs.current[clampedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [clampedIndex])

  const elastic = useElasticDelete(gridRef, '.alttab-card', reducedMotion, `${generation}:${filtered.length}`)

  const enterSearchPin = useCallback(() => {
    if (pinnedSearch) return
    setPinnedSearch(true)
    void setTakeoverSwitcherPinned(true)
  }, [pinnedSearch])

  const handleActivate = useCallback((hwnd: number) => {
    void activateSwitchWindow(hwnd)
  }, [])

  const handleCancel = useCallback(() => {
    void cancelSwitchWindow()
  }, [])

  const handleCloseTarget = useCallback(
    async (hwnd: number) => {
      await elastic.runElasticDelete(String(hwnd), async () => {
        await closeSwitchWindow(hwnd)
      })
    },
    [elastic]
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        handleCancel()
        return
      }
      if (e.key === '/' && document.activeElement !== searchRef.current) {
        e.preventDefault()
        enterSearchPin()
        searchRef.current?.focus()
        return
      }
      if (filtered.length === 0) return
      if (e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey)) {
        e.preventDefault()
        setSelectedIndex((i) => (i + 1) % filtered.length)
        return
      }
      if (e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)) {
        e.preventDefault()
        setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length)
        return
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSelectedIndex((i) => (i + columns < filtered.length ? i + columns : i % columns))
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSelectedIndex((i) => {
          if (i >= columns) return i - columns
          const col = i % columns
          const lastStart = Math.floor((filtered.length - 1) / columns) * columns
          return lastStart + col < filtered.length ? lastStart + col : filtered.length - 1
        })
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        const target = filtered[clampedIndex]
        if (target) handleActivate(target.hwnd)
      }
    },
    [clampedIndex, columns, enterSearchPin, filtered, handleActivate, handleCancel]
  )

  const gridStyle = useMemo<CSSProperties>(
    () => ({ '--switcher-cols': Math.max(1, Math.min(4, columns)) }) as CSSProperties,
    [columns]
  )

  const countLabel = search.trim()
    ? `${filtered.length} / ${windows.length} 个窗口`
    : `${windows.length} 个窗口`

  return (
    <main
      className="alttab-switcher-root"
      onKeyDown={handleKeyDown}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel()
      }}
    >
      <LiquidAmbientBackdrop intensity="vivid" inset={6} radius={18} />
      <LiquidSurface variant="shell" className="alttab-switcher-shell rounded-shell">
        <header className="alttab-switcher-header">
          <div className="alttab-switcher-search lg-glass-input">
            <Icon name="search" size={14} className="shrink-0 text-ink-3" aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              value={search}
              placeholder="筛选窗口…"
              aria-label="筛选窗口标题或应用名"
              onFocus={enterSearchPin}
              onChange={(e) => {
                enterSearchPin()
                setSearch(e.target.value)
                setSelectedIndex(0)
              }}
            />
          </div>
          <span className="alttab-switcher-count" role="status" aria-live="polite">
            {countLabel}
          </span>
        </header>

        <div className="alttab-switcher-grid-wrap">
          {filtered.length === 0 ? (
            <div className="alttab-empty">没有匹配的窗口</div>
          ) : (
            <div
              ref={gridRef}
              className="alttab-switcher-grid dhl-overlay-scroll-hide"
              style={gridStyle}
              role="listbox"
              aria-label="可切换窗口列表"
            >
              {filtered.map((win, idx) => {
                const isSelected = idx === clampedIndex
                const isDeleting = elastic.isDeleting(String(win.hwnd))
                const shortcutNum = idx < 9 ? idx + 1 : null
                const initialChar = (win.appName || win.title || '?').trim().slice(0, 1).toUpperCase()
                const showShot = Boolean(!win.minimized && win.thumbnailDataUrl)

                return (
                  <div
                    key={win.hwnd}
                    ref={(el) => {
                      cardRefs.current[idx] = el
                    }}
                    role="option"
                    aria-selected={isSelected}
                    className={`alttab-card${isSelected ? ' is-selected' : ''}${
                      isDeleting ? ' dhl-row-deleting' : ''
                    }`}
                    onMouseEnter={() => setSelectedIndex(idx)}
                  >
                    <button
                      type="button"
                      className="alttab-card-main"
                      onClick={() => handleActivate(win.hwnd)}
                    >
                      <div className="alttab-card-head">
                        {win.iconDataUrl ? (
                          <img
                            className="alttab-card-icon"
                            src={win.iconDataUrl}
                            alt=""
                            aria-hidden="true"
                            draggable={false}
                          />
                        ) : (
                          <span className="alttab-card-icon-fallback" aria-hidden="true">
                            {initialChar}
                          </span>
                        )}
                        <span className="alttab-card-title">{win.title}</span>
                      </div>

                      <div className="alttab-preview">
                        <div className="alttab-preview-placeholder">
                          {win.iconDataUrl ? (
                            <img src={win.iconDataUrl} alt="" aria-hidden="true" draggable={false} />
                          ) : (
                            <Icon name="window-new" size={24} className="text-ink-3" aria-hidden="true" />
                          )}
                          <span className="alttab-preview-app">{win.appName || win.exeName}</span>
                        </div>
                        {win.thumbnailDataUrl && !win.minimized ? (
                          <img
                            className={`alttab-preview-shot${showShot ? ' is-ready' : ''}`}
                            src={win.thumbnailDataUrl}
                            alt={win.title}
                            draggable={false}
                          />
                        ) : null}
                        {win.minimized ? <span className="alttab-min-badge">最小化</span> : null}
                      </div>
                    </button>

                    <div className="alttab-card-slot">
                      {shortcutNum !== null ? (
                        <span className="alttab-card-index">{shortcutNum}</span>
                      ) : null}
                      <button
                        type="button"
                        className="alttab-card-close"
                        title="关闭窗口"
                        aria-label={`关闭窗口 ${win.title}`}
                        onClick={() => void handleCloseTarget(win.hwnd)}
                      >
                        <Icon name="close" size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          <RbGradualBlur scrollRef={gridRef} height={24} />
          <OverlayScrollbarRail scrollRef={gridRef} compact />
        </div>
      </LiquidSurface>
    </main>
  )
}

export default AltTabSwitcherView
