<script setup lang="ts">
/**
 * 桌面临时文件列表 Tab：
 * - 浏览当前用户桌面目录的真实文件与文件夹，支持拼音首字母搜索、原生 OLE 拖出到外部软件、
 *   系统默认程序打开与资源管理器定位；
 * - 文件预览直接复用文件中转站同一套 Quick Look 组件（桌面端打开无边框独立 QuickLookWindow，
 *   网页预览态打开共享 QuickLookModal -> QuickLookViewer），完整享受多格式预览与编辑保存能力；
 * - 文件夹条目点击直接用系统资源管理器打开，绝不误把目录喂给文件内容预览。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import {
  detectPreviewCategory,
  formatFileSize,
  parseCsvText,
  type FilePreview
} from '@/features/files/filePreviewFormat'
import {
  openDesktopQuickLook,
  registerDesktopPreviewSamples
} from '@/features/files/shelf'
import {
  DESKTOP_FILES_VIEW_STORAGE_KEY,
  isHtmlDesktopFile,
  normalizeDesktopFilesViewMode,
  type DesktopFilesViewMode
} from '@/features/island/desktopFileUtils'
import { invokeHost, isDesktop } from '@/lib/desktop/desktop'
import { vGsapPress } from '@/lib/gsapMotion'
import type { GsapPose } from '@/lib/motionPresets'
import { matchTextQuery } from '@/lib/pinyinMatch'

export type DesktopFilePreviewKind = 'image' | 'text' | 'pdf' | 'dir' | 'other'

export interface DesktopFileItem {
  name: string
  path: string
  ext: string
  size: number
  modifiedMs: number
  isDir: boolean
  previewKind: DesktopFilePreviewKind
}

defineProps<{
  actionTapPose?: GsapPose
  reducedMotion?: boolean
}>()

const files = ref<DesktopFileItem[]>([])
const loading = ref(false)
const loadError = ref('')
const inlineNotice = ref('')
const searchQuery = ref('')
const searchInputEl = ref<HTMLInputElement | null>(null)
const viewMode = ref<DesktopFilesViewMode>(readSavedViewMode())

function readSavedViewMode(): DesktopFilesViewMode {
  try {
    return normalizeDesktopFilesViewMode(window.localStorage.getItem(DESKTOP_FILES_VIEW_STORAGE_KEY))
  } catch {
    return 'list'
  }
}

function setViewMode(mode: DesktopFilesViewMode): void {
  viewMode.value = mode
  try {
    window.localStorage.setItem(DESKTOP_FILES_VIEW_STORAGE_KEY, mode)
  } catch {
    // 隐私模式或受限环境静默忽略
  }
}

let listReqSeq = 0
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** 浏览器预览态 Mock 桌面临时文件数据（仅在非桌面宿主环境生效，直接生成标准 FilePreview 供 QuickLookViewer 渲染）。 */
const MOCK_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#1e3a8a"/>
      <stop offset="55%" stop-color="#2563eb"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="640" height="360" rx="20" fill="url(#g)"/>
  <rect x="44" y="40" width="552" height="52" rx="26" fill="rgba(255,255,255,0.18)" stroke="rgba(255,255,255,0.38)"/>
  <circle cx="78" cy="66" r="10" fill="#93c5fd"/>
  <rect x="102" y="59" width="160" height="14" rx="7" fill="rgba(255,255,255,0.86)"/>
  <rect x="44" y="114" width="552" height="202" rx="18" fill="rgba(15,23,42,0.28)" stroke="rgba(255,255,255,0.28)"/>
  <text x="68" y="162" fill="#ffffff" font-family="Segoe UI, sans-serif" font-size="22" font-weight="600">DesktopHub-Lite 桌面文件 Quick Look</text>
  <text x="68" y="198" fill="#dbeafe" font-family="Segoe UI, sans-serif" font-size="14">复用文件中转同源 QuickLookViewer · 适应 / 1:1 缩放预览</text>
  <rect x="68" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
  <rect x="228" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
  <rect x="388" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
</svg>`

const MOCK_PDF_DATA_URL =
  'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAxMzcgPj4Kc3RyZWFtCkJUCi9GMSAyMCBUZgo1NiA3NjAgVGQKKFE0IFByb2plY3QgUmV2aWV3IC0gRGVza3RvcEh1YiBMaXRlKSBUagowIC0zMiBUZAovRjEgMTIgVGYKKEJyb3dzZXIgTW9jayBQREYgUHJldmlldyBEb2N1bWVudCkgVGoKRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDA0MTYgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0ODYKJSVFT0YK'

function createBrowserMocks(): { items: DesktopFileItem[]; previews: Record<string, FilePreview> } {
  const now = Date.now()
  const items: DesktopFileItem[] = [
    {
      name: '产品原型截图_v2.png',
      path: 'C:\\Users\\Demo\\Desktop\\产品原型截图_v2.png',
      ext: 'png',
      size: 284160,
      modifiedMs: now - 4 * 60_000,
      isDir: false,
      previewKind: 'image'
    },
    {
      name: '本周工作纪要.md',
      path: 'C:\\Users\\Demo\\Desktop\\本周工作纪要.md',
      ext: 'md',
      size: 3820,
      modifiedMs: now - 26 * 60_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: '上线核对清单.csv',
      path: 'C:\\Users\\Demo\\Desktop\\上线核对清单.csv',
      ext: 'csv',
      size: 1640,
      modifiedMs: now - 52 * 60_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: '桌面配置清单.json',
      path: 'C:\\Users\\Demo\\Desktop\\桌面配置清单.json',
      ext: 'json',
      size: 1248,
      modifiedMs: now - 2 * 3_600_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: '交互原型预览.html',
      path: 'C:\\Users\\Demo\\Desktop\\交互原型预览.html',
      ext: 'html',
      size: 6420,
      modifiedMs: now - 3 * 3_600_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: 'Q4项目复盘报告.pdf',
      path: 'C:\\Users\\Demo\\Desktop\\Q4项目复盘报告.pdf',
      ext: 'pdf',
      size: 1_482_752,
      modifiedMs: now - 26 * 3_600_000,
      isDir: false,
      previewKind: 'pdf'
    },
    {
      name: '需求评审文档.docx',
      path: 'C:\\Users\\Demo\\Desktop\\需求评审文档.docx',
      ext: 'docx',
      size: 512_000,
      modifiedMs: now - 3 * 86_400_000,
      isDir: false,
      previewKind: 'other'
    },
    {
      name: '临时设计素材',
      path: 'C:\\Users\\Demo\\Desktop\\临时设计素材',
      ext: '',
      size: 0,
      modifiedMs: now - 5 * 86_400_000,
      isDir: true,
      previewKind: 'dir'
    }
  ]

  const mdText = `# 本周工作纪要（桌面临时草稿）

- [x] 桌面文件预览直接复用文件中转站 QuickLookViewer
- [x] 支持图片缩放 / Markdown 渲染 / CSV 表格 / JSON 格式化 / PDF 预览
- [x] 支持桌面纯文本与 CSV 原位保存写回原文件
- [ ] 整理 Q4 复盘材料并归档至项目目录

> 提示：按 Esc 或点击关闭按钮返回桌面文件列表，不收起灵动岛。`

  const csvText = `模块,状态,负责人,备注
桌面文件预览,已复用 QuickLookViewer,前端,支持多格式与编辑写回
路径边界校验,已启用,Rust 后端,仅允许访问当前桌面目录
主题对比度,全 9 套通过,QA,支持独立浅/深色阅读皮肤`

  const jsonText = JSON.stringify(
    {
      schemaVersion: 2,
      panel: 'desktop-files',
      quickLookReused: true,
      filters: {
        skipShortcuts: ['.lnk', '.url'],
        skipSystem: ['desktop.ini', 'thumbs.db'],
        maxItems: 200
      }
    },
    null,
    2
  )

  const csvSheet = parseCsvText(csvText, '上线核对清单')

  const previews: Record<string, FilePreview> = {
    [items[0].path]: {
      kind: 'image',
      extension: 'PNG',
      mime: 'image/svg+xml',
      size: items[0].size,
      modifiedMs: items[0].modifiedMs,
      dataUri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MOCK_IMAGE_SVG)}`,
      text: null,
      truncated: false,
      notice: null
    },
    [items[1].path]: {
      kind: 'text',
      extension: 'MD',
      mime: 'text/markdown',
      size: items[1].size,
      modifiedMs: items[1].modifiedMs,
      dataUri: null,
      text: mdText,
      truncated: false,
      notice: null
    },
    [items[2].path]: {
      kind: 'spreadsheet',
      extension: 'CSV',
      mime: 'text/csv',
      size: items[2].size,
      modifiedMs: items[2].modifiedMs,
      dataUri: null,
      text: csvText,
      sheets: [csvSheet],
      truncated: csvSheet.truncated,
      notice: null
    },
    [items[3].path]: {
      kind: 'text',
      extension: 'JSON',
      mime: 'application/json',
      size: items[3].size,
      modifiedMs: items[3].modifiedMs,
      dataUri: null,
      text: jsonText,
      truncated: false,
      notice: null
    },
    [items[4].path]: {
      kind: 'text',
      extension: 'HTML',
      mime: 'text/html',
      size: items[4].size,
      modifiedMs: items[4].modifiedMs,
      dataUri: null,
      text: '<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8"><title>交互原型预览</title></head>\n<body><h1>DesktopHub Lite HTML 快捷预览</h1></body>\n</html>',
      truncated: false,
      notice: null
    },
    [items[5].path]: {
      kind: 'pdf',
      extension: 'PDF',
      mime: 'application/pdf',
      size: items[5].size,
      modifiedMs: items[5].modifiedMs,
      dataUri: MOCK_PDF_DATA_URL,
      text: null,
      truncated: false,
      notice: null
    },
    [items[6].path]: {
      kind: 'legacy-office',
      extension: 'DOCX',
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      size: items[6].size,
      modifiedMs: items[6].modifiedMs,
      dataUri: null,
      text: null,
      truncated: false,
      notice: '浏览器示例未内嵌二进制 Word 文件；桌面版可直接由 QuickLookViewer 渲染 .docx 语义排版。'
    }
  }
  return { items, previews }
}

const browserMockData = createBrowserMocks()
if (!isDesktop) {
  registerDesktopPreviewSamples(browserMockData.previews)
}

const filteredFiles = computed(() => {
  const q = searchQuery.value.trim()
  if (!q) return files.value
  return files.value.filter(item => matchTextQuery(item.name, q))
})

const countText = computed(() => {
  const total = files.value.length
  const visible = filteredFiles.value.length
  return searchQuery.value.trim() ? `${visible} / ${total} 项` : `共 ${total} 项`
})

function showInlineNotice(msg: string): void {
  inlineNotice.value = msg
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => {
    inlineNotice.value = ''
  }, 2600)
}

// 桌面文件直接原生 OLE 拖出到微信 / 浏览器 / 文件夹（超过 6px 触发）
let dragItemPointer: { item: DesktopFileItem; x: number; y: number } | undefined
let itemDragged = false
const itemDraggingOut = ref(false)

function beginItemDrag(event: PointerEvent, item: DesktopFileItem): void {
  itemDragged = false
  if (event.button !== 0 || itemDraggingOut.value) return
  const target = event.target instanceof HTMLElement ? event.target : null
  if (target?.closest('.df-item-actions')) return
  dragItemPointer = { item, x: event.clientX, y: event.clientY }
}

function releaseItemDrag(): void {
  dragItemPointer = undefined
}

async function moveItemDrag(event: PointerEvent): Promise<void> {
  if (!dragItemPointer || !(event.buttons & 1)) {
    releaseItemDrag()
    return
  }
  if (Math.hypot(event.clientX - dragItemPointer.x, event.clientY - dragItemPointer.y) < 6) return
  const targetItem = dragItemPointer.item
  itemDragged = true
  releaseItemDrag()
  if (!isDesktop) {
    showInlineNotice('拖出到外部软件请在桌面版中使用')
    return
  }
  itemDraggingOut.value = true
  try {
    const dropped = await invokeHost<boolean>('drag_desktop_file', { path: targetItem.path })
    showInlineNotice(dropped ? '已拖出到目标应用' : '已取消拖出')
  } catch (err) {
    showInlineNotice(err instanceof Error ? err.message : String(err))
  } finally {
    itemDraggingOut.value = false
  }
}

function onItemClick(item: DesktopFileItem): void {
  if (itemDragged) {
    itemDragged = false
    return
  }
  if (item.isDir || item.previewKind === 'dir') {
    void openWithSystem(item)
    return
  }
  void openPreview(item)
}

function iconForItem(item: DesktopFileItem): IconName {
  if (item.isDir || item.previewKind === 'dir') return 'folder'
  if (isHtmlDesktopFile(item)) return 'globe'
  const detected = detectPreviewCategory(item.name, false)
  if (detected.kind === 'image') return 'image'
  if (detected.kind === 'pdf' || detected.kind === 'docx' || detected.kind === 'legacy-office') return 'sticky-note'
  if (detected.kind === 'text' || detected.kind === 'spreadsheet') return 'text'
  if (detected.kind === 'audio') return 'volume'
  return 'sticky-note'
}

function badgeForItem(item: DesktopFileItem): string {
  if (item.isDir || item.previewKind === 'dir') return 'DIR'
  return detectPreviewCategory(item.name, false).badge
}

function formatRelativeTime(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return ''
  const now = Date.now()
  const diff = Math.max(0, now - ms)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`

  const today = new Date(now)
  const target = new Date(ms)
  const sameDay =
    target.getFullYear() === today.getFullYear() &&
    target.getMonth() === today.getMonth() &&
    target.getDate() === today.getDate()
  if (sameDay) {
    return `${Math.floor(diff / 3_600_000)}小时前`
  }

  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const isYesterday =
    target.getFullYear() === yesterday.getFullYear() &&
    target.getMonth() === yesterday.getMonth() &&
    target.getDate() === yesterday.getDate()
  if (isYesterday) {
    const hh = String(target.getHours()).padStart(2, '0')
    const mm = String(target.getMinutes()).padStart(2, '0')
    return `昨天 ${hh}:${mm}`
  }

  if (target.getFullYear() === today.getFullYear()) {
    return `${target.getMonth() + 1}月${target.getDate()}日`
  }
  return `${target.getFullYear()}/${target.getMonth() + 1}/${target.getDate()}`
}

async function loadDesktopFiles(): Promise<void> {
  const seq = ++listReqSeq
  loading.value = true
  loadError.value = ''
  try {
    if (!isDesktop) {
      registerDesktopPreviewSamples(browserMockData.previews)
      if (seq === listReqSeq) files.value = browserMockData.items
      return
    }
    const items = await invokeHost<DesktopFileItem[]>('list_desktop_files')
    if (seq === listReqSeq) {
      files.value = Array.isArray(items) ? items : []
    }
  } catch (err) {
    if (seq === listReqSeq) {
      loadError.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (seq === listReqSeq) loading.value = false
  }
}

async function openPreview(item: DesktopFileItem, newWindow = false): Promise<void> {
  if (item.isDir || item.previewKind === 'dir') {
    await openWithSystem(item)
    return
  }
  try {
    await openDesktopQuickLook(item, filteredFiles.value, { newWindow })
  } catch (err) {
    showInlineNotice(err instanceof Error ? err.message : String(err))
  }
}

async function openHtmlInBrowser(item: DesktopFileItem): Promise<void> {
  if (!isHtmlDesktopFile(item)) return
  if (!isDesktop) {
    showInlineNotice(`浏览器预览模式：桌面版将用默认浏览器打开「${item.name}」`)
    window.dispatchEvent(new CustomEvent('dhl-desktop-html-open', { detail: { path: item.path, name: item.name } }))
    return
  }
  try {
    await invokeHost('open_desktop_html_in_browser', { path: item.path })
  } catch (err) {
    showInlineNotice(err instanceof Error ? err.message : String(err))
  }
}

async function openWithSystem(item: DesktopFileItem): Promise<void> {
  if (!isDesktop) {
    showInlineNotice(
      item.isDir
        ? `浏览器预览模式：桌面版将在资源管理器中打开文件夹「${item.name}」`
        : `浏览器预览模式：桌面版将调用默认程序打开「${item.name}」`
    )
    return
  }
  try {
    await invokeHost('open_desktop_file', { path: item.path })
  } catch (err) {
    showInlineNotice(err instanceof Error ? err.message : String(err))
  }
}

async function revealInExplorer(item: DesktopFileItem): Promise<void> {
  if (!isDesktop) {
    showInlineNotice(`浏览器预览模式：桌面版将在资源管理器中定位「${item.name}」`)
    return
  }
  try {
    await invokeHost('reveal_desktop_file', { path: item.path })
  } catch (err) {
    showInlineNotice(err instanceof Error ? err.message : String(err))
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing) return
  if (event.key === 'Escape' && searchQuery.value) {
    event.preventDefault()
    event.stopPropagation()
    searchQuery.value = ''
  }
}

onMounted(() => {
  window.addEventListener('pointermove', moveItemDrag)
  window.addEventListener('pointerup', releaseItemDrag)
  window.addEventListener('pointercancel', releaseItemDrag)
  void loadDesktopFiles()
})

onBeforeUnmount(() => {
  releaseItemDrag()
  window.removeEventListener('pointermove', moveItemDrag)
  window.removeEventListener('pointerup', releaseItemDrag)
  window.removeEventListener('pointercancel', releaseItemDrag)
  clearTimeout(noticeTimer)
})

defineExpose({ refresh: loadDesktopFiles })
</script>

<template>
  <div class="desktop-files" @keydown="onKeydown">
    <!-- 内联反馈条（不弹出独立悬浮 Toast） -->
    <div v-if="inlineNotice" class="df-inline-notice" role="status">
      <Icon name="info" :size="12" />
      <span>{{ inlineNotice }}</span>
    </div>

    <div class="df-toolbar">
      <div class="app-search-box df-search-box">
        <Icon name="search" :size="13" />
        <input
          ref="searchInputEl"
          v-model="searchQuery"
          type="text"
          spellcheck="false"
          autocomplete="off"
          placeholder="搜索桌面文件（支持拼音首字母）…"
          aria-label="搜索桌面文件"
        />
        <button
          v-if="searchQuery"
          class="app-search-clear"
          type="button"
          aria-label="清空桌面文件搜索"
          @click="searchQuery = ''"
        >
          <Icon name="close" :size="12" />
        </button>
      </div>

      <span class="df-count" :title="`桌面条目：${countText}`">{{ countText }}</span>

      <div class="df-view-toggle" role="group" aria-label="桌面文件视图切换">
        <button
          type="button"
          class="df-view-btn"
          :class="{ 'is-active': viewMode === 'list' }"
          :aria-pressed="viewMode === 'list'"
          @click="setViewMode('list')"
        >
          列表
        </button>
        <button
          type="button"
          class="df-view-btn"
          :class="{ 'is-active': viewMode === 'grid' }"
          :aria-pressed="viewMode === 'grid'"
          @click="setViewMode('grid')"
        >
          网格
        </button>
      </div>

      <button
        v-gsap-press="actionTapPose"
        type="button"
        class="df-refresh-btn"
        :class="{ 'is-loading': loading && !reducedMotion }"
        :disabled="loading"
        title="刷新桌面文件"
        aria-label="刷新桌面文件"
        @click="loadDesktopFiles"
      >
        <Icon name="refresh" :size="13" />
      </button>
    </div>

    <div v-if="loading && !files.length" class="empty-guide-card df-empty" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="refresh" :size="18" />
      </span>
      <strong class="empty-guide-title">正在读取桌面文件…</strong>
    </div>

    <div v-else-if="loadError" class="empty-guide-card df-empty" role="alert">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon name="info" :size="18" />
      </span>
      <strong class="empty-guide-title">读取桌面文件失败</strong>
      <p class="empty-guide-desc">{{ loadError }}</p>
      <button type="button" class="empty-guide-cta" @click="loadDesktopFiles">
        <Icon name="refresh" :size="13" />
        <span>重新加载</span>
      </button>
    </div>

    <div v-else-if="!filteredFiles.length" class="empty-guide-card df-empty" role="status">
      <span class="empty-guide-icon" aria-hidden="true">
        <Icon :name="searchQuery ? 'search' : 'folder'" :size="19" />
      </span>
      <strong class="empty-guide-title">{{ searchQuery ? '未找到匹配的桌面文件' : '桌面暂无临时文件' }}</strong>
      <p class="empty-guide-desc">
        {{
          searchQuery
            ? '可尝试缩短关键词、输入拼音首字母或清空搜索查看全部。'
            : '已自动忽略快捷方式（.lnk/.url）与系统隐藏文件，桌面新建或存入文件后点右上角刷新即可直览。'
        }}
      </p>
      <button
        v-if="searchQuery"
        v-gsap-press="actionTapPose"
        type="button"
        class="empty-guide-cta"
        @click="searchQuery = ''"
      >
        <Icon name="close" :size="13" />
        <span>清空搜索</span>
      </button>
    </div>

    <ul
      v-else
      class="df-list scroll-y"
      :class="{ 'is-grid': viewMode === 'grid' }"
      :aria-label="viewMode === 'grid' ? '桌面临时文件网格' : '桌面临时文件列表'"
    >
      <li
        v-for="item in filteredFiles"
        :key="item.path"
        class="df-item"
        :class="{ 'is-dir': item.isDir, 'is-grid-card': viewMode === 'grid', 'is-html': isHtmlDesktopFile(item) }"
        tabindex="0"
        role="button"
        :aria-label="
          item.isDir
            ? `打开文件夹 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
            : `快速预览 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`
        "
        @pointerdown="beginItemDrag($event, item)"
        @dragstart.prevent
        @click="onItemClick(item)"
        @keydown.enter.prevent="itemDragged = false; onItemClick(item)"
        @keydown.space.prevent="itemDragged = false; onItemClick(item)"
      >
        <span class="df-item-badge" :class="[`kind-${item.previewKind}`, { 'kind-html': isHtmlDesktopFile(item) }]">
          <Icon :name="iconForItem(item)" :size="viewMode === 'grid' ? 16 : 14" />
          <span class="df-item-ext">{{ badgeForItem(item) }}</span>
        </span>

        <div class="df-item-main">
          <span class="df-item-name" :title="item.name">{{ item.name }}</span>
          <span class="df-item-meta">
            <span>{{ formatRelativeTime(item.modifiedMs) || '未知时间' }}</span>
            <span aria-hidden="true">·</span>
            <span>{{ formatFileSize(item.size, item.isDir) }}</span>
          </span>
        </div>

        <div class="df-item-actions" @click.stop>
          <button
            v-if="isHtmlDesktopFile(item)"
            v-gsap-press="actionTapPose"
            type="button"
            class="df-row-btn df-browser-btn"
            title="用默认浏览器打开"
            aria-label="用默认浏览器打开"
            @click="openHtmlInBrowser(item)"
          >
            <Icon name="globe" :size="13" />
          </button>
          <button
            v-if="!item.isDir"
            v-gsap-press="actionTapPose"
            type="button"
            class="df-row-btn"
            title="快速预览（与文件中转同源）"
            aria-label="快速预览文件"
            @click="openPreview(item)"
          >
            <Icon name="eye" :size="13" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            type="button"
            class="df-row-btn"
            :title="item.isDir ? '在资源管理器中打开文件夹' : '用系统默认程序打开'"
            :aria-label="item.isDir ? '打开文件夹' : '用系统默认程序打开'"
            @click="openWithSystem(item)"
          >
            <Icon name="external" :size="13" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            type="button"
            class="df-row-btn"
            title="定位所在文件夹"
            aria-label="定位所在文件夹"
            @click="revealInExplorer(item)"
          >
            <Icon name="folder" :size="13" />
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.desktop-files {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  color: var(--text);
}

.df-inline-notice {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-radius: var(--r-chip, 6px);
  background: var(--accent-weak);
  border: 1px solid color-mix(in srgb, var(--accent) 34%, var(--line));
  color: var(--accent-ink, var(--accent));
  font-size: 11px;
  line-height: 1.35;
}

.df-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.df-search-box {
  flex: 1;
  min-width: 0;
}

.df-count {
  flex: none;
  padding: 0 7px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  border-radius: var(--r-chip, 6px);
  background: var(--surface-2);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.df-view-toggle {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  height: 30px;
  box-sizing: border-box;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface-2);
}

.df-view-btn {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: calc(var(--r-chip, 6px) - 2px);
  background: transparent;
  color: var(--text-2);
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease), color var(--dur-fast) var(--ease);
}

.df-view-btn:hover:not(.is-active) {
  background: var(--hover);
  color: var(--text);
}

.df-view-btn.is-active {
  background: var(--accent-weak);
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}

.df-view-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}

.df-refresh-btn {
  flex: none;
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--tile-rest-bg);
  color: var(--text-2);
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.df-refresh-btn:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.df-refresh-btn:disabled {
  opacity: 0.6;
  cursor: wait;
}

.df-refresh-btn.is-loading svg {
  animation: df-spin 0.9s linear infinite;
}

@keyframes df-spin {
  to {
    transform: rotate(360deg);
  }
}

.df-empty {
  margin: 2px 0;
  padding: 18px 12px;
}

.df-list {
  list-style: none;
  margin: 0;
  padding: 2px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 288px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}

.df-list.is-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
}

.df-list:hover,
.df-list:focus-within {
  scrollbar-color: var(--line-strong) transparent;
}

.df-list::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.df-list::-webkit-scrollbar-thumb {
  background: var(--line-strong);
  border-radius: 999px;
}

.df-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--tile-rest-bg);
  cursor: pointer;
  user-select: none;
  transition:
    background var(--dur-fast) var(--ease-out),
    border-color var(--dur-fast) var(--ease-out),
    box-shadow var(--dur-fast) var(--ease-out);
}

.df-item:hover {
  background: var(--tile-surface);
  border-color: var(--line-strong);
}

.df-item:focus-visible,
.df-row-btn:focus-visible,
.df-refresh-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -1px;
}

.df-item-badge {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
}

.df-item-badge.kind-image {
  color: var(--accent-ink, var(--accent));
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 32%, var(--line));
}

.df-item-badge.kind-pdf {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, var(--surface-2));
  border-color: color-mix(in srgb, var(--danger) 30%, var(--line));
}

.df-item-badge.kind-text {
  color: var(--accent-ink, var(--accent));
}

.df-item-badge.kind-dir {
  color: var(--warning, #d97706);
  background: color-mix(in srgb, var(--warning, #d97706) 10%, var(--surface-2));
  border-color: color-mix(in srgb, var(--warning, #d97706) 30%, var(--line));
}

.df-item-ext {
  font-family: var(--font-mono);
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
}

.df-item-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.df-item-name {
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1.25;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-item-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10.5px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.df-item-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0.72;
  transition: opacity var(--dur-fast) var(--ease);
}

.df-item:hover .df-item-actions,
.df-item:focus-within .df-item-actions {
  opacity: 1;
}

.df-row-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid transparent;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}

.df-row-btn:hover {
  background: var(--hover);
  border-color: var(--line);
  color: var(--text);
}

.df-browser-btn {
  color: var(--accent-ink, var(--accent));
}

.df-browser-btn:hover {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 34%, var(--line));
  color: var(--accent-ink, var(--accent));
}

.df-item-badge.kind-html {
  color: var(--accent-ink, var(--accent));
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 36%, var(--line));
}

.df-item.is-grid-card {
  position: relative;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 8px;
}

.df-item.is-grid-card .df-item-badge {
  width: 100%;
  height: 44px;
  flex-direction: row;
  gap: 6px;
}

.df-item.is-grid-card .df-item-ext {
  font-size: 10px;
}

.df-item.is-grid-card .df-item-main {
  gap: 3px;
}

.df-item.is-grid-card .df-item-actions {
  justify-content: flex-end;
  padding-top: 2px;
  border-top: 1px solid color-mix(in srgb, var(--line) 65%, transparent);
  opacity: 0.88;
}
</style>

<style>
/* ==================== 特色器物主题适配收口（非 scoped 块防 Vue :global 后置截断） ==================== */
.island.variant-pixel .desktop-files .df-item,
.island.variant-pixel .desktop-files .df-refresh-btn,
.island.variant-pixel .desktop-files .df-count,
.island.variant-pixel .desktop-files .df-item-badge {
  border-radius: 0;
  border-width: 2px;
  border-color: #0f0d1a;
}

.island.variant-blueprint .desktop-files .df-item,
.island.variant-blueprint .desktop-files .df-refresh-btn,
.island.variant-blueprint .desktop-files .df-count,
.island.variant-blueprint .desktop-files .df-item-badge {
  border-radius: 1px;
  border-style: dashed;
}

.island.variant-mecha .desktop-files .df-item,
.island.variant-mecha .desktop-files .df-refresh-btn {
  border-radius: 2px;
}

:root[data-theme='crystal'] .desktop-files .df-item {
  background: var(--tile-rest-bg);
}

:root[data-theme='crystal'] .desktop-files .df-item:hover {
  background: var(--tile-surface);
}
</style>