import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { isRbReducedMotionNow } from './reducedMotion'

export interface RbCounterProps {
  /** 数值；传 null/undefined/NaN 且指定 placeholder 时原地柔和淡切为占位文本 */
  value: number | null | undefined
  prefix?: string
  suffix?: string
  decimals?: number
  minDigits?: number
  /** 便捷补零位数（等价于 minDigits，如时钟分钟传 padTo={2}） */
  padTo?: number
  locale?: string
  format?: Intl.NumberFormatOptions
  /** 无有效数值时的占位文案（如 "--" / "超时"） */
  placeholder?: string
  /** 可选外部格式签名，变化时原地淡切而非错误滚动数字 */
  formatSignature?: string
  /** 高频数值节流间隔（毫秒），默认 0 不节流，延迟/流量等建议传 350 */
  throttleMs?: number
  /** 紧凑模式下连续滚字动画的最小冷却间隔（毫秒），冷却期内直接极简落位，避免 180Hz 合成轰炸 */
  rollCooldownMs?: number
  /** 可选外部减弱动效覆盖（与全局 data-reduced-motion 取或） */
  reduced?: boolean
  duration?: number
  stagger?: number
  bounce?: number
  tabular?: boolean
  /** 紧凑锁宽模式：用于收起态胶囊与高密度读数（禁文本 I-beam 光标、line-height: 1、数字位变化不做 JS 扩宽抖动） */
  compact?: boolean
  className?: string
  style?: CSSProperties
}

interface CounterSlot {
  key: string
  kind: 'digit' | 'symbol'
  digit: number
  text: string
  rank: number
  start: number
}

interface EngineItem {
  kind: 'digit' | 'symbol'
  rank: number
  pos: number
  vel: number
  target: number
  shown: number
  shownVel: number
  shownTarget: number
  wait: number
  exiting: boolean
  natural: number
  el: HTMLElement | null
  strip: HTMLElement | null
  numerals: HTMLElement[] | null
  /** 该槽位 DOM 首次挂载时的数字基准（用于零差异跳过首帧写入） */
  mountedStart: number
  /** 最近一次写入 DOM 的浮点/整数位置（NaN 表示尚未同步） */
  lastPaintedPos: number
  /** 紧凑模式下 0..9 数字当前位于 DOM 的格偏移，仅更新可见区间内真实变化的节点 */
  numeralOffsets: number[] | null
  /** 最近一次实际写入的宽与不透明度变量缓存，避免静止位冗余 DOM Mutation */
  lastPaintedWidth: string
  lastPaintedShown: string
  /** 紧凑模式待播放的滚动格数（播放后清零） */
  roll: number
  rollAnim: Animation | null
}

const TAU = Math.PI * 2
/** 紧凑读数常驻屏幕且每秒刷新：单次短滚动交给合成器，不逐帧改写 DOM */
const COMPACT_ROLL_MS = 240
const COMPACT_ROLL_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const NUMERIC_PARTS = new Set(['integer', 'group', 'decimal', 'fraction'])
const useIsoLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const mod = (value: number, base: number) => ((value % base) + base) % base
const wrap = (offset: number) => mod(offset + 5, 10) - 5

function stepBetween(from: number, to: number, direction: 'up' | 'down' | 'shortest'): number {
  const up = mod(to - from, 10)
  if (direction === 'up') return up
  if (direction === 'down') return up === 0 ? 0 : up - 10
  return up > 5 ? up - 10 : up
}

function createFormatter(locale: string, options: Intl.NumberFormatOptions): Intl.NumberFormat {
  try {
    return new Intl.NumberFormat(locale, options)
  } catch {
    return new Intl.NumberFormat('en-US')
  }
}

function digitsFor(formatter: Intl.NumberFormat): string[] {
  const { locale, numberingSystem } = formatter.resolvedOptions()
  const plain = createFormatter(locale, { numberingSystem, useGrouping: false })
  return Array.from({ length: 10 }, (_, digit) => plain.format(digit))
}

function buildSlots(formatter: Intl.NumberFormat, digits: string[], value: number): CounterSlot[] {
  const parts = formatter.formatToParts(value)
  let first = -1
  let last = -1
  let place = 0
  parts.forEach((part, index) => {
    if (!NUMERIC_PARTS.has(part.type)) return
    if (first < 0) first = index
    last = index
    if (part.type === 'integer') place += [...part.value].length
  })
  let fraction = 0
  const counts: Record<string, number> = {}
  const slots: CounterSlot[] = []
  parts.forEach((part, index) => {
    if (part.type === 'integer' || part.type === 'fraction') {
      ;[...part.value].forEach((char) => {
        const digit = Math.max(0, digits.indexOf(char))
        if (part.type === 'integer') {
          place -= 1
          slots.push({ key: `i${place}`, kind: 'digit', digit, text: '', rank: -2 * place, start: digit })
        } else {
          slots.push({ key: `f${fraction}`, kind: 'digit', digit, text: '', rank: 1 + fraction, start: digit })
          fraction += 1
        }
      })
    } else if (part.type === 'group') {
      slots.push({ key: `g${place}`, kind: 'symbol', digit: 0, text: part.value, rank: 1 - 2 * place, start: 0 })
    } else if (part.type === 'decimal') {
      slots.push({ key: 'd', kind: 'symbol', digit: 0, text: part.value, rank: 0.5, start: 0 })
    } else {
      const before = first < 0 || index < first
      const name = `${before ? 'p' : 's'}-${part.type}`
      counts[name] = (counts[name] ?? 0) + 1
      slots.push({
        key: `${name}-${counts[name]}`,
        kind: 'symbol',
        digit: 0,
        text: part.value,
        rank: before ? -10000 - (first - index) : 10000 + (index - last),
        start: 0
      })
    }
  })
  return slots
}

function makeItem(slot: CounterSlot, position: number, shown: number, mountedStart = slot.start): EngineItem {
  return {
    kind: slot.kind,
    rank: slot.rank,
    pos: position,
    vel: 0,
    target: position,
    shown,
    shownVel: 0,
    shownTarget: shown,
    wait: 0,
    exiting: false,
    natural: 0,
    el: null,
    strip: null,
    numerals: null,
    mountedStart,
    lastPaintedPos: Number.NaN,
    numeralOffsets: null,
    lastPaintedWidth: '',
    lastPaintedShown: '',
    roll: 0,
    rollAnim: null
  }
}

/**
 * 机械翻滚数字组件（纯 React + CSS + 按需弹簧翻滚 rAF）：
 * - 移除 SVG feGaussianBlur，保持 WebView2 零滤镜重绘税；
 * - 默认首帧静态到位，仅在数值变化时触发竖向滚屏并在稳定后立即停帧；
 * - 强制 tabular-nums 与可选节流，避免数字更新引起横向抖动。
 */
export function RbCounter({
  value,
  prefix,
  suffix,
  decimals,
  minDigits = 1,
  padTo,
  locale = 'en-US',
  format,
  placeholder,
  formatSignature,
  throttleMs = 0,
  rollCooldownMs = 0,
  reduced = false,
  duration = 0.42,
  stagger = 0.03,
  bounce = 0.14,
  tabular = true,
  compact = false,
  className = '',
  style
}: RbCounterProps) {
  const effectiveMinDigits = padTo !== undefined ? padTo : minDigits
  const isValidNumber = typeof value === 'number' && Number.isFinite(value)
  const safeInput = isValidNumber ? (Object.is(value, -0) ? 0 : value) : 0
  const showPlaceholder = !isValidNumber && placeholder !== undefined
  const [displayValue, setDisplayValue] = useState(safeInput)
  const [morphing, setMorphing] = useState(false)
  const morphTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const lastEmitRef = useRef(0)

  const formatKey = JSON.stringify(format ?? {})
  const signature = `${showPlaceholder ? 'p' : 'n'}|${prefix ?? ''}|${suffix ?? ''}|${decimals ?? ''}|${formatKey}|${formatSignature ?? ''}`
  const prevSignatureRef = useRef(signature)

  useEffect(() => {
    if (prevSignatureRef.current !== signature) {
      prevSignatureRef.current = signature
      clearTimeout(throttleTimerRef.current)
      lastEmitRef.current = performance.now()
      // 格式/单位/占位跳变时同步刷新显示值，避免旧数值顶着新单位残留 250ms
      setDisplayValue(safeInput)
      // 格式/单位/占位跳变时不做滚轮乱滚，改用原地柔和淡切
      if (!isRbReducedMotionNow()) {
        setMorphing(true)
        clearTimeout(morphTimerRef.current)
        morphTimerRef.current = setTimeout(() => setMorphing(false), 180)
      }
      // 同步清空旧数字位缓存，避免切换回来时从过期数值乱跳
      engineRef.current.ready = false
      engineRef.current.items.forEach((item) => {
        item.rollAnim?.cancel()
        item.rollAnim = null
      })
      engineRef.current.items.clear()
      if (engineRef.current.raf) {
        cancelAnimationFrame(engineRef.current.raf)
        engineRef.current.raf = 0
      }
    }
  }, [signature, safeInput])

  useEffect(() => {
    return () => clearTimeout(morphTimerRef.current)
  }, [])

  useEffect(() => {
    if (showPlaceholder) return
    if (throttleMs <= 0) {
      setDisplayValue(safeInput)
      return
    }
    const now = performance.now()
    const elapsed = now - lastEmitRef.current
    if (elapsed >= throttleMs) {
      lastEmitRef.current = now
      setDisplayValue(safeInput)
      return
    }
    clearTimeout(throttleTimerRef.current)
    throttleTimerRef.current = setTimeout(() => {
      lastEmitRef.current = performance.now()
      setDisplayValue(safeInput)
    }, throttleMs - elapsed)
  }, [safeInput, throttleMs, showPlaceholder])

  useEffect(() => () => clearTimeout(throttleTimerRef.current), [])

  const rowRef = useRef<HTMLSpanElement | null>(null)
  const measureRef = useRef<HTMLSpanElement | null>(null)

  const formatter = useMemo(() => {
    const options: Intl.NumberFormatOptions = { ...JSON.parse(formatKey) }
    if (decimals !== undefined) {
      const fixed = clamp(Math.round(decimals), 0, 10)
      options.minimumFractionDigits = fixed
      options.maximumFractionDigits = fixed
    }
    if (effectiveMinDigits > 1) options.minimumIntegerDigits = clamp(Math.round(effectiveMinDigits), 1, 21)
    return createFormatter(locale, options)
  }, [locale, formatKey, decimals, effectiveMinDigits])

  const digits = useMemo(() => digitsFor(formatter), [formatter])
  const slots = useMemo(() => buildSlots(formatter, digits, displayValue), [formatter, digits, displayValue])
  const label = useMemo(() => formatter.format(displayValue), [formatter, displayValue])
  const [list, setList] = useState<CounterSlot[]>(slots)

  const engineRef = useRef<{
    items: Map<string, EngineItem>
    raf: number
    last: number
    ready: boolean
    value: number
    widths: number[]
    lastRollAt: number
  }>({ items: new Map(), raf: 0, last: 0, ready: false, value: displayValue, widths: [], lastRollAt: -Infinity })

  const cfgRef = useRef({
    duration: Math.max(0.08, duration),
    bounce: clamp(bounce, 0, 0.8),
    stagger: Math.max(0, stagger),
    tabular,
    compact,
    rollCooldownMs: Math.max(0, rollCooldownMs),
    reduced
  })
  cfgRef.current = {
    duration: Math.max(0.08, duration),
    bounce: clamp(bounce, 0, 0.8),
    stagger: Math.max(0, stagger),
    tabular,
    compact,
    rollCooldownMs: Math.max(0, rollCooldownMs),
    reduced
  }

  /** 按需惰性测量非紧凑模式动态位宽（首帧挂载零同步 getBoundingClientRect 回流）。 */
  const ensureDigitWidths = (): number[] => {
    const e = engineRef.current
    if (e.widths.length > 0) return e.widths
    const row = measureRef.current
    if (!row) return e.widths
    if (cfgRef.current.tabular) {
      const first = row.firstElementChild as HTMLElement | null
      const w = first ? first.getBoundingClientRect().width : 0
      if (w > 0) e.widths = Array<number>(10).fill(w)
    } else {
      const measured = Array.from(row.children).map((child) => child.getBoundingClientRect().width)
      if (measured.some((w) => w > 0)) e.widths = measured
    }
    return e.widths
  }

  const paint = (item: EngineItem, compactRollStep = 0) => {
    const el = item.el
    if (!el) return
    const s = cfgRef.current
    const shown = clamp(item.shown, 0, 1)
    const resting = item.pos === item.target && item.vel === 0
    let nextWidth = ''
    if (item.kind === 'digit') {
      if (s.compact) {
        const targetDigit = mod(Math.round(item.pos), 10)
        // 紧凑模式静止位零 DOM 写入；变化位仅更新滚动可视窗口内真正发生位移的少量数字
        if (item.lastPaintedPos !== targetDigit || compactRollStep !== 0) {
          const numerals = item.numerals
          const offsets = item.numeralOffsets
          if (numerals && offsets) {
            const minOff = Math.min(-compactRollStep, 0)
            const maxOff = Math.max(-compactRollStep, 0)
            for (let n = 0; n < numerals.length; n++) {
              const desired = wrap(n - targetDigit)
              const current = offsets[n]!
              if (desired === current) continue
              if (desired >= minOff && desired <= maxOff) {
                numerals[n]!.style.transform = `translateY(${desired * 100}%)`
                offsets[n] = desired
              } else if (current >= minOff && current <= maxOff) {
                // 原先落在可见区间的旧数字，仅当它不再是本次滚入区成员时挪出可视窗外 1 格
                const parked = compactRollStep >= 0 ? minOff - 1 : maxOff + 1
                numerals[n]!.style.transform = `translateY(${parked * 100}%)`
                offsets[n] = parked
              }
            }
          }
          item.lastPaintedPos = targetDigit
        }
      } else {
        if (item.lastPaintedPos !== item.pos) {
          const numerals = item.numerals
          if (numerals) {
            for (let n = 0; n < numerals.length; n++) {
              numerals[n]!.style.transform = `translateY(${(wrap(n - item.pos) * 100).toFixed(3)}%)`
            }
          }
          item.lastPaintedPos = item.pos
        }
        if (!(shown >= 1 && (s.tabular || resting))) {
          const widths = ensureDigitWidths()
          const at = mod(item.pos, 10)
          const low = Math.floor(at)
          const from = widths[low % 10] ?? 0
          const to = widths[(low + 1) % 10] ?? from
          nextWidth = `${((from + (to - from) * (at - low)) * shown).toFixed(2)}px`
        }
      }
    } else if (!s.compact && shown < 1) {
      nextWidth = `${(item.natural * shown).toFixed(2)}px`
    }
    if (item.lastPaintedWidth !== nextWidth) {
      el.style.width = nextWidth
      item.lastPaintedWidth = nextWidth
    }
    const nextShown = shown >= 1 ? '' : shown.toFixed(3)
    if (item.lastPaintedShown !== nextShown) {
      el.style.setProperty('--rb-counter-shown', nextShown)
      item.lastPaintedShown = nextShown
    }
  }

  const frame = (now: number) => {
    const e = engineRef.current
    e.raf = 0
    const s = cfgRef.current
    const elapsed = clamp((now - e.last) / 1000, 0, 1 / 20)
    e.last = now
    const reducedNow = s.reduced || isRbReducedMotionNow()
    const omega = TAU / s.duration
    const zeta = 1 - s.bounce
    const presence = TAU / (s.duration * 0.85)
    const done: string[] = []
    let busy = false

    e.items.forEach((item, key) => {
      if (reducedNow) {
        item.wait = 0
        item.pos = item.target
        item.vel = 0
        item.shown = item.shownTarget
        item.shownVel = 0
      } else {
        let left = elapsed
        if (item.wait > 0) {
          const used = Math.min(item.wait, left)
          item.wait -= used
          left -= used
        }
        if (left > 0) {
          const steps = Math.ceil(left * 240)
          const dt = left / steps
          for (let i = 0; i < steps; i++) {
            item.vel += (-omega * omega * (item.pos - item.target) - 2 * zeta * omega * item.vel) * dt
            item.pos += item.vel * dt
            item.shownVel += (-presence * presence * (item.shown - item.shownTarget) - 2 * presence * item.shownVel) * dt
            item.shown += item.shownVel * dt
          }
        }
      }
      const settled =
        item.wait <= 0 &&
        Math.abs(item.pos - item.target) < 0.002 &&
        Math.abs(item.vel) < 0.02 &&
        Math.abs(item.shown - item.shownTarget) < 0.002 &&
        Math.abs(item.shownVel) < 0.02
      if (settled) {
        item.target = mod(Math.round(item.target), 10)
        item.pos = item.target
        item.vel = 0
        item.shown = item.shownTarget
        item.shownVel = 0
        if (item.exiting) done.push(key)
      } else {
        busy = true
      }
      paint(item)
    })

    if (done.length) {
      done.forEach((key) => e.items.delete(key))
      setList((previous) => previous.filter((slot) => !done.includes(slot.key)))
    }
    if (busy) {
      e.raf = requestAnimationFrame(frame)
    }
  }

  const kick = () => {
    const e = engineRef.current
    if (e.raf || typeof window === 'undefined') return
    e.last = performance.now()
    e.raf = requestAnimationFrame(frame)
  }

  useIsoLayoutEffect(() => {
    const e = engineRef.current
    const s = cfgRef.current
    if (!e.ready) {
      slots.forEach((slot) => e.items.set(slot.key, makeItem(slot, slot.kind === 'digit' ? slot.digit : 0, 1)))
      e.ready = true
      e.value = displayValue
      // 单位/格式切换会清空引擎：数位列表必须同步换新，否则旧数字会顶着新单位停留到下次刷新
      setList(slots)
      return
    }
    const previous = e.value
    e.value = displayValue
    const trend: 'up' | 'down' | 'shortest' =
      Math.abs(displayValue) > Math.abs(previous)
        ? 'up'
        : Math.abs(displayValue) < Math.abs(previous)
          ? 'down'
          : 'shortest'
    const nextKeys = new Set(slots.map((slot) => slot.key))
    const moving: EngineItem[] = []
    slots.forEach((slot) => {
      let item = e.items.get(slot.key)
      if (!item) {
        const initialStart = s.compact ? slot.digit : 0
        item = makeItem(slot, initialStart, s.compact ? 1 : 0, initialStart)
        e.items.set(slot.key, item)
      }
      item.exiting = false
      item.shownTarget = 1
      item.rank = slot.rank
      if (slot.kind !== 'digit') {
        if (s.compact) item.shown = 1
        return
      }
      if (s.compact) {
        // 最短路径保证旧数字始终落在 ±5 格的数字带内；新出现的数位直接到位
        const from = mod(Math.round(item.target), 10)
        item.roll = item.el ? stepBetween(from, slot.digit, 'shortest') : 0
        item.target = slot.digit
        item.pos = slot.digit
        item.vel = 0
        item.shown = 1
        item.shownVel = 0
        item.wait = 0
        return
      }
      const step = stepBetween(mod(Math.round(item.target), 10), slot.digit, trend)
      if (step !== 0 || item.shown < 1) {
        item.target += step
        moving.push(item)
      }
    })
    e.items.forEach((item, key) => {
      if (nextKeys.has(key) || item.exiting) return
      if (s.compact) {
        // 紧凑锁宽模式下立即卸下多余旧位，确保位数缩减时不留幽灵空隙且零扩宽重排
        item.rollAnim?.cancel()
        e.items.delete(key)
        return
      }
      item.exiting = true
      item.shownTarget = 0
      if (item.kind !== 'digit') return
      item.target += stepBetween(mod(Math.round(item.target), 10), 0, trend)
      moving.push(item)
    })
    moving
      .sort((a, b) => b.rank - a.rank)
      .forEach((item, order) => {
        item.wait = order * s.stagger
      })
    e.items.forEach((item, key) => {
      if (item.kind !== 'symbol' || key[0] !== 'g') return
      const owner = e.items.get(`i${key.slice(1)}`)
      if (owner && (owner.shown < 1 || owner.shownTarget < 1)) item.wait = owner.wait
    })
    setList((prev) => {
      const known = new Map(prev.map((slot) => [slot.key, slot]))
      const merged: CounterSlot[] = slots.map((slot) => ({
        ...slot,
        start: known.get(slot.key)?.start ?? (s.compact ? slot.digit : 0)
      }))
      if (!s.compact) {
        prev.forEach((slot) => {
          if (!nextKeys.has(slot.key)) merged.push(slot)
        })
      }
      merged.sort((a, b) => a.rank - b.rank)
      const same =
        merged.length === prev.length &&
        merged.every(
          (slot, idx) =>
            slot.key === prev[idx]!.key &&
            slot.digit === prev[idx]!.digit &&
            slot.text === prev[idx]!.text
        )
      return same ? prev : merged
    })
    if (!s.compact) kick()
  }, [slots])

  useIsoLayoutEffect(() => {
    const row = rowRef.current
    if (!row) return
    const e = engineRef.current
    const s = cfgRef.current
    const reducedNow = s.reduced || isRbReducedMotionNow()
    const now = s.compact && s.rollCooldownMs > 0 ? performance.now() : 0
    let allowRollAnim = !reducedNow && (s.rollCooldownMs <= 0 || now - e.lastRollAt >= s.rollCooldownMs)
    let startedRollThisCommit = false

    row.querySelectorAll<HTMLElement>('[data-rb-slot]').forEach((el) => {
      const item = e.items.get(el.dataset.rbSlot ?? '')
      if (!item) return
      const isNewEl = item.el !== el
      if (isNewEl) {
        item.el = el
        item.lastPaintedWidth = ''
        item.lastPaintedShown = ''
        if (item.kind === 'digit') {
          item.numerals = Array.from(el.querySelectorAll<HTMLElement>('[data-rb-numeral]'))
          item.strip = el.querySelector<HTMLElement>('.rb-counter__strip')
          item.numeralOffsets = Array.from({ length: 10 }, (_, n) => wrap(n - item.mountedStart))
          item.lastPaintedPos = item.mountedStart
        } else {
          item.numerals = null
          item.strip = null
          item.numeralOffsets = null
          item.lastPaintedPos = Number.NaN
        }
      }
      if (item.kind !== 'digit' && !s.compact && (item.shown < 1 || item.shownTarget < 1) && item.natural <= 0) {
        item.natural = el.firstElementChild?.getBoundingClientRect().width ?? 0
      }

      const step = item.roll
      item.roll = 0
      if (step === 0) {
        paint(item, 0)
        return
      }

      item.rollAnim?.cancel()
      item.rollAnim = null
      const strip = item.strip
      const canAnimate = allowRollAnim && Boolean(strip && typeof strip.animate === 'function')
      paint(item, canAnimate ? step : 0)
      if (!canAnimate || !strip) return
      const anim = strip.animate(
        [{ transform: `translateY(${step * 100}%)` }, { transform: 'translateY(0)' }],
        { duration: COMPACT_ROLL_MS, easing: COMPACT_ROLL_EASE }
      )
      item.rollAnim = anim
      const release = () => {
        if (item.rollAnim === anim) item.rollAnim = null
      }
      anim.onfinish = release
      anim.oncancel = release
      startedRollThisCommit = true
    })

    if (startedRollThisCommit && s.rollCooldownMs > 0) {
      e.lastRollAt = now
    }
  }, [list])

  useEffect(() => {
    if (compact) return undefined
    let alive = true
    // 字体加载就绪后仅清空旧缓存，绝不主动调 getBoundingClientRect 触发强制回流
    document.fonts?.ready
      ?.then(() => {
        if (alive) engineRef.current.widths = []
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [compact])

  useEffect(() => {
    const e = engineRef.current
    return () => {
      if (e.raf) {
        cancelAnimationFrame(e.raf)
        e.raf = 0
      }
      e.items.forEach((item) => {
        item.rollAnim?.cancel()
        item.rollAnim = null
      })
    }
  }, [])

  const copyableText = showPlaceholder ? (placeholder ?? '') : `${prefix ?? ''}${label}${suffix ?? ''}`

  if (showPlaceholder) {
    return (
      <span
        className={`rb-counter${compact ? ' is-compact' : ''}${morphing ? ' is-morphing' : ''} ${className}`.trim()}
        style={{
          fontVariantNumeric: tabular ? 'tabular-nums lining-nums' : undefined,
          ...style
        }}
      >
        <span className="rb-counter__placeholder">{placeholder}</span>
      </span>
    )
  }

  return (
    <span
      className={`rb-counter${compact ? ' is-compact' : ''}${morphing ? ' is-morphing' : ''} ${className}`.trim()}
      style={{
        fontVariantNumeric: tabular ? 'tabular-nums lining-nums' : undefined,
        ...style
      }}
    >
      {/* 可选中复制的纯值读数层：框选/复制永远得到干净的 ¥1931.64 / 67ms，绝不混入 0123456789 */}
      <span className="rb-counter__copy">{copyableText}</span>
      <span ref={rowRef} className="rb-counter__row" aria-hidden="true">
        {prefix ? <span className="rb-counter__affix">{prefix}</span> : null}
        {list.map((slot) =>
          slot.kind === 'digit' ? (
            <span key={slot.key} data-rb-slot={slot.key} className="rb-counter__digit">
              <span className="rb-counter__sizer">{digits[slot.digit]}</span>
              <span className="rb-counter__window">
                <span className="rb-counter__strip" aria-hidden="true">
                  {digits.map((char, n) => (
                    <span
                      key={n}
                      className="rb-counter__numeral"
                      data-rb-numeral=""
                      aria-hidden="true"
                      style={{ transform: `translateY(${wrap(n - slot.start) * 100}%)` }}
                    >
                      {char}
                    </span>
                  ))}
                </span>
              </span>
            </span>
          ) : (
            <span key={slot.key} data-rb-slot={slot.key} className="rb-counter__symbol">
              <span className="rb-counter__symbol-text">{slot.text}</span>
            </span>
          )
        )}
        {suffix ? <span className="rb-counter__affix">{suffix}</span> : null}
      </span>
      {!compact ? (
        <span ref={measureRef} className="rb-counter__measure" aria-hidden="true">
          {digits.map((char, n) => (
            <span key={n}>{char}</span>
          ))}
        </span>
      ) : null}
    </span>
  )
}

export default RbCounter
