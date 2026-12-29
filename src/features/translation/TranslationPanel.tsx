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
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import SlidingTabs from '@/components/SlidingTabs'
import UiButton from '@/components/UiButton'
import {
  RbGradualBlur,
  RbHoldButton,
  RbSpecularButton,
  RbThoughtLine
} from '@/components/rb'
import { useGsapPulse, type GsapPulseConfig } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import type { TranslateDirection } from '@/lib/desktop/types'
import { renderSimpleMarkdownHtml } from '@/features/files/filePreviewFormat'
import {
  cancelTranslation,
  clearAskConversation,
  clearTranslationHistory,
  closePanel,
  continueAskFromTranslation,
  copyTranslation,
  copyTranslationText,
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
      onClick={(e) => {
        const anchor = (e.target as HTMLElement | null)?.closest('a[href]') as HTMLAnchorElement | null
        if (!anchor) return
        const href = anchor.getAttribute('href') ?? ''
        if (href.startsWith('#')) return
        e.preventDefault()
        if (/^https?:\/\//i.test(href)) {
          onLinkClick(href)
        }
      }}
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

function PulseDot({ config }: { config: GsapPulseConfig | null }) {
  const ref = useRef<HTMLElement | null>(null)
  useGsapPulse(ref, config)
  return <i ref={ref} className="pulse-dot block w-[3px] h-[3px] bg-current rounded-full" />
}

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
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const askTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const lastAskQuestionRef = useRef('')
  const clearHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyFilter, setHistoryFilter] = useState<'all' | 'translate' | 'ask'>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [detailHistoryId, setDetailHistoryId] = useState<string | null>(null)
  const [confirmClearHistory, setConfirmClearHistory] = useState(false)
  const [sourceExpanded, setSourceExpanded] = useState(false)
  const [langMenuOpen, setLangMenuOpen] = useState(false)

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
    return `${result.provider} · ${result.model} · 耗时 ${(result.elapsedMs / 1000).toFixed(1)}s`
  }, [result])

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

  const historyListRef = useRef<HTMLDivElement | null>(null)
  const [historyListMountKey, setHistoryListMountKey] = useState(0)
  const bindHistoryListRef = useCallback((el: HTMLDivElement | null) => {
    if (historyListRef.current === el) return
    historyListRef.current = el
    if (el) setHistoryListMountKey((v) => v + 1)
  }, [])
  const historyPageSize = useContainerPageSize(
    historyListRef,
    58,
    4,
    standalone ? 6 : 3,
    1,
    10,
    `${historyOpen ? 'open' : 'closed'}:${detailHistoryId ? 'detail' : 'list'}:${filteredHistoryItems.length}:${historyListMountKey}`,
    true
  )
  const historyPager = usePagedItems(
    filteredHistoryItems,
    historyPageSize,
    `${historyFilter}::${historyQuery.trim()}`
  )

  const detailHistoryItem = useMemo<TranslationHistoryItem | null>(() => {
    if (!detailHistoryId) return null
    return historyItems.find((item) => item.id === detailHistoryId) ?? null
  }, [historyItems, detailHistoryId])

  useEffect(() => {
    if (detailHistoryId && !historyItems.some((item) => item.id === detailHistoryId)) {
      setDetailHistoryId(null)
    }
  }, [historyItems, detailHistoryId])

  const latestClipText = useMemo(
    () => clips.find((item) => item.kind === 'text' && !!item.text?.trim())?.text ?? '',
    [clips]
  )

  useEffect(() => {
    scrollAskToBottom(false)
  }, [askHistory.length, scrollAskToBottom])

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

  const onClearAllHistory = useCallback(async () => {
    if (!historyItems.length) return
    if (!confirmClearHistory) {
      setConfirmClearHistory(true)
      if (clearHistoryTimerRef.current) clearTimeout(clearHistoryTimerRef.current)
      clearHistoryTimerRef.current = setTimeout(() => {
        setConfirmClearHistory(false)
        clearHistoryTimerRef.current = null
      }, 3000)
      return
    }
    resetClearHistoryConfirm()
    setDetailHistoryId(null)
    await clearTranslationHistory()
  }, [historyItems.length, confirmClearHistory, resetClearHistoryConfirm])

  const onDeleteHistoryEntry = useCallback(
    async (id: string) => {
      if (detailHistoryId === id) setDetailHistoryId(null)
      await deleteTranslationHistoryItem(id)
    },
    [detailHistoryId]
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
    void copyTranslation()
  }, [])

  const onCopyAsk = useCallback((text: string) => {
    void copyTranslationText(text, '回答已复制')
  }, [])

  const useResultAsSource = useCallback(() => {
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

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (historyOpen) {
          if (detailHistoryId) {
            setDetailHistoryId(null)
          } else {
            setHistoryOpen(false)
            resetClearHistoryConfirm()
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
    [historyOpen, detailHistoryId, resetClearHistoryConfirm, dismiss, onSubmit]
  )

  const presenceInitial = reducedMotion ? false : { opacity: 0 }
  const presenceAnimate = { opacity: 1 }
  const presenceExit = { opacity: 0 }
  const presenceTransition = reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition

  const activeViewKey = historyOpen
    ? detailHistoryId
      ? 'history-detail'
      : 'history'
    : mode
  const viewDir = useDirectionalTabDir(activeViewKey, TRANS_VIEW_ORDER)
  const historyFilterDir = useDirectionalTabDir(historyFilter, TRANS_HISTORY_FILTER_ORDER)
  const historyMotion = useListDirectionalSignal(
    historyFilter,
    historyFilterDir,
    historyPager.pageTurnSeq,
    historyPager.pageTurnDir
  )

  useDirectionalStagger(bodyStageRef, {
    activeKey: activeViewKey,
    dir: viewDir,
    reducedMotion
  })
  useDirectionalStagger(historyStageRef, {
    activeKey: historyMotion.activeKey,
    dir: historyMotion.dir,
    reducedMotion,
    enabled: historyOpen && !detailHistoryItem,
    animateOnMount: true,
    replayWhenReady: true
  })

  return (
    <section
      data-dhl-part="translation-panel"
      className={`panel translation-panel flex flex-col overflow-hidden text-ink text-base ${
        standalone ? 'w-full h-full flex-1 min-h-0' : 'w-full flex-1 min-h-0'
      }`}
      aria-label={historyOpen ? '翻译与快问历史' : isAskMode ? 'AI 快问面板' : '翻译面板'}
      onKeyDown={onPanelKeydown}
    >
      {/* 合并为 1 行 28–30px 顶栏：纯字翻译/快问 + 活体语种下拉 + 历史/独立窗/关闭 */}
      <header
        data-fx-fixed="true"
        className={`head dhl-page-toolbar relative flex-none justify-between h-[30px] border-b border-line pb-0.5 ${standalone ? 'select-none' : ''}`}
        onPointerDown={onHeaderPointerDown}
      >
        <div className="head-left flex-1 flex items-center gap-2.5 min-w-0">
          <SlidingTabs
            activeKey={!historyOpen ? mode : null}
            ariaLabel="翻译与快问模式切换"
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
        </div>

        <div className="head-actions inline-flex items-center gap-0.5 flex-none">
          <button
            type="button"
            className={`history-toggle-btn dhl-btn-verb dhl-btn-verb-md h-7 min-h-7 px-1.5${historyOpen ? ' is-active' : ''}`}
            aria-pressed={historyOpen}
            aria-label="翻译与快问历史记录"
            onClick={toggleHistoryView}
          >
            <span>历史</span>
            {historyCount > 0 && (
              <span className="history-count-badge font-mono text-meta text-ink-2 tabular-nums">
                {historyCount > 99 ? '99+' : historyCount}
              </span>
            )}
          </button>

          {!standalone && (
            <>
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                className="popout-btn"
                aria-label="独立窗口"
                onClick={() => void openSeparateWindow()}
              >
                <Icon name="external" size={13} stroke={1.75} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                className="panel-close-btn"
                aria-label="关闭"
                onClick={dismiss}
              >
                <Icon name="close" size={14} />
              </UiButton>
            </>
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
            className="content history-content flex-1 flex flex-col gap-2 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain pt-2 pb-1"
          >
            {detailHistoryItem ? (
              <>
                <div data-fx-row="item" className="history-detail-bar flex items-center gap-2 min-w-0 border-b border-line pb-1.5">
                  <button
                    type="button"
                    className="history-back-btn dhl-btn-verb flex-none px-1.5"
                    onClick={() => setDetailHistoryId(null)}
                  >
                    <Icon name="back" size={13} />
                    <span>返回</span>
                  </button>
                  <div className="history-detail-meta flex-1 min-w-0 inline-flex items-center gap-1.5 overflow-hidden text-meta text-ink-3">
                    <span className="flex-none font-medium text-ink-2">翻译</span>
                    <span className="min-w-0 truncate">{directionLabel(detailHistoryItem.direction)}</span>
                    {detailHistoryItem.model && (
                      <span className="min-w-0 truncate">{detailHistoryItem.model}</span>
                    )}
                    <span
                      className="min-w-0 truncate tabular-nums"
                      title={formatExactTime(detailHistoryItem.updatedAt)}
                    >
                      {formatRelativeTime(detailHistoryItem.updatedAt)}
                    </span>
                  </div>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    iconOnly
                    className="history-del-btn hover:!text-danger hover:!bg-danger-weak"
                    title="删除"
                    aria-label="删除这条历史记录"
                    onClick={() => void onDeleteHistoryEntry(detailHistoryItem.id)}
                  >
                    <Icon name="trash" size={13} />
                  </UiButton>
                </div>

                <div data-fx-row="item" className="result history-detail-card flex flex-col gap-1.5 border-b border-line pb-2.5 pt-1">
                  <div className="result-head flex items-center gap-1.5">
                    <span className="label flex-none text-meta font-medium text-ink-2">原文</span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      className="dhl-btn-verb px-1.5"
                      onClick={() =>
                        void copyTranslationText(detailHistoryItem.sourceText, '原文已复制')
                      }
                    >
                      <Icon name="copy" size={12} />
                      <span>复制原文</span>
                    </button>
                  </div>
                  <p
                    className="result-text history-detail-text max-h-[116px] m-0 overflow-y-auto overflow-x-hidden scroll-y text-ink text-body leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                    tabIndex={0}
                  >
                    {detailHistoryItem.sourceText}
                  </p>
                </div>

                <div data-fx-row="item" className="result history-detail-card flex flex-col gap-1.5 border-b border-line pb-2.5 pt-1">
                  <div className="result-head flex items-center gap-1.5">
                    <span className="label flex-none text-meta font-medium text-ink-2">译文</span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      className="dhl-btn-verb px-1.5"
                      onClick={() =>
                        void copyTranslationText(detailHistoryItem.resultText, '译文已复制')
                      }
                    >
                      <Icon name="copy" size={12} />
                      <span>复制译文</span>
                    </button>
                  </div>
                  <p
                    className="result-text history-detail-text max-h-[124px] m-0 overflow-y-auto overflow-x-hidden scroll-y text-ink text-body leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                    tabIndex={0}
                  >
                    {detailHistoryItem.resultText}
                  </p>
                </div>

                <div data-fx-row="item" className="history-detail-actions flex items-center justify-end gap-2 pt-0.5">
                  <UiButton
                    variant="secondary"
                    size="sm"
                    leadingIcon={<Icon name="translate" size={12} />}
                    onClick={() => onRefillTranslationFromDetail(detailHistoryItem)}
                  >
                    <span>回填原文重译</span>
                  </UiButton>
                  <RbSpecularButton
                    variant="primary"
                    size="sm"
                    pill
                    leadingIcon={<Icon name="sparkles" size={12} />}
                    onClick={() => onAskFollowUpFromDetail(detailHistoryItem)}
                  >
                    <span>转快问追问</span>
                  </RbSpecularButton>
                </div>
              </>
            ) : (
              <>
                <div data-fx-fixed="true" className="top-bar history-top-bar flex items-center justify-between gap-2 min-w-0">
                  <SlidingTabs compact activeKey={historyFilter} ariaLabel="筛选历史类型">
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
                          className={`dhl-tab-text h-6 min-h-6 !text-ctrl${isOn ? ' is-active is-on' : ''}`}
                          onClick={() => setHistoryFilter(filterKey)}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </SlidingTabs>

                  {historyItems.length > 0 && (
                    <RbHoldButton
                      holdDurationMs={700}
                      variant="verb-danger"
                      size="sm"
                      ariaLabel="长按清空翻译与快问历史"
                      onHold={() => {
                        resetClearHistoryConfirm()
                        setDetailHistoryId(null)
                        void clearTranslationHistory()
                      }}
                    >
                      清空历史
                    </RbHoldButton>
                  )}
                </div>

                <div data-fx-row="item" className="history-search flex flex-none items-center gap-1.5 h-7 min-h-[28px] border-b border-line px-0.5 text-ink-2 focus-within:text-ink">
                  <Icon name="search" size={13} />
                  <input
                    className="dhl-bare-input flex-1 min-w-0 border-0 bg-transparent text-ink text-body outline-none placeholder:text-ink-3"
                    value={historyQuery}
                    type="search"
                    placeholder="搜索历史…"
                    aria-label="搜索历史"
                    spellCheck={false}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                  />
                  {historyQuery && (
                    <UiButton
                      variant="ghost"
                      size="sm"
                      iconOnly
                      pill
                      className="history-search-clear"
                      aria-label="清空搜索关键词"
                      onClick={() => setHistoryQuery('')}
                    >
                      <Icon name="close" size={12} />
                    </UiButton>
                  )}
                </div>

                <div ref={historyStageRef} className="flex min-h-0 flex-1 flex-col overflow-hidden">
                {filteredHistoryItems.length === 0 ? (
                  <div data-fx-row="item" className="history-empty flex flex-col items-center justify-center gap-2 px-4 py-10 text-center">
                    <span className="history-empty-title text-sm font-medium text-ink-2">
                      {historyItems.length === 0 ? '暂无翻译或快问历史' : '没有匹配的记录'}
                    </span>
                    {historyItems.length > 0 && (
                      <button
                        type="button"
                        className="dhl-btn-verb"
                        onClick={() => {
                          setHistoryFilter('all')
                          setHistoryQuery('')
                        }}
                      >
                        清空筛选
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    className="flex min-h-0 flex-1 flex-col gap-1 overflow-hidden"
                    onWheel={historyPager.onWheel}
                  >
                    <div
                      ref={bindHistoryListRef}
                      className="history-list flex-1 flex flex-col min-h-0 overflow-hidden pr-0.5"
                    >
                      {historyPager.pageItems.map((item) => (
                        <article
                          key={item.id}
                          data-fx-row="item"
                          className="row history-item dhl-row-flat flex flex-none flex-col gap-0.5 py-2 px-1.5 cursor-pointer"
                          role="button"
                          tabIndex={0}
                          aria-label={`${item.mode === 'ask' ? '快问记录' : '翻译记录'}：${item.title}`}
                          onClick={() => onSelectHistoryItem(item)}
                          onKeyDown={(e) => {
                            if (e.target !== e.currentTarget) return
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              onSelectHistoryItem(item)
                            }
                          }}
                        >
                          <div className="history-item-head flex items-center gap-1.5 min-w-0">
                            <span
                              className={`flex-none text-meta font-medium ${
                                item.mode === 'ask' ? 'text-success' : 'text-ink-2'
                              }`}
                            >
                              {item.mode === 'ask' ? `快问·${askTurnCount(item)}轮` : '翻译'}
                            </span>
                            <strong className="history-item-title flex-1 min-w-0 truncate text-body font-medium text-ink">
                              {item.title}
                            </strong>
                            <span
                              className="history-item-time flex-none text-meta text-ink-3 tabular-nums"
                              title={formatExactTime(item.updatedAt)}
                            >
                              {formatRelativeTime(item.updatedAt)}
                            </span>
                            <span className="dhl-row-hover-actions">
                              <UiButton
                                variant="ghost"
                                size="sm"
                                iconOnly
                                className="history-item-del hover:!text-danger hover:!bg-danger-weak"
                                title="删除"
                                aria-label="删除该条记录"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void onDeleteHistoryEntry(item.id)
                                }}
                                onKeyDown={(e) => e.stopPropagation()}
                              >
                                <Icon name="trash" size={12} />
                              </UiButton>
                            </span>
                          </div>
                          <p className="history-item-preview m-0 text-ink-3 text-ctrl leading-[1.45] line-clamp-1 [overflow-wrap:anywhere]">
                            {summarizePreview(item.resultText)}
                          </p>
                        </article>
                      ))}
                    </div>
                    <PagedStrip
                      page={historyPager.page}
                      totalPages={historyPager.totalPages}
                      totalItems={filteredHistoryItems.length}
                      onPageChange={historyPager.setPage}
                      ariaLabel="历史记录分页导航"
                    />
                  </div>
                )}
                </div>
              </>
            )}
          </div>
        ) : !isAskMode ? (
          <div
            key="translate-view"
            className="content translate-content flex-1 flex flex-col gap-2 min-h-0 h-full overflow-hidden pt-1.5 pb-1"
          >
            {status !== 'idle' && !sourceExpanded ? (
              <>
                {/* 折叠态原文条：点击展开编辑，把垂直空间让给全宽译文阅读 */}
                <button
                  type="button"
                  data-fx-row="item"
                  className="source-collapsed-bar flex-none flex items-center gap-2 border-b border-line bg-transparent px-1 py-1.5 text-left transition-colors hover:bg-[var(--hover)] cursor-pointer rounded-control"
                  onClick={() => {
                    setSourceExpanded(true)
                    requestAnimationFrame(() => sourceTextareaRef.current?.focus())
                  }}
                  title="点击展开编辑原文"
                >
                  <span className="flex-none font-mono text-meta font-medium text-ink-2">
                    原文
                  </span>
                  <span className="min-w-0 flex-1 truncate text-ctrl text-ink-2">
                    {source.replace(/\s+/g, ' ').trim() || '（空原文）'}
                  </span>
                  <span className="flex-none text-ctrl text-ink-2">展开编辑</span>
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
                    className="result w-full flex-1 flex flex-col gap-1.5 min-w-0 min-h-0 pt-1"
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
                          <p className="error-text m-0 text-danger text-sm leading-[1.6]">{error}</p>
                          <UiButton variant="secondary" size="sm" onClick={onRetry}>
                            重试
                          </UiButton>
                        </div>
                      ) : (
                        <p
                          className="result-text model-response m-0 pr-1 overflow-x-hidden text-ink text-body leading-[1.7] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                          tabIndex={0}
                          aria-label="译文内容"
                        >
                          {resultText}
                        </p>
                      )}
                    </div>

                    <footer className="result-foot flex flex-none items-center justify-between gap-2 border-t border-line pt-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {status === 'done' && (
                          <span
                            className="h-1.5 w-1.5 flex-none rounded-full"
                            style={{ background: 'var(--success)' }}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className="meta min-w-0 flex-1 truncate font-mono text-meta leading-[1.45] text-ink-3 tabular-nums"
                          title={resultMeta}
                        >
                          {status === 'done'
                            ? resultMeta
                            : status === 'loading'
                              ? '模型生成中…'
                              : '翻译失败'}
                        </span>
                      </div>
                      {status === 'done' && (
                        <div className="flex flex-none items-center gap-1">
                          {resultText.trim() && (
                            <button
                              type="button"
                              className="dhl-btn-verb px-1.5"
                              onClick={() => {
                                useResultAsSource()
                                setSourceExpanded(true)
                              }}
                            >
                              回填原文
                            </button>
                          )}
                          <RbSpecularButton
                            variant="primary"
                            size="sm"
                            pill
                            className="copy"
                            leadingIcon={<Icon name="copy" size={12} />}
                            onClick={onCopy}
                          >
                            <span>复制译文</span>
                          </RbSpecularButton>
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
                  <div className="flex h-5 flex-none items-center justify-between gap-2 px-0">
                    <span className="tr-label text-meta font-medium text-ink-2">
                      {filledFromClip && hasSource ? '来自剪贴板' : directionLabel(direction)}
                    </span>
                    {hasSource && (
                      <button
                        type="button"
                        className="dhl-btn-verb h-5 min-h-5 px-1.5"
                        onClick={() => {
                          onClear()
                          setSourceExpanded(true)
                        }}
                      >
                        清空
                      </button>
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
                    {/* 空态内联填入剪贴板（左缘与正文/计数严齐同一基准垂线） */}
                    {!hasSource && latestClipText && (
                      <div className="pointer-events-none absolute inset-x-0 bottom-1.5 flex items-center justify-start">
                        <button
                          type="button"
                          className="dhl-btn-verb pointer-events-auto h-6 min-h-6 -ml-1.5 px-1.5 text-ink-2 hover:text-ink"
                          onClick={fillFromLatestClip}
                        >
                          <Icon name="clipboard" size={12} />
                          <span>填入剪贴板</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* 底部简洁提交栏 */}
                <div data-fx-row="item" className="actions flex-none flex items-center justify-between gap-2 min-w-0">
                  <div className="flex items-center gap-2 font-mono text-meta tabular-nums">
                    <span className={nearLimit ? 'text-danger' : 'text-ink-3'}>
                      {count} / {MAX_CHARS}
                    </span>
                    {atLimit && (
                      <span className="font-sans text-danger">已到字数上限</span>
                    )}
                  </div>
                  <div className="inline-flex items-center gap-1.5">
                    {status !== 'idle' && (
                      <button
                        type="button"
                        className="dhl-btn-verb px-2"
                        onClick={() => setSourceExpanded(false)}
                      >
                        查看译文
                      </button>
                    )}
                    <RbSpecularButton
                      ref={translateBtnLock.ref}
                      style={translateBtnLock.style}
                      variant="primary"
                      size="md"
                      pill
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
              <div data-fx-row="item" className="top-bar flex h-5 flex-none items-center justify-between gap-2 min-w-0">
                <span className="label text-meta font-medium text-ink-2 tabular-nums">
                  {askHistory.length ? `已连续对话 ${askHistory.length} 轮` : '快问'}
                </span>
                <button
                  type="button"
                  className="dhl-btn-verb h-5 min-h-5 px-1.5"
                  onClick={clearAskConversation}
                >
                  清空对话
                </button>
              </div>
            )}

            {/* 多轮对话记录与流式缓冲 Markdown 渲染（不抢占用户滚动） */}
            {askHistory.length > 0 || askStatus === 'loading' || askStatus === 'error' ? (
              <div className="relative flex flex-1 min-h-0 flex-col overflow-hidden">
                <div
                  ref={askThreadRef}
                  onScroll={handleAskScroll}
                  className="ask-thread scroll-y flex-1 flex flex-col min-h-0 gap-2.5 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] pr-0.5"
                >
                  {askHistory.map((turn, idx) => {
                    const isLiveLatest =
                      idx === askHistory.length - 1 && liveAskTurnId === turn.id
                    return (
                      <article
                        key={turn.id}
                        data-fx-row="item"
                        className="result ask-turn flex flex-col gap-1.5 border-b border-line pb-2.5"
                      >
                        <div className="ask-question flex items-start gap-2 rounded-control bg-[var(--well-bg)] px-2.5 py-1.5">
                          <span className="ask-q-tag flex-none mt-0.5 font-mono text-meta font-medium text-ink-2">
                            问
                          </span>
                          <p className="ask-q-text flex-1 min-w-0 m-0 text-ink text-body leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]">
                            {turn.question}
                          </p>
                        </div>
                        <div className="result-head flex items-center gap-1.5">
                          <span className="label flex-none font-mono text-meta font-medium text-ink-2">
                            答
                          </span>
                          <span className="flex-1" />
                          <button
                            type="button"
                            className="dhl-btn-verb h-5 min-h-5 px-1.5"
                            onClick={() => onCopyAsk(turn.answer)}
                          >
                            <Icon name="copy" size={11} />
                            <span>复制</span>
                          </button>
                        </div>
                        <StreamingAskAnswer
                          answer={turn.answer}
                          active={isLiveLatest}
                          reducedMotion={reducedMotion}
                          onProgress={() => scrollAskToBottom(false)}
                          onLinkClick={handleAskLinkClick}
                        />
                        <footer className="result-foot flex items-center">
                          <span className="meta flex-1 min-w-0 truncate font-mono text-meta leading-[1.45] text-ink-3 tabular-nums">
                            {turn.provider} · {turn.model} · 耗时 {(turn.elapsedMs / 1000).toFixed(1)}s
                          </span>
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
                      <p className="error-text m-0 text-danger text-body leading-[1.6]">{askError}</p>
                      <UiButton variant="secondary" size="sm" onClick={onRetryAsk}>
                        重试
                      </UiButton>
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
              <div data-fx-row="item" className="flex flex-1 min-h-0 flex-col items-center justify-center gap-2 text-ink-2">
                <span className="text-body">输入问题，支持多轮追问与 Markdown 输出</span>
                {latestClipText && !askInput && (
                  <button
                    type="button"
                    className="dhl-btn-verb h-6 bg-[var(--glass-chip-bg)] px-2"
                    onClick={fillFromLatestClip}
                  >
                    <Icon name="clipboard" size={12} />
                    <span>填入剪贴板</span>
                  </button>
                )}
              </div>
            )}

            {/* 底部快问输入框与主钮 */}
            <div data-fx-row="item" className="source flex-none flex flex-col gap-1.5 border-t border-line pt-2">
              <div className="field lg-glass-trough relative rounded-control">
                <textarea
                  ref={askTextareaRef}
                  data-dhl-part="textarea"
                  maxLength={MAX_CHARS}
                  className="dhl-bare-textarea textarea block w-full h-[64px] min-h-[58px] pt-2 px-2.5 pb-5 border-0 bg-transparent shadow-none text-ink font-sans text-body leading-[1.58] resize-none placeholder:text-ink-3 outline-none"
                  value={askInput}
                  rows={2}
                  placeholder={askHistory.length ? '继续追问…' : '问点什么…'}
                  aria-label="输入快问问题"
                  spellCheck={false}
                  onChange={onAskInputChange}
                />
                {askAtLimit && (
                  <span className="limit-note absolute left-2.5 bottom-1.5 text-meta text-danger pointer-events-none">
                    已到 {MAX_CHARS} 字上限
                  </span>
                )}
                <span
                  className={`counter absolute right-2.5 bottom-1.5 font-mono text-meta tabular-nums pointer-events-none ${
                    askNearLimit ? 'text-danger' : 'text-ink-3'
                  }`}
                >
                  {askCount} / {MAX_CHARS}
                </span>
              </div>
              <div className="actions flex items-center justify-end gap-2 min-w-0">
                <RbSpecularButton
                  ref={askBtnLock.ref}
                  style={askBtnLock.style}
                  variant="primary"
                  size="md"
                  pill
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
