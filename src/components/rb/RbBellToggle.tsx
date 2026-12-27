import { useEffect, useRef } from 'react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbBellToggleProps {
  pressed: boolean
  onChange: (next: boolean) => void
  compact?: boolean
  offLabel?: string
  onLabel?: string
  count?: number
  disabled?: boolean
  title?: string
  ariaLabel: string
  className?: string
}

const SEG_EASE = 'cubic-bezier(0.77, 0, 0.175, 1)'
const WARP = 0.6

function passOffset(k: number, passes: number): number {
  return 1 - Math.pow(1 - (k + 2 / 3) / (passes + 1), WARP)
}

function buildRingKeyframes(amplitude: number, passes: number, decay: number): Keyframe[] {
  const frames: Keyframe[] = [{ transform: 'rotate(0deg)', offset: 0, easing: SEG_EASE }]
  for (let k = 0; k < passes; k++) {
    const angle = amplitude * Math.pow(1 - k / passes, decay) * (k % 2 ? 1 : -1)
    frames.push({
      transform: `rotate(${angle.toFixed(2)}deg)`,
      offset: passOffset(k, passes),
      easing: SEG_EASE
    })
  }
  frames.push({ transform: 'rotate(0deg)', offset: 1 })
  return frames
}

/**
 * 阻尼摇摆铃铛开关（WAAPI 关键帧，仅切换或角标增长时摆动一次，静息 0 动画）：
 * - compact 模式用于分流订阅行免打扰与系统勿扰按钮；
 * - 带标签模式用于通知页微信提醒切换等操作，外部占位盒保持 0px 变化。
 */
export function RbBellToggle({
  pressed,
  onChange,
  compact = true,
  offLabel,
  onLabel,
  count = 0,
  disabled = false,
  title,
  ariaLabel,
  className = ''
}: RbBellToggleProps) {
  const reduced = useRbReducedMotion()
  const glyphRef = useRef<HTMLSpanElement | null>(null)
  const waveLeftRef = useRef<SVGSVGElement | null>(null)
  const waveRightRef = useRef<SVGSVGElement | null>(null)
  const prevCountRef = useRef(count)
  const mountedRef = useRef(false)

  const swing = (amplitude = 16, passes = 4, duration = 640) => {
    if (reduced) return
    const el = glyphRef.current
    if (!el || typeof el.animate !== 'function') return
    el.getAnimations().forEach((anim) => anim.cancel())
    el.animate(buildRingKeyframes(amplitude, passes, 1), { duration, easing: 'linear' })
    const left = waveLeftRef.current
    const right = waveRightRef.current
    left?.getAnimations().forEach((anim) => anim.cancel())
    right?.getAnimations().forEach((anim) => anim.cancel())
    for (let k = 0; k < Math.min(3, passes); k++) {
      const side = k % 2 ? right : left
      if (!side || typeof side.animate !== 'function') continue
      const strength = Math.pow(1 - k / passes, 1)
      side.animate(
        [
          { opacity: 0, transform: 'scale(0.6)' },
          { opacity: 0.85 * strength, offset: 0.3 },
          { opacity: 0, transform: 'scale(1.22)' }
        ],
        { duration: 320, delay: passOffset(k, passes) * duration, easing: 'ease-out' }
      )
    }
  }

  useEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true
      return
    }
    swing(pressed ? 16 : 11, pressed ? 4 : 3, pressed ? 640 : 440)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pressed])

  useEffect(() => {
    const prev = prevCountRef.current
    prevCountRef.current = count
    if (count > prev && pressed) {
      swing(9, 3, 380)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, pressed])

  const labelText = pressed ? onLabel : offLabel

  return (
    <button
      type="button"
      disabled={disabled}
      title={title}
      aria-label={ariaLabel}
      aria-pressed={pressed}
      data-pressed={pressed ? 'true' : 'false'}
      className={`rb-bell-toggle dhl-btn-verb${pressed ? ' is-active is-on' : ''} ${className}`.trim()}
      onClick={(e) => {
        e.stopPropagation()
        if (disabled) return
        onChange(!pressed)
      }}
    >
      {!compact && <span className="rb-bell-toggle__dot" aria-hidden="true" />}
      <span className="rb-bell-toggle__icon-wrap" aria-hidden="true">
        <span ref={glyphRef} className="rb-bell-toggle__glyph">
          {compact && pressed ? (
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              <path d="M18.63 13A17.9 17.9 0 0 1 18 8" />
              <path d="M6.26 6.26A5.86 5.86 0 0 0 6 8c0 7-3 9-3 9h14" />
              <path d="M18 8a6 6 0 0 0-9.33-5" />
              <path d="M2 2l20 20" />
            </svg>
          ) : (
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.85}
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
              <path d="M13.73 21a2 2 0 0 1-3.46 0" />
            </svg>
          )}
        </span>
        <svg ref={waveLeftRef} className="rb-bell-toggle__wave rb-bell-toggle__wave--left" viewBox="0 0 14 14">
          <path d="M14 8a6 6 0 0 0-6 6" />
        </svg>
        <svg ref={waveRightRef} className="rb-bell-toggle__wave rb-bell-toggle__wave--right" viewBox="0 0 14 14">
          <path d="M0 8a6 6 0 0 1 6 6" />
        </svg>
        {count > 0 && (
          <span className="rb-bell-toggle__badge">{count > 9 ? '9+' : count}</span>
        )}
      </span>
      {!compact && (offLabel || onLabel) ? (
        <span className="rb-bell-toggle__label-slot">
          {offLabel ? (
            <span className="rb-bell-toggle__label-sizer" aria-hidden="true">
              {offLabel}
            </span>
          ) : null}
          {onLabel ? (
            <span className="rb-bell-toggle__label-sizer" aria-hidden="true">
              {onLabel}
            </span>
          ) : null}
          {labelText ? <span className="rb-bell-toggle__label-live">{labelText}</span> : null}
        </span>
      ) : null}
    </button>
  )
}

export default RbBellToggle
