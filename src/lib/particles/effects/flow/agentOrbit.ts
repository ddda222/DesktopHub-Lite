/**
 * 场景 6：`agent.orbitStream` —— 智能体后台运行「贴边 6 段彗星双编队 + 暖琥珀等待态 + 完成收束封光」。
 *
 * 视觉与物理特性：
 * - `working`（P1）：紧贴安全内缩轮廓，裁剪至 `bakedContour.clipPath`；采用 6 段逐点贴合轮廓折线
 *   （前 3 段 1.45px 亮银 + 后 3 段 0.7px 淡银，彻底消除 `floating` 左右圆角内斜向穿角直线）；
 * - `waiting` / `blocked`（P1）：真正切入高辨识暖琥珀金（`#f59e0b` / `#fbbf24` 内核、双段琥珀光丝与呼吸轮廓光带），
 *   与冷钛银 `working` 形成一眼可辨的状态区分；
 * - `complete`（P3，420ms）：若无真实目标槽位，收敛至顶脊中心安全区（严禁盲打糊盲右侧 68% 外设电量读数），
 *   带 Y 轴弧线张力的 24 颗彗星粒子 → 22px 锐利十字星焊点 + 六角扩环 → 封边银光 → 彻底 0 rAF 休眠。
 */
import {
  clamp01,
  drawEdgeSealGlint,
  drawHexPulseRing,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  sampleBakedContour,
} from '../../nanoPrimitives'
import type { AgentOrbitStreamPayload, ParticleEffectDefinition } from '../../types'

const ORBIT_FORMATION_SIZE = 6 // 对称双编队 × 6 = 12 颗
const TRAIL_SEG_STEP = 0.008
const COMPLETE_PARTICLES = 24
const COMPLETE_DURATION_MS = 420

function openContourEdgeFade(shape: string, frac: number): number {
  if (shape === 'floating') return 1
  if (frac < 0.1) return clamp01(frac / 0.1)
  if (frac > 0.9) return clamp01((1 - frac) / 0.1)
  return 1
}

export const agentOrbitStreamEffect: ParticleEffectDefinition<'agent.orbitStream'> = {
  id: 'agent.orbitStream',
  category: 'flow',
  label: '智能体轨道充能流与完成封光',
  emit(ctx, payload: AgentOrbitStreamPayload) {
    const { width, height, bakedContour, theme, runScene, getOrbitPhase, setOrbitPhase } = ctx
    if (width <= 8 || height <= 8) return
    if (payload.phase === 'idle') return

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const curXY = new Float32Array(2)
    const prevXY = new Float32Array(2)
    const shape = bakedContour.spec.shape

    // 1. 完成跃迁（busy -> idle）：420ms 带 Y 轴弧线张力收束封光（无真实目标时落顶脊安全中心）
    if (payload.phase === 'complete') {
      const startPhase = getOrbitPhase()
      const hasRealTarget =
        typeof payload.targetX === 'number' &&
        typeof payload.targetY === 'number' &&
        Number.isFinite(payload.targetX) &&
        Number.isFinite(payload.targetY)
      const rect = bakedContour.spec.rect
      const targetX = hasRealTarget ? (payload.targetX as number) : rect.x + rect.w * 0.5
      const targetY = hasRealTarget
        ? (payload.targetY as number)
        : rect.y + (shape === 'floating' ? 5.5 : 4.5)
      const durSec = COMPLETE_DURATION_MS / 1000
      const pool = new NanoParticlePool(COMPLETE_PARTICLES)

      for (let i = 0; i < COMPLETE_PARTICLES; i++) {
        const frac = (startPhase + i / COMPLETE_PARTICLES) % 1
        const n1 = hash01(i * 23.17 + 1.9)
        const bowSign = i % 2 === 0 ? 1 : -1
        sampleBakedContour(bakedContour, frac, curXY)
        const sx = curXY[0]
        const sy = curXY[1]
        pool.setSlot({
          startX: sx,
          startY: sy,
          ctrlX: sx + (targetX - sx) * 0.42 + (n1 - 0.5) * 14,
          ctrlY: sy + (targetY - sy) * 0.36 + bowSign * (9 + n1 * 9),
          dstX: targetX,
          dstY: targetY,
          birthT: n1 * 0.028,
          arriveT: durSec * (0.46 + n1 * 0.14),
          driftAmp: 1.4,
          size: i % 4 === 0 ? 7.8 : 5.8 + n1 * 1.8,
          baseAlpha: 0.72 + n1 * 0.24,
          spriteIdx: i % 4 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
          flags: PARTICLE_FLAG_PERIMETER | (i % 5 === 0 ? PARTICLE_FLAG_WELD : 0),
          priority: 3,
        })
      }

      runScene({
        channel: 'receipt.inPlaceWipe',
        durationMs: COMPLETE_DURATION_MS,
        render(rctx, elapsedMs) {
          const rawU = clamp01(elapsedMs / COMPLETE_DURATION_MS)
          const tSec = elapsedMs / 1000

          pool.stepAll(tSec, curXY, 0.12)
          rctx.save()
          if (bakedContour.clipPath) rctx.clip(bakedContour.clipPath)
          pool.drawTrailsBatched(rctx, tSec, atlas, curXY)
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.02, 0.12)

          // 锐利 22px 机械十字星焊点 + 正六边形扩环（46%..82%）
          if (rawU >= 0.46 && rawU <= 0.82) {
            const wU = clamp01((rawU - 0.46) / 0.36)
            const wEnv = Math.sin(wU * Math.PI)
            drawHexPulseRing(rctx, targetX, targetY, 6 + wU * 14, wEnv * 0.76, atlas, 1.15)
            if (atlas.spriteWeld) {
              const sz = 22 * (0.9 + 0.15 * wEnv)
              rctx.globalAlpha = wEnv * 0.94
              rctx.drawImage(atlas.spriteWeld, targetX - sz * 0.5, targetY - sz * 0.5, sz, sz)
            }
          }
          rctx.restore()

          if (rawU >= 0.62) {
            const sealU = clamp01((rawU - 0.62) / 0.38)
            drawEdgeSealGlint(rctx, bakedContour, sealU, atlas, curXY, 0.86)
          }

          return rawU < 1
        },
      })
      return
    }

    // 2. 运行中 / 等待拍板：P1 对称双编队贴边巡航（6 段轮廓折线尾迹，零穿角直线）
    const isWaiting = payload.phase === 'waiting' || payload.phase === 'blocked'
    const basePeriodSec = Math.max(3.2, Math.min(5.4, bakedContour.perimeter / 180))
    const speedPerSec = (1 / basePeriodSec) * (isWaiting ? 0.75 : 1)

    runScene({
      channel: 'agent.orbitStream',
      durationMs: Number.POSITIVE_INFINITY,
      persistent: true,
      render(rctx, _elapsedMs, dtSec, nowMs) {
        const nextPhase = (getOrbitPhase() + speedPerSec * dtSec) % 1
        setOrbitPhase(nextPhase)
        const breath = isWaiting ? 0.68 + 0.32 * Math.sin(nowMs * 0.004) : 1

        rctx.save()
        if (bakedContour.clipPath) rctx.clip(bakedContour.clipPath)

        // waiting / blocked 态叠加暖琥珀呼吸轮廓光带
        if (isWaiting && bakedContour.strokePath) {
          rctx.globalAlpha = 0.34 * breath
          rctx.strokeStyle = atlas.amberRimCss
          rctx.lineWidth = 1.15
          rctx.stroke(bakedContour.strokePath)
        }

        // 前 3 段高亮贴核光丝
        rctx.lineCap = 'round'
        rctx.lineJoin = 'round'
        rctx.lineWidth = isWaiting ? 1.6 : 1.45
        rctx.strokeStyle = isWaiting ? atlas.amberTrailFrontCss : atlas.orbitTrailCss
        rctx.beginPath()
        for (let squad = 0; squad < 2; squad++) {
          const headFrac = (nextPhase + squad * 0.5) % 1
          let moved = false
          for (let seg = 0; seg <= 3; seg++) {
            const rawF = headFrac - seg * TRAIL_SEG_STEP
            if (shape !== 'floating' && (rawF < 0.04 || rawF > 0.96)) {
              moved = false
              continue
            }
            const f = ((rawF % 1) + 1) % 1
            sampleBakedContour(bakedContour, f, curXY)
            if (!moved) {
              rctx.moveTo(curXY[0], curXY[1])
              moved = true
            } else {
              rctx.lineTo(curXY[0], curXY[1])
            }
          }
        }
        rctx.stroke()

        // 后 3 段渐隐细尾丝
        rctx.lineWidth = isWaiting ? 0.8 : 0.7
        rctx.strokeStyle = isWaiting ? atlas.amberTrailTailCss : atlas.trailAscentTailCss
        rctx.beginPath()
        for (let squad = 0; squad < 2; squad++) {
          const headFrac = (nextPhase + squad * 0.5) % 1
          let moved = false
          for (let seg = 3; seg <= 6; seg++) {
            const rawF = headFrac - seg * TRAIL_SEG_STEP
            if (shape !== 'floating' && (rawF < 0.04 || rawF > 0.96)) {
              moved = false
              continue
            }
            const f = ((rawF % 1) + 1) % 1
            sampleBakedContour(bakedContour, f, prevXY)
            if (!moved) {
              rctx.moveTo(prevXY[0], prevXY[1])
              moved = true
            } else {
              rctx.lineTo(prevXY[0], prevXY[1])
            }
          }
        }
        rctx.stroke()

        // 对称双编队 12 颗微粒贴图
        rctx.globalCompositeOperation = 'source-over'
        for (let squad = 0; squad < 2; squad++) {
          const baseHead = (nextPhase + squad * 0.5) % 1
          for (let i = 0; i < ORBIT_FORMATION_SIZE; i++) {
            const rawF = baseHead - i * 0.011
            if (shape !== 'floating' && (rawF < 0 || rawF > 1)) continue
            const f = ((rawF % 1) + 1) % 1
            const edgeFade = openContourEdgeFade(shape, f)
            if (edgeFade <= 0.02) continue
            sampleBakedContour(bakedContour, f, curXY)

            if (isWaiting) {
              const alpha = (0.9 - i * 0.1) * breath * edgeFade
              if (i === 0 && atlas.spriteAmberHalo) {
                const hSz = 18
                rctx.globalAlpha = 0.52 * breath * edgeFade
                rctx.drawImage(atlas.spriteAmberHalo, curXY[0] - hSz * 0.5, curXY[1] - hSz * 0.5, hSz, hSz)
              }
              const spr = i <= 2 ? (atlas.spriteAmberCore ?? atlas.spriteCore) : (atlas.spriteWarmTint ?? atlas.sprites[1])
              if (!spr) continue
              const sz = i === 0 ? 9.6 : Math.max(4.4, 7.6 - i * 0.65)
              rctx.globalAlpha = Math.max(0.14, alpha)
              rctx.drawImage(spr, curXY[0] - sz * 0.5, curXY[1] - sz * 0.5, sz, sz)
            } else {
              const sprIdx: 0 | 1 | 2 = i === 0 ? 0 : i >= 4 ? 2 : 1
              const spr = atlas.sprites[sprIdx]
              if (!spr) continue
              const alpha = (0.9 - i * 0.11) * edgeFade
              const sz = i === 0 ? 9.0 : Math.max(4.2, 7.2 - i * 0.6)
              rctx.globalAlpha = Math.max(0.14, alpha)
              rctx.drawImage(spr, curXY[0] - sz * 0.5, curXY[1] - sz * 0.5, sz, sz)
            }
          }
        }

        rctx.restore()
        return true
      },
    })
  },
}
