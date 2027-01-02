import {
  Fragment,
  memo,
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type RefObject
} from 'react'
import { setIslandPageStatus } from '../island/pageStatus'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import type { DirectionalNavDir } from '@/lib/directionalDeepList'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import { ScrollGroupBubble } from '@/components/ScrollGroupBubble'
import { useElasticDelete } from '@/lib/useElasticDelete'
import SlidingTabs from '@/components/SlidingTabs'
import ThemedSelect from '@/components/ThemedSelect'
import UiButton from '@/components/UiButton'
import {
  RbGradualBlur,
  RbHoldButton,
  RbSpecularButton,
  RbSpringCheck
} from '@/components/rb'
import { captureFlipSnapshot, playFlipSnapshot } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import { relativeTime } from '@/lib/format'
import type {
  ClipItem,
  SnippetCopyField,
  SnippetDraft,
  SnippetItem,
  SnippetKind
} from '@/lib/desktop/types'
import { formatJson } from './format-json'
import { useErrorExplanation } from './error-explanation'
import { isSafeHttpUrl } from './clipSmartDetect'
import { CALM_CLIP_ROW_HEIGHTS, buildClipView, extractAccountUrl, getClipSearchText, isCredentialLike, type ClipView } from './premium/clipModel'
import { CLIP_VIRTUAL_THRESHOLD, useClipVirtualWindow } from './useClipVirtualWindow'
import { AccountRow, ClipHistoryRow, ClipSectionLabel, SnippetRow } from './premium/ClipRows'
import { QuietRowButton } from '@/components/quiet/QuietRow'
import '@/components/quiet/quiet-calm.css'
import {
  isQuietListFocus,
  isQuietPrintableKey,
  isQuietTypingTarget,
  shouldToggleQuietPreview
} from '@/components/quiet/useQuietListNav'
import { ClipPreviewLayout, ClipPreviewPanel } from './premium/ClipPreview'
import { ClipEmptyState } from './premium/ClipEmptyState'
import { ClipMoreMenu } from './premium/ClipMoreMenu'
import type { ClipMenuItem, ClipPreviewActions, PreviewSubject } from './premium/types'
import { emitIslandSoundEvent } from '@/lib/islandSoundEvents'
import {
  assignClipGroup,
  clearClips,
  closeDetail,
  closePanel,
  copyClip,
  copySnippet,
  deleteClip,
  deleteSelectedClips,
  deleteSnippet,
  editClip,
  ensureClipThumbnails,
  hasSnippetVariables,
  openDetail,
  openSettings,
  openTranslation,
  pushToast,
  renderSnippetPreview,
  reorderVisibleSnippets,
  revealSnippetPassword,
  runClipboardOcr,
  saveClipAsSnippet,
  saveSnippet,
  setClipboardView,
  setGroup,
  setPaused,
  setQuery,
  setSnippetGroup,
  setSnippetQuery,
  useActiveMotionPreset,
  useHubStore
} from '@/store'
import './clipboard.css'

export interface ClipboardPopoverProps {
  /** 是否内嵌于灵动岛展开容器（内嵌态使用 region 语义，避免被错峰动效排除选择器拦杀） */
  embedded?: boolean
  onReadingExplanation?: (active: boolean) => void
}

const CLIPBOARD_VIEW_ORDER = ['history', 'snippets'] as const

const variablePresets = [
  { token: '{{date}}', label: '日期', title: '插入当前日期（YYYY-MM-DD）' },
  { token: '{{time}}', label: '时间', title: '插入当前时间（HH:MM:SS）' },
  { token: '{{datetime}}', label: '完整时间', title: '插入日期与时间' },
  { token: '{{weekday}}', label: '星期', title: '插入星期几（如 周三）' },
  { token: '{{clipboard}}', label: '剪贴板', title: '复制时嵌入当前系统剪贴板文本' }
] as const

/** 文件缺失或没有可用地址时都不渲染 <img>，避免出现破图 */
function isImageBroken(clip: ClipItem | null): boolean {
  if (!clip || clip.kind !== 'image') return false
  return clip.imageMissing === true || !clip.imageUrl
}

/** 短语页列表：按筛选条件过滤，再排成 [普通短语…, 账号…] 两段（各自保持原相对顺序）。 */
function filterSnippetSections(
  snippets: readonly SnippetItem[],
  query: string,
  group: string,
  pinnedOnly: boolean
): SnippetItem[] {
  const q = query.trim().toLowerCase()
  const phrases: SnippetItem[] = []
  const accounts: SnippetItem[] = []
  for (const item of snippets) {
    if (pinnedOnly && !item.pinned) continue
    if (group !== '全部' && item.group !== group) continue
    if (
      q &&
      !(
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.account ?? '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
      )
    ) {
      continue
    }
    if (isCredentialLike(item)) accounts.push(item)
    else phrases.push(item)
  }
  return phrases.concat(accounts)
}

/** 行根节点打上错峰入场标记（共享行组件不透传任意 data-* 属性，这里经 ref 补上）。 */
function markFxRow(el: HTMLDivElement | null) {
  if (el && !el.hasAttribute('data-fx-row')) el.setAttribute('data-fx-row', 'item')
}

/** 长列表连续键入过滤合批延迟（ms）：输入框 0ms 即时回显，避免 360 条快速连打中途反复重建列表 DOM */
const LONG_LIST_SEARCH_DEBOUNCE_MS = 65

/** 合并同帧多次方向键触发的 scrollIntoView，若目标行已稳稳落在视口安全带内则直接跳过零强排。 */
function scheduleScrollListRowIntoView(
  list: HTMLElement | null,
  index: number,
  rafRef: MutableRefObject<number>,
  isInViewport?: ((idx: number) => boolean) | null
) {
  if (rafRef.current) cancelAnimationFrame(rafRef.current)
  if (!list) {
    rafRef.current = 0
    return
  }
  if (isInViewport?.(index)) {
    rafRef.current = 0
    return
  }
  rafRef.current = requestAnimationFrame(() => {
    rafRef.current = 0
    const row = list.querySelector<HTMLElement>(`[data-quiet-row][data-index="${index}"]`)
    row?.scrollIntoView({ block: 'nearest' })
  })
}

/** 滚动列表当前可视区内的行（按 data-index 升序；行底超出渐隐区一半以上的不算）。 */
function visibleListRowIndexes(list: HTMLElement | null): number[] {
  if (!list) return []
  const box = list.getBoundingClientRect()
  const out: number[] = []
  for (const row of Array.from(list.querySelectorAll<HTMLElement>('[data-quiet-row][data-index]'))) {
    const r = row.getBoundingClientRect()
    if (r.height <= 0) continue
    const mid = r.top + r.height / 2
    if (mid < box.top || mid > box.bottom - 8) continue
    const idx = Number(row.dataset.index)
    if (Number.isFinite(idx)) out.push(idx)
  }
  return out.sort((a, b) => a - b)
}

/** 缩略图懒加载窗口：首屏起读前 40 条，滚到距底 1 屏内再追加 40 条。 */
const CLIP_THUMB_WINDOW_STEP = 40

type RowMenuState = { kind: 'clip' | 'snippet'; id: string; anchor: { x: number; y: number } | null }

const OTP_REFRESH_MS = 30_000
const EMPTY_CLIP_MENU_ITEMS: ClipMenuItem[] = []

interface ClipHistoryEntry {
  clip: ClipItem
  view: ClipView
  broken: boolean
}

interface SnippetListEntry {
  snippet: SnippetItem
  isCred: boolean
  url: string | null
  sectionStart: boolean
}

interface MemoClipHistoryItemProps {
  entry: ClipHistoryEntry
  index: number
  selected: boolean
  previewOpen: boolean
  isKbdFocus: boolean
  deleting: boolean
  selecting: boolean
  batchSelected: boolean
  justCopied: boolean
  menuOpen: boolean
  menuAnchor: { x: number; y: number } | null
  now: number
  onActivateClip: (index: number, clip: ClipItem, broken: boolean) => void
  onTogglePreview: (index: number) => void
  onContextMenu: (e: ReactMouseEvent<HTMLElement>, clipId: string, index: number) => void
  onOpenImage: (clipId: string) => void
  onCopyOtp: (clipId: string, code: string) => void
  onOpenUrl: (url: string) => void
  onRevealPath: (path: string) => void
  onPinImage: (clipId: string) => void
  getMenuItems: (clip: ClipItem) => ClipMenuItem[]
  onMenuOpenChange: (clipId: string, open: boolean) => void
  onToggleBatch: (clipId: string) => void
}

const MemoClipHistoryItem = memo(function MemoClipHistoryItem({
  entry,
  index,
  selected,
  previewOpen,
  isKbdFocus,
  deleting,
  selecting,
  batchSelected,
  justCopied,
  menuOpen,
  menuAnchor,
  now,
  onActivateClip,
  onTogglePreview,
  onContextMenu,
  onOpenImage,
  onCopyOtp,
  onOpenUrl,
  onRevealPath,
  onPinImage,
  getMenuItems,
  onMenuOpenChange,
  onToggleBatch
}: MemoClipHistoryItemProps) {
  const { clip, view, broken } = entry
  const otpCode = view.kind === 'otp' ? view.code : null
  const linkUrl = view.kind === 'link' ? view.url : null
  const fullPath = view.kind === 'path' ? view.fullPath : null
  // 行尾只露一个主动作：按类型取最常用的一个，其余（识别文字、预览、收藏…）都在 ··· 里
  const quickActions =
    otpCode !== null ? (
      <QuietRowButton
        className="calm-primary"
        title={`复制验证码 ${otpCode}`}
        aria-label={`复制验证码 ${otpCode}`}
        onClick={(e) => {
          e.stopPropagation()
          onCopyOtp(clip.id, otpCode)
        }}
      >
        复制码
      </QuietRowButton>
    ) : linkUrl !== null ? (
      <QuietRowButton
        className="calm-primary"
        title="在默认浏览器打开"
        aria-label={`打开链接 ${linkUrl}`}
        onClick={(e) => {
          e.stopPropagation()
          onOpenUrl(linkUrl)
        }}
      >
        打开
      </QuietRowButton>
    ) : fullPath !== null ? (
      <QuietRowButton
        className="calm-primary"
        title="在资源管理器中定位"
        aria-label={`定位路径 ${fullPath}`}
        onClick={(e) => {
          e.stopPropagation()
          onRevealPath(fullPath)
        }}
      >
        定位
      </QuietRowButton>
    ) : clip.kind === 'image' ? (
      <QuietRowButton
        className="calm-primary"
        title="贴图到屏幕最前"
        aria-label="贴图到屏幕最前"
        disabled={broken}
        onClick={(e) => {
          e.stopPropagation()
          onPinImage(clip.id)
        }}
      >
        贴图
      </QuietRowButton>
    ) : (
      <QuietRowButton
        className="calm-primary"
        aria-label="复制这条记录"
        done={justCopied}
        onClick={(e) => {
          e.stopPropagation()
          onActivateClip(index, clip, broken)
        }}
      >
        {justCopied ? '已复制' : '复制'}
      </QuietRowButton>
    )

  const menuSlot = useMemo(
    () => (
      <ClipMoreMenu
        variant="row"
        ariaLabel="更多操作"
        items={menuOpen ? getMenuItems(clip) : EMPTY_CLIP_MENU_ITEMS}
        open={menuOpen}
        anchorPoint={menuOpen ? menuAnchor : null}
        onOpenChange={(next) => onMenuOpenChange(clip.id, next)}
      />
    ),
    [clip, getMenuItems, menuAnchor, menuOpen, onMenuOpenChange]
  )

  const handleActivate = useCallback(
    () => onActivateClip(index, clip, broken),
    [onActivateClip, index, clip, broken]
  )
  const handleTogglePreview = useCallback(
    () => onTogglePreview(index),
    [onTogglePreview, index]
  )
  const handleContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLElement>) => onContextMenu(e, clip.id, index),
    [onContextMenu, clip.id, index]
  )
  const handleOpenImage = useMemo(
    () => (clip.imageUrl ? () => onOpenImage(clip.id) : undefined),
    [clip.id, clip.imageUrl, onOpenImage]
  )
  const handleToggleBatch = useCallback(
    () => onToggleBatch(clip.id),
    [onToggleBatch, clip.id]
  )

  return (
    <ClipHistoryRow
      clipId={clip.id}
      view={view}
      copiedAt={clip.copiedAt}
      favorite={Boolean(clip.favorite)}
      now={now}
      index={index}
      selected={selected}
      previewOpen={previewOpen}
      primaryLabel="复制"
      className={['row', isKbdFocus ? 'is-kbd-focus' : '', deleting ? 'dhl-row-deleting' : '']
        .filter(Boolean)
        .join(' ')}
      rowRef={markFxRow}
      onActivate={handleActivate}
      onTogglePreview={handleTogglePreview}
      previewInMenu
      stackedTrail
      onContextMenu={handleContextMenu}
      onOpenImage={handleOpenImage}
      quickActions={quickActions}
      menuSlot={menuSlot}
      selecting={selecting}
      batchSelected={batchSelected}
      onToggleBatch={handleToggleBatch}
      justCopied={justCopied}
    />
  )
})

interface MemoClipHistoryListProps {
  listRef: RefObject<HTMLDivElement | null>
  entries: readonly ClipHistoryEntry[]
  /** 筛选条件签名：变化时列表回到首批行数 */
  scopeKey: string
  activeIndex: number
  previewShown: boolean
  kbdNavActive: boolean
  selecting: boolean
  selectedIds: ReadonlySet<string>
  deletingIds: ReadonlySet<string>
  copiedClipId: string | null
  rowMenu: RowMenuState | null
  now: number
  reducedMotion: boolean
  onFrameScroll: (info: { scrollTop: number; clientHeight: number; totalHeight: number; endIndex: number }) => void
  viewportCheckRef: MutableRefObject<((index: number) => boolean) | null>
  onPointerMove: () => void
  onActivateClip: (index: number, clip: ClipItem, broken: boolean) => void
  onTogglePreview: (index: number) => void
  onContextMenu: (e: ReactMouseEvent<HTMLElement>, clipId: string, index: number) => void
  onOpenImage: (clipId: string) => void
  onCopyOtp: (clipId: string, code: string) => void
  onOpenUrl: (url: string) => void
  onRevealPath: (path: string) => void
  onPinImage: (clipId: string) => void
  getMenuItems: (clip: ClipItem) => ClipMenuItem[]
  onMenuOpenChange: (clipId: string, open: boolean) => void
  onToggleBatch: (clipId: string) => void
}

const MemoClipHistoryList = memo(function MemoClipHistoryList({
  listRef,
  entries,
  scopeKey,
  activeIndex,
  previewShown,
  kbdNavActive,
  selecting,
  selectedIds,
  deletingIds,
  copiedClipId,
  rowMenu,
  now,
  reducedMotion,
  onFrameScroll,
  viewportCheckRef,
  onPointerMove,
  onActivateClip,
  onTogglePreview,
  onContextMenu,
  onOpenImage,
  onCopyOtp,
  onOpenUrl,
  onRevealPath,
  onPinImage,
  getMenuItems,
  onMenuOpenChange,
  onToggleBatch
}: MemoClipHistoryListProps) {
  const getRowHeight = useCallback(
    (idx: number) => {
      const item = entries[idx]
      return item ? CALM_CLIP_ROW_HEIGHTS[item.view.kind] : 48
    },
    [entries]
  )
  const { startIndex, endIndex, topSpacerPx, bottomSpacerPx } = useClipVirtualWindow(listRef, {
    count: entries.length,
    activeIndex,
    resetKey: scopeKey,
    getRowHeight,
    onFrameScroll,
    viewportCheckRef
  })
  return (
    <div className="clip-list-wrap flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={listRef}
        data-dhl-part="clipboard-list"
        className="clip-list quiet-list dhl-overlay-scroll-hide w-full min-h-0 flex-1"
        role="listbox"
        tabIndex={0}
        data-quiet-focus-root=""
        aria-label="剪贴板记录"
        aria-multiselectable={selecting || undefined}
        onPointerMove={onPointerMove}
      >
        {topSpacerPx > 0 ? (
          <div className="clip-virtual-spacer" aria-hidden="true" style={{ height: `${topSpacerPx}px` }} />
        ) : null}
        {entries.slice(startIndex, endIndex).map((entry, offset) => {
          const globalIdx = startIndex + offset
          const { clip } = entry
          const selected = globalIdx === activeIndex
          const menuOpen = rowMenu?.kind === 'clip' && rowMenu.id === clip.id
          return (
            <MemoClipHistoryItem
              key={clip.id}
              entry={entry}
              index={globalIdx}
              selected={selected}
              previewOpen={previewShown && selected}
              isKbdFocus={kbdNavActive && selected}
              deleting={deletingIds.has(clip.id)}
              selecting={selecting}
              batchSelected={selecting && selectedIds.has(clip.id)}
              justCopied={copiedClipId === clip.id}
              menuOpen={menuOpen}
              menuAnchor={menuOpen ? rowMenu.anchor : null}
              now={now}
              onActivateClip={onActivateClip}
              onTogglePreview={onTogglePreview}
              onContextMenu={onContextMenu}
              onOpenImage={onOpenImage}
              onCopyOtp={onCopyOtp}
              onOpenUrl={onOpenUrl}
              onRevealPath={onRevealPath}
              onPinImage={onPinImage}
              getMenuItems={getMenuItems}
              onMenuOpenChange={onMenuOpenChange}
              onToggleBatch={onToggleBatch}
            />
          )
        })}
        {bottomSpacerPx > 0 ? (
          <div className="clip-virtual-spacer" aria-hidden="true" style={{ height: `${bottomSpacerPx}px` }} />
        ) : null}
      </div>
      <OverlayScrollbarRail scrollRef={listRef} compact />
      <ScrollGroupBubble scrollRef={listRef} hideDelayMs={550} reducedMotion={reducedMotion} />
    </div>
  )
})

interface MemoSnippetItemProps {
  entry: SnippetListEntry
  index: number
  selected: boolean
  previewOpen: boolean
  className: string
  copiedField: 'account' | 'password' | null
  menuOpen: boolean
  menuAnchor: { x: number; y: number } | null
  onActivateSnippet: (index: number, snippet: SnippetItem) => void
  onTogglePreview: (index: number) => void
  onContextMenu: (e: ReactMouseEvent<HTMLElement>, snippetId: string, index: number) => void
  onCopyAccountField: (snippet: SnippetItem, field: 'account' | 'password') => void
  getMenuItems: (snippet: SnippetItem) => ClipMenuItem[]
  onMenuOpenChange: (snippetId: string, open: boolean) => void
}

const MemoSnippetItem = memo(function MemoSnippetItem({
  entry,
  index,
  selected,
  previewOpen,
  className,
  copiedField,
  menuOpen,
  menuAnchor,
  onActivateSnippet,
  onTogglePreview,
  onContextMenu,
  onCopyAccountField,
  getMenuItems,
  onMenuOpenChange
}: MemoSnippetItemProps) {
  const { snippet, isCred, url, sectionStart } = entry
  const menuSlot = (
    <ClipMoreMenu
      variant="row"
      ariaLabel="更多操作"
      items={menuOpen ? getMenuItems(snippet) : EMPTY_CLIP_MENU_ITEMS}
      open={menuOpen}
      anchorPoint={menuOpen ? menuAnchor : null}
      onOpenChange={(next) => onMenuOpenChange(snippet.id, next)}
    />
  )
  const common = {
    index,
    selected,
    previewOpen,
    primaryLabel: '复制',
    className,
    rowRef: markFxRow,
    onActivate: () => onActivateSnippet(index, snippet),
    onTogglePreview: () => onTogglePreview(index),
    previewInMenu: true,
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => onContextMenu(e, snippet.id, index),
    menuSlot
  }
  const row = isCred ? (
    <AccountRow
      {...common}
      snippet={snippet}
      url={url}
      onCopyAccount={() => onCopyAccountField(snippet, 'account')}
      onCopyPassword={() => onCopyAccountField(snippet, 'password')}
      copiedField={copiedField}
    />
  ) : (
    <SnippetRow
      {...common}
      stackedTrail
      quickActions={
        <QuietRowButton
          className="calm-primary"
          aria-label="复制这条短语"
          onClick={(e) => {
            e.stopPropagation()
            onActivateSnippet(index, snippet)
          }}
        >
          复制
        </QuietRowButton>
      }
      snippet={snippet}
    />
  )
  if (!sectionStart || !isCred) return row
  // 仅在账号分组首行显示小标题，短语页签下不再重复显示「短语」
  return (
    <Fragment>
      <ClipSectionLabel>账号</ClipSectionLabel>
      {row}
    </Fragment>
  )
})

interface MemoSnippetListProps {
  snippetListRef: RefObject<HTMLDivElement | null>
  entries: readonly SnippetListEntry[]
  snippetActiveIndex: number
  previewShown: boolean
  kbdNavActive: boolean
  copiedBadgeKey: string | null
  rowMenu: RowMenuState | null
  onScroll: () => void
  onPointerMove: () => void
  onActivateSnippet: (index: number, snippet: SnippetItem) => void
  onTogglePreview: (index: number) => void
  onContextMenu: (e: ReactMouseEvent<HTMLElement>, snippetId: string, index: number) => void
  onCopyAccountField: (snippet: SnippetItem, field: 'account' | 'password') => void
  getMenuItems: (snippet: SnippetItem) => ClipMenuItem[]
  onMenuOpenChange: (snippetId: string, open: boolean) => void
}

const MemoSnippetList = memo(function MemoSnippetList({
  snippetListRef,
  entries,
  snippetActiveIndex,
  previewShown,
  kbdNavActive,
  copiedBadgeKey,
  rowMenu,
  onScroll,
  onPointerMove,
  onActivateSnippet,
  onTogglePreview,
  onContextMenu,
  onCopyAccountField,
  getMenuItems,
  onMenuOpenChange
}: MemoSnippetListProps) {
  return (
    <div className="clip-list-wrap flex min-h-0 flex-1 flex-col overflow-hidden">
      <div
        ref={snippetListRef}
        data-dhl-part="clipboard-snippet-list"
        className="clip-list quiet-list dhl-overlay-scroll-hide min-h-0 flex-1"
        role="listbox"
        tabIndex={0}
        data-quiet-focus-root=""
        aria-label="常用短语列表"
        onScroll={onScroll}
        onPointerMove={onPointerMove}
      >
        {entries.map((entry, index) => {
          const { snippet } = entry
          const isKbdFocus = kbdNavActive && index === snippetActiveIndex
          const rowClass = ['snippet-row dhl-row-flat', isKbdFocus ? 'is-kbd-focus' : '']
            .filter(Boolean)
            .join(' ')
          const selected = index === snippetActiveIndex
          const menuOpen = rowMenu?.kind === 'snippet' && rowMenu.id === snippet.id
          const copiedField =
            copiedBadgeKey === `${snippet.id}:account`
              ? 'account'
              : copiedBadgeKey === `${snippet.id}:password`
                ? 'password'
                : null
          return (
            <MemoSnippetItem
              key={sectionStartKey(entry)}
              entry={entry}
              index={index}
              selected={selected}
              previewOpen={previewShown && selected}
              className={rowClass}
              copiedField={copiedField}
              menuOpen={menuOpen}
              menuAnchor={menuOpen ? rowMenu.anchor : null}
              onActivateSnippet={onActivateSnippet}
              onTogglePreview={onTogglePreview}
              onContextMenu={onContextMenu}
              onCopyAccountField={onCopyAccountField}
              getMenuItems={getMenuItems}
              onMenuOpenChange={onMenuOpenChange}
            />
          )
        })}
      </div>
      <OverlayScrollbarRail scrollRef={snippetListRef} compact />
    </div>
  )
})

function sectionStartKey(entry: SnippetListEntry): string {
  return entry.sectionStart ? `${entry.snippet.id}:section` : entry.snippet.id
}
/** 短语草稿的变量实时预览：自持 1 秒时钟，只刷新本节点，不再每秒重渲染整个弹窗。 */
function SnippetDraftLivePreview({ content }: { content: string }) {
  const [previewTick, setPreviewTick] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => {
      setPreviewTick(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [])
  const previewText = useMemo(() => {
    void previewTick
    const rendered = renderSnippetPreview(content, '「当前剪贴板文本」')
    const chars = [...rendered]
    return chars.length > 180 ? `${chars.slice(0, 180).join('')}…` : rendered
  }, [content, previewTick])
  return (
    <div className="text-xs leading-relaxed text-ink whitespace-pre-wrap break-words font-mono">
      {previewText}
    </div>
  )
}

export function ClipboardPopover({ embedded = false, onReadingExplanation }: ClipboardPopoverProps) {
  const clips = useHubStore((s) => s.clips)
  const groups = useHubStore((s) => s.groups)
  const snippets = useHubStore((s) => s.snippets)
  const snippetGroups = useHubStore((s) => s.snippetGroups)

  const clipboardView = useHubStore((s) => s.ui.clipboardView)
  const storeQuery = useHubStore((s) => s.ui.query)
  const group = useHubStore((s) => s.ui.group)
  const favoritesOnly = useHubStore((s) => s.ui.favoritesOnly)
  const detailId = useHubStore((s) => s.ui.detailId)
  const activeIndex = useHubStore((s) => s.ui.activeIndex)
  const storeSnippetQuery = useHubStore((s) => s.ui.snippetQuery)
  const snippetGroup = useHubStore((s) => s.ui.snippetGroup)
  const snippetPinnedOnly = useHubStore((s) => s.ui.snippetPinnedOnly)
  const snippetActiveIndex = useHubStore((s) => s.ui.snippetActiveIndex)
  const paused = useHubStore((s) => s.ui.paused)
  const panel = useHubStore((s) => s.ui.panel)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const islandScale = useHubStore((s) => s.ui.islandAppearance.scale)
  const motionPreset = useActiveMotionPreset()

  // 本地受控输入 + 长列表 65ms 合批过滤：输入框 0ms 即时回显，连续快速键入与退格不再反复重建 360 条列表 DOM
  const [query, setInputQuery] = useState(storeQuery)
  const [snippetQuery, setInputSnippetQuery] = useState(storeSnippetQuery)
  const [committedQuery, setCommittedQuery] = useState(storeQuery)
  const lastSyncedQueryRef = useRef(storeQuery)
  const lastSyncedSnippetQueryRef = useRef(storeSnippetQuery)
  const searchDebounceTimerRef = useRef<number | null>(null)
  useEffect(() => {
    if (storeQuery !== lastSyncedQueryRef.current) {
      lastSyncedQueryRef.current = storeQuery
      if (searchDebounceTimerRef.current !== null) {
        window.clearTimeout(searchDebounceTimerRef.current)
        searchDebounceTimerRef.current = null
      }
      setInputQuery(storeQuery)
      setCommittedQuery(storeQuery)
    }
  }, [storeQuery])
  useEffect(() => {
    if (storeSnippetQuery !== lastSyncedSnippetQueryRef.current) {
      lastSyncedSnippetQueryRef.current = storeSnippetQuery
      setInputSnippetQuery(storeSnippetQuery)
    }
  }, [storeSnippetQuery])
  useEffect(() => {
    if (query === committedQuery) return undefined
    if (clips.length <= CLIP_VIRTUAL_THRESHOLD) {
      startTransition(() => setCommittedQuery(query))
      return undefined
    }
    if (searchDebounceTimerRef.current !== null) {
      window.clearTimeout(searchDebounceTimerRef.current)
    }
    searchDebounceTimerRef.current = window.setTimeout(() => {
      searchDebounceTimerRef.current = null
      startTransition(() => setCommittedQuery(query))
    }, LONG_LIST_SEARCH_DEBOUNCE_MS)
    return () => {
      if (searchDebounceTimerRef.current !== null) {
        window.clearTimeout(searchDebounceTimerRef.current)
        searchDebounceTimerRef.current = null
      }
    }
  }, [query, committedQuery, clips.length])
  const deferredQuery = useDeferredValue(committedQuery)
  const deferredSnippetQuery = useDeferredValue(snippetQuery)
  useEffect(() => {
    if (deferredQuery !== lastSyncedQueryRef.current) {
      lastSyncedQueryRef.current = deferredQuery
      setQuery(deferredQuery)
    }
  }, [deferredQuery])
  useEffect(() => {
    if (deferredSnippetQuery !== lastSyncedSnippetQueryRef.current) {
      lastSyncedSnippetQueryRef.current = deferredSnippetQuery
      setSnippetQuery(deferredSnippetQuery)
    }
  }, [deferredSnippetQuery])

  const listScrolledRef = useRef(false)
  const snippetListScrolledRef = useRef(false)
  const clipViewportCheckRef = useRef<((index: number) => boolean) | null>(null)
  const clipScrollIntoViewRafRef = useRef(0)
  const snippetScrollIntoViewRafRef = useRef(0)
  useEffect(
    () => () => {
      if (clipScrollIntoViewRafRef.current) cancelAnimationFrame(clipScrollIntoViewRafRef.current)
      if (snippetScrollIntoViewRafRef.current) cancelAnimationFrame(snippetScrollIntoViewRafRef.current)
    },
    []
  )

  const isHistoryView = clipboardView === 'history'

  const searchRef = useRef<HTMLInputElement | null>(null)
  const viewBodyRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const viewDir = useDirectionalTabDir(clipboardView, CLIPBOARD_VIEW_ORDER)

  useDirectionalStagger(viewBodyRef, {
    activeKey: clipboardView,
    dir: viewDir,
    reducedMotion
  })
  const snippetListRef = useRef<HTMLDivElement | null>(null)
  const snippetTitleRef = useRef<HTMLInputElement | null>(null)
  const snippetAccountRef = useRef<HTMLInputElement | null>(null)
  const snippetBodyRef = useRef<HTMLTextAreaElement | null>(null)
  const clipDetailScrollRef = useRef<HTMLDivElement | null>(null)
  const snippetEditScrollRef = useRef<HTMLDivElement | null>(null)
  const explanationHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const explanationButtonRef = useRef<HTMLButtonElement | null>(null)
  const followUpHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const clipFlipStateRef = useRef<Flip.FlipState | null>(null)
  const snippetFlipStateRef = useRef<Flip.FlipState | null>(null)
  const copiedBadgeTimerRef = useRef<number | null>(null)
  const copiedClipTimerRef = useRef<number | null>(null)
  const [copiedClipId, setCopiedClipId] = useState<string | null>(null)
  const [ocrBusyClipId, setOcrBusyClipId] = useState<string | null>(null)
  const ocrBusyClipIdRef = useRef(ocrBusyClipId)
  ocrBusyClipIdRef.current = ocrBusyClipId
  const [kbdNavActive, setKbdNavActive] = useState(false)
  const kbdNavActiveRef = useRef(kbdNavActive)
  kbdNavActiveRef.current = kbdNavActive
  const [previewOpen, setPreviewOpen] = useState(false)
  const previewOpenRef = useRef(previewOpen)
  previewOpenRef.current = previewOpen
  /** 自上次在搜索框输入后是否按过方向键：按过才把空格当作预览开关，否则让用户正常输入空格 */
  const navSinceTypingRef = useRef(false)
  const [rowMenu, setRowMenu] = useState<RowMenuState | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const revealPasswordSeqRef = useRef(0)

  const groupFilters = useMemo(() => ['全部', ...groups], [groups])
  const snippetGroupFilters = useMemo(() => ['全部', ...snippetGroups], [snippetGroups])

  const filteredClips = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase()
    if (!q && !favoritesOnly && group === '全部') return clips
    return clips.filter((clip) => {
      if (favoritesOnly && !clip.favorite) return false
      if (group !== '全部' && clip.group !== group) return false
      if (!q) return true
      return getClipSearchText(clip).includes(q)
    })
  }, [clips, deferredQuery, group, favoritesOnly])

  const filteredSnippets = useMemo(
    () => filterSnippetSections(snippets, deferredSnippetQuery, snippetGroup, snippetPinnedOnly),
    [snippets, deferredSnippetQuery, snippetGroup, snippetPinnedOnly]
  )

  /** 每段首项（「短语」「账号」分组标题插在它前面） */
  const snippetSectionStarts = useMemo(() => {
    const starts = new Set<string>()
    const firstPhrase = filteredSnippets.find((item) => !isCredentialLike(item))
    const firstAccount = filteredSnippets.find((item) => isCredentialLike(item))
    if (firstPhrase) starts.add(firstPhrase.id)
    if (firstAccount) starts.add(firstAccount.id)
    return starts
  }, [filteredSnippets])

  const activeClip = useMemo(
    () => (detailId ? clips.find((c) => c.id === detailId) ?? null : null),
    [clips, detailId]
  )

  const detailClip = isHistoryView ? activeClip : null
  const [editingSnippet, setEditingSnippet] = useState<SnippetDraft | null>(null)
  const editingSnippetRef = useRef(editingSnippet)
  editingSnippetRef.current = editingSnippet
  const clipListLive = isHistoryView && !detailClip
  const snippetListLive = !isHistoryView && !editingSnippet
  const clipGroupOptions = useMemo(() => groups.map((g) => ({ value: g, label: g })), [groups])
  const snippetGroupOptions = useMemo(
    () => snippetGroups.map((g) => ({ value: g, label: g })),
    [snippetGroups]
  )

  // 滚动列表（原型 a-quiet-list .list：overflow-y:auto，一屏约 6 行，底部 16px 渐隐）；行分批挂载（useProgressiveRows），选中行必在 DOM 中，选中项变化时 scrollIntoView
  const clipElasticDelete = useElasticDelete(listRef, '.row', reducedMotion, `${filteredClips.length}`)

  const clipStageRef = useRef<HTMLDivElement | null>(null)
  const snippetStageRef = useRef<HTMLDivElement | null>(null)
  const clipGroupDir = useDirectionalTabDir(group, groupFilters)
  const snippetGroupDir = useDirectionalTabDir(snippetGroup, snippetGroupFilters)

  const prevClipFavRef = useRef<{ value: boolean; seq: number; dir: DirectionalNavDir }>({
    value: favoritesOnly,
    seq: 0,
    dir: 1
  })
  if (prevClipFavRef.current.value !== favoritesOnly) {
    prevClipFavRef.current = {
      value: favoritesOnly,
      seq: prevClipFavRef.current.seq + 1,
      dir: favoritesOnly ? 1 : -1
    }
  }
  // 错峰入场只绑筛选变化（分组 / 收藏）；滚动与搜索输入都不重播
  const clipScopeSignal = useListDirectionalSignal(
    group,
    clipGroupDir,
    prevClipFavRef.current.seq,
    prevClipFavRef.current.dir
  )

  const prevSnippetPinRef = useRef<{ value: boolean; seq: number; dir: DirectionalNavDir }>({
    value: snippetPinnedOnly,
    seq: 0,
    dir: 1
  })
  if (prevSnippetPinRef.current.value !== snippetPinnedOnly) {
    prevSnippetPinRef.current = {
      value: snippetPinnedOnly,
      seq: prevSnippetPinRef.current.seq + 1,
      dir: snippetPinnedOnly ? 1 : -1
    }
  }
  const snippetScopeSignal = useListDirectionalSignal(
    snippetGroup,
    snippetGroupDir,
    prevSnippetPinRef.current.seq,
    prevSnippetPinRef.current.dir
  )

  useDirectionalStagger(clipStageRef, {
    activeKey: clipScopeSignal.activeKey,
    dir: clipScopeSignal.dir,
    reducedMotion,
    enabled: clipListLive,
    replayWhenReady: true
  })

  // 筛选变化后仅在列表确实离开顶部时于下一帧复位 scrollTop，避免连续输入在 commit 期触发同步布局回流
  useEffect(() => {
    if (!listScrolledRef.current) return undefined
    const raf = requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = 0
      listScrolledRef.current = false
    })
    return () => cancelAnimationFrame(raf)
  }, [deferredQuery, group, favoritesOnly])
  useEffect(() => {
    if (!snippetListScrolledRef.current) return undefined
    const raf = requestAnimationFrame(() => {
      if (snippetListRef.current) snippetListRef.current.scrollTop = 0
      snippetListScrolledRef.current = false
    })
    return () => cancelAnimationFrame(raf)
  }, [deferredSnippetQuery, snippetGroup, snippetPinnedOnly])

  const prevActiveIndexRef = useRef(activeIndex)

  // activeIndex 统一表示 filteredClips 下标；仅在 activeIndex 真正变化时合并到 rAF 把选中行滚进可视区，
  // 用户自己滚动列表时不会被拉回选中行。
  useEffect(() => {
    if (!isHistoryView) return
    if (!filteredClips.length) {
      prevActiveIndexRef.current = 0
      if (activeIndex !== 0) {
        useHubStore.setState((prev) => ({ ui: { ...prev.ui, activeIndex: 0 } }))
      }
      return
    }
    if (activeIndex >= filteredClips.length) {
      const clamped = filteredClips.length - 1
      prevActiveIndexRef.current = clamped
      useHubStore.setState((prev) => ({ ui: { ...prev.ui, activeIndex: clamped } }))
      return
    }
    if (prevActiveIndexRef.current !== activeIndex) {
      prevActiveIndexRef.current = activeIndex
      scheduleScrollListRowIntoView(
        listRef.current,
        activeIndex,
        clipScrollIntoViewRafRef,
        clipViewportCheckRef.current
      )
    }
  }, [activeIndex, filteredClips.length, isHistoryView])

  // 短语选中项同样跟随滚动
  const prevSnippetActiveIndexRef = useRef(snippetActiveIndex)
  useEffect(() => {
    if (isHistoryView) return
    if (!filteredSnippets.length) {
      prevSnippetActiveIndexRef.current = 0
      if (snippetActiveIndex !== 0) {
        useHubStore.setState((prev) => ({ ui: { ...prev.ui, snippetActiveIndex: 0 } }))
      }
      return
    }
    if (snippetActiveIndex >= filteredSnippets.length) {
      const clamped = filteredSnippets.length - 1
      prevSnippetActiveIndexRef.current = clamped
      useHubStore.setState((prev) => ({ ui: { ...prev.ui, snippetActiveIndex: clamped } }))
      return
    }
    if (prevSnippetActiveIndexRef.current !== snippetActiveIndex) {
      prevSnippetActiveIndexRef.current = snippetActiveIndex
      scheduleScrollListRowIntoView(snippetListRef.current, snippetActiveIndex, snippetScrollIntoViewRafRef)
    }
  }, [snippetActiveIndex, filteredSnippets.length, isHistoryView])

  // 打开面板默认选中第 1 条
  useEffect(() => {
    useHubStore.setState((prev) =>
      prev.ui.activeIndex === 0 && prev.ui.snippetActiveIndex === 0
        ? prev
        : { ui: { ...prev.ui, activeIndex: 0, snippetActiveIndex: 0 } }
    )
  }, [])

  // 列表重新挂载（从详情 / 编辑 / 另一页签回来）时，选中行滚回可视区
  useEffect(() => {
    if (clipListLive && useHubStore.getState().ui.activeIndex > 0) {
      scheduleScrollListRowIntoView(listRef.current, useHubStore.getState().ui.activeIndex, clipScrollIntoViewRafRef)
    }
  }, [clipListLive])
  useEffect(() => {
    if (snippetListLive && useHubStore.getState().ui.snippetActiveIndex > 0) {
      scheduleScrollListRowIntoView(
        snippetListRef.current,
        useHubStore.getState().ui.snippetActiveIndex,
        snippetScrollIntoViewRafRef
      )
    }
  }, [snippetListLive])

  // 缩略图懒加载：按前 N 条加载，在虚拟窗口的单帧 rAF 滚动回调内追加下一批（绝不在原生 scroll 里同步读布局）
  const [clipThumbWindow, setClipThumbWindow] = useState(CLIP_THUMB_WINDOW_STEP)
  const clipThumbWindowRef = useRef(clipThumbWindow)
  clipThumbWindowRef.current = clipThumbWindow
  const filteredClipsLenRef = useRef(filteredClips.length)
  filteredClipsLenRef.current = filteredClips.length
  useEffect(() => {
    setClipThumbWindow(CLIP_THUMB_WINDOW_STEP)
  }, [deferredQuery, group, favoritesOnly])
  const thumbWindowClips = useMemo(
    () => filteredClips.slice(0, clipThumbWindow),
    [filteredClips, clipThumbWindow]
  )
  const handleClipFrameScroll = useCallback(
    ({
      scrollTop,
      clientHeight,
      totalHeight,
      endIndex
    }: {
      scrollTop: number
      clientHeight: number
      totalHeight: number
      endIndex: number
    }) => {
      listScrolledRef.current = scrollTop > 1
      const total = filteredClipsLenRef.current
      const curWin = clipThumbWindowRef.current
      if (curWin >= total) return
      if (endIndex + 12 >= curWin || (totalHeight > 0 && totalHeight - scrollTop - clientHeight <= clientHeight)) {
        startTransition(() => {
          setClipThumbWindow((prev) =>
            prev < total ? Math.min(total, Math.max(prev + CLIP_THUMB_WINDOW_STEP, endIndex + CLIP_THUMB_WINDOW_STEP)) : prev
          )
        })
      }
    },
    []
  )
  const handleSnippetListScroll = useCallback(() => {
    snippetListScrolledRef.current = true
  }, [])

  useEffect(() => {
    if (!isHistoryView || (panel && panel !== 'clipboard')) return
    const needThumb = thumbWindowClips.some((c) => c.kind === 'image' && !c.imageUrl && !c.imageMissing)
    if (!needThumb) return
    void ensureClipThumbnails(thumbWindowClips)
  }, [thumbWindowClips, isHistoryView, panel])

  // 列表顺序/筛选变化 Flip 动画（仅存在挂起的删除/排序快照时才执行，免去每次搜索拼接 360 条 id 串）
  useLayoutEffect(() => {
    const snap = clipFlipStateRef.current
    if (!snap) return
    clipFlipStateRef.current = null
    if (reducedMotion) return
    playFlipSnapshot(snap, listRef.current, '.row', motionPreset.pill, {
      stagger: 0.01,
      maxItems: 24
    })
  }, [filteredClips, reducedMotion, motionPreset.pill])

  useLayoutEffect(() => {
    const snap = snippetFlipStateRef.current
    if (!snap) return
    snippetFlipStateRef.current = null
    if (reducedMotion) return
    playFlipSnapshot(snap, snippetListRef.current, '.snippet-row', motionPreset.pill, {
      stagger: 0.012,
      maxItems: 36
    })
  }, [filteredSnippets, reducedMotion, motionPreset.pill])

  // AI 解读状态
  const {
    explanation,
    start: explainError,
    submit: submitExplanation,
    setDraft: setExplanationDraft,
    close: closeExplanation
  } = useErrorExplanation()

  const readingExplanation = Boolean(explanation)
  useEffect(() => {
    onReadingExplanation?.(readingExplanation)
  }, [readingExplanation, onReadingExplanation])

  useEffect(() => {
    if (explanation?.answer) {
      requestAnimationFrame(() => followUpHeadingRef.current?.focus())
    }
  }, [explanation?.answer])

  useEffect(() => {
    if (detailClip?.id !== explanation?.id) {
      closeExplanation()
    }
  }, [detailClip?.id, explanation?.id, closeExplanation])

  useEffect(() => {
    return () => {
      closeExplanation()
      onReadingExplanation?.(false)
    }
  }, [closeExplanation, onReadingExplanation])

  const explainClip = useCallback(
    (clip: ClipItem) => {
      if (clip.kind !== 'text' || !clip.text?.trim()) return
      openDetail(clip.id)
      void explainError(clip.id)
      requestAnimationFrame(() => explanationHeadingRef.current?.focus())
    },
    [explainError]
  )

  const returnToOriginal = useCallback(() => {
    closeExplanation()
    requestAnimationFrame(() => explanationButtonRef.current?.focus())
  }, [closeExplanation])

  /* ---------- 历史记录详情与批量操作 ---------- */
  const [formattedText, setFormattedText] = useState<string | null>(null)
  const [formattedView, setFormattedView] = useState(false)
  const [formatError, setFormatError] = useState('')
  const [showLineNumbers, setShowLineNumbers] = useState(true)
  const [wrapLines, setWrapLines] = useState(true)

  const previewText =
    formattedView && formattedText !== null ? formattedText : detailClip?.text ?? ''
  const previewLines = useMemo(() => previewText.split(/\r\n|\r|\n/), [previewText])

  const showOriginal = useCallback(() => {
    setFormattedView(false)
    setFormatError('')
  }, [])

  const showFormattedJson = useCallback(() => {
    if (detailClip?.kind !== 'text') return
    try {
      setFormattedText(formatJson(detailClip.text ?? ''))
      setFormattedView(true)
      setFormatError('')
    } catch {
      setFormattedView(false)
      setFormattedText(null)
      setFormatError('这条内容不是有效的 JSON，已保留原文。')
    }
  }, [detailClip])

  const previewImage = useCallback(async (id: string) => {
    try {
      await invokeHost('open_image_preview', { source: 'clipboard', id })
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  const pinImage = useCallback(async (id: string) => {
    try {
      await invokeHost('open_pin_image', { source: 'clipboard', id })
    } catch (error) {
      pushToast(String(error), 'error')
    }
  }, [])

  const onCopyFormatted = useCallback(() => {
    if (detailClip && formattedText !== null) {
      void copyClip(detailClip, formattedText)
    }
  }, [detailClip, formattedText])

  useEffect(() => {
    setFormattedText(null)
    setFormattedView(false)
    setFormatError('')
  }, [detailClip?.id, detailClip?.text])

  const [noteDraft, setNoteDraft] = useState('')
  const [savingNote, setSavingNote] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set())
  const [deletePrompt, setDeletePrompt] = useState<{ ids: string[]; favorites: number } | null>(
    null
  )
  const [deleting, setDeleting] = useState(false)
  const [savingClipSnippetId, setSavingClipSnippetId] = useState<string | null>(null)

  useEffect(() => {
    setNoteDraft(detailClip?.note ?? '')
  }, [detailClip?.id])

  const toggleSelected = useCallback((id: string) => {
    setDeletePrompt(null)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const stopSelecting = useCallback(() => {
    setSelecting(false)
    setSelectedIds(new Set())
    setDeletePrompt(null)
  }, [])

  const allFilteredSelected =
    selecting && filteredClips.length > 0 && filteredClips.every((clip) => selectedIds.has(clip.id))
  const toggleAllFilteredSelected = useCallback(
    (next: boolean) => {
      setSelectedIds((prev) => {
        const out = new Set(prev)
        for (const clip of filteredClips) {
          if (next) out.add(clip.id)
          else out.delete(clip.id)
        }
        return out
      })
      setDeletePrompt(null)
    },
    [filteredClips]
  )

  const prepareDeletion = useCallback((ids: string[]) => {
    const wanted = new Set(ids)
    const captured = useHubStore.getState().clips.filter((clip) => wanted.has(clip.id))
    if (!captured.length) return
    setDeletePrompt({
      ids: captured.map((clip) => clip.id),
      favorites: captured.filter((clip) => clip.favorite).length
    })
  }, [])

  const confirmDeletion = useCallback(async () => {
    if (!deletePrompt || deleting) return
    setDeleting(true)
    clipFlipStateRef.current = captureFlipSnapshot(listRef.current, '.row', reducedMotion, 24)
    try {
      if (await deleteSelectedClips(deletePrompt.ids, deletePrompt.favorites)) {
        const curDetailId = useHubStore.getState().ui.detailId
        if (curDetailId && deletePrompt.ids.includes(curDetailId)) closeDetail()
        stopSelecting()
      } else {
        setDeletePrompt(null)
      }
    } finally {
      setDeleting(false)
    }
  }, [deletePrompt, deleting, reducedMotion, stopSelecting])

  const saveNote = useCallback(
    async (clip: ClipItem, favorite = clip.favorite ?? false, quiet = false) => {
      if (savingNote) return
      setSavingNote(true)
      try {
        await editClip(clip, favorite, noteDraft)
        if (quiet) pushToast('已自动保存备注', 'info')
      } finally {
        setSavingNote(false)
      }
    },
    [savingNote, noteDraft]
  )

  const handleNoteKeydown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>, clip: ClipItem) => {
      // 中文等输入法组字期间按回车仅确认候选词，绝不提前提交残缺备注。
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Enter') {
        event.preventDefault()
        void saveNote(clip)
      }
    },
    [saveNote]
  )

  const autoSaveNoteIfDirty = useCallback(
    async (clip: ClipItem | null) => {
      if (!clip || savingNote) return
      if (noteDraft.trim() === (clip.note ?? '').trim()) return
      await saveNote(clip, clip.favorite ?? false, true)
    },
    [savingNote, noteDraft, saveNote]
  )

  const leaveDetail = useCallback(async () => {
    await autoSaveNoteIfDirty(detailClip)
    closeDetail()
  }, [autoSaveNoteIfDirty, detailClip])

  const onSaveAsSnippet = useCallback(
    async (clip: ClipItem | null) => {
      if (!clip || clip.kind !== 'text' || savingClipSnippetId) return
      setSavingClipSnippetId(clip.id)
      try {
        await saveClipAsSnippet(clip)
      } finally {
        setSavingClipSnippetId(null)
      }
    },
    [savingClipSnippetId]
  )

  const onInput = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      navSinceTypingRef.current = false
      if (isHistoryView) setInputQuery(event.target.value)
      else setInputSnippetQuery(event.target.value)
    },
    [isHistoryView]
  )

  const onClear = useCallback(() => {
    if (isHistoryView) {
      if (searchDebounceTimerRef.current !== null) {
        window.clearTimeout(searchDebounceTimerRef.current)
        searchDebounceTimerRef.current = null
      }
      lastSyncedQueryRef.current = ''
      setInputQuery('')
      setCommittedQuery('')
      setQuery('')
    } else {
      lastSyncedSnippetQueryRef.current = ''
      setInputSnippetQuery('')
      setSnippetQuery('')
    }
    searchRef.current?.focus()
  }, [isHistoryView])

  // 搜索 / 筛选无结果时「清除搜索」：搜索词、分组与收藏/置顶筛选一并复位
  const clearHistoryFilters = useCallback(() => {
    if (searchDebounceTimerRef.current !== null) {
      window.clearTimeout(searchDebounceTimerRef.current)
      searchDebounceTimerRef.current = null
    }
    lastSyncedQueryRef.current = ''
    setInputQuery('')
    setCommittedQuery('')
    useHubStore.setState((prev) => ({
      ui: { ...prev.ui, query: '', group: '全部', favoritesOnly: false, activeIndex: 0 }
    }))
    searchRef.current?.focus()
  }, [])

  const clearSnippetFilters = useCallback(() => {
    lastSyncedSnippetQueryRef.current = ''
    setInputSnippetQuery('')
    useHubStore.setState((prev) => ({
      ui: {
        ...prev.ui,
        snippetQuery: '',
        snippetGroup: '全部',
        snippetPinnedOnly: false,
        snippetActiveIndex: 0
      }
    }))
    searchRef.current?.focus()
  }, [])

  const onTogglePause = useCallback(() => {
    void setPaused(!useHubStore.getState().ui.paused)
  }, [])

  const setActive = useCallback((index: number) => {
    useHubStore.setState((prev) => ({
      ui: { ...prev.ui, activeIndex: index }
    }))
  }, [])

  const clampActive = useCallback(() => {
    const s = useHubStore.getState()
    const q = s.ui.query.trim().toLowerCase()
    const total = s.clips.filter((clip) => {
      if (s.ui.favoritesOnly && !clip.favorite) return false
      if (s.ui.group !== '全部' && clip.group !== s.ui.group) return false
      if (!q) return true
      return (
        (clip.text ?? '').toLowerCase().includes(q) ||
        (clip.note ?? '').toLowerCase().includes(q) ||
        clip.group.toLowerCase().includes(q)
      )
    }).length
    if (s.ui.activeIndex > total - 1) {
      useHubStore.setState((prev) => ({
        ui: { ...prev.ui, activeIndex: Math.max(0, total - 1) }
      }))
    }
  }, [])

  const onCopy = useCallback((clip: ClipItem | null) => {
    if (!clip) return
    void copyClip(clip)
    setCopiedClipId(clip.id)
    if (copiedClipTimerRef.current !== null) {
      window.clearTimeout(copiedClipTimerRef.current)
    }
    copiedClipTimerRef.current = window.setTimeout(() => {
      setCopiedClipId((prev) => (prev === clip.id ? null : prev))
      copiedClipTimerRef.current = null
    }, 1200)
    // 行不可聚焦，点击后把焦点交回搜索框，键盘操作才能继续
    searchRef.current?.focus()
  }, [])

  const onDelete = useCallback(
    (clip: ClipItem | null) => {
      if (!clip) return
      if (clip.favorite) {
        prepareDeletion([clip.id])
        return
      }
      void clipElasticDelete.runElasticDelete(clip.id, async () => {
        clipFlipStateRef.current = captureFlipSnapshot(listRef.current, '.row', reducedMotion, 24)
        await deleteClip(clip)
        clampActive()
      })
    },
    [prepareDeletion, clipElasticDelete, reducedMotion, clampActive]
  )

  const onTranslate = useCallback((clip: ClipItem | null) => {
    if (!clip || clip.kind !== 'text') return
    openTranslation(clip.text ?? '', true)
  }, [])

  /* ---------- 常用短语列表、动态变量与内联编辑 ---------- */
  useDirectionalStagger(snippetStageRef, {
    activeKey: snippetScopeSignal.activeKey,
    dir: snippetScopeSignal.dir,
    reducedMotion,
    enabled: !isHistoryView && !editingSnippet,
    replayWhenReady: true
  })
  const [customGroupMode, setCustomGroupMode] = useState(false)
  const [customGroupName, setCustomGroupName] = useState('')
  const lastTextGroupRef = useRef('未分组')
  const [showDraftPassword, setShowDraftPassword] = useState(false)
  const [loadingDraftPassword, setLoadingDraftPassword] = useState(false)
  const [draftPasswordDirty, setDraftPasswordDirty] = useState(false)
  const [draftPasswordError, setDraftPasswordError] = useState('')
  const [copiedBadgeKey, setCopiedBadgeKey] = useState<string | null>(null)
  const [savingSnippet, setSavingSnippet] = useState(false)
  const [snippetDeletePrompt, setSnippetDeletePrompt] = useState<SnippetItem | null>(null)
  const [deletingSnippet, setDeletingSnippet] = useState(false)

  const clearCredentialEditorSecrets = useCallback(() => {
    revealPasswordSeqRef.current += 1
    setShowDraftPassword(false)
    setLoadingDraftPassword(false)
    setDraftPasswordDirty(false)
    setDraftPasswordError('')
  }, [])

  const clearCopiedBadgeTimer = useCallback(() => {
    if (copiedBadgeTimerRef.current !== null) {
      window.clearTimeout(copiedBadgeTimerRef.current)
      copiedBadgeTimerRef.current = null
    }
  }, [])

  const markCopiedBadge = useCallback(
    (snippetId: string, field: SnippetCopyField) => {
      clearCopiedBadgeTimer()
      setCopiedBadgeKey(`${snippetId}:${field}`)
      copiedBadgeTimerRef.current = window.setTimeout(() => {
        setCopiedBadgeKey(null)
        copiedBadgeTimerRef.current = null
      }, 1400)
    },
    [clearCopiedBadgeTimer]
  )

  useEffect(() => {
    return () => {
      clearCopiedBadgeTimer()
      if (copiedClipTimerRef.current !== null) {
        window.clearTimeout(copiedClipTimerRef.current)
        copiedClipTimerRef.current = null
      }
      revealPasswordSeqRef.current += 1
    }
  }, [clearCopiedBadgeTimer])

  const editingOriginal = useMemo(
    () =>
      editingSnippet?.id
        ? snippets.find((item) => item.id === editingSnippet.id) ?? null
        : null,
    [editingSnippet?.id, snippets]
  )

  const isEditingCredential = useMemo(() => {
    if (!editingSnippet) return false
    const effectiveGroup = customGroupMode ? customGroupName.trim() : editingSnippet.group
    return editingSnippet.kind === 'credential' || effectiveGroup === '账密'
  }, [editingSnippet, customGroupMode, customGroupName])

  const draftHasVariables = useMemo(
    () =>
      editingSnippet && !isEditingCredential ? hasSnippetVariables(editingSnippet.content) : false,
    [editingSnippet, isEditingCredential]
  )

  const canSubmitSnippet = useMemo(() => {
    if (!editingSnippet || savingSnippet || !editingSnippet.title.trim()) return false
    if (isEditingCredential) {
      const accountOk = Boolean((editingSnippet.account ?? '').trim())
      const needPassword = !editingOriginal?.hasPassword || draftPasswordDirty
      const passwordOk = !needPassword || Boolean(editingSnippet.password)
      return accountOk && passwordOk
    }
    return Boolean(editingSnippet.content.trim())
  }, [
    editingSnippet,
    savingSnippet,
    isEditingCredential,
    editingOriginal?.hasPassword,
    draftPasswordDirty
  ])

  const switchView = useCallback(
    (view: 'history' | 'snippets') => {
      if (useHubStore.getState().ui.clipboardView === view) return
      stopSelecting()
      setPreviewOpen(false)
      setRowMenu(null)
      setSnippetDeletePrompt(null)
      setEditingSnippet(null)
      clearCredentialEditorSecrets()
      setClipboardView(view)
      requestAnimationFrame(() => searchRef.current?.focus())
    },
    [stopSelecting, clearCredentialEditorSecrets]
  )

  const switchDraftKind = useCallback((nextKind: SnippetKind) => {
    if (nextKind === 'credential') {
      setCustomGroupMode(false)
      setCustomGroupName('')
      setEditingSnippet((prev) => {
        if (!prev) return prev
        if (prev.group && prev.group !== '账密') {
          lastTextGroupRef.current = prev.group
        }
        return {
          ...prev,
          kind: 'credential',
          group: '账密',
          account: prev.account ?? '',
          password: prev.password ?? ''
        }
      })
      return
    }
    setShowDraftPassword(false)
    const fallback =
      useHubStore.getState().snippetGroups.find((g) => g !== '账密') ?? '未分组'
    setEditingSnippet((prev) => {
      if (!prev) return prev
      const nextGroup =
        prev.group === '账密'
          ? lastTextGroupRef.current && lastTextGroupRef.current !== '账密'
            ? lastTextGroupRef.current
            : fallback
          : prev.group
      return {
        ...prev,
        kind: 'text',
        group: nextGroup
      }
    })
  }, [])

  const openCreateSnippet = useCallback((kind?: SnippetKind) => {
    setSnippetDeletePrompt(null)
    setCustomGroupMode(false)
    setCustomGroupName('')
    clearCredentialEditorSecrets()
    const s = useHubStore.getState()
    const activeGroup = s.ui.snippetGroup
    const startCredential = kind ? kind === 'credential' : activeGroup === '账密'
    const fallbackTextGroup = s.snippetGroups.find((g) => g !== '账密') ?? '未分组'
    const defaultGroup = startCredential
      ? '账密'
      : activeGroup !== '全部' && activeGroup !== '账密' && s.snippetGroups.includes(activeGroup)
        ? activeGroup
        : fallbackTextGroup
    lastTextGroupRef.current = defaultGroup !== '账密' ? defaultGroup : fallbackTextGroup
    setEditingSnippet({
      kind: startCredential ? 'credential' : 'text',
      title: '',
      content: '',
      account: '',
      password: '',
      group: defaultGroup,
      pinned: false
    })
    requestAnimationFrame(() => snippetTitleRef.current?.focus())
  }, [clearCredentialEditorSecrets])

  const openEditSnippet = useCallback(
    (snippet: SnippetItem) => {
      setSnippetDeletePrompt(null)
      setCustomGroupMode(false)
      setCustomGroupName('')
      clearCredentialEditorSecrets()
      const isCred = snippet.kind === 'credential'
      lastTextGroupRef.current = snippet.group !== '账密' ? snippet.group : '未分组'
      setEditingSnippet({
        id: snippet.id,
        kind: isCred ? 'credential' : 'text',
        title: snippet.title,
        content: snippet.content,
        account: snippet.account ?? '',
        password: '',
        group: isCred ? '账密' : snippet.group,
        pinned: snippet.pinned
      })
      if (isCred && snippet.hasPassword) {
        const ticket = ++revealPasswordSeqRef.current
        setLoadingDraftPassword(true)
        void revealSnippetPassword(snippet.id)
          .then((secret) => {
            if (ticket !== revealPasswordSeqRef.current) return
            setEditingSnippet((prev) => {
              if (!prev) return prev
              return { ...prev, password: secret }
            })
          })
          .catch((error) => {
            if (ticket !== revealPasswordSeqRef.current) return
            setDraftPasswordError(
              error instanceof Error ? error.message : '读取已保存密码失败，留空将保留原密码'
            )
          })
          .finally(() => {
            if (ticket === revealPasswordSeqRef.current) setLoadingDraftPassword(false)
          })
      }
      requestAnimationFrame(() => snippetTitleRef.current?.focus())
    },
    [clearCredentialEditorSecrets]
  )

  const cancelEditSnippet = useCallback(() => {
    setEditingSnippet(null)
    setCustomGroupMode(false)
    setCustomGroupName('')
    clearCredentialEditorSecrets()
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [clearCredentialEditorSecrets])

  const insertVariable = useCallback((token: string) => {
    const area = snippetBodyRef.current
    setEditingSnippet((prev) => {
      if (!prev) return prev
      if (!area) {
        return { ...prev, content: prev.content + token }
      }
      const start = area.selectionStart ?? prev.content.length
      const end = area.selectionEnd ?? start
      const nextContent = prev.content.slice(0, start) + token + prev.content.slice(end)
      const cursor = start + token.length
      requestAnimationFrame(() => {
        area.focus()
        area.setSelectionRange(cursor, cursor)
      })
      return { ...prev, content: nextContent }
    })
  }, [])

  const clampSnippetActive = useCallback(() => {
    const s = useHubStore.getState()
    const q = s.ui.snippetQuery.trim().toLowerCase()
    const total = s.snippets.filter((item) => {
      if (s.ui.snippetPinnedOnly && !item.pinned) return false
      if (s.ui.snippetGroup !== '全部' && item.group !== s.ui.snippetGroup) return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.account ?? '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
      )
    }).length
    if (s.ui.snippetActiveIndex > total - 1) {
      useHubStore.setState((prev) => ({
        ui: { ...prev.ui, snippetActiveIndex: Math.max(0, total - 1) }
      }))
    }
  }, [])

  const submitSnippet = useCallback(async () => {
    if (!editingSnippet || savingSnippet) return
    const rawGroup = customGroupMode ? customGroupName.trim() : editingSnippet.group
    if (customGroupMode && !rawGroup) {
      pushToast('请填写新分组名称，或切回已有分组', 'error')
      return
    }
    const credentialMode = editingSnippet.kind === 'credential' || rawGroup === '账密'
    const shouldKeepExistingPassword =
      credentialMode && Boolean(editingOriginal?.hasPassword) && !draftPasswordDirty
    const payload: SnippetDraft = credentialMode
      ? {
          id: editingSnippet.id,
          kind: 'credential',
          title: editingSnippet.title,
          content: editingSnippet.content,
          account: editingSnippet.account ?? '',
          password: shouldKeepExistingPassword ? undefined : editingSnippet.password ?? '',
          group: '账密',
          pinned: editingSnippet.pinned
        }
      : {
          id: editingSnippet.id,
          kind: 'text',
          title: editingSnippet.title,
          content: editingSnippet.content,
          group: rawGroup || '未分组',
          pinned: editingSnippet.pinned
        }
    setSavingSnippet(true)
    try {
      if (await saveSnippet(payload)) {
        cancelEditSnippet()
        clampSnippetActive()
      }
    } finally {
      setSavingSnippet(false)
    }
  }, [
    editingSnippet,
    savingSnippet,
    customGroupMode,
    customGroupName,
    editingOriginal?.hasPassword,
    draftPasswordDirty,
    cancelEditSnippet,
    clampSnippetActive
  ])

  const onCopySnippet = useCallback(
    async (snippet: SnippetItem | null, raw = false, field?: SnippetCopyField) => {
      if (!snippet) return
      const targetField: SnippetCopyField | undefined =
        isCredentialLike(snippet) ? (field ?? 'account') : undefined
      const ok = await copySnippet(snippet, raw, targetField)
      if (ok && targetField) {
        markCopiedBadge(snippet.id, targetField)
      }
      if (!editingSnippetRef.current) searchRef.current?.focus()
    },
    [markCopiedBadge]
  )

  const onTogglePin = useCallback(
    async (snippet: SnippetItem) => {
      snippetFlipStateRef.current = captureFlipSnapshot(
        snippetListRef.current,
        '.snippet-row',
        reducedMotion,
        36
      )
      await saveSnippet({
        id: snippet.id,
        kind: snippet.kind ?? 'text',
        title: snippet.title,
        content: snippet.content,
        account: snippet.account,
        password: undefined,
        group: snippet.group,
        pinned: !snippet.pinned
      })
      clampSnippetActive()
    },
    [reducedMotion, clampSnippetActive]
  )

  const performDeleteSnippet = useCallback(
    async (id: string) => {
      if (deletingSnippet) return
      setDeletingSnippet(true)
      snippetFlipStateRef.current = captureFlipSnapshot(
        snippetListRef.current,
        '.snippet-row',
        reducedMotion,
        36
      )
      try {
        if (await deleteSnippet(id)) {
          if (editingSnippet?.id === id) cancelEditSnippet()
          setSnippetDeletePrompt(null)
          clampSnippetActive()
        }
      } finally {
        setDeletingSnippet(false)
      }
    },
    [deletingSnippet, reducedMotion, editingSnippet?.id, cancelEditSnippet, clampSnippetActive]
  )

  const onRequestDeleteSnippet = useCallback(
    (snippet: SnippetItem) => {
      if (snippet.pinned) {
        setSnippetDeletePrompt(snippet)
        return
      }
      void performDeleteSnippet(snippet.id)
    },
    [performDeleteSnippet]
  )

  // 同段（普通短语 / 账号）且同置顶状态内才可互换顺序，与列表上下相邻关系一致
  const samePartitionList = useCallback(
    (snippet: SnippetItem): SnippetItem[] => {
      const source = editingSnippet ? filterSnippetSections(snippets, '', '全部', false) : filteredSnippets
      const cred = isCredentialLike(snippet)
      return source.filter((item) => item.pinned === snippet.pinned && isCredentialLike(item) === cred)
    },
    [editingSnippet, snippets, filteredSnippets]
  )

  const canMoveSnippet = useCallback(
    (snippet: SnippetItem | null, delta: -1 | 1): boolean => {
      if (!snippet) return false
      const partition = samePartitionList(snippet)
      const index = partition.findIndex((item) => item.id === snippet.id)
      return index >= 0 && index + delta >= 0 && index + delta < partition.length
    },
    [samePartitionList]
  )

  const moveSnippetOrder = useCallback(
    async (snippet: SnippetItem | null, delta: -1 | 1) => {
      if (!snippet) return
      const partition = samePartitionList(snippet)
      const index = partition.findIndex((item) => item.id === snippet.id)
      const target = partition[index + delta]
      if (!target) return
      const visibleIds = (editingSnippet ? snippets : filteredSnippets).map((item) => item.id)
      snippetFlipStateRef.current = captureFlipSnapshot(
        snippetListRef.current,
        '.snippet-row',
        reducedMotion,
        36
      )
      if (await reorderVisibleSnippets(visibleIds, snippet.id, target.id)) {
        if (!editingSnippet) {
          const s = useHubStore.getState()
          const nextList = filterSnippetSections(
            s.snippets,
            s.ui.snippetQuery,
            s.ui.snippetGroup,
            s.ui.snippetPinnedOnly
          )
          const nextIdx = nextList.findIndex((item) => item.id === snippet.id)
          if (nextIdx >= 0) {
            useHubStore.setState((prev) => ({
              ui: { ...prev.ui, snippetActiveIndex: nextIdx }
            }))
          }
        }
      }
    },
    [samePartitionList, editingSnippet, snippets, filteredSnippets, reducedMotion]
  )

  /* ---------- 预览（分栏） ---------- */
  const clipEntries = useMemo<ClipHistoryEntry[]>(
    () =>
      filteredClips.map((clip) => ({
        clip,
        view: buildClipView(clip),
        broken: isImageBroken(clip)
      })),
    [filteredClips]
  )
  const snippetEntries = useMemo<SnippetListEntry[]>(
    () =>
      filteredSnippets.map((snippet) => {
        const isCred = isCredentialLike(snippet)
        return {
          snippet,
          isCred,
          url: isCred ? extractAccountUrl(snippet) : null,
          sectionStart: snippetSectionStarts.has(snippet.id)
        }
      }),
    [filteredSnippets, snippetSectionStarts]
  )

  const selectedClipEntry = isHistoryView ? clipEntries[activeIndex] ?? null : null
  const selectedClip = selectedClipEntry?.clip ?? null
  const selectedSnippetEntry = !isHistoryView ? snippetEntries[snippetActiveIndex] ?? null : null
  const selectedSnippet = selectedSnippetEntry?.snippet ?? null
  const selectedClipRef = useRef(selectedClip)
  selectedClipRef.current = selectedClip
  const selectedSnippetRef = useRef(selectedSnippet)
  selectedSnippetRef.current = selectedSnippet

  const previewSubject = useMemo<PreviewSubject | null>(() => {
    if (selectedClipEntry) {
      return {
        type: 'clip',
        id: selectedClipEntry.clip.id,
        view: selectedClipEntry.view,
        copiedAt: selectedClipEntry.clip.copiedAt,
        group: selectedClipEntry.clip.group,
        note: selectedClipEntry.clip.note,
        favorite: selectedClipEntry.clip.favorite
      }
    }
    if (selectedSnippetEntry) {
      if (selectedSnippetEntry.isCred) {
        return {
          type: 'account',
          id: selectedSnippetEntry.snippet.id,
          snippet: selectedSnippetEntry.snippet,
          url: selectedSnippetEntry.url
        }
      }
      return {
        type: 'snippet',
        id: selectedSnippetEntry.snippet.id,
        snippet: selectedSnippetEntry.snippet
      }
    }
    return null
  }, [selectedClipEntry, selectedSnippetEntry])

  // 进入详情 / 编辑 / 批量 / AI 解读，或列表为空（含搜索结果变空）时收起预览
  const previewBlocked =
    Boolean(detailClip) || Boolean(editingSnippet) || selecting || Boolean(explanation) || !previewSubject
  useEffect(() => {
    if (previewOpen && previewBlocked) setPreviewOpen(false)
  }, [previewOpen, previewBlocked])
  const previewShown = previewOpen && !previewBlocked

  // 进出分栏预览或批量模式时清掉行菜单状态（这两种模式不挂行菜单，残留的 rowMenu 会在退出后凭空弹出）
  useEffect(() => {
    setRowMenu(null)
  }, [previewShown, selecting])

  // 兜底：面板内焦点元素被卸载 / inert（预览收起、视图切换）后焦点会掉到 body，下一帧把它还给当前列表
  const panelRootRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const root = panelRootRef.current
    if (!root) return
    const onFocusOut = () =>
      requestAnimationFrame(() => {
        const ae = document.activeElement
        if (ae && ae !== document.body && ae !== document.documentElement) return
        if (document.querySelector('[data-dhl-part="clip-more-menu"]')) return
        if (!root.isConnected) return
        const list = useHubStore.getState().ui.clipboardView === 'history' ? listRef.current : snippetListRef.current
        ;(list ?? searchRef.current)?.focus({ preventScroll: true })
      })
    root.addEventListener('focusout', onFocusOut)
    return () => root.removeEventListener('focusout', onFocusOut)
  }, [])

  /** 关预览（任何路径）后把焦点还给当前列表：预览内按钮随面板 inert / 卸载，焦点否则会掉到 body，键盘与 Esc 失联 */
  const focusActiveList = useCallback(() => {
    requestAnimationFrame(() => {
      const list = useHubStore.getState().ui.clipboardView === 'history' ? listRef.current : snippetListRef.current
      ;(list ?? searchRef.current)?.focus({ preventScroll: true })
    })
  }, [])
  const closePreviewToList = useCallback(() => {
    setPreviewOpen(false)
    focusActiveList()
  }, [focusActiveList])

  const toggleClipPreview = useCallback(
    (index: number) => {
      if (previewOpenRef.current && index === useHubStore.getState().ui.activeIndex) {
        closePreviewToList()
        return
      }
      setActive(index)
      setPreviewOpen(true)
    },
    [setActive, closePreviewToList]
  )

  const setSnippetActive = useCallback((index: number) => {
    useHubStore.setState((prev) => ({ ui: { ...prev.ui, snippetActiveIndex: index } }))
  }, [])

  const toggleSnippetPreview = useCallback(
    (index: number) => {
      if (previewOpenRef.current && index === useHubStore.getState().ui.snippetActiveIndex) {
        closePreviewToList()
        return
      }
      setSnippetActive(index)
      setPreviewOpen(true)
    },
    [setSnippetActive, closePreviewToList]
  )

  /* ---------- 键盘导航 ---------- */
  const moveAndReveal = useCallback(
    (delta: number) => {
      // 直接按当前已过滤条目数步进，避免每次按键重新全量过滤 360 条记录
      if (isHistoryView) {
        const total = filteredClips.length
        if (!total) return
        const cur = useHubStore.getState().ui.activeIndex
        setActive((cur + delta + total) % total)
      } else {
        const total = filteredSnippets.length
        if (!total) return
        const cur = useHubStore.getState().ui.snippetActiveIndex
        setSnippetActive((cur + delta + total) % total)
      }
    },
    [isHistoryView, filteredClips.length, filteredSnippets.length, setActive, setSnippetActive]
  )

  const onKeydown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      // 中文输入法候选确认期间（isComposing / 229）不能把 Enter 当成复制
      if (event.nativeEvent.isComposing || event.keyCode === 229) return

      if (event.key === 'Escape') {
        event.stopPropagation()
        if (explanation) {
          returnToOriginal()
          return
        }
        if (deletePrompt) {
          setDeletePrompt(null)
          return
        }
        if (snippetDeletePrompt) {
          setSnippetDeletePrompt(null)
          return
        }
        if (previewShown) {
          closePreviewToList()
          return
        }
        if (editingSnippet) {
          cancelEditSnippet()
          return
        }
        if (selecting) {
          stopSelecting()
          return
        }
        if (detailClip) {
          void leaveDetail()
          return
        }
        closePanel()
        return
      }

      // 详情视图或短语编辑视图内由表单自身处理按键
      if (detailId || editingSnippet || selecting) return

      const activeListEl = isHistoryView ? listRef.current : snippetListRef.current
      const focusInList = isQuietListFocus(event.target, activeListEl)

      // Tab 只在焦点位于列表且预览未开时切历史 / 短语；其余保留原生 Tab（顶栏按钮、预览内按钮可达）
      if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (!focusInList || previewShown) return
        event.preventDefault()
        switchView(isHistoryView ? 'snippets' : 'history')
        // 焦点留在（新页签的）列表里，连按 Tab 可来回切
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            (isHistoryView ? snippetListRef.current : listRef.current)?.focus({ preventScroll: true })
          )
        )
        return
      }

      // 焦点在列表时直接打字：焦点交回搜索框，字符落进去；必须拦住冒泡，否则数字 1–9 会被灵动岛当成切页快捷键
      if (focusInList && (isQuietPrintableKey(event) || event.key === '/')) {
        event.stopPropagation()
        searchRef.current?.focus()
        // 「/」只用来聚焦搜索框，不输入字符
        if (event.key === '/') event.preventDefault()
        return
      }

      if (
        shouldToggleQuietPreview(event, {
          searchInput: searchRef.current,
          query: isHistoryView ? query : snippetQuery,
          navSinceTyping: navSinceTypingRef.current,
          previewOpen: previewShown
        })
      ) {
        if (!previewSubject) return
        event.preventDefault()
        if (previewShown) closePreviewToList()
        else setPreviewOpen(true)
        return
      }
      if (event.key === ' ' || event.code === 'Space') return

      if (
        !isHistoryView &&
        event.altKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        const current = filteredSnippets[snippetActiveIndex] ?? null
        if (current) {
          event.preventDefault()
          void moveSnippetOrder(current, event.key === 'ArrowUp' ? -1 : 1)
        }
        return
      }

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        navSinceTypingRef.current = true
        setKbdNavActive(true)
        moveAndReveal(event.key === 'ArrowDown' ? 1 : -1)
        // 从搜索框按方向键：焦点移进列表，之后空格开合预览、Tab 切页
        if (event.target === searchRef.current) activeListEl?.focus({ preventScroll: true })
        return
      }

      if (event.key === 'PageDown' || event.key === 'PageUp') {
        // 滚动列表：按「一屏可见行数」移动选中，选中跟随效果负责 scrollIntoView
        const list = isHistoryView ? listRef.current : snippetListRef.current
        const total = isHistoryView ? filteredClips.length : filteredSnippets.length
        if (!list || total === 0) return
        event.preventDefault()
        navSinceTypingRef.current = true
        setKbdNavActive(true)
        const step = Math.max(1, visibleListRowIndexes(list).length - 1)
        const cur = isHistoryView ? activeIndex : snippetActiveIndex
        const next = Math.min(total - 1, Math.max(0, cur + (event.key === 'PageDown' ? step : -step)))
        if (isHistoryView) setActive(next)
        else setSnippetActive(next)
        return
      }

      // Alt+1~9 序号快拷：按「当前可视区内的前 9 行」（滚动后 Alt+1 = 可视区最上面一行）
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key >= '1' &&
        event.key <= '9'
      ) {
        const slot = Number(event.key) - 1
        const visible = visibleListRowIndexes(isHistoryView ? listRef.current : snippetListRef.current)
        const idx = visible[slot]
        if (idx === undefined) return
        if (isHistoryView) {
          const clip = filteredClips[idx]
          if (clip) {
            event.preventDefault()
            event.stopPropagation()
            onCopy(clip)
          }
        } else {
          const snippet = filteredSnippets[idx]
          if (snippet) {
            event.preventDefault()
            event.stopPropagation()
            void onCopySnippet(snippet)
          }
        }
        return
      }

      if (event.key === 'Enter') {
        if (isQuietTypingTarget(event.target, searchRef.current)) return
        if (isHistoryView) {
          let clip: ClipItem | undefined
          if (query === deferredQuery) {
            clip = filteredClips[activeIndex]
          } else {
            const q = query.trim().toLowerCase()
            clip = clips.find((c) => {
              if (favoritesOnly && !c.favorite) return false
              if (group !== '全部' && c.group !== group) return false
              return !q || getClipSearchText(c).includes(q)
            })
          }
          if (!clip) return
          event.preventDefault()
          onCopy(clip)
        } else {
          const snippet =
            snippetQuery === deferredSnippetQuery
              ? filteredSnippets[snippetActiveIndex]
              : filterSnippetSections(snippets, snippetQuery, snippetGroup, snippetPinnedOnly)[0]
          if (!snippet) return
          event.preventDefault()
          if (isCredentialLike(snippet) && event.shiftKey) {
            void onCopySnippet(snippet, false, 'password')
          } else {
            void onCopySnippet(snippet)
          }
        }
      }
    },
    [
      explanation,
      returnToOriginal,
      deletePrompt,
      snippetDeletePrompt,
      previewShown,
      editingSnippet,
      cancelEditSnippet,
      selecting,
      stopSelecting,
      detailClip,
      leaveDetail,
      detailId,
      switchView,
      isHistoryView,
      query,
      deferredQuery,
      snippetQuery,
      deferredSnippetQuery,
      previewSubject,
      filteredSnippets,
      snippetActiveIndex,
      moveSnippetOrder,
      moveAndReveal,
      setActive,
      setSnippetActive,
      onCopy,
      onCopySnippet,
      filteredClips,
      activeIndex,
      clips,
      favoritesOnly,
      group,
      snippets,
      snippetGroup,
      snippetPinnedOnly
    ]
  )

  useEffect(() => {
    // 避开切页首帧动效与玻璃透镜滑动，待面板就绪后再温和聚焦搜索框。
    const timer = window.setTimeout(() => {
      const ae = document.activeElement
      if (!ae || ae === document.body || ae === document.documentElement) {
        searchRef.current?.focus({ preventScroll: true })
      }
    }, 190)
    return () => window.clearTimeout(timer)
  }, [])

  // 从详情返回列表后焦点回到搜索框
  const prevDetailIdRef = useRef(detailId)
  useEffect(() => {
    if (prevDetailIdRef.current && !detailId) {
      requestAnimationFrame(() => {
        searchRef.current?.focus()
      })
    }
    prevDetailIdRef.current = detailId
  }, [detailId])

  const openDetectedUrl = useCallback((url: string) => {
    if (!isSafeHttpUrl(url)) return
    void invokeHost('open_external_url', { url }).catch((error) => {
      pushToast(String(error), 'error')
    })
  }, [])

  const revealDetectedPath = useCallback((targetPath: string) => {
    void invokeHost('reveal_application_target', { target: targetPath }).catch((error) => {
      pushToast(String(error), 'error')
    })
  }, [])

  const copyOtpCode = useCallback((clipId: string, code: string) => {
    void invokeHost('copy_island_text', { text: code })
      .then(() => {
        setCopiedClipId(clipId)
        emitIslandSoundEvent('copy-success', { summary: `已复制验证码 ${code}`, source: 'otp' })
        if (copiedClipTimerRef.current !== null) window.clearTimeout(copiedClipTimerRef.current)
        copiedClipTimerRef.current = window.setTimeout(() => {
          setCopiedClipId((prev) => (prev === clipId ? null : prev))
          copiedClipTimerRef.current = null
        }, 1200)
      })
      .catch((error) => {
        pushToast(String(error), 'error')
      })
  }, [])

  const quickOcrClipImage = useCallback(async (clipId: string) => {
    if (ocrBusyClipIdRef.current) return
    setOcrBusyClipId(clipId)
    try {
      const res = await invokeHost<{ charCount: number }>('ocr_clipboard_image', {
        id: clipId,
        autoCopy: true
      })
      setCopiedClipId(clipId)
      emitIslandSoundEvent('copy-success', {
        summary: `已识别并复制 ${res?.charCount ?? 0} 字`,
        source: 'ocr'
      })
      if (copiedClipTimerRef.current !== null) window.clearTimeout(copiedClipTimerRef.current)
      copiedClipTimerRef.current = window.setTimeout(() => {
        setCopiedClipId((prev) => (prev === clipId ? null : prev))
        copiedClipTimerRef.current = null
      }, 1200)
    } catch (error) {
      pushToast(String(error), 'error')
    } finally {
      setOcrBusyClipId((prev) => (prev === clipId ? null : prev))
    }
  }, [])

  /* ---------- 预览面板动作 ---------- */
  const copyPreviewText = useCallback(async (text: string) => {
    try {
      await invokeHost('copy_island_text', { text })
      emitIslandSoundEvent('copy-success', { summary: '已复制', source: 'clip-preview' })
      return true
    } catch (error) {
      pushToast(String(error), 'error')
      return false
    }
  }, [])

  const previewActions = useMemo<ClipPreviewActions>(
    () => ({
      copyText: copyPreviewText,
      copyAccountField: async (snippetId, field) => {
        const snippet = useHubStore.getState().snippets.find((item) => item.id === snippetId)
        if (!snippet) return false
        const ok = await copySnippet(snippet, false, field)
        if (ok) markCopiedBadge(snippet.id, field)
        return ok
      },
      revealPassword: (snippetId) => revealSnippetPassword(snippetId),
      openUrl: openDetectedUrl,
      revealPath: revealDetectedPath,
      openImage: (clipId) => void previewImage(clipId),
      activate: () => {
        if (selectedClipRef.current) onCopy(selectedClipRef.current)
        else if (selectedSnippetRef.current) void onCopySnippet(selectedSnippetRef.current)
      }
    }),
    [
      copyPreviewText,
      markCopiedBadge,
      openDetectedUrl,
      revealDetectedPath,
      previewImage,
      onCopy,
      onCopySnippet
    ]
  )

  const closePreview = closePreviewToList

  // 验证码剩余时间：仅历史页且当前页有验证码行时每 30s 刷新
  const pageHasOtp = useMemo(
    () => clipListLive && clipEntries.some((entry) => entry.view.kind === 'otp'),
    [clipListLive, clipEntries]
  )
  useEffect(() => {
    if (!pageHasOtp) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), OTP_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [pageHasOtp])

  /* ---------- 「···」菜单 ---------- */
  const toggleFavorite = useCallback(async (clip: ClipItem) => {
    // 列表内切换收藏保留原备注（详情页草稿只在详情里提交）
    await editClip(clip, !clip.favorite, clip.note ?? '')
  }, [])

  const openClipDetail = useCallback((clip: ClipItem) => {
    setPreviewOpen(false)
    openDetail(clip.id)
  }, [])

  const historyFilterActive = group !== '全部' || favoritesOnly
  const historyMenuItems = useMemo<ClipMenuItem[]>(() => {
    const pauseItem: ClipMenuItem = {
      type: 'toggle',
      id: 'pause',
      label: '暂停记录',
      icon: 'pause',
      checked: paused,
      onToggle: (next) => void setPaused(next)
    }
    // 历史为空：不出筛选 / 批量 / 清空，只保留「暂停记录」（清空后或初次使用也能先暂停再复制敏感内容）
    if (clips.length === 0) return [pauseItem]
    const items: ClipMenuItem[] = []
    if (groups.length > 0) {
      items.push({
        type: 'radio-group',
        id: 'group',
        label: '分组',
        value: group,
        options: groupFilters.map((g) => ({ value: g, label: g })),
        onChange: setGroup
      })
    }
    items.push(
      {
        type: 'toggle',
        id: 'favorites-only',
        label: '只看收藏',
        icon: 'bookmark',
        checked: favoritesOnly,
        onToggle: (next) =>
          useHubStore.setState((prev) => ({
            ui: { ...prev.ui, favoritesOnly: next, activeIndex: 0 }
          }))
      },
      pauseItem,
      { type: 'separator', id: 'sep-actions' },
      {
        type: 'action',
        id: 'batch',
        label: selecting ? '退出批量管理' : '批量管理',
        icon: 'check',
        onSelect: () => (selecting ? stopSelecting() : setSelecting(true))
      },
      {
        type: 'action',
        id: 'clear',
        label: '清空历史',
        icon: 'trash',
        danger: true,
        confirmLabel: '再点一次确认清空',
        onSelect: () => {
          stopSelecting()
          void clearClips()
        }
      }
    )
    return items
  }, [clips.length, groups.length, group, groupFilters, favoritesOnly, paused, selecting, stopSelecting])

  const snippetFilterActive = snippetGroup !== '全部' || snippetPinnedOnly
  const headFilterLabel = isHistoryView
    ? [group !== '全部' ? group : '', favoritesOnly ? '收藏' : ''].filter(Boolean).join(' · ')
    : [snippetGroup !== '全部' ? snippetGroup : '', snippetPinnedOnly ? '置顶' : ''].filter(Boolean).join(' · ')
  // 只清筛选，保留已输入的搜索词
  const clearHeadFilter = useCallback(() => {
    useHubStore.setState((prev) => ({
      ui: isHistoryView
        ? { ...prev.ui, group: '全部', favoritesOnly: false, activeIndex: 0 }
        : { ...prev.ui, snippetGroup: '全部', snippetPinnedOnly: false, snippetActiveIndex: 0 }
    }))
  }, [isHistoryView])
  const snippetMenuItems = useMemo<ClipMenuItem[]>(() => {
    const items: ClipMenuItem[] = [
      {
        type: 'action',
        id: 'new-phrase',
        label: '新建短语',
        icon: 'plus',
        onSelect: () => openCreateSnippet('text')
      },
      {
        type: 'action',
        id: 'new-account',
        label: '新建账号',
        icon: 'key',
        onSelect: () => openCreateSnippet('credential')
      },
      { type: 'separator', id: 'sep-filter' }
    ]
    if (snippetGroups.length > 0) {
      items.push({
        type: 'radio-group',
        id: 'group',
        label: '分组',
        value: snippetGroup,
        options: snippetGroupFilters.map((g) => ({ value: g, label: g })),
        onChange: setSnippetGroup
      })
    }
    items.push({
      type: 'toggle',
      id: 'pinned-only',
      label: '只看置顶',
      icon: 'pin',
      checked: snippetPinnedOnly,
      onToggle: (next) =>
        useHubStore.setState((prev) => ({
          ui: { ...prev.ui, snippetPinnedOnly: next, snippetActiveIndex: 0 }
        }))
    })
    return items
  }, [openCreateSnippet, snippetGroups.length, snippetGroup, snippetGroupFilters, snippetPinnedOnly])

  const buildClipRowMenu = (clip: ClipItem): ClipMenuItem[] => {
    const isText = clip.kind === 'text'
    const index = clipEntries.findIndex((entry) => entry.clip.id === clip.id)
    const items: ClipMenuItem[] = [
      {
        type: 'action',
        id: 'preview',
        label: previewShown && index === activeIndex ? '收起预览' : '预览',
        icon: 'eye',
        disabled: index < 0,
        onSelect: () => {
          toggleClipPreview(index)
          focusActiveList()
        }
      },
      { type: 'action', id: 'detail', label: '详情', icon: 'info', onSelect: () => openClipDetail(clip) },
      {
        type: 'action',
        id: 'favorite',
        label: clip.favorite ? '取消收藏' : '收藏',
        icon: 'bookmark',
        onSelect: () => void toggleFavorite(clip)
      }
    ]
    if (isText) {
      items.push(
        {
          type: 'action',
          id: 'explain',
          label: 'AI 解读',
          icon: 'sparkles',
          disabled: !clip.text?.trim(),
          onSelect: () => explainClip(clip)
        },
        {
          type: 'action',
          id: 'translate',
          label: '翻译这条',
          icon: 'translate',
          onSelect: () => onTranslate(clip)
        },
        {
          type: 'action',
          id: 'save-snippet',
          label: '存为短语',
          icon: 'save',
          disabled: savingClipSnippetId === clip.id,
          onSelect: () => void onSaveAsSnippet(clip)
        }
      )
    }
    if (clip.kind === 'image') {
      const ocrBusy = ocrBusyClipId === clip.id
      items.push(
        {
          type: 'action',
          id: 'ocr',
          label: ocrBusy ? '识别中…' : '识别文字',
          icon: 'scan-text',
          disabled: isImageBroken(clip) || ocrBusy,
          onSelect: () => void quickOcrClipImage(clip.id)
        },
        {
          type: 'action',
          id: 'preview-image',
          label: '查看大图',
          icon: 'image',
          disabled: isImageBroken(clip),
          onSelect: () => void previewImage(clip.id)
        }
      )
    }
    items.push(
      { type: 'separator', id: 'sep-danger' },
      { type: 'action', id: 'delete', label: '删除', icon: 'trash', danger: true, onSelect: () => onDelete(clip) }
    )
    return items
  }

  const buildSnippetRowMenu = (snippet: SnippetItem): ClipMenuItem[] => {
    const index = snippetEntries.findIndex((entry) => entry.snippet.id === snippet.id)
    const items: ClipMenuItem[] = [
      {
        type: 'action',
        id: 'preview',
        label: previewShown && index === snippetActiveIndex ? '收起预览' : '预览',
        icon: 'eye',
        disabled: index < 0,
        onSelect: () => {
          toggleSnippetPreview(index)
          focusActiveList()
        }
      },
      {
        type: 'action',
        id: 'pin',
        label: snippet.pinned ? '取消置顶' : '置顶',
        icon: 'pin',
        onSelect: () => void onTogglePin(snippet)
      },
      { type: 'action', id: 'edit', label: '编辑', icon: 'edit', onSelect: () => openEditSnippet(snippet) }
    ]
    if (canMoveSnippet(snippet, -1)) {
      items.push({
        type: 'action',
        id: 'move-up',
        label: '上移',
        icon: 'chevron-up',
        onSelect: () => void moveSnippetOrder(snippet, -1)
      })
    }
    if (canMoveSnippet(snippet, 1)) {
      items.push({
        type: 'action',
        id: 'move-down',
        label: '下移',
        icon: 'chevron-down',
        onSelect: () => void moveSnippetOrder(snippet, 1)
      })
    }
    if (!isCredentialLike(snippet) && hasSnippetVariables(snippet.content)) {
      items.push({
        type: 'action',
        id: 'copy-raw',
        label: '原样复制',
        icon: 'copy',
        onSelect: () => void onCopySnippet(snippet, true)
      })
    }
    items.push(
      { type: 'separator', id: 'sep-danger' },
      {
        type: 'action',
        id: 'delete',
        label: '删除',
        icon: 'trash',
        danger: true,
        onSelect: () => onRequestDeleteSnippet(snippet)
      }
    )
    return items
  }

  const openRowContextMenu = (
    event: ReactMouseEvent<HTMLElement>,
    kind: RowMenuState['kind'],
    id: string,
    select: () => void
  ) => {
    event.preventDefault()
    event.stopPropagation()
    // 分栏预览（行变窄、不挂行菜单）或批量模式下不写 rowMenu，避免退出后凭空弹出旧菜单
    if (previewShown || selecting) return
    select()
    setRowMenu({ kind, id, anchor: { x: event.clientX, y: event.clientY } })
  }

  const buildClipRowMenuRef = useRef(buildClipRowMenu)
  buildClipRowMenuRef.current = buildClipRowMenu
  const buildSnippetRowMenuRef = useRef(buildSnippetRowMenu)
  buildSnippetRowMenuRef.current = buildSnippetRowMenu
  const openRowContextMenuRef = useRef(openRowContextMenu)
  openRowContextMenuRef.current = openRowContextMenu

  const getClipMenuItems = useCallback((clip: ClipItem) => buildClipRowMenuRef.current(clip), [])
  const getSnippetMenuItems = useCallback(
    (snippet: SnippetItem) => buildSnippetRowMenuRef.current(snippet),
    []
  )
  const handleClipMenuOpenChange = useCallback(
    (id: string, next: boolean) => setRowMenu(next ? { kind: 'clip', id, anchor: null } : null),
    []
  )
  const handleSnippetMenuOpenChange = useCallback(
    (id: string, next: boolean) => setRowMenu(next ? { kind: 'snippet', id, anchor: null } : null),
    []
  )
  const handleClipContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLElement>, clipId: string, index: number) =>
      openRowContextMenuRef.current(e, 'clip', clipId, () => setActive(index)),
    [setActive]
  )
  const handleSnippetContextMenu = useCallback(
    (e: ReactMouseEvent<HTMLElement>, snippetId: string, index: number) =>
      openRowContextMenuRef.current(e, 'snippet', snippetId, () => setSnippetActive(index)),
    [setSnippetActive]
  )
  const handleActivateClip = useCallback(
    (index: number, clip: ClipItem, broken: boolean) => {
      setActive(index)
      if (!broken) onCopy(clip)
    },
    [setActive, onCopy]
  )
  const handleActivateSnippet = useCallback(
    (index: number, snippet: SnippetItem) => {
      setSnippetActive(index)
      void onCopySnippet(snippet)
    },
    [setSnippetActive, onCopySnippet]
  )
  const handleCopyAccountField = useCallback(
    (snippet: SnippetItem, field: 'account' | 'password') => {
      void onCopySnippet(snippet, false, field)
    },
    [onCopySnippet]
  )
  const handleOpenImage = useCallback(
    (clipId: string) => {
      void previewImage(clipId)
    },
    [previewImage]
  )
  const handlePinImage = useCallback(
    (clipId: string) => {
      void pinImage(clipId)
    },
    [pinImage]
  )
  const handleListPointerMove = useCallback(() => {
    if (kbdNavActiveRef.current) setKbdNavActive(false)
  }, [])

  // 灵动岛左上角实时状态：正在记录 / 已暂停
  useEffect(() => {
    setIslandPageStatus(
      'clipboard',
      paused ? '已暂停记录' : `正在记录 · ${clips.length} 条`,
      paused ? '已暂停' : '记录中'
    )
  }, [paused, clips.length])

  const presenceInitial = reducedMotion ? false : { opacity: 0, y: -4 }
  const presenceAnimate = { opacity: 1, y: 0 }
  const presenceExit = reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }
  const presenceTransition = reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition

  const showingList = !detailClip && !editingSnippet
  const inputWellCls =
    'lg-glass-input w-full h-7 px-2.5 rounded-control text-xs text-ink placeholder:text-ink-3 outline-none transition-colors duration-[var(--dur-fast)]'

  return (
    <div
      ref={panelRootRef}
      data-dhl-part="clipboard-panel"
      className="pop clipboard-pop quiet-calm relative flex flex-1 h-full min-h-0 w-full min-w-0 flex-col gap-2 overflow-hidden p-0 text-ink"
      role={embedded ? 'region' : 'dialog'}
      aria-label={isHistoryView ? '剪贴板历史' : '常用短语'}
      onKeyDown={onKeydown}
    >
      {/* 页头：页签靠左；搜索、「新建」、本页「···」靠右，同一行 */}
      {showingList && (
        <div data-fx-fixed="true" className="dhl-page-toolbar clip-toolbar clip-head">
          <SlidingTabs
            activeKey={clipboardView}
            ariaLabel="剪贴板功能切换"
            className="clip-tabs quiet-tabs"
            measureKey={islandScale}
          >
            <button
              className={`mode-tab dhl-tab-text${isHistoryView ? ' is-active is-on' : ''}`}
              type="button"
              role="tab"
              data-dhl-part="tab-item"
              data-active={isHistoryView ? 'true' : 'false'}
              aria-selected={isHistoryView}
              onClick={() => switchView('history')}
            >
              历史
            </button>
            <button
              className={`mode-tab dhl-tab-text${!isHistoryView ? ' is-active is-on' : ''}`}
              type="button"
              role="tab"
              data-dhl-part="tab-item"
              data-active={!isHistoryView ? 'true' : 'false'}
              aria-selected={!isHistoryView}
              onClick={() => switchView('snippets')}
            >
              短语
            </button>
          </SlidingTabs>

          {headFilterLabel ? (
            <button
              type="button"
              className="clip-filter-chip"
              aria-label={`正在筛选「${headFilterLabel}」，点击清除`}
              title="清除筛选"
              onClick={clearHeadFilter}
            >
              <span className="min-w-0 truncate">{headFilterLabel}</span>
              <Icon name="close" size={10} stroke={2} />
            </button>
          ) : null}

          <div className="clip-search-box" data-dhl-part="search">
            <Icon className="clip-head-search-icon" name="search" size={14} />
            <input
              ref={searchRef}
              className="dhl-bare-input clip-head-input"
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder={isHistoryView ? '搜索剪贴记录' : '搜索短语和账号'}
              aria-label={isHistoryView ? '搜索剪贴板历史' : '搜索常用短语'}
              value={isHistoryView ? query : snippetQuery}
              onChange={onInput}
            />
            {(isHistoryView ? query : snippetQuery) && (
              <QuietRowButton
                icon="close"
                iconOnly
                className="clip-head-clear"
                aria-label="清除搜索"
                onClick={onClear}
              />
            )}
          </div>

          {!isHistoryView && (
            <RbSpecularButton
              variant="ghost"
              size="md"
              className="clip-head-qb quiet-head-btn"
              aria-label="新建常用短语"
              leadingIcon={<Icon name="plus" size={14} />}
              onClick={() => openCreateSnippet()}
            >
              <span>新建</span>
            </RbSpecularButton>
          )}

          {isHistoryView ? (
            <ClipMoreMenu
              variant="toolbar"
              ariaLabel="历史记录更多操作"
              className="quiet-head-btn"
              items={historyMenuItems}
              active={historyFilterActive || paused}
            />
          ) : (
            <ClipMoreMenu
              variant="toolbar"
              ariaLabel="常用短语更多操作"
              className="quiet-head-btn"
              items={snippetMenuItems}
              active={snippetFilterActive}
            />
          )}
        </div>
      )}

      {/* ==================== 分支一/二：历史记录与常用短语（翻页视角逐行错峰） ==================== */}
      <div ref={viewBodyRef} className="clip-view-body flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
      {isHistoryView ? (
        <>
          <GsapPresence
            initial={presenceInitial}
            animate={presenceAnimate}
            exit={presenceExit}
            transition={presenceTransition}
          >
            {!detailClip && selecting && (
              <div
                key="selection-actions"
                className="col-span-full flex flex-none flex-wrap items-center gap-1.5 px-3 py-2 rounded-card lg-glass-card text-xs text-ink-2"
                role="group"
                aria-label="批量选择操作"
              >
                <RbSpringCheck
                  size={15}
                  label={`全选（${filteredClips.length}）`}
                  checked={allFilteredSelected}
                  disabled={filteredClips.length === 0}
                  onChange={(next) => toggleAllFilteredSelected(next)}
                />
                <UiButton variant="secondary" size="sm" onClick={stopSelecting}>
                  取消
                </UiButton>
                <span className="flex-1" />
                <RbHoldButton
                  holdDurationMs={700}
                  variant="verb-danger"
                  size="sm"
                  ariaLabel="长按清空全部剪贴板历史"
                  onHold={() => {
                    stopSelecting()
                    void clearClips()
                  }}
                >
                  长按清空
                </RbHoldButton>
                <UiButton
                  variant="danger"
                  size="sm"
                  disabled={!selectedIds.size}
                  onClick={() => prepareDeletion([...selectedIds])}
                >
                  <span className="tabular-nums">删除已选（{selectedIds.size}）</span>
                </UiButton>
              </div>
            )}
          </GsapPresence>

          <GsapPresence
            initial={presenceInitial}
            animate={presenceAnimate}
            exit={presenceExit}
            transition={presenceTransition}
          >
            {deletePrompt && (
              <div
                key="delete-prompt"
                className="col-span-full flex flex-none flex-wrap items-center gap-2 px-3 py-2 rounded-card bg-danger-weak border border-danger/25 text-xs text-ink"
                role="alert"
              >
                <span className="flex-1 min-w-[140px] tabular-nums">
                  删除 {deletePrompt.ids.length} 条记录
                  {deletePrompt.favorites > 0 && (
                    <span className="text-danger">（含 {deletePrompt.favorites} 条收藏）</span>
                  )}
                  ？
                </span>
                <UiButton
                  variant="danger"
                  size="sm"
                  disabled={deleting}
                  onClick={() => void confirmDeletion()}
                >
                  确认删除
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="sm"
                  disabled={deleting}
                  onClick={() => setDeletePrompt(null)}
                >
                  取消
                </UiButton>
              </div>
            )}
          </GsapPresence>

          {detailClip && explanation ? (
            <section className="flex flex-1 min-h-0 flex-col gap-2" aria-label="AI 解读">
              <div className="dhl-page-toolbar flex items-center justify-between gap-2 pb-2 border-b border-line">
                <h3
                  ref={explanationHeadingRef}
                  className="m-0 text-sm font-semibold text-ink outline-none"
                  tabIndex={-1}
                >
                  AI 解读
                </h3>
                <UiButton
                  variant="secondary"
                  size="sm"
                  leadingIcon={<Icon name="back" size={13} />}
                  onClick={returnToOriginal}
                >
                  返回原文
                </UiButton>
              </div>
              <div
                className="scroll-y flex-1 min-h-[160px] max-h-[340px] overflow-y-auto p-3 rounded-card bg-[var(--glass-chip-bg)] border border-line shadow-[var(--well-shadow)] flex flex-col gap-3 text-sm leading-relaxed text-ink outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
                tabIndex={0}
                aria-label="解释内容"
              >
                {explanation.result && (
                  <p className="m-0 whitespace-pre-wrap break-words" role="status">
                    {explanation.result}
                  </p>
                )}
                {explanation.answer && (
                  <div className="pt-2.5 border-t border-line flex flex-col gap-1.5">
                    <h4
                      ref={followUpHeadingRef}
                      className="m-0 text-xs font-semibold text-accent-ink outline-none"
                      tabIndex={-1}
                    >
                      {explanation.question}
                    </h4>
                    <p className="m-0 whitespace-pre-wrap break-words">{explanation.answer}</p>
                  </div>
                )}
                {explanation.busy && (
                  <p
                    className="reading-status m-0 inline-flex items-center gap-2 text-xs text-ink-3"
                    role="status"
                  >
                    {explanation.result ? '正在回答追问…' : '正在解读这段文字…'}
                  </p>
                )}
                {explanation.error && (
                  <p className="m-0 text-xs text-danger" role="alert">
                    {explanation.error}
                  </p>
                )}
                {explanation.error && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!explanation.result && (
                      <UiButton
                        variant="secondary"
                        size="sm"
                        onClick={() => void submitExplanation()}
                      >
                        重试
                      </UiButton>
                    )}
                    <UiButton
                      variant="secondary"
                      size="sm"
                      onClick={() => openSettings('translation')}
                    >
                      打开模型设置
                    </UiButton>
                  </div>
                )}
              </div>
              {explanation.result && !explanation.answer && (
                <form
                  className="flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submitExplanation()
                  }}
                >
                  <input
                    className={`${inputWellCls} flex-1 min-w-0`}
                    value={explanation.draft}
                    aria-label="针对这段内容追问"
                    placeholder="针对这段内容追问一句"
                    disabled={explanation.busy}
                    onChange={(e) => setExplanationDraft(e.target.value)}
                  />
                  <UiButton
                    variant="primary"
                    size="md"
                    type="submit"
                    disabled={explanation.busy || !explanation.draft.trim()}
                  >
                    发送追问
                  </UiButton>
                </form>
              )}
            </section>
          ) : detailClip ? (
            <section className="flex flex-1 min-h-0 flex-col gap-2" aria-label="记录详情">
              <div className="dhl-page-toolbar flex items-center justify-between gap-2 pb-2 border-b border-line">
                <UiButton
                  variant="secondary"
                  size="sm"
                  leadingIcon={<Icon name="back" size={13} />}
                  onClick={() => void leaveDetail()}
                >
                  <span>返回列表</span>
                </UiButton>
                <span className="text-xs text-ink-3 tabular-nums">
                  {detailClip.group} · {relativeTime(detailClip.copiedAt)}
                </span>
              </div>

              {detailClip.kind === 'text' && (
                <div
                  className="flex flex-wrap items-center gap-2 text-xs text-ink-2"
                  aria-label="开发预览选项"
                >
                  <div className="inline-flex items-center gap-1" role="group" aria-label="文本预览方式">
                    <UiButton
                      variant="secondary"
                      size="sm"
                      pill
                      active={!formattedView}
                      aria-pressed={!formattedView}
                      onClick={showOriginal}
                    >
                      原文
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      size="sm"
                      pill
                      active={formattedView}
                      aria-pressed={formattedView}
                      onClick={showFormattedJson}
                    >
                      JSON 格式化
                    </UiButton>
                  </div>
                  <UiButton
                    ref={explanationButtonRef}
                    variant="secondary"
                    size="sm"
                    disabled={!detailClip.text?.trim()}
                    title="用已配置的模型解读这段文字"
                    onClick={() => explainClip(detailClip)}
                  >
                    AI 解读
                  </UiButton>
                  <label className="inline-flex items-center gap-1 cursor-pointer select-none">
                    <input
                      className="accent-[var(--accent)]"
                      checked={showLineNumbers}
                      type="checkbox"
                      onChange={(e) => setShowLineNumbers(e.target.checked)}
                    />
                    行号
                  </label>
                  <label className="inline-flex items-center gap-1 cursor-pointer select-none">
                    <input
                      className="accent-[var(--accent)]"
                      checked={wrapLines}
                      type="checkbox"
                      onChange={(e) => setWrapLines(e.target.checked)}
                    />
                    自动换行
                  </label>
                </div>
              )}
              {formatError && (
                <p className="m-0 text-xs text-danger" role="status">
                  {formatError}
                </p>
              )}

              <div
                ref={clipDetailScrollRef}
                className={[
                  'scroll-y flex-1 min-h-[140px] max-h-[260px] rounded-card bg-[var(--glass-chip-bg)] border border-line shadow-[var(--well-shadow)] outline-none',
                  detailClip.kind === 'text'
                    ? !wrapLines
                      ? 'overflow-auto p-3 font-mono text-xs leading-relaxed text-ink'
                      : 'overflow-y-auto overflow-x-hidden p-3 font-mono text-xs leading-relaxed text-ink'
                    : 'overflow-y-auto p-3 flex items-center justify-center'
                ].join(' ')}
                tabIndex={detailClip.kind === 'text' ? 0 : undefined}
                aria-label={detailClip.kind === 'text' ? '代码预览' : undefined}
              >
                {detailClip.kind === 'image' ? (
                  isImageBroken(detailClip) ? (
                    <div className="flex flex-col items-center justify-center gap-1.5 py-6 text-center text-ink-3">
                      <Icon name="image" size={22} />
                      <p className="m-0 text-sm font-medium text-ink-2">图片文件已缺失</p>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="block p-0 border-0 bg-transparent rounded-control cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]"
                      aria-label="打开独立图片预览窗口"
                      onClick={() => void previewImage(detailClip.id)}
                    >
                      <img
                        className="max-w-full max-h-[230px] rounded-control object-contain block"
                        src={detailClip.imageUrl}
                        decoding="async"
                        alt={`剪贴板图片 ${detailClip.width ?? 0} × ${detailClip.height ?? 0}`}
                      />
                    </button>
                  )
                ) : (
                  <div
                    className={[
                      'code-lines flex flex-col gap-[1px]',
                      showLineNumbers ? 'numbered' : '',
                      !wrapLines ? 'w-max min-w-full' : 'w-full'
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    style={
                      {
                        '--line-number-width': `${String(previewLines.length).length + 1}ch`
                      } as CSSProperties
                    }
                  >
                    {previewLines.map((line, index) => (
                      <div key={index} className="code-line grid items-baseline">
                        {showLineNumbers && (
                          <span
                            className="line-number select-none text-right text-ink-3 tabular-nums"
                            data-line={index + 1}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className={
                            wrapLines
                              ? 'whitespace-pre-wrap break-all'
                              : 'whitespace-pre'
                          }
                        >
                          {line}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <input
                  className={`${inputWellCls} flex-1 min-w-0`}
                  value={noteDraft}
                  maxLength={200}
                  aria-label="剪贴板备注"
                  placeholder="添加备注，回车或返回自动保存（最多 200 字）"
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => handleNoteKeydown(e, detailClip)}
                  onBlur={() => void autoSaveNoteIfDirty(detailClip)}
                />
                <UiButton
                  variant="secondary"
                  size="md"
                  disabled={savingNote || noteDraft.trim() === (detailClip.note ?? '')}
                  onClick={() => void saveNote(detailClip)}
                >
                  保存备注
                </UiButton>
                <UiButton
                  variant="secondary"
                  size="md"
                  active={Boolean(detailClip.favorite)}
                  disabled={savingNote}
                  aria-pressed={Boolean(detailClip.favorite)}
                  onClick={() => void saveNote(detailClip, !detailClip.favorite)}
                >
                  {detailClip.favorite ? '取消收藏' : '收藏'}
                </UiButton>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-line">
                <ThemedSelect
                  className="min-w-[104px]"
                  size="sm"
                  value={detailClip.group}
                  options={clipGroupOptions}
                  ariaLabel="记录分组"
                  onChange={(val) => void assignClipGroup(detailClip.id, String(val))}
                />
                <UiButton
                  variant="danger"
                  size="md"
                  onClick={() => onDelete(detailClip)}
                >
                  删除
                </UiButton>
                <span className="flex-1" />
                {detailClip.kind === 'image' && (
                  <>
                    <UiButton
                      variant="secondary"
                      size="md"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void runClipboardOcr(detailClip.id)}
                    >
                      识别文字
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      size="md"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void pinImage(detailClip.id)}
                    >
                      贴图
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      size="md"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void previewImage(detailClip.id)}
                    >
                      查看大图
                    </UiButton>
                  </>
                )}
                {detailClip.kind === 'text' && (
                  <>
                    <UiButton
                      variant="secondary"
                      size="md"
                      disabled={savingClipSnippetId === detailClip.id}
                      onClick={() => void onSaveAsSnippet(detailClip)}
                    >
                      存为短语
                    </UiButton>
                    <UiButton
                      variant="secondary"
                      size="md"
                      onClick={() => onTranslate(detailClip)}
                    >
                      翻译这条
                    </UiButton>
                    {formattedView && formattedText !== null && (
                      <UiButton variant="secondary" size="md" onClick={onCopyFormatted}>
                        复制格式化结果
                      </UiButton>
                    )}
                  </>
                )}
                <UiButton
                  variant="primary"
                  size="md"
                  disabled={isImageBroken(detailClip)}
                  onClick={() => onCopy(detailClip)}
                >
                  {detailClip.kind === 'text' ? '复制原文' : '复制'}
                </UiButton>
              </div>
            </section>
          ) : (
            <>
              {paused && (
                <div
                  className="col-span-full flex flex-none items-center gap-2 px-3 py-1.5 rounded-card bg-warning-weak border border-warning/30 text-xs text-ink"
                  role="status"
                >
                  <Icon className="shrink-0 text-warning" name="pause" size={13} />
                  <span className="flex-1">已暂停记录</span>
                  <UiButton
                    variant="secondary"
                    size="sm"
                    onClick={onTogglePause}
                  >
                    恢复记录
                  </UiButton>
                </div>
              )}

              <div ref={clipStageRef} className="clip-stage relative flex min-h-0 flex-1 flex-col overflow-hidden">
              {clips.length === 0 ? (
                <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
                  <ClipEmptyState
                      variant={paused ? 'paused' : 'history'}
                      onGoSnippets={() => switchView('snippets')}
                    />
                </div>
              ) : filteredClips.length === 0 ? (
                <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
                  <ClipEmptyState variant="search" onClearSearch={clearHistoryFilters} />
                </div>
              ) : (
                <ClipPreviewLayout
                  mode="overlay"
                  open={previewShown}
                  reducedMotion={reducedMotion}
                  list={
                    <MemoClipHistoryList
                      listRef={listRef}
                      entries={clipEntries}
                      scopeKey={`${favoritesOnly ? 1 : 0}|${group}|${deferredQuery}`}
                      activeIndex={activeIndex}
                      previewShown={previewShown}
                      kbdNavActive={kbdNavActive}
                      selecting={selecting}
                      selectedIds={selectedIds}
                      deletingIds={clipElasticDelete.deletingIds}
                      copiedClipId={copiedClipId}
                      rowMenu={rowMenu}
                      now={now}
                      reducedMotion={reducedMotion}
                      onFrameScroll={handleClipFrameScroll}
                      viewportCheckRef={clipViewportCheckRef}
                      onPointerMove={handleListPointerMove}
                      onActivateClip={handleActivateClip}
                      onTogglePreview={toggleClipPreview}
                      onContextMenu={handleClipContextMenu}
                      onOpenImage={handleOpenImage}
                      onCopyOtp={copyOtpCode}
                      onOpenUrl={openDetectedUrl}
                      onRevealPath={revealDetectedPath}
                      onPinImage={handlePinImage}
                      getMenuItems={getClipMenuItems}
                      onMenuOpenChange={handleClipMenuOpenChange}
                      onToggleBatch={toggleSelected}
                    />
                  }
                  preview={
                    previewShown && previewSubject ? (
                      <ClipPreviewPanel
                        subject={previewSubject}
                        mode="overlay"
                        primaryLabel="复制"
                        actions={previewActions}
                        onClose={closePreview}
                        now={now}
                      />
                    ) : null
                  }
                />
              )}
              </div>
            </>
          )}
        </>
      ) : editingSnippet ? (
        /* ==================== 分支二：新建 / 编辑常用短语 ==================== */
        <section className="flex flex-1 min-h-0 flex-col gap-2" aria-label="编辑常用短语">
          <div className="dhl-page-toolbar flex items-center justify-between gap-2 pb-2 border-b border-line">
            <UiButton
              variant="secondary"
              size="sm"
              leadingIcon={<Icon name="back" size={13} />}
              onClick={cancelEditSnippet}
            >
              <span>返回常用短语</span>
            </UiButton>
            <span className="text-xs font-medium text-ink-3">
              {editingSnippet.id
                ? isEditingCredential
                  ? '编辑账密'
                  : '编辑模板'
                : isEditingCredential
                  ? '新建账密'
                  : '新建模板'}
            </span>
          </div>

          <div
            ref={snippetEditScrollRef}
            className="scroll-y flex-1 min-h-0 max-h-[380px] overflow-y-auto pr-1 flex flex-col gap-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-2">类型</span>
              <div
                className="seg dhl-seg dhl-seg-sm"
                role="radiogroup"
                aria-label="短语类型"
              >
                <button
                  className={`seg-item gap-1${!isEditingCredential ? ' is-on is-active' : ''}`}
                  type="button"
                  role="radio"
                  aria-checked={!isEditingCredential}
                  onClick={() => switchDraftKind('text')}
                >
                  普通短语
                </button>
                <button
                  className={`seg-item gap-1${isEditingCredential ? ' is-on is-active' : ''}`}
                  type="button"
                  role="radio"
                  aria-checked={isEditingCredential}
                  onClick={() => switchDraftKind('credential')}
                >
                  <Icon name="key" size={12} />
                  <span>账密</span>
                </button>
              </div>
            </div>

            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-ink-2">
                {isEditingCredential ? '账密名称' : '短语标题'}
              </span>
              <input
                ref={snippetTitleRef}
                value={editingSnippet.title}
                className={inputWellCls}
                type="text"
                maxLength={80}
                spellCheck={false}
                placeholder={
                  isEditingCredential
                    ? '例如：公司邮箱、测试服务器、GitHub 账号'
                    : '例如：研发日报抬头、收件地址、常用命令'
                }
                onChange={(e) =>
                  setEditingSnippet((prev) => (prev ? { ...prev, title: e.target.value } : prev))
                }
              />
            </label>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-ink-2">
                  {isEditingCredential ? '类别' : '分组'}
                </span>
                {isEditingCredential ? (
                  <span className="inline-flex items-center px-2 py-0.5 rounded-chip bg-accent-weak text-accent-ink text-xs font-medium">
                    账密（内置）
                  </span>
                ) : !customGroupMode ? (
                  <>
                    <ThemedSelect
                      value={editingSnippet.group}
                      className="min-w-[104px]"
                      size="sm"
                      options={snippetGroupOptions}
                      ariaLabel="常用短语分组"
                      onChange={(val) => {
                        const nextGroup = String(val)
                        if (nextGroup === '账密') {
                          switchDraftKind('credential')
                        } else {
                          setEditingSnippet((prev) =>
                            prev ? { ...prev, group: nextGroup } : prev
                          )
                        }
                      }}
                    />
                    <UiButton
                      variant="secondary"
                      size="sm"
                      onClick={() => {
                        setCustomGroupMode(true)
                        setCustomGroupName('')
                      }}
                    >
                      + 新分组
                    </UiButton>
                  </>
                ) : (
                  <>
                    <input
                      value={customGroupName}
                      className="lg-glass-input w-[130px] h-7 px-2 rounded-control text-xs text-ink placeholder:text-ink-3"
                      type="text"
                      maxLength={40}
                      placeholder="输入新分组名"
                      aria-label="新分组名称"
                      onChange={(e) => setCustomGroupName(e.target.value)}
                    />
                    <UiButton
                      variant="secondary"
                      size="sm"
                      onClick={() => setCustomGroupMode(false)}
                    >
                      选已有
                    </UiButton>
                  </>
                )}
              </div>

              <label className="inline-flex items-center gap-1.5 text-xs text-ink-2 cursor-pointer select-none">
                <input
                  className="accent-[var(--accent)]"
                  checked={editingSnippet.pinned}
                  type="checkbox"
                  onChange={(e) =>
                    setEditingSnippet((prev) =>
                      prev ? { ...prev, pinned: e.target.checked } : prev
                    )
                  }
                />
                <span>{isEditingCredential ? '置顶此账密' : '置顶此短语'}</span>
              </label>
            </div>

            {isEditingCredential ? (
              <>
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-ink-2">账号</span>
                  <input
                    ref={snippetAccountRef}
                    value={editingSnippet.account ?? ''}
                    className={inputWellCls}
                    type="text"
                    maxLength={300}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="输入登录账号、用户名或邮箱"
                    onChange={(e) =>
                      setEditingSnippet((prev) =>
                        prev ? { ...prev, account: e.target.value } : prev
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault()
                    }}
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="flex items-center gap-2 text-xs font-medium text-ink-2">
                    密码
                    {loadingDraftPassword && (
                      <span className="font-normal text-ink-3">正在读取已保存密码…</span>
                    )}
                  </span>
                  <div className="relative flex items-center">
                    <input
                      value={editingSnippet.password ?? ''}
                      className={`${inputWellCls} pr-9 font-mono`}
                      type={showDraftPassword ? 'text' : 'password'}
                      maxLength={1000}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder={
                        editingOriginal?.hasPassword
                          ? '输入新密码（留空或保持现状将保留原密码）'
                          : '输入登录密码'
                      }
                      onChange={(e) => {
                        // 用户主动输入新密码时作废在途旧密码回填请求，避免覆盖新输入。
                        revealPasswordSeqRef.current += 1
                        setLoadingDraftPassword(false)
                        setDraftPasswordDirty(true)
                        setDraftPasswordError('')
                        setEditingSnippet((prev) =>
                          prev ? { ...prev, password: e.target.value } : prev
                        )
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          void submitSnippet()
                        }
                      }}
                    />
                    <UiButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      className="absolute right-0.5"
                      aria-pressed={showDraftPassword}
                      aria-label={showDraftPassword ? '隐藏密码' : '显示密码'}
                      title={showDraftPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowDraftPassword((prev) => !prev)}
                    >
                      <Icon name={showDraftPassword ? 'eye-off' : 'eye'} size={14} />
                    </UiButton>
                  </div>
                  {draftPasswordError && (
                    <p className="m-0 text-xs text-danger" role="status">
                      {draftPasswordError}
                    </p>
                  )}
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-ink-2">备注（可选）</span>
                  <input
                    value={editingSnippet.content}
                    className={inputWellCls}
                    type="text"
                    maxLength={500}
                    spellCheck={false}
                    placeholder="例如：系统地址、环境说明（不建议写明文口令）"
                    onChange={(e) =>
                      setEditingSnippet((prev) =>
                        prev ? { ...prev, content: e.target.value } : prev
                      )
                    }
                  />
                </label>

              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="插入动态占位符">
                  <span className="text-xs text-ink-3 mr-0.5">插入变量：</span>
                  {variablePresets.map((preset) => (
                    <UiButton
                      key={preset.token}
                      variant="secondary"
                      size="sm"
                      pill
                      title={preset.title}
                      onClick={() => insertVariable(preset.token)}
                    >
                      + {preset.label}
                    </UiButton>
                  ))}
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-ink-2">短语内容</span>
                  <textarea
                    ref={snippetBodyRef}
                    value={editingSnippet.content}
                    className="lg-glass-input w-full min-h-[96px] p-2.5 rounded-card text-sm leading-relaxed text-ink placeholder:text-ink-3 resize-y"
                    rows={4}
                    maxLength={20000}
                    spellCheck={false}
                    placeholder="输入短语正文…"
                    onChange={(e) =>
                      setEditingSnippet((prev) =>
                        prev ? { ...prev, content: e.target.value } : prev
                      )
                    }
                  />
                </label>

                {draftHasVariables && (
                  <div
                    className="p-2.5 rounded-card lg-glass-card flex flex-col gap-1"
                    role="status"
                  >
                    <div className="text-meta font-medium text-ink-3">动态拼装实时预览</div>
                    <SnippetDraftLivePreview content={editingSnippet?.content ?? ''} />
                  </div>
                )}
              </>
            )}
          </div>
          <RbGradualBlur scrollRef={snippetEditScrollRef} />

          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-line">
            {editingOriginal && (
              <>
                <UiButton
                  variant="danger"
                  size="md"
                  disabled={deletingSnippet}
                  onClick={() => void performDeleteSnippet(editingOriginal.id)}
                >
                  删除
                </UiButton>
                {canMoveSnippet(editingOriginal, -1) && (
                  <UiButton
                    variant="secondary"
                    size="md"
                    onClick={() => void moveSnippetOrder(editingOriginal, -1)}
                  >
                    上移
                  </UiButton>
                )}
                {canMoveSnippet(editingOriginal, 1) && (
                  <UiButton
                    variant="secondary"
                    size="md"
                    onClick={() => void moveSnippetOrder(editingOriginal, 1)}
                  >
                    下移
                  </UiButton>
                )}
                {!isEditingCredential && hasSnippetVariables(editingOriginal.content) && (
                  <UiButton
                    variant="secondary"
                    size="md"
                    title="不展开变量，复制原始模板花括号"
                    onClick={() => void onCopySnippet(editingOriginal, true)}
                  >
                    原样复制
                  </UiButton>
                )}
              </>
            )}
            <span className="flex-1" />
            <UiButton variant="secondary" size="md" onClick={cancelEditSnippet}>
              取消
            </UiButton>
            <UiButton
              variant="primary"
              size="md"
              loading={savingSnippet}
              disabled={!canSubmitSnippet}
              onClick={() => void submitSnippet()}
            >
              {savingSnippet ? '保存中…' : isEditingCredential ? '保存账密' : '保存短语'}
            </UiButton>
          </div>
        </section>
      ) : (
        /* ==================== 分支二：常用短语列表视图 ==================== */
        <>
          {snippetDeletePrompt && (
            <div
              className="col-span-full flex flex-none flex-wrap items-center gap-2 px-3 py-2 rounded-card bg-danger-weak border border-danger/25 text-xs text-ink"
              role="alert"
            >
              <span className="flex-1 min-w-[140px]">
                删除置顶短语「{snippetDeletePrompt.title}」？
              </span>
              <UiButton
                variant="danger"
                size="sm"
                disabled={deletingSnippet}
                onClick={() => void performDeleteSnippet(snippetDeletePrompt.id)}
              >
                确认删除
              </UiButton>
              <UiButton
                variant="secondary"
                size="sm"
                disabled={deletingSnippet}
                onClick={() => setSnippetDeletePrompt(null)}
              >
                取消
              </UiButton>
            </div>
          )}

          <div ref={snippetStageRef} className="clip-stage flex min-h-0 flex-1 flex-col overflow-hidden">
          {snippets.length === 0 ? (
            <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
              <ClipEmptyState variant="snippets" onCreateSnippet={() => openCreateSnippet()} />
            </div>
          ) : filteredSnippets.length === 0 ? (
            <div data-fx-row="item" className="flex min-h-0 flex-1 flex-col">
              <ClipEmptyState variant="search" onClearSearch={clearSnippetFilters} />
            </div>
          ) : (
            <ClipPreviewLayout
              mode="overlay"
              open={previewShown}
              reducedMotion={reducedMotion}
              list={
                <MemoSnippetList
                  snippetListRef={snippetListRef}
                  entries={snippetEntries}
                  snippetActiveIndex={snippetActiveIndex}
                  previewShown={previewShown}
                  kbdNavActive={kbdNavActive}
                  copiedBadgeKey={copiedBadgeKey}
                  rowMenu={rowMenu}
                  onScroll={handleSnippetListScroll}
                  onPointerMove={handleListPointerMove}
                  onActivateSnippet={handleActivateSnippet}
                  onTogglePreview={toggleSnippetPreview}
                  onContextMenu={handleSnippetContextMenu}
                  onCopyAccountField={handleCopyAccountField}
                  getMenuItems={getSnippetMenuItems}
                  onMenuOpenChange={handleSnippetMenuOpenChange}
                />
              }
              preview={
                previewShown && previewSubject ? (
                  <ClipPreviewPanel
                    subject={previewSubject}
                    mode="overlay"
                    primaryLabel="复制"
                    actions={previewActions}
                    onClose={closePreview}
                  />
                ) : null
              }
            />
          )}
          </div>
        </>
      )}
      </div>
      {detailClip && !explanation ? <RbGradualBlur scrollRef={clipDetailScrollRef} /> : null}
    </div>
  )
}

export default ClipboardPopover
