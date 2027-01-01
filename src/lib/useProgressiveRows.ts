import { startTransition, useEffect, useState, type RefObject } from 'react'

/** 首屏约 7~9 行可见，首批留出一屏半以上的余量 */
export const PROGRESSIVE_ROWS_STEP = 24
/** 选中行之后至少再挂载的行数，键盘连续下移时不会撞到末尾 */
const ACTIVE_ROW_MARGIN = 12
/** 距已挂载内容底部不足 1.5 屏时追加下一批 */
const GROW_AHEAD_VIEWPORTS = 1.5

export interface ProgressiveRowsOptions {
  count: number
  activeIndex: number
  /** 筛选 / 搜索 / 重新唤起时变化，回到首批行数 */
  resetKey: string
}

/**
 * 长列表分批挂载：打开时只渲染首批行，滚动接近底部再追加。
 * 返回值始终覆盖 activeIndex，End / PageDown 跳到远处时目标行与选中态在同一次提交里出现。
 */
export function useProgressiveRows(
  scrollRef: RefObject<HTMLElement | null>,
  { count, activeIndex, resetKey }: ProgressiveRowsOptions
): number {
  const [state, setState] = useState({ key: resetKey, limit: PROGRESSIVE_ROWS_STEP })
  const grown = state.key === resetKey ? state.limit : PROGRESSIVE_ROWS_STEP
  const wanted = Math.max(grown, activeIndex + 1 + ACTIVE_ROW_MARGIN)
  const limit = Math.min(count, wanted)

  // 选中行带出来的行数记下来，选中往回走时已挂载的行不再卸载
  useEffect(() => {
    setState((prev) =>
      prev.key === resetKey && prev.limit >= wanted ? prev : { key: resetKey, limit: wanted }
    )
  }, [resetKey, wanted])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || limit >= count) return undefined
    let raf = 0
    const check = () => {
      raf = 0
      const view = scroller.clientHeight
      if (view <= 0) return
      if (scroller.scrollHeight - scroller.scrollTop - view > view * GROW_AHEAD_VIEWPORTS) return
      startTransition(() => setState({ key: resetKey, limit: limit + PROGRESSIVE_ROWS_STEP }))
    }
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(check)
    }
    // 追加后立刻复查一次：容器较高或拖动滚动条到底时继续补足
    schedule()
    scroller.addEventListener('scroll', schedule, { passive: true })
    return () => {
      if (raf) cancelAnimationFrame(raf)
      scroller.removeEventListener('scroll', schedule)
    }
  }, [scrollRef, limit, count, resetKey])

  return limit
}
