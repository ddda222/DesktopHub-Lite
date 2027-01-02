/**
 * Win+V 独立剪贴板副窗业务视图（安静列表 + 覆盖式预览）：
 * - 与灵动岛剪贴板共享同一份后端数据与事件通道（clipboard-changed / snippets-changed）；
 * - 顶栏一行：搜索 + 「历史 / 短语」SlidingTabs + ···（类型筛选 / 固定窗口 / 关闭）；
 * - 列表行复用 premium 共享组件，选中项始终可见；空格开合覆盖式预览，Esc 先收预览再关窗。
 */
import {
  memo,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject
} from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useDirectionalStagger } from '@/components/DirectionalPane'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import SlidingTabs from '@/components/SlidingTabs'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import { RbGradualBlur } from '@/components/rb'
import { runClipThumbnailBatch } from './thumbnailBatch'
import { isSafeHttpUrl } from './clipSmartDetect'
import { AccountRow, ClipHistoryRow, ClipSectionLabel, SnippetRow } from './premium/ClipRows'
import { QuietListSkeleton } from '@/components/quiet/QuietListSkeleton'
import { QuietRowButton } from '@/components/quiet/QuietRow'
import '@/components/quiet/quiet-calm.css'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import { ClipPreviewLayout, ClipPreviewPanel } from './premium/ClipPreview'
import { ClipEmptyState } from './premium/ClipEmptyState'
import { ClipMoreMenu } from './premium/ClipMoreMenu'
import {
  buildClipView,
  CALM_CLIP_ROW_HEIGHTS,
  extractAccountUrl,
  getClipSearchText,
  isCredentialLike,
  type ClipLike,
  type ClipView
} from './premium/clipModel'
import { CLIP_VIRTUAL_THRESHOLD, useClipVirtualWindow } from './useClipVirtualWindow'
import type { ClipMenuItem, ClipPreviewActions, PreviewSubject } from './premium/types'
import {
  normalizeSoundPreferences,
  playSoundForEvent,
  type SoundPreferences
} from '@/lib/cueSounds'
import {
  copyClipboardPopupItem,
  hideClipboardPopup,
  invokeHost,
  listenHost,
  onClipboardPopupOpened,
  onUiState,
  openImagePreview,
  pasteClipboardPopupItem,
  readUiState,
  setClipboardPopupPinned
} from '@/lib/desktop/desktop'
import type { ClipboardRecord, SnippetItem, SnippetPayload } from '@/lib/desktop/types'
import { syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { normalizeThemeMode } from '@/lib/themes'
import { useElasticDelete } from '@/lib/useElasticDelete'
import { useHubStore } from '@/store'
import './clipboard-popup.css'

type PopupTab = 'history' | 'snippets'
type HistoryFilter = 'all' | 'text' | 'image'

const TAB_ORDER: readonly PopupTab[] = ['history', 'snippets']
const TAB_LABELS: Record<PopupTab, string> = {
  history: '历史',
  snippets: '短语'
}
const FILTER_OPTIONS: Array<{ value: HistoryFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'text', label: '文本' },
  { value: 'image', label: '图片' }
]
const PRIMARY_LABEL = '粘贴'
const COPIED_FLASH_MS = 1200
const EMPTY_POPUP_MENU_ITEMS: ClipMenuItem[] = []

interface ThumbInfo {
  url?: string
  missing?: boolean
}

type PopupRow =
  | {
      rowKey: string
      entryKind: 'clip'
      id: string
      clip: ClipboardRecord
      like: ClipLike
      view: ClipView
    }
  | {
      rowKey: string
      entryKind: 'snippet'
      id: string
      snippet: SnippetItem
      isAccount: boolean
      url: string | null
    }

/**
 * ClipboardRecord + 缩略图 → ClipLike，按记录对象缓存：同一条记录且缩略图未变时返回同一对象，
 * 让 buildClipView 的 WeakMap 缓存持续命中。loadData 每次换新记录对象，缓存随之自然失效。
 */
const clipLikeCache = new WeakMap<ClipboardRecord, { thumb: ThumbInfo | undefined; like: ClipLike }>()

function toClipLike(clip: ClipboardRecord, thumb: ThumbInfo | undefined): ClipLike {
  const hit = clipLikeCache.get(clip)
  if (hit && hit.thumb === thumb) return hit.like
  const like: ClipLike = {
    id: clip.id,
    kind: clip.kind === 'image' ? 'image' : 'text',
    text: clip.text,
    imageUrl: thumb?.url,
    imageMissing: thumb?.missing,
    width: clip.width,
    height: clip.height,
    copiedAt: clip.copiedAt,
    favorite: clip.favorite,
    group: clip.group,
    note: clip.note
  }
  clipLikeCache.set(clip, { thumb, like })
  return like
}

interface MemoPopupRowProps {
  row: PopupRow
  /** 图片条目的异步缩略图信息（与 360 条列表数组解耦，加载缩略图时仅对应图片行更新） */
  thumb?: ThumbInfo
  index: number
  selected: boolean
  previewOpen: boolean
  deleting: boolean
  justCopied: boolean
  ocrBusy: boolean
  copiedField: 'account' | 'password' | null
  menuOpen: boolean
  menuAnchor: { x: number; y: number } | null
  now: number
  onRowRef: (idx: number, el: HTMLDivElement | null) => void
  onActivateRow: (idx: number, row: PopupRow) => void
  onTogglePreview: (idx: number) => void
  onContextMenu: (event: ReactMouseEvent<HTMLElement>, idx: number, rowKey: string) => void
  getRowMenuItems: (row: PopupRow) => ClipMenuItem[]
  onRowMenuOpenChange: (idx: number, rowKey: string, open: boolean) => void
  onCopyOtp: (code: string) => void
  onOpenUrl: (url: string) => void
  onRevealPath: (targetPath: string) => void
  onOcrImage: (id: string) => void
  onPinImage: (id: string) => void
  onPreviewImage: (id: string) => void
  onCopyAccountField: (id: string, field: 'account' | 'password') => void
}

const MemoPopupRow = memo(function MemoPopupRow({
  row,
  thumb,
  index,
  selected,
  previewOpen,
  deleting,
  justCopied,
  ocrBusy,
  copiedField,
  menuOpen,
  menuAnchor,
  now,
  onRowRef,
  onActivateRow,
  onTogglePreview,
  onContextMenu,
  getRowMenuItems,
  onRowMenuOpenChange,
  onCopyOtp,
  onOpenUrl,
  onRevealPath,
  onOcrImage,
  onPinImage,
  onPreviewImage,
  onCopyAccountField
}: MemoPopupRowProps) {
  const className = `clip-popup-row${deleting ? ' dhl-row-deleting' : ''}`
  const handleMenuOpenChange = useCallback(
    (open: boolean) => onRowMenuOpenChange(index, row.rowKey, open),
    [onRowMenuOpenChange, index, row.rowKey]
  )
  const menuSlot = useMemo(
    () => (
      <ClipMoreMenu
        variant="row"
        ariaLabel="更多操作"
        items={menuOpen ? getRowMenuItems(row) : EMPTY_POPUP_MENU_ITEMS}
        open={menuOpen}
        anchorPoint={menuOpen ? menuAnchor : null}
        onOpenChange={handleMenuOpenChange}
      />
    ),
    [getRowMenuItems, handleMenuOpenChange, menuAnchor, menuOpen, row]
  )
  const handleRef = useCallback(
    (el: HTMLDivElement | null) => onRowRef(index, el),
    [onRowRef, index]
  )
  const handleActivate = useCallback(
    () => onActivateRow(index, row),
    [onActivateRow, index, row]
  )
  const handleTogglePreview = useCallback(
    () => onTogglePreview(index),
    [onTogglePreview, index]
  )
  const handleContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>) => onContextMenu(event, index, row.rowKey),
    [onContextMenu, index, row.rowKey]
  )
  const handleOpenImage = useCallback(() => onPreviewImage(row.id), [onPreviewImage, row.id])
  const handleCopyAccount = useCallback(
    () => onCopyAccountField(row.id, 'account'),
    [onCopyAccountField, row.id]
  )
  const handleCopyPassword = useCallback(
    () => onCopyAccountField(row.id, 'password'),
    [onCopyAccountField, row.id]
  )
  const common = {
    index,
    selected,
    previewOpen,
    primaryLabel: PRIMARY_LABEL,
    className,
    rowRef: handleRef,
    onActivate: handleActivate,
    onTogglePreview: handleTogglePreview,
    previewInMenu: true,
    onContextMenu: handleContextMenu,
    menuSlot,
    justCopied
  }

  const pasteAction = (
    <QuietRowButton
      className="calm-primary"
      aria-label="粘贴这一条"
      onClick={(e) => {
        e.stopPropagation()
        handleActivate()
      }}
    >
      {PRIMARY_LABEL}
    </QuietRowButton>
  )

  if (row.entryKind === 'clip') {
    const view =
      row.clip.kind === 'image' && thumb !== undefined
        ? buildClipView(toClipLike(row.clip, thumb))
        : row.view
    let quickActions: ReactNode = pasteAction
    if (view.kind === 'otp') {
      const otpCode = view.code
      quickActions = (
        <QuietRowButton
          className="calm-primary"
          title={`复制验证码 ${otpCode}`}
          aria-label={`复制验证码 ${otpCode}`}
          onClick={(e) => {
            e.stopPropagation()
            onCopyOtp(otpCode)
          }}
        >
          复制码
        </QuietRowButton>
      )
    } else if (view.kind === 'link') {
      const targetUrl = view.url
      quickActions = (
        <QuietRowButton
          className="calm-primary"
          title="在浏览器打开链接"
          aria-label="在浏览器打开链接"
          onClick={(e) => {
            e.stopPropagation()
            onOpenUrl(targetUrl)
          }}
        >
          打开
        </QuietRowButton>
      )
    } else if (view.kind === 'path') {
      const targetPath = view.fullPath
      quickActions = (
        <QuietRowButton
          className="calm-primary"
          title="在资源管理器定位"
          aria-label="在资源管理器定位路径"
          onClick={(e) => {
            e.stopPropagation()
            onRevealPath(targetPath)
          }}
        >
          定位
        </QuietRowButton>
      )
    } else if (view.kind === 'image') {
      const missing = view.missing
      quickActions = (
        <>
          <QuietRowButton
            disabled={missing || ocrBusy}
            title="识别文字并复制"
            aria-label="识别图片文字并复制"
            onClick={(e) => {
              e.stopPropagation()
              onOcrImage(row.id)
            }}
          >
            {ocrBusy ? '识别中…' : 'OCR'}
          </QuietRowButton>
          <QuietRowButton
            disabled={missing}
            className="calm-primary"
            title="贴图到桌面最前"
            aria-label="贴图到桌面最前"
            onClick={(e) => {
              e.stopPropagation()
              onPinImage(row.id)
            }}
          >
            贴图
          </QuietRowButton>
          <QuietRowButton
            icon="image"
            iconOnly
            className="clip-popup-thumb-btn"
            disabled={missing}
            title="大图预览"
            aria-label="打开图片预览窗口"
            onClick={(e) => {
              e.stopPropagation()
              onPreviewImage(row.id)
            }}
          />
        </>
      )
    }
    return (
      <ClipHistoryRow
        {...common}
        clipId={row.id}
        view={view}
        copiedAt={row.clip.copiedAt}
        favorite={Boolean(row.clip.favorite)}
        now={now}
        stackedTrail
        quickActions={quickActions}
        onOpenImage={handleOpenImage}
      />
    )
  }

  if (row.isAccount) {
    return (
      <AccountRow
        {...common}
        snippet={row.snippet}
        url={row.url}
        copiedField={copiedField}
        onCopyAccount={handleCopyAccount}
        onCopyPassword={handleCopyPassword}
      />
    )
  }

  return <SnippetRow {...common} stackedTrail quickActions={pasteAction} snippet={row.snippet} />
})

interface MemoPopupListBodyProps {
  loading: boolean
  tab: PopupTab
  query: string
  historyFilter: HistoryFilter
  snippetsCount: number
  rows: readonly PopupRow[]
  thumbs: Readonly<Record<string, ThumbInfo>>
  activeIndex: number
  previewShown: boolean
  /** 滚动容器与筛选签名：长列表虚拟窗口用 */
  scrollRef: RefObject<HTMLDivElement | null>
  scopeKey: string
  viewportCheckRef: MutableRefObject<((index: number) => boolean) | null>
  deletingIds: ReadonlySet<string>
  copiedRowKey: string | null
  ocrBusyId: string | null
  copiedField: { id: string; field: 'account' | 'password' } | null
  rowMenu: { key: string; point: { x: number; y: number } | null } | null
  now: number
  onClearSearchAndFilter: () => void
  onGoSnippets: () => void
  onRowRef: (idx: number, el: HTMLDivElement | null) => void
  onActivateRow: (idx: number, row: PopupRow) => void
  onTogglePreview: (idx: number) => void
  onContextMenu: (event: ReactMouseEvent<HTMLElement>, idx: number, rowKey: string) => void
  getRowMenuItems: (row: PopupRow) => ClipMenuItem[]
  onRowMenuOpenChange: (idx: number, rowKey: string, open: boolean) => void
  onCopyOtp: (code: string) => void
  onOpenUrl: (url: string) => void
  onRevealPath: (targetPath: string) => void
  onOcrImage: (id: string) => void
  onPinImage: (id: string) => void
  onPreviewImage: (id: string) => void
  onCopyAccountField: (id: string, field: 'account' | 'password') => void
}

const MemoPopupListBody = memo(function MemoPopupListBody({
  loading,
  tab,
  query,
  historyFilter,
  snippetsCount,
  rows,
  thumbs,
  activeIndex,
  previewShown,
  scrollRef,
  scopeKey,
  viewportCheckRef,
  deletingIds,
  copiedRowKey,
  ocrBusyId,
  copiedField,
  rowMenu,
  now,
  onClearSearchAndFilter,
  onGoSnippets,
  onRowRef,
  onActivateRow,
  onTogglePreview,
  onContextMenu,
  getRowMenuItems,
  onRowMenuOpenChange,
  onCopyOtp,
  onOpenUrl,
  onRevealPath,
  onOcrImage,
  onPinImage,
  onPreviewImage,
  onCopyAccountField
}: MemoPopupListBodyProps) {
  const getRowHeight = useCallback(
    (idx: number) => {
      const row = rows[idx]
      if (!row || row.entryKind !== 'clip') return 48
      return CALM_CLIP_ROW_HEIGHTS[row.view.kind]
    },
    [rows]
  )
  const { startIndex, endIndex, topSpacerPx, bottomSpacerPx } = useClipVirtualWindow(scrollRef, {
    count: tab === 'history' ? rows.length : 0,
    activeIndex,
    resetKey: scopeKey,
    getRowHeight,
    viewportCheckRef
  })
  if (loading) {
    return (
      <QuietListSkeleton label="正在读取剪贴板记录" rows={6} />
    )
  }
  if (rows.length === 0) {
    const searching = query.trim().length > 0
    if (tab === 'history') {
      return searching || historyFilter !== 'all' ? (
        <ClipEmptyState variant="search" onClearSearch={onClearSearchAndFilter} compact />
      ) : (
        <ClipEmptyState variant="history" onGoSnippets={onGoSnippets} compact />
      )
    }
    return snippetsCount === 0 ? (
      <ClipEmptyState variant="snippets" compact />
    ) : (
      <ClipEmptyState variant="search" onClearSearch={onClearSearchAndFilter} compact />
    )
  }

  const renderItem = (row: PopupRow, idx: number) => {
    const selected = idx === activeIndex
    const menuOpen = rowMenu?.key === row.rowKey
    return (
      <MemoPopupRow
        key={row.rowKey}
        row={row}
        thumb={row.entryKind === 'clip' && row.clip.kind === 'image' ? thumbs[row.id] : undefined}
        index={idx}
        selected={selected}
        previewOpen={previewShown && selected}
        deleting={deletingIds.has(row.rowKey)}
        justCopied={copiedRowKey === row.rowKey}
        ocrBusy={ocrBusyId === row.id}
        copiedField={copiedField?.id === row.id ? copiedField.field : null}
        menuOpen={menuOpen}
        menuAnchor={menuOpen ? rowMenu.point : null}
        now={now}
        onRowRef={onRowRef}
        onActivateRow={onActivateRow}
        onTogglePreview={onTogglePreview}
        onContextMenu={onContextMenu}
        getRowMenuItems={getRowMenuItems}
        onRowMenuOpenChange={onRowMenuOpenChange}
        onCopyOtp={onCopyOtp}
        onOpenUrl={onOpenUrl}
        onRevealPath={onRevealPath}
        onOcrImage={onOcrImage}
        onPinImage={onPinImage}
        onPreviewImage={onPreviewImage}
        onCopyAccountField={onCopyAccountField}
      />
    )
  }

  if (tab === 'history') {
    return (
      <>
        {topSpacerPx > 0 ? (
          <div className="clip-virtual-spacer" aria-hidden="true" style={{ height: `${topSpacerPx}px` }} />
        ) : null}
        {rows.slice(startIndex, endIndex).map((row, offset) => renderItem(row, startIndex + offset))}
        {bottomSpacerPx > 0 ? (
          <div className="clip-virtual-spacer" aria-hidden="true" style={{ height: `${bottomSpacerPx}px` }} />
        ) : null}
      </>
    )
  }

  const nodes: ReactNode[] = []
  let section: 'phrase' | 'account' | null = null
  rows.forEach((row, idx) => {
    const kind = row.entryKind === 'snippet' && row.isAccount ? 'account' : 'phrase'
    if (kind !== section) {
      section = kind
      // 仅在账号分组首行显示小标题，短语页签下不再重复显示「短语」
      if (kind === 'account') {
        nodes.push(
          <ClipSectionLabel key={`section:${kind}`}>账号</ClipSectionLabel>
        )
      }
    }
    nodes.push(renderItem(row, idx))
  })
  return <>{nodes}</>
})


export function ClipboardPopupView() {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const [clips, setClips] = useState<ClipboardRecord[]>([])
  const [snippets, setSnippets] = useState<SnippetItem[]>([])
  const [thumbs, setThumbs] = useState<Record<string, ThumbInfo>>({})
  const [tab, setTab] = useState<PopupTab>('history')
  const [historyFilter, setHistoryFilter] = useState<HistoryFilter>('all')
  const [tabDir, setTabDir] = useState<1 | -1>(1)
  const [openSeq, setOpenSeq] = useState(0)
  const [query, setQuery] = useState('')
  const [committedQuery, setCommittedQuery] = useState('')
  useEffect(() => {
    if (query === committedQuery) return undefined
    if (clips.length <= CLIP_VIRTUAL_THRESHOLD) {
      startTransition(() => setCommittedQuery(query))
      return undefined
    }
    const timer = window.setTimeout(() => {
      startTransition(() => setCommittedQuery(query))
    }, 65)
    return () => window.clearTimeout(timer)
  }, [query, committedQuery, clips.length])
  const deferredQuery = useDeferredValue(committedQuery)
  const popupViewportCheckRef = useRef<((index: number) => boolean) | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const activeIndexRef = useRef(activeIndex)
  activeIndexRef.current = activeIndex
  const [previewOpen, setPreviewOpen] = useState(false)
  const previewOpenRef = useRef(previewOpen)
  previewOpenRef.current = previewOpen
  const [rowMenu, setRowMenu] = useState<{ key: string; point: { x: number; y: number } | null } | null>(null)
  const [pinned, setPinned] = useState(false)
  const [loading, setLoading] = useState(true)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [ocrBusyId, setOcrBusyId] = useState<string | null>(null)
  const ocrBusyIdRef = useRef(ocrBusyId)
  ocrBusyIdRef.current = ocrBusyId
  const [copiedRowKey, setCopiedRowKey] = useState<string | null>(null)
  const [copiedField, setCopiedField] = useState<{ id: string; field: 'account' | 'password' } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const statusTimerRef = useRef<number | null>(null)
  const copiedTimerRef = useRef<number | null>(null)
  const fieldTimerRef = useRef<number | null>(null)
  /** 键盘导航中：选中行加键盘焦点环（原型 .kbd），指针按下即退出 */
  const [kbdNav, setKbdNav] = useState(false)
  const tabRef = useRef<PopupTab>(tab)
  tabRef.current = tab

  const searchRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)
  const loadingThumbsRef = useRef<Set<string>>(new Set())
  const rowRefs = useRef<Array<HTMLDivElement | null>>([])
  const loadSeqRef = useRef(0)

  const loadData = useCallback(async () => {
    // clipboard-changed 与打开事件可能并发触发读取；只采纳最后一次请求的结果，避免旧数据回写覆盖
    const seq = ++loadSeqRef.current
    try {
      const [clipRows, snippetPayload] = await Promise.all([
        invokeHost<ClipboardRecord[]>('list_clipboard_entries'),
        invokeHost<SnippetPayload>('list_snippets')
      ])
      if (seq !== loadSeqRef.current) return
      setClips(Array.isArray(clipRows) ? clipRows : [])
      setSnippets(Array.isArray(snippetPayload?.entries) ? snippetPayload.entries : [])
      setErrorMsg(null)
    } catch (err) {
      if (seq !== loadSeqRef.current) return
      setErrorMsg(err instanceof Error ? err.message : '读取剪贴板失败')
    } finally {
      if (seq === loadSeqRef.current) setLoading(false)
    }
  }, [])

  const applyThemeFromUi = useCallback(
    (
      themeRaw: string,
      isReduced: boolean,
      soundPreferences?: Partial<SoundPreferences>,
      hideFromCapture?: boolean
    ) => {
      const nextTheme = normalizeThemeMode(themeRaw)
      if (
        document.documentElement.dataset.theme !== nextTheme ||
        (nextTheme === 'custom' && document.documentElement.dataset.themeCustom !== '1')
      ) {
        document.documentElement.dataset.theme = nextTheme
        syncThemeCustomVarsForTheme(nextTheme)
      }
      useHubStore.setState((prev) => ({
        settings: { ...prev.settings, theme: nextTheme },
        ui: {
          ...prev.ui,
          islandReducedMotion: isReduced,
          soundPreferences: soundPreferences
            ? normalizeSoundPreferences(soundPreferences)
            : prev.ui.soundPreferences,
          islandAppearance:
            typeof hideFromCapture === 'boolean'
              ? { ...prev.ui.islandAppearance, hideFromCapture }
              : prev.ui.islandAppearance
        }
      }))
    },
    []
  )

  const emitPopupCopySound = useCallback((summary?: string) => {
    const ui = useHubStore.getState().ui
    playSoundForEvent('copy-success', ui.soundPreferences, Boolean(ui.islandAppearance.hideFromCapture))
    if (summary) {
      setStatusMsg(summary)
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current)
      statusTimerRef.current = window.setTimeout(() => {
        setStatusMsg(null)
        statusTimerRef.current = null
      }, 2000)
    }
  }, [])

  const flashCopiedRow = useCallback((rowKey: string) => {
    setCopiedRowKey(rowKey)
    if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = window.setTimeout(() => {
      setCopiedRowKey(null)
      copiedTimerRef.current = null
    }, COPIED_FLASH_MS)
  }, [])

  const flashCopiedField = useCallback((id: string, field: 'account' | 'password') => {
    setCopiedField({ id, field })
    if (fieldTimerRef.current !== null) window.clearTimeout(fieldTimerRef.current)
    fieldTimerRef.current = window.setTimeout(() => {
      setCopiedField(null)
      fieldTimerRef.current = null
    }, COPIED_FLASH_MS)
  }, [])

  useEffect(() => {
    let active = true
    const offs: Array<() => void> = []

    const register = (p: Promise<() => void>) => {
      void p
        .then((off) => {
          if (!active) off()
          else offs.push(off)
        })
        .catch(() => {})
    }

    void readUiState()
      .then((ui) => {
        if (active && ui) {
          applyThemeFromUi(
            ui.theme,
            Boolean(ui.islandReducedMotion),
            ui.soundPreferences,
            Boolean(ui.islandAppearance?.hideFromCapture)
          )
        }
      })
      .catch(() => {})

    void loadData()
    register(
      onUiState((ui) => {
        applyThemeFromUi(
          ui.theme,
          Boolean(ui.islandReducedMotion),
          ui.soundPreferences,
          Boolean(ui.islandAppearance?.hideFromCapture)
        )
      })
    )
    register(
      listenHost('clipboard-changed', () => {
        void loadData()
      })
    )
    register(
      listenHost<SnippetPayload>('snippets-changed', (payload) => {
        if (Array.isArray(payload?.entries)) setSnippets(payload.entries)
      })
    )
    register(
      onClipboardPopupOpened((payload) => {
        // 每次唤起都回到「历史」第 1 条；类型筛选是用户在 ··· 里选的模式，保留（··· 呈激活态提示）
        setPinned(Boolean(payload.pinned))
        if (tabRef.current !== 'history') setTabDir(-1)
        setTab('history')
        setQuery('')
        setCommittedQuery('')
        setActiveIndex(0)
        setPreviewOpen(false)
        setRowMenu(null)
        setErrorMsg(null)
        setKbdNav(false)
        setNow(Date.now())
        setOpenSeq((v) => v + 1)
        void loadData()
        window.requestAnimationFrame(() => {
          searchRef.current?.focus()
          searchRef.current?.select()
        })
      })
    )

    return () => {
      active = false
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current)
      if (copiedTimerRef.current !== null) window.clearTimeout(copiedTimerRef.current)
      if (fieldTimerRef.current !== null) window.clearTimeout(fieldTimerRef.current)
      offs.forEach((off) => off())
    }
  }, [applyThemeFromUi, loadData])

  // 验证码剩余时间每 30s 刷新一次
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])

  const rows = useMemo<PopupRow[]>(() => {
    const q = deferredQuery.trim().toLowerCase()
    const list: PopupRow[] = []

    if (tab === 'history') {
      for (const clip of clips) {
        if (historyFilter === 'text' && clip.kind !== 'text') continue
        if (historyFilter === 'image' && clip.kind !== 'image') continue
        if (q && !getClipSearchText(clip).includes(q)) continue
        const like = toClipLike(clip, undefined)
        list.push({
          rowKey: `clip:${clip.id}`,
          entryKind: 'clip',
          id: clip.id,
          clip,
          like,
          view: buildClipView(like)
        })
      }
      return list
    }

    const phrases: PopupRow[] = []
    const accounts: PopupRow[] = []
    for (const snippet of snippets) {
      if (q) {
        const hay = `${snippet.title} ${snippet.content} ${snippet.account ?? ''} ${snippet.group}`.toLowerCase()
        if (!hay.includes(q)) continue
      }
      const isAccount = isCredentialLike(snippet)
      const row: PopupRow = {
        rowKey: `snippet:${snippet.id}`,
        entryKind: 'snippet',
        id: snippet.id,
        snippet,
        isAccount,
        url: isAccount ? extractAccountUrl(snippet) : null
      }
      if (isAccount) accounts.push(row)
      else phrases.push(row)
    }
    return [...phrases, ...accounts]
  }, [clips, snippets, tab, historyFilter, deferredQuery])
  const rowsCountRef = useRef(0)
  rowsCountRef.current = rows.length

  // 并发加载可见图片缩略图（仅针对尚未缓存的图片条目，不再因 thumbs 变化重建 360 条列表数组）。
  const thumbsRef = useRef(thumbs)
  thumbsRef.current = thumbs
  useEffect(() => {
    const curThumbs = thumbsRef.current
    const candidates: Array<{ id: string; kind: string; imageUrl?: string; imageMissing?: boolean }> = []
    for (const r of rows) {
      if (r.entryKind !== 'clip' || r.clip.kind !== 'image') continue
      const cached = curThumbs[r.id]
      if (cached?.url || cached?.missing) continue
      candidates.push({
        id: r.id,
        kind: r.clip.kind,
        imageUrl: cached?.url,
        imageMissing: cached?.missing
      })
      if (candidates.length >= 24) break
    }
    if (candidates.length === 0) return
    void runClipThumbnailBatch({
      items: candidates,
      loadingIds: loadingThumbsRef.current,
      readThumbnail: (id) => invokeHost<string>('read_clipboard_thumbnail', { id }),
      applyPatches: (patches) => {
        setThumbs((prev) => {
          const next = { ...prev }
          patches.forEach((patch, id) => {
            next[id] = { url: patch.imageUrl, missing: patch.imageMissing }
          })
          return next
        })
      }
    })
  }, [rows])

  useEffect(() => {
    setActiveIndex((prev) => {
      if (rows.length === 0) return 0
      return Math.min(prev, rows.length - 1)
    })
    if (rows.length === 0) setPreviewOpen(false)
  }, [rows.length])

  // 仅当选中下标变化且目标行不在视口安全带内时合并到 rAF 滚进可视区，消除首次打开与连续方向键的同步强排
  const prevPopupActiveRef = useRef<{ index: number; tab: PopupTab }>({ index: 0, tab })
  useEffect(() => {
    const prev = prevPopupActiveRef.current
    prevPopupActiveRef.current = { index: activeIndex, tab }
    if (prev.index === activeIndex && prev.tab === tab) return undefined
    if (tab === 'history' && popupViewportCheckRef.current?.(activeIndex)) return undefined
    const raf = requestAnimationFrame(() => {
      const el = rowRefs.current[activeIndex]
      el?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(raf)
  }, [activeIndex, tab])

  // 独立剪贴板副窗初次显示、异步首达与切页统一走纯 GPU 合成层错峰滑入
  useDirectionalStagger(listRef, {
    activeKey: `${tab}:${openSeq}`,
    dir: tabDir,
    reducedMotion,
    animateOnMount: true,
    replayWhenReady: true
  })

  const elastic = useElasticDelete(listRef, '.clip-popup-row', reducedMotion, `${tab}:${rows.length}`)

  const switchTab = useCallback(
    (next: PopupTab) => {
      if (next === tab) return
      const curIdx = TAB_ORDER.indexOf(tab)
      const nextIdx = TAB_ORDER.indexOf(next)
      setTabDir(nextIdx >= curIdx ? 1 : -1)
      setTab(next)
      setActiveIndex(0)
      setPreviewOpen(false)
      setRowMenu(null)
    },
    [tab]
  )

  const handlePaste = useCallback(async (row: PopupRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip') {
        await pasteClipboardPopupItem({ kind: 'clip', id: row.id })
      } else {
        const snippetField = isCredentialLike(row.snippet) ? 'account' : undefined
        await pasteClipboardPopupItem({ kind: 'snippet', id: row.id, snippetField })
      }
      emitPopupCopySound()
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '回贴失败')
    }
  }, [emitPopupCopySound])

  const handleCopyOnly = useCallback(async (row: PopupRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip') {
        await copyClipboardPopupItem({ kind: 'clip', id: row.id })
      } else {
        const snippetField = isCredentialLike(row.snippet) ? 'account' : undefined
        await copyClipboardPopupItem({ kind: 'snippet', id: row.id, snippetField })
      }
      emitPopupCopySound('已复制')
      flashCopiedRow(row.rowKey)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '复制失败')
    }
  }, [emitPopupCopySound, flashCopiedRow])

  const handleCopyAccountField = useCallback(
    async (id: string, field: 'account' | 'password'): Promise<boolean> => {
      try {
        setErrorMsg(null)
        await copyClipboardPopupItem({ kind: 'snippet', id, snippetField: field })
        emitPopupCopySound(field === 'account' ? '已复制账号' : '已复制密码')
        flashCopiedField(id, field)
        return true
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : field === 'account' ? '复制账号失败' : '复制密码失败')
        return false
      }
    },
    [emitPopupCopySound, flashCopiedField]
  )

  const handleCopyText = useCallback(
    async (text: string): Promise<boolean> => {
      try {
        setErrorMsg(null)
        await copyClipboardPopupItem({ kind: 'text', text })
        emitPopupCopySound('已复制')
        return true
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '复制失败')
        return false
      }
    },
    [emitPopupCopySound]
  )

  const handleCopyOtp = useCallback(
    async (code: string) => {
      try {
        setErrorMsg(null)
        await invokeHost('copy_island_text', { text: code })
        emitPopupCopySound(`已复制码 ${code}`)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '复制验证码失败')
      }
    },
    [emitPopupCopySound]
  )

  const handleOpenUrl = useCallback(async (url: string) => {
    if (!isSafeHttpUrl(url)) return
    try {
      setErrorMsg(null)
      await invokeHost('open_external_url', { url })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开链接失败')
    }
  }, [])

  const handleRevealPath = useCallback(async (targetPath: string) => {
    try {
      setErrorMsg(null)
      await invokeHost('reveal_application_target', { target: targetPath })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '定位路径失败')
    }
  }, [])

  const handlePinImage = useCallback(async (id: string) => {
    try {
      setErrorMsg(null)
      await invokeHost('open_pin_image', { source: 'clipboard', id })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开贴图失败')
    }
  }, [])

  const handleOcrImage = useCallback(
    async (id: string) => {
      if (ocrBusyIdRef.current) return
      setOcrBusyId(id)
      try {
        setErrorMsg(null)
        const res = await invokeHost<{ charCount: number }>('ocr_clipboard_image', {
          id,
          autoCopy: true
        })
        emitPopupCopySound(`已识别并复制 ${res?.charCount ?? 0} 字`)
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : '图片 OCR 失败')
      } finally {
        setOcrBusyId((prev) => (prev === id ? null : prev))
      }
    },
    [emitPopupCopySound]
  )

  const handleTogglePinEntry = useCallback(async (row: PopupRow) => {
    try {
      setErrorMsg(null)
      if (row.entryKind === 'clip') {
        await invokeHost('edit_clipboard_entry', {
          id: row.id,
          favorite: !row.clip.favorite,
          note: row.clip.note ?? ''
        })
      } else {
        await invokeHost('save_snippet', {
          snippet: {
            id: row.snippet.id,
            kind: row.snippet.kind ?? 'text',
            title: row.snippet.title,
            content: row.snippet.content,
            account: row.snippet.account,
            group: row.snippet.group,
            pinned: !row.snippet.pinned
          }
        })
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '更新置顶状态失败')
    }
  }, [])

  const handleDeleteEntry = useCallback(
    async (row: PopupRow) => {
      await elastic.runElasticDelete(row.rowKey, async () => {
        try {
          setErrorMsg(null)
          if (row.entryKind === 'clip') {
            await invokeHost('delete_clipboard_entries', {
              ids: [row.id],
              expectedFavorites: row.clip.favorite ? 1 : 0
            })
          } else {
            await invokeHost('delete_snippet', { id: row.id })
          }
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : '删除失败')
        }
      })
    },
    [elastic]
  )

  const handleToggleWindowPin = useCallback(async () => {
    const next = !pinned
    setPinned(next)
    try {
      await setClipboardPopupPinned(next)
    } catch {
      setPinned(!next)
    }
  }, [pinned])

  const handlePreviewImage = useCallback(async (id: string) => {
    try {
      setErrorMsg(null)
      await openImagePreview('clipboard', id)
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '打开图片预览失败')
    }
  }, [])

  const handleClose = useCallback(() => {
    void hideClipboardPopup(true)
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, textarea, a, [role="tab"], [role="button"]')) return
    void getCurrentWindow().startDragging()
  }, [])

  const clearSearchAndFilter = useCallback(() => {
    setQuery('')
    setCommittedQuery('')
    setHistoryFilter('all')
    setActiveIndex(0)
    searchRef.current?.focus()
  }, [])

  const currentRow: PopupRow | undefined = rows[activeIndex]
  const currentRowRef = useRef(currentRow)
  currentRowRef.current = currentRow
  const currentImageThumb =
    currentRow?.entryKind === 'clip' && currentRow.clip.kind === 'image' ? thumbs[currentRow.id] : undefined

  const subject = useMemo<PreviewSubject | null>(() => {
    if (!currentRow) return null
    if (currentRow.entryKind === 'clip') {
      const view =
        currentRow.clip.kind === 'image' && currentImageThumb !== undefined
          ? buildClipView(toClipLike(currentRow.clip, currentImageThumb))
          : currentRow.view
      return {
        type: 'clip',
        id: currentRow.id,
        view,
        copiedAt: currentRow.clip.copiedAt,
        group: currentRow.clip.group,
        note: currentRow.clip.note,
        favorite: currentRow.clip.favorite
      }
    }
    if (currentRow.isAccount) {
      return { type: 'account', id: currentRow.id, snippet: currentRow.snippet, url: currentRow.url }
    }
    return { type: 'snippet', id: currentRow.id, snippet: currentRow.snippet }
  }, [currentRow, currentImageThumb])

  const previewActions = useMemo<ClipPreviewActions>(
    () => ({
      copyText: handleCopyText,
      copyAccountField: handleCopyAccountField,
      revealPassword: (id: string) => invokeHost<string>('reveal_snippet_password', { id }),
      openUrl: (url: string) => void handleOpenUrl(url),
      revealPath: (target: string) => void handleRevealPath(target),
      openImage: (id: string) => void handlePreviewImage(id),
      activate: () => {
        if (currentRowRef.current) void handlePaste(currentRowRef.current)
      }
    }),
    [
      handleCopyAccountField,
      handleCopyText,
      handleOpenUrl,
      handlePaste,
      handlePreviewImage,
      handleRevealPath
    ]
  )

  const toggleRowPreview = useCallback((idx: number) => {
    if (idx === activeIndexRef.current && previewOpenRef.current) {
      setPreviewOpen(false)
      return
    }
    setActiveIndex(idx)
    setPreviewOpen(true)
  }, [])

  const listNav = useQuietListNav({
    count: rows.length,
    index: activeIndex,
    setIndex: setActiveIndex,
    onActivate: (idx, e) => {
      const row = rows[idx]
      if (!row) return
      if (e.ctrlKey || e.metaKey) void handleCopyOnly(row)
      else void handlePaste(row)
    },
    previewOpen,
    setPreviewOpen,
    onTab: () => switchTab(tab === 'history' ? 'snippets' : 'history'),
    onEscape: () => {
      handleClose()
      return true
    },
    searchRef,
    listRef,
    query,
    onIndexChangeByKey: () => setKbdNav(true)
  })

  const handleKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLElement>) => {
      if (listNav.handleKeyDown(e)) return
      if (!currentRow) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault()
        void handleTogglePinEntry(currentRow)
        return
      }
      if (e.key === 'Delete') {
        const isTyping = e.target === searchRef.current && query.length > 0
        if (!isTyping) {
          e.preventDefault()
          void handleDeleteEntry(currentRow)
        }
      }
    },
    [currentRow, handleDeleteEntry, handleTogglePinEntry, listNav, query.length]
  )

  /*
   * 键盘兜底：预览「返回」卸载、行菜单删除条目、空状态按钮、点外部关菜单之后，焦点可能落到 body，
   * main 上的 onKeyDown 就收不到按键。这里在 window 捕获这类按键：Esc 照常关预览 / 关窗，
   * 其它键先把焦点交回列表（无行时交回搜索框）再转给同一个处理器；焦点离开 main 落空时也自动归位。
   */
  const handleKeyDownRef = useRef(handleKeyDown)
  handleKeyDownRef.current = handleKeyDown
  useEffect(() => {
    const restoreFocus = () => {
      const ae = document.activeElement
      if (ae && ae !== document.body && ae !== document.documentElement) return
      if (document.querySelector('[data-dhl-part="clip-more-menu"]')) return
      const target = rowsCountRef.current > 0 ? listRef.current : searchRef.current
      target?.focus({ preventScroll: true })
    }
    const onWindowKey = (event: KeyboardEvent) => {
      const root = rootRef.current
      if (!root) return
      if (event.target instanceof Node && root.contains(event.target)) return
      if (document.querySelector('[data-dhl-part="clip-more-menu"]')) return
      restoreFocus()
      const focused = document.activeElement
      const shim = {
        key: event.key,
        code: event.code,
        keyCode: event.keyCode,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        target: focused && root.contains(focused) ? focused : listRef.current,
        nativeEvent: event,
        preventDefault: () => event.preventDefault(),
        stopPropagation: () => event.stopPropagation()
      } as unknown as ReactKeyboardEvent<HTMLElement>
      handleKeyDownRef.current(shim)
    }
    const onFocusOut = () => window.requestAnimationFrame(restoreFocus)
    const root = rootRef.current
    window.addEventListener('keydown', onWindowKey)
    root?.addEventListener('focusout', onFocusOut)
    return () => {
      window.removeEventListener('keydown', onWindowKey)
      root?.removeEventListener('focusout', onFocusOut)
    }
  }, [])
  const toolbarItems = useMemo<ClipMenuItem[]>(() => {
    const items: ClipMenuItem[] = []
    if (tab === 'history' && clips.length > 0) {
      items.push({
        type: 'radio-group',
        id: 'filter',
        label: '类型',
        value: historyFilter,
        options: FILTER_OPTIONS,
        onChange: (value) => {
          setHistoryFilter(value as HistoryFilter)
          setActiveIndex(0)
        }
      })
      items.push({ type: 'separator', id: 'sep-filter' })
    }
    items.push({
      type: 'toggle',
      id: 'pin-window',
      label: '固定窗口',
      icon: 'pin',
      checked: pinned,
      onToggle: () => void handleToggleWindowPin()
    })
    items.push({ type: 'separator', id: 'sep-close' })
    items.push({ type: 'action', id: 'close', label: '关闭窗口', icon: 'close', onSelect: handleClose })
    return items
  }, [clips.length, handleClose, handleToggleWindowPin, historyFilter, pinned, tab])

  const rowMenuItems = (row: PopupRow): ClipMenuItem[] => {
    const marked = row.entryKind === 'clip' ? Boolean(row.clip.favorite) : row.snippet.pinned
    const markLabel = row.entryKind === 'clip' ? (marked ? '取消收藏' : '收藏') : marked ? '取消置顶' : '置顶'
    const rowIndex = rows.findIndex((item) => item.rowKey === row.rowKey)
    return [
      {
        type: 'action',
        id: 'preview',
        label: previewOpen && rowIndex === activeIndex ? '收起预览' : '预览',
        icon: 'eye',
        disabled: rowIndex < 0,
        onSelect: () => toggleRowPreview(rowIndex)
      },
      {
        type: 'action',
        id: 'pin',
        label: markLabel,
        icon: row.entryKind === 'clip' ? 'bookmark' : 'pin',
        onSelect: () => void handleTogglePinEntry(row)
      },
      {
        type: 'action',
        id: 'copy',
        label: '仅复制',
        icon: 'copy',
        onSelect: () => void handleCopyOnly(row)
      },
      { type: 'separator', id: 'sep' },
      {
        type: 'action',
        id: 'delete',
        label: '删除',
        icon: 'trash',
        danger: true,
        onSelect: () => void handleDeleteEntry(row)
      }
    ]
  }

  const rowMenuItemsRef = useRef(rowMenuItems)
  rowMenuItemsRef.current = rowMenuItems

  const getRowMenuItems = useCallback((row: PopupRow) => rowMenuItemsRef.current(row), [])
  const handleRowRef = useCallback((idx: number, el: HTMLDivElement | null) => {
    rowRefs.current[idx] = el
    // 共享行组件不输出 data-fx-row；补上让错峰入场与异步首达补播按行采样
    if (el && !el.hasAttribute('data-fx-row')) el.setAttribute('data-fx-row', 'item')
  }, [])
  const handleActivateRow = useCallback(
    (idx: number, row: PopupRow) => {
      setActiveIndex(idx)
      void handlePaste(row)
    },
    [handlePaste]
  )
  const handleRowContextMenu = useCallback(
    (event: ReactMouseEvent<HTMLElement>, idx: number, rowKey: string) => {
      event.preventDefault()
      setActiveIndex(idx)
      setRowMenu({ key: rowKey, point: { x: event.clientX, y: event.clientY } })
    },
    []
  )
  const handleRowMenuOpenChange = useCallback((idx: number, rowKey: string, open: boolean) => {
    if (open) {
      setActiveIndex(idx)
      setRowMenu({ key: rowKey, point: null })
    } else {
      setRowMenu((prev) => (prev?.key === rowKey ? null : prev))
    }
  }, [])
  const handleCopyOtpEvent = useCallback((code: string) => {
    void handleCopyOtp(code)
  }, [handleCopyOtp])
  const handleOpenUrlEvent = useCallback((url: string) => {
    void handleOpenUrl(url)
  }, [handleOpenUrl])
  const handleRevealPathEvent = useCallback((targetPath: string) => {
    void handleRevealPath(targetPath)
  }, [handleRevealPath])
  const handleOcrImageEvent = useCallback((id: string) => {
    void handleOcrImage(id)
  }, [handleOcrImage])
  const handlePinImageEvent = useCallback((id: string) => {
    void handlePinImage(id)
  }, [handlePinImage])
  const handlePreviewImageEvent = useCallback((id: string) => {
    void handlePreviewImage(id)
  }, [handlePreviewImage])
  const handleCopyAccountFieldEvent = useCallback(
    (id: string, field: 'account' | 'password') => {
      void handleCopyAccountField(id, field)
    },
    [handleCopyAccountField]
  )
  const handleGoSnippets = useCallback(() => {
    switchTab('snippets')
  }, [switchTab])
  const previewShown = previewOpen && Boolean(subject)

  const filterActive = tab === 'history' && historyFilter !== 'all'

  const tabsNode = (
    <SlidingTabs activeKey={tab} ariaLabel="剪贴板分类" className="clip-popup-tabs quiet-tabs">
      {TAB_ORDER.map((key) => (
        <button
          key={key}
          type="button"
          role="tab"
          data-dhl-part="tab-item"
          data-active={tab === key ? 'true' : 'false'}
          aria-selected={tab === key}
          className={`dhl-tab-text${tab === key ? ' is-active' : ''}`}
          onClick={() => switchTab(key)}
        >
          {TAB_LABELS[key]}
        </button>
      ))}
    </SlidingTabs>
  )

  return (
    <main ref={rootRef} className="clip-popup-root quiet-calm" onKeyDown={handleKeyDown} onPointerDown={() => setKbdNav(false)}>
      <LiquidAmbientBackdrop intensity="vivid" inset={14} radius={18} />
      <LiquidSurface variant="shell" data-dhl-part="clipboard-popup-shell" className="clip-popup-shell rounded-shell">
        {/* 顶部透明拖动区：叠在面板上沿，视觉上不多出一条 */}
        <div
          className="clip-popup-drag-strip"
          data-tauri-drag-region
          aria-hidden="true"
          onPointerDown={handleStartDrag}
        />
        <header
          data-dhl-part="clipboard-popup-header"
          className="clip-popup-header"
          data-tauri-drag-region
          onPointerDown={handleStartDrag}
        >
          {tabsNode}
          <div data-dhl-part="input" className="clip-popup-search">
            <Icon name="search" size={14} className="clip-popup-search-icon" aria-hidden="true" />
            <input
              ref={searchRef}
              className="dhl-bare-input"
              type="text"
              value={query}
              placeholder={tab === 'history' ? '搜索剪贴记录' : '搜索短语和账号'}
              aria-label={tab === 'history' ? '搜索剪贴板记录' : '搜索短语和账号'}
              onChange={(e) => {
                setQuery(e.target.value)
                setActiveIndex(0)
                listNav.notifyTyping()
              }}
            />
            {query ? (
              <QuietRowButton
                icon="close"
                iconOnly
                aria-label="清空搜索"
                onClick={() => {
                  setQuery('')
                  setCommittedQuery('')
                  setActiveIndex(0)
                  listNav.notifyTyping()
                  searchRef.current?.focus()
                }}
              />
            ) : null}
          </div>
          <ClipMoreMenu
            variant="toolbar"
            ariaLabel="更多：类型筛选、固定窗口与关闭"
            className="quiet-head-btn"
            items={toolbarItems}
            active={filterActive}
          />
        </header>

        <ClipPreviewLayout
          mode="overlay"
          open={previewShown}
          reducedMotion={reducedMotion}
          className="clip-popup-pv-layout"
          list={
            <div className="clip-popup-list-wrap">
              <div
                ref={listRef}
                data-dhl-part="clipboard-popup-list"
                data-quiet-kbd={kbdNav ? 'true' : undefined}
                className="clip-popup-list quiet-list dhl-overlay-scroll-hide"
                role="listbox"
                tabIndex={0}
                data-quiet-focus-root=""
                aria-label={tab === 'history' ? '剪贴板记录' : '短语和账号'}
              >
                <MemoPopupListBody
                  loading={loading}
                  tab={tab}
                  query={query}
                  historyFilter={historyFilter}
                  snippetsCount={snippets.length}
                  rows={rows}
                  thumbs={thumbs}
                  activeIndex={activeIndex}
                  previewShown={previewShown}
                  scrollRef={listRef}
                  scopeKey={`${openSeq}|${tab}|${historyFilter}|${deferredQuery}`}
                  viewportCheckRef={popupViewportCheckRef}
                  deletingIds={elastic.deletingIds}
                  copiedRowKey={copiedRowKey}
                  ocrBusyId={ocrBusyId}
                  copiedField={copiedField}
                  rowMenu={rowMenu}
                  now={now}
                  onClearSearchAndFilter={clearSearchAndFilter}
                  onGoSnippets={handleGoSnippets}
                  onRowRef={handleRowRef}
                  onActivateRow={handleActivateRow}
                  onTogglePreview={toggleRowPreview}
                  onContextMenu={handleRowContextMenu}
                  getRowMenuItems={getRowMenuItems}
                  onRowMenuOpenChange={handleRowMenuOpenChange}
                  onCopyOtp={handleCopyOtpEvent}
                  onOpenUrl={handleOpenUrlEvent}
                  onRevealPath={handleRevealPathEvent}
                  onOcrImage={handleOcrImageEvent}
                  onPinImage={handlePinImageEvent}
                  onPreviewImage={handlePreviewImageEvent}
                  onCopyAccountField={handleCopyAccountFieldEvent}
                />
              </div>
              <RbGradualBlur scrollRef={listRef} height={16} />
              <OverlayScrollbarRail scrollRef={listRef} compact />
            </div>
          }
          preview={
            previewOpen && subject ? (
              <ClipPreviewPanel
                mode="overlay"
                subject={subject}
                primaryLabel={PRIMARY_LABEL}
                actions={previewActions}
                onClose={() => {
                  setPreviewOpen(false)
                  // 「返回」按钮随预览一起 inert / 卸载：焦点先交回列表，键盘不失联
                  listRef.current?.focus({ preventScroll: true })
                }}
                now={now}
              />
            ) : null
          }
        />

        {errorMsg ? (
          <div className="clip-popup-error" role="alert">
            {errorMsg}
          </div>
        ) : null}

        <span className="clip-popup-live" role="status" aria-live="polite">
          {statusMsg ?? ''}
        </span>
      </LiquidSurface>
    </main>
  )
}
export default ClipboardPopupView
