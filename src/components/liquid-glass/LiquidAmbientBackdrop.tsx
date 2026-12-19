import type { CSSProperties } from 'react'

export interface LiquidAmbientBackdropProps {
  /** Subtle ambient intensity: 'soft' for settings/popups, 'vivid' for media/preview/sticky */
  intensity?: 'soft' | 'vivid'
  /** 与内层玻璃面板对齐的内缩（px）：窗口自带透明留白时只铺在面板范围内，保留圆角外的透明 */
  inset?: number
  /** 与内层玻璃面板一致的圆角（px） */
  radius?: number
  className?: string
  style?: CSSProperties
}

/**
 * 窗口底层液态柔光氛围层：
 * 为设置页、弹出面板与独立窗口内的 WebGL2 GlassCard 提供柔和的暖白/暖灰低对比光斑，
 * 让玻璃边缘折光与磨砂通透感自然显现，同时确保文字对比度清晰锐利。
 */
export function LiquidAmbientBackdrop({
  intensity = 'soft',
  inset = 0,
  radius = 0,
  className = '',
  style
}: LiquidAmbientBackdropProps) {
  const opacity = intensity === 'vivid' ? 0.7 : 0.6
  return (
    <div
      aria-hidden="true"
      className={`pointer-events-none fixed inset-0 overflow-hidden select-none ${className}`}
      style={{
        zIndex: 0,
        opacity,
        ...(inset > 0 ? { inset: `${inset}px` } : null),
        ...(radius > 0 ? { borderRadius: `${radius}px` } : null),
        ...style
      }}
    >
      <div
        className="absolute inset-0"
        style={{
          background:
            'radial-gradient(60% 50% at 15% 8%, rgba(255, 255, 255, 0.55) 0%, transparent 100%),' +
            'radial-gradient(55% 50% at 85% 12%, rgba(244, 241, 235, 0.45) 0%, transparent 100%),' +
            'radial-gradient(60% 52% at 48% 94%, rgba(236, 232, 224, 0.38) 0%, transparent 100%),' +
            'radial-gradient(40% 36% at 78% 72%, rgba(255, 255, 255, 0.30) 0%, transparent 100%),' +
            'linear-gradient(160deg, rgba(250, 249, 246, 0.94) 0%, rgba(242, 240, 235, 0.92) 50%, rgba(247, 246, 242, 0.94) 100%)'
        }}
      />
    </div>
  )
}

export default LiquidAmbientBackdrop
