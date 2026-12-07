<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import LiquidGlassSwitch from '@/components/liquid/LiquidGlassSwitch.vue'
import { Flip, animateFlipFromState, vGsapPress } from '@/lib/gsapMotion'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { state } from '@/store'

const props = withDefaults(defineProps<{
  checked: boolean
  disabled?: boolean
  label?: string
  asDecorative?: boolean
  size?: 'default' | 'sm'
}>(), {
  disabled: false,
  label: undefined,
  asDecorative: false,
  size: 'default'
})

const emit = defineEmits<{
  toggle: []
}>()

const knobEl = ref<HTMLElement | null>(null)
const isCrystal = useCrystalThemeActive()

const preserveGeometryTheme = computed(() => state.settings.theme === 'pixel')

const knobTransition = computed(() => {
  if (state.ui.islandReducedMotion) return INSTANT_TRANSITION
  return activeMotionPreset.value.switchKnob
})

const pressPose = computed(() => {
  if (props.disabled || state.ui.islandReducedMotion || preserveGeometryTheme.value) return undefined
  return activeMotionPreset.value.switchPressScale
})

watch(
  () => props.checked,
  () => {
    const el = knobEl.value
    if (!el || state.ui.islandReducedMotion) return
    const flipState = Flip.getState(el)
    void nextTick(() => {
      if (knobEl.value) {
        animateFlipFromState(flipState, knobEl.value, knobTransition.value)
      }
    })
  },
  { flush: 'pre' }
)
</script>

<template>
  <LiquidGlassSwitch
    v-if="isCrystal"
    :model-value="checked"
    :disabled="disabled"
    :decorative="asDecorative"
    :aria-label="label"
    size="sm"
    @update:model-value="emit('toggle')"
  />
  <span
    v-else-if="asDecorative"
    class="switch motion-switch"
    :class="[`size-${size}`, { 'is-on': checked }]"
    aria-hidden="true"
  >
    <span ref="knobEl" class="switch-knob" />
  </span>
  <button
    v-else
    class="switch motion-switch"
    type="button"
    role="switch"
    :class="[`size-${size}`, { 'is-on': checked }]"
    :aria-label="label"
    :aria-checked="checked"
    :disabled="disabled"
    @click="emit('toggle')"
  >
    <span
      ref="knobEl"
      v-gsap-press="pressPose"
      class="switch-knob"
      aria-hidden="true"
    />
  </button>
</template>
