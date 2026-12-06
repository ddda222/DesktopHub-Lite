/**
 * 文件中转站多格式快速预览（Quick Look）纯逻辑与浏览器实文件解析模块。
 *
 * 设计约束：
 * - 格式识别、CSV 解析、HTML 安全清洗、轻量 Markdown 渲染、体积格式化均为零 DOM 依赖纯函数，
 *   可直接在 scripts/verify-state.mjs 中进行单元测试；
 * - 浏览器预览模式支持直接拖入或选择本机真实 PDF / Excel / CSV / Word (.docx) / 图片 / 文本 / 音视频文件，
 *   按需懒加载 mammoth 与 xlsx，不影响灵动岛首屏加载性能。
 */

export type FilePreviewKind =
  | 'image'
  | 'pdf'
  | 'spreadsheet'
  | 'docx'
  | 'text'
  | 'audio'
  | 'video'
  | 'legacy-office'
  | 'folder'
  | 'info'

export interface SheetPreview {
  name: string
  rows: string[][]
  totalRows: number
  totalCols: number
  truncated: boolean
}

export interface FilePreview {
  kind: FilePreviewKind
  size: number | null
  modifiedMs: number | null
  extension?: string | null
  mime?: string | null
  text: string | null
  dataUri: string | null
  /** 已清洗的 Word (.docx) 阅读排版 HTML（浏览器演示或前端 mammoth 转换后缓存） */
  html?: string | null
  /** 结构化表格工作表数组（Excel / CSV 共用） */
  sheets?: SheetPreview[] | null
  truncated?: boolean
  notice: string | null
}

export const MAX_PREVIEW_SHEET_ROWS = 500
export const MAX_PREVIEW_SHEET_COLS = 50
export const MAX_PREVIEW_TEXT_BYTES = 64 * 1024

const IMAGE_MIMES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml'
}

const AUDIO_MIMES: Record<string, string> = {
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac'
}

const VIDEO_MIMES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime'
}

const TEXT_EXTS = new Set([
  'txt', 'md', 'markdown', 'json', 'jsonc', 'json5', 'log', 'yaml', 'yml', 'toml', 'ini', 'cfg',
  'conf', 'properties', 'xml', 'html', 'htm', 'css', 'scss', 'less', 'js', 'mjs', 'cjs',
  'ts', 'mts', 'jsx', 'tsx', 'vue', 'svelte', 'rs', 'py', 'java', 'kt', 'kts', 'gradle',
  'go', 'c', 'cc', 'cpp', 'h', 'hpp', 'cs', 'php', 'rb', 'sql', 'sh',
  'bash', 'zsh', 'ps1', 'bat', 'cmd', 'env', 'gitignore', 'dockerfile', 'editorconfig', 'lock'
])

/** 无扩展名或点开头的常见纯文本/配置文件名（如 .editorconfig / .gitignore / Dockerfile）。 */
const KNOWN_TEXT_FILENAMES = new Set([
  '.editorconfig', '.gitignore', '.gitattributes', '.gitmodules', '.dockerignore',
  '.npmrc', '.yarnrc', '.pnpmrc', '.prettierrc', '.prettierignore',
  '.eslintrc', '.eslintignore', '.stylelintrc', '.browserslistrc',
  '.env', '.env.local', '.env.development', '.env.production', '.env.test', '.env.example',
  'dockerfile', 'makefile', 'procfile', 'readme', 'license', 'changelog', 'authors'
])

/** Quick Look 多文件分屏布局模式。 */
export type QuickLookLayout = 'single' | 'split-v' | 'split-h' | 'grid-4'

/** Quick Look 预览内容区独立阅读深浅色皮肤（不随应用花哨主题染花）。 */
export type QuickLookReaderTheme = 'light' | 'dark'

export const QL_READER_THEME_STORAGE_KEY = 'dh-lite-ql-reader-theme'

function extractBaseFilenameLower(filename: string): string {
  return (String(filename ?? '').trim().split(/[\\/]/).pop() ?? '').toLowerCase()
}

/** 判断是否为已知点开头或无扩展名的纯文本配置文件。 */
export function isKnownTextFilename(filename: string): boolean {
  const base = extractBaseFilenameLower(filename)
  if (!base) return false
  return KNOWN_TEXT_FILENAMES.has(base) || base.startsWith('.env.')
}

/** 提取小写扩展名（不含点号）。 */
export function extractFileExtension(filename: string): string {
  const base = String(filename ?? '').trim().split(/[\\/]/).pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot <= 0 || dot === base.length - 1) return ''
  return base.slice(dot + 1).toLowerCase()
}

/** 按文件名推断 Quick Look 预览类别、格式徽标与 MIME 类型。 */
export function detectPreviewCategory(filename: string, isDir = false): {
  kind: FilePreviewKind
  badge: string
  mime: string | null
  ext: string
} {
  if (isDir) return { kind: 'folder', badge: 'DIR', mime: null, ext: '' }
  const ext = extractFileExtension(filename)
  const baseLower = extractBaseFilenameLower(filename)
  const badge = ext ? ext.toUpperCase() : isKnownTextFilename(baseLower) ? (baseLower.startsWith('.') ? 'CONF' : 'TEXT') : 'FILE'
  if (ext === 'pdf') return { kind: 'pdf', badge: 'PDF', mime: 'application/pdf', ext }
  if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsb' || ext === 'ods' || ext === 'csv') {
    return { kind: 'spreadsheet', badge, mime: ext === 'csv' ? 'text/csv' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext }
  }
  if (ext === 'docx') {
    return { kind: 'docx', badge: 'DOCX', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext }
  }
  if (ext === 'doc' || ext === 'ppt' || ext === 'pptx' || ext === 'wps' || ext === 'et' || ext === 'dps') {
    return { kind: 'legacy-office', badge, mime: null, ext }
  }
  if (IMAGE_MIMES[ext]) return { kind: 'image', badge, mime: IMAGE_MIMES[ext], ext }
  if (AUDIO_MIMES[ext]) return { kind: 'audio', badge, mime: AUDIO_MIMES[ext], ext }
  if (VIDEO_MIMES[ext]) return { kind: 'video', badge, mime: VIDEO_MIMES[ext], ext }
  if (TEXT_EXTS.has(ext) || isKnownTextFilename(baseLower)) return { kind: 'text', badge, mime: 'text/plain', ext }
  return { kind: 'info', badge, mime: null, ext }
}

/** 判断文件是否为 CSV 表格（支持表格单元格编辑与源码文本编辑双模式写回原文件）。 */
export function isCsvFile(filename: string, isDir = false): boolean {
  return !isDir && extractFileExtension(filename) === 'csv'
}

/** 判断文件是否允许在 Quick Look 中进入编辑模式并直接写回原路径（纯文本类与 .csv）。 */
export function isTextEditableFile(filename: string, isDir = false): boolean {
  if (isDir) return false
  const ext = extractFileExtension(filename)
  if (ext === 'csv' || TEXT_EXTS.has(ext)) return true
  return isKnownTextFilename(filename)
}

/** 判断文件是否为受保护的复杂二进制办公/PDF 格式（防破坏公式/样式，仅只读预览并引导系统打开）。 */
export function isComplexReadonlyFormat(filename: string, isDir = false): boolean {
  if (isDir) return false
  const ext = extractFileExtension(filename)
  return ext === 'xlsx' || ext === 'xls' || ext === 'xlsb' || ext === 'ods' || ext === 'docx' || ext === 'doc' || ext === 'pdf' || ext === 'ppt' || ext === 'pptx'
}

/** 将二维单元格数组按 RFC-4180 规则安全序列化为 CSV 文本，保留逗号、引号与换行转义。 */
export function serializeCsvRows(rows: string[][]): string {
  return rows
    .map(row =>
      row
        .map(raw => {
          const cell = String(raw ?? '')
          if (/[",\r\n]/.test(cell)) {
            return `"${cell.replace(/"/g, '""')}"`
          }
          return cell
        })
        .join(',')
    )
    .join('\n')
}

/** 返回指定分屏布局需要的预览格数量。 */
export function getLayoutPaneCount(layout: QuickLookLayout): number {
  if (layout === 'grid-4') return 4
  if (layout === 'split-v' || layout === 'split-h') return 2
  return 1
}

/** 切换分屏布局时生成各格子的条目 ID：保留已有格子并智能用中转站未展示的条目补齐空位。 */
export function buildLayoutPaneIds(
  entryIds: string[],
  targetId: string | null,
  layout: QuickLookLayout,
  currentIds: Array<string | null> = []
): Array<string | null> {
  const count = getLayoutPaneCount(layout)
  const validSet = new Set(entryIds)
  const result: Array<string | null> = []

  const first = (targetId && validSet.has(targetId) ? targetId : null)
    ?? (currentIds[0] && validSet.has(currentIds[0]) ? currentIds[0] : null)
    ?? entryIds[0]
    ?? null
  result.push(first)

  const used = new Set<string>(first ? [first] : [])
  for (let i = 1; i < count; i += 1) {
    const existing = currentIds[i]
    if (existing && validSet.has(existing)) {
      result.push(existing)
      used.add(existing)
      continue
    }
    const nextUnused = entryIds.find(id => !used.has(id)) ?? null
    if (nextUnused) {
      result.push(nextUnused)
      used.add(nextUnused)
    } else {
      result.push(first)
    }
  }
  return result
}

/** 读取持久化的预览内容独立深浅色偏好（默认清爽纸感浅色）。 */
export function readStoredReaderTheme(): QuickLookReaderTheme {
  try {
    const saved = globalThis.localStorage?.getItem(QL_READER_THEME_STORAGE_KEY)
    if (saved === 'dark' || saved === 'light') return saved
  } catch {
    // 无本地存储环境静默回退默认浅色
  }
  return 'light'
}

/** 持久化预览内容独立深浅色偏好。 */
export function writeStoredReaderTheme(theme: QuickLookReaderTheme): void {
  try {
    globalThis.localStorage?.setItem(QL_READER_THEME_STORAGE_KEY, theme)
  } catch {
    // 忽略受限环境写入失败
  }
}

/** 格式化文件体积（B / KiB / MiB）。 */
export function formatFileSize(bytes: number | null | undefined, isDir = false): string {
  if (bytes == null) return isDir ? '文件夹' : '文件'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

/** RFC-4180 兼容 CSV 解析器，支持引号字段、转义双引号与行数/列数截断上限。 */
export function parseCsvText(
  raw: string,
  sheetName = 'Sheet1',
  maxRows = MAX_PREVIEW_SHEET_ROWS,
  maxCols = MAX_PREVIEW_SHEET_COLS
): SheetPreview {
  const cleaned = raw.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let currentRow: string[] = []
  let cell = ''
  let inQuotes = false
  let totalRows = 0
  let totalCols = 0

  const commitRow = () => {
    if (currentRow.length === 1 && currentRow[0] === '' && rows.length === 0) {
      currentRow = []
      return
    }
    totalRows += 1
    if (currentRow.length > totalCols) totalCols = currentRow.length
    if (rows.length < maxRows) {
      rows.push(currentRow.slice(0, maxCols))
    }
    currentRow = []
  }

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          cell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        cell += ch
      }
      continue
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true
    } else if (ch === ',') {
      currentRow.push(cell)
      cell = ''
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1
      currentRow.push(cell)
      cell = ''
      commitRow()
    } else if (ch === '\n') {
      currentRow.push(cell)
      cell = ''
      commitRow()
    } else {
      cell += ch
    }
  }
  if (cell.length > 0 || currentRow.length > 0) {
    currentRow.push(cell)
    commitRow()
  }

  return {
    name: sheetName,
    rows,
    totalRows,
    totalCols,
    truncated: totalRows > maxRows || totalCols > maxCols
  }
}

/** 清洗 mammoth 生成的 HTML，彻底移除 script/iframe/object/事件属性与危险协议，确保阅读模式零脚本执行风险。 */
export function sanitizeDocxHtml(rawHtml: string): string {
  let html = String(rawHtml ?? '')
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
  html = html.replace(/<\s*(script|style|iframe|object|embed|form|link|meta)[^>]*\/?\s*>/gi, '')
  html = html.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
  html = html.replace(/\s+(href|src)\s*=\s*(["'])\s*javascript:[\s\S]*?\2/gi, ' $1="#"')
  return html.trim()
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 轻量安全的 Markdown 阅读渲染器（仅用于 Quick Look 文本预览的阅读/源码切换）。 */
export function renderSimpleMarkdownHtml(markdown: string): string {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inCode = false
  let codeBuf: string[] = []
  let inList = false

  const flushList = () => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }

  const inline = (line: string): string => {
    let s = escapeHtml(line)
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>')
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>')
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    return s
  }

  for (const rawLine of lines) {
    if (rawLine.trim().startsWith('```')) {
      flushList()
      if (!inCode) {
        inCode = true
        codeBuf = []
      } else {
        out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
        inCode = false
        codeBuf = []
      }
      continue
    }
    if (inCode) {
      codeBuf.push(rawLine)
      continue
    }
    const trimmed = rawLine.trim()
    if (!trimmed) {
      flushList()
      continue
    }
    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      flushList()
      const level = heading[1].length
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`)
      continue
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      const itemText = trimmed.replace(/^[-*+]\s+/, '').replace(/^\[x\]\s+/i, '☑ ').replace(/^\[\s\]\s+/, '☐ ')
      out.push(`<li>${inline(itemText)}</li>`)
      continue
    }
    if (trimmed.startsWith('>')) {
      flushList()
      out.push(`<blockquote>${inline(trimmed.replace(/^>\s?/, ''))}</blockquote>`)
      continue
    }
    flushList()
    out.push(`<p>${inline(trimmed)}</p>`)
  }
  flushList()
  if (inCode && codeBuf.length) {
    out.push(`<pre><code>${escapeHtml(codeBuf.join('\n'))}</code></pre>`)
  }
  return out.join('\n')
}

/** 将 data:...;base64,... 字符串解码为 ArrayBuffer（供 mammoth / Blob URL 使用）。 */
export function base64DataUriToArrayBuffer(dataUri: string): ArrayBuffer {
  const comma = dataUri.indexOf(',')
  const base64 = comma >= 0 ? dataUri.slice(comma + 1) : dataUri
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes.buffer
}

/** 将 base64 data URI 转为浏览器可复用的 Blob URL（调用方负责在卸载时 revokeObjectURL）。 */
export function base64DataUriToBlobUrl(dataUri: string, fallbackMime = 'application/octet-stream'): string {
  const match = dataUri.match(/^data:([^;]+);base64,/i)
  const mime = match?.[1] || fallbackMime
  const buffer = base64DataUriToArrayBuffer(dataUri)
  return URL.createObjectURL(new Blob([buffer], { type: mime }))
}

/** 通过按需懒加载 mammoth 将 .docx ArrayBuffer 转为安全阅读 HTML（兼容 ESM/CJS 与 UMD 全局挂载）。 */
export async function convertDocxBufferToHtml(arrayBuffer: ArrayBuffer): Promise<string> {
  type MammothApi = { convertToHtml?: (input: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> }
  const mammothMod = (await import('mammoth/mammoth.browser.min.js')) as MammothApi & { default?: MammothApi }
  const globalMammoth = (globalThis as { mammoth?: MammothApi }).mammoth
  const converter = mammothMod.convertToHtml ?? mammothMod.default?.convertToHtml ?? globalMammoth?.convertToHtml
  if (typeof converter !== 'function') {
    throw new Error('Word 预览模块初始化失败')
  }
  const result = await converter({ arrayBuffer })
  return sanitizeDocxHtml(result.value || '')
}

/** 解析浏览器端真实拖入或选择的本地 File 对象，生成与桌面端完全一致的 FilePreview 结构。 */
export async function createBrowserFilePreview(file: File): Promise<{ preview: FilePreview; objectUrl?: string }> {
  const detected = detectPreviewCategory(file.name, false)
  const base: FilePreview = {
    kind: detected.kind,
    size: file.size,
    modifiedMs: file.lastModified || Date.now(),
    extension: detected.badge,
    mime: detected.mime,
    text: null,
    dataUri: null,
    html: null,
    sheets: null,
    truncated: false,
    notice: null
  }

  if (detected.kind === 'image' || detected.kind === 'pdf' || detected.kind === 'audio' || detected.kind === 'video') {
    const objectUrl = URL.createObjectURL(file)
    return {
      preview: { ...base, dataUri: objectUrl },
      objectUrl
    }
  }

  if (detected.kind === 'spreadsheet') {
    if (detected.ext === 'csv') {
      const slice = file.slice(0, 2 * 1024 * 1024)
      const text = await slice.text()
      const sheetName = file.name.replace(/\.[^.]+$/, '') || 'Sheet1'
      const sheet = parseCsvText(text, sheetName)
      if (file.size > 2 * 1024 * 1024) sheet.truncated = true
      return {
        preview: {
          ...base,
          text: file.size <= 2 * 1024 * 1024 ? text : null,
          sheets: [sheet],
          truncated: sheet.truncated,
          notice: sheet.truncated ? `数据量较大，仅预览前 ${MAX_PREVIEW_SHEET_ROWS} 行 × ${MAX_PREVIEW_SHEET_COLS} 列` : null
        }
      }
    }
    const XLSX = await import('xlsx')
    const buffer = await file.arrayBuffer()
    const workbook = XLSX.read(buffer, { type: 'array' })
    const sheetNames = workbook.SheetNames.slice(0, 16)
    const sheets: SheetPreview[] = []
    let anyTruncated = workbook.SheetNames.length > 16
    for (const name of sheetNames) {
      const ws = workbook.Sheets[name]
      if (!ws) continue
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '', raw: false })
      const totalRows = matrix.length
      let totalCols = 0
      for (const r of matrix) {
        if (Array.isArray(r) && r.length > totalCols) totalCols = r.length
      }
      const truncated = totalRows > MAX_PREVIEW_SHEET_ROWS || totalCols > MAX_PREVIEW_SHEET_COLS
      if (truncated) anyTruncated = true
      const rows = matrix.slice(0, MAX_PREVIEW_SHEET_ROWS).map(r =>
        Array.isArray(r) ? r.slice(0, MAX_PREVIEW_SHEET_COLS).map(cell => String(cell ?? '')) : []
      )
      sheets.push({ name, rows, totalRows, totalCols, truncated })
    }
    return {
      preview: {
        ...base,
        sheets,
        truncated: anyTruncated,
        notice: anyTruncated ? `数据量较大，仅预览每表前 ${MAX_PREVIEW_SHEET_ROWS} 行 × ${MAX_PREVIEW_SHEET_COLS} 列` : null
      }
    }
  }

  if (detected.kind === 'docx') {
    const buffer = await file.arrayBuffer()
    const html = await convertDocxBufferToHtml(buffer)
    return {
      preview: {
        ...base,
        html,
        notice: html ? null : '文档正文为空，或仅包含暂不支持内嵌显示的元素'
      }
    }
  }

  if (detected.kind === 'legacy-office') {
    return {
      preview: {
        ...base,
        notice: '此旧版或演示文档暂不支持直接内嵌渲染；桌面版可一键用系统默认程序打开。'
      }
    }
  }

  if (detected.kind === 'text') {
    const truncated = file.size > MAX_PREVIEW_TEXT_BYTES
    const text = await file.slice(0, MAX_PREVIEW_TEXT_BYTES).text()
    return {
      preview: {
        ...base,
        text,
        truncated,
        notice: truncated ? '仅预览前 64 KiB，原文件未改动' : null
      }
    }
  }

  return {
    preview: {
      ...base,
      notice: '此格式暂不支持内容预览，桌面版可用系统默认程序打开或定位所在文件夹。'
    }
  }
}
