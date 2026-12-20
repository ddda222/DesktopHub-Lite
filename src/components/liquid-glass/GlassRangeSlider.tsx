import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { GlassLayer, followGlass, type GlassOptics } from './glass-layer'

export interface GlassRangeSliderProps {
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

  // 拖动或值变更时刷新 WebGL2 玻璃折射位置；静止时 0% GPU
  useEffect(() => {
    if (!dragging || disabled) return
    const host = thumbRef.current
    if (!host) return
    host.dispatchEvent(new Event('glass-measure'))
    followGlass(host)
  }, [value, dragging, disabled])

  useEffect(() => {
    if (!dragging) return
    const host = thumbRef.current
    if (!host) return
    let rafId = 0
    const start = performance.now()
    const tick = (now: number) => {
      host.dispatchEvent(new Event('glass-measure'))
      followGlass(host)
      if (now - start < 220) {
        rafId = requestAnimationFrame(tick)
      }
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId) cancelAnimationFrame(rafId)
    }
  }, [dragging])

  const thumbOptics = useMemo<GlassOptics>(
    () => ({
      bendMode: 'bezel',
      bendDepth: 0.62,
      refraction: 1.15,
      dispersion: 0.28,
      zoom: 1.12,
      rimShine: 0.92,
      tintColor: 'rgb(255,255,255)',
      borderColor: 'rgb(255,255,255)',
      borderAlpha: 0.42,
      borderWidth: 1,
      outlineColor: 'rgb(15,23,42)',
      outlineAlpha: 0.06,
      shadow: 0.24,
      shadowSoftness: 0.85,
      shadowOffset: 0.6,
      cursorLight: true,
      dark: {
        tint: 0.06,
        tintColor: 'rgb(255,255,255)',
        borderColor: 'rgb(255,255,255)',
        borderAlpha: 0.38,
        outlineColor: 'rgb(0,0,0)',
        outlineAlpha: 0.14
      }
    }),
    []
  )

  const baseW = Math.round(22 * lensScale)
  const baseH = Math.round(14 * lensScale)
  const activeW = Math.round(42 * lensScale)
  const activeH = Math.round(25 * lensScale)

  const pct = (ratio * 100).toFixed(2)
  const thumbW = dragging ? activeW : baseW
  const thumbH = dragging ? activeH : baseH
  const halfBase = baseW / 2

  const thumbStyle: CSSProperties = {
    left: `calc(${halfBase}px + ${ratio.toFixed(4)} * (100% - ${baseW}px))`,
    width: `${thumbW}px`,
    height: `${thumbH}px`,
    marginLeft: `${-thumbW / 2}px`,
    marginTop: `${-thumbH / 2}px`
  }

  const fillStyle: CSSProperties = {
    width: `calc(${halfBase}px + ${ratio.toFixed(4)} * (100% - ${baseW}px))`,
    background: muted ? 'var(--text-3)' : 'var(--accent)'
  }

  return (
    <div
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
        data-glass-host={dragging ? '' : undefined}
        className={`glass-range-thumb${dragging ? ' is-lens' : ''}`}
        style={thumbStyle}
        aria-hidden="true"
      >
        {dragging && !disabled && (
          <GlassLayer
            material="clear"
            live={false}
            swell={false}
            pull={false}
            blur={0}
            tint={0.03}
            optics={thumbOptics}
          />
        )}
      </div>

      <input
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
