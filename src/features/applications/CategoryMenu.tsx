/**
 * 分类菜单。渲染在独立的 pop 窗口里。
 */
import { useEffect, useMemo, useRef, type ButtonHTMLAttributes } from 'react'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import { attachGsapPress, gsap } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import {
  closePanel,
  openSettings,
  selectCategoryName,
  setCategory,
  useActiveMotionPreset,
  useHubStore
} from '@/store'
import './applications.css'

interface PressMenuButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressMenuButton({ pressPose, children, ...rest }: PressMenuButtonProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const el = btnRef.current
    if (!el || !pressPose) return
    return attachGsapPress(el, pressPose)
  }, [pressPose])

  return (
    <button ref={btnRef} {...rest}>
      {children}
    </button>
  )
}

export function CategoryMenu() {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const categories = useHubStore((s) => s.categories)
  const apps = useHubStore((s) => s.apps)
  const activeCategoryId = useHubStore((s) => s.ui.activeCategoryId)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const categoryName = useHubStore(selectCategoryName)
  const motionPreset = useActiveMotionPreset()

  const visibleCount = useMemo(
    () =>
      apps.filter((app) => !app.hidden && (activeCategoryId === 'all' || app.categoryId === activeCategoryId))
        .length,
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

  function pick(id: string): void {
    setCategory(id)
    closePanel()
  }

  function openAppsSettings(): void {
    openSettings('apps')
  }

  const buttonTap = reducedMotion ? undefined : motionPreset.buttonTap
  const menuItemCls =
    'menu-item w-full flex items-center justify-between gap-2 h-8 px-2 rounded-tile text-[13px] transition-colors duration-[var(--dur-fast)] hover:bg-white/65 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40'

  return (
    <div
      ref={menuRef}
      data-glass-host=""
      className="menu menu-cat lg-glass-panel relative overflow-hidden min-w-[208px] p-1 rounded-card shadow-[var(--pop-shadow)]"
      role="menu"
      aria-label="应用分类"
    >
      <GlassLayer material="clear" tint={0.76} blur={5} swell={false} />
      <div className="menu-head px-2 py-1 text-xs text-ink-3">
        {categoryName} · {visibleCount} 个应用
      </div>
      {categories.map((cat) => {
        const active = cat.id === activeCategoryId
        return (
          <PressMenuButton
            key={cat.id}
            type="button"
            pressPose={buttonTap}
            className={`${menuItemCls} ${active ? 'is-active lg-glass-chip text-accent' : 'text-ink-2'}`}
            role="menuitemradio"
            aria-checked={active}
            onClick={() => pick(cat.id)}
          >
            <span className="menu-label">{cat.name}</span>
            {active && <Icon name="check" size={14} />}
          </PressMenuButton>
        )
      })}
      <span className="menu-line block h-px my-1 mx-1 bg-line" aria-hidden="true" />
      <PressMenuButton
        type="button"
        pressPose={buttonTap}
        className={`${menuItemCls} text-ink-2`}
        role="menuitem"
        onClick={openAppsSettings}
      >
        <span className="menu-label">应用管理与设置…</span>
        <Icon name="chevron-right" size={13} />
      </PressMenuButton>
    </div>
  )
}

export default CategoryMenu
