import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ComponentType
} from 'react'
import type { FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, SyntheticEvent, WheelEvent as ReactWheelEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import OverflowChipBar from '@/components/OverflowChipBar'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import SlidingTabs from '@/components/SlidingTabs'
import { RbHoldButton } from '@/components/rb'
import { GlassSearch } from '@/components/liquid-glass'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import {
  DESKTOP_FILES_VIEW_STORAGE_KEY,
  normalizeDesktopFilesViewMode,
  type DesktopFilesViewMode
} from '@/features/island/desktopFileUtils'
import type { HubApp } from '@/lib/desktop/types'
import { useGsapHover, useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { ensureAppIconsHydrated, iconFor, useHubStore } from '@/store'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import type { AppDragState } from '../composables/useAppDragReorder'
import type { DesktopFilesTabHandle, DesktopFilesTabProps } from './DesktopFilesTab'
import type { FileShelfHandle, FileShelfProps, ShelfViewMode } from '@/features/files/FileShelf'
import '@/features/files/files.css'
import '../styles/island-subcomponents.css'

export type LauncherTab = 'apps' | 'files' | 'shelf'
const LAUNCHER_TAB_ORDER = ['apps', 'files', 'shelf'] as const

// 桌面文件与文件中转子页同步解析直出缓存：预热完成后切入零 Suspense 空壳闪烁。
let resolvedDesktopFilesTab: ComponentType<DesktopFilesTabProps & { ref?: React.Ref<DesktopFilesTabHandle> }> | null = null
let desktopFilesTabPromise: Promise<{ default: ComponentType<DesktopFilesTabProps & { ref?: React.Ref<DesktopFilesTabHandle> }> }> | null = null
let resolvedFileShelfTab: ComponentType<FileShelfProps & { ref?: React.Ref<FileShelfHandle> }> | null = null
let fileShelfTabPromise: Promise<{ default: ComponentType<FileShelfProps & { ref?: React.Ref<FileShelfHandle> }> }> | null = null

function loadDesktopFilesTab() {
  if (desktopFilesTabPromise) return desktopFilesTabPromise
  const next = import('./DesktopFilesTab')
    .then((mod) => {
      resolvedDesktopFilesTab = mod.default
      return mod
    })
    .catch((err) => {
      desktopFilesTabPromise = null
      throw err
    })
  desktopFilesTabPromise = next
  return next
}

function loadFileShelfTab() {
  if (fileShelfTabPromise) return fileShelfTabPromise
  const next = import('@/features/files/FileShelf')
    .then((mod) => {
      resolvedFileShelfTab = mod.default
      return mod
    })
    .catch((err) => {
      fileShelfTabPromise = null
      throw err
    })
  fileShelfTabPromise = next
  return next
}

function warmDesktopFilesTab(): void {
  if (resolvedDesktopFilesTab) return
  void loadDesktopFilesTab().catch(() => {})
}

function warmFileShelfTab(): void {
  if (resolvedFileShelfTab) return
  void loadFileShelfTab().catch(() => {})
}

const LazyDesktopFilesTab = lazy(loadDesktopFilesTab)
const LazyFileShelfTab = lazy(loadFileShelfTab)

function readDesktopFilesViewMode(): DesktopFilesViewMode {
  try {
    return normalizeDesktopFilesViewMode(window.localStorage.getItem(DESKTOP_FILES_VIEW_STORAGE_KEY))
  } catch {
    return 'list'
  }
}

export interface AppCategoryItem {
  id: string
  name: string
}

export interface IslandAppLauncherProps {
  modelValue: string
  categories: ReadonlyArray<AppCategoryItem>
  activeCategoryId: string
  filteredApps: ReadonlyArray<HubApp>
  showAppNames: boolean
  /** 窄宽模式（4 列应用网格时每页 12 项，防止第 4 行被分页栏腰斩）。 */
  narrow?: boolean
  canDragApps: boolean
  appDrag: AppDragState
  expanded: boolean
  /** 拖拽幽灵卡片的挂载宿主（cardShellEl），确保不被 expanded-content 裁切且坐标系一致。 */
  ghostTarget: HTMLElement | null
  actionTapPose?: GsapPose
  actionHoverPose?: GsapPose
  tileTapPose?: GsapPose
  getDismissSurface: () => HTMLElement | null
  bindAppSearchEl: (el: HTMLInputElement | null) => void
  bindAppGridEl: (el: HTMLElement | null) => void
  reducedMotion?: boolean
  matchedCategoryId?: string | null
  searchActive?: boolean
  requestedTab?: LauncherTab
  requestedTabSeq?: number
  receivingFiles?: boolean
  onActiveTabChange?: (tab: LauncherTab) => void
  onUpdateModelValue: (value: string) => void
  onLaunchFirst: () => void
  onSelectCategory: (categoryId: string) => void
  onOpenAppsSettings: () => void
  onCloseContextMenu: () => void
  onTilePointerDown: (event: ReactPointerEvent<HTMLElement>, app: HubApp) => void
  onTileLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  onTileClick: (appId: string, event: ReactMouseEvent<HTMLElement>) => void
}

export interface IslandAppLauncherHandle {
  hideAppNameTip: () => void
}

interface AppTileButtonProps {
  app: HubApp
  iconUrl: string
  showAppNames: boolean
  canDragApps: boolean
  appDrag: AppDragState
  categoryLabel: string
  /** 搜索时的第一个结果（Enter 会启动它）：只加选中浮起视觉 */
  firstHit?: boolean
  hoverPose?: GsapPose
  tapPose?: GsapPose
  onPointerDown: (event: ReactPointerEvent<HTMLElement>, app: HubApp) => void
  onLostPointerCapture: (event: ReactPointerEvent<HTMLElement>) => void
  onShowTip: (app: HubApp, event: ReactMouseEvent<HTMLButtonElement> | ReactFocusEvent<HTMLButtonElement>) => void
  onHideTip: () => void
  onClick: (appId: string, event: ReactMouseEvent<HTMLElement>) => void
}

const whiteIconCache = new Map<string, boolean>()

function AppTileButton({
  app,
  iconUrl,
  showAppNames,
  canDragApps,
  appDrag,
  categoryLabel,
  firstHit = false,
  hoverPose,
  tapPose,
  onPointerDown,
  onLostPointerCapture,
  onShowTip,
  onHideTip,
  onClick
}: AppTileButtonProps) {
  const [iconBad, setIconBad] = useState(() => Boolean(iconUrl && whiteIconCache.get(iconUrl)))
  useEffect(() => {
    setIconBad(Boolean(iconUrl && whiteIconCache.get(iconUrl)))
  }, [iconUrl])
  const handleIconLoad = useCallback((event: SyntheticEvent<HTMLImageElement>) => {
    if (!iconUrl) return
    const cached = whiteIconCache.get(iconUrl)
    if (cached !== undefined) {
      if (cached) setIconBad(true)
      return
    }
    const img = event.currentTarget
    try {
      const size = 32
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = size
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.drawImage(img, 0, 0, size, size)
      const data = ctx.getImageData(0, 0, size, size).data
      let dark = 0
      for (let i = 0; i < data.length; i += 4) {
        const a = data[i + 3] / 255
        const lum = (0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]) * a + 255 * (1 - a)
        if (lum < 238) dark += 1
      }
      const isBad = dark < size * size * 0.01
      if (whiteIconCache.size > 200) whiteIconCache.clear()
      whiteIconCache.set(iconUrl, isBad)
      if (isBad) setIconBad(true)
    } catch {
      // ignore canvas read errors and keep the image
    }
  }, [iconUrl])
  const hoverRef = useGsapHover<HTMLButtonElement>(appDrag.active ? undefined : hoverPose)
  const pressRef = useGsapPress<HTMLButtonElement>(appDrag.active ? undefined : tapPose)
  const mergedRef = useCallback(
    (node: HTMLButtonElement | null) => {
      ;(hoverRef as { current: HTMLButtonElement | null }).current = node
      ;(pressRef as { current: HTMLButtonElement | null }).current = node
    },
    [hoverRef, pressRef]
  )

  const classes = ['app-tile quiet-tile relative flex flex-col items-center justify-center gap-0.5 rounded-tile p-1 text-ink select-none']
  if (firstHit) classes.push('is-first-hit')
  if (app.broken) classes.push('is-broken')
  if (canDragApps) classes.push('is-draggable')
  if (appDrag.active && appDrag.appId === app.id) classes.push('is-drag-source')
  if (appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'before') {
    classes.push('is-drag-over-before')
  }
  if (appDrag.active && appDrag.overId === app.id && appDrag.overEdge === 'after') {
    classes.push('is-drag-over-after')
  }

  return (
    <button
      ref={mergedRef}
      data-app-id={app.id}
      data-dhl-part="app-tile"
      data-fx-row="grid-cell"
      draggable={false}
      className={classes.join(' ')}
      type="button"
      aria-label={app.broken ? `${app.name}（目标已失效）` : app.name}
      onPointerDown={(e) => onPointerDown(e, app)}
      onLostPointerCapture={(e) => onLostPointerCapture(e)}
      onMouseEnter={(e) => onShowTip(app, e)}
      onMouseLeave={onHideTip}
      onFocus={(e) => onShowTip(app, e)}
      onBlur={onHideTip}
      onDragStart={(e) => e.preventDefault()}
      onClick={(e) => onClick(app.id, e)}
    >
      {categoryLabel && (
        <span className="app-cat-badge absolute right-1 top-0.5 font-medium" aria-hidden="true">
          {categoryLabel}
        </span>
      )}
      {app.broken && <span className="broken-dot absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />}
      {!iconUrl || iconBad ? (
        <span className="fallback inline-flex h-6 w-6 items-center justify-center rounded-inner bg-[var(--quiet-chip,var(--glass-chip-bg))] text-ctrl font-medium text-ink">
          {app.initials}
        </span>
      ) : (
        <img src={iconUrl} alt="" draggable={false} onLoad={handleIconLoad} onError={() => setIconBad(true)} />
      )}
      {showAppNames && <span className="app-name is-inline w-full truncate text-center text-meta leading-tight text-ink-2">{app.name}</span>}
    </button>
  )
}

const IslandAppLauncher = forwardRef<IslandAppLauncherHandle, IslandAppLauncherProps>(
  function IslandAppLauncher(
    {
      modelValue,
      categories,
      activeCategoryId,
      filteredApps,
      showAppNames,
      narrow = false,
      canDragApps,
      appDrag,
      expanded,
      ghostTarget,
      actionTapPose,
      actionHoverPose,
      tileTapPose,
      getDismissSurface,
      bindAppSearchEl,
      bindAppGridEl,
      reducedMotion = false,
      matchedCategoryId,
      searchActive,
      requestedTab,
      requestedTabSeq = 0,
      receivingFiles = false,
      onActiveTabChange,
      onUpdateModelValue,
      onLaunchFirst,
      onSelectCategory,
      onOpenAppsSettings,
      onCloseContextMenu,
      onTilePointerDown,
      onTileLostPointerCapture,
      onTileClick
    },
    ref
  ) {
    // 订阅图标映射，并在展开应用启动器时按需水合图标（避免冷启动收起态常驻全部图标 base64）
    const iconsMap = useHubStore((s) => s.icons)
    const appsCount = useHubStore((s) => s.apps.length)
    useEffect(() => {
      if (expanded && appsCount > 0) {
        void ensureAppIconsHydrated()
      }
    }, [expanded, appsCount])

    const [activeTab, setActiveTab] = useState<LauncherTab>('apps')
    const lastTabSeqRef = useRef(0)
    const [, setDesktopReadyTick] = useState(0)
    const [desktopQuery, setDesktopQuery] = useState('')
    const [desktopViewMode, setDesktopViewModeState] = useState<DesktopFilesViewMode>(() =>
      readDesktopFilesViewMode()
    )
    const [shelfViewMode, setShelfViewMode] = useState<ShelfViewMode>('stack')
    const [shelfSummary, setShelfSummary] = useState<{ count: number; busy: boolean; activity: string }>({
      count: 0,
      busy: false,
      activity: ''
    })
    const [desktopMeta, setDesktopMeta] = useState<{
      total: number
      filtered: number
      loading: boolean
    }>({ total: 0, filtered: 0, loading: false })
    const showDesktopLoading = useDelayedLoading(desktopMeta.loading)
    const shelfAddLock = useWidthLock(shelfSummary.busy)
    const [appNameTip, setAppNameTip] = useState<{ text: string; x: number; y: number } | null>(null)
    const desktopFilesRef = useRef<DesktopFilesTabHandle | null>(null)
    const fileShelfRef = useRef<FileShelfHandle | null>(null)
    const bodyRef = useRef<HTMLDivElement | null>(null)
    const appGridRef = useRef<HTMLDivElement | null>(null)
    const appStageRef = useRef<HTMLDivElement | null>(null)
    const tabDir = useDirectionalTabDir(activeTab, LAUNCHER_TAB_ORDER)

    useEffect(() => {
      onActiveTabChange?.(activeTab)
    }, [activeTab, onActiveTabChange])

    useEffect(() => {
      if (requestedTab && requestedTabSeq > lastTabSeqRef.current) {
        lastTabSeqRef.current = requestedTabSeq
        setActiveTab(requestedTab)
      }
    }, [requestedTab, requestedTabSeq])

    useDirectionalStagger(bodyRef, {
      activeKey: activeTab,
      dir: tabDir,
      reducedMotion
    })

    // 展开后闲时静默预热桌面文件与文件中转子页，确保首次切入零空壳直出
    useEffect(() => {
      if (!expanded || (resolvedDesktopFilesTab && resolvedFileShelfTab)) return
      const timer = window.setTimeout(() => {
        if (!resolvedDesktopFilesTab) {
          void loadDesktopFilesTab()
            .then(() => setDesktopReadyTick((v) => v + 1))
            .catch(() => {})
        }
        if (!resolvedFileShelfTab) {
          void loadFileShelfTab()
            .then(() => setDesktopReadyTick((v) => v + 1))
            .catch(() => {})
        }
      }, 150)
      return () => window.clearTimeout(timer)
    }, [expanded])
    const mergedAppGridRef = useCallback(
      (el: HTMLDivElement | null) => {
        appGridRef.current = el
        bindAppGridEl(el)
      },
      [bindAppGridEl]
    )

    const setDesktopViewMode = useCallback((mode: DesktopFilesViewMode) => {
      setDesktopViewModeState(mode)
      try {
        window.localStorage.setItem(DESKTOP_FILES_VIEW_STORAGE_KEY, mode)
      } catch {
        // 受限环境静默忽略
      }
    }, [])

    const handleDesktopCountsChange = useCallback(
      (info: { total: number; filtered: number; loading: boolean }) => {
        setDesktopMeta((prev) =>
          prev.total === info.total &&
          prev.filtered === info.filtered &&
          prev.loading === info.loading
            ? prev
            : info
        )
      },
      []
    )

    const gridCols = showAppNames ? (narrow ? 5 : 6) : (narrow ? 6 : 7)
    const tileRowHeight = showAppNames ? 52 : 40
    const appRowsPerPage = useContainerPageSize(
      appGridRef,
      tileRowHeight,
      6,
      showAppNames ? 4 : 5,
      2,
      8,
      `${activeTab}:${showAppNames ? '1' : '0'}:${filteredApps.length > 0}`
    )
    const appPager = usePagedItems(
      filteredApps,
      appRowsPerPage * gridCols,
      `${activeCategoryId}::${modelValue}::${showAppNames ? 'names' : 'icons'}::${narrow ? 'narrow' : 'wide'}`
    )
    const categoryIds = useMemo(() => categories.map((c) => c.id), [categories])
    const categoryDir = useDirectionalTabDir(activeCategoryId, categoryIds)
    const appMotion = useListDirectionalSignal(
      activeCategoryId,
      categoryDir,
      appPager.pageTurnSeq,
      appPager.pageTurnDir
    )
    useDirectionalStagger(appStageRef, {
      activeKey: appMotion.activeKey,
      dir: appMotion.dir,
      reducedMotion,
      enabled: activeTab === 'apps'
    })

    const isSearchActive = searchActive !== undefined ? searchActive : Boolean(modelValue.trim())

    const categoryNameMap = useMemo(() => {
      const map = new Map<string, string>()
      for (const cat of categories) map.set(cat.id, cat.name)
      return map
    }, [categories])

    const searchMatchedCategoryIds = useMemo(() => {
      const set = new Set<string>()
      if (!isSearchActive) return set
      if (matchedCategoryId) set.add(matchedCategoryId)
      for (const app of filteredApps) {
        if (app.categoryId) set.add(app.categoryId)
      }
      return set
    }, [isSearchActive, matchedCategoryId, filteredApps])

    function isCategorySearchMatched(categoryId: string): boolean {
      if (!isSearchActive || categoryId === activeCategoryId) return false
      if (matchedCategoryId === categoryId) return true
      if (categoryId === 'all') return false
      return searchMatchedCategoryIds.has(categoryId)
    }

    function isPrimaryMatchedCategory(categoryId: string): boolean {
      return isSearchActive && categoryId !== activeCategoryId && matchedCategoryId === categoryId
    }

    function cardCategoryLabel(app: HubApp): string {
      if (!isSearchActive) return ''
      if (!app.categoryId || app.categoryId === 'all') return ''
      if (app.categoryId === activeCategoryId) return ''
      return categoryNameMap.get(app.categoryId) ?? ''
    }

    const hideAppNameTip = useCallback(() => {
      setAppNameTip(null)
    }, [])

    useImperativeHandle(ref, () => ({ hideAppNameTip }), [hideAppNameTip])

    const showAppNameTip = useCallback(
      (
        app: HubApp,
        event: ReactMouseEvent<HTMLButtonElement> | ReactFocusEvent<HTMLButtonElement>
      ) => {
        if (showAppNames) return
        const target = event.currentTarget
        if (!(target instanceof HTMLElement)) return
        const rect = target.getBoundingClientRect()
        const surface = getDismissSurface()
        const surfaceRect = surface?.getBoundingClientRect()
        const radius = surface ? parseFloat(getComputedStyle(surface).borderTopLeftRadius) || 16 : 16
        const vPad = Math.max(12, radius)
        const hPad = 4
        const left = surfaceRect?.left ?? 0
        const right = surfaceRect?.right ?? window.innerWidth
        const top = surfaceRect?.top ?? 0
        const bottom = surfaceRect?.bottom ?? window.innerHeight
        const textWidth = Array.from(app.name).reduce(
          (w, ch) => w + (ch.charCodeAt(0) > 127 ? 12 : 6.6),
          0
        )
        const tipWidth = Math.min(160, textWidth + 18)
        const tipHeight = 24.5
        const half = tipWidth / 2
        const centerX = rect.left + rect.width / 2
        const minX = left + hPad + half
        const maxX = right - hPad - half
        const x = minX <= maxX ? Math.min(Math.max(centerX, minX), maxX) : (left + right) / 2
        const below = rect.bottom + 6
        const above = rect.top - tipHeight - 6
        const y =
          below + tipHeight <= bottom - vPad
            ? below
            : above >= top + vPad
              ? above
              : Math.min(Math.max(below, top + vPad), bottom - vPad - tipHeight)
        setAppNameTip({ text: app.name, x, y })
      },
      [showAppNames, getDismissSurface]
    )

    useEffect(() => {
      if (showAppNames) hideAppNameTip()
    }, [showAppNames, hideAppNameTip])

    const tabCleanupRef = useRef({ hideAppNameTip, onCloseContextMenu, bindAppSearchEl, bindAppGridEl })
    tabCleanupRef.current = { hideAppNameTip, onCloseContextMenu, bindAppSearchEl, bindAppGridEl }

    useEffect(() => {
      if (activeTab !== 'apps') {
        tabCleanupRef.current.hideAppNameTip()
        tabCleanupRef.current.onCloseContextMenu()
        tabCleanupRef.current.bindAppSearchEl(null)
        tabCleanupRef.current.bindAppGridEl(null)
      }
    }, [activeTab])

    useEffect(() => {
      return () => hideAppNameTip()
    }, [hideAppNameTip])

    const handleAppPageChange = useCallback(
      (nextPage: number) => {
        onCloseContextMenu()
        hideAppNameTip()
        appPager.setPage(nextPage)
      },
      [appPager, hideAppNameTip, onCloseContextMenu]
    )

    const handleAppGridWheel = useCallback(
      (e: ReactWheelEvent<HTMLElement>) => {
        if (appPager.totalPages > 1) {
          onCloseContextMenu()
          hideAppNameTip()
        }
        appPager.onWheel(e)
      },
      [appPager, hideAppNameTip, onCloseContextMenu]
    )

    const resolveIcon = (target: string): string => iconsMap[target] ?? iconFor(target)

    const dfCountBadge = desktopQuery.trim()
      ? `${desktopMeta.filtered}/${desktopMeta.total}`
      : `${desktopMeta.total}`
    const dfCountTitle = desktopQuery.trim()
      ? `桌面条目：${desktopMeta.filtered} / ${desktopMeta.total} 项`
      : `桌面条目：共 ${desktopMeta.total} 项`
    const ResolvedDesktopFilesTab = resolvedDesktopFilesTab ?? LazyDesktopFilesTab
    const ResolvedFileShelfTab = resolvedFileShelfTab ?? LazyFileShelfTab

    return (
      <>
        <div className="applications flex min-h-0 flex-1 flex-col gap-2 text-ink">
          <div data-fx-fixed="true" className="app-toolbar dhl-page-toolbar flex items-center justify-between gap-2 min-w-0">
            <SlidingTabs
              activeKey={activeTab}
              ariaLabel="应用面板视图切换"
              className="launcher-mode-tabs flex-none"
              measureKey={`${dfCountBadge}:${shelfSummary.count}`}
            >
              <button
                type="button"
                role="tab"
                data-dhl-part="tab-item"
                data-active={activeTab === 'apps' ? 'true' : 'false'}
                className={`launcher-mode-btn dhl-tab-text${activeTab === 'apps' ? ' is-active is-on' : ''}`}
                aria-selected={activeTab === 'apps'}
                onClick={() => setActiveTab('apps')}
              >
                <span>应用</span>
              </button>
              <button
                type="button"
                role="tab"
                data-dhl-part="tab-item"
                data-active={activeTab === 'files' ? 'true' : 'false'}
                className={`launcher-mode-btn dhl-tab-text${activeTab === 'files' ? ' is-active is-on' : ''}`}
                aria-selected={activeTab === 'files'}
                onMouseEnter={warmDesktopFilesTab}
                onFocus={warmDesktopFilesTab}
                onClick={() => setActiveTab('files')}
              >
                <span>桌面文件</span>
                {(activeTab === 'files' || desktopMeta.total > 0) && (
                  <span className="dhl-tab-count" title={dfCountTitle}>
                    {dfCountBadge}
                  </span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                data-dhl-part="tab-item"
                data-active={activeTab === 'shelf' ? 'true' : 'false'}
                className={`launcher-mode-btn dhl-tab-text${activeTab === 'shelf' ? ' is-active is-on' : ''}`}
                aria-selected={activeTab === 'shelf'}
                onMouseEnter={warmFileShelfTab}
                onFocus={warmFileShelfTab}
                onClick={() => setActiveTab('shelf')}
              >
                <span>文件中转</span>
                {(activeTab === 'shelf' || shelfSummary.count > 0) && (
                  <span className="dhl-tab-count" title={`文件中转：${shelfSummary.count} 项`}>
                    {shelfSummary.count}
                  </span>
                )}
              </button>
            </SlidingTabs>

            {activeTab === 'apps' ? (
              <GlassSearch
                className="min-w-0 flex-1 max-w-[188px]"
                inputRef={bindAppSearchEl}
                value={modelValue}
                placeholder="搜索应用"
                ariaLabel="筛选应用"
                clearAriaLabel="清空应用搜索"
                onChange={onUpdateModelValue}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    onLaunchFirst()
                  }
                }}
              />
            ) : activeTab === 'files' ? (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
                <GlassSearch
                  className="df-search-box min-w-0 flex-1 max-w-[136px]"
                  value={desktopQuery}
                  placeholder="搜索"
                  ariaLabel="搜索桌面文件"
                  clearAriaLabel="清空桌面文件搜索"
                  onChange={setDesktopQuery}
                />
                <SlidingTabs
                  compact
                  role="group"
                  activeKey={desktopViewMode}
                  ariaLabel="桌面文件视图切换"
                >
                  <button
                    type="button"
                    className={`df-view-btn dhl-tab-text px-1${desktopViewMode === 'list' ? ' is-active is-on' : ''}`}
                    aria-pressed={desktopViewMode === 'list'}
                    onClick={() => setDesktopViewMode('list')}
                  >
                    列表
                  </button>
                  <button
                    type="button"
                    className={`df-view-btn dhl-tab-text px-1${desktopViewMode === 'grid' ? ' is-active is-on' : ''}`}
                    aria-pressed={desktopViewMode === 'grid'}
                    onClick={() => setDesktopViewMode('grid')}
                  >
                    网格
                  </button>
                </SlidingTabs>
                <button
                  type="button"
                  className={`df-refresh-btn dhl-btn-verb dhl-btn-verb-md w-7 px-0${showDesktopLoading && !reducedMotion ? ' is-loading' : ''}`}
                  disabled={desktopMeta.loading}
                  title="刷新桌面文件"
                  aria-label="刷新桌面文件"
                  onClick={() => void desktopFilesRef.current?.refresh()}
                >
                  <Icon name="refresh" size={14} />
                </button>
              </div>
            ) : (
              <div className="flex min-w-0 flex-1 items-center justify-end gap-1">
                <SlidingTabs
                  compact
                  role="group"
                  activeKey={shelfViewMode}
                  ariaLabel="中转视图切换"
                  className="shelf-view-toggle"
                >
                  <button
                    type="button"
                    className={`shelf-view-btn dhl-tab-text px-1${shelfViewMode === 'stack' ? ' is-active is-on' : ''}`}
                    aria-pressed={shelfViewMode === 'stack'}
                    onClick={() => setShelfViewMode('stack')}
                  >
                    网格
                  </button>
                  <button
                    type="button"
                    className={`shelf-view-btn dhl-tab-text px-1${shelfViewMode === 'list' ? ' is-active is-on' : ''}`}
                    aria-pressed={shelfViewMode === 'list'}
                    onClick={() => setShelfViewMode('list')}
                  >
                    列表
                  </button>
                </SlidingTabs>
                {shelfSummary.count > 0 && (
                  <>
                    <button
                      ref={shelfAddLock.ref}
                      style={shelfAddLock.style}
                      type="button"
                      className="dhl-btn-verb dhl-btn-verb-md px-1 text-ink whitespace-nowrap"
                      disabled={shelfSummary.busy}
                      onClick={() => void fileShelfRef.current?.pick()}
                    >
                      <Icon name="plus" size={12} />
                      <span>{shelfSummary.busy && shelfSummary.activity === '选择文件中' ? '选择中…' : '添加'}</span>
                    </button>
                    <RbHoldButton
                      holdDurationMs={700}
                      variant="verb-danger"
                      size="md"
                      className="px-1 whitespace-nowrap"
                      disabled={shelfSummary.busy}
                      ariaLabel="长按清空文件中转"
                      onHold={() => fileShelfRef.current?.clearAll()}
                    >
                      清空
                    </RbHoldButton>
                  </>
                )}
              </div>
            )}
          </div>

          <div ref={bodyRef} className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden">
          {activeTab === 'apps' ? (
            <>
              <div data-fx-row="item" className="app-filter-row flex min-w-0 items-center gap-2">
                <OverflowChipBar
                  ariaLabel="应用分类"
                  activeId={activeCategoryId}
                  onSelect={onSelectCategory}
                  items={categories.map((category) => ({
                    id: category.id,
                    label: category.name,
                    dot: isCategorySearchMatched(category.id),
                    primaryDot: isPrimaryMatchedCategory(category.id)
                  }))}
                />
              </div>

              <div ref={appStageRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {!filteredApps.length ? (
                <QuietEmptyState
                  art={
                    modelValue ? null : (
                      <QuietCardStackArt
                        cards={[
                          <Icon key="l" name="grid" size={18} />,
                          <Icon key="c" name="plus" size={20} />,
                          <Icon key="r" name="folder" size={18} />
                        ]}
                      />
                    )
                  }
                  title={modelValue ? '未找到匹配的应用' : '当前分类暂无应用'}
                  action={{
                    label: modelValue ? '清空筛选' : '添加常用应用',
                    icon: modelValue ? 'close' : 'plus',
                    onClick: () => (modelValue ? onUpdateModelValue('') : onOpenAppsSettings())
                  }}
                  dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'apps-empty' }}
                />
              ) : (
                <div
                  className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden"
                  onWheel={handleAppGridWheel}
                >
                  <div
                    ref={mergedAppGridRef}
                    data-dhl-part="apps-grid"
                    className={`app-grid grid min-h-0 flex-1 content-start gap-1.5 px-0.5 overflow-hidden${showAppNames ? ' with-names' : ''}${appDrag.active ? ' is-reordering' : ''}`}
                  >
                    {appPager.pageItems.map((app, offset) => (
                      <AppTileButton
                        key={app.id}
                        app={app}
                        iconUrl={resolveIcon(app.target)}
                        showAppNames={showAppNames}
                        canDragApps={canDragApps}
                        appDrag={appDrag}
                        categoryLabel={cardCategoryLabel(app)}
                        firstHit={isSearchActive && appPager.page === 0 && offset === 0}
                        hoverPose={actionHoverPose}
                        tapPose={tileTapPose}
                        onPointerDown={onTilePointerDown}
                        onLostPointerCapture={onTileLostPointerCapture}
                        onShowTip={showAppNameTip}
                        onHideTip={hideAppNameTip}
                        onClick={onTileClick}
                      />
                    ))}
                  </div>
                  <PagedStrip
                    page={appPager.page}
                    totalPages={appPager.totalPages}
                    totalItems={filteredApps.length}
                    onPageChange={handleAppPageChange}
                    ariaLabel="应用分页导航"
                  />
                </div>
              )}
              </div>
            </>
          ) : activeTab === 'files' ? (
            <Suspense fallback={<QuietEmptyState compact art={null} title="正在加载桌面文件…" dataAttrs={{ 'data-dhl-part': 'df-empty' }} />}>
              <ResolvedDesktopFilesTab
                ref={desktopFilesRef}
                actionTapPose={actionTapPose}
                reducedMotion={reducedMotion}
                searchQuery={desktopQuery}
                onSearchQueryChange={setDesktopQuery}
                viewMode={desktopViewMode}
                onCountsChange={handleDesktopCountsChange}
              />
            </Suspense>
          ) : (
            <Suspense fallback={<QuietEmptyState compact art={null} title="正在加载文件中转…" dataAttrs={{ 'data-dhl-part': 'shelf-empty' }} />}>
              <ResolvedFileShelfTab
                ref={fileShelfRef}
                embedded
                dragOver={receivingFiles}
                viewMode={shelfViewMode}
                onViewModeChange={setShelfViewMode}
                onSummaryChange={setShelfSummary}
              />
            </Suspense>
          )}
          </div>
        </div>

        {ghostTarget &&
          expanded &&
          activeTab === 'apps' &&
          appDrag.active &&
          createPortal(
            <div
              className="app-drag-ghost quiet-float pointer-events-none fixed z-[90] flex items-center gap-1.5 rounded-control px-2.5 py-1.5 text-ctrl font-medium text-ink"
              style={{ left: `${appDrag.ghostX}px`, top: `${appDrag.ghostY}px` }}
              aria-hidden="true"
            >
              {resolveIcon(appDrag.appTarget) ? (
                <img src={resolveIcon(appDrag.appTarget)} alt="" draggable={false} />
              ) : (
                <span className="fallback inline-flex h-7 w-7 flex-none items-center justify-center rounded-tile bg-[var(--quiet-chip,var(--glass-chip-bg))] text-ctrl font-medium text-ink">
                  {appDrag.appInitials}
                </span>
              )}
              <span className="app-drag-ghost-name max-w-[140px] truncate">{appDrag.appName}</span>
            </div>,
            ghostTarget
          )}

        {appNameTip &&
          !showAppNames &&
          activeTab === 'apps' &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              className="app-name-tip quiet-float pointer-events-none fixed z-[95] rounded-control px-2 py-0.5 text-ctrl font-medium text-ink"
              style={{ left: `${appNameTip.x}px`, top: `${appNameTip.y}px` }}
              aria-hidden="true"
            >
              {appNameTip.text}
            </div>,
            document.body
          )}
      </>
    )
  }
)

export default IslandAppLauncher
