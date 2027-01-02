/**
 * 安静预览侧板（原型 b-split-preview 的 .pv）与侧板内常用小件。
 * - QuietPreviewSheet：圆角 16 的浮起面板；可滚动内容区（随 contentKey 播放 fadeUp）+ 44px 底栏（左元信息 / 右主动作）。
 *   split 模式右上角一枚「收起预览」图标钮（绝对定位，不占内容高度）；overlay 模式左上角「返回」胶囊。
 * - QuietFields / QuietField：标签 + 值 + 行尾图标钮的字段行（原型 .fields / .fld / .fl / .fv）。
 * - QuietIconButton：28px 圆角 8 的图标钮（原型 .ib），done 时图标换对勾。
 * - QuietPill：30px 胶囊按钮（原型 .pill），accent 变体为强调色。
 */
import './quiet-preview.css'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnimationEvent,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { Icon } from '@/components/Icon'
import type { IconName } from '@/components/icon-data'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { useQuietPreviewState } from './QuietPreviewLayout'
import type { QuietDataAttrs, QuietFieldValueAttrs, QuietPreviewSheetProps } from './types'

/* ------------------------------------------------------------------ */
/* 小件                                                                */
/* ------------------------------------------------------------------ */

export interface QuietIconButtonProps {
  icon: IconName
  /** aria-label（未传 title 时同时用作 title） */
  label: string
  /** 悬停提示（不传时沿用 label） */
  title?: string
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
  title,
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
      title={title ?? label}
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
  /** 禁用：置灰不可点 */
  disabled?: boolean
  /** 悬停提示 */
  title?: string
  ariaLabel?: string
  className?: string
  dataAttrs?: QuietDataAttrs
}

export function QuietPill({
  icon,
  children,
  onClick,
  accent,
  done,
  disabled,
  title,
  ariaLabel,
  className,
  dataAttrs,
}: QuietPillProps) {
  const iconName = done ? 'check' : icon
  return (
    <button
      {...dataAttrs}
      type="button"
      className={['quiet-pill', accent ? 'is-accent' : null, className].filter(Boolean).join(' ')}
      aria-label={ariaLabel}
      title={title}
      disabled={disabled}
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
  valueAttrs?: QuietFieldValueAttrs
  /** 值的悬停提示（值被省略号截断时显示全文） */
  valueTitle?: string
  /** 标签列宽（px 数字或任意 CSS 长度），默认 36px；同一组字段应传同一值保持对齐 */
  labelWidth?: number | string
}

export function QuietField({ label, value, variant, plain, actions, valueAttrs, valueTitle, labelWidth }: QuietFieldProps) {
  const { title: attrTitle, ...restValueAttrs } = valueAttrs ?? {}
  const resolvedValueTitle = valueTitle ?? attrTitle
  const labelStyle =
    labelWidth === undefined
      ? undefined
      : ({ '--quiet-fl-w': typeof labelWidth === 'number' ? `${labelWidth}px` : labelWidth } as CSSProperties)
  return (
    <div className="quiet-fld" style={labelStyle}>
      <span className="quiet-fl">{label}</span>
      <span
        {...restValueAttrs}
        className="quiet-fv"
        title={resolvedValueTitle}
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

interface LeavingBody {
  seq: number
  key: string
  node: ReactNode
}

const BODY_CROSSFADE_FALLBACK_MS = 150

export function QuietPreviewSheet({
  mode,
  title,
  onClose,
  children,
  contentKey,
  footMeta,
  primary,
  status,
  statusTone,
  dataAttrs,
}: QuietPreviewSheetProps) {
  const paneState = useQuietPreviewState()
  const hasStatus = typeof status === 'string' && status.length > 0
  const primaryInert = Boolean(primary?.disabled || primary?.loading)

  const bodyRef = useRef<HTMLDivElement | null>(null)
  const bodyScrolledRef = useRef(false)
  const latestCommittedRef = useRef<{ key: string; node: ReactNode }>({ key: contentKey, node: children })
  const [activeKey, setActiveKey] = useState(contentKey)
  const [enterSeq, setEnterSeq] = useState(0)
  const [leaving, setLeaving] = useState<LeavingBody | null>(null)

  // contentKey 变更时同帧保留旧内容作为底层退场层，避免单 key 替换产生空白帧
  if (activeKey !== contentKey) {
    const nextSeq = enterSeq + 1
    const prev = latestCommittedRef.current
    setLeaving({ seq: nextSeq, key: prev.key, node: prev.node })
    setActiveKey(contentKey)
    setEnterSeq(nextSeq)
  }

  useLayoutEffect(() => {
    latestCommittedRef.current = { key: contentKey, node: children }
  })

  // 仅当预览内容实际滚离顶部时才在下一帧复位 scrollTop，避免连续按方向键切预览在 commit 期触发同步布局回流
  useEffect(() => {
    if (enterSeq <= 0 || !bodyScrolledRef.current) return undefined
    const raf = requestAnimationFrame(() => {
      if (bodyRef.current) {
        bodyRef.current.scrollTop = 0
        bodyScrolledRef.current = false
      }
    })
    return () => cancelAnimationFrame(raf)
  }, [enterSeq])

  useEffect(() => {
    if (!leaving) return
    const seq = leaving.seq
    const timer = window.setTimeout(() => {
      setLeaving((prev) => (prev?.seq === seq ? null : prev))
    }, BODY_CROSSFADE_FALLBACK_MS)
    return () => window.clearTimeout(timer)
  }, [leaving])

  const onLeavingAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || !leaving) return
    const seq = leaving.seq
    setLeaving((prev) => (prev?.seq === seq ? null : prev))
  }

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
          <span className="quiet-pv-head-title" title={title}>
            {title}
          </span>
        </div>
      ) : null}

      <div className="quiet-pv-body-wrap">
        <div
          ref={bodyRef}
          className="quiet-pv-body dhl-overlay-scroll-hide"
          onScroll={(event) => {
            bodyScrolledRef.current = event.currentTarget.scrollTop > 0
          }}
        >
          <div className="quiet-pv-body-stack">
            <div
              key={`in:${enterSeq}:${contentKey}`}
              className={enterSeq > 0 ? 'quiet-pv-in quiet-pv-in--enter' : 'quiet-pv-in'}
              data-pv-layer="current"
              data-pv-key={contentKey}
            >
              {children}
            </div>
            {leaving ? (
              <div
                key={`out:${leaving.seq}`}
                className="quiet-pv-in quiet-pv-in--leave"
                data-pv-layer="leaving"
                data-pv-key={leaving.key}
                aria-hidden="true"
                inert
                onAnimationEnd={onLeavingAnimationEnd}
              >
                {leaving.node}
              </div>
            ) : null}
          </div>
        </div>
        <OverlayScrollbarRail scrollRef={bodyRef} compact />
      </div>

      <footer className="quiet-pv-foot">
        <span
          className="quiet-pv-time"
          data-status={hasStatus ? 'true' : undefined}
          data-tone={hasStatus ? statusTone : undefined}
        >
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
          <button
            type="button"
            className="quiet-primary"
            data-danger={primary.danger ? 'true' : undefined}
            data-submit={primary.submit ? 'true' : undefined}
            data-loading={primary.loading ? 'true' : undefined}
            disabled={primaryInert}
            aria-busy={primary.loading || undefined}
            title={primary.title}
            onClick={() => {
              if (!primaryInert) primary.onClick()
            }}
          >
            <span>{primary.label}</span>
            <Icon name={primary.loading ? 'refresh' : primary.icon ?? 'enter'} size={14} />
          </button>
        ) : null}
        </span>
      </footer>
    </section>
  )
}
