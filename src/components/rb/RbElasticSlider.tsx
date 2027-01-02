import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent
} from 'react'
import { isRbReducedMotionNow } from './reducedMotion'

export interface RbElasticSliderProps {
  value: number
  min?: number
  max?: number
  step?: number
  variant?: 'master' | 'app'
  disabled?: boolean
  muted?: boolean
  maxStretch?: number
  ariaLabel: string
  ariaValuetext?: string
  /** 语义部位钩子名（默认 slider，调音台传入 audio-slider） */
  dataPart?: string
  className?: string
  onChange: (next: number) => void
  onCommit?: (next: number) => void
}

const TAU = Math.PI * 2
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value))
}

function rubber(distance: number, limit: number): number {
  return limit > 0 ? 2 * (1 / (1 + Math.exp(-distance / limit)) - 0.5) * limit : 0
}

/**
 * 物理弹性拉伸横向滑轨（纯 React + CSS + 按需阻尼弹簧 rAF，静息 0 rAF）：
 * - 撞底 0% 或撞顶 100% 继续拖动时产生克制的果冻弹性伸长（默认主轨 10px / 应用轨 8px）；
 * - 纯 transform 合成层动画，绝不撑出横向滚动条、不挤推左右图标或百分比数字；
 * - 完整支持点击定位、拖拽、滚轮微调（±4）与键盘导航。
 */
export function RbElasticSlider({
  value,
  min = 0,
  max = 100,
  step = 1,
  variant = 'master',
  disabled = false,
  muted = false,
  maxStretch,
  ariaLabel,
  ariaValuetext,
  dataPart = 'slider',
  className = '',
  onChange,
  onCommit
}: RbElasticSliderProps) {
  const hitRef = useRef<HTMLDivElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const rangeRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLSpanElement | null>(null)
  const [dragging, setDragging] = useState(false)

  const lo = Math.min(min, max)
  const hi = Math.max(min, max)
  const span = hi - lo || 1
  const current = clamp(value, lo, hi)
  const initialFraction = clamp((current - lo) / span, 0, 1)
  const resolvedStretch = Math.max(0, maxStretch ?? (variant === 'master' ? 10 : 8))

  const currentRef = useRef(current)
  const motionRef = useRef({
    p: initialFraction,
    vp: 0,
    target: initialFraction,
    s: 0,
    vs: 0,
    side: 1,
    held: false,
    length: 0,
    dragging: false,
    raf: 0,
    last: 0,
    ready: false
  })
  const initialStyleRef = useRef({
    clipPath: `inset(0 ${((1 - initialFraction) * 100).toFixed(3)}% 0 0 round 999px)`,
    thumbLeft: `${(initialFraction * 100).toFixed(3)}%`
  })
  const dragRef = useRef<{ id: number } | null>(null)

  const cfgRef = useRef({ lo, hi, span, step, maxStretch: resolvedStretch, disabled, onChange, onCommit })
  cfgRef.current = { lo, hi, span, step, maxStretch: resolvedStretch, disabled, onChange, onCommit }

  const snap = (raw: number): number => {
    const c = cfgRef.current
    let next = clamp(raw, c.lo, c.hi)
    if (c.step > 0) next = clamp(c.lo + Math.round((next - c.lo) / c.step) * c.step, c.lo, c.hi)
    return Number(next.toFixed(6))
  }

  const paint = () => {
    const m = motionRef.current
    const c = cfgRef.current
    const track = trackRef.current
    const range = rangeRef.current
    if (!track || !range) return
    const p = clamp(m.p, 0, 1)
    const rightInset = ((1 - p) * 100).toFixed(3)
    range.style.clipPath = `inset(0 ${rightInset}% 0 0 round 999px)`

    const stretching = Math.abs(m.s) > 0.01
    const hasLength = m.length > 0
    if (stretching && hasLength) {
      const length = Math.max(1, m.length)
      const along = 1 + m.s / length
      const across = 1 - 0.16 * clamp(m.s / Math.max(1, c.maxStretch), -1, 1)
      const atEnd = m.side > 0
      track.style.transformOrigin = atEnd ? '0% 50%' : '100% 50%'
      track.style.transform = `scale(${along.toFixed(4)}, ${across.toFixed(4)})`
      if (thumbRef.current) {
        const thumbPos = atEnd ? p * length * along : length - (1 - p) * length * along
        const shiftX = clamp(thumbPos, -c.maxStretch * 0.6, length + c.maxStretch * 0.6)
        if (thumbRef.current.style.left !== '0px') thumbRef.current.style.left = '0px'
        thumbRef.current.style.transform = `translate3d(${shiftX.toFixed(2)}px, 0, 0)`
      }
      return
    }

    if (track.style.transform) track.style.transform = ''
    if (thumbRef.current) {
      if ((m.dragging || m.raf !== 0) && hasLength) {
        // 拖拽与弹簧过渡帧期间使用纯合成器 translate3d，不触发布局计算
        const shiftX = clamp(p * m.length, 0, m.length)
        if (thumbRef.current.style.left !== '0px') thumbRef.current.style.left = '0px'
        thumbRef.current.style.transform = `translate3d(${shiftX.toFixed(2)}px, 0, 0)`
      } else {
        // 挂载首帧与静止态使用百分比定位：零同步测宽回流，且窗口缩放时 0px 错位
        thumbRef.current.style.left = `${(p * 100).toFixed(3)}%`
        if (thumbRef.current.style.transform) thumbRef.current.style.transform = ''
      }
    }
  }

  const frame = (now: number) => {
    const m = motionRef.current
    m.raf = 0
    const elapsed = clamp((now - m.last) / 1000, 0, 1 / 20)
    m.last = now
    if (isRbReducedMotionNow()) {
      m.p = m.target
      m.vp = 0
      if (!m.held) {
        m.s = 0
        m.vs = 0
      }
    } else {
      const steps = Math.max(1, Math.ceil(elapsed / (1 / 240)))
      const dt = elapsed / steps
      const fillOmega = TAU / (m.dragging ? 0.08 : 0.24)
      const fillZeta = m.dragging ? 1 : 0.88
      const stretchOmega = TAU / 0.38
      const stretchZeta = 0.56
      for (let i = 0; i < steps; i++) {
        m.vp += (-fillOmega * fillOmega * (m.p - m.target) - 2 * fillZeta * fillOmega * m.vp) * dt
        m.p += m.vp * dt
        if (!m.held) {
          m.vs += (-stretchOmega * stretchOmega * m.s - 2 * stretchZeta * stretchOmega * m.vs) * dt
          m.s += m.vs * dt
        }
      }
    }
    const settled =
      Math.abs(m.p - m.target) < 0.0005 &&
      Math.abs(m.vp) < 0.002 &&
      (m.held || (Math.abs(m.s) < 0.05 && Math.abs(m.vs) < 0.5))
    if (settled) {
      m.p = m.target
      m.vp = 0
      if (!m.held) {
        m.s = 0
        m.vs = 0
      }
    }
    if (!settled || m.dragging) {
      m.raf = requestAnimationFrame(frame)
    }
    paint()
  }

  const kick = () => {
    const m = motionRef.current
    if (m.raf || typeof window === 'undefined') return
    m.last = performance.now()
    m.raf = requestAnimationFrame(frame)
  }

  const bump = (side: -1 | 1) => {
    const m = motionRef.current
    const c = cfgRef.current
    if (!c.maxStretch || m.held || isRbReducedMotionNow()) return
    if (m.length <= 0 && hitRef.current) {
      m.length = hitRef.current.clientWidth || 100
    }
    m.side = side
    m.vs = Math.max(m.vs, c.maxStretch * 4.6)
    kick()
  }

  const commit = (next: number) => {
    const c = cfgRef.current
    motionRef.current.target = (next - c.lo) / c.span
    kick()
    if (next === currentRef.current) return
    currentRef.current = next
    c.onChange(next)
  }

  useIsoLayoutEffect(() => {
    const m = motionRef.current
    currentRef.current = current
    const fraction = (current - lo) / span
    if (!m.dragging) m.target = fraction
    if (!m.ready) {
      m.ready = true
      m.p = fraction
      // 首次挂载已通过 JSX 内联样式精准落位，零冗余 DOM 写入与零同步测宽
      return
    }
    kick()
  }, [current, lo, span])

  useEffect(() => {
    const hit = hitRef.current
    if (!hit || typeof ResizeObserver === 'undefined') return undefined
    // 通过 ResizeObserver 异步获取轨道宽度，彻底消除 useLayoutEffect 同步 clientWidth 回流
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect?.width ?? 0
      if (width <= 0) return
      const m = motionRef.current
      m.length = width
      if (m.dragging || m.raf !== 0 || Math.abs(m.s) > 0.01) {
        paint()
      }
    })
    observer.observe(hit)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const hit = hitRef.current
    if (!hit || disabled) return undefined
    const onWheel = (event: WheelEvent) => {
      event.stopPropagation()
      event.preventDefault()
      const c = cfgRef.current
      const dir = event.deltaY < 0 || event.deltaX > 0 ? 1 : -1
      const delta = c.step > 0 ? Math.max(c.step * 4, 4) : c.span / 25
      const next = snap(currentRef.current + dir * delta)
      if (next === currentRef.current) {
        bump(dir)
        return
      }
      commit(next)
      c.onCommit?.(next)
    }
    hit.addEventListener('wheel', onWheel, { passive: false })
    return () => hit.removeEventListener('wheel', onWheel)
  }, [disabled])

  useEffect(() => {
    const m = motionRef.current
    return () => {
      if (m.raf) {
        cancelAnimationFrame(m.raf)
        m.raf = 0
      }
    }
  }, [])

  const followPointer = (clientX: number) => {
    const hit = hitRef.current
    if (!hit) return
    const rect = hit.getBoundingClientRect()
    const m = motionRef.current
    const c = cfgRef.current
    const length = Math.max(1, rect.width)
    m.length = length
    const fraction = (clientX - rect.left) / length
    const over = fraction < 0 ? -fraction * length : fraction > 1 ? (fraction - 1) * length : 0
    if (over > 0 && c.maxStretch > 0 && !isRbReducedMotionNow()) {
      m.held = true
      m.side = fraction < 0 ? -1 : 1
      m.s = rubber(over, c.maxStretch)
      m.vs = 0
    } else if (m.held) {
      m.held = false
    }
    commit(snap(c.lo + clamp(fraction, 0, 1) * c.span))
  }

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const hit = hitRef.current
    if (disabled || event.button !== 0 || !hit) return
    try {
      hit.setPointerCapture(event.pointerId)
    } catch {
      /* 忽略无指针捕获环境异常 */
    }
    dragRef.current = { id: event.pointerId }
    motionRef.current.dragging = true
    setDragging(true)
    followPointer(event.clientX)
  }

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current || dragRef.current.id !== event.pointerId) return
    followPointer(event.clientX)
  }

  const releasePointer = () => {
    if (!dragRef.current) return
    const m = motionRef.current
    dragRef.current = null
    m.dragging = false
    m.held = false
    setDragging(false)
    kick()
    cfgRef.current.onCommit?.(currentRef.current)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return
    const c = cfgRef.current
    const unit = c.step > 0 ? c.step : c.span / 100
    const large = Math.max(unit, c.span / 10)
    const now = currentRef.current
    const targetMap: Record<string, number> = {
      ArrowRight: now + unit,
      ArrowUp: now + unit,
      ArrowLeft: now - unit,
      ArrowDown: now - unit,
      PageUp: now + large,
      PageDown: now - large,
      Home: c.lo,
      End: c.hi
    }
    if (!(event.key in targetMap)) return
    event.preventDefault()
    const wanted = targetMap[event.key]!
    const next = snap(wanted)
    if (next === now) {
      if (wanted !== now) bump(wanted > now ? 1 : -1)
      return
    }
    commit(next)
    c.onCommit?.(next)
  }

  return (
    <div
      data-dhl-part={dataPart}
      className={`rb-elastic-slider is-${variant}${muted ? ' is-muted' : ''}${
        dragging ? ' is-dragging' : ''
      }${disabled ? ' is-disabled' : ''} ${className}`.trim()}
    >
      <div
        ref={hitRef}
        className="rb-elastic-slider__hit"
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel}
        aria-valuemin={lo}
        aria-valuemax={hi}
        aria-valuenow={current}
        aria-valuetext={ariaValuetext ?? `${Math.round(current)}%`}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={releasePointer}
        onPointerCancel={releasePointer}
        onLostPointerCapture={releasePointer}
        onKeyDown={handleKeyDown}
      >
        <div ref={trackRef} className="rb-elastic-slider__track">
          <div
            ref={rangeRef}
            className="rb-elastic-slider__range"
            style={{ clipPath: initialStyleRef.current.clipPath }}
          />
        </div>
        <span
          ref={thumbRef}
          className="rb-elastic-slider__thumb"
          style={{ left: initialStyleRef.current.thumbLeft }}
          aria-hidden="true"
        />
      </div>
    </div>
  )
}

export default RbElasticSlider
