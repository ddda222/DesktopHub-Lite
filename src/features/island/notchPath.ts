/**
 * 灵动岛贴顶形态（notch / split 母舰顶栏）单路径数学连续 SVG 轮廓生成器。
 *
 * 设计约束：
 * - 严禁使用多段拼接 SVG 或独立耳朵 div；填充轮廓（fillPath）与外描边轮廓（strokePath）
 *   共享同一条数学连续路径，彻底消除拼接黑缝、切线断层与双边框重叠。
 * - 顶边（y = 0）与靠左/靠右停靠时的贴屏侧边无多余外描边，自然融入屏幕边框。
 * - 兼容全部主题族：圆弧（standard / telemetry / neon）、45° 重工装甲（mecha）、
 *   8-bit 全整数像素阶梯（pixel）、工程虚线斜肩（blueprint）。
 */

// [theme:letterpress] begin
// 活字铅印（letterpress）：底边单侧手撕毛边（deckle edge）。
// 实现放在本文件而不是 contours/letterpress.ts：本文件被 scripts/verify-notch-svg.mjs 用
// `vm.runInNewContext` 离线加载（上下文里没有 require），任何静态 import 都会让校验脚本直接崩。
// contours/letterpress.ts 只做再导出，供其它模块按主题路径引用。

/** 撕边带高度（约 5px）：谷底最多上抬 4px，始终留 1px 余量不越出包围盒。 */
export const DECKLE_BAND = 5
export const DECKLE_MIN_TEETH = 6
export const DECKLE_MAX_TEETH = 9
export const DECKLE_MIN_DEPTH = 2
export const DECKLE_MAX_DEPTH = 4

export interface DecklePoint {
  x: number
  /** 相对底边基线的内凹量（0 = 基线，正数 = 向内凹，绝不为负） */
  y: number
}

/** 32 位整数哈希 → [0, 1) 确定性伪随机。 */
function deckleHash01(seed: number, salt: number): number {
  let h = (Math.floor(seed) | 0) ^ Math.imul(salt + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 4294967296
}


/**
 * 生成一条长 w 的撕边折线点列（不含起点，含终点）。
 * 6–9 个不等宽三角，幅度 2–4px，周期固定在偶数像素上；种子取自宽度，宽度不变则形状不变。
 */
export function buildDeckleEdge(w: number, seed: number): DecklePoint[] {
  const span = Math.max(0, Number.isFinite(w) ? w : 0)
  const points: DecklePoint[] = []
  if (span < 4) return points
  const width = Math.max(0, Number.isFinite(seed) ? seed : span)
  const wanted = Math.max(
    DECKLE_MIN_TEETH,
    Math.min(
      DECKLE_MAX_TEETH,
      DECKLE_MIN_TEETH + Math.floor(deckleHash01(width, 0) * (DECKLE_MAX_TEETH - DECKLE_MIN_TEETH + 1))
    )
  )
  // 极窄底边放不下 6 个三角时按 2px 最小周期收敛，宽度足够则恒为 6–9 个不等宽三角。
  const count = Math.max(1, Math.min(wanted, Math.floor(span / 2)))
  // 周期固定在偶数像素上：每个三角的右边界落在偶数像素（末段收在 span）。
  const boundary = (i: number): number => (i >= count ? span : Math.min(span, 2 * Math.round((i * span) / count / 2)))
  for (let i = 0; i < count; i++) {
    const x0 = boundary(i)
    const x1 = boundary(i + 1)
    const cell = x1 - x0
    const jitter = cell >= 8 ? 2 * Math.floor(deckleHash01(width, i * 3 + 1) * 2) : 0
    const peakX = Math.min(x1 - 1, Math.max(x0 + 1, x0 + Math.floor(cell / 2) - jitter))
    const depth = Math.min(
      DECKLE_MAX_DEPTH,
      DECKLE_MIN_DEPTH + Math.floor(deckleHash01(width, i * 3 + 2) * (DECKLE_MAX_DEPTH - DECKLE_MIN_DEPTH + 1))
    )
    points.push({ x: peakX, y: depth })
    points.push({ x: x1, y: 0 })
  }
  return points
}

/** 把撕边折线写成 SVG 指令：落在 y = baseY 基线上，谷底向内凹到 baseY - depth（只产出 L 指令）。 */
export function deckleEdgeCommands(baseY: number, x1: number, x2: number, seed: number): string {
  const pts = buildDeckleEdge(x2 - x1, seed)
  if (!pts.length) return `L ${fmt(x2)} ${fmt(baseY)}`
  return pts.map(p => `L ${fmt(x1 + p.x)} ${fmt(baseY - p.y)}`).join(' ')
}

/**
 * 活字铅印贴顶轮廓：圆弧族贝塞尔耳翼 + 3px 底角 + 底边撕边（单条数学连续路径，填充与描边共线）。
 * 撕边只向内凹，全部点落在 [0, w] × [yTop, yBot] 之内，HRGN 外包矩形恒 ≥ 可见轮廓。
 */
function buildLetterpressNotchPath(
  w: number,
  h: number,
  anchor: NotchAnchor,
  line: boolean,
  expandRatio: number,
  base: NotchEarMetrics,
  s: number,
  earTension?: number
): NotchPathResult {
  let earL = base.earLeft
  let earR = base.earRight
  let botL = anchor === 'left' ? 0 : base.bottomCorner
  let botR = anchor === 'right' ? 0 : base.bottomCorner

  const maxSpan = Math.max(2, w - 4)
  const needed = earL + earR + botL + botR
  if (needed > maxSpan) {
    const ratio = maxSpan / needed
    earL *= ratio
    earR *= ratio
    botL *= ratio
    botR *= ratio
  }

  const yTop = s
  const yBot = Math.max(yTop + 1, h - s)
  const usableH = yBot - yTop
  const earHLeft = Math.min(earL, usableH * 0.48)
  const earHRight = Math.min(earR, usableH * 0.48)
  const botHLeft = Math.min(botL, usableH * 0.48)
  const botHRight = Math.min(botR, usableH * 0.48)
  const earHeight = Math.max(earHLeft, earHRight)
  const bottomCorner = Math.max(botHLeft, botHRight)
  const leftWallX = earL
  const rightWallX = w - earR
  const bodyWidth = Math.max(2, rightWallX - leftWallX)

  const baseTension = normalizeEarTension(earTension)
  const effectiveTension = earTension !== undefined
    ? normalizeEarTension(line ? baseTension - 0.04 : baseTension + expandRatio * 0.04)
    : normalizeEarTension(line ? 0.48 : baseTension + expandRatio * 0.08)
  const earBeziers = computeFluidEarBeziers(w, earL, earR, earHLeft, earHRight, yTop, effectiveTension)
  const leftEarCmd = earBeziers.left
    ? `C ${fmt(earBeziers.left.p1[0])} ${fmt(earBeziers.left.p1[1])} ${fmt(earBeziers.left.p2[0])} ${fmt(earBeziers.left.p2[1])} ${fmt(earBeziers.left.p3[0])} ${fmt(earBeziers.left.p3[1])}`
    : `L ${fmt(leftWallX)} ${fmt(yTop + earHLeft)}`
  const rightEarCmd = earBeziers.right
    ? `C ${fmt(earBeziers.right.p1[0])} ${fmt(earBeziers.right.p1[1])} ${fmt(earBeziers.right.p2[0])} ${fmt(earBeziers.right.p2[1])} ${fmt(earBeziers.right.p3[0])} ${fmt(earBeziers.right.p3[1])}`
    : `L ${fmt(w)} ${fmt(yTop)}`

  const deckleX1 = leftWallX + botL
  const deckleX2 = Math.max(deckleX1, rightWallX - botR)
  // 细线态退化为一条平底短划，不叠撕边；撕边只在底边基线上向内凹。
  const deckle = !line && deckleX2 - deckleX1 >= 8 ? deckleEdgeCommands(yBot, deckleX1, deckleX2, w) : ''

  const segs: string[] = []
  if (anchor === 'left') {
    segs.push(`M 0 ${fmt(yBot)}`)
  } else {
    segs.push(
      `M 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(deckleX1)} ${fmt(yBot)}`
    )
  }
  if (deckle) segs.push(deckle)
  else segs.push(`H ${fmt(deckleX2)}`)
  if (anchor !== 'right') {
    segs.push(
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd
    )
  }
  const strokePath = segs.join(' ')

  const fillSegs: string[] = []
  if (anchor === 'left') {
    fillSegs.push('M 0 0', `V ${fmt(yBot)}`)
    if (deckle) fillSegs.push(deckle)
    else fillSegs.push(`H ${fmt(deckleX2)}`)
    fillSegs.push(
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd,
      `L ${fmt(w)} 0`,
      'Z'
    )
  } else if (anchor === 'right') {
    fillSegs.push(
      'M 0 0',
      `L 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(deckleX1)} ${fmt(yBot)}`
    )
    if (deckle) fillSegs.push(deckle)
    else fillSegs.push(`H ${fmt(w)}`)
    fillSegs.push('V 0', 'Z')
  } else {
    fillSegs.push(
      'M 0 0',
      `L 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(deckleX1)} ${fmt(yBot)}`
    )
    if (deckle) fillSegs.push(deckle)
    else fillSegs.push(`H ${fmt(deckleX2)}`)
    fillSegs.push(
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd,
      `L ${fmt(w)} 0`,
      'Z'
    )
  }

  const hemStart = Math.max(deckleX1, leftWallX + bodyWidth * 0.14)
  const hemEnd = Math.min(deckleX2, leftWallX + bodyWidth * 0.86)
  const hemPath = !line && hemEnd > hemStart
    ? `M ${fmt(hemStart)} ${fmt(yBot - 0.35)} H ${fmt(hemEnd)}`
    : ''

  return {
    fillPath: fillSegs.join(' '),
    strokePath,
    hemPath,
    metrics: { earLeft: earL, earRight: earR, earHeight, bottomCorner, bodyWidth }
  }
}
// [theme:letterpress] end

// [theme:clay] begin
// 陶土手作轮廓函数放在独立文件（不 import 运行时值，便于 verify-notch-svg.mjs 离线转译加载），
// 此处用「类型导入 + 运行时内联副本」保持 notchPath.ts 自身零依赖，避免破坏现有 vm 加载器。
import type { ClayAnchor } from './contours/clay'

/** 厚耳肩：耳宽 16 / 高 10 的二次贝塞尔（比圆弧族更饱满）。 */
const CLAY_EAR_WIDTH = 16
const CLAY_EAR_HEIGHT = 10
/** 贴顶主体底角（appendNotchRegions 的 bodyR）。 */
const CLAY_BOTTOM_CORNER = 14
/** 细线态泥条粗细与厚耳宽度。 */
const CLAY_LINE_THICKNESS = 3
const CLAY_LINE_EAR = 3
/** 底边中段下垂量（收起态）。 */
const CLAY_SAG = 3
/** 手捏鼓起的贝塞尔控制臂比例（略大于正圆弧的 0.5523）。 */
const CLAY_CORNER_TENSION = 0.58

/**
 * 陶土手作贴顶轮廓（厚耳 + 四段不规则底角 + 底边下垂）。
 *
 * 与 `src/features/island/contours/clay.ts` 的 `buildClayNotchContour` 保持同一套数学
 * （`scripts/verify-notch-svg.mjs` 的 clay 断言桩会逐参数比对两者输出，防止副本漂移）。
 * 之所以内联而不 import：本文件被离线 vm 加载器转译执行，运行时 import 会让加载器报 require 未定义。
 */
function buildClayNotchContourInline(
  w: number,
  h: number,
  anchor: NotchAnchor,
  line: boolean,
  expandRatio: number,
  s: number,
  earLeft: number,
  earRight: number
): NotchPathResult {
  const t = Math.max(0, Math.min(1, expandRatio))
  const yTop = s
  const yBot = line ? Math.min(h - s, yTop + CLAY_LINE_THICKNESS) : Math.max(yTop + 1, h - s)
  const usableH = Math.max(1, yBot - yTop)
  const sag = line ? 0 : Math.round(Math.min(CLAY_SAG * (1 - t), usableH * 0.2) * 100) / 100
  const yBase = Math.round((yBot - sag) * 100) / 100

  const earL = anchor === 'left' ? 0 : Math.round(Math.max(0, Math.min(line ? CLAY_LINE_EAR : earLeft, w / 2 - 1)) * 100) / 100
  const earR = anchor === 'right' ? 0 : Math.round(Math.max(0, Math.min(line ? CLAY_LINE_EAR : earRight, w / 2 - 1)) * 100) / 100
  const earH = Math.round((line ? Math.min(1.5, usableH * 0.5) : Math.min(CLAY_EAR_HEIGHT, usableH * 0.4)) * 100) / 100
  const botL = anchor === 'left' ? 0 : Math.round(Math.min(line ? 1.5 : CLAY_BOTTOM_CORNER, usableH * 0.44) * 100) / 100
  const botR = anchor === 'right' ? 0 : Math.round(Math.min(line ? 1.5 : CLAY_BOTTOM_CORNER, usableH * 0.44) * 100) / 100
  const k = CLAY_CORNER_TENSION

  const leftWallX = earL
  const rightWallX = Math.round((w - earR) * 100) / 100
  const leftEar = `Q ${fmt(leftWallX * 0.18)} ${fmt(yTop)} ${fmt(leftWallX)} ${fmt(yTop + earH)}`
  const rightEar = `Q ${fmt(rightWallX + earR * 0.18)} ${fmt(yTop)} ${fmt(w)} ${fmt(yTop)}`

  const bx0 = Math.round((leftWallX + botL) * 100) / 100
  const bx1 = Math.round((rightWallX - botR) * 100) / 100
  const span = Math.max(0, bx1 - bx0)
  const sagHalf = Math.round(Math.min(span / 2, span * 0.3) * 100) / 100
  const midX = Math.round(((bx0 + bx1) / 2) * 100) / 100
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

  const fillHead = anchor === 'left' ? ['M 0 0', `V ${fmt(yBase)}`] : ['M 0 0', `L 0 ${fmt(yTop)}`]
  const fillTail = anchor === 'right' ? ['V 0', 'Z'] : [`L ${fmt(w)} 0`, 'Z']
  const fillPath = [...fillHead, ...contour.slice(1), ...fillTail].join(' ')
  const hemPath = !line && span - sagHalf * 2 > 12
    ? `M ${fmt(bx0 + sagHalf + 4)} ${fmt(yBase - 0.35)} H ${fmt(bx1 - sagHalf - 4)}`
    : ''

  return {
    fillPath,
    strokePath,
    hemPath,
    metrics: {
      earLeft: earL,
      earRight: earR,
      earHeight: earH,
      bottomCorner: Math.max(botL, botR),
      bodyWidth: Math.max(2, rightWallX - leftWallX)
    }
  }
}
// [theme:clay] end

// [theme:cassette] begin
// 磁带随身听轮廓：矩形主体 + 侧壁中线半圆带轴耳（贴顶）/ 顶边两端上凸圆弧耳（悬浮）+ 底边两段梯形凸台（中间 14px 磁头凹口）。
// 实现放在本文件（零 import），使 verify-notch-svg.mjs 的离线 vm 转译无需模块解析即可加载；
// src/features/island/contours/cassette.ts 只做再导出与 HRGN 侧耳包络辅助。

/** 侧耳半径（px） */
export const CASSETTE_EAR_RADIUS = 6
/** 悬浮形态侧耳向上凸出顶边的高度（与 IslandEntry 的 panel padding-top 一致） */
export const CASSETTE_EAR_PROTRUDE = 3
/** 底边梯形凸台高度：收起 3px → 展开 5px */
export const CASSETTE_STEP_MIN = 3
export const CASSETTE_STEP_MAX = 5
/** 底边中间留给「磁头」的凹口宽度 */
export const CASSETTE_HEAD_NOTCH = 14
/** 贴顶主体底角（HRGN bodyR） */
export const CASSETTE_BODY_RADIUS = 4

export interface CassetteEarBox {
  x: number
  y: number
  width: number
  height: number
}

export interface CassetteContourInput {
  width: number
  height: number
  /** 展开进度 0..1 */
  expandRatio: number
  anchor: NotchAnchor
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
  /** 主体顶边 y（贴顶恒为 0；悬浮带耳时为凸出高度 + 内缩） */
  topY: number
  /** 底边凸台高度 */
  step: number
}

function cassetteFmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

/** 底边两段梯形凸台 + 中间磁头凹口：从左端 (xL, yN) 画到右端 (xR, yN)。 */
function cassetteBottomSegments(xL: number, xR: number, yB: number, step: number, notch: number, slope: number): string[] {
  if (step <= 0) return [`H ${cassetteFmt(xR)}`]
  const cx = (xL + xR) / 2
  const half = notch / 2
  return [
    `L ${cassetteFmt(xL + slope)} ${cassetteFmt(yB)}`,
    `H ${cassetteFmt(cx - half - slope)}`,
    `L ${cassetteFmt(cx - half)} ${cassetteFmt(yB - step)}`,
    `H ${cassetteFmt(cx + half)}`,
    `L ${cassetteFmt(cx + half + slope)} ${cassetteFmt(yB)}`,
    `H ${cassetteFmt(xR - slope)}`,
    `L ${cassetteFmt(xR)} ${cassetteFmt(yB - step)}`
  ]
}

export function buildCassetteContour(input: CassetteContourInput): CassetteContourResult {
  const t = Math.max(0, Math.min(1, Number.isFinite(input.expandRatio) ? input.expandRatio : 0))
  const line = Boolean(input.line)
  const docked = Boolean(input.docked)
  const anchor = normalizeNotchAnchor(input.anchor)
  const w = Math.max(8, Number.isFinite(input.width) ? input.width : 140)
  const h = Math.max(4, Number.isFinite(input.height) ? input.height : 32)
  const s = Math.max(0.25, Number.isFinite(input.strokeInset) ? (input.strokeInset as number) : 0.6)
  const yB = Math.max(s + 1, h - s)
  const usableH = yB - s
  const earBoxes: CassetteEarBox[] = []

  // 细线态：纯矩形；磁带线与带轴方块由 LiquidSkin 的 ruler 机关绘制。
  if (line) {
    const path = `M ${cassetteFmt(s)} ${cassetteFmt(s)} H ${cassetteFmt(w - s)} V ${cassetteFmt(yB)} H ${cassetteFmt(s)} Z`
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

  // 底边凸台：随展开进度线性插值；宽度不足时退化为平底。
  let step = Math.min(CASSETTE_STEP_MIN + (CASSETTE_STEP_MAX - CASSETTE_STEP_MIN) * t, usableH * 0.3)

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
    const notch = Math.min(CASSETTE_HEAD_NOTCH, bodyW - 2 * step - 4)
    const slope = step
    if (notch < 4) step = 0
    const yN = yB - step
    const cy = yB / 2
    const r = Math.max(0, Math.min(CASSETTE_EAR_RADIUS, (yN - 2) / 2, bodyW * 0.2))
    const bumpL = earL > 0 && r >= 2
    const bumpR = earR > 0 && r >= 2
    if (!bumpL) earL = 0
    if (!bumpR) earR = 0

    const rest: string[] = []
    if (anchor === 'left') {
      rest.push(`V ${cassetteFmt(yB)}`)
    } else {
      rest.push(`V ${cassetteFmt(cy - r)}`)
      if (bumpL) {
        rest.push(
          `A ${cassetteFmt(r)} ${cassetteFmt(r)} 0 0 0 ${cassetteFmt(xL - r)} ${cassetteFmt(cy)}`,
          `A ${cassetteFmt(r)} ${cassetteFmt(r)} 0 0 0 ${cassetteFmt(xL)} ${cassetteFmt(cy + r)}`
        )
        earBoxes.push({ x: xL - r, y: cy - r, width: r, height: r * 2 })
      }
      rest.push(`V ${cassetteFmt(yN)}`)
    }
    rest.push(...cassetteBottomSegments(xL, xR, yB, step, notch, slope))
    if (anchor === 'right') {
      rest.push(`H ${cassetteFmt(w)}`)
    } else {
      rest.push(`V ${cassetteFmt(cy + r)}`)
      if (bumpR) {
        rest.push(
          `A ${cassetteFmt(r)} ${cassetteFmt(r)} 0 0 0 ${cassetteFmt(xR + r)} ${cassetteFmt(cy)}`,
          `A ${cassetteFmt(r)} ${cassetteFmt(r)} 0 0 0 ${cassetteFmt(xR)} ${cassetteFmt(cy - r)}`
        )
        earBoxes.push({ x: xR, y: cy - r, width: r, height: r * 2 })
      }
      rest.push('V 0')
    }

    // strokePath：从贴屏角（或主体顶边左端）起笔，沿主轮廓走到贴屏边 / 主体顶边右端（顶边与贴屏边无描边）。
    const startX = anchor === 'left' ? 0 : xL
    const startY = anchor === 'left' ? yB : 0
    const strokePath = `M ${cassetteFmt(startX)} ${cassetteFmt(startY)} ${rest.join(' ')}`
    // fillPath：同一条主轮廓（去掉起点处的零长 V），两端各补一段贴边直线闭合到 y = 0。
    const body = rest.slice(anchor === 'left' ? 1 : 0).join(' ')
    const fillHead = anchor === 'left' ? `M 0 0` : `M 0 0 L ${cassetteFmt(xL)} 0`
    const fillTail = anchor === 'right' ? `L ${cassetteFmt(w)} 0 Z` : xR < w ? `L ${cassetteFmt(w)} 0 Z` : 'Z'
    const fillPath = `${fillHead} ${body} ${fillTail}`

    const mid = (xL + xR) / 2
    const hemX1 = xL + slope + 4
    const hemX2 = Math.max(hemX1, mid - notch / 2 - slope - 2)
    const hemX3 = Math.min(xR - slope - 4, mid + notch / 2 + slope + 2)
    const hemPath = step > 0 && hemX2 > hemX1 && hemX3 > hemX2
      ? `M ${cassetteFmt(hemX1)} ${cassetteFmt(yB - 0.8)} H ${cassetteFmt(hemX2)} M ${cassetteFmt(hemX3)} ${cassetteFmt(yB - 0.8)} H ${cassetteFmt(Math.max(hemX3, xR - slope - 4))}`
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
  const slope = step
  if (notch < 4) step = 0
  const yN = yB - step
  const cr = Math.max(0, Math.min(Number.isFinite(input.radius) ? (input.radius as number) : 5, bodyW / 2, (yN - yT) / 2))
  const R = CASSETTE_EAR_RADIUS
  const a = Math.sqrt(Math.max(0, R * R - (R - p) * (R - p)))
  const margin = 3
  const exL = xL + margin + a
  const exR = xR - margin - a
  const drawEars = ears && exL + a + 2 < exR - a

  const segs: string[] = [
    `M ${cassetteFmt(xL + cr)} ${cassetteFmt(yT)}`,
    `A ${cassetteFmt(cr)} ${cassetteFmt(cr)} 0 0 0 ${cassetteFmt(xL)} ${cassetteFmt(yT + cr)}`,
    `V ${cassetteFmt(yN)}`,
    ...cassetteBottomSegments(xL, xR, yB, step, notch, slope),
    `V ${cassetteFmt(yT + cr)}`,
    `A ${cassetteFmt(cr)} ${cassetteFmt(cr)} 0 0 0 ${cassetteFmt(xR - cr)} ${cassetteFmt(yT)}`
  ]
  if (drawEars) {
    segs.push(
      `H ${cassetteFmt(exR + a)}`,
      `A ${cassetteFmt(R)} ${cassetteFmt(R)} 0 0 0 ${cassetteFmt(exR - a)} ${cassetteFmt(yT)}`,
      `H ${cassetteFmt(exL + a)}`,
      `A ${cassetteFmt(R)} ${cassetteFmt(R)} 0 0 0 ${cassetteFmt(exL - a)} ${cassetteFmt(yT)}`
    )
    earBoxes.push({ x: exL - a, y: s, width: a * 2, height: p }, { x: exR - a, y: s, width: a * 2, height: p })
  }
  segs.push(`H ${cassetteFmt(xL + cr)}`, 'Z')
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
// [theme:cassette] end

// [theme:bamboo] begin
/** 竹简卷轴半径上限（px）：悬浮展开态随高度增长到 22px 后封顶，避免大面板变成椭圆。 */
const BAMBOO_SCROLL_MAX_RADIUS = 22
/** 贴顶形态「简端」斜切尺寸（px）：贴屏顶边平直，左右两端只留 2px 斜切。 */
const BAMBOO_END_CHAMFER = 2

function fmtBamboo(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

/**
 * 竹简（bamboo）横向竹简卷单路径轮廓：
 * - 悬浮形态：上下两条平直竹片 + 左右两端半圆卷轴（半径 = 高/2，封顶 22px）；
 * - 贴顶形态：顶边（y = 0）与靠左 / 靠右停靠时的贴屏侧保持平直贴屏、无卷轴，
 *   远离屏幕的底角只留 2px「简端」斜切；
 * - 全部由 A / H / V / L 指令组成，无 C 贝塞尔；fillPath 与 strokePath 共享同一条数学连续路径。
 */
export function buildBambooContour(params: {
  width: number
  height: number
  anchor: NotchAnchor
  floating: boolean
  line: boolean
  inset: number
}): NotchPathResult & { scrollRadius: number } {
  const w = Math.max(8, Number.isFinite(params.width) ? params.width : 140)
  const h = Math.max(4, Number.isFinite(params.height) ? params.height : 32)
  const s = Math.max(0.25, Number.isFinite(params.inset) ? params.inset : 0.5)
  const line = Boolean(params.line)

  const yTop = s
  const yBot = Math.max(yTop + 1, h - s)
  const usableH = yBot - yTop

  let fillPath: string
  let strokePath: string
  let scrollRadius = 0

  if (params.floating) {
    // 悬浮：上下平直竹片 + 左右半圆卷轴。水平方向保留一段最短直边，极窄画布下不自交。
    const r = Math.max(0, Math.min(line ? 3 : BAMBOO_SCROLL_MAX_RADIUS, h / 2, usableH / 2, (w - 2 * s - 2) / 2))
    const x1 = s + r
    const x2 = w - s - r
    scrollRadius = r
    strokePath = [
      `M ${fmtBamboo(x1)} ${fmtBamboo(yTop)}`,
      `H ${fmtBamboo(x2)}`,
      `A ${fmtBamboo(r)} ${fmtBamboo(r)} 0 0 1 ${fmtBamboo(x2)} ${fmtBamboo(yBot)}`,
      `H ${fmtBamboo(x1)}`,
      `A ${fmtBamboo(r)} ${fmtBamboo(r)} 0 0 1 ${fmtBamboo(x1)} ${fmtBamboo(yTop)}`,
      'Z'
    ].join(' ')
    fillPath = strokePath
  } else {
    // 贴顶：顶边贴屏平直（y = 0），无卷轴；远离屏幕的底角只留 2px 斜切，贴屏侧为 0。
    const c = Math.max(0, Math.min(BAMBOO_END_CHAMFER, usableH, (w - 2 * s - 2) / 2))
    const leftFlat = params.anchor === 'left'
    const rightFlat = params.anchor === 'right'
    const botL = leftFlat ? 0 : c
    const botR = rightFlat ? 0 : c
    const stroke: string[] = []
    if (leftFlat) {
      stroke.push(`M 0 ${fmtBamboo(yBot)}`)
    } else {
      stroke.push(
        `M 0 ${fmtBamboo(yTop)}`,
        `V ${fmtBamboo(yBot - botL)}`,
        `L ${fmtBamboo(botL)} ${fmtBamboo(yBot)}`
      )
    }
    stroke.push(`H ${fmtBamboo(w - botR)}`)
    if (rightFlat) {
      stroke.push(`V ${fmtBamboo(yTop)}`)
    } else {
      stroke.push(
        `L ${fmtBamboo(w - s)} ${fmtBamboo(yBot - botR)}`,
        `V ${fmtBamboo(yTop)}`
      )
    }
    strokePath = stroke.join(' ')
    // 填充轮廓 = 同一条描边路径 + 贴屏顶边闭合（顶边 y = 0 零外扩）。
    fillPath = `${strokePath} L ${fmtBamboo(w)} 0 L 0 0 Z`
  }

  return {
    fillPath,
    strokePath,
    hemPath: '',
    metrics: {
      earLeft: 0,
      earRight: 0,
      earHeight: 0,
      bottomCorner: params.floating ? 0 : BAMBOO_END_CHAMFER,
      bodyWidth: w
    },
    scrollRadius
  }
}
// [theme:bamboo] end

// [theme:racing] begin
// 轮廓函数与 notchPath.ts 同文件：离线校验脚本（verify-state / verify-notch-svg）用 vm 直接转译本文件，
// 跨文件 import 在那个环境里没有模块解析，故内联而不拆到 contours/racing.ts。
type RacingContourResult = NotchPathResult
function buildRacingContour(
  w: number,
  h: number,
  anchor: NotchAnchor,
  expandRatio: number,
  line: boolean,
  strokeInset: number
): RacingContourResult {
  const s = Math.max(0.25, strokeInset)
  const t = Math.max(0, Math.min(1, Number.isFinite(expandRatio) ? expandRatio : 0))
  const yTop = s
  const yLip = Math.max(yTop + 1, h - s)
  // 下护板（前唇）4px；细线态 0。
  const lip = Math.min(line ? 0 : 4, (yLip - yTop) * 0.3)
  const yMain = yLip - lip
  // 进气口斜边水平投影：收起 14px → 展开 22px（倾角约 62°）；细线态 6px 斜切。
  const slant = Math.max(2, Math.min(line ? 6 : 14 + 8 * t, (w - 4) / 2, (yLip - yTop) * 0.9))
  const chamfer = Math.min(4, slant * 0.5)
  // 护板宽度：靠屏幕外侧，始终给进气口斜边留出余量。
  const lipW = Math.max(4, Math.min(w * 0.42, w - slant - chamfer - 2))
  // anchor === 'right' 时整体镜像，保证「斜边永远朝向屏幕内侧」。
  const mirror = anchor === 'right'

  const segs: string[] = []
  if (mirror) {
    segs.push(`M ${fmt(slant)} ${fmt(yTop)}`, `L 0 ${fmt(yMain)}`, `H ${fmt(w - lipW - chamfer)}`)
    if (lip > 0) segs.push(`L ${fmt(w - lipW)} ${fmt(yLip)}`, `H ${fmt(w)}`)
    else segs.push(`V ${fmt(yLip)}`)
  } else {
    segs.push(`M ${fmt(w)} ${fmt(yTop)}`, `L ${fmt(w - slant)} ${fmt(yMain)}`, `H ${fmt(lipW + chamfer)}`)
    if (lip > 0) segs.push(`L ${fmt(lipW)} ${fmt(yLip)}`, `H 0`)
    segs.push(`V ${fmt(yTop)}`)
  }
  const strokePath = segs.join(' ')
  // 填充与描边严格共线；顶边贴屏闭合到 y = 0，贴屏侧切口不描边。
  const fillPath = mirror
    ? `M 0 0 L ${fmt(slant)} 0 ${segs.join(' ')} V 0 Z`
    : `M 0 0 H ${fmt(w)} L ${fmt(w)} ${fmt(yTop)} ${segs.slice(1).join(' ')} Z`
  const hemX1 = mirror ? slant + 6 : 6
  const hemX2 = mirror ? w - lipW - chamfer - 4 : w - slant - 6
  return {
    fillPath,
    strokePath,
    hemPath: !line && hemX2 > hemX1 ? `M ${fmt(hemX1)} ${fmt(yMain - 0.8)} H ${fmt(hemX2)}` : '',
    metrics: { earLeft: 0, earRight: 0, earHeight: 0, bottomCorner: 2, bodyWidth: Math.max(2, w - slant) }
  }
}
// [theme:racing] end

export type NotchVariant =
  | 'standard'
  | 'telemetry'
  | 'mecha'
  | 'pixel'
  | 'blueprint'
  | 'neon'
  | 'liquid-glass'
  // [theme:letterpress] begin
  | 'letterpress'
  // [theme:letterpress] end
  // [theme:clay] begin
  | 'clay'
  // [theme:clay] end
  // [theme:cassette] begin
  | 'cassette'
  // [theme:cassette] end
  // [theme:bamboo] begin
  | 'bamboo'
  // [theme:bamboo] end
  // [theme:racing] begin
  | 'racing'
  // [theme:racing] end
export type NotchAnchor = 'left' | 'center' | 'right'

/** 默认耳翼三次贝塞尔张力系数（接近四分之一圆弧曲线的平滑比例） */
export const DEFAULT_EAR_TENSION = 0.55
/** 耳翼张力最小钳位值，避免退化为尖折线 */
export const MIN_EAR_TENSION = 0.2
/** 耳翼张力最大钳位值，防止控制臂过长导致肩部突兀折返 */
export const MAX_EAR_TENSION = 0.92

export interface FluidEarCubic {
  /** 起点 [x, y] */
  p0: [number, number]
  /** 第一控制点 [x, y] */
  p1: [number, number]
  /** 第二控制点 [x, y] */
  p2: [number, number]
  /** 终点 [x, y] */
  p3: [number, number]
}

export interface FluidEarBeziersResult {
  /** 钳位归一化后的张力系数 */
  tension: number
  /** 起点水平控制臂比例 */
  tensionX: number
  /** 终点垂直控制臂比例 */
  tensionY: number
  /** 左贴顶流体耳翼三次贝塞尔（靠左停靠 earL = 0 时为 null） */
  left: FluidEarCubic | null
  /** 右贴顶流体耳翼三次贝塞尔（靠右停靠 earR = 0 时为 null） */
  right: FluidEarCubic | null
}

export interface NotchEarMetrics {
  /** 左融合肩宽（靠左贴屏边时为 0） */
  earLeft: number
  /** 右融合肩宽（靠右贴屏边时为 0） */
  earRight: number
  /** 肩部垂直过渡高度（用于 Win32 HRGN 顶带与 GlassLight 顶部渐隐避让） */
  earHeight: number
  /** 底部圆角 / 倒角 / 像素阶梯角尺寸 */
  bottomCorner: number
}

export interface NotchMetrics extends NotchEarMetrics {
  /** 去除左右肩部后的主体有效内容宽度 */
  bodyWidth: number
}

export interface NotchPathParams {
  /** 外壳总宽（含左右融合肩部 earLeft + bodyWidth + earRight） */
  width: number
  /** 外壳总高 */
  height: number
  /** 主题轮廓变体 */
  variant: NotchVariant
  /** 停靠位置（决定左右肩部是否贴屏平直） */
  anchor: NotchAnchor
  /** 展开进度 0..1（用于圆角/倒角随高度平滑过渡） */
  expandRatio?: number
  /** 全屏避让细线态 */
  line?: boolean
  /** 外描边中心线内缩像素（默认按主题描边宽的一半计算） */
  strokeInset?: number
  /** 圆弧族流体耳翼三次贝塞尔张力系数（默认 0.55，有效范围 [0.2, 0.92]） */
  earTension?: number
}

export interface NotchPathResult {
  /** 闭合单路径：贴紧 y = 0 用于底色与图纸网格填充 */
  fillPath: string
  /** 连续外描边单路径：与 fillPath 完全共线，顶边与贴屏边无描边 */
  strokePath: string
  /** 底部微光高光线（圆弧与重工主题复用） */
  hemPath: string
  /** 几何度量 */
  metrics: NotchMetrics
}

export function normalizeNotchAnchor(value: string | null | undefined): NotchAnchor {
  if (value === 'left' || value === 'right') return value
  return 'center'
}

/**
 * 归一化流体耳翼张力系数，非有限数值回落默认 0.55，并严格钳位在 [0.2, 0.92]。
 */
export function normalizeEarTension(tension?: number): number {
  if (typeof tension !== 'number' || !Number.isFinite(tension)) {
    return DEFAULT_EAR_TENSION
  }
  return Math.max(MIN_EAR_TENSION, Math.min(MAX_EAR_TENSION, tension))
}

/**
 * 计算圆弧族左右贴顶流体耳翼的 G1 切线连续三次贝塞尔控制点：
 * - 左耳翼起点 (0, yTop) 切线严格水平向右，终点 (earL, yTop + earHLeft) 切线严格垂直向下；
 * - 右耳翼由 (width - earR, yTop + earHRight) 垂直向上过渡至 (width, yTop) 水平向右，与左耳翼严格镜像对称；
 * - 全部控制点均落在各自耳翼局部包络矩形内，由凸包性质保证采样点永不突破 Win32 HRGN 外包络。
 */
export function computeFluidEarBeziers(
  width: number,
  earL: number,
  earR: number,
  earHLeft: number,
  earHRight: number,
  yTop: number,
  tension = DEFAULT_EAR_TENSION
): FluidEarBeziersResult {
  const safeW = Math.max(0, Number.isFinite(width) ? width : 0)
  const safeEarL = Math.max(0, Math.min(safeW, Number.isFinite(earL) ? earL : 0))
  const safeEarR = Math.max(0, Math.min(safeW - safeEarL, Number.isFinite(earR) ? earR : 0))
  const safeHLeft = Math.max(0, Number.isFinite(earHLeft) ? earHLeft : 0)
  const safeHRight = Math.max(0, Number.isFinite(earHRight) ? earHRight : 0)
  const safeYTop = Math.max(0, Number.isFinite(yTop) ? yTop : 0)

  const t = normalizeEarTension(tension)
  const tensionX = t
  const tensionY = t

  const left: FluidEarCubic | null = safeEarL > 0 && safeHLeft > 0
    ? {
        p0: [0, safeYTop],
        p1: [safeEarL * tensionX, safeYTop],
        p2: [safeEarL, safeYTop + safeHLeft * (1 - tensionY)],
        p3: [safeEarL, safeYTop + safeHLeft]
      }
    : null

  const rightWallX = safeW - safeEarR
  const right: FluidEarCubic | null = safeEarR > 0 && safeHRight > 0
    ? {
        p0: [rightWallX, safeYTop + safeHRight],
        p1: [rightWallX, safeYTop + safeHRight * (1 - tensionY)],
        p2: [safeW - safeEarR * tensionX, safeYTop],
        p3: [safeW, safeYTop]
      }
    : null

  return {
    tension: t,
    tensionX,
    tensionY,
    left,
    right
  }
}

function fmt(n: number): string {
  const clean = Math.abs(n) < 1e-6 ? 0 : n
  const rounded = Math.round(clean * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')
}

function defaultStrokeInset(variant: NotchVariant): number {
  if (variant === 'pixel') return 1
  if (variant === 'neon') return 0.9
  if (variant === 'blueprint') return 0.75
  if (variant === 'mecha') return 0.7
  // [theme:letterpress] begin
  if (variant === 'letterpress') return 0.5
  // [theme:letterpress] end
  // [theme:clay] begin
  if (variant === 'clay') return 0.5
  // [theme:clay] end
  // [theme:cassette] begin
  if (variant === 'cassette') return 0.6
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (variant === 'bamboo') return 0.5
  // [theme:bamboo] end
  // [theme:racing] begin
  if (variant === 'racing') return 0.5
  // [theme:racing] end
  return 0.5
}

/**
 * 依据当前高度、主题与停靠边计算贴顶形态的肩部与底角几何尺寸。
 * 供 IslandEntry 在确定外壳总宽（bodyWidth + earLeft + earRight）与内容内边距时前置调用。
 */
export function computeNotchEarMetrics(
  height: number,
  variant: NotchVariant,
  anchor: NotchAnchor,
  expandRatio = 0,
  line = false
): NotchEarMetrics {
  const safeAnchor = normalizeNotchAnchor(anchor)
  const t = Math.max(0, Math.min(1, Number.isFinite(expandRatio) ? expandRatio : 0))
  const h = Math.max(4, Number.isFinite(height) ? height : 32)
  const s = defaultStrokeInset(variant)

  if (variant === 'pixel') {
    const intH = Math.max(6, Math.round(h))
    const step = line ? 2 : 3
    const usable = Math.max(2, intH - 2)
    const maxSteps = Math.max(1, Math.floor((usable * 0.44) / step))
    const topSteps = Math.min(line ? 1 : t > 0.45 ? 4 : 3, maxSteps)
    const botSteps = Math.min(line ? 1 : 2, maxSteps)
    const ear = topSteps * step
    const bot = botSteps * step
    return {
      earLeft: safeAnchor === 'left' ? 0 : ear,
      earRight: safeAnchor === 'right' ? 0 : ear,
      earHeight: ear,
      bottomCorner: bot
    }
  }

  const usableH = Math.max(1, h - 2 * s)
  let ear: number
  let bot: number

  if (variant === 'mecha') {
    ear = Math.min(line ? 3 : 10 + 4 * t, usableH * 0.44)
    bot = Math.min(line ? 2 : 8 + 5 * t, usableH * 0.46)
  } else if (variant === 'blueprint') {
    ear = Math.min(line ? 3 : 10 + 4 * t, usableH * 0.44)
    bot = Math.min(line ? 2 : 6 + 4 * t, usableH * 0.44)
  } else if (variant === 'telemetry') {
    ear = Math.min(line ? 3 : 10 + 4 * t, usableH * 0.42)
    bot = Math.min(line ? 3 : 11 + 3 * t, usableH * 0.46)
  } else if (variant === 'neon') {
    ear = Math.min(line ? 3 : 12 + 4 * t, usableH * 0.44)
    bot = Math.min(line ? 3 : 15 + 4 * t, usableH * 0.48)
  } else {
    // standard（深色 / 浅色）：G1 切线连续 S 曲线，严格满足 rTop <= H*0.48 与 rBot <= H*0.48
    ear = Math.min(line ? 3 : 12 + 4 * t, usableH * 0.44)
    bot = Math.min(line ? 3 : 14 + 4 * t, usableH * 0.48)
  }

  // 第 0 步底座：5 套新主题尚未拥有独立剪影，贴顶几何先沿用 standard（圆弧族）。
  // 第 1 步各主题 worker 只改自己标记块内的 ear / bot 公式，不要动上方既有分支。
  // [theme:letterpress] begin
  // 活字铅印：圆弧族耳翼（tension 0.56→0.64 由 resolveAutoEarTension 统一给出），底角收紧到 3px，
  // 与悬浮态 3px 小圆角保持同一语言；撕边在 buildLetterpressNotchPath 里叠在底边。
  if (variant === 'letterpress') {
    ear = Math.min(line ? 3 : 12 + 4 * t, usableH * 0.44)
    bot = Math.min(line ? 3 : 3, usableH * 0.48)
  }
  // [theme:letterpress] end
  // [theme:clay] begin
  // 陶土手作：厚耳（耳宽 16 / 高 10）+ 主体底角 14，按 usableH 比例钳位；细线态退化为 3px 泥条。
  if (variant === 'clay') {
    const clayEar = line ? 3 : Math.min(CLAY_EAR_WIDTH, usableH * 0.46)
    const clayBot = line ? 1.5 : Math.min(CLAY_BOTTOM_CORNER, usableH * 0.44)
    return {
      earLeft: safeAnchor === 'left' ? 0 : Math.round(clayEar * 100) / 100,
      earRight: safeAnchor === 'right' ? 0 : Math.round(clayEar * 100) / 100,
      earHeight: Math.round((line ? 1.5 : Math.min(CLAY_EAR_HEIGHT, usableH * 0.4)) * 100) / 100,
      bottomCorner: Math.round(clayBot * 100) / 100
    }
  }
  // [theme:clay] end
  // [theme:cassette] begin
  // 带轴耳半径 6px（细线态为 0），贴顶主体底角 4px。
  if (variant === 'cassette') {
    ear = line ? 0 : CASSETTE_EAR_RADIUS
    bot = line ? 0 : CASSETTE_BODY_RADIUS
  }
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (variant === 'bamboo') {
    // 竹简：无耳翼；底角是贴顶形态的 2px「简端」斜切（细线态同为 2px）。
    return {
      earLeft: 0,
      earRight: 0,
      earHeight: 0,
      bottomCorner: Math.min(BAMBOO_END_CHAMFER, usableH)
    }
  }
  // [theme:bamboo] end
  // [theme:racing] begin
  // 疾速赛车：前倾平行四边形无融合耳翼（ear = 0），底部只有 2px 硬角；斜边向内收，不影响 HRGN 外包矩形。
  if (variant === 'racing') {
    ear = 0
    bot = 2
  }
  // [theme:racing] end

  return {
    earLeft: safeAnchor === 'left' ? 0 : Math.round(ear * 100) / 100,
    earRight: safeAnchor === 'right' ? 0 : Math.round(ear * 100) / 100,
    earHeight: Math.round(ear * 100) / 100,
    bottomCorner: Math.round(bot * 100) / 100
  }
}

/**
 * 构建单条数学连续 SVG 贴顶轮廓（填充与描边严格共线，0px 接缝）。
 */
export function buildNotchPath(params: NotchPathParams): NotchPathResult {
  const anchor = normalizeNotchAnchor(params.anchor)
  const variant = params.variant
  const line = Boolean(params.line)
  const expandRatio = Math.max(0, Math.min(1, Number.isFinite(params.expandRatio ?? 0) ? (params.expandRatio ?? 0) : 0))
  const s = Math.max(0.25, params.strokeInset ?? defaultStrokeInset(variant))

  const rawW = Math.max(8, Number.isFinite(params.width) ? params.width : 140)
  const rawH = Math.max(4, Number.isFinite(params.height) ? params.height : 32)
  const base = computeNotchEarMetrics(rawH, variant, anchor, expandRatio, line)

  if (variant === 'pixel') {
    return buildPixelNotchPath(Math.round(rawW), Math.round(rawH), anchor, line, expandRatio)
  }

  // 第 0 步底座：5 套新主题的轮廓生成分支留空，暂落到下方圆弧族（与 standard 同逻辑）。
  // 第 1 步各主题 worker 在自己的标记块内 `return buildXxxContour(...)` 即可接管。
  // [theme:letterpress] begin
  if (variant === 'letterpress') {
    return buildLetterpressNotchPath(rawW, rawH, anchor, line, expandRatio, base, s, params.earTension)
  }
  // [theme:letterpress] end
  // [theme:clay] begin
  if (variant === 'clay') {
    return buildClayNotchContourInline(rawW, rawH, anchor, line, expandRatio, s, base.earLeft, base.earRight)
  }
  // [theme:clay] end
  // [theme:cassette] begin
  if (variant === 'cassette') {
    const cas = buildCassetteContour({
      width: rawW,
      height: rawH,
      expandRatio,
      anchor,
      line,
      docked: true,
      strokeInset: s
    })
    return {
      fillPath: cas.fillPath,
      strokePath: cas.strokePath,
      hemPath: cas.hemPath,
      metrics: {
        earLeft: cas.earLeft,
        earRight: cas.earRight,
        earHeight: cas.earHeight,
        bottomCorner: cas.bottomCorner,
        bodyWidth: cas.bodyWidth
      }
    }
  }
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (variant === 'bamboo') {
    return buildBambooContour({
      width: rawW,
      height: rawH,
      anchor,
      floating: false,
      line,
      inset: s
    })
  }
  // [theme:bamboo] end
  // [theme:racing] begin
  if (variant === 'racing') {
    return buildRacingContour(rawW, rawH, anchor, expandRatio, line, s)
  }
  // [theme:racing] end

  const w = rawW
  const h = rawH
  let earL = base.earLeft
  let earR = base.earRight
  let botL = anchor === 'left' ? 0 : base.bottomCorner
  let botR = anchor === 'right' ? 0 : base.bottomCorner

  // 水平安全防越界缩放，确保极窄画布下也不会出现负段宽或路径自交。
  const maxSpan = Math.max(2, w - 4)
  const needed = earL + earR + botL + botR
  if (needed > maxSpan) {
    const ratio = maxSpan / needed
    earL *= ratio
    earR *= ratio
    botL *= ratio
    botR *= ratio
  }

  const yTop = s
  const yBot = Math.max(yTop + 1, h - s)
  const usableH = yBot - yTop
  const earHLeft = Math.min(earL, usableH * 0.48)
  const earHRight = Math.min(earR, usableH * 0.48)
  const botHLeft = Math.min(botL, usableH * 0.48)
  const botHRight = Math.min(botR, usableH * 0.48)
  const earHeight = Math.max(earHLeft, earHRight)
  const bottomCorner = Math.max(botHLeft, botHRight)

  const leftWallX = earL
  const rightWallX = w - earR
  const bodyWidth = Math.max(2, rightWallX - leftWallX)

  if (variant === 'mecha' || variant === 'blueprint') {
    // 45° 外斜肩 + 竖直侧壁 + 底部 45° 倒角，单条连续折线一笔画完。
    const segs: string[] = []
    if (anchor === 'left') {
      segs.push(`M 0 ${fmt(yBot)}`)
    } else {
      segs.push(
        `M 0 ${fmt(yTop)}`,
        `L ${fmt(leftWallX)} ${fmt(yTop + earHLeft)}`,
        `V ${fmt(yBot - botHLeft)}`,
        `L ${fmt(leftWallX + botL)} ${fmt(yBot)}`
      )
    }
    segs.push(`H ${fmt(rightWallX - botR)}`)
    if (anchor !== 'right') {
      segs.push(
        `L ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
        `V ${fmt(yTop + earHRight)}`,
        `L ${fmt(w)} ${fmt(yTop)}`
      )
    }
    const strokePath = segs.join(' ')

    const fillSegs: string[] = []
    if (anchor === 'left') {
      fillSegs.push(
        'M 0 0',
        `V ${fmt(yBot)}`,
        `H ${fmt(rightWallX - botR)}`,
        `L ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
        `V ${fmt(yTop + earHRight)}`,
        `L ${fmt(w)} ${fmt(yTop)}`,
        `L ${fmt(w)} 0`,
        'Z'
      )
    } else if (anchor === 'right') {
      fillSegs.push(
        'M 0 0',
        `L 0 ${fmt(yTop)}`,
        `L ${fmt(leftWallX)} ${fmt(yTop + earHLeft)}`,
        `V ${fmt(yBot - botHLeft)}`,
        `L ${fmt(leftWallX + botL)} ${fmt(yBot)}`,
        `H ${fmt(w)}`,
        'V 0',
        'Z'
      )
    } else {
      fillSegs.push(
        'M 0 0',
        `L 0 ${fmt(yTop)}`,
        `L ${fmt(leftWallX)} ${fmt(yTop + earHLeft)}`,
        `V ${fmt(yBot - botHLeft)}`,
        `L ${fmt(leftWallX + botL)} ${fmt(yBot)}`,
        `H ${fmt(rightWallX - botR)}`,
        `L ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
        `V ${fmt(yTop + earHRight)}`,
        `L ${fmt(w)} ${fmt(yTop)}`,
        `L ${fmt(w)} 0`,
        'Z'
      )
    }

    const hemX1 = leftWallX + botL + 6
    const hemX2 = Math.max(hemX1, rightWallX - botR - 6)
    const hemPath = variant === 'mecha' && !line && hemX2 > hemX1
      ? `M ${fmt(hemX1)} ${fmt(yBot - 0.8)} H ${fmt(hemX2)}`
      : ''

    return {
      fillPath: fillSegs.join(' '),
      strokePath,
      hemPath,
      metrics: { earLeft: earL, earRight: earR, earHeight, bottomCorner, bodyWidth }
    }
  }

  // 圆弧族（standard / telemetry / neon / liquid-glass）：
  // 左右贴顶耳翼采用 G1 切线连续三次贝塞尔曲线（C 指令），随 earTension 与 expandRatio 平滑调节曲率：
  // 起点切线严格水平向右，与竖直侧壁汇合点切线严格垂直向下，零台阶零接缝且绝不突破 HRGN 外包络。
  const baseTension = normalizeEarTension(params.earTension)
  const effectiveTension = params.earTension !== undefined
    ? normalizeEarTension(line ? baseTension - 0.04 : baseTension + expandRatio * 0.04)
    : normalizeEarTension(line ? 0.48 : baseTension + expandRatio * 0.08)
  const earBeziers = computeFluidEarBeziers(w, earL, earR, earHLeft, earHRight, yTop, effectiveTension)
  const leftEarCmd = earBeziers.left
    ? `C ${fmt(earBeziers.left.p1[0])} ${fmt(earBeziers.left.p1[1])} ${fmt(earBeziers.left.p2[0])} ${fmt(earBeziers.left.p2[1])} ${fmt(earBeziers.left.p3[0])} ${fmt(earBeziers.left.p3[1])}`
    : `L ${fmt(leftWallX)} ${fmt(yTop + earHLeft)}`
  const rightEarCmd = earBeziers.right
    ? `C ${fmt(earBeziers.right.p1[0])} ${fmt(earBeziers.right.p1[1])} ${fmt(earBeziers.right.p2[0])} ${fmt(earBeziers.right.p2[1])} ${fmt(earBeziers.right.p3[0])} ${fmt(earBeziers.right.p3[1])}`
    : `L ${fmt(w)} ${fmt(yTop)}`

  const segs: string[] = []
  if (anchor === 'left') {
    segs.push(`M 0 ${fmt(yBot)}`)
  } else {
    segs.push(
      `M 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(leftWallX + botL)} ${fmt(yBot)}`
    )
  }
  segs.push(`H ${fmt(rightWallX - botR)}`)
  if (anchor !== 'right') {
    segs.push(
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd
    )
  }
  const strokePath = segs.join(' ')

  const fillSegs: string[] = []
  if (anchor === 'left') {
    fillSegs.push(
      'M 0 0',
      `V ${fmt(yBot)}`,
      `H ${fmt(rightWallX - botR)}`,
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd,
      `L ${fmt(w)} 0`,
      'Z'
    )
  } else if (anchor === 'right') {
    fillSegs.push(
      'M 0 0',
      `L 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(leftWallX + botL)} ${fmt(yBot)}`,
      `H ${fmt(w)}`,
      'V 0',
      'Z'
    )
  } else {
    fillSegs.push(
      'M 0 0',
      `L 0 ${fmt(yTop)}`,
      leftEarCmd,
      `V ${fmt(yBot - botHLeft)}`,
      `A ${fmt(botL)} ${fmt(botHLeft)} 0 0 0 ${fmt(leftWallX + botL)} ${fmt(yBot)}`,
      `H ${fmt(rightWallX - botR)}`,
      `A ${fmt(botR)} ${fmt(botHRight)} 0 0 0 ${fmt(rightWallX)} ${fmt(yBot - botHRight)}`,
      `V ${fmt(yTop + earHRight)}`,
      rightEarCmd,
      `L ${fmt(w)} 0`,
      'Z'
    )
  }

  const hemStart = Math.max(leftWallX + botL, leftWallX + bodyWidth * 0.14)
  const hemEnd = Math.min(rightWallX - botR, leftWallX + bodyWidth * 0.86)
  const hemPath = !line && variant !== 'neon' && hemEnd > hemStart
    ? `M ${fmt(hemStart)} ${fmt(yBot - 0.35)} H ${fmt(hemEnd)}`
    : ''

  return {
    fillPath: fillSegs.join(' '),
    strokePath,
    hemPath,
    metrics: { earLeft: earL, earRight: earR, earHeight, bottomCorner, bodyWidth }
  }
}

/**
 * 统一计算贴顶流体耳翼张力（LiquidSkin、LiquidGlassBackdrop 与 CapsuleOrbitTrack 同源共用），
 * 消除三者之间 0.5~1.5px 的耳翼弧度微差：收起稳态 0.56，展开/运动态拉升至 0.64，细线态收敛至 0.48。
 */
export function resolveAutoEarTension(params: {
  line?: boolean
  expanded?: boolean
  moving?: boolean
  expandRatio: number
}): number {
  if (params.line) return 0.48
  if (params.moving || params.expanded) return 0.64
  const ratio = Number.isFinite(params.expandRatio) ? Math.max(0, Math.min(1, params.expandRatio)) : 0
  return 0.56 + (0.64 - 0.56) * ratio
}

/** 像素掌机（pixel）全整数 8-bit 阶梯卡带肩 + 底部像素阶梯角单路径生成。 */
function buildPixelNotchPath(
  w: number,
  h: number,
  anchor: NotchAnchor,
  line: boolean,
  expandRatio: number
): NotchPathResult {
  const intW = Math.max(12, Math.round(w))
  const intH = Math.max(6, Math.round(h))
  const step = line ? 2 : 3
  const yTop = 1
  const yBot = intH - 1
  const usable = Math.max(2, yBot - yTop)
  const maxSteps = Math.max(1, Math.floor((usable * 0.44) / step))
  let topSteps = Math.min(line ? 1 : expandRatio > 0.45 ? 4 : 3, maxSteps)
  let botSteps = Math.min(line ? 1 : 2, maxSteps)

  // 水平方向保证阶梯宽度总和不越界，始终保留主体整数宽。
  const leftSides = anchor === 'left' ? 0 : 1
  const rightSides = anchor === 'right' ? 0 : 1
  const sideFactor = leftSides + rightSides
  while (sideFactor * (topSteps + botSteps) * step > intW - 6 && (topSteps > 1 || botSteps > 1)) {
    if (topSteps >= botSteps && topSteps > 1) topSteps--
    else if (botSteps > 1) botSteps--
    else break
  }

  const earL = anchor === 'left' ? 0 : topSteps * step
  const earR = anchor === 'right' ? 0 : topSteps * step
  const botL = anchor === 'left' ? 0 : botSteps * step
  const botR = anchor === 'right' ? 0 : botSteps * step
  const leftWallX = earL
  const rightWallX = intW - earR
  const bodyWidth = Math.max(2, rightWallX - leftWallX)

  const contour: string[] = []
  if (anchor === 'left') {
    contour.push(`M 0 ${yBot}`)
  } else {
    contour.push(`M 0 ${yTop}`)
    // 左上 8-bit 阶梯卡带肩（全整数像素坐标）
    for (let k = 1; k <= topSteps; k++) {
      contour.push(`H ${k * step}`, `V ${yTop + k * step}`)
    }
    // 左侧竖壁
    contour.push(`V ${yBot - botL}`)
    // 左下像素阶梯角
    for (let k = 1; k <= botSteps; k++) {
      contour.push(`H ${leftWallX + k * step}`, `V ${yBot - botL + k * step}`)
    }
  }

  // 底边
  contour.push(`H ${rightWallX - botR}`)

  if (anchor !== 'right') {
    // 右下像素阶梯角（与左下严格镜像对称）
    for (let k = botSteps - 1; k >= 0; k--) {
      contour.push(`V ${yBot - botR + k * step}`, `H ${rightWallX - k * step}`)
    }
    // 右侧竖壁
    contour.push(`V ${yTop + earR}`)
    // 右上 8-bit 阶梯卡带肩（与左上严格镜像对称）
    for (let k = topSteps - 1; k >= 0; k--) {
      contour.push(`V ${yTop + k * step}`, `H ${intW - k * step}`)
    }
  }

  const strokePath = contour.join(' ')
  let fillPath: string
  if (anchor === 'left') {
    fillPath = `M 0 0 V ${yBot} ${contour.slice(1).join(' ')} L ${intW} 0 Z`
  } else if (anchor === 'right') {
    fillPath = `M 0 0 L 0 ${yTop} ${contour.slice(1).join(' ')} V 0 Z`
  } else {
    fillPath = `M 0 0 L 0 ${yTop} ${contour.slice(1).join(' ')} L ${intW} 0 Z`
  }

  const hemX1 = leftWallX + botL
  const hemX2 = Math.max(hemX1, rightWallX - botR)
  const hemPath = !line && hemX2 > hemX1 ? `M ${hemX1} ${yBot - 2} H ${hemX2}` : ''

  return {
    fillPath,
    strokePath,
    hemPath,
    metrics: {
      earLeft: earL,
      earRight: earR,
      earHeight: Math.max(earL, earR),
      bottomCorner: Math.max(botL, botR),
      bodyWidth
    }
  }
}
