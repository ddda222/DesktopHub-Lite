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
import {
  IslandPopover,
  IslandPopoverItem,
  IslandPopoverSeparator
} from '@/components/IslandPopover'
import SlidingTabs from '@/components/SlidingTabs'
import { ThemedSelect } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { RbGradualBlur, RbSpringCheck } from '@/components/rb'
import { GlassLens } from '@/components/liquid-glass'
import { invokeHost } from '@/lib/desktop/desktop'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useElasticDelete } from '@/lib/useElasticDelete'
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
    const viewSegRef = useRef<HTMLDivElement | null>(null)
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
    const [expandedArchiveIds, setExpandedArchiveIds] = useState<Set<string>>(() => new Set())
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
    const renameCategoryInputRef = useRef<HTMLInputElement | null>(null)
    const quickAddInputRef = useRef<HTMLInputElement | null>(null)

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
    const currentItems = activeCategory?.items ?? []
    const displayedItems = currentItems
    const displayedItemOffset = 0
    const displayedItemOffsetRef = useRef(displayedItemOffset)
    displayedItemOffsetRef.current = displayedItemOffset
    const displayedArchives = filteredArchives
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

    const markTextareaActiveEditing = useCallback((el: HTMLTextAreaElement): void => {
      el.dataset.stickyPassiveFocus = 'false'
      clearTimeout(passiveFocusTimerRef.current)
      passiveFocusTimerRef.current = setTimeout(() => {
        el.dataset.stickyPassiveFocus = 'true'
      }, 4000)
    }, [])

    const scheduleAutoSizeAll = useCallback((): void => {
      if (resizeRafIdRef.current) cancelAnimationFrame(resizeRafIdRef.current)
      resizeRafIdRef.current = requestAnimationFrame(() => {
        resizeRafIdRef.current = 0
        // 灵动岛展开/收起弹簧飞行期跳过强制同步回流，延后一次补测
        if (workspaceRef.current?.closest('.island-hit-area.moving, .island.is-collapsing')) {
          clearTimeout(stickyDeferredResizeRef.current)
          stickyDeferredResizeRef.current = setTimeout(() => scheduleAutoSizeAll(), 260)
          return
        }
        const els = [
          ...Array.from(itemInputRefs.current.values()),
          ...Array.from(remarkInputRefs.current.values())
        ]
        if (els.length === 0) return
        // Batch Reads Before Writes：消除循环内读写交替触发布局抖动
        const borders = els.map((el) => el.offsetHeight - el.clientHeight)
        for (const el of els) el.style.height = 'auto'
        const scrollHeights = els.map((el) => el.scrollHeight)
        for (let i = 0; i < els.length; i += 1) {
          els[i].style.height = `${Math.max(22, scrollHeights[i] + borders[i])}px`
        }
      })
    }, [])

    useEffect(() => {
      scheduleAutoSizeAll()
    }, [activeCategory?.id, viewTab, scheduleAutoSizeAll])

    const lastWorkspaceWidthRef = useRef<number>(-1)

    useEffect(() => {
      scheduleAutoSizeAll()
      let observer: ResizeObserver | null = null
      if (typeof ResizeObserver !== 'undefined' && workspaceRef.current) {
        lastWorkspaceWidthRef.current = Math.round(workspaceRef.current.clientWidth)
        observer = new ResizeObserver(() => {
          const w = Math.round(workspaceRef.current?.clientWidth ?? 0)
          if (w <= 0 || w === lastWorkspaceWidthRef.current) return
          lastWorkspaceWidthRef.current = w
          scheduleAutoSizeAll()
        })
        observer.observe(workspaceRef.current)
      }
      return () => {
        observer?.disconnect()
      }
    }, [scheduleAutoSizeAll])

    const itemRefCallbacksRef = useRef(new Map<string, (el: HTMLTextAreaElement | null) => void>())
    const remarkRefCallbacksRef = useRef(new Map<string, (el: HTMLTextAreaElement | null) => void>())

    const getItemRefCallback = useCallback((id: string) => {
      let cb = itemRefCallbacksRef.current.get(id)
      if (!cb) {
        cb = (el: HTMLTextAreaElement | null) => {
          if (el) {
            if (itemInputRefs.current.get(id) === el) return
            itemInputRefs.current.set(id, el)
            autoSizeTextarea(el)
          } else {
            itemInputRefs.current.delete(id)
            itemRefCallbacksRef.current.delete(id)
          }
        }
        itemRefCallbacksRef.current.set(id, cb)
      }
      return cb
    }, [])

    const getRemarkRefCallback = useCallback((id: string) => {
      let cb = remarkRefCallbacksRef.current.get(id)
      if (!cb) {
        cb = (el: HTMLTextAreaElement | null) => {
          if (el) {
            if (remarkInputRefs.current.get(id) === el) return
            remarkInputRefs.current.set(id, el)
            autoSizeTextarea(el)
          } else {
            remarkInputRefs.current.delete(id)
            remarkRefCallbacksRef.current.delete(id)
          }
        }
        remarkRefCallbacksRef.current.set(id, cb)
      }
      return cb
    }, [])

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
        setExpandedArchiveIds(new Set())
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

    const commitRenameCategory = useCallback((): void => {
      const id = renamingCategoryId
      setRenamingCategoryId(null)
      if (!id) return
      const name = renameDraft.trim()
      if (!name) return
      const trimmed = name.slice(0, 30)
      mutateStore(
        (prev) => ({
          ...prev,
          categories: prev.categories.map((c) => (c.id === id ? { ...c, name: trimmed } : c))
        }),
        { immediate: true, categoryId: id }
      )
    }, [renamingCategoryId, renameDraft, mutateStore])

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
      (event: ReactMouseEvent<HTMLLIElement>, idx: number, item: StickyNoteItem): void => {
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

    const handleMenuToggleRemark = useCallback((): void => {
      const item = activeRowMenuItem
      if (!item) return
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
    }, [activeRowMenuItem, openNoteItemIds, toggleItemNote, closeRowMenu])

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
      async (items: ReadonlyArray<StickyNoteItem>, label = '已复制汇报要点'): Promise<void> => {
        const text = formatStickyReportText(items)
        if (!text) {
          flashBanner('当前暂无可复制的记录内容')
          return
        }
        try {
          await invokeHost('copy_island_text', { text })
          setCopiedNotice(true)
          clearTimeout(copiedTimerRef.current)
          copiedTimerRef.current = setTimeout(() => {
            setCopiedNotice(false)
          }, 1500)
          flashBanner(label)
        } catch (error) {
          flashBanner(`复制失败：${String(error)}`)
        }
      },
      [flashBanner]
    )

    const openArchivePrompt = useCallback((): void => {
      const cat = activeCategoryRef.current
      if (!cat || !hasNonEmptyItems) {
        flashBanner('当前期还没有可归档的条目')
        return
      }
      setArchiveTitleDraft(`${cat.name} · ${cycleStatus?.rangeLabel || '本期'}`)
      setKeepUnfinished(cat.items.some((i) => !i.done && i.text.trim()))
      setShowArchiveBar(true)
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
          flashBanner('已归档到历史记录，并开启新周期')
        }
      } finally {
        setArchiving(false)
      }
    }, [archiving, archiveCategory, archiveTitleDraft, cycleStatus, keepUnfinished, flashBanner])

    const toggleArchiveExpand = useCallback((id: string): void => {
      setExpandedArchiveIds((prev) => {
        const next = new Set(prev)
        if (next.has(id)) next.delete(id)
        else next.add(id)
        return next
      })
    }, [])

    const handleDeleteArchive = useCallback(
      async (archiveId: string): Promise<void> => {
        const cat = activeCategoryRef.current
        if (!cat) return
        setConfirmDeleteArchiveId(null)
        const ok = await deleteArchive(cat.id, archiveId)
        if (!ok) return
        setExpandedArchiveIds((prev) => {
          if (!prev.has(archiveId)) return prev
          const next = new Set(prev)
          next.delete(archiveId)
          return next
        })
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
        dragCleanupRef.current?.()
      }
    }, [])

    void readerTheme
    const workspaceClass = [
      'sticky-workspace relative flex flex-col w-full h-full min-h-0 min-w-0 text-ink',
      standalone ? 'is-standalone p-3 bg-transparent' : '',
      embedded ? 'is-embedded' : ''
    ]
      .filter(Boolean)
      .join(' ')

    return (
      <section ref={workspaceRef} data-dhl-part="sticky-panel" className={workspaceClass} aria-label="周期汇报便利贴">
        {lockedArchive ? (
          <>
            <div className="locked-archive-bar flex-none flex items-center justify-between gap-2 pb-2 mb-2 border-b border-line">
              <div
                className="locked-meta flex flex-col min-w-0 gap-0.5"
                title={`${lockedArchive.rangeLabel} · 归档于 ${formatArchiveTime(lockedArchive.archivedAt)}`}
              >
                <strong className="text-sm font-semibold text-ink break-words">
                  {lockedArchive.title}
                </strong>
                <span className="tnum text-xs text-ink-2 tabular-nums leading-snug [overflow-wrap:anywhere]">
                  {lockedArchive.rangeLabel}
                </span>
                <span className="tnum text-xs text-ink-2 tabular-nums leading-snug whitespace-nowrap">
                  归档于 {formatArchiveTime(lockedArchive.archivedAt)}
                </span>
              </div>
              <div className="locked-ops flex-none inline-flex items-center gap-1.5">
                <UiButton
                  variant="primary"
                  size="sm"
                  leadingIcon={<Icon name="copy" size={11} />}
                  onClick={() => void copyItemsAsReport(lockedArchive.items, '已复制历史归档要点')}
                >
                  复制
                </UiButton>
                <UiButton variant="secondary" size="sm" onClick={() => setLockedArchiveId(null)}>
                  切回当前期
                </UiButton>
              </div>
            </div>

            <ol className="archive-readonly-list scroll-y list-none m-0 p-0 flex-1 min-h-0 overflow-y-auto flex flex-col divide-y divide-line">
              {lockedArchive.items.map((item, idx) => {
                const noteKey = `ro:${lockedArchive.id}:${item.id}`
                const noteExpanded = expandedHistoryNoteIds.has(noteKey)
                const ts = formatItemTimestamp(item)
                return (
                  <li key={item.id} className="history-item-card is-readonly flex flex-col gap-1 py-2 px-1">
                    <div className="history-item-head flex items-baseline gap-1.5 min-w-0">
                      <span className="history-item-num tnum flex-none text-meta text-ink-2 tabular-nums">
                        {idx + 1}.
                      </span>
                      <strong
                        className={`history-item-title flex-1 min-w-0 text-sm font-medium break-words ${
                          item.done ? 'is-done line-through text-ink-2' : 'text-ink'
                        }`}
                      >
                        {item.text || '（空条目）'}
                      </strong>
                      {(item.done || ts) && (
                        <span className="history-item-meta tnum flex-none inline-flex items-center gap-1 text-meta text-ink-2 tabular-nums">
                          {item.done && (
                            <span className="history-status-pill px-1.5 py-0.5 rounded-badge bg-success-weak text-success text-meta font-medium">
                              已完成
                            </span>
                          )}
                          {ts && <span className="history-time-text">{ts}</span>}
                        </span>
                      )}
                    </div>
                    {item.note && item.note.trim() && (
                      <p
                        className={`history-item-note m-0 pl-4 text-xs text-ink-2 cursor-pointer whitespace-pre-wrap break-words ${
                          noteExpanded ? 'is-expanded' : 'line-clamp-2'
                        }`}
                        role="button"
                        tabIndex={0}
                        aria-expanded={noteExpanded}
                        onClick={() => toggleHistoryNoteExpand(noteKey)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggleHistoryNoteExpand(noteKey)
                          }
                        }}
                      >
                        {item.note}
                      </p>
                    )}
                  </li>
                )
              })}
            </ol>
          </>
        ) : (
          <div
            className={`wb flex-1 min-h-0 min-w-0 flex flex-col ${
              embedded ? 'gap-1.5' : 'gap-2'
            }`}
          >
            {/* 灵动岛内嵌视图：撤销 152px 左侧栏，改全宽 472px 单栏（Row1 类别下拉+纯字页签+静默动作 / Row2 极轻周期与超期提醒条） */}
            {embedded && (
              <header data-fx-fixed="true" className="sticky-embedded-header flex-none flex flex-col gap-1">
                <div className="dhl-page-toolbar justify-between gap-2 min-w-0">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <button
                      ref={catMenuBtnRef}
                      type="button"
                      className={`dhl-live-trigger max-w-[160px] !text-tab font-semibold text-ink${catMenuOpen ? ' is-open' : ''}`}
                      aria-haspopup="menu"
                      aria-expanded={catMenuOpen}
                      aria-label="切换或管理便签类别"
                      onClick={() => setCatMenuOpen((prev) => !prev)}
                    >
                      <span className="min-w-0 truncate">{activeCategory?.name || '便签'}</span>
                      {activeCategory && countNonEmptyItems(activeCategory) > 0 && (
                        <span className="font-mono text-meta font-normal text-ink-2 tabular-nums">
                          {countNonEmptyItems(activeCategory)}
                        </span>
                      )}
                      <Icon name="chevron-down" size={11} className="flex-none text-ink-3" />
                    </button>

                    {activeCategory && (
                      <SlidingTabs
                        activeKey={viewTab}
                        ariaLabel="便签视图"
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
                            <span className="dhl-tab-count">{activeCategory.archives.length}</span>
                          )}
                        </button>
                      </SlidingTabs>
                    )}
                  </div>

                  {activeCategory && (
                    <div className="flex flex-none items-center gap-0.5">
                      {viewTab === 'current' && (
                        <>
                          <button
                            type="button"
                            className={`dhl-btn-verb px-1.5${copiedNotice ? ' is-active text-success' : ''}`}
                            disabled={!hasNonEmptyItems}
                            title="整理为 1. 2. 3. 格式复制到剪贴板"
                            aria-label="复制汇报要点"
                            onClick={() => void copyItemsAsReport(activeCategory.items)}
                          >
                            {copiedNotice ? '已复制' : '复制汇报'}
                          </button>
                          {!cycleStatus?.isOverdue && (
                            <button
                              type="button"
                              className="dhl-btn-verb px-1.5"
                              disabled={!hasNonEmptyItems}
                              title="将本期要点存入历史记录并开启下一周期"
                              aria-label="归档本期"
                              onClick={openArchivePrompt}
                            >
                              归档
                            </button>
                          )}
                        </>
                      )}
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        active={showCycleEditor}
                        title="周期与类别设置"
                        aria-label="周期与类别设置"
                        onClick={() => setShowCycleEditor((v) => !v)}
                      >
                        <Icon name="settings" size={13} />
                      </UiButton>
                      {!standalone && (
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          className="pin-action-btn"
                          title="将当前类别以独立无边框窗口钉在屏幕上（支持会议/录屏隐身）"
                          aria-label="钉到桌面"
                          onClick={() => void handlePinCurrent()}
                        >
                          <Icon name="pin" size={13} />
                        </UiButton>
                      )}
                    </div>
                  )}
                </div>

                {/* 内嵌新建类别内联条 */}
                {addingCategory && (
                  <form
                    className="cat-add-form flex items-center gap-1.5 border-b border-line pb-1"
                    onSubmit={(e) => {
                      e.preventDefault()
                      commitAddCategory()
                    }}
                  >
                    <input
                      ref={addCategoryInputRef}
                      value={newCategoryName}
                      onChange={(e) => setNewCategoryName(e.target.value)}
                      className="sticky-cat-input lg-glass-input flex-1 min-w-0 h-6 px-2 rounded-control text-ink text-xs placeholder:text-ink-3"
                      type="text"
                      maxLength={30}
                      placeholder="输入新类别名称…"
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

                {/* Row 2：极轻周期与超期归档提醒条 */}
                {activeCategory && cycleStatus && (
                  <div className="dhl-live-strip text-ctrl">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      {cycleStatus.isOverdue ? (
                        <>
                          <span className="h-1.5 w-1.5 flex-none rounded-full bg-warning" aria-hidden="true" />
                          <span className="min-w-0 truncate font-medium text-warning">
                            已过截止（{cycleStatus.deadlineLabel}）
                          </span>
                        </>
                      ) : (
                        <span className="min-w-0 truncate text-ink-2 tabular-nums" title={compactCycleLine}>
                          {compactCycleLine || shortRangeLabel}
                        </span>
                      )}
                      {saving && <span className="flex-none text-accent-ink">保存中…</span>}
                    </div>
                    <div className="flex flex-none items-center gap-1.5">
                      {cycleStatus.isOverdue ? (
                        <button
                          type="button"
                          className="dhl-btn-verb h-5 min-h-5 px-1.5 font-medium text-warning"
                          onClick={openArchivePrompt}
                        >
                          一键归档
                        </button>
                      ) : (
                        <span className="font-mono text-meta text-ink-2 tabular-nums">
                          {activeCategory.items.filter((i) => i.done && i.text.trim()).length}/
                          {countNonEmptyItems(activeCategory)} 完成
                        </span>
                      )}
                    </div>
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
                  <IslandPopoverSeparator />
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

            {/* 非内嵌视图：精简两行低噪头部 */}
            {!embedded && (
              <header data-fx-fixed="true" className="sticky-header relative flex-none flex flex-col gap-1.5 px-0.5 py-0.5 mb-1">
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
                          className={`cat-tab flex-none inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-xs whitespace-nowrap transition-colors ${
                            active
                              ? 'is-active lg-chip-active'
                              : 'lg-glass-chip text-ink-2 font-medium hover:text-ink'
                          }`}
                          aria-selected={active}
                          onClick={() => selectCategory(cat.id)}
                          onDoubleClick={() => beginRenameCategory(cat.id)}
                        >
                          <span className="cat-name">{cat.name}</span>
                          {nonEmpty > 0 && (
                            <span className={`cat-badge tnum font-mono text-meta tabular-nums ${active ? 'opacity-85' : 'text-ink-3'}`}>
                              {nonEmpty}
                            </span>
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
                          className="sticky-cat-input lg-glass-input w-24 h-6 px-2 rounded-control text-ink text-xs placeholder:text-ink-2"
                          type="text"
                          maxLength={30}
                          placeholder="类别名"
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
                        size="sm"
                        iconOnly
                        className="cat-add-btn flex-none"
                        title="新建自定义便签类别"
                        aria-label="新建便签类别"
                        onClick={startAddCategory}
                      >
                        <Icon name="plus" size={13} />
                      </UiButton>
                    )}
                  </div>

                  <div className="head-controls flex-none inline-flex items-center gap-1.5">
                    {activeCategory && (
                      <div
                        ref={viewSegRef}
                        className="view-seg seg dhl-seg dhl-seg-sm has-thumb relative inline-flex items-center"
                        role="tablist"
                        aria-label="便签视图"
                      >
                        <GlassLens
                          containerRef={viewSegRef}
                          activeKey={viewTab}
                          activeSelector=".seg-tab.is-on"
                          radius="var(--r-inner, 6px)"
                          disabled={reducedMotion}
                        />
                        <button
                          type="button"
                          role="tab"
                          className={`seg-tab seg-item${
                            viewTab === 'current' ? ' is-on is-active' : ''
                          }`}
                          aria-selected={viewTab === 'current'}
                          onClick={() => switchViewTab('current')}
                        >
                          当前
                        </button>
                        <button
                          type="button"
                          role="tab"
                          className={`seg-tab seg-item gap-1${
                            viewTab === 'history' ? ' is-on is-active' : ''
                          }`}
                          aria-selected={viewTab === 'history'}
                          onClick={() => switchViewTab('history')}
                        >
                          历史
                          {activeCategory.archives.length > 0 && (
                            <span className="seg-count tnum tabular-nums">
                              {activeCategory.archives.length}
                            </span>
                          )}
                        </button>
                      </div>
                    )}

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
                  <div className="head-meta flex items-center justify-between gap-2 text-xs text-ink-2">
                    <div className="meta-info flex items-center gap-1.5 min-w-0">
                      <span className="meta-text tnum truncate tabular-nums" title={compactCycleLine}>{shortRangeLabel}</span>
                      {cycleStatus.isOverdue && (
                        <span
                          className="meta-overdue-dot flex-none w-1.5 h-1.5 rounded-full bg-danger"
                          title={`本期已过截止时间（${cycleStatus.deadlineLabel}）`}
                        />
                      )}
                      {saving && <span className="save-dot flex-none text-accent-ink">保存中…</span>}
                    </div>

                    <div className="meta-actions flex-none inline-flex items-center gap-0.5">
                      {viewTab === 'current' && (
                        <>
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
                            active={copiedNotice}
                            className={copiedNotice ? '!bg-success-weak !text-success' : ''}
                            disabled={!hasNonEmptyItems}
                            title="整理为 1. 2. 3. 格式复制到剪贴板"
                            aria-label="复制汇报要点"
                            onClick={() => void copyItemsAsReport(activeCategory.items)}
                          >
                            <Icon name={copiedNotice ? 'check' : 'copy'} size={14} />
                          </UiButton>
                          <UiButton
                            variant="ghost"
                            size="sm"
                            iconOnly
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
                        size="sm"
                        iconOnly
                        active={showCycleEditor}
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
                <div className="inline-bar flex-none flex items-center gap-1.5 p-1.5 rounded-control bg-[var(--glass-chip-bg)] border border-line">
                  <input
                    ref={renameCategoryInputRef}
                    value={renameDraft}
                    onChange={(e) => setRenameDraft(e.target.value)}
                    className="sticky-rename-input lg-glass-input flex-1 min-w-0 h-6 px-2 rounded-control text-ink text-xs"
                    type="text"
                    maxLength={30}
                    placeholder="类别名称"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        commitRenameCategory()
                      } else if (e.key === 'Escape') {
                        setRenamingCategoryId(null)
                      }
                    }}
                  />
                  <UiButton variant="primary" size="sm" onClick={commitRenameCategory}>
                    确定
                  </UiButton>
                  <UiButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setRenamingCategoryId(null)}
                  >
                    取消
                  </UiButton>
                </div>
              )}

              {/* 独立窗/非内嵌态超期归档轻提示（内嵌态已并入 Row 2 极轻条） */}
              {!embedded && cycleStatus?.isOverdue && (
                <div
                  className="overdue-bar flex-none flex items-center justify-between gap-2 px-3 py-1.5 rounded-control bg-warning-weak border border-warning/25 text-xs text-warning"
                  role="status"
                >
                  <span className="truncate">本期已过截止（{cycleStatus.deadlineLabel}）</span>
                  <button
                    type="button"
                    className="ghost-text-btn is-accent flex-none text-xs font-semibold text-accent-ink hover:underline"
                    onClick={openArchivePrompt}
                  >
                    一键归档并开启下期
                  </button>
                </div>
              )}

              {/* 折叠式周期规则 & 类别管理区 */}
              {showCycleEditor && activeCategory && (
                <div className="cycle-editor scroll-y flex-none max-h-[72%] overflow-y-auto flex flex-col gap-2 p-3 rounded-card bg-[var(--glass-chip-bg)] border border-line text-xs">
                  <div className="cycle-row flex items-center justify-between gap-2">
                    <span className="field-label flex-none text-xs font-medium text-ink-2">类别</span>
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
                            <UiButton
                              variant="danger"
                              size="sm"
                              onClick={removeActiveCategory}
                            >
                              确认删除
                            </UiButton>
                            <UiButton
                              variant="secondary"
                              size="sm"
                              onClick={() => setConfirmDeleteCategory(false)}
                            >
                              取消
                            </UiButton>
                          </>
                        ))}
                    </div>
                  </div>

                  <div className="cycle-row flex items-center justify-between gap-2">
                    <span className="field-label flex-none text-xs font-medium text-ink-2">周期</span>
                    <div className="mode-pills seg dhl-seg dhl-seg-sm seg-wrap inline-flex items-center">
                      {CYCLE_MODE_OPTIONS.map((opt) => (
                        <button
                          key={opt.value}
                          type="button"
                          className={`mode-pill seg-item${
                            activeCategory.cycle.mode === opt.value
                              ? ' is-on is-active lg-glass-selected'
                              : ''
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
                      <span className="field-label flex-none text-xs font-medium text-ink-2">
                        归档截止
                      </span>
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
                    <div className="cycle-milestones flex flex-col gap-1.5 pt-1 border-t border-line">
                      <span className="field-label text-xs font-medium text-ink-2">会议节点</span>
                      <div className="ms-list flex flex-wrap gap-1">
                        {activeCategory.cycle.milestones.map((ms) => (
                          <span
                            key={ms.id}
                            className="ms-chip tnum inline-flex items-center gap-1 px-2 py-0.5 rounded-pill bg-[var(--glass-chip-bg)] border border-[var(--glass-chip-border)] text-meta text-ink-2 tabular-nums"
                          >
                            {weekdayShort(ms.weekday)} {ms.time} {ms.label}
                            <button
                              type="button"
                              className="ms-del inline-flex items-center justify-center w-3.5 h-3.5 rounded-badge hover:bg-danger-weak hover:text-danger"
                              aria-label="删除节点"
                              onClick={() => removeMilestone(ms.id)}
                            >
                              ×
                            </button>
                          </span>
                        ))}
                      </div>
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
                        />
                        <UiButton type="submit" variant="secondary" size="sm">
                          添加
                        </UiButton>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {/* 内联归档确认条 */}
              {showArchiveBar && viewTab === 'current' && (
                <div className="archive-bar lg-glass-card flex-none flex flex-col gap-2 p-3 rounded-card">
                  <input
                    value={archiveTitleDraft}
                    onChange={(e) => setArchiveTitleDraft(e.target.value)}
                    className="archive-title-input lg-glass-input w-full h-7 px-2.5 rounded-control text-ink text-xs placeholder:text-ink-2"
                    type="text"
                    maxLength={60}
                    placeholder="归档标题"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        void confirmArchiveNow()
                      }
                    }}
                  />
                  <div className="archive-bar-bottom flex items-center justify-between gap-2">
                    <label className="keep-check inline-flex items-center gap-1.5 text-xs text-ink-2 cursor-pointer">
                      <input
                        checked={keepUnfinished}
                        onChange={(e) => setKeepUnfinished(e.target.checked)}
                        type="checkbox"
                        className="w-3.5 h-3.5 accent-[var(--accent)]"
                      />
                      <span>保留未完成项到下期</span>
                    </label>
                    <div className="archive-bar-btns inline-flex items-center gap-1.5">
                      <UiButton
                        variant="primary"
                        size="sm"
                        loading={archiving}
                        onClick={() => void confirmArchiveNow()}
                      >
                        {archiving ? '归档中…' : '确认归档'}
                      </UiButton>
                      <UiButton
                        variant="secondary"
                        size="sm"
                        onClick={() => setShowArchiveBar(false)}
                      >
                        取消
                      </UiButton>
                    </div>
                  </div>
                </div>
              )}

              {/* 内联状态 / 错误提示条 */}
              {(syncError || inlineBanner) && (
                <div
                  className={`banner-strip flex-none px-3 py-1.5 rounded-control text-xs font-medium ${
                    syncError
                      ? 'is-error bg-danger-weak text-danger border border-danger/25'
                      : 'bg-success-weak text-success border border-success/25'
                  }`}
                  role="status"
                >
                  <span>{syncError || inlineBanner}</span>
                </div>
              )}

              {/* 主体（翻页视角逐行 85ms 错峰滑入） */}
              <div ref={bodyStageRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
              {!activeCategory && showDelayedLoading ? (
                <p data-fx-row="item" className="empty-msg m-0 py-8 text-center text-xs text-ink-2">读取中…</p>
              ) : activeCategory && viewTab === 'current' ? (
                <div className="items-stage flex-1 min-h-0 flex flex-col gap-1.5 overflow-hidden">
                  <div
                    ref={itemsScrollRef}
                    className="items-card scroll-y flex flex-1 min-h-0 flex-col overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] pr-0.5"
                    onScroll={closeRowMenu}
                  >
                    {showDelayedLoading && !activeCategory.items.length ? (
                      <p data-fx-row="item" className="empty-msg m-0 py-6 text-center text-xs text-ink-2">读取中…</p>
                    ) : (
                      <ol
                        ref={numberedListRef}
                        className="numbered-list list-none m-0 p-0.5 flex flex-col gap-1"
                      >
                        {displayedItems.map((item, localIdx) => {
                          const idx = displayedItemOffset + localIdx
                          const rowClass = [
                            'note-row group relative flex flex-col py-1 px-1.5',
                            embedded
                              ? 'dhl-row-flat'
                              : 'rounded-control border border-[var(--line)] bg-[var(--glass-surface-bg)] transition-colors hover:bg-[var(--hover)]',
                            item.done ? 'is-done opacity-70' : '',
                            draggingItemIdx === idx ? 'is-dragging opacity-45 bg-[var(--glass-chip-bg)]' : '',
                            dragOverIdx === idx && dragInsertPos === 'before'
                              ? 'is-drop-before'
                              : '',
                            dragOverIdx === idx && dragInsertPos === 'after' ? 'is-drop-after' : '',
                            rowMenu?.itemId === item.id ? 'is-menu-open bg-[var(--hover)]' : '',
                            noteElasticDelete.isDeleting(item.id) ? 'dhl-row-deleting' : ''
                          ]
                            .filter(Boolean)
                            .join(' ')

                          return (
                            <li
                              key={item.id}
                              data-fx-row="item"
                              data-delete-id={item.id}
                              className={rowClass}
                              onContextMenu={(e) => openRowContextMenu(e, idx, item)}
                            >
                              <div className="note-line flex items-center gap-1.5 min-w-0 min-h-[28px]">
                                <button
                                  type="button"
                                  className="drag-handle flex-none inline-flex items-center justify-center w-3.5 h-5 rounded text-ink-3 opacity-35 cursor-grab transition-opacity touch-none select-none group-hover:opacity-100 hover:text-ink focus-visible:opacity-100 disabled:opacity-25 disabled:cursor-default"
                                  disabled={activeCategory.items.length <= 1}
                                  aria-label="拖拽排序"
                                  onPointerDown={(e) => onDragHandlePointerDown(e, idx)}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    e.preventDefault()
                                  }}
                                >
                                  <Icon name="grip" size={11} />
                                </button>
                                <span
                                  className="w-4 flex-none text-right font-mono text-meta text-ink-3 tabular-nums select-none"
                                  aria-hidden="true"
                                >
                                  {idx + 1}.
                                </span>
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
                                  className={`dhl-bare-textarea item-input flex-1 min-w-0 py-0.5 px-1.5 rounded-inner border border-transparent bg-transparent resize-none text-body leading-[1.42] placeholder:text-ink-3 overflow-hidden focus:bg-[var(--well-bg)] focus:border-[var(--line-strong)] ${
                                    item.done ? 'line-through text-ink-3' : 'text-ink'
                                  }`}
                                  placeholder="输入待办条目…"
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
                                {item.done ? (
                                  <span
                                    className="inline-flex flex-none items-center gap-1 rounded-full border px-1.5 py-[1px] text-meta font-medium"
                                    style={{
                                      background: 'var(--success-weak)',
                                      color: 'var(--success)',
                                      borderColor: 'color-mix(in srgb, var(--success) 32%, transparent)'
                                    }}
                                  >
                                    <span className="h-1 w-1 rounded-full" style={{ background: 'var(--success)' }} />
                                    已完成
                                  </span>
                                ) : Boolean(item.note?.trim()) ? (
                                  <span
                                    className="inline-flex flex-none items-center gap-1 rounded-full border px-1.5 py-[1px] text-meta font-medium"
                                    style={{
                                      background: 'var(--glass-chip-bg)',
                                      color: 'var(--text-2)',
                                      borderColor: 'var(--line)'
                                    }}
                                  >
                                    <span className="h-1 w-1 rounded-full" style={{ background: 'var(--text-3)' }} />
                                    有备注
                                  </span>
                                ) : null}
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  active={rowMenu?.itemId === item.id}
                                  className={`row-more-btn flex-none ${
                                    rowMenu?.itemId === item.id
                                      ? 'is-open opacity-100'
                                      : 'opacity-45 group-hover:opacity-100 group-focus-within:opacity-100'
                                  }`}
                                  aria-label="更多操作"
                                  aria-haspopup="menu"
                                  aria-expanded={rowMenu?.itemId === item.id}
                                  onClick={(e) => toggleRowMoreMenu(e, idx, item)}
                                >
                                  <Icon name="more" size={13} />
                                </UiButton>
                              </div>

                              {(openNoteItemIds.has(item.id) || Boolean(item.note)) && (
                                <div className="note-remark-row pl-12 pr-6 pt-0.5">
                                  <textarea
                                    ref={getRemarkRefCallback(item.id)}
                                    data-dhl-part="textarea"
                                    value={item.note}
                                    rows={1}
                                    className="remark-input lg-glass-input w-full py-0.5 px-2 rounded-control text-xs leading-relaxed text-ink-2 placeholder:text-ink-2 resize-none overflow-hidden"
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
                                </div>
                              )}
                            </li>
                          )
                        })}
                      </ol>
                    )}
                  </div>
                  <RbGradualBlur scrollRef={itemsScrollRef} />
                  <form
                    data-fx-fixed="true"
                    className="addrow lg-glass-input flex-none flex items-center gap-2 px-3 py-1.5 rounded-control text-ink-2"
                    onSubmit={commitQuickAdd}
                  >
                    <Icon name="plus" size={13} />
                    <input
                      ref={quickAddInputRef}
                      value={quickAddDraft}
                      onChange={(e) => setQuickAddDraft(e.target.value)}
                      className="addin flex-1 min-w-0 bg-transparent border-0 text-xs text-ink placeholder:text-ink-2"
                      type="text"
                      placeholder="新建条目"
                      aria-label="新建条目"
                      onKeyDown={onQuickAddKeydown}
                    />
                  </form>
                </div>
              ) : activeCategory && viewTab === 'history' ? (
                <div className="history-stage flex-1 min-h-0 flex flex-col gap-2 overflow-hidden">
                  {activeCategory.archives.length > 0 && (
                    <label data-fx-row="item" className="history-search lg-glass-input flex w-full flex-none items-center gap-1.5 h-7 min-h-[28px] px-2.5 rounded-control text-ink-2 transition-shadow">
                      <Icon name="search" size={12} className="shrink-0" />
                      <input
                        value={historyQuery}
                        onChange={(e) => setHistoryQuery(e.target.value)}
                        type="search"
                        placeholder="搜索归档"
                        aria-label="搜索归档"
                        className="dhl-bare-input h-full w-full min-w-0 bg-transparent border-0 text-xs leading-none text-ink placeholder:text-ink-2"
                      />
                      {historyQuery && (
                        <UiButton
                          variant="ghost"
                          size="sm"
                          iconOnly
                          pill
                          className="h-5 w-5 min-h-[20px] min-w-[20px]"
                          aria-label="清空搜索"
                          onClick={() => setHistoryQuery('')}
                        >
                          <Icon name="close" size={11} />
                        </UiButton>
                      )}
                    </label>
                  )}

                  {!activeCategory.archives.length ? (
                    <p data-fx-row="item" className="empty-msg flex-1 grid place-items-center m-0 p-0 text-center text-xs text-ink-2">暂无归档</p>
                  ) : !filteredArchives.length ? (
                    <p data-fx-row="item" className="empty-msg flex-1 grid place-items-center m-0 p-0 text-center text-xs text-ink-2">无匹配归档</p>
                  ) : (
                    <div className="flex flex-1 min-h-0 flex-col gap-1 overflow-hidden">
                    <ul
                      ref={archiveScrollRef}
                      className="archive-list scroll-y list-none m-0 p-0 flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] flex flex-col border-t border-line pr-0.5 pb-1"
                    >
                      {displayedArchives.map((arc) => (
                        <li
                          key={arc.id}
                          data-fx-row="item"
                          className="archive-card flex flex-col border-b border-line"
                        >
                          <div className="archive-head flex flex-wrap items-start justify-between gap-x-2 gap-y-1 py-2 px-1.5 transition-colors hover:bg-[var(--hover)]">
                            <button
                              type="button"
                              className="archive-toggle flex-1 min-w-[140px] flex items-start gap-1.5 text-left bg-transparent border-0 p-0 cursor-pointer"
                              aria-expanded={expandedArchiveIds.has(arc.id)}
                              onClick={() => toggleArchiveExpand(arc.id)}
                            >
                              <Icon
                                name={expandedArchiveIds.has(arc.id) ? 'chevron-down' : 'chevron-right'}
                                size={12}
                                className="flex-none mt-0.5 text-ink-2"
                              />
                              <span className="archive-meta flex-1 min-w-0 flex flex-col gap-0.5">
                                <strong className="text-sm font-medium text-ink break-words">
                                  {arc.title}
                                </strong>
                                <span
                                  className="tnum text-xs text-ink-2 tabular-nums whitespace-nowrap"
                                  title={`${arc.items.length} 条 · ${formatArchiveTime(arc.archivedAt)}`}
                                >
                                  {arc.items.length} 条 · {formatArchiveTime(arc.archivedAt)}
                                </span>
                              </span>
                            </button>
                            <div
                              className="archive-ops flex-none ml-auto flex flex-wrap justify-end items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <UiButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                title="复制该期要点"
                                aria-label="复制该期要点"
                                onClick={() =>
                                  void copyItemsAsReport(arc.items, `已复制「${arc.title}」`)
                                }
                              >
                                <Icon name="copy" size={12} />
                              </UiButton>
                              <UiButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                title="在独立便利贴窗口中打开"
                                aria-label="在独立便利贴窗口中打开"
                                onClick={() => void handlePinArchive(arc.id)}
                              >
                                <Icon name="pin" size={12} />
                              </UiButton>
                              {confirmDeleteArchiveId === arc.id ? (
                                <>
                                  <UiButton
                                    variant="danger"
                                    size="sm"
                                    onClick={() => void handleDeleteArchive(arc.id)}
                                  >
                                    删除
                                  </UiButton>
                                  <UiButton
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => setConfirmDeleteArchiveId(null)}
                                  >
                                    取消
                                  </UiButton>
                                </>
                              ) : (
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  className="hover:!bg-danger-weak hover:!text-danger"
                                  title="删除该条归档"
                                  aria-label="删除该条归档"
                                  onClick={() => setConfirmDeleteArchiveId(arc.id)}
                                >
                                  <Icon name="trash" size={12} />
                                </UiButton>
                              )}
                            </div>
                          </div>

                          {expandedArchiveIds.has(arc.id) && (
                            <ol className="archive-items list-none m-0 px-2 pb-2 pt-1 flex flex-col gap-1 bg-[var(--glass-chip-bg)]/50 border-t border-line">
                              {arc.items.map((item, i) => {
                                const noteKey = `arc:${arc.id}:${item.id}`
                                const noteExpanded = expandedHistoryNoteIds.has(noteKey)
                                const ts = formatItemTimestamp(item)
                                return (
                                  <li
                                    key={item.id}
                                    className="history-item-card flex flex-col gap-0.5 py-1"
                                  >
                                    <div className="history-item-head flex items-baseline gap-1.5 min-w-0">
                                      <span className="history-item-num tnum flex-none text-meta text-ink-2 tabular-nums">
                                        {i + 1}.
                                      </span>
                                      <strong
                                        className={`history-item-title flex-1 min-w-0 text-xs font-medium break-words ${
                                          item.done ? 'is-done line-through text-ink-2' : 'text-ink'
                                        }`}
                                      >
                                        {item.text || '（空条目）'}
                                      </strong>
                                      {(item.done || ts) && (
                                        <span className="history-item-meta tnum flex-none max-w-[55%] flex-wrap justify-end inline-flex items-center gap-1 text-meta text-ink-2 tabular-nums">
                                          {item.done && (
                                            <span className="history-status-pill px-1 py-0.5 rounded-badge bg-success-weak text-success text-meta font-medium">
                                              已完成
                                            </span>
                                          )}
                                          {ts && <span className="history-time-text">{ts}</span>}
                                        </span>
                                      )}
                                    </div>
                                    {item.note && item.note.trim() && (
                                      <p
                                        className={`history-item-note m-0 pl-4 text-xs text-ink-2 cursor-pointer whitespace-pre-wrap break-words ${
                                          noteExpanded ? 'is-expanded' : 'line-clamp-2'
                                        }`}
                                        role="button"
                                        tabIndex={0}
                                        aria-expanded={noteExpanded}
                                        onClick={() => toggleHistoryNoteExpand(noteKey)}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter' || e.key === ' ') {
                                            e.preventDefault()
                                            toggleHistoryNoteExpand(noteKey)
                                          }
                                        }}
                                      >
                                        {item.note}
                                      </p>
                                    )}
                                  </li>
                                )
                              })}
                            </ol>
                          )}
                        </li>
                      ))}
                    </ul>
                    <RbGradualBlur scrollRef={archiveScrollRef} />
                    </div>
                  )}
                </div>
              ) : null}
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
            </div>
          </div>
        )}
      </section>
    )
  }
)

export default StickyNotesView
