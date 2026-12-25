/**
 * 周期性隐形订阅清单视图：
 * - 展示每月固定总支出、识别来源（AI 复核 / 本地规则）、周期标签与下次扣款日；
 * - 支持一键确认在用、忽略非订阅，以及重新扫描；
 * - 已忽略项折叠收纳于底部，支持恢复。
 */
import { useMemo, useState } from 'react'
import Icon from '@/components/Icon'
import { UiButton } from '@/components/UiButton'
import {
  computeSubscriptionStats,
  formatCny,
  formatOriginalCurrency,
  formatSubscriptionCadence
} from './expenseAnalytics'
import type {
  ExpenseSubscriptionsDoc,
  SubscriptionItem,
  SubscriptionStatus
} from './types'

export interface ExpenseSubscriptionsViewProps {
  subscriptions: ExpenseSubscriptionsDoc
  scanning: boolean
  busyId: string | null
  onScan: () => Promise<void>
  onSetStatus: (id: string, status: SubscriptionStatus) => Promise<void>
}

export default function ExpenseSubscriptionsView({
  subscriptions,
  scanning,
  busyId,
  onScan,
  onSetStatus
}: ExpenseSubscriptionsViewProps) {
  const [showDismissed, setShowDismissed] = useState(false)

  const stats = useMemo(
    () => computeSubscriptionStats(subscriptions.items),
    [subscriptions.items]
  )

  const { activeItems, dismissedItems } = useMemo(() => {
    const active: SubscriptionItem[] = []
    const dismissed: SubscriptionItem[] = []
    for (const item of subscriptions.items) {
      if (item.status === 'dismissed') dismissed.push(item)
      else active.push(item)
    }
    return { activeItems: active, dismissedItems: dismissed }
  }, [subscriptions.items])

  const hasAiItem = useMemo(
    () => activeItems.some((s) => s.source === 'ai'),
    [activeItems]
  )

  return (
    <div className="flex flex-1 min-h-0 flex-col gap-1.5">
      {/* 顶部摘要卡 */}
      <div className="lg-glass-card flex flex-none items-center justify-between gap-2 rounded-card px-3 py-2">
        <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span className="font-mono text-[15px] font-semibold leading-none text-ink tabular-nums">
            {formatCny(stats.monthlyTotalCents)}
          </span>
          <span className="text-[10.5px] text-ink-2">每月固定</span>
          <span className="text-[10px] text-ink-3 tabular-nums">{stats.activeCount} 项</span>
          {subscriptions.lastScannedAtMs > 0 && (
            <span className="rounded-badge bg-[var(--glass-chip-bg)] px-1.5 py-0.5 text-[9.5px] leading-none text-ink-2">
              {hasAiItem ? 'AI 复核' : '本地识别'}
            </span>
          )}
        </div>
        <UiButton
          variant="secondary"
          size="sm"
          disabled={scanning}
          leadingIcon={
            <span className={scanning ? 'expenses-spin-icon inline-flex' : 'inline-flex'}>
              <Icon name="refresh" size={11} stroke={1.9} />
            </span>
          }
          onClick={() => void onScan()}
        >
          {scanning ? '扫描中…' : subscriptions.lastScannedAtMs > 0 ? '重新扫描' : '扫描订阅'}
        </UiButton>
      </div>

      {/* 活跃订阅清单 */}
      {activeItems.length === 0 ? (
        <div className="lg-glass-card flex flex-1 min-h-[128px] flex-col items-center justify-center gap-2 rounded-card px-3 py-4">
          <span className="text-xs text-ink-2">
            {scanning
              ? '正在扫描重复扣款…'
              : subscriptions.lastScannedAtMs > 0
                ? '暂未发现活跃周期订阅'
                : '点击「扫描订阅」识别周期扣款'}
          </span>
          {!scanning && subscriptions.lastScannedAtMs === 0 && (
            <UiButton variant="primary" size="sm" onClick={() => void onScan()}>
              立即扫描
            </UiButton>
          )}
        </div>
      ) : (
        <div className="lg-glass-card flex flex-col divide-y divide-[var(--line)] rounded-card px-3 py-1">
          {activeItems.map((sub) => {
            const isConfirmed = sub.status === 'confirmed'
            const isBusy = busyId === sub.id
            return (
              <div
                key={sub.id}
                className="flex min-h-[42px] items-center justify-between gap-2 py-1.5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate text-[11.5px] font-medium text-ink">
                      {sub.serviceName}
                    </span>
                    <span className="flex-none rounded-badge bg-[var(--glass-chip-bg)] px-1 text-[9px] leading-[14px] text-ink-2">
                      {formatSubscriptionCadence(sub.cadence)}
                    </span>
                    {isConfirmed && (
                      <span className="flex-none rounded-badge bg-success-weak px-1 text-[9px] font-medium leading-[14px] text-success">
                        在用
                      </span>
                    )}
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-[9.5px] text-ink-3 tabular-nums">
                    <span className="flex-none">下次 {sub.nextExpectedDate}</span>
                    {sub.currency !== 'CNY' && (
                      <span className="flex-none font-mono">
                        均 {formatOriginalCurrency(sub.avgAmountCents, sub.currency)}
                      </span>
                    )}
                    {sub.advice && <span className="min-w-0 truncate">{sub.advice}</span>}
                  </div>
                </div>

                <div className="flex flex-none items-center gap-1.5 whitespace-nowrap">
                  <span className="min-w-[56px] text-right font-mono text-[11px] font-semibold text-ink tabular-nums">
                    {formatCny(sub.monthlyCnyCents)}
                    <span className="text-[9px] font-normal text-ink-3">/月</span>
                  </span>
                  <UiButton
                    variant={isConfirmed ? 'secondary' : 'ghost'}
                    size="sm"
                    active={isConfirmed}
                    disabled={isBusy}
                    aria-label={isConfirmed ? '取消在用标记' : '确认在用'}
                    onClick={() =>
                      void onSetStatus(sub.id, isConfirmed ? 'candidate' : 'confirmed')
                    }
                  >
                    {isConfirmed ? '已确认' : '确认'}
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    disabled={isBusy}
                    aria-label="忽略此项"
                    onClick={() => void onSetStatus(sub.id, 'dismissed')}
                  >
                    忽略
                  </UiButton>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 已忽略折叠区 */}
      {dismissedItems.length > 0 && (
        <div className="lg-glass-card rounded-card px-3 py-1.5">
          <button
            type="button"
            className="flex h-6 w-full items-center justify-between border-0 bg-transparent p-0 text-left text-[10.5px] text-ink-2 cursor-pointer hover:text-ink focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
            aria-expanded={showDismissed}
            onClick={() => setShowDismissed((prev) => !prev)}
          >
            <span className="tabular-nums">已忽略（{dismissedItems.length}）</span>
            <Icon
              name={showDismissed ? 'chevron-up' : 'chevron-down'}
              size={12}
              stroke={1.85}
            />
          </button>
          {showDismissed && (
            <div className="mt-1 flex flex-col divide-y divide-[var(--line)] border-t border-line pt-1">
              {dismissedItems.map((sub) => (
                <div
                  key={sub.id}
                  className="flex h-7 items-center justify-between gap-2 text-[10.5px] text-ink-3"
                >
                  <span className="min-w-0 truncate">{sub.serviceName}</span>
                  <div className="flex flex-none items-center gap-1.5">
                    <span className="font-mono tabular-nums">{formatCny(sub.monthlyCnyCents)}/月</span>
                    <UiButton
                      variant="ghost"
                      size="sm"
                      disabled={busyId === sub.id}
                      onClick={() => void onSetStatus(sub.id, 'candidate')}
                    >
                      恢复
                    </UiButton>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
