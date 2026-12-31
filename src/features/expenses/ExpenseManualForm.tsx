/**
 * 手动补记 / 编辑消费记录：放在预览侧板里的字段行表单（金额·币种 / 商户 / 日期 / 分类 / 备注 + 渠道胶囊）。
 * 提交按钮是侧板底栏主动作（经 formRef.requestSubmit 触发），校验错误交给宿主写进侧板 status。
 * Enter 提交；Esc 关闭表单并阻止冒泡（不关灵动岛）。
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type RefObject } from 'react'
import { QuietField, QuietFields, QuietPill, QuietPillRow } from '@/components/quiet/QuietPreviewSheet'
import { ThemedSelect } from '@/components/ThemedSelect'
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
  formRef: RefObject<HTMLFormElement | null>
  onSubmit: (values: ExpenseManualFormValues, editingId: string | null) => Promise<void>
  onCancel: () => void
  /** 校验错误（null 表示清除） */
  onError: (message: string | null) => void
  /** 当前错误（校验或保存失败），显示在字段下方 */
  error?: string | null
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
  formRef,
  onSubmit,
  onCancel,
  onError,
  error = null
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
  const [invalid, setInvalid] = useState(false)
  const amountRef = useRef<HTMLInputElement | null>(null)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  useEffect(() => {
    setDate(editingRecord?.date ?? getTodayDateKey())
    setMerchant(editingRecord?.merchant ?? '')
    setAmountYuan(editingRecord ? centsToPlainYuan(editingRecord.amountCents) : '')
    setCurrency(editingRecord?.currency ?? 'CNY')
    setChannel(editingRecord?.channel || '微信')
    setCategory(editingRecord?.category ?? '')
    setNote(editingRecord?.note ?? '')
    setInvalid(false)
    onErrorRef.current(null)
    amountRef.current?.focus({ preventScroll: true })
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

  // 校验错误与保存失败（由宿主写入）都在继续输入时清除
  const clearError = () => {
    if (invalid) setInvalid(false)
    if (error) onError(null)
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (submitting) return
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
      setInvalid(true)
      onError(check.error)
      return
    }
    setInvalid(false)
    onError(null)
    await onSubmit(check.value, editingRecord?.id ?? null)
  }

  return (
    <form
      ref={formRef}
      className="expenses-manual-form"
      data-dhl-part="expenses-manual-form"
      noValidate
      onSubmit={(e) => void handleSubmit(e)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          onCancel()
        }
      }}
    >
      {/* 隐式提交：任一输入框里按 Enter 即保存 */}
      <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
      <QuietFields className="expenses-fields">
        <QuietField
          label="金额"
          variant="num"
          value={
            <span className="expenses-field-pair">
              <input
                ref={amountRef}
                type="text"
                inputMode="decimal"
                value={amountYuan}
                onChange={(e) => {
                  setAmountYuan(e.target.value)
                  clearError()
                }}
                placeholder="负数为退款"
                aria-label="消费金额"
                aria-invalid={invalid || undefined}
                className="expenses-field-input font-mono tabular-nums"
              />
              <span className="expenses-field-select">
                <ThemedSelect
                  value={currency}
                  options={currencyOptions}
                  onChange={(val) => {
                    setCurrency(String(val))
                    clearError()
                  }}
                  ariaLabel="币种"
                  size="xs"
                  variant="ghost"
                  className="w-full"
                />
              </span>
            </span>
          }
        />
        <QuietField
          label="商户"
          value={
            <input
              type="text"
              value={merchant}
              maxLength={120}
              onChange={(e) => {
                setMerchant(e.target.value)
                clearError()
              }}
              placeholder="商户或消费项目"
              aria-label="商户或消费项目"
              className="expenses-field-input"
            />
          }
        />
        <QuietField
          label="日期"
          variant="num"
          value={
            <input
              type="date"
              value={date}
              onChange={(e) => {
                setDate(e.target.value)
                clearError()
              }}
              aria-label="消费日期"
              className="expenses-field-input font-mono tabular-nums"
            />
          }
        />
        <QuietField
          label="分类"
          value={
            <ThemedSelect
              value={category}
              options={categoryOptions}
              onChange={(val) => {
                setCategory(String(val))
                clearError()
              }}
              ariaLabel="消费分类"
              size="xs"
              variant="ghost"
              placeholder="分类"
              className="w-full"
            />
          }
        />
        <QuietField
          label="备注"
          value={
            <input
              type="text"
              value={note}
              maxLength={200}
              onChange={(e) => {
                setNote(e.target.value)
                clearError()
              }}
              placeholder="可选"
              aria-label="备注"
              className="expenses-field-input"
            />
          }
        />
      </QuietFields>
      <div role="group" aria-label="支付渠道">
        <QuietPillRow>
          {MANUAL_EXPENSE_CHANNELS.map((ch) => (
            <QuietPill
              key={ch}
              accent={channel === ch}
              ariaLabel={channel === ch ? `支付渠道：${ch}（已选）` : `支付渠道：${ch}`}
              dataAttrs={{ 'data-expense-channel': ch, 'data-selected': channel === ch ? 'true' : 'false' }}
              onClick={() => {
                setChannel(ch)
                clearError()
              }}
            >
              {ch}
            </QuietPill>
          ))}
        </QuietPillRow>
      </div>
      {error ? (
        <p role="alert" className="expenses-form-error">
          {error}
        </p>
      ) : null}
    </form>
  )
}
