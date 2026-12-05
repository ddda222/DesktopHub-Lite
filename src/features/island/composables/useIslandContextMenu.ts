import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from 'vue'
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
  state,
  toggleAppHidden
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
  /** 是否处于桌面原生运行环境。 */
  isDesktop: boolean
  /** 灵动岛命中区根元素。 */
  element: Ref<HTMLElement | null>
  /** 灵动岛主外壳容器。 */
  panel: Ref<HTMLElement | null>
  /** 顶壳容器（split 模式母舰顶栏）。 */
  topShellEl: Ref<HTMLElement | null>
  /** 展开卡片容器（split 模式底部卡片）。 */
  cardShellEl: Ref<HTMLElement | null>
  /** 当前是否处于展开态。 */
  expanded: ComputedRef<boolean>
  /** 当前鼠标是否悬停在灵动岛上。 */
  hovering: Ref<boolean>
  /** 收起态胶囊常驻开关。 */
  keepCapsuleVisible: ComputedRef<boolean>
  /** 是否为贴顶一体刘海形态。 */
  isNotch: ComputedRef<boolean>
  /** 是否为贴顶分层形态。 */
  isSplit: ComputedRef<boolean>
  /** 当前外壳形态枚举。 */
  islandShape: ComputedRef<IslandShape>
  /** 贴顶肩部耳翼几何尺寸。 */
  topEarMetrics: ComputedRef<{ earLeft: number; earRight: number }>
  /** 当前灵动岛功能页。 */
  page: ComputedRef<string>
  /** 启动台应用搜索关键字。 */
  appSearch: Ref<string>
  /** 当前阻塞直答/审批项。 */
  blockingApproval: ComputedRef<unknown>
  /** 是否正在查看邮件视图。 */
  viewingMail: ComputedRef<boolean>
  /** 是否正在查看 Orca 动态视图。 */
  viewingOrcaActivity: ComputedRef<boolean>
  /** 是否正在查看 OCR 识字结果视图。 */
  ocrPanelOpen: ComputedRef<boolean>
  /** 外设电量列表（用于菜单刷新同步）。 */
  peripheralDevices: Ref<PeripheralBattery[]>
  /** Orca 状态快照（用于菜单刷新同步）。 */
  orcaStatus: Ref<OrcaStatusSnapshot>
  /** 启动台拖拽状态查询。 */
  isAppDragActive: () => boolean
  /** 启动台拖拽追踪状态查询。 */
  isAppDragTracking: () => boolean
  /** 取消启动台应用拖拽。 */
  cancelAppDrag: (clearLayers?: boolean) => void
  /** 展开后指针是否已离开过灵动岛。 */
  isLeftAfterExpand: () => boolean
  /** 清除延迟离开计时器。 */
  clearLeaveTimer: () => void
  /** 当前是否处于编辑/锁定态。 */
  editing: () => boolean
  /** 触发离开收起逻辑。 */
  leave: () => void
  /** 触发胶囊原位反馈。 */
  showFeedback: (kind: string, customLabel?: string, customTooltip?: string, urgent?: boolean) => void
  /** 组件是否已卸载。 */
  isDisposed: () => boolean
}

/**
 * 展开态自绘右键菜单：
 * 严守 HRGN 内边界（Clamp & Flip），按三形态自动选择挂载容器并派发常驻/刷新/分类/隐藏动作。
 */
export function useIslandContextMenu(options: UseIslandContextMenuOptions) {
  const {
    isDesktop,
    element,
    panel,
    topShellEl,
    cardShellEl,
    expanded,
    hovering,
    keepCapsuleVisible,
    isNotch,
    isSplit,
    islandShape,
    topEarMetrics,
    page,
    appSearch,
    blockingApproval,
    viewingMail,
    viewingOrcaActivity,
    ocrPanelOpen,
    peripheralDevices,
    orcaStatus,
    isAppDragActive,
    isAppDragTracking,
    cancelAppDrag,
    isLeftAfterExpand,
    clearLeaveTimer,
    editing,
    leave,
    showFeedback,
    isDisposed
  } = options

  const contextMenuEl = ref<HTMLElement | null>(null)
  const togglingKeepCapsule = ref(false)
  const contextMenu = ref<IslandContextMenuState>({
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
  })

  const contextMenuApp = computed(() =>
    contextMenu.value.appId ? state.apps.find(item => item.id === contextMenu.value.appId) ?? null : null
  )
  const contextMenuCategories = computed(() => [
    ...state.categories.filter(cat => cat.id !== 'all'),
    { id: 'all', name: '未分类' }
  ])
  let refreshingIsland = false

  function normalizedAppCategoryId(app: { categoryId: string }): string {
    return state.categories.some(cat => cat.id !== 'all' && cat.id === app.categoryId)
      ? app.categoryId
      : 'all'
  }

  function closeContextMenu(): void {
    if (!contextMenu.value.open) return
    contextMenu.value.open = false
    contextMenu.value.appId = null
    // 与 handleThemedSelectClosed 对齐：关闭菜单后若指针此前已离开展开面板，按需补触发收起。
    void nextTick(() => {
      if (isDisposed() || !expanded.value) return
      if (element.value?.matches(':hover')) {
        hovering.value = true
        clearLeaveTimer()
      } else if (isLeftAfterExpand() && !editing()) {
        leave()
      }
    })
  }

  function contextMenuHostEl(host: 'panel' | 'card' | 'top'): HTMLElement | null {
    if (host === 'top') return topShellEl.value
    if (host === 'card') return cardShellEl.value
    return panel.value
  }

  function contextMenuSafePadding(host: 'panel' | 'card' | 'top') {
    const earL = (isNotch.value || (isSplit.value && host === 'top')) ? Math.ceil(topEarMetrics.value.earLeft) : 0
    const earR = (isNotch.value || (isSplit.value && host === 'top')) ? Math.ceil(topEarMetrics.value.earRight) : 0
    if (host === 'top') {
      return {
        top: 4,
        right: earR + 8,
        bottom: 4,
        left: earL + 8
      }
    }
    return {
      top: host === 'panel' ? 6 : 8,
      right: earR + 8,
      bottom: 22,
      left: earL + 8
    }
  }

  function repositionContextMenu(): void {
    if (!contextMenu.value.open) return
    const panelEl = panel.value
    const hostEl = contextMenuHostEl(contextMenu.value.host)
    if (!panelEl || !hostEl) return
    const panelRect = panelEl.getBoundingClientRect()
    const hostRect = hostEl.getBoundingClientRect()
    if (hostRect.width <= 0 || hostRect.height <= 0) return
    const estimated = estimateContextMenuSize(contextMenu.value.mode, contextMenu.value.host)
    const measuredW = contextMenuEl.value?.offsetWidth || estimated.width
    const measuredH = contextMenuEl.value?.offsetHeight || estimated.height
    const pos = computeContextMenuPosition({
      anchorX: contextMenu.value.anchorX,
      anchorY: contextMenu.value.anchorY,
      containerWidth: hostRect.width,
      containerHeight: hostRect.height,
      menuWidth: measuredW,
      menuHeight: measuredH,
      padding: contextMenuSafePadding(contextMenu.value.host)
    })
    contextMenu.value.left = Math.round((hostRect.left - panelRect.left) + pos.left)
    contextMenu.value.top = Math.round((hostRect.top - panelRect.top) + pos.top)
    contextMenu.value.maxWidth = pos.maxWidth
    contextMenu.value.maxHeight = pos.maxHeight
  }

  function onIslandContextMenu(event: MouseEvent): void {
    // 仅在灵动岛展开态接管右键菜单；收起态胶囊沿用原快捷操作条。
    if (!expanded.value) return
    // 拖拽进行中点右键：立即取消拖拽并拦截原生菜单，绝不误提交排序或弹出干扰菜单。
    if (isAppDragActive() || isAppDragTracking()) {
      event.preventDefault()
      event.stopPropagation()
      cancelAppDrag(true)
      return
    }
    // 输入框豁免：可编辑控件放行原生右键菜单（复制/粘贴/剪切）。
    if (isEditableContextTarget(event.target)) {
      closeContextMenu()
      return
    }
    event.preventDefault()
    event.stopPropagation()

    const panelEl = panel.value
    if (!panelEl) return

    // 按三形态 HRGN 精确选择挂载与定位容器：
    // - floating / notch 一体形态：整块 panel 同属一块连续 HRGN，顶栏与正文均就地弹出；
    // - split 贴顶分层形态：顶栏锚定在 topShellEl 内弹紧凑刷新菜单，下方卡片锚定在 cardShellEl 内，绝不跨 8px 缝隙跳变。
    let host: 'panel' | 'card' | 'top' = 'panel'
    const targetNode = event.target instanceof Node ? event.target : null
    if (isSplit.value) {
      if (targetNode && topShellEl.value?.contains(targetNode)) {
        host = 'top'
      } else if (targetNode && cardShellEl.value?.contains(targetNode)) {
        host = 'card'
      } else {
        // 透明桥接缝隙仅屏蔽原生菜单，不跨区弹窗。
        closeContextMenu()
        return
      }
    }

    const hostEl = contextMenuHostEl(host)
    if (!hostEl) return
    const panelRect = panelEl.getBoundingClientRect()
    const hostRect = hostEl.getBoundingClientRect()
    const anchorX = event.clientX - hostRect.left
    const anchorY = event.clientY - hostRect.top

    const onAppsPage = host !== 'top' && page.value === 'applications' && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !blockingApproval.value
    const tileEl = onAppsPage && event.target instanceof Element
      ? event.target.closest<HTMLElement>('.app-tile[data-app-id]')
      : null
    const appId = tileEl?.dataset.appId ?? null
    const targetApp = appId ? state.apps.find(item => item.id === appId) ?? null : null
    const mode: 'general' | 'app' = targetApp ? 'app' : 'general'

    const estimated = estimateContextMenuSize(mode, host)
    const pos = computeContextMenuPosition({
      anchorX,
      anchorY,
      containerWidth: hostRect.width,
      containerHeight: hostRect.height,
      menuWidth: estimated.width,
      menuHeight: estimated.height,
      padding: contextMenuSafePadding(host)
    })
    contextMenu.value = {
      open: true,
      mode,
      host,
      appId: targetApp?.id ?? null,
      anchorX,
      anchorY,
      left: Math.round((hostRect.left - panelRect.left) + pos.left),
      top: Math.round((hostRect.top - panelRect.top) + pos.top),
      maxWidth: pos.maxWidth,
      maxHeight: pos.maxHeight
    }
    void nextTick(repositionContextMenu)
  }

  function handleContextOutsidePointerDown(event: PointerEvent): void {
    if (!contextMenu.value.open) return
    const target = event.target instanceof Node ? event.target : null
    if (target && contextMenuEl.value?.contains(target)) return
    closeContextMenu()
  }

  function handleContextEscapeKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return
    if (isAppDragActive()) {
      event.preventDefault()
      event.stopPropagation()
      cancelAppDrag(true)
      return
    }
    if (!contextMenu.value.open) return
    event.preventDefault()
    event.stopPropagation()
    closeContextMenu()
  }

  function handleGlobalScrollCloseMenu(event: Event): void {
    if (!contextMenu.value.open) return
    const target = event.target instanceof Node ? event.target : null
    if (target && contextMenuEl.value?.contains(target)) return
    closeContextMenu()
  }

  function handleNativeWindowBlur(): void {
    closeContextMenu()
    cancelAppDrag(true)
  }

  async function toggleKeepCapsuleVisible(): Promise<void> {
    if (togglingKeepCapsule.value) return
    togglingKeepCapsule.value = true
    const next = !keepCapsuleVisible.value
    try {
      const ok = await setKeepCapsuleVisible(next)
      if (!ok || isDisposed()) return
      const msg = next ? '已开启胶囊常驻' : '已恢复自动隐藏细线'
      // 严格在灵动岛内联反馈（展开态底部轻提示条 / 收起态胶囊原位提示），绝不弹出独立 Toast 窗口。
      if (expanded.value) {
        pushToast(msg, 'success')
      } else {
        showFeedback('copied', msg)
      }
    } finally {
      togglingKeepCapsule.value = false
    }
  }

  async function handleContextToggleKeepCapsule(): Promise<void> {
    closeContextMenu()
    await toggleKeepCapsuleVisible()
  }

  async function handleContextRefresh(): Promise<void> {
    closeContextMenu()
    if (refreshingIsland) return
    refreshingIsland = true
    try {
      await Promise.allSettled([
        bootstrap(true),
        refreshShelf(),
        isDesktop
          ? invokeHost<PeripheralBatterySnapshot>('peripheral_batteries').then(snap => {
              if (!isDisposed()) peripheralDevices.value = snap.devices
            })
          : Promise.resolve(),
        isDesktop
          ? invokeHost<OrcaStatusSnapshot>('orca_status').then(snap => {
              if (!isDisposed()) orcaStatus.value = snap
            })
          : Promise.resolve()
      ])
      if (!isDisposed()) pushToast('已刷新', 'success')
    } finally {
      refreshingIsland = false
    }
  }

  async function handleContextSetCategory(categoryId: string): Promise<void> {
    const app = contextMenuApp.value
    closeContextMenu()
    if (!app) return
    const catName = contextMenuCategories.value.find(c => c.id === categoryId)?.name ?? '未分类'
    if (normalizedAppCategoryId(app) === categoryId) {
      pushToast(`已在「${catName}」分类`, 'info')
      return
    }
    const ok = await setAppCategory(app.id, categoryId)
    if (ok && !isDisposed()) {
      pushToast(`已移至「${catName}」`, 'success')
    }
  }

  async function handleContextHideApp(): Promise<void> {
    const app = contextMenuApp.value
    closeContextMenu()
    if (!app) return
    const ok = await toggleAppHidden(app.id)
    if (ok && !isDisposed()) {
      pushToast(`已隐藏「${app.name}」，可在「设置 → 应用管理」恢复`, 'info')
    }
  }

  watch(expanded, value => {
    if (!value) {
      closeContextMenu()
      cancelAppDrag(true)
    }
  })
  watch(() => state.ui.activeCategoryId, () => {
    closeContextMenu()
    cancelAppDrag(true)
  })
  watch(appSearch, () => {
    closeContextMenu()
    cancelAppDrag(true)
  })
  watch([islandShape, () => state.ui.islandAnchor, blockingApproval, viewingMail, viewingOrcaActivity, ocrPanelOpen], () => {
    closeContextMenu()
    cancelAppDrag(true)
  })

  onMounted(() => {
    document.addEventListener('pointerdown', handleContextOutsidePointerDown, true)
    window.addEventListener('keydown', handleContextEscapeKey, true)
    window.addEventListener('scroll', handleGlobalScrollCloseMenu, true)
    window.addEventListener('resize', closeContextMenu)
    window.addEventListener('blur', handleNativeWindowBlur)
  })

  onBeforeUnmount(() => {
    document.removeEventListener('pointerdown', handleContextOutsidePointerDown, true)
    window.removeEventListener('keydown', handleContextEscapeKey, true)
    window.removeEventListener('scroll', handleGlobalScrollCloseMenu, true)
    window.removeEventListener('resize', closeContextMenu)
    window.removeEventListener('blur', handleNativeWindowBlur)
  })

  return {
    contextMenuEl,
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
