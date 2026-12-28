/**
 * 灵动岛左右横向避让鼠标（方案 A）与底部上滑方向门控纯逻辑模块。
 *
 * 设计约束：
 * - 仅当「最大化或全屏时收为细线」关闭（avoidFullscreen === false）且处于收起态胶囊时生效；
 * - 保持纯函数与可测试结构，便于前端单元测试及桌面/浏览器预览双端复用。
 */

/// 闪开动画物理参数：290ms 零回弹果断丝滑避让（参考 React Bits DodgeField 非对称曲线）。
export const DODGE_FLEE_SPRING = { duration: 0.29, bounce: 0.0 } as const
/// 归位动画物理参数：440ms 温润微阻尼回弹从容复位（参考 React Bits DodgeField 非对称曲线）。
export const DODGE_RETURN_SPRING = { duration: 0.44, bounce: 0.06 } as const
/// 归位微阻尼回弹期间的 HRGN 单侧安全外扩边距（逻辑像素），防止微过冲被裁切。
export const DODGE_RETURN_OVERSHOOT_PAD_PX = 18

export type DodgeMode = 'idle' | 'bottom-hover-allowed' | 'slide-away' | 'passthrough'

export type ApproachSide = 'none' | 'left' | 'right' | 'top' | 'bottom'

/** Rust 后端 `island-dodge-state` 事件载荷。 */
export interface DodgeStatePayload {
  mode: DodgeMode
  /** 胶囊水平平移量（逻辑像素，偶数对齐；右移 > 0，左移 < 0；稳态与底部上滑为 0） */
  offsetPx: number
  /** 识别到的接近方向 */
  approach: ApproachSide
  /** 是否处于点击穿透半透态（与原生 WS_EX_TRANSPARENT 同步） */
  passthrough: boolean
  /** 是否允许当前悬停从底部向上展开 */
  allowBottomHover: boolean
  /** 后端单调递增状态序号，用于前端丢弃乱序到达的旧状态包 */
  stateSeq?: number
}

/** 前端上报给 Rust 后端的避让上下文（逻辑像素，相对 BAR 窗口左上角）。 */
export interface DodgeContextPayload {
  enabled: boolean
  capsuleX: number
  capsuleY: number
  capsuleWidth: number
  capsuleHeight: number
  stageWidth: number
  stageHeight: number
  anchor: string
  seq: number
}

export interface DodgeEnableInput {
  avoidFullscreen: boolean
  expanded: boolean
  tucked: boolean
  dragging: boolean
  modalOpen: boolean
  /**
   * 仅表示用户主动打开的收起态交互浮卡（如 Orca 任务速览微卡）。
   * 严禁传入打包条、通知脉冲、待审批/等待回答、邮件验证码、截图识字、复制/音量回执等被动状态。
   */
  interactiveOverlay?: boolean
  barVisible: boolean
}

export interface CapsuleBaseRectInput {
  stageWidth: number
  capsuleWidth: number
  capsuleHeight: number
  anchor: 'left' | 'center' | 'right'
  topInset: number
}

export interface DodgeStageWidthInput {
  avoidFullscreen: boolean
  capsuleWidth: number
  anchor: 'left' | 'center' | 'right'
  availableWidth: number
  maxStageWidth?: number
}

export interface LogicalRect {
  x: number
  y: number
  width: number
  height: number
}

export interface LogicalPoint {
  x: number
  y: number
}

export interface HoverExpandGateInput {
  avoidFullscreen: boolean
  expanded: boolean
  tucked: boolean
  isDesktop: boolean
  dodgeMode: DodgeMode
  domApproach: ApproachSide
}

/** 构造默认空闲避让状态。 */
export function idleDodgeState(): DodgeStatePayload {
  return {
    mode: 'idle',
    offsetPx: 0,
    approach: 'none',
    passthrough: false,
    allowBottomHover: false,
    stateSeq: 0
  }
}

/**
 * 校验后端 `island-dodge-state` 单调序号：
 * - 未携带序号或为 0（如旧版/测试载荷）放行；
 * - 携带正序号时仅接受严格大于 `lastSeq` 的更新，彻底丢弃并发乱序旧事件。
 */
export function shouldAcceptDodgeStateSeq(nextSeq: number | undefined, lastSeq: number): boolean {
  if (nextSeq === undefined || nextSeq === 0) return true
  return nextSeq > lastSeq
}

/**
 * 判断当前是否允许激活光标避让与方向门控。
 * 严格限定仅在 avoidFullscreen === false 且收起态胶囊可见且无浮层/拖拽时开启。
 */
export function shouldEnableCursorDodge(input: DodgeEnableInput): boolean {
  if (input.avoidFullscreen) return false
  if (input.expanded || input.tucked) return false
  if (input.dragging || input.modalOpen || input.interactiveOverlay) return false
  return input.barVisible
}

/**
 * 计算收起态胶囊在 BAR 舞台内的未偏移逻辑基准矩形。
 * 纯几何推导，永不受避让位移 transform 污染，防止出现坐标自激漂移。
 */
export function computeCapsuleBaseRect(input: CapsuleBaseRectInput): LogicalRect {
  const stageW = Math.max(1, input.stageWidth)
  const width = Math.max(1, Math.min(stageW, input.capsuleWidth))
  const height = Math.max(1, input.capsuleHeight)
  const rawX = input.anchor === 'left'
    ? 0
    : input.anchor === 'right'
      ? Math.max(0, stageW - width)
      : Math.max(0, (stageW - width) / 2)
  return {
    x: Math.round(rawX),
    y: Math.max(0, Math.round(input.topInset)),
    width: Math.round(width),
    height: Math.round(height)
  }
}

/**
 * 前端 DOM 级进入方向分类（用于浏览器预览降级与桌面端首帧防竞态保护）。
 * 仅当鼠标明确从胶囊底边下方向上穿过底边进入，且不是左下/右下极平缓横扫时返回 'bottom'。
 */
export function classifyDomApproach(
  prev: LogicalPoint | null,
  enter: LogicalPoint,
  capsule: LogicalRect
): ApproachSide {
  const left = capsule.x
  const right = capsule.x + capsule.width
  const top = capsule.y
  const bottom = capsule.y + capsule.height

  if (prev) {
    const dx = enter.x - prev.x
    const dy = enter.y - prev.y
    // 从底边下方向上进入
    if (prev.y >= bottom - 1 && dy < 0) {
      // 计算穿过底边时的交点横坐标，过滤从左下/右下平缓擦入侧边的情况
      const t = Math.abs(dy) > 0.001 ? (bottom - prev.y) / dy : 1
      const crossX = prev.x + dx * Math.max(0, Math.min(1, t))
      const insideBottomEdge = crossX >= left + 2 && crossX <= right - 2
      const steepEnough = prev.x >= left && prev.x <= right
        ? (-dy) * 2 >= Math.abs(dx)
        : (-dy) >= Math.abs(dx)
      if (insideBottomEdge && steepEnough) {
        return 'bottom'
      }
      if (dx > 0) return 'left'
      if (dx < 0) return 'right'
    }
    if (prev.x <= left + 1 && dx > 0) return 'left'
    if (prev.x >= right - 1 && dx < 0) return 'right'
    if (prev.y <= top + 1 && dy > 0) return 'top'
    if (Math.abs(dx) > Math.abs(dy)) {
      return dx > 0 ? 'left' : 'right'
    }
    if (dy < 0) return 'bottom'
    if (dy > 0) return 'top'
    return 'none'
  }

  // 无前序轨迹点时的边缘启发式：仅贴近底边且远离左右边缘才视为底部上滑。
  const distLeft = Math.abs(enter.x - left)
  const distRight = Math.abs(right - enter.x)
  const distBottom = Math.abs(bottom - enter.y)
  const distTop = Math.abs(enter.y - top)
  const sideGuard = Math.min(12, capsule.width * 0.12)
  if (distBottom <= 8 && distLeft >= sideGuard && distRight >= sideGuard && distBottom <= distTop) {
    return 'bottom'
  }
  if (distLeft <= distRight && distLeft <= 12) return 'left'
  if (distRight < distLeft && distRight <= 12) return 'right'
  if (distTop <= 6) return 'top'
  return 'none'
}

/**
 * 悬停展开方向门控：
 * - avoidFullscreen === true：100% 沿用既有悬停逻辑；
 * - avoidFullscreen === false 且处于收起胶囊态：严禁横向/顶部误展开，仅底部上滑允许展开。
 */
export function shouldAllowHoverExpand(input: HoverExpandGateInput): boolean {
  if (input.avoidFullscreen) return true
  if (input.expanded || input.tucked) return true
  if (input.dodgeMode === 'slide-away' || input.dodgeMode === 'passthrough') return false
  if (input.isDesktop) {
    return input.dodgeMode === 'bottom-hover-allowed' || input.domApproach === 'bottom'
  }
  return input.domApproach === 'bottom'
}

/**
 * 计算滑开后的 HRGN 安全坐标（严格钳制在舞台宽度 [0, stageWidth] 内），
 * 避免向 Rust `set_bar_size` 上报越界区域导致更新失败。
 */
export function clampDodgedRegionX(
  baseX: number,
  regionWidth: number,
  stageWidth: number,
  offsetPx: number
): number {
  const maxX = Math.max(0, Math.floor(stageWidth - regionWidth))
  const targetX = Math.round(baseX + offsetPx)
  return Math.max(0, Math.min(maxX, targetX))
}

/**
 * 计算在舞台宽度内钳制后的有效水平避让偏移量（逻辑像素）：
 * 当 `SlideAway` 偏移期间胶囊宽度动态增大时，使 CSS `translate3d`、Win32 HRGN 与 Rust 状态机保持 100% 同频零错位。
 */
export function clampDodgeOffsetPx(
  baseX: number,
  regionWidth: number,
  stageWidth: number,
  offsetPx: number
): number {
  if (offsetPx === 0) return 0
  const safeW = Math.max(1, Math.min(stageWidth, regionWidth))
  const targetX = clampDodgedRegionX(baseX, safeW, stageWidth, offsetPx)
  return targetX - Math.round(baseX)
}

/**
 * 计算 `SlideAway <-> Idle` 滑行过渡期的确定性水平并集 HRGN 包络（覆盖原位、当前/前次偏移位及可选回弹过冲边距），
 * 避免在弹簧补间途中读取半途 `getBoundingClientRect()` 或因微阻尼回弹造成硬裁切。
 */
export function computeDodgeReturnEnvelope(
  base: LogicalRect,
  stageWidth: number,
  prevOffsetPx: number,
  overshootPadPx = 0
): LogicalRect {
  const safeW = Math.max(1, Math.min(stageWidth, base.width))
  const pad = Math.max(0, Math.round(overshootPadPx))
  const baseX = clampDodgedRegionX(base.x, safeW, stageWidth, 0)
  const shiftedX = clampDodgedRegionX(base.x, safeW, stageWidth, prevOffsetPx)
  const left = Math.max(0, Math.min(baseX, shiftedX) - pad)
  const right = Math.min(stageWidth, Math.max(baseX + safeW, shiftedX + safeW) + pad)
  return {
    x: left,
    y: base.y,
    width: Math.max(1, right - left),
    height: Math.max(1, base.height)
  }
}

/**
 * 计算收起态 `geometryMoving`（如打包副条显隐导致高度变化）期间的 HRGN 区域：
 * 稳态躲避时仅覆盖滑开后的偏移位（绝不覆盖原居中位，确保顶部标签持续可点）；
 * 滑行过渡或回弹归位途中返回起止位并集包络（归位时带可选过冲保护边距）。
 */
export interface DodgedMovingEnvelopeInput {
  stageWidth: number
  stageHeight: number
  anchor: 'left' | 'center' | 'right'
  envWidth: number
  envHeight: number
  effectiveOffsetPx: number
  sliding: boolean
  visualActive: boolean
  envelopeBounds?: { minOffsetPx: number; maxOffsetPx: number }
  overshootPadPx?: number
}

export interface DodgedMovingEnvelopeResult {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

export function computeDodgedMovingEnvelope(
  input: DodgedMovingEnvelopeInput
): DodgedMovingEnvelopeResult {
  const safeStageW = Math.max(1, Math.ceil(input.stageWidth))
  const safeStageH = Math.max(1, Math.ceil(input.stageHeight))
  const w = Math.min(safeStageW, Math.max(1, Math.ceil(input.envWidth)))
  const h = Math.min(safeStageH, Math.max(1, Math.ceil(input.envHeight)))
  const baseX =
    input.anchor === 'left'
      ? 0
      : input.anchor === 'right'
        ? Math.max(0, safeStageW - w)
        : Math.max(0, Math.round((safeStageW - w) / 2))

  if (!input.sliding && !input.visualActive && input.effectiveOffsetPx === 0) {
    return { x: baseX, y: 0, width: Math.min(w, safeStageW - baseX), height: h, radius: 0 }
  }

  if (input.sliding || (input.visualActive && input.effectiveOffsetPx === 0)) {
    const minOff = input.envelopeBounds
      ? input.envelopeBounds.minOffsetPx
      : Math.min(0, input.effectiveOffsetPx)
    const maxOff = input.envelopeBounds
      ? input.envelopeBounds.maxOffsetPx
      : Math.max(0, input.effectiveOffsetPx)
    const pad =
      input.effectiveOffsetPx === 0 ? Math.max(0, Math.round(input.overshootPadPx ?? 0)) : 0
    const leftX = clampDodgedRegionX(baseX, w, safeStageW, minOff)
    const rightX = clampDodgedRegionX(baseX, w, safeStageW, maxOff)
    const left = Math.max(0, Math.min(leftX, rightX) - pad)
    const right = Math.min(safeStageW, Math.max(leftX + w, rightX + w) + pad)
    return { x: left, y: 0, width: Math.max(1, right - left), height: h, radius: 0 }
  }

  const shiftedX = clampDodgedRegionX(baseX, w, safeStageW, input.effectiveOffsetPx)
  return { x: shiftedX, y: 0, width: Math.min(w, safeStageW - shiftedX), height: h, radius: 0 }
}

/**
 * 计算启用方案 A 水平避让时，BAR 透明舞台所需的最小偶数逻辑宽度：
 * - `center` 锚点左右两侧各预留 `ceilEven(capsuleWidth + 24)` 滑行通道，确保左右移入都能真正滑开让出原胶囊；
 * - `left` / `right` 锚点向屏幕内侧单向预留 `ceilEven(capsuleWidth + 24)` 滑行通道；
 * - 透明舞台始终由 Win32 HRGN 仅裁出实际胶囊轮廓，其余区域 100% 透传桌面；
 * - `avoidFullscreen === true` 时返回 0，保持原有紧凑定帧舞台。
 */
export function computeDodgeStageMinWidth(input: DodgeStageWidthInput): number {
  if (input.avoidFullscreen) return 0
  const maxAllowed = Math.max(140, Math.floor(Math.min(input.maxStageWidth ?? 2400, input.availableWidth) / 2) * 2)
  const capW = Math.max(1, Math.ceil(input.capsuleWidth))
  const rawSlide = Math.ceil(capW + 24)
  const slide = rawSlide % 2 === 0 ? rawSlide : rawSlide + 1
  const needed = input.anchor === 'center' ? capW + slide * 2 : capW + slide
  const neededEven = needed % 2 === 0 ? needed : needed + 1
  return Math.min(maxAllowed, neededEven)
}
