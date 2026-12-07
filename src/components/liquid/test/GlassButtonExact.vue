<script setup lang="ts">
/**
 * GlassButtonExact — 官网 `glass-button.tsx` 的 1:1 Vue 3 忠实翻译版。
 *
 * 完整还原：
 * - 原版尺寸比例：sm (32px) / md (40px) / lg (48px) / xl (64px)
 * - 悬停双轴异相果冻晃动、按压鼓胀与内光（LIGHT / GLOW）、橡胶绳拖拽牵引（PULL）
 * - 支持 clear / tinted 两种材质与统一 `opticsConfig` 全部 8 项实时调参。
 */
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import type { GlassOpticsConfig } from '@/lib/liquidGlass/opticsConfig'
import GlassLayerExact, { type GlassMaterial } from './GlassLayerExact.vue'

withDefaults(
  defineProps<{
    material?: GlassMaterial
    size?: 'sm' | 'md' | 'lg' | 'xl'
    appearance?: 'light' | 'dark'
    icon?: IconName
    iconPosition?: 'start' | 'end'
    tint?: number
    /** 仅 tinted 材质生效：自定义底色与文字色。 */
    bgColor?: string
    textColor?: string
    pull?: boolean
    disabled?: boolean
    optics?: Partial<GlassOpticsConfig>
  }>(),
  {
    material: 'clear',
    size: 'md',
    appearance: 'light',
    iconPosition: 'end',
    pull: true,
    disabled: false,
  },
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const ICON_SIZES = { sm: 14, md: 16, lg: 18, xl: 20 } as const
</script>

<template>
  <button
    type="button"
    data-glass-layer-host=""
    :disabled="disabled"
    class="gb-btn"
    :class="[`is-${size}`, `is-${material}`, `is-${appearance}`]"
    :style="material === 'tinted' ? { backgroundColor: bgColor, color: textColor } : undefined"
    @click="emit('click', $event)"
  >
    <GlassLayerExact :material="material" :tint="tint" :pull="pull" :optics="optics" />
    <Icon v-if="icon && iconPosition === 'start'" :name="icon" :size="ICON_SIZES[size]" :stroke="2" />
    <span class="gb-label"><slot /></span>
    <Icon v-if="icon && iconPosition === 'end'" :name="icon" :size="ICON_SIZES[size]" :stroke="2" />
  </button>
</template>

<style scoped>
.gb-btn {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border-radius: 9999px;
  font-family: inherit;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
  outline: none;
  border: 1px solid transparent;
}

.gb-btn:focus-visible {
  box-shadow: 0 0 0 2px #3291ff;
}

.gb-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

/* 1:1 对齐官网 glass-button.tsx 尺寸 */
.gb-btn.is-sm {
  height: 32px;
  gap: 6px;
  padding: 0 16px;
  font-size: 13px;
}

.gb-btn.is-md {
  height: 40px;
  gap: 8px;
  padding: 0 20px;
  font-size: 14px;
}

.gb-btn.is-lg {
  height: 48px;
  gap: 8px;
  padding: 0 24px;
  font-size: 15px;
}

.gb-btn.is-xl {
  height: 64px;
  gap: 10px;
  padding: 0 32px;
  font-size: 18px;
}

/* clear 材质兜底与自适应深浅字色 */
.gb-btn.is-clear.is-light {
  border-color: rgba(0, 0, 0, 0.1);
  background-color: rgba(255, 255, 255, 0.6);
  color: #171717;
}

.gb-btn.is-clear.is-dark {
  border-color: rgba(255, 255, 255, 0.15);
  background-color: rgba(255, 255, 255, 0.1);
  color: #ffffff;
}

.gb-btn.is-clear[data-glass-tone='light'] {
  color: #171717;
}

.gb-btn.is-clear[data-glass-tone='dark'] {
  color: #ffffff;
}

/* tinted 默认主色（可由 bgColor / textColor 覆盖） */
.gb-btn.is-tinted {
  background-color: #171717;
  color: #ffffff;
}

.gb-label {
  display: inline-flex;
  align-items: center;
}
</style>
