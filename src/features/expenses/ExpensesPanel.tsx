/**
 * 灵动岛「消费」账单分类与个人记账管家面板（无框大数字抬头 + 3px 活体预算条 + 发丝线流水 + 防裁切 IslandPopover 分类气泡）：
 * - 秒开读取本地缓存（expenses.json），仅在面板打开且超过 30 分钟未同步时静默拉取 QQ 邮箱招行明细与月结账单；
 * - 100% 保留：日/周/月/订阅、双图联动筛选（X 轴绝对定位零截断）、招行同步、AI 分类、外币就地校准、手动补记 CRUD、订阅扫/确认/忽略、CSV 导出与月预算。
 */
import {
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent
} from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import { resolveDirectionalNavDir, type DirectionalNavDir } from '@/lib/directionalDeepList'
import Icon from '@/components/Icon'
import {
  IslandPopover,
  IslandPopoverItem,
  IslandPopoverSeparator
} from '@/components/IslandPopover'
import SlidingTabs from '@/components/SlidingTabs'
import { UiButton } from '@/components/UiButton'
import {
  RbCounter,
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
import ExpenseSubscriptionsView from './ExpenseSubscriptionsView'
import {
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
  EXPENSE_CATEGORIES,
  UNCATEGORIZED_LABEL,
  type ExpensePeriodMode,
  type ExpenseRecord,
  type ExpenseSnapshot,
  type ExpenseViewMode,
  type SubscriptionStatus
} from './types'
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
const INITIAL_EXPENSE_GROUPS = 4
const EXPENSE_GROUPS_STEP = 5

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

function formatCompactDateTag(dateKey: string): string {
  const parts = dateKey.split('-')
  if (parts.length !== 3) return dateKey
  return `${Number(parts[1])}/${Number(parts[2])}`
}

export default function ExpensesPanel({ active = true }: ExpensesPanelProps) {
  const initialCachedSnapshot = useRef<ExpenseSnapshot | null | undefined>(undefined)
  if (initialCachedSnapshot.current === undefined) {
    initialCachedSnapshot.current = getCachedExpenseSnapshot()
  }
  const initialSnap = initialCachedSnapshot.current
  const [snapshot, setSnapshot] = useState<ExpenseSnapshot>(() => initialSnap ?? EMPTY_SNAPSHOT)
  const [loaded, setLoaded] = useState(() => initialSnap !== null)
  const [viewMode, setViewMode] = useState<ExpenseViewMode>('month')
  const [anchorDate, setAnchorDate] = useState<string>(() =>
    initialSnap && initialSnap.records.length > 0
      ? resolveDefaultAnchor(initialSnap.records)
      : getTodayDateKey()
  )
  const anchorInitializedRef = useRef(Boolean(initialSnap && initialSnap.records.length > 0))
  const [filterCategory, setFilterCategory] = useState<string | null>(null)
  const [filterDate, setFilterDate] = useState<string | null>(null)
  const [hoveredCat, setHoveredCat] = useState<string | null>(null)
  const [hoveredBarDate, setHoveredBarDate] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [classifying, setClassifying] = useState(false)
  const [savingBudget, setSavingBudget] = useState(false)
  const [budgetEditing, setBudgetEditing] = useState(false)
  const [savingManual, setSavingManual] = useState(false)
  const [scanningSubs, setScanningSubs] = useState(false)
  const [busySubId, setBusySubId] = useState<string | null>(null)
  const [exporting, setExporting] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const [manualFormOpen, setManualFormOpen] = useState(false)
  const [editingManualRecord, setEditingManualRecord] = useState<ExpenseRecord | null>(null)
  const [editingRowRecord, setEditingRowRecord] = useState<ExpenseRecord | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [fxEditingId, setFxEditingId] = useState<string | null>(null)
  const [fxDraft, setFxDraft] = useState('')
  const [fxError, setFxError] = useState<string | null>(null)
  const [savingFx, setSavingFx] = useState(false)
  const [jumpTarget, setJumpTarget] = useState<{ date: string; recordId?: string } | null>(null)
  const [highlightedRecordId, setHighlightedRecordId] = useState<string | null>(null)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null)

  const moreBtnRef = useRef<HTMLButtonElement | null>(null)
  const catAnchorRef = useRef<HTMLButtonElement | null>(null)
  const fxInputRef = useRef<HTMLInputElement | null>(null)
  const viewBodyRef = useRef<HTMLDivElement | null>(null)
  const listStageRef = useRef<HTMLDivElement | null>(null)
  const expensesScrollRef = useRef<HTMLDivElement | null>(null)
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
    reducedMotion
  })
  useDirectionalStagger(listStageRef, {
    activeKey: filterTurn.seq,
    dir: filterTurn.dir,
    reducedMotion,
    enabled: viewMode !== 'subscriptions'
  })

  const todayKey = useMemo(() => getTodayDateKey(), [])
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
    }
  }, [])

  const handleJumpToSubscriptionCharge = useCallback((date: string, recordId?: string) => {
    setFilterCategory(null)
    setFilterDate(null)
    setEditingRowRecord(null)
    setConfirmDeleteId(null)
    setFxEditingId(null)
    setAnchorDate(date)
    setViewMode('day')
    setJumpTarget({ date, recordId })
  }, [])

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
    fxInputRef.current?.focus()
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
      if (!anchorInitializedRef.current && normalized.records.length > 0) {
        anchorInitializedRef.current = true
        setAnchorDate(resolveDefaultAnchor(normalized.records))
      }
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

  const handleDeleteRecord = useCallback(
    async (record: ExpenseRecord) => {
      setConfirmDeleteId(null)
      setEditingRowRecord(null)
      try {
        const nextSnap =
          record.source === 'manual'
            ? await expenseDeleteManual(record.id)
            : await expenseDeleteRecord(record.id)
        if (nextSnap) applySnapshot(nextSnap)
        showFeedback('已移除记录', 'ok')
      } catch (err) {
        showFeedback(String(err || '删除失败'), 'err')
      }
    },
    [applySnapshot, showFeedback]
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
        setManualFormOpen(false)
        setEditingManualRecord(null)
        setAnchorDate(values.date)
        setFilterDate(null)
        if (viewMode === 'subscriptions') setViewMode('month')
        showFeedback(editingId ? '已更新补记' : '已补记 1 笔', 'ok')
      } catch (err) {
        showFeedback(String(err || '保存补记失败'), 'err')
      } finally {
        setSavingManual(false)
      }
    },
    [applySnapshot, showFeedback, viewMode]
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
      setMoreMenuOpen(false)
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

  const openFxEditor = (record: ExpenseRecord) => {
    setEditingRowRecord(null)
    setConfirmDeleteId(null)
    if (fxEditingId === record.id) {
      setFxEditingId(null)
      setFxError(null)
      return
    }
    const existingCents = record.settledCnyCents
    setFxDraft(
      typeof existingCents === 'number' && Number.isFinite(existingCents)
        ? (Math.abs(existingCents) / 100).toFixed(2)
        : ''
    )
    setFxError(null)
    setFxEditingId(record.id)
  }

  const handleSubmitFx = async (e: FormEvent, record: ExpenseRecord) => {
    e.preventDefault()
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

  const dayGroupKey = `${periodMode}|${anchorDate}|${filterCategory ?? ''}|${filterDate ?? ''}|${dayGroups.length}`
  const [groupRenderState, setGroupRenderState] = useState(() => ({
    key: dayGroupKey,
    limit: INITIAL_EXPENSE_GROUPS
  }))
  const visibleGroupLimit =
    groupRenderState.key === dayGroupKey ? groupRenderState.limit : INITIAL_EXPENSE_GROUPS
  const visibleDayGroups = useMemo(
    () =>
      dayGroups.length > visibleGroupLimit
        ? dayGroups.slice(0, visibleGroupLimit)
        : dayGroups,
    [dayGroups, visibleGroupLimit]
  )

  useEffect(() => {
    if (visibleGroupLimit >= dayGroups.length) return
    const delayMs = visibleGroupLimit === INITIAL_EXPENSE_GROUPS ? 170 : 32
    const timer = window.setTimeout(() => {
      startTransition(() => {
        setGroupRenderState((prev) => {
          const curLimit = prev.key === dayGroupKey ? prev.limit : INITIAL_EXPENSE_GROUPS
          if (curLimit >= dayGroups.length) return prev
          return {
            key: dayGroupKey,
            limit: Math.min(dayGroups.length, curLimit + EXPENSE_GROUPS_STEP)
          }
        })
      })
    }, delayMs)
    return () => window.clearTimeout(timer)
  }, [dayGroupKey, dayGroups.length, visibleGroupLimit])

  const handleScrollExpandGroups = useCallback(() => {
    if (visibleGroupLimit >= dayGroups.length) return
    startTransition(() => {
      setGroupRenderState((prev) => {
        const curLimit = prev.key === dayGroupKey ? prev.limit : INITIAL_EXPENSE_GROUPS
        if (curLimit >= dayGroups.length) return prev
        return {
          key: dayGroupKey,
          limit: Math.min(dayGroups.length, curLimit + EXPENSE_GROUPS_STEP)
        }
      })
    })
  }, [dayGroupKey, dayGroups.length, visibleGroupLimit])

  const subStats = useMemo(
    () => computeSubscriptionStats(snapshot.subscriptions.items),
    [snapshot.subscriptions.items]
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
    const isClearing = filterCategory === cat
    const sliceOrder = summary.donut.slices.map((s) => s.category)
    const nextDir: DirectionalNavDir = isClearing
      ? -1
      : filterCategory
        ? resolveDirectionalNavDir(sliceOrder, filterCategory, cat, 1)
        : 1
    setFilterTurn((p) => ({ seq: p.seq + 1, dir: nextDir }))
    setFilterCategory((prev) => (prev === cat ? null : cat))
  }

  const onBarClick = (dateKey: string) => {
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
  }

  const onSwitchView = (nextView: ExpenseViewMode) => {
    setViewMode(nextView)
    setFilterDate(null)
    setHoveredBarDate(null)
    setEditingRowRecord(null)
    setConfirmDeleteId(null)
    setFxEditingId(null)
    setMoreMenuOpen(false)
    setBudgetEditing(false)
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

  const openAddManual = () => {
    setEditingRowRecord(null)
    setFxEditingId(null)
    setMoreMenuOpen(false)
    if (manualFormOpen && !editingManualRecord) {
      setManualFormOpen(false)
      return
    }
    setEditingManualRecord(null)
    setManualFormOpen(true)
  }

  const openEditManual = (record: ExpenseRecord) => {
    setEditingRowRecord(null)
    setFxEditingId(null)
    setConfirmDeleteId(null)
    setMoreMenuOpen(false)
    setEditingManualRecord(record)
    setManualFormOpen(true)
  }

  const uncategorizedCount = snapshot.meta.uncategorizedCount
  const hasMonthlyBudget =
    snapshot.monthlyBudgetCents !== null && snapshot.monthlyBudgetCents > 0

  return (
    <div className="expenses-panel relative flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden text-ink">
      {/* Row 1：28px 纯字周期页签 + 条件显露静默 AI 分类 + 同步 + 唯一主钮补记 + 更多菜单 */}
      <header data-fx-fixed="true" className="dhl-page-toolbar justify-between gap-2 min-w-0">
        <SlidingTabs
          activeKey={viewMode}
          ariaLabel="消费视图切换"
          measureKey={subStats.activeCount}
        >
          {VIEW_TABS.map(([tab, label]) => {
            const selected = viewMode === tab
            return (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`expenses-mode-btn dhl-tab-text${selected ? ' is-active is-on' : ''}`}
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

        <div className="flex flex-none items-center gap-1">
          {(uncategorizedCount > 0 || classifying) && (
            <button
              type="button"
              className="dhl-btn-verb dhl-btn-verb-md px-1.5"
              disabled={classifying}
              onClick={() => void handleClassify()}
            >
              <Icon name="sparkles" size={12} stroke={1.85} />
              <span>{classifying ? '分类中…' : `AI分类 ${uncategorizedCount}`}</span>
            </button>
          )}
          <button
            type="button"
            className="dhl-btn-verb dhl-btn-verb-md px-1.5"
            disabled={syncing}
            aria-label={syncing ? '正在同步招行邮件' : '同步招行邮件'}
            onClick={() => void handleSync(false)}
          >
            {syncing ? (
              <RbStatusMark status="running" size={12} />
            ) : (
              <span className="inline-flex">
                <Icon name="refresh" size={12} stroke={1.85} />
              </span>
            )}
            <span>{syncing ? '同步中…' : '同步'}</span>
          </button>
          <RbSpecularButton
            variant="primary"
            size="md"
            pill
            leadingIcon={<Icon name="plus" size={12} stroke={2.2} />}
            active={manualFormOpen && !editingManualRecord}
            aria-label="手动补记一笔"
            onClick={openAddManual}
          >
            <span>补记</span>
          </RbSpecularButton>
          <UiButton
            ref={moreBtnRef}
            variant="ghost"
            size="md"
            iconOnly
            active={moreMenuOpen}
            aria-label="更多操作"
            aria-haspopup="menu"
            aria-expanded={moreMenuOpen}
            onClick={() => setMoreMenuOpen((prev) => !prev)}
          >
            <Icon name="more" size={15} />
          </UiButton>
        </div>
      </header>

      {/* 就地手动补记/编辑内联表单 */}
      {manualFormOpen && (
        <ExpenseManualForm
          categories={categories}
          editingRecord={editingManualRecord}
          submitting={savingManual}
          onSubmit={handleSubmitManual}
          onCancel={() => {
            setManualFormOpen(false)
            setEditingManualRecord(null)
          }}
        />
      )}

      {(classifying || scanningSubs) && (
        <div className="flex flex-none items-center px-0.5">
          <RbThoughtLine
            working
            label={classifying ? 'AI 分类中…' : 'AI 复核订阅中…'}
            showTimer
          />
        </div>
      )}

      {/* Row 2 + Row 3：翻页视角逐行 85ms 错峰横向滑入容器 */}
      <div ref={viewBodyRef} className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden">
      {/* Row 2：去外框 KPI 大数字抬头 + 翻月 + 副指标 + 底部 3px 活体可点预算条 */}
      {viewMode === 'subscriptions' ? (
        feedback && (
          <div className="flex flex-none justify-end" aria-live="polite">
            <span
              className={`expenses-feedback inline-flex h-[20px] max-w-full items-center truncate rounded-badge px-2 text-meta font-medium ${
                feedback.tone === 'err' ? 'is-err' : 'is-ok'
              }`}
            >
              {feedback.text}
            </span>
          </div>
        )
      ) : (
        <div data-fx-row="item" className="flex flex-none flex-col gap-1 border-b border-line pb-2">
          {/* 轻翻月与筛选撤销行 */}
          <div className="flex h-[22px] items-center justify-between gap-2 min-w-0">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <div className="flex flex-none items-center gap-0.5">
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label="上一周期"
                  onClick={() => {
                    setPeriodTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
                    setAnchorDate((prev) => stepAnchorDate(periodMode, prev, -1))
                    setFilterDate(null)
                  }}
                >
                  <Icon name="back" size={12} stroke={1.9} />
                </UiButton>
                <button
                  type="button"
                  className="dhl-live-trigger h-5 min-h-5 max-w-[120px] px-1 font-mono tabular-nums"
                  onClick={onJumpLatest}
                >
                  <span className="truncate">{summary.periodLabel}</span>
                </button>
                <UiButton
                  variant="ghost"
                  size="sm"
                  iconOnly
                  aria-label="下一周期"
                  onClick={() => {
                    setPeriodTurn((p) => ({ seq: p.seq + 1, dir: 1 }))
                    setAnchorDate((prev) => stepAnchorDate(periodMode, prev, 1))
                    setFilterDate(null)
                  }}
                >
                  <Icon name="chevron-right" size={12} stroke={1.9} />
                </UiButton>
              </div>

              <div className="flex min-w-0 items-center gap-1" aria-live="polite">
                {filterCategory && (
                  <UiButton
                    variant="secondary"
                    size="sm"
                    pill
                    active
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
                    trailingIcon={<Icon name="close" size={10} stroke={2} />}
                    onClick={() => {
                      setFilterTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
                      setFilterDate(null)
                    }}
                  >
                    <span>{formatCompactDateTag(filterDate)}</span>
                  </UiButton>
                )}
                {feedback && (
                  <span
                    className={`expenses-feedback inline-flex h-[18px] max-w-[168px] items-center truncate rounded-badge px-1.5 text-meta font-medium ${
                      feedback.tone === 'err' ? 'is-err' : 'is-ok'
                    }`}
                  >
                    {feedback.text}
                  </span>
                )}
              </div>
            </div>

            {periodMode === 'month' && !hasMonthlyBudget && !budgetEditing && (
              <button
                type="button"
                className="dhl-btn-verb flex-none px-1.5"
                onClick={() => setBudgetEditing(true)}
              >
                设月预算
              </button>
            )}
          </div>

          {/* 26–28px 大数字抬头与副指标 */}
          <div className="dhl-hero-head">
            <div className="flex min-w-0 items-baseline gap-2 whitespace-nowrap">
              <span className="dhl-hero-num dhl-hero-num-lg">
                {loaded ? (
                  <RbCounter
                    prefix={summary.netTotalCents < 0 ? '-¥' : '¥'}
                    value={Math.abs(summary.netTotalCents) / 100}
                    decimals={2}
                  />
                ) : (
                  '—'
                )}
              </span>
              {loaded && deltaLabel && (
                <span
                  className={`font-mono text-meta font-medium leading-none tabular-nums ${
                    summary.deltaPercent !== null && summary.deltaPercent > 0
                      ? 'text-[var(--danger-text,var(--danger))]'
                      : summary.deltaPercent !== null && summary.deltaPercent < 0
                        ? 'text-success'
                        : 'text-ink-3'
                  }`}
                >
                  {deltaLabel}
                </span>
              )}
            </div>
            <span className="dhl-hero-sub font-mono">
              {loaded
                ? periodMode !== 'day'
                  ? `${summary.txCount} 笔 · 日均 ${formatCnyCompact(summary.dailyAvgCents)}`
                  : `${summary.txCount} 笔`
                : '加载中…'}
            </span>
          </div>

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

      {/* 3. 单滚动内容区 */}
      <div
        ref={expensesScrollRef}
        className="expenses-scroll-area flex flex-1 min-h-0 flex-col gap-2 overflow-x-hidden overflow-y-auto scroll-y pr-0.5 pb-1"
        onScroll={handleScrollExpandGroups}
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
          />
        ) : (
          <>
            {/* 双图联动筛选区（无外框，底部发丝线分隔，保留绝对定位不截断 X 轴刻度层） */}
            <div data-fx-row="item" className="flex h-[120px] flex-none items-stretch gap-2.5 border-b border-line pb-2 pt-0.5">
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
                        <span className="max-w-[66px] truncate text-meta leading-tight text-ink-2">
                          {activeSlice.category}
                        </span>
                        <span className="mt-0.5 font-mono text-body font-semibold leading-tight text-ink tabular-nums">
                          {activeSlice.sharePercent.toFixed(0)}%
                        </span>
                        <span className="mt-0.5 font-mono text-meta leading-tight text-ink-3 tabular-nums">
                          {formatCnyCompact(activeSlice.netCents)}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="text-meta leading-tight text-ink-2">分类</span>
                        <span className="mt-0.5 font-mono text-body font-semibold leading-tight text-ink tabular-nums">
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
                    <span className="text-meta text-ink-3">暂无正额消费</span>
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
                          className={`flex h-[20px] w-full items-center justify-between gap-1 rounded-inner px-1 text-left transition-colors ${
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
                            <span className="truncate text-meta font-medium">
                              {slice.category}
                            </span>
                          </span>
                          <span className="flex-none font-mono text-meta text-ink-3 tabular-nums">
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
                  <span className="text-meta font-medium text-ink-2">
                    {periodMode === 'day'
                      ? '近 7 日'
                      : periodMode === 'week'
                        ? '本周每日'
                        : '本月每日'}
                  </span>
                  <span className="truncate font-mono text-meta text-ink-3 tabular-nums">
                    {hoveredBar
                      ? `${hoveredBar.shortLabel} · ${formatCny(hoveredBar.netCents)} · ${hoveredBar.count}笔`
                      : summary.maxBarCents > 0
                        ? `峰值 ${formatCnyCompact(summary.maxBarCents)}`
                        : ''}
                  </span>
                </div>

                <div className="relative flex flex-1 min-h-0 items-end gap-[2px] pt-2 pb-0.5">
                  {summary.dailyAvgCents > 0 && summary.maxBarCents > 0 && periodMode !== 'day' && (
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
                        data-chart-bar="true"
                        aria-label={`${bar.shortLabel} ${formatCny(bar.netCents)}`}
                        className="expenses-trend-bar-btn group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end border-0 bg-transparent p-0"
                        onMouseEnter={() => setHoveredBarDate(bar.date)}
                        onClick={() => onBarClick(bar.date)}
                      >
                        <span
                          className="expenses-trend-bar w-full max-w-[16px] rounded-t-sm"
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

                {/* 独立绝对定位 X 轴刻度层：绝不截断多位数日期 */}
                <div className="relative h-[14px] flex-none select-none">
                  {summary.bars.map((bar, idx) => {
                    if (!bar.tickLabel) return null
                    const denseTicks = summary.bars.length > 14
                    const isEdgeStart = denseTicks && idx === 0
                    const isEdgeEnd = denseTicks && idx === summary.bars.length - 1
                    const posStyle = isEdgeStart
                      ? { left: 0 }
                      : isEdgeEnd
                        ? { right: 0 }
                        : { left: `${((idx + 0.5) / summary.bars.length) * 100}%` }
                    return (
                      <span
                        key={`t-${bar.date}`}
                        style={posStyle}
                        className={`absolute top-[1px] whitespace-nowrap font-mono text-meta leading-none text-ink-3 tabular-nums${
                          !isEdgeStart && !isEdgeEnd ? ' -translate-x-1/2' : ''
                        }`}
                      >
                        {bar.tickLabel}
                      </span>
                    )
                  })}
                </div>
              </div>
            </div>

            {/* 每日无框消费流水（日抬头细线 + 无框发丝线行） */}
            <div ref={listStageRef} className="flex flex-1 min-h-0 flex-col overflow-x-hidden">
            {dayGroups.length === 0 ? (
              <div data-fx-row="item" className="flex flex-1 min-h-[116px] flex-col items-center justify-center gap-2 py-6">
                <span className="text-xs text-ink-2">
                  {!loaded
                    ? '加载账单中…'
                    : snapshot.records.length === 0
                      ? '暂无消费记录，可点击「同步」或「补记」'
                      : '当前周期或筛选条件下无消费记录'}
                </span>
                {filterCategory || filterDate ? (
                  <UiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      setFilterTurn((p) => ({ seq: p.seq + 1, dir: -1 }))
                      setFilterCategory(null)
                      setFilterDate(null)
                    }}
                  >
                    清除筛选
                  </UiButton>
                ) : null}
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                {visibleDayGroups.map((group) => (
                  <div key={group.date} className="expenses-day-group flex flex-col">
                    <div data-fx-row="item" className="flex h-[22px] items-center justify-between gap-2 border-b border-line px-1 text-ctrl">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-ink-2">{group.dateLabel}</span>
                        <span className="text-meta text-ink-3 tabular-nums">{group.count}笔</span>
                      </div>
                      <span
                        className={`font-mono text-ctrl font-medium tabular-nums ${
                          group.netCents < 0 ? 'text-success' : 'text-ink-2'
                        }`}
                      >
                        {formatCny(group.netCents)}
                      </span>
                    </div>

                    <div className="flex flex-col">
                      {group.items.map((item) => {
                        const catName = resolveCategoryName(item)
                        const isUncat = catName === UNCATEGORIZED_LABEL
                        const catColor = resolveCategoryColor(catName)
                        const isEditingCat = editingRowRecord?.id === item.id
                        const isManual = item.source === 'manual'
                        const isFx = item.currency.toUpperCase() !== 'CNY'
                        const cnyDisplay = formatEffectiveCnyDisplay(item)
                        const isConfirmingDel = confirmDeleteId === item.id
                        const isEditingFx = fxEditingId === item.id

                        return (
                          <div
                            key={item.id}
                            data-fx-row="item"
                            data-expense-record-id={item.id}
                            className={`dhl-row-flat flex flex-col${
                              highlightedRecordId === item.id ? ' expense-row-jump-highlight' : ''
                            }`}
                          >
                            <div className="flex min-h-[36px] items-center justify-between gap-2 px-1 py-1 text-body">
                              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                                <span className="w-[38px] flex-none font-mono text-meta text-ink-3 tabular-nums">
                                  {item.time.slice(0, 5)}
                                </span>
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <div className="flex min-w-0 items-center gap-1">
                                    <span className="min-w-0 truncate font-medium text-ink">
                                      {item.merchant}
                                    </span>
                                    {isManual && (
                                      <span className="flex-none text-meta text-ink-3">
                                        {item.channel || '手动'}
                                      </span>
                                    )}
                                    {item.isRefund && (
                                      <span className="flex-none text-meta font-medium text-success">
                                        退
                                      </span>
                                    )}
                                  </div>
                                  {item.note && (
                                    <span className="min-w-0 truncate text-meta leading-tight text-ink-3">
                                      {item.note}
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className={`expenses-cat-trigger inline-flex h-5 flex-none items-center gap-1 rounded-full border-0 bg-transparent px-1.5 text-meta transition-colors hover:bg-[var(--hover)] cursor-pointer ${
                                    isUncat ? 'text-warning font-medium' : 'text-ink-2 hover:text-ink'
                                  }`}
                                  aria-expanded={isEditingCat}
                                  onClick={(e) => {
                                    setConfirmDeleteId(null)
                                    setFxEditingId(null)
                                    catAnchorRef.current = e.currentTarget
                                    setEditingRowRecord(isEditingCat ? null : item)
                                  }}
                                >
                                  <span
                                    className="h-1.5 w-1.5 flex-none rounded-full"
                                    style={{ background: catColor }}
                                    aria-hidden="true"
                                  />
                                  <span>{catName}</span>
                                </button>
                              </div>

                              <div className="flex flex-none items-center gap-1 whitespace-nowrap">
                                {isFx && (
                                  <span className="font-mono text-meta text-ink-3 tabular-nums">
                                    {formatOriginalCurrency(item.amountCents, item.currency)}
                                  </span>
                                )}
                                {isFx ? (
                                  <button
                                    type="button"
                                    className={`expenses-fx-trigger min-w-[64px] text-right font-mono text-body font-medium tabular-nums ${
                                      cnyDisplay.cents < 0 ? 'text-success' : 'text-ink'
                                    }`}
                                    aria-label={
                                      cnyDisplay.isCalibrated
                                        ? '修改已校准人民币入账金额'
                                        : '校准外币实付人民币金额'
                                    }
                                    title={
                                      cnyDisplay.isCalibrated
                                        ? '已校准实付，点击修改'
                                        : '点击校准实付人民币'
                                    }
                                    onClick={() => openFxEditor(item)}
                                  >
                                    {cnyDisplay.text}
                                  </button>
                                ) : (
                                  <span
                                    className={`min-w-[64px] text-right font-mono text-body font-medium tabular-nums ${
                                      cnyDisplay.cents < 0 ? 'text-success' : 'text-ink'
                                    }`}
                                  >
                                    {cnyDisplay.text}
                                  </span>
                                )}

                                {isConfirmingDel ? (
                                  <div className="flex items-center gap-0.5">
                                    <UiButton
                                      variant="danger"
                                      size="sm"
                                      onClick={() => void handleDeleteRecord(item)}
                                    >
                                      确认删
                                    </UiButton>
                                    <UiButton
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      aria-label="取消删除"
                                      onClick={() => setConfirmDeleteId(null)}
                                    >
                                      <Icon name="close" size={11} stroke={2} />
                                    </UiButton>
                                  </div>
                                ) : (
                                  <span className="dhl-row-hover-actions">
                                    {isManual && (
                                      <UiButton
                                        variant="ghost"
                                        size="sm"
                                        iconOnly
                                        aria-label="编辑此条补记"
                                        onClick={() => openEditManual(item)}
                                      >
                                        <Icon name="edit" size={11} stroke={1.85} />
                                      </UiButton>
                                    )}
                                    <UiButton
                                      variant="ghost"
                                      size="sm"
                                      iconOnly
                                      aria-label={isManual ? '删除此条补记' : '删除此条记录'}
                                      className="hover:!bg-danger-weak hover:!text-danger"
                                      onClick={() => {
                                        setEditingRowRecord(null)
                                        setFxEditingId(null)
                                        setConfirmDeleteId(item.id)
                                      }}
                                    >
                                      <Icon name="trash" size={11} stroke={1.85} />
                                    </UiButton>
                                  </span>
                                )}
                              </div>
                            </div>

                            {/* 外币实际入账人民币就地校准条 */}
                            {isEditingFx && (
                              <form
                                className="expenses-inline-drawer mx-1 mb-1.5 flex flex-wrap items-center gap-1.5 px-2 py-1"
                                onSubmit={(e) => void handleSubmitFx(e, item)}
                              >
                                <label
                                  htmlFor={`fx-cal-${item.id}`}
                                  className="text-meta text-ink-2 whitespace-nowrap"
                                >
                                  入账人民币
                                </label>
                                <input
                                  id={`fx-cal-${item.id}`}
                                  ref={fxInputRef}
                                  type="text"
                                  inputMode="decimal"
                                  value={fxDraft}
                                  onChange={(e) => {
                                    setFxDraft(e.target.value)
                                    if (fxError) setFxError(null)
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                      e.stopPropagation()
                                      setFxEditingId(null)
                                      setFxError(null)
                                    }
                                  }}
                                  placeholder="元（留空恢复估算）"
                                  aria-label="外币实际入账人民币金额"
                                  className="expenses-input w-[112px] font-mono tabular-nums"
                                />
                                <UiButton
                                  variant="primary"
                                  size="sm"
                                  type="submit"
                                  disabled={savingFx}
                                >
                                  {savingFx ? '保存中…' : '校准'}
                                </UiButton>
                                {cnyDisplay.isCalibrated && (
                                  <UiButton
                                    variant="ghost"
                                    size="sm"
                                    type="button"
                                    disabled={savingFx}
                                    onClick={() => void handleResetFx(item)}
                                  >
                                    恢复估算
                                  </UiButton>
                                )}
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  type="button"
                                  aria-label="取消校准"
                                  onClick={() => {
                                    setFxEditingId(null)
                                    setFxError(null)
                                  }}
                                >
                                  <Icon name="close" size={11} stroke={2} />
                                </UiButton>
                                {fxError && (
                                  <span
                                    role="alert"
                                    className="w-full text-meta text-[var(--danger-text,var(--danger))]"
                                  >
                                    {fxError}
                                  </span>
                                )}
                              </form>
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
          </>
        )}
      </div>
      <RbGradualBlur scrollRef={expensesScrollRef} />
      </div>

      {/* 共享防裁切「更多」菜单（CSV 导出 / 预算 / AI 分类） */}
      <IslandPopover
        open={moreMenuOpen}
        onClose={() => setMoreMenuOpen(false)}
        anchorRef={moreBtnRef}
        align="end"
        minWidth={172}
        maxWidth={220}
        ariaLabel="消费更多操作"
      >
        <IslandPopoverItem
          icon="sparkles"
          hint={uncategorizedCount > 0 ? `${uncategorizedCount} 笔` : undefined}
          disabled={classifying}
          onClick={() => {
            setMoreMenuOpen(false)
            void handleClassify()
          }}
        >
          AI 智能分类
        </IslandPopoverItem>
        <IslandPopoverItem
          icon="sliders"
          hint={hasMonthlyBudget ? formatCnyCompact(snapshot.monthlyBudgetCents!) : undefined}
          onClick={() => {
            setMoreMenuOpen(false)
            if (viewMode === 'subscriptions') setViewMode('month')
            setBudgetEditing(true)
          }}
        >
          {hasMonthlyBudget ? '修改月度预算' : '设置月度预算'}
        </IslandPopoverItem>
        <IslandPopoverSeparator />
        <IslandPopoverItem
          icon="download"
          hint={`${summary.txCount} 笔`}
          disabled={exporting}
          onClick={() =>
            void handleExportCsv('range', summary.range.start, summary.range.end)
          }
        >
          导出当前周期 CSV
        </IslandPopoverItem>
        <IslandPopoverItem
          icon="download"
          hint={`${snapshot.records.length} 笔`}
          disabled={exporting}
          onClick={() => void handleExportCsv('all')}
        >
          导出全部账单 CSV
        </IslandPopoverItem>
      </IslandPopover>

      {/* 防裁切分类选择气泡（Portal 至 body，底行自动向上翻转） */}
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
                  className={`flex h-6 items-center justify-center gap-1 rounded-inner border-0 px-1 text-ctrl transition-colors cursor-pointer ${
                    activeCat
                      ? 'bg-[var(--glass-selected-bg)] font-semibold text-ink'
                      : 'bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                  }`}
                  onClick={() => void handleUpdateCategory(editingRowRecord, cat)}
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
      </IslandPopover>
    </div>
  )
}
