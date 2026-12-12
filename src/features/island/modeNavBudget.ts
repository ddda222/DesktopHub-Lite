/**
 * 顶栏工具区与四种导航形态（dock / dual / rail / segment）的确定性宽度预算公式：
 * - 主导航统一为 7 项（应用 / 剪贴板 / 翻译 / 文件中转 / 音频 / 控制台 / 便签）；
 * - 右侧工具区极简克制：状态信号组（0–4 枚，按需显示）+ 1 枚截图识字 + 4 枚窗口控制钮；
 * - 无论点击主导航 7 项还是右侧信号/识字，导航外框与按钮位置 0px 突变、0px 溢出；
 * - 纯同步算术求值，零 ResizeObserver 回流。
 */
import type { IslandNavLayout } from '@/lib/islandNavLayouts'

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
  /** 当前选中 section 的完整中文标签文本（保留兼容字段，三种形态均 0px 突变）。 */
  selectedSectionLabel?: string
  /** 当前外壳主题变体。 */
  variant: ModeNavVariant
  /** 当前导航形态（默认 'dock'）。 */
  navLayout?: IslandNavLayout
}

export interface ModeNavBudgetResult {
  /** 状态信号组是否收敛为紧凑角标钮模式。 */
  compactToolbarSignals: boolean
  /**
   * 导航辅助文字是否收敛隐藏：
   * - dock 形态：隐藏左侧图标坞右侧的当前视图短名（图标坞本身恒定等宽 0px 突变）；
   * - dual 形态：极窄 75% 缩放下隐藏 7 等分栏内 2 字短名、保留纯图标居中不溢出；
   * - rail 形态：始终 false（标题栏自由省略，左轨恒定 36px）。
   */
  compactModeNavLabels: boolean
  /** 是否进入极窄态紧打包（隐藏分隔线、按钮收窄至 19px、dock 槽收至 20px）。 */
  isTightPack: boolean
  /** 本次计算得到的顶栏可用宽度预算（调试/测试用）。 */
  toolbarBudget: number
  /** 本次计算得到的导航主区域常规展开所需宽度（调试/测试用）。 */
  navExpandedNeed: number
}

// ---- 顶栏固定几何常量（与 IslandToolbar.vue / island-controls.css 100% 一致，修改任一侧务必同步） ----
const NAV_SECTION_COUNT = 7
const NAV_PADDING_X2 = 8 // .mode-nav padding: 3px + 1px 边框左右合计
const NAV_BUTTON_GAP = 2 // .mode-nav 内按钮间统一 gap
const DOCK_BTN_WIDTH = 28 // 方案 A 图标坞单槽固定宽（28×24）
const DOCK_CURRENT_LABEL_SLOT = 58 // 图标坞紧邻右侧 6px 间距 + 52px 定宽当前视图短名（完整容纳 4 字「文件中转」）
const DOCK_COMPACT_BTN_WIDTH = 24 // 窄态（无短名、非 tight-pack）图标坞单槽宽
const PIXEL_VARIANT_EXTRA = 10 // variant-pixel 粗边框与 3D 阴影额外视觉余量

const DUAL_MIN_COL_WITH_LABEL = 48 // 方案 B 双层 7 等分单格容纳图标+2字短名的最小列宽
const DUAL_GRID_OVERHEAD = 18 // 方案 B padding(3*2) + gap(2*6)
const DUAL_TOP_TITLE_MIN = 64 // 方案 B/C 顶部标题区最低安全宽

const RAIL_WIDTH = 36 // 方案 C 左侧竖轨固定宽
const RAIL_GAP = 10 // 方案 C 竖轨与右侧主栏间距

const TOOLBAR_MAIN_GAP = 8 // .toolbar 左右主区域常规 gap
const DENSE_TOOLBAR_MAIN_GAP = 4 // .toolbar.is-dense-signals 主 gap
const TIGHT_TOOLBAR_MAIN_GAP = 2 // .toolbar.is-tight-pack 主 gap
const TOOLS_GROUP_GAP = 4 // .tools 内分组与分隔线之间的 gap
const DIVIDER_WIDTH = 1 // .tool-divider 1px 细分隔线
const CONTROL_SIZE = 26 // .round-action 统一 26×26 点击区
const CONTROL_GAP = 2 // .tool-group 组内统一 2px 间距
const CONTROLS_GROUP_SHELL_EXTRA = 6 // 流晶 LiquidGlassButtonGroup(compact) 左右 padding(2×2) + border(1×2)
const SIGNAL_PILL_EXPANDED_WIDTH = 58 // 非紧凑状态信号药丸（如 • 🤖 9+ / • ✉ 9+）完整宽度上限
const SIGNAL_PILL_COMPACT_SIZE = 24 // .is-compact .signal-pill 紧凑角标宽
const SIGNAL_GAP = 2 // .tool-group.is-signals gap
const PACK_PILL_LONG_WIDTH = 66 // 打包信号携带文件名+倒计时时的角标钮估算宽度上限

const ACTIONS_GROUP_COUNT = 1 // 仅保留「截图识字」（便签已并入主导航第 7 项，独立翻译窗已迁回翻译页）
const CONTROLS_GROUP_COUNT = 4 // 常驻 / 钉住 / 设置 / 收起

// ---- 极窄紧打包（.toolbar.is-tight-pack）固定几何常量（与 island-controls.css 100% 一致） ----
const TIGHT_NAV_PADDING_X2 = 6 // .toolbar.is-tight-pack .mode-nav padding: 2px + 1px 边框左右合计
const TIGHT_NAV_GAP = 1 // .toolbar.is-tight-pack .mode-nav gap: 1px
const TIGHT_NAV_BTN = 20 // .toolbar.is-tight-pack .mode-nav.is-dock button 固定 20px
const TIGHT_TOOLS_GROUP_GAP = 2 // .toolbar.is-tight-pack .tools 组间 gap: 2px
const TIGHT_CONTROL_SIZE = 19 // .toolbar.is-tight-pack .round-action 19×19
const TIGHT_CONTROL_GAP = 1 // .toolbar.is-tight-pack .tool-group 组内 gap: 1px
const TIGHT_CONTROLS_GROUP_SHELL_EXTRA = 5 // 流晶 tight-pack 胶囊外框 padding(1.5×2) + border(1×2)
const TIGHT_SIGNAL_SIZE = 19 // .toolbar.is-tight-pack 信号/打包纯彩点角标钮 19×19
const TIGHT_SIGNAL_GAP = 1 // .toolbar.is-tight-pack .tool-group.is-signals.is-compact gap: 1px
const TIGHT_PIXEL_EXTRA = 6 // variant-pixel 在紧打包 1px 边框下的额外余量

/** 导出关键几何常量，供单元测试与零偏移校验脚本复核真实最终 CSS 几何。 */
export const MODE_NAV_BUDGET_CONSTANTS = {
  NAV_SECTION_COUNT,
  NAV_PADDING_X2,
  NAV_BUTTON_GAP,
  DOCK_BTN_WIDTH,
  DOCK_CURRENT_LABEL_SLOT,
  DOCK_COMPACT_BTN_WIDTH,
  PIXEL_VARIANT_EXTRA,
  DUAL_MIN_COL_WITH_LABEL,
  DUAL_GRID_OVERHEAD,
  DUAL_TOP_TITLE_MIN,
  RAIL_WIDTH,
  RAIL_GAP,
  TOOLBAR_MAIN_GAP,
  DENSE_TOOLBAR_MAIN_GAP,
  TIGHT_TOOLBAR_MAIN_GAP,
  TOOLS_GROUP_GAP,
  DIVIDER_WIDTH,
  CONTROL_SIZE,
  CONTROL_GAP,
  CONTROLS_GROUP_SHELL_EXTRA,
  SIGNAL_PILL_EXPANDED_WIDTH,
  SIGNAL_PILL_COMPACT_SIZE,
  SIGNAL_GAP,
  PACK_PILL_LONG_WIDTH,
  ACTIONS_GROUP_COUNT,
  CONTROLS_GROUP_COUNT,
  TIGHT_NAV_PADDING_X2,
  TIGHT_NAV_GAP,
  TIGHT_NAV_BTN,
  TIGHT_TOOLS_GROUP_GAP,
  TIGHT_CONTROL_SIZE,
  TIGHT_CONTROL_GAP,
  TIGHT_CONTROLS_GROUP_SHELL_EXTRA,
  TIGHT_SIGNAL_SIZE,
  TIGHT_SIGNAL_GAP,
  TIGHT_PIXEL_EXTRA
}

/** 计算方案 A 图标坞纯 7 槽外框的固定宽度（恒定不变，点任何右侧按钮 0px 偏移）。 */
export function computeDockNavBoxWidth(variant: ModeNavVariant, compact = false, tight = false): number {
  const pixelExtra = variant === 'pixel' ? (tight ? TIGHT_PIXEL_EXTRA : PIXEL_VARIANT_EXTRA) : 0
  if (tight) {
    return NAV_SECTION_COUNT * TIGHT_NAV_BTN + (NAV_SECTION_COUNT - 1) * TIGHT_NAV_GAP + TIGHT_NAV_PADDING_X2 + pixelExtra
  }
  const btnW = compact ? DOCK_COMPACT_BTN_WIDTH : DOCK_BTN_WIDTH
  return NAV_SECTION_COUNT * btnW + (NAV_SECTION_COUNT - 1) * NAV_BUTTON_GAP + NAV_PADDING_X2 + pixelExtra
}

/**
 * 计算导航区常规完整展开所需宽度（不依赖当前选中项标签长度，天然保证 7 项切换 + 右侧视图切换 0px 突变）。
 */
export function computeNavExpandedNeed(
  _selectedSectionLabel: string,
  variant: ModeNavVariant,
  navLayout: IslandNavLayout = 'dock'
): number {
  const pixelExtra = variant === 'pixel' ? PIXEL_VARIANT_EXTRA : 0
  if (navLayout === 'dual' || navLayout === 'segment') {
    return NAV_SECTION_COUNT * DUAL_MIN_COL_WITH_LABEL + DUAL_GRID_OVERHEAD + pixelExtra
  }
  if (navLayout === 'rail') {
    return DUAL_TOP_TITLE_MIN
  }
  return computeDockNavBoxWidth(variant, false, false) + DOCK_CURRENT_LABEL_SLOT
}

/** 计算右侧 .tools 区域（状态信号组 + 截图识字 + 窗口控制组）的实际占用宽度。 */
export function computeToolsWidth(
  input: ModeNavBudgetInput,
  tight = false,
  compactSignals = true
): number {
  const { toolbarSignalCount, hasLongPackSignal, variant } = input
  const dividerSlot = tight ? 0 : (DIVIDER_WIDTH + TOOLS_GROUP_GAP * 2)
  const groupGap = tight ? TIGHT_TOOLS_GROUP_GAP : 0
  const ctrl = tight ? TIGHT_CONTROL_SIZE : CONTROL_SIZE
  const ctrlGap = tight ? TIGHT_CONTROL_GAP : CONTROL_GAP
  const sig = tight
    ? TIGHT_SIGNAL_SIZE
    : (compactSignals ? SIGNAL_PILL_COMPACT_SIZE : SIGNAL_PILL_EXPANDED_WIDTH)
  const sigGap = tight ? TIGHT_SIGNAL_GAP : SIGNAL_GAP
  const packLong = tight ? TIGHT_SIGNAL_SIZE : PACK_PILL_LONG_WIDTH
  // 流晶主题归属 standard 外壳变体，右侧窗口控制组包裹于 LiquidGlassButtonGroup 胶囊外框内，必须如实计入外框冗余
  const controlsShellExtra = variant === 'standard'
    ? (tight ? TIGHT_CONTROLS_GROUP_SHELL_EXTRA : CONTROLS_GROUP_SHELL_EXTRA)
    : 0

  let width = 0
  if (toolbarSignalCount > 0) {
    const packCount = hasLongPackSignal ? 1 : 0
    const otherSignals = Math.max(0, toolbarSignalCount - packCount)
    if (packCount > 0) width += packLong
    width += otherSignals * sig
    width += Math.max(0, toolbarSignalCount - 1) * sigGap
    width += dividerSlot + groupGap
  }

  width += ACTIONS_GROUP_COUNT * ctrl + Math.max(0, ACTIONS_GROUP_COUNT - 1) * ctrlGap
  width += dividerSlot + groupGap
  width += CONTROLS_GROUP_COUNT * ctrl + (CONTROLS_GROUP_COUNT - 1) * ctrlGap + controlsShellExtra

  return width
}

/**
 * 纯函数：给定展开宽度、外壳形态、导航形态、信号数与主题变体，确定性计算三级降级布尔值。
 */
export function computeModeNavBudget(input: ModeNavBudgetInput): ModeNavBudgetResult {
  const { expandedWidth, isSplit, gutter, toolbarSignalCount, hasLongPackSignal, variant } = input
  const navLayout: IslandNavLayout = input.navLayout ?? 'dock'

  const baseToolbarBudget = (expandedWidth - 24) - (isSplit ? 24 : 2 * gutter)
  // 方案 C（非 split）顶部控制条位于右侧主栏，需扣除左侧 36px 竖轨与 10px 间距
  const toolbarBudget = navLayout === 'rail' && !isSplit
    ? Math.max(160, baseToolbarBudget - RAIL_WIDTH - RAIL_GAP)
    : baseToolbarBudget

  const expandedToolsWidth = computeToolsWidth(input, false, false)
  const compactToolsWidth = computeToolsWidth(input, false, true)
  const remainingAfterExpandedTools = toolbarBudget - expandedToolsWidth - TOOLBAR_MAIN_GAP
  const remainingAfterCompactTools = toolbarBudget - compactToolsWidth - DENSE_TOOLBAR_MAIN_GAP
  const navExpandedNeed = computeNavExpandedNeed(input.selectedSectionLabel ?? '', variant, navLayout)

  if (navLayout === 'dual' || navLayout === 'segment') {
    const compactToolbarSignals =
      toolbarSignalCount >= 2 ||
      hasLongPackSignal ||
      (toolbarSignalCount > 0 && remainingAfterExpandedTools < DUAL_TOP_TITLE_MIN + 8)
    const remainingAfterActive = compactToolbarSignals
      ? remainingAfterCompactTools
      : remainingAfterExpandedTools
    const isTightPack = remainingAfterActive < DUAL_TOP_TITLE_MIN + 4
    // 第二层 7 等分栏在极窄 75% 缩放下自动隐藏 2 字短名，保留纯图标居中零溢出；
    // 文字分段形态没有图标兜底，短名始终保留并由按钮内省略号截断，绝不清空导航文字。
    const compactModeNavLabels = navLayout === 'dual' && toolbarBudget < navExpandedNeed + 4
    return {
      compactToolbarSignals,
      compactModeNavLabels,
      isTightPack,
      toolbarBudget,
      navExpandedNeed
    }
  }

  if (navLayout === 'rail') {
    const compactToolbarSignals =
      toolbarSignalCount >= 2 ||
      hasLongPackSignal ||
      (toolbarSignalCount > 0 && remainingAfterExpandedTools < DUAL_TOP_TITLE_MIN + 8)
    const remainingAfterActive = compactToolbarSignals
      ? remainingAfterCompactTools
      : remainingAfterExpandedTools
    const isTightPack = remainingAfterActive < DUAL_TOP_TITLE_MIN + 6
    return {
      compactToolbarSignals,
      compactModeNavLabels: false,
      isTightPack,
      toolbarBudget,
      navExpandedNeed
    }
  }

  // 方案 A（dock）：左侧 7 枚等宽图标槽恒定宽度，空间充裕时右侧轻附 52px 定宽短名；
  // 优先收敛右侧展开信号药丸（保留短名且 0px 溢出），仍受压时优雅隐去短名，极窄态再进 tight-pack。
  const narrow = expandedWidth < 440
  const dockFullWithLabel = navExpandedNeed
  const dockIconsNeed = computeDockNavBoxWidth(variant, narrow, false)

  const compactToolbarSignals =
    toolbarSignalCount >= 2 ||
    hasLongPackSignal ||
    (toolbarSignalCount > 0 && remainingAfterExpandedTools < dockFullWithLabel + 2)

  const remainingAfterActive = compactToolbarSignals
    ? remainingAfterCompactTools
    : remainingAfterExpandedTools

  const compactModeNavLabels = remainingAfterActive < dockFullWithLabel + 2
  const isTightPack = remainingAfterActive < dockIconsNeed + 2

  return {
    compactToolbarSignals,
    compactModeNavLabels,
    isTightPack,
    toolbarBudget,
    navExpandedNeed
  }
}
