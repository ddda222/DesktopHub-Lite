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
 *    - 1.16s – 2.02s 活跃波前内绘制交错金属纳米甲片扣入、0.8px 银白斜切熔接缝与前沿竖向熔接光缝，
 *      同时同帧零漂移回传 `solidHorizontalFrac / solidVerticalFrac`，驱动真实灵动岛 DOM 由内向外“生长/实体化”。
 * 3. 阶段三（2.02s – 2.38s）封边掠光与零占用退场：
 *    - 2.02s 真实灵动岛 100% 显现并清除 clip-path；两道细腻银白封边微光自中心对称掠向左右端盖；
 *    - 2.38s 清空画布、停止 rAF、回调 `onComplete(metrics)`，空闲 CPU / GPU 占用为 0%。
 *
 * 性能优化设计：
 * - 初始化一次性预渲染 5 张离屏精灵贴图（Sprite Stamp），帧循环严禁 `shadowBlur` / `ctx.filter` / 渐变对象；
 * - 全部粒子与甲片状态预分配于扁平 `Float32Array` / `Uint8Array`（SoA），帧内零对象分配、零闭包、零 GC；
 * - 尾迹按亮/暗两档合批，每帧仅 2 次 `beginPath/stroke`；
 * - 帧循环内严禁读取 DOM 几何、严禁触发 React 重渲染或 Tauri IPC。
 */
import { hexToRgbTuple, readNanoCoalescePalette, type NanoCoalescePalette } from '../../colors'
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
  /** 供后台无头 Playwright 确定性逐帧采样 */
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

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v)

const easeOutCubic = (t: number): number => {
  const k = 1 - clamp01(t)
  return 1 - k * k * k
}

const easeInOutCubic = (t: number): number => {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - (2 - 2 * x) * (2 - 2 * x) * (2 - 2 * x) / 2
}

const hash01 = (seed: number): number => {
  const v = Math.sin(seed) * 43758.5453123
  return v - Math.floor(v)
}

function rgbaStr(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp01(alpha).toFixed(3)})`
}

/** 创建圆形粒子离屏精灵贴图（中心锐利亮核 + 柔和光晕 + 极淡对比环，杜绝 shadowBlur）。 */
function createParticleSprite(
  size: number,
  coreRgb: [number, number, number],
  haloRgb: [number, number, number],
  rimRgb: [number, number, number],
  coreStopAlpha: number,
  rimAlpha: number
): HTMLCanvasElement {
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5
  const grad = octx.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, rgbaStr(coreRgb, coreStopAlpha))
  grad.addColorStop(0.28, rgbaStr(coreRgb, coreStopAlpha * 0.90))
  grad.addColorStop(0.50, rgbaStr(haloRgb, 0.36))
  grad.addColorStop(0.72, rgbaStr(haloRgb, 0.09))
  grad.addColorStop(0.84, rgbaStr(rimRgb, rimAlpha))
  grad.addColorStop(1, rgbaStr(haloRgb, 0))
  octx.fillStyle = grad
  octx.fillRect(0, 0, size, size)
  return off
}

/** 创建克制锐利的暖银十字星熔接微光精灵（甲片咬合锁死瞬间触发）。 */
function createWeldSprite(
  size: number,
  coreRgb: [number, number, number],
  bevelRgb: [number, number, number]
): HTMLCanvasElement {
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5

  const halo = octx.createRadialGradient(c, c, 0, c, c, c * 0.92)
  halo.addColorStop(0, rgbaStr(coreRgb, 0.95))
  halo.addColorStop(0.18, rgbaStr(bevelRgb, 0.58))
  halo.addColorStop(0.46, rgbaStr(bevelRgb, 0.14))
  halo.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = halo
  octx.fillRect(0, 0, size, size)

  // 水平与竖向精细金属星芒（不使用模糊滤镜，保持锐利机械感）
  const hGrad = octx.createLinearGradient(0, c, size, c)
  hGrad.addColorStop(0, rgbaStr(bevelRgb, 0))
  hGrad.addColorStop(0.36, rgbaStr(bevelRgb, 0.48))
  hGrad.addColorStop(0.5, rgbaStr(coreRgb, 0.92))
  hGrad.addColorStop(0.64, rgbaStr(bevelRgb, 0.48))
  hGrad.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = hGrad
  octx.fillRect(2, c - 0.8, size - 4, 1.6)

  const vGrad = octx.createLinearGradient(c, 0, c, size)
  vGrad.addColorStop(0, rgbaStr(bevelRgb, 0))
  vGrad.addColorStop(0.38, rgbaStr(bevelRgb, 0.36))
  vGrad.addColorStop(0.5, rgbaStr(coreRgb, 0.78))
  vGrad.addColorStop(0.62, rgbaStr(bevelRgb, 0.36))
  vGrad.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = vGrad
  octx.fillRect(c - 0.7, 6, 1.4, size - 12)
  return off
}

/** 创建细腻银白封边高光精灵（收尾封边掠光专用）。 */
function createSheenSprite(
  size: number,
  coreRgb: [number, number, number],
  primaryRgb: [number, number, number]
): HTMLCanvasElement {
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5
  const grad = octx.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, rgbaStr(coreRgb, 0.92))
  grad.addColorStop(0.28, rgbaStr(primaryRgb, 0.42))
  grad.addColorStop(0.62, rgbaStr(primaryRgb, 0.08))
  grad.addColorStop(1, rgbaStr(primaryRgb, 0))
  octx.fillStyle = grad
  octx.fillRect(0, 0, size, size)
  return off
}

/** 构建目标胶囊轮廓 Path2D（贴顶形态顶边平直、仅底角圆角）。 */
function buildCapsulePath(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  isDockedTop: boolean
): Path2D {
  const p = new Path2D()
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  const topR = isDockedTop ? 0 : rad
  p.moveTo(x + topR, y)
  p.lineTo(x + w - topR, y)
  if (topR > 0) {
    p.quadraticCurveTo(x + w, y, x + w, y + topR)
  }
  p.lineTo(x + w, y + h - rad)
  if (rad > 0) {
    p.quadraticCurveTo(x + w, y + h, x + w - rad, y + h)
  }
  p.lineTo(x + rad, y + h)
  if (rad > 0) {
    p.quadraticCurveTo(x, y + h, x, y + h - rad)
  }
  p.lineTo(x, y + topR)
  if (topR > 0) {
    p.quadraticCurveTo(x, y, x + topR, y)
  }
  p.closePath()
  return p
}

// 标量输出缓冲，避免轮廓采样在初始化与帧内产生临时对象
let outPtX = 0
let outPtY = 0

/** 沿圆角矩形周长按 [0..1] 归一化弧长等距采样，结果写入模块级标量。 */
function sampleCapsulePerimeterScalar(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  isDockedTop: boolean,
  frac: number
): void {
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  const topR = isDockedTop ? 0 : rad
  const topStraight = Math.max(0, w - 2 * topR)
  const botStraight = Math.max(0, w - 2 * rad)
  const sideStraight = Math.max(0, h - topR - rad)
  const topArc = Math.PI * 0.5 * topR
  const botArc = Math.PI * 0.5 * rad
  const totalLen = topStraight + botStraight + 2 * sideStraight + 2 * topArc + 2 * botArc
  let d = (((frac % 1) + 1) % 1) * totalLen

  if (d <= topStraight) {
    outPtX = x + topR + d
    outPtY = y
    return
  }
  d -= topStraight
  if (d <= topArc) {
    const a = -Math.PI * 0.5 + (d / Math.max(0.001, topArc)) * (Math.PI * 0.5)
    outPtX = x + w - topR + Math.cos(a) * topR
    outPtY = y + topR + Math.sin(a) * topR
    return
  }
  d -= topArc
  if (d <= sideStraight) {
    outPtX = x + w
    outPtY = y + topR + d
    return
  }
  d -= sideStraight
  if (d <= botArc) {
    const a = (d / Math.max(0.001, botArc)) * (Math.PI * 0.5)
    outPtX = x + w - rad + Math.cos(a) * rad
    outPtY = y + h - rad + Math.sin(a) * rad
    return
  }
  d -= botArc
  if (d <= botStraight) {
    outPtX = x + w - rad - d
    outPtY = y + h
    return
  }
  d -= botStraight
  if (d <= botArc) {
    const a = Math.PI * 0.5 + (d / Math.max(0.001, botArc)) * (Math.PI * 0.5)
    outPtX = x + rad + Math.cos(a) * rad
    outPtY = y + h - rad + Math.sin(a) * rad
    return
  }
  d -= botArc
  if (d <= sideStraight) {
    outPtX = x
    outPtY = y + h - rad - d
    return
  }
  d -= sideStraight
  const a = Math.PI + (d / Math.max(0.001, topArc)) * (Math.PI * 0.5)
  outPtX = x + topR + Math.cos(a) * topR
  outPtY = y + topR + Math.sin(a) * topR
}

/** 采样圆角矩形上下对称单翼路径（用于封边双道掠光从中心顶脊向左右端盖推进）。 */
function sampleHalfPerimeterFromTopCenter(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  isDockedTop: boolean,
  side: 1 | -1,
  u: number
): void {
  const halfFrac = clamp01(u) * 0.5
  const topR = isDockedTop ? 0 : Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  const topStraight = Math.max(0, w - 2 * topR)
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  const botStraight = Math.max(0, w - 2 * rad)
  const sideStraight = Math.max(0, h - topR - rad)
  const totalLen =
    topStraight + botStraight + 2 * sideStraight + Math.PI * topR + Math.PI * rad
  const centerFrac = (topStraight * 0.5) / Math.max(1, totalLen)
  const frac = side === 1 ? centerFrac + halfFrac : centerFrac - halfFrac
  sampleCapsulePerimeterScalar(x, y, w, h, r, isDockedTop, frac)
}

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

  const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
  canvas.width = Math.round(safeStageW * dpr)
  canvas.height = Math.round(safeStageH * dpr)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

  // 读取中性金属材质调色盘（初始化一次性解析 RGB）
  const palette: NanoCoalescePalette = readNanoCoalescePalette(theme)
  const coreRgb = hexToRgbTuple(palette.core)
  const primaryRgb = hexToRgbTuple(palette.primary)
  const secondaryRgb = hexToRgbTuple(palette.secondary)
  const bevelRgb = hexToRgbTuple(palette.plateBevel)
  const plateRgb = hexToRgbTuple(palette.plateFill)
  const shellRgb = hexToRgbTuple(palette.shellFill)
  const rimRgb = hexToRgbTuple(palette.contrastRim)

  // 一次性预渲染离屏精灵贴图（帧循环零 shadowBlur、零 createRadialGradient）
  const spriteCore = createParticleSprite(32, coreRgb, primaryRgb, rimRgb, 0.98, 0.08)
  const spriteSilver = createParticleSprite(32, primaryRgb, secondaryRgb, rimRgb, 0.92, 0.07)
  const spriteGraphite = createParticleSprite(32, secondaryRgb, plateRgb, rimRgb, 0.78, 0.06)
  const spriteWeld = createWeldSprite(48, coreRgb, bevelRgb)
  const spriteSheen = createSheenSprite(40, coreRgb, primaryRgb)
  const sprites = [spriteCore, spriteSilver, spriteGraphite]

  // 预构建目标轮廓 Path2D 与静态颜色字符串（帧循环零字符串拼接）
  const capsulePath = buildCapsulePath(targetX, targetY, safeTargetW, safeTargetH, safeRadius, isDockedTop)
  const trailStrokeAscent = rgbaStr(primaryRgb, 0.16)
  const trailStrokeSnap = rgbaStr(primaryRgb, 0.28)
  const trailStrokeDim = rgbaStr(secondaryRgb, 0.12)
  const plateFillCss = rgbaStr(plateRgb, 0.94)
  const shellFillCss = rgbaStr(shellRgb, 0.96)
  const plateBevelCss = rgbaStr(bevelRgb, 0.72)
  const seamFrontCss = rgbaStr(coreRgb, 0.78)
  const rimSealCss = rgbaStr(bevelRgb, 0.42)

  // 预分配 SoA 扁平 TypedArray（帧内零对象创建、零扩容、零 GC）
  const startX = new Float32Array(DOT_COUNT)
  const startY = new Float32Array(DOT_COUNT)
  const ctrlX = new Float32Array(DOT_COUNT)
  const ctrlY = new Float32Array(DOT_COUNT)
  const dstX = new Float32Array(DOT_COUNT)
  const dstY = new Float32Array(DOT_COUNT)
  const curX = new Float32Array(DOT_COUNT)
  const curY = new Float32Array(DOT_COUNT)
  const birthT = new Float32Array(DOT_COUNT)
  const arriveT = new Float32Array(DOT_COUNT)
  const waveArr = new Float32Array(DOT_COUNT)
  const phaseArr = new Float32Array(DOT_COUNT)
  const driftAmp = new Float32Array(DOT_COUNT)
  const sizeArr = new Float32Array(DOT_COUNT)
  const baseAlpha = new Float32Array(DOT_COUNT)
  const spriteIdx = new Uint8Array(DOT_COUNT)
  const isPerimeter = new Uint8Array(DOT_COUNT)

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

    if (i < perimeterCount) {
      sampleCapsulePerimeterScalar(
        targetX,
        targetY,
        safeTargetW,
        safeTargetH,
        safeRadius,
        isDockedTop,
        i / perimeterCount
      )
      dstX[i] = outPtX
      dstY[i] = outPtY
      isPerimeter[i] = 1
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
      dstX[i] = targetX + padX + Math.min(1, colFrac + stagger) * Math.max(6, safeTargetW - padX * 2)
      dstY[i] = targetY + padY + rowFrac * Math.max(2, safeTargetH - padY * 2)
      isPerimeter[i] = 0
    }

    // 空间装配波前：自中心顶脊向外翼与底缘递进
    const normDx = Math.abs(dstX[i] - midX) / halfW
    const normDy = clamp01((dstY[i] - targetY) / safeTargetH)
    const wv = clamp01(0.80 * normDx + 0.20 * normDy)
    waveArr[i] = wv

    // 起点分布于下方上升走廊（带自然错落层次与横向余量）
    const sx = midX + (n1 - 0.5) * 2 * spawnSpreadHalfW
    const clampedSx = Math.max(18, Math.min(safeStageW - 18, sx))
    const sy = spawnTop + (spawnBottom - spawnTop) * (0.12 + n2 * 0.88)
    startX[i] = clampedSx
    startY[i] = sy

    // 控制点营造上升途中的柔和汇聚弧线，避免僵硬直线
    ctrlX[i] = clampedSx + (dstX[i] - clampedSx) * (0.28 + n3 * 0.20) + (n4 - 0.5) * 38
    ctrlY[i] = targetY + (sy - targetY) * (0.34 + n1 * 0.14)

    // 阶段一错峰浮现，按波前在 1.00s – 1.98s 内依次磁吸咬合落位
    birthT[i] = n3 * 0.28
    arriveT[i] = 1.00 + wv * 0.82 + n2 * 0.16
    phaseArr[i] = n4 * Math.PI * 2
    driftAmp[i] = 6 + n1 * 15
    sizeArr[i] = isPerimeter[i] ? 7.2 + n2 * 4.4 : 6.6 + n3 * 4.8
    baseAlpha[i] = 0.62 + n4 * 0.36
    spriteIdx[i] = i % 5 === 0 ? 0 : i % 3 === 0 ? 2 : 1
    curX[i] = clampedSx
    curY[i] = sy
  }

  // 预构建精细斜切六边微晶甲片阵列（tileW ≈ 10..14px，贴合 Mark 50/85 纳米鳞甲密度）
  const plateRows = safeTargetH >= 28 ? 3 : 2
  const approxTileW = Math.max(10, Math.min(14, safeTargetW / 24))
  const cols = Math.max(10, Math.min(Math.floor(MAX_PLATES / plateRows), Math.round(safeTargetW / approxTileW)))
  const cellW = safeTargetW / cols
  const cellH = safeTargetH / plateRows
  const plateX = new Float32Array(MAX_PLATES)
  const plateY = new Float32Array(MAX_PLATES)
  const plateW = new Float32Array(MAX_PLATES)
  const plateH = new Float32Array(MAX_PLATES)
  const plateWave = new Float32Array(MAX_PLATES)
  const plateSeed = new Float32Array(MAX_PLATES)
  let plateCount = 0

  for (let row = 0; row < plateRows; row++) {
    const rowShift = row % 2 === 1 ? cellW * 0.5 : 0
    for (let col = -1; col <= cols; col++) {
      if (plateCount >= MAX_PLATES) break
      const rawLeft = targetX + col * cellW - rowShift
      const rawRight = rawLeft + cellW
      const clippedLeft = Math.max(targetX, rawLeft)
      const clippedRight = Math.min(targetX + safeTargetW, rawRight)
      if (clippedRight - clippedLeft < 2) continue
      const px = clippedLeft
      const py = targetY + row * cellH
      const pw = clippedRight - clippedLeft
      const ph = cellH
      const pcx = px + pw * 0.5
      const pcy = py + ph * 0.5
      const normDx = Math.abs(pcx - midX) / halfW
      const normDy = clamp01((pcy - targetY) / safeTargetH)
      plateX[plateCount] = px
      plateY[plateCount] = py
      plateW[plateCount] = pw
      plateH[plateCount] = ph
      plateWave[plateCount] = clamp01(0.82 * normDx + 0.18 * normDy)
      plateSeed[plateCount] = hash01((row * 37 + col * 13 + 7) * 19.37)
      plateCount++
    }
  }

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

  // 零分配标量坐标缓冲（供真实运动切线尾迹计算使用）
  let posX = 0
  let posY = 0
  const evalParticlePos = (i: number, time: number): number => {
    const b = birthT[i]
    const arr = arriveT[i]
    if (time <= b) {
      posX = startX[i]
      posY = startY[i]
      return 0
    }
    if (time >= arr) {
      posX = dstX[i]
      posY = dstY[i]
      return 1
    }
    const u = clamp01((time - b) / Math.max(0.2, arr - b))
    const inv = 1 - u
    const bx = inv * inv * startX[i] + 2 * inv * u * ctrlX[i] + u * u * dstX[i]
    const by = inv * inv * startY[i] + 2 * inv * u * ctrlY[i] + u * u * dstY[i]
    const easeU = u < 0.68 ? u * 0.86 : 0.5848 + easeOutCubic((u - 0.68) / 0.32) * 0.4152
    const eInv = 1 - easeU
    const mx = eInv * eInv * startX[i] + 2 * eInv * easeU * ctrlX[i] + easeU * easeU * dstX[i]
    const my = eInv * eInv * startY[i] + 2 * eInv * easeU * ctrlY[i] + easeU * easeU * dstY[i]
    const driftFade = inv * inv
    const drift = Math.sin(my * 0.017 + phaseArr[i] + time * 1.45) * driftAmp[i] * driftFade
    posX = mx * 0.85 + bx * 0.15 + drift
    posY = my * 0.85 + by * 0.15
    return u
  }

  /** 绘制斜切六边形/倒角微晶甲片路径并仅在前沿边加锐利银白高光。 */
  const fillBeveledPlate = (x: number, y: number, w: number, h: number, bevel: number): void => {
    const ch = Math.min(bevel, w * 0.32, h * 0.36)
    ctx.beginPath()
    ctx.moveTo(x + ch, y)
    ctx.lineTo(x + w - ch, y)
    ctx.lineTo(x + w, y + ch)
    ctx.lineTo(x + w, y + h - ch)
    ctx.lineTo(x + w - ch, y + h)
    ctx.lineTo(x + ch, y + h)
    ctx.lineTo(x, y + h - ch)
    ctx.lineTo(x, y + ch)
    ctx.closePath()
    ctx.fill()
  }

  /** 绘制前沿单侧斜角微光边，避免四边封闭白框“砖墙感”。 */
  const strokeLeadingBevelEdge = (
    x: number,
    y: number,
    w: number,
    h: number,
    bevel: number,
    rightSide: boolean
  ): void => {
    const ch = Math.min(bevel, w * 0.32, h * 0.36)
    ctx.beginPath()
    if (rightSide) {
      ctx.moveTo(x + w - ch, y)
      ctx.lineTo(x + w, y + ch)
      ctx.lineTo(x + w, y + h - ch)
      ctx.lineTo(x + w - ch, y + h)
    } else {
      ctx.moveTo(x + ch, y)
      ctx.lineTo(x, y + ch)
      ctx.lineTo(x, y + h - ch)
      ctx.lineTo(x + ch, y + h)
    }
    ctx.stroke()
  }

  /** 核心零分配渲染函数（同时服务实时 rAF 与 Playwright 确定性采样）。 */
  const renderFrame = (elapsed: number): number => {
    const t0 = performance.now()
    const t = elapsed < 0 ? 0 : elapsed
    const progress = clamp01(t / T_DURATION)

    ctx.clearRect(0, 0, safeStageW, safeStageH)

    // 1. 计算与甲片前沿严格错开贴合的实体化进度（真实文字已显现区绝不被甲片覆盖）
    let waveP = 0
    if (t < T_ASCENT_END) {
      emitSolidify('ascent', progress, 0, 0)
    } else if (t < T_ASSEMBLE_END) {
      const rawW = clamp01((t - T_ASCENT_END) / (T_ASSEMBLE_END - T_ASCENT_END))
      waveP = easeInOutCubic(rawW)
      const solidH = clamp01(waveP * 1.04 - 0.08)
      const solidV = easeOutCubic(clamp01(rawW / 0.32))
      emitSolidify('assemble', progress, solidH, solidV)
    } else if (t < T_DURATION) {
      waveP = 1
      emitSolidify('seal', progress, 1, 1)
    } else {
      waveP = 1
      emitSolidify('done', 1, 1, 1)
    }

    // 2. 更新全部粒子当前位置
    for (let i = 0; i < DOT_COUNT; i++) {
      evalParticlePos(i, t)
      curX[i] = posX
      curY[i] = posY
    }

    // 基于真实运动切线（t 与 t - 0.022s）分三档合批绘制自然尾迹，彻底消除僵硬直线针感
    ctx.lineCap = 'round'

    // 阶段一：克制柔和上升尾迹（3..7px，alpha = 0.16）
    ctx.lineWidth = 1.15
    ctx.strokeStyle = trailStrokeAscent
    ctx.beginPath()
    for (let i = 0; i < DOT_COUNT; i++) {
      if (spriteIdx[i] === 2) continue
      const b = birthT[i]
      const arr = arriveT[i]
      if (t <= b + 0.04 || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.2, arr - b))
      if (u > 0.68) continue
      evalParticlePos(i, Math.max(b, t - 0.022))
      const dx = curX[i] - posX
      const dy = curY[i] - posY
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(7, Math.max(3, dist * 1.05))
      const invLen = 1 / dist
      ctx.moveTo(curX[i], curY[i])
      ctx.lineTo(curX[i] - dx * invLen * len, curY[i] - dy * invLen * len)
    }
    ctx.stroke()

    // 阶段二：磁吸加速扣合尾迹（8..15px，alpha = 0.28）
    ctx.lineWidth = 1.25
    ctx.strokeStyle = trailStrokeSnap
    ctx.beginPath()
    for (let i = 0; i < DOT_COUNT; i++) {
      if (spriteIdx[i] === 2) continue
      const b = birthT[i]
      const arr = arriveT[i]
      if (t <= b + 0.04 || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.2, arr - b))
      if (u <= 0.68) continue
      evalParticlePos(i, Math.max(b, t - 0.022))
      const dx = curX[i] - posX
      const dy = curY[i] - posY
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(15, Math.max(8, dist * 1.65))
      const invLen = 1 / dist
      ctx.moveTo(curX[i], curY[i])
      ctx.lineTo(curX[i] - dx * invLen * len, curY[i] - dy * invLen * len)
    }
    ctx.stroke()

    // 暗档远景柔尾迹
    ctx.lineWidth = 0.85
    ctx.strokeStyle = trailStrokeDim
    ctx.beginPath()
    for (let i = 0; i < DOT_COUNT; i++) {
      if (spriteIdx[i] !== 2) continue
      const b = birthT[i]
      const arr = arriveT[i]
      if (t <= b + 0.04 || t >= arr) continue
      evalParticlePos(i, Math.max(b, t - 0.022))
      const dx = curX[i] - posX
      const dy = curY[i] - posY
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(6, Math.max(2.5, dist * 0.9))
      const invLen = 1 / dist
      ctx.moveTo(curX[i], curY[i])
      ctx.lineTo(curX[i] - dx * invLen * len, curY[i] - dy * invLen * len)
    }
    ctx.stroke()

    // 3. 阶段二：在尚未被真实 DOM 接管的推进前沿窄带绘制斜切六边微晶甲片与游走熔接火花
    if (t >= T_ASCENT_END - 0.04 && t < T_ASSEMBLE_END + 0.08) {
      ctx.save()
      ctx.clip(capsulePath)

      for (let p = 0; p < plateCount; p++) {
        const pw = plateWave[p]
        const dist = waveP - pw
        // 严格限定在推进前沿窄带 [-0.16, +0.05]，一旦越过 +0.02 迅速消融，绝不遮挡中心真实文字
        if (dist < -0.16 || dist > 0.05) continue

        const snapT = clamp01((dist + 0.16) / 0.16)
        const fadeT = dist > 0.02 ? clamp01(1 - (dist - 0.02) / 0.03) : dist > 0 ? 1 - (dist / 0.02) * 0.35 : 1
        const alpha = (0.36 + 0.64 * easeOutCubic(snapT)) * fadeT
        if (alpha <= 0.02) continue

        const scale = 0.68 + 0.32 * easeOutCubic(snapT)
        const w = plateW[p] * scale - 0.4
        const h = plateH[p] * scale - 0.4
        const x = plateX[p] + (plateW[p] - w) * 0.5
        const y = plateY[p] + (plateH[p] - h) * 0.5
        const rightSide = plateX[p] + plateW[p] * 0.5 >= midX

        ctx.globalAlpha = alpha * 0.94
        ctx.fillStyle = plateSeed[p] > 0.45 ? plateFillCss : shellFillCss
        fillBeveledPlate(x, y, Math.max(2, w), Math.max(2, h), 2.8)

        // 仅勾勒前沿斜角银白高光，消除矩形“砖墙格”边框感
        ctx.globalAlpha = alpha * (0.42 + 0.46 * snapT)
        ctx.strokeStyle = plateBevelCss
        ctx.lineWidth = 0.75
        strokeLeadingBevelEdge(x, y, Math.max(2, w), Math.max(2, h), 2.8, rightSide)
      }

      // 左右对称推进前沿的极细竖向熔接光缝 + 沿前沿上下游走的暖银熔接火花
      const frontHalf = waveP * halfW
      if (frontHalf > 1.5 && frontHalf < halfW + 4) {
        const seamAlpha = Math.sin(clamp01(waveP) * Math.PI) * 0.85
        ctx.globalAlpha = seamAlpha
        ctx.fillStyle = seamFrontCss
        ctx.fillRect(midX + frontHalf - 0.75, targetY, 1.5, safeTargetH)
        ctx.fillRect(midX - frontHalf - 0.75, targetY, 1.5, safeTargetH)

        const sparkY1 = targetY + safeTargetH * (0.5 + 0.34 * Math.sin(t * 21.0))
        const sparkY2 = targetY + safeTargetH * (0.5 - 0.34 * Math.sin(t * 17.5 + 1.1))
        const sparkSz = 16
        ctx.globalAlpha = seamAlpha * 0.9
        ctx.drawImage(spriteWeld, midX + frontHalf - sparkSz * 0.5, sparkY1 - sparkSz * 0.5, sparkSz, sparkSz)
        ctx.drawImage(spriteWeld, midX - frontHalf - sparkSz * 0.5, sparkY2 - sparkSz * 0.5, sparkSz, sparkSz)
      }

      ctx.restore()
    }

    // 4. 绘制全部粒子精灵与锁死瞬间金属十字星熔接微光（零 shadowBlur）
    ctx.globalCompositeOperation = 'source-over'
    for (let i = 0; i < DOT_COUNT; i++) {
      const b = birthT[i]
      if (t <= b) continue

      const arr = arriveT[i]
      const fadeIn = clamp01((t - b) / 0.22)
      let alpha = baseAlpha[i] * fadeIn
      let sz = sizeArr[i]

      if (t >= arr) {
        const lockAge = t - arr
        // 粒子扣死在靶点上短暂保持高光形态，随后随波前融进甲片/真实实体
        if (lockAge > 0.24) continue
        const melt = clamp01(lockAge / 0.24)
        alpha = baseAlpha[i] * (1 - melt * melt)
        sz = sizeArr[i] * (1.06 - melt * 0.28)

        // 咬合锁死前 0.14s 触发克制的暖银十字星熔接闪光
        if (lockAge < 0.14) {
          const weldAlpha = (1 - lockAge / 0.14) * (isPerimeter[i] ? 0.78 : 0.56)
          const weldSz = isPerimeter[i] ? 16 : 12
          ctx.globalAlpha = weldAlpha
          ctx.drawImage(spriteWeld, curX[i] - weldSz * 0.5, curY[i] - weldSz * 0.5, weldSz, weldSz)
        }
      }

      if (alpha <= 0.015) continue
      const spr = sprites[spriteIdx[i]]
      ctx.globalAlpha = alpha
      ctx.drawImage(spr, curX[i] - sz * 0.5, curY[i] - sz * 0.5, sz, sz)
    }

    // 5. 阶段三：双道克制银白封边微光自中心顶脊对称掠向左右端盖
    if (t >= T_ASSEMBLE_END - 0.06 && t < T_DURATION) {
      const sealU = clamp01((t - (T_ASSEMBLE_END - 0.06)) / (T_DURATION - (T_ASSEMBLE_END - 0.06)))
      const sealEnv = Math.sin(sealU * Math.PI)
      if (sealEnv > 0.01) {
        ctx.globalAlpha = sealEnv * 0.62
        ctx.strokeStyle = rimSealCss
        ctx.lineWidth = 1.05
        ctx.stroke(capsulePath)

        const sheenSz = 18
        sampleHalfPerimeterFromTopCenter(
          targetX,
          targetY,
          safeTargetW,
          safeTargetH,
          safeRadius,
          isDockedTop,
          1,
          easeOutCubic(sealU)
        )
        ctx.globalAlpha = sealEnv * 0.85
        ctx.drawImage(spriteSheen, outPtX - sheenSz * 0.5, outPtY - sheenSz * 0.5, sheenSz, sheenSz)

        sampleHalfPerimeterFromTopCenter(
          targetX,
          targetY,
          safeTargetW,
          safeTargetH,
          safeRadius,
          isDockedTop,
          -1,
          easeOutCubic(sealU)
        )
        ctx.drawImage(spriteSheen, outPtX - sheenSz * 0.5, outPtY - sheenSz * 0.5, sheenSz, sheenSz)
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
