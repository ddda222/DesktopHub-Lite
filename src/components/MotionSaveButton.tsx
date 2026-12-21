import { useEffect, useMemo, useRef, type MouseEvent } from 'react'
import GsapPresence from '@/components/GsapPresence'
import { gsap, useGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useActiveMotionPreset, useReducedMotion } from '@/store'

export interface MotionSaveButtonProps {
  label: string
  busy?: boolean
  done?: boolean
  disabled?: boolean
  variant?: 'primary' | 'accent' | 'default'
  insideIsland?: boolean
  className?: string
  onClick?: (event: MouseEvent<HTMLButtonElement>) => void
}

export function MotionSaveButton({
  label,
  busy = false,
  done = false,
  disabled = false,
  variant = 'primary',
  className,
  onClick
}: MotionSaveButtonProps) {
  const reduced = useReducedMotion()
  const motionPreset = useActiveMotionPreset()
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const checkPathRef = useRef<SVGPathElement | null>(null)

  const modeKey: 'busy' | 'done' | 'idle' = busy ? 'busy' : done ? 'done' : 'idle'

  const pressPose = useMemo(() => {
    if (disabled || reduced) return undefined
    return motionPreset.buttonTap
  }, [disabled, reduced, motionPreset])

  useGsapPress(btnRef, pressPose)

  useEffect(() => {
    if (modeKey !== 'done') return
    const pathEl = checkPathRef.current
    if (!pathEl) return
    if (reduced) {
      gsap.set(pathEl, { drawSVG: '0% 100%' })
    } else {
      gsap.fromTo(
        pathEl,
        { drawSVG: '0% 0%' },
        { drawSVG: '0% 100%', duration: 0.24, ease: 'power3.out' }
      )
    }
  }, [modeKey, reduced])

  const stateTransition = reduced ? INSTANT_TRANSITION : motionPreset.popTransition

  const stateInitial = useMemo(() => {
    if (reduced) return false as const
    if (modeKey === 'busy') return { opacity: 0, scale: 0.88 }
    if (modeKey === 'done') return { opacity: 0, scale: 0.88 }
    return { opacity: 0, y: 4 }
  }, [reduced, modeKey])

  const stateExit = useMemo(() => {
    if (reduced) return { opacity: 0 }
    if (modeKey === 'busy') return { opacity: 0, scale: 0.88 }
    if (modeKey === 'done') return { opacity: 0, scale: 0.88 }
    return { opacity: 0, y: -4 }
  }, [reduced, modeKey])

  const btnClass = [
    'btn',
    'btn-motion-stateful',
    variant === 'primary' ? 'btn-primary' : '',
    variant === 'accent' ? 'btn-accent' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      ref={btnRef}
      type="button"
      className={btnClass}
      disabled={disabled}
      aria-label={label}
      aria-busy={busy || undefined}
      onClick={onClick}
    >
      {/* 用隐藏的基准标签撑住按钮真实宽度，状态切换不抖动 */}
      <span className="btn-label-sizer" aria-hidden="true">
        {label}
      </span>
      <GsapPresence
        mode="out-in"
        presentKey={modeKey}
        initial={stateInitial}
        exit={stateExit}
        transition={modeKey === 'done' ? stateTransition : { duration: 0.12, ease: 'power2.out' }}
      >
        {modeKey === 'busy' ? (
          <span key="busy" className="btn-state-layer" aria-hidden="true">
            <span className="btn-spinner" />
          </span>
        ) : modeKey === 'done' ? (
          <span key="done" className="btn-state-layer btn-check" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path ref={checkPathRef} d="M5 12.5 L10 17.5 L19.5 7" />
            </svg>
          </span>
        ) : (
          <span key="idle" className="btn-state-layer">
            {label}
          </span>
        )}
      </GsapPresence>
    </button>
  )
}

export default MotionSaveButton
