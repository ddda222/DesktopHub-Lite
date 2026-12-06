<script setup lang="ts">
/**
 * 网页预览态 Quick Look 居中轻量模态层：
 * - 通过 Teleport 挂到 body，独立居中浮于舞台上方，完全不撑大顶部紧凑灵动岛；
 * - 复用 QuickLookViewer 全格式渲染器，点击遮罩或按 Esc 立即关闭。
 */
import { computed } from 'vue'
import { pushToast } from '@/store'
import QuickLookViewer from './QuickLookViewer.vue'
import {
  closeShelfPreview,
  openShelfFileWithSystem,
  openShelfPreview,
  shelf,
  stepQuickLook
} from './shelf'

const visible = computed(() => shelf.quickLookOpen && !!shelf.previewItem)
const currentIndex = computed(() => {
  if (!shelf.previewItem) return 0
  const idx = shelf.entries.findIndex(item => item.id === shelf.previewItem?.id)
  return idx >= 0 ? idx : 0
})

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
        <QuickLookViewer
          :item="shelf.previewItem"
          :preview="shelf.preview"
          :loading="shelf.previewLoading"
          :error="shelf.previewError"
          :current-index="currentIndex"
          :total-count="shelf.entries.length"
          @close="closeShelfPreview"
          @prev="stepQuickLook(-1)"
          @next="stepQuickLook(1)"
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
  width: min(920px, 92vw);
  height: min(680px, 84vh);
  display: flex;
  flex-direction: column;
}
</style>
