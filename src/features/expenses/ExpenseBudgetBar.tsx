/**
 * 月度预算进度条与就地内联编辑组件：
 * - 未设预算时仅显示极简 `设月预算` 触发按钮；
 * - 已设预算时展示已用/预算/百分比与细进度条（<85% 正常、85%–100% 琥珀、>100% 红线超支）；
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
  /** 为 true 时未设预算且非编辑态返回 null，由父级 KPI 第 1 行内嵌按钮触发 */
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
    setDraft(budgetCents !== null && budgetCents > 0 ? (budgetCents / 100).toFixed(2).replace(/\.00$/, '') : '')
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
        className="flex flex-wrap items-center gap-1.5 border-t border-line pt-1.5"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <label htmlFor="expenses-budget-input" className="text-[10px] text-ink-2 whitespace-nowrap">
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
      <div className="flex items-center justify-end border-t border-line pt-1">
        <UiButton variant="ghost" size="sm" onClick={openEditor}>
          设月预算
        </UiButton>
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
    <div className="flex items-center gap-2 border-t border-line pt-1.5 min-w-0">
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center gap-2 rounded-inner border-0 bg-transparent p-0 text-left cursor-pointer focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]"
        aria-label="修改月度预算"
        onClick={openEditor}
      >
        <span className="flex-none font-mono text-[10px] text-ink-2 tabular-nums whitespace-nowrap">
          {formatCnyCompact(progress.spentCents)} / {formatCnyCompact(progress.budgetCents)}
        </span>
        <span className="expenses-budget-track min-w-[40px] flex-1" aria-hidden="true">
          <span
            className={`expenses-budget-fill block is-${progress.status}`}
            style={{ width: `${progress.fillPercent}%` }}
          />
        </span>
        <span className={`flex-none font-mono text-[10px] font-medium tabular-nums whitespace-nowrap ${textTone}`}>
          {progress.percent.toFixed(0)}%
          {progress.status === 'over' ? ` 超支 ${formatCnyCompact(progress.overCents)}` : ''}
        </span>
      </button>
      <UiButton
        variant="ghost"
        size="sm"
        iconOnly
        aria-label="编辑月度预算"
        onClick={openEditor}
      >
        <Icon name="edit" size={11} stroke={1.85} />
      </UiButton>
    </div>
  )
}
