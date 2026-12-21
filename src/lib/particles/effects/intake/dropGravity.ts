/**
 * 场景 3：`intake.dropGravity` —— 文件拖入中转站「立体双线六角捕获舱 + 完整 380ms 坍缩封口」。
 *
 * 视觉与物理特性：
 * - 悬停捕获态（`mode === 'hover'`，P5）：
 *   16 颗钛银微粒沿内缩轮廓顺时针巡航，使用 3 点折线贴合圆角轨迹（杜绝斜向穿角直线），
 *   四角配清晰呼吸双线六角捕获节点，命中态流速 ×1.45 且亮度上浮 35%；
 * - 松手投放态（`mode === 'drop'`，完整 380ms，P5）：
 *   0%–62% 向心正六边形蜂巢窄带波前（`perimeter-in`，11px 单元）+ 36 颗向心彗星微粒；
 *   48%–80% 中心 22px 锐利十字星焊点 + 六角扩环脉冲；
 *   62%–100% 沿圆角投递框连续银白封口掠光；
 * - 移开取消态（`mode === 'leave'`，160ms，P5）：柔和外散淡出，无中心焊点。
 */
import {
  bakeNanoContour,
  clamp01,
  drawDynamicHexWavefront,
  drawEdgeSealGlint,
  drawHexPulseRing,
  drawMiniHexLockBox,
  easeOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  sampleBakedContour,
  sampleCapsulePerimeter,
  type NanoBakedContour,
} from '../../nanoPrimitives'
import type {
  ContinuousParticleHook,
  DropGravityBounds,
  DropGravityPayload,
  ParticleEffectDefinition,
} from '../../types'

const HOVER_PARTICLE_COUNT = 16
const DROP_PARTICLE_COUNT = 36
const DROP_DURATION_MS = 380
const MAX_DROP_HEX_PLATES = 136

function resolveEffectiveBounds(
  bounds: DropGravityBounds | undefined,
  canvasW: number,
  canvasH: number
): DropGravityBounds {
  if (
    bounds &&
    Number.isFinite(bounds.left) &&
    Number.isFinite(bounds.top) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height) &&
    bounds.width >= 8 &&
    bounds.height >= 8 &&
    bounds.left >= -0.5 &&
    bounds.top >= -0.5 &&
    bounds.left + bounds.width <= canvasW + 0.5 &&
    bounds.top + bounds.height <= canvasH + 0.5
  ) {
    return bounds
  }
  return { left: 2, top: 2, width: Math.max(8, canvasW - 4), height: Math.max(8, canvasH - 4) }
}

export interface DropHoverFieldState {
  receiving: boolean
  pointerRatioX: number
  bounds?: DropGravityBounds
  frameRadius?: number
  theme?: string
}

/** 创建拖放悬停期间的持续纳米捕获舱渲染钩子（3 点贴角曲线尾迹 + 双线六角角标）。 */
export function createDropGravityField(
  getState: () => DropHoverFieldState
): ContinuousParticleHook {
  const fracArr = new Float32Array(HOVER_PARTICLE_COUNT)
  const sizeArr = new Float32Array(HOVER_PARTICLE_COUNT)
  const spriteIdxArr = new Uint8Array(HOVER_PARTICLE_COUNT)
  const p0 = new Float32Array(2)
  const p1 = new Float32Array(2)
  const p2 = new Float32Array(2)

  for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
    fracArr[i] = i / HOVER_PARTICLE_COUNT
    sizeArr[i] = i % 4 === 0 ? 7.8 : 6.0 + hash01(i * 17.3) * 1.6
    spriteIdxArr[i] = i % 4 === 0 ? 0 : i % 3 === 0 ? 2 : 1
  }

  return (ctx, dtSec, nowMs, width, height) => {
    if (width <= 8 || height <= 8) return
    const state = getState()
    const b = resolveEffectiveBounds(state.bounds, width, height)
    const receiving = state.receiving
    const radius = Math.max(6, Math.min(state.frameRadius ?? 11, b.width * 0.4, b.height * 0.45))
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(state.theme, dpr)

    const breath = 0.5 + 0.5 * Math.sin((nowMs / 2200) * Math.PI * 2)
    const speed = (receiving ? 0.29 : 0.2) * dtSec
    const ptrX = b.left + b.width * Math.max(0.12, Math.min(0.88, state.pointerRatioX))
    const ptrY = b.top + b.height * 0.5
    const pull = receiving ? 0.14 : 0.05

    const inset = 3.0
    const rx = b.left + inset
    const ry = b.top + inset
    const rw = Math.max(8, b.width - inset * 2)
    const rh = Math.max(8, b.height - inset * 2)
    const innerR = Math.max(4, radius - inset)

    ctx.save()
    ctx.beginPath()
    ctx.rect(b.left, b.top, b.width, b.height)
    ctx.clip()

    // 1. 立体双线六角捕获角标
    const cornerAlpha = (0.48 + 0.28 * breath) * (receiving ? 1.35 : 1)
    const cornerOffX = Math.min(11, rw * 0.12)
    const cornerOffY = Math.min(10, rh * 0.22)
    const nodeR = Math.min(7.2, Math.max(5.0, rh * 0.15))
    drawMiniHexLockBox(ctx, rx + cornerOffX, ry + cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + rw - cornerOffX, ry + cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + cornerOffX, ry + rh - cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + rw - cornerOffX, ry + rh - cornerOffY, nodeR, cornerAlpha, atlas)

    // 2. 16 颗彗星微粒沿内缩轮廓顺时针巡航（2 段 3 点贴角折线尾迹，不穿角切直）
    ctx.lineCap = 'round'
    ctx.lineWidth = 1.25
    ctx.strokeStyle = receiving ? atlas.trailSnapCss : atlas.orbitTrailCss
    ctx.beginPath()
    for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
      fracArr[i] = (fracArr[i] + speed) % 1
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, fracArr[i], p0)
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, (fracArr[i] - 0.012 + 1) % 1, p1)
      ctx.moveTo(p0[0] + (ptrX - p0[0]) * pull, p0[1] + (ptrY - p0[1]) * pull)
      ctx.lineTo(p1[0] + (ptrX - p1[0]) * pull, p1[1] + (ptrY - p1[1]) * pull)
    }
    ctx.stroke()

    ctx.lineWidth = 0.65
    ctx.strokeStyle = receiving ? atlas.trailSnapTailCss : atlas.trailAscentTailCss
    ctx.beginPath()
    for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, (fracArr[i] - 0.012 + 1) % 1, p1)
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, (fracArr[i] - 0.028 + 1) % 1, p2)
      ctx.moveTo(p1[0] + (ptrX - p1[0]) * pull, p1[1] + (ptrY - p1[1]) * pull)
      ctx.lineTo(p2[0] + (ptrX - p2[0]) * pull, p2[1] + (ptrY - p2[1]) * pull)
    }
    ctx.stroke()

    ctx.globalCompositeOperation = 'source-over'
    for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, fracArr[i], p0)
      const x = p0[0] + (ptrX - p0[0]) * pull
      const y = p0[1] + (ptrY - p0[1]) * pull
      const spr = atlas.sprites[spriteIdxArr[i]]
      if (!spr) continue
      const sz = sizeArr[i] * (receiving ? 1.1 : 0.98)
      ctx.globalAlpha = (receiving ? 0.9 : 0.64) * (0.76 + 0.24 * breath)
      ctx.drawImage(spr, x - sz * 0.5, y - sz * 0.5, sz, sz)
    }

    ctx.restore()
  }
}

export const dropGravityEffect: ParticleEffectDefinition<'intake.dropGravity'> = {
  id: 'intake.dropGravity',
  category: 'intake',
  label: '文件拖放纳米捕获与封口',
  emit(ctx, payload: DropGravityPayload) {
    const { width, height, theme, runScene } = ctx
    if (width <= 8 || height <= 8) return

    if (payload.mode === 'hover') {
      const staticState: DropHoverFieldState = {
        receiving: Boolean(payload.receiving),
        pointerRatioX: payload.pointerRatioX ?? 0.5,
        bounds: payload.bounds,
        frameRadius: payload.frameRadius,
        theme,
      }
      const hook = createDropGravityField(() => {
        if (payload.getHoverState) {
          const live = payload.getHoverState()
          staticState.receiving = live.receiving
          staticState.pointerRatioX = live.pointerRatioX
          staticState.bounds = live.bounds
          staticState.frameRadius = live.frameRadius
        }
        return staticState
      })
      runScene({
        channel: 'intake.dropGravity',
        durationMs: Number.POSITIVE_INFINITY,
        persistent: true,
        render(rctx, _elapsedMs, dtSec, nowMs) {
          hook(rctx, dtSec, nowMs, width, height)
          return true
        },
      })
      return
    }

    if (payload.mode !== 'drop' && payload.mode !== 'leave') return

    const b = resolveEffectiveBounds(payload.bounds, width, height)
    const radius = Math.max(6, Math.min(payload.frameRadius ?? 11, b.width * 0.4, b.height * 0.45))
    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)
    const cx = b.left + b.width * 0.5
    const cy = b.top + b.height * 0.5

    if (payload.mode === 'leave') {
      const leaveDurMs = 160
      const leaveDurSec = leaveDurMs / 1000
      const pool = new NanoParticlePool(14)
      for (let i = 0; i < 14; i++) {
        sampleCapsulePerimeter(
          b.left + 3,
          b.top + 3,
          Math.max(8, b.width - 6),
          Math.max(8, b.height - 6),
          radius,
          false,
          i / 14,
          tmpXY
        )
        const dx = tmpXY[0] - cx
        const dy = tmpXY[1] - cy
        pool.setSlot({
          startX: tmpXY[0],
          startY: tmpXY[1],
          ctrlX: tmpXY[0] + dx * 0.06,
          ctrlY: tmpXY[1] + dy * 0.06,
          dstX: tmpXY[0] + dx * 0.12,
          dstY: tmpXY[1] + dy * 0.12,
          birthT: 0,
          arriveT: leaveDurSec * 0.9,
          size: 5.8,
          baseAlpha: 0.46,
          spriteIdx: 2,
          priority: 5,
        })
      }
      runScene({
        channel: 'intake.dropGravity',
        durationMs: leaveDurMs,
        render(rctx, elapsedMs) {
          const u = clamp01(elapsedMs / leaveDurMs)
          const tSec = elapsedMs / 1000
          pool.stepAll(tSec, tmpXY, 0.04)
          rctx.save()
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.02, 0.04, 1 - u)
          rctx.restore()
          return u < 1
        },
      })
      return
    }

    // 松手投放（drop）：完整 380ms 向心正六边形蜂巢收束 → 中心十字星焊点 + 六角扩环 → 银白封口掠光
    const durationMs = DROP_DURATION_MS
    const durSec = durationMs / 1000
    const pool = new NanoParticlePool(DROP_PARTICLE_COUNT)

    const sealBaked: NanoBakedContour = bakeNanoContour(
      {
        shape: 'floating',
        rect: { x: b.left, y: b.top, w: b.width, h: b.height, cornerRadius: radius },
      },
      96
    )

    for (let i = 0; i < DROP_PARTICLE_COUNT; i++) {
      const n1 = hash01(i * 31.17 + 4.3)
      const n2 = hash01(i * 67.41 + 9.1)
      sampleBakedContour(sealBaked, i / DROP_PARTICLE_COUNT, tmpXY)
      const sx = tmpXY[0]
      const sy = tmpXY[1]
      pool.setSlot({
        startX: sx,
        startY: sy,
        ctrlX: sx + (cx - sx) * 0.38 + (n1 - 0.5) * 14,
        ctrlY: sy + (cy - sy) * 0.38 + (n2 - 0.5) * 8,
        dstX: cx + (n1 - 0.5) * 4,
        dstY: cy + (n2 - 0.5) * 3,
        birthT: n2 * 0.025,
        arriveT: durSec * (0.44 + n1 * 0.14),
        driftAmp: 1.5,
        size: i % 4 === 0 ? 8.0 : 6.2 + n1 * 2.0,
        baseAlpha: 0.78 + n2 * 0.2,
        spriteIdx: i % 4 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
        flags: PARTICLE_FLAG_PERIMETER | (i % 4 === 0 ? PARTICLE_FLAG_WELD : 0),
        priority: 5,
      })
    }

    runScene({
      channel: 'intake.dropGravity',
      durationMs,
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / durationMs)
        const tSec = elapsedMs / 1000

        rctx.save()
        if (sealBaked.clipPath) rctx.clip(sealBaked.clipPath)

        // 1. 向心正六边形蜂巢收束波前（0%–62%）
        if (rawU <= 0.62) {
          const waveP = easeOutCubic(rawU / 0.62)
          drawDynamicHexWavefront(
            rctx,
            { x: b.left, y: b.top, w: b.width, h: b.height },
            waveP,
            {
              direction: 'perimeter-in',
              cellSize: 11,
              bandWidthPx: 40,
              opacityScale: 0.92 * (1 - rawU * 0.32),
              fillOpacityScale: 0.6,
              bevelOpacityScale: 1.0,
              maxActivePlates: MAX_DROP_HEX_PLATES,
            },
            atlas
          )
        }

        // 2. 36 颗向心彗星粒子
        pool.stepAll(tSec, tmpXY, 0.1)
        pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
        pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.02, 0.1)

        // 3. 中心 22px 锐利十字星焊点 + 正六边形扩环脉冲（48%–80%）
        if (rawU >= 0.48 && rawU <= 0.8) {
          const ringU = clamp01((rawU - 0.48) / 0.32)
          const wEnv = Math.sin(ringU * Math.PI)
          drawHexPulseRing(rctx, cx, cy, 8 + ringU * 20, wEnv * 0.82, atlas, 1.25)
          if (atlas.spriteWeld) {
            const sz = 22 * (0.9 + 0.18 * wEnv)
            rctx.globalAlpha = wEnv * 0.95
            rctx.drawImage(atlas.spriteWeld, cx - sz * 0.5, cy - sz * 0.5, sz, sz)
          }
        }

        rctx.restore()

        // 4. 全框连续银白封口掠光（62%–100%）
        if (rawU >= 0.62) {
          const sealU = clamp01((rawU - 0.62) / 0.38)
          drawEdgeSealGlint(rctx, sealBaked, sealU, atlas, tmpXY, 0.88)
        }

        return rawU < 1
      },
    })
  },
}
