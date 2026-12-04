/**
 * 磁带随身听（cassette）轮廓：矩形主体 + 左右带轴耳 + 底边两段梯形凸台（中间留 14px 磁头凹口）。
 * 轮廓几何常量集中在这里，供 notchPath.ts、IslandEntry.vue（HRGN 侧耳补区）与断言脚本共用。
 *
 * 两种形态（均由直线与 A 圆弧指令构成，单条数学连续路径，填充与描边严格共线）：
 * - 贴顶（notch / split 母舰顶栏）：主体顶边贴死屏幕 y = 0；非贴屏侧在侧壁中线挂一个半径 6px 的半圆带轴耳
 *   （贴屏侧为 0），耳朵整体落在外壳宽度内，坐标不出界。
 * - 悬浮（floating）：带轴耳改为顶边两端向上凸出 3px 的圆弧耳（半径 6px），主体顶边下移 3px；
 *   split 下方悬浮卡片不画耳朵（避免顶进 8px 缝隙）。
 */

/** 侧耳半径（px） */
export const CASSETTE_EAR_RADIUS = 6
/** 悬浮形态侧耳向上凸出顶边的高度（与 IslandEntry 的 panel padding-top 一致，固定 3px 以保证包围盒覆盖耳朵） */
export const CASSETTE_EAR_PROTRUDE = 3
/** 底边梯形凸台高度：收起 3px → 展开 5px */
export const CASSETTE_STEP_MIN = 3
export const CASSETTE_STEP_MAX = 5
/** 底边中间留给「磁头」的凹口宽度 */
export const CASSETTE_HEAD_NOTCH = 14
/** 贴顶主体底角（HRGN bodyR） */
export const CASSETTE_BODY_RADIUS = 4

export type CassetteAnchor = 'left' | 'center' | 'right'

export interface CassetteContourInput {
  width: number
  height: number
  /** 展开进度 0..1 */
  expandRatio: number
  anchor: CassetteAnchor
  /** 细线态：退化为纯矩形 */
  line?: boolean
  /** 贴顶形态（notch / split 母舰顶栏）；缺省为悬浮形态 */
  docked?: boolean
  /** 是否画带轴耳（split 下方悬浮卡片传 false） */
  ears?: boolean
  /** 悬浮形态顶角圆角 */
  radius?: number
  /** 外描边中心线内缩像素 */
  strokeInset?: number
}

export interface CassetteEarBox {
  x: number
  y: number
  width: number
  height: number
}

export interface CassetteContourResult {
  fillPath: string
  strokePath: string
  hemPath: string
  earLeft: number
  earRight: number
  earHeight: number
  bottomCorner: number
  bodyWidth: number
  /** 侧耳外包矩形（HRGN 补区与断言用） */
  earBoxes: CassetteEarBox[]
  /** 主体顶边 y（贴顶恒为 0；悬浮带耳时为凸出高度） */
  topY: number
  /** 底边凸台高度 */
  step: number
}

function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** 底边两段梯形凸台 + 中间磁头凹口：从左端 (xL, yN) 画到右端 (xR, yN)。 */
function bottomSegments(xL: number, xR: number, yB: number, step: number, notch: number, slope: number): string[] {
  if (step <= 0) return [`H ${fmt(xR)}`]
  const cx = (xL + xR) / 2
  const half = notch / 2
  return [
    `L ${fmt(xL + slope)} ${fmt(yB)}`,
    `H ${fmt(cx - half - slope)}`,
    `L ${fmt(cx - half)} ${fmt(yB - step)}`,
    `H ${fmt(cx + half)}`,
    `L ${fmt(cx + half + slope)} ${fmt(yB)}`,
    `H ${fmt(xR - slope)}`,
    `L ${fmt(xR)} ${fmt(yB - step)}`
  ]
}

export function buildCassetteContour(input: CassetteContourInput): CassetteContourResult {
  const t = Math.max(0, Math.min(1, Number.isFinite(input.expandRatio) ? input.expandRatio : 0))
  const line = Boolean(input.line)
  const docked = Boolean(input.docked)
  const anchor: CassetteAnchor = input.anchor === 'left' || input.anchor === 'right' ? input.anchor : 'center'
  const w = Math.max(8, Number.isFinite(input.width) ? input.width : 140)
  const h = Math.max(4, Number.isFinite(input.height) ? input.height : 32)
  const s = Math.max(0.25, Number.isFinite(input.strokeInset) ? (input.strokeInset as number) : 0.6)
  const yB = Math.max(s + 1, h - s)
  const usableH = yB - s
  const earBoxes: CassetteEarBox[] = []

  // 细线态：纯矩形，磁带线与带轴方块由 LiquidSkin 的 ruler 机关绘制。
  if (line) {
    const path = `M ${fmt(s)} ${fmt(s)} H ${fmt(w - s)} V ${fmt(yB)} H ${fmt(s)} Z`
    return {
      fillPath: path,
      strokePath: path,
      hemPath: '',
      earLeft: 0,
      earRight: 0,
      earHeight: 0,
      bottomCorner: 0,
      bodyWidth: w,
      earBoxes,
      topY: s,
      step: 0
    }
  }

  // 底边凸台：随展开进度线性插值；宽度不足时依次收窄凹口、斜边，仍不足则整体退化为平底。
  let step = Math.min(lerp(CASSETTE_STEP_MIN, CASSETTE_STEP_MAX, t), usableH * 0.3)

  if (docked) {
    let earL = anchor === 'left' ? 0 : CASSETTE_EAR_RADIUS
    let earR = anchor === 'right' ? 0 : CASSETTE_EAR_RADIUS
    if (earL + earR > w * 0.5) {
      earL = 0
      earR = 0
    }
    const xL = earL
    const xR = w - earR
    const bodyW = Math.max(2, xR - xL)
    let notch = Math.min(CASSETTE_HEAD_NOTCH, bodyW - 2 * step - 4)
    let slope = step
    if (notch < 4) {
      step = 0
      slope = 0
      notch = 0
    }
    const yN = yB - step
    const cy = yB / 2
    const r = Math.max(0, Math.min(CASSETTE_EAR_RADIUS, (yN - 2) / 2, bodyW * 0.2))
    const bumpL = earL > 0 && r >= 2
    const bumpR = earR > 0 && r >= 2
    if (!bumpL) earL = 0
    if (!bumpR) earR = 0

    const rest: string[] = []
    if (anchor === 'left') {
      rest.push(`V ${fmt(yB)}`)
    } else {
      rest.push(`V ${fmt(cy - r)}`)
      if (bumpL) {
        rest.push(
          `A ${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(xL - r)} ${fmt(cy)}`,
          `A ${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(xL)} ${fmt(cy + r)}`
        )
        earBoxes.push({ x: xL - r, y: cy - r, width: r, height: r * 2 })
      }
      rest.push(`V ${fmt(yN)}`)
    }
    rest.push(...bottomSegments(xL, xR, yB, step, notch, slope))
    if (anchor === 'right') {
      rest.push(`H ${fmt(w)}`)
    } else {
      rest.push(`V ${fmt(cy + r)}`)
      if (bumpR) {
        rest.push(
          `A ${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(xR + r)} ${fmt(cy)}`,
          `A ${fmt(r)} ${fmt(r)} 0 0 0 ${fmt(xR)} ${fmt(cy - r)}`
        )
        earBoxes.push({ x: xR, y: cy - r, width: r, height: r * 2 })
      }
      rest.push(`V 0`)
    }

    const startX = anchor === 'left' ? 0 : xL
    const startY = anchor === 'left' ? yB : 0
    const strokePath = `M ${fmt(startX)} ${fmt(startY)} ${rest.join(' ')}`
    const fillHead = anchor === 'left' ? `M 0 0 V ${fmt(yB)}` : `M 0 0 L ${fmt(xL)} 0 ${rest.join(' ')}`
    const fillTail = anchor === 'right' ? `V 0 Z` : xR < w ? `L ${fmt(w)} 0 Z` : `Z`
    const fillPath = `${fillHead} ${fillTail}`

    const hemX1 = xL + slope + 4
    const hemX2 = Math.max(hemX1, (xL + xR) / 2 - notch / 2 - slope - 2)
    const hemX3 = Math.min(xR - slope - 4, (xL + xR) / 2 + notch / 2 + slope + 2)
    const hemPath = step > 0 && hemX2 > hemX1 && hemX3 > hemX2
      ? `M ${fmt(hemX1)} ${fmt(yB - 0.8)} H ${fmt(hemX2)} M ${fmt(hemX3)} ${fmt(yB - 0.8)} H ${fmt(Math.max(hemX3, xR - slope - 4))}`
      : ''

    return {
      fillPath,
      strokePath,
      hemPath,
      earLeft: earL,
      earRight: earR,
      earHeight: r,
      bottomCorner: CASSETTE_BODY_RADIUS,
      bodyWidth: bodyW,
      earBoxes,
      topY: 0,
      step
    }
  }

  // ==================== 悬浮形态 ====================
  const ears = input.ears !== false
  const xL = s
  const xR = w - s
  const bodyW = Math.max(2, xR - xL)
  const p = ears ? CASSETTE_EAR_PROTRUDE : 0
  const yT = s + p
  const notch = Math.min(CASSETTE_HEAD_NOTCH, bodyW - 2 * step - 4)
  let slope = step
  if (notch < 4) {
    step = 0
    slope = 0
  }
  const yN = yB - step
  const cr = Math.max(0, Math.min(Number.isFinite(input.radius) ? (input.radius as number) : 5, bodyW / 2, (yN - yT) / 2))
  const R = CASSETTE_EAR_RADIUS
  const a = Math.sqrt(Math.max(0, R * R - (R - p) * (R - p)))
  const margin = 3
  const exL = xL + margin + a
  const exR = xR - margin - a
  const drawEars = ears && exL + a + 2 < exR - a

  const segs: string[] = [
    `M ${fmt(xL + cr)} ${fmt(yT)}`,
    `A ${fmt(cr)} ${fmt(cr)} 0 0 0 ${fmt(xL)} ${fmt(yT + cr)}`,
    `V ${fmt(yN)}`,
    ...bottomSegments(xL, xR, yB, step, notch, slope),
    `V ${fmt(yT + cr)}`,
    `A ${fmt(cr)} ${fmt(cr)} 0 0 0 ${fmt(xR - cr)} ${fmt(yT)}`
  ]
  if (drawEars) {
    segs.push(
      `H ${fmt(exR + a)}`,
      `A ${fmt(R)} ${fmt(R)} 0 0 0 ${fmt(exR - a)} ${fmt(yT)}`,
      `H ${fmt(exL + a)}`,
      `A ${fmt(R)} ${fmt(R)} 0 0 0 ${fmt(exL - a)} ${fmt(yT)}`
    )
    earBoxes.push({ x: exL - a, y: s, width: a * 2, height: p }, { x: exR - a, y: s, width: a * 2, height: p })
  }
  segs.push(`H ${fmt(xL + cr)}`, 'Z')
  const face = segs.join(' ')

  return {
    fillPath: face,
    strokePath: face,
    hemPath: '',
    earLeft: 0,
    earRight: 0,
    earHeight: drawEars ? p : 0,
    bottomCorner: cr,
    bodyWidth: bodyW,
    earBoxes,
    topY: yT,
    step
  }
}
