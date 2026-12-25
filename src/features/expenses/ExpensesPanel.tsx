/**
 * 灵动岛「消费」账单分类面板：
 * - 秒开读取本地缓存（expenses.json），仅在面板打开且超过 30 分钟未同步时静默拉取 QQ 邮箱招行明细；
 * - 固定高度 + 顶部吸顶控制栏 + 单一滚动区（零双滚动条、零 Toast 遮挡灵动岛）；
 * - 原生 SVG 双视图交互图表（分类占比环形图 + 消费趋势柱状图），支持悬停与点击联动筛选；
 * - 行内点击分类标签即可快速改类目并自动锁定（AI 后续不覆盖）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Icon from '@/components/Icon'
import { GlassLens } from '@/components/liquid-glass'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { useReducedMotion } from '@/store'
import {
  buildExpenseDayGroups,
  buildExpenseSummary,
  formatCny,
  formatCnyCompact,
  formatDeltaLabel,
  formatOriginalCurrency,
  getTodayDateKey,
  resolveCategoryColor,
  resolveCategoryName,
  resolveDefaultAnchor,
  stepAnchorDate
} from './expenseAnalytics'
import {
  EXPENSE_CATEGORIES,
  UNCATEGORIZED_LABEL,
  type ExpenseClassifyResult,
  type ExpensePeriodMode,
  type ExpenseRecord,
  type ExpenseSnapshot,
  type ExpenseSyncResult
} from './types'
import './expenses.css'

export interface ExpensesPanelProps {
  active?: boolean
}

const MODE_TABS: ReadonlyArray<readonly [ExpensePeriodMode, string]> = [
  ['day', '日'],
  ['week', '周'],
  ['month', '月']
]

const AUTO_SYNC_COOLDOWN_MS = 30 * 60 * 1000

const EMPTY_SNAPSHOT: ExpenseSnapshot = {
  records: [],
  meta: {
    lastSyncMs: 0,
    scannedFolders: [],
    matchedEmailCount: 0,
    lastAddedCount: 0,
    totalRecordCount: 0,
    uncategorizedCount: 0,
    windowNote: '',
    lastError: null
  },
  categories: [...EXPENSE_CATEGORIES],
  llmConfigured: false,
  llmModel: '',
  mailAccountMasked: null
}

function formatCompactDateTag(dateKey: string): string {
  const parts = dateKey.split('-')
  if (parts.length !== 3) return dateKey
  return `${Number(parts[1])}/${Number(parts[2])}`
}

export default function ExpensesPanel({ active = true }: ExpensesPanelProps) {
  const motionReduced = useReducedMotion()
  const [snapshot, setSnapshot] = useState<ExpenseSnapshot>(EMPTY_SNAPSHOT)
  const [loaded, setLoaded] = useState(false)
  const [mode, setMode] = useState<ExpensePeriodMode>('month')
  const [anchorDate, setAnchorDate] = useState<string>(() => getTodayDateKey())
  const anchorInitializedRef = useRef(false)
  const [filterCategory, setFilterCategory] = useState<string | null>(null)
  const [filterDate, setFilterDate] = useState<string | null>(null)
  const [hoveredCat, setHoveredCat] = useState<string | null>(null)
  const [hoveredBarDate, setHoveredBarDate] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [classifying, setClassifying] = useState(false)
  const [editingRowId, setEditingRowId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null)
  const modeSegRef = useRef<HTMLDivElement | null>(null)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoSyncedRef = useRef(false)

  const todayKey = useMemo(() => getTodayDateKey(), [])
  const categories = snapshot.categories.length > 0 ? snapshot.categories : [...EXPENSE_CATEGORIES]

  const showFeedback = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setFeedback({ text, tone })
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => {
      setFeedback(null)
    }, 4200)
  }, [])

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current)
    }
  }, [])

  const applySnapshot = useCallback((next: ExpenseSnapshot) => {
    setSnapshot(next)
    setLoaded(true)
    if (!anchorInitializedRef.current && next.records.length > 0) {
      anchorInitializedRef.current = true
      setAnchorDate(resolveDefaultAnchor(next.records))
    }
  }, [])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | null = null

    void invokeHost<ExpenseSnapshot>('expense_get_snapshot')
      .then((snap) => {
        if (alive && snap) applySnapshot(snap)
      })
      .catch(() => {
        if (alive) setLoaded(true)
      })

    void listenHost<ExpenseSnapshot>('expenses-changed', (snap) => {
      if (alive && snap) applySnapshot(snap)
    }).then((fn) => {
      unlisten = fn
    })

    return () => {
      alive = false
      unlisten?.()
    }
  }, [applySnapshot])

  const handleSync = useCallback(
    async (silent = false) => {
      if (syncing) return
      setSyncing(true)
      try {
        const res = await invokeHost<ExpenseSyncResult>('expense_sync_mail', {
          autoClassify: false,
          forceRescan: false
        })
        if (res?.snapshot) applySnapshot(res.snapshot)
        if (!silent) {
          showFeedback(
            res.addedRecords > 0
              ? `同步完成 +${res.addedRecords} 笔`
              : `已是最新（${res.matchedEmails} 封）`,
            'ok'
          )
        }
      } catch (err) {
        if (!silent) showFeedback(String(err || '同步失败'), 'err')
      } finally {
        setSyncing(false)
      }
    },
    [applySnapshot, showFeedback, syncing]
  )

  // 低功耗按需同步：仅在展开激活且距上次同步超 30 分钟时静默拉取一次，无后台轮询
  useEffect(() => {
    if (!active || !loaded || autoSyncedRef.current || syncing) return
    const lastSync = snapshot.meta.lastSyncMs || 0
    if (Date.now() - lastSync > AUTO_SYNC_COOLDOWN_MS && snapshot.mailAccountMasked) {
      autoSyncedRef.current = true
      void handleSync(true)
    }
  }, [active, loaded, syncing, snapshot.meta.lastSyncMs, snapshot.mailAccountMasked, handleSync])

  const handleClassify = useCallback(async () => {
    if (classifying) return
    setClassifying(true)
    try {
      const res = await invokeHost<ExpenseClassifyResult>('expense_classify_ai', {
        reclassifyUnlocked: false
      })
      if (res?.snapshot) applySnapshot(res.snapshot)
      if (res.error) {
        showFeedback(res.error, 'err')
      } else if (res.classifiedCount > 0) {
        showFeedback(`已分类 ${res.classifiedCount} 笔`, 'ok')
      } else {
        showFeedback('无待分类记录', 'ok')
      }
    } catch (err) {
      showFeedback(String(err || '分类失败'), 'err')
    } finally {
      setClassifying(false)
    }
  }, [applySnapshot, classifying, showFeedback])

  const handleUpdateCategory = useCallback(
    async (record: ExpenseRecord, nextCategory: string | null) => {
      setEditingRowId(null)
      try {
        const nextSnap = await invokeHost<ExpenseSnapshot>('expense_update_category', {
          id: record.id,
          category: nextCategory
        })
        if (nextSnap) applySnapshot(nextSnap)
      } catch (err) {
        showFeedback(String(err || '更新分类失败'), 'err')
      }
    },
    [applySnapshot, showFeedback]
  )

  const handleDeleteRecord = useCallback(
    async (record: ExpenseRecord) => {
      setEditingRowId(null)
      try {
        const nextSnap = await invokeHost<ExpenseSnapshot>('expense_delete_record', {
          id: record.id
        })
        if (nextSnap) applySnapshot(nextSnap)
        showFeedback('已移除该条记录', 'ok')
      } catch (err) {
        showFeedback(String(err || '删除失败'), 'err')
      }
    },
    [applySnapshot, showFeedback]
  )

  // 点击弹层外关闭行内分类菜单
  useEffect(() => {
    if (!editingRowId) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('.expenses-cat-popover') || target?.closest('.expenses-cat-trigger')) {
        return
      }
      setEditingRowId(null)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setEditingRowId(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [editingRowId])

  const summary = useMemo(
    () => buildExpenseSummary(snapshot.records, mode, anchorDate, todayKey),
    [snapshot.records, mode, anchorDate, todayKey]
  )

  const dayGroups = useMemo(
    () => buildExpenseDayGroups(snapshot.records, mode, anchorDate, filterCategory, filterDate),
    [snapshot.records, mode, anchorDate, filterCategory, filterDate]
  )

  const deltaLabel = useMemo(() => formatDeltaLabel(summary.deltaPercent), [summary.deltaPercent])

  const activeSlice = useMemo(() => {
    const key = hoveredCat ?? filterCategory
    if (!key) return null
    return summary.donut.slices.find((s) => s.category === key) ?? null
  }, [hoveredCat, filterCategory, summary.donut.slices])

  const hoveredBar = useMemo(() => {
    if (!hoveredBarDate) return null
    return summary.bars.find((b) => b.date === hoveredBarDate) ?? null
  }, [hoveredBarDate, summary.bars])

  const toggleCategoryFilter = (cat: string) => {
    setFilterCategory((prev) => (prev === cat ? null : cat))
  }

  const onBarClick = (dateKey: string) => {
    if (mode === 'day') {
      setAnchorDate(dateKey)
      setFilterDate(null)
      return
    }
    setFilterDate((prev) => (prev === dateKey ? null : dateKey))
  }

  const onSwitchMode = (nextMode: ExpensePeriodMode) => {
    setMode(nextMode)
    setFilterDate(null)
    setHoveredBarDate(null)
    setEditingRowId(null)
  }

  const onJumpLatest = () => {
    setAnchorDate(resolveDefaultAnchor(snapshot.records, todayKey))
    setFilterDate(null)
    setFilterCategory(null)
  }

  const uncategorizedCount = snapshot.meta.uncategorizedCount

  return (
    <div className="expenses-panel relative flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden text-ink">
      {/* 1. 顶部吸顶控制栏：日/周/月分段 + 周期切换 + 同步/AI分类 */}
      <div className="lg-glass-card flex flex-none items-center justify-between gap-1.5 rounded-tile px-2 py-1.5">
        <div
          ref={modeSegRef}
          className="lg-glass-trough relative inline-flex flex-none items-center gap-0.5 rounded-[7px] p-0.5"
          role="tablist"
          aria-label="统计周期"
        >
          <GlassLens
            containerRef={modeSegRef}
            activeKey={mode}
            activeSelector=".expenses-mode-btn.is-active"
            radius="5px"
            disabled={motionReduced}
          />
          {MODE_TABS.map(([tab, label]) => {
            const selected = mode === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`expenses-mode-btn relative z-[1] h-[20px] rounded-[5px] px-2 text-[10.5px] transition-colors ${
                  selected
                    ? `is-active font-semibold text-ink${motionReduced ? ' lg-glass-selected' : ''}`
                    : 'font-medium text-ink-2 hover:text-ink'
                }`}
                onClick={() => onSwitchMode(tab)}
              >
                {label}
              </button>
            )
          })}
        </div>

        {/* 周期翻页 */}
        <div className="flex min-w-0 items-center gap-0.5">
          <button
            type="button"
            className="inline-flex h-[22px] w-[20px] flex-none items-center justify-center rounded-[6px] text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
            aria-label="上一周期"
            onClick={() => {
              setAnchorDate((prev) => stepAnchorDate(mode, prev, -1))
              setFilterDate(null)
            }}
          >
            <Icon name="back" size={12} stroke={1.9} />
          </button>
          <button
            type="button"
            className="max-w-[116px] truncate rounded-[6px] px-1.5 py-0.5 font-mono text-[11px] font-medium text-ink transition-colors hover:bg-[var(--hover)] tabular-nums"
            onClick={onJumpLatest}
          >
            {summary.periodLabel}
          </button>
          <button
            type="button"
            className="inline-flex h-[22px] w-[20px] flex-none items-center justify-center rounded-[6px] text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
            aria-label="下一周期"
            onClick={() => {
              setAnchorDate((prev) => stepAnchorDate(mode, prev, 1))
              setFilterDate(null)
            }}
          >
            <Icon name="chevron-right" size={12} stroke={1.9} />
          </button>
        </div>

        {/* 操作按钮组 */}
        <div className="flex flex-none items-center gap-1">
          <button
            type="button"
            disabled={syncing}
            className="lg-glass-chip inline-flex h-[22px] items-center gap-1 rounded-[7px] px-2 text-[10.5px] font-medium text-ink-2 transition-colors hover:text-ink disabled:opacity-50"
            onClick={() => void handleSync(false)}
          >
            <span className={syncing ? 'expenses-spin-icon inline-flex' : 'inline-flex'}>
              <Icon name="refresh" size={11} stroke={1.85} />
            </span>
            <span>{syncing ? '同步中' : '同步'}</span>
          </button>
          <button
            type="button"
            disabled={classifying}
            className="lg-glass-chip inline-flex h-[22px] items-center gap-1 rounded-[7px] px-2 text-[10.5px] font-medium text-ink transition-colors hover:bg-[var(--glass-chip-hover-bg)] disabled:opacity-50"
            onClick={() => void handleClassify()}
          >
            <Icon name="sparkles" size={11} stroke={1.85} />
            <span>{classifying ? '分类中' : 'AI分类'}</span>
            {!classifying && uncategorizedCount > 0 && (
              <span className="rounded-[4px] bg-[var(--accent-weak)] px-1 font-mono text-[9.5px] leading-[14px] text-ink tabular-nums">
                {uncategorizedCount}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* 2. KPI 摘要条 */}
      <div className="lg-glass-card flex flex-none items-center justify-between gap-2 rounded-tile px-2.5 py-1.5">
        <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
          <span className="font-mono text-[15px] font-semibold leading-none tracking-tight text-ink tabular-nums">
            {formatCny(summary.netTotalCents)}
          </span>
          {deltaLabel && (
            <span
              className={`rounded-[5px] px-1.5 py-0.5 font-mono text-[9.5px] font-medium leading-none tabular-nums ${
                summary.deltaPercent !== null && summary.deltaPercent > 0
                  ? 'bg-danger-weak text-[var(--danger-text,var(--danger))]'
                  : summary.deltaPercent !== null && summary.deltaPercent < 0
                    ? 'bg-success-weak text-success'
                    : 'bg-[var(--glass-chip-bg)] text-ink-2'
              }`}
            >
              {deltaLabel}
            </span>
          )}
          <span className="text-[10.5px] text-ink-2 tabular-nums">
            {summary.txCount} 笔
          </span>
          {mode !== 'day' && (
            <span className="font-mono text-[10px] text-ink-3 tabular-nums">
              日均 {formatCnyCompact(summary.dailyAvgCents)}
            </span>
          )}
        </div>

        <div className="flex min-w-0 items-center gap-1">
          {filterCategory && (
            <button
              type="button"
              className="inline-flex h-[18px] items-center gap-1 rounded-[5px] bg-[var(--glass-selected-bg)] px-1.5 text-[10px] font-medium text-ink"
              onClick={() => setFilterCategory(null)}
            >
              <span>{filterCategory}</span>
              <Icon name="close" size={9} stroke={2} />
            </button>
          )}
          {filterDate && (
            <button
              type="button"
              className="inline-flex h-[18px] items-center gap-1 rounded-[5px] bg-[var(--glass-selected-bg)] px-1.5 font-mono text-[10px] font-medium text-ink tabular-nums"
              onClick={() => setFilterDate(null)}
            >
              <span>{formatCompactDateTag(filterDate)}</span>
              <Icon name="close" size={9} stroke={2} />
            </button>
          )}
          {feedback && (
            <span
              className={`expenses-feedback inline-flex h-[18px] max-w-[176px] items-center truncate rounded-[5px] px-1.5 text-[10px] font-medium ${
                feedback.tone === 'err' ? 'is-err' : 'is-ok'
              }`}
            >
              {feedback.text}
            </span>
          )}
        </div>
      </div>

      {/* 3. 单滚动内容区：双视图 SVG 图表 + 每日明细分组 */}
      <div className="expenses-scroll-area flex flex-1 min-h-0 flex-col gap-1.5 overflow-y-auto scroll-y pr-0.5 pb-1">
        {/* 双视图原生 SVG 统计图表卡片 */}
        <div className="lg-glass-card flex h-[132px] flex-none items-stretch gap-2.5 rounded-tile p-2">
          {/* 左栏：分类占比环形图 + 紧凑联动图例 */}
          <div
            className="flex w-[224px] flex-none items-center gap-2 border-r border-line pr-2"
            onMouseLeave={() => setHoveredCat(null)}
          >
            <div className="relative flex h-[96px] w-[96px] flex-none items-center justify-center">
              <svg
                viewBox="0 0 112 112"
                className="h-[96px] w-[96px]"
                role="img"
                aria-label="消费分类占比环形图"
              >
                <g transform="rotate(-90 56 56)">
                  <circle
                    cx="56"
                    cy="56"
                    r={summary.donut.radius}
                    fill="none"
                    stroke="var(--chart-track, var(--glass-chip-bg))"
                    strokeWidth="11"
                  />
                  {summary.donut.slices.map((slice) => {
                    const isActive =
                      hoveredCat === slice.category ||
                      (hoveredCat === null && filterCategory === slice.category)
                    const hasFocus = hoveredCat !== null || filterCategory !== null
                    return (
                      <circle
                        key={slice.category}
                        cx="56"
                        cy="56"
                        r={summary.donut.radius}
                        fill="none"
                        stroke={slice.color}
                        strokeWidth={isActive ? 14 : 11}
                        strokeLinecap="butt"
                        strokeDasharray={`${slice.dashLength} ${summary.donut.circumference}`}
                        strokeDashoffset={slice.dashOffset}
                        className="expenses-donut-arc cursor-pointer"
                        style={{ opacity: hasFocus && !isActive ? 0.32 : 1 }}
                        onMouseEnter={() => setHoveredCat(slice.category)}
                        onClick={() => toggleCategoryFilter(slice.category)}
                      />
                    )
                  })}
                </g>
              </svg>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-2 text-center">
                {activeSlice ? (
                  <>
                    <span className="max-w-[66px] truncate text-[9.5px] leading-tight text-ink-2">
                      {activeSlice.category}
                    </span>
                    <span className="mt-0.5 font-mono text-[12px] font-semibold leading-tight text-ink tabular-nums">
                      {activeSlice.sharePercent.toFixed(0)}%
                    </span>
                    <span className="mt-0.5 font-mono text-[8.5px] leading-tight text-ink-3 tabular-nums">
                      {formatCnyCompact(activeSlice.netCents)}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-[9px] leading-tight text-ink-3">分类</span>
                    <span className="mt-0.5 font-mono text-[11.5px] font-semibold leading-tight text-ink tabular-nums">
                      {summary.donut.slices.length > 0
                        ? formatCnyCompact(summary.donut.totalPositiveCents)
                        : '—'}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-1 flex-col justify-center gap-0.5 overflow-hidden">
              {summary.donut.slices.length === 0 ? (
                <span className="text-[10px] text-ink-3">暂无正额消费</span>
              ) : (
                summary.donut.slices.slice(0, 5).map((slice) => {
                  const selected = filterCategory === slice.category
                  const dimmed =
                    (hoveredCat !== null && hoveredCat !== slice.category) ||
                    (hoveredCat === null && filterCategory !== null && !selected)
                  return (
                    <button
                      key={slice.category}
                      type="button"
                      className={`flex h-[20px] w-full items-center justify-between gap-1 rounded-[5px] px-1 text-left transition-colors ${
                        selected
                          ? 'bg-[var(--glass-selected-bg)] text-ink'
                          : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                      }`}
                      style={{ opacity: dimmed ? 0.5 : 1 }}
                      onMouseEnter={() => setHoveredCat(slice.category)}
                      onClick={() => toggleCategoryFilter(slice.category)}
                    >
                      <span className="flex min-w-0 items-center gap-1">
                        <span
                          className="h-1.5 w-1.5 flex-none rounded-full"
                          style={{ background: slice.color }}
                          aria-hidden="true"
                        />
                        <span className="truncate text-[10px] font-medium">{slice.category}</span>
                      </span>
                      <span className="flex-none font-mono text-[9.5px] text-ink-3 tabular-nums">
                        {slice.sharePercent.toFixed(0)}%
                      </span>
                    </button>
                  )
                })
              )}
            </div>
          </div>

          {/* 右栏：消费趋势柱状图 */}
          <div
            className="flex min-w-0 flex-1 flex-col justify-between"
            onMouseLeave={() => setHoveredBarDate(null)}
          >
            <div className="flex h-[16px] flex-none items-center justify-between gap-1 px-0.5">
              <span className="text-[10px] font-medium text-ink-2">
                {mode === 'day' ? '近 7 日' : mode === 'week' ? '本周每日' : '本月每日'}
              </span>
              <span className="truncate font-mono text-[9.5px] text-ink-3 tabular-nums">
                {hoveredBar
                  ? `${hoveredBar.shortLabel} · ${formatCny(hoveredBar.netCents)} · ${hoveredBar.count}笔`
                  : summary.maxBarCents > 0
                    ? `峰值 ${formatCnyCompact(summary.maxBarCents)}`
                    : ''}
              </span>
            </div>

            <div className="relative flex flex-1 min-h-0 items-end gap-[2px] pt-2 pb-0.5">
              {summary.dailyAvgCents > 0 && summary.maxBarCents > 0 && mode !== 'day' && (
                <div
                  className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[var(--chart-grid,var(--line-strong))]"
                  style={{
                    bottom: `${Math.min(
                      94,
                      Math.max(4, (summary.dailyAvgCents / summary.maxBarCents) * 100)
                    )}%`
                  }}
                  aria-hidden="true"
                />
              )}
              {summary.bars.map((bar) => {
                const isSelected = filterDate === bar.date || bar.isActive
                const isHovered = hoveredBarDate === bar.date
                const hPct = bar.heightRatio > 0 ? Math.round(bar.heightRatio * 100) : 0
                return (
                  <button
                    key={bar.date}
                    type="button"
                    aria-label={`${bar.shortLabel} ${formatCny(bar.netCents)}`}
                    className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end border-0 bg-transparent p-0"
                    onMouseEnter={() => setHoveredBarDate(bar.date)}
                    onClick={() => onBarClick(bar.date)}
                  >
                    <span
                      className="expenses-trend-bar w-full max-w-[16px] rounded-t-[3px]"
                      style={{
                        height: hPct > 0 ? `${hPct}%` : '2px',
                        background:
                          hPct <= 0
                            ? 'var(--chart-track, var(--glass-chip-bg))'
                            : isSelected || isHovered
                              ? 'var(--chart-bar, var(--accent))'
                              : 'var(--chart-bar-dim, color-mix(in srgb, var(--accent) 52%, transparent))',
                        opacity:
                          (filterDate !== null && !isSelected && !isHovered) ||
                          (hoveredBarDate !== null && !isHovered)
                            ? 0.42
                            : 1
                      }}
                    />
                  </button>
                )
              })}
            </div>

            <div className="flex h-[13px] flex-none items-center gap-[2px]">
              {summary.bars.map((bar) => (
                <span
                  key={`t-${bar.date}`}
                  className="min-w-0 flex-1 truncate text-center font-mono text-[8.5px] leading-none text-ink-3 tabular-nums"
                >
                  {bar.tickLabel}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* 每日消费明细分组列表 */}
        {dayGroups.length === 0 ? (
          <div className="lg-glass-card flex flex-1 min-h-[116px] flex-col items-center justify-center gap-2 rounded-tile px-3 py-4">
            <span className="text-xs text-ink-2">
              {!loaded
                ? '加载账单中…'
                : snapshot.records.length === 0
                  ? '暂无消费记录，点击右上角「同步」读取招行账单'
                  : '当前周期或筛选条件下无消费记录'}
            </span>
            {filterCategory || filterDate ? (
              <button
                type="button"
                className="lg-glass-chip rounded-[7px] px-2.5 py-1 text-[10.5px] text-ink"
                onClick={() => {
                  setFilterCategory(null)
                  setFilterDate(null)
                }}
              >
                清除筛选
              </button>
            ) : null}
          </div>
        ) : (
          <div className="flex flex-col gap-1.5">
            {dayGroups.map((group) => (
              <div key={group.date} className="lg-glass-card rounded-tile px-2 py-1">
                <div className="flex h-[22px] items-center justify-between gap-2 border-b border-line px-0.5 text-[10.5px]">
                  <div className="flex items-center gap-1.5">
                    <span className="font-medium text-ink">{group.dateLabel}</span>
                    <span className="text-[9.5px] text-ink-3 tabular-nums">{group.count}笔</span>
                  </div>
                  <span
                    className={`font-mono text-[10.5px] font-semibold tabular-nums ${
                      group.netCents < 0 ? 'text-success' : 'text-ink'
                    }`}
                  >
                    {formatCny(group.netCents)}
                  </span>
                </div>

                <div className="flex flex-col divide-y divide-[var(--line)]">
                  {group.items.map((item) => {
                    const catName = resolveCategoryName(item)
                    const isUncat = catName === UNCATEGORIZED_LABEL
                    const catColor = resolveCategoryColor(catName)
                    const isEditing = editingRowId === item.id
                    return (
                      <div
                        key={item.id}
                        className="group relative flex min-h-[30px] items-center justify-between gap-2 py-1 pl-0.5 pr-0.5 text-[11px]"
                      >
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <span className="w-[34px] flex-none font-mono text-[9.5px] text-ink-3 tabular-nums">
                            {item.time.slice(0, 5)}
                          </span>
                          <span className="min-w-0 flex-1 truncate font-medium text-ink">
                            {item.merchant}
                          </span>
                          {item.isRefund && (
                            <span className="flex-none rounded-[4px] bg-success-weak px-1 text-[9px] font-medium leading-[14px] text-success">
                              退
                            </span>
                          )}
                          <button
                            type="button"
                            className={`expenses-cat-trigger inline-flex h-[18px] flex-none items-center gap-1 rounded-[5px] border px-1.5 text-[9.5px] transition-colors ${
                              isUncat
                                ? 'border-transparent bg-[var(--glass-chip-bg)] text-ink-3 hover:text-ink'
                                : 'border-[var(--glass-chip-border)] bg-[var(--glass-chip-bg)] text-ink-2 hover:text-ink'
                            }`}
                            onClick={() => setEditingRowId(isEditing ? null : item.id)}
                          >
                            <span
                              className="h-1.5 w-1.5 flex-none rounded-full"
                              style={{ background: catColor }}
                              aria-hidden="true"
                            />
                            <span>{catName}</span>
                          </button>
                        </div>

                        <div className="flex flex-none items-center gap-1.5 whitespace-nowrap">
                          {item.currency !== 'CNY' && (
                            <span className="rounded-[4px] bg-[var(--glass-chip-bg)] px-1 font-mono text-[9px] leading-[14px] text-ink-3 tabular-nums">
                              {formatOriginalCurrency(item.amountCents, item.currency)}
                            </span>
                          )}
                          <span
                            className={`min-w-[58px] text-right font-mono text-[11px] font-semibold tabular-nums ${
                              item.cnyCents < 0 ? 'text-success' : 'text-ink'
                            }`}
                          >
                            {item.cnyEstimated ? '≈' : ''}
                            {formatCny(item.cnyCents)}
                          </span>
                          <button
                            type="button"
                            aria-label="删除此条记录"
                            className="inline-flex h-[18px] w-[18px] flex-none items-center justify-center rounded-[5px] text-ink-3 opacity-0 transition-opacity hover:bg-danger-weak hover:text-danger group-hover:opacity-100 focus-visible:opacity-100"
                            onClick={() => void handleDeleteRecord(item)}
                          >
                            <Icon name="trash" size={11} stroke={1.8} />
                          </button>
                        </div>

                        {/* 就地紧凑分类选择气泡 */}
                        {isEditing && (
                          <div className="expenses-cat-popover absolute right-6 top-[calc(100%-2px)] z-[40] grid w-[228px] grid-cols-3 gap-1 rounded-[10px] p-1.5">
                            {categories.map((cat) => {
                              const activeCat = item.category === cat
                              return (
                                <button
                                  key={cat}
                                  type="button"
                                  className={`flex h-[22px] items-center justify-center gap-1 rounded-[6px] px-1 text-[10px] transition-colors ${
                                    activeCat
                                      ? 'bg-[var(--glass-selected-bg)] font-semibold text-ink'
                                      : 'bg-[var(--glass-chip-bg)] text-ink-2 hover:bg-[var(--glass-chip-hover-bg)] hover:text-ink'
                                  }`}
                                  onClick={() => void handleUpdateCategory(item, cat)}
                                >
                                  <span
                                    className="h-1.5 w-1.5 flex-none rounded-full"
                                    style={{ background: resolveCategoryColor(cat) }}
                                    aria-hidden="true"
                                  />
                                  <span className="truncate">{cat}</span>
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
