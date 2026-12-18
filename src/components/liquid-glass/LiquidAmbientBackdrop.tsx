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
 * 为设置页、弹出面板与独立窗口内的 WebGL2 GlassCard 提供柔和的珠光色彩起伏，
 * 让玻璃边缘折光与磨砂通透感自然显现，同时确保文字对比度清晰锐利。
 */
export function LiquidAmbientBackdrop({
  intensity = 'soft',
  inset = 0,
  radius = 0,
  className = '',
  style
}: LiquidAmbientBackdropProps) {
  const opacity = intensity === 'vivid' ? 0.96 : 0.82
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
            'radial-gradient(58% 48% at 12% 10%, rgba(125, 211, 252, 0.36) 0%, rgba(186, 230, 253, 0.08) 56%, transparent 100%),' +
            'radial-gradient(54% 52% at 88% 14%, rgba(196, 181, 253, 0.32) 0%, rgba(221, 214, 254, 0.08) 54%, transparent 100%),' +
            'radial-gradient(62% 54% at 48% 94%, rgba(165, 243, 252, 0.30) 0%, rgba(224, 242, 254, 0.06) 58%, transparent 100%),' +
            'radial-gradient(40% 36% at 78% 72%, rgba(251, 207, 232, 0.22) 0%, transparent 100%),' +
            'linear-gradient(155deg, rgba(246, 250, 255, 0.94) 0%, rgba(238, 244, 252, 0.90) 50%, rgba(244, 248, 255, 0.94) 100%)'
        }}
      />
    </div>
  )
}

export default LiquidAmbientBackdrop
