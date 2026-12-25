/**
 * 消费账单快照内存缓存与闲时预热模块：
 * - 切入「消费」页时 0ms 同步命中最近一次快照，杜绝首帧闪现 ¥0.00 / 0 笔零值占位；
 * - 独立于 ExpensesPanel.tsx，便于灵动岛主入口在不拉起消费页 chunk 的前提下静默预热。
 */
import { expenseGetSnapshot } from '@/lib/desktop/desktop'
import type { ExpenseSnapshot } from './types'

let cachedExpenseSnapshot: ExpenseSnapshot | null = null
let cachedAtMs = 0
let cachedFingerprint = ''
let inflightExpenseSnapshot: Promise<ExpenseSnapshot | null> | null = null

/** 归一化消费快照，补齐可选字段默认值。 */
export function normalizeExpenseSnapshot(raw: ExpenseSnapshot): ExpenseSnapshot {
  return {
    ...raw,
    monthlyBudgetCents: raw.monthlyBudgetCents ?? null,
    subscriptions: raw.subscriptions ?? { lastScannedAtMs: 0, items: [] }
  }
}

/** 读取当前内存中的消费快照缓存（冷启动未加载时返回 null）。 */
export function getCachedExpenseSnapshot(): ExpenseSnapshot | null {
  return cachedExpenseSnapshot
}

/** 获取当前消费快照缓存的已驻留时长（ms），无缓存时返回 Infinity。 */
export function getCachedExpenseSnapshotAgeMs(): number {
  if (!cachedExpenseSnapshot || cachedAtMs <= 0) return Number.POSITIVE_INFINITY
  return Math.max(0, Date.now() - cachedAtMs)
}

/** 判断传入快照与当前内存缓存内容是否完全一致，用于跳过冗余重渲染。 */
export function isSameCachedExpenseSnapshot(raw: ExpenseSnapshot): boolean {
  if (!cachedExpenseSnapshot || !cachedFingerprint) return false
  return JSON.stringify(normalizeExpenseSnapshot(raw)) === cachedFingerprint
}

/** 归一化并写入消费快照内存缓存，返回归一化结果。 */
export function setCachedExpenseSnapshot(raw: ExpenseSnapshot): ExpenseSnapshot {
  const normalized = normalizeExpenseSnapshot(raw)
  cachedExpenseSnapshot = normalized
  cachedAtMs = Date.now()
  cachedFingerprint = JSON.stringify(normalized)
  return normalized
}

/** 并发去重地静默预热消费快照缓存。 */
export function preloadExpenseSnapshot(): Promise<ExpenseSnapshot | null> {
  if (inflightExpenseSnapshot) return inflightExpenseSnapshot
  inflightExpenseSnapshot = expenseGetSnapshot()
    .then((snap) => (snap ? setCachedExpenseSnapshot(snap) : cachedExpenseSnapshot))
    .catch(() => cachedExpenseSnapshot)
    .finally(() => {
      inflightExpenseSnapshot = null
    })
  return inflightExpenseSnapshot
}
