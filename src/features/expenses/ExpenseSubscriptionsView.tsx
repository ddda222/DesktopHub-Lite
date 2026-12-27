/**
 * 周期性隐形订阅清单视图（无框大数字月均固定抬头 + 发丝线订阅行 + 折叠已忽略区）。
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
      {/* 无框大数字摘要抬头 */}
      <div data-fx-row="item" className="flex flex-none items-baseline justify-between gap-2 border-b border-line pb-2">
        <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span className="dhl-hero-num dhl-hero-num-lg">
            {formatCny(stats.monthlyTotalCents)}
          </span>
          <span className="dhl-hero-sub">
            每月固定 · {stats.activeCount} 项
            {subscriptions.lastScannedAtMs > 0
              ? ` · ${hasAiItem ? 'AI 复核' : '本地识别'}`
              : ''}
          </span>
        </div>
        <button
          type="button"
          className="dhl-btn-verb"
          disabled={scanning}
          onClick={() => void onScan()}
        >
          <span className={scanning ? 'expenses-spin-icon inline-flex' : 'inline-flex'}>
            <Icon name="refresh" size={11} stroke={1.9} />
          </span>
          <span>
            {scanning ? '扫描中…' : subscriptions.lastScannedAtMs > 0 ? '重新扫描' : '扫描订阅'}
          </span>
        </button>
      </div>

      {/* 活跃订阅清单 */}
      {activeItems.length === 0 ? (
        <div data-fx-row="item" className="flex flex-1 min-h-[128px] flex-col items-center justify-center gap-2 py-6">
          <span className="text-xs text-ink-2">
            {scanning
              ? '正在扫描重复扣款…'
              : subscriptions.lastScannedAtMs > 0
                ? '暂未发现活跃周期订阅'
                : '点击「扫描订阅」识别周期扣款'}
          </span>
          {!scanning && subscriptions.lastScannedAtMs === 0 && (
            <UiButton variant="primary" size="sm" pill onClick={() => void onScan()}>
              立即扫描
            </UiButton>
          )}
        </div>
      ) : (
        <div className="flex flex-col">
          {activeItems.map((sub) => {
            const isConfirmed = sub.status === 'confirmed'
            const isBusy = busyId === sub.id
            return (
              <div
                key={sub.id}
                data-fx-row="item"
                className="dhl-row-flat dhl-row-swap-on-hover flex min-h-[44px] items-center justify-between gap-2 px-1 py-1.5"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 truncate text-body font-medium text-ink">
                      {sub.serviceName}
                    </span>
                    <span className="flex-none text-meta text-ink-3">
                      {formatSubscriptionCadence(sub.cadence)}
                    </span>
                    {isConfirmed && (
                      <span className="flex-none text-meta font-medium text-success">
                        在用
                      </span>
                    )}
                  </div>
                  <div className="flex min-w-0 items-center gap-2 text-meta text-ink-3 tabular-nums">
                    <span className="flex-none">下次 {sub.nextExpectedDate}</span>
                    {sub.currency !== 'CNY' && (
                      <span className="flex-none font-mono">
                        均 {formatOriginalCurrency(sub.avgAmountCents, sub.currency)}
                      </span>
                    )}
                    {sub.advice && <span className="min-w-0 truncate">{sub.advice}</span>}
                  </div>
                </div>

                <div className="relative flex flex-none items-center justify-end min-w-[104px] whitespace-nowrap">
                  <span className="dhl-row-rest-meta text-right font-mono text-body font-medium text-ink tabular-nums transition-opacity">
                    {formatCny(sub.monthlyCnyCents)}
                    <span className="text-meta font-normal text-ink-3">/月</span>
                  </span>
                  <span className="dhl-row-hover-actions absolute right-0 top-1/2 -translate-y-1/2">
                    <button
                      type="button"
                      className={`dhl-btn-verb px-1.5${isConfirmed ? ' is-active' : ''}`}
                      disabled={isBusy}
                      aria-label={isConfirmed ? '取消在用标记' : '确认在用'}
                      onClick={() =>
                        void onSetStatus(sub.id, isConfirmed ? 'candidate' : 'confirmed')
                      }
                    >
                      {isConfirmed ? '已确认' : '确认'}
                    </button>
                    <button
                      type="button"
                      className="dhl-btn-verb px-1.5"
                      disabled={isBusy}
                      aria-label="忽略此项"
                      onClick={() => void onSetStatus(sub.id, 'dismissed')}
                    >
                      忽略
                    </button>
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 已忽略折叠区 */}
      {dismissedItems.length > 0 && (
        <div data-fx-row="item" className="pt-1">
          <button
            type="button"
            className="flex h-6 w-full items-center justify-between border-0 bg-transparent px-1 text-left text-meta text-ink-2 cursor-pointer hover:text-ink focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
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
            <div className="mt-0.5 flex flex-col border-t border-line">
              {dismissedItems.map((sub) => (
                <div
                  key={sub.id}
                  className="dhl-row-flat flex h-8 items-center justify-between gap-2 px-1 text-meta text-ink-2"
                >
                  <span className="min-w-0 truncate">{sub.serviceName}</span>
                  <div className="flex flex-none items-center gap-1.5">
                    <span className="font-mono tabular-nums">{formatCny(sub.monthlyCnyCents)}/月</span>
                    <button
                      type="button"
                      className="dhl-btn-verb px-1.5"
                      disabled={busyId === sub.id}
                      onClick={() => void onSetStatus(sub.id, 'candidate')}
                    >
                      恢复
                    </button>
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
