<script setup lang="ts">
/**
 * GlassActionButtonExact — 官网 `glass-action-button.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整还原待机水滴分离 -> 点击 SDF 融汇吸收 -> 旋转运行 -> 成功脉冲轻胀 + 路径绘勾 + 逐字清透显现 -> 复位分裂全循环：
 * - idle：右侧箭头作为独立玻璃小水滴浮出（droplet="apart"，apart = 52 / 65 / 78）
 * - pending：水滴经 engine.ts SDF melt 融汇吸入主体，旋转 Spinner
 * - success：触发 pulse 成功脉冲轻胀（--glass-bend 跟随拉伸）+ Check 自绘（glass-draw）+ 逐字浮现（glass-letter）
 * - 实时消费统一 `opticsConfig` 全部 8 项光学参数，支持 `resetAfter` / `resetKey` / `reset()` 反复体验。
 */
import { computed, onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import type { GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import GlassLayerExact, { ensureGlassTestStyles, type GlassMaterial } from './GlassLayerExact.vue'

export type GlassActionState = 'idle' | 'pending' | 'success'

const props = withDefaults(
  defineProps<{
    label: string
    pendingLabel?: string
    successLabel?: string
    errorLabel?: string
    /** 点击后执行的异步动作；返回 Promise 则期间保持 pending 直至完成。 */
    onAction: () => unknown
    /** 成功后自动分裂复位延时（ms），0 表示停留在成功态。 */
    resetAfter?: number
    /** 变更此值可手动触发分裂复位回 idle。 */
    resetKey?: number | string
    material?: GlassMaterial
    size?: 'sm' | 'md' | 'lg'
    appearance?: 'light' | 'dark'
    tint?: number
    bgColor?: string
    textColor?: string
    disabled?: boolean
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    resetAfter: 0,
    material: 'clear',
    size: 'md',
    appearance: 'light',
    disabled: false,
  },
)

const emit = defineEmits<{
  stateChange: [state: GlassActionState]
  error: [error: unknown]
}>()

// 1:1 官网 glass-action-button.tsx 尺寸与时序常量
const SIZES = {
  sm: { apart: 52, merged: 30, cap: 32 },
  md: { apart: 65, merged: 36, cap: 40 },
  lg: { apart: 78, merged: 42, cap: 48 },
} as const
const MERGED_SHIFT = 3
const LETTER = { duration: 0.25, gap: 0.01 }
const CHECK_DRAW = 0.54
const SUCCESS_WAIT = 0.6

const state = shallowRef<GlassActionState>('idle')
const failed = shallowRef(false)
const touched = shallowRef(false)
const landed = shallowRef(0)
const labelWidth = shallowRef<number | undefined>(undefined)

const sizerRef = useTemplateRef<HTMLSpanElement>('sizer')
let ro: ResizeObserver | null = null
let resetTimer = 0
let runId = 0
let alive = true

const sizeSpec = computed(() => SIZES[props.size])
const displayLabel = computed(() => {
  if (state.value === 'pending') return props.pendingLabel ?? props.label
  if (state.value === 'success') return props.successLabel ?? props.label
  return failed.value ? (props.errorLabel ?? props.label) : props.label
})
const chars = computed(() => Array.from(displayLabel.value))
const swollen = computed(() => {
  const entrance = !touched.value
    ? 0
    : LETTER.duration + LETTER.gap * Math.max(0, chars.value.length - 1)
  return Math.max(entrance, touched.value ? CHECK_DRAW : 0) + SUCCESS_WAIT
})

function setState(next: GlassActionState) {
  state.value = next
  emit('stateChange', next)
}

function reset() {
  clearTimeout(resetTimer)
  runId++
  failed.value = false
  if (state.value !== 'idle') {
    touched.value = true
    setState('idle')
  }
}

function run() {
  if (state.value !== 'idle' || props.disabled) return
  clearTimeout(resetTimer)
  const id = ++runId
  const isCurrent = () => alive && id === runId
  touched.value = true
  failed.value = false
  setState('pending')
  const work = new Promise<unknown>((resolve) => resolve(props.onAction()))
  work.then(
    () => {
      if (!isCurrent()) return
      setState('success')
      landed.value += 1
      if (props.resetAfter > 0) {
        resetTimer = window.setTimeout(() => {
          if (isCurrent() && state.value === 'success') setState('idle')
        }, props.resetAfter)
      }
    },
    (err) => {
      if (isCurrent()) {
        failed.value = true
        setState('idle')
      }
      emit('error', err)
    },
  )
}

watch(
  () => props.resetKey,
  (next, prev) => {
    if (next !== prev) reset()
  },
)

defineExpose({ reset, state })

onMounted(() => {
  ensureGlassTestStyles()
  alive = true
  const el = sizerRef.value
  if (!el) return
  const syncW = () => {
    const w = el.offsetWidth
    if (w > 0) labelWidth.value = w
  }
  syncW()
  ro = new ResizeObserver(syncW)
  ro.observe(el)
})

onBeforeUnmount(() => {
  alive = false
  clearTimeout(resetTimer)
  ro?.disconnect()
  ro = null
})
</script>

<template>
  <button
    type="button"
    data-glass-layer-host=""
    data-glass-tempo="quick"
    :data-state="state"
    :aria-busy="state === 'pending'"
    :aria-disabled="state !== 'idle' || undefined"
    :disabled="disabled"
    class="gab-btn"
    :class="[`is-${size}`, `is-${material}`, `is-${appearance}`]"
    :style="{
      paddingRight: `${sizeSpec.merged}px`,
      ...(material === 'tinted' ? { backgroundColor: bgColor, color: textColor } : {}),
    }"
    @click="run"
  >
    <GlassLayerExact
      :material="material"
      :tint="tint"
      :droplet="state === 'idle' ? 'apart' : 'merged'"
      :pulse="landed"
      :pulse-hold="swollen"
      :optics="optics"
    />

    <!-- 16px 外扩渐隐遮罩：让逐字 blur(10px) 浮现永不被硬边裁切 -->
    <span
      aria-hidden="true"
      class="gab-label-window"
      :style="{ width: labelWidth !== undefined ? `${labelWidth}px` : undefined }"
    >
      <span ref="sizer" class="gab-sizer">{{ displayLabel }}</span>
      <span :key="`${state}-${failed ? 'err' : 'ok'}`" class="gab-letters">
        <span
          v-for="(ch, idx) in chars"
          :key="idx"
          :data-glass-letter="touched ? '' : undefined"
          :style="{ '--glass-c': idx }"
        >
          {{ ch === ' ' ? '\u00A0' : ch }}
        </span>
      </span>
    </span>

    <!-- 分离态与融合态之间的弹性占位间距 -->
    <span
      aria-hidden="true"
      class="gab-spacer"
      :style="{ width: `${state === 'idle' ? sizeSpec.apart - sizeSpec.merged : 0}px` }"
    />

    <!-- WebGL2 不可用时的静态分割线兜底，玻璃就绪后自动隐藏 -->
    <span
      v-if="state === 'idle'"
      aria-hidden="true"
      data-glass-fallback=""
      class="gab-divider"
      :style="{ right: `${sizeSpec.cap}px` }"
    />

    <!-- 独立水滴图标槽位：待机右箭头 / 运行转圈 / 成功自绘对勾 -->
    <span
      aria-hidden="true"
      data-glass-drop=""
      class="gab-drop"
      :class="`is-${size}`"
      :style="{ translate: state === 'idle' ? undefined : `${-MERGED_SHIFT}px` }"
    >
      <span :key="state" class="gab-drop-inner" :data-glass-in="touched ? '' : undefined">
        <svg
          v-if="state === 'pending'"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          data-glass-spin=""
        >
          <path d="M21 12a9 9 0 1 1-6.22-8.56" />
        </svg>
        <svg
          v-else-if="state === 'success'"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.5"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path data-glass-draw="" d="M4.5 12.75l6 6 9-13.5" />
        </svg>
        <svg
          v-else
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M4 12h14" />
          <path d="m11 5 7 7-7 7" />
        </svg>
      </span>
    </span>

    <span class="gab-sr-only">{{ label }}</span>
  </button>
</template>

<style scoped>
.gab-btn {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  border-radius: 9999px;
  border: 1px solid transparent;
  font-family: inherit;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  outline: none;
}

.gab-btn[aria-disabled='true'] {
  cursor: default;
}

.gab-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.gab-btn:focus-visible {
  box-shadow: 0 0 0 2px #3291ff;
}

/* 1:1 官网尺寸 */
.gab-btn.is-sm {
  height: 32px;
  padding-left: 16px;
  font-size: 13px;
}

.gab-btn.is-md {
  height: 40px;
  padding-left: 20px;
  font-size: 14px;
}

.gab-btn.is-lg {
  height: 48px;
  padding-left: 24px;
  font-size: 15px;
}

.gab-btn.is-clear.is-light {
  border-color: rgba(0, 0, 0, 0.1);
  background-color: rgba(255, 255, 255, 0.6);
  color: #171717;
}

.gab-btn.is-clear.is-dark {
  border-color: rgba(255, 255, 255, 0.15);
  background-color: rgba(255, 255, 255, 0.1);
  color: #ffffff;
}

.gab-btn.is-clear[data-glass-tone='light'] {
  color: #171717;
}

.gab-btn.is-clear[data-glass-tone='dark'] {
  color: #ffffff;
}

.gab-btn.is-tinted {
  background-color: #171717;
  color: #ffffff;
}

.gab-label-window {
  position: relative;
  display: inline-flex;
  box-sizing: content-box;
  margin: -16px;
  padding: 16px;
  overflow: hidden;
  scale: var(--glass-bend, 1);
  transition: width 300ms cubic-bezier(0.2, 0.8, 0.2, 1);
  mask-image:
    linear-gradient(to right, transparent, #000 8px, #000 calc(100% - 8px), transparent),
    linear-gradient(to bottom, transparent, #000 8px, #000 calc(100% - 8px), transparent);
  mask-composite: intersect;
  -webkit-mask-image:
    linear-gradient(to right, transparent, #000 8px, #000 calc(100% - 8px), transparent),
    linear-gradient(to bottom, transparent, #000 8px, #000 calc(100% - 8px), transparent);
  -webkit-mask-composite: source-in;
}

.gab-sizer {
  position: absolute;
  visibility: hidden;
  pointer-events: none;
  white-space: nowrap;
}

.gab-letters {
  display: inline-flex;
  white-space: nowrap;
}

.gab-spacer {
  flex-shrink: 0;
  transition: width 300ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.gab-divider {
  position: absolute;
  top: 8px;
  bottom: 8px;
  width: 1px;
  background-color: currentColor;
  opacity: 0.2;
  pointer-events: none;
}

.gab-drop {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  scale: var(--glass-bend, 1);
  transition: translate 300ms cubic-bezier(0.2, 0.8, 0.2, 1);
}

.gab-drop.is-sm {
  width: 32px;
  height: 32px;
}

.gab-drop.is-sm svg {
  width: 14px;
  height: 14px;
}

.gab-drop.is-md {
  width: 40px;
  height: 40px;
}

.gab-drop.is-md svg {
  width: 16px;
  height: 16px;
}

.gab-drop.is-lg {
  width: 48px;
  height: 48px;
}

.gab-drop.is-lg svg {
  width: 18px;
  height: 18px;
}

.gab-drop-inner {
  display: flex;
  align-items: center;
  justify-content: center;
}

.gab-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

@media (prefers-reduced-motion: reduce) {
  .gab-label-window,
  .gab-spacer,
  .gab-drop {
    transition: none;
  }
}
</style>
