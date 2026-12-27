/**
 * 消费账单模块类型定义与固定类目色板（100% 复用全局主题 CSS 变量，严禁裸色值与黑蓝调）。
 */

export type ExpensePeriodMode = 'day' | 'week' | 'month'
export type ExpenseViewMode = ExpensePeriodMode | 'subscriptions'

export const MANUAL_EXPENSE_CHANNELS = ['微信', '支付宝', '现金', '银行卡', '其他'] as const
export type ManualExpenseChannel = (typeof MANUAL_EXPENSE_CHANNELS)[number]

export const MANUAL_EXPENSE_CURRENCIES = ['CNY', 'USD', 'HKD', 'EUR', 'GBP', 'JPY'] as const
export type ManualExpenseCurrency = (typeof MANUAL_EXPENSE_CURRENCIES)[number]

export const EXPENSE_CATEGORIES = [
  '餐饮美食',
  '交通出行',
  '日用购物',
  '数码软件',
  '生活缴费',
  '休闲娱乐',
  '医疗健康',
  '人情转账',
  '其他'
] as const

export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]

export const UNCATEGORIZED_LABEL = '未分类'

/** 固定类目语义色映射（接管至 schema v3 --chart-* 变量，自动回落至 --tint-* 语义色）。 */
export const EXPENSE_CATEGORY_COLORS: Record<string, string> = {
  餐饮美食: 'var(--chart-1, var(--tint-amber))',
  交通出行: 'var(--chart-2, var(--tint-teal))',
  日用购物: 'var(--chart-3, var(--tint-coral))',
  数码软件: 'var(--chart-4, var(--tint-violet))',
  生活缴费: 'var(--chart-5, var(--tint-emerald))',
  休闲娱乐: 'var(--chart-6, var(--accent))',
  医疗健康: 'var(--chart-7, var(--tint-cyan))',
  人情转账: 'var(--chart-8, var(--text-2))',
  其他: 'var(--chart-9, var(--text-3))',
  未分类: 'var(--chart-10, var(--line-strong))'
}

export interface ExpenseRecord {
  id: string
  date: string
  time: string
  currency: string
  amountCents: number
  cnyCents: number
  cnyEstimated: boolean
  isRefund: boolean
  cardLast4: string
  txType: string
  merchant: string
  rawSummary: string
  category: string | null
  categoryLocked: boolean
  categorySource: string | null
  source: string
  sourceFolder: string | null
  sourceUid: number | null
  channel?: string | null
  note?: string | null
  settledCnyCents?: number | null
  fxCalibrated?: boolean
  createdAtMs: number
}

export interface ExpenseSyncMeta {
  lastSyncMs: number
  scannedFolders: string[]
  matchedEmailCount: number
  lastAddedCount: number
  totalRecordCount: number
  uncategorizedCount: number
  windowNote: string
  lastError: string | null
}

export type SubscriptionCadence = 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly'
export type SubscriptionStatus = 'candidate' | 'confirmed' | 'dismissed'
export type SubscriptionSource = 'heuristic' | 'ai'

export interface SubscriptionItem {
  id: string
  merchantKey: string
  serviceName: string
  rawMerchant: string
  cadence: SubscriptionCadence | string
  avgAmountCents: number
  currency: string
  monthlyCnyCents: number
  avgIntervalDays: number
  occurrences: number
  lastChargeDate: string
  nextExpectedDate: string
  status: SubscriptionStatus | string
  source: SubscriptionSource | string
  advice: string
  matchedRecordIds: string[]
  matchedDates?: string[]
}

export interface ExpenseSubscriptionsDoc {
  lastScannedAtMs: number
  items: SubscriptionItem[]
}

export interface ExpenseSnapshot {
  records: ExpenseRecord[]
  meta: ExpenseSyncMeta
  categories: string[]
  llmConfigured: boolean
  llmModel: string
  mailAccountMasked: string | null
  monthlyBudgetCents: number | null
  subscriptions: ExpenseSubscriptionsDoc
}

export interface ExpenseFolderSummary {
  folder: string
  totalMessages: number
  matchedCmbDaily: number
  fetchedNewEmails: number
}

export interface ExpenseSyncResult {
  snapshot: ExpenseSnapshot
  addedRecords: number
  matchedEmails: number
  fetchedNewEmails: number
  folders: ExpenseFolderSummary[]
  classifiedCount: number
  classifyError: string | null
  calibratedFxCount?: number
}

export interface ExpenseClassifyResult {
  snapshot: ExpenseSnapshot
  classifiedCount: number
  failedCount: number
  skippedLockedCount: number
  error: string | null
}

export interface ExpenseSubscriptionScanResult {
  snapshot: ExpenseSnapshot
  detectedCount: number
  activeCount: number
  usedAi: boolean
  fallbackNote: string | null
}

export interface ExpenseCsvExportResult {
  cancelled: boolean
  path: string | null
  rowCount: number
}

export interface ManualExpenseDraft {
  date: string
  time?: string
  merchant: string
  amountYuan: string
  currency: string
  channel: string
  category: string | null
  note: string
}

export interface BudgetProgressModel {
  spentCents: number
  budgetCents: number
  ratio: number
  fillPercent: number
  percent: number
  status: 'normal' | 'warning' | 'over'
  overCents: number
  remainingCents: number
}
