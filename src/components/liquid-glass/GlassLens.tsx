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

function isKeyActive(key: GlassLensProps['activeKey']): boolean {
  return key !== null && key !== undefined && key !== false
}

/**
 * 读取目标元素相对容器的纯布局坐标（免疫父级 transform: scale 失真）。
 */
function measureOffsetWithinContainer(target: HTMLElement, container: HTMLElement): LensRect | null {
  const width = target.offsetWidth
  const height = target.offsetHeight
  if (width < 2 || height < 2) return null

  let left = 0
  let top = 0
  let node: HTMLElement | null = target
  let reachedContainer = false

  while (node) {
    if (node === container) {
      reachedContainer = true
      break
    }
    left += node.offsetLeft
    top += node.offsetTop
    const parent: Element | null = node.offsetParent
    if (parent instanceof HTMLElement) {
      if (parent !== container) {
        left += parent.clientLeft
        top += parent.clientTop
      }
      node = parent
    } else {
      break
    }
  }

  if (!reachedContainer) {
    if (target.offsetParent && target.offsetParent === container.offsetParent) {
      left = target.offsetLeft - container.offsetLeft - container.clientLeft
      top = target.offsetTop - container.offsetTop - container.clientTop
    } else {
      const containerBox = container.getBoundingClientRect()
      const targetBox = target.getBoundingClientRect()
      if (targetBox.width < 2 || targetBox.height < 2) return null
      return {
        left: Math.round((targetBox.left - containerBox.left - container.clientLeft) * 10) / 10,
        top: Math.round((targetBox.top - containerBox.top - container.clientTop) * 10) / 10,
        width: Math.round(targetBox.width * 10) / 10,
        height: Math.round(targetBox.height * 10) / 10
      }
    }
  }

  return {
    left: Math.round(left * 10) / 10,
    top: Math.round(top * 10) / 10,
    width: Math.round(width * 10) / 10,
    height: Math.round(height * 10) / 10
  }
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
  const prevActiveKeyRef = useRef<GlassLensProps['activeKey']>(null)
  const prevContainerSizeRef = useRef<{ w: number; h: number } | null>(null)
  const [rect, setRect] = useState<LensRect | null>(null)
  const [animate, setAnimate] = useState(false)

  const measure = () => {
    const container = containerRef.current
    if (!container || !isKeyActive(activeKey)) {
      setRect(null)
      return
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      setRect(null)
      return
    }
    const next = measureOffsetWithinContainer(target, container)
    if (!next) return

    prevContainerSizeRef.current = { w: container.offsetWidth, h: container.offsetHeight }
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
    const prevKey = prevActiveKeyRef.current
    prevActiveKeyRef.current = activeKey
    const shouldSlide = isKeyActive(prevKey) && isKeyActive(activeKey) && prevKey !== activeKey
    // 仅当 prevKey 与 activeKey 均非空且不相等时启用滑行；首次从收起态展开（null -> page）严格 0ms 瞬落到位
    setAnimate(shouldSlide)
    measure()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey, activeSelector, orientation])

  useEffect(() => {
    const container = containerRef.current
    if (!container || typeof ResizeObserver === 'undefined') return
    prevContainerSizeRef.current = { w: container.offsetWidth, h: container.offsetHeight }
    const ro = new ResizeObserver(() => {
      const prevSize = prevContainerSizeRef.current
      const nextW = container.offsetWidth
      const nextH = container.offsetHeight
      if (prevSize && (Math.abs(nextW - prevSize.w) >= 0.5 || Math.abs(nextH - prevSize.h) >= 0.5)) {
        setAnimate(false)
      }
      measure()
    })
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
