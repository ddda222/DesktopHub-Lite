import { forwardRef, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'

export type UiButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type UiButtonSize = 'sm' | 'md' | 'lg'

/** 与像素规范匹配的按钮内图标建议尺寸（px） */
export const UI_BUTTON_ICON_SIZE: Record<UiButtonSize, number> = {
  sm: 13,
  md: 14,
  lg: 15,
}

export interface UiButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** 语义变体：主按钮 / 次按钮 / 幽灵按钮 / 危险按钮 */
  variant?: UiButtonVariant
  /** 标准高度档位：sm 24px / md 28px / lg 32px */
  size?: UiButtonSize
  /** 正方形纯图标按钮（需配合 aria-label 使用） */
  iconOnly?: boolean
  /** 胶囊形圆角（永不被自定义主题 --btn-radius 拍扁） */
  pill?: boolean
  /** 显式激活高亮态（防止 ghost / secondary 在自定义主题下被透明底洗白） */
  active?: boolean
  /** 加载中状态（自动禁用交互并显示旋转指示环） */
  loading?: boolean
  /** 进入加载态时锁定点击瞬间宽度不挤动相邻按钮（默认开启，仅非纯图标按钮生效） */
  lockWidthOnLoading?: boolean
  /** 前置图标节点 */
  leadingIcon?: ReactNode
  /** 后置图标节点 */
  trailingIcon?: ReactNode
}

/**
 * 全软件统一按钮原语：
 * 承接 4 类语义 × 3 档标准高度、状态闭环与自定义主题 v3 --btn-* 变量。
 */
export const UiButton = forwardRef<HTMLButtonElement, UiButtonProps>(function UiButton(
  {
    variant = 'secondary',
    size = 'md',
    iconOnly = false,
    pill = false,
    active = false,
    loading = false,
    lockWidthOnLoading = true,
    leadingIcon,
    trailingIcon,
    type = 'button',
    disabled = false,
    className = '',
    style,
    children,
    ...rest
  },
  ref
) {
  const innerRef = useRef<HTMLButtonElement | null>(null)
  const [lockedWidth, setLockedWidth] = useState<number | null>(null)
  const prevLoadingRef = useRef(false)

  useLayoutEffect(() => {
    if (!lockWidthOnLoading || iconOnly) return
    if (loading && !prevLoadingRef.current && innerRef.current) {
      const w = Math.ceil(innerRef.current.getBoundingClientRect().width)
      if (w > 0) setLockedWidth(w)
    } else if (!loading && prevLoadingRef.current) {
      setLockedWidth(null)
    }
    prevLoadingRef.current = loading
  }, [loading, lockWidthOnLoading, iconOnly])

  const classes = [
    'dhl-btn',
    `dhl-btn-${variant}`,
    `dhl-btn-${size}`,
    iconOnly ? 'dhl-btn-icon' : '',
    pill ? 'dhl-btn-pill' : '',
    active ? 'is-active' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  const {
    'data-dhl-part': customPart,
    ...buttonRest
  } = rest as typeof rest & { 'data-dhl-part'?: string }

  return (
    <button
      ref={(node) => {
        innerRef.current = node
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      }}
      type={type}
      className={classes}
      style={lockedWidth !== null ? { ...style, minWidth: `${lockedWidth}px` } : style}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? 'true' : undefined}
      data-dhl-part={customPart ?? `btn-${variant}`}
      data-active={active ? 'true' : 'false'}
      {...buttonRest}
    >
      {loading ? (
        <span className="dhl-btn-spinner" aria-hidden="true" />
      ) : (
        leadingIcon
      )}
      {children}
      {!loading && trailingIcon}
    </button>
  )
})

export default UiButton
