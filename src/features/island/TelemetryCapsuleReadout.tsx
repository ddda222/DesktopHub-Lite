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

function pulseTierOf(percent: number | null): string {
  if (percent === null) return 'none'
  const bars = activeBarsCount(percent)
  const tempo = percent >= 65 ? 'fast' : 'slow'
  return `${bars}:${tempo}`
}

interface AnimatedMetrics {
  cpu: number
  gpu: number
  memory: number
  cpuHasValue: boolean
  gpuHasValue: boolean
  memoryHasValue: boolean
}

/**
 * 灵动岛胶囊微读数渲染组件：支持网络速率与 CPU/GPU/内存占用的多样式可视化，
 * 使用 GSAP 驱动数值滚动插值、弹性进度条、双环描边与脉冲呼吸动画。
 */
export default function TelemetryCapsuleReadout({
  readout,
  styleMode,
  reduced = false
}: TelemetryCapsuleReadoutProps) {
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const [domVisibleCap, setDomVisibleCap] = useState<number | null>(null)
  const fitRafRef = useRef(0)
  const lastLabelWidthRef = useRef(0)

  const pulseGridRefs = useRef(new Map<PercentMetric, HTMLElement>())
  const pulseTweensRef = useRef(new Map<PercentMetric, gsap.core.Tween>())
  const lastPulseSigRef = useRef(new Map<PercentMetric, string>())
  const waveGroupRefs = useRef(new Map<PercentMetric, SVGGElement>())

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

  const cpuPulseTier = useMemo(() => pulseTierOf(cpuTarget), [cpuTarget])
  const gpuPulseTier = useMemo(() => pulseTierOf(gpuTarget), [gpuTarget])
  const memoryPulseTier = useMemo(() => pulseTierOf(memoryTarget), [memoryTarget])

  const animObjRef = useRef<AnimatedMetrics>({
    cpu: cpuTarget ?? 0,
    gpu: gpuTarget ?? 0,
    memory: memoryTarget ?? 0,
    cpuHasValue: cpuTarget !== null,
    gpuHasValue: gpuTarget !== null,
    memoryHasValue: memoryTarget !== null
  })
  const [animated, setAnimated] = useState<AnimatedMetrics>(() => ({ ...animObjRef.current }))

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
    if (reset) setDomVisibleCap(null)
    if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return
    if (fitRafRef.current) cancelAnimationFrame(fitRafRef.current)
    fitRafRef.current = requestAnimationFrame(() => {
      fitRafRef.current = 0
      const wrap = rootRef.current
      const label = wrap?.closest('.capsule-label') as HTMLElement | null
      if (!wrap || !label) return
      const lr = label.getBoundingClientRect()
      if (lr.width < 12) return
      const segs = Array.from(wrap.querySelectorAll<HTMLElement>('.tel-seg'))
      if (!segs.length) return
      const labelStyle = getComputedStyle(label)
      const padRight = parseFloat(labelStyle.paddingRight) || 0
      const borderRight = parseFloat(labelStyle.borderRightWidth) || 0
      const limitRight = lr.right - padRight - borderRight + 0.5
      let fitCount = segs.length
      for (let i = 0; i < segs.length; i++) {
        if (segs[i].getBoundingClientRect().right > limitRight) {
          fitCount = i
          break
        }
      }
      if (fitCount < segs.length) {
        setDomVisibleCap(fitCount)
      }
    })
  }, [])

  // 挂载与父级 .capsule-label 宽度变化监听
  useEffect(() => {
    scheduleDomFit(true)
    const label = rootRef.current?.closest('.capsule-label') as HTMLElement | null
    if (!label || typeof ResizeObserver === 'undefined') return
    lastLabelWidthRef.current = Math.round(label.getBoundingClientRect().width)
    const ro = new ResizeObserver(() => {
      const nextW = Math.round(label.getBoundingClientRect().width)
      if (Math.abs(nextW - lastLabelWidthRef.current) >= 2) {
        const grew = nextW > lastLabelWidthRef.current
        lastLabelWidthRef.current = nextW
        scheduleDomFit(grew)
      }
    })
    ro.observe(label)
    return () => ro.disconnect()
  }, [scheduleDomFit])

  const segsSignature = useMemo(
    () => readout.segments.map((s) => `${s.metric}:${s.prefix}:${s.value}`).join('|'),
    [readout.segments]
  )

  useEffect(() => {
    setDomVisibleCap(null)
    scheduleDomFit(false)
  }, [segsSignature, styleMode, scheduleDomFit])

  const killMetricPulse = useCallback((metric: PercentMetric) => {
    const existing = pulseTweensRef.current.get(metric)
    if (existing) {
      existing.kill()
      pulseTweensRef.current.delete(metric)
    }
    const grid = pulseGridRefs.current.get(metric)
    if (grid) {
      const bars = grid.querySelectorAll<HTMLElement>('i')
      if (bars.length) gsap.set(bars, { clearProps: 'transform,opacity' })
    }
    lastPulseSigRef.current.delete(metric)
  }, [])

  const syncMetricPulse = useCallback(
    (metric: PercentMetric, force = false) => {
      if (styleMode !== 'pulse' || reduced) {
        killMetricPulse(metric)
        return
      }
      const tier =
        metric === 'cpu' ? cpuPulseTier : metric === 'gpu' ? gpuPulseTier : memoryPulseTier
      const grid = pulseGridRefs.current.get(metric)
      if (!grid || tier === 'none') {
        killMetricPulse(metric)
        return
      }
      if (!force && lastPulseSigRef.current.get(metric) === tier && pulseTweensRef.current.has(metric)) {
        return
      }
      killMetricPulse(metric)
      const [barsStr, tempo] = tier.split(':')
      const activeIdx = Math.max(0, Number(barsStr) - 1)
      const bars = grid.querySelectorAll<HTMLElement>('i')
      const peakBar = bars[activeIdx]
      if (!peakBar) return
      const tween = gsap.fromTo(
        peakBar,
        { scaleY: 0.78, opacity: 0.72 },
        {
          scaleY: 1.18,
          opacity: 1,
          duration: tempo === 'fast' ? 0.55 : 0.9,
          yoyo: true,
          repeat: -1,
          ease: 'sine.inOut'
        }
      )
      pulseTweensRef.current.set(metric, tween)
      lastPulseSigRef.current.set(metric, tier)
    },
    [styleMode, reduced, cpuPulseTier, gpuPulseTier, memoryPulseTier, killMetricPulse]
  )

  const setPulseRef = useCallback(
    (metric: PercentMetric, el: HTMLSpanElement | null) => {
      if (el) {
        const isNewNode = pulseGridRefs.current.get(metric) !== el
        pulseGridRefs.current.set(metric, el)
        if (isNewNode && styleMode === 'pulse' && !reduced) {
          syncMetricPulse(metric, true)
        }
      } else {
        pulseGridRefs.current.delete(metric)
        killMetricPulse(metric)
      }
    },
    [styleMode, reduced, syncMetricPulse, killMetricPulse]
  )

  const setWaveRef = useCallback((metric: PercentMetric, el: SVGGElement | null) => {
    if (el) waveGroupRefs.current.set(metric, el)
    else waveGroupRefs.current.delete(metric)
  }, [])

  const updateMetricTween = useCallback(
    (key: PercentMetric, target: number | null) => {
      const anim = animObjRef.current
      const flagKey =
        key === 'cpu' ? 'cpuHasValue' : key === 'gpu' ? 'gpuHasValue' : 'memoryHasValue'
      if (target === null) {
        gsap.killTweensOf(anim, key)
        anim[flagKey] = false
        setAnimated({ ...anim })
        return
      }
      const safeTarget = Math.max(0, Math.min(100, target))
      if (!anim[flagKey] || reduced) {
        gsap.killTweensOf(anim, key)
        anim[flagKey] = true
        anim[key] = safeTarget
        setAnimated({ ...anim })
        return
      }
      if (Math.abs(anim[key] - safeTarget) < 0.01) {
        gsap.killTweensOf(anim, key)
        anim[key] = safeTarget
        setAnimated({ ...anim })
        return
      }
      const integerOnly = styleMode === 'text' || styleMode === 'pulse'
      gsap.to(anim, {
        [key]: safeTarget,
        duration: 0.52,
        ease: 'power2.out',
        overwrite: 'auto',
        ...(integerOnly ? { snap: { [key]: 1 } } : {}),
        onUpdate: () => setAnimated({ ...anim })
      })
    },
    [reduced, styleMode]
  )

  const pushWaveSample = useCallback(
    (metric: PercentMetric, value: number | null) => {
      if (value === null) return
      setWaveHistory((prev) => {
        const next = [...prev[metric], clampPercent(value)]
        while (next.length > WAVE_SAMPLES) next.shift()
        return { ...prev, [metric]: next }
      })
      const group = waveGroupRefs.current.get(metric)
      if (!group) return
      if (reduced) {
        gsap.set(group, { x: 0 })
        return
      }
      requestAnimationFrame(() => {
        const current = waveGroupRefs.current.get(metric)
        if (!current) return
        gsap.fromTo(
          current,
          { x: WAVE_STEP },
          { x: 0, duration: 0.45, ease: 'power2.out', overwrite: true }
        )
      })
    },
    [reduced]
  )

  useEffect(() => {
    updateMetricTween('cpu', cpuTarget)
    pushWaveSample('cpu', cpuTarget)
  }, [cpuTarget, updateMetricTween, pushWaveSample])

  useEffect(() => {
    updateMetricTween('gpu', gpuTarget)
    pushWaveSample('gpu', gpuTarget)
  }, [gpuTarget, updateMetricTween, pushWaveSample])

  useEffect(() => {
    updateMetricTween('memory', memoryTarget)
    pushWaveSample('memory', memoryTarget)
  }, [memoryTarget, updateMetricTween, pushWaveSample])

  useEffect(() => {
    if (!reduced) return
    const anim = animObjRef.current
    gsap.killTweensOf(anim)
    if (cpuTarget !== null) {
      anim.cpuHasValue = true
      anim.cpu = Math.max(0, Math.min(100, cpuTarget))
    }
    if (gpuTarget !== null) {
      anim.gpuHasValue = true
      anim.gpu = Math.max(0, Math.min(100, gpuTarget))
    }
    if (memoryTarget !== null) {
      anim.memoryHasValue = true
      anim.memory = Math.max(0, Math.min(100, memoryTarget))
    }
    setAnimated({ ...anim })
  }, [reduced, cpuTarget, gpuTarget, memoryTarget])

  const prevPulseModeRef = useRef<{ styleMode: TelemetryStyle; reduced: boolean } | null>(null)
  useEffect(() => {
    const prev = prevPulseModeRef.current
    const modeChanged = !prev || prev.styleMode !== styleMode || prev.reduced !== reduced
    prevPulseModeRef.current = { styleMode, reduced }
    if (styleMode !== 'pulse' || reduced) {
      for (const metric of PERCENT_METRICS) killMetricPulse(metric)
      return
    }
    for (const metric of PERCENT_METRICS) syncMetricPulse(metric, modeChanged)
  }, [styleMode, reduced, cpuPulseTier, gpuPulseTier, memoryPulseTier, killMetricPulse, syncMetricPulse])

  useEffect(() => {
    const animObj = animObjRef.current
    return () => {
      if (fitRafRef.current) cancelAnimationFrame(fitRafRef.current)
      fitRafRef.current = 0
      gsap.killTweensOf(animObj)
      for (const metric of PERCENT_METRICS) {
        killMetricPulse(metric)
        const group = waveGroupRefs.current.get(metric)
        if (group) gsap.killTweensOf(group)
      }
    }
  }, [killMetricPulse])

  function hasMetricValue(metric: PercentMetric): boolean {
    if (metric === 'cpu') return animated.cpuHasValue
    if (metric === 'gpu') return animated.gpuHasValue
    return animated.memoryHasValue
  }

  function formattedPercent(metric: PercentMetric, rawValue: string): string {
    if (!hasMetricValue(metric)) return rawValue
    const val = animated[metric]
    return `${Math.round(Math.max(0, Math.min(100, val)))}%`
  }

  function progressRatio(metric: PercentMetric): number {
    if (!hasMetricValue(metric)) return 0
    return Math.max(0.04, Math.min(1, animated[metric] / 100))
  }

  function ringOffset(metric: PercentMetric): number {
    if (!hasMetricValue(metric)) return RING_CIRCUMFERENCE
    const ratio = Math.max(0, Math.min(1, animated[metric] / 100))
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
    return GAUGE_CIRCUMFERENCE * (1 - gaugeRatio(animated[metric]))
  }

  function gaugeAngle(metric: PercentMetric): number {
    return -90 + gaugeRatio(animated[metric]) * 180
  }

  function tickCursorPos(metric: PercentMetric): number {
    return gaugeRatio(animated[metric]) * 18
  }

  const wrapClasses = [
    'telemetry-readout-wrap inline-flex min-w-0 items-center gap-[7px] whitespace-nowrap font-mono text-[11px] leading-none text-ink',
    `style-${styleMode}`,
    visibleSegments.length >= 4 ? 'is-dense' : '',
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
        const segClasses = [
          'tel-seg inline-flex flex-none items-center gap-[4px]',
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
            {idx > 0 && <i className="tel-sep not-italic text-ink-3 opacity-35">·</i>}
            <span className={segClasses}>
              <em className={`tel-pre not-italic text-[10px] font-medium tracking-[0.03em] ${seg.accent ? 'accent text-accent' : 'text-ink-3'}`}>{seg.prefix}</em>

              {isPercentMetric ? (
                <>
                  {styleMode === 'bar' ? (
                    <span className="tel-bar-track relative h-[3.5px] w-[18px] flex-none overflow-hidden rounded-full bg-[var(--capsule-track)]" aria-hidden="true">
                      <i
                        className="tel-bar-fill block h-full origin-left rounded-full bg-accent transition-transform duration-200"
                        style={{ transform: `scaleX(${progressRatio(seg.metric as PercentMetric)})` }}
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
                      ref={(el) => setPulseRef(seg.metric as PercentMetric, el)}
                      className="tel-pulse-grid"
                      aria-hidden="true"
                    >
                      {[1, 2, 3, 4].map((barIdx) => (
                        <i
                          key={barIdx}
                          className={`tel-pulse-bar${barIdx <= activeBarsCount(seg.percent) ? ' is-lit' : ''}`}
                          style={{ '--bar-h': `${3 + barIdx * 1.6}px` } as CSSProperties}
                        />
                      ))}
                    </span>
                  ) : styleMode === 'wave' ? (
                    <span className="tel-wave" aria-hidden="true">
                      <svg className="tel-wave-svg" viewBox="0 0 22 10" preserveAspectRatio="none">
                        <g ref={(el) => setWaveRef(seg.metric as PercentMetric, el)}>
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
                          transform={`rotate(${gaugeAngle(seg.metric as PercentMetric)} 10 10)`}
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

                  <span className="tel-val font-mono text-[11px] font-semibold tabular-nums text-ink">
                    {formattedPercent(seg.metric as PercentMetric, seg.value)}
                  </span>
                </>
              ) : (
                <span className="tel-val font-mono text-[11px] font-semibold tabular-nums text-ink">{seg.value}</span>
              )}
            </span>
          </Fragment>
        )
      })}
    </span>
  )
}
