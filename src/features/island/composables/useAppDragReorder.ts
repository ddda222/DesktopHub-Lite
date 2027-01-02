import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import type { HubApp } from '@/lib/desktop/types'
import { gsap } from '@/lib/gsapMotion'
import { reorderAppsByAnchor } from '@/store'
import { exceedsAppDragThreshold } from '../contextMenuPosition'

export interface AppDragState {
  tracking: boolean
  active: boolean
  pointerId: number
  appId: string
  appName: string
  appTarget: string
  appColor: string
  appInitials: string
  startX: number
  startY: number
  ghostX: number
  ghostY: number
  overId: string | null
  overEdge: 'before' | 'after' | null
}

const EMPTY_DRAG: AppDragState = {
  tracking: false,
  active: false,
  pointerId: -1,
  appId: '',
  appName: '',
  appTarget: '',
  appColor: '',
  appInitials: '',
  startX: 0,
  startY: 0,
  ghostX: 0,
  ghostY: 0,
  overId: null,
  overEdge: null
}

export interface UseAppDragReorderOptions {
  appGridRef: RefObject<HTMLElement | null>
  cardShellRef: RefObject<HTMLElement | null>
  expanded: boolean
  page: string
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
  blockingApproval: unknown
  appSearch: string
  filteredApps: HubApp[]
  isNotch: boolean
  topEarMetrics: { earLeft: number; earRight: number }
  motionReduced: boolean
  clearRestingLayerPropsSpec: string
  closeContextMenu: () => void
  launch: (id: string) => Promise<void>
}

/**
 * 启动台应用 Pointer 拖拽排序（6px 防误触 + 幽灵卡片定位 + 稳态防模糊清理）。
 */
export function useAppDragReorder(options: UseAppDragReorderOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const canDragApps =
    options.expanded &&
    options.page === 'applications' &&
    !options.viewingMail &&
    !options.viewingOrcaActivity &&
    !options.ocrPanelOpen &&
    !options.blockingApproval &&
    !options.appSearch.trim() &&
    options.filteredApps.length > 1

  const [appDrag, setAppDrag] = useState<AppDragState>(EMPTY_DRAG)
  const dragRef = useRef<AppDragState>(EMPTY_DRAG)
  const disposedRef = useRef(false)
  const suppressClickUntilRef = useRef(0)
  const savingRef = useRef(false)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const captureElRef = useRef<HTMLElement | null>(null)
  const capturePointerIdRef = useRef(-1)

  const clearAllAppTileRestingLayers = useCallback(() => {
    const grid = optsRef.current.appGridRef.current
    if (!grid) return
    const tiles = grid.querySelectorAll<HTMLElement>('.app-tile')
    if (!tiles.length) return
    // 纯 DOM 零回流清理：仅触碰确实残留内联变换/滤镜/willChange 的磁贴，彻底消除 gsap.set(clearProps) 逐项 getComputedStyle 回流
    for (let i = 0; i < tiles.length; i += 1) {
      const tile = tiles[i]
      const st = tile.style
      const gs = (tile as HTMLElement & { _gsap?: { uncache?: number } })._gsap
      if (
        !st.transform &&
        !st.translate &&
        !st.rotate &&
        !st.scale &&
        !st.filter &&
        !st.willChange &&
        !gs
      ) {
        continue
      }
      if (gs) {
        gsap.killTweensOf(tile)
        gs.uncache = 1
      }
      if (st.transform) st.transform = ''
      if (st.translate) st.translate = ''
      if (st.rotate) st.rotate = ''
      if (st.scale) st.scale = ''
      if (st.filter) st.filter = ''
      if (st.willChange) st.willChange = ''
    }
  }, [])

  const releaseAppDragCapture = useCallback(() => {
    const el = captureElRef.current
    const pid = capturePointerIdRef.current
    captureElRef.current = null
    capturePointerIdRef.current = -1
    if (el && pid >= 0) {
      try {
        if (el.hasPointerCapture(pid)) el.releasePointerCapture(pid)
      } catch {
        // 元素卸载或指针已释放时静默忽略
      }
    }
  }, [])

  const hitTestAppTile = useCallback((clientX: number, clientY: number): string | null => {
    const grid = optsRef.current.appGridRef.current
    if (!grid) return null
    const gridRect = grid.getBoundingClientRect()
    if (
      clientX < gridRect.left - 18 ||
      clientX > gridRect.right + 18 ||
      clientY < gridRect.top - 18 ||
      clientY > gridRect.bottom + 18
    ) {
      return null
    }
    const tiles = Array.from(grid.querySelectorAll<HTMLElement>('.app-tile[data-app-id]'))
    let nearestId: string | null = null
    let nearestDist = Number.POSITIVE_INFINITY
    for (const tile of tiles) {
      const id = tile.dataset.appId
      if (!id) continue
      const r = tile.getBoundingClientRect()
      if (
        clientX >= r.left - 4 &&
        clientX <= r.right + 4 &&
        clientY >= r.top - 4 &&
        clientY <= r.bottom + 4
      ) {
        return id
      }
      const cx = (r.left + r.right) / 2
      const cy = (r.top + r.bottom) / 2
      const d = Math.hypot(clientX - cx, clientY - cy)
      if (d < nearestDist) {
        nearestDist = d
        nearestId = id
      }
    }
    return nearestDist <= 46 ? nearestId : null
  }, [])

  const commitAppDragReorder = useCallback(
    async (fromId: string, toId: string): Promise<void> => {
      if (savingRef.current) return
      savingRef.current = true
      const visibleIds = optsRef.current.filteredApps.map((item) => item.id)
      let ok = false
      try {
        ok = await reorderAppsByAnchor(visibleIds, fromId, toId)
      } finally {
        savingRef.current = false
        clearTimeout(settleTimerRef.current)
        if (!ok || optsRef.current.motionReduced) {
          requestAnimationFrame(clearAllAppTileRestingLayers)
        } else {
          settleTimerRef.current = setTimeout(() => {
            if (!disposedRef.current) clearAllAppTileRestingLayers()
          }, 420)
        }
      }
    },
    [clearAllAppTileRestingLayers]
  )

  const listenersRef = useRef<{
    move: (e: PointerEvent) => void
    up: (e: PointerEvent) => void
    cancel: (e: PointerEvent) => void
  } | null>(null)

  const detachAppDragListeners = useCallback(() => {
    const l = listenersRef.current
    if (l) {
      window.removeEventListener('pointermove', l.move)
      window.removeEventListener('pointerup', l.up)
      window.removeEventListener('pointercancel', l.cancel)
    }
    releaseAppDragCapture()
  }, [releaseAppDragCapture])

  const finishAppDrag = useCallback(
    (cancelled: boolean) => {
      detachAppDragListeners()
      const prev = dragRef.current
      dragRef.current = EMPTY_DRAG
      setAppDrag(EMPTY_DRAG)
      if (!prev.active) return

      suppressClickUntilRef.current = performance.now() + 450
      clearAllAppTileRestingLayers()
      if (!cancelled && prev.appId && prev.overId && prev.appId !== prev.overId) {
        void commitAppDragReorder(prev.appId, prev.overId)
      } else {
        requestAnimationFrame(clearAllAppTileRestingLayers)
      }
    },
    [detachAppDragListeners, clearAllAppTileRestingLayers, commitAppDragReorder]
  )

  const onMove = useCallback(
    (event: PointerEvent) => {
      const drag = dragRef.current
      if (!drag.tracking || event.pointerId !== drag.pointerId) return
      if (!(event.buttons & 1)) {
        finishAppDrag(true)
        return
      }
      let nextActive = drag.active
      if (!nextActive) {
        if (!exceedsAppDragThreshold(drag.startX, drag.startY, event.clientX, event.clientY, 6)) {
          return
        }
        nextActive = true
        optsRef.current.closeContextMenu()
        clearAllAppTileRestingLayers()
      }
      let ghostX = drag.ghostX
      let ghostY = drag.ghostY
      const container = optsRef.current.cardShellRef.current
      if (container) {
        const rect = container.getBoundingClientRect()
        const { isNotch, topEarMetrics } = optsRef.current
        const padX =
          (isNotch ? Math.ceil(Math.max(topEarMetrics.earLeft, topEarMetrics.earRight)) : 0) + 26
        ghostX = Math.round(
          Math.min(Math.max(event.clientX - rect.left, padX), Math.max(padX, rect.width - padX))
        )
        ghostY = Math.round(
          Math.min(Math.max(event.clientY - rect.top, 20), Math.max(20, rect.height - 26))
        )
      }
      const hitId = hitTestAppTile(event.clientX, event.clientY)
      let overId: string | null = null
      let overEdge: 'before' | 'after' | null = null
      if (hitId && hitId !== drag.appId) {
        const ids = optsRef.current.filteredApps.map((item) => item.id)
        const fromIdx = ids.indexOf(drag.appId)
        const toIdx = ids.indexOf(hitId)
        if (fromIdx >= 0 && toIdx >= 0) {
          overId = hitId
          overEdge = fromIdx < toIdx ? 'after' : 'before'
        }
      }
      const updated: AppDragState = {
        ...drag,
        active: nextActive,
        ghostX,
        ghostY,
        overId,
        overEdge
      }
      dragRef.current = updated
      setAppDrag(updated)
    },
    [finishAppDrag, clearAllAppTileRestingLayers, hitTestAppTile]
  )

  const onUp = useCallback(
    (event: PointerEvent) => {
      if (!dragRef.current.tracking || event.pointerId !== dragRef.current.pointerId) return
      if (event.button !== 0) {
        finishAppDrag(true)
        return
      }
      finishAppDrag(false)
    },
    [finishAppDrag]
  )

  const onCancel = useCallback(
    (event: PointerEvent) => {
      if (!dragRef.current.tracking || event.pointerId !== dragRef.current.pointerId) return
      finishAppDrag(true)
    },
    [finishAppDrag]
  )

  listenersRef.current = { move: onMove, up: onUp, cancel: onCancel }

  const cancelAppDrag = useCallback(
    (clearLayers = false) => {
      const wasActive = dragRef.current.active
      if (dragRef.current.tracking) {
        detachAppDragListeners()
        dragRef.current = EMPTY_DRAG
        setAppDrag(EMPTY_DRAG)
      }
      // 仅当本次确实发生过拖拽时才清理磁贴层，避免开关岛/搜应用/切分类空跑全量扫描
      if (wasActive && clearLayers) {
        requestAnimationFrame(clearAllAppTileRestingLayers)
      }
    },
    [detachAppDragListeners, clearAllAppTileRestingLayers]
  )

  const onAppTilePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>, app: HubApp) => {
      if (event.button !== 0 || !event.isPrimary) return
      if (!canDragApps || savingRef.current) return
      optsRef.current.closeContextMenu()
      detachAppDragListeners()
      const tileEl = event.currentTarget
      try {
        tileEl.setPointerCapture(event.pointerId)
        captureElRef.current = tileEl
        capturePointerIdRef.current = event.pointerId
      } catch {
        captureElRef.current = null
        capturePointerIdRef.current = -1
      }
      const next: AppDragState = {
        tracking: true,
        active: false,
        pointerId: event.pointerId,
        appId: app.id,
        appName: app.name,
        appTarget: app.target,
        appColor: app.color,
        appInitials: app.initials,
        startX: event.clientX,
        startY: event.clientY,
        ghostX: 0,
        ghostY: 0,
        overId: null,
        overEdge: null
      }
      dragRef.current = next
      setAppDrag(next)
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onCancel)
    },
    [canDragApps, detachAppDragListeners, onMove, onUp, onCancel]
  )

  const onAppTileLostPointerCapture = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!dragRef.current.tracking || event.pointerId !== dragRef.current.pointerId) return
      finishAppDrag(true)
    },
    [finishAppDrag]
  )

  const onAppTileClick = useCallback((id: string, event: ReactMouseEvent<HTMLElement>) => {
    if (performance.now() < suppressClickUntilRef.current) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    optsRef.current.closeContextMenu()
    void optsRef.current.launch(id)
  }, [])

  useEffect(() => {
    disposedRef.current = false
    return () => {
      disposedRef.current = true
      clearTimeout(settleTimerRef.current)
      detachAppDragListeners()
    }
  }, [detachAppDragListeners])

  return {
    canDragApps,
    appDrag,
    clearAllAppTileRestingLayers,
    detachAppDragListeners,
    cancelAppDrag,
    onAppTilePointerDown,
    onAppTileLostPointerCapture,
    onAppTileClick
  }
}
