import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { LiquidSurface } from '@/components/liquid-glass'
import { attachGsapPress } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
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
const MAX_PREVIEW_PREFETCH = 24

export interface FileShelfProps {
  dragOver: boolean
}

interface CardMeta {
  thumb: string | null
  size: number | null
  loaded: boolean
}

interface ShelfPressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function ShelfPressButton({ pressPose, children, ...rest }: ShelfPressButtonProps) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !pressPose) return
    return attachGsapPress(el, pressPose)
  }, [pressPose])
  return (
    <button ref={ref} {...rest}>
      {children}
    </button>
  )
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

export function FileShelf({ dragOver }: FileShelfProps) {
  const entries = useShelfStore((s) => s.entries)
  const busy = useShelfStore((s) => s.busy)
  const activity = useShelfStore((s) => s.activity)
  const message = useShelfStore((s) => s.message)
  const error = useShelfStore((s) => s.error)
  const undoCount = useShelfStore((s) => s.undoCount)
  const quickLookOpen = useShelfStore((s) => s.quickLookOpen)

  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const [viewMode, setViewMode] = useState<'stack' | 'list'>('stack')
  const [selected, setSelected] = useState<string[]>([])
  const [cardMetaCache, setCardMetaCache] = useState<Record<string, CardMeta>>({})

  const rootRef = useRef<HTMLElement | null>(null)
  const addButtonRef = useRef<HTMLButtonElement | null>(null)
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

  // 网格视图下预拉取图片缩略图
  useEffect(() => {
    if (viewMode !== 'stack') return
    for (const item of entries.slice(0, MAX_PREVIEW_PREFETCH)) {
      if (!item.available || prefetchedIdsRef.current.has(item.id)) continue
      const detected = detectPreviewCategory(item.name, item.isDir)
      if (detected.kind !== 'image') continue
      prefetchedIdsRef.current.add(item.id)
      setCardMetaCache((prev) => ({ ...prev, [item.id]: { thumb: null, size: null, loaded: true } }))
      void loadShelfPreview(item)
        .then((previewData) => {
          setCardMetaCache((prev) => ({
            ...prev,
            [item.id]: {
              thumb: previewData.kind === 'image' ? previewData.dataUri : null,
              size: typeof previewData.size === 'number' ? previewData.size : null,
              loaded: true
            }
          }))
        })
        .catch(() => {
          setCardMetaCache((prev) => ({
            ...prev,
            [item.id]: { thumb: null, size: null, loaded: true }
          }))
        })
    }
  }, [entries, viewMode])

  function describeStackCard(item: ShelfItem): {
    kindClass: string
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
      kindClass: isArchive ? 'archive' : detected.kind,
      categoryLabel,
      badge: detected.badge,
      thumb: cached?.thumb ?? null,
      metaLine
    }
  }

  function toggleSelectCard(id: string): void {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  async function pick(): Promise<void> {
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
  }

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

  const buttonTap = busy || reducedMotion ? undefined : motionPreset.buttonTap

  const kindGlyphClass = (kind: string): string => {
    switch (kind) {
      case 'pdf':
        return 'text-danger bg-danger-weak ring-1 ring-inset ring-danger/20'
      case 'spreadsheet':
        return 'text-success bg-success-weak ring-1 ring-inset ring-success/20'
      case 'archive':
      case 'folder':
        return 'text-warning bg-warning-weak ring-1 ring-inset ring-warning/20'
      default:
        return 'text-ink-2 bg-surface-3 ring-1 ring-inset ring-line'
    }
  }

  return (
    <section
      ref={rootRef}
      className={`file-shelf flex flex-col gap-2 min-w-0 text-ink${
        dragOver
          ? ' receiving rounded-card ring-2 ring-dashed ring-accent/50 bg-accent-weak/30 p-1.5 -m-1.5 transition-colors'
          : ''
      }`}
      aria-label="文件中转"
      onKeyDown={handleKeyDown}
    >
      {error && (
        <p
          className="shelf-error m-0 px-3 py-2 rounded-chip bg-danger-weak text-danger text-sm font-medium border border-danger/20"
          role="alert"
        >
          {error}
        </p>
      )}

      <LiquidSurface variant="card" className="shelf-tools flex items-center justify-between gap-2 min-w-0 rounded-tile px-2.5 py-1.5 text-sm">
        <div className="shelf-count-wrap inline-flex items-baseline gap-1.5 min-w-0">
          <span
            className={`shelf-count inline-flex gap-1.5 whitespace-nowrap leading-none ${
              dragOver
                ? 'is-drop items-center min-h-[28px] text-base font-semibold text-accent-ink'
                : 'items-baseline text-sm font-medium text-ink-3'
            }`}
          >
            {dragOver ? (
              '松开，放入中转'
            ) : (
              <>
                <strong className="shelf-count-num text-[22px] leading-none font-semibold tracking-[-0.02em] tabular-nums text-ink">
                  {entries.length}
                </strong>
                <span className="shelf-count-label text-sm font-medium text-ink-3">项暂存</span>
              </>
            )}
          </span>
          {busy && activity && (
            <span
              className="shelf-activity-pill self-center inline-flex items-center gap-1.5 h-5 px-2 rounded-full bg-accent-weak text-accent-ink text-xs font-medium"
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
          <div
            className="shelf-view-toggle lg-glass-chip inline-flex items-center gap-0.5 p-0.5 rounded-[9px]"
            role="group"
            aria-label="中转视图切换"
          >
            <button
              type="button"
              className={`shelf-view-btn inline-flex items-center gap-1 h-[26px] px-2 rounded-[7px] text-[11.5px] whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                viewMode === 'stack'
                  ? 'is-active bg-surface-2 text-ink font-semibold shadow-soft'
                  : 'bg-transparent text-ink-2 font-medium hover:text-ink'
              }`}
              aria-pressed={viewMode === 'stack'}
              onClick={() => setViewMode('stack')}
            >
              网格
            </button>
            <button
              type="button"
              className={`shelf-view-btn inline-flex items-center gap-1 h-[26px] px-2 rounded-[7px] text-[11.5px] whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                viewMode === 'list'
                  ? 'is-active bg-surface-2 text-ink font-semibold shadow-soft'
                  : 'bg-transparent text-ink-2 font-medium hover:text-ink'
              }`}
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              列表
            </button>
          </div>
          <div className="shelf-tool-btns inline-flex items-center gap-0.5" role="group" aria-label="文件暂存操作">
            <button
              ref={addButtonRef}
              type="button"
              disabled={busy}
              className="inline-flex items-center gap-1 h-7 px-2 rounded-tile bg-transparent text-ink-2 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none"
              onClick={() => void pick()}
            >
              {busy && activity === '选择文件中' ? '选择文件中…' : '添加文件'}
            </button>
            {missingIds.length > 0 && (
              <button
                type="button"
                disabled={busy}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-tile bg-transparent text-danger text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-danger-weak focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40 disabled:opacity-45 disabled:pointer-events-none"
                onClick={() => void remove(missingIds)}
              >
                清理失效 ({missingIds.length})
              </button>
            )}
            {selected.length > 0 && (
              <button
                type="button"
                disabled={busy}
                className="inline-flex items-center gap-1 h-7 px-2 rounded-tile bg-transparent text-ink-2 text-[11.5px] font-medium whitespace-nowrap transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none"
                onClick={() => void remove(selected)}
              >
                移出所选
              </button>
            )}
          </div>
        </div>
      </LiquidSurface>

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
            className="shelf-undo lg-glass-card flex items-center justify-between gap-2.5 px-3 py-2 rounded-card text-sm text-ink-2"
          >
            <span role="status">上次移出 {undoCount} 项，原文件保留</span>
            <ShelfPressButton
              pressPose={buttonTap}
              className="undo-button inline-flex items-center h-6 px-2.5 rounded-tile bg-accent-weak text-accent-ink text-xs font-semibold transition-colors hover:bg-accent hover:text-accent-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50"
              type="button"
              disabled={busy}
              title="撤销上次移出（Ctrl+Z）"
              onClick={() => void undo()}
            >
              撤销
            </ShelfPressButton>
          </div>
        ) : null}
      </GsapPresence>

      {dragOver && entries.length > 0 && (
        <p
          className="shelf-drop-banner m-0 px-3 py-2 rounded-card border border-dashed border-accent/50 bg-accent-weak text-accent-ink text-sm font-medium text-center"
          role="status"
        >
          松开鼠标，立即将文件暂存到中转站
        </p>
      )}
      {!undoCount && message && (
        <p className="shelf-message lg-glass-chip m-0 px-2.5 py-1.5 rounded-chip text-ink-2 text-xs" role="status">
          {message}
        </p>
      )}

      {!entries.length ? (
        <LiquidSurface
          variant="card"
          className="shelf-empty flex flex-col items-center justify-center text-center min-h-[128px] mt-1 px-4 py-3.5 gap-1 rounded-[15px]"
          role="status"
        >
          <span
            className="empty-guide-icon inline-flex items-center justify-center w-8 h-8 mb-0.5 rounded-[11px] bg-well shadow-[var(--well-shadow)] text-ink-3"
            aria-hidden="true"
          >
            <Icon name="folder" size={20} />
          </span>
          <strong className="empty-guide-title text-base font-semibold text-ink">
            {dragOver ? '松开即可暂存到中转架' : '文件中转架为空'}
          </strong>
          <p className="empty-guide-desc m-0 max-w-[330px] text-sm leading-[1.55] text-ink-3">
            拖入任意文件（支持 PDF / Excel / Word / 图片 / 代码等）单击快速预览，移出不删原文件。
          </p>
          <ShelfPressButton
            pressPose={buttonTap}
            type="button"
            className="empty-guide-cta inline-flex items-center justify-center gap-1.5 h-[30px] mt-1.5 px-3.5 rounded-[9px] bg-accent text-accent-text text-sm font-semibold transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 disabled:pointer-events-none"
            disabled={busy}
            onClick={() => void pick()}
          >
            <Icon name="plus" size={13} />
            <span>{busy && activity === '选择文件中' ? '选择文件中…' : '选择文件暂存'}</span>
          </ShelfPressButton>
        </LiquidSurface>
      ) : viewMode === 'stack' ? (
        <div className={`shelf-stack-wrap flex flex-col gap-2 mt-1${reducedMotion ? ' is-reduced' : ''}`}>
          <div
            className="shelf-stack-stage scroll-y max-h-[244px] overflow-y-auto overflow-x-hidden p-0.5 pb-1"
            role="list"
            aria-label="中转站平铺卡片网格（单击快速预览，拖动卡片超过 6 像素可拖出）"
          >
            <div className="shelf-stack-deck grid grid-cols-2 gap-2">
              {entries.map((item) => {
                const desc = describeStackCard(item)
                const isSelected = selected.includes(item.id)
                return (
                  <article
                    key={item.id}
                    role="listitem"
                    className={`shelf-stack-card group kind-${desc.kindClass} flex flex-col min-h-[118px] p-2.5 px-3 gap-1.5 rounded-card text-ink transition-all duration-150 hover:-translate-y-px hover:shadow-[var(--tile-hover-shadow)] focus-within:shadow-[var(--tile-hover-shadow)] ${
                      isSelected
                        ? 'is-selected lg-glass-card bg-accent-weak/75 ring-1 ring-inset ring-accent/50 shadow-soft'
                        : 'lg-glass-card'
                    }${!item.available ? ' is-missing opacity-60' : ''}`}
                  >
                    <div className="stack-card-head flex items-center justify-between gap-1 min-h-[22px] mb-0.5">
                      <button
                        type="button"
                        className={`stack-select-chip inline-flex items-center justify-center w-3.5 h-3.5 rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-50 ${
                          isSelected
                            ? 'is-checked bg-accent border-accent text-accent-text'
                            : 'bg-transparent border-line-strong text-accent-text hover:border-accent'
                        }`}
                        aria-label={isSelected ? `取消选择 ${item.name}` : `选择 ${item.name}`}
                        aria-pressed={isSelected}
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          toggleSelectCard(item.id)
                        }}
                      >
                        {isSelected && <Icon name="check" size={10} />}
                      </button>
                      <span className="stack-ext-badge hidden">{desc.badge}</span>
                      <div
                        className="stack-card-actions inline-flex items-center gap-0 opacity-90 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          className="stack-act-btn inline-flex items-center justify-center w-[22px] h-[22px] rounded-chip text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                          type="button"
                          disabled={busy}
                          title="Quick Look 快速预览 (Space)"
                          aria-label={`快速预览 ${item.name}`}
                          onClick={() => preview(item)}
                        >
                          <Icon name="eye" size={12} />
                        </button>
                        <button
                          className="stack-act-btn inline-flex items-center justify-center w-[22px] h-[22px] rounded-chip text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                          type="button"
                          disabled={!item.available || busy}
                          title="在新窗口打开快速预览"
                          aria-label={`在新窗口预览 ${item.name}`}
                          onClick={() => preview(item, true)}
                        >
                          <Icon name="window-new" size={11} />
                        </button>
                        <button
                          className="stack-act-btn inline-flex items-center justify-center w-[22px] h-[22px] rounded-chip text-ink-3 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                          type="button"
                          disabled={!item.available || busy}
                          title="打开所在位置"
                          aria-label={`定位 ${item.name}`}
                          onClick={() => void reveal(item)}
                        >
                          <Icon name="external" size={12} />
                        </button>
                        <button
                          className="stack-act-btn inline-flex items-center justify-center w-[22px] h-[22px] rounded-chip text-ink-3 transition-colors hover:bg-danger-weak hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40 disabled:opacity-40 disabled:pointer-events-none"
                          type="button"
                          disabled={busy}
                          title="移出中转，保留原文件"
                          aria-label={`移出 ${item.name}`}
                          onClick={() => void remove([item.id])}
                        >
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    </div>

                    <button
                      className="stack-card-body flex-1 flex flex-col items-start justify-start gap-2 min-w-0 w-full text-left bg-transparent border-0 p-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-chip disabled:cursor-not-allowed"
                      type="button"
                      data-id={item.id}
                      title={`${item.name}\n${item.path}\n单击预览，拖动超过 6 像素可拖出`}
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
                        <div className="stack-thumb-box flex-none w-[38px] h-[38px] rounded-[11px] overflow-hidden ring-1 ring-inset ring-line bg-well">
                          <img
                            src={desc.thumb}
                            alt=""
                            draggable={false}
                            className="w-full h-full object-cover block"
                          />
                        </div>
                      ) : (
                        <div
                          className={`stack-glyph-box kind-${desc.kindClass} flex-none w-[38px] h-[38px] rounded-[11px] flex items-center justify-center ${kindGlyphClass(
                            desc.kindClass
                          )}`}
                        >
                          <span className="font-mono text-[9.5px] font-semibold tracking-[0.04em] uppercase">
                            {desc.badge}
                          </span>
                        </div>
                      )}

                      <div className="stack-card-meta flex flex-col gap-0.5 max-w-full min-w-0">
                        <strong className="stack-card-name text-base font-medium leading-[1.35] text-ink truncate w-full">
                          {item.name}
                        </strong>
                        <small className="stack-card-sub text-[11.5px] leading-[1.3] text-ink-3 truncate w-full">
                          {desc.metaLine}
                        </small>
                      </div>
                    </button>
                  </article>
                )
              })}
            </div>
          </div>

          <div className="shelf-stack-footer flex items-center justify-between px-0.5 text-xs text-ink-3">
            <span className="shelf-stack-hint">单击快速预览，按住拖动卡片可拖出到外部软件</span>
          </div>
        </div>
      ) : (
        <ul className="shelf-list lg-glass-panel scroll-y list-none flex flex-col mt-2 mb-0 p-0 max-h-[260px] rounded-card overflow-y-auto overflow-x-hidden">
          {entries.map((item) => {
            const isSelected = selected.includes(item.id)
            return (
              <li
                key={item.id}
                className={`shelf-row group flex items-center gap-2.5 py-2 pl-3 pr-2.5 border-b border-line last:border-b-0 transition-colors ${
                  isSelected
                    ? 'is-selected bg-accent-weak hover:bg-accent-weak/90'
                    : 'bg-transparent hover:bg-[var(--hover)]'
                }${!item.available ? ' missing opacity-65' : ''}`}
              >
                <input
                  className="shelf-checkbox flex-none w-3.5 h-3.5 accent-[var(--accent)] cursor-pointer"
                  type="checkbox"
                  checked={isSelected}
                  aria-label={`选择 ${item.name}`}
                  disabled={busy}
                  onChange={() => toggleSelectCard(item.id)}
                />
                <button
                  className="file-main flex-1 min-w-0 flex items-center gap-3 p-0 bg-transparent border-0 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-chip disabled:cursor-not-allowed"
                  type="button"
                  data-id={item.id}
                  title={`${item.name}\n${item.path}\n单击或按空格快速预览`}
                  disabled={busy}
                  aria-label={`快速预览 ${item.name}`}
                  aria-description="单击或按空格打开 Quick Look 预览，按住拖出"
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
                  <span className="file-ext-pill lg-glass-chip flex-none inline-flex items-center justify-center w-[34px] h-[34px] px-1 rounded-[10px] text-ink-2 font-mono text-[9px] font-semibold tracking-[0.04em] uppercase">
                    {formatBadgeFor(item)}
                  </span>
                  <span className="file-meta flex-1 min-w-0 flex flex-col">
                    <strong className="text-[12.5px] font-medium leading-[1.35] text-ink truncate">
                      {item.name}
                    </strong>
                    <small className="mt-0.5 text-ink-3 font-mono text-[10.5px] leading-[1.4] truncate">
                      {item.available ? item.path : '原文件已移动或删除，请重新添加'}
                    </small>
                  </span>
                </button>
                <div
                  className={`row-actions flex-none inline-flex items-center gap-0 transition-opacity ${
                    isSelected ? 'opacity-100' : 'opacity-55 group-hover:opacity-100 group-focus-within:opacity-100'
                  }`}
                >
                  <button
                    className="row-action inline-flex items-center justify-center w-7 h-7 rounded-tile text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                    type="button"
                    disabled={busy}
                    title="Quick Look 快速预览 (Space)"
                    aria-label={`快速预览 ${item.name}`}
                    onClick={() => preview(item)}
                  >
                    <Icon name="eye" size={15} />
                  </button>
                  <button
                    className="row-action inline-flex items-center justify-center w-7 h-7 rounded-tile text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                    type="button"
                    disabled={!item.available || busy}
                    title="在新窗口打开快速预览（支持多窗口置顶对照）"
                    aria-label={`在新窗口预览 ${item.name}`}
                    onClick={() => preview(item, true)}
                  >
                    <Icon name="window-new" size={14} />
                  </button>
                  <button
                    className="row-action inline-flex items-center justify-center w-7 h-7 rounded-tile text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none"
                    type="button"
                    disabled={!item.available || busy}
                    title="打开所在位置"
                    aria-label={`定位 ${item.name}`}
                    onClick={() => void reveal(item)}
                  >
                    <Icon name="external" size={15} />
                  </button>
                  <button
                    className="row-action inline-flex items-center justify-center w-7 h-7 rounded-tile text-ink-2 transition-colors hover:bg-danger-weak hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/40 disabled:opacity-40 disabled:pointer-events-none"
                    type="button"
                    disabled={busy}
                    title="移出中转，保留原文件"
                    aria-label={`移出 ${item.name}`}
                    onClick={() => void remove([item.id])}
                  >
                    <Icon name="close" size={15} />
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export default FileShelf
