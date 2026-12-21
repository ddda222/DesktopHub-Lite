/**
 * `notify.codeFocus` —— 验证码直拷「微粒聚焦定格」。
 *
 * - `arrive`：识别到验证码上岛瞬间，点阵微粒向数字中心极快聚焦定格（~220ms）；
 * - `copy`：点击复制瞬间向内微缩一拍并向四周溅出淡蓝微粒（~280ms）。
 */
import type { CodeFocusPayload, ParticleEffectDefinition } from '../../types'

export const codeFocusEffect: ParticleEffectDefinition<'notify.codeFocus'> = {
  id: 'notify.codeFocus',
  category: 'notify',
  label: '验证码微粒聚焦',
  emit(ctx, payload: CodeFocusPayload) {
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const color = resolveColor('mail')
    const cx = width * 0.56
    const cy = height * 0.5

    if (payload.phase === 'arrive') {
      const count = 10
      for (let i = 0; i < count; i++) {
        const offsetX = (i / (count - 1) - 0.5) * Math.min(72, width * 0.36)
        const offsetY = (i % 2 === 0 ? -1 : 1) * (height * 0.28 + Math.random() * 4)
        spawn({
          x: cx + offsetX,
          y: cy + offsetY,
          vx: -offsetX * 1.4,
          vy: -offsetY * 3.8,
          drag: 0.88,
          size: 1.35 + Math.random() * 0.65,
          color,
          maxAlpha: 0.9,
          maxLife: 0.22 + Math.random() * 0.06,
          glow: 6,
          attractX: cx + offsetX * 0.35,
          attractY: cy,
          attractStrength: 22,
        })
      }
      return
    }

    // phase === 'copy'：点击复制瞬间溅出淡蓝/成功微粒
    const burstColor = resolveColor('accent')
    const count = 10
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.2
      const speed = 38 + Math.random() * 44
      spawn({
        x: cx,
        y: cy,
        vx: Math.cos(angle) * speed * 1.25,
        vy: Math.sin(angle) * speed * 0.52,
        drag: 0.91,
        size: 1.5 + Math.random() * 0.75,
        color: i % 3 === 0 ? '#f8fafc' : burstColor,
        maxAlpha: 0.95,
        maxLife: 0.26 + Math.random() * 0.08,
        glow: 7,
        tailLength: 4,
      })
    }
  },
}
