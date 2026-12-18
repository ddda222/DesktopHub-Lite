import { useMemo, type PointerEvent as ReactPointerEvent } from 'react'
import { GsapPresence } from '@/components/GsapPresence'
import { GlassLayer } from '@/components/liquid-glass'
import type { OrcaStatusSnapshot } from '@/lib/desktop/desktop'
import type { GsapTransitionSpec } from '@/lib/motionPresets'
import type { OrcaActivityRecord } from '../orcaActivity'
import type { ApprovalCard } from '../useApprovals'
import { MorphIconSwap } from './MorphIconSwap'
import { OdometerText } from './OdometerText'
import '../styles/island-subcomponents.css'

export interface OrcaQuickCardProps {
  open: boolean
  expanded: boolean
  tucked: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  orcaStatus: OrcaStatusSnapshot
  orcaWaiting: boolean
  orcaCount: number
  stopwatchText: string
  pendingPrompts: ApprovalCard[]
  recentActivities: OrcaActivityRecord[]
  pullY: number
  onHoverEnter: () => void
  onHoverLeave: () => void
  onClose: () => void
  onFocusOrca: () => void
  onOpenQuestionCard: () => void
  onOpenActivityCard: () => void
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void
  onDragMove: (event: ReactPointerEvent<HTMLElement>) => void
  onDragEnd: (event: ReactPointerEvent<HTMLElement>) => void
}

export function OrcaQuickCard({
  open,
  expanded,
  tucked,
  motionReduced,
  pillTransition,
  orcaStatus,
  orcaWaiting,
  orcaCount,
  stopwatchText,
  pendingPrompts,
  recentActivities,
  pullY,
  onHoverEnter,
  onHoverLeave,
  onClose,
  onFocusOrca,
  onOpenQuestionCard,
  onOpenActivityCard,
  onDragStart,
  onDragMove,
  onDragEnd
}: OrcaQuickCardProps) {
  const headline = orcaWaiting
    ? `Orca · 等你拍板 (${orcaCount})`
    : `Orca · 后台干活中 (${orcaCount})`

  const displayRows = useMemo(() => {
    const rows: {
      id: string
      title: string
      meta: string
      actionLabel: string
      action: 'question' | 'focus' | 'activity'
      amber?: boolean
    }[] = []
    if (pendingPrompts.length > 0) {
      for (const p of pendingPrompts.slice(0, 2)) {
        rows.push({
          id: `prompt-${p.id}`,
          title: p.projectName ? `${p.projectName} · ${p.title}` : p.title,
          meta: p.kind === 'approval' ? '等待你的审批拍板' : '等待你的回复',
          actionLabel: '立即处理',
          action: 'question',
          amber: true
        })
      }
      return rows
    }

    rows.push({
      id: 'orca-live-primary',
      title: orcaStatus.label || (orcaWaiting ? '存在待确认任务' : `正在推进 ${orcaCount} 项任务`),
      meta: orcaStatus.tooltip
        ? orcaStatus.tooltip.replace(/（点击切回 Orca）$/u, '')
        : orcaWaiting
          ? '点击切回 Orca 处理'
          : '后台静默执行中',
      actionLabel: orcaWaiting ? '去处理' : '聚焦 Orca',
      action: 'focus',
      amber: orcaWaiting
    })

    const latest = recentActivities[0]
    if (latest) {
      rows.push({
        id: `act-${latest.id}`,
        title: latest.projectName
          ? `${latest.projectName} · ${latest.statusLabel || '动态'}`
          : latest.statusLabel || 'Orca 动态',
        meta: latest.oneLineSummary || latest.fullDetails || '点击查看 Orca 动态历史',
        actionLabel: '动态',
        action: 'activity'
      })
    }
    return rows
  }, [pendingPrompts, orcaStatus, orcaWaiting, orcaCount, recentActivities])

  const handleRowAction = (action: 'question' | 'focus' | 'activity') => {
    if (action === 'question') onOpenQuestionCard()
    else if (action === 'activity') onOpenActivityCard()
    else onFocusOrca()
  }

  const show = open && !expanded && !tucked

  return (
    <GsapPresence
      show={show}
      initial={motionReduced ? false : { opacity: 0, y: -4, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }}
      transition={pillTransition}
    >
      <div
        data-glass-host=""
        className={`orca-quick-card lg-glass-panel relative overflow-hidden flex flex-col gap-1.5 rounded-card border border-white/70 bg-white/75 px-3 pb-2 pt-2.5 text-ink shadow-card${orcaWaiting ? ' is-waiting border-warning/40' : ''}`}
        style={pullY !== 0 ? { transform: `translate3d(0, ${pullY.toFixed(1)}px, 0)` } : undefined}
        role="region"
        aria-label="Orca 任务速览"
        onPointerDown={e => e.stopPropagation()}
        onPointerEnter={onHoverEnter}
        onPointerLeave={onHoverLeave}
      >
        <GlassLayer material="clear" tint={0.74} blur={5} swell={false} />
        <div className="orca-quick-hd flex items-center justify-between gap-2">
          <span className="orca-quick-title inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
            <MorphIconSwap kind="bot" waiting={orcaWaiting} size={20} bare reduced={motionReduced} />
            <span>{headline}</span>
            {!orcaWaiting && (
              <span className="orca-quick-timer lg-glass-chip rounded-chip px-1.5 py-[1px] font-mono text-2xs font-medium text-ink-2 tabular-nums">
                <OdometerText value={stopwatchText} reduced={motionReduced} />
              </span>
            )}
          </span>
          <button
            type="button"
            className="orca-quick-close lg-glass-chip inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-3 transition-colors hover:bg-white/75 hover:text-ink"
            title="收起任务速览"
            onClick={e => {
              e.stopPropagation()
              onClose()
            }}
          >
            收起
          </button>
        </div>

        <div className="orca-quick-list flex flex-col gap-1.5">
          {displayRows.map(row => (
            <div key={row.id} className="orca-quick-row lg-glass-card flex items-center justify-between gap-2 rounded-tile px-2.5 py-1.5">
              <div className="orca-quick-row-body min-w-0 flex-1">
                <div className="orca-quick-row-name truncate text-xs font-semibold text-ink">{row.title}</div>
                <div className="orca-quick-row-meta truncate text-2xs text-ink-2">{row.meta}</div>
              </div>
              <button
                type="button"
                className={`orca-quick-btn flex-none rounded-chip px-2.5 py-1 text-2xs font-medium transition-colors ${row.amber ? 'is-amber bg-warning-weak text-warning hover:bg-warning/20' : 'bg-accent text-accent-text hover:bg-accent-hover'}`}
                onClick={e => {
                  e.stopPropagation()
                  handleRowAction(row.action)
                }}
              >
                {row.actionLabel}
              </button>
            </div>
          ))}
        </div>

        <div
          className="orca-quick-drag-zone mt-0.5 flex h-3.5 w-full cursor-grab items-center justify-center border-0 bg-transparent p-0 active:cursor-grabbing"
          title="向上轻推收起"
          onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
            e.stopPropagation()
            onDragStart(e)
          }}
          onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
            e.stopPropagation()
            onDragMove(e)
          }}
          onPointerUp={(e: ReactPointerEvent<HTMLDivElement>) => {
            e.stopPropagation()
            onDragEnd(e)
          }}
          onPointerCancel={(e: ReactPointerEvent<HTMLDivElement>) => {
            e.stopPropagation()
            onDragEnd(e)
          }}
        >
          <span className="orca-quick-drag-bar h-[3px] w-8 rounded-full bg-line-strong" aria-hidden="true" />
        </div>
      </div>
    </GsapPresence>
  )
}

export default OrcaQuickCard
