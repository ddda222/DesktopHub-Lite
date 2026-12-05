import { computed, nextTick, onBeforeUnmount, ref, type ComputedRef, type Ref } from 'vue'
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

export interface UseAppDragReorderOptions {
  /** 应用网格容器元素。 */
  appGridEl: Ref<HTMLElement | null>
  /** 卡片壳体容器（用于限制幽灵卡片坐标）。 */
  cardShellEl: Ref<HTMLElement | null>
  /** 灵动岛是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 当前灵动岛功能页。 */
  page: ComputedRef<string>
  /** 是否正在查看邮件视图。 */
  viewingMail: ComputedRef<boolean>
  /** 是否正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** 是否正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: ComputedRef<boolean>
  /** 当前阻塞直答/审批项。 */
  blockingApproval: ComputedRef<unknown>
  /** 启动台搜索关键字。 */
  appSearch: Ref<string>
  /** 当前过滤后的可见应用列表。 */
  filteredApps: ComputedRef<HubApp[]>
  /** 是否为贴顶一体刘海形态。 */
  isNotch: ComputedRef<boolean>
  /** 贴顶肩部耳翼几何尺寸。 */
  topEarMetrics: ComputedRef<{ earLeft: number; earRight: number }>
  /** 是否处于减弱动效模式。 */
  motionReduced: ComputedRef<boolean>
  /** 稳态需清除的合成层属性列表字符串。 */
  clearRestingLayerPropsSpec: string
  /** 关闭展开态自绘右键菜单。 */
  closeContextMenu: () => void
  /** 点击应用磁贴启动应用。 */
  launch: (id: string) => Promise<void>
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 启动台应用 Pointer 拖拽排序（6px 防误触 + 幽灵卡片定位 + 稳态防模糊清理）。
 */
export function useAppDragReorder(options: UseAppDragReorderOptions) {
  const {
    appGridEl,
    cardShellEl,
    expanded,
    page,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    blockingApproval,
    appSearch,
    filteredApps,
    isNotch,
    topEarMetrics,
    motionReduced,
    clearRestingLayerPropsSpec,
    closeContextMenu,
    launch,
    isDisposed
  } = options

  const canDragApps = computed(() =>
    expanded.value &&
    page.value === 'applications' &&
    !viewingMail.value &&
    !viewingOrcaActivity.value &&
    !ocrPanelOpen.value &&
    !blockingApproval.value &&
    !appSearch.value.trim() &&
    filteredApps.value.length > 1
  )

  const appDrag = ref<AppDragState>({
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
  })

  let suppressAppClickUntil = 0
  let appReorderSaving = false
  let appDragSettleTimer: ReturnType<typeof setTimeout> | undefined
  let appDragCaptureEl: HTMLElement | null = null
  let appDragCapturePointerId = -1

  function clearAllAppTileRestingLayers(): void {
    const grid = appGridEl.value
    if (!grid) return
    const tiles = Array.from(grid.querySelectorAll<HTMLElement>('.app-tile'))
    if (!tiles.length) return
    gsap.killTweensOf(tiles)
    gsap.set(tiles, { clearProps: clearRestingLayerPropsSpec })
  }

  function releaseAppDragCapture(): void {
    const el = appDragCaptureEl
    const pid = appDragCapturePointerId
    appDragCaptureEl = null
    appDragCapturePointerId = -1
    if (el && pid >= 0) {
      try {
        if (el.hasPointerCapture(pid)) el.releasePointerCapture(pid)
      } catch {
        // 元素卸载或指针已释放时静默忽略
      }
    }
  }

  function detachAppDragListeners(): void {
    window.removeEventListener('pointermove', onAppDragPointerMove)
    window.removeEventListener('pointerup', onAppDragPointerUp)
    window.removeEventListener('pointercancel', onAppDragPointerCancel)
    releaseAppDragCapture()
  }

  function resetAppDragState(): void {
    appDrag.value.tracking = false
    appDrag.value.active = false
    appDrag.value.pointerId = -1
    appDrag.value.appId = ''
    appDrag.value.appName = ''
    appDrag.value.appTarget = ''
    appDrag.value.appColor = ''
    appDrag.value.appInitials = ''
    appDrag.value.overId = null
    appDrag.value.overEdge = null
  }

  function cancelAppDrag(clearLayers = false): void {
    const wasActive = appDrag.value.active
    if (appDrag.value.tracking) {
      detachAppDragListeners()
      resetAppDragState()
    }
    if (wasActive || clearLayers) {
      void nextTick(clearAllAppTileRestingLayers)
    }
  }

  function hitTestAppTile(clientX: number, clientY: number): string | null {
    const grid = appGridEl.value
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
      if (clientX >= r.left - 4 && clientX <= r.right + 4 && clientY >= r.top - 4 && clientY <= r.bottom + 4) {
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
  }

  function onAppTilePointerDown(event: PointerEvent, app: HubApp): void {
    if (event.button !== 0 || !event.isPrimary) return
    if (!canDragApps.value || appReorderSaving) return
    closeContextMenu()
    detachAppDragListeners()
    const tileEl = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
    if (tileEl) {
      try {
        tileEl.setPointerCapture(event.pointerId)
        appDragCaptureEl = tileEl
        appDragCapturePointerId = event.pointerId
      } catch {
        appDragCaptureEl = null
        appDragCapturePointerId = -1
      }
    }
    appDrag.value = {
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
    window.addEventListener('pointermove', onAppDragPointerMove)
    window.addEventListener('pointerup', onAppDragPointerUp)
    window.addEventListener('pointercancel', onAppDragPointerCancel)
  }

  function onAppTileLostPointerCapture(event: PointerEvent): void {
    if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
    // 丢失指针捕获（如系统切窗/弹窗抢焦）时按取消处理，绝不误提交排序。
    finishAppDrag(true)
  }

  function onAppDragPointerMove(event: PointerEvent): void {
    const drag = appDrag.value
    if (!drag.tracking || event.pointerId !== drag.pointerId) return
    if (!(event.buttons & 1)) {
      // 拖出窗口外松开左键后再移回时 buttons 不含左键：必须按取消处理，绝不误提交残留 overId。
      finishAppDrag(true)
      return
    }
    if (!drag.active) {
      if (!exceedsAppDragThreshold(drag.startX, drag.startY, event.clientX, event.clientY, 6)) return
      drag.active = true
      closeContextMenu()
      clearAllAppTileRestingLayers()
    }
    const container = cardShellEl.value
    if (container) {
      const rect = container.getBoundingClientRect()
      const padX = (isNotch.value ? Math.ceil(Math.max(topEarMetrics.value.earLeft, topEarMetrics.value.earRight)) : 0) + 26
      drag.ghostX = Math.round(Math.min(Math.max(event.clientX - rect.left, padX), Math.max(padX, rect.width - padX)))
      drag.ghostY = Math.round(Math.min(Math.max(event.clientY - rect.top, 20), Math.max(20, rect.height - 26)))
    }
    const hitId = hitTestAppTile(event.clientX, event.clientY)
    if (!hitId || hitId === drag.appId) {
      drag.overId = null
      drag.overEdge = null
      return
    }
    const ids = filteredApps.value.map(item => item.id)
    const fromIdx = ids.indexOf(drag.appId)
    const toIdx = ids.indexOf(hitId)
    if (fromIdx < 0 || toIdx < 0) {
      drag.overId = null
      drag.overEdge = null
      return
    }
    drag.overId = hitId
    drag.overEdge = fromIdx < toIdx ? 'after' : 'before'
  }

  function onAppDragPointerUp(event: PointerEvent): void {
    if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
    // 严格仅响应左键释放；中键/右键释放按取消处理，杜绝左键拖拽中途点右键误提交重排。
    if (event.button !== 0) {
      finishAppDrag(true)
      return
    }
    finishAppDrag(false)
  }

  function onAppDragPointerCancel(event: PointerEvent): void {
    if (!appDrag.value.tracking || event.pointerId !== appDrag.value.pointerId) return
    finishAppDrag(true)
  }

  function finishAppDrag(cancelled: boolean): void {
    detachAppDragListeners()
    const wasActive = appDrag.value.active
    const fromId = appDrag.value.appId
    const toId = appDrag.value.overId
    resetAppDragState()
    if (!wasActive) return

    // 一旦进入拖拽重排态，松手立即吞掉随后的 click 事件，绝不误启动应用。
    suppressAppClickUntil = performance.now() + 450
    clearAllAppTileRestingLayers()
    if (!cancelled && fromId && toId && fromId !== toId) {
      void commitAppDragReorder(fromId, toId)
    } else {
      void nextTick(clearAllAppTileRestingLayers)
    }
  }

  async function commitAppDragReorder(fromId: string, toId: string): Promise<void> {
    if (appReorderSaving) return
    appReorderSaving = true
    const visibleIds = filteredApps.value.map(item => item.id)
    let ok = false
    try {
      ok = await reorderAppsByAnchor(visibleIds, fromId, toId)
    } finally {
      appReorderSaving = false
      clearTimeout(appDragSettleTimer)
      // 若重排成功且未减弱动态，放行 watch(filteredApps) 的平滑 Flip 重排动画，
      // 由 playFlipSnapshot.onComplete 与下方兜底定时器负责清空 transform/filter/willChange，避免同帧掐断动效。
      if (!ok || motionReduced.value) {
        await nextTick()
        clearAllAppTileRestingLayers()
      } else {
        appDragSettleTimer = setTimeout(() => {
          if (!isDisposed()) clearAllAppTileRestingLayers()
        }, 420)
      }
    }
  }

  function onAppTileClick(id: string, event: MouseEvent): void {
    if (performance.now() < suppressAppClickUntil) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    closeContextMenu()
    void launch(id)
  }

  onBeforeUnmount(() => {
    clearTimeout(appDragSettleTimer)
    detachAppDragListeners()
  })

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
