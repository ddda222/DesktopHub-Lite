import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type {
  ChangeEvent,
  FormEvent,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import { resolveDirectionalNavDir, type DirectionalNavDir } from '@/lib/directionalDeepList'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import {
  IslandPopover,
  IslandPopoverItem,
  IslandPopoverSeparator
} from '@/components/IslandPopover'
import SlidingTabs from '@/components/SlidingTabs'
import { ThemedSelect } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { RbGradualBlur, RbSpringCheck } from '@/components/rb'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowTitle,
  QuietSwapLabel
} from '@/components/quiet/QuietRow'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import type { QuietMenuItem } from '@/components/quiet/types'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import { QuietPreviewSheet } from '@/components/quiet/QuietPreviewSheet'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { invokeHost } from '@/lib/desktop/desktop'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
import { useReducedMotion } from '@/store'
import { setIslandPageStatus } from '../island/pageStatus'
import {
  computeCycleStatus,
  CYCLE_MODE_OPTIONS,
  filterStickyArchives,
  formatArchiveTime,
  formatStickyReportText,
  WEEKDAY_OPTIONS,
  weekdayShort
} from './stickyCycle'
import type { CycleMode, StickyArchiveRecord, StickyCategory, StickyNoteItem } from './stickyTypes'
import { useStickyNotes } from './useStickyNotes'
import '@/components/quiet/quiet-calm.css'
import './sticky.css'

export interface StickyNotesViewProps {
  /** 独立钉屏便利贴窗口模式（隐藏「返回灵动岛」与「再钉一窗」冗余项）。 */
  standalone?: boolean
  /** 作为灵动岛主导航第 7 页常驻展示时隐藏冗余关闭按钮。 */
  embedded?: boolean
  /** 独立窗口初始锁定的类别 ID（支持窗口内仍可切换类别）。 */
  initialCategoryId?: string | null
  /** 独立窗口只读查看某条历史归档时传入的归档 ID。 */
  initialArchiveId?: string | null
  /** 内容阅读浅色覆盖（仅保留亮色主题支持）。 */
  readerTheme?: 'auto' | 'light'
  onClose?: () => void
  onHeadingChange?: (title: string) => void
}

export interface StickyNotesViewHandle {
  persistNow: () => Promise<boolean>
  hasDirty: boolean
}

interface StickyRowMenuState {
  itemId: string
  index: number
  fromButton: boolean
  anchorEl: HTMLElement | null
  anchorPoint: { x: number; y: number } | null
}

function makeItem(text = ''): StickyNoteItem {
  const now = Date.now()
  return {
    id: `it-${now}-${Math.random().toString(36).slice(2, 7)}`,
    text,
    done: false,
    note: '',
    createdAt: now,
    updatedAt: now
  }
}

function countNonEmptyItems(cat: StickyCategory): number {
  let total = 0
  for (const item of cat.items) {
    if (item.text.trim()) total += 1
  }
  return total
}

function formatItemTimestamp(item: StickyNoteItem): string {
  const ts = item.updatedAt || item.createdAt
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${m}/${day} ${hh}:${mm}`
}

function autoSizeTextarea(el: HTMLTextAreaElement): void {
  if (el.closest('.island-hit-area.moving, .island.is-collapsing')) return
  const currentHeight = el.offsetHeight
  const border = currentHeight - el.clientHeight
  const prevInline = el.style.height
  el.style.height = 'auto'
  const nextHeight = Math.max(22, el.scrollHeight + border)
  if (Math.abs(nextHeight - currentHeight) < 1 && prevInline) {
    el.style.height = prevInline
    return
  }
  el.style.height = `${nextHeight}px`
}

/** 当前期行尾短时间：今天只显示 HH:mm，其余显示 MM/DD（完整时间放 title） */
function formatItemShort(item: StickyNoteItem): string {
  const ts = item.updatedAt || item.createdAt
  if (!ts || ts <= 0) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  if (d.toDateString() === now.toDateString()) {
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

/** 当前期行不使用整行激活（行内 textarea 直接编辑） */
function noopActivate(): void {}

function formatArchiveShort(ts: number): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

interface StickyArchiveItemsProps {
  /** 备注展开键前缀（ro: 只读独立窗 / arc: 历史侧板） */
  keyPrefix: string
  items: ReadonlyArray<StickyNoteItem>
  expandedNoteIds: ReadonlySet<string>
  onToggleNote: (key: string) => void
  className: string
}

/** 归档条目只读清单：历史预览侧板与独立窗只读归档共用（类名 archive-items / archive-readonly-list 保留划词能力）。 */
function StickyArchiveItems({ keyPrefix, items, expandedNoteIds, onToggleNote, className }: StickyArchiveItemsProps) {
  return (
    <ol className={`sticky-archive-items list-none m-0 p-0 flex flex-col ${className}`}>
      {items.map((item, idx) => {
        const noteKey = `${keyPrefix}:${item.id}`
        const noteExpanded = expandedNoteIds.has(noteKey)
        const ts = formatItemTimestamp(item)
        const note = item.note?.trim() ? item.note : ''
        return (
          <li key={item.id} className="history-item-card">
            <span className="history-item-num tnum" aria-hidden="true">
              {idx + 1}.
            </span>
            <div className="history-item-body min-w-0">
              <div className="history-item-head">
                <span className={`history-item-title min-w-0${item.done ? ' is-done' : ''}`}>
                  {item.text || '（空条目）'}
                  {item.done && <span className="sr-only">（已完成）</span>}
                </span>
                {ts && <span className="history-time-text tnum">{ts}</span>}
              </div>
              {note && (
                <p
                  className={`history-item-note m-0${noteExpanded ? ' is-expanded' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-expanded={noteExpanded}
                  onClick={() => onToggleNote(noteKey)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      e.stopPropagation()
                      onToggleNote(noteKey)
                    }
                  }}
                >
                  {note}
                </p>
              )}
            </div>
          </li>
        )
      })}
    </ol>
  )
}

const StickyNotesView = forwardRef<StickyNotesViewHandle, StickyNotesViewProps>(
  function StickyNotesView(
    {
      standalone = false,
      embedded = false,
      initialCategoryId = null,
      initialArchiveId = null,
      readerTheme = 'auto',
      onClose,
      onHeadingChange
    },
    ref
  ) {
    const {
      store,
      loading,
      saving,
      hasDirty,
      syncError,
      mutateStore,
      persistNow,
      archiveCategory,
      deleteArchive,
      openPinnedWindow
    } = useStickyNotes()

    useImperativeHandle(
      ref,
      () => ({
        persistNow,
        hasDirty
      }),
      [persistNow, hasDirty]
    )

    const [selectedCategoryId, setSelectedCategoryId] = useState<string>(() => {
      if (initialCategoryId && store.categories.some((c) => c.id === initialCategoryId)) {
        return initialCategoryId
      }
      return store.activeCategoryId || store.categories[0]?.id || initialCategoryId || ''
    })
    const [lockedArchiveId, setLockedArchiveId] = useState<string | null>(initialArchiveId || null)
    const [viewTab, setViewTab] = useState<'current' | 'history'>('current')
    const [categoryTurn, setCategoryTurn] = useState<{ seq: number; dir: DirectionalNavDir }>({
      seq: 0,
      dir: 1
    })
    const reducedMotion = useReducedMotion()
    const bodyStageRef = useRef<HTMLDivElement | null>(null)
    const viewTabDir = useDirectionalTabDir(viewTab, ['current', 'history'] as const)
    const bodyMotion = useListDirectionalSignal(
      viewTab,
      viewTabDir,
      categoryTurn.seq,
      categoryTurn.dir
    )
    useDirectionalStagger(bodyStageRef, {
      activeKey: bodyMotion.activeKey,
      dir: bodyMotion.dir,
      reducedMotion,
      animateOnMount: standalone,
      replayWhenReady: true
    })
    const [showCycleEditor, setShowCycleEditor] = useState(false)
    const [showArchiveBar, setShowArchiveBar] = useState(false)
    const [archiveTitleDraft, setArchiveTitleDraft] = useState('')
    const [keepUnfinished, setKeepUnfinished] = useState(false)
    const [archiving, setArchiving] = useState(false)
    const [historyQuery, setHistoryQuery] = useState('')
    const [historySel, setHistorySel] = useState(0)
    const [historyPreviewOpen, setHistoryPreviewOpen] = useState(false)
    const [copiedArchiveId, setCopiedArchiveId] = useState<string | null>(null)
    const [previewStatus, setPreviewStatus] = useState<string | null>(null)
    const [archiveMenu, setArchiveMenu] = useState<{ archiveId: string; point: { x: number; y: number } | null } | null>(null)
    const archiveMenuAnchorRef = useRef<HTMLElement | null>(null)
    const historySearchRef = useRef<HTMLInputElement | null>(null)
    const archiveCopyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const previewStatusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const [expandedHistoryNoteIds, setExpandedHistoryNoteIds] = useState<Set<string>>(() => new Set())
    const [confirmDeleteArchiveId, setConfirmDeleteArchiveId] = useState<string | null>(null)
    const [openNoteItemIds, setOpenNoteItemIds] = useState<Set<string>>(() => new Set())

    // 根容器与列表 DOM 引用
    const workspaceRef = useRef<HTMLElement | null>(null)
    const numberedListRef = useRef<HTMLOListElement | null>(null)
    const itemsScrollRef = useRef<HTMLDivElement | null>(null)
    const archiveScrollRef = useRef<HTMLUListElement | null>(null)
    const catMenuBtnRef = useRef<HTMLButtonElement | null>(null)
    const rowMenuAnchorRef = useRef<HTMLElement | null>(null)
    const addCategoryInputRef = useRef<HTMLInputElement | null>(null)
    const renameBarRef = useRef<HTMLDivElement | null>(null)
    const renameCategoryInputRef = useRef<HTMLInputElement | null>(null)
    const quickAddInputRef = useRef<HTMLInputElement | null>(null)
    const archiveTitleInputRef = useRef<HTMLInputElement | null>(null)

    // 类别管理内联状态
    const [catMenuOpen, setCatMenuOpen] = useState(false)
    const [addingCategory, setAddingCategory] = useState(false)
    const [newCategoryName, setNewCategoryName] = useState('')
    const cancelAddCategoryGuardRef = useRef(false)
    const [renamingCategoryId, setRenamingCategoryId] = useState<string | null>(null)
    const [renameDraft, setRenameDraft] = useState('')
    const [confirmDeleteCategory, setConfirmDeleteCategory] = useState(false)

    // 新节点草稿
    const [newMsWeekday, setNewMsWeekday] = useState<number>(3)
    const [newMsTime, setNewMsTime] = useState('15:00')
    const [newMsLabel, setNewMsLabel] = useState('')

    // 列表底部就地新增
    const [quickAddDraft, setQuickAddDraft] = useState('')

    // 轻反馈
    const [copiedNotice, setCopiedNotice] = useState(false)
    const [inlineBanner, setInlineBanner] = useState('')
    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

    // Textarea DOM maps
    const itemInputRefs = useRef(new Map<string, HTMLTextAreaElement>())
    const remarkInputRefs = useRef(new Map<string, HTMLTextAreaElement>())
    const resizeRafIdRef = useRef(0)

    // 同步当前选中类别
    useEffect(() => {
      const cats = store.categories
      if (!cats.length) return
      setSelectedCategoryId((prev) => {
        if (prev && cats.some((c) => c.id === prev)) return prev
        return (
          (initialCategoryId && cats.some((c) => c.id === initialCategoryId)
            ? initialCategoryId
            : store.activeCategoryId) || cats[0].id
        )
      })
    }, [store.categories, store.activeCategoryId, initialCategoryId])

    const activeCategory = useMemo<StickyCategory | null>(() => {
      const cats = store.categories
      return cats.find((c) => c.id === selectedCategoryId) ?? cats[0] ?? null
    }, [store.categories, selectedCategoryId])

    const activeCategoryRef = useRef<StickyCategory | null>(activeCategory)
    activeCategoryRef.current = activeCategory

    // 更新灵动岛页面状态
    useEffect(() => {
      if (standalone) return
      const items = activeCategory?.items.filter((item) => item.text.trim().length > 0) ?? []
      const done = items.filter((item) => item.done).length
      setIslandPageStatus(
        'sticky',
        items.length ? `${items.length} 条 · 已完成 ${done}` : '',
        `${done}/${items.length}`
      )
    }, [standalone, activeCategory])

    const lockedArchive = useMemo<StickyArchiveRecord | null>(() => {
      if (!lockedArchiveId || !activeCategory) return null
      return activeCategory.archives.find((a) => a.id === lockedArchiveId) ?? null
    }, [lockedArchiveId, activeCategory])

    const cycleStatus = useMemo(
      () => (activeCategory ? computeCycleStatus(activeCategory) : null),
      [activeCategory]
    )

    const filteredArchives = useMemo(
      () => (activeCategory ? filterStickyArchives(activeCategory.archives, historyQuery) : []),
      [activeCategory, historyQuery]
    )
    const currentItems = useMemo(() => activeCategory?.items ?? [], [activeCategory?.items])
    const [activeItemIndex, setActiveItemIndex] = useState(0)
    const itemsProgressiveLimit = useProgressiveRows(itemsScrollRef, {
      count: viewTab === 'current' && !lockedArchive ? currentItems.length : 0,
      activeIndex: activeItemIndex,
      resetKey: `items:${activeCategory?.id ?? ''}:${viewTab}`
    })
    const displayedItems = useMemo(
      () => currentItems.slice(0, itemsProgressiveLimit),
      [currentItems, itemsProgressiveLimit]
    )
    const displayedItemOffset = 0
    const displayedItemOffsetRef = useRef(displayedItemOffset)
    displayedItemOffsetRef.current = displayedItemOffset
    const archivesProgressiveLimit = useProgressiveRows(archiveScrollRef, {
      count: viewTab === 'history' && !lockedArchive ? filteredArchives.length : 0,
      activeIndex: historySel,
      resetKey: `archives:${activeCategory?.id ?? ''}:${historyQuery}`
    })
    const displayedArchives = useMemo(
      () => filteredArchives.slice(0, archivesProgressiveLimit),
      [filteredArchives, archivesProgressiveLimit]
    )
    const showDelayedLoading = useDelayedLoading(loading)
    const noteElasticDelete = useElasticDelete(
      numberedListRef,
      '.note-row',
      reducedMotion,
      `${activeCategory?.id ?? ''}:${currentItems.length}`
    )

    const hasNonEmptyItems = useMemo(
      () => Boolean(activeCategory?.items.some((item) => item.text.trim().length > 0)),
      [activeCategory]
    )

    const shortRangeLabel = useMemo(
    () => (cycleStatus ? cycleStatus.rangeLabel.replace(/^(本周|双周|今日)\s*·\s*/, '') : ''),
    [cycleStatus]
  )
  const compactCycleLine = useMemo(() => {
      if (!cycleStatus) return ''
      const shortRange = shortRangeLabel
      const milestone = cycleStatus.nextMilestoneLabel.replace(
        /^(周[一二三四五六日])(\d{2}:\d{2})/,
        '$1 $2'
      )
      return milestone ? `${shortRange} · ${milestone}` : shortRange
    }, [cycleStatus, shortRangeLabel])

    useEffect(() => {
      onHeadingChange?.(lockedArchive?.title || activeCategory?.name || '周期便签')
    }, [activeCategory?.name, lockedArchive?.title, onHeadingChange])

    // 独立钉屏窗内切换类别或退出历史归档视图时，同步更新后端 StickyWindowTargets 映射
    const prevTargetRef = useRef<{ catId: string; arcId: string | null } | null>(null)
    useEffect(() => {
      if (!prevTargetRef.current) {
        prevTargetRef.current = { catId: selectedCategoryId, arcId: lockedArchiveId }
        return
      }
      if (
        prevTargetRef.current.catId === selectedCategoryId &&
        prevTargetRef.current.arcId === lockedArchiveId
      ) {
        return
      }
      prevTargetRef.current = { catId: selectedCategoryId, arcId: lockedArchiveId }
      if (!standalone || !selectedCategoryId) return
      void invokeHost('update_sticky_note_window_target', {
        categoryId: selectedCategoryId,
        archiveId: lockedArchiveId || null
      }).catch(() => {})
    }, [standalone, selectedCategoryId, lockedArchiveId])

    const flashBanner = useCallback((msg: string): void => {
      setInlineBanner(msg)
      clearTimeout(bannerTimerRef.current)
      bannerTimerRef.current = setTimeout(() => {
        setInlineBanner('')
      }, 2600)
    }, [])

    const stickyDeferredResizeRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const passiveFocusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const pendingAutoSizeElsRef = useRef(new Set<HTMLTextAreaElement>())
    const pendingForceResetRef = useRef(false)

    const markTextareaActiveEditing = useCallback((el: HTMLTextAreaElement): void => {
      el.dataset.stickyPassiveFocus = 'false'
      clearTimeout(passiveFocusTimerRef.current)
      passiveFocusTimerRef.current = setTimeout(() => {
        el.dataset.stickyPassiveFocus = 'true'
      }, 4000)
    }, [])

    /**
     * 批量测高并回写 textarea 高度：
     * - 首次挂载（无内联 height）时先统一只读 offsetHeight/clientHeight/scrollHeight 再按需回写，零强制同步回流；
     * - 仅在容器宽度确实变化（forceReset=true）且元素已有内联 height 时才执行一次批量 auto 重置与重测。
     */
    const flushAutoSizeBatch = useCallback((els: HTMLTextAreaElement[], forceReset: boolean): void => {
      if (els.length === 0) return
      const connected = els.filter((el) => el.isConnected)
      if (connected.length === 0) return

      // Phase 1：纯读阶段（绝不在读之前写样式）
      const metrics = connected.map((el) => {
        const offsetH = el.offsetHeight
        const border = offsetH - el.clientHeight
        const hasInline = Boolean(el.style.height)
        return {
          el,
          offsetH,
          border,
          hasInline,
          scrollH: hasInline && forceReset ? 0 : el.scrollHeight
        }
      })

      const needReset: typeof metrics = []
      const directWrites: Array<{ el: HTMLTextAreaElement; nextH: number }> = []
      for (const m of metrics) {
        if (m.hasInline && forceReset) {
          needReset.push(m)
        } else {
          const nextH = Math.max(22, m.scrollH + m.border)
          if (Math.abs(nextH - m.offsetH) >= 1) {
            directWrites.push({ el: m.el, nextH })
          }
        }
      }

      // Phase 2：写入无需 auto 重置的项（通常涵盖首帧 100% 挂载）
      for (const w of directWrites) {
        w.el.style.height = `${w.nextH}px`
      }

      // Phase 3：仅在容器宽度变化时对已有内联高度的 textarea 执行一次合并重置与批量重测
      if (needReset.length > 0) {
        for (const m of needReset) m.el.style.height = 'auto'
        const nextHeights = needReset.map((m) => Math.max(22, m.el.scrollHeight + m.border))
        for (let i = 0; i < needReset.length; i += 1) {
          const nextH = nextHeights[i]
          if (Math.abs(nextH - needReset[i].offsetH) >= 1 || !needReset[i].el.style.height) {
            needReset[i].el.style.height = `${nextH}px`
          }
        }
      }
    }, [])

    const scheduleAutoSizePending = useCallback(
      (all = false, forceReset = false): void => {
        if (all) {
          for (const el of itemInputRefs.current.values()) pendingAutoSizeElsRef.current.add(el)
          for (const el of remarkInputRefs.current.values()) pendingAutoSizeElsRef.current.add(el)
        }
        if (forceReset) pendingForceResetRef.current = true
        if (resizeRafIdRef.current) return
        resizeRafIdRef.current = requestAnimationFrame(() => {
          resizeRafIdRef.current = 0
          // 灵动岛展开/收起弹簧飞行期跳过强制同步回流，延后一次补测
          if (workspaceRef.current?.closest('.island-hit-area.moving, .island.is-collapsing')) {
            clearTimeout(stickyDeferredResizeRef.current)
            stickyDeferredResizeRef.current = setTimeout(() => scheduleAutoSizePending(false, false), 260)
            return
          }
          const batch = Array.from(pendingAutoSizeElsRef.current)
          const doReset = pendingForceResetRef.current
          pendingAutoSizeElsRef.current.clear()
          pendingForceResetRef.current = false
          flushAutoSizeBatch(batch, doReset)
        })
      },
      [flushAutoSizeBatch]
    )

    const scheduleAutoSizeAll = useCallback(
      (forceReset = false): void => {
        scheduleAutoSizePending(true, forceReset)
      },
      [scheduleAutoSizePending]
    )

    useEffect(() => {
      setActiveItemIndex(0)
      scheduleAutoSizeAll(false)
    }, [activeCategory?.id, viewTab, scheduleAutoSizeAll])

    const lastWorkspaceWidthRef = useRef<number>(-1)

    useEffect(() => {
      let observer: ResizeObserver | null = null
      if (typeof ResizeObserver !== 'undefined' && workspaceRef.current) {
        observer = new ResizeObserver((entries) => {
          const entry = entries[entries.length - 1]
          const w = Math.round(entry ? entry.contentRect.width : (workspaceRef.current?.clientWidth ?? 0))
          if (w <= 0) return
          if (lastWorkspaceWidthRef.current < 0) {
            // 首次回调仅记录基准宽度，避免与初始挂载测高重复触发
            lastWorkspaceWidthRef.current = w
            return
          }
          if (w === lastWorkspaceWidthRef.current) return
          lastWorkspaceWidthRef.current = w
          scheduleAutoSizeAll(true)
        })
        observer.observe(workspaceRef.current)
      }
      return () => {
        observer?.disconnect()
      }
    }, [scheduleAutoSizeAll])

    const itemRefCallbacksRef = useRef(new Map<string, (el: HTMLTextAreaElement | null) => void>())
    const remarkRefCallbacksRef = useRef(new Map<string, (el: HTMLTextAreaElement | null) => void>())

    // 挂载 ref 仅入队合并至单次 rAF 批处理，彻底消除 React commit 期间逐项同步回流
    const getItemRefCallback = useCallback(
      (id: string) => {
        let cb = itemRefCallbacksRef.current.get(id)
        if (!cb) {
          cb = (el: HTMLTextAreaElement | null) => {
            if (el) {
              if (itemInputRefs.current.get(id) === el) return
              itemInputRefs.current.set(id, el)
              pendingAutoSizeElsRef.current.add(el)
              scheduleAutoSizePending(false, false)
            } else {
              const prev = itemInputRefs.current.get(id)
              if (prev) pendingAutoSizeElsRef.current.delete(prev)
              itemInputRefs.current.delete(id)
              itemRefCallbacksRef.current.delete(id)
            }
          }
          itemRefCallbacksRef.current.set(id, cb)
        }
        return cb
      },
      [scheduleAutoSizePending]
    )

    const getRemarkRefCallback = useCallback(
      (id: string) => {
        let cb = remarkRefCallbacksRef.current.get(id)
        if (!cb) {
          cb = (el: HTMLTextAreaElement | null) => {
            if (el) {
              if (remarkInputRefs.current.get(id) === el) return
              remarkInputRefs.current.set(id, el)
              pendingAutoSizeElsRef.current.add(el)
              scheduleAutoSizePending(false, false)
            } else {
              const prev = remarkInputRefs.current.get(id)
              if (prev) pendingAutoSizeElsRef.current.delete(prev)
              remarkInputRefs.current.delete(id)
              remarkRefCallbacksRef.current.delete(id)
            }
          }
          remarkRefCallbacksRef.current.set(id, cb)
        }
        return cb
      },
      [scheduleAutoSizePending]
    )

    const focusItem = useCallback((id: string): void => {
      requestAnimationFrame(() => {
        const el = itemInputRefs.current.get(id)
        if (el) {
          el.focus()
          el.setSelectionRange(el.value.length, el.value.length)
          autoSizeTextarea(el)
        }
      })
    }, [])

    /**
     * 焦点交还：侧板或内联条关闭时会卸载当前活动元素，焦点若停留在其中会掉到 body，
     * 灵动岛键盘（Esc 收起、Alt+数字/方向键）与列表导航随之失灵。这里在同步与下一帧各补一次。
     */
    const restoreFocusTo = useCallback(
      (getTarget: () => HTMLElement | null, unmountingEl?: HTMLElement | null): void => {
        const restore = () => {
          const target = getTarget()
          if (!target || !target.isConnected) return
          const activeEl = document.activeElement
          const lost = !activeEl || activeEl === document.body || !activeEl.isConnected
          const inPane = Boolean(activeEl?.closest?.('.quiet-pv-pane'))
          const inUnmounting = Boolean(unmountingEl && activeEl && unmountingEl.contains(activeEl))
          if (lost || inPane || inUnmounting) target.focus({ preventScroll: true })
        }
        restore()
        requestAnimationFrame(restore)
      },
      []
    )

    const getRenameReturnTarget = useCallback((): HTMLElement | null => {
      const candidates: Array<HTMLElement | null | undefined> = [
        catMenuBtnRef.current,
        workspaceRef.current?.querySelector<HTMLElement>('.cat-tab.is-active, .cat-tab'),
        archiveScrollRef.current,
        quickAddInputRef.current,
        workspaceRef.current?.querySelector<HTMLElement>('button, input, textarea')
      ]
      return candidates.find((el): el is HTMLElement => Boolean(el && el.isConnected)) ?? null
    }, [])

    /* ---------- 类别管理 ---------- */

    const selectCategory = useCallback(
      (id: string): void => {
        const currentId = activeCategoryRef.current?.id
        if (currentId && currentId !== id) {
          const order = store.categories.map((c) => c.id)
          const dir = resolveDirectionalNavDir(order, currentId, id, 1)
          setCategoryTurn((p) => ({ seq: p.seq + 1, dir }))
        }
        setSelectedCategoryId(id)
        setLockedArchiveId(null)
        setShowArchiveBar(false)
        setShowCycleEditor(false)
        setConfirmDeleteCategory(false)
        setHistoryQuery('')
        setConfirmDeleteArchiveId(null)
        setHistorySel(0)
        setHistoryPreviewOpen(false)
        setArchiveMenu(null)
        setExpandedHistoryNoteIds(new Set())
        setOpenNoteItemIds(new Set())
        if (!standalone && store.activeCategoryId !== id) {
          mutateStore(
            (prev) => ({ ...prev, activeCategoryId: id }),
            { immediate: true, activeChanged: true }
          )
        }
      },
      [standalone, store.activeCategoryId, store.categories, mutateStore]
    )

    const switchViewTab = useCallback((tab: 'current' | 'history'): void => {
      setViewTab(tab)
      setConfirmDeleteArchiveId(null)
      setShowArchiveBar(false)
      setHistoryPreviewOpen(false)
      setArchiveMenu(null)
    }, [])

    const startAddCategory = useCallback((): void => {
      cancelAddCategoryGuardRef.current = false
      setAddingCategory(true)
      setNewCategoryName('')
      requestAnimationFrame(() => {
        addCategoryInputRef.current?.focus()
      })
    }, [])

    const cancelAddCategory = useCallback((): void => {
      cancelAddCategoryGuardRef.current = true
      setNewCategoryName('')
      setAddingCategory(false)
    }, [])

    const commitAddCategory = useCallback((): void => {
      if (cancelAddCategoryGuardRef.current || !addingCategory) {
        cancelAddCategoryGuardRef.current = false
        return
      }
      const name = newCategoryName.trim()
      setAddingCategory(false)
      setNewCategoryName('')
      if (!name) return
      const now = Date.now()
      const created: StickyCategory = {
        id: `cat-${now}-${Math.random().toString(36).slice(2, 6)}`,
        name: name.slice(0, 30),
        cycle: {
          mode: 'none',
          archiveWeekday: 2,
          archiveTime: '22:00',
          milestones: []
        },
        periodStartedAt: now,
        items: [],
        archives: []
      }
      mutateStore(
        (prev) => ({
          ...prev,
          activeCategoryId: standalone ? prev.activeCategoryId : created.id,
          categories: [...prev.categories, created]
        }),
        { immediate: true, categoryId: created.id, activeChanged: !standalone }
      )
      setSelectedCategoryId(created.id)
    }, [addingCategory, newCategoryName, standalone, mutateStore])

    const startRenameCategory = useCallback((): void => {
      const cat = activeCategoryRef.current
      if (!cat) return
      setRenamingCategoryId(cat.id)
      setRenameDraft(cat.name)
      requestAnimationFrame(() => {
        renameCategoryInputRef.current?.focus()
      })
    }, [])

    const beginRenameCategory = useCallback(
      (id: string): void => {
        const cat = store.categories.find((c) => c.id === id) ?? activeCategoryRef.current
        if (!cat) return
        setSelectedCategoryId(cat.id)
        setLockedArchiveId(null)
        setShowArchiveBar(false)
        setShowCycleEditor(false)
        setConfirmDeleteCategory(false)
        setRenamingCategoryId(cat.id)
        setRenameDraft(cat.name)
        requestAnimationFrame(() => {
          renameCategoryInputRef.current?.focus()
        })
      },
      [store.categories]
    )

    const cancelRenameCategory = useCallback((): void => {
      const bar = renameBarRef.current
      setRenamingCategoryId(null)
      restoreFocusTo(getRenameReturnTarget, bar)
    }, [restoreFocusTo, getRenameReturnTarget])

    const commitRenameCategory = useCallback((): void => {
      const id = renamingCategoryId
      const bar = renameBarRef.current
      setRenamingCategoryId(null)
      if (id) {
        const name = renameDraft.trim()
        if (name) {
          const trimmed = name.slice(0, 30)
          mutateStore(
            (prev) => ({
              ...prev,
              categories: prev.categories.map((c) => (c.id === id ? { ...c, name: trimmed } : c))
            }),
            { immediate: true, categoryId: id }
          )
        }
      }
      restoreFocusTo(getRenameReturnTarget, bar)
    }, [renamingCategoryId, renameDraft, mutateStore, restoreFocusTo, getRenameReturnTarget])

    const removeActiveCategory = useCallback((): void => {
      const cat = activeCategoryRef.current
      if (!cat || store.categories.length <= 1) return
      setConfirmDeleteCategory(false)
      const remaining = store.categories.filter((c) => c.id !== cat.id)
      const fallback = remaining[0]
      if (!fallback) return
      setSelectedCategoryId(fallback.id)
      mutateStore(
        (prev) => {
          const nextCats = prev.categories.filter((c) => c.id !== cat.id)
          const fb = nextCats[0]
          return {
            ...prev,
            activeCategoryId: fb ? fb.id : '',
            categories: nextCats
          }
        },
        { immediate: true, deletedCategoryId: cat.id, activeChanged: true }
      )
      flashBanner(`已删除类别「${cat.name}」`)
    }, [store.categories, mutateStore, flashBanner])

    /* ---------- 1. 2. 3. 编号条目编辑 ---------- */

    const addNewItem = useCallback(
      (afterIndex?: number): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        const created = makeItem('')
        const insertedIdx =
          afterIndex === undefined || afterIndex >= cat.items.length - 1
            ? cat.items.length
            : afterIndex + 1
        setActiveItemIndex(insertedIdx)
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) => {
              if (c.id !== cat.id) return c
              const nextItems = [...c.items]
              if (afterIndex === undefined || afterIndex >= nextItems.length - 1) {
                nextItems.push(created)
              } else {
                nextItems.splice(afterIndex + 1, 0, created)
              }
              return { ...c, items: nextItems }
            })
          }),
          { categoryId: cat.id }
        )
        focusItem(created.id)
        requestAnimationFrame(() => {
          itemInputRefs.current.get(created.id)?.closest('.note-row')?.scrollIntoView({ block: 'nearest' })
        })
      },
      [mutateStore, focusItem]
    )

    const commitQuickAdd = useCallback(
      (e?: FormEvent): void => {
        e?.preventDefault()
        const cat = activeCategoryRef.current
        const text = quickAddDraft.trim()
        if (!cat || !text) return
        const created = makeItem(text)
        setActiveItemIndex(cat.items.length)
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id ? { ...c, items: [...c.items, created] } : c
            )
          }),
          { categoryId: cat.id }
        )
        setQuickAddDraft('')
        requestAnimationFrame(() => {
          itemInputRefs.current.get(created.id)?.closest('.note-row')?.scrollIntoView({ block: 'nearest' })
          quickAddInputRef.current?.focus()
        })
      },
      [quickAddDraft, mutateStore]
    )

    const onQuickAddKeydown = useCallback(
      (event: ReactKeyboardEvent<HTMLInputElement>): void => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key !== 'Enter') return
        event.preventDefault()
        commitQuickAdd()
      },
      [commitQuickAdd]
    )

    const onItemInput = useCallback(
      (itemId: string, event: ChangeEvent<HTMLTextAreaElement>): void => {
        const el = event.target
        const val = el.value
        const catId = activeCategoryRef.current?.id
        if (!catId) return
        autoSizeTextarea(el)
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === catId
                ? {
                    ...c,
                    items: c.items.map((it) =>
                      it.id === itemId ? { ...it, text: val, updatedAt: Date.now() } : it
                    )
                  }
                : c
            )
          }),
          { categoryId: catId }
        )
      },
      [mutateStore]
    )

    const removeItem = useCallback(
      (idx: number): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        const target = cat.items[idx]
        if (!target) return
        const prevId = cat.items[Math.max(0, idx - 1)]?.id
        void noteElasticDelete.runElasticDelete(target.id, () => {
          mutateStore(
            (prev) => ({
              ...prev,
              categories: prev.categories.map((c) => {
                if (c.id !== cat.id) return c
                const nextItems = c.items.filter((it) => it.id !== target.id)
                return { ...c, items: nextItems }
              })
            }),
            { immediate: true, categoryId: cat.id }
          )
          if (prevId && prevId !== target.id) focusItem(prevId)
        })
      },
      [mutateStore, focusItem, noteElasticDelete]
    )

    const onItemKeydown = useCallback(
      (event: ReactKeyboardEvent<HTMLTextAreaElement>, idx: number, item: StickyNoteItem): void => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          addNewItem(idx)
          return
        }
        if (
          event.key === 'Backspace' &&
          !item.text &&
          !item.note &&
          (activeCategoryRef.current?.items.length ?? 0) > 1
        ) {
          event.preventDefault()
          removeItem(idx)
        }
      },
      [addNewItem, removeItem]
    )

    const toggleItemDone = useCallback(
      (itemId: string): void => {
        const catId = activeCategoryRef.current?.id
        if (!catId) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === catId
                ? {
                    ...c,
                    items: c.items.map((it) =>
                      it.id === itemId ? { ...it, done: !it.done, updatedAt: Date.now() } : it
                    )
                  }
                : c
            )
          }),
          { immediate: true, categoryId: catId }
        )
      },
      [mutateStore]
    )

    const moveItem = useCallback(
      (idx: number, delta: -1 | 1): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        const target = idx + delta
        if (target < 0 || target >= cat.items.length) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) => {
              if (c.id !== cat.id) return c
              const nextItems = [...c.items]
              const [moved] = nextItems.splice(idx, 1)
              if (moved) nextItems.splice(target, 0, moved)
              return { ...c, items: nextItems }
            })
          }),
          { immediate: true, categoryId: cat.id }
        )
      },
      [mutateStore]
    )

    const onItemNoteInput = useCallback(
      (itemId: string, event: ChangeEvent<HTMLTextAreaElement>): void => {
        const el = event.target
        const val = el.value
        const catId = activeCategoryRef.current?.id
        if (!catId) return
        autoSizeTextarea(el)
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === catId
                ? {
                    ...c,
                    items: c.items.map((it) =>
                      it.id === itemId ? { ...it, note: val, updatedAt: Date.now() } : it
                    )
                  }
                : c
            )
          }),
          { categoryId: catId }
        )
      },
      [mutateStore]
    )

    const toggleItemNote = useCallback((id: string): void => {
      setOpenNoteItemIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }, [])

    const toggleHistoryNoteExpand = useCallback((key: string): void => {
      setExpandedHistoryNoteIds((prev) => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key)
        else next.add(key)
        return next
      })
    }, [])

    /* ---------- 条目行菜单（⋯ 按钮 + 右键菜单，自适应边界） ---------- */

    const [rowMenu, setRowMenu] = useState<StickyRowMenuState | null>(null)
    const [confirmMenuDelete, setConfirmMenuDelete] = useState(false)
    const rowMenuStateRef = useRef<StickyRowMenuState | null>(null)
    rowMenuStateRef.current = rowMenu

    const activeRowMenuIndex = useMemo<number>(() => {
      if (!rowMenu || !activeCategory) return -1
      return activeCategory.items.findIndex((it) => it.id === rowMenu.itemId)
    }, [rowMenu, activeCategory])

    const activeRowMenuItem = useMemo<StickyNoteItem | null>(() => {
      if (activeRowMenuIndex < 0 || !activeCategory) return null
      return activeCategory.items[activeRowMenuIndex] ?? null
    }, [activeRowMenuIndex, activeCategory])

    const closeRowMenu = useCallback((): void => {
      setRowMenu(null)
      setConfirmMenuDelete(false)
    }, [])

    const openRowMenuAt = useCallback(
      (
        idx: number,
        item: StickyNoteItem,
        clientX: number,
        clientY: number,
        anchorBtn: HTMLElement | null
      ): void => {
        rowMenuAnchorRef.current = anchorBtn
        setConfirmMenuDelete(false)
        setRowMenu({
          itemId: item.id,
          index: idx,
          fromButton: Boolean(anchorBtn),
          anchorEl: anchorBtn,
          anchorPoint: anchorBtn ? null : { x: clientX, y: clientY }
        })
      },
      []
    )

    const toggleRowMoreMenu = useCallback(
      (event: ReactMouseEvent<HTMLButtonElement>, idx: number, item: StickyNoteItem): void => {
        event.stopPropagation()
        if (rowMenuStateRef.current?.itemId === item.id && rowMenuStateRef.current.fromButton) {
          closeRowMenu()
          return
        }
        openRowMenuAt(idx, item, event.clientX, event.clientY, event.currentTarget)
      },
      [closeRowMenu, openRowMenuAt]
    )

    const openRowContextMenu = useCallback(
      (event: ReactMouseEvent<HTMLElement>, idx: number, item: StickyNoteItem): void => {
        event.preventDefault()
        openRowMenuAt(idx, item, event.clientX, event.clientY, null)
      },
      [openRowMenuAt]
    )

    const getMenuRemarkActionLabel = useCallback(
      (item: StickyNoteItem): string => {
        if (openNoteItemIds.has(item.id) && !item.note.trim()) return '收起备注'
        if (item.note.trim()) return '编辑备注'
        return '添加备注'
      },
      [openNoteItemIds]
    )

    const toggleRemarkEditor = useCallback((item: StickyNoteItem): void => {
      if (openNoteItemIds.has(item.id) && !item.note.trim()) {
        toggleItemNote(item.id)
        closeRowMenu()
        return
      }
      if (!openNoteItemIds.has(item.id)) {
        setOpenNoteItemIds((prev) => {
          const next = new Set(prev)
          next.add(item.id)
          return next
        })
      }
      const targetId = item.id
      closeRowMenu()
      requestAnimationFrame(() => {
        const remarkEl = remarkInputRefs.current.get(targetId)
        if (remarkEl) {
          remarkEl.focus()
          remarkEl.setSelectionRange(remarkEl.value.length, remarkEl.value.length)
          autoSizeTextarea(remarkEl)
        }
      })
    }, [openNoteItemIds, toggleItemNote, closeRowMenu])

    const handleMenuToggleRemark = useCallback((): void => {
      if (activeRowMenuItem) toggleRemarkEditor(activeRowMenuItem)
    }, [activeRowMenuItem, toggleRemarkEditor])

    const handleMenuMove = useCallback(
      (delta: -1 | 1): void => {
        if (activeRowMenuIndex < 0) return
        moveItem(activeRowMenuIndex, delta)
        closeRowMenu()
      },
      [activeRowMenuIndex, moveItem, closeRowMenu]
    )

    const handleMenuRemove = useCallback((): void => {
      if (activeRowMenuIndex < 0) return
      if (!confirmMenuDelete) {
        setConfirmMenuDelete(true)
        return
      }
      removeItem(activeRowMenuIndex)
      closeRowMenu()
    }, [activeRowMenuIndex, removeItem, closeRowMenu, confirmMenuDelete])

    useEffect(() => {
      closeRowMenu()
    }, [selectedCategoryId, viewTab, lockedArchiveId, closeRowMenu])

    /* ---------- 左侧手柄 Pointer 拖拽排序 ---------- */

    const [draggingItemIdx, setDraggingItemIdx] = useState<number | null>(null)
    const [dragOverIdx, setDragOverIdx] = useState<number | null>(null)
    const [dragInsertPos, setDragInsertPos] = useState<'before' | 'after' | null>(null)

    const draggingItemIdxRef = useRef<number | null>(null)
    const dragOverIdxRef = useRef<number | null>(null)
    const dragInsertPosRef = useRef<'before' | 'after' | null>(null)

    const dragCleanupRef = useRef<(() => void) | null>(null)

    const resetDragState = useCallback((): void => {
      draggingItemIdxRef.current = null
      dragOverIdxRef.current = null
      dragInsertPosRef.current = null
      setDraggingItemIdx(null)
      setDragOverIdx(null)
      setDragInsertPos(null)
      dragCleanupRef.current?.()
      dragCleanupRef.current = null
    }, [])

    const onDragHandlePointerDown = useCallback(
      (event: ReactPointerEvent<HTMLButtonElement>, idx: number): void => {
        const cat = activeCategoryRef.current
        if (event.button !== 0 || !cat || cat.items.length <= 1) return
        event.preventDefault()
        event.stopPropagation()
        closeRowMenu()

        draggingItemIdxRef.current = idx
        dragOverIdxRef.current = idx
        dragInsertPosRef.current = null
        setDraggingItemIdx(idx)
        setDragOverIdx(idx)
        setDragInsertPos(null)

        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {
          // 忽略部分环境下指针捕获异常
        }

        const onPointerMove = (moveEvent: PointerEvent) => {
          const fromIdx = draggingItemIdxRef.current
          const listEl = numberedListRef.current
          if (fromIdx === null || !listEl) return
          const rows = Array.from(listEl.querySelectorAll<HTMLElement>(':scope > .note-row'))
          if (!rows.length) return

          const pageOffset = displayedItemOffsetRef.current
          let targetIdx = pageOffset + rows.length - 1
          let pos: 'before' | 'after' = 'after'
          for (let i = 0; i < rows.length; i += 1) {
            const rect = rows[i].getBoundingClientRect()
            const midY = rect.top + rect.height / 2
            if (moveEvent.clientY < midY) {
              targetIdx = pageOffset + i
              pos = 'before'
              break
            }
          }

          const rawInsertSlot = pos === 'before' ? targetIdx : targetIdx + 1
          if (rawInsertSlot === fromIdx || rawInsertSlot === fromIdx + 1) {
            dragOverIdxRef.current = fromIdx
            dragInsertPosRef.current = null
            setDragOverIdx(fromIdx)
            setDragInsertPos(null)
          } else {
            dragOverIdxRef.current = targetIdx
            dragInsertPosRef.current = pos
            setDragOverIdx(targetIdx)
            setDragInsertPos(pos)
          }
        }

        const onPointerUp = () => {
          const fromIdx = draggingItemIdxRef.current
          const overIdx = dragOverIdxRef.current
          const pos = dragInsertPosRef.current
          const currentCat = activeCategoryRef.current
          resetDragState()

          if (fromIdx === null || overIdx === null || !pos || !currentCat) return
          const rawInsertSlot = pos === 'before' ? overIdx : overIdx + 1
          const toIdx = rawInsertSlot > fromIdx ? rawInsertSlot - 1 : rawInsertSlot
          if (toIdx < 0 || toIdx >= currentCat.items.length || toIdx === fromIdx) return

          mutateStore(
            (prev) => ({
              ...prev,
              categories: prev.categories.map((c) => {
                if (c.id !== currentCat.id) return c
                const nextItems = [...c.items]
                const [moved] = nextItems.splice(fromIdx, 1)
                if (moved) nextItems.splice(toIdx, 0, moved)
                return { ...c, items: nextItems }
              })
            }),
            { immediate: true, categoryId: currentCat.id }
          )
        }

        const onPointerCancel = () => {
          resetDragState()
        }

        window.addEventListener('pointermove', onPointerMove)
        window.addEventListener('pointerup', onPointerUp)
        window.addEventListener('pointercancel', onPointerCancel)
        dragCleanupRef.current = () => {
          window.removeEventListener('pointermove', onPointerMove)
          window.removeEventListener('pointerup', onPointerUp)
          window.removeEventListener('pointercancel', onPointerCancel)
        }
      },
      [closeRowMenu, mutateStore, resetDragState]
    )

    /* ---------- 周期配置 ---------- */

    const onCycleModeChange = useCallback(
      (mode: CycleMode): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id ? { ...c, cycle: { ...c.cycle, mode } } : c
            )
          }),
          { immediate: true, categoryId: cat.id }
        )
      },
      [mutateStore]
    )

    const onArchiveWeekdayChange = useCallback(
      (weekday: number): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id ? { ...c, cycle: { ...c.cycle, archiveWeekday: weekday } } : c
            )
          }),
          { immediate: true, categoryId: cat.id }
        )
      },
      [mutateStore]
    )

    const onArchiveTimeChange = useCallback(
      (time: string): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id ? { ...c, cycle: { ...c.cycle, archiveTime: time } } : c
            )
          }),
          { immediate: true, categoryId: cat.id }
        )
      },
      [mutateStore]
    )

    const addMilestone = useCallback(
      (e: FormEvent): void => {
        e.preventDefault()
        const cat = activeCategoryRef.current
        if (!cat) return
        const label = newMsLabel.trim() || '会议'
        const time = /^\d{2}:\d{2}$/.test(newMsTime.trim()) ? newMsTime.trim() : '20:00'
        const created = {
          id: `ms-${Date.now()}`,
          weekday: newMsWeekday,
          time,
          label: label.slice(0, 12)
        }
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id
                ? { ...c, cycle: { ...c.cycle, milestones: [...c.cycle.milestones, created] } }
                : c
            )
          }),
          { immediate: true, categoryId: cat.id }
        )
        setNewMsLabel('')
      },
      [newMsLabel, newMsTime, newMsWeekday, mutateStore]
    )

    const removeMilestone = useCallback(
      (id: string): void => {
        const cat = activeCategoryRef.current
        if (!cat) return
        mutateStore(
          (prev) => ({
            ...prev,
            categories: prev.categories.map((c) =>
              c.id === cat.id
                ? {
                    ...c,
                    cycle: {
                      ...c.cycle,
                      milestones: c.cycle.milestones.filter((m) => m.id !== id)
                    }
                  }
                : c
            )
          }),
          { immediate: true, categoryId: cat.id }
        )
      },
      [mutateStore]
    )

    /* ---------- 复制汇报 / 归档 / 历史 / 钉屏 ---------- */

    const copyItemsAsReport = useCallback(
      async (
        items: ReadonlyArray<StickyNoteItem>,
        successBanner: string | null = null
      ): Promise<boolean> => {
        const text = formatStickyReportText(items)
        if (!text) {
          flashBanner('当前暂无可复制的记录内容')
          return false
        }
        try {
          await invokeHost('copy_island_text', { text })
          if (successBanner) flashBanner(successBanner)
          return true
        } catch (error) {
          flashBanner(`复制失败：${String(error)}`)
          return false
        }
      },
      [flashBanner]
    )

    /** 头部「复制汇报」/ 只读归档「复制」：按钮原位换「已复制」1.5s */
    const copyWithButtonFeedback = useCallback(
      async (items: ReadonlyArray<StickyNoteItem>): Promise<void> => {
        const ok = await copyItemsAsReport(items)
        if (!ok) return
        setCopiedNotice(true)
        clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = setTimeout(() => {
          setCopiedNotice(false)
        }, 1500)
      },
      [copyItemsAsReport]
    )

    /** 历史行 / 侧板复制：行主动作换「已复制」，侧板底栏显示状态 */
    const copyArchive = useCallback(
      async (arc: StickyArchiveRecord): Promise<void> => {
        const ok = await copyItemsAsReport(arc.items)
        if (!ok) return
        setCopiedArchiveId(arc.id)
        clearTimeout(archiveCopyTimerRef.current)
        archiveCopyTimerRef.current = setTimeout(() => setCopiedArchiveId(null), 1500)
        setPreviewStatus(`已复制「${arc.title}」`)
        clearTimeout(previewStatusTimerRef.current)
        previewStatusTimerRef.current = setTimeout(() => setPreviewStatus(null), 1800)
      },
      [copyItemsAsReport]
    )

    const openArchivePrompt = useCallback((): void => {
      const cat = activeCategoryRef.current
      if (!cat || !hasNonEmptyItems) {
        flashBanner('当前期还没有可归档的条目')
        return
      }
      setArchiveTitleDraft(`${cat.name} · ${cycleStatus?.rangeLabel || '本期'}`)
      setKeepUnfinished(cat.items.some((i) => !i.done && i.text.trim()))
      setViewTab('current')
      setHistoryPreviewOpen(false)
      setShowCycleEditor(false)
      setShowArchiveBar(true)
      requestAnimationFrame(() => {
        archiveTitleInputRef.current?.focus()
      })
    }, [hasNonEmptyItems, cycleStatus, flashBanner])

    const confirmArchiveNow = useCallback(async (): Promise<void> => {
      const cat = activeCategoryRef.current
      if (!cat || archiving) return
      setArchiving(true)
      try {
        const ok = await archiveCategory({
          categoryId: cat.id,
          title: archiveTitleDraft,
          rangeLabel: cycleStatus?.rangeLabel,
          keepUnfinished
        })
        if (ok) {
          setShowArchiveBar(false)
          // 侧板关闭后焦点交还新建栏，避免掉到 body
          const restore = () => {
            const activeEl = document.activeElement
            if (!activeEl || activeEl === document.body || !activeEl.isConnected || activeEl.closest('.quiet-pv-pane')) {
              quickAddInputRef.current?.focus({ preventScroll: true })
            }
          }
          restore()
          requestAnimationFrame(restore)
          flashBanner('已归档到历史记录，并开启新周期')
        }
      } finally {
        setArchiving(false)
      }
    }, [archiving, archiveCategory, archiveTitleDraft, cycleStatus, keepUnfinished, flashBanner])

    const handleDeleteArchive = useCallback(
      async (archiveId: string): Promise<void> => {
        const cat = activeCategoryRef.current
        if (!cat) return
        setConfirmDeleteArchiveId(null)
        const ok = await deleteArchive(cat.id, archiveId)
        if (!ok) return
        flashBanner('已删除该条历史归档')
      },
      [deleteArchive, flashBanner]
    )

    const handlePinCurrent = useCallback(async (): Promise<void> => {
      const cat = activeCategoryRef.current
      if (!cat) return
      await openPinnedWindow(cat.id, null)
    }, [openPinnedWindow])

    const handlePinArchive = useCallback(
      async (archiveId: string): Promise<void> => {
        const cat = activeCategoryRef.current
        if (!cat) return
        await openPinnedWindow(cat.id, archiveId)
      },
      [openPinnedWindow]
    )

    useEffect(() => {
      return () => {
        if (resizeRafIdRef.current) cancelAnimationFrame(resizeRafIdRef.current)
        clearTimeout(stickyDeferredResizeRef.current)
        clearTimeout(passiveFocusTimerRef.current)
        clearTimeout(copiedTimerRef.current)
        clearTimeout(bannerTimerRef.current)
        clearTimeout(archiveCopyTimerRef.current)
        clearTimeout(previewStatusTimerRef.current)
        dragCleanupRef.current?.()
      }
    }, [])

    /* ---------- 历史列表：选中 / 预览侧板 / 键盘 ---------- */

    const historyIndex = displayedArchives.length
      ? Math.min(Math.max(historySel, 0), displayedArchives.length - 1)
      : 0
    const selectedArchive = displayedArchives[historyIndex] ?? null
    const historyPreviewMode = embedded ? 'split' : 'overlay'
    const historyPreviewShown = historyPreviewOpen && Boolean(selectedArchive)
    const archiveMenuTarget = archiveMenu
      ? activeCategory?.archives.find((a) => a.id === archiveMenu.archiveId) ?? null
      : null

    const closeArchiveMenu = useCallback((): void => {
      setArchiveMenu(null)
      setConfirmDeleteArchiveId(null)
    }, [])

    const scrollArchiveIntoView = useCallback((index: number): void => {
      requestAnimationFrame(() => {
        archiveScrollRef.current
          ?.querySelector<HTMLElement>(`.quiet-row[data-index="${index}"]`)
          ?.scrollIntoView({ block: 'nearest' })
      })
    }, [])

    const closeHistoryPreview = useCallback((): void => {
      setHistoryPreviewOpen(false)
      restoreFocusTo(() => archiveScrollRef.current ?? workspaceRef.current)
    }, [restoreFocusTo])

    const closeArchiveSheet = useCallback((): void => {
      setShowArchiveBar(false)
      restoreFocusTo(() => quickAddInputRef.current ?? workspaceRef.current)
    }, [restoreFocusTo])

    const setHistoryPreviewFromNav = useCallback(
      (open: boolean): void => {
        if (open) setHistoryPreviewOpen(true)
        else closeHistoryPreview()
      },
      [closeHistoryPreview]
    )

    // 分层 Esc：侧板 / 重命名条先于灵动岛收起（灵动岛全局 Esc 先问 runTopEscapeLayer）
    useEscapeLayer(historyPreviewShown && viewTab === 'history', closeHistoryPreview)
    useEscapeLayer(showArchiveBar && viewTab === 'current', closeArchiveSheet)
    useEscapeLayer(Boolean(renamingCategoryId && activeCategory), cancelRenameCategory)

    // 列表为空（搜索无匹配 / 归档删光）时复位预览开关，避免清空搜索后侧板自己弹出来
    useEffect(() => {
      if (!displayedArchives.length && historyPreviewOpen) setHistoryPreviewOpen(false)
    }, [displayedArchives.length, historyPreviewOpen])

    const historyNav = useQuietListNav({
      count: displayedArchives.length,
      index: historyIndex,
      setIndex: setHistorySel,
      onActivate: (index) => {
        const arc = displayedArchives[index]
        if (arc) void copyArchive(arc)
      },
      previewOpen: historyPreviewShown,
      setPreviewOpen: setHistoryPreviewFromNav,
      searchRef: historySearchRef,
      listRef: archiveScrollRef,
      query: historyQuery,
      onIndexChangeByKey: scrollArchiveIntoView,
      disabled: viewTab !== 'history' || Boolean(lockedArchive) || Boolean(archiveMenu)
    })

    /** 只挂在搜索框与归档列表上：列表外按钮、预览侧板内的按键不进列表导航 */
    const onHistoryKeyDown = useCallback(
      (event: ReactKeyboardEvent<HTMLElement>): void => {
        const target = event.target as HTMLElement | null
        const inList = Boolean(target && archiveScrollRef.current?.contains(target))
        if (!inList && target !== historySearchRef.current) return
        if (historyNav.handleKeyDown(event)) event.stopPropagation()
      },
      [historyNav]
    )

    const toggleArchivePreview = useCallback(
      (index: number): void => {
        if (historyPreviewShown && index === historyIndex) {
          closeHistoryPreview()
          return
        }
        setHistorySel(index)
        setHistoryPreviewOpen(true)
      },
      [historyPreviewShown, historyIndex, closeHistoryPreview]
    )

    /** 独立便签窗没有灵动岛的全局 Esc 分层，这里就地处理侧板与重命名条 */
    const onWorkspaceKeyDown = useCallback(
      (event: ReactKeyboardEvent<HTMLElement>): void => {
        if (embedded || event.key !== 'Escape' || event.defaultPrevented) return
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        const target = event.target as HTMLElement | null
        if (target?.closest?.('[role="menu"], [data-island-floating-menu="true"]')) return
        const inRenameBar = Boolean(target && renameBarRef.current?.contains(target))
        if (renamingCategoryId && (inRenameBar || (!showArchiveBar && !historyPreviewShown))) {
          event.preventDefault()
          event.stopPropagation()
          cancelRenameCategory()
        } else if (showArchiveBar) {
          event.preventDefault()
          event.stopPropagation()
          closeArchiveSheet()
        } else if (historyPreviewShown) {
          event.preventDefault()
          event.stopPropagation()
          closeHistoryPreview()
        }
      },
      [
        embedded,
        renamingCategoryId,
        showArchiveBar,
        historyPreviewShown,
        cancelRenameCategory,
        closeArchiveSheet,
        closeHistoryPreview
      ]
    )

    void readerTheme
    const workspaceClass = [
      'sticky-workspace relative flex flex-col w-full h-full min-h-0 min-w-0 text-ink',
      standalone ? 'is-standalone p-3 bg-transparent' : '',
      embedded ? 'is-embedded quiet-calm' : ''
    ]
      .filter(Boolean)
      .join(' ')

    const isOverdue = Boolean(cycleStatus?.isOverdue)
    const nonEmptyItems = currentItems.filter((it) => it.text.trim().length > 0)
    const doneCount = nonEmptyItems.filter((it) => it.done).length
    const stickyEmptyAttrs = { 'data-dhl-part': 'sticky-empty', 'data-fx-row': 'item' }
    /* 空状态插画：三张便签卡（勾选 / 序号 / 归档），内容自带长相 */
    const stickyEmptyArt = (
      <QuietCardStackArt
        className="sticky-empty-art"
        cards={[<Icon key="l" name="check" size={18} />, '1.', <Icon key="r" name="bookmark" size={18} />]}
      />
    )

    const loadingSkeleton = (
      <div data-fx-row="item" className="sticky-skeleton" role="status" aria-live="polite">
        <span className="sr-only">读取中…</span>
        {[0, 1, 2].map((i) => (
          <span key={i} className="sticky-skeleton-row" aria-hidden="true" />
        ))}
      </div>
    )

    const bannerNode =
      syncError || inlineBanner ? (
        <div
          className={`banner-strip flex-none${syncError ? ' is-error' : ''}`}
          role="status"
          aria-live="polite"
        >
          <span>{syncError || inlineBanner}</span>
        </div>
      ) : null

    const viewTabs = activeCategory ? (
      <SlidingTabs
        activeKey={viewTab}
        ariaLabel="便签视图"
        className="sticky-tabs quiet-tabs"
        measureKey={activeCategory.archives.length}
      >
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'current'}
          className={`dhl-tab-text${viewTab === 'current' ? ' is-active is-on' : ''}`}
          onClick={() => switchViewTab('current')}
        >
          当前
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={viewTab === 'history'}
          className={`dhl-tab-text${viewTab === 'history' ? ' is-active is-on' : ''}`}
          onClick={() => switchViewTab('history')}
        >
          <span>历史</span>
          {activeCategory.archives.length > 0 && (
            <span className="dhl-tab-count tnum">{activeCategory.archives.length}</span>
          )}
        </button>
      </SlidingTabs>
    ) : null

    const cycleLeft = cycleStatus ? (
      <span className="sticky-cycle-main">
        {isOverdue ? (
          <>
            <span className="sticky-overdue-dot" aria-hidden="true" />
            <span className="sticky-cycle-text is-warning" title={`本期已过截止时间（${cycleStatus.deadlineLabel}）`}>
              已过截止（{cycleStatus.deadlineLabel}）
            </span>
          </>
        ) : (
          <span className="sticky-cycle-text tnum" title={compactCycleLine}>
            {embedded ? compactCycleLine || shortRangeLabel : shortRangeLabel}
          </span>
        )}
        {saving && <span className="sticky-saving">保存中…</span>}
      </span>
    ) : null

    /* ---------- 当前期：可编辑安静行 ---------- */

    const renderNoteRow = (item: StickyNoteItem, idx: number) => {
      const menuOpen = rowMenu?.itemId === item.id
      const showRemark = openNoteItemIds.has(item.id) || Boolean(item.note)
      const ts = formatItemShort(item)
      const tsFull = formatItemTimestamp(item)
      const liClass = [
        'note-row relative',
        item.done ? 'is-done' : '',
        draggingItemIdx === idx ? 'is-dragging' : '',
        dragOverIdx === idx && dragInsertPos === 'before' ? 'is-drop-before' : '',
        dragOverIdx === idx && dragInsertPos === 'after' ? 'is-drop-after' : '',
        menuOpen ? 'is-menu-open' : '',
        noteElasticDelete.isDeleting(item.id) ? 'dhl-row-deleting' : ''
      ]
        .filter(Boolean)
        .join(' ')

      return (
        <li
          key={item.id}
          data-fx-row="item"
          data-delete-id={item.id}
          data-sticky-item-id={item.id}
          className={liClass}
          onMouseDown={(e) => {
            if (e.button !== 0) return
            const target = e.target as HTMLElement
            if (target.closest('button, textarea, input, [role="checkbox"]')) return
            e.preventDefault()
            focusItem(item.id)
          }}
        >
          <QuietRow
            index={idx}
            selected={menuOpen}
            size="dense"
            clickBehavior="none"
            role="group"
            onActivate={noopActivate}
            ariaLabel={`第 ${idx + 1} 条：${item.text || '空条目'}`}
            className="sticky-note-qrow"
            dataAttrs={{ 'data-done': item.done ? 'true' : undefined }}
            onContextMenu={(e) => openRowContextMenu(e, idx, item)}
            lead={
              <span className="note-lead">
                <span className="note-num tnum" aria-hidden="true">
                  {idx + 1}.
                </span>
                <button
                  type="button"
                  className="drag-handle"
                  data-drag-handle=""
                  disabled={currentItems.length <= 1}
                  aria-label="拖拽排序"
                  onPointerDown={(e) => onDragHandlePointerDown(e, idx)}
                  onClick={(e) => {
                    e.stopPropagation()
                    e.preventDefault()
                  }}
                >
                  <Icon name="grip" size={12} />
                </button>
              </span>
            }
            main={
              <div className="note-main">
                <div className="note-line">
                  <RbSpringCheck
                    boxOnly
                    size={16}
                    checked={item.done}
                    ariaLabel={`标记第 ${idx + 1} 条完成`}
                    className="item-check flex-none"
                    onChange={() => toggleItemDone(item.id)}
                  />
                  <textarea
                    ref={getItemRefCallback(item.id)}
                    data-dhl-part="textarea"
                    value={item.text}
                    rows={1}
                    className={`dhl-bare-textarea item-input${item.done ? ' is-done' : ''}`}
                    placeholder="输入待办条目…"
                    aria-label={`第 ${idx + 1} 条`}
                    onFocus={(e) => {
                      e.currentTarget.dataset.stickyPassiveFocus = 'true'
                    }}
                    onCompositionStart={(e) => markTextareaActiveEditing(e.currentTarget)}
                    onChange={(e) => {
                      markTextareaActiveEditing(e.currentTarget)
                      onItemInput(item.id, e)
                    }}
                    onKeyDown={(e) => onItemKeydown(e, idx, item)}
                    onBlur={(e) => {
                      e.currentTarget.dataset.stickyPassiveFocus = 'true'
                      clearTimeout(passiveFocusTimerRef.current)
                      void persistNow()
                    }}
                  />
                </div>
                {showRemark && (
                  <textarea
                    ref={getRemarkRefCallback(item.id)}
                    data-dhl-part="textarea"
                    value={item.note}
                    rows={1}
                    className="dhl-bare-textarea remark-input"
                    aria-label="便签备注"
                    placeholder="添加备注…"
                    onFocus={(e) => {
                      e.currentTarget.dataset.stickyPassiveFocus = 'true'
                    }}
                    onCompositionStart={(e) => markTextareaActiveEditing(e.currentTarget)}
                    onChange={(e) => {
                      markTextareaActiveEditing(e.currentTarget)
                      onItemNoteInput(item.id, e)
                    }}
                    onBlur={(e) => {
                      e.currentTarget.dataset.stickyPassiveFocus = 'true'
                      clearTimeout(passiveFocusTimerRef.current)
                      void persistNow()
                    }}
                  />
                )}
              </div>
            }
            meta={ts ? <span className="tnum" title={tsFull}>{ts}</span> : undefined}
            actions={
              <QuietRowButton
                icon={embedded ? undefined : 'edit'}
                iconOnly={!embedded}
                className={embedded ? 'note-remark-btn calm-primary' : 'note-remark-btn'}
                aria-label={getMenuRemarkActionLabel(item)}
                title={getMenuRemarkActionLabel(item)}
                onClick={(e) => {
                  e.stopPropagation()
                  toggleRemarkEditor(item)
                }}
              >
                {getMenuRemarkActionLabel(item) === '收起备注' ? '收起' : '备注'}
              </QuietRowButton>
            }
            menuSlot={
              <QuietRowButton
                icon="more"
                iconOnly
                className={`row-more-btn${menuOpen ? ' is-open' : ''}`}
                pressed={menuOpen}
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onClick={(e) => toggleRowMoreMenu(e, idx, item)}
              />
            }
          />
        </li>
      )
    }

    const currentStage = activeCategory ? (
      <div
        className="items-stage flex-1 min-h-0 flex flex-col gap-1.5 overflow-hidden"
        inert={showArchiveBar ? true : undefined}
        aria-hidden={showArchiveBar ? true : undefined}
      >
        <div className="sticky-scroll-wrap relative flex flex-1 min-h-0 flex-col">
        <div
          ref={itemsScrollRef}
          className={`items-card scroll-y flex flex-1 min-h-0 flex-col overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]${embedded ? ' dhl-overlay-scroll-hide' : ''}`}
          onScroll={closeRowMenu}
        >
          {showDelayedLoading && !currentItems.length ? (
            loadingSkeleton
          ) : !currentItems.length ? (
            <QuietEmptyState
              compact
              art={stickyEmptyArt}
              title="这一期还没有条目"
              description="在下方输入，按 Enter 添加"
              action={{
                label: '新建条目',
                icon: 'plus',
                onClick: () => quickAddInputRef.current?.focus()
              }}
              dataAttrs={stickyEmptyAttrs}
            />
          ) : (
            <ol ref={numberedListRef} className="numbered-list list-none m-0 p-0 flex flex-col">
              {displayedItems.map((item, localIdx) => renderNoteRow(item, displayedItemOffset + localIdx))}
            </ol>
          )}
        </div>
        {embedded && <OverlayScrollbarRail scrollRef={itemsScrollRef} compact />}
        </div>
        <RbGradualBlur scrollRef={itemsScrollRef} />
        <form
          data-fx-fixed="true"
          data-dhl-part="sticky-quick-add"
          className="addrow sticky-quick-add flex-none flex items-center"
          onSubmit={commitQuickAdd}
        >
          <span className="sticky-quick-add-lead" aria-hidden="true">
            <Icon name="plus" size={14} />
          </span>
          <input
            ref={quickAddInputRef}
            value={quickAddDraft}
            onChange={(e) => setQuickAddDraft(e.target.value)}
            className="addin dhl-bare-input flex-1 min-w-0"
            type="text"
            placeholder="新建条目"
            aria-label="新建条目"
            onKeyDown={onQuickAddKeydown}
          />
        </form>
      </div>
    ) : null

    const archiveSheet =
      showArchiveBar && activeCategory ? (
        <QuietPreviewSheet
          mode="overlay"
          title="归档本期"
          onClose={closeArchiveSheet}
          contentKey={`archive:${activeCategory.id}`}
          footMeta={
            <RbSpringCheck
              size={14}
              checked={keepUnfinished}
              label="保留未完成项到下期"
              className="keep-check"
              onChange={(next) => setKeepUnfinished(next)}
            />
          }
          primary={{
            label: archiving ? '归档中…' : '确认归档',
            icon: 'bookmark',
            onClick: () => void confirmArchiveNow()
          }}
          dataAttrs={{ 'data-dhl-part': 'sticky-archive-sheet' }}
        >
          <div className="archive-bar">
            <input
              ref={archiveTitleInputRef}
              value={archiveTitleDraft}
              onChange={(e) => setArchiveTitleDraft(e.target.value)}
              className="archive-title-input dhl-bare-input"
              type="text"
              maxLength={60}
              placeholder="归档标题"
              aria-label="归档标题"
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void confirmArchiveNow()
                } else if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  closeArchiveSheet()
                }
              }}
            />
            <p className="archive-bar-sub tnum">
              {nonEmptyItems.length} 条 · 已完成 {doneCount}
            </p>
            <StickyArchiveItems
              keyPrefix={`cur:${activeCategory.id}`}
              items={nonEmptyItems}
              expandedNoteIds={expandedHistoryNoteIds}
              onToggleNote={toggleHistoryNoteExpand}
              className="archive-items"
            />
          </div>
        </QuietPreviewSheet>
      ) : null

    /* ---------- 历史期：安静行 + 预览侧板 ---------- */

    const historyListCovered = historyPreviewShown && historyPreviewMode === 'overlay'
    const historyCompact = historyPreviewShown && historyPreviewMode === 'split'
    const archiveList = (
      <div
        className="relative flex flex-1 min-h-0 flex-col overflow-hidden"
        inert={historyListCovered ? true : undefined}
        aria-hidden={historyListCovered ? true : undefined}
      >
        <ul
          ref={archiveScrollRef}
          className={`archive-list quiet-list scroll-y list-none m-0 p-0 flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] pb-1${embedded ? ' dhl-overlay-scroll-hide' : ''}`}
          role="listbox"
          aria-label="历史归档"
          tabIndex={0}
          data-quiet-focus-root=""
          onKeyDown={onHistoryKeyDown}
        >
          {displayedArchives.map((arc, i) => {
            const arcDone = arc.items.filter((it) => it.done && it.text.trim()).length
            const isSel = i === historyIndex
            return (
              <li key={arc.id} role="none" data-fx-row="item" className="archive-card">
                <QuietRow
                  index={i}
                  selected={isSel}
                  size="dense"
                  lead={<QuietRowGlyph icon="bookmark" />}
                  main={
                    <>
                      <QuietRowTitle>{arc.title}</QuietRowTitle>
                      <QuietRowSub>
                        {historyCompact ? (
                          <span className="tnum">
                            已完成 <QuietRowSubEm>{arcDone}</QuietRowSubEm>/{arc.items.length}
                          </span>
                        ) : (
                          <span className="tnum">
                            {arc.items.length} 条 · 已完成 <QuietRowSubEm>{arcDone}</QuietRowSubEm>
                          </span>
                        )}
                      </QuietRowSub>
                    </>
                  }
                  meta={<span className="tnum">{formatArchiveShort(arc.archivedAt)}</span>}
                  primaryLabel="复制"
                  doneLabel="已复制"
                  justDone={copiedArchiveId === arc.id}
                  onActivate={() => void copyArchive(arc)}
                  onSelect={() => setHistorySel(i)}
                  onTogglePreview={() => toggleArchivePreview(i)}
                  previewOpen={historyPreviewShown && isSel}
                  compact={historyCompact}
                  previewInMenu={embedded}
                  stackedTrail={embedded && !historyCompact}
                  actions={
                    embedded ? (
                      <QuietRowButton
                        className="calm-primary"
                        done={copiedArchiveId === arc.id}
                        aria-label={`复制 ${arc.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          setHistorySel(i)
                          void copyArchive(arc)
                        }}
                      >
                        <QuietSwapLabel on={copiedArchiveId === arc.id} rest="复制" done="已复制" />
                      </QuietRowButton>
                    ) : undefined
                  }
                  ariaLabel={arc.title}
                  dataAttrs={{ 'data-archive-id': arc.id }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setHistorySel(i)
                    setConfirmDeleteArchiveId(null)
                    setArchiveMenu({ archiveId: arc.id, point: { x: e.clientX, y: e.clientY } })
                  }}
                  menuSlot={
                    <QuietRowButton
                      icon="more"
                      iconOnly
                      pressed={archiveMenu?.archiveId === arc.id}
                      aria-label="归档更多操作"
                      aria-haspopup="menu"
                      aria-expanded={archiveMenu?.archiveId === arc.id}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (archiveMenu?.archiveId === arc.id) {
                          closeArchiveMenu()
                          return
                        }
                        archiveMenuAnchorRef.current = e.currentTarget
                        setHistorySel(i)
                        setConfirmDeleteArchiveId(null)
                        setArchiveMenu({ archiveId: arc.id, point: null })
                      }}
                    />
                  }
                />
              </li>
            )
          })}
        </ul>
        {embedded && <OverlayScrollbarRail scrollRef={archiveScrollRef} compact />}
        <RbGradualBlur scrollRef={archiveScrollRef} />
      </div>
    )

    const archivePreview = selectedArchive ? (
      <QuietPreviewSheet
        mode={historyPreviewMode}
        title="归档"
        onClose={closeHistoryPreview}
        contentKey={selectedArchive.id}
        footMeta={<span className="tnum">{selectedArchive.rangeLabel}</span>}
        primary={{ label: '复制要点', icon: 'copy', onClick: () => void copyArchive(selectedArchive) }}
        status={previewStatus}
        dataAttrs={{ 'data-dhl-part': 'sticky-archive-preview' }}
      >
        <div className="sticky-pv-head">
          <h3 className="sticky-pv-title">{selectedArchive.title}</h3>
          <p className="sticky-pv-sub tnum">
            {selectedArchive.items.length} 条 · 归档于 {formatArchiveTime(selectedArchive.archivedAt)}
          </p>
        </div>
        <StickyArchiveItems
          keyPrefix={`arc:${selectedArchive.id}`}
          items={selectedArchive.items}
          expandedNoteIds={expandedHistoryNoteIds}
          onToggleNote={toggleHistoryNoteExpand}
          className="archive-items"
        />
      </QuietPreviewSheet>
    ) : null

    const historySearch =
      activeCategory && activeCategory.archives.length > 0 ? (
      <label data-fx-row={embedded ? undefined : 'item'} onKeyDown={onHistoryKeyDown} className="history-search lg-glass-input flex w-full flex-none items-center gap-1.5 h-7 min-h-[28px] px-2.5 rounded-control text-ink-2 transition-shadow">
        <Icon name="search" size={12} className="shrink-0" />
        <input
          ref={historySearchRef}
          value={historyQuery}
          onChange={(e) => {
            setHistoryQuery(e.target.value)
            setHistorySel(0)
            historyNav.notifyTyping()
          }}
          type="search"
          placeholder="搜索归档"
          aria-label="搜索归档"
          className="dhl-bare-input h-full w-full min-w-0 bg-transparent border-0 text-xs leading-none text-ink placeholder:text-ink-2"
        />
        {historyQuery && (
          <QuietRowButton
            icon="close"
            iconOnly
            className="history-search-clear"
            aria-label="清空搜索"
            onClick={() => {
              setHistoryQuery('')
              historySearchRef.current?.focus()
            }}
          />
        )}
      </label>
      ) : null

    const historyStage = activeCategory ? (
      <div className="history-stage flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
        {!embedded && historySearch}

        {!activeCategory.archives.length ? (
          <QuietEmptyState
            compact
            art={stickyEmptyArt}
            title="还没有归档"
            description="一期结束后归档，会在这里留档"
            dataAttrs={stickyEmptyAttrs}
          />
        ) : !filteredArchives.length ? (
          <QuietEmptyState
            compact
            art={null}
            title="没有匹配的归档"
            action={{
              label: '清空搜索',
              icon: 'close',
              onClick: () => {
                setHistoryQuery('')
                historySearchRef.current?.focus()
              }
            }}
            dataAttrs={stickyEmptyAttrs}
          />
        ) : (
          <QuietPreviewLayout
            mode={historyPreviewMode}
            open={historyPreviewShown}
            reducedMotion={reducedMotion}
            className="sticky-history-layout"
            list={archiveList}
            preview={historyPreviewShown ? archivePreview : null}
          />
        )}
      </div>
    ) : null

    /* 内嵌页头「···」：归档 / 周期设置 / 固定到桌面 */
    const pageMenuItems: QuietMenuItem[] = []
    if (viewTab === 'current' && !isOverdue) {
      pageMenuItems.push({
        type: 'action',
        id: 'archive',
        label: '归档本期',
        icon: 'bookmark',
        disabled: !hasNonEmptyItems,
        onSelect: openArchivePrompt
      })
    }
    pageMenuItems.push({
      type: 'action',
      id: 'cycle-settings',
      label: showCycleEditor ? '收起周期与类别设置' : '周期与类别设置',
      icon: 'settings',
      onSelect: () => setShowCycleEditor((v) => !v)
    })
    if (!standalone) {
      pageMenuItems.push({
        type: 'action',
        id: 'pin',
        label: '固定到桌面',
        icon: 'pin',
        onSelect: () => void handlePinCurrent()
      })
    }

    return (
      <section ref={workspaceRef} data-dhl-part="sticky-panel" className={workspaceClass} aria-label="周期汇报便利贴" onKeyDown={onWorkspaceKeyDown}>
        {lockedArchive ? (
          <>
            <div className="locked-archive-bar flex-none flex items-start justify-between gap-3 pb-2">
              <div
                className="locked-meta flex flex-col min-w-0 gap-0.5"
                title={`${lockedArchive.rangeLabel} · 归档于 ${formatArchiveTime(lockedArchive.archivedAt)}`}
              >
                <strong className="locked-title">{lockedArchive.title}</strong>
                <span className="locked-sub tnum">{lockedArchive.rangeLabel}</span>
                <span className="locked-sub tnum whitespace-nowrap">
                  归档于 {formatArchiveTime(lockedArchive.archivedAt)}
                </span>
              </div>
              <div className="locked-ops flex-none inline-flex items-center gap-0.5">
                <UiButton
                  variant="ghost"
                  size="md"
                  className={`quiet-head-btn${copiedNotice ? ' is-copied' : ''}`}
                  leadingIcon={<Icon name={copiedNotice ? 'check' : 'copy'} size={14} />}
                  aria-label="复制历史归档要点"
                  onClick={() => void copyWithButtonFeedback(lockedArchive.items)}
                >
                  <QuietSwapLabel on={copiedNotice} rest="复制" done="已复制" />
                </UiButton>
                <UiButton variant="ghost" size="md" className="quiet-head-btn" onClick={() => setLockedArchiveId(null)}>
                  切回当前期
                </UiButton>
              </div>
            </div>
            {bannerNode}
            <StickyArchiveItems
              keyPrefix={`ro:${lockedArchive.id}`}
              items={lockedArchive.items}
              expandedNoteIds={expandedHistoryNoteIds}
              onToggleNote={toggleHistoryNoteExpand}
              className="archive-readonly-list scroll-y flex-1 min-h-0 overflow-y-auto"
            />
          </>
        ) : (
          <div
            className={`wb flex-1 min-h-0 min-w-0 flex flex-col ${
              embedded ? 'gap-1' : 'gap-1.5'
            }`}
          >
            {/* 灵动岛内嵌视图：Row1 类别下拉 + 文字页签 + 轻动作；Row2 周期分组标题 */}
            {embedded && (
              <header data-fx-fixed="true" className="sticky-embedded-header flex-none flex flex-col">
                <div className="dhl-page-toolbar sticky-toolbar calm-head">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <button
                      ref={catMenuBtnRef}
                      type="button"
                      className={`dhl-live-trigger sticky-cat-trigger max-w-[160px] !text-tab font-normal text-ink${catMenuOpen ? ' is-open' : ''}`}
                      aria-haspopup="menu"
                      aria-expanded={catMenuOpen}
                      aria-label="切换或管理便签类别"
                      onClick={() => setCatMenuOpen((prev) => !prev)}
                    >
                      <span className="min-w-0 truncate">{activeCategory?.name || '便签'}</span>
                      {activeCategory && countNonEmptyItems(activeCategory) > 0 && (
                        <span className="font-mono text-meta font-normal text-ink-3 tabular-nums">
                          {countNonEmptyItems(activeCategory)}
                        </span>
                      )}
                      <Icon name="chevron-down" size={11} className="flex-none text-ink-3" />
                    </button>

                    {viewTabs}
                  </div>

                  {activeCategory && (
                    <div className="calm-head-end">
                      {viewTab === 'history' && historySearch}
                      {viewTab === 'current' && (
                        <UiButton
                          variant="ghost"
                          size="md"
                          className={`quiet-head-btn${copiedNotice ? ' is-copied' : ''}`}
                          leadingIcon={<Icon name={copiedNotice ? 'check' : 'copy'} size={14} />}
                          disabled={!hasNonEmptyItems}
                          title="整理为 1. 2. 3. 格式复制到剪贴板"
                          aria-label="复制汇报要点"
                          onClick={() => void copyWithButtonFeedback(activeCategory.items)}
                        >
                          <QuietSwapLabel on={copiedNotice} rest="复制汇报" done="已复制" />
                        </UiButton>
                      )}
                      <QuietMoreMenu
                        variant="toolbar"
                        className="quiet-head-btn"
                        ariaLabel="便签页更多操作"
                        items={pageMenuItems}
                      />
                    </div>
                  )}
                </div>

                {/* 内嵌新建类别内联条 */}
                {addingCategory && (
                  <form
                    className="cat-add-form sticky-inline-panel flex items-center gap-1.5"
                    onSubmit={(e) => {
                      e.preventDefault()
                      commitAddCategory()
                    }}
                  >
                    <input
                      ref={addCategoryInputRef}
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      className="sticky-cat-input lg-glass-input flex-1 min-w-0 h-7 px-2 rounded-control text-ink text-xs placeholder:text-ink-3"
                      type="text"
                      maxLength={30}
                      placeholder="输入新类别名称…"
                      aria-label="新类别名称"
                      onBlur={commitAddCategory}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          cancelAddCategory()
                        }
                      }}
                    />
                    <UiButton variant="primary" size="sm" type="submit">
                      添加
                    </UiButton>
                  </form>
                )}

                {/* Row 2：周期分组标题（范围 · 下一节点 / 已过截止）+ 右侧完成读数或归档 */}
                {activeCategory && cycleStatus && (
                  <div className="quiet-sec sticky-cycle-sec" data-overdue={isOverdue ? 'true' : undefined}>
                    {cycleLeft}
                    {isOverdue ? (
                      <button type="button" className="sticky-sec-action" onClick={openArchivePrompt}>
                        一键归档
                      </button>
                    ) : (
                      <span className="sticky-cycle-count tnum">
                        {activeCategory.items.filter((i) => i.done && i.text.trim()).length}/
                        {countNonEmptyItems(activeCategory)} 完成
                      </span>
                    )}
                  </div>
                )}

                {/* 类别切换/新建/重命名/删除 防裁切浮层 */}
                <IslandPopover
                  open={catMenuOpen}
                  onClose={() => {
                    setCatMenuOpen(false)
                    setConfirmDeleteCategory(false)
                  }}
                  anchorRef={catMenuBtnRef}
                  align="start"
                  minWidth={176}
                  maxWidth={224}
                  ariaLabel="便签类别管理"
                >
                  {store.categories.map((cat) => {
                    const isCur = activeCategory?.id === cat.id
                    const count = countNonEmptyItems(cat)
                    return (
                      <IslandPopoverItem
                        key={cat.id}
                        role="menuitemradio"
                        active={isCur}
                        hint={count > 0 ? String(count) : undefined}
                        onClick={() => {
                          selectCategory(cat.id)
                          setCatMenuOpen(false)
                        }}
                      >
                        {cat.name}
                      </IslandPopoverItem>
                    )
                  })}
                  {store.categories.length > 0 && <IslandPopoverSeparator />}
                  <IslandPopoverItem
                    icon="plus"
                    onClick={() => {
                      setCatMenuOpen(false)
                      startAddCategory()
                    }}
                  >
                    新建类别
                  </IslandPopoverItem>
                  {activeCategory && (
                    <IslandPopoverItem
                      icon="edit"
                      onClick={() => {
                        setCatMenuOpen(false)
                        startRenameCategory()
                      }}
                    >
                      重命名当前类别
                    </IslandPopoverItem>
                  )}
                  {activeCategory && store.categories.length > 1 && (
                    <IslandPopoverItem
                      icon="trash"
                      danger
                      active={confirmDeleteCategory}
                      onClick={() => {
                        if (!confirmDeleteCategory) {
                          setConfirmDeleteCategory(true)
                          return
                        }
                        setCatMenuOpen(false)
                        removeActiveCategory()
                      }}
                    >
                      {confirmDeleteCategory ? '再次点击确认删除' : '删除当前类别'}
                    </IslandPopoverItem>
                  )}
                </IslandPopover>
              </header>
            )}

            {/* 非内嵌视图（独立钉屏窗）：类别文字页签 + 视图页签；第二行周期分组标题 + 图标动作 */}
            {!embedded && (
              <header data-fx-fixed="true" className="sticky-header relative flex-none flex flex-col gap-1">
                <div className="head-primary flex items-center justify-between gap-2 min-w-0">
                  <div
                    className="cat-tabs flex items-center gap-1 overflow-x-auto py-0.5 min-w-0 flex-1"
                    role="tablist"
                    aria-label="便签类别"
                  >
                    {store.categories.map((cat) => {
                      const active = activeCategory?.id === cat.id
                      const nonEmpty = countNonEmptyItems(cat)
                      return (
                        <button
                          key={cat.id}
                          type="button"
                          role="tab"
                          className={`cat-tab flex-none inline-flex items-center gap-1 h-7 px-2.5 text-xs whitespace-nowrap${
                            active ? ' is-active' : ''
                          }`}
                          aria-selected={active}
                          onClick={() => selectCategory(cat.id)}
                          onDoubleClick={() => beginRenameCategory(cat.id)}
                        >
                          <span className="cat-name">{cat.name}</span>
                          {nonEmpty > 0 && (
                            <span className="cat-badge tnum font-mono text-meta tabular-nums">{nonEmpty}</span>
                          )}
                        </button>
                      )
                    })}

                    {addingCategory ? (
                      <form
                        className="cat-add-form flex-none"
                        onSubmit={(e) => {
                          e.preventDefault()
                          commitAddCategory()
                        }}
                      >
                        <input
                          ref={addCategoryInputRef}
                          value={newCategoryName}
                          onChange={(e) => setNewCategoryName(e.target.value)}
                          className="sticky-cat-input lg-glass-input w-24 h-7 px-2 rounded-control text-ink text-xs placeholder:text-ink-2"
                          type="text"
                          maxLength={30}
                          placeholder="类别名"
                          aria-label="新类别名称"
                          onBlur={commitAddCategory}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              e.preventDefault()
                              e.stopPropagation()
                              cancelAddCategory()
                            }
                          }}
                        />
                      </form>
                    ) : (
                      <UiButton
                        variant="ghost"
                        size="md"
                        iconOnly
                        className="cat-add-btn quiet-head-btn flex-none"
                        title="新建自定义便签类别"
                        aria-label="新建便签类别"
                        onClick={startAddCategory}
                      >
                        <Icon name="plus" size={14} />
                      </UiButton>
                    )}
                  </div>

                  <div className="head-controls flex-none inline-flex items-center gap-1.5">
                    {viewTabs}

                    {!standalone && (
                      <>
                        <UiButton
                          variant="secondary"
                          size="sm"
                          className="pin-action-btn"
                          leadingIcon={<Icon name="pin" size={12} />}
                          title="将当前类别以独立无边框窗口钉在屏幕上（支持会议/录屏隐身）"
                          aria-label="贴到桌面"
                          onClick={() => void handlePinCurrent()}
                        >
                          <span>贴到桌面</span>
                        </UiButton>
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          title="返回功能面板"
                          aria-label="关闭便签视图"
                          onClick={() => onClose?.()}
                        >
                          <Icon name="close" size={13} />
                        </UiButton>
                      </>
                    )}
                  </div>
                </div>

                {activeCategory && cycleStatus && (
                  <div className="head-meta quiet-sec sticky-cycle-sec">
                    {cycleLeft}
                    <div className="meta-actions flex-none inline-flex items-center gap-0.5">
                      {viewTab === 'current' && (
                        <>
                          <UiButton
                            variant="ghost"
                            size="md"
                            iconOnly
                            className={`quiet-head-btn${copiedNotice ? ' is-copied' : ''}`}
                            disabled={!hasNonEmptyItems}
                            title="整理为 1. 2. 3. 格式复制到剪贴板"
                            aria-label="复制汇报要点"
                            onClick={() => void copyWithButtonFeedback(activeCategory.items)}
                          >
                            <Icon name={copiedNotice ? 'check' : 'copy'} size={14} />
                          </UiButton>
                          <UiButton
                            variant="ghost"
                            size="md"
                            iconOnly
                            className="quiet-head-btn"
                            disabled={!hasNonEmptyItems}
                            title="将本期要点存入历史记录并开启下一周期"
                            aria-label="归档本期"
                            onClick={openArchivePrompt}
                          >
                            <Icon name="bookmark" size={14} />
                          </UiButton>
                        </>
                      )}
                      <UiButton
                        variant="ghost"
                        size="md"
                        iconOnly
                        className="quiet-head-btn"
                        active={showCycleEditor}
                        aria-expanded={showCycleEditor}
                        title="周期与类别设置"
                        aria-label="周期与类别设置"
                        onClick={() => setShowCycleEditor((v) => !v)}
                      >
                        <Icon name="settings" size={14} />
                      </UiButton>
                    </div>
                  </div>
                )}
              </header>
            )}

            <div className="wb-main relative flex-1 h-full min-h-0 min-w-0 overflow-hidden flex flex-col gap-1.5">
              {/* 类别重命名内联输入 */}
              {renamingCategoryId && activeCategory && (
                <div
                  ref={renameBarRef}
                  className="inline-bar sticky-inline-panel flex-none flex items-center gap-1.5"
                >
                  <input
                    ref={renameCategoryInputRef}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    className="sticky-rename-input lg-glass-input flex-1 min-w-0 h-7 px-2 rounded-control text-ink text-xs"
                    type="text"
                    maxLength={30}
                    placeholder="类别名称"
                    aria-label="类别名称"
                    onKeyDown={(e) => {
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitRenameCategory()
                      } else if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        cancelRenameCategory()
                      }
                    }}
                  />
                  <UiButton variant="primary" size="sm" onClick={commitRenameCategory}>
                    确定
                  </UiButton>
                  <UiButton variant="secondary" size="sm" onClick={cancelRenameCategory}>
                    取消
                  </UiButton>
                </div>
              )}

              {/* 独立窗/非内嵌态超期归档轻提示（内嵌态已并入 Row 2 分组标题） */}
              {!embedded && isOverdue && cycleStatus && (
                <div className="overdue-bar flex-none flex items-center justify-between gap-2" role="status">
                  <span className="truncate">本期已过截止（{cycleStatus.deadlineLabel}）</span>
                  <button type="button" className="sticky-sec-action flex-none" onClick={openArchivePrompt}>
                    一键归档并开启下期
                  </button>
                </div>
              )}

              {/* 折叠式周期规则 & 类别管理区（字段行，无边框） */}
              {showCycleEditor && activeCategory && (
                <div className="cycle-editor sticky-inline-panel scroll-y flex-none max-h-[72%] overflow-y-auto flex flex-col gap-2 text-xs">
                  <div className="cycle-row flex items-center justify-between gap-2">
                    <span className="field-label flex-none">类别</span>
                    <div className="cat-manage-ops inline-flex items-center gap-1.5">
                      <UiButton
                        variant="secondary"
                        size="sm"
                        leadingIcon={<Icon name="edit" size={11} />}
                        onClick={startRenameCategory}
                      >
                        重命名
                      </UiButton>
                      {store.categories.length > 1 &&
                        (!confirmDeleteCategory ? (
                          <UiButton
                            variant="danger"
                            size="sm"
                            leadingIcon={<Icon name="trash" size={11} />}
                            onClick={() => setConfirmDeleteCategory(true)}
                          >
                            删除类别
                          </UiButton>
                        ) : (
                          <>
                            <UiButton variant="danger" size="sm" onClick={removeActiveCategory}>
                              确认删除
                            </UiButton>
                            <UiButton variant="secondary" size="sm" onClick={() => setConfirmDeleteCategory(false)}>
                              取消
                            </UiButton>
                          </>
                        ))}
                    </div>
                  </div>

                  <div className="cycle-row flex items-center justify-between gap-2">
                    <span className="field-label flex-none">周期</span>
                    <div className="mode-pills seg dhl-seg dhl-seg-sm seg-wrap inline-flex items-center">
                      {CYCLE_MODE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`mode-pill seg-item${
                            activeCategory.cycle.mode === opt.value ? ' is-on is-active lg-glass-selected' : ''
                          }`}
                          onClick={() => onCycleModeChange(opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {activeCategory.cycle.mode !== 'none' && (
                    <div className="cycle-row flex items-center justify-between gap-2">
                      <span className="field-label flex-none">归档截止</span>
                      <div className="deadline-inputs inline-flex items-center gap-1.5">
                        {activeCategory.cycle.mode !== 'daily' && (
                          <ThemedSelect
                            size="xs"
                            className="w-[76px]"
                            value={String(activeCategory.cycle.archiveWeekday)}
                            ariaLabel="归档截止星期"
                            options={WEEKDAY_OPTIONS.map((w) => ({
                              value: String(w.value),
                              label: `每${w.short}`
                            }))}
                            onChange={(val) => onArchiveWeekdayChange(Number(val))}
                          />
                        )}
                        <input
                          value={activeCategory.cycle.archiveTime}
                          className="mini-time tnum lg-glass-input h-6 px-1.5 rounded-control text-ink text-xs font-mono tabular-nums"
                          type="time"
                          aria-label="归档截止时间"
                          onChange={(e) => onArchiveTimeChange(e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {activeCategory.cycle.mode !== 'none' && (
                    <div className="cycle-milestones flex flex-col gap-1.5">
                      <span className="field-label">会议节点</span>
                      {activeCategory.cycle.milestones.length > 0 && (
                        <div className="ms-list flex flex-wrap gap-1">
                          {activeCategory.cycle.milestones.map((ms) => (
                            <span key={ms.id} className="ms-chip tnum inline-flex items-center gap-1">
                              {weekdayShort(ms.weekday)} {ms.time} {ms.label}
                              <button
                                type="button"
                                className="ms-del inline-flex items-center justify-center"
                                aria-label="删除节点"
                                onClick={() => removeMilestone(ms.id)}
                              >
                                <Icon name="close" size={10} />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                      <form className="ms-add-row flex items-center gap-1.5" onSubmit={addMilestone}>
                        <ThemedSelect
                          size="xs"
                          className="w-[64px] flex-none"
                          value={String(newMsWeekday)}
                          ariaLabel="节点星期"
                          options={WEEKDAY_OPTIONS.map((w) => ({
                            value: String(w.value),
                            label: w.short
                          }))}
                          onChange={(val) => setNewMsWeekday(Number(val))}
                        />
                        <input
                          value={newMsTime}
                          onChange={(e) => setNewMsTime(e.target.value)}
                          className="mini-time tnum lg-glass-input h-6 px-1.5 rounded-control text-ink text-xs font-mono tabular-nums"
                          type="time"
                          aria-label="节点时间"
                        />
                        <input
                          value={newMsLabel}
                          onChange={(e) => setNewMsLabel(e.target.value)}
                          className="mini-input lg-glass-input flex-1 min-w-0 h-6 px-2 rounded-control text-ink text-xs placeholder:text-ink-2"
                          type="text"
                          maxLength={12}
                          placeholder="节点名称"
                          aria-label="节点名称"
                        />
                        <UiButton type="submit" variant="secondary" size="sm">
                          添加
                        </UiButton>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {/* 面板内状态 / 错误提示条（不弹独立 Toast） */}
              {bannerNode}

              {/* 主体（翻页视角逐行 85ms 错峰滑入） */}
              <div ref={bodyStageRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
                {!activeCategory ? (
                  showDelayedLoading ? (
                    loadingSkeleton
                  ) : loading ? null : (
                    <QuietEmptyState
                      art={stickyEmptyArt}
                      title="还没有便签类别"
                      description="建一个类别，开始记录这一期的要点"
                      action={{ label: '新建类别', icon: 'plus', onClick: startAddCategory }}
                      dataAttrs={stickyEmptyAttrs}
                    />
                  )
                ) : viewTab === 'current' ? (
                  <QuietPreviewLayout
                    mode="overlay"
                    open={showArchiveBar}
                    reducedMotion={reducedMotion}
                    className="sticky-current-layout"
                    list={currentStage}
                    preview={archiveSheet}
                  />
                ) : (
                  historyStage
                )}
              </div>

              {/* 共享防裁切行浮层菜单（按钮触发与右键触发统一走 IslandPopover） */}
              <IslandPopover
                open={Boolean(rowMenu && activeRowMenuItem && activeCategory)}
                onClose={closeRowMenu}
                anchorRef={rowMenu?.fromButton ? rowMenuAnchorRef : undefined}
                anchorPoint={rowMenu?.anchorPoint ?? null}
                align="end"
                minWidth={136}
                maxWidth={184}
                role="menu"
                ariaLabel="便签条目操作菜单"
                className="row-ctx-menu"
              >
                {activeRowMenuItem && activeCategory && (
                  <>
                    <IslandPopoverItem icon="edit" onClick={handleMenuToggleRemark}>
                      {getMenuRemarkActionLabel(activeRowMenuItem)}
                    </IslandPopoverItem>
                    <IslandPopoverItem
                      leading={<span className="w-3 text-center text-ink-2" aria-hidden="true">↑</span>}
                      disabled={activeRowMenuIndex <= 0}
                      onClick={() => handleMenuMove(-1)}
                    >
                      上移
                    </IslandPopoverItem>
                    <IslandPopoverItem
                      leading={<span className="w-3 text-center text-ink-2" aria-hidden="true">↓</span>}
                      disabled={
                        activeRowMenuIndex < 0 ||
                        activeRowMenuIndex >= activeCategory.items.length - 1
                      }
                      onClick={() => handleMenuMove(1)}
                    >
                      下移
                    </IslandPopoverItem>
                    <IslandPopoverSeparator />
                    <IslandPopoverItem
                      icon="trash"
                      danger
                      active={confirmMenuDelete}
                      onClick={handleMenuRemove}
                    >
                      {confirmMenuDelete ? '确认删除' : '删除'}
                    </IslandPopoverItem>
                  </>
                )}
              </IslandPopover>

              {/* 历史归档行菜单 */}
              <IslandPopover
                open={Boolean(archiveMenu && archiveMenuTarget)}
                onClose={closeArchiveMenu}
                anchorRef={archiveMenu?.point ? undefined : archiveMenuAnchorRef}
                anchorPoint={archiveMenu?.point ?? null}
                align="end"
                minWidth={168}
                maxWidth={224}
                role="menu"
                ariaLabel="历史归档操作菜单"
                className="row-ctx-menu"
              >
                {archiveMenuTarget && (
                  <>
                    {embedded && (
                      <IslandPopoverItem
                        icon="eye"
                        onClick={() => {
                          const index = displayedArchives.findIndex((a) => a.id === archiveMenuTarget.id)
                          closeArchiveMenu()
                          if (index < 0) return
                          toggleArchivePreview(index)
                          restoreFocusTo(() => archiveScrollRef.current)
                        }}
                      >
                        {historyPreviewShown && selectedArchive?.id === archiveMenuTarget.id ? '收起预览' : '预览'}
                      </IslandPopoverItem>
                    )}
                    <IslandPopoverItem
                      icon="copy"
                      onClick={() => {
                        const arc = archiveMenuTarget
                        closeArchiveMenu()
                        void copyArchive(arc)
                      }}
                    >
                      复制该期要点
                    </IslandPopoverItem>
                    <IslandPopoverItem
                      icon="pin"
                      onClick={() => {
                        const id = archiveMenuTarget.id
                        closeArchiveMenu()
                        void handlePinArchive(id)
                      }}
                    >
                      在独立便利贴窗口中打开
                    </IslandPopoverItem>
                    <IslandPopoverSeparator />
                    <IslandPopoverItem
                      icon="trash"
                      danger
                      active={confirmDeleteArchiveId === archiveMenuTarget.id}
                      onClick={() => {
                        const id = archiveMenuTarget.id
                        if (confirmDeleteArchiveId !== id) {
                          setConfirmDeleteArchiveId(id)
                          return
                        }
                        closeArchiveMenu()
                        void handleDeleteArchive(id)
                      }}
                    >
                      {confirmDeleteArchiveId === archiveMenuTarget.id ? '再次点击确认删除' : '删除该条归档'}
                    </IslandPopoverItem>
                  </>
                )}
              </IslandPopover>
            </div>
          </div>
        )}
      </section>
    )
  }
)

export default StickyNotesView
