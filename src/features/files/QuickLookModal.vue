<script setup lang="ts">
/**
 * 网页预览态 Quick Look 居中轻量模态层：
 * - 通过 Teleport 挂到 body，独立居中浮于舞台上方，完全不撑大顶部紧凑灵动岛；
 * - 复用 QuickLookViewer 全格式渲染器与独立内容浅/深色切换，保留浮层唯一关闭按钮。
 */
import { computed, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import { pushToast } from '@/store'
import QuickLookViewer from './QuickLookViewer.vue'
import {
  isCsvFile,
  parseCsvText,
  readStoredReaderTheme,
  writeStoredReaderTheme,
  type QuickLookReaderTheme
} from './filePreviewFormat'
import {
  closeShelfPreview,
  openShelfFileWithSystem,
  openShelfPreview,
  shelf,
  stepQuickLook,
  type QuickLookSavedPayload
} from './shelf'

const visible = computed(() => shelf.quickLookOpen && !!shelf.previewItem)
const readerTheme = ref<QuickLookReaderTheme>(readStoredReaderTheme())
const currentIndex = computed(() => {
  if (!shelf.previewItem) return 0
  const idx = shelf.entries.findIndex(item => item.id === shelf.previewItem?.id)
  return idx >= 0 ? idx : 0
})

function toggleReaderTheme(): void {
  readerTheme.value = readerTheme.value === 'light' ? 'dark' : 'light'
  writeStoredReaderTheme(readerTheme.value)
}

function handleSelectItem(id: string): void {
  const next = shelf.entries.find(item => item.id === id)
  if (next) void openShelfPreview(next)
}

async function handleOpenSystem(): Promise<void> {
  if (!shelf.previewItem) return
  try {
    const notice = await openShelfFileWithSystem(shelf.previewItem)
    if (notice) pushToast(notice, 'info')
  } catch (err) {
    pushToast(String(err), 'error')
  }
}

function handleReveal(): void {
  pushToast('打开所在文件夹请在桌面版中使用', 'info')
}

function handleRetry(): void {
  if (shelf.previewItem) void openShelfPreview(shelf.previewItem)
}

function handleSaved(payload: QuickLookSavedPayload): void {
  if (!shelf.previewItem || shelf.previewItem.id !== payload.id || !shelf.preview) return
  if (isCsvFile(shelf.previewItem.name, shelf.previewItem.isDir)) {
    const sheetName = shelf.preview.sheets?.[0]?.name || shelf.previewItem.name.replace(/\.[^.]+$/, '') || 'Sheet1'
    const parsed = parseCsvText(payload.content, sheetName)
    shelf.preview = {
      ...shelf.preview,
      size: payload.size,
      modifiedMs: payload.modifiedMs,
      text: payload.content,
      sheets: [parsed],
      truncated: parsed.truncated
    }
  } else {
    shelf.preview = {
      ...shelf.preview,
      size: payload.size,
      modifiedMs: payload.modifiedMs,
      text: payload.content,
      truncated: false,
      notice: null
    }
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="visible && shelf.previewItem"
      class="ql-modal-backdrop"
      role="dialog"
      aria-modal="true"
      :aria-label="`快速预览：${shelf.previewItem.name}`"
      @pointerdown.self="closeShelfPreview"
    >
      <div class="ql-modal-dialog" @pointerdown.stop>
        <div class="ql-modal-float-bar">
          <button
            type="button"
            class="ql-modal-theme-btn"
            :title="readerTheme === 'light' ? '将阅读内容切为深色' : '将阅读内容切为浅色'"
            @click="toggleReaderTheme"
          >
            <Icon :name="readerTheme === 'light' ? 'sun' : 'moon'" :size="12" />
            <span>{{ readerTheme === 'light' ? '内容浅色' : '内容深色' }}</span>
          </button>
        </div>
        <QuickLookViewer
          :entries="shelf.entries"
          :item="shelf.previewItem"
          :preview="shelf.preview"
          :loading="shelf.previewLoading"
          :error="shelf.previewError"
          :current-index="currentIndex"
          :total-count="shelf.entries.length"
          :reader-theme="readerTheme"
          :show-close-button="true"
          @close="closeShelfPreview"
          @prev="stepQuickLook(-1)"
          @next="stepQuickLook(1)"
          @select-item="handleSelectItem"
          @saved="handleSaved"
          @open-system="handleOpenSystem"
          @reveal="handleReveal"
          @retry="handleRetry"
        />
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.ql-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 2147482000;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgb(0 0 0 / 0.44);
}

.ql-modal-dialog {
  position: relative;
  width: min(920px, 92vw);
  height: min(680px, 84vh);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ql-modal-float-bar {
  display: flex;
  justify-content: flex-end;
}

.ql-modal-theme-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
}
.ql-modal-theme-btn:hover {
  background: var(--surface-3);
}
</style>
