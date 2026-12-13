<script setup lang="ts">
/**
 * 灵动岛内嵌提问直答表单：
 * - 单题单选点击选项即刻触发提交（直点即回 / 复制并跳转），免二次确认；
 * - 多题分步展示紧凑题号切换条，单选后自动推进至下一未答题；
 * - 自动识别推荐选项并突出徽标与边框；支持单行自定义输入与 Enter 快捷提交。
 */
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import { vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset } from '@/lib/motionPresets'
import { state } from '@/store'
import type { ApprovalCard, IslandQuestion, QuestionResponse } from './useApprovals'

const props = defineProps<{
  questions: IslandQuestion[]
  source: ApprovalCard['source']
  replyMode?: 'direct' | 'jump-confirm'
  disabled: boolean
}>()

const emit = defineEmits<{
  submit: [answers: QuestionResponse[]]
  delegate: []
}>()

// 父组件以请求 ID 作为 key；每张新卡从空白作答状态起步
const drafts = ref(props.questions.map(() => ({ selected: [] as string[], text: '', skipped: false })))
const activeIndex = ref(0)

const activeQuestion = computed(() => props.questions[activeIndex.value] ?? props.questions[0])
const activeDraft = computed(() => drafts.value[activeIndex.value] ?? drafts.value[0])
const isJumpConfirm = computed(() => props.replyMode === 'jump-confirm')
const pressPose = computed(() =>
  props.disabled || state.ui.islandReducedMotion ? undefined : activeMotionPreset.value.buttonTap
)

function isRecommendedOption(option: IslandQuestion['options'][number]): boolean {
  if (option.recommended) return true
  return /(Recommended|（推荐）|\(推荐\))/i.test(`${option.label} ${option.description ?? ''}`)
}

function isQuestionDone(index: number): boolean {
  const draft = drafts.value[index]
  return Boolean(draft && (draft.skipped || draft.selected.length > 0 || draft.text.trim().length > 0))
}

const completed = computed(() => props.questions.filter((_, i) => isQuestionDone(i)).length)
const ready = computed(() => props.questions.length > 0 && completed.value === props.questions.length)

function findNextPendingIndex(fromIndex: number): number | null {
  for (let i = fromIndex + 1; i < props.questions.length; i++) {
    if (!isQuestionDone(i)) return i
  }
  for (let i = 0; i < fromIndex; i++) {
    if (!isQuestionDone(i)) return i
  }
  return null
}

function submitAll(): void {
  if (!ready.value || props.disabled) return
  emit(
    'submit',
    drafts.value.map((d, i) => ({
      id: props.questions[i].id,
      selected: [...d.selected],
      ...(d.text.trim() ? { custom: d.text.trim() } : {})
    }))
  )
}

function chooseOption(index: number, label: string): void {
  if (props.disabled) return
  const q = props.questions[index]
  const d = drafts.value[index]
  if (!q || !d) return
  d.skipped = false
  if (q.multiSelect) {
    d.selected = d.selected.includes(label)
      ? d.selected.filter(value => value !== label)
      : [...d.selected, label]
    return
  }
  d.selected = [label]
  d.text = ''
  if (props.questions.length === 1) {
    submitAll()
    return
  }
  const next = findNextPendingIndex(index)
  if (next !== null) {
    activeIndex.value = next
  }
}

function writeCustom(index: number, event: Event): void {
  const d = drafts.value[index]
  if (!d) return
  d.text = (event.target as HTMLInputElement).value
  d.skipped = false
  if (d.text.trim() && !props.questions[index]?.multiSelect) {
    d.selected = []
  }
}

function handleCustomEnter(): void {
  if (props.disabled) return
  if (ready.value) {
    submitAll()
    return
  }
  if (props.questions.length > 1 && isQuestionDone(activeIndex.value)) {
    const next = findNextPendingIndex(activeIndex.value)
    if (next !== null) activeIndex.value = next
  }
}

function toggleSkip(index: number): void {
  if (props.disabled) return
  const d = drafts.value[index]
  if (!d) return
  d.skipped = !d.skipped
  d.selected = []
  d.text = ''
  if (d.skipped && props.questions.length > 1) {
    const next = findNextPendingIndex(index)
    if (next !== null) activeIndex.value = next
  }
}

const primarySubmitText = computed(() => {
  if (isJumpConfirm.value) return '复制并跳转'
  if (props.questions.length === 1 && !activeQuestion.value?.multiSelect) return '发送'
  if (activeQuestion.value?.multiSelect && props.questions.length === 1) return '确认提交'
  return '提交回答'
})

const showFooterPrimarySubmit = computed(() => {
  if (props.questions.length > 1) return true
  return Boolean(activeQuestion.value?.multiSelect)
})
</script>

<template>
  <form class="question-form" @submit.prevent="submitAll">
    <!-- 多题分步导航条 -->
    <nav v-if="questions.length > 1" class="step-nav" aria-label="问题步骤切换">
      <div class="step-pills">
        <button
          v-for="(q, idx) in questions"
          :key="q.id"
          type="button"
          class="step-pill"
          :class="{
            'is-active': activeIndex === idx,
            'is-done': isQuestionDone(idx)
          }"
          :aria-current="activeIndex === idx ? 'step' : undefined"
          @click="activeIndex = idx"
        >
          <span>第 {{ idx + 1 }} 题</span>
          <Icon v-if="isQuestionDone(idx)" name="check" :size="11" />
        </button>
      </div>
      <span class="step-counter">第 {{ activeIndex + 1 }}/{{ questions.length }} 题</span>
    </nav>

    <!-- 当前题目区块 -->
    <div v-if="activeQuestion && activeDraft" class="question-stage scroll-y">
      <div class="question-head">
        <div class="question-tags">
          <span v-if="activeQuestion.header" class="q-tag">{{ activeQuestion.header }}</span>
          <span v-if="activeQuestion.options.length" class="q-tag">
            {{ activeQuestion.multiSelect ? '多选' : questions.length === 1 ? '单选 · 点击即回' : '单选' }}
          </span>
        </div>
        <button
          v-if="questions.length > 1 && !activeQuestion.fixed"
          type="button"
          class="skip-inline-btn"
          :class="{ 'is-active': activeDraft.skipped }"
          :disabled="disabled"
          @click="toggleSkip(activeIndex)"
        >
          {{ activeDraft.skipped ? '已跳过' : '跳过此题' }}
        </button>
      </div>

      <h3 class="question-title">{{ activeQuestion.question }}</h3>
      <p v-if="activeQuestion.detail" class="question-detail">{{ activeQuestion.detail }}</p>

      <!-- 选项列表：单题单选渲染为即点即交的高质感按钮；多选/多题支持清晰选中态 -->
      <div v-if="activeQuestion.options.length" class="options-list" :role="activeQuestion.multiSelect ? 'group' : 'radiogroup'">
        <button
          v-for="option in activeQuestion.options"
          :key="option.label"
          v-gsap-press="pressPose"
          type="button"
          class="option-btn"
          :class="{
            'is-selected': activeDraft.selected.includes(option.label),
            'is-recommended': isRecommendedOption(option)
          }"
          :aria-pressed="activeDraft.selected.includes(option.label)"
          :disabled="disabled"
          @click="chooseOption(activeIndex, option.label)"
        >
          <span class="option-indicator" :class="{ 'is-multi': activeQuestion.multiSelect }" aria-hidden="true">
            <Icon v-if="activeDraft.selected.includes(option.label)" name="check" :size="11" />
          </span>
          <span class="option-content">
            <span class="option-title-row">
              <strong class="option-label">{{ option.label }}</strong>
              <span v-if="isRecommendedOption(option)" class="rec-badge">推荐</span>
            </span>
            <small v-if="option.description" class="option-desc">{{ option.description }}</small>
          </span>
        </button>
      </div>

      <!-- 单行自定义回复输入栏 -->
      <div v-if="!activeQuestion.fixed" class="custom-reply-row">
        <input
          type="text"
          class="custom-input"
          :value="activeDraft.text"
          :disabled="disabled"
          :aria-label="activeQuestion.question + '，自定义回答'"
          :placeholder="activeQuestion.options.length ? '或输入自定义回答…' : '输入回答并回车发送…'"
          @input="writeCustom(activeIndex, $event)"
          @keydown.enter.prevent="handleCustomEnter"
        />
        <button
          v-if="questions.length === 1 && !activeQuestion.multiSelect"
          v-gsap-press="pressPose"
          type="button"
          class="inline-send-btn"
          :disabled="disabled || (!activeDraft.text.trim() && !activeDraft.selected.length)"
          @click="submitAll"
        >
          <span>{{ isJumpConfirm ? '复制并跳转' : '发送' }}</span>
        </button>
      </div>
    </div>

    <footer class="form-footer">
      <button
        v-gsap-press="pressPose"
        type="button"
        class="delegate-btn"
        :disabled="disabled"
        @click="emit('delegate')"
      >
        跳过 / 回原应用处理
      </button>
      <span v-if="questions.length > 1" class="progress-text">
        已答 {{ completed }}/{{ questions.length }}
      </span>
      <button
        v-if="showFooterPrimarySubmit"
        v-gsap-press="pressPose"
        type="submit"
        class="submit-btn"
        :disabled="disabled || !ready"
      >
        {{ primarySubmitText }}
      </button>
    </footer>
  </form>
</template>

<style scoped>
.question-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
}

.step-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.step-pills {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.step-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 24px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12px;
}

.step-pill.is-done {
  color: var(--success);
  border-color: color-mix(in srgb, var(--success) 45%, var(--line));
}

.step-pill.is-active {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--text);
  font-weight: 600;
}

.step-counter {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.question-stage {
  display: grid;
  gap: 8px;
  max-height: 260px;
  padding-right: 4px;
}

.question-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}

.question-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.q-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 4px;
  border-radius: var(--r-chip);
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-3);
  font-size: 11px;
}

.skip-inline-btn {
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  font-size: 11px;
  color: var(--text-2);
  background: var(--fill-2);
}

.skip-inline-btn.is-active {
  border-color: var(--accent);
  background: var(--accent-weak);
  color: var(--text);
}

.question-title {
  margin: 0;
  font-size: 13px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--text);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
}

.question-detail {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--text-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  user-select: text;
}

.options-list {
  display: grid;
  gap: 4px;
}

.option-btn {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  padding: 8px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-tile);
  background: var(--surface-2);
  color: var(--text);
  text-align: left;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.option-btn:hover:enabled {
  background: var(--hover);
  border-color: var(--accent);
}

.option-btn.is-recommended {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line-strong));
}

.option-btn.is-selected {
  border-color: var(--accent);
  background: var(--accent-weak);
}

.option-indicator {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  margin-top: 4px;
  border: 1.5px solid var(--line-strong);
  border-radius: 50%;
  background: var(--surface-3);
  color: var(--accent-text);
}

.option-indicator.is-multi {
  border-radius: 4px;
}

.option-btn.is-selected .option-indicator {
  border-color: var(--accent);
  background: var(--accent);
  color: var(--accent-text);
}

.option-content {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.option-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.option-label {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.rec-badge {
  display: inline-flex;
  align-items: center;
  padding: 0 4px;
  height: 17px;
  border-radius: var(--r-chip);
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  font-weight: 600;
  flex: none;
}

.option-desc {
  display: block;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.custom-reply-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.custom-input {
  flex: 1;
  min-width: 0;
  height: 32px;
  padding: 4px 8px;
  border: 1px solid var(--line-strong);
  border-radius: var(--r-chip);
  background: var(--surface-2);
  color: var(--text);
  font-size: 13px;
}

.custom-input:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
  border-color: var(--accent);
}

.inline-send-btn {
  flex: none;
  min-height: 32px;
  padding: 4px 12px;
  border: 1px solid var(--accent);
  border-radius: var(--r-chip);
  background: var(--accent);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 600;
}

.inline-send-btn:hover:enabled {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

.form-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 8px;
  border-top: 1px solid var(--line);
}

.delegate-btn {
  margin-inline-end: auto;
  min-height: 28px;
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  color: var(--text-3);
  font-size: 12px;
}

.delegate-btn:hover:enabled {
  background: var(--hover);
  color: var(--text);
}

.progress-text {
  font-size: 12px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.submit-btn {
  min-height: 30px;
  padding: 4px 12px;
  border: 1px solid var(--accent);
  border-radius: var(--r-chip);
  background: var(--accent);
  color: var(--accent-text);
  font-size: 12px;
  font-weight: 600;
}

.submit-btn:hover:enabled {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}

button:disabled {
  opacity: 0.55;
  cursor: default;
}

.inline-send-btn:disabled,
.submit-btn:disabled {
  opacity: 1;
  background: var(--surface-3);
  border-color: var(--line-strong);
  color: var(--text-3);
  cursor: not-allowed;
}

button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
}
</style>
