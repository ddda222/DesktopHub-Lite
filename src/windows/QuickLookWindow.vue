<script setup lang="ts">
/**
 * 桌面端自定义无边框独立 Quick Look 多格式文件预览窗口：
 * - 自定义一体化顶栏（decorations: false + data-tauri-drag-region），完全跟随全 8 套应用主题，
 *   保留最小化 / 最大化还原 / 唯一关闭按钮，彻底消除原生黑顶栏与重复关闭按钮；
 * - 支持屏幕置顶（Always on Top 图钉切换）、同窗多文件分屏（单栏 / 左右并排 / 上下分屏 / 四格网格）、
 *   拆出独立多窗口对照观看、预览内容独立浅/深色切换（记忆偏好），以及纯文本/CSV 原路径编辑写回。
 */
import { computed, onBeforeMount, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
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
  isCsvFile,
  parseCsvText,
  readStoredReaderTheme,
  writeStoredReaderTheme,
  type FilePreview,
  type QuickLookLayout,
  type QuickLookReaderTheme
} from '@/features/files/filePreviewFormat'
import {
  closeShelfPreview,
  desktopFilesToShelfItems,
  hydrateShelfSnapshot,
  loadShelfPreview,
  openQuickLook,
  openShelfFileWithSystem,
  refreshShelf,
  resolveQuickLookTarget,
  revealQuickLookFile,
  shelf,
  type DesktopFileLike,
  type QuickLookSavedPayload,
  type QuickLookSource,
  type ShelfItem
} from '@/features/files/shelf'

interface QuickLookInitial {
  source?: QuickLookSource
  targetId: string | null
  entries: ShelfItem[]
  undoCount: number
}

interface QuickLookFileSavedEvent {
  id: string
  path: string
  size: number
  modifiedMs: number | null
}

type PendingGuardAction =
  | { kind: 'close'; dirtyPaneIndices: number[] }
  | { kind: 'layout'; nextLayout: QuickLookLayout; preferredFirstId?: string | null; dirtyPaneIndices: number[] }
  | { kind: 'select'; paneIndex: number; itemId: string | null; forceRefresh?: boolean; dirtyPaneIndices: number[] }
  | { kind: 'step'; paneIndex: number; delta: 1 | -1; dirtyPaneIndices: number[] }

interface PaneState {
  itemId: string | null
  preview: FilePreview | null
  loading: boolean
  error: string
  reqSeq: number
}

const initializing = ref(true)
const initError = ref('')
const windowSource = ref<QuickLookSource>(readQuerySource())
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
const pendingGuard = ref<PendingGuardAction | null>(null)
const guardBusy = ref(false)
const paneDirtyMap = reactive<Record<number, boolean>>({})
const viewerRefs = new Map<number, InstanceType<typeof QuickLookViewer>>()

const LAYOUT_OPTIONS: Array<{ value: QuickLookLayout; label: string; icon: 'layout-single' | 'layout-split-v' | 'layout-split-h' | 'grid' }> = [
  { value: 'single', label: '单栏预览', icon: 'layout-single' },
  { value: 'split-v', label: '左右并排 (2 格)', icon: 'layout-split-v' },
  { value: 'split-h', label: '上下分屏 (2 格)', icon: 'layout-split-h' },
  { value: 'grid-4', label: '四格网格 (2×2)', icon: 'grid' }
]

let disposed = false
let closing = false
let stopTheme: (() => void) | undefined
let stopShelf: (() => void) | undefined
let stopSelect: (() => void) | undefined
let stopFileSaved: (() => void) | undefined
let stopResized: (() => void) | undefined
let stopCloseRequested: (() => void) | undefined

function bindViewerRef(idx: number, el: unknown): void {
  if (el && typeof el === 'object') {
    viewerRefs.set(idx, el as InstanceType<typeof QuickLookViewer>)
  } else {
    viewerRefs.delete(idx)
    delete paneDirtyMap[idx]
  }
}

function isPaneDirty(idx: number): boolean {
  const viewer = viewerRefs.get(idx)
  if (viewer && typeof viewer.hasDirtyChanges === 'boolean') {
    return viewer.hasDirtyChanges
  }
  return Boolean(paneDirtyMap[idx])
}

function isPaneEditing(idx: number): boolean {
  const viewer = viewerRefs.get(idx)
  return Boolean(viewer && viewer.isEditing)
}

function getAllDirtyPaneIndices(): number[] {
  const indices: number[] = []
  for (let i = 0; i < panes.length; i += 1) {
    if (isPaneDirty(i)) indices.push(i)
  }
  return indices
}

const pendingGuardSummary = computed(() => {
  const g = pendingGuard.value
  if (!g) return ''
  const names = g.dirtyPaneIndices
    .map(i => findEntry(panes[i]?.itemId ?? null)?.name)
    .filter((v): v is string => Boolean(v))
  const label = names.length ? `「${names.join('、')}」` : `${g.dirtyPaneIndices.length} 个窗格`
  if (g.kind === 'close') return `${label} 有未保存修改，关闭前是否保存？`
  if (g.kind === 'layout') return `切换布局将关闭或替换含未保存修改的 ${label}：`
  return `${label} 有未保存修改，切换文件前是否保存？`
})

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

function readQuerySource(): QuickLookSource {
  if (typeof location === 'undefined') return 'shelf'
  return new URLSearchParams(location.search).get('ql_source') === 'desktop' ? 'desktop' : 'shelf'
}

function tagEntriesWithSource(entries: ShelfItem[], source: QuickLookSource): ShelfItem[] {
  return entries.map(item => ({ ...item, source }))
}

async function refreshCurrentEntries(): Promise<void> {
  if (windowSource.value === 'desktop') {
    const list = await invokeHost<DesktopFileLike[]>('list_desktop_files')
    hydrateShelfSnapshot({
      entries: desktopFilesToShelfItems(Array.isArray(list) ? list : []),
      undoCount: 0
    })
    return
  }
  await refreshShelf()
}

function readQueryTarget(): string | null {
  if (typeof location === 'undefined') return null
  const value = new URLSearchParams(location.search).get('ql_target')?.trim()
  return value || null
}

async function loadPane(
  paneIndex: number,
  itemId: string | null,
  options?: { silent?: boolean }
): Promise<void> {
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
  if (!options?.silent || !pane.preview) {
    pane.loading = true
  }
  try {
    const preview = await loadShelfPreview(entry)
    if (disposed || pane.reqSeq !== seq) return
    pane.preview = preview
  } catch (err) {
    if (disposed || pane.reqSeq !== seq) return
    if (!options?.silent) {
      pane.preview = null
    }
    pane.error = err instanceof Error ? err.message : String(err)
  } finally {
    if (!disposed && pane.reqSeq === seq) {
      pane.loading = false
    }
  }
}

async function applyLayoutInternal(nextLayout: QuickLookLayout, preferredFirstId?: string | null): Promise<void> {
  layout.value = nextLayout
  const entryIds = shelf.entries.map(item => item.id)
  const currentIds = panes.map(pane => pane.itemId)
  const nextIds = buildLayoutPaneIds(entryIds, preferredFirstId ?? activePane.value?.itemId ?? null, nextLayout, currentIds)

  if (focusedPaneIndex.value >= nextIds.length) {
    focusedPaneIndex.value = 0
  }

  // 调整 panes 数量，尽量复用已加载的格子避免闪烁
  while (panes.length > nextIds.length) {
    const removedIdx = panes.length - 1
    delete paneDirtyMap[removedIdx]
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

async function applyLayout(nextLayout: QuickLookLayout, preferredFirstId?: string | null, bypassGuard = false): Promise<void> {
  if (!bypassGuard) {
    const entryIds = shelf.entries.map(item => item.id)
    const currentIds = panes.map(pane => pane.itemId)
    const nextIds = buildLayoutPaneIds(entryIds, preferredFirstId ?? activePane.value?.itemId ?? null, nextLayout, currentIds)
    const affectedDirty: number[] = []
    panes.forEach((pane, idx) => {
      if (!isPaneDirty(idx)) return
      if (idx >= nextIds.length || nextIds[idx] !== pane.itemId) {
        affectedDirty.push(idx)
      }
    })
    if (affectedDirty.length > 0) {
      pendingGuard.value = {
        kind: 'layout',
        nextLayout,
        preferredFirstId,
        dirtyPaneIndices: affectedDirty
      }
      return
    }
  }
  await applyLayoutInternal(nextLayout, preferredFirstId)
}

async function selectForFocusedPaneInternal(
  paneIndex: number,
  id: string | null,
  forceRefresh = false
): Promise<void> {
  const cleanId = id?.trim() || null
  const missingTarget = Boolean(cleanId && !shelf.entries.some(item => item.id === cleanId))
  if (forceRefresh || !shelf.entries.length || missingTarget) {
    await refreshCurrentEntries()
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
  const targetIdx = paneIndex < panes.length ? paneIndex : 0
  await loadPane(targetIdx, target.id)
}

async function selectForFocusedPane(id: string | null, forceRefresh = false, bypassGuard = false): Promise<void> {
  const targetIdx = focusedPaneIndex.value < panes.length ? focusedPaneIndex.value : 0
  const currentId = panes[targetIdx]?.itemId ?? null
  if (!bypassGuard && isPaneDirty(targetIdx) && id?.trim() !== currentId) {
    pendingGuard.value = {
      kind: 'select',
      paneIndex: targetIdx,
      itemId: id,
      forceRefresh,
      dirtyPaneIndices: [targetIdx]
    }
    return
  }
  await selectForFocusedPaneInternal(targetIdx, id, forceRefresh)
}

async function handleShelfChanged(): Promise<void> {
  // 桌面文件来源的独立预览窗不响应中转站列表变化，避免列表互相串扰
  if (windowSource.value !== 'shelf') return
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

function handlePaneSaved(sourcePaneIdx: number, payload: QuickLookSavedPayload): void {
  // 当前保存窗格原位静默更新预览元数据与正文，绝不置 loading=true 卸载重建编辑器导致丢失光标与焦点
  const sourcePane = panes[sourcePaneIdx]
  if (sourcePane && sourcePane.itemId === payload.id && sourcePane.preview) {
    const entry = findEntry(payload.id)
    if (entry && isCsvFile(entry.name, entry.isDir)) {
      const sheetName = sourcePane.preview.sheets?.[0]?.name || entry.name.replace(/\.[^.]+$/, '') || 'Sheet1'
      const parsed = parseCsvText(payload.content, sheetName)
      sourcePane.preview = {
        ...sourcePane.preview,
        size: payload.size,
        modifiedMs: payload.modifiedMs,
        text: payload.content,
        sheets: [parsed],
        truncated: parsed.truncated
      }
    } else {
      sourcePane.preview = {
        ...sourcePane.preview,
        size: payload.size,
        modifiedMs: payload.modifiedMs,
        text: payload.content,
        truncated: false,
        notice: null
      }
    }
  }
  // 同一窗口的其他分屏格若打开了同一文件且处于非脏预览态，则静默刷新
  panes.forEach((pane, idx) => {
    if (idx === sourcePaneIdx) return
    if (pane.itemId === payload.id && !isPaneEditing(idx) && !isPaneDirty(idx)) {
      void loadPane(idx, payload.id, { silent: true })
    }
  })
}

function handleCrossWindowFileSaved(evt: QuickLookFileSavedEvent): void {
  panes.forEach((pane, idx) => {
    if (!pane.itemId) return
    const entry = findEntry(pane.itemId)
    const matched = pane.itemId === evt.id || (entry?.path && entry.path === evt.path)
    if (!matched) return
    // 仅刷新处于非脏只读预览态的窗格，绝不打断正在编辑的窗格
    if (isPaneEditing(idx) || isPaneDirty(idx)) return
    if (pane.preview?.modifiedMs != null && evt.modifiedMs != null && pane.preview.modifiedMs === evt.modifiedMs) {
      return
    }
    void loadPane(idx, pane.itemId, { silent: true })
  })
}

function stepPane(paneIndex: number, delta: 1 | -1, bypassGuard = false): void {
  const pane = panes[paneIndex]
  if (!pane || !shelf.entries.length) return
  if (!bypassGuard && isPaneDirty(paneIndex)) {
    pendingGuard.value = {
      kind: 'step',
      paneIndex,
      delta,
      dirtyPaneIndices: [paneIndex]
    }
    return
  }
  const curIdx = indexOfEntry(pane.itemId)
  const nextIdx = (curIdx + delta + shelf.entries.length) % shelf.entries.length
  const nextItem = shelf.entries[nextIdx]
  if (nextItem) {
    void loadPane(paneIndex, nextItem.id)
  }
}

async function executePendingGuardAction(action: PendingGuardAction): Promise<void> {
  if (action.kind === 'close') {
    await forceCloseWindow()
    return
  }
  if (action.kind === 'layout') {
    await applyLayoutInternal(action.nextLayout, action.preferredFirstId)
    return
  }
  if (action.kind === 'select') {
    await selectForFocusedPaneInternal(action.paneIndex, action.itemId, action.forceRefresh)
    return
  }
  if (action.kind === 'step') {
    stepPane(action.paneIndex, action.delta, true)
  }
}

async function resolveGuardSaveAndContinue(): Promise<void> {
  const action = pendingGuard.value
  if (!action || guardBusy.value) return
  guardBusy.value = true
  try {
    for (const idx of action.dirtyPaneIndices) {
      const viewer = viewerRefs.get(idx)
      if (!viewer) continue
      const ok = await viewer.saveEdits(false)
      if (!ok) {
        // 保存失败或发生外部并发冲突时，聚焦到该窗格展示具体内联冲突条，中止后续切换/关窗
        focusedPaneIndex.value = idx
        pendingGuard.value = null
        return
      }
    }
    pendingGuard.value = null
    await executePendingGuardAction(action)
  } finally {
    guardBusy.value = false
  }
}

async function resolveGuardDiscard(): Promise<void> {
  const action = pendingGuard.value
  if (!action || guardBusy.value) return
  guardBusy.value = true
  try {
    for (const idx of action.dirtyPaneIndices) {
      viewerRefs.get(idx)?.discardAndReset()
      paneDirtyMap[idx] = false
    }
    pendingGuard.value = null
    await executePendingGuardAction(action)
  } finally {
    guardBusy.value = false
  }
}

function cancelGuard(): void {
  if (guardBusy.value) return
  pendingGuard.value = null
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

async function forceCloseWindow(): Promise<void> {
  if (closing) return
  closing = true
  try {
    // 已完成未保存草稿校验，直接调用 destroy() 跳过 onCloseRequested 二次拦截并确保异常可正确复位 closing 状态
    await getCurrentWindow().destroy()
  } catch (err) {
    closing = false
    initError.value = String(err)
  }
}

async function handleClose(): Promise<void> {
  const dirtyIndices = getAllDirtyPaneIndices()
  if (dirtyIndices.length > 0) {
    pendingGuard.value = { kind: 'close', dirtyPaneIndices: dirtyIndices }
    return
  }
  await forceCloseWindow()
}

function onWindowGuardCapture(event: KeyboardEvent): void {
  if (event.isComposing || event.key !== 'Escape' || !pendingGuard.value) return
  event.preventDefault()
  event.stopImmediatePropagation()
  cancelGuard()
}

function onWindowKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.key !== 'Escape') return
  if (pendingGuard.value) {
    event.preventDefault()
    cancelGuard()
    return
  }
  if (event.defaultPrevented) return
  // 若任意窗格处于编辑态，交由窗格自身处理退出编辑，避免兜底监听器误关窗
  for (let i = 0; i < panes.length; i += 1) {
    if (isPaneEditing(i)) return
  }
  event.preventDefault()
  void handleClose()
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
    await revealQuickLookFile(item)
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
    const source: QuickLookSource = initial.source === 'desktop' ? 'desktop' : readQuerySource()
    windowSource.value = source
    hydrateShelfSnapshot({ entries: tagEntriesWithSource(initial.entries, source), undoCount: initial.undoCount })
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

onBeforeMount(() => {
  window.addEventListener('keydown', onWindowGuardCapture, true)
})

onMounted(async () => {
  window.addEventListener('keydown', onWindowKeydown)
  const win = getCurrentWindow()
  const [themeStop, shelfStop, selectStop, savedStop, resizedStop, closeStop] = await Promise.all([
    onUiState(syncTheme).catch(() => undefined),
    listenHost('file-shelf-changed', () => {
      void handleShelfChanged()
    }).catch(() => undefined),
    listenHost<string>('quick-look-select', id => {
      void selectForFocusedPane(id)
    }).catch(() => undefined),
    listenHost<QuickLookFileSavedEvent>('quick-look-file-saved', evt => {
      if (!disposed) handleCrossWindowFileSaved(evt)
    }).catch(() => undefined),
    win.onResized(() => {
      void win.isMaximized().then(v => {
        if (!disposed) isMaximized.value = v
      }).catch(() => {})
    }).catch(() => undefined),
    win.onCloseRequested(async event => {
      if (closing) return
      const dirtyIndices = getAllDirtyPaneIndices()
      if (dirtyIndices.length > 0) {
        event.preventDefault()
        pendingGuard.value = { kind: 'close', dirtyPaneIndices: dirtyIndices }
      }
    }).catch(() => undefined)
  ])
  if (disposed) {
    themeStop?.()
    shelfStop?.()
    selectStop?.()
    savedStop?.()
    resizedStop?.()
    closeStop?.()
    return
  }
  stopTheme = themeStop
  stopShelf = shelfStop
  stopSelect = selectStop
  stopFileSaved = savedStop
  stopResized = resizedStop
  stopCloseRequested = closeStop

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
  window.removeEventListener('keydown', onWindowGuardCapture, true)
  window.removeEventListener('keydown', onWindowKeydown)
  stopTheme?.()
  stopShelf?.()
  stopSelect?.()
  stopFileSaved?.()
  stopResized?.()
  stopCloseRequested?.()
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

      <!-- 窗口级未保存草稿保护内联确认条（绝不弹原生 confirm） -->
      <div v-if="pendingGuard" class="ql-guard-bar" role="alert">
        <span class="ql-guard-text">
          <Icon name="info" :size="13" />
          <span>{{ pendingGuardSummary }}</span>
        </span>
        <div class="ql-guard-actions">
          <button type="button" class="ql-guard-btn is-primary" :disabled="guardBusy" @click="resolveGuardSaveAndContinue">
            {{ guardBusy ? '保存中…' : '保存并继续' }}
          </button>
          <button type="button" class="ql-guard-btn is-danger" :disabled="guardBusy" @click="resolveGuardDiscard">
            放弃修改
          </button>
          <button type="button" class="ql-guard-btn" :disabled="guardBusy" @click="cancelGuard">
            取消
          </button>
        </div>
      </div>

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
              :ref="el => bindViewerRef(idx, el)"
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
              @saved="payload => handlePaneSaved(idx, payload)"
              @dirty-change="dirty => (paneDirtyMap[idx] = dirty)"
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
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ql-pin-badge,
.ql-privacy-badge {
  flex: none;
  padding: 1px 4px;
  border-radius: 999px;
  background: var(--accent-weak);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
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
  gap: 4px;
}

.ql-layout-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid transparent;
  background: var(--fill-2);
}

.ql-chrome-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  min-width: 24px;
  padding: 0 4px;
  border-radius: calc(var(--r-chip, 6px) - 1px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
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
  font-weight: 600;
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
  gap: 4px;
  margin-left: 4px;
  padding-left: 4px;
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
  transition: background-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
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

.ql-guard-bar {
  flex: none;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: color-mix(in srgb, var(--warn, #d97706) 14%, var(--surface));
  border-bottom: 1px solid color-mix(in srgb, var(--warn, #d97706) 38%, var(--line));
  color: var(--text);
  font-size: 12px;
}

.ql-guard-text {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-weight: 500;
}

.ql-guard-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ql-guard-btn {
  height: 24px;
  padding: 0 8px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.ql-guard-btn:hover:not(:disabled) {
  background: var(--hover);
}

.ql-guard-btn.is-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text, #ffffff);
}

.ql-guard-btn.is-danger {
  border-color: color-mix(in srgb, var(--danger, #e11d48) 55%, var(--line));
  color: var(--danger, #e11d48);
}

.ql-guard-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ql-pane-grid {
  flex: 1 1 auto;
  min-height: 0;
  display: grid;
  gap: 4px;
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
  padding: 4px 12px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid transparent;
  background: var(--surface-2);
  color: var(--text);
  cursor: pointer;
}
</style>
