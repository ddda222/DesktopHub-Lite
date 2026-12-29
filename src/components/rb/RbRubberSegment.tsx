import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode
} from 'react'
import { animate, motion, useMotionValue, useTransform } from 'motion/react'
import { useRbReducedMotion } from './reducedMotion'

export interface RbRubberSegmentOption<T extends string = string> {
  value: T
  label: string
  badge?: string
  swatch?: string
  dividerBefore?: boolean
}

export interface RbRubberSegmentProps<T extends string = string> {
  options: ReadonlyArray<RbRubberSegmentOption<T>>
  value?: T | null
  onChange: (value: T) => void
  name: string
  label: string
  size?: 'sm' | 'md'
  disabled?: boolean
  renderPreview?: (option: RbRubberSegmentOption<T>, active: boolean) => ReactNode
  className?: string
}

interface SlotBound {
  l: number
  r: number
}

const INSET = 2
const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1]
const SPRING_UI = { type: 'spring' as const, duration: 0.28, bounce: 0 }
const SPRING_MOMENTUM = { type: 'spring' as const, duration: 0.36, bounce: 0.16 }
const SPRING_RELAX = { type: 'spring' as const, duration: 0.15, bounce: 0 }
const DEADZONE = 4
const SLOP = 8
const FLICK = 120
const RUBBER = 0.55

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const rubber = (over: number, dim: number) => (over * dim * RUBBER) / (dim + RUBBER * Math.abs(over))

function nearestSlot(slots: SlotBound[], x: number): number {
  let best = 0
  for (let i = 1; i < slots.length; i++) {
    if (
      Math.abs((slots[i]!.l + slots[i]!.r) / 2 - x) <
      Math.abs((slots[best]!.l + slots[best]!.r) / 2 - x)
    ) {
      best = i
    }
  }
  return best
}

/**
 * 橡皮筋形变可拖拽分段控制器（motion/react 双边 clip-path 拉伸 + 惯性甩动吸附）：
 * - 仅用于设置窗及胶囊式分段器（绝不替换展开页无框细底线 SlidingTabs）；
 * - 严格保留 dhl-seg / --seg-* / --r-control / --r-inner 与 font-weight: 500 零横跳。
 */
export function RbRubberSegment<T extends string = string>({
  options,
  value,
  onChange,
  name,
  label,
  size = 'md',
  disabled = false,
  renderPreview,
  className = ''
}: RbRubberSegmentProps<T>) {
  const reduced = useRbReducedMotion()
  const index = options.findIndex((item) => item.value === value)
  const hasSelection = index >= 0

  const trackRef = useRef<HTMLDivElement | null>(null)
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([])
  const copyRefs = useRef<Array<HTMLSpanElement | null>>([])
  const slotsRef = useRef<SlotBound[]>([])
  const boxRef = useRef<DOMRect | null>(null)
  const committedRef = useRef(index)
  const handoffTimerRef = useRef<number>(0)
  const genRef = useRef(0)
  const dragRef = useRef<{
    id: number
    x0: number
    slot: number
    onThumb: boolean
    live: boolean
    offset: number
    w: number
    hist: Array<[number, number]>
  } | null>(null)

  const edgeL = useMotionValue(0)
  const edgeR = useMotionValue(0)
  const innerW = useMotionValue(0)
  const thumbRadius = 'var(--r-inner, 6px)'
  const clipPath = useTransform(() => {
    const right = Math.max(0, innerW.get() - edgeR.get())
    const left = Math.max(0, edgeL.get())
    return `inset(0 ${right}px 0 ${left}px round ${thumbRadius})`
  })

  const jumpTo = (i: number) => {
    if (i < 0) {
      edgeL.jump(0)
      edgeR.jump(0)
      return
    }
    const s = slotsRef.current[i]
    if (!s) return
    window.clearTimeout(handoffTimerRef.current)
    genRef.current += 1
    edgeL.jump(s.l)
    edgeR.jump(s.r)
  }

  const measure = () => {
    const track = trackRef.current
    if (!track) return
    const rect = track.getBoundingClientRect()
    boxRef.current = rect
    const nextSlots: SlotBound[] = options.map((_, i) => {
      const el = itemRefs.current[i]
      if (!el) return { l: 0, r: 0 }
      const r = el.getBoundingClientRect()
      const slot = { l: r.left - rect.left - INSET, r: r.right - rect.left - INSET }
      // 直接同步每个克隆文本层的绝对坐标与宽度，消除分隔线、缩放与字重导致的错位。
      const copyEl = copyRefs.current[i]
      if (copyEl) {
        copyEl.style.left = `${slot.l}px`
        copyEl.style.width = `${Math.max(0, slot.r - slot.l)}px`
      }
      return slot
    })
    slotsRef.current = nextSlots
    innerW.set(Math.max(0, rect.width - INSET * 2))
    jumpTo(committedRef.current)
  }

  const optionsKey = options.map((opt) => `${opt.value}:${opt.label}`).join('|')
  useLayoutEffect(() => {
    measure()
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (observer && trackRef.current) observer.observe(trackRef.current)
    document.fonts?.ready?.then(measure).catch(() => {})
    return () => observer?.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [optionsKey, size, hasSelection])

  const land = (to: number, velocity: number | null, flick: boolean, withSquash: boolean) => {
    const b = slotsRef.current[to]
    if (!b) return
    const g = ++genRef.current
    const dir = Math.sign((b.l + b.r) / 2 - (edgeL.get() + edgeR.get()) / 2) || 1
    const [lead, leadTo, trail, trailTo] = dir > 0 ? [edgeR, b.r, edgeL, b.l] : [edgeL, b.l, edgeR, b.r]
    const v = velocity === null ? 0 : clamp(velocity, -1800, 1800)
    animate(lead, leadTo, { ...(flick ? SPRING_MOMENTUM : SPRING_UI), velocity: v })
    if (!withSquash) {
      animate(trail, trailTo, { ...SPRING_UI, velocity: v })
      return
    }
    void animate(trail, trailTo + dir * 2.5, { ...SPRING_UI, velocity: v }).then(() => {
      if (genRef.current === g) animate(trail, trailTo, SPRING_RELAX)
    })
  }

  const travel = (from: number, to: number) => {
    if (to < 0) return
    const b = slotsRef.current[to]
    if (!b) return
    if (from < 0 || reduced) {
      jumpTo(to)
      return
    }
    const a = slotsRef.current[from]
    if (!a) {
      jumpTo(to)
      return
    }
    window.clearTimeout(handoffTimerRef.current)
    genRef.current += 1
    const u = 0.72 / Math.sqrt(Math.max(1, Math.abs(to - from)))
    animate(edgeL, b.l + (Math.min(a.l, b.l) - b.l) * u, { duration: 0.16, ease: EASE_OUT })
    animate(edgeR, b.r + (Math.max(a.r, b.r) - b.r) * u, { duration: 0.16, ease: EASE_OUT })
    handoffTimerRef.current = window.setTimeout(() => land(to, null, false, true), 90)
  }

  useEffect(() => {
    if (dragRef.current) return
    if (committedRef.current !== index) {
      const prev = committedRef.current
      committedRef.current = index
      travel(prev, index)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index, reduced])

  useEffect(
    () => () => {
      window.clearTimeout(handoffTimerRef.current)
      edgeL.stop()
      edgeR.stop()
    },
    [edgeL, edgeR]
  )

  const commit = (i: number) => {
    if (i < 0 || i >= options.length) return
    const opt = options[i]
    if (!opt) return
    committedRef.current = i
    if (i !== index) onChange(opt.value)
  }

  const localX = (clientX: number) => clientX - (boxRef.current?.left ?? 0) - INSET

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>, i: number) => {
    if (disabled || dragRef.current || e.button !== 0 || !trackRef.current) return
    boxRef.current = trackRef.current.getBoundingClientRect()
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      /* 忽略捕获异常 */
    }
    const x = localX(e.clientX)
    const onThumb = hasSelection && x >= edgeL.get() && x <= edgeR.get()
    dragRef.current = {
      id: e.pointerId,
      x0: x,
      slot: i,
      onThumb,
      live: false,
      offset: 0,
      w: 0,
      hist: [[e.timeStamp, x]]
    }
    if (onThumb) {
      window.clearTimeout(handoffTimerRef.current)
      genRef.current += 1
      edgeL.stop()
      edgeR.stop()
    }
  }

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.id || !d.onThumb) return
    const x = localX(e.clientX)
    d.hist.push([e.timeStamp, x])
    if (d.hist.length > 8) d.hist.shift()
    if (!d.live) {
      if (Math.abs(x - d.x0) < DEADZONE) return
      d.live = true
      d.offset = d.x0 - edgeL.get()
      d.w = edgeR.get() - edgeL.get()
      if (trackRef.current) trackRef.current.dataset.held = 'true'
    }
    const width = innerW.get()
    const l = x - d.offset
    const maxL = Math.max(0, width - d.w)
    if (reduced) {
      const c = clamp(l, 0, maxL)
      edgeL.set(c)
      edgeR.set(c + d.w)
    } else if (l < 0) {
      edgeL.set(0)
      edgeR.set(Math.max(0, d.w - rubber(-l, d.w)))
    } else if (l > maxL) {
      edgeR.set(width)
      edgeL.set(Math.min(width, maxL + rubber(l - maxL, d.w)))
    } else {
      edgeL.set(l)
      edgeR.set(l + d.w)
    }
  }

  const finishDrag = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.id) return
    dragRef.current = null
    if (trackRef.current) delete trackRef.current.dataset.held
    if (cancelled) {
      if (d.onThumb) jumpTo(committedRef.current)
      return
    }
    const x = localX(e.clientX)
    if (!d.live) {
      if (Math.abs(x - d.x0) <= SLOP && d.slot !== committedRef.current) {
        const from = committedRef.current
        commit(d.slot)
        travel(from, d.slot)
      } else if (d.onThumb) {
        if (reduced) jumpTo(committedRef.current)
        else land(committedRef.current, null, false, false)
      }
      return
    }
    const recent = d.hist.filter(([t]) => e.timeStamp - t <= 100)
    let velocity = 0
    if (recent.length >= 2) {
      const [t0, x0] = recent[0]!
      const [t1, x1] = recent[recent.length - 1]!
      if (t1 - t0 >= 8) velocity = ((x1 - x0) / (t1 - t0)) * 1000
    }
    const flick = Math.abs(velocity) > FLICK
    let to = nearestSlot(slotsRef.current, (edgeL.get() + edgeR.get()) / 2 + velocity * 0.08)
    if (flick && to === committedRef.current) {
      to = clamp(to + Math.sign(velocity), 0, options.length - 1)
    }
    commit(to)
    if (reduced) jumpTo(to)
    else land(to, velocity, flick, flick)
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return
    const last = options.length - 1
    const base = index >= 0 ? index : 0
    let next: number | null = null
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = clamp(base + 1, 0, last)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = clamp(base - 1, 0, last)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = last
    if (next === null) return
    e.preventDefault()
    if (next === index) return
    const prev = committedRef.current
    commit(next)
    travel(prev, next)
    itemRefs.current[next]?.focus()
  }

  const renderLabel = (opt: RbRubberSegmentOption<T>, active: boolean) => (
    <span className="seg-text inline-flex items-center gap-[5px]">
      {opt.swatch ? (
        <span className="seg-swatch" style={{ background: opt.swatch }} aria-hidden="true" />
      ) : null}
      {renderPreview ? renderPreview(opt, active) : null}
      <span className="seg-label-text">{opt.label}</span>
      {opt.badge ? <span className="seg-badge">{opt.badge}</span> : null}
    </span>
  )

  return (
    <div
      ref={trackRef}
      data-dhl-part="segmented"
      role="radiogroup"
      aria-label={label}
      aria-disabled={disabled || undefined}
      data-name={name}
      className={`seg dhl-seg dhl-seg-${size} has-thumb rb-rubber-segment ${className}`.trim()}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishDrag(e, false)}
      onPointerCancel={(e) => finishDrag(e, true)}
      onLostPointerCapture={(e) => finishDrag(e, true)}
    >
      {options.map((opt, i) => {
        const active = i === index
        return (
          <Fragment key={opt.value}>
            {opt.dividerBefore ? <span className="seg-divider" aria-hidden="true" /> : null}
            <button
              ref={(el) => {
                itemRefs.current[i] = el
              }}
              type="button"
              role="radio"
              aria-checked={active}
              tabIndex={active || (!hasSelection && i === 0) ? 0 : -1}
              disabled={disabled}
              className={`seg-item dhl-seg-item rb-rubber-segment__item${active ? ' is-on' : ''}`}
              onPointerDown={(e) => handlePointerDown(e, i)}
              onKeyDown={handleKeyDown}
              onClick={(e) => {
                if (e.detail !== 0 || i === index) return
                const prev = committedRef.current
                commit(i)
                travel(prev, i)
              }}
            >
              {renderLabel(opt, active)}
            </button>
          </Fragment>
        )
      })}
      {hasSelection ? (
        <motion.div className="rb-rubber-segment__thumb" aria-hidden="true" style={{ clipPath }}>
          {options.map((opt, i) => (
            <span
              key={opt.value}
              ref={(el) => {
                copyRefs.current[i] = el
              }}
              className="rb-rubber-segment__copy"
            >
              {renderLabel(opt, i === index)}
            </span>
          ))}
        </motion.div>
      ) : null}
    </div>
  )
}

export default RbRubberSegment
