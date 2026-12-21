import { Icon } from '@/components/Icon'
import '../styles/island-subcomponents.css'

export interface PeripheralBatteryChipProps {
  kind: 'keyboard' | 'mouse'
  percent: number
  charging?: boolean
  low?: boolean
  title?: string
  reduced?: boolean
  /** 满载紧凑模式（压缩内边距与字距以防挤爆右侧弧壁）。 */
  compact?: boolean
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
  reduced = false,
  compact = false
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
    'periph-battery-chip inline-flex flex-none items-center rounded-full border-0 bg-[var(--fill-1)] font-medium text-ink shadow-none transition-colors duration-150 select-none hover:bg-[var(--fill-2)]',
    compact ? 'is-compact h-[19px] gap-[3px] px-[5px] text-[11px]' : 'h-[20px] gap-[4px] px-[6px] text-[11.5px]',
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
        size={compact ? 11 : 12}
        stroke={1.75}
      />
      <span
        className={`periph-status-dot flex-none rounded-full ${compact ? 'h-[5px] w-[5px]' : 'h-[6px] w-[6px]'}`}
        style={{
          backgroundColor: dotColor,
          boxShadow: `0 0 6px color-mix(in srgb, ${dotColor} 48%, transparent)`
        }}
        aria-hidden="true"
      />
      <span
        className={`periph-chip-pct inline-block text-right font-mono font-semibold leading-none tracking-[-0.01em] tabular-nums ${
          compact ? 'min-w-[3.4ch] text-[11px]' : 'min-w-[3.6ch] text-[11.5px]'
        }`}
      >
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
