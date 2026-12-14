<script setup lang="ts">
/**
 * PeripheralBatteryChip — 收起态键盘/鼠标轻盈透明微电槽组件。
 *
 * 视觉语言：
 * - 彻底摒弃厚重灰底药丸，采用极轻透明微卡无缝融入遥测胶囊；
 * - 上排为细线条键盘/鼠标图标 + 等宽百分比数字，紧贴底部为 2px 实时微能量条；
 * - 常规呈主题协调冷灰/微蓝，<=20% 切琥珀警告，充电中呈翠绿微光，兼容全 9 套主题与减弱动效。
 */
import { computed } from 'vue'
import Icon from '@/components/Icon.vue'

const props = withDefaults(
  defineProps<{
    kind: 'keyboard' | 'mouse'
    percent: number
    charging?: boolean
    low?: boolean
    title?: string
    reduced?: boolean
  }>(),
  {
    charging: false,
    low: false,
    title: '',
    reduced: false
  }
)

const clampedPercent = computed(() => {
  const n = Number.isFinite(props.percent) ? Math.round(props.percent) : 0
  return Math.max(0, Math.min(100, n))
})

const fillPercent = computed(() => Math.max(8, clampedPercent.value))
const isLow = computed(() => !props.charging && (props.low || clampedPercent.value <= 20))
</script>

<template>
  <span
    class="periph-battery-chip"
    :class="{
      'is-charging': charging,
      'is-low': isLow,
      'is-reduced': reduced
    }"
    :title="title || undefined"
    :aria-label="title || `${kind === 'keyboard' ? '键盘' : '鼠标'}电量 ${clampedPercent}%`"
  >
    <span class="periph-chip-top">
      <Icon class="periph-chip-icon" :name="kind" :size="11" :stroke="1.65" />
      <span class="periph-chip-pct">{{ clampedPercent }}%</span>
      <span v-if="charging" class="periph-chip-bolt" aria-hidden="true">⚡</span>
    </span>
    <span class="periph-bar-track" aria-hidden="true">
      <span class="periph-bar-fill" :style="{ width: `${fillPercent}%` }" />
    </span>
  </span>
</template>

<style scoped>
.periph-battery-chip {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  height: 19px;
  padding: 1px 5px 2px;
  border-radius: 5px;
  background: transparent;
  border: 1px solid color-mix(in srgb, var(--line) 68%, transparent);
  color: var(--text);
  flex-shrink: 0;
  box-sizing: border-box;
  line-height: 1;
}

.periph-battery-chip.is-low {
  border-color: color-mix(in srgb, var(--warning) 48%, transparent);
}

.periph-battery-chip.is-charging {
  border-color: color-mix(in srgb, var(--success) 46%, transparent);
}

.periph-chip-top {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  line-height: 1;
}

.periph-chip-icon {
  flex-shrink: 0;
  color: var(--text-2);
}

.periph-battery-chip.is-low .periph-chip-icon {
  color: var(--warning);
}

.periph-battery-chip.is-charging .periph-chip-icon {
  color: var(--success);
}

.periph-chip-pct {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
  color: var(--text);
}

.periph-chip-bolt {
  font-size: 9px;
  line-height: 1;
  color: var(--success);
}

.periph-bar-track {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--text) 16%, transparent);
  overflow: hidden;
}

.periph-bar-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: color-mix(in srgb, var(--text-2) 68%, var(--accent) 32%);
  transition: width 240ms cubic-bezier(0.22, 1, 0.36, 1);
}

.periph-battery-chip.is-low .periph-bar-fill {
  background: var(--warning);
}

.periph-battery-chip.is-charging .periph-bar-fill {
  background: var(--success);
  animation: periph-charge-glow 2.2s ease-in-out infinite;
}

.periph-battery-chip.is-reduced .periph-bar-fill {
  transition: none;
  animation: none;
}

@keyframes periph-charge-glow {
  0%, 100% {
    opacity: 0.72;
  }
  50% {
    opacity: 1;
  }
}

@media (prefers-reduced-motion: reduce) {
  .periph-bar-fill {
    transition: none;
    animation: none !important;
  }
}
</style>
