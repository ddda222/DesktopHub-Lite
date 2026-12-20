import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type { ButtonHTMLAttributes, KeyboardEvent as ReactKeyboardEvent } from 'react'
import Icon from '@/components/Icon'
import { PagedStrip, usePagedItems } from '@/components/PagedStrip'
import { GlassSearch, LiquidSurface } from '@/components/liquid-glass'
import type { IconName } from '@/components/icon-data'
import { detectPreviewCategory, formatFileSize } from '@/features/files/filePreviewFormat'
import { openDesktopQuickLook } from '@/features/files/shelf'
import {
  DESKTOP_FILES_VIEW_STORAGE_KEY,
  isHtmlDesktopFile,
  normalizeDesktopFilesViewMode,
  type DesktopFilesViewMode
} from '@/features/island/desktopFileUtils'
import { invokeHost } from '@/lib/desktop/desktop'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { matchTextQuery } from '@/lib/pinyinMatch'
import '../styles/island-subcomponents.css'

export type DesktopFilePreviewKind = 'image' | 'text' | 'pdf' | 'dir' | 'other'

export interface DesktopFileItem {
  name: string
  path: string
  ext: string
  size: number
  modifiedMs: number
  isDir: boolean
  previewKind: DesktopFilePreviewKind
}

export interface DesktopFilesTabProps {
  actionTapPose?: GsapPose
  reducedMotion?: boolean
}

export interface DesktopFilesTabHandle {
  refresh: () => Promise<void>
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, ...rest }: PressButtonProps) {
  const ref = useGsapPress<HTMLButtonElement>(pressPose)
  return <button ref={ref} {...rest} />
}

function readSavedViewMode(): DesktopFilesViewMode {
  try {
    return normalizeDesktopFilesViewMode(window.localStorage.getItem(DESKTOP_FILES_VIEW_STORAGE_KEY))
  } catch {
    return 'list'
  }
}

function iconForItem(item: DesktopFileItem): IconName {
  if (item.isDir || item.previewKind === 'dir') return 'folder'
  if (isHtmlDesktopFile(item)) return 'globe'
  const detected = detectPreviewCategory(item.name, false)
  if (detected.kind === 'image') return 'image'
  if (detected.kind === 'pdf' || detected.kind === 'docx' || detected.kind === 'legacy-office') {
    return 'sticky-note'
  }
  if (detected.kind === 'text' || detected.kind === 'spreadsheet') return 'text'
  if (detected.kind === 'audio') return 'volume'
  return 'sticky-note'
}

function badgeForItem(item: DesktopFileItem): string {
  if (item.isDir || item.previewKind === 'dir') return 'DIR'
  return detectPreviewCategory(item.name, false).badge
}

function badgeTintStyle(item: DesktopFileItem): { background: string; color: string; borderColor: string } {
  if (item.isDir || item.previewKind === 'dir') {
    return { background: 'var(--tint-amber-weak)', color: 'var(--tint-amber)', borderColor: 'var(--tint-amber-border)' }
  }
  if (isHtmlDesktopFile(item)) {
    return { background: 'var(--tint-emerald-weak)', color: 'var(--tint-emerald)', borderColor: 'var(--tint-emerald-border)' }
  }
  const ext = (item.ext || '').replace(/^\./, '').toLowerCase()
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2'].includes(ext)) {
    return { background: 'var(--tint-violet-weak)', color: 'var(--tint-violet)', borderColor: 'var(--tint-violet-border)' }
  }
  const detected = detectPreviewCategory(item.name, false)
  if (detected.kind === 'pdf') {
    return { background: 'var(--tint-coral-weak)', color: 'var(--tint-coral)', borderColor: 'var(--tint-coral-border)' }
  }
  if (detected.kind === 'image') {
    return { background: 'var(--tint-sky-weak)', color: 'var(--tint-sky)', borderColor: 'var(--tint-sky-border)' }
  }
  if (detected.kind === 'spreadsheet') {
    return { background: 'var(--tint-emerald-weak)', color: 'var(--tint-emerald)', borderColor: 'var(--tint-emerald-border)' }
  }
  if (detected.kind === 'text') {
    return { background: 'var(--tint-cyan-weak)', color: 'var(--tint-cyan)', borderColor: 'var(--tint-cyan-border)' }
  }
  return { background: 'var(--tint-violet-weak)', color: 'var(--tint-violet)', borderColor: 'var(--tint-violet-border)' }
}

function formatRelativeTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const now = Date.now()
  const diff = Math.max(0, now - ms)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`

  const today = new Date(now)
  const target = new Date(ms)
  const sameDay =
    target.getFullYear() === today.getFullYear() &&
    target.getMonth() === today.getMonth() &&
    target.getDate() === today.getDate()
  if (sameDay) {
    return `${Math.floor(diff / 3_600_000)}小时前`
  }

  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const isYesterday =
    target.getFullYear() === yesterday.getFullYear() &&
    target.getMonth() === yesterday.getMonth() &&
    target.getDate() === yesterday.getDate()
  if (isYesterday) {
    const hh = String(target.getHours()).padStart(2, '0')
    const mm = String(target.getMinutes()).padStart(2, '0')
    return `昨天 ${hh}:${mm}`
  }

  if (target.getFullYear() === today.getFullYear()) {
    return `${target.getMonth() + 1}月${target.getDate()}日`
  }
  return `${target.getFullYear()}/${target.getMonth() + 1}/${target.getDate()}`
}

/**
 * 桌面临时文件列表 Tab（纯 Tauri 桌面路径）：
 * - 浏览当前用户桌面目录的真实文件与文件夹，支持拼音首字母搜索、原生 OLE 拖出到外部软件、
 *   系统默认程序打开、资源管理器定位与同源 Quick Look 预览。
 */
const DesktopFilesTab = forwardRef<DesktopFilesTabHandle, DesktopFilesTabProps>(
  function DesktopFilesTab({ actionTapPose, reducedMotion = false }, ref) {
    const [files, setFiles] = useState<DesktopFileItem[]>([])
    const [loading, setLoading] = useState(false)
    const [loadError, setLoadError] = useState('')
    const [inlineNotice, setInlineNotice] = useState('')
    const [searchQuery, setSearchQuery] = useState('')
    const [viewMode, setViewModeState] = useState<DesktopFilesViewMode>(() => readSavedViewMode())
    const [selectedPath, setSelectedPath] = useState<string | null>(null)

    const listReqSeqRef = useRef(0)
    const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const dragItemPointerRef = useRef<{ item: DesktopFileItem; x: number; y: number } | undefined>(
      undefined
    )
    const itemDraggedRef = useRef(false)
    const itemDraggingOutRef = useRef(false)

    function setViewMode(mode: DesktopFilesViewMode): void {
      setViewModeState(mode)
      try {
        window.localStorage.setItem(DESKTOP_FILES_VIEW_STORAGE_KEY, mode)
      } catch {
        // 受限环境静默忽略
      }
    }

    const showInlineNotice = useCallback((msg: string) => {
      setInlineNotice(msg)
      clearTimeout(noticeTimerRef.current)
      noticeTimerRef.current = setTimeout(() => {
        setInlineNotice('')
      }, 2600)
    }, [])

    const loadDesktopFiles = useCallback(async () => {
      const seq = ++listReqSeqRef.current
      setLoading(true)
      setLoadError('')
      try {
        const items = await invokeHost<DesktopFileItem[]>('list_desktop_files')
        if (seq === listReqSeqRef.current) {
          setFiles(Array.isArray(items) ? items : [])
        }
      } catch (err) {
        if (seq === listReqSeqRef.current) {
          setLoadError(err instanceof Error ? err.message : String(err))
        }
      } finally {
        if (seq === listReqSeqRef.current) setLoading(false)
      }
    }, [])

    useImperativeHandle(ref, () => ({ refresh: loadDesktopFiles }), [loadDesktopFiles])

    const filteredFiles = useMemo(() => {
      const q = searchQuery.trim()
      if (!q) return files
      return files.filter((item) => matchTextQuery(item.name, q))
    }, [files, searchQuery])

    const filesPager = usePagedItems(
      filteredFiles,
      viewMode === 'grid' ? 6 : 5,
      `${viewMode}::${searchQuery.trim()}`
    )

    const selectedItem = useMemo(
      () => filesPager.pageItems.find((f) => f.path === selectedPath) ?? filesPager.pageItems[0] ?? null,
      [filesPager.pageItems, selectedPath]
    )

    const countText = searchQuery.trim()
      ? `${filteredFiles.length} / ${files.length} 项`
      : `共 ${files.length} 项`

    const releaseItemDrag = useCallback(() => {
      dragItemPointerRef.current = undefined
    }, [])

    const moveItemDrag = useCallback(
      async (event: PointerEvent) => {
        const drag = dragItemPointerRef.current
        if (!drag || !(event.buttons & 1)) {
          releaseItemDrag()
          return
        }
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6) return
        const targetItem = drag.item
        itemDraggedRef.current = true
        releaseItemDrag()
        itemDraggingOutRef.current = true
        try {
          const dropped = await invokeHost<boolean>('drag_desktop_file', { path: targetItem.path })
          showInlineNotice(dropped ? '已拖出到目标应用' : '已取消拖出')
        } catch (err) {
          showInlineNotice(err instanceof Error ? err.message : String(err))
        } finally {
          itemDraggingOutRef.current = false
        }
      },
      [releaseItemDrag, showInlineNotice]
    )

    function beginItemDrag(event: PointerEvent, item: DesktopFileItem): void {
      itemDraggedRef.current = false
      if (event.button !== 0 || itemDraggingOutRef.current) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target?.closest('.df-item-actions')) return
      dragItemPointerRef.current = { item, x: event.clientX, y: event.clientY }
    }

    async function openWithSystem(item: DesktopFileItem): Promise<void> {
      try {
        await invokeHost('open_desktop_file', { path: item.path })
      } catch (err) {
        showInlineNotice(err instanceof Error ? err.message : String(err))
      }
    }

    async function openPreview(item: DesktopFileItem, newWindow = false): Promise<void> {
      if (item.isDir || item.previewKind === 'dir') {
        await openWithSystem(item)
        return
      }
      try {
        await openDesktopQuickLook(item, filteredFiles, { newWindow })
      } catch (err) {
        showInlineNotice(err instanceof Error ? err.message : String(err))
      }
    }

    async function openHtmlInBrowser(item: DesktopFileItem): Promise<void> {
      if (!isHtmlDesktopFile(item)) return
      try {
        await invokeHost('open_desktop_html_in_browser', { path: item.path })
      } catch (err) {
        showInlineNotice(err instanceof Error ? err.message : String(err))
      }
    }

    async function revealInExplorer(item: DesktopFileItem): Promise<void> {
      try {
        await invokeHost('reveal_desktop_file', { path: item.path })
      } catch (err) {
        showInlineNotice(err instanceof Error ? err.message : String(err))
      }
    }

    function onItemClick(item: DesktopFileItem): void {
      if (itemDraggedRef.current) {
        itemDraggedRef.current = false
        return
      }
      if (item.isDir || item.previewKind === 'dir') {
        void openWithSystem(item)
        return
      }
      void openPreview(item)
    }

    function onKeydown(event: ReactKeyboardEvent<HTMLDivElement>): void {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' && searchQuery) {
        event.preventDefault()
        event.stopPropagation()
        setSearchQuery('')
      }
    }

    useEffect(() => {
      const handleMove = (e: PointerEvent) => void moveItemDrag(e)
      window.addEventListener('pointermove', handleMove)
      window.addEventListener('pointerup', releaseItemDrag)
      window.addEventListener('pointercancel', releaseItemDrag)
      void loadDesktopFiles()
      return () => {
        releaseItemDrag()
        window.removeEventListener('pointermove', handleMove)
        window.removeEventListener('pointerup', releaseItemDrag)
        window.removeEventListener('pointercancel', releaseItemDrag)
        clearTimeout(noticeTimerRef.current)
      }
    }, [moveItemDrag, releaseItemDrag, loadDesktopFiles])

    return (
      <div className="desktop-files flex min-h-0 flex-1 flex-col gap-2 text-ink" onKeyDown={onKeydown}>
        {inlineNotice && (
          <div className="df-inline-notice lg-glass-chip flex items-center gap-1.5 rounded-chip px-2.5 py-1 text-xs text-ink-2" role="status">
            <Icon name="info" size={12} />
            <span>{inlineNotice}</span>
          </div>
        )}

        <div className="df-toolbar flex items-center gap-1.5">
          <GlassSearch
            className="df-search-box min-w-0 flex-1"
            value={searchQuery}
            placeholder="搜索"
            ariaLabel="搜索桌面文件"
            clearAriaLabel="清空桌面文件搜索"
            onChange={setSearchQuery}
          />

          <span className="df-count inline-flex h-7 flex-none items-center px-1.5 font-mono text-2xs text-ink-3 tabular-nums" title={`桌面条目：${countText}`}>
            {countText}
          </span>

          <div className="df-view-toggle lg-glass-trough inline-flex items-center gap-0.5 rounded-tile p-0.5" role="group" aria-label="桌面文件视图切换">
            <button
              type="button"
              className={`df-view-btn inline-flex h-[22px] flex-none items-center justify-center whitespace-nowrap rounded-chip px-2 text-[11px] font-medium leading-none transition-colors ${viewMode === 'list' ? 'is-active lg-glass-selected text-ink font-semibold' : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'}`}
              aria-pressed={viewMode === 'list'}
              onClick={() => setViewMode('list')}
            >
              列表
            </button>
            <button
              type="button"
              className={`df-view-btn inline-flex h-[22px] flex-none items-center justify-center whitespace-nowrap rounded-chip px-2 text-[11px] font-medium leading-none transition-colors ${viewMode === 'grid' ? 'is-active lg-glass-selected text-ink font-semibold' : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'}`}
              aria-pressed={viewMode === 'grid'}
              onClick={() => setViewMode('grid')}
            >
              网格
            </button>
          </div>

          <PressButton
            pressPose={actionTapPose}
            type="button"
            className={`df-refresh-btn lg-glass-chip inline-flex h-[28px] w-[28px] flex-none items-center justify-center rounded-tile text-ink-2 transition-colors hover:text-ink${loading && !reducedMotion ? ' is-loading' : ''}`}
            disabled={loading}
            title="刷新桌面文件"
            aria-label="刷新桌面文件"
            onClick={() => void loadDesktopFiles()}
          >
            <Icon name="refresh" size={13} />
          </PressButton>
        </div>

        {loading && !files.length ? (
          <LiquidSurface flat variant="card" className="empty-guide-card df-empty flex flex-col items-center justify-center gap-2 rounded-card px-4 py-8 text-center" role="status">
            <span className="empty-guide-icon" aria-hidden="true">
              <Icon name="refresh" size={18} />
            </span>
            <strong className="empty-guide-title">正在读取桌面文件…</strong>
          </LiquidSurface>
        ) : loadError ? (
          <div className="empty-guide-card df-empty flex flex-col items-center justify-center gap-2 rounded-card border border-dashed border-danger/35 bg-danger-weak/40 px-4 py-8 text-center" role="alert">
            <span className="empty-guide-icon" aria-hidden="true">
              <Icon name="info" size={18} />
            </span>
            <strong className="empty-guide-title">读取桌面文件失败</strong>
            <p className="empty-guide-desc">{loadError}</p>
            <button
              type="button"
              className="empty-guide-cta"
              onClick={() => void loadDesktopFiles()}
            >
              <Icon name="refresh" size={13} />
              <span>重新加载</span>
            </button>
          </div>
        ) : !filteredFiles.length ? (
          <LiquidSurface flat variant="card" className="empty-guide-card df-empty flex flex-col items-center justify-center gap-2 rounded-card px-4 py-8 text-center" role="status">
            <span className="empty-guide-icon" aria-hidden="true">
              <Icon name={searchQuery ? 'search' : 'folder'} size={19} />
            </span>
            <strong className="empty-guide-title">
              {searchQuery ? '未找到匹配的桌面文件' : '桌面暂无临时文件'}
            </strong>
            {searchQuery && (
              <PressButton
                pressPose={actionTapPose}
                type="button"
                className="empty-guide-cta"
                onClick={() => setSearchQuery('')}
              >
                <Icon name="close" size={13} />
                <span>清空搜索</span>
              </PressButton>
            )}
          </LiquidSurface>
        ) : (
          <div
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
            onWheel={filesPager.onWheel}
          >
            {viewMode === 'grid' ? (
              <ul
                className="df-list is-grid m-0 grid min-h-0 flex-1 list-none grid-cols-2 content-start gap-2 overflow-hidden p-0.5"
                aria-label="桌面临时文件网格"
              >
                {filesPager.pageItems.map((item) => {
                  const htmlFile = isHtmlDesktopFile(item)
                  const tint = badgeTintStyle(item)
                  return (
                    <li
                      key={item.path}
                      className={`df-item lg-glass-card is-grid-card group relative flex h-[68px] cursor-pointer flex-col justify-between rounded-tile px-2.5 py-2 text-ink transition-colors${item.isDir ? ' is-dir' : ''}${htmlFile ? ' is-html' : ''}`}
                      tabIndex={0}
                      role="button"
                      aria-label={
                        item.isDir
                          ? `打开文件夹 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
                          : `快速预览 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
                      }
                      onPointerDown={(e) => beginItemDrag(e.nativeEvent, item)}
                      onDragStart={(e) => e.preventDefault()}
                      onClick={() => onItemClick(item)}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault()
                          itemDraggedRef.current = false
                          onItemClick(item)
                        }
                      }}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className={`df-item-badge kind-${item.previewKind}${htmlFile ? ' kind-html' : ''} inline-flex h-8 w-8 flex-none flex-col items-center justify-center gap-0.5 rounded-chip border`}
                          style={tint}
                        >
                          <Icon name={iconForItem(item)} size={13} />
                          <span className="df-item-ext font-mono text-[8px] font-semibold uppercase leading-none">{badgeForItem(item)}</span>
                        </span>
                        <span className="df-item-name min-w-0 flex-1 truncate text-xs font-medium text-ink" title={item.name}>
                          {item.name}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="df-item-meta flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap font-mono text-2xs text-ink-3 tabular-nums">
                          <span>{formatRelativeTime(item.modifiedMs) || '未知时间'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatFileSize(item.size, item.isDir)}</span>
                        </span>
                        <div className="df-item-actions flex flex-none items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100" onClick={(e) => e.stopPropagation()}>
                          {htmlFile && (
                            <PressButton
                              pressPose={actionTapPose}
                              type="button"
                              className="df-row-btn df-browser-btn inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                              title="用默认浏览器打开"
                              aria-label="用默认浏览器打开"
                              onClick={() => void openHtmlInBrowser(item)}
                            >
                              <Icon name="globe" size={12} />
                            </PressButton>
                          )}
                          {!item.isDir && (
                            <PressButton
                              pressPose={actionTapPose}
                              type="button"
                              className="df-row-btn inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                              title="快速预览（与文件中转同源）"
                              aria-label="快速预览文件"
                              onClick={() => void openPreview(item)}
                            >
                              <Icon name="eye" size={12} />
                            </PressButton>
                          )}
                          <PressButton
                            pressPose={actionTapPose}
                            type="button"
                            className="df-row-btn inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                            title={item.isDir ? '在资源管理器中打开文件夹' : '用系统默认程序打开'}
                            aria-label={item.isDir ? '打开文件夹' : '用系统默认程序打开'}
                            onClick={() => void openWithSystem(item)}
                          >
                            <Icon name="external" size={12} />
                          </PressButton>
                          <PressButton
                            pressPose={actionTapPose}
                            type="button"
                            className="df-row-btn inline-flex h-5 w-5 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink"
                            title="定位所在文件夹"
                            aria-label="定位所在文件夹"
                            onClick={() => void revealInExplorer(item)}
                          >
                            <Icon name="folder" size={12} />
                          </PressButton>
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ul>
            ) : (
              <div className="flex min-h-0 flex-1 gap-2 overflow-hidden">
                <ul
                  className="df-list m-0 flex w-[54%] flex-none list-none flex-col gap-1 overflow-hidden p-0.5"
                  aria-label="桌面临时文件列表"
                >
                  {filesPager.pageItems.map((item) => {
                    const htmlFile = isHtmlDesktopFile(item)
                    const tint = badgeTintStyle(item)
                    const isSelected = selectedItem?.path === item.path
                    return (
                      <li
                        key={item.path}
                        className={`df-item group relative flex h-[40px] cursor-pointer items-center gap-2 rounded-tile border px-2 py-1 text-ink transition-colors${isSelected ? ' border-[var(--tint-sky-border)] bg-[var(--tint-sky-weak)]' : ' border-transparent bg-[var(--glass-surface-bg)] hover:bg-[var(--hover)]'}${item.isDir ? ' is-dir' : ''}${htmlFile ? ' is-html' : ''}`}
                        tabIndex={0}
                        role="button"
                        aria-selected={isSelected}
                        aria-label={
                          item.isDir
                            ? `选中或双击打开文件夹 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
                            : `选中或双击快速预览 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
                        }
                        onPointerDown={(e) => beginItemDrag(e.nativeEvent, item)}
                        onDragStart={(e) => e.preventDefault()}
                        onClick={() => {
                          if (itemDraggedRef.current) {
                            itemDraggedRef.current = false
                            return
                          }
                          setSelectedPath(item.path)
                        }}
                        onDoubleClick={() => onItemClick(item)}
                        onKeyDown={(e) => {
                          if (e.target !== e.currentTarget) return
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            itemDraggedRef.current = false
                            onItemClick(item)
                          }
                        }}
                      >
                        <span
                          className={`df-item-badge kind-${item.previewKind}${htmlFile ? ' kind-html' : ''} inline-flex h-7 w-7 flex-none flex-col items-center justify-center rounded-chip border`}
                          style={tint}
                        >
                          <Icon name={iconForItem(item)} size={12} />
                          <span className="df-item-ext font-mono text-[7.5px] font-semibold uppercase leading-none">{badgeForItem(item)}</span>
                        </span>

                        <div className="df-item-main flex min-w-0 flex-1 flex-col gap-0.5">
                          <span className="df-item-name truncate text-[12px] font-medium leading-tight text-ink" title={item.name}>
                            {item.name}
                          </span>
                          <span className="df-item-meta flex items-center gap-1 overflow-hidden whitespace-nowrap font-mono text-[10px] leading-none text-ink-3 tabular-nums">
                            <span>{formatRelativeTime(item.modifiedMs) || '未知时间'}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatFileSize(item.size, item.isDir)}</span>
                          </span>
                        </div>
                      </li>
                    )
                  })}
                </ul>

                {selectedItem && (
                  <aside
                    className="df-preview-pane lg-glass-card flex min-w-0 flex-1 flex-col justify-between rounded-card p-3"
                    aria-label="当前选中文件快速预览"
                  >
                    <div className="flex flex-col items-center gap-2 pt-1 text-center">
                      <span
                        className="inline-flex h-12 w-12 flex-col items-center justify-center gap-0.5 rounded-[12px] border"
                        style={badgeTintStyle(selectedItem)}
                      >
                        <Icon name={iconForItem(selectedItem)} size={20} />
                        <span className="font-mono text-[8.5px] font-bold uppercase leading-none">
                          {badgeForItem(selectedItem)}
                        </span>
                      </span>
                      <div className="w-full min-w-0">
                        <p
                          className="m-0 line-clamp-2 break-all text-[12.5px] font-semibold leading-snug text-ink"
                          title={selectedItem.name}
                        >
                          {selectedItem.name}
                        </p>
                        <p className="m-0 mt-1 font-mono text-[10.5px] text-ink-3 tabular-nums">
                          {formatRelativeTime(selectedItem.modifiedMs) || '未知时间'} · {formatFileSize(selectedItem.size, selectedItem.isDir)}
                        </p>
                      </div>
                      <div
                        className="w-full truncate rounded-chip border border-[var(--line)] bg-[var(--well-bg)] px-2 py-1 font-mono text-[10px] text-ink-3"
                        title={selectedItem.path}
                      >
                        ~/Desktop/{selectedItem.name}
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <PressButton
                        pressPose={actionTapPose}
                        type="button"
                        className="inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-chip border border-transparent text-[12px] font-semibold transition-opacity hover:opacity-90"
                        style={{ background: 'var(--tint-sky)', color: '#09090b' }}
                        onClick={() => void (selectedItem.isDir ? openWithSystem(selectedItem) : openPreview(selectedItem))}
                      >
                        <Icon name={selectedItem.isDir ? 'folder' : 'eye'} size={13} />
                        <span>{selectedItem.isDir ? '打开文件夹' : '快速预览'}</span>
                      </PressButton>
                      <div className="flex items-center gap-1.5">
                        {isHtmlDesktopFile(selectedItem) && (
                          <PressButton
                            pressPose={actionTapPose}
                            type="button"
                            className="lg-glass-chip inline-flex h-[26px] flex-1 items-center justify-center gap-1 rounded-chip text-[11px] font-medium text-ink-2 transition-colors hover:text-ink"
                            title="用默认浏览器打开"
                            onClick={() => void openHtmlInBrowser(selectedItem)}
                          >
                            <Icon name="globe" size={12} />
                            <span>浏览器</span>
                          </PressButton>
                        )}
                        <PressButton
                          pressPose={actionTapPose}
                          type="button"
                          className="lg-glass-chip inline-flex h-[26px] flex-1 items-center justify-center gap-1 rounded-chip text-[11px] font-medium text-ink-2 transition-colors hover:text-ink"
                          title={selectedItem.isDir ? '在资源管理器中打开文件夹' : '用系统默认程序打开'}
                          onClick={() => void openWithSystem(selectedItem)}
                        >
                          <Icon name="external" size={12} />
                          <span>打开</span>
                        </PressButton>
                        <PressButton
                          pressPose={actionTapPose}
                          type="button"
                          className="lg-glass-chip inline-flex h-[26px] flex-1 items-center justify-center gap-1 rounded-chip text-[11px] font-medium text-ink-2 transition-colors hover:text-ink"
                          title="定位所在文件夹"
                          onClick={() => void revealInExplorer(selectedItem)}
                        >
                          <Icon name="folder" size={12} />
                          <span>定位</span>
                        </PressButton>
                      </div>
                    </div>
                  </aside>
                )}
              </div>
            )}
            <PagedStrip
              page={filesPager.page}
              totalPages={filesPager.totalPages}
              totalItems={filteredFiles.length}
              onPageChange={filesPager.setPage}
              ariaLabel="桌面文件分页导航"
            />
          </div>
        )}
      </div>
    )
  }
)

export default DesktopFilesTab
