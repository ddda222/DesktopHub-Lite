import { GsapPresence } from '@/components/GsapPresence'
import { Icon } from '@/components/Icon'
import type { TaskState } from '@/features/pack/useTaskRunner'
import type { GsapTransitionSpec } from '@/lib/motionPresets'

export interface IslandPackStripProps {
  show: boolean
  expanded: boolean
  collapsing?: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  packLiveBadge: string
  packLiveSummary: string
  runTaskStage: TaskState['stage']
  runProgress: number | null
  bindPackInfoTextEl: (el: HTMLElement | null) => void
  onOpenPackConsole: () => void
  onDismiss: () => void
}

export function IslandPackStrip({
  show,
  expanded,
  collapsing = false,
  motionReduced,
  pillTransition,
  packLiveBadge,
  packLiveSummary,
  runTaskStage,
  runProgress,
  bindPackInfoTextEl,
  onOpenPackConsole,
  onDismiss
}: IslandPackStripProps) {
  // 展开态与展开→收起动画期间严禁渲染收起态专属 LOG 副条，绕过 GsapPresence 140ms 退场拖尾，
  // 彻底消除展开瞬间黑色 LOG 条闪现及把展开顶栏下推 24px 再回弹的抖动。
  if (expanded || collapsing) return null

  return (
    <GsapPresence
      show={show}
      appear={!motionReduced}
      initial={motionReduced ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={motionReduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
      transition={pillTransition}
    >
      <div
        data-dhl-part="island-pack-strip"
        className={`capsule-pack-strip is-${packLiveBadge.toLowerCase()} relative mx-2 mt-[2px] flex h-[22px] items-center gap-[6px] overflow-hidden rounded-chip border border-line bg-surface-2 px-2 text-xs text-ink transition-colors`}
        role="status"
        onClick={onOpenPackConsole}
      >
        <span data-dhl-part="badge" className="pack-badge flex-none rounded-chip lg-glass-chip px-1.5 py-[1px] font-mono text-[10px] font-semibold uppercase tracking-wide text-ink-2">{packLiveBadge}</span>
        <span ref={bindPackInfoTextEl} className="pack-msg min-w-0 flex-1 truncate text-xs text-ink-2" title={packLiveSummary}>
          {packLiveSummary}
        </span>
        {runTaskStage === 'error' ? (
          <span className="pack-jump flex-none text-[11px] font-medium text-accent">查看日志 ↗</span>
        ) : runTaskStage !== 'running' ? (
          <button
            type="button"
            className="pack-dismiss inline-flex h-4 w-4 flex-none items-center justify-center rounded text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink"
            title="收起提示"
            aria-label="收起打包状态条"
            onClick={e => {
              e.stopPropagation()
              onDismiss()
            }}
          >
            <Icon name="close" size={10} />
          </button>
        ) : null}
        {runTaskStage === 'running' && (
          <span className="pack-bar pointer-events-none absolute inset-x-0 bottom-0 h-[2px] overflow-hidden bg-line/60">
            <i
              style={
                runProgress !== null
                  ? { transform: `scaleX(${Math.max(0, Math.min(1, runProgress)).toFixed(4)})` }
                  : undefined
              }
              className={runProgress === null ? 'indeterminate' : undefined}
            />
          </span>
        )}
      </div>
    </GsapPresence>
  )
}

export default IslandPackStrip
