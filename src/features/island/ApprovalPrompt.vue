<script setup lang="ts">
/**
 * 灵动岛内嵌审批与多轮提问直答卡：
 * - 支持多条并发提问/审批队列的 `< 1 / N >` 循环切换，回答任意条目均直接按 ID 提交；
 * - 顶部信息栏清晰分层：项目名 + 来源角色徽标 + 通道模式（直点即回 / 跳转确认）+ 收起按钮；
 * - 保留 350ms 防连点保护，切换卡片时自动重新计时，避免误点下一项。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import { copyIslandText, invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { gsap, vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset } from '@/lib/motionPresets'
import { state } from '@/store'
import {
  formatAnswersForClipboard,
  resolvePromptReplyMode,
  stepQuestionIndex
} from './orcaActivity'
import QuestionForm from './QuestionForm.vue'
import type { ApprovalAnswer, ApprovalCard, QuestionResponse } from './useApprovals'

const props = defineProps<{
  items?: ApprovalCard[]
  card: ApprovalCard
  count: number
  busy: boolean
}>()

const emit = defineEmits<{
  answer: [
    id: string,
    decision: ApprovalAnswer,
    meta?: {
      replyMode: 'direct' | 'jump-confirm'
      answersText?: string
      worktreeSelector?: string | null
      roleLabel?: string
    }
  ]
  close: []
}>()

const rootEl = ref<HTMLElement | null>(null)
const activeIndex = ref(0)
const inlineFeedback = ref('')
const accepting = ref(false)
let guardTimer: ReturnType<typeof setTimeout> | undefined
let feedbackTimer: ReturnType<typeof setTimeout> | undefined

const resolvedItems = computed<ApprovalCard[]>(() =>
  props.items && props.items.length > 0 ? props.items : [props.card]
)

watch(
  () => resolvedItems.value.map(item => item.id).join('|'),
  () => {
    if (activeIndex.value >= resolvedItems.value.length) {
      activeIndex.value = Math.max(0, resolvedItems.value.length - 1)
    }
  }
)

const activeCard = computed<ApprovalCard>(
  () => resolvedItems.value[activeIndex.value] ?? props.card
)
const displayCount = computed(() => Math.max(props.count, resolvedItems.value.length))
const replyMode = computed(() => resolvePromptReplyMode(activeCard.value))
const projectTitle = computed(() => activeCard.value.projectName?.trim() || activeCard.value.source)
const roleText = computed(() => {
  if (activeCard.value.roleLabel?.trim()) return activeCard.value.roleLabel.trim()
  if (activeCard.value.kind === 'approval') return '权限审批'
  if (activeCard.value.source === 'Orca') return '主会话'
  return activeCard.value.tool || activeCard.value.source
})
const showChannelBadge = computed(
  () => activeCard.value.kind === 'questions' || Boolean(activeCard.value.replyMode)
)
const pressPose = computed(() =>
  props.busy || !accepting.value || state.ui.islandReducedMotion
    ? undefined
    : activeMotionPreset.value.buttonTap
)

const details = computed(() => {
  const card = activeCard.value
  try {
    const args = JSON.parse(card.details)
    if (args && typeof args === 'object' && !Array.isArray(args)) {
      const field = ['command', 'cmd', 'patch'].find(
        key => typeof args[key] === 'string' && args[key].length
      )
      if (field) {
        const { [field]: operation, ...options } = args
        if (options.description === card.title) delete options.description
        return Object.keys(options).length
          ? operation + '\n\n' + JSON.stringify(options, null, 2)
          : operation
      }
    }
  } catch {
    /* 原应用也可以提供非 JSON 的操作正文 */
  }
  return card.details
})

function armGuard(): void {
  clearTimeout(guardTimer)
  accepting.value = false
  guardTimer = setTimeout(() => {
    accepting.value = true
  }, 350)
}

function showInlineFeedback(message: string): void {
  inlineFeedback.value = message
  clearTimeout(feedbackTimer)
  feedbackTimer = setTimeout(() => {
    inlineFeedback.value = ''
  }, 2200)
}

function stepQueue(delta: number): void {
  if (resolvedItems.value.length <= 1) return
  activeIndex.value = stepQuestionIndex(activeIndex.value, delta, resolvedItems.value.length)
}

watch(
  () => activeCard.value.id,
  () => {
    armGuard()
  }
)

onMounted(() => {
  armGuard()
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
  clearTimeout(guardTimer)
  clearTimeout(feedbackTimer)
})

function submit(decision: ApprovalAnswer): void {
  if (!accepting.value || props.busy) return
  if (decision === 'allow') showInlineFeedback('已允许本次操作')
  else if (decision === 'deny') showInlineFeedback('已拒绝本次操作')
  emit('answer', activeCard.value.id, decision, {
    replyMode: replyMode.value,
    worktreeSelector: activeCard.value.worktreeSelector ?? null,
    roleLabel: activeCard.value.roleLabel
  })
}

function submitQuestions(values: QuestionResponse[]): void {
  if (!accepting.value || props.busy) return
  const card = activeCard.value
  const answersText = formatAnswersForClipboard(card.questions ?? [], values)
  if (replyMode.value === 'jump-confirm') {
    void copyIslandText(answersText)
    showInlineFeedback('已复制答案并跳转项目')
  } else {
    showInlineFeedback(
      card.roleLabel?.includes('子代理') ? '已回复 · 已唤醒子代理' : '已回复 · 已提交至会话'
    )
  }
  emit(
    'answer',
    card.id,
    { answers: values },
    {
      replyMode: replyMode.value,
      answersText,
      worktreeSelector: card.worktreeSelector ?? null,
      roleLabel: card.roleLabel
    }
  )
}

async function openOrcaAndDismiss(): Promise<void> {
  if (!accepting.value || props.busy) return
  if (isDesktop) {
    try {
      await invokeHost('focus_orca_window')
    } catch {
      /* 切窗失败仍关闭提醒卡 */
    }
  }
  submit('delegate')
}
</script>

<template>
  <section
    ref="rootEl"
    class="approval"
    :aria-label="activeCard.title"
    :aria-busy="busy"
    @keydown.enter="event => { if (event.repeat) event.preventDefault() }"
  >
    <header class="prompt-header">
      <div class="header-main">
        <strong class="project-name">{{ projectTitle }}</strong>
        <span class="role-badge">{{ roleText }}</span>
        <span
          v-if="showChannelBadge"
          class="channel-badge"
          :class="replyMode === 'jump-confirm' ? 'is-jump' : 'is-direct'"
        >
          {{ replyMode === 'jump-confirm' ? '跳转确认' : '直点即回' }}
        </span>
        <span v-if="activeCard.tool && activeCard.tool !== roleText" class="tool-label">
          {{ activeCard.tool }}
        </span>
      </div>

      <div class="header-controls">
        <div v-if="resolvedItems.length > 1" class="queue-nav" role="group" aria-label="切换待处理请求">
          <button
            type="button"
            class="nav-icon-btn"
            title="上一条"
            aria-label="上一条请求"
            @click="stepQueue(-1)"
          >
            <Icon name="back" :size="12" />
          </button>
          <span class="queue-counter">{{ activeIndex + 1 }} / {{ resolvedItems.length }}</span>
          <button
            type="button"
            class="nav-icon-btn"
            title="下一条"
            aria-label="下一条请求"
            @click="stepQueue(1)"
          >
            <Icon name="chevron-right" :size="12" />
          </button>
        </div>
        <small v-else-if="displayCount > 1" class="pending-count">共 {{ displayCount }} 项</small>
        <button
          type="button"
          class="nav-icon-btn"
          title="收起为胶囊轻提示"
          aria-label="收起提问面板"
          @click="emit('close')"
        >
          <Icon name="close" :size="12" />
        </button>
      </div>
    </header>

    <div v-if="inlineFeedback" class="inline-feedback" role="status">
      <Icon name="check" :size="13" />
      <span>{{ inlineFeedback }}</span>
    </div>

    <div
      v-if="activeCard.kind !== 'questions' || activeCard.questions?.length !== 1 || activeCard.context"
      class="request-summary scroll-y"
    >
      <h2 v-if="activeCard.kind !== 'questions' || activeCard.questions?.length !== 1">
        {{ activeCard.title }}
      </h2>
      <p v-if="activeCard.context" class="context">{{ activeCard.context }}</p>
    </div>

    <QuestionForm
      v-if="activeCard.kind === 'questions' && activeCard.questions"
      :key="activeCard.id"
      :questions="activeCard.questions"
      :source="activeCard.source"
      :reply-mode="replyMode"
      :disabled="busy || !accepting"
      @submit="submitQuestions"
      @delegate="submit('delegate')"
    />
    <div
      v-else-if="activeCard.kind === 'notice'"
      class="approval-body notice scroll-y"
      role="region"
      tabindex="0"
      aria-label="提问内容"
    >
      {{ activeCard.details }}
    </div>
    <pre v-else class="approval-body scroll-y" tabindex="0" aria-label="本次操作内容">{{ details }}</pre>

    <footer v-if="activeCard.kind === 'notice'">
      <span class="context">
        {{ activeCard.source === 'Orca' ? '可在 Orca 窗口中继续处理' : `可在 ${activeCard.source} 对话中回答` }}
      </span>
      <button
        v-gsap-press="pressPose"
        type="button"
        :disabled="busy || !accepting"
        @click="submit('delegate')"
      >
        知道了
      </button>
      <button
        v-if="activeCard.source === 'Orca'"
        v-gsap-press="pressPose"
        type="button"
        class="allow"
        :disabled="busy || !accepting"
        @click="openOrcaAndDismiss"
      >
        <Icon name="external" :size="14" />切回 Orca
      </button>
    </footer>

    <footer v-else-if="activeCard.kind === 'approval'">
      <button
        v-gsap-press="pressPose"
        type="button"
        class="delegate"
        :disabled="busy || !accepting"
        @click="submit('delegate')"
      >
        回原应用审批
      </button>
      <button
        v-gsap-press="pressPose"
        type="button"
        class="deny"
        :disabled="busy || !accepting"
        @click="submit('deny')"
      >
        <Icon name="close" :size="15" />拒绝本次
      </button>
      <button
        v-gsap-press="pressPose"
        type="button"
        class="allow"
        :disabled="busy || !accepting"
        @click="submit('allow')"
      >
        <Icon name="check" :size="15" />允许本次
      </button>
    </footer>
  </section>
</template>

<style scoped>
.approval {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  padding-bottom: 4px;
  color: var(--text);
}

.prompt-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
}

.header-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.project-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.role-badge,
.channel-badge {
  display: inline-flex;
  align-items: center;
  height: 19px;
  padding: 0 4px;
  border-radius: var(--r-chip);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  flex: none;
}

.role-badge {
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-2);
}

.channel-badge.is-direct {
  border: 1px solid color-mix(in srgb, var(--success) 48%, var(--line));
  background: var(--success-weak, var(--surface-3));
  color: var(--success);
}

.channel-badge.is-jump {
  border: 1px solid color-mix(in srgb, var(--warning, var(--accent)) 52%, var(--line));
  background: var(--warning-weak, var(--accent-weak));
  color: var(--warning, var(--accent));
}

.tool-label {
  min-width: 0;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.header-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.queue-nav {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 4px;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  background: var(--surface-2);
}

.queue-counter {
  padding: 0 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.nav-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  color: var(--text-2);
  background: transparent;
}

.nav-icon-btn:hover:enabled {
  background: var(--hover);
  color: var(--text);
}

.pending-count {
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.inline-feedback {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border: 1px solid color-mix(in srgb, var(--success) 45%, var(--line));
  border-radius: var(--r-chip);
  background: var(--success-weak, var(--surface-2));
  color: var(--success);
  font-size: 12px;
  font-weight: 600;
}

footer,
button {
  display: flex;
  align-items: center;
  gap: 4px;
}

.request-summary {
  max-height: 98px;
  overflow-wrap: anywhere;
  user-select: text;
}

h2 {
  margin: 0;
  font-size: 13px;
  line-height: 1.4;
  font-weight: 600;
}

.context {
  margin: 0;
  font-size: 12px;
  color: var(--text-2);
  white-space: pre-wrap;
}

h2 + .context {
  margin-top: 4px;
}

.approval-body {
  max-height: 210px;
  margin: 0;
  padding: 8px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-tile);
  background: var(--surface-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

pre {
  font: 11.5px/1.6 var(--font-mono);
  tab-size: 4;
}

.notice {
  font-size: 13px;
  line-height: 1.6;
}

footer {
  justify-content: flex-end;
  flex-wrap: wrap;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

footer button {
  justify-content: center;
  min-height: 30px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  font-size: 12px;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
  background: var(--fill-2);
}

button:hover:enabled {
  background: var(--hover);
}

button:focus-visible,
.scroll-y:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}

.allow {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}

.allow:hover:enabled {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.deny {
  color: var(--danger);
  border-color: color-mix(in srgb, var(--danger) 40%, var(--line));
  background: transparent;
}

.deny:hover:enabled {
  background: var(--danger-weak);
  border-color: var(--danger);
}

.delegate {
  margin-inline-end: auto;
  border-color: transparent;
  color: var(--text-3);
  font-size: 12px;
  padding-inline: 4px;
}

.delegate:hover:enabled {
  color: var(--text);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
