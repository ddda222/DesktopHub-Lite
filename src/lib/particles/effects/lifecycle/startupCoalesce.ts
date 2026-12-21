/**
 * `lifecycle.startupCoalesce` —— 灵动岛「粒子缓升 → 钢铁侠纳米战甲汇聚成壳」高性能引擎。
 *
 * 三段式编排（总时长 2.38s，彻底杜绝科技蓝，统一走中性银白 / 钛石墨金属微光 / 暖珍珠白）：
 * 1. 阶段一（0.00s – 1.16s）微粒缓升：
 *    - 216 颗分层次微粒从下方走廊错峰浮现，带柔和横向流场漂移缓慢、顺滑地向上移动；
 *    - 全程回调 `onSolidifyFrame({ phase: 'ascent', solidHorizontalFrac: 0, solidVerticalFrac: 0 })`，
 *      真实灵动岛 DOM 保持 100% 隐藏，画面中只有清晰可见的升腾粒子流。
 * 2. 阶段二（1.00s – 2.02s）纳米吸附锁位 & 甲片拼装熔接：
 *    - 顶部轮廓脊线与内部点阵按空间装配波前（中心顶脊 → 两翼与底缘）分配纳米靶点；
 *    - 上升粒子进入顶部力场后由缓升切入高阻尼磁吸曲线，迅速弧线咬合锁位并激起克制的暖银十字星熔接微光；
 *    - 1.16s – 2.02s 活跃波前内绘制交错金属纳米甲片扣入、0.75px 银白斜切熔接缝与前沿竖向熔接光缝，
 *      同时同帧零漂移回传 `solidHorizontalFrac / solidVerticalFrac`，驱动真实灵动岛 DOM 由内向外“生长/实体化”。
 * 3. 阶段三（2.02s – 2.38s）封边掠光与零占用退场：
 *    - 2.02s 真实灵动岛 100% 显现并清除 clip-path；两道细腻银白封边微光自中心对称掠向左右端盖；
 *    - 2.38s 清空画布、停止 rAF、回调 `onComplete(metrics)`，空闲 CPU / GPU 占用为 0%。
 *
 * 架构说明：
 * - 全部离屏精灵、扁平 SoA 粒子池、斜切六角甲片网格、轮廓采样与缓动原语已统一复用 `nanoPrimitives.ts`，
 *   严格保持原有 3 段式时序、216 粒子与 160 甲片视觉效果 0 回归。
 */
import {
  buildCapsulePath2D,
  buildContourStrokePath2D,
  buildPlateGrid,
  clamp01,
  createPlateGridBuffers,
  drawPlateWavefront,
  easeInOutCubic,
  easeOutCubic,
  getNanoSpriteAtlas,
  hash01,
  NanoParticlePool,
  PARTICLE_FLAG_PERIMETER,
  PARTICLE_FLAG_WELD,
  sampleCapsulePerimeter,
  sampleContourPoint,
  sampleHalfPerimeterFromTopCenter,
  type NanoContourSpec,
} from '../../nanoPrimitives'
import type { StartupCoalescePayload } from '../../types'

export interface NanoCoalescePerfMetrics {
  frameCount: number
  durationMs: number
  avgDrawMs: number
  p95DrawMs: number
  maxDrawMs: number
  effectiveFps: number
}

export interface NanoCoalesceSolidifyState {
  phase: 'ascent' | 'assemble' | 'seal' | 'done'
  /** 0..1 总体归一化进度 */
  progress: number
  /** 0..1 水平实体化生长比例（从中心向左右两侧同步推进） */
  solidHorizontalFrac: number
  /** 0..1 垂直实体化生长比例（从顶脊向底缘同步推进） */
  solidVerticalFrac: number
}

export interface NanoArmorCoalesceOptions {
  canvas: HTMLCanvasElement
  stageWidth: number
  stageHeight: number
  /** 目标真实灵动岛在 canvas 逻辑坐标系内的精确矩形 */
  targetX: number
  targetY: number
  targetW: number
  targetH: number
  cornerRadius: number
  /** 是否贴顶形态（notch / split）：顶边平直、仅底角圆角 */
  isDockedTop?: boolean
  theme?: string
  reducedMotion?: boolean
  /** 供确定性逐帧采样 */
  manualClock?: boolean
  onSolidifyFrame?: (state: NanoCoalesceSolidifyState) => void
  onHandoff?: () => void
  onComplete?: (metrics?: NanoCoalescePerfMetrics) => void
}

export interface NanoArmorCoalesceHandle {
  cancel: () => void
  /** 确定性渲染指定时间点（秒），返回该帧绘制耗时（ms） */
  renderAt: (elapsedSec: number) => number
  durationSec: number
}

export interface StartupCoalesceOptions {
  canvas: HTMLCanvasElement
  payload: StartupCoalescePayload
  theme?: string
  reducedMotion?: boolean
  onHandoff: () => void
  onComplete: () => void
}

const DOT_COUNT = 216
const MAX_PLATES = 160
const MAX_PERF_SAMPLES = 512

const T_ASCENT_END = 1.16
const T_ASSEMBLE_END = 2.02
const T_DURATION = 2.38

function finalizeMetrics(
  samples: Float32Array,
  sampleCount: number,
  totalElapsedMs: number
): NanoCoalescePerfMetrics {
  const n = Math.min(sampleCount, samples.length)
  if (n <= 0) {
    return {
      frameCount: 0,
      durationMs: Math.round(totalElapsedMs),
      avgDrawMs: 0,
      p95DrawMs: 0,
      maxDrawMs: 0,
      effectiveFps: 0,
    }
  }
  let sum = 0
  let maxVal = 0
  const sorted = samples.slice(0, n).sort()
  for (let i = 0; i < n; i++) {
    const v = sorted[i]
    sum += v
    if (v > maxVal) maxVal = v
  }
  const p95Idx = Math.min(n - 1, Math.floor(n * 0.95))
  const avg = sum / n
  return {
    frameCount: sampleCount,
    durationMs: Math.round(totalElapsedMs),
    avgDrawMs: Number(avg.toFixed(3)),
    p95DrawMs: Number(sorted[p95Idx].toFixed(3)),
    maxDrawMs: Number(maxVal.toFixed(3)),
    effectiveFps:
      totalElapsedMs > 1 ? Number(((sampleCount * 1000) / totalElapsedMs).toFixed(1)) : 0,
  }
}

/** 启动纳米战甲粒子汇聚动画（单画布同 WebView 零漂移驱动真实灵动岛实体生长）。 */
export function runNanoArmorCoalesce(options: NanoArmorCoalesceOptions): NanoArmorCoalesceHandle {
  const {
    canvas,
    stageWidth,
    stageHeight,
    targetX,
    targetY,
    targetW,
    targetH,
    cornerRadius,
    isDockedTop = false,
    theme,
    reducedMotion = false,
    manualClock = false,
    onSolidifyFrame,
    onHandoff,
    onComplete,
  } = options

  const ctx = canvas.getContext('2d', { alpha: true })
  const solidifyBuf: NanoCoalesceSolidifyState = {
    phase: 'done',
    progress: 1,
    solidHorizontalFrac: 1,
    solidVerticalFrac: 1,
  }

  if (!ctx || reducedMotion) {
    onSolidifyFrame?.(solidifyBuf)
    onHandoff?.()
    onComplete?.()
    return {
      cancel: () => {},
      renderAt: () => 0,
      durationSec: 0,
    }
  }

  const safeStageW = Math.max(120, Math.round(stageWidth))
  const safeStageH = Math.max(120, Math.round(stageHeight))
  const safeTargetW = Math.max(48, targetW)
  const safeTargetH = Math.max(18, targetH)
  const safeRadius = Math.max(0, Math.min(cornerRadius, safeTargetW * 0.5, safeTargetH * 0.5))
  const midX = targetX + safeTargetW * 0.5
  const halfW = Math.max(1, safeTargetW * 0.5)

  const dpr =
    typeof window !== 'undefined'
      ? Math.min(2, Math.max(1, window.devicePixelRatio || 1))
      : 1
  canvas.width = Math.round(safeStageW * dpr)
  canvas.height = Math.round(safeStageH * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  // 复用共享离屏钛银精灵图集与静态颜色字符串（零帧内渐变与字符串拼接）
  const atlas = getNanoSpriteAtlas(theme, dpr)
  const spriteWeld = atlas.spriteWeld
  const spriteSheen = atlas.spriteSheen

  const capsulePath =
    typeof Path2D !== 'undefined'
      ? buildCapsulePath2D(targetX, targetY, safeTargetW, safeTargetH, safeRadius, isDockedTop)
      : null
  const sealContourSpec: NanoContourSpec = {
    shape: isDockedTop ? 'notch' : 'floating',
    anchor: 'center',
    expandRatio: 0,
    rect: {
      x: targetX,
      y: targetY,
      w: safeTargetW,
      h: safeTargetH,
      cornerRadius: safeRadius,
    },
  }
  const sealStrokePath =
    typeof Path2D !== 'undefined' ? buildContourStrokePath2D(sealContourSpec) : capsulePath
  const floatingSealInset = Math.min(4.5, safeTargetW * 0.12, safeTargetH * 0.22)
  const tmpPt = new Float32Array(2)

  // 复用共享扁平 SoA 微粒池（216 槽位，帧内零对象创建、零扩容、零 GC）
  const pool = new NanoParticlePool(DOT_COUNT)

  const perimeterCount = Math.floor(DOT_COUNT * 0.52)
  const innerCount = DOT_COUNT - perimeterCount
  const spawnTop = Math.min(safeStageH - 64, Math.max(targetY + safeTargetH + 170, safeStageH * 0.52))
  const spawnBottom = Math.max(spawnTop + 40, safeStageH - 18)
  const spawnSpreadHalfW = Math.min(safeStageW * 0.46, Math.max(halfW + 76, 190))

  for (let i = 0; i < DOT_COUNT; i++) {
    const n1 = hash01(i * 12.9898 + 4.1414)
    const n2 = hash01(i * 78.233 + 1.7182)
    const n3 = hash01(i * 39.425 + 9.2131)
    const n4 = hash01(i * 93.989 + 2.7182)

    let dx = 0
    let dy = 0
    let isPerim = false
    if (i < perimeterCount) {
      sampleCapsulePerimeter(
        targetX,
        targetY,
        safeTargetW,
        safeTargetH,
        safeRadius,
        isDockedTop,
        i / perimeterCount,
        tmpPt
      )
      dx = tmpPt[0]
      dy = tmpPt[1]
      isPerim = true
    } else {
      const idx = i - perimeterCount
      const rows = safeTargetH >= 28 ? 3 : 2
      const row = idx % rows
      const cols = Math.max(1, Math.ceil(innerCount / rows))
      const col = Math.floor(idx / rows)
      const colFrac = cols > 1 ? col / (cols - 1) : 0.5
      const rowFrac = rows > 1 ? row / (rows - 1) : 0.5
      const stagger = (row % 2 === 1 ? 0.5 : 0) / cols
      const padX = Math.min(safeRadius * 0.72 + 4, safeTargetW * 0.12)
      const padY = Math.max(4, safeTargetH * 0.22)
      dx = targetX + padX + Math.min(1, colFrac + stagger) * Math.max(6, safeTargetW - padX * 2)
      dy = targetY + padY + rowFrac * Math.max(2, safeTargetH - padY * 2)
      isPerim = false
    }

    const normDx = Math.abs(dx - midX) / halfW
    const normDy = clamp01((dy - targetY) / safeTargetH)
    const wv = clamp01(0.8 * normDx + 0.2 * normDy)

    const sx = midX + (n1 - 0.5) * 2 * spawnSpreadHalfW
    const clampedSx = Math.max(18, Math.min(safeStageW - 18, sx))
    const sy = spawnTop + (spawnBottom - spawnTop) * (0.12 + n2 * 0.88)

    const sprIdx: 0 | 1 | 2 = i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1
    pool.setParticleAt(i, {
      startX: clampedSx,
      startY: sy,
      ctrlX: clampedSx + (dx - clampedSx) * (0.28 + n3 * 0.2) + (n4 - 0.5) * 38,
      ctrlY: targetY + (sy - targetY) * (0.34 + n1 * 0.14),
      dstX: dx,
      dstY: dy,
      birthT: n3 * 0.28,
      arriveT: 1.0 + wv * 0.82 + n2 * 0.16,
      phase: n4 * Math.PI * 2,
      driftAmp: 6 + n1 * 15,
      size: isPerim ? 7.2 + n2 * 4.4 : 6.6 + n3 * 4.8,
      baseAlpha: 0.62 + n4 * 0.36,
      spriteIdx: sprIdx,
      flags: (isPerim ? PARTICLE_FLAG_PERIMETER : 0) | PARTICLE_FLAG_WELD,
      priority: 6,
    })
  }

  // 复用共享斜切六边微晶甲片网格构建原语（精确保持 2/3 行与 160 上限）
  const plateBuffers = createPlateGridBuffers(MAX_PLATES)
  const plateCount = buildPlateGrid(
    { x: targetX, y: targetY, w: safeTargetW, h: safeTargetH },
    { maxPlates: MAX_PLATES, direction: 'center-out', exactCapsuleRows: true },
    plateBuffers
  )

  const drawSamples = new Float32Array(MAX_PERF_SAMPLES)
  let perfFrameCount = 0
  let handoffSent = false
  let completed = false
  let cancelled = false
  let rafId: number | null = null
  const startWallTs = performance.now()

  const emitSolidify = (
    phase: NanoCoalesceSolidifyState['phase'],
    progress: number,
    horiz: number,
    vert: number
  ): void => {
    solidifyBuf.phase = phase
    solidifyBuf.progress = progress
    solidifyBuf.solidHorizontalFrac = horiz
    solidifyBuf.solidVerticalFrac = vert
    onSolidifyFrame?.(solidifyBuf)
  }

  /** 核心零分配渲染函数（同时服务实时 rAF 与确定性采样）。 */
  const renderFrame = (elapsed: number): number => {
    const t0 = performance.now()
    const t = elapsed < 0 ? 0 : elapsed
    const progress = clamp01(t / T_DURATION)

    ctx.clearRect(0, 0, safeStageW, safeStageH)

    // 1. 计算与甲片前沿严格错开贴合的实体化进度
    let waveP = 0
    if (t < T_ASCENT_END) {
      emitSolidify('ascent', progress, 0, 0)
    } else if (t < T_ASSEMBLE_END) {
      const rawW = clamp01((t - T_ASCENT_END) / (T_ASSEMBLE_END - T_ASCENT_END))
      waveP = easeInOutCubic(rawW)
      // 略微超前于甲片波前前沿，杜绝亮底右端被 DOM clip 提前截断产生缺口
      const solidH = waveP > 0.02 ? clamp01(waveP * 1.02 + 0.015) : 0
      const solidV = easeOutCubic(clamp01(rawW / 0.32))
      emitSolidify('assemble', progress, solidH, solidV)
    } else if (t < T_DURATION) {
      waveP = 1
      emitSolidify('seal', progress, 1, 1)
    } else {
      waveP = 1
      emitSolidify('done', 1, 1, 1)
    }

    // 2. 使用 evalAll（不销毁 ACTIVE 标志，确保 manualClock / renderAt 任意时间点回放零丢失）
    pool.evalAll(t, tmpPt)
    pool.drawTrailsBatched(ctx, t, atlas, tmpPt, 0.04)

    // 3. 阶段二：在推进前沿窄带绘制斜切六边微晶甲片与游走熔接火花
    if (t >= T_ASCENT_END - 0.04 && t < T_ASSEMBLE_END + 0.08) {
      ctx.save()
      if (capsulePath) ctx.clip(capsulePath)

      drawPlateWavefront(
        ctx,
        plateBuffers,
        plateCount,
        waveP,
        {
          bandBack: -0.14,
          bandFront: 0.08,
          bevel: 2.8,
          midX,
          direction: 'center-out',
        },
        atlas
      )

      const alignedSolidH = waveP > 0.02 ? clamp01(waveP * 1.02 + 0.015) : waveP
      const frontHalf = alignedSolidH * halfW
      if (frontHalf > 1.5 && frontHalf < halfW + 4) {
        const seamAlpha = Math.sin(clamp01(waveP) * Math.PI) * 0.88
        ctx.globalAlpha = seamAlpha
        ctx.fillStyle = atlas.seamFrontCss
        ctx.fillRect(midX + frontHalf - 0.75, targetY, 1.5, safeTargetH)
        ctx.fillRect(midX - frontHalf - 0.75, targetY, 1.5, safeTargetH)

        if (spriteWeld) {
          const sparkY1 = targetY + safeTargetH * (0.5 + 0.34 * Math.sin(t * 21.0))
          const sparkY2 = targetY + safeTargetH * (0.5 - 0.34 * Math.sin(t * 17.5 + 1.1))
          const sparkSz = 16
          ctx.globalAlpha = seamAlpha * 0.92
          ctx.drawImage(spriteWeld, midX + frontHalf - sparkSz * 0.5, sparkY1 - sparkSz * 0.5, sparkSz, sparkSz)
          ctx.drawImage(spriteWeld, midX - frontHalf - sparkSz * 0.5, sparkY2 - sparkSz * 0.5, sparkSz, sparkSz)
        }
      }

      ctx.restore()
    }

    // 4. 复用共享池绘制全部粒子精灵与锁死瞬间暖银十字星焊点
    pool.drawSpritesAndWelds(ctx, t, atlas, 0.22, 0.24)

    // 5. 阶段三：双道克制银白封边微光对称掠向左右端盖，并于终态前 80ms 彻底归零无残球
    const sealEndSec = T_DURATION - 0.08
    if (t >= T_ASSEMBLE_END - 0.06 && t < sealEndSec) {
      const sealU = clamp01((t - (T_ASSEMBLE_END - 0.06)) / (sealEndSec - (T_ASSEMBLE_END - 0.06)))
      const sealEnv = Math.sin(sealU * Math.PI) * Math.pow(1 - sealU, 0.55)
      if (sealEnv > 0.015) {
        if (sealStrokePath) {
          ctx.globalAlpha = sealEnv * 0.58
          ctx.strokeStyle = atlas.rimSealCss
          ctx.lineWidth = 1.05
          ctx.stroke(sealStrokePath)
        }

        if (spriteSheen) {
          const sheenSz = 16
          const easedSeal = easeOutCubic(sealU)
          ctx.globalAlpha = sealEnv * 0.85
          if (isDockedTop) {
            // notch 贴顶形态：从底缘中点沿内缩曲线对称扫向左右耳翼尖端后平滑消隐
            sampleContourPoint(sealContourSpec, 0.5 + easedSeal * 0.48, tmpPt)
            ctx.drawImage(spriteSheen, tmpPt[0] - sheenSz * 0.5, tmpPt[1] - sheenSz * 0.5, sheenSz, sheenSz)
            sampleContourPoint(sealContourSpec, 0.5 - easedSeal * 0.48, tmpPt)
            ctx.drawImage(spriteSheen, tmpPt[0] - sheenSz * 0.5, tmpPt[1] - sheenSz * 0.5, sheenSz, sheenSz)
          } else {
            // floating 悬浮形态：安全内缩 4.5px 防 y=0 硬切半截
            const ix = targetX + floatingSealInset
            const iy = targetY + floatingSealInset
            const iw = Math.max(4, safeTargetW - floatingSealInset * 2)
            const ih = Math.max(4, safeTargetH - floatingSealInset * 2)
            const ir = Math.max(0, safeRadius - floatingSealInset)
            sampleHalfPerimeterFromTopCenter(ix, iy, iw, ih, ir, false, 1, easedSeal, tmpPt)
            ctx.drawImage(spriteSheen, tmpPt[0] - sheenSz * 0.5, tmpPt[1] - sheenSz * 0.5, sheenSz, sheenSz)
            sampleHalfPerimeterFromTopCenter(ix, iy, iw, ih, ir, false, -1, easedSeal, tmpPt)
            ctx.drawImage(spriteSheen, tmpPt[0] - sheenSz * 0.5, tmpPt[1] - sheenSz * 0.5, sheenSz, sheenSz)
          }
        }
      }
    }

    ctx.globalAlpha = 1
    return performance.now() - t0
  }

  const finishOnce = (): void => {
    if (completed || cancelled) return
    completed = true
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
    ctx.clearRect(0, 0, safeStageW, safeStageH)
    emitSolidify('done', 1, 1, 1)
    if (!handoffSent) {
      handoffSent = true
      onHandoff?.()
    }
    const metrics = finalizeMetrics(drawSamples, perfFrameCount, performance.now() - startWallTs)
    onComplete?.(metrics)
  }

  const tick = (now: number): void => {
    if (cancelled || completed) return
    const elapsed = (now - startWallTs) / 1000

    if (!handoffSent && elapsed >= T_ASSEMBLE_END) {
      handoffSent = true
      onHandoff?.()
    }

    const drawMs = renderFrame(elapsed)
    if (perfFrameCount < MAX_PERF_SAMPLES) {
      drawSamples[perfFrameCount] = drawMs
    }
    perfFrameCount++

    if (elapsed >= T_DURATION) {
      finishOnce()
      return
    }
    rafId = requestAnimationFrame(tick)
  }

  if (manualClock) {
    renderFrame(0)
  } else {
    rafId = requestAnimationFrame(tick)
  }

  return {
    cancel: () => {
      if (cancelled) return
      cancelled = true
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      ctx.clearRect(0, 0, safeStageW, safeStageH)
    },
    renderAt: (elapsedSec: number): number => {
      if (cancelled) return 0
      return renderFrame(elapsedSec)
    },
    durationSec: T_DURATION,
  }
}

/** 兼容旧版 SplashWindow 调用签名的薄包装。 */
export function runStartupCoalesce(options: StartupCoalesceOptions): () => void {
  const { canvas, payload, theme, reducedMotion, onHandoff, onComplete } = options
  const handle = runNanoArmorCoalesce({
    canvas,
    stageWidth: payload.screenW || window.innerWidth,
    stageHeight: payload.screenH || window.innerHeight,
    targetX: payload.targetX,
    targetY: payload.targetY,
    targetW: payload.targetW,
    targetH: payload.targetH,
    cornerRadius: payload.cornerRadius,
    theme,
    reducedMotion,
    onHandoff,
    onComplete: () => onComplete(),
  })
  return handle.cancel
}
