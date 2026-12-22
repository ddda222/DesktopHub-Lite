/**
 * 文件中转站与 Quick Look 状态仓库（Zustand + 纯 Tauri 桌面端）。
 */
import { create } from 'zustand'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import type { FilePreview, FilePreviewKind, SheetPreview } from './filePreviewFormat'

export type { FilePreview, FilePreviewKind, SheetPreview }
export type QuickLookSource = 'shelf' | 'desktop'

export interface ShelfItem {
  id: string
  path: string
  name: string
  isDir: boolean
  available: boolean
  source?: QuickLookSource
}

export interface DesktopFileLike {
  name: string
  path: string
  isDir: boolean
  size?: number
  modifiedMs?: number
  ext?: string
}

export interface ShelfSnapshot {
  entries: ShelfItem[]
  undoCount: number
}

export interface ShelfState {
  entries: ShelfItem[]
  busy: boolean
  activity: string
  message: string
  error: string
  undoCount: number
  previewItem: ShelfItem | null
  preview: FilePreview | null
  previewLoading: boolean
  previewError: string
  previewSource: QuickLookSource
  previewEntries: ShelfItem[] | null
  quickLookOpen: boolean
}

export const useShelfStore = create<ShelfState>()(() => ({
  entries: [],
  busy: false,
  activity: '',
  message: '',
  error: '',
  undoCount: 0,
  previewItem: null,
  preview: null,
  previewLoading: false,
  previewError: '',
  previewSource: 'shelf',
  previewEntries: null,
  quickLookOpen: false
}))

let refreshSeq = 0
let previewSeq = 0

export const FILE_CONFLICT_MARKER = '[FILE_CONFLICT]'

export interface EditableTextSnapshot {
  text: string
  size: number
  modifiedMs: number | null
}

export interface SaveShelfTextOptions {
  expectedModifiedMs?: number | null
  force?: boolean
}

export interface SaveShelfTextResult {
  size: number
  modifiedMs: number | null
}

export interface QuickLookSavedPayload {
  id: string
  size: number
  modifiedMs: number | null
  content: string
}

export function desktopFileToShelfItem(item: DesktopFileLike): ShelfItem {
  return {
    id: item.path,
    path: item.path,
    name: item.name,
    isDir: Boolean(item.isDir),
    available: true,
    source: 'desktop'
  }
}

export function desktopFilesToShelfItems(items: ReadonlyArray<DesktopFileLike>): ShelfItem[] {
  return items.filter((item) => !item.isDir).map(desktopFileToShelfItem)
}

export function getActiveQuickLookEntries(): ShelfItem[] {
  const s = useShelfStore.getState()
  return s.previewSource === 'desktop' ? (s.previewEntries ?? []) : s.entries
}

function applySnapshot(result: ShelfSnapshot): void {
  const prev = useShelfStore.getState()
  const shouldClose =
    prev.previewSource === 'shelf' &&
    prev.previewItem != null &&
    !result.entries.some((item) => item.id === prev.previewItem?.id)
  useShelfStore.setState({
    entries: result.entries,
    undoCount: result.undoCount
  })
  if (shouldClose) closeShelfPreview()
}

export function hydrateShelfSnapshot(result: ShelfSnapshot): void {
  ++refreshSeq
  useShelfStore.setState({ error: '' })
  applySnapshot(result)
}

export function normalizeQuickLookEntries(
  entries: ReadonlyArray<ShelfItem>,
  source: QuickLookSource
): ShelfItem[] {
  return entries.map((item) => ({
    ...item,
    source: item.source ?? source
  }))
}

function normalizeWindowsPathForCompare(raw: string): string {
  return raw.trim().replace(/\//g, '\\').toLowerCase()
}

export function matchesQuickLookTarget(
  item: Pick<ShelfItem, 'id' | 'path'>,
  targetId: string,
  source: QuickLookSource
): boolean {
  const trimmed = targetId.trim()
  if (!trimmed) return false
  if (item.id === trimmed || item.path === trimmed) return true
  if (source === 'desktop') {
    const targetNorm = normalizeWindowsPathForCompare(trimmed)
    return (
      normalizeWindowsPathForCompare(item.id) === targetNorm ||
      normalizeWindowsPathForCompare(item.path) === targetNorm
    )
  }
  return false
}

export function resolveQuickLookTarget(
  entries: ShelfItem[],
  targetId: string | null,
  source: QuickLookSource = 'shelf'
): ShelfItem | null {
  if (!entries.length) return null
  const trimmed = targetId?.trim() ?? ''
  if (trimmed) {
    const exact = entries.find((item) => matchesQuickLookTarget(item, trimmed, source))
    if (exact) return exact
  }
  return entries[0] ?? null
}

export async function refreshShelf(): Promise<void> {
  const seq = ++refreshSeq
  try {
    const result = await invokeHost<ShelfSnapshot>('list_shelf_files')
    if (seq === refreshSeq) applySnapshot(result)
  } catch (error) {
    if (seq === refreshSeq) useShelfStore.setState({ error: String(error) })
  }
}

export async function subscribeShelf(): Promise<() => void> {
  const stop = await listenHost('file-shelf-changed', () => {
    void refreshShelf()
  })
  await refreshShelf()
  return stop
}

export async function addShelfFiles(paths: string[]): Promise<void> {
  if (!paths.length || useShelfStore.getState().busy) return
  useShelfStore.setState({ error: '', message: '', busy: true, activity: '加入中转中' })
  try {
    const result = await invokeHost<{ entries: ShelfItem[]; added: number }>('add_shelf_files', { paths })
    ++refreshSeq
    applySnapshot({ entries: result.entries, undoCount: useShelfStore.getState().undoCount })
    useShelfStore.setState({
      message: result.added ? `已放入 ${result.added} 个文件，拖出到其他应用即可发送` : '这些文件已经在中转里'
    })
  } catch (error) {
    useShelfStore.setState({ error: String(error) })
  } finally {
    useShelfStore.setState({ busy: false, activity: '' })
  }
}

export async function removeShelfFiles(ids: string[]): Promise<void> {
  if (!ids.length || useShelfStore.getState().busy) return
  useShelfStore.setState({ error: '', message: '', busy: true, activity: '移出中' })
  try {
    const result = await invokeHost<ShelfSnapshot>('remove_shelf_files', { ids })
    ++refreshSeq
    applySnapshot(result)
    useShelfStore.setState({ message: '已移出中转（原文件仍在原位置），可撤销' })
  } catch (error) {
    useShelfStore.setState({ error: String(error) })
  } finally {
    useShelfStore.setState({ busy: false, activity: '' })
  }
}

export async function undoShelfRemove(): Promise<void> {
  if (!useShelfStore.getState().undoCount || useShelfStore.getState().busy) return
  useShelfStore.setState({ error: '', message: '', busy: true, activity: '恢复中' })
  try {
    const result = await invokeHost<ShelfSnapshot>('undo_shelf_remove')
    ++refreshSeq
    applySnapshot(result)
    useShelfStore.setState({ message: '已撤销移出，恢复中转条目' })
  } catch (error) {
    useShelfStore.setState({ error: String(error) })
  } finally {
    useShelfStore.setState({ busy: false, activity: '' })
  }
}

export type QuickLookActionKind = 'preview' | 'editSnapshot' | 'saveText' | 'openSystem' | 'reveal'

export function isDesktopSourceItem(
  item: Pick<ShelfItem, 'source'>,
  fallbackSource?: QuickLookSource
): boolean {
  return (item.source ?? fallbackSource) === 'desktop'
}

export function resolveQuickLookActionCommand(
  item: Pick<ShelfItem, 'id' | 'path' | 'source'>,
  action: QuickLookActionKind,
  fallbackSource?: QuickLookSource
): { command: string; key: 'path' | 'id'; value: string } {
  const desktop = isDesktopSourceItem(item, fallbackSource)
  if (desktop) {
    const map: Record<QuickLookActionKind, string> = {
      preview: 'preview_desktop_file',
      editSnapshot: 'read_desktop_file_edit_snapshot',
      saveText: 'save_desktop_file_text',
      openSystem: 'open_desktop_file',
      reveal: 'reveal_desktop_file'
    }
    return { command: map[action], key: 'path', value: item.path }
  }
  const map: Record<QuickLookActionKind, string> = {
    preview: 'preview_shelf_file',
    editSnapshot: 'read_shelf_file_edit_snapshot',
    saveText: 'save_shelf_file_text',
    openSystem: 'open_shelf_file',
    reveal: 'reveal_shelf_file'
  }
  return { command: map[action], key: 'id', value: item.id }
}

export async function loadShelfPreview(
  item: ShelfItem,
  fallbackSource?: QuickLookSource
): Promise<FilePreview> {
  const resolved = resolveQuickLookActionCommand(item, 'preview', fallbackSource)
  return await invokeHost<FilePreview>(resolved.command, { [resolved.key]: resolved.value })
}

export async function readShelfEditableSnapshot(
  item: ShelfItem,
  fallbackSource?: QuickLookSource
): Promise<EditableTextSnapshot> {
  const resolved = resolveQuickLookActionCommand(item, 'editSnapshot', fallbackSource)
  return await invokeHost<EditableTextSnapshot>(resolved.command, { [resolved.key]: resolved.value })
}

export async function readShelfEditableText(
  item: ShelfItem,
  fallbackSource?: QuickLookSource
): Promise<string> {
  const snap = await readShelfEditableSnapshot(item, fallbackSource)
  return snap.text
}

export async function saveShelfEditableText(
  item: ShelfItem,
  content: string,
  options?: SaveShelfTextOptions,
  fallbackSource?: QuickLookSource
): Promise<SaveShelfTextResult> {
  const resolved = resolveQuickLookActionCommand(item, 'saveText', fallbackSource)
  return await invokeHost<SaveShelfTextResult>(resolved.command, {
    [resolved.key]: resolved.value,
    content,
    expectedModifiedMs: options?.expectedModifiedMs ?? null,
    force: Boolean(options?.force)
  })
}

export async function openShelfPreview(item: ShelfItem): Promise<void> {
  const seq = ++previewSeq
  useShelfStore.setState({
    previewItem: item,
    preview: null,
    previewError: '',
    previewLoading: true
  })
  try {
    const preview = await loadShelfPreview(item)
    if (seq === previewSeq) useShelfStore.setState({ preview })
  } catch (error) {
    if (seq === previewSeq) {
      useShelfStore.setState({ previewError: error instanceof Error ? error.message : String(error) })
    }
  } finally {
    if (seq === previewSeq) useShelfStore.setState({ previewLoading: false })
  }
}

export async function openQuickLook(item: ShelfItem, options?: { newWindow?: boolean }): Promise<void> {
  try {
    if (isDesktopSourceItem(item)) {
      await invokeHost('open_desktop_quick_look', {
        path: item.path,
        newWindow: Boolean(options?.newWindow)
      })
    } else {
      await invokeHost('open_quick_look', {
        id: item.id,
        newWindow: Boolean(options?.newWindow)
      })
    }
  } catch (error) {
    useShelfStore.setState({ error: String(error) })
  }
}

export async function openDesktopQuickLook(
  item: DesktopFileLike,
  _allItems?: ReadonlyArray<DesktopFileLike>,
  options?: { newWindow?: boolean }
): Promise<void> {
  if (item.isDir) return
  await invokeHost('open_desktop_quick_look', {
    path: item.path,
    newWindow: Boolean(options?.newWindow)
  })
}

export async function stepQuickLook(delta: 1 | -1): Promise<void> {
  const s = useShelfStore.getState()
  const entries = getActiveQuickLookEntries()
  if (!entries.length || !s.previewItem) return
  const idx = entries.findIndex((item) => item.id === s.previewItem?.id)
  if (idx < 0) return
  const nextItem = entries[(idx + delta + entries.length) % entries.length]
  if (nextItem) await openShelfPreview(nextItem)
}

export async function openShelfFileWithSystem(
  item: ShelfItem,
  fallbackSource?: QuickLookSource
): Promise<string | null> {
  const resolved = resolveQuickLookActionCommand(item, 'openSystem', fallbackSource)
  await invokeHost(resolved.command, { [resolved.key]: resolved.value })
  return null
}

export async function revealQuickLookFile(
  item: ShelfItem,
  fallbackSource?: QuickLookSource
): Promise<string | null> {
  const resolved = resolveQuickLookActionCommand(item, 'reveal', fallbackSource)
  await invokeHost(resolved.command, { [resolved.key]: resolved.value })
  return null
}

export function closeShelfPreview(): void {
  ++previewSeq
  useShelfStore.setState({
    quickLookOpen: false,
    previewItem: null,
    preview: null,
    previewLoading: false,
    previewError: '',
    previewSource: 'shelf',
    previewEntries: null
  })
}
