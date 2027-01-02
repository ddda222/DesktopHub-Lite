/**
 * 安静列表行（全站可复用）：1:1 复刻 prototypes/clipboard-premium/a-quiet-list 的 .row / .lead / .glyph / .t / .s /
 * .trail / .time / .go / .qb / .sec。接口见 ./types.ts（QuietRowProps）。
 *
 * 结构：整行由一个铺满的透明 <button class="quiet-row-hit"> 承接点击（不用 div onClick），
 * 行首 / 主体 / 行尾作为网格直接子项叠在其上（pointer-events: none，行内按钮恢复 auto），
 * 因此主体里可以放可点击的缩略图等按钮而不嵌套 button。
 */
import './quiet-row.css'
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  FocusEvent as ReactFocusEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode
} from 'react'
import { forwardRef, memo, useCallback, useEffect, useRef } from 'react'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import { RbSpringCheck } from '@/components/rb'
import { resolveQuietHitTitle, type QuietTitleCandidate } from './quietRowTitle'
import type { QuietDataAttrs, QuietRowProps } from './types'

export { resolveQuietHitTitle, type QuietTitleCandidate }

const QUIET_TITLE_SELECTOR =
  '.quiet-row-main [title], .quiet-row-lead [title], .quiet-row-time[title], .quiet-row-time [title]'
const QUIET_INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [data-quiet-interactive]'
const EMPTY_TITLE_CANDIDATES: readonly QuietTitleCandidate[] = []

function applyHitTitle(targetEl: HTMLElement, next: string | undefined): void {
  const want = next ?? null
  if (targetEl.getAttribute('title') !== want) {
    if (want === null) targetEl.removeAttribute('title')
    else targetEl.setAttribute('title', want)
  }
}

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
  title?: string
  className?: string
}

/** 原型 .t：14px 600，单行省略。 */
export function QuietRowTitle({ children, mono = false, trailing, title, className }: QuietRowTitleProps) {
  const cls = cx('quiet-row-t', mono && 'is-mono', className)
  if (!trailing) return <div className={cls} title={title}>{children}</div>
  return (
    <div className="quiet-row-tline">
      <div className={cls} title={title}>{children}</div>
      {trailing}
    </div>
  )
}

/** 原型 .s：12px --text-3，单行省略，上间距 2px。 */
export function QuietRowSub({ children, title, className }: { children: ReactNode; title?: string; className?: string }) {
  return <div className={cx('quiet-row-s', className)} title={title}>{children}</div>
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
  title?: string
}

/** 两行截断正文。 */
export function QuietRowClamp({ children, variant = 'text', trailing, title }: QuietRowClampProps) {
  const body = <div className={cx('quiet-row-clamp', variant === 'mono' && 'is-mono')} title={title}>{children}</div>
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

/** 原型 .sec：分组小标题；trailing 为右侧插槽（合计、刷新 / 折叠按钮等），dataAttrs 透传到根节点。 */
export function QuietSectionLabel({
  children,
  className,
  trailing,
  title,
  dataAttrs,
}: {
  children: ReactNode
  className?: string
  trailing?: ReactNode
  title?: string
  dataAttrs?: QuietDataAttrs
}) {
  if (trailing === undefined || trailing === null || trailing === false) {
    return (
      <div {...dataAttrs} className={cx('quiet-sec', className)} title={title}>
        {children}
      </div>
    )
  }
  return (
    <div {...dataAttrs} className={cx('quiet-sec', 'has-trailing', className)} title={title}>
      <span className="quiet-sec-label">{children}</span>
      <span className="quiet-sec-trailing">{trailing}</span>
    </div>
  )
}

export interface QuietRowButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon?: IconName
  /** 主动作刚完成：图标换对勾 */
  done?: boolean
  /** 只显示图标（28×28） */
  iconOnly?: boolean
  pressed?: boolean
  /** 危险动作（删除 / 结束）：文字与图标用警示色，悬停叠层带警示色调 */
  danger?: boolean
  dataAttrs?: QuietDataAttrs
}

/**
 * 原型 .qb：28px 轻按钮。底色是 ::before 的 --quiet-chip 叠层，
 * 行悬停 / 选中时 0.55、按钮自身悬停时 1（只切 opacity）。
 */
export const QuietRowButton = forwardRef<HTMLButtonElement, QuietRowButtonProps>(function QuietRowButton(
  { icon, done = false, iconOnly = false, pressed, danger = false, dataAttrs, className, children, type = 'button', ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx('quiet-qb', iconOnly && 'is-icon', className)}
      data-done={done ? 'true' : undefined}
      data-pressed={pressed ? 'true' : undefined}
      data-danger={danger ? 'true' : undefined}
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

export const QuietRow = memo(function QuietRow({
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
  previewInMenu = false,
  menuSlot,
  compact = false,
  selecting = false,
  batchSelected = false,
  onToggleBatch,
  size = 'regular',
  title,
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
  dimmed = false,
  role = 'option',
  expandSlot,
  stackedTrail = false,
  actionsPinned = false,
  leadCheckOnHover = false,
  progress
}: QuietRowProps) {
  const hitRef = useRef<HTMLButtonElement | null>(null)
  const innerRowRef = useRef<HTMLDivElement | null>(null)
  const hoveringRef = useRef(false)
  const titleScanRafRef = useRef(0)
  const titleCandidatesRef = useRef<readonly QuietTitleCandidate[] | null>(null)
  const lastPointerRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 })
  const titleRef = useRef(title)
  titleRef.current = title
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const hasExpand = expandSlot !== undefined && expandSlot !== null && expandSlot !== false
  const hasProgress = progress !== undefined && progress !== null
  const progressValue = typeof progress === 'number' ? Math.max(0, Math.min(1, progress)) : null
  const showLeadCheck = leadCheckOnHover && !selecting && Boolean(onToggleBatch)
  const hasLead = lead !== undefined && lead !== null && lead !== false
  const behavior = clickBehavior ?? (onSelect ? 'select' : 'activate')
  const hasHitLayer = behavior !== 'none' || selecting
  const dblActivate = activateOnDoubleClick ?? behavior === 'select'
  const inert = disabled || busy

  const setMergedRowRef = useCallback(
    (node: HTMLDivElement | null) => {
      innerRowRef.current = node
      if (typeof rowRef === 'function') rowRef(node)
      else if (rowRef && 'current' in rowRef) (rowRef as { current: HTMLDivElement | null }).current = node
    },
    [rowRef]
  )

  useEffect(() => {
    return () => {
      if (titleScanRafRef.current) {
        cancelAnimationFrame(titleScanRafRef.current)
        titleScanRafRef.current = 0
      }
    }
  }, [])

  const setRowFlag = (attr: string, on: boolean) => {
    const el = innerRowRef.current
    if (!el) return
    if (on) {
      if (el.getAttribute(attr) !== 'true') el.setAttribute(attr, 'true')
    } else if (el.hasAttribute(attr)) {
      el.removeAttribute(attr)
    }
  }

  // 内容层默认 pointer-events: none：仅在悬停首帧 rAF 采样一次内部 [title] 几何并缓存，
  // 避免每次 pointermove 同步触发 querySelectorAll + getBoundingClientRect 强制布局回流。
  const resolveTitleTarget = (event: ReactPointerEvent<HTMLDivElement>): HTMLElement | null => {
    const hit = hitRef.current
    if (hit && !disabled) {
      if (event.target !== hit && event.target !== event.currentTarget) return null
      return hit
    }
    if (disabled) return event.currentTarget
    return null
  }

  const scheduleTitleScan = () => {
    if (titleScanRafRef.current) return
    titleScanRafRef.current = requestAnimationFrame(() => {
      titleScanRafRef.current = 0
      if (!hoveringRef.current) return
      const rowEl = innerRowRef.current
      if (!rowEl || !rowEl.isConnected) return
      const targetEl = disabledRef.current ? rowEl : hitRef.current
      if (!targetEl) return
      const nodes = rowEl.querySelectorAll<HTMLElement>(QUIET_TITLE_SELECTOR)
      if (nodes.length === 0) {
        titleCandidatesRef.current = EMPTY_TITLE_CANDIDATES
        applyHitTitle(targetEl, titleRef.current)
        return
      }
      const candidates: QuietTitleCandidate[] = []
      for (const el of nodes) {
        const nodeTitle = el.getAttribute('title')
        if (!nodeTitle || el.closest(QUIET_INTERACTIVE_SELECTOR)) continue
        const rect = el.getBoundingClientRect()
        candidates.push({ title: nodeTitle, rect })
      }
      const finalCandidates = candidates.length > 0 ? candidates : EMPTY_TITLE_CANDIDATES
      titleCandidatesRef.current = finalCandidates
      if (finalCandidates.length === 0) {
        applyHitTitle(targetEl, titleRef.current)
      } else {
        const { x, y } = lastPointerRef.current
        applyHitTitle(targetEl, resolveQuietHitTitle(finalCandidates, x, y, titleRef.current))
      }
    })
  }

  const handleRowPointerEnter = (event: ReactPointerEvent<HTMLDivElement>) => {
    hoveringRef.current = true
    titleCandidatesRef.current = null
    const targetEl = resolveTitleTarget(event)
    if (targetEl) {
      lastPointerRef.current.x = event.clientX
      lastPointerRef.current.y = event.clientY
      scheduleTitleScan()
    }
    onPointerEnter?.()
  }

  const handleRowPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const targetEl = resolveTitleTarget(event)
    if (!targetEl) return
    const cached = titleCandidatesRef.current
    // 已确认本行无子 [title] 节点：指针移动全程零 DOM 查询与零布局读取
    if (cached === EMPTY_TITLE_CANDIDATES) return
    lastPointerRef.current.x = event.clientX
    lastPointerRef.current.y = event.clientY
    if (cached !== null) {
      applyHitTitle(targetEl, resolveQuietHitTitle(cached, event.clientX, event.clientY, title))
      return
    }
    hoveringRef.current = true
    scheduleTitleScan()
  }

  const handleRowPointerLeave = (event: ReactPointerEvent<HTMLDivElement>) => {
    hoveringRef.current = false
    titleCandidatesRef.current = null
    if (titleScanRafRef.current) {
      cancelAnimationFrame(titleScanRafRef.current)
      titleScanRafRef.current = 0
    }
    setRowFlag('data-pressing', false)
    if (hitRef.current && !disabled) applyHitTitle(hitRef.current, title)
    else if (disabled) applyHitTitle(event.currentTarget, title)
    onPointerLeave?.()
  }

  const handleGoFocus = (event: ReactFocusEvent<HTMLButtonElement>) => {
    setRowFlag('data-go-focus', event.currentTarget.matches(':focus-visible'))
  }

  const handleGoBlur = () => {
    setRowFlag('data-go-focus', false)
  }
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
  const showPreview = Boolean(onTogglePreview) && (compact || !previewInMenu)
  const cluster =
    selecting || (!showPreview && !showActions && !showMenu) ? null : (
      <div className="quiet-row-actions dhl-row-hover-actions">
        {showActions ? actions : null}
        {showPreview ? (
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
              onTogglePreview?.()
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
        onFocus={handleGoFocus}
        onBlur={handleGoBlur}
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
      ref={setMergedRowRef}
      role={role === 'none' ? undefined : role}
      aria-selected={role === 'option' ? selected : undefined}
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
      data-expanded={hasExpand ? 'true' : undefined}
      data-stacked-trail={stackedTrail ? 'true' : undefined}
      data-actions-pinned={actionsPinned ? 'true' : undefined}
      data-lead-check={showLeadCheck ? 'true' : undefined}
      data-progress={hasProgress ? (progressValue === null ? 'indeterminate' : 'determinate') : undefined}
      aria-disabled={disabled || undefined}
      aria-busy={busy || undefined}
      title={!hasHitLayer || disabled ? title : undefined}
      onContextMenu={onContextMenu}
      onPointerEnter={handleRowPointerEnter}
      onPointerMove={handleRowPointerMove}
      onPointerLeave={handleRowPointerLeave}
    >
      {!hasHitLayer ? null : (
        <button
          ref={hitRef}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          title={title}
          className="quiet-row-hit"
          disabled={disabled}
          onPointerDown={() => setRowFlag('data-pressing', true)}
          onPointerUp={() => setRowFlag('data-pressing', false)}
          onPointerCancel={() => setRowFlag('data-pressing', false)}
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
      {hasLead ? (
        <div className="quiet-row-lead">
          {lead}
          {showLeadCheck ? (
            <span className="quiet-row-leadcheck">
              <RbSpringCheck
                boxOnly
                size={15}
                checked={false}
                ariaLabel={`选择：${ariaLabel}`}
                onChange={() => onToggleBatch?.()}
              />
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="quiet-row-main">{main}</div>
      {cluster || trail ? (
        <div className="quiet-row-end">
          {cluster}
          {trail}
        </div>
      ) : null}
      {hasExpand ? (
        <div className="quiet-row-expand" data-quiet-interactive="">
          {expandSlot}
        </div>
      ) : null}
      {hasProgress ? (
        <span
          className="quiet-row-progress"
          role="progressbar"
          aria-label={`${ariaLabel} 进度`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progressValue === null ? undefined : Math.round(progressValue * 100)}
        >
          <span
            className="quiet-row-progress-bar"
            style={progressValue === null ? undefined : { transform: `scaleX(${progressValue})` }}
          />
        </span>
      ) : null}
    </div>
  )
})

export default QuietRow
