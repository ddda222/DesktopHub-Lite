<script setup lang="ts">
/**
 * 系统舱托盘抽屉（PopWindow 的 `tray` 面板，点击系统舱时间 / 铃铛后自正下方展开）。
 *
 * 布局：大号时间 + 日期 + 中/英两态切换 → 5 列托盘网格（真实图标 / 首字兜底 / 系统矢量图标）
 * → 可展开的隐藏溢出区 → 通知区（授权行 / 勿扰一行提示 / 通知卡片列表）。
 * 红线：不在图标上叠加 ::after 浮层 Tooltip，悬停或聚焦时仅在「托盘」右侧固定标题行显示完整名称。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { closePanel, state } from '@/store'
import type { TrayItem } from '@/lib/desktop/desktop'
import {
  accessButtonLabel,
  formatRelativeTime,
  formatTrayGlyph,
  hiddenEmptyHint,
  resolveTrayCaption,
  sanitizePreview,
  shouldRequestAccess,
  shouldShowDndHint,
  systemGlyphName
} from './trayFormat'
import {
  clearAllNotifyItems,
  dismissNotifyItem,
  ensureSystemBayReady,
  invokeTray,
  openNotifyItem,
  openNotifySettings,
  openTrayContextMenu,
  refreshDnd,
  refreshHiddenTray,
  refreshNotificationList,
  refreshTray,
  requestNotifyAccess,
  setImeLanguage,
  systemBay,
  toggleHiddenTray
} from './systemBayStore'

const rootEl = ref<HTMLElement | null>(null)
const hoveredId = ref<string | null>(null)
const focusedId = ref<string | null>(null)
const nowMs = ref(Date.now())
let nowTimer: ReturnType<typeof setInterval> | null = null

const snapshot = computed(() => systemBay.notifications)
const visibleTray = computed(() => systemBay.trayItems)
const hiddenTray = computed(() => (systemBay.hiddenOpen ? systemBay.hiddenItems : []))
const notifItems = computed(() => snapshot.value.items)
const notifCount = computed(() => notifItems.value.length)

const hoveredName = computed(() => systemBay.trayItems.find((item) => item.id === hoveredId.value)?.name
  ?? systemBay.hiddenItems.find((item) => item.id === hoveredId.value)?.name
  ?? '')
const focusedName = computed(() => systemBay.trayItems.find((item) => item.id === focusedId.value)?.name
  ?? systemBay.hiddenItems.find((item) => item.id === focusedId.value)?.name
  ?? '')
const caption = computed(() => resolveTrayCaption(focusedName.value, hoveredName.value))

const dndHint = computed(() => shouldShowDndHint(snapshot.value))
const needAccess = computed(() => shouldRequestAccess(snapshot.value))
const accessLabel = computed(() => accessButtonLabel(snapshot.value.access) || '允许读取系统通知')

const hiddenHint = computed(() => {
  if (systemBay.hiddenLoading && !systemBay.hiddenLoaded) return '读取中…'
  if (hiddenEmptyHint(systemBay.hiddenAutoHideTaskbar, systemBay.hiddenLoaded, systemBay.hiddenItems.length)) {
    return '任务栏已自动隐藏 · 无法读取隐藏图标'
  }
  if (systemBay.hiddenLoaded && systemBay.hiddenItems.length === 0) return '暂无隐藏图标'
  return ''
})

function onTileEnter(id: string): void {
  hoveredId.value = id
}

function onTileLeave(id: string): void {
  if (hoveredId.value === id) hoveredId.value = null
}

function onTileFocus(id: string): void {
  focusedId.value = id
}

function onTileBlur(id: string): void {
  if (focusedId.value === id) focusedId.value = null
}

function onTileClick(id: string): void {
  void invokeTray(id)
}

/** 右键托盘项：先收起置顶抽屉让出焦点，短暂等待后由宿主向 Windows 原生托盘项发送右键点击。 */
function onTileContextMenu(id: string): void {
  closePanel()
  setTimeout(() => {
    void openTrayContextMenu(id)
  }, 40)
}

function relativeTime(createdAt: number): string {
  return formatRelativeTime(createdAt, nowMs.value)
}

function glyphSvg(item: TrayItem): string {
  switch (systemGlyphName(item.id)) {
    case 'network':
      return '<path d="M4 9.5a12 12 0 0 1 16 0"/><path d="M7.2 13a7.6 7.6 0 0 1 9.6 0"/><circle cx="12" cy="17" r="1.1" fill="currentColor" stroke="none"/>'
    case 'volume':
      return '<path d="M5 9.5h3l4-3.5v12l-4-3.5H5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a7.6 7.6 0 0 1 0 11"/>'
    case 'bluetooth':
      return '<path d="M7 7l10 10-5 3.5V3.5L17 7 7 17"/>'
    default:
      return '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 12h8"/>'
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    closePanel()
  }
}

function onDocPointerDown(event: PointerEvent): void {
  const root = rootEl.value
  if (!root) return
  const target = event.target as Node | null
  if (target && root.contains(target)) return
  closePanel()
}

onMounted(() => {
  ensureSystemBayReady()
  nowMs.value = Date.now()
  nowTimer = setInterval(() => {
    nowMs.value = Date.now()
  }, 20_000)
  void refreshTray()
  void refreshNotificationList()
  void refreshDnd()
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('pointerdown', onDocPointerDown, true)
})

onBeforeUnmount(() => {
  if (nowTimer !== null) clearInterval(nowTimer)
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('pointerdown', onDocPointerDown, true)
})
</script>

<template>
  <div ref="rootEl" class="sb-drawer" role="dialog" aria-label="系统舱">
    <div class="sb-head">
      <div class="sb-clock">
        <div class="sb-time tnum">{{ systemBay.clockText }}</div>
        <div class="sb-date">{{ systemBay.clockDate }}</div>
      </div>
      <div class="sb-ime-switch">
        <span class="sb-ime-label">输入法</span>
        <div class="sb-ime-toggle" role="group" aria-label="输入法中英文切换">
          <button
            type="button"
            class="sb-ime-opt"
            :class="{ active: systemBay.ime.zh }"
            @click="setImeLanguage('zh')"
          >中</button>
          <button
            type="button"
            class="sb-ime-opt"
            :class="{ active: !systemBay.ime.zh }"
            @click="setImeLanguage('en')"
          >英</button>
        </div>
      </div>
    </div>

    <div class="sb-divider-line"></div>

    <section class="sb-section">
      <div class="sb-sec-head">
        <span class="sb-sec-title">托盘</span>
        <div class="sb-sec-tools">
          <span class="sb-tray-caption">{{ caption }}</span>
          <button
            type="button"
            class="sb-more-btn"
            :class="{ open: systemBay.hiddenOpen }"
            aria-label="隐藏图标"
            :aria-expanded="systemBay.hiddenOpen"
            @click="toggleHiddenTray"
          >⋯</button>
        </div>
      </div>

      <div v-if="visibleTray.length" class="sb-tray-grid" role="group" aria-label="托盘图标">
        <button
          v-for="item in visibleTray"
          :key="item.id"
          type="button"
          class="sb-tile"
          :data-tray-id="item.id"
          :aria-label="item.name"
          @click="onTileClick(item.id)"
          @contextmenu.prevent="onTileContextMenu(item.id)"
          @mouseenter="onTileEnter(item.id)"
          @mouseleave="onTileLeave(item.id)"
          @focus="onTileFocus(item.id)"
          @blur="onTileBlur(item.id)"
        >
          <span v-if="item.icon" class="sb-app-icon">
            <img :src="item.icon" alt="" draggable="false" />
          </span>
          <span v-else-if="item.kind === 'system'" class="sb-glyph">
            <svg viewBox="0 0 24 24" v-html="glyphSvg(item)"></svg>
          </span>
          <span v-else class="sb-glyph sb-glyph-text">{{ formatTrayGlyph(item.name) }}</span>
        </button>
      </div>
      <div v-else-if="!systemBay.trayLoaded || systemBay.trayLoading" class="sb-tray-hint">读取托盘…</div>
      <div v-else class="sb-tray-hint">暂无托盘图标</div>

      <div class="sb-hidden-wrap" :class="{ open: systemBay.hiddenOpen }">
        <div class="sb-hidden-inner">
          <div class="sb-hidden-box">
            <div class="sb-hidden-head">
              <span>隐藏图标</span>
              <span class="tnum">{{ systemBay.hiddenItems.length }}</span>
            </div>
            <div v-if="hiddenHint" class="sb-hidden-hint">{{ hiddenHint }}</div>
            <div v-else class="sb-hidden-grid" role="group" aria-label="隐藏托盘图标">
              <button
                v-for="item in hiddenTray"
                :key="item.id"
                type="button"
                class="sb-tile sb-tile-sm"
                :data-tray-id="item.id"
                :aria-label="item.name"
                @click="onTileClick(item.id)"
                @contextmenu.prevent="onTileContextMenu(item.id)"
                @mouseenter="onTileEnter(item.id)"
                @mouseleave="onTileLeave(item.id)"
                @focus="onTileFocus(item.id)"
                @blur="onTileBlur(item.id)"
              >
                <span v-if="item.icon" class="sb-app-icon">
                  <img :src="item.icon" alt="" draggable="false" />
                </span>
                <span v-else class="sb-glyph sb-glyph-text">{{ formatTrayGlyph(item.name) }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <div class="sb-divider-line"></div>

    <section class="sb-section sb-notes">
      <div class="sb-notes-head">
        <span class="sb-sec-title">通知<span v-if="notifCount" class="sb-note-count tnum"> · {{ notifCount }}</span></span>
        <button
          type="button"
          class="sb-clear-all"
          :disabled="!notifCount"
          @click="clearAllNotifyItems"
        >全部清除</button>
      </div>

      <div v-if="needAccess" class="sb-inline-row">
        <span class="sb-hint-text">尚未授权读取系统通知</span>
        <button type="button" class="sb-inline-action" @click="requestNotifyAccess">{{ accessLabel }}</button>
      </div>
      <div v-if="dndHint" class="sb-inline-row">
        <span class="sb-hint-text">未开勿扰 · 原生横幅仍会弹出</span>
        <button type="button" class="sb-inline-action" @click="openNotifySettings">去开启</button>
      </div>

      <div v-if="notifItems.length" class="sb-note-list">
        <div
          v-for="item in notifItems"
          :key="item.id"
          class="sb-note"
          role="button"
          tabindex="0"
          @click="openNotifyItem(item.id)"
          @keydown.enter.prevent="openNotifyItem(item.id)"
          @keydown.space.prevent="openNotifyItem(item.id)"
        >
          <span class="sb-note-glyph">{{ formatTrayGlyph(item.appName || '通知') }}</span>
          <div class="sb-note-body">
            <div class="sb-note-top">
              <span class="sb-note-app">{{ item.appName || '通知' }}</span>
              <span class="sb-note-time tnum">{{ relativeTime(item.createdAt) }}</span>
            </div>
            <div v-if="item.title" class="sb-note-title">{{ item.title }}</div>
            <div v-if="item.body" class="sb-note-text">{{ sanitizePreview(item.body) }}</div>
          </div>
          <button
            type="button"
            class="sb-note-close"
            aria-label="清除通知"
            @click.stop="dismissNotifyItem(item.id)"
          >×</button>
        </div>
      </div>
      <div v-else-if="snapshot.access === 'allowed'" class="sb-notes-empty">暂无通知</div>
      <div v-else-if="snapshot.access === 'unavailable'" class="sb-notes-empty">系统不支持通知读取</div>
    </section>
  </div>
</template>

<style scoped>
.sb-drawer {
  width: 328px;
  box-sizing: border-box;
  padding: 14px 14px 10px;
  background: var(--pop-bg, var(--surface, #171b22));
  border: 1px solid var(--pop-border, var(--line-strong, rgba(255, 255, 255, 0.12)));
  border-radius: var(--r-pop, 14px);
  box-shadow: var(--pop-shadow, 0 14px 36px rgba(0, 0, 0, 0.32));
  color: var(--text, #eef2f7);
  font-family: var(--font-sans, system-ui, sans-serif);
  overflow: hidden;
}

.tnum {
  font-variant-numeric: tabular-nums;
}

.sb-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
}

.sb-time {
  font-size: 30px;
  line-height: 1;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--text);
}

.sb-date {
  margin-top: 6px;
  font-size: 11.5px;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  letter-spacing: 0.02em;
}

.sb-ime-switch {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 5px;
}

.sb-ime-label {
  font-size: 10.5px;
  color: var(--text-3, rgba(255, 255, 255, 0.48));
}

.sb-ime-toggle {
  display: inline-flex;
  padding: 2px;
  gap: 2px;
  background: var(--surface-2, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--line, rgba(255, 255, 255, 0.08));
  border-radius: calc(var(--sb-chip-radius, 6px) + 2px);
}

.sb-ime-opt {
  width: 30px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  border-radius: var(--sb-chip-radius, 6px);
  font-size: 12px;
  font-weight: 650;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  cursor: pointer;
  transition: background 180ms ease, color 180ms ease, box-shadow 180ms ease;
}

.sb-ime-opt:hover {
  color: var(--text);
}

.sb-ime-opt.active {
  background: var(--sb-ime-bg);
  color: var(--sb-ime-ink);
  box-shadow: inset 0 0 0 1px var(--sb-ime-border);
}

.sb-divider-line {
  border-top: 1px solid var(--line, rgba(255, 255, 255, 0.08));
  margin: 12px 0 10px;
}

.sb-sec-head,
.sb-notes-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
  min-height: 22px;
}

.sb-sec-title {
  font-family: var(--sb-title-font);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: var(--sb-title-letter-spacing);
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
}

.sb-sec-tools {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.sb-tray-caption {
  font-size: 11px;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 176px;
  min-height: 16px;
  text-align: right;
  line-height: 16px;
}

.sb-more-btn {
  flex: none;
  width: 24px;
  height: 22px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid transparent;
  border-radius: var(--sb-chip-radius, 6px);
  background: transparent;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
  transition: background 160ms ease, color 160ms ease;
}

.sb-more-btn:hover {
  background: var(--sb-tile-hover);
  color: var(--text);
}

.sb-more-btn.open {
  background: var(--sb-ime-bg);
  color: var(--sb-ime-ink);
}

.sb-tray-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 7px;
}

.sb-tile {
  height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  background: var(--surface-2, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--line, rgba(255, 255, 255, 0.08));
  border-radius: var(--r-tile, 8px);
  cursor: pointer;
  transition: background 160ms ease, border-color 160ms ease, transform 120ms ease;
}

.sb-tile:hover,
.sb-tile:focus-visible {
  background: var(--sb-tile-hover);
  border-color: var(--line-strong, rgba(255, 255, 255, 0.16));
  outline: none;
  transform: translateY(-1px);
}

.sb-tile:active {
  transform: scale(0.94);
}

.sb-tile-sm {
  height: 36px;
}

.sb-app-icon {
  width: 22px;
  height: 22px;
  border-radius: 6px;
  overflow: hidden;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.18);
  pointer-events: none;
}

.sb-app-icon img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.sb-glyph {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--text);
  opacity: 0.92;
  pointer-events: none;
}

.sb-glyph svg {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.6;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.sb-glyph-text {
  font-size: 11.5px;
  font-weight: 650;
  letter-spacing: 0.02em;
}

.sb-tray-hint {
  font-size: 11px;
  color: var(--text-3, rgba(255, 255, 255, 0.48));
  padding: 4px 2px;
}

.sb-hidden-wrap {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 280ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1)), margin-top 280ms var(--ease, cubic-bezier(0.23, 1, 0.32, 1));
}

.sb-hidden-wrap.open {
  grid-template-rows: 1fr;
  margin-top: 8px;
}

.sb-hidden-inner {
  overflow: hidden;
  min-height: 0;
}

.sb-hidden-box {
  padding: 8px;
  border: var(--sb-hidden-border-width) var(--sb-hidden-border-style) var(--line-strong, rgba(255, 255, 255, 0.16));
  border-radius: var(--r-tile, 8px);
}

.sb-hidden-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 6px;
  padding: 0 2px;
  font-size: 10.5px;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  letter-spacing: 0.04em;
}

.sb-hidden-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 6px;
}

.sb-hidden-hint {
  font-size: 11px;
  color: var(--text-3, rgba(255, 255, 255, 0.48));
  padding: 4px 2px;
  text-align: center;
}

.sb-notes-head {
  margin-bottom: 8px;
}

.sb-note-count {
  font-size: 11px;
  font-weight: 550;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
}

.sb-clear-all {
  border: none;
  background: transparent;
  padding: 3px 6px;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  font-size: 11px;
  font-weight: 600;
  color: var(--sb-clear-ink, var(--accent, #6ea8ff));
  cursor: pointer;
  transition: background 160ms ease, opacity 160ms ease;
}

.sb-clear-all:hover {
  background: var(--sb-ime-bg);
}

.sb-clear-all:disabled {
  opacity: 0;
  pointer-events: none;
}

.sb-inline-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  margin-bottom: 8px;
  border-radius: var(--r-tile, 8px);
  background: var(--surface-2, rgba(255, 255, 255, 0.05));
  border: 1px solid var(--line, rgba(255, 255, 255, 0.08));
  font-size: 11px;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
}

.sb-hint-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-inline-action {
  flex: none;
  border: none;
  background: transparent;
  padding: 2px 6px;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  font-size: 11px;
  font-weight: 600;
  color: var(--accent-ink, var(--accent, #6ea8ff));
  cursor: pointer;
  transition: background 160ms ease;
}

.sb-inline-action:hover {
  background: var(--accent-weak, rgba(110, 168, 255, 0.14));
}

.sb-note-list {
  max-height: 236px;
  overflow-y: auto;
  padding-right: 1px;
  scrollbar-width: thin;
}

.sb-note {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px;
  border: 1px solid var(--sb-card-border);
  background: var(--sb-card);
  border-radius: var(--r-card, 10px);
  cursor: pointer;
  transition: background 160ms ease, border-color 160ms ease, transform 120ms ease;
}

.sb-note + .sb-note {
  margin-top: 6px;
}

.sb-note:hover {
  background: var(--sb-card-hover);
  border-color: var(--line-strong, rgba(255, 255, 255, 0.16));
}

.sb-note:focus-visible {
  outline: none;
  border-color: var(--accent, #6ea8ff);
}

.sb-note:active {
  transform: scale(0.99);
}

.sb-note-glyph {
  flex: none;
  width: 22px;
  height: 22px;
  margin-top: 1px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--accent-weak, rgba(110, 168, 255, 0.14));
  color: var(--accent-ink, var(--accent, #6ea8ff));
  font-size: 11px;
  font-weight: 650;
}

.sb-note-body {
  flex: 1;
  min-width: 0;
}

.sb-note-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}

.sb-note-app {
  flex: 1;
  min-width: 0;
  font-size: 10.5px;
  font-weight: 650;
  letter-spacing: 0.04em;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-note-time {
  flex: none;
  font-size: 10.5px;
  color: var(--text-3, rgba(255, 255, 255, 0.48));
}

.sb-note-title {
  margin-top: 1px;
  font-size: 12px;
  font-weight: 650;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sb-note-text {
  margin-top: 2px;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-word;
}

.sb-note-close {
  flex: none;
  width: 20px;
  height: 20px;
  margin: -2px -3px 0 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: transparent;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  color: var(--text-2, rgba(255, 255, 255, 0.62));
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.sb-note-close:hover {
  background: var(--sb-tile-hover);
  color: var(--text);
}

.sb-notes-empty {
  padding: 14px 10px;
  text-align: center;
  font-size: 11.5px;
  color: var(--text-3, rgba(255, 255, 255, 0.48));
  border: 1px dashed var(--line, rgba(255, 255, 255, 0.08));
  border-radius: var(--r-card, 10px);
}

/* 呼吸感：系统舱展开后的托盘分组与通知卡片拉开节奏，保留各主题圆角气质（像素/机甲/图纸不破方） */
.sb-head {
  padding: 1px 1px 0;
}

.sb-divider-line {
  margin: 15px 0 12px;
}

.sb-sec-head,
.sb-notes-head {
  margin-bottom: 10px;
}

.sb-tray-grid {
  gap: 8px;
}

.sb-tile {
  height: 42px;
  border-radius: calc(var(--r-tile, 8px) * 1.25);
}

.sb-tile-sm {
  height: 38px;
}

.sb-inline-row {
  padding: 7px 9px;
  margin-bottom: 10px;
  border-radius: calc(var(--r-tile, 8px) * 1.25);
}

.sb-notes-empty {
  padding: 18px 2px 12px;
}

.sb-note {
  position: relative;
  padding: 10px;
  border-radius: calc(var(--r-card, 10px) * 1.1);
}

.sb-note + .sb-note {
  margin-top: 7px;
}

.sb-note:hover {
  transform: translateY(-1px);
}

.sb-note:active {
  transform: scale(0.99);
}

.sb-note-title {
  margin-top: 3px;
  line-height: 1.35;
  white-space: normal;
  padding-right: 16px;
}

.sb-note-text {
  line-height: 1.45;
}

.sb-note-close {
  position: absolute;
  top: 5px;
  right: 5px;
  width: 18px;
  height: 18px;
  margin: 0;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  opacity: 0;
  transition: opacity 140ms ease, background 140ms ease, color 140ms ease;
}

.sb-note:hover .sb-note-close,
.sb-note:focus-within .sb-note-close,
.sb-note-close:focus-visible {
  opacity: 1;
}

.sb-note-close:hover,
.sb-note-close:focus-visible {
  background: var(--sb-tile-hover);
  color: var(--text);
}

@media (prefers-reduced-motion: reduce) {
  .sb-note,
  .sb-note-close,
  .sb-tile {
    transition: none;
  }
  .sb-note:hover,
  .sb-tile:hover,
  .sb-tile:focus-visible {
    transform: none;
  }
}
</style>
