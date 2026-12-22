/**
 * 便签条目「⋯」/ 右键操作菜单智能定位纯函数（无 DOM 依赖，便于单测）。
 *
 * 严格将菜单钳制在给定可见容器边界（如灵动岛 Win32 HRGN 安全内区或独立便签窗内）中，
 * 下方空间不足时自动向上翻转并同步切换 transformOrigin，保证「添加备注 / 上移 / 下移 / 删除」完整露出。
 */

export interface StickyMenuBounds {
  left: number
  top: number
  right: number
  bottom: number
}

export interface StickyMenuAnchorRect {
  left: number
  top: number
  right: number
  bottom: number
}

export interface StickyMenuPositionInput {
  anchorRect: StickyMenuAnchorRect | null
  clientX: number
  clientY: number
  menuWidth: number
  menuHeight: number
  bounds: StickyMenuBounds
  gap?: number
  margin?: number
}

export interface StickyMenuPosition {
  left: number
  top: number
  placement: 'bottom' | 'top'
  transformOrigin: string
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.min(Math.max(value, min), max)
}

export function computeStickyMenuPosition(input: StickyMenuPositionInput): StickyMenuPosition {
  const gap = input.gap ?? 4
  const margin = input.margin ?? 8
  const { anchorRect, clientX, clientY, bounds } = input
  const menuW = Math.max(0, input.menuWidth)
  const menuH = Math.max(0, input.menuHeight)

  const minLeft = bounds.left + margin
  const maxLeft = Math.max(minLeft, bounds.right - margin - menuW)
  const minTop = bounds.top + margin
  const maxTop = Math.max(minTop, bounds.bottom - margin - menuH)

  let left: number
  let horizontalOrigin: 'left' | 'right'
  if (anchorRect) {
    // 按钮触发默认右对齐触发按钮右缘
    const preferredRightAligned = anchorRect.right - menuW
    left = clamp(preferredRightAligned, minLeft, maxLeft)
    horizontalOrigin = 'right'
  } else {
    // 右键触发优先在指针右侧展开，放不下时左翻
    const rightSpace = bounds.right - margin - (clientX + gap)
    if (rightSpace >= menuW) {
      left = clamp(clientX + gap, minLeft, maxLeft)
      horizontalOrigin = 'left'
    } else {
      left = clamp(clientX - menuW - gap, minLeft, maxLeft)
      horizontalOrigin = 'right'
    }
  }

  const belowTop = anchorRect ? anchorRect.bottom + gap : clientY + gap
  const aboveTop = anchorRect ? anchorRect.top - menuH - gap : clientY - menuH - gap
  const spaceBelow = bounds.bottom - margin - (anchorRect ? anchorRect.bottom + gap : clientY + gap)
  const spaceAbove = (anchorRect ? anchorRect.top - gap : clientY - gap) - (bounds.top + margin)

  let placement: 'bottom' | 'top' = 'bottom'
  let top = belowTop
  if (belowTop + menuH > bounds.bottom - margin) {
    if (spaceAbove >= menuH || spaceAbove >= spaceBelow) {
      placement = 'top'
      top = aboveTop
    }
  }

  const clampedTop = clamp(top, minTop, maxTop)
  const transformOrigin = placement === 'top' ? `bottom ${horizontalOrigin}` : `top ${horizontalOrigin}`

  return {
    left: Math.round(left),
    top: Math.round(clampedTop),
    placement,
    transformOrigin
  }
}
