/**
 * DesktopHub Lite 应用矢量 Logo（方案 A · 灵动胶囊 Dynamic Notch）。
 * 为每个实例生成独立渐变 ID，避免同页或多窗口复现 SVG 时出现 defs 命名冲突。
 */
import { useId } from 'react'
import './components.css'

export interface AppLogoProps {
  size?: number
  className?: string
}

export function AppLogo({ size = 20, className }: AppLogoProps) {
  const uid = useId().replace(/:/g, '-')
  const bgId = `dh-logo-bg-${uid}`
  const glowId = `dh-logo-glow-${uid}`
  const auraId = `dh-logo-aura-${uid}`

  return (
    <svg
      className={`dh-app-logo block shrink-0${className ? ` ${className}` : ''}`}
      width={size}
      height={size}
      viewBox="0 0 128 128"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bgId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#222732" />
          <stop offset="100%" stopColor="#0f1218" />
        </linearGradient>
        <linearGradient id={glowId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="55%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#60a5fa" />
        </linearGradient>
        <radialGradient id={auraId} cx="50%" cy="22%" r="60%">
          <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect
        x="6"
        y="6"
        width="116"
        height="116"
        rx="28"
        fill={`url(#${bgId})`}
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="2"
      />
      <rect x="6" y="6" width="116" height="116" rx="28" fill={`url(#${auraId})`} />
      {/* 顶部灵动岛胶囊 */}
      <rect
        x="26"
        y="24"
        width="76"
        height="24"
        rx="12"
        fill="#090b0f"
        stroke={`url(#${glowId})`}
        strokeWidth="3"
      />
      <circle cx="42" cy="36" r="4.5" fill="#38bdf8" />
      <rect x="54" y="33" width="32" height="6" rx="3" fill="#e5e7eb" fillOpacity="0.92" />
      {/* 下方悬浮扩展卡 */}
      <rect
        x="26"
        y="60"
        width="76"
        height="44"
        rx="14"
        fill="rgba(255,255,255,0.06)"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="2"
      />
      <rect x="38" y="72" width="18" height="18" rx="6" fill="#3b82f6" fillOpacity="0.9" />
      <rect x="63" y="74" width="27" height="5" rx="2.5" fill="rgba(255,255,255,0.75)" />
      <rect x="63" y="83" width="18" height="5" rx="2.5" fill="rgba(255,255,255,0.34)" />
    </svg>
  )
}

export default AppLogo
