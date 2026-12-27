/**
 * 共享滑动页签底线指示器纯逻辑工具（零 React 依赖，便于 Node 单测直接实测）：
 * - 使用免疫父级 transform 的 offsetLeft / offsetWidth 布局坐标测量；
 * - 首次挂载 0ms 瞬落，页签切换时 220ms 强缓出丝滑滑过；
 * - 严格显式列出 transform / width / opacity 过渡属性，禁止 transition: all。
 */

export interface SlidingIndicatorRect {
  left: number
  width: number
}

export interface SlidingIndicatorStyleOptions {
  animate: boolean
  reducedMotion: boolean
}

export type SlidingTabKey = string | number | null | undefined | false

export const SLIDING_TAB_EASING = 'cubic-bezier(0.16, 1, 0.3, 1)'
export const SLIDING_TAB_DURATION_CSS = 'var(--tab-slide-dur, var(--seg-dur, 220ms))'
export const SLIDING_TAB_SLIDE_WINDOW_MS = 260

export interface ResolveSlidingIndicatorAnimateParams {
  prevKey: SlidingTabKey
  nextKey: SlidingTabKey
  reducedMotion: boolean
  withinSlideWindow: boolean
  isResizeEvent?: boolean
  containerWidthDelta?: number
}

/**
 * 统一裁决底线指示器是否应保持滑动过渡：
 * - 减弱动效恒为 false；
 * - 页签切换同帧（即使 measureKey 同步变更）走 shouldAnimateSlidingIndicator；
 * - 滑行窗口内遇角标/布局更新保持 true 平滑改道，禁止打断变瞬移；
 * - 稳态缩放或静态重测返回 false，0ms 贴齐。
 */
export function resolveSlidingIndicatorAnimate(
  params: ResolveSlidingIndicatorAnimateParams
): boolean {
  const {
    prevKey,
    nextKey,
    reducedMotion,
    withinSlideWindow,
    isResizeEvent = false,
    containerWidthDelta = 0
  } = params
  if (reducedMotion) return false
  if (prevKey !== nextKey) {
    return shouldAnimateSlidingIndicator(prevKey, nextKey, false)
  }
  if (withinSlideWindow) return true
  if (isResizeEvent && Math.abs(containerWidthDelta) < 2) return false
  return false
}

/** 判断页签标识是否有效（null / undefined / false 视为无选中页签）。 */
export function isSlidingTabKeyPresent(key: SlidingTabKey): boolean {
  return key !== null && key !== undefined && key !== false
}

/** 仅当切换前后均有有效页签且值不同、且未启用减弱动效时播放滑动过渡。 */
export function shouldAnimateSlidingIndicator(
  prevKey: SlidingTabKey,
  nextKey: SlidingTabKey,
  reducedMotion: boolean
): boolean {
  if (reducedMotion) return false
  return isSlidingTabKeyPresent(prevKey) && isSlidingTabKeyPresent(nextKey) && prevKey !== nextKey
}

/** 生成滑动底线指示器的纯合成层内联样式（显式声明过渡属性，杜绝 transition: all）。 */
export function computeSlidingIndicatorStyle(
  rect: SlidingIndicatorRect | null,
  options: SlidingIndicatorStyleOptions
): Record<string, string | number> {
  const { animate, reducedMotion } = options
  if (!rect) {
    return {
      opacity: 0,
      pointerEvents: 'none',
      transition: reducedMotion ? 'none' : 'opacity var(--dur-fast, 120ms) ease'
    }
  }
  const canSlide = !reducedMotion && animate
  return {
    opacity: 1,
    width: `${rect.width}px`,
    transform: `translate3d(${rect.left}px, 0, 0)`,
    pointerEvents: 'none',
    transition: canSlide
      ? `transform ${SLIDING_TAB_DURATION_CSS} ${SLIDING_TAB_EASING}, width ${SLIDING_TAB_DURATION_CSS} ${SLIDING_TAB_EASING}, opacity var(--dur-fast, 120ms) ease`
      : 'none'
  }
}

/**
 * 读取目标页签相对容器的纯布局横向坐标与宽度（免疫父级 transform: scale / translate 失真）。
 * 仅在非同 offsetParent 且无法沿 offsetParent 链直达容器时兜底 getBoundingClientRect。
 */
export function measureTabOffsetWithinContainer(
  target: HTMLElement,
  container: HTMLElement
): SlidingIndicatorRect | null {
  const width = target.offsetWidth
  if (width < 2) return null

  let left = 0
  let node: HTMLElement | null = target
  let reachedContainer = false

  while (node) {
    if (node === container) {
      reachedContainer = true
      break
    }
    left += node.offsetLeft
    const parent: Element | null = node.offsetParent
    if (parent instanceof HTMLElement) {
      if (parent !== container) {
        left += parent.clientLeft
      }
      node = parent
    } else {
      break
    }
  }

  if (!reachedContainer) {
    if (target.offsetParent && target.offsetParent === container.offsetParent) {
      left = target.offsetLeft - container.offsetLeft - container.clientLeft
    } else {
      const containerBox = container.getBoundingClientRect()
      const targetBox = target.getBoundingClientRect()
      if (targetBox.width < 2) return null
      return {
        left: Math.round((targetBox.left - containerBox.left - container.clientLeft) * 10) / 10,
        width: Math.round(targetBox.width * 10) / 10
      }
    }
  }

  return {
    left: Math.round(left * 10) / 10,
    width: Math.round(width * 10) / 10
  }
}
