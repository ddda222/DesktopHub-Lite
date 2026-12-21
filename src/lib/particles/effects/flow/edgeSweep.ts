/**
 * `flow.edgeSweep` —— FlClash 节点/分流切换「沿边流光脉冲」。
 *
 * 切换成功时，一束极细的强调色微粒沿灵动岛下边缘从左向右单次掠过（~320ms），
 * 干净利落不打扰注意力。
 */
import type { EdgeSweepPayload, ParticleEffectDefinition } from '../../types'

export const edgeSweepEffect: ParticleEffectDefinition<'flow.edgeSweep'> = {
  id: 'flow.edgeSweep',
  category: 'flow',
  label: '沿边流光脉冲',
  emit(ctx, payload: EdgeSweepPayload) {
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const color = resolveColor(payload.color ?? 'accent')
    const ltr = payload.direction !== 'rtl'
    const padX = Math.min(18, width * 0.08)
    const startX = ltr ? padX : width - padX
    const speedX = (ltr ? 1 : -1) * Math.max(260, (width - padX * 2) / 0.30)
    const y = height - 2.2

    const count = 8
    for (let i = 0; i < count; i++) {
      spawn({
        x: startX,
        y: y + (Math.random() - 0.5) * 2.2,
        vx: speedX * (0.92 + Math.random() * 0.16),
        vy: -4 - Math.random() * 6,
        drag: 0.985,
        size: i === 0 ? 2.0 : 1.25 + Math.random() * 0.55,
        color: i === 0 ? '#f8fafc' : color,
        maxAlpha: i === 0 ? 0.95 : 0.78,
        maxLife: 0.28 + Math.random() * 0.06,
        glow: 8,
        tailLength: i === 0 ? 16 : 10,
        delayMs: i * 14,
      })
    }
  },
}
