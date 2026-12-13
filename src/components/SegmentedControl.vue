<script lang="ts">
/** 分段单选按钮项：支持可选视觉分隔线与微徽标。 */
export interface SegmentedOption<T extends string = string> {
  value: T
  label: string
  badge?: string
  swatch?: string
  dividerBefore?: boolean
}
</script>

<script setup lang="ts" generic="T extends string">
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import { Flip, animateFlipFromState } from '@/lib/gsapMotion'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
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
  /** 选项较多时允许换行（缩窄后仍保持滑块与选中态完整）。 */
  wrap?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [T] }>()
const uid = useId()
const groupEl = ref<HTMLElement | null>(null)
const isCrystal = useCrystalThemeActive()
const flipId = `seg-thumb-${uid}`
let thumbTween: gsap.core.Timeline | null = null

const thumbTransition = computed(() =>
  state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.value.pill
)

watch(
  () => props.modelValue,
  () => {
    const root = groupEl.value
    // 流晶主题启用 WebGL2 透镜滑行，交由 LiquidGlassLens 接管滑块物理
    if (!root || state.ui.islandReducedMotion || isCrystal.value) return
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
  <span ref="groupEl" class="seg has-thumb" :class="{ 'seg-wrap': wrap }" role="radiogroup" :aria-label="label">
    <LiquidGlassLens
      v-if="isCrystal"
      :value="modelValue ?? null"
      orientation="horizontal"
      item-selector=".seg-item"
      highlight-selector=".seg-thumb"
    />
    <template v-for="opt in options" :key="opt.value">
      <span v-if="opt.dividerBefore" class="seg-divider" aria-hidden="true" />
      <label
        class="seg-item"
        :class="{
          'is-on': modelValue === opt.value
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
          <span v-if="opt.swatch" class="seg-swatch" :style="{ background: opt.swatch }" aria-hidden="true" />
          <slot v-if="$slots.preview" name="preview" :option="opt" :active="modelValue === opt.value" />
          <span class="seg-label-text">{{ opt.label }}</span>
          <span v-if="opt.badge" class="seg-badge">{{ opt.badge }}</span>
        </span>
      </label>
    </template>
  </span>
</template>

<style scoped>
/* 带图形预览的选项：图形、文案与徽标保持清晰间距并水平居中对齐 */
.seg-text {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
</style>
