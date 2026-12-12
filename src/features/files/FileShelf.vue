<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassButtonGroup from '@/components/liquid/LiquidGlassButtonGroup.vue'
import { vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { pushToast, state } from '@/store'
import QuickLookModal from './QuickLookModal.vue'
import { detectPreviewCategory } from './filePreviewFormat'
import {
  addBrowserLocalFiles,
  addShelfFiles,
  closeShelfPreview,
  openQuickLook,
  refreshShelf,
  removeShelfFiles,
  shelf,
  undoShelfRemove,
  type ShelfItem
} from './shelf'

const props = defineProps<{ dragOver: boolean }>()
const selected = ref<string[]>([])
const availableSelected = computed(() => selected.value.filter(id => shelf.entries.some(e => e.id === id && e.available)))
const missingIds = computed(() => shelf.entries.filter(e => !e.available).map(e => e.id))
const root = ref<HTMLElement | null>(null)
const addButton = ref<HTMLButtonElement | null>(null)
const webFileInput = ref<HTMLInputElement | null>(null)
const webDragDepth = ref(0)
const effectiveDragOver = computed(() => props.dragOver || (!isDesktop && webDragDepth.value > 0))

let dragged = false
let pointer: { id: string; x: number; y: number } | undefined

watch(() => shelf.entries, entries => {
  selected.value = selected.value.filter(id => entries.some(e => e.id === id))
})

function formatBadgeFor(item: ShelfItem): string {
  return detectPreviewCategory(item.name, item.isDir).badge
}

function handleWebFileChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  if (!input?.files?.length) return
  addBrowserLocalFiles(input.files)
  input.value = ''
}

function onWebDragEnter(event: DragEvent): void {
  if (isDesktop) return
  if (!event.dataTransfer?.types?.includes('Files')) return
  event.preventDefault()
  webDragDepth.value += 1
}

function onWebDragOver(event: DragEvent): void {
  if (isDesktop) return
  if (!event.dataTransfer?.types?.includes('Files')) return
  event.preventDefault()
  event.dataTransfer.dropEffect = 'copy'
}

function onWebDragLeave(event: DragEvent): void {
  if (isDesktop) return
  if (webDragDepth.value <= 0) return
  event.preventDefault()
  webDragDepth.value = Math.max(0, webDragDepth.value - 1)
}

function onWebDrop(event: DragEvent): void {
  if (isDesktop) return
  webDragDepth.value = 0
  const files = event.dataTransfer?.files
  if (!files?.length) return
  event.preventDefault()
  event.stopPropagation()
  addBrowserLocalFiles(files)
}

async function pick(): Promise<void> {
  if (!isDesktop) {
    webFileInput.value?.click()
    return
  }
  if (shelf.busy) return
  shelf.busy = true; shelf.error = ''; shelf.activity = '选择文件中'
  let paths: string[] | null = null
  try {
    paths = await invokeHost<string[] | null>('pick_shelf_files')
  } catch (error) { shelf.error = String(error) }
  finally { shelf.busy = false; shelf.activity = '' }
  // 先退出选文件忙碌态再入站，避免 addShelfFiles 因 shelf.busy === true 直接早退。
  if (paths?.length) await addShelfFiles(paths)
}

async function remove(ids: string[]): Promise<void> {
  await removeShelfFiles([...ids])
  await nextTick()
  root.value?.querySelector<HTMLButtonElement>('.undo-button')?.focus({ preventScroll: true })
}

async function reveal(item: ShelfItem): Promise<void> {
  if (!isDesktop) { pushToast('打开所在位置请在桌面版中使用', 'info'); return }
  try { await invokeHost('reveal_shelf_file', { id: item.id }) }
  catch (error) { shelf.error = String(error); await refreshShelf() }
}

function preview(item: ShelfItem, newWindow = false): void {
  if (dragged || shelf.busy) return
  void openQuickLook(item, { newWindow })
}

async function undo(): Promise<void> {
  await undoShelfRemove()
  await nextTick()
  if (!shelf.undoCount) addButton.value?.focus({ preventScroll: true })
}

function keydown(event: KeyboardEvent): void {
  if (event.isComposing || event.repeat || shelf.quickLookOpen) return
  const target = event.target as HTMLElement
  if (target.closest('input, textarea, select, [contenteditable="true"]')) return
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && shelf.undoCount) {
    event.preventDefault(); event.stopPropagation(); void undo()
    return
  }
  if (event.key === ' ' && selected.value.length > 0) {
    const item = shelf.entries.find(e => e.id === selected.value[0])
    if (item) {
      event.preventDefault()
      event.stopPropagation()
      void openQuickLook(item)
    }
  }
}

function begin(event: PointerEvent, item: ShelfItem): void {
  dragged = false
  if (event.button !== 0 || !item.available || shelf.busy) return
  pointer = { id: item.id, x: event.clientX, y: event.clientY }
}

function release(): void { pointer = undefined }

async function move(event: PointerEvent): Promise<void> {
  if (!pointer || !(event.buttons & 1)) { release(); return }
  if (Math.hypot(event.clientX - pointer.x, event.clientY - pointer.y) < 6) return
  const id = pointer.id
  dragged = true
  release()
  const ids = selected.value.includes(id) ? availableSelected.value : [id]
  if (!isDesktop) { shelf.message = '拖出到外部软件请在桌面版使用；网页版支持拖入本地文件并单击快速预览'; return }
  shelf.busy = true; shelf.activity = '正在拖出'; shelf.error = ''; shelf.message = '拖到目标软件或文件夹，松开即可'
  try {
    const dropped = await invokeHost<boolean>('drag_shelf_files', { ids })
    shelf.message = dropped ? '已交给目标，中转条目保留' : '已取消拖出'
  } catch (error) { shelf.error = String(error) }
  finally { shelf.busy = false; shelf.activity = ''; await refreshShelf() }
}

onMounted(() => {
  void refreshShelf()
  if (isDesktop) {
    // 进入中转站时自愈校准主窗子 HWND 的原生拖放目标，确保 WebView2 渲染子窗不吞掉外部拖入。
    void invokeHost('ensure_bar_drop_target').catch(() => {})
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', release)
  window.addEventListener('pointercancel', release)
})

onBeforeUnmount(() => {
  release(); closeShelfPreview()
  window.removeEventListener('pointermove', move)
  window.removeEventListener('pointerup', release)
  window.removeEventListener('pointercancel', release)
})
</script>

<template>
  <section
    ref="root"
    class="file-shelf"
    :class="{ receiving: effectiveDragOver }"
    aria-label="文件中转"
    @keydown="keydown"
    @dragenter="onWebDragEnter"
    @dragover="onWebDragOver"
    @dragleave="onWebDragLeave"
    @drop="onWebDrop"
  >
    <input
      v-if="!isDesktop"
      ref="webFileInput"
      type="file"
      multiple
      class="web-file-input"
      tabindex="-1"
      aria-hidden="true"
      @change="handleWebFileChange"
    />

    <p v-if="shelf.error" class="shelf-error" role="alert">{{ shelf.error }}</p>

    <div class="shelf-tools">
      <div class="shelf-count-wrap">
        <span class="shelf-count">{{ effectiveDragOver ? '松开，放入中转' : `${shelf.entries.length} 项暂存` }}</span>
        <!-- 展开态活动状态严格内联在模块自身操作栏内，绝不出现在灵动岛顶部抓手区 -->
        <span v-if="shelf.busy && shelf.activity" class="shelf-activity-pill" role="status">
          <span class="shelf-activity-dot" aria-hidden="true" />
          <span>{{ shelf.activity }}</span>
        </span>
      </div>
      <LiquidGlassButtonGroup class="shelf-tool-btns" compact aria-label="文件暂存操作">
        <button ref="addButton" type="button" :disabled="shelf.busy" @click="pick">
          {{ shelf.busy && shelf.activity === '选择文件中' ? '选择文件中…' : '添加文件' }}
        </button>
        <button v-if="missingIds.length" type="button" :disabled="shelf.busy" @click="remove(missingIds)">清理失效 ({{ missingIds.length }})</button>
        <button v-if="selected.length" type="button" :disabled="shelf.busy" @click="remove(selected)">移出所选</button>
      </LiquidGlassButtonGroup>
    </div>

    <GsapPresence
      :initial="state.ui.islandReducedMotion ? false : { opacity: 0, y: -4 }"
      :animate="{ opacity: 1, y: 0 }"
      :exit="state.ui.islandReducedMotion ? { opacity: 0 } : { opacity: 0, y: -4 }"
      :transition="state.ui.islandReducedMotion ? INSTANT_TRANSITION : activeMotionPreset.popTransition"
    >
      <div
        v-if="shelf.undoCount"
        key="shelf-undo"
        class="shelf-undo"
      >
        <span role="status">上次移出 {{ shelf.undoCount }} 项，原文件保留</span>
        <button
          v-gsap-press="shelf.busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
          class="undo-button"
          type="button"
          :disabled="shelf.busy"
          title="撤销上次移出（Ctrl+Z）"
          @click="undo"
        >
          撤销
        </button>
      </div>
    </GsapPresence>

    <p v-if="effectiveDragOver && shelf.entries.length" class="shelf-drop-banner" role="status">松开鼠标，立即将文件暂存到中转站</p>
    <p v-if="!shelf.undoCount && shelf.message" class="shelf-message" role="status">{{ shelf.message }}</p>

    <div v-if="!shelf.entries.length" class="shelf-empty" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="folder" :size="20" />
      </span>
      <strong class="empty-guide-title">{{ effectiveDragOver ? '松开即可暂存到中转架' : '文件中转架为空' }}</strong>
      <p class="empty-guide-desc">拖入任意文件（支持 PDF / Excel / Word / 图片 / 代码等）单击快速预览，移出不删原文件。</p>
      <button
        v-gsap-press="shelf.busy || state.ui.islandReducedMotion ? undefined : activeMotionPreset.buttonTap"
        type="button"
        class="empty-guide-cta"
        :disabled="shelf.busy"
        @click="pick"
      >
        <Icon name="plus" :size="13" />
        <span>{{ shelf.busy && shelf.activity === '选择文件中' ? '选择文件中…' : '选择文件暂存' }}</span>
      </button>
    </div>

    <ul v-else class="shelf-list">
      <li
        v-for="item in shelf.entries"
        :key="item.id"
        class="shelf-row"
        :class="{ missing: !item.available, 'is-selected': selected.includes(item.id) }"
      >
        <input
          v-model="selected"
          class="shelf-checkbox"
          type="checkbox"
          :value="item.id"
          :aria-label="`选择 ${item.name}`"
          :disabled="shelf.busy"
        />
        <button
          class="file-main"
          type="button"
          :data-id="item.id"
          :title="`${item.name}\n${item.path}\n单击或按空格快速预览`"
          :disabled="shelf.busy"
          :aria-label="`快速预览 ${item.name}`"
          aria-description="单击或按空格打开 Quick Look 预览，按住拖出"
          @pointerdown="begin($event, item)"
          @dragstart.prevent
          @keydown.space.prevent="dragged = false; preview(item)"
          @keydown.enter="dragged = false"
          @click="preview(item)"
        >
          <span class="file-ext-pill">{{ formatBadgeFor(item) }}</span>
          <span class="file-meta">
            <strong>{{ item.name }}</strong>
            <small>{{ item.available ? item.path : '原文件已移动或删除，请重新添加' }}</small>
          </span>
        </button>
        <div class="row-actions">
          <button
            class="row-action"
            type="button"
            :disabled="shelf.busy"
            title="Quick Look 快速预览 (Space)"
            :aria-label="`快速预览 ${item.name}`"
            @click="preview(item)"
          >
            <Icon name="eye" :size="15" />
          </button>
          <button
            v-if="isDesktop"
            class="row-action"
            type="button"
            :disabled="!item.available || shelf.busy"
            title="在新窗口打开快速预览（支持多窗口置顶对照）"
            :aria-label="`在新窗口预览 ${item.name}`"
            @click="preview(item, true)"
          >
            <Icon name="window-new" :size="14" />
          </button>
          <button
            class="row-action"
            type="button"
            :disabled="!item.available || shelf.busy"
            title="打开所在位置"
            :aria-label="`定位 ${item.name}`"
            @click="reveal(item)"
          >
            <Icon name="external" :size="15" />
          </button>
          <button
            class="row-action"
            type="button"
            :disabled="shelf.busy"
            title="移出中转，保留原文件"
            :aria-label="`移出 ${item.name}`"
            @click="remove([item.id])"
          >
            <Icon name="close" :size="15" />
          </button>
        </div>
      </li>
    </ul>

    <QuickLookModal v-if="!isDesktop" />
  </section>
</template>

<style scoped>
.web-file-input { display: none; }
.file-shelf { min-height: 148px; color: var(--text); border-radius: 18px; padding: 4px 4px; transition: background var(--dur-fast) var(--ease), outline-color var(--dur-fast) var(--ease); }
.file-shelf.receiving { background: var(--accent-weak); outline: 1.5px dashed var(--accent); outline-offset: -2px; }
.shelf-drop-banner { margin: 4px 0 4px; padding: 4px 8px; border-radius: 8px; border: 1px dashed var(--accent); background: var(--surface-2); color: var(--accent); font-size: 12px; font-weight: 600; text-align: center; }
.shelf-tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
.shelf-count-wrap { display: inline-flex; align-items: center; gap: 4px; min-width: 0; }
.shelf-count { color: var(--text-2); font-variant-numeric: tabular-nums; white-space: nowrap; }
.shelf-activity-pill {
  display: inline-flex; align-items: center; gap: 4px; height: 20px; padding: 0 8px;
  border-radius: 999px; border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  background: var(--accent-weak); color: var(--accent); font-size: 11px; font-weight: 600; white-space: nowrap;
}
.shelf-activity-dot {
  width: 5px; height: 5px; border-radius: 50%; background: currentColor;
  animation: shelf-dot-pulse 1.2s ease-in-out infinite;
}
@keyframes shelf-dot-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.35; } }
.shelf-tool-btns { display: flex; gap: 4px; flex: none; }
.shelf-tools button { padding: 4px 8px; min-height: 26px; border-radius: var(--r-chip, 8px); border: 1px solid var(--line); background: var(--surface-2); font-size: 12px; transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease); }
.shelf-tools button:hover:not(:disabled) { background: var(--hover); border-color: var(--line-strong); }
.shelf-message, .shelf-error { font-size: 12px; line-height: 1.5; margin: 4px 0; color: var(--text-2); }
.shelf-error { color: var(--danger, #fa8e8e); }
.shelf-undo { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 4px 0; padding: 4px 8px 4px 8px; border-radius: 8px; border: 1px solid var(--accent-weak); background: var(--accent-weak); font-size: 12px; }
.shelf-undo span { color: var(--text); }
.undo-button { flex: none; font-weight: 600; color: var(--accent); min-height: 26px; padding: 4px 8px; border-radius: 8px; transition: background-color var(--dur-fast) var(--ease); }
.undo-button:hover:not(:disabled) { background: var(--hover); }
.shelf-empty { min-height: 132px; display: flex; flex-direction: column; gap: 4px; align-items: center; justify-content: center; margin-top: 8px; padding: 16px 12px; border-radius: var(--r-card, 12px); background: var(--surface-2); text-align: center; }
.empty-guide-icon { display: grid; place-items: center; width: 34px; height: 34px; margin-bottom: 4px; border-radius: var(--r-chip, 8px); background: var(--surface-3); color: var(--text-3); }
.empty-guide-title { font-size: 13px; font-weight: 600; color: var(--text); }
.empty-guide-desc { margin: 0; max-width: 280px; font-size: 12px; line-height: 1.5; color: var(--text-2); }
.empty-guide-cta { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: 29px; margin-top: 4px; padding: 4px 12px; border: 1px solid var(--accent); border-radius: var(--r-chip, 8px); background: var(--accent); color: var(--accent-text); font-size: 12px; font-weight: 600; cursor: pointer; transition: background var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease); }
.empty-guide-cta:hover:not(:disabled) { background: var(--accent-hover); border-color: var(--accent-hover); }
.shelf-list { margin: 4px 0 0; padding: 4px 4px 4px; list-style: none; display: flex; flex-direction: column; gap: 4px; max-height: 268px; overflow-y: auto; overflow-x: hidden; scrollbar-gutter: stable; }
/* 整行卡片容器统一承接悬停、选中与焦点态，彻底消除内部按钮割裂的直角灰块 */
.shelf-list li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 8px;
  min-width: 0;
  border-radius: var(--r-tile, 9px);
  border: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
  background: color-mix(in srgb, var(--surface-2) 42%, transparent);
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), box-shadow var(--dur-fast) var(--ease);
}
.shelf-list li:hover {
  background: var(--hover);
  border-color: color-mix(in srgb, var(--accent) 30%, var(--line-strong));
}
.shelf-list li.is-selected {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 56%, var(--line-strong));
  box-shadow: inset 0 1px 0 color-mix(in srgb, var(--accent) 18%, transparent);
}
.shelf-list li.is-selected:hover {
  background: color-mix(in srgb, var(--accent-weak) 82%, var(--hover));
  border-color: var(--accent);
}
.shelf-list li:has(.file-main:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
  border-color: var(--accent);
  background: var(--hover);
}
.shelf-list li.is-selected:has(.file-main:focus-visible) {
  background: var(--accent-weak);
}
.shelf-checkbox { accent-color: var(--accent); flex: none; margin: 0; cursor: pointer; }
.file-main {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 8px;
  text-align: left;
  cursor: pointer;
  padding: 4px 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.file-main:hover,
.file-main:active,
.file-main:focus-visible {
  background: transparent;
  outline: none;
}
.file-ext-pill {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 36px;
  height: 22px;
  padding: 0 4px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--accent) 34%, var(--line));
  background: var(--accent-weak);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
}
.file-meta { display: block; min-width: 0; flex: 1; }
.file-main strong, .file-main small { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.file-main strong { font-size: 13px; font-weight: 500; color: var(--text); }
.file-main small { font-size: 11px; color: var(--text-3); margin-top: 4px; }
.row-actions { display: inline-flex; align-items: center; gap: 4px; flex: none; }
.row-action {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-chip, 6px);
  flex: none;
  color: var(--text-2);
  background: transparent;
  opacity: 0.72;
  transition: opacity var(--dur-fast) var(--ease), background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.shelf-list li:hover .row-action,
.shelf-list li.is-selected .row-action,
.shelf-list li:focus-within .row-action {
  opacity: 1;
}
.row-action:hover:not(:disabled) {
  background: color-mix(in srgb, var(--active) 85%, transparent);
  color: var(--text);
}
button:disabled { color: var(--text-3); cursor: default; }
.shelf-tools button:focus-visible,
.undo-button:focus-visible,
.empty-guide-cta:focus-visible,
.row-action:focus-visible,
.shelf-checkbox:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.missing strong { color: var(--text-3); }
</style>
