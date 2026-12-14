<script setup lang="ts">
/**
 * OrcaQuickCard — 紧凑 Orca 任务速览微卡（严格落在顶栏壳体与 Win32 HRGN 内部）。
 *
 * 设计要点：
 * - 标题左侧预留 26px 精准落位，承接从右侧小圆岛飞入的共享元素 Orca 机器人图标；
 * - 复用现有真实数据源：`OrcaStatusSnapshot`、待审批/提问队列 (`pendingPrompts`) 与最近 Orca 动态 (`orcaActivities`)；
 * - 支持底部抓手 1:1 向上轻拽收起，点外部或 Esc 自动关闭，绝不破坏原有 `OrcaAccountCard` 与 `ApprovalPrompt`；
 * - 全 9 套主题自动继承壳体材质与语义色板，零闪白、零对比度异常。
 */
import { computed } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import type { OrcaStatusSnapshot } from '@/lib/desktop/desktop'
import type { GsapTransitionSpec } from '@/lib/motionPresets'
import type { OrcaActivityRecord } from '../orcaActivity'
import type { ApprovalCard } from '../useApprovals'
import MorphIconSwap from './MorphIconSwap.vue'
import OdometerText from './OdometerText.vue'

const props = defineProps<{
  open: boolean
  expanded: boolean
  tucked: boolean
  motionReduced: boolean
  pillTransition: GsapTransitionSpec
  orcaStatus: OrcaStatusSnapshot
  orcaWaiting: boolean
  orcaCount: number
  stopwatchText: string
  pendingPrompts: ApprovalCard[]
  recentActivities: OrcaActivityRecord[]
  pullY: number
}>()

const emit = defineEmits<{
  hoverEnter: []
  hoverLeave: []
  close: []
  focusOrca: []
  openQuestionCard: []
  openActivityCard: []
  dragStart: [event: PointerEvent]
  dragMove: [event: PointerEvent]
  dragEnd: [event: PointerEvent]
}>()

const headline = computed(() =>
  props.orcaWaiting
    ? `Orca · 等你拍板 (${props.orcaCount})`
    : `Orca · 后台干活中 (${props.orcaCount})`
)

const displayRows = computed(() => {
  const rows: { id: string; title: string; meta: string; actionLabel: string; action: 'question' | 'focus' | 'activity'; amber?: boolean }[] = []
  if (props.pendingPrompts.length > 0) {
    for (const p of props.pendingPrompts.slice(0, 2)) {
      rows.push({
        id: `prompt-${p.id}`,
        title: p.projectName ? `${p.projectName} · ${p.title}` : p.title,
        meta: p.kind === 'approval' ? '等待你的审批拍板' : '等待你的回复',
        actionLabel: '立即处理',
        action: 'question',
        amber: true
      })
    }
    return rows
  }

  // 主状态行：直接透出真实 OrcaStatusSnapshot
  rows.push({
    id: 'orca-live-primary',
    title: props.orcaStatus.label || (props.orcaWaiting ? '存在待确认任务' : `正在推进 ${props.orcaCount} 项任务`),
    meta: props.orcaStatus.tooltip
      ? props.orcaStatus.tooltip.replace(/（点击切回 Orca）$/u, '')
      : (props.orcaWaiting ? '点击切回 Orca 处理' : '后台静默执行中'),
    actionLabel: props.orcaWaiting ? '去处理' : '聚焦 Orca',
    action: 'focus',
    amber: props.orcaWaiting
  })

  // 辅行：若有最近动态则展示最新一条，方便一键看全貌
  const latest = props.recentActivities[0]
  if (latest) {
    rows.push({
      id: `act-${latest.id}`,
      title: latest.projectName ? `${latest.projectName} · ${latest.statusLabel || '动态'}` : (latest.statusLabel || 'Orca 动态'),
      meta: latest.oneLineSummary || latest.fullDetails || '点击查看 Orca 动态历史',
      actionLabel: '动态',
      action: 'activity'
    })
  }
  return rows
})

function handleRowAction(action: 'question' | 'focus' | 'activity'): void {
  if (action === 'question') emit('openQuestionCard')
  else if (action === 'activity') emit('openActivityCard')
  else emit('focusOrca')
}
</script>

<template>
  <GsapPresence
    :initial="motionReduced ? false : { opacity: 0, y: -4, scale: 0.97 }"
    :animate="{ opacity: 1, y: 0, scale: 1 }"
    :exit="motionReduced ? { opacity: 0 } : { opacity: 0, y: -4, scale: 0.97 }"
    :transition="pillTransition"
  >
    <div
      v-if="open && !expanded && !tucked"
      key="orca-quick-card"
      class="orca-quick-card"
      :class="{ 'is-waiting': orcaWaiting }"
      :style="pullY !== 0 ? { transform: `translate3d(0, ${pullY.toFixed(1)}px, 0)` } : undefined"
      role="region"
      aria-label="Orca 任务速览"
      @pointerdown.stop
      @pointerenter="emit('hoverEnter')"
      @pointerleave="emit('hoverLeave')"
    >
      <div class="orca-quick-hd">
        <span class="orca-quick-title">
          <MorphIconSwap
            kind="bot"
            :waiting="orcaWaiting"
            :size="20"
            bare
            :reduced="motionReduced"
          />
          <span>{{ headline }}</span>
          <span v-if="!orcaWaiting" class="orca-quick-timer">
            <OdometerText :value="stopwatchText" :reduced="motionReduced" />
          </span>
        </span>
        <button
          type="button"
          class="orca-quick-close"
          title="收起任务速览"
          @click.stop="emit('close')"
        >
          收起
        </button>
      </div>

      <div class="orca-quick-list">
        <div
          v-for="row in displayRows"
          :key="row.id"
          class="orca-quick-row"
        >
          <div class="orca-quick-row-body">
            <div class="orca-quick-row-name">{{ row.title }}</div>
            <div class="orca-quick-row-meta">{{ row.meta }}</div>
          </div>
          <button
            type="button"
            class="orca-quick-btn"
            :class="{ 'is-amber': row.amber }"
            @click.stop="handleRowAction(row.action)"
          >
            {{ row.actionLabel }}
          </button>
        </div>
      </div>

      <div
        class="orca-quick-drag-zone"
        title="向上轻推收起"
        @pointerdown.stop="emit('dragStart', $event)"
        @pointermove.stop="emit('dragMove', $event)"
        @pointerup.stop="emit('dragEnd', $event)"
        @pointercancel.stop="emit('dragEnd', $event)"
      >
        <span class="orca-quick-drag-bar" aria-hidden="true" />
      </div>
    </div>
  </GsapPresence>
</template>

<style scoped>
.orca-quick-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 6px 12px 6px;
  border-top: 1px solid var(--line);
  color: var(--text);
  will-change: transform;
}

.orca-quick-hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 22px;
}

.orca-quick-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  min-width: 0;
}

.orca-quick-timer {
  font-size: 11px;
  font-weight: 500;
  color: var(--accent-ink, var(--accent));
}

.orca-quick-close {
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  color: var(--text-2);
  background: var(--fill-2);
  transition: background-color 140ms ease, color 140ms ease;
  flex-shrink: 0;
}

.orca-quick-close:hover {
  background: var(--fill-3);
  color: var(--text);
}

.orca-quick-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.orca-quick-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 9px;
  border-radius: var(--r-chip, 8px);
  background: var(--fill-1);
  border: 1px solid var(--line);
}

.orca-quick-row-body {
  min-width: 0;
  flex: 1 1 auto;
}

.orca-quick-row-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.orca-quick-row-meta {
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.orca-quick-btn {
  flex-shrink: 0;
  border-radius: 999px;
  padding: 3px 9px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text);
  background: var(--fill-2);
  border: 1px solid var(--line-strong);
  transition: background-color 140ms ease, border-color 140ms ease, transform 90ms ease-out;
}

.orca-quick-btn:hover {
  background: var(--fill-3);
  border-color: var(--accent);
}

.orca-quick-btn:active {
  transform: scale(0.95);
}

.orca-quick-btn.is-amber {
  background: var(--warning-weak);
  border-color: color-mix(in srgb, var(--warning) 45%, transparent);
  color: var(--warning);
}

.orca-quick-drag-zone {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px 0 2px;
  cursor: ns-resize;
  touch-action: none;
}

.orca-quick-drag-bar {
  width: 32px;
  height: 3.5px;
  border-radius: 999px;
  background: var(--line-strong);
}
</style>
