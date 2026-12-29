import { useMemo, useRef, useState, type CSSProperties } from 'react'

export interface GlassRangeSliderProps {
  id?: string
  value: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  muted?: boolean
  /** 紧凑容器缩放系数（默认 0.82，适合灵动岛混音台） */
  lensScale?: number
  ariaLabel?: string
  ariaValuetext?: string
  className?: string
  onChange: (value: number) => void
  onCommit?: (value: number) => void
}

const COMMIT_KEYS = new Set([
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

/**
 * 液态玻璃音量/数值滑块（对标 onemorethink Liquid Glass RangeSlider）：
 * - 静止时为精致白釉胶囊滑块（0% GPU），两端精准齐平轨道；
 * - 按住拖动时滑块膨大为清澈通透的放大镜玻璃液滴，能清晰看到下方进度条透过玻璃折射放大；
 * - 底层保留原生 <input type="range">，完整支持键盘操作与无障碍读屏。
 */
export function GlassRangeSlider({
  id,
  value,
  min = 0,
  max = 100,
  step = 1,
  disabled = false,
  muted = false,
  lensScale = 0.82,
  ariaLabel,
  ariaValuetext,
  className,
  onChange,
  onCommit
}: GlassRangeSliderProps) {
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const [dragging, setDragging] = useState(false)
  const [hovered, setHovered] = useState(false)

  const ratio = useMemo(() => {
    const span = max - min
    if (span <= 0) return 0
    return Math.min(1, Math.max(0, (value - min) / span))
  }, [value, min, max])

  const baseW = Math.round(22 * lensScale)
  const baseH = Math.round(14 * lensScale)

  const pct = (ratio * 100).toFixed(2)
  const halfBase = baseW / 2

  const thumbStyle: CSSProperties = {
    left: `calc(${halfBase}px + ${ratio.toFixed(4)} * (100% - ${baseW}px))`,
    width: `${baseW}px`,
    height: `${baseH}px`,
    transform: `translate3d(-50%, -50%, 0) scale(${dragging && !disabled ? 1.24 : 1})`
  }

  const fillStyle: CSSProperties = {
    transform: `scaleX(${ratio.toFixed(4)})`,
    background: muted ? 'var(--text-3)' : 'var(--volume-fill, var(--accent))'
  }

  return (
    <div
      data-dhl-part="slider"
      className={`glass-range-slider${dragging ? ' is-dragging' : ''}${hovered ? ' is-hovered' : ''}${
        disabled ? ' is-disabled' : ''
      }${className ? ` ${className}` : ''}`}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div className="glass-range-track" aria-hidden="true">
        <div className="glass-range-fill" style={fillStyle} />
      </div>

      <div
        ref={thumbRef}
        className={`glass-range-thumb${dragging ? ' is-lens' : ''}`}
        style={thumbStyle}
        aria-hidden="true"
      />

      <input
        id={id}
        className="glass-range-input"
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-valuetext={ariaValuetext}
        data-pct={pct}
        onPointerDown={() => {
          if (!disabled) setDragging(true)
        }}
        onPointerUp={(e) => {
          setDragging(false)
          onCommit?.(Number((e.target as HTMLInputElement).value))
        }}
        onPointerCancel={() => setDragging(false)}
        onBlur={() => setDragging(false)}
        onChange={(e) => onChange(Number(e.target.value))}
        onKeyUp={(e) => {
          if (COMMIT_KEYS.has(e.key)) {
            onCommit?.(Number((e.target as HTMLInputElement).value))
          }
        }}
      />
    </div>
  )
}

export default GlassRangeSlider
