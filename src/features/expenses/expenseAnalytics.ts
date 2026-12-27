/**
 * 消费账单日/周/月统计聚合、周期切换与 SVG 图表几何纯函数（零 React/DOM 耦合，供单测直接加载）。
 */
import {
  EXPENSE_CATEGORY_COLORS,
  UNCATEGORIZED_LABEL,
  type BudgetProgressModel,
  type ExpensePeriodMode,
  type ExpenseRecord,
  type ManualExpenseDraft,
  type SubscriptionItem
} from './types'

const WEEKDAY_SHORT = ['一', '二', '三', '四', '五', '六', '日'] as const
const WEEKDAY_CN = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'] as const
const DEFAULT_DONUT_RADIUS = 44
const SLICE_GAP_PX = 1.6

export interface DateRange {
  start: string
  end: string
  days: number
}

export interface ExpenseTrendBar {
  date: string
  shortLabel: string
  tickLabel: string
  netCents: number
  grossCents: number
  count: number
  heightRatio: number
  isActive: boolean
}

export interface ExpenseDonutSlice {
  category: string
  color: string
  netCents: number
  count: number
  sharePercent: number
  dashLength: number
  dashOffset: number
}

export interface ExpenseDonutModel {
  totalPositiveCents: number
  radius: number
  circumference: number
  slices: ExpenseDonutSlice[]
}

export interface ExpensePeriodSummary {
  mode: ExpensePeriodMode
  range: DateRange
  periodLabel: string
  netTotalCents: number
  grossSpendCents: number
  refundTotalCents: number
  txCount: number
  spendCount: number
  refundCount: number
  dailyAvgCents: number
  prevPeriodNetCents: number | null
  deltaPercent: number | null
  maxBarCents: number
  bars: ExpenseTrendBar[]
  donut: ExpenseDonutModel
}

export interface ExpenseDayGroup {
  date: string
  dateLabel: string
  netCents: number
  count: number
  items: ExpenseRecord[]
}

/** 校验并拆分 `YYYY-MM-DD` 字符串。 */
export function parseDateKey(dateKey: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey.trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const probe = new Date(Date.UTC(year, month - 1, day))
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null
  }
  return { year, month, day }
}

export function formatDateKey(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function getTodayDateKey(now: Date = new Date()): string {
  return formatDateKey(now.getFullYear(), now.getMonth() + 1, now.getDate())
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function addDays(dateKey: string, delta: number): string {
  const parsed = parseDateKey(dateKey)
  if (!parsed) return dateKey
  const dt = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + delta))
  return formatDateKey(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate())
}

/** 返回周一=0 .. 周日=6。 */
export function getWeekdayMon0(dateKey: string): number {
  const parsed = parseDateKey(dateKey)
  if (!parsed) return 0
  const utcDay = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day)).getUTCDay()
  return (utcDay + 6) % 7
}

export function getWeekRange(anchorDate: string): DateRange {
  const dow = getWeekdayMon0(anchorDate)
  const start = addDays(anchorDate, -dow)
  const end = addDays(start, 6)
  return { start, end, days: 7 }
}

export function getMonthRange(anchorDate: string): DateRange {
  const parsed = parseDateKey(anchorDate)
  if (!parsed) return { start: anchorDate, end: anchorDate, days: 1 }
  const total = daysInMonth(parsed.year, parsed.month)
  return {
    start: formatDateKey(parsed.year, parsed.month, 1),
    end: formatDateKey(parsed.year, parsed.month, total),
    days: total
  }
}

export function getPeriodRange(mode: ExpensePeriodMode, anchorDate: string): DateRange {
  if (mode === 'day') return { start: anchorDate, end: anchorDate, days: 1 }
  if (mode === 'week') return getWeekRange(anchorDate)
  return getMonthRange(anchorDate)
}

export function stepAnchorDate(
  mode: ExpensePeriodMode,
  anchorDate: string,
  delta: -1 | 1
): string {
  if (mode === 'day') return addDays(anchorDate, delta)
  if (mode === 'week') return addDays(anchorDate, delta * 7)
  const parsed = parseDateKey(anchorDate)
  if (!parsed) return anchorDate
  let year = parsed.year
  let month = parsed.month + delta
  if (month < 1) {
    year -= 1
    month = 12
  } else if (month > 12) {
    year += 1
    month = 1
  }
  const maxDay = daysInMonth(year, month)
  return formatDateKey(year, month, Math.min(parsed.day, maxDay))
}

/** 默认锚定到最新一笔记录的日期（无记录时回退今日），避免月底/空日打开看到空白。 */
export function resolveDefaultAnchor(
  records: ReadonlyArray<ExpenseRecord>,
  todayKey: string = getTodayDateKey()
): string {
  let latest = ''
  for (const r of records) {
    if (r.date && r.date > latest) latest = r.date
  }
  return latest || todayKey
}

export function formatPeriodLabel(mode: ExpensePeriodMode, anchorDate: string): string {
  const parsed = parseDateKey(anchorDate)
  if (!parsed) return anchorDate
  if (mode === 'day') {
    const wk = WEEKDAY_CN[getWeekdayMon0(anchorDate)]
    return `${parsed.month}月${parsed.day}日 ${wk}`
  }
  if (mode === 'week') {
    const range = getWeekRange(anchorDate)
    const s = parseDateKey(range.start)
    const e = parseDateKey(range.end)
    if (!s || !e) return `${range.start} - ${range.end}`
    if (s.month === e.month) return `${s.month}/${s.day} – ${e.day}`
    return `${s.month}/${s.day} – ${e.month}/${e.day}`
  }
  return `${parsed.year}年${parsed.month}月`
}

export function formatDayGroupLabel(dateKey: string): string {
  const parsed = parseDateKey(dateKey)
  if (!parsed) return dateKey
  const wk = WEEKDAY_CN[getWeekdayMon0(dateKey)]
  return `${parsed.month}月${parsed.day}日 ${wk}`
}

export function resolveCategoryName(record: ExpenseRecord): string {
  const c = record.category?.trim()
  return c ? c : UNCATEGORIZED_LABEL
}

export function resolveCategoryColor(category: string): string {
  return EXPENSE_CATEGORY_COLORS[category] ?? EXPENSE_CATEGORY_COLORS[UNCATEGORIZED_LABEL]
}

/** 返回参与统计与图表汇总的有效人民币金额（分）：优先使用已校准的实付入账人民币。 */
export function getEffectiveCnyCents(record: ExpenseRecord): number {
  if (typeof record.settledCnyCents === 'number' && Number.isFinite(record.settledCnyCents)) {
    return record.settledCnyCents
  }
  return record.cnyCents
}

/** 判断记录是否已完成外币入账人民币校准。 */
export function isFxCalibrated(record: ExpenseRecord): boolean {
  if (record.currency.toUpperCase() === 'CNY') return false
  return Boolean(
    record.fxCalibrated ||
      (typeof record.settledCnyCents === 'number' && Number.isFinite(record.settledCnyCents))
  )
}

/** 格式化列表显示的人民币金额：已校准外币去掉 `≈`，未校准估算外币保留 `≈`。 */
export function formatEffectiveCnyDisplay(record: ExpenseRecord): {
  cents: number
  text: string
  isCalibrated: boolean
  isEstimated: boolean
} {
  const cents = getEffectiveCnyCents(record)
  const calibrated = isFxCalibrated(record)
  const estimated = record.currency.toUpperCase() !== 'CNY' && !calibrated && Boolean(record.cnyEstimated)
  return {
    cents,
    text: `${estimated ? '≈' : ''}${formatCny(cents)}`,
    isCalibrated: calibrated,
    isEstimated: estimated
  }
}

function diffDaysInclusive(startKey: string, endKey: string): number {
  const s = parseDateKey(startKey)
  const e = parseDateKey(endKey)
  if (!s || !e) return 1
  const sm = Date.UTC(s.year, s.month - 1, s.day)
  const em = Date.UTC(e.year, e.month - 1, e.day)
  return Math.max(1, Math.floor((em - sm) / 86_400_000) + 1)
}

function buildDonutModel(inPeriod: ReadonlyArray<ExpenseRecord>, radius = DEFAULT_DONUT_RADIUS): ExpenseDonutModel {
  const circumference = 2 * Math.PI * radius
  const agg = new Map<string, { netCents: number; count: number }>()
  for (const r of inPeriod) {
    const cat = resolveCategoryName(r)
    const prev = agg.get(cat) ?? { netCents: 0, count: 0 }
    prev.netCents += getEffectiveCnyCents(r)
    prev.count += 1
    agg.set(cat, prev)
  }
  // 仅取净消费 > 0 的类目绘制弧段，避免全额退货负值导致 SVG 破图
  const positives = [...agg.entries()]
    .filter(([, v]) => v.netCents > 0)
    .sort((a, b) => b[1].netCents - a[1].netCents || a[0].localeCompare(b[0], 'zh-Hans-CN'))

  const totalPositiveCents = positives.reduce((acc, [, v]) => acc + v.netCents, 0)
  if (positives.length === 0 || totalPositiveCents <= 0) {
    return { totalPositiveCents: 0, radius, circumference, slices: [] }
  }

  const gap = positives.length > 1 ? SLICE_GAP_PX : 0
  let cursor = 0
  const slices: ExpenseDonutSlice[] = positives.map(([category, v]) => {
    const rawLen = (v.netCents / totalPositiveCents) * circumference
    const dashLength = positives.length > 1 ? Math.max(1.2, rawLen - gap) : circumference
    const dashOffset = -cursor
    cursor += rawLen
    return {
      category,
      color: resolveCategoryColor(category),
      netCents: v.netCents,
      count: v.count,
      sharePercent: Math.round((v.netCents / totalPositiveCents) * 1000) / 10,
      dashLength,
      dashOffset
    }
  })

  return { totalPositiveCents, radius, circumference, slices }
}

/** 计算指定周期的 KPI 摘要、趋势柱图、环比与分类环形图模型。 */
export function buildExpenseSummary(
  records: ReadonlyArray<ExpenseRecord>,
  mode: ExpensePeriodMode,
  anchorDate: string,
  todayKey: string = getTodayDateKey()
): ExpensePeriodSummary {
  const range = getPeriodRange(mode, anchorDate)
  const inPeriod = records.filter((r) => r.date >= range.start && r.date <= range.end)

  let netTotalCents = 0
  let grossSpendCents = 0
  let refundTotalCents = 0
  let spendCount = 0
  let refundCount = 0
  for (const r of inPeriod) {
    const effective = getEffectiveCnyCents(r)
    netTotalCents += effective
    if (effective < 0) {
      refundTotalCents += effective
      refundCount += 1
    } else {
      grossSpendCents += effective
      spendCount += 1
    }
  }

  let divisorDays = range.days
  if (mode === 'week' && todayKey >= range.start && todayKey <= range.end) {
    divisorDays = Math.min(range.days, diffDaysInclusive(range.start, todayKey))
  } else if (mode === 'month' && todayKey >= range.start && todayKey <= range.end) {
    divisorDays = Math.min(range.days, diffDaysInclusive(range.start, todayKey))
  }
  const dailyAvgCents = divisorDays > 0 ? Math.round(netTotalCents / divisorDays) : 0

  let prevPeriodNetCents: number | null = null
  let deltaPercent: number | null = null
  if (mode !== 'day') {
    const prevAnchor = stepAnchorDate(mode, anchorDate, -1)
    const prevRange = getPeriodRange(mode, prevAnchor)
    let prevSum = 0
    for (const r of records) {
      if (r.date >= prevRange.start && r.date <= prevRange.end) {
        prevSum += getEffectiveCnyCents(r)
      }
    }
    prevPeriodNetCents = prevSum
    if (prevSum > 0) {
      deltaPercent = Math.round(((netTotalCents - prevSum) / prevSum) * 1000) / 10
    }
  }

  // 构建趋势柱图日期序列
  const dailyMap = new Map<string, { netCents: number; grossCents: number; count: number }>()
  for (const r of records) {
    const effective = getEffectiveCnyCents(r)
    const prev = dailyMap.get(r.date) ?? { netCents: 0, grossCents: 0, count: 0 }
    prev.netCents += effective
    if (effective > 0) prev.grossCents += effective
    prev.count += 1
    dailyMap.set(r.date, prev)
  }

  const barDates: Array<{ date: string; shortLabel: string; tickLabel: string }> = []
  if (mode === 'day') {
    for (let i = 6; i >= 0; i -= 1) {
      const dk = addDays(anchorDate, -i)
      const p = parseDateKey(dk)
      const lbl = p ? `${p.month}/${p.day}` : dk
      barDates.push({ date: dk, shortLabel: lbl, tickLabel: lbl })
    }
  } else if (mode === 'week') {
    for (let i = 0; i < 7; i += 1) {
      const dk = addDays(range.start, i)
      const p = parseDateKey(dk)
      const short = p ? `${p.month}/${p.day}` : dk
      barDates.push({ date: dk, shortLabel: short, tickLabel: WEEKDAY_SHORT[i] })
    }
  } else {
    const parsed = parseDateKey(range.start)
    for (let d = 1; d <= range.days; d += 1) {
      const dk = parsed ? formatDateKey(parsed.year, parsed.month, d) : range.start
      const isTick = d === 1 || d === 8 || d === 15 || d === 22 || d === range.days
      barDates.push({
        date: dk,
        shortLabel: parsed ? `${parsed.month}/${d}` : String(d),
        tickLabel: isTick ? String(d) : ''
      })
    }
  }

  const maxBarCents = barDates.reduce((max, b) => {
    const val = Math.max(0, dailyMap.get(b.date)?.netCents ?? 0)
    return Math.max(max, val)
  }, 0)

  const bars: ExpenseTrendBar[] = barDates.map((b) => {
    const agg = dailyMap.get(b.date) ?? { netCents: 0, grossCents: 0, count: 0 }
    const positiveNet = Math.max(0, agg.netCents)
    const heightRatio =
      maxBarCents > 0 && positiveNet > 0 ? Math.max(0.06, positiveNet / maxBarCents) : 0
    return {
      date: b.date,
      shortLabel: b.shortLabel,
      tickLabel: b.tickLabel,
      netCents: agg.netCents,
      grossCents: agg.grossCents,
      count: agg.count,
      heightRatio,
      isActive: mode === 'day' ? b.date === anchorDate : false
    }
  })

  return {
    mode,
    range,
    periodLabel: formatPeriodLabel(mode, anchorDate),
    netTotalCents,
    grossSpendCents,
    refundTotalCents,
    txCount: inPeriod.length,
    spendCount,
    refundCount,
    dailyAvgCents,
    prevPeriodNetCents,
    deltaPercent,
    maxBarCents,
    bars,
    donut: buildDonutModel(inPeriod)
  }
}

/** 生成按日期倒序分组的明细列表，支持分类与单日联动筛选。 */
export function buildExpenseDayGroups(
  records: ReadonlyArray<ExpenseRecord>,
  mode: ExpensePeriodMode,
  anchorDate: string,
  filterCategory: string | null = null,
  filterDate: string | null = null
): ExpenseDayGroup[] {
  const range = getPeriodRange(mode, anchorDate)
  const filtered = records.filter((r) => {
    if (r.date < range.start || r.date > range.end) return false
    if (filterDate && r.date !== filterDate) return false
    if (filterCategory && resolveCategoryName(r) !== filterCategory) return false
    return true
  })

  const map = new Map<string, ExpenseRecord[]>()
  for (const r of filtered) {
    const bucket = map.get(r.date)
    if (bucket) bucket.push(r)
    else map.set(r.date, [r])
  }

  return [...map.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, list]) => {
      const items = [...list].sort(
        (a, b) => b.time.localeCompare(a.time) || b.id.localeCompare(a.id)
      )
      const netCents = items.reduce((acc, item) => acc + getEffectiveCnyCents(item), 0)
      return {
        date,
        dateLabel: formatDayGroupLabel(date),
        netCents,
        count: items.length,
        items
      }
    })
}

export function formatCny(cents: number): string {
  const neg = cents < 0
  const abs = Math.abs(cents)
  const yuan = Math.floor(abs / 100)
  const fen = String(abs % 100).padStart(2, '0')
  const withComma = yuan.toLocaleString('en-US')
  return `${neg ? '-' : ''}¥${withComma}.${fen}`
}

export function formatCnyCompact(cents: number): string {
  const neg = cents < 0
  const absYuan = Math.abs(cents) / 100
  if (absYuan >= 10000) {
    return `${neg ? '-' : ''}¥${(absYuan / 10000).toFixed(1)}万`
  }
  if (absYuan >= 1000) {
    return `${neg ? '-' : ''}¥${Math.round(absYuan)}`
  }
  return `${neg ? '-' : ''}¥${absYuan.toFixed(absYuan % 1 === 0 ? 0 : 1)}`
}

export function formatOriginalCurrency(cents: number, currency: string): string {
  const neg = cents < 0
  const abs = Math.abs(cents)
  const val = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
  const upper = currency.toUpperCase()
  if (upper === 'USD') return `${neg ? '-' : ''}$${val}`
  if (upper === 'EUR') return `${neg ? '-' : ''}€${val}`
  if (upper === 'GBP') return `${neg ? '-' : ''}£${val}`
  if (upper === 'JPY') return `${neg ? '-' : ''}JP¥${Math.round(abs / 100)}`
  return `${neg ? '-' : ''}${upper} ${val}`
}

export function formatDeltaLabel(deltaPercent: number | null): string | null {
  if (deltaPercent === null || !Number.isFinite(deltaPercent)) return null
  if (Math.abs(deltaPercent) < 0.05) return '持平'
  const arrow = deltaPercent > 0 ? '↑' : '↓'
  return `${arrow}${Math.abs(deltaPercent).toFixed(1)}%`
}

const MAX_MONEY_CENTS = 1_000_000_000

/** 使用整数运算将金额元字符串转为分，规避浮点精度偏差。 */
export function parseYuanToCents(raw: string): number | null {
  const cleaned = raw.trim().replace(/,/g, '')
  if (!cleaned) return null
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(cleaned)
  if (!m) return null
  const neg = m[1] === '-'
  const yuan = Number(m[2])
  const fracStr = m[3] ?? ''
  const fen = fracStr.length === 0 ? 0 : fracStr.length === 1 ? Number(fracStr) * 10 : Number(fracStr)
  if (!Number.isSafeInteger(yuan) || !Number.isSafeInteger(fen)) return null
  const abs = yuan * 100 + fen
  if (!Number.isSafeInteger(abs) || abs > MAX_MONEY_CENTS) return null
  return neg ? -abs : abs
}

/** 计算月度预算进度模型（<85% 正常，85%–100% 琥珀预警，>100% 超支红线）。 */
export function computeBudgetProgress(
  spentCents: number,
  budgetCents: number | null
): BudgetProgressModel | null {
  if (budgetCents === null || !Number.isFinite(budgetCents) || budgetCents <= 0) return null
  const safeSpent = Math.max(0, Math.round(spentCents))
  const safeBudget = Math.round(budgetCents)
  const ratio = safeSpent / safeBudget
  const percent = Math.round(ratio * 1000) / 10
  const status: BudgetProgressModel['status'] =
    ratio > 1 ? 'over' : ratio >= 0.85 ? 'warning' : 'normal'
  return {
    spentCents: safeSpent,
    budgetCents: safeBudget,
    ratio,
    fillPercent: Math.min(100, Math.max(0, ratio * 100)),
    percent,
    status,
    overCents: Math.max(0, safeSpent - safeBudget),
    remainingCents: Math.max(0, safeBudget - safeSpent)
  }
}

/** 校验月度预算输入（空串代表清空预算）。 */
export function validateBudgetInput(
  raw: string
): { ok: true; cents: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, cents: null }
  const cents = parseYuanToCents(trimmed)
  if (cents === null || cents <= 0 || cents > MAX_MONEY_CENTS) {
    return { ok: false, error: '请输入有效预算金额（0.01–10,000,000 元）' }
  }
  return { ok: true, cents }
}

/** 校验手动补记或编辑表单输入。 */
export function validateManualExpenseInput(draft: ManualExpenseDraft):
  | {
      ok: true
      value: {
        date: string
        time: string | null
        merchant: string
        amountCents: number
        currency: string
        channel: string
        category: string | null
        note: string | null
      }
    }
  | { ok: false; error: string } {
  const date = draft.date.trim()
  if (!parseDateKey(date)) {
    return { ok: false, error: '请选择有效的公历日期（YYYY-MM-DD）' }
  }
  let time: string | null = null
  const rawTime = draft.time?.trim() ?? ''
  if (rawTime) {
    const tm = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(rawTime)
    if (!tm) return { ok: false, error: '时间格式须为 HH:MM 或 HH:MM:SS' }
    const hh = Number(tm[1])
    const mm = Number(tm[2])
    const ss = Number(tm[3] ?? '0')
    if (hh > 23 || mm > 59 || ss > 59) {
      return { ok: false, error: '时间超出有效范围' }
    }
    time = `${tm[1]}:${tm[2]}:${tm[3] ?? '00'}`
  }
  const merchant = draft.merchant.trim()
  if (!merchant) {
    return { ok: false, error: '请输入商户或消费项目' }
  }
  if (merchant.length > 120) {
    return { ok: false, error: '商户名称最多 120 字' }
  }
  const amountCents = parseYuanToCents(draft.amountYuan)
  if (amountCents === null || amountCents === 0) {
    return { ok: false, error: '请输入非零有效金额（支持两位小数，负数表示退款）' }
  }
  const currency = (draft.currency.trim() || 'CNY').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) {
    return { ok: false, error: '币种须为 3 位大写字母代码' }
  }
  const channel = draft.channel.trim() || '其他'
  if (channel.length > 24) {
    return { ok: false, error: '渠道名称过长' }
  }
  const noteTrimmed = draft.note.trim()
  if (noteTrimmed.length > 200) {
    return { ok: false, error: '备注最多 200 字' }
  }
  const category = draft.category?.trim() ? draft.category.trim() : null
  return {
    ok: true,
    value: {
      date,
      time,
      merchant,
      amountCents,
      currency,
      channel,
      category,
      note: noteTrimmed || null
    }
  }
}

/** 校验外币实际入账人民币校准输入（空串代表恢复自动估算）。 */
export function validateFxCalibrationInput(
  raw: string,
  isRefund = false
): { ok: true; cents: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, cents: null }
  const parsed = parseYuanToCents(trimmed)
  if (parsed === null || parsed === 0) {
    return { ok: false, error: '请输入有效的人民币入账金额（留空恢复估算）' }
  }
  return { ok: true, cents: isRefund ? -Math.abs(parsed) : Math.abs(parsed) }
}

/** 统计订阅清单摘要（活跃项与固定月支出自动排除已忽略项）。 */
export function computeSubscriptionStats(items: ReadonlyArray<SubscriptionItem>): {
  activeCount: number
  confirmedCount: number
  candidateCount: number
  dismissedCount: number
  monthlyTotalCents: number
} {
  let activeCount = 0
  let confirmedCount = 0
  let candidateCount = 0
  let dismissedCount = 0
  let monthlyTotalCents = 0
  for (const item of items) {
    if (item.status === 'dismissed') {
      dismissedCount += 1
      continue
    }
    activeCount += 1
    monthlyTotalCents += Math.max(0, Math.round(item.monthlyCnyCents))
    if (item.status === 'confirmed') confirmedCount += 1
    else candidateCount += 1
  }
  return { activeCount, confirmedCount, candidateCount, dismissedCount, monthlyTotalCents }
}

/** 周期枚举转简洁中文标签。 */
export function formatSubscriptionCadence(cadence: string): string {
  switch (cadence) {
    case 'weekly':
      return '每周'
    case 'biweekly':
      return '双周'
    case 'monthly':
      return '每月'
    case 'quarterly':
      return '每季'
    case 'yearly':
      return '每年'
    default:
      return '定期'
  }
}

export interface SubscriptionChargeLink {
  date: string
  recordId?: string
  amountCents?: number
  currency?: string
}

/**
 * 解析订阅关联的真实消费记录与日期列表（从新到旧排序，最多保留去重后的最近 8 笔）：
 * - 优先通过 `matchedRecordIds` 关联 `records` 获取准确日期、金额与记录 ID；
 * - 兼容未重扫的旧订阅数据，回退读取 `matchedDates` 或 `lastChargeDate`。
 */
export function resolveSubscriptionCharges(
  item: SubscriptionItem,
  records: ReadonlyArray<ExpenseRecord>
): SubscriptionChargeLink[] {
  const byId = new Map<string, ExpenseRecord>()
  for (const r of records) {
    byId.set(r.id, r)
  }

  const resolved: SubscriptionChargeLink[] = []
  const seenKeys = new Set<string>()
  for (const recId of item.matchedRecordIds ?? []) {
    const rec = byId.get(recId)
    if (!rec || !rec.date) continue
    if (seenKeys.has(rec.id)) continue
    seenKeys.add(rec.id)
    resolved.push({
      date: rec.date,
      recordId: rec.id,
      amountCents: rec.amountCents,
      currency: rec.currency
    })
  }

  if (resolved.length > 0) {
    resolved.sort((a, b) => {
      const cmp = b.date.localeCompare(a.date)
      if (cmp !== 0) return cmp
      const ta = a.recordId ? byId.get(a.recordId)?.time ?? '' : ''
      const tb = b.recordId ? byId.get(b.recordId)?.time ?? '' : ''
      return tb.localeCompare(ta)
    })
    return resolved.slice(0, 8)
  }

  const fallbackDates =
    item.matchedDates && item.matchedDates.length > 0
      ? item.matchedDates
      : item.lastChargeDate
        ? [item.lastChargeDate]
        : []
  const seenDates = new Set<string>()
  const out: SubscriptionChargeLink[] = []
  for (const d of fallbackDates) {
    const clean = d.trim()
    if (!clean || seenDates.has(clean)) continue
    seenDates.add(clean)
    out.push({ date: clean })
  }
  out.sort((a, b) => b.date.localeCompare(a.date))
  return out.slice(0, 8)
}
