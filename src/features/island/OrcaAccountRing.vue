<script setup lang="ts">
/**
 * 纯 Orca 无头双账号微缩同心环（16×16）：
 * - 外环：当前活跃账号的 5 小时进度（官方百分比优先，否则诚实展示本地统计活跃环，限额冷却时转警示色）；
 * - 内环：7 天进度或备用账号可用态；
 * - 零外网请求、纯 SVG 矢量，适配所有主力主题（明/暗/星舰/琥珀重工/像素/蓝图/霓虹）。
 */
import { computed } from 'vue'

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
}>()

const OUTER_R = 6.2
const INNER_R = 3.6
const OUTER_C = 2 * Math.PI * OUTER_R
const INNER_C = 2 * Math.PI * INNER_R

const outerProgress = computed(() => {
  const q = props.primary?.quota
  if (!q) return 0.18
  if (q.rateLimited) return 1
  if (typeof q.fiveHourPercent === 'number') {
    return Math.max(0.08, Math.min(1, q.fiveHourPercent / 100))
  }
  return q.source === 'local' ? 0.35 : 0.22
})

const innerProgress = computed(() => {
  const sec = props.secondary?.quota
  if (sec) {
    if (sec.rateLimited) return 0.25
    if (typeof sec.sevenDayPercent === 'number') {
      return Math.max(0.12, Math.min(1, sec.sevenDayPercent / 100))
    }
    return 0.72
  }
  const q = props.primary?.quota
  if (q && typeof q.sevenDayPercent === 'number') {
    return Math.max(0.1, Math.min(1, q.sevenDayPercent / 100))
  }
  return 0.5
})

const outerTone = computed(() => {
  const q = props.primary?.quota
  if (!q) return 'accent'
  if (q.rateLimited) return 'danger'
  if (typeof q.fiveHourPercent === 'number' && q.fiveHourPercent >= 85) return 'warning'
  return 'accent'
})

const innerTone = computed(() => {
  const sec = props.secondary?.quota
  if (sec?.rateLimited) return 'warning'
  return sec ? 'success' : 'accent'
})

const outerDashoffset = computed(() => (OUTER_C * (1 - outerProgress.value)).toFixed(2))
const innerDashoffset = computed(() => (INNER_C * (1 - innerProgress.value)).toFixed(2))
</script>

<template>
  <span
    class="orca-ring-badge"
    :class="{ 'is-switching': switching, 'is-open': active }"
    aria-hidden="true"
  >
    <svg class="orca-ring-svg" width="16" height="16" viewBox="0 0 16 16" fill="none">
      <circle class="ring-track" cx="8" cy="8" :r="OUTER_R" stroke-width="1.6" />
      <circle
        class="ring-arc"
        :class="`tone-${outerTone}`"
        cx="8"
        cy="8"
        :r="OUTER_R"
        stroke-width="1.6"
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
  </span>
</template>

<style scoped>
.orca-ring-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  transition: transform 150ms ease;
}
.orca-ring-badge.is-open {
  transform: scale(1.06);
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
