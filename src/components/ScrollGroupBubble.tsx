/**
 * 分组长列表拖动/快滚日期位置气泡（零静息 rAF、停止 550ms 平滑淡出）：
 * - 真实滚动模式：监听容器 scroll，定位顶部可见的 `[data-scroll-group]` 分组标签；
 * - 分页滚轮模式：响应外部 `activitySeq` / `activeLabel`，适配剪贴板分页长列表。
 */
import { useEffect, useRef, type RefObject } from 'react'

/** 将毫秒时间戳格式化为紧凑日期分组标签（「今天」「昨天」「M月D日」「YYYY年M月」）。 */
export function formatScrollDateGroup(timestampMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return ''
  const target = new Date(timestampMs)
  const now = new Date(nowMs)
  if (Number.isNaN(target.getTime()) || Number.isNaN(now.getTime())) return ''

  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()

  if (sameDay(target, now)) return '今天'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(target, yesterday)) return '昨天'
  if (target.getFullYear() === now.getFullYear()) {
    return `${target.getMonth() + 1}月${target.getDate()}日`
  }
  return `${target.getFullYear()}年${target.getMonth() + 1}月`
}

export interface ScrollGroupBubbleProps {
  /** 真实滚动模式：绑定的原生滚动容器 */
  scrollRef?: RefObject<HTMLElement | null>
  /** 真实滚动模式：分组节点选择器（默认 [data-scroll-group]） */
  itemSelector?: string
  /** 是否正在拖拽悬浮滚动条滑块 */
  dragging?: boolean
  /** 分页滚轮模式：当前页首条所属分组文案 */
  activeLabel?: string
  /** 分页滚轮模式：0..1 的纵向指示比例 */
  progress?: number
  /** 分页滚轮模式：每次翻页递增的序号 */
  activitySeq?: number
  /** 停止滚动后延迟淡出时间（毫秒，默认 550） */
  hideDelayMs?: number
  reducedMotion?: boolean
  className?: string
}

export function ScrollGroupBubble({
  scrollRef,
  itemSelector = '[data-scroll-group]',
  dragging = false,
  activeLabel,
  progress = 0,
  activitySeq = 0,
  hideDelayMs = 550,
  reducedMotion = false,
  className = ''
}: ScrollGroupBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement | null>(null)
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevScrollTopRef = useRef(0)
  const lastScrollAtRef = useRef(0)
  const lastSeqRef = useRef(activitySeq)

  const clearTimer = () => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current)
      hideTimerRef.current = null
    }
  }

  // 真实滚动模式（命令式直写 DOM，零滚动期 React 重渲染）
  useEffect(() => {
    if (!scrollRef) return undefined
    const scroller = scrollRef.current
    const bubble = bubbleRef.current
    if (!scroller || !bubble) return undefined

    prevScrollTopRef.current = scroller.scrollTop

    let rafId: number | null = null
    let pendingForce = false
    let lastLabel = ''
    let lastTopY = Number.NaN
    let lastVisible = bubble.dataset.visible ?? 'false'
    let lastTransition = bubble.style.transition

    const ensureTextNode = (label: string) => {
      if (label === lastLabel) return
      lastLabel = label
      const first = bubble.firstChild
      // 复用单一 Text 节点只改 data，避免每次 textContent 赋值删插节点穿透祖先 :has() 触发全岛样式重算
      if (first && first.nodeType === Node.TEXT_NODE && !first.nextSibling) {
        ;(first as Text).data = label
      } else {
        bubble.textContent = label
      }
    }

    const setVisible = (next: 'true' | 'false') => {
      if (lastVisible === next) return
      lastVisible = next
      bubble.dataset.visible = next
    }

    const scheduleHide = () => {
      clearTimer()
      hideTimerRef.current = setTimeout(() => {
        if (bubbleRef.current) {
          lastVisible = 'false'
          bubbleRef.current.dataset.visible = 'false'
        }
        hideTimerRef.current = null
      }, hideDelayMs)
    }

    const resolveTopGroup = (): string => {
      const containerRect = scroller.getBoundingClientRect()
      const probeY = containerRect.top + 10
      const nodes = scroller.querySelectorAll<HTMLElement>(itemSelector)
      let fallback = ''
      for (const node of nodes) {
        const label = node.dataset.scrollGroup?.trim()
        if (!label) continue
        if (!fallback) fallback = label
        const rect = node.getBoundingClientRect()
        if (rect.bottom > probeY) {
          return label
        }
      }
      return fallback
    }

    const showForScroll = (force: boolean) => {
      const maxScroll = scroller.scrollHeight - scroller.clientHeight
      if (maxScroll <= 24) {
        setVisible('false')
        return
      }
      const now = performance.now()
      const delta = Math.abs(scroller.scrollTop - prevScrollTopRef.current)
      const rapid = force || delta >= 20 || (now - lastScrollAtRef.current < 180 && delta > 2)
      prevScrollTopRef.current = scroller.scrollTop
      lastScrollAtRef.current = now
      if (!rapid) return

      const label = resolveTopGroup()
      if (!label) return

      const ratio = Math.min(1, Math.max(0, scroller.scrollTop / Math.max(1, maxScroll)))
      const usableH = Math.max(16, scroller.clientHeight - 30)
      const topY = Math.round(6 + ratio * usableH)

      ensureTextNode(label)
      if (topY !== lastTopY) {
        lastTopY = topY
        bubble.style.top = `${topY}px`
      }
      const nextTransition = reducedMotion ? 'none' : ''
      if (nextTransition !== lastTransition) {
        lastTransition = nextTransition
        bubble.style.transition = nextTransition
      }
      setVisible('true')
      scheduleHide()
    }

    const scheduleShow = (force: boolean) => {
      if (force) pendingForce = true
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        const runForce = pendingForce
        pendingForce = false
        showForScroll(runForce)
      })
    }

    const onScroll = () => scheduleShow(dragging)
    scroller.addEventListener('scroll', onScroll, { passive: true })
    if (dragging) scheduleShow(true)

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      scroller.removeEventListener('scroll', onScroll)
      clearTimer()
    }
  }, [scrollRef, itemSelector, dragging, hideDelayMs, reducedMotion])

  // 分页滚轮模式（供 PagedStrip 驱动的剪贴板长列表）
  useEffect(() => {
    if (scrollRef) return undefined
    const bubble = bubbleRef.current
    if (!bubble) return undefined
    if (activitySeq === lastSeqRef.current) return undefined
    lastSeqRef.current = activitySeq

    const text = (activeLabel ?? '').trim()
    if (!text) return undefined

    const parent = bubble.parentElement
    const usableH = Math.max(16, (parent?.clientHeight ?? 240) - 34)
    const clampedProgress = Math.min(1, Math.max(0, progress))
    const first = bubble.firstChild
    if (first && first.nodeType === Node.TEXT_NODE && !first.nextSibling) {
      const textNode = first as Text
      if (textNode.data !== text) textNode.data = text
    } else {
      bubble.textContent = text
    }
    bubble.style.top = `${Math.round(8 + clampedProgress * usableH)}px`
    bubble.style.transition = reducedMotion ? 'none' : ''
    bubble.dataset.visible = 'true'

    clearTimer()
    hideTimerRef.current = setTimeout(() => {
      if (bubbleRef.current) bubbleRef.current.dataset.visible = 'false'
      hideTimerRef.current = null
    }, hideDelayMs)

    return clearTimer
  }, [scrollRef, activitySeq, activeLabel, progress, hideDelayMs, reducedMotion])

  return (
    <div
      ref={bubbleRef}
      aria-hidden="true"
      data-visible="false"
      className={`dhl-scroll-group-bubble ${className}`.trim()}
    />
  )
}

export default ScrollGroupBubble
