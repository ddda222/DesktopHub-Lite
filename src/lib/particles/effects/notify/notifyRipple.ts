/**
 * 场景 5：`notify.edgeLock`（兼 `notify.notifyRipple`）—— 新通知 / 邮件 / 微信 / 智能体提问「边缘脉冲锁位」。
 *
 * 视觉与物理特性：
 * - 单次到达脉冲锁位（500ms，P2）：
 *   1. 使用预烘焙 `ctx.bakedContour` + `sampleBakedContour`（帧循环严格零堆分配、零贝塞尔重算）；
 *   2. 20 颗钛银微粒（前 4 颗带 10–14px 切线尾迹）沿外轮廓掠过并精准汇聚至传入的真实目标图标坐标；
 *   3. 目标图标外围描亮精密六角锁框（仅微信翠绿/告警琥珀允许 ≤ 0.22 中心微晕，禁用蓝色）+ 14px 暖银焊点；
 *   4. **平滑同源合并 `onMerge`**：再次同源到达时仅延长锁框高亮阶段并轻闪微焊点（最多延长 2 次），绝不跳回 `t=0` 抽搐；
 * - 脉冲倒计时余烬点（`createNotifyEmberHook`）：严格约束在 `safeRect` 与 `topShellHeight` 内，
 *   零渐变对象创建、零字符串拼接、展开态绝不浮空错位。
 */
import {
  clamp01,
  drawMiniHexLockBox,
  easeOutCubic,
  getNanoSpriteAtlas,
  hash01,
  sampleBakedContour,
} from '../../nanoPrimitives'
import type {
  ContinuousParticleHook,
  NotifyEdgeLockPayload,
  NotifyEmberState,
  NotifyRipplePayload,
  ParticleColorSlot,
  ParticleEffectDefinition,
  RectBox,
} from '../../types'

const PULSE_PARTICLE_COUNT = 20
const PULSE_DURATION_MS = 500

export function resolveNotifyColorSlot(
  source: NotifyRipplePayload['source'] | NotifyEdgeLockPayload['source'],
  tone?: NotifyRipplePayload['tone']
): ParticleColorSlot {
  if (source === 'wechat') return 'wechat'
  if (source === 'mail') return 'mail'
  if (source === 'orca' || source === 'prompt') return tone === 'warning' ? 'warning' : 'orca'
  if (tone === 'success') return 'success'
  if (tone === 'warning') return 'warning'
  return 'accent'
}

/** 仅微信翠绿与告警琥珀允许 ≤ 0.22 极淡中心语义微光，其余纯钛银（禁用科技蓝）。 */
function resolveSemanticCoreTint(
  source: NotifyEdgeLockPayload['source'],
  tone?: NotifyEdgeLockPayload['tone']
): string | undefined {
  if (source === 'wechat' || tone === 'success') return '#34d399'
  if (tone === 'warning' || source === 'prompt') return '#fbbf24'
  return undefined
}

export const notifyEdgeLockEffect: ParticleEffectDefinition<'notify.edgeLock'> = {
  id: 'notify.edgeLock',
  category: 'notify',
  label: '边缘脉冲六角锁位',
  emit(ctx, payload: NotifyEdgeLockPayload) {
    const { width, height, bakedContour, safeRect, theme, runScene } = ctx
    if (width <= 8 || height <= 8) return

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const semanticTint = resolveSemanticCoreTint(payload.source, payload.tone)

    // 目标微图标坐标：优先使用一次性真实 DOM 测量值，兜底落于 safeRect 内
    const defaultTargetX = payload.expanded
      ? safeRect.left + Math.min(safeRect.width - 28, Math.max(48, safeRect.width * 0.2))
      : safeRect.left + Math.max(18, safeRect.width - 22)
    const defaultTargetY = payload.expanded
      ? Math.min(height - 16, safeRect.top + 17)
      : safeRect.top + safeRect.height * 0.5
    const targetX = payload.targetX ?? defaultTargetX
    const targetY = payload.targetY ?? defaultTargetY

    const curXY = new Float32Array(2)
    const prevXY = new Float32Array(2)
    const startFrac = bakedContour.spec.shape === 'floating' ? 0.08 : 0.16
    const endFrac = bakedContour.spec.shape === 'floating' ? 0.56 : 0.88

    const lagOffsets = new Float32Array(PULSE_PARTICLE_COUNT)
    const sizeArr = new Float32Array(PULSE_PARTICLE_COUNT)
    const spriteIdxArr = new Uint8Array(PULSE_PARTICLE_COUNT)
    for (let i = 0; i < PULSE_PARTICLE_COUNT; i++) {
      lagOffsets[i] = i * 0.018
      sizeArr[i] = i < 4 ? 7.8 - i * 0.5 : 5.4 + hash01(i * 19.7) * 1.4
      spriteIdxArr[i] = i < 2 ? 0 : i % 3 === 0 ? 2 : 1
    }

    // 同源合并状态：平滑延长锁框停留与焊点轻闪（最多延长 2 次防常驻），不跳回 t=0
    let totalDurationMs = PULSE_DURATION_MS
    let mergeCount = 0
    let mergeFlashUntilMs = 0
    let lastElapsedMs = 0

    runScene({
      channel: 'notify.edgeLock',
      mergeKey: payload.mergeKey ?? `notify:${payload.source}`,
      durationMs: PULSE_DURATION_MS,
      onMerge: () => {
        if (mergeCount < 2) {
          mergeCount++
          totalDurationMs = Math.min(PULSE_DURATION_MS + 480, totalDurationMs + 240)
        }
        mergeFlashUntilMs = lastElapsedMs + 180
      },
      render(rctx, elapsedMs) {
        lastElapsedMs = elapsedMs
        const rawU = clamp01(elapsedMs / PULSE_DURATION_MS)
        const totalDone = elapsedMs >= totalDurationMs

        // 1. 0%–72%：20 颗钛银粒子沿预烘焙轮廓高速掠向右侧目标图标（0 堆分配）
        if (rawU <= 0.78) {
          const sweepU = easeOutCubic(clamp01(rawU / 0.64))
          const convergeU = clamp01((rawU - 0.52) / 0.26)

          rctx.save()
          rctx.lineCap = 'round'
          rctx.lineWidth = 1.2
          rctx.strokeStyle = atlas.trailSnapCss
          rctx.beginPath()
          for (let i = 0; i < 4; i++) {
            const pU = clamp01(sweepU - lagOffsets[i])
            if (pU <= 0.01) continue
            const frac = startFrac + (endFrac - startFrac) * pU
            const prevFrac = startFrac + (endFrac - startFrac) * Math.max(0, pU - 0.03)
            sampleBakedContour(bakedContour, frac, curXY)
            sampleBakedContour(bakedContour, prevFrac, prevXY)

            const x = curXY[0] + (targetX - curXY[0]) * convergeU
            const y = curXY[1] + (targetY - curXY[1]) * convergeU
            const px = prevXY[0] + (targetX - prevXY[0]) * convergeU
            const py = prevXY[1] + (targetY - prevXY[1]) * convergeU
            const dx = x - px
            const dy = y - py
            const dist = Math.hypot(dx, dy)
            if (dist > 0.2) {
              const len = Math.min(14, Math.max(10, dist * 1.4)) * (1 - convergeU * 0.6)
              rctx.moveTo(x, y)
              rctx.lineTo(x - (dx / dist) * len, y - (dy / dist) * len)
            }
          }
          rctx.stroke()

          rctx.globalCompositeOperation = 'source-over'
          for (let i = 0; i < PULSE_PARTICLE_COUNT; i++) {
            const pU = clamp01(sweepU - lagOffsets[i])
            if (pU <= 0.005) continue
            const frac = startFrac + (endFrac - startFrac) * pU
            sampleBakedContour(bakedContour, frac, curXY)
            const x = curXY[0] + (targetX - curXY[0]) * convergeU
            const y = curXY[1] + (targetY - curXY[1]) * convergeU
            const spr = atlas.sprites[spriteIdxArr[i]]
            if (!spr) continue
            const tailFade = 1 - (i / PULSE_PARTICLE_COUNT) * 0.72
            const endFade = 1 - convergeU * 0.85
            const alpha = tailFade * endFade * 0.9
            if (alpha <= 0.02) continue
            const sz = sizeArr[i]
            rctx.globalAlpha = alpha
            rctx.drawImage(spr, x - sz * 0.5, y - sz * 0.5, sz, sz)
          }
          rctx.restore()
        }

        // 2. 60%–100%（含合并延长窗口）：精密六角锁框 + 14px 暖银焊点
        if (elapsedMs >= PULSE_DURATION_MS * 0.6) {
          const lockStartMs = PULSE_DURATION_MS * 0.6
          const lockSpanMs = Math.max(100, totalDurationMs - lockStartMs)
          const lockU = clamp01((elapsedMs - lockStartMs) / lockSpanMs)
          const lockEnv =
            lockU < 0.25
              ? easeOutCubic(lockU / 0.25)
              : lockU > 0.65
                ? clamp01(1 - (lockU - 0.65) / 0.35)
                : 1
          const baseR = Math.min(11, Math.max(8.5, Math.min(safeRect.height * 0.36, 11)))
          const shrink = lockU > 0.65 ? 1 - ((lockU - 0.65) / 0.35) * 0.08 : 1
          drawMiniHexLockBox(rctx, targetX, targetY, baseR * shrink, lockEnv, atlas, semanticTint)

          // 初次焊点或同源合并触发的轻闪微焊点
          const initialWeld = lockU >= 0.06 && lockU <= 0.42
          const mergeWeld = elapsedMs < mergeFlashUntilMs
          if (atlas.spriteWeld && (initialWeld || mergeWeld)) {
            const wEnv = mergeWeld
              ? clamp01((mergeFlashUntilMs - elapsedMs) / 180)
              : Math.sin(((lockU - 0.06) / 0.36) * Math.PI)
            const sz = mergeWeld ? 16 : 14
            rctx.save()
            rctx.globalAlpha = wEnv * 0.85
            rctx.drawImage(atlas.spriteWeld, targetX - sz * 0.5, targetY - sz * 0.5, sz, sz)
            rctx.restore()
          }
        }

        return !totalDone
      },
    })
  },
}

/** 保留旧 `notify.notifyRipple` 注册 ID 兼容，内部统一走场景 5 边缘脉冲锁位。 */
export const notifyRippleEffect: ParticleEffectDefinition<'notify.notifyRipple'> = {
  id: 'notify.notifyRipple',
  category: 'notify',
  label: '通知边缘脉冲锁位',
  emit(ctx, payload: NotifyRipplePayload) {
    notifyEdgeLockEffect.emit(ctx, {
      source: payload.source,
      tone: payload.tone,
      targetX: payload.targetX,
      targetY: payload.targetY,
      mergeKey: `notify:${payload.source}`,
    })
  },
}

/** 创建底缘微晶余烬倒计时钩子（零帧内渐变与拼串；严格约束在 safeRect 与 topShellHeight 内）。 */
export function createNotifyEmberHook(
  getState: () => NotifyEmberState & {
    theme?: string
    safeRect?: RectBox
    topShellHeight?: number
  }
): ContinuousParticleHook {
  return (ctx, _dtSec, nowMs, width, height) => {
    const state = getState()
    if (!state.active || width <= 24 || height <= 8) return

    const ratio = clamp01(state.ratio)
    if (ratio <= 0.005) return

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(state.theme, dpr)

    const sr = state.safeRect
    const padX = sr ? sr.left + 6 : Math.min(18, width * 0.08)
    const rightX = sr ? Math.min(width - 4, sr.left + sr.width - 6) : width - padX
    const trackLen = Math.max(12, rightX - padX)
    const emberX = padX + trackLen * ratio
    const emberY = Math.min(height - 1.8, (state.topShellHeight ?? height) - 1.8)

    const pulse = state.paused ? 0.68 + 0.32 * Math.sin(nowMs * 0.005) : 1

    ctx.save()
    ctx.globalAlpha = 0.72 * pulse
    ctx.strokeStyle = atlas.emberTrackCss
    ctx.lineWidth = 1.2
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo(padX, emberY)
    ctx.lineTo(emberX, emberY)
    ctx.stroke()

    if (atlas.spriteCore) {
      const sz = 10 * (0.9 + 0.14 * pulse)
      ctx.globalAlpha = 0.92 * pulse
      ctx.drawImage(atlas.spriteCore, emberX - sz * 0.5, emberY - sz * 0.5, sz, sz)
    }
    ctx.restore()
  }
}
