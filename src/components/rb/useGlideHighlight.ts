import { useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * 磁吸滑行高亮背景块 Hook（纯 React + CSS，免疫父容器 transform 缩放）：
 * - 首次打开 0ms 瞬落到位，鼠标/键盘切换选项时 180ms 强缓出平滑滑行；
 * - 离开或无高亮项时淡出，仅操作单个叶节点 style，零子树样式重算。
 */
export function useGlideHighlight(
  containerRef: RefObject<HTMLElement | null>,
  activeKey: number | string | null,
  activeSelector: string,
  open: boolean,
  reducedMotion: boolean
): RefObject<HTMLSpanElement | null> {
  const pillRef = useRef<HTMLSpanElement | null>(null)
  const settledRef = useRef(false)

  useLayoutEffect(() => {
    const pill = pillRef.current
    const container = containerRef.current
    if (!pill || !container || !open) {
      settledRef.current = false
      if (pill) pill.style.opacity = '0'
      return
    }
    if (activeKey === null || activeKey === -1) {
      pill.style.opacity = '0'
      return
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      pill.style.opacity = '0'
      return
    }
    const top = target.offsetTop
    const height = target.offsetHeight
    const instant = reducedMotion || !settledRef.current
    pill.style.transition = instant
      ? 'none'
      : 'transform 180ms var(--ease-out), opacity 120ms var(--ease-out)'
    pill.style.height = `${height}px`
    pill.style.transform = `translate3d(0, ${top}px, 0)`
    pill.style.opacity = '1'
    if (instant && !reducedMotion) {
      void pill.offsetHeight
      pill.style.transition = ''
    }
    settledRef.current = true
  }, [containerRef, activeKey, activeSelector, open, reducedMotion])

  return pillRef
}
