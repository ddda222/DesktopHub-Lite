import { useEffect, useMemo, useRef } from 'react'
import type { ButtonHTMLAttributes } from 'react'
import Icon from '@/components/Icon'
import { gsap, useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { useActiveMotionPreset, useHubStore } from '@/store'
import { countUnreadOrcaActivities, type OrcaActivityRecord } from './orcaActivity'
import './styles/island-subcomponents.css'

export interface OrcaActivityCardProps {
  items: OrcaActivityRecord[]
  selectedId?: string | null
  onSelect: (id: string) => void
  onMarkAllRead: () => void
  onClearAll: () => void
  onClose: () => void
  onOpenSettings: () => void
  onActivateProject: (selector: string | null, projectName: string) => void
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, ...rest }: PressButtonProps) {
  const ref = useGsapPress<HTMLButtonElement>(pressPose)
  return <button ref={ref} {...rest} />
}

function isUrgentPhase(phase: OrcaActivityRecord['phase']): boolean {
  return phase === 'waiting' || phase === 'blocked'
}

function formatTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '--:--'
  const date = new Date(timestampMs)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function phaseClass(phase: OrcaActivityRecord['phase']): string {
  if (phase === 'blocked') return 'is-blocked'
  if (phase === 'waiting') return 'is-waiting'
  return 'is-done'
}

/**
 * 岛内 Orca 任务动态详情卡：
 * - 展示最近最多 15 条 Orca 会话状态动态，支持未读计数、单条切换标已读、全部已读与清空；
 * - 正文采用独立滚动容器（.activity-body.scroll-y），不撑爆灵动岛展开高度。
 */
export default function OrcaActivityCard({
  items,
  selectedId,
  onSelect,
  onMarkAllRead,
  onClearAll,
  onClose,
  onOpenSettings,
  onActivateProject
}: OrcaActivityCardProps) {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()
  const rootRef = useRef<HTMLElement | null>(null)

  const unreadCount = useMemo(() => countUnreadOrcaActivities(items), [items])

  const orderedItems = useMemo<OrcaActivityRecord[]>(() => {
    const urgent: OrcaActivityRecord[] = []
    const history: OrcaActivityRecord[] = []
    for (const item of items) {
      if (isUrgentPhase(item.phase)) urgent.push(item)
      else history.push(item)
    }
    return [...urgent, ...history]
  }, [items])

  const urgentCount = useMemo(
    () => items.reduce((n, item) => n + (isUrgentPhase(item.phase) ? 1 : 0), 0),
    [items]
  )

  const activeItem = useMemo<OrcaActivityRecord | null>(
    () => items.find((item) => item.id === selectedId) ?? orderedItems[0] ?? null,
    [items, selectedId, orderedItems]
  )

  const listItems = orderedItems.length <= 1 ? [] : orderedItems
  const pressPose = useMemo(
    () => (reducedMotion ? undefined : motionPreset.buttonTap),
    [reducedMotion, motionPreset.buttonTap]
  )

  useEffect(() => {
    if (rootRef.current && !reducedMotion) {
      const spec = motionPreset.popTransition
      gsap.fromTo(
        rootRef.current,
        { opacity: 0, y: 6, scale: 0.985 },
        { opacity: 1, y: 0, scale: 1, duration: spec.duration, ease: spec.ease, clearProps: 'transform' }
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function handleActivateProject(): void {
    if (!activeItem) return
    onActivateProject(activeItem.worktreeSelector ?? null, activeItem.projectName)
  }

  return (
    <section ref={rootRef} className="orca-activity-card flex flex-col gap-2.5 text-ink" aria-label="Orca 任务动态">
      <header className="card-topbar flex items-center justify-between gap-2 border-b border-line pb-2">
        <div className="topbar-title flex items-center gap-1.5 text-sm font-semibold text-ink">
          <Icon name="bot" size={15} />
          <strong>Orca 任务动态</strong>
          {unreadCount > 0 && (
            <span className="unread-badge rounded-chip bg-accent px-1.5 py-[1px] font-mono text-2xs font-semibold text-accent-text tabular-nums" aria-label={`未读 ${unreadCount} 条`}>
              {unreadCount}
            </span>
          )}
        </div>
        <div className="topbar-actions flex items-center gap-1">
          <PressButton
            pressPose={pressPose}
            type="button"
            className="ghost-btn rounded-chip border border-line bg-surface-2 px-2 py-1 text-2xs font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
            disabled={unreadCount === 0}
            onClick={onMarkAllRead}
          >
            全部已读
          </PressButton>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="ghost-btn danger-ghost rounded-chip border border-line bg-surface-2 px-2 py-1 text-2xs font-medium text-danger transition-colors hover:border-danger/35 hover:bg-danger-weak"
            disabled={items.length === 0}
            onClick={onClearAll}
          >
            清空
          </PressButton>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="icon-close-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
            title="关闭任务动态"
            aria-label="关闭任务动态"
            onClick={onClose}
          >
            <Icon name="close" size={13} />
          </PressButton>
        </div>
      </header>

      {!items.length ? (
        <div className="empty-guide-card flex flex-col items-center justify-center gap-2 rounded-card border border-dashed border-line bg-surface-2/60 px-4 py-6 text-center" role="status">
          <span className="empty-guide-icon inline-flex h-9 w-9 items-center justify-center rounded-full bg-surface text-ink-2 shadow-soft" aria-hidden="true">
            <Icon name="bot" size={20} />
          </span>
          <strong className="empty-guide-title text-sm font-semibold text-ink">暂无 Orca 任务动态</strong>
          <p className="empty-guide-desc m-0 max-w-[320px] text-xs leading-relaxed text-ink-2">
            开启智能体状态追踪后，会话进展、等待回答与阻塞提醒会实时汇聚于此。
          </p>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="primary-btn empty-guide-cta mt-1 inline-flex h-8 items-center gap-1.5 rounded-tile bg-accent px-3.5 text-xs font-medium text-accent-text transition-colors hover:bg-accent-hover"
            onClick={onOpenSettings}
          >
            <Icon name="settings" size={13} />
            <span>前往开启 Orca 追踪</span>
          </PressButton>
        </div>
      ) : (
        <>
          {activeItem && (
            <article
              className={`activity-hero flex flex-col gap-2 rounded-card border border-line bg-surface-2 p-3${isUrgentPhase(activeItem.phase) ? ' is-urgent border-warning/45 bg-warning-weak/30' : ''}`}
            >
              <div className="detail-head flex items-start justify-between gap-2">
                <div className="detail-titles flex min-w-0 flex-1 items-center gap-1.5">
                  <span className="hero-icon inline-flex h-6 w-6 flex-none items-center justify-center rounded-chip bg-surface text-accent shadow-soft" aria-hidden="true">
                    <Icon name="bot" size={14} />
                  </span>
                  <strong className="detail-project truncate text-sm font-semibold text-ink" title={activeItem.projectName}>
                    {activeItem.projectName}
                  </strong>
                  {activeItem.workspaceName &&
                    activeItem.workspaceName !== activeItem.projectName && (
                      <span className="detail-workspace truncate rounded-chip bg-surface-3 px-1.5 py-[1px] text-2xs text-ink-2">{activeItem.workspaceName}</span>
                    )}
                </div>
                <div className="detail-meta flex flex-none items-center gap-1.5">
                  <span className={`status-chip rounded-chip px-1.5 py-[1px] text-2xs font-medium ${phaseClass(activeItem.phase)}`}>
                    {activeItem.statusLabel}
                  </span>
                  <time className="detail-time font-mono text-2xs text-ink-3 tabular-nums">{formatTime(activeItem.timestampMs)}</time>
                </div>
              </div>

              <div
                className="activity-body scroll-y max-h-[120px] overflow-y-auto whitespace-pre-wrap break-words text-xs leading-relaxed text-ink-2"
                role="region"
                tabIndex={0}
                aria-label={`${activeItem.projectName} 任务详情`}
              >
                {activeItem.fullDetails || activeItem.oneLineSummary}
              </div>

              <footer className="detail-footer flex items-center justify-end gap-2 pt-0.5">
                <PressButton
                  pressPose={pressPose}
                  type="button"
                  className="primary-btn inline-flex h-7 items-center gap-1 rounded-chip bg-accent px-3 text-xs font-medium text-accent-text transition-colors hover:bg-accent-hover"
                  onClick={handleActivateProject}
                >
                  <Icon name="external" size={13} />
                  <span>切至该项目</span>
                </PressButton>
              </footer>
            </article>
          )}

          {listItems.length > 0 && (
            <div className="activity-history-section flex flex-col gap-1.5">
              <div className="history-section-head flex items-center justify-between text-2xs font-medium text-ink-3">
                <span className="history-section-label">
                  {urgentCount > 0 ? `队列与历史 · ${urgentCount} 条待处理` : '历史记录'}
                </span>
                <span className="history-section-count font-mono tabular-nums">{listItems.length} 条</span>
              </div>
              <div className="activity-list scroll-y flex max-h-[168px] flex-col gap-1 overflow-y-auto" role="listbox" aria-label="Orca 任务动态列表">
                {listItems.map((item) => {
                  const selected = activeItem?.id === item.id
                  const classes = ['activity-row flex w-full flex-col gap-1 rounded-tile border border-transparent px-2.5 py-1.5 text-left transition-colors hover:bg-surface-3']
                  if (selected) classes.push('is-selected border-line bg-surface-2 shadow-soft')
                  if (item.unread) classes.push('is-unread')
                  if (isUrgentPhase(item.phase)) classes.push('is-urgent')
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      className={classes.join(' ')}
                      aria-selected={selected}
                      onClick={() => onSelect(item.id)}
                    >
                      <div className="row-top flex items-center justify-between gap-2">
                        <span className="row-title-group flex min-w-0 flex-1 items-center gap-1.5">
                          <span
                            className={`row-dot h-1.5 w-1.5 flex-none rounded-full bg-accent ${item.unread ? 'visible opacity-100' : 'opacity-0'}`}
                            aria-hidden="true"
                          />
                          <Icon name="bot" size={12} className="row-icon" />
                          <strong className="row-project truncate text-xs font-semibold text-ink">{item.projectName}</strong>
                        </span>
                        <span className="row-meta-right flex flex-none items-center gap-1.5">
                          <span className={`status-chip rounded-chip px-1.5 py-[1px] text-2xs font-medium ${phaseClass(item.phase)}`}>
                            {item.statusLabel}
                          </span>
                          <time className="row-time font-mono text-2xs text-ink-3 tabular-nums">{formatTime(item.timestampMs)}</time>
                        </span>
                      </div>
                      <p className="row-summary m-0 truncate text-2xs text-ink-2">{item.oneLineSummary}</p>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  )
}
