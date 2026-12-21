/**
 * `intake.dropGravity` —— 文件拖放暂存「引力星尘」动效。
 *
 * - 拖着文件靠近灵动岛时：岛体边缘浮现 12–14 颗轻柔星尘，向中心/光标方向微微偏移吸附；
 * - 松手投放瞬间：向内坍缩再轻弹回散，给投放手势扎实的物理反馈。
 */
import { colorWithAlpha, resolveParticleColor } from '../../colors'
import type {
  ContinuousParticleHook,
  DropGravityBounds,
  DropGravityPayload,
  ParticleEffectDefinition,
} from '../../types'

interface OrbitStar {
  angle: number
  speed: number
  radiusScale: number
  size: number
  phase: number
}

const STAR_COUNT = 14

function createStars(): OrbitStar[] {
  const list: OrbitStar[] = []
  for (let i = 0; i < STAR_COUNT; i++) {
    list.push({
      angle: (i / STAR_COUNT) * Math.PI * 2,
      speed: (i % 2 === 0 ? 1 : -1) * (0.45 + (i % 5) * 0.12),
      radiusScale: 0.78 + (i % 4) * 0.07,
      size: 1.25 + (i % 3) * 0.4,
      phase: i * 0.9,
    })
  }
  return list
}

function resolveEffectiveBounds(
  bounds: DropGravityBounds | undefined,
  canvasW: number,
  canvasH: number
): DropGravityBounds {
  if (
    bounds &&
    Number.isFinite(bounds.left) &&
    Number.isFinite(bounds.top) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width >= 8 &&
    bounds.height >= 8 &&
    bounds.left >= -0.5 &&
    bounds.top >= -0.5 &&
    bounds.left + bounds.width <= canvasW + 0.5 &&
    bounds.top + bounds.height <= canvasH + 0.5
  ) {
    return bounds
  }
  return { left: 0, top: 0, width: canvasW, height: canvasH }
}

/** 创建拖放悬停期间的持续磁吸星尘渲染钩子。 */
export function createDropGravityField(getState: () => {
  receiving: boolean
  pointerRatioX: number
  bounds?: DropGravityBounds
}): ContinuousParticleHook {
  const stars = createStars()

  return (ctx, dtSec, nowMs, width, height) => {
    if (width <= 0 || height <= 0) return
    const { receiving, pointerRatioX, bounds } = getState()
    const b = resolveEffectiveBounds(bounds, width, height)
    const color = resolveParticleColor(receiving ? 'accent' : 'neutral')
    const cx = b.left + b.width * 0.5
    const cy = b.top + b.height * 0.5
    const attractX = b.left + b.width * Math.max(0.15, Math.min(0.85, pointerRatioX))
    const attractY = cy
    const rx = Math.max(16, b.width * 0.43)
    const ry = Math.max(8, b.height * 0.36)
    const pull = receiving ? 0.34 : 0.16
    const padX = Math.min(3, b.width * 0.25)
    const padY = Math.min(3, b.height * 0.25)
    const minX = b.left + padX
    const maxX = b.left + b.width - padX
    const minY = b.top + padY
    const maxY = b.top + b.height - padY

    ctx.save()
    ctx.globalCompositeOperation = 'lighter'

    for (let i = 0; i < stars.length; i++) {
      const s = stars[i]
      s.angle += s.speed * (receiving ? 1.65 : 1) * dtSec
      const baseX = cx + Math.cos(s.angle) * rx * s.radiusScale
      const baseY = cy + Math.sin(s.angle) * ry * s.radiusScale
      const x = Math.max(minX, Math.min(maxX, baseX + (attractX - baseX) * pull))
      const y = Math.max(minY, Math.min(maxY, baseY + (attractY - baseY) * pull))
      const twinkle = 0.45 + 0.55 * Math.sin(nowMs * 0.005 + s.phase)
      const alpha = (receiving ? 0.82 : 0.48) * twinkle

      const radius = s.size * (receiving ? 1.15 : 1)
      // 双层柔和光晕替代 shadowBlur，避免 WebView2 高斯模糊开销
      ctx.fillStyle = colorWithAlpha(color, alpha * 0.24)
      ctx.beginPath()
      ctx.arc(x, y, radius * (receiving ? 2.8 : 2.2), 0, Math.PI * 2)
      ctx.fill()

      ctx.fillStyle = colorWithAlpha(color, alpha)
      ctx.beginPath()
      ctx.arc(x, y, radius, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.restore()
  }
}

export const dropGravityEffect: ParticleEffectDefinition<'intake.dropGravity'> = {
  id: 'intake.dropGravity',
  category: 'intake',
  label: '文件拖放引力星尘',
  emit(ctx, payload: DropGravityPayload) {
    if (payload.mode !== 'drop') return
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const b = resolveEffectiveBounds(payload.bounds, width, height)
    const color = resolveColor('accent')
    const cx = b.left + b.width * 0.5
    const cy = b.top + b.height * 0.5
    const count = 14

    // 松手瞬间：微粒从边缘先向中心坍缩再轻弹
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2
      const startX = cx + Math.cos(angle) * (b.width * 0.36)
      const startY = cy + Math.sin(angle) * (b.height * 0.38)
      spawn({
        x: startX,
        y: startY,
        vx: (cx - startX) * 4.2,
        vy: (cy - startY) * 4.2,
        drag: 0.88,
        size: 1.55 + (i % 3) * 0.35,
        color,
        maxAlpha: 0.95,
        maxLife: 0.32,
        glow: 8,
        attractX: cx,
        attractY: cy,
        attractStrength: 24,
        tailLength: 5,
      })
    }
  },
}
