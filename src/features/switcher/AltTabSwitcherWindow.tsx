/**
 * Alt+Tab 自定义窗口切换器业务视图（方案 A 无框镜面景深 + 方案 B 居中 3D 封面流）：
 * - 纯粹无搜索框设计，切出即聚焦切换器宿主并监听全局键盘事件，零输入框依赖；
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
  onAltTabSelectionChanged,
  onAltTabSessionClosed,
  onAltTabSessionOpen,
  onAltTabThumbnailsBatch,
  onAltTabWindowRemoved,
  onTakeoverStateChanged,
  onUiState,
  readUiState,
  syncSwitchWindowSelection,
  type AltTabStyle,
  type SwitchWindowItem
} from '@/lib/desktop/desktop'
import { syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { normalizeThemeMode } from '@/lib/themes'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useHubStore } from '@/store'
import './alt-tab-switcher.css'

function normalizeStyle(raw?: string | null): AltTabStyle {
  return raw === 'spotlight' ? 'spotlight' : 'coverflow'
}

/** 窗口标题是否已经带着应用名（忽略大小写与 .exe 后缀）。 */
function titleIncludesApp(title: string, app: string): boolean {
  const name = app.replace(/\.exe$/i, '').trim().toLowerCase()
  return name.length > 0 && title.toLowerCase().includes(name)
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
          <Icon name="window-new" size={34} className="text-ink-3" aria-hidden="true" />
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
          <Icon name="window-new" size={30} className="text-ink-3" aria-hidden="true" />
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
  const [style, setStyle] = useState<AltTabStyle>('coverflow')
  const [windows, setWindows] = useState<SwitchWindowItem[]>([])
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [columns, setColumns] = useState(3)
  const [generation, setGeneration] = useState(0)

  const mainRef = useRef<HTMLElement | null>(null)
  const gridRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef<Array<HTMLDivElement | null>>([])
  const wheelLockRef = useRef(0)
  const genRef = useRef(0)
  genRef.current = generation

  const applyThemeFromUi = useCallback((themeRaw: string, isReduced: boolean) => {
    const nextTheme = normalizeThemeMode(themeRaw)
    if (
      document.documentElement.dataset.theme !== nextTheme ||
      (nextTheme === 'custom' && document.documentElement.dataset.themeCustom !== '1')
    ) {
      document.documentElement.dataset.theme = nextTheme
      syncThemeCustomVarsForTheme(nextTheme)
    }
    useHubStore.setState((prev) =>
      prev.settings.theme === nextTheme && prev.ui.islandReducedMotion === isReduced
        ? prev
        : {
            settings: { ...prev.settings, theme: nextTheme },
            ui: { ...prev.ui, islandReducedMotion: isReduced }
          }
    )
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
        window.requestAnimationFrame(() => {
          mainRef.current?.focus({ preventScroll: true })
        })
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
      onAltTabSessionClosed(() => {
        setSelectedIndex(0)
      })
    )

    return () => {
      active = false
      offs.forEach((off) => off())
    }
  }, [applyThemeFromUi])

  const clampedIndex = windows.length > 0 ? Math.min(selectedIndex, windows.length - 1) : 0
  const current = windows[clampedIndex] ?? null
  const clampedIndexRef = useRef(clampedIndex)
  clampedIndexRef.current = clampedIndex
  const windowsLenRef = useRef(windows.length)
  windowsLenRef.current = windows.length

  const selectCardIndex = useCallback((nextIdx: number) => {
    const len = windowsLenRef.current
    if (len <= 0) return
    const bounded = Math.max(0, Math.min(len - 1, nextIdx))
    setSelectedIndex(bounded)
    void syncSwitchWindowSelection(genRef.current, bounded).catch(() => {})
  }, [])

  useEffect(() => {
    if (style === 'spotlight') {
      cardRefs.current[clampedIndex]?.scrollIntoView({ block: 'nearest' })
    }
  }, [clampedIndex, style])

  const elastic = useElasticDelete(
    gridRef,
    '.alttab-sp-item',
    reducedMotion,
    `${style}:${generation}:${windows.length}`
  )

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

  // 通过最新回调 ref 挂载全局键盘监听，确保移除搜索输入框后无需元素聚焦仍 100% 灵敏响应
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyHandlerRef.current = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      handleCancel()
      return
    }
    if ((e.key === 'Delete' || ((e.key === 'w' || e.key === 'W') && !e.ctrlKey && !e.metaKey))) {
      e.preventDefault()
      if (current) void handleCloseTarget(current.hwnd)
      return
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && /^[1-9]$/.test(e.key)) {
      const idx = Number(e.key) - 1
      if (windows[idx]) {
        e.preventDefault()
        handleActivate(windows[idx].hwnd)
      }
      return
    }
    if (windows.length === 0) return
    if (e.key === 'Tab') {
      e.preventDefault()
      selectCardIndex((clampedIndex + (e.shiftKey ? windows.length - 1 : 1)) % windows.length)
      return
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault()
      selectCardIndex((clampedIndex + 1) % windows.length)
      return
    }
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      selectCardIndex((clampedIndex - 1 + windows.length) % windows.length)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (style === 'coverflow') {
        selectCardIndex((clampedIndex + 1) % windows.length)
      } else {
        const cols = Math.max(1, columns)
        selectCardIndex(clampedIndex + cols < windows.length ? clampedIndex + cols : clampedIndex % cols)
      }
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (style === 'coverflow') {
        selectCardIndex((clampedIndex - 1 + windows.length) % windows.length)
      } else {
        const cols = Math.max(1, columns)
        if (clampedIndex >= cols) {
          selectCardIndex(clampedIndex - cols)
        } else {
          const col = clampedIndex % cols
          const lastStart = Math.floor((windows.length - 1) / cols) * cols
          selectCardIndex(lastStart + col < windows.length ? lastStart + col : windows.length - 1)
        }
      }
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      if (current) handleActivate(current.hwnd)
    }
  }

  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandlerRef.current(e)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])

  const handleCoverFlowWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (windows.length <= 1) return
      const now = Date.now()
      if (now - wheelLockRef.current < 90) return
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY
      if (Math.abs(delta) < 12) return
      wheelLockRef.current = now
      selectCardIndex((clampedIndexRef.current + (delta > 0 ? 1 : windows.length - 1)) % windows.length)
    },
    [selectCardIndex, windows.length]
  )

  const effectiveCols = useMemo(() => {
    const count = windows.length
    if (count <= 1) return 1
    if (count === 2) return 2
    if (count === 3) return 3
    if (count === 4) return 2
    if (count <= 6) return 3
    return Math.min(4, Math.max(1, columns))
  }, [columns, windows.length])

  const gridStyle = useMemo<CSSProperties>(
    () => ({ '--switcher-cols': effectiveCols }) as CSSProperties,
    [effectiveCols]
  )

  const countLabel = `${windows.length} 个窗口`

  // Cover Flow 超过 12 个窗口时使用滑动窗口指示点 + 页码文本，避免点位拥挤
  const dotWindow = useMemo(() => {
    const total = windows.length
    if (total <= MAX_DOTS) return { start: 0, end: total }
    const half = Math.floor(MAX_DOTS / 2)
    const start = Math.max(0, Math.min(clampedIndex - half, total - MAX_DOTS))
    return { start, end: start + MAX_DOTS }
  }, [clampedIndex, windows.length])

  return (
    <main
      ref={mainRef}
      tabIndex={-1}
      className={`alttab-switcher-root is-${style}`}
      onWheel={style === 'coverflow' ? handleCoverFlowWheel : undefined}
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCancel()
      }}
    >
      {style === 'coverflow' ? (
        <div className="alttab-cf-stage" data-dhl-part="alttab-shell" data-style="coverflow">
          <div
            className="alttab-cf-track"
            role="listbox"
            aria-label="3D 封面流窗口列表"
          >
            {windows.length === 0 ? (
              <div className="alttab-cf-empty">暂无可切换窗口</div>
            ) : (
              windows.map((win, idx) => {
                const diff = idx - clampedIndex
                const abs = Math.abs(diff)
                const isActive = diff === 0
                const tx =
                  diff === 0
                    ? 0
                    : Math.sign(diff) * (252 + Math.max(0, abs - 1) * 132)
                const tz = -abs * 124
                const ry =
                  diff === 0
                    ? 0
                    : -Math.sign(diff) * Math.min(34, 22 + (abs - 1) * 7)
                const sc = diff === 0 ? 1.03 : Math.max(0.7, 0.84 - (abs - 1) * 0.08)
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
                    className={`alttab-cf-card${isActive ? ' is-active' : ''}`}
                    style={cardStyle}
                  >
                    <button
                      type="button"
                      className="alttab-cf-card-btn"
                      tabIndex={isActive ? 0 : -1}
                      aria-label={`${win.title}，${win.appName}`}
                      onClick={() => {
                        if (!isActive) selectCardIndex(idx)
                        else handleActivate(win.hwnd)
                      }}
                    >
                      <div
                        data-dhl-part="alttab-card"
                        data-active={isActive ? 'true' : 'false'}
                        className="alttab-thumb-frame alttab-cf-thumb"
                      >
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
              {/* 多数窗口标题已带应用名（「… — VS Code」），重复时不再显示第二遍 */}
              {titleIncludesApp(current.title, current.appName || current.exeName) ? null : (
                <span className="alttab-cf-sub">{current.appName || current.exeName}</span>
              )}
            </div>
          ) : null}

          {windows.length > 0 ? (
            <div className="alttab-cf-dots" role="tablist" aria-label="窗口定位指示点">
              {windows.slice(dotWindow.start, dotWindow.end).map((win, offset) => {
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
                    onClick={() => selectCardIndex(realIdx)}
                  />
                )
              })}
              {windows.length > MAX_DOTS ? (
                <span className="alttab-cf-dot-count">
                  {clampedIndex + 1} / {windows.length}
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
          <div className="alttab-sp-grid-wrap">
            {windows.length === 0 ? (
              <div className="alttab-empty">暂无可切换窗口</div>
            ) : (
              <div
                ref={gridRef}
                className="alttab-sp-grid dhl-overlay-scroll-hide"
                style={gridStyle}
                role="listbox"
                aria-label="可切换窗口列表"
              >
                {windows.map((win, idx) => {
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
                      className={`alttab-sp-item${isActive ? ' is-active' : ''}${
                        isDeleting ? ' dhl-row-deleting' : ''
                      }`}
                      onMouseEnter={() => selectCardIndex(idx)}
                    >
                      <button
                        type="button"
                        className="alttab-sp-item-btn"
                        aria-label={`${win.title}，${win.appName}`}
                        onClick={() => handleActivate(win.hwnd)}
                      >
                        <div
                          data-dhl-part="alttab-card"
                          data-active={isActive ? 'true' : 'false'}
                          className="alttab-thumb-frame alttab-sp-thumb"
                        >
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
            </div>
          </footer>
        </LiquidSurface>
      )}
    </main>
  )
}

export default AltTabSwitcherView
