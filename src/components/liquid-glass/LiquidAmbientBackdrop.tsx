import type { CSSProperties } from 'react'

export interface LiquidAmbientBackdropProps {
  variant?: 'settings' | 'panel' | 'note' | 'preview'
  intensity?: 'soft' | 'vivid'
  inset?: number
  radius?: number
  className?: string
  style?: CSSProperties
}

/** 已移除浅色液态玻璃环境光，纯石墨暗黑主题下不渲染背景光斑。 */
export function LiquidAmbientBackdrop(_props: LiquidAmbientBackdropProps): null {
  return null
}

export default LiquidAmbientBackdrop
