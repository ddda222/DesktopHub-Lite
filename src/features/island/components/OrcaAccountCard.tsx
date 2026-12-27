import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { formatQuotaBarPercent } from '@/features/notifications/agentFeedFormat'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import OrcaAccountRing from '../OrcaAccountRing'

export interface OrcaAccountCardProps {
  open: boolean
  expanded?: boolean
  tucked?: boolean
  /** 嵌入「通知 → 智能体」面板顶部的紧凑双账号同屏看板模式。 */
  embedded?: boolean
  collapsed?: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  accounts: OrcaAccountItem[]
  refreshing: boolean
  switchingAccountId: string | null
  error?: string
  formatQuotaLine: (acc: OrcaAccountItem) => string
  onToggleCollapse?: () => void
  onHoverEnter?: () => void
  onHoverLeave?: () => void
  onRefresh?: () => void
  onClose?: () => void
  onSwitchAccount?: (acc: OrcaAccountItem) => void
}

function quotaToneBarClass(rem: number | null): string {
  if (rem === null) return 'bg-ink-3/35'
  if (rem <= 15) return 'bg-danger'
  if (rem <= 35) return 'bg-warning'
  return 'bg-ink'
}

interface QuotaMiniBarProps {
  label: string
  fiveHourUsed: number | null | undefined
  weeklyUsed: number | null | undefined
}

function QuotaMiniBar({ label, fiveHourUsed, weeklyUsed }: QuotaMiniBarProps) {
  const fiveRem = formatQuotaBarPercent(fiveHourUsed)
  const weekRem = formatQuotaBarPercent(weeklyUsed)
  const barVal = fiveRem ?? weekRem ?? 0
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-1 text-meta leading-tight text-ink-2 tabular-nums">
        <span className="text-ink-2">{label}</span>
        <span>
          {fiveRem !== null ? `5h ${fiveRem}%` : '--'}
          {weekRem !== null ? ` · 周 ${weekRem}%` : ''}
        </span>
      </div>
      <div className="h-[3px] w-full overflow-hidden rounded-full bg-line">
        <div
          className={`h-full rounded-full transition-[width] duration-200 ${quotaToneBarClass(fiveRem ?? weekRem)}`}
          style={{ width: `${barVal}%` }}
        />
      </div>
    </div>
  )
}

interface OrcaAccountChipButtonProps {
  acc: OrcaAccountItem
  embedded?: boolean
  switchingAccountId: string | null
  actionTapPose?: GsapPose
  formatQuotaLine: (acc: OrcaAccountItem) => string
  onSwitchAccount?: (acc: OrcaAccountItem) => void
}

function OrcaAccountChipButton({
  acc,
  embedded = false,
  switchingAccountId,
  actionTapPose,
  formatQuotaLine,
  onSwitchAccount
}: OrcaAccountChipButtonProps) {
  const btnRef = useGsapPress<HTMLButtonElement>(actionTapPose)
  const isSwitching = switchingAccountId === acc.id
  const classes = [
    'orca-account-chip flex flex-col items-start gap-1 rounded-tile lg-glass-card px-2.5 text-left text-ink disabled:cursor-default',
    embedded ? 'py-1.5' : 'py-2'
  ]
  if (acc.active) classes.push('is-active lg-glass-selected font-semibold')
  if (acc.quota.rateLimited) classes.push('is-limited border-danger/35 bg-danger-weak/60')
  if (isSwitching) classes.push('is-switching')

  const gemini5h = acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent
  const geminiWeek = acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent
  const third5h = acc.quota.thirdPartyFiveHourPercent
  const thirdWeek = acc.quota.thirdPartyWeeklyPercent

  return (
    <button
      ref={btnRef}
      type="button"
      className={classes.join(' ')}
      disabled={acc.active || Boolean(switchingAccountId)}
      aria-label={acc.active ? `当前活跃账号 ${acc.shortLabel}` : `切换至账号 ${acc.shortLabel}`}
      onClick={(e) => {
        e.stopPropagation()
        onSwitchAccount?.(acc)
      }}
    >
      <div className="orca-chip-top flex w-full items-center gap-1.5">
        {!embedded && (
          <OrcaAccountRing
            primary={acc}
            secondary={null}
            switching={isSwitching}
            active={acc.active}
          />
        )}
        <span className="orca-chip-name min-w-0 flex-1 truncate text-body font-medium text-ink">
          {acc.shortLabel}
        </span>
        {acc.active ? (
          <span className="orca-chip-tag flex-none rounded-chip bg-accent px-1.5 py-[1px] text-meta font-medium text-accent-text">
            当前
          </span>
        ) : isSwitching ? (
          <span className="orca-chip-tag flex-none rounded-chip lg-glass-chip px-1.5 py-[1px] text-meta font-medium text-ink-2">
            切换中
          </span>
        ) : (
          <span className="orca-chip-tag switchable flex-none rounded-chip lg-glass-chip px-1.5 py-[1px] text-meta font-medium text-ink-2">
            切换
          </span>
        )}
      </div>
      {embedded ? (
        <div className="flex w-full flex-col gap-1 pt-0.5">
          <QuotaMiniBar label="Gemini" fiveHourUsed={gemini5h} weeklyUsed={geminiWeek} />
          <QuotaMiniBar label="3p" fiveHourUsed={third5h} weeklyUsed={thirdWeek} />
        </div>
      ) : (
        <span className="orca-chip-meta w-full truncate font-mono text-meta text-ink-2 tabular-nums">
          {formatQuotaLine(acc)}
        </span>
      )}
    </button>
  )
}

/**
 * Orca 双账号同屏看板（支持嵌入通知分类「智能体」子页签，仅响应用户手动点击切号）。
 */
export default function OrcaAccountCard({
  open,
  expanded = false,
  tucked = false,
  embedded = false,
  collapsed = false,
  motionReduced,
  pillTransition,
  actionTapPose,
  accounts,
  refreshing,
  switchingAccountId,
  error,
  formatQuotaLine,
  onToggleCollapse,
  onHoverEnter,
  onHoverLeave,
  onRefresh,
  onClose,
  onSwitchAccount
}: OrcaAccountCardProps) {
  const showRefreshSpin = useDelayedLoading(refreshing)
  if (embedded) {
    if (!open) return null
    return (
      <div
        className="flex flex-none flex-col gap-1.5 rounded-card border border-line bg-surface-2/80 p-2"
        role="region"
        aria-label="Orca 双账号看板"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="text-ctrl font-semibold text-ink">Orca 双账号</span>
            {accounts.length > 0 && collapsed && (
              <span className="truncate font-mono text-meta text-ink-2 tabular-nums">
                {accounts.find((a) => a.active)?.shortLabel ?? accounts[0].shortLabel}
              </span>
            )}
          </div>
          <div className="flex flex-none items-center gap-1">
            <button
              type="button"
              className={`inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink${showRefreshSpin && !motionReduced ? ' animate-spin' : ''}`}
              disabled={refreshing || Boolean(switchingAccountId)}
              aria-label="刷新 Orca 账号"
              onClick={() => onRefresh?.()}
            >
              <Icon name="refresh" size={11} />
            </button>
            <button
              type="button"
              className="inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
              aria-label={collapsed ? '展开双账号看板' : '折叠双账号看板'}
              aria-expanded={!collapsed}
              onClick={() => onToggleCollapse?.()}
            >
              <Icon name={collapsed ? 'chevron-down' : 'chevron-up'} size={12} />
            </button>
          </div>
        </div>

        {!collapsed && (
          accounts.length > 0 ? (
            <div className="grid grid-cols-2 gap-1.5">
              {accounts.map((acc) => (
                <OrcaAccountChipButton
                  key={acc.id}
                  acc={acc}
                  embedded
                  switchingAccountId={switchingAccountId}
                  actionTapPose={actionTapPose}
                  formatQuotaLine={formatQuotaLine}
                  onSwitchAccount={onSwitchAccount}
                />
              ))}
            </div>
          ) : (
            <div className="px-1 py-1 text-ctrl text-ink-2" role="status">
              {refreshing ? '读取中…' : error ? error : '暂无 Orca 账号'}
            </div>
          )
        )}

        {!collapsed && error && accounts.length > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-chip border border-danger/30 bg-danger-weak px-2 py-0.5 text-ctrl text-danger" role="status">
            <span className="min-w-0 flex-1 truncate">{error}</span>
            <button
              type="button"
              className="flex-none rounded bg-surface px-1.5 py-0.5 text-ctrl font-medium text-danger hover:bg-surface-2"
              disabled={refreshing || Boolean(switchingAccountId)}
              aria-label="重试刷新 Orca 账号"
              onClick={() => onRefresh?.()}
            >
              重试
            </button>
          </div>
        )}
      </div>
    )
  }

  const visible = open && !expanded && !tucked && accounts.length > 0

  return (
    <GsapPresence
      show={visible}
      initial={motionReduced ? false : { opacity: 0, y: -4, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.96 }}
      transition={pillTransition}
    >
      <div
        className="capsule-orca-accounts flex flex-col gap-2 rounded-card lg-glass-card p-2.5"
        role="region"
        aria-label="Orca 双账号一键无头切换"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerEnter={() => onHoverEnter?.()}
        onPointerLeave={() => onHoverLeave?.()}
      >
        <div className="orca-card-head flex items-center justify-between gap-2">
          <span className="orca-card-title text-xs font-semibold text-ink">Orca 无头双账号</span>
          <div className="orca-card-head-actions flex items-center gap-1">
            <button
              type="button"
              className="orca-card-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
              disabled={refreshing || Boolean(switchingAccountId)}
              title="立即刷新 Orca 托管账号状态"
              aria-label="刷新 Orca 账号"
              onClick={(e) => {
                e.stopPropagation()
                onRefresh?.()
              }}
            >
              <Icon name="refresh" size={11} />
            </button>
            <button
              type="button"
              className="orca-card-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
              title="收起账号卡"
              aria-label="关闭 Orca 账号切换卡"
              onClick={(e) => {
                e.stopPropagation()
                onClose?.()
              }}
            >
              <Icon name="close" size={11} />
            </button>
          </div>
        </div>
        <div className="orca-card-grid grid grid-cols-2 gap-1.5">
          {accounts.map((acc) => (
            <OrcaAccountChipButton
              key={acc.id}
              acc={acc}
              switchingAccountId={switchingAccountId}
              actionTapPose={actionTapPose}
              formatQuotaLine={formatQuotaLine}
              onSwitchAccount={onSwitchAccount}
            />
          ))}
        </div>
        {error && (
          <div className="orca-card-error flex items-center justify-between gap-2 rounded-chip border border-danger/30 bg-danger-weak px-2 py-1 text-xs text-danger" role="status" aria-live="polite">
            <span className="orca-card-error-text min-w-0 flex-1 truncate" title={error}>
              {error}
            </span>
            <button
              type="button"
              className="orca-card-error-retry flex-none rounded bg-surface px-1.5 py-0.5 text-ctrl font-medium text-danger hover:bg-surface-2"
              disabled={refreshing || Boolean(switchingAccountId)}
              aria-label="重试刷新 Orca 账号"
              onClick={(e) => {
                e.stopPropagation()
                onRefresh?.()
              }}
            >
              重试
            </button>
          </div>
        )}
      </div>
    </GsapPresence>
  )
}
