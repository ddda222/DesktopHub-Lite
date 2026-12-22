import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'

export interface GlassLensProps {
  /** 导航容器 ref，透镜将在容器内追踪选中项 */
  containerRef: RefObject<HTMLElement | null>
  /** 当前激活项标识；为 null / undefined / false 时隐藏透镜 */
  activeKey: string | number | null | undefined | false
  /** 排列方向 */
  orientation?: 'horizontal' | 'vertical'
  /** 匹配当前选中项的 CSS 选择器 */
  activeSelector?: string
  /** 透镜圆角（px 或 CSS 值） */
  radius?: number | string
  /** 是否禁用 WebGL2 玻璃效果（回退为柔和 CSS 选中胶囊） */
  disabled?: boolean
  /** 额外 className */
  className?: string
}

interface LensRect {
  left: number
  top: number
  width: number
  height: number
}

/**
 * 滑动选中胶囊透镜（纯 CSS 材质，支持横向 dock/dual/segment 与竖向 rail 导航栏）。
 */
export function GlassLens({
  containerRef,
  activeKey,
  orientation = 'horizontal',
  activeSelector = '.selected, [aria-selected="true"], [aria-pressed="true"]',
  radius = 'var(--r-chip, 10px)',
  disabled = false,
  className
}: GlassLensProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const hasMeasuredRef = useRef(false)
  const [rect, setRect] = useState<LensRect | null>(null)
  const [animate, setAnimate] = useState(false)

  const measure = () => {
    const container = containerRef.current
    if (!container || activeKey === null || activeKey === undefined || activeKey === false) {
      setRect(null)
      return
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      setRect(null)
      return
    }
    const containerBox = container.getBoundingClientRect()
    const targetBox = target.getBoundingClientRect()
    if (targetBox.width < 2 || targetBox.height < 2) return

    const next: LensRect = {
      left: Math.round((targetBox.left - containerBox.left - container.clientLeft) * 10) / 10,
      top: Math.round((targetBox.top - containerBox.top - container.clientTop) * 10) / 10,
      width: Math.round(targetBox.width * 10) / 10,
      height: Math.round(targetBox.height * 10) / 10
    }
    setRect((prev) => {
      if (
        prev &&
        Math.abs(prev.left - next.left) < 0.4 &&
        Math.abs(prev.top - next.top) < 0.4 &&
        Math.abs(prev.width - next.width) < 0.4 &&
        Math.abs(prev.height - next.height) < 0.4
      ) {
        return prev
      }
      return next
    })
  }

  useLayoutEffect(() => {
    measure()
    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true
      const id = requestAnimationFrame(() => setAnimate(true))
      return () => cancelAnimationFrame(id)
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, activeSelector, orientation])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => measure())
    ro.observe(container)
    const activeEl = container.querySelector<HTMLElement>(activeSelector)
    if (activeEl && activeEl !== container && activeEl !== hostRef.current) {
      ro.observe(activeEl)
    }
    Array.from(container.children).forEach((child) => {
      if (child instanceof HTMLElement && child !== hostRef.current && child !== activeEl) {
        ro.observe(child)
      }
    })
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, activeKey, activeSelector])

  const style = useMemo<CSSProperties>(() => {
    const r = typeof radius === 'number' ? `${radius}px` : radius
    if (!rect) {
      return {
        opacity: 0,
        borderRadius: r,
        pointerEvents: 'none'
      }
    }
    return {
      transform: `translate3d(${rect.left}px, ${rect.top}px, 0)`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
      borderRadius: r,
      opacity: 1,
      transition: !disabled && animate
        ? 'transform var(--seg-dur, 190ms) var(--ease-out), width var(--seg-dur, 190ms) var(--ease-out), height var(--seg-dur, 190ms) var(--ease-out), opacity var(--dur-fast, 120ms) ease'
        : 'none',
      pointerEvents: 'none'
    }
  }, [rect, radius, disabled, animate])

  const cls = [
    'glass-lens-host',
    `is-${orientation}`,
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={hostRef}
      className={cls}
      style={style}
      aria-hidden="true"
    />
  )
}

export default GlassLens
