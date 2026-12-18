import { useMemo, useState } from 'react'
import type { ButtonHTMLAttributes, FormEvent } from 'react'
import Icon from '@/components/Icon'
import { useGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { useActiveMotionPreset, useHubStore } from '@/store'
import type { ApprovalCard, IslandQuestion, QuestionResponse } from './useApprovals'
import './styles/island-subcomponents.css'

export interface QuestionFormProps {
  questions: IslandQuestion[]
  source: ApprovalCard['source']
  replyMode?: 'direct' | 'jump-confirm'
  disabled: boolean
  onSubmit: (answers: QuestionResponse[]) => void
  onDelegate: () => void
}

interface QuestionDraft {
  selected: string[]
  text: string
  skipped: boolean
}

function isRecommendedOption(option: IslandQuestion['options'][number]): boolean {
  if (option.recommended) return true
  return /(Recommended|（推荐）|\(推荐\))/i.test(`${option.label} ${option.description ?? ''}`)
}

function isDraftDone(draft: QuestionDraft | undefined): boolean {
  return Boolean(draft && (draft.skipped || draft.selected.length > 0 || draft.text.trim().length > 0))
}

interface PressButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  pressPose?: GsapPose
}

function PressButton({ pressPose, ...rest }: PressButtonProps) {
  const ref = useGsapPress<HTMLButtonElement>(pressPose)
  return <button ref={ref} {...rest} />
}

/**
 * 灵动岛内嵌提问直答表单：
 * - 单题单选点击选项即刻触发提交（直点即回 / 复制并跳转），免二次确认；
 * - 多题分步展示紧凑题号切换条，单选后自动推进至下一未答题；
 * - 自动识别推荐选项并突出徽标与边框；支持单行自定义输入与 Enter 快捷提交。
 */
export default function QuestionForm({
  questions,
  replyMode,
  disabled,
  onSubmit,
  onDelegate
}: QuestionFormProps) {
  const reducedMotion = useHubStore((s) => s.ui.islandReducedMotion)
  const motionPreset = useActiveMotionPreset()

  // 父组件以请求 ID 作为 key；每张新卡从空白作答状态起步
  const [drafts, setDrafts] = useState<QuestionDraft[]>(() =>
    questions.map(() => ({ selected: [], text: '', skipped: false }))
  )
  const [activeIndex, setActiveIndex] = useState(0)

  const activeQuestion = questions[activeIndex] ?? questions[0]
  const activeDraft = drafts[activeIndex] ?? drafts[0]
  const isJumpConfirm = replyMode === 'jump-confirm'
  const pressPose = useMemo(
    () => (disabled || reducedMotion ? undefined : motionPreset.buttonTap),
    [disabled, reducedMotion, motionPreset.buttonTap]
  )

  const completed = useMemo(
    () => questions.filter((_, i) => isDraftDone(drafts[i])).length,
    [questions, drafts]
  )
  const ready = questions.length > 0 && completed === questions.length

  function findNextPendingIndex(list: QuestionDraft[], fromIndex: number): number | null {
    for (let i = fromIndex + 1; i < questions.length; i++) {
      if (!isDraftDone(list[i])) return i
    }
    for (let i = 0; i < fromIndex; i++) {
      if (!isDraftDone(list[i])) return i
    }
    return null
  }

  function submitDrafts(list: QuestionDraft[]): void {
    const allDone = questions.length > 0 && questions.every((_, i) => isDraftDone(list[i]))
    if (!allDone || disabled) return
    onSubmit(
      list.map((d, i) => ({
        id: questions[i].id,
        selected: [...d.selected],
        ...(d.text.trim() ? { custom: d.text.trim() } : {})
      }))
    )
  }

  function handleFormSubmit(e: FormEvent): void {
    e.preventDefault()
    submitDrafts(drafts)
  }

  function chooseOption(index: number, label: string): void {
    if (disabled) return
    const q = questions[index]
    const d = drafts[index]
    if (!q || !d) return

    const nextDrafts = drafts.map((item, i) => {
      if (i !== index) return item
      if (q.multiSelect) {
        const selected = item.selected.includes(label)
          ? item.selected.filter((v) => v !== label)
          : [...item.selected, label]
        return { ...item, skipped: false, selected }
      }
      return { selected: [label], text: '', skipped: false }
    })

    setDrafts(nextDrafts)

    if (!q.multiSelect) {
      if (questions.length === 1) {
        submitDrafts(nextDrafts)
        return
      }
      const next = findNextPendingIndex(nextDrafts, index)
      if (next !== null) setActiveIndex(next)
    }
  }

  function writeCustom(index: number, value: string): void {
    setDrafts((prev) =>
      prev.map((item, i) => {
        if (i !== index) return item
        const clearSelected = Boolean(value.trim()) && !questions[index]?.multiSelect
        return {
          ...item,
          text: value,
          skipped: false,
          selected: clearSelected ? [] : item.selected
        }
      })
    )
  }

  function handleCustomEnter(): void {
    if (disabled) return
    if (ready) {
      submitDrafts(drafts)
      return
    }
    if (questions.length > 1 && isDraftDone(drafts[activeIndex])) {
      const next = findNextPendingIndex(drafts, activeIndex)
      if (next !== null) setActiveIndex(next)
    }
  }

  function toggleSkip(index: number): void {
    if (disabled) return
    const current = drafts[index]
    if (!current) return
    const nextSkipped = !current.skipped
    const nextDrafts = drafts.map((item, i) =>
      i === index ? { selected: [], text: '', skipped: nextSkipped } : item
    )
    setDrafts(nextDrafts)
    if (nextSkipped && questions.length > 1) {
      const next = findNextPendingIndex(nextDrafts, index)
      if (next !== null) setActiveIndex(next)
    }
  }

  const primarySubmitText = isJumpConfirm
    ? '复制并跳转'
    : questions.length === 1 && !activeQuestion?.multiSelect
      ? '发送'
      : activeQuestion?.multiSelect && questions.length === 1
        ? '确认提交'
        : '提交回答'

  const showFooterPrimarySubmit =
    questions.length > 1 ? true : Boolean(activeQuestion?.multiSelect)

  return (
    <form className="question-form flex flex-col gap-2.5 text-ink" onSubmit={handleFormSubmit}>
      {questions.length > 1 && (
        <nav className="step-nav flex items-center justify-between gap-2" aria-label="问题步骤切换">
          <div className="step-pills flex flex-wrap items-center gap-1">
            {questions.map((q, idx) => {
              const done = isDraftDone(drafts[idx])
              const classes = ['step-pill inline-flex items-center gap-1 rounded-chip border border-line bg-surface-2 px-2 py-0.5 text-2xs font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink']
              if (activeIndex === idx) classes.push('is-active border-accent bg-accent text-accent-text')
              if (done) classes.push('is-done border-success/40 bg-success-weak text-success')
              return (
                <button
                  key={q.id}
                  type="button"
                  className={classes.join(' ')}
                  aria-current={activeIndex === idx ? 'step' : undefined}
                  onClick={() => setActiveIndex(idx)}
                >
                  <span>第 {idx + 1} 题</span>
                  {done && <Icon name="check" size={11} />}
                </button>
              )
            })}
          </div>
          <span className="step-counter flex-none font-mono text-2xs text-ink-3 tabular-nums">
            第 {activeIndex + 1}/{questions.length} 题
          </span>
        </nav>
      )}

      {activeQuestion && activeDraft && (
        <div className="question-stage scroll-y flex max-h-[260px] flex-col gap-2 overflow-y-auto pr-0.5">
          <div className="question-head flex items-center justify-between gap-2">
            <div className="question-tags flex flex-wrap items-center gap-1">
              {activeQuestion.header && <span className="q-tag rounded-chip bg-surface-3 px-1.5 py-[1px] text-2xs font-medium text-ink-2">{activeQuestion.header}</span>}
              {activeQuestion.options.length > 0 && (
                <span className="q-tag rounded-chip bg-accent-weak px-1.5 py-[1px] text-2xs font-medium text-accent">
                  {activeQuestion.multiSelect
                    ? '多选'
                    : questions.length === 1
                      ? '单选 · 点击即回'
                      : '单选'}
                </span>
              )}
            </div>
            {questions.length > 1 && !activeQuestion.fixed && (
              <button
                type="button"
                className={`skip-inline-btn rounded-chip border border-line px-2 py-0.5 text-2xs font-medium transition-colors hover:bg-surface-3 ${activeDraft.skipped ? 'is-active border-warning/40 bg-warning-weak text-warning' : 'bg-surface-2 text-ink-2'}`}
                disabled={disabled}
                onClick={() => toggleSkip(activeIndex)}
              >
                {activeDraft.skipped ? '已跳过' : '跳过此题'}
              </button>
            )}
          </div>

          <h3 className="question-title m-0 text-sm font-semibold leading-snug text-ink">{activeQuestion.question}</h3>
          {activeQuestion.detail && <p className="question-detail m-0 text-xs leading-relaxed text-ink-2">{activeQuestion.detail}</p>}

          {activeQuestion.options.length > 0 && (
            <div
              className="options-list flex flex-col gap-1.5"
              role={activeQuestion.multiSelect ? 'group' : 'radiogroup'}
            >
              {activeQuestion.options.map((option) => {
                const selected = activeDraft.selected.includes(option.label)
                const recommended = isRecommendedOption(option)
                const classes = ['option-btn flex w-full items-start gap-2 rounded-tile border border-line bg-surface-2 px-2.5 py-2 text-left text-ink transition-colors hover:border-line-strong hover:bg-surface-3 disabled:opacity-50']
                if (selected) classes.push('is-selected border-accent bg-accent-weak')
                if (recommended) classes.push('is-recommended')
                return (
                  <PressButton
                    key={option.label}
                    pressPose={pressPose}
                    type="button"
                    className={classes.join(' ')}
                    aria-pressed={selected}
                    disabled={disabled}
                    onClick={() => chooseOption(activeIndex, option.label)}
                  >
                    <span
                      className={`option-indicator mt-0.5 inline-flex h-4 w-4 flex-none items-center justify-center border border-line-strong bg-surface text-accent ${activeQuestion.multiSelect ? 'is-multi rounded-[4px]' : 'rounded-full'}`}
                      aria-hidden="true"
                    >
                      {selected && <Icon name="check" size={11} />}
                    </span>
                    <span className="option-content flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="option-title-row flex items-center gap-1.5">
                        <strong className="option-label text-xs font-semibold text-ink">{option.label}</strong>
                        {recommended && <span className="rec-badge rounded-chip bg-accent-weak px-1.5 py-[1px] text-2xs font-medium text-accent">推荐</span>}
                      </span>
                      {option.description && (
                        <small className="option-desc text-2xs leading-snug text-ink-2">{option.description}</small>
                      )}
                    </span>
                  </PressButton>
                )
              })}
            </div>
          )}

          {!activeQuestion.fixed && (
            <div className="custom-reply-row flex items-center gap-1.5 pt-0.5">
              <input
                type="text"
                className="custom-input h-8 min-w-0 flex-1 rounded-tile border border-line bg-surface px-2.5 text-xs text-ink outline-none placeholder:text-ink-3 focus:border-accent"
                value={activeDraft.text}
                disabled={disabled}
                aria-label={`${activeQuestion.question}，自定义回答`}
                placeholder={
                  activeQuestion.options.length ? '或输入自定义回答…' : '输入回答并回车发送…'
                }
                onChange={(e) => writeCustom(activeIndex, e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleCustomEnter()
                  }
                }}
              />
              {questions.length === 1 && !activeQuestion.multiSelect && (
                <PressButton
                  pressPose={pressPose}
                  type="button"
                  className="inline-send-btn inline-flex h-8 flex-none items-center gap-1 rounded-tile bg-accent px-2.5 text-xs font-medium text-accent-text transition-colors hover:bg-accent-hover disabled:opacity-45"
                  disabled={disabled || (!activeDraft.text.trim() && !activeDraft.selected.length)}
                  onClick={() => submitDrafts(drafts)}
                >
                  <span>{isJumpConfirm ? '复制并跳转' : '发送'}</span>
                </PressButton>
              )}
            </div>
          )}
        </div>
      )}

      <footer className="form-footer flex items-center justify-between gap-2 border-t border-line pt-2">
        <PressButton
          pressPose={pressPose}
          type="button"
          className="delegate-btn inline-flex h-8 items-center gap-1 rounded-tile border border-line bg-surface-2 px-2.5 text-xs font-medium text-ink-2 transition-colors hover:bg-surface-3 hover:text-ink disabled:opacity-45"
          disabled={disabled}
          onClick={onDelegate}
        >
          跳过 / 回原应用处理
        </PressButton>
        {questions.length > 1 && (
          <span className="progress-text text-2xs text-ink-3">
            已答 {completed}/{questions.length}
          </span>
        )}
        {showFooterPrimarySubmit && (
          <PressButton
            pressPose={pressPose}
            type="submit"
            className="submit-btn inline-flex h-8 items-center gap-1.5 rounded-tile bg-accent px-3.5 text-xs font-semibold text-accent-text transition-colors hover:bg-accent-hover disabled:opacity-45"
            disabled={disabled || !ready}
          >
            {primarySubmitText}
          </PressButton>
        )}
      </footer>
    </form>
  )
}
