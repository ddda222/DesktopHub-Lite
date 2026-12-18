import type { CSSProperties } from 'react'
import { iconPaths } from './icon-data'
import type { IconName } from './icon-data'

export interface IconProps {
  name: IconName
  size?: number
  stroke?: number
  className?: string
  style?: CSSProperties
}

export function Icon({ name, size = 18, stroke = 1.75, className, style }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={style}
      dangerouslySetInnerHTML={{ __html: iconPaths[name] }}
    />
  )
}

export default Icon
