import {
  useCallback,
  useEffect,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject
} from 'react'
import { schedulePostLayoutTask } from '@/lib/directionalDeepList'
import {
  SLIDING_TAB_SLIDE_WINDOW_MS,
  computeSlidingIndicatorStyle,
  isSlidingTabKeyPresent,
  measureTabOffsetWithinContainer,
  resolveSlidingIndicatorAnimate,
  type SlidingIndicatorRect,
  type SlidingTabKey
} from '@/lib/slidingTabIndicator'
import { useReducedMotion } from '@/store'

const DEFAULT_ACTIVE_SELECTOR =
  '.dhl-tab-text:is(.is-active, .is-on, [aria-selected="true"]), [role="tab"][aria-selected="true"], [aria-pressed="true"]'

/** .dhl-tab-text 内文字与计数之间的间距（var(--sp-1)）。 */
const TAB_COUNT_GAP_PX = 4

const INITIAL_INDICATOR_STYLE: CSSProperties = {
  opacity: 0,
  pointerEvents: 'none',
  transition: 'none'
}

export interface UseSlidingTabIndicatorOptions {
  activeSelector?: string
  disabled?: boolean
  /** 数字徽章或动态标签变化时传入，强制重测底线位置避免错位。 */
  measureKey?: string | number | boolean
}

function applyIndicatorStyleImperative(
  el: HTMLElement | null,
  rect: SlidingIndicatorRect | null,
  animate: boolean,
  reducedMotion: boolean
): void {
  if (!el) return
  const next = computeSlidingIndicatorStyle(rect, { animate, reducedMotion })
  el.style.opacity = String(next.opacity ?? 0)
  el.style.pointerEvents = 'none'
  el.style.transition = String(next.transition ?? 'none')
  if (next.width !== undefined) el.style.width = String(next.width)
  if (next.transform !== undefined) el.style.transform = String(next.transform)
}

/**
 * 共享滑动页签底线指示器 Hook：
 * - 首次挂载 0ms 瞬落到位，切页签时 220ms 强缓出滑过；
 * - ResizeObserver 与自然 Layout 后两阶段批调度命令式直写样式，零同步回流、零二次 React 重渲染；
 * - 全程免疫父容器 transform，色值与时长与自定义主题 v3 自动联动。
 */
export function useSlidingTabIndicator(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: SlidingTabKey,
  options: UseSlidingTabIndicatorOptions = {}
): {
  indicatorRef: RefObject<HTMLSpanElement | null>
  style: CSSProperties
} {
  const { activeSelector = DEFAULT_ACTIVE_SELECTOR, disabled = false, measureKey } = options
  const storeReduced = useReducedMotion()
  const reducedMotion = storeReduced || disabled

  const indicatorRef = useRef<HTMLSpanElement | null>(null)
  const prevActiveKeyRef = useRef<SlidingTabKey>(null)
  const prevContainerWidthRef = useRef<number | null>(null)
  const lastRectRef = useRef<SlidingIndicatorRect | null>(null)
  const animateRef = useRef(false)
  const slideUntilRef = useRef(0)

  const readMeasure = useCallback((): {
    rect: SlidingIndicatorRect | null
    containerWidth: number | null
  } => {
    const container = containerRef.current
    if (!container || !isSlidingTabKeyPresent(activeKey)) {
      return { rect: null, containerWidth: null }
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      return { rect: null, containerWidth: container.offsetWidth }
    }
    const rect = measureTabOffsetWithinContainer(target, container)
    // 带计数的页签：底线只对准文字，不把数字算进宽度，否则会偏向数字一侧
    const count = target.querySelector<HTMLElement>('.dhl-tab-count, [data-tab-count]')
    const labelWidth = count ? count.offsetLeft - TAB_COUNT_GAP_PX : 0
    return {
      rect: rect && labelWidth > 0 ? { ...rect, width: labelWidth } : rect,
      containerWidth: container.offsetWidth
    }
  }, [containerRef, activeKey, activeSelector])

  const commitMeasure = useCallback(
    (res: { rect: SlidingIndicatorRect | null; containerWidth: number | null }) => {
      if (res.containerWidth !== null) {
        prevContainerWidthRef.current = res.containerWidth
      }
      const next = res.rect
      const prev = lastRectRef.current
      if (
        prev &&
        next &&
        Math.abs(prev.left - next.left) < 0.4 &&
        Math.abs(prev.width - next.width) < 0.4
      ) {
        applyIndicatorStyleImperative(indicatorRef.current, prev, animateRef.current, reducedMotion)
        return
      }
      lastRectRef.current = next
      applyIndicatorStyleImperative(indicatorRef.current, next, animateRef.current, reducedMotion)
    },
    [reducedMotion]
  )

  useEffect(() => {
    const prevKey = prevActiveKeyRef.current
    prevActiveKeyRef.current = activeKey
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const nextAnimate = resolveSlidingIndicatorAnimate({
      prevKey,
      nextKey: activeKey,
      reducedMotion,
      withinSlideWindow: now < slideUntilRef.current
    })
    if (reducedMotion) {
      slideUntilRef.current = 0
    } else if (prevKey !== activeKey && nextAnimate) {
      slideUntilRef.current = now + SLIDING_TAB_SLIDE_WINDOW_MS
    }
    animateRef.current = nextAnimate
    const container = containerRef.current
    if (!container) return
    return schedulePostLayoutTask(container, readMeasure, commitMeasure)
  }, [containerRef, activeKey, activeSelector, reducedMotion, measureKey, readMeasure, commitMeasure])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    let cancelBatch: (() => void) | null = null
    const ro = new ResizeObserver((entries) => {
      const containerEntry = entries.find((e) => e.target === container)
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const prevW = prevContainerWidthRef.current
      const nextW = containerEntry ? containerEntry.contentRect.width : prevW
      const delta = prevW !== null && nextW !== null ? Math.abs(nextW - prevW) : 0
      if (now >= slideUntilRef.current && delta >= 2) {
        animateRef.current = false
      }
      cancelBatch?.()
      cancelBatch = schedulePostLayoutTask(container, readMeasure, (res) => {
        cancelBatch = null
        commitMeasure(res)
      })
    })
    ro.observe(container)
    Array.from(container.children).forEach((child) => {
      if (child instanceof HTMLElement && child !== indicatorRef.current) {
        ro.observe(child)
      }
    })
    return () => {
      cancelBatch?.()
      ro.disconnect()
    }
  }, [containerRef, activeSelector, measureKey, readMeasure, commitMeasure])

  return { indicatorRef, style: INITIAL_INDICATOR_STYLE }
}

export interface SlidingTabIndicatorProps extends UseSlidingTabIndicatorOptions {
  containerRef: RefObject<HTMLElement | null>
  activeKey: SlidingTabKey
}

export function SlidingTabIndicator({
  containerRef,
  activeKey,
  activeSelector,
  disabled,
  measureKey
}: SlidingTabIndicatorProps) {
  const { indicatorRef, style } = useSlidingTabIndicator(containerRef, activeKey, {
    activeSelector,
    disabled,
    measureKey
  })
  return (
    <span
      ref={indicatorRef}
      className="dhl-tab-indicator"
      style={style}
      aria-hidden="true"
    />
  )
}

export interface SlidingTabsProps extends UseSlidingTabIndicatorOptions {
  activeKey: SlidingTabKey
  ariaLabel: string
  role?: 'tablist' | 'group'
  compact?: boolean
  className?: string
  children: ReactNode
}

/** 共享滑动底线页签容器（统一承载 .dhl-tabs-text 与单一事实源 .dhl-tab-indicator）。 */
export function SlidingTabs({
  activeKey,
  ariaLabel,
  role = 'tablist',
  compact = false,
  className,
  activeSelector,
  disabled,
  measureKey,
  children
}: SlidingTabsProps) {
  const navRef = useRef<HTMLElement | null>(null)
  const cls = [
    'dhl-tabs-text',
    'has-sliding-indicator',
    compact ? 'is-compact' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <nav ref={navRef} data-dhl-part="tabs" className={cls} role={role} aria-label={ariaLabel}>
      {children}
      <SlidingTabIndicator
        containerRef={navRef}
        activeKey={activeKey}
        activeSelector={activeSelector}
        disabled={disabled}
        measureKey={measureKey}
      />
    </nav>
  )
}

export default SlidingTabs
