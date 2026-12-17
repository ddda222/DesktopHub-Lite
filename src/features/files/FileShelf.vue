<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import GsapPresence from '@/components/GsapPresence.vue'
import Icon from '@/components/Icon.vue'
import LiquidGlassButtonGroup from '@/components/liquid/LiquidGlassButtonGroup.vue'
import { vGsapPress } from '@/lib/gsapMotion'
import { activeMotionPreset, INSTANT_TRANSITION } from '@/lib/motionPresets'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { pushToast, state } from '@/store'
import { detectPreviewCategory, extractFileExtension } from './filePreviewFormat'
import {
  addBrowserLocalFiles,
  addShelfFiles,
  closeShelfPreview,
  loadShelfPreview,
  openQuickLook,
  refreshShelf,
  removeShelfFiles,
  shelf,
  undoShelfRemove,
  type ShelfItem
} from './shelf'

const ARCHIVE_EXTS = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'iso'])
const MAX_PREVIEW_PREFETCH = 24

const props = defineProps<{ dragOver: boolean }>()
const viewMode = ref<'stack' | 'list'>('stack')
const selected = ref<string[]>([])
const cardMetaCache = reactive<Record<string, { thumb: string | null; size: number | null; loaded: boolean }>>({})
const availableSelected = computed(() => selected.value.filter(id => shelf.entries.some(e => e.id === id && e.available)))
const missingIds = computed(() => shelf.entries.filter(e => !e.available).map(e => e.id))
const root = ref<HTMLElement | null>(null)
const addButton = ref<HTMLButtonElement | null>(null)
const webFileInput = ref<HTMLInputElement | null>(null)
const webDragDepth = ref(0)
const effectiveDragOver = computed(() => props.dragOver || (!isDesktop && webDragDepth.value > 0))

const visibleGridCards = computed(() => shelf.entries)

let dragged = false
let pointer: { id: string; x: number; y: number } | undefined

watch(() => shelf.entries, entries => {
  const validIds = new Set(entries.map(e => e.id))
  selected.value = selected.value.filter(id => validIds.has(id))
  for (const cachedId of Object.keys(cardMetaCache)) {
    if (!validIds.has(cachedId)) delete cardMetaCache[cachedId]
  }
})

watch(
  [visibleGridCards, viewMode],
  ([cards, mode]) => {
    if (mode !== 'stack') return
    for (const item of cards.slice(0, MAX_PREVIEW_PREFETCH)) {
      if (!item.available || cardMetaCache[item.id]?.loaded) continue
      const detected = detectPreviewCategory(item.name, item.isDir)
      if (detected.kind !== 'image') continue
      cardMetaCache[item.id] = { thumb: null, size: null, loaded: true }
      void loadShelfPreview(item)
        .then(previewData => {
          cardMetaCache[item.id] = {
            thumb: previewData.kind === 'image' ? previewData.dataUri : null,
            size: typeof previewData.size === 'number' ? previewData.size : null,
            loaded: true
          }
        })
        .catch(() => {
          cardMetaCache[item.id] = { thumb: null, size: null, loaded: true }
        })
    }
  },
  { immediate: true }
)

function formatBadgeFor(item: ShelfItem): string {
  return detectPreviewCategory(item.name, item.isDir).badge
}

function formatByteSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function describeStackCard(item: ShelfItem): {
  kindClass: string
  categoryLabel: string
  badge: string
  thumb: string | null
  metaLine: string
} {
  const detected = detectPreviewCategory(item.name, item.isDir)
  const ext = extractFileExtension(item.name)
  const isArchive = !item.isDir && ARCHIVE_EXTS.has(ext)
  const categoryLabel = item.isDir
    ? '文件夹'
    : detected.kind === 'image'
      ? '图片'
      : isArchive
        ? '压缩包'
        : detected.kind === 'pdf'
          ? 'PDF 文档'
          : detected.kind === 'spreadsheet'
            ? '数据表格'
            : detected.kind === 'docx' || detected.kind === 'legacy-office'
              ? '办公文档'
              : detected.kind === 'text'
                ? '文档 / 代码'
                : detected.kind === 'audio'
                  ? '音频'
                  : detected.kind === 'video'
                    ? '视频'
                    : '本地文件'

  const cached = cardMetaCache[item.id]
  const sizeFromCache = formatByteSize(cached?.size)
  let metaLine = ''
  if (!item.available) {
    metaLine = '原文件已失效'
  } else if (sizeFromCache) {
    metaLine = `${categoryLabel} · ${sizeFromCache}`
  } else if (!isDesktop && item.path.includes('·')) {
    const parts = item.path.split('·').map(s => s.trim())
    metaLine = parts.length >= 3 ? `${categoryLabel} · ${parts[parts.length - 1]}` : categoryLabel
  } else {
    const segs = item.path.replace(/\//g, '\\').split('\\').filter(Boolean)
    const parentName = segs.length > 1 ? segs[segs.length - 2] : ''
    metaLine = parentName ? `${categoryLabel} · ${parentName}` : categoryLabel
  }

  return {
    kindClass: isArchive ? 'archive' : detected.kind,
    categoryLabel,
    badge: detected.badge,
    thumb: cached?.thumb ?? null,
    metaLine
  }
}

function toggleSelectCard(id: string): void {
  const idx = selected.value.indexOf(id)
  if (idx >= 0) selected.value = selected.value.filter(item => item !== id)
  else selected.value = [...selected.value, id]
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
  if (event.key === ' ') {
    const item = selected.value.length > 0
      ? shelf.entries.find(e => e.id === selected.value[0])
      : viewMode.value === 'stack'
        ? visibleGridCards.value[0]
        : undefined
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
        <span class="shelf-count" :class="{ 'is-drop': effectiveDragOver }">
          <template v-if="effectiveDragOver">松开，放入中转</template>
          <template v-else><strong class="shelf-count-num">{{ shelf.entries.length }}</strong><span class="shelf-count-label">项暂存</span></template>
        </span>
        <!-- 展开态活动状态严格内联在模块自身操作栏内，绝不出现在灵动岛顶部抓手区 -->
        <span v-if="shelf.busy && shelf.activity" class="shelf-activity-pill" role="status">
          <span class="shelf-activity-dot" aria-hidden="true" />
          <span>{{ shelf.activity }}</span>
        </span>
      </div>
      <div class="shelf-tools-right">
        <div class="shelf-view-toggle" role="group" aria-label="中转视图切换">
          <button
            type="button"
            class="shelf-view-btn"
            :class="{ 'is-active': viewMode === 'stack' }"
            :aria-pressed="viewMode === 'stack'"
            @click="viewMode = 'stack'"
          >
            网格
          </button>
          <button
            type="button"
            class="shelf-view-btn"
            :class="{ 'is-active': viewMode === 'list' }"
            :aria-pressed="viewMode === 'list'"
            @click="viewMode = 'list'"
          >
            列表
          </button>
        </div>
        <LiquidGlassButtonGroup class="shelf-tool-btns" compact aria-label="文件暂存操作">
          <button ref="addButton" type="button" :disabled="shelf.busy" @click="pick">
            {{ shelf.busy && shelf.activity === '选择文件中' ? '选择文件中…' : '添加文件' }}
          </button>
          <button v-if="missingIds.length" type="button" :disabled="shelf.busy" @click="remove(missingIds)">清理失效 ({{ missingIds.length }})</button>
          <button v-if="selected.length" type="button" :disabled="shelf.busy" @click="remove(selected)">移出所选</button>
        </LiquidGlassButtonGroup>
      </div>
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

    <div
      v-else-if="viewMode === 'stack'"
      class="shelf-stack-wrap"
      :class="{ 'is-reduced': state.ui.islandReducedMotion }"
    >
      <div class="shelf-stack-stage scroll-y" role="list" aria-label="中转站平铺卡片网格（单击快速预览，拖动卡片超过 6 像素可拖出）">
        <TransitionGroup name="stack-card" tag="div" class="shelf-stack-deck">
          <article
            v-for="item in visibleGridCards"
            :key="item.id"
            role="listitem"
            class="shelf-stack-card"
            :class="{
              'is-selected': selected.includes(item.id),
              'is-missing': !item.available,
              [`kind-${describeStackCard(item).kindClass}`]: true
            }"
          >
            <div class="stack-card-head">
              <button
                type="button"
                class="stack-select-chip"
                :class="{ 'is-checked': selected.includes(item.id) }"
                :aria-label="selected.includes(item.id) ? `取消选择 ${item.name}` : `选择 ${item.name}`"
                :aria-pressed="selected.includes(item.id)"
                :disabled="shelf.busy"
                @click.stop="toggleSelectCard(item.id)"
              >
                <Icon v-if="selected.includes(item.id)" name="check" :size="10" />
              </button>
              <span class="stack-ext-badge">{{ describeStackCard(item).badge }}</span>
              <div class="stack-card-actions" @click.stop>
                <button
                  class="stack-act-btn"
                  type="button"
                  :disabled="shelf.busy"
                  title="Quick Look 快速预览 (Space)"
                  :aria-label="`快速预览 ${item.name}`"
                  @click="preview(item)"
                >
                  <Icon name="eye" :size="12" />
                </button>
                <button
                  v-if="isDesktop"
                  class="stack-act-btn"
                  type="button"
                  :disabled="!item.available || shelf.busy"
                  title="在新窗口打开快速预览"
                  :aria-label="`在新窗口预览 ${item.name}`"
                  @click="preview(item, true)"
                >
                  <Icon name="window-new" :size="11" />
                </button>
                <button
                  class="stack-act-btn"
                  type="button"
                  :disabled="!item.available || shelf.busy"
                  title="打开所在位置"
                  :aria-label="`定位 ${item.name}`"
                  @click="reveal(item)"
                >
                  <Icon name="external" :size="12" />
                </button>
                <button
                  class="stack-act-btn"
                  type="button"
                  :disabled="shelf.busy"
                  title="移出中转，保留原文件"
                  :aria-label="`移出 ${item.name}`"
                  @click="remove([item.id])"
                >
                  <Icon name="close" :size="12" />
                </button>
              </div>
            </div>

            <button
              class="stack-card-body"
              type="button"
              :data-id="item.id"
              :title="`${item.name}\n${item.path}\n单击预览，拖动超过 6 像素可拖出`"
              :disabled="shelf.busy"
              :aria-label="`快速预览 ${item.name}`"
              @pointerdown="begin($event, item)"
              @dragstart.prevent
              @keydown.space.prevent="dragged = false; preview(item)"
              @keydown.enter="dragged = false"
              @click="preview(item)"
            >
              <div v-if="describeStackCard(item).thumb" class="stack-thumb-box">
                <img :src="describeStackCard(item).thumb!" alt="" draggable="false" />
              </div>
              <div v-else class="stack-glyph-box" :class="`kind-${describeStackCard(item).kindClass}`">
                <Icon
                  :name="item.isDir ? 'folder' : describeStackCard(item).kindClass === 'image' ? 'image' : 'text'"
                  :size="18"
                />
                <span>{{ describeStackCard(item).badge }}</span>
              </div>

              <div class="stack-card-meta">
                <strong class="stack-card-name">{{ item.name }}</strong>
                <small class="stack-card-sub">{{ describeStackCard(item).metaLine }}</small>
              </div>
            </button>
          </article>
        </TransitionGroup>
      </div>

      <div class="shelf-stack-footer">
        <span class="shelf-stack-hint">单击快速预览，按住拖动卡片可拖出到外部软件</span>
      </div>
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
.shelf-tools-right { display: inline-flex; align-items: center; gap: 6px; flex: none; }
.shelf-view-toggle {
  display: inline-flex; align-items: center; gap: 2px; padding: 2px;
  border-radius: var(--r-chip, 8px); border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-2) 60%, transparent);
}
.shelf-tools .shelf-view-btn {
  min-height: 22px; padding: 2px 7px; border-radius: calc(var(--r-chip, 8px) - 2px);
  border: 1px solid transparent; background: transparent; color: var(--text-2);
  font-size: 11px; font-weight: 500; cursor: pointer;
}
.shelf-tools .shelf-view-btn.is-active {
  background: var(--surface-3, var(--hover));
  border-color: var(--line-strong);
  color: var(--text);
  font-weight: 600;
}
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
.shelf-tools button { padding: 4px 8px; min-height: 26px; border-radius: var(--r-chip, 8px); border: 1px solid transparent; background: var(--surface-2); font-size: 12px; transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease); }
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
.shelf-list li.is-selected { background: var(--accent-weak); border-color: transparent; box-shadow: none; }
.shelf-list li.is-selected:hover { background: color-mix(in oklch, var(--accent-weak) 82%, var(--hover)); border-color: transparent; }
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
.shelf-checkbox:focus-visible,
.stack-select-chip:focus-visible,
.stack-act-btn:focus-visible,
.stack-card-body:focus-visible,
.stack-page-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.missing strong { color: var(--text-3); }

/* ==================== 平铺卡片网格（Card Grid，所有文件一目了然、不遮挡不重叠） ==================== */
.shelf-stack-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}

.shelf-stack-stage {
  position: relative;
  max-height: 256px;
  padding: 8px;
  border-radius: var(--r-card, 12px);
  border: 1px solid color-mix(in srgb, var(--line) 72%, transparent);
  background: color-mix(in srgb, var(--surface-2) 48%, transparent);
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
  box-sizing: border-box;
}

.shelf-stack-deck {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(146px, 1fr));
  gap: 8px;
  width: 100%;
  box-sizing: border-box;
}

.shelf-stack-card {
  position: relative;
  width: 100%;
  min-width: 0;
  height: 124px;
  padding: 7px 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-radius: var(--r-tile, 11px);
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  box-shadow:
    0 2px 6px rgba(0, 0, 0, 0.08),
    inset 0 1px 0 rgba(255, 255, 255, 0.06);
  transition:
    transform 160ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 160ms ease,
    border-color 140ms ease,
    background-color 140ms ease,
    box-shadow 160ms ease;
  box-sizing: border-box;
  user-select: none;
}

.shelf-stack-card:hover,
.shelf-stack-card:focus-within {
  transform: translateY(-1px);
  border-color: var(--accent);
  box-shadow:
    0 6px 14px rgba(0, 0, 0, 0.14),
    inset 0 1px 0 rgba(255, 255, 255, 0.1);
}

.shelf-stack-card.is-selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent-weak) 75%, var(--surface-2));
}

.shelf-stack-card.is-missing {
  opacity: 0.72;
}

.stack-card-enter-active,
.stack-card-leave-active {
  transition:
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
    opacity 150ms ease;
}

.stack-card-enter-from,
.stack-card-leave-to {
  opacity: 0 !important;
  transform: translateY(6px) scale(0.96) !important;
}

.shelf-stack-wrap.is-reduced .shelf-stack-card,
.shelf-stack-wrap.is-reduced .stack-card-enter-active,
.shelf-stack-wrap.is-reduced .stack-card-leave-active {
  transition: none !important;
}

.stack-card-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-height: 20px;
}

.stack-select-chip {
  flex: none;
  width: 15px;
  height: 15px;
  padding: 0;
  border-radius: 4px;
  border: 1px solid var(--line-strong);
  background: color-mix(in srgb, var(--surface-3) 70%, transparent);
  color: var(--accent-text);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.stack-select-chip.is-checked {
  background: var(--accent);
  border-color: var(--accent);
}

.stack-ext-badge {
  display: inline-flex;
  align-items: center;
  height: 17px;
  padding: 0 5px;
  border-radius: 4px;
  border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--line));
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-family: var(--font-mono);
  font-size: 9.5px;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.stack-card-actions {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0.76;
  transition: opacity 140ms ease;
}

.shelf-stack-card:hover .stack-card-actions,
.shelf-stack-card:focus-within .stack-card-actions,
.shelf-stack-card.is-selected .stack-card-actions {
  opacity: 1;
}

.stack-act-btn {
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-2);
  display: grid;
  place-items: center;
  cursor: pointer;
}

.stack-act-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.stack-card-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  cursor: grab;
}

.stack-card-body:active {
  cursor: grabbing;
}

.stack-thumb-box {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  border-radius: 7px;
  overflow: hidden;
  background: var(--surface-3);
  border: 1px solid var(--line);
}

.stack-thumb-box img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.stack-glyph-box {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  border-radius: 7px;
  border: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-3) 82%, transparent);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--text-2);
}

.stack-glyph-box span {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.stack-glyph-box.kind-pdf {
  background: color-mix(in srgb, var(--danger, #ef4444) 8%, var(--surface-2));
  color: var(--danger, #ef4444);
}
.stack-glyph-box.kind-spreadsheet {
  background: color-mix(in srgb, var(--success, #10b981) 8%, var(--surface-2));
  color: var(--success, #10b981);
}
.stack-glyph-box.kind-docx,
.stack-glyph-box.kind-text {
  background: color-mix(in srgb, var(--accent) 8%, var(--surface-2));
  color: var(--accent-ink, var(--accent));
}
.stack-glyph-box.kind-archive,
.stack-glyph-box.kind-folder {
  background: color-mix(in srgb, var(--warning, #f59e0b) 9%, var(--surface-2));
  color: var(--warning, #f59e0b);
}

.stack-card-meta {
  flex: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.stack-card-name {
  font-size: 12px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.stack-card-sub {
  font-size: 10.5px;
  line-height: 1.2;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-stack-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
  font-size: 11px;
  color: var(--text-3);
}

.shelf-stack-hint {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shelf-stack-pager {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.stack-page-btn {
  min-height: 20px;
  padding: 1px 6px;
  border-radius: 5px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 10.5px;
  cursor: pointer;
}

.stack-page-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
  border-color: var(--line-strong);
}

.stack-page-num {
  font-variant-numeric: tabular-nums;
  color: var(--text-2);
}

</style>

<style>
/* ==================== 8 套主题叠卡高对比度适配（非 scoped 块防 Vue :global 后置截断污染根节点） ==================== */
:root[data-theme='crystal'] .file-shelf .shelf-stack-card {
  background: rgba(255, 255, 255, 0.92);
  color: #0f172a;
  border-color: rgba(15, 23, 42, 0.16);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.96),
    0 6px 16px rgba(15, 23, 42, 0.12);
}
:root[data-theme='crystal'] .file-shelf .shelf-stack-card.is-selected {
  background: rgba(224, 242, 254, 0.96);
  border-color: #0284c7;
}
:root[data-theme='crystal'] .file-shelf .stack-card-name { color: #0f172a; }
:root[data-theme='crystal'] .file-shelf .stack-card-sub { color: #475569; }
:root[data-theme='crystal'] .file-shelf .shelf-stack-hint { color: #475569; }
:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .file-shelf .shelf-stack-card {
  background: rgba(22, 28, 42, 0.92);
  color: #f8fafc;
  border-color: rgba(255, 255, 255, 0.24);
}
:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .file-shelf .stack-card-name { color: #f8fafc; }
:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .file-shelf .stack-card-sub,
:root[data-theme='crystal'] :is(
  .island:not(.shape-split)[data-crystal-backdrop-tone='dark'],
  .island.shape-split .is-split-card[data-crystal-backdrop-tone='dark']
) .file-shelf .shelf-stack-hint { color: #cbd5e1; }

:root[data-theme='midnight'] .file-shelf .shelf-stack-card {
  background: #131c2e;
  border-color: rgba(56, 189, 248, 0.28);
}

:root[data-theme='mecha'] .file-shelf .shelf-stack-card,
:root[data-theme='mecha'] .file-shelf .shelf-stack-stage,
:root[data-theme='mecha'] .file-shelf .stack-thumb-box,
:root[data-theme='mecha'] .file-shelf .stack-glyph-box {
  border-radius: 2px;
}
:root[data-theme='mecha'] .file-shelf .shelf-stack-card {
  background: #1b1f29;
  color: #f5f7fa;
  border-color: rgba(245, 158, 11, 0.45);
}

:root[data-theme='pixel'] .file-shelf .shelf-stack-card,
:root[data-theme='pixel'] .file-shelf .shelf-stack-stage,
:root[data-theme='pixel'] .file-shelf .stack-thumb-box,
:root[data-theme='pixel'] .file-shelf .stack-glyph-box,
:root[data-theme='pixel'] .file-shelf .stack-select-chip,
:root[data-theme='pixel'] .file-shelf .stack-ext-badge {
  border-radius: 0;
}
:root[data-theme='pixel'] .file-shelf .shelf-stack-card {
  background: #1c221e;
  color: #f1f5f9;
  border: 2px solid #0f0d1a;
  box-shadow: 2px 2px 0 #0f0d1a;
}
:root[data-theme='pixel'] .file-shelf .stack-card-name { color: #f8fafc; }
:root[data-theme='pixel'] .file-shelf .stack-card-sub { color: #cbd5e1; }

:root[data-theme='blueprint'] .file-shelf .shelf-stack-card,
:root[data-theme='blueprint'] .file-shelf .shelf-stack-stage,
:root[data-theme='blueprint'] .file-shelf .stack-thumb-box,
:root[data-theme='blueprint'] .file-shelf .stack-glyph-box {
  border-radius: 1px;
  border-style: dashed;
}
:root[data-theme='blueprint'] .file-shelf .shelf-stack-card {
  background: #0d2b4e;
  color: #f0f9ff;
  border-color: rgba(125, 211, 252, 0.65);
}
:root[data-theme='blueprint'] .file-shelf .shelf-stack-card.is-selected {
  border-color: #fde047;
}
:root[data-theme='blueprint'] .file-shelf .stack-card-name { color: #f8fafc; }
:root[data-theme='blueprint'] .file-shelf .stack-card-sub { color: #bae6fd; }

:root[data-theme='neon'] .file-shelf .shelf-stack-card {
  background: #160b2b;
  color: #fdf4ff;
  border-color: rgba(255, 43, 214, 0.56);
}
:root[data-theme='neon'] .file-shelf .shelf-stack-card:hover {
  border-color: rgba(0, 240, 255, 0.85);
}
:root[data-theme='neon'] .file-shelf .stack-card-name { color: #fdf4ff; }
:root[data-theme='neon'] .file-shelf .stack-card-sub { color: rgba(224, 247, 255, 0.84); }
</style>
