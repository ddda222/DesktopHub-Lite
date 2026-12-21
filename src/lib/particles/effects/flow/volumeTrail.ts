/**
 * `flow.volumeTrail` —— 音量调节「发光粒子头 + 方向拖尾」。
 *
 * 滚轮或拖拽调音量时，在当前进度对应位置释放带轻微方向拖尾的发光微粒；
 * 静音时亮度收暗、熄灭拖尾。
 */
import type { ParticleEffectDefinition, VolumeTrailPayload } from '../../types'

export const volumeTrailEffect: ParticleEffectDefinition<'flow.volumeTrail'> = {
  id: 'flow.volumeTrail',
  category: 'flow',
  label: '音量发光拖尾',
  emit(ctx, payload: VolumeTrailPayload) {
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const pct = Math.max(0, Math.min(100, payload.percent)) / 100
    const trackStart = Math.max(36, width * 0.24)
    const trackEnd = Math.min(width - 42, width * 0.78)
    const headX = trackStart + (trackEnd - trackStart) * pct
    const headY = height * 0.5

    if (payload.muted) {
      // 静音瞬间：释放 3 颗微弱熄灭暗点
      const dimColor = resolveColor('neutral')
      for (let i = 0; i < 3; i++) {
        spawn({
          x: headX + (Math.random() - 0.5) * 6,
          y: headY + (Math.random() - 0.5) * 4,
          vx: (Math.random() - 0.5) * 14,
          vy: 10 + Math.random() * 12,
          drag: 0.92,
          size: 1.2,
          color: dimColor,
          maxAlpha: 0.35,
          maxLife: 0.22,
          glow: 2,
        })
      }
      return
    }

    const dir = payload.delta === 0 ? 1 : Math.sign(payload.delta)
    const color = resolveColor('accent')
    const count = Math.abs(payload.delta) >= 4 ? 5 : 3

    for (let i = 0; i < count; i++) {
      spawn({
        x: headX - dir * i * 2.5,
        y: headY + (Math.random() - 0.5) * 5,
        vx: -dir * (18 + Math.random() * 32),
        vy: (Math.random() - 0.5) * 18,
        drag: 0.90,
        size: i === 0 ? 2.1 : 1.3 + Math.random() * 0.5,
        color: i === 0 ? '#ffffff' : color,
        maxAlpha: i === 0 ? 0.96 : 0.78,
        maxLife: 0.22 + Math.random() * 0.08,
        glow: i === 0 ? 9 : 6,
        tailLength: i === 0 ? 10 : 6,
      })
    }
  },
}
