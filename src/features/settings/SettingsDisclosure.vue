<script setup lang="ts">
/**
 * 通用实时状态摘要折叠器（SettingsDisclosure）：
 * - 收起状态下在右侧以 `tabular-nums` 清晰呈现当前真实状态摘要（例如 `100% · 320/450ms`、`3 个分组`），
 *   让低频项不再占据首屏空间，又无需点开即可一眼读懂配置状态；
 * - 支持受控 `modelValue` 与非受控 `defaultOpen` 双模式，方便 Ctrl+K 搜索直达或快捷迁移按钮自动展开。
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
  border: 1px solid var(--line);
  border-radius: var(--ctrl-radius, 11px);
  background: var(--well-bg, var(--surface-2));
  margin: 12px 0;
  overflow: hidden;
  transition: border-color 140ms ease, background 140ms ease;
}

.settings-disclosure.is-open {
  border-color: var(--line-strong);
  background: color-mix(in srgb, var(--surface) 76%, var(--well-bg, var(--surface-2)));
}

.disclosure-trigger {
  width: 100%;
  min-height: 46px;
  padding: 10px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
  color: var(--text);
  cursor: pointer;
  background: transparent;
  border: 0;
  transition: background 120ms ease;
}

.disclosure-trigger:hover {
  background: var(--hover);
}

.disclosure-lead {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.disclosure-title-row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.disclosure-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.disclosure-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--accent, var(--text)) 35%, var(--line));
  background: color-mix(in srgb, var(--accent, var(--text)) 11%, transparent);
  color: var(--accent, var(--text));
  white-space: nowrap;
}

.disclosure-desc {
  font-size: 11.5px;
  color: var(--text-3);
  line-height: 1.45;
}

.disclosure-trail {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  max-width: 48%;
}

.disclosure-summary {
  font-size: 11.5px;
  font-family: var(--font-mono);
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
  padding: 2px 8px;
  border-radius: 6px;
  border: 1px solid var(--line);
  background: var(--surface);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.disclosure-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  color: var(--text-2);
  transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1), color 140ms ease;
}

.disclosure-chevron.is-rotated {
  transform: rotate(180deg);
  color: var(--text);
}

.disclosure-panel {
  padding: 4px 14px 14px;
  border-top: 1px solid var(--line);
}

@media (prefers-reduced-motion: reduce) {
  .disclosure-chevron {
    transition: none;
  }
}
</style>
