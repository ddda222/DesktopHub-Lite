import type { CSSProperties } from 'react'
import { motion } from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbSpringCheckProps {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
  boxOnly?: boolean
  size?: number
  strike?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
  style?: CSSProperties
}

const TICK_PATH = 'M5 12.5 10 17.5 19 7.5'

/**
 * 弹簧绘制对勾复选框（motion/react SVG pathLength 弹性画勾）：
 * - 固定外框尺寸，选中/取消 0px 横向抖动；
 * - 颜色严格绑定主题 Token（--accent / --accent-text / --line-strong / --text）。
 */
export function RbSpringCheck({
  checked,
  onChange,
  label,
  boxOnly = false,
  size = 16,
  strike = false,
  disabled = false,
  ariaLabel,
  className = '',
  style
}: RbSpringCheckProps) {
  const reduced = useRbReducedMotion()
  const springCfg = reduced
    ? { duration: 0 }
    : { type: 'spring' as const, duration: 0.24, bounce: 0.18 }

  return (
    <button
      type="button"
      data-dhl-part="checkbox"
      data-active={checked ? 'true' : 'false'}
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      disabled={disabled}
      className={`rb-spring-check ${className}`.trim()}
      style={{ '--rb-sc-size': `${size}px`, ...style } as CSSProperties}
      onClick={(e) => {
        e.stopPropagation()
        if (!disabled) onChange(!checked)
      }}
    >
      <span className="rb-spring-check__box" aria-hidden="true">
        <span className="rb-spring-check__ring" />
        <motion.span
          className="rb-spring-check__fill"
          initial={false}
          animate={{ scale: checked ? 1 : 0, opacity: checked ? 1 : 0 }}
          transition={springCfg}
        />
        <svg className="rb-spring-check__tick" viewBox="0 0 24 24">
          <motion.path
            d={TICK_PATH}
            initial={false}
            animate={{
              pathLength: checked ? 1 : 0,
              opacity: checked ? 1 : 0
            }}
            transition={
              reduced
                ? { duration: 0 }
                : { duration: checked ? 0.2 : 0.1, delay: checked ? 0.04 : 0, ease: [0.23, 1, 0.32, 1] }
            }
          />
        </svg>
      </span>
      {!boxOnly && label ? (
        <span className="rb-spring-check__label">
          <span style={{ opacity: checked ? 0.58 : 1, transition: 'opacity 160ms ease' }}>{label}</span>
          {strike ? (
            <motion.span
              className="rb-spring-check__strike"
              aria-hidden="true"
              initial={false}
              animate={{ scaleX: checked ? 1 : 0 }}
              transition={reduced ? { duration: 0 } : { duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
            />
          ) : null}
        </span>
      ) : null}
    </button>
  )
}

export default RbSpringCheck
