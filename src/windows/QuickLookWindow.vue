<script setup lang="ts">
/**
 * 桌面端自定义无边框独立 Quick Look 多格式文件预览窗口：
 * - 自定义一体化顶栏（decorations: false + data-tauri-drag-region），完全跟随全 8 套应用主题，
 *   保留最小化 / 最大化还原 / 唯一关闭按钮，彻底消除原生黑顶栏与重复关闭按钮；
 * - 支持屏幕置顶（Always on Top 图钉切换）、同窗多文件分屏（单栏 / 左右并排 / 上下分屏 / 四格网格）、
 *   拆出独立多窗口对照观看、预览内容独立浅/深色切换（记忆偏好），以及纯文本/CSV 原路径编辑写回。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig.vue'
import AppLogo from '@/components/AppLogo.vue'
import Icon from '@/components/Icon.vue'
import { invokeHost, listenHost, onUiState, readUiState, type UiState } from '@/lib/desktop/desktop'
import { useWindowCapturePrivacy } from '@/lib/useWindowCapturePrivacy'
import { isThemeMode, normalizeThemeMode } from '@/lib/themes'
import { state } from '@/store'
import QuickLookViewer from '@/features/files/QuickLookViewer.vue'
import {
  buildLayoutPaneIds,
  readStoredReaderTheme,
  writeStoredReaderTheme,
  type FilePreview,
  type QuickLookLayout,
  type QuickLookReaderTheme
} from '@/features/files/filePreviewFormat'
import {
  closeShelfPreview,
  hydrateShelfSnapshot,
  loadShelfPreview,
  openQuickLook,
  openShelfFileWithSystem,
  refreshShelf,
  resolveQuickLookTarget,
  shelf,
  type ShelfItem
} from '@/features/files/shelf'

interface QuickLookInitial {
  targetId: string | null
  entries: ShelfItem[]
  undoCount: number
}

interface PaneState {
  itemId: string | null
  preview: FilePreview | null
  loading: boolean
  error: string
  reqSeq: number
}

const initializing = ref(true)
const initError = ref('')
const alwaysOnTop = ref(false)
const togglingPin = ref(false)
const isMaximized = ref(false)
const {
  globalHidden: globalPrivacyHidden,
  effectiveHidden: capturePrivacyHidden,
  togglingPrivacy,
  privacyTitle,
  privacyAriaLabel,
  syncGlobalFromUi: syncPrivacyFromUi,
  refreshPrivacy,
  togglePrivacy: toggleCapturePrivacy
} = useWindowCapturePrivacy(message => { initError.value = message })
const layout = ref<QuickLookLayout>('single')
const focusedPaneIndex = ref(0)
const readerTheme = ref<QuickLookReaderTheme>(readStoredReaderTheme())
const panes = reactive<PaneState[]>([
  { itemId: null, preview: null, loading: false, error: '', reqSeq: 0 }
])

const LAYOUT_OPTIONS: Array<{ value: QuickLookLayout; label: string; icon: 'layout-single' | 'layout-split-v' | 'layout-split-h' | 'grid' }> = [
  { value: 'single', label: '单栏预览', icon: 'layout-single' },
  { value: 'split-v', label: '左右并排 (2 格)', icon: 'layout-split-v' },
  { value: 'split-h', label: '上下分屏 (2 格)', icon: 'layout-split-h' },
  { value: 'grid-4', label: '四格网格 (2×2)', icon: 'grid' }
]

let disposed = false
let stopTheme: (() => void) | undefined
let stopShelf: (() => void) | undefined
let stopSelect: (() => void) | undefined
let stopResized: (() => void) | undefined

const activePane = computed(() => panes[focusedPaneIndex.value] ?? panes[0] ?? null)
const activeItem = computed(() => findEntry(activePane.value?.itemId ?? null))

const windowHeading = computed(() => {
  if (panes.length > 1) {
    return `多文件对照 · ${panes.length} 格`
  }
  return activeItem.value ? activeItem.value.name : '快速预览'
})

function findEntry(id: string | null): ShelfItem | null {
  if (!id) return null
  return shelf.entries.find(item => item.id === id) ?? null
}

function indexOfEntry(id: string | null): number {
  if (!id) return 0
  const idx = shelf.entries.findIndex(item => item.id === id)
  return idx >= 0 ? idx : 0
}

function syncTheme(ui: UiState): void {
  state.settings.theme = isThemeMode(ui.theme) ? ui.theme : normalizeThemeMode(ui.theme)
  state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)
  syncPrivacyFromUi(ui)
}

function readQueryTarget(): string | null {
  if (typeof location === 'undefined') return null
  const value = new URLSearchParams(location.search).get('ql_target')?.trim()
  return value || null
}

async function loadPane(paneIndex: number, itemId: string | null): Promise<void> {
  const pane = panes[paneIndex]
  if (!pane) return
  const seq = ++pane.reqSeq
  pane.itemId = itemId
  pane.error = ''
  if (!itemId) {
    pane.preview = null
    pane.loading = false
    return
  }
  const entry = findEntry(itemId)
  if (!entry) {
    pane.preview = null
    pane.loading = false
    pane.error = '该中转文件已移除'
    return
  }
  pane.loading = true
  try {
    const preview = await loadShelfPreview(entry)
    if (disposed || pane.reqSeq !== seq) return
    pane.preview = preview
  } catch (err) {
    if (disposed || pane.reqSeq !== seq) return
    pane.preview = null
    pane.error = err instanceof Error ? err.message : String(err)
  } finally {
    if (!disposed && pane.reqSeq === seq) {
      pane.loading = false
    }
  }
}

async function applyLayout(nextLayout: QuickLookLayout, preferredFirstId?: string | null): Promise<void> {
  layout.value = nextLayout
  const entryIds = shelf.entries.map(item => item.id)
  const currentIds = panes.map(pane => pane.itemId)
  const nextIds = buildLayoutPaneIds(entryIds, preferredFirstId ?? activePane.value?.itemId ?? null, nextLayout, currentIds)

  if (focusedPaneIndex.value >= nextIds.length) {
    focusedPaneIndex.value = 0
  }

  // 调整 panes 数量，尽量复用已加载的格子避免闪烁
  while (panes.length > nextIds.length) {
    panes.pop()
  }
  while (panes.length < nextIds.length) {
    panes.push({ itemId: null, preview: null, loading: false, error: '', reqSeq: 0 })
  }

  const jobs: Array<Promise<void>> = []
  nextIds.forEach((id, idx) => {
    const pane = panes[idx]
    if (!pane) return
    if (pane.itemId !== id || (!pane.preview && !pane.loading && id)) {
      jobs.push(loadPane(idx, id))
    }
  })
  await Promise.all(jobs)
}

async function selectForFocusedPane(id: string | null, forceRefresh = false): Promise<void> {
  const cleanId = id?.trim() || null
  const missingTarget = Boolean(cleanId && !shelf.entries.some(item => item.id === cleanId))
  if (forceRefresh || !shelf.entries.length || missingTarget) {
    await refreshShelf()
    if (disposed) return
  }
  const target = resolveQuickLookTarget(shelf.entries, cleanId)
  if (!target) {
    panes.forEach(p => {
      p.itemId = null
      p.preview = null
      p.loading = false
      p.error = ''
    })
    return
  }
  initError.value = ''
  const targetIdx = focusedPaneIndex.value < panes.length ? focusedPaneIndex.value : 0
  await loadPane(targetIdx, target.id)
}

async function handleShelfChanged(): Promise<void> {
  await refreshShelf()
  if (disposed) return
  const validIds = new Set(shelf.entries.map(item => item.id))
  const jobs: Array<Promise<void>> = []
  panes.forEach((pane, idx) => {
    if (!pane.itemId || !validIds.has(pane.itemId)) {
      const fallback = resolveQuickLookTarget(shelf.entries, pane.itemId)
      jobs.push(loadPane(idx, fallback?.id ?? null))
    }
  })
  await Promise.all(jobs)
}

function handlePaneSaved(savedId: string): void {
  // 同一窗口若多个分屏格打开了同一文件，保存后同步全部刷新
  panes.forEach((pane, idx) => {
    if (pane.itemId === savedId) {
      void loadPane(idx, savedId)
    }
  })
}

function stepPane(paneIndex: number, delta: 1 | -1): void {
  const pane = panes[paneIndex]
  if (!pane || !shelf.entries.length) return
  const curIdx = indexOfEntry(pane.itemId)
  const nextIdx = (curIdx + delta + shelf.entries.length) % shelf.entries.length
  const nextItem = shelf.entries[nextIdx]
  if (nextItem) {
    void loadPane(paneIndex, nextItem.id)
  }
}

function toggleReaderTheme(): void {
  readerTheme.value = readerTheme.value === 'light' ? 'dark' : 'light'
  writeStoredReaderTheme(readerTheme.value)
}

async function toggleAlwaysOnTop(): Promise<void> {
  if (togglingPin.value) return
  togglingPin.value = true
  const next = !alwaysOnTop.value
  try {
    try {
      await getCurrentWindow().setAlwaysOnTop(next)
    } catch {
      await invokeHost('set_quick_look_always_on_top', { alwaysOnTop: next })
    }
    alwaysOnTop.value = next
  } catch (err) {
    initError.value = String(err)
  } finally {
    togglingPin.value = false
  }
}

async function handleOpenNewWindow(): Promise<void> {
  const target = activeItem.value ?? shelf.entries[0]
  if (!target) return
  await openQuickLook(target, { newWindow: true })
}

async function handleMinimize(): Promise<void> {
  try {
    await getCurrentWindow().minimize()
  } catch (err) {
    initError.value = String(err)
  }
}

async function handleToggleMaximize(): Promise<void> {
  try {
    const win = getCurrentWindow()
    await win.toggleMaximize()
    isMaximized.value = await win.isMaximized()
  } catch (err) {
    initError.value = String(err)
  }
}

async function handleClose(): Promise<void> {
  try {
    await getCurrentWindow().close()
  } catch (err) {
    initError.value = String(err)
  }
}

async function handleOpenSystem(item: ShelfItem): Promise<void> {
  try {
    await openShelfFileWithSystem(item)
  } catch (err) {
    initError.value = String(err)
  }
}

async function handleReveal(item: ShelfItem): Promise<void> {
  try {
    await invokeHost('reveal_shelf_file', { id: item.id })
  } catch (err) {
    initError.value = String(err)
  }
}

async function bootstrapQuickLook(): Promise<void> {
  initializing.value = true
  initError.value = ''
  try {
    const initial = await invokeHost<QuickLookInitial>('quick_look_get_initial')
    if (disposed) return
    hydrateShelfSnapshot({ entries: initial.entries, undoCount: initial.undoCount })
    await applyLayout('single', initial.targetId ?? readQueryTarget())
  } catch (err) {
    if (disposed) return
    try {
      const fallbackId = (await invokeHost<string | null>('quick_look_target').catch(() => null)) ?? readQueryTarget()
      await selectForFocusedPane(fallbackId, true)
      if (!activeItem.value && !shelf.entries.length && shelf.error) {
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
  const win = getCurrentWindow()
  const [themeStop, shelfStop, selectStop, resizedStop] = await Promise.all([
    onUiState(syncTheme).catch(() => undefined),
    listenHost('file-shelf-changed', () => {
      void handleShelfChanged()
    }).catch(() => undefined),
    listenHost<string>('quick-look-select', id => {
      void selectForFocusedPane(id)
    }).catch(() => undefined),
    win.onResized(() => {
      void win.isMaximized().then(v => {
        if (!disposed) isMaximized.value = v
      }).catch(() => {})
    }).catch(() => undefined)
  ])
  if (disposed) {
    themeStop?.()
    shelfStop?.()
    selectStop?.()
    resizedStop?.()
    return
  }
  stopTheme = themeStop
  stopShelf = shelfStop
  stopSelect = selectStop
  stopResized = resizedStop

  void Promise.all([
    readUiState().then(ui => { if (!disposed) syncTheme(ui) }).catch(() => {}),
    refreshPrivacy().catch(() => {}),
    win.isMaximized().then(v => { if (!disposed) isMaximized.value = v }).catch(() => {}),
    win.isAlwaysOnTop().then(v => { if (!disposed) alwaysOnTop.value = v }).catch(() => {})
  ])

  await bootstrapQuickLook()
})

onBeforeUnmount(() => {
  disposed = true
  stopTheme?.()
  stopShelf?.()
  stopSelect?.()
  stopResized?.()
  closeShelfPreview()
})
</script>

<template>
  <HubMotionConfig>
    <main class="ql-window-root">
      <!-- 自定义无边框一体化顶栏：完全跟随 8 套应用主题，右上角仅保留唯一关闭按钮 -->
      <header class="ql-chrome" @dblclick.self="handleToggleMaximize">
        <div
          class="ql-chrome-drag"
          data-tauri-drag-region
          @dblclick="handleToggleMaximize"
        >
          <span class="ql-chrome-mark" aria-hidden="true">
            <AppLogo :size="19" />
          </span>
          <span class="ql-chrome-title" data-tauri-drag-region :title="windowHeading">{{ windowHeading }}</span>
          <span v-if="alwaysOnTop" class="ql-pin-badge" data-tauri-drag-region>已置顶</span>
          <span
            v-if="capturePrivacyHidden"
            class="ql-privacy-badge"
            data-tauri-drag-region
            :title="privacyTitle"
          >{{ globalPrivacyHidden ? '全局隐身中' : '隐身中' }}</span>
        </div>

        <div class="ql-chrome-tools">
          <!-- 同窗多文件分屏布局切换 -->
          <div class="ql-layout-group" role="group" aria-label="分屏排列布局">
            <button
              v-for="opt in LAYOUT_OPTIONS"
              :key="opt.value"
              type="button"
              class="ql-chrome-btn"
              :class="{ 'is-active': layout === opt.value }"
              :title="opt.label"
              :aria-label="opt.label"
              :aria-pressed="layout === opt.value"
              @click="applyLayout(opt.value)"
            >
              <Icon :name="opt.icon" :size="13" />
            </button>
          </div>

          <!-- 预览内容区独立深/浅色切换 -->
          <button
            type="button"
            class="ql-chrome-btn ql-chrome-text-btn"
            :title="readerTheme === 'light' ? '当前阅读区：浅色纸感（点击切换为深色护眼）' : '当前阅读区：深色护眼（点击切换为浅色纸感）'"
            :aria-label="readerTheme === 'light' ? '将阅读内容切为深色' : '将阅读内容切为浅色'"
            @click="toggleReaderTheme"
          >
            <Icon :name="readerTheme === 'light' ? 'sun' : 'moon'" :size="13" />
            <span>{{ readerTheme === 'light' ? '内容浅色' : '内容深色' }}</span>
          </button>

          <!-- 拆出独立新窗口（多开对照） -->
          <button
            type="button"
            class="ql-chrome-btn ql-chrome-text-btn"
            :disabled="!shelf.entries.length"
            title="在新的独立 Quick Look 窗口中打开当前文件（可各自置顶拖动对照）"
            aria-label="新窗口打开"
            @click="handleOpenNewWindow"
          >
            <Icon name="window-new" :size="13" />
            <span>新窗口</span>
          </button>

          <!-- 会议/录屏隐身（单窗级 WDA_EXCLUDEFROMCAPTURE，全局开启时自动联动高亮） -->
          <button
            type="button"
            class="ql-chrome-btn ql-privacy-btn"
            :class="{ 'is-hidden-capture': capturePrivacyHidden, 'is-global-locked': globalPrivacyHidden }"
            :disabled="togglingPrivacy"
            :title="privacyTitle"
            :aria-label="privacyAriaLabel"
            :aria-pressed="capturePrivacyHidden"
            @click="toggleCapturePrivacy"
          >
            <Icon name="eye-off" :size="13" />
          </button>

          <!-- 钉在屏幕上（Always on Top 置顶切换） -->
          <button
            type="button"
            class="ql-chrome-btn ql-pin-btn"
            :class="{ 'is-pinned': alwaysOnTop }"
            :disabled="togglingPin"
            :title="alwaysOnTop ? '取消窗口置顶' : '将预览窗口钉在屏幕最前（Always on Top）'"
            :aria-label="alwaysOnTop ? '取消置顶' : '钉在屏幕上'"
            :aria-pressed="alwaysOnTop"
            @click="toggleAlwaysOnTop"
          >
            <Icon name="pin" :size="13" />
          </button>
        </div>

        <!-- 原生质感窗口控制三键（全窗唯一关闭按钮） -->
        <div class="ql-win-controls" role="group" aria-label="窗口控制">
          <button type="button" class="ql-win-btn" title="最小化" aria-label="最小化窗口" @click="handleMinimize">
            <Icon name="minimize" :size="13" />
          </button>
          <button
            type="button"
            class="ql-win-btn"
            :title="isMaximized ? '还原窗口' : '最大化'"
            :aria-label="isMaximized ? '还原窗口' : '最大化窗口'"
            @click="handleToggleMaximize"
          >
            <Icon :name="isMaximized ? 'restore' : 'maximize'" :size="12" />
          </button>
          <button
            type="button"
            class="ql-win-btn ql-win-close"
            title="关闭窗口 (Esc)"
            aria-label="关闭窗口"
            @click="handleClose"
          >
            <Icon name="close" :size="13" />
          </button>
        </div>
      </header>

      <!-- 主体舞台：单栏 / 左右并排 / 上下分屏 / 四格网格 -->
      <div class="ql-window-body">
        <div v-if="initializing" class="ql-window-empty" role="status">
          <span class="ql-window-spinner" aria-hidden="true" />
          <p>正在加载文件预览…</p>
        </div>
        <div v-else-if="(initError || shelf.error) && !shelf.entries.length" class="ql-window-empty" role="alert">
          <p>无法读取中转站文件：{{ initError || shelf.error }}</p>
          <div class="ql-window-actions">
            <button type="button" @click="bootstrapQuickLook">重新加载</button>
            <button type="button" @click="handleClose">关闭窗口</button>
          </div>
        </div>
        <div v-else-if="!shelf.entries.length" class="ql-window-empty">
          <p>中转站暂无可预览文件</p>
          <button type="button" @click="handleClose">关闭窗口</button>
        </div>
        <div v-else class="ql-pane-grid" :class="`layout-${layout}`">
          <div
            v-for="(pane, idx) in panes"
            :key="idx"
            class="ql-pane-slot"
          >
            <QuickLookViewer
              v-if="findEntry(pane.itemId)"
              :standalone="layout === 'single'"
              :compact="layout !== 'single'"
              :show-close-button="false"
              :reader-theme="readerTheme"
              :entries="shelf.entries"
              :item="findEntry(pane.itemId)!"
              :preview="pane.preview"
              :loading="pane.loading"
              :error="pane.error"
              :current-index="indexOfEntry(pane.itemId)"
              :total-count="shelf.entries.length"
              :focused="focusedPaneIndex === idx"
              @focus-pane="focusedPaneIndex = idx"
              @close="handleClose"
              @prev="stepPane(idx, -1)"
              @next="stepPane(idx, 1)"
              @select-item="nextId => loadPane(idx, nextId)"
              @saved="handlePaneSaved"
              @open-system="handleOpenSystem(findEntry(pane.itemId)!)"
              @reveal="handleReveal(findEntry(pane.itemId)!)"
              @retry="loadPane(idx, pane.itemId)"
            />
            <div v-else class="ql-window-empty">
              <p>请选择中转文件预览</p>
            </div>
          </div>
        </div>
      </div>
    </main>
  </HubMotionConfig>
</template>

<style scoped>
.ql-window-root {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line-strong);
  box-sizing: border-box;
}

.ql-chrome {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 38px;
  padding: 0 4px 0 12px;
  background: var(--surface-2);
  border-bottom: 1px solid var(--line);
  user-select: none;
}

.ql-chrome-drag {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  height: 100%;
  cursor: default;
}

.ql-chrome-mark {
  flex: none;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  border-radius: var(--r-chip, 6px);
  background: transparent;
  pointer-events: none;
}

.ql-chrome-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ql-pin-badge,
.ql-privacy-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent-weak);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  color: var(--accent);
  font-size: 10px;
  font-weight: 650;
}
.ql-privacy-badge {
  background: color-mix(in srgb, var(--success, #16a34a) 16%, transparent);
  border-color: color-mix(in srgb, var(--success, #16a34a) 45%, var(--line));
  color: var(--success, #16a34a);
}

.ql-chrome-tools {
  flex: none;
  display: flex;
  align-items: center;
  gap: 5px;
}

.ql-layout-group {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line);
  background: var(--surface);
}

.ql-chrome-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  min-width: 24px;
  padding: 0 5px;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ql-chrome-text-btn,
.ql-pin-btn,
.ql-privacy-btn {
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border-color: var(--line);
  background: var(--surface);
}
.ql-pin-btn,
.ql-privacy-btn {
  width: 28px;
  padding: 0;
}

.ql-chrome-btn:hover:not(:disabled) {
  background: var(--hover);
  color: var(--text);
}

.ql-chrome-btn.is-active {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line));
  color: var(--accent);
  font-weight: 650;
}

.ql-pin-btn.is-pinned {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text, #fff);
}
.ql-pin-btn.is-pinned:hover:not(:disabled) {
  background: var(--accent-hover, var(--accent));
  color: var(--accent-text, #fff);
}
.ql-privacy-btn.is-hidden-capture {
  background: color-mix(in srgb, var(--success, #16a34a) 20%, var(--surface));
  border-color: color-mix(in srgb, var(--success, #16a34a) 62%, var(--line));
  color: var(--success, #16a34a);
}
.ql-privacy-btn.is-hidden-capture:hover:not(:disabled) {
  background: color-mix(in srgb, var(--success, #16a34a) 28%, var(--surface));
  color: var(--success, #16a34a);
}
.ql-privacy-btn.is-global-locked {
  cursor: default;
}

.ql-chrome-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.ql-win-controls {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  margin-left: 4px;
  padding-left: 6px;
  border-left: 1px solid var(--line);
}

.ql-win-btn {
  display: grid;
  place-items: center;
  width: 32px;
  height: 28px;
  border-radius: var(--r-chip, 6px);
  border: 0;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.ql-win-btn:hover {
  background: var(--hover);
  color: var(--text);
}

.ql-win-close:hover {
  background: var(--danger, #e11d48);
  color: #ffffff;
}

.ql-window-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.ql-pane-grid {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  gap: 2px;
  background: var(--line);
}
.ql-pane-grid.layout-single {
  grid-template-columns: 1fr;
  grid-template-rows: 1fr;
  gap: 0;
  background: transparent;
}
.ql-pane-grid.layout-split-v {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: minmax(0, 1fr);
}
.ql-pane-grid.layout-split-h {
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: repeat(2, minmax(0, 1fr));
}
.ql-pane-grid.layout-grid-4 {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-template-rows: repeat(2, minmax(0, 1fr));
}

.ql-pane-slot {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--surface);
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
