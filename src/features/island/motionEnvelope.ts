/**
 * 灵动岛展开/收起运动期的单调不缩包络、细线态动画防跳过判定、
 * 三段差异化弹簧、skipIntermediateHides 状态直跳、两翼视觉居中补偿与顶栏 Tab 防误触模块。
 * 独立抽为纯函数模块，便于 IslandEntry 与离线单测共用并防止回归。
 */

export interface MotionEnvelope {
  width: number
  height: number
}

export interface MotionEnvelopeInput {
  /** 当前运动期内已累积的单调包络；稳态首次进入运动时为 null。 */
  current: MotionEnvelope | null
  /** 上一次响应式 bounds 的宽度（像素）。 */
  prevWidth?: number
  /** 上一次响应式 bounds 的高度（像素）。 */
  prevHeight?: number
  /** 本次目标尺寸的宽度（含可选回弹余量）。 */
  targetWidth: number
  /** 本次目标尺寸的高度（含可选回弹余量）。 */
  targetHeight: number
  /** 当前 DOM 实际渲染宽度（可选，兜底覆盖刚完成的布局）。 */
  domWidth?: number
  /** 当前 DOM 实际渲染高度（可选，兜底覆盖刚完成的布局）。 */
  domHeight?: number
}

/**
 * 推进运动期单调不缩包络：
 * - 在 geometryMoving 尚未 settle 前，包络宽高只增不减；
 * - 当收起态胶囊比展开态更宽，或收缩途中遥测/反馈增宽时，包络会在保持展开高度的前提下增宽，
 *   绝不向 Rust 下发 38px 矮 HRGN 腰斩尚未收完的展开面板。
 */
export function advanceMotionEnvelope(input: MotionEnvelopeInput): {
  envelope: MotionEnvelope
  needsExpandRegion: boolean
} {
  const prevW = input.prevWidth !== undefined ? Math.ceil(input.prevWidth) : 0
  const prevH = input.prevHeight !== undefined ? Math.ceil(input.prevHeight) : 0
  const nextWidth = Math.ceil(
    Math.max(
      input.current?.width ?? 0,
      prevW,
      input.targetWidth,
      input.domWidth ?? 0
    )
  )
  const nextHeight = Math.ceil(
    Math.max(
      input.current?.height ?? 0,
      prevH,
      input.targetHeight,
      input.domHeight ?? 0
    )
  )
  const envelope: MotionEnvelope = { width: nextWidth, height: nextHeight }
  const needsExpandRegion = input.current === null
    ? (input.prevWidth === undefined || input.prevHeight === undefined || nextWidth > prevW || nextHeight > prevH)
    : (nextWidth > input.current.width || nextHeight > input.current.height)
  return { envelope, needsExpandRegion }
}

export interface ShellMotionBypassInput {
  isDesktop: boolean
  tucked: boolean
  reducedMotion: boolean
  wasExpanded: boolean
  expanded: boolean
  closingFromExpanded: boolean
}

/**
 * 判断本次尺寸/形态变更是否应跳过外壳补间并直接下发终态 HRGN：
 * - 减弱动态模式始终跳过动画；
 * - 桌面端全屏细线态（tucked）下，仅在「非从展开态发起收起」且「不在展开→收起运动途中」时跳过；
 * - 只要是从展开态发起收起（wasExpanded && !expanded）或在展开→收起运动中收到 suppressed=true，
 *   都必须完整播放收起补间并保持大包络 HRGN，待 settleGeometry 后再下发 140×14 细线 HRGN。
 */
export function shouldBypassShellMotion(input: ShellMotionBypassInput): boolean {
  if (input.reducedMotion) return true
  if (!input.isDesktop || !input.tucked) return false
  if (input.wasExpanded && !input.expanded) return false
  if (input.closingFromExpanded && !input.expanded) return false
  return true
}

export interface ShellTransitionSelectInput<T> {
  isDesktop: boolean
  tucked: boolean
  reducedMotion: boolean
  expanded: boolean
  pageSwitching: boolean
  closingFromExpanded: boolean
  instant: T
  expand: T
  collapse: T
  resize: T
}

/**
 * 与 `shouldBypassShellMotion` 保持完全一致的外壳补间时长选择：
 * 从展开态收起至细线态（或收起途中进入 tucked）时必须放行 `collapse` 补间，
 * 绝不返回 `instant`（0ms）导致 floating 形态 1ms 瞬缩。
 */
export function selectShellTransition<T>(input: ShellTransitionSelectInput<T>): T {
  const bypass = shouldBypassShellMotion({
    isDesktop: input.isDesktop,
    tucked: input.tucked,
    reducedMotion: input.reducedMotion,
    wasExpanded: false,
    expanded: input.expanded,
    closingFromExpanded: input.closingFromExpanded
  })
  if (bypass) return input.instant
  if (input.pageSwitching && input.expanded) return input.resize
  return input.expanded ? input.expand : input.collapse
}

/** 三段差异化弹簧阶段：展开微弹 / 收起临界零过冲 / 脉冲胶囊呼吸 / 状态直跳。 */
export type SpringStage = 'expand' | 'collapse' | 'pulse' | 'direct-jump'

export interface ThreeStageSpringSpec {
  stage: SpringStage
  duration: number
  ease: string
  overshoot: boolean
}

import { readActiveThemeMotionOverride, readThemeThreeStageSpring } from '@/lib/themeMotion'

/**
 * 计算三段差异化弹簧参数：
 * - `expand`：轻盈微弹（适度 back.out 微回弹，绝不夸张晃动）；
 * - `collapse`：临界阻尼平滑零过冲（power3.out 干脆归位）；
 * - `pulse`：通知脉冲胶囊单侧舒展微弹，不抢眼；
 * - `direct-jump`：从通知脉冲或快捷卡直跳展开大面板，略提速并消除二段回缩。
 */
export function resolveThreeStageSpring(
  motionMode: string,
  stage: SpringStage,
  reducedMotion = false
): ThreeStageSpringSpec {
  // 先按 motionMode 算出基准，再按当前主题覆盖（第十二轮；无覆盖时与原来完全一致）。
  const base = resolveThreeStageSpringByMode(motionMode, stage, reducedMotion)
  // 仅默认节奏（glide）套用主题克制覆盖；用户主动选了弹簧/粘液/聚拢/瞬切或开启减弱动效时，
  // 主题绝不能凌驾于用户明确选择的动效节奏之上。
  if (reducedMotion || motionMode !== 'glide') return base
  const override = readThemeThreeStageSpring(stage, readActiveThemeMotionOverride())
  return override ? { ...base, ...override } : base
}

function resolveThreeStageSpringByMode(
  motionMode: string,
  stage: SpringStage,
  reducedMotion: boolean
): ThreeStageSpringSpec {
  if (reducedMotion || motionMode === 'flicker') {
    return {
      stage,
      duration: motionMode === 'flicker' && !reducedMotion ? 0.04 : 0.001,
      ease: 'none',
      overshoot: false
    }
  }
  if (stage === 'collapse') {
    const duration = motionMode === 'focus' ? 0.19 : motionMode === 'bounce' ? 0.26 : motionMode === 'sweep' ? 0.24 : 0.18
    return { stage, duration, ease: motionMode === 'sweep' ? 'power3.inOut' : 'power3.out', overshoot: false }
  }
  if (stage === 'pulse') {
    return {
      stage,
      duration: motionMode === 'bounce' ? 0.28 : 0.22,
      ease: motionMode === 'focus' ? 'expo.out' : motionMode === 'bounce' ? 'back.out(1.24)' : 'back.out(1.04)',
      overshoot: motionMode !== 'focus'
    }
  }
  if (stage === 'direct-jump') {
    return {
      stage,
      duration: motionMode === 'bounce' ? 0.34 : motionMode === 'sweep' ? 0.3 : 0.2,
      ease: motionMode === 'focus' ? 'expo.out' : motionMode === 'bounce' ? 'back.out(1.32)' : 'back.out(1.03)',
      overshoot: motionMode !== 'focus'
    }
  }
  // expand 阶段：按动效预设提供肉眼清晰可辨的节奏曲线
  if (motionMode === 'focus') {
    return { stage, duration: 0.28, ease: 'expo.out', overshoot: false }
  }
  if (motionMode === 'bounce') {
    return { stage, duration: 0.44, ease: 'back.out(1.42)', overshoot: true }
  }
  if (motionMode === 'sweep') {
    return { stage, duration: 0.38, ease: 'back.out(1.26)', overshoot: true }
  }
  return { stage, duration: 0.24, ease: 'back.out(1.03)', overshoot: true }
}

export interface DirectJumpInput {
  /** 目标是否要进入展开大面板 */
  targetExpanded: boolean
  /** 当前正处于 6.18s 黄金通知脉冲态 */
  fromPulse: boolean
  /** 当前正处于收起态右键快捷菜单或账号微卡展开态 */
  fromInlineCard: boolean
  /** 当前正处于悬停自动收起途中被用户再次打断 */
  hoverClosing: boolean
}

/**
 * `skipIntermediateHides` 状态直跳判定：
 * 从通知脉冲态、账号微卡/快捷菜单或收起中途直接展开大面板时，
 * 跳过“先缩回基础胶囊再展开大面板”的中间帧，由当前几何直接平滑过渡至展开终态。
 */
export function shouldSkipIntermediateHide(input: DirectJumpInput): boolean {
  if (!input.targetExpanded) return false
  return input.fromPulse || input.fromInlineCard || input.hoverClosing
}

export interface EffectiveExpandedInput {
  blockingApproval: boolean
  hostExpanded: boolean
  hoverClosing: boolean
  /** 直跳展开期间（expand(true) 已发出、等待宿主异步广播落地）的乐观展开锁定 */
  directJumpHold: boolean
}

/**
 * 计算灵动岛当前有效展开态：
 * 当通过 `skipIntermediateHides` 从脉冲/浮卡直跳展开时，在宿主异步回执落地前通过 `directJumpHold`
 * 锁住展开态，避免脉冲/浮卡同步清空后的 1–2 帧跌回普通收起胶囊或潜伏细线态。
 */
export function resolveEffectiveExpanded(input: EffectiveExpandedInput): boolean {
  return input.blockingApproval || ((input.hostExpanded || input.directJumpHold) && !input.hoverClosing)
}

export interface AsymmetricCenterInput {
  anchor: 'left' | 'center' | 'right'
  expanded: boolean
  tucked: boolean
  leftWingPx: number
  rightWingPx: number
  maxCompensationPx?: number
}

export interface AsymmetricCenterResult {
  /** 左侧补充偶数像素内边距，用于视觉居中补偿 */
  padLeftPx: number
  /** 右侧补充偶数像素内边距，用于视觉居中补偿 */
  padRightPx: number
  /** 为保持偶数总宽所需的总增量（恒为非负偶数） */
  totalExtraWidthPx: number
}

/**
 * 两翼不对称视觉居中补偿（居中锚点收起态专用）：
 * 当左右附属信息宽窄不等（例如左侧无标识、右侧挂有 Orca 双环与外设电量徽标）时，
 * 为较轻一侧补齐克制的偶数像素对称余量，既保证整体视觉重心平稳对齐屏幕中轴，
 * 又严守偶数整数像素红线（杜绝高 DPI 0.5px 亚像素发虚）。
 */
export function computeAsymmetricCenterCompensation(
  input: AsymmetricCenterInput
): AsymmetricCenterResult {
  if (input.anchor !== 'center' || input.expanded || input.tucked) {
    return { padLeftPx: 0, padRightPx: 0, totalExtraWidthPx: 0 }
  }
  const maxComp = Math.max(0, Math.floor((input.maxCompensationPx ?? 16) / 2) * 2)
  const diff = Math.round(input.rightWingPx - input.leftWingPx)
  const absDiff = Math.abs(diff)
  if (absDiff < 4 || maxComp === 0) {
    return { padLeftPx: 0, padRightPx: 0, totalExtraWidthPx: 0 }
  }
  // 温和补偿 40% 差值并向上归入偶数像素，避免过度拉宽胶囊同时保持偶数对齐。
  const comp = Math.min(maxComp, Math.ceil((absDiff * 0.4) / 2) * 2)
  if (diff > 0) {
    return { padLeftPx: comp, padRightPx: 0, totalExtraWidthPx: comp }
  }
  return { padLeftPx: 0, padRightPx: comp, totalExtraWidthPx: comp }
}

/** 顶栏 Tab 悬停切页防误触驻留阈值（150ms），鼠标点击保持 0ms 即时响应。 */
export const TAB_HOVER_DWELL_MS = 150

export function resolveTabSwitchDelay(trigger: 'click' | 'hover', reducedMotion = false): number {
  if (trigger === 'click') return 0
  return reducedMotion ? TAB_HOVER_DWELL_MS : TAB_HOVER_DWELL_MS
}
