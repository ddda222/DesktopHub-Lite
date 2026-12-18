/**
 * 窗内 / 灵动岛内底部非遮挡轻提示条。
 *
 * 严格遵循「谁发起的操作就在谁的窗口内部就地反馈」原则：
 * - 设置窗：贴于 .win 底部居中，绝不飞出窗口去遮挡灵动岛；
 * - 灵动岛展开态（floating / notch / split）：贴于面板底部拉条上方，零遮挡按钮与分页；
 * - 独立翻译窗：贴于翻译窗底部居中。
 */
import Icon from '@/components/Icon'
import GsapPresence from '@/components/GsapPresence'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useActiveMotionPreset, useHubStore } from '@/store'
import type { Toast } from '@/lib/desktop/types'
import './components.css'

export interface InlineToastBarProps {
  items: readonly Toast[]
  compact?: boolean
  fixed?: boolean
  className?: string
}

export function InlineToastBar({
  items,
  compact = false,
  fixed = false,
  className
}: InlineToastBarProps) {
  const reduced = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const stackClass = [
    'inline-toast-stack left-1/2 -translate-x-1/2 z-[42] pointer-events-none',
    fixed ? 'is-fixed fixed bottom-4' : 'absolute',
    compact
      ? 'is-compact bottom-5 max-w-[calc(100%-24px)]'
      : 'bottom-4 max-w-[calc(100%-32px)]',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div className={stackClass} role="status" aria-live="polite">
      <GsapPresence
        group
        tag="div"
        className="inline-toast-list flex flex-col items-center gap-1 max-w-full"
        initial={reduced ? false : { opacity: 0, y: 8, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduced ? { opacity: 0 } : { opacity: 0, y: 6, scale: 0.96 }}
        transition={reduced ? INSTANT_TRANSITION : motionPreset.popTransition}
      >
        {items.map((item) => {
          const kindClass =
            item.kind === 'success'
              ? 'border-[color-mix(in_srgb,var(--success)_50%,var(--line-strong))] shadow-[inset_3px_0_0_var(--success),0_8px_24px_rgb(0_0_0/0.16)]'
              : item.kind === 'error'
                ? 'border-[color-mix(in_srgb,var(--danger)_56%,var(--line-strong))] shadow-[inset_3px_0_0_var(--danger),0_8px_24px_rgb(0_0_0/0.18)]'
                : 'border-line-strong shadow-[inset_3px_0_0_var(--accent),0_8px_24px_rgb(0_0_0/0.16)]'
          const iconTone =
            item.kind === 'success'
              ? 'text-success'
              : item.kind === 'error'
                ? 'text-danger'
                : 'text-accent'
          return (
            <div
              key={item.id}
              className={[
                'inline-toast toast',
                `is-${item.kind}`,
                'inline-flex items-center max-w-full rounded-chip bg-surface text-ink border leading-[1.45] pointer-events-none',
                compact ? 'px-3 py-1 text-sm gap-1' : 'px-3 py-2 text-base gap-2',
                kindClass
              ].join(' ')}
            >
              <Icon
                className={`shrink-0 ${iconTone}`}
                name={item.kind === 'success' ? 'check' : 'info'}
                size={compact ? 13 : 14}
              />
              <span className="min-w-0 truncate">{item.text}</span>
            </div>
          )
        })}
      </GsapPresence>
    </div>
  )
}

export default InlineToastBar
