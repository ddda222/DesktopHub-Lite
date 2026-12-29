/**
 * Alt+Tab 自定义窗口切换器业务视图（方案 A 无框镜面景深 + 方案 B 居中 3D 封面流）：
 * - 平时极度纯粹无常驻搜索框；仅按 `/` 或点击底部 `/ 筛选` 小胶囊才滑出轻量无框搜索条并驻留；
 * - 实时监听 takeover-state-changed 中的 altTabStyle，设置页切换无需重启即时生效；
 * - 两段式零延迟呈现：首帧即时绘制应用图标/标题/热缓存缩略图，后台批回后柔和淡入；
 * - 最小化窗口改为居中大应用图标 + 轻巧一行「已最小化 · 应用名」；悬停卡片右上角浮现圆形 `×` 关窗按钮。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type WheelEvent as ReactWheelEvent
} from 'react'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import { LiquidSurface } from '@/components/liquid-glass'
import { RbGradualBlur } from '@/components/rb'
import {
  activateSwitchWindow,
  cancelSwitchWindow,
  closeSwitchWindow,
  getTakeoverState,
  listSwitchWindows,
  onAltTabFocusSearch,
  onAltTabSelectionChanged,
  onAltTabSessionClosed,
  onAltTabSessionOpen,
  onAltTabThumbnailsBatch,
  onAltTabWindowRemoved,
  onTakeoverStateChanged,
  onUiState,
  readUiState,
  setTakeoverSwitcherPinned,
  type AltTabStyle,
  type SwitchWindowItem
} from '@/lib/desktop/desktop'
import { syncThemeCustomVarsForTheme } from '@/lib/themeCustomVars'
import { normalizeThemeMode } from '@/lib/themes'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useHubStore } from '@/store'
import './alt-tab-switcher.css'

function normalizeStyle(raw?: string | null): AltTabStyle {
  return raw === 'coverflow' ? 'coverflow' : 'spotlight'
}

function getInitialChar(win: SwitchWindowItem): string {
  return (win.appName || win.title || '?').trim().slice(0, 1).toUpperCase()
}

function renderAppIcon(win: SwitchWindowItem, sizeCls: string) {
  if (win.iconDataUrl) {
    return (
      <img
        className={sizeCls}
        src={win.iconDataUrl}
        alt=""
        aria-hidden="true"
        draggable={false}
      />
    )
  }
  return (
    <span className={`${sizeCls} alttab-icon-fallback`} aria-hidden="true">
      {getInitialChar(win)}
    </span>
  )
}

function renderThumbMedia(win: SwitchWindowItem, isActive: boolean) {
  if (win.minimized) {
    return (
      <div className="alttab-thumb-min">
        {win.iconDataUrl ? (
          <img
            className="alttab-thumb-min-icon"
            src={win.iconDataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
        ) : (
          <Icon name="window-new" size={32} className="text-ink-3" aria-hidden="true" />
        )}
        <div className="alttab-thumb-min-label">
          <span className="alttab-min-dot" aria-hidden="true" />
          <span className="truncate">已最小化 · {win.appName || win.exeName || '窗口'}</span>
        </div>
      </div>
    )
  }

  return (
    <>
      <div className="alttab-thumb-placeholder">
        {win.iconDataUrl ? (
          <img
            className="alttab-thumb-placeholder-icon"
            src={win.iconDataUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
          />
        ) : (
          <Icon name="window-new" size={28} className="text-ink-3" aria-hidden="true" />
        )}
        <span className="alttab-thumb-placeholder-app">{win.appName || win.exeName}</span>
      </div>
      {win.thumbnailDataUrl ? (
        <img
          className={`alttab-thumb-shot${isActive ? ' is-current' : ''}`}
          src={win.thumbnailDataUrl}
          alt={win.title}
          draggable={false}
        />
      ) : null}
    </>
  )
}

const MAX_DOTS = 12

export function AltTabSwitcherView() {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const [style, setStyle] = useState<AltTabStyle>('spotlight')
  const [windows, setWindows] = useState<SwitchWindowItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [columns, setColumns] = useState(3)
  const [generation, setGeneration] = useState(0)
  const [search, setSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [pinnedSearch, setPinnedSearch] = useState(false)

  const gridRef = useRef<HTMLDivElement | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const cardRefs = useRef<Array<HTMLDivElement | null>>([])
  const wheelLockRef = useRef(0)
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

    void getTakeoverState()
      .then((st) => {
        if (active && st?.config) setStyle(normalizeStyle(st.config.altTabStyle))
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
        if (snap.style) setStyle(normalizeStyle(snap.style))
        const pinned = Boolean(snap.pinnedSearch)
        setPinnedSearch(pinned)
        setSearchOpen(pinned)
      })
      .catch(() => {})

    register(
      onUiState((ui) => {
        applyThemeFromUi(ui.theme, Boolean(ui.islandReducedMotion))
      })
    )
    register(
      onTakeoverStateChanged((st) => {
        if (st?.config) setStyle(normalizeStyle(st.config.altTabStyle))
      })
    )
    register(
      onAltTabSessionOpen((snap) => {
        setGeneration(snap.generation)
        setWindows(snap.windows)
        setSelectedIndex(snap.selectedIndex)
        setColumns(Math.max(1, snap.columns))
        if (snap.style) setStyle(normalizeStyle(snap.style))
        setSearch('')
        const pinned = Boolean(snap.pinnedSearch)
        setPinnedSearch(pinned)
        setSearchOpen(pinned)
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
        setSearchOpen(true)
        window.requestAnimationFrame(() => {
          searchRef.current?.focus()
          searchRef.current?.select()
        })
      })
    )
    register(
      onAltTabSessionClosed(() => {
        setSearch('')
        setSearchOpen(false)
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
  const current = filtered[clampedIndex] ?? null

  useEffect(() => {
    if (style === 'spotlight') {
      cardRefs.current[clampedIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [clampedIndex, style])

  const elastic = useElasticDelete(
    gridRef,
    '.alttab-sp-item',
    reducedMotion,
    `${style}:${generation}:${filtered.length}`
  )

  const openSearchBar = useCallback(() => {
    setSearchOpen(true)
    if (!pinnedSearch) {
      setPinnedSearch(true)
      void setTakeoverSwitcherPinned(true)
    }
    window.requestAnimationFrame(() => {
      searchRef.current?.focus()
      searchRef.current?.select()
    })
  }, [pinnedSearch])

  const closeSearchBar = useCallback(() => {
    setSearchOpen(false)
    setSearch('')
    if (pinnedSearch) {
      setPinnedSearch(false)
      void setTakeoverSwitcherPinned(false)
    }
  }, [pinnedSearch])

  const toggleSearchBar = useCallback(() => {
    if (searchOpen) closeSearchBar()
    else openSearchBar()
  }, [closeSearchBar, openSearchBar, searchOpen])

  const handleActivate = useCallback((hwnd: number) => {
    void activateSwitchWindow(hwnd)
  }, [])

  const handleCancel = useCallback(() => {
    void cancelSwitchWindow()
  }, [])

  const handleCloseTarget = useCallback(
    async (hwnd: number) => {
      if (style === 'spotlight') {
        await elastic.runElasticDelete(String(hwnd), async () => {
          await closeSwitchWindow(hwnd)
        })
      } else {
        await closeSwitchWindow(hwnd)
      }
    },
    [elastic, style]
  )

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      const inInput = document.activeElement === searchRef.current
      if (e.key === 'Escape') {
        e.preventDefault()
        if (searchOpen || search) closeSearchBar()
        else handleCancel()
        return
      }
      if (e.key === '/' && !inInput) {
        e.preventDefault()
        openSearchBar()
        return
      }
      if (e.key === 'Delete' && !inInput) {
        e.preventDefault()
        if (current) void handleCloseTarget(current.hwnd)
        return
      }
      if (!inInput && !e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1
        if (filtered[idx]) {
          e.preventDefault()
          handleActivate(filtered[idx].hwnd)
        }
        return
      }
      if (filtered.length === 0) return
      if (e.key === 'Tab') {
        e.preventDefault()
        setSelectedIndex((i) => (i + (e.shiftKey ? filtered.length - 1 : 1)) % filtered.length)
        return
      }
      if (e.key === 'ArrowRight' && !inInput) {
        e.preventDefault()
        setSelectedIndex((i) => (i + 1) % filtered.length)
        return
      }
      if (e.key === 'ArrowLeft' && !inInput) {
        e.preventDefault()
        setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length)
        return
      }
      if (e.key === 'ArrowDown' && !inInput) {
        e.preventDefault()
        if (style === 'coverflow') {
          setSelectedIndex((i) => (i + 1) % filtered.length)
        } else {
          const cols = Math.max(1, columns)
          setSelectedIndex((i) => (i + cols < filtered.length ? i + cols : i % cols))
        }
        return
      }
      if (e.key === 'ArrowUp' && !inInput) {
        e.preventDefault()
        if (style === 'coverflow') {
          setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length)
        } else {
          const cols = Math.max(1, columns)
          setSelectedIndex((i) => {
            if (i >= cols) return i - cols
            const col = i % cols
            const lastStart = Math.floor((filtered.length - 1) / cols) * cols
            return lastStart + col < filtered.length ? lastStart + col : filtered.length - 1
          })
        }
        return
      }
      if (e.key === 'Enter') {
        e.preventDefault()
        if (current) handleActivate(current.hwnd)
      }
    },
    [
      closeSearchBar,
      columns,
      current,
      filtered,
      handleActivate,
      handleCancel,
      handleCloseTarget,
      openSearchBar,
      search,
      searchOpen,
      style
    ]
  )

  const handleCoverFlowWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (filtered.length <= 1) return
      const now = Date.now()
      if (now - wheelLockRef.current < 90) return
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (Math.abs(delta) < 12) return
      wheelLockRef.current = now
      setSelectedIndex((i) => (i + (delta > 0 ? 1 : filtered.length - 1)) % filtered.length)
    },
    [filtered.length]
  )

  const effectiveCols = useMemo(() => {
    const count = filtered.length
    if (count <= 1) return 1
    if (count === 2) return 2
    if (count === 3) return 3
    if (count === 4) return 2
    if (count <= 6) return 3
    return Math.min(4, Math.max(1, columns))
  }, [columns, filtered.length])

  const gridStyle = useMemo<CSSProperties>(
    () => ({ '--switcher-cols': effectiveCols }) as CSSProperties,
    [effectiveCols]
  )

  const countLabel = search.trim()
    ? `${filtered.length} / ${windows.length} 个窗口`
    : `${windows.length} 个窗口`

  // Cover Flow 超过 12 个窗口时使用滑动窗口指示点 + 页码文本，避免点位拥挤
  const dotWindow = useMemo(() => {
    const total = filtered.length
    if (total <= MAX_DOTS) return { start: 0, end: total }
    const half = Math.floor(MAX_DOTS / 2)
    const start = Math.max(0, Math.min(clampedIndex - half, total - MAX_DOTS))
    return { start, end: start + MAX_DOTS }
  }, [clampedIndex, filtered.length])

  const searchBarNode = searchOpen ? (
    <div className="alttab-ghost-search">
      <Icon name="search" size={13} className="shrink-0 text-ink-3" aria-hidden="true" />
      <input
        ref={searchRef}
        type="text"
        value={search}
        placeholder="输入关键词筛选窗口…"
        aria-label="筛选窗口标题或应用名"
        onChange={(e) => {
          setSearch(e.target.value)
          setSelectedIndex(0)
        }}
      />
      {search ? (
        <button
          type="button"
          className="alttab-ghost-search-clear"
          aria-label="清空筛选关键词"
          onClick={() => {
            setSearch('')
            setSelectedIndex(0)
            searchRef.current?.focus()
          }}
        >
          <Icon name="close" size={11} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  ) : null

  return (
    <main
      className={`alttab-switcher-root is-${style}`}
      onKeyDown={handleKeyDown}
      onWheel={style === 'coverflow' ? handleCoverFlowWheel : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel()
      }}
    >
      {style === 'coverflow' ? (
        <div className="alttab-cf-stage" data-dhl-part="alttab-shell" data-style="coverflow">
          {searchBarNode}

          <div
            className="alttab-cf-track"
            role="listbox"
            aria-label="3D 封面流窗口列表"
          >
            {filtered.length === 0 ? (
              <div className="alttab-cf-empty">无匹配窗口</div>
            ) : (
              filtered.map((win, idx) => {
                const diff = idx - clampedIndex
                const abs = Math.abs(diff)
                const isActive = diff === 0
                const tx =
                  diff === 0
                    ? 0
                    : Math.sign(diff) * (212 + Math.max(0, abs - 1) * 116)
                const tz = -abs * 118
                const ry =
                  diff === 0
                    ? 0
                    : -Math.sign(diff) * Math.min(34, 22 + (abs - 1) * 7)
                const sc = diff === 0 ? 1 : Math.max(0.72, 0.86 - (abs - 1) * 0.08)
                const opacity = abs > 2 ? 0 : isActive ? 1 : abs === 1 ? 0.68 : 0.34
                const cardStyle: CSSProperties = {
                  transform: `translate3d(${tx}px, 0, ${tz}px) rotateY(${ry}deg) scale(${sc})`,
                  opacity,
                  zIndex: 30 - abs,
                  pointerEvents: abs > 2 ? 'none' : 'auto'
                }

                return (
                  <div
                    key={win.hwnd}
                    role="option"
                    aria-selected={isActive}
                    data-dhl-part="alttab-card"
                    data-active={isActive ? 'true' : 'false'}
                    className={`alttab-cf-card${isActive ? ' is-active' : ''}`}
                    style={cardStyle}
                  >
                    <button
                      type="button"
                      className="alttab-cf-card-btn"
                      tabIndex={isActive ? 0 : -1}
                      aria-label={`${win.title}，${win.appName}`}
                      onClick={() => {
                        if (!isActive) setSelectedIndex(idx)
                        else handleActivate(win.hwnd)
                      }}
                    >
                      <div className="alttab-thumb-frame alttab-cf-thumb">
                        {renderThumbMedia(win, isActive)}
                      </div>
                    </button>
                    <button
                      type="button"
                      className="alttab-win-close"
                      title="关闭窗口"
                      aria-label={`关闭窗口 ${win.title}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        void handleCloseTarget(win.hwnd)
                      }}
                    >
                      <Icon name="close" size={12} aria-hidden="true" />
                    </button>
                  </div>
                )
              })
            )}
          </div>

          {current ? (
            <div className="alttab-cf-meta" data-dhl-part="alttab-caption">
              {renderAppIcon(current, 'alttab-cap-icon')}
              <span className="alttab-cf-title">{current.title}</span>
              <span className="alttab-cf-sub">{current.appName || current.exeName}</span>
              <button
                type="button"
                className="alttab-search-trigger"
                aria-label={searchOpen ? '收起筛选' : '打开窗口筛选'}
                onClick={toggleSearchBar}
              >
                {searchOpen ? '收起' : '/ 筛选'}
              </button>
            </div>
          ) : null}

          {filtered.length > 0 ? (
            <div className="alttab-cf-dots" role="tablist" aria-label="窗口定位指示点">
              {filtered.slice(dotWindow.start, dotWindow.end).map((win, offset) => {
                const realIdx = dotWindow.start + offset
                const active = realIdx === clampedIndex
                return (
                  <button
                    key={win.hwnd}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={`切换到 ${win.appName || win.title}`}
                    className={`alttab-cf-dot${active ? ' is-active' : ''}`}
                    onClick={() => setSelectedIndex(realIdx)}
                  />
                )
              })}
              {filtered.length > MAX_DOTS ? (
                <span className="alttab-cf-dot-count">
                  {clampedIndex + 1} / {filtered.length}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : (
        <LiquidSurface
          variant="shell"
          data-dhl-part="alttab-shell"
          data-style="spotlight"
          className="alttab-spotlight-shell rounded-shell"
        >
          {searchBarNode}

          <div className="alttab-sp-grid-wrap">
            {filtered.length === 0 ? (
              <div className="alttab-empty">无匹配窗口</div>
            ) : (
              <div
                ref={gridRef}
                className="alttab-sp-grid dhl-overlay-scroll-hide"
                style={gridStyle}
                role="listbox"
                aria-label="可切换窗口列表"
              >
                {filtered.map((win, idx) => {
                  const isActive = idx === clampedIndex
                  const isDeleting = elastic.isDeleting(String(win.hwnd))
                  const shortcutNum = idx < 9 ? idx + 1 : null

                  return (
                    <div
                      key={win.hwnd}
                      ref={(el) => {
                        cardRefs.current[idx] = el
                      }}
                      role="option"
                      aria-selected={isActive}
                      data-dhl-part="alttab-card"
                      data-active={isActive ? 'true' : 'false'}
                      className={`alttab-sp-item${isActive ? ' is-active' : ''}${
                        isDeleting ? ' dhl-row-deleting' : ''
                      }`}
                      onMouseEnter={() => setSelectedIndex(idx)}
                    >
                      <button
                        type="button"
                        className="alttab-sp-item-btn"
                        aria-label={`${win.title}，${win.appName}`}
                        onClick={() => handleActivate(win.hwnd)}
                      >
                        <div className="alttab-thumb-frame alttab-sp-thumb">
                          {renderThumbMedia(win, isActive)}
                          <div className="alttab-sp-icon-badge" aria-hidden="true">
                            {renderAppIcon(win, 'alttab-sp-badge-img')}
                          </div>
                          {shortcutNum !== null ? (
                            <span className="alttab-sp-num" aria-hidden="true">
                              {shortcutNum}
                            </span>
                          ) : null}
                        </div>
                      </button>

                      <button
                        type="button"
                        className="alttab-win-close"
                        title="关闭窗口"
                        aria-label={`关闭窗口 ${win.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleCloseTarget(win.hwnd)
                        }}
                      >
                        <Icon name="close" size={12} aria-hidden="true" />
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
            <RbGradualBlur scrollRef={gridRef} height={20} />
            <OverlayScrollbarRail scrollRef={gridRef} compact />
          </div>

          <footer className="alttab-sp-caption" data-dhl-part="alttab-caption">
            <div className="alttab-sp-cap-main">
              {current ? renderAppIcon(current, 'alttab-cap-icon') : null}
              <span className="alttab-sp-cap-title">
                {current ? current.title : '未选择窗口'}
              </span>
              {current ? (
                <span className="alttab-sp-cap-app">{current.appName || current.exeName}</span>
              ) : null}
            </div>
            <div className="alttab-sp-cap-right">
              <span className="alttab-sp-count" role="status" aria-live="polite">
                {countLabel}
              </span>
              <button
                type="button"
                className="alttab-search-trigger"
                aria-label={searchOpen ? '收起筛选' : '打开窗口筛选'}
                onClick={toggleSearchBar}
              >
                {searchOpen ? '收起筛选' : '/ 筛选'}
              </button>
            </div>
          </footer>
        </LiquidSurface>
      )}
    </main>
  )
}

export default AltTabSwitcherView
