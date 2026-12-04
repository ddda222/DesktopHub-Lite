/**
 * 活字铅印（letterpress）轮廓生成：底边单侧手撕毛边（deckle edge）。
 *
 * 约束（设计文档 1.3 / 1.9）：
 * - 撕边只向内凹（相对底边基线 y 只减不增），所有点都落在外壳包围盒之内，绝不向外凸出外包矩形；
 * - 6–9 个不等宽三角，幅度 2–4px，周期固定在偶数像素上；
 * - 确定性伪随机，种子取自宽度：宽度不变则形状不变，避免运动期抖动。
 */
export interface DecklePoint {
  x: number
  y: number
}

/** 撕边带高度（约 5px）：三角的谷底最多上抬 4px，始终留 1px 余量不越出包围盒。 */
export const DECKLE_BAND = 5
export const DECKLE_MIN_TEETH = 6
export const DECKLE_MAX_TEETH = 9
export const DECKLE_MIN_DEPTH = 2
export const DECKLE_MAX_DEPTH = 4

/** 32 位整数哈希 → [0, 1) 伪随机。 */
function hash01(seed: number, salt: number): number {
  let h = (Math.floor(seed) | 0) ^ Math.imul(salt + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

/** 2 的幂周期步长（偶数像素）：宽度为偶数时整条撕边恰好落在偶数像素上。 */
function evenStep(span: number, teeth: number): number {
  const raw = Math.max(2, Math.floor(span / teeth))
  return raw % 2 === 0 ? raw : raw - 1 || 2
}

/**
 * 生成一条从 x = x1 到 x = x2 的撕边折线点列（不含起点，含终点）。
 * 返回点的 y 为「相对底边基线的内凹量」（0 = 基线，正数 = 向内凹），由调用方换算成绝对坐标。
 */
export function buildDeckleEdge(w: number, seed: number): DecklePoint[] {
  const span = Math.max(0, Number.isFinite(w) ? w : 0)
  const points: DecklePoint[] = []
  if (span < 4) return points
  const width = Math.max(0, Number.isFinite(seed) ? seed : span)
  const teeth = Math.max(
    DECKLE_MIN_TEETH,
    Math.min(DECKLE_MAX_TEETH, DECKLE_MIN_TEETH + Math.floor(hash01(width, 0) * (DECKLE_MAX_TEETH - DECKLE_MIN_TEETH + 1)))
  )
  const step = evenStep(span, teeth)
  const count = Math.min(teeth, Math.max(1, Math.floor(span / step)))
  for (let i = 0; i < count; i++) {
    const x0 = i * step
    const x1 = i === count - 1 ? span : Math.min(span, x0 + step)
    const widthJitter = step >= 6 ? 2 * Math.floor(hash01(width, i * 3 + 1) * 2) : 0
    const peakX = Math.min(x1 - 1, Math.max(x0 + 1, x0 + Math.floor(step / 2) - widthJitter))
    const depth = Math.min(
      DECKLE_MAX_DEPTH,
      DECKLE_MIN_DEPTH + Math.floor(hash01(width, i * 3 + 2) * (DECKLE_MAX_DEPTH - DECKLE_MIN_DEPTH + 1))
    )
    points.push({ x: peakX, y: depth })
    points.push({ x: x1, y: 0 })
  }
  return points
}

/**
 * 把撕边折线写成 SVG 指令（从当前点出发，落在 y = baseY 基线上，谷底向内凹到 baseY - depth）。
 * 只产出 L 指令，不改变当前点以外的任何段。
 */
export function deckleEdgeCommands(baseY: number, x1: number, x2: number, seed: number): string {
  const pts = buildDeckleEdge(x2 - x1, seed)
  return pts.map(p => `L ${fmt(x1 + p.x)} ${fmt(baseY - p.y)}`).join(' ')
}

export function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}
