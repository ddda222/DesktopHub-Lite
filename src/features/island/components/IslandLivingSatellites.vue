<script setup lang="ts">
/**
 * IslandLivingSatellites — 收起态左右液态分裂小圆岛与共享元素 Orca 机器人层。
 *
 * 设计要点：
 * - 左侧小圆岛：4 根 rAF 有机音频声波柱，点击一键静音并弹出横向音量回执；
 * - 右侧小圆岛：Orca 任务状态圆座，点击/悬停平滑展开 Orca 任务速览微卡；
 * - 共享元素层（Shared Element）：Orca 机器人图标本体，在右侧小圆岛 <-> 展开速览微卡左上角之间真物理直飞；
 * - 严格暴露左右小圆岛 DOM 引用供 `useIslandGeometry` 纳入 Win32 HRGN，零裁切、100% 命中；
 * - 全 9 套主题（含流晶深/浅桌面折射）× 全 3 种外壳形态 × 全 3 种水平停靠锚点无缝适配。
 */
import { computed } from 'vue'
import { SATELLITE_DIAMETER_PX, SATELLITE_GAP_PX } from '../livingMotion'
import MorphIconSwap from './MorphIconSwap.vue'

const props = defineProps<{
  showLeft: boolean
  showRight: boolean
  showSharedBot: boolean
  leftSep: number
  rightSep: number
  shiftX: number
  botX: number
  botY: number
  botOpacity: number
  eqScales: readonly [number, number, number, number]
  audioMuted: boolean
  orcaWaiting: boolean
  orcaCount: number
  orcaQuickCardOpen: boolean
  topShellWidth: number
  scale: number
  isNotch: boolean
  isSplit: boolean
  isCrystal: boolean
  crystalTone: 'light' | 'dark'
  anchor: 'left' | 'center' | 'right'
  reduced: boolean
  bindLeftSatEl: (el: HTMLElement | null) => void
  bindRightSatEl: (el: HTMLElement | null) => void
}>()

const emit = defineEmits<{
  toggleMute: []
  toggleOrcaCard: []
  orcaSatHoverEnter: []
  orcaSatHoverLeave: []
}>()

const satDiameter = computed(() => Math.round(SATELLITE_DIAMETER_PX * props.scale))
const satGap = computed(() => Math.round(SATELLITE_GAP_PX * props.scale))
const topOffsetPx = computed(() => (props.isNotch || props.isSplit ? 0 : 2))
const mainHalfW = computed(() => Math.max(70, props.topShellWidth / 2))

const leftOffsetPx = computed(() => {
  const dist = mainHalfW.value + satGap.value + satDiameter.value / 2
  // 左停靠时避免冲出屏幕左边缘，自动镜像收拢到右侧二槽
  if (props.anchor === 'left') {
    const rightBase = props.showRight ? satDiameter.value + satGap.value : 0
    return (dist + rightBase) * props.leftSep
  }
  return -dist * props.leftSep
})

const rightOffsetPx = computed(() => {
  const dist = mainHalfW.value + satGap.value + satDiameter.value / 2
  // 右停靠时镜像到左侧，防止探出屏幕右边界
  if (props.anchor === 'right') {
    const leftBase = props.showLeft ? satDiameter.value + satGap.value : 0
    return -(dist + leftBase) * props.rightSep
  }
  return dist * props.rightSep
})

const leftScale = computed(() => 0.52 + 0.48 * Math.min(1, Math.max(0, props.leftSep)))
const rightScale = computed(() => 0.52 + 0.48 * Math.min(1, Math.max(0, props.rightSep)))

const leftVisible = computed(() => props.showLeft || props.leftSep > 0.04)
const rightVisible = computed(() => props.showRight || props.rightSep > 0.04)

const leftStyle = computed(() => ({
  width: `${satDiameter.value}px`,
  height: `${satDiameter.value}px`,
  opacity: props.reduced ? (props.showLeft ? '1' : '0') : Math.max(0, Math.min(1, (props.leftSep - 0.25) / 0.6)).toFixed(3),
  transform: `translate3d(${(-satDiameter.value / 2 + props.shiftX + leftOffsetPx.value).toFixed(2)}px, ${topOffsetPx.value}px, 0) scale(${leftScale.value.toFixed(3)})`
}))

const rightStyle = computed(() => ({
  width: `${satDiameter.value}px`,
  height: `${satDiameter.value}px`,
  opacity: props.reduced ? (props.showRight ? '1' : '0') : Math.max(0, Math.min(1, (props.rightSep - 0.25) / 0.6)).toFixed(3),
  transform: `translate3d(${(-satDiameter.value / 2 + props.shiftX + rightOffsetPx.value).toFixed(2)}px, ${topOffsetPx.value}px, 0) scale(${rightScale.value.toFixed(3)})`
}))

const sharedBotStyle = computed(() => {
  const visFactor = props.orcaQuickCardOpen ? 1 : Math.min(1, props.rightSep * 1.4)
  const op = props.reduced ? (props.showSharedBot ? 1 : 0) : Math.max(0, Math.min(1, props.botOpacity * visFactor))
  return {
    opacity: op.toFixed(3),
    transform: `translate3d(${(-11 + props.shiftX + props.botX).toFixed(2)}px, ${(-11 + props.botY).toFixed(2)}px, 0)`
  }
})
</script>

<template>
  <div
    class="living-satellites-layer"
    :class="{
      'is-crystal': isCrystal,
      'is-crystal-dark': isCrystal && crystalTone === 'dark',
      'is-crystal-light': isCrystal && crystalTone === 'light'
    }"
  >
    <!-- 左侧液态分裂小圆岛：4 根有机 rAF 音频声波 -->
    <button
      v-if="leftVisible"
      :ref="el => bindLeftSatEl(el as HTMLElement | null)"
      type="button"
      class="living-sat living-sat-audio"
      :class="{ 'is-muted': audioMuted, 'is-hidden': !showLeft }"
      :style="leftStyle"
      :title="audioMuted ? '已静音 · 点击恢复系统声音' : '正在播放音频 · 点击快速静音'"
      :aria-label="audioMuted ? '恢复系统音量' : '快速静音'"
      @pointerdown.stop
      @click.stop="emit('toggleMute')"
    >
      <span class="living-eq" :class="{ 'is-muted': audioMuted }" aria-hidden="true">
        <span
          v-for="(sc, idx) in eqScales"
          :key="idx"
          class="living-eq-col"
          :style="{ transform: `scaleY(${sc.toFixed(3)})` }"
        />
      </span>
    </button>

    <!-- 右侧液态分裂小圆岛：Orca 任务机器人圆座（图标由下方共享元素层承载） -->
    <button
      v-if="rightVisible"
      :ref="el => bindRightSatEl(el as HTMLElement | null)"
      type="button"
      class="living-sat living-sat-orca"
      :class="{ 'is-waiting': orcaWaiting, 'is-hidden': !showRight }"
      :style="rightStyle"
      :title="orcaWaiting ? `Orca 等你拍板 (${orcaCount}) · 点击展开任务速览` : `Orca 正在后台运行 (${orcaCount}) · 点击展开任务速览`"
      :aria-label="orcaWaiting ? '展开 Orca 待拍板速览卡' : '展开 Orca 运行任务速览卡'"
      @pointerdown.stop
      @pointerenter.stop="emit('orcaSatHoverEnter')"
      @pointerleave.stop="emit('orcaSatHoverLeave')"
      @click.stop="emit('toggleOrcaCard')"
    >
      <span v-if="orcaCount > 1" class="living-sat-count" aria-hidden="true">{{ orcaCount > 9 ? '9+' : orcaCount }}</span>
    </button>

    <!-- 共享元素层（Shared Element）：Orca 机器人本体，在右侧小圆岛与速览微卡标题位间平滑直飞 -->
    <div
      v-if="showSharedBot || botOpacity > 0.02"
      class="living-shared-bot"
      :style="sharedBotStyle"
      aria-hidden="true"
    >
      <MorphIconSwap
        kind="bot"
        :waiting="orcaWaiting"
        :size="22"
        bare
        :reduced="reduced"
      />
    </div>
  </div>
</template>

<style scoped>
.living-satellites-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 6;
}

.living-sat {
  position: absolute;
  top: 0;
  left: 50%;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: var(--island-surface-grad, none), var(--surface-glass, var(--surface));
  color: var(--text);
  border: 1px solid var(--island-rim, var(--line-strong));
  box-shadow: inset 0 1px 0 var(--island-top-sheen, transparent);
  backdrop-filter: var(--glass-backdrop, none);
  pointer-events: auto;
  cursor: pointer;
  overflow: visible;
  will-change: transform, opacity;
  transition: border-color 180ms ease, background-color 180ms ease;
}

.living-sat:hover {
  border-color: var(--accent, var(--line-strong));
}

.living-sat.is-hidden {
  pointer-events: none;
}

.living-sat-orca.is-waiting {
  border-color: color-mix(in srgb, var(--warning, #fbbf24) 68%, transparent);
}

.living-satellites-layer.is-crystal.is-crystal-dark .living-sat {
  background: color-mix(in srgb, var(--surface, #0f172a) 78%, transparent);
  border-color: color-mix(in srgb, var(--accent, #38bdf8) 28%, transparent);
}

.living-satellites-layer.is-crystal.is-crystal-light .living-sat {
  background: color-mix(in srgb, var(--surface, #f8fafc) 82%, transparent);
  border-color: color-mix(in srgb, var(--text, #0f172a) 16%, transparent);
}

.living-eq {
  display: inline-flex;
  align-items: center;
  gap: 2.5px;
  height: 15px;
}

.living-eq-col {
  width: 2.2px;
  height: 12px;
  border-radius: 999px;
  background: var(--success, #34d399);
  transform-origin: center;
  will-change: transform;
}

.living-eq.is-muted .living-eq-col {
  background: var(--text-3, #94a3b8);
}

.living-sat-count {
  position: absolute;
  top: -3px;
  right: -3px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9.5px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  background: var(--accent, #3b82f6);
  color: var(--accent-text, var(--surface));
  box-shadow: 0 0 0 1.5px var(--surface);
}

.living-sat-orca.is-waiting .living-sat-count {
  background: var(--warning, #fbbf24);
}

.living-shared-bot {
  position: absolute;
  top: 0;
  left: 50%;
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  z-index: 12;
  will-change: transform, opacity;
}
</style>
