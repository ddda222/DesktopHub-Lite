/**
 * 手动快速补记/编辑消费记录内联紧凑表单（微信 / 支付宝 / 现金 / 银行卡 / 其他）。
 * 零独立弹窗、零页面跳转，全部复用 UiButton / ThemedSelect / v3 Token。
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Icon from '@/components/Icon'
import { ThemedSelect } from '@/components/ThemedSelect'
import { UiButton } from '@/components/UiButton'
import { getTodayDateKey, validateManualExpenseInput } from './expenseAnalytics'
import {
  MANUAL_EXPENSE_CHANNELS,
  MANUAL_EXPENSE_CURRENCIES,
  type ExpenseRecord
} from './types'

export interface ExpenseManualFormValues {
  date: string
  time: string | null
  merchant: string
  amountCents: number
  currency: string
  channel: string
  category: string | null
  note: string | null
}

export interface ExpenseManualFormProps {
  categories: string[]
  editingRecord?: ExpenseRecord | null
  submitting?: boolean
  onSubmit: (values: ExpenseManualFormValues, editingId: string | null) => Promise<void>
  onCancel: () => void
}

function centsToPlainYuan(cents: number): string {
  const neg = cents < 0
  const abs = Math.abs(cents)
  const str = `${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
  return `${neg ? '-' : ''}${str}`
}

export default function ExpenseManualForm({
  categories,
  editingRecord = null,
  submitting = false,
  onSubmit,
  onCancel
}: ExpenseManualFormProps) {
  const [date, setDate] = useState(() => editingRecord?.date ?? getTodayDateKey())
  const [merchant, setMerchant] = useState(() => editingRecord?.merchant ?? '')
  const [amountYuan, setAmountYuan] = useState(() =>
    editingRecord ? centsToPlainYuan(editingRecord.amountCents) : ''
  )
  const [currency, setCurrency] = useState(() => editingRecord?.currency ?? 'CNY')
  const [channel, setChannel] = useState<string>(() => editingRecord?.channel || '微信')
  const [category, setCategory] = useState<string>(() => editingRecord?.category ?? '')
  const [note, setNote] = useState(() => editingRecord?.note ?? '')
  const [error, setError] = useState<string | null>(null)
  const amountRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    setDate(editingRecord?.date ?? getTodayDateKey())
    setMerchant(editingRecord?.merchant ?? '')
    setAmountYuan(editingRecord ? centsToPlainYuan(editingRecord.amountCents) : '')
    setCurrency(editingRecord?.currency ?? 'CNY')
    setChannel(editingRecord?.channel || '微信')
    setCategory(editingRecord?.category ?? '')
    setNote(editingRecord?.note ?? '')
    setError(null)
    amountRef.current?.focus()
  }, [editingRecord])

  const currencyOptions = useMemo(
    () => MANUAL_EXPENSE_CURRENCIES.map((code) => ({ value: code, label: code })),
    []
  )

  const categoryOptions = useMemo(
    () => [
      { value: '', label: '未分类' },
      ...categories.map((cat) => ({ value: cat, label: cat }))
    ],
    [categories]
  )

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    const check = validateManualExpenseInput({
      date,
      time: editingRecord?.time ?? undefined,
      merchant,
      amountYuan,
      currency,
      channel,
      category: category || null,
      note
    })
    if (!check.ok) {
      setError(check.error)
      return
    }
    setError(null)
    await onSubmit(check.value, editingRecord?.id ?? null)
  }

  return (
    <form
      className="lg-glass-card flex flex-none flex-col gap-1.5 rounded-card px-3 py-2"
      onSubmit={(e) => void handleSubmit(e)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      {/* 第 1 行：金额 + 币种 + 商户/项目 + 日期 */}
      <div className="flex flex-wrap items-center gap-1.5 min-w-0">
        <input
          ref={amountRef}
          type="text"
          inputMode="decimal"
          value={amountYuan}
          onChange={(e) => {
            setAmountYuan(e.target.value)
            if (error) setError(null)
          }}
          placeholder="金额（负数退）"
          aria-label="消费金额"
          className="expenses-input w-[96px] flex-none font-mono tabular-nums"
        />
        <div className="w-[68px] flex-none">
          <ThemedSelect
            value={currency}
            options={currencyOptions}
            onChange={(val) => setCurrency(String(val))}
            ariaLabel="币种"
            size="xs"
            className="w-full"
          />
        </div>
        <input
          type="text"
          value={merchant}
          maxLength={120}
          onChange={(e) => {
            setMerchant(e.target.value)
            if (error) setError(null)
          }}
          placeholder="商户或消费项目"
          aria-label="商户或消费项目"
          className="expenses-input min-w-[112px] flex-1"
        />
        <input
          type="date"
          value={date}
          onChange={(e) => {
            setDate(e.target.value)
            if (error) setError(null)
          }}
          aria-label="消费日期"
          className="expenses-input w-[114px] flex-none font-mono tabular-nums"
        />
      </div>

      {/* 第 2 行：分类 + 可选备注 */}
      <div className="flex items-center gap-1.5 min-w-0">
        <div className="w-[104px] flex-none">
          <ThemedSelect
            value={category}
            options={categoryOptions}
            onChange={(val) => setCategory(String(val))}
            ariaLabel="消费分类"
            size="xs"
            placeholder="分类"
            className="w-full"
          />
        </div>
        <input
          type="text"
          value={note}
          maxLength={200}
          onChange={(e) => setNote(e.target.value)}
          placeholder="备注（可选）"
          aria-label="备注"
          className="expenses-input min-w-0 flex-1"
        />
      </div>

      {/* 第 3 行：渠道胶囊 + 取消/保存 */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 min-w-0">
        <div className="flex flex-wrap items-center gap-1" role="group" aria-label="支付渠道">
          {MANUAL_EXPENSE_CHANNELS.map((ch) => (
            <UiButton
              key={ch}
              variant="secondary"
              size="sm"
              pill
              active={channel === ch}
              onClick={() => setChannel(ch)}
            >
              {ch}
            </UiButton>
          ))}
        </div>

        <div className="flex flex-none items-center gap-1">
          <UiButton variant="ghost" size="sm" type="button" onClick={onCancel}>
            取消
          </UiButton>
          <UiButton
            variant="primary"
            size="sm"
            type="submit"
            disabled={submitting}
            leadingIcon={!submitting ? <Icon name="check" size={12} stroke={2} /> : undefined}
          >
            {submitting ? '保存中…' : editingRecord ? '更新' : '保存'}
          </UiButton>
        </div>
      </div>

      {error && (
        <span role="alert" className="text-[10px] text-[var(--danger-text,var(--danger))]">
          {error}
        </span>
      )}
    </form>
  )
}
