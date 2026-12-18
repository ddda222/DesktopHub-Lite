/**
 * 轻量多格式快速预览（Quick Look）核心视图组件：
 * - 供桌面端自定义无边框独立窗口（QuickLookWindow，含单栏与多文件分屏）复用；
 * - 支持 PDF、Excel（.xlsx/.xls/.csv 多工作表 + 搜索高亮 + 单击复制 + CSV 双击编辑/源码编辑直写原路径）、
 *   Word（.docx mammoth 语义排版）、旧版 .doc/.ppt 元信息卡、图片缩放、
 *   纯文本/Markdown/JSON/代码/.editorconfig（行号 + 渲染切换 + 直接编辑写回原路径 + Ctrl+S）、音视频原生播放；
 * - 预览内容区采用独立纸感浅色 / 中性深色阅读皮肤。
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type SyntheticEvent
} from 'react'
import Icon from '@/components/Icon'
import { GlassLayer } from '@/components/liquid-glass'
import { copyIslandText } from '@/lib/desktop/desktop'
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
import './files.css'

export interface QuickLookViewerProps {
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
  /** 预览内容区独立深/浅色皮肤 */
  readerTheme?: QuickLookReaderTheme
  /** 当前格子是否处于焦点（多格分屏时用于控制快捷键归属） */
  focused?: boolean
  /** 多格分屏紧凑排版模式 */
  compact?: boolean
  /** 是否由外层窗口统一处理 Esc 关闭（编辑态下本组件始终优先处理 Esc） */
  disableEscapeClose?: boolean
  onClose?: () => void
  onPrev?: () => void
  onNext?: () => void
  onOpenSystem?: () => void
  onReveal?: () => void
  onRetry?: () => void
  onSelectItem?: (id: string) => void
  onSaved?: (payload: QuickLookSavedPayload) => void
  onDirtyChange?: (dirty: boolean) => void
  onFocusPane?: () => void
}

export interface QuickLookViewerHandle {
  hasDirtyChanges: () => boolean
  isEditing: () => boolean
  saveEdits: (force?: boolean) => Promise<boolean>
  discardAndReset: () => void
}

export const QuickLookViewer = forwardRef<QuickLookViewerHandle, QuickLookViewerProps>(
  function QuickLookViewer(
    {
      item,
      preview,
      loading,
      error,
      currentIndex,
      totalCount,
      entries = [],
      standalone = false,
      showCloseButton = true,
      readerTheme = 'light',
      focused = true,
      compact = false,
      disableEscapeClose = false,
      onClose,
      onPrev,
      onNext,
      onOpenSystem,
      onReveal,
      onRetry,
      onSelectItem,
      onSaved,
      onDirtyChange,
      onFocusPane
    },
    ref
  ) {
    const [sheetIndex, setSheetIndex] = useState(0)
    const [sheetQuery, setSheetQuery] = useState('')
    const [copiedTip, setCopiedTip] = useState('')
    const [imageMode, setImageMode] = useState<'fit' | 'actual'>('fit')
    const [imageSize, setImageSize] = useState({ width: 0, height: 0 })
    const [imageFailed, setImageFailed] = useState(false)
    const [mdViewMode, setMdViewMode] = useState<'rendered' | 'source'>('rendered')
    const [jsonPretty, setJsonPretty] = useState(true)
    const [docxHtml, setDocxHtml] = useState('')
    const [docxLoading, setDocxLoading] = useState(false)
    const [docxError, setDocxError] = useState('')
    const [pdfBlobUrl, setPdfBlobUrl] = useState('')
    const [mediaBlobUrl, setMediaBlobUrl] = useState('')
    const [pdfZoom, setPdfZoom] = useState(100)

    // 编辑模式相关状态（纯文本直写 + CSV 表格/源码双模式直写，绝不复制副本）
    const [isEditing, setIsEditing] = useState(false)
    const [editModeKind, setEditModeKind] = useState<'text' | 'csv-table' | 'csv-source'>('text')
    const [editOriginal, setEditOriginal] = useState('')
    const [editDraft, setEditDraft] = useState('')
    const [editBaseModifiedMs, setEditBaseModifiedMs] = useState<number | null>(null)
    const [editLoading, setEditLoading] = useState(false)
    const [editSaving, setEditSaving] = useState(false)
    const [editError, setEditError] = useState('')
    const [editNotice, setEditNotice] = useState('')
    const [saveConflict, setSaveConflict] = useState(false)
    const [confirmDiscard, setConfirmDiscard] = useState(false)
    const [pendingSelectId, setPendingSelectId] = useState<string | null>(null)
    const [readonlyGuideVisible, setReadonlyGuideVisible] = useState(false)
    const editorTextareaRef = useRef<HTMLTextAreaElement | null>(null)

    // CSV 单元格就地编辑状态
    const [csvRowsDraft, setCsvRowsDraft] = useState<string[][]>([])
    const [editingCell, setEditingCell] = useState<{ row: number; col: number } | null>(null)
    const [editingCellValue, setEditingCellValue] = useState('')
    const cellInputRef = useRef<HTMLInputElement | null>(null)

    const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
    const activeBlobUrlRef = useRef<string | null>(null)
    const docxReqSeqRef = useRef(0)

    const clearActiveBlobUrl = useCallback(() => {
      if (activeBlobUrlRef.current) {
        URL.revokeObjectURL(activeBlobUrlRef.current)
        activeBlobUrlRef.current = null
      }
      setPdfBlobUrl('')
      setMediaBlobUrl('')
    }, [])

    const flashCopied = useCallback((label: string) => {
      setCopiedTip(label)
      clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = setTimeout(() => {
        setCopiedTip('')
      }, 1800)
    }, [])

    const ext = useMemo(() => extractFileExtension(item.name), [item.name])
    const category = useMemo(() => detectPreviewCategory(item.name, item.isDir), [item.name, item.isDir])
    const formatBadge = preview?.extension || category.badge
    const sizeText = useMemo(() => formatFileSize(preview?.size, item.isDir), [preview?.size, item.isDir])
    const modifiedText = useMemo(
      () =>
        preview?.modifiedMs == null
          ? ''
          : new Date(preview.modifiedMs).toLocaleString('zh-CN', { hour12: false }),
      [preview?.modifiedMs]
    )
    const canStep = !compact && totalCount > 1
    const isMarkdown = ext === 'md' || ext === 'markdown'
    const isJson = ext === 'json'
    const isCsv = useMemo(() => isCsvFile(item.name, item.isDir), [item.name, item.isDir])
    const canEditText = useMemo(
      () => item.available && isTextEditableFile(item.name, item.isDir),
      [item.available, item.name, item.isDir]
    )
    const isComplexReadonly = useMemo(
      () => isComplexReadonlyFormat(item.name, item.isDir),
      [item.name, item.isDir]
    )

    const hasDirtyChanges = useMemo(() => {
      if (!isEditing) return false
      if (editModeKind === 'csv-table') {
        return serializeCsvRows(csvRowsDraft) !== editOriginal
      }
      return editDraft !== editOriginal
    }, [isEditing, editModeKind, csvRowsDraft, editOriginal, editDraft])

    useEffect(() => {
      onDirtyChange?.(hasDirtyChanges)
    }, [hasDirtyChanges, onDirtyChange])

    const hasSwitcher = entries.length > 1
    const sheets = useMemo(() => preview?.sheets ?? [], [preview?.sheets])
    const activeSheet = sheets[sheetIndex] ?? sheets[0] ?? null
    const normalizedQuery = sheetQuery.trim().toLowerCase()

    const effectiveSheetRows = useMemo(() => {
      if (isEditing && editModeKind === 'csv-table') {
        return csvRowsDraft
      }
      return activeSheet?.rows ?? []
    }, [isEditing, editModeKind, csvRowsDraft, activeSheet])

    const filteredSheetRows = useMemo(() => {
      const sourceRows = effectiveSheetRows
      if (!activeSheet && !sourceRows.length) {
        return [] as Array<{ rowNo: number; rowIdx: number; cells: string[]; matchCount: number }>
      }
      const query = normalizedQuery
      const colCount = Math.max(
        activeSheet && activeSheet.totalCols > 0 ? Math.min(activeSheet.totalCols, 50) : 0,
        ...sourceRows.map((r) => r.length)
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
    }, [activeSheet, effectiveSheetRows, normalizedQuery])

    const totalSheetMatches = useMemo(() => {
      if (!normalizedQuery) return 0
      return filteredSheetRows.reduce((acc, row) => acc + row.matchCount, 0)
    }, [normalizedQuery, filteredSheetRows])

    const displayText = useMemo(() => {
      const raw = preview?.text ?? ''
      if (isJson && jsonPretty && raw.trim()) {
        try {
          return JSON.stringify(JSON.parse(raw), null, 2)
        } catch {
          return raw
        }
      }
      return raw
    }, [preview?.text, isJson, jsonPretty])

    const textLines = useMemo(() => displayText.split(/\r?\n/), [displayText])
    const editorLineCount = useMemo(() => editDraft.split(/\r?\n/).length, [editDraft])
    const markdownHtml = useMemo(
      () => (isMarkdown ? renderSimpleMarkdownHtml(preview?.text ?? '') : ''),
      [isMarkdown, preview?.text]
    )

    const pdfFrameStyle = useMemo(
      () => ({
        width: `${pdfZoom}%`,
        height: `${Math.max(100, pdfZoom)}%`
      }),
      [pdfZoom]
    )

    const mediaSrc = mediaBlobUrl || preview?.dataUri || undefined

    const resetEditState = useCallback(() => {
      setIsEditing(false)
      setEditModeKind('text')
      setEditOriginal('')
      setEditDraft('')
      setEditBaseModifiedMs(null)
      setEditLoading(false)
      setEditSaving(false)
      setEditError('')
      setEditNotice('')
      setSaveConflict(false)
      setConfirmDiscard(false)
      setPendingSelectId(null)
      setCsvRowsDraft([])
      setEditingCell(null)
      setEditingCellValue('')
    }, [])

    useEffect(() => {
      resetEditState()
      setReadonlyGuideVisible(false)
    }, [item.id, resetEditState])

    useEffect(() => {
      const reqSeq = ++docxReqSeqRef.current
      setSheetIndex(0)
      setSheetQuery('')
      setImageMode('fit')
      setImageSize({ width: 0, height: 0 })
      setImageFailed(false)
      setMdViewMode('rendered')
      setPdfZoom(100)
      setDocxHtml('')
      setDocxError('')
      setDocxLoading(false)
      clearActiveBlobUrl()

      const kind = preview?.kind
      const dataUri = preview?.dataUri
      const html = preview?.html

      if (kind === 'pdf' && dataUri) {
        if (dataUri.startsWith('blob:')) {
          setPdfBlobUrl(dataUri)
        } else if (dataUri.startsWith('data:')) {
          try {
            const url = base64DataUriToBlobUrl(dataUri, 'application/pdf')
            activeBlobUrlRef.current = url
            setPdfBlobUrl(url)
          } catch {
            setPdfBlobUrl(dataUri)
          }
        }
        return
      }

      if ((kind === 'audio' || kind === 'video') && dataUri) {
        if (dataUri.startsWith('blob:')) {
          setMediaBlobUrl(dataUri)
        } else if (dataUri.startsWith('data:')) {
          try {
            const url = base64DataUriToBlobUrl(dataUri, preview?.mime || 'application/octet-stream')
            activeBlobUrlRef.current = url
            setMediaBlobUrl(url)
          } catch {
            setMediaBlobUrl(dataUri)
          }
        }
        return
      }

      if (kind === 'docx') {
        if (html) {
          setDocxHtml(sanitizeDocxHtml(html))
          return
        }
        if (dataUri && dataUri.startsWith('data:')) {
          setDocxLoading(true)
          void (async () => {
            try {
              const buf = base64DataUriToArrayBuffer(dataUri)
              const rendered = await convertDocxBufferToHtml(buf)
              if (reqSeq !== docxReqSeqRef.current) return
              setDocxHtml(rendered)
            } catch (err) {
              if (reqSeq !== docxReqSeqRef.current) return
              setDocxError(err instanceof Error ? err.message : 'Word 文档解析失败')
            } finally {
              if (reqSeq === docxReqSeqRef.current) {
                setDocxLoading(false)
              }
            }
          })()
        }
      }
    }, [item.id, preview?.kind, preview?.dataUri, preview?.html, preview?.mime, clearActiveBlobUrl])

    const commitCellEdit = useCallback((): string[][] => {
      const target = editingCell
      if (!target) return csvRowsDraft
      const nextRows = csvRowsDraft.map((r) => [...r])
      while (nextRows.length <= target.row) nextRows.push([])
      const row = nextRows[target.row]
      while (row.length <= target.col) row.push('')
      row[target.col] = editingCellValue
      setCsvRowsDraft(nextRows)
      setEditingCell(null)
      setEditingCellValue('')
      return nextRows
    }, [editingCell, editingCellValue, csvRowsDraft])

    const cancelCellEdit = useCallback(() => {
      setEditingCell(null)
      setEditingCellValue('')
    }, [])

    const saveEdits = useCallback(
      async (force = false): Promise<boolean> => {
        if (!isEditing || editSaving) return false
        const committedRows = commitCellEdit()
        const content =
          editModeKind === 'csv-table' ? serializeCsvRows(committedRows) : editDraft
        setEditSaving(true)
        setEditError('')
        setSaveConflict(false)
        try {
          const res = await saveShelfEditableText(item, content, {
            expectedModifiedMs: editBaseModifiedMs,
            force
          })
          // 原位静默更新基线与修改时间，不销毁重建编辑器，保持光标位置与焦点不丢失
          setEditBaseModifiedMs(res.modifiedMs)
          setEditOriginal(content)
          setEditDraft(content)
          setConfirmDiscard(false)
          setSaveConflict(false)
          flashCopied('已保存回原文件')
          onSaved?.({
            id: item.id,
            size: res.size,
            modifiedMs: res.modifiedMs,
            content
          })
          return true
        } catch (err) {
          const rawMsg = err instanceof Error ? err.message : String(err)
          if (rawMsg.includes(FILE_CONFLICT_MARKER)) {
            setSaveConflict(true)
            setEditError(rawMsg.replace(FILE_CONFLICT_MARKER, '').trim())
          } else {
            setEditError(rawMsg)
          }
          return false
        } finally {
          setEditSaving(false)
        }
      },
      [
        isEditing,
        editSaving,
        commitCellEdit,
        editModeKind,
        editDraft,
        item,
        editBaseModifiedMs,
        flashCopied,
        onSaved
      ]
    )

    const requestExitEdit = useCallback(() => {
      const committedRows = commitCellEdit()
      const dirty =
        editModeKind === 'csv-table'
          ? serializeCsvRows(committedRows) !== editOriginal
          : editDraft !== editOriginal
      if (dirty) {
        setConfirmDiscard(true)
        return
      }
      resetEditState()
    }, [commitCellEdit, editModeKind, editOriginal, editDraft, resetEditState])

    useImperativeHandle(
      ref,
      () => ({
        hasDirtyChanges: () => hasDirtyChanges,
        isEditing: () => isEditing,
        saveEdits,
        discardAndReset: resetEditState
      }),
      [hasDirtyChanges, isEditing, saveEdits, resetEditState]
    )

    async function enterEditMode(
      preferredKind?: 'text' | 'csv-table' | 'csv-source'
    ): Promise<'text' | 'csv-table' | 'csv-source' | null> {
      if (!canEditText) {
        if (isComplexReadonly) {
          setReadonlyGuideVisible(true)
        }
        return null
      }
      setEditError('')
      setEditNotice('')
      setSaveConflict(false)
      setConfirmDiscard(false)
      setPendingSelectId(null)

      if (isCsv) {
        const mode = preferredKind ?? 'csv-source'
        setEditLoading(true)
        try {
          const snap = await readShelfEditableSnapshot(item)
          setEditBaseModifiedMs(snap.modifiedMs)
          if (mode === 'csv-table') {
            const sheetName = activeSheet?.name || item.name.replace(/\.[^.]+$/, '') || 'Sheet1'
            const freshSheet = parseCsvText(snap.text, sheetName)
            if (freshSheet.truncated) {
              setEditOriginal(snap.text)
              setEditDraft(snap.text)
              setEditModeKind('csv-source')
              setIsEditing(true)
              setEditNotice(
                '该 CSV 行/列数超过表格预览上限（500×50），为防截断丢数据，已自动切至源码编辑模式'
              )
              requestAnimationFrame(() => editorTextareaRef.current?.focus())
              return 'csv-source'
            }
            const rows = freshSheet.rows.map((row) => [...row])
            const serialized = serializeCsvRows(rows)
            setCsvRowsDraft(rows)
            setEditOriginal(serialized)
            setEditDraft(serialized)
            setEditModeKind('csv-table')
            setIsEditing(true)
            return 'csv-table'
          }
          setEditOriginal(snap.text)
          setEditDraft(snap.text)
          setEditModeKind('csv-source')
          setIsEditing(true)
          requestAnimationFrame(() => editorTextareaRef.current?.focus())
          return 'csv-source'
        } catch (err) {
          setEditError(err instanceof Error ? err.message : String(err))
          return null
        } finally {
          setEditLoading(false)
        }
      }

      setEditLoading(true)
      try {
        const snap = await readShelfEditableSnapshot(item)
        setEditBaseModifiedMs(snap.modifiedMs)
        setEditOriginal(snap.text)
        setEditDraft(snap.text)
        setEditModeKind('text')
        setIsEditing(true)
        requestAnimationFrame(() => editorTextareaRef.current?.focus())
        return 'text'
      } catch (err) {
        setEditError(err instanceof Error ? err.message : String(err))
        return null
      } finally {
        setEditLoading(false)
      }
    }

    async function saveAndContinueDiscardPrompt(): Promise<void> {
      const nextId = pendingSelectId
      const ok = await saveEdits(false)
      if (!ok) return
      resetEditState()
      if (nextId) {
        onSelectItem?.(nextId)
      }
    }

    function confirmDiscardChanges(): void {
      const nextId = pendingSelectId
      resetEditState()
      if (nextId) {
        onSelectItem?.(nextId)
      }
    }

    const cancelDiscardPrompt = useCallback(() => {
      setConfirmDiscard(false)
      setPendingSelectId(null)
    }, [])

    function reloadAfterConflict(): void {
      resetEditState()
      onRetry?.()
    }

    function switchCsvEditMode(nextMode: 'csv-table' | 'csv-source'): void {
      if (editModeKind === nextMode) return
      const committedRows = commitCellEdit()
      if (nextMode === 'csv-source') {
        setEditDraft(serializeCsvRows(committedRows))
        setEditModeKind('csv-source')
        requestAnimationFrame(() => editorTextareaRef.current?.focus())
      } else {
        const sheetName = activeSheet?.name || item.name.replace(/\.[^.]+$/, '') || 'Sheet1'
        const parsed = parseCsvText(editDraft, sheetName)
        if (parsed.truncated) {
          setEditNotice('当前 CSV 内容超过表格编辑上限（500×50），请继续使用源码模式编辑')
          return
        }
        setCsvRowsDraft(parsed.rows.map((row) => [...row]))
        setEditModeKind('csv-table')
      }
    }

    async function startCellEdit(rowIdx: number, colIdx: number, currentVal: string): Promise<void> {
      if (!isCsv || !item.available) return
      if (!isEditing) {
        const enteredMode = await enterEditMode('csv-table')
        if (enteredMode !== 'csv-table') return
      }
      setEditingCell({ row: rowIdx, col: colIdx })
      setEditingCellValue(currentVal)
      requestAnimationFrame(() => {
        cellInputRef.current?.focus()
        cellInputRef.current?.select()
      })
    }

    function onEditorKeydown(event: ReactKeyboardEvent<HTMLTextAreaElement>): void {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        event.stopPropagation()
        void saveEdits()
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        const el = event.currentTarget
        const start = el.selectionStart
        const end = el.selectionEnd
        const nextValue = `${editDraft.slice(0, start)}  ${editDraft.slice(end)}`
        setEditDraft(nextValue)
        requestAnimationFrame(() => {
          el.selectionStart = start + 2
          el.selectionEnd = start + 2
        })
      }
    }

    function onSelectEntryChange(event: ChangeEvent<HTMLSelectElement>): void {
      const nextId = event.target.value
      if (!nextId || nextId === item.id) return
      if (hasDirtyChanges) {
        setPendingSelectId(nextId)
        setConfirmDiscard(true)
        return
      }
      onSelectItem?.(nextId)
    }

    function cellMatches(text: string): boolean {
      if (!normalizedQuery) return false
      return text.toLowerCase().includes(normalizedQuery)
    }

    async function copyCell(value: string): Promise<void> {
      if (!value || editingCell) return
      try {
        await copyIslandText(value)
        flashCopied(`已复制：${value.length > 18 ? `${value.slice(0, 18)}…` : value}`)
      } catch {
        flashCopied('复制失败')
      }
    }

    async function copyFullText(): Promise<void> {
      const text = isEditing ? editDraft : displayText
      if (!text) return
      try {
        await copyIslandText(text)
        flashCopied('已复制文本内容')
      } catch {
        flashCopied('复制失败')
      }
    }

    function handleImageLoad(event: SyntheticEvent<HTMLImageElement>): void {
      const img = event.currentTarget
      setImageSize({ width: img.naturalWidth, height: img.naturalHeight })
    }

    // 全局键盘快捷键
    const globalKeydownRef = useRef<(event: KeyboardEvent) => void>(() => {})
    globalKeydownRef.current = (event: KeyboardEvent) => {
      if (event.isComposing || !focused) return
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && isEditing) {
        event.preventDefault()
        event.stopPropagation()
        void saveEdits()
        return
      }
      if (event.key === 'Escape') {
        if (editingCell) {
          event.preventDefault()
          event.stopPropagation()
          cancelCellEdit()
          return
        }
        if (confirmDiscard) {
          event.preventDefault()
          event.stopPropagation()
          cancelDiscardPrompt()
          return
        }
        if (isEditing) {
          event.preventDefault()
          event.stopPropagation()
          requestExitEdit()
          return
        }
        if (!disableEscapeClose) {
          event.preventDefault()
          event.stopPropagation()
          onClose?.()
        }
        return
      }
      const target = event.target as HTMLElement | null
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      if (event.key === 'ArrowLeft' && canStep && !isEditing) {
        event.preventDefault()
        onPrev?.()
      } else if (event.key === 'ArrowRight' && canStep && !isEditing) {
        event.preventDefault()
        onNext?.()
      }
    }

    useEffect(() => {
      const handler = (event: KeyboardEvent) => globalKeydownRef.current(event)
      window.addEventListener('keydown', handler, true)
      return () => {
        ++docxReqSeqRef.current
        window.removeEventListener('keydown', handler, true)
        clearTimeout(copiedTimerRef.current)
        clearActiveBlobUrl()
      }
    }, [clearActiveBlobUrl])

    const showNoticePill = Boolean(
      preview?.notice &&
        preview.kind !== 'legacy-office' &&
        preview.kind !== 'folder' &&
        preview.kind !== 'info'
    )

    const btnBase =
      'ql-btn inline-flex items-center justify-center gap-1 h-[27px] px-2.5 rounded-chip border border-line-strong bg-surface-2 text-ink-2 text-sm font-medium whitespace-nowrap transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none'
    const btnPrimary =
      'ql-btn ql-btn-primary inline-flex items-center justify-center gap-1 h-[27px] px-2.5 rounded-chip border border-accent bg-accent text-accent-text text-sm font-semibold whitespace-nowrap transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-45 disabled:pointer-events-none'
    const iconBtn =
      'ql-icon-btn inline-flex items-center justify-center w-[26px] h-[26px] rounded-chip border border-transparent bg-transparent text-ink-2 transition-colors hover:bg-[var(--hover)] hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:opacity-40 disabled:pointer-events-none'
    const chipBtn =
      'ql-chip-btn inline-flex items-center justify-center gap-1 h-[22px] px-2 rounded-chip border border-line-strong bg-surface-2 text-ink-2 text-xs font-medium whitespace-nowrap transition-colors hover:bg-[var(--hover)] hover:text-ink disabled:opacity-45 disabled:pointer-events-none'
    const readerBtn =
      'ql-reader-btn inline-flex items-center justify-center gap-1 h-7 px-3 rounded-chip border border-[var(--ql-line-strong)] bg-[var(--ql-bg)] text-[var(--ql-text-2)] text-sm font-medium transition-colors hover:bg-[var(--ql-hover)] hover:text-[var(--ql-text)] disabled:opacity-45 disabled:pointer-events-none'
    const readerBtnPrimary =
      'ql-reader-btn ql-reader-btn-primary inline-flex items-center justify-center gap-1 h-7 px-3 rounded-chip border border-[var(--ql-accent)] bg-[var(--ql-accent)] text-[var(--ql-accent-text)] text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-45 disabled:pointer-events-none'
    const readerChip =
      'ql-reader-chip lg-glass-chip inline-flex items-center justify-center gap-1 h-[23px] px-2 rounded-chip text-[var(--ql-text-2)] text-xs font-medium whitespace-nowrap transition-colors hover:bg-white/80 hover:text-[var(--ql-text)] disabled:opacity-40 disabled:pointer-events-none'
    const readerChipActive =
      'ql-reader-chip is-active inline-flex items-center justify-center gap-1 h-[23px] px-2 rounded-chip border border-[var(--ql-accent)] bg-[var(--ql-accent-weak)] text-[var(--ql-accent)] text-xs font-semibold whitespace-nowrap transition-colors'

    return (
      <section
        className={`ql-shell lg-glass-panel flex flex-col w-full h-full min-h-0 overflow-hidden text-ink ${
          standalone ? 'is-standalone rounded-none border-0' : 'rounded-card border border-line shadow-pop'
        }${compact ? ' is-compact' : ''}${focused ? ' is-focused ring-1 ring-accent/40' : ''}`}
        aria-label="Quick Look 文件预览"
        aria-busy={loading || editLoading || editSaving}
        onPointerDown={() => onFocusPane?.()}
      >
        {/* 顶部文件信息与操作栏 */}
        <header
          data-glass-host=""
          className={`ql-header lg-glass-panel relative flex-none flex items-center justify-between gap-2.5 border-b border-line ${
            compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2.5'
          }`}
        >
          <GlassLayer material="clear" tint={0.76} blur={5} swell={false} />
          <div className="ql-title-group flex items-center gap-2.5 min-w-0 flex-1">
            <span className="ql-badge flex-none inline-flex items-center justify-center h-6 px-2 rounded-chip bg-accent-weak text-accent-ink font-mono text-2xs font-semibold tracking-wide uppercase">
              {formatBadge}
            </span>
            <div className="ql-title-meta flex flex-col min-w-0 flex-1">
              <div className="ql-title-row flex items-center gap-2 min-w-0">
                {hasSwitcher ? (
                  <select
                    className="ql-file-select lg-glass-chip max-w-full min-w-0 h-7 px-2 rounded-chip text-ink text-base font-semibold truncate focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                    value={item.id}
                    title={`切换当前预览文件：${item.name}`}
                    aria-label={`切换预览文件，当前为 ${item.name}`}
                    onChange={onSelectEntryChange}
                  >
                    {entries.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {entry.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <h2 className="ql-filename m-0 text-md font-semibold text-ink truncate" title={item.name}>
                    {item.name}
                  </h2>
                )}
                {hasDirtyChanges && (
                  <span
                    className="ql-dirty-dot flex-none inline-flex items-center px-1.5 py-0.5 rounded-full bg-warning-weak text-warning text-2xs font-semibold"
                    title="有未保存修改"
                    aria-label="有未保存修改"
                  >
                    ● 未保存
                  </span>
                )}
              </div>
              {!compact && (
                <p className="ql-submeta m-0 mt-0.5 flex items-center gap-2 text-xs text-ink-3 tabular-nums">
                  <span>{sizeText}</span>
                  {preview?.kind === 'image' && imageSize.width > 0 && (
                    <span>
                      {imageSize.width} × {imageSize.height}
                    </span>
                  )}
                  {modifiedText && <span>{modifiedText}</span>}
                </p>
              )}
            </div>
          </div>

          <div className="ql-actions flex-none flex items-center gap-1.5">
            {canStep && !isEditing && (
              <div
                className="ql-nav-group lg-glass-chip inline-flex items-center gap-0.5 px-1 py-0.5 rounded-chip"
                role="group"
                aria-label="切换上/下文件"
              >
                <button
                  type="button"
                  className={iconBtn}
                  title="上一个文件 (←)"
                  aria-label="上一个文件"
                  onClick={() => onPrev?.()}
                >
                  <Icon name="back" size={14} />
                </button>
                <span className="ql-counter px-1 text-xs font-medium text-ink-2 tabular-nums">
                  {currentIndex + 1} / {totalCount}
                </span>
                <button
                  type="button"
                  className={iconBtn}
                  title="下一个文件 (→)"
                  aria-label="下一个文件"
                  onClick={() => onNext?.()}
                >
                  <Icon name="chevron-right" size={14} />
                </button>
              </div>
            )}

            {/* 编辑 / 保存 / 完成只读切换（纯文本 & CSV 原路径直写） */}
            {canEditText ? (
              isEditing ? (
                <>
                  <button
                    type="button"
                    className={btnPrimary}
                    disabled={editSaving || !hasDirtyChanges}
                    title="保存修改并直接写回原文件 (Ctrl+S)"
                    onClick={() => void saveEdits(false)}
                  >
                    <Icon name="save" size={13} />
                    <span>{editSaving ? '保存中…' : '保存'}</span>
                  </button>
                  {hasDirtyChanges && (
                    <button
                      type="button"
                      className={btnBase}
                      disabled={editSaving}
                      title="放弃本次未保存修改"
                      onClick={() => setConfirmDiscard(true)}
                    >
                      放弃
                    </button>
                  )}
                  <button
                    type="button"
                    className={btnBase}
                    disabled={editSaving}
                    title="退出编辑，返回只读预览"
                    onClick={requestExitEdit}
                  >
                    完成只读
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={btnBase}
                  disabled={loading || editLoading}
                  title={
                    isCsv
                      ? '进入 CSV 编辑模式（可双击单元格或源码编辑并直接保存回原文件）'
                      : '进入编辑模式（修改直接保存回原路径，不生成副本）'
                  }
                  onClick={() => void enterEditMode(isCsv ? 'csv-table' : 'text')}
                >
                  <Icon name="edit" size={13} />
                  <span>{editLoading ? '读取中…' : '编辑'}</span>
                </button>
              )
            ) : isComplexReadonly ? (
              <button
                type="button"
                className={`${btnBase} ql-btn-muted opacity-75`}
                title="该复杂格式仅支持只读预览，点击查看编辑说明"
                onClick={() => setReadonlyGuideVisible((v) => !v)}
              >
                <Icon name="edit" size={13} />
                <span>只读</span>
              </button>
            ) : null}

            {!item.isDir && item.available && (
              <button
                type="button"
                className={!isEditing ? btnPrimary : btnBase}
                title="用系统默认程序打开此文件"
                onClick={() => onOpenSystem?.()}
              >
                <Icon name="external" size={13} />
                {!compact && <span>系统打开</span>}
              </button>
            )}
            {!compact && (
              <button
                type="button"
                className={btnBase}
                title="打开所在文件夹"
                onClick={() => onReveal?.()}
              >
                <Icon name="folder" size={13} />
                <span>所在位置</span>
              </button>
            )}
            {showCloseButton && (
              <button
                type="button"
                className={`${iconBtn} ql-close-btn hover:bg-danger-weak hover:text-danger`}
                title="关闭预览 (Esc)"
                aria-label="关闭快速预览"
                onClick={() => onClose?.()}
              >
                <Icon name="close" size={14} />
              </button>
            )}
          </div>
        </header>

        {/* 状态横幅（互斥优先序） */}
        {confirmDiscard ? (
          <div
            className="ql-banner-row ql-banner-warn flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-warning/25 bg-warning-weak text-warning text-xs"
            role="alert"
          >
            <span className="ql-notice-pill inline-flex items-center gap-1.5 min-w-0 font-medium">
              <Icon name="info" size={12} />
              <span className="truncate">当前文件有未保存修改：</span>
            </span>
            <div className="ql-banner-actions flex-none inline-flex items-center gap-1.5">
              <button
                type="button"
                className="ql-chip-btn is-active inline-flex items-center h-[22px] px-2 rounded-chip bg-accent text-accent-text text-xs font-semibold hover:bg-accent-hover disabled:opacity-45"
                disabled={editSaving}
                onClick={() => void saveAndContinueDiscardPrompt()}
              >
                {editSaving ? '保存中…' : '保存并继续'}
              </button>
              <button
                type="button"
                className="ql-chip-btn ql-chip-danger inline-flex items-center h-[22px] px-2 rounded-chip bg-danger-weak text-danger border border-danger/30 text-xs font-semibold hover:bg-danger hover:text-white disabled:opacity-45"
                disabled={editSaving}
                onClick={confirmDiscardChanges}
              >
                放弃修改
              </button>
              <button
                type="button"
                className={chipBtn}
                disabled={editSaving}
                onClick={cancelDiscardPrompt}
              >
                取消
              </button>
            </div>
          </div>
        ) : saveConflict ? (
          <div
            className="ql-banner-row ql-banner-error flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-danger/25 bg-danger-weak text-danger text-xs"
            role="alert"
          >
            <span className="ql-notice-pill inline-flex items-center gap-1.5 min-w-0 font-medium">
              <Icon name="info" size={12} />
              <span className="truncate">
                {editError || '文件已被其他窗口或外部程序修改，请选择处理方式：'}
              </span>
            </span>
            <div className="ql-banner-actions flex-none inline-flex items-center gap-1.5">
              <button
                type="button"
                className="ql-chip-btn ql-chip-danger inline-flex items-center h-[22px] px-2 rounded-chip bg-danger text-white text-xs font-semibold hover:opacity-90 disabled:opacity-45"
                disabled={editSaving}
                onClick={() => void saveEdits(true)}
              >
                覆盖保存
              </button>
              <button
                type="button"
                className="ql-chip-btn is-active inline-flex items-center h-[22px] px-2 rounded-chip bg-accent text-accent-text text-xs font-semibold hover:bg-accent-hover disabled:opacity-45"
                disabled={editSaving}
                onClick={reloadAfterConflict}
              >
                重新加载
              </button>
              <button
                type="button"
                className={chipBtn}
                disabled={editSaving}
                onClick={() => {
                  setSaveConflict(false)
                  setEditError('')
                }}
              >
                取消
              </button>
            </div>
          </div>
        ) : readonlyGuideVisible && isComplexReadonly ? (
          <div
            className="ql-banner-row ql-banner-guide flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-accent/20 bg-accent-weak text-accent-ink text-xs"
            role="status"
          >
            <span className="ql-notice-pill inline-flex items-center gap-1.5 min-w-0 font-medium">
              <Icon name="info" size={12} />
              <span className="truncate">
                该复杂格式为防丢失样式/公式，暂仅支持只读预览，可点「系统打开」用原生应用编辑。
              </span>
            </span>
            <div className="ql-banner-actions flex-none inline-flex items-center gap-1.5">
              {item.available && (
                <button
                  type="button"
                  className="ql-chip-btn is-active inline-flex items-center h-[22px] px-2 rounded-chip bg-accent text-accent-text text-xs font-semibold hover:bg-accent-hover"
                  onClick={() => onOpenSystem?.()}
                >
                  系统打开
                </button>
              )}
              <button
                type="button"
                className={chipBtn}
                onClick={() => setReadonlyGuideVisible(false)}
              >
                知道了
              </button>
            </div>
          </div>
        ) : editError ? (
          <div
            className="ql-banner-row ql-banner-error flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-danger/25 bg-danger-weak text-danger text-xs"
            role="alert"
          >
            <span className="ql-notice-pill inline-flex items-center gap-1.5 min-w-0 font-medium">
              <Icon name="info" size={12} />
              <span className="truncate">{editError}</span>
            </span>
            <button type="button" className={chipBtn} onClick={() => setEditError('')}>
              关闭
            </button>
          </div>
        ) : editNotice ? (
          <div
            className="ql-banner-row ql-banner-warn flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-warning/25 bg-warning-weak text-warning text-xs"
            role="status"
          >
            <span className="ql-notice-pill inline-flex items-center gap-1.5 min-w-0 font-medium">
              <Icon name="info" size={12} />
              <span className="truncate">{editNotice}</span>
            </span>
            <button type="button" className={chipBtn} onClick={() => setEditNotice('')}>
              知道了
            </button>
          </div>
        ) : copiedTip || showNoticePill ? (
          <div className="ql-banner-row flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-line bg-surface-2/80 text-xs">
            {showNoticePill && (
              <span className="ql-notice-pill inline-flex items-center gap-1.5 text-ink-2">
                <Icon name="info" size={12} />
                <span>{preview?.notice}</span>
              </span>
            )}
            {copiedTip && (
              <span
                className="ql-copied-pill inline-flex items-center gap-1 text-success font-semibold ml-auto"
                role="status"
              >
                <Icon name="check" size={12} />
                <span>{copiedTip}</span>
              </span>
            )}
          </div>
        ) : null}

        {/* 主内容渲染与编辑舞台 */}
        <div
          className="ql-stage flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--ql-bg)] text-[var(--ql-text)] font-sans"
          data-reader-theme={readerTheme}
        >
          {loading || docxLoading || editLoading ? (
            <div
              className="ql-empty-state flex-1 flex flex-col items-center justify-center gap-2.5 p-6 text-center text-[var(--ql-text-2)] text-sm"
              role="status"
            >
              <span
                className="ql-spinner w-6 h-6 rounded-full border-2 border-[var(--ql-line-strong)] border-t-[var(--ql-accent)] animate-[ql-spin_0.75s_linear_infinite]"
                aria-hidden="true"
              />
              <p className="m-0">
                {editLoading
                  ? '正在读取完整文本…'
                  : docxLoading
                    ? '正在解析 Word 文档排版…'
                    : '正在读取文件内容…'}
              </p>
            </div>
          ) : error || docxError ? (
            <div className="ql-empty-state flex-1 flex flex-col items-center justify-center gap-2.5 p-6 text-center text-[var(--ql-text-2)]">
              <Icon name="info" size={28} />
              <strong className="text-md text-[var(--ql-text)]">预览读取失败</strong>
              <p className="ql-error-text m-0 max-w-md text-sm text-[var(--ql-danger)]" role="alert">
                {error || docxError}
              </p>
              <div className="ql-empty-actions flex items-center gap-2 mt-1">
                <button type="button" className={readerBtn} onClick={() => onRetry?.()}>
                  重新读取
                </button>
                {item.available && (
                  <button type="button" className={readerBtnPrimary} onClick={() => onOpenSystem?.()}>
                    用系统默认程序打开
                  </button>
                )}
              </div>
            </div>
          ) : isEditing && (editModeKind === 'text' || editModeKind === 'csv-source') ? (
            <div className="ql-text-wrap flex-1 min-h-0 flex flex-col">
              <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs text-[var(--ql-text-2)]">
                <span className="ql-subbar-label font-medium truncate">
                  {isCsv ? 'CSV 源码编辑' : isMarkdown ? 'Markdown 编辑' : '纯文本编辑'} ·{' '}
                  {editorLineCount} 行 · 直接保存回原路径
                </span>
                <div className="ql-subbar-tools flex-none inline-flex items-center gap-1.5">
                  {isCsv && !activeSheet?.truncated && (
                    <button
                      type="button"
                      className={readerChip}
                      onClick={() => switchCsvEditMode('csv-table')}
                    >
                      切到表格编辑
                    </button>
                  )}
                  <button type="button" className={readerChip} onClick={() => void copyFullText()}>
                    <Icon name="copy" size={11} />
                    <span>复制全文</span>
                  </button>
                </div>
              </div>
              <textarea
                ref={editorTextareaRef}
                value={editDraft}
                onChange={(e) => setEditDraft(e.target.value)}
                className="ql-editor-textarea scroll-y flex-1 min-h-0 w-full p-3.5 bg-[var(--ql-bg)] text-[var(--ql-text)] font-mono text-sm leading-relaxed border-0 resize-none focus:outline-none"
                spellCheck={false}
                aria-label={`编辑 ${item.name}`}
                onKeyDown={onEditorKeydown}
              />
            </div>
          ) : preview ? (
            preview.kind === 'pdf' ? (
              <div className="ql-pdf-wrap flex-1 min-h-0 flex flex-col">
                <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs text-[var(--ql-text-2)]">
                  <span className="ql-subbar-label font-medium">PDF 文档阅读（只读）</span>
                  <div className="ql-subbar-tools inline-flex items-center gap-1">
                    <button
                      type="button"
                      className={readerChip}
                      disabled={pdfZoom <= 60}
                      onClick={() => setPdfZoom((z) => Math.max(60, z - 20))}
                    >
                      −
                    </button>
                    <span className="ql-zoom-val px-1.5 font-mono text-xs tabular-nums text-[var(--ql-text)]">
                      {pdfZoom}%
                    </span>
                    <button
                      type="button"
                      className={readerChip}
                      disabled={pdfZoom >= 200}
                      onClick={() => setPdfZoom((z) => Math.min(200, z + 20))}
                    >
                      +
                    </button>
                    <button type="button" className={readerChip} onClick={() => setPdfZoom(100)}>
                      适配
                    </button>
                  </div>
                </div>
                {pdfBlobUrl ? (
                  <div className="ql-pdf-scroll scroll-y flex-1 min-h-0 overflow-auto bg-[var(--ql-surface-2)]">
                    <iframe
                      key={pdfBlobUrl}
                      className="ql-pdf-frame block w-full h-full min-h-[420px] border-0"
                      style={pdfFrameStyle}
                      src={pdfBlobUrl}
                      title={`${item.name} PDF 预览`}
                    />
                  </div>
                ) : (
                  <div className="ql-empty-state flex-1 flex items-center justify-center p-6 text-sm text-[var(--ql-text-2)]">
                    <p className="m-0">未能加载 PDF 数据流，请点击「系统打开」查看。</p>
                  </div>
                )}
              </div>
            ) : preview.kind === 'spreadsheet' ? (
              <div className="ql-sheet-wrap flex-1 min-h-0 flex flex-col">
                <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs">
                  <div
                    className="ql-sheet-tabs flex items-center gap-1 overflow-x-auto min-w-0"
                    role="tablist"
                    aria-label="工作表切换"
                  >
                    {sheets.map((sheet, idx) => (
                      <button
                        key={`${sheet.name}-${idx}`}
                        type="button"
                        role="tab"
                        className={`ql-sheet-tab h-6 px-2.5 rounded-chip text-xs whitespace-nowrap transition-colors ${
                          idx === sheetIndex
                            ? 'is-active bg-[var(--ql-accent)] text-[var(--ql-accent-text)] font-semibold'
                            : 'bg-transparent text-[var(--ql-text-2)] hover:bg-[var(--ql-hover)] hover:text-[var(--ql-text)]'
                        }`}
                        aria-selected={idx === sheetIndex}
                        onClick={() => setSheetIndex(idx)}
                      >
                        {sheet.name}
                      </button>
                    ))}
                    {isCsv && isEditing && editModeKind === 'csv-table' && (
                      <button
                        type="button"
                        className={readerChip}
                        onClick={() => switchCsvEditMode('csv-source')}
                      >
                        切到源码编辑
                      </button>
                    )}
                  </div>
                  <div className="ql-sheet-search-box flex-none inline-flex items-center gap-1.5 h-6 px-2 rounded-chip border border-[var(--ql-line-strong)] bg-[var(--ql-bg)] text-[var(--ql-text-3)]">
                    <Icon name="search" size={12} />
                    <input
                      value={sheetQuery}
                      onChange={(e) => setSheetQuery(e.target.value)}
                      type="search"
                      className="ql-sheet-search w-28 bg-transparent border-0 text-xs text-[var(--ql-text)] placeholder:text-[var(--ql-text-3)] focus:outline-none"
                      placeholder="搜索单元格…"
                      aria-label="搜索表格单元格"
                    />
                    {normalizedQuery && (
                      <span className="ql-match-count text-2xs font-semibold text-[var(--ql-accent)] tabular-nums">
                        {totalSheetMatches} 处
                      </span>
                    )}
                  </div>
                </div>

                {activeSheet && effectiveSheetRows.length > 0 ? (
                  <div className="ql-table-scroll scroll-y flex-1 min-h-0 overflow-auto bg-[var(--ql-bg)]">
                    <table className="ql-table w-full border-collapse text-sm font-sans">
                      <tbody>
                        {filteredSheetRows.map((row, rIdx) => {
                          const isHeaderRow = row.rowNo === 1 && rIdx === 0
                          return (
                            <tr
                              key={row.rowNo}
                              className={
                                isHeaderRow
                                  ? 'is-header-row sticky top-0 z-10 bg-[var(--ql-surface)] font-semibold'
                                  : 'hover:bg-[var(--ql-hover)]'
                              }
                            >
                              <th
                                className="ql-row-idx sticky left-0 z-[5] w-10 px-2 py-1 border-b border-r border-[var(--ql-line)] bg-[var(--ql-surface)] text-right font-mono text-2xs font-normal text-[var(--ql-text-3)] tabular-nums select-none"
                                scope="row"
                              >
                                {row.rowNo}
                              </th>
                              {row.cells.map((cell, cIdx) => {
                                const isCellEditing =
                                  editingCell?.row === row.rowIdx && editingCell?.col === cIdx
                                const matched = cellMatches(cell)
                                const cellClasses = [
                                  'ql-cell px-2.5 py-1 border-b border-r border-[var(--ql-line)] max-w-[280px] truncate align-middle text-[var(--ql-text)] cursor-pointer select-text',
                                  matched ? 'is-match bg-[var(--ql-accent-weak)] text-[var(--ql-accent)] font-semibold' : '',
                                  isCsv && item.available ? 'is-editable hover:bg-[var(--ql-hover)]' : '',
                                  isCellEditing ? 'is-editing p-0 bg-[var(--ql-bg)]' : ''
                                ]
                                  .filter(Boolean)
                                  .join(' ')
                                return (
                                  <td
                                    key={cIdx}
                                    className={cellClasses}
                                    title={
                                      isCsv
                                        ? `${cell}（单击复制，双击编辑）`
                                        : cell
                                          ? `${cell}（单击复制）`
                                          : ''
                                    }
                                    onClick={() => void copyCell(cell)}
                                    onDoubleClick={(e) => {
                                      e.stopPropagation()
                                      void startCellEdit(row.rowIdx, cIdx, cell)
                                    }}
                                  >
                                    {isCellEditing ? (
                                      <input
                                        ref={cellInputRef}
                                        value={editingCellValue}
                                        onChange={(e) => setEditingCellValue(e.target.value)}
                                        type="text"
                                        className="ql-cell-input w-full h-full px-2 py-1 bg-[var(--ql-bg)] text-[var(--ql-text)] text-sm border-2 border-[var(--ql-accent)] focus:outline-none"
                                        onClick={(e) => e.stopPropagation()}
                                        onBlur={() => commitCellEdit()}
                                        onKeyDown={(e) => {
                                          if (e.key === 'Enter') {
                                            e.preventDefault()
                                            commitCellEdit()
                                          } else if (e.key === 'Escape') {
                                            e.preventDefault()
                                            e.stopPropagation()
                                            cancelCellEdit()
                                          }
                                        }}
                                      />
                                    ) : (
                                      cell
                                    )}
                                  </td>
                                )
                              })}
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="ql-empty-state flex-1 flex items-center justify-center p-6 text-sm text-[var(--ql-text-2)]">
                    <p className="m-0">当前工作表为空。</p>
                  </div>
                )}

                {activeSheet && (
                  <div className="ql-sheet-foot flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-t border-[var(--ql-line)] bg-[var(--ql-surface)] text-2xs text-[var(--ql-text-3)]">
                    <span className="tabular-nums">
                      共 {activeSheet.totalRows} 行 × {activeSheet.totalCols} 列
                      {activeSheet.truncated ? '（已按预览上限截断）' : ''}
                    </span>
                    <span className="truncate">
                      {isCsv
                        ? '单击复制 · 双击单元格可直接编辑，Ctrl+S 保存回原文件'
                        : '只读预览（防丢失样式/公式）· 单击单元格复制'}
                    </span>
                  </div>
                )}
              </div>
            ) : preview.kind === 'docx' ? (
              <div className="ql-doc-wrap flex-1 min-h-0 flex flex-col">
                <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs text-[var(--ql-text-2)]">
                  <span className="ql-subbar-label font-medium">Word 文档阅读模式（只读保护）</span>
                  <span className="ql-subbar-hint text-[var(--ql-text-3)] truncate">
                    防丢失样式与批注，如需编辑请点「系统打开」
                  </span>
                </div>
                {docxHtml ? (
                  <article
                    className={`ql-doc-paper scroll-y flex-1 min-h-0 overflow-y-auto bg-[var(--ql-bg)] text-[var(--ql-text)] select-text ${
                      compact ? 'px-4 py-3 text-base' : 'px-7 py-5 text-base'
                    }`}
                    dangerouslySetInnerHTML={{ __html: docxHtml }}
                  />
                ) : (
                  <div className="ql-empty-state flex-1 flex items-center justify-center p-6 text-sm text-[var(--ql-text-2)]">
                    <p className="m-0">
                      {preview.notice ||
                        '该 Word 文档暂无可提取正文，可点击「系统打开」查看。'}
                    </p>
                  </div>
                )}
              </div>
            ) : preview.kind === 'image' ? (
              <div className="ql-image-wrap flex-1 min-h-0 flex flex-col">
                <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs text-[var(--ql-text-2)]">
                  <span className="ql-subbar-label font-medium">图片快速预览</span>
                  <div className="ql-subbar-tools inline-flex items-center gap-1" role="group" aria-label="图片缩放模式">
                    <button
                      type="button"
                      className={imageMode === 'fit' ? readerChipActive : readerChip}
                      onClick={() => setImageMode('fit')}
                    >
                      适应窗口
                    </button>
                    <button
                      type="button"
                      className={imageMode === 'actual' ? readerChipActive : readerChip}
                      onClick={() => setImageMode('actual')}
                    >
                      原始比例 1:1
                    </button>
                  </div>
                </div>
                {imageFailed ? (
                  <div className="ql-empty-state flex-1 flex flex-col items-center justify-center gap-2.5 p-6 text-center text-[var(--ql-text-2)]">
                    <Icon name="image" size={28} />
                    <strong className="text-base text-[var(--ql-text)]">图片暂时无法显示</strong>
                    <button type="button" className={readerBtn} onClick={() => onRetry?.()}>
                      重新读取
                    </button>
                  </div>
                ) : (
                  <div
                    className={`ql-image-canvas ql-checkerboard scroll-y flex-1 min-h-0 ${
                      imageMode === 'actual'
                        ? 'is-actual overflow-auto p-4'
                        : 'overflow-hidden flex items-center justify-center p-4'
                    }`}
                  >
                    <img
                      src={preview.dataUri ?? undefined}
                      alt={item.name}
                      draggable={false}
                      className={
                        imageMode === 'actual'
                          ? 'block max-w-none max-h-none rounded-chip shadow-card'
                          : 'block max-w-full max-h-full object-contain rounded-chip shadow-card'
                      }
                      onLoad={handleImageLoad}
                      onError={() => setImageFailed(true)}
                    />
                  </div>
                )}
              </div>
            ) : preview.kind === 'text' ? (
              <div className="ql-text-wrap flex-1 min-h-0 flex flex-col">
                <div className="ql-subbar flex-none flex items-center justify-between gap-2 px-3.5 py-1.5 border-b border-[var(--ql-line)] bg-[var(--ql-surface)] text-xs text-[var(--ql-text-2)]">
                  <span className="ql-subbar-label font-medium">
                    {isMarkdown ? 'Markdown 文档' : isJson ? 'JSON 数据' : '纯文本 / 代码'} ·{' '}
                    {textLines.length} 行
                  </span>
                  <div className="ql-subbar-tools inline-flex items-center gap-1">
                    {isMarkdown && (
                      <>
                        <button
                          type="button"
                          className={mdViewMode === 'rendered' ? readerChipActive : readerChip}
                          onClick={() => setMdViewMode('rendered')}
                        >
                          阅读排版
                        </button>
                        <button
                          type="button"
                          className={mdViewMode === 'source' ? readerChipActive : readerChip}
                          onClick={() => setMdViewMode('source')}
                        >
                          源码行号
                        </button>
                      </>
                    )}
                    {isJson && (
                      <button
                        type="button"
                        className={jsonPretty ? readerChipActive : readerChip}
                        onClick={() => setJsonPretty((v) => !v)}
                      >
                        {jsonPretty ? '已格式化' : '原始文本'}
                      </button>
                    )}
                    <button type="button" className={readerChip} onClick={() => void copyFullText()}>
                      <Icon name="copy" size={11} />
                      <span>复制全文</span>
                    </button>
                  </div>
                </div>
                {isMarkdown && mdViewMode === 'rendered' ? (
                  <article
                    className={`ql-doc-paper scroll-y flex-1 min-h-0 overflow-y-auto bg-[var(--ql-bg)] text-[var(--ql-text)] select-text ${
                      compact ? 'px-4 py-3 text-base' : 'px-7 py-5 text-base'
                    }`}
                    dangerouslySetInnerHTML={{ __html: markdownHtml }}
                  />
                ) : (
                  <div
                    className="ql-code-scroll scroll-y flex-1 min-h-0 overflow-auto py-2 bg-[var(--ql-bg)] font-mono text-sm leading-[1.66] select-text"
                    tabIndex={0}
                  >
                    <ol className="ql-code-lines list-none m-0 p-0">
                      {textLines.map((line, idx) => (
                        <li
                          key={idx}
                          className="flex items-start px-3 hover:bg-[var(--ql-hover)]"
                        >
                          <span
                            className="ql-line-no flex-none w-10 pr-3 text-right text-xs text-[var(--ql-text-3)] tabular-nums select-none"
                            aria-hidden="true"
                          >
                            {idx + 1}
                          </span>
                          <span className="ql-line-text flex-1 whitespace-pre-wrap break-all text-[var(--ql-text)]">
                            {line || ' '}
                          </span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}
              </div>
            ) : preview.kind === 'audio' || preview.kind === 'video' ? (
              <div className="ql-media-wrap flex-1 min-h-0 flex items-center justify-center p-5 bg-[var(--ql-surface)]">
                {preview.kind === 'video' ? (
                  <video
                    className="ql-video max-w-full max-h-full rounded-card shadow-card bg-black"
                    controls
                    preload="metadata"
                    src={mediaSrc}
                  />
                ) : (
                  <div className="ql-audio-card flex flex-col items-center gap-3 w-full max-w-md p-6 rounded-card bg-[var(--ql-bg)] border border-[var(--ql-line)] shadow-card text-center">
                    <span className="ql-audio-icon inline-flex items-center justify-center w-14 h-14 rounded-full bg-[var(--ql-accent-weak)] text-[var(--ql-accent)]">
                      <Icon name="volume" size={28} />
                    </span>
                    <strong className="text-md text-[var(--ql-text)] break-all">{item.name}</strong>
                    <audio className="ql-audio w-full" controls preload="metadata" src={mediaSrc} />
                  </div>
                )}
              </div>
            ) : (
              <div className="ql-empty-state ql-meta-card flex-1 flex flex-col items-center justify-center gap-2.5 p-6 text-center text-[var(--ql-text-2)]">
                <span className="ql-meta-icon inline-flex items-center justify-center w-14 h-14 rounded-card bg-[var(--ql-surface)] border border-[var(--ql-line)] text-[var(--ql-text-2)]">
                  <Icon name={preview.kind === 'folder' ? 'folder' : 'text'} size={28} />
                </span>
                <span className="ql-meta-ext px-2 py-0.5 rounded-chip bg-[var(--ql-accent-weak)] text-[var(--ql-accent)] font-mono text-2xs font-semibold uppercase">
                  {formatBadge}
                </span>
                <strong className="text-md text-[var(--ql-text)] max-w-md break-all">{item.name}</strong>
                <p className="ql-meta-desc m-0 max-w-md text-sm text-[var(--ql-text-2)]">
                  {preview.notice || '此格式暂不支持内容预览，可用系统默认程序打开查看。'}
                </p>
                <dl className="ql-meta-dl m-0 mt-1 w-full max-w-md p-3 rounded-tile bg-[var(--ql-surface)] border border-[var(--ql-line)] text-left text-xs flex flex-col gap-1.5">
                  <div className="flex gap-2">
                    <dt className="flex-none w-16 text-[var(--ql-text-3)]">大小</dt>
                    <dd className="m-0 flex-1 text-[var(--ql-text)] tabular-nums">{sizeText}</dd>
                  </div>
                  {modifiedText && (
                    <div className="flex gap-2">
                      <dt className="flex-none w-16 text-[var(--ql-text-3)]">修改时间</dt>
                      <dd className="m-0 flex-1 text-[var(--ql-text)] tabular-nums">{modifiedText}</dd>
                    </div>
                  )}
                  <div className="flex gap-2">
                    <dt className="flex-none w-16 text-[var(--ql-text-3)]">路径</dt>
                    <dd className="m-0 flex-1 font-mono text-[var(--ql-text-2)] break-all select-text">
                      {item.path}
                    </dd>
                  </div>
                </dl>
                <div className="ql-empty-actions flex items-center gap-2 mt-2">
                  {!item.isDir && item.available && (
                    <button type="button" className={readerBtnPrimary} onClick={() => onOpenSystem?.()}>
                      <Icon name="external" size={13} />
                      <span>用系统默认程序打开</span>
                    </button>
                  )}
                  <button type="button" className={readerBtn} onClick={() => onReveal?.()}>
                    <Icon name="folder" size={13} />
                    <span>打开所在位置</span>
                  </button>
                </div>
              </div>
            )
          ) : null}
        </div>

        {/* 底部快捷键与路径栏 */}
        <footer className="ql-footer flex-none flex items-center justify-between gap-3 px-3.5 py-1.5 border-t border-line bg-surface text-xs text-ink-3">
          <span className="ql-path flex-1 min-w-0 font-mono text-2xs truncate select-text" title={item.path}>
            {item.path}
          </span>
          {!compact && (
            <span className="ql-kbd-hints flex-none inline-flex items-center gap-1 text-2xs text-ink-3 whitespace-nowrap">
              {isEditing ? (
                <>
                  <kbd className="px-1 py-0.5 rounded border border-line bg-surface-2 font-mono text-2xs text-ink-2">
                    Ctrl+S
                  </kbd>{' '}
                  保存原文件 ·{' '}
                  <kbd className="px-1 py-0.5 rounded border border-line bg-surface-2 font-mono text-2xs text-ink-2">
                    Esc
                  </kbd>{' '}
                  退出编辑
                </>
              ) : (
                <>
                  {canStep && (
                    <>
                      <kbd className="px-1 py-0.5 rounded border border-line bg-surface-2 font-mono text-2xs text-ink-2">
                        ←
                      </kbd>
                      <kbd className="px-1 py-0.5 rounded border border-line bg-surface-2 font-mono text-2xs text-ink-2">
                        →
                      </kbd>{' '}
                      切换 ·{' '}
                    </>
                  )}
                  <kbd className="px-1 py-0.5 rounded border border-line bg-surface-2 font-mono text-2xs text-ink-2">
                    Esc
                  </kbd>{' '}
                  关闭
                </>
              )}
            </span>
          )}
        </footer>
      </section>
    )
  }
)

export default QuickLookViewer
