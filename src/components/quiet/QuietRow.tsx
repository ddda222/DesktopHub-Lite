/**
 * 安静列表行（全站可复用）：1:1 复刻 prototypes/clipboard-premium/a-quiet-list 的 .row / .lead / .glyph / .t / .s /
 * .trail / .time / .go / .qb / .sec。接口见 ./types.ts（QuietRowProps）。
 *
 * 结构：整行由一个铺满的透明 <button class="quiet-row-hit"> 承接点击（不用 div onClick），
 * 行首 / 主体 / 行尾作为网格直接子项叠在其上（pointer-events: none，行内按钮恢复 auto），
 * 因此主体里可以放可点击的缩略图等按钮而不嵌套 button。
 */
import './quiet-row.css'
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react'
import { forwardRef } from 'react'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import { RbSpringCheck } from '@/components/rb'
import type { QuietDataAttrs, QuietRowProps } from './types'

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

/* ------------------------------------------------------------------ */
/* 小组件                                                              */
/* ------------------------------------------------------------------ */

/** 两段文案叠放在同一格，宽度取两者最大值，切换时不挤动相邻控件。 */
export function QuietSwapLabel({ on, rest, done }: { on: boolean; rest: string; done: string }) {
  return (
    <span className="quiet-swap">
      <span data-on={on ? 'false' : 'true'}>{rest}</span>
      <span data-on={on ? 'true' : 'false'}>{done}</span>
    </span>
  )
}

export interface QuietRowTitleProps {
  children: ReactNode
  /** 等宽（原型 .t.hex：600 14px/1.35 mono） */
  mono?: boolean
  /** 标题后的小标记（收藏 / 置顶） */
  trailing?: ReactNode
  className?: string
}

/** 原型 .t：14px 600，单行省略。 */
export function QuietRowTitle({ children, mono = false, trailing, className }: QuietRowTitleProps) {
  const cls = cx('quiet-row-t', mono && 'is-mono', className)
  if (!trailing) return <div className={cls}>{children}</div>
  return (
    <div className="quiet-row-tline">
      <div className={cls}>{children}</div>
      {trailing}
    </div>
  )
}

/** 原型 .s：12px --text-3，单行省略，上间距 2px。 */
export function QuietRowSub({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('quiet-row-s', className)}>{children}</div>
}

/** 原型 .s .s2：次行里需要提亮的一段（--text-2）。 */
export function QuietRowSubEm({ children }: { children: ReactNode }) {
  return <span className="quiet-row-s2">{children}</span>
}

export interface QuietRowClampProps {
  children: ReactNode
  /** 'text'：原型 .txt（13.5px/1.55）；'mono'：原型 .err（12.5px/1.55 mono --text-2） */
  variant?: 'text' | 'mono'
  trailing?: ReactNode
}

/** 两行截断正文。 */
export function QuietRowClamp({ children, variant = 'text', trailing }: QuietRowClampProps) {
  const body = <div className={cx('quiet-row-clamp', variant === 'mono' && 'is-mono')}>{children}</div>
  if (!trailing) return body
  return (
    <div className="quiet-row-clampline">
      {body}
      {trailing}
    </div>
  )
}

/** 原型 .err b：错误前缀（--quiet-danger 600）。 */
export function QuietRowDangerPrefix({ children }: { children: ReactNode }) {
  return <b className="quiet-row-danger">{children}</b>
}

/** 原型 .glyph：18px 线性图标，--text-3；danger 用 --quiet-danger。 */
export function QuietRowGlyph({ icon, tone }: { icon: IconName; tone?: 'danger' }) {
  return (
    <span className="quiet-row-glyph" data-tone={tone}>
      <Icon name={icon} size={18} />
    </span>
  )
}

/**
 * 原型 .mono：32×32 r10 首字母徽标。底色由 hue（任意 CSS 颜色表达式，通常是 --chart-N 一类的分类色变量）
 * 经 color-mix 压暗推导，保证白字对比度 ≥ 4.5。
 */
export function QuietRowMono({ letter, hue }: { letter: string; hue?: string }) {
  return (
    <span
      className="quiet-row-mono"
      style={hue ? ({ '--quiet-mono-hue': hue } as CSSProperties) : undefined}
      aria-hidden="true"
    >
      {letter}
    </span>
  )
}

/** 原型 .sw：34×34 r10 径向高光色块，color 为内容色。 */
export function QuietRowSwatch({ color }: { color: string }) {
  return <span className="quiet-row-swatch" style={{ '--quiet-sw': color } as CSSProperties} aria-hidden="true" />
}

/** 原型 .sec：分组小标题。 */
export function QuietSectionLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cx('quiet-sec', className)}>{children}</div>
}

export interface QuietRowButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconName
  /** 主动作刚完成：图标换对勾 */
  done?: boolean
  /** 只显示图标（28×28） */
  iconOnly?: boolean
  pressed?: boolean
  dataAttrs?: QuietDataAttrs
}

/**
 * 原型 .qb：28px 轻按钮。底色是 ::before 的 --quiet-chip 叠层，
 * 行悬停 / 选中时 0.55、按钮自身悬停时 1（只切 opacity）。
 */
export const QuietRowButton = forwardRef<HTMLButtonElement, QuietRowButtonProps>(function QuietRowButton(
  { icon, done = false, iconOnly = false, pressed, dataAttrs, className, children, type = 'button', ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('quiet-qb', iconOnly && 'is-icon', className)}
      data-done={done ? 'true' : undefined}
      data-pressed={pressed ? 'true' : undefined}
      aria-pressed={pressed === undefined ? undefined : pressed}
      {...dataAttrs}
      {...rest}
    >
      {icon ? <Icon name={done ? 'check' : icon} size={14} /> : null}
      {iconOnly ? null : children}
    </button>
  )
})

/* ------------------------------------------------------------------ */
/* 行                                                                  */
/* ------------------------------------------------------------------ */

export function QuietRow({
  index,
  selected,
  lead,
  main,
  meta,
  primaryLabel,
  onActivate,
  justDone = false,
  doneLabel = '已完成',
  actions,
  fixedTrail,
  onTogglePreview,
  previewOpen = false,
  previewButtonAttrs,
  menuSlot,
  compact = false,
  selecting = false,
  batchSelected = false,
  onToggleBatch,
  size = 'regular',
  ariaLabel,
  className,
  dataAttrs,
  rowRef,
  onContextMenu,
  onPointerEnter,
  onPointerLeave,
  onSelect,
  clickBehavior,
  activateOnDoubleClick,
  primaryDisabled = false,
  disabled = false,
  busy = false,
  dimmed = false
}: QuietRowProps) {
  const hasLead = lead !== undefined && lead !== null && lead !== false
  const behavior = clickBehavior ?? (onSelect ? 'select' : 'activate')
  const dblActivate = activateOnDoubleClick ?? behavior === 'select'
  const inert = disabled || busy
  const activate = () => {
    if (inert) return
    onActivate()
  }
  const handleHit = () => {
    if (disabled) return
    if (selecting) onToggleBatch?.()
    else if (behavior === 'select') onSelect?.()
    else if (behavior === 'activate') activate()
  }
  const handleHitDouble = () => {
    if (!selecting && dblActivate && behavior !== 'activate') activate()
  }

  const showActions = !compact && Boolean(actions)
  const showMenu = !compact && Boolean(menuSlot)
  const cluster =
    selecting || (!onTogglePreview && !showActions && !showMenu) ? null : (
      <div className="quiet-row-actions dhl-row-hover-actions">
        {showActions ? actions : null}
        {onTogglePreview ? (
          <QuietRowButton
            icon="eye"
            iconOnly
            pressed={previewOpen}
            className="quiet-row-preview"
            dataAttrs={{ 'data-quiet-action': 'preview', ...previewButtonAttrs }}
            aria-label={previewOpen ? '收起预览' : '预览'}
            title={previewOpen ? '收起预览' : '预览'}
            onClick={(event) => {
              event.stopPropagation()
              onTogglePreview()
            }}
          />
        ) : null}
        {showMenu ? <span className="quiet-row-menu">{menuSlot}</span> : null}
      </div>
    )

  const go =
    primaryLabel && !selecting ? (
      <button
        type="button"
        className="quiet-row-go"
        data-done={justDone ? 'true' : undefined}
        data-busy={busy ? 'true' : undefined}
        disabled={primaryDisabled || inert}
        aria-label={compact ? (justDone ? doneLabel : primaryLabel) : undefined}
        title={compact ? primaryLabel : undefined}
        onClick={(event) => {
          event.stopPropagation()
          activate()
        }}
      >
        <Icon name={justDone ? 'check' : busy ? 'refresh' : 'enter'} size={14} />
        {compact ? null : <QuietSwapLabel on={justDone} rest={primaryLabel} done={doneLabel} />}
      </button>
    ) : null

  const trail =
    fixedTrail && !selecting ? (
      <div className="quiet-row-fixed">{fixedTrail}</div>
    ) : meta || go ? (
      <div className="quiet-row-trail">
        {meta ? <span className="quiet-row-time">{meta}</span> : null}
        {go}
      </div>
    ) : null

  return (
    <div
      {...dataAttrs}
      ref={rowRef}
      role="option"
      aria-selected={selected}
      aria-label={ariaLabel}
      className={cx('quiet-row', className)}
      data-quiet-row=""
      data-index={index}
      data-selected={selected ? 'true' : 'false'}
      data-size={size}
      data-lead={hasLead ? 'true' : 'false'}
      data-compact={compact ? 'true' : undefined}
      data-selecting={selecting ? 'true' : undefined}
      data-batch-selected={selecting && batchSelected ? 'true' : undefined}
      data-preview-open={previewOpen ? 'true' : undefined}
      data-click={behavior}
      data-disabled={disabled ? 'true' : undefined}
      data-busy={busy ? 'true' : undefined}
      data-dimmed={dimmed ? 'true' : undefined}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      onContextMenu={onContextMenu}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {behavior === 'none' && !selecting ? null : (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          className="quiet-row-hit"
          disabled={disabled}
          onMouseDown={(event) => {
            // 点击层不抢焦点：焦点交给列表容器（宿主标 data-quiet-focus-root），键盘导航可继续
            event.preventDefault()
            const root = event.currentTarget.closest<HTMLElement>('[data-quiet-focus-root]')
            root?.focus({ preventScroll: true })
          }}
          onClick={handleHit}
          onDoubleClick={handleHitDouble}
        />
      )}
      {selecting ? (
        <span className="quiet-row-check">
          <RbSpringCheck
            boxOnly
            size={15}
            checked={batchSelected}
            ariaLabel={`选择：${ariaLabel}`}
            onChange={() => onToggleBatch?.()}
          />
        </span>
      ) : null}
      {hasLead ? <div className="quiet-row-lead">{lead}</div> : null}
      <div className="quiet-row-main">{main}</div>
      {cluster || trail ? (
        <div className="quiet-row-end">
          {cluster}
          {trail}
        </div>
      ) : null}
    </div>
  )
}

export default QuietRow
