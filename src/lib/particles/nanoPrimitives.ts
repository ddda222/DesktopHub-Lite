/**
 * 纳米微晶共享原语层（`nanoPrimitives.ts`）：
 * - 离屏钛银精灵图集与 LRU 调色缓存（`NanoSpriteAtlas`，零高斯模糊、零帧内渐变，强化亮底双对比暗衬环与暖琥珀金精灵）；
 * - 真 6 顶点正六边形蜂巢微晶网格与高性能窄带动态蜂巢波前（`buildPlateGrid` / `drawDynamicHexWavefront`）；
 * - 扁平 SoA 磁吸锁位微粒池（`NanoParticlePool`，2 段渐变彗星光丝尾迹、零帧内对象分配、零 `shift()`）；
 * - 全形态 `floating / notch` 安全内缩轮廓路径、等弧长采样、封边掠光、立体双线六角锁框与脉冲扩环。
 *
 * 所有纯算法与几何函数均无 DOM 依赖，可供 Node 单元测试直接加载验证。
 */
import {
  buildNotchPath,
  computeFluidEarBeziers,
  computeNotchEarMetrics,
  normalizeNotchAnchor,
  resolveAutoEarTension,
  type NotchAnchor,
} from '@/features/island/notchPath'
import { hexToRgbTuple, readNanoCoalescePalette, type NanoCoalescePalette } from './colors'

export const MAX_DAILY_PARTICLES = 128
export const MAX_DEFAULT_PLATES = 160
const MAX_ATLAS_CACHE = 4

export const PARTICLE_FLAG_PERIMETER = 1
export const PARTICLE_FLAG_WELD = 2
export const PARTICLE_FLAG_ACTIVE = 4
export const PARTICLE_FLAG_SNAP = 8

export const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v)

export const easeOutCubic = (t: number): number => {
  const k = 1 - clamp01(t)
  return 1 - k * k * k
}

export const easeInOutCubic = (t: number): number => {
  const x = clamp01(t)
  return x < 0.5 ? 4 * x * x * x : 1 - ((2 - 2 * x) * (2 - 2 * x) * (2 - 2 * x)) / 2
}

export const hash01 = (seed: number): number => {
  const v = Math.sin(seed) * 43758.5453123
  return v - Math.floor(v)
}

export function rgbaStr(rgb: [number, number, number], alpha: number): string {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamp01(alpha).toFixed(3)})`
}

// ---------------------------------------------------------------------------
// 1. 离屏钛银精灵图集与调色缓存（NanoSpriteAtlas）
// ---------------------------------------------------------------------------

export interface NanoSpriteAtlas {
  key: string
  palette: NanoCoalescePalette
  coreRgb: [number, number, number]
  primaryRgb: [number, number, number]
  secondaryRgb: [number, number, number]
  bevelRgb: [number, number, number]
  plateRgb: [number, number, number]
  shellRgb: [number, number, number]
  rimRgb: [number, number, number]
  /** 5 张预渲染离屏精灵 + 暖琥珀金核与呼吸柔晕（无 DOM 单测环境下为 null） */
  spriteCore: HTMLCanvasElement | null
  spriteSilver: HTMLCanvasElement | null
  spriteGraphite: HTMLCanvasElement | null
  spriteWeld: HTMLCanvasElement | null
  spriteSheen: HTMLCanvasElement | null
  spriteWarmTint: HTMLCanvasElement | null
  spriteAmberCore: HTMLCanvasElement | null
  spriteAmberHalo: HTMLCanvasElement | null
  sprites: [HTMLCanvasElement | null, HTMLCanvasElement | null, HTMLCanvasElement | null]
  /** 预计算静态 CSS 颜色字符串（帧循环零字符串拼接） */
  trailAscentCss: string
  trailAscentTailCss: string
  trailSnapCss: string
  trailSnapTailCss: string
  trailDimCss: string
  trailContrastCss: string
  plateFillCss: string
  shellFillCss: string
  hexFacetCss: string
  hexRimDarkCss: string
  plateBevelCss: string
  seamFrontCss: string
  rimSealCss: string
  lockBoxCss: string
  emberTrackCss: string
  emberContrastCss: string
  orbitTrailCss: string
  amberTrailFrontCss: string
  amberTrailTailCss: string
  amberRimCss: string
}

/** 创建圆形粒子离屏精灵贴图（中心锐利亮核 + 金属光晕 + 深石墨双对比暗衬环，兼容亮白桌面与深色底）。 */
export function createParticleSprite(
  size: number,
  coreRgb: [number, number, number],
  haloRgb: [number, number, number],
  rimRgb: [number, number, number],
  coreStopAlpha: number,
  rimAlpha: number
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5
  const outerRimAlpha = Math.max(rimAlpha, 0.46)
  const grad = octx.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, rgbaStr(coreRgb, coreStopAlpha))
  grad.addColorStop(0.26, rgbaStr(coreRgb, coreStopAlpha * 0.92))
  grad.addColorStop(0.46, rgbaStr(haloRgb, 0.56))
  grad.addColorStop(0.64, rgbaStr(rimRgb, outerRimAlpha))
  grad.addColorStop(0.84, rgbaStr(rimRgb, 0.14))
  grad.addColorStop(1, rgbaStr(haloRgb, 0))
  octx.fillStyle = grad
  octx.fillRect(0, 0, size, size)
  return off
}

/** 创建克制锐利的暖银十字星熔接微光精灵（带深石墨微衬环防亮底发白发糊，仅初始化离屏构建）。 */
export function createWeldSprite(
  size: number,
  coreRgb: [number, number, number],
  bevelRgb: [number, number, number],
  rimRgb: [number, number, number] = [22, 22, 27]
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5

  // 深石墨极淡微衬环，使星芒在纯白亮底桌面同样锐利立体
  const halo = octx.createRadialGradient(c, c, 0, c, c, c * 0.88)
  halo.addColorStop(0, rgbaStr(coreRgb, 0.98))
  halo.addColorStop(0.16, rgbaStr(bevelRgb, 0.62))
  halo.addColorStop(0.32, rgbaStr(rimRgb, 0.24))
  halo.addColorStop(0.58, rgbaStr(rimRgb, 0.1))
  halo.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = halo
  octx.fillRect(0, 0, size, size)

  // 水平与竖向锐利机械星芒（亮芯 + 细长延伸，零高斯模糊）
  const hGrad = octx.createLinearGradient(0, c, size, c)
  hGrad.addColorStop(0, rgbaStr(bevelRgb, 0))
  hGrad.addColorStop(0.3, rgbaStr(bevelRgb, 0.52))
  hGrad.addColorStop(0.5, rgbaStr(coreRgb, 0.98))
  hGrad.addColorStop(0.7, rgbaStr(bevelRgb, 0.52))
  hGrad.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = hGrad
  octx.fillRect(1, c - 0.9, size - 2, 1.8)
  octx.fillRect(0, c - 0.35, size, 0.7)

  const vGrad = octx.createLinearGradient(c, 0, c, size)
  vGrad.addColorStop(0, rgbaStr(bevelRgb, 0))
  vGrad.addColorStop(0.32, rgbaStr(bevelRgb, 0.44))
  vGrad.addColorStop(0.5, rgbaStr(coreRgb, 0.92))
  vGrad.addColorStop(0.68, rgbaStr(bevelRgb, 0.44))
  vGrad.addColorStop(1, rgbaStr(bevelRgb, 0))
  octx.fillStyle = vGrad
  octx.fillRect(c - 0.8, 3, 1.6, size - 6)
  octx.fillRect(c - 0.35, 1, 0.7, size - 2)
  return off
}

/** 创建细腻双对比银白封边高光精灵（收尾封边掠光专用，亮底不隐身）。 */
export function createSheenSprite(
  size: number,
  coreRgb: [number, number, number],
  primaryRgb: [number, number, number],
  rimRgb: [number, number, number] = [22, 22, 27]
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const off = document.createElement('canvas')
  off.width = size
  off.height = size
  const octx = off.getContext('2d')
  if (!octx) return off
  const c = size * 0.5
  const grad = octx.createRadialGradient(c, c, 0, c, c, c)
  grad.addColorStop(0, rgbaStr(coreRgb, 0.95))
  grad.addColorStop(0.26, rgbaStr(primaryRgb, 0.54))
  grad.addColorStop(0.52, rgbaStr(rimRgb, 0.26))
  grad.addColorStop(0.78, rgbaStr(primaryRgb, 0.06))
  grad.addColorStop(1, rgbaStr(primaryRgb, 0))
  octx.fillStyle = grad
  octx.fillRect(0, 0, size, size)
  return off
}

/** 创建带低饱和度混合色核的离屏微晕精灵（用于复制含 #RRGGBB 色值预览，替代硬圆点 ctx.arc）。 */
export function createTintedAccentSprite(
  hex: string,
  primaryRgb: [number, number, number],
  size = 16
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const [r, g, b] = hexToRgbTuple(hex)
  const mixed: [number, number, number] = [
    Math.round(r * 0.32 + primaryRgb[0] * 0.68),
    Math.round(g * 0.32 + primaryRgb[1] * 0.68),
    Math.round(b * 0.32 + primaryRgb[2] * 0.68),
  ]
  return createParticleSprite(size, mixed, primaryRgb, primaryRgb, 0.72, 0.04)
}

const atlasCache = new Map<string, NanoSpriteAtlas>()

/** 获取按主题、DPR 与自定义壳色签名缓存的钛银精灵图集（LRU 上限 4 套）。 */
export function getNanoSpriteAtlas(theme?: string, dpr = 1): NanoSpriteAtlas {
  const safeDpr = Math.min(2, Math.max(1, Number.isFinite(dpr) ? dpr : 1))
  const palette = readNanoCoalescePalette(theme)
  const key = `${theme ?? 'dark'}|${safeDpr.toFixed(2)}|${palette.shellFill}|${palette.primary}|${palette.secondary}`

  const cached = atlasCache.get(key)
  if (cached) {
    // LRU 刷新位置
    atlasCache.delete(key)
    atlasCache.set(key, cached)
    return cached
  }

  if (atlasCache.size >= MAX_ATLAS_CACHE) {
    const oldestKey = atlasCache.keys().next().value
    if (oldestKey !== undefined) {
      atlasCache.delete(oldestKey)
    }
  }

  const coreRgb = hexToRgbTuple(palette.core)
  const primaryRgb = hexToRgbTuple(palette.primary)
  const secondaryRgb = hexToRgbTuple(palette.secondary)
  const bevelRgb = hexToRgbTuple(palette.plateBevel)
  const plateRgb = hexToRgbTuple(palette.plateFill)
  const shellRgb = hexToRgbTuple(palette.shellFill)
  const rimRgb = hexToRgbTuple(palette.contrastRim)

  const spriteCore = createParticleSprite(32, coreRgb, primaryRgb, rimRgb, 0.98, 0.48)
  const spriteSilver = createParticleSprite(32, primaryRgb, secondaryRgb, rimRgb, 0.92, 0.46)
  const spriteGraphite = createParticleSprite(32, secondaryRgb, plateRgb, rimRgb, 0.84, 0.42)
  const spriteWeld = createWeldSprite(48, coreRgb, bevelRgb, rimRgb)
  const spriteSheen = createSheenSprite(40, coreRgb, primaryRgb, rimRgb)
  // 高辨识暖琥珀金内核与呼吸柔晕（供智能体 waiting / blocked 与冷钛银 working 形成鲜明区分）
  const spriteAmberCore = createParticleSprite(32, [255, 251, 235], [251, 191, 36], [28, 25, 23], 0.96, 0.44)
  const spriteAmberHalo = createSheenSprite(32, [251, 191, 36], [245, 158, 11], [28, 25, 23])
  const spriteWarmTint = createParticleSprite(24, [251, 191, 36], [245, 158, 11], [28, 25, 23], 0.88, 0.34)
  const hexFacetRgb: [number, number, number] = [
    Math.min(220, plateRgb[0] + 16),
    Math.min(220, plateRgb[1] + 16),
    Math.min(220, plateRgb[2] + 18),
  ]

  const atlas: NanoSpriteAtlas = {
    key,
    palette,
    coreRgb,
    primaryRgb,
    secondaryRgb,
    bevelRgb,
    plateRgb,
    shellRgb,
    rimRgb,
    spriteCore,
    spriteSilver,
    spriteGraphite,
    spriteWeld,
    spriteSheen,
    spriteWarmTint,
    spriteAmberCore,
    spriteAmberHalo,
    sprites: [spriteCore, spriteSilver, spriteGraphite],
    trailAscentCss: rgbaStr(primaryRgb, 0.3),
    trailAscentTailCss: rgbaStr(secondaryRgb, 0.12),
    trailSnapCss: rgbaStr(coreRgb, 0.48),
    trailSnapTailCss: rgbaStr(secondaryRgb, 0.18),
    trailDimCss: rgbaStr(secondaryRgb, 0.16),
    trailContrastCss: rgbaStr(rimRgb, 0.38),
    plateFillCss: rgbaStr(plateRgb, 0.94),
    shellFillCss: rgbaStr(shellRgb, 0.96),
    hexFacetCss: rgbaStr(hexFacetRgb, 0.95),
    hexRimDarkCss: rgbaStr(rimRgb, 0.56),
    plateBevelCss: rgbaStr(bevelRgb, 0.96),
    seamFrontCss: rgbaStr(coreRgb, 0.94),
    rimSealCss: rgbaStr(bevelRgb, 0.52),
    lockBoxCss: rgbaStr(bevelRgb, 0.78),
    emberTrackCss: rgbaStr(coreRgb, 0.84),
    emberContrastCss: rgbaStr(rimRgb, 0.48),
    orbitTrailCss: rgbaStr(primaryRgb, 0.56),
    amberTrailFrontCss: 'rgba(251,191,36,0.820)',
    amberTrailTailCss: 'rgba(245,158,11,0.340)',
    amberRimCss: 'rgba(245,158,11,0.380)',
  }

  atlasCache.set(key, atlas)
  return atlas
}

/** 释放离屏精灵图集缓存（引擎销毁时调用）。 */
export function clearNanoSpriteAtlasCache(): void {
  atlasCache.clear()
}

// ---------------------------------------------------------------------------
// 2. 斜切六角微晶甲片网格与单侧前沿高光波前
// ---------------------------------------------------------------------------

export type PlateWaveDirection =
  | 'center-out'
  | 'ltr'
  | 'rtl'
  | 'diagonal'
  | 'diagonal-ltr'
  | 'diagonal-rtl'
  | 'perimeter-in'

export interface PlateRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PlateGridBuffers {
  x: Float32Array
  y: Float32Array
  w: Float32Array
  h: Float32Array
  wave: Float32Array
  seed: Float32Array
  capacity: number
}

export interface BuildPlateGridOptions {
  maxPlates?: number
  direction?: PlateWaveDirection
  /** 为开机动画或极矮胶囊保留精确 2/3 行逻辑 */
  exactCapsuleRows?: boolean
}

export function createPlateGridBuffers(capacity = MAX_DEFAULT_PLATES): PlateGridBuffers {
  const cap = Math.max(8, Math.floor(capacity))
  return {
    x: new Float32Array(cap),
    y: new Float32Array(cap),
    w: new Float32Array(cap),
    h: new Float32Array(cap),
    wave: new Float32Array(cap),
    seed: new Float32Array(cap),
    capacity: cap,
  }
}

/** 构建真 6 顶点正六边形蜂巢微晶阵列（单元格宽高严格锁死 <= 16px，绝不放大成大板砖）。 */
export function buildPlateGrid(
  rect: PlateRect,
  opts: BuildPlateGridOptions,
  out: PlateGridBuffers
): number {
  const safeW = Number.isFinite(rect.w) ? Math.max(0, rect.w) : 0
  const safeH = Number.isFinite(rect.h) ? Math.max(0, rect.h) : 0
  if (safeW < 4 || safeH < 4) return 0

  const safeX = Number.isFinite(rect.x) ? rect.x : 0
  const safeY = Number.isFinite(rect.y) ? rect.y : 0
  const maxPlates = Math.min(out.capacity, Math.max(4, Math.floor(opts.maxPlates ?? out.capacity)))
  const direction = opts.direction ?? 'center-out'

  // 严格锁定蜂巢微晶单元格尺寸 <= 16px（小高度全铺密排，大高度分层采样绝不拉大）
  const hexW = opts.exactCapsuleRows
    ? Math.max(10, Math.min(14, safeW / Math.max(10, Math.min(Math.floor(maxPlates / (safeH >= 28 ? 3 : 2)), Math.round(safeW / Math.max(10, Math.min(14, safeW / 24)))))))
    : Math.max(10, Math.min(15, 13))
  const cellW = Math.min(16, Math.max(10, hexW))

  let plateRows: number
  let rowStep: number
  let cellH: number
  if (opts.exactCapsuleRows || safeH <= 64) {
    plateRows = safeH >= 48 ? Math.max(3, Math.round(safeH / 11.5)) : safeH >= 28 ? 3 : 2
    cellH = Math.min(16, Math.max(9.5, safeH / plateRows * 1.18))
    rowStep = (safeH - cellH) / Math.max(1, plateRows - 1)
    if (plateRows <= 1 || rowStep <= 0) {
      cellH = Math.min(16, safeH)
      rowStep = 0
    }
  } else {
    cellH = 14
    rowStep = cellH * 0.75
    plateRows = Math.max(3, Math.ceil((safeH - cellH) / rowStep) + 1)
  }

  const cols = Math.max(4, Math.ceil(safeW / cellW) + 1)
  const midX = safeX + safeW * 0.5
  const midY = safeY + safeH * 0.5
  const halfW = Math.max(1, safeW * 0.5)
  const halfH = Math.max(1, safeH * 0.5)

  // 计算均匀采样步长，确保大面积容器（如 670×396）也能沿全高覆盖代表性微晶而非堆死左上角
  const totalCandidates = plateRows * cols
  const stride = totalCandidates > maxPlates ? totalCandidates / maxPlates : 1

  let plateCount = 0
  let cursor = 0
  for (let row = 0; row < plateRows; row++) {
    const rowShift = row % 2 === 1 ? cellW * 0.5 : 0
    const py = Math.min(safeY + Math.max(0, safeH - cellH), safeY + row * rowStep)
    for (let col = -1; col <= cols; col++) {
      if (plateCount >= maxPlates) break
      if (stride > 1) {
        const idx = row * (cols + 2) + (col + 1)
        if (idx < cursor) continue
        cursor += stride
      }
      const rawLeft = safeX + col * cellW - rowShift
      const rawRight = rawLeft + cellW
      const clippedLeft = Math.max(safeX, rawLeft)
      const clippedRight = Math.min(safeX + safeW, rawRight)
      const pw = Math.min(16, clippedRight - clippedLeft)
      if (pw < 2) continue

      const px = clippedLeft
      const ph = Math.min(16, Math.max(2, Math.min(cellH, safeY + safeH - py)))
      const pcx = px + pw * 0.5
      const pcy = py + ph * 0.5

      const nx = clamp01((pcx - safeX) / safeW)
      const ny = clamp01((pcy - safeY) / safeH)
      const normDx = Math.abs(pcx - midX) / halfW
      const normDy = Math.abs(pcy - midY) / halfH

      let wv = 0
      if (direction === 'center-out') {
        wv = clamp01(0.82 * normDx + 0.18 * ny)
      } else if (direction === 'ltr') {
        wv = clamp01(0.88 * nx + 0.12 * ny)
      } else if (direction === 'rtl') {
        wv = clamp01(0.88 * (1 - nx) + 0.12 * ny)
      } else if (direction === 'diagonal' || direction === 'diagonal-ltr') {
        wv = clamp01(0.76 * nx + 0.24 * ny)
      } else if (direction === 'diagonal-rtl') {
        wv = clamp01(0.76 * (1 - nx) + 0.24 * ny)
      } else {
        const edgeDist = Math.max(normDx, normDy)
        wv = clamp01(1 - edgeDist)
      }

      out.x[plateCount] = px
      out.y[plateCount] = py
      out.w[plateCount] = pw
      out.h[plateCount] = ph
      out.wave[plateCount] = wv
      out.seed[plateCount] = hash01((row * 37 + col * 13 + 7) * 19.37)
      plateCount++
    }
  }

  return plateCount
}

/** 绘制真 6 顶点尖顶正六边形（pointy-top hexagon）填充路径，彻底取代旧切角直角砖块。 */
export function fillBeveledPlate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  _bevel = 2.8
): void {
  const cx = x + w * 0.5
  const y1 = y + h * 0.25
  const y2 = y + h * 0.75
  ctx.beginPath()
  ctx.moveTo(cx, y)
  ctx.lineTo(x + w, y1)
  ctx.lineTo(x + w, y2)
  ctx.lineTo(cx, y + h)
  ctx.lineTo(x, y2)
  ctx.lineTo(x, y1)
  ctx.closePath()
  ctx.fill()
}

/** 仅勾勒推进方向单侧 3 条六边形银白高光斜边，消除四边全封闭“砖墙格”感。 */
export function strokeLeadingBevelEdge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  _bevel: number,
  rightSide: boolean
): void {
  const cx = x + w * 0.5
  const y1 = y + h * 0.25
  const y2 = y + h * 0.75
  ctx.beginPath()
  if (rightSide) {
    ctx.moveTo(cx, y)
    ctx.lineTo(x + w, y1)
    ctx.lineTo(x + w, y2)
    ctx.lineTo(cx, y + h)
  } else {
    ctx.moveTo(cx, y)
    ctx.lineTo(x, y1)
    ctx.lineTo(x, y2)
    ctx.lineTo(cx, y + h)
  }
  ctx.stroke()
}

function strokeHexPerimeter(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const cx = x + w * 0.5
  const y1 = y + h * 0.25
  const y2 = y + h * 0.75
  ctx.beginPath()
  ctx.moveTo(cx, y)
  ctx.lineTo(x + w, y1)
  ctx.lineTo(x + w, y2)
  ctx.lineTo(cx, y + h)
  ctx.lineTo(x, y2)
  ctx.lineTo(x, y1)
  ctx.closePath()
  ctx.stroke()
}

export interface DrawDynamicHexWavefrontOptions {
  direction: PlateWaveDirection
  /** 正六边形单元格宽（严格钳位 10..16px） */
  cellSize?: number
  /** 波前窄带像素宽度（默认 44px，钳位 36..52px） */
  bandWidthPx?: number
  /** 波前倾斜角度（切页 14° / 刷写 10° / 常规 0°） */
  slantDeg?: number
  opacityScale?: number
  /** 高反差金属微晶镀层填充系数（默认 0.58） */
  fillOpacityScale?: number
  /** 单侧前沿高光斜边透明度系数（默认 1.0） */
  bevelOpacityScale?: number
  /** 单帧活跃绘制上限（默认 148，严格 <= 160） */
  maxActivePlates?: number
  /** 顶栏柔和淡出高度（防止展开态顶栏导航被重甲糊住） */
  topFadePx?: number
  /** 可选零开销统计观测回调（供单测核验尺寸与数量预算） */
  onStats?: (stats: { drawnCount: number; maxCellW: number; maxCellH: number }) => void
}

/** 高性能零分配动态窄带六角蜂巢波前：仅渲染当前波前 36–52px 窗口内的 10–16px 真六边形。 */
export function drawDynamicHexWavefront(
  ctx: CanvasRenderingContext2D,
  rect: PlateRect,
  waveP: number,
  opts: DrawDynamicHexWavefrontOptions,
  atlas: NanoSpriteAtlas
): void {
  const safeW = Number.isFinite(rect.w) ? rect.w : 0
  const safeH = Number.isFinite(rect.h) ? rect.h : 0
  if (safeW < 6 || safeH < 6) return
  const p = clamp01(waveP)
  if (p <= 0.005 || p >= 0.995) return

  const hexW = Math.max(10, Math.min(16, Math.round(opts.cellSize ?? 13)))
  const hexH = Math.max(10, Math.min(16, Math.round(hexW * 1.08)))
  const rowStep = hexH * 0.75
  const bandW = Math.max(36, Math.min(52, opts.bandWidthPx ?? 44))
  const maxPlates = Math.max(12, Math.min(160, Math.floor(opts.maxActivePlates ?? 148)))
  const opacityScale = opts.opacityScale ?? 1
  const fillOpacityScale = opts.fillOpacityScale ?? 0.58
  const bevelOpacityScale = opts.bevelOpacityScale ?? 1
  const slantDeg = opts.slantDeg ?? 0
  const topFadePx = opts.topFadePx ?? 0
  const dir = opts.direction

  const slantAbsPx = slantDeg !== 0 ? Math.abs(Math.tan((slantDeg * Math.PI) / 180) * safeH) : 0
  const halfW = safeW * 0.5
  const halfH = safeH * 0.5
  const midX = rect.x + halfW
  const totalRows = Math.max(1, Math.ceil((safeH + hexH * 0.5) / rowStep))
  const totalCols = Math.max(1, Math.ceil(safeW / hexW) + 2)

  // 计算每侧允许的最大列宽，保证超高面板（如 670×396）从顶到底全高连续呈现而非中途截断
  const sides = dir === 'center-out' ? 2 : 1
  const estBandCols = Math.max(1, Math.ceil(bandW / hexW))
  const rowStepStride = totalRows * estBandCols * sides > maxPlates && estBandCols >= 3 ? 1 : 1
  const effBandW =
    totalRows * estBandCols * sides > maxPlates
      ? Math.max(hexW * 1.8, (maxPlates / Math.max(1, totalRows * sides)) * hexW)
      : bandW

  let drawn = 0
  let maxCellW = 0
  let maxCellH = 0

  const renderHexCell = (
    row: number,
    col: number,
    cx: number,
    cy: number,
    normDist: number,
    rightSide: boolean
  ): void => {
    if (drawn >= maxPlates) return
    if (normDist < -1 || normDist > 0.35) return
    const snapT = clamp01(1 + normDist)
    const fadeT = normDist > 0 ? clamp01(1 - normDist / 0.35) : 1
    let topFade = 1
    if (topFadePx > 0) {
      const relY = cy - rect.y
      if (relY < topFadePx) {
        topFade = 0.25 + 0.75 * clamp01(relY / topFadePx)
      }
    }
    const alpha = (0.42 + 0.58 * easeOutCubic(snapT)) * fadeT * opacityScale * topFade
    if (alpha <= 0.02) return

    const scale = 0.76 + 0.24 * easeOutCubic(snapT)
    const w = Math.min(16, Math.max(2, hexW * scale - 0.6))
    const h = Math.min(16, Math.max(2, hexH * scale - 0.6))
    const x = cx - w * 0.5
    const y = cy - h * 0.5

    const seed = hash01((row * 37 + col * 13 + 7) * 19.37)
    ctx.globalAlpha = alpha * fillOpacityScale
    ctx.fillStyle = seed > 0.68 ? atlas.hexFacetCss : seed > 0.34 ? atlas.plateFillCss : atlas.shellFillCss
    fillBeveledPlate(ctx, x, y, w, h)

    // 极细深石墨外微缝：保证在纯白亮底桌面下正六边形蜂巢依然清晰立体
    ctx.globalAlpha = alpha * 0.36
    ctx.strokeStyle = atlas.hexRimDarkCss
    ctx.lineWidth = 0.55
    strokeHexPerimeter(ctx, x, y, w, h)

    // 推进方向单侧 3 条高反光银白斜边
    ctx.globalAlpha = alpha * (0.58 + 0.42 * snapT) * bevelOpacityScale
    ctx.strokeStyle = atlas.plateBevelCss
    ctx.lineWidth = 0.95
    strokeLeadingBevelEdge(ctx, x, y, w, h, 0, rightSide)

    drawn++
    if (w > maxCellW) maxCellW = w
    if (h > maxCellH) maxCellH = h
  }

  for (let row = 0; row < totalRows; row += rowStepStride) {
    if (drawn >= maxPlates) break
    const rowShift = row % 2 === 1 ? hexW * 0.5 : 0
    const cy = rect.y + row * rowStep + hexH * 0.25
    if (cy - hexH * 0.5 > rect.y + safeH || cy + hexH * 0.5 < rect.y) continue
    const ny = clamp01((cy - rect.y) / Math.max(1, safeH))

    if (dir === 'center-out') {
      const frontOff = p * halfW
      const leftFront = midX - frontOff
      const rightFront = midX + frontOff
      const cLMin = Math.max(-1, Math.floor((leftFront - effBandW * 0.35 - rect.x + rowShift) / hexW))
      const cLMax = Math.min(totalCols, Math.ceil((leftFront + effBandW - rect.x + rowShift) / hexW))
      for (let col = cLMin; col <= cLMax && drawn < maxPlates; col++) {
        const cx = rect.x + col * hexW - rowShift + hexW * 0.5
        if (cx < rect.x - hexW * 0.5 || cx > midX) continue
        renderHexCell(row, col, cx, cy, (leftFront - cx) / effBandW, false)
      }
      const cRMin = Math.max(-1, Math.floor((rightFront - effBandW - rect.x + rowShift) / hexW))
      const cRMax = Math.min(totalCols, Math.ceil((rightFront + effBandW * 0.35 - rect.x + rowShift) / hexW))
      for (let col = cRMin; col <= cRMax && drawn < maxPlates; col++) {
        const cx = rect.x + col * hexW - rowShift + hexW * 0.5
        if (cx <= midX || cx > rect.x + safeW + hexW * 0.5) continue
        renderHexCell(row, col, cx, cy, (cx - rightFront) / effBandW, true)
      }
    } else if (dir === 'perimeter-in') {
      const insetD = p * Math.min(halfW, halfH)
      const topOrBot =
        cy - rect.y <= insetD + effBandW * 0.4 && cy - rect.y >= insetD - effBandW ||
        rect.y + safeH - cy <= insetD + effBandW * 0.4 && rect.y + safeH - cy >= insetD - effBandW
      const cMin = -1
      const cMax = totalCols
      for (let col = cMin; col <= cMax && drawn < maxPlates; col++) {
        const cx = rect.x + col * hexW - rowShift + hexW * 0.5
        if (cx < rect.x - hexW * 0.5 || cx > rect.x + safeW + hexW * 0.5) continue
        if (!topOrBot) {
          const dxL = cx - rect.x
          const dxR = rect.x + safeW - cx
          const inLeftBand = dxL >= insetD - effBandW && dxL <= insetD + effBandW * 0.4
          const inRightBand = dxR >= insetD - effBandW && dxR <= insetD + effBandW * 0.4
          if (!inLeftBand && !inRightBand) continue
        }
        const edgeDist = Math.min(cx - rect.x, rect.x + safeW - cx, cy - rect.y, rect.y + safeH - cy)
        renderHexCell(row, col, cx, cy, (edgeDist - insetD) / effBandW, cx < midX)
      }
    } else {
      const isRtl = dir === 'rtl' || dir === 'diagonal-rtl'
      const sweepPos = p * (safeW + slantAbsPx) - ny * slantAbsPx
      const rowFrontX = isRtl ? rect.x + safeW - sweepPos : rect.x + sweepPos
      const minX = isRtl ? rowFrontX - effBandW * 0.35 : rowFrontX - effBandW
      const maxX = isRtl ? rowFrontX + effBandW : rowFrontX + effBandW * 0.35
      const cMin = Math.max(-1, Math.floor((minX - rect.x + rowShift) / hexW))
      const cMax = Math.min(totalCols, Math.ceil((maxX - rect.x + rowShift) / hexW))
      for (let col = cMin; col <= cMax && drawn < maxPlates; col++) {
        const cx = rect.x + col * hexW - rowShift + hexW * 0.5
        if (cx < rect.x - hexW * 0.5 || cx > rect.x + safeW + hexW * 0.5) continue
        const signed = isRtl ? rowFrontX - cx : cx - rowFrontX
        renderHexCell(row, col, cx, cy, signed / effBandW, !isRtl)
      }
    }
  }

  ctx.globalAlpha = 1
  if (opts.onStats) {
    opts.onStats({ drawnCount: drawn, maxCellW, maxCellH })
  }
}

export interface DrawPlateWavefrontOptions {
  bandBack?: number
  bandFront?: number
  bevel?: number
  midX: number
  direction?: PlateWaveDirection
  opacityScale?: number
  /** 甲片暗面填充透明度系数（默认 0.94，保证开机动画零回归；日常透明镀层可降至 0.30~0.38） */
  fillOpacityScale?: number
  /** 前沿单侧斜边高光透明度系数（默认 1.0） */
  bevelOpacityScale?: number
}

/** 在窄带波前内绘制斜切微晶甲片与单侧银白高光。 */
export function drawPlateWavefront(
  ctx: CanvasRenderingContext2D,
  buffers: PlateGridBuffers,
  count: number,
  waveP: number,
  opts: DrawPlateWavefrontOptions,
  atlas: NanoSpriteAtlas
): void {
  const bandBack = opts.bandBack ?? -0.16
  const bandFront = opts.bandFront ?? 0.05
  const bevel = opts.bevel ?? 2.8
  const midX = opts.midX
  const dir = opts.direction ?? 'center-out'
  const opacityScale = opts.opacityScale ?? 1
  const fillOpacityScale = opts.fillOpacityScale ?? 0.94
  const bevelOpacityScale = opts.bevelOpacityScale ?? 1
  const backSpan = Math.max(0.02, -bandBack)

  for (let p = 0; p < count; p++) {
    const dist = waveP - buffers.wave[p]
    if (dist < bandBack || dist > bandFront) continue

    const snapT = clamp01((dist - bandBack) / backSpan)
    const fadeT =
      dist > 0.02
        ? clamp01(1 - (dist - 0.02) / Math.max(0.01, bandFront - 0.02))
        : dist > 0
          ? 1 - (dist / 0.02) * 0.35
          : 1
    const alpha = (0.36 + 0.64 * easeOutCubic(snapT)) * fadeT * opacityScale
    if (alpha <= 0.02) continue

    const scale = 0.68 + 0.32 * easeOutCubic(snapT)
    const w = buffers.w[p] * scale - 0.4
    const h = buffers.h[p] * scale - 0.4
    const x = buffers.x[p] + (buffers.w[p] - w) * 0.5
    const y = buffers.y[p] + (buffers.h[p] - h) * 0.5
    const pcx = buffers.x[p] + buffers.w[p] * 0.5

    let rightSide: boolean
    if (dir === 'ltr' || dir === 'diagonal' || dir === 'diagonal-ltr') {
      rightSide = true
    } else if (dir === 'rtl' || dir === 'diagonal-rtl') {
      rightSide = false
    } else if (dir === 'perimeter-in') {
      // 四周向中心坍缩：左半甲片前沿朝右，右半甲片前沿朝左
      rightSide = pcx < midX
    } else {
      // center-out：左半前沿朝左，右半前沿朝右
      rightSide = pcx >= midX
    }

    ctx.globalAlpha = alpha * fillOpacityScale
    ctx.fillStyle = buffers.seed[p] > 0.68 ? atlas.hexFacetCss : buffers.seed[p] > 0.36 ? atlas.plateFillCss : atlas.shellFillCss
    fillBeveledPlate(ctx, x, y, Math.max(2, w), Math.max(2, h), bevel)

    ctx.globalAlpha = alpha * 0.34
    ctx.strokeStyle = atlas.hexRimDarkCss
    ctx.lineWidth = 0.55
    strokeHexPerimeter(ctx, x, y, Math.max(2, w), Math.max(2, h))

    ctx.globalAlpha = alpha * (0.54 + 0.46 * snapT) * bevelOpacityScale
    ctx.strokeStyle = atlas.plateBevelCss
    ctx.lineWidth = 0.9
    strokeLeadingBevelEdge(ctx, x, y, Math.max(2, w), Math.max(2, h), bevel, rightSide)
  }
}

// ---------------------------------------------------------------------------
// 3. 扁平 SoA 磁吸锁位微粒池（NanoParticlePool）
// ---------------------------------------------------------------------------

export interface NanoParticleSlotInput {
  startX: number
  startY: number
  ctrlX: number
  ctrlY: number
  dstX: number
  dstY: number
  birthT: number
  arriveT: number
  phase?: number
  driftAmp?: number
  size?: number
  baseAlpha?: number
  spriteIdx?: 0 | 1 | 2
  flags?: number
  priority?: number
}

/** 预分配扁平 SoA 微粒池：超容量写入时环形覆盖最低优先级槽位，绝不扩容、绝不抛错。 */
export class NanoParticlePool {
  readonly capacity: number
  readonly startX: Float32Array
  readonly startY: Float32Array
  readonly ctrlX: Float32Array
  readonly ctrlY: Float32Array
  readonly dstX: Float32Array
  readonly dstY: Float32Array
  readonly curX: Float32Array
  readonly curY: Float32Array
  readonly birthT: Float32Array
  readonly arriveT: Float32Array
  readonly phase: Float32Array
  readonly driftAmp: Float32Array
  readonly size: Float32Array
  readonly baseAlpha: Float32Array
  readonly spriteIdx: Uint8Array
  readonly flags: Uint8Array
  readonly priority: Uint8Array

  private cursor = 0

  constructor(capacity = MAX_DAILY_PARTICLES) {
    const cap = Math.max(16, Math.floor(capacity))
    this.capacity = cap
    this.startX = new Float32Array(cap)
    this.startY = new Float32Array(cap)
    this.ctrlX = new Float32Array(cap)
    this.ctrlY = new Float32Array(cap)
    this.dstX = new Float32Array(cap)
    this.dstY = new Float32Array(cap)
    this.curX = new Float32Array(cap)
    this.curY = new Float32Array(cap)
    this.birthT = new Float32Array(cap)
    this.arriveT = new Float32Array(cap)
    this.phase = new Float32Array(cap)
    this.driftAmp = new Float32Array(cap)
    this.size = new Float32Array(cap)
    this.baseAlpha = new Float32Array(cap)
    this.spriteIdx = new Uint8Array(cap)
    this.flags = new Uint8Array(cap)
    this.priority = new Uint8Array(cap)
  }

  /** 返回 SoA 类型数组静态总字节数，便于性能预算核验。 */
  get byteLength(): number {
    return (
      this.startX.byteLength * 14 +
      this.spriteIdx.byteLength * 3
    )
  }

  reset(): void {
    this.flags.fill(0)
    this.priority.fill(0)
    this.cursor = 0
  }

  /** 分配槽位：优先复用非活跃槽位，满池时环形覆盖最低优先级槽位（永不扩容、永不 shift）。 */
  allocSlot(priority = 1): number {
    const cap = this.capacity
    for (let step = 0; step < cap; step++) {
      const idx = (this.cursor + step) % cap
      if ((this.flags[idx] & PARTICLE_FLAG_ACTIVE) === 0) {
        this.cursor = (idx + 1) % cap
        return idx
      }
    }
    // 满池时查找最低优先级槽位覆盖
    let victimIdx = this.cursor
    let lowestPrio = this.priority[victimIdx]
    for (let step = 1; step < cap; step++) {
      const idx = (this.cursor + step) % cap
      const p = this.priority[idx]
      if (p < lowestPrio) {
        lowestPrio = p
        victimIdx = idx
        if (lowestPrio === 0) break
      }
    }
    this.cursor = (victimIdx + 1) % cap
    return victimIdx
  }

  /** 按固定索引确定性写入粒子参数（专供开机动画等需要严格槽位顺序的场景复用）。 */
  setParticleAt(idx: number, input: NanoParticleSlotInput): number {
    if (idx < 0 || idx >= this.capacity) return -1
    this.startX[idx] = input.startX
    this.startY[idx] = input.startY
    this.ctrlX[idx] = input.ctrlX
    this.ctrlY[idx] = input.ctrlY
    this.dstX[idx] = input.dstX
    this.dstY[idx] = input.dstY
    this.curX[idx] = input.startX
    this.curY[idx] = input.startY
    this.birthT[idx] = input.birthT
    this.arriveT[idx] = Math.max(input.birthT + 0.05, input.arriveT)
    this.phase[idx] = input.phase ?? 0
    this.driftAmp[idx] = input.driftAmp ?? 0
    this.size[idx] = input.size ?? 7.5
    this.baseAlpha[idx] = input.baseAlpha ?? 0.82
    this.spriteIdx[idx] = input.spriteIdx ?? 1
    this.flags[idx] = (input.flags ?? 0) | PARTICLE_FLAG_ACTIVE
    this.priority[idx] = input.priority ?? 1
    return idx
  }

  /** 写入粒子参数并激活该槽位，返回槽位索引。 */
  setSlot(input: NanoParticleSlotInput): number {
    const prio = input.priority ?? 1
    const idx = this.allocSlot(prio)
    return this.setParticleAt(idx, { ...input, priority: prio })
  }

  /** 仅求值全部活跃粒子的当前位置而不清除 ACTIVE 标志（专供 manualClock / renderAt 任意回放）。 */
  evalAll(t: number, outXY: Float32Array | [number, number]): number {
    let alive = 0
    const cap = this.capacity
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0) continue
      this.evalAt(i, t, outXY)
      this.curX[i] = outXY[0]
      this.curY[i] = outXY[1]
      alive++
    }
    return alive
  }

  /** 计算粒子在时间 t（秒）的位置（二段磁吸曲线），写入调用方复用数组 outXY[0..1]，返回归一化行程 u。 */
  evalAt(idx: number, t: number, outXY: Float32Array | [number, number]): number {
    const b = this.birthT[idx]
    const arr = this.arriveT[idx]
    if (t <= b) {
      outXY[0] = this.startX[idx]
      outXY[1] = this.startY[idx]
      return 0
    }
    if (t >= arr) {
      outXY[0] = this.dstX[idx]
      outXY[1] = this.dstY[idx]
      return 1
    }
    const u = clamp01((t - b) / Math.max(0.05, arr - b))
    const inv = 1 - u
    const bx = inv * inv * this.startX[idx] + 2 * inv * u * this.ctrlX[idx] + u * u * this.dstX[idx]
    const by = inv * inv * this.startY[idx] + 2 * inv * u * this.ctrlY[idx] + u * u * this.dstY[idx]
    const easeU = u < 0.68 ? u * 0.86 : 0.5848 + easeOutCubic((u - 0.68) / 0.32) * 0.4152
    const eInv = 1 - easeU
    const mx =
      eInv * eInv * this.startX[idx] + 2 * eInv * easeU * this.ctrlX[idx] + easeU * easeU * this.dstX[idx]
    const my =
      eInv * eInv * this.startY[idx] + 2 * eInv * easeU * this.ctrlY[idx] + easeU * easeU * this.dstY[idx]
    const driftFade = inv * inv
    const drift =
      this.driftAmp[idx] !== 0
        ? Math.sin(my * 0.017 + this.phase[idx] + t * 1.45) * this.driftAmp[idx] * driftFade
        : 0
    outXY[0] = mx * 0.85 + bx * 0.15 + drift
    outXY[1] = my * 0.85 + by * 0.15
    return u
  }

  /** 更新全部活跃粒子的当前位置，并回收超过消隐窗口的粒子，返回仍活跃数量。 */
  stepAll(t: number, outXY: Float32Array | [number, number], lockFadeSec = 0.24): number {
    let alive = 0
    const cap = this.capacity
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0) continue
      if (t - this.arriveT[i] > lockFadeSec) {
        this.flags[i] = 0
        continue
      }
      this.evalAt(i, t, outXY)
      this.curX[i] = outXY[0]
      this.curY[i] = outXY[1]
      alive++
    }
    return alive
  }

  /** 2 段渐变衰减彗星光丝尾迹（零 createLinearGradient、零堆分配，固定 5 次静态合批 stroke）。 */
  drawTrailsBatched(
    ctx: CanvasRenderingContext2D,
    t: number,
    atlas: NanoSpriteAtlas,
    outXY: Float32Array | [number, number],
    minBirthOffsetSec = 0.02
  ): void {
    const cap = this.capacity
    ctx.lineCap = 'round'

    // 档位 1A：缓升前段贴核亮钛银光丝（1.15px）
    ctx.lineWidth = 1.15
    ctx.strokeStyle = atlas.trailAscentCss
    ctx.beginPath()
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0 || this.spriteIdx[i] === 2) continue
      const b = this.birthT[i]
      const arr = this.arriveT[i]
      if (t <= b + minBirthOffsetSec || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.05, arr - b))
      if (u > 0.68) continue
      this.evalAt(i, Math.max(b, t - 0.015), outXY)
      const dx = this.curX[i] - outXY[0]
      const dy = this.curY[i] - outXY[1]
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(6, Math.max(3, dist * 0.95))
      const invLen = 1 / dist
      ctx.moveTo(this.curX[i], this.curY[i])
      ctx.lineTo(this.curX[i] - dx * invLen * len, this.curY[i] - dy * invLen * len)
    }
    ctx.stroke()

    // 档位 1B：缓升后段渐隐银灰尾丝（0.55px）
    ctx.lineWidth = 0.55
    ctx.strokeStyle = atlas.trailAscentTailCss
    ctx.beginPath()
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0 || this.spriteIdx[i] === 2) continue
      const b = this.birthT[i]
      const arr = this.arriveT[i]
      if (t <= b + minBirthOffsetSec || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.05, arr - b))
      if (u > 0.68) continue
      this.evalAt(i, Math.max(b, t - 0.015), outXY)
      const mx = outXY[0]
      const my = outXY[1]
      this.evalAt(i, Math.max(b, t - 0.036), outXY)
      const tx = mx - outXY[0]
      const ty = my - outXY[1]
      const distSq = tx * tx + ty * ty
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(6, Math.max(2.5, dist * 0.85))
      const invLen = 1 / dist
      ctx.moveTo(mx, my)
      ctx.lineTo(mx - tx * invLen * len, my - ty * invLen * len)
    }
    ctx.stroke()

    // 档位 2A：磁吸加速前段高亮钛银光丝（1.25px）
    ctx.lineWidth = 1.25
    ctx.strokeStyle = atlas.trailSnapCss
    ctx.beginPath()
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0 || this.spriteIdx[i] === 2) continue
      const b = this.birthT[i]
      const arr = this.arriveT[i]
      if (t <= b + minBirthOffsetSec || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.05, arr - b))
      if (u <= 0.68) continue
      this.evalAt(i, Math.max(b, t - 0.014), outXY)
      const dx = this.curX[i] - outXY[0]
      const dy = this.curY[i] - outXY[1]
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(8, Math.max(4, dist * 1.15))
      const invLen = 1 / dist
      ctx.moveTo(this.curX[i], this.curY[i])
      ctx.lineTo(this.curX[i] - dx * invLen * len, this.curY[i] - dy * invLen * len)
    }
    ctx.stroke()

    // 档位 2B：磁吸加速后段渐隐细丝（0.55px）
    ctx.lineWidth = 0.55
    ctx.strokeStyle = atlas.trailSnapTailCss
    ctx.beginPath()
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0 || this.spriteIdx[i] === 2) continue
      const b = this.birthT[i]
      const arr = this.arriveT[i]
      if (t <= b + minBirthOffsetSec || t >= arr) continue
      const u = clamp01((t - b) / Math.max(0.05, arr - b))
      if (u <= 0.68) continue
      this.evalAt(i, Math.max(b, t - 0.014), outXY)
      const mx = outXY[0]
      const my = outXY[1]
      this.evalAt(i, Math.max(b, t - 0.036), outXY)
      const tx = mx - outXY[0]
      const ty = my - outXY[1]
      const distSq = tx * tx + ty * ty
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(9, Math.max(4, dist * 1.2))
      const invLen = 1 / dist
      ctx.moveTo(mx, my)
      ctx.lineTo(mx - tx * invLen * len, my - ty * invLen * len)
    }
    ctx.stroke()

    // 档位 3：远景石墨渐隐细丝（0.65px）
    ctx.lineWidth = 0.65
    ctx.strokeStyle = atlas.trailDimCss
    ctx.beginPath()
    for (let i = 0; i < cap; i++) {
      if ((this.flags[i] & PARTICLE_FLAG_ACTIVE) === 0 || this.spriteIdx[i] !== 2) continue
      const b = this.birthT[i]
      const arr = this.arriveT[i]
      if (t <= b + minBirthOffsetSec || t >= arr) continue
      this.evalAt(i, Math.max(b, t - 0.024), outXY)
      const dx = this.curX[i] - outXY[0]
      const dy = this.curY[i] - outXY[1]
      const distSq = dx * dx + dy * dy
      if (distSq < 0.04) continue
      const dist = Math.sqrt(distSq)
      const len = Math.min(5.5, Math.max(2.5, dist * 0.85))
      const invLen = 1 / dist
      ctx.moveTo(this.curX[i], this.curY[i])
      ctx.lineTo(this.curX[i] - dx * invLen * len, this.curY[i] - dy * invLen * len)
    }
    ctx.stroke()
  }

  /** 绘制全部活跃粒子精灵与锁位暖银十字星焊点（无高斯模糊；支持外部 alphaMultiplier 缩放）。 */
  drawSpritesAndWelds(
    ctx: CanvasRenderingContext2D,
    t: number,
    atlas: NanoSpriteAtlas,
    fadeInSec = 0.12,
    lockFadeSec = 0.24,
    alphaMultiplier = 1
  ): void {
    const cap = this.capacity
    const weldSprite = atlas.spriteWeld
    ctx.globalCompositeOperation = 'source-over'

    for (let i = 0; i < cap; i++) {
      const fl = this.flags[i]
      if ((fl & PARTICLE_FLAG_ACTIVE) === 0) continue
      const b = this.birthT[i]
      if (t <= b) continue

      const arr = this.arriveT[i]
      const fadeIn = clamp01((t - b) / Math.max(0.02, fadeInSec))
      let alpha = this.baseAlpha[i] * fadeIn * alphaMultiplier
      let sz = this.size[i]

      if (t >= arr) {
        const lockAge = t - arr
        if (lockAge > lockFadeSec) continue
        const melt = clamp01(lockAge / lockFadeSec)
        alpha = this.baseAlpha[i] * (1 - melt * melt) * alphaMultiplier
        sz = this.size[i] * (1.06 - melt * 0.28)

        if (weldSprite && lockAge < 0.14 && (fl & PARTICLE_FLAG_WELD) !== 0) {
          const isPerim = (fl & PARTICLE_FLAG_PERIMETER) !== 0
          const weldAlpha = (1 - lockAge / 0.14) * (isPerim ? 0.78 : 0.56) * alphaMultiplier
          const weldSz = isPerim ? 16 : 12
          ctx.globalAlpha = weldAlpha
          ctx.drawImage(weldSprite, this.curX[i] - weldSz * 0.5, this.curY[i] - weldSz * 0.5, weldSz, weldSz)
        }
      }

      if (alpha <= 0.015) continue
      const spr = atlas.sprites[this.spriteIdx[i]]
      if (!spr) continue
      ctx.globalAlpha = alpha
      ctx.drawImage(spr, this.curX[i] - sz * 0.5, this.curY[i] - sz * 0.5, sz, sz)
    }
    ctx.globalAlpha = 1
  }
}

// ---------------------------------------------------------------------------
// 4. 全形态轮廓路径（floating / notch）与安全内缩采样、封边掠光、立体双线六角锁框
// ---------------------------------------------------------------------------

export type NanoContourShape = 'floating' | 'notch'

export interface NanoContourRect {
  x: number
  y: number
  w: number
  h: number
  cornerRadius: number
}

export interface NanoContourSpec {
  shape: NanoContourShape
  anchor?: NotchAnchor
  expandRatio?: number
  earTension?: number
  /** 主壳体矩形 */
  rect: NanoContourRect
}

/** 构建圆角矩形 Path2D（贴顶形态顶边平直、仅底角圆角）。 */
export function buildCapsulePath2D(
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

/** 构建全形态轮廓描边 Path2D（notch / split 复用 buildNotchPath 排除顶边）。 */
export function buildContourStrokePath2D(spec: NanoContourSpec): Path2D {
  const { shape, rect } = spec
  if (shape === 'floating') {
    return buildCapsulePath2D(rect.x, rect.y, rect.w, rect.h, rect.cornerRadius, false)
  }
  const anchor = normalizeNotchAnchor(spec.anchor)
  const expandRatio = clamp01(spec.expandRatio ?? 0)
  const earTension =
    spec.earTension ?? resolveAutoEarTension({ expandRatio, expanded: expandRatio > 0.5 })
  const notch = buildNotchPath({
    width: rect.w,
    height: rect.h,
    variant: 'standard',
    anchor,
    expandRatio,
    earTension,
  })
  // 在偏移原点 (rect.x, rect.y) 构造开放描边路径（不含 y = 0 顶边）
  if (typeof Path2D !== 'undefined' && typeof DOMMatrix !== 'undefined') {
    const out = new Path2D()
    const raw = new Path2D(notch.strokePath)
    out.addPath(raw, new DOMMatrix().translate(rect.x, rect.y))
    return out
  }
  return buildCapsulePath2D(rect.x, rect.y, rect.w, rect.h, rect.cornerRadius, true)
}

/** 沿圆角矩形周长按 [0..1] 归一化弧长等距采样（写入调用方复用数组 outXY[0..1]）。 */
export function sampleCapsulePerimeter(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  isDockedTop: boolean,
  frac: number,
  outXY: Float32Array | [number, number]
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
    outXY[0] = x + topR + d
    outXY[1] = y
    return
  }
  d -= topStraight
  if (d <= topArc) {
    const a = -Math.PI * 0.5 + (d / Math.max(0.001, topArc)) * (Math.PI * 0.5)
    outXY[0] = x + w - topR + Math.cos(a) * topR
    outXY[1] = y + topR + Math.sin(a) * topR
    return
  }
  d -= topArc
  if (d <= sideStraight) {
    outXY[0] = x + w
    outXY[1] = y + topR + d
    return
  }
  d -= sideStraight
  if (d <= botArc) {
    const a = (d / Math.max(0.001, botArc)) * (Math.PI * 0.5)
    outXY[0] = x + w - rad + Math.cos(a) * rad
    outXY[1] = y + h - rad + Math.sin(a) * rad
    return
  }
  d -= botArc
  if (d <= botStraight) {
    outXY[0] = x + w - rad - d
    outXY[1] = y + h
    return
  }
  d -= botStraight
  if (d <= botArc) {
    const a = Math.PI * 0.5 + (d / Math.max(0.001, botArc)) * (Math.PI * 0.5)
    outXY[0] = x + rad + Math.cos(a) * rad
    outXY[1] = y + h - rad + Math.sin(a) * rad
    return
  }
  d -= botArc
  if (d <= sideStraight) {
    outXY[0] = x
    outXY[1] = y + h - rad - d
    return
  }
  d -= sideStraight
  const a = Math.PI + (d / Math.max(0.001, topArc)) * (Math.PI * 0.5)
  outXY[0] = x + topR + Math.cos(a) * topR
  outXY[1] = y + topR + Math.sin(a) * topR
}

/** 采样圆角矩形上下对称单翼路径（用于封边双道掠光从中心顶脊向左右端盖推进）。 */
export function sampleHalfPerimeterFromTopCenter(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  isDockedTop: boolean,
  side: 1 | -1,
  u: number,
  outXY: Float32Array | [number, number]
): void {
  const halfFrac = clamp01(u) * 0.5
  const rad = Math.max(0, Math.min(r, w * 0.5, h * 0.5))
  const topR = isDockedTop ? 0 : rad
  const topStraight = Math.max(0, w - 2 * topR)
  const botStraight = Math.max(0, w - 2 * rad)
  const sideStraight = Math.max(0, h - topR - rad)
  const totalLen = topStraight + botStraight + 2 * sideStraight + Math.PI * topR + Math.PI * rad
  const centerFrac = (topStraight * 0.5) / Math.max(1, totalLen)
  const frac = side === 1 ? centerFrac + halfFrac : centerFrac - halfFrac
  sampleCapsulePerimeter(x, y, w, h, r, isDockedTop, frac, outXY)
}

function evalCubicScalar(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const inv = 1 - t
  return inv * inv * inv * p0 + 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t * p3
}

/**
 * 沿 `floating / notch` 轮廓按 `frac ∈ [0, 1]` 安全内缩采样坐标点：
 * - `floating`：施加 `4.5px` 安全内缩，确保微粒与封边光斑绝不被 `y = 0` 顶边硬裁半截；
 * - `notch`：施加 `2.8px` 实体内缩，严格跳过 `y = 0` 贴屏顶边并收紧左右耳翼曲线防止滑入耳翼下黑空。
 */
export function sampleContourPoint(
  spec: NanoContourSpec,
  frac: number,
  outXY: Float32Array | [number, number]
): void {
  const { shape, rect } = spec
  const safeW = Math.max(8, rect.w)
  const safeH = Math.max(4, rect.h)

  if (shape === 'floating') {
    const inset = Math.min(4.5, safeW * 0.12, safeH * 0.22)
    sampleCapsulePerimeter(
      rect.x + inset,
      rect.y + inset,
      Math.max(4, safeW - inset * 2),
      Math.max(4, safeH - inset * 2),
      Math.max(0, rect.cornerRadius - inset),
      false,
      frac,
      outXY
    )
    return
  }

  const anchor = normalizeNotchAnchor(spec.anchor)
  const expandRatio = clamp01(spec.expandRatio ?? 0)
  const base = computeNotchEarMetrics(safeH, 'standard', anchor, expandRatio, false)
  let earL = base.earLeft
  let earR = base.earRight
  let botL = anchor === 'left' ? 0 : base.bottomCorner
  let botR = anchor === 'right' ? 0 : base.bottomCorner

  const maxSpan = Math.max(2, safeW - 4)
  const needed = earL + earR + botL + botR
  if (needed > maxSpan) {
    const ratio = maxSpan / needed
    earL *= ratio
    earR *= ratio
    botL *= ratio
    botR *= ratio
  }

  const inset = Math.min(2.8, safeH * 0.18)
  const yTop = Math.min(2.5, safeH * 0.25)
  const yBot = Math.max(yTop + 2, safeH - inset)
  const usableH = yBot - yTop
  const earHLeft = Math.min(earL, usableH * 0.48)
  const earHRight = Math.min(earR, usableH * 0.48)
  const botHLeft = Math.min(botL, usableH * 0.48)
  const botHRight = Math.min(botR, usableH * 0.48)
  const leftWallX = earL + (anchor === 'left' ? inset : inset * 0.85)
  const rightWallX = safeW - earR - (anchor === 'right' ? inset : inset * 0.85)

  const tension =
    spec.earTension ?? resolveAutoEarTension({ expandRatio, expanded: expandRatio > 0.5 })
  const ears = computeFluidEarBeziers(safeW, earL, earR, earHLeft, earHRight, yTop, tension)

  const lenLeftEar = anchor === 'left' ? 0 : Math.hypot(earL, earHLeft) * 1.12
  const lenLeftWall = anchor === 'left' ? 0 : Math.max(0, yBot - botHLeft - (yTop + earHLeft))
  const lenBotLArc = anchor === 'left' ? 0 : Math.PI * 0.25 * (botL + botHLeft)
  const lenBottom = Math.max(1, rightWallX - botR - (leftWallX + botL))
  const lenBotRArc = anchor === 'right' ? 0 : Math.PI * 0.25 * (botR + botHRight)
  const lenRightWall = anchor === 'right' ? 0 : Math.max(0, yBot - botHRight - (yTop + earHRight))
  const lenRightEar = anchor === 'right' ? 0 : Math.hypot(earR, earHRight) * 1.12

  const totalLen = Math.max(
    1,
    lenLeftEar + lenLeftWall + lenBotLArc + lenBottom + lenBotRArc + lenRightWall + lenRightEar
  )
  let d = clamp01(frac) * totalLen
  let lx = leftWallX
  let ly = yBot

  if (d <= lenLeftEar && lenLeftEar > 0) {
    const t = d / lenLeftEar
    if (ears.left) {
      lx = evalCubicScalar(ears.left.p0[0], ears.left.p1[0], ears.left.p2[0], ears.left.p3[0], t) + inset * 0.85
      ly = evalCubicScalar(ears.left.p0[1], ears.left.p1[1], ears.left.p2[1], ears.left.p3[1], t)
    } else {
      lx = leftWallX * t + inset * 0.85
      ly = yTop + earHLeft * t
    }
  } else {
    d -= lenLeftEar
    if (d <= lenLeftWall && lenLeftWall > 0) {
      lx = leftWallX
      ly = yTop + earHLeft + d
    } else {
      d -= lenLeftWall
      if (d <= lenBotLArc && lenBotLArc > 0) {
        const a = Math.PI - (d / lenBotLArc) * (Math.PI * 0.5)
        lx = leftWallX + botL + Math.cos(a) * botL
        ly = yBot - botHLeft + Math.sin(a) * botHLeft
      } else {
        d -= lenBotLArc
        if (d <= lenBottom) {
          lx = leftWallX + botL + d
          ly = yBot
        } else {
          d -= lenBottom
          if (d <= lenBotRArc && lenBotRArc > 0) {
            const a = Math.PI * 0.5 - (d / lenBotRArc) * (Math.PI * 0.5)
            lx = rightWallX - botR + Math.cos(a) * botR
            ly = yBot - botHRight + Math.sin(a) * botHRight
          } else {
            d -= lenBotRArc
            if (d <= lenRightWall && lenRightWall > 0) {
              lx = rightWallX
              ly = yBot - botHRight - d
            } else {
              d -= lenRightWall
              const t = lenRightEar > 0 ? clamp01(d / lenRightEar) : 1
              if (ears.right) {
                lx = evalCubicScalar(
                  ears.right.p0[0],
                  ears.right.p1[0],
                  ears.right.p2[0],
                  ears.right.p3[0],
                  t
                ) - inset * 0.85
                ly = evalCubicScalar(
                  ears.right.p0[1],
                  ears.right.p1[1],
                  ears.right.p2[1],
                  ears.right.p3[1],
                  t
                )
              } else {
                lx = rightWallX + (safeW - rightWallX) * t - inset * 0.85
                ly = yTop + earHRight * (1 - t)
              }
            }
          }
        }
      }
    }
  }

  outXY[0] = rect.x + Math.max(inset * 0.6, Math.min(safeW - inset * 0.6, lx))
  outXY[1] = rect.y + Math.max(yTop, Math.min(yBot, ly))
}

/** 估算轮廓总周长，用于轨道流速度自适应（clamp(3.2s, 5.4s, perimeter / 180)）。 */
export function estimateContourPerimeter(spec: NanoContourSpec): number {
  const { shape, rect } = spec
  if (shape === 'floating') {
    return Math.max(60, 2 * (rect.w + rect.h))
  }
  return Math.max(60, rect.w + 2 * rect.h)
}

/** 预烘焙轮廓缓存（初始化 / resize / setContour 时一次性构建，帧循环严格零分配与零 Path2D 创建）。 */
export interface NanoBakedContour {
  spec: NanoContourSpec
  perimeter: number
  sampleCount: number
  /** 长度为 (sampleCount + 1) * 2 的平铺坐标查表 */
  lutXY: Float32Array
  strokePath: Path2D | null
  clipPath: Path2D | null
}

/** 构建贴顶流体耳翼填充裁剪 Path2D（notch / split 精准贴合左右耳翼曲率）。 */
export function buildNotchClipPath2D(spec: NanoContourSpec): Path2D | null {
  if (typeof Path2D === 'undefined') return null
  const { shape, rect } = spec
  if (shape === 'floating') {
    return buildCapsulePath2D(rect.x, rect.y, rect.w, rect.h, rect.cornerRadius, false)
  }
  const anchor = normalizeNotchAnchor(spec.anchor)
  const expandRatio = clamp01(spec.expandRatio ?? 0)
  const earTension =
    spec.earTension ?? resolveAutoEarTension({ expandRatio, expanded: expandRatio > 0.5 })
  const notch = buildNotchPath({
    width: rect.w,
    height: rect.h,
    variant: 'standard',
    anchor,
    expandRatio,
    earTension,
  })
  if (typeof DOMMatrix !== 'undefined') {
    const out = new Path2D()
    out.addPath(new Path2D(notch.fillPath), new DOMMatrix().translate(rect.x, rect.y))
    return out
  }
  return buildCapsulePath2D(rect.x, rect.y, rect.w, rect.h, rect.cornerRadius, true)
}

/** 一次性预烘焙全形态轮廓的路径与等参数 LUT（帧内调用 sampleBakedContour 零分配）。 */
export function bakeNanoContour(spec: NanoContourSpec, sampleCount = 128): NanoBakedContour {
  const safeCount = Math.max(16, Math.floor(sampleCount))
  const lutXY = new Float32Array((safeCount + 1) * 2)
  const tmp: [number, number] = [0, 0]
  for (let i = 0; i <= safeCount; i++) {
    sampleContourPoint(spec, i / safeCount, tmp)
    lutXY[i * 2] = tmp[0]
    lutXY[i * 2 + 1] = tmp[1]
  }
  const hasPath2D = typeof Path2D !== 'undefined'
  const strokePath = hasPath2D ? buildContourStrokePath2D(spec) : null
  const clipPath = hasPath2D ? buildNotchClipPath2D(spec) : null

  return {
    spec,
    perimeter: estimateContourPerimeter(spec),
    sampleCount: safeCount,
    lutXY,
    strokePath,
    clipPath,
  }
}

/** 从预烘焙 LUT 做 O(1) 线性插值采样（帧循环严格零分配、零贝塞尔重算）。 */
export function sampleBakedContour(
  baked: NanoBakedContour,
  frac: number,
  outXY: Float32Array | [number, number]
): void {
  const f = baked.spec.shape === 'floating' ? ((frac % 1) + 1) % 1 : clamp01(frac)
  const pos = f * baked.sampleCount
  const i0 = Math.min(baked.sampleCount, Math.floor(pos))
  const i1 = Math.min(baked.sampleCount, i0 + 1)
  const alpha = pos - i0
  const lut = baked.lutXY
  const x0 = lut[i0 * 2]
  const y0 = lut[i0 * 2 + 1]
  outXY[0] = x0 + (lut[i1 * 2] - x0) * alpha
  outXY[1] = y0 + (lut[i1 * 2 + 1] - y0) * alpha
}

function isBakedContour(val: NanoBakedContour | NanoContourSpec): val is NanoBakedContour {
  return 'lutXY' in val && 'sampleCount' in val
}

/** 绘制收尾封边银白微光（优先复用预烘焙 Path2D 与 LUT，帧内零分配）。 */
export function drawEdgeSealGlint(
  ctx: CanvasRenderingContext2D,
  contourOrBaked: NanoBakedContour | NanoContourSpec,
  sealU: number,
  atlas: NanoSpriteAtlas,
  outXY: Float32Array | [number, number],
  opacityScale = 1
): void {
  const u = clamp01(sealU)
  const sealEnv = Math.sin(u * Math.PI) * Math.pow(1 - u, 0.35) * opacityScale
  if (sealEnv <= 0.01 || u >= 0.98) return

  const baked = isBakedContour(contourOrBaked) ? contourOrBaked : null
  const spec = baked ? baked.spec : (contourOrBaked as NanoContourSpec)
  const strokePath = baked ? baked.strokePath : buildContourStrokePath2D(spec)
  ctx.save()
  if (strokePath) {
    ctx.globalAlpha = sealEnv * 0.68
    ctx.strokeStyle = atlas.rimSealCss
    ctx.lineWidth = 1.15
    ctx.stroke(strokePath)
  }

  const sheen = atlas.spriteSheen
  if (sheen) {
    const sheenSz = 16
    const eased = easeOutCubic(u)
    ctx.globalAlpha = sealEnv * 0.82
    if (spec.shape === 'floating') {
      const r = spec.rect
      const inset = Math.min(4.5, r.w * 0.12, r.h * 0.22)
      sampleHalfPerimeterFromTopCenter(
        r.x + inset,
        r.y + inset,
        Math.max(4, r.w - inset * 2),
        Math.max(4, r.h - inset * 2),
        Math.max(0, r.cornerRadius - inset),
        false,
        1,
        eased,
        outXY
      )
      ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
      sampleHalfPerimeterFromTopCenter(
        r.x + inset,
        r.y + inset,
        Math.max(4, r.w - inset * 2),
        Math.max(4, r.h - inset * 2),
        Math.max(0, r.cornerRadius - inset),
        false,
        -1,
        eased,
        outXY
      )
      ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
    } else {
      // notch 贴顶形态：从底边中心对称掠向左右耳翼端盖（永不画顶边）
      if (baked) {
        sampleBakedContour(baked, 0.5 + eased * 0.48, outXY)
        ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
        sampleBakedContour(baked, 0.5 - eased * 0.48, outXY)
        ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
      } else {
        sampleContourPoint(spec, 0.5 + eased * 0.48, outXY)
        ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
        sampleContourPoint(spec, 0.5 - eased * 0.48, outXY)
        ctx.drawImage(sheen, outXY[0] - sheenSz * 0.5, outXY[1] - sheenSz * 0.5, sheenSz, sheenSz)
      }
    }
  }
  ctx.restore()
}

/** 绘制立体双层锐利六角微晶锁框（外六角 + 0.78× 内微六角 + 对角亮银角标，零高斯模糊）。 */
export function drawMiniHexLockBox(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  alpha: number,
  atlas: NanoSpriteAtlas,
  semanticCoreCss?: string
): void {
  const a = clamp01(alpha)
  if (a <= 0.015 || radius < 3) return

  ctx.save()
  // 外层主六角
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 6
    const px = cx + Math.cos(angle) * radius
    const py = cy + Math.sin(angle) * radius
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()

  if (semanticCoreCss) {
    ctx.globalAlpha = a * 0.18
    ctx.fillStyle = semanticCoreCss
    ctx.fill()
  }

  ctx.globalAlpha = a * 0.82
  ctx.strokeStyle = atlas.lockBoxCss
  ctx.lineWidth = 1.05
  ctx.stroke()

  // 内层 0.78× 极细次六角（增强立体微晶锁定层次）
  const innerR = radius * 0.78
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 6
    const px = cx + Math.cos(angle) * innerR
    const py = cy + Math.sin(angle) * innerR
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
  ctx.globalAlpha = a * 0.42
  ctx.strokeStyle = atlas.plateBevelCss
  ctx.lineWidth = 0.65
  ctx.stroke()

  // 对角两个锐利微晶亮点角标（左上与右下），提升近看金属精密感
  ctx.globalAlpha = a * 0.92
  ctx.strokeStyle = atlas.seamFrontCss
  ctx.lineWidth = 1.2
  ctx.beginPath()
  const cornerAngles = [-Math.PI * 0.5 - Math.PI / 3, Math.PI * 0.5 - Math.PI / 3]
  const tickLen = Math.min(3.0, radius * 0.36)
  for (let c = 0; c < cornerAngles.length; c++) {
    const ang = cornerAngles[c]
    const vx = cx + Math.cos(ang) * radius
    const vy = cy + Math.sin(ang) * radius
    const tx = -Math.sin(ang)
    const ty = Math.cos(ang)
    ctx.moveTo(vx - tx * tickLen * 0.5, vy - ty * tickLen * 0.5)
    ctx.lineTo(vx + tx * tickLen * 0.5, vy + ty * tickLen * 0.5)
  }
  ctx.stroke()
  ctx.restore()
}

/** 绘制 6 顶点正六边形扩环脉冲（供同源通知合并、拖放封口与智能体完成收束复用，零圆形描边API）。 */
export function drawHexPulseRing(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  alpha: number,
  atlas: NanoSpriteAtlas,
  lineWidth = 1.15
): void {
  const a = clamp01(alpha)
  if (a <= 0.015 || radius < 3) return
  ctx.save()
  ctx.beginPath()
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 3) * i - Math.PI / 6
    const px = cx + Math.cos(angle) * radius
    const py = cy + Math.sin(angle) * radius
    if (i === 0) ctx.moveTo(px, py)
    else ctx.lineTo(px, py)
  }
  ctx.closePath()
  ctx.globalAlpha = a
  ctx.strokeStyle = atlas.seamFrontCss
  ctx.lineWidth = lineWidth
  ctx.stroke()
  ctx.restore()
}
