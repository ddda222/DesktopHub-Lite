/**
 * 溢出网格：分类里放不下的应用必须可发现，不能直接裁掉。
 * 渲染在独立的 pop 窗口里。
 */
import { useEffect, useMemo, useRef } from 'react'
import Icon from '@/components/Icon'
import { attachGsapHover, attachGsapPress, gsap } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import type { HubApp } from '@/lib/desktop/types'
import {
  closePanel,
  launchApp,
  selectCategoryName,
  useActiveMotionPreset,
  useHubStore
} from '@/store'
import './applications.css'

interface OverflowTileProps {
  app: HubApp
  iconUri: string
  showAppNames: boolean
  hoverPose?: GsapPose
  pressPose?: GsapPose
  onLaunch: (app: HubApp) => void
}

function OverflowTile({
  app,
  iconUri,
  showAppNames,
  hoverPose,
  pressPose,
  onLaunch
}: OverflowTileProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    const el = btnRef.current
    if (!el) return
    const cleanups: Array<() => void> = []
    if (hoverPose) cleanups.push(attachGsapHover(el, hoverPose))
    if (pressPose) cleanups.push(attachGsapPress(el, pressPose))
    return () => {
      for (const fn of cleanups) fn()
    }
  }, [hoverPose, pressPose])

  return (
    <button
      ref={btnRef}
      className={`ov-item relative flex flex-col items-center min-w-0 rounded-tile transition-colors duration-[var(--dur-fast)] hover:bg-[var(--hover)] ${
        !showAppNames ? 'justify-center gap-0 w-full h-full p-0' : 'gap-1 p-1'
      }`}
      type="button"
      title={app.name}
      aria-label={app.broken ? `${app.name}（目标已失效）` : app.name}
      onClick={() => onLaunch(app)}
    >
      {app.broken && !showAppNames && (
        <span
          className="ov-broken-dot absolute top-1 right-1 w-[5px] h-[5px] rounded-full bg-danger pointer-events-none"
          aria-hidden="true"
        />
      )}
      {iconUri ? (
        <img
          className="ov-img w-6 h-6 object-contain pointer-events-none"
          src={iconUri}
          alt={app.name}
          draggable={false}
        />
      ) : (
        <span className="ov-icon inline-flex items-center justify-center w-6 h-6 rounded-chip bg-[var(--glass-chip-bg)] border border-[var(--glass-chip-border)] text-meta font-semibold text-ink">
          {app.initials}
        </span>
      )}
      {showAppNames && (
        <span className="ov-name max-w-full text-meta leading-[1.35] text-ink-2 text-center [overflow-wrap:anywhere] line-clamp-2">
          {app.name}
        </span>
      )}
      {app.broken && showAppNames && (
        <span className="ov-broken text-meta leading-[1.2] text-danger">失效</span>
      )}
    </button>
  )
}

export function OverflowGrid() {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const apps = useHubStore((s) => s.apps)
  const icons = useHubStore((s) => s.icons)
  const activeCategoryId = useHubStore((s) => s.ui.activeCategoryId)
  const showAppNames = useHubStore((s) => s.ui.islandAppearance.showAppNames !== false)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const categoryName = useHubStore(selectCategoryName)
  const motionPreset = useActiveMotionPreset()

  const visibleApps = useMemo(
    () =>
      apps.filter((app) => !app.hidden && (activeCategoryId === 'all' || app.categoryId === activeCategoryId)),
    [apps, activeCategoryId]
  )

  useEffect(() => {
    const el = menuRef.current
    if (!el || reducedMotion) return
    const spec = motionPreset.popTransition
    const tween = gsap.fromTo(
      el,
      { opacity: 0, y: 6, scale: 0.98 },
      { opacity: 1, y: 0, scale: 1, duration: spec.duration, ease: spec.ease, clearProps: 'transform' }
    )
    return () => {
      tween.kill()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const launchingRef = useRef(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePanel()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  async function handleLaunch(app: HubApp): Promise<void> {
    if (launchingRef.current) return
    launchingRef.current = true
    try {
      if (await launchApp(app)) closePanel()
    } finally {
      launchingRef.current = false
    }
  }

  const tileHover = reducedMotion ? undefined : motionPreset.tileHover
  const tileTap = reducedMotion ? undefined : motionPreset.tileTap

  return (
    <div
      ref={menuRef}
      className="menu menu-overflow relative overflow-hidden max-h-[460px] flex flex-col p-2 rounded-card text-ink"
      role="dialog"
      aria-label="全部应用"
    >
      <div className="menu-title flex-none px-1 pt-1 pb-2 text-xs tabular-nums text-ink-3">
        {categoryName} · 全部 {visibleApps.length} 个应用
      </div>
      <div
        data-dhl-part="apps-grid"
        className={`ov-grid scroll-y flex-1 min-h-0 overflow-y-auto overscroll-contain grid content-start gap-1 ${
          !showAppNames
            ? 'is-icon-only grid-cols-[repeat(auto-fill,minmax(40px,1fr))] auto-rows-[40px]'
            : 'grid-cols-5'
        }`}
      >
        {visibleApps.map((app) => (
          <OverflowTile
            key={app.id}
            app={app}
            iconUri={icons[app.target] ?? ''}
            showAppNames={showAppNames}
            hoverPose={tileHover}
            pressPose={tileTap}
            onLaunch={(target) => void handleLaunch(target)}
          />
        ))}
      </div>
      {!visibleApps.length && (
        <div className="ov-empty flex items-center justify-center gap-2 pt-4 pb-3 text-sm text-ink-3">
          <Icon name="grid" size={18} />
          <span>这个分类还没有应用</span>
        </div>
      )}
    </div>
  )
}

export default OverflowGrid
