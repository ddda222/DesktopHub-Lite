<script setup lang="ts">
/**
 * 通用实时状态摘要折叠器（SettingsDisclosure）：
 * - 与单层列表盒 `.list-box` 视觉完全统一（10px 圆角 + 1px 发丝线）；
 * - 收起态右侧以等宽字体呈现实时摘要，展开后直接衔接单列列表行。
 */
import { computed, ref, useId } from 'vue'
import Icon from '@/components/Icon.vue'

const props = withDefaults(defineProps<{
  title: string
  description?: string
  summary?: string
  badge?: string
  modelValue?: boolean
  defaultOpen?: boolean
}>(), {
  description: '',
  summary: '',
  badge: '',
  modelValue: undefined,
  defaultOpen: false
})

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()

const innerOpen = ref(props.defaultOpen)
const bodyId = 'disc-' + useId().replace(/[^a-z0-9-]/gi, '')

const isOpen = computed(() => (props.modelValue !== undefined ? props.modelValue : innerOpen.value))

function toggle(): void {
  const next = !isOpen.value
  if (props.modelValue === undefined) {
    innerOpen.value = next
  }
  emit('update:modelValue', next)
}
</script>

<template>
  <section class="settings-disclosure" :class="{ 'is-open': isOpen }">
    <button
      type="button"
      class="disclosure-trigger"
      :aria-expanded="isOpen"
      :aria-controls="bodyId"
      @click="toggle"
    >
      <span class="disclosure-lead">
        <span class="disclosure-title-row">
          <span class="disclosure-title">{{ props.title }}</span>
          <span v-if="props.badge" class="disclosure-badge">{{ props.badge }}</span>
        </span>
        <span v-if="props.description" class="disclosure-desc">{{ props.description }}</span>
      </span>
      <span class="disclosure-trail">
        <span v-if="props.summary" class="disclosure-summary">{{ props.summary }}</span>
        <span class="disclosure-chevron" :class="{ 'is-rotated': isOpen }" aria-hidden="true">
          <Icon name="chevron-down" :size="14" />
        </span>
      </span>
    </button>
    <div v-show="isOpen" :id="bodyId" class="disclosure-panel">
      <slot />
    </div>
  </section>
</template>

<style scoped>
.settings-disclosure {
  border: 1px solid var(--w-line, var(--line));
  border-radius: var(--bench-radius, 10px);
  background: var(--w-surface, var(--surface));
  overflow: hidden;
  transition: border-color var(--dur-fast) var(--ease);
}

.settings-disclosure.is-open {
  border-color: var(--w-line-strong, var(--line-strong));
}

.disclosure-trigger {
  width: 100%;
  min-height: 44px;
  padding: 8px 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  color: var(--w-text, var(--text));
  cursor: pointer;
  background: transparent;
  border: 0;
  transition: background var(--dur-fast) var(--ease);
}

.disclosure-trigger:hover {
  background: var(--w-hover, var(--hover));
}

.disclosure-lead {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.disclosure-title-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.disclosure-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--w-text, var(--text));
}

.disclosure-badge {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 4px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--w-accent, var(--accent)) 32%, transparent);
  background: color-mix(in srgb, var(--w-accent, var(--accent)) 12%, transparent);
  color: var(--accent-ink, var(--w-accent, var(--accent)));
  white-space: nowrap;
}

.disclosure-desc {
  font-size: 11px;
  color: var(--w-text-3, var(--text-3));
  line-height: 1.45;
}

.disclosure-trail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 52%;
}

.disclosure-summary {
  font-size: 11px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--w-text-2, var(--text-2));
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--w-line, var(--line));
  background: var(--w-well, var(--well-bg));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.disclosure-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  color: var(--w-text-3, var(--text-3));
  transition: transform var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.disclosure-chevron.is-rotated {
  transform: rotate(180deg);
  color: var(--w-text, var(--text));
}

.disclosure-panel {
  padding: 8px 12px 12px;
  border-top: 1px solid var(--w-line, var(--line));
}

@media (prefers-reduced-motion: reduce) {
  .disclosure-chevron {
    transition: none;
  }
}
</style>
