import type { CSSProperties } from 'react'
import './motion.css'

export interface CapsuleOrbitTrackProps {
  width: number
  height: number
  cornerRadius: number
  active: boolean
  tone?: 'accent' | 'success' | 'error' | 'warning'
  speed?: number
  reduced?: boolean
  /** 贴顶形态保留的轮廓路径参数（兼容调用方契约） */
  customPath?: string
  /** 贴顶形态闭合轮廓路径（与 LiquidSkin 同源 fillPath，用于严格 clip-path 裁剪） */
  clipPath?: string
}

/**
 * 纯 GPU 合成层灵动岛边缘柔光巡航组件：
 * - 零 setTimeout / rAF 轮询、零 MotionPathPlugin 主线程计算；
 * - 仅动画 transform 与 opacity，180Hz/60Hz 由合成器满帧接管；
 * - 贴顶刘海形态严格施加同源 clip-path: path(fillPath)，杜绝底沿残影外溢。
 */
export function CapsuleOrbitTrack({
  active,
  tone = 'accent',
  speed = 1,
  reduced = false,
  clipPath = ''
}: CapsuleOrbitTrackProps) {
  if (!active || reduced) return null

  const durSec = Math.max(1.2, Math.min(3.2, 2.2 / Math.max(0.5, speed)))
  const trimmedClipPath = clipPath.trim()
  const rootStyle: CSSProperties = {
    '--orbit-dur': `${durSec.toFixed(2)}s`,
    ...(trimmedClipPath
      ? {
          clipPath: `path("${trimmedClipPath}")`,
          WebkitClipPath: `path("${trimmedClipPath}")`
        }
      : {})
  } as CSSProperties

  return (
    <div
      className={`orbit-overlay tone-${tone} pointer-events-none absolute inset-0 z-[4] overflow-hidden rounded-[inherit]`}
      style={rootStyle}
      aria-hidden="true"
    >
      <span className="orbit-sheen-band" />
      <span className="orbit-edge-rail">
        <span className="orbit-glint-beam" />
      </span>
    </div>
  )
}

export default CapsuleOrbitTrack
