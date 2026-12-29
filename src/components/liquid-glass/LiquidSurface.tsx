import type { HTMLAttributes, ReactNode } from 'react'
import type { GlassMaterial, GlassOptics } from './glass-layer'

export interface LiquidSurfaceProps extends HTMLAttributes<HTMLDivElement> {
  /** 预设视觉强度：'shell' 窗口主壳、'card' 内容卡片、'pill' 胶囊/浮条 */
  variant?: 'shell' | 'card' | 'pill'
  /** 保留兼容属性（现统一使用纯 CSS 材质，不再启用 WebGL2） */
  flat?: boolean
  material?: GlassMaterial
  tint?: number
  blur?: number
  live?: boolean
  optics?: GlassOptics
  children?: ReactNode
}

const DEFAULT_RADIUS: Record<'shell' | 'card' | 'pill', string> = {
  shell: 'rounded-shell',
  card: 'rounded-card',
  pill: 'rounded-full',
}

/** 统一表面容器：纯 CSS 极简石墨材质，零 WebGL2 开销。 */
export function LiquidSurface({
  variant = 'card',
  flat: _flat,
  material: _material,
  tint: _tint,
  blur: _blur,
  live: _live,
  optics: _optics,
  className = '',
  children,
  ...rest
}: LiquidSurfaceProps) {
  const hasRadius = /(^|\s)!?rounded-/.test(className)
  const layerCls = variant === 'pill' ? 'lg-glass-chip' : 'lg-glass-card'
  const defaultPart = variant === 'card' ? 'card' : variant === 'pill' ? 'chip' : undefined
  return (
    <div
      data-surface-variant={variant}
      data-dhl-part={defaultPart}
      className={`liquid-surface relative ${layerCls} ${hasRadius ? '' : DEFAULT_RADIUS[variant]} ${className}`}
      {...rest}
    >
      {children}
    </div>
  )
}

export default LiquidSurface
