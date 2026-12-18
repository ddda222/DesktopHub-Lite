/**
 * 灵动岛展开态右键菜单定位、输入区豁免与启动台拖拽排序纯函数模块。
 *
 * 抽离为无框架依赖的纯函数，确保可在 scripts/verify-state.mjs 中做完备的单元测试。
 */

export interface ContextMenuPadding {
  top: number
  right: number
  bottom: number
  left: number
}

export interface ContextMenuPositionInput {
  /** 指针相对于承载容器左上角的 X 坐标 */
  anchorX: number
  /** 指针相对于承载容器左上角的 Y 坐标 */
  anchorY: number
  /** 承载容器（展开面板壳体）实际宽度 */
  containerWidth: number
  /** 承载容器（展开面板壳体）实际高度 */
  containerHeight: number
  /** 菜单预估或实测宽度 */
  menuWidth: number
  /** 菜单预估或实测高度 */
  menuHeight: number
  /** 面板内部安全内边距（贴顶刘海需让出左右肩宽，底部需让出拉条热区） */
  padding?: Partial<ContextMenuPadding>
}

export interface ContextMenuPosition {
  left: number
  top: number
  maxWidth: number
  maxHeight: number
  flippedX: boolean
  flippedY: boolean
}

const DEFAULT_PADDING: ContextMenuPadding = {
  top: 8,
  right: 8,
  bottom: 22,
  left: 8
}

function clampValue(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

/**
 * 在展开面板壳体（Win32 HRGN 裁剪安全边界）内部计算自绘右键菜单位置。
 * 支持右/下边缘自动反向翻转（Flip）与安全边界夹紧（Clamp），并输出安全最大高度，
 * 确保菜单永远不会溢出展开面板而被 Win32 HRGN 裁断。
 */
export function computeContextMenuPosition(input: ContextMenuPositionInput): ContextMenuPosition {
  const pad: ContextMenuPadding = {
    top: input.padding?.top ?? DEFAULT_PADDING.top,
    right: input.padding?.right ?? DEFAULT_PADDING.right,
    bottom: input.padding?.bottom ?? DEFAULT_PADDING.bottom,
    left: input.padding?.left ?? DEFAULT_PADDING.left
  }

  const minX = Math.max(0, pad.left)
  const maxX = Math.max(minX, input.containerWidth - Math.max(0, pad.right))
  const minY = Math.max(0, pad.top)
  const maxY = Math.max(minY, input.containerHeight - Math.max(0, pad.bottom))

  // 严格不超过实际可用盒宽高，防止极矮容器下 maxHeight 突破下边界侵占底部拉条热区。
  const maxWidth = Math.max(0, Math.floor(maxX - minX))
  const maxHeight = Math.max(0, Math.floor(maxY - minY))
  const effW = Math.min(Math.max(0, input.menuWidth), maxWidth)
  const effH = Math.min(Math.max(0, input.menuHeight), maxHeight)

  let left = input.anchorX
  let flippedX = false
  if (left + effW > maxX) {
    left = input.anchorX - effW
    flippedX = true
  }
  left = clampValue(left, minX, maxX - effW)

  let top = input.anchorY
  let flippedY = false
  if (top + effH > maxY) {
    top = input.anchorY - effH
    flippedY = true
  }
  top = clampValue(top, minY, maxY - effH)

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxWidth,
    maxHeight,
    flippedX,
    flippedY
  }
}

export interface ContextTargetLike {
  tagName?: string
  isContentEditable?: boolean
  closest?: (selector: string) => unknown
}

const EDITABLE_CONTEXT_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]'

/**
 * 判断右键触发目标是否位于可编辑输入控件内。
 * 命中时应放行系统原生右键菜单，保留正常的复制/粘贴/剪切体验。
 */
export function isEditableContextTarget(target: ContextTargetLike | EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const candidate = target as ContextTargetLike
  if (candidate.isContentEditable) return true
  const tag = typeof candidate.tagName === 'string' ? candidate.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (typeof candidate.closest === 'function') {
    return Boolean(candidate.closest(EDITABLE_CONTEXT_SELECTOR))
  }
  return false
}

/**
 * 启动台拖拽排序映射纯函数（锚点插入法）：
 * - 在「全部」视图下：直接将 fromId 精准移至 toId 锚点之前（前移）或之后（后移）；
 * - 在「具体分类」视图下：将 fromId 在全局 apps 数组中精准移动到目标同分类锚点 toId 的前/后位置，
 *   保持所有其他分类与隐藏应用的相对顺序完全不变，确保切回「全部」与留在该分类顺序一致。
 */
export function computeReorderedAppIds(
  allIds: readonly string[],
  visibleIds: readonly string[],
  fromId: string,
  toId: string
): string[] | null {
  if (!fromId || !toId || fromId === toId) return null
  const fromVisIdx = visibleIds.indexOf(fromId)
  const toVisIdx = visibleIds.indexOf(toId)
  if (fromVisIdx < 0 || toVisIdx < 0 || fromVisIdx === toVisIdx) return null

  const next = [...allIds]
  const fromGlobalIdx = next.indexOf(fromId)
  if (fromGlobalIdx < 0 || !next.includes(toId)) return null

  next.splice(fromGlobalIdx, 1)
  const toGlobalIdx = next.indexOf(toId)
  if (toGlobalIdx < 0) return null

  const insertAt = fromVisIdx < toVisIdx ? toGlobalIdx + 1 : toGlobalIdx
  next.splice(insertAt, 0, fromId)
  return next
}

/** 判断指针位移是否超过启动台拖拽防误触阈值（严格大于 6px）。 */
export function exceedsAppDragThreshold(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
  thresholdPx = 6
): boolean {
  return Math.hypot(currentX - startX, currentY - startY) > thresholdPx
}
