import {
  forwardRef,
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
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { smartTruncateFilename, smartTruncatePath } from '@/lib/smartTruncate'
import { useWidthLock } from '@/lib/useWidthLock'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import { RbFolder, RbHoldButton, RbSpecularButton, RbSpringCheck } from '@/components/rb'
import { LiquidSurface } from '@/components/liquid-glass'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import { useActiveMotionPreset, useHubStore } from '@/store'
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
  const motionPreset = useActiveMotionPreset()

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
  const stackDeckRef = useRef<HTMLDivElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
  const addBtnLock = useWidthLock(busy && activity === '选择文件中')
  const listRef = useRef<HTMLUListElement | null>(null)
  const viewDir = useDirectionalTabDir(viewMode, SHELF_VIEW_ORDER)
  useDirectionalStagger(bodyRef, {
    activeKey: viewMode,
    dir: viewDir,
    reducedMotion
  })
  const draggedRef = useRef(false)
  const pointerRef = useRef<{ id: string; x: number; y: number } | undefined>(undefined)
  const prefetchedIdsRef = useRef<Set<string>>(new Set())
  const selectedRef = useRef<string[]>(selected)
  selectedRef.current = selected

  const availableSelected = useMemo(
    () => selected.filter((id) => entries.some((e) => e.id === id && e.available)),
    [selected, entries]
  )
  const availableSelectedRef = useRef<string[]>(availableSelected)
  availableSelectedRef.current = availableSelected

  const missingIds = useMemo(() => entries.filter((e) => !e.available).map((e) => e.id), [entries])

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

  const listPageSize = useContainerPageSize(
    listRef,
    52,
    0,
    6,
    3,
    10,
    `${viewMode}:${entries.length > 0}`,
    true
  )
  const shelfPager = usePagedItems(entries, viewMode === 'list' ? listPageSize : 4, viewMode)
  useDirectionalStagger(stackDeckRef, {
    activeKey: shelfPager.pageTurnSeq,
    dir: shelfPager.pageTurnDir,
    reducedMotion,
    enabled: viewMode === 'stack' && entries.length > 0
  })
  useDirectionalStagger(listRef, {
    activeKey: shelfPager.pageTurnSeq,
    dir: shelfPager.pageTurnDir,
    reducedMotion,
    enabled: viewMode === 'list' && entries.length > 0
  })
  const entriesRef = useRef<ShelfItem[]>(entries)
  entriesRef.current = entries

  // 网格视图下仅按需预拉取当前页图片缩略图，并限制并发数为 2
  useEffect(() => {
    if (viewMode !== 'stack') return
    let disposed = false
    const queue = shelfPager.pageItems.filter((item) => {
      if (!item.available || prefetchedIdsRef.current.has(item.id)) return false
      return detectPreviewCategory(item.name, item.isDir).kind === 'image'
    })
    if (!queue.length) return

    let cursor = 0
    const worker = async () => {
      while (!disposed && cursor < queue.length) {
        const item = queue[cursor++]
        if (!item || prefetchedIdsRef.current.has(item.id)) continue
        prefetchedIdsRef.current.add(item.id)
        startTransition(() => {
          setCardMetaCache((prev) => ({ ...prev, [item.id]: { thumb: null, size: null, loaded: true } }))
        })
        try {
          const previewData = await loadShelfPreview(item)
          if (disposed || !entriesRef.current.some((e) => e.id === item.id)) continue
          startTransition(() => {
            setCardMetaCache((prev) => ({
              ...prev,
              [item.id]: {
                thumb: previewData.kind === 'image' ? previewData.dataUri : null,
                size: typeof previewData.size === 'number' ? previewData.size : null,
                loaded: true
              }
            }))
          })
        } catch {
          if (disposed || !entriesRef.current.some((e) => e.id === item.id)) continue
          startTransition(() => {
            setCardMetaCache((prev) => ({
              ...prev,
              [item.id]: { thumb: null, size: null, loaded: true }
            }))
          })
        }
      }
    }

    const workers = Array.from({ length: Math.min(2, queue.length) }, () => worker())
    void Promise.all(workers)
    return () => {
      disposed = true
    }
  }, [shelfPager.pageItems, viewMode])

  function describeStackCard(item: ShelfItem): {
    categoryLabel: string
    badge: string
    thumb: string | null
    metaLine: string
  } {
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

    const cached = cardMetaCache[item.id]
    const sizeFromCache = formatByteSize(cached?.size)
    let metaLine = ''
    if (!item.available) {
      metaLine = '原文件已失效'
    } else if (sizeFromCache) {
      metaLine = `${categoryLabel} · ${sizeFromCache}`
    } else {
      const segs = item.path.replace(/\//g, '\\').split('\\').filter(Boolean)
      const parentName = segs.length > 1 ? segs[segs.length - 2] : ''
      metaLine = parentName ? `${categoryLabel} · ${parentName}` : categoryLabel
    }

    return {
      categoryLabel,
      badge: detected.badge,
      thumb: cached?.thumb ?? null,
      metaLine
    }
  }

  function toggleSelectCard(id: string): void {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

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

  useImperativeHandle(ref, () => ({ pick }), [pick])

  async function remove(ids: string[]): Promise<void> {
    await removeShelfFiles([...ids])
    requestAnimationFrame(() => {
      rootRef.current?.querySelector<HTMLButtonElement>('.undo-button')?.focus({ preventScroll: true })
    })
  }

  async function reveal(item: ShelfItem): Promise<void> {
    try {
      await invokeHost('reveal_shelf_file', { id: item.id })
    } catch (err) {
      useShelfStore.setState({ error: String(err) })
      await refreshShelf()
    }
  }

  function preview(item: ShelfItem, newWindow = false): void {
    if (draggedRef.current || useShelfStore.getState().busy) return
    void openQuickLook(item, { newWindow })
  }

  async function undo(): Promise<void> {
    await undoShelfRemove()
    requestAnimationFrame(() => {
      if (!useShelfStore.getState().undoCount) {
        addButtonRef.current?.focus({ preventScroll: true })
      }
    })
  }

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
    if (event.key === ' ') {
      // 焦点在按钮/链接/复选控件上时不劫持 Space，交给原生激活或行主按钮自身处理
      if (target.closest('button, a, [role="button"], [role="checkbox"], [role="tab"]')) return
      const item =
        selected.length > 0
          ? entries.find((e) => e.id === selected[0])
          : viewMode === 'stack'
            ? entries[0]
            : undefined
      if (item) {
        event.preventDefault()
        event.stopPropagation()
        void openQuickLook(item)
      }
    }
  }

  function beginDrag(event: ReactPointerEvent<HTMLButtonElement>, item: ShelfItem): void {
    draggedRef.current = false
    if (event.button !== 0 || !item.available || useShelfStore.getState().busy) return
    pointerRef.current = { id: item.id, x: event.clientX, y: event.clientY }
  }

  const releaseDrag = useCallback(() => {
    pointerRef.current = undefined
    if (draggedRef.current) {
      window.setTimeout(() => {
        draggedRef.current = false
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
      draggedRef.current = true
      releaseDrag()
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
        useShelfStore.setState({ busy: false, activity: '' })
        window.setTimeout(() => {
          draggedRef.current = false
        }, 0)
        await refreshShelf()
      }
    },
    [releaseDrag]
  )

  useEffect(() => {
    void refreshShelf()
    // 进入中转站时自愈校准主窗子 HWND 的原生拖放目标，确保 WebView2 渲染子窗不吞掉外部拖入。
    void invokeHost('ensure_bar_drop_target').catch(() => {})
    const onMove = (e: PointerEvent) => {
      void moveDrag(e)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', releaseDrag)
    window.addEventListener('pointercancel', releaseDrag)
    return () => {
      releaseDrag()
      closeShelfPreview()
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', releaseDrag)
      window.removeEventListener('pointercancel', releaseDrag)
    }
  }, [moveDrag, releaseDrag])

  function badgeTintStyle(_badge: string): { color: string; background: string; border: string } {
    return { color: 'var(--text-2)', background: 'var(--glass-chip-bg)', border: '1px solid var(--line)' }
  }

  return (
    <section
      ref={rootRef}
      className={`file-shelf flex flex-1 h-full min-h-0 flex-col gap-2 min-w-0 text-ink${
        dragOver
          ? ' receiving rounded-card outline outline-1 outline-dashed outline-[var(--accent)] -outline-offset-1 bg-[var(--capsule-drop-bg-active)] transition-colors'
          : ''
      }`}
      aria-label="文件中转"
      onKeyDown={handleKeyDown}
    >
      {error && (
        <p
          className="shelf-error m-0 px-3 py-2 rounded-control bg-danger-weak text-danger text-sm font-medium border border-danger/20"
          role="alert"
        >
          {error}
        </p>
      )}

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
      ) : (missingIds.length > 0 || selected.length > 0 || entries.length > 0 || (busy && activity)) ? (
        <div
          data-fx-fixed="true"
          className="shelf-context-bar flex items-center justify-between gap-2 min-w-0 px-0.5 text-xs"
        >
          <div className="inline-flex items-center gap-1.5 min-w-0">
            {busy && activity && (
              <span
                className="shelf-activity-pill lg-glass-selected inline-flex items-center gap-1.5 h-5 px-2 rounded-pill text-xs font-medium text-ink"
                role="status"
              >
                <span
                  className="shelf-activity-dot w-1.5 h-1.5 rounded-full bg-accent animate-[shelf-dot-pulse_1.1s_ease-in-out_infinite]"
                  aria-hidden="true"
                />
                <span>{activity}</span>
              </span>
            )}
            {selected.length > 0 && (
              <span className="text-ink-2 tabular-nums">已选 {selected.length} 项</span>
            )}
          </div>
          <div className="inline-flex items-center gap-1 flex-none">
            {missingIds.length > 0 && (
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm is-danger px-1.5 text-[var(--danger-text,var(--danger))]"
                disabled={busy}
                onClick={() => void remove(missingIds)}
              >
                清理失效 ({missingIds.length})
              </button>
            )}
            {selected.length > 0 && (
              <button
                type="button"
                className="dhl-btn-verb dhl-btn-verb-sm px-1.5"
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
                size="sm"
                disabled={busy}
                ariaLabel="长按清空文件中转"
                onHold={() => void remove(entries.map((e) => e.id))}
              >
                清空
              </RbHoldButton>
            )}
          </div>
        </div>
      ) : null}

      <GsapPresence
        presentKey={undoCount ? 'shelf-undo' : null}
        initial={reducedMotion ? false : { opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
        transition={reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition}
      >
        {undoCount > 0 ? (
          <div
            key="shelf-undo"
            className="shelf-undo lg-glass-card flex items-center justify-between gap-2 px-3 py-2 rounded-card text-sm text-ink-2"
          >
            <span role="status" className="tabular-nums">已移出 {undoCount} 项</span>
            <UiButton
              variant="secondary"
              size="sm"
              className="undo-button"
              disabled={busy}
              title="撤销上次移出（Ctrl+Z）"
              onClick={() => void undo()}
            >
              撤销
            </UiButton>
          </div>
        ) : null}
      </GsapPresence>

      {dragOver && entries.length > 0 && (
        <p
          className="shelf-drop-banner lg-glass-chip m-0 px-3 py-2 rounded-card border border-dashed border-[var(--capsule-drop-border)] text-sm font-medium text-ink text-center"
          role="status"
        >
          松开以暂存
        </p>
      )}
      {!undoCount && message && (
        <p className="shelf-message lg-glass-chip m-0 px-3 py-1.5 rounded-control text-ink-2 text-xs" role="status">
          {message}
        </p>
      )}

      <div ref={bodyRef} className="flex flex-1 min-h-0 flex-col overflow-hidden">
      {!entries.length ? (
        <LiquidSurface
          flat
          variant="card"
          data-fx-row="item"
          className="shelf-empty flex flex-1 flex-col items-center justify-center text-center min-h-[128px] px-4 py-3.5 gap-2 rounded-card"
          role="status"
        >
          <RbFolder
            size="md"
            items={[]}
            open={dragOver}
            onClick={() => void pick()}
            ariaLabel="选择文件放入中转"
          />
          <strong className="empty-guide-title text-base font-semibold text-ink">
            {dragOver ? '松开即可暂存' : '文件中转架为空'}
          </strong>
          <RbSpecularButton
            variant="primary"
            size="md"
            className="empty-guide-cta mt-1"
            disabled={busy}
            leadingIcon={<Icon name="plus" size={13} />}
            onClick={() => void pick()}
          >
            <span>{busy && activity === '选择文件中' ? '选择文件中…' : '选择文件暂存'}</span>
          </RbSpecularButton>
        </LiquidSurface>
      ) : viewMode === 'stack' ? (
        <div
          className={`shelf-stack-wrap flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden${reducedMotion ? ' is-reduced' : ''}`}
          onWheel={shelfPager.onWheel}
        >
          <div
            className="shelf-stack-stage flex flex-1 min-h-0 flex-col gap-2 overflow-hidden px-0.5 pt-0.5"
            role="list"
            aria-label="中转站平铺卡片网格"
          >
            {/* 顶部横向虚线拖入暂存栏（避免左侧竖栏导致右侧少量文件时右下角空洞失衡） */}
            <div
              data-fx-row="item"
              className="flex h-[42px] w-full flex-none items-center justify-between gap-2.5 rounded-card border border-dashed px-3 transition-colors"
              style={{
                borderColor: dragOver ? 'var(--accent)' : 'var(--capsule-drop-border)',
                background: dragOver ? 'var(--capsule-drop-bg-active)' : 'var(--well-bg)'
              }}
            >
              <div className="flex min-w-0 items-center gap-2.5">
                <RbFolder
                  size="sm"
                  open={dragOver}
                  items={entries.slice(0, 3).map((e) => ({
                    id: e.id,
                    name: e.name,
                    badge: formatBadgeFor(e)
                  }))}
                  onClick={() => void pick()}
                  ariaLabel="点击添加更多文件"
                />
                <strong className="truncate text-ctrl font-medium text-ink">拖入文件暂存</strong>
                <span className="truncate text-meta text-ink-3">支持多文件拖拽</span>
              </div>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={busy}
                leadingIcon={<Icon name="plus" size={12} />}
                onClick={() => void pick()}
              >
                <span>选择文件</span>
              </UiButton>
            </div>

            {/* 下方全宽自适应卡片网格 */}
            <div
              ref={stackDeckRef}
              className={`shelf-stack-deck grid min-h-0 flex-1 gap-2 overflow-x-hidden ${
                shelfPager.pageItems.length <= 3 && shelfPager.pageItems.length > 0
                  ? shelfPager.pageItems.length === 1
                    ? 'grid-cols-1 grid-rows-1'
                    : shelfPager.pageItems.length === 2
                      ? 'grid-cols-2 grid-rows-1'
                      : 'grid-cols-3 grid-rows-1'
                  : 'grid-cols-2 grid-rows-2'
              }`}
            >
              {shelfPager.pageItems.map((item) => {
                const desc = describeStackCard(item)
                const isSelected = selected.includes(item.id)
                const tint = badgeTintStyle(desc.badge)
                return (
                  <article
                    key={item.id}
                    data-fx-row="grid-cell"
                    role="listitem"
                    className={`shelf-stack-card group flex h-full min-h-0 flex-col justify-between px-3 py-2.5 rounded-card text-ink transition-[box-shadow,background-color,border-color,opacity] duration-150 hover:shadow-[var(--tile-hover-shadow)] ${
                      isSelected ? 'is-selected lg-glass-selected' : 'lg-glass-card'
                    }${!item.available ? ' is-missing opacity-60' : ''}`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        className="stack-card-body flex items-center gap-2 text-left bg-transparent border-0 p-0 cursor-pointer disabled:cursor-not-allowed"
                        type="button"
                        data-id={item.id}
                        title={`${item.name}\n${item.path}`}
                        disabled={busy}
                        aria-label={`快速预览 ${item.name}`}
                        onPointerDown={(e) => beginDrag(e, item)}
                        onDragStart={(e) => e.preventDefault()}
                        onKeyDown={(e) => {
                          if (e.key === ' ') {
                            e.preventDefault()
                            draggedRef.current = false
                            preview(item)
                          } else if (e.key === 'Enter') {
                            draggedRef.current = false
                          }
                        }}
                        onClick={() => preview(item)}
                      >
                        {desc.thumb ? (
                          <div className="stack-thumb-box lg-glass-chip flex-none w-8 h-8 rounded-inner overflow-hidden">
                            <img
                              src={desc.thumb}
                              alt=""
                              decoding="async"
                              draggable={false}
                              className="w-full h-full object-cover block"
                            />
                          </div>
                        ) : (
                          <div
                            className="stack-glyph-box flex-none w-8 h-8 rounded-inner flex items-center justify-center"
                            style={tint}
                          >
                            <span className="font-mono text-meta font-medium tracking-[0.02em] uppercase">
                              {desc.badge}
                            </span>
                          </div>
                        )}
                      </button>
                      <RbSpringCheck
                        boxOnly
                        size={16}
                        checked={isSelected}
                        disabled={busy}
                        ariaLabel={isSelected ? `取消选择 ${item.name}` : `选择 ${item.name}`}
                        className="stack-select-chip flex-none"
                        onChange={() => toggleSelectCard(item.id)}
                      />
                    </div>

                    <div className="min-w-0">
                      <button
                        type="button"
                        disabled={busy}
                        onPointerDown={(e) => beginDrag(e, item)}
                        onDragStart={(e) => e.preventDefault()}
                        onClick={() => preview(item)}
                        className="block w-full text-left bg-transparent border-0 p-0 cursor-pointer"
                      >
                        <OverflowTooltip
                          as="strong"
                          text={item.name}
                          displayText={smartTruncateFilename(item.name, 24)}
                          group="file-shelf-grid"
                          className="stack-card-name block w-full text-body font-medium leading-snug text-ink truncate"
                        />
                      </button>
                      <div className="flex items-center justify-between gap-1 mt-1">
                        <small className="stack-card-sub min-w-0 flex-1 font-mono text-meta leading-none text-ink-3 truncate tabular-nums">
                          {desc.metaLine}
                        </small>
                        <div
                          className="stack-card-actions inline-flex flex-none items-center gap-0.5 opacity-65 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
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
                            onClick={() => preview(item)}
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
                            onClick={() => void reveal(item)}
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
                            onClick={() => void remove([item.id])}
                          >
                            <Icon name="close" size={12} />
                          </UiButton>
                        </div>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          </div>
          <PagedStrip
            page={shelfPager.page}
            totalPages={shelfPager.totalPages}
            totalItems={entries.length}
            onPageChange={shelfPager.setPage}
            ariaLabel="文件中转网格分页导航"
          />
        </div>
      ) : (
        <div
          className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-hidden"
          onWheel={shelfPager.onWheel}
        >
          <ul ref={listRef} className="shelf-list list-none flex flex-1 min-h-0 flex-col m-0 p-0 overflow-hidden">
            {shelfPager.pageItems.map((item) => {
            const isSelected = selected.includes(item.id)
            return (
              <li
                key={item.id}
                data-fx-row="item"
                className={`shelf-row dhl-row-flat group flex flex-none items-center gap-2 py-2 px-1.5 ${
                  isSelected
                    ? 'is-selected is-menu-open bg-[var(--glass-selected-bg)]'
                    : ''
                }${!item.available ? ' missing opacity-65' : ''}`}
              >
                <RbSpringCheck
                  boxOnly
                  size={16}
                  checked={isSelected}
                  disabled={busy}
                  ariaLabel={isSelected ? `取消选择 ${item.name}` : `选择 ${item.name}`}
                  className="shelf-checkbox flex-none"
                  onChange={() => toggleSelectCard(item.id)}
                />
                <button
                  className="file-main flex-1 min-w-0 flex items-center gap-3 p-0 bg-transparent border-0 text-left cursor-pointer rounded-chip disabled:cursor-not-allowed"
                  type="button"
                  data-id={item.id}
                  title={`${item.name}\n${item.path}`}
                  disabled={busy}
                  aria-label={`快速预览 ${item.name}`}
                  onPointerDown={(e) => beginDrag(e, item)}
                  onDragStart={(e) => e.preventDefault()}
                  onKeyDown={(e) => {
                    if (e.key === ' ') {
                      e.preventDefault()
                      draggedRef.current = false
                      preview(item)
                    } else if (e.key === 'Enter') {
                      draggedRef.current = false
                    }
                  }}
                  onClick={() => preview(item)}
                >
                  <span className="file-ext-pill lg-glass-chip flex-none inline-flex items-center justify-center w-[34px] h-[34px] px-0.5 overflow-hidden rounded-inner text-ink-2 font-mono text-meta font-medium tracking-normal uppercase">
                    {formatBadgeFor(item)}
                  </span>
                  <span className="file-meta flex-1 min-w-0 flex flex-col">
                    <OverflowTooltip
                      as="strong"
                      text={item.name}
                      displayText={smartTruncateFilename(item.name, 30)}
                      group="file-shelf-list"
                      className="text-body font-medium leading-[1.35] text-ink truncate"
                    />
                    <OverflowTooltip
                      as="small"
                      text={item.available ? item.path : '原文件已失效'}
                      displayText={item.available ? smartTruncatePath(item.path, 42) : '原文件已失效'}
                      group="file-shelf-list"
                      className="mt-0.5 text-ink-3 font-mono text-meta leading-[1.4] truncate"
                    />
                  </span>
                </button>
                <div
                  className="row-actions dhl-row-hover-actions flex-none inline-flex items-center gap-0.5"
                >
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="row-action"
                    disabled={busy}
                    title="快速预览 (Space)"
                    aria-label={`快速预览 ${item.name}`}
                    onClick={() => preview(item)}
                  >
                    <Icon name="eye" size={13} />
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="row-action"
                    disabled={!item.available || busy}
                    title="在新窗口预览"
                    aria-label={`在新窗口预览 ${item.name}`}
                    onClick={() => preview(item, true)}
                  >
                    <Icon name="window-new" size={13} />
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="row-action"
                    disabled={!item.available || busy}
                    title="打开所在位置"
                    aria-label={`定位 ${item.name}`}
                    onClick={() => void reveal(item)}
                  >
                    <Icon name="external" size={13} />
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="row-action hover:!bg-danger-weak hover:!text-danger"
                    disabled={busy}
                    title="移出中转"
                    aria-label={`移出 ${item.name}`}
                    onClick={() => void remove([item.id])}
                  >
                    <Icon name="close" size={13} />
                  </UiButton>
                </div>
              </li>
            )
          })}
          </ul>
          <PagedStrip
            page={shelfPager.page}
            totalPages={shelfPager.totalPages}
            totalItems={entries.length}
            onPageChange={shelfPager.setPage}
            ariaLabel="文件中转列表分页导航"
          />
        </div>
      )}
      </div>
    </section>
  )
})

export default FileShelf
