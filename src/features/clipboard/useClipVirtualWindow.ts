/**
 * 剪贴板长列表轻量原生滚动虚拟窗口：
 * - 行数不超过阈值（默认 36）时透传全量区间，零占位开销；
 * - 超过阈值（如 360 条高压历史）时采用宽缓冲分段滑窗，DOM 节点恒定且大幅减少滚动期换页次数；
 * - 通过 useLayoutEffect 优先注册 passive scroll 监听（早于子组件 OverlayScrollbarRail / ScrollGroupBubble / RbGradualBlur），
 *   并在 ResizeObserver 中缓存容器高度，滚动帧内仅读 scrollTop、不读 scrollHeight，且通过 startTransition 延迟提交窗口平移，
 *   彻底切断「滚动读布局 ↔ 子组件写样式 ↔ 父组件再读布局」的同帧强制回流链。
 */
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'

/** 行数超过该阈值才启用虚拟窗口（覆盖常见短列表与探针数据） */
export const CLIP_VIRTUAL_THRESHOLD = 36
/** 首批初始挂载行数（覆盖首屏可见 7~9 行与上下余量，避免挂载冗余 DOM 拖慢样式重算） */
const INITIAL_WINDOW_ROWS = 14
/** 滚动滑窗上下缓冲行数（保持常驻 DOM 在 ~18 行左右，兼顾单帧增量小与全树样式重算轻） */
const VIRTUAL_OVERSCAN = 5
/** 距离当前已挂载缓冲区两端不足该行数时触发滑窗平移 */
const EDGE_RECENTER_MARGIN = 2
/** 容器尚未测得高度时的保守视口估算 */
const FALLBACK_VIEWPORT_PX = 400
/** 列表项之间的 flex gap（px） */
const DEFAULT_ROW_GAP_PX = 2

export interface ClipVirtualWindowOptions {
  count: number
  activeIndex: number
  /** 筛选/切换条件签名：变化时复位窗口到顶部 */
  resetKey: string
  /** 返回第 index 行的估算高度（px，不含 gap） */
  getRowHeight: (index: number) => number
  /** 列表容器行间距（px，默认 2） */
  gapPx?: number
  /** 滚动变化时按帧通知外部（仅传纯数值估算，绝不触碰 scrollHeight 强排） */
  onFrameScroll?: (info: {
    scrollTop: number
    clientHeight: number
    totalHeight: number
    endIndex: number
  }) => void
  /** 可选导出：纯 JS 估算某下标是否已稳稳落在当前可视区安全带内（供跳过多余 scrollIntoView） */
  viewportCheckRef?: { current: ((index: number) => boolean) | null }
}

export interface ClipVirtualWindowResult {
  virtualized: boolean
  startIndex: number
  endIndex: number
  topSpacerPx: number
  bottomSpacerPx: number
  /** 列表是否滚离顶部（无布局读取判断，供筛选切换决定是否需要复位 scrollTop） */
  scrolledFromTopRef: RefObject<boolean>
}

/** 二分查找包含目标纵向坐标 y 的行下标 */
function findIndexAtOffset(offsets: Float64Array, count: number, y: number): number {
  if (count <= 1 || y <= 0) return 0
  let lo = 0
  let hi = count - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >>> 1
    if (offsets[mid] <= y) lo = mid
    else hi = mid - 1
  }
  return lo
}

export function useClipVirtualWindow(
  scrollRef: RefObject<HTMLElement | null>,
  {
    count,
    activeIndex,
    resetKey,
    getRowHeight,
    gapPx = DEFAULT_ROW_GAP_PX,
    onFrameScroll,
    viewportCheckRef
  }: ClipVirtualWindowOptions
): ClipVirtualWindowResult {
  const virtualized = count > CLIP_VIRTUAL_THRESHOLD
  const scrolledFromTopRef = useRef(false)
  const lastScrollTopRef = useRef(0)
  const viewportHeightRef = useRef(0)
  const onFrameScrollRef = useRef(onFrameScroll)
  onFrameScrollRef.current = onFrameScroll

  // 仅在启用虚拟窗口时构建 O(N) 前缀和偏移表
  const layout = useMemo(() => {
    if (!virtualized) return null
    const offsets = new Float64Array(count + 1)
    let acc = 0
    for (let i = 0; i < count; i++) {
      offsets[i] = acc
      acc += Math.max(24, getRowHeight(i)) + (i < count - 1 ? gapPx : 0)
    }
    offsets[count] = acc
    return { offsets, totalHeight: acc }
  }, [virtualized, count, getRowHeight, gapPx])

  const layoutRef = useRef(layout)
  layoutRef.current = layout

  const [win, setWin] = useState<{ key: string; start: number; end: number }>(() => ({
    key: resetKey,
    start: 0,
    end: Math.min(count, INITIAL_WINDOW_ROWS)
  }))

  // resetKey 变化时同步回到顶部区间，并复位缓存滚动位
  const prevResetKeyRef = useRef(resetKey)
  if (prevResetKeyRef.current !== resetKey) {
    prevResetKeyRef.current = resetKey
    lastScrollTopRef.current = 0
  }

  const baseStart = win.key === resetKey ? win.start : 0
  const baseEnd = win.key === resetKey ? win.end : Math.min(count, INITIAL_WINDOW_ROWS)

  // 始终保证当前 activeIndex 在 DOM 渲染区间内，供键盘导航与 scrollIntoView 直接命中
  let startIndex = 0
  let endIndex = count
  if (virtualized) {
    startIndex = Math.max(0, Math.min(baseStart, count))
    endIndex = Math.max(startIndex, Math.min(baseEnd, count))
    const safeActive = Math.max(0, Math.min(count - 1, activeIndex))
    if (safeActive < startIndex || safeActive >= endIndex) {
      startIndex = Math.max(0, safeActive - VIRTUAL_OVERSCAN)
      endIndex = Math.min(count, safeActive + INITIAL_WINDOW_ROWS)
    } else if (safeActive <= startIndex + 2 && startIndex > 0) {
      startIndex = Math.max(0, safeActive - VIRTUAL_OVERSCAN)
    } else if (safeActive >= endIndex - 2 && endIndex < count) {
      endIndex = Math.min(count, safeActive + VIRTUAL_OVERSCAN + 4)
    }
  }

  const endIndexRef = useRef(endIndex)
  endIndexRef.current = endIndex

  // 暴露纯 JS 视口安全带判定：仅在高度已实测且行位置稳稳落在上下边距之内时返回 true
  useEffect(() => {
    if (!viewportCheckRef) return undefined
    viewportCheckRef.current = (index: number) => {
      const curLayout = layoutRef.current
      const viewH = viewportHeightRef.current
      if (!curLayout || viewH <= 120 || index < 0 || index >= count) return false
      const top = curLayout.offsets[index]
      const bottom = curLayout.offsets[index + 1]
      const st = lastScrollTopRef.current
      // 预留顶部 24px 与底部 56px（覆盖 16px 渐隐区与行高估算容差），贴边时仍交由原生 scrollIntoView 精调
      return top >= st + 24 && bottom <= st + viewH - 56
    }
    return () => {
      viewportCheckRef.current = null
    }
  }, [viewportCheckRef, count])

  // 使用 useLayoutEffect 优先注册监听（不读任何布局属性），确保滑窗 rAF 排在 OverlayScrollbar / ScrollGroupBubble / RbGradualBlur 之前执行
  useLayoutEffect(() => {
    const scroller = scrollRef.current
    if (!scroller) return undefined
    let raf = 0

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const h = entries[0]?.contentRect?.height
            if (typeof h === 'number' && h > 0) viewportHeightRef.current = h
          })
        : null
    ro?.observe(scroller)

    const syncFromScroll = () => {
      raf = 0
      const scrollTop = scroller.scrollTop
      const clientHeight = viewportHeightRef.current || scroller.clientHeight || FALLBACK_VIEWPORT_PX
      viewportHeightRef.current = clientHeight
      lastScrollTopRef.current = scrollTop
      scrolledFromTopRef.current = scrollTop > 1

      let nextEnd = endIndexRef.current
      const curLayout = layoutRef.current
      if (curLayout && count > CLIP_VIRTUAL_THRESHOLD) {
        const { offsets } = curLayout
        const visStart = findIndexAtOffset(offsets, count, Math.max(0, scrollTop - 8))
        const visEnd = Math.min(count, findIndexAtOffset(offsets, count, scrollTop + clientHeight + 8) + 1)
        const wantStart = Math.max(0, visStart - VIRTUAL_OVERSCAN)
        const wantEnd = Math.min(count, visEnd + VIRTUAL_OVERSCAN)
        nextEnd = wantEnd

        // 仅当可视区逼近已挂载缓冲区两端（< EDGE_RECENTER_MARGIN）或贴近首尾边界时才经 startTransition 平移滑窗
        startTransition(() => {
          setWin((prev) => {
            if (prev.key !== resetKey) {
              return { key: resetKey, start: wantStart, end: wantEnd }
            }
            const nearTopEdge = visStart < prev.start + EDGE_RECENTER_MARGIN && prev.start > 0
            const nearBottomEdge = visEnd > prev.end - EDGE_RECENTER_MARGIN && prev.end < count
            const snapTop = wantStart === 0 && prev.start !== 0
            const snapBottom = wantEnd === count && prev.end !== count
            if (!nearTopEdge && !nearBottomEdge && !snapTop && !snapBottom) {
              return prev
            }
            return { key: resetKey, start: wantStart, end: wantEnd }
          })
        })
      }

      onFrameScrollRef.current?.({
        scrollTop,
        clientHeight,
        totalHeight: curLayout?.totalHeight ?? 0,
        endIndex: nextEnd
      })
    }

    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(syncFromScroll)
    }

    scroller.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      scroller.removeEventListener('scroll', onScroll)
      ro?.disconnect()
    }
  }, [scrollRef, count, resetKey])

  if (!virtualized || !layout) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: count,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      scrolledFromTopRef
    }
  }

  const topSpacerPx = startIndex > 0 ? Math.max(0, Math.round(layout.offsets[startIndex] - gapPx)) : 0
  const bottomSpacerPx =
    endIndex < count ? Math.max(0, Math.round(layout.totalHeight - layout.offsets[endIndex] - gapPx)) : 0

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    scrolledFromTopRef
  }
}
