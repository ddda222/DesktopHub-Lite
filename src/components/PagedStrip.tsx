import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
  type WheelEvent
} from 'react'

/**
 * 容器高度自适应分页容量 Hook：
 * - 通过 ResizeObserver 测量列表容器实际 clientHeight，计算能 100% 完整放下的整数行数；
 * - 防止不同缩放档位（75%–125%）或展开高度下最后一行被底部分页栏腰斩。
 */
export function useContainerPageSize(
  containerRef: RefObject<HTMLElement | null>,
  itemHeightPx: number,
  gapPx: number,
  fallback: number,
  minItems = 1,
  maxItems = 20,
  rebindKey?: unknown
): number {
  const [size, setSize] = useState(fallback)

  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const h = el.clientHeight
    if (h < itemHeightPx * 0.6) return
    const fit = Math.floor((h + gapPx) / (itemHeightPx + gapPx))
    const next = Math.max(minItems, Math.min(maxItems, fit))
    setSize((prev) => (prev === next ? prev : next))
  }, [containerRef, itemHeightPx, gapPx, minItems, maxItems])

  useLayoutEffect(() => {
    measure()
  }, [measure, rebindKey])

  useEffect(() => {
    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    measure()
    const ro = new ResizeObserver(() => measure())
    ro.observe(el)
    return () => ro.disconnect()
  }, [containerRef, measure, rebindKey])

  return size
}

export interface UsePagedItemsResult<T> {
  page: number
  totalPages: number
  pageStartIndex: number
  pageItems: T[]
  setPage: (next: number) => void
  prevPage: () => void
  nextPage: () => void
  ensureIndexVisible: (globalIndex: number) => void
  onWheel: (e: WheelEvent<HTMLElement>) => void
}

/**
 * 固定宽高零滚动条分页 Hook：
 * - 按固定每页条数切片，避免面板出现原生滚动条
 * - 鼠标滚轮静默翻页（带 180ms 节流，兼容触控板与滚轮）
 * - 支持筛选条件变化时自动回首页，以及键盘选中项自动跟随翻页
 */
export function usePagedItems<T>(
  items: readonly T[],
  pageSize: number,
  resetKey?: string | number | boolean
): UsePagedItemsResult<T> {
  const safeSize = Math.max(1, Math.floor(pageSize))
  const totalPages = Math.max(1, Math.ceil(items.length / safeSize))
  const [rawPage, setRawPage] = useState(0)
  const lastWheelAtRef = useRef(0)

  useEffect(() => {
    setRawPage(0)
  }, [resetKey])

  const page = Math.min(rawPage, totalPages - 1)

  useEffect(() => {
    if (rawPage !== page) {
      setRawPage(page)
    }
  }, [rawPage, page])

  const setPage = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(totalPages - 1, Math.floor(next)))
      setRawPage(clamped)
    },
    [totalPages]
  )

  const prevPage = useCallback(() => {
    setRawPage((prev) => Math.max(0, Math.min(totalPages - 1, prev) - 1))
  }, [totalPages])

  const nextPage = useCallback(() => {
    setRawPage((prev) => Math.min(totalPages - 1, Math.min(totalPages - 1, prev) + 1))
  }, [totalPages])

  const ensureIndexVisible = useCallback(
    (globalIndex: number) => {
      if (globalIndex < 0 || items.length === 0) return
      const targetPage = Math.max(0, Math.min(totalPages - 1, Math.floor(globalIndex / safeSize)))
      setRawPage(targetPage)
    },
    [items.length, safeSize, totalPages]
  )

  const onWheel = useCallback(
    (e: WheelEvent<HTMLElement>) => {
      if (totalPages <= 1) return
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return
      if (Math.abs(e.deltaY) < 4) return
      const now = performance.now()
      if (now - lastWheelAtRef.current < 180) return
      lastWheelAtRef.current = now
      if (e.deltaY > 0) {
        setRawPage((prev) => Math.min(totalPages - 1, Math.min(totalPages - 1, prev) + 1))
      } else {
        setRawPage((prev) => Math.max(0, Math.min(totalPages - 1, prev) - 1))
      }
    },
    [totalPages]
  )

  const pageStartIndex = page * safeSize
  const pageItems = useMemo(
    () => items.slice(pageStartIndex, pageStartIndex + safeSize),
    [items, pageStartIndex, safeSize]
  )

  return {
    page,
    totalPages,
    pageStartIndex,
    pageItems,
    setPage,
    prevPage,
    nextPage,
    ensureIndexVisible,
    onWheel
  }
}

export interface PagedStripProps {
  page: number
  totalPages: number
  totalItems?: number
  onPageChange: (nextPage: number) => void
  className?: string
  ariaLabel?: string
}

/**
 * 极简底部页码指示条（18px 固定高度，仅多页时显示）。
 * 支持滚轮翻页之外的点击圆点或左右微箭头翻页。
 */
export function PagedStrip({
  page,
  totalPages,
  totalItems,
  onPageChange,
  className = '',
  ariaLabel = '翻页导航'
}: PagedStripProps) {
  if (totalPages <= 1) return null

  const maxDots = 7
  const showDots = totalPages <= maxDots

  return (
    <div
      className={`paged-strip flex flex-none items-center justify-between gap-2 h-[18px] px-1 select-none ${className}`}
      role="navigation"
      aria-label={ariaLabel}
    >
      <span className="text-[10px] font-mono tabular-nums text-ink-3 min-w-[44px]">
        {totalItems !== undefined ? `共 ${totalItems} 项` : ''}
      </span>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          className="inline-flex items-center justify-center w-[18px] h-[16px] rounded-full border-0 bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors"
          disabled={page <= 0}
          aria-label="上一页"
          title="上一页（支持滚轮翻页）"
          onClick={() => onPageChange(page - 1)}
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M7.5 2.5L4 6L7.5 9.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {showDots ? (
          <div className="flex items-center gap-1" role="tablist" aria-label="页码">
            {Array.from({ length: totalPages }, (_, idx) => {
              const active = idx === page
              return (
                <button
                  key={idx}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={`第 ${idx + 1} 页`}
                  onClick={() => onPageChange(idx)}
                  className={[
                    'relative h-[5px] rounded-full border-0 p-0 cursor-pointer transition-[width,background-color] duration-150 ease-[var(--ease-out)] before:content-[""] before:absolute before:-inset-y-1.5 before:-inset-x-0.5',
                    active
                      ? 'w-[14px] bg-[var(--tint-sky,var(--accent))]'
                      : 'w-[5px] bg-[var(--text-3)]/40 hover:bg-[var(--text-2)]/70'
                  ].join(' ')}
                />
              )
            })}
          </div>
        ) : null}

        <button
          type="button"
          className="inline-flex items-center justify-center w-[18px] h-[16px] rounded-full border-0 bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-colors"
          disabled={page >= totalPages - 1}
          aria-label="下一页"
          title="下一页（支持滚轮翻页）"
          onClick={() => onPageChange(page + 1)}
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path
              d="M4.5 2.5L8 6L4.5 9.5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      <span className="text-[10px] font-mono tabular-nums text-ink-3 min-w-[44px] text-right">
        {page + 1} / {totalPages}
      </span>
    </div>
  )
}
