/**
 * 场景 5：`notify.edgeLock`（兼 `notify.notifyRipple`）—— 通知到达「内缩彗星滑行 → C1 弧线拐入真实图标 → 双线六角锁框」。
 *
 * 视觉与物理特性：
 * - 严禁盲打兜底：仅当 `targetX` / `targetY` 为真实 DOM 测量有限坐标时绘制双线六角锁框与 C1 贝塞尔拐入；
 *   若目标元素未挂载（如设置页纯 preview 态），优雅退化为干净双彗星绕边掠光 + 封边收尾，绝不对着空白灰地炸焊点；
 * - 消除 `05c`/`07d` 66ms 垂直瞬移：16 颗彗星粒子沿预烘焙轮廓高速滑行至最近切点后，
 *   沿 C1 连续三次贝塞尔圆弧顺滑拐入真实目标中心，尾迹逐段采样同一轨迹曲线；
 * - `onMerge` 同源合并：延长锁定窗口并在真实图标中心叠加 240ms 银白六角扩环脉冲 + 16px 轻焊点，绝不跳回 `t=0`；
 * - 底缘余烬线增加深石墨暗衬层，保证纯白亮底桌面清晰锐利。
 */
import {
  clamp01,
  drawEdgeSealGlint,
  drawHexPulseRing,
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

const PULSE_PARTICLE_COUNT = 16
const PULSE_DURATION_MS = 500
const MERGE_PULSE_MS = 240
const CONTOUR_PHASE_END = 0.58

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

/** 仅微信翠绿与告警琥珀允许极低饱和中心语义微晕（drawMiniHexLockBox 内部限幅 <= 0.18），禁用科技蓝。 */
function resolveSemanticCoreTint(
  source: NotifyEdgeLockPayload['source'],
  tone?: NotifyEdgeLockPayload['tone']
): string | undefined {
  if (source === 'wechat' || tone === 'success') return '#34d399'
  if (tone === 'warning' || source === 'prompt') return '#fbbf24'
  return undefined
}

function evalCubicScalar(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const inv = 1 - t
  return inv * inv * inv * p0 + 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t * p3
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
    const shape = bakedContour.spec.shape

    const hasRealTarget =
      typeof payload.targetX === 'number' &&
      typeof payload.targetY === 'number' &&
      Number.isFinite(payload.targetX) &&
      Number.isFinite(payload.targetY)
    const targetX = hasRealTarget ? (payload.targetX as number) : 0
    const targetY = hasRealTarget ? (payload.targetY as number) : 0

    // 初始化一次性扫描预烘焙轮廓 LUT，求最近切点 exitFrac 与 C1 连续贝塞尔控制点
    const lut = bakedContour.lutXY
    const sampleCount = bakedContour.sampleCount
    let exitFrac = shape === 'floating' ? 0.36 : 0.78
    let sweepStartFrac = shape === 'floating' ? 0.0 : 0.24
    let sweepDelta = exitFrac - sweepStartFrac
    let p0x = 0
    let p0y = 0
    let p1x = 0
    let p1y = 0
    let p2x = 0
    let p2y = 0

    if (hasRealTarget) {
      let bestIdx = 0
      let bestDistSq = Number.POSITIVE_INFINITY
      for (let i = 0; i <= sampleCount; i++) {
        const dx = lut[i * 2] - targetX
        const dy = lut[i * 2 + 1] - targetY
        const dSq = dx * dx + dy * dy
        if (dSq < bestDistSq) {
          bestDistSq = dSq
          bestIdx = i
        }
      }
      exitFrac = bestIdx / sampleCount
      p0x = lut[bestIdx * 2]
      p0y = lut[bestIdx * 2 + 1]

      let sweepDir = 1
      if (shape === 'floating') {
        sweepDelta = 0.36
        sweepStartFrac = (exitFrac - sweepDelta + 1) % 1
        sweepDir = 1
      } else if (exitFrac >= 0.5) {
        sweepStartFrac = Math.max(0.08, exitFrac - 0.42)
        sweepDelta = exitFrac - sweepStartFrac
        sweepDir = 1
      } else {
        sweepStartFrac = Math.min(0.92, exitFrac + 0.42)
        sweepDelta = sweepStartFrac - exitFrac
        sweepDir = -1
      }

      const prevIdx = Math.max(0, Math.min(sampleCount, bestIdx - sweepDir))
      const nextIdx = Math.max(0, Math.min(sampleCount, bestIdx + sweepDir))
      let tx = lut[nextIdx * 2] - lut[prevIdx * 2]
      let ty = lut[nextIdx * 2 + 1] - lut[prevIdx * 2 + 1]
      const tLen = Math.hypot(tx, ty)
      if (tLen > 0.001) {
        tx /= tLen
        ty /= tLen
      } else {
        tx = sweepDir
        ty = 0
      }

      const dist = Math.hypot(targetX - p0x, targetY - p0y)
      const leadPx = Math.min(34, Math.max(10, dist * 0.48))
      p1x = p0x + tx * leadPx
      p1y = p0y + ty * leadPx
      p2x = targetX - (targetX - p0x) * 0.25
      p2y = targetY + (p0y - targetY) * 0.22
    }

    const ptA = new Float32Array(2)
    const ptB = new Float32Array(2)
    const ptC = new Float32Array(2)

    const evalPathPoint = (pU: number, outXY: Float32Array): void => {
      const clampedU = clamp01(pU)
      if (!hasRealTarget) {
        const rawF = shape === 'floating' ? 0.06 + clampedU * 0.88 : 0.1 + clampedU * 0.8
        sampleBakedContour(bakedContour, rawF, outXY)
        return
      }
      if (clampedU <= CONTOUR_PHASE_END) {
        const segU = clampedU / CONTOUR_PHASE_END
        let frac: number
        if (shape === 'floating') {
          frac = (sweepStartFrac + segU * sweepDelta) % 1
        } else {
          frac =
            sweepStartFrac <= exitFrac
              ? sweepStartFrac + segU * sweepDelta
              : sweepStartFrac - segU * sweepDelta
        }
        sampleBakedContour(bakedContour, frac, outXY)
        return
      }
      const bezT = clamp01((clampedU - CONTOUR_PHASE_END) / (1 - CONTOUR_PHASE_END))
      outXY[0] = evalCubicScalar(p0x, p1x, p2x, targetX, bezT)
      outXY[1] = evalCubicScalar(p0y, p1y, p2y, targetY, bezT)
    }

    const lagOffsets = new Float32Array(PULSE_PARTICLE_COUNT)
    const sizeArr = new Float32Array(PULSE_PARTICLE_COUNT)
    const spriteIdxArr = new Uint8Array(PULSE_PARTICLE_COUNT)
    for (let i = 0; i < PULSE_PARTICLE_COUNT; i++) {
      lagOffsets[i] = i * 0.021
      sizeArr[i] = i < 4 ? 8.2 - i * 0.55 : 5.6 + hash01(i * 19.7) * 1.4
      spriteIdxArr[i] = i < 2 ? 0 : i % 3 === 0 ? 2 : 1
    }

    // 同源合并状态：平滑延长锁框停留并触发清晰六角扩环脉冲 + 轻焊点闪光，不跳回 t=0
    let totalDurationMs = PULSE_DURATION_MS
    let mergeCount = 0
    let mergePulseStartMs = -1000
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
        mergePulseStartMs = lastElapsedMs
      },
      render(rctx, elapsedMs) {
        lastElapsedMs = elapsedMs
        const rawU = clamp01(elapsedMs / PULSE_DURATION_MS)
        const totalDone = elapsedMs >= totalDurationMs

        // 1. 16 颗彗星沿内缩轮廓平滑滑行并在真实目标存在时沿 C1 三次贝塞尔弧线拐入图标中心
        if (rawU <= 0.8) {
          const travelU = easeOutCubic(clamp01(rawU / 0.72))

          rctx.save()
          if (bakedContour.clipPath) rctx.clip(bakedContour.clipPath)

          // 2 段渐变衰减光丝（逐段采样同一轮廓+贝塞尔轨迹，零垂直瞬移与零穿角直线）
          rctx.lineCap = 'round'
          rctx.lineWidth = 1.35
          rctx.strokeStyle = atlas.trailSnapCss
          rctx.beginPath()
          for (let i = 0; i < 6; i++) {
            const pU = clamp01(travelU - lagOffsets[i])
            if (pU <= 0.015) continue
            evalPathPoint(pU, ptA)
            evalPathPoint(Math.max(0, pU - 0.025), ptB)
            rctx.moveTo(ptA[0], ptA[1])
            rctx.lineTo(ptB[0], ptB[1])
          }
          rctx.stroke()

          rctx.lineWidth = 0.65
          rctx.strokeStyle = atlas.trailSnapTailCss
          rctx.beginPath()
          for (let i = 0; i < 6; i++) {
            const pU = clamp01(travelU - lagOffsets[i])
            if (pU <= 0.03) continue
            evalPathPoint(Math.max(0, pU - 0.025), ptB)
            evalPathPoint(Math.max(0, pU - 0.06), ptC)
            rctx.moveTo(ptB[0], ptB[1])
            rctx.lineTo(ptC[0], ptC[1])
          }
          rctx.stroke()

          rctx.globalCompositeOperation = 'source-over'
          for (let i = 0; i < PULSE_PARTICLE_COUNT; i++) {
            const pU = clamp01(travelU - lagOffsets[i])
            if (pU <= 0.005) continue
            evalPathPoint(pU, ptA)
            const spr = atlas.sprites[spriteIdxArr[i]]
            if (!spr) continue
            const tailFade = 1 - (i / PULSE_PARTICLE_COUNT) * 0.72
            const endFade = hasRealTarget ? 1 - clamp01((pU - 0.88) / 0.12) * 0.82 : 1 - rawU * 0.45
            const alpha = tailFade * endFade * 0.92
            if (alpha <= 0.02) continue
            const sz = sizeArr[i]
            rctx.globalAlpha = alpha
            rctx.drawImage(spr, ptA[0] - sz * 0.5, ptA[1] - sz * 0.5, sz, sz)
          }
          rctx.restore()
        }

        // 2. 无真实目标元素：优雅退化为干净整框封边掠光，严禁对着空白灰地画六角锁框炸焊点
        if (!hasRealTarget) {
          if (rawU >= 0.58) {
            drawEdgeSealGlint(rctx, bakedContour, clamp01((rawU - 0.58) / 0.42), atlas, ptA, 0.78)
          }
          return !totalDone
        }

        // 3. 真实目标图标双层锐利六角锁框 + 焊点 + 同源合并六角扩环脉冲
        if (elapsedMs >= PULSE_DURATION_MS * 0.56) {
          const lockStartMs = PULSE_DURATION_MS * 0.56
          const lockSpanMs = Math.max(100, totalDurationMs - lockStartMs)
          const lockU = clamp01((elapsedMs - lockStartMs) / lockSpanMs)
          const lockEnv =
            lockU < 0.22
              ? easeOutCubic(lockU / 0.22)
              : lockU > 0.64
                ? clamp01(1 - (lockU - 0.64) / 0.36)
                : 1
          const baseR = Math.min(11, Math.max(8.5, Math.min(safeRect.height * 0.36, 11)))
          const shrink = lockU > 0.64 ? 1 - ((lockU - 0.64) / 0.36) * 0.08 : 1
          drawMiniHexLockBox(rctx, targetX, targetY, baseR * shrink, lockEnv, atlas, semanticTint)

          const mergeElapsed = elapsedMs - mergePulseStartMs
          const isMergePulse = mergeElapsed >= 0 && mergeElapsed <= MERGE_PULSE_MS
          if (isMergePulse) {
            const mu = clamp01(mergeElapsed / MERGE_PULSE_MS)
            const ringR = baseR * (0.9 + mu * 0.95)
            drawHexPulseRing(rctx, targetX, targetY, ringR, (1 - mu) * 0.92, atlas, 1.35)
          }

          const initialWeld = lockU >= 0.05 && lockU <= 0.4
          if (atlas.spriteWeld && (initialWeld || isMergePulse)) {
            const wEnv = isMergePulse
              ? clamp01(1 - mergeElapsed / MERGE_PULSE_MS)
              : Math.sin(((lockU - 0.05) / 0.35) * Math.PI)
            const sz = isMergePulse ? 16 : 14
            rctx.save()
            rctx.globalAlpha = wEnv * 0.88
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

/** 创建底缘微晶余烬倒计时钩子（带深石墨暗衬层，亮白桌面同样清晰克制且避让圆角端盖）。 */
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
    const padX = sr ? sr.left + 8 : Math.min(20, width * 0.09)
    const rightX = sr ? Math.min(width - 6, sr.left + sr.width - 8) : width - padX
    const trackLen = Math.max(12, rightX - padX)
    const emberX = padX + trackLen * ratio
    const emberY = Math.min(height - 2.0, (state.topShellHeight ?? height) - 2.0)

    const pulse = state.paused ? 0.68 + 0.32 * Math.sin(nowMs * 0.005) : 1

    ctx.save()
    ctx.lineCap = 'round'

    // 深石墨暗衬底线，确保纯白亮底桌面清晰可辨
    ctx.globalAlpha = 0.42 * pulse
    ctx.strokeStyle = atlas.emberContrastCss
    ctx.lineWidth = 2.4
    ctx.beginPath()
    ctx.moveTo(padX, emberY)
    ctx.lineTo(emberX, emberY)
    ctx.stroke()

    ctx.globalAlpha = 0.8 * pulse
    ctx.strokeStyle = atlas.emberTrackCss
    ctx.lineWidth = 1.3
    ctx.beginPath()
    ctx.moveTo(padX, emberY)
    ctx.lineTo(emberX, emberY)
    ctx.stroke()

    if (atlas.spriteCore) {
      const sz = 9 * (0.92 + 0.12 * pulse)
      ctx.globalAlpha = 0.94 * pulse
      ctx.drawImage(atlas.spriteCore, emberX - sz * 0.5, emberY - sz * 0.5, sz, sz)
    }
    ctx.restore()
  }
}
