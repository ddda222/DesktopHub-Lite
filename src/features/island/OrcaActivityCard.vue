<script setup lang="ts">
/**
 * 岛内 Orca 任务动态详情卡：
 * - 展示最近最多 15 条 Orca 会话状态动态，支持未读计数、单条切换标已读、全部已读与清空；
 * - 正文采用独立滚动容器（.activity-body.scroll-y），不撑爆灵动岛展开高度；
 * - 严格使用主题 CSS 变量与零 backdrop-filter，兼容全部特色主题与浅/深色模式。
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
  openSettings: []
  activateProject: [selector: string | null, projectName: string]
  copied: [projectName: string]
}>()

const rootEl = ref<HTMLElement | null>(null)
const copiedId = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

const unreadCount = computed(() => countUnreadOrcaActivities(props.items))
/** 活跃/待处理任务（等待回答或阻塞）优先归组，供顶部 Hero 大卡与列表分组使用。 */
const isUrgentPhase = (phase: OrcaActivityRecord['phase']): boolean => phase === 'waiting' || phase === 'blocked'
const orderedItems = computed<OrcaActivityRecord[]>(() => {
  const urgent: OrcaActivityRecord[] = []
  const history: OrcaActivityRecord[] = []
  for (const item of props.items) {
    if (isUrgentPhase(item.phase)) urgent.push(item)
    else history.push(item)
  }
  return [...urgent, ...history]
})
const urgentCount = computed(() => props.items.reduce((n, item) => n + (isUrgentPhase(item.phase) ? 1 : 0), 0))
const activeItem = computed<OrcaActivityRecord | null>(
  () => props.items.find(item => item.id === props.selectedId) ?? orderedItems.value[0] ?? null
)
const listItems = computed<OrcaActivityRecord[]>(() => {
  if (orderedItems.value.length <= 1) return []
  return orderedItems.value
})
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

    <div v-if="!items.length" class="empty-guide-card" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="bot" :size="20" />
      </span>
      <strong class="empty-guide-title">暂无 Orca 任务动态</strong>
      <p class="empty-guide-desc">开启智能体状态追踪后，会话进展、等待回答与阻塞提醒会实时汇聚于此。</p>
      <button
        v-gsap-press="pressPose"
        type="button"
        class="primary-btn empty-guide-cta"
        @click="emit('openSettings')"
      >
        <Icon name="settings" :size="13" />
        <span>前往开启 Orca 追踪</span>
      </button>
    </div>

    <template v-else>
      <!-- Bento Hero 大卡：优先呈现当前待回答/阻塞的活跃任务或所选焦点任务 -->
      <article
        v-if="activeItem"
        class="activity-hero"
        :class="{ 'is-urgent': isUrgentPhase(activeItem.phase) }"
      >
        <div class="detail-head">
          <div class="detail-titles">
            <span class="hero-icon" aria-hidden="true">
              <Icon name="bot" :size="14" />
            </span>
            <strong class="detail-project" :title="activeItem.projectName">{{ activeItem.projectName }}</strong>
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

      <!-- 下方紧凑小行区：与顶部 Hero 大卡保持 12px 区块呼吸感，采用 Lapa 双层扫读排版 -->
      <div v-if="listItems.length" class="activity-history-section">
        <div class="history-section-head">
          <span class="history-section-label">
            {{ urgentCount > 0 ? `队列与历史 · ${urgentCount} 条待处理` : '历史记录' }}
          </span>
          <span class="history-section-count">{{ listItems.length }} 条</span>
        </div>
        <div
          class="activity-list scroll-y"
          role="listbox"
          aria-label="Orca 任务动态列表"
        >
          <button
            v-for="item in listItems"
            :key="item.id"
            type="button"
            role="option"
            class="activity-row"
            :class="{
              'is-selected': activeItem?.id === item.id,
              'is-unread': item.unread,
              'is-urgent': isUrgentPhase(item.phase)
            }"
            :aria-selected="activeItem?.id === item.id"
            @click="emit('select', item.id)"
          >
            <div class="row-top">
              <span class="row-title-group">
                <span class="row-dot" :class="{ visible: item.unread }" aria-hidden="true" />
                <Icon name="bot" :size="12" class="row-icon" />
                <strong class="row-project">{{ item.projectName }}</strong>
              </span>
              <span class="row-meta-right">
                <span class="status-chip" :class="phaseClass(item.phase)">{{ item.statusLabel }}</span>
                <time class="row-time">{{ formatTime(item.timestampMs) }}</time>
              </span>
            </div>
            <p class="row-summary">{{ item.oneLineSummary }}</p>
          </button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.orca-activity-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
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

.empty-guide-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 22px 16px;
  border-radius: var(--r-card, 12px);
  background: var(--surface-2);
  text-align: center;
}

.empty-guide-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  margin-bottom: 2px;
  border-radius: var(--r-chip, 8px);
  background: var(--surface-3);
  color: var(--text-3);
}

.empty-guide-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}

.empty-guide-desc {
  margin: 0;
  max-width: 280px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-2);
}

.empty-guide-cta {
  margin-top: 6px;
}

.activity-hero {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--line);
  border-radius: var(--r-card, 12px);
  background: var(--surface-2);
  box-shadow: var(--card-shadow);
}

.activity-hero.is-urgent {
  border-color: color-mix(in srgb, var(--accent) 42%, var(--line));
  box-shadow: inset 3px 0 0 var(--accent);
}

.hero-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: var(--surface-3);
  color: var(--text-2);
  flex: none;
}

.activity-history-section {
  display: grid;
  gap: 6px;
}

.history-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 4px;
  font-size: 11px;
  color: var(--text-3);
}

.history-section-label {
  font-weight: 600;
}

.history-section-count {
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
}

.activity-list {
  display: grid;
  gap: 3px;
  max-height: 136px;
  padding-right: 2px;
}

.activity-row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  width: 100%;
  padding: 7px 9px;
  border: 1px solid transparent;
  border-radius: var(--r-tile, 8px);
  background: transparent;
  text-align: left;
  transition: background 150ms var(--ease-out), border-color 150ms var(--ease-out), box-shadow 150ms var(--ease-out);
}

:global(:root[data-theme='dark']) .activity-row,
:global(:root[data-theme='light']) .activity-row {
  background: var(--tile-rest-bg);
  box-shadow: var(--tile-rest-shadow);
}

.activity-row:hover {
  background: var(--hover);
  border-color: var(--line);
}

:global(:root[data-theme='dark']) .activity-row:hover,
:global(:root[data-theme='light']) .activity-row:hover {
  background: var(--tile-surface);
  border-color: transparent;
  box-shadow: var(--tile-hover-shadow);
}

.activity-row.is-selected {
  border-color: var(--line-strong);
  background: var(--surface-2);
  box-shadow: var(--card-shadow);
}

.row-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.row-title-group {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1;
}

.row-icon {
  flex: none;
  color: var(--text-3);
}

.row-meta-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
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
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.row-summary {
  margin: 0;
  padding-left: 11px;
  min-width: 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-2);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.row-time,
.detail-time {
  font-family: var(--font-mono);
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  flex: none;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface-3);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: none;
}

.status-chip.is-done {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 38%, transparent);
  background: var(--success-weak, var(--surface-3));
}

.status-chip.is-waiting {
  color: var(--accent-ink, var(--accent));
  border-color: color-mix(in srgb, var(--accent) 44%, transparent);
  background: var(--accent-weak);
}

.status-chip.is-blocked {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 44%, transparent);
  background: var(--danger-weak);
}

.detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.detail-titles {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  overflow: hidden;
}

.detail-project {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.detail-workspace {
  font-family: var(--font-mono);
  font-size: 10.5px;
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
  max-height: 176px;
  padding: 2px 2px 2px 0;
  color: var(--text-2);
  font-size: 12.5px;
  line-height: 1.55;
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
