/**
 * 疾速赛车（racing）贴顶轮廓：前倾平行四边形。
 * 左端垂直切口，右端 62° 进气口斜边（收起 14px / 展开 22px 水平投影），
 * 底边靠左 4px 下护板（前唇），与进气口之间 4px 斜切过渡。全直线 M/L/H/V。
 * anchor === 'right' 时整体镜像，保证斜边永远朝向屏幕内侧。
 */
import type { NotchAnchor, NotchPathResult } from '../notchPath'

export function buildRacingContour(
  w: number,
  h: number,
  anchor: NotchAnchor,
  expandRatio: number,
  line: boolean,
  strokeInset: number
): NotchPathResult {
  const s = strokeInset
  const t = Math.max(0, Math.min(1, Number.isFinite(expandRatio) ? expandRatio : 0))
  const yTop = line ? 0 : s
  const yBot = Math.max(yTop + 1, h - s)
  // 进气口斜边水平投影：收起 14px → 展开 22px；细线态 6px 斜切。
  let slant = line ? 6 : 14 + 8 * t
  slant = Math.max(2, Math.min(slant, (w - 4) / 2, (yBot - yTop) * 0.9))
  // 下护板（前唇）高度：4px；细线态退化为 0。
  let lip = line ? 0 : Math.min(4, (yBot - yTop) * 0.3)
  // 护板与进气口之间的斜切过渡宽度 4px。
  const chamfer = Math.min(4, slant * 0.5)
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - chamfer - 2))

  // 右侧斜边（进气口）：自顶边 (w, yTop) 斜向内收到 (w - slant, yBot)。
  // 左侧为垂直切口；anchor === 'right' 时镜像（斜边在左端）。
  const mirror = anchor === 'right'
  const xL = mirror ? slant : 0
  const xR = mirror ? w : w - slant
  const lipX1 = mirror ? w - lipW : 0
  const lipX2 = mirror ? w : lipW

  const segs: string[] = []
  segs.push(`M ${xL} ${yTop}`)
  segs.push(`L ${xR} ${yTop}`)
  if (mirror) {
    // 斜边在左：自顶边 (slant, yTop) 斜到 (0, yBot)，再走底边
    segs.push(`L 0 ${yBot}`)
    segs.push(`H ${lipX1}`)
    if (lip > 0) segs.push(`V ${yBot + lip}`, `H ${lipX2}`, `V ${yBot}`)
    segs.push(`H ${w}`)
  } else {
    segs.push(`L ${xR} ${yBot}`)
    segs.push(`H ${lipX2 + (lip > 0 ? chamfer : 0)}`)
    if (lip > 0) segs.push(`L ${lipX2} ${yBot + lip}`, `H ${lipX1}`, `V ${yBot}`)
    segs.push(`H 0`)
  }
  const strokePath = segs.join(' ')

  // 填充路径：与描边严格共线，贴屏顶边闭合到 y = 0。
  const fillPath = mirror
    ? `M ${xL} 0 ${segs.slice(0).join(' ')} L ${xL} 0 Z`
    : `M 0 0 L 0 ${yTop} ${segs.slice(1).join(' ')} L ${w} 0 Z`

  const hemPath = !line && w > 40 ? `M ${xL + 6} ${yBot - 0.8} H ${Math.max(xL + 6, xR - 6)}` : ''
  return {
    fillPath,
    strokePath,
    hemPath,
    metrics: {
      earLeft: mirror ? slant : 0,
      earRight: mirror ? 0 : slant,
      earHeight: slant,
      bottomCorner: 2,
      bodyWidth: Math.max(2, w - slant)
    }
  }
}
