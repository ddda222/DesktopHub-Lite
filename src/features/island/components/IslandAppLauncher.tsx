import {
  forwardRef,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type { ButtonHTMLAttributes, FocusEvent as ReactFocusEvent, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, SyntheticEvent, WheelEvent as ReactWheelEvent } from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/Icon'
import OverflowChipBar from '@/components/OverflowChipBar'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { GlassLens, GlassSearch, LiquidSurface } from '@/components/liquid-glass'
import type { HubApp } from '@/lib/desktop/types'
import { useGsapHover, useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { ensureAppIconsHydrated, iconFor, useHubStore } from '@/store'
import type { AppDragState } from '../composables/useAppDragReorder'
import '../styles/island-subcomponents.css'

const DesktopFilesTab = lazy(() => import('./DesktopFilesTab'))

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

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, ...rest }: PressButtonProps) {
  const ref = useGsapPress<HTMLButtonElement>(pressPose)
  return <button ref={ref} {...rest} />
}

interface AppTileButtonProps {
  app: HubApp
  iconUrl: string
  showAppNames: boolean
  canDragApps: boolean
  appDrag: AppDragState
  categoryLabel: string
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

  const classes = ['app-tile lg-glass-card relative flex flex-col items-center justify-center gap-0.5 rounded-tile p-1 text-ink select-none']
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
        <span className="app-cat-badge lg-glass-chip absolute right-1 top-1 rounded px-1 text-[9px] font-medium text-ink-3" aria-hidden="true">
          {categoryLabel}
        </span>
      )}
      {app.broken && <span className="broken-dot absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-danger" aria-hidden="true" />}
      {!iconUrl || iconBad ? (
        <span className="fallback inline-flex h-6 w-6 items-center justify-center rounded-[5px] bg-[var(--glass-chip-bg)] text-[11px] font-semibold text-ink">
          {app.initials}
        </span>
      ) : (
        <img src={iconUrl} alt="" draggable={false} onLoad={handleIconLoad} onError={() => setIconBad(true)} />
      )}
      {showAppNames && <span className="app-name is-inline w-full truncate text-center text-2xs leading-tight text-ink-2">{app.name}</span>}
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

    const [activeTab, setActiveTab] = useState<'apps' | 'files'>('apps')
    const [appNameTip, setAppNameTip] = useState<{ text: string; x: number; y: number } | null>(null)
    const [catFade, setCatFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false })
    const launcherSegRef = useRef<HTMLDivElement | null>(null)
    const categoriesNavRef = useRef<HTMLElement | null>(null)
    const appGridRef = useRef<HTMLDivElement | null>(null)
    const mergedAppGridRef = useCallback(
      (el: HTMLDivElement | null) => {
        appGridRef.current = el
        bindAppGridEl(el)
      },
      [bindAppGridEl]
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

    // 监测分类导航栏横向溢出状态，用于边缘渐隐提示避免尾项看起来像被硬裁
    const syncCatFade = useCallback(() => {
      const nav = categoriesNavRef.current
      if (!nav) {
        setCatFade((prev) => (prev.left || prev.right ? { left: false, right: false } : prev))
        return
      }
      const left = nav.scrollLeft > 2
      const right = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 2
      setCatFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
    }, [])

    useEffect(() => {
      if (activeTab !== 'apps') return
      syncCatFade()
      const nav = categoriesNavRef.current
      if (!nav) return
      const onScroll = () => syncCatFade()
      nav.addEventListener('scroll', onScroll, { passive: true })
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncCatFade) : null
      ro?.observe(nav)
      return () => {
        nav.removeEventListener('scroll', onScroll)
        ro?.disconnect()
      }
    }, [activeTab, categories, expanded, syncCatFade])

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
      if (activeTab === 'files') {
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

    return (
      <>
        <div className="applications flex min-h-0 flex-1 flex-col gap-2 text-ink">
          <div className="app-toolbar flex items-center justify-between gap-2">
            <div ref={launcherSegRef} className="launcher-mode-seg lg-glass-trough relative inline-flex flex-none items-center gap-0.5 rounded-tile p-0.5" role="tablist" aria-label="应用面板视图切换">
              {!reducedMotion && (
                <GlassLens
                  containerRef={launcherSegRef}
                  activeKey={activeTab}
                  activeSelector=".launcher-mode-btn.is-active"
                  radius="var(--r-chip, 10px)"
                />
              )}
              <PressButton
                pressPose={actionTapPose}
                type="button"
                role="tab"
                className={`launcher-mode-btn relative z-[1] inline-flex h-6 items-center gap-1 rounded-chip px-2.5 text-xs font-medium transition-colors ${activeTab === 'apps' ? (reducedMotion ? 'is-active lg-glass-selected text-ink font-semibold' : 'is-active text-ink font-semibold') : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'}`}
                aria-selected={activeTab === 'apps'}
                onClick={() => setActiveTab('apps')}
              >
                <Icon name="grid" size={14} />
                <span>应用</span>
              </PressButton>
              <PressButton
                pressPose={actionTapPose}
                type="button"
                role="tab"
                className={`launcher-mode-btn relative z-[1] inline-flex h-6 items-center gap-1 rounded-chip px-2.5 text-xs font-medium transition-colors ${activeTab === 'files' ? (reducedMotion ? 'is-active lg-glass-selected text-ink font-semibold' : 'is-active text-ink font-semibold') : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'}`}
                aria-selected={activeTab === 'files'}
                onClick={() => setActiveTab('files')}
              >
                <Icon name="folder" size={14} />
                <span>桌面文件</span>
              </PressButton>
            </div>
            {activeTab === 'apps' && (
              <GlassSearch
                className="min-w-0 flex-1 max-w-[230px]"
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
            )}
          </div>

          {activeTab === 'apps' ? (
            <>
              <div className="app-filter-row flex min-w-0 items-center gap-2">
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

              {!filteredApps.length ? (
                <LiquidSurface flat variant="card" className="empty-guide-card flex flex-col items-center justify-center gap-2 rounded-card px-4 py-8 text-center" role="status">
                  <span className="empty-guide-icon" aria-hidden="true">
                    <Icon name={modelValue ? 'search' : 'grid'} size={20} />
                  </span>
                  <strong className="empty-guide-title">
                    {modelValue ? '未找到匹配的应用' : '当前分类暂无应用'}
                  </strong>
                  <PressButton
                    pressPose={actionTapPose}
                    type="button"
                    className="empty-guide-cta"
                    onClick={() => (modelValue ? onUpdateModelValue('') : onOpenAppsSettings())}
                  >
                    <Icon name={modelValue ? 'close' : 'plus'} size={13} />
                    <span>{modelValue ? '清空筛选' : '添加常用应用'}</span>
                  </PressButton>
                </LiquidSurface>
              ) : (
                <div
                  className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-hidden"
                  onWheel={handleAppGridWheel}
                >
                  <div
                    ref={mergedAppGridRef}
                    className={`app-grid grid min-h-0 flex-1 content-start gap-1.5 overflow-hidden${showAppNames ? ' with-names' : ''}${appDrag.active ? ' is-reordering' : ''}`}
                  >
                    {appPager.pageItems.map((app) => (
                      <AppTileButton
                        key={app.id}
                        app={app}
                        iconUrl={resolveIcon(app.target)}
                        showAppNames={showAppNames}
                        canDragApps={canDragApps}
                        appDrag={appDrag}
                        categoryLabel={cardCategoryLabel(app)}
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
            </>
          ) : (
            <Suspense fallback={<div className="empty-guide-card df-empty lg-glass-card text-xs text-ink-2">正在加载桌面文件…</div>}>
              <DesktopFilesTab actionTapPose={actionTapPose} reducedMotion={reducedMotion} />
            </Suspense>
          )}
        </div>

        {ghostTarget &&
          expanded &&
          activeTab === 'apps' &&
          appDrag.active &&
          createPortal(
            <div
              className="app-drag-ghost lg-glass-panel pointer-events-none fixed z-[90] flex items-center gap-1.5 rounded-tile px-2.5 py-1.5 text-xs font-medium text-ink shadow-pop"
              style={{ left: `${appDrag.ghostX}px`, top: `${appDrag.ghostY}px` }}
              aria-hidden="true"
            >
              {resolveIcon(appDrag.appTarget) ? (
                <img src={resolveIcon(appDrag.appTarget)} alt="" draggable={false} />
              ) : (
                <span className="fallback inline-flex h-7 w-7 flex-none items-center justify-center rounded-tile bg-[var(--glass-chip-bg)] text-xs font-semibold text-ink">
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
              className="app-name-tip lg-glass-chip pointer-events-none fixed z-[95] rounded-chip px-2 py-0.5 text-2xs font-medium text-ink shadow-card"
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
