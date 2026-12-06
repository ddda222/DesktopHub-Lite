<script setup lang="ts">
/**
 * 桌面端独立居中 Quick Look 多格式文件预览窗口：
 * - 由主窗口 `open_quick_look` 唤起并居中显示，与紧凑灵动岛解耦，彻底不撑大灵动岛面板；
 * - 复用 QuickLookViewer 核心组件，支持左右键切换中转文件、Esc 关闭、系统打开与所在位置定位；
 * - 冷启动通过 `quick_look_get_initial` 原子拉取目标条目与完整中转站快照，并实时同步主题与后续切换事件。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import { invokeHost, listenHost, onUiState, readUiState, type UiState } from '@/lib/desktop/desktop'
import { isThemeMode, normalizeThemeMode } from '@/lib/themes'
import { state } from '@/store'
import QuickLookViewer from '@/features/files/QuickLookViewer.vue'
import {
  closeShelfPreview,
  hydrateShelfSnapshot,
  openShelfFileWithSystem,
  openShelfPreview,
  refreshShelf,
  resolveQuickLookTarget,
  shelf,
  stepQuickLook,
  type ShelfItem
} from '@/features/files/shelf'

interface QuickLookInitial {
  targetId: string | null
  entries: ShelfItem[]
  undoCount: number
}

const initializing = ref(true)
const initError = ref('')

let disposed = false
let selectSeq = 0
let stopTheme: (() => void) | undefined
let stopShelf: (() => void) | undefined
let stopSelect: (() => void) | undefined

const currentIndex = computed(() => {
  if (!shelf.previewItem) return 0
  const idx = shelf.entries.findIndex(item => item.id === shelf.previewItem?.id)
  return idx >= 0 ? idx : 0
})

function syncTheme(ui: UiState): void {
  state.settings.theme = isThemeMode(ui.theme) ? ui.theme : normalizeThemeMode(ui.theme)
  state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)
}

function readQueryTarget(): string | null {
  if (typeof location === 'undefined') return null
  const value = new URLSearchParams(location.search).get('ql_target')?.trim()
  return value || null
}

async function selectById(id: string | null, forceRefresh = false): Promise<void> {
  const seq = ++selectSeq
  const cleanId = id?.trim() || null
  const missingTarget = Boolean(cleanId && !shelf.entries.some(item => item.id === cleanId))
  if (forceRefresh || !shelf.entries.length || missingTarget) {
    await refreshShelf()
    if (disposed || seq !== selectSeq) return
  }
  const target = resolveQuickLookTarget(shelf.entries, cleanId)
  if (target) {
    initError.value = ''
    await openShelfPreview(target)
  } else {
    closeShelfPreview()
  }
}

async function handleShelfChanged(): Promise<void> {
  const activeId = shelf.previewItem?.id ?? null
  await refreshShelf()
  if (disposed) return
  if (!shelf.previewItem && shelf.entries.length) {
    const next = resolveQuickLookTarget(shelf.entries, activeId)
    if (next) await openShelfPreview(next)
  }
}

async function handleClose(): Promise<void> {
  try {
    await getCurrentWindow().close()
  } catch (err) {
    shelf.previewError = String(err)
  }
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
  if (shelf.previewItem) {
    void openShelfPreview(shelf.previewItem)
    return
  }
  void bootstrapQuickLook()
}

async function bootstrapQuickLook(): Promise<void> {
  initializing.value = true
  initError.value = ''
  const seqBeforeLoad = selectSeq
  try {
    const initial = await invokeHost<QuickLookInitial>('quick_look_get_initial')
    if (disposed) return
    hydrateShelfSnapshot({ entries: initial.entries, undoCount: initial.undoCount })
    if (selectSeq === seqBeforeLoad) {
      await selectById(initial.targetId ?? readQueryTarget())
    }
  } catch (err) {
    if (disposed) return
    // 兼容降级路径：若原子命令异常，仍尝试回退到单命令拉取目标与列表。
    try {
      const fallbackId = (await invokeHost<string | null>('quick_look_target').catch(() => null)) ?? readQueryTarget()
      if (!disposed && selectSeq === seqBeforeLoad) {
        await selectById(fallbackId, true)
      }
      if (!shelf.previewItem && !shelf.entries.length && shelf.error) {
        initError.value = shelf.error
      }
    } catch {
      initError.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (!disposed) initializing.value = false
  }
}

onMounted(async () => {
  const [themeStop, shelfStop, selectStop] = await Promise.all([
    onUiState(syncTheme).catch(() => undefined),
    listenHost('file-shelf-changed', () => {
      void handleShelfChanged()
    }).catch(() => undefined),
    listenHost<string>('quick-look-select', id => {
      void selectById(id)
    }).catch(() => undefined)
  ])
  if (disposed) {
    themeStop?.()
    shelfStop?.()
    selectStop?.()
    return
  }
  stopTheme = themeStop
  stopShelf = shelfStop
  stopSelect = selectStop

  void readUiState().then(ui => {
    if (!disposed) syncTheme(ui)
  }).catch(() => {})

  await bootstrapQuickLook()
})

onBeforeUnmount(() => {
  disposed = true
  stopTheme?.()
  stopShelf?.()
  stopSelect?.()
  closeShelfPreview()
})
</script>

<template>
  <HubMotionConfig>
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
      <div v-else-if="initializing" class="ql-window-empty" role="status">
        <span class="ql-window-spinner" aria-hidden="true" />
        <p>正在加载文件预览…</p>
      </div>
      <div v-else-if="initError || shelf.error" class="ql-window-empty" role="alert">
        <p>无法读取中转站文件：{{ initError || shelf.error }}</p>
        <div class="ql-window-actions">
          <button type="button" @click="handleRetry">重新加载</button>
          <button type="button" @click="handleClose">关闭窗口</button>
        </div>
      </div>
      <div v-else class="ql-window-empty">
        <p>中转站暂无可预览文件</p>
        <button type="button" @click="handleClose">关闭窗口</button>
      </div>
    </main>
  </HubMotionConfig>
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
  padding: 24px;
  text-align: center;
  font-size: 13px;
  color: var(--text-2);
}

.ql-window-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.ql-window-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--line-strong);
  border-top-color: var(--accent);
  animation: ql-win-spin 0.8s linear infinite;
}

@keyframes ql-win-spin {
  to { transform: rotate(360deg); }
}

.ql-window-empty button {
  padding: 6px 14px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line-strong);
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
}
</style>
