/**
 * 消费页图表区随明细滚动伸缩的双阈值滞回 + 过渡防抖锁纯逻辑。
 *
 * 设计目的：
 * - 明细向下滚动（`scrollTop > 28px` 且明细存在足够溢出 `>= 40px`）时平滑收起图表区；
 * - 明细回到顶部附近（`scrollTop <= 8px`）或筛选后无明显滚动时平滑展开还原；
 * - 滞回死区 `(8, 28]` + `260ms` 过渡锁，杜绝临界点反复闪跳抽搐。
 */

export const EXPENSE_CHART_COLLAPSE_SCROLL_TOP = 28
export const EXPENSE_CHART_EXPAND_SCROLL_TOP = 8
export const EXPENSE_CHART_MIN_OVERFLOW_PX = 40
export const EXPENSE_CHART_TRANSITION_LOCK_MS = 260
export const EXPENSE_CHART_REDUCED_LOCK_MS = 80

export interface ExpenseChartCollapseInput {
  collapsed: boolean
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  nowMs: number
  lockUntilMs: number
  reducedMotion?: boolean
}

export interface ExpenseChartCollapseOutput {
  collapsed: boolean
  lockUntilMs: number
  changed: boolean
}

export function stepExpenseChartCollapse(
  input: ExpenseChartCollapseInput
): ExpenseChartCollapseOutput {
  const {
    collapsed,
    scrollTop,
    scrollHeight,
    clientHeight,
    nowMs,
    lockUntilMs,
    reducedMotion = false
  } = input

  if (nowMs < lockUntilMs) {
    return { collapsed, lockUntilMs, changed: false }
  }

  const safeScrollTop = Math.max(0, Number.isFinite(scrollTop) ? scrollTop : 0)
  const overflow = Math.max(0, scrollHeight - clientHeight)
  const lockDuration = reducedMotion
    ? EXPENSE_CHART_REDUCED_LOCK_MS
    : EXPENSE_CHART_TRANSITION_LOCK_MS

  if (!collapsed) {
    if (
      overflow >= EXPENSE_CHART_MIN_OVERFLOW_PX &&
      safeScrollTop > EXPENSE_CHART_COLLAPSE_SCROLL_TOP
    ) {
      return {
        collapsed: true,
        lockUntilMs: nowMs + lockDuration,
        changed: true
      }
    }
    return { collapsed: false, lockUntilMs, changed: false }
  }

  if (safeScrollTop <= EXPENSE_CHART_EXPAND_SCROLL_TOP || overflow <= 4) {
    return {
      collapsed: false,
      lockUntilMs: nowMs + lockDuration,
      changed: true
    }
  }

  return { collapsed: true, lockUntilMs, changed: false }
}
