/**
 * AI Agent 单色数学曲线状态加载器（纯 SVG + 按需 rAF + 不透明混色防圆帽叠黑点）：
 * - 统一使用双纽线 ∞ / 超椭圆闭合曲线，仅以形态参数与速度区分 5 态；
 * - thinking（平稳中速）/ working（加速旋转）/ waiting（重采样圆环、减速变淡）/ done（写出对勾）/ error（写出叉号轻晃）；
 * - idle / done / error 状态下立刻停掉 rAF（0 rAF / 0 GPU）；
 * - 监听页面 visibilitychange 休眠后台帧；reducedMotion 下保持静态无形变。
 */
import { useEffect, useRef } from 'react'
import { isRbReducedMotionNow, useRbReducedMotion } from './reducedMotion'

export type AgentLoaderState = 'idle' | 'thinking' | 'working' | 'waiting' | 'done' | 'error'

export interface CurvePoint {
  x: number
  y: number
}

const DEFAULT_SAMPLES = 96
const TRAIL_SEGMENTS = 8
const CX = 12
const CY = 12

/** 采样伯努利双纽线（∞ 闭合曲线），坐标归一化至 24x24 画布内。 */
export function sampleLemniscatePoints(
  count = DEFAULT_SAMPLES,
  radius = 9.2,
  rotationRad = 0
): CurvePoint[] {
  const cosR = Math.cos(rotationRad)
  const sinR = Math.sin(rotationRad)
  const pts: CurvePoint[] = []
  for (let i = 0; i < count; i += 1) {
    const t = (i / count) * Math.PI * 2
    const denom = 1 + Math.sin(t) ** 2
    const lx = (radius * Math.cos(t)) / denom
    const ly = (radius * 0.86 * Math.sin(t) * Math.cos(t)) / denom
    pts.push({
      x: CX + lx * cosR - ly * sinR,
      y: CY + lx * sinR + ly * cosR
    })
  }
  return pts
}

/** 采样超椭圆闭合曲线（|x|^n + |y|^n = 1），支持圆角方 ↔ 星形连续过渡。 */
export function sampleSuperellipsePoints(
  count = DEFAULT_SAMPLES,
  radius = 8.4,
  exponent = 2.6,
  rotationRad = 0
): CurvePoint[] {
  const cosR = Math.cos(rotationRad)
  const sinR = Math.sin(rotationRad)
  const power = 2 / Math.max(0.6, exponent)
  const pts: CurvePoint[] = []
  for (let i = 0; i < count; i += 1) {
    const t = (i / count) * Math.PI * 2
    const ct = Math.cos(t)
    const st = Math.sin(t)
    const lx = Math.sign(ct) * Math.abs(ct) ** power * radius
    const ly = Math.sign(st) * Math.abs(st) ** power * radius
    pts.push({
      x: CX + lx * cosR - ly * sinR,
      y: CY + lx * sinR + ly * cosR
    })
  }
  return pts
}

/** 采样闭合圆环点集。 */
export function sampleCirclePoints(count = DEFAULT_SAMPLES, radius = 7.4): CurvePoint[] {
  const pts: CurvePoint[] = []
  for (let i = 0; i < count; i += 1) {
    const t = (i / count) * Math.PI * 2
    pts.push({
      x: CX + Math.cos(t) * radius,
      y: CY + Math.sin(t) * radius
    })
  }
  return pts
}

/** 对闭合曲线点集按弧长均匀重采样，使不同曲线形态间逐点连续插值。 */
export function resampleByArcLength(
  points: readonly CurvePoint[],
  targetCount = DEFAULT_SAMPLES
): CurvePoint[] {
  const n = points.length
  if (n === 0) return []
  if (n === 1) return Array.from({ length: targetCount }, () => ({ ...points[0]! }))

  const cum: number[] = [0]
  let total = 0
  for (let i = 1; i <= n; i += 1) {
    const a = points[i - 1]!
    const b = points[i % n]!
    total += Math.hypot(b.x - a.x, b.y - a.y)
    cum.push(total)
  }
  if (total <= 1e-6) {
    return Array.from({ length: targetCount }, () => ({ ...points[0]! }))
  }

  const out: CurvePoint[] = []
  let segIdx = 0
  for (let i = 0; i < targetCount; i += 1) {
    const dist = (i / targetCount) * total
    while (segIdx < n - 1 && cum[segIdx + 1]! < dist) segIdx += 1
    const segStart = cum[segIdx]!
    const segEnd = cum[segIdx + 1]!
    const frac = segEnd > segStart ? (dist - segStart) / (segEnd - segStart) : 0
    const a = points[segIdx]!
    const b = points[(segIdx + 1) % n]!
    out.push({
      x: a.x + (b.x - a.x) * frac,
      y: a.y + (b.y - a.y) * frac
    })
  }
  return out
}

function pointsToPath(points: readonly CurvePoint[], closed = true): string {
  if (points.length === 0) return ''
  const parts = points.map((p, idx) =>
    `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`
  )
  return closed ? `${parts.join(' ')} Z` : parts.join(' ')
}

function sliceTrailPath(points: readonly CurvePoint[], headPos: number, startFrac: number, endFrac: number): string {
  const n = points.length
  if (n < 2) return ''
  const segCount = Math.max(2, Math.round((endFrac - startFrac) * n))
  const parts: string[] = []
  for (let i = 0; i <= segCount; i += 1) {
    const f = startFrac + (endFrac - startFrac) * (i / segCount)
    const rawIdx = ((headPos - (1 - f) * n) % n + n) % n
    const lo = Math.floor(rawIdx)
    const hi = (lo + 1) % n
    const alpha = rawIdx - lo
    const a = points[lo]!
    const b = points[hi]!
    const x = a.x + (b.x - a.x) * alpha
    const y = a.y + (b.y - a.y) * alpha
    parts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`)
  }
  return parts.join(' ')
}

function buildStateBasePoints(
  state: AgentLoaderState,
  variant: 'lemniscate' | 'superellipse',
  rot: number
): CurvePoint[] {
  if (state === 'waiting') {
    return resampleByArcLength(sampleCirclePoints(DEFAULT_SAMPLES, 7.2), DEFAULT_SAMPLES)
  }
  if (variant === 'superellipse') {
    const exp = state === 'working' ? 1.15 : 2.7
    return resampleByArcLength(
      sampleSuperellipsePoints(DEFAULT_SAMPLES, state === 'working' ? 8.8 : 8.1, exp, rot),
      DEFAULT_SAMPLES
    )
  }
  return resampleByArcLength(sampleLemniscatePoints(DEFAULT_SAMPLES, 9.2, rot), DEFAULT_SAMPLES)
}

const DEFAULT_STATE_LABELS: Record<AgentLoaderState, string> = {
  idle: '智能体空闲',
  thinking: '思考中',
  working: '执行中',
  waiting: '等待确认',
  done: '已完成',
  error: '执行出错'
}

export interface RbAgentCurveLoaderProps {
  state: AgentLoaderState
  size?: number
  variant?: 'lemniscate' | 'superellipse'
  tone?: 'ink' | 'accent'
  label?: string
  className?: string
}

export function RbAgentCurveLoader({
  state,
  size = 18,
  variant = 'lemniscate',
  tone = 'ink',
  label,
  className = ''
}: RbAgentCurveLoaderProps) {
  const reduced = useRbReducedMotion()
  const trackRef = useRef<SVGPathElement | null>(null)
  const trailRefs = useRef<Array<SVGPathElement | null>>([])
  const animStateRef = useRef<{
    raf: number
    lastMs: number
    phase: number
    rot: number
    morphT: number
    fromPts: CurvePoint[]
    toPts: CurvePoint[]
    currentPts: CurvePoint[]
    lastActiveState: AgentLoaderState
  }>({
    raf: 0,
    lastMs: 0,
    phase: 0,
    rot: 0,
    morphT: 1,
    fromPts: buildStateBasePoints('thinking', variant, 0),
    toPts: buildStateBasePoints('thinking', variant, 0),
    currentPts: buildStateBasePoints('thinking', variant, 0),
    lastActiveState: 'thinking'
  })

  const isRunning = state === 'thinking' || state === 'working' || state === 'waiting'

  useEffect(() => {
    const rt = animStateRef.current
    if (rt.raf) {
      cancelAnimationFrame(rt.raf)
      rt.raf = 0
    }

    const staticPts = buildStateBasePoints(
      isRunning ? state : rt.lastActiveState,
      variant,
      0
    )

    if (!isRunning) {
      if (trackRef.current) trackRef.current.setAttribute('d', pointsToPath(staticPts))
      for (const el of trailRefs.current) el?.setAttribute('d', '')
      return undefined
    }

    rt.lastActiveState = state
    const applyTrail = (pts: readonly CurvePoint[], headIdx: number, fadeFactor: number) => {
      if (trackRef.current) trackRef.current.setAttribute('d', pointsToPath(pts))
      const totalArcFrac = state === 'waiting' ? 0.24 : state === 'working' ? 0.4 : 0.32
      for (let i = 0; i < TRAIL_SEGMENTS; i += 1) {
        const segEl = trailRefs.current[i]
        if (!segEl) continue
        const s0 = (i / TRAIL_SEGMENTS) * totalArcFrac
        const s1 = ((i + 1.04) / TRAIL_SEGMENTS) * totalArcFrac
        const d = sliceTrailPath(pts, headIdx, 1 - totalArcFrac + s0, 1 - totalArcFrac + s1)
        const ratio = (i + 1) / TRAIL_SEGMENTS
        const mixPct = Math.round((24 + ratio * 76) * fadeFactor)
        segEl.setAttribute('d', d)
        segEl.setAttribute('stroke-width', (1.2 + ratio * 1.35).toFixed(2))
        // 用不透明混色替代透明叠加，彻底避免圆形线帽重叠形成深色圆点
        segEl.style.stroke = `color-mix(in srgb, var(--rb-acl-ink) ${mixPct}%, var(--rb-acl-bg))`
      }
    }

    if (reduced || isRbReducedMotionNow()) {
      applyTrail(staticPts, 0, state === 'waiting' ? 0.62 : 0.92)
      return undefined
    }

    rt.fromPts = rt.currentPts.length === DEFAULT_SAMPLES ? rt.currentPts : staticPts
    rt.toPts = buildStateBasePoints(state, variant, 0)
    rt.morphT = 0
    rt.lastMs = performance.now()

    const tick = (now: number) => {
      rt.raf = 0
      if (document.hidden || isRbReducedMotionNow()) {
        applyTrail(staticPts, rt.phase * DEFAULT_SAMPLES, state === 'waiting' ? 0.62 : 0.92)
        return
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - rt.lastMs) / 1000))
      rt.lastMs = now

      const speed = state === 'working' ? 0.92 : state === 'waiting' ? 0.24 : 0.52
      const rotSpeed = state === 'working' ? 0.68 : 0
      rt.phase = (rt.phase + dt * speed) % 1
      rt.rot = (rt.rot + dt * rotSpeed) % (Math.PI * 2)
      rt.morphT = Math.min(1, rt.morphT + dt / 0.42)
      const easedMorph = 1 - (1 - rt.morphT) ** 3

      const rotatedTarget =
        rotSpeed > 0 ? buildStateBasePoints(state, variant, rt.rot) : rt.toPts
      const blended: CurvePoint[] = []
      for (let i = 0; i < DEFAULT_SAMPLES; i += 1) {
        const a = rt.fromPts[i] ?? rotatedTarget[i]!
        const b = rotatedTarget[i]!
        blended.push({
          x: a.x + (b.x - a.x) * easedMorph,
          y: a.y + (b.y - a.y) * easedMorph
        })
      }
      rt.currentPts = blended
      applyTrail(blended, rt.phase * DEFAULT_SAMPLES, state === 'waiting' ? 0.62 : 1)
      rt.raf = requestAnimationFrame(tick)
    }

    const onVisibilityChange = () => {
      if (document.hidden) {
        if (rt.raf) {
          cancelAnimationFrame(rt.raf)
          rt.raf = 0
        }
      } else if (!rt.raf) {
        rt.lastMs = performance.now()
        rt.raf = requestAnimationFrame(tick)
      }
    }

    document.addEventListener('visibilitychange', onVisibilityChange)
    rt.raf = requestAnimationFrame(tick)

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      if (rt.raf) {
        cancelAnimationFrame(rt.raf)
        rt.raf = 0
      }
    }
  }, [state, variant, reduced, isRunning])

  const srText = label ?? DEFAULT_STATE_LABELS[state]

  return (
    <span
      className={`rb-agent-curve ${className}`.trim()}
      data-state={state}
      data-tone={tone}
      style={{ width: size, height: size }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        className="rb-agent-curve__svg"
        aria-hidden="true"
      >
        <path ref={trackRef} className="rb-agent-curve__track" d="" />
        {Array.from({ length: TRAIL_SEGMENTS }).map((_, idx) => (
          <path
            key={idx}
            ref={(el) => {
              trailRefs.current[idx] = el
            }}
            className="rb-agent-curve__trail"
            d=""
          />
        ))}
        {state === 'idle' ? (
          <circle className="rb-agent-curve__idle-dot" cx="12" cy="12" r="2.2" />
        ) : null}
        <path className="rb-agent-curve__mark rb-agent-curve__mark--check" d="M6.5 12.5 L10.2 16.2 L17.6 8.2" />
        <path className="rb-agent-curve__mark rb-agent-curve__mark--cross" d="M7.5 7.5 L16.5 16.5 M16.5 7.5 L7.5 16.5" />
      </svg>
      <span className="rb-agent-curve__sr" role="status" aria-live="polite">
        {srText}
      </span>
    </span>
  )
}

export default RbAgentCurveLoader
