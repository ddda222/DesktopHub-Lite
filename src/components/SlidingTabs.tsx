import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject
} from 'react'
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

export interface UseSlidingTabIndicatorOptions {
  activeSelector?: string
  disabled?: boolean
  /** 数字徽章或动态标签变化时传入，强制重测底线位置避免错位。 */
  measureKey?: string | number | boolean
}

/**
 * 共享滑动页签底线指示器 Hook：
 * - 首次挂载 0ms 瞬落到位，切页签时 220ms 强缓出滑过；
 * - ResizeObserver 监听容器与子页签宽度变化，缩放 75%–125% 时零晃动瞬时归位；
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
  const slideUntilRef = useRef(0)
  const [rect, setRect] = useState<SlidingIndicatorRect | null>(null)
  const [animate, setAnimate] = useState(false)

  const measure = useCallback(() => {
    const container = containerRef.current
    if (!container || !isSlidingTabKeyPresent(activeKey)) {
      setRect(null)
      return
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      setRect(null)
      return
    }
    const next = measureTabOffsetWithinContainer(target, container)
    if (!next) return

    prevContainerWidthRef.current = container.offsetWidth
    setRect((prev) => {
      if (
        prev &&
        Math.abs(prev.left - next.left) < 0.4 &&
        Math.abs(prev.width - next.width) < 0.4
      ) {
        return prev
      }
      return next
    })
  }, [containerRef, activeKey, activeSelector])

  useLayoutEffect(() => {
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
    setAnimate(nextAnimate)
    measure()
  }, [activeKey, activeSelector, reducedMotion, measureKey, measure])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    prevContainerWidthRef.current = container.offsetWidth
    const ro = new ResizeObserver(() => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const prevW = prevContainerWidthRef.current
      const nextW = container.offsetWidth
      const delta = prevW !== null ? Math.abs(nextW - prevW) : 0
      if (now >= slideUntilRef.current && delta >= 2) {
        setAnimate(false)
      }
      measure()
    })
    ro.observe(container)
    Array.from(container.children).forEach((child) => {
      if (child instanceof HTMLElement && child !== indicatorRef.current) {
        ro.observe(child)
      }
    })
    return () => ro.disconnect()
  }, [containerRef, activeSelector, measureKey, measure])

  const style = useMemo<CSSProperties>(
    () => computeSlidingIndicatorStyle(rect, { animate, reducedMotion }) as CSSProperties,
    [rect, animate, reducedMotion]
  )

  return { indicatorRef, style }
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
