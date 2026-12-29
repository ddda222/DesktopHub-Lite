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
import type { DirectionalNavDir } from '@/lib/directionalDeepList'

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
  // 记录「这一批条目在指定高度下最多只能完整放下 fit 行」，防止混合行高列表在 4/5 行之间来回试探抖动；绑定 height 避免展开动画途中过期封顶
  const rejectedRef = useRef<{
    first: HTMLElement | null
    altFirst: HTMLElement | null
    width: number
    height: number
    fit: number
  } | null>(null)
  const lastExpandAttemptRef = useRef<{
    fromFirst: HTMLElement | null
    fromCount: number
    width: number
    height: number
  } | null>(null)
  const observedElRef = useRef<HTMLElement | null>(null)
  const roRef = useRef<ResizeObserver | null>(null)
  const childMoRef = useRef<MutationObserver | null>(null)
  const rafRef = useRef(0)
  const lastCacheRef = useRef<{
    el: HTMLElement
    clientWidth: number
    clientHeight: number
    scrollHeight: number
    childCount: number
    firstChild: HTMLElement | null
    lastChild: HTMLElement | null
  } | null>(null)

  const measure = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const w = el.clientWidth
    const h = el.clientHeight
    if (h < itemHeightPx * 0.6) return
    const kids = measureChildren
      ? Array.from(el.children).filter((c): c is HTMLElement => c instanceof HTMLElement)
      : []
    const scrollH = measureChildren ? el.scrollHeight : 0
    const firstChild = kids[0] ?? null
    const lastChild = kids.length > 0 ? kids[kids.length - 1] : null
    const prevCache = lastCacheRef.current
    // 同批次测量缓存：未发生宽高尺寸或直接子节点变更时跳过重复 getComputedStyle / offsetHeight 循环
    if (
      prevCache &&
      prevCache.el === el &&
      prevCache.clientWidth === w &&
      prevCache.clientHeight === h
    ) {
      if (!measureChildren) return
      if (
        prevCache.scrollHeight === scrollH &&
        prevCache.childCount === kids.length &&
        prevCache.firstChild === firstChild &&
        prevCache.lastChild === lastChild
      ) {
        return
      }
    }
    lastCacheRef.current = {
      el,
      clientWidth: w,
      clientHeight: h,
      scrollHeight: scrollH,
      childCount: kids.length,
      firstChild,
      lastChild
    }

    if (
      rejectedRef.current &&
      (Math.abs(rejectedRef.current.height - h) > 2 || Math.abs(rejectedRef.current.width - w) > 2)
    ) {
      rejectedRef.current = null
      lastExpandAttemptRef.current = null
    }

    let fit: number
    if (kids.length > 0) {
      // 逐行读取真实渲染高度（含外边距），兼容行高不一致（如账密短语、展开后的规则行、带边距的音频通道）
      let used = 0
      let count = 0
      const outers: number[] = []
      for (const item of kids) {
        const cs = window.getComputedStyle(item)
        const outer =
          item.offsetHeight +
          (parseFloat(cs.marginTop) || 0) +
          (parseFloat(cs.marginBottom) || 0)
        outers.push(outer)
        const next = used + (count > 0 ? gapPx : 0) + outer
        if (next > h + 0.5) break
        used = next
        count += 1
      }
      if (count < kids.length) {
        const attempt = lastExpandAttemptRef.current
        if (attempt && Math.abs(attempt.height - h) <= 2 && Math.abs(attempt.width - w) <= 2) {
          const capped = Math.max(1, Math.min(count, attempt.fromCount))
          rejectedRef.current = {
            first: kids[0],
            altFirst: attempt.fromFirst,
            width: w,
            height: h,
            fit: capped
          }
          lastExpandAttemptRef.current = null
          fit = capped
        } else {
          rejectedRef.current = {
            first: kids[0],
            altFirst: null,
            width: w,
            height: h,
            fit: Math.max(1, count)
          }
          fit = Math.max(1, count)
        }
      } else {
        // 当前页全部放下时，按本页常规行高（下中位数）外推可放行数，避免单条特殊高行拖死整页；若已被实测否决则封顶
        const rej = rejectedRef.current
        const limit =
          rej && (rej.first === kids[0] || rej.altFirst === kids[0])
            ? Math.min(maxItems, rej.fit)
            : maxItems
        const sortedOuters = [...outers].sort((a, b) => a - b)
        const typicalOuter = sortedOuters[Math.floor((sortedOuters.length - 1) / 2)] ?? 0
        let extra = 0
        while (count + extra < limit && typicalOuter > 0) {
          const next = used + gapPx + typicalOuter
          if (next > h + 0.5) break
          used = next
          extra += 1
        }
        if (extra > 0) {
          lastExpandAttemptRef.current = {
            fromFirst: kids[0],
            fromCount: count,
            width: w,
            height: h
          }
        } else {
          lastExpandAttemptRef.current = null
        }
        fit = Math.max(1, count + extra)
      }
    } else {
      lastExpandAttemptRef.current = null
      fit = Math.floor((h + gapPx) / (itemHeightPx + gapPx))
    }
    const next = Math.max(minItems, Math.min(maxItems, fit))
    setSize((prev) => (prev === next ? prev : next))
  }, [containerRef, itemHeightPx, gapPx, minItems, maxItems, measureChildren])

  const measureRef = useRef(measure)
  measureRef.current = measure

  const scheduleMeasure = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0
      measureRef.current()
    })
  }, [])

  const detachObservers = useCallback(() => {
    roRef.current?.disconnect()
    childMoRef.current?.disconnect()
    roRef.current = null
    childMoRef.current = null
    observedElRef.current = null
    lastCacheRef.current = null
    rejectedRef.current = null
    lastExpandAttemptRef.current = null
  }, [])

  const bindElement = useCallback(
    (el: HTMLElement | null) => {
      if (el === observedElRef.current) return
      detachObservers()
      observedElRef.current = el
      if (!el) return
      scheduleMeasure()
      if (typeof ResizeObserver !== 'undefined') {
        roRef.current = new ResizeObserver(() => scheduleMeasure())
        roRef.current.observe(el)
      }
      if (measureChildren && typeof MutationObserver !== 'undefined') {
        childMoRef.current = new MutationObserver(() => scheduleMeasure())
        childMoRef.current.observe(el, { childList: true })
      }
    },
    [detachObservers, scheduleMeasure, measureChildren]
  )

  // 每次 React 提交后做 O(1) ref 身份比对，彻底取代 document.body 全子树 MutationObserver
  useLayoutEffect(() => {
    bindElement(containerRef.current)
  })

  useEffect(() => {
    const el = observedElRef.current
    if (el) {
      if (measureChildren && !childMoRef.current && typeof MutationObserver !== 'undefined') {
        childMoRef.current = new MutationObserver(() => scheduleMeasure())
        childMoRef.current.observe(el, { childList: true })
      } else if (!measureChildren && childMoRef.current) {
        childMoRef.current.disconnect()
        childMoRef.current = null
      }
    }
    lastCacheRef.current = null
    rejectedRef.current = null
    lastExpandAttemptRef.current = null
    scheduleMeasure()
  }, [measure, rebindKey, measureChildren, scheduleMeasure])

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      detachObservers()
    }
  }, [detachObservers])

  return size
}

export interface PagedNavState {
  rawPage: number
  turnSeq: number
  turnDir: DirectionalNavDir
}

/** 计算分页切换后的下一状态：原地点击、边界夹紧与重置均不递增 turnSeq。 */
export function computePagedNavTransition(
  prev: PagedNavState,
  targetPage: number,
  totalPages: number
): PagedNavState {
  const safeTotal = Math.max(1, Math.floor(totalPages))
  const current = Math.max(0, Math.min(safeTotal - 1, Math.floor(prev.rawPage)))
  const clamped = Math.max(0, Math.min(safeTotal - 1, Math.floor(targetPage)))
  if (clamped === current) {
    return prev.rawPage === clamped ? prev : { ...prev, rawPage: clamped }
  }
  return {
    rawPage: clamped,
    turnSeq: prev.turnSeq + 1,
    turnDir: clamped > current ? 1 : -1
  }
}

export interface UsePagedItemsResult<T> {
  page: number
  totalPages: number
  pageStartIndex: number
  pageItems: T[]
  pageTurnSeq: number
  pageTurnDir: DirectionalNavDir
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
  const [nav, setNav] = useState<PagedNavState>({ rawPage: 0, turnSeq: 0, turnDir: 1 })
  const lastWheelAtRef = useRef(0)

  useEffect(() => {
    setNav((prev) => (prev.rawPage === 0 ? prev : { ...prev, rawPage: 0 }))
  }, [resetKey])

  const page = Math.min(nav.rawPage, totalPages - 1)

  useEffect(() => {
    if (nav.rawPage !== page) {
      setNav((prev) => (prev.rawPage === page ? prev : { ...prev, rawPage: page }))
    }
  }, [nav.rawPage, page])

  const setPage = useCallback(
    (next: number) => {
      setNav((prev) => computePagedNavTransition(prev, next, totalPages))
    },
    [totalPages]
  )

  const prevPage = useCallback(() => {
    setNav((prev) => {
      const current = Math.max(0, Math.min(totalPages - 1, prev.rawPage))
      return computePagedNavTransition(prev, current - 1, totalPages)
    })
  }, [totalPages])

  const nextPage = useCallback(() => {
    setNav((prev) => {
      const current = Math.max(0, Math.min(totalPages - 1, prev.rawPage))
      return computePagedNavTransition(prev, current + 1, totalPages)
    })
  }, [totalPages])

  const ensureIndexVisible = useCallback(
    (globalIndex: number) => {
      if (globalIndex < 0 || items.length === 0) return
      const targetPage = Math.max(0, Math.min(totalPages - 1, Math.floor(globalIndex / safeSize)))
      setNav((prev) => computePagedNavTransition(prev, targetPage, totalPages))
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
        setNav((prev) => {
          const current = Math.max(0, Math.min(totalPages - 1, prev.rawPage))
          return computePagedNavTransition(prev, current + 1, totalPages)
        })
      } else {
        setNav((prev) => {
          const current = Math.max(0, Math.min(totalPages - 1, prev.rawPage))
          return computePagedNavTransition(prev, current - 1, totalPages)
        })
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
    pageTurnSeq: nav.turnSeq,
    pageTurnDir: nav.turnDir,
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
  const windowSize = 5
  const useWindow = totalPages > maxDots
  const winStart = useWindow
    ? Math.max(0, Math.min(totalPages - windowSize, page - 2))
    : 0
  const dotIndices = useWindow
    ? Array.from({ length: windowSize }, (_, i) => winStart + i)
    : Array.from({ length: totalPages }, (_, i) => i)

  return (
    <div
      className={`paged-strip flex flex-none items-center justify-between gap-2 h-[18px] px-1 select-none ${className}`}
      role="navigation"
      aria-label={ariaLabel}
    >
      <span className="text-meta font-mono tabular-nums text-ink-2 min-w-[44px]">
        {totalItems !== undefined ? `共 ${totalItems} 项` : ''}
      </span>

      <div className="flex items-center gap-1.5">
        <button
          type="button"
          data-expanded-hit-target="true"
          className="paged-strip-btn relative inline-flex items-center justify-center w-[18px] h-[16px] rounded-full border-0 bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97] before:content-[''] before:absolute before:-top-[6px] before:-bottom-[6px] before:-left-[8px] before:-right-[2px]"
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

        <div className="flex items-center gap-0.5" role="tablist" aria-label="页码">
          {dotIndices.map((pageIdx, pos) => {
            const active = pageIdx === page
            const isEdgeHint =
              useWindow &&
              !active &&
              ((pos === 0 && winStart > 0) ||
                (pos === dotIndices.length - 1 && winStart + windowSize - 1 < totalPages - 1))
            return (
              <span key={pageIdx} className="inline-flex w-[12px] items-center justify-center">
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  aria-label={`第 ${pageIdx + 1} 页`}
                  onClick={() => onPageChange(pageIdx)}
                  className={[
                    'paged-strip-dot relative rounded-full border-0 p-0 cursor-pointer transition-[width,height,background-color] duration-150 ease-[var(--ease-out)] before:content-[""] before:absolute before:-inset-y-1.5 before:-inset-x-0.5',
                    active
                      ? 'is-active w-[12px] h-[5px]'
                      : isEdgeHint
                        ? 'w-[3.5px] h-[3.5px]'
                        : 'w-[5px] h-[5px]'
                  ].join(' ')}
                />
              </span>
            )
          })}
        </div>

        <button
          type="button"
          data-expanded-hit-target="true"
          className="paged-strip-btn relative inline-flex items-center justify-center w-[18px] h-[16px] rounded-full border-0 bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink disabled:opacity-30 disabled:pointer-events-none cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97] before:content-[''] before:absolute before:-top-[6px] before:-bottom-[6px] before:-left-[2px] before:-right-[8px]"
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

      <span className="text-meta font-mono tabular-nums text-ink-2 min-w-[44px] text-right">
        {page + 1} / {totalPages}
      </span>
    </div>
  )
}
