import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { isRbReducedMotionNow, useRbReducedMotion } from './reducedMotion'

export interface RbDailyBarItem {
  date: string
  shortLabel: string
  tickLabel: string
  netCents: number
  count: number
  heightRatio: number
  isActive?: boolean
}

export interface RbDailyBarRibbonProps {
  title: string
  bars: ReadonlyArray<RbDailyBarItem>
  maxBarCents: number
  dailyAvgCents: number
  showAvgLine: boolean
  selectedDate: string | null
  /** 周期或视图切换信号：变化时触发柱子波浪生长入场（<= 350ms） */
  entranceKey: string
  formatFullCny: (cents: number) => string
  formatCompactCny: (cents: number) => string
  onSelectBar: (date: string) => void
  /** 语义部位钩子名（消费页传入 expenses-bars） */
  dataPart?: string
  className?: string
}

/**
 * 跟随标尺浮标左右换边回差判定（纯函数，可直接用于单测）：
 * - 默认置于光标右侧；靠近右缘放不下时翻至左侧；
 * - 位于左侧后需向内多退回 hysteresisPx（默认 24px）才翻回右侧，彻底消除边界反复横跳。
 */
export function resolveRibbonFlipSide(
  cursorX: number,
  containerWidth: number,
  badgeWidth: number,
  currentSide: 'right' | 'left',
  hysteresisPx = 24,
  gapPx = 8
): 'right' | 'left' {
  const safeW = Math.max(0, containerWidth)
  const safeBadge = Math.max(0, badgeWidth)
  const needRight = cursorX + gapPx + safeBadge
  if (currentSide === 'right') {
    return needRight > safeW ? 'left' : 'right'
  }
  return needRight + hysteresisPx <= safeW ? 'right' : 'left'
}

interface ReadoutRollState {
  from: { text: string; index: number }
  to: { text: string; index: number }
  direction: 1 | -1
  position: number
}

/**
 * 源自 React Bits ActivityRibbon 的机械滚轮读数（纯 transform + opacity，零 filter: blur 重绘税）：
 * - 动画完结立即停帧（0 rAF）；
 * - reduced-motion 下瞬时落稳。
 */
function RibbonReadout({
  text,
  index,
  measure
}: {
  text: string
  index: number
  measure: string
}) {
  const [roll, setRoll] = useState<ReadoutRollState>({
    from: { text, index },
    to: { text, index },
    direction: 1,
    position: 0
  })
  const targetRef = useRef({ text, index })
  const startRef = useRef<() => void>(() => {})

  useLayoutEffect(() => {
    const wheel = {
      from: targetRef.current,
      to: targetRef.current,
      direction: 1 as 1 | -1,
      position: 0,
      velocity: 0
    }
    let frame = 0
    let last = 0
    let disposed = false

    const settle = () => {
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
      wheel.from = wheel.to = targetRef.current
      wheel.position = 0
      wheel.velocity = 0
      if (!disposed) {
        setRoll({ from: wheel.from, to: wheel.to, direction: wheel.direction, position: 0 })
      }
    }

    const tick = (now: number) => {
      frame = 0
      if (disposed) return
      const goal = targetRef.current
      const reverse = (goal.index - wheel.from.index) * wheel.direction < 0
      const dest =
        goal.text === wheel.from.text
          ? 0
          : goal.text === wheel.to.text
            ? 1
            : reverse
              ? -1
              : 2
      const dt = Math.max(0.001, Math.min((now - last) / 1000, 0.05))
      last = now
      const rate = dest === 2 || dest === -1 ? 18 : 27
      const distance = wheel.position - dest
      const slope = wheel.velocity + rate * distance
      const decay = Math.exp(-rate * dt)
      wheel.position = dest + (distance + slope * dt) * decay
      wheel.velocity = (wheel.velocity - rate * slope * dt) * decay

      if (dest === 2 && wheel.position >= 1) {
        wheel.from = wheel.to
        wheel.to = goal
        wheel.position -= 1
      } else if (dest === -1 && wheel.position <= 0) {
        wheel.to = wheel.from
        wheel.from = goal
        wheel.position += 1
      }

      if ((dest === 0 && wheel.position < 0.002) || (dest === 1 && wheel.position > 0.998)) {
        settle()
        return
      }
      setRoll({
        from: wheel.from,
        to: wheel.to,
        direction: wheel.direction,
        position: wheel.position
      })
      frame = requestAnimationFrame(tick)
    }

    startRef.current = () => {
      const next = targetRef.current
      if (isRbReducedMotionNow()) {
        settle()
        return
      }
      if (frame) {
        if (wheel.position < 0.03 && (next.index - wheel.from.index) * wheel.direction > 0) {
          wheel.to = next
        }
        return
      }
      if (next.text === wheel.from.text) {
        wheel.from = next
        return
      }
      wheel.direction = next.index >= wheel.from.index ? 1 : -1
      wheel.to = next
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }

    const mq = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined
    mq?.addEventListener('change', settle)
    return () => {
      disposed = true
      if (frame) cancelAnimationFrame(frame)
      mq?.removeEventListener('change', settle)
    }
  }, [])

  useLayoutEffect(() => {
    targetRef.current = { text, index }
    startRef.current()
  }, [text, index])

  const before = Array.from(roll.from.text)
  const after = Array.from(roll.to.text)
  const aligned = before.length === after.length
  const glyphStyle = (offset: number) => {
    const y = (offset - roll.position) * roll.direction
    return {
      transform: `translateY(${(y * 84).toFixed(1)}%) scaleY(${(1 - y * y * 0.14).toFixed(3)})`,
      opacity: Math.max(0, Math.min(1, (1 - Math.abs(y)) * 2.5))
    }
  }

  return (
    <span className="rb-dbr__readout" data-measure={measure}>
      <span className="rb-dbr__digits">
        {(aligned ? before : [roll.from.text]).map((char, i) => {
          const next = aligned ? after[i] ?? '' : roll.to.text
          return (
            <span className="rb-dbr__glyph" key={i}>
              {char === next ? (
                char
              ) : (
                <>
                  <span className="rb-dbr__digit" style={glyphStyle(0)}>
                    {char}
                  </span>
                  <span className="rb-dbr__ghost" style={glyphStyle(1)} data-in={next} />
                </>
              )}
            </span>
          )
        })}
      </span>
    </span>
  )
}

/**
 * 复用 React Bits ActivityRibbon 核心交互 + WakeSlider 邻近聚焦思路的每日柱状图：
 * - 命令式 transform 驱动纵向标尺线与底部防撞日期标牌（绝不高频改写继承 CSS 变量）；
 * - 右上角内置滚轮数值读数 Readout，鼠标离开立即恢复「峰值 ¥xxx」并归零 rAF；
 * - 切入或切换周期时柱子以纯 GPU scaleY 波浪错峰生长（总时长 <= 350ms，CLS=0）；
 * - 保留 `.expenses-trend-bar-btn`、`data-chart-bar="true"`、`.expenses-trend-bar` 选择器契约。
 */
export function RbDailyBarRibbon({
  title,
  bars,
  maxBarCents,
  dailyAvgCents,
  showAvgLine,
  selectedDate,
  entranceKey,
  formatFullCny,
  formatCompactCny,
  onSelectBar,
  dataPart,
  className = ''
}: RbDailyBarRibbonProps) {
  const reduced = useRbReducedMotion()
  const plotRef = useRef<HTMLDivElement | null>(null)
  const ticksWrapRef = useRef<HTMLDivElement | null>(null)
  const hairlineRef = useRef<HTMLDivElement | null>(null)
  const stampRef = useRef<HTMLSpanElement | null>(null)
  const barBtnRefs = useRef<Array<HTMLButtonElement | null>>([])
  const barSpanRefs = useRef<Array<HTMLSpanElement | null>>([])

  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null)
  const [engaged, setEngaged] = useState(false)

  const progressRef = useRef(0.5)
  const targetFracRef = useRef(0.5)
  const stampSideRef = useRef<'right' | 'left'>('right')
  const rafRef = useRef(0)
  const layoutLabelsRef = useRef<(f: number, active: boolean) => void>(() => {})
  const prevEntranceKeyRef = useRef<string>(entranceKey)

  const n = bars.length
  const peakText = maxBarCents > 0 ? `峰值 ${formatCompactCny(maxBarCents)}` : ''
  const activeBar = hoveredIdx !== null ? bars[hoveredIdx] ?? null : null
  const readoutText = activeBar
    ? `${activeBar.shortLabel} · ${formatFullCny(activeBar.netCents)}`
    : peakText
  const readoutIndex = hoveredIdx !== null ? hoveredIdx : -1

  const widestMeasure = useMemo(() => {
    let best = peakText
    for (const bar of bars) {
      const candidate = `${bar.shortLabel} · ${formatFullCny(bar.netCents)}`
      if (candidate.length > best.length) best = candidate
    }
    return best
  }, [bars, peakText, formatFullCny])

  // 底部 X 轴智能防撞淡隐布局（源自 ActivityRibbon layoutLabels）
  useEffect(() => {
    const plot = plotRef.current
    const wrap = ticksWrapRef.current
    const stamp = stampRef.current
    if (!plot || !wrap || !stamp) return undefined

    const tickEls = Array.from(wrap.querySelectorAll<HTMLElement>('[data-tick-frac]'))
    const measure = () => {
      const width = plot.clientWidth
      const half = Math.max(18, stamp.offsetWidth / 2)
      const boxes = tickEls.map((el) => {
        const frac = Number(el.dataset.tickFrac ?? 0)
        const edge = el.dataset.tickEdge
        const tw = el.offsetWidth
        const left =
          edge === 'start' ? 0 : edge === 'end' ? width - tw : frac * width - tw / 2
        return { el, left, right: left + tw }
      })

      layoutLabelsRef.current = (f: number, showStamp: boolean) => {
        if (width <= 0) return
        const x = Math.min(width - 2, Math.max(2, width * f))
        const badgeW = Math.max(36, stamp.offsetWidth)
        const nextSide = resolveRibbonFlipSide(x, width, badgeW, stampSideRef.current, 24, 6)
        stampSideRef.current = nextSide
        const rawStampLeft = nextSide === 'right' ? x + 6 : x - badgeW - 6
        const clampedStampLeft = Math.min(Math.max(0, width - badgeW), Math.max(0, rawStampLeft))
        const clampedStampCenter = clampedStampLeft + badgeW / 2
        if (hairlineRef.current) {
          hairlineRef.current.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`
        }
        if (stampRef.current) {
          stampRef.current.style.transform = `translate3d(${clampedStampLeft.toFixed(1)}px, 0, 0)`
          stampRef.current.dataset.side = nextSide
        }
        for (const { el, left, right } of boxes) {
          if (!showStamp) {
            el.style.opacity = '1'
            continue
          }
          const gap = Math.max(left - clampedStampCenter, clampedStampCenter - right) - half
          const alpha = Math.max(0, Math.min(1, (gap - 4) / 12))
          el.style.opacity = alpha.toFixed(3)
        }
      }

      layoutLabelsRef.current(progressRef.current, engaged)
    }

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null
    if (ro) {
      ro.observe(plot)
      ro.observe(stamp)
      tickEls.forEach((el) => ro.observe(el))
    }
    measure()
    return () => {
      ro?.disconnect()
      layoutLabelsRef.current = () => {}
    }
  }, [n, engaged, bars])

  // 命令式短时三次缓出标尺线追随（落稳或移开立即 stop rAF）
  const animateCursorTo = useCallback(
    (nextFrac: number, active: boolean) => {
      targetFracRef.current = nextFrac
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
      if (!active || reduced || isRbReducedMotionNow()) {
        progressRef.current = nextFrac
        layoutLabelsRef.current(nextFrac, active)
        return
      }
      const from = progressRef.current
      const dist = Math.abs(nextFrac - from)
      if (dist < 0.001) {
        layoutLabelsRef.current(nextFrac, active)
        return
      }
      const duration = Math.min(220, 72 + dist * 260)
      const start = performance.now()
      const draw = (now: number) => {
        const t = duration > 0 ? Math.max(0, Math.min(1, (now - start) / duration)) : 1
        const eased = 1 - (1 - t) ** 3
        const f = from + (nextFrac - from) * eased
        progressRef.current = f
        layoutLabelsRef.current(f, true)
        if (t < 1) {
          rafRef.current = requestAnimationFrame(draw)
        } else {
          rafRef.current = 0
        }
      }
      rafRef.current = requestAnimationFrame(draw)
    },
    [reduced]
  )

  useEffect(() => {
    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [])

  // 切入或周期切换：柱子纯 GPU scaleY 波浪错峰生长（总时长 <= 350ms）
  useEffect(() => {
    if (reduced || n === 0) {
      prevEntranceKeyRef.current = entranceKey
      return
    }
    const isSame = prevEntranceKeyRef.current === entranceKey
    prevEntranceKeyRef.current = entranceKey
    if (isSame) return

    const anims: Animation[] = []
    for (let i = 0; i < n; i += 1) {
      const span = barSpanRefs.current[i]
      if (!span || typeof span.animate !== 'function') continue
      const frac = n > 1 ? i / (n - 1) : 0
      const delay = Math.round(frac * 140)
      const anim = span.animate(
        [
          { opacity: 0.2, transform: 'scaleY(0.06)' },
          { opacity: 1, transform: 'scaleY(1)' }
        ],
        {
          duration: 200,
          delay,
          easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
          fill: 'backwards'
        }
      )
      anims.push(anim)
    }
    return () => {
      for (const a of anims) {
        try {
          a.cancel()
        } catch {
          // 忽略已卸载节点
        }
      }
    }
  }, [entranceKey, reduced, n])

  const updatePointerIndex = useCallback(
    (clientX: number) => {
      const plot = plotRef.current
      if (!plot || n === 0) return
      const rect = plot.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width))
      const idx = Math.max(0, Math.min(n - 1, Math.floor(ratio * n)))
      const frac = (idx + 0.5) / n
      if (!engaged) {
        progressRef.current = frac
        setEngaged(true)
      }
      setHoveredIdx((prev) => (prev === idx ? prev : idx))
      animateCursorTo(frac, true)
    },
    [n, engaged, animateCursorTo]
  )

  const handlePointerEnter = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'mouse') return
      updatePointerIndex(e.clientX)
    },
    [updatePointerIndex]
  )

  const handlePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== 'mouse') return
      updatePointerIndex(e.clientX)
    },
    [updatePointerIndex]
  )

  const handlePointerLeave = useCallback(() => {
    setHoveredIdx(null)
    setEngaged(false)
    stampSideRef.current = 'right'
    animateCursorTo(progressRef.current, false)
  }, [animateCursorTo])

  const handleBarHover = useCallback(
    (idx: number) => {
      const frac = n > 0 ? (idx + 0.5) / n : 0.5
      if (!engaged) {
        progressRef.current = frac
        setEngaged(true)
      }
      setHoveredIdx((prev) => (prev === idx ? prev : idx))
      animateCursorTo(frac, true)
    },
    [n, engaged, animateCursorTo]
  )

  const avgBottomPct =
    showAvgLine && dailyAvgCents > 0 && maxBarCents > 0
      ? Math.min(94, Math.max(4, (dailyAvgCents / maxBarCents) * 100))
      : null

  return (
    <div
      data-dhl-part={dataPart}
      className={`rb-dbr flex min-w-0 flex-1 flex-col justify-between ${className}`.trim()}
      onPointerLeave={handlePointerLeave}
      onMouseLeave={handlePointerLeave}
    >
      <div className="flex h-[16px] flex-none items-center justify-between gap-1 pl-0.5 pr-1">
        <span className="flex-none text-meta font-medium text-ink-2">{title}</span>
        <span className="min-w-0 flex-none text-right font-mono text-meta text-ink-3 tabular-nums">
          {readoutText ? (
            <RibbonReadout
              text={readoutText}
              index={readoutIndex}
              measure={widestMeasure}
            />
          ) : null}
        </span>
      </div>

      <div
        ref={plotRef}
        className="rb-dbr__plot relative flex flex-1 min-h-0 items-end gap-[2px] pt-2 pb-0.5"
        data-engaged={engaged ? 'true' : 'false'}
        onPointerEnter={handlePointerEnter}
        onPointerMove={handlePointerMove}
      >
        {avgBottomPct !== null && (
          <div
            className="pointer-events-none absolute inset-x-0 border-t border-dashed border-[var(--chart-grid,var(--line-strong))]"
            style={{ bottom: `${avgBottomPct}%` }}
            aria-hidden="true"
          />
        )}

        {/* 纵向平滑标尺线（命令式 translate3d，无常驻 rAF、无继承 CSS 变量） */}
        <div
          ref={hairlineRef}
          className="rb-dbr__hairline"
          data-visible={engaged && activeBar ? 'true' : 'false'}
          aria-hidden="true"
        />

        {bars.map((bar, idx) => {
          const isSelected = selectedDate === bar.date || Boolean(bar.isActive)
          const isHovered = hoveredIdx === idx
          const dist = hoveredIdx !== null ? Math.abs(idx - hoveredIdx) : 99
          const hPct = bar.heightRatio > 0 ? Math.round(bar.heightRatio * 100) : 0
          const hasData = hPct > 0

          let opacity = 1
          let scaleY = 1
          if (hoveredIdx !== null) {
            if (isHovered) {
              opacity = 1
              scaleY = hasData ? 1.06 : 1
            } else if (dist === 1) {
              opacity = hasData ? 0.78 : 0.65
              scaleY = hasData ? 1.02 : 1
            } else if (dist === 2) {
              opacity = 0.6
            } else {
              opacity = 0.42
            }
          } else if (selectedDate !== null && !isSelected) {
            opacity = 0.42
          }

          const background = !hasData
            ? 'var(--chart-track, var(--glass-chip-bg))'
            : isSelected || isHovered
              ? 'var(--chart-bar, var(--accent))'
              : 'var(--chart-bar-dim, color-mix(in srgb, var(--accent) 52%, transparent))'

          return (
            <button
              key={bar.date}
              ref={(el) => {
                barBtnRefs.current[idx] = el
              }}
              type="button"
              data-chart-bar="true"
              aria-label={`${bar.shortLabel} ${formatFullCny(bar.netCents)}`}
              className="expenses-trend-bar-btn group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end border-0 bg-transparent p-0"
              onMouseEnter={() => handleBarHover(idx)}
              onFocus={() => handleBarHover(idx)}
              onClick={() => onSelectBar(bar.date)}
            >
              <span
                ref={(el) => {
                  barSpanRefs.current[idx] = el
                }}
                className="expenses-trend-bar rb-dbr__bar w-full max-w-[16px] rounded-t-sm"
                style={{
                  height: hasData ? `${hPct}%` : '2px',
                  background,
                  opacity,
                  transform: reduced ? undefined : `scaleY(${scaleY})`
                }}
              />
            </button>
          )
        })}
      </div>

      {/* 独立绝对定位 X 轴刻度层：零截断 + 悬停日期标牌智能防撞淡隐 */}
      <div ref={ticksWrapRef} className="rb-dbr__ticks relative h-[14px] flex-none select-none">
        {bars.map((bar, idx) => {
          if (!bar.tickLabel) return null
          const denseTicks = n > 14
          const isEdgeStart = denseTicks && idx === 0
          const isEdgeEnd = denseTicks && idx === n - 1
          const frac = n > 0 ? (idx + 0.5) / n : 0.5
          const posStyle = isEdgeStart
            ? { left: 0 }
            : isEdgeEnd
              ? { right: 0 }
              : { left: `${frac * 100}%` }
          return (
            <span
              key={`t-${bar.date}`}
              data-tick-frac={frac.toFixed(4)}
              data-tick-edge={isEdgeStart ? 'start' : isEdgeEnd ? 'end' : 'mid'}
              style={posStyle}
              className={`rb-dbr__tick absolute top-[1px] whitespace-nowrap font-mono text-meta leading-none text-ink-3 tabular-nums${
                !isEdgeStart && !isEdgeEnd ? ' -translate-x-1/2' : ''
              }`}
            >
              {bar.tickLabel}
            </span>
          )
        })}
        <span
          ref={stampRef}
          data-stamp=""
          aria-hidden="true"
          data-visible={engaged && activeBar ? 'true' : 'false'}
          className="rb-dbr__stamp font-mono text-meta leading-none tabular-nums"
        >
          {activeBar ? activeBar.shortLabel : ''}
        </span>
      </div>
    </div>
  )
}

export default RbDailyBarRibbon
