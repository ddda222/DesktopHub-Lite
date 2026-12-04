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
// [theme:letterpress] end

// [theme:clay] begin
// [theme:clay] end

// [theme:cassette] begin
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
  // [theme:letterpress] end
  // [theme:clay] begin
  // [theme:clay] end
  // [theme:cassette] begin
  // [theme:cassette] end
  // [theme:bamboo] begin
  if (variant === 'bamboo') {
    // 竹简：无耳翼；底角是贴顶形态的卷轴圆头（细线态退化为 2px）。
    return {
      earLeft: 0,
      earRight: 0,
      earHeight: 0,
      bottomCorner: Math.min(line ? 2 : BAMBOO_SCROLL_MAX_RADIUS, usableH)
    }
  }
  // [theme:bamboo] end
  // [theme:racing] begin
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
  // [theme:letterpress] end
  // [theme:clay] begin
  // [theme:clay] end
  // [theme:cassette] begin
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
