import { Icon } from '@/components/Icon'
import '../styles/island-subcomponents.css'

export interface PeripheralBatteryChipProps {
  kind: 'keyboard' | 'mouse'
  percent: number
  charging?: boolean
  low?: boolean
  title?: string
  reduced?: boolean
}

export function PeripheralBatteryChip({
  kind,
  percent,
  charging = false,
  low = false,
  title = '',
  reduced = false
}: PeripheralBatteryChipProps) {
  const clampedPercent = Math.max(0, Math.min(100, Number.isFinite(percent) ? Math.round(percent) : 0))
  const fillPercent = Math.max(8, clampedPercent)
  const isLow = !charging && (low || clampedPercent <= 20)

  const cls = [
    'periph-battery-chip inline-flex h-[18px] flex-none items-center gap-[4px] rounded-chip border border-line bg-surface-2 px-[6px] text-2xs font-medium text-ink-2 transition-colors select-none',
    charging ? 'is-charging border-success/35 bg-success-weak text-success' : '',
    isLow ? 'is-low border-danger/35 bg-danger-weak text-danger' : '',
    reduced ? 'is-reduced' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span
      className={cls}
      title={title || undefined}
      aria-label={title || `${kind === 'keyboard' ? '键盘' : '鼠标'}电量 ${clampedPercent}%`}
    >
      <Icon className="periph-chip-icon flex-none text-current opacity-85" name={kind} size={11} stroke={1.65} />
      <span className="periph-bar-track relative h-[4px] w-[16px] flex-none overflow-hidden rounded-full bg-line" aria-hidden="true">
        <span className="periph-bar-fill block h-full rounded-full bg-current transition-[width] duration-300" style={{ width: `${fillPercent}%` }} />
      </span>
      <span className="periph-chip-pct font-mono text-[10px] leading-none tabular-nums">{clampedPercent}%</span>
      {charging && (
        <span className="periph-chip-bolt text-[9px] leading-none text-success" aria-hidden="true">
          ⚡
        </span>
      )}
    </span>
  )
}

export default PeripheralBatteryChip
