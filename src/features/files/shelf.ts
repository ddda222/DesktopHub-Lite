import { reactive } from 'vue'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import {
  createBrowserFilePreview,
  detectPreviewCategory,
  isCsvFile,
  parseCsvText,
  type FilePreview,
  type FilePreviewKind,
  type SheetPreview
} from './filePreviewFormat'

export type { FilePreview, FilePreviewKind, SheetPreview }
export interface ShelfItem { id: string; path: string; name: string; isDir: boolean; available: boolean }
export interface ShelfSnapshot { entries: ShelfItem[]; undoCount: number }

export const shelf = reactive({
  entries: [] as ShelfItem[],
  busy: false,
  activity: '',
  message: '',
  error: '',
  undoCount: 0,
  previewItem: null as ShelfItem | null,
  preview: null as FilePreview | null,
  previewLoading: false,
  previewError: '',
  /** 网页端 Quick Look 居中浮层当前预览条目 ID（桌面端走独立 quick-look 窗口，不撑大灵动岛） */
  quickLookOpen: false
})

let refreshSeq = 0
let previewSeq = 0

// 浏览器样稿与网页真实本地文件仅驻留内存，不访问文件系统之外的数据。
const sampleHistory: { index: number; item: ShelfItem }[][] = []
export interface ShelfPreviewSample { item: ShelfItem; preview: FilePreview }
const samplePreviews = new Map<string, FilePreview>()
const browserLocalFiles = new Map<string, File>()
const createdObjectUrls = new Map<string, string>()

function revokeItemObjectUrl(id: string): void {
  const url = createdObjectUrls.get(id)
  if (url) {
    URL.revokeObjectURL(url)
    createdObjectUrls.delete(id)
  }
}

function revokeAllObjectUrls(): void {
  for (const url of createdObjectUrls.values()) {
    URL.revokeObjectURL(url)
  }
  createdObjectUrls.clear()
}

export function loadBrowserShelfSamples(samples: ShelfPreviewSample[]): void {
  if (isDesktop) return
  closeShelfPreview()
  revokeAllObjectUrls()
  sampleHistory.length = 0
  samplePreviews.clear()
  browserLocalFiles.clear()
  for (const sample of samples) samplePreviews.set(sample.item.id, sample.preview)
  Object.assign(shelf, {
    entries: samples.map(sample => ({ ...sample.item })),
    undoCount: 0,
    busy: false,
    activity: '',
    message: '',
    error: ''
  })
}

/** 网页端接收真实拖入或选择的本地 File 对象，入站中转列表并支持立即 Quick Look 预览。 */
export function addBrowserLocalFiles(fileList: FileList | File[]): number {
  if (isDesktop) return 0
  const files = Array.from(fileList ?? [])
  if (!files.length) return 0
  let added = 0
  const nextEntries = [...shelf.entries]
  for (const file of files) {
    const id = `web-file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const detected = detectPreviewCategory(file.name, false)
    browserLocalFiles.set(id, file)
    nextEntries.unshift({
      id,
      name: file.name,
      path: `本地上传 · ${detected.badge} · ${(file.size / 1024).toFixed(1)} KiB`,
      isDir: false,
      available: true
    })
    added += 1
  }
  shelf.entries = nextEntries
  shelf.error = ''
  shelf.message = added > 0 ? `已暂存 ${added} 个本地文件，单击即可多格式快速预览` : ''
  return added
}

function applySnapshot(result: ShelfSnapshot): void {
  shelf.entries = result.entries
  shelf.undoCount = result.undoCount
  if (shelf.previewItem && !result.entries.some(item => item.id === shelf.previewItem?.id)) {
    closeShelfPreview()
  }
}

/** 直接灌入宿主返回的中转站快照（供 Quick Look 原子冷启动复用，避免重复 IPC 往返）。 */
export function hydrateShelfSnapshot(result: ShelfSnapshot): void {
  ++refreshSeq
  shelf.error = ''
  applySnapshot(result)
}

/** 按指定 ID 解析 Quick Look 应展示的中转条目，缺失时优雅回退至首项。 */
export function resolveQuickLookTarget(entries: ShelfItem[], targetId: string | null): ShelfItem | null {
  if (!entries.length) return null
  const trimmed = targetId?.trim() ?? ''
  if (trimmed) {
    const exact = entries.find(item => item.id === trimmed)
    if (exact) return exact
  }
  return entries[0] ?? null
}

export async function refreshShelf(): Promise<void> {
  if (!isDesktop) return
  const seq = ++refreshSeq
  try {
    const result = await invokeHost<ShelfSnapshot>('list_shelf_files')
    if (seq === refreshSeq) applySnapshot(result)
  } catch (error) {
    if (seq === refreshSeq) shelf.error = String(error)
  }
}

export async function subscribeShelf(): Promise<() => void> {
  const stop = await listenHost('file-shelf-changed', () => { void refreshShelf() })
  await refreshShelf()
  return stop
}

export async function addShelfFiles(paths: string[]): Promise<void> {
  if (!paths.length || !isDesktop || shelf.busy) return
  shelf.error = ''; shelf.busy = true; shelf.activity = '正在暂存'
  try {
    const result = await invokeHost<{ entries: ShelfItem[]; added: number }>('add_shelf_files', { paths })
    ++refreshSeq
    shelf.entries = result.entries
    shelf.message = result.added ? `已暂存 ${result.added} 项` : '这些文件已在中转中'
  } catch (error) { shelf.error = String(error) }
  finally { shelf.busy = false; shelf.activity = '' }
}

export async function removeShelfFiles(ids: string[]): Promise<void> {
  if (shelf.busy || !ids.length) return
  shelf.error = ''; shelf.busy = true; shelf.activity = '正在移出'
  try {
    let result: ShelfSnapshot
    if (isDesktop) result = await invokeHost<ShelfSnapshot>('remove_shelf_files', { ids })
    else {
      const removed = shelf.entries.flatMap((item, index) => ids.includes(item.id) ? [{ item, index }] : [])
      if (removed.length) sampleHistory.push(removed)
      if (sampleHistory.length > 10) sampleHistory.shift()
      result = { entries: shelf.entries.filter(item => !ids.includes(item.id)), undoCount: sampleHistory.at(-1)?.length ?? 0 }
    }
    ++refreshSeq
    applySnapshot(result)
    shelf.message = '已移出中转，原文件保留'
  } catch (error) { shelf.error = String(error) }
  finally { shelf.busy = false; shelf.activity = '' }
}

export async function undoShelfRemove(): Promise<void> {
  if (shelf.busy || !shelf.undoCount) return
  shelf.error = ''; shelf.busy = true; shelf.activity = '正在恢复'
  try {
    let result: ShelfSnapshot
    if (isDesktop) result = await invokeHost<ShelfSnapshot>('undo_shelf_remove')
    else {
      const entries = [...shelf.entries]
      for (const { index, item } of sampleHistory.pop() ?? []) {
        if (!entries.some(existing => existing.id === item.id)) entries.splice(Math.min(index, entries.length), 0, item)
      }
      result = { entries, undoCount: sampleHistory.at(-1)?.length ?? 0 }
    }
    ++refreshSeq
    applySnapshot(result)
    shelf.message = '已撤销移出，恢复中转条目'
  } catch (error) { shelf.error = String(error) }
  finally { shelf.busy = false; shelf.activity = '' }
}

/** 读取指定中转条目的预览载荷（无副作用，供单栏与多文件分屏各自独立加载）。 */
export async function loadShelfPreview(item: ShelfItem): Promise<FilePreview> {
  if (!isDesktop && !item.available) throw new Error('原文件已移动或删除（模拟状态）')
  if (isDesktop) {
    return await invokeHost<FilePreview>('preview_shelf_file', { id: item.id })
  }
  if (browserLocalFiles.has(item.id)) {
    const cached = samplePreviews.get(item.id)
    if (cached) return cached
    const file = browserLocalFiles.get(item.id)!
    const parsed = await createBrowserFilePreview(file)
    if (parsed.objectUrl) {
      revokeItemObjectUrl(item.id)
      createdObjectUrls.set(item.id, parsed.objectUrl)
    }
    samplePreviews.set(item.id, parsed.preview)
    return parsed.preview
  }
  return samplePreviews.get(item.id) ?? {
    kind: item.isDir ? 'folder' : 'info',
    size: null,
    modifiedMs: null,
    text: null,
    dataUri: null,
    notice: '浏览器样稿未绑定该文件内容，可拖入本地文件实时预览'
  }
}

/** 磁盘文件并发修改冲突错误标识（与 Rust file_preview::FILE_CONFLICT_MARKER 保持一致）。 */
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

export interface QuickLookSavedPayload {
  id: string
  size: number
  modifiedMs: number | null
  content: string
}

/** 读取可编辑纯文本/CSV 的完整 UTF-8 文本与磁盘修改时间戳（供进入编辑模式与保存乐观锁校验使用）。 */
export async function readShelfEditableSnapshot(item: ShelfItem): Promise<EditableTextSnapshot> {
  if (isDesktop) {
    return await invokeHost<EditableTextSnapshot>('read_shelf_file_edit_snapshot', { id: item.id })
  }
  const file = browserLocalFiles.get(item.id)
  if (file) {
    const text = await file.text()
    return {
      text,
      size: file.size,
      modifiedMs: file.lastModified || null
    }
  }
  const cached = samplePreviews.get(item.id)
  if (cached?.text != null) {
    return {
      text: cached.text,
      size: cached.size ?? new TextEncoder().encode(cached.text).byteLength,
      modifiedMs: cached.modifiedMs ?? null
    }
  }
  throw new Error('当前样稿条目暂无可编辑文本内容')
}

/** 读取可编辑纯文本/CSV 的完整 UTF-8 文本（桌面端按原路径读取完整内容，防大文件预览截断误覆盖）。 */
export async function readShelfEditableText(item: ShelfItem): Promise<string> {
  const snap = await readShelfEditableSnapshot(item)
  return snap.text
}

export interface SaveShelfTextResult {
  size: number
  modifiedMs: number | null
}

/** 将编辑后的纯文本或 CSV 内容直接安全写回原路径（绝不复制副本，支持可选乐观锁校验）。 */
export async function saveShelfEditableText(
  item: ShelfItem,
  content: string,
  options?: SaveShelfTextOptions
): Promise<SaveShelfTextResult> {
  if (isDesktop) {
    return await invokeHost<SaveShelfTextResult>('save_shelf_file_text', {
      id: item.id,
      content,
      expectedModifiedMs: options?.expectedModifiedMs ?? null,
      force: Boolean(options?.force)
    })
  }
  const existing = samplePreviews.get(item.id)
  if (
    !options?.force &&
    options?.expectedModifiedMs != null &&
    existing?.modifiedMs != null &&
    existing.modifiedMs !== options.expectedModifiedMs
  ) {
    throw new Error(`${FILE_CONFLICT_MARKER} 文件已被其他窗口或外部程序修改，请选择「覆盖保存」或「重新加载」`)
  }
  const now = Date.now()
  const bytes = new TextEncoder().encode(content).byteLength
  if (isCsvFile(item.name, item.isDir)) {
    const sheetName = item.name.replace(/\.[^.]+$/, '') || 'Sheet1'
    const sheet = parseCsvText(content, sheetName)
    samplePreviews.set(item.id, {
      ...(existing ?? { kind: 'spreadsheet', extension: 'CSV', mime: 'text/csv', dataUri: null, notice: null }),
      kind: 'spreadsheet',
      size: bytes,
      modifiedMs: now,
      text: content,
      sheets: [sheet],
      truncated: sheet.truncated
    })
  } else {
    samplePreviews.set(item.id, {
      ...(existing ?? { kind: 'text', dataUri: null, notice: null }),
      kind: 'text',
      size: bytes,
      modifiedMs: now,
      text: content,
      truncated: false,
      notice: null
    })
  }
  if (browserLocalFiles.has(item.id)) {
    browserLocalFiles.set(item.id, new File([content], item.name, { type: 'text/plain', lastModified: now }))
  }
  return { size: bytes, modifiedMs: now }
}

export async function openShelfPreview(item: ShelfItem): Promise<void> {
  const seq = ++previewSeq
  shelf.previewItem = item
  shelf.preview = null
  shelf.previewError = ''
  shelf.previewLoading = true
  try {
    const preview = await loadShelfPreview(item)
    if (seq === previewSeq) shelf.preview = preview
  } catch (error) {
    if (seq === previewSeq) shelf.previewError = error instanceof Error ? error.message : String(error)
  } finally {
    if (seq === previewSeq) shelf.previewLoading = false
  }
}

/** 触发 Quick Look 轻量居中预览：桌面端打开独立居中窗口（支持多开），网页端弹出居中模态层。 */
export async function openQuickLook(item: ShelfItem, options?: { newWindow?: boolean }): Promise<void> {
  if (isDesktop) {
    try {
      await invokeHost('open_quick_look', {
        id: item.id,
        newWindow: Boolean(options?.newWindow)
      })
    } catch (error) {
      shelf.error = String(error)
    }
    return
  }
  shelf.quickLookOpen = true
  await openShelfPreview(item)
}

/** 切换到中转列表中的上一个/下一个条目进行 Quick Look 预览。 */
export async function stepQuickLook(delta: 1 | -1): Promise<void> {
  if (!shelf.entries.length || !shelf.previewItem) return
  const idx = shelf.entries.findIndex(item => item.id === shelf.previewItem?.id)
  if (idx < 0) return
  const nextIdx = (idx + delta + shelf.entries.length) % shelf.entries.length
  const nextItem = shelf.entries[nextIdx]
  if (nextItem) await openShelfPreview(nextItem)
}

/** 用系统默认程序打开中转条目（网页端优雅降级提示或触发下载）。 */
export async function openShelfFileWithSystem(item: ShelfItem): Promise<string | null> {
  if (isDesktop) {
    await invokeHost('open_shelf_file', { id: item.id })
    return null
  }
  const file = browserLocalFiles.get(item.id)
  if (file) {
    const url = URL.createObjectURL(file)
    const a = document.createElement('a')
    a.href = url
    a.download = file.name
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return '已通过浏览器触发原文件下载（桌面版直接调用系统默认程序打开）'
  }
  return '系统默认程序打开仅在桌面版可用；当前为网页预览模式'
}

export function closeShelfPreview(): void {
  ++previewSeq
  shelf.quickLookOpen = false
  shelf.previewItem = null
  shelf.preview = null
  shelf.previewLoading = false
  shelf.previewError = ''
}
