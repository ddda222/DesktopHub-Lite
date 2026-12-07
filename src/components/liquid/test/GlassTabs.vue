<script lang="ts">
import type { IconName } from '@/components/icon-data'

/** 官网 GlassTabOption 1:1 对应的选项结构。 */
export interface GlassTabOption<T extends string = string> {
  value: T
  label: string
  icon?: IconName
  ariaLabel?: string
}
</script>

<script setup lang="ts" generic="T extends string">
/**
 * GlassTabs — 官网 `glass-tabs.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整还原官网 Tailwind 尺寸、圆角、间隙、配色与无障碍语义：
 * - sm: height 28px, padding 0 12px, font-size 12px, gap 6px
 * - md: height 32px, padding 0 14px, font-size 13px, gap 6px（默认）
 * - lg: height 40px, padding 0 16px, font-size 14px, gap 8px
 * - 容器: inline-flex, gap 4px, padding 4px, rounded-full, bg-black/[0.05] / dark:bg-white/[0.08]
 * - 选中静止背板: data-glass-highlight, bg-white / dark:bg-neutral-700
 * - 键盘支持左右方向键 / Home / End  roving tabindex 切换。
 */
import { useTemplateRef } from 'vue'
import Icon from '@/components/Icon.vue'
import GlassLensExact, { type GlassOpticsConfig } from './GlassLensExact.vue'

const props = withDefaults(
  defineProps<{
    options: readonly GlassTabOption<T>[]
    modelValue: T | null
    ariaLabel: string
    size?: 'sm' | 'md' | 'lg'
    /** 显式指定亮/暗视觉上下文，还原官网 light / dark 两种标准配色。 */
    appearance?: 'light' | 'dark'
    /** 自定义选中静止背板色（即透镜着色），留空使用官网默认白色 / neutral-700。 */
    highlightBg?: string
    /** 自定义选中文字色。 */
    selectedTextColor?: string
    /** 实时光学参数覆盖（透传至底层 GlassLensExact）。 */
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    size: 'md',
    appearance: 'light',
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: T]
}>()

const rootRef = useTemplateRef<HTMLDivElement>('root')
const lensRef = useTemplateRef('lens')

function select(value: T) {
  if (value !== props.modelValue) {
    emit('update:modelValue', value)
  }
}

function onKeydown(event: KeyboardEvent, index: number) {
  const count = props.options.length
  if (!count) return
  let nextIdx = -1
  if (event.key === 'ArrowRight') nextIdx = (index + 1) % count
  else if (event.key === 'ArrowLeft') nextIdx = (index - 1 + count) % count
  else if (event.key === 'Home') nextIdx = 0
  else if (event.key === 'End') nextIdx = count - 1
  if (nextIdx < 0) return
  event.preventDefault()
  const target = props.options[nextIdx]
  if (!target) return
  select(target.value)
  const buttons = rootRef.value?.querySelectorAll<HTMLButtonElement>('[role="radio"]')
  buttons?.[nextIdx]?.focus()
}

defineExpose({
  remeasure: () => lensRef.value?.remeasure(),
})
</script>

<template>
  <div
    ref="root"
    role="radiogroup"
    :aria-label="ariaLabel"
    data-glass-host=""
    class="glass-tabs-root"
    :class="[`is-${size}`, `is-${appearance}`]"
  >
    <GlassLensExact ref="lens" :value="modelValue" :optics="optics" />
    <button
      v-for="(option, idx) in options"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="option.value === modelValue"
      :aria-label="option.ariaLabel ?? option.label"
      :tabindex="option.value === modelValue || (modelValue === null && idx === 0) ? 0 : -1"
      class="glass-tabs-item"
      :class="{ 'is-selected': option.value === modelValue }"
      :style="option.value === modelValue && selectedTextColor ? { '--gt-selected-ink': selectedTextColor } : undefined"
      @click="select(option.value)"
      @keydown="onKeydown($event, idx)"
    >
      <span
        v-if="option.value === modelValue"
        aria-hidden="true"
        data-glass-highlight=""
        class="glass-tabs-highlight"
        :style="highlightBg ? { backgroundColor: highlightBg } : undefined"
      />
      <span v-if="option.icon" class="glass-tabs-icon">
        <Icon :name="option.icon" :size="size === 'sm' ? 14 : 16" :stroke="1.9" />
      </span>
      <span v-if="option.label" class="glass-tabs-label">{{ option.label }}</span>
    </button>
  </div>
</template>

<style scoped>
/* 1:1 对齐官网 glass-tabs.tsx 容器：inline-flex items-center gap-1 rounded-full p-1 */
.glass-tabs-root {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: 9999px;
  -webkit-tap-highlight-color: transparent;
}

.glass-tabs-root.is-light {
  background-color: rgba(0, 0, 0, 0.05);
  --gt-ink: #737373;
  --gt-ink-hover: #171717;
  --gt-selected-ink: #171717;
  --gt-travel-ink: #737373;
  --gt-highlight-bg: #ffffff;
}

.glass-tabs-root.is-dark {
  background-color: rgba(255, 255, 255, 0.08);
  --gt-ink: #a3a3a3;
  --gt-ink-hover: #ffffff;
  --gt-selected-ink: #ffffff;
  --gt-travel-ink: #a3a3a3;
  --gt-highlight-bg: #404040;
}

/* 1:1 对齐官网尺寸：sm / md / lg */
.glass-tabs-item {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  font-family: inherit;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  user-select: none;
  outline: none;
  color: var(--gt-ink);
  transition: color 200ms ease;
}

.glass-tabs-root.is-sm .glass-tabs-item {
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
  gap: 6px;
}

.glass-tabs-root.is-md .glass-tabs-item {
  height: 32px;
  padding: 0 14px;
  font-size: 13px;
  gap: 6px;
}

.glass-tabs-root.is-lg .glass-tabs-item {
  height: 40px;
  padding: 0 16px;
  font-size: 14px;
  gap: 8px;
}

.glass-tabs-item:hover:not(.is-selected) {
  color: var(--gt-ink-hover);
}

.glass-tabs-item.is-selected {
  color: var(--gt-selected-ink);
}

.glass-tabs-item:focus-visible {
  box-shadow: 0 0 0 2px #3291ff;
}

/* 透镜滑行期禁用过渡、隐藏静止背板，并按官网规则将选中文字切回轨迹底色供透镜折射 */
.glass-tabs-root[data-glass-moving] .glass-tabs-item {
  transition: none;
}

.glass-tabs-root[data-glass-traveling] .glass-tabs-item.is-selected {
  color: var(--gt-travel-ink);
}

.glass-tabs-highlight {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  background-color: var(--gt-highlight-bg);
  pointer-events: none;
}

.glass-tabs-root[data-glass-ready] .glass-tabs-highlight,
.glass-tabs-root[data-glass-moving] .glass-tabs-highlight {
  opacity: 0;
}

.glass-tabs-icon,
.glass-tabs-label {
  position: relative;
  z-index: 20;
  display: inline-flex;
  align-items: center;
}

.glass-tabs-icon :deep(svg) {
  flex-shrink: 0;
}
</style>
