import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { setIslandPageStatus } from '../island/pageStatus'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import ThemedSelect from '@/components/ThemedSelect'
import {
  animateFlipFromState,
  captureFlipSnapshot,
  Flip,
  gsap,
  playFlipSnapshot,
  useGsapPress
} from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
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
  assignClipGroup,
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
  onReadingExplanation?: (active: boolean) => void
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, children, ...rest }: PressButtonProps) {
  const ref = useRef<HTMLButtonElement | null>(null)
  useGsapPress(ref, rest.disabled ? undefined : pressPose)
  return (
    <button ref={ref} {...rest}>
      {children}
    </button>
  )
}

const CLIP_PAGE_SIZE = 20

const variablePresets = [
  { token: '{{date}}', label: '日期', title: '插入当前日期（YYYY-MM-DD）' },
  { token: '{{time}}', label: '时间', title: '插入当前时间（HH:MM:SS）' },
  { token: '{{datetime}}', label: '完整时间', title: '插入日期与时间' },
  { token: '{{weekday}}', label: '星期', title: '插入星期几（如 周三）' },
  { token: '{{clipboard}}', label: '剪贴板', title: '复制时嵌入当前系统剪贴板文本' }
] as const

/** 智能识别剪贴板内容类型：颜色值、网址、JSON 或代码片段，提供直觉微标签与快捷动作。 */
interface ClipBadgeInfo {
  type: 'color' | 'url' | 'json' | 'code'
  label: string
  color?: string
  url?: string
}

const COLOR_HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const COLOR_RGB_RE =
  /^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/i
const URL_RE = /^https?:\/\/[^\s<>"{}|\\^`[\]]+$/i
const clipKindCache = new WeakMap<
  ClipItem,
  { text: string | undefined; info: ClipBadgeInfo | null }
>()

function inspectClipKind(clip: ClipItem): ClipBadgeInfo | null {
  if (clip.kind !== 'text' || !clip.text) return null
  const cached = clipKindCache.get(clip)
  if (cached && cached.text === clip.text) return cached.info
  const trimmed = clip.text.trim()
  let info: ClipBadgeInfo | null = null
  if (trimmed) {
    if (COLOR_HEX_RE.test(trimmed) || COLOR_RGB_RE.test(trimmed)) {
      info = { type: 'color', label: '色值', color: trimmed }
    } else if (!trimmed.includes('\n') && URL_RE.test(trimmed)) {
      info = { type: 'url', label: '链接', url: trimmed }
    } else if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        JSON.parse(trimmed)
        info = { type: 'json', label: 'JSON' }
      } catch {
        // 非完整 JSON
      }
    } else if (
      /^(?:SELECT|INSERT|UPDATE|DELETE|export\s+|import\s+|function\s+|const\s+|class\s+)/i.test(
        trimmed
      )
    ) {
      info = { type: 'code', label: '代码' }
    }
  }
  clipKindCache.set(clip, { text: clip.text, info })
  return info
}

/** 类型小标签并入灰色元信息行，例如「代码 · 未分组 · 12 分钟前」 */
function clipMetaText(clip: ClipItem): string {
  const typeLabel = inspectClipKind(clip)?.label
  return `${typeLabel ? `${typeLabel} · ` : ''}${clip.group} · ${relativeTime(clip.copiedAt)}`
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

export function ClipboardPopover({ onReadingExplanation }: ClipboardPopoverProps) {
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
  const motionPreset = useActiveMotionPreset()

  const isHistoryView = clipboardView === 'history'

  const searchRef = useRef<HTMLInputElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const snippetListRef = useRef<HTMLDivElement | null>(null)
  const snippetTitleRef = useRef<HTMLInputElement | null>(null)
  const snippetAccountRef = useRef<HTMLInputElement | null>(null)
  const snippetBodyRef = useRef<HTMLTextAreaElement | null>(null)
  const modeBarRef = useRef<HTMLDivElement | null>(null)
  const explanationHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const explanationButtonRef = useRef<HTMLButtonElement | null>(null)
  const followUpHeadingRef = useRef<HTMLHeadingElement | null>(null)

  const modeFlipStateRef = useRef<Flip.FlipState | null>(null)
  const clipFlipStateRef = useRef<Flip.FlipState | null>(null)
  const snippetFlipStateRef = useRef<Flip.FlipState | null>(null)
  const copiedBadgeTimerRef = useRef<number | null>(null)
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

  // 分页加载
  const [visibleCount, setVisibleCount] = useState(CLIP_PAGE_SIZE)
  const pagedClips = useMemo(
    () => filteredClips.slice(0, visibleCount),
    [filteredClips, visibleCount]
  )
  const hasMoreClips = visibleCount < filteredClips.length

  const loadMoreClips = useCallback(() => {
    setVisibleCount((prev) =>
      prev < filteredClips.length ? Math.min(filteredClips.length, prev + CLIP_PAGE_SIZE) : prev
    )
  }, [filteredClips.length])

  const onListScroll = useCallback(() => {
    const el = listRef.current
    if (!el || !hasMoreClips) return
    if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
      loadMoreClips()
    }
  }, [hasMoreClips, loadMoreClips])

  useEffect(() => {
    setVisibleCount(CLIP_PAGE_SIZE)
    listRef.current?.scrollTo({ top: 0 })
  }, [query, group, favoritesOnly])

  useEffect(() => {
    if (!isHistoryView || !filteredClips.length) return
    const target = Math.max(0, activeIndex) + 1
    setVisibleCount((prev) =>
      target > prev
        ? Math.min(filteredClips.length, Math.ceil(target / CLIP_PAGE_SIZE) * CLIP_PAGE_SIZE)
        : prev
    )
  }, [activeIndex, isHistoryView, filteredClips.length])

  useEffect(() => {
    if (!isHistoryView || (panel && panel !== 'clipboard')) return
    void ensureClipThumbnails(pagedClips)
  }, [pagedClips, isHistoryView, panel])

  // 模式切换滑块 Flip 动画
  useLayoutEffect(() => {
    const prevState = modeFlipStateRef.current
    modeFlipStateRef.current = null
    if (!prevState || reducedMotion) return
    const next = modeBarRef.current?.querySelector<HTMLElement>('.mode-seg-pill')
    if (next) {
      animateFlipFromState(prevState, [next], motionPreset.pill, reducedMotion)
    }
  }, [isHistoryView, reducedMotion, motionPreset.pill])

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
      clipFlipStateRef.current = captureFlipSnapshot(listRef.current, '.row', reducedMotion, 24)
      void deleteClip(clip).then(clampActive)
    },
    [prepareDeletion, reducedMotion, clampActive]
  )

  const onTranslate = useCallback((clip: ClipItem | null) => {
    if (!clip || clip.kind !== 'text') return
    openTranslation(clip.text ?? '', true)
  }, [])

  /* ---------- 常用短语列表、动态变量与内联编辑 ---------- */
  const [editingSnippet, setEditingSnippet] = useState<SnippetDraft | null>(null)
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
      const prevPill = modeBarRef.current?.querySelector<HTMLElement>('.mode-seg-pill')
      if (prevPill && !reducedMotion) {
        modeFlipStateRef.current = Flip.getState(prevPill)
      }
      stopSelecting()
      setSnippetDeletePrompt(null)
      setEditingSnippet(null)
      clearCredentialEditorSecrets()
      stopPreviewClock()
      setClipboardView(view)
      requestAnimationFrame(() => searchRef.current?.focus())
    },
    [reducedMotion, stopSelecting, clearCredentialEditorSecrets, stopPreviewClock]
  )

  const switchDraftKind = useCallback((nextKind: SnippetKind) => {
    setEditingSnippet((prev) => {
      if (!prev) return prev
      if (nextKind === 'credential') {
        if (prev.group && prev.group !== '账密') {
          lastTextGroupRef.current = prev.group
        }
        setCustomGroupMode(false)
        setCustomGroupName('')
        return {
          ...prev,
          kind: 'credential',
          group: '账密',
          account: prev.account ?? '',
          password: prev.password ?? ''
        }
      }
      const fallback =
        useHubStore.getState().snippetGroups.find((g) => g !== '账密') ?? '未分组'
      const nextGroup =
        prev.group === '账密'
          ? lastTextGroupRef.current && lastTextGroupRef.current !== '账密'
            ? lastTextGroupRef.current
            : fallback
          : prev.group
      setShowDraftPassword(false)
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
    startPreviewClock()
    requestAnimationFrame(() => snippetTitleRef.current?.focus())
  }, [clearCredentialEditorSecrets, startPreviewClock])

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
      startPreviewClock()
      requestAnimationFrame(() => snippetTitleRef.current?.focus())
    },
    [clearCredentialEditorSecrets, startPreviewClock]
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
        moveAndReveal(event.key === 'ArrowDown' ? 1 : -1)
        return
      }

      if (isHistoryView && (event.key === 'PageDown' || event.key === 'PageUp')) {
        event.preventDefault()
        const el = listRef.current
        if (!el) return
        el.scrollBy({ top: (event.key === 'PageDown' ? 1 : -1) * el.clientHeight * 0.9 })
        if (event.key === 'PageDown') loadMoreClips()
        return
      }

      // Alt+1~9 序号快拷（历史记录按当前页内序号快拷，常用短语同前）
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
      loadMoreClips,
      pagedClips,
      onCopy,
      onCopySnippet,
      filteredClips,
      activeIndex
    ]
  )

  useEffect(() => {
    requestAnimationFrame(() => {
      searchRef.current?.focus({ preventScroll: true })
    })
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

  const activeSnippet = !isHistoryView ? filteredSnippets[snippetActiveIndex] ?? null : null

  const emptySnippetHint = useMemo(() => {
    if (snippets.length) {
      return snippetGroup === '账密'
        ? '还没有账密记录，点击右上角「新建」即可分别保存账号和密码。'
        : '换个关键词，或切到「全部」分组再试。'
    }
    return '把常用回复、命令、账密或带 {{date}} / {{clipboard}} 的模板钉在这里，单击即可复制。'
  }, [snippets.length, snippetGroup])

  const footerHint = useMemo(() => {
    if (explanation) return 'Esc 返回原文'
    if (detailClip?.kind === 'text') return '格式化仅改变预览，原文始终保留'
    if (detailClip) return 'Esc 返回列表'
    if (editingSnippet) {
      return isEditingCredential
        ? '密码在本机加密保存，复制不会写入剪贴板历史 · Esc 取消编辑'
        : '支持 {{date}} / {{time}} / {{clipboard}} · Esc 取消编辑'
    }
    if (!isHistoryView) {
      return activeSnippet?.kind === 'credential'
        ? 'Enter 复制账号 · Shift+Enter 复制密码 · Alt+↑↓ 排序 · Esc 关闭'
        : '方向键选择 · Enter/Alt+1~9 复制 · Alt+↑↓ 排序 · Esc 关闭'
    }
    return '方向键选择 · Enter/Alt+1~9 复制 · Esc 关闭'
  }, [explanation, detailClip, editingSnippet, isEditingCredential, isHistoryView, activeSnippet])

  const openDetectedUrl = useCallback((url: string) => {
    if (!URL_RE.test(url)) return
    void invokeHost('open_external_url', { url }).catch((error) => {
      pushToast(String(error), 'error')
    })
  }, [])

  // 灵动岛左上角实时状态：正在记录 / 已暂停
  useEffect(() => {
    setIslandPageStatus(
      'clipboard',
      paused ? '已暂停记录' : `正在记录 · ${clips.length} 条`,
      paused ? '已暂停' : '记录中'
    )
  }, [paused, clips.length])

  const pressPose = reducedMotion ? undefined : motionPreset.buttonTap
  const presenceInitial = reducedMotion ? false : { opacity: 0, y: -4 }
  const presenceAnimate = { opacity: 1, y: 0 }
  const presenceExit = reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }
  const presenceTransition = reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition

  const showingList = !detailClip && !editingSnippet
  const chipCls = (active = false) =>
    [
      'inline-flex items-center justify-center shrink-0 h-[26px] px-2.5 rounded-chip text-xs font-medium whitespace-nowrap transition-colors duration-[var(--dur-fast)] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
      active
        ? 'bg-accent-weak text-accent-ink border border-transparent'
        : 'bg-transparent text-ink-2 border border-line hover:bg-[var(--hover)] hover:text-ink'
    ].join(' ')
  const btnGhostCls = (danger = false) =>
    [
      'inline-flex items-center justify-center gap-1 h-[28px] px-2.5 rounded-chip text-xs font-medium whitespace-nowrap transition-colors duration-[var(--dur-fast)] cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
      danger
        ? 'bg-transparent text-danger border border-line hover:bg-danger-weak hover:border-danger/30'
        : 'bg-transparent text-ink-2 border border-line hover:bg-[var(--hover)] hover:text-ink'
    ].join(' ')
  const btnPrimaryCls =
    'inline-flex items-center justify-center gap-1 h-[28px] px-3 rounded-chip text-xs font-medium whitespace-nowrap bg-accent text-accent-text border border-transparent transition-colors duration-[var(--dur-fast)] cursor-pointer hover:bg-accent-hover disabled:opacity-45 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40'
  const iconBtnCls = (opts?: { danger?: boolean; pinned?: boolean }) =>
    [
      'inline-flex items-center justify-center w-[26px] h-[26px] rounded-[7px] border-0 transition-colors duration-[var(--dur-fast)] cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
      opts?.danger
        ? 'bg-transparent text-ink-3 hover:bg-danger-weak hover:text-danger'
        : opts?.pinned
          ? 'bg-accent-weak text-accent-ink hover:bg-accent-weak'
          : 'bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink'
    ].join(' ')
  const inputWellCls =
    'lg-glass-chip w-full h-[32px] px-2.5 rounded-[9px] text-sm text-ink placeholder:text-ink-3 outline-none transition-colors duration-[var(--dur-fast)] focus:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25'
  const kbdCls =
    'lg-glass-chip inline-flex items-center px-1.5 py-[1px] rounded-[4px] font-mono text-[10px] text-ink-2'

  return (
    <div
      data-glass-host=""
      className={[
        'pop clipboard-pop lg-glass-panel relative overflow-hidden w-[min(600px,calc(100vw-32px))] max-h-[min(560px,calc(100vh-110px))] p-3.5 rounded-pop shadow-pop text-ink',
        showingList
          ? isHistoryView
            ? 'grid grid-cols-[184px_minmax(0,1fr)] items-center gap-x-2 gap-y-2.5'
            : 'grid grid-cols-[184px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-2.5'
          : 'flex flex-col gap-2.5'
      ].join(' ')}
      role="dialog"
      aria-label={isHistoryView ? '剪贴板历史' : '常用短语'}
      onKeyDown={onKeydown}
    >
      <GlassLayer material="clear" tint={0.76} blur={5} swell={false} />
      {/* 顶部双模式切换栏（详情与短语编辑态隐藏） */}
      {showingList && (
        <div ref={modeBarRef} className="col-span-full flex items-center">
          <div
            className="relative flex w-full items-center gap-4 border-b border-line"
            role="tablist"
            aria-label="剪贴板功能切换"
          >
            <button
              className={[
                'relative inline-flex items-center gap-1.5 h-[34px] px-0.5 bg-transparent border-0 text-sm font-medium transition-colors duration-[var(--dur-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                isHistoryView ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
              ].join(' ')}
              type="button"
              role="tab"
              aria-selected={isHistoryView}
              onClick={() => switchView('history')}
            >
              {isHistoryView && (
                <span
                  data-flip-id="clip-mode-pill"
                  className="mode-seg-pill pointer-events-none absolute inset-x-0 -bottom-px h-[2px] rounded-[2px] bg-accent-ink"
                  aria-hidden="true"
                />
              )}
              <Icon className="shrink-0" name="clipboard" size={14} />
              <span>历史记录</span>
              <span className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded-chip bg-surface-2 text-[10px] font-medium tabular-nums text-ink-3">
                {clips.length}
              </span>
            </button>
            <button
              className={[
                'relative inline-flex items-center gap-1.5 h-[34px] px-0.5 bg-transparent border-0 text-sm font-medium transition-colors duration-[var(--dur-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                !isHistoryView ? 'text-ink' : 'text-ink-3 hover:text-ink-2'
              ].join(' ')}
              type="button"
              role="tab"
              aria-selected={!isHistoryView}
              onClick={() => switchView('snippets')}
            >
              {!isHistoryView && (
                <span
                  data-flip-id="clip-mode-pill"
                  className="mode-seg-pill pointer-events-none absolute inset-x-0 -bottom-px h-[2px] rounded-[2px] bg-accent-ink"
                  aria-hidden="true"
                />
              )}
              <Icon className="shrink-0" name="bookmark" size={14} />
              <span>常用短语</span>
              <span className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded-chip bg-surface-2 text-[10px] font-medium tabular-nums text-ink-3">
                {snippets.length}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* 搜索与主动作栏 */}
      {showingList && (
        <header className="contents">
          <div className="col-start-1 row-start-2 lg-glass-chip flex items-center gap-[5px] h-[30px] pl-[9px] pr-1 rounded-[9px] focus-within:border-accent/60 focus-within:ring-2 focus-within:ring-accent/20">
            <Icon className="shrink-0 text-ink-3" name="search" size={14} />
            <input
              ref={searchRef}
              className="min-w-0 flex-1 bg-transparent border-0 text-xs text-ink placeholder:text-ink-3 outline-none"
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder={
                isHistoryView ? '搜索正文、备注、图片…' : '搜索短语标题、账号、正文、分组…'
              }
              aria-label={isHistoryView ? '搜索剪贴板历史' : '搜索常用短语'}
              value={isHistoryView ? query : snippetQuery}
              onChange={onInput}
            />
            {(isHistoryView ? query : snippetQuery) && (
              <button
                className="inline-flex items-center justify-center shrink-0 w-[20px] h-[20px] rounded-[6px] bg-transparent border-0 text-ink-3 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                type="button"
                aria-label="清除搜索"
                onClick={onClear}
              >
                <Icon name="close" size={13} />
              </button>
            )}
            {isHistoryView && (
              <button
                className={[
                  'inline-flex items-center justify-center shrink-0 w-[22px] h-[22px] rounded-[6px] border-0 transition-colors duration-[var(--dur-fast)] cursor-pointer',
                  paused
                    ? 'bg-warning-weak text-warning'
                    : 'bg-transparent text-ink-3 hover:bg-[var(--hover)] hover:text-ink'
                ].join(' ')}
                type="button"
                aria-pressed={paused}
                aria-label={paused ? '已暂停记录，点击恢复' : '暂停记录剪贴板'}
                onClick={onTogglePause}
              >
                <Icon name={paused ? 'play' : 'pause'} size={14} />
              </button>
            )}
          </div>

          {!isHistoryView && (
            <button
              className="col-start-3 row-start-2 inline-flex items-center justify-center gap-1 h-[30px] px-2.5 rounded-chip bg-accent text-accent-text border border-transparent text-xs font-medium whitespace-nowrap transition-colors duration-[var(--dur-fast)] hover:bg-accent-hover cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              type="button"
              aria-label="新建常用短语"
              onClick={openCreateSnippet}
            >
              <Icon name="plus" size={14} />
              <span>新建</span>
            </button>
          )}
        </header>
      )}

      {/* ==================== 分支一：历史记录模式 ==================== */}
      {isHistoryView ? (
        <>
          {!detailClip && (
            <div className="col-start-2 row-start-2 min-w-0 flex items-center gap-1.5">
              <div
                className="chips flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
                role="group"
                aria-label="筛选记录"
              >
                {groupFilters.map((g) => (
                  <button
                    key={g}
                    className={chipCls(g === group)}
                    type="button"
                    aria-pressed={g === group}
                    onClick={() => setGroup(g)}
                  >
                    {g}
                  </button>
                ))}
                <button
                  className={chipCls(favoritesOnly)}
                  type="button"
                  aria-pressed={favoritesOnly}
                  onClick={() =>
                    useHubStore.setState((prev) => ({
                      ui: { ...prev.ui, favoritesOnly: !prev.ui.favoritesOnly }
                    }))
                  }
                >
                  收藏
                </button>
                <span className="flex-1" />
                <button
                  className={[
                    'inline-flex items-center justify-center shrink-0 w-[26px] h-[26px] rounded-chip border transition-colors duration-[var(--dur-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40',
                    selecting
                      ? 'bg-accent-weak text-accent-ink border-transparent'
                      : 'bg-transparent text-ink-3 border-line hover:bg-[var(--hover)] hover:text-ink'
                  ].join(' ')}
                  type="button"
                  aria-pressed={selecting}
                  aria-label={selecting ? '退出批量管理' : '批量管理'}
                  onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
                >
                  <Icon name="more" size={16} />
                </button>
              </div>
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
                className="col-span-full flex flex-wrap items-center gap-1.5 px-2.5 py-2 rounded-card bg-surface-2 border border-line text-xs text-ink-2"
                role="group"
                aria-label="批量选择操作"
              >
                <button className={chipCls()} type="button" onClick={selectCurrentPage}>
                  全选已加载（{pagedClips.length}）
                </button>
                <button className={chipCls()} type="button" onClick={selectVisible}>
                  全选筛选（{filteredClips.length}）
                </button>
                <button className={chipCls()} type="button" onClick={stopSelecting}>
                  取消选择
                </button>
                <button
                  className={btnGhostCls(true)}
                  type="button"
                  disabled={!selectedIds.size}
                  onClick={() => prepareDeletion([...selectedIds])}
                >
                  删除已选（{selectedIds.size}）
                </button>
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
                className="col-span-full flex flex-wrap items-center gap-2 px-2.5 py-2 rounded-card bg-danger-weak border border-danger/25 text-xs text-ink"
                role="alert"
              >
                <span className="flex-1 min-w-[140px]">
                  删除 {deletePrompt.ids.length} 条记录
                  {deletePrompt.favorites > 0 && (
                    <span className="text-danger">（含 {deletePrompt.favorites} 条收藏）</span>
                  )}
                  ？
                </span>
                <button
                  className={btnGhostCls(true)}
                  type="button"
                  disabled={deleting}
                  onClick={() => void confirmDeletion()}
                >
                  确认删除
                </button>
                <button
                  className={chipCls()}
                  type="button"
                  disabled={deleting}
                  onClick={() => setDeletePrompt(null)}
                >
                  取消
                </button>
              </div>
            )}
          </GsapPresence>

          {detailClip && explanation ? (
            <section className="flex flex-1 min-h-0 flex-col gap-2.5" aria-label="AI 解读">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-line">
                <h3
                  ref={explanationHeadingRef}
                  className="m-0 text-sm font-semibold text-ink outline-none"
                  tabIndex={-1}
                >
                  AI 解读
                </h3>
                <button
                  className="inline-flex items-center gap-1 h-[26px] px-2 rounded-chip bg-transparent border border-line text-xs font-medium text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                  type="button"
                  onClick={returnToOriginal}
                >
                  <Icon name="back" size={14} />
                  返回原文
                </button>
              </div>
              <div
                className="scroll-y flex-1 min-h-[160px] max-h-[340px] overflow-y-auto p-3 rounded-card bg-well border border-line shadow-[var(--well-shadow)] flex flex-col gap-3 text-sm leading-relaxed text-ink outline-none"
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
                      <button
                        className={chipCls()}
                        type="button"
                        onClick={() => void submitExplanation()}
                      >
                        重试
                      </button>
                    )}
                    <button
                      className={chipCls()}
                      type="button"
                      onClick={() => openSettings('translation')}
                    >
                      打开模型设置
                    </button>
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
                    className={`${inputWellCls} flex-1`}
                    value={explanation.draft}
                    aria-label="针对这段内容追问"
                    placeholder="针对这段内容追问一句"
                    disabled={explanation.busy}
                    onChange={(e) => setExplanationDraft(e.target.value)}
                  />
                  <button
                    className={btnPrimaryCls}
                    type="submit"
                    disabled={explanation.busy || !explanation.draft.trim()}
                  >
                    发送追问
                  </button>
                </form>
              )}
            </section>
          ) : detailClip ? (
            <section className="flex flex-1 min-h-0 flex-col gap-2.5" aria-label="记录详情">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-line">
                <button
                  className="inline-flex items-center gap-1 h-[26px] px-2 rounded-chip bg-transparent border border-line text-xs font-medium text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                  type="button"
                  onClick={() => void leaveDetail()}
                >
                  <Icon name="back" size={14} />
                  <span>返回列表</span>
                </button>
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
                    <button
                      className={chipCls(!formattedView)}
                      type="button"
                      aria-pressed={!formattedView}
                      onClick={showOriginal}
                    >
                      原文
                    </button>
                    <button
                      className={chipCls(formattedView)}
                      type="button"
                      aria-pressed={formattedView}
                      onClick={showFormattedJson}
                    >
                      JSON 格式化
                    </button>
                  </div>
                  <button
                    ref={explanationButtonRef}
                    className={chipCls()}
                    type="button"
                    disabled={!detailClip.text?.trim()}
                    title="用已配置的模型解读这段文字"
                    onClick={() => explainClip(detailClip)}
                  >
                    AI 解读
                  </button>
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
                className={[
                  'scroll-y flex-1 min-h-[140px] max-h-[260px] rounded-card bg-well border border-line shadow-[var(--well-shadow)] outline-none',
                  detailClip.kind === 'text'
                    ? !wrapLines
                      ? 'overflow-auto p-2.5 font-mono text-xs leading-relaxed text-ink'
                      : 'overflow-y-auto overflow-x-hidden p-2.5 font-mono text-xs leading-relaxed text-ink'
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
                      <p className="m-0 text-xs text-ink-3">
                        原文件可能被移动或删除，这条记录无法预览，也无法复制。
                      </p>
                    </div>
                  ) : (
                    <img
                      className="max-w-full max-h-[230px] rounded-[8px] object-contain"
                      src={detailClip.imageUrl}
                      alt={`剪贴板图片 ${detailClip.width ?? 0} × ${detailClip.height ?? 0}`}
                    />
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
                  className={`${inputWellCls} flex-1`}
                  value={noteDraft}
                  maxLength={200}
                  aria-label="剪贴板备注"
                  placeholder="添加备注，回车或返回自动保存（最多 200 字）"
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onKeyDown={(e) => handleNoteKeydown(e, detailClip)}
                  onBlur={() => void autoSaveNoteIfDirty(detailClip)}
                />
                <button
                  className={chipCls()}
                  type="button"
                  disabled={savingNote || noteDraft.trim() === (detailClip.note ?? '')}
                  onClick={() => void saveNote(detailClip)}
                >
                  保存备注
                </button>
                <button
                  className={chipCls(Boolean(detailClip.favorite))}
                  type="button"
                  disabled={savingNote}
                  aria-pressed={Boolean(detailClip.favorite)}
                  onClick={() => void saveNote(detailClip, !detailClip.favorite)}
                >
                  {detailClip.favorite ? '取消收藏' : '收藏'}
                </button>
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
                <button
                  className={btnGhostCls(true)}
                  type="button"
                  onClick={() => onDelete(detailClip)}
                >
                  删除
                </button>
                <span className="flex-1" />
                {detailClip.kind === 'image' && (
                  <>
                    <button
                      className={btnGhostCls()}
                      type="button"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void runClipboardOcr(detailClip.id)}
                    >
                      识别文字
                    </button>
                    <button
                      className={btnGhostCls()}
                      type="button"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void pinImage(detailClip.id)}
                    >
                      贴图
                    </button>
                    <button
                      className={btnGhostCls()}
                      type="button"
                      disabled={isImageBroken(detailClip)}
                      onClick={() => void previewImage(detailClip.id)}
                    >
                      预览 / 钉图
                    </button>
                  </>
                )}
                {detailClip.kind === 'text' && (
                  <>
                    <button
                      className={btnGhostCls()}
                      type="button"
                      disabled={savingClipSnippetId === detailClip.id}
                      onClick={() => void onSaveAsSnippet(detailClip)}
                    >
                      存为短语
                    </button>
                    <button
                      className={btnGhostCls()}
                      type="button"
                      onClick={() => onTranslate(detailClip)}
                    >
                      翻译这条
                    </button>
                    {formattedView && formattedText !== null && (
                      <button className={btnGhostCls()} type="button" onClick={onCopyFormatted}>
                        复制格式化结果
                      </button>
                    )}
                  </>
                )}
                <button
                  className={btnPrimaryCls}
                  type="button"
                  disabled={isImageBroken(detailClip)}
                  onClick={() => onCopy(detailClip)}
                >
                  {detailClip.kind === 'text' ? '复制原文' : '复制'}
                </button>
              </div>
            </section>
          ) : (
            <>
              {paused && (
                <div
                  className="col-span-full flex items-center gap-2 px-2.5 py-1.5 rounded-card bg-warning-weak border border-warning/30 text-xs text-ink"
                  role="status"
                >
                  <Icon className="shrink-0 text-warning" name="pause" size={13} />
                  <span className="flex-1">已暂停记录，新内容不会写入历史</span>
                  <button
                    className="px-2 py-0.5 rounded-chip bg-surface border border-line text-xs font-medium text-ink hover:bg-[var(--hover)] cursor-pointer"
                    type="button"
                    onClick={onTogglePause}
                  >
                    恢复记录
                  </button>
                </div>
              )}

              {filteredClips.length > 0 ? (
                <div
                  ref={listRef}
                  className="clip-list scroll-y col-span-full max-h-[340px] min-h-0 overflow-y-auto flex flex-col"
                  role="group"
                  aria-label="剪贴板记录"
                  onScroll={onListScroll}
                >
                  {pagedClips.map((clip, localIdx) => {
                    const kindInfo = inspectClipKind(clip)
                    const summary = clipSummary(clip)
                    const isActive = localIdx === activeIndex
                    return (
                      <div
                        key={clip.id}
                        className={[
                          'lg-glass-card my-0.5 shrink-0 group flex items-center gap-2 min-h-[44px] py-[7px] px-2 rounded-[10px] transition-colors duration-[var(--dur-fast)]',
                          isActive ? 'bg-accent-weak/85' : 'hover:bg-white/80'
                        ].join(' ')}
                        data-index={localIdx}
                        onMouseEnter={() => setActive(localIdx)}
                      >
                        {selecting && (
                          <input
                            className="shrink-0 accent-[var(--accent)]"
                            type="checkbox"
                            checked={selectedIds.has(clip.id)}
                            aria-label={`选择：${summary}`}
                            onChange={() => toggleSelected(clip.id)}
                          />
                        )}
                        <button
                          className="flex min-w-0 flex-1 items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer focus-visible:outline-none"
                          type="button"
                          tabIndex={-1}
                          aria-label={`${summary}，${clip.group}，${relativeTime(clip.copiedAt)}`}
                          onClick={() => (selecting ? toggleSelected(clip.id) : onCopy(clip))}
                        >
                          <span
                            className={[
                              'inline-flex items-center justify-center shrink-0 w-[20px] h-[20px] rounded-[6px] text-[10px] font-mono tabular-nums',
                              isActive
                                ? 'bg-accent/15 text-accent-ink font-semibold'
                                : 'bg-surface-2 text-ink-3'
                            ].join(' ')}
                            title={localIdx < 9 ? `按 Alt+${localIdx + 1} 快捷复制` : undefined}
                            aria-hidden="true"
                          >
                            {localIdx + 1}
                          </span>

                          <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                            <div className="truncate text-sm font-medium text-ink">
                              {clip.favorite ? '★ ' : ''}
                              {summary}
                            </div>
                            <div className="flex items-center gap-1.5 min-w-0 text-xs text-ink-3">
                              <span className="truncate">{clipMetaText(clip)}</span>
                              {clip.note && (
                                <span
                                  className="truncate text-ink-2"
                                  title={clip.note}
                                >
                                  {clip.note}
                                </span>
                              )}
                              {clip.imageMissing && (
                                <span className="shrink-0 px-1.5 py-[1px] rounded-chip bg-danger-weak text-danger text-[10px] font-medium">
                                  图片缺失
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        {!selecting && (
                          <div
                            className={[
                              'flex shrink-0 items-center gap-0.5 transition-opacity duration-[var(--dur-fast)]',
                              isActive ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
                            ].join(' ')}
                          >
                            {kindInfo?.type === 'url' && kindInfo.url && (
                              <button
                                className={iconBtnCls()}
                                type="button"
                                title="在新窗口打开链接"
                                aria-label={`打开链接：${summary}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  openDetectedUrl(kindInfo.url!)
                                }}
                              >
                                <Icon name="external" size={14} />
                              </button>
                            )}
                            {clip.kind === 'text' && (
                              <button
                                className={iconBtnCls()}
                                type="button"
                                title="AI 解读"
                                disabled={!clip.text?.trim()}
                                aria-label={`AI 解读：${summary}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  explainClip(clip)
                                }}
                              >
                                <Icon name="sparkles" size={14} />
                              </button>
                            )}
                            {clip.kind === 'image' && (
                              <>
                                <button
                                  className={iconBtnCls()}
                                  type="button"
                                  title="贴图到屏幕最前（Snipaste 置顶浮图）"
                                  disabled={isImageBroken(clip)}
                                  aria-label={`贴图：${summary}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void pinImage(clip.id)
                                  }}
                                >
                                  <Icon name="pin" size={14} />
                                </button>
                                <button
                                  className={iconBtnCls()}
                                  type="button"
                                  title="预览 / 钉图"
                                  disabled={isImageBroken(clip)}
                                  aria-label={`预览图片：${summary}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void previewImage(clip.id)
                                  }}
                                >
                                  <Icon name="image" size={14} />
                                </button>
                              </>
                            )}
                            {clip.kind === 'text' && (
                              <button
                                className={iconBtnCls()}
                                type="button"
                                title="存为常用短语"
                                disabled={savingClipSnippetId === clip.id}
                                aria-label={`存为常用短语：${summary}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void onSaveAsSnippet(clip)
                                }}
                              >
                                <Icon name="bookmark" size={14} />
                              </button>
                            )}
                            <button
                              className={iconBtnCls()}
                              type="button"
                              title="查看详情"
                              aria-label={`查看详情：${summary}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                openDetail(clip.id)
                              }}
                            >
                              <Icon name="info" size={14} />
                            </button>
                            <button
                              className={iconBtnCls({ danger: true })}
                              type="button"
                              title="删除记录"
                              aria-label={`删除这条记录：${summary}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                onDelete(clip)
                              }}
                            >
                              <Icon name="trash" size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="col-span-full flex flex-col items-center justify-center gap-1.5 py-10 px-4 text-center text-ink-3">
                  <Icon name={clips.length ? 'search' : 'clipboard'} size={26} />
                  <p className="m-0 text-sm font-medium text-ink-2">
                    {clips.length ? '没有匹配的记录' : '还没有剪贴板记录'}
                  </p>
                  <p className="m-0 text-xs text-ink-3 max-w-[320px]">
                    {clips.length
                      ? '换个关键词，或切到「全部」分组再试。'
                      : '复制任意文本、网址或图片，历史会按时间倒序出现在这里。'}
                  </p>
                </div>
              )}
            </>
          )}
        </>
      ) : editingSnippet ? (
        /* ==================== 分支二：新建 / 编辑常用短语 ==================== */
        <section className="flex flex-1 min-h-0 flex-col gap-2.5" aria-label="编辑常用短语">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-line">
            <button
              className="inline-flex items-center gap-1 h-[26px] px-2 rounded-chip bg-transparent border border-line text-xs font-medium text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
              type="button"
              onClick={cancelEditSnippet}
            >
              <Icon name="back" size={14} />
              <span>返回常用短语</span>
            </button>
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

          <div className="scroll-y flex-1 min-h-0 max-h-[380px] overflow-y-auto pr-1 flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-ink-2">类型</span>
              <div
                className="inline-flex items-center gap-1 p-0.5 rounded-chip bg-surface-2 border border-line"
                role="radiogroup"
                aria-label="短语类型"
              >
                <button
                  className={[
                    'inline-flex items-center gap-1 h-[24px] px-2.5 rounded-chip text-xs font-medium border-0 transition-colors duration-[var(--dur-fast)] cursor-pointer',
                    !isEditingCredential
                      ? 'bg-surface text-ink shadow-soft'
                      : 'bg-transparent text-ink-3 hover:text-ink-2'
                  ].join(' ')}
                  type="button"
                  role="radio"
                  aria-checked={!isEditingCredential}
                  onClick={() => switchDraftKind('text')}
                >
                  普通短语
                </button>
                <button
                  className={[
                    'inline-flex items-center gap-1 h-[24px] px-2.5 rounded-chip text-xs font-medium border-0 transition-colors duration-[var(--dur-fast)] cursor-pointer',
                    isEditingCredential
                      ? 'bg-surface text-ink shadow-soft'
                      : 'bg-transparent text-ink-3 hover:text-ink-2'
                  ].join(' ')}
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
                    <button
                      className={chipCls()}
                      type="button"
                      onClick={() => {
                        setCustomGroupMode(true)
                        setCustomGroupName('')
                      }}
                    >
                      + 新分组
                    </button>
                  </>
                ) : (
                  <>
                    <input
                      value={customGroupName}
                      className="w-[130px] h-[28px] px-2 rounded-[8px] bg-well border border-line text-xs text-ink placeholder:text-ink-3 shadow-[var(--well-shadow)] outline-none focus:border-accent/60"
                      type="text"
                      maxLength={40}
                      placeholder="输入新分组名"
                      aria-label="新分组名称"
                      onChange={(e) => setCustomGroupName(e.target.value)}
                    />
                    <button
                      className={chipCls()}
                      type="button"
                      onClick={() => setCustomGroupMode(false)}
                    >
                      选已有
                    </button>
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
                    <button
                      className="absolute right-1 inline-flex items-center justify-center w-[26px] h-[26px] rounded-[6px] bg-transparent border-0 text-ink-3 hover:bg-[var(--hover)] hover:text-ink cursor-pointer"
                      type="button"
                      aria-pressed={showDraftPassword}
                      aria-label={showDraftPassword ? '隐藏密码' : '显示密码'}
                      title={showDraftPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowDraftPassword((prev) => !prev)}
                    >
                      <Icon name={showDraftPassword ? 'eye-off' : 'eye'} size={14} />
                    </button>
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

                <p className="m-0 px-2.5 py-2 rounded-card bg-surface-2 border border-line text-xs leading-relaxed text-ink-3">
                  密码仅在本机加密保存，列表隐藏明文且复制自动跳过剪贴板历史，不会自动粘贴。
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-1" role="group" aria-label="插入动态占位符">
                  <span className="text-xs text-ink-3 mr-0.5">插入变量：</span>
                  {variablePresets.map((preset) => (
                    <button
                      key={preset.token}
                      className="inline-flex items-center h-[22px] px-2 rounded-chip bg-surface-2 border border-line text-[11px] font-medium text-ink-2 hover:bg-[var(--hover)] hover:text-ink cursor-pointer transition-colors duration-[var(--dur-fast)]"
                      type="button"
                      title={preset.title}
                      onClick={() => insertVariable(preset.token)}
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-ink-2">短语内容</span>
                  <textarea
                    ref={snippetBodyRef}
                    value={editingSnippet.content}
                    className="w-full min-h-[96px] p-2.5 rounded-[9px] bg-well border border-line text-sm leading-relaxed text-ink placeholder:text-ink-3 shadow-[var(--well-shadow)] outline-none resize-y focus:border-accent/60 focus-visible:ring-2 focus-visible:ring-accent/25"
                    rows={4}
                    maxLength={20000}
                    spellCheck={false}
                    placeholder="输入短语正文，支持点击上方按钮插入 {{date}}、{{time}}、{{clipboard}} 等变量；复制时仅写入剪贴板，不会自动发送。"
                    onChange={(e) =>
                      setEditingSnippet((prev) =>
                        prev ? { ...prev, content: e.target.value } : prev
                      )
                    }
                  />
                </label>

                {draftHasVariables && (
                  <div
                    className="p-2.5 rounded-card bg-surface-2 border border-line flex flex-col gap-1"
                    role="status"
                  >
                    <div className="text-[11px] font-medium text-ink-3">动态拼装实时预览</div>
                    <div className="text-xs leading-relaxed text-ink whitespace-pre-wrap break-words font-mono">
                      {draftPreviewText}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-line">
            {editingOriginal && (
              <>
                <button
                  className={btnGhostCls(true)}
                  type="button"
                  disabled={deletingSnippet}
                  onClick={() => void performDeleteSnippet(editingOriginal.id)}
                >
                  删除
                </button>
                {canMoveSnippet(editingOriginal, -1) && (
                  <button
                    className={btnGhostCls()}
                    type="button"
                    onClick={() => void moveSnippetOrder(editingOriginal, -1)}
                  >
                    上移
                  </button>
                )}
                {canMoveSnippet(editingOriginal, 1) && (
                  <button
                    className={btnGhostCls()}
                    type="button"
                    onClick={() => void moveSnippetOrder(editingOriginal, 1)}
                  >
                    下移
                  </button>
                )}
                {!isEditingCredential && hasSnippetVariables(editingOriginal.content) && (
                  <button
                    className={btnGhostCls()}
                    type="button"
                    title="不展开变量，复制原始模板花括号"
                    onClick={() => void onCopySnippet(editingOriginal, true)}
                  >
                    原样复制
                  </button>
                )}
              </>
            )}
            <span className="flex-1" />
            <button className={btnGhostCls()} type="button" onClick={cancelEditSnippet}>
              取消
            </button>
            <button
              className={btnPrimaryCls}
              type="button"
              disabled={!canSubmitSnippet}
              onClick={() => void submitSnippet()}
            >
              {savingSnippet ? '保存中…' : isEditingCredential ? '保存账密' : '保存短语'}
            </button>
          </div>
        </section>
      ) : (
        /* ==================== 分支二：常用短语列表视图 ==================== */
        <>
          <div className="col-start-2 row-start-2 min-w-0 flex items-center gap-1.5">
            <div
              className="chips flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
              role="group"
              aria-label="按短语分组筛选"
            >
              {snippetGroupFilters.map((g) => (
                <button
                  key={g}
                  className={chipCls(g === snippetGroup)}
                  type="button"
                  aria-pressed={g === snippetGroup}
                  onClick={() => setSnippetGroup(g)}
                >
                  {g}
                </button>
              ))}
            </div>
            <div className="shrink-0 flex items-center" role="group" aria-label="置顶筛选">
              <button
                className={chipCls(snippetPinnedOnly)}
                type="button"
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
                只看置顶
              </button>
            </div>
          </div>

          {snippetDeletePrompt && (
            <div
              className="col-span-full flex flex-wrap items-center gap-2 px-2.5 py-2 rounded-card bg-danger-weak border border-danger/25 text-xs text-ink"
              role="alert"
            >
              <span className="flex-1 min-w-[140px]">
                删除置顶短语「{snippetDeletePrompt.title}」？
              </span>
              <button
                className={btnGhostCls(true)}
                type="button"
                disabled={deletingSnippet}
                onClick={() => void performDeleteSnippet(snippetDeletePrompt.id)}
              >
                确认删除
              </button>
              <button
                className={chipCls()}
                type="button"
                disabled={deletingSnippet}
                onClick={() => setSnippetDeletePrompt(null)}
              >
                取消
              </button>
            </div>
          )}

          {filteredSnippets.length > 0 ? (
            <div
              ref={snippetListRef}
              className="clip-list scroll-y col-span-full max-h-[340px] min-h-0 overflow-y-auto flex flex-col"
              role="group"
              aria-label="常用短语列表"
            >
              {filteredSnippets.map((snippet, index) => {
                const isCred = snippet.kind === 'credential'
                const isActive = index === snippetActiveIndex
                const accountCopied = copiedBadgeKey === `${snippet.id}:account`
                const passwordCopied = copiedBadgeKey === `${snippet.id}:password`
                return (
                  <div
                    key={snippet.id}
                    className={[
                      'group shrink-0 flex items-center gap-2 min-h-[44px] py-[7px] px-1.5 border-b border-line last:border-b-0 rounded-[8px] transition-colors duration-[var(--dur-fast)]',
                      isActive ? 'bg-accent-weak' : 'hover:bg-[var(--hover)]'
                    ].join(' ')}
                    data-index={index}
                    onMouseEnter={() =>
                      useHubStore.setState((prev) => ({
                        ui: { ...prev.ui, snippetActiveIndex: index }
                      }))
                    }
                  >
                    <div className="min-w-0 flex-1 flex flex-col gap-1.5">
                      <button
                        className="flex min-w-0 w-full items-center gap-2 bg-transparent border-0 p-0 text-left cursor-pointer focus-visible:outline-none"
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
                            'inline-flex items-center justify-center shrink-0 w-[26px] h-[26px] rounded-[7px]',
                            isCred || snippet.pinned
                              ? 'bg-accent-weak text-accent-ink'
                              : 'bg-surface-2 text-ink-2'
                          ].join(' ')}
                        >
                          <Icon
                            name={isCred ? 'key' : snippet.pinned ? 'pin' : 'bookmark'}
                            size={15}
                          />
                        </div>

                        <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                          <div className="flex items-center gap-1.5 min-w-0 text-sm font-medium text-ink">
                            <span className="truncate">{snippet.title}</span>
                            {isCred ? (
                              <span className="shrink-0 px-1.5 py-[1px] rounded-chip bg-accent-weak text-accent-ink text-[10px] font-medium">
                                账密
                              </span>
                            ) : hasSnippetVariables(snippet.content) ? (
                              <span className="shrink-0 px-1.5 py-[1px] rounded-chip bg-surface-2 border border-line text-ink-2 text-[10px] font-medium">
                                动态
                              </span>
                            ) : null}
                          </div>
                          {isCred ? (
                            <div className="flex items-center gap-1.5 min-w-0 text-xs text-ink-3">
                              <span
                                className="truncate"
                                title={`账号：${snippet.account || ''}`}
                              >
                                账号：{snippet.account || '未填写'}
                                {snippet.content ? ` · ${snippetSummary(snippet.content)}` : ''}
                              </span>
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 min-w-0 text-xs text-ink-3">
                              <span className="truncate">
                                {snippet.group} · {snippetSummary(snippet.content)}
                              </span>
                            </div>
                          )}
                        </div>
                      </button>

                      {isCred && (
                        <div className="flex flex-wrap items-center gap-1.5 pl-[34px]">
                          <button
                            className={[
                              'inline-flex items-center gap-1 h-[22px] px-2 rounded-chip border text-[11px] font-medium transition-colors duration-[var(--dur-fast)] cursor-pointer',
                              accountCopied
                                ? 'bg-accent-weak text-accent-ink border-transparent'
                                : 'bg-transparent text-ink-2 border-line hover:bg-[var(--hover)] hover:text-ink'
                            ].join(' ')}
                            type="button"
                            aria-label={`复制账号：${snippet.title}`}
                            onClick={() => void onCopySnippet(snippet, false, 'account')}
                          >
                            <Icon name={accountCopied ? 'check' : 'copy'} size={11} />
                            <span>{accountCopied ? '已复制账号' : '复制账号'}</span>
                          </button>
                          <button
                            className={[
                              'inline-flex items-center gap-1 h-[22px] px-2 rounded-chip border text-[11px] font-medium transition-colors duration-[var(--dur-fast)] cursor-pointer',
                              passwordCopied
                                ? 'bg-accent-weak text-accent-ink border-transparent'
                                : 'bg-transparent text-ink-2 border-line hover:bg-[var(--hover)] hover:text-ink'
                            ].join(' ')}
                            type="button"
                            title="复制密码（不记入剪贴板历史）"
                            aria-label={`复制密码：${snippet.title}`}
                            onClick={() => void onCopySnippet(snippet, false, 'password')}
                          >
                            <Icon name={passwordCopied ? 'check' : 'key'} size={11} />
                            <span>{passwordCopied ? '已复制密码' : '复制密码'}</span>
                          </button>
                        </div>
                      )}
                    </div>

                    <div
                      className={[
                        'flex shrink-0 items-center gap-0.5 transition-opacity duration-[var(--dur-fast)]',
                        isActive ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
                      ].join(' ')}
                    >
                      <PressButton
                        pressPose={pressPose}
                        className={iconBtnCls({ pinned: snippet.pinned })}
                        type="button"
                        title={snippet.pinned ? '取消置顶' : '置顶短语'}
                        aria-label={`${snippet.pinned ? '取消置顶' : '置顶'}：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          pulseSnippetPin(snippet, e)
                        }}
                      >
                        <span className="pin-icon-wrap inline-flex items-center justify-center">
                          <Icon name="pin" size={14} />
                        </span>
                      </PressButton>
                      <button
                        className={iconBtnCls()}
                        type="button"
                        title="编辑短语"
                        aria-label={`编辑短语：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          openEditSnippet(snippet)
                        }}
                      >
                        <Icon name="edit" size={14} />
                      </button>
                      <button
                        className={iconBtnCls({ danger: true })}
                        type="button"
                        title="删除短语"
                        aria-label={`删除短语：${snippet.title}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          onRequestDeleteSnippet(snippet)
                        }}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="col-span-full flex flex-col items-center justify-center gap-1.5 py-10 px-4 text-center text-ink-3">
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
                    ? '暂无账密记录'
                    : '没有匹配的常用短语'
                  : '还没有常用短语'}
              </p>
              <p className="m-0 text-xs text-ink-3 max-w-[320px]">{emptySnippetHint}</p>
              {(!snippets.length || snippetGroup === '账密') && (
                <button
                  className={`${btnPrimaryCls} mt-1.5`}
                  type="button"
                  onClick={openCreateSnippet}
                >
                  {snippetGroup === '账密' ? '新建第一条账密' : '新建第一条短语'}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {isHistoryView && showingList ? (
        <footer className="col-span-full flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line text-xs text-ink-3">
          <span className="tabular-nums">
            {filteredClips.length} 条{hasMoreClips ? ' · 向下滚动继续加载' : ''}
          </span>
          <span className="inline-flex flex-wrap items-center gap-1.5">
            <kbd className={kbdCls}>↑↓</kbd>选择 <kbd className={kbdCls}>Enter</kbd>复制{' '}
            <kbd className={kbdCls}>Alt+1~9</kbd>直接复制
          </span>
        </footer>
      ) : (
        <footer className="col-span-full pt-2 border-t border-line text-xs text-ink-3">
          {footerHint}
        </footer>
      )}
    </div>
  )
}

export default ClipboardPopover
