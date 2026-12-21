import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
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
// 三圈数字轨道（中圈 10..19 为静止基准），保证 0/9 柔和过冲不撞墙且支持 9→0 / 0→9 最短路径
const REEL_DIGITS = [...DIGITS, ...DIGITS, ...DIGITS]
const MID_BASE = 10

function wrapDigit(n: number): number {
  return ((Math.round(n) % 10) + 10) % 10
}

function applyReelTransform(el: HTMLSpanElement | null | undefined, pos: number): void {
  if (!el) return
  const clamped = Math.max(0.2, Math.min(28.8, pos))
  el.style.transform = `translate3d(0, ${-(clamped * 1.15).toFixed(4)}em, 0)`
}

/**
 * OdometerText — 机械滚轮翻字组件（Apple 弹簧驱动，rAF 直写 DOM transform 零重渲染，静止后 0% CPU）。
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
  const reelRefs = useRef<(HTMLSpanElement | null)[]>([])
  const slotSigRef = useRef('')
  const rafRef = useRef(0)
  const lastTsRef = useRef(0)
  const mountedRef = useRef(false)
  const reducedRef = useRef(reduced)
  reducedRef.current = reduced

  const stopRaf = () => {
    if (rafRef.current && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current)
    }
    rafRef.current = 0
    lastTsRef.current = 0
  }

  useLayoutEffect(() => {
    const nextSig = tokens.map(t => (t.isDigit ? 'd' : `s:${t.char}`)).join('|')
    const sigChanged = slotSigRef.current !== '' && slotSigRef.current !== nextSig
    slotSigRef.current = nextSig
    const snap = !mountedRef.current || reduced || sigChanged
    mountedRef.current = true

    const prev = springsRef.current
    const next: AppleSpring[] = []
    let anyMoving = false

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]
      if (!token.isDigit) {
        next.push(createAppleSpring(MID_BASE, duration, bounce))
        continue
      }
      const existing = prev[i]
      if (existing && !snap && !reduced) {
        // 最短路径滚动（如 9→0 走 +1，0→9 走 -1）
        const prevDigit = wrapDigit(existing.target)
        let delta = token.digit - prevDigit
        if (delta > 5) delta -= 10
        else if (delta < -5) delta += 10
        let nextTarget = existing.target + delta
        // 预先将位置与目标规整回中圈安全区，避免连续跨圈越界
        while (nextTarget < 5) {
          existing.x += 10
          existing.target += 10
          nextTarget += 10
        }
        while (nextTarget > 24) {
          existing.x -= 10
          existing.target -= 10
          nextTarget -= 10
        }
        setAppleSpringTarget(existing, nextTarget, false)
        next.push(existing)
        applyReelTransform(reelRefs.current[i], existing.x)
        if (Math.abs(existing.x - existing.target) > 0.005 || Math.abs(existing.v) > 0.005) {
          anyMoving = true
        }
      } else {
        const fresh = createAppleSpring(MID_BASE + token.digit, duration, bounce)
        next.push(fresh)
        applyReelTransform(reelRefs.current[i], fresh.x)
      }
    }

    springsRef.current = next

    if (anyMoving && !reduced && typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      if (!rafRef.current) {
        lastTsRef.current = performance.now()
        const tick = (now: number) => {
          rafRef.current = 0
          const list = springsRef.current
          if (reducedRef.current) {
            for (let i = 0; i < list.length; i++) {
              const s = list[i]
              const normalized = MID_BASE + wrapDigit(s.target)
              s.x = normalized
              s.target = normalized
              s.v = 0
              applyReelTransform(reelRefs.current[i], normalized)
            }
            lastTsRef.current = 0
            return
          }
          const dt =
            lastTsRef.current > 0 ? Math.min(0.036, Math.max(0.001, (now - lastTsRef.current) / 1000)) : 1 / 60
          lastTsRef.current = now
          let stillMoving = false
          for (let i = 0; i < list.length; i++) {
            const s = list[i]
            const moving = stepAppleSpring(s, dt, { positionEpsilon: 0.004, velocityEpsilon: 0.008 })
            if (moving) {
              stillMoving = true
              applyReelTransform(reelRefs.current[i], s.x)
            } else {
              // 静止收敛后无痕归一化回中圈，保证下次滚动余量充足
              const normalized = MID_BASE + wrapDigit(s.target)
              s.x = normalized
              s.target = normalized
              s.v = 0
              applyReelTransform(reelRefs.current[i], normalized)
            }
          }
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
              ref={el => {
                reelRefs.current[idx] = el
              }}
              className="odo-reel flex flex-col will-change-transform"
            >
              {REEL_DIGITS.map((d, dIdx) => (
                <span key={dIdx} className="odo-digit flex h-[1.15em] items-center justify-center leading-none">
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
