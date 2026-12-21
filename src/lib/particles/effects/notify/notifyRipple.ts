/**
 * `notify.notifyRipple` —— 微信 / 邮件 / Orca / 系统通知「微粒涟漪 + 底缘光点燃尽」。
 *
 * - 进场：图标区域向两侧散出 10–12 颗品牌色微粒，随即被岛体轻柔吸回；
 * - 倒计时：一颗发光微粒沿底边平滑滑行燃尽，鼠标悬停暂停时原地柔和呼吸。
 */
import { colorWithAlpha, resolveParticleColor } from '../../colors'
import type {
  ContinuousParticleHook,
  NotifyEmberState,
  NotifyRipplePayload,
  ParticleColorSlot,
  ParticleEffectDefinition,
} from '../../types'

export function resolveNotifyColorSlot(
  source: NotifyRipplePayload['source'],
  tone?: NotifyRipplePayload['tone']
): ParticleColorSlot {
  if (source === 'wechat') return 'wechat'
  if (source === 'mail') return 'mail'
  if (source === 'orca') return tone === 'warning' ? 'warning' : 'orca'
  if (tone === 'success') return 'success'
  if (tone === 'warning') return 'warning'
  return 'accent'
}

export const notifyRippleEffect: ParticleEffectDefinition<'notify.notifyRipple'> = {
  id: 'notify.notifyRipple',
  category: 'notify',
  label: '通知微粒涟漪',
  emit(ctx, payload: NotifyRipplePayload) {
    const { width, height, resolveColor, spawn } = ctx
    if (width <= 0 || height <= 0) return

    const slot = resolveNotifyColorSlot(payload.source, payload.tone)
    const color = resolveColor(slot)
    const originX = Math.min(34, width * 0.16)
    const originY = height * 0.5
    const count = 11

    for (let i = 0; i < count; i++) {
      const spread = (i / (count - 1) - 0.5) * Math.PI * 1.35
      const speed = 42 + Math.random() * 52
      spawn({
        x: originX,
        y: originY,
        vx: Math.cos(spread) * speed + 24,
        vy: Math.sin(spread) * speed * 0.48,
        drag: 0.90,
        size: 1.45 + Math.random() * 0.95,
        color,
        maxAlpha: 0.92,
        maxLife: 0.36 + Math.random() * 0.14,
        glow: 8,
        attractX: originX + 18,
        attractY: originY,
        attractStrength: 9.5,
        tailLength: 5,
      })
    }
  },
}

/** 创建底缘发光微粒倒计时渲染钩子（悬停时暂停滑行并轻微呼吸）。 */
export function createNotifyEmberHook(getState: () => NotifyEmberState): ContinuousParticleHook {
  return (ctx, _dtSec, nowMs, width, height) => {
    const state = getState()
    if (!state.active || width <= 24 || height <= 8) return

    const ratio = Math.max(0, Math.min(1, state.ratio))
    if (ratio <= 0.005) return

    const color = resolveParticleColor(state.color)
    const padX = Math.min(16, width * 0.08)
    const trackLen = Math.max(12, width - padX * 2)
    const emberX = padX + trackLen * ratio
    const emberY = height - 2

    ctx.save()
    ctx.globalCompositeOperation = 'lighter'

    // 极细发光余烬轨迹
    const trailStart = padX
    const lineGrad = ctx.createLinearGradient(trailStart, emberY, emberX, emberY)
    lineGrad.addColorStop(0, colorWithAlpha(color, 0.08))
    lineGrad.addColorStop(0.75, colorWithAlpha(color, 0.34))
    lineGrad.addColorStop(1, colorWithAlpha(color, 0.78))
    ctx.strokeStyle = lineGrad
    ctx.lineWidth = 1.4
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(trailStart, emberY)
    ctx.lineTo(emberX, emberY)
    ctx.stroke()

    // 末端燃尽发光微粒核心（双层柔光圆替代 shadowBlur）
    const pulse = state.paused ? 0.72 + 0.28 * Math.sin(nowMs * 0.006) : 1
    ctx.fillStyle = colorWithAlpha(color, 0.34 * pulse)
    ctx.beginPath()
    ctx.arc(emberX, emberY, 4.6 * (0.9 + 0.15 * pulse), 0, Math.PI * 2)
    ctx.fill()

    ctx.fillStyle = colorWithAlpha('#ffffff', 0.92 * pulse)
    ctx.beginPath()
    ctx.arc(emberX, emberY, 1.85 * (0.9 + 0.15 * pulse), 0, Math.PI * 2)
    ctx.fill()

    ctx.restore()
  }
}
