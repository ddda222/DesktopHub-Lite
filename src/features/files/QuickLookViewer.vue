<script setup lang="ts">
/**
 * 轻量多格式快速预览（Quick Look）核心视图组件：
 * - 供网页端居中模态层（QuickLookModal）与桌面端居中独立窗口（QuickLookWindow）共同复用；
 * - 支持 PDF、Excel（.xlsx/.xls/.csv 多工作表 + 搜索高亮 + 单击复制单元格）、
 *   Word（.docx mammoth 语义排版）、旧版 .doc/.ppt 元信息卡、图片缩放、
 *   文本/Markdown/JSON/代码（行号 + 渲染切换 + 一键复制）、音频/视频原生播放；
 * - 完整键盘支持（Esc 关闭，左右方向键切换中转站上/下文件），全量适配 8 套主题 CSS 变量。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import { copyIslandText, isDesktop } from '@/lib/desktop/desktop'
import {
  base64DataUriToArrayBuffer,
  base64DataUriToBlobUrl,
  convertDocxBufferToHtml,
  detectPreviewCategory,
  extractFileExtension,
  formatFileSize,
  renderSimpleMarkdownHtml,
  sanitizeDocxHtml,
  type FilePreview
} from './filePreviewFormat'
import type { ShelfItem } from './shelf'

const props = defineProps<{
  item: ShelfItem
  preview: FilePreview | null
  loading: boolean
  error: string
  currentIndex: number
  totalCount: number
  /** 独立窗口模式下不显示多余遮罩背景提示 */
  standalone?: boolean
}>()

const emit = defineEmits<{
  close: []
  prev: []
  next: []
  openSystem: []
  reveal: []
  retry: []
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

let copiedTimer: ReturnType<typeof setTimeout> | undefined
let activeBlobUrl: string | null = null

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
  }, 1600)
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
const canStep = computed(() => props.totalCount > 1)
const isMarkdown = computed(() => ext.value === 'md' || ext.value === 'markdown')
const isJson = computed(() => ext.value === 'json')

const sheets = computed(() => props.preview?.sheets ?? [])
const activeSheet = computed(() => sheets.value[sheetIndex.value] ?? sheets.value[0] ?? null)

const normalizedQuery = computed(() => sheetQuery.value.trim().toLowerCase())

const filteredSheetRows = computed(() => {
  const sheet = activeSheet.value
  if (!sheet) return [] as Array<{ rowNo: number; cells: string[]; matchCount: number }>
  const query = normalizedQuery.value
  const colCount = Math.max(
    sheet.totalCols > 0 ? Math.min(sheet.totalCols, 50) : 0,
    ...sheet.rows.map(r => r.length)
  )
  const out: Array<{ rowNo: number; cells: string[]; matchCount: number }> = []
  sheet.rows.forEach((rawRow, idx) => {
    const cells = Array.from({ length: colCount }, (_, c) => rawRow[c] ?? '')
    if (!query) {
      out.push({ rowNo: idx + 1, cells, matchCount: 0 })
      return
    }
    let matchCount = 0
    for (const c of cells) {
      if (c.toLowerCase().includes(query)) matchCount += 1
    }
    // 始终保留首行表头便于对照列含义，其余行按搜索词筛选
    if (idx === 0 || matchCount > 0) {
      out.push({ rowNo: idx + 1, cells, matchCount })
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
const markdownHtml = computed(() => (isMarkdown.value ? renderSimpleMarkdownHtml(props.preview?.text ?? '') : ''))

const pdfFrameSrc = computed(() => {
  if (!pdfBlobUrl.value) return ''
  return `${pdfBlobUrl.value}#zoom=${pdfZoom.value}`
})

const mediaSrc = computed(() => mediaBlobUrl.value || props.preview?.dataUri || undefined)

watch(
  () => [props.item.id, props.preview?.kind, props.preview?.dataUri, props.preview?.html] as const,
  async ([_id, kind, dataUri, html]) => {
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
          docxHtml.value = await convertDocxBufferToHtml(buf)
        } catch (err) {
          docxError.value = err instanceof Error ? err.message : 'Word 文档解析失败'
        } finally {
          docxLoading.value = false
        }
      }
    }
  },
  { immediate: true }
)

function cellMatches(text: string): boolean {
  if (!normalizedQuery.value) return false
  return text.toLowerCase().includes(normalizedQuery.value)
}

async function copyCell(value: string): Promise<void> {
  if (!value) return
  try {
    await copyIslandText(value)
    flashCopied(`已复制：${value.length > 18 ? `${value.slice(0, 18)}…` : value}`)
  } catch {
    flashCopied('复制失败')
  }
}

async function copyFullText(): Promise<void> {
  const text = displayText.value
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
  if (event.isComposing) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
  if (event.key === 'ArrowLeft' && canStep.value) {
    event.preventDefault()
    emit('prev')
  } else if (event.key === 'ArrowRight' && canStep.value) {
    event.preventDefault()
    emit('next')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown, true)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown, true)
  clearTimeout(copiedTimer)
  clearActiveBlobUrl()
})
</script>

<template>
  <section class="ql-shell" :class="{ 'is-standalone': standalone }" aria-label="Quick Look 文件预览" :aria-busy="loading">
    <!-- 顶部信息与切换栏 -->
    <header class="ql-header">
      <div class="ql-title-group">
        <span class="ql-badge">{{ formatBadge }}</span>
        <div class="ql-title-meta">
          <h2 class="ql-filename" :title="item.name">{{ item.name }}</h2>
          <p class="ql-submeta">
            <span>{{ sizeText }}</span>
            <span v-if="preview?.kind === 'image' && imageSize.width">{{ imageSize.width }} × {{ imageSize.height }}</span>
            <span v-if="modifiedText">{{ modifiedText }}</span>
          </p>
        </div>
      </div>

      <div class="ql-actions">
        <div v-if="canStep" class="ql-nav-group" role="group" aria-label="切换上/下文件">
          <button type="button" class="ql-icon-btn" title="上一个文件 (←)" aria-label="上一个文件" @click="emit('prev')">
            <Icon name="back" :size="14" />
          </button>
          <span class="ql-counter">{{ currentIndex + 1 }} / {{ totalCount }}</span>
          <button type="button" class="ql-icon-btn" title="下一个文件 (→)" aria-label="下一个文件" @click="emit('next')">
            <Icon name="chevron-right" :size="14" />
          </button>
        </div>
        <button
          v-if="!item.isDir && item.available"
          type="button"
          class="ql-btn ql-btn-primary"
          :title="isDesktop ? '用系统默认程序打开此文件' : '下载原文件（桌面版直接调用系统默认程序打开）'"
          @click="emit('openSystem')"
        >
          <Icon name="external" :size="13" />
          <span>系统打开</span>
        </button>
        <button
          type="button"
          class="ql-btn"
          title="打开所在文件夹"
          @click="emit('reveal')"
        >
          <Icon name="folder" :size="13" />
          <span>所在位置</span>
        </button>
        <button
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

    <!-- 截断提示 / 复制即时反馈条 -->
    <div v-if="copiedTip || preview?.notice" class="ql-banner-row">
      <span v-if="preview?.notice && preview.kind !== 'legacy-office' && preview.kind !== 'folder' && preview.kind !== 'info'" class="ql-notice-pill">
        <Icon name="info" :size="12" />
        <span>{{ preview.notice }}</span>
      </span>
      <span v-if="copiedTip" class="ql-copied-pill" role="status">
        <Icon name="check" :size="12" />
        <span>{{ copiedTip }}</span>
      </span>
    </div>

    <!-- 主内容渲染舞台 -->
    <div class="ql-stage">
      <div v-if="loading || docxLoading" class="ql-empty-state" role="status">
        <span class="ql-spinner" aria-hidden="true" />
        <p>{{ docxLoading ? '正在解析 Word 文档排版…' : '正在读取文件内容…' }}</p>
      </div>

      <div v-else-if="error || docxError" class="ql-empty-state">
        <Icon name="info" :size="28" />
        <strong>预览读取失败</strong>
        <p class="ql-error-text" role="alert">{{ error || docxError }}</p>
        <div class="ql-empty-actions">
          <button type="button" class="ql-btn" @click="emit('retry')">重新读取</button>
          <button v-if="item.available" type="button" class="ql-btn ql-btn-primary" @click="emit('openSystem')">用系统默认程序打开</button>
        </div>
      </div>

      <template v-else-if="preview">
        <!-- 1. PDF 预览 -->
        <div v-if="preview.kind === 'pdf'" class="ql-pdf-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">PDF 文档阅读</span>
            <div class="ql-subbar-tools">
              <button type="button" class="ql-chip-btn" :disabled="pdfZoom <= 60" @click="pdfZoom = Math.max(60, pdfZoom - 20)">−</button>
              <span class="ql-zoom-val">{{ pdfZoom }}%</span>
              <button type="button" class="ql-chip-btn" :disabled="pdfZoom >= 200" @click="pdfZoom = Math.min(200, pdfZoom + 20)">+</button>
              <button type="button" class="ql-chip-btn" @click="pdfZoom = 100">适配</button>
            </div>
          </div>
          <iframe
            v-if="pdfFrameSrc"
            :key="pdfFrameSrc"
            class="ql-pdf-frame"
            :src="pdfFrameSrc"
            :title="`${item.name} PDF 预览`"
          />
          <div v-else class="ql-empty-state">
            <p>未能加载 PDF 数据流，请点击右上角「系统打开」查看。</p>
          </div>
        </div>

        <!-- 2. Excel / CSV 多工作表结构化表格预览 -->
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
              <span v-if="normalizedQuery" class="ql-match-count">{{ totalSheetMatches }} 处匹配</span>
            </div>
          </div>

          <div v-if="activeSheet && activeSheet.rows.length" class="ql-table-scroll scroll-y">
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
                    :class="{ 'is-match': cellMatches(cell) }"
                    :title="cell ? `${cell}（单击复制）` : ''"
                    @click="copyCell(cell)"
                  >
                    {{ cell }}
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
            <span>单击任意单元格即可复制内容</span>
          </div>
        </div>

        <!-- 3. Word (.docx) 语义阅读预览 -->
        <div v-else-if="preview.kind === 'docx'" class="ql-doc-wrap">
          <div class="ql-subbar">
            <span class="ql-subbar-label">Word 文档阅读模式（只读）</span>
            <span class="ql-subbar-hint">已自动适配当前主题色彩</span>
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
              <button type="button" class="ql-chip-btn" :class="{ 'is-active': imageMode === 'fit' }" @click="imageMode = 'fit'">适应窗口</button>
              <button type="button" class="ql-chip-btn" :class="{ 'is-active': imageMode === 'actual' }" @click="imageMode = 'actual'">原始比例 1:1</button>
            </div>
          </div>
          <div v-if="imageFailed" class="ql-empty-state">
            <Icon name="image" :size="28" />
            <strong>图片暂时无法显示</strong>
            <button type="button" class="ql-btn" @click="emit('retry')">重新读取</button>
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
                <button type="button" class="ql-chip-btn" :class="{ 'is-active': mdViewMode === 'rendered' }" @click="mdViewMode = 'rendered'">阅读排版</button>
                <button type="button" class="ql-chip-btn" :class="{ 'is-active': mdViewMode === 'source' }" @click="mdViewMode = 'source'">源码行号</button>
              </template>
              <button v-if="isJson" type="button" class="ql-chip-btn" :class="{ 'is-active': jsonPretty }" @click="jsonPretty = !jsonPretty">
                {{ jsonPretty ? '已格式化' : '原始文本' }}
              </button>
              <button type="button" class="ql-chip-btn" @click="copyFullText">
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
            <button v-if="!item.isDir && item.available" type="button" class="ql-btn ql-btn-primary" @click="emit('openSystem')">
              <Icon name="external" :size="13" />
              <span>用系统默认程序打开</span>
            </button>
            <button type="button" class="ql-btn" @click="emit('reveal')">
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
      <span class="ql-kbd-hints">
        <template v-if="canStep"><kbd>←</kbd><kbd>→</kbd> 切换文件 · </template>
        <kbd>Esc</kbd> 关闭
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

.ql-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--surface-2);
}

.ql-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1;
}

.ql-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 40px;
  height: 24px;
  padding: 0 7px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
  background: var(--accent-weak);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.ql-title-meta {
  min-width: 0;
  flex: 1;
}

.ql-filename {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.3;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ql-submeta {
  margin: 2px 0 0;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.ql-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
}

.ql-nav-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line);
  background: var(--surface);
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
  gap: 5px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}

.ql-btn {
  height: 28px;
  padding: 0 10px;
  white-space: nowrap;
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

.ql-icon-btn {
  width: 26px;
  height: 26px;
  padding: 0;
}

.ql-close-btn {
  width: 28px;
  height: 28px;
}

.ql-chip-btn {
  height: 24px;
  padding: 0 8px;
  font-size: 11px;
}

.ql-chip-btn.is-active {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 650;
}

.ql-banner-row {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--surface);
  font-size: 11px;
}

.ql-notice-pill,
.ql-copied-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ql-notice-pill {
  color: var(--text-2);
}

.ql-copied-pill {
  margin-left: auto;
  color: var(--success, var(--accent));
  font-weight: 600;
}

.ql-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface);
}

.ql-subbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  border-bottom: 1px solid var(--line);
  background: color-mix(in srgb, var(--surface-2) 60%, var(--surface));
}

.ql-subbar-label {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

.ql-subbar-hint {
  font-size: 11px;
  color: var(--text-3);
}

.ql-subbar-tools {
  display: flex;
  align-items: center;
  gap: 5px;
}

.ql-zoom-val {
  min-width: 38px;
  text-align: center;
  font-size: 11px;
  font-family: var(--font-mono);
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
}

/* PDF */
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

.ql-pdf-frame {
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--surface-2);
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
  height: 24px;
  padding: 0 10px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
}

.ql-sheet-tab.is-active {
  background: var(--accent-weak);
  border-color: var(--accent);
  color: var(--accent);
  font-weight: 650;
}

.ql-sheet-search-box {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--r-chip, 7px);
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-3);
}

.ql-sheet-search {
  width: 144px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text);
  font-size: 11.5px;
}

.ql-match-count {
  font-size: 10.5px;
  color: var(--accent);
  font-weight: 600;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.ql-table-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.ql-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.ql-table th,
.ql-table td {
  padding: 6px 10px;
  border-right: 1px solid var(--line);
  border-bottom: 1px solid var(--line);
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
  width: 42px;
  text-align: center;
  background: var(--surface-2);
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
}

.ql-table tr.is-header-row td {
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--surface-2);
  color: var(--text);
  font-weight: 650;
}

.ql-table tr.is-header-row .ql-row-idx {
  position: sticky;
  top: 0;
  left: 0;
  z-index: 3;
}

.ql-cell {
  cursor: pointer;
  color: var(--text);
  transition: background-color 100ms ease;
}

.ql-cell:hover {
  background: var(--hover);
}

.ql-cell.is-match {
  background: var(--accent-weak);
  color: var(--accent);
  font-weight: 650;
}

.ql-sheet-foot {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 14px;
  border-top: 1px solid var(--line);
  background: var(--surface-2);
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

/* Word (.docx) & Markdown 阅读纸张 */
.ql-doc-paper {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 26px;
  line-height: 1.72;
  font-size: 13.5px;
  color: var(--text);
  user-select: text;
}

.ql-doc-paper :deep(h1),
.ql-doc-paper :deep(h2),
.ql-doc-paper :deep(h3),
.ql-doc-paper :deep(h4) {
  margin: 1.1em 0 0.45em;
  line-height: 1.35;
  color: var(--text);
}

.ql-doc-paper :deep(h1:first-child),
.ql-doc-paper :deep(h2:first-child) {
  margin-top: 0;
}

.ql-doc-paper :deep(p) {
  margin: 0 0 0.75em;
  color: var(--text);
}

.ql-doc-paper :deep(ul),
.ql-doc-paper :deep(ol) {
  margin: 0 0 0.85em;
  padding-left: 1.5em;
}

.ql-doc-paper :deep(li) {
  margin-bottom: 0.3em;
}

.ql-doc-paper :deep(blockquote) {
  margin: 0.8em 0;
  padding: 6px 12px;
  border-left: 3px solid var(--accent);
  background: var(--surface-2);
  color: var(--text-2);
  border-radius: 0 var(--r-chip, 6px) var(--r-chip, 6px) 0;
}

.ql-doc-paper :deep(code) {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--surface-2);
  font-family: var(--font-mono);
  font-size: 12px;
}

.ql-doc-paper :deep(pre) {
  padding: 12px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--surface-2);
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
  font-size: 12.5px;
}

.ql-doc-paper :deep(th),
.ql-doc-paper :deep(td) {
  padding: 7px 10px;
  border: 1px solid var(--line-strong);
  text-align: left;
}

.ql-doc-paper :deep(th) {
  background: var(--surface-2);
  font-weight: 650;
}

.ql-doc-paper :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: var(--r-tile, 8px);
}

/* 文本 / 代码行号 */
.ql-code-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 10px 0;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.65;
  user-select: text;
}

.ql-code-lines {
  margin: 0;
  padding: 0;
  list-style: none;
}

.ql-code-lines li {
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr);
  padding: 0 14px 0 6px;
}

.ql-code-lines li:hover {
  background: var(--hover);
}

.ql-line-no {
  padding-right: 12px;
  text-align: right;
  color: var(--text-3);
  user-select: none;
  font-variant-numeric: tabular-nums;
}

.ql-line-text {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--text);
}

/* 图片 */
.ql-image-canvas {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  display: grid;
  place-items: center;
  padding: 16px;
  background-color: var(--surface-2);
  background-image: conic-gradient(var(--surface-3) 25%, transparent 0 50%, var(--surface-3) 0 75%, transparent 0);
  background-size: 16px 16px;
}

.ql-image-canvas img {
  display: block;
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  border-radius: 6px;
  box-shadow: 0 6px 24px rgb(0 0 0 / 0.24);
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
  background: var(--surface-2);
}

.ql-video {
  max-width: 100%;
  max-height: 100%;
  border-radius: var(--r-tile, 8px);
  background: #000;
}

.ql-audio-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  width: min(460px, 100%);
  padding: 24px;
  border-radius: var(--r-card, 12px);
  border: 1px solid var(--line);
  background: var(--surface);
}

.ql-audio-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: 16px;
  background: var(--accent-weak);
  color: var(--accent);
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
  gap: 10px;
  padding: 28px 24px;
  text-align: center;
  color: var(--text-2);
}

.ql-empty-state strong {
  font-size: 14px;
  color: var(--text);
}

.ql-empty-state p {
  margin: 0;
  max-width: 440px;
  font-size: 12.5px;
  line-height: 1.6;
}

.ql-error-text {
  color: var(--danger);
}

.ql-meta-icon {
  display: grid;
  place-items: center;
  width: 56px;
  height: 56px;
  border-radius: var(--r-card, 12px);
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--accent);
}

.ql-meta-ext {
  padding: 2px 8px;
  border-radius: var(--r-chip, 6px);
  background: var(--accent-weak);
  color: var(--accent);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
}

.ql-meta-dl {
  margin: 6px 0 4px;
  width: min(440px, 100%);
  padding: 10px 12px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  text-align: left;
  font-size: 11.5px;
}

.ql-meta-dl > div {
  display: grid;
  grid-template-columns: 64px minmax(0, 1fr);
  gap: 8px;
  padding: 3px 0;
}

.ql-meta-dl dt {
  color: var(--text-3);
}

.ql-meta-dl dd {
  margin: 0;
  color: var(--text);
  overflow-wrap: anywhere;
  user-select: text;
}

.ql-empty-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 6px;
}

.ql-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--line-strong);
  border-top-color: var(--accent);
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
  padding: 7px 14px;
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
  padding: 1px 5px;
  margin: 0 2px;
  border-radius: 4px;
  border: 1px solid var(--line-strong);
  background: var(--surface);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 10px;
}
</style>
