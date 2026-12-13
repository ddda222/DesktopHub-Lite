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
  /** 当前是否处于细线收起态。 */
  tucked: ComputedRef<boolean>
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
  /** 面板目标高度（用于展开动画途中兜底，防止测到过渡瞬间极矮高度而压扁菜单）。 */
  visibleHeight: ComputedRef<number>
  /** 顶壳目标高度（覆盖 floating / notch / split 三形态收起态扩高后的真实目标高度）。 */
  topShellHeight: ComputedRef<number>
  /** split 卡片目标高度。 */
  splitCardHeight: ComputedRef<number>
  /** 顶壳目标宽度（用于收起态水平菜单随胶囊拓宽实时重定位）。 */
  topShellWidth: ComputedRef<number>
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
  /** 取消悬停自动展开定时器（防止收起态右键唤出菜单后被延迟悬停展开抢杀关闭）。 */
  cancelHover: () => void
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
    tucked,
    hovering,
    keepCapsuleVisible,
    isNotch,
    isSplit,
    islandShape,
    topEarMetrics,
    visibleHeight,
    topShellHeight,
    splitCardHeight,
    topShellWidth,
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
    cancelHover,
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
      // floating 收起胶囊圆角较大，左右预留 10px 避开半圆弧顶；贴顶形态按实时耳翼内缩 8px
      const sidePad = (!isNotch.value && !isSplit.value) ? 10 : 8
      return {
        top: 2,
        right: earR + sidePad,
        bottom: 2,
        left: earL + sidePad
      }
    }
    return {
      top: host === 'panel' ? 6 : 8,
      right: earR + 8,
      bottom: 16,
      left: earL + 8
    }
  }

  function expectedHostDimensions(
    host: 'panel' | 'card' | 'top',
    hostRect: DOMRect,
    mode: 'general' | 'app' = contextMenu.value.mode
  ): { width: number; height: number } {
    if (host === 'top') {
      if (!expanded.value) {
        return {
          width: topShellWidth.value,
          height: topShellHeight.value
        }
      }
      return {
        width: Math.max(hostRect.width, topShellWidth.value),
        height: hostRect.height
      }
    }
    if (host === 'card') {
      const appMinCardH = mode === 'app' ? 240 : 0
      return {
        width: hostRect.width,
        height: Math.max(hostRect.height, splitCardHeight.value, appMinCardH)
      }
    }
    const appMinPanelH = mode === 'app' && expanded.value ? 260 : 0
    return {
      width: Math.max(hostRect.width, topShellWidth.value),
      height: Math.max(hostRect.height, expanded.value ? visibleHeight.value : hostRect.height, appMinPanelH)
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
    const dims = expectedHostDimensions(contextMenu.value.host, hostRect, contextMenu.value.mode)
    const estimated = estimateContextMenuSize(contextMenu.value.mode, contextMenu.value.host)
    const measuredW = contextMenuEl.value?.offsetWidth || estimated.width
    const measuredH = contextMenuEl.value?.offsetHeight || estimated.height
    const pos = computeContextMenuPosition({
      anchorX: contextMenu.value.anchorX,
      anchorY: contextMenu.value.anchorY,
      containerWidth: dims.width,
      containerHeight: dims.height,
      menuWidth: measuredW,
      menuHeight: measuredH,
      padding: contextMenuSafePadding(contextMenu.value.host)
    })
    // 收起态全形态（floating / notch / split）下 topShell 目标宽度均与 panel 等宽（offset = 0），
    // 禁止混入扩容瞬间旧窄胶囊在 split flex-center 容器中的瞬时居中差值，杜绝菜单偏右出界。
    if (contextMenu.value.host === 'top') {
      const centeredTop = Math.max(2, Math.floor((dims.height - measuredH) / 2))
      contextMenu.value.left = Math.round(pos.left)
      contextMenu.value.top = centeredTop
      contextMenu.value.maxWidth = pos.maxWidth
      contextMenu.value.maxHeight = Math.max(36, Math.round(dims.height))
    } else {
      contextMenu.value.left = Math.round((hostRect.left - panelRect.left) + pos.left)
      contextMenu.value.top = Math.round((hostRect.top - panelRect.top) + pos.top)
      contextMenu.value.maxWidth = pos.maxWidth
      contextMenu.value.maxHeight = pos.maxHeight
    }
  }

  function onIslandContextMenu(event: MouseEvent): void {
    // 细线隐藏态不弹自绘菜单；收起态胶囊与展开态面板均完整接管右键菜单。
    if (tucked.value) return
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
    cancelHover()
    clearLeaveTimer()

    const panelEl = panel.value
    if (!panelEl) return

    // 按展开态/收起态与三形态 HRGN 精确选择挂载与定位容器：
    // - 收起态（全形态）：锚定 topShellEl，渲染单行水平紧凑菜单（常驻胶囊 + 刷新），完整落入收起胶囊 HRGN；
    // - 展开态 floating / notch：整块 panel 同属连续 HRGN，就地弹出完整纵向菜单；
    // - 展开态 split：无论右键顶栏还是卡片，一律锚定在高度充足的 cardShellEl 内弹出完整纵向菜单，彻底杜绝顶栏 44px 压扁成极矮滚动框。
    let host: 'panel' | 'card' | 'top' = 'panel'
    let forcedAnchorY: number | null = null
    const targetNode = event.target instanceof Node ? event.target : null
    if (!expanded.value) {
      host = 'top'
    } else if (isSplit.value) {
      if (targetNode && cardShellEl.value?.contains(targetNode)) {
        host = 'card'
      } else if (targetNode && topShellEl.value?.contains(targetNode) && cardShellEl.value) {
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
    const anchorY = forcedAnchorY ?? (event.clientY - hostRect.top)

    const onAppsPage = expanded.value && host !== 'top' && page.value === 'applications' && !viewingMail.value && !viewingOrcaActivity.value && !ocrPanelOpen.value && !blockingApproval.value
    const tileEl = onAppsPage && event.target instanceof Element
      ? event.target.closest<HTMLElement>('.app-tile[data-app-id]')
      : null
    const appId = tileEl?.dataset.appId ?? null
    const targetApp = appId ? state.apps.find(item => item.id === appId) ?? null : null
    const mode: 'general' | 'app' = targetApp ? 'app' : 'general'

    // 先开启菜单标记使 useIslandLayout 立即计入 COMPACT_CONTEXT_MENU_MIN_WIDTH/HEIGHT 目标几何
    contextMenu.value.open = true
    const dims = expectedHostDimensions(host, hostRect, mode)
    // 若收起胶囊因唤出菜单而对称拓宽，将点击锚点同步平移至新宽度坐标系，使菜单精准落在指针处
    const anchorX = host === 'top' && dims.width > hostRect.width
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
    const initialLeft = host === 'top'
      ? Math.round(pos.left)
      : Math.round((hostRect.left - panelRect.left) + pos.left)
    const initialTop = host === 'top'
      ? Math.max(2, Math.floor((dims.height - estimated.height) / 2))
      : Math.round((hostRect.top - panelRect.top) + pos.top)
    contextMenu.value = {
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
    }
    void nextTick(() => {
      repositionContextMenu()
      requestAnimationFrame(repositionContextMenu)
    })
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

  watch(expanded, (value, prev) => {
    if (value !== prev) {
      closeContextMenu()
      cancelAppDrag(true)
    }
  })
  watch(tucked, value => {
    if (value) closeContextMenu()
  })
  watch([visibleHeight, topShellHeight, splitCardHeight, topShellWidth], () => {
    if (contextMenu.value.open) {
      void nextTick(repositionContextMenu)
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
