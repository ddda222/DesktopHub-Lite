<script setup lang="ts">
/**
 * 翻译与通用 AI 快问一体化面板：
 * - 顶部一键切换「翻译 ｜ 快问」，共用已配置的同一个大模型接口与密钥；
 * - 翻译模式：支持任意语言自动识别（非中文默认译为中文，中文默认译为英文），提供极简目标覆盖；
 * - 快问模式：不限定只能翻译，支持任意领域提问、Markdown 清晰排版渲染、一键复制与连续追问。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassActionButton, { type LiquidActionStatus } from '@/components/liquid/LiquidGlassActionButton.vue'
import LiquidGlassLens from '@/components/liquid/LiquidGlassLens.vue'
import { vGsapPress, vGsapPulse } from '@/lib/gsapMotion'
import { useCrystalThemeActive } from '@/lib/liquidGlass/useGlassHost'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import type { TranslateDirection } from '@/lib/desktop/types'
import { renderSimpleMarkdownHtml } from '@/features/files/filePreviewFormat'
import { describeTranslateTarget } from './languageDetect'
import {
  cancelTranslation,
  clearAskConversation,
  clearTranslationHistory,
  closePanel,
  continueAskFromTranslation,
  copyTranslation,
  copyTranslationText,
  deleteTranslationHistoryItem,
  loadTranslationHistory,
  openHistoryItem,
  pushToast,
  setAskInput,
  setTranslationDirection,
  setTranslationMode,
  setTranslationSource,
  state,
  submitQuickAsk,
  submitTranslation,
  type TranslationHistoryItem
} from '@/store'
import { onMounted } from 'vue'

const props = defineProps<{ standalone?: boolean }>()
const isCrystal = useCrystalThemeActive()
/** 独立翻译窗保持 0 WebGL Context，仅在灵动岛内启用流晶光学透镜与液滴按钮。 */
const useCrystalGlass = computed(() => isCrystal.value && !props.standalone)
const askThreadEl = ref<HTMLElement | null>(null)
const sourceTextareaEl = ref<HTMLTextAreaElement | null>(null)
const askTextareaEl = ref<HTMLTextAreaElement | null>(null)
const lastAskQuestion = ref('')

// 历史视图状态（切换「当前工作区 ↔ 历史记录」，不把历史列表和输入框挤在同一窄屏里）
const historyOpen = ref(false)
const historyFilter = ref<'all' | 'translate' | 'ask'>('all')
const historyQuery = ref('')
const detailHistoryId = ref<string | null>(null)
const confirmClearHistory = ref(false)
let clearHistoryTimer: ReturnType<typeof setTimeout> | null = null

const translateSuccessPulse = ref(false)
const askSuccessPulse = ref(false)
let translatePulseTimer: ReturnType<typeof setTimeout> | null = null
let askPulseTimer: ReturnType<typeof setTimeout> | null = null

const translateActionStatus = computed<LiquidActionStatus>(() => {
  if (isLoading.value) return 'pending'
  if (translateSuccessPulse.value) return 'success'
  return 'idle'
})

const askActionStatus = computed<LiquidActionStatus>(() => {
  if (askLoading.value) return 'pending'
  if (askSuccessPulse.value) return 'success'
  return 'idle'
})

watch(
  () => state.translation.status,
  (next, prev) => {
    if (prev === 'loading' && next === 'done') {
      translateSuccessPulse.value = true
      if (translatePulseTimer) clearTimeout(translatePulseTimer)
      translatePulseTimer = setTimeout(() => {
        translateSuccessPulse.value = false
      }, 1400)
    } else if (next !== 'done') {
      translateSuccessPulse.value = false
    }
  }
)

watch(
  () => state.translation.askStatus,
  (next, prev) => {
    if (prev === 'loading' && next === 'done') {
      askSuccessPulse.value = true
      if (askPulseTimer) clearTimeout(askPulseTimer)
      askPulseTimer = setTimeout(() => {
        askSuccessPulse.value = false
      }, 1400)
    } else if (next !== 'done') {
      askSuccessPulse.value = false
    }
  }
)

onMounted(() => {
  void loadTranslationHistory()
})

onBeforeUnmount(() => {
  if (translatePulseTimer) clearTimeout(translatePulseTimer)
  if (askPulseTimer) clearTimeout(askPulseTimer)
  if (clearHistoryTimer) clearTimeout(clearHistoryTimer)
})

const MAX_CHARS = 5000
const NEAR_LIMIT = 4500

const TARGET_OVERRIDES: ReadonlyArray<{ value: TranslateDirection; label: string; title: string }> = [
  { value: 'auto', label: '自动', title: '自动识别语言：任意外语→中文，中文→英文' },
  { value: 'en-zh', label: '译中文', title: '将任意输入统一翻译为中文' },
  { value: 'zh-en', label: '译英文', title: '将任意输入统一翻译为英文' }
]

const mode = computed(() => state.translation.mode)
const isAskMode = computed(() => mode.value === 'ask')

function dismiss(): void {
  if (props.standalone) {
    cancelTranslation()
    void invokeHost('close_translation_window')
  } else {
    closePanel()
  }
}

/** 弹出独立翻译窗口（从原全局顶栏迁回翻译视图头部，降低顶栏噪点）。 */
async function openSeparateWindow(): Promise<void> {
  if (!isDesktop) {
    pushToast('浏览器样稿不打开独立翻译窗口', 'info')
    return
  }
  try {
    await invokeHost('open_translation_window', { focus: true })
  } catch (error) {
    pushToast(`无法打开独立翻译窗口：${String(error)}`, 'error')
  }
}

// 翻译模式派生状态
const status = computed(() => state.translation.status)
const isLoading = computed(() => state.translation.status === 'loading')
const count = computed(() => state.translation.source.length)
const hasSource = computed(() => state.translation.source.length > 0)
const nearLimit = computed(() => count.value > NEAR_LIMIT)
const atLimit = computed(() => count.value >= MAX_CHARS)
const targetHint = computed(() => describeTranslateTarget(state.translation.direction, state.translation.source))
const resultText = computed(() => state.translation.result?.text ?? '')
const resultMeta = computed(() => {
  const result = state.translation.result
  if (!result) return ''
  return `${result.provider} · ${result.model} · 耗时 ${(result.elapsedMs / 1000).toFixed(1)}s`
})

// 快问模式派生状态
const askStatus = computed(() => state.translation.askStatus)
const askLoading = computed(() => askStatus.value === 'loading')
const askCount = computed(() => state.translation.askInput.length)
const askNearLimit = computed(() => askCount.value > NEAR_LIMIT)
const askAtLimit = computed(() => askCount.value >= MAX_CHARS)
const askHistory = computed(() => state.translation.askHistory)

// 历史记录派生状态
const historyItems = computed(() => state.translation.history)
const historyCount = computed(() => historyItems.value.length)
const filteredHistoryItems = computed(() => {
  const modeFilter = historyFilter.value
  const q = historyQuery.value.trim().toLowerCase()
  return historyItems.value.filter((item) => {
    if (modeFilter !== 'all' && item.mode !== modeFilter) return false
    if (!q) return true
    if (
      item.title.toLowerCase().includes(q) ||
      item.sourceText.toLowerCase().includes(q) ||
      item.resultText.toLowerCase().includes(q) ||
      (item.model ?? '').toLowerCase().includes(q)
    ) {
      return true
    }
    return item.messages.some((msg) => msg.content.toLowerCase().includes(q))
  })
})
const detailHistoryItem = computed<TranslationHistoryItem | null>(() => {
  if (!detailHistoryId.value) return null
  return historyItems.value.find((item) => item.id === detailHistoryId.value) ?? null
})

watch(
  () => historyItems.value.length,
  () => {
    if (detailHistoryId.value && !historyItems.value.some((item) => item.id === detailHistoryId.value)) {
      detailHistoryId.value = null
    }
  }
)

function toggleHistoryView(): void {
  if (historyOpen.value) {
    historyOpen.value = false
    detailHistoryId.value = null
    resetClearHistoryConfirm()
    return
  }
  historyOpen.value = true
  detailHistoryId.value = null
  void loadTranslationHistory(true)
}

function resetClearHistoryConfirm(): void {
  if (clearHistoryTimer) {
    clearTimeout(clearHistoryTimer)
    clearHistoryTimer = null
  }
  confirmClearHistory.value = false
}

async function onClearAllHistory(): Promise<void> {
  if (!historyItems.value.length) return
  if (!confirmClearHistory.value) {
    confirmClearHistory.value = true
    if (clearHistoryTimer) clearTimeout(clearHistoryTimer)
    clearHistoryTimer = setTimeout(() => {
      confirmClearHistory.value = false
      clearHistoryTimer = null
    }, 3000)
    return
  }
  resetClearHistoryConfirm()
  detailHistoryId.value = null
  await clearTranslationHistory()
  pushToast('已清空翻译与快问历史', 'success')
}

async function onDeleteHistoryEntry(id: string): Promise<void> {
  if (detailHistoryId.value === id) detailHistoryId.value = null
  await deleteTranslationHistoryItem(id)
  pushToast('已删除该条记录', 'info')
}

async function focusAskWorkspace(): Promise<void> {
  await nextTick()
  if (askThreadEl.value) {
    askThreadEl.value.scrollTop = askThreadEl.value.scrollHeight
  }
  askTextareaEl.value?.focus()
}

async function focusTranslateWorkspace(): Promise<void> {
  await nextTick()
  sourceTextareaEl.value?.focus()
}

function onSelectHistoryItem(item: TranslationHistoryItem): void {
  if (item.mode === 'ask') {
    openHistoryItem(item)
    historyOpen.value = false
    detailHistoryId.value = null
    resetClearHistoryConfirm()
    void focusAskWorkspace()
    return
  }
  detailHistoryId.value = item.id
}

function onRefillTranslationFromDetail(item: TranslationHistoryItem): void {
  openHistoryItem(item)
  historyOpen.value = false
  detailHistoryId.value = null
  resetClearHistoryConfirm()
  void focusTranslateWorkspace()
}

function onAskFollowUpFromDetail(item: TranslationHistoryItem): void {
  continueAskFromTranslation(item)
  historyOpen.value = false
  detailHistoryId.value = null
  resetClearHistoryConfirm()
  void focusAskWorkspace()
}

function directionLabel(dir?: string | null): string {
  if (dir === 'en-zh') return '译中文'
  if (dir === 'zh-en') return '译英文'
  return '自动识别'
}

function askTurnCount(item: TranslationHistoryItem): number {
  const userTurns = item.messages.filter((msg) => msg.role === 'user').length
  return Math.max(1, userTurns)
}

function formatRelativeTime(ts: number): string {
  if (!ts) return ''
  const diffMs = Math.max(0, Date.now() - ts)
  const mins = Math.floor(diffMs / 60000)
  if (mins < 1) return '刚刚'
  if (mins < 60) return `${mins}分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}小时前`
  const days = Math.floor(hours / 24)
  if (days === 1) return '昨天'
  if (days < 7) return `${days}天前`
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  const now = new Date()
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function formatExactTime(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function summarizePreview(text: string): string {
  const single = text.replace(/^译文：/, '').replace(/\s+/g, ' ').trim()
  if (!single) return '暂无内容'
  return single
}

/** 读屏播报用：只报状态，不把整段输出念出来 */
const liveStatus = computed(() => {
  if (isAskMode.value) {
    if (askStatus.value === 'loading') return '正在思考回答'
    if (askStatus.value === 'error') return `提问失败：${state.translation.askError}`
    if (askStatus.value === 'done') return '回答完成'
    return ''
  }
  if (status.value === 'loading') return '正在翻译'
  if (status.value === 'error') return `翻译失败：${state.translation.error}`
  if (status.value === 'done') return '翻译完成'
  return ''
})

const latestClipText = computed(() =>
  state.clips.find(item => item.kind === 'text' && !!item.text?.trim())?.text ?? ''
)

watch(
  () => askHistory.value.length,
  async () => {
    await nextTick()
    if (askThreadEl.value) {
      askThreadEl.value.scrollTop = askThreadEl.value.scrollHeight
    }
  }
)

function onSourceInput(event: Event): void {
  const el = event.target as HTMLTextAreaElement
  const typed = el.value
  const caret = el.selectionStart ?? typed.length
  setTranslationSource(typed)
  if (typed !== state.translation.source) {
    el.value = state.translation.source
    const pos = Math.min(caret, state.translation.source.length)
    el.setSelectionRange(pos, pos)
  }
}

function onAskInput(event: Event): void {
  const el = event.target as HTMLTextAreaElement
  const typed = el.value
  const caret = el.selectionStart ?? typed.length
  setAskInput(typed)
  if (typed !== state.translation.askInput) {
    el.value = state.translation.askInput
    const pos = Math.min(caret, state.translation.askInput.length)
    el.setSelectionRange(pos, pos)
  }
}

function fillFromLatestClip(): void {
  if (!latestClipText.value) return
  if (isAskMode.value) {
    setAskInput(latestClipText.value)
    return
  }
  setTranslationSource(latestClipText.value)
  state.translation.filledFromClip = true
}

function onClear(): void {
  setTranslationSource('')
}

function onSubmit(): void {
  if (isAskMode.value) {
    if (askLoading.value) return
    const q = state.translation.askInput.trim()
    if (q) lastAskQuestion.value = q
    void submitQuickAsk()
    return
  }
  if (isLoading.value) return
  void submitTranslation()
}

function onRetryAsk(): void {
  if (askLoading.value) return
  const q = state.translation.askInput.trim() || lastAskQuestion.value
  if (q) void submitQuickAsk(q)
}

function onRetry(): void {
  onSubmit()
}

function onCopy(): void {
  void copyTranslation()
}

function onCopyAsk(text: string): void {
  void copyTranslationText(text, '回答已复制')
}

function useResultAsSource(): void {
  if (!resultText.value.trim()) return
  const text = resultText.value
  if (state.translation.direction === 'zh-en' || state.translation.direction === 'en-zh') {
    setTranslationDirection(state.translation.direction === 'zh-en' ? 'en-zh' : 'zh-en')
  }
  setTranslationSource(text)
}

function renderAskHtml(answer: string): string {
  return renderSimpleMarkdownHtml(answer)
}

function onPanelKeydown(event: KeyboardEvent): void {
  // 中文输入法候选确认期间（isComposing / keyCode 229），Enter 与 Escape 都属于输入法，不能吞掉。
  if (event.isComposing || event.keyCode === 229) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    if (historyOpen.value) {
      if (detailHistoryId.value) {
        detailHistoryId.value = null
      } else {
        historyOpen.value = false
        resetClearHistoryConfirm()
      }
      return
    }
    dismiss()
    return
  }

  if (historyOpen.value) return

  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault()
    event.stopPropagation()
    onSubmit()
  }
}
</script>

<template>
  <section class="panel translation-panel" :aria-label="historyOpen ? '翻译与快问历史' : isAskMode ? 'AI 快问面板' : '翻译面板'" @keydown="onPanelKeydown">
    <header class="head">
      <div class="head-left">
        <div class="mode-switch" role="tablist" aria-label="翻译与快问模式切换">
          <LiquidGlassLens
            v-if="useCrystalGlass && !historyOpen"
            :value="isAskMode ? 'ask' : 'translate'"
            orientation="horizontal"
            compact
            tint
            item-selector=".mode-tab"
            highlight-selector=".mode-tab.is-active"
          />
          <button
            type="button"
            role="tab"
            class="mode-tab"
            :class="{ 'is-active': !historyOpen && !isAskMode }"
            :aria-selected="!historyOpen && !isAskMode"
            @click="historyOpen = false; detailHistoryId = null; resetClearHistoryConfirm(); setTranslationMode('translate')"
          >
            <Icon name="translate" :size="13" />
            <span>翻译</span>
          </button>
          <button
            type="button"
            role="tab"
            class="mode-tab"
            :class="{ 'is-active': !historyOpen && isAskMode }"
            :aria-selected="!historyOpen && isAskMode"
            @click="historyOpen = false; detailHistoryId = null; resetClearHistoryConfirm(); setTranslationMode('ask')"
          >
            <Icon name="sparkles" :size="13" />
            <span>快问</span>
          </button>
        </div>

        <button
          type="button"
          class="history-toggle-btn"
          :class="{ 'is-active': historyOpen }"
          :aria-pressed="historyOpen"
          aria-label="翻译与快问历史记录"
          title="查看历史记录与继续追问"
          @click="toggleHistoryView"
        >
          <svg class="history-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
            <path d="M3 3v5h5" />
            <path d="M12 7v5l3 2" />
          </svg>
          <span>历史</span>
          <span v-if="historyCount > 0" class="history-count-badge">{{ historyCount > 99 ? '99+' : historyCount }}</span>
        </button>
      </div>

      <div class="head-actions">
        <button
          v-if="!standalone"
          class="popout-btn"
          type="button"
          title="独立翻译窗口"
          aria-label="独立翻译窗口"
          @click="openSeparateWindow"
        >
          <Icon name="external" :size="13" :stroke="1.75" />
          <span>独立窗</span>
        </button>
        <button class="icon-btn panel-close-btn" type="button" aria-label="关闭面板" title="关闭" @click="dismiss()">
          <Icon name="close" :size="16" />
        </button>
      </div>
    </header>

    <!-- ===================== 历史记录与详情追问视图 ===================== -->
    <GsapPresence
      :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: 6 }"
      :animate="{ opacity: 1, y: 0 }"
      :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
      :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
    >
      <div v-if="historyOpen" key="history-view" class="content history-content">
        <!-- 翻译历史详情视图 -->
        <template v-if="detailHistoryItem">
          <div class="history-detail-bar">
            <button type="button" class="ghost history-back-btn" @click="detailHistoryId = null">
              <Icon name="back" :size="13" />
              <span>返回列表</span>
            </button>
            <div class="history-detail-meta">
              <span class="history-mode-tag is-translate">翻译</span>
              <span class="history-meta-sep">{{ directionLabel(detailHistoryItem.direction) }}</span>
              <span v-if="detailHistoryItem.model" class="history-meta-sep">{{ detailHistoryItem.model }}</span>
              <span class="history-meta-sep" :title="formatExactTime(detailHistoryItem.updatedAt)">{{ formatRelativeTime(detailHistoryItem.updatedAt) }}</span>
            </div>
            <button
              type="button"
              class="icon-btn history-del-btn"
              title="删除这条历史记录"
              aria-label="删除这条历史记录"
              @click="onDeleteHistoryEntry(detailHistoryItem.id)"
            >
              <Icon name="trash" :size="13" />
            </button>
          </div>

          <div class="result history-detail-card">
            <div class="result-head">
              <span class="label">原文</span>
              <span class="head-spacer" />
              <button
                type="button"
                class="ghost"
                @click="copyTranslationText(detailHistoryItem.sourceText, '原文已复制')"
              >
                <Icon name="copy" :size="12" />复制原文
              </button>
            </div>
            <p class="result-text history-detail-text" tabindex="0">{{ detailHistoryItem.sourceText }}</p>
          </div>

          <div class="result history-detail-card">
            <div class="result-head">
              <span class="label">译文</span>
              <span class="head-spacer" />
              <button
                type="button"
                class="ghost copy"
                @click="copyTranslationText(detailHistoryItem.resultText, '译文已复制')"
              >
                <Icon name="copy" :size="12" />复制译文
              </button>
            </div>
            <p class="result-text history-detail-text" tabindex="0">{{ detailHistoryItem.resultText }}</p>
          </div>

          <div class="history-detail-actions">
            <button
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              type="button"
              class="ghost"
              title="把原文与方向回填到翻译框重新翻译"
              @click="onRefillTranslationFromDetail(detailHistoryItem)"
            >
              <Icon name="translate" :size="13" />
              <span>回填原文重译</span>
            </button>
            <button
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              type="button"
              class="primary history-ask-cta"
              title="把原文和译文带入快问作为首轮上下文继续追问"
              @click="onAskFollowUpFromDetail(detailHistoryItem)"
            >
              <Icon name="sparkles" :size="13" />
              <span>转快问追问</span>
            </button>
          </div>
        </template>

        <!-- 历史列表视图 -->
        <template v-else>
          <div class="top-bar history-top-bar">
            <div class="chips history-filter-chips" role="tablist" aria-label="筛选历史类型">
              <button
                type="button"
                role="tab"
                class="chip"
                :class="{ 'is-on': historyFilter === 'all' }"
                :aria-selected="historyFilter === 'all'"
                @click="historyFilter = 'all'"
              >全部</button>
              <button
                type="button"
                role="tab"
                class="chip"
                :class="{ 'is-on': historyFilter === 'translate' }"
                :aria-selected="historyFilter === 'translate'"
                @click="historyFilter = 'translate'"
              >翻译</button>
              <button
                type="button"
                role="tab"
                class="chip"
                :class="{ 'is-on': historyFilter === 'ask' }"
                :aria-selected="historyFilter === 'ask'"
                @click="historyFilter = 'ask'"
              >快问</button>
            </div>

            <button
              v-if="historyItems.length > 0"
              type="button"
              class="link-btn history-clear-btn"
              :class="{ 'is-confirm': confirmClearHistory }"
              :title="confirmClearHistory ? '再次点击确认清空全部历史记录' : '清空全部历史记录'"
              @click="onClearAllHistory"
            >
              {{ confirmClearHistory ? '确认清空?' : '清空历史' }}
            </button>
          </div>

          <div class="search history-search">
            <Icon name="search" :size="13" />
            <input
              v-model="historyQuery"
              type="search"
              placeholder="搜索原文、译文或快问内容…"
              aria-label="搜索翻译与快问历史"
              spellcheck="false"
            />
            <button
              v-if="historyQuery"
              type="button"
              class="history-search-clear"
              aria-label="清空搜索关键词"
              @click="historyQuery = ''"
            >
              <Icon name="close" :size="12" />
            </button>
          </div>

          <div v-if="filteredHistoryItems.length === 0" class="history-empty">
            <span class="history-empty-title">{{ historyItems.length === 0 ? '暂无翻译或快问历史' : '没有匹配的记录' }}</span>
            <span class="history-empty-desc">
              {{ historyItems.length === 0 ? '完成一次翻译或 AI 快问后会自动保存到这里，支持查看详情与继续追问。' : '换个关键词或切换筛选类型试试。' }}
            </span>
          </div>

          <div v-else class="history-list scroll-y">
            <article
              v-for="item in filteredHistoryItems"
              :key="item.id"
              class="row history-item"
              role="button"
              tabindex="0"
              :aria-label="`${item.mode === 'ask' ? '快问记录' : '翻译记录'}：${item.title}`"
              @click="onSelectHistoryItem(item)"
              @keydown.enter.prevent="onSelectHistoryItem(item)"
              @keydown.space.prevent="onSelectHistoryItem(item)"
            >
              <div class="history-item-head">
                <span class="history-mode-tag" :class="item.mode === 'ask' ? 'is-ask' : 'is-translate'">
                  {{ item.mode === 'ask' ? `快问 · ${askTurnCount(item)}轮` : '翻译' }}
                </span>
                <strong class="history-item-title">{{ item.title }}</strong>
                <span class="history-item-time" :title="formatExactTime(item.updatedAt)">{{ formatRelativeTime(item.updatedAt) }}</span>
                <button
                  type="button"
                  class="icon-btn history-item-del"
                  title="删除该条记录"
                  aria-label="删除该条记录"
                  @click.stop="onDeleteHistoryEntry(item.id)"
                >
                  <Icon name="trash" :size="12" />
                </button>
              </div>
              <p class="history-item-preview">{{ summarizePreview(item.resultText) }}</p>
            </article>
          </div>
        </template>
      </div>

      <!-- ===================== 模式一：智能多语翻译 ===================== -->
      <div v-else-if="!isAskMode" key="translate-view" class="content translate-content" :class="{ 'has-result': status !== 'idle' }">
      <div class="top-bar">
        <div class="languages target-pills" role="radiogroup" aria-label="目标语言">
          <button
            v-for="opt in TARGET_OVERRIDES"
            :key="opt.value"
            type="button"
            role="radio"
            class="target-pill"
            :class="{ 'is-active': state.translation.direction === opt.value }"
            :aria-checked="state.translation.direction === opt.value"
            :title="opt.title"
            @click="setTranslationDirection(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>

        <div class="source-head-actions">
          <button
            v-if="latestClipText"
            class="link-btn"
            type="button"
            title="将最近一条文本剪贴板填入原文框（仍需手动提交）"
            @click="fillFromLatestClip"
          >填入剪贴板</button>
          <button v-if="hasSource" class="link-btn" type="button" @click="onClear">清空</button>
        </div>
      </div>

      <!-- 原文输入 -->
      <div class="source">
        <span class="tr-label">原文</span>
        <div class="field">
          <textarea
            ref="sourceTextareaEl"
            class="textarea"
            :value="state.translation.source"
            rows="3"
            placeholder="输入任意语言原文，自动译为中文（中文自动译为英文）"
            aria-label="要翻译的原文"
            spellcheck="false"
            @input="onSourceInput"
          />
          <span v-if="atLimit" class="limit-note">已到 {{ MAX_CHARS }} 字上限</span>
          <span v-else-if="state.translation.filledFromClip" class="clip-note">来自剪贴板 · {{ targetHint }}</span>
          <span v-else class="clip-note">{{ targetHint }}</span>
          <span class="counter" :class="{ 'is-near': nearLimit }">{{ count }} / {{ MAX_CHARS }}</span>
        </div>
      </div>

      <!-- 提交 -->
      <div class="actions">
        <LiquidGlassActionButton
          v-if="useCrystalGlass"
          :status="translateActionStatus"
          label="翻译"
          pending-label="翻译中…"
          success-label="已译好"
          compact
          inside-island
          :disabled="isLoading"
          @click="onSubmit"
        />
        <button
          v-else
          v-gsap-press="isLoading || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
          class="primary"
          type="button"
          :disabled="isLoading"
          @click="onSubmit"
        >
          <span v-if="isLoading" class="pulse" aria-hidden="true">
            <i
              v-for="idx in 3"
              :key="idx"
              v-gsap-pulse="state.ui.islandReducedMotion ? null : { opacity: [0.3, 1], scale: [0.9, 1.15], duration: 1.05, delay: (idx - 1) * 0.14 }"
              class="pulse-dot"
            />
          </span>
          {{ isLoading ? '翻译中…' : '翻译' }}
        </button>
        <span class="hint">Ctrl / ⌘ + Enter 提交</span>
      </div>

      <GsapPresence
        :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: 6 }"
        :animate="{ opacity: 1, y: 0 }"
        :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: 4 }"
        :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
      >
        <div
          v-if="status !== 'idle'"
          key="translation-result"
          class="result"
        >
          <div class="result-head">
            <span class="label">译文</span>
            <span
              v-if="status === 'done' && !isDesktop"
              class="badge"
              title="译文由 MockHost 生成，只用于检查排版与状态，不是真实翻译"
            >
              样稿模拟结果
            </span>
            <span class="head-spacer" />
            <button
              v-if="status === 'done' && resultText.trim()"
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              class="ghost"
              type="button"
              title="将当前译文回填到原文框，方便回译校验"
              @click="useResultAsSource"
            >
              回填原文
            </button>
            <button
              v-if="status === 'done'"
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              class="ghost copy"
              type="button"
              @click="onCopy"
            >
              <Icon name="copy" :size="13" />复制译文
            </button>
          </div>

          <div class="result-body">
            <p v-if="status === 'loading'" class="placeholder">正在翻译，请稍候…</p>
            <div v-else-if="status === 'error'" class="error">
              <p class="error-text">{{ state.translation.error }}</p>
              <button class="ghost" type="button" @click="onRetry">重试</button>
            </div>
            <p v-else class="result-text model-response" tabindex="0" aria-label="译文内容">{{ resultText }}</p>
          </div>

          <footer v-if="status === 'done'" class="result-foot">
            <span class="meta" :title="resultMeta">{{ resultMeta }}</span>
          </footer>
        </div>
      </GsapPresence>
    </div>

    <!-- ===================== 模式二：通用 AI 快问 ===================== -->
    <div v-else key="ask-view" class="content ask-content">
      <div v-if="askHistory.length || latestClipText" class="top-bar">
        <span class="label">{{ askHistory.length ? `已连续对话 ${askHistory.length} 轮` : '通用快问' }}</span>
        <div class="source-head-actions">
          <button
            v-if="latestClipText"
            class="link-btn"
            type="button"
            title="将最新剪贴板文本填入提问框"
            @click="fillFromLatestClip"
          >贴入剪贴板</button>
          <button
            v-if="askHistory.length || state.translation.askInput"
            class="link-btn"
            type="button"
            @click="clearAskConversation"
          >清空对话</button>
        </div>
      </div>

      <!-- 对话记录与 Markdown 渲染结果 -->
      <div v-if="askHistory.length || askStatus === 'loading' || askStatus === 'error'" ref="askThreadEl" class="ask-thread scroll-y">
        <article v-for="turn in askHistory" :key="turn.id" class="result ask-turn">
          <div class="ask-question">
            <span class="ask-q-tag">问</span>
            <p class="ask-q-text">{{ turn.question }}</p>
          </div>
          <div class="result-head">
            <span class="label">答</span>
            <span v-if="turn.simulated" class="badge">样稿模拟</span>
            <span class="head-spacer" />
            <button
              v-gsap-press="state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
              class="ghost copy"
              type="button"
              @click="onCopyAsk(turn.answer)"
            >
              <Icon name="copy" :size="12" />复制
            </button>
          </div>
          <div class="ask-markdown model-response" v-html="renderAskHtml(turn.answer)" />
          <footer class="result-foot">
            <span class="meta">{{ turn.provider }} · {{ turn.model }} · 耗时 {{ (turn.elapsedMs / 1000).toFixed(1) }}s</span>
          </footer>
        </article>

        <div v-if="askStatus === 'loading'" class="result ask-turn">
          <p class="placeholder">正在思考回答，请稍候…</p>
        </div>
        <div v-else-if="askStatus === 'error'" class="result ask-turn">
          <div class="error">
            <p class="error-text">{{ state.translation.askError }}</p>
            <button class="ghost" type="button" @click="onRetryAsk">重试</button>
          </div>
        </div>
      </div>

      <!-- 快问输入框 -->
      <div class="source">
        <div class="field">
          <textarea
            ref="askTextareaEl"
            class="textarea"
            :value="state.translation.askInput"
            rows="3"
            :placeholder="askHistory.length ? '继续追问…' : '问点什么（代码、概念、写作、日常问题均可）'"
            aria-label="输入快问问题"
            spellcheck="false"
            @input="onAskInput"
          />
          <span v-if="askAtLimit" class="limit-note">已到 {{ MAX_CHARS }} 字上限</span>
          <span class="counter" :class="{ 'is-near': askNearLimit }">{{ askCount }} / {{ MAX_CHARS }}</span>
        </div>
      </div>

      <!-- 发送 / 追问 -->
      <div class="actions">
        <LiquidGlassActionButton
          v-if="useCrystalGlass"
          :status="askActionStatus"
          :label="askHistory.length ? '追问' : '提问'"
          pending-label="思考中…"
          success-label="已回复"
          compact
          inside-island
          :disabled="askLoading"
          @click="onSubmit"
        />
        <button
          v-else
          v-gsap-press="askLoading || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
          class="primary"
          type="button"
          :disabled="askLoading"
          @click="onSubmit"
        >
          <span v-if="askLoading" class="pulse" aria-hidden="true">
            <i
              v-for="idx in 3"
              :key="idx"
              v-gsap-pulse="state.ui.islandReducedMotion ? null : { opacity: [0.3, 1], scale: [0.9, 1.15], duration: 1.05, delay: (idx - 1) * 0.14 }"
              class="pulse-dot"
            />
          </span>
          {{ askLoading ? '思考中…' : askHistory.length ? '追问' : '提问' }}
        </button>
        <span class="hint">Ctrl / ⌘ + Enter 发送</span>
      </div>
    </div>
    </GsapPresence>

    <p class="sr-only" aria-live="polite">{{ liveStatus }}</p>
  </section>
</template>

<style scoped>
.panel {
  display: flex;
  flex-direction: column;
  width: 448px;
  max-height: 520px;
  overflow: hidden;
  color: var(--text);
  font-size: var(--text-base);
  background: var(--pop-bg);
  border: 1px solid var(--pop-border);
  border-radius: var(--r-pop);
  box-shadow: var(--pop-shadow);
}

/* 标题栏与「翻译 ｜ 快问」分段切换 */
.head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  height: 44px;
  padding: 0 var(--space-2) 0 var(--space-3);
  border-bottom: 1px solid var(--line);
}

.head-left {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.history-toggle-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 8px;
  border-radius: var(--r-chip);
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.history-toggle-btn:hover:not(.is-active) {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.history-toggle-btn.is-active {
  background: var(--accent-weak);
  border-color: transparent;
  color: var(--accent-ink, var(--accent));
}

.history-toggle-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.history-icon {
  flex: none;
}

.history-count-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--surface-3, var(--hover));
  color: var(--text-2);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}

.history-toggle-btn.is-active .history-count-badge {
  background: var(--accent);
  color: var(--accent-text);
}

.mode-switch {
  position: relative;
  isolation: isolate;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r-card);
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
}

.mode-tab {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 12px;
  border: 0;
  border-radius: var(--r-chip);
  background: transparent;
  color: var(--text-2);
  font-size: var(--text-sm);
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.mode-tab:hover:not(.is-active) {
  background: var(--hover);
  color: var(--text);
}

.mode-tab.is-active { background: var(--accent-weak); color: var(--accent-ink, var(--accent)); font-weight: 600; border-color: transparent; box-shadow: none; }

.mode-tab:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.popout-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r-chip);
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--text-xs);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.popout-btn:hover {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.popout-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.icon-btn {
  flex: none;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: var(--r-chip);
  color: var(--text-2);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.icon-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.icon-btn:active {
  background: var(--active);
}

.icon-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

/* 内容区：高度受限时只在这里滚动 */
.content {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-height: 0;
  padding: var(--space-3) var(--space-4);
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

.content::-webkit-scrollbar {
  width: 6px;
}

.content::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: 4px;
}

.content::-webkit-scrollbar-track {
  background: transparent;
}

.top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

/* 极简目标语言快速覆盖分段 */
.languages {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border: 1px solid transparent;
  border-radius: var(--r-card);
  background: var(--surface-2);
}

.target-pill {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--r-chip);
  background: transparent;
  color: var(--text-2);
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.target-pill:hover:not(.is-active) {
  background: var(--hover);
  color: var(--text);
}

.target-pill.is-active { background: var(--accent-weak); color: var(--accent-ink, var(--accent)); font-weight: 600; border-color: transparent; box-shadow: none; }

.target-pill:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}

/* 原文 */
.source {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.source-head-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.label {
  font-size: var(--text-xs);
  color: var(--text-3);
  letter-spacing: 0.2px;
}

.link-btn {
  height: 20px;
  padding: 0 4px;
  border-radius: 6px;
  color: var(--text-3);
  font-size: var(--text-xs);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.link-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.link-btn:active {
  background: var(--active);
}

.link-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.field {
  position: relative;
}

.textarea {
  display: block;
  width: 100%;
  height: 76px;
  padding: 8px 8px 24px;
  color: var(--text);
  font: inherit;
  line-height: 1.55;
  background: var(--well-bg);
  border: 1px solid var(--line);
  border-radius: var(--r-card);
  resize: none;
  box-shadow: var(--well-shadow);
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
  transition: border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}

.textarea::placeholder {
  color: var(--text-3);
}

.textarea:hover {
  border-color: var(--line-strong);
}

.textarea:focus-visible {
  box-shadow: 0 0 0 2px var(--accent-weak), var(--well-shadow);
  border-color: var(--accent);
  outline-offset: -1px;
}

.textarea::-webkit-scrollbar {
  width: 6px;
}

.textarea::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: 4px;
}

.counter {
  position: absolute;
  right: 10px;
  bottom: 5px;
  color: var(--text-3);
  font-size: var(--text-xs);
  font-variant-numeric: tabular-nums;
  pointer-events: none;
  transition: color var(--dur-fast) var(--ease);
}

.counter.is-near {
  color: var(--danger);
}

.limit-note,
.clip-note {
  position: absolute;
  left: 10px;
  bottom: 5px;
  font-size: var(--text-xs);
  pointer-events: none;
}

.limit-note {
  color: var(--danger);
}

.clip-note {
  color: var(--text-3);
}

/* 提交 */
.actions {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}

.primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 96px;
  height: 32px;
  padding: 0 16px;
  color: var(--accent-text);
  font-size: var(--text-sm);
  font-weight: 600;
  background: var(--accent);
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease), transform var(--dur-fast) var(--ease);
}

.primary:hover:not(:disabled) {
  background: var(--accent-hover);
}

.primary:active:not(:disabled) {
  background: var(--accent-hover);
  transform: translateY(1px);
}

.primary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.primary:disabled {
  color: var(--text-3);
  background: var(--hover);
  border: 1px solid transparent;
  cursor: not-allowed;
}

.hint {
  color: var(--text-3);
  font-size: var(--text-xs);
}

.pulse {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.pulse-dot {
  display: block;
  width: 3px;
  height: 3px;
  background: currentColor;
  border-radius: 50%;
}

/* 结果与快问对话卡片 */
.result {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
  padding: 8px 8px;
  background: var(--surface-2);
  border: 1px solid transparent;
  border-radius: var(--r-card);
}

.ask-thread {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  gap: 8px;
  max-height: 224px;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 4px;
}

.ask-content > .source,
.ask-content > .actions,
.ask-content > .top-bar {
  flex: none;
}

.ask-question {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  padding-bottom: 4px;
  border-bottom: 1px solid var(--line);
}

.ask-q-tag {
  flex: none;
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 6px;
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-size: 11px;
  font-weight: 600;
}

.ask-q-text {
  margin: 0;
  color: var(--text-2);
  font-size: var(--text-sm);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ask-markdown {
  color: var(--text);
  font-size: var(--text-base);
  line-height: 1.62;
  overflow-wrap: anywhere;
  user-select: text;
}

.ask-markdown :deep(p) {
  margin: 0 0 0.5em;
}
.ask-markdown :deep(p:last-child) {
  margin-bottom: 0;
}
.ask-markdown :deep(ul),
.ask-markdown :deep(ol) {
  margin: 0.3em 0 0.5em;
  padding-left: 1.35em;
}
.ask-markdown :deep(li) {
  margin-bottom: 0.2em;
}
.ask-markdown :deep(h1),
.ask-markdown :deep(h2),
.ask-markdown :deep(h3),
.ask-markdown :deep(h4) {
  margin: 0.6em 0 0.3em;
  font-size: 13px;
  font-weight: 600;
}
.ask-markdown :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--well-bg);
  font-family: var(--font-mono);
  font-size: 12px;
}
.ask-markdown :deep(pre) {
  margin: 0.45em 0;
  padding: 8px 8px;
  border-radius: var(--r-chip);
  border: 1px solid var(--line);
  background: var(--well-bg);
  overflow-x: auto;
}
.ask-markdown :deep(pre code) {
  padding: 0;
  background: transparent;
}
.ask-markdown :deep(blockquote) {
  margin: 0.45em 0;
  padding: 4px 8px;
  border-left: 3px solid var(--accent);
  background: var(--well-bg);
  color: var(--text-2);
}

.result-head {
  display: flex;
  align-items: center;
  gap: var(--space-2);
}
.result-head .label { flex: none; color: var(--text); font-weight: 600; }
.head-spacer { flex: 1; }
.result-foot {
  display: flex;
  align-items: center;
  padding-top: 4px;
  border-top: 1px solid var(--line);
}

.badge {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 8px;
  color: var(--accent);
  font-size: var(--text-xs);
  font-weight: 600;
  white-space: nowrap;
  background: var(--accent-weak);
  border: 1px solid transparent;
  border-radius: 8px;
}

.placeholder {
  display: flex;
  align-items: center;
  min-height: 22px;
  margin: 0;
  color: var(--text-3);
  font-size: var(--text-sm);
}

.result-text {
  max-height: 7.2em;
  margin: 0;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  color: var(--text);
  font-size: var(--text-base);
  line-height: 1.6;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

.result-text::-webkit-scrollbar {
  width: 6px;
}

.result-text::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: 4px;
}

.error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  justify-content: center;
  gap: 8px;
  min-height: 28px;
}

.error-text {
  margin: 0;
  color: var(--danger);
  font-size: var(--text-sm);
  line-height: 1.6;
}

.meta {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--text-3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ghost {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  color: var(--text-2);
  font-size: var(--text-xs);
  white-space: nowrap;
  background: var(--tile-surface);
  box-shadow: var(--tile-shadow);
  border: 1px solid transparent;
  border-radius: var(--r-chip);
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}

.ghost:hover {
  color: var(--text);
  background: var(--hover);
  border-color: var(--line-strong);
  box-shadow: var(--tile-hover-shadow);
}

.ghost:active {
  background: var(--active);
}

.ghost:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

.ghost.copy {
  flex: none;
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
  background: var(--accent-weak);
  border-color: var(--line-strong);
}

.ghost.copy:hover {
  color: var(--accent-text);
  background: var(--accent);
  border-color: var(--accent);
}

/* 历史列表与详情视图样式（全套 8 主题令牌自适配） */
.history-content {
  gap: 8px;
}

.history-top-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.history-filter-chips {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.chips .chip {
  height: 24px;
  padding: 0 9px;
  border-radius: var(--r-chip);
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text-2);
  font-size: var(--text-xs);
  font-weight: 600;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.chips .chip:hover:not(.is-on) {
  background: var(--hover);
  border-color: var(--line);
  color: var(--text);
}

.chips .chip.is-on {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
}

.history-clear-btn.is-confirm {
  color: var(--danger);
  background: var(--danger-weak);
  padding: 0 6px;
  font-weight: 600;
}

.history-search {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 32px;
  padding: 0 10px;
  border-radius: var(--r-tile);
  border: 1px solid var(--line);
  background: var(--well-bg);
  box-shadow: var(--well-shadow);
  color: var(--text-3);
}

.history-search:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-weak);
  color: var(--text);
}

.history-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: var(--text-sm);
  outline: none;
}

.history-search input::placeholder {
  color: var(--text-3);
}

.history-search-clear {
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 999px;
  color: var(--text-3);
  cursor: pointer;
}

.history-search-clear:hover {
  background: var(--hover);
  color: var(--text);
}

.history-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 292px;
  overflow-y: auto;
  overflow-x: hidden;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

.history-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  border-radius: var(--r-tile);
  border: 1px solid var(--line);
  background: var(--surface-2);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease);
}

.history-item:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.history-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}

.history-item-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.history-mode-tag {
  flex: none;
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--r-chip);
  font-size: 11px;
  font-weight: 600;
  line-height: 1;
}

.history-mode-tag.is-translate {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
}

.history-mode-tag.is-ask {
  background: var(--success-weak, var(--accent-weak));
  color: var(--success, var(--accent));
}

.history-item-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--text);
}

.history-item-time {
  flex: none;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.history-item-del {
  flex: none;
  width: 22px;
  height: 22px;
  opacity: 0.72;
}

.history-item:hover .history-item-del {
  opacity: 1;
}

.history-item-del:hover {
  color: var(--danger);
  background: var(--danger-weak);
}

.history-item-preview {
  margin: 0;
  color: var(--text-2);
  font-size: var(--text-xs);
  line-height: 1.45;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.history-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 28px 16px;
  border-radius: var(--r-card);
  background: var(--surface-2);
  text-align: center;
}

.history-empty-title {
  font-size: var(--text-sm);
  font-weight: 600;
  color: var(--text);
}

.history-empty-desc {
  max-width: 280px;
  font-size: var(--text-xs);
  line-height: 1.5;
  color: var(--text-3);
}

.history-detail-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.history-back-btn {
  flex: none;
}

.history-detail-meta {
  flex: 1;
  min-width: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  font-size: 11px;
  color: var(--text-3);
}

.history-meta-sep {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.history-del-btn:hover {
  color: var(--danger);
  background: var(--danger-weak);
}

.history-detail-card {
  gap: 6px;
}

.history-detail-text {
  max-height: 108px;
}

.history-detail-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}

.history-ask-cta {
  height: 28px;
  min-width: auto;
  padding: 0 12px;
  font-size: var(--text-xs);
  gap: 5px;
}
</style>
