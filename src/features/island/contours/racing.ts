/**
 * 疾速赛车（racing）贴顶轮廓：前倾平行四边形（全直线 M/L/H/V，单条数学连续路径）。
 *
 * - 左端垂直切口，右端是向右倾斜的「进气口」斜边（倾角约 62°，水平投影收起 14px → 展开 22px）；
 * - 顶边平直贴屏；底边靠左有一段 4px 高的下护板（前唇），与进气口之间用 4px 斜切过渡；
 * - 细线态退化为一条平直拉花线，右端带 6px 斜切；
 * - anchor === 'right' 时整体左右镜像，保证「斜边永远朝向屏幕内侧」。
 * - 斜边只向内收、不向外凸，HRGN 外包矩形完整覆盖轮廓（metrics.earLeft / earRight 恒为 0）。
 */
import type { NotchAnchor, NotchPathResult } from '../notchPath'

function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

/** 62° 进气口斜边的水平投影（px）：收起 14 → 展开 22；细线态 6px 斜切。 */
export function racingSlantProjection(expandRatio: number, line: boolean): number {
  const t = Math.max(0, Math.min(1, Number.isFinite(expandRatio) ? expandRatio : 0))
  return line ? 6 : 14 + 8 * t
}

/** 下护板（前唇）高度（px）：常规 4px，细线态 0。 */
export function racingLipHeight(line: boolean): number {
  return line ? 0 : 4
}

export function buildRacingContour(
  w: number,
  h: number,
  anchor: NotchAnchor,
  expandRatio: number,
  line: boolean,
  strokeInset: number
): NotchPathResult {
  const s = Math.max(0.25, strokeInset)
  const yTop = s
  const yLip = Math.max(yTop + 1, h - s)
  const lip = Math.min(racingLipHeight(line), (yLip - yTop) * 0.3)
  const yMain = yLip - lip
  const slant = Math.max(2, Math.min(racingSlantProjection(expandRatio, line), (w - 4) / 2, (yLip - yTop) * 0.9))
  const chamfer = Math.min(4, slant * 0.5)
  // 护板宽度：靠左（镜像时靠右），始终给进气口斜边留出余量。
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - chamfer - 2))
  const mirror = anchor === 'right'

  // 轮廓（自斜边顶端起笔，绕底边一周回到垂直切口顶端）；顶边贴屏，不描边。
  const segs: string[] = []
  if (mirror) {
    // 斜边在左端：顶端 (slant, yTop) → 底端 (0, yMain)
    segs.push(`M ${fmt(slant)} ${fmt(yTop)}`)
    segs.push(`L 0 ${fmt(yMain)}`)
    segs.push(`H ${fmt(w - lipW - chamfer)}`)
    if (lip > 0) {
      segs.push(`L ${fmt(w - lipW)} ${fmt(yLip)}`)
      segs.push(`H ${fmt(w)}`)
    } else {
      segs.push(`V ${fmt(yLip)}`)
    }
    // 贴屏侧垂直切口不描边（靠右停靠，右端贴屏），仅在 fillPath 中闭合。
  } else {
    // 斜边在右端：顶端 (w, yTop) → 底端 (w - slant, yMain)
    segs.push(`M ${fmt(w)} ${fmt(yTop)}`)
    segs.push(`L ${fmt(w - slant)} ${fmt(yMain)}`)
    segs.push(`H ${fmt(lipW + chamfer)}`)
    if (lip > 0) {
      segs.push(`L ${fmt(lipW)} ${fmt(yLip)}`)
      segs.push(`H 0`)
    }
  }
  // 垂直切口：center / left 锚点下左端可见需描边；right 锚点下右端贴屏不描边（路径已到 x = w）。
  if (!mirror) segs.push(`V ${fmt(yTop)}`)
  const strokePath = segs.join(' ')

  // 填充：与描边严格共线，顶边闭合到 y = 0。
  let fillPath: string
  if (mirror) {
    fillPath = `M 0 0 L ${fmt(slant)} 0 ${segs.join(' ')} V 0 Z`
  } else {
    fillPath = `M 0 0 V ${fmt(yTop)} ${segs.slice(1).join(' ')} L ${fmt(w)} 0 Z`
  }

  const hemX1 = mirror ? slant + 6 : 6
  const hemX2 = mirror ? w - lipW - chamfer - 4 : w - slant - 6
  const hemPath = !line && hemX2 > hemX1 ? `M ${fmt(hemX1)} ${fmt(yMain - 0.8)} H ${fmt(hemX2)}` : ''

  return {
    fillPath,
    strokePath,
    hemPath,
    metrics: {
      earLeft: 0,
      earRight: 0,
      earHeight: 0,
      bottomCorner: 2,
      bodyWidth: Math.max(2, w - slant)
    }
  }
}

/**
 * 悬浮形态（floating / split 下方悬浮卡片）使用的闭合前倾平行四边形：
 * 与贴顶轮廓同一套几何（斜边 14 → 22px、4px 下护板、细线态 6px 斜切），但顶边也参与描边，
 * 因此四边全部内缩 `inset`（描边中心线），返回可直接用于 `path('…')` 的闭合路径。
 */
export function buildRacingFacePath(
  w: number,
  h: number,
  expandRatio: number,
  line: boolean,
  inset = 0.5
): string {
  const s = Math.max(0.25, inset)
  const yTop = s
  const yLip = Math.max(yTop + 1, h - s)
  const lip = Math.min(racingLipHeight(line), (yLip - yTop) * 0.3)
  const yMain = yLip - lip
  const slant = Math.max(2, Math.min(racingSlantProjection(expandRatio, line), (w - 4) / 2, (yLip - yTop) * 0.9))
  const chamfer = Math.min(4, slant * 0.5)
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - chamfer - 2))
  const segs = [
    `M ${fmt(s)} ${fmt(yTop)}`,
    `H ${fmt(w - s)}`,
    `L ${fmt(w - s - slant)} ${fmt(yMain)}`,
    `H ${fmt(s + lipW + chamfer)}`
  ]
  if (lip > 0) segs.push(`L ${fmt(s + lipW)} ${fmt(yLip)}`, `H ${fmt(s)}`)
  segs.push('Z')
  return segs.join(' ')
}

/** 悬浮形态的顶边高光线（1px 亮边，切面深度策略的一部分）。 */
export function buildRacingSheenPath(w: number, expandRatio: number, inset = 0.5): string {
  const s = Math.max(0.25, inset)
  const slant = racingSlantProjection(expandRatio, false)
  const x1 = s + 2
  const x2 = Math.max(x1, w - s - slant - 2)
  return `M ${fmt(x1)} ${fmt(s + 0.9)} H ${fmt(x2)}`
}

/** 悬浮形态的底边微光高光线（避开下护板与进气口斜切）。 */
export function buildRacingHemPath(w: number, h: number, expandRatio: number, inset = 0.5): string {
  const s = Math.max(0.25, inset)
  const slant = racingSlantProjection(expandRatio, false)
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - 6))
  const x1 = s + lipW + 6
  const x2 = Math.max(x1, w - s - slant - 6)
  return x2 > x1 ? `M ${fmt(x1)} ${fmt(h - s - 4.8)} H ${fmt(x2)}` : ''
}
