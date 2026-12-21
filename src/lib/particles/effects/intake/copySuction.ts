/**
 * `intake.copySuction` —— 复制回执「底缘瞬吸」微粒动效。
 *
 * 按下 Ctrl+C 瞬间，从灵动岛下边缘向上吸入 8–10 颗细小微粒（~280ms）；
 * 若复制内容包含 `#RGB` / `#RRGGBB` 色值，微粒自动染成该颜色。
 */
import { extractHexColor } from '../../colors'
import type { CopySuctionPayload, ParticleEffectDefinition } from '../../types'

export const copySuctionEffect: ParticleEffectDefinition<'intake.copySuction'> = {
  id: 'intake.copySuction',
  category: 'intake',
  label: '复制底缘瞬吸',
  emit(ctx, payload: CopySuctionPayload) {
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const hexFromText = extractHexColor(payload.preview)
    const color = hexFromText ?? resolveColor(payload.color ?? 'accent')
    const count = 9
    const centerX = width * 0.5
    const centerY = height * 0.42
    const span = Math.max(40, width * 0.58)

    for (let i = 0; i < count; i++) {
      const ratio = count > 1 ? i / (count - 1) : 0.5
      const startX = centerX + (ratio - 0.5) * span + (Math.random() - 0.5) * 10
      const startY = height - 1.5
      const targetX = centerX + (ratio - 0.5) * (span * 0.24)
      const targetY = centerY + (Math.random() - 0.5) * 4

      spawn({
        x: startX,
        y: startY,
        vx: (targetX - startX) * 2.4,
        vy: -42 - Math.random() * 28,
        ax: 0,
        ay: -30,
        drag: 0.92,
        size: 1.45 + Math.random() * 0.85,
        color,
        maxAlpha: 0.92,
        maxLife: 0.26 + Math.random() * 0.10,
        glow: 7,
        attractX: targetX,
        attractY: targetY,
        attractStrength: 18,
        tailLength: 6,
        delayMs: i * 12,
      })
    }
  },
}
