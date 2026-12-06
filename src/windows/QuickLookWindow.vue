<script setup lang="ts">
/**
 * 桌面端独立居中 Quick Look 多格式文件预览窗口：
 * - 由主窗口 `open_quick_look` 唤起并居中显示，与紧凑灵动岛解耦，彻底不撑大灵动岛面板；
 * - 复用 QuickLookViewer 核心组件，支持左右键切换中转文件、Esc 关闭、系统打开与所在位置定位。
 */
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import QuickLookViewer from '@/features/files/QuickLookViewer.vue'
import {
  openShelfFileWithSystem,
  openShelfPreview,
  refreshShelf,
  shelf,
  stepQuickLook,
  subscribeShelf
} from '@/features/files/shelf'

let stopShelf: (() => void) | undefined
let stopSelect: (() => void) | undefined

const currentIndex = computed(() => {
  if (!shelf.previewItem) return 0
  const idx = shelf.entries.findIndex(item => item.id === shelf.previewItem?.id)
  return idx >= 0 ? idx : 0
})

async function selectById(id: string | null): Promise<void> {
  if (!shelf.entries.length) await refreshShelf()
  const target = (id ? shelf.entries.find(item => item.id === id) : null) ?? shelf.entries[0] ?? null
  if (target) {
    await openShelfPreview(target)
  }
}

async function handleClose(): Promise<void> {
  await getCurrentWindow().close()
}

async function handleOpenSystem(): Promise<void> {
  if (!shelf.previewItem) return
  try {
    await openShelfFileWithSystem(shelf.previewItem)
  } catch (err) {
    shelf.previewError = String(err)
  }
}

async function handleReveal(): Promise<void> {
  if (!shelf.previewItem) return
  try {
    await invokeHost('reveal_shelf_file', { id: shelf.previewItem.id })
  } catch (err) {
    shelf.previewError = String(err)
  }
}

function handleRetry(): void {
  if (shelf.previewItem) void openShelfPreview(shelf.previewItem)
}

onMounted(async () => {
  stopShelf = await subscribeShelf()
  stopSelect = await listenHost<string>('quick-look-select', id => {
    void selectById(id)
  })
  const initialId = await invokeHost<string | null>('quick_look_target').catch(() => null)
  await selectById(initialId)
})

onBeforeUnmount(() => {
  stopShelf?.()
  stopSelect?.()
})
</script>

<template>
  <main class="ql-window-root">
    <QuickLookViewer
      v-if="shelf.previewItem"
      standalone
      :item="shelf.previewItem"
      :preview="shelf.preview"
      :loading="shelf.previewLoading"
      :error="shelf.previewError"
      :current-index="currentIndex"
      :total-count="shelf.entries.length"
      @close="handleClose"
      @prev="stepQuickLook(-1)"
      @next="stepQuickLook(1)"
      @open-system="handleOpenSystem"
      @reveal="handleReveal"
      @retry="handleRetry"
    />
    <div v-else class="ql-window-empty">
      <p>中转站暂无可预览文件</p>
      <button type="button" @click="handleClose">关闭窗口</button>
    </div>
  </main>
</template>

<style scoped>
.ql-window-root {
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: var(--surface);
  color: var(--text);
}

.ql-window-empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  font-size: 13px;
  color: var(--text-2);
}

.ql-window-empty button {
  padding: 6px 14px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
}
</style>
