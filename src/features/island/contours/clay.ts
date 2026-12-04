/**
 * 陶土手作（clay）轮廓生成器：手捏不规则圆（wobbly blob）。
 *
 * - 四边不是正圆角，而是 4 段半径各有差异的三次贝塞尔角
 *   （收起态 左上 16 / 右上 13 / 右下 17 / 左下 12，展开态统一 +4，按 expandRatio 线性插值）；
 * - 底边中段有一条二次曲线下垂（收起 3px，展开收平），像面团自重；下垂最低点恒落在外壳高度之内；
 * - 形状随宽度确定性生成（不引入时间），同一宽高永远得到同一条路径；
 * - 填充（fillPath）与描边（strokePath）共享同一条数学连续路径；贴屏边（y = 0 与 anchor 为
 *   left / right 时的贴屏侧）无多余外扩。
 *
 * 本文件不 import 运行时值，可被 scripts/verify-notch-svg.mjs 离线转译加载。
 */

export type ClayAnchor = 'left' | 'center' | 'right'
export type ClayCorner = 'topLeft' | 'topRight' | 'bottomRight' | 'bottomLeft'

export interface ClayDent {
  /** 被按压的角 */
  corner: ClayCorner
  /** 内凹深度（px） */
  depth: number
}

export interface ClayContourParams {
  /** 外壳总宽（含左右厚耳） */
  width: number
  /** 外壳总高 */
  height: number
  /** 展开进度 0..1 */
  expandRatio: number
  /** 停靠位置（left / right 时贴屏侧平直贴边） */
  anchor: ClayAnchor
  /** 全屏避让细线态（退化为一条 3px 粗的泥条） */
  line: boolean
}

export interface ClayContourResult {
  /** 闭合单路径：贴紧 y = 0 用于底色填充 */
  fillPath: string
  /** 连续外描边单路径：与 fillPath 完全共线，顶边与贴屏边无描边 */
  strokePath: string
  /** 底部微光高光线 */
  hemPath: string
}

/** 贴顶形态「厚耳」肩：耳宽 16 / 高 10 的二次贝塞尔（比圆弧族更饱满）。 */
export const CLAY_EAR_WIDTH = 16
export const CLAY_EAR_HEIGHT = 10
/** 贴顶主体底角（appendNotchRegions 的 bodyR）。 */
export const CLAY_BOTTOM_CORNER = 14
/** 细线态泥条粗细。 */
export const CLAY_LINE_THICKNESS = 3
/** 细线态厚耳宽度（与 computeNotchEarMetrics 的 line 分支保持一致）。 */
export const CLAY_LINE_EAR = 3
/** 底边中段下垂量（收起态）。 */
export const CLAY_SAG = 3

/** 收起态四段角半径（各不相同，避免与液态玻璃的统一圆角胶囊雷同）。 */
export const CLAY_CORNER_RADII = { topLeft: 16, topRight: 13, bottomRight: 17, bottomLeft: 12 } as const
/** 展开态在收起态基础上统一 +4。 */
export const CLAY_CORNER_EXPAND_DELTA = 4
/** 手捏鼓起的贝塞尔控制臂比例（略大于正圆弧的 0.5523）。 */
export const CLAY_CORNER_TENSION = 0.58

function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

const r2 = (n: number): number => Math.round(n * 100) / 100
const clamp01 = (n: number): number => Math.max(0, Math.min(1, Number.isFinite(n) ? n : 0))

export interface ClayCornerRadii {
  topLeft: number
  topRight: number
  bottomRight: number
  bottomLeft: number
}

/**
 * 四段角半径：按 expandRatio 线性插值，并按可用宽高收紧（上下两段之和 + 下垂量不超过可用高度），
 * 保证任何尺寸下坐标都不出界、不自交。
 */
export function resolveClayCornerRadii(expandRatio: number, w: number, h: number, sag = 0): ClayCornerRadii {
  const t = clamp01(expandRatio)
  const d = CLAY_CORNER_EXPAND_DELTA * t
  const usableH = Math.max(1, h - Math.max(0, sag))
  const maxH = Math.max(0.5, usableH / 2)
  const maxW = Math.max(0.5, w / 2)
  const clamp = (v: number): number => r2(Math.max(0.5, Math.min(v, maxH, maxW)))
  return {
    topLeft: clamp(CLAY_CORNER_RADII.topLeft + d),
    topRight: clamp(CLAY_CORNER_RADII.topRight + d),
    bottomRight: clamp(CLAY_CORNER_RADII.bottomRight + d),
    bottomLeft: clamp(CLAY_CORNER_RADII.bottomLeft + d)
  }
}

/**
 * 悬浮形态手捏不规则圆：4 段三次贝塞尔角 + 底边一条二次曲线（顺时针一笔画完）。
 * 轮廓全部落在 [inset, w - inset] × [inset, h - inset] 之内；dent 用于按压凹陷。
 */
export function buildClayFloatingContour(params: ClayContourParams & { inset?: number; dent?: ClayDent | null }): ClayContourResult {
  const w = Math.max(4, Number.isFinite(params.width) ? params.width : 140)
  const h = Math.max(4, Number.isFinite(params.height) ? params.height : 32)
  const t = clamp01(params.expandRatio)
  const s = Math.max(0.25, params.inset ?? 0.5)
  const line = Boolean(params.line)
  const dent = params.dent && params.dent.depth > 0 ? params.dent : null

  const x0 = s
  const y0 = s
  const x1 = w - s
  const y1 = h - s
  const sag = line ? 0 : r2(Math.min(CLAY_SAG * (1 - t), (y1 - y0) * 0.2))
  const r = resolveClayCornerRadii(line ? 0 : t, x1 - x0, y1 - y0, sag)
  const k = CLAY_CORNER_TENSION
  // 底边直线段落在 yBase，底边中段二次曲线垂到 y1（最低点恰为 sag）
  const yBase = r2(y1 - sag)

  const cx0 = r2(x0 + r.topLeft)
  const cx1 = r2(x1 - r.topRight)
  const bx0 = r2(x0 + r.bottomLeft)
  const bx1 = r2(x1 - r.bottomRight)
  const span = Math.max(0, bx1 - bx0)
  const sagHalf = r2(Math.min(span / 2, span * 0.3))
  const midX = r2((bx0 + bx1) / 2)
  const midY = r2((y0 + yBase) / 2)
  // 按压凹陷：把被按那一角的两枚控制点朝岛心推 depth
  const push = (corner: ClayCorner, x: number, y: number): [number, number] => {
    if (!dent || dent.corner !== corner) return [x, y]
    const dx = x < midX ? dent.depth : -dent.depth
    const dy = y < midY ? dent.depth : -dent.depth
    return [r2(x + dx), r2(y + dy)]
  }

  const tr1 = push('topRight', cx1 + r.topRight * k, y0)
  const tr2 = push('topRight', x1, y0 + r.topRight * (1 - k))
  const br1 = push('bottomRight', x1, yBase - r.bottomRight * (1 - k))
  const br2 = push('bottomRight', bx1 + r.bottomRight * k, yBase)
  const bl1 = push('bottomLeft', bx0 - r.bottomLeft * k, yBase)
  const bl2 = push('bottomLeft', x0, yBase - r.bottomLeft * (1 - k))
  const tl1 = push('topLeft', x0, y0 + r.topLeft * (1 - k))
  const tl2 = push('topLeft', cx0 - r.topLeft * k, y0)

  const bottomSegs = sag > 0.01 && sagHalf > 1
    ? [`H ${fmt(bx1 - sagHalf)}`, `Q ${fmt(midX)} ${fmt(yBase + sag * 2)} ${fmt(bx0 + sagHalf)} ${fmt(yBase)}`, `H ${fmt(bx0)}`]
    : [`H ${fmt(bx0)}`]

  const face = [
    `M ${fmt(cx0)} ${fmt(y0)}`,
    `H ${fmt(cx1)}`,
    `C ${fmt(tr1[0])} ${fmt(tr1[1])} ${fmt(tr2[0])} ${fmt(tr2[1])} ${fmt(x1)} ${fmt(y0 + r.topRight)}`,
    `V ${fmt(yBase - r.bottomRight)}`,
    `C ${fmt(br1[0])} ${fmt(br1[1])} ${fmt(br2[0])} ${fmt(br2[1])} ${fmt(bx1)} ${fmt(yBase)}`,
    ...bottomSegs,
    `C ${fmt(bl1[0])} ${fmt(bl1[1])} ${fmt(bl2[0])} ${fmt(bl2[1])} ${fmt(x0)} ${fmt(yBase - r.bottomLeft)}`,
    `V ${fmt(y0 + r.topLeft)}`,
    `C ${fmt(tl1[0])} ${fmt(tl1[1])} ${fmt(tl2[0])} ${fmt(tl2[1])} ${fmt(cx0)} ${fmt(y0)}`,
    'Z'
  ].join(' ')
  const hemPath = !line && span - sagHalf * 2 > 12
    ? `M ${fmt(bx0 + sagHalf + 4)} ${fmt(yBase - 0.35)} H ${fmt(bx1 - sagHalf - 4)}`
    : ''
  return { fillPath: face, strokePath: face, hemPath }
}

/**
 * 贴顶形态：厚耳（二次贝塞尔肩）+ 不规则四段底角 + 底边下垂（自左向右沿底边一笔画完）。
 * anchor = left / right 时贴屏侧平直贴边、无肩无描边；line 态退化为 3px 粗的泥条。
 */
export function buildClayNotchContour(params: ClayContourParams & { inset?: number; earLeft: number; earRight: number }): ClayContourResult {
  const w = Math.max(8, Number.isFinite(params.width) ? params.width : 140)
  const h = Math.max(4, Number.isFinite(params.height) ? params.height : 32)
  const t = clamp01(params.expandRatio)
  const s = Math.max(0.25, params.inset ?? 0.5)
  const line = Boolean(params.line)
  const anchor = params.anchor

  const yTop = s
  const yBot = line ? Math.min(h - s, yTop + CLAY_LINE_THICKNESS) : Math.max(yTop + 1, h - s)
  const usableH = Math.max(1, yBot - yTop)
  const sag = line ? 0 : r2(Math.min(CLAY_SAG * (1 - t), usableH * 0.2))
  const yBase = r2(yBot - sag)

  const earL = anchor === 'left' ? 0 : r2(Math.max(0, Math.min(line ? CLAY_LINE_EAR : params.earLeft, w / 2 - 1)))
  const earR = anchor === 'right' ? 0 : r2(Math.max(0, Math.min(line ? CLAY_LINE_EAR : params.earRight, w / 2 - 1)))
  const earH = r2(line ? Math.min(1.5, usableH * 0.5) : Math.min(CLAY_EAR_HEIGHT, usableH * 0.4))
  const botL = anchor === 'left' ? 0 : r2(Math.min(line ? 1.5 : CLAY_BOTTOM_CORNER, usableH * 0.44))
  const botR = anchor === 'right' ? 0 : r2(Math.min(line ? 1.5 : CLAY_BOTTOM_CORNER, usableH * 0.44))
  const k = CLAY_CORNER_TENSION

  const leftWallX = earL
  const rightWallX = r2(w - earR)
  // 厚耳：二次贝塞尔肩，起点贴 y = yTop 水平向右，终点竖直向下（控制臂短 → 比圆弧族更饱满）
  const leftEar = `Q ${fmt(leftWallX * 0.18)} ${fmt(yTop)} ${fmt(leftWallX)} ${fmt(yTop + earH)}`
  const rightEar = `Q ${fmt(rightWallX + earR * 0.18)} ${fmt(yTop)} ${fmt(w)} ${fmt(yTop)}`

  const bx0 = r2(leftWallX + botL)
  const bx1 = r2(rightWallX - botR)
  const span = Math.max(0, bx1 - bx0)
  const sagHalf = r2(Math.min(span / 2, span * 0.3))
  const midX = r2((bx0 + bx1) / 2)
  const bottomSegs = sag > 0.01 && sagHalf > 1
    ? [`H ${fmt(bx0 + sagHalf)}`, `Q ${fmt(midX)} ${fmt(yBase + sag * 2)} ${fmt(bx1 - sagHalf)} ${fmt(yBase)}`, `H ${fmt(bx1)}`]
    : [`H ${fmt(bx1)}`]

  const contour: string[] = []
  if (anchor === 'left') {
    contour.push(`M 0 ${fmt(yBase)}`)
  } else {
    contour.push(
      `M 0 ${fmt(yTop)}`,
      leftEar,
      `V ${fmt(yBase - botL)}`,
      `C ${fmt(leftWallX)} ${fmt(yBase - botL * (1 - k))} ${fmt(bx0 - botL * k)} ${fmt(yBase)} ${fmt(bx0)} ${fmt(yBase)}`
    )
  }
  contour.push(...bottomSegs)
  if (anchor !== 'right') {
    contour.push(
      `C ${fmt(bx1 + botR * k)} ${fmt(yBase)} ${fmt(rightWallX)} ${fmt(yBase - botR * (1 - k))} ${fmt(rightWallX)} ${fmt(yBase - botR)}`,
      `V ${fmt(yTop + earH)}`,
      rightEar
    )
  }
  const strokePath = contour.join(' ')

  const fillHead = anchor === 'left'
    ? ['M 0 0', `V ${fmt(yBase)}`]
    : ['M 0 0', `L 0 ${fmt(yTop)}`]
  const fillTail = anchor === 'right' ? ['V 0', 'Z'] : [`L ${fmt(w)} 0`, 'Z']
  const fillPath = [...fillHead, ...contour.slice(1), ...fillTail].join(' ')

  const hemPath = !line && span - sagHalf * 2 > 12
    ? `M ${fmt(bx0 + sagHalf + 4)} ${fmt(yBase - 0.35)} H ${fmt(bx1 - sagHalf - 4)}`
    : ''
  return { fillPath, strokePath, hemPath }
}

/** 统一入口：notch 走厚耳贴顶轮廓，否则走悬浮手捏不规则圆。 */
export function buildClayContour(params: ClayContourParams & {
  inset?: number
  earLeft?: number
  earRight?: number
  notch?: boolean
  dent?: ClayDent | null
}): ClayContourResult {
  if (params.notch) {
    return buildClayNotchContour({
      ...params,
      earLeft: params.earLeft ?? CLAY_EAR_WIDTH,
      earRight: params.earRight ?? CLAY_EAR_WIDTH
    })
  }
  return buildClayFloatingContour(params)
}
