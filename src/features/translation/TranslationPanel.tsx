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
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import GsapPresence from '@/components/GsapPresence'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import { useGsapPress, useGsapPulse, type GsapPulseConfig } from '@/lib/gsapMotion'
import { INSTANT_TRANSITION, type GsapPose } from '@/lib/motionPresets'
import { invokeHost } from '@/lib/desktop/desktop'
import type { TranslateDirection } from '@/lib/desktop/types'
import { renderSimpleMarkdownHtml } from '@/features/files/filePreviewFormat'
import { describeTranslateTarget } from './languageDetect'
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
  { value: 'auto', label: '自动', title: '自动识别语言：任意外语→中文，中文→英文' },
  { value: 'en-zh', label: '译中文', title: '将任意输入统一翻译为中文' },
  { value: 'zh-en', label: '译英文', title: '将任意输入统一翻译为英文' }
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
  const targetHint = useMemo(() => describeTranslateTarget(direction, source), [direction, source])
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
    pushToast('已清空翻译与快问历史', 'success')
  }, [historyItems.length, confirmClearHistory, resetClearHistoryConfirm])

  const onDeleteHistoryEntry = useCallback(
    async (id: string) => {
      if (detailHistoryId === id) setDetailHistoryId(null)
      await deleteTranslationHistoryItem(id)
      pushToast('已删除该条记录', 'info')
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
    'relative inline-flex items-center gap-1.5 h-6 p-0 border-0 rounded-none bg-transparent text-[13px] whitespace-nowrap cursor-pointer transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1'
  const linkBtnCls =
    'link-btn h-[30px] px-2.5 rounded-[9px] text-ink-2 text-sm font-medium transition-[background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1'
  const iconBtnCls =
    'icon-btn flex-none w-7 h-7 grid place-items-center rounded-chip text-ink-2 transition-[background-color,color] duration-[var(--dur-fast)] hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1'
  const headGhostCls =
    'ghost inline-flex items-center gap-1 h-auto p-0 border-0 rounded-none bg-transparent text-ink-2 text-[11px] font-medium whitespace-nowrap transition-colors duration-150 hover:text-ink focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2'
  const pillGhostCls =
    'ghost inline-flex items-center gap-1 h-[30px] px-2.5 border-0 rounded-[9px] bg-transparent text-ink-2 text-sm font-medium whitespace-nowrap transition-[background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-ink active:bg-[var(--active)] focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2'
  const primaryBtnCls =
    'primary order-3 inline-flex items-center justify-center gap-2 min-w-0 h-8 px-[18px] border-0 rounded-[9px] bg-accent text-accent-text text-[12.5px] font-semibold transition-[background-color,color,transform] duration-150 hover:enabled:bg-accent-hover active:enabled:bg-accent-hover active:enabled:translate-y-px focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2 disabled:bg-[var(--hover)] disabled:text-ink-3 disabled:cursor-not-allowed'

  return (
    <section
      className={`panel translation-panel flex flex-col overflow-hidden text-ink text-base ${
        standalone
          ? 'w-[448px] max-h-[520px] bg-[var(--pop-bg)] border border-[var(--pop-border)] rounded-pop shadow-[var(--pop-shadow)]'
          : 'w-full max-h-[520px]'
      }`}
      aria-label={historyOpen ? '翻译与快问历史' : isAskMode ? 'AI 快问面板' : '翻译面板'}
      onKeyDown={onPanelKeydown}
    >
      <header
        data-glass-host=""
        className={`head lg-glass-panel relative overflow-hidden flex-none flex items-center justify-between gap-2 min-h-[28px] rounded-tile ${
          standalone ? 'px-3 py-2' : 'px-2.5 py-1.5 mb-1'
        }`}
      >
        <GlassLayer material="clear" tint={0.74} blur={5} swell={false} />
        <div className="head-left flex-1 flex items-center gap-4 min-w-0">
          <div className="mode-switch inline-flex items-center gap-4" role="tablist" aria-label="翻译与快问模式切换">
            <button
              type="button"
              role="tab"
              className={`mode-tab ${htabBase} ${
                !historyOpen && !isAskMode
                  ? 'is-active text-ink font-semibold'
                  : 'text-ink-3 font-medium hover:text-ink-2'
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
                  ? 'is-active text-ink font-semibold'
                  : 'text-ink-3 font-medium hover:text-ink-2'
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
                ? 'is-active text-ink font-semibold'
                : 'text-ink-3 font-medium hover:text-ink-2'
            }`}
            aria-pressed={historyOpen}
            aria-label="翻译与快问历史记录"
            title="查看历史记录与继续追问"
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
              className="popout-btn inline-flex items-center gap-1.5 h-[30px] px-2.5 border-0 rounded-[9px] bg-transparent text-ink-2 text-sm font-medium whitespace-nowrap cursor-pointer transition-[background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1"
              type="button"
              title="独立翻译窗口"
              aria-label="独立翻译窗口"
              onClick={() => void openSeparateWindow()}
            >
              <Icon name="external" size={14} stroke={1.75} />
              <span>独立窗</span>
            </button>
          )}
          <button
            className={`${iconBtnCls} panel-close-btn`}
            type="button"
            aria-label="关闭面板"
            title="关闭"
            onClick={dismiss}
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      </header>

      {/* ===================== 历史记录 / 翻译 / 快问视图 ===================== */}
      <GsapPresence
        initial={presenceInitial}
        animate={presenceAnimate}
        exit={presenceExit}
        transition={presenceTransition}
      >
        {historyOpen ? (
          <div
            key="history-view"
            className={`content history-content flex flex-col gap-2.5 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain ${
              standalone ? 'px-4 py-3' : 'pt-2.5 pb-1'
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
                    <span className="history-mode-tag is-translate flex-none inline-flex items-center px-[5px] py-px rounded-[5px] bg-[var(--active)] text-ink-2 text-[10px] font-semibold leading-[1.4]">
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
                    title="删除这条历史记录"
                    aria-label="删除这条历史记录"
                    onClick={() => void onDeleteHistoryEntry(detailHistoryItem.id)}
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </div>

                <div className="result history-detail-card flex flex-col gap-2 px-3.5 py-3.5 border-0 rounded-pop bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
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

                <div className="result history-detail-card flex flex-col gap-2 px-3.5 py-3.5 border-0 rounded-pop bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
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
                    title="把原文与方向回填到翻译框重新翻译"
                    onClick={() => onRefillTranslationFromDetail(detailHistoryItem)}
                  >
                    <Icon name="translate" size={13} />
                    <span>回填原文重译</span>
                  </PressButton>
                  <PressButton
                    pressPose={pressPose}
                    type="button"
                    className="primary history-ask-cta inline-flex items-center justify-center gap-1.5 h-[30px] px-3.5 border-0 rounded-[9px] bg-accent text-accent-text text-sm font-semibold transition-[background-color,color,transform] duration-150 hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-2"
                    title="把原文和译文带入快问作为首轮上下文继续追问"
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
                          className={`chip h-[30px] px-2.5 border-0 rounded-tile text-[12.2px] cursor-pointer transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-1 ${
                            isOn
                              ? 'is-on bg-[var(--active)] text-ink font-semibold'
                              : 'bg-transparent text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'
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
                      className={`history-clear-btn h-[30px] px-2.5 rounded-[9px] text-sm transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1 ${
                        confirmClearHistory
                          ? 'is-confirm text-danger bg-danger-weak font-semibold'
                          : 'text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'
                      }`}
                      title={
                        confirmClearHistory ? '再次点击确认清空全部历史记录' : '清空全部历史记录'
                      }
                      onClick={() => void onClearAllHistory()}
                    >
                      {confirmClearHistory ? '确认清空?' : '清空历史'}
                    </button>
                  )}
                </div>

                <div className="search history-search lg-glass-chip flex items-center gap-1.5 h-9 px-2.5 rounded-card text-ink-3 focus-within:ring-2 focus-within:ring-accent/35 focus-within:text-ink">
                  <Icon name="search" size={13} />
                  <input
                    className="flex-1 min-w-0 border-0 bg-transparent text-ink text-sm outline-none placeholder:text-ink-3"
                    value={historyQuery}
                    type="search"
                    placeholder="搜索原文、译文或快问内容…"
                    aria-label="搜索翻译与快问历史"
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
                  <div className="history-empty lg-glass-card flex flex-col items-center justify-center gap-1 px-4 py-7 rounded-pop text-center">
                    <span className="history-empty-title text-sm font-semibold text-ink">
                      {historyItems.length === 0 ? '暂无翻译或快问历史' : '没有匹配的记录'}
                    </span>
                    <span className="history-empty-desc max-w-[280px] text-xs leading-[1.5] text-ink-3">
                      {historyItems.length === 0
                        ? '完成一次翻译或 AI 快问后会自动保存到这里，支持查看详情与继续追问。'
                        : '换个关键词或切换筛选类型试试。'}
                    </span>
                  </div>
                ) : (
                  <div className="history-list scroll-y flex flex-col gap-2 max-h-[292px] overflow-y-auto overflow-x-hidden pr-0.5">
                    {filteredHistoryItems.map((item) => (
                      <article
                        key={item.id}
                        className="row history-item lg-glass-card group flex flex-col gap-[3px] py-[11px] pr-3 pl-3.5 rounded-card cursor-pointer transition-[background-color,box-shadow] duration-150 hover:bg-white/80 hover:shadow-[var(--tile-hover-shadow)] focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-1"
                        role="button"
                        tabIndex={0}
                        aria-label={`${item.mode === 'ask' ? '快问记录' : '翻译记录'}：${item.title}`}
                        onClick={() => onSelectHistoryItem(item)}
                        onKeyDown={(e) => {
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
                                : 'is-translate bg-[var(--active)] text-ink-2'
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
                            title="删除该条记录"
                            aria-label="删除该条记录"
                            onClick={(e) => {
                              e.stopPropagation()
                              void onDeleteHistoryEntry(item.id)
                            }}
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
                )}
              </>
            )}
          </div>
        ) : !isAskMode ? (
          <div
            key="translate-view"
            className={`content translate-content grid gap-2.5 content-start min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain ${
              standalone ? 'px-4 py-3' : 'pt-2.5 pb-1'
            } ${status !== 'idle' ? 'has-result grid-cols-2 items-stretch' : 'grid-cols-1'}`}
          >
            <div className="top-bar col-span-full flex items-center justify-between gap-2.5 min-h-[30px] min-w-0">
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
                    className={`target-pill h-[30px] px-2.5 border-0 rounded-tile text-[12.2px] cursor-pointer transition-[background-color,color] duration-150 focus-visible:outline-2 focus-visible:outline-accent focus-visible:-outline-offset-1 ${
                      direction === opt.value
                        ? 'is-active bg-[var(--active)] text-ink font-semibold'
                        : 'bg-transparent text-ink-2 font-medium hover:bg-[var(--hover)] hover:text-ink'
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
                    title="将最近一条文本剪贴板填入原文框（仍需手动提交）"
                    onClick={fillFromLatestClip}
                  >
                    填入剪贴板
                  </button>
                )}
                {hasSource && (
                  <button className={linkBtnCls} type="button" onClick={onClear}>
                    清空
                  </button>
                )}
              </div>
            </div>

            {/* 原文输入 */}
            <div className="source col-start-1 flex flex-col gap-1.5 min-w-0 min-h-[144px] px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
              <span className="tr-label flex items-center gap-1.5 m-0 text-ink-3 text-[11px] font-semibold tracking-[0.02em] leading-[1.2]">
                原文
              </span>
              <div className="field relative flex-1 flex flex-col">
                <textarea
                  ref={sourceTextareaRef}
                  className="textarea flex-1 block w-full h-[92px] min-h-[76px] pt-2 px-2.5 pb-6 border-0 rounded-[9px] bg-well shadow-[var(--well-shadow)] text-ink font-sans text-[12.4px] leading-[1.6] resize-none outline-none placeholder:text-ink-3 transition-shadow duration-150 focus-visible:shadow-[var(--well-shadow),0_0_0_1px_var(--line-strong),0_0_0_3px_var(--accent-weak)]"
                  value={source}
                  rows={3}
                  placeholder="输入任意语言原文，自动译为中文（中文自动译为英文）"
                  aria-label="要翻译的原文"
                  spellCheck={false}
                  onChange={onSourceInput}
                />
                {atLimit ? (
                  <span className="limit-note absolute left-3 bottom-2 text-[10.5px] text-danger pointer-events-none">
                    已到 {MAX_CHARS} 字上限
                  </span>
                ) : filledFromClip ? (
                  <span className="clip-note absolute left-3 bottom-2 text-[10.5px] text-ink-3 pointer-events-none">
                    来自剪贴板 · {targetHint}
                  </span>
                ) : (
                  <span className="clip-note absolute left-3 bottom-2 text-[10.5px] text-ink-3 pointer-events-none">
                    {targetHint}
                  </span>
                )}
                <span
                  className={`counter absolute right-3 bottom-2 text-[10.5px] tabular-nums pointer-events-none transition-colors duration-[var(--dur-fast)] ${
                    nearLimit ? 'is-near text-danger' : 'text-ink-3'
                  }`}
                >
                  {count} / {MAX_CHARS}
                </span>
              </div>
            </div>

            {/* 提交 */}
            <div className="actions col-span-full flex flex-wrap items-center gap-2 min-w-0 pt-2.5 px-0.5 border-t border-line">
              <PressButton
                pressPose={pressPose}
                className={primaryBtnCls}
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
              <span className="hint order-2 ml-auto text-ink-3 text-[11px]">
                Ctrl / ⌘ + Enter 提交
              </span>
            </div>

            <GsapPresence
              initial={presenceInitial}
              animate={presenceAnimate}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
              transition={presenceTransition}
            >
              {status !== 'idle' && (
                <div
                  key="translation-result"
                  className="result col-start-2 row-start-2 flex flex-col gap-1.5 min-w-0 min-h-[144px] px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]"
                >
                  <div className="result-head flex items-center gap-1.5">
                    <span className="label flex-none text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                      译文
                    </span>
                    <span className="head-spacer flex-1" />
                    {status === 'done' && resultText.trim() && (
                      <PressButton
                        pressPose={pressPose}
                        className={headGhostCls}
                        type="button"
                        title="将当前译文回填到原文框，方便回译校验"
                        onClick={useResultAsSource}
                      >
                        回填原文
                      </PressButton>
                    )}
                    {status === 'done' && (
                      <PressButton
                        pressPose={pressPose}
                        className={`${headGhostCls} copy ml-1.5`}
                        type="button"
                        onClick={onCopy}
                      >
                        <Icon name="copy" size={13} />
                        复制译文
                      </PressButton>
                    )}
                  </div>

                  <div className="result-body flex-1 flex flex-col min-h-0">
                    {status === 'loading' ? (
                      <p className="placeholder flex items-center min-h-[22px] m-0 text-ink-3 text-sm">
                        正在翻译，请稍候…
                      </p>
                    ) : status === 'error' ? (
                      <div className="error flex flex-col items-start justify-center gap-2 min-h-7">
                        <p className="error-text m-0 text-danger text-sm leading-[1.6]">{error}</p>
                        <button className={pillGhostCls} type="button" onClick={onRetry}>
                          重试
                        </button>
                      </div>
                    ) : (
                      <p
                        className="result-text model-response flex-1 max-h-[9em] m-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] text-ink text-[13.2px] leading-[1.68] whitespace-pre-wrap [overflow-wrap:anywhere] select-text"
                        tabIndex={0}
                        aria-label="译文内容"
                      >
                        {resultText}
                      </p>
                    )}
                  </div>

                  {status === 'done' && (
                    <footer className="result-foot flex items-center mt-auto pt-2">
                      <span
                        className="meta flex-1 min-w-0 truncate text-ink-3 text-[10.5px] leading-[1.45] tabular-nums"
                        title={resultMeta}
                      >
                        {resultMeta}
                      </span>
                    </footer>
                  )}
                </div>
              )}
            </GsapPresence>
          </div>
        ) : (
          <div
            key="ask-view"
            className={`content ask-content flex flex-col gap-3 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable] overscroll-contain ${
              standalone ? 'px-4 py-3' : 'pt-2.5 pb-1'
            }`}
          >
            {(askHistory.length > 0 || latestClipText) && (
              <div className="top-bar flex-none flex items-center justify-between gap-2.5 min-h-[30px] min-w-0">
                <span className="label text-[11px] font-semibold tracking-[0.02em] text-ink-3">
                  {askHistory.length ? `已连续对话 ${askHistory.length} 轮` : '通用快问'}
                </span>
                <div className="source-head-actions inline-flex items-center gap-0.5">
                  {latestClipText && (
                    <button
                      className={linkBtnCls}
                      type="button"
                      title="将最新剪贴板文本填入提问框"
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
                className="ask-thread scroll-y flex-1 flex flex-col min-h-0 gap-2.5 max-h-[230px] overflow-y-auto overflow-x-hidden pr-0.5"
              >
                {askHistory.map((turn) => (
                  <article
                    key={turn.id}
                    className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]"
                  >
                    <div className="ask-question flex items-start gap-2 px-2.5 py-2 border-0 rounded-card bg-well shadow-[var(--well-shadow)]">
                      <span className="ask-q-tag flex-none inline-flex items-center mt-0.5 px-[5px] py-px rounded-[5px] bg-[var(--active)] text-ink text-[10px] font-semibold leading-[1.4]">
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
                  <div className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
                    <p className="placeholder flex items-center min-h-[22px] m-0 text-ink-3 text-sm">
                      正在思考回答，请稍候…
                    </p>
                  </div>
                ) : askStatus === 'error' ? (
                  <div className="result ask-turn flex flex-col gap-[7px] px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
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
            <div className="source flex-none flex flex-col gap-1.5 px-3 py-2.5 border-0 rounded-card bg-[var(--tile-rest-bg)] shadow-[var(--tile-rest-shadow)]">
              <div className="field relative">
                <textarea
                  ref={askTextareaRef}
                  className="textarea block w-full h-[68px] min-h-[62px] pt-2.5 px-3 pb-[22px] border-0 rounded-card bg-well shadow-[var(--well-shadow)] text-ink font-sans text-[12.8px] leading-[1.6] resize-none outline-none placeholder:text-ink-3 transition-shadow duration-150 focus-visible:shadow-[var(--well-shadow),0_0_0_1px_var(--line-strong),0_0_0_3px_var(--accent-weak)]"
                  value={askInput}
                  rows={3}
                  placeholder={
                    askHistory.length ? '继续追问…' : '问点什么（代码、概念、写作、日常问题均可）'
                  }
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
                    askNearLimit ? 'is-near text-danger' : 'text-ink-3'
                  }`}
                >
                  {askCount} / {MAX_CHARS}
                </span>
              </div>
            </div>

            {/* 发送 / 追问 */}
            <div className="actions flex-none flex flex-wrap items-center gap-2 min-w-0 pt-2.5 px-0.5 border-t border-line">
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
              <span className="hint order-2 ml-auto text-ink-3 text-[11px]">
                Ctrl / ⌘ + Enter 发送
              </span>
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
