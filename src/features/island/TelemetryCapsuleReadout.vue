<script setup lang="ts">
/**
 * 灵动岛胶囊微读数渲染组件：支持网络速率与 CPU/GPU/内存占用的多样式可视化，
 * 使用 GSAP 驱动数值滚动插值、弹性进度条、双环描边与脉冲呼吸动画。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { gsap } from '@/lib/gsapMotion'
import type { TelemetryReadout, TelemetryStyle } from './telemetryReadout'

type PercentMetric = 'cpu' | 'gpu' | 'memory'
const PERCENT_METRICS: readonly PercentMetric[] = ['cpu', 'gpu', 'memory']

const RING_CIRCUMFERENCE = 2 * Math.PI * 5
/** 半圆仪表弧长（r = 8，半圆 180°）与表盘几何参数 */
const GAUGE_RADIUS = 8
const GAUGE_CIRCUMFERENCE = Math.PI * GAUGE_RADIUS
/** 波形折线保留的采样数与视图盒几何（宽 22px，与能量微条同宽） */
const WAVE_SAMPLES = 12
const WAVE_WIDTH = 22
const WAVE_TOP = 2
const WAVE_BOTTOM = 9
const WAVE_X0 = 1
const WAVE_STEP = (WAVE_WIDTH - 2) / (WAVE_SAMPLES - 1)
/** 点阵 3×3 与刻度 10 格的内部分档 */
const DOT_CELLS = 9
const TICK_CELLS = 10

const props = withDefaults(defineProps<{
  readout: TelemetryReadout
  styleMode: TelemetryStyle
  reduced?: boolean
}>(), {
  reduced: false
})

const rootEl = ref<HTMLElement | null>(null)
/** DOM 实测二次保险：若因字体差异导致尾项超出父级 .capsule-label 右缘，则整项裁掉尾项绝不半字腰斩。 */
const domVisibleCap = ref<number | null>(null)
const visibleSegments = computed(() => {
  const list = props.readout.segments
  if (domVisibleCap.value === null || domVisibleCap.value >= list.length) return list
  return list.slice(0, Math.max(0, domVisibleCap.value))
})
let labelResizeObserver: ResizeObserver | null = null
let lastLabelWidth = 0
let fitRaf = 0

function scheduleDomFit(reset = false): void {
  if (reset) domVisibleCap.value = null
  if (typeof window === 'undefined' || typeof requestAnimationFrame !== 'function') return
  if (fitRaf) cancelAnimationFrame(fitRaf)
  fitRaf = requestAnimationFrame(() => {
    fitRaf = 0
    const wrap = rootEl.value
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
      domVisibleCap.value = fitCount
    }
  })
}

onMounted(() => {
  scheduleDomFit(true)
  const label = rootEl.value?.closest('.capsule-label') as HTMLElement | null
  if (label && typeof ResizeObserver !== 'undefined') {
    lastLabelWidth = Math.round(label.getBoundingClientRect().width)
    labelResizeObserver = new ResizeObserver(() => {
      const nextW = Math.round(label.getBoundingClientRect().width)
      if (Math.abs(nextW - lastLabelWidth) >= 2) {
        const grew = nextW > lastLabelWidth
        lastLabelWidth = nextW
        scheduleDomFit(grew)
      }
    })
    labelResizeObserver.observe(label)
  }
})

watch(
  () => [props.readout.segments.map(s => `${s.metric}:${s.prefix}:${s.value}`).join('|'), props.styleMode],
  () => {
    domVisibleCap.value = null
    void nextTick(() => scheduleDomFit(false))
  }
)
const pulseGridRefs = new Map<PercentMetric, HTMLElement>()
const pulseTweens = new Map<PercentMetric, gsap.core.Tween>()
const lastPulseSig = new Map<PercentMetric, string>()
const waveGroupRefs = new Map<PercentMetric, SVGGElement>()

const cpuTarget = computed(() =>
  props.readout.segments.find(item => item.metric === 'cpu')?.percent ?? null
)
const gpuTarget = computed(() =>
  props.readout.segments.find(item => item.metric === 'gpu')?.percent ?? null
)
const memoryTarget = computed(() =>
  props.readout.segments.find(item => item.metric === 'memory')?.percent ?? null
)

/** 仅捕捉脉冲档位（点亮柱数 + 快慢节拍），避免 1% 读数波动触发每秒重建跳帧 */
function pulseTierOf(percent: number | null): string {
  if (percent === null) return 'none'
  const bars = activeBarsCount(percent)
  const tempo = percent >= 65 ? 'fast' : 'slow'
  return `${bars}:${tempo}`
}

const cpuPulseTier = computed(() => pulseTierOf(cpuTarget.value))
const gpuPulseTier = computed(() => pulseTierOf(gpuTarget.value))
const memoryPulseTier = computed(() => pulseTierOf(memoryTarget.value))

const animated = reactive({
  cpu: cpuTarget.value ?? 0,
  gpu: gpuTarget.value ?? 0,
  memory: memoryTarget.value ?? 0,
  cpuHasValue: cpuTarget.value !== null,
  gpuHasValue: gpuTarget.value !== null,
  memoryHasValue: memoryTarget.value !== null
})

function hasMetricValue(metric: PercentMetric): boolean {
  if (metric === 'cpu') return animated.cpuHasValue
  if (metric === 'gpu') return animated.gpuHasValue
  return animated.memoryHasValue
}

/** 波形折线最近若干采样（按指标分别保留，初始铺平为当前读数） */
const waveHistory = reactive<Record<PercentMetric, number[]>>({
  cpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(cpuTarget.value)),
  gpu: Array<number>(WAVE_SAMPLES).fill(clampPercent(gpuTarget.value)),
  memory: Array<number>(WAVE_SAMPLES).fill(clampPercent(memoryTarget.value))
})

function clampPercent(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) return 0
  return Math.max(0, Math.min(100, value))
}

function waveY(value: number): number {
  return WAVE_BOTTOM - (clampPercent(value) / 100) * (WAVE_BOTTOM - WAVE_TOP)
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

function setWaveRef(metric: PercentMetric, el: unknown): void {
  if (el instanceof SVGGElement) {
    waveGroupRefs.set(metric, el)
  } else {
    waveGroupRefs.delete(metric)
  }
}

/** 追加一次采样；非减弱动态下让整条折线从右侧滑入一格，形成走纸感 */
function pushWaveSample(metric: PercentMetric, value: number | null): void {
  if (value === null) return
  const samples = waveHistory[metric]
  samples.push(clampPercent(value))
  while (samples.length > WAVE_SAMPLES) samples.shift()
  const group = waveGroupRefs.get(metric)
  if (!group) return
  if (props.reduced) {
    gsap.set(group, { x: 0 })
    return
  }
  void nextTick(() => {
    const current = waveGroupRefs.get(metric)
    if (!current) return
    gsap.fromTo(current, { x: WAVE_STEP }, { x: 0, duration: 0.45, ease: 'power2.out', overwrite: true })
  })
}

function dotLitCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(DOT_CELLS, Math.ceil((clampPercent(percent) / 100) * DOT_CELLS)))
}

/** 3×3 点阵从底行起逐列点亮：列优先、自下而上。 */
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

function gaugeOffset(metric: PercentMetric): number {
  return GAUGE_CIRCUMFERENCE * (1 - gaugeRatio(animated[metric]))
}

function gaugeAngle(metric: PercentMetric): number {
  return -90 + gaugeRatio(animated[metric]) * 180
}

function tickLitCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(TICK_CELLS, Math.round((clampPercent(percent) / 100) * TICK_CELLS)))
}

function tickCursorPos(metric: PercentMetric): number {
  return gaugeRatio(animated[metric]) * 18
}

function setPulseRef(metric: PercentMetric, el: unknown): void {
  if (el instanceof HTMLElement) {
    const isNewNode = pulseGridRefs.get(metric) !== el
    pulseGridRefs.set(metric, el)
    // 新脉冲格栅节点挂载后，若当前为非减弱动态的 pulse 模式则主动恢复该指标呼吸补间，防止 DOM 重建后动画卡死
    if (isNewNode && props.styleMode === 'pulse' && !props.reduced) {
      syncMetricPulse(metric, true)
    }
  } else {
    pulseGridRefs.delete(metric)
    killMetricPulse(metric)
  }
}

function loadLevel(percent: number | null | undefined): 'normal' | 'warm' | 'hot' {
  if (percent === null || percent === undefined) return 'normal'
  if (percent >= 85) return 'hot'
  if (percent >= 65) return 'warm'
  return 'normal'
}

function formattedPercent(metric: PercentMetric, rawValue: string): string {
  if (!hasMetricValue(metric)) return rawValue
  const val = animated[metric]
  return `${Math.round(Math.max(0, Math.min(100, val)))}%`
}

function progressRatio(metric: PercentMetric): number {
  if (!hasMetricValue(metric)) return 0
  const val = animated[metric]
  return Math.max(0.04, Math.min(1, val / 100))
}

function ringOffset(metric: PercentMetric): number {
  if (!hasMetricValue(metric)) return RING_CIRCUMFERENCE
  const val = animated[metric]
  const ratio = Math.max(0, Math.min(1, val / 100))
  return RING_CIRCUMFERENCE * (1 - ratio)
}

function activeBarsCount(percent: number | null | undefined): number {
  if (percent === null || percent === undefined) return 0
  return Math.max(1, Math.min(4, Math.ceil(percent / 25)))
}

function killMetricPulse(metric: PercentMetric): void {
  const existing = pulseTweens.get(metric)
  if (existing) {
    existing.kill()
    pulseTweens.delete(metric)
  }
  const grid = pulseGridRefs.get(metric)
  if (grid) {
    const bars = grid.querySelectorAll<HTMLElement>('i')
    if (bars.length) gsap.set(bars, { clearProps: 'transform,opacity' })
  }
  lastPulseSig.delete(metric)
}

function syncMetricPulse(metric: PercentMetric, force = false): void {
  if (props.styleMode !== 'pulse' || props.reduced) {
    killMetricPulse(metric)
    return
  }
  const tier = metric === 'cpu' ? cpuPulseTier.value : metric === 'gpu' ? gpuPulseTier.value : memoryPulseTier.value
  const grid = pulseGridRefs.get(metric)
  if (!grid || tier === 'none') {
    killMetricPulse(metric)
    return
  }
  // 档位未变且补间仍在运行，跳过重建以保持呼吸律动连续无跳帧
  if (!force && lastPulseSig.get(metric) === tier && pulseTweens.has(metric)) {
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
  pulseTweens.set(metric, tween)
  lastPulseSig.set(metric, tier)
}

function syncPulseAnimation(force = false): void {
  if (props.styleMode !== 'pulse' || props.reduced) {
    for (const metric of PERCENT_METRICS) killMetricPulse(metric)
    return
  }
  for (const metric of PERCENT_METRICS) syncMetricPulse(metric, force)
}

function updateMetricTween(key: PercentMetric, target: number | null): void {
  const flagKey = key === 'cpu' ? 'cpuHasValue' : key === 'gpu' ? 'gpuHasValue' : 'memoryHasValue'
  if (target === null) {
    gsap.killTweensOf(animated, key)
    animated[flagKey] = false
    return
  }
  const safeTarget = Math.max(0, Math.min(100, target))
  if (!animated[flagKey] || props.reduced) {
    gsap.killTweensOf(animated, key)
    animated[flagKey] = true
    animated[key] = safeTarget
    return
  }
  if (Math.abs(animated[key] - safeTarget) < 0.01) {
    gsap.killTweensOf(animated, key)
    animated[key] = safeTarget
    return
  }
  const integerOnly = props.styleMode === 'text' || props.styleMode === 'pulse'
  gsap.to(animated, {
    [key]: safeTarget,
    duration: 0.52,
    ease: 'power2.out',
    overwrite: 'auto',
    // 文本与脉冲模式仅展示整百分比，启用 snap 避免小数中间帧引起无效模板重渲染
    ...(integerOnly ? { snap: { [key]: 1 } } : {})
  })
}

watch(cpuTarget, val => updateMetricTween('cpu', val), { immediate: true })
watch(gpuTarget, val => updateMetricTween('gpu', val), { immediate: true })
watch(memoryTarget, val => updateMetricTween('memory', val), { immediate: true })

watch(cpuTarget, val => pushWaveSample('cpu', val))
watch(gpuTarget, val => pushWaveSample('gpu', val))
watch(memoryTarget, val => pushWaveSample('memory', val))

watch(
  () => props.reduced,
  (isReduced) => {
    if (!isReduced) return
    // 运行时开启减弱动画，立即清掉在途数值补间并直接吸附至最新目标值
    gsap.killTweensOf(animated)
    if (cpuTarget.value !== null) {
      animated.cpuHasValue = true
      animated.cpu = Math.max(0, Math.min(100, cpuTarget.value))
    }
    if (gpuTarget.value !== null) {
      animated.gpuHasValue = true
      animated.gpu = Math.max(0, Math.min(100, gpuTarget.value))
    }
    if (memoryTarget.value !== null) {
      animated.memoryHasValue = true
      animated.memory = Math.max(0, Math.min(100, memoryTarget.value))
    }
  }
)

watch(
  [() => props.styleMode, () => props.reduced, cpuPulseTier, gpuPulseTier, memoryPulseTier],
  ([nextStyle, nextReduced], prev) => {
    const modeChanged = !prev || nextStyle !== prev[0] || nextReduced !== prev[1]
    void nextTick(() => syncPulseAnimation(modeChanged))
  },
  { immediate: true, flush: 'post' }
)

onBeforeUnmount(() => {
  if (fitRaf) cancelAnimationFrame(fitRaf)
  fitRaf = 0
  labelResizeObserver?.disconnect()
  labelResizeObserver = null
  gsap.killTweensOf(animated)
  for (const metric of PERCENT_METRICS) {
    killMetricPulse(metric)
    const group = waveGroupRefs.get(metric)
    if (group) gsap.killTweensOf(group)
  }
})
</script>

<template>
  <span
    ref="rootEl"
    class="telemetry-readout-wrap"
    :class="[`style-${styleMode}`, { 'is-dense': visibleSegments.length >= 4, 'is-reduced': reduced, 'is-empty': visibleSegments.length === 0 }]"
  >
    <template v-for="(seg, idx) in visibleSegments" :key="seg.metric || `net-${idx}`">
      <i v-if="idx > 0" class="tel-sep">·</i>
      <span
        class="tel-seg"
        :class="[
          seg.metric ? `metric-${seg.metric}` : '',
          seg.metric && seg.metric !== 'net' ? `level-${seg.alertLevel ?? loadLevel(seg.percent)}` : '',
          { 'is-thermal-alert': !!seg.thermalAlert }
        ]"
      >
        <em class="tel-pre" :class="{ accent: seg.accent }">{{ seg.prefix }}</em>

        <!-- 处理器、显卡与内存视觉样式 -->
        <template v-if="seg.metric === 'cpu' || seg.metric === 'gpu' || seg.metric === 'memory'">
          <span
            v-if="styleMode === 'bar'"
            class="tel-bar-track"
            aria-hidden="true"
          >
            <i
              class="tel-bar-fill"
              :style="{ transform: `scaleX(${progressRatio(seg.metric)})` }"
            />
          </span>

          <svg
            v-else-if="styleMode === 'ring'"
            class="tel-ring-svg"
            viewBox="0 0 14 14"
            aria-hidden="true"
          >
            <circle class="tel-ring-bg" cx="7" cy="7" r="5" />
            <circle
              class="tel-ring-arc"
              cx="7"
              cy="7"
              r="5"
              :stroke-dasharray="RING_CIRCUMFERENCE"
              :stroke-dashoffset="ringOffset(seg.metric)"
            />
          </svg>

          <span
            v-else-if="styleMode === 'pulse'"
            :ref="el => setPulseRef(seg.metric as PercentMetric, el)"
            class="tel-pulse-grid"
            aria-hidden="true"
          >
            <i
              v-for="barIdx in 4"
              :key="barIdx"
              class="tel-pulse-bar"
              :class="{ 'is-lit': barIdx <= activeBarsCount(seg.percent) }"
              :style="{ '--bar-h': `${3 + barIdx * 1.6}px` }"
            />
          </span>

          <!-- 波形折线：保留最近 12 次采样，逐次从右侧滑入 -->
          <span
            v-else-if="styleMode === 'wave'"
            class="tel-wave"
            aria-hidden="true"
          >
            <svg class="tel-wave-svg" viewBox="0 0 22 10" preserveAspectRatio="none">
              <g :ref="el => setWaveRef(seg.metric as PercentMetric, el)">
                <polyline class="tel-wave-line" :points="wavePoints(seg.metric)" />
                <circle class="tel-wave-head" cx="21" :cy="waveHeadY(seg.metric)" r="1.1" />
              </g>
            </svg>
          </span>

          <!-- 点阵格：3×3 自底行逐列点亮，最高亮格轻微呼吸 -->
          <span
            v-else-if="styleMode === 'dots'"
            class="tel-dots"
            aria-hidden="true"
          >
            <template v-for="row in 3" :key="row">
              <i
                v-for="col in 3"
                :key="col"
                class="tel-dot"
                :class="{
                  'is-lit': dotIsLit(seg.percent, 3 - row, col - 1),
                  'is-peak': dotIsPeak(seg.percent, 3 - row, col - 1)
                }"
              />
            </template>
          </span>

          <!-- 半圆仪表：弧长随读数填充，指针在 -90°～+90° 间摆动 -->
          <span
            v-else-if="styleMode === 'gauge'"
            class="tel-gauge"
            aria-hidden="true"
          >
            <svg class="tel-gauge-svg" viewBox="0 0 20 11">
              <path class="tel-gauge-track" d="M2 10 A8 8 0 0 1 18 10" />
              <path
                class="tel-gauge-arc"
                d="M2 10 A8 8 0 0 1 18 10"
                :stroke-dasharray="GAUGE_CIRCUMFERENCE"
                :stroke-dashoffset="gaugeOffset(seg.metric)"
              />
              <line
                class="tel-gauge-needle"
                x1="10"
                y1="10"
                x2="10"
                y2="3.4"
                :transform="`rotate(${gaugeAngle(seg.metric)} 10 10)`"
              />
              <circle class="tel-gauge-hub" cx="10" cy="10" r="1.1" />
            </svg>
          </span>

          <!-- 刻度游标：10 格细刻度随读数点亮，游标滑至当前刻度并轻微起伏 -->
          <span
            v-else-if="styleMode === 'tick'"
            class="tel-tick"
            aria-hidden="true"
          >
            <i
              v-for="cell in TICK_CELLS"
              :key="cell"
              class="tel-tick-cell"
              :class="{ 'is-lit': cell <= tickLitCount(seg.percent) }"
            />
            <b class="tel-tick-cursor" :style="{ left: `${tickCursorPos(seg.metric)}px` }" />
          </span>

          <span class="tel-val">{{ formattedPercent(seg.metric, seg.value) }}</span>
        </template>

        <!-- 网速等基础读数 -->
        <template v-else>
          <span class="tel-val">{{ seg.value }}</span>
        </template>
      </span>
    </template>
  </span>
</template>

<style scoped>
.telemetry-readout-wrap {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}
.telemetry-readout-wrap.is-dense {
  gap: 4px;
}
.telemetry-readout-wrap.is-dense .tel-seg {
  gap: 3.5px;
}
.telemetry-readout-wrap.is-dense .tel-bar-track {
  width: 19px;
}
.tel-sep {
  font-style: normal;
  line-height: 1;
  opacity: 0.7;
  margin: 0;
}
.tel-seg {
  display: inline-flex;
  align-items: center;
  gap: 4.5px;
  --tel-color: var(--accent);
}
.tel-seg.level-warm {
  --tel-color: var(--warning);
}
.tel-seg.level-hot {
  --tel-color: var(--danger);
}
.tel-pre {
  font-style: normal;
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
  color: var(--text-2);
}
.tel-pre.accent {
  color: var(--accent);
  font-weight: 600;
}
.tel-val {
  color: var(--text);
  font-weight: 600;
  line-height: 1;
  transition: color var(--dur) var(--ease);
}
.tel-seg.level-warm .tel-val,
.tel-seg.level-hot .tel-val {
  color: var(--tel-color);
}
.tel-seg.is-thermal-alert .tel-pre {
  color: var(--tel-color);
  font-weight: 600;
}

/* 能量微条 */
.tel-bar-track {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 24px;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 14%, transparent);
  overflow: hidden;
  box-shadow: inset 0 0 0 0.6px color-mix(in srgb, var(--text) 12%, transparent);
}
.tel-bar-fill {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 999px;
  background: var(--tel-color);
  transform-origin: left center;
  transition: background-color var(--dur) var(--ease);
}

/* 双环仪表 */
.tel-ring-svg {
  display: block;
  width: 13px;
  height: 13px;
  flex: none;
  align-self: center;
  transform: rotate(-90deg);
}
.tel-ring-bg {
  fill: none;
  stroke: color-mix(in srgb, var(--text) 32%, transparent);
  stroke-width: 2.5;
}
.tel-ring-arc {
  fill: none;
  stroke: var(--tel-color);
  stroke-width: 2.5;
  stroke-linecap: round;
  transition: stroke var(--dur) var(--ease);
}

/* 律动格栅 */
.tel-pulse-grid {
  display: inline-flex;
  align-items: flex-end;
  gap: 1.5px;
  height: 10px;
}
.tel-pulse-bar {
  display: block;
  width: 2.5px;
  height: var(--bar-h, 6px);
  border-radius: 1px;
  background: color-mix(in srgb, var(--text) 18%, transparent);
  transform-origin: bottom center;
  transition: background-color var(--dur) var(--ease);
}
.tel-pulse-bar.is-lit {
  background: var(--tel-color);
}

/* 波形折线（22px，与能量微条同宽） */
.tel-wave {
  display: inline-flex;
  width: 22px;
  height: 10px;
  flex: none;
  overflow: hidden;
}
.tel-wave-svg {
  display: block;
  width: 22px;
  height: 10px;
  overflow: hidden;
}
.tel-wave-line {
  fill: none;
  stroke: var(--tel-color);
  stroke-width: 1.4;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.92;
  transition: stroke var(--dur) var(--ease);
}
.tel-wave-head {
  fill: var(--tel-color);
  transition: fill var(--dur) var(--ease);
}

/* 点阵格（3×3，自底行逐列点亮） */
.tel-dots {
  display: grid;
  grid-template-columns: repeat(3, 2.5px);
  grid-template-rows: repeat(3, 2.5px);
  gap: 1px;
  width: 9.5px;
  height: 9.5px;
  flex: none;
}
.tel-dot {
  display: block;
  width: 2.5px;
  height: 2.5px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--text) 18%, transparent);
  transition: background-color var(--dur) var(--ease);
}
.tel-dot.is-lit {
  background: var(--tel-color);
}
.tel-dot.is-peak {
  animation: tel-dot-breathe 1.8s ease-in-out infinite;
}
@keyframes tel-dot-breathe {
  0%, 100% { opacity: 0.62; transform: scale(0.82); }
  50% { opacity: 1; transform: scale(1.16); }
}

/* 半圆仪表（20×11） */
.tel-gauge {
  display: inline-flex;
  width: 20px;
  height: 11px;
  flex: none;
}
.tel-gauge-svg {
  display: block;
  width: 20px;
  height: 11px;
}
.tel-gauge-track {
  fill: none;
  stroke: color-mix(in srgb, var(--text) 22%, transparent);
  stroke-width: 1.6;
  stroke-linecap: round;
}
.tel-gauge-arc {
  fill: none;
  stroke: var(--tel-color);
  stroke-width: 1.6;
  stroke-linecap: round;
  transition: stroke var(--dur) var(--ease);
}
.tel-gauge-needle {
  stroke: var(--tel-color);
  stroke-width: 1.2;
  stroke-linecap: round;
  transition: stroke var(--dur) var(--ease);
}
.tel-gauge-hub {
  fill: var(--tel-color);
  transition: fill var(--dur) var(--ease);
}

/* 刻度游标（20×9） */
.tel-tick {
  position: relative;
  display: inline-flex;
  align-items: flex-end;
  gap: 1px;
  width: 20px;
  height: 9px;
  flex: none;
}
.tel-tick-cell {
  display: block;
  flex: 1 1 0;
  height: 4px;
  min-width: 0;
  border-radius: 0.5px;
  background: color-mix(in srgb, var(--text) 18%, transparent);
  transition: background-color var(--dur) var(--ease);
}
.tel-tick-cell.is-lit {
  background: var(--tel-color);
}
.tel-tick-cursor {
  position: absolute;
  bottom: 0;
  width: 2px;
  height: 9px;
  border-radius: 1px;
  background: var(--tel-color);
  transform: translateX(-1px);
  transform-origin: bottom center;
  animation: tel-tick-bob 1.6s ease-in-out infinite;
  transition: background-color var(--dur) var(--ease);
}
@keyframes tel-tick-bob {
  0%, 100% { transform: translateX(-1px) scaleY(1); }
  50% { transform: translateX(-1px) scaleY(0.64); }
}

/* 减弱动态：点阵与游标的待机呼吸动画全部静止，只保留数值驱动的位移 */
.telemetry-readout-wrap.is-reduced .tel-dot.is-peak,
.telemetry-readout-wrap.is-reduced .tel-tick-cursor {
  animation: none;
  opacity: 1;
  transform: translateX(-1px);
}
.telemetry-readout-wrap.is-reduced .tel-dot.is-peak {
  transform: none;
}
</style>
