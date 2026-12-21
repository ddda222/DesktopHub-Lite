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
  rebindKey?: unknown,
  measureChildren = false
): number {
  const [size, setSize] = useState(fallback)
  // 记录「这一批条目从第 1 条起最多只能完整放下 fit 行」，防止混合行高列表在 4/5 行之间来回试探抖动
  const rejectedRef = useRef<{ first: HTMLElement | null; fit: number } | null>(null)

  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const h = el.clientHeight
    if (h < itemHeightPx * 0.6) return
    let fit: number
    const kids = measureChildren
      ? Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement)
      : []
    if (kids.length > 0) {
      // 逐行读取真实渲染高度（含外边距），兼容行高不一致（如账密短语、展开后的规则行、带边距的音频通道）
      let used = 0
      let count = 0
      let maxOuter = 0
      for (const item of kids) {
        const cs = window.getComputedStyle(item)
        const outer =
          item.offsetHeight +
          (parseFloat(cs.marginTop) || 0) +
          (parseFloat(cs.marginBottom) || 0)
        maxOuter = Math.max(maxOuter, outer)
        const next = used + (count > 0 ? gapPx : 0) + outer
        if (next > h + 0.5) break
        used = next
        count += 1
      }
      if (count < kids.length) {
        rejectedRef.current = { first: kids[0], fit: Math.max(1, count) }
        fit = Math.max(1, count)
      } else {
        // 当前页全部放下时，按本页最高行高保守外推还能完整放下的行数；若同一起始条目已被实测否决过更高行数，则封顶
        const rej = rejectedRef.current
        const limit =
          rej && rej.first === kids[0] ? Math.min(maxItems, rej.fit) : maxItems
        let extra = 0
        while (count + extra < limit && maxOuter > 0) {
          const next = used + gapPx + maxOuter
          if (next > h + 0.5) break
          used = next
          extra += 1
        }
        fit = Math.max(1, count + extra)
      }
    } else {
      fit = Math.floor((h + gapPx) / (itemHeightPx + gapPx))
    }
    const next = Math.max(minItems, Math.min(maxItems, fit))
    setSize((prev) => (prev === next ? prev : next))
  }, [containerRef, itemHeightPx, gapPx, minItems, maxItems, measureChildren])

  useLayoutEffect(() => {
    // 延迟到下一帧再量高，避免在 React 提交/layout effect 阶段同步读取 getComputedStyle/offsetHeight
    // 触发整页强制重排（实测会把剪贴板页切入帧拖到 40ms+）。
    const id = requestAnimationFrame(() => measure())
    return () => cancelAnimationFrame(id)
  }, [measure, rebindKey])

  useEffect(() => {
    let ro: ResizeObserver | null = null
    let childMo: MutationObserver | null = null
    let raf = 0
    let observed: HTMLElement | null = null
    const scheduleMeasure = () => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        measure()
      })
    }
    const sync = () => {
      const el = containerRef.current
      if (el === observed) return
      ro?.disconnect()
      childMo?.disconnect()
      ro = null
      childMo = null
      observed = el
      if (!el) return
      scheduleMeasure()
      if (typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(() => scheduleMeasure())
        ro.observe(el)
      }
      if (typeof MutationObserver !== 'undefined') {
        childMo = new MutationObserver(() => scheduleMeasure())
        childMo.observe(el, { childList: true })
      }
    }
    sync()
    // 列表容器常随子视图/子 Tab 条件挂载或卸载：监听节点出现/替换后自动重新量高并挂 ResizeObserver。
    // 回调统一走 rAF 合并，避免在 DOM 变更微任务里同步强制布局。
    const mo =
      typeof MutationObserver !== 'undefined' ? new MutationObserver(() => sync()) : null
    if (mo && typeof document !== 'undefined' && document.body) {
      mo.observe(document.body, { childList: true, subtree: true })
    }
    return () => {
      if (raf) cancelAnimationFrame(raf)
      ro?.disconnect()
      childMo?.disconnect()
      mo?.disconnect()
    }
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
