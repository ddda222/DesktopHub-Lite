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

/**
 * 收起态外设电量胶囊：设备图标 + 语义状态圆点 + 等宽百分比，简洁克制且高辨识度。
 */
export function PeripheralBatteryChip({
  kind,
  percent,
  charging = false,
  low = false,
  title = '',
  reduced = false
}: PeripheralBatteryChipProps) {
  const clampedPercent = Math.max(0, Math.min(100, Number.isFinite(percent) ? Math.round(percent) : 0))
  const isLow = !charging && (low || clampedPercent <= 20)
  const isWarn = !charging && !isLow && clampedPercent <= 35

  const dotColor = charging
    ? 'var(--tint-emerald, var(--success))'
    : isLow
      ? 'var(--danger)'
      : isWarn
        ? 'var(--tint-amber, var(--warning))'
        : 'var(--tint-emerald, var(--success))'

  const cls = [
    'periph-battery-chip inline-flex h-[20px] flex-none items-center gap-[5px] rounded-full border-0 bg-[var(--fill-1)] px-[7px] text-[11.5px] font-medium text-ink shadow-none transition-colors duration-150 select-none hover:bg-[var(--fill-2)]',
    charging ? 'is-charging bg-[var(--tint-emerald-weak,var(--success-weak))]' : '',
    isLow ? 'is-low bg-danger-weak text-danger' : '',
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
      <Icon
        className={`periph-chip-icon flex-none ${isLow ? 'text-danger' : 'text-ink-2'}`}
        name={kind}
        size={12}
        stroke={1.75}
      />
      <span
        className="periph-status-dot h-[6px] w-[6px] flex-none rounded-full"
        style={{
          backgroundColor: dotColor,
          boxShadow: `0 0 6px color-mix(in srgb, ${dotColor} 48%, transparent)`
        }}
        aria-hidden="true"
      />
      <span className="periph-chip-pct inline-block min-w-[3.6ch] text-right font-mono text-[11.5px] font-semibold leading-none tracking-[-0.01em] tabular-nums">
        {clampedPercent}%
      </span>
      {charging && (
        <span className="periph-chip-bolt text-[9px] leading-none text-success" aria-hidden="true">
          ⚡
        </span>
      )}
    </span>
  )
}

export default PeripheralBatteryChip
