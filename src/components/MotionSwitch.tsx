import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GlassLayer, followGlass, type GlassOptics } from '@/components/liquid-glass/glass-layer'
import { Flip, animateFlipFromState, gsap, useGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useActiveMotionPreset, useHubStore } from '@/store'

export interface MotionSwitchProps {
  checked: boolean
  disabled?: boolean
  label?: string
  asDecorative?: boolean
  size?: 'default' | 'sm' | 'compact'
  className?: string
  onToggle?: () => void
}

const SWITCH_GLASS_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.92,
  refraction: 1.9,
  dispersion: 0.46,
  zoom: 1.18,
  rimShine: 0.85,
  tintColor: 'rgb(255,255,255)',
  borderColor: 'rgb(255,255,255)',
  borderAlpha: 0.68,
  outlineColor: 'rgb(15,23,42)',
  outlineAlpha: 0.1,
  shadow: 0.36,
  shadowSoftness: 0.85,
  shadowOffset: 0.6,
  cursorLight: false,
  dark: {
    tint: 0.16,
    tintColor: 'rgb(255,255,255)',
    borderColor: 'rgb(255,255,255)',
    borderAlpha: 0.52,
    outlineColor: 'rgb(0,0,0)',
    outlineAlpha: 0.18
  }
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
  const reduced = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()
  const knobRef = useRef<HTMLSpanElement | null>(null)
  const flipStateRef = useRef<Flip.FlipState | null>(null)
  const prevCheckedRef = useRef(checked)
  const prevOffsetLeftRef = useRef<number | null>(null)
  const [pressed, setPressed] = useState(false)
  const [gliding, setGliding] = useState(false)

  const knobTransition = reduced ? INSTANT_TRANSITION : motionPreset.switchKnob

  const pressPose = useMemo(() => {
    if (disabled || reduced || asDecorative) return undefined
    return motionPreset.switchPressScale
  }, [disabled, reduced, asDecorative, motionPreset])

  useGsapPress(knobRef, pressPose)

  const glassActive = !asDecorative && !disabled && !reduced && (pressed || gliding)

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

  // 切换滑行期间保持 240ms 清透折射玻璃状态并逐帧追踪，静止后完全卸载（0% GPU）
  useEffect(() => {
    if (!gliding) return
    const timer = window.setTimeout(() => setGliding(false), 240)
    return () => window.clearTimeout(timer)
  }, [gliding])

  useEffect(() => {
    if (!glassActive) return
    const host = knobRef.current
    if (!host) return
    let rafId = 0
    const start = performance.now()
    const tick = (now: number) => {
      host.dispatchEvent(new Event('glass-measure'))
      followGlass(host)
      if (now - start < 260) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [glassActive, checked])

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
    glassActive ? 'is-glass-active' : '',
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
      onPointerDown={() => {
        if (!disabled && !reduced) setPressed(true)
      }}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      onBlur={() => setPressed(false)}
      onClick={handleClick}
    >
      <span
        ref={knobRef}
        data-glass-host={glassActive ? '' : undefined}
        className={`switch-knob${glassActive ? ' is-glass-knob' : ''}`}
        aria-hidden="true"
      >
        {glassActive && (
          <GlassLayer
            material="clear"
            live={false}
            swell={false}
            pull={false}
            blur={0}
            tint={0.1}
            optics={SWITCH_GLASS_OPTICS}
          />
        )}
      </span>
    </button>
  )
}

export default MotionSwitch
