import { useCallback, useRef } from 'react'
import Icon from '@/components/Icon'
import { GlassLens } from '@/components/liquid-glass'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { useReducedMotion } from '@/store'
import type { IslandSectionValue, ToolbarSectionItem } from './IslandToolbar'

export interface IslandNavRailProps {
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
  routingHasDot?: boolean
  /** 当前是否有右侧辅助视图（邮件 / Orca 动态 / 识字结果）处于激活态。 */
  auxiliaryActive: boolean
  expanded: boolean
  actionTapPose?: GsapPose
  bindModeNavEl: (el: HTMLElement | null) => void
  onTabHoverEnter?: (page: IslandSectionValue) => void
  onTabHoverCancel?: () => void
  onNavHoverChange?: (page: IslandSectionValue | null) => void
  onTabClick?: (page: IslandSectionValue) => void
}

interface NavRailButtonProps {
  section: ToolbarSectionItem
  selected: boolean
  hasAlertDot?: boolean
  tabStop: boolean
  actionTapPose?: GsapPose
  onTabHoverEnter?: (page: IslandSectionValue) => void
  onTabHoverCancel?: () => void
  onNavHoverChange?: (page: IslandSectionValue | null) => void
  onTabClick?: (page: IslandSectionValue) => void
}

function NavRailButton({
  section,
  selected,
  hasAlertDot = false,
  tabStop,
  actionTapPose,
  onTabHoverEnter,
  onTabHoverCancel,
  onNavHoverChange,
  onTabClick
}: NavRailButtonProps) {
  void onTabHoverEnter
  void onTabHoverCancel
  const btnRef = useGsapPress<HTMLButtonElement>(actionTapPose)
  return (
    <button
      ref={btnRef}
      type="button"
      data-dhl-part="island-topbar-item"
      data-active={selected ? 'true' : 'false'}
      aria-label={section.label}
      aria-pressed={selected}
      tabIndex={tabStop ? 0 : -1}
      className={`relative z-[1] inline-flex h-[28px] w-[28px] flex-none items-center justify-center rounded-tile border border-transparent text-ink-2 transition-colors hover:bg-[var(--glass-hover-bg)] hover:text-ink ${selected ? 'selected lg-glass-selected font-semibold text-ink' : ''}`}
      onMouseEnter={() => {
        onNavHoverChange?.(section.value)
      }}
      onClick={() => onTabClick?.(section.value)}
    >
      <span className="relative inline-flex items-center justify-center">
        <Icon name={section.icon} size={14} stroke={1.75} />
        {hasAlertDot && (
          <span
            className="routing-alert-dot absolute -right-1 -top-0.5 h-1.5 w-1.5 rounded-full bg-danger"
            aria-hidden="true"
          />
        )}
      </span>
    </button>
  )
}

/**
 * 左侧竖向图标轨道（固定 36px 宽）：
 * 选中项为白色胶囊，悬停时联动顶部标题位原位轻预览；
 * 切换任意右侧辅助视图时左轨外框 0px 偏移。
 */
export default function IslandNavRail({
  sections,
  page,
  routingHasDot = false,
  auxiliaryActive,
  expanded,
  actionTapPose,
  bindModeNavEl,
  onTabHoverEnter,
  onTabHoverCancel,
  onNavHoverChange,
  onTabClick
}: IslandNavRailProps) {
  const motionReduced = useReducedMotion()
  const railNavElRef = useRef<HTMLElement | null>(null)
  const setRailModeNavRef = useCallback(
    (el: HTMLElement | null) => {
      railNavElRef.current = el
      bindModeNavEl(el)
    },
    [bindModeNavEl]
  )

  return (
    <nav
      ref={setRailModeNavRef}
      data-dhl-part="island-topbar"
      data-layout="rail"
      className="mode-nav is-rail choreo-tier-1 lg-glass-panel relative overflow-hidden flex w-[36px] flex-none flex-col items-center gap-[3px] rounded-card py-1.5"
      aria-label="灵动岛功能"
      inert={!expanded || undefined}
      onKeyDown={(event) => {
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled])'))
        const at = items.indexOf(document.activeElement as HTMLElement)
        let next = -1
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % items.length
        else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = at < 0 ? 0 : (at - 1 + items.length) % items.length
        else if (event.key === 'Home') next = 0
        else if (event.key === 'End') next = items.length - 1
        if (next >= 0) {
          event.preventDefault()
          items[next]?.focus({ preventScroll: true })
          items[next]?.click()
        }
      }}
      onMouseLeave={() => {
        onNavHoverChange?.(null)
      }}
    >
      <GlassLens
        containerRef={railNavElRef}
        activeKey={expanded && !auxiliaryActive ? page : null}
        orientation="vertical"
        activeSelector="button.selected"
        radius="var(--r-tile, 10px)"
        disabled={motionReduced}
      />
      {sections.map((section, idx) => (
        <span key={section.value} style={{ display: 'contents' }}>
          {idx === 8 && <span className="rail-sep my-0.5 h-px w-4 bg-line" aria-hidden="true" />}
          <NavRailButton
            section={section}
            selected={!auxiliaryActive && page === section.value}
            hasAlertDot={section.value === 'routing' && routingHasDot}
            tabStop={idx === (sections.findIndex((sec) => sec.value === page) >= 0 ? sections.findIndex((sec) => sec.value === page) : 0)}
            actionTapPose={actionTapPose}
            onTabHoverEnter={onTabHoverEnter}
            onTabHoverCancel={onTabHoverCancel}
            onNavHoverChange={onNavHoverChange}
            onTabClick={onTabClick}
          />
        </span>
      ))}
    </nav>
  )
}
