/**
 * `flow.volumeTrail` —— 音量调节「利落钛银微晶火星 / 静音石墨暗粒收敛」。
 *
 * - 连发时先清空旧瞬态粒子池并采用 `exactSize`（2.6–4.4px）直渲精灵尺寸，
 *   彻底根治连续滚轮/拖拽时大白球堆叠发糊变棉絮雾团；
 * - 精准锚定在 `.living-vol-track` 真实进度头位置释放 5–6 颗钛银微火星。
 */
import { hash01 } from '../../nanoPrimitives'
import type { ParticleEffectDefinition, VolumeTrailPayload } from '../../types'

export const volumeTrailEffect: ParticleEffectDefinition<'flow.volumeTrail'> = {
  id: 'flow.volumeTrail',
  category: 'flow',
  label: '音量钛银微晶拖尾',
  emit(ctx, payload: VolumeTrailPayload) {
    const { width, height, safeRect, spawn, clearTransientPool } = ctx
    if (width <= 4 || height <= 4) return

    // 节流替换旧槽位，防止连续调音量时白球堆积成雾团
    clearTransientPool?.()

    const pct = Math.max(0, Math.min(100, payload.percent)) / 100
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
      // 静音瞬间：4 颗石墨暗粒内敛收敛熄灭
      for (let i = 0; i < 4; i++) {
        const n = hash01(i * 19.13 + pct * 31.7)
        const offsetX = (i - 1.5) * 5.5
        const offsetY = (n - 0.5) * 5
        spawn({
          x: headX + offsetX,
          y: headY + offsetY,
          attractX: headX,
          attractY: headY,
          size: 1.0,
          exactSize: 2.8 + n * 0.8,
          color: '#9ea3b0',
          maxAlpha: 0.46,
          maxLife: 0.16,
          glow: 2,
          spriteIdx: 2,
          weld: false,
        })
      }
      return
    }

    const dir = payload.delta === 0 ? 1 : Math.sign(payload.delta)
    const count = Math.abs(payload.delta) >= 4 ? 6 : 5

    for (let i = 0; i < count; i++) {
      const n = hash01(i * 29.71 + pct * 53.3)
      const spreadY = (n - 0.5) * Math.min(7, safeRect.height * 0.28)
      const startX = headX - dir * i * 1.8
      const targetX = startX - dir * (9 + i * 2.2)
      spawn({
        x: startX,
        y: headY + spreadY,
        vx: -dir * (24 + i * 7),
        vy: spreadY * 0.5,
        attractX: targetX,
        attractY: headY + spreadY * 0.35,
        size: 1.0,
        exactSize: i === 0 ? 4.2 : 2.6 + n * 1.4,
        color: i === 0 ? '#fffdf7' : '#dfe2e8',
        maxAlpha: i === 0 ? 0.92 : 0.72,
        maxLife: 0.14 + n * 0.04,
        glow: 3,
        tailLength: i === 0 ? 6 : 3.5,
        spriteIdx: i === 0 ? 0 : i % 3 === 0 ? 2 : 1,
        weld: false,
      })
    }
  },
}
