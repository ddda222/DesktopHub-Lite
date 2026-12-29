import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createAppleSpring, stepAppleSpring } from '@/lib/appleSpring'
import { attachGsapPress } from '@/lib/gsapMotion'
import { useReducedMotion } from '@/store'
import Icon from './Icon'
import { IslandPopover, IslandPopoverItem } from './IslandPopover'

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

const PILL_BASE_WIDTH = 100

/**
 * 零裁切智能溢出芯片栏（配共享 Apple 弹簧滑块）：
 * - 通过隐藏测量行 + ResizeObserver 计算当前宽度下能 100% 完整放下的前 N 个芯片；
 * - 选中态切换时由共享物理弹簧滑块承接惯性滑动与轻微速度拉伸，支持快速连点随时打断；
 * - 剩余芯片统一收纳到行尾「更多 ▾」浮层菜单中（选中项落在溢出区时按钮高亮）。
 */
export function OverflowChipBar({
  items,
  activeId,
  onSelect,
  ariaLabel,
  className = '',
  trailing
}: OverflowChipBarProps) {
  const reduced = useReducedMotion()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const measureRowRef = useRef<HTMLDivElement | null>(null)
  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const pillRef = useRef<HTMLSpanElement | null>(null)

  const spXRef = useRef(createAppleSpring(0, 0.28, 0.03))
  const spWRef = useRef(createAppleSpring(0, 0.28, 0.03))
  const pillInitRef = useRef(false)
  const pillRafRef = useRef(0)
  const pillLastTsRef = useRef(0)
  const disposedRef = useRef(false)

  const [visibleCount, setVisibleCount] = useState(items.length)
  const [menuOpen, setMenuOpen] = useState(false)

  const stepPill = useCallback((now: number) => {
    pillRafRef.current = 0
    if (disposedRef.current) return
    const pill = pillRef.current
    if (!pill) return
    const dt =
      pillLastTsRef.current > 0
        ? Math.min(0.032, Math.max(0.001, (now - pillLastTsRef.current) / 1000))
        : 1 / 60
    pillLastTsRef.current = now

    const mX = stepAppleSpring(spXRef.current, dt, { positionEpsilon: 0.06, velocityEpsilon: 0.08 })
    const mW = stepAppleSpring(spWRef.current, dt, { positionEpsilon: 0.06, velocityEpsilon: 0.08 })
    const stretch = Math.min(1.03, 1 + Math.abs(spXRef.current.v) / 6000)
    const scaleX = (Math.max(0, spWRef.current.x) * stretch) / PILL_BASE_WIDTH
    pill.style.transform = `translate3d(${spXRef.current.x.toFixed(2)}px, 0, 0) scaleX(${scaleX.toFixed(4)})`

    if (mX || mW) {
      pillRafRef.current = window.requestAnimationFrame(stepPill)
    } else {
      const finalScaleX = Math.max(0, spWRef.current.target) / PILL_BASE_WIDTH
      pill.style.transform = `translate3d(${spXRef.current.target.toFixed(2)}px, 0, 0) scaleX(${finalScaleX.toFixed(4)})`
      pillLastTsRef.current = 0
    }
  }, [])

  const syncPillToActive = useCallback(
    (immediate = false) => {
      const container = containerRef.current
      const pill = pillRef.current
      if (!container || !pill) return
      const activeBtn = container.querySelector<HTMLElement>('button[data-chip-btn][aria-pressed="true"], button.overflow-chip-more.selected')
      if (!activeBtn || activeBtn.offsetWidth <= 0) {
        pill.style.opacity = '0'
        return
      }
      const inset = Math.min(8, Math.floor(activeBtn.offsetWidth * 0.2))
      const targetX = activeBtn.offsetLeft + inset
      const targetW = Math.max(14, activeBtn.offsetWidth - inset * 2)
      pill.style.opacity = '1'

      if (immediate || reduced || !pillInitRef.current) {
        pillInitRef.current = true
        spXRef.current.x = targetX
        spXRef.current.v = 0
        spXRef.current.target = targetX
        spWRef.current.x = targetW
        spWRef.current.v = 0
        spWRef.current.target = targetW
        const initScaleX = targetW / PILL_BASE_WIDTH
        pill.style.transform = `translate3d(${targetX.toFixed(2)}px, 0, 0) scaleX(${initScaleX.toFixed(4)})`
        return
      }

      spXRef.current.target = targetX
      spWRef.current.target = targetW
      if (!pillRafRef.current && typeof window !== 'undefined') {
        pillLastTsRef.current = performance.now()
        pillRafRef.current = window.requestAnimationFrame(stepPill)
      }
    },
    [reduced, stepPill]
  )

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

  useLayoutEffect(() => {
    syncPillToActive(false)
  }, [activeId, visibleCount, itemsSig, syncPillToActive])

  useEffect(() => {
    disposedRef.current = false
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      recompute()
      syncPillToActive(true)
    })
    ro.observe(container)
    return () => {
      disposedRef.current = true
      ro.disconnect()
      if (pillRafRef.current) {
        cancelAnimationFrame(pillRafRef.current)
        pillRafRef.current = 0
      }
    }
  }, [recompute, syncPillToActive])

  // Attach spring press feel to visible chip buttons
  useEffect(() => {
    const container = containerRef.current
    if (!container || reduced) return
    const btns = Array.from(container.querySelectorAll<HTMLElement>('button[data-chip-btn], button.overflow-chip-more'))
    const cleanups = btns.map((btn) => attachGsapPress(btn, { scale: 0.945 }))
    return () => {
      cleanups.forEach((fn) => fn())
    }
  }, [itemsSig, visibleCount, reduced])

  const visibleItems = items.slice(0, visibleCount)
  const overflowItems = items.slice(visibleCount)
  const activeOverflowItem = overflowItems.find((item) => item.id === activeId) ?? null

  const toggleMenu = useCallback(() => {
    setMenuOpen((prev) => !prev)
  }, [])

  const menuPortal =
    overflowItems.length > 0 ? (
      <IslandPopover
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        anchorRef={moreBtnRef}
        align="end"
        minWidth={144}
        maxWidth={200}
        role="menu"
        ariaLabel={`${ariaLabel}更多`}
        className="overflow-chip-menu"
      >
        {overflowItems.map((item) => {
          const selected = item.id === activeId
          return (
            <IslandPopoverItem
              key={item.id}
              role="menuitemradio"
              active={selected}
              leading={
                item.dot ? (
                  <span
                    className="inline-block h-1.5 w-1.5 flex-none rounded-full bg-accent"
                    aria-hidden="true"
                  />
                ) : undefined
              }
              onClick={() => {
                onSelect(item.id)
                setMenuOpen(false)
              }}
            >
              {item.label}
            </IslandPopoverItem>
          )
        })}
      </IslandPopover>
    ) : null

  return (
    <div className={`relative flex min-w-0 flex-1 items-center gap-1.5 ${className}`}>
      <div
        ref={containerRef}
        className="categories overflow-chip-bar relative flex min-w-0 flex-1 items-center gap-1 overflow-x-hidden overflow-y-visible py-0.5"
        role="group"
        aria-label={ariaLabel}
      >
        {/* 共享物理弹簧底缘细线指示条：平滑滑过并轻度拉伸，零厚重色块与零布局抖动 */}
        <span
          ref={pillRef}
          aria-hidden="true"
          className="overflow-chip-spring-pill pointer-events-none absolute bottom-0 left-0 z-[2] h-[2px] rounded-full"
          style={{
            width: `${PILL_BASE_WIDTH}px`,
            transformOrigin: '0 50%',
            opacity: 0,
            willChange: 'transform'
          }}
        />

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
              className="inline-flex h-[26px] flex-none items-center rounded-inner px-2 text-ctrl font-medium whitespace-nowrap"
            >
              {item.dot && <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full" />}
              <span>{item.label}</span>
            </button>
          ))}
          <button
            data-measure-more=""
            type="button"
            tabIndex={-1}
            className="inline-flex h-[26px] flex-none items-center gap-0.5 rounded-inner px-2 text-ctrl font-medium whitespace-nowrap"
          >
            <span>{activeOverflowItem ? activeOverflowItem.label : '更多'}</span>
            <Icon name="chevron-down" size={11} />
          </button>
        </div>

        {visibleItems.map((item) => {
          const selected = item.id === activeId
          const classes = [
            'relative z-[1]',
            selected ? 'selected' : '',
            item.dot ? 'is-search-match' : '',
            item.primaryDot ? 'is-primary-match' : ''
          ]
            .filter(Boolean)
            .join(' ')
          return (
            <button
              key={item.id}
              data-chip-btn=""
              data-dhl-part="chip"
              data-active={selected ? 'true' : 'false'}
              type="button"
              className={classes}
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
            className={activeOverflowItem ? 'relative z-[1] selected overflow-chip-more' : 'relative z-[1] overflow-chip-more'}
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
