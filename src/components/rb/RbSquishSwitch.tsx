import { useEffect, useRef, useState, type PointerEvent } from 'react'
import {
  animate,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  useVelocity
} from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbSquishSwitchProps {
  checked: boolean
  disabled?: boolean
  label?: string
  asDecorative?: boolean
  size?: 'default' | 'sm' | 'compact'
  className?: string
  onToggle?: () => void
}

const FLOW_SPRING = { stiffness: 320, damping: 38, mass: 0.55 }
const SWELL_SPRING = { stiffness: 520, damping: 34, mass: 0.55 }
const MAX_STRETCH = 0.28
const STRETCH_SPEED = 240

/**
 * 果冻横向挤压弹射开关（motion/react 速度形变）：
 * - 严格保持既有 32×18px（default）与 28×16px（sm/compact）尺寸及 .switch.motion-switch 类名；
 * - 完整兼容 dark / acrylic / lumina / custom v3 的 --switch-* Token；
 * - 支持点击与轻拖切换。
 */
export function RbSquishSwitch({
  checked,
  disabled = false,
  label,
  asDecorative = false,
  size = 'default',
  className = '',
  onToggle
}: RbSquishSwitchProps) {
  const reduced = useRbReducedMotion()
  const isSmall = size === 'sm' || size === 'compact'
  const minX = 0
  const maxX = isSmall ? 12 : 14
  const midX = maxX / 2

  const [dragging, setDragging] = useState(false)
  const trackRef = useRef<HTMLButtonElement | null>(null)
  const gripRef = useRef<{
    id: number
    startX: number
    baseOffset: number
    moved: boolean
    onAtPress: boolean
  } | null>(null)
  const checkedRef = useRef(checked)
  checkedRef.current = checked
  const skipClickRef = useRef(false)

  const x = useMotionValue(checked ? maxX : minX)
  const velocity = useVelocity(x)
  const flow = useSpring(velocity, FLOW_SPRING)
  const swell = useSpring(1, SWELL_SPRING)
  const scaleX = useTransform([flow, swell], ([v, h]) => {
    const stretch = reduced ? 0 : Math.min(MAX_STRETCH, Math.abs(v as number) / STRETCH_SPEED)
    return (1 + stretch) * (h as number)
  })
  const scaleY = useTransform([flow, swell], ([v, h]) => {
    const stretch = reduced ? 0 : Math.min(MAX_STRETCH, Math.abs(v as number) / STRETCH_SPEED)
    return (h as number) / (1 + stretch)
  })

  useEffect(() => {
    if (dragging) return undefined
    const target = checked ? maxX : minX
    if (reduced) {
      x.jump(target)
      return undefined
    }
    const controls = animate(x, target, {
      type: 'spring',
      stiffness: 340,
      damping: 26,
      mass: 0.85,
      restDelta: 0.01,
      restSpeed: 0.05
    })
    return () => controls.stop()
  }, [checked, dragging, maxX, minX, reduced, x])

  const emitToggleIfNeeded = (next: boolean) => {
    if (next !== checkedRef.current) {
      onToggle?.()
    }
  }

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (disabled || asDecorative || e.button !== 0 || gripRef.current) return
    gripRef.current = {
      id: e.pointerId,
      startX: e.clientX,
      baseOffset: x.get(),
      moved: false,
      onAtPress: checkedRef.current
    }
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略无指针捕获环境异常 */
    }
    if (!reduced) swell.set(1.1)
    setDragging(true)
  }

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const g = gripRef.current
    if (!g || g.id !== e.pointerId) return
    const dx = e.clientX - g.startX
    if (!g.moved && Math.abs(dx) > 3) g.moved = true
    if (!g.moved) return
    const nextX = Math.max(minX, Math.min(maxX, g.baseOffset + dx))
    x.set(nextX)
  }

  const finishPointer = (e: PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const g = gripRef.current
    if (!g || g.id !== e.pointerId) return
    gripRef.current = null
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    } catch {
      /* 忽略释放异常 */
    }
    if (!cancelled) {
      if (g.moved) {
        emitToggleIfNeeded(x.get() > midX)
      } else {
        onToggle?.()
      }
      skipClickRef.current = true
      window.setTimeout(() => {
        skipClickRef.current = false
      }, 0)
    } else {
      x.set(g.onAtPress ? maxX : minX)
    }
    swell.set(1)
    setDragging(false)
  }

  const switchClass = [
    'switch',
    'motion-switch',
    'rb-squish-switch',
    `size-${size}`,
    checked ? 'is-on' : '',
    className
  ]
    .filter(Boolean)
    .join(' ')

  if (asDecorative) {
    return (
      <span
        data-dhl-part="switch"
        data-active={checked ? 'true' : 'false'}
        className={switchClass}
        aria-hidden="true"
      >
        <span className="switch-knob" />
      </span>
    )
  }

  return (
    <button
      ref={trackRef}
      data-dhl-part="switch"
      data-active={checked ? 'true' : 'false'}
      className={switchClass}
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={checked}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointer(e, false)}
      onPointerCancel={(e) => finishPointer(e, true)}
      onLostPointerCapture={(e) => finishPointer(e, true)}
      onPointerLeave={() => {
        if (!gripRef.current) swell.set(1)
      }}
      onClick={() => {
        if (skipClickRef.current) {
          skipClickRef.current = false
          return
        }
        if (!disabled) onToggle?.()
      }}
    >
      <motion.span
        className="switch-knob"
        aria-hidden="true"
        style={{ left: 2, x, scaleX, scaleY }}
      />
    </button>
  )
}

export default RbSquishSwitch
