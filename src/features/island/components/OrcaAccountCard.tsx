import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { formatQuotaBarPercent } from '@/features/notifications/agentFeedFormat'
import type { OrcaAccountItem } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose, GsapTransitionSpec } from '@/lib/motionPresets'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import OrcaAccountRing from '../OrcaAccountRing'
import {
  QuietRow,
  QuietRowButton,
  QuietRowDangerPrefix,
  QuietRowGlyph,
  QuietRowMono,
  QuietRowTitle,
  QuietSectionLabel
} from '@/components/quiet/QuietRow'
import { QuietIconButton } from '@/components/quiet/QuietPreviewSheet'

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
  /** embedded：账号行在宿主键盘导航里的起始下标（data-index） */
  rowIndexBase?: number
  /** embedded：宿主当前选中的导航下标 */
  selectedIndex?: number
  /** embedded：分组标题右侧的短暂结果文字（如切号成功），aria-live */
  notice?: string | null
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

/* ---------------- embedded：安静行版本（通知 → 智能体） ---------------- */

type QuotaTone = 'none' | 'danger' | 'warning' | 'ok'

function quotaTone(rem: number | null): QuotaTone {
  if (rem === null) return 'none'
  if (rem <= 15) return 'danger'
  if (rem <= 35) return 'warning'
  return 'ok'
}

function QuietQuotaBar({ label, fiveHourUsed, weeklyUsed }: QuotaMiniBarProps) {
  const fiveRem = formatQuotaBarPercent(fiveHourUsed)
  const weekRem = formatQuotaBarPercent(weeklyUsed)
  const rem = fiveRem ?? weekRem
  return (
    <span className="notif-quota-item">
      <span className="notif-quota-text">
        <span>{label}</span>
        <span>
          {fiveRem !== null ? `5h ${fiveRem}%` : '--'}
          {weekRem !== null ? ` · 周 ${weekRem}%` : ''}
        </span>
      </span>
      <span className="notif-quota-track" aria-hidden="true">
        <span
          className="notif-quota-fill"
          data-tone={quotaTone(rem)}
          style={{ transform: `scaleX(${(rem ?? 0) / 100})` }}
        />
      </span>
    </span>
  )
}

interface OrcaAccountQuietRowProps {
  acc: OrcaAccountItem
  index: number
  selected: boolean
  switchingAccountId: string | null
  onSwitchAccount?: (acc: OrcaAccountItem) => void
}

function OrcaAccountQuietRow({ acc, index, selected, switchingAccountId, onSwitchAccount }: OrcaAccountQuietRowProps) {
  const isSwitching = switchingAccountId === acc.id
  const gemini5h = acc.quota.geminiFiveHourPercent ?? acc.quota.fiveHourPercent
  const geminiWeek = acc.quota.geminiWeeklyPercent ?? acc.quota.sevenDayPercent
  return (
    <QuietRow
      index={index}
      selected={selected}
      size="tall"
      lead={<QuietRowMono letter={(acc.shortLabel || acc.email || 'O').slice(0, 1).toUpperCase()} hue="var(--tint-violet)" />}
      main={
        <>
          <QuietRowTitle
            trailing={acc.quota.rateLimited ? <QuietRowDangerPrefix>限流</QuietRowDangerPrefix> : undefined}
          >
            {acc.shortLabel}
          </QuietRowTitle>
          <span className="notif-quota">
            
              <QuietQuotaBar label="Gemini" fiveHourUsed={gemini5h} weeklyUsed={geminiWeek} />
            
            
              <QuietQuotaBar
                label="3p"
                fiveHourUsed={acc.quota.thirdPartyFiveHourPercent}
                weeklyUsed={acc.quota.thirdPartyWeeklyPercent}
              />
            
          </span>
        </>
      }
      fixedTrail={acc.active ? <span className="notif-tag">当前</span> : undefined}
      primaryLabel={acc.active ? undefined : '切换'}
      busy={isSwitching}
      primaryDisabled={Boolean(switchingAccountId) && !isSwitching}
      onActivate={() => onSwitchAccount?.(acc)}
      ariaLabel={acc.active ? `当前活跃账号 ${acc.shortLabel}` : `切换至账号 ${acc.shortLabel}`}
      className="orca-account-row"
      dataAttrs={{ 'data-orca-account': acc.id, 'data-active': acc.active ? 'true' : 'false' }}
    />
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
  onSwitchAccount,
  rowIndexBase = 0,
  selectedIndex = -1,
  notice = null
}: OrcaAccountCardProps) {
  const showRefreshSpin = useDelayedLoading(refreshing)
  if (embedded) {
    if (!open) return null
    const activeAcc = accounts.find((a) => a.active) ?? accounts[0]
    const busy = refreshing || Boolean(switchingAccountId)
    return (
      <div className="orca-board flex flex-none flex-col" role="region" aria-label="Orca 双账号看板">
        <div className="notif-sec-row">
          <QuietSectionLabel>
            {collapsed && activeAcc ? `Orca 账号 · ${activeAcc.shortLabel}` : 'Orca 账号'}
          </QuietSectionLabel>
          <span className="notif-sec-tail">
            {notice ? (
              <span className="notif-sec-note" role="status">
                {notice}
              </span>
            ) : null}
            <QuietIconButton
              icon="refresh"
              label="刷新 Orca 账号"
              disabled={busy}
              className={showRefreshSpin && !motionReduced ? 'notif-spin' : undefined}
              onClick={() => onRefresh?.()}
            />
            <QuietIconButton
              icon={collapsed ? 'chevron-down' : 'chevron-up'}
              label={collapsed ? '展开双账号看板' : '折叠双账号看板'}
              pressed={!collapsed}
              onClick={() => onToggleCollapse?.()}
            />
          </span>
        </div>

        {!collapsed &&
          (accounts.length > 0 ? (
            <div className="notif-list" role="listbox" aria-label="Orca 账号">
              {accounts.map((acc, i) => (
                <OrcaAccountQuietRow
                  key={acc.id}
                  acc={acc}
                  index={rowIndexBase + i}
                  selected={selectedIndex === rowIndexBase + i}
                  switchingAccountId={switchingAccountId}
                  onSwitchAccount={onSwitchAccount}
                />
              ))}
            </div>
          ) : (
            <div className="notif-inline-error" role="status">
              <span>{refreshing ? '读取中…' : error ? error : '暂无 Orca 账号'}</span>
              {error && !refreshing ? (
                <QuietRowButton disabled={busy} aria-label="重试刷新 Orca 账号" onClick={() => onRefresh?.()}>
                  重试
                </QuietRowButton>
              ) : null}
            </div>
          ))}

        {!collapsed && error && accounts.length > 0 && (
          <div className="notif-inline-error" role="status">
            <QuietRowGlyph icon="alert" tone="danger" />
            <span title={error}>{error}</span>
            <QuietRowButton disabled={busy} aria-label="重试刷新 Orca 账号" onClick={() => onRefresh?.()}>
              重试
            </QuietRowButton>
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
