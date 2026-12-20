import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Icon from './Icon'

export interface OverflowChipItem {
  id: string
  label: string
  dot?: boolean
  primaryDot?: boolean
}

export interface OverflowChipBarProps {
  items: readonly OverflowChipItem[]
  activeId: string
  onSelect: (id: string) => void
  ariaLabel: string
  className?: string
  /** 行尾固定额外控件（如「只看置顶」或「批量管理」），会被计入可用宽。 */
  trailing?: React.ReactNode
}

/**
 * 零裁切智能溢出芯片栏：
 * - 通过隐藏测量行 + ResizeObserver 计算当前宽度下能 100% 完整放下的前 N 个芯片；
 * - 剩余芯片统一收纳到行尾「更多 ▾」浮层菜单中（选中项落在溢出区时按钮高亮）；
 * - 绝不出现半个文字被右边界硬切或需要隐形横向滚动的情况。
 */
export function OverflowChipBar({
  items,
  activeId,
  onSelect,
  ariaLabel,
  className = '',
  trailing
}: OverflowChipBarProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const measureRowRef = useRef<HTMLDivElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)

  const [visibleCount, setVisibleCount] = useState(items.length)
  const [menuOpen, setMenuOpen] = useState(false)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 })

  const recompute = useCallback(() => {
    const container = containerRef.current
    const measureRow = measureRowRef.current
    if (!container || !measureRow) return
    const availW = container.clientWidth
    if (availW <= 12) return

    const chipEls = Array.from(measureRow.querySelectorAll<HTMLElement>('[data-measure-chip]'))
    const moreMeasureEl = measureRow.querySelector<HTMLElement>('[data-measure-more]')
    const moreW = (moreMeasureEl?.offsetWidth ?? 58) + 4
    const gap = 4

    const widths = chipEls.map((el) => el.offsetWidth)
    const totalAll = widths.reduce((sum, w, idx) => sum + w + (idx > 0 ? gap : 0), 0)
    if (totalAll <= availW) {
      setVisibleCount(items.length)
      setMenuOpen(false)
      return
    }

    let used = 0
    let count = 0
    const maxWithoutMore = availW - moreW
    for (let i = 0; i < widths.length; i++) {
      const need = widths[i] + (i > 0 ? gap : 0)
      if (used + need <= maxWithoutMore) {
        used += need
        count += 1
      } else {
        break
      }
    }
    setVisibleCount(Math.max(1, count))
  }, [items.length])

  const itemsSig = items.map((i) => `${i.id}:${i.label}:${i.dot ? 1 : 0}`).join('|')

  useLayoutEffect(() => {
    recompute()
  }, [itemsSig, recompute])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => recompute())
    ro.observe(container)
    return () => ro.disconnect()
  }, [recompute])

  const visibleItems = items.slice(0, visibleCount)
  const overflowItems = items.slice(visibleCount)
  const activeOverflowItem = overflowItems.find((item) => item.id === activeId) ?? null

  const updateMenuPos = useCallback(() => {
    const btn = moreBtnRef.current
    if (!btn) return
    const r = btn.getBoundingClientRect()
    const menuW = 148
    const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, r.right - menuW))
    const top = Math.min(window.innerHeight - 160, r.bottom + 6)
    setMenuPos({ left, top })
  }, [])

  const toggleMenu = useCallback(() => {
    setMenuOpen((prev) => {
      if (!prev) updateMenuPos()
      return !prev
    })
  }, [updateMenuPos])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (!target) return
      if (menuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) return
      setMenuOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setMenuOpen(false)
        moreBtnRef.current?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [menuOpen])

  const menuPortal =
    menuOpen && overflowItems.length > 0 && typeof document !== 'undefined'
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            aria-label={`${ariaLabel}更多`}
            style={{ left: `${menuPos.left}px`, top: `${menuPos.top}px` }}
            className="overflow-chip-menu fixed z-[9999] flex min-w-[140px] max-w-[200px] flex-col gap-0.5 rounded-pop border border-[var(--pop-border)] bg-[var(--pop-bg)] p-1 text-ink shadow-[var(--pop-shadow)]"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            {overflowItems.map((item) => {
              const selected = item.id === activeId
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  className={`flex w-full items-center gap-1.5 rounded-chip border-0 px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer ${
                    selected
                      ? 'bg-[var(--glass-selected-bg)] font-semibold text-ink'
                      : 'bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                  }`}
                  onClick={() => {
                    onSelect(item.id)
                    setMenuOpen(false)
                  }}
                >
                  {item.dot && (
                    <span
                      className="inline-block h-1.5 w-1.5 flex-none rounded-full bg-accent"
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate flex-1">{item.label}</span>
                  {selected && <Icon name="check" size={12} />}
                </button>
              )
            })}
          </div>,
          document.body
        )
      : null

  return (
    <div className={`relative flex min-w-0 flex-1 items-center gap-1.5 ${className}`}>
      <div
        ref={containerRef}
        className="categories overflow-chip-bar relative flex min-w-0 flex-1 items-center gap-1 overflow-hidden"
        role="group"
        aria-label={ariaLabel}
      >
        {/* 隐藏等字号测量条：不参与交互，用于精确读取每个芯片自然宽度 */}
        <div
          ref={measureRowRef}
          aria-hidden="true"
          className="pointer-events-none invisible fixed -left-[9999px] -top-[9999px] flex items-center gap-1 whitespace-nowrap"
        >
          {items.map((item) => (
            <button
              key={item.id}
              data-measure-chip=""
              type="button"
              tabIndex={-1}
              className="inline-flex h-6 flex-none items-center rounded-full border px-2 text-[11px] font-semibold whitespace-nowrap"
            >
              {item.dot && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full" />}
              <span>{item.label}</span>
            </button>
          ))}
          <button
            data-measure-more=""
            type="button"
            tabIndex={-1}
            className="inline-flex h-6 flex-none items-center gap-0.5 rounded-full border px-2 text-[11px] font-semibold whitespace-nowrap"
          >
            <span>{activeOverflowItem ? activeOverflowItem.label : '更多'}</span>
            <Icon name="chevron-down" size={11} />
          </button>
        </div>

        {visibleItems.map((item) => {
          const selected = item.id === activeId
          const classes = [
            selected ? 'selected' : '',
            item.dot ? 'is-search-match' : '',
            item.primaryDot ? 'is-primary-match' : ''
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={item.id}
              type="button"
              className={classes || undefined}
              aria-pressed={selected}
              onClick={() => onSelect(item.id)}
            >
              {item.dot && (
                <span
                  className="category-match-dot mr-1 inline-block h-1.5 w-1.5 rounded-full bg-accent"
                  aria-hidden="true"
                />
              )}
              <span>{item.label}</span>
            </button>
          )
        })}

        {overflowItems.length > 0 && (
          <button
            ref={moreBtnRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            className={activeOverflowItem ? 'selected overflow-chip-more' : 'overflow-chip-more'}
            onClick={toggleMenu}
          >
            <span className="max-w-[72px] truncate">
              {activeOverflowItem ? activeOverflowItem.label : '更多'}
            </span>
            <Icon name="chevron-down" size={11} />
          </button>
        )}
      </div>

      {trailing}
      {menuPortal}
    </div>
  )
}

export default OverflowChipBar
