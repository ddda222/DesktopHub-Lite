import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * 磁吸滑行高亮背景块 Hook（纯 React + CSS，免疫父容器 transform 缩放）：
 * - 精确同步目标选项的 offsetLeft / offsetWidth / offsetHeight / offsetTop，确保与选中行 100% 等宽对齐；
 * - 监听容器 ResizeObserver，滚动条出现/消失或窗口缩放后自动重新对齐；
 * - 首次打开 0ms 瞬落到位，鼠标/键盘切换选项时 180ms 强缓出平滑滑行。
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
  const activeTargetRef = useRef<HTMLElement | null>(null)

  const syncGeometry = (pill: HTMLSpanElement, target: HTMLElement) => {
    pill.style.left = `${target.offsetLeft}px`
    pill.style.right = 'auto'
    pill.style.width = `${target.offsetWidth}px`
    pill.style.height = `${target.offsetHeight}px`
    pill.style.transform = `translate3d(0, ${target.offsetTop}px, 0)`
  }

  useLayoutEffect(() => {
    const pill = pillRef.current
    const container = containerRef.current
    if (!pill || !container || !open) {
      settledRef.current = false
      activeTargetRef.current = null
      if (pill) pill.style.opacity = '0'
      return
    }
    if (activeKey === null || activeKey === -1) {
      activeTargetRef.current = null
      pill.style.opacity = '0'
      return
    }
    const target = container.querySelector<HTMLElement>(activeSelector)
    if (!target) {
      activeTargetRef.current = null
      pill.style.opacity = '0'
      return
    }
    activeTargetRef.current = target
    const instant = reducedMotion || !settledRef.current
    pill.style.transition = instant
      ? 'none'
      : 'transform 180ms var(--ease-out), opacity 120ms var(--ease-out)'
    syncGeometry(pill, target)
    pill.style.opacity = '1'
    if (instant && !reducedMotion) {
      void pill.offsetHeight
      pill.style.transition = ''
    }
    settledRef.current = true
  }, [containerRef, activeKey, activeSelector, open, reducedMotion])

  useEffect(() => {
    const container = containerRef.current
    if (!open || !container || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      const pill = pillRef.current
      const target = activeTargetRef.current
      if (!pill || !target || !container.contains(target)) return
      syncGeometry(pill, target)
    })
    ro.observe(container)
    return () => {
      ro.disconnect()
    }
  }, [containerRef, open])

  return pillRef
}
