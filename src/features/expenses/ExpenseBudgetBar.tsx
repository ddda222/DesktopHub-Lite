/**
 * 月度预算细线（抬头大数字下方 2px 进度线 + 行尾百分比 / 剩余或超支）与就地单行编辑：
 * - <85% 强调色、85%–100% 琥珀、>100% 危险色；点击整行进入编辑；
 * - 编辑态为一条字段行：「月预算 [元] 保存 · 清空 ×」，Enter 保存、Esc 取消（阻止冒泡，不关灵动岛）。
 */
import { useEffect, useRef, useState, type FormEvent } from 'react'
import Icon from '@/components/Icon'
import { QuietRowButton } from '@/components/quiet/QuietRow'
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
  /** 为 true 时未设预算且非编辑态返回 null，由父级抬头内嵌按钮触发 */
  hideEmptyTrigger?: boolean
  onSave: (cents: number | null) => Promise<void>
}

function budgetDraftOf(cents: number | null): string {
  return cents !== null && cents > 0 ? (cents / 100).toFixed(2).replace(/\.00$/, '') : ''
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
      setDraft(budgetDraftOf(budgetCentsRef.current))
      setError(null)
    }
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [isEditing])

  const openEditor = () => {
    setDraft(budgetDraftOf(budgetCents))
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
        className="expenses-budget-edit"
        onSubmit={(e) => void handleSubmit(e)}
        onKeyDown={(e) => {
          // 焦点在输入框或保存 / 清空 / × 任一按钮上，Esc 都只退出预算编辑
          if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            updateEditing(false)
            setError(null)
          }
        }}
      >
        <label htmlFor="expenses-budget-input" className="expenses-budget-label">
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
          placeholder="元，留空清空"
          aria-label="月度预算金额（人民币元）"
          aria-invalid={error ? true : undefined}
          className="expenses-input expenses-budget-input font-mono tabular-nums"
        />
        <QuietRowButton type="submit" disabled={saving}>
          {saving ? '保存中…' : '保存'}
        </QuietRowButton>
        {budgetCents !== null && (
          <QuietRowButton type="button" disabled={saving} onClick={() => void handleClear()}>
            清空
          </QuietRowButton>
        )}
        <QuietRowButton
          type="button"
          icon="close"
          iconOnly
          aria-label="取消编辑月预算"
          onClick={() => {
            updateEditing(false)
            setError(null)
          }}
        />
        {error && (
          <span role="alert" className="expenses-budget-error">
            {error}
          </span>
        )}
      </form>
    )
  }

  if (!progress) {
    if (hideEmptyTrigger) return null
    return (
      <div className="flex items-center justify-end">
        <button type="button" className="dhl-live-trigger" onClick={openEditor}>
          设月预算
        </button>
      </div>
    )
  }

  const tail =
    progress.status === 'over'
      ? `超支 ${formatCnyCompact(progress.overCents)}`
      : `剩 ${formatCnyCompact(progress.remainingCents)}`

  return (
    <button
      type="button"
      className="expenses-budget-line"
      data-status={progress.status}
      aria-label={`月预算 ${formatCnyCompact(progress.budgetCents)}，已用 ${progress.percent.toFixed(0)}%，点击修改`}
      onClick={openEditor}
    >
      <span className="expenses-budget-track" aria-hidden="true">
        <span
          className={`expenses-budget-fill block is-${progress.status}`}
          style={{ transform: `scaleX(${Math.min(100, progress.fillPercent) / 100})` }}
        />
      </span>
      <span className="expenses-budget-text tabular-nums">
        {progress.percent.toFixed(0)}% · {tail}
      </span>
      <Icon name="edit" size={11} className="expenses-budget-edit-icon" />
    </button>
  )
}
