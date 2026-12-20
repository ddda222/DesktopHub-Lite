import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Flip, animateFlipFromState, gsap, useGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useActiveMotionPreset, useReducedMotion } from '@/store'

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
  const motionPreset = useActiveMotionPreset()
  const knobRef = useRef<HTMLSpanElement | null>(null)
  const flipStateRef = useRef<Flip.FlipState | null>(null)
  const prevCheckedRef = useRef(checked)
  const prevOffsetLeftRef = useRef<number | null>(null)
  const [gliding, setGliding] = useState(false)

  const knobTransition = reduced ? INSTANT_TRANSITION : motionPreset.switchKnob

  const pressPose = useMemo(() => {
    if (disabled || reduced || asDecorative) return undefined
    return motionPreset.switchPressScale
  }, [disabled, reduced, asDecorative, motionPreset])

  useGsapPress(knobRef, pressPose)

  useLayoutEffect(() => {
    const el = knobRef.current
    if (!el) return

    if (prevCheckedRef.current !== checked && !reduced) {
      if (!asDecorative) {
        setGliding(true)
      }
      if (flipStateRef.current) {
        animateFlipFromState(flipStateRef.current, el, knobTransition)
        flipStateRef.current = null
      } else if (prevOffsetLeftRef.current !== null) {
        const dx = prevOffsetLeftRef.current - el.offsetLeft
        if (Math.abs(dx) > 0.5) {
          gsap.fromTo(
            el,
            { x: dx },
            {
              x: 0,
              duration: Math.max(0.001, knobTransition.duration),
              ease: knobTransition.ease,
              clearProps: 'transform'
            }
          )
        }
      }
    }

    prevCheckedRef.current = checked
    prevOffsetLeftRef.current = el.offsetLeft
  }, [checked, reduced, asDecorative, knobTransition])

  // 切换滑行状态复位，避免连续点击残留
  useEffect(() => {
    if (!gliding) return
    const timer = window.setTimeout(() => setGliding(false), 240)
    return () => window.clearTimeout(timer)
  }, [gliding, checked])

  function handleClick(): void {
    if (disabled) return
    if (knobRef.current && !reduced) {
      flipStateRef.current = Flip.getState(knobRef.current)
    }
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
