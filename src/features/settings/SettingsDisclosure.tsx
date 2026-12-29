/**
 * 通用实时状态摘要折叠器（SettingsDisclosure）：
 * - 与单层列表盒 `.list-box` 视觉完全统一（10px 圆角 + 1px 发丝线）；
 * - 收起态右侧以等宽字体呈现实时摘要，展开后直接衔接单列列表行。
 */
import { useId, useState, type ReactNode } from 'react'
import Icon from '@/components/Icon'

export interface SettingsDisclosureProps {
  title: string
  description?: string
  summary?: string
  badge?: string
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  children?: ReactNode
}

export function SettingsDisclosure({
  title,
  description = '',
  summary = '',
  badge = '',
  open,
  defaultOpen = false,
  onOpenChange,
  children
}: SettingsDisclosureProps) {
  const [innerOpen, setInnerOpen] = useState(defaultOpen)
  const rawId = useId()
  const bodyId = 'disc-' + rawId.replace(/[^a-z0-9-]/gi, '')

  const isOpen = open !== undefined ? open : innerOpen

  function toggle(): void {
    const next = !isOpen
    if (open === undefined) {
      setInnerOpen(next)
    }
    onOpenChange?.(next)
  }

  return (
    <section
      data-dhl-part="settings-card"
      className={`settings-disclosure lg-glass-card rounded-card overflow-hidden${isOpen ? ' is-open' : ''}`}
    >
      <button
        type="button"
        className="disclosure-trigger w-full min-h-[42px] py-2 px-3 border-0 bg-transparent text-ink flex items-center justify-between gap-2 cursor-pointer text-left hover:bg-[var(--hover)]"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className="disclosure-lead flex flex-col gap-0.5 min-w-0">
          <span className="disclosure-title-row inline-flex items-center gap-2 min-w-0">
            <span className="disclosure-title text-base font-semibold text-ink">{title}</span>
            {badge ? (
              <span className="disclosure-badge text-xs font-medium py-0.5 px-2 rounded-full bg-accent-weak text-accent-ink">
                {badge}
              </span>
            ) : null}
          </span>
          {description ? (
            <span className="disclosure-desc text-xs text-ink-3">{description}</span>
          ) : null}
        </span>
        <span className="disclosure-trail inline-flex items-center gap-2 shrink-0">
          {summary ? (
            <span className="disclosure-summary font-mono text-sm text-ink-3 tabular-nums">{summary}</span>
          ) : null}
          <span
            className={`disclosure-chevron text-ink-3 transition-transform duration-[180ms] ease-[var(--ease-out)]${isOpen ? ' is-rotated rotate-180' : ''}`}
            aria-hidden="true"
          >
            <Icon name="chevron-down" size={14} />
          </span>
        </span>
      </button>
      <div
        id={bodyId}
        aria-hidden={!isOpen}
        inert={!isOpen}
        className={`disclosure-collapse grid transition-[grid-template-rows,opacity] duration-[180ms] ease-[var(--ease-out)] ${
          isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
        }`}
      >
        <div className="overflow-hidden min-h-0">
          <div className="disclosure-panel pt-2 px-3 pb-3 border-t border-line">
            {children}
          </div>
        </div>
      </div>
    </section>
  )
}

export default SettingsDisclosure
