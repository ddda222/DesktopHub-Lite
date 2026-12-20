import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import Icon from '@/components/Icon'

export interface GlassSlideToConfirmProps {
  /** 轨道提示文案 */
  label: string
  /** 确认后的短暂提示文案 */
  confirmedLabel?: string
  /** 语义色调 */
  tone?: 'danger' | 'accent'
  /** 是否禁用 */
  disabled?: boolean
  /** 紧凑宽度或自定义类名 */
  className?: string
  /** 滑动到达终点后触发 */
  onConfirm: () => void | Promise<void>
}

const REST_THUMB_W = 34
const DRAG_THUMB_W = 42
const TRACK_PAD = 3

/**
 * 滑动确认条（纯 CSS 材质）：
 * - 用于不可逆危险操作（如清空全部历史记录），防止误触；
 * - 拖拽超过 84% 阈值即触发确认；键盘聚焦需按两次（或右方向键推至阈值）防误删。
 */
export function GlassSlideToConfirm({
  label,
  confirmedLabel = '已确认',
  tone = 'danger',
  disabled = false,
  className,
  onConfirm
}: GlassSlideToConfirmProps) {
  const trackRef = useRef<HTMLDivElement | null>(null)
  const dragStartXRef = useRef(0)
  const maxTravelRef = useRef(1)
  const armedTimerRef = useRef<number | null>(null)

  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState(0)
  const [confirmed, setConfirmed] = useState(false)
  const [keyboardArmed, setKeyboardArmed] = useState(false)
  const [measuredTravel, setMeasuredTravel] = useState(1)

  const measureTravel = useCallback((): number => {
    const track = trackRef.current
    if (!track) return maxTravelRef.current
    const width = track.getBoundingClientRect().width
    // 始终按拖动期最大滑块宽度预留行程，避免终点右侧溢出 8px。
    const travel = Math.max(1, width - DRAG_THUMB_W - TRACK_PAD * 2)
    maxTravelRef.current = travel
    setMeasuredTravel(travel)
    return travel
  }, [])

  useEffect(() => {
    if (!confirmed) return
    const timer = window.setTimeout(() => {
      setConfirmed(false)
      setProgress(0)
    }, 1400)
    return () => window.clearTimeout(timer)
  }, [confirmed])

  useEffect(() => {
    return () => {
      if (armedTimerRef.current !== null) window.clearTimeout(armedTimerRef.current)
    }
  }, [])

  const clearKeyboardArm = useCallback(() => {
    if (armedTimerRef.current !== null) {
      window.clearTimeout(armedTimerRef.current)
      armedTimerRef.current = null
    }
    setKeyboardArmed(false)
  }, [])

  const triggerConfirm = () => {
    clearKeyboardArm()
    measureTravel()
    setConfirmed(true)
    setProgress(1)
    setDragging(false)
    void onConfirm()
  }

  const thumbW = dragging ? DRAG_THUMB_W : REST_THUMB_W

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || confirmed) return
    clearKeyboardArm()
    const travel = measureTravel()
    dragStartXRef.current = e.clientX - progress * travel
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const dx = e.clientX - dragStartXRef.current
    const next = Math.min(1, Math.max(0, dx / maxTravelRef.current))
    setProgress(next)
  }

  const handlePointerUp = () => {
    if (!dragging) return
    if (progress >= 0.84) {
      triggerConfirm()
    } else {
      setDragging(false)
      setProgress(0)
    }
  }

  const thumbStyle = useMemo<CSSProperties>(
    () => ({
      width: `${thumbW}px`,
      transform: `translate3d(${Math.round(progress * measuredTravel)}px, 0, 0)`,
      transition: dragging
        ? 'width 160ms cubic-bezier(0.22, 1.15, 0.36, 1)'
        : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), width 160ms ease'
    }),
    [thumbW, progress, measuredTravel, dragging]
  )

  const fillStyle = useMemo<CSSProperties>(
    () => ({
      width: `${Math.max(0, Math.min(100, progress * 100)).toFixed(1)}%`
    }),
    [progress]
  )

  const displayLabel = confirmed
    ? confirmedLabel
    : keyboardArmed
      ? '再次按 Enter / 空格确认'
      : label

  return (
    <div
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(progress * 100)}
      aria-disabled={disabled}
      className={`glass-slide-confirm tone-${tone}${dragging ? ' is-dragging' : ''}${
        confirmed ? ' is-confirmed' : ''
      }${disabled ? ' is-disabled' : ''}${className ? ` ${className}` : ''}`}
      onBlur={() => {
        clearKeyboardArm()
        if (!confirmed && !dragging) setProgress(0)
      }}
      onKeyDown={(e) => {
        if (disabled || confirmed) return
        if (e.key === 'Escape' && (keyboardArmed || progress > 0)) {
          e.preventDefault()
          clearKeyboardArm()
          setProgress(0)
          return
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault()
          measureTravel()
          const next = Math.min(1, progress + 0.25)
          if (next >= 0.84) triggerConfirm()
          else setProgress(next)
          return
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault()
          clearKeyboardArm()
          setProgress((prev) => Math.max(0, prev - 0.25))
          return
        }
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          if (keyboardArmed) {
            triggerConfirm()
          } else {
            measureTravel()
            setKeyboardArmed(true)
            setProgress(0.45)
            if (armedTimerRef.current !== null) window.clearTimeout(armedTimerRef.current)
            armedTimerRef.current = window.setTimeout(() => {
              setKeyboardArmed(false)
              setProgress(0)
              armedTimerRef.current = null
            }, 3000)
          }
        }
      }}
    >
      <div className="glass-slide-fill" style={fillStyle} aria-hidden="true" />
      <span
        className="glass-slide-label"
        style={{ opacity: confirmed ? 1 : Math.max(0.25, 1 - progress * 1.1) }}
      >
        {displayLabel}
      </span>

      <div
        className="glass-slide-thumb"
        style={thumbStyle}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <span className="relative z-[1] inline-flex items-center justify-center" aria-hidden="true">
          <Icon name={confirmed ? 'check' : 'chevron-right'} size={14} stroke={2} />
        </span>
      </div>
    </div>
  )
}

export default GlassSlideToConfirm
