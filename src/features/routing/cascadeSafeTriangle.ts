/**
 * 级联菜单安全三角区纯几何与轨迹判定（零 DOM 依赖，兼容向右展开与向左翻转展开）：
 * - 以光标上一帧位置为顶点，连向子菜单靠近父菜单一侧的上下两角围成三角形；
 * - 只要光标仍处于三角形内且朝子菜单移动，沿途路过的父菜单行不高亮、不切换；
 * - 配合 220ms 切换防抖与 1200ms 停留兜底，防止用户停住不动时永久无响应。
 */

export interface CascadePoint {
  x: number
  y: number
}

export interface CascadeRect {
  left: number
  right: number
  top: number
  bottom: number
}

function crossProduct(a: CascadePoint, b: CascadePoint, c: CascadePoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** 判定点 p 是否落在顶点为 a、b、c 的闭三角形内（含边界容差）。 */
export function isPointInTriangle(
  p: CascadePoint,
  a: CascadePoint,
  b: CascadePoint,
  c: CascadePoint,
  epsilon = 0.5
): boolean {
  const d1 = crossProduct(p, a, b)
  const d2 = crossProduct(p, b, c)
  const d3 = crossProduct(p, c, a)
  const hasNeg = d1 < -epsilon || d2 < -epsilon || d3 < -epsilon
  const hasPos = d1 > epsilon || d2 > epsilon || d3 > epsilon
  return !(hasNeg && hasPos)
}

/** 根据子菜单展开方向构造安全三角区三个顶点。 */
export function buildCascadeSafeTriangle(
  prevCursor: CascadePoint,
  submenuRect: CascadeRect,
  side: 'right' | 'left',
  verticalPad = 6
): [CascadePoint, CascadePoint, CascadePoint] {
  const edgeX = side === 'right' ? submenuRect.left : submenuRect.right
  const topCorner: CascadePoint = { x: edgeX, y: submenuRect.top - verticalPad }
  const bottomCorner: CascadePoint = { x: edgeX, y: submenuRect.bottom + verticalPad }
  return [prevCursor, topCorner, bottomCorner]
}

/** 判断光标是否正从上一帧斜向移向子菜单（安全区保护条件）。 */
export function isCursorMovingTowardSubmenu(
  prevCursor: CascadePoint | null,
  currentCursor: CascadePoint,
  submenuRect: CascadeRect | null,
  side: 'right' | 'left' = 'right'
): boolean {
  if (!prevCursor || !submenuRect) return false
  // 若光标未向子菜单一侧推进（或纯垂直/远离），不触发安全三角区保护
  const dx = currentCursor.x - prevCursor.x
  if (side === 'right' && dx <= 0) return false
  if (side === 'left' && dx >= 0) return false
  // 若光标已越过贴近边进入子菜单内部区域，保护立刻解除
  if (
    currentCursor.y >= submenuRect.top &&
    currentCursor.y <= submenuRect.bottom &&
    ((side === 'right' && currentCursor.x >= submenuRect.left) ||
      (side === 'left' && currentCursor.x <= submenuRect.right))
  ) {
    return false
  }
  const [a, b, c] = buildCascadeSafeTriangle(prevCursor, submenuRect, side)
  return isPointInTriangle(currentCursor, a, b, c)
}

export const CASCADE_SWITCH_DELAY_MS = 220
export const CASCADE_STALE_TIMEOUT_MS = 1200
