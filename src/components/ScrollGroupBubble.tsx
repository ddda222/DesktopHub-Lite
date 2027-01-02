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

    // 缓存容器尺寸与分组内容区坐标，仅在尺寸变化或子树增删时重测，滚动帧内零强制回流
    let metricsDirty = true
    let cachedMaxScroll = 0
    let cachedClientHeight = 0
    let cachedGroups: Array<{ label: string; bottom: number }> = []
    let latestScrollTop = scroller.scrollTop

    const refreshMetrics = () => {
      const clientH = scroller.clientHeight
      const scrollH = scroller.scrollHeight
      const scrollTop = scroller.scrollTop
      latestScrollTop = scrollTop
      cachedClientHeight = clientH
      cachedMaxScroll = Math.max(0, scrollH - clientH)

      const containerRect = scroller.getBoundingClientRect()
      const nodes = scroller.querySelectorAll<HTMLElement>(itemSelector)
      const nextGroups: Array<{ label: string; bottom: number }> = []
      for (const node of nodes) {
        const label = node.dataset.scrollGroup?.trim()
        if (!label) continue
        const rect = node.getBoundingClientRect()
        nextGroups.push({
          label,
          bottom: rect.bottom - containerRect.top + scrollTop
        })
      }
      cachedGroups = nextGroups
      metricsDirty = false
    }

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

    const resolveTopGroup = (scrollTop: number): string => {
      const len = cachedGroups.length
      if (len === 0) return ''
      const probeY = scrollTop + 10
      // 分组按文档顺序递增，二分查找首个底边落在探测线以下的分组
      let lo = 0
      let hi = len - 1
      let ans = -1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        if (cachedGroups[mid].bottom > probeY) {
          ans = mid
          hi = mid - 1
        } else {
          lo = mid + 1
        }
      }
      return ans >= 0 ? cachedGroups[ans].label : cachedGroups[0].label
    }

    const applyForScroll = (force: boolean) => {
      // 读先于写：所有布局属性读取集中在此，绝不在 scroll 事件中同步读取触发回流
      if (metricsDirty) {
        refreshMetrics()
      } else {
        latestScrollTop = scroller.scrollTop
      }
      if (cachedMaxScroll <= 24) {
        setVisible('false')
        return
      }
      const now = performance.now()
      const delta = Math.abs(latestScrollTop - prevScrollTopRef.current)
      const rapid = force || delta >= 20 || (now - lastScrollAtRef.current < 180 && delta > 2)
      prevScrollTopRef.current = latestScrollTop
      lastScrollAtRef.current = now
      if (!rapid) return

      const label = resolveTopGroup(latestScrollTop)
      if (!label) return

      const ratio = Math.min(1, Math.max(0, latestScrollTop / Math.max(1, cachedMaxScroll)))
      const usableH = Math.max(16, cachedClientHeight - 30)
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
        applyForScroll(runForce)
      })
    }

    // scroll 事件内绝不读取任何布局属性，统一合并到 rAF 执行
    const onScroll = () => {
      scheduleShow(dragging)
    }

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            // ResizeObserver 在浏览器完成 Layout 后触发，顺带刷新缓存避免首次滚动时再重测
            refreshMetrics()
          })
        : null
    ro?.observe(scroller)

    const nodeHasScrollGroup = (node: Node): boolean => {
      if (!(node instanceof Element)) return false
      return node.matches(itemSelector) || Boolean(node.querySelector(itemSelector))
    }

    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver((records) => {
            if (metricsDirty) return
            // 仅当分组容器本身增删时标脏，忽略行内悬停/按钮/菜单等无关子树变更
            for (const rec of records) {
              for (const n of rec.addedNodes) {
                if (nodeHasScrollGroup(n)) {
                  metricsDirty = true
                  return
                }
              }
              for (const n of rec.removedNodes) {
                if (nodeHasScrollGroup(n)) {
                  metricsDirty = true
                  return
                }
              }
            }
          })
        : null
    mo?.observe(scroller, { childList: true, subtree: true })

    scroller.addEventListener('scroll', onScroll, { passive: true })
    if (dragging) {
      scheduleShow(true)
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      scroller.removeEventListener('scroll', onScroll)
      ro?.disconnect()
      mo?.disconnect()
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
