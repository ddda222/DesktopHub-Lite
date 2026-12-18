/**
 * 常驻图标条（纯 Tauri 桌面版）。
 *
 * 独占 `bar` 窗口：窗口尺寸等于图标条本身，
 * 分类菜单与溢出网格均请求 Rust 打开独立的 `pop` 窗口。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import { requestPanel, resizeBar, startBarDrag } from '@/lib/desktop/desktop'
import {
  launchApp,
  openTranslation,
  reorderApps,
  selectCategoryName,
  togglePanel,
  useHubStore
} from '@/store'
import './applications.css'

const TILE = 36
const GAP = 4
/** 图标条内容宽度上限；窗口宽度按实测内容回报，不做硬编码。 */
const BAR_WIDTH_MAX = 720

export function IconBar() {
  const barRef = useRef<HTMLDivElement | null>(null)
  const appsRef = useRef<HTMLDivElement | null>(null)

  const apps = useHubStore((s) => s.apps)
  const icons = useHubStore((s) => s.icons)
  const activeCategoryId = useHubStore((s) => s.ui.activeCategoryId)
  const panel = useHubStore((s) => s.ui.panel)
  const paused = useHubStore((s) => s.ui.paused)
  const clipsCount = useHubStore((s) => s.clips.length)
  const categoryName = useHubStore(selectCategoryName)

  const [width, setWidth] = useState(380)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)

  const visibleApps = useMemo(
    () =>
      apps.filter((app) => !app.hidden && (activeCategoryId === 'all' || app.categoryId === activeCategoryId)),
    [apps, activeCategoryId]
  )

  const capacity = Math.max(1, Math.floor((width + GAP) / (TILE + GAP)))
  const needsOverflow = visibleApps.length > capacity
  const shownApps = useMemo(
    () => (needsOverflow ? visibleApps.slice(0, Math.max(1, capacity - 1)) : visibleApps),
    [visibleApps, needsOverflow, capacity]
  )
  const hiddenCount = visibleApps.length - shownApps.length

  const catMenuOpen = panel === 'category'
  const overflowMenuOpen = panel === 'overflow'

  useEffect(() => {
    const el = appsRef.current
    let observer: ResizeObserver | null = null
    if (el) {
      setWidth(el.clientWidth)
      observer = new ResizeObserver((entries) => {
        if (entries[0]) setWidth(entries[0].contentRect.width)
      })
      observer.observe(el)
    }

    const rect = barRef.current?.getBoundingClientRect()
    if (rect) {
      void resizeBar(Math.min(Math.ceil(rect.width), BAR_WIDTH_MAX), Math.ceil(rect.height))
    }

    return () => {
      observer?.disconnect()
    }
  }, [])

  function onDragStart(id: string): void {
    setDraggingId(id)
  }

  function onDrop(id: string): void {
    if (draggingId) reorderApps(draggingId, id)
    setDraggingId(null)
    setDragOverId(null)
  }

  function onDragEnd(): void {
    setDraggingId(null)
    setDragOverId(null)
  }

  /* 键盘：左右方向键在图标之间移动焦点，Enter 启动 */
  function onAppsKeydown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    const items = Array.from(appsRef.current?.querySelectorAll<HTMLElement>('.tile') ?? [])
    if (!items.length) return
    const current = items.indexOf(document.activeElement as HTMLElement)
    if (current < 0) return
    event.preventDefault()
    const delta = event.key === 'ArrowRight' ? 1 : -1
    items[(current + delta + items.length) % items.length]?.focus()
  }

  function onGripDown(): void {
    void startBarDrag()
  }

  function openClipboard(): void {
    togglePanel('clipboard')
  }

  function openTranslate(): void {
    if (panel === 'translation') {
      togglePanel('translation')
      return
    }
    openTranslation()
  }

  function toggleCategoryMenu(): void {
    void requestPanel('category')
  }

  function toggleOverflow(): void {
    void requestPanel('overflow')
  }

  const tileBaseCls =
    'tile relative w-9 h-9 flex-none grid place-items-center rounded-tile transition-[background-color,transform] duration-[var(--dur-fast)] hover:bg-white/65 active:scale-[0.94] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40'
  const clipBtnBaseCls =
    'clip-btn relative flex items-center gap-1 h-9 px-2 rounded-tile transition-colors duration-[var(--dur-fast)] hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40'

  return (
    <div ref={barRef} className="bar-wrap relative">
      <div
        data-glass-host=""
        className="bar lg-glass-panel relative overflow-hidden group/bar flex items-center gap-1 h-14 pl-1 pr-2 rounded-bar shadow-[var(--bar-shadow)]"
        role="toolbar"
        aria-label="应用图标条"
      >
        <GlassLayer material="clear" tint={0.72} blur={6} swell={false} />
        <button
          className="grip w-4 h-[30px] grid place-items-center text-ink-3 opacity-35 group-hover/bar:opacity-80 rounded-tile cursor-grab active:cursor-grabbing transition-[opacity,background-color] duration-[var(--dur-fast)] hover:bg-[var(--hover)]"
          type="button"
          aria-label="拖动图标条位置"
          title="拖动图标条位置"
          onPointerDown={onGripDown}
        >
          <Icon name="grip" size={14} />
        </button>

        <button
          className="cat lg-glass-chip flex items-center gap-1 h-8 px-2 rounded-tile text-sm text-ink-2 transition-colors duration-[var(--dur-fast)] hover:bg-white/75 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          type="button"
          aria-expanded={catMenuOpen}
          aria-haspopup="menu"
          title="切换分类"
          onClick={toggleCategoryMenu}
        >
          <Icon name="grid" size={14} />
          <span>{categoryName}</span>
          <Icon name="chevron-down" size={12} />
        </button>

        <span className="sep w-px h-5 bg-line flex-none" aria-hidden="true" />

        <div
          ref={appsRef}
          className="apps flex items-center gap-1 flex-1 min-w-0 overflow-hidden"
          role="group"
          aria-label="应用"
          onKeyDown={onAppsKeydown}
        >
          {shownApps.map((app) => {
            const iconUri = icons[app.target] ?? ''
            const classes = [
              tileBaseCls,
              dragOverId === app.id ? 'is-drop' : '',
              draggingId === app.id ? 'is-dragging opacity-40' : ''
            ]
              .filter(Boolean)
              .join(' ')
            return (
              <button
                key={app.id}
                className={classes}
                type="button"
                draggable
                aria-label={app.name}
                title={app.name}
                onClick={() => void launchApp(app)}
                onDragStart={() => onDragStart(app.id)}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOverId(app.id)
                }}
                onDragLeave={() => {
                  if (dragOverId === app.id) setDragOverId(null)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  onDrop(app.id)
                }}
                onDragEnd={onDragEnd}
              >
                {iconUri ? (
                  <img
                    className="tile-img w-[26px] h-[26px] object-contain pointer-events-none select-none"
                    src={iconUri}
                    alt={app.name}
                    draggable={false}
                  />
                ) : (
                  <span
                    className="tile-icon w-[26px] h-[26px] grid place-items-center rounded-tile text-white text-[11px] font-semibold tracking-[0.1px] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14),0_1px_2px_rgba(0,0,0,0.24)] select-none"
                    style={{ background: app.color }}
                  >
                    {app.initials}
                  </span>
                )}
                {app.broken && (
                  <span
                    className="tile-broken absolute right-1 bottom-1 w-1.5 h-1.5 rounded-full bg-danger shadow-[0_0_0_1.5px_var(--bar-bg)] pointer-events-none"
                    aria-hidden="true"
                  />
                )}
              </button>
            )
          })}

          {needsOverflow && (
            <button
              className={`${tileBaseCls} more text-ink-2 hover:text-ink`}
              type="button"
              aria-expanded={overflowMenuOpen}
              aria-label={`还有 ${hiddenCount} 个应用，展开查看`}
              title={`还有 ${hiddenCount} 个应用`}
              onClick={toggleOverflow}
            >
              <Icon name="more" size={16} />
            </button>
          )}
        </div>

        <span className="sep w-px h-5 bg-line flex-none" aria-hidden="true" />

        <button
          className={`${clipBtnBaseCls} ${
            panel === 'clipboard'
              ? 'is-open bg-accent-weak text-accent'
              : paused
                ? 'is-paused text-ink-3'
                : 'text-ink-2'
          }`}
          type="button"
          aria-expanded={panel === 'clipboard'}
          aria-label="剪贴板历史"
          title="剪贴板历史"
          onClick={openClipboard}
        >
          <Icon name="clipboard" size={16} />
          {!paused ? (
            <span className="badge min-w-[17px] h-4 px-1 grid place-items-center rounded-tile bg-accent text-accent-text text-[11px] font-semibold leading-none">
              {clipsCount}
            </span>
          ) : (
            <span className="badge badge-paused min-w-[17px] h-4 px-1 grid place-items-center rounded-tile bg-surface-2 text-ink-3 text-[11px] font-semibold leading-none">
              暂停
            </span>
          )}
        </button>

        <button
          className={`${clipBtnBaseCls} ${
            panel === 'translation' ? 'is-open bg-accent-weak text-accent' : 'text-ink-2'
          }`}
          type="button"
          aria-expanded={panel === 'translation'}
          aria-label="翻译"
          title="翻译"
          onClick={openTranslate}
        >
          <Icon name="text" size={16} />
        </button>
      </div>
    </div>
  )
}

export default IconBar
