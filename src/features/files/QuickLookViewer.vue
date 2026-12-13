<script setup lang="ts">
/**
 * 轻量多格式快速预览（Quick Look）核心视图组件：
 * - 供网页端居中模态层（QuickLookModal）与桌面端自定义无边框独立窗口（QuickLookWindow，含单栏与多文件分屏）共同复用；
 * - 支持 PDF、Excel（.xlsx/.xls/.csv 多工作表 + 搜索高亮 + 单击复制 + CSV 双击编辑/源码编辑直写原路径）、
 *   Word（.docx mammoth 语义排版）、旧版 .doc/.ppt 元信息卡、图片缩放、
 *   纯文本/Markdown/JSON/代码/.editorconfig（行号 + 渲染切换 + 直接编辑写回原路径 + Ctrl+S）、音视频原生播放；
 * - 预览内容区采用独立纸感浅色 / 中性深色阅读皮肤，不受应用花哨主题染花；外壳工具栏完全适配全 8 套主题。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import { copyIslandText, isDesktop } from '@/lib/desktop/desktop'
import {
  base64DataUriToArrayBuffer,
  base64DataUriToBlobUrl,
  convertDocxBufferToHtml,
  detectPreviewCategory,
  extractFileExtension,
  formatFileSize,
  isComplexReadonlyFormat,
  isCsvFile,
  isTextEditableFile,
  parseCsvText,
  renderSimpleMarkdownHtml,
  sanitizeDocxHtml,
  serializeCsvRows,
  type FilePreview,
  type QuickLookReaderTheme
} from './filePreviewFormat'
import {
  FILE_CONFLICT_MARKER,
  readShelfEditableSnapshot,
  saveShelfEditableText,
  type QuickLookSavedPayload,
  type ShelfItem
} from './shelf'

const props = withDefaults(
  defineProps<{
    item: ShelfItem
    preview: FilePreview | null
    loading: boolean
    error: string
    currentIndex: number
    totalCount: number
    /** 中转站完整列表（用于多文件分屏或单栏快捷下拉切换文件） */
    entries?: ShelfItem[]
    /** 独立窗口模式下不显示多余外圆角与外阴影 */
    standalone?: boolean
    /** 是否渲染头部关闭按钮：桌面无边框窗由顶栏唯一关闭按钮承接，避免重复关闭按钮 */
    showCloseButton?: boolean
    /** 预览内容区独立深/浅色皮肤（与外层应用主题解耦） */
    readerTheme?: QuickLookReaderTheme
    /** 当前格子是否处于焦点（多格分屏时用于控制快捷键归属） */
    focused?: boolean
    /** 多格分屏紧凑排版模式 */
    compact?: boolean
    /** 是否由外层窗口统一处理 Esc 关闭（编辑态下本组件始终优先处理 Esc） */
    disableEscapeClose?: boolean
  }>(),
  {
    entries: () => [],
    standalone: false,
    showCloseButton: true,
    readerTheme: 'light',
    focused: true,
    compact: false,
    disableEscapeClose: false
  }
)

const emit = defineEmits<{
  close: []
  prev: []
  next: []
  openSystem: []
  reveal: []
  retry: []
  selectItem: [id: string]
  saved: [payload: QuickLookSavedPayload]
  dirtyChange: [dirty: boolean]
  focusPane: []
}>()

const sheetIndex = ref(0)
const sheetQuery = ref('')
const copiedTip = ref('')
const imageMode = ref<'fit' | 'actual'>('fit')
const imageSize = ref({ width: 0, height: 0 })
const imageFailed = ref(false)
const mdViewMode = ref<'rendered' | 'source'>('rendered')
const jsonPretty = ref(true)
const docxHtml = ref('')
const docxLoading = ref(false)
const docxError = ref('')
const pdfBlobUrl = ref('')
const mediaBlobUrl = ref('')
const pdfZoom = ref(100)

// 编辑模式相关状态（纯文本直写 + CSV 表格/源码双模式直写，绝不复制副本）
const isEditing = ref(false)
const editModeKind = ref<'text' | 'csv-table' | 'csv-source'>('text')
const editOriginal = ref('')
const editDraft = ref('')
const editBaseModifiedMs = ref<number | null>(null)
const editLoading = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editNotice = ref('')
const saveConflict = ref(false)
const confirmDiscard = ref(false)
const pendingSelectId = ref<string | null>(null)
const readonlyGuideVisible = ref(false)
const editorTextarea = ref<HTMLTextAreaElement | null>(null)

// CSV 单元格就地编辑状态
const csvRowsDraft = ref<string[][]>([])
const editingCell = ref<{ row: number; col: number } | null>(null)
const editingCellValue = ref('')
const cellInputEl = ref<HTMLInputElement | null>(null)

let copiedTimer: ReturnType<typeof setTimeout> | undefined
let activeBlobUrl: string | null = null
let docxReqSeq = 0

function clearActiveBlobUrl(): void {
  if (activeBlobUrl) {
    URL.revokeObjectURL(activeBlobUrl)
    activeBlobUrl = null
  }
  pdfBlobUrl.value = ''
  mediaBlobUrl.value = ''
}

function flashCopied(label: string): void {
  copiedTip.value = label
  clearTimeout(copiedTimer)
  copiedTimer = setTimeout(() => {
    copiedTip.value = ''
  }, 1800)
}

const ext = computed(() => extractFileExtension(props.item.name))
const category = computed(() => detectPreviewCategory(props.item.name, props.item.isDir))
const formatBadge = computed(() => props.preview?.extension || category.value.badge)
const sizeText = computed(() => formatFileSize(props.preview?.size, props.item.isDir))
const modifiedText = computed(() =>
  props.preview?.modifiedMs == null
    ? ''
    : new Date(props.preview.modifiedMs).toLocaleString('zh-CN', { hour12: false })
)
const canStep = computed(() => !props.compact && props.totalCount > 1)
const isMarkdown = computed(() => ext.value === 'md' || ext.value === 'markdown')
const isJson = computed(() => ext.value === 'json')
const isCsv = computed(() => isCsvFile(props.item.name, props.item.isDir))
const canEditText = computed(() => props.item.available && isTextEditableFile(props.item.name, props.item.isDir))
const isComplexReadonly = computed(() => isComplexReadonlyFormat(props.item.name, props.item.isDir))
const hasDirtyChanges = computed(() => {
  if (!isEditing.value) return false
  if (editModeKind.value === 'csv-table') {
    return serializeCsvRows(csvRowsDraft.value) !== editOriginal.value
  }
  return editDraft.value !== editOriginal.value
})

watch(
  hasDirtyChanges,
  dirty => {
    emit('dirtyChange', dirty)
  },
  { immediate: true }
)
const hasSwitcher = computed(() => props.entries.length > 1)

const sheets = computed(() => props.preview?.sheets ?? [])
const activeSheet = computed(() => sheets.value[sheetIndex.value] ?? sheets.value[0] ?? null)

const normalizedQuery = computed(() => sheetQuery.value.trim().toLowerCase())

const effectiveSheetRows = computed(() => {
  if (isEditing.value && editModeKind.value === 'csv-table') {
    return csvRowsDraft.value
  }
  return activeSheet.value?.rows ?? []
})

const filteredSheetRows = computed(() => {
  const sheet = activeSheet.value
  const sourceRows = effectiveSheetRows.value
  if (!sheet && !sourceRows.length) return [] as Array<{ rowNo: number; rowIdx: number; cells: string[]; matchCount: number }>
  const query = normalizedQuery.value
  const colCount = Math.max(
    sheet && sheet.totalCols > 0 ? Math.min(sheet.totalCols, 50) : 0,
    ...sourceRows.map(r => r.length)
  )
  const out: Array<{ rowNo: number; rowIdx: number; cells: string[]; matchCount: number }> = []
  sourceRows.forEach((rawRow, idx) => {
    const cells = Array.from({ length: colCount }, (_, c) => rawRow[c] ?? '')
    if (!query) {
      out.push({ rowNo: idx + 1, rowIdx: idx, cells, matchCount: 0 })
      return
    }
    let matchCount = 0
    for (const c of cells) {
      if (c.toLowerCase().includes(query)) matchCount += 1
    }
    // 始终保留首行表头便于对照列含义，其余行按搜索词筛选
    if (idx === 0 || matchCount > 0) {
      out.push({ rowNo: idx + 1, rowIdx: idx, cells, matchCount })
    }
  })
  return out
})

const totalSheetMatches = computed(() => {
  if (!normalizedQuery.value) return 0
  return filteredSheetRows.value.reduce((acc, row) => acc + row.matchCount, 0)
})

const displayText = computed(() => {
  const raw = props.preview?.text ?? ''
  if (isJson.value && jsonPretty.value && raw.trim()) {
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  }
  return raw
})

const textLines = computed(() => displayText.value.split(/\r?\n/))
const editorLineCount = computed(() => editDraft.value.split(/\r?\n/).length)
const markdownHtml = computed(() => (isMarkdown.value ? renderSimpleMarkdownHtml(props.preview?.text ?? '') : ''))

const pdfFrameStyle = computed(() => ({
  width: `${pdfZoom.value}%`,
  height: `${Math.max(100, pdfZoom.value)}%`
}))

const mediaSrc = computed(() => mediaBlobUrl.value || props.preview?.dataUri || undefined)

function resetEditState(): void {
  isEditing.value = false
  editModeKind.value = 'text'
  editOriginal.value = ''
  editDraft.value = ''
  editBaseModifiedMs.value = null
  editLoading.value = false
  editSaving.value = false
  editError.value = ''
  editNotice.value = ''
  saveConflict.value = false
  confirmDiscard.value = false
  pendingSelectId.value = null
  csvRowsDraft.value = []
  editingCell.value = null
  editingCellValue.value = ''
}

watch(
  () => props.item.id,
  () => {
    resetEditState()
    readonlyGuideVisible.value = false
  }
)

watch(
  () => [props.item.id, props.preview?.kind, props.preview?.dataUri, props.preview?.html] as const,
  async ([_id, kind, dataUri, html]) => {
    // 单调递增 docx 请求序号，防止快切多个 Word 文档时旧异步结果回写覆盖当前视图
    const reqSeq = ++docxReqSeq
    sheetIndex.value = 0
    sheetQuery.value = ''
    imageMode.value = 'fit'
    imageSize.value = { width: 0, height: 0 }
    imageFailed.value = false
    mdViewMode.value = 'rendered'
    pdfZoom.value = 100
    docxHtml.value = ''
    docxError.value = ''
    docxLoading.value = false
    clearActiveBlobUrl()

    if (kind === 'pdf' && dataUri) {
      if (dataUri.startsWith('blob:')) {
        pdfBlobUrl.value = dataUri
      } else if (dataUri.startsWith('data:')) {
        try {
          activeBlobUrl = base64DataUriToBlobUrl(dataUri, 'application/pdf')
          pdfBlobUrl.value = activeBlobUrl
        } catch {
          pdfBlobUrl.value = dataUri
        }
      }
      return
    }

    if ((kind === 'audio' || kind === 'video') && dataUri) {
      if (dataUri.startsWith('blob:')) {
        mediaBlobUrl.value = dataUri
      } else if (dataUri.startsWith('data:')) {
        try {
          activeBlobUrl = base64DataUriToBlobUrl(dataUri, props.preview?.mime || 'application/octet-stream')
          mediaBlobUrl.value = activeBlobUrl
        } catch {
          mediaBlobUrl.value = dataUri
        }
      }
      return
    }

    if (kind === 'docx') {
      if (html) {
        docxHtml.value = sanitizeDocxHtml(html)
        return
      }
      if (dataUri && dataUri.startsWith('data:')) {
        docxLoading.value = true
        try {
          const buf = base64DataUriToArrayBuffer(dataUri)
          const rendered = await convertDocxBufferToHtml(buf)
          if (reqSeq !== docxReqSeq) return
          docxHtml.value = rendered
        } catch (err) {
          if (reqSeq !== docxReqSeq) return
          docxError.value = err instanceof Error ? err.message : 'Word 文档解析失败'
        } finally {
          if (reqSeq === docxReqSeq) {
            docxLoading.value = false
          }
        }
      }
    }
  },
  { immediate: true }
)

async function enterEditMode(preferredKind?: 'text' | 'csv-table' | 'csv-source'): Promise<void> {
  if (!canEditText.value) {
    if (isComplexReadonly.value) {
      readonlyGuideVisible.value = true
    }
    return
  }
  editError.value = ''
  editNotice.value = ''
  saveConflict.value = false
  confirmDiscard.value = false
  pendingSelectId.value = null

  if (isCsv.value) {
    const mode = preferredKind ?? 'csv-source'
    editLoading.value = true
    try {
      // 无论表格模式还是源码模式，进入编辑前均先重读一次最新磁盘原文与修改时间，避免基于旧缓存覆写
      const snap = await readShelfEditableSnapshot(props.item)
      editBaseModifiedMs.value = snap.modifiedMs
      if (mode === 'csv-table') {
        const sheetName = activeSheet.value?.name || props.item.name.replace(/\.[^.]+$/, '') || 'Sheet1'
        const freshSheet = parseCsvText(snap.text, sheetName)
        if (freshSheet.truncated) {
          // 超 500×50 上限时直接切入源码编辑并保留内联提示，不再递归清空提示文案
          editOriginal.value = snap.text
          editDraft.value = snap.text
          editModeKind.value = 'csv-source'
          isEditing.value = true
          editNotice.value = '该 CSV 行/列数超过表格预览上限（500×50），为防截断丢数据，已自动切至源码编辑模式'
          await nextTick()
          editorTextarea.value?.focus()
          return
        }
        const rows = freshSheet.rows.map(row => [...row])
        const serialized = serializeCsvRows(rows)
        csvRowsDraft.value = rows
        editOriginal.value = serialized
        editDraft.value = serialized
        editModeKind.value = 'csv-table'
        isEditing.value = true
        return
      }
      editOriginal.value = snap.text
      editDraft.value = snap.text
      editModeKind.value = 'csv-source'
      isEditing.value = true
      await nextTick()
      editorTextarea.value?.focus()
    } catch (err) {
      editError.value = err instanceof Error ? err.message : String(err)
    } finally {
      editLoading.value = false
    }
    return
  }

  editLoading.value = true
  try {
    // 始终读取磁盘原文件完整 UTF-8 文本与修改时间，避免大文件 64 KiB 预览截断误覆盖原文件。
    const snap = await readShelfEditableSnapshot(props.item)
    editBaseModifiedMs.value = snap.modifiedMs
    editOriginal.value = snap.text
    editDraft.value = snap.text
    editModeKind.value = 'text'
    isEditing.value = true
    await nextTick()
    editorTextarea.value?.focus()
  } catch (err) {
    editError.value = err instanceof Error ? err.message : String(err)
  } finally {
    editLoading.value = false
  }
}

function requestExitEdit(): void {
  commitCellEdit()
  if (hasDirtyChanges.value) {
    confirmDiscard.value = true
    return
  }
  resetEditState()
}

async function saveAndContinueDiscardPrompt(): Promise<void> {
  const nextId = pendingSelectId.value
  const ok = await saveEdits(false)
  if (!ok) return
  resetEditState()
  if (nextId) {
    emit('selectItem', nextId)
  }
}

function confirmDiscardChanges(): void {
  const nextId = pendingSelectId.value
  resetEditState()
  if (nextId) {
    emit('selectItem', nextId)
  }
}

function cancelDiscardPrompt(): void {
  confirmDiscard.value = false
  pendingSelectId.value = null
}

function reloadAfterConflict(): void {
  resetEditState()
  emit('retry')
}

async function saveEdits(force = false): Promise<boolean> {
  if (!isEditing.value || editSaving.value) return false
  commitCellEdit()
  const content = editModeKind.value === 'csv-table' ? serializeCsvRows(csvRowsDraft.value) : editDraft.value
  editSaving.value = true
  editError.value = ''
  saveConflict.value = false
  try {
    const res = await saveShelfEditableText(props.item, content, {
      expectedModifiedMs: editBaseModifiedMs.value,
      force
    })
    // 原位静默更新基线与修改时间，不销毁重建编辑器，保持光标位置与焦点不丢失
    editBaseModifiedMs.value = res.modifiedMs
    editOriginal.value = content
    editDraft.value = content
    confirmDiscard.value = false
    saveConflict.value = false
    flashCopied('已保存回原文件')
    emit('saved', {
      id: props.item.id,
      size: res.size,
      modifiedMs: res.modifiedMs,
      content
    })
    return true
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err)
    if (rawMsg.includes(FILE_CONFLICT_MARKER)) {
      saveConflict.value = true
      editError.value = rawMsg.replace(FILE_CONFLICT_MARKER, '').trim()
    } else {
      editError.value = rawMsg
    }
    return false
  } finally {
    editSaving.value = false
  }
}

function switchCsvEditMode(nextMode: 'csv-table' | 'csv-source'): void {
  if (editModeKind.value === nextMode) return
  commitCellEdit()
  if (nextMode === 'csv-source') {
    editDraft.value = serializeCsvRows(csvRowsDraft.value)
    editModeKind.value = 'csv-source'
    void nextTick(() => editorTextarea.value?.focus())
  } else {
    const sheetName = activeSheet.value?.name || props.item.name.replace(/\.[^.]+$/, '') || 'Sheet1'
    const parsed = parseCsvText(editDraft.value, sheetName)
    if (parsed.truncated) {
      editNotice.value = '当前 CSV 内容超过表格编辑上限（500×50），请继续使用源码模式编辑'
      return
    }
    csvRowsDraft.value = parsed.rows.map(row => [...row])
    editModeKind.value = 'csv-table'
  }
}

async function startCellEdit(rowIdx: number, colIdx: number, currentVal: string): Promise<void> {
  if (!isCsv.value || !props.item.available) return
  if (!isEditing.value) {
    await enterEditMode('csv-table')
    if (!isEditing.value || editModeKind.value !== 'csv-table') return
  }
  editingCell.value = { row: rowIdx, col: colIdx }
  editingCellValue.value = currentVal
  await nextTick()
  cellInputEl.value?.focus()
  cellInputEl.value?.select()
}

function commitCellEdit(): void {
  const target = editingCell.value
  if (!target) return
  const rows = csvRowsDraft.value
  while (rows.length <= target.row) rows.push([])
  const row = rows[target.row]
  while (row.length <= target.col) row.push('')
  row[target.col] = editingCellValue.value
  editingCell.value = null
  editingCellValue.value = ''
}

function cancelCellEdit(): void {
  editingCell.value = null
  editingCellValue.value = ''
}

function onEditorKeydown(event: KeyboardEvent): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    event.stopPropagation()
    void saveEdits()
    return
  }
  if (event.key === 'Tab') {
    event.preventDefault()
    const el = event.target as HTMLTextAreaElement
    const start = el.selectionStart
    const end = el.selectionEnd
    const value = editDraft.value
    editDraft.value = `${value.slice(0, start)}  ${value.slice(end)}`
    void nextTick(() => {
      el.selectionStart = start + 2
      el.selectionEnd = start + 2
    })
  }
}

function onSelectEntryChange(event: Event): void {
  const nextId = (event.target as HTMLSelectElement).value
  if (!nextId || nextId === props.item.id) return
  if (hasDirtyChanges.value) {
    // 先把下拉还原为当前条目，待用户确认放弃再切换
    ;(event.target as HTMLSelectElement).value = props.item.id
    pendingSelectId.value = nextId
    confirmDiscard.value = true
    return
  }
  emit('selectItem', nextId)
}

function cellMatches(text: string): boolean {
  if (!normalizedQuery.value) return false
  return text.toLowerCase().includes(normalizedQuery.value)
}

async function copyCell(value: string): Promise<void> {
  if (!value || editingCell.value) return
  try {
    await copyIslandText(value)
    flashCopied(`已复制：${value.length > 18 ? `${value.slice(0, 18)}…` : value}`)
  } catch {
    flashCopied('复制失败')
  }
}

async function copyFullText(): Promise<void> {
  const text = isEditing.value ? editDraft.value : displayText.value
  if (!text) return
  try {
    await copyIslandText(text)
    flashCopied('已复制文本内容')
  } catch {
    flashCopied('复制失败')
  }
}

function handleImageLoad(event: Event): void {
  const img = event.target as HTMLImageElement
  imageSize.value = { width: img.naturalWidth, height: img.naturalHeight }
}

function onGlobalKeydown(event: KeyboardEvent): void {
  if (event.isComposing || !props.focused) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && isEditing.value) {
    event.preventDefault()
    event.stopPropagation()
    void saveEdits()
    return
  }
  if (event.key === 'Escape') {
    if (editingCell.value) {
      event.preventDefault()
      event.stopPropagation()
      cancelCellEdit()
      return
    }
    if (confirmDiscard.value) {
      event.preventDefault()
      event.stopPropagation()
      cancelDiscardPrompt()
      return
    }
    if (isEditing.value) {
      event.preventDefault()
      event.stopPropagation()
      requestExitEdit()
      return
    }
    if (!props.disableEscapeClose) {
      event.preventDefault()
      event.stopPropagation()
      emit('close')
    }
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
  if (event.key === 'ArrowLeft' && canStep.value && !isEditing.value) {
    event.preventDefault()
    emit('prev')
  } else if (event.key === 'ArrowRight' && canStep.value && !isEditing.value) {
    event.preventDefault()
    emit('next')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true)
})

onBeforeUnmount(() => {
  ++docxReqSeq
  window.removeEventListener('keydown', onGlobalKeydown, true)
  clearTimeout(copiedTimer)
  clearActiveBlobUrl()
})

defineExpose({
  hasDirtyChanges,
  isEditing,
  saveEdits,
  discardAndReset: resetEditState
})
</script>

<template>
  <section
    class="ql-shell"
    :class="{ 'is-standalone': standalone, 'is-compact': compact, 'is-focused': focused }"
    aria-label="Quick Look 文件预览"
    :aria-busy="loading || editLoading || editSaving"
    @pointerdown="emit('focusPane')"
  >
    <!-- 顶部文件信息与操作栏（跟随应用 8 套主题） -->
    <header class="ql-header">
      <div class="ql-title-group">
        <span class="ql-badge">{{ formatBadge }}</span>
        <div class="ql-title-meta">
          <div class="ql-title-row">
            <select
              v-if="hasSwitcher"
              class="ql-file-select"
              :value="item.id"
              :title="`切换当前预览文件：${item.name}`"
              :aria-label="`切换预览文件，当前为 ${item.name}`"
              @change="onSelectEntryChange"
            >
              <option v-for="entry in entries" :key="entry.id" :value="entry.id">
                {{ entry.name }}
              </option>
            </select>
            <h2 v-else class="ql-filename" :title="item.name">{{ item.name }}</h2>
            <span v-if="hasDirtyChanges" class="ql-dirty-dot" title="有未保存修改" aria-label="有未保存修改">
              ● 未保存
            </span>
          </div>
          <p v-if="!compact" class="ql-submeta">
            <span>{{ sizeText }}</span>
            <span v-if="preview?.kind === 'image' && imageSize.width">{{ imageSize.width }} × {{ imageSize.height }}</span>
            <span v-if="modifiedText">{{ modifiedText }}</span>
          </p>
        </div>
      </div>

      <div class="ql-actions">
        <div v-if="canStep && !isEditing" class="ql-nav-group" role="group" aria-label="切换上/下文件">
          <button type="button" class="ql-icon-btn" title="上一个文件 (←)" aria-label="上一个文件" @click="emit('prev')">
            <Icon name="back" :size="14" />
          </button>
          <span class="ql-counter">{{ currentIndex + 1 }} / {{ totalCount }}</span>
          <button type="button" class="ql-icon-btn" title="下一个文件 (→)" aria-label="下一个文件" @click="emit('next')">
            <Icon name="chevron-right" :size="14" />
          </button>
        </div>

        <!-- 编辑 / 保存 / 完成只读切换（纯文本 & CSV 原路径直写） -->
        <template v-if="canEditText">
          <template v-if="isEditing">
            <button
              type="button"
              class="ql-btn ql-btn-primary"
              :disabled="editSaving || !hasDirtyChanges"
              title="保存修改并直接写回原文件 (Ctrl+S)"
              @click="saveEdits(false)"
            >
              <Icon name="save" :size="13" />
              <span>{{ editSaving ? '保存中…' : '保存' }}</span>
            </button>
            <button
              v-if="hasDirtyChanges"
              type="button"
              class="ql-btn"
              :disabled="editSaving"
              title="放弃本次未保存修改"
              @click="confirmDiscard = true"
            >
              放弃
            </button>
            <button
              type="button"
              class="ql-btn"
              :disabled="editSaving"
              title="退出编辑，返回只读预览"
              @click="requestExitEdit"
            >
              完成只读
            </button>
          </template>
          <button
            v-else
            type="button"
            class="ql-btn"
            :disabled="loading || editLoading"
            :title="isCsv ? '进入 CSV 编辑模式（可双击单元格或源码编辑并直接保存回原文件）' : '进入编辑模式（修改直接保存回原路径，不生成副本）'"
            @click="enterEditMode(isCsv ? 'csv-table' : 'text')"
          >
            <Icon name="edit" :size="13" />
            <span>{{ editLoading ? '读取中…' : '编辑' }}</span>
          </button>
        </template>
        <button
          v-else-if="isComplexReadonly"
          type="button"
          class="ql-btn ql-btn-muted"
          title="该复杂格式仅支持只读预览，点击查看编辑说明"
          @click="readonlyGuideVisible = !readonlyGuideVisible"
        >
          <Icon name="edit" :size="13" />
          <span>只读</span>
        </button>

        <button
          v-if="!item.isDir && item.available"
          type="button"
          class="ql-btn"
          :class="{ 'ql-btn-primary': !isEditing }"
          :title="isDesktop ? '用系统默认程序打开此文件' : '下载原文件（桌面版直接调用系统默认程序打开）'"
          @click="emit('openSystem')"
        >
          <Icon name="external" :size="13" />
          <span v-if="!compact">系统打开</span>
        </button>
        <button
          v-if="!compact"
          type="button"
          class="ql-btn"
          title="打开所在文件夹"
          @click="emit('reveal')"
        >
          <Icon name="folder" :size="13" />
          <span>所在位置</span>
        </button>
        <button
          v-if="showCloseButton"
          type="button"
          class="ql-icon-btn ql-close-btn"
          title="关闭预览 (Esc)"
          aria-label="关闭快速预览"
          @click="emit('close')"
        >
          <Icon name="close" :size="14" />
        </button>
      </div>
    </header>

    <!-- 放弃修改内联确认条 -->
    <div v-if="confirmDiscard" class="ql-banner-row ql-banner-warn" role="alert">
      <span class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>当前文件有未保存修改：</span>
      </span>
      <div class="ql-banner-actions">
        <button type="button" class="ql-chip-btn is-active" :disabled="editSaving" @click="saveAndContinueDiscardPrompt">
          {{ editSaving ? '保存中…' : '保存并继续' }}
        </button>
        <button type="button" class="ql-chip-btn ql-chip-danger" :disabled="editSaving" @click="confirmDiscardChanges">放弃修改</button>
        <button type="button" class="ql-chip-btn" :disabled="editSaving" @click="cancelDiscardPrompt">取消</button>
      </div>
    </div>

    <!-- 并发修改乐观锁冲突内联确认条 -->
    <div v-else-if="saveConflict" class="ql-banner-row ql-banner-error" role="alert">
      <span class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>{{ editError || '文件已被其他窗口或外部程序修改，请选择处理方式：' }}</span>
      </span>
      <div class="ql-banner-actions">
        <button type="button" class="ql-chip-btn ql-chip-danger" :disabled="editSaving" @click="saveEdits(true)">覆盖保存</button>
        <button type="button" class="ql-chip-btn is-active" :disabled="editSaving" @click="reloadAfterConflict">重新加载</button>
        <button type="button" class="ql-chip-btn" :disabled="editSaving" @click="saveConflict = false; editError = ''">取消</button>
      </div>
    </div>

    <!-- 复杂格式只读保护引导条 -->
    <div v-else-if="readonlyGuideVisible && isComplexReadonly" class="ql-banner-row ql-banner-guide" role="status">
      <span class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>该复杂格式为防丢失样式/公式，暂仅支持只读预览，可点「系统打开」用原生应用编辑。</span>
      </span>
      <div class="ql-banner-actions">
        <button v-if="item.available" type="button" class="ql-chip-btn is-active" @click="emit('openSystem')">系统打开</button>
        <button type="button" class="ql-chip-btn" @click="readonlyGuideVisible = false">知道了</button>
      </div>
    </div>

    <!-- 编辑错误提示条 -->
    <div v-else-if="editError" class="ql-banner-row ql-banner-error" role="alert">
      <span class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>{{ editError }}</span>
      </span>
      <button type="button" class="ql-chip-btn" @click="editError = ''">关闭</button>
    </div>

    <!-- 编辑模式内联说明条（如 CSV 超 500×50 自动切源码提示） -->
    <div v-else-if="editNotice" class="ql-banner-row ql-banner-warn" role="status">
      <span class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>{{ editNotice }}</span>
      </span>
      <button type="button" class="ql-chip-btn" @click="editNotice = ''">知道了</button>
    </div>

    <!-- 截断提示 / 复制即时反馈条 -->
    <div v-else-if="copiedTip || (preview?.notice && preview.kind !== 'legacy-office' && preview.kind !== 'folder' && preview.kind !== 'info')" class="ql-banner-row">
      <span v-if="preview?.notice && preview.kind !== 'legacy-office' && preview.kind !== 'folder' && preview.kind !== 'info'" class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>{{ preview.notice }}</span>
      </span>
      <span v-if="copiedTip" class="ql-copied-pill" role="status">
        <Icon name="check" :size="12" />
        <span>{{ copiedTip }}</span>
      </span>
    </div>

    <!-- 主内容渲染与编辑舞台（使用独立纸感浅色 / 中性深色皮肤，不随应用花哨主题染花） -->
    <div class="ql-stage" :data-reader-theme="readerTheme">
      <div v-if="loading || docxLoading || editLoading" class="ql-empty-state" role="status">
        <span class="ql-spinner" aria-hidden="true" />
        <p>{{ editLoading ? '正在读取完整文本…' : docxLoading ? '正在解析 Word 文档排版…' : '正在读取文件内容…' }}</p>
      </div>

      <div v-else-if="error || docxError" class="ql-empty-state">
        <Icon name="info" :size="28" />
        <strong>预览读取失败</strong>
        <p class="ql-error-text" role="alert">{{ error || docxError }}</p>
        <div class="ql-empty-actions">
          <button type="button" class="ql-reader-btn" @click="emit('retry')">重新读取</button>
          <button v-if="item.available" type="button" class="ql-reader-btn ql-reader-btn-primary" @click="emit('openSystem')">用系统默认程序打开</button>
        </div>
      </div>

      <!-- 纯文本 / CSV 源码编辑模式 -->
      <div v-else-if="isEditing && (editModeKind === 'text' || editModeKind === 'csv-source')" class="ql-text-wrap">
        <div class="ql-subbar">
          <span class="ql-subbar-label">
            {{ isCsv ? 'CSV 源码编辑' : isMarkdown ? 'Markdown 编辑' : '纯文本编辑' }} · {{ editorLineCount }} 行 · 直接保存回原路径
          </span>
          <div class="ql-subbar-tools">
            <button
              v-if="isCsv && !activeSheet?.truncated"
              type="button"
              class="ql-reader-chip"
              @click="switchCsvEditMode('csv-table')"
            >
              切到表格编辑
            </button>
            <button type="button" class="ql-reader-chip" @click="copyFullText">
              <Icon name="copy" :size="11" />
              <span>复制全文</span>
            </button>
          </div>
        </div>
        <textarea
          ref="editorTextarea"
          v-model="editDraft"
          class="ql-editor-textarea scroll-y"
          spellcheck="false"
          :aria-label="`编辑 ${item.name}`"
          @keydown="onEditorKeydown"
        />
      </div>

      <template v-else-if="preview">
        <!-- 1. PDF 预览 -->
        <div v-if="preview.kind === 'pdf'" class="ql-pdf-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">PDF 文档阅读（只读）</span>
            <div class="ql-subbar-tools">
              <button type="button" class="ql-reader-chip" :disabled="pdfZoom <= 60" @click="pdfZoom = Math.max(60, pdfZoom - 20)">−</button>
              <span class="ql-zoom-val">{{ pdfZoom }}%</span>
              <button type="button" class="ql-reader-chip" :disabled="pdfZoom >= 200" @click="pdfZoom = Math.min(200, pdfZoom + 20)">+</button>
              <button type="button" class="ql-reader-chip" @click="pdfZoom = 100">适配</button>
            </div>
          </div>
          <div v-if="pdfBlobUrl" class="ql-pdf-scroll scroll-y">
            <iframe
              :key="pdfBlobUrl"
              class="ql-pdf-frame"
              :style="pdfFrameStyle"
              :src="pdfBlobUrl"
              :title="`${item.name} PDF 预览`"
            />
          </div>
          <div v-else class="ql-empty-state">
            <p>未能加载 PDF 数据流，请点击「系统打开」查看。</p>
          </div>
        </div>

        <!-- 2. Excel / CSV 多工作表结构化表格预览（CSV 支持双击单元格编辑 & 源码编辑） -->
        <div v-else-if="preview.kind === 'spreadsheet'" class="ql-sheet-wrap">
          <div class="ql-subbar">
            <div class="ql-sheet-tabs" role="tablist" aria-label="工作表切换">
              <button
                v-for="(sheet, idx) in sheets"
                :key="`${sheet.name}-${idx}`"
                type="button"
                role="tab"
                class="ql-sheet-tab"
                :class="{ 'is-active': idx === sheetIndex }"
                :aria-selected="idx === sheetIndex"
                @click="sheetIndex = idx"
              >
                {{ sheet.name }}
              </button>
              <button
                v-if="isCsv && isEditing && editModeKind === 'csv-table'"
                type="button"
                class="ql-reader-chip"
                @click="switchCsvEditMode('csv-source')"
              >
                切到源码编辑
              </button>
            </div>
            <div class="ql-sheet-search-box">
              <Icon name="search" :size="12" />
              <input
                v-model="sheetQuery"
                type="search"
                class="ql-sheet-search"
                placeholder="搜索单元格…"
                aria-label="搜索表格单元格"
              />
              <span v-if="normalizedQuery" class="ql-match-count">{{ totalSheetMatches }} 处</span>
            </div>
          </div>

          <div v-if="activeSheet && effectiveSheetRows.length" class="ql-table-scroll scroll-y">
            <table class="ql-table">
              <tbody>
                <tr
                  v-for="(row, rIdx) in filteredSheetRows"
                  :key="row.rowNo"
                  :class="{ 'is-header-row': row.rowNo === 1 && rIdx === 0 }"
                >
                  <th class="ql-row-idx" scope="row">{{ row.rowNo }}</th>
                  <td
                    v-for="(cell, cIdx) in row.cells"
                    :key="cIdx"
                    class="ql-cell"
                    :class="{
                      'is-match': cellMatches(cell),
                      'is-editable': isCsv && item.available,
                      'is-editing': editingCell?.row === row.rowIdx && editingCell?.col === cIdx
                    }"
                    :title="isCsv ? `${cell}（单击复制，双击编辑）` : (cell ? `${cell}（单击复制）` : '')"
                    @click="copyCell(cell)"
                    @dblclick.stop="startCellEdit(row.rowIdx, cIdx, cell)"
                  >
                    <input
                      v-if="editingCell?.row === row.rowIdx && editingCell?.col === cIdx"
                      ref="cellInputEl"
                      v-model="editingCellValue"
                      type="text"
                      class="ql-cell-input"
                      @click.stop
                      @blur="commitCellEdit"
                      @keydown.enter.prevent="commitCellEdit"
                      @keydown.esc.prevent.stop="cancelCellEdit"
                    />
                    <template v-else>{{ cell }}</template>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div v-else class="ql-empty-state">
            <p>当前工作表为空。</p>
          </div>

          <div v-if="activeSheet" class="ql-sheet-foot">
            <span>共 {{ activeSheet.totalRows }} 行 × {{ activeSheet.totalCols }} 列{{ activeSheet.truncated ? '（已按预览上限截断）' : '' }}</span>
            <span>{{ isCsv ? '单击复制 · 双击单元格可直接编辑，Ctrl+S 保存回原文件' : '只读预览（防丢失样式/公式）· 单击单元格复制' }}</span>
          </div>
        </div>

        <!-- 3. Word (.docx) 语义阅读预览 -->
        <div v-else-if="preview.kind === 'docx'" class="ql-doc-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">Word 文档阅读模式（只读保护）</span>
            <span class="ql-subbar-hint">防丢失样式与批注，如需编辑请点「系统打开」</span>
          </div>
          <article
            v-if="docxHtml"
            class="ql-doc-paper scroll-y"
            v-html="docxHtml"
          />
          <div v-else class="ql-empty-state">
            <p>{{ preview.notice || '该 Word 文档暂无可提取正文，可点击「系统打开」查看。' }}</p>
          </div>
        </div>

        <!-- 4. 图片预览 -->
        <div v-else-if="preview.kind === 'image'" class="ql-image-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">图片快速预览</span>
            <div class="ql-subbar-tools" role="group" aria-label="图片缩放模式">
              <button type="button" class="ql-reader-chip" :class="{ 'is-active': imageMode === 'fit' }" @click="imageMode = 'fit'">适应窗口</button>
              <button type="button" class="ql-reader-chip" :class="{ 'is-active': imageMode === 'actual' }" @click="imageMode = 'actual'">原始比例 1:1</button>
            </div>
          </div>
          <div v-if="imageFailed" class="ql-empty-state">
            <Icon name="image" :size="28" />
            <strong>图片暂时无法显示</strong>
            <button type="button" class="ql-reader-btn" @click="emit('retry')">重新读取</button>
          </div>
          <div v-else class="ql-image-canvas scroll-y" :class="{ 'is-actual': imageMode === 'actual' }">
            <img
              :src="preview.dataUri ?? undefined"
              :alt="item.name"
              draggable="false"
              @load="handleImageLoad"
              @error="imageFailed = true"
            />
          </div>
        </div>

        <!-- 5. 文本 / Markdown / JSON / 代码预览 -->
        <div v-else-if="preview.kind === 'text'" class="ql-text-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">{{ isMarkdown ? 'Markdown 文档' : isJson ? 'JSON 数据' : '纯文本 / 代码' }} · {{ textLines.length }} 行</span>
            <div class="ql-subbar-tools">
              <template v-if="isMarkdown">
                <button type="button" class="ql-reader-chip" :class="{ 'is-active': mdViewMode === 'rendered' }" @click="mdViewMode = 'rendered'">阅读排版</button>
                <button type="button" class="ql-reader-chip" :class="{ 'is-active': mdViewMode === 'source' }" @click="mdViewMode = 'source'">源码行号</button>
              </template>
              <button v-if="isJson" type="button" class="ql-reader-chip" :class="{ 'is-active': jsonPretty }" @click="jsonPretty = !jsonPretty">
                {{ jsonPretty ? '已格式化' : '原始文本' }}
              </button>
              <button type="button" class="ql-reader-chip" @click="copyFullText">
                <Icon name="copy" :size="11" />
                <span>复制全文</span>
              </button>
            </div>
          </div>
          <article
            v-if="isMarkdown && mdViewMode === 'rendered'"
            class="ql-doc-paper scroll-y"
            v-html="markdownHtml"
          />
          <div v-else class="ql-code-scroll scroll-y" tabindex="0">
            <ol class="ql-code-lines">
              <li v-for="(line, idx) in textLines" :key="idx">
                <span class="ql-line-no" aria-hidden="true">{{ idx + 1 }}</span>
                <span class="ql-line-text">{{ line || ' ' }}</span>
              </li>
            </ol>
          </div>
        </div>

        <!-- 6. 音频 / 视频原生播放 -->
        <div v-else-if="preview.kind === 'audio' || preview.kind === 'video'" class="ql-media-wrap">
          <video
            v-if="preview.kind === 'video'"
            class="ql-video"
            controls
            preload="metadata"
            :src="mediaSrc"
          />
          <div v-else class="ql-audio-card">
            <span class="ql-audio-icon"><Icon name="volume" :size="28" /></span>
            <strong>{{ item.name }}</strong>
            <audio class="ql-audio" controls preload="metadata" :src="mediaSrc" />
          </div>
        </div>

        <!-- 7. 旧版 Office (.doc/.ppt) / 文件夹 / 通用元信息兜底卡 -->
        <div v-else class="ql-empty-state ql-meta-card">
          <span class="ql-meta-icon">
            <Icon :name="preview.kind === 'folder' ? 'folder' : 'text'" :size="28" />
          </span>
          <span class="ql-meta-ext">{{ formatBadge }}</span>
          <strong>{{ item.name }}</strong>
          <p class="ql-meta-desc">{{ preview.notice || '此格式暂不支持内容预览，可用系统默认程序打开查看。' }}</p>
          <dl class="ql-meta-dl">
            <div><dt>大小</dt><dd>{{ sizeText }}</dd></div>
            <div v-if="modifiedText"><dt>修改时间</dt><dd>{{ modifiedText }}</dd></div>
            <div><dt>路径</dt><dd>{{ item.path }}</dd></div>
          </dl>
          <div class="ql-empty-actions">
            <button v-if="!item.isDir && item.available" type="button" class="ql-reader-btn ql-reader-btn-primary" @click="emit('openSystem')">
              <Icon name="external" :size="13" />
              <span>用系统默认程序打开</span>
            </button>
            <button type="button" class="ql-reader-btn" @click="emit('reveal')">
              <Icon name="folder" :size="13" />
              <span>打开所在位置</span>
            </button>
          </div>
        </div>
      </template>
    </div>

    <!-- 底部快捷键与路径栏 -->
    <footer class="ql-footer">
      <span class="ql-path" :title="item.path">{{ item.path }}</span>
      <span v-if="!compact" class="ql-kbd-hints">
        <template v-if="isEditing"><kbd>Ctrl+S</kbd> 保存原文件 · <kbd>Esc</kbd> 退出编辑</template>
        <template v-else>
          <template v-if="canStep"><kbd>←</kbd><kbd>→</kbd> 切换 · </template>
          <kbd>Esc</kbd> 关闭
        </template>
      </span>
    </footer>
  </section>
</template>

<style scoped>
.ql-shell {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  background: var(--surface);
  color: var(--text);
  border: 1px solid var(--line-strong);
  border-radius: var(--r-card, 14px);
  overflow: hidden;
  font-family: var(--font-sans);
  box-shadow: 0 24px 64px rgb(0 0 0 / 0.42), inset 0 1px 0 var(--island-top-sheen, rgb(255 255 255 / 0.06));
}
.ql-shell.is-standalone {
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.ql-shell.is-compact {
  border: 1px solid var(--line);
  border-radius: 0;
  box-shadow: none;
}
.ql-shell.is-compact.is-focused {
  border-color: color-mix(in srgb, var(--accent) 55%, var(--line-strong));
}

.ql-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-2);
}
.ql-shell.is-compact .ql-header {
  padding: 4px 8px;
  gap: 8px;
}

.ql-title-group {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.ql-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 38px;
  height: 22px;
  padding: 0 4px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  background: var(--accent-weak);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
}

.ql-title-meta {
  min-width: 0;
  flex: 1;
}

.ql-title-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.ql-filename {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ql-file-select {
  max-width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 4px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  text-overflow: ellipsis;
}
.ql-file-select:hover {
  border-color: var(--line-strong);
}
.ql-file-select:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.ql-dirty-dot {
  flex: none;
  display: inline-flex;
  align-items: center;
  padding: 1px 4px;
  border-radius: 999px;
  background: var(--warning-weak, rgba(245, 158, 11, 0.16));
  color: var(--warning, #f59e0b);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.ql-submeta {
  margin: 4px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.ql-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
}

.ql-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid transparent;
  background: var(--fill-2);
}

.ql-counter {
  padding: 0 4px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.ql-btn,
.ql-icon-btn,
.ql-chip-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid transparent;
  background: var(--fill-2);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.ql-btn {
  height: 26px;
  padding: 0 8px;
  white-space: nowrap;
}
.ql-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.ql-btn:hover:not(:disabled),
.ql-icon-btn:hover:not(:disabled),
.ql-chip-btn:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.ql-btn-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text, #fff);
  font-weight: 600;
}

.ql-btn-primary:hover:not(:disabled) {
  background: var(--accent-hover, var(--accent));
  border-color: var(--accent-hover, var(--accent));
  color: var(--accent-text, #fff);
}

.ql-btn-muted {
  color: var(--text-3);
}

.ql-icon-btn {
  width: 24px;
  height: 24px;
  padding: 0;
}

.ql-close-btn {
  width: 26px;
  height: 26px;
}

.ql-chip-btn {
  height: 22px;
  padding: 0 8px;
  font-size: 11px;
}

.ql-chip-btn.is-active {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 600;
}

.ql-chip-danger {
  border-color: var(--danger);
  background: var(--danger-weak, rgba(239, 68, 68, 0.14));
  color: var(--danger);
  font-weight: 600;
}

.ql-banner-row {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 11px;
}
.ql-banner-warn {
  background: color-mix(in srgb, var(--warning, #f59e0b) 12%, var(--surface));
}
.ql-banner-error {
  background: color-mix(in srgb, var(--danger, #ef4444) 12%, var(--surface));
  color: var(--danger);
}
.ql-banner-guide {
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
}
.ql-banner-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.ql-notice-pill,
.ql-copied-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ql-notice-pill {
  color: var(--text-2);
}
.ql-banner-error .ql-notice-pill {
  color: var(--danger);
}

.ql-copied-pill {
  margin-left: auto;
  color: var(--success, var(--accent));
  font-weight: 600;
}

/* =====================================================================
 * 预览内容区独立深/浅色皮肤（完全隔离外层星舰/像素/蓝晒/霓虹花哨主题）
 * ===================================================================== */
.ql-stage {
  --ql-bg: #fcfcfb;
  --ql-surface: #f4f3ef;
  --ql-surface-2: #eae8e1;
  --ql-text: #1f2328;
  --ql-text-2: #57606a;
  --ql-text-3: #768390;
  --ql-line: #e2e0d8;
  --ql-line-strong: #cfccc2;
  --ql-accent: #1d4ed8;
  --ql-accent-text: #ffffff;
  --ql-accent-weak: rgba(29, 78, 216, 0.11);
  --ql-hover: rgba(31, 35, 40, 0.05);
  --ql-danger: #dc2626;
  color-scheme: light;

  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--ql-bg);
  color: var(--ql-text);
  font-family: var(--font-sans);
}

.ql-stage[data-reader-theme='dark'] {
  --ql-bg: #181a1f;
  --ql-surface: #20242b;
  --ql-surface-2: #292e37;
  --ql-text: #e6edf3;
  --ql-text-2: #a5b1be;
  --ql-text-3: #788492;
  --ql-line: #2e343e;
  --ql-line-strong: #404856;
  --ql-accent: #60a5fa;
  --ql-accent-text: #0f172a;
  --ql-accent-weak: rgba(96, 165, 250, 0.16);
  --ql-hover: rgba(255, 255, 255, 0.06);
  --ql-danger: #f87171;
  color-scheme: dark;
}

.ql-reader-btn,
.ql-reader-chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: 6px;
  border: 1px solid var(--ql-line-strong);
  background: var(--ql-bg);
  color: var(--ql-text-2);
  font-family: var(--font-sans);
  cursor: pointer;
  transition: background-color var(--dur-fast) var(--ease), border-color var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}
.ql-reader-btn {
  height: 28px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 500;
}
.ql-reader-btn-primary {
  background: var(--ql-accent);
  border-color: var(--ql-accent);
  color: var(--ql-accent-text);
  font-weight: 600;
}
.ql-reader-chip {
  height: 23px;
  padding: 0 8px;
  font-size: 11px;
  font-weight: 500;
}
.ql-reader-chip:hover:not(:disabled),
.ql-reader-btn:hover:not(:disabled):not(.ql-reader-btn-primary) {
  background: var(--ql-hover);
  color: var(--ql-text);
}
.ql-reader-chip.is-active {
  background: var(--ql-accent-weak);
  border-color: var(--ql-accent);
  color: var(--ql-accent);
  font-weight: 600;
}
.ql-reader-chip:disabled {
  opacity: 0.45;
  cursor: default;
}

.ql-subbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 12px;
  border-bottom: 1px solid var(--ql-line);
  background: var(--ql-surface);
}

.ql-subbar-label {
  font-size: 12px;
  font-weight: 600;
  color: var(--ql-text-2);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ql-subbar-hint {
  font-size: 11px;
  color: var(--ql-text-3);
  white-space: nowrap;
}

.ql-subbar-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.ql-zoom-val {
  min-width: 38px;
  text-align: center;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--ql-text-2);
  font-variant-numeric: tabular-nums;
}

/* PDF / 表格 / 文档 / 图片 / 文本 / 媒体通用容器 */
.ql-pdf-wrap,
.ql-sheet-wrap,
.ql-doc-wrap,
.ql-image-wrap,
.ql-text-wrap,
.ql-media-wrap {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.ql-pdf-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--ql-surface);
}

.ql-pdf-frame {
  display: block;
  width: 100%;
  height: 100%;
  margin: 0 auto;
  border: 0;
  background: var(--ql-surface);
}

/* 纯文本 / CSV 源码编辑器 */
.ql-editor-textarea {
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  margin: 0;
  padding: 12px 16px;
  border: 0;
  outline: none;
  resize: none;
  background: var(--ql-bg);
  color: var(--ql-text);
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.68;
  tab-size: 2;
  user-select: text;
}

/* Excel / CSV */
.ql-sheet-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  min-width: 0;
  flex: 1;
}

.ql-sheet-tab {
  flex: none;
  height: 23px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--ql-line-strong);
  background: var(--ql-bg);
  color: var(--ql-text-2);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.ql-sheet-tab.is-active {
  background: var(--ql-accent-weak);
  border-color: var(--ql-accent);
  color: var(--ql-accent);
  font-weight: 600;
}

.ql-sheet-search-box {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--ql-line-strong);
  background: var(--ql-bg);
  color: var(--ql-text-3);
}

.ql-sheet-search {
  width: 120px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--ql-text);
  font-size: 12px;
}

.ql-match-count {
  font-size: 11px;
  color: var(--ql-accent);
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.ql-table-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  background: var(--ql-bg);
}

.ql-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.ql-table th,
.ql-table td {
  padding: 4px 8px;
  border-right: 1px solid var(--ql-line);
  border-bottom: 1px solid var(--ql-line);
  text-align: left;
  white-space: nowrap;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ql-row-idx {
  position: sticky;
  left: 0;
  z-index: 1;
  width: 40px;
  text-align: center;
  background: var(--ql-surface);
  color: var(--ql-text-3);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
}

.ql-table tr.is-header-row td {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--ql-surface);
  color: var(--ql-text);
  font-weight: 600;
}

.ql-table tr.is-header-row .ql-row-idx {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 3;
}

.ql-cell {
  cursor: pointer;
  color: var(--ql-text);
  transition: background-color var(--dur-fast) var(--ease);
}

.ql-cell:hover {
  background: var(--ql-hover);
}

.ql-cell.is-match {
  background: var(--ql-accent-weak);
  color: var(--ql-accent);
  font-weight: 600;
}

.ql-cell.is-editing {
  padding: 4px 4px;
  background: var(--ql-bg);
}

.ql-cell-input {
  width: 100%;
  min-width: 80px;
  height: 24px;
  padding: 0 4px;
  border: 1.5px solid var(--ql-accent);
  border-radius: 4px;
  outline: none;
  background: var(--ql-bg);
  color: var(--ql-text);
  font-family: inherit;
  font-size: 12px;
}

.ql-sheet-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 12px;
  border-top: 1px solid var(--ql-line);
  background: var(--ql-surface);
  font-size: 11px;
  color: var(--ql-text-3);
  font-variant-numeric: tabular-nums;
}

/* Word (.docx) & Markdown 阅读纸张 */
.ql-doc-paper {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 28px;
  line-height: 1.75;
  font-size: 13px;
  color: var(--ql-text);
  background: var(--ql-bg);
  user-select: text;
}
.ql-shell.is-compact .ql-doc-paper {
  padding: 12px 16px;
  font-size: 13px;
}

.ql-doc-paper :deep(h1),
.ql-doc-paper :deep(h2),
.ql-doc-paper :deep(h3),
.ql-doc-paper :deep(h4) {
  margin: 1.1em 0 0.45em;
  line-height: 1.35;
  color: var(--ql-text);
}

.ql-doc-paper :deep(h1:first-child),
.ql-doc-paper :deep(h2:first-child) {
  margin-top: 0;
}

.ql-doc-paper :deep(p) {
  margin: 0 0 0.75em;
  color: var(--ql-text);
}

.ql-doc-paper :deep(ul),
.ql-doc-paper :deep(ol) {
  margin: 0 0 0.85em;
  padding-left: 1.5em;
}

.ql-doc-paper :deep(li) {
  margin-bottom: 0.3em;
}

.ql-doc-paper :deep(a) {
  color: var(--ql-accent);
  text-decoration: underline;
}

.ql-doc-paper :deep(blockquote) {
  margin: 0.8em 0;
  padding: 4px 12px;
  border-left: 3px solid var(--ql-accent);
  background: var(--ql-surface);
  color: var(--ql-text-2);
  border-radius: 0 6px 6px 0;
}

.ql-doc-paper :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--ql-surface);
  color: var(--ql-text);
  font-family: var(--font-mono);
  font-size: 12px;
}

.ql-doc-paper :deep(pre) {
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--ql-line);
  background: var(--ql-surface);
  overflow-x: auto;
}

.ql-doc-paper :deep(pre code) {
  padding: 0;
  background: transparent;
}

.ql-doc-paper :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 0.9em 0;
  font-size: 13px;
}

.ql-doc-paper :deep(th),
.ql-doc-paper :deep(td) {
  padding: 8px 8px;
  border: 1px solid var(--ql-line-strong);
  text-align: left;
}

.ql-doc-paper :deep(th) {
  background: var(--ql-surface);
  font-weight: 600;
}

.ql-doc-paper :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: 8px;
}

/* 文本 / 代码行号 */
.ql-code-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 8px 0;
  background: var(--ql-bg);
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.66;
  user-select: text;
}

.ql-code-lines {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ql-code-lines li {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  padding: 0 12px 0 4px;
}

.ql-code-lines li:hover {
  background: var(--ql-hover);
}

.ql-line-no {
  padding-right: 12px;
  text-align: right;
  color: var(--ql-text-3);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.ql-line-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ql-text);
}

/* 图片 */
.ql-image-canvas {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  display: grid;
  place-items: center;
  padding: 16px;
  background-color: var(--ql-surface);
  background-image: conic-gradient(var(--ql-surface-2) 25%, transparent 0 50%, var(--ql-surface-2) 0 75%, transparent 0);
  background-size: 16px 16px;
}

.ql-image-canvas img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.22);
}

.ql-image-canvas.is-actual {
  place-items: start;
}

.ql-image-canvas.is-actual img {
  max-width: none;
  max-height: none;
}

/* 音视频 */
.ql-media-wrap {
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: var(--ql-surface);
}

.ql-video {
  max-width: 100%;
  max-height: 100%;
  border-radius: 8px;
  background: #000; /* theme-safe: 视频播放画布黑底 */
}

.ql-audio-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: min(460px, 100%);
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--ql-line);
  background: var(--ql-bg);
}

.ql-audio-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--ql-accent-weak);
  color: var(--ql-accent);
}

.ql-audio {
  width: 100%;
}

/* 空态 / 报错 / 旧版办公元信息卡 */
.ql-empty-state {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 28px 24px;
  text-align: center;
  color: var(--ql-text-2);
  background: var(--ql-bg);
}

.ql-empty-state strong {
  font-size: 13px;
  color: var(--ql-text);
}

.ql-empty-state p {
  margin: 0;
  max-width: 440px;
  font-size: 13px;
  line-height: 1.6;
}

.ql-error-text {
  color: var(--ql-danger);
}

.ql-meta-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 12px;
  background: var(--ql-surface);
  border: 1px solid var(--ql-line);
  color: var(--ql-accent);
}

.ql-meta-ext {
  padding: 4px 8px;
  border-radius: 6px;
  background: var(--ql-accent-weak);
  color: var(--ql-accent);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}

.ql-meta-dl {
  margin: 4px 0 4px;
  width: min(440px, 100%);
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--ql-line);
  background: var(--ql-surface);
  text-align: left;
  font-size: 12px;
}

.ql-meta-dl > div {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 8px;
  padding: 4px 0;
}

.ql-meta-dl dt {
  color: var(--ql-text-3);
}

.ql-meta-dl dd {
  margin: 0;
  color: var(--ql-text);
  overflow-wrap: anywhere;
  user-select: text;
}

.ql-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
}

.ql-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--ql-line-strong);
  border-top-color: var(--ql-accent);
  animation: ql-spin 0.8s linear infinite;
}

@keyframes ql-spin {
  to { transform: rotate(360deg); }
}

.ql-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 4px 12px;
  border-top: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 11px;
  color: var(--text-3);
}

.ql-path {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}

.ql-kbd-hints {
  flex: none;
  white-space: nowrap;
}

.ql-kbd-hints kbd {
  display: inline-block;
  padding: 1px 4px;
  margin: 0 4px;
  border-radius: 4px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 11px;
}
</style>
