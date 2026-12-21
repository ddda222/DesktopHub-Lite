import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { gsap } from '@/lib/gsapMotion'
import type { TelemetryReadout, TelemetryStyle } from './telemetryReadout'
import './styles/island-subcomponents.css'

type PercentMetric = 'cpu' | 'gpu' | 'memory'
const PERCENT_METRICS: readonly PercentMetric[] = ['cpu', 'gpu', 'memory']

const RING_CIRCUMFERENCE = 2 * Math.PI * 5
const GAUGE_RADIUS = 8
const GAUGE_CIRCUMFERENCE = Math.PI * GAUGE_RADIUS
const WAVE_SAMPLES = 12
const WAVE_WIDTH = 22
const WAVE_TOP = 2
const WAVE_BOTTOM = 9
const WAVE_X0 = 1
const WAVE_STEP = (WAVE_WIDTH - 2) / (WAVE_SAMPLES - 1)
const DOT_CELLS = 9
const TICK_CELLS = 10

export interface TelemetryCapsuleReadoutProps {
  readout: TelemetryReadout
  styleMode: TelemetryStyle
  reduced?: boolean
  /** 预算器主动开启紧凑排布以保留更多遥测指标。 */
  compact?: boolean
}

function clampPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

function waveY(value: number): number {
  return WAVE_BOTTOM - (clampPercent(value) / 100) * (WAVE_BOTTOM - WAVE_TOP)
}

function dotLitCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(DOT_CELLS, Math.ceil((clampPercent(percent) / 100) * DOT_CELLS)))
}

function dotLevel(row: number, col: number): number {
  return col * 3 + row
}

function dotIsLit(percent: number | null | undefined, row: number, col: number): boolean {
  return dotLevel(row, col) < dotLitCount(percent)
}

function dotIsPeak(percent: number | null | undefined, row: number, col: number): boolean {
  return dotLevel(row, col) === dotLitCount(percent) - 1
}

function gaugeRatio(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(0, Math.min(1, clampPercent(percent) / 100))
}

function tickLitCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(TICK_CELLS, Math.round((clampPercent(percent) / 100) * TICK_CELLS)))
}

function loadLevel(percent: number | null | undefined): 'normal' | 'warm' | 'hot' {
  if (percent === null || percent === undefined) return 'normal'
  if (percent >= 85) return 'hot'
  if (percent >= 65) return 'warm'
  return 'normal'
}

function activeBarsCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(4, Math.ceil(percent / 25)))
}

function pulseTempoClass(percent: number | null | undefined): string {
  if (percent === null || percent === undefined) return 'is-idle'
  return percent >= 65 ? 'is-fast' : 'is-slow'
}

/**
 * 灵动岛胶囊微读数渲染组件：支持网络速率与 CPU/GPU/内存占用的多样式可视化，
 * 数值仅在离散整数变动时更新状态，图形过渡与脉冲呼吸交由 GPU CSS 动画/过渡驱动，消除静息 180Hz 主线程 DOM 抖动。
 */
export default function TelemetryCapsuleReadout({
  readout,
  styleMode,
  reduced = false,
  compact = false
}: TelemetryCapsuleReadoutProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const [domVisibleCap, setDomVisibleCap] = useState<number | null>(null)
  const [compactFit, setCompactFit] = useState(false)
  const fitRafRef = useRef(0)
  const lastLabelWidthRef = useRef(0)

  const waveGroupRefs = useRef(new Map<PercentMetric, SVGGElement>())
  const waveTweensRef = useRef(new Map<PercentMetric, gsap.core.Tween>())
  const waveRafRefs = useRef(new Map<PercentMetric, number>())

  const cpuTarget = useMemo(
    () => readout.segments.find((item) => item.metric === 'cpu')?.percent ?? null,
    [readout.segments]
  )
  const gpuTarget = useMemo(
    () => readout.segments.find((item) => item.metric === 'gpu')?.percent ?? null,
    [readout.segments]
  )
  const memoryTarget = useMemo(
    () => readout.segments.find((item) => item.metric === 'memory')?.percent ?? null,
    [readout.segments]
  )

  const displayCpu = cpuTarget === null ? null : Math.round(clampPercent(cpuTarget))
  const displayGpu = gpuTarget === null ? null : Math.round(clampPercent(gpuTarget))
  const displayMemory = memoryTarget === null ? null : Math.round(clampPercent(memoryTarget))

  const [waveHistory, setWaveHistory] = useState<Record<PercentMetric, number[]>>(() => ({
    cpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(cpuTarget)),
    gpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(gpuTarget)),
    memory: Array<number>(WAVE_SAMPLES).fill(clampPercent(memoryTarget))
  }))

  const visibleSegments = useMemo(() => {
    const list = readout.segments
    if (domVisibleCap === null || domVisibleCap >= list.length) return list
    return list.slice(0, Math.max(0, domVisibleCap))
  }, [readout.segments, domVisibleCap])

  const scheduleDomFit = useCallback((reset = false) => {
    if (reset) {
      setDomVisibleCap(null)
      setCompactFit(false)
    }
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return
    if (fitRafRef.current) cancelAnimationFrame(fitRafRef.current)
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = 0
      const wrap = rootRef.current
      const container = (wrap?.closest('.capsule-zone-center') ?? wrap?.closest('.capsule-label')) as HTMLElement | null
      if (!wrap || !container) return
      const lr = container.getBoundingClientRect()
      if (lr.width < 12) return
      const segs = Array.from(wrap.querySelectorAll<HTMLElement>('.tel-seg'))
      if (!segs.length) return
      const containerStyle = getComputedStyle(container)
      const padRight = parseFloat(containerStyle.paddingRight) || 0
      const borderRight = parseFloat(containerStyle.borderRightWidth) || 0
      const limitRight = lr.right - padRight - borderRight + 0.5
      let overflowing = false
      let fitCount = segs.length
      for (let i = 0; i < segs.length; i++) {
        if (segs[i].getBoundingClientRect().right > limitRight) {
          overflowing = true
          fitCount = i
          break
        }
      }
      if (overflowing) {
        // 先启用紧凑样式尝试完整保留更多指标；若紧凑态仍越界则立即按实测整项裁剪，绝不穿模撞图标
        if (!wrap.classList.contains('is-compact-fit')) {
          setCompactFit(true)
          return
        }
        if (fitCount < segs.length) {
          setDomVisibleCap(fitCount)
        }
      } else if (reset) {
        setDomVisibleCap(null)
      }
    })
  }, [])

  // 挂载与父级中区/标签容器宽度变化监听
  useEffect(() => {
    scheduleDomFit(true)
    const container = (rootRef.current?.closest('.capsule-zone-center') ??
      rootRef.current?.closest('.capsule-label')) as HTMLElement | null
    if (!container || typeof ResizeObserver === 'undefined') return
    lastLabelWidthRef.current = Math.round(container.getBoundingClientRect().width)
    const ro = new ResizeObserver(() => {
      const nextW = Math.round(container.getBoundingClientRect().width)
      if (Math.abs(nextW - lastLabelWidthRef.current) >= 2) {
        const grew = nextW > lastLabelWidthRef.current
        lastLabelWidthRef.current = nextW
        scheduleDomFit(grew)
      }
    })
    ro.observe(container)
    return () => ro.disconnect()
  }, [scheduleDomFit])

  // 仅在段数或显示样式变化时重新探测宽度溢出，避免每秒网速微变触发强制回流
  const segsSignature = `${readout.segments.length}:${readout.segments.map((s) => s.metric ?? 'net').join('|')}`

  useEffect(() => {
    setDomVisibleCap(null)
    scheduleDomFit(false)
  }, [segsSignature, styleMode, compact, scheduleDomFit])

  const setWaveRef = useCallback((metric: PercentMetric, el: SVGGElement | null) => {
    if (el) {
      waveGroupRefs.current.set(metric, el)
    } else {
      waveGroupRefs.current.delete(metric)
      const tween = waveTweensRef.current.get(metric)
      if (tween) {
        tween.kill()
        waveTweensRef.current.delete(metric)
      }
    }
  }, [])

  const waveRefBinders = useMemo(
    () => ({
      cpu: (el: SVGGElement | null) => setWaveRef('cpu', el),
      gpu: (el: SVGGElement | null) => setWaveRef('gpu', el),
      memory: (el: SVGGElement | null) => setWaveRef('memory', el)
    }),
    [setWaveRef]
  )

  const pushWaveSample = useCallback(
    (metric: PercentMetric, value: number | null) => {
      if (value === null || styleMode !== 'wave') return
      setWaveHistory((prev) => {
        const nextVal = clampPercent(value)
        const next = [...prev[metric], nextVal]
        while (next.length > WAVE_SAMPLES) next.shift()
        return { ...prev, [metric]: next }
      })
      const group = waveGroupRefs.current.get(metric)
      if (!group) return
      if (reduced) {
        gsap.set(group, { x: 0 })
        return
      }
      const prevRaf = waveRafRefs.current.get(metric)
      if (prevRaf) cancelAnimationFrame(prevRaf)
      const rafId = requestAnimationFrame(() => {
        waveRafRefs.current.delete(metric)
        const current = waveGroupRefs.current.get(metric)
        if (!current) return
        waveTweensRef.current.get(metric)?.kill()
        const tween = gsap.fromTo(
          current,
          { x: WAVE_STEP },
          { x: 0, duration: 0.45, ease: 'power2.out', overwrite: true }
        )
        waveTweensRef.current.set(metric, tween)
      })
      waveRafRefs.current.set(metric, rafId)
    },
    [reduced, styleMode]
  )

  useEffect(() => {
    pushWaveSample('cpu', cpuTarget)
  }, [cpuTarget, pushWaveSample])

  useEffect(() => {
    pushWaveSample('gpu', gpuTarget)
  }, [gpuTarget, pushWaveSample])

  useEffect(() => {
    pushWaveSample('memory', memoryTarget)
  }, [memoryTarget, pushWaveSample])

  useEffect(() => {
    const waveTweens = waveTweensRef.current
    const waveRafs = waveRafRefs.current
    return () => {
      if (fitRafRef.current) cancelAnimationFrame(fitRafRef.current)
      fitRafRef.current = 0
      for (const metric of PERCENT_METRICS) {
        const rafId = waveRafs.get(metric)
        if (rafId) cancelAnimationFrame(rafId)
        waveRafs.delete(metric)
        waveTweens.get(metric)?.kill()
        waveTweens.delete(metric)
      }
    }
  }, [])

  function metricDisplayValue(metric: PercentMetric): number | null {
    if (metric === 'cpu') return displayCpu
    if (metric === 'gpu') return displayGpu
    return displayMemory
  }

  function formattedPercent(metric: PercentMetric, rawValue: string): string {
    const val = metricDisplayValue(metric)
    if (val === null) return rawValue
    return `${val}%`
  }

  function barWidthPercent(metric: PercentMetric): number {
    const val = metricDisplayValue(metric)
    if (val === null || val <= 0) return 0
    return Math.max(16, Math.min(100, val))
  }

  function ringOffset(metric: PercentMetric): number {
    const val = metricDisplayValue(metric)
    if (val === null) return RING_CIRCUMFERENCE
    const ratio = Math.max(0, Math.min(1, val / 100))
    return RING_CIRCUMFERENCE * (1 - ratio)
  }

  function wavePoints(metric: PercentMetric): string {
    return waveHistory[metric]
      .map((value, index) => `${(WAVE_X0 + index * WAVE_STEP).toFixed(2)},${waveY(value).toFixed(2)}`)
      .join(' ')
  }

  function waveHeadY(metric: PercentMetric): number {
    const samples = waveHistory[metric]
    return waveY(samples[samples.length - 1] ?? 0)
  }

  function gaugeOffset(metric: PercentMetric): number {
    return GAUGE_CIRCUMFERENCE * (1 - gaugeRatio(metricDisplayValue(metric)))
  }

  function gaugeAngle(metric: PercentMetric): number {
    return -90 + gaugeRatio(metricDisplayValue(metric)) * 180
  }

  function tickCursorPos(metric: PercentMetric): number {
    return gaugeRatio(metricDisplayValue(metric)) * 18
  }

  const isCompactFit = compact || compactFit
  const wrapClasses = [
    'telemetry-readout-wrap inline-flex min-w-0 items-center gap-[10px] whitespace-nowrap font-mono text-[12px] leading-none text-ink',
    `style-${styleMode}`,
    visibleSegments.length >= 4 ? 'is-dense' : '',
    isCompactFit ? 'is-compact-fit' : '',
    reduced ? 'is-reduced' : '',
    visibleSegments.length === 0 ? 'is-empty' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span ref={rootRef} className={wrapClasses}>
      {visibleSegments.map((seg, idx) => {
        const isPercentMetric =
          seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory'
        const isNetMetric = seg.metric === 'net'
        const segClasses = [
          'tel-seg inline-flex flex-none items-center gap-[5px]',
          seg.metric ? `metric-${seg.metric}` : '',
          seg.metric && seg.metric !== 'net'
            ? `level-${seg.alertLevel ?? loadLevel(seg.percent)}`
            : '',
          seg.thermalAlert ? 'is-thermal-alert' : ''
        ]
          .filter(Boolean)
          .join(' ')

        return (
          <Fragment key={seg.metric || `net-${idx}`}>
            <span className={segClasses} data-metric={seg.metric ?? 'net'}>
              {isNetMetric && (seg.prefix === '↓' || seg.prefix === '↑') ? (
                <span
                  className={`tel-net-arrow inline-flex flex-none items-center justify-center ${
                    seg.prefix === '↑' ? 'is-up' : 'is-down'
                  }`}
                  aria-hidden="true"
                >
                  <svg
                    width="11"
                    height="11"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.9"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {seg.prefix === '↑' ? (
                      <>
                        <path d="M6 9.5V2.5" />
                        <path d="M3.2 5.3 6 2.5l2.8 2.8" />
                      </>
                    ) : (
                      <>
                        <path d="M6 2.5v7" />
                        <path d="M3.2 6.7 6 9.5l2.8-2.8" />
                      </>
                    )}
                  </svg>
                </span>
              ) : (
                <em
                  className={`tel-pre not-italic font-sans text-[11px] font-medium tracking-[0.02em] ${
                    seg.accent ? 'accent text-accent' : 'text-ink-2'
                  }`}
                >
                  {seg.prefix}
                </em>
              )}

              {isPercentMetric ? (
                <>
                  {styleMode === 'bar' ? (
                    <span
                      className="tel-bar-track relative h-[3.5px] w-[24px] flex-none overflow-hidden rounded-full bg-[var(--capsule-track)]"
                      aria-hidden="true"
                    >
                      <i
                        className="tel-bar-fill block h-full w-full origin-left rounded-full transition-[transform,background-color] duration-200 ease-[var(--ease-out)]"
                        style={{
                          transform: `scaleX(${Math.max(0, Math.min(1, barWidthPercent(seg.metric as PercentMetric) / 100)).toFixed(4)})`
                        }}
                      />
                    </span>
                  ) : styleMode === 'ring' ? (
                    <svg className="tel-ring-svg" viewBox="0 0 14 14" aria-hidden="true">
                      <circle className="tel-ring-bg" cx="7" cy="7" r="5" />
                      <circle
                        className="tel-ring-arc"
                        cx="7"
                        cy="7"
                        r="5"
                        strokeDasharray={RING_CIRCUMFERENCE}
                        strokeDashoffset={ringOffset(seg.metric as PercentMetric)}
                      />
                    </svg>
                  ) : styleMode === 'pulse' ? (
                    <span
                      className={`tel-pulse-grid ${pulseTempoClass(seg.percent)}`}
                      aria-hidden="true"
                    >
                      {[1, 2, 3, 4].map((barIdx) => {
                        const litCount = activeBarsCount(seg.percent)
                        const isLit = barIdx <= litCount
                        const isPeak = litCount > 0 && barIdx === litCount
                        return (
                          <i
                            key={barIdx}
                            className={`tel-pulse-bar${isLit ? ' is-lit' : ''}${isPeak ? ' is-peak' : ''}`}
                            style={{ '--bar-h': `${3 + barIdx * 1.6}px` } as CSSProperties}
                          />
                        )
                      })}
                    </span>
                  ) : styleMode === 'wave' ? (
                    <span className="tel-wave" aria-hidden="true">
                      <svg className="tel-wave-svg" viewBox="0 0 22 10" preserveAspectRatio="none">
                        <g ref={waveRefBinders[seg.metric as PercentMetric]}>
                          <polyline
                            className="tel-wave-line"
                            points={wavePoints(seg.metric as PercentMetric)}
                          />
                          <circle
                            className="tel-wave-head"
                            cx="21"
                            cy={waveHeadY(seg.metric as PercentMetric)}
                            r="1.1"
                          />
                        </g>
                      </svg>
                    </span>
                  ) : styleMode === 'dots' ? (
                    <span className="tel-dots" aria-hidden="true">
                      {[1, 2, 3].map((row) =>
                        [1, 2, 3].map((col) => {
                          const lit = dotIsLit(seg.percent, 3 - row, col - 1)
                          const peak = dotIsPeak(seg.percent, 3 - row, col - 1)
                          return (
                            <i
                              key={`${row}-${col}`}
                              className={`tel-dot${lit ? ' is-lit' : ''}${peak ? ' is-peak' : ''}`}
                            />
                          )
                        })
                      )}
                    </span>
                  ) : styleMode === 'gauge' ? (
                    <span className="tel-gauge" aria-hidden="true">
                      <svg className="tel-gauge-svg" viewBox="0 0 20 11">
                        <path className="tel-gauge-track" d="M2 10 A8 8 0 0 1 18 10" />
                        <path
                          className="tel-gauge-arc"
                          d="M2 10 A8 8 0 0 1 18 10"
                          strokeDasharray={GAUGE_CIRCUMFERENCE}
                          strokeDashoffset={gaugeOffset(seg.metric as PercentMetric)}
                        />
                        <line
                          className="tel-gauge-needle"
                          x1="10"
                          y1="10"
                          x2="10"
                          y2="3.4"
                          style={{ transform: `rotate(${gaugeAngle(seg.metric as PercentMetric).toFixed(1)}deg)` }}
                        />
                        <circle className="tel-gauge-hub" cx="10" cy="10" r="1.1" />
                      </svg>
                    </span>
                  ) : styleMode === 'tick' ? (
                    <span className="tel-tick" aria-hidden="true">
                      {Array.from({ length: TICK_CELLS }, (_, idxCell) => idxCell + 1).map((cell) => (
                        <i
                          key={cell}
                          className={`tel-tick-cell${cell <= tickLitCount(seg.percent) ? ' is-lit' : ''}`}
                        />
                      ))}
                      <b
                        className="tel-tick-cursor"
                        style={{ left: `${tickCursorPos(seg.metric as PercentMetric)}px` }}
                      />
                    </span>
                  ) : null}

                  <span className="tel-val font-mono text-[12px] font-semibold tabular-nums text-ink">
                    {formattedPercent(seg.metric as PercentMetric, seg.value)}
                  </span>
                </>
              ) : (
                <span className="tel-val font-mono text-[12px] font-semibold tabular-nums text-ink">{seg.value}</span>
              )}
            </span>
          </Fragment>
        )
      })}
    </span>
  )
}
