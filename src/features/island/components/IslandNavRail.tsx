import { useCallback } from 'react'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import type { IslandSectionValue, ToolbarSectionItem } from './IslandToolbar'

export interface IslandNavRailProps {
  sections: ReadonlyArray<ToolbarSectionItem>
  page: IslandSectionValue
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
  actionTapPose?: GsapPose
  onTabHoverEnter?: (page: IslandSectionValue) => void
  onTabHoverCancel?: () => void
  onNavHoverChange?: (page: IslandSectionValue | null) => void
  onTabClick?: (page: IslandSectionValue) => void
}

function NavRailButton({
  section,
  selected,
  actionTapPose,
  onTabHoverEnter,
  onTabHoverCancel,
  onNavHoverChange,
  onTabClick
}: NavRailButtonProps) {
  const btnRef = useGsapPress<HTMLButtonElement>(actionTapPose)
  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={section.label}
      aria-pressed={selected}
      className={`relative inline-flex h-[30px] w-[30px] flex-none items-center justify-center rounded-tile border border-transparent text-ink-2 transition-colors hover:bg-white/65 hover:text-ink ${selected ? 'selected lg-glass-chip bg-accent-weak text-accent' : ''}`}
      onMouseEnter={() => {
        onTabHoverEnter?.(section.value)
        onNavHoverChange?.(section.value)
      }}
      onMouseLeave={() => onTabHoverCancel?.()}
      onClick={() => onTabClick?.(section.value)}
    >
      <Icon name={section.icon} size={14} stroke={1.75} />
    </button>
  )
}

/**
 * 左侧竖向图标轨道（固定 36px 宽）：
 * 选中项带左侧强调指示条与柔和背板，悬停时联动顶部标题位原位轻预览；
 * 切换任意右侧辅助视图时左轨外框 0px 偏移。
 */
export default function IslandNavRail({
  sections,
  page,
  auxiliaryActive,
  expanded,
  actionTapPose,
  bindModeNavEl,
  onTabHoverEnter,
  onTabHoverCancel,
  onNavHoverChange,
  onTabClick
}: IslandNavRailProps) {
  const setRailModeNavRef = useCallback(
    (el: HTMLElement | null) => {
      bindModeNavEl(el)
    },
    [bindModeNavEl]
  )

  return (
    <nav
      ref={setRailModeNavRef}
      data-glass-host=""
      className="mode-nav is-rail choreo-tier-1 lg-glass-panel relative overflow-hidden flex w-[36px] flex-none flex-col items-center gap-[3px] rounded-card py-1.5"
      aria-label="灵动岛功能"
      inert={!expanded || undefined}
      onMouseLeave={() => {
        onTabHoverCancel?.()
        onNavHoverChange?.(null)
      }}
    >
      <GlassLayer material="clear" tint={0.74} blur={5} swell={false} />
      {sections.map((section, idx) => (
        <span key={section.value} style={{ display: 'contents' }}>
          {idx === 7 && <span className="rail-sep my-0.5 h-px w-4 bg-line" aria-hidden="true" />}
          <NavRailButton
            section={section}
            selected={!auxiliaryActive && page === section.value}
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
