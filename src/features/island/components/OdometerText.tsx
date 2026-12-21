import { useEffect, useMemo, useRef, useState } from 'react'
import { createAppleSpring, setAppleSpringTarget, stepAppleSpring, type AppleSpring } from '@/lib/appleSpring'
import '../styles/island-subcomponents.css'

export interface OdometerTextProps {
  value: string
  reduced?: boolean
  duration?: number
  bounce?: number
}

interface CharToken {
  index: number
  isDigit: boolean
  char: string
  digit: number
}

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

/**
 * OdometerText — 机械滚轮翻字组件（Apple 弹簧驱动，按需 rAF、静止后 0% CPU）。
 */
export function OdometerText({
  value,
  reduced = false,
  duration = 0.36,
  bounce = 0.14
}: OdometerTextProps) {
  const tokens = useMemo<CharToken[]>(() => {
    const chars = Array.from(value ?? '')
    return chars.map((char, index) => {
      const isDigit = char >= '0' && char <= '9'
      return {
        index,
        isDigit,
        char,
        digit: isDigit ? Number(char) : 0
      }
    })
  }, [value])

  const springsRef = useRef<AppleSpring[]>([])
  const slotSigRef = useRef('')
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const mountedRef = useRef(false)
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  const [renderedOffsets, setRenderedOffsets] = useState<number[]>(() =>
    tokens.map(t => (t.isDigit ? t.digit : 0))
  )

  const stopRaf = () => {
    if (rafRef.current && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current)
    }
    rafRef.current = 0
    lastTsRef.current = 0
  }

  useEffect(() => {
    const nextSig = tokens.map(t => (t.isDigit ? 'd' : `s:${t.char}`)).join('|')
    const sigChanged = slotSigRef.current !== '' && slotSigRef.current !== nextSig
    slotSigRef.current = nextSig
    const snap = !mountedRef.current || reduced || sigChanged
    mountedRef.current = true

    const prev = springsRef.current
    const next: AppleSpring[] = []
    const offsets: number[] = []
    let anyMoving = false

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (!token.isDigit) {
        next.push(createAppleSpring(0, duration, bounce))
        offsets.push(0)
        continue
      }
      const existing = prev[i]
      if (existing && !snap && !reduced) {
        setAppleSpringTarget(existing, token.digit, false)
        next.push(existing)
        offsets.push(existing.x)
        if (Math.abs(existing.x - existing.target) > 0.005 || Math.abs(existing.v) > 0.005) {
          anyMoving = true
        }
      } else {
        const fresh = createAppleSpring(token.digit, duration, bounce)
        next.push(fresh)
        offsets.push(fresh.x)
      }
    }

    springsRef.current = next
    setRenderedOffsets(offsets)

    if (anyMoving && !reduced && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      if (!rafRef.current) {
        lastTsRef.current = performance.now()
        const tick = (now: number) => {
          rafRef.current = 0
          if (reducedRef.current) {
            setRenderedOffsets(springsRef.current.map(s => s.target))
            return
          }
          const dt =
            lastTsRef.current > 0 ? Math.min(0.036, Math.max(0.001, (now - lastTsRef.current) / 1000)) : 1 / 60
          lastTsRef.current = now
          const list = springsRef.current
          const nextOffsets = new Array<number>(list.length)
          let stillMoving = false
          for (let i = 0; i < list.length; i++) {
            const s = list[i]
            const moving = stepAppleSpring(s, dt, { positionEpsilon: 0.004, velocityEpsilon: 0.008 })
            nextOffsets[i] = Math.max(0, Math.min(9, s.x))
            if (moving) stillMoving = true
          }
          setRenderedOffsets(nextOffsets)
          if (stillMoving) {
            rafRef.current = window.requestAnimationFrame(tick)
          } else {
            lastTsRef.current = 0
          }
        }
        rafRef.current = window.requestAnimationFrame(tick)
      }
    } else {
      stopRaf()
    }
  }, [tokens, reduced, duration, bounce])

  useEffect(() => stopRaf, [])

  return (
    <span className="odo inline-flex items-baseline font-mono tabular-nums leading-none" aria-label={value}>
      {tokens.map((token, idx) =>
        token.isDigit ? (
          <span key={`${idx}-d`} className="odo-slot relative inline-block h-[1.15em] overflow-hidden align-middle" aria-hidden="true">
            <span
              className="odo-reel flex flex-col will-change-transform"
              style={{
                transform: `translate3d(0, ${-(Math.max(0, Math.min(9, renderedOffsets[idx] ?? token.digit)) * 1.15).toFixed(4)}em, 0)`
              }}
            >
              {DIGITS.map(d => (
                <span key={d} className="odo-digit flex h-[1.15em] items-center justify-center leading-none">
                  {d}
                </span>
              ))}
            </span>
          </span>
        ) : (
          <span key={`${idx}-${token.char}`} className="odo-static inline-flex h-[1.15em] items-center align-middle leading-none" aria-hidden="true">
            {token.char}
          </span>
        )
      )}
    </span>
  )
}

export default OdometerText
