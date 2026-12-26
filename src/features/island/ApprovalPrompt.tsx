import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ButtonHTMLAttributes } from 'react'
import Icon from '@/components/Icon'
import { copyIslandText, focusAgentWindow } from '@/lib/desktop/desktop'
import { gsap, useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { useActiveMotionPreset, useReducedMotion } from '@/store'
import {
  formatAnswersForClipboard,
  resolvePromptReplyMode,
  stepQuestionIndex
} from './orcaActivity'
import QuestionForm from './QuestionForm'
import type { ApprovalAnswer, ApprovalCard, QuestionResponse } from './useApprovals'
import './styles/island-subcomponents.css'

export interface ApprovalAnswerMeta {
  replyMode: 'direct' | 'jump-confirm'
  answersText?: string
  worktreeSelector?: string | null
  roleLabel?: string
}

export interface ApprovalPromptProps {
  items?: ApprovalCard[]
  card: ApprovalCard
  count: number
  busy: boolean
  /** 嵌入「通知 → 智能体」卡片内时隐藏全岛关闭按钮并收紧间距。 */
  embedded?: boolean
  onAnswer: (id: string, decision: ApprovalAnswer, meta?: ApprovalAnswerMeta) => void
  onClose?: () => void
  onFocusAgent?: (card: ApprovalCard) => void
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, ...rest }: PressButtonProps) {
  const ref = useGsapPress<HTMLButtonElement>(pressPose)
  return <button ref={ref} {...rest} />
}

/**
 * 灵动岛内嵌审批与多轮提问直答卡：
 * - 支持多条并发提问/审批队列的 `< 1 / N >` 循环切换，回答任意条目均直接按 ID 提交；
 * - 顶部信息栏清晰分层：项目名 + 来源角色徽标 + 通道模式（直点即回 / 跳转确认）+ 收起按钮；
 * - 保留 350ms 防连点保护，切换卡片时自动重新计时，避免误点下一项。
 */
export default function ApprovalPrompt({
  items,
  card,
  count,
  busy,
  embedded = false,
  onAnswer,
  onClose,
  onFocusAgent
}: ApprovalPromptProps) {
  const reducedMotion = useReducedMotion()
  const motionPreset = useActiveMotionPreset()

  const rootRef = useRef<HTMLElement | null>(null)
  const guardTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const [activeIndex, setActiveIndex] = useState(0)
  const [inlineFeedback, setInlineFeedback] = useState('')
  const [accepting, setAccepting] = useState(false)

  const resolvedItems = useMemo<ApprovalCard[]>(
    () => (items && items.length > 0 ? items : [card]),
    [items, card]
  )

  const itemIdsKey = resolvedItems.map((item) => item.id).join('|')
  useEffect(() => {
    setActiveIndex((idx) =>
      idx >= resolvedItems.length ? Math.max(0, resolvedItems.length - 1) : idx
    )
  }, [itemIdsKey, resolvedItems.length])

  const activeCard = resolvedItems[activeIndex] ?? card
  const displayCount = Math.max(count, resolvedItems.length)
  const replyMode = useMemo(() => resolvePromptReplyMode(activeCard), [activeCard])
  const projectTitle = activeCard.projectName?.trim() || activeCard.source
  const roleText = useMemo(() => {
    if (activeCard.roleLabel?.trim()) return activeCard.roleLabel.trim()
    if (activeCard.kind === 'approval') return '权限审批'
    if (activeCard.source === 'Orca') return '主会话'
    return activeCard.tool || activeCard.source
  }, [activeCard])

  const showChannelBadge = activeCard.kind === 'questions' || Boolean(activeCard.replyMode)
  const pressPose = useMemo(
    () => (busy || !accepting || reducedMotion ? undefined : motionPreset.buttonTap),
    [busy, accepting, reducedMotion, motionPreset.buttonTap]
  )

  const details = useMemo(() => {
    try {
      const args = JSON.parse(activeCard.details)
      if (args && typeof args === 'object' && !Array.isArray(args)) {
        const field = ['command', 'cmd', 'patch'].find(
          (key) => typeof args[key] === 'string' && args[key].length
        )
        if (field) {
          const { [field]: operation, ...options } = args as Record<string, unknown>
          if (options.description === activeCard.title) delete options.description
          return Object.keys(options).length
            ? `${String(operation)}\n\n${JSON.stringify(options, null, 2)}`
            : String(operation)
        }
      }
    } catch {
      /* 原应用也可以提供非 JSON 的操作正文 */
    }
    return activeCard.details
  }, [activeCard])

  const armGuard = useCallback(() => {
    clearTimeout(guardTimerRef.current)
    setAccepting(false)
    guardTimerRef.current = setTimeout(() => {
      setAccepting(true)
    }, 350)
  }, [])

  const showInlineFeedback = useCallback((message: string) => {
    setInlineFeedback(message)
    clearTimeout(feedbackTimerRef.current)
    feedbackTimerRef.current = setTimeout(() => {
      setInlineFeedback('')
    }, 2200)
  }, [])

  function stepQueue(delta: number): void {
    if (resolvedItems.length <= 1) return
    setActiveIndex((idx) => stepQuestionIndex(idx, delta, resolvedItems.length))
  }

  useEffect(() => {
    armGuard()
  }, [activeCard.id, armGuard])

  useEffect(() => {
    if (rootRef.current && !reducedMotion) {
      const spec = motionPreset.popTransition
      gsap.fromTo(
        rootRef.current,
        { opacity: 0, y: 6, scale: 0.985 },
        { opacity: 1, y: 0, scale: 1, duration: spec.duration, ease: spec.ease, clearProps: 'transform' }
      )
    }
    return () => {
      clearTimeout(guardTimerRef.current)
      clearTimeout(feedbackTimerRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function submit(decision: ApprovalAnswer): void {
    if (!accepting || busy) return
    if (decision === 'allow') showInlineFeedback('已允许本次操作')
    else if (decision === 'deny') showInlineFeedback('已拒绝本次操作')
    onAnswer(activeCard.id, decision, {
      replyMode,
      worktreeSelector: activeCard.worktreeSelector ?? null,
      roleLabel: activeCard.roleLabel
    })
  }

  function submitQuestions(values: QuestionResponse[]): void {
    if (!accepting || busy) return
    const answersText = formatAnswersForClipboard(activeCard.questions ?? [], values)
    if (replyMode === 'jump-confirm') {
      void copyIslandText(answersText)
      showInlineFeedback('已复制答案并跳转项目')
    } else {
      showInlineFeedback(
        activeCard.roleLabel?.includes('子代理') ? '已回复 · 已唤醒子代理' : '已回复 · 已提交至会话'
      )
    }
    onAnswer(
      activeCard.id,
      { answers: values },
      {
        replyMode,
        answersText,
        worktreeSelector: activeCard.worktreeSelector ?? null,
        roleLabel: activeCard.roleLabel
      }
    )
  }

  async function openAgentAndDismiss(): Promise<void> {
    if (!accepting || busy) return
    try {
      if (onFocusAgent) {
        onFocusAgent(activeCard)
      } else {
        await focusAgentWindow({
          source: activeCard.source,
          worktreeSelector: activeCard.worktreeSelector ?? null,
          projectName: activeCard.projectName || null
        })
      }
    } catch {
      /* 切窗失败仍关闭提醒卡 */
    }
    submit('delegate')
  }

  const showSummary =
    activeCard.kind !== 'questions' ||
    activeCard.questions?.length !== 1 ||
    Boolean(activeCard.context)

  return (
    <section
      ref={rootRef}
      className={`approval flex flex-col text-ink${embedded ? ' gap-2 rounded-card border border-line bg-surface-2 p-2.5' : ' gap-2.5'}`}
      aria-label={activeCard.title}
      aria-busy={busy}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault()
      }}
    >
      <header className={`prompt-header flex items-center justify-between gap-2 border-b border-line${embedded ? ' pb-1.5' : ' pb-2'}`}>
        <div className="header-main flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <strong className="project-name max-w-[180px] truncate text-body font-semibold text-ink">{projectTitle}</strong>
          <span className="role-badge rounded-chip bg-surface-3 px-1.5 py-[1px] text-meta font-medium text-ink-2">{roleText}</span>
          {showChannelBadge && (
            <span
              className={`channel-badge rounded-chip px-1.5 py-[1px] text-meta font-medium ${replyMode === 'jump-confirm' ? 'is-jump bg-warning-weak text-warning' : 'is-direct bg-success-weak text-success'}`}
            >
              {replyMode === 'jump-confirm' ? '跳转确认' : '直点即回'}
            </span>
          )}
          {activeCard.tool && activeCard.tool !== roleText && (
            <span className="tool-label rounded-chip border border-line bg-surface-2 px-1.5 py-[1px] font-mono text-meta text-ink-2">{activeCard.tool}</span>
          )}
        </div>

        <div className="header-controls flex flex-none items-center gap-1.5">
          {resolvedItems.length > 1 ? (
            <div className="queue-nav inline-flex items-center gap-1 rounded-chip border border-line bg-surface-2 p-0.5" role="group" aria-label="切换待处理请求">
              <button
                type="button"
                className="nav-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40"
                title="上一条"
                aria-label="上一条请求"
                onClick={() => stepQueue(-1)}
              >
                <Icon name="back" size={12} />
              </button>
              <span className="queue-counter px-1 font-mono text-meta text-ink-2 tabular-nums">
                {activeIndex + 1} / {resolvedItems.length}
              </span>
              <button
                type="button"
                className="nav-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-40"
                title="下一条"
                aria-label="下一条请求"
                onClick={() => stepQueue(1)}
              >
                <Icon name="chevron-right" size={12} />
              </button>
            </div>
          ) : (
            displayCount > 1 && <small className="pending-count rounded-chip bg-warning-weak px-1.5 py-0.5 text-meta font-medium text-warning">共 {displayCount} 项</small>
          )}
          {!embedded && onClose && (
            <button
              type="button"
              className="nav-icon-btn inline-flex h-6 w-6 items-center justify-center rounded-chip text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink"
              title="收起为胶囊轻提示"
              aria-label="收起提问面板"
              onClick={onClose}
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      </header>

      {inlineFeedback && (
        <div className="inline-feedback rounded-chip border border-accent/25 bg-accent-weak px-2.5 py-1.5 text-xs text-accent" role="status">
          <Icon name="check" size={13} />
          <span>{inlineFeedback}</span>
        </div>
      )}

      {showSummary && (
        <div className="request-summary scroll-y max-h-[120px] overflow-y-auto rounded-card border border-line bg-surface-2 px-3 py-2 text-body leading-relaxed text-ink">
          {(activeCard.kind !== 'questions' || activeCard.questions?.length !== 1) && (
            <h2>{activeCard.title}</h2>
          )}
          {activeCard.context && <p className="context mt-1 text-ctrl text-ink-2">{activeCard.context}</p>}
        </div>
      )}

      {activeCard.kind === 'questions' && activeCard.questions ? (
        <QuestionForm
          key={activeCard.id}
          questions={activeCard.questions}
          source={activeCard.source}
          replyMode={replyMode}
          disabled={busy || !accepting}
          onSubmit={submitQuestions}
          onDelegate={() => submit('delegate')}
        />
      ) : activeCard.kind === 'notice' ? (
        <div className="approval-body notice scroll-y max-h-[160px] overflow-y-auto rounded-card border border-line bg-surface-2 px-3 py-2.5 text-body leading-relaxed text-ink" role="region" tabIndex={0} aria-label="提问内容">
          {activeCard.details}
        </div>
      ) : (
        <pre className="approval-body scroll-y m-0 max-h-[160px] overflow-y-auto whitespace-pre-wrap break-words rounded-card border border-line bg-well px-3 py-2 font-mono text-ctrl leading-relaxed text-ink" tabIndex={0} aria-label="本次操作内容">
          {details}
        </pre>
      )}

      {activeCard.kind === 'notice' ? (
        <footer>
          <span className="context text-xs text-ink-2">
            {activeCard.source === 'Orca'
              ? '可在 Orca 窗口中继续处理'
              : `可在 ${activeCard.source} 对话中回答`}
          </span>
          <PressButton
            pressPose={pressPose}
            type="button"
            disabled={busy || !accepting}
            onClick={() => submit('delegate')}
          >
            知道了
          </PressButton>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="allow inline-flex h-8 items-center justify-center gap-1.5 rounded-tile bg-accent px-3.5 text-xs font-semibold text-accent-text transition-colors hover:bg-accent-hover disabled:opacity-45"
            disabled={busy || !accepting}
            onClick={() => void openAgentAndDismiss()}
          >
            <Icon name="external" size={14} />
            唤出 {activeCard.source}
          </PressButton>
        </footer>
      ) : activeCard.kind === 'approval' ? (
        <footer>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="delegate inline-flex h-8 items-center justify-center gap-1.5 rounded-tile border border-line bg-surface-2 px-3 text-xs font-medium text-ink transition-colors hover:bg-surface-3 disabled:opacity-45"
            disabled={busy || !accepting}
            onClick={() => submit('delegate')}
          >
            回原应用审批
          </PressButton>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="deny inline-flex h-8 items-center justify-center gap-1.5 rounded-tile border border-danger/35 bg-danger-weak px-3 text-xs font-medium text-danger transition-colors hover:bg-danger/15 disabled:opacity-45"
            disabled={busy || !accepting}
            onClick={() => submit('deny')}
          >
            <Icon name="close" size={15} />
            拒绝本次
          </PressButton>
          <PressButton
            pressPose={pressPose}
            type="button"
            className="allow inline-flex h-8 items-center justify-center gap-1.5 rounded-tile bg-accent px-3.5 text-xs font-semibold text-accent-text transition-colors hover:bg-accent-hover disabled:opacity-45"
            disabled={busy || !accepting}
            onClick={() => submit('allow')}
          >
            <Icon name="check" size={15} />
            允许本次
          </PressButton>
        </footer>
      ) : null}
    </section>
  )
}
