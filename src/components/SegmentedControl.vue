<script lang="ts">
/** 分段单选按钮项：支持可选视觉分隔线、玻璃材质色调与微徽标。 */
export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  badge?: string
  tone?: 'default' | 'glass'
  dividerBefore?: boolean
}
</script>

<script setup lang="ts" generic="T extends string">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import { Flip, animateFlipFromState } from '@/lib/gsapMotion'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { state } from '@/store'

/**
 * 基于 GSAP Flip 的分段单选滑块：
 * 选中项切换或换行时由 Flip 自动捕获前后几何状态，平滑滑移至新位置。
 * 支持 modelValue 为 null / undefined，便于跨行互斥时非激活行完全无高亮态。
 */
const props = defineProps<{
  options: SegmentedOption<T>[]
  modelValue?: T | null
  name: string
  label: string
}>()

const emit = defineEmits<{ 'update:modelValue': [T] }>()
const uid = useId()
const groupEl = ref<HTMLElement | null>(null)
const flipId = `seg-thumb-${uid}`
let thumbTween: gsap.core.Timeline | null = null

const thumbTransition = computed(() =>
  state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.value.pill
)

watch(
  () => props.modelValue,
  () => {
    const root = groupEl.value
    if (!root || state.ui.islandReducedMotion) return
    if (thumbTween) {
      thumbTween.progress(1).kill()
      thumbTween = null
    }
    const prev = root.querySelector<HTMLElement>('.seg-thumb')
    if (!prev) return
    const flipState = Flip.getState(prev)
    void nextTick(() => {
      const currentRoot = groupEl.value
      if (!currentRoot || !currentRoot.isConnected) return
      const next = currentRoot.querySelector<HTMLElement>('.seg-thumb')
      if (next) {
        thumbTween = animateFlipFromState(flipState, next, thumbTransition.value, { absolute: true })
      }
    })
  },
  { flush: 'pre' }
)

onBeforeUnmount(() => {
  thumbTween?.kill()
  thumbTween = null
})
</script>

<template>
  <span ref="groupEl" class="seg has-thumb" role="radiogroup" :aria-label="label">
    <template v-for="opt in options" :key="opt.value">
      <span v-if="opt.dividerBefore" class="seg-divider" aria-hidden="true" />
      <label
        class="seg-item"
        :class="{
          'is-on': modelValue === opt.value,
          'is-glass-option': opt.tone === 'glass'
        }"
      >
        <input
          class="sr-only"
          type="radio"
          :name="name"
          :value="opt.value"
          :checked="modelValue === opt.value"
          @change="emit('update:modelValue', opt.value)"
        />
        <span
          v-if="modelValue === opt.value"
          :data-flip-id="flipId"
          class="seg-thumb"
          aria-hidden="true"
        />
        <span class="seg-text">
          <span v-if="opt.tone === 'glass'" class="seg-glass-dot" aria-hidden="true" />
          <span class="seg-label-text">{{ opt.label }}</span>
          <span v-if="opt.badge" class="seg-badge">{{ opt.badge }}</span>
        </span>
      </label>
    </template>
  </span>
</template>
