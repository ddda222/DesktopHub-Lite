import { AnimatePresence, motion } from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbCodeSlotsProps {
  code: string
  copied?: boolean
  disabled?: boolean
  onCopy?: () => void
  ariaLabel?: string
  className?: string
}

/**
 * 动态 4–8 位验证码分格展示与一键复制槽（motion/react 级联弹入）：
 * - 紧贴 504px 窄岛尺寸，tabular-nums 等宽槽位零横抖；
 * - 点击整组即复制并阻断冒泡（不误触外层邮件卡片跳转），复制后原地浮现完成遮罩（0px 尺寸变化）。
 */
export function RbCodeSlots({
  code,
  copied = false,
  disabled = false,
  onCopy,
  ariaLabel,
  className = ''
}: RbCodeSlotsProps) {
  const reduced = useRbReducedMotion()
  const chars = Array.from(String(code ?? '').trim()).slice(0, 8)
  if (!chars.length) return null

  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? `复制验证码 ${chars.join('')}`}
      className={`rb-code-slots${copied ? ' is-copied' : ''} ${className}`.trim()}
      onClick={(e) => {
        e.stopPropagation()
        onCopy?.()
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation()
        }
      }}
    >
      <span className="rb-code-slots__cells" aria-hidden="true">
        {chars.map((char, idx) => (
          <motion.span
            key={`${chars.join('')}-${idx}`}
            className="rb-code-slots__cell"
            initial={reduced ? false : { opacity: 0, y: 6, scale: 0.94 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={
              reduced
                ? { duration: 0 }
                : { type: 'spring', duration: 0.28, bounce: 0.16, delay: idx * 0.022 }
            }
          >
            {char}
          </motion.span>
        ))}
      </span>
      <span className="rb-code-slots__action" aria-hidden="true">
        <svg
          width={12}
          height={12}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.9}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="9" width="12" height="12" rx="2" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
        <span>复制</span>
      </span>
      <AnimatePresence initial={false}>
        {copied ? (
          <motion.span
            key="copied-wash"
            className="rb-code-slots__wash"
            role="status"
            initial={reduced ? { opacity: 1 } : { opacity: 0, scale: 0.96 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, scale: 0.98 }}
            transition={reduced ? { duration: 0 } : { duration: 0.16, ease: [0.23, 1, 0.32, 1] }}
          >
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2.4}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m20 6-11 11-5-5" />
            </svg>
            <span>已复制</span>
          </motion.span>
        ) : null}
      </AnimatePresence>
    </button>
  )
}

export default RbCodeSlots
