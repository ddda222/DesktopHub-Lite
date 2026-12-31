/**
 * 消费记录详情（放在 QuietPreviewSheet 里）：首字母徽标 + 商户 + 大号金额，下面是字段行。
 * 外币「入账」字段可就地校准（Enter 保存 / Esc 取消且不冒泡），「分类」字段行尾开分类气泡，
 * 右上角删除为两步确认（危险色「确认删除」+ ×）。
 */
import type { FormEvent, RefObject } from 'react'
import { QuietRowButton, QuietRowMono } from '@/components/quiet/QuietRow'
import { QuietField, QuietFields, QuietIconButton } from '@/components/quiet/QuietPreviewSheet'
import {
  formatEffectiveCnyDisplay,
  formatOriginalCurrency,
  resolveCategoryColor,
  resolveCategoryName
} from './expenseAnalytics'
import { UNCATEGORIZED_LABEL, type ExpenseRecord } from './types'

export function merchantInitial(name: string): string {
  const trimmed = name.trim()
  if (!trimmed) return '¥'
  const ch = Array.from(trimmed)[0] ?? '¥'
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : /[0-9\s\p{P}\p{S}]/u.test(ch) ? '¥' : ch
}

/** 这几类的分类色是半透明中性色（--chart-8/9/10 = 文字/描边色），不能当徽标底配白字 */
const NEUTRAL_MONO_CATEGORIES = new Set<string>([UNCATEGORIZED_LABEL, '其他', '人情转账'])

/**
 * 消费记录首字母徽标：有色分类沿用分类色压暗底 + 白字；中性分类改成轻底 + 文字色字母
 * （未分类字母带警示色），在全部深浅主题下对比度都按正文文字算。
 */
export function ExpenseMono({ merchant, category }: { merchant: string; category: string }) {
  const neutral = NEUTRAL_MONO_CATEGORIES.has(category)
  return (
    <span
      className="expenses-mono"
      data-neutral={neutral ? (category === UNCATEGORIZED_LABEL ? 'uncat' : 'true') : undefined}
    >
      <QuietRowMono letter={merchantInitial(merchant)} hue={neutral ? undefined : resolveCategoryColor(category)} />
    </span>
  )
}

export function describeExpenseSource(record: ExpenseRecord): string {
  if (record.source === 'manual') return '手动补记'
  return record.sourceFolder ? `招行邮件 · ${record.sourceFolder}` : '招行邮件'
}

export interface ExpenseRecordPreviewProps {
  record: ExpenseRecord
  fxEditing: boolean
  fxDraft: string
  fxInvalid: boolean
  fxError?: string | null
  savingFx: boolean
  fxInputRef: RefObject<HTMLInputElement | null>
  onFxDraftChange: (value: string) => void
  onStartFx: () => void
  onSubmitFx: (e: FormEvent) => void
  onCancelFx: () => void
  onResetFx: () => void
  categoryAnchorRef: RefObject<HTMLSpanElement | null>
  categoryMenuOpen: boolean
  onOpenCategory: () => void
  confirmingDelete: boolean
  onAskDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
  summaryCopied: boolean
  onCopySummary: () => void
}

export default function ExpenseRecordPreview({
  record,
  fxEditing,
  fxDraft,
  fxInvalid,
  fxError = null,
  savingFx,
  fxInputRef,
  onFxDraftChange,
  onStartFx,
  onSubmitFx,
  onCancelFx,
  onResetFx,
  categoryAnchorRef,
  categoryMenuOpen,
  onOpenCategory,
  confirmingDelete,
  onAskDelete,
  onConfirmDelete,
  onCancelDelete,
  summaryCopied,
  onCopySummary
}: ExpenseRecordPreviewProps) {
  const catName = resolveCategoryName(record)
  const isUncat = catName === UNCATEGORIZED_LABEL
  const catColor = resolveCategoryColor(catName)
  const isFx = record.currency.toUpperCase() !== 'CNY'
  const cny = formatEffectiveCnyDisplay(record)
  const isManual = record.source === 'manual'
  const timeText = `${record.date} ${record.time.slice(0, 5)}`.trim()
  const channelText = record.channel
    ? record.cardLast4
      ? `${record.channel} · 尾号 ${record.cardLast4}`
      : record.channel
    : record.cardLast4
      ? `尾号 ${record.cardLast4}`
      : isManual
        ? '手动'
        : '—'

  return (
    <div className="expenses-pv" data-expense-preview-id={record.id}>
      <div className="expenses-pv-head">
        <ExpenseMono merchant={record.merchant} category={catName} />
        <div className="expenses-pv-title">
          <div className="expenses-pv-merchant" title={record.merchant}>
            {record.merchant}
          </div>
          <div
            className="expenses-pv-amount font-mono tabular-nums"
            data-tone={cny.cents < 0 ? 'refund' : undefined}
          >
            {cny.text}
            {record.isRefund ? <span className="expenses-pv-tag">退款</span> : null}
          </div>
        </div>
        {confirmingDelete ? (
          <span className="expenses-pv-delete" role="group" aria-label="确认删除">
            <QuietRowButton
              className="expenses-qb-danger"
              icon="trash"
              dataAttrs={{ 'data-expense-action': 'confirm-delete' }}
              onClick={onConfirmDelete}
            >
              确认删除
            </QuietRowButton>
            <QuietIconButton icon="close" label="取消删除" onClick={onCancelDelete} />
          </span>
        ) : (
          <QuietIconButton
            icon="trash"
            label={isManual ? '删除此条补记' : '删除此条记录'}
            dataAttrs={{ 'data-expense-action': 'delete' }}
            onClick={onAskDelete}
          />
        )}
      </div>

      <QuietFields className="expenses-fields">
        {isFx && (
          <QuietField
            label="原币"
            variant="num"
            value={formatOriginalCurrency(record.amountCents, record.currency)}
          />
        )}
        {isFx && (
          <QuietField
            label="入账"
            variant="num"
            valueAttrs={{ 'data-expense-field': 'settled' }}
            value={
              fxEditing ? (
                <form className="expenses-field-form" onSubmit={onSubmitFx}>
                  <input
                    ref={fxInputRef}
                    type="text"
                    inputMode="decimal"
                    value={fxDraft}
                    onChange={(e) => onFxDraftChange(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        e.stopPropagation()
                        onCancelFx()
                      }
                    }}
                    placeholder="元，留空恢复估算"
                    aria-label="外币实际入账人民币金额"
                    aria-invalid={fxInvalid || undefined}
                    className="expenses-field-input font-mono tabular-nums"
                  />
                </form>
              ) : (
                <span>
                  {cny.text}
                  <span className="expenses-pv-note">{cny.isCalibrated ? '已校准' : '估算'}</span>
                </span>
              )
            }
            actions={
              fxEditing ? (
                <>
                  <QuietIconButton
                    icon="check"
                    label={savingFx ? '保存中…' : '保存校准'}
                    disabled={savingFx}
                    onClick={() => {
                      fxInputRef.current?.form?.requestSubmit()
                    }}
                  />
                  <QuietIconButton icon="close" label="取消校准" onClick={onCancelFx} />
                </>
              ) : (
                <>
                  {cny.isCalibrated && (
                    <QuietIconButton
                      icon="refresh"
                      label="恢复估算"
                      disabled={savingFx}
                      onClick={onResetFx}
                    />
                  )}
                  <QuietIconButton
                    icon="edit"
                    label={cny.isCalibrated ? '修改入账金额' : '校准入账人民币'}
                    dataAttrs={{ 'data-expense-action': 'calibrate' }}
                    onClick={onStartFx}
                  />
                </>
              )
            }
          />
        )}
        <QuietField
          label="分类"
          value={
            <span className="expenses-pv-cat" data-uncat={isUncat ? 'true' : undefined}>
              <span className="expenses-dot" style={{ background: catColor }} aria-hidden="true" />
              {catName}
            </span>
          }
          actions={
            <span ref={categoryAnchorRef} className="inline-flex">
              <QuietIconButton
                icon="edit"
                label="修改分类"
                pressed={categoryMenuOpen}
                dataAttrs={{ 'data-expense-action': 'category' }}
                onClick={onOpenCategory}
              />
            </span>
          }
        />
        <QuietField label="时间" variant="num" value={timeText} />
        <QuietField label="渠道" value={channelText} />
        {record.txType ? <QuietField label="类型" value={record.txType} /> : null}
        <QuietField label="来源" variant="dim" value={describeExpenseSource(record)} />
        {record.note ? <QuietField label="备注" value={record.note} /> : null}
        {record.rawSummary ? (
          <QuietField
            label="摘要"
            variant="dim"
            value={<span title={record.rawSummary}>{record.rawSummary}</span>}
            actions={
              <QuietIconButton
                icon="copy"
                label={summaryCopied ? '已复制' : '复制原始摘要'}
                done={summaryCopied}
                onClick={onCopySummary}
              />
            }
          />
        ) : null}
      </QuietFields>
      {fxEditing && fxError ? (
        <p role="alert" className="expenses-form-error">
          {fxError}
        </p>
      ) : null}
    </div>
  )
}
