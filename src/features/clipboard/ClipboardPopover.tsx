import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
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
import { OverflowTooltip } from '@/components/OverflowTooltip'
import OverflowChipBar from '@/components/OverflowChipBar'
import {
  PagedStrip,
  useContainerPageSize,
  usePagedItems,
  useVariableHeightPagedItems
} from '@/components/PagedStrip'
import { formatScrollDateGroup, ScrollGroupBubble } from '@/components/ScrollGroupBubble'
import { isFilePathLike, smartTruncatePath } from '@/lib/smartTruncate'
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
import {
  captureFlipSnapshot,
  Flip,
  gsap,
  playFlipSnapshot
} from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import { clipSummary, relativeTime } from '@/lib/format'
import type {
  ClipItem,
  SnippetCopyField,
  SnippetDraft,
  SnippetItem,
  SnippetKind
} from '@/lib/desktop/types'
import { formatJson } from './format-json'
import { useErrorExplanation } from './error-explanation'
import {
  detectClipSmartKind,
  isSafeHttpUrl,
  type ClipSmartMatch
} from './clipSmartDetect'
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
  moveActive,
  moveSnippetActive,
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

/** 智能识别剪贴板内容类型：色值、验证码、网址、本地路径、JSON 或代码片段（委托共享纯逻辑）。 */
const clipKindCache = new WeakMap<
  ClipItem,
  { text: string | undefined; info: ClipSmartMatch | null }
>()

function inspectClipKind(clip: ClipItem): ClipSmartMatch | null {
  if (clip.kind !== 'text' || !clip.text) return null
  const cached = clipKindCache.get(clip)
  if (cached && cached.text === clip.text) return cached.info
  const info = detectClipSmartKind(clip.text)
  clipKindCache.set(clip, { text: clip.text, info })
  return info
}

function clipBadgeStyle(clip: ClipItem): { tag: string; background: string; color: string; borderColor: string } {
  const neutral = { background: 'var(--glass-chip-bg)', color: 'var(--text-2)', borderColor: 'var(--line)' }
  if (clip.kind === 'image') return { tag: 'PNG', ...neutral }
  const info = inspectClipKind(clip)
  if (info) return { tag: info.tag, ...neutral }
  return { tag: 'TXT', ...neutral }
}

/** 文件缺失或没有可用地址时都不渲染 <img>，避免出现破图 */
function isImageBroken(clip: ClipItem | null): boolean {
  if (!clip || clip.kind !== 'image') return false
  return clip.imageMissing === true || !clip.imageUrl
}

function snippetSummary(content: string): string {
  const flat = content.replace(/\s+/g, ' ').trim()
  if (!flat) return '（空内容）'
  const chars = [...flat]
  return chars.length > 56 ? `${chars.slice(0, 56).join('')}…` : flat
}

function stripTrailingEllipsis(text: string): string {
  return text.replace(/(?:…|\.{3,})+$/g, '').trim()
}

function normalizeSnippetText(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase()
}

function isSnippetSummaryRedundant(title: string, content: string): boolean {
  const normTitle = stripTrailingEllipsis(normalizeSnippetText(title))
  const normContent = stripTrailingEllipsis(normalizeSnippetText(content))
  if (!normTitle || !normContent) return false
  if (normTitle === normContent) return true
  const normSummary = stripTrailingEllipsis(normalizeSnippetText(snippetSummary(content)))
  if (normTitle === normSummary) return true
  // 只要一方是另一方前缀且前缀长度 ≥ 6（即标题本身就是正文开头或截断），副行不再重复正文
  if (normTitle.length >= 6 && (normSummary.startsWith(normTitle) || normContent.startsWith(normTitle))) {
    return true
  }
  if (normSummary.length >= 6 && normTitle.startsWith(normSummary)) {
    return true
  }
  return false
}

export function ClipboardPopover({ embedded = false, onReadingExplanation }: ClipboardPopoverProps) {
  const clips = useHubStore((s) => s.clips)
  const groups = useHubStore((s) => s.groups)
  const snippets = useHubStore((s) => s.snippets)
  const snippetGroups = useHubStore((s) => s.snippetGroups)

  const clipboardView = useHubStore((s) => s.ui.clipboardView)
  const query = useHubStore((s) => s.ui.query)
  const group = useHubStore((s) => s.ui.group)
  const favoritesOnly = useHubStore((s) => s.ui.favoritesOnly)
  const detailId = useHubStore((s) => s.ui.detailId)
  const activeIndex = useHubStore((s) => s.ui.activeIndex)
  const snippetQuery = useHubStore((s) => s.ui.snippetQuery)
  const snippetGroup = useHubStore((s) => s.ui.snippetGroup)
  const snippetPinnedOnly = useHubStore((s) => s.ui.snippetPinnedOnly)
  const snippetActiveIndex = useHubStore((s) => s.ui.snippetActiveIndex)
  const paused = useHubStore((s) => s.ui.paused)
  const panel = useHubStore((s) => s.ui.panel)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const islandScale = useHubStore((s) => s.ui.islandAppearance.scale)
  const motionPreset = useActiveMotionPreset()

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
  const [kbdNavActive, setKbdNavActive] = useState(false)
  const previewTickTimerRef = useRef<number | null>(null)
  const revealPasswordSeqRef = useRef(0)

  const groupFilters = useMemo(() => ['全部', ...groups], [groups])
  const snippetGroupFilters = useMemo(() => ['全部', ...snippetGroups], [snippetGroups])

  const filteredClips = useMemo(() => {
    const q = query.trim().toLowerCase()
    return clips.filter((clip) => {
      if (favoritesOnly && !clip.favorite) return false
      if (group !== '全部' && clip.group !== group) return false
      if (!q) return true
      return (
        (clip.text ?? '').toLowerCase().includes(q) ||
        (clip.note ?? '').toLowerCase().includes(q) ||
        clip.group.toLowerCase().includes(q)
      )
    })
  }, [clips, query, group, favoritesOnly])

  const filteredSnippets = useMemo(() => {
    const q = snippetQuery.trim().toLowerCase()
    return snippets.filter((item) => {
      if (snippetPinnedOnly && !item.pinned) return false
      if (snippetGroup !== '全部' && item.group !== snippetGroup) return false
      if (!q) return true
      return (
        item.title.toLowerCase().includes(q) ||
        item.content.toLowerCase().includes(q) ||
        (item.account ?? '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
      )
    })
  }, [snippets, snippetQuery, snippetGroup, snippetPinnedOnly])

  const activeClip = useMemo(
    () => (detailId ? clips.find((c) => c.id === detailId) ?? null : null),
    [clips, detailId]
  )

  const detailClip = isHistoryView ? activeClip : null

  const clipGroupOptions = useMemo(() => groups.map((g) => ({ value: g, label: g })), [groups])
  const snippetGroupOptions = useMemo(
    () => snippetGroups.map((g) => ({ value: g, label: g })),
    [snippetGroups]
  )

  // 固定高度自适应分页（适配 456px 高度无死白，支持滚轮翻页与 PageDown，缩放变更自动重算）
  const clipPageSize = useContainerPageSize(
    listRef,
    42,
    0,
    7,
    2,
    10,
    `${isHistoryView ? (filteredClips.length > 0 ? '1' : '0') : 'off'}:${islandScale}`,
    true
  )
  const estimateSnippetRowHeight = useCallback(
    (snippet: SnippetItem) => (snippet.kind === 'credential' ? 62 : 42),
    []
  )
  const getSnippetKey = useCallback((snippet: SnippetItem) => snippet.id, [])
  const clipPager = usePagedItems(
    filteredClips,
    clipPageSize,
    `${query}::${group}::${favoritesOnly}`
  )
  const pagedClips = clipPager.pageItems
  const clipElasticDelete = useElasticDelete(
    listRef,
    '.row',
    reducedMotion,
    `${clipPager.page}:${pagedClips.length}`
  )
  const clipScrollGroupLabel = useMemo(
    () => (pagedClips[0] ? formatScrollDateGroup(pagedClips[0].copiedAt) : ''),
    [pagedClips]
  )
  const clipScrollProgress =
    clipPager.totalPages > 1 ? clipPager.page / (clipPager.totalPages - 1) : 0

  const snippetPager = useVariableHeightPagedItems({
    items: filteredSnippets,
    containerRef: snippetListRef,
    estimateHeight: estimateSnippetRowHeight,
    getKey: getSnippetKey,
    gapPx: 0,
    pagerReservePx: 24,
    fallbackHeightPx: Math.round(280 * islandScale),
    resetKey: `${snippetQuery}::${snippetGroup}::${snippetPinnedOnly}::${islandScale}`
  })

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
  const clipScopeSignal = useListDirectionalSignal(
    group,
    clipGroupDir,
    prevClipFavRef.current.seq,
    prevClipFavRef.current.dir
  )
  const clipMotion = useListDirectionalSignal(
    clipScopeSignal.activeKey,
    clipScopeSignal.dir,
    clipPager.pageTurnSeq,
    clipPager.pageTurnDir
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
  const snippetMotion = useListDirectionalSignal(
    snippetScopeSignal.activeKey,
    snippetScopeSignal.dir,
    snippetPager.pageTurnSeq,
    snippetPager.pageTurnDir
  )

  useDirectionalStagger(clipStageRef, {
    activeKey: clipMotion.activeKey,
    dir: clipMotion.dir,
    reducedMotion,
    enabled: isHistoryView && !detailClip,
    replayWhenReady: true
  })

  const prevActiveIndexRef = useRef(activeIndex)

  // activeIndex 统一表示全局 filteredClips 下标；仅在 activeIndex 真正变化时联动翻页，
  // 避免用户点击分页按钮或滚轮翻页后被旧 activeIndex 强行拉回第一页。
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
      clipPager.ensureIndexVisible(activeIndex)
    }
  }, [activeIndex, clipPager.ensureIndexVisible, filteredClips.length, isHistoryView])

  useEffect(() => {
    if (!isHistoryView || (panel && panel !== 'clipboard')) return
    void ensureClipThumbnails(pagedClips)
  }, [pagedClips, isHistoryView, panel])

  // 列表顺序/筛选变化 Flip 动画
  const pagedClipKey = useMemo(() => pagedClips.map((item) => item.id).join('|'), [pagedClips])
  useLayoutEffect(() => {
    const snap = clipFlipStateRef.current
    clipFlipStateRef.current = null
    if (!snap || reducedMotion) return
    playFlipSnapshot(snap, listRef.current, '.row', motionPreset.pill, {
      stagger: 0.01,
      maxItems: 24
    })
  }, [pagedClipKey, reducedMotion, motionPreset.pill])

  const snippetOrderKey = useMemo(
    () => filteredSnippets.map((item) => `${item.id}:${item.pinned ? 1 : 0}`).join('|'),
    [filteredSnippets]
  )
  useLayoutEffect(() => {
    const snap = snippetFlipStateRef.current
    snippetFlipStateRef.current = null
    if (!snap || reducedMotion) return
    playFlipSnapshot(snap, snippetListRef.current, '.snippet-row', motionPreset.pill, {
      stagger: 0.012,
      maxItems: 36
    })
  }, [snippetOrderKey, reducedMotion, motionPreset.pill])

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

  const selectCurrentPage = useCallback(() => {
    setSelectedIds((prev) => new Set([...prev, ...pagedClips.map((clip) => clip.id)]))
    setDeletePrompt(null)
  }, [pagedClips])

  const selectVisible = useCallback(() => {
    setSelectedIds((prev) => new Set([...prev, ...filteredClips.map((clip) => clip.id)]))
    setDeletePrompt(null)
  }, [filteredClips])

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
      if (isHistoryView) setQuery(event.target.value)
      else setSnippetQuery(event.target.value)
    },
    [isHistoryView]
  )

  const onClear = useCallback(() => {
    if (isHistoryView) setQuery('')
    else setSnippetQuery('')
    searchRef.current?.focus()
  }, [isHistoryView])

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
  const [editingSnippet, setEditingSnippet] = useState<SnippetDraft | null>(null)
  useDirectionalStagger(snippetStageRef, {
    activeKey: snippetMotion.activeKey,
    dir: snippetMotion.dir,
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
  const [previewTick, setPreviewTick] = useState(() => Date.now())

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

  const stopPreviewClock = useCallback(() => {
    if (previewTickTimerRef.current !== null) {
      window.clearInterval(previewTickTimerRef.current)
      previewTickTimerRef.current = null
    }
  }, [])

  const startPreviewClock = useCallback(() => {
    stopPreviewClock()
    setPreviewTick(Date.now())
    previewTickTimerRef.current = window.setInterval(() => {
      setPreviewTick(Date.now())
    }, 1000)
  }, [stopPreviewClock])

  useEffect(() => {
    return () => {
      stopPreviewClock()
      clearCopiedBadgeTimer()
      if (copiedClipTimerRef.current !== null) {
        window.clearTimeout(copiedClipTimerRef.current)
        copiedClipTimerRef.current = null
      }
      revealPasswordSeqRef.current += 1
    }
  }, [stopPreviewClock, clearCopiedBadgeTimer])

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

  useEffect(() => {
    if (editingSnippet && draftHasVariables) {
      startPreviewClock()
      return () => stopPreviewClock()
    }
    stopPreviewClock()
    return undefined
  }, [editingSnippet, draftHasVariables, startPreviewClock, stopPreviewClock])

  const draftPreviewText = useMemo(() => {
    void previewTick
    if (!editingSnippet || !draftHasVariables) return ''
    const rendered = renderSnippetPreview(editingSnippet.content, '「当前剪贴板文本」')
    const chars = [...rendered]
    return chars.length > 180 ? `${chars.slice(0, 180).join('')}…` : rendered
  }, [editingSnippet, draftHasVariables, previewTick])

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
      setSnippetDeletePrompt(null)
      setEditingSnippet(null)
      clearCredentialEditorSecrets()
      stopPreviewClock()
      setClipboardView(view)
      requestAnimationFrame(() => searchRef.current?.focus())
    },
    [stopSelecting, clearCredentialEditorSecrets, stopPreviewClock]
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

  const openCreateSnippet = useCallback(() => {
    setSnippetDeletePrompt(null)
    setCustomGroupMode(false)
    setCustomGroupName('')
    clearCredentialEditorSecrets()
    const s = useHubStore.getState()
    const activeGroup = s.ui.snippetGroup
    const startCredential = activeGroup === '账密'
    const fallbackTextGroup = s.snippetGroups.find((g) => g !== '账密') ?? '未分组'
    const defaultGroup =
      activeGroup !== '全部' && s.snippetGroups.includes(activeGroup)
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
    stopPreviewClock()
    requestAnimationFrame(() => searchRef.current?.focus())
  }, [clearCredentialEditorSecrets, stopPreviewClock])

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
        snippet.kind === 'credential' ? (field ?? 'account') : undefined
      const ok = await copySnippet(snippet, raw, targetField)
      if (ok && targetField) {
        markCopiedBadge(snippet.id, targetField)
      }
      if (!editingSnippet) searchRef.current?.focus()
    },
    [markCopiedBadge, editingSnippet]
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

  const pulseSnippetPin = useCallback(
    (snippet: SnippetItem, event: ReactMouseEvent<HTMLButtonElement>) => {
      if (!snippet.pinned && !reducedMotion) {
        const icon = event.currentTarget.querySelector<HTMLElement>('.pin-icon-wrap')
        if (icon) {
          gsap.fromTo(
            icon,
            { scale: 1 },
            {
              scale: 1.26,
              duration: 0.14,
              yoyo: true,
              repeat: 1,
              ease: 'power2.out',
              clearProps: 'transform'
            }
          )
        }
      }
      void onTogglePin(snippet)
    },
    [reducedMotion, onTogglePin]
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

  const samePartitionList = useCallback(
    (snippet: SnippetItem): SnippetItem[] => {
      const source = editingSnippet ? snippets : filteredSnippets
      return source.filter((item) => item.pinned === snippet.pinned)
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
          const q = s.ui.snippetQuery.trim().toLowerCase()
          const nextList = s.snippets.filter((item) => {
            if (s.ui.snippetPinnedOnly && !item.pinned) return false
            if (s.ui.snippetGroup !== '全部' && item.group !== s.ui.snippetGroup) return false
            if (!q) return true
            return (
              item.title.toLowerCase().includes(q) ||
              item.content.toLowerCase().includes(q) ||
              (item.account ?? '').toLowerCase().includes(q) ||
              item.group.toLowerCase().includes(q)
            )
          })
          const nextIdx = nextList.findIndex((item) => item.id === snippet.id)
          if (nextIdx >= 0) {
            useHubStore.setState((prev) => ({
              ui: { ...prev.ui, snippetActiveIndex: nextIdx }
            }))
            requestAnimationFrame(() => {
              snippetListRef.current
                ?.querySelector<HTMLElement>(`[data-index="${nextIdx}"]`)
                ?.scrollIntoView({ block: 'nearest' })
            })
          }
        }
      }
    },
    [samePartitionList, editingSnippet, snippets, filteredSnippets, reducedMotion]
  )

  /* ---------- 键盘导航 ---------- */
  const moveAndReveal = useCallback(
    (delta: number) => {
      if (isHistoryView) {
        moveActive(delta)
        requestAnimationFrame(() => {
          const idx = useHubStore.getState().ui.activeIndex
          listRef.current
            ?.querySelector<HTMLElement>(`[data-index="${idx}"]`)
            ?.scrollIntoView({ block: 'nearest' })
        })
      } else {
        moveSnippetActive(delta)
        requestAnimationFrame(() => {
          const idx = useHubStore.getState().ui.snippetActiveIndex
          snippetListRef.current
            ?.querySelector<HTMLElement>(`[data-index="${idx}"]`)
            ?.scrollIntoView({ block: 'nearest' })
        })
      }
    },
    [isHistoryView]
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
        setKbdNavActive(true)
        moveAndReveal(event.key === 'ArrowDown' ? 1 : -1)
        return
      }

      if (isHistoryView && (event.key === 'PageDown' || event.key === 'PageUp')) {
        event.preventDefault()
        setKbdNavActive(true)
        if (event.key === 'PageDown') {
          const nextPage = Math.min(clipPager.totalPages - 1, clipPager.page + 1)
          if (nextPage !== clipPager.page) {
            clipPager.setPage(nextPage)
            setActive(nextPage * clipPageSize)
          }
        } else {
          const prevPage = Math.max(0, clipPager.page - 1)
          if (prevPage !== clipPager.page) {
            clipPager.setPage(prevPage)
            setActive(prevPage * clipPageSize)
          }
        }
        return
      }

      // Alt+1~9 序号快拷（历史记录与常用短语均按当前页内序号快拷）
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key >= '1' &&
        event.key <= '9'
      ) {
        const idx = Number(event.key) - 1
        if (isHistoryView) {
          const clip = pagedClips[idx]
          if (clip) {
            event.preventDefault()
            event.stopPropagation()
            onCopy(clip)
          }
        } else {
          const snippet = snippetPager.pageItems[idx]
          if (snippet) {
            event.preventDefault()
            event.stopPropagation()
            void onCopySnippet(snippet)
          }
        }
        return
      }

      if (event.key === 'Enter') {
        const target = event.target as HTMLElement | null
        if (target?.closest('button')) return
        if (isHistoryView) {
          const clip = filteredClips[activeIndex]
          if (!clip) return
          event.preventDefault()
          onCopy(clip)
        } else {
          const snippet = filteredSnippets[snippetActiveIndex]
          if (!snippet) return
          event.preventDefault()
          if (snippet.kind === 'credential' && event.shiftKey) {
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
      editingSnippet,
      cancelEditSnippet,
      selecting,
      stopSelecting,
      detailClip,
      leaveDetail,
      detailId,
      isHistoryView,
      filteredSnippets,
      snippetActiveIndex,
      moveSnippetOrder,
      moveAndReveal,
      clipPager,
      snippetPager.pageItems,
      setActive,
      pagedClips,
      onCopy,
      onCopySnippet,
      filteredClips,
      activeIndex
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

  const quickOcrClipImage = useCallback(
    async (clipId: string) => {
      if (ocrBusyClipId) return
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
    },
    [ocrBusyClipId]
  )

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
      data-dhl-part="clipboard-panel"
      className="pop clipboard-pop relative flex flex-1 h-full min-h-0 w-full min-w-0 flex-col gap-2 overflow-hidden p-0 text-ink"
      role={embedded ? 'region' : 'dialog'}
      aria-label={isHistoryView ? '剪贴板历史' : '常用短语'}
      onKeyDown={onKeydown}
    >
      {/* 顶部纯字页签 + 轻单层焦点环搜索框 + 主动作单行工具栏（统一 28px 高） */}
      {showingList && (
        <div data-fx-fixed="true" className="dhl-page-toolbar flex flex-none items-center gap-2 min-w-0">
          <SlidingTabs
            activeKey={clipboardView}
            ariaLabel="剪贴板功能切换"
            className="gap-2.5"
            measureKey={`${clips.length}:${snippets.length}`}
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
              <span>历史</span>
              <span className="dhl-tab-count">{clips.length}</span>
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
              <span>短语</span>
              <span className="dhl-tab-count">{snippets.length}</span>
            </button>
          </SlidingTabs>
          <div className="clip-search-box min-w-0 flex-1 min-h-[28px] shrink-0 lg-glass-input flex items-center gap-1.5 h-7 pl-2.5 pr-1 rounded-control">
            <Icon className="shrink-0 text-ink-3" name="search" size={13} />
            <input
              ref={searchRef}
              className="dhl-bare-input min-w-0 flex-1 bg-transparent border-0 text-body text-ink placeholder:text-ink-3 outline-none"
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder={
                isHistoryView ? '搜索正文、备注、分组…' : '搜索短语标题、账号、正文、分组…'
              }
              aria-label={isHistoryView ? '搜索剪贴板历史' : '搜索常用短语'}
              value={isHistoryView ? query : snippetQuery}
              onChange={onInput}
            />
            {(isHistoryView ? query : snippetQuery) && (
              <button
                className="inline-flex items-center justify-center shrink-0 w-5 h-5 rounded-inner bg-transparent border-0 text-ink-3 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                type="button"
                aria-label="清除搜索"
                onClick={onClear}
              >
                <Icon name="close" size={12} />
              </button>
            )}
            {isHistoryView && (
              <button
                className={[
                  'inline-flex items-center justify-center shrink-0 w-5 h-5 rounded-inner border-0 transition-colors duration-[var(--dur-fast)] cursor-pointer',
                  paused
                    ? 'bg-warning-weak text-warning'
                    : 'bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink'
                ].join(' ')}
                type="button"
                aria-pressed={paused}
                aria-label={paused ? '已暂停记录，点击恢复' : '暂停记录剪贴板'}
                onClick={onTogglePause}
              >
                <Icon name={paused ? 'play' : 'pause'} size={13} />
              </button>
            )}
          </div>

          {!isHistoryView && (
            <RbSpecularButton
              variant="primary"
              size="md"
              aria-label="新建常用短语"
              leadingIcon={<Icon name="plus" size={14} />}
              onClick={openCreateSnippet}
            >
              <span>新建</span>
            </RbSpecularButton>
          )}
        </div>
      )}

      {/* ==================== 分支一/二：历史记录与常用短语（翻页视角逐行错峰） ==================== */}
      <div ref={viewBodyRef} className="flex flex-1 min-h-0 flex-col gap-2 overflow-hidden">
      {isHistoryView ? (
        <>
          {!detailClip && (
            <div data-fx-row="item" className="flex flex-none min-w-0 items-center gap-1.5">
              <OverflowChipBar
                ariaLabel="筛选记录"
                activeId={group}
                onSelect={setGroup}
                items={groupFilters.map((g) => ({ id: g, label: g }))}
                trailing={
                  <div className="flex shrink-0 items-center gap-0.5">
                    <button
                      type="button"
                      className={`dhl-btn-verb px-1.5${favoritesOnly ? ' is-active' : ''}`}
                      aria-pressed={favoritesOnly}
                      onClick={() =>
                        useHubStore.setState((prev) => ({
                          ui: { ...prev.ui, favoritesOnly: !prev.ui.favoritesOnly, activeIndex: 0 }
                        }))
                      }
                    >
                      收藏
                    </button>
                    <button
                      type="button"
                      className={`dhl-btn-verb px-1.5${selecting ? ' is-active' : ''}`}
                      aria-pressed={selecting}
                      aria-label={selecting ? '退出批量管理' : '批量管理'}
                      onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
                    >
                      批量
                    </button>
                    {clips.length > 0 && (
                      <RbHoldButton
                        holdDurationMs={700}
                        variant="verb-danger"
                        size="sm"
                        ariaLabel="长按清空全部剪贴板历史"
                        onHold={() => void clearClips()}
                      >
                        清空
                      </RbHoldButton>
                    )}
                  </div>
                }
              />
            </div>
          )}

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
                <UiButton variant="secondary" size="sm" onClick={selectCurrentPage}>
                  <span className="tabular-nums">全选已加载（{pagedClips.length}）</span>
                </UiButton>
                <UiButton variant="secondary" size="sm" onClick={selectVisible}>
                  <span className="tabular-nums">全选筛选（{filteredClips.length}）</span>
                </UiButton>
                <UiButton variant="secondary" size="sm" onClick={stopSelecting}>
                  取消选择
                </UiButton>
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

              <div ref={clipStageRef} className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              {filteredClips.length > 0 ? (
                <div
                  className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
                  onWheel={clipPager.onWheel}
                >
                  <div
                    ref={listRef}
                    className="clip-list flex w-full min-h-0 flex-1 flex-col gap-0 overflow-hidden"
                    role="group"
                    aria-label="剪贴板记录"
                    onPointerMove={() => {
                      if (kbdNavActive) setKbdNavActive(false)
                    }}
                  >
                    {pagedClips.map((clip, localIdx) => {
                      const globalIdx = clipPager.pageStartIndex + localIdx
                      const badge = clipBadgeStyle(clip)
                      const smart = inspectClipKind(clip)
                      const summary = clipSummary(clip)
                      const displaySummary =
                        clip.kind === 'text' && isFilePathLike(summary)
                          ? smartTruncatePath(summary, 42)
                          : summary
                      const isKbdFocus = kbdNavActive && globalIdx === activeIndex
                      const isBatchSelected = selecting && selectedIds.has(clip.id)
                      const isRowDeleting = clipElasticDelete.isDeleting(clip.id)
                      const metaText =
                        clip.kind === 'image'
                          ? `${clip.width ?? 0}×${clip.height ?? 0}`
                          : smart?.kind === 'otp'
                            ? `码 ${smart.code}`
                            : `${(clip.text ?? '').length} 字`
                      return (
                        <div
                          key={clip.id}
                          data-fx-row="item"
                          data-delete-id={clip.id}
                          data-dhl-part="clipboard-item"
                          data-kbd-focus={isKbdFocus ? 'true' : 'false'}
                          className={[
                            'row dhl-row-flat shrink-0 group relative flex w-full items-center gap-2 h-[42px] py-1 pl-2 pr-2.5 overflow-hidden',
                            !selecting ? 'dhl-row-swap-on-hover' : '',
                            isKbdFocus ? 'is-kbd-focus' : '',
                            isBatchSelected ? 'is-batch-selected' : '',
                            isRowDeleting ? 'dhl-row-deleting' : ''
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          data-index={globalIdx}
                        >
                          {selecting && (
                            <RbSpringCheck
                              boxOnly
                              size={15}
                              checked={selectedIds.has(clip.id)}
                              ariaLabel={`选择：${summary}`}
                              className="shrink-0"
                              onChange={() => toggleSelected(clip.id)}
                            />
                          )}
                          {clip.kind === 'image' && !selecting && (
                            <button
                              type="button"
                              className="relative inline-flex w-[44px] h-[28px] flex-none items-center justify-center overflow-hidden rounded-badge border border-line bg-[var(--well-bg)] p-0 cursor-zoom-in transition-transform duration-[var(--dur-fast)] ease-[var(--ease-out)] hover:scale-[1.04] active:scale-[0.96] disabled:cursor-not-allowed disabled:opacity-55"
                              disabled={isImageBroken(clip)}
                              title={isImageBroken(clip) ? '图片文件已缺失' : undefined}
                              aria-label={isImageBroken(clip) ? '图片文件已缺失' : '查看大图预览'}
                              onClick={(e) => {
                                e.stopPropagation()
                                void previewImage(clip.id)
                              }}
                            >
                              {clip.imageUrl ? (
                                <img
                                  src={clip.imageUrl}
                                  alt="剪贴板图片缩略图"
                                  decoding="async"
                                  draggable={false}
                                  className="h-full w-full object-cover block"
                                />
                              ) : (
                                <span className="font-mono text-meta font-medium uppercase leading-none text-ink-2">
                                  {badge.tag}
                                </span>
                              )}
                            </button>
                          )}
                          <button
                            className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden bg-transparent border-0 p-0 text-left cursor-pointer transition-transform duration-[var(--dur-fast)] ease-[var(--ease-out)] active:scale-[0.99]"
                            type="button"
                            tabIndex={-1}
                            title={selecting ? undefined : '点击复制'}
                            aria-label={`${summary}，${clip.group}，${relativeTime(clip.copiedAt)}`}
                            onClick={() => {
                              if (selecting) {
                                toggleSelected(clip.id)
                              } else if (!isImageBroken(clip)) {
                                onCopy(clip)
                              }
                            }}
                          >
                            {(clip.kind !== 'image' || selecting) && (
                              <span
                                data-dhl-part="badge"
                                className="clip-badge inline-flex w-[44px] flex-none items-center justify-center rounded-badge border px-1 py-[2px] font-mono text-meta font-medium uppercase leading-none"
                                style={{ background: badge.background, color: badge.color, borderColor: badge.borderColor }}
                              >
                                {badge.tag}
                              </span>
                            )}
                            {smart?.kind === 'color' && (
                              <span
                                className="clip-color-swatch"
                                style={{ backgroundColor: smart.color }}
                                title={smart.color}
                                aria-hidden="true"
                              />
                            )}
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <div className="flex min-w-0 items-center gap-1.5">
                                {clip.favorite && (
                                  <span className="flex-none text-meta leading-none text-warning" aria-label="已收藏">
                                    ★
                                  </span>
                                )}
                                <OverflowTooltip
                                  text={clip.kind === 'text' ? (clip.text ?? summary) : summary}
                                  displayText={displaySummary}
                                  group="clipboard-list"
                                  className="truncate text-body font-medium leading-tight text-ink"
                                />
                                {copiedClipId === clip.id && (
                                  <span
                                    className="inline-flex h-4 w-4 flex-none items-center justify-center rounded-full text-success"
                                    aria-hidden="true"
                                  >
                                    <Icon name="check" size={12} />
                                  </span>
                                )}
                              </div>
                              <div className="flex min-w-0 items-center gap-1.5 font-mono text-meta leading-tight text-ink-3 tabular-nums">
                                <span className="truncate">{clip.group}</span>
                                <span aria-hidden="true">·</span>
                                <span className="flex-none">{metaText}</span>
                              </div>
                            </div>
                          </button>
                          {!selecting && (
                            <>
                              <span className="dhl-row-rest-meta shrink-0 whitespace-nowrap pr-0.5 font-mono text-meta text-ink-3 tabular-nums transition-opacity duration-[var(--dur-fast)]">
                                {relativeTime(clip.copiedAt)}
                              </span>
                              <div className="clip-row-actions dhl-row-hover-actions absolute right-1 top-1/2 -translate-y-1/2 flex-none items-center gap-0.5">
                                {smart?.kind === 'otp' && (
                                  <UiButton
                                    variant="secondary"
                                    size="sm"
                                    className="px-1.5 font-mono"
                                    title={`复制验证码 ${smart.code}`}
                                    aria-label={`复制验证码 ${smart.code}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      copyOtpCode(clip.id, smart.code)
                                    }}
                                  >
                                    复制码
                                  </UiButton>
                                )}
                                {smart?.kind === 'url' && (
                                  <UiButton
                                    variant="secondary"
                                    size="sm"
                                    className="px-1.5"
                                    title="在默认浏览器打开"
                                    aria-label={`打开链接 ${smart.url}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      openDetectedUrl(smart.url)
                                    }}
                                  >
                                    打开
                                  </UiButton>
                                )}
                                {smart?.kind === 'path' && (
                                  <UiButton
                                    variant="secondary"
                                    size="sm"
                                    className="px-1.5"
                                    title="在资源管理器中定位"
                                    aria-label={`定位路径 ${smart.path}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      revealDetectedPath(smart.path)
                                    }}
                                  >
                                    定位
                                  </UiButton>
                                )}
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  title="详情"
                                  aria-label="查看详情"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    openDetail(clip.id)
                                  }}
                                >
                                  <Icon name="eye" size={13} />
                                </UiButton>
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  active={Boolean(clip.favorite)}
                                  title={clip.favorite ? '取消收藏' : '收藏'}
                                  aria-label={clip.favorite ? '取消收藏' : '收藏记录'}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void saveNote(clip, !clip.favorite)
                                  }}
                                >
                                  <Icon name="bookmark" size={13} />
                                </UiButton>
                                {clip.kind === 'text' && (
                                  <UiButton
                                    variant="ghost"
                                    size="sm"
                                    iconOnly
                                    title="AI 解读"
                                    aria-label="AI 解读"
                                    disabled={!clip.text?.trim()}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      explainClip(clip)
                                    }}
                                  >
                                    <Icon name="sparkles" size={13} />
                                  </UiButton>
                                )}
                                {clip.kind === 'image' && (
                                  <>
                                    <UiButton
                                      variant="secondary"
                                      size="sm"
                                      className="px-1.5"
                                      title="识别文字并复制"
                                      aria-label="识别图片文字并复制"
                                      disabled={isImageBroken(clip) || ocrBusyClipId === clip.id}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        void quickOcrClipImage(clip.id)
                                      }}
                                    >
                                      {ocrBusyClipId === clip.id ? '识别中…' : 'OCR'}
                                    </UiButton>
                                    <UiButton
                                      variant="secondary"
                                      size="sm"
                                      className="px-1.5"
                                      title="贴图到屏幕最前"
                                      aria-label="贴图到屏幕最前"
                                      disabled={isImageBroken(clip)}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        void pinImage(clip.id)
                                      }}
                                    >
                                      贴图
                                    </UiButton>
                                  </>
                                )}
                                <UiButton
                                  variant="ghost"
                                  size="sm"
                                  iconOnly
                                  className="hover:!bg-danger-weak hover:!text-danger"
                                  title="删除记录"
                                  aria-label="删除记录"
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    onDelete(clip)
                                  }}
                                >
                                  <Icon name="trash" size={13} />
                                </UiButton>
                              </div>
                            </>
                          )}
                        </div>
                      )
                    })}
                  </div>
                  <PagedStrip
                    page={clipPager.page}
                    totalPages={clipPager.totalPages}
                    totalItems={filteredClips.length}
                    onPageChange={clipPager.setPage}
                    ariaLabel="剪贴板分页导航"
                  />
                  {clipPager.totalPages > 1 && (
                    <ScrollGroupBubble
                      activeLabel={clipScrollGroupLabel}
                      progress={clipScrollProgress}
                      activitySeq={clipPager.pageTurnSeq}
                      hideDelayMs={550}
                      reducedMotion={reducedMotion}
                    />
                  )}
                </div>
              ) : (
                <div data-fx-row="item" className="col-span-full flex flex-col items-center justify-center gap-1.5 py-10 px-4 text-center text-ink-3">
                  <Icon name={clips.length ? 'search' : 'clipboard'} size={26} />
                  <p className="m-0 text-sm font-medium text-ink-2">
                    {clips.length ? '没有匹配的记录' : '还没有剪贴板记录'}
                  </p>
                </div>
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
                    <div className="text-xs leading-relaxed text-ink whitespace-pre-wrap break-words font-mono">
                      {draftPreviewText}
                    </div>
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
          <div data-fx-row="item" className="flex flex-none min-w-0 items-center gap-1.5">
            <OverflowChipBar
              ariaLabel="按短语分组筛选"
              activeId={snippetGroup}
              onSelect={setSnippetGroup}
              items={snippetGroupFilters.map((g) => ({ id: g, label: g }))}
              trailing={
                <div className="shrink-0 flex items-center" role="group" aria-label="置顶筛选">
                  <button
                    type="button"
                    className={`dhl-btn-verb px-1.5${snippetPinnedOnly ? ' is-active' : ''}`}
                    aria-label="只看置顶"
                    aria-pressed={snippetPinnedOnly}
                    onClick={() =>
                      useHubStore.setState((prev) => ({
                        ui: {
                          ...prev.ui,
                          snippetPinnedOnly: !prev.ui.snippetPinnedOnly,
                          snippetActiveIndex: 0
                        }
                      }))
                    }
                  >
                    置顶
                  </button>
                </div>
              }
            />
          </div>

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

          <div ref={snippetStageRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {filteredSnippets.length > 0 ? (
            <div
              className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
              onWheel={snippetPager.onWheel}
            >
                <div
                  ref={snippetListRef}
                  className="clip-list min-h-0 flex-1 overflow-hidden flex flex-col gap-0"
                  role="group"
                  aria-label="常用短语列表"
                  onPointerMove={() => {
                    if (kbdNavActive) setKbdNavActive(false)
                  }}
                >
                  {snippetPager.pageItems.map((snippet, localIdx) => {
                  const index = snippetPager.pageStartIndex + localIdx
                  const isCred = snippet.kind === 'credential'
                  const isKbdFocus = kbdNavActive && index === snippetActiveIndex
                  const accountCopied = copiedBadgeKey === `${snippet.id}:account`
                  const passwordCopied = copiedBadgeKey === `${snippet.id}:password`
                  const summaryRedundant = isSnippetSummaryRedundant(snippet.title, snippet.content)
                  const contentLen = snippet.content.trim().length
                  const credSummaryExtra =
                    isCred &&
                    contentLen > 0 &&
                    !summaryRedundant &&
                    normalizeSnippetText(snippet.content) !==
                      normalizeSnippetText(snippet.account ?? '')
                      ? ` · ${snippetSummary(snippet.content)}`
                      : ''
                  return (
                    <div
                      key={snippet.id}
                      data-fx-row="item"
                      data-dhl-part="clipboard-item"
                      data-kbd-focus={isKbdFocus ? 'true' : 'false'}
                      className={[
                        'snippet-row dhl-row-flat group relative shrink-0 flex items-center gap-2 min-h-[42px] py-1 px-2',
                        isKbdFocus ? 'is-kbd-focus' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      data-index={index}
                    >
                    <div className="min-w-0 flex-1 flex flex-col gap-1">
                      <button
                        className="flex min-w-0 w-full items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer"
                        type="button"
                        tabIndex={-1}
                        aria-label={
                          isCred
                            ? `${snippet.title}，账密，账号 ${snippet.account ?? ''}`
                            : `${snippet.title}，${snippet.group}`
                        }
                        onClick={() => void onCopySnippet(snippet)}
                      >
                        <div
                          className={[
                            'lg-glass-chip inline-flex items-center justify-center shrink-0 w-6 h-6 rounded-inner',
                            isCred || snippet.pinned ? 'text-ink' : 'text-ink-2'
                          ].join(' ')}
                        >
                          <Icon
                            name={isCred ? 'key' : snippet.pinned ? 'pin' : 'bookmark'}
                            size={14}
                          />
                        </div>

                        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5 min-w-0 text-body font-medium leading-[1.2] text-ink">
                            <span className="truncate">{snippet.title}</span>
                            {isCred ? (
                              <span className="shrink-0 px-1.5 py-[1px] rounded-badge bg-accent-weak text-accent-ink text-meta font-medium">
                                账密
                              </span>
                            ) : hasSnippetVariables(snippet.content) ? (
                              <span className="shrink-0 px-1.5 py-[1px] rounded-badge lg-glass-chip text-ink-2 text-meta font-medium">
                                动态
                              </span>
                            ) : null}
                          </div>
                          {isCred ? (
                            <div className="flex items-center gap-1.5 min-w-0 text-meta leading-[1.2] text-ink-3">
                              <span
                                className="truncate"
                                title={`账号：${snippet.account || ''}`}
                              >
                                账号：{snippet.account || '未填写'}
                                {credSummaryExtra}
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 min-w-0 text-meta leading-[1.2] text-ink-3">
                              <span className="truncate tabular-nums">
                                {summaryRedundant
                                  ? contentLen > 0
                                    ? `${snippet.group} · ${contentLen} 字`
                                    : snippet.group
                                  : `${snippet.group} · ${snippetSummary(snippet.content)}`}
                              </span>
                            </div>
                          )}
                        </div>
                      </button>

                      {isCred && (
                        <div className="flex flex-wrap items-center gap-1 pl-8">
                          <UiButton
                            variant="secondary"
                            size="sm"
                            className={`!h-[22px] !min-h-[22px]${accountCopied ? ' !border-success/35 !bg-success-weak !text-success' : ''}`}
                            aria-label={accountCopied ? `已复制账号：${snippet.title}` : `复制账号：${snippet.title}`}
                            onClick={() => void onCopySnippet(snippet, false, 'account')}
                          >
                            <span className="relative inline-flex h-[11px] w-[11px] flex-none items-center justify-center" aria-hidden="true">
                              <Icon
                                name="copy"
                                size={11}
                                className={`absolute inset-0 transition-[opacity,transform] duration-[140ms] ease-[var(--ease-out)] ${accountCopied ? 'opacity-0 scale-75' : 'opacity-100 scale-100'}`}
                              />
                              <Icon
                                name="check"
                                size={11}
                                className={`absolute inset-0 transition-[opacity,transform] duration-[140ms] ease-[var(--ease-out)] ${accountCopied ? 'opacity-100 scale-100' : 'opacity-0 scale-75'}`}
                              />
                            </span>
                            <span>复制账号</span>
                          </UiButton>
                          <UiButton
                            variant="secondary"
                            size="sm"
                            className={`!h-[22px] !min-h-[22px]${passwordCopied ? ' !border-success/35 !bg-success-weak !text-success' : ''}`}
                            title="复制密码（不记入剪贴板历史）"
                            aria-label={passwordCopied ? `已复制密码：${snippet.title}` : `复制密码：${snippet.title}`}
                            onClick={() => void onCopySnippet(snippet, false, 'password')}
                          >
                            <span className="relative inline-flex h-[11px] w-[11px] flex-none items-center justify-center" aria-hidden="true">
                              <Icon
                                name="key"
                                size={11}
                                className={`absolute inset-0 transition-[opacity,transform] duration-[140ms] ease-[var(--ease-out)] ${passwordCopied ? 'opacity-0 scale-75' : 'opacity-100 scale-100'}`}
                              />
                              <Icon
                                name="check"
                                size={11}
                                className={`absolute inset-0 transition-[opacity,transform] duration-[140ms] ease-[var(--ease-out)] ${passwordCopied ? 'opacity-100 scale-100' : 'opacity-0 scale-75'}`}
                              />
                            </span>
                            <span>复制密码</span>
                          </UiButton>
                        </div>
                      )}
                    </div>

                    <div
                      className={`dhl-row-hover-actions absolute right-1 ${isCred ? 'top-2' : 'top-1/2 -translate-y-1/2'} flex shrink-0 items-center gap-0.5`}
                    >
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        active={snippet.pinned}
                        title={snippet.pinned ? '取消置顶' : '置顶短语'}
                        aria-label={`${snippet.pinned ? '取消置顶' : '置顶'}：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          pulseSnippetPin(snippet, e)
                        }}
                      >
                        <span className="pin-icon-wrap inline-flex items-center justify-center">
                          <Icon name="pin" size={13} />
                        </span>
                      </UiButton>
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        title="编辑短语"
                        aria-label={`编辑短语：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          openEditSnippet(snippet)
                        }}
                      >
                        <Icon name="edit" size={13} />
                      </UiButton>
                      <UiButton
                        variant="ghost"
                        size="sm"
                        iconOnly
                        className="hover:!bg-danger-weak hover:!text-danger"
                        title="删除短语"
                        aria-label={`删除短语：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onRequestDeleteSnippet(snippet)
                        }}
                      >
                        <Icon name="trash" size={13} />
                      </UiButton>
                    </div>
                  </div>
                )
              })}
              </div>
              <PagedStrip
                page={snippetPager.page}
                totalPages={snippetPager.totalPages}
                totalItems={filteredSnippets.length}
                onPageChange={snippetPager.setPage}
                ariaLabel="常用短语分页导航"
              />
            </div>
          ) : (
            <div data-fx-row="item" className="col-span-full flex flex-col items-center justify-center gap-1.5 py-10 px-4 text-center text-ink-3">
              <Icon
                name={
                  snippets.length
                    ? snippetGroup === '账密'
                      ? 'key'
                      : 'search'
                    : 'bookmark'
                }
                size={26}
              />
              <p className="m-0 text-sm font-medium text-ink-2">
                {snippets.length
                  ? snippetGroup === '账密'
                    ? '暂无账密记录，点击右上角「新建」添加'
                    : '没有匹配的常用短语'
                  : '还没有常用短语，点击右上角「新建」添加'}
              </p>
            </div>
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
