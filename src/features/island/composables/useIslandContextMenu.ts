import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject
} from 'react'
import { refreshShelf } from '@/features/files/shelf'
import {
  invokeHost,
  type OrcaStatusSnapshot,
  type PeripheralBattery,
  type PeripheralBatterySnapshot
} from '@/lib/desktop/desktop'
import type { IslandShape } from '@/lib/islandShapes'
import {
  bootstrap,
  pushToast,
  setAppCategory,
  setKeepCapsuleVisible,
  toggleAppHidden,
  useHubStore
} from '@/store'
import { estimateContextMenuSize } from '../capsuleVisibility'
import { computeContextMenuPosition, isEditableContextTarget } from '../contextMenuPosition'

export interface IslandContextMenuState {
  open: boolean
  mode: 'general' | 'app'
  host: 'panel' | 'card' | 'top'
  appId: string | null
  anchorX: number
  anchorY: number
  left: number
  top: number
  maxWidth: number
  maxHeight: number
}

export interface UseIslandContextMenuOptions {
  elementRef: RefObject<HTMLElement | null>
  panelRef: RefObject<HTMLElement | null>
  topShellRef: RefObject<HTMLElement | null>
  cardShellRef: RefObject<HTMLElement | null>
  chromeRef?: RefObject<HTMLElement | null>
  chromeHeight?: number
  expanded: boolean
  tucked: boolean
  setHovering: (value: boolean) => void
  keepCapsuleVisible: boolean
  isNotch: boolean
  isSplit: boolean
  islandShape: IslandShape
  topEarMetrics: { earLeft: number; earRight: number }
  visibleHeight: number
  topShellHeight: number
  splitCardHeight: number
  topShellWidth: number
  page: string
  appSearch: string
  blockingApproval: unknown
  viewingMail: boolean
  viewingOrcaActivity: boolean
  ocrPanelOpen: boolean
  setPeripheralDevices: (devices: PeripheralBattery[]) => void
  setOrcaStatus: (snap: OrcaStatusSnapshot) => void
  isAppDragActive: () => boolean
  isAppDragTracking: () => boolean
  cancelAppDrag: (clearLayers?: boolean) => void
  isLeftAfterExpand: () => boolean
  cancelHover: () => void
  clearLeaveTimer: () => void
  editing: () => boolean
  leave: () => void
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
}

const INITIAL_MENU: IslandContextMenuState = {
  open: false,
  mode: 'general',
  host: 'panel',
  appId: null,
  anchorX: 0,
  anchorY: 0,
  left: 8,
  top: 8,
  maxWidth: 220,
  maxHeight: 240
}

/**
 * 展开态/收起态自绘右键菜单：严守 HRGN 内边界（Clamp & Flip）。
 */
export function useIslandContextMenu(options: UseIslandContextMenuOptions) {
  const optsRef = useRef(options)
  optsRef.current = options

  const apps = useHubStore((s) => s.apps)
  const categories = useHubStore((s) => s.categories)
  const activeCategoryId = useHubStore((s) => s.ui.activeCategoryId)
  const islandAnchor = useHubStore((s) => s.ui.islandAnchor)

  const contextMenuRef = useRef<HTMLElement | null>(null)
  const [togglingKeepCapsule, setTogglingKeepCapsule] = useState(false)
  const [contextMenu, setContextMenu] = useState<IslandContextMenuState>(INITIAL_MENU)
  const menuRef = useRef(contextMenu)
  menuRef.current = contextMenu
  const disposedRef = useRef(false)
  const refreshingRef = useRef(false)

  const contextMenuApp = useMemo(
    () => (contextMenu.appId ? apps.find((item) => item.id === contextMenu.appId) ?? null : null),
    [contextMenu.appId, apps]
  )

  const contextMenuCategories = useMemo(
    () => [...categories.filter((cat) => cat.id !== 'all'), { id: 'all', name: '未分类' }],
    [categories]
  )

  const normalizedAppCategoryId = useCallback(
    (app: { categoryId: string }): string =>
      categories.some((cat) => cat.id !== 'all' && cat.id === app.categoryId)
        ? app.categoryId
        : 'all',
    [categories]
  )

  const closeContextMenu = useCallback(() => {
    if (!menuRef.current.open) return
    setContextMenu((prev) => ({ ...prev, open: false, appId: null }))
    requestAnimationFrame(() => {
      const cur = optsRef.current
      if (disposedRef.current || !cur.expanded) return
      if (cur.elementRef.current?.matches(':hover')) {
        cur.setHovering(true)
        cur.clearLeaveTimer()
      } else if (cur.isLeftAfterExpand() && !cur.editing()) {
        cur.leave()
      }
    })
  }, [])

  const contextMenuHostEl = useCallback((host: 'panel' | 'card' | 'top'): HTMLElement | null => {
    const cur = optsRef.current
    if (host === 'top') return cur.topShellRef.current
    if (host === 'card') return cur.cardShellRef.current
    return cur.panelRef.current
  }, [])

  const contextMenuSafePadding = useCallback((host: 'panel' | 'card' | 'top') => {
    const cur = optsRef.current
    const earL = cur.isNotch || (cur.isSplit && host === 'top') ? Math.ceil(cur.topEarMetrics.earLeft) : 0
    const earR = cur.isNotch || (cur.isSplit && host === 'top') ? Math.ceil(cur.topEarMetrics.earRight) : 0
    if (host === 'top') {
      const sidePad = !cur.isNotch && !cur.isSplit ? 10 : 8
      return { top: 2, right: earR + sidePad, bottom: 2, left: earL + sidePad }
    }
    // 展开态 panel 菜单顶部安全区动态避开顶部导航栏，避免向上翻折遮挡导航图标
    let safeTop = host === 'panel' ? 6 : 8
    if (host === 'panel' && cur.expanded) {
      const panelRect = cur.panelRef.current?.getBoundingClientRect()
      const chromeRect = cur.chromeRef?.current?.getBoundingClientRect()
      if (panelRect && chromeRect && chromeRect.height > 0) {
        safeTop = Math.max(54, Math.ceil(chromeRect.bottom - panelRect.top) + 6)
      } else {
        safeTop = Math.max(54, Math.ceil(cur.chromeHeight ?? 52) + 6)
      }
    }
    return {
      top: safeTop,
      right: earR + 8,
      bottom: 16,
      left: earL + 8
    }
  }, [])

  const expectedHostDimensions = useCallback(
    (host: 'panel' | 'card' | 'top', hostRect: DOMRect, mode: 'general' | 'app') => {
      const cur = optsRef.current
      if (host === 'top') {
        if (!cur.expanded) {
          return { width: cur.topShellWidth, height: cur.topShellHeight }
        }
        return { width: Math.max(hostRect.width, cur.topShellWidth), height: hostRect.height }
      }
      if (host === 'card') {
        const appMinCardH = mode === 'app' ? 240 : 0
        return {
          width: hostRect.width,
          height: Math.max(hostRect.height, cur.splitCardHeight, appMinCardH)
        }
      }
      const appMinPanelH = mode === 'app' && cur.expanded ? 260 : 0
      return {
        width: Math.max(hostRect.width, cur.topShellWidth),
        height: Math.max(hostRect.height, cur.expanded ? cur.visibleHeight : hostRect.height, appMinPanelH)
      }
    },
    []
  )

  const repositionContextMenu = useCallback(() => {
    const m = menuRef.current
    if (!m.open) return
    const panelEl = optsRef.current.panelRef.current
    const hostEl = contextMenuHostEl(m.host)
    if (!panelEl || !hostEl) return
    const panelRect = panelEl.getBoundingClientRect()
    const hostRect = hostEl.getBoundingClientRect()
    if (hostRect.width <= 0 || hostRect.height <= 0) return
    const dims = expectedHostDimensions(m.host, hostRect, m.mode)
    const estimated = estimateContextMenuSize(m.mode, m.host)
    const measuredW = contextMenuRef.current?.offsetWidth || estimated.width
    const measuredH = contextMenuRef.current?.offsetHeight || estimated.height
    const pos = computeContextMenuPosition({
      anchorX: m.anchorX,
      anchorY: m.anchorY,
      containerWidth: dims.width,
      containerHeight: dims.height,
      menuWidth: measuredW,
      menuHeight: measuredH,
      padding: contextMenuSafePadding(m.host)
    })
    if (m.host === 'top') {
      const centeredTop = Math.max(2, Math.floor((dims.height - measuredH) / 2))
      setContextMenu((prev) => ({
        ...prev,
        left: Math.round(pos.left),
        top: centeredTop,
        maxWidth: pos.maxWidth,
        maxHeight: Math.max(36, Math.round(dims.height))
      }))
    } else {
      setContextMenu((prev) => ({
        ...prev,
        left: Math.round(hostRect.left - panelRect.left + pos.left),
        top: Math.round(hostRect.top - panelRect.top + pos.top),
        maxWidth: pos.maxWidth,
        maxHeight: pos.maxHeight
      }))
    }
  }, [contextMenuHostEl, expectedHostDimensions, contextMenuSafePadding])

  const onIslandContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => {
      const cur = optsRef.current
      if (!cur.expanded || cur.tucked) {
        event.preventDefault()
        event.stopPropagation()
        closeContextMenu()
        return
      }
      if (cur.isAppDragActive() || cur.isAppDragTracking()) {
        event.preventDefault()
        event.stopPropagation()
        cur.cancelAppDrag(true)
        return
      }
      if (isEditableContextTarget(event.target)) {
        closeContextMenu()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      cur.cancelHover()
      cur.clearLeaveTimer()

      const panelEl = cur.panelRef.current
      if (!panelEl) return

      let host: 'panel' | 'card' | 'top' = 'panel'
      let forcedAnchorY: number | null = null
      const targetNode = event.target instanceof Node ? event.target : null
      if (!cur.expanded) {
        host = 'top'
      } else if (cur.isSplit) {
        if (targetNode && cur.cardShellRef.current?.contains(targetNode)) {
          host = 'card'
        } else if (targetNode && cur.topShellRef.current?.contains(targetNode) && cur.cardShellRef.current) {
          host = 'card'
          forcedAnchorY = 8
        } else {
          closeContextMenu()
          return
        }
      }

      const hostEl = contextMenuHostEl(host)
      if (!hostEl) return
      const panelRect = panelEl.getBoundingClientRect()
      const hostRect = hostEl.getBoundingClientRect()
      const rawAnchorX = event.clientX - hostRect.left
      const anchorY = forcedAnchorY ?? event.clientY - hostRect.top

      const onAppsPage =
        cur.expanded &&
        host !== 'top' &&
        cur.page === 'applications' &&
        !cur.viewingMail &&
        !cur.viewingOrcaActivity &&
        !cur.ocrPanelOpen &&
        !cur.blockingApproval
      const tileEl =
        onAppsPage && event.target instanceof Element
          ? event.target.closest<HTMLElement>('.app-tile[data-app-id]')
          : null
      const appId = tileEl?.dataset.appId ?? null
      const targetApp = appId ? useHubStore.getState().apps.find((item) => item.id === appId) ?? null : null
      const mode: 'general' | 'app' = targetApp ? 'app' : 'general'

      const dims = expectedHostDimensions(host, hostRect, mode)
      const anchorX =
        host === 'top' && dims.width > hostRect.width
          ? rawAnchorX + (dims.width - hostRect.width) / 2
          : rawAnchorX

      const estimated = estimateContextMenuSize(mode, host)
      const pos = computeContextMenuPosition({
        anchorX,
        anchorY,
        containerWidth: dims.width,
        containerHeight: dims.height,
        menuWidth: estimated.width,
        menuHeight: estimated.height,
        padding: contextMenuSafePadding(host)
      })
      const initialLeft =
        host === 'top'
          ? Math.round(pos.left)
          : Math.round(hostRect.left - panelRect.left + pos.left)
      const initialTop =
        host === 'top'
          ? Math.max(2, Math.floor((dims.height - estimated.height) / 2))
          : Math.round(hostRect.top - panelRect.top + pos.top)

      setContextMenu({
        open: true,
        mode,
        host,
        appId: targetApp?.id ?? null,
        anchorX,
        anchorY,
        left: initialLeft,
        top: initialTop,
        maxWidth: pos.maxWidth,
        maxHeight: host === 'top' ? Math.max(36, Math.round(dims.height)) : pos.maxHeight
      })
      requestAnimationFrame(() => {
        repositionContextMenu()
        requestAnimationFrame(repositionContextMenu)
      })
    },
    [closeContextMenu, contextMenuHostEl, expectedHostDimensions, contextMenuSafePadding, repositionContextMenu]
  )

  const toggleKeepCapsuleVisible = useCallback(async () => {
    if (togglingKeepCapsule) return
    setTogglingKeepCapsule(true)
    const next = !optsRef.current.keepCapsuleVisible
    try {
      const ok = await setKeepCapsuleVisible(next)
      if (!ok || disposedRef.current) return
      const msg = next ? '已开启胶囊常驻' : '已恢复自动隐藏细线'
      if (optsRef.current.expanded) {
        pushToast(msg, 'success')
      } else {
        optsRef.current.showFeedback('copied', msg)
      }
    } finally {
      setTogglingKeepCapsule(false)
    }
  }, [togglingKeepCapsule])

  const handleContextToggleKeepCapsule = useCallback(async () => {
    closeContextMenu()
    await toggleKeepCapsuleVisible()
  }, [closeContextMenu, toggleKeepCapsuleVisible])

  const handleContextRefresh = useCallback(async () => {
    closeContextMenu()
    if (refreshingRef.current) return
    refreshingRef.current = true
    try {
      await Promise.allSettled([
        bootstrap(true),
        refreshShelf(),
        invokeHost<PeripheralBatterySnapshot>('peripheral_batteries').then((snap) => {
          if (!disposedRef.current) optsRef.current.setPeripheralDevices(snap.devices)
        }),
        invokeHost<OrcaStatusSnapshot>('orca_status').then((snap) => {
          if (!disposedRef.current) optsRef.current.setOrcaStatus(snap)
        })
      ])
      if (!disposedRef.current) pushToast('已刷新', 'success')
    } finally {
      refreshingRef.current = false
    }
  }, [closeContextMenu])

  const handleContextSetCategory = useCallback(
    async (categoryId: string) => {
      const app = contextMenuApp
      closeContextMenu()
      if (!app) return
      const catName = contextMenuCategories.find((c) => c.id === categoryId)?.name ?? '未分类'
      if (normalizedAppCategoryId(app) === categoryId) {
        pushToast(`已在「${catName}」分类`, 'info')
        return
      }
      const ok = await setAppCategory(app.id, categoryId)
      if (ok && !disposedRef.current) {
        pushToast(`已移至「${catName}」`, 'success')
      }
    },
    [contextMenuApp, contextMenuCategories, closeContextMenu, normalizedAppCategoryId]
  )

  const handleContextHideApp = useCallback(async () => {
    const app = contextMenuApp
    closeContextMenu()
    if (!app) return
    const ok = await toggleAppHidden(app.id)
    if (ok && !disposedRef.current) {
      pushToast(`已隐藏「${app.name}」，可在「设置 → 应用管理」恢复`, 'info')
    }
  }, [contextMenuApp, closeContextMenu])

  useEffect(() => {
    closeContextMenu()
    optsRef.current.cancelAppDrag(true)
  }, [
    options.expanded,
    activeCategoryId,
    options.appSearch,
    options.islandShape,
    islandAnchor,
    options.blockingApproval,
    options.viewingMail,
    options.viewingOrcaActivity,
    options.ocrPanelOpen,
    closeContextMenu
  ])

  useEffect(() => {
    if (options.tucked) closeContextMenu()
  }, [options.tucked, closeContextMenu])

  useEffect(() => {
    if (contextMenu.open) {
      requestAnimationFrame(repositionContextMenu)
    }
  }, [
    contextMenu.open,
    options.visibleHeight,
    options.topShellHeight,
    options.splitCardHeight,
    options.topShellWidth,
    repositionContextMenu
  ])

  useEffect(() => {
    disposedRef.current = false
    const onPointerDown = (event: PointerEvent) => {
      if (!menuRef.current.open) return
      const target = event.target instanceof Node ? event.target : null
      if (target && contextMenuRef.current?.contains(target)) return
      closeContextMenu()
    }
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (optsRef.current.isAppDragActive()) {
        event.preventDefault()
        event.stopPropagation()
        optsRef.current.cancelAppDrag(true)
        return
      }
      if (!menuRef.current.open) return
      event.preventDefault()
      event.stopPropagation()
      closeContextMenu()
    }
    const onScroll = (event: Event) => {
      if (!menuRef.current.open) return
      const target = event.target instanceof Node ? event.target : null
      if (target && contextMenuRef.current?.contains(target)) return
      closeContextMenu()
    }
    const onBlur = () => {
      closeContextMenu()
      optsRef.current.cancelAppDrag(true)
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onEscape, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', closeContextMenu)
    window.addEventListener('blur', onBlur)
    return () => {
      disposedRef.current = true
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onEscape, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', closeContextMenu)
      window.removeEventListener('blur', onBlur)
    }
  }, [closeContextMenu])

  return {
    contextMenuRef,
    contextMenu,
    contextMenuApp,
    contextMenuCategories,
    togglingKeepCapsule,
    normalizedAppCategoryId,
    closeContextMenu,
    repositionContextMenu,
    onIslandContextMenu,
    toggleKeepCapsuleVisible,
    handleContextToggleKeepCapsule,
    handleContextRefresh,
    handleContextSetCategory,
    handleContextHideApp
  }
}
