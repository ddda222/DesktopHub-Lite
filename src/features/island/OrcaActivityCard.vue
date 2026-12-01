<script setup lang="ts">
/**
 * 岛内 Orca 任务动态详情卡：
 * - 展示最近最多 15 条 Orca 会话状态动态，支持未读计数、单条切换标已读、全部已读与清空；
 * - 正文采用独立滚动容器（.activity-body.scroll-y），不撑爆灵动岛展开高度；
 * - 严格使用主题 CSS 变量与零 backdrop-filter，兼容 4 大主力主题、液态玻璃与浅/深色模式。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import { copyIslandText } from '@/lib/desktop/desktop'
import { gsap, vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset } from '@/lib/motionPresets'
import { state } from '@/store'
import { countUnreadOrcaActivities, type OrcaActivityRecord } from './orcaActivity'

const props = defineProps<{
  items: OrcaActivityRecord[]
  selectedId?: string | null
}>()

const emit = defineEmits<{
  select: [id: string]
  markAllRead: []
  clearAll: []
  close: []
  activateProject: [selector: string | null, projectName: string]
  copied: [projectName: string]
}>()

const rootEl = ref<HTMLElement | null>(null)
const copiedId = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

const unreadCount = computed(() => countUnreadOrcaActivities(props.items))
const activeItem = computed<OrcaActivityRecord | null>(
  () => props.items.find(item => item.id === props.selectedId) ?? props.items[0] ?? null
)
const pressPose = computed(() =>
  state.ui.islandReducedMotion ? undefined : activeMotionPreset.value.buttonTap
)

function formatTime(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '--:--'
  const date = new Date(timestampMs)
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${hh}:${mm}`
}

function phaseClass(phase: OrcaActivityRecord['phase']): string {
  if (phase === 'blocked') return 'is-blocked'
  if (phase === 'waiting') return 'is-waiting'
  return 'is-done'
}

async function handleCopy(): Promise<void> {
  const item = activeItem.value
  if (!item) return
  const text = item.fullDetails || item.oneLineSummary
  await copyIslandText(text)
  copiedId.value = item.id
  clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copiedId.value = null
  }, 1800)
  emit('copied', item.projectName)
}

function handleActivateProject(): void {
  const item = activeItem.value
  if (!item) return
  emit('activateProject', item.worktreeSelector ?? null, item.projectName)
}

onMounted(() => {
  if (rootEl.value && !state.ui.islandReducedMotion) {
    const spec = activeMotionPreset.value.popTransition
    gsap.fromTo(
      rootEl.value,
      { opacity: 0, y: 6, scale: 0.985 },
      { opacity: 1, y: 0, scale: 1, duration: spec.duration, ease: spec.ease, clearProps: 'transform' }
    )
  }
})

onBeforeUnmount(() => {
  clearTimeout(copiedTimer)
})
</script>

<template>
  <section ref="rootEl" class="orca-activity-card" aria-label="Orca 任务动态">
    <header class="card-topbar">
      <div class="topbar-title">
        <Icon name="bot" :size="15" />
        <strong>Orca 任务动态</strong>
        <span v-if="unreadCount > 0" class="unread-badge" :aria-label="`未读 ${unreadCount} 条`">
          {{ unreadCount }}
        </span>
      </div>
      <div class="topbar-actions">
        <button
          v-gsap-press="pressPose"
          type="button"
          class="ghost-btn"
          :disabled="unreadCount === 0"
          @click="emit('markAllRead')"
        >
          全部已读
        </button>
        <button
          v-gsap-press="pressPose"
          type="button"
          class="ghost-btn danger-ghost"
          :disabled="items.length === 0"
          @click="emit('clearAll')"
        >
          清空
        </button>
        <button
          v-gsap-press="pressPose"
          type="button"
          class="icon-close-btn"
          title="关闭任务动态"
          aria-label="关闭任务动态"
          @click="emit('close')"
        >
          <Icon name="close" :size="13" />
        </button>
      </div>
    </header>

    <div v-if="!items.length" class="empty-state" role="status">
      <Icon name="bot" :size="20" />
      <span>暂无 Orca 任务动态</span>
    </div>

    <template v-else>
      <!-- 多条记录时提供紧凑可滚动切换列表 -->
      <div
        v-if="items.length > 1"
        class="activity-list scroll-y"
        role="listbox"
        aria-label="Orca 任务动态列表"
      >
        <button
          v-for="item in items"
          :key="item.id"
          type="button"
          role="option"
          class="activity-row"
          :class="{ 'is-selected': activeItem?.id === item.id, 'is-unread': item.unread }"
          :aria-selected="activeItem?.id === item.id"
          @click="emit('select', item.id)"
        >
          <span class="row-dot" :class="{ visible: item.unread }" aria-hidden="true" />
          <strong class="row-project">{{ item.projectName }}</strong>
          <span class="status-chip" :class="phaseClass(item.phase)">{{ item.statusLabel }}</span>
          <span class="row-summary">{{ item.oneLineSummary }}</span>
          <time class="row-time">{{ formatTime(item.timestampMs) }}</time>
        </button>
      </div>

      <!-- 当前选中条目的完整详情 -->
      <article v-if="activeItem" class="activity-detail">
        <div class="detail-head">
          <div class="detail-titles">
            <strong class="detail-project">{{ activeItem.projectName }}</strong>
            <span
              v-if="activeItem.workspaceName && activeItem.workspaceName !== activeItem.projectName"
              class="detail-workspace"
            >
              {{ activeItem.workspaceName }}
            </span>
          </div>
          <div class="detail-meta">
            <span class="status-chip" :class="phaseClass(activeItem.phase)">
              {{ activeItem.statusLabel }}
            </span>
            <time class="detail-time">{{ formatTime(activeItem.timestampMs) }}</time>
          </div>
        </div>

        <div
          class="activity-body scroll-y"
          role="region"
          tabindex="0"
          :aria-label="`${activeItem.projectName} 任务详情`"
        >
          {{ activeItem.fullDetails || activeItem.oneLineSummary }}
        </div>

        <footer class="detail-footer">
          <button
            v-gsap-press="pressPose"
            type="button"
            class="secondary-btn"
            @click="handleCopy"
          >
            <Icon :name="copiedId === activeItem.id ? 'check' : 'copy'" :size="13" />
            <span>{{ copiedId === activeItem.id ? '已复制' : '复制全文' }}</span>
          </button>
          <button
            v-gsap-press="pressPose"
            type="button"
            class="primary-btn"
            @click="handleActivateProject"
          >
            <Icon name="external" :size="13" />
            <span>切至该项目</span>
          </button>
        </footer>
      </article>
    </template>
  </section>
</template>

<style scoped>
.orca-activity-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  padding-bottom: 4px;
  color: var(--text);
}

.card-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.topbar-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  color: var(--text);
}

.topbar-title strong {
  font-weight: 650;
  white-space: nowrap;
}

.unread-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-chip);
  color: var(--text);
  background: transparent;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}

button:hover:enabled {
  background: var(--hover);
}

button:disabled {
  opacity: 0.42;
  cursor: default;
}

button:focus-visible,
.activity-body:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.ghost-btn {
  min-height: 24px;
  padding: 2px 7px;
  border-color: transparent;
  font-size: 11.5px;
  color: var(--text-2);
}

.ghost-btn:hover:enabled {
  color: var(--text);
}

.danger-ghost:hover:enabled {
  color: var(--danger);
  background: var(--danger-weak);
}

.icon-close-btn {
  width: 24px;
  height: 24px;
  padding: 0;
  border-color: transparent;
  color: var(--text-3);
}

.icon-close-btn:hover:enabled {
  color: var(--text);
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 28px 12px;
  border: 1px dashed var(--line);
  border-radius: var(--r-tile);
  background: var(--surface-2);
  color: var(--text-3);
  font-size: 12.5px;
}

.activity-list {
  display: grid;
  gap: 4px;
  max-height: 116px;
  padding-right: 2px;
}

.activity-row {
  display: grid;
  grid-template-columns: auto auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px solid var(--line);
  border-radius: var(--r-chip);
  background: var(--surface-2);
  text-align: left;
  font-size: 12px;
}

.activity-row:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.activity-row.is-selected {
  border-color: var(--accent);
  background: var(--accent-weak);
}

.row-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: transparent;
  flex: none;
}

.row-dot.visible {
  background: var(--accent);
}

.row-project {
  font-weight: 650;
  color: var(--text);
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-2);
}

.row-time,
.detail-time {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  flex: none;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--r-chip);
  border: 1px solid var(--line-strong);
  background: var(--surface-3);
  color: var(--text-2);
  font-size: 10.5px;
  font-weight: 600;
  white-space: nowrap;
  flex: none;
}

.status-chip.is-done {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 45%, var(--line));
  background: var(--success-weak, var(--surface-3));
}

.status-chip.is-waiting {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 50%, var(--line));
  background: var(--accent-weak);
}

.status-chip.is-blocked {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 48%, var(--line));
  background: var(--danger-weak);
}

.activity-detail {
  display: grid;
  gap: 8px;
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.detail-titles {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.detail-project {
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-workspace {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.activity-body {
  max-height: 200px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: var(--r-tile);
  background: var(--surface-2);
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.detail-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.secondary-btn,
.primary-btn {
  min-height: 30px;
  padding: 4px 11px;
  font-size: 12px;
  font-weight: 600;
}

.secondary-btn {
  background: var(--surface-2);
  border-color: var(--line-strong);
  color: var(--text);
}

.primary-btn {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
}

.primary-btn:hover:enabled {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
</style>
