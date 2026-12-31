/**
 * 分流面板内共用的安静小件：加载骨架、分类色推导、带禁用态的胶囊按钮、带右侧动作的分组标题、侧板内分组。
 * 视觉沿用 quiet 组件族的 class（quiet-pill / quiet-sec / quiet-fld），只在本页补禁用态与布局。
 */
import type { ReactNode } from 'react'
import Icon from '@/components/Icon'
import { QuietCardStackArt } from '@/components/quiet/QuietEmptyState'
import type { IconName } from '@/components/icon-data'

const CHART_HUES = 10

/** 由字符串稳定推导一个 --chart-N 分类色（首字母徽标用）。 */
export function routingHueFor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i += 1) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return `var(--chart-${(hash % CHART_HUES) + 1}, var(--text-3))`
}

/** 首次读取快照时的骨架行（不转圈，按 dense 行高排布）。 */
export function RoutingListSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="routing-skeleton quiet-list" data-fx-ignore="true" aria-busy="true" aria-label="正在读取分流状态" data-dhl-part="routing-loading">
      {Array.from({ length: rows }).map((_, idx) => (
        <div key={idx} className="routing-skeleton-row">
          <span className="routing-skeleton-lead" />
          <span className="routing-skeleton-lines">
            <span className="routing-skeleton-line" style={{ width: `${56 - idx * 6}%` }} />
            <span className="routing-skeleton-line is-sub" style={{ width: `${36 - idx * 3}%` }} />
          </span>
          <span className="routing-skeleton-line is-trail" />
        </div>
      ))}
    </div>
  )
}

export interface RoutingPillProps {
  children: ReactNode
  onClick: () => void
  icon?: IconName
  iconClassName?: string
  accent?: boolean
  danger?: boolean
  disabled?: boolean
  ariaLabel?: string
  title?: string
}

/** quiet-pill 外观 + 禁用态（QuietPill 暂无 disabled）。 */
export function RoutingPill({
  children,
  onClick,
  icon,
  iconClassName,
  accent,
  danger,
  disabled,
  ariaLabel,
  title
}: RoutingPillProps) {
  return (
    <button
      type="button"
      className={`quiet-pill routing-pill${accent ? ' is-accent' : ''}${danger ? ' is-danger' : ''}`}
      disabled={disabled}
      aria-label={ariaLabel}
      title={title}
      onClick={onClick}
    >
      {icon ? <Icon name={icon} size={14} className={iconClassName} /> : null}
      <span>{children}</span>
    </button>
  )
}

/** 分组标题 + 右侧动作（QuietSectionLabel 暂无 trailing 插槽）。 */
export function RoutingSectionRow({
  label,
  trailing,
  className
}: {
  label: ReactNode
  trailing?: ReactNode
  className?: string
}) {
  return (
    <div className={`routing-sec-row${className ? ` ${className}` : ''}`} data-fx-row="item">
      <span className="quiet-sec routing-sec-label">{label}</span>
      {trailing ? <span className="routing-sec-trail">{trailing}</span> : null}
    </div>
  )
}

/** 侧板内的分组小标题（与 quiet-sec 同字阶，去掉列表左缩进）。 */
export function RoutingSheetHeading({ children }: { children: ReactNode }) {
  return <h3 className="routing-sheet-h">{children}</h3>
}

/** 分流空状态插画：三张叠卡分别放出口 / 站点 / 测速图标（替代默认的剪贴板插画）。 */
export function RoutingEmptyArt() {
  return (
    <QuietCardStackArt
      cards={[
        <Icon key="l" name="globe" size={22} />,
        <Icon key="c" name="route" size={26} />,
        <Icon key="r" name="zap" size={22} />
      ]}
    />
  )
}