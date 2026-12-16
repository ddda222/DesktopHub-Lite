<script setup lang="ts">
/**
 * 灵动岛正下方滑出的同主题细长通知气泡。
 *
 * 生命周期：
 * - 挂载后先监听 `notification-toast`，再调用 `take_pending_toast()` 兜底防竞态；
 * - 收到通知 → 渲染内容 → 测真实逻辑宽高 → `set_notice_size` → `show_notice_bubble`；
 * - 4 秒后平滑淡出并 `hide_notice_bubble`；鼠标悬停暂停，移出 1.5 秒后收起；
 * - 连续新通知直接平滑更新内容并重置计时；点击整卡 → 唤起应用并双端清除；点击 × → 单条清除。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  hideNoticeBubble,
  setNoticeSize,
  showNoticeBubble,
  takePendingToast
} from '@/lib/desktop/desktop'
import type { NotificationItem } from '@/lib/desktop/desktop'
import {
  NOTICE_AUTO_HIDE_MS,
  NOTICE_HOVER_HIDE_MS,
  NOTICE_LEAVE_MS,
  clampNoticeSize,
  resolveNoticeView
} from './trayFormat'
import {
  dismissNotifyItem,
  ensureSystemBayReady,
  openNotifyItem,
  systemBay
} from './systemBayStore'

const rootEl = ref<HTMLElement | null>(null)
const current = ref<NotificationItem | null>(null)
const leaving = ref(false)
const hovered = ref(false)

let hideTimer: ReturnType<typeof setTimeout> | null = null
let leaveTimer: ReturnType<typeof setTimeout> | null = null
let activeId: number | null = null
let lastAccepted = { id: -1, at: 0 }
/** 单调呈现序号：任何关闭/新呈现都会自增，await 期间序号过期即放弃，防止把已关闭的空白窗重新弹出。 */
let presentSeq = 0
let resizeObserver: ResizeObserver | null = null
let resizeRaf = 0

const view = computed(() => (current.value ? resolveNoticeView(current.value) : null))

function clearTimers(): void {
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
  if (leaveTimer !== null) {
    clearTimeout(leaveTimer)
    leaveTimer = null
  }
}

function scheduleHide(delay: number): void {
  if (hideTimer !== null) clearTimeout(hideTimer)
  hideTimer = setTimeout(() => {
    hideTimer = null
    beginLeave()
  }, delay)
}

/** 平滑淡出后再隐藏原生窗口。 */
function beginLeave(): void {
  if (!current.value || leaving.value) return
  leaving.value = true
  presentSeq += 1
  if (leaveTimer !== null) clearTimeout(leaveTimer)
  leaveTimer = setTimeout(() => {
    leaveTimer = null
    void hideNoticeBubble().catch(() => {})
    current.value = null
    leaving.value = false
    activeId = null
  }, NOTICE_LEAVE_MS)
}

/** 立即隐藏（点击气泡 / 点击 ×）。 */
function hideNow(): void {
  presentSeq += 1
  clearTimers()
  void hideNoticeBubble().catch(() => {})
  current.value = null
  leaving.value = false
  activeId = null
}

async function reportSize(): Promise<void> {
  await nextTick()
  const el = rootEl.value
  if (!el) return
  // 使用布局尺寸（不受首帧入场 scale(0.985) 变换影响），避免首帧量宽少约 5px
  const hasOffset = el.offsetWidth > 0 && el.offsetHeight > 0
  const rect = hasOffset ? null : el.getBoundingClientRect()
  const width = hasOffset ? el.offsetWidth : (rect?.width ?? 0)
  const height = hasOffset ? el.offsetHeight : (rect?.height ?? 0)
  const size = clampNoticeSize(width, height)
  await setNoticeSize(size.width, size.height).catch(() => {})
}

async function present(item: NotificationItem): Promise<void> {
  if (!item) return
  if (systemBay.showSystemBay === false) return
  const now = Date.now()
  // 事件与 take_pending_toast 可能命中同一条通知：短时间内按 id 去重，但刷新计时。
  if (item.id === lastAccepted.id && now - lastAccepted.at < 600 && item.id === activeId) {
    lastAccepted.at = now
    if (!hovered.value) scheduleHide(NOTICE_AUTO_HIDE_MS)
    return
  }
  lastAccepted = { id: item.id, at: now }
  if (leaveTimer !== null) {
    clearTimeout(leaveTimer)
    leaveTimer = null
  }
  leaving.value = false
  current.value = item
  activeId = item.id
  const seq = ++presentSeq
  await reportSize()
  if (seq !== presentSeq) return
  await showNoticeBubble().catch(() => {})
  if (seq !== presentSeq) return
  clearTimers()
  if (!hovered.value) scheduleHide(NOTICE_AUTO_HIDE_MS)
}

function onToastEvent(): void {
  const item = systemBay.lastToast
  if (!item) return
  void present(item)
}

watch(() => systemBay.toastSeq, onToastEvent)

// 关闭系统舱总开关时立刻收起正在显示的气泡，并不再呈现后续通知。
watch(
  () => systemBay.showSystemBay,
  (enabled) => {
    if (enabled === false && current.value) hideNow()
  }
)

// 内容偶发重排（字体回退、长标题换行）时重新量高上报，避免气泡窗口裁切。
watch(rootEl, (el) => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (!el || typeof ResizeObserver === 'undefined') return
  resizeObserver = new ResizeObserver(() => {
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0
      if (current.value && !leaving.value) void reportSize()
    })
  })
  resizeObserver.observe(el)
})

function onCardClick(): void {
  const id = current.value?.id
  if (id === undefined) return
  hideNow()
  void openNotifyItem(id)
}

function onCloseClick(event: MouseEvent): void {
  event.stopPropagation()
  const id = current.value?.id
  hideNow()
  if (id !== undefined) void dismissNotifyItem(id)
}

function onEnter(): void {
  hovered.value = true
  if (hideTimer !== null) {
    clearTimeout(hideTimer)
    hideTimer = null
  }
}

function onLeave(): void {
  hovered.value = false
  if (current.value && !leaving.value) scheduleHide(NOTICE_HOVER_HIDE_MS)
}

onMounted(async () => {
  // 严格先等所有事件监听注册完成，再兜底取待弹通知，避免两者之间到达的通知漏弹。
  await ensureSystemBayReady()
  const pending = await takePendingToast().catch(() => null)
  if (pending) void present(pending)
})

onBeforeUnmount(() => {
  presentSeq += 1
  clearTimers()
  resizeObserver?.disconnect()
  resizeObserver = null
  if (resizeRaf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(resizeRaf)
  resizeRaf = 0
})
</script>

<template>
  <div
    v-if="view && current"
    ref="rootEl"
    class="sb-notice-root"
    :class="{ 'is-leaving': leaving }"
    role="status"
    aria-live="polite"
  >
    <div class="sb-notice-card" @click="onCardClick" @mouseenter="onEnter" @mouseleave="onLeave">
      <span class="sb-notice-accent" aria-hidden="true"></span>
      <div class="sb-notice-body">
        <div class="sb-notice-meta">
          <span class="sb-notice-app">{{ view.appName }}</span>
          <span class="sb-notice-title">{{ view.title }}</span>
        </div>
        <div v-if="view.body" class="sb-notice-text">{{ view.body }}</div>
      </div>
      <button class="sb-notice-close" type="button" aria-label="关闭通知" @click="onCloseClick">×</button>
    </div>
  </div>
</template>

<style scoped>
.sb-notice-root {
  display: inline-block;
  width: 360px;
  padding: 2px 6px 10px;
  box-sizing: border-box;
  animation: sbNoticeIn 220ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1)) both;
}

.sb-notice-root.is-leaving {
  animation: sbNoticeOut 200ms ease both;
}

.sb-notice-card {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 10px 10px 12px;
  border-radius: var(--r-card, 14px);
  background: var(--pop-bg, var(--surface, #161b22));
  border: 1px solid var(--pop-border, var(--island-rim, rgba(255, 255, 255, 0.12)));
  box-shadow: var(--pop-shadow, 0 10px 28px rgba(0, 0, 0, 0.28));
  color: var(--text, #eef2f7);
  cursor: pointer;
  position: relative;
  overflow: hidden;
  transition: background 160ms ease, border-color 160ms ease;
}

.sb-notice-card:hover {
  background: var(--hover, rgba(255, 255, 255, 0.06));
  border-color: var(--line-strong, rgba(255, 255, 255, 0.2));
}

.sb-notice-accent {
  flex: none;
  width: 3px;
  align-self: stretch;
  border-radius: 2px;
  background: var(--sb-notice-accent, var(--sb-badge, var(--accent, #4c8dff)));
}

.sb-notice-body {
  flex: 1;
  min-width: 0;
}

.sb-notice-meta {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.sb-notice-app {
  flex: none;
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--text-2, #9aa7b8);
}

.sb-notice-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text, #eef2f7);
}

.sb-notice-text {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--text-2, #9aa7b8);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.sb-notice-close {
  flex: none;
  width: 20px;
  height: 20px;
  margin: -2px -2px 0 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  border-radius: 6px;
  color: var(--text-2, #9aa7b8);
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.sb-notice-close:hover {
  background: var(--hover, rgba(255, 255, 255, 0.08));
  color: var(--text, #eef2f7);
}

@keyframes sbNoticeIn {
  from {
    opacity: 0;
    transform: translateY(-8px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes sbNoticeOut {
  from {
    opacity: 1;
    transform: none;
  }
  to {
    opacity: 0;
    transform: translateY(-6px) scale(0.985);
  }
}
</style>
