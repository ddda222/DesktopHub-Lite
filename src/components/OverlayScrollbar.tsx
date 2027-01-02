/**
 * 自绘悬浮细滚动条轨道（保留原生滚动、键盘与触控板惯性）：
 * - 命令式更新滑块高度与 translate3d，零滚动期 React 重渲染、零静息 rAF；
 * - 支持窄容器滑块限长（默认 compact 下最长 <= 40% 轨道高、最短 >= 32px）；
 * - 指针捕获拖拽与点击底槽翻页；高对比度模式由 CSS 自动退回原生滚动条。
 */
import {
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'

// 本文件保持仅依赖 react（兼容离线 Node 单测直接转译导入），内置极轻同帧两阶段读写批调度器
interface RailBatchJob {
  read: () => unknown
  write: (val: unknown) => void
  cancelled: boolean
  target: HTMLElement | null
}

let railPostLayoutRo: ResizeObserver | null = null
const railPostLayoutJobs = new Set<RailBatchJob>()
const railObservedTargets = new Set<HTMLElement>()
let railBackupRafA = 0
let railBackupRafB = 0

function flushRailPostLayout(): void {
  if (typeof cancelAnimationFrame === 'function') {
    if (railBackupRafA) {
      cancelAnimationFrame(railBackupRafA)
      railBackupRafA = 0
    }
    if (railBackupRafB) {
      cancelAnimationFrame(railBackupRafB)
      railBackupRafB = 0
    }
  }
  if (railPostLayoutRo && railObservedTargets.size > 0) {
    for (const el of railObservedTargets) {
      try {
        railPostLayoutRo.unobserve(el)
      } catch {
        // 忽略已卸载节点
      }
    }
    railObservedTargets.clear()
  }
  if (railPostLayoutJobs.size === 0) return
  const jobs = Array.from(railPostLayoutJobs)
  railPostLayoutJobs.clear()
  const results: Array<{ job: RailBatchJob; val: unknown }> = []
  for (const job of jobs) {
    if (job.cancelled || (job.target && !job.target.isConnected)) continue
    results.push({ job, val: job.read() })
  }
  for (const item of results) {
    if (item.job.cancelled || (item.job.target && !item.job.target.isConnected)) continue
    item.job.write(item.val)
  }
}

interface SharedDomBatchBridge {
  schedulePostLayoutTask: <T>(
    target: HTMLElement | null | undefined,
    read: () => T,
    write?: (val: T) => void
  ) => () => void
  scheduleDomReadWrite: <T>(read: () => T, write?: (val: T) => void) => () => void
  isInsideMovingIsland: (el: HTMLElement | null | undefined) => boolean
}

function getSharedBatchBridge(): SharedDomBatchBridge | undefined {
  if (typeof globalThis === 'undefined') return undefined
  return (globalThis as typeof globalThis & { __DHL_DOM_BATCH__?: SharedDomBatchBridge }).__DHL_DOM_BATCH__
}

function schedulePostLayoutTask<T>(
  target: HTMLElement,
  read: () => T,
  write: (val: T) => void
): () => void {
  // 优先复用 directionalDeepList 暴露的全局统一批调度器，与 RbGradualBlur/SlidingTabs 合并为单次全读后全写，杜绝跨 RO 读写交错
  const shared = getSharedBatchBridge()
  if (shared) return shared.schedulePostLayoutTask(target, read, write)
  const job: RailBatchJob = {
    read: read as () => unknown,
    write: write as (val: unknown) => void,
    cancelled: false,
    target
  }
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') {
    write(read())
    return () => {
      job.cancelled = true
    }
  }
  railPostLayoutJobs.add(job)
  if (typeof ResizeObserver !== 'undefined') {
    if (!railPostLayoutRo) {
      railPostLayoutRo = new ResizeObserver(flushRailPostLayout)
    }
    try {
      if (railObservedTargets.has(target)) railPostLayoutRo.unobserve(target)
      railPostLayoutRo.observe(target)
      railObservedTargets.add(target)
    } catch {
      // 交由双 rAF 兜底
    }
    if (!railBackupRafA && !railBackupRafB) {
      railBackupRafA = requestAnimationFrame(() => {
        railBackupRafA = 0
        if (railPostLayoutJobs.size === 0) return
        railBackupRafB = requestAnimationFrame(() => {
          railBackupRafB = 0
          flushRailPostLayout()
        })
      })
    }
  } else if (!railBackupRafA) {
    railBackupRafA = requestAnimationFrame(() => {
      railBackupRafA = 0
      flushRailPostLayout()
    })
  }
  return () => {
    job.cancelled = true
    railPostLayoutJobs.delete(job)
  }
}

const railFrameJobs = new Set<RailBatchJob>()
let railFrameRaf = 0

function flushRailFrame(): void {
  railFrameRaf = 0
  if (railFrameJobs.size === 0) return
  const jobs = Array.from(railFrameJobs)
  railFrameJobs.clear()
  const results: Array<{ job: RailBatchJob; val: unknown }> = []
  for (const job of jobs) {
    if (!job.cancelled) results.push({ job, val: job.read() })
  }
  for (const item of results) {
    if (!item.job.cancelled) item.job.write(item.val)
  }
}

function scheduleDomReadWrite<T>(read: () => T, write: (val: T) => void): () => void {
  const shared = getSharedBatchBridge()
  if (shared) return shared.scheduleDomReadWrite(read, write)
  const job: RailBatchJob = {
    read: read as () => unknown,
    write: write as (val: unknown) => void,
    cancelled: false,
    target: null
  }
  if (typeof requestAnimationFrame !== 'function') {
    write(read())
    return () => {
      job.cancelled = true
    }
  }
  railFrameJobs.add(job)
  if (!railFrameRaf) railFrameRaf = requestAnimationFrame(flushRailFrame)
  return () => {
    job.cancelled = true
    railFrameJobs.delete(job)
  }
}

function isInsideMovingIsland(el: HTMLElement): boolean {
  return Boolean(el.closest('.island-hit-area.moving, .island.is-collapsing'))
}

export interface OverlayThumbOptions {
  /** 滑块最大占轨道比例（窄菜单传 0.4） */
  maxThumbRatio?: number
  /** 滑块最小高度（像素，默认 32） */
  minThumbPx?: number
}

export interface OverlayThumbMetrics {
  visible: boolean
  thumbHeight: number
  thumbTop: number
  maxScroll: number
  ratio: number
}

/** 计算悬浮滚动条滑块几何尺寸（纯函数，可直接用于单测）。 */
export function computeOverlayThumbMetrics(
  scrollHeight: number,
  clientHeight: number,
  scrollTop: number,
  trackHeight: number,
  options: OverlayThumbOptions = {}
): OverlayThumbMetrics {
  const safeTrack = Number.isFinite(trackHeight) ? Math.max(0, trackHeight) : 0
  const safeScrollH = Number.isFinite(scrollHeight) ? Math.max(0, scrollHeight) : 0
  const safeClientH = Number.isFinite(clientHeight) ? Math.max(0, clientHeight) : 0
  const maxScroll = Math.max(0, safeScrollH - safeClientH)

  if (maxScroll <= 1 || safeClientH <= 0 || safeTrack <= 0) {
    return { visible: false, thumbHeight: 0, thumbTop: 0, maxScroll: 0, ratio: 0 }
  }

  const ratio = Math.min(1, Math.max(0, scrollTop / maxScroll))
  const rawThumb = (safeClientH / safeScrollH) * safeTrack
  const minPx = Math.min(safeTrack, Math.max(12, options.minThumbPx ?? 32))
  const maxPx =
    options.maxThumbRatio !== undefined && options.maxThumbRatio > 0 && options.maxThumbRatio <= 1
      ? safeTrack * options.maxThumbRatio
      : safeTrack
  const effectiveMax = Math.max(minPx, maxPx)
  const thumbHeight = Math.min(safeTrack, Math.max(minPx, Math.min(effectiveMax, rawThumb)))
  const thumbTop = ratio * Math.max(0, safeTrack - thumbHeight)

  return { visible: true, thumbHeight, thumbTop, maxScroll, ratio }
}

export interface OverlayScrollbarRailProps {
  scrollRef: RefObject<HTMLElement | null>
  /** 窄弹层/下拉菜单模式：自动启用 40% 滑块上限与 32px 底限 */
  compact?: boolean
  maxThumbRatio?: number
  minThumbPx?: number
  className?: string
  onDragStateChange?: (dragging: boolean) => void
}

export function OverlayScrollbarRail({
  scrollRef,
  compact = false,
  maxThumbRatio,
  minThumbPx = 32,
  className = '',
  onDragStateChange
}: OverlayScrollbarRailProps) {
  const railRef = useRef<HTMLDivElement | null>(null)
  const thumbRef = useRef<HTMLDivElement | null>(null)
  const metricsRef = useRef<OverlayThumbMetrics>({
    visible: false,
    thumbHeight: 0,
    thumbTop: 0,
    maxScroll: 0,
    ratio: 0
  })
  const dragRef = useRef<{
    active: boolean
    pointerId: number
    startY: number
    startScrollTop: number
  }>({ active: false, pointerId: -1, startY: 0, startScrollTop: 0 })
  const onDragRef = useRef(onDragStateChange)
  onDragRef.current = onDragStateChange

  const resolvedMaxRatio = maxThumbRatio ?? (compact ? 0.4 : undefined)

  useEffect(() => {
    const scroller = scrollRef.current
    const rail = railRef.current
    const thumb = thumbRef.current
    if (!scroller || !rail || !thumb) return undefined

    let hovered = false
    let cancelPending: (() => void) | null = null
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    let lastVisible = rail.dataset.visible ?? 'false'
    let lastHeight = ''
    let lastTransform = ''
    let cachedTrackH = 0
    let cachedScrollH = 0
    let cachedClientH = 0
    let sizeDirty = true

    const applyThumbTransform = (y: number) => {
      const scaleX = dragRef.current.active ? 1 : hovered ? (compact ? 0.96 : 0.92) : compact ? 0.54 : 0.5
      const nextTransform = `translate3d(0, ${y.toFixed(1)}px, 0) scaleX(${scaleX})`
      if (nextTransform === lastTransform) return
      lastTransform = nextTransform
      thumb.style.transform = nextTransform
    }

    const readMetrics = (useCachedDims: boolean): OverlayThumbMetrics | null => {
      // 灵动岛展开/收起飞行期跳过滚动条测量，避免动画帧内同步回流；飞行结束后补齐一次
      if (isInsideMovingIsland(scroller)) {
        if (!settleTimer) {
          settleTimer = setTimeout(() => {
            settleTimer = undefined
            schedulePostLayoutSync()
          }, 220)
        }
        return null
      }
      if (!useCachedDims || sizeDirty || cachedClientH <= 0 || cachedScrollH <= 0) {
        cachedClientH = scroller.clientHeight
        cachedScrollH = scroller.scrollHeight
        cachedTrackH = rail.clientHeight || Math.max(0, cachedClientH - 4)
        sizeDirty = false
      }
      return computeOverlayThumbMetrics(
        cachedScrollH,
        cachedClientH,
        scroller.scrollTop,
        cachedTrackH,
        { maxThumbRatio: resolvedMaxRatio, minThumbPx }
      )
    }

    const applyMetrics = (next: OverlayThumbMetrics | null) => {
      if (!next) return
      metricsRef.current = next
      const nextVisible = next.visible ? 'true' : 'false'
      if (nextVisible !== lastVisible) {
        lastVisible = nextVisible
        rail.dataset.visible = nextVisible
      }
      if (!next.visible) return
      const nextHeight = `${next.thumbHeight.toFixed(1)}px`
      if (nextHeight !== lastHeight) {
        lastHeight = nextHeight
        thumb.style.height = nextHeight
      }
      applyThumbTransform(next.thumbTop)
    }

    // 挂载、容器尺寸与子节点变化：严格排到 Blink 自然 Layout 后集中读写，杜绝挂载期强制同步回流
    const schedulePostLayoutSync = () => {
      sizeDirty = true
      if (cancelPending) return
      cancelPending = schedulePostLayoutTask(
        scroller,
        () => {
          cancelPending = null
          return readMetrics(false)
        },
        applyMetrics
      )
    }

    // 滚动期：复用缓存高度，通过同帧读写批调度更新滑块 translate3d
    const scheduleScrollSync = () => {
      if (cancelPending) return
      cancelPending = scheduleDomReadWrite(
        () => {
          cancelPending = null
          return readMetrics(true)
        },
        applyMetrics
      )
    }

    const onEnter = () => {
      hovered = true
      applyThumbTransform(metricsRef.current.thumbTop)
    }
    const onLeave = () => {
      hovered = false
      if (!dragRef.current.active) {
        applyThumbTransform(metricsRef.current.thumbTop)
      }
    }

    schedulePostLayoutSync()
    scroller.addEventListener('scroll', scheduleScrollSync, { passive: true })
    rail.addEventListener('pointerenter', onEnter)
    rail.addEventListener('pointerleave', onLeave)

    const ro =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            for (const entry of entries) {
              if (entry.target === rail && entry.contentRect.height > 0) {
                cachedTrackH = entry.contentRect.height
              }
            }
            schedulePostLayoutSync()
          })
        : null
    ro?.observe(scroller)
    ro?.observe(rail)

    const mo =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(schedulePostLayoutSync)
        : null
    mo?.observe(scroller, { childList: true, subtree: true })

    return () => {
      cancelPending?.()
      cancelPending = null
      if (settleTimer) clearTimeout(settleTimer)
      scroller.removeEventListener('scroll', scheduleScrollSync)
      rail.removeEventListener('pointerenter', onEnter)
      rail.removeEventListener('pointerleave', onLeave)
      ro?.disconnect()
      mo?.disconnect()
    }
  }, [scrollRef, compact, resolvedMaxRatio, minThumbPx])

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const scroller = scrollRef.current
    const rail = railRef.current
    if (!scroller || !rail) return
    const metrics = metricsRef.current
    if (!metrics.visible) return

    event.preventDefault()
    event.stopPropagation()

    const railRect = rail.getBoundingClientRect()
    const offsetY = event.clientY - railRect.top
    const hitThumb =
      offsetY >= metrics.thumbTop - 4 && offsetY <= metrics.thumbTop + metrics.thumbHeight + 4

    if (!hitThumb) {
      // 点击底槽空白处按一页步长平滑翻动
      const dir = offsetY < metrics.thumbTop ? -1 : 1
      scroller.scrollBy({
        top: dir * Math.max(80, scroller.clientHeight * 0.82),
        behavior: 'smooth'
      })
      return
    }

    dragRef.current = {
      active: true,
      pointerId: event.pointerId,
      startY: event.clientY,
      startScrollTop: scroller.scrollTop
    }
    rail.classList.add('is-dragging')
    rail.setPointerCapture?.(event.pointerId)
    onDragRef.current?.(true)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag.active || drag.pointerId !== event.pointerId) return
    const scroller = scrollRef.current
    const rail = railRef.current
    if (!scroller || !rail) return
    const metrics = metricsRef.current
    const trackTravel = Math.max(1, (rail.clientHeight || scroller.clientHeight) - metrics.thumbHeight)
    const deltaY = event.clientY - drag.startY
    scroller.scrollTop = drag.startScrollTop + (deltaY / trackTravel) * metrics.maxScroll
  }

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag.active || drag.pointerId !== event.pointerId) return
    dragRef.current.active = false
    const rail = railRef.current
    const thumb = thumbRef.current
    rail?.classList.remove('is-dragging')
    if (rail?.hasPointerCapture?.(event.pointerId)) {
      rail.releasePointerCapture(event.pointerId)
    }
    if (thumb) {
      const scaleX = compact ? 0.54 : 0.5
      thumb.style.transform = `translate3d(0, ${metricsRef.current.thumbTop.toFixed(1)}px, 0) scaleX(${scaleX})`
    }
    onDragRef.current?.(false)
  }

  return (
    <div
      ref={railRef}
      aria-hidden="true"
      data-visible="false"
      className={`dhl-overlay-rail${compact ? ' is-compact' : ''} ${className}`.trim()}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <div ref={thumbRef} className="dhl-overlay-thumb" />
    </div>
  )
}

export default OverlayScrollbarRail
