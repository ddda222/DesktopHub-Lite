/**
 * 场景 6：`agent.orbitStream` —— 智能体后台运行「低频轨道充能流 + 完成收束封光」。
 *
 * 视觉与物理特性：
 * - 运行中低频巡航（P1 常驻最低优先级，基于预烘焙 `bakedContour` LUT 查表，单帧 `< 0.08ms`）：
 *   - 相位严格读写 `ctx.getOrbitPhase()` / `ctx.setOrbitPhase()`，高优压制恢复与状态切换 100% 连续零跳变；
 *   - 周期按轮廓周长自适应 `clamp(3.2s, 5.4s, perimeter / 180)`，`waiting`/`blocked` 降速为 `0.75×` 并叠加极淡暖珍珠琥珀呼吸晕；
 *   - `notch`/`split` 贴顶开放轮廓在两端 `[0..0.06]` 与 `[0.94..1]` 做平滑淡入淡出，绝不画 `y = 0` 顶边或跨屏拉线；
 * - 任务完成收束封光（`phase === 'complete'`，400ms，P3）：
 *   - 24 颗微粒从当前连续轨道相位出发磁吸收拢至右侧 Orca 机器人槽位 + 20px 暖银焊点 + 预烘焙 `drawEdgeSealGlint` 封边掠光。
 */
import {
  clamp01,
  drawEdgeSealGlint,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  sampleBakedContour,
} from '../../nanoPrimitives'
import type { AgentOrbitStreamPayload, ParticleEffectDefinition } from '../../types'

const ORBIT_FORMATION_SIZE = 6 // 对称双编队 × 6 = 12 颗
const COMPLETE_PARTICLES = 24
const COMPLETE_DURATION_MS = 400

function openContourEdgeFade(shape: string, frac: number): number {
  if (shape === 'floating') return 1
  if (frac < 0.06) return clamp01(frac / 0.06)
  if (frac > 0.94) return clamp01((1 - frac) / 0.06)
  return 1
}

export const agentOrbitStreamEffect: ParticleEffectDefinition<'agent.orbitStream'> = {
  id: 'agent.orbitStream',
  category: 'flow',
  label: '智能体轨道充能流与完成封光',
  emit(ctx, payload: AgentOrbitStreamPayload) {
    const { width, height, bakedContour, safeRect, theme, runScene, getOrbitPhase, setOrbitPhase } = ctx
    if (width <= 8 || height <= 8) return
    if (payload.phase === 'idle') return

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const curXY = new Float32Array(2)
    const prevXY = new Float32Array(2)

    // 1. 完成跃迁（busy -> idle）：400ms 一次性收束封光（从当前连续相位起步）
    if (payload.phase === 'complete') {
      const startPhase = getOrbitPhase()
      const targetX = payload.targetX ?? safeRect.left + Math.max(18, safeRect.width - 24)
      const targetY = payload.targetY ?? safeRect.top + safeRect.height * 0.5
      const durSec = COMPLETE_DURATION_MS / 1000
      const pool = new NanoParticlePool(COMPLETE_PARTICLES)

      for (let i = 0; i < COMPLETE_PARTICLES; i++) {
        const frac = (startPhase + i / COMPLETE_PARTICLES) % 1
        const n1 = hash01(i * 23.17 + 1.9)
        sampleBakedContour(bakedContour, frac, curXY)
        const sx = curXY[0]
        const sy = curXY[1]
        pool.setSlot({
          startX: sx,
          startY: sy,
          ctrlX: sx + (targetX - sx) * 0.42 + (n1 - 0.5) * 14,
          ctrlY: sy + (targetY - sy) * 0.36,
          dstX: targetX,
          dstY: targetY,
          birthT: n1 * 0.03,
          arriveT: durSec * (0.48 + n1 * 0.14),
          driftAmp: 1.4,
          size: i % 4 === 0 ? 7.8 : 5.8 + n1 * 1.8,
          baseAlpha: 0.68 + n1 * 0.26,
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

          pool.stepAll(tSec, curXY, 0.14)
          rctx.save()
          pool.drawTrailsBatched(rctx, tSec, atlas, curXY)
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.02, 0.14)

          // 中心 20px 暖银十字星焊点（48%..82%）
          if (atlas.spriteWeld && rawU >= 0.48 && rawU <= 0.82) {
            const wEnv = Math.sin(((rawU - 0.48) / 0.34) * Math.PI)
            const sz = 20
            rctx.globalAlpha = wEnv * 0.88
            rctx.drawImage(atlas.spriteWeld, targetX - sz * 0.5, targetY - sz * 0.5, sz, sz)
          }
          rctx.restore()

          // 尾段封边掠光（直接复用预烘焙 bakedContour）
          if (rawU >= 0.62) {
            const sealU = clamp01((rawU - 0.62) / 0.38)
            drawEdgeSealGlint(rctx, bakedContour, sealU, atlas, curXY, 0.82)
          }

          return rawU < 1
        },
      })
      return
    }

    // 2. 运行中 / 等待拍板：P1 低频对称双编队轨道充能流（严格共享调度器连续相位）
    const isWaiting = payload.phase === 'waiting' || payload.phase === 'blocked'
    const basePeriodSec = Math.max(3.2, Math.min(5.4, bakedContour.perimeter / 180))
    const speedPerSec = (1 / basePeriodSec) * (isWaiting ? 0.75 : 1)
    const shape = bakedContour.spec.shape

    runScene({
      channel: 'agent.orbitStream',
      durationMs: Number.POSITIVE_INFINITY,
      persistent: true,
      render(rctx, _elapsedMs, dtSec, nowMs) {
        const nextPhase = (getOrbitPhase() + speedPerSec * dtSec) % 1
        setOrbitPhase(nextPhase)
        const breath = isWaiting ? 0.68 + 0.32 * Math.sin(nowMs * 0.004) : 1

        // 1 次合批微细尾迹
        rctx.save()
        rctx.lineCap = 'round'
        rctx.lineWidth = 1.0
        rctx.strokeStyle = atlas.orbitTrailCss
        rctx.beginPath()
        for (let squad = 0; squad < 2; squad++) {
          const headFrac = (nextPhase + squad * 0.5) % 1
          const tailFrac = (headFrac - 0.055 + 1) % 1
          if (shape !== 'floating' && (headFrac < 0.06 || headFrac > 0.94)) continue
          sampleBakedContour(bakedContour, headFrac, curXY)
          sampleBakedContour(bakedContour, tailFrac, prevXY)
          rctx.moveTo(curXY[0], curXY[1])
          rctx.lineTo(prevXY[0], prevXY[1])
        }
        rctx.stroke()

        // 对称双编队 12 颗微粒贴图（alpha 0.28..0.68，贴顶开放轮廓两端柔和淡入淡出）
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

            const sprIdx: 0 | 1 | 2 = i === 0 ? 0 : i >= 4 ? 2 : 1
            const spr = atlas.sprites[sprIdx]
            if (!spr) continue

            const alpha = (0.68 - i * 0.08) * breath * edgeFade
            const sz = i === 0 ? 7.6 : 6.2 - i * 0.5
            rctx.globalAlpha = Math.max(0.08, alpha)
            rctx.drawImage(spr, curXY[0] - sz * 0.5, curXY[1] - sz * 0.5, sz, sz)

            // waiting / blocked 态在两队头粒叠加极淡暖珍珠琥珀呼吸晕（<= 0.22）
            if (isWaiting && i === 0 && atlas.spriteWarmTint) {
              const wSz = 14
              rctx.globalAlpha = 0.22 * breath * edgeFade
              rctx.drawImage(atlas.spriteWarmTint, curXY[0] - wSz * 0.5, curXY[1] - wSz * 0.5, wSz, wSz)
            }
          }
        }
        rctx.restore()
        return true
      },
    })
  },
}
