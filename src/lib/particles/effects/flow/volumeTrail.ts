/**
 * `flow.volumeTrail` —— 音量调节「钛银微晶能量头 + 方向短拖尾 / 静音石墨退甲熄灭」。
 *
 * - 滚轮或拖拽调音量时，在进度头位置释放 6–8 颗细密钛银微粒（增向右、减向左），零随机抖动；
 * - 静音瞬间释放 4 颗石墨暗银微粒向中心收敛熄灭。
 */
import { hash01 } from '../../nanoPrimitives'
import type { ParticleEffectDefinition, VolumeTrailPayload } from '../../types'

export const volumeTrailEffect: ParticleEffectDefinition<'flow.volumeTrail'> = {
  id: 'flow.volumeTrail',
  category: 'flow',
  label: '音量钛银微晶拖尾',
  emit(ctx, payload: VolumeTrailPayload) {
    const { width, height, safeRect, spawn } = ctx
    if (width <= 4 || height <= 4) return

    const pct = Math.max(0, Math.min(100, payload.percent)) / 100
    // 优先使用一次性测量的真实 `.living-vol-track` 矩形（84px 居中轨道兜底，严禁猜成整条宽）
    const tr = payload.trackRect
    let leftEdge: number
    let trackSpan: number
    let headY: number
    if (tr && tr.width >= 16 && tr.height >= 2) {
      leftEdge = tr.left
      trackSpan = tr.width
      headY = tr.top + tr.height * 0.5
    } else {
      trackSpan = Math.min(84, Math.max(40, safeRect.width * 0.32))
      leftEdge = safeRect.left + (safeRect.width - trackSpan) * 0.5
      headY = safeRect.top + safeRect.height * 0.5
    }
    const headX = leftEdge + trackSpan * pct

    if (payload.muted) {
      // 静音瞬间：4 颗石墨暗银微粒向轨道中心收敛熄灭
      for (let i = 0; i < 4; i++) {
        const n = hash01(i * 19.13 + pct * 31.7)
        const offsetX = (i - 1.5) * 6
        const offsetY = (n - 0.5) * 6
        spawn({
          x: headX + offsetX,
          y: headY + offsetY,
          attractX: headX,
          attractY: headY,
          size: 1.25,
          color: '#9ea3b0',
          maxAlpha: 0.42,
          maxLife: 0.18,
          glow: 3,
          spriteIdx: 2,
        })
      }
      return
    }

    const dir = payload.delta === 0 ? 1 : Math.sign(payload.delta)
    const count = Math.abs(payload.delta) >= 4 ? 8 : 6

    for (let i = 0; i < count; i++) {
      const n = hash01(i * 29.71 + pct * 53.3)
      const spreadY = (n - 0.5) * Math.min(8, safeRect.height * 0.34)
      const startX = headX - dir * i * 2.0
      const targetX = startX - dir * (10 + i * 2.4)
      spawn({
        x: startX,
        y: headY + spreadY,
        vx: -dir * (26 + i * 8),
        vy: spreadY * 0.6,
        attractX: targetX,
        attractY: headY + spreadY * 0.4,
        size: i === 0 ? 1.95 : 1.3 + n * 0.4,
        color: i === 0 ? '#fffdf7' : '#dfe2e8',
        maxAlpha: i === 0 ? 0.94 : 0.72,
        maxLife: 0.18 + n * 0.06,
        glow: i === 0 ? 8 : 5,
        tailLength: i === 0 ? 9 : 5,
        spriteIdx: i === 0 ? 0 : i % 3 === 0 ? 2 : 1,
        weld: i === 0,
      })
    }
  },
}
