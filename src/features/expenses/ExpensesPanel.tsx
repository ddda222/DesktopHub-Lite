/**
 * 灵动岛「消费」面板（素净排版）：
 * - 页头 44px：日/周/月/订阅页签 + 补记 + 本页 ···（AI 分类 / 同步 / 扫描订阅 / 预算 / 导出）；
 * - 抬头一行：总额 + 环比 + 笔数/日均 · 右侧「‹ 周期 ›」；月视图下方一条 1px 预算细线；
 * - 图表区（环图 + 图例 + 日柱图，96px）在滚动容器外，随明细下滚收起：布局瞬切 + 列表 transform 补间（FLIP），只动 transform / opacity；
 * - 流水：按日小分组标题 + QuietRow 紧凑行（首字母徽标 / 商户 / 分类·时间 / 常驻金额），行分批挂载；
 *   悬停在金额左侧露出「分类」+ 行 ···；点击、Enter、空格打开右侧预览侧板（详情字段、外币就地校准、改分类、两步删除），补记/编辑表单也在侧板里；
 * - 秒开读本地缓存（expenses.json），面板打开且超过 30 分钟未同步时静默拉取招行明细。
 */
import {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import { resolveDirectionalNavDir, type DirectionalNavDir } from '@/lib/directionalDeepList'
import Icon from '@/components/Icon'
import { IslandPopover } from '@/components/IslandPopover'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { ScrollGroupBubble } from '@/components/ScrollGroupBubble'
import SlidingTabs from '@/components/SlidingTabs'
import { UiButton } from '@/components/UiButton'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import { QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import {
  QuietRow,
  QuietRowButton,
  QuietRowSub,
  QuietRowTitle,
  QuietSectionLabel
} from '@/components/quiet/QuietRow'
import type { QuietMenuItem } from '@/components/quiet/types'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
import {
  RbContextMeterRing,
  RbCounter,
  RbDailyBarRibbon,
  RbGradualBlur,
  RbSpecularButton,
  RbStatusMark,
  RbThoughtLine
} from '@/components/rb'
import { useReducedMotion } from '@/store'
import {
  expenseAddManual,
  expenseCalibrateFx,
  expenseClassifyAi,
  expenseDeleteManual,
  expenseDeleteRecord,
  expenseExportCsv,
  expenseGetSnapshot,
  expenseScanSubscriptions,
  expenseSetMonthlyBudget,
  expenseSetSubscriptionStatus,
  expenseSyncMail,
  expenseUpdateCategory,
  expenseUpdateManual,
  onExpensesChanged
} from '@/lib/desktop/desktop'
import ExpenseBudgetBar from './ExpenseBudgetBar'
import ExpenseManualForm, { type ExpenseManualFormValues } from './ExpenseManualForm'
import ExpenseRecordPreview, { ExpenseMono } from './ExpenseRecordPreview'
import ExpenseSubscriptionsView, {
  ExpenseSubscriptionPreview,
  ExpenseSubscriptionsSummary,
  formatShortChargeDate,
  listActiveSubscriptions
} from './ExpenseSubscriptionsView'
import {
  addDays,
  buildExpenseDayGroups,
  buildExpenseSummary,
  computeSubscriptionStats,
  formatCny,
  formatCnyCompact,
  formatDeltaLabel,
  formatEffectiveCnyDisplay,
  formatOriginalCurrency,
  getTodayDateKey,
  resolveCategoryColor,
  resolveCategoryName,
  resolveDefaultAnchor,
  resolveSubscriptionCharges,
  stepAnchorDate,
  validateFxCalibrationInput
} from './expenseAnalytics'
import {
  getCachedExpenseSnapshot,
  getCachedExpenseSnapshotAgeMs,
  isSameCachedExpenseSnapshot,
  setCachedExpenseSnapshot
} from './expenseCache'
import {
  EXPENSE_CHART_COLLAPSE_SCROLL_TOP,
  EXPENSE_CHART_EXPAND_SCROLL_TOP,
  stepExpenseChartCollapse
} from './expenseChartCollapse'
import {
  EXPENSE_CATEGORIES,
  UNCATEGORIZED_LABEL,
  type ExpensePeriodMode,
  type ExpenseRecord,
  type ExpenseSnapshot,
  type ExpenseViewMode,
  type SubscriptionStatus
} from './types'
import '@/components/quiet/quiet-calm.css'
import './expenses.css'

export interface ExpensesPanelProps {
  active?: boolean
}

const VIEW_TABS: ReadonlyArray<readonly [ExpenseViewMode, string]> = [
  ['day', '日'],
  ['week', '周'],
  ['month', '月'],
  ['subscriptions', '订阅']
]
const EXPENSE_VIEW_ORDER = ['day', 'week', 'month', 'subscriptions'] as const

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
  mailAccountMasked: null,
  monthlyBudgetCents: null,
  subscriptions: {
    lastScannedAtMs: 0,
    items: []
  }
}

type SheetMode = 'item' | 'manual'

function formatCompactDateTag(dateKey: string): string {
  const parts = dateKey.split('-')
  if (parts.length !== 3) return dateKey
  return `${Number(parts[1])}/${Number(parts[2])}`
}

interface ExpenseChartStageProps {
  summary: ReturnType<typeof buildExpenseSummary>
  periodMode: ExpensePeriodMode
  anchorDate: string
  filterCategory: string | null
  filterDate: string | null
  onToggleCategoryFilter: (cat: string) => void
  onSelectBar: (dateKey: string) => void
  /** 首次读取完成前只画占位，不下「暂无」的结论 */
  loaded: boolean
}

/** 独立缓存的消费图表区（环图 + 图例 + 日柱图）：悬停分类仅局部重渲染图表自身，列表滚动/折图/选中变更零波及。 */
const ExpenseChartStage = memo(function ExpenseChartStage({
  summary,
  periodMode,
  anchorDate,
  filterCategory,
  filterDate,
  onToggleCategoryFilter,
  onSelectBar,
  loaded
}: ExpenseChartStageProps) {
  const [hoveredCat, setHoveredCat] = useState<string | null>(null)
  const entranceKey = `${periodMode}:${anchorDate}`

  return (
    <div data-fx-row="item" className="expenses-chart-stage flex flex-none items-stretch gap-3">
      {/* 左：48 段放射刻度分类环图 + 联动图例 */}
      <div
        data-dhl-part="expenses-donut"
        className="expenses-donut flex flex-none items-center gap-2"
        onMouseLeave={() => setHoveredCat(null)}
      >
        <RbContextMeterRing
          slices={summary.donut.slices}
          totalCents={summary.donut.totalPositiveCents}
          hoveredCategory={hoveredCat}
          selectedCategory={filterCategory}
          entranceKey={entranceKey}
          size={80}
          ariaLabel="消费分类占比环形图"
          onHoverCategory={setHoveredCat}
          onSelectCategory={onToggleCategoryFilter}
        />

        <div className="flex min-w-0 flex-1 flex-col justify-center overflow-hidden">
          {!loaded ? (
            <span className="expenses-legend-skeleton" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
          ) : summary.donut.slices.length === 0 ? (
            <span className="expenses-legend-empty">暂无正额消费</span>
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
                  className="expenses-legend-item"
                  data-selected={selected ? 'true' : undefined}
                  data-dimmed={dimmed ? 'true' : undefined}
                  aria-pressed={selected}
                  onMouseEnter={() => setHoveredCat(slice.category)}
                  onFocus={() => setHoveredCat(slice.category)}
                  onBlur={() => setHoveredCat(null)}
                  onClick={() => onToggleCategoryFilter(slice.category)}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      className="expenses-dot"
                      style={{ background: slice.color }}
                      aria-hidden="true"
                    />
                    <span className="truncate">{slice.category}</span>
                  </span>
                  <span className="expenses-legend-share tabular-nums">
                    {slice.sharePercent.toFixed(0)}%
                  </span>
                </button>
              )
            })
          )}
        </div>
      </div>

      {/* 右：每日消费柱图（X 轴绝对定位零截断） */}
      <RbDailyBarRibbon
        dataPart="expenses-bars"
        title={
          periodMode === 'day'
            ? '近 7 日'
            : periodMode === 'week'
              ? '本周每日'
              : '本月每日'
        }
        bars={summary.bars}
        maxBarCents={summary.maxBarCents}
        dailyAvgCents={summary.dailyAvgCents}
        showAvgLine={periodMode !== 'day'}
        selectedDate={filterDate}
        entranceKey={entranceKey}
        formatFullCny={formatCny}
        formatCompactCny={formatCnyCompact}
        onSelectBar={onSelectBar}
      />
    </div>
  )
})

interface ExpenseRecordRowProps {
  item: ExpenseRecord
  flatIndex: number
  selected: boolean
  compact: boolean
  previewOpen: boolean
  kbdFocus: boolean
  highlighted: boolean
  deleting: boolean
  categoryMenuOpen: boolean
  onActivateRecord: (id: string) => void
  onOpenCategoryPicker: (record: ExpenseRecord, anchor: HTMLElement | null) => void
  onOpenFxEditor: (record: ExpenseRecord) => void
  onOpenEditManual: (record: ExpenseRecord) => void
  onDeleteRecord: (record: ExpenseRecord) => void
}

/** 单条消费流水行：memo 隔离图表折展、滚动条拖拽与兄弟行选中变化，避免整表重渲染。 */
const ExpenseRecordRow = memo(function ExpenseRecordRow({
  item,
  flatIndex,
  selected,
  compact,
  previewOpen,
  kbdFocus,
  highlighted,
  deleting,
  categoryMenuOpen,
  onActivateRecord,
  onOpenCategoryPicker,
  onOpenFxEditor,
  onOpenEditManual,
  onDeleteRecord
}: ExpenseRecordRowProps) {
  const catName = resolveCategoryName(item)
  const isUncat = catName === UNCATEGORIZED_LABEL
  const isFx = item.currency.toUpperCase() !== 'CNY'
  const cnyDisplay = formatEffectiveCnyDisplay(item)
  const subText = useMemo(() => {
    const parts = [
      item.time.slice(0, 5),
      isFx ? formatOriginalCurrency(item.amountCents, item.currency) : null,
      item.source === 'manual' ? item.channel || '手动' : null,
      item.note || null
    ].filter(Boolean)
    return parts.length > 0 ? ` · ${parts.join(' · ')}` : ''
  }, [item.time, isFx, item.amountCents, item.currency, item.source, item.channel, item.note])

  const menuItems = useMemo<QuietMenuItem[]>(() => {
    const isManual = item.source === 'manual'
    const items: QuietMenuItem[] = [
      { type: 'action', id: 'view', icon: 'eye', label: '查看详情', onSelect: () => onActivateRecord(item.id) },
      {
        type: 'action',
        id: 'category',
        icon: 'edit',
        label: '修改分类',
        onSelect: () => onOpenCategoryPicker(item, document.activeElement as HTMLElement | null)
      }
    ]
    if (isFx) {
      items.push({ type: 'action', id: 'fx', icon: 'wallet', label: '校准入账人民币', onSelect: () => onOpenFxEditor(item) })
    }
    if (isManual) {
      items.push({ type: 'action', id: 'edit', icon: 'edit', label: '编辑补记', onSelect: () => onOpenEditManual(item) })
    }
    items.push(
      { type: 'separator', id: 'sep-delete' },
      {
        type: 'action',
        id: 'delete',
        icon: 'trash',
        danger: true,
        label: isManual ? '删除此条补记' : '删除此条记录',
        confirmLabel: '再点一次删除',
        onSelect: () => onDeleteRecord(item)
      }
    )
    return items
  }, [item, isFx, onActivateRecord, onOpenCategoryPicker, onOpenFxEditor, onOpenEditManual, onDeleteRecord])

  const handleActivate = useCallback(() => onActivateRecord(item.id), [onActivateRecord, item.id])

  return (
    <QuietRow
      index={flatIndex}
      size="dense"
      selected={selected}
      compact={compact}
      previewOpen={previewOpen}
      className={[
        kbdFocus ? 'is-kbd-focus' : '',
        highlighted ? 'expense-row-jump-highlight' : '',
        deleting ? 'dhl-row-deleting' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      ariaLabel={`${item.merchant} ${cnyDisplay.text}`}
      dataAttrs={{
        'data-fx-row': 'item',
        'data-expense-record-id': item.id,
        'data-delete-id': item.id,
        'data-expense-category': catName
      }}
      lead={<ExpenseMono merchant={item.merchant} category={catName} />}
      main={
        <>
          <QuietRowTitle
            trailing={
              item.isRefund ? (
                <span className="expenses-row-tag" data-tone="success">
                  退
                </span>
              ) : undefined
            }
          >
            {item.merchant}
          </QuietRowTitle>
          <QuietRowSub>
            {isUncat ? <span className="expenses-sub-warn">{catName}</span> : catName}
            {subText}
          </QuietRowSub>
        </>
      }
      actionsPinned={categoryMenuOpen}
      fixedTrail={
        <span
          className="expenses-row-amount tabular-nums"
          data-tone={cnyDisplay.cents < 0 ? 'refund' : undefined}
        >
          {cnyDisplay.text}
        </span>
      }
      actions={
        <QuietRowButton
          className="calm-primary"
          aria-label={`修改分类：${catName}`}
          aria-expanded={categoryMenuOpen}
          onClick={(e) => {
            e.stopPropagation()
            onOpenCategoryPicker(item, e.currentTarget)
          }}
        >
          分类
        </QuietRowButton>
      }
      menuSlot={<QuietMoreMenu variant="row" ariaLabel="更多记录操作" title="更多" items={menuItems} />}
      onActivate={handleActivate}
    />
  )
})

export default function ExpensesPanel({ active = true }: ExpensesPanelProps) {
  const initialCachedSnapshot = useRef<ExpenseSnapshot | null | undefined>(undefined)
  if (initialCachedSnapshot.current === undefined) {
    initialCachedSnapshot.current = getCachedExpenseSnapshot()
  }
  const initialSnap = initialCachedSnapshot.current
  const [snapshot, setSnapshot] = useState<ExpenseSnapshot>(() => initialSnap ?? EMPTY_SNAPSHOT)
  const [loaded, setLoaded] = useState(() => initialSnap !== null)
  const [viewMode, setViewMode] = useState<ExpenseViewMode>('month')
  const [anchorDate, setAnchorDate] = useState<string>(() => getTodayDateKey())
  const [filterCategory, setFilterCategory] = useState<string | null>(null)
  const [filterDate, setFilterDate] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [classifying, setClassifying] = useState(false)
  const showSyncSpinner = useDelayedLoading(syncing)
  const [expenseRailDragging, setExpenseRailDragging] = useState(false)
  const [savingBudget, setSavingBudget] = useState(false)
  const [budgetEditing, setBudgetEditing] = useState(false)
  const [savingManual, setSavingManual] = useState(false)
  const [scanningSubs, setScanningSubs] = useState(false)
  const [busySubId, setBusySubId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [editingManualRecord, setEditingManualRecord] = useState<ExpenseRecord | null>(null)
  const [editingRowRecord, setEditingRowRecord] = useState<ExpenseRecord | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [fxEditingId, setFxEditingId] = useState<string | null>(null)
  const [fxDraft, setFxDraft] = useState('')
  const [fxError, setFxError] = useState<string | null>(null)
  const [savingFx, setSavingFx] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [summaryCopiedId, setSummaryCopiedId] = useState<string | null>(null)
  const [jumpTarget, setJumpTarget] = useState<{ date: string; recordId?: string } | null>(null)
  const [highlightedRecordId, setHighlightedRecordId] = useState<string | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null)

  /* 选中 / 预览侧板 */
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [previewOpen, setPreviewOpenState] = useState(false)
  const [sheetMode, setSheetMode] = useState<SheetMode>('item')
  const [kbdNav, setKbdNav] = useState(false)

  const catAnchorRef = useRef<HTMLElement | null>(null)
  const catFieldAnchorRef = useRef<HTMLSpanElement | null>(null)
  const fxInputRef = useRef<HTMLInputElement | null>(null)
  const manualFormRef = useRef<HTMLFormElement | null>(null)
  const prevConfirmDeleteRef = useRef<string | null>(null)
  const prevFxEditingRef = useRef<string | null>(null)
  const viewBodyRef = useRef<HTMLDivElement | null>(null)
  const listStageRef = useRef<HTMLDivElement | null>(null)
  const listRegionRef = useRef<HTMLDivElement | null>(null)
  const expensesScrollRef = useRef<HTMLDivElement | null>(null)
  const chartCollapsedRef = useRef(false)
  const chartLockUntilRef = useRef(0)
  const chartMotionSkipRef = useRef(false)
  const chartReconcileTimerRef = useRef<number | null>(null)
  const chartScrollRafRef = useRef<number>(0)
  const chartScrollMetricsRef = useRef<{ scrollH: number; clientH: number; dirty: boolean }>({
    scrollH: 0,
    clientH: 0,
    dirty: true
  })
  const previewShownRef = useRef(false)
  const [chartCollapsed, setChartCollapsed] = useState(false)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoSyncedRef = useRef(false)
  const reducedMotion = useReducedMotion()
  const [periodTurn, setPeriodTurn] = useState<{ seq: number; dir: DirectionalNavDir }>({
    seq: 0,
    dir: 1
  })
  const [filterTurn, setFilterTurn] = useState<{ seq: number; dir: DirectionalNavDir }>({
    seq: 0,
    dir: 1
  })
  const viewDir = useDirectionalTabDir(viewMode, EXPENSE_VIEW_ORDER)
  const viewMotion = useListDirectionalSignal(viewMode, viewDir, periodTurn.seq, periodTurn.dir)

  useDirectionalStagger(viewBodyRef, {
    activeKey: viewMotion.activeKey,
    dir: viewMotion.dir,
    reducedMotion,
    replayWhenReady: true
  })
  useDirectionalStagger(listStageRef, {
    activeKey: filterTurn.seq,
    dir: filterTurn.dir,
    reducedMotion,
    enabled: viewMode !== 'subscriptions',
    replayWhenReady: true
  })

  const todayKey = useMemo(() => getTodayDateKey(), [])
  const yesterdayKey = useMemo(() => addDays(todayKey, -1), [todayKey])
  const periodMode: ExpensePeriodMode = viewMode === 'subscriptions' ? 'month' : viewMode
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
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    }
  }, [])

  /** 关闭预览侧板并收起其中的就地编辑（校准 / 补记表单 / 删除确认）。 */
  const closePreview = useCallback(() => {
    setPreviewOpenState(false)
    setSheetMode('item')
    setEditingManualRecord(null)
    setFxEditingId(null)
    setFxError(null)
    setFormError(null)
    setConfirmDeleteId(null)
  }, [])

  const openItemPreview = useCallback(
    (id: string) => {
      if (id !== selectedKey) {
        setFxEditingId(null)
        setFxError(null)
        setConfirmDeleteId(null)
      }
      setSelectedKey(id)
      setSheetMode('item')
      setEditingManualRecord(null)
      setFormError(null)
      setPreviewOpenState(true)
    },
    [selectedKey]
  )

  const handleJumpToSubscriptionCharge = useCallback(
    (date: string, recordId?: string) => {
      closePreview()
      setFilterCategory(null)
      setFilterDate(null)
      setEditingRowRecord(null)
      setConfirmDeleteId(null)
      // 先选中目标行，分批挂载会保证它出现在 DOM 里
      setSelectedKey(recordId ?? null)
      setAnchorDate(date)
      setViewMode('day')
      setJumpTarget({ date, recordId })
    },
    [closePreview]
  )

  useEffect(() => {
    if (!jumpTarget || viewMode !== 'day' || anchorDate !== jumpTarget.date) return
    let cancelled = false
    const frame = requestAnimationFrame(() => {
      if (cancelled) return
      const targetId = jumpTarget.recordId
      const selector = targetId
        ? `[data-expense-record-id="${targetId}"]`
        : `.expenses-day-group [data-expense-record-id]`
      const el = document.querySelector<HTMLElement>(selector)
      if (el) {
        el.scrollIntoView({
          behavior: reducedMotion ? 'auto' : 'smooth',
          block: 'center'
        })
        const resolvedId = el.dataset.expenseRecordId ?? targetId ?? null
        if (resolvedId) {
          setSelectedKey(resolvedId)
          setHighlightedRecordId(resolvedId)
          if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
          highlightTimerRef.current = setTimeout(() => {
            setHighlightedRecordId((prev) => (prev === resolvedId ? null : prev))
          }, 2200)
        }
      }
      setJumpTarget(null)
    })
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [jumpTarget, viewMode, anchorDate, reducedMotion])

  useEffect(() => {
    if (!fxEditingId) return
    fxInputRef.current?.focus({ preventScroll: true })
    fxInputRef.current?.select()
  }, [fxEditingId])

  const applySnapshot = useCallback((next: ExpenseSnapshot) => {
    if (isSameCachedExpenseSnapshot(next)) {
      setLoaded((prev) => (prev ? prev : true))
      return
    }
    const normalized = setCachedExpenseSnapshot(next)
    startTransition(() => {
      setSnapshot(normalized)
      setLoaded(true)
    })
  }, [])

  useEffect(() => {
    let alive = true
    let unlisten: (() => void) | null = null

    const hasFreshCache =
      getCachedExpenseSnapshot() !== null && getCachedExpenseSnapshotAgeMs() < 8000
    if (!hasFreshCache) {
      void expenseGetSnapshot()
        .then((snap) => {
          if (alive && snap) applySnapshot(snap)
        })
        .catch(() => {
          if (alive) setLoaded(true)
        })
    }

    void onExpensesChanged((snap) => {
      if (alive && snap) applySnapshot(snap)
    }).then((fn) => {
      if (!alive) {
        fn()
        return
      }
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
        const res = await expenseSyncMail({ autoClassify: false, forceRescan: false })
        if (res?.snapshot) applySnapshot(res.snapshot)
        if (!silent) {
          const calibrated = res.calibratedFxCount ?? 0
          const fxNote = calibrated > 0 ? ` · 校准 ${calibrated} 笔` : ''
          showFeedback(
            res.addedRecords > 0
              ? `同步 +${res.addedRecords} 笔${fxNote}`
              : calibrated > 0
                ? `已校准 ${calibrated} 笔外币`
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
      const res = await expenseClassifyAi(false)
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
      setEditingRowRecord(null)
      try {
        const nextSnap = await expenseUpdateCategory(record.id, nextCategory)
        if (nextSnap) applySnapshot(nextSnap)
      } catch (err) {
        showFeedback(String(err || '更新分类失败'), 'err')
      }
    },
    [applySnapshot, showFeedback]
  )

  const expenseElasticDelete = useElasticDelete(
    listStageRef,
    '[data-expense-record-id]',
    reducedMotion,
    `${periodMode}|${anchorDate}|${filterCategory ?? ''}|${filterDate ?? ''}|${snapshot.records.length}`
  )

  const handleDeleteRecord = useCallback(
    async (record: ExpenseRecord) => {
      setConfirmDeleteId(null)
      setEditingRowRecord(null)
      // 触发删除的控件随行 / 侧板一起消失，先把焦点交给列表，键盘可继续操作
      expensesScrollRef.current?.focus({ preventScroll: true })
      if (selectedKey === record.id) {
        closePreview()
        setSelectedKey(null)
      }
      try {
        await expenseElasticDelete.runElasticDelete(record.id, async () => {
          try {
            const nextSnap =
              record.source === 'manual'
                ? await expenseDeleteManual(record.id)
                : await expenseDeleteRecord(record.id)
            if (nextSnap) applySnapshot(nextSnap)
            showFeedback('已移除记录', 'ok')
          } catch (err) {
            showFeedback(String(err || '删除失败'), 'err')
            throw err
          }
        })
      } catch {
        // 错误已在面板内提示；弹性删除据此回弹，这里只吞掉拒绝
      }
    },
    [applySnapshot, showFeedback, expenseElasticDelete, selectedKey, closePreview]
  )

  const handleSaveBudget = useCallback(
    async (cents: number | null) => {
      setSavingBudget(true)
      try {
        const nextSnap = await expenseSetMonthlyBudget(cents)
        if (nextSnap) applySnapshot(nextSnap)
        showFeedback(cents === null ? '已清空月预算' : '月预算已保存', 'ok')
      } catch (err) {
        showFeedback(String(err || '保存预算失败'), 'err')
      } finally {
        setSavingBudget(false)
      }
    },
    [applySnapshot, showFeedback]
  )

  const handleSubmitManual = useCallback(
    async (values: ExpenseManualFormValues, editingId: string | null) => {
      setSavingManual(true)
      try {
        const payload = {
          date: values.date,
          time: values.time,
          merchant: values.merchant,
          amountCents: values.amountCents,
          currency: values.currency,
          channel: values.channel,
          category: values.category,
          note: values.note
        }
        const nextSnap = editingId
          ? await expenseUpdateManual(editingId, payload)
          : await expenseAddManual(payload)
        if (nextSnap) applySnapshot(nextSnap)
        closePreview()
        setAnchorDate(values.date)
        setFilterDate(null)
        if (viewMode === 'subscriptions') setViewMode('month')
        showFeedback(editingId ? '已更新补记' : '已补记 1 笔', 'ok')
      } catch (err) {
        setFormError(String(err || '保存补记失败'))
      } finally {
        setSavingManual(false)
      }
    },
    [applySnapshot, showFeedback, viewMode, closePreview]
  )

  const handleScanSubscriptions = useCallback(async () => {
    if (scanningSubs) return
    setScanningSubs(true)
    try {
      const res = await expenseScanSubscriptions()
      if (res?.snapshot) applySnapshot(res.snapshot)
      if (res.fallbackNote) {
        showFeedback(`发现 ${res.activeCount} 项（本地规则）`, 'ok')
      } else {
        showFeedback(
          res.usedAi ? `AI 复核完成：${res.activeCount} 项` : `发现 ${res.activeCount} 项订阅`,
          'ok'
        )
      }
    } catch (err) {
      showFeedback(String(err || '订阅扫描失败'), 'err')
    } finally {
      setScanningSubs(false)
    }
  }, [applySnapshot, scanningSubs, showFeedback])

  const handleSetSubStatus = useCallback(
    async (id: string, status: SubscriptionStatus) => {
      setBusySubId(id)
      try {
        const nextSnap = await expenseSetSubscriptionStatus(id, status)
        if (nextSnap) applySnapshot(nextSnap)
      } catch (err) {
        showFeedback(String(err || '更新订阅状态失败'), 'err')
      } finally {
        setBusySubId(null)
      }
    },
    [applySnapshot, showFeedback]
  )

  const handleExportCsv = useCallback(
    async (scope: 'range' | 'all', dateFrom?: string, dateTo?: string) => {
      if (exporting) return
      setExporting(true)
      try {
        const res = await expenseExportCsv({
          scope,
          dateFrom: scope === 'range' ? dateFrom : null,
          dateTo: scope === 'range' ? dateTo : null,
          useDialog: true
        })
        if (!res.cancelled) {
          showFeedback(`已导出 ${res.rowCount} 笔`, 'ok')
        }
      } catch (err) {
        showFeedback(String(err || '导出 CSV 失败'), 'err')
      } finally {
        setExporting(false)
      }
    },
    [exporting, showFeedback]
  )

  /** 打开外币校准：先打开该记录的预览，再把「入账」字段切成输入框。 */
  const openFxEditor = useCallback(
    (record: ExpenseRecord) => {
      setEditingRowRecord(null)
      setConfirmDeleteId(null)
      openItemPreview(record.id)
      const existingCents = record.settledCnyCents
      setFxDraft(
        typeof existingCents === 'number' && Number.isFinite(existingCents)
          ? (Math.abs(existingCents) / 100).toFixed(2)
          : ''
      )
      setFxError(null)
      setFxEditingId(record.id)
    },
    [openItemPreview]
  )

  const handleSubmitFx = async (e: FormEvent, record: ExpenseRecord) => {
    e.preventDefault()
    if (savingFx) return
    const check = validateFxCalibrationInput(fxDraft, record.isRefund || record.amountCents < 0)
    if (!check.ok) {
      setFxError(check.error)
      return
    }
    setSavingFx(true)
    setFxError(null)
    try {
      const nextSnap = await expenseCalibrateFx(record.id, check.cents)
      if (nextSnap) applySnapshot(nextSnap)
      setFxEditingId(null)
      showFeedback(check.cents === null ? '已恢复自动估算' : '已校准入账金额', 'ok')
    } catch (err) {
      setFxError(String(err || '校准失败'))
    } finally {
      setSavingFx(false)
    }
  }

  const handleResetFx = async (record: ExpenseRecord) => {
    setSavingFx(true)
    setFxError(null)
    try {
      const nextSnap = await expenseCalibrateFx(record.id, null)
      if (nextSnap) applySnapshot(nextSnap)
      setFxEditingId(null)
      showFeedback('已恢复自动估算', 'ok')
    } catch (err) {
      setFxError(String(err || '恢复估算失败'))
    } finally {
      setSavingFx(false)
    }
  }

  const handleCopySummary = (record: ExpenseRecord) => {
    const text = record.rawSummary
    if (!text) return
    const done = () => {
      setSummaryCopiedId(record.id)
      if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => setSummaryCopiedId(null), 1600)
    }
    const writer = typeof navigator !== 'undefined' ? navigator.clipboard?.writeText(text) : undefined
    if (!writer) {
      showFeedback('复制失败', 'err')
      return
    }
    writer.then(done).catch(() => showFeedback('复制失败', 'err'))
  }

  const summary = useMemo(
    () => buildExpenseSummary(snapshot.records, periodMode, anchorDate, todayKey),
    [snapshot.records, periodMode, anchorDate, todayKey]
  )

  const dayGroups = useMemo(
    () =>
      buildExpenseDayGroups(
        snapshot.records,
        periodMode,
        anchorDate,
        filterCategory,
        filterDate
      ),
    [snapshot.records, periodMode, anchorDate, filterCategory, filterDate]
  )

  const viewRecordIds = useMemo(() => dayGroups.flatMap((g) => g.items.map((item) => item.id)), [dayGroups])
  const viewRecordIndexMap = useMemo(() => {
    const map = new Map<string, number>()
    for (let i = 0; i < viewRecordIds.length; i += 1) map.set(viewRecordIds[i], i)
    return map
  }, [viewRecordIds])
  const rowLimit = useProgressiveRows(expensesScrollRef, {
    count: viewMode === 'subscriptions' ? 0 : viewRecordIds.length,
    activeIndex: selectedKey ? (viewRecordIndexMap.get(selectedKey) ?? -1) : -1,
    resetKey: `${periodMode}|${anchorDate}|${filterCategory ?? ''}|${filterDate ?? ''}`
  })
  // 按行数截断分组；分组标题的笔数与小计仍是整天的
  const visibleDayGroups = useMemo(() => {
    let room = rowLimit
    const out: typeof dayGroups = []
    for (const group of dayGroups) {
      if (room <= 0) break
      out.push(group.items.length > room ? { ...group, items: group.items.slice(0, room) } : group)
      room -= group.items.length
    }
    return out
  }, [dayGroups, rowLimit])

  useEffect(() => {
    chartScrollMetricsRef.current.dirty = true
  }, [visibleDayGroups, viewMode, chartCollapsed])

  useEffect(() => {
    const el = expensesScrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1]
      const m = chartScrollMetricsRef.current
      if (entry) m.clientH = Math.round(entry.contentRect.height)
      m.dirty = true
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [viewMode])

  useEffect(() => {
    return () => {
      if (chartScrollRafRef.current) {
        cancelAnimationFrame(chartScrollRafRef.current)
        chartScrollRafRef.current = 0
      }
      if (chartReconcileTimerRef.current !== null) {
        window.clearTimeout(chartReconcileTimerRef.current)
        chartReconcileTimerRef.current = null
      }
    }
  }, [])

  const resetChartCollapse = useCallback(() => {
    // 预览打开时图表本就隐藏，归零不会改变可见态，不能留下跳过标记给之后关闭预览时误用
    if (chartCollapsedRef.current && !previewShownRef.current) chartMotionSkipRef.current = true
    chartCollapsedRef.current = false
    chartLockUntilRef.current = 0
    if (chartScrollRafRef.current) {
      cancelAnimationFrame(chartScrollRafRef.current)
      chartScrollRafRef.current = 0
    }
    if (chartReconcileTimerRef.current !== null) {
      window.clearTimeout(chartReconcileTimerRef.current)
      chartReconcileTimerRef.current = null
    }
    setChartCollapsed((prev) => (prev ? false : prev))
    if (expensesScrollRef.current) {
      expensesScrollRef.current.scrollTop = 0
    }
  }, [])

  useEffect(() => {
    resetChartCollapse()
  }, [viewMode, anchorDate, filterCategory, filterDate, resetChartCollapse])

  const evaluateChartCollapse = useCallback(() => {
    const el = expensesScrollRef.current
    if (!el || viewMode === 'subscriptions') return
    const nowMs = performance.now()
    if (nowMs < chartLockUntilRef.current) return
    const scrollTop = el.scrollTop
    // 仅在可能越过双阈值时才读取 scrollHeight/clientHeight 并计算折叠状态
    if (!chartCollapsedRef.current && scrollTop <= EXPENSE_CHART_COLLAPSE_SCROLL_TOP) return
    if (chartCollapsedRef.current && scrollTop > EXPENSE_CHART_EXPAND_SCROLL_TOP) return
    const m = chartScrollMetricsRef.current
    if (m.dirty || m.clientH <= 0) {
      m.scrollH = el.scrollHeight
      m.clientH = el.clientHeight
      m.dirty = false
    }
    const next = stepExpenseChartCollapse({
      collapsed: chartCollapsedRef.current,
      scrollTop,
      scrollHeight: m.scrollH,
      clientHeight: m.clientH,
      nowMs,
      lockUntilMs: chartLockUntilRef.current,
      reducedMotion
    })
    chartLockUntilRef.current = next.lockUntilMs
    if (next.changed) {
      chartCollapsedRef.current = next.collapsed
      m.dirty = true
      setChartCollapsed(next.collapsed)
    }
  }, [reducedMotion, viewMode])

  const queueChartReconcile = useCallback(() => {
    if (chartReconcileTimerRef.current !== null) return
    const delayMs = Math.max(1, Math.ceil(chartLockUntilRef.current - performance.now()) + 1)
    chartReconcileTimerRef.current = window.setTimeout(() => {
      chartReconcileTimerRef.current = null
      evaluateChartCollapse()
    }, delayMs)
  }, [evaluateChartCollapse])

  // 将滚动折图判定合并到每帧一次 rAF，消除 React 合成 onScroll 同步读取 scrollTop 触发的强制回流
  const handleExpenseScroll = useCallback(() => {
    if (viewMode === 'subscriptions') return
    if (performance.now() < chartLockUntilRef.current) {
      // 快速回顶可能发生在过渡锁内，锁到期后按最终 scrollTop 复核一次。
      queueChartReconcile()
      return
    }
    if (chartScrollRafRef.current) return
    chartScrollRafRef.current = requestAnimationFrame(() => {
      chartScrollRafRef.current = 0
      if (performance.now() < chartLockUntilRef.current) {
        queueChartReconcile()
        return
      }
      evaluateChartCollapse()
    })
  }, [evaluateChartCollapse, queueChartReconcile, viewMode])

  const subStats = useMemo(
    () => computeSubscriptionStats(snapshot.subscriptions.items),
    [snapshot.subscriptions.items]
  )
  const activeSubs = useMemo(
    () => listActiveSubscriptions(snapshot.subscriptions.items),
    [snapshot.subscriptions.items]
  )

  const deltaLabel = useMemo(() => formatDeltaLabel(summary.deltaPercent), [summary.deltaPercent])

  /* ---------------- 选中 / 键盘导航 / 预览对象 ---------------- */

  const navIds = useMemo(
    () =>
      viewMode === 'subscriptions' ? activeSubs.map((s) => s.id) : viewRecordIds,
    [viewMode, activeSubs, viewRecordIds]
  )
  const navIndexMap = useMemo(() => {
    if (viewMode !== 'subscriptions') return viewRecordIndexMap
    const map = new Map<string, number>()
    for (let i = 0; i < navIds.length; i += 1) map.set(navIds[i], i)
    return map
  }, [viewMode, viewRecordIndexMap, navIds])
  const selectedIndex = selectedKey ? (navIndexMap.get(selectedKey) ?? -1) : -1

  const recordById = useMemo(() => {
    const map = new Map<string, ExpenseRecord>()
    for (const r of snapshot.records) map.set(r.id, r)
    return map
  }, [snapshot.records])

  const previewRecord =
    viewMode !== 'subscriptions' && selectedKey ? recordById.get(selectedKey) ?? null : null
  const previewSub =
    viewMode === 'subscriptions' && selectedKey
      ? activeSubs.find((s) => s.id === selectedKey) ?? null
      : null
  const manualSheetOpen = previewOpen && sheetMode === 'manual'
  const previewShown =
    previewOpen && (sheetMode === 'manual' || previewRecord !== null || previewSub !== null)
  previewShownRef.current = previewShown

  // 预览覆盖列表时只在预览内部没有可消费的滚动空间后转发到外层。
  useEffect(() => {
    const root = listRegionRef.current
    if (!root) return
    const onWheel = (event: WheelEvent) => {
      if (!previewShownRef.current || event.defaultPrevented) return
      const target = event.target
      if (!(target instanceof Element)) return
      const preview = target.closest<HTMLElement>('[data-dhl-part="expenses-preview"]')
      if (!preview) return
      const toPixels = (node: HTMLElement) => {
        if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
          const lineHeight = Number.parseFloat(getComputedStyle(node).lineHeight)
          return event.deltaY * (Number.isFinite(lineHeight) ? lineHeight : 16)
        }
        if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) return event.deltaY * node.clientHeight
        return event.deltaY
      }
      const delta = event.deltaY === 0 ? 0 : toPixels(preview)
      if (delta === 0) return
      let node: HTMLElement | null = target instanceof HTMLElement ? target : target.parentElement
      while (node && node !== preview) {
        const style = getComputedStyle(node)
        const scrollable =
          (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
          node.scrollHeight > node.clientHeight
        if (scrollable) {
          const before = node.scrollTop
          const maxTop = Math.max(0, node.scrollHeight - node.clientHeight)
          const available = delta > 0 ? maxTop - before : before
          if (available > 0.5) {
            // 让浏览器把当前 delta 交给最近的预览内滚动控件，避免手动滚动导致双倍位移。
            return
          }
        }
        node = node.parentElement
      }
      const outer = expensesScrollRef.current
      if (!outer) return
      const before = outer.scrollTop
      const maxTop = Math.max(0, outer.scrollHeight - outer.clientHeight)
      const available = delta > 0 ? maxTop - before : before
      if (available > 0.5) {
        outer.scrollTop = Math.max(0, Math.min(maxTop, before + delta))
      }
    }
    root.addEventListener('wheel', onWheel, { capture: true, passive: false })
    return () => root.removeEventListener('wheel', onWheel, true)
  }, [])

  // 预览对象已不在当前列表里（忽略了订阅、切周期 / 视图 / 筛选、后台删除）：收起预览，避免侧板与列表脱节
  useEffect(() => {
    if (!previewOpen || sheetMode !== 'item') return
    const stillListed =
      viewMode === 'subscriptions'
        ? previewSub !== null
        : previewRecord !== null && viewRecordIndexMap.has(previewRecord.id)
    if (!stillListed) closePreview()
  }, [previewOpen, sheetMode, viewMode, previewSub, previewRecord, viewRecordIndexMap, closePreview])

  const setPreviewOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        closePreview()
        return
      }
      if (navIds.length === 0) return
      const id = selectedKey && navIds.includes(selectedKey) ? selectedKey : navIds[0]
      openItemPreview(id)
    },
    [closePreview, navIds, openItemPreview, selectedKey]
  )

  const scrollRowIntoView = useCallback((id: string) => {
    const root = expensesScrollRef.current
    if (!root) return
    const el = root.querySelector<HTMLElement>(
      `[data-expense-record-id="${id}"], [data-expense-sub-id="${id}"]`
    )
    el?.scrollIntoView({ block: 'nearest' })
  }, [])

  const listNav = useQuietListNav({
    count: navIds.length,
    index: selectedIndex,
    setIndex: (next) => {
      const id = navIds[next]
      if (!id) return
      setKbdNav(true)
      if (id !== selectedKey) {
        setFxEditingId(null)
        setFxError(null)
        setConfirmDeleteId(null)
      }
      setSelectedKey(id)
    },
    onActivate: (index) => {
      const id = navIds[index]
      if (id) openItemPreview(id)
    },
    previewOpen: previewShown,
    setPreviewOpen,
    onEscape: () => {
      if (confirmDeleteId) {
        setConfirmDeleteId(null)
        return true
      }
      return false
    },
    listRef: expensesScrollRef,
    onIndexChangeByKey: (next) => {
      const id = navIds[next]
      if (id) requestAnimationFrame(() => scrollRowIntoView(id))
    },
    canActivate: (index) => index >= 0 && index < navIds.length,
    disabled: manualSheetOpen || Boolean(fxEditingId) || Boolean(confirmDeleteId)
  })

  /**
   * 列表键盘导航只接管列表列内的按键：预览侧板（补记表单、外币校准、按钮）与 Portal 浮层（币种 / 分类下拉）
   * 里的方向键、空格、Enter 交给控件自身，不切换选中、不销毁未保存表单。Esc 统一走 useEscapeLayer。
   */
  const onRegionKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') return
    const listEl = expensesScrollRef.current
    const target = event.target as Node | null
    if (!listEl || !target || !listEl.contains(target)) return
    listNav.handleKeyDown(event)
  }

  /** Esc 由内向外逐层退出：删除确认 → 外币校准 → 预算编辑 → 预览侧板；都没有时交还宿主（收起灵动岛）。 */
  const escapeActive = Boolean(confirmDeleteId || fxEditingId || budgetEditing || previewShown)
  useEscapeLayer(escapeActive, () => {
    if (confirmDeleteId) {
      setConfirmDeleteId(null)
      return
    }
    if (fxEditingId) {
      setFxEditingId(null)
      setFxError(null)
      return
    }
    if (budgetEditing) {
      setBudgetEditing(false)
      return
    }
    if (previewShown) closePreview()
  })

  // 进入删除确认后把焦点交给「确认删除」按钮；退出时若焦点失落，归还删除钮或列表容器
  useEffect(() => {
    const prev = prevConfirmDeleteRef.current
    prevConfirmDeleteRef.current = confirmDeleteId
    if (confirmDeleteId) {
      const frame = requestAnimationFrame(() => {
        const root = listRegionRef.current
        root?.querySelector<HTMLButtonElement>('[data-dhl-part="expenses-preview"] [data-expense-action="confirm-delete"]')?.focus({ preventScroll: true })
      })
      return () => cancelAnimationFrame(frame)
    }
    if (!prev) return
    const frame = requestAnimationFrame(() => {
      const ae = document.activeElement
      if (ae && ae !== document.body && ae !== document.documentElement && ae.isConnected) return
      const delBtn = listRegionRef.current?.querySelector<HTMLButtonElement>(
        '[data-dhl-part="expenses-preview"] [data-expense-action="delete"]'
      )
      ;(delBtn ?? expensesScrollRef.current)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [confirmDeleteId])

  // 退出外币校准后若焦点失落（原保存 / 取消钮或输入框卸载），归还校准触发钮或列表容器
  useEffect(() => {
    const prev = prevFxEditingRef.current
    prevFxEditingRef.current = fxEditingId
    if (!prev || fxEditingId || !previewShown) return
    const frame = requestAnimationFrame(() => {
      const ae = document.activeElement
      if (ae && ae !== document.body && ae !== document.documentElement && ae.isConnected) return
      const fxBtn = listRegionRef.current?.querySelector<HTMLButtonElement>(
        '[data-dhl-part="expenses-preview"] [data-expense-action="calibrate"]'
      )
      ;(fxBtn ?? expensesScrollRef.current)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [fxEditingId, previewShown])

  /* ---------------- 图表收起：布局瞬切 + 列表 transform 补间（FLIP） ---------------- */

  const showChart = viewMode !== 'subscriptions' && !(loaded && snapshot.records.length === 0)
  const chartHidden = chartCollapsed || previewShown
  const prevChartHiddenRef = useRef(chartHidden)
  useLayoutEffect(() => {
    const el = listRegionRef.current
    if (prevChartHiddenRef.current === chartHidden) return
    prevChartHiddenRef.current = chartHidden
    if (!el) return
    if (chartMotionSkipRef.current || !showChart) {
      chartMotionSkipRef.current = false
      el.dataset.chartMotion = 'idle'
      return
    }
    el.dataset.chartMotion = chartHidden ? 'rise' : 'drop'
  }, [chartHidden, showChart])

  /* ---------------- 筛选 / 周期 ---------------- */

  const toggleCategoryFilter = useCallback(
    (cat: string) => {
      const isClearing = filterCategory === cat
      const sliceOrder = summary.donut.slices.map((s) => s.category)
      const nextDir: DirectionalNavDir = isClearing
        ? -1
        : filterCategory
          ? resolveDirectionalNavDir(sliceOrder, filterCategory, cat, 1)
          : 1
      setFilterTurn((p) => ({ seq: p.seq + 1, dir: nextDir }))
      setFilterCategory((prev) => (prev === cat ? null : cat))
    },
    [filterCategory, summary.donut.slices]
  )

  const onBarClick = useCallback(
    (dateKey: string) => {
      if (periodMode === 'day') {
        if (dateKey !== anchorDate) {
          setPeriodTurn((p) => ({
            seq: p.seq + 1,
            dir: dateKey.localeCompare(anchorDate) >= 0 ? 1 : -1
          }))
        }
        setAnchorDate(dateKey)
        setFilterDate(null)
        return
      }
      const isClearing = filterDate === dateKey
      const nextDir: DirectionalNavDir = isClearing
        ? -1
        : filterDate
          ? dateKey.localeCompare(filterDate) >= 0
            ? 1
            : -1
          : 1
      setFilterTurn((p) => ({ seq: p.seq + 1, dir: nextDir }))
      setFilterDate((prev) => (prev === dateKey ? null : dateKey))
    },
    [periodMode, anchorDate, filterDate]
  )

  const onSwitchView = (nextView: ExpenseViewMode) => {
    setViewMode(nextView)
    setFilterDate(null)
    setEditingRowRecord(null)
    setConfirmDeleteId(null)
    setBudgetEditing(false)
    if (nextView === 'subscriptions' || viewMode === 'subscriptions') {
      closePreview()
      setSelectedKey(null)
    } else if (sheetMode !== 'manual') {
      setFxEditingId(null)
    }
  }

  const stepPeriod = (dir: DirectionalNavDir) => {
    setPeriodTurn((p) => ({ seq: p.seq + 1, dir }))
    setAnchorDate((prev) => stepAnchorDate(periodMode, prev, dir))
    setFilterDate(null)
  }

  const onJumpLatest = () => {
    const nextAnchor = resolveDefaultAnchor(snapshot.records, todayKey)
    if (nextAnchor !== anchorDate) {
      setPeriodTurn((p) => ({
        seq: p.seq + 1,
        dir: nextAnchor.localeCompare(anchorDate) >= 0 ? 1 : -1
      }))
    }
    setAnchorDate(nextAnchor)
    setFilterDate(null)
    setFilterCategory(null)
  }

  const clearFilters = () => {
    setFilterTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
    setFilterCategory(null)
    setFilterDate(null)
  }

  const openAddManual = () => {
    setEditingRowRecord(null)
    if (manualSheetOpen && !editingManualRecord) {
      closePreview()
      return
    }
    setFxEditingId(null)
    setFxError(null)
    setFormError(null)
    setEditingManualRecord(null)
    setSheetMode('manual')
    setPreviewOpenState(true)
  }

  const openEditManual = useCallback((record: ExpenseRecord) => {
    setEditingRowRecord(null)
    setFxEditingId(null)
    setConfirmDeleteId(null)
    setFormError(null)
    setSelectedKey(record.id)
    setEditingManualRecord(record)
    setSheetMode('manual')
    setPreviewOpenState(true)
  }, [])

  const openCategoryPicker = useCallback((record: ExpenseRecord, anchor: HTMLElement | null) => {
    setConfirmDeleteId(null)
    catAnchorRef.current = anchor
    setEditingRowRecord((prev) => (prev?.id === record.id ? null : record))
  }, [])

  const handleActivateRecordRow = useCallback(
    (id: string) => {
      setKbdNav(false)
      openItemPreview(id)
    },
    [openItemPreview]
  )

  const handleDeleteRecordRow = useCallback(
    (record: ExpenseRecord) => {
      void handleDeleteRecord(record)
    },
    [handleDeleteRecord]
  )

  const uncategorizedCount = snapshot.meta.uncategorizedCount
  const hasMonthlyBudget =
    snapshot.monthlyBudgetCents !== null && snapshot.monthlyBudgetCents > 0
  const hasFilter = Boolean(filterCategory || filterDate)
  const showNotice = Boolean(feedback) && !previewShown

  /* ---------------- 预览侧板内容 ---------------- */

  let previewNode = null
  if (previewShown) {
    if (sheetMode === 'manual') {
      previewNode = (
        <QuietPreviewSheet
          mode="overlay"
          title={editingManualRecord ? '编辑补记' : '补记一笔'}
          contentKey={`manual:${editingManualRecord?.id ?? 'new'}`}
          onClose={closePreview}
          footMeta={editingManualRecord ? '编辑补记' : '补记一笔'}
          status={null}
          primary={{
            label: savingManual ? '保存中…' : editingManualRecord ? '更新' : '保存',
            icon: 'check',
            submit: true,
            onClick: () => {
              if (!savingManual) manualFormRef.current?.requestSubmit()
            }
          }}
          dataAttrs={{ 'data-dhl-part': 'expenses-preview', 'data-preview-kind': 'manual' }}
        >
          <ExpenseManualForm
            categories={categories}
            editingRecord={editingManualRecord}
            submitting={savingManual}
            formRef={manualFormRef}
            onSubmit={handleSubmitManual}
            onCancel={closePreview}
            onError={setFormError}
            error={formError}
          />
        </QuietPreviewSheet>
      )
    } else if (previewRecord) {
      const rec = previewRecord
      const isFx = rec.currency.toUpperCase() !== 'CNY'
      const cny = formatEffectiveCnyDisplay(rec)
      const primary =
        rec.source === 'manual'
          ? { label: '编辑', icon: 'edit' as const, onClick: () => openEditManual(rec) }
          : isFx && !cny.isCalibrated
            ? { label: '校准入账', icon: 'edit' as const, onClick: () => openFxEditor(rec) }
            : {
                label: '改分类',
                icon: 'edit' as const,
                onClick: () => openCategoryPicker(rec, catFieldAnchorRef.current)
              }
      previewNode = (
        <QuietPreviewSheet
          mode="overlay"
          title="消费记录"
          contentKey={`record:${rec.id}`}
          onClose={closePreview}
          footMeta={`${rec.source === 'manual' ? '手动补记' : '招行邮件'} · ${formatCompactDateTag(rec.date)}`}
          status={fxError && fxEditingId !== rec.id ? fxError : feedback?.text ?? null}
          primary={primary}
          dataAttrs={{
            'data-dhl-part': 'expenses-preview',
            'data-preview-kind': 'record',
            'data-preview-id': rec.id
          }}
        >
          <ExpenseRecordPreview
            record={rec}
            fxEditing={fxEditingId === rec.id}
            fxDraft={fxDraft}
            fxInvalid={Boolean(fxError)}
            fxError={fxError}
            savingFx={savingFx}
            fxInputRef={fxInputRef}
            onFxDraftChange={(value) => {
              setFxDraft(value)
              if (fxError) setFxError(null)
            }}
            onStartFx={() => openFxEditor(rec)}
            onSubmitFx={(e) => void handleSubmitFx(e, rec)}
            onCancelFx={() => {
              setFxEditingId(null)
              setFxError(null)
            }}
            onResetFx={() => void handleResetFx(rec)}
            categoryAnchorRef={catFieldAnchorRef}
            categoryMenuOpen={editingRowRecord?.id === rec.id}
            onOpenCategory={() => openCategoryPicker(rec, catFieldAnchorRef.current)}
            confirmingDelete={confirmDeleteId === rec.id}
            onAskDelete={() => setConfirmDeleteId(rec.id)}
            onConfirmDelete={() => void handleDeleteRecord(rec)}
            onCancelDelete={() => setConfirmDeleteId(null)}
            summaryCopied={summaryCopiedId === rec.id}
            onCopySummary={() => handleCopySummary(rec)}
          />
        </QuietPreviewSheet>
      )
    } else if (previewSub) {
      const sub = previewSub
      const latest = resolveSubscriptionCharges(sub, snapshot.records)[0]
      previewNode = (
        <QuietPreviewSheet
          mode="overlay"
          title="订阅"
          contentKey={`sub:${sub.id}`}
          onClose={closePreview}
          footMeta={`${sub.occurrences} 次扣款 · 上次 ${formatShortChargeDate(sub.lastChargeDate)}`}
          status={feedback?.text ?? null}
          primary={
            latest
              ? {
                  label: '查看最近扣款',
                  icon: 'enter',
                  onClick: () => handleJumpToSubscriptionCharge(latest.date, latest.recordId)
                }
              : undefined
          }
          dataAttrs={{
            'data-dhl-part': 'expenses-preview',
            'data-preview-kind': 'subscription',
            'data-preview-id': sub.id
          }}
        >
          <ExpenseSubscriptionPreview
            sub={sub}
            records={snapshot.records}
            busy={busySubId === sub.id}
            onSetStatus={handleSetSubStatus}
            onJumpToCharge={handleJumpToSubscriptionCharge}
          />
        </QuietPreviewSheet>
      )
    }
  }

  /* ---------------- 本页「···」与行「···」 ---------------- */

  const pageMenuItems: QuietMenuItem[] = [
    {
      type: 'action',
      id: 'classify',
      icon: 'sparkles',
      label: classifying ? 'AI 分类中…' : uncategorizedCount > 0 ? `AI 分类 ${uncategorizedCount} 笔` : 'AI 智能分类',
      disabled: classifying,
      onSelect: () => void handleClassify()
    },
    {
      type: 'action',
      id: 'sync',
      icon: 'refresh',
      label: syncing ? '同步中…' : '同步招行邮件',
      disabled: syncing,
      onSelect: () => void handleSync(false)
    },
    ...(viewMode === 'subscriptions'
      ? [
          {
            type: 'action' as const,
            id: 'scan-subs',
            icon: 'search' as const,
            label: scanningSubs
              ? '扫描中…'
              : snapshot.subscriptions.lastScannedAtMs === 0
                ? '扫描订阅'
                : '重新扫描',
            disabled: scanningSubs,
            onSelect: () => void handleScanSubscriptions()
          }
        ]
      : []),
    { type: 'separator', id: 'sep-budget' },
    {
      type: 'action',
      id: 'budget',
      icon: 'sliders',
      label: hasMonthlyBudget
        ? `修改月度预算（${formatCnyCompact(snapshot.monthlyBudgetCents!)}）`
        : '设置月度预算',
      onSelect: () => {
        if (viewMode === 'subscriptions') onSwitchView('month')
        else if (viewMode !== 'month') setViewMode('month')
        setBudgetEditing(true)
      }
    },
    {
      type: 'action',
      id: 'export-range',
      icon: 'download',
      label: `导出当前周期 CSV（${summary.txCount} 笔）`,
      disabled: exporting,
      onSelect: () => void handleExportCsv('range', summary.range.start, summary.range.end)
    },
    {
      type: 'action',
      id: 'export-all',
      icon: 'download',
      label: `导出全部账单 CSV（${snapshot.records.length} 笔）`,
      disabled: exporting,
      onSelect: () => void handleExportCsv('all')
    }
  ]

  /* ---------------- 流水列表 ---------------- */

  let flatIndex = -1
  const recordsList =
    dayGroups.length === 0 ? null : (
      <div className="flex flex-col">
        {visibleDayGroups.map((group, groupIdx) => {
          const dayHead =
            group.date === todayKey
              ? '今天'
              : group.date === yesterdayKey
                ? '昨天'
                : group.dateLabel
          return (
            <div
              key={group.date}
              data-scroll-group={group.dateLabel}
              className={`expenses-day-group flex flex-col${groupIdx > 0 ? ' pt-2' : ''}`}
              role="group"
              aria-label={group.dateLabel}
            >
              <div data-fx-row="item" className="flex h-[22px] items-center justify-between gap-2 expenses-day-head">
                <QuietSectionLabel className="expenses-day-sec">{dayHead}</QuietSectionLabel>
                <span
                  className="expenses-day-total tabular-nums"
                  data-tone={group.netCents < 0 ? 'refund' : undefined}
                >
                  {previewShown ? formatCny(group.netCents) : `${group.count} 笔 · ${formatCny(group.netCents)}`}
                </span>
              </div>

              <div className="quiet-list">
                {group.items.map((item) => {
                  flatIndex += 1
                  const selected = selectedKey === item.id
                  return (
                    <ExpenseRecordRow
                      key={item.id}
                      item={item}
                      flatIndex={flatIndex}
                      selected={selected}
                      compact={previewShown}
                      previewOpen={previewShown && sheetMode === 'item' && selected}
                      kbdFocus={kbdNav && selected}
                      highlighted={highlightedRecordId === item.id}
                      deleting={expenseElasticDelete.isDeleting(item.id)}
                      categoryMenuOpen={editingRowRecord?.id === item.id}
                      onActivateRecord={handleActivateRecordRow}
                      onOpenCategoryPicker={openCategoryPicker}
                      onOpenFxEditor={openFxEditor}
                      onOpenEditManual={openEditManual}
                      onDeleteRecord={handleDeleteRecordRow}
                    />
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>
    )

  let recordsEmpty = null
  if (dayGroups.length === 0) {
    if (!loaded) {
      recordsEmpty = <div data-fx-row="item" className="flex-1" aria-busy="true" />
    } else if (snapshot.records.length === 0) {
      recordsEmpty = (
        <div data-fx-row="item" className="flex min-h-[200px] flex-1 flex-col">
          <QuietEmptyState
            compact
            art={
              <QuietCardStackArt
                className="expenses-empty-art"
                cards={[
                  <span key="l" className="expenses-empty-glyph">¥</span>,
                  <span key="c" className="expenses-empty-receipt" aria-hidden="true">
                    <i />
                    <i />
                    <i />
                  </span>,
                  <span key="r" className="expenses-empty-glyph">%</span>
                ]}
              />
            }
            title="还没有消费记录"
            description="同步招行邮件，或手动补记一笔"
            action={
              snapshot.mailAccountMasked
                ? { label: syncing ? '同步中…' : '同步', icon: 'refresh', onClick: () => void handleSync(false) }
                : { label: '补记', icon: 'plus', onClick: openAddManual }
            }
            dataAttrs={{ 'data-dhl-part': 'expenses-empty', 'data-empty-kind': 'no-records' }}
          />
        </div>
      )
    } else {
      recordsEmpty = (
        <div data-fx-row="item" className="flex min-h-[132px] flex-1 flex-col">
          <QuietEmptyState
            compact
            art={null}
            title="这个周期没有记录"
            action={
              hasFilter
                ? { label: '清除筛选', icon: 'close', onClick: clearFilters }
                : { label: '查看最近记录', icon: 'back', onClick: onJumpLatest }
            }
            dataAttrs={{
              'data-dhl-part': 'expenses-empty',
              'data-empty-kind': hasFilter ? 'filtered' : 'period'
            }}
          />
        </div>
      )
    }
  }

  const listColumn = (
    <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
      <div
        ref={expensesScrollRef}
        className="expenses-scroll-area flex flex-1 min-h-0 flex-col gap-2 overflow-x-hidden overflow-y-auto scroll-y dhl-overlay-scroll-hide pb-1"
        tabIndex={0}
        data-quiet-focus-root=""
        data-quiet-kbd={kbdNav ? 'true' : undefined}
        aria-label={viewMode === 'subscriptions' ? '周期订阅' : '消费流水'}
        onScroll={handleExpenseScroll}
        onPointerMove={() => {
          if (kbdNav) setKbdNav(false)
        }}
      >
        {viewMode === 'subscriptions' ? (
          <ExpenseSubscriptionsView
            subscriptions={snapshot.subscriptions}
            records={snapshot.records}
            scanning={scanningSubs}
            busyId={busySubId}
            onScan={handleScanSubscriptions}
            onSetStatus={handleSetSubStatus}
            onJumpToCharge={handleJumpToSubscriptionCharge}
            selectedId={selectedKey}
            previewOpen={previewShown}
            kbdFocus={kbdNav}
            onOpenSub={(id) => {
              setKbdNav(false)
              openItemPreview(id)
            }}
          />
        ) : (
          <>
            {/* 每日流水（自然高度流，杜绝 overflow-x:hidden 触发隐式 overflow-y:auto 劫持外层滚动） */}
            <div ref={listStageRef} className="flex shrink-0 flex-col [overflow-x:clip]" role="listbox" aria-label="消费记录">
              {recordsList}
            </div>
            {recordsEmpty}
          </>
        )}
      </div>
      <OverlayScrollbarRail
        scrollRef={expensesScrollRef}
        onDragStateChange={setExpenseRailDragging}
      />
      {viewMode !== 'subscriptions' && dayGroups.length > 1 && (
        <ScrollGroupBubble
          scrollRef={expensesScrollRef}
          itemSelector=".expenses-day-group"
          dragging={expenseRailDragging}
          hideDelayMs={550}
          reducedMotion={reducedMotion}
        />
      )}
      <RbGradualBlur scrollRef={expensesScrollRef} />
    </div>
  )

  const noticeNode = showNotice && feedback ? (
    <span className="expenses-notice min-w-0 truncate" data-tone={feedback.tone} role={feedback.tone === 'err' ? 'alert' : undefined}>
      {feedback.text}
    </span>
  ) : null

  return (
    <div
      className="expenses-panel quiet-calm relative flex h-full flex-1 min-h-0 flex-col overflow-hidden text-ink"
      data-island-keep-open={previewShown || budgetEditing || Boolean(confirmDeleteId) ? 'true' : undefined}
    >
      <header data-fx-fixed="true" className="dhl-page-toolbar calm-head expenses-toolbar">
        <SlidingTabs
          activeKey={viewMode}
          ariaLabel="消费视图切换"
          className="quiet-tabs"
          measureKey={subStats.activeCount}
        >
          {VIEW_TABS.map(([tab, label]) => {
            const selected = viewMode === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                data-dhl-part="tab-item"
                data-active={selected ? 'true' : 'false'}
                aria-selected={selected}
                className={`dhl-tab-text${selected ? ' is-active is-on' : ''}`}
                onClick={() => onSwitchView(tab)}
              >
                <span>{label}</span>
                {tab === 'subscriptions' && subStats.activeCount > 0 && (
                  <span className="dhl-tab-count">{subStats.activeCount}</span>
                )}
              </button>
            )
          })}
        </SlidingTabs>

        <div className="calm-head-end">
          {showSyncSpinner && <RbStatusMark status="running" size={14} />}
          <RbSpecularButton
            variant="ghost"
            size="md"
            className="quiet-head-btn"
            leadingIcon={<Icon name="plus" size={14} />}
            active={manualSheetOpen && !editingManualRecord}
            aria-label="手动补记一笔"
            onClick={openAddManual}
          >
            <span>补记</span>
          </RbSpecularButton>
          <QuietMoreMenu
            variant="toolbar"
            className="quiet-head-btn"
            ariaLabel="消费更多操作"
            items={pageMenuItems}
          />
        </div>
      </header>

      {(classifying || scanningSubs) && (
        <div className="flex flex-none items-center px-0.5">
          <RbThoughtLine
            working
            label={classifying ? 'AI 分类中…' : 'AI 复核订阅中…'}
            showTimer
          />
        </div>
      )}

      {/* 抬头 + 图表 + 列表：翻页视角逐行错峰 */}
      <div ref={viewBodyRef} className="expenses-view-body flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
        {viewMode === 'subscriptions' ? (
          <div data-fx-row="item" data-dhl-part="expenses-hero" inert={previewShown || undefined} className="expenses-hero flex flex-none flex-col gap-1">
            <div className="expenses-hero-row flex min-h-[28px] items-center justify-between gap-2 py-0.5 min-w-0">
              <ExpenseSubscriptionsSummary subscriptions={snapshot.subscriptions} />
              <span className="flex min-w-0 justify-end" aria-live="polite">
                {noticeNode}
              </span>
            </div>
          </div>
        ) : (
          <div data-fx-row="item" data-dhl-part="expenses-hero" inert={previewShown || undefined} className="expenses-hero flex flex-none flex-col gap-1">
            {/* 抬头一行：大数字 · 环比 · 笔数/日均 | ‹ 周期 › */}
            <div className="expenses-hero-row flex min-h-[28px] items-center justify-between gap-2 py-0.5 min-w-0">
              <div className="flex min-w-0 flex-1 items-baseline gap-2 whitespace-nowrap">
                <span className="dhl-hero-num expenses-hero-num">
                  {loaded ? (
                    <RbCounter
                      prefix={summary.netTotalCents < 0 ? '-¥' : '¥'}
                      value={Math.abs(summary.netTotalCents) / 100}
                      decimals={2}
                      formatSignature={viewMode}
                    />
                  ) : (
                    '—'
                  )}
                </span>
                {loaded && deltaLabel && (
                  <span
                    className="expenses-hero-delta tabular-nums"
                    data-tone={
                      summary.deltaPercent !== null && summary.deltaPercent > 0
                        ? 'up'
                        : summary.deltaPercent !== null && summary.deltaPercent < 0
                          ? 'down'
                          : undefined
                    }
                  >
                    {deltaLabel}
                  </span>
                )}
                <span className="dhl-hero-sub expenses-hero-sub tabular-nums min-w-0 truncate">
                  {loaded
                    ? periodMode !== 'day'
                      ? `${summary.txCount} 笔 · 日均 ${formatCnyCompact(summary.dailyAvgCents)}`
                      : `${summary.txCount} 笔`
                    : '加载中…'}
                </span>
                {periodMode === 'month' && loaded && !hasMonthlyBudget && !budgetEditing && (
                  <button
                    type="button"
                    className="dhl-live-trigger expenses-hero-budget-btn flex-none"
                    onClick={() => setBudgetEditing(true)}
                  >
                    设月预算
                  </button>
                )}
              </div>

              <div className="expenses-period flex flex-none items-center" role="group" aria-label="周期">
                <QuietRowButton
                  icon="back"
                  iconOnly
                  aria-label="上一周期"
                  title="上一周期"
                  onClick={() => stepPeriod(-1)}
                />
                <button
                  type="button"
                  className="dhl-live-trigger expenses-period-label tabular-nums"
                  title="回到最近有记录的周期"
                  onClick={onJumpLatest}
                >
                  <span className="truncate">{summary.periodLabel}</span>
                </button>
                <QuietRowButton
                  icon="chevron-right"
                  iconOnly
                  aria-label="下一周期"
                  title="下一周期"
                  onClick={() => stepPeriod(1)}
                />
              </div>
            </div>

            {(hasFilter || noticeNode) && (
              <div className="flex min-h-[24px] min-w-0 items-center gap-1" aria-live="polite">
                {filterCategory && (
                  <UiButton
                    variant="secondary"
                    size="sm"
                    pill
                    active
                    aria-label={`清除分类筛选：${filterCategory}`}
                    trailingIcon={<Icon name="close" size={10} stroke={2} />}
                    onClick={() => {
                      setFilterTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
                      setFilterCategory(null)
                    }}
                  >
                    <span>{filterCategory}</span>
                  </UiButton>
                )}
                {filterDate && (
                  <UiButton
                    variant="secondary"
                    size="sm"
                    pill
                    active
                    className="font-mono tabular-nums"
                    aria-label={`清除日期筛选：${formatCompactDateTag(filterDate)}`}
                    trailingIcon={<Icon name="close" size={10} stroke={2} />}
                    onClick={() => {
                      setFilterTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
                      setFilterDate(null)
                    }}
                  >
                    <span>{formatCompactDateTag(filterDate)}</span>
                  </UiButton>
                )}
                {noticeNode}
              </div>
            )}

            {periodMode === 'month' && (
              <ExpenseBudgetBar
                spentCents={summary.netTotalCents}
                budgetCents={snapshot.monthlyBudgetCents}
                saving={savingBudget}
                editing={budgetEditing}
                onEditingChange={setBudgetEditing}
                hideEmptyTrigger
                onSave={handleSaveBudget}
              />
            )}
          </div>
        )}

        {/* 图表区（在滚动容器外，防高度变化反推 scrollTop 抽搐）；收起时布局瞬切、视觉由 transform/opacity 补间 */}
        {showChart && (
          <div
            className={`expenses-chart-collapsible flex-none${chartHidden ? ' is-collapsed' : ''}`}
            aria-hidden={chartHidden}
            inert={chartHidden ? true : undefined}
          >
            <div className="expenses-chart-collapsible-inner">
              <ExpenseChartStage
                loaded={loaded}
                summary={summary}
                periodMode={periodMode}
                anchorDate={anchorDate}
                filterCategory={filterCategory}
                filterDate={filterDate}
                onToggleCategoryFilter={toggleCategoryFilter}
                onSelectBar={onBarClick}
              />
            </div>
          </div>
        )}

        {/* 列表区 + 右侧预览侧板（外层 .expenses-scroll-area 仍是唯一滚动容器） */}
        <div
          ref={listRegionRef}
          className="expenses-list-region relative flex flex-1 min-h-0 flex-col"
          data-chart-motion="idle"
          onKeyDown={onRegionKeyDown}
        >
          <QuietPreviewLayout
            mode="overlay"
            open={previewShown}
            reducedMotion={reducedMotion}
            list={listColumn}
            preview={previewNode}
            dataAttrs={{ 'data-dhl-part': 'expenses-preview-layout' }}
          />
        </div>
      </div>

      {/* 分类选择气泡（Portal 至 body，底行自动向上翻转） */}
      <IslandPopover
        open={Boolean(editingRowRecord)}
        onClose={() => setEditingRowRecord(null)}
        anchorRef={catAnchorRef}
        align="end"
        minWidth={228}
        maxWidth={240}
        maxHeight={220}
        role="menu"
        ariaLabel="选择消费分类"
        className="expenses-cat-popover"
      >
        {editingRowRecord && (
          <div className="grid grid-cols-3 gap-1 p-0.5">
            {categories.map((cat) => {
              const activeCat = editingRowRecord.category === cat
              return (
                <button
                  key={cat}
                  type="button"
                  role="menuitemradio"
                  aria-checked={activeCat}
                  className="expenses-cat-option"
                  data-active={activeCat ? 'true' : undefined}
                  onClick={() => void handleUpdateCategory(editingRowRecord, cat)}
                >
                  <span
                    className="expenses-dot"
                    style={{ background: resolveCategoryColor(cat) }}
                    aria-hidden="true"
                  />
                  <span className="truncate">{cat}</span>
                </button>
              )
            })}
          </div>
        )}
      </IslandPopover>
    </div>
  )
}
