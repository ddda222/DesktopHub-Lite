/**
 * 翻译与通用 AI 快问一体化面板：
 * - 顶部一键切换「翻译 ｜ 快问」，共用已配置的同一个大模型接口与密钥；
 * - 翻译模式：支持任意语言自动识别（非中文默认译为中文，中文默认译为英文），提供极简目标覆盖；
 * - 快问模式：不限定只能翻译，支持任意领域提问、Markdown 清晰排版渲染、一键复制与连续追问。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { PagedStrip, useContainerPageSize, usePagedItems } from '@/components/PagedStrip'
import { useGsapPress, useGsapPulse, type GsapPulseConfig } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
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
import './translation.css'

export interface TranslationPanelProps {
  standalone?: boolean
}

const MAX_CHARS = 5000
const NEAR_LIMIT = 4500

const TARGET_OVERRIDES: ReadonlyArray<{ value: TranslateDirection; label: string; title: string }> = [
  { value: 'auto', label: '自动', title: '自动' },
  { value: 'en-zh', label: '译中文', title: '译中文' },
  { value: 'zh-en', label: '译英文', title: '译英文' }
]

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
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const askTextareaRef = useRef<HTMLTextAreaElement | null>(null)
  const lastAskQuestionRef = useRef('')
  const clearHistoryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // 历史视图状态（切换「当前工作区 ↔ 历史记录」，不把历史列表和输入框挤在同一窄屏里）
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyFilter, setHistoryFilter] = useState<'all' | 'translate' | 'ask'>('all')
  const [historyQuery, setHistoryQuery] = useState('')
  const [detailHistoryId, setDetailHistoryId] = useState<string | null>(null)
  const [confirmClearHistory, setConfirmClearHistory] = useState(false)
  const [sourceExpanded, setSourceExpanded] = useState(false)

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
  const askCount = askInput.length
  const askNearLimit = askCount > NEAR_LIMIT
  const askAtLimit = askCount >= MAX_CHARS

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
  const historyPageSize = useContainerPageSize(historyListRef, 76, 6, standalone ? 6 : 2, 1, 10, undefined, true)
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
    if (askThreadRef.current) {
      askThreadRef.current.scrollTop = askThreadRef.current.scrollHeight
    }
  }, [askHistory.length])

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

  // 独立无边框窗口支持按住顶栏空白区拖动窗口。
  const onHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!standalone || event.button !== 0) return
      const target = event.target as HTMLElement | null
      if (target?.closest('button, input, textarea, select, a, [role="tab"]')) return
      void getCurrentWindow().startDragging()
    },
    [standalone]
  )

  /** 弹出独立翻译窗口（从原全局顶栏迁回翻译视图头部，降低顶栏噪点）。 */
  const openSeparateWindow = useCallback(async () => {
    try {
      await invokeHost('open_translation_window', { focus: true })
    } catch (err) {
      pushToast(`无法打开独立翻译窗口：${String(err)}`, 'error')
    }
  }, [])

  const toggleHistoryView = useCallback(() => {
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

  /** 读屏播报用：只报状态，不把整段输出念出来 */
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
      // 中文输入法候选确认期间（isComposing / keyCode 229），Enter 与 Escape 都属于输入法，不能吞掉。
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

  const pressPose = reducedMotion ? undefined : motionPreset.buttonTap
  const presenceInitial = reducedMotion ? false : { opacity: 0, y: 6 }
  const presenceAnimate = { opacity: 1, y: 0 }
  const presenceExit = reducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }
  const presenceTransition = reducedMotion ? INSTANT_TRANSITION : motionPreset.popTransition

  const htabBase =
    'relative inline-flex items-center gap-1.5 h-7 px-2.5 rounded-chip text-[13px] font-medium whitespace-nowrap cursor-pointer transition-colors duration-150'
  const linkBtnCls =
    'link-btn h-[30px] px-2.5 rounded-[9px] text-ink-2 text-sm font-medium transition-[background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)]'
  const iconBtnCls =
    'icon-btn flex-none w-7 h-7 grid place-items-center rounded-chip text-ink-2 transition-[background-color,color] duration-[var(--dur-fast)] hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)]'
  const headGhostCls =
    'ghost inline-flex items-center gap-1 h-auto p-0 border-0 rounded-none bg-transparent text-ink-2 text-[11px] font-medium whitespace-nowrap transition-colors duration-150 hover:text-ink'
  const pillGhostCls =
    'ghost inline-flex items-center gap-1 h-[30px] px-2.5 border-0 rounded-[9px] bg-transparent text-ink-2 text-sm font-medium whitespace-nowrap transition-[background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)]'
  const primaryBtnCls =
    'primary inline-flex items-center justify-center gap-2 min-w-0 h-8 px-[18px] border-0 rounded-[9px] bg-accent text-accent-text text-[12.5px] font-semibold transition-[background-color,color,transform] duration-150 hover:enabled:bg-accent-hover active:enabled:bg-accent-hover active:enabled:translate-y-px disabled:bg-[var(--hover)] disabled:text-ink-3 disabled:cursor-not-allowed'

  return (
    <section
      className={`panel translation-panel flex flex-col overflow-hidden text-ink text-base ${
        standalone
          ? 'w-full h-full flex-1 min-h-0'
          : 'w-full flex-1 min-h-0'
      }`}
      aria-label={historyOpen ? '翻译与快问历史' : isAskMode ? 'AI 快问面板' : '翻译面板'}
      onKeyDown={onPanelKeydown}
    >
      <header
        className={`head relative flex-none flex items-center justify-between gap-2 min-h-[28px] ${
          standalone ? 'px-0.5 py-0.5 mb-1 select-none' : 'px-0.5 py-0.5 mb-1'
        }`}
        onPointerDown={onHeaderPointerDown}
      >
        <div className="head-left flex-1 flex items-center gap-4 min-w-0">
          <div
            className="mode-switch lg-glass-trough inline-flex items-center gap-0.5 rounded-tile p-0.5"
            role="tablist"
            aria-label="翻译与快问模式切换"
          >
            <button
              type="button"
              role="tab"
              className={`mode-tab ${htabBase} ${
                !historyOpen && !isAskMode
                  ? 'is-active lg-glass-selected text-ink font-semibold'
                  : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
              }`}
              aria-selected={!historyOpen && !isAskMode}
              onClick={() => {
                setHistoryOpen(false)
                setDetailHistoryId(null)
                resetClearHistoryConfirm()
                setTranslationMode('translate')
              }}
            >
              <Icon name="translate" size={14} />
              <span>翻译</span>
            </button>
            <button
              type="button"
              role="tab"
              className={`mode-tab ${htabBase} ${
                !historyOpen && isAskMode
                  ? 'is-active lg-glass-selected text-ink font-semibold'
                  : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
              }`}
              aria-selected={!historyOpen && isAskMode}
              onClick={() => {
                setHistoryOpen(false)
                setDetailHistoryId(null)
                resetClearHistoryConfirm()
                setTranslationMode('ask')
              }}
            >
              <Icon name="sparkles" size={14} />
              <span>快问</span>
            </button>
          </div>

          <button
            type="button"
            className={`history-toggle-btn ${htabBase} ${
              historyOpen
                ? 'is-active lg-glass-selected text-ink font-semibold'
                : 'text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
            }`}
            aria-pressed={historyOpen}
            aria-label="翻译与快问历史记录"
            onClick={toggleHistoryView}
          >
            <svg
              className="history-icon flex-none"
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5" />
              <path d="M12 7v5l3 2" />
            </svg>
            <span>历史</span>
            {historyCount > 0 && (
              <span className="history-count-badge inline ml-px text-[10.5px] font-medium tabular-nums">
                {historyCount > 99 ? '99+' : historyCount}
              </span>
            )}
          </button>
        </div>

        <div className="head-actions inline-flex items-center gap-0.5 flex-none">
          {!standalone && (
            <button
              className={`${iconBtnCls} popout-btn`}
              type="button"
              aria-label="独立窗口"
              onClick={() => void openSeparateWindow()}
            >
              <Icon name="external" size={14} stroke={1.75} />
            </button>
          )}
          <button
            className={`${iconBtnCls} panel-close-btn`}
            type="button"
            aria-label="关闭"
            onClick={dismiss}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      {/* ===================== 历史记录 / 翻译 / 快问视图 ===================== */}
      <GsapPresence
        className="flex flex-1 min-h-0 flex-col"
        initial={presenceInitial}
        animate={presenceAnimate}
        exit={presenceExit}
        transition={presenceTransition}
      >
        {historyOpen ? (
          <div
            key="history-view"
            className={`content history-content flex-1 flex flex-col gap-2.5 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain ${
              standalone ? 'px-1 pt-2 pb-1' : 'pt-3 pb-3'
            }`}
          >
            {detailHistoryItem ? (
              <>
                <div className="history-detail-bar flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    className={`${pillGhostCls} history-back-btn flex-none`}
                    onClick={() => setDetailHistoryId(null)}
                  >
                    <Icon name="back" size={13} />
                    <span>返回列表</span>
                  </button>
                  <div className="history-detail-meta flex-1 min-w-0 inline-flex items-center gap-1.5 overflow-hidden text-[11px] text-ink-3">
                    <span className="history-mode-tag is-translate flex-none inline-flex items-center px-[5px] py-px rounded-[5px] lg-glass-chip text-ink-2 text-[10px] font-semibold leading-[1.4]">
                      翻译
                    </span>
                    <span className="history-meta-sep min-w-0 truncate">
                      {directionLabel(detailHistoryItem.direction)}
                    </span>
                    {detailHistoryItem.model && (
                      <span className="history-meta-sep min-w-0 truncate">
                        {detailHistoryItem.model}
                      </span>
                    )}
                    <span
                      className="history-meta-sep min-w-0 truncate"
                      title={formatExactTime(detailHistoryItem.updatedAt)}
                    >
                      {formatRelativeTime(detailHistoryItem.updatedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`${iconBtnCls} history-del-btn hover:text-danger hover:bg-danger-weak`}
                    title="删除"
                    aria-label="删除这条历史记录"
                    onClick={() => void onDeleteHistoryEntry(detailHistoryItem.id)}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>

                <div className="result history-detail-card flex flex-col gap-2 px-3.5 py-3.5 lg-glass-card border-0 rounded-pop">
                  <div className="result-head flex items-center gap-1.5">
                    <span className="label flex-none text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                      原文
                    </span>
                    <span className="head-spacer flex-1" />
                    <button
                      type="button"
                      className={headGhostCls}
                      onClick={() =>
                        void copyTranslationText(detailHistoryItem.sourceText, '原文已复制')
                      }
                    >
                      <Icon name="copy" size={12} />
                      复制原文
                    </button>
                  </div>
                  <p
                    className="result-text history-detail-text max-h-[108px] m-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] text-ink text-base leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                    tabIndex={0}
                  >
                    {detailHistoryItem.sourceText}
                  </p>
                </div>

                <div className="result history-detail-card flex flex-col gap-2 px-3.5 py-3.5 lg-glass-card border-0 rounded-pop">
                  <div className="result-head flex items-center gap-1.5">
                    <span className="label flex-none text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                      译文
                    </span>
                    <span className="head-spacer flex-1" />
                    <button
                      type="button"
                      className={`${headGhostCls} copy`}
                      onClick={() =>
                        void copyTranslationText(detailHistoryItem.resultText, '译文已复制')
                      }
                    >
                      <Icon name="copy" size={12} />
                      复制译文
                    </button>
                  </div>
                  <p
                    className="result-text history-detail-text max-h-[108px] m-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] text-ink text-base leading-[1.6] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                    tabIndex={0}
                  >
                    {detailHistoryItem.resultText}
                  </p>
                </div>

                <div className="history-detail-actions flex items-center justify-end gap-2 pt-0.5">
                  <PressButton
                    pressPose={pressPose}
                    type="button"
                    className={pillGhostCls}
                    title="回填原文重译"
                    onClick={() => onRefillTranslationFromDetail(detailHistoryItem)}
                  >
                    <Icon name="translate" size={13} />
                    <span>回填原文重译</span>
                  </PressButton>
                  <PressButton
                    pressPose={pressPose}
                    type="button"
                    className="primary history-ask-cta inline-flex items-center justify-center gap-1.5 h-[30px] px-3.5 border-0 rounded-[9px] bg-accent text-accent-text text-sm font-semibold transition-[background-color,color,transform] duration-150 hover:bg-accent-hover"
                    title="转快问追问"
                    onClick={() => onAskFollowUpFromDetail(detailHistoryItem)}
                  >
                    <Icon name="sparkles" size={13} />
                    <span>转快问追问</span>
                  </PressButton>
                </div>
              </>
            ) : (
              <>
                <div className="top-bar history-top-bar flex items-center justify-between gap-2 min-h-[30px] min-w-0">
                  <div
                    className="chips history-filter-chips inline-flex items-center gap-1"
                    role="tablist"
                    aria-label="筛选历史类型"
                  >
                    {(['all', 'translate', 'ask'] as const).map((filterKey) => {
                      const label =
                        filterKey === 'all' ? '全部' : filterKey === 'translate' ? '翻译' : '快问'
                      const isOn = historyFilter === filterKey
                      return (
                        <button
                          key={filterKey}
                          type="button"
                          role="tab"
                          className={`chip h-[30px] px-2.5 rounded-tile text-[12.2px] font-medium cursor-pointer transition-[background-color,color] duration-150 ${
                            isOn
                              ? 'is-on lg-glass-selected text-ink font-semibold'
                              : 'bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                          }`}
                          aria-selected={isOn}
                          onClick={() => setHistoryFilter(filterKey)}
                        >
                          {label}
                        </button>
                      )
                    })}
                  </div>

                  {historyItems.length > 0 && (
                    <button
                      type="button"
                      className={`history-clear-btn h-[30px] px-2.5 rounded-[9px] text-sm transition-[background-color,color] duration-150 ${
                        confirmClearHistory
                          ? 'is-confirm text-danger bg-danger-weak font-semibold'
                          : 'text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'
                      }`}
                      title={confirmClearHistory ? '再次点击确认' : '清空历史'}
                      onClick={() => void onClearAllHistory()}
                    >
                      {confirmClearHistory ? '确认清空?' : '清空历史'}
                    </button>
                  )}
                </div>

                <div className="search history-search lg-glass-input flex items-center gap-1.5 h-9 px-2.5 rounded-card text-ink-3 focus-within:text-ink">
                  <Icon name="search" size={13} />
                  <input
                    className="flex-1 min-w-0 border-0 bg-transparent text-ink text-sm placeholder:text-ink-3"
                    value={historyQuery}
                    type="search"
                    placeholder="搜索历史…"
                    aria-label="搜索历史"
                    spellCheck={false}
                    onChange={(e) => setHistoryQuery(e.target.value)}
                  />
                  {historyQuery && (
                    <button
                      type="button"
                      className="history-search-clear grid place-items-center w-5 h-5 rounded-full text-ink-3 cursor-pointer hover:bg-[var(--hover)] hover:text-ink"
                      aria-label="清空搜索关键词"
                      onClick={() => setHistoryQuery('')}
                    >
                      <Icon name="close" size={12} />
                    </button>
                  )}
                </div>

                {filteredHistoryItems.length === 0 ? (
                  <div className="history-empty lg-glass-card flex flex-col items-center justify-center gap-2 px-4 py-7 rounded-pop text-center">
                    <span className="history-empty-title text-sm font-semibold text-ink">
                      {historyItems.length === 0 ? '暂无翻译或快问历史' : '没有匹配的记录'}
                    </span>
                    {historyItems.length > 0 && (
                      <button
                        type="button"
                        className={`${pillGhostCls} history-empty-reset`}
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
                    <div ref={historyListRef} className="history-list flex-1 flex flex-col gap-1.5 min-h-0 overflow-hidden pr-0.5">
                      {historyPager.pageItems.map((item) => (
                        <article
                          key={item.id}
                          className="row history-item lg-glass-card group flex flex-col gap-[3px] py-2 pr-2.5 pl-3 rounded-card cursor-pointer transition-[background-color,box-shadow] duration-150 hover:bg-[var(--glass-chip-hover-bg)] hover:shadow-[var(--tile-hover-shadow)]"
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
                              className={`history-mode-tag flex-none inline-flex items-center px-[5px] py-px rounded-[5px] text-[10px] font-semibold leading-[1.4] ${
                                item.mode === 'ask'
                                  ? 'is-ask bg-success-weak text-success'
                                  : 'is-translate lg-glass-chip text-ink-2'
                              }`}
                            >
                              {item.mode === 'ask' ? `快问 · ${askTurnCount(item)}轮` : '翻译'}
                            </span>
                            <strong className="history-item-title flex-1 min-w-0 truncate text-[12.5px] font-medium text-ink">
                              {item.title}
                            </strong>
                            <span
                              className="history-item-time flex-none text-[11px] text-ink-3 tabular-nums"
                              title={formatExactTime(item.updatedAt)}
                            >
                              {formatRelativeTime(item.updatedAt)}
                            </span>
                            <button
                              type="button"
                              className="icon-btn history-item-del flex-none w-[22px] h-[22px] grid place-items-center rounded-chip text-ink-2 opacity-70 group-hover:opacity-100 transition-[opacity,background-color,color] duration-[var(--dur-fast)] hover:text-danger hover:bg-danger-weak"
                              title="删除"
                              aria-label="删除该条记录"
                              onClick={(e) => {
                                e.stopPropagation()
                                void onDeleteHistoryEntry(item.id)
                              }}
                              onKeyDown={(e) => e.stopPropagation()}
                            >
                              <Icon name="trash" size={12} />
                            </button>
                          </div>
                          <p className="history-item-preview m-0 text-ink-3 text-[11px] leading-[1.45] line-clamp-2 [overflow-wrap:anywhere]">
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
              </>
            )}
          </div>
        ) : !isAskMode ? (
          <div
            key="translate-view"
            className={`content translate-content flex-1 flex flex-col gap-2 min-h-0 h-full overflow-hidden ${
              standalone ? 'px-1 pt-2 pb-1' : 'pt-1.5 pb-1'
            }`}
          >
            <div className="top-bar flex-none flex items-center justify-between gap-2 min-h-[28px] min-w-0">
              <div
                className="languages target-pills flex-none inline-flex items-center gap-1"
                role="radiogroup"
                aria-label="目标语言"
              >
                {TARGET_OVERRIDES.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    className={`target-pill h-[26px] px-2.5 rounded-tile text-[11.5px] cursor-pointer transition-[background-color,color] duration-150 ${
                      direction === opt.value
                        ? 'is-active lg-glass-selected text-ink font-semibold'
                        : 'bg-transparent text-ink-2 hover:bg-[var(--hover)] hover:text-ink'
                    }`}
                    aria-checked={direction === opt.value}
                    title={opt.title}
                    onClick={() => setTranslationDirection(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="source-head-actions inline-flex items-center gap-0.5">
                {latestClipText && (
                  <button
                    className={linkBtnCls}
                    type="button"
                    title="填入剪贴板"
                    onClick={fillFromLatestClip}
                  >
                    填入剪贴板
                  </button>
                )}
                {hasSource && (
                  <button
                    className={linkBtnCls}
                    type="button"
                    onClick={() => {
                      onClear()
                      setSourceExpanded(true)
                    }}
                  >
                    清空
                  </button>
                )}
              </div>
            </div>

            {status !== 'idle' && !sourceExpanded ? (
              <>
                {/* 折叠态原文条：点击展开编辑，把 75%+ 垂直空间让给全宽译文阅读 */}
                <button
                  type="button"
                  className="source-collapsed-bar flex-none flex items-center gap-2 rounded-tile border border-[var(--line)] bg-[var(--well-bg)] px-2.5 py-1.5 text-left transition-colors hover:border-[var(--tint-cyan-border)] hover:bg-[var(--hover)]"
                  onClick={() => {
                    setSourceExpanded(true)
                    requestAnimationFrame(() => sourceTextareaRef.current?.focus())
                  }}
                  title="点击展开编辑原文"
                >
                  <span
                    className="flex-none rounded-[5px] border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold leading-none"
                    style={{
                      background: 'var(--tint-cyan-weak)',
                      color: 'var(--tint-cyan)',
                      borderColor: 'var(--tint-cyan-border)'
                    }}
                  >
                    原文
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[12px] text-ink-2">
                    {source.replace(/\s+/g, ' ').trim() || '（空原文）'}
                  </span>
                  <span className="flex-none text-[11px] font-medium text-ink-3">展开编辑</span>
                </button>

                <GsapPresence
                  className="flex min-h-0 flex-1"
                  initial={presenceInitial}
                  animate={presenceAnimate}
                  exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
                  transition={presenceTransition}
                >
                  <div
                    key="translation-result"
                    className="result w-full flex-1 flex flex-col gap-1.5 min-w-0 min-h-0 px-3.5 py-2.5 lg-glass-card rounded-card border"
                    style={{ borderColor: 'var(--tint-cyan-border)' }}
                  >
                    <div className="result-body flex flex-col flex-1 min-h-0 overflow-y-auto overflow-x-hidden scroll-y overscroll-contain">
                      {status === 'loading' ? (
                        <div className="flex flex-1 items-center gap-2 text-ink-3 text-sm">
                          <span className="pulse inline-flex items-center gap-1" aria-hidden="true">
                            {[0, 1, 2].map((idx) => (
                              <PulseDot
                                key={idx}
                                config={
                                  reducedMotion
                                    ? null
                                    : {
                                        opacity: [0.3, 1],
                                        scale: [0.9, 1.15],
                                        duration: 1.05,
                                        delay: idx * 0.14
                                      }
                                }
                              />
                            ))}
                          </span>
                          <span>正在翻译…</span>
                        </div>
                      ) : status === 'error' ? (
                        <div className="error flex flex-col items-start justify-center gap-2 min-h-7">
                          <p className="error-text m-0 text-danger text-sm leading-[1.6]">{error}</p>
                          <button className={pillGhostCls} type="button" onClick={onRetry}>
                            重试
                          </button>
                        </div>
                      ) : (
                        <p
                          className="result-text model-response m-0 pr-1 overflow-x-hidden text-ink text-[13.5px] leading-[1.68] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                          tabIndex={0}
                          aria-label="译文内容"
                        >
                          {resultText}
                        </p>
                      )}
                    </div>

                    <footer className="result-foot flex flex-none items-center justify-between gap-2 border-t border-[var(--line)] pt-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1.5">
                        {status === 'done' && (
                          <span
                            className="h-1.5 w-1.5 flex-none rounded-full"
                            style={{ background: 'var(--tint-emerald)' }}
                            aria-hidden="true"
                          />
                        )}
                        <span
                          className="meta min-w-0 flex-1 truncate font-mono text-[10.5px] leading-[1.45] text-ink-3 tabular-nums"
                          title={resultMeta}
                        >
                          {status === 'done' ? resultMeta : status === 'loading' ? '模型生成中…' : '翻译失败'}
                        </span>
                      </div>
                      {status === 'done' && (
                        <div className="flex flex-none items-center gap-1.5">
                          {resultText.trim() && (
                            <PressButton
                              pressPose={pressPose}
                              className="lg-glass-chip inline-flex h-[26px] items-center gap-1 rounded-chip px-2 text-[11px] font-medium text-ink-2 transition-colors hover:text-ink"
                              type="button"
                              title="回填原文"
                              onClick={() => {
                                useResultAsSource()
                                setSourceExpanded(true)
                              }}
                            >
                              回填原文
                            </PressButton>
                          )}
                          <PressButton
                            pressPose={pressPose}
                            className="copy inline-flex h-[26px] items-center gap-1 rounded-chip px-2.5 text-[11.5px] font-semibold transition-opacity hover:opacity-90"
                            style={{ background: 'var(--tint-sky)', color: '#09090b' }}
                            type="button"
                            onClick={onCopy}
                          >
                            <Icon name="copy" size={12} />
                            <span>复制译文</span>
                          </PressButton>
                        </div>
                      )}
                    </footer>
                  </div>
                </GsapPresence>
              </>
            ) : (
              <>
                {/* 原文输入（全宽） */}
                <div className="source lg-glass-input flex flex-1 flex-col gap-1 min-w-0 min-h-0 overflow-hidden px-3 py-2 rounded-card">
                  <span className="tr-label flex items-center gap-1.5 m-0 text-ink-3 text-[11px] font-semibold tracking-[0.02em] leading-[1.2]">
                    原文
                  </span>
                  <div className="field relative flex-1 min-h-0 flex flex-col">
                    <textarea
                      ref={sourceTextareaRef}
                      maxLength={MAX_CHARS}
                      className="textarea flex-1 block w-full min-h-0 h-full pt-1.5 px-1 pb-5 border-0 rounded-chip bg-transparent shadow-none text-ink font-sans text-[13px] leading-[1.6] resize-none placeholder:text-ink-3 transition-shadow duration-150"
                      value={source}
                      rows={3}
                      placeholder="输入或粘贴需要翻译的文本…"
                      aria-label="要翻译的原文"
                      spellCheck={false}
                      onChange={onSourceInput}
                    />
                    {atLimit ? (
                      <span className="limit-note absolute left-1 bottom-1 text-[10.5px] text-danger pointer-events-none">
                        已到 {MAX_CHARS} 字上限
                      </span>
                    ) : filledFromClip ? (
                      <span className="clip-note absolute left-1 bottom-1 text-[10.5px] text-ink-3 pointer-events-none">
                        来自剪贴板
                      </span>
                    ) : null}
                    <span
                      className={`counter absolute right-1 bottom-1 font-mono text-[10.5px] tabular-nums pointer-events-none transition-colors duration-[var(--dur-fast)] ${
                        nearLimit ? 'is-near text-danger' : 'text-ink-2'
                      }`}
                    >
                      {count} / {MAX_CHARS}
                    </span>
                  </div>
                </div>

                {/* 提交栏 */}
                <div className="actions flex-none flex items-center justify-between gap-2 min-w-0 px-0.5">
                  <span className="font-mono text-[10.5px] text-ink-2">Ctrl + Enter 快捷翻译</span>
                  <div className="inline-flex items-center gap-1.5">
                    {status !== 'idle' && (
                      <button
                        type="button"
                        className="lg-glass-chip inline-flex h-[30px] items-center rounded-[9px] px-2.5 text-[12px] font-medium text-ink-2 transition-colors hover:text-ink"
                        onClick={() => setSourceExpanded(false)}
                      >
                        查看译文
                      </button>
                    )}
                    <PressButton
                      pressPose={pressPose}
                      className="primary inline-flex items-center justify-center gap-2 min-w-0 h-[30px] px-4 border-0 rounded-[9px] text-[12.5px] font-semibold transition-opacity hover:enabled:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
                      style={{ background: 'var(--tint-sky)', color: '#09090b' }}
                      type="button"
                      disabled={isLoading}
                      onClick={onSubmit}
                    >
                      {isLoading && (
                        <span className="pulse inline-flex items-center gap-1" aria-hidden="true">
                          {[0, 1, 2].map((idx) => (
                            <PulseDot
                              key={idx}
                              config={
                                reducedMotion
                                  ? null
                                  : {
                                      opacity: [0.3, 1],
                                      scale: [0.9, 1.15],
                                      duration: 1.05,
                                      delay: idx * 0.14
                                    }
                              }
                            />
                          ))}
                        </span>
                      )}
                      {isLoading ? '翻译中…' : '翻译'}
                    </PressButton>
                  </div>
                </div>
              </>
            )}
          </div>
        ) : (
          <div
            key="ask-view"
            className={`content ask-content flex-1 flex flex-col gap-3 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain ${
              standalone ? 'px-1 pt-2 pb-1' : 'pt-3 pb-3'
            }`}
          >
            {(askHistory.length > 0 || latestClipText) && (
              <div className="top-bar flex-none flex items-center justify-between gap-2.5 min-h-[30px] min-w-0">
                <span className="label text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                  {askHistory.length ? `已连续对话 ${askHistory.length} 轮` : '快问'}
                </span>
                <div className="source-head-actions inline-flex items-center gap-0.5">
                  {latestClipText && (
                    <button
                      className={linkBtnCls}
                      type="button"
                      title="填入剪贴板"
                      onClick={fillFromLatestClip}
                    >
                      贴入剪贴板
                    </button>
                  )}
                  {(askHistory.length > 0 || askInput) && (
                    <button className={linkBtnCls} type="button" onClick={clearAskConversation}>
                      清空对话
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* 对话记录与 Markdown 渲染结果 */}
            {(askHistory.length > 0 || askStatus === 'loading' || askStatus === 'error') && (
              <div
                ref={askThreadRef}
                className="ask-thread scroll-y flex-1 flex flex-col min-h-0 gap-2.5 overflow-y-auto overflow-x-hidden pr-0.5"
              >
                {askHistory.map((turn) => (
                  <article
                    key={turn.id}
                    className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 lg-glass-card border-0 rounded-card"
                  >
                    <div className="ask-question flex items-start gap-2 px-2.5 py-2 lg-glass-input border-0 rounded-card">
                      <span className="ask-q-tag flex-none inline-flex items-center mt-0.5 px-[5px] py-px rounded-[5px] lg-glass-chip text-ink text-[10px] font-semibold leading-[1.4]">
                        问
                      </span>
                      <p className="ask-q-text flex-1 min-w-0 m-0 text-ink text-[12.5px] leading-[1.55] whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {turn.question}
                      </p>
                    </div>
                    <div className="result-head flex items-center gap-1.5">
                      <span className="label flex-none text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                        答
                      </span>
                      <span className="head-spacer flex-1" />
                      <PressButton
                        pressPose={pressPose}
                        className={`${headGhostCls} copy`}
                        type="button"
                        onClick={() => onCopyAsk(turn.answer)}
                      >
                        <Icon name="copy" size={12} />
                        复制
                      </PressButton>
                    </div>
                    <div
                      className="ask-markdown model-response text-ink text-[12.8px] leading-[1.66] [overflow-wrap:anywhere] select-text"
                      onClick={(e) => {
                        const anchor = (e.target as HTMLElement | null)?.closest('a[href]') as HTMLAnchorElement | null
                        if (!anchor) return
                        const href = anchor.getAttribute('href') ?? ''
                        if (href.startsWith('#')) return
                        e.preventDefault()
                        if (/^https?:\/\//i.test(href)) {
                          void invokeHost('open_external_url', { url: href }).catch(() => {})
                        }
                      }}
                      dangerouslySetInnerHTML={{ __html: renderSimpleMarkdownHtml(turn.answer) }}
                    />
                    <footer className="result-foot flex items-center">
                      <span className="meta flex-1 min-w-0 truncate text-ink-3 text-[10.5px] leading-[1.45] tabular-nums">
                        {turn.provider} · {turn.model} · 耗时 {(turn.elapsedMs / 1000).toFixed(1)}s
                      </span>
                    </footer>
                  </article>
                ))}

                {askStatus === 'loading' ? (
                  <div className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 lg-glass-card border-0 rounded-card">
                    <p className="placeholder flex items-center min-h-[22px] m-0 text-ink-3 text-sm">
                      思考中…
                    </p>
                  </div>
                ) : askStatus === 'error' ? (
                  <div className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 lg-glass-card border-0 rounded-card">
                    <div className="error flex flex-col items-start justify-center gap-2 min-h-7">
                      <p className="error-text m-0 text-danger text-sm leading-[1.6]">{askError}</p>
                      <button className={pillGhostCls} type="button" onClick={onRetryAsk}>
                        重试
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {/* 快问输入框 */}
            <div className="source flex-none flex flex-col gap-1.5 px-3 py-2.5 lg-glass-card border-0 rounded-card">
              <div className="field relative">
                <textarea
                  ref={askTextareaRef}
                  maxLength={MAX_CHARS}
                  className="textarea block w-full h-[68px] min-h-[62px] pt-2.5 px-3 pb-[22px] lg-glass-input border-0 rounded-card text-ink font-sans text-[12.8px] leading-[1.6] resize-none placeholder:text-ink-3 transition-shadow duration-150"
                  value={askInput}
                  rows={3}
                  placeholder={askHistory.length ? '继续追问…' : '问点什么…'}
                  aria-label="输入快问问题"
                  spellCheck={false}
                  onChange={onAskInputChange}
                />
                {askAtLimit && (
                  <span className="limit-note absolute left-3 bottom-2 text-[10.5px] text-danger pointer-events-none">
                    已到 {MAX_CHARS} 字上限
                  </span>
                )}
                <span
                  className={`counter absolute right-3 bottom-2 text-[10.5px] tabular-nums pointer-events-none transition-colors duration-[var(--dur-fast)] ${
                    askNearLimit ? 'is-near text-danger' : 'text-ink-2'
                  }`}
                >
                  {askCount} / {MAX_CHARS}
                </span>
              </div>
            </div>

            {/* 发送 / 追问 */}
            <div className="actions flex-none flex flex-wrap items-center justify-end gap-2 min-w-0 pt-2.5 px-0.5 border-t border-line">
              <PressButton
                pressPose={pressPose}
                className={primaryBtnCls}
                type="button"
                disabled={askLoading}
                onClick={onSubmit}
              >
                {askLoading && (
                  <span className="pulse inline-flex items-center gap-1" aria-hidden="true">
                    {[0, 1, 2].map((idx) => (
                      <PulseDot
                        key={idx}
                        config={
                          reducedMotion
                            ? null
                            : {
                                opacity: [0.3, 1],
                                scale: [0.9, 1.15],
                                duration: 1.05,
                                delay: idx * 0.14
                              }
                        }
                      />
                    ))}
                  </span>
                )}
                {askLoading ? '思考中…' : askHistory.length ? '追问' : '提问'}
              </PressButton>
            </div>
          </div>
        )}
      </GsapPresence>

      <p className="sr-only" aria-live="polite">
        {liveStatus}
      </p>
    </section>
  )
}

export default TranslationPanel
