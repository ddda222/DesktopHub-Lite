import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import OrcaAccountRing from '../OrcaAccountRing'

export interface OrcaAccountCardProps {
  open: boolean
  expanded: boolean
  tucked: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  actionTapPose?: GsapPose
  accounts: OrcaAccountItem[]
  refreshing: boolean
  switchingAccountId: string | null
  error?: string
  formatQuotaLine: (acc: OrcaAccountItem) => string
  onHoverEnter?: () => void
  onHoverLeave?: () => void
  onRefresh?: () => void
  onClose?: () => void
  onSwitchAccount?: (acc: OrcaAccountItem) => void
}

interface OrcaAccountChipButtonProps {
  acc: OrcaAccountItem
  switchingAccountId: string | null
  actionTapPose?: GsapPose
  formatQuotaLine: (acc: OrcaAccountItem) => string
  onSwitchAccount?: (acc: OrcaAccountItem) => void
}

function OrcaAccountChipButton({
  acc,
  switchingAccountId,
  actionTapPose,
  formatQuotaLine,
  onSwitchAccount
}: OrcaAccountChipButtonProps) {
  const btnRef = useGsapPress<HTMLButtonElement>(actionTapPose)
  const isSwitching = switchingAccountId === acc.id
  const classes = ['orca-account-chip flex flex-col items-start gap-1 rounded-tile border border-line bg-surface-2 px-2.5 py-2 text-left text-ink transition-colors hover:border-line-strong hover:bg-surface-3 disabled:cursor-default']
  if (acc.active) classes.push('is-active border-accent/45 bg-accent-weak')
  if (acc.quota.rateLimited) classes.push('is-limited border-danger/35 bg-danger-weak/60')
  if (isSwitching) classes.push('is-switching')

  return (
    <button
      ref={btnRef}
      type="button"
      className={classes.join(' ')}
      disabled={acc.active || Boolean(switchingAccountId)}
      title={acc.active ? `当前活跃账号：${acc.email}` : `点击无头切换至 ${acc.email}`}
      onClick={(e) => {
        e.stopPropagation()
        onSwitchAccount?.(acc)
      }}
    >
      <div className="orca-chip-top flex w-full items-center gap-1.5">
        <OrcaAccountRing
          primary={acc}
          secondary={null}
          switching={isSwitching}
          active={acc.active}
        />
        <span className="orca-chip-name min-w-0 flex-1 truncate text-xs font-semibold text-ink">{acc.shortLabel}</span>
        {acc.active ? (
          <span className="orca-chip-tag flex-none rounded-chip bg-accent px-1.5 py-[1px] text-2xs font-medium text-accent-text">当前</span>
        ) : isSwitching ? (
          <span className="orca-chip-tag flex-none rounded-chip bg-surface-3 px-1.5 py-[1px] text-2xs font-medium text-ink-2">切换中</span>
        ) : (
          <span className="orca-chip-tag switchable flex-none rounded-chip border border-line bg-surface px-1.5 py-[1px] text-2xs font-medium text-ink-2">切换</span>
        )}
      </div>
      <span className="orca-chip-meta w-full truncate font-mono text-2xs text-ink-2 tabular-nums">{formatQuotaLine(acc)}</span>
    </button>
  )
}

/**
 * 纯 Orca 双账号一键无头切号微卡（严格落在顶栏 HRGN 内，零独立弹窗、零外网请求）。
 */
export default function OrcaAccountCard({
  open,
  expanded,
  tucked,
  motionReduced,
  pillTransition,
  actionTapPose,
  accounts,
  refreshing,
  switchingAccountId,
  error,
  formatQuotaLine,
  onHoverEnter,
  onHoverLeave,
  onRefresh,
  onClose,
  onSwitchAccount
}: OrcaAccountCardProps) {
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
        className="capsule-orca-accounts flex flex-col gap-2 rounded-card border border-line bg-surface p-2.5 shadow-card"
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
              className="orca-card-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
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
              className="orca-card-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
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
              className="orca-card-error-retry flex-none rounded bg-surface px-1.5 py-0.5 text-2xs font-medium text-danger hover:bg-surface-2"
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
