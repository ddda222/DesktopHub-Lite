/**
 * 场景 1：`shell.morph` —— 展开 / 收起灵动岛「纳米甲片延展 / 退甲收束」。
 *
 * 视觉与物理特性：
 * - 统一双向展开进度模型 `expandP ∈ [0, 1]`（0 = 收起态，1 = 展开态）：
 *   - 正常展开：0 → 1（280ms，直跳展开 220ms）；
 *   - 正常收起：1 → 0（220ms）；
 *   - 中途逆向接管（展开中移出收起 / 收起中再移入展开）：严格从上一轮真实 `expandP` 反向推进，
 *     时长按 `max(120, round(delta * baseDurationMs))` 等比缩放，绝不跳帧到 1.0 或 0.0；
 * - 甲片波前走通透金属薄层镀层（`fillOpacityScale: 0.34`、`bevelOpacityScale: 1.0`），绝不糊遮文字；
 * - 优先读取 `getLiveStageRect()`（ResizeObserver 缓存）实时跟随变形中壳体边界；
 * - `floating` / `notch`（贴顶排除 `y = 0`）/ `split`（母舰顶壳 + `8px` 透明缝隙 + 下层悬浮卡片独立延展与封边；
 *   8px 缝隙内严格 0 甲片、0 白条，微粒以 `alphaMultiplier = 0.20` 轻盈穿行）；
 * - 预烘焙 `NanoBakedContour` 供 `drawEdgeSealGlint` 复用，帧循环严格零 `Path2D` 创建与零堆分配。
 */
import {
  bakeNanoContour,
  buildPlateGrid,
  clamp01,
  createPlateGridBuffers,
  drawEdgeSealGlint,
  drawPlateWavefront,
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
const MAX_MORPH_PLATES = 112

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
    const baseDurationMs = isExpand ? (payload.directJump ? 220 : 280) : 220
    const anchor = payload.anchor ?? 'center'
    const isSplit = payload.shape === 'split' && Boolean(payload.cardRect)

    // 统一确定收起态 / 展开态参考框，避免逆向接管时参考系翻转
    const collapsedRef: RectBox = isExpand ? payload.startRect : payload.targetRect
    const expandedRef: RectBox = isExpand ? payload.targetRect : payload.startRect
    const topShellRef: RectBox = payload.topShellRect ?? expandedRef
    const cardRef: RectBox | undefined = payload.cardRect

    const dpr = typeof window !== 'undefined' ? Math.min(2, Math.max(1, window.devicePixelRatio || 1)) : 1
    const atlas = getNanoSpriteAtlas(theme, dpr)
    const tmpXY = new Float32Array(2)

    let fromExpandP = payload.fromProgress !== undefined ? clamp01(payload.fromProgress) : isExpand ? 0 : 1
    const toExpandP = isExpand ? 1 : 0
    let durationMs =
      payload.fromProgress !== undefined
        ? Math.max(120, Math.round(Math.abs(toExpandP - fromExpandP) * baseDurationMs))
        : baseDurationMs
    let currentExpandP = fromExpandP

    // 预烘焙主壳体（展开/收起/顶壳）与分体卡片轮廓，帧内严格零 Path2D 分配
    const mainSpec: NanoContourSpec = {
      shape: payload.shape,
      anchor,
      expandRatio: isExpand ? 1 : 0,
      rect: {
        x: (isSplit ? topShellRef : expandedRef).left,
        y: (isSplit ? topShellRef : expandedRef).top,
        w: Math.max(16, (isSplit ? topShellRef : expandedRef).width),
        h: Math.max(16, (isSplit ? topShellRef : expandedRef).height),
        cornerRadius: payload.cornerRadius,
      },
    }
    const collapsedSpec: NanoContourSpec = {
      shape: payload.shape,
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
    const cardSpec: NanoContourSpec | null =
      isSplit && cardRef
        ? {
            shape: 'floating',
            rect: {
              x: cardRef.left,
              y: cardRef.top,
              w: Math.max(16, cardRef.width),
              h: Math.max(16, cardRef.height),
              cornerRadius: Math.max(10, Math.min(18, payload.cornerRadius)),
            },
          }
        : null

    const mainBaked: NanoBakedContour = bakeNanoContour(mainSpec, 128)
    const collapsedBaked: NanoBakedContour = bakeNanoContour(collapsedSpec, 96)
    const cardBaked: NanoBakedContour | null = cardSpec ? bakeNanoContour(cardSpec, 112) : null

    const mainGridRect = isSplit ? topShellRef : expandedRef
    const mainPlates = createPlateGridBuffers(isSplit ? 48 : MAX_MORPH_PLATES)
    const mainPlateCount = buildPlateGrid(
      { x: mainGridRect.left, y: mainGridRect.top, w: mainGridRect.width, h: mainGridRect.height },
      { maxPlates: mainPlates.capacity, direction: 'center-out' },
      mainPlates
    )
    const cardPlates = isSplit && cardRef ? createPlateGridBuffers(64) : null
    const cardPlateCount =
      cardPlates && cardRef
        ? buildPlateGrid(
            { x: cardRef.left, y: cardRef.top, w: cardRef.width, h: cardRef.height },
            { maxPlates: cardPlates.capacity, direction: 'center-out' },
            cardPlates
          )
        : 0

    const pool = new NanoParticlePool(isExpand ? EXPAND_PARTICLES : COLLAPSE_PARTICLES)

    const initParticles = (startP: number, durSec: number) => {
      pool.reset()
      const count = isExpand ? EXPAND_PARTICLES : COLLAPSE_PARTICLES
      const perimeterCount = Math.floor(count * 0.6)

      // 起点矩形按 startP 在收起态与展开态之间精确插值，根治逆向接管跳帧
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

        if (isExpand) {
          if (startP > 0.05) {
            // 反向接管展开：从当前插值半开边界平滑外扩
            px0 = startBoxX + n1 * startBoxW
            py0 = startBoxY + n2 * startBoxH
          } else {
            // 常规展开：从收起胶囊底缘中心涌出
            px0 = startMidX + (n1 - 0.5) * Math.max(24, startBoxW * 0.65)
            py0 = startBotY - 2 + (n2 - 0.5) * 4
          }

          if (isSplit && cardBaked && cardRef && i % 2 === 1) {
            if (isPerim) {
              sampleBakedContour(cardBaked, i / Math.max(1, perimeterCount), tmpXY)
              px1 = tmpXY[0]
              py1 = tmpXY[1]
            } else {
              px1 = cardRef.left + 8 + n2 * Math.max(8, cardRef.width - 16)
              py1 = cardRef.top + 8 + n3 * Math.max(8, cardRef.height - 16)
            }
          } else if (isPerim) {
            sampleBakedContour(mainBaked, i / Math.max(1, perimeterCount), tmpXY)
            px1 = tmpXY[0]
            py1 = tmpXY[1]
          } else {
            px1 = mainGridRect.left + 8 + n2 * Math.max(8, mainGridRect.width - 16)
            py1 = mainGridRect.top + 6 + n3 * Math.max(8, mainGridRect.height - 12)
          }
        } else {
          // 收起：严格从当前插值矩形 startP 内缩回吸至收起态胶囊边界
          const useCard = isSplit && cardBaked && cardRef && i % 2 === 1
          if (useCard && cardRef) {
            const cTop = lerp(collapsedRef.top + collapsedRef.height, cardRef.top, startP)
            const cH = Math.max(8, cardRef.height * startP)
            if (isPerim) {
              sampleBakedContour(cardBaked, i / Math.max(1, perimeterCount), tmpXY)
              px0 = lerp(startMidX, tmpXY[0], startP)
              py0 = lerp(collapsedRef.top + collapsedRef.height, tmpXY[1], startP)
            } else {
              px0 = cardRef.left + 8 + n1 * Math.max(8, cardRef.width - 16)
              py0 = cTop + n2 * cH
            }
          } else if (isPerim) {
            sampleBakedContour(mainBaked, i / Math.max(1, perimeterCount), tmpXY)
            px0 = lerp(collapsedRef.left + (tmpXY[0] - mainGridRect.left) * (collapsedRef.width / Math.max(1, mainGridRect.width)), tmpXY[0], startP)
            py0 = lerp(collapsedRef.top + (tmpXY[1] - mainGridRect.top) * (collapsedRef.height / Math.max(1, mainGridRect.height)), tmpXY[1], startP)
          } else {
            px0 = startBoxX + 8 + n1 * Math.max(8, startBoxW - 16)
            py0 = startBoxY + 6 + n2 * Math.max(8, startBoxH - 12)
          }
          sampleBakedContour(collapsedBaked, i / Math.max(1, count), tmpXY)
          px1 = tmpXY[0]
          py1 = tmpXY[1]
        }

        const ctrlX = px0 + (px1 - px0) * 0.45 + (n3 - 0.5) * 16
        const ctrlY = py0 + (py1 - py0) * 0.35
        const birthT = n1 * durSec * 0.14
        const arriveT = durSec * (0.48 + n2 * 0.34)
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
          driftAmp: isExpand ? 3.2 : 2.0,
          size: isPerim ? 7.0 + n2 * 2.6 : 5.8 + n3 * 2.2,
          baseAlpha: isExpand ? 0.62 + n2 * 0.26 : 0.54 + n2 * 0.24,
          spriteIdx: i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1,
          flags: (isPerim ? PARTICLE_FLAG_PERIMETER : 0) | (i % 4 === 0 ? PARTICLE_FLAG_WELD : 0),
          priority: 4,
        })
      }
    }

    initParticles(fromExpandP, durationMs / 1000)

    const gapTop = isSplit && cardRef ? topShellRef.top + topShellRef.height : 0
    const gapBot = isSplit && cardRef ? cardRef.top : 0
    const hasSplitGap = isSplit && gapBot > gapTop + 1

    const notifyDone = () => {
      payload.onDone?.()
    }

    runScene({
      channel: 'shell.morph',
      durationMs,
      getProgress: () => currentExpandP,
      onCancel: notifyDone,
      onReverseTakeover: (fromProgress) => {
        // 严格延续真实双向展开进度，绝不跳回 1.0 或 0.0
        const clamped = clamp01(fromProgress)
        fromExpandP = clamped
        const span = Math.max(0.12, Math.abs(toExpandP - fromExpandP))
        durationMs = Math.max(120, Math.round(span * baseDurationMs))
        currentExpandP = clamped
        initParticles(fromExpandP, durationMs / 1000)
      },
      render(rctx, elapsedMs) {
        const rawU = clamp01(elapsedMs / Math.max(80, durationMs))
        const easedU = isExpand ? easeInOutCubic(rawU) : easeOutCubic(rawU)
        currentExpandP = lerp(fromExpandP, toExpandP, easedU)
        const tSec = elapsedMs / 1000

        // 读取 ResizeObserver 缓存的实时壳体边界（纯内存读，0 DOM 测量）
        const live = payload.getLiveStageRect?.()
        const curMainW =
          live && live.topW >= 24 ? live.topW : lerp(collapsedRef.width, mainGridRect.width, currentExpandP)
        const curMainH =
          live && live.topH >= 16 ? live.topH : lerp(collapsedRef.height, mainGridRect.height, currentExpandP)
        const curMainX =
          live && live.topW >= 24 ? live.topX : lerp(collapsedRef.left, mainGridRect.left, currentExpandP)
        const curMainY = live ? live.topY : mainGridRect.top

        // 1. 通透金属薄层六角甲片波前（严禁糊黑灰斑块遮字）
        if (isExpand) {
          const waveP = clamp01((currentExpandP - 0.08) / 0.78)
          if (waveP > 0.01 && waveP < 0.99 && mainBaked.clipPath) {
            rctx.save()
            rctx.clip(mainBaked.clipPath)
            rctx.beginPath()
            rctx.rect(curMainX, curMainY, curMainW, curMainH)
            rctx.clip()

            drawPlateWavefront(
              rctx,
              mainPlates,
              mainPlateCount,
              waveP,
              {
                bandBack: -0.14,
                bandFront: 0.06,
                bevel: 2.8,
                midX: mainGridRect.left + mainGridRect.width * 0.5,
                direction: 'center-out',
                opacityScale: 0.86,
                fillOpacityScale: 0.34,
                bevelOpacityScale: 1.0,
              },
              atlas
            )

            // 1.4px 暖银熔接光缝 + 2 颗 14px 游走焊点火花
            const halfW = mainGridRect.width * 0.5
            const midX = mainGridRect.left + halfW
            const frontHalf = waveP * halfW
            if (frontHalf > 1.5 && frontHalf < halfW + 2) {
              const seamAlpha = Math.sin(waveP * Math.PI) * 0.72
              rctx.globalAlpha = seamAlpha
              rctx.fillStyle = atlas.seamFrontCss
              rctx.fillRect(midX + frontHalf - 0.7, mainGridRect.top, 1.4, mainGridRect.height)
              rctx.fillRect(midX - frontHalf - 0.7, mainGridRect.top, 1.4, mainGridRect.height)
              if (atlas.spriteWeld) {
                const sz = 14
                const sy1 = mainGridRect.top + mainGridRect.height * (0.5 + 0.3 * Math.sin(tSec * 22))
                const sy2 = mainGridRect.top + mainGridRect.height * (0.5 - 0.3 * Math.sin(tSec * 19 + 1))
                rctx.drawImage(atlas.spriteWeld, midX + frontHalf - sz * 0.5, sy1 - sz * 0.5, sz, sz)
                rctx.drawImage(atlas.spriteWeld, midX - frontHalf - sz * 0.5, sy2 - sz * 0.5, sz, sz)
              }
            }
            rctx.restore()
          }

          // split 形态下层悬浮卡片独立延展（8px 缝隙内严格 0 甲片、0 白条）
          if (isSplit && cardPlates && cardRef && cardBaked?.clipPath && cardPlateCount > 0) {
            const cardWaveP = easeInOutCubic(clamp01((currentExpandP - 0.16) / 0.7))
            if (cardWaveP > 0.01 && cardWaveP < 0.99) {
              rctx.save()
              rctx.clip(cardBaked.clipPath)
              if (live && live.cardH >= 8) {
                rctx.beginPath()
                rctx.rect(live.cardX, live.cardY, live.cardW, live.cardH)
                rctx.clip()
              }
              drawPlateWavefront(
                rctx,
                cardPlates,
                cardPlateCount,
                cardWaveP,
                {
                  bandBack: -0.14,
                  bandFront: 0.06,
                  bevel: 2.8,
                  midX: cardRef.left + cardRef.width * 0.5,
                  direction: 'center-out',
                  opacityScale: 0.78,
                  fillOpacityScale: 0.32,
                  bevelOpacityScale: 1.0,
                },
                atlas
              )
              rctx.restore()
            }
          }
        } else if (currentExpandP > 0.04) {
          // 收起态：严格按当前真实 expandP 逆序退甲（若从 0.45 接管则直接从 0.45 退回 0）
          const invFade = clamp01(currentExpandP / Math.max(0.15, fromExpandP))
          if (mainBaked.clipPath) {
            rctx.save()
            rctx.clip(mainBaked.clipPath)
            drawPlateWavefront(
              rctx,
              mainPlates,
              mainPlateCount,
              currentExpandP,
              {
                bandBack: -0.15,
                bandFront: 0.06,
                bevel: 2.6,
                midX: mainGridRect.left + mainGridRect.width * 0.5,
                direction: 'center-out',
                opacityScale: 0.62 * invFade,
                fillOpacityScale: 0.3,
                bevelOpacityScale: 0.96,
              },
              atlas
            )
            rctx.restore()
          }
          if (isSplit && cardPlates && cardRef && cardBaked?.clipPath && cardPlateCount > 0) {
            rctx.save()
            rctx.clip(cardBaked.clipPath)
            drawPlateWavefront(
              rctx,
              cardPlates,
              cardPlateCount,
              currentExpandP,
              {
                bandBack: -0.15,
                bandFront: 0.06,
                bevel: 2.6,
                midX: cardRef.left + cardRef.width * 0.5,
                direction: 'center-out',
                opacityScale: 0.56 * invFade,
                fillOpacityScale: 0.28,
                bevelOpacityScale: 0.92,
              },
              atlas
            )
            rctx.restore()
          }
        }

        // 2. 粒子与切线尾迹（split 8px 缝隙内严格使用 alphaMultiplier = 0.20 轻盈穿行）
        pool.stepAll(tSec, tmpXY, 0.16)
        if (hasSplitGap && cardRef) {
          // 壳体与卡片区（正常透明度）
          rctx.save()
          rctx.beginPath()
          rctx.rect(0, 0, Math.max(width, mainGridRect.left + mainGridRect.width + 20), gapTop)
          rctx.rect(0, gapBot, Math.max(width, cardRef.left + cardRef.width + 20), Math.max(0, height - gapBot + 20))
          rctx.clip()
          pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.05, 0.16, 1)
          rctx.restore()

          // 8px 透明缝隙区（仅允许极淡 <= 0.20 引导微粒穿行）
          rctx.save()
          rctx.beginPath()
          rctx.rect(0, gapTop, Math.max(width, mainGridRect.left + mainGridRect.width + 20), gapBot - gapTop)
          rctx.clip()
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.05, 0.16, 0.2)
          rctx.restore()
        } else {
          rctx.save()
          pool.drawTrailsBatched(rctx, tSec, atlas, tmpXY)
          pool.drawSpritesAndWelds(rctx, tSec, atlas, 0.05, 0.16, 1)
          rctx.restore()
        }

        // 3. 尾段封边掠光（直接复用预烘焙 NanoBakedContour，帧内 0 Path2D 创建）
        const sealStart = isExpand ? 0.8 : 0.72
        if (rawU >= sealStart) {
          const sealU = clamp01((rawU - sealStart) / (1 - sealStart))
          if (isExpand) {
            drawEdgeSealGlint(rctx, mainBaked, sealU, atlas, tmpXY, 0.85)
            if (cardBaked) {
              drawEdgeSealGlint(rctx, cardBaked, sealU, atlas, tmpXY, 0.72)
            }
          } else {
            drawEdgeSealGlint(rctx, collapsedBaked, sealU, atlas, tmpXY, 0.45)
          }
        }

        if (rawU >= 1) {
          notifyDone()
          return false
        }
        return true
      },
    })
  },
}
