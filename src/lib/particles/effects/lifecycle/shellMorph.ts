/**
 * 场景 1：`shell.morph` —— 展开 / 收起灵动岛「真六角蜂巢窄带延展 / 退甲收束」。
 *
 * 视觉与物理特性：
 * - 仅服务 `floating` 与 `notch` 两种形态（已彻底移除 split 双壳缝隙逻辑）；
 * - 统一双向展开进度模型 `expandP ∈ [0, 1]`（0 = 收起态，1 = 展开态）：
 *   - 正常展开：0 → 1（380ms，直跳展开 280ms）；
 *   - 正常收起：1 → 0（300ms）；
 *   - 中途逆向接管（展开中反向收起 / 收起中再次展开）：严格从上一轮真实 `expandP` 反向推进，
 *     并继承上一帧活跃微粒坐标 `carryPositions` 平滑反抽回吸，绝不骤灭或跳帧；
 * - 使用高性能动态窄带正六边形蜂巢波前（13px 单元、46px 窄带、单帧 <= 148 片、零分配）；
 * - 废除劈穿顶栏导航的竖直硬白直线，改以 3 颗锐利 14px 十字星芒火花沿波前弧线游走；
 * - 尾段 `0.78..1.0` 使用连续流畅的 `drawEdgeSealGlint` 双道银光封边。
 */
import {
  bakeNanoContour,
  clamp01,
  drawDynamicHexWavefront,
  drawEdgeSealGlint,
  easeInOutCubic,
  easeOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  sampleBakedContour,
  type NanoBakedContour,
  type NanoContourSpec,
} from '../../nanoPrimitives'
import type { ParticleEffectDefinition, RectBox, ShellMorphPayload } from '../../types'

const EXPAND_PARTICLES = 64
const COLLAPSE_PARTICLES = 48
const MAX_ACTIVE_HEX_PLATES = 148

// 模块级预分配坐标继承缓冲，供展开/收起中途反向接管时零分配接续微粒实时位置
const carryPositions = new Float32Array(EXPAND_PARTICLES * 2)
let carryCount = 0

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

export const shellMorphEffect: ParticleEffectDefinition<'shell.morph'> = {
  id: 'shell.morph',
  category: 'lifecycle',
  label: '壳体纳米延展与退甲',
  emit(ctx, payload: ShellMorphPayload) {
    const { width, height, theme, runScene } = ctx
    if (width <= 4 || height <= 4) return

    const isExpand = payload.mode === 'expand'
    const baseDurationMs = isExpand ? (payload.directJump ? 280 : 380) : 300
    const anchor = payload.anchor ?? 'center'
    const shape = payload.shape === 'notch' ? 'notch' : 'floating'

    // 统一确定收起态 / 展开态参考框，确保逆向接管时参考系不变
    const collapsedRef: RectBox = isExpand ? payload.startRect : payload.targetRect
    const expandedRef: RectBox = isExpand ? payload.targetRect : payload.startRect

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)

    let fromExpandP = payload.fromProgress !== undefined ? clamp01(payload.fromProgress) : isExpand ? 0 : 1
    const toExpandP = isExpand ? 1 : 0
    let durationMs =
      payload.fromProgress !== undefined
        ? Math.max(150, Math.round(Math.abs(toExpandP - fromExpandP) * baseDurationMs))
        : baseDurationMs
    let currentExpandP = fromExpandP

    // 预烘焙主壳体轮廓（帧内严格零 Path2D 分配）
    const mainSpec: NanoContourSpec = {
      shape,
      anchor,
      expandRatio: isExpand ? 1 : 0,
      rect: {
        x: expandedRef.left,
        y: expandedRef.top,
        w: Math.max(16, expandedRef.width),
        h: Math.max(16, expandedRef.height),
        cornerRadius: payload.cornerRadius,
      },
    }
    const collapsedSpec: NanoContourSpec = {
      shape,
      anchor,
      expandRatio: 0,
      rect: {
        x: collapsedRef.left,
        y: collapsedRef.top,
        w: Math.max(16, collapsedRef.width),
        h: Math.max(16, collapsedRef.height),
        cornerRadius: payload.cornerRadius,
      },
    }

    const mainBaked: NanoBakedContour = bakeNanoContour(mainSpec, 128)
    const collapsedBaked: NanoBakedContour = bakeNanoContour(collapsedSpec, 96)

    const pool = new NanoParticlePool(isExpand ? EXPAND_PARTICLES : COLLAPSE_PARTICLES)
    let isReverseActive = false

    const initParticles = (startP: number, durSec: number, useCarry: boolean) => {
      pool.reset()
      const count = isExpand ? EXPAND_PARTICLES : COLLAPSE_PARTICLES
      const perimeterCount = Math.floor(count * 0.6)

      const startBoxX = lerp(collapsedRef.left, expandedRef.left, startP)
      const startBoxY = lerp(collapsedRef.top, expandedRef.top, startP)
      const startBoxW = Math.max(20, lerp(collapsedRef.width, expandedRef.width, startP))
      const startBoxH = Math.max(16, lerp(collapsedRef.height, expandedRef.height, startP))
      const startMidX = startBoxX + startBoxW * 0.5
      const startBotY = startBoxY + startBoxH

      for (let i = 0; i < count; i++) {
        const n1 = hash01(i * 17.31 + 2.13)
        const n2 = hash01(i * 43.17 + 7.91)
        const n3 = hash01(i * 71.53 + 1.37)
        const isPerim = i < perimeterCount

        let px0: number
        let py0: number
        let px1: number
        let py1: number

        if (useCarry && carryCount > 0) {
          const ci = i % carryCount
          px0 = carryPositions[ci * 2]
          py0 = carryPositions[ci * 2 + 1]
        } else if (isExpand) {
          if (startP > 0.05) {
            px0 = startBoxX + n1 * startBoxW
            py0 = startBoxY + n2 * startBoxH
          } else {
            // 常规展开：从收起胶囊底缘中心舒展涌出
            px0 = startMidX + (n1 - 0.5) * Math.max(24, startBoxW * 0.65)
            py0 = startBotY - 3 + (n2 - 0.5) * 4
          }
        } else {
          if (isPerim) {
            sampleBakedContour(mainBaked, i / Math.max(1, perimeterCount), tmpXY)
            px0 = lerp(
              collapsedRef.left + (tmpXY[0] - expandedRef.left) * (collapsedRef.width / Math.max(1, expandedRef.width)),
              tmpXY[0],
              startP
            )
            py0 = lerp(
              collapsedRef.top + (tmpXY[1] - expandedRef.top) * (collapsedRef.height / Math.max(1, expandedRef.height)),
              tmpXY[1],
              startP
            )
          } else {
            px0 = startBoxX + 8 + n1 * Math.max(8, startBoxW - 16)
            py0 = startBoxY + 6 + n2 * Math.max(8, startBoxH - 12)
          }
        }

        if (isExpand) {
          if (isPerim) {
            sampleBakedContour(mainBaked, i / Math.max(1, perimeterCount), tmpXY)
            px1 = tmpXY[0]
            py1 = tmpXY[1]
          } else {
            px1 = expandedRef.left + 10 + n2 * Math.max(8, expandedRef.width - 20)
            py1 = expandedRef.top + 8 + n3 * Math.max(8, expandedRef.height - 16)
          }
        } else {
          sampleBakedContour(collapsedBaked, i / Math.max(1, count), tmpXY)
          px1 = tmpXY[0]
          py1 = tmpXY[1]
        }

        const ctrlX = px0 + (px1 - px0) * 0.45 + (n3 - 0.5) * 18
        const ctrlY = py0 + (py1 - py0) * 0.35 + (n1 - 0.5) * 10
        const birthT = useCarry ? 0 : n1 * durSec * 0.1
        const arriveT = durSec * (0.36 + n2 * 0.28)
        pool.setSlot({
          startX: px0,
          startY: py0,
          ctrlX,
          ctrlY,
          dstX: px1,
          dstY: py1,
          birthT,
          arriveT,
          phase: n3 * Math.PI * 2,
          driftAmp: isExpand ? 2.8 : 1.8,
          size: isPerim ? 7.2 + n2 * 2.6 : 6.0 + n3 * 2.0,
          baseAlpha: isExpand ? 0.68 + n2 * 0.24 : 0.62 + n2 * 0.24,
          spriteIdx: i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
          flags: (isPerim ? PARTICLE_FLAG_PERIMETER : 0) | (i % 4 === 0 ? PARTICLE_FLAG_WELD : 0),
          priority: 4,
        })
      }
    }

    initParticles(fromExpandP, durationMs / 1000, false)

    const notifyDone = () => {
      payload.onDone?.()
    }

    runScene({
      channel: 'shell.morph',
      durationMs,
      getProgress: () => currentExpandP,
      onCancel: notifyDone,
      onReverseTakeover: (fromProgress) => {
        const clamped = clamp01(fromProgress)
        fromExpandP = clamped
        const span = Math.max(0.14, Math.abs(toExpandP - fromExpandP))
        durationMs = Math.max(150, Math.round(span * baseDurationMs))
        currentExpandP = clamped
        isReverseActive = true
        initParticles(fromExpandP, durationMs / 1000, carryCount > 0)
      },
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / Math.max(80, durationMs))
        const easedU = isExpand ? easeInOutCubic(rawU) : easeOutCubic(rawU)
        currentExpandP = lerp(fromExpandP, toExpandP, easedU)
        const tSec = elapsedMs / 1000

        // 读取 ResizeObserver 缓存的整面板实时尺寸（绝不能误用 .island-top-shell 的 topH 截断展开态正文）
        const live = payload.getLiveStageRect?.()
        const curW = Math.max(
          16,
          live && live.panelW >= 24 ? live.panelW : lerp(collapsedRef.width, expandedRef.width, currentExpandP)
        )
        const curH = Math.max(
          16,
          live && live.panelH >= 16 ? live.panelH : lerp(collapsedRef.height, expandedRef.height, currentExpandP)
        )
        const curX = 0
        const curY = 0

        // 1. 高反差动态窄带正六边形蜂巢波前（全程裁剪至实时整面板边界，居中推进、零竖直白线劈顶栏）
        rctx.save()
        rctx.beginPath()
        rctx.rect(curX, curY, curW, curH)
        rctx.clip()
        if (isExpand && curW >= expandedRef.width - 2 && mainBaked.clipPath) {
          rctx.clip(mainBaked.clipPath)
        }

        if (isExpand) {
          const waveP = clamp01((currentExpandP - 0.06) / 0.8)
          if (waveP > 0.01 && waveP < 0.99) {
            drawDynamicHexWavefront(
              rctx,
              { x: 0, y: 0, w: curW, h: curH },
              waveP,
              {
                direction: 'center-out',
                cellSize: 13,
                bandWidthPx: 46,
                fillOpacityScale: 0.56,
                bevelOpacityScale: 1.0,
                maxActivePlates: MAX_ACTIVE_HEX_PLATES,
                topFadePx: 32,
              },
              atlas
            )

            // 以 3 颗锐利 14px 十字星芒火花替代旧版生硬贯穿竖直白线
            if (atlas.spriteWeld) {
              const halfW = curW * 0.5
              const midX = halfW
              const frontHalf = waveP * halfW
              const sparkAlpha = Math.sin(waveP * Math.PI) * 0.88
              const sz = 14
              rctx.globalAlpha = sparkAlpha
              const y1 = curH * (0.28 + 0.14 * Math.sin(tSec * 19))
              const y2 = curH * (0.56 + 0.18 * Math.cos(tSec * 17))
              const y3 = curH * (0.8 - 0.12 * Math.sin(tSec * 23 + 1.2))
              rctx.drawImage(atlas.spriteWeld, midX + frontHalf - sz * 0.5, y1 - sz * 0.5, sz, sz)
              rctx.drawImage(atlas.spriteWeld, midX - frontHalf - sz * 0.5, y2 - sz * 0.5, sz, sz)
              rctx.drawImage(atlas.spriteWeld, midX + frontHalf * 0.96 - sz * 0.5, y3 - sz * 0.5, sz, sz)
            }
          }
        } else if (currentExpandP > 0.04) {
          const invFade = clamp01(currentExpandP / Math.max(0.15, fromExpandP))
          drawDynamicHexWavefront(
            rctx,
            { x: 0, y: 0, w: curW, h: curH },
            currentExpandP,
            {
              direction: 'center-out',
              cellSize: 13,
              bandWidthPx: 44,
              opacityScale: 0.78 * invFade,
              fillOpacityScale: 0.5,
              bevelOpacityScale: 1.0,
              maxActivePlates: MAX_ACTIVE_HEX_PLATES,
              topFadePx: 28,
            },
            atlas
          )
        }

        // 2. 粒子与 2 段渐变彗星光丝尾迹（逆向接管使用极短 fadeIn 防骤灭）
        pool.stepAll(tSec, tmpXY, 0.09)
        pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY, isReverseActive ? 0.005 : 0.02)
        pool.drawSpritesAndWelds(rctx, tSec, atlas, isReverseActive ? 0.012 : 0.04, 0.09, 1)
        rctx.restore()

        // 缓存活跃微粒坐标，供随时发生的中途反向打断无缝衔接
        let saved = 0
        for (let i = 0; i < pool.capacity && saved < EXPAND_PARTICLES; i++) {
          if (pool.flags[i] !== 0) {
            carryPositions[saved * 2] = pool.curX[i]
            carryPositions[saved * 2 + 1] = pool.curY[i]
            saved++
          }
        }
        carryCount = saved

        // 3. 尾段连续流畅双道银光封边（复用预烘焙轮廓，零圣诞灯珠）
        const sealStart = 0.78
        if (rawU >= sealStart) {
          const sealU = clamp01((rawU - sealStart) / (1 - sealStart))
          if (isExpand) {
            drawEdgeSealGlint(rctx, mainBaked, sealU, atlas, tmpXY, 0.88)
          } else {
            drawEdgeSealGlint(rctx, collapsedBaked, sealU, atlas, tmpXY, 0.52)
          }
        }

        if (rawU >= 1) {
          carryCount = 0
          notifyDone()
          return false
        }
        return true
      },
    })
  },
}
