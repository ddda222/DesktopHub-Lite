import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import {
  createAppleSpring,
  impulseAppleSpring,
  retuneAppleSpring,
  stepAppleSpring
} from '@/lib/appleSpring'
import { useReducedMotion } from '@/store'

export interface MotionSwitchProps {
  checked: boolean
  disabled?: boolean
  label?: string
  asDecorative?: boolean
  size?: 'default' | 'sm' | 'compact'
  className?: string
  onToggle?: () => void
}

export function MotionSwitch({
  checked,
  disabled = false,
  label,
  asDecorative = false,
  size = 'default',
  className,
  onToggle
}: MotionSwitchProps) {
  const reduced = useReducedMotion()
  const knobRef = useRef<HTMLSpanElement | null>(null)
  const prevCheckedRef = useRef(checked)
  const prevOffsetLeftRef = useRef<number | null>(null)
  const pressedRef = useRef(false)
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const disposedRef = useRef(false)

  const spXRef = useRef(createAppleSpring(0, 0.3, 0.22))
  const spStretchRef = useRef(createAppleSpring(1, 0.22, 0.12))

  const stepLoop = useCallback((now: number) => {
    rafRef.current = 0
    if (disposedRef.current) return
    const el = knobRef.current
    if (!el) return

    const dt = lastTsRef.current > 0 ? Math.min(0.032, Math.max(0.001, (now - lastTsRef.current) / 1000)) : 1 / 60
    lastTsRef.current = now

    const mX = stepAppleSpring(spXRef.current, dt, { positionEpsilon: 0.04, velocityEpsilon: 0.06 })
    const mS = stepAppleSpring(spStretchRef.current, dt, { positionEpsilon: 0.002, velocityEpsilon: 0.004 })

    const x = spXRef.current.x
    const sx = spStretchRef.current.x
    if (!mX && !mS && !pressedRef.current && Math.abs(x) < 0.04 && Math.abs(sx - 1) < 0.002) {
      el.style.transform = ''
      el.style.transformOrigin = ''
      lastTsRef.current = 0
      return
    }

    el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scaleX(${sx.toFixed(4)})`
    if (mX || mS) {
      rafRef.current = window.requestAnimationFrame(stepLoop)
    } else {
      lastTsRef.current = 0
    }
  }, [])

  const ensureLoop = useCallback(() => {
    if (disposedRef.current || rafRef.current || typeof window === 'undefined') return
    lastTsRef.current = performance.now()
    rafRef.current = window.requestAnimationFrame(stepLoop)
  }, [stepLoop])

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [])

  useLayoutEffect(() => {
    const el = knobRef.current
    if (!el) return

    if (prevCheckedRef.current !== checked && !reduced && prevOffsetLeftRef.current !== null) {
      const dx = prevOffsetLeftRef.current - el.offsetLeft
      if (Math.abs(dx) > 0.5) {
        spXRef.current.x += dx
        spXRef.current.target = 0
        retuneAppleSpring(spXRef.current, 0.3, 0.22)
        impulseAppleSpring(spXRef.current, dx > 0 ? -72 : 72)
        spStretchRef.current.target = 1
        retuneAppleSpring(spStretchRef.current, 0.24, 0.14)
        el.style.transformOrigin = checked ? '100% 50%' : '0% 50%'
        ensureLoop()
      }
    }

    prevCheckedRef.current = checked
    prevOffsetLeftRef.current = el.offsetLeft
  }, [checked, reduced, ensureLoop])

  function handlePointerDown(): void {
    if (disabled || reduced || asDecorative) return
    pressedRef.current = true
    const el = knobRef.current
    if (el) {
      el.style.transformOrigin = checked ? '100% 50%' : '0% 50%'
    }
    retuneAppleSpring(spStretchRef.current, 0.2, 0.08)
    spStretchRef.current.target = 1.18
    ensureLoop()
  }

  function handlePointerRelease(): void {
    if (!pressedRef.current) return
    pressedRef.current = false
    retuneAppleSpring(spStretchRef.current, 0.24, 0.14)
    spStretchRef.current.target = 1
    ensureLoop()
  }

  function handleClick(): void {
    if (disabled) return
    onToggle?.()
  }

  const switchClass = [
    'switch',
    'motion-switch',
    `size-${size}`,
    checked ? 'is-on' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  if (asDecorative) {
    return (
      <span className={switchClass} aria-hidden="true">
        <span ref={knobRef} className="switch-knob" />
      </span>
    )
  }

  return (
    <button
      className={switchClass}
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerRelease}
      onPointerLeave={handlePointerRelease}
      onPointerCancel={handlePointerRelease}
      onClick={handleClick}
    >
      <span
        ref={knobRef}
        className="switch-knob"
        aria-hidden="true"
      />
    </button>
  )
}

export default MotionSwitch
