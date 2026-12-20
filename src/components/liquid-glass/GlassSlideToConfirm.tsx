import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import Icon from '@/components/Icon'
import { GlassLayer, followGlass, type GlassOptics } from './glass-layer'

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

const THUMB_OPTICS: GlassOptics = {
  bendMode: 'bezel',
  bendDepth: 0.9,
  refraction: 1.85,
  dispersion: 0.45,
  zoom: 1.16,
  rimShine: 0.85,
  tintColor: 'rgb(255,255,255)',
  borderColor: 'rgb(255,255,255)',
  borderAlpha: 0.65,
  outlineColor: 'rgb(15,23,42)',
  outlineAlpha: 0.1,
  shadow: 0.42,
  shadowSoftness: 0.9,
  shadowOffset: 0.7,
  cursorLight: true,
  dark: {
    tint: 0.16,
    tintColor: 'rgb(255,255,255)',
    borderColor: 'rgb(255,255,255)',
    borderAlpha: 0.5,
    outlineColor: 'rgb(0,0,0)',
    outlineAlpha: 0.2
  }
}

/**
 * 液态玻璃滑动确认条（对标 onemorethink Liquid Glass GlassSlideToConfirm）：
 * - 用于不可逆危险操作（如清空全部历史记录），防止误触；
 * - 静止 0% GPU，按住拖动滑块时膨大为清透放大镜玻璃，滑过 84% 阈值即触发确认。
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
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const dragStartXRef = useRef(0)
  const maxTravelRef = useRef(1)

  const [dragging, setDragging] = useState(false)
  const [progress, setProgress] = useState(0)
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (!dragging) return
    const host = thumbRef.current
    if (!host) return
    host.dispatchEvent(new Event('glass-measure'))
    followGlass(host)
  }, [dragging, progress])

  useEffect(() => {
    if (!confirmed) return
    const timer = window.setTimeout(() => {
      setConfirmed(false)
      setProgress(0)
    }, 1400)
    return () => window.clearTimeout(timer)
  }, [confirmed])

  const triggerConfirm = () => {
    setConfirmed(true)
    setProgress(1)
    setDragging(false)
    void onConfirm()
  }

  const thumbW = dragging ? 42 : 34
  const trackPad = 3

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || confirmed) return
    const track = trackRef.current
    if (!track) return
    const width = track.getBoundingClientRect().width
    maxTravelRef.current = Math.max(1, width - thumbW - trackPad * 2)
    dragStartXRef.current = e.clientX - progress * maxTravelRef.current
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
      transform: `translate3d(${Math.round(progress * maxTravelRef.current)}px, 0, 0)`,
      transition: dragging
        ? 'width 160ms cubic-bezier(0.22, 1.15, 0.36, 1)'
        : 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), width 160ms ease'
    }),
    [thumbW, progress, dragging]
  )

  const fillStyle = useMemo<CSSProperties>(
    () => ({
      width: `${Math.max(0, Math.min(100, progress * 100)).toFixed(1)}%`
    }),
    [progress]
  )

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
      onKeyDown={(e) => {
        if (disabled || confirmed) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          triggerConfirm()
        }
      }}
    >
      <div className="glass-slide-fill" style={fillStyle} aria-hidden="true" />
      <span
        className="glass-slide-label"
        style={{ opacity: confirmed ? 1 : Math.max(0.25, 1 - progress * 1.1) }}
      >
        {confirmed ? confirmedLabel : label}
      </span>

      <div
        ref={thumbRef}
        data-glass-host={dragging ? '' : undefined}
        className={`glass-slide-thumb${dragging ? ' is-lens' : ''}`}
        style={thumbStyle}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        {dragging && !disabled && (
          <GlassLayer
            material="clear"
            live={false}
            swell={false}
            pull={false}
            blur={0}
            tint={0.1}
            optics={THUMB_OPTICS}
          />
        )}
        <span className="relative z-[1] inline-flex items-center justify-center" aria-hidden="true">
          <Icon name={confirmed ? 'check' : 'chevron-right'} size={14} stroke={2} />
        </span>
      </div>
    </div>
  )
}

export default GlassSlideToConfirm
