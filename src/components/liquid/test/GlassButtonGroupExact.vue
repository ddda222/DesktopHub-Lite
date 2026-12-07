<script lang="ts">
import type { InjectionKey, Ref } from 'vue'

export type GlassButtonGroupSize = 'sm' | 'md' | 'lg'

export interface GlassButtonGroupContext {
  size: Ref<GlassButtonGroupSize>
}

export const GLASS_BUTTON_GROUP_KEY: InjectionKey<GlassButtonGroupContext> = Symbol('glass-button-group')
</script>

<script setup lang="ts">
/**
 * GlassButtonGroupExact — 官网 `glass-button-group.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 整组按钮共享单块 `<GlassLayerExact>` 液态玻璃透镜：
 * - 悬停任意子项，整块玻璃双轴异相轻胀；按压任意子项，整组响应按压内光与橡胶绳拖拽；
 * - 搭配 `GlassButtonGroupItemExact` 的 `reveal` 图标展字时，经 `followGlass` 逐帧驱动玻璃外框平滑伸缩；
 * - 支持键盘左右方向键 / Home / End 组内焦点巡航。
 */
import { computed, provide, useTemplateRef } from 'vue'
import type { GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import GlassLayerExact, { type GlassMaterial } from './GlassLayerExact.vue'

const props = withDefaults(
  defineProps<{
    ariaLabel?: string
    size?: GlassButtonGroupSize
    material?: GlassMaterial
    appearance?: 'light' | 'dark'
    tint?: number
    bgColor?: string
    textColor?: string
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    ariaLabel: '操作按钮组',
    size: 'md',
    material: 'clear',
    appearance: 'light',
  },
)

const rootRef = useTemplateRef<HTMLDivElement>('root')
const sizeRef = computed(() => props.size)

provide(GLASS_BUTTON_GROUP_KEY, { size: sizeRef })

function onKeydown(e: KeyboardEvent) {
  const root = rootRef.value
  if (!root) return
  const buttons = [...root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement)
  if (currentIdx < 0 || !buttons.length) return
  let next = -1
  if (e.key === 'ArrowRight') next = (currentIdx + 1) % buttons.length
  else if (e.key === 'ArrowLeft') next = (currentIdx - 1 + buttons.length) % buttons.length
  else if (e.key === 'Home') next = 0
  else if (e.key === 'End') next = buttons.length - 1
  if (next < 0) return
  e.preventDefault()
  buttons[next]?.focus()
}
</script>

<template>
  <div
    ref="root"
    role="toolbar"
    :aria-label="ariaLabel"
    data-glass-layer-host=""
    class="gbg-root"
    :class="[`is-${size}`, `is-${material}`, `is-${appearance}`]"
    :style="material === 'tinted' ? { backgroundColor: bgColor, color: textColor } : undefined"
    @keydown="onKeydown"
  >
    <GlassLayerExact :material="material" :tint="tint" :optics="optics" />
    <slot />
  </div>
</template>

<style scoped>
.gbg-root {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  border-radius: 9999px;
  font-weight: 600;
  white-space: nowrap;
  user-select: none;
  border: 1px solid transparent;
}

.gbg-root.is-sm {
  padding: 2px;
}

.gbg-root.is-md,
.gbg-root.is-lg {
  padding: 4px;
}

.gbg-root.is-clear.is-light {
  border-color: rgba(0, 0, 0, 0.1);
  background-color: rgba(255, 255, 255, 0.6);
  color: #171717;
}

.gbg-root.is-clear.is-dark {
  border-color: rgba(255, 255, 255, 0.15);
  background-color: rgba(255, 255, 255, 0.1);
  color: #ffffff;
}

.gbg-root.is-clear[data-glass-tone='light'] {
  color: #171717;
}

.gbg-root.is-clear[data-glass-tone='dark'] {
  color: #ffffff;
}

.gbg-root.is-tinted {
  background-color: #ffffff;
  color: #171717;
}

/* 组内 hairline 分隔线 */
.gbg-root :deep(.gbg-sep) {
  flex-shrink: 0;
  width: 1px;
  margin: 0 2px;
  background-color: currentColor;
  opacity: 0.2;
}

.gbg-root.is-sm :deep(.gbg-sep) {
  height: 14px;
}

.gbg-root.is-md :deep(.gbg-sep) {
  height: 16px;
}

.gbg-root.is-lg :deep(.gbg-sep) {
  height: 20px;
}
</style>
