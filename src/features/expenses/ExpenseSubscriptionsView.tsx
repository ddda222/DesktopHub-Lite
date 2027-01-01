/**
 * 周期订阅视图：安静列表订阅行 + 可折叠「已忽略」分组；月均摘要（ExpenseSubscriptionsSummary）由面板放进抬头行；
 * 订阅详情（周期 / 月均 / 下次扣款 / 识别来源 / 建议 / 扣款日期胶囊）放进预览侧板（ExpenseSubscriptionPreview）。
 */
import { useMemo, useState } from 'react'
import Icon from '@/components/Icon'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietRow, QuietRowButton, QuietRowMono, QuietRowSub, QuietRowTitle } from '@/components/quiet/QuietRow'
import {
  QuietField,
  QuietFields,
  QuietIconButton,
  QuietPill,
  QuietPillRow
} from '@/components/quiet/QuietPreviewSheet'
import type { QuietMenuItem } from '@/components/quiet/types'
import { RbCounter, RbThoughtLine } from '@/components/rb'
import {
  addDays,
  computeSubscriptionStats,
  formatCny,
  formatOriginalCurrency,
  formatSubscriptionCadence,
  getTodayDateKey,
  resolveSubscriptionCharges
} from './expenseAnalytics'
import { merchantInitial } from './ExpenseRecordPreview'
import type {
  ExpenseRecord,
  ExpenseSubscriptionsDoc,
  SubscriptionItem,
  SubscriptionStatus
} from './types'

const SUB_HUE = 'var(--chart-4, var(--tint-violet))'
/** 预计扣款日在这么多天以内（含已过期未扣）才用警示色 */
const DUE_SOON_DAYS = 3

export interface ExpenseSubscriptionsViewProps {
  subscriptions: ExpenseSubscriptionsDoc
  records: ReadonlyArray<ExpenseRecord>
  scanning: boolean
  busyId: string | null
  onScan: () => Promise<void>
  onSetStatus: (id: string, status: SubscriptionStatus) => Promise<void>
  onJumpToCharge: (date: string, recordId?: string) => void
  /** 当前选中的订阅 id（键盘导航 / 预览对象） */
  selectedId: string | null
  /** 预览侧板已打开：订阅行进入窄列表 */
  previewOpen: boolean
  kbdFocus: boolean
  onOpenSub: (id: string) => void
}

export function formatShortChargeDate(dateKey: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  return m ? `${Number(m[2])}/${Number(m[3])}` : dateKey
}

/** 订阅视图里参与键盘导航的行（不含已忽略分组）。 */
export function listActiveSubscriptions(items: ReadonlyArray<SubscriptionItem>): SubscriptionItem[] {
  return items.filter((item) => item.status !== 'dismissed')
}

/** 抬头行左侧：订阅月均合计与项数。 */
export function ExpenseSubscriptionsSummary({ subscriptions }: { subscriptions: ExpenseSubscriptionsDoc }) {
  const stats = computeSubscriptionStats(subscriptions.items)
  const hasAiItem = listActiveSubscriptions(subscriptions.items).some((s) => s.source === 'ai')
  return (
    <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
      <span className="dhl-hero-num expenses-hero-num">
        <RbCounter
          prefix={stats.monthlyTotalCents < 0 ? '-¥' : '¥'}
          value={Math.abs(stats.monthlyTotalCents) / 100}
          decimals={2}
        />
      </span>
      <span className="dhl-hero-sub expenses-hero-sub tabular-nums truncate">
        /月 · {stats.activeCount} 项
        {subscriptions.lastScannedAtMs > 0 ? ` · ${hasAiItem ? 'AI 复核' : '本地识别'}` : ''}
      </span>
    </div>
  )
}

export default function ExpenseSubscriptionsView({
  subscriptions,
  records,
  scanning,
  busyId,
  onScan,
  onSetStatus,
  onJumpToCharge,
  selectedId,
  previewOpen,
  kbdFocus,
  onOpenSub
}: ExpenseSubscriptionsViewProps) {
  const [showDismissed, setShowDismissed] = useState(false)
  const { activeItems, dismissedItems } = useMemo(() => {
    const active = listActiveSubscriptions(subscriptions.items)
    const dismissed = subscriptions.items.filter((item) => item.status === 'dismissed')
    return { activeItems: active, dismissedItems: dismissed }
  }, [subscriptions.items])

  const neverScanned = subscriptions.lastScannedAtMs === 0
  const dueSoonKey = addDays(getTodayDateKey(), DUE_SOON_DAYS)

  return (
    <div className="flex flex-col gap-1.5">
      {activeItems.length === 0 ? (
        <div data-fx-row="item" className="flex min-h-[176px] flex-col">
          {scanning ? (
            <div className="flex flex-1 items-center justify-center">
              <RbThoughtLine working label="AI 复核重复扣款…" showTimer />
            </div>
          ) : neverScanned ? (
            <QuietEmptyState
              compact
              art={null}
              title="还没扫描订阅"
              description="从账单里找出周期扣款"
              action={{ label: '扫描', icon: 'refresh', onClick: () => void onScan() }}
              dataAttrs={{ 'data-dhl-part': 'expenses-empty', 'data-empty-kind': 'subs-unscanned' }}
            />
          ) : (
            <QuietEmptyState
              compact
              art={null}
              title="没有发现周期订阅"
              dataAttrs={{ 'data-dhl-part': 'expenses-empty', 'data-empty-kind': 'subs-none' }}
            />
          )}
        </div>
      ) : (
        <div className="quiet-list" role="listbox" aria-label="周期订阅">
          {activeItems.map((sub, idx) => {
            const isConfirmed = sub.status === 'confirmed'
            const isBusy = busyId === sub.id
            const charges = resolveSubscriptionCharges(sub, records)
            const latestCharge = charges[0]
            const selected = selectedId === sub.id
            const dueSoon = Boolean(sub.nextExpectedDate) && sub.nextExpectedDate <= dueSoonKey
            const toggleConfirmed = () => void onSetStatus(sub.id, isConfirmed ? 'candidate' : 'confirmed')
            const menuItems: QuietMenuItem[] = [
              { type: 'action', id: 'view', icon: 'eye', label: '查看详情', onSelect: () => onOpenSub(sub.id) }
            ]
            if (latestCharge) {
              menuItems.push({
                type: 'action',
                id: 'charge',
                icon: 'enter',
                label: '查看最近扣款',
                onSelect: () => onJumpToCharge(latestCharge.date, latestCharge.recordId)
              })
            }
            menuItems.push(
              {
                type: 'action',
                id: 'confirm',
                icon: 'check',
                label: isConfirmed ? '取消在用标记' : '确认在用',
                disabled: isBusy,
                onSelect: toggleConfirmed
              },
              { type: 'separator', id: 'sep-dismiss' },
              {
                type: 'action',
                id: 'dismiss',
                icon: 'eye-off',
                label: '忽略此项',
                disabled: isBusy,
                onSelect: () => void onSetStatus(sub.id, 'dismissed')
              }
            )
            return (
              <QuietRow
                key={sub.id}
                index={idx}
                size="dense"
                selected={selected}
                compact={previewOpen}
                previewOpen={previewOpen && selected}
                busy={isBusy}
                className={selected && kbdFocus ? 'is-kbd-focus' : undefined}
                ariaLabel={`${sub.serviceName} ${formatCny(sub.monthlyCnyCents)}/月`}
                dataAttrs={{ 'data-fx-row': 'item', 'data-expense-sub-id': sub.id }}
                lead={<QuietRowMono letter={merchantInitial(sub.serviceName)} hue={SUB_HUE} />}
                main={
                  <>
                    <QuietRowTitle>{sub.serviceName}</QuietRowTitle>
                    <QuietRowSub>
                      {formatSubscriptionCadence(sub.cadence)} ·{' '}
                      <span className={dueSoon ? 'expenses-sub-warn' : undefined}>
                        下次 {formatShortChargeDate(sub.nextExpectedDate)}
                      </span>
                      {isConfirmed ? ' · 在用' : ''}
                    </QuietRowSub>
                  </>
                }
                fixedTrail={
                  <span className="expenses-row-amount tabular-nums">
                    {formatCny(sub.monthlyCnyCents)}
                    <span className="expenses-row-unit">/月</span>
                  </span>
                }
                actions={
                  // 主动作：待确认的先确认，已在用的跳到最近扣款
                  isConfirmed && latestCharge ? (
                    <QuietRowButton
                      className="calm-primary"
                      title="跳到最近一次扣款"
                      onClick={(e) => {
                        e.stopPropagation()
                        onJumpToCharge(latestCharge.date, latestCharge.recordId)
                      }}
                    >
                      扣款
                    </QuietRowButton>
                  ) : isConfirmed ? undefined : (
                    <QuietRowButton
                      className="calm-primary"
                      disabled={isBusy}
                      aria-label="确认在用"
                      onClick={(e) => {
                        e.stopPropagation()
                        toggleConfirmed()
                      }}
                    >
                      确认
                    </QuietRowButton>
                  )
                }
                menuSlot={<QuietMoreMenu variant="row" ariaLabel="更多订阅操作" title="更多" items={menuItems} />}
                onActivate={() => onOpenSub(sub.id)}
              />
            )
          })}
        </div>
      )}

      {/* 已忽略分组（可折叠） */}
      {dismissedItems.length > 0 && (
        <div data-fx-row="item" className="flex flex-col">
          <button
            type="button"
            className="expenses-sec-toggle"
            aria-expanded={showDismissed}
            onClick={() => setShowDismissed((prev) => !prev)}
          >
            <span className="tabular-nums">已忽略 {dismissedItems.length}</span>
            <Icon name={showDismissed ? 'chevron-up' : 'chevron-down'} size={12} />
          </button>
          {showDismissed && (
            <div className="quiet-list" role="listbox" aria-label="已忽略的订阅">
              {dismissedItems.map((sub, idx) => (
                <QuietRow
                  key={sub.id}
                  index={idx}
                  size="mini"
                  selected={false}
                  dimmed
                  clickBehavior="none"
                  compact={previewOpen}
                  busy={busyId === sub.id}
                  ariaLabel={`已忽略：${sub.serviceName}`}
                  main={<QuietRowTitle>{sub.serviceName}</QuietRowTitle>}
                  fixedTrail={
                    <>
                      {previewOpen ? null : (
                        <span className="expenses-row-amount is-dim tabular-nums">
                          {formatCny(sub.monthlyCnyCents)}/月
                        </span>
                      )}
                      <QuietRowButton
                        disabled={busyId === sub.id}
                        onClick={() => void onSetStatus(sub.id, 'candidate')}
                      >
                        恢复
                      </QuietRowButton>
                    </>
                  }
                  onActivate={() => undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export interface ExpenseSubscriptionPreviewProps {
  sub: SubscriptionItem
  records: ReadonlyArray<ExpenseRecord>
  busy: boolean
  onSetStatus: (id: string, status: SubscriptionStatus) => Promise<void>
  onJumpToCharge: (date: string, recordId?: string) => void
}

/** 订阅详情：字段行 + 最近 5 次扣款日期胶囊（点击跳到对应消费记录）。 */
export function ExpenseSubscriptionPreview({
  sub,
  records,
  busy,
  onSetStatus,
  onJumpToCharge
}: ExpenseSubscriptionPreviewProps) {
  const charges = resolveSubscriptionCharges(sub, records)
  const isConfirmed = sub.status === 'confirmed'
  return (
    <div className="expenses-pv" data-expense-preview-id={sub.id}>
      <div className="expenses-pv-head">
        <QuietRowMono letter={merchantInitial(sub.serviceName)} hue={SUB_HUE} />
        <div className="expenses-pv-title">
          <div className="expenses-pv-merchant" title={sub.serviceName}>
            {sub.serviceName}
          </div>
          <div className="expenses-pv-amount tabular-nums">
            {formatCny(sub.monthlyCnyCents)}
            <span className="expenses-row-unit">/月</span>
          </div>
        </div>
      </div>
      <QuietFields className="expenses-fields">
        <QuietField label="周期" value={formatSubscriptionCadence(sub.cadence)} />
        {sub.currency.toUpperCase() !== 'CNY' && (
          <QuietField
            label="原币"
            variant="num"
            value={`均 ${formatOriginalCurrency(sub.avgAmountCents, sub.currency)}`}
          />
        )}
        <QuietField label="下次" variant="num" value={sub.nextExpectedDate} />
        <QuietField
          label="状态"
          value={isConfirmed ? '在用' : '待确认'}
          actions={
            <>
              <QuietIconButton
                icon="check"
                label={isConfirmed ? '取消在用标记' : '确认在用'}
                pressed={isConfirmed}
                disabled={busy}
                onClick={() => void onSetStatus(sub.id, isConfirmed ? 'candidate' : 'confirmed')}
              />
              <QuietIconButton
                icon="eye-off"
                label="忽略此项"
                disabled={busy}
                onClick={() => void onSetStatus(sub.id, 'dismissed')}
              />
            </>
          }
        />
        <QuietField label="识别" variant="dim" value={sub.source === 'ai' ? 'AI 复核' : '本地规则'} />
        {sub.advice ? <QuietField label="建议" variant="dim" value={<span title={sub.advice}>{sub.advice}</span>} /> : null}
      </QuietFields>
      {charges.length > 0 && (
        <div role="group" aria-label="扣款记录">
          <QuietPillRow>
            {charges.slice(0, 5).map((ch, idx) => (
              <QuietPill
                key={`${sub.id}-ch-${ch.recordId ?? ch.date}-${idx}`}
                ariaLabel={
                  typeof ch.amountCents === 'number' && ch.currency
                    ? `查看 ${ch.date}（${formatOriginalCurrency(ch.amountCents, ch.currency)}）`
                    : `跳转到 ${ch.date} 消费记录`
                }
                className="expenses-charge-chip font-mono tabular-nums"
                onClick={() => onJumpToCharge(ch.date, ch.recordId)}
              >
                {formatShortChargeDate(ch.date)}
              </QuietPill>
            ))}
          </QuietPillRow>
        </div>
      )}
    </div>
  )
}
