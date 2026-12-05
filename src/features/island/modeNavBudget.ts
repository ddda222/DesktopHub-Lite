/**
 * 顶栏工具区与 .mode-nav 导航的确定性宽度预算公式（Round 13 Deliverable 2 / Layer 2）。
 * 用纯算术替换此前的启发式布尔值（toolbarSignalCount>=2 || expandedWidth<480 等），
 * 显式计算可用宽度预算（toolbarBudget）与导航展开所需宽度（navExpandedNeed），
 * 按阶梯顺序降级，确保 6 枚导航按钮与最右侧窗口控制按钮永不溢出或被裁切。
 * 刻意不使用 ResizeObserver 驱动的回流——所有输入均来自既有响应式计算属性，纯同步求值。
 */

export type ModeNavVariant = 'standard' | 'telemetry' | 'mecha' | 'pixel' | 'blueprint' | 'neon'

export interface ModeNavBudgetInput {
  /** 顶栏展开态外壳总宽（px），来自 expandedWidth computed。 */
  expandedWidth: number
  /** 是否为 split（母舰+悬浮卡片）外壳形态。 */
  isSplit: boolean
  /** 当前内容内边距（px）：narrow 态 14，否则 18。 */
  gutter: number
  /** 当前可见状态信号胶囊数（打包/待答/Orca/邮件），0-4。 */
  toolbarSignalCount: number
  /** 打包信号胶囊当前是否携带较长文案（运行中文件名+计时），需要额外宽度预留。 */
  hasLongPackSignal: boolean
  /** 是否显示翻译页专属「独立翻译窗口」圆形按钮（+1 枚 30px 控件）。 */
  showTranslateWindowButton: boolean
  /** 当前选中 section 的完整中文标签文本（用于估算展开态标签宽度）。 */
  selectedSectionLabel: string
  /** 当前外壳主题变体。 */
  variant: ModeNavVariant
}

export interface ModeNavBudgetResult {
  /** 状态信号组是否收敛为紧凑角标钮模式。 */
  compactToolbarSignals: boolean
  /** .mode-nav 是否收起展开文字（仅图标）。 */
  compactModeNavLabels: boolean
  /** 是否进入极窄态紧打包（隐藏分隔线、按钮进一步收窄至 26px）。 */
  isTightPack: boolean
  /** 本次计算得到的可用宽度预算（调试/测试用）。 */
  toolbarBudget: number
  /** 本次计算得到的导航展开态所需宽度（调试/测试用）。 */
  navExpandedNeed: number
}

/** 估算文本视觉宽度（px）：CJK 字符按 13px，其余（含数字/拉丁字母）按 7px 粗略计。 */
function estimateTextWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    width += ch.charCodeAt(0) > 127 ? 13 : 7
  }
  return width
}

// ---- Layer 1 收紧后的固定几何常量（与 IslandEntry.vue 对应 CSS 规则一致，修改任一侧务必同步） ----
const NAV_PADDING_X2 = 6 // .mode-nav 自身 padding: 3px 左右合计
const NAV_BUTTON_GAP = 2 // .mode-nav 内按钮间 gap
const NAV_UNSELECTED_MIN_WIDTH = 30 // 未选中按钮 min-width（Layer 1：32→30）
const NAV_SELECTED_PADDING_X2 = 16 // 选中按钮 padding: 0 8px 左右合计（Layer 1：0 10px→0 8px）
const NAV_SELECTED_GAP = 4 // 选中按钮 icon 与 label 间 gap（Layer 1：5→4）
const NAV_ICON_WIDTH = 19 // Icon :size="19"
const NAV_SECTION_COUNT = 6
const PIXEL_VARIANT_EXTRA = 14 // variant-pixel 额外视觉余量（粗边框+像素步进轮廓）

const DIVIDER_WIDTH = 3 // .tool-divider 1px 本体 + 左右各 1px 视觉余量
const CONTROL_SIZE = 30 // .round-action 收紧后尺寸（Layer 1：32→30）
const CONTROL_GAP = 4 // .tools 内 gap（Layer 1：6→4）
const SIGNAL_PILL_COMPACT_SIZE = 25 // .is-compact .signal-pill 收紧角标尺寸
const SIGNAL_GAP = 2 // .tool-group.is-signals.is-compact gap
const PACK_PILL_LONG_WIDTH = 70 // 打包信号携带文件名+倒计时时的角标钮估算宽度上限

const CONTROLS_GROUP_COUNT = 4 // 常驻 / 钉住 / 设置 / 收起

// ---- 极窄紧打包（.toolbar.is-tight-pack）固定几何常量（与 IslandEntry 对应 CSS 100% 一致） ----
const TIGHT_NAV_PADDING_X2 = 4 // .toolbar.is-tight-pack .mode-nav padding: 2px 左右合计
const TIGHT_NAV_GAP = 1 // .toolbar.is-tight-pack .mode-nav gap: 1px
const TIGHT_NAV_BTN = 22 // .toolbar.is-tight-pack .mode-nav button min-width: 22px
const TIGHT_TOOLS_GROUP_GAP = 2 // .toolbar.is-tight-pack .tools 组间 gap: 2px
const TIGHT_CONTROL_SIZE = 22 // .toolbar.is-tight-pack .round-action 22x22
const TIGHT_CONTROL_GAP = 1 // .toolbar.is-tight-pack .tool-group 组内 gap: 1px
const TIGHT_SIGNAL_SIZE = 20 // .toolbar.is-tight-pack 信号/打包纯彩点角标钮 20x20
const TIGHT_SIGNAL_GAP = 1 // .toolbar.is-tight-pack .tool-group.is-signals.is-compact gap: 1px

/** 导出关键几何常量，供测试在不重复硬编码数字的前提下独立复核「仅未选中按钮」与极窄紧打包几何。 */
export const MODE_NAV_BUDGET_CONSTANTS = {
  NAV_PADDING_X2,
  NAV_BUTTON_GAP,
  NAV_UNSELECTED_MIN_WIDTH,
  NAV_SELECTED_PADDING_X2,
  NAV_SELECTED_GAP,
  NAV_ICON_WIDTH,
  NAV_SECTION_COUNT,
  PIXEL_VARIANT_EXTRA,
  TIGHT_NAV_PADDING_X2,
  TIGHT_NAV_GAP,
  TIGHT_NAV_BTN,
  TIGHT_TOOLS_GROUP_GAP,
  TIGHT_CONTROL_SIZE,
  TIGHT_CONTROL_GAP,
  TIGHT_SIGNAL_SIZE,
  TIGHT_SIGNAL_GAP
}

/** 计算 .mode-nav 展开态（未进入紧凑图标模式）所需的总宽度。导出以便单元测试直接复用同一算术，而非在测试里重复实现一份容易与实现跑偏的副本。 */
export function computeNavExpandedNeed(selectedSectionLabel: string, variant: ModeNavVariant): number {
  const unselectedCount = NAV_SECTION_COUNT - 1
  const unselectedTotal = unselectedCount * NAV_UNSELECTED_MIN_WIDTH
  const selectedLabelWidth = estimateTextWidth(selectedSectionLabel)
  const selectedWidth = NAV_ICON_WIDTH + NAV_SELECTED_GAP + selectedLabelWidth + NAV_SELECTED_PADDING_X2
  const gapsTotal = (NAV_SECTION_COUNT - 1) * NAV_BUTTON_GAP
  const pixelExtra = variant === 'pixel' ? PIXEL_VARIANT_EXTRA : 0
  return unselectedTotal + selectedWidth + gapsTotal + NAV_PADDING_X2 + pixelExtra
}

/** 计算 .tools 区域（信号组 + 快捷动作组 + 窗口控制组）的实际占用宽度，signals 按已收敛的紧凑角标钮估算。导出供测试直接复用。 */
export function computeToolsWidth(input: ModeNavBudgetInput): number {
  const { toolbarSignalCount, hasLongPackSignal, showTranslateWindowButton } = input
  let width = 0

  if (toolbarSignalCount > 0) {
    const packCount = hasLongPackSignal ? 1 : 0
    const otherSignals = Math.max(0, toolbarSignalCount - packCount)
    if (packCount > 0) width += PACK_PILL_LONG_WIDTH
    width += otherSignals * SIGNAL_PILL_COMPACT_SIZE
    width += Math.max(0, toolbarSignalCount - 1) * SIGNAL_GAP
    width += DIVIDER_WIDTH
  }

  const actionsCount = 1 + (showTranslateWindowButton ? 1 : 0) // OCR 常驻 + 翻译页可选独立窗口
  width += actionsCount * CONTROL_SIZE + Math.max(0, actionsCount - 1) * CONTROL_GAP
  width += DIVIDER_WIDTH

  width += CONTROLS_GROUP_COUNT * CONTROL_SIZE + (CONTROLS_GROUP_COUNT - 1) * CONTROL_GAP

  return width
}

/**
 * 纯函数：给定展开宽度、形态、信号与选中态，确定性计算三级降级布尔值。
 * 阶梯：
 *  1) 预算不足或存在长文案打包信号 → 信号组收敛为紧凑角标钮；
 *  2) 扣除信号组后剩余预算 < 导航展开所需 + 4px 安全余量 → 导航收起展开文字（仅图标）；
 *  3) 3+ 信号同框且极窄 → 进入 is-tight-pack（隐藏分隔线、按钮进一步收窄）。
 */
export function computeModeNavBudget(input: ModeNavBudgetInput): ModeNavBudgetResult {
  const { expandedWidth, isSplit, gutter, toolbarSignalCount, hasLongPackSignal } = input

  const toolbarBudget = (expandedWidth - 24) - (isSplit ? 24 : 2 * gutter)
  const navExpandedNeed = computeNavExpandedNeed(input.selectedSectionLabel, input.variant)
  const toolsWidth = computeToolsWidth(input)

  const compactToolbarSignals =
    toolbarSignalCount >= 2 ||
    hasLongPackSignal ||
    toolbarBudget - toolsWidth - navExpandedNeed < 0

  const remainingAfterTools = toolbarBudget - toolsWidth
  const compactModeNavLabels = remainingAfterTools < navExpandedNeed + 4

  const unselectedOnlyWidth =
    NAV_SECTION_COUNT * NAV_UNSELECTED_MIN_WIDTH +
    (NAV_SECTION_COUNT - 1) * NAV_BUTTON_GAP +
    NAV_PADDING_X2
  // 修正：此前仅在 toolbarSignalCount>=3 时才考虑 is-tight-pack，但 85%/75% 极窄缩放叠加单枚长文案打包信号
  // （toolbarSignalCount===1）或翻译页专属按钮等场景下，即便信号组已收敛为紧凑角标钮，仅图标导航
  // （26px 档）仍可能不足以容纳 6 枚按钮——而 is-tight-pack 态按钮进一步收窄至 22px/gap 1px 恰好能补足。
  // 改为纯粹按剩余预算是否不足以容纳「仅图标 26px 档」导航来判定，不再附加信号数量门槛，
  // 确保「6 枚导航按钮与最右侧窗口控制按钮永不溢出或被裁切」这一硬性要求在所有信号组合下都成立。
  const isTightPack = remainingAfterTools < unselectedOnlyWidth + 4

  return {
    compactToolbarSignals,
    compactModeNavLabels: compactModeNavLabels || compactToolbarSignals && remainingAfterTools < navExpandedNeed + 4,
    isTightPack,
    toolbarBudget,
    navExpandedNeed
  }
}
