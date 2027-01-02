import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import { RbCounter } from '@/components/rb'
import { parseSpeedForRolling } from '@/components/rb/rollingFormat'
import { gsap } from '@/lib/gsapMotion'
import {
  areTelemetryReadoutsVisuallyEqual,
  getTelemetrySegmentSlotWidth,
  resolveTelemetryLoadLevel,
  type TelemetryReadout,
  type TelemetryStyle
} from './telemetryReadout'
import './styles/island-subcomponents.css'

type PercentMetric = 'cpu' | 'gpu' | 'memory'
const PERCENT_METRICS: readonly PercentMetric[] = ['cpu', 'gpu', 'memory']

const RING_CIRCUMFERENCE = 2 * Math.PI * 5
const GAUGE_RADIUS = 8
const GAUGE_CIRCUMFERENCE = Math.PI * GAUGE_RADIUS
const WAVE_SAMPLES = 12
const WAVE_WIDTH = 18
const WAVE_TOP = 2
const WAVE_BOTTOM = 9
const WAVE_X0 = 1
const WAVE_STEP = (WAVE_WIDTH - 2) / (WAVE_SAMPLES - 1)
const DOT_CELLS = 9
const TICK_CELLS = 10
/** 收起态遥测视觉刷新最小节流周期（毫秒），避免高频波动连续拉起 180Hz 合成动画 */
const TELEMETRY_VISUAL_THROTTLE_MS = 1200
/** 静息微小抖动观察窗口（毫秒）：期间若数值抖回原值则零 DOM 写入、零 GPU 合成 */
const TELEMETRY_JITTER_HOLD_MS = 2600
/** 传给紧凑 RbCounter 的节流与滚字冷却参数 */
const TELEMETRY_COUNTER_THROTTLE_MS = 900
const TELEMETRY_COUNTER_ROLL_COOLDOWN_MS = 2400

function needsImmediateTelemetrySync(prev: TelemetryReadout, next: TelemetryReadout): boolean {
  if (prev.segments.length !== next.segments.length) return true
  for (let i = 0; i < prev.segments.length; i++) {
    const a = prev.segments[i]!
    const b = next.segments[i]!
    if (a.metric !== b.metric || a.prefix !== b.prefix) return true
    if (Boolean(a.thermalAlert) !== Boolean(b.thermalAlert)) return true
    const levelA = a.metric && a.metric !== 'net' ? resolveTelemetryLoadLevel(a.percent, a.alertLevel) : 'normal'
    const levelB = b.metric && b.metric !== 'net' ? resolveTelemetryLoadLevel(b.percent, b.alertLevel) : 'normal'
    if (levelA !== levelB) return true
    if (a.metric === 'net') {
      const pa = parseSpeedForRolling(a.value)
      const pb = parseSpeedForRolling(b.value)
      if (Boolean(pa) !== Boolean(pb)) return true
      if (pa && pb && pa.suffix !== pb.suffix) return true
    } else if ((a.percent === null || a.percent === undefined) !== (b.percent === null || b.percent === undefined)) {
      return true
    }
  }
  return false
}

function isMinorTelemetryJitter(prev: TelemetryReadout, next: TelemetryReadout): boolean {
  if (prev.segments.length !== next.segments.length) return false
  for (let i = 0; i < prev.segments.length; i++) {
    const a = prev.segments[i]!
    const b = next.segments[i]!
    if (a.metric === 'net') {
      if (a.value === b.value) continue
      const pa = parseSpeedForRolling(a.value)
      const pb = parseSpeedForRolling(b.value)
      if (!pa || !pb || pa.suffix !== pb.suffix) return false
      const isLowK = pa.suffix.toUpperCase().startsWith('K')
      if (!isLowK || pa.value > 4 || pb.value > 4 || Math.abs(pa.value - pb.value) > 2) {
        return false
      }
      continue
    }
    const va = a.percent === null || a.percent === undefined ? null : Math.round(clampPercent(a.percent))
    const vb = b.percent === null || b.percent === undefined ? null : Math.round(clampPercent(b.percent))
    if (va === vb) continue
    if (va === null || vb === null || Math.abs(va - vb) > 1) return false
  }
  return true
}

export interface TelemetryCapsuleReadoutProps {
  readout: TelemetryReadout
  styleMode: TelemetryStyle
  reduced?: boolean
  /** 兼容保留字段（全量刚性槽宽模式下不再触发压缩或裁项）。 */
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
  return resolveTelemetryLoadLevel(percent)
}
void loadLevel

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
 * 每项采用刚性固定外槽宽 + 内部紧密左贴布局：
 * - 彻底移除旧版 DOM 自动裁项逻辑，任何已启用指标（如 RAM）均 100% 展示；
 * - 数值从 5% 跳到 100% 或 2K/s 跳到 145M/s 时，右侧各模块起点坐标 0px 抖动。
 */
function TelemetryCapsuleReadoutInner({
  readout,
  styleMode,
  reduced = false
}: TelemetryCapsuleReadoutProps) {
  const waveGroupRefs = useRef(new Map<PercentMetric, SVGGElement>())
  const waveTweensRef = useRef(new Map<PercentMetric, gsap.core.Tween>())
  const waveRafRefs = useRef(new Map<PercentMetric, number>())

  const [settledReadout, setSettledReadout] = useState<TelemetryReadout>(readout)
  const settledRef = useRef<TelemetryReadout>(readout)
  const lastCommitAtRef = useRef<number>(typeof performance !== 'undefined' ? performance.now() : 0)
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    const current = settledRef.current
    if (areTelemetryReadoutsVisuallyEqual(current, readout)) {
      // 数值抖回当前显示值：直接取消挂起定时器，零 DOM 写入与零合成
      clearTimeout(throttleTimerRef.current)
      throttleTimerRef.current = undefined
      return
    }
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    if (needsImmediateTelemetrySync(current, readout)) {
      clearTimeout(throttleTimerRef.current)
      throttleTimerRef.current = undefined
      settledRef.current = readout
      lastCommitAtRef.current = now
      setSettledReadout(readout)
      return
    }
    const isJitter = isMinorTelemetryJitter(current, readout)
    const minInterval = isJitter ? TELEMETRY_JITTER_HOLD_MS : TELEMETRY_VISUAL_THROTTLE_MS
    const elapsed = now - lastCommitAtRef.current
    if (!isJitter && elapsed >= minInterval) {
      clearTimeout(throttleTimerRef.current)
      throttleTimerRef.current = undefined
      settledRef.current = readout
      lastCommitAtRef.current = now
      setSettledReadout(readout)
      return
    }
    clearTimeout(throttleTimerRef.current)
    const waitMs = isJitter ? TELEMETRY_JITTER_HOLD_MS : Math.max(0, minInterval - elapsed)
    throttleTimerRef.current = setTimeout(() => {
      throttleTimerRef.current = undefined
      settledRef.current = readout
      lastCommitAtRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now()
      setSettledReadout(readout)
    }, waitMs)
  }, [readout])

  useEffect(() => () => clearTimeout(throttleTimerRef.current), [])

  const cpuTarget = useMemo(
    () => settledReadout.segments.find((item) => item.metric === 'cpu')?.percent ?? null,
    [settledReadout.segments]
  )
  const gpuTarget = useMemo(
    () => settledReadout.segments.find((item) => item.metric === 'gpu')?.percent ?? null,
    [settledReadout.segments]
  )
  const memoryTarget = useMemo(
    () => settledReadout.segments.find((item) => item.metric === 'memory')?.percent ?? null,
    [settledReadout.segments]
  )

  const displayCpu = cpuTarget === null ? null : Math.round(clampPercent(cpuTarget))
  const displayGpu = gpuTarget === null ? null : Math.round(clampPercent(gpuTarget))
  const displayMemory = memoryTarget === null ? null : Math.round(clampPercent(memoryTarget))

  const [waveHistory, setWaveHistory] = useState<Record<PercentMetric, number[]>>(() => ({
    cpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(cpuTarget)),
    gpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(gpuTarget)),
    memory: Array<number>(WAVE_SAMPLES).fill(clampPercent(memoryTarget))
  }))

  // 始终全量渲染所有已启用遥测项，严禁再静默吞掉 RAM 等指标
  const visibleSegments = settledReadout.segments
  const verboseNet = visibleSegments.length === 1 && visibleSegments[0]?.metric === 'net'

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
    if (styleMode !== 'wave') return
    pushWaveSample('cpu', cpuTarget)
    pushWaveSample('gpu', gpuTarget)
    pushWaveSample('memory', memoryTarget)
  }, [settledReadout, styleMode, cpuTarget, gpuTarget, memoryTarget, pushWaveSample])

  useEffect(() => {
    const waveTweens = waveTweensRef.current
    const waveRafs = waveRafRefs.current
    return () => {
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
    return gaugeRatio(metricDisplayValue(metric)) * 22
  }

  const wrapClasses = [
    'telemetry-readout-wrap inline-flex min-w-0 items-center gap-[5px] whitespace-nowrap font-mono text-[11px] leading-none text-ink',
    `style-${styleMode}`,
    reduced ? 'is-reduced' : '',
    visibleSegments.length === 0 ? 'is-empty' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <span className={wrapClasses}>
      {visibleSegments.map((seg, idx) => {
        const isPercentMetric =
          seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory'
        const isNetMetric = seg.metric === 'net'
        const slotWidth = seg.metric
          ? getTelemetrySegmentSlotWidth(seg.metric, styleMode, verboseNet && isNetMetric)
          : undefined
        const segClasses = [
          'tel-seg inline-flex flex-none items-center justify-start gap-[2px]',
          seg.metric ? `metric-${seg.metric}` : '',
          seg.metric && seg.metric !== 'net'
            ? `level-${resolveTelemetryLoadLevel(seg.percent, seg.alertLevel)}`
            : '',
          seg.thermalAlert ? 'is-thermal-alert' : ''
        ]
          .filter(Boolean)
          .join(' ')

        return (
          <Fragment key={seg.metric || `net-${idx}`}>
            <span
              className={segClasses}
              data-metric={seg.metric ?? 'net'}
              style={slotWidth ? { width: `${slotWidth}px` } : undefined}
            >
              {isNetMetric && (seg.prefix === '↓' || seg.prefix === '↑') ? (
                <span
                  className={`tel-net-arrow inline-flex h-[14px] w-[10px] flex-none items-center justify-center ${
                    seg.prefix === '↑' ? 'is-up' : 'is-down'
                  }`}
                  aria-hidden="true"
                >
                  <svg
                    width="10"
                    height="10"
                    viewBox="0 0 12 12"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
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
                  className={`tel-pre inline-flex h-[14px] flex-none items-center not-italic font-sans text-[10px] font-medium leading-none tracking-[0.01em] ${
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
                      className="tel-bar-track relative h-[3.5px] w-[14px] flex-none overflow-hidden rounded-full bg-[var(--capsule-track)]"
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
                            style={{ '--bar-h': `${2.5 + barIdx * 1.5}px` } as CSSProperties}
                          />
                        )
                      })}
                    </span>
                  ) : styleMode === 'wave' ? (
                    <span className="tel-wave" aria-hidden="true">
                      <svg className="tel-wave-svg" viewBox="0 0 18 10" preserveAspectRatio="none">
                        <g ref={waveRefBinders[seg.metric as PercentMetric]}>
                          <polyline
                            className="tel-wave-line"
                            points={wavePoints(seg.metric as PercentMetric)}
                          />
                          <circle
                            className="tel-wave-head"
                            cx="17"
                            cy={waveHeadY(seg.metric as PercentMetric)}
                            r="1.05"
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
                        style={{
                          transform: `translate3d(${(tickCursorPos(seg.metric as PercentMetric) - 1).toFixed(2)}px, 0, 0)`
                        }}
                      />
                    </span>
                  ) : null}

                  <span className="tel-val inline-flex h-[14px] flex-none items-center font-mono text-[11px] font-semibold leading-none tabular-nums text-ink">
                    {metricDisplayValue(seg.metric as PercentMetric) !== null ? (
                      <RbCounter
                        value={metricDisplayValue(seg.metric as PercentMetric)}
                        decimals={0}
                        // 到 100 时省去百分号：三位数加百分号会超出固定槽宽，被切掉末尾
                        suffix={(metricDisplayValue(seg.metric as PercentMetric) ?? 0) >= 100 ? '' : '%'}
                        compact
                        reduced={reduced}
                        throttleMs={
                          resolveTelemetryLoadLevel(seg.percent, seg.alertLevel) !== 'normal'
                            ? 0
                            : TELEMETRY_COUNTER_THROTTLE_MS
                        }
                        rollCooldownMs={TELEMETRY_COUNTER_ROLL_COOLDOWN_MS}
                      />
                    ) : (
                      formattedPercent(seg.metric as PercentMetric, seg.value)
                    )}
                  </span>
                </>
              ) : (
                <span className="tel-val inline-flex h-[14px] flex-none items-center font-mono text-[11px] font-semibold leading-none tabular-nums text-ink">
                  {(() => {
                    const parsedSpeed = isNetMetric ? parseSpeedForRolling(seg.value) : null
                    return parsedSpeed ? (
                      <RbCounter
                        value={parsedSpeed.value}
                        decimals={parsedSpeed.decimals}
                        suffix={parsedSpeed.suffix}
                        formatSignature={parsedSpeed.formatSignature}
                        compact
                        reduced={reduced}
                        throttleMs={TELEMETRY_COUNTER_THROTTLE_MS}
                        rollCooldownMs={TELEMETRY_COUNTER_ROLL_COOLDOWN_MS}
                      />
                    ) : (
                      seg.value
                    )
                  })()}
                </span>
              )}
            </span>
          </Fragment>
        )
      })}
    </span>
  )
}

function areTelemetryCapsulePropsEqual(
  prev: TelemetryCapsuleReadoutProps,
  next: TelemetryCapsuleReadoutProps
): boolean {
  if (
    prev.styleMode !== next.styleMode ||
    Boolean(prev.reduced) !== Boolean(next.reduced) ||
    Boolean(prev.compact) !== Boolean(next.compact)
  ) {
    return false
  }
  if (next.styleMode === 'wave') {
    return prev.readout === next.readout
  }
  return areTelemetryReadoutsVisuallyEqual(prev.readout, next.readout)
}

const TelemetryCapsuleReadout = memo(TelemetryCapsuleReadoutInner, areTelemetryCapsulePropsEqual)
export default TelemetryCapsuleReadout
