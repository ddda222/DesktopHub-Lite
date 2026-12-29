import { Fragment } from 'react'
import { Icon } from '@/components/Icon'
import { RbCounter } from '@/components/rb'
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

export interface PeripheralBatteryStripItem {
  id: string
  kind: 'keyboard' | 'mouse'
  percent: number
  charging?: boolean
  low?: boolean
  title?: string
}

export interface PeripheralBatteryStripProps {
  items: readonly PeripheralBatteryStripItem[]
  reduced?: boolean
}

/** 统一紧凑外设电量条：将多设备合并为单枚 20px 细胶囊，充电与非充电等宽 0px 抖动。 */
export function PeripheralBatteryStrip({
  items,
  reduced = false
}: PeripheralBatteryStripProps) {
  if (!items.length) return null
  return (
    <span
      className={`periph-battery-strip inline-flex h-[20px] flex-none items-center gap-[2.5px] rounded-full bg-[var(--capsule-chip-bg)] px-[5px] text-ink shadow-[var(--capsule-chip-shadow)] select-none${
        reduced ? ' is-reduced' : ''
      }`}
    >
      {items.map((item, idx) => {
        const clampedPercent = Math.max(
          0,
          Math.min(100, Number.isFinite(item.percent) ? Math.round(item.percent) : 0)
        )
        const isCharging = Boolean(item.charging)
        const isLow = !isCharging && (Boolean(item.low) || clampedPercent <= 20)
        const isWarn = !isCharging && !isLow && clampedPercent <= 35
        const dotColor = isCharging
          ? 'var(--success)'
          : isLow
            ? 'var(--danger)'
            : isWarn
              ? 'var(--warning)'
              : 'var(--success)'
        const label =
          item.title ||
          `${item.kind === 'keyboard' ? '键盘' : '鼠标'}电量 ${clampedPercent}%${isCharging ? '（充电中）' : ''}`

        return (
          <Fragment key={item.id}>
            {idx > 0 && <span className="periph-strip-sep" aria-hidden="true" />}
            <span
              className={`periph-strip-item inline-flex h-[14px] w-[43px] flex-none items-center justify-start gap-[1.5px]${
                isCharging ? ' is-charging' : ''
              }${isLow ? ' is-low text-danger' : ''}`}
              title={label}
              aria-label={label}
            >
              <Icon
                className={`periph-chip-icon flex-none ${isLow ? 'text-danger' : 'text-ink-2'}`}
                name={item.kind}
                size={11}
                stroke={1.75}
              />
              <span className="periph-strip-status" aria-hidden="true">
                {isCharging ? (
                  <svg
                    className="periph-strip-bolt"
                    width="7"
                    height="8"
                    viewBox="0 0 10 12"
                    fill="currentColor"
                  >
                    <path d="M5.9 0.6L1.3 6.5h3.1L3.9 11.4l4.8-6.1H5.5l0.4-4.7z" />
                  </svg>
                ) : (
                  <span
                    className="periph-status-dot block h-[5px] w-[5px] rounded-full"
                    style={{
                      backgroundColor: dotColor,
                      boxShadow: `0 0 5px color-mix(in srgb, ${dotColor} 48%, transparent)`
                    }}
                  />
                )}
              </span>
              <span className="periph-strip-pct inline-flex h-[14px] flex-none items-center font-mono text-[10.5px] font-semibold leading-none tracking-[-0.02em] tabular-nums">
                <RbCounter value={clampedPercent} decimals={0} suffix="%" compact throttleMs={220} />
              </span>
            </span>
          </Fragment>
        )
      })}
    </span>
  )
}

/**
 * 收起态外设电量胶囊（单设备兼容保留导出）：设备图标 + 语义状态圆点 + 紧密左贴百分比。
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
    ? 'var(--success)'
    : isLow
      ? 'var(--danger)'
      : isWarn
        ? 'var(--warning)'
        : 'var(--success)'

  const cls = [
    'periph-battery-chip inline-flex flex-none items-center rounded-full border-0 bg-[var(--capsule-chip-bg)] font-medium text-ink shadow-[var(--capsule-chip-shadow)] transition-colors duration-150 select-none hover:bg-[var(--glass-chip-hover-bg)]',
    compact ? 'is-compact h-[19px] gap-[3px] px-[5px] text-[11px]' : 'h-[20px] gap-[4px] px-[6px] text-[11.5px]',
    charging ? 'is-charging bg-[var(--success-weak)]' : '',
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
        <RbCounter value={clampedPercent} decimals={0} suffix="%" compact throttleMs={220} />
      </span>
      {charging && (
        <svg
          className="periph-chip-bolt flex-none text-success"
          width="7"
          height="8"
          viewBox="0 0 10 12"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M5.9 0.6L1.3 6.5h3.1L3.9 11.4l4.8-6.1H5.5l0.4-4.7z" />
        </svg>
      )}
    </span>
  )
}

export default PeripheralBatteryChip
