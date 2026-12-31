import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from 'react'
import { isRbReducedMotionNow } from './reducedMotion'
import { holdCompleteDelayMs, planHoldDrive } from './rbHoldTiming'

export interface RbHoldButtonProps {
  children: ReactNode
  doneLabel?: string
  holdDurationMs?: number
  variant?: 'danger' | 'verb-danger'
  size?: 'sm' | 'md'
  iconOnly?: boolean
  disabled?: boolean
  stopPropagation?: boolean
  ariaLabel?: string
  title?: string
  className?: string
  onHold: () => void
}

const HIT_PAD = 10
const LINEAR = (t: number) => t
const EASE_OUT = (t: number) => 1 - Math.pow(1 - t, 3)

/**
 * 长按蓄力防误触按钮（纯 React + CSS + 按需 rAF，静息 0 rAF）：
 * - 默认按住 700ms 蓄力填满后触发 onHold，中途松手/移出/Esc/失焦平滑回退；
 * - 闲置文案与完成文案同格重叠，保持外盒尺寸 0px 变化。
 */
export function RbHoldButton({
  children,
  doneLabel = '已清空',
  holdDurationMs = 700,
  variant = 'verb-danger',
  size = 'sm',
  iconOnly = false,
  disabled = false,
  stopPropagation = false,
  ariaLabel,
  title,
  className = '',
  onHold
}: RbHoldButtonProps) {
  const [phase, setPhase] = useState<'idle' | 'holding' | 'done'>('idle')
  const phaseRef = useRef<'idle' | 'holding' | 'done'>('idle')
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const gestureRef = useRef<{ pointerId: number | null; start: number; rect: DOMRect | null; input: 'pointer' | 'key' | null }>({
    pointerId: null,
    start: 0,
    rect: null,
    input: null
  })
  const motionRef = useRef({ raf: 0, p: 0, from: 0, to: 0, start: 0 })
  const timersRef = useRef({ complete: 0, reset: 0 })
  const onHoldRef = useRef(onHold)
  onHoldRef.current = onHold
  const hintId = useId()

  const setPhaseSync = (next: 'idle' | 'holding' | 'done') => {
    phaseRef.current = next
    setPhase(next)
  }

  const clearTimers = () => {
    window.clearTimeout(timersRef.current.complete)
    window.clearTimeout(timersRef.current.reset)
  }

  const drive = (to: number, duration: number, ease: (t: number) => number, finish?: () => void) => {
    const m = motionRef.current
    if (m.raf) {
      cancelAnimationFrame(m.raf)
      m.raf = 0
    }
    const plan = planHoldDrive(isRbReducedMotionNow(), m.p, to)
    if (plan === 'defer') return
    if (plan === 'instant') {
      m.p = to
      btnRef.current?.style.setProperty('--rb-hb-p', to.toFixed(4))
      finish?.()
      return
    }
    m.from = m.p
    m.to = to
    m.start = performance.now()
    const step = (now: number) => {
      const t = duration > 0 ? Math.min(1, (now - m.start) / duration) : 1
      m.p = m.from + (m.to - m.from) * ease(t)
      btnRef.current?.style.setProperty('--rb-hb-p', m.p.toFixed(4))
      if (t < 1) {
        m.raf = requestAnimationFrame(step)
        return
      }
      m.raf = 0
      finish?.()
    }
    m.raf = requestAnimationFrame(step)
  }

  const complete = () => {
    if (phaseRef.current !== 'holding') return
    clearTimers()
    gestureRef.current.pointerId = null
    setPhaseSync('done')
    btnRef.current?.style.setProperty('--rb-hb-p', '1')
    onHoldRef.current()
    timersRef.current.reset = window.setTimeout(() => {
      setPhaseSync('idle')
      drive(0, 180, EASE_OUT)
    }, 900)
  }

  const begin = (kind: 'pointer' | 'key') => {
    if (disabled || phaseRef.current !== 'idle') return false
    const btn = btnRef.current
    if (!btn) return false
    gestureRef.current.start = performance.now()
    gestureRef.current.rect = btn.getBoundingClientRect()
    gestureRef.current.input = kind
    setPhaseSync('holding')
    drive(1, holdDurationMs, LINEAR, complete)
    timersRef.current.complete = window.setTimeout(complete, holdCompleteDelayMs(isRbReducedMotionNow(), holdDurationMs))
    return true
  }

  const cancelHold = () => {
    if (phaseRef.current !== 'holding') return
    clearTimers()
    gestureRef.current.pointerId = null
    gestureRef.current.input = null
    setPhaseSync('idle')
    drive(0, 180, EASE_OUT)
  }

  useEffect(() => {
    if (disabled) cancelHold()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled])

  useEffect(() => {
    if (phase !== 'holding') return undefined
    const onBlur = () => cancelHold()
    const onVis = () => {
      if (document.hidden) cancelHold()
    }
    window.addEventListener('blur', onBlur)
    document.addEventListener('visibilitychange', onVis)
    return () => {
      window.removeEventListener('blur', onBlur)
      document.removeEventListener('visibilitychange', onVis)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase])

  useEffect(() => {
    const t = timersRef.current
    const m = motionRef.current
    return () => {
      window.clearTimeout(t.complete)
      window.clearTimeout(t.reset)
      if (m.raf) cancelAnimationFrame(m.raf)
    }
  }, [])

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (stopPropagation) e.stopPropagation()
    if (e.button !== 0 || !e.isPrimary || gestureRef.current.pointerId !== null) return
    if (!begin('pointer')) return
    gestureRef.current.pointerId = e.pointerId
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略捕获异常 */
    }
  }

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerId !== gestureRef.current.pointerId) return
    const r = gestureRef.current.rect
    if (!r) return
    const out =
      e.clientX < r.left - HIT_PAD ||
      e.clientX > r.right + HIT_PAD ||
      e.clientY < r.top - HIT_PAD ||
      e.clientY > r.bottom + HIT_PAD
    if (out) cancelHold()
  }

  const endPointer = (e: PointerEvent<HTMLButtonElement>) => {
    if (stopPropagation) e.stopPropagation()
    if (e.pointerId !== gestureRef.current.pointerId) return
    gestureRef.current.pointerId = null
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      /* 忽略释放异常 */
    }
    cancelHold()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'Escape') {
      cancelHold()
      return
    }
    if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault()
      if (!e.repeat) begin('key')
    }
  }

  const handleKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if ((e.key === ' ' || e.key === 'Enter') && gestureRef.current.input === 'key') {
      e.preventDefault()
      cancelHold()
    }
  }

  const baseClass =
    variant === 'danger'
      ? `dhl-btn dhl-btn-danger dhl-btn-${size}${iconOnly ? ' dhl-btn-icon' : ''}`
      : `dhl-btn-verb is-danger${size === 'md' ? ' dhl-btn-verb-md' : ''} px-1.5`

  const content = (
    <span className="rb-hold-btn__label">
      <span className="rb-hold-btn__text rb-hold-btn__idle" aria-hidden={phase === 'done'}>
        {children}
      </span>
      <span className="rb-hold-btn__text rb-hold-btn__done" aria-hidden={phase !== 'done'}>
        {doneLabel}
      </span>
    </span>
  )

  return (
    <button
      ref={btnRef}
      type="button"
      disabled={disabled}
      title={title ?? `按住 ${(holdDurationMs / 1000).toFixed(1)} 秒确认`}
      aria-label={ariaLabel}
      aria-describedby={hintId}
      data-phase={phase}
      className={`rb-hold-btn ${baseClass} ${className}`.trim()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onLostPointerCapture={endPointer}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') cancelHold()
      }}
      onBlur={cancelHold}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onClick={(e) => {
        if (stopPropagation) e.stopPropagation()
      }}
    >
      {content}
      <span className="rb-hold-btn__fill" aria-hidden="true">
        <span className="rb-hold-btn__fill-label">{content}</span>
      </span>
      <span id={hintId} className="rb-hold-btn__sr">
        长按 {(holdDurationMs / 1000).toFixed(1)} 秒确认
      </span>
    </button>
  )
}

export default RbHoldButton
