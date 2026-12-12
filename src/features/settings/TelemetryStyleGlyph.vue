<script setup lang="ts">
/**
 * 设置页「仪表样式」选项的静态微缩预览：与胶囊内实时读数同一套视觉语言，
 * 以固定 62% 示例值定格展示，不运行动画。
 */
import type { TelemetryStyle } from '@/features/island/telemetryReadout'

defineProps<{ style: TelemetryStyle }>()

const PREVIEW_PERCENT = 62
const RING_C = 2 * Math.PI * 4
const GAUGE_C = Math.PI * 6
const DOT_CELLS = 9
const TICK_CELLS = 8

const dotLit = Math.max(1, Math.ceil((PREVIEW_PERCENT / 100) * DOT_CELLS))
const tickLit = Math.max(1, Math.round((PREVIEW_PERCENT / 100) * TICK_CELLS))
const ratio = PREVIEW_PERCENT / 100
</script>

<template>
  <span class="tel-glyph" :class="`glyph-${style}`" aria-hidden="true">
    <template v-if="style === 'text'">62%</template>

    <template v-else-if="style === 'bar'">
      <i class="g-bar-track"><i class="g-bar-fill" /></i>
    </template>

    <svg v-else-if="style === 'ring'" class="g-ring" viewBox="0 0 12 12">
      <circle class="g-ring-bg" cx="6" cy="6" r="4" />
      <circle
        class="g-ring-arc"
        cx="6"
        cy="6"
        r="4"
        :stroke-dasharray="RING_C"
        :stroke-dashoffset="RING_C * (1 - ratio)"
      />
    </svg>

    <template v-else-if="style === 'pulse'">
      <i
        v-for="bar in 4"
        :key="bar"
        class="g-pulse-bar"
        :class="{ 'is-lit': bar <= 3 }"
        :style="{ '--bar-h': `${2 + bar * 1.6}px` }"
      />
    </template>

    <svg v-else-if="style === 'wave'" class="g-wave" viewBox="0 0 14 9" preserveAspectRatio="none">
      <polyline class="g-wave-line" points="0,6.6 2,4.4 4,5.6 6,2.4 8,3.8 10,1.6 12,4.8 14,3.4" />
    </svg>

    <template v-else-if="style === 'dots'">
      <template v-for="row in 3" :key="row">
        <i
          v-for="col in 3"
          :key="col"
          class="g-dot"
          :class="{ 'is-lit': (col - 1) * 3 + (3 - row) < dotLit }"
        />
      </template>
    </template>

    <svg v-else-if="style === 'gauge'" class="g-gauge" viewBox="0 0 16 9">
      <path class="g-gauge-track" d="M2 8 A6 6 0 0 1 14 8" />
      <path
        class="g-gauge-arc"
        d="M2 8 A6 6 0 0 1 14 8"
        :stroke-dasharray="GAUGE_C"
        :stroke-dashoffset="GAUGE_C * (1 - ratio)"
      />
      <line
        class="g-gauge-needle"
        x1="8"
        y1="8"
        x2="8"
        y2="3"
        :transform="`rotate(${-90 + ratio * 180} 8 8)`"
      />
    </svg>

    <template v-else-if="style === 'tick'">
      <i
        v-for="cell in TICK_CELLS"
        :key="cell"
        class="g-tick-cell"
        :class="{ 'is-lit': cell <= tickLit }"
      />
      <b class="g-tick-cursor" :style="{ left: `${ratio * 12}px` }" />
    </template>
  </span>
</template>

<style scoped>
.tel-glyph {
  --glyph-accent: var(--w-accent, var(--accent));
  --glyph-dim: color-mix(in srgb, currentColor 18%, transparent);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 11px;
  flex: none;
  color: var(--w-text-2, var(--text-2));
}

/* 跳字精简 */
.glyph-text {
  font-size: 7px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.2px;
  font-variant-numeric: tabular-nums;
}

/* 能量微条 */
.glyph-bar {
  justify-content: flex-start;
}
.g-bar-track {
  display: inline-flex;
  align-items: center;
  width: 14px;
  height: 4px;
  border-radius: 999px;
  background: var(--glyph-dim);
  overflow: hidden;
}
.g-bar-fill {
  display: block;
  width: 62%;
  height: 100%;
  border-radius: 999px;
  background: var(--glyph-accent);
}

/* 双环仪表 */
.g-ring {
  width: 11px;
  height: 11px;
  transform: rotate(-90deg);
}
.g-ring-bg {
  fill: none;
  stroke: var(--glyph-dim);
  stroke-width: 2;
}
.g-ring-arc {
  fill: none;
  stroke: var(--glyph-accent);
  stroke-width: 2;
  stroke-linecap: round;
}

/* 律动格栅 */
.glyph-pulse {
  justify-content: flex-start;
  align-items: flex-end;
  gap: 1px;
}
.g-pulse-bar {
  display: block;
  width: 2px;
  height: var(--bar-h, 4px);
  border-radius: 1px;
  background: var(--glyph-dim);
}
.g-pulse-bar.is-lit {
  background: var(--glyph-accent);
}

/* 波形折线 */
.g-wave {
  width: 14px;
  height: 9px;
  overflow: hidden;
}
.g-wave-line {
  fill: none;
  stroke: var(--glyph-accent);
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-linejoin: round;
}

/* 点阵格 */
.glyph-dots {
  display: grid;
  grid-template-columns: repeat(3, 2px);
  grid-template-rows: repeat(3, 2px);
  gap: 1px;
}
.g-dot {
  display: block;
  width: 2px;
  height: 2px;
  border-radius: 50%;
  background: var(--glyph-dim);
}
.g-dot.is-lit {
  background: var(--glyph-accent);
}

/* 半圆仪表 */
.g-gauge {
  width: 16px;
  height: 9px;
}
.g-gauge-track {
  fill: none;
  stroke: var(--glyph-dim);
  stroke-width: 1.5;
  stroke-linecap: round;
}
.g-gauge-arc {
  fill: none;
  stroke: var(--glyph-accent);
  stroke-width: 1.5;
  stroke-linecap: round;
}
.g-gauge-needle {
  stroke: var(--glyph-accent);
  stroke-width: 1.1;
  stroke-linecap: round;
}

/* 刻度游标 */
.glyph-tick {
  position: relative;
  justify-content: flex-start;
  align-items: flex-end;
  gap: 1px;
}
.g-tick-cell {
  display: block;
  width: 1px;
  height: 3px;
  background: var(--glyph-dim);
}
.g-tick-cell.is-lit {
  background: var(--glyph-accent);
}
.g-tick-cursor {
  position: absolute;
  bottom: 0;
  width: 1.5px;
  height: 7px;
  border-radius: 1px;
  background: var(--glyph-accent);
  transform: translateX(-0.75px);
}
</style>
