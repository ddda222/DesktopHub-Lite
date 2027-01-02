import { startTransition, useEffect, useRef, useState, type RefObject } from 'react'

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
  const hasMore = limit < count

  // 最新分批参数收敛到 Ref，避免 limit 递增时反复拆装 scroll 监听落到其它写样 rAF 之后
  const latestRef = useRef({ limit, count, resetKey })
  latestRef.current = { limit, count, resetKey }

  // 缓存上次测得的视口与内容高度，配合 ResizeObserver 避免滚动帧内无谓触发同步布局回流
  const metricsRef = useRef<{
    scroller: HTMLElement | null
    view: number
    scrollH: number
    dirty: boolean
    recheckAfterGrow: boolean
  }>({
    scroller: null,
    view: 0,
    scrollH: 0,
    dirty: true,
    recheckAfterGrow: false
  })
  const checkFnRef = useRef<(() => void) | null>(null)

  // 选中行带出来的行数记下来，选中往回走时已挂载的行不再卸载
  useEffect(() => {
    setState((prev) =>
      prev.key === resetKey && prev.limit >= wanted ? prev : { key: resetKey, limit: wanted }
    )
  }, [resetKey, wanted])

  // limit 或数据源变化后标记尺寸缓存脏；若刚刚因滚近底部/高容器触发扩容，则复查一次是否需继续补足
  useEffect(() => {
    metricsRef.current.dirty = true
    if (!metricsRef.current.recheckAfterGrow || !hasMore) return undefined
    metricsRef.current.recheckAfterGrow = false
    const raf = requestAnimationFrame(() => {
      checkFnRef.current?.()
    })
    return () => cancelAnimationFrame(raf)
  }, [limit, count, resetKey, hasMore])

  useEffect(() => {
    const scroller = scrollRef.current
    if (!scroller || !hasMore) {
      checkFnRef.current = null
      return undefined
    }

    const metrics = metricsRef.current
    metrics.scroller = scroller
    metrics.dirty = true

    let pendingGrow = false
    let rafCheck = 0

    const maybeGrow = (view: number, scrollH: number, scrollTop: number) => {
      const cur = latestRef.current
      if (pendingGrow || cur.limit >= cur.count || view <= 0) return
      if (scrollH - scrollTop - view > view * GROW_AHEAD_VIEWPORTS) return
      pendingGrow = true
      metrics.recheckAfterGrow = true
      const nextLimit = Math.min(cur.count, cur.limit + PROGRESSIVE_ROWS_STEP)
      const targetKey = cur.resetKey
      startTransition(() => {
        pendingGrow = false
        setState((prev) => {
          if (prev.key === targetKey && prev.limit >= nextLimit) return prev
          return { key: targetKey, limit: nextLimit }
        })
      })
    }

    const measureCleanAndCheck = (knownView?: number) => {
      const cur = latestRef.current
      if (cur.limit >= cur.count) return
      const view = knownView !== undefined && knownView > 0 ? knownView : scroller.clientHeight
      if (view <= 0) return
      const scrollH = scroller.scrollHeight
      metrics.view = view
      metrics.scrollH = scrollH
      metrics.dirty = false
      maybeGrow(view, scrollH, scroller.scrollTop)
    }

    checkFnRef.current = () => measureCleanAndCheck()

    // 滚动检查节流至 rAF + 64ms 窗口：留有 1.5 屏预挂载余量，避免每次 scroll 事件在 :hover 脏态上触发同步回流
    let lastCheckMs = 0
    let throttleTimer: ReturnType<typeof setTimeout> | null = null
    const runScrollCheck = () => {
      rafCheck = 0
      const cur = latestRef.current
      if (pendingGrow || cur.limit >= cur.count) return
      lastCheckMs = performance.now()
      if (metrics.dirty || metrics.view <= 0) {
        measureCleanAndCheck()
        return
      }
      const scrollTop = scroller.scrollTop
      if (metrics.scrollH - scrollTop - metrics.view <= metrics.view * GROW_AHEAD_VIEWPORTS) {
        measureCleanAndCheck()
      }
    }

    const scheduleScrollCheck = () => {
      if (pendingGrow || latestRef.current.limit >= latestRef.current.count) return
      if (rafCheck || throttleTimer !== null) return
      const elapsed = performance.now() - lastCheckMs
      if (elapsed >= 64) {
        rafCheck = requestAnimationFrame(runScrollCheck)
      } else {
        throttleTimer = setTimeout(() => {
          throttleTimer = null
          if (!rafCheck) rafCheck = requestAnimationFrame(runScrollCheck)
        }, 64 - elapsed)
      }
    }

    // ResizeObserver 在浏览器完成 Layout 后触发（零强制回流），承担首屏高容器补足与缩放重测
    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1]
            const nextView = entry ? Math.round(entry.contentRect.height) : scroller.clientHeight
            metrics.dirty = true
            measureCleanAndCheck(nextView)
          })
        : null

    if (ro) {
      ro.observe(scroller)
    } else {
      rafCheck = requestAnimationFrame(() => {
        rafCheck = 0
        measureCleanAndCheck()
      })
    }

    scroller.addEventListener('scroll', scheduleScrollCheck, { passive: true })
    return () => {
      if (rafCheck) cancelAnimationFrame(rafCheck)
      if (throttleTimer !== null) clearTimeout(throttleTimer)
      ro?.disconnect()
      scroller.removeEventListener('scroll', scheduleScrollCheck)
    }
  }, [scrollRef, hasMore, resetKey])

  return limit
}
