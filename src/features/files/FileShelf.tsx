import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { startTransition } from 'react'
import { useDirectionalStagger, useDirectionalTabDir } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
import { smartTruncateFilename, smartTruncatePath } from '@/lib/smartTruncate'
import { useWidthLock } from '@/lib/useWidthLock'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import { RbFolder, RbHoldButton, RbGradualBlur, RbSpringCheck } from '@/components/rb'
import {
  QuietRow,
  QuietRowButton,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowTitle
} from '@/components/quiet/QuietRow'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietField,
  QuietFields,
  QuietPill,
  QuietPillRow,
  QuietPreviewSheet
} from '@/components/quiet/QuietPreviewSheet'
import { QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { ClipMoreMenu } from '@/features/clipboard/premium/ClipMoreMenu'
import {
  fileKindLabel,
  isInsideQuietList,
  restoreQuietListFocus,
  useFilePeek,
  useQuietPreviewMode
} from '@/features/island/desktopFileUtils'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { invokeHost } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import { detectPreviewCategory, extractFileExtension } from './filePreviewFormat'
import {
  addShelfFiles,
  closeShelfPreview,
  loadShelfPreview,
  openQuickLook,
  refreshShelf,
  removeShelfFiles,
  undoShelfRemove,
  useShelfStore,
  type ShelfItem
} from './shelf'
import './files.css'

const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso'])
const SHELF_VIEW_ORDER = ['stack', 'list'] as const
/** 行内动作钮、主动作、勾选框、··· 不起拖 */
const NO_DRAG_SELECTOR = '.quiet-row-actions, .quiet-row-go, .quiet-row-check, .clip-more-trigger'

export type ShelfViewMode = 'stack' | 'list'

export interface FileShelfProps {
  dragOver: boolean
  /** 嵌入「应用」三页签时隐藏重复顶部栏，由父级顶栏右侧统一承接视图切换与添加操作。 */
  embedded?: boolean
  viewMode?: ShelfViewMode
  onViewModeChange?: (mode: ShelfViewMode) => void
  onSummaryChange?: (summary: { count: number; busy: boolean; activity: string }) => void
}

export interface FileShelfHandle {
  pick: () => Promise<void>
  clearAll: () => void
}

interface CardMeta {
  thumb: string | null
  size: number | null
  loaded: boolean
}

function formatBadgeFor(item: ShelfItem): string {
  return detectPreviewCategory(item.name, item.isDir).badge
}

function formatByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

interface ShelfStaticMeta {
  item: ShelfItem
  isImage: boolean
  categoryLabel: string
  badge: string
  defaultMetaLine: string
  shortCardName: string
  shortListPath: string
}

function buildShelfStaticMeta(item: ShelfItem): ShelfStaticMeta {
  const detected = detectPreviewCategory(item.name, item.isDir)
  const ext = extractFileExtension(item.name)
  const isArchive = !item.isDir && ARCHIVE_EXTS.has(ext)
  const categoryLabel = item.isDir
    ? '文件夹'
    : detected.kind === 'image'
      ? '图片'
      : isArchive
        ? '压缩包'
        : detected.kind === 'pdf'
          ? 'PDF 文档'
          : detected.kind === 'spreadsheet'
            ? '数据表格'
            : detected.kind === 'docx' || detected.kind === 'legacy-office'
              ? '办公文档'
              : detected.kind === 'text'
                ? '文档 / 代码'
                : detected.kind === 'audio'
                  ? '音频'
                  : detected.kind === 'video'
                    ? '视频'
                    : '本地文件'

  let defaultMetaLine = ''
  if (!item.available) {
    defaultMetaLine = '原文件已失效'
  } else {
    const segs = item.path.replace(/\//g, '\\').split('\\').filter(Boolean)
    const parentName = segs.length > 1 ? segs[segs.length - 2] : ''
    defaultMetaLine = parentName ? `${categoryLabel} · ${parentName}` : categoryLabel
  }

  return {
    item,
    isImage: detected.kind === 'image',
    categoryLabel,
    badge: detected.badge,
    defaultMetaLine,
    shortCardName: smartTruncateFilename(item.name, 22),
    shortListPath: smartTruncatePath(item.path, 42)
  }
}

interface ShelfStackCardProps {
  meta: ShelfStaticMeta
  cachedMeta?: CardMeta
  isSelected: boolean
  busy: boolean
  onToggleSelect: (id: string) => void
  onBeginDrag: (event: Pick<PointerEvent, 'button' | 'clientX' | 'clientY'>, item: ShelfItem) => void
  onPreview: (item: ShelfItem) => void
  onKeyboardPreview: (item: ShelfItem) => void
  onReveal: (item: ShelfItem) => void
  onRemoveOne: (id: string) => void
}

const ShelfStackCard = memo(function ShelfStackCard({
  meta,
  cachedMeta,
  isSelected,
  busy,
  onToggleSelect,
  onBeginDrag,
  onPreview,
  onKeyboardPreview,
  onReveal,
  onRemoveOne
}: ShelfStackCardProps) {
  const { item, categoryLabel, badge, defaultMetaLine, shortCardName } = meta
  const sizeFromCache = formatByteSize(cachedMeta?.size)
  const metaLine = !item.available
    ? '原文件已失效'
    : sizeFromCache
      ? `${categoryLabel} · ${sizeFromCache}`
      : defaultMetaLine
  const thumb = cachedMeta?.thumb ?? null

  return (
    <article
      data-fx-row="grid-cell"
      role="listitem"
      className={`shelf-stack-card fp-card group relative flex flex-col justify-center px-2.5 py-2 text-ink${
        isSelected ? ' is-selected' : ''
      }${!item.available ? ' is-missing' : ''}`}
    >
      <RbSpringCheck
        boxOnly
        size={16}
        checked={isSelected}
        disabled={busy}
        ariaLabel={isSelected ? `取消选择 ${item.name}` : `选择 ${item.name}`}
        className="stack-select-chip fp-card-check z-[1]"
        onChange={() => onToggleSelect(item.id)}
      />
      <button
        type="button"
        className="stack-card-body-row border-0 bg-transparent p-0 text-left cursor-pointer disabled:cursor-not-allowed"
        data-id={item.id}
        title={`${item.name}\n${item.path}`}
        disabled={busy}
        aria-label={`快速预览 ${item.name}`}
        onPointerDown={(e) => onBeginDrag(e, item)}
        onDragStart={(e) => e.preventDefault()}
        onKeyDown={(e) => {
          if (e.key === ' ') {
            e.preventDefault()
            onKeyboardPreview(item)
          } else if (e.key === 'Enter') {
            onKeyboardPreview(item)
          }
        }}
        onClick={() => onPreview(item)}
      >
        <span className="stack-thumb-box fp-badge flex-none" aria-hidden="true">
          {thumb ? <img src={thumb} alt="" decoding="async" draggable={false} /> : badge}
        </span>
        <span className="min-w-0 flex-1">
          <OverflowTooltip
            as="strong"
            text={item.name}
            displayText={shortCardName}
            group="file-shelf-grid"
            className="stack-card-name block w-full truncate text-body font-medium leading-snug text-ink"
          />
          <small className="stack-card-sub mt-0.5 block truncate text-meta leading-snug text-ink-3 tabular-nums">
            {metaLine}
          </small>
        </span>
      </button>
      <div
        className="stack-card-actions fp-card-acts inline-flex items-center gap-0.5"
        onClick={(e) => e.stopPropagation()}
      >
        <UiButton
          variant="ghost"
          size="sm"
          iconOnly
          className="stack-act-btn"
          disabled={busy}
          title="快速预览 (Space)"
          aria-label={`快速预览 ${item.name}`}
          onClick={() => onPreview(item)}
        >
          <Icon name="eye" size={12} />
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          iconOnly
          className="stack-act-btn"
          disabled={!item.available || busy}
          title="打开所在位置"
          aria-label={`定位 ${item.name}`}
          onClick={() => onReveal(item)}
        >
          <Icon name="external" size={12} />
        </UiButton>
        <UiButton
          variant="ghost"
          size="sm"
          iconOnly
          className="stack-act-btn hover:!bg-danger-weak hover:!text-danger"
          disabled={busy}
          title="移出中转"
          aria-label={`移出 ${item.name}`}
          onClick={() => onRemoveOne(item.id)}
        >
          <Icon name="close" size={12} />
        </UiButton>
      </div>
    </article>
  )
})

interface ShelfListRowProps {
  meta: ShelfStaticMeta
  index: number
  isActive: boolean
  isChecked: boolean
  selecting: boolean
  compact: boolean
  previewOpen: boolean
  busy: boolean
  thumb: string | null
  onSelectRow: (id: string) => void
  onActivateRow: (item: ShelfItem) => void
  onToggleRowPreview: (id: string, isActive: boolean) => void
  onToggleBatch: (id: string) => void
  onPreviewNewWindow: (item: ShelfItem) => void
  onReveal: (item: ShelfItem) => void
  onRemoveOne: (id: string) => void
  onToggleSelect: (id: string) => void
}

const ShelfListRow = memo(function ShelfListRow({
  meta,
  index,
  isActive,
  isChecked,
  selecting,
  compact,
  previewOpen,
  busy,
  thumb,
  onSelectRow,
  onActivateRow,
  onToggleRowPreview,
  onToggleBatch,
  onPreviewNewWindow,
  onReveal,
  onRemoveOne,
  onToggleSelect
}: ShelfListRowProps) {
  const { item, badge, shortListPath } = meta

  const menuItems = useMemo(
    () => [
      {
        type: 'action' as const,
        id: 'preview',
        label: previewOpen ? '收起预览' : '快速预览',
        icon: 'eye' as const,
        disabled: !item.available || busy,
        onSelect: () => onToggleRowPreview(item.id, isActive)
      },
      {
        type: 'action' as const,
        id: 'new-window',
        label: '在新窗口预览',
        icon: 'window-new' as const,
        disabled: !item.available || busy,
        onSelect: () => onPreviewNewWindow(item)
      },
      {
        type: 'action' as const,
        id: 'reveal',
        label: '打开所在位置',
        icon: 'external' as const,
        disabled: !item.available || busy,
        onSelect: () => onReveal(item)
      },
      {
        type: 'action' as const,
        id: 'remove',
        label: '移出中转',
        icon: 'close' as const,
        danger: true,
        disabled: busy,
        onSelect: () => onRemoveOne(item.id)
      },
      {
        type: 'action' as const,
        id: 'select',
        label: isChecked ? '取消选择' : '选择',
        icon: 'check' as const,
        disabled: busy,
        onSelect: () => onToggleSelect(item.id)
      }
    ],
    [
      previewOpen,
      isActive,
      isChecked,
      busy,
      item,
      onToggleRowPreview,
      onPreviewNewWindow,
      onReveal,
      onRemoveOne,
      onToggleSelect
    ]
  )

  const handleSelect = useCallback(() => onSelectRow(item.id), [onSelectRow, item.id])
  const handleActivate = useCallback(() => onActivateRow(item), [onActivateRow, item])
  const handleTogglePreview = useCallback(
    () => onToggleRowPreview(item.id, isActive),
    [onToggleRowPreview, item.id, isActive]
  )
  const handleToggleBatch = useCallback(() => onToggleBatch(item.id), [onToggleBatch, item.id])

  return (
    <QuietRow
      index={index}
      selected={isActive}
      compact={compact}
      stackedTrail={!compact}
      previewInMenu
      className={`shelf-row dhl-row-flat${!item.available ? ' missing' : ''}`}
      lead={
        <span className="file-ext-pill fp-badge" aria-hidden="true">
          {thumb ? <img src={thumb} alt="" decoding="async" draggable={false} /> : badge}
        </span>
      }
      main={
        <>
          <QuietRowTitle>{item.name}</QuietRowTitle>
          <QuietRowSub>
            {item.available ? (
              <span title={item.path}>{shortListPath}</span>
            ) : (
              <QuietRowSubEm>原文件已失效</QuietRowSubEm>
            )}
          </QuietRowSub>
        </>
      }
      primaryLabel="预览"
      primaryDisabled={!item.available || busy}
      onSelect={handleSelect}
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewOpen={previewOpen}
      selecting={selecting}
      batchSelected={isChecked}
      onToggleBatch={handleToggleBatch}
      dimmed={!item.available}
      menuSlot={<ClipMoreMenu variant="row" ariaLabel={`更多操作：${item.name}`} items={menuItems} />}
      ariaLabel={item.available ? item.name : `${item.name}（原文件已失效）`}
      dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'shelf-row', 'data-id': item.id }}
    />
  )
})

export const FileShelf = forwardRef<FileShelfHandle, FileShelfProps>(function FileShelf(
  { dragOver, embedded = false, viewMode: controlledViewMode, onViewModeChange, onSummaryChange },
  ref
) {
  const entries = useShelfStore((s) => s.entries)
  const busy = useShelfStore((s) => s.busy)
  const activity = useShelfStore((s) => s.activity)
  const message = useShelfStore((s) => s.message)
  const error = useShelfStore((s) => s.error)
  const undoCount = useShelfStore((s) => s.undoCount)
  const quickLookOpen = useShelfStore((s) => s.quickLookOpen)

  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)

  const [internalViewMode, setInternalViewMode] = useState<ShelfViewMode>('stack')
  const viewMode = controlledViewMode ?? internalViewMode
  const setViewMode = useCallback(
    (next: ShelfViewMode) => {
      if (onViewModeChange) onViewModeChange(next)
      else setInternalViewMode(next)
    },
    [onViewModeChange]
  )
  const [selected, setSelected] = useState<string[]>([])
  const [cardMetaCache, setCardMetaCache] = useState<Record<string, CardMeta>>({})

  useEffect(() => {
    onSummaryChange?.({ count: entries.length, busy, activity })
  }, [entries.length, busy, activity, onSummaryChange])

  const rootRef = useRef<HTMLElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const stackGridRef = useRef<HTMLDivElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const addBtnLock = useWidthLock(busy && activity === '选择文件中')
  const listRef = useRef<HTMLDivElement | null>(null)
  const viewDir = useDirectionalTabDir(viewMode, SHELF_VIEW_ORDER)
  const previewMode = useQuietPreviewMode(rootRef)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [previewOpen, setPreviewOpen] = useState(false)
  useDirectionalStagger(bodyRef, {
    activeKey: viewMode,
    dir: viewDir,
    reducedMotion,
    animateOnMount: true,
    replayWhenReady: true
  })
  const draggedRef = useRef(false)
  const draggingOutRef = useRef(false)
  const pointerRef = useRef<{ id: string; x: number; y: number } | undefined>(undefined)
  const prefetchedIdsRef = useRef<Set<string>>(new Set())
  const selectedRef = useRef<string[]>(selected)
  selectedRef.current = selected

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const availableEntryIds = useMemo(() => {
    const set = new Set<string>()
    for (const e of entries) if (e.available) set.add(e.id)
    return set
  }, [entries])
  const availableSelected = useMemo(
    () => selected.filter((id) => availableEntryIds.has(id)),
    [selected, availableEntryIds]
  )
  const availableSelectedRef = useRef<string[]>(availableSelected)
  availableSelectedRef.current = availableSelected

  const missingIds = useMemo(() => entries.filter((e) => !e.available).map((e) => e.id), [entries])

  const entryMetas = useMemo<ShelfStaticMeta[]>(
    () => entries.map(buildShelfStaticMeta),
    [entries]
  )

  // 当 entries 变更时清理无效选择与过期缩略图缓存
  useEffect(() => {
    const validIds = new Set(entries.map((e) => e.id))
    setSelected((prev) => {
      const next = prev.filter((id) => validIds.has(id))
      return next.length === prev.length ? prev : next
    })
    for (const cachedId of Array.from(prefetchedIdsRef.current)) {
      if (!validIds.has(cachedId)) prefetchedIdsRef.current.delete(cachedId)
    }
    setCardMetaCache((prev) => {
      const keys = Object.keys(prev)
      if (keys.every((k) => validIds.has(k))) return prev
      const next: Record<string, CardMeta> = {}
      for (const k of keys) {
        if (validIds.has(k)) next[k] = prev[k]
      }
      return next
    })
  }, [entries])

  const stackView = viewMode === 'stack'
  const stackProgressiveLimit = useProgressiveRows(stackGridRef, {
    count: stackView ? entries.length : 0,
    activeIndex: 0,
    resetKey: 'stack'
  })
  const stackVisibleMetas = useMemo(
    () => (stackView ? entryMetas.slice(0, stackProgressiveLimit) : []),
    [stackView, entryMetas, stackProgressiveLimit]
  )
  const entriesRef = useRef<ShelfItem[]>(entries)
  entriesRef.current = entries

  const toggleSelectCard = useCallback((id: string): void => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }, [])

  const pick = useCallback(async (): Promise<void> => {
    if (useShelfStore.getState().busy) return
    useShelfStore.setState({ busy: true, error: '', activity: '选择文件中' })
    let paths: string[] | null = null
    try {
      paths = await invokeHost<string[] | null>('pick_shelf_files')
    } catch (err) {
      useShelfStore.setState({ error: String(err) })
    } finally {
      useShelfStore.setState({ busy: false, activity: '' })
    }
    // 先退出选文件忙碌态再入站，避免 addShelfFiles 因 busy === true 直接早退。
    if (paths?.length) await addShelfFiles(paths)
  }, [])

  const clearAll = useCallback((): void => {
    const ids = entriesRef.current.map((e) => e.id)
    if (ids.length === 0) return
    void removeShelfFiles(ids).then(() => {
      requestAnimationFrame(() => {
        const undoBtn = rootRef.current?.querySelector<HTMLButtonElement>('.undo-button')
        if (undoBtn) undoBtn.focus({ preventScroll: true })
        else restoreQuietListFocus(listRef.current ? listRef : rootRef, rootRef)
      })
    })
  }, [])

  useImperativeHandle(ref, () => ({ pick, clearAll }), [pick, clearAll])

  const remove = useCallback(async (ids: string[]): Promise<void> => {
    await removeShelfFiles([...ids])
    requestAnimationFrame(() => {
      const undoBtn = rootRef.current?.querySelector<HTMLButtonElement>('.undo-button')
      if (undoBtn) undoBtn.focus({ preventScroll: true })
      else restoreQuietListFocus(listRef.current ? listRef : rootRef, rootRef)
    })
  }, [])

  const reveal = useCallback(async (item: ShelfItem): Promise<void> => {
    try {
      await invokeHost('reveal_shelf_file', { id: item.id })
    } catch (err) {
      useShelfStore.setState({ error: String(err) })
      await refreshShelf()
    }
  }, [])

  const preview = useCallback((item: ShelfItem, newWindow = false): void => {
    if (draggedRef.current || useShelfStore.getState().busy) return
    void openQuickLook(item, { newWindow })
  }, [])

  async function undo(): Promise<void> {
    await undoShelfRemove()
    requestAnimationFrame(() => {
      if (useShelfStore.getState().undoCount) return
      // 嵌入灵动岛时没有顶栏「添加文件」钮：撤销钮卸载后焦点交还列表（网格视图交还根节点），Ctrl+Z / 方向键继续可用
      if (addButtonRef.current) addButtonRef.current.focus({ preventScroll: true })
      else restoreQuietListFocus(listRef.current ? listRef : rootRef, rootRef)
    })
  }

  const listView = viewMode === 'list'
  const activeIndex = useMemo(() => {
    const idx = entries.findIndex((e) => e.id === activeId)
    return idx >= 0 ? idx : 0
  }, [entries, activeId])
  const activeItem = entries[activeIndex] ?? null
  const panelOpen = listView && previewOpen && activeItem !== null
  const selecting = selected.length > 0
  const listProgressiveLimit = useProgressiveRows(listRef, {
    count: listView ? entries.length : 0,
    activeIndex: listView ? activeIndex : 0,
    resetKey: 'list'
  })
  const listVisibleMetas = useMemo(
    () => (listView ? entryMetas.slice(0, listProgressiveLimit) : []),
    [listView, entryMetas, listProgressiveLimit]
  )

  const thumbPrefetchMetas = useMemo(
    () => (listView ? listVisibleMetas : stackVisibleMetas),
    [listView, listVisibleMetas, stackVisibleMetas]
  )

  // 仅按需预拉取可见范围内图片缩略图（网格卡片与列表行首共用），限制并发数为 2 并按帧批量合并提交
  useEffect(() => {
    let disposed = false
    const queue = thumbPrefetchMetas.filter(
      (m) => m.isImage && m.item.available && !prefetchedIdsRef.current.has(m.item.id)
    )
    if (!queue.length) return

    let pendingBatch: Record<string, CardMeta> = {}
    let flushRaf = 0
    const flushBatch = () => {
      flushRaf = 0
      if (disposed) return
      const keys = Object.keys(pendingBatch)
      if (!keys.length) return
      const snapshot = pendingBatch
      pendingBatch = {}
      startTransition(() => {
        setCardMetaCache((prev) => ({ ...prev, ...snapshot }))
      })
    }
    const queueMetaUpdate = (id: string, meta: CardMeta) => {
      pendingBatch[id] = meta
      if (!flushRaf) flushRaf = requestAnimationFrame(flushBatch)
    }

    let cursor = 0
    const worker = async () => {
      while (!disposed && cursor < queue.length) {
        const entry = queue[cursor++]
        if (!entry || prefetchedIdsRef.current.has(entry.item.id)) continue
        const item = entry.item
        prefetchedIdsRef.current.add(item.id)
        try {
          const previewData = await loadShelfPreview(item)
          if (disposed || !entriesRef.current.some((e) => e.id === item.id)) continue
          queueMetaUpdate(item.id, {
            thumb: previewData.kind === 'image' ? previewData.dataUri : null,
            size: typeof previewData.size === 'number' ? previewData.size : null,
            loaded: true
          })
        } catch {
          if (disposed || !entriesRef.current.some((e) => e.id === item.id)) continue
          queueMetaUpdate(item.id, { thumb: null, size: null, loaded: true })
        }
      }
    }

    const workers = Array.from({ length: Math.min(2, queue.length) }, () => worker())
    void Promise.all(workers).then(() => {
      if (!disposed && flushRaf) {
        cancelAnimationFrame(flushRaf)
        flushBatch()
      }
    })
    return () => {
      disposed = true
      if (flushRaf) cancelAnimationFrame(flushRaf)
    }
  }, [thumbPrefetchMetas])

  // 切到网格、列表清空时收起侧板
  useEffect(() => {
    if (previewOpen && (!listView || !activeItem)) setPreviewOpen(false)
  }, [previewOpen, listView, activeItem])

  const scrollListRowIntoView = useCallback((index: number) => {
    const row = listRef.current?.querySelector<HTMLElement>(`[data-quiet-row][data-index="${index}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  }, [])

  /** 收起侧板；焦点若因侧板 inert / 卸载掉到 body，交还列表容器 */
  const closePreview = useCallback(() => {
    setPreviewOpen(false)
    restoreQuietListFocus(listRef, rootRef)
  }, [])

  // 侧板打开：焦点不在列表时 Esc 也先收侧板（岛级 Esc 前的局部层）
  useEscapeLayer(panelOpen, closePreview)
  const peek = useFilePeek(activeItem, panelOpen)

  const listNav = useQuietListNav({
    count: entries.length,
    index: activeIndex,
    setIndex: (next) => {
      const item = entries[next]
      if (!item) return
      setActiveId(item.id)
      scrollListRowIntoView(next)
    },
    onActivate: (index) => {
      const item = entries[index]
      if (!item) return
      draggedRef.current = false
      preview(item)
    },
    canActivate: () => !busy,
    previewOpen: panelOpen,
    setPreviewOpen: (open) => (open ? setPreviewOpen(true) : closePreview()),
    listRef,
    disabled: !listView || quickLookOpen
  })

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    if (event.nativeEvent.isComposing || event.repeat || quickLookOpen) return
    const target = event.target as HTMLElement
    if (target.closest('input, textarea, select, [contenteditable="true"]')) return
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && undoCount) {
      event.preventDefault()
      event.stopPropagation()
      void undo()
      return
    }
    if (
      listView &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey &&
      (event.key === 'End' || event.key === 'Home')
    ) {
      const inList = isInsideQuietList(event.target, listRef.current)
      if (inList && entries.length > 0) {
        event.preventDefault()
        event.stopPropagation()
        const next = event.key === 'End' ? entries.length - 1 : 0
        const item = entries[next]
        if (item) {
          setActiveId(item.id)
          requestAnimationFrame(() => {
            requestAnimationFrame(() => scrollListRowIntoView(next))
          })
        }
        if (event.target !== listRef.current) {
          listRef.current?.focus({ preventScroll: true })
        }
        return
      }
    }
    // 列表视图：↑↓ 选中、空格开合岛内预览侧板、Enter 完整预览、Esc 先收侧板。
    // 只接管列表内（列表容器、行、行内按钮）的按键；状态行、侧板按钮上的方向键 / Enter 留给按钮自己。
    if (listView) {
      const inList = isInsideQuietList(event.target, listRef.current)
      if (!inList && !(event.key === 'Escape' && panelOpen)) return
      if (!listNav.handleKeyDown(event)) return
      if (event.key === 'Escape') event.stopPropagation()
      // 行内按钮上切行：旧行动作簇会隐藏，焦点先交还列表
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target !== listRef.current) {
        listRef.current?.focus({ preventScroll: true })
      }
      return
    }
    if (event.key === ' ') {
      // 焦点在按钮/链接/复选控件上时不劫持 Space，交给原生激活或行主按钮自身处理
      if (target.closest('button, a, [role="button"], [role="checkbox"], [role="tab"]')) return
      const item = selected.length > 0 ? entries.find((e) => e.id === selected[0]) : entries[0]
      if (item) {
        event.preventDefault()
        event.stopPropagation()
        void openQuickLook(item)
      }
    }
  }

  const dragListenersCleanupRef = useRef<(() => void) | null>(null)
  const panelOpenRef = useRef(panelOpen)
  panelOpenRef.current = panelOpen

  const releaseDrag = useCallback(() => {
    pointerRef.current = undefined
    dragListenersCleanupRef.current?.()
    dragListenersCleanupRef.current = null
    if (draggedRef.current && !draggingOutRef.current) {
      window.setTimeout(() => {
        if (!draggingOutRef.current) draggedRef.current = false
      }, 0)
    }
  }, [])

  const moveDrag = useCallback(
    async (event: PointerEvent) => {
      const ptr = pointerRef.current
      if (!ptr || !(event.buttons & 1)) {
        releaseDrag()
        return
      }
      if (Math.hypot(event.clientX - ptr.x, event.clientY - ptr.y) < 6) return
      const id = ptr.id
      pointerRef.current = undefined
      dragListenersCleanupRef.current?.()
      dragListenersCleanupRef.current = null
      draggedRef.current = true
      draggingOutRef.current = true
      const ids = selectedRef.current.includes(id) ? availableSelectedRef.current : [id]
      useShelfStore.setState({
        busy: true,
        activity: '正在拖出',
        error: '',
        message: '拖到目标软件或文件夹，松开即可'
      })
      try {
        const dropped = await invokeHost<boolean>('drag_shelf_files', { ids })
        useShelfStore.setState({ message: dropped ? '已交给目标，中转条目保留' : '已取消拖出' })
      } catch (err) {
        useShelfStore.setState({ error: String(err) })
      } finally {
        draggingOutRef.current = false
        useShelfStore.setState({ busy: false, activity: '' })
        await refreshShelf()
        window.setTimeout(() => {
          if (!draggingOutRef.current) draggedRef.current = false
        }, 0)
      }
    },
    [releaseDrag]
  )

  // 仅在按下文件项起拖时按需挂 window pointer 监听，避免日常滚动/悬停常驻全局监听
  const beginDrag = useCallback(
    (event: Pick<PointerEvent, 'button' | 'clientX' | 'clientY'>, item: ShelfItem): void => {
      draggedRef.current = false
      if (event.button !== 0 || !item.available || useShelfStore.getState().busy || draggingOutRef.current) return
      releaseDrag()
      pointerRef.current = { id: item.id, x: event.clientX, y: event.clientY }
      const onMove = (e: PointerEvent) => {
        void moveDrag(e)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', releaseDrag)
      window.addEventListener('pointercancel', releaseDrag)
      dragListenersCleanupRef.current = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', releaseDrag)
        window.removeEventListener('pointercancel', releaseDrag)
      }
    },
    [moveDrag, releaseDrag]
  )

  /** 列表容器上委托 pointerdown：命中哪一行就从哪一行起拖（选中项则拖整批可用项） */
  function onListPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target || target.closest(NO_DRAG_SELECTOR)) return
    const row = target.closest<HTMLElement>('[data-quiet-row][data-index]')
    if (!row) return
    const item = entries[Number(row.dataset.index)]
    if (item) beginDrag(event, item)
  }

  useEffect(() => {
    void refreshShelf()
    // 进入中转站时自愈校准主窗子 HWND 的原生拖放目标，确保 WebView2 渲染子窗不吞掉外部拖入。
    void invokeHost('ensure_bar_drop_target').catch(() => {})
    return () => {
      draggingOutRef.current = false
      releaseDrag()
      closeShelfPreview()
    }
  }, [releaseDrag])

  const handleKeyboardPreview = useCallback(
    (item: ShelfItem) => {
      draggedRef.current = false
      preview(item)
    },
    [preview]
  )

  const handlePreviewNewWindow = useCallback((item: ShelfItem) => preview(item, true), [preview])
  const handleRevealRow = useCallback((item: ShelfItem) => void reveal(item), [reveal])
  const handleRemoveOne = useCallback((id: string) => void remove([id]), [remove])
  const handleSelectListRow = useCallback((id: string) => {
    if (draggedRef.current) return
    setActiveId(id)
  }, [])
  const handleToggleRowPreview = useCallback(
    (id: string, rowActive: boolean) => {
      setActiveId(id)
      if (panelOpenRef.current && rowActive) closePreview()
      else setPreviewOpen(true)
    },
    [closePreview]
  )
  const handleToggleBatchRow = useCallback(
    (id: string) => {
      if (draggedRef.current || useShelfStore.getState().busy) return
      toggleSelectCard(id)
    },
    [toggleSelectCard]
  )

  // 一条安静状态行：左侧状态文本（拖入提示 / 错误 / 进行中 / 已选 / 撤销 / 结果），右侧保留全部可用动作
  const statusText: { kind: 'drop' | 'error' | 'undo' | 'busy' | 'sel' | 'msg'; text: string } | null =
    dragOver && entries.length > 0
      ? { kind: 'drop', text: '松开以暂存' }
      : error
        ? { kind: 'error', text: error }
        : busy && activity
          ? { kind: 'busy', text: activity }
          : selected.length > 0
            ? { kind: 'sel', text: `已选 ${selected.length} 项` }
            : undoCount > 0
              ? { kind: 'undo', text: `已移出 ${undoCount} 项` }
              : message
                ? { kind: 'msg', text: message }
                : null
  const statusActions: Array<'undo' | 'remove-selected' | 'clean-missing'> = []
  if (selected.length > 0) statusActions.push('remove-selected')
  if (undoCount > 0) statusActions.push('undo')
  if (missingIds.length > 0) statusActions.push('clean-missing')
  const visibleStatusActions = statusActions
  const showStatusLine = Boolean(statusText) || visibleStatusActions.length > 0

  const renderListPreview = (item: ShelfItem) => {
    const sizeText = formatByteSize(peek.size ?? cardMetaCache[item.id]?.size)
    return (
      <QuietPreviewSheet
        mode={previewMode}
        title={fileKindLabel(item.name, item.isDir)}
        contentKey={item.id}
        onClose={closePreview}
        footMeta={item.available ? formatBadgeFor(item) : '原文件已失效'}
        primary={{ label: '完整预览', icon: 'eye', onClick: () => preview(item) }}
        dataAttrs={{ 'data-dhl-part': 'shelf-preview' }}
      >
        {peek.thumb ? (
          <div className="fp-peek-media" data-variant="image">
            <img src={peek.thumb} alt="" decoding="async" draggable={false} />
          </div>
        ) : peek.text ? (
          <div className="fp-peek-media" data-variant="text">
            <pre className="quiet-pv-mono">{peek.text}</pre>
          </div>
        ) : (
          <div className="fp-peek-media" data-variant="glyph">
            <span className="fp-peek-glyph font-mono text-meta font-semibold uppercase" aria-hidden="true">
              {formatBadgeFor(item)}
            </span>
          </div>
        )}
        <p className="fp-peek-name" title={item.name}>
          {item.name}
        </p>
        <QuietPillRow>
          {item.available && !busy ? (
            <QuietPill icon="window-new" onClick={() => preview(item, true)}>
              新窗口
            </QuietPill>
          ) : null}
          {item.available && !busy ? (
            <QuietPill icon="external" onClick={() => void reveal(item)}>
              定位
            </QuietPill>
          ) : null}
          {busy ? null : (
            <QuietPill icon="close" onClick={() => void remove([item.id])}>
              移出
            </QuietPill>
          )}
        </QuietPillRow>
        <QuietFields>
          {sizeText ? <QuietField label="大小" value={sizeText} variant="num" /> : null}
          <QuietField
            label="位置"
            value={<span title={item.path}>{item.available ? smartTruncatePath(item.path, 40) : '原文件已失效'}</span>}
            variant="dim"
          />
        </QuietFields>
      </QuietPreviewSheet>
    )
  }

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      className={`file-shelf flex flex-1 h-full min-h-0 flex-col gap-1.5 min-w-0 text-ink${
        dragOver
          ? ' receiving rounded-card outline outline-1 outline-dashed outline-[var(--accent)] -outline-offset-1 bg-[var(--capsule-drop-bg-active)] transition-colors'
          : ' outline-none'
      }`}
      aria-label="文件中转"
      data-selecting={selecting ? 'true' : undefined}
      data-has-status={showStatusLine ? 'true' : undefined}
      data-island-keep-open={panelOpen ? 'true' : undefined}
      onKeyDown={handleKeyDown}
    >
      {!embedded ? (
      <header data-fx-fixed="true" className="shelf-tools dhl-page-toolbar justify-between gap-2 min-w-0 text-sm">
        <div className="shelf-count-wrap inline-flex items-center gap-1.5 min-w-0">
          <span
            className={`shelf-count inline-flex items-center gap-1 whitespace-nowrap leading-none h-7 text-sm ${
              dragOver ? 'is-drop font-semibold text-ink' : 'font-medium text-ink-3'
            }`}
          >
            {dragOver ? (
              '松开，放入中转'
            ) : (
              <>
                <strong className="shelf-count-num text-tab leading-none font-semibold tabular-nums text-ink">
                  {entries.length}
                </strong>
                <span className="shelf-count-label text-ctrl leading-none font-medium text-ink-2">项暂存</span>
              </>
            )}
          </span>
          {busy && activity && (
            <span
              className="shelf-activity-pill lg-glass-selected self-center inline-flex items-center gap-1.5 h-5 px-2 rounded-pill text-xs font-medium text-ink"
              role="status"
            >
              <span
                className="shelf-activity-dot w-1.5 h-1.5 rounded-full bg-accent animate-[shelf-dot-pulse_1.1s_ease-in-out_infinite]"
                aria-hidden="true"
              />
              <span>{activity}</span>
            </span>
          )}
        </div>
        <div className="shelf-tools-right inline-flex items-center gap-1.5 flex-none">
          <SlidingTabs
            compact
            role="group"
            activeKey={viewMode}
            ariaLabel="中转视图切换"
            className="shelf-view-toggle"
          >
            <button
              type="button"
              className={`shelf-view-btn dhl-tab-text px-1${viewMode === 'stack' ? ' is-active is-on' : ''}`}
              aria-pressed={viewMode === 'stack'}
              onClick={() => setViewMode('stack')}
            >
              网格
            </button>
            <button
              type="button"
              className={`shelf-view-btn dhl-tab-text px-1${viewMode === 'list' ? ' is-active is-on' : ''}`}
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              列表
            </button>
          </SlidingTabs>
          <span className="h-3.5 w-px bg-line flex-none" aria-hidden="true" />
          <div className="shelf-tool-btns inline-flex items-center gap-0.5" role="group" aria-label="文件暂存操作">
            {entries.length > 0 && (
              <button
                ref={(node) => {
                  addButtonRef.current = node
                  addBtnLock.ref.current = node
                }}
                style={addBtnLock.style}
                type="button"
                className="dhl-btn-verb dhl-btn-verb-md px-1.5 text-ink"
                disabled={busy}
                onClick={() => void pick()}
              >
                <Icon name="plus" size={13} />
                <span>{busy && activity === '选择文件中' ? '选择文件中…' : '添加文件'}</span>
              </button>
            )}
            {missingIds.length > 0 && (
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-md is-danger px-1.5 text-[var(--danger-text,var(--danger))]"
                disabled={busy}
                onClick={() => void remove(missingIds)}
              >
                清理失效 ({missingIds.length})
              </button>
            )}
            {selected.length > 0 && (
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-md px-1.5"
                disabled={busy}
                onClick={() => void remove(selected)}
              >
                移出所选
              </button>
            )}
            {entries.length > 0 && (
              <RbHoldButton
                holdDurationMs={700}
                variant="verb-danger"
                size="md"
                disabled={busy}
                ariaLabel="长按清空文件中转"
                onHold={() => void remove(entries.map((e) => e.id))}
              >
                清空
              </RbHoldButton>
            )}
          </div>
        </div>
      </header>
      ) : null}

      {showStatusLine ? (
        <div data-fx-fixed="true" className="shelf-status shelf-context-bar">
          <span
            className={`shelf-status-text${statusText?.kind === 'error' ? ' is-error shelf-error' : ''}${
              statusText?.kind === 'drop' ? ' is-drop shelf-drop-banner' : ''
            }${statusText?.kind === 'msg' ? ' shelf-message' : ''}`}
            role={statusText?.kind === 'error' ? 'alert' : 'status'}
            title={statusText?.text}
          >
            {statusText?.kind === 'busy' ? (
              <span
                className="shelf-activity-dot inline-block w-1.5 h-1.5 flex-none rounded-full bg-accent animate-[shelf-dot-pulse_1.1s_ease-in-out_infinite]"
                aria-hidden="true"
              />
            ) : null}
            <span>{statusText?.text ?? ''}</span>
          </span>
          {visibleStatusActions.length > 0 ? (
            <span className="shelf-status-acts">
              {visibleStatusActions.map((kind) =>
                kind === 'undo' ? (
                  <QuietRowButton
                    key={kind}
                    className="undo-button"
                    disabled={busy}
                    title="撤销上次移出（Ctrl+Z）"
                    onClick={() => void undo()}
                  >
                    撤销
                  </QuietRowButton>
                ) : kind === 'remove-selected' ? (
                  <QuietRowButton key={kind} icon="close" disabled={busy} onClick={() => void remove(selected)}>
                    移出所选
                  </QuietRowButton>
                ) : (
                  <QuietRowButton
                    key={kind}
                    icon="trash"
                    className="is-danger"
                    disabled={busy}
                    onClick={() => void remove(missingIds)}
                  >
                    清理失效 ({missingIds.length})
                  </QuietRowButton>
                )
              )}
            </span>
          ) : null}
        </div>
      ) : null}

      <div ref={bodyRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {!entries.length ? (
        <QuietEmptyState
          art={
            <RbFolder
              size="md"
              items={[]}
              open={dragOver}
              onClick={() => void pick()}
              ariaLabel="选择文件放入中转"
            />
          }
          title={dragOver ? '松开即可暂存' : '文件中转架为空'}
          action={{
            label: busy && activity === '选择文件中' ? '选择文件中…' : '选择文件暂存',
            icon: 'plus',
            onClick: () => void pick()
          }}
          dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'shelf-empty' }}
        />
      ) : viewMode === 'stack' ? (
        <div
          className={`shelf-stack-wrap relative flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden${reducedMotion ? ' is-reduced' : ''}`}
        >
          <div
            data-fx-row="item"
            className="shelf-drop-strip flex w-full flex-none items-center"
          >
            <span className="shelf-drop-strip-icon" aria-hidden="true">
              <Icon name="folder" size={16} />
            </span>
            <button
              type="button"
              className="min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-left cursor-pointer"
              disabled={busy}
              aria-label="选择或拖入文件暂存"
              onClick={() => void pick()}
            >
              <strong className="truncate">拖入文件暂存</strong>
            </button>
          </div>
          <div
            ref={stackGridRef}
            className="shelf-stack-grid shelf-deck scroll-y dhl-overlay-scroll-hide overscroll-contain grid min-h-0 flex-1 grid-cols-2 content-start gap-2 overflow-y-auto overflow-x-hidden px-2 pr-3.5"
            role="list"
            aria-label="中转站平铺卡片网格"
          >
            {stackVisibleMetas.map((meta) => (
              <ShelfStackCard
                key={meta.item.id}
                meta={meta}
                cachedMeta={cardMetaCache[meta.item.id]}
                isSelected={selectedSet.has(meta.item.id)}
                busy={busy}
                onToggleSelect={toggleSelectCard}
                onBeginDrag={beginDrag}
                onPreview={preview}
                onKeyboardPreview={handleKeyboardPreview}
                onReveal={handleRevealRow}
                onRemoveOne={handleRemoveOne}
              />
            ))}
          </div>
          <OverlayScrollbarRail scrollRef={stackGridRef} />
          <RbGradualBlur scrollRef={stackGridRef} />
        </div>
      ) : (
        <QuietPreviewLayout
          mode={previewMode}
          open={panelOpen}
          reducedMotion={reducedMotion}
          className="shelf-pv-layout"
          dataAttrs={{ 'data-dhl-part': 'shelf-preview-layout' }}
          list={
            <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
              <div
                ref={listRef}
                className="shelf-list fp-list quiet-list scroll-y dhl-overlay-scroll-hide overscroll-contain min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
                role="listbox"
                aria-label="文件中转列表"
                aria-multiselectable={selecting || undefined}
                tabIndex={0}
                data-quiet-focus-root=""
                onPointerDown={onListPointerDown}
                onDragStart={(e) => e.preventDefault()}
              >
                {listVisibleMetas.map((meta, index) => {
                  const isActive = index === activeIndex
                  return (
                    <ShelfListRow
                      key={meta.item.id}
                      meta={meta}
                      index={index}
                      isActive={isActive}
                      isChecked={selectedSet.has(meta.item.id)}
                      selecting={selecting}
                      compact={previewMode === 'split' && panelOpen}
                      previewOpen={panelOpen && isActive}
                      busy={busy}
                      thumb={cardMetaCache[meta.item.id]?.thumb ?? null}
                      onSelectRow={handleSelectListRow}
                      onActivateRow={preview}
                      onToggleRowPreview={handleToggleRowPreview}
                      onToggleBatch={handleToggleBatchRow}
                      onPreviewNewWindow={handlePreviewNewWindow}
                      onReveal={handleRevealRow}
                      onRemoveOne={handleRemoveOne}
                      onToggleSelect={toggleSelectCard}
                    />
                  )
                })}
              </div>
              <OverlayScrollbarRail scrollRef={listRef} />
            </div>
          }
          preview={panelOpen && activeItem ? renderListPreview(activeItem) : null}
        />
      )}
      </div>
    </section>
  )
})

export default FileShelf
