import { useEffect, useLayoutEffect, useRef, type CSSProperties } from 'react'
import { animate, useMotionValue } from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export type RbStatusKind = 'idle' | 'running' | 'success' | 'error' | 'warning' | 'cancelled'

export interface RbStatusMarkProps {
  status: RbStatusKind
  size?: number
  strokeWidth?: number
  label?: string
  className?: string
  style?: CSSProperties
}

const CHECK_PATH = 'M7.5 12.25 10.5 15.25 16.75 8.75'
const CROSS_PATH = 'M8.5 8.5 15.5 15.5M15.5 8.5 8.5 15.5'
const WARN_PATH = 'M12 7.5v5.2'
const IDLE_DASH = 0.28
const STATUS_TEXT: Record<RbStatusKind, string> = {
  idle: '就绪',
  running: '进行中',
  success: '成功',
  error: '失败',
  warning: '警告',
  cancelled: '已取消'
}

/**
 * 多态变形状态点（motion/react SVG stroke-dasharray 变形）：
 * - 同一固定 size × size 盒子内原地切换 idle / running / success / error / warning / cancelled，0px 抖动；
 * - 仅在 status === 'running' 时运行旋转弧线，切离后立即停止全部动画。
 */
export function RbStatusMark({
  status,
  size = 14,
  strokeWidth = 2.2,
  label,
  className = '',
  style
}: RbStatusMarkProps) {
  const reduced = useRbReducedMotion()
  const r = 10 - strokeWidth / 2
  const circumference = 2 * Math.PI * r
  const dashes = 6
  const period = circumference / dashes
  const running = status === 'running'
  const solid = status === 'running' || status === 'success' || status === 'error' || status === 'warning'
  const targetArc = running ? 0.68 : 1

  const mode = useMotionValue(solid ? 1 : 0)
  const arc = useMotionValue(targetArc)
  const travel = useMotionValue(0)
  const ringRef = useRef<SVGCircleElement | null>(null)
  const geoRef = useRef({ C: circumference, P: period })
  geoRef.current = { C: circumference, P: period }
  const genRef = useRef(0)

  const writeDash = () => {
    const ring = ringRef.current
    if (!ring) return
    const g = geoRef.current
    const m = mode.get()
    const a = arc.get()
    const dash = IDLE_DASH * g.P + (a * g.C - IDLE_DASH * g.P) * m
    const gap = (1 - IDLE_DASH) * g.P + ((1 - a) * g.C - (1 - IDLE_DASH) * g.P) * m
    ring.style.opacity = dash <= 0.01 ? '0' : ''
    ring.setAttribute('stroke-dasharray', `${Math.max(0, dash)} ${Math.max(0, gap)}`)
  }

  useLayoutEffect(() => {
    writeDash()
    ringRef.current?.setAttribute('stroke-dashoffset', String(travel.get()))
  }, [circumference, period])

  useEffect(() => {
    const offs = [
      mode.on('change', writeDash),
      arc.on('change', writeDash),
      travel.on('change', (v) => ringRef.current?.setAttribute('stroke-dashoffset', String(v)))
    ]
    return () => {
      offs.forEach((off) => off())
      mode.stop()
      arc.stop()
      travel.stop()
    }
  }, [])

  useEffect(() => {
    const g = ++genRef.current
    mode.stop()
    arc.stop()
    travel.stop()
    if (reduced) {
      mode.jump(solid ? 1 : 0)
      arc.jump(targetArc)
      travel.jump(0)
      return
    }
    if (mode.get() === 0) arc.jump(targetArc)
    const modeAnim = animate(mode, solid ? 1 : 0, { duration: 0.24, ease: [0.23, 1, 0.32, 1] })
    const arcAnim = animate(arc, targetArc, { type: 'spring', duration: 0.28, bounce: 0 })
    if (running) {
      const t0 = travel.get()
      const spinAnim = animate(travel, [t0, t0 - circumference], {
        duration: 0.95,
        ease: 'linear',
        repeat: Infinity
      })
      return () => {
        modeAnim.stop()
        arcAnim.stop()
        spinAnim.stop()
      }
    }
    const unit = period
    const to = Math.floor(travel.get() / unit) * unit
    const settleAnim = animate(travel, to, { type: 'spring', duration: 0.22, bounce: 0 })
    void settleAnim.then(() => {
      if (genRef.current === g) travel.jump(0)
    })
    return () => {
      modeAnim.stop()
      arcAnim.stop()
      settleAnim.stop()
    }
  }, [status, running, solid, targetArc, reduced, circumference, period])

  const hasLabel = Boolean(label)
  const spoken = STATUS_TEXT[status]

  return (
    <span
      className={`rb-status-mark ${className}`.trim()}
      data-status={status}
      role={hasLabel ? 'status' : undefined}
      style={
        {
          '--rb-sm-size': `${size}px`,
          '--rb-sm-stroke': strokeWidth,
          ...style
        } as CSSProperties
      }
    >
      <svg
        className="rb-status-mark__glyph"
        viewBox="0 0 24 24"
        width={size}
        height={size}
        aria-hidden={hasLabel || undefined}
        role={hasLabel ? undefined : 'img'}
        aria-label={hasLabel ? undefined : spoken}
      >
        <circle className="rb-status-mark__track" cx="12" cy="12" r={r} transform="rotate(-90 12 12)" />
        <circle ref={ringRef} className="rb-status-mark__ring" cx="12" cy="12" r={r} transform="rotate(-90 12 12)" />
        <path className="rb-status-mark__symbol rb-status-mark__symbol--check" d={CHECK_PATH} pathLength={1} />
        <path className="rb-status-mark__symbol rb-status-mark__symbol--cross" d={CROSS_PATH} pathLength={1} />
        <path className="rb-status-mark__symbol rb-status-mark__symbol--warn" d={WARN_PATH} pathLength={1} />
        <circle className="rb-status-mark__dot" cx="12" cy="16.4" r="1.15" />
      </svg>
      {hasLabel ? (
        <>
          <span className="rb-status-mark__sr">{spoken}：</span>
          <span className="rb-status-mark__label">{label}</span>
        </>
      ) : null}
    </span>
  )
}

export default RbStatusMark
