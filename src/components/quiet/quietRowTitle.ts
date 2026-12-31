/**
 * 安静列表行内容层悬停提示匹配（纯函数，无样式依赖，便于单测）。
 * 列表行的内容层默认 pointer-events: none，由点击层统一承接鼠标事件；
 * 这里按指针坐标找到最内层带 title 的文本元素并同步给点击层，未命中时回退到行级 title。
 */
export interface QuietTitleCandidate {
  title: string
  rect: { left: number; right: number; top: number; bottom: number }
}

/** 根据指针坐标匹配内容层最内层带 title 的元素，未命中时回退到行级 title。 */
export function resolveQuietHitTitle(
  candidates: ReadonlyArray<QuietTitleCandidate>,
  clientX: number,
  clientY: number,
  fallback?: string
): string | undefined {
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const item = candidates[i]
    if (!item.title) continue
    const { left, right, top, bottom } = item.rect
    if (right - left <= 0 || bottom - top <= 0) continue
    if (clientX >= left && clientX <= right && clientY >= top && clientY <= bottom) {
      return item.title
    }
  }
  return fallback
}
