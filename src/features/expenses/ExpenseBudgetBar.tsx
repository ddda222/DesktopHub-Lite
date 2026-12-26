/**
 * 月度预算 3px 活体进度条与就地内联编辑组件：
 * - 无外框轻排版，底部 3px 可点进度条（<85% 强调色、85%–100% 琥珀、>100% 红线超支）；
 * - 点击就地内联输入金额（人民币元），回车保存、Esc 取消、可清空。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import Icon from '@/components/Icon'
import { UiButton } from '@/components/UiButton'
import {
  computeBudgetProgress,
  formatCnyCompact,
  validateBudgetInput
} from './expenseAnalytics'

export interface ExpenseBudgetBarProps {
  spentCents: number
  budgetCents: number | null
  saving?: boolean
  editing?: boolean
  onEditingChange?: (editing: boolean) => void
  /** 为 true 时未设预算且非编辑态返回 null，由父级 KPI 行内嵌按钮触发 */
  hideEmptyTrigger?: boolean
  onSave: (cents: number | null) => Promise<void>
}

export default function ExpenseBudgetBar({
  spentCents,
  budgetCents,
  saving = false,
  editing,
  onEditingChange,
  hideEmptyTrigger = false,
  onSave
}: ExpenseBudgetBarProps) {
  const [internalEditing, setInternalEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const prevEditingRef = useRef(false)
  const budgetCentsRef = useRef(budgetCents)
  budgetCentsRef.current = budgetCents

  const isEditing = editing ?? internalEditing
  const updateEditing = (next: boolean) => {
    setInternalEditing(next)
    onEditingChange?.(next)
  }

  const progress = computeBudgetProgress(spentCents, budgetCents)

  useEffect(() => {
    const enteringEdit = isEditing && !prevEditingRef.current
    prevEditingRef.current = isEditing
    if (!isEditing) return
    if (enteringEdit) {
      const currentBudget = budgetCentsRef.current
      setDraft(
        currentBudget !== null && currentBudget > 0
          ? (currentBudget / 100).toFixed(2).replace(/\.00$/, '')
          : ''
      )
      setError(null)
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [isEditing])

  const openEditor = () => {
    setDraft(
      budgetCents !== null && budgetCents > 0
        ? (budgetCents / 100).toFixed(2).replace(/\.00$/, '')
        : ''
    )
    setError(null)
    updateEditing(true)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const check = validateBudgetInput(draft)
    if (!check.ok) {
      setError(check.error)
      return
    }
    setError(null)
    await onSave(check.cents)
    updateEditing(false)
  }

  const handleClear = async () => {
    setError(null)
    await onSave(null)
    updateEditing(false)
  }

  if (isEditing) {
    return (
      <form
        className="flex flex-wrap items-center gap-1.5 pt-1"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <label htmlFor="expenses-budget-input" className="text-[11px] text-ink-2 whitespace-nowrap">
          月预算
        </label>
        <input
          id="expenses-budget-input"
          ref={inputRef}
          type="text"
          inputMode="decimal"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            if (error) setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              updateEditing(false)
              setError(null)
            }
          }}
          placeholder="元（留空清空）"
          aria-label="月度预算金额（人民币元）"
          className="expenses-input w-[112px] font-mono tabular-nums"
        />
        <UiButton variant="primary" size="sm" type="submit" disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </UiButton>
        {budgetCents !== null && (
          <UiButton
            variant="ghost"
            size="sm"
            type="button"
            disabled={saving}
            onClick={() => void handleClear()}
          >
            清空
          </UiButton>
        )}
        <UiButton
          variant="ghost"
          size="sm"
          iconOnly
          type="button"
          aria-label="取消编辑月预算"
          onClick={() => {
            updateEditing(false)
            setError(null)
          }}
        >
          <Icon name="close" size={11} stroke={2} />
        </UiButton>
        {error && (
          <span role="alert" className="w-full text-[10px] text-[var(--danger-text,var(--danger))]">
            {error}
          </span>
        )}
      </form>
    )
  }

  if (!progress) {
    if (hideEmptyTrigger) return null
    return (
      <div className="flex items-center justify-end pt-1">
        <button type="button" className="dhl-btn-verb text-[11px]" onClick={openEditor}>
          设月预算
        </button>
      </div>
    )
  }

  const textTone =
    progress.status === 'over'
      ? 'text-[var(--danger-text,var(--danger))]'
      : progress.status === 'warning'
        ? 'text-warning'
        : 'text-ink-2'

  return (
    <button
      type="button"
      className="group flex w-full flex-col gap-1 rounded-inner border-0 bg-transparent px-0 py-0.5 text-left cursor-pointer transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
      aria-label="点击修改月度预算"
      onClick={openEditor}
    >
      <span className="flex w-full items-center justify-between gap-2 text-[10.5px] font-mono tabular-nums">
        <span className="text-ink-3">
          预算 {formatCnyCompact(progress.spentCents)} / {formatCnyCompact(progress.budgetCents)}
        </span>
        <span className={`font-medium ${textTone}`}>
          {progress.percent.toFixed(0)}%
          {progress.status === 'over' ? ` · 超支 ${formatCnyCompact(progress.overCents)}` : ''}
        </span>
      </span>
      <span className="expenses-budget-track w-full" aria-hidden="true">
        <span
          className={`expenses-budget-fill block is-${progress.status}`}
          style={{ width: `${progress.fillPercent}%` }}
        />
      </span>
    </button>
  )
}
