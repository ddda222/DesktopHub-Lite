/**
 * 翻译与通用 AI 快问一体化面板（单行 28–30px 纯字顶栏 + 活体语种 IslandPopover + 态驱动画布）：
 * - 顶栏 1 行整合：翻译/快问纯字页签 + 翻译模式活体语种下拉（自动/译中/译英）+ 历史 / 独立窗 / 关闭；
 * - 翻译模式：空态内联「填入剪贴板」、有字态右上静默「清空」、保留折叠原文条与回填原文重译；
 * - 快问模式：多轮对话、安全 Markdown 渲染、一键复制与连续追问；
 * - 历史视图：无框纯字筛选、发丝线列表、分页与完整历史详情（复制/回填/转快问）。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  useDirectionalStagger,
  useDirectionalTabDir,
  useListDirectionalSignal
} from '@/components/DirectionalPane'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { IslandPopover, IslandPopoverItem } from '@/components/IslandPopover'
import OverlayScrollbarRail from '@/components/OverlayScrollbar'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import { QuietMoreMenu } from '@/components/quiet/QuietMoreMenu'
import {
  QuietRow,
  QuietRowButton,
  QuietRowGlyph,
  QuietRowSub,
  QuietRowSubEm,
  QuietRowTitle,
  QuietSwapLabel
} from '@/components/quiet/QuietRow'
import type { QuietMenuItem } from '@/components/quiet/types'
import '@/components/quiet/quiet-calm.css'
import { QuietPreviewLayout } from '@/components/quiet/QuietPreviewLayout'
import {
  QuietField,
  QuietFields,
  QuietIconButton,
  QuietPill,
  QuietPillRow,
  QuietPreviewSheet
} from '@/components/quiet/QuietPreviewSheet'
import { QuietCardStackArt, QuietEmptyState } from '@/components/quiet/QuietEmptyState'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'
import type { QuietPreviewMode } from '@/components/quiet/types'
import { RbGradualBlur, RbSpecularButton, RbThoughtLine } from '@/components/rb'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { invokeHost } from '@/lib/desktop/desktop'
import type { TranslateDirection } from '@/lib/desktop/types'
import { renderSimpleMarkdownHtml } from '@/features/files/filePreviewFormat'
import {
  cancelTranslation,
  clearAskConversation,
  clearTranslationHistory,
  closePanel,
  continueAskFromTranslation,
  deleteTranslationHistoryItem,
  loadTranslationHistory,
  openHistoryItem,
  pushToast,
  setAskInput,
  setTranslationDirection,
  setTranslationMode,
  setTranslationSource,
  submitQuickAsk,
  submitTranslation,
  useActiveMotionPreset,
  useHubStore,
  type TranslationHistoryItem
} from '@/store'
import { useDelayedLoading } from '@/lib/useDelayedLoading'
import { useWidthLock } from '@/lib/useWidthLock'
import { preprocessStreamingMarkdown } from './streamingMarkdown'
import { useBufferedStream } from './useBufferedStream'
import './translation.css'

/** Markdown 正文里的链接：只放行 http(s) 并交给 open_external_url，# 锚点不拦，其余一律不导航 */
function interceptMarkdownLink(e: ReactMouseEvent<HTMLElement>, onLinkClick: (href: string) => void) {
  const anchor = (e.target as HTMLElement | null)?.closest('a[href]') as HTMLAnchorElement | null
  if (!anchor) return
  const href = anchor.getAttribute('href') ?? ''
  if (href.startsWith('#')) return
  e.preventDefault()
  if (/^https?:\/\//i.test(href)) {
    onLinkClick(href)
  }
}

/**
 * 仅对本轮新生成的最后一条快问回答启用稳速缓冲 + 轻柔焦浮现 + 未闭合 Markdown 预处理；
 * 历史加载与组件重渲染时绝不重播动画。
 */
function StreamingAskAnswer({
  answer,
  active,
  reducedMotion,
  onProgress,
  onLinkClick
}: {
  answer: string
  active: boolean
  reducedMotion: boolean
  onProgress?: () => void
  onLinkClick: (href: string) => void
}) {
  const { displayedText, isDraining } = useBufferedStream(answer, {
    enabled: active,
    streaming: false,
    finishDurationMs: 260,
    reducedMotion
  })

  useEffect(() => {
    if (isDraining) onProgress?.()
  }, [displayedText, isDraining, onProgress])

  const renderedHtml = useMemo(
    () => renderSimpleMarkdownHtml(isDraining ? preprocessStreamingMarkdown(displayedText) : displayedText),
    [displayedText, isDraining]
  )

  return (
    <div
      className={`ask-markdown text-ink text-body leading-[1.66] [overflow-wrap:anywhere] select-text${
        isDraining && !reducedMotion ? ' dhl-stream-chunk-in' : ''
      }`}
      onClick={(e) => interceptMarkdownLink(e, onLinkClick)}
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  )
}

export interface TranslationPanelProps {
  standalone?: boolean
}

const MAX_CHARS = 5000
const NEAR_LIMIT = 4500
const TRANS_VIEW_ORDER = ['translate', 'ask', 'history', 'history-detail'] as const
const TRANS_HISTORY_FILTER_ORDER = ['all', 'translate', 'ask'] as const

const TARGET_OVERRIDES: ReadonlyArray<{ value: TranslateDirection; label: string; short: string }> = [
  { value: 'auto', label: '自动', short: '自动' },
  { value: 'en-zh', label: '译中文', short: '译中' },
  { value: 'zh-en', label: '译英文', short: '译英' }
]

function directionLabel(dir?: string | null): string {
  if (dir === 'en-zh') return '译中文'
  if (dir === 'zh-en') return '译英文'
  return '自动识别'
}

function directionShort(dir?: string | null): string {
  if (dir === 'en-zh') return '译中'
  if (dir === 'zh-en') return '译英'
  return '自动'
}

function askTurnCount(item: TranslationHistoryItem): number {
  const userTurns = item.messages.filter((msg) => msg.role === 'user').length
  return Math.max(1, userTurns)
}

function formatRelativeTime(ts: number): string {
  if (!ts) return ''
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins}分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}小时前`
  const days = Math.floor(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days}天前`
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function formatExactTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function summarizePreview(text: string): string {
  const single = text.replace(/^译文：/, '').replace(/\s+/g, ' ').trim()
  if (!single) return '暂无内容'
  return single
}

/** 历史详情在预览侧板里展示（视图键沿用 history-detail） */
const HISTORY_DETAIL_VIEW = 'history-detail'
/** 面板宽度不足以分栏时，预览侧板改为覆盖式 */
const SPLIT_PREVIEW_MIN_WIDTH = 420
const COPY_DONE_MS = 1200

function askFirstQuestion(item: TranslationHistoryItem): string {
  return item.messages.find((msg) => msg.role === 'user')?.content ?? item.sourceText
}

function askLastAnswer(item: TranslationHistoryItem): string {
  for (let i = item.messages.length - 1; i >= 0; i -= 1) {
    if (item.messages[i].role === 'assistant') return item.messages[i].content
  }
  return item.resultText
}

/**
 * 面板内复制：成功时由按钮原位换对勾（done 键 1.2s 后复原），失败仍走岛内回执说明原因。
 */
function useInlineCopy() {
  const [doneKey, setDoneKey] = useState<string | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])
  const copy = useCallback(async (key: string, text: string) => {
    if (!text) return
    let ok = false
    try {
      await invokeHost('copy_translation_result', { text })
      ok = true
    } catch (error) {
      pushToast(String(error), 'error')
    }
    if (!mountedRef.current) return
    setDoneKey(ok ? key : null)
    setFailedKey(ok ? null : key)
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setDoneKey(null)
      setFailedKey(null)
    }, COPY_DONE_MS)
  }, [])
  return { doneKey, failedKey, copy }
}

/** 按面板实际宽度选分栏 / 覆盖式预览 */
function usePreviewMode(ref: { current: HTMLElement | null }): QuietPreviewMode {
  const [mode, setMode] = useState<QuietPreviewMode>('split')
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const apply = () => {
      const next: QuietPreviewMode = el.clientWidth >= SPLIT_PREVIEW_MIN_WIDTH ? 'split' : 'overlay'
      setMode((prev) => (prev === next ? prev : next))
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return mode
}

export function TranslationPanel({ standalone = false }: TranslationPanelProps) {
  const mode = useHubStore((s) => s.translation.mode)
  const source = useHubStore((s) => s.translation.source)
  const direction = useHubStore((s) => s.translation.direction)
  const status = useHubStore((s) => s.translation.status)
  const result = useHubStore((s) => s.translation.result)
  const error = useHubStore((s) => s.translation.error)
  const filledFromClip = useHubStore((s) => s.translation.filledFromClip)
  const askInput = useHubStore((s) => s.translation.askInput)
  const askStatus = useHubStore((s) => s.translation.askStatus)
  const askError = useHubStore((s) => s.translation.askError)
  const askHistory = useHubStore((s) => s.translation.askHistory)
  const historyItems = useHubStore((s) => s.translation.history)
  const clips = useHubStore((s) => s.clips)
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  const askThreadRef = useRef<HTMLDivElement | null>(null)
  const translateResultRef = useRef<HTMLDivElement | null>(null)
  const historyScrollRef = useRef<HTMLDivElement | null>(null)
  const bodyStageRef = useRef<HTMLDivElement | null>(null)
  const historyStageRef = useRef<HTMLDivElement | null>(null)
  const langBtnRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLElement | null>(null)
  const historySearchRef = useRef<HTMLInputElement | null>(null)
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const askTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const lastAskQuestionRef = useRef('')
  const clearHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyFilter, setHistoryFilter] = useState<'all' | 'translate' | 'ask'>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [detailHistoryId, setDetailHistoryId] = useState<string | null>(null)
  const [historySel, setHistorySel] = useState(0)
  const [, setConfirmClearHistory] = useState(false)
  const [sourceExpanded, setSourceExpanded] = useState(false)
  const [langMenuOpen, setLangMenuOpen] = useState(false)
  const inlineCopy = useInlineCopy()
  const previewMode = usePreviewMode(panelRef)

  useEffect(() => {
    if (status === 'loading' || status === 'done') {
      setSourceExpanded(false)
    }
  }, [status])

  useEffect(() => {
    void loadTranslationHistory()
    return () => {
      if (clearHistoryTimerRef.current) {
        clearTimeout(clearHistoryTimerRef.current)
        clearHistoryTimerRef.current = null
      }
    }
  }, [])

  const isAskMode = mode === 'ask'
  const isLoading = status === 'loading'
  const count = source.length
  const hasSource = source.length > 0
  const nearLimit = count > NEAR_LIMIT
  const atLimit = count >= MAX_CHARS
  const resultText = result?.text ?? ''
  const resultMeta = useMemo(() => {
    if (!result) return ''
    return `${result.model} · 耗时 ${(result.elapsedMs / 1000).toFixed(1)}s`
  }, [result])
  const resultMetaTitle = result ? `${result.provider} · ${resultMeta}` : ''

  const askLoading = askStatus === 'loading'
  const showTranslateSpinner = useDelayedLoading(isLoading)
  const showAskSpinner = useDelayedLoading(askLoading)
  const translateBtnLock = useWidthLock(showTranslateSpinner)
  const askBtnLock = useWidthLock(showAskSpinner)
  const askCount = askInput.length
  const askNearLimit = askCount > NEAR_LIMIT
  const askAtLimit = askCount >= MAX_CHARS

  // 记录组件挂载时已存在的历史 turn ID，确保重渲染/加载历史绝不重播流式动画
  const settledTurnIdsRef = useRef<Set<string> | null>(null)
  if (settledTurnIdsRef.current === null) {
    settledTurnIdsRef.current = new Set(askHistory.map((turn) => turn.id))
  }
  const [liveAskTurnId, setLiveAskTurnId] = useState<string | null>(null)
  const prevAskLoadingRef = useRef(askLoading)
  useEffect(() => {
    if (prevAskLoadingRef.current && !askLoading && askStatus === 'done' && askHistory.length > 0) {
      const latest = askHistory[askHistory.length - 1]
      if (latest && !settledTurnIdsRef.current?.has(latest.id)) {
        setLiveAskTurnId(latest.id)
      }
    }
    prevAskLoadingRef.current = askLoading
  }, [askLoading, askStatus, askHistory])

  // 不抢占用户滚动：仅当用户停留在底部附近时自动跟底；回翻立即浮现「回到底部」胶囊
  const isPinnedToBottomRef = useRef(true)
  const [showJumpToBottom, setShowJumpToBottom] = useState(false)

  const handleAskScroll = useCallback(() => {
    const el = askThreadRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const nearBottom = distFromBottom <= 28
    isPinnedToBottomRef.current = nearBottom
    setShowJumpToBottom((prev) => (prev === !nearBottom ? prev : !nearBottom))
  }, [])

  const scrollAskToBottom = useCallback(
    (force = false) => {
      const el = askThreadRef.current
      if (!el) return
      if (!force && !isPinnedToBottomRef.current) return
      if (force) {
        isPinnedToBottomRef.current = true
        setShowJumpToBottom(false)
        el.scrollTo({
          top: el.scrollHeight,
          behavior: reducedMotion ? 'auto' : 'smooth'
        })
      } else {
        el.scrollTop = el.scrollHeight
      }
    },
    [reducedMotion]
  )

  const handleAskLinkClick = useCallback((href: string) => {
    void invokeHost('open_external_url', { url: href }).catch(() => {})
  }, [])

  const historyCount = historyItems.length
  const filteredHistoryItems = useMemo(() => {
    const q = historyQuery.trim().toLowerCase()
    return historyItems.filter((item) => {
      if (historyFilter !== 'all' && item.mode !== historyFilter) return false
      if (!q) return true
      if (
        item.title.toLowerCase().includes(q) ||
        item.sourceText.toLowerCase().includes(q) ||
        item.resultText.toLowerCase().includes(q) ||
        (item.model ?? '').toLowerCase().includes(q)
      ) {
        return true
      }
      return item.messages.some((msg) => msg.content.toLowerCase().includes(q))
    })
  }, [historyItems, historyFilter, historyQuery])

  // 历史为滚动列表（与剪贴板一致：全部行在 DOM 中，底部 16px 渐隐 + 悬浮细滚动条，选中变化时滚进可见区）
  const historyListRef = useRef<HTMLDivElement | null>(null)

  // 预览只展示当前筛选结果里的条目：被筛掉 / 删除的记录不再留在侧板里
  const detailHistoryItem = useMemo<TranslationHistoryItem | null>(() => {
    if (!detailHistoryId) return null
    return filteredHistoryItems.find((item) => item.id === detailHistoryId) ?? null
  }, [filteredHistoryItems, detailHistoryId])

  useEffect(() => {
    if (detailHistoryId && !filteredHistoryItems.some((item) => item.id === detailHistoryId)) {
      setDetailHistoryId(null)
    }
  }, [filteredHistoryItems, detailHistoryId])

  // 选中行跟随筛选/搜索结果收缩；换一组内容从第 1 行看起
  const historySelSafe = Math.max(0, Math.min(historySel, filteredHistoryItems.length - 1))
  useEffect(() => {
    setHistorySel(0)
    setDetailHistoryId(null)
    historyListRef.current?.scrollTo({ top: 0 })
  }, [historyFilter, historyQuery])
  // 选中变化（键盘 / 点击）时把选中行滚进可见区（block: nearest，已可见则不动；scroll-padding 让开底部渐隐）
  useEffect(() => {
    if (!historyOpen) return
    historyListRef.current
      ?.querySelector<HTMLElement>(`[data-quiet-row][data-index="${historySelSafe}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [historyOpen, historySelSafe])

  const latestClipText = useMemo(
    () => clips.find((item) => item.kind === 'text' && !!item.text?.trim())?.text ?? '',
    [clips]
  )

  useEffect(() => {
    scrollAskToBottom(false)
  }, [askHistory.length, scrollAskToBottom])

  // 思考中 / 出错提示追加在对话底部：停留在底部时跟随露出
  useEffect(() => {
    if (askStatus === 'loading' || askStatus === 'error') scrollAskToBottom(false)
  }, [askStatus, scrollAskToBottom])

  const resetClearHistoryConfirm = useCallback(() => {
    if (clearHistoryTimerRef.current) {
      clearTimeout(clearHistoryTimerRef.current)
      clearHistoryTimerRef.current = null
    }
    setConfirmClearHistory(false)
  }, [])

  const dismiss = useCallback(() => {
    if (standalone) {
      cancelTranslation()
      void invokeHost('close_translation_window')
    } else {
      closePanel()
    }
  }, [standalone])

  // 独立无边框窗口支持按住顶栏空白区拖动窗口
  const onHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!standalone || event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, textarea, select, a, [role="tab"]')) return
      void getCurrentWindow().startDragging()
    },
    [standalone]
  )

  const openSeparateWindow = useCallback(async () => {
    try {
      await invokeHost('open_translation_window', { focus: true })
    } catch (err) {
      pushToast(`无法打开独立翻译窗口：${String(err)}`, 'error')
    }
  }, [])

  const toggleHistoryView = useCallback(() => {
    setLangMenuOpen(false)
    if (historyOpen) {
      setHistoryOpen(false)
      setDetailHistoryId(null)
      resetClearHistoryConfirm()
      return
    }
    setHistoryOpen(true)
    setDetailHistoryId(null)
    void loadTranslationHistory(true)
  }, [historyOpen, resetClearHistoryConfirm])

  /**
   * 焦点归还：预览收起（inert 后卸载）或点了会随即卸载的按钮后，焦点会掉到 body，面板 onKeyDown 收不到任何键。
   * 历史视图交还列表（空列表交搜索框），工作区交还当前输入框，都没有时交面板根节点。
   */
  const historyOpenRef = useRef(historyOpen)
  historyOpenRef.current = historyOpen
  const isAskModeRef = useRef(isAskMode)
  isAskModeRef.current = isAskMode
  const restorePanelFocus = useCallback(() => {
    const panel = panelRef.current
    if (!panel || !panel.isConnected) return
    const candidates: Array<HTMLElement | null> = historyOpenRef.current
      ? [historyListRef.current, historySearchRef.current]
      : isAskModeRef.current
        ? [askTextareaRef.current]
        : [sourceTextareaRef.current, translateResultRef.current]
    const target = candidates.find((el) => el && el.isConnected && !el.closest('[inert]')) ?? panel
    target.focus({ preventScroll: true })
  }, [])
  const focusAfterUnmount = useCallback(() => {
    requestAnimationFrame(restorePanelFocus)
  }, [restorePanelFocus])

  // 兜底：面板内焦点元素被卸载 / 变 inert 后，下一帧把焦点还给面板（浮层菜单打开时不抢）
  useEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const onFocusOut = () =>
      requestAnimationFrame(() => {
        const ae = document.activeElement
        if (ae && ae !== document.body && ae !== document.documentElement) return
        if (document.querySelector('[data-island-floating-menu="true"]')) return
        restorePanelFocus()
      })
    panel.addEventListener('focusout', onFocusOut)
    return () => panel.removeEventListener('focusout', onFocusOut)
  }, [restorePanelFocus])

  const closeHistoryPreview = useCallback(() => {
    setDetailHistoryId(null)
    focusAfterUnmount()
  }, [focusAfterUnmount])

  const onDeleteHistoryEntry = useCallback(
    async (id: string) => {
      if (detailHistoryId === id) setDetailHistoryId(null)
      focusAfterUnmount()
      await deleteTranslationHistoryItem(id)
    },
    [detailHistoryId, focusAfterUnmount]
  )

  const focusAskWorkspace = useCallback(() => {
    requestAnimationFrame(() => {
      if (askThreadRef.current) {
        askThreadRef.current.scrollTop = askThreadRef.current.scrollHeight
      }
      askTextareaRef.current?.focus()
    })
  }, [])

  const focusTranslateWorkspace = useCallback(() => {
    requestAnimationFrame(() => {
      sourceTextareaRef.current?.focus()
    })
  }, [])

  const onSelectHistoryItem = useCallback(
    (item: TranslationHistoryItem) => {
      if (item.mode === 'ask') {
        openHistoryItem(item)
        setHistoryOpen(false)
        setDetailHistoryId(null)
        resetClearHistoryConfirm()
        focusAskWorkspace()
        return
      }
      setDetailHistoryId(item.id)
    },
    [resetClearHistoryConfirm, focusAskWorkspace]
  )

  const onRefillTranslationFromDetail = useCallback(
    (item: TranslationHistoryItem) => {
      openHistoryItem(item)
      setHistoryOpen(false)
      setDetailHistoryId(null)
      resetClearHistoryConfirm()
      focusTranslateWorkspace()
    },
    [resetClearHistoryConfirm, focusTranslateWorkspace]
  )

  const onAskFollowUpFromDetail = useCallback(
    (item: TranslationHistoryItem) => {
      continueAskFromTranslation(item)
      setHistoryOpen(false)
      setDetailHistoryId(null)
      resetClearHistoryConfirm()
      focusAskWorkspace()
    },
    [resetClearHistoryConfirm, focusAskWorkspace]
  )

  const setHistoryPreviewOpen = useCallback(
    (open: boolean) => {
      setDetailHistoryId(open ? filteredHistoryItems[historySelSafe]?.id ?? null : null)
      if (!open) focusAfterUnmount()
    },
    [filteredHistoryItems, historySelSafe, focusAfterUnmount]
  )

  const historyNav = useQuietListNav({
    count: filteredHistoryItems.length,
    index: historySelSafe,
    setIndex: (next) => {
      setHistorySel(next)
      if (detailHistoryId) setDetailHistoryId(filteredHistoryItems[next]?.id ?? null)
    },
    onActivate: (index) => {
      const item = filteredHistoryItems[index]
      if (item) onSelectHistoryItem(item)
    },
    previewOpen: detailHistoryId !== null,
    setPreviewOpen: setHistoryPreviewOpen,
    searchRef: historySearchRef,
    listRef: historyListRef,
    query: historyQuery,
    disabled: !historyOpen
  })

  const liveStatus = useMemo(() => {
    if (isAskMode) {
      if (askStatus === 'loading') return '正在思考回答'
      if (askStatus === 'error') return `提问失败：${askError}`
      if (askStatus === 'done') return '回答完成'
      return ''
    }
    if (status === 'loading') return '正在翻译'
    if (status === 'error') return `翻译失败：${error}`
    if (status === 'done') return '翻译完成'
    return ''
  }, [isAskMode, askStatus, askError, status, error])

  const onSourceInput = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    const el = event.target
    const typed = el.value
    const caret = el.selectionStart ?? typed.length
    setTranslationSource(typed)
    const nextSource = useHubStore.getState().translation.source
    if (typed !== nextSource) {
      el.value = nextSource
      const pos = Math.min(caret, nextSource.length)
      el.setSelectionRange(pos, pos)
    }
  }, [])

  const onAskInputChange = useCallback((event: ChangeEvent<HTMLTextAreaElement>) => {
    const el = event.target
    const typed = el.value
    const caret = el.selectionStart ?? typed.length
    setAskInput(typed)
    const nextAsk = useHubStore.getState().translation.askInput
    if (typed !== nextAsk) {
      el.value = nextAsk
      const pos = Math.min(caret, nextAsk.length)
      el.setSelectionRange(pos, pos)
    }
  }, [])

  const fillFromLatestClip = useCallback(() => {
    if (!latestClipText) return
    if (isAskMode) {
      setAskInput(latestClipText)
      return
    }
    setTranslationSource(latestClipText)
    useHubStore.setState((prev) => ({
      translation: { ...prev.translation, filledFromClip: true }
    }))
  }, [latestClipText, isAskMode])

  const onClear = useCallback(() => {
    setTranslationSource('')
  }, [])

  const onSubmit = useCallback(() => {
    if (isAskMode) {
      if (askLoading) return
      const q = useHubStore.getState().translation.askInput.trim()
      if (q) lastAskQuestionRef.current = q
      void submitQuickAsk()
      return
    }
    if (isLoading) return
    void submitTranslation()
  }, [isAskMode, askLoading, isLoading])

  const onRetryAsk = useCallback(() => {
    if (askLoading) return
    const q = useHubStore.getState().translation.askInput.trim() || lastAskQuestionRef.current
    if (q) void submitQuickAsk(q)
  }, [askLoading])

  const onRetry = useCallback(() => {
    onSubmit()
  }, [onSubmit])

  const onCopy = useCallback(() => {
    void inlineCopy.copy('result', useHubStore.getState().translation.result?.text ?? '')
  }, [inlineCopy])

  const onCopyAsk = useCallback(
    (turnId: string, text: string) => {
      void inlineCopy.copy(`ask:${turnId}`, text)
    },
    [inlineCopy]
  )

  const applyResultAsSource = useCallback(() => {
    if (!resultText.trim()) return
    const curDir = useHubStore.getState().translation.direction
    if (curDir === 'zh-en' || curDir === 'en-zh') {
      setTranslationDirection(curDir === 'zh-en' ? 'en-zh' : 'zh-en')
    }
    setTranslationSource(resultText)
  }, [resultText])

  const onPanelKeydown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return

      // 语种下拉打开时 Esc 只收起下拉，焦点回到触发钮
      if (event.key === 'Escape' && langMenuOpen) {
        event.preventDefault()
        event.stopPropagation()
        setLangMenuOpen(false)
        langBtnRef.current?.focus({ preventScroll: true })
        return
      }

      // 列表导航只接管焦点在搜索框 / 列表内（或已掉回面板根节点）的按键；顶栏、筛选、清空、预览侧板里的按键各归各
      const keyTarget = event.target as HTMLElement | null
      const inListScope =
        keyTarget === historySearchRef.current ||
        keyTarget === panelRef.current ||
        Boolean(keyTarget && historyListRef.current?.contains(keyTarget))
      const inPreview = Boolean(keyTarget?.closest('.quiet-pv'))

      if (historyOpen && (event.key === 'Escape' || (inListScope && !inPreview)) && historyNav.handleKeyDown(event)) {
        event.stopPropagation()
        return
      }

      if (historyOpen && inListScope && (event.key === 'PageDown' || event.key === 'PageUp')) {
        // 滚动列表：按「一屏可见行数」移动选中，选中跟随效果负责滚进可见区
        const list = historyListRef.current
        const total = filteredHistoryItems.length
        if (!list || total === 0) return
        event.preventDefault()
        event.stopPropagation()
        const rows = list.querySelectorAll<HTMLElement>('[data-quiet-row]')
        const pitch = (rows[0]?.getBoundingClientRect().height ?? 54) + 2
        // 一屏 = 列表可视高（扣底部 18px 渐隐留白）能完整放下的行数，留 1 行重叠作上下文
        const step = Math.max(1, Math.floor((list.clientHeight - 18) / pitch) - 1)
        const next = Math.min(total - 1, Math.max(0, historySelSafe + (event.key === 'PageDown' ? step : -step)))
        setHistorySel(next)
        if (detailHistoryId) setDetailHistoryId(filteredHistoryItems[next]?.id ?? null)
        return
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (historyOpen) {
          if (detailHistoryId) {
            closeHistoryPreview()
          } else {
            setHistoryOpen(false)
            resetClearHistoryConfirm()
            focusAfterUnmount()
          }
          return
        }
        dismiss()
        return
      }

      if (historyOpen) return

      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault()
        event.stopPropagation()
        onSubmit()
      }
    },
    [
      langMenuOpen,
      historyOpen,
      historyNav,
      filteredHistoryItems,
      historySelSafe,
      detailHistoryId,
      closeHistoryPreview,
      focusAfterUnmount,
      resetClearHistoryConfirm,
      dismiss,
      onSubmit
    ]
  )

  useEscapeLayer(!standalone && historyOpen, () => {
    if (detailHistoryId) {
      closeHistoryPreview()
    } else {
      setHistoryOpen(false)
      resetClearHistoryConfirm()
      focusAfterUnmount()
    }
  })

  const presenceInitial = reducedMotion ? false : { opacity: 0 }
  const presenceAnimate = { opacity: 1 }
  const presenceExit = { opacity: 0 }
  const presenceTransition = reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition

  // 历史详情改为列表旁的预览侧板：打开时列表留在原处，不再整页横切
  const activeViewKey = historyOpen ? 'history' : mode
  const viewDir = useDirectionalTabDir(activeViewKey, TRANS_VIEW_ORDER)
  const historyFilterDir = useDirectionalTabDir(historyFilter, TRANS_HISTORY_FILTER_ORDER)
  // 历史错峰入场只由筛选切换与进入历史视图触发；滚动与搜索输入都不重播
  const historyMotion = useListDirectionalSignal(historyFilter, historyFilterDir)

  useDirectionalStagger(bodyStageRef, {
    activeKey: activeViewKey,
    dir: viewDir,
    reducedMotion
  })
  useDirectionalStagger(historyStageRef, {
    activeKey: historyMotion.activeKey,
    dir: historyMotion.dir,
    reducedMotion,
    enabled: historyOpen,
    animateOnMount: true,
    replayWhenReady: true
  })

  const pageMenuItems = useMemo<QuietMenuItem[]>(() => {
    const items: QuietMenuItem[] = []
    if (historyOpen && historyItems.length > 0) {
      items.push({
        type: 'action',
        id: 'clear-history',
        label: '清空翻译与快问历史',
        icon: 'trash',
        danger: true,
        confirmLabel: '再点一次确认清空',
        onSelect: () => {
          resetClearHistoryConfirm()
          setDetailHistoryId(null)
          focusAfterUnmount()
          void clearTranslationHistory()
        }
      })
    }
    if (!standalone) {
      if (items.length) items.push({ type: 'separator', id: 'sep-island' })
      items.push(
        {
          type: 'action',
          id: 'popout',
          label: '在独立窗口打开',
          icon: 'external',
          onSelect: () => void openSeparateWindow()
        },
        {
          type: 'action',
          id: 'close-panel',
          label: '关闭翻译面板',
          icon: 'close',
          onSelect: () => dismiss()
        }
      )
    }
    return items
  }, [
    standalone,
    historyOpen,
    historyItems.length,
    openSeparateWindow,
    dismiss,
    resetClearHistoryConfirm,
    focusAfterUnmount
  ])

  const buildHistoryRowMenu = useCallback(
    (item: TranslationHistoryItem, index: number): QuietMenuItem[] => [
      {
        type: 'action',
        id: 'preview',
        label: '预览',
        icon: 'eye',
        onSelect: () => {
          setHistorySel(index)
          setDetailHistoryId(item.id)
        }
      },
      {
        type: 'action',
        id: 'delete',
        label: '删除该条记录',
        icon: 'trash',
        danger: true,
        onSelect: () => void onDeleteHistoryEntry(item.id)
      }
    ],
    [onDeleteHistoryEntry]
  )

  return (
    <section
      ref={panelRef}
      data-dhl-part="translation-panel"
      tabIndex={-1}
      data-tr-view={historyOpen ? 'history' : mode}
      className={`panel translation-panel flex flex-col overflow-hidden text-ink text-base${
        !standalone ? ' quiet-calm' : ''
      } ${standalone ? 'w-full h-full flex-1 min-h-0' : 'w-full flex-1 min-h-0'}`}
      aria-label={historyOpen ? '翻译与快问历史' : isAskMode ? 'AI 快问面板' : '翻译面板'}
      onKeyDown={onPanelKeydown}
    >
      <header
        data-fx-fixed="true"
        className={`head dhl-page-toolbar relative flex-none ${standalone ? 'tr-standalone-head select-none' : 'calm-head'}`}
        onPointerDown={onHeaderPointerDown}
      >
        <SlidingTabs
          activeKey={!historyOpen ? mode : null}
          ariaLabel="翻译与快问模式切换"
          className="tr-tabs quiet-tabs"
        >
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={!historyOpen && !isAskMode ? 'true' : 'false'}
            className={`mode-tab dhl-tab-text h-7 min-h-7 pl-0 pr-1.5${!historyOpen && !isAskMode ? ' is-active is-on' : ''}`}
            aria-selected={!historyOpen && !isAskMode}
            onClick={() => {
              setHistoryOpen(false)
              setDetailHistoryId(null)
              resetClearHistoryConfirm()
              setTranslationMode('translate')
            }}
          >
            <span>翻译</span>
          </button>
          <button
            type="button"
            role="tab"
            data-dhl-part="tab-item"
            data-active={!historyOpen && isAskMode ? 'true' : 'false'}
            className={`mode-tab dhl-tab-text h-7 min-h-7 px-1.5${!historyOpen && isAskMode ? ' is-active is-on' : ''}`}
            aria-selected={!historyOpen && isAskMode}
            onClick={() => {
              setLangMenuOpen(false)
              setHistoryOpen(false)
              setDetailHistoryId(null)
              resetClearHistoryConfirm()
              setTranslationMode('ask')
            }}
          >
            <span>快问</span>
          </button>
        </SlidingTabs>

        {!historyOpen && !isAskMode && (
          <button
            ref={langBtnRef}
            type="button"
            className={`dhl-live-trigger m-0 inline-flex h-7 min-h-7 items-center gap-1${langMenuOpen ? ' is-open' : ''}`}
            aria-haspopup="menu"
            aria-expanded={langMenuOpen}
            aria-label="选择目标语言"
            onClick={() => setLangMenuOpen((prev) => !prev)}
          >
            <span>{directionShort(direction)}</span>
            <Icon name="chevron-down" size={11} className="opacity-65" />
          </button>
        )}

        <div className={standalone ? 'tr-standalone-head-end' : 'calm-head-end'}>
          <UiButton
            variant={standalone ? 'ghost' : 'primary'}
            size={standalone ? 'md' : 'sm'}
            className={`history-toggle-btn quiet-head-btn${historyOpen ? ' is-active' : ''}`}
            aria-pressed={historyOpen}
            aria-label="翻译与快问历史记录"
            onClick={toggleHistoryView}
          >
            <span>历史</span>
            {historyCount > 0 && (
              <span className="history-count-badge font-mono text-meta tabular-nums">
                {historyCount > 99 ? '99+' : historyCount}
              </span>
            )}
          </UiButton>
          {pageMenuItems.length > 0 && (
            <QuietMoreMenu
              variant="toolbar"
              className="quiet-head-btn tr-page-menu"
              ariaLabel="翻译与快问更多操作"
              items={pageMenuItems}
              active={historyOpen}
            />
          )}
        </div>
      </header>

      {/* 活体语种选择防裁切浮层 */}
      <IslandPopover
        open={langMenuOpen}
        onClose={() => setLangMenuOpen(false)}
        anchorRef={langBtnRef}
        align="start"
        minWidth={112}
        maxWidth={148}
        role="menu"
        ariaLabel="目标语言"
      >
        {TARGET_OVERRIDES.map((opt) => (
          <IslandPopoverItem
            key={opt.value}
            role="menuitemradio"
            active={direction === opt.value}
            onClick={() => {
              setTranslationDirection(opt.value)
              setLangMenuOpen(false)
            }}
          >
            {opt.label}
          </IslandPopoverItem>
        ))}
      </IslandPopover>

      {/* ===================== 历史记录 / 翻译 / 快问视图（翻页视角纯横向错峰） ===================== */}
      <div
        ref={bodyStageRef}
        className="flex flex-1 min-h-0 flex-col overflow-hidden"
      >
        {historyOpen ? (
          <div
            key="history-view"
            ref={historyScrollRef}
            className="content history-content flex-1 flex flex-col gap-2 min-h-0 overflow-hidden pt-2 pb-1"
          >
            <div data-fx-fixed="true" className="top-bar history-top-bar flex h-7 flex-none items-center justify-between gap-2 min-w-0">
              <SlidingTabs compact activeKey={historyFilter} ariaLabel="筛选历史类型" className="tr-tabs tr-tabs-sm quiet-tabs">
                {(['all', 'translate', 'ask'] as const).map((filterKey) => {
                  const label =
                    filterKey === 'all' ? '全部' : filterKey === 'translate' ? '翻译' : '快问'
                  const isOn = historyFilter === filterKey
                  return (
                    <button
                      key={filterKey}
                      type="button"
                      role="tab"
                      aria-selected={isOn}
                      className={`dhl-tab-text${isOn ? ' is-active is-on' : ''}`}
                      onClick={() => setHistoryFilter(filterKey)}
                    >
                      {label}
                    </button>
                  )
                })}
              </SlidingTabs>

            </div>

            <div data-fx-row="item" className="history-search tr-search flex flex-none items-center gap-2 min-w-0">
              <Icon name="search" size={14} className="tr-search-icon" />
              <input
                ref={historySearchRef}
                className="dhl-bare-input tr-search-input flex-1 min-w-0"
                value={historyQuery}
                type="search"
                placeholder="搜索历史…"
                aria-label="搜索历史"
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => {
                  historyNav.notifyTyping()
                  setHistoryQuery(e.target.value)
                }}
              />
              {historyQuery && (
                <QuietRowButton
                  icon="close"
                  iconOnly
                  className="history-search-clear"
                  aria-label="清空搜索关键词"
                  onClick={() => {
                    setHistoryQuery('')
                    requestAnimationFrame(() => historySearchRef.current?.focus({ preventScroll: true }))
                  }}
                />
              )}
            </div>

            <QuietPreviewLayout
              mode={previewMode}
              open={detailHistoryItem !== null}
              reducedMotion={reducedMotion}
              className="tr-pv-layout"
              dataAttrs={{ 'data-dhl-part': 'translation-history-layout' }}
              list={
                <div ref={historyStageRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                  {filteredHistoryItems.length === 0 ? (
                    historyItems.length === 0 ? (
                      <QuietEmptyState
                        title="暂无翻译或快问历史"
                        art={<QuietCardStackArt cards={['A', '译', '问']} />}
                        dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'translation-history-empty' }}
                      />
                    ) : (
                      <QuietEmptyState
                        title="没有匹配的记录"
                        art={null}
                        action={{
                          label: '清空筛选',
                          onClick: () => {
                            setHistoryFilter('all')
                            setHistoryQuery('')
                            focusAfterUnmount()
                          }
                        }}
                        dataAttrs={{ 'data-fx-row': 'item', 'data-dhl-part': 'translation-history-empty' }}
                      />
                    )
                  ) : (
                    <div className="history-list-wrap relative flex min-h-0 flex-1 flex-col overflow-hidden">
                      <div
                        ref={historyListRef}
                        className="history-list quiet-list dhl-overlay-scroll-hide w-full min-h-0 flex-1"
                        role="listbox"
                        aria-label="翻译与快问历史列表"
                        tabIndex={0}
                        data-quiet-focus-root=""
                      >
                        {filteredHistoryItems.map((item, index) => {
                          const isAsk = item.mode === 'ask'
                          const copyKey = `row:${item.id}`
                          const previewing = detailHistoryId === item.id
                          return (
                            <QuietRow
                              key={item.id}
                              index={index}
                              selected={index === historySelSafe}
                              className="history-item"
                              compact={previewMode === 'split' && detailHistoryItem !== null}
                              stackedTrail={!(previewMode === 'split' && detailHistoryItem !== null)}
                              previewInMenu
                              lead={<QuietRowGlyph icon={isAsk ? 'sparkles' : 'translate'} />}
                              main={
                                <>
                                  <QuietRowTitle>{item.title}</QuietRowTitle>
                                  <QuietRowSub>
                                    {isAsk ? (
                                      <>
                                        <QuietRowSubEm>{askTurnCount(item)} 轮</QuietRowSubEm>
                                        {' · '}
                                      </>
                                    ) : null}
                                    {summarizePreview(item.resultText)}
                                  </QuietRowSub>
                                </>
                              }
                              meta={
                                <span title={formatExactTime(item.updatedAt)}>
                                  {formatRelativeTime(item.updatedAt)}
                                </span>
                              }
                              primaryLabel={isAsk ? '继续' : '查看'}
                              onActivate={() => onSelectHistoryItem(item)}
                              onSelect={
                                isAsk
                                  ? undefined
                                  : () => {
                                      setHistorySel(index)
                                      setDetailHistoryId(item.id)
                                    }
                              }
                              onTogglePreview={() => {
                                setHistorySel(index)
                                setDetailHistoryId(previewing ? null : item.id)
                              }}
                              previewOpen={previewing}
                              actions={
                                <QuietRowButton
                                  className="calm-primary"
                                  done={inlineCopy.doneKey === copyKey}
                                  aria-label={isAsk ? '复制回答' : '复制译文'}
                                  title={isAsk ? '复制回答' : '复制译文'}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void inlineCopy.copy(copyKey, isAsk ? askLastAnswer(item) : item.resultText)
                                  }}
                                >
                                  <QuietSwapLabel
                                    on={inlineCopy.doneKey === copyKey}
                                    rest="复制"
                                    done="已复制"
                                  />
                                </QuietRowButton>
                              }
                              menuSlot={
                                <QuietMoreMenu
                                  variant="row"
                                  ariaLabel={`${item.title} 更多操作`}
                                  items={buildHistoryRowMenu(item, index)}
                                />
                              }
                              ariaLabel={`${isAsk ? '快问记录' : '翻译记录'}：${item.title}`}
                              dataAttrs={{
                                'data-fx-row': 'item',
                                'data-dhl-part': 'translation-history-row',
                                'data-tr-mode': item.mode
                              }}
                            />
                          )
                        })}
                      </div>
                      <OverlayScrollbarRail scrollRef={historyListRef} compact />
                    </div>
                  )}
                </div>
              }
              preview={
                detailHistoryItem ? (
                  <QuietPreviewSheet
                    mode={previewMode}
                    title={detailHistoryItem.mode === 'ask' ? '快问记录' : '翻译记录'}
                    contentKey={`${HISTORY_DETAIL_VIEW}:${detailHistoryItem.id}`}
                    onClose={closeHistoryPreview}
                    footMeta={
                      <span title={formatExactTime(detailHistoryItem.updatedAt)}>
                        {formatRelativeTime(detailHistoryItem.updatedAt)}
                      </span>
                    }
                    status={
                      inlineCopy.doneKey?.startsWith('pv:')
                        ? '已复制'
                        : inlineCopy.failedKey?.startsWith('pv:')
                          ? '复制失败'
                          : null
                    }
                    primary={
                      detailHistoryItem.mode === 'ask'
                        ? { label: '继续对话', icon: 'sparkles', onClick: () => onSelectHistoryItem(detailHistoryItem) }
                        : {
                            label: '回填原文重译',
                            icon: 'translate',
                            onClick: () => onRefillTranslationFromDetail(detailHistoryItem)
                          }
                    }
                    dataAttrs={{ 'data-dhl-part': 'translation-history-preview', 'data-view': HISTORY_DETAIL_VIEW }}
                  >
                    {/* 内容区可聚焦（tabIndex=-1）：点正文后焦点留在侧板内，方向键 / 空格 / PageDown 归侧板滚动而不是列表导航 */}
                    <div className="tr-pv-content" tabIndex={-1}>
                    {detailHistoryItem.mode === 'ask' ? (
                      <>
                        <QuietFields className="tr-pv-fields">
                          <QuietField label="轮数" value={askTurnCount(detailHistoryItem)} variant="num" />
                          {detailHistoryItem.model && (
                            <QuietField label="模型" value={detailHistoryItem.model} variant="dim" />
                          )}
                          <QuietField label="时间" value={formatExactTime(detailHistoryItem.updatedAt)} variant="num" />
                        </QuietFields>
                        <div className="tr-pv-block">
                          <div className="tr-pv-block-head">
                            <span className="tr-pv-label">问</span>
                          </div>
                          <p className="tr-pv-text history-detail-text">{askFirstQuestion(detailHistoryItem)}</p>
                        </div>
                        <div className="tr-pv-block">
                          <div className="tr-pv-block-head">
                            <span className="tr-pv-label">答</span>
                            <QuietIconButton
                              icon="copy"
                              label="复制回答"
                              done={inlineCopy.doneKey === 'pv:answer'}
                              onClick={() => void inlineCopy.copy('pv:answer', askLastAnswer(detailHistoryItem))}
                            />
                          </div>
                          <div
                            className="tr-pv-text ask-markdown history-detail-text"
                            onClick={(e) => interceptMarkdownLink(e, handleAskLinkClick)}
                            dangerouslySetInnerHTML={{ __html: renderSimpleMarkdownHtml(askLastAnswer(detailHistoryItem)) }}
                          />
                        </div>
                        <QuietPillRow>
                          <QuietPill icon="trash" onClick={() => void onDeleteHistoryEntry(detailHistoryItem.id)}>
                            删除
                          </QuietPill>
                        </QuietPillRow>
                      </>
                    ) : (
                      <>
                        <QuietFields className="tr-pv-fields">
                          <QuietField label="方向" value={directionLabel(detailHistoryItem.direction)} />
                          {detailHistoryItem.model && (
                            <QuietField label="模型" value={detailHistoryItem.model} variant="dim" />
                          )}
                          <QuietField label="时间" value={formatExactTime(detailHistoryItem.updatedAt)} variant="num" />
                        </QuietFields>
                        <div className="tr-pv-block">
                          <div className="tr-pv-block-head">
                            <span className="tr-pv-label">原文</span>
                            <QuietIconButton
                              icon="copy"
                              label="复制原文"
                              done={inlineCopy.doneKey === 'pv:source'}
                              onClick={() => void inlineCopy.copy('pv:source', detailHistoryItem.sourceText)}
                            />
                          </div>
                          <p className="tr-pv-text history-detail-text">{detailHistoryItem.sourceText}</p>
                        </div>
                        <div className="tr-pv-block">
                          <div className="tr-pv-block-head">
                            <span className="tr-pv-label">译文</span>
                            <QuietIconButton
                              icon="copy"
                              label="复制译文"
                              done={inlineCopy.doneKey === 'pv:result'}
                              onClick={() => void inlineCopy.copy('pv:result', detailHistoryItem.resultText)}
                            />
                          </div>
                          <p className="tr-pv-text history-detail-text">{detailHistoryItem.resultText}</p>
                        </div>
                        <QuietPillRow>
                          <QuietPill icon="sparkles" onClick={() => onAskFollowUpFromDetail(detailHistoryItem)}>
                            转快问追问
                          </QuietPill>
                          <QuietPill icon="trash" onClick={() => void onDeleteHistoryEntry(detailHistoryItem.id)}>
                            删除
                          </QuietPill>
                        </QuietPillRow>
                      </>
                    )}
                    </div>
                  </QuietPreviewSheet>
                ) : null
              }
            />
          </div>
        ) : !isAskMode ? (
          <div
            key="translate-view"
            className="content translate-content flex-1 flex flex-col gap-2 min-h-0 h-full overflow-hidden pt-1.5 pb-1"
          >
            {status !== 'idle' && !sourceExpanded ? (
              <>
                {/* 折叠态原文条：一行字段（标签 · 截断原文 · 行尾动词），点击展开编辑 */}
                <button
                  type="button"
                  data-fx-row="item"
                  className="source-collapsed-bar tr-source-line"
                  onClick={() => {
                    setSourceExpanded(true)
                    requestAnimationFrame(() => sourceTextareaRef.current?.focus())
                  }}
                  title="点击展开编辑原文"
                >
                  <span className="tr-fl">原文</span>
                  <span className="tr-source-line-text">
                    {source.replace(/\s+/g, ' ').trim() || '（空原文）'}
                  </span>
                  <span className="tr-source-line-verb">展开编辑</span>
                </button>

                <GsapPresence
                  className="flex min-h-0 flex-1"
                  initial={presenceInitial}
                  animate={presenceAnimate}
                  exit={presenceExit}
                  transition={presenceTransition}
                >
                  <div
                    key="translation-result"
                    data-fx-row="item"
                    className="result w-full flex-1 flex flex-col gap-1.5 min-w-0 min-h-0"
                  >
                    <div
                      ref={translateResultRef}
                      className="result-body flex flex-col flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] scroll-y overscroll-contain"
                    >
                      {status === 'loading' ? (
                        <div className="flex flex-1 items-center">
                          <RbThoughtLine working label="正在翻译…" showTimer />
                        </div>
                      ) : status === 'error' ? (
                        <div className="error flex flex-col items-start justify-center gap-2 min-h-7">
                          <p className="error-text m-0 text-danger text-body leading-[1.6] [overflow-wrap:anywhere]">{error}</p>
                          <QuietPill icon="refresh" onClick={onRetry}>
                            重试
                          </QuietPill>
                        </div>
                      ) : (
                        <p
                          className="result-text model-response tr-reading m-0 pr-1 overflow-x-hidden select-text"
                          tabIndex={0}
                          aria-label="译文内容"
                        >
                          {resultText}
                        </p>
                      )}
                    </div>

                    <footer className="result-foot tr-foot">
                      <span className="meta tr-foot-meta" title={status === 'done' ? resultMetaTitle : undefined}>
                        {status === 'done'
                          ? resultMeta
                          : status === 'loading'
                            ? '模型生成中…'
                            : '翻译失败'}
                      </span>
                      {status === 'done' && (
                        <div className="tr-foot-actions flex flex-none items-center gap-0.5">
                          <QuietRowButton
                            className="copy calm-primary"
                            icon="copy"
                            data-done={inlineCopy.doneKey === 'result' ? 'true' : undefined}
                            aria-label="复制译文"
                            onClick={onCopy}
                          >
                            <QuietSwapLabel on={inlineCopy.doneKey === 'result'} rest="复制译文" done="已复制" />
                          </QuietRowButton>
                          {resultText.trim() ? (
                            <QuietMoreMenu
                              variant="row"
                              className="tr-result-menu"
                              ariaLabel="译文更多操作"
                              items={[
                                {
                                  type: 'action',
                                  id: 'refill',
                                  label: '回填原文',
                                  icon: 'refresh',
                                  onSelect: () => {
                                    applyResultAsSource()
                                    setSourceExpanded(true)
                                  }
                                }
                              ]}
                            />
                          ) : null}
                        </div>
                      )}
                    </footer>
                  </div>
                </GsapPresence>
              </>
            ) : (
              <>
                {/* 原文无框编辑画布（统一左基准垂线，无聚焦边缘白线） */}
                <div data-fx-row="item" className="source relative flex flex-1 flex-col gap-1 min-w-0 min-h-0 overflow-hidden border-b border-line pb-2">
                  <div className="flex h-7 flex-none items-center justify-between gap-2 px-0">
                    <span className="tr-label tr-sec-label">
                      {filledFromClip && hasSource ? '来自剪贴板' : directionLabel(direction)}
                    </span>
                    {hasSource && (
                      <QuietRowButton
                        className="tr-trail-verb"
                        onClick={() => {
                          onClear()
                          setSourceExpanded(true)
                        }}
                      >
                        清空
                      </QuietRowButton>
                    )}
                  </div>

                  <div className="field relative flex-1 min-h-0 flex flex-col">
                    <textarea
                      ref={sourceTextareaRef}
                      data-dhl-part="textarea"
                      maxLength={MAX_CHARS}
                      className="dhl-bare-textarea textarea flex-1 block w-full min-h-0 h-full pt-1 px-0 pb-2 border-0 bg-transparent shadow-none text-ink font-sans text-body leading-[1.68] resize-none placeholder:text-ink-3 outline-none"
                      value={source}
                      rows={4}
                      placeholder="输入或粘贴需要翻译的文本…"
                      aria-label="要翻译的原文"
                      spellCheck={false}
                      onChange={onSourceInput}
                    />
                    {/* 空态填入剪贴板：放在输入区下方（不压在 textarea 上），胶囊左缘与正文同一基准垂线 */}
                    {!hasSource && latestClipText && (
                      <div className="flex flex-none items-center justify-start pb-0.5">
                        <QuietRowButton className="tr-fill-clip" onClick={fillFromLatestClip}>
                          填入剪贴板
                        </QuietRowButton>
                      </div>
                    )}
                  </div>
                </div>

                {/* 底部简洁提交栏 */}
                <div data-fx-row="item" className="actions tr-submit-row flex-none flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 text-meta tabular-nums">
                    <span className={nearLimit ? 'text-danger' : 'text-ink-3'}>
                      {count} / {MAX_CHARS}
                    </span>
                    {atLimit && (
                      <span className="font-sans text-danger">已到字数上限</span>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-1.5">
                    {status !== 'idle' && (
                      <QuietRowButton onClick={() => setSourceExpanded(false)}>
                        查看译文
                      </QuietRowButton>
                    )}
                    <RbSpecularButton
                      ref={translateBtnLock.ref}
                      style={translateBtnLock.style}
                      variant="primary"
                      size="sm"
                      pill
                      className="tr-submit-btn"
                      loading={showTranslateSpinner}
                      disabled={isLoading}
                      onClick={onSubmit}
                    >
                      {showTranslateSpinner ? '翻译中…' : '翻译'}
                    </RbSpecularButton>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
          <div
            key="ask-view"
            className="content ask-content flex-1 flex flex-col gap-2 min-h-0 overflow-hidden pt-1.5 pb-1"
          >
            {(askHistory.length > 0 || askInput) && (
              <div data-fx-row="item" className="top-bar flex h-7 flex-none items-center justify-between gap-2 min-w-0">
                <span className="label tr-sec-label tabular-nums">
                  {askHistory.length ? `已连续对话 ${askHistory.length} 轮` : '快问'}
                </span>
                <QuietRowButton
                  className="tr-trail-verb"
                  onClick={() => {
                    clearAskConversation()
                    focusAfterUnmount()
                  }}
                >
                  清空对话
                </QuietRowButton>
              </div>
            )}

            {/* 多轮对话记录与流式缓冲 Markdown 渲染（不抢占用户滚动） */}
            {askHistory.length > 0 || askStatus === 'loading' || askStatus === 'error' ? (
              <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
                <div
                  ref={askThreadRef}
                  onScroll={handleAskScroll}
                  className="ask-thread scroll-y flex-1 flex flex-col min-h-0 gap-3 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] pr-0.5"
                >
                  {askHistory.map((turn, idx) => {
                    const isLiveLatest =
                      idx === askHistory.length - 1 && liveAskTurnId === turn.id
                    const copyKey = `ask:${turn.id}`
                    return (
                      <article
                        key={turn.id}
                        data-fx-row="item"
                        className="result ask-turn tr-turn"
                      >
                        <div className="ask-question tr-question">
                          <span className="ask-q-tag tr-fl">问</span>
                          <p className="ask-q-text tr-question-text">{turn.question}</p>
                        </div>
                        <StreamingAskAnswer
                          answer={turn.answer}
                          active={isLiveLatest}
                          reducedMotion={reducedMotion}
                          onProgress={() => scrollAskToBottom(false)}
                          onLinkClick={handleAskLinkClick}
                        />
                        <footer className="result-foot tr-turn-foot">
                          <span className="meta tr-foot-meta" title={`${turn.provider} · ${turn.model}`}>
                            {turn.model} · 耗时 {(turn.elapsedMs / 1000).toFixed(1)}s
                          </span>
                          <QuietIconButton
                            icon="copy"
                            label="复制回答"
                            done={inlineCopy.doneKey === copyKey}
                            onClick={() => onCopyAsk(turn.id, turn.answer)}
                          />
                        </footer>
                      </article>
                    )
                  })}

                  {askStatus === 'loading' ? (
                    <div className="py-1">
                      <RbThoughtLine working label="思考中…" showTimer />
                    </div>
                  ) : askStatus === 'error' ? (
                    <div className="error flex flex-col items-start justify-center gap-2 py-1">
                      <p className="error-text m-0 text-danger text-body leading-[1.6] [overflow-wrap:anywhere]">{askError}</p>
                      <QuietPill icon="refresh" onClick={onRetryAsk}>
                        重试
                      </QuietPill>
                    </div>
                  ) : null}
                </div>
                {showJumpToBottom && (
                  <button
                    type="button"
                    className="dhl-jump-bottom-btn"
                    aria-label="回到底部查看最新回答"
                    onClick={() => scrollAskToBottom(true)}
                  >
                    <Icon name="chevron-down" size={12} />
                    <span>回到底部</span>
                  </button>
                )}
              </div>
            ) : (
              <div data-fx-row="item" className="tr-ask-empty flex flex-1 min-h-0 flex-col">
                <QuietEmptyState
                  title="输入问题，支持多轮追问与 Markdown 输出"
                  art={null}
                  compact
                  action={
                    latestClipText && !askInput
                      ? { label: '填入剪贴板', onClick: fillFromLatestClip }
                      : undefined
                  }
                  dataAttrs={{ 'data-dhl-part': 'translation-ask-empty' }}
                />
              </div>
            )}

            {/* 底部快问输入框与主钮 */}
            <div data-fx-row="item" className="source tr-ask-compose flex-none flex flex-col gap-1.5">
              <div className="field lg-glass-trough relative rounded-control">
                <textarea
                  ref={askTextareaRef}
                  data-dhl-part="textarea"
                  maxLength={MAX_CHARS}
                  className="dhl-bare-textarea textarea block w-full h-[64px] min-h-[58px] pt-2 px-2.5 pb-2 border-0 bg-transparent shadow-none text-ink font-sans text-body leading-[1.58] resize-none placeholder:text-ink-3 outline-none"
                  value={askInput}
                  rows={2}
                  placeholder={askHistory.length ? '继续追问…' : '问点什么…'}
                  aria-label="输入快问问题"
                  spellCheck={false}
                  onChange={onAskInputChange}
                />
              </div>
              <div className="actions tr-submit-row flex items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-2 text-meta tabular-nums">
                  <span className={askNearLimit ? 'text-danger' : 'text-ink-3'}>
                    {askCount} / {MAX_CHARS}
                  </span>
                  {askAtLimit && <span className="font-sans text-danger">已到字数上限</span>}
                </div>
                <RbSpecularButton
                  ref={askBtnLock.ref}
                  style={askBtnLock.style}
                  variant="primary"
                  size="sm"
                  pill
                  className="tr-submit-btn"
                  loading={showAskSpinner}
                  disabled={askLoading}
                  onClick={onSubmit}
                >
                  {showAskSpinner ? '思考中…' : askHistory.length ? '追问' : '提问'}
                </RbSpecularButton>
              </div>
            </div>
          </div>
        )}
      </div>
      <RbGradualBlur
        scrollRef={
          historyOpen
            ? historyScrollRef
            : isAskMode
              ? askThreadRef
              : translateResultRef
        }
      />

      <p className="sr-only" aria-live="polite">
        {liveStatus}
      </p>
    </section>
  )
}

export default TranslationPanel
