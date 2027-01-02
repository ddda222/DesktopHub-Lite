import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react'
import {
  useDirectionalStagger,
  useDirectionalTabDir
} from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { OverflowTooltip } from '@/components/OverflowTooltip'
import { RbGradualBlur } from '@/components/rb'
import { smartTruncateFilename } from '@/lib/smartTruncate'
import UiButton from '@/components/UiButton'
import type { IconName } from '@/components/icon-data'
import {
  QuietRow,
  QuietRowGlyph,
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
import type { ClipMenuItem } from '@/features/clipboard/premium/types'
import { detectPreviewCategory, formatFileSize } from '@/features/files/filePreviewFormat'
import { desktopFileToShelfItem, openDesktopQuickLook } from '@/features/files/shelf'
import {
  fileKindLabel,
  isHtmlDesktopFile,
  isInsideQuietList,
  restoreQuietListFocus,
  useFilePeek,
  useQuietPreviewMode,
  type DesktopFilesViewMode
} from '@/features/island/desktopFileUtils'
import { invokeHost } from '@/lib/desktop/desktop'
import { useEscapeLayer } from '@/lib/escapeLayers'
import type { GsapPose } from '@/lib/motionPresets'
import { matchTextQuery } from '@/lib/pinyinMatch'
import { useProgressiveRows } from '@/lib/useProgressiveRows'
import { useReducedMotion } from '@/store'
import '@/features/files/files.css'
import '../styles/island-subcomponents.css'

const DESKTOP_VIEW_ORDER = ['list', 'grid'] as const
/** 面板宽度低于此值时侧板改为覆盖式（窄宽模式） */
const SPLIT_PREVIEW_MIN_WIDTH = 440
/** 拖出起手阈值（px） */
const DRAG_OUT_THRESHOLD = 6
/** 行内动作钮、主动作、··· 不起拖 */
const NO_DRAG_SELECTOR = '.quiet-row-actions, .quiet-row-go, .clip-more-trigger, .df-item-actions'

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
  searchQuery?: string
  onSearchQueryChange?: (q: string) => void
  viewMode?: DesktopFilesViewMode
  onCountsChange?: (info: { total: number; filtered: number; loading: boolean }) => void
}

export interface DesktopFilesTabHandle {
  refresh: () => Promise<void>
}

function isFolder(item: DesktopFileItem): boolean {
  return item.isDir || item.previewKind === 'dir'
}

function iconForItem(item: DesktopFileItem): IconName {
  if (isFolder(item)) return 'folder'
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
  if (isFolder(item)) return 'DIR'
  return detectPreviewCategory(item.name, false).badge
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

function formatExactTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '未知时间'
  const d = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

interface DesktopFileRowMeta {
  item: DesktopFileItem
  folder: boolean
  htmlFile: boolean
  icon: IconName
  badge: string
  sizeText: string
  relTime: string
  exactTime: string
  shortGridName: string
}

interface DesktopFileListRowProps {
  meta: DesktopFileRowMeta
  index: number
  selected: boolean
  compact: boolean
  previewOpen: boolean
  onSelectItem: (item: DesktopFileItem) => void
  onActivateItem: (item: DesktopFileItem) => void
  onToggleRowPreview: (item: DesktopFileItem, isSelected: boolean) => void
  onOpenSystem: (item: DesktopFileItem) => void
  onRevealItem: (item: DesktopFileItem) => void
  onOpenBrowser: (item: DesktopFileItem) => void
  onOpenNewWindow: (item: DesktopFileItem) => void
}

const DesktopFileListRow = memo(function DesktopFileListRow({
  meta,
  index,
  selected,
  compact,
  previewOpen,
  onSelectItem,
  onActivateItem,
  onToggleRowPreview,
  onOpenSystem,
  onRevealItem,
  onOpenBrowser,
  onOpenNewWindow
}: DesktopFileListRowProps) {
  const { item, folder, htmlFile, icon, badge, sizeText, relTime, exactTime } = meta

  const menuItems = useMemo<ClipMenuItem[]>(() => {
    const items: ClipMenuItem[] = []
    if (!folder) {
      items.push({
        type: 'action',
        id: 'preview',
        label: previewOpen ? '收起预览' : '快速预览',
        icon: 'eye',
        onSelect: () => onToggleRowPreview(item, selected)
      })
      items.push({
        type: 'action',
        id: 'open',
        label: '用系统默认程序打开',
        icon: 'external',
        onSelect: () => onOpenSystem(item)
      })
    }
    items.push({
      type: 'action',
      id: 'reveal',
      label: '定位所在文件夹',
      icon: 'folder',
      onSelect: () => onRevealItem(item)
    })
    if (htmlFile) {
      items.push({
        type: 'action',
        id: 'browser',
        label: '用浏览器打开',
        icon: 'globe',
        onSelect: () => onOpenBrowser(item)
      })
    }
    if (!folder) {
      items.push({
        type: 'action',
        id: 'new-window',
        label: '在新窗口预览',
        icon: 'window-new',
        onSelect: () => onOpenNewWindow(item)
      })
    }
    return items
  }, [
    folder,
    htmlFile,
    item,
    selected,
    previewOpen,
    onToggleRowPreview,
    onOpenSystem,
    onRevealItem,
    onOpenBrowser,
    onOpenNewWindow
  ])

  const handleSelect = useCallback(() => onSelectItem(item), [onSelectItem, item])
  const handleActivate = useCallback(() => onActivateItem(item), [onActivateItem, item])
  const handleTogglePreview = useCallback(
    () => onToggleRowPreview(item, selected),
    [onToggleRowPreview, item, selected]
  )

  return (
    <QuietRow
      index={index}
      selected={selected}
      size="dense"
      compact={compact}
      stackedTrail={!compact}
      previewInMenu
      className={`df-item dhl-row-flat${folder ? ' is-dir' : ''}${htmlFile ? ' is-html' : ''}`}
      lead={<QuietRowGlyph icon={icon} />}
      main={
        <>
          <QuietRowTitle>{item.name}</QuietRowTitle>
          <QuietRowSub>
            {htmlFile ? <QuietRowSubEm>HTML</QuietRowSubEm> : badge}
            {' · '}
            {sizeText}
          </QuietRowSub>
        </>
      }
      meta={<span title={exactTime}>{relTime}</span>}
      primaryLabel={folder ? '打开' : '预览'}
      onSelect={handleSelect}
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewOpen={previewOpen}
      menuSlot={<ClipMoreMenu variant="row" ariaLabel={`更多操作：${item.name}`} items={menuItems} />}
      ariaLabel={item.isDir ? `文件夹 ${item.name}` : `文件 ${item.name}`}
      dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'df-row', 'data-path': item.path }}
    />
  )
})

interface DesktopFileGridCardProps {
  meta: DesktopFileRowMeta
  onBeginDrag: (event: PointerEvent, item: DesktopFileItem) => void
  onActivateItem: (item: DesktopFileItem) => void
  onKeyboardActivate: (item: DesktopFileItem) => void
  onOpenBrowser: (item: DesktopFileItem) => void
  onOpenPreview: (item: DesktopFileItem) => void
  onOpenSystem: (item: DesktopFileItem) => void
  onRevealItem: (item: DesktopFileItem) => void
}

const DesktopFileGridCard = memo(function DesktopFileGridCard({
  meta,
  onBeginDrag,
  onActivateItem,
  onKeyboardActivate,
  onOpenBrowser,
  onOpenPreview,
  onOpenSystem,
  onRevealItem
}: DesktopFileGridCardProps) {
  const { item, htmlFile, icon, sizeText, relTime, shortGridName } = meta
  return (
    <li
      data-fx-row="grid-cell"
      className={`df-item fp-card is-grid-card group relative flex h-[72px] cursor-pointer flex-col justify-between px-3 py-2 text-ink${item.isDir ? ' is-dir' : ''}${htmlFile ? ' is-html' : ''}`}
      tabIndex={0}
      role="button"
      aria-label={
        item.isDir
          ? `打开文件夹 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
          : `快速预览 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
      }
      onPointerDown={(e) => onBeginDrag(e.nativeEvent, item)}
      onDragStart={(e) => e.preventDefault()}
      onClick={() => onActivateItem(item)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onKeyboardActivate(item)
        }
      }}
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="fp-badge flex-none" aria-hidden="true">
          <Icon name={icon} size={15} />
        </span>
        <OverflowTooltip
          text={item.name}
          displayText={shortGridName}
          group="desktop-files-grid"
          className="df-item-name min-w-0 flex-1 truncate text-body font-medium text-ink"
        />
      </div>
      <div className="flex items-center justify-between gap-1.5">
        <span className="df-item-meta flex min-w-0 items-center gap-1 overflow-hidden whitespace-nowrap text-meta text-ink-3 tabular-nums">
          <span>{relTime}</span>
          <span aria-hidden="true">·</span>
          <span>{sizeText}</span>
        </span>
        <div className="df-item-actions fp-card-acts flex flex-none items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
          {htmlFile && (
            <UiButton
              variant="ghost"
              size="sm"
              iconOnly
              className="df-row-btn df-browser-btn"
              title="用默认浏览器打开"
              aria-label="用默认浏览器打开"
              onClick={() => onOpenBrowser(item)}
            >
              <Icon name="globe" size={12} />
            </UiButton>
          )}
          {!item.isDir && (
            <UiButton
              variant="ghost"
              size="sm"
              iconOnly
              className="df-row-btn"
              title="快速预览（与文件中转同源）"
              aria-label="快速预览文件"
              onClick={() => onOpenPreview(item)}
            >
              <Icon name="eye" size={12} />
            </UiButton>
          )}
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            className="df-row-btn"
            title={item.isDir ? '在资源管理器中打开文件夹' : '用系统默认程序打开'}
            aria-label={item.isDir ? '打开文件夹' : '用系统默认程序打开'}
            onClick={() => onOpenSystem(item)}
          >
            <Icon name="external" size={12} />
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            iconOnly
            className="df-row-btn"
            title="定位所在文件夹"
            aria-label="定位所在文件夹"
            onClick={() => onRevealItem(item)}
          >
            <Icon name="folder" size={12} />
          </UiButton>
        </div>
      </div>
    </li>
  )
})

/**
 * 桌面临时文件列表 Tab（纯 Tauri 桌面路径）：
 * - 浏览当前用户桌面目录的真实文件与文件夹，支持拼音首字母搜索、原生 OLE 拖出到外部软件、
 *   系统默认程序打开、资源管理器定位与同源 Quick Look 预览。
 * - 列表视图：安静列表行（单击选中、双击 / Enter / ↵ 打开）+ 岛内预览侧板（空格开合，侧板主按钮进 QuickLook）。
 */
const DesktopFilesTab = forwardRef<DesktopFilesTabHandle, DesktopFilesTabProps>(
  function DesktopFilesTab(
    {
      actionTapPose: _actionTapPose,
      reducedMotion = false,
      searchQuery = '',
      onSearchQueryChange,
      viewMode = 'list',
      onCountsChange
    },
    ref
  ) {
    const storeReduced = useReducedMotion()
    const effectiveReduced = Boolean(reducedMotion || storeReduced)
    const [files, setFiles] = useState<DesktopFileItem[]>([])
    const [loading, setLoading] = useState(false)
    const [loadError, setLoadError] = useState('')
    const [inlineNotice, setInlineNotice] = useState('')
    const [selectedPath, setSelectedPath] = useState<string | null>(null)
    const [previewOpen, setPreviewOpen] = useState(false)

    const rootRef = useRef<HTMLDivElement | null>(null)
    const dfBodyRef = useRef<HTMLDivElement | null>(null)
    const listRef = useRef<HTMLDivElement | null>(null)
    const gridRef = useRef<HTMLUListElement | null>(null)
    const viewDir = useDirectionalTabDir(viewMode, DESKTOP_VIEW_ORDER)
    const previewMode = useQuietPreviewMode(rootRef, SPLIT_PREVIEW_MIN_WIDTH)
    const listReqSeqRef = useRef(0)
    const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const dragItemPointerRef = useRef<{ item: DesktopFileItem; x: number; y: number } | undefined>(
      undefined
    )
    const itemDraggedRef = useRef(false)
    const itemDraggingOutRef = useRef(false)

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

    const filesWithMeta = useMemo<DesktopFileRowMeta[]>(
      () =>
        files.map((item) => ({
          item,
          folder: isFolder(item),
          htmlFile: isHtmlDesktopFile(item),
          icon: iconForItem(item),
          badge: badgeForItem(item),
          sizeText: formatFileSize(item.size, item.isDir),
          relTime: formatRelativeTime(item.modifiedMs) || '未知时间',
          exactTime: formatExactTime(item.modifiedMs),
          shortGridName: smartTruncateFilename(item.name, 18)
        })),
      [files]
    )

    const filteredMetas = useMemo(() => {
      const q = searchQuery.trim()
      if (!q) return filesWithMeta
      return filesWithMeta.filter((m) => matchTextQuery(m.item.name, q))
    }, [filesWithMeta, searchQuery])

    const filteredFiles = useMemo(() => filteredMetas.map((m) => m.item), [filteredMetas])
    const filteredFilesRef = useRef<DesktopFileItem[]>(filteredFiles)
    filteredFilesRef.current = filteredFiles

    useDirectionalStagger(dfBodyRef, {
      activeKey: viewMode,
      dir: viewDir,
      reducedMotion: effectiveReduced,
      animateOnMount: true,
      replayWhenReady: true
    })

    useEffect(() => {
      onCountsChange?.({
        total: files.length,
        filtered: filteredFiles.length,
        loading
      })
    }, [files.length, filteredFiles.length, loading, onCountsChange])

    const selectedIndex = useMemo(() => {
      const idx = filteredFiles.findIndex((f) => f.path === selectedPath)
      return idx >= 0 ? idx : 0
    }, [filteredFiles, selectedPath])
    const selectedItem = filteredFiles[selectedIndex] ?? null

    const listView = viewMode === 'list'
    const panelOpen = listView && previewOpen && selectedItem !== null
    const panelOpenRef = useRef(panelOpen)
    panelOpenRef.current = panelOpen

    // 列表与网格均启用分批挂载：首屏 24 项完整覆盖常规夹具，120 项高压下消除全量挂载与样式重算
    const listProgressiveLimit = useProgressiveRows(listRef, {
      count: listView ? filteredMetas.length : 0,
      activeIndex: listView ? selectedIndex : 0,
      resetKey: `df-list:${searchQuery}`
    })
    const visibleListMetas = useMemo(
      () => (listView ? filteredMetas.slice(0, listProgressiveLimit) : []),
      [listView, filteredMetas, listProgressiveLimit]
    )
    const gridProgressiveLimit = useProgressiveRows(gridRef, {
      count: !listView ? filteredMetas.length : 0,
      activeIndex: 0,
      resetKey: `df-grid:${searchQuery}`
    })
    const visibleGridMetas = useMemo(
      () => (!listView ? filteredMetas.slice(0, gridProgressiveLimit) : []),
      [listView, filteredMetas, gridProgressiveLimit]
    )

    // 列表为空或切到网格时收起侧板
    useEffect(() => {
      if (previewOpen && (!listView || !selectedItem)) setPreviewOpen(false)
    }, [previewOpen, listView, selectedItem])

    /** 收起侧板；焦点若因侧板 inert / 卸载掉到 body，交还列表容器（键盘、Esc 继续可用） */
    const closePreview = useCallback(() => {
      setPreviewOpen(false)
      restoreQuietListFocus(listRef, rootRef)
    }, [])

    // 侧板打开或存在搜索词：焦点不在列表时 Esc 也先收侧板 / 清搜索（岛级 Esc 前的局部层）
    useEscapeLayer(panelOpen || Boolean(searchQuery && onSearchQueryChange), () => {
      if (panelOpen) closePreview()
      else if (searchQuery) onSearchQueryChange?.('')
    })

    const peekItem = useMemo(
      () => (selectedItem && !isFolder(selectedItem) ? desktopFileToShelfItem(selectedItem) : null),
      [selectedItem]
    )
    const peek = useFilePeek(
      peekItem,
      panelOpen,
      selectedItem ? `${selectedItem.modifiedMs}:${selectedItem.size}` : ''
    )

    const dragListenersCleanupRef = useRef<(() => void) | null>(null)

    const releaseItemDrag = useCallback(() => {
      dragItemPointerRef.current = undefined
      dragListenersCleanupRef.current?.()
      dragListenersCleanupRef.current = null
    }, [])

    const moveItemDrag = useCallback(
      async (event: PointerEvent) => {
        const drag = dragItemPointerRef.current
        if (!drag || !(event.buttons & 1)) {
          releaseItemDrag()
          return
        }
        if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_OUT_THRESHOLD) return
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

    // 仅在按下文件行起拖时按需挂 window pointer 监听，避免日常滚动/悬停常驻全局监听
    const beginItemDrag = useCallback(
      (event: PointerEvent, item: DesktopFileItem): void => {
        itemDraggedRef.current = false
        if (event.button !== 0 || itemDraggingOutRef.current) return
        const target = event.target instanceof HTMLElement ? event.target : null
        if (target?.closest(NO_DRAG_SELECTOR)) return
        releaseItemDrag()
        dragItemPointerRef.current = { item, x: event.clientX, y: event.clientY }
        const handleMove = (e: PointerEvent) => void moveItemDrag(e)
        window.addEventListener('pointermove', handleMove)
        window.addEventListener('pointerup', releaseItemDrag)
        window.addEventListener('pointercancel', releaseItemDrag)
        dragListenersCleanupRef.current = () => {
          window.removeEventListener('pointermove', handleMove)
          window.removeEventListener('pointerup', releaseItemDrag)
          window.removeEventListener('pointercancel', releaseItemDrag)
        }
      },
      [moveItemDrag, releaseItemDrag]
    )

    /** 列表容器上委托 pointerdown：命中哪一行就从哪一行起拖 */
    function onListPointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
      const target = event.target instanceof HTMLElement ? event.target : null
      const row = target?.closest<HTMLElement>('[data-quiet-row][data-index]')
      if (!row) return
      const item = filteredFiles[Number(row.dataset.index)]
      if (item) beginItemDrag(event.nativeEvent, item)
    }

    const openWithSystem = useCallback(
      async (item: DesktopFileItem): Promise<void> => {
        try {
          await invokeHost('open_desktop_file', { path: item.path })
        } catch (err) {
          showInlineNotice(err instanceof Error ? err.message : String(err))
        }
      },
      [showInlineNotice]
    )

    const openPreview = useCallback(
      async (item: DesktopFileItem, newWindow = false): Promise<void> => {
        if (isFolder(item)) {
          await openWithSystem(item)
          return
        }
        try {
          await openDesktopQuickLook(item, filteredFilesRef.current, { newWindow })
        } catch (err) {
          showInlineNotice(err instanceof Error ? err.message : String(err))
        }
      },
      [openWithSystem, showInlineNotice]
    )

    const openHtmlInBrowser = useCallback(
      async (item: DesktopFileItem): Promise<void> => {
        if (!isHtmlDesktopFile(item)) return
        try {
          await invokeHost('open_desktop_html_in_browser', { path: item.path })
        } catch (err) {
          showInlineNotice(err instanceof Error ? err.message : String(err))
        }
      },
      [showInlineNotice]
    )

    const revealInExplorer = useCallback(
      async (item: DesktopFileItem): Promise<void> => {
        try {
          await invokeHost('reveal_desktop_file', { path: item.path })
        } catch (err) {
          showInlineNotice(err instanceof Error ? err.message : String(err))
        }
      },
      [showInlineNotice]
    )

    const onItemClick = useCallback(
      (item: DesktopFileItem): void => {
        if (itemDraggedRef.current) {
          itemDraggedRef.current = false
          return
        }
        if (isFolder(item)) {
          void openWithSystem(item)
          return
        }
        void openPreview(item)
      },
      [openWithSystem, openPreview]
    )

    const onKeyboardActivate = useCallback(
      (item: DesktopFileItem): void => {
        itemDraggedRef.current = false
        onItemClick(item)
      },
      [onItemClick]
    )

    const selectItem = useCallback((item: DesktopFileItem): void => {
      if (itemDraggedRef.current) {
        itemDraggedRef.current = false
        return
      }
      setSelectedPath(item.path)
    }, [])

    const handleToggleRowPreview = useCallback(
      (item: DesktopFileItem, rowSelected: boolean) => {
        setSelectedPath(item.path)
        if (panelOpenRef.current && rowSelected) closePreview()
        else setPreviewOpen(true)
      },
      [closePreview]
    )

    const handleOpenSystemRow = useCallback((item: DesktopFileItem) => void openWithSystem(item), [openWithSystem])
    const handleRevealRow = useCallback((item: DesktopFileItem) => void revealInExplorer(item), [revealInExplorer])
    const handleOpenBrowserRow = useCallback((item: DesktopFileItem) => void openHtmlInBrowser(item), [openHtmlInBrowser])
    const handleOpenPreviewRow = useCallback((item: DesktopFileItem) => void openPreview(item), [openPreview])
    const handleOpenNewWindowRow = useCallback((item: DesktopFileItem) => void openPreview(item, true), [openPreview])

    function scrollRowIntoView(index: number): void {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-quiet-row][data-index="${index}"]`)
      row?.scrollIntoView({ block: 'nearest' })
    }

    const listNav = useQuietListNav({
      count: filteredFiles.length,
      index: selectedIndex,
      setIndex: (next) => {
        const item = filteredFiles[next]
        if (item) setSelectedPath(item.path)
      },
      onActivate: (index) => {
        const item = filteredFiles[index]
        if (!item) return
        itemDraggedRef.current = false
        onItemClick(item)
      },
      previewOpen: panelOpen,
      setPreviewOpen: (open) => (open ? setPreviewOpen(true) : closePreview()),
      listRef,
      query: searchQuery,
      onIndexChangeByKey: scrollRowIntoView,
      onEscape: () => {
        if (!searchQuery || !onSearchQueryChange) return false
        onSearchQueryChange('')
        return true
      },
      disabled: !listView
    })

    function onKeydown(event: ReactKeyboardEvent<HTMLDivElement>): void {
      if (event.nativeEvent.isComposing) return
      // 只接管列表内（列表容器、行、行内按钮）的按键；侧板与其它按钮上的方向键 / 空格留给它们自己。Esc 例外：先收侧板。
      const inList = isInsideQuietList(event.target, listRef.current)
      if (listView && (inList || (event.key === 'Escape' && panelOpen)) && listNav.handleKeyDown(event)) {
        if (event.key === 'Escape') event.stopPropagation()
        // 行内按钮上切行：旧行动作簇会隐藏，焦点先交还列表
        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && event.target !== listRef.current) {
          listRef.current?.focus({ preventScroll: true })
        }
        return
      }
      if (event.key === 'Escape' && searchQuery) {
        event.preventDefault()
        event.stopPropagation()
        onSearchQueryChange?.('')
      }
    }

    useEffect(() => {
      void loadDesktopFiles()
      return () => {
        releaseItemDrag()
        clearTimeout(noticeTimerRef.current)
      }
    }, [releaseItemDrag, loadDesktopFiles])

    const compactRows = previewMode === 'split' && panelOpen

    const renderPreview = (item: DesktopFileItem) => {
      const folder = isFolder(item)
      const htmlFile = isHtmlDesktopFile(item)
      return (
        <QuietPreviewSheet
          mode={previewMode}
          title={fileKindLabel(item.name, folder)}
          contentKey={item.path}
          onClose={closePreview}
          footMeta={<span title={formatExactTime(item.modifiedMs)}>{formatRelativeTime(item.modifiedMs) || '未知时间'}</span>}
          status={inlineNotice || null}
          primary={
            folder
              ? { label: '打开文件夹', icon: 'folder', onClick: () => void openWithSystem(item) }
              : { label: '完整预览', icon: 'eye', onClick: () => void openPreview(item) }
          }
          dataAttrs={{ 'data-dhl-part': 'df-preview' }}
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
              <span className="fp-peek-glyph" aria-hidden="true">
                <Icon name={iconForItem(item)} size={22} />
              </span>
            </div>
          )}
          <p className="fp-peek-name" title={item.name}>
            {item.name}
          </p>
          <QuietPillRow>
            {htmlFile ? (
              <QuietPill icon="globe" onClick={() => void openHtmlInBrowser(item)}>
                浏览器
              </QuietPill>
            ) : null}
            {folder ? null : (
              <QuietPill icon="external" onClick={() => void openWithSystem(item)}>
                打开
              </QuietPill>
            )}
            <QuietPill icon="folder" onClick={() => void revealInExplorer(item)}>
              定位
            </QuietPill>
          </QuietPillRow>
          <QuietFields>
            <QuietField label="大小" value={formatFileSize(item.size, item.isDir)} variant="num" />
            <QuietField label="修改" value={formatExactTime(item.modifiedMs)} variant="num" />
            <QuietField
              label="位置"
              value={<span title={item.path}>{`~/Desktop/${item.name}`}</span>}
              variant="dim"
            />
          </QuietFields>
        </QuietPreviewSheet>
      )
    }

    return (
      <div
        ref={rootRef}
        className="desktop-files flex min-h-0 flex-1 flex-col gap-1 text-ink"
        data-island-keep-open={panelOpen ? 'true' : undefined}
        onKeyDown={onKeydown}
      >
        {inlineNotice && !panelOpen && (
          <div className="df-inline-notice" role="status">
            <Icon name="info" size={12} />
            <span className="min-w-0 truncate">{inlineNotice}</span>
          </div>
        )}

        {loading && !files.length ? (
          <QuietEmptyState
            compact
            art={null}
            title="正在读取桌面文件…"
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'df-empty' }}
          />
        ) : loadError ? (
          <QuietEmptyState
            art={null}
            title="读取桌面文件失败"
            description={loadError}
            action={{ label: '重新加载', icon: 'refresh', onClick: () => void loadDesktopFiles() }}
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'df-empty', 'data-state': 'error' }}
          />
        ) : !filteredFiles.length ? (
          <QuietEmptyState
            art={searchQuery ? null : undefined}
            title={searchQuery ? '未找到匹配的桌面文件' : '桌面暂无临时文件'}
            action={
              searchQuery && onSearchQueryChange
                ? { label: '清空搜索', icon: 'close', onClick: () => onSearchQueryChange('') }
                : undefined
            }
            dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'df-empty' }}
          />
        ) : (
          <div
            ref={dfBodyRef}
            className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
          >
            {viewMode === 'grid' ? (
              <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                <ul
                  ref={gridRef}
                  className="df-list is-grid scroll-y dhl-overlay-scroll-hide overscroll-contain m-0 grid min-h-0 flex-1 list-none grid-cols-2 content-start gap-2 overflow-y-auto overflow-x-hidden p-1 pr-3.5"
                  aria-label="桌面临时文件网格"
                >
                  {visibleGridMetas.map((meta) => (
                    <DesktopFileGridCard
                      key={meta.item.path}
                      meta={meta}
                      onBeginDrag={beginItemDrag}
                      onActivateItem={onItemClick}
                      onKeyboardActivate={onKeyboardActivate}
                      onOpenBrowser={handleOpenBrowserRow}
                      onOpenPreview={handleOpenPreviewRow}
                      onOpenSystem={handleOpenSystemRow}
                      onRevealItem={handleRevealRow}
                    />
                  ))}
                </ul>
                <OverlayScrollbarRail scrollRef={gridRef} />
                <RbGradualBlur scrollRef={gridRef} />
              </div>
            ) : (
              <QuietPreviewLayout
                mode={previewMode}
                open={panelOpen}
                reducedMotion={effectiveReduced}
                className="df-pv-layout"
                dataAttrs={{ 'data-dhl-part': 'df-preview-layout' }}
                list={
                  <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
                    <div
                      ref={listRef}
                      className="df-list fp-list quiet-list scroll-y dhl-overlay-scroll-hide overscroll-contain min-h-0 flex-1 overflow-y-auto overflow-x-hidden"
                      role="listbox"
                      aria-label="桌面临时文件列表"
                      tabIndex={0}
                      data-quiet-focus-root=""
                      onPointerDown={onListPointerDown}
                      onDragStart={(e) => e.preventDefault()}
                    >
                      {visibleListMetas.map((meta, index) => {
                        const isSelected = index === selectedIndex
                        return (
                          <DesktopFileListRow
                            key={meta.item.path}
                            meta={meta}
                            index={index}
                            selected={isSelected}
                            compact={compactRows}
                            previewOpen={panelOpen && isSelected}
                            onSelectItem={selectItem}
                            onActivateItem={onItemClick}
                            onToggleRowPreview={handleToggleRowPreview}
                            onOpenSystem={handleOpenSystemRow}
                            onRevealItem={handleRevealRow}
                            onOpenBrowser={handleOpenBrowserRow}
                            onOpenNewWindow={handleOpenNewWindowRow}
                          />
                        )
                      })}
                    </div>
                    <OverlayScrollbarRail scrollRef={listRef} />
                    <RbGradualBlur scrollRef={listRef} />
                  </div>
                }
                preview={panelOpen && selectedItem ? renderPreview(selectedItem) : null}
              />
            )}
          </div>
        )}
      </div>
    )
  }
)

export default DesktopFilesTab
