<script setup lang="ts">
/**
 * GlassButtonGroupItemExact — 官网 `GlassButtonGroupItem` 的 1:1 Vue 3 忠实翻译版。
 *
 * 支持普通文字/图标项以及 `reveal` 图标悬停展字（GlassReveal）：
 * - 平时保持圆形紧凑图标态；鼠标悬停或键盘聚焦时文字平滑展开（320ms cubic-bezier(0.4, 0, 0.6, 1)），
 *   同时调用 `followGlass()` 驱动外层共享液态玻璃透镜逐帧同步拉伸，不裁切不卡顿。
 */
import { computed, inject, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import { GLASS_BUTTON_GROUP_KEY } from './GlassButtonGroupExact.vue'
import { followGlass } from './GlassLayerExact.vue'

const props = withDefaults(
  defineProps<{
    icon?: IconName
    /** 传入文案即启用官网同款 `reveal` 悬停平滑展字。 */
    reveal?: string
    ariaLabel?: string
    disabled?: boolean
  }>(),
  {
    disabled: false,
  },
)

const emit = defineEmits<{
  click: [event: MouseEvent]
}>()

const group = inject(GLASS_BUTTON_GROUP_KEY, { size: ref('md' as const) })
const size = computed(() => group.size.value)

const PADS = { sm: 12, md: 14, lg: 18 } as const
const GAPS = { sm: 6, md: 8, lg: 8 } as const
const ICON_SIZES = { sm: 14, md: 16, lg: 18 } as const
const TOUCH_HOLD = 1200

const open = shallowRef(false)
const wordWidth = shallowRef<number | null>(null)
const wordRef = useTemplateRef<HTMLSpanElement>('wordEl')
let closeTimer = 0
let ro: ResizeObserver | null = null

const isReveal = computed(() => props.reveal !== undefined)

function turn(el: Element, next: boolean, after = 0) {
  clearTimeout(closeTimer)
  const go = () => {
    open.value = next
    const container = el.closest('[role="toolbar"]') ?? el.closest('[data-glass-layer-host]') ?? el
    followGlass(container)
  }
  if (after > 0) closeTimer = window.setTimeout(go, after)
  else go()
}

function onPointerEnter(e: PointerEvent) {
  if (!isReveal.value || props.disabled) return
  turn(e.currentTarget as Element, true)
}

function onPointerLeave(e: PointerEvent) {
  if (!isReveal.value) return
  turn(e.currentTarget as Element, false, e.pointerType === 'touch' ? TOUCH_HOLD : 0)
}

function onFocus(e: FocusEvent) {
  if (!isReveal.value) return
  const target = e.currentTarget as HTMLElement
  if (target.matches(':focus-visible')) turn(target, true)
}

function onBlur(e: FocusEvent) {
  if (!isReveal.value) return
  turn(e.currentTarget as Element, false)
}

onMounted(() => {
  const el = wordRef.value
  if (!el) return
  const measure = () => {
    const w = parseFloat(getComputedStyle(el).width)
    if (w > 0) wordWidth.value = w
  }
  measure()
  ro = new ResizeObserver(measure)
  ro.observe(el)
})

onBeforeUnmount(() => {
  clearTimeout(closeTimer)
  ro?.disconnect()
  ro = null
})
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    :aria-label="ariaLabel ?? reveal"
    class="gbgi-btn"
    :class="[`is-${size}`, { 'is-reveal': isReveal }]"
    :style="
      isReveal
        ? {
            '--glass-gap': `${GAPS[size]}px`,
            paddingInline: `${open ? PADS[size] : 0}px`,
          }
        : undefined
    "
    @pointerenter="onPointerEnter"
    @pointerleave="onPointerLeave"
    @focus="onFocus"
    @blur="onBlur"
    @click="emit('click', $event)"
  >
    <template v-if="isReveal">
      <span class="gbgi-reveal-wrap">
        <Icon v-if="icon" :name="icon" :size="ICON_SIZES[size]" :stroke="2" />
        <slot />
        <span
          :aria-hidden="!open"
          class="gbgi-reveal-mask"
          :style="
            wordWidth !== null
              ? { width: `${open ? wordWidth : 0}px`, opacity: open ? 1 : 0 }
              : { maxWidth: open ? '240px' : '0px', opacity: open ? 1 : 0 }
          "
        >
          <span ref="wordEl" class="gbgi-reveal-word">{{ reveal }}</span>
        </span>
      </span>
    </template>
    <template v-else>
      <Icon v-if="icon" :name="icon" :size="ICON_SIZES[size]" :stroke="2" />
      <slot />
    </template>
  </button>
</template>

<style scoped>
.gbgi-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  outline: none;
}

.gbgi-btn:focus-visible {
  box-shadow: 0 0 0 2px #3291ff;
}

.gbgi-btn:disabled {
  pointer-events: none;
  opacity: 0.4;
}

/* 1:1 对齐官网 GlassButtonGroupItem 尺寸 */
.gbgi-btn.is-sm {
  height: 28px;
  min-width: 28px;
  gap: 6px;
  padding: 0 12px;
  font-size: 13px;
}

.gbgi-btn.is-md {
  height: 32px;
  min-width: 32px;
  gap: 8px;
  padding: 0 14px;
  font-size: 14px;
}

.gbgi-btn.is-lg {
  height: 40px;
  min-width: 40px;
  gap: 8px;
  padding: 0 18px;
  font-size: 15px;
}

.gbgi-btn.is-reveal {
  transition: padding 320ms cubic-bezier(0.4, 0, 0.6, 1);
}

.gbgi-reveal-wrap {
  display: inline-flex;
  align-items: center;
}

.gbgi-reveal-mask {
  display: block;
  overflow: hidden;
  transition: width 320ms cubic-bezier(0.4, 0, 0.6, 1), opacity 320ms cubic-bezier(0.4, 0, 0.6, 1);
}

.gbgi-reveal-word {
  display: block;
  width: max-content;
  padding-inline-start: var(--glass-gap, 8px);
  white-space: nowrap;
}

@media (prefers-reduced-motion: reduce) {
  .gbgi-btn.is-reveal,
  .gbgi-reveal-mask {
    transition: none;
  }
}
</style>
