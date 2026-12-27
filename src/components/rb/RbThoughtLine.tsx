import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbThoughtLineProps {
  working: boolean
  label?: string
  doneLabel?: string
  steps?: readonly string[]
  showTimer?: boolean
  collapsible?: boolean
  className?: string
}

function formatElapsedDs(ds: number): string {
  if (ds < 600) return `${(ds / 10).toFixed(1)}s`
  return `${Math.floor(ds / 600)}m ${((ds % 600) / 10).toFixed(1)}s`
}

/**
 * AI 思考呼吸细线（motion/react 脉动 + CSS 扫光文字 + 等宽秒表）：
 * - 仅在 working === true 时运行呼吸、扫光与计时器；
 * - 完成后立即停止全部动画与定时器并平滑收束。
 */
export function RbThoughtLine({
  working,
  label = '思考中…',
  doneLabel = '已完成思考',
  steps = [],
  showTimer = true,
  collapsible = false,
  className = ''
}: RbThoughtLineProps) {
  const reduced = useRbReducedMotion()
  const [elapsedDs, setElapsedDs] = useState(0)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (!working) return undefined
    const startedAt = performance.now()
    setElapsedDs(0)
    const id = window.setInterval(() => {
      setElapsedDs(Math.floor((performance.now() - startedAt) / 100))
    }, 100)
    return () => window.clearInterval(id)
  }, [working])

  const canToggle = collapsible && steps.length > 0
  const text = working ? label : doneLabel

  return (
    <div
      className={`rb-thought-line ${className}`.trim()}
      data-working={working ? 'true' : 'false'}
      role="status"
      aria-live="polite"
    >
      <button
        type="button"
        className="rb-thought-line__head"
        data-toggle={canToggle ? 'true' : 'false'}
        tabIndex={canToggle ? 0 : -1}
        aria-expanded={canToggle ? expanded : undefined}
        onClick={() => {
          if (canToggle) setExpanded((prev) => !prev)
        }}
      >
        <motion.span
          className="rb-thought-line__glyph"
          aria-hidden="true"
          animate={
            working && !reduced
              ? { opacity: [0.45, 1, 0.45], scale: [0.92, 1.06, 0.92] }
              : { opacity: working ? 1 : 0.65, scale: 1 }
          }
          transition={
            working && !reduced
              ? { duration: 1.4, ease: [0.77, 0, 0.175, 1], repeat: Infinity }
              : { duration: 0.2, ease: [0.23, 1, 0.32, 1] }
          }
        >
          <svg
            width={13}
            height={13}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z" />
            <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z" />
          </svg>
        </motion.span>
        <span className="rb-thought-line__text">{text}</span>
        {showTimer && (working || elapsedDs > 0) ? (
          <span className="rb-thought-line__timer" aria-hidden="true">
            {formatElapsedDs(elapsedDs)}
          </span>
        ) : null}
        {canToggle ? (
          <svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            style={{
              transform: expanded ? 'rotate(180deg)' : 'rotate(0deg)',
              transition: reduced ? 'none' : 'transform 160ms cubic-bezier(0.23, 1, 0.32, 1)'
            }}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        ) : null}
      </button>
      {canToggle && expanded ? (
        <div className="rb-thought-line__steps">
          {steps.map((step, idx) => (
            <span key={`${idx}-${step}`}>{step}</span>
          ))}
        </div>
      ) : null}
    </div>
  )
}

export default RbThoughtLine
