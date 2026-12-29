/**
 * 灵动岛双重交互状态机纯逻辑模块（方案 A）。
 *
 * 设计约束：
 * - 零 DOM / 零 Tauri 依赖，便于 Node 离线单测直接导入校验；
 * - 明确区分三层展开生命周期：悬停轻碰预览（hover）→ 点击锁定（click / programmatic）→ 钉住（pinned）；
 * - 提供悬停抢先展开后的点击防误关宽限期、快捷动作移出前禁重弹护盾与触控/笔合成鼠标事件过滤。
 */

/** 悬停定时展开后，允许用户落键点击静默升级为点击锁定而不拍关的宽限期（毫秒）。 */
export const HOVER_CLICK_PROMOTE_GRACE_MS = 350

/** 触控或数位笔指针事件后，屏蔽浏览器/WebView2 合成鼠标鬼事件的时间窗口（毫秒）。 */
export const TOUCH_SYNTHETIC_MOUSE_GUARD_MS = 650

export type IslandOpenSource = 'none' | 'hover' | 'click' | 'programmatic'

export type IslandPointerType = 'mouse' | 'touch' | 'pen' | 'unknown'

export interface IslandInteractionFsmState {
  /** 当前展开来源。 */
  openSource: IslandOpenSource
  /** 悬停定时自动展开的时间戳（performance.now()）；非悬停展开为 null。 */
  hoverExpandedAt: number | null
  /** 鼠标真正移出岛体前禁止再次自动悬停展开的护盾开关。 */
  suppressHoverUntilLeave: boolean
  /** 最近一次触控或数位笔指针事件时间戳（performance.now()）。 */
  lastTouchPointerTs: number | null
}

export interface HoverOpenGuardInput {
  nowMs: number
  manualCollapseUntil: number
  expanded?: boolean
  hostExpanded?: boolean
  dropZoneMorphActive?: boolean
  receivingFiles?: boolean
  pressed?: boolean
  contextMenuOpen?: boolean
  orcaQuickCardOpen?: boolean
  hasLivingReceipt?: boolean
  hoveringQuickAction?: boolean
  activePulseBanner?: boolean
  questionCapsulePrompt?: boolean
  showQuickCode?: boolean
  showQuickOcr?: boolean
  pointerType?: string | null
}

export interface CapsuleActivateInput {
  expanded: boolean
  nowMs: number
  graceMs?: number
}

export interface CapsuleActivateDecision {
  action: 'expand' | 'promote-lock' | 'collapse'
  focusWindow: boolean
  nextState: IslandInteractionFsmState
}

/** 构造灵动岛交互状态机初始状态。 */
export function createIslandInteractionFsmState(): IslandInteractionFsmState {
  return {
    openSource: 'none',
    hoverExpandedAt: null,
    suppressHoverUntilLeave: false,
    lastTouchPointerTs: null
  }
}

/** 归一化指针硬件类型。 */
export function normalizePointerType(pointerType?: string | null): IslandPointerType {
  if (pointerType === 'mouse' || pointerType === 'touch' || pointerType === 'pen') {
    return pointerType
  }
  return 'unknown'
}

/** 判断指针类型是否属于非鼠标设备（触控屏或数位笔）。 */
export function isNonMousePointerType(pointerType?: string | null): boolean {
  const normalized = normalizePointerType(pointerType)
  return normalized === 'touch' || normalized === 'pen'
}

/** 记录非鼠标指针事件时间戳，供后续屏蔽合成鼠标事件使用。 */
export function recordPointerEvent(
  state: IslandInteractionFsmState,
  pointerType: string | null | undefined,
  nowMs: number
): IslandInteractionFsmState {
  if (!isNonMousePointerType(pointerType)) return state
  return { ...state, lastTouchPointerTs: nowMs }
}

/** 判断当前时刻是否仍处于触控/笔兼容合成鼠标事件的屏蔽窗口内。 */
export function isWithinTouchMouseGuard(
  state: IslandInteractionFsmState,
  nowMs: number,
  guardMs = TOUCH_SYNTHETIC_MOUSE_GUARD_MS
): boolean {
  if (state.lastTouchPointerTs === null) return false
  const elapsed = nowMs - state.lastTouchPointerTs
  return elapsed >= 0 && elapsed < guardMs
}

/** 判断当前悬停事件是否应因触控/笔硬件分流或合成鬼事件窗口而被忽略。 */
export function shouldIgnoreHoverPointer(
  state: IslandInteractionFsmState,
  pointerType: string | null | undefined,
  nowMs: number,
  guardMs = TOUCH_SYNTHETIC_MOUSE_GUARD_MS
): boolean {
  return isNonMousePointerType(pointerType) || isWithinTouchMouseGuard(state, nowMs, guardMs)
}

/** 展开时更新展开来源与悬停展开时间戳。 */
export function transitionOnExpand(
  state: IslandInteractionFsmState,
  source: Exclude<IslandOpenSource, 'none'>,
  nowMs: number
): IslandInteractionFsmState {
  return {
    ...state,
    openSource: source,
    hoverExpandedAt: source === 'hover' ? nowMs : null
  }
}

/** 收起时清空展开来源与悬停展开时间戳（保留移出前禁重弹护盾与触控时间戳）。 */
export function transitionOnCollapse(state: IslandInteractionFsmState): IslandInteractionFsmState {
  return {
    ...state,
    openSource: 'none',
    hoverExpandedAt: null
  }
}

/** 宿主展开态广播同步：外部直接拉起时归类为 programmatic，收起时归零为 none。 */
export function transitionOnHostExpandedChange(
  state: IslandInteractionFsmState,
  hostExpanded: boolean
): IslandInteractionFsmState {
  if (!hostExpanded) return transitionOnCollapse(state)
  if (state.openSource === 'none') {
    return {
      ...state,
      openSource: 'programmatic',
      hoverExpandedAt: null
    }
  }
  return state
}

/** 将悬停预览态升级为点击锁定态。 */
export function promoteHoverToClickLock(state: IslandInteractionFsmState): {
  nextState: IslandInteractionFsmState
  promoted: boolean
} {
  if (state.openSource !== 'hover') {
    return { nextState: state, promoted: false }
  }
  return {
    nextState: {
      ...state,
      openSource: 'click',
      hoverExpandedAt: null
    },
    promoted: true
  }
}

/** 在用户点击收起态快捷动作后激活禁重弹护盾，直至鼠标真正离开岛体。 */
export function activateQuickActionSuppression(
  state: IslandInteractionFsmState
): IslandInteractionFsmState {
  if (state.suppressHoverUntilLeave) return state
  return { ...state, suppressHoverUntilLeave: true }
}

/** 鼠标真正离开灵动岛后解除禁重弹护盾。 */
export function transitionOnMouseLeave(
  state: IslandInteractionFsmState
): IslandInteractionFsmState {
  if (!state.suppressHoverUntilLeave) return state
  return { ...state, suppressHoverUntilLeave: false }
}

/** 判断鼠标移出岛体后是否允许自动收起：只要处于展开态且未钉住，无论悬停、点击或外部拉起均自动收起。 */
export function shouldAutoCollapseOnLeave(
  state: IslandInteractionFsmState,
  pinned: boolean
): boolean {
  return !pinned && state.openSource !== 'none'
}

/**
 * 决策用户点击胶囊主体时的动作：
 * - 未展开：立即以 click 锁定展开并请求窗口聚焦；
 * - 刚由 hover 定时展开且仍在宽限期内（< 350ms）：静默升级为 click 锁定，绝不拍关；
 * - 其余展开态点击：正常收起。
 */
export function decideCapsuleActivate(
  state: IslandInteractionFsmState,
  input: CapsuleActivateInput
): CapsuleActivateDecision {
  if (!input.expanded) {
    return {
      action: 'expand',
      focusWindow: true,
      nextState: transitionOnExpand(state, 'click', input.nowMs)
    }
  }
  const graceMs = input.graceMs ?? HOVER_CLICK_PROMOTE_GRACE_MS
  const elapsed = state.hoverExpandedAt === null ? Infinity : input.nowMs - state.hoverExpandedAt
  if (state.openSource === 'hover' && elapsed >= 0 && elapsed < graceMs) {
    return {
      action: 'promote-lock',
      focusWindow: true,
      nextState: {
        ...state,
        openSource: 'click',
        hoverExpandedAt: null
      }
    }
  }
  return {
    action: 'collapse',
    focusWindow: false,
    nextState: transitionOnCollapse(state)
  }
}

/** 判断当前状态是否允许调度或执行悬停自动展开。 */
export function canScheduleHoverOpen(
  state: IslandInteractionFsmState,
  input: HoverOpenGuardInput
): boolean {
  if (state.suppressHoverUntilLeave) return false
  if (shouldIgnoreHoverPointer(state, input.pointerType, input.nowMs)) return false
  if (input.nowMs < input.manualCollapseUntil) return false
  if (input.expanded || input.hostExpanded) return false
  if (input.showQuickCode || input.showQuickOcr) return false
  if (
    input.dropZoneMorphActive ||
    input.receivingFiles ||
    input.pressed ||
    input.contextMenuOpen
  ) {
    return false
  }
  if (input.orcaQuickCardOpen || input.hasLivingReceipt || input.hoveringQuickAction) {
    return false
  }
  if (input.activePulseBanner || input.questionCapsulePrompt) return false
  return true
}

/** 展开态顶栏已切换为纯点击切页，悬停永不自动切页。 */
export function shouldSwitchTabOnHover(): boolean {
  return false
}

export interface AbortHoverExpandInput {
  openSource: IslandOpenSource
  hoverExpanding: boolean
  hostExpanded: boolean
  expandStaging: boolean
  pointerY: number | null
  capsuleBottomY: number | null
}

/**
 * 判定悬停自动展开中途收到 mouseleave 时是否允许立即撤回展开：
 * - 两阶段扩窗（expandStaging === true）期间 Win32 HRGN 仍锁死在收起态细条高度，
 *   任意微小的垂直下移都会误触发离岛，因此一律不得暴力 cancelExpandStaging + expand(false)；
 * - 仅在尚未进入宿主展开态且非 staging 时允许即时撤回，避免滑过瞬间的误弹。
 */
export function shouldAbortHoverExpandOnLeave(input: AbortHoverExpandInput): boolean {
  if (input.openSource !== 'hover' || !input.hoverExpanding) return false
  if (input.hostExpanded && !input.expandStaging) return false
  if (
    input.expandStaging &&
    input.pointerY !== null &&
    input.capsuleBottomY !== null &&
    input.pointerY >= input.capsuleBottomY - 6
  ) {
    return false
  }
  return !input.expandStaging
}
