import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { GlassLayer, followGlass, type GlassOptics } from './glass-layer'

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

const LENS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.28,
  refraction: 0.72,
  dispersion: 0.12,
  zoom: 1.02,
  rimShine: 0.42,
  tintColor: 'rgb(255,255,255)',
  borderColor: 'rgb(255,255,255)',
  borderAlpha: 0.42,
  outlineColor: 'rgb(15,23,42)',
  outlineAlpha: 0.04,
  shadow: 0.12,
  shadowSoftness: 0.85,
  shadowOffset: 0.45,
  cursorLight: true,
  dark: {
    tint: 0.14,
    tintColor: 'rgb(255,255,255)',
    borderColor: 'rgb(255,255,255)',
    borderAlpha: 0.16,
    outlineColor: 'rgb(0,0,0)',
    outlineAlpha: 0.08
  }
}

/**
 * 滑动放大镜液态玻璃透镜（对标 onemorethink Liquid Glass GlassLens）：
 * - 平时静止 0% GPU（live={false}），仅在切换选中项的 ~280ms 滑动窗口内调用 followGlass 逐帧折射；
 * - 支持横向（dock / dual / segment）与竖向（rail）导航栏；
 * - 无 WebGL2 时自动保留柔和 CSS 选中胶囊外观。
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
      left: Math.round((targetBox.left - containerBox.left) * 10) / 10,
      top: Math.round((targetBox.top - containerBox.top) * 10) / 10,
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
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef, activeKey, activeSelector])

  // 滑动过渡期间驱动 GlassLayer 跟随位移与尺寸，结束后完全静默（0% 闲置 GPU）
  useEffect(() => {
    if (disabled || !rect) return
    const host = hostRef.current
    if (!host) return
    let rafId = 0
    const start = performance.now()
    const duration = animate ? 290 : 32
    const tick = (now: number) => {
      host.dispatchEvent(new Event('glass-measure'))
      followGlass(host)
      if (now - start < duration) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [rect, disabled, animate])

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
      transition: animate
        ? 'transform 250ms cubic-bezier(0.22, 1.08, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1), height 220ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease'
        : 'opacity 140ms ease',
      pointerEvents: 'none'
    }
  }, [rect, radius, animate])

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
      data-glass-host=""
      className={cls}
      style={style}
      aria-hidden="true"
    >
      <GlassLayer
        material="clear"
        live={false}
        swell={false}
        pull={false}
        blur={1.2}
        tint={0.28}
        disabled={disabled || !rect}
        optics={LENS_OPTICS}
      />
    </div>
  )
}

export default GlassLens
