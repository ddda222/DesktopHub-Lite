import { useMemo } from 'react'
import type { GlassCardProps } from './glass-card'
import { GlassCard } from './glass-card'

export interface LiquidSurfaceProps extends GlassCardProps {
  /** 预设视觉强度：'shell' 窗口主壳、'card' 内容玻璃卡、'pill' 胶囊/浮条 */
  variant?: 'shell' | 'card' | 'pill'
  /** 内层扁平薄片：不启用 WebGL 折射/模糊，改用第 2/3 层白色半透明 CSS 材质（仅最外层岛体是真玻璃） */
  flat?: boolean
}

const PRESETS: Record<'shell' | 'card' | 'pill', { tint: number; blur: number; defaultRadius: string }> = {
  shell: { tint: 0.78, blur: 6, defaultRadius: 'rounded-[22px]' },
  card: { tint: 0.74, blur: 5, defaultRadius: 'rounded-card' },
  pill: { tint: 0.68, blur: 5, defaultRadius: 'rounded-full' }
}

const BASE_OPTICS: GlassCardProps['optics'] = {
  borderColor: '#ffffff',
  borderAlpha: 0.72,
  borderWidth: 1,
  outlineColor: '#0f172a',
  outlineAlpha: 0.08,
  outlineWidth: 0.5,
  saturation: 1.55
}

/**
 * DesktopHub-Lite 统一液态玻璃容器（基于官方 WebGL2 GlassCard）：
 * 为桌面浅色界面调优了通透度、边缘折光、高光边线与文字可读性。
 */
export function LiquidSurface({
  variant = 'card',
  flat = false,
  material: _material,
  tint,
  blur,
  live: _live,
  optics,
  className = '',
  children,
  ...rest
}: LiquidSurfaceProps) {
  const preset = PRESETS[variant]
  const hasRadius = /(^|\s)!?rounded-/.test(className)
  // 合并后的 optics 保持引用稳定，避免每次父级重渲染都让 GlassCard 重新计算光学参数
  const mergedOptics = useMemo(() => ({ ...BASE_OPTICS, ...optics }), [optics])
  if (flat) {
    const layerCls = variant === 'pill' ? 'lg-glass-chip' : 'lg-glass-card'
    return (
      <div
        className={`relative ${layerCls} ${hasRadius ? '' : preset.defaultRadius} ${className}`}
        {...rest}
      >
        {children}
      </div>
    )
  }
  return (
    <GlassCard
      tint={tint ?? preset.tint}
      blur={blur ?? preset.blur}
      optics={mergedOptics}
      className={`relative overflow-hidden ${hasRadius ? '' : preset.defaultRadius} ${className}`}
      {...rest}
    >
      {children}
    </GlassCard>
  )
}

export default LiquidSurface
