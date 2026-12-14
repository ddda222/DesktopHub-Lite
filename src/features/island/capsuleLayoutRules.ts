/**
 * 灵动岛胶囊三态宽度阶梯、顶部状态文案约束与紧凑徽标宽度估算纯函数模块。
 *
 * 抽离为无框架依赖的纯函数，供 useIslandLayout / useIslandGeometry 与 scripts/verify-state.mjs 共用与单测覆盖。
 */
import type { IslandVariant } from './motion/LiquidSkin.vue'

export interface CapsuleBadgeMeasureLike {
  text: string
  compactIndicator?: boolean
  count?: number
  peripheral?: unknown
}

export interface TransientCapsuleFloorInput {
  variant: IslandVariant
  scale: number
  /** 当前展开态主体内宽（expandedWidth - 24） */
  expandedInnerWidth: number
  /** 最近一次常态收起/遥测胶囊宽度（用于瞬态切换时维持比例连续，防止骤缩） */
  restingWidth: number
  /** 当前瞬态状态类型 */
  kind: 'quick-ocr' | 'feedback' | 'working' | 'pulse' | 'question'
}

const TRANSIENT_MIN_WIDTH: Record<IslandVariant, number> = {
  standard: 312,
  telemetry: 328,
  mecha: 352,
  pixel: 360,
  blueprint: 356,
  neon: 356
}

/**
 * 展开态顶栏（原抓手区域）严禁显示任何瞬态或常驻状态文案（如「选择文件中」「正在暂存」等）。
 * 状态反馈在展开态统一内联于模块内部或底部轻量提示条，收起态才在胶囊中展示。
 */
export function shouldHideCapsuleTopText(expanded: boolean): boolean {
  return expanded
}

/**
 * 计算瞬态胶囊（已截屏、操作反馈、工作态、通知脉冲、待答提示）的宽度下限：
 * - 既保证自身文案与动作按钮拥有从容留白（不出现窄胶囊配大字号按钮的局促感）；
 * - 又在从较宽遥测胶囊切入瞬态提示时锚定约 86% 常态宽度，消除「宽遥测 → 骤缩窄条 → 宽展开」的三态割裂感；
 * - 严格不超过展开态内宽上限，维持「收起态 ≤ 瞬态提示 ≤ 展开态」的平滑阶梯秩序。
 */
export function computeTransientCapsuleFloor(input: TransientCapsuleFloorInput): number {
  const safeScale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1
  const variantMin = Math.round(TRANSIENT_MIN_WIDTH[input.variant] * safeScale)
  const cap = Math.max(240, Math.round(input.expandedInnerWidth))
  const resting = Number.isFinite(input.restingWidth) && input.restingWidth > 0 ? input.restingWidth : 0
  // quick-ocr 与 feedback 切换最频繁，适当提高锚定比例以保持视觉稳态。
  const anchorRatio = input.kind === 'quick-ocr' || input.kind === 'feedback' ? 0.88 : 0.82
  const anchored = resting > 0 ? Math.round(resting * anchorRatio) : 0
  const floor = Math.max(variantMin, anchored)
  return Math.min(cap, floor)
}

/**
 * 估算收起态胶囊右侧单个微徽标占用宽度（px）：
 * - 紧凑图标指示器（如 Orca 工作中呼吸图标）严格控制极简尺寸（26px / 带多任务计数 38px），不撑胖收起胶囊；
 * - 常规文字徽标按中英文字符宽度与左右留白估算，防止 8 套主题下右侧裁切。
 */
export function estimateCapsuleBadgeWidth(badge: CapsuleBadgeMeasureLike): number {
  if (badge.compactIndicator) {
    const count = badge.count ?? 0
    if (count > 1) {
      const digits = String(count > 99 ? '99+' : count).length
      return 28 + digits * 7
    }
    return 26
  }
  let textPx = 0
  for (const ch of badge.text) textPx += ch.charCodeAt(0) > 127 ? 11.5 : 6.8
  // 单行横向外设微电槽额外包含 12px 水平微能量条，预留充足宽度防右侧裁切
  return Math.ceil(textPx + (badge.peripheral ? 44 : 34))
}
