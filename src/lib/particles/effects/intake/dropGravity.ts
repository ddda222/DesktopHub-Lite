/**
 * 场景 3：`intake.dropGravity` —— 文件拖入中转站「纳米捕获舱 + 坍缩封口」。
 *
 * 视觉与物理特性：
 * - 悬停捕获态（`mode === 'hover'` 接入 P5 调度器，自动挂起 P1 轨道流并抢占 P2–P4）：
 *   16 颗钛银微粒沿 `dropZoneParticleRect` 内缩轮廓顺时针巡航 + 四角呼吸微晶六角捕获节点；
 *   命中态（`receiving === true`）流速 ×1.45、角标亮度上浮 35% 并随 `pointerRatioX` 偏折；
 *   全程零 `colorWithAlpha` 帧内拼串、零 `ctx.arc` 堆叠光晕，全部走离屏精灵 `drawImage`；
 * - 松手投放态（`mode === 'drop'`，320ms，P5）：
 *   32 颗钛银微粒 + 28 片向心收缩甲片（前沿朝内正确高光）+ 中心 22px 暖银十字星焊点 + 预烘焙圆角封口掠光；
 * - 移开取消态（`mode === 'leave'`，160ms，P5）：不触发中心焊点，柔和外散淡出归零；
 * - 保留 `createDropGravityField` 导出签名兼容（内部共用同一渲染逻辑）。
 */
import {
  bakeNanoContour,
  buildPlateGrid,
  clamp01,
  createPlateGridBuffers,
  drawEdgeSealGlint,
  drawMiniHexLockBox,
  drawPlateWavefront,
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
const DROP_PARTICLE_COUNT = 32
const DROP_PLATE_COUNT = 28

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

/** 创建拖放悬停期间的持续纳米捕获舱渲染钩子（0 帧内字符串拼接、0 ctx.arc 光晕）。 */
export function createDropGravityField(
  getState: () => DropHoverFieldState
): ContinuousParticleHook {
  const fracArr = new Float32Array(HOVER_PARTICLE_COUNT)
  const sizeArr = new Float32Array(HOVER_PARTICLE_COUNT)
  const spriteIdxArr = new Uint8Array(HOVER_PARTICLE_COUNT)
  const curXY = new Float32Array(2)
  const prevXY = new Float32Array(2)

  for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
    fracArr[i] = i / HOVER_PARTICLE_COUNT
    sizeArr[i] = i % 4 === 0 ? 7.6 : 5.8 + hash01(i * 17.3) * 1.6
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

    const inset = 2.5
    const rx = b.left + inset
    const ry = b.top + inset
    const rw = Math.max(8, b.width - inset * 2)
    const rh = Math.max(8, b.height - inset * 2)
    const innerR = Math.max(4, radius - inset)

    ctx.save()
    ctx.beginPath()
    ctx.rect(b.left, b.top, b.width, b.height)
    ctx.clip()

    // 1. 四角呼吸微晶六角捕获节点（receiving 时亮度上浮 35%）
    const cornerAlpha = (0.32 + 0.26 * breath) * (receiving ? 1.35 : 1)
    const cornerOffX = Math.min(10, rw * 0.12)
    const cornerOffY = Math.min(9, rh * 0.22)
    const nodeR = Math.min(6.5, Math.max(4.5, rh * 0.14))
    drawMiniHexLockBox(ctx, rx + cornerOffX, ry + cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + rw - cornerOffX, ry + cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + cornerOffX, ry + rh - cornerOffY, nodeR, cornerAlpha, atlas)
    drawMiniHexLockBox(ctx, rx + rw - cornerOffX, ry + rh - cornerOffY, nodeR, cornerAlpha, atlas)

    // 2. 16 颗钛银粒子沿内缩轮廓顺时针巡航（1 次合批尾迹 + 离屏精灵贴图）
    ctx.lineCap = 'round'
    ctx.lineWidth = 1.05
    ctx.strokeStyle = receiving ? atlas.trailSnapCss : atlas.trailAscentCss
    ctx.beginPath()
    for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
      fracArr[i] = (fracArr[i] + speed) % 1
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, fracArr[i], curXY)
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, (fracArr[i] - 0.018 + 1) % 1, prevXY)

      const x = curXY[0] + (ptrX - curXY[0]) * pull
      const y = curXY[1] + (ptrY - curXY[1]) * pull
      const px = prevXY[0] + (ptrX - prevXY[0]) * pull
      const py = prevXY[1] + (ptrY - prevXY[1]) * pull
      const dx = x - px
      const dy = y - py
      const d = Math.hypot(dx, dy)
      if (d > 0.2) {
        const len = Math.min(7, Math.max(4, d * 1.2))
        ctx.moveTo(x, y)
        ctx.lineTo(x - (dx / d) * len, y - (dy / d) * len)
      }
    }
    ctx.stroke()

    ctx.globalCompositeOperation = 'source-over'
    for (let i = 0; i < HOVER_PARTICLE_COUNT; i++) {
      sampleCapsulePerimeter(rx, ry, rw, rh, innerR, false, fracArr[i], curXY)
      const x = curXY[0] + (ptrX - curXY[0]) * pull
      const y = curXY[1] + (ptrY - curXY[1]) * pull
      const spr = atlas.sprites[spriteIdxArr[i]]
      if (!spr) continue
      const sz = sizeArr[i] * (receiving ? 1.08 : 0.96)
      ctx.globalAlpha = (receiving ? 0.86 : 0.56) * (0.72 + 0.28 * breath)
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

    // 悬停捕获态：正式提交 P5 持久任务至 NanoScheduler（自动挂起 P1 轨道流并抢占 P2–P4）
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

    // 移开取消（leave）：160ms 外散淡出，无中心焊点
    if (payload.mode === 'leave') {
      const leaveDurMs = 160
      const leaveDurSec = leaveDurMs / 1000
      const pool = new NanoParticlePool(14)
      for (let i = 0; i < 14; i++) {
        sampleCapsulePerimeter(
          b.left + 2,
          b.top + 2,
          Math.max(8, b.width - 4),
          Math.max(8, b.height - 4),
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
          baseAlpha: 0.42,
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

    // 松手投放（drop）：320ms 坍缩封口（预烘焙轮廓 LUT 与 Path2D，帧内 0 分配）
    const durationMs = 320
    const durSec = durationMs / 1000
    const pool = new NanoParticlePool(DROP_PARTICLE_COUNT)
    const plates = createPlateGridBuffers(DROP_PLATE_COUNT)
    const plateCount = buildPlateGrid(
      { x: b.left, y: b.top, w: b.width, h: b.height },
      { maxPlates: DROP_PLATE_COUNT, direction: 'perimeter-in' },
      plates
    )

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
        birthT: n2 * 0.03,
        arriveT: durSec * (0.48 + n1 * 0.14),
        driftAmp: 1.5,
        size: i % 4 === 0 ? 8.0 : 6.2 + n1 * 2.0,
        baseAlpha: 0.72 + n2 * 0.24,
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

        // 1. 边缘向心收缩微晶甲片（通透镀层 + 正确朝内单侧高光）
        if (rawU <= 0.68) {
          const waveP = easeOutCubic(rawU / 0.68)
          drawPlateWavefront(
            rctx,
            plates,
            plateCount,
            waveP,
            {
              bandBack: -0.2,
              bandFront: 0.08,
              bevel: 2.4,
              midX: cx,
              direction: 'perimeter-in',
              opacityScale: 0.78 * (1 - rawU * 0.45),
              fillOpacityScale: 0.38,
              bevelOpacityScale: 1.0,
            },
            atlas
          )
        }

        // 2. 32 颗向心加速坍缩粒子（0%..72%）
        pool.stepAll(tSec, tmpXY, 0.12)
        pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
        pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.02, 0.12)

        // 3. 中心 22px 暖银十字星焊点咬合（52%..82%）
        if (atlas.spriteWeld && rawU >= 0.52 && rawU <= 0.82) {
          const wEnv = Math.sin(((rawU - 0.52) / 0.3) * Math.PI)
          const sz = 22 * (0.88 + 0.2 * wEnv)
          rctx.globalAlpha = wEnv * 0.92
          rctx.drawImage(atlas.spriteWeld, cx - sz * 0.5, cy - sz * 0.5, sz, sz)
        }

        rctx.restore()

        // 4. 沿圆角投递框单次扫过银白封口微光（直接复用预烘焙 sealBaked）
        if (rawU >= 0.65) {
          const sealU = clamp01((rawU - 0.65) / 0.35)
          drawEdgeSealGlint(rctx, sealBaked, sealU, atlas, tmpXY, 0.84)
        }

        return rawU < 1
      },
    })
  },
}
