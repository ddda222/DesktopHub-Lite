/**
 * 安静预览侧板（原型 b-split-preview 的 .pv）与侧板内常用小件。
 * - QuietPreviewSheet：圆角 16 的浮起面板；可滚动内容区（随 contentKey 播放 fadeUp）+ 44px 底栏（左元信息 / 右主动作）。
 *   split 模式右上角一枚「收起预览」图标钮（绝对定位，不占内容高度）；overlay 模式左上角「返回」胶囊。
 * - QuietFields / QuietField：标签 + 值 + 行尾图标钮的字段行（原型 .fields / .fld / .fl / .fv）。
 * - QuietIconButton：28px 圆角 8 的图标钮（原型 .ib），done 时图标换对勾。
 * - QuietPill：30px 胶囊按钮（原型 .pill），accent 变体为强调色。
 */
import './quiet-preview.css'
import type { ReactNode } from 'react'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import { useQuietPreviewState } from './QuietPreviewLayout'
import type { QuietDataAttrs, QuietPreviewSheetProps } from './types'

/* ------------------------------------------------------------------ */
/* 小件                                                                */
/* ------------------------------------------------------------------ */

export interface QuietIconButtonProps {
  icon: IconName
  /** aria-label 与 title */
  label: string
  onClick: () => void
  /** 刚完成：图标换对勾 */
  done?: boolean
  pressed?: boolean
  disabled?: boolean
  className?: string
  dataAttrs?: QuietDataAttrs
}

export function QuietIconButton({
  icon,
  label,
  onClick,
  done,
  pressed,
  disabled,
  className,
  dataAttrs,
}: QuietIconButtonProps) {
  return (
    <button
      {...dataAttrs}
      type="button"
      className={['quiet-ib', className].filter(Boolean).join(' ')}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      data-done={done ? 'true' : undefined}
      onClick={onClick}
    >
      <Icon name={done ? 'check' : icon} size={15} />
    </button>
  )
}

export interface QuietPillProps {
  icon?: IconName
  children: ReactNode
  onClick: () => void
  /** 强调色变体（原型 .pill.accent） */
  accent?: boolean
  /** 刚完成：图标换对勾 */
  done?: boolean
  ariaLabel?: string
  className?: string
  dataAttrs?: QuietDataAttrs
}

export function QuietPill({ icon, children, onClick, accent, done, ariaLabel, className, dataAttrs }: QuietPillProps) {
  const iconName = done ? 'check' : icon
  return (
    <button
      {...dataAttrs}
      type="button"
      className={['quiet-pill', accent ? 'is-accent' : null, className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
      data-done={done ? 'true' : undefined}
      onClick={onClick}
    >
      {iconName ? <Icon name={iconName} size={14} /> : null}
      <span>{children}</span>
    </button>
  )
}

/** 胶囊按钮横排（相邻胶囊间距 8px，整体距上方内容 16px） */
export function QuietPillRow({ children }: { children: ReactNode }) {
  return <div className="quiet-pill-row">{children}</div>
}

export function QuietFields({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={['quiet-fields', className].filter(Boolean).join(' ')}>{children}</div>
}

export interface QuietFieldProps {
  label: string
  value: ReactNode
  /** num：等宽 12.5px；dim：次级色；pw：掩码字距（plain 为真时改为等宽明文） */
  variant?: 'num' | 'dim' | 'pw'
  plain?: boolean
  /** 行尾 QuietIconButton 组 */
  actions?: ReactNode
  valueAttrs?: QuietDataAttrs
}

export function QuietField({ label, value, variant, plain, actions, valueAttrs }: QuietFieldProps) {
  return (
    <div className="quiet-fld">
      <span className="quiet-fl">{label}</span>
      <span
        {...valueAttrs}
        className="quiet-fv"
        data-variant={variant}
        data-plain={variant === 'pw' && plain ? 'true' : undefined}
      >
        {value}
      </span>
      {actions}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Sheet                                                               */
/* ------------------------------------------------------------------ */

export function QuietPreviewSheet({
  mode,
  title,
  onClose,
  children,
  contentKey,
  footMeta,
  primary,
  status,
  dataAttrs,
}: QuietPreviewSheetProps) {
  const paneState = useQuietPreviewState()
  const hasStatus = typeof status === 'string' && status.length > 0

  return (
    <section
      {...dataAttrs}
      className="quiet-pv"
      data-preview-mode={mode}
      data-state={paneState}
      aria-label={title}
    >
      {mode === 'overlay' ? (
        <div className="quiet-pv-head">
          <button type="button" className="quiet-pill quiet-pv-back" onClick={onClose}>
            <Icon name="back" size={14} />
            <span>返回</span>
          </button>
        </div>
      ) : null}

      <div className="quiet-pv-body" key={contentKey}>
        <div className="quiet-pv-in">{children}</div>
      </div>

      <footer className="quiet-pv-foot">
        <span className="quiet-pv-time" data-status={hasStatus ? 'true' : undefined}>
          {hasStatus ? status : footMeta}
        </span>
        <span className="sr-only" aria-live="polite">
          {hasStatus ? status : ''}
        </span>
        <span className="quiet-pv-foot-actions">
        {mode === 'split' ? (
          <QuietIconButton className="quiet-pv-close" icon="close" label="收起预览" onClick={onClose} />
        ) : null}
        {primary ? (
          <button type="button" className="quiet-primary" onClick={primary.onClick}>
            <span>{primary.label}</span>
            <Icon name={primary.icon ?? 'enter'} size={14} />
          </button>
        ) : null}
        </span>
      </footer>
    </section>
  )
}
