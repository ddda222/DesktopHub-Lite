<script setup lang="ts">
/**
 * 纯 Orca 无头双账号配额徽章（支持紧凑双环与「微环 + 剩余百分比」直读模式）：
 * - 默认按「剩余额度百分比」（100 - usedPercent）直接展示清晰数字，肉眼一眼可读；
 * - 外环：当前活跃账号的 5 小时剩余额度（满环=充裕，低余量转琥珀/红色警示）；
 * - 内环：7 天剩余额度或备用账号可用态；
 * - 零外网请求、纯 SVG 矢量，适配全部内置主题。
 */
import { computed } from 'vue'
import OdometerText from './components/OdometerText.vue'

export interface ConcentricRingAccount {
  id: string
  shortLabel: string
  active: boolean
  quota: {
    source: 'official' | 'local' | 'cooldown' | 'unknown'
    fiveHourPercent: number | null
    sevenDayPercent: number | null
    rateLimited: boolean
    resetLabel: string
  }
}

const props = defineProps<{
  primary: ConcentricRingAccount | null
  secondary: ConcentricRingAccount | null
  switching?: boolean
  active?: boolean
  /** 在胶囊栏中并排显示一眼可读的剩余百分比数字 */
  showPercent?: boolean
  /** 减弱动效模式（供机械滚轮数字优雅降级） */
  reduced?: boolean
}>()

const OUTER_R = 6.2
const INNER_R = 3.6
const OUTER_C = 2 * Math.PI * OUTER_R
const INNER_C = 2 * Math.PI * INNER_R

const remainingFiveHour = computed<number | null>(() => {
  const q = props.primary?.quota
  if (!q) return null
  if (q.rateLimited) return 0
  if (typeof q.fiveHourPercent === 'number' && Number.isFinite(q.fiveHourPercent)) {
    return Math.max(0, Math.min(100, Math.round(100 - q.fiveHourPercent)))
  }
  return null
})

const remainingSevenDay = computed<number | null>(() => {
  const q = props.primary?.quota
  if (!q) return null
  if (typeof q.sevenDayPercent === 'number' && Number.isFinite(q.sevenDayPercent)) {
    return Math.max(0, Math.min(100, Math.round(100 - q.sevenDayPercent)))
  }
  return null
})

const percentText = computed<string>(() => {
  const q = props.primary?.quota
  if (!q) return '--'
  if (q.rateLimited) return '0%'
  if (remainingFiveHour.value !== null) return `${remainingFiveHour.value}%`
  if (remainingSevenDay.value !== null) return `${remainingSevenDay.value}%`
  return '--'
})

const outerProgress = computed(() => {
  const q = props.primary?.quota
  if (!q) return 0.18
  if (q.rateLimited) return 0.08
  if (remainingFiveHour.value !== null) {
    return Math.max(0.08, Math.min(1, remainingFiveHour.value / 100))
  }
  return q.source === 'local' ? 0.45 : 0.25
})

const innerProgress = computed(() => {
  const sec = props.secondary?.quota
  if (sec) {
    if (sec.rateLimited) return 0.12
    if (typeof sec.fiveHourPercent === 'number') {
      const rem = Math.max(0, Math.min(100, 100 - sec.fiveHourPercent))
      return Math.max(0.12, Math.min(1, rem / 100))
    }
    return 0.72
  }
  if (remainingSevenDay.value !== null) {
    return Math.max(0.1, Math.min(1, remainingSevenDay.value / 100))
  }
  return 0.5
})

const outerTone = computed(() => {
  const q = props.primary?.quota
  if (!q) return 'accent'
  if (q.rateLimited) return 'danger'
  if (remainingFiveHour.value !== null) {
    if (remainingFiveHour.value <= 10) return 'danger'
    if (remainingFiveHour.value <= 25) return 'warning'
    if (remainingFiveHour.value >= 50) return 'success'
  }
  return 'accent'
})

const innerTone = computed(() => {
  const sec = props.secondary?.quota
  if (sec?.rateLimited) return 'warning'
  return sec ? 'accent' : 'success'
})

const outerDashoffset = computed(() => (OUTER_C * (1 - outerProgress.value)).toFixed(2))
const innerDashoffset = computed(() => (INNER_C * (1 - innerProgress.value)).toFixed(2))
</script>

<template>
  <span
    class="orca-ring-badge"
    :class="{ 'is-switching': switching, 'is-open': active, 'with-percent': showPercent }"
    aria-hidden="true"
  >
    <svg class="orca-ring-svg" :width="showPercent ? 14 : 16" :height="showPercent ? 14 : 16" viewBox="0 0 16 16" fill="none">
      <circle class="ring-track" cx="8" cy="8" :r="OUTER_R" stroke-width="1.7" />
      <circle
        class="ring-arc"
        :class="`tone-${outerTone}`"
        cx="8"
        cy="8"
        :r="OUTER_R"
        stroke-width="1.7"
        stroke-linecap="round"
        :stroke-dasharray="OUTER_C.toFixed(2)"
        :stroke-dashoffset="outerDashoffset"
        transform="rotate(-90 8 8)"
      />
      <circle class="ring-track inner" cx="8" cy="8" :r="INNER_R" stroke-width="1.4" />
      <circle
        class="ring-arc inner"
        :class="`tone-${innerTone}`"
        cx="8"
        cy="8"
        :r="INNER_R"
        stroke-width="1.4"
        stroke-linecap="round"
        :stroke-dasharray="INNER_C.toFixed(2)"
        :stroke-dashoffset="innerDashoffset"
        transform="rotate(-90 8 8)"
      />
    </svg>
    <span v-if="showPercent" class="orca-ring-pct tnum" :class="`tone-${outerTone}`">
      <OdometerText :value="percentText" :reduced="reduced" />
    </span>
  </span>
</template>

<style scoped>
.orca-ring-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  width: 16px;
  height: 16px;
  flex: none;
  transition: transform 150ms ease;
}
.orca-ring-badge.with-percent {
  width: auto;
  height: auto;
}
.orca-ring-badge.is-open {
  transform: scale(1.03);
}
.orca-ring-badge.is-switching .orca-ring-svg {
  animation: orcaRingSpin 0.9s linear infinite;
}
@keyframes orcaRingSpin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}
.orca-ring-svg {
  display: block;
  width: 16px;
  height: 16px;
  flex: none;
}
.orca-ring-badge.with-percent .orca-ring-svg {
  width: 14px;
  height: 14px;
}
.orca-ring-pct {
  font-size: 11px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.01em;
  color: inherit;
  font-variant-numeric: tabular-nums;
}
.orca-ring-pct.tone-warning {
  color: var(--warning, #f59e0b);
}
.orca-ring-pct.tone-danger {
  color: var(--danger, #ef4444);
}
.ring-track {
  stroke: var(--line-strong, rgba(255, 255, 255, 0.16));
  opacity: 0.45;
}
.ring-track.inner {
  opacity: 0.32;
}
.ring-arc {
  transition: stroke-dashoffset var(--dur) var(--ease), stroke var(--dur) var(--ease);
}
.ring-arc.tone-accent {
  stroke: var(--accent);
}
.ring-arc.tone-success {
  stroke: var(--success, #22c55e);
}
.ring-arc.tone-warning {
  stroke: var(--warning, #f59e0b);
}
.ring-arc.tone-danger {
  stroke: var(--danger, #ef4444);
}
</style>
