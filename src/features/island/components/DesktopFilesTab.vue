<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import Icon from '@/components/Icon.vue'
import type { IconName } from '@/components/icon-data'
import { base64DataUriToBlobUrl } from '@/features/files/filePreviewFormat'
import { copyIslandText, invokeHost, isDesktop } from '@/lib/desktop/desktop'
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

export interface DesktopFilePreview {
  name: string
  path: string
  ext: string
  kind: 'image' | 'text' | 'pdf' | 'other'
  size: number
  modifiedMs: number
  dataUrl: string | null
  text: string | null
  truncated: boolean
  totalBytes: number
  notice: string | null
}

const props = defineProps<{
  actionTapPose?: GsapPose
  reducedMotion?: boolean
}>()

const emit = defineEmits<{
  previewChange: [open: boolean]
}>()

const files = ref<DesktopFileItem[]>([])
const loading = ref(false)
const loadError = ref('')
const inlineNotice = ref('')
const searchQuery = ref('')
const searchInputEl = ref<HTMLInputElement | null>(null)

const selectedItem = ref<DesktopFileItem | null>(null)
const preview = ref<DesktopFilePreview | null>(null)
const previewLoading = ref(false)
const previewError = ref('')

const imageZoom = ref(100)
const imageFitMode = ref<'fit' | 'zoom'>('fit')
const imageFailed = ref(false)
const imageNatural = ref({ width: 0, height: 0 })
const copied = ref(false)
const pdfBlobUrl = ref('')

let listReqSeq = 0
let previewReqSeq = 0
let activePdfObjectUrl: string | null = null
let copiedTimer: ReturnType<typeof setTimeout> | undefined
let noticeTimer: ReturnType<typeof setTimeout> | undefined

/** 浏览器预览态 Mock 桌面临时文件数据（仅在非桌面宿主环境生效）。 */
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
  <text x="68" y="162" fill="#ffffff" font-family="Segoe UI, sans-serif" font-size="22" font-weight="600">DesktopHub-Lite 原型预览 v2</text>
  <text x="68" y="198" fill="#dbeafe" font-family="Segoe UI, sans-serif" font-size="14">桌面文件速览 · 缩放预览示例图片（640 × 360）</text>
  <rect x="68" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
  <rect x="228" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
  <rect x="388" y="232" width="144" height="44" rx="10" fill="rgba(255,255,255,0.2)"/>
</svg>`

const MOCK_PDF_DATA_URL =
  'data:application/pdf;base64,JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCAxMzcgPj4Kc3RyZWFtCkJUCi9GMSAyMCBUZgo1NiA3NjAgVGQKKFE0IFByb2plY3QgUmV2aWV3IC0gRGVza3RvcEh1YiBMaXRlKSBUagowIC0zMiBUZAovRjEgMTIgVGYKKEJyb3dzZXIgTW9jayBQREYgUHJldmlldyBEb2N1bWVudCkgVGoKRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDA0MTYgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0ODYKJSVFT0YK'

function createBrowserMocks(): { items: DesktopFileItem[]; previews: Record<string, DesktopFilePreview> } {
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
      name: '本周工作待办.md',
      path: 'C:\\Users\\Demo\\Desktop\\本周工作待办.md',
      ext: 'md',
      size: 1428,
      modifiedMs: now - 35 * 60_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: '桌面配置清单.json',
      path: 'C:\\Users\\Demo\\Desktop\\桌面配置清单.json',
      ext: 'json',
      size: 864,
      modifiedMs: now - 3 * 3_600_000,
      isDir: false,
      previewKind: 'text'
    },
    {
      name: 'Q4季度项目复盘.pdf',
      path: 'C:\\Users\\Demo\\Desktop\\Q4季度项目复盘.pdf',
      ext: 'pdf',
      size: 1572864,
      modifiedMs: now - 26 * 3_600_000,
      isDir: false,
      previewKind: 'pdf'
    },
    {
      name: '2026产品规划方案.docx',
      path: 'C:\\Users\\Demo\\Desktop\\2026产品规划方案.docx',
      ext: 'docx',
      size: 3420160,
      modifiedMs: now - 3 * 86_400_000,
      isDir: false,
      previewKind: 'other'
    }
  ]

  const mdText = `# 本周开发跟进清单

- [x] 实现零依赖拼音首字母与别名检索（wx / wyy / vscode）
- [x] 接入当前用户桌面真实文件速览（自动过滤 .lnk 快捷方式）
- [ ] 完成全 8 套主题高对比度视觉核验
- [ ] 整理 Q4 复盘材料并归档至项目目录

> 提示：按 Esc 或点击返回可关闭当前预览层。`

  const jsonText = JSON.stringify(
    {
      schemaVersion: 1,
      panel: 'desktop-files',
      filters: {
        skipShortcuts: ['.lnk', '.url'],
        skipSystem: ['desktop.ini', 'thumbs.db'],
        maxItems: 200
      },
      previewLimits: {
        imageDirectBytes: 6291456,
        textPreviewBytes: 16384,
        pdfEmbedBytes: 8388608
      }
    },
    null,
    2
  )

  const previews: Record<string, DesktopFilePreview> = {
    [items[0].path]: {
      name: items[0].name,
      path: items[0].path,
      ext: items[0].ext,
      kind: 'image',
      size: items[0].size,
      modifiedMs: items[0].modifiedMs,
      dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(MOCK_IMAGE_SVG)}`,
      text: null,
      truncated: false,
      totalBytes: items[0].size,
      notice: null
    },
    [items[1].path]: {
      name: items[1].name,
      path: items[1].path,
      ext: items[1].ext,
      kind: 'text',
      size: items[1].size,
      modifiedMs: items[1].modifiedMs,
      dataUrl: null,
      text: mdText,
      truncated: false,
      totalBytes: items[1].size,
      notice: null
    },
    [items[2].path]: {
      name: items[2].name,
      path: items[2].path,
      ext: items[2].ext,
      kind: 'text',
      size: items[2].size,
      modifiedMs: items[2].modifiedMs,
      dataUrl: null,
      text: jsonText,
      truncated: false,
      totalBytes: items[2].size,
      notice: null
    },
    [items[3].path]: {
      name: items[3].name,
      path: items[3].path,
      ext: items[3].ext,
      kind: 'pdf',
      size: items[3].size,
      modifiedMs: items[3].modifiedMs,
      dataUrl: MOCK_PDF_DATA_URL,
      text: null,
      truncated: false,
      totalBytes: items[3].size,
      notice: null
    },
    [items[4].path]: {
      name: items[4].name,
      path: items[4].path,
      ext: items[4].ext,
      kind: 'other',
      size: items[4].size,
      modifiedMs: items[4].modifiedMs,
      dataUrl: null,
      text: null,
      truncated: false,
      totalBytes: items[4].size,
      notice: '此文档格式暂不支持内嵌预览，可在桌面版用系统默认程序一键打开。'
    }
  }
  return { items, previews }
}

const browserMockData = createBrowserMocks()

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
  void openPreview(item)
}

function revokePdfObjectUrl(): void {
  if (activePdfObjectUrl) {
    URL.revokeObjectURL(activePdfObjectUrl)
    activePdfObjectUrl = null
  }
  pdfBlobUrl.value = ''
}

watch(
  () => preview.value,
  next => {
    revokePdfObjectUrl()
    imageFailed.value = false
    imageNatural.value = { width: 0, height: 0 }
    imageZoom.value = 100
    imageFitMode.value = 'fit'
    if (next?.kind === 'pdf' && next.dataUrl) {
      if (next.dataUrl.startsWith('data:')) {
        try {
          activePdfObjectUrl = base64DataUriToBlobUrl(next.dataUrl, 'application/pdf')
          pdfBlobUrl.value = activePdfObjectUrl
        } catch {
          pdfBlobUrl.value = next.dataUrl
        }
      } else {
        pdfBlobUrl.value = next.dataUrl
      }
    }
  }
)

watch(selectedItem, item => {
  emit('previewChange', item !== null)
})

function iconForItem(item: DesktopFileItem): IconName {
  if (item.isDir || item.previewKind === 'dir') return 'folder'
  if (item.previewKind === 'image') return 'image'
  if (item.previewKind === 'pdf') return 'sticky-note'
  if (item.previewKind === 'text') return 'text'
  return 'sticky-note'
}

function badgeForItem(item: DesktopFileItem): string {
  if (item.isDir || item.previewKind === 'dir') return 'DIR'
  if (item.ext) return item.ext.toUpperCase().slice(0, 6)
  return 'FILE'
}

function formatFileSize(bytes: number, isDir: boolean): string {
  if (isDir) return '文件夹'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function formatRelativeTime(ms: number): string {
  if (!ms) return ''
  const now = Date.now()
  const diff = Math.max(0, now - ms)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`

  const target = new Date(ms)
  const today = new Date(now)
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

function formatExactTime(ms: number): string {
  if (!ms) return ''
  return new Date(ms).toLocaleString('zh-CN', { hour12: false })
}

async function loadDesktopFiles(): Promise<void> {
  const seq = ++listReqSeq
  loading.value = true
  loadError.value = ''
  try {
    if (!isDesktop) {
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

async function openPreview(item: DesktopFileItem): Promise<void> {
  const seq = ++previewReqSeq
  selectedItem.value = item
  preview.value = null
  previewError.value = ''
  copied.value = false

  // 文件夹无需调用文件读取命令，直接展示元信息与打开按钮
  if (item.isDir || item.previewKind === 'dir') {
    previewLoading.value = false
    preview.value = {
      name: item.name,
      path: item.path,
      ext: '',
      kind: 'other',
      size: 0,
      modifiedMs: item.modifiedMs,
      dataUrl: null,
      text: null,
      truncated: false,
      totalBytes: 0,
      notice: '文件夹条目，可一键在系统资源管理器中打开或选中定位。'
    }
    return
  }

  previewLoading.value = true
  try {
    if (!isDesktop) {
      const mock = browserMockData.previews[item.path]
      if (seq === previewReqSeq) {
        preview.value = mock ?? {
          name: item.name,
          path: item.path,
          ext: item.ext,
          kind: 'other',
          size: item.size,
          modifiedMs: item.modifiedMs,
          dataUrl: null,
          text: null,
          truncated: false,
          totalBytes: item.size,
          notice: '浏览器预览样稿暂无该文件内容'
        }
      }
      return
    }
    const result = await invokeHost<DesktopFilePreview>('read_desktop_file_preview', { path: item.path })
    if (seq === previewReqSeq) {
      preview.value = result
    }
  } catch (err) {
    if (seq === previewReqSeq) {
      previewError.value = err instanceof Error ? err.message : String(err)
    }
  } finally {
    if (seq === previewReqSeq) {
      previewLoading.value = false
    }
  }
}

function closePreview(): void {
  ++previewReqSeq
  selectedItem.value = null
  preview.value = null
  previewLoading.value = false
  previewError.value = ''
  revokePdfObjectUrl()
}

async function openWithSystem(item: DesktopFileItem): Promise<void> {
  if (!isDesktop) {
    showInlineNotice(`浏览器预览模式：桌面版将调用默认程序打开「${item.name}」`)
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

async function copyPreviewText(): Promise<void> {
  const text = preview.value?.text
  if (!text) return
  try {
    await copyIslandText(text)
    copied.value = true
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 1800)
  } catch {
    showInlineNotice('无法写入系统剪贴板')
  }
}

function stepImageZoom(delta: number): void {
  imageFitMode.value = 'zoom'
  imageZoom.value = Math.min(250, Math.max(50, imageZoom.value + delta))
}

function setImageFit(): void {
  imageFitMode.value = 'fit'
  imageZoom.value = 100
}

function setImageActual(): void {
  imageFitMode.value = 'zoom'
  imageZoom.value = 100
}

function onImageLoad(event: Event): void {
  const img = event.target as HTMLImageElement | null
  if (img) {
    imageNatural.value = { width: img.naturalWidth, height: img.naturalHeight }
  }
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return

  if (event.key === 'Escape') {
    if (selectedItem.value) {
      event.preventDefault()
      event.stopPropagation()
      closePreview()
      return
    }
    if (searchQuery.value) {
      event.preventDefault()
      event.stopPropagation()
      searchQuery.value = ''
      return
    }
    return
  }

  if (selectedItem.value) {
    // 预览层开启时阻止普通单键冒泡触发外层应用搜索
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target?.closest('input, textarea') && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1) {
      event.stopPropagation()
    }
    return
  }

  // 在列表态未聚焦输入框时键入普通字符，直接聚焦文件搜索框并写入首字，避免误触应用栏搜索
  const target = event.target instanceof HTMLElement ? event.target : null
  const inTextField = !!target?.closest('input, textarea, select, [contenteditable="true"]')
  if (!inTextField && !event.ctrlKey && !event.metaKey && !event.altKey && event.key.length === 1 && /\S/.test(event.key)) {
    event.preventDefault()
    event.stopPropagation()
    searchQuery.value += event.key
    const input = searchInputEl.value
    if (input) {
      input.focus()
      void nextTick(() => {
        const end = searchQuery.value.length
        input.setSelectionRange(end, end)
      })
    }
  }
}

/** 预览层开启时在捕获阶段拦截全局 Esc，避免焦点落在 PDF iframe 或面板外缘时直接收起整个灵动岛。 */
function onWindowKeydownCapture(event: KeyboardEvent): void {
  if (!selectedItem.value) return
  if (event.isComposing || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  closePreview()
}

onMounted(() => {
  void loadDesktopFiles()
  window.addEventListener('keydown', onWindowKeydownCapture, true)
  window.addEventListener('pointermove', moveItemDrag)
  window.addEventListener('pointerup', releaseItemDrag)
  window.addEventListener('pointercancel', releaseItemDrag)
})

onBeforeUnmount(() => {
  releaseItemDrag()
  window.removeEventListener('keydown', onWindowKeydownCapture, true)
  window.removeEventListener('pointermove', moveItemDrag)
  window.removeEventListener('pointerup', releaseItemDrag)
  window.removeEventListener('pointercancel', releaseItemDrag)
  clearTimeout(copiedTimer)
  clearTimeout(noticeTimer)
  revokePdfObjectUrl()
})

defineExpose({ refresh: loadDesktopFiles, closePreview })
</script>

<template>
  <div class="desktop-files" @keydown="onKeydown">
    <!-- 内联反馈条（不弹出独立悬浮 Toast） -->
    <div v-if="inlineNotice" class="df-inline-notice" role="status">
      <Icon name="info" :size="12" />
      <span>{{ inlineNotice }}</span>
    </div>

    <!-- 一、面板内轻量预览层 -->
    <section
      v-if="selectedItem"
      class="df-preview"
      :aria-label="`${selectedItem.name} 预览`"
    >
      <header class="df-preview-head">
        <button
          v-gsap-press="actionTapPose"
          type="button"
          class="df-back-btn"
          title="返回桌面文件列表 (Esc)"
          @click="closePreview"
        >
          <Icon name="back" :size="14" />
          <span>返回</span>
        </button>

        <div class="df-preview-title-wrap">
          <strong class="df-preview-name" :title="selectedItem.name">{{ selectedItem.name }}</strong>
          <span class="df-preview-meta">
            <span class="df-ext-pill" :class="`kind-${selectedItem.previewKind}`">{{ badgeForItem(selectedItem) }}</span>
            <span>{{ formatFileSize(selectedItem.size, selectedItem.isDir) }}</span>
            <span v-if="selectedItem.modifiedMs">{{ formatRelativeTime(selectedItem.modifiedMs) }}</span>
          </span>
        </div>

        <div class="df-preview-head-actions">
          <button
            v-gsap-press="actionTapPose"
            type="button"
            class="df-icon-btn"
            title="用系统默认程序打开"
            aria-label="用系统默认程序打开"
            @click="openWithSystem(selectedItem)"
          >
            <Icon name="external" :size="13" />
          </button>
          <button
            v-gsap-press="actionTapPose"
            type="button"
            class="df-icon-btn"
            title="在资源管理器中定位"
            aria-label="在资源管理器中定位"
            @click="revealInExplorer(selectedItem)"
          >
            <Icon name="folder" :size="13" />
          </button>
          <kbd class="df-esc-kbd" aria-label="按 Escape 返回">Esc</kbd>
        </div>
      </header>

      <div v-if="previewLoading" class="df-preview-state" role="status">
        <span>正在读取文件内容…</span>
      </div>

      <div v-else-if="previewError" class="df-preview-state is-error" role="alert">
        <p>{{ previewError }}</p>
        <div class="df-state-actions">
          <button type="button" class="df-btn" @click="openPreview(selectedItem)">重试</button>
          <button type="button" class="df-btn is-primary" @click="closePreview">返回列表</button>
        </div>
      </div>

      <template v-else-if="preview">
        <!-- 1. 图片预览（支持适应窗口与缩放拖动滚动查看） -->
        <div v-if="preview.kind === 'image'" class="df-image-pane">
          <div class="df-subbar">
            <span class="df-subbar-info">
              {{ imageNatural.width ? `${imageNatural.width} × ${imageNatural.height}` : '图片预览' }}
              <template v-if="preview.notice"> · {{ preview.notice }}</template>
            </span>
            <div v-if="preview.dataUrl && !imageFailed" class="df-zoom-tools" role="group" aria-label="图片缩放">
              <button type="button" class="df-chip-btn" :class="{ 'is-active': imageFitMode === 'fit' }" @click="setImageFit">适应</button>
              <button type="button" class="df-chip-btn" :disabled="imageFitMode === 'zoom' && imageZoom <= 50" aria-label="缩小" @click="stepImageZoom(-25)">−</button>
              <button type="button" class="df-chip-btn" :class="{ 'is-active': imageFitMode === 'zoom' && imageZoom === 100 }" @click="setImageActual">
                {{ imageFitMode === 'fit' ? '1:1' : `${imageZoom}%` }}
              </button>
              <button type="button" class="df-chip-btn" :disabled="imageFitMode === 'zoom' && imageZoom >= 250" aria-label="放大" @click="stepImageZoom(25)">+</button>
            </div>
          </div>

          <div v-if="!preview.dataUrl || imageFailed" class="df-preview-state">
            <Icon name="image" :size="26" />
            <p>{{ preview.notice || '图片暂时无法内嵌渲染' }}</p>
            <button type="button" class="df-btn is-primary" @click="openWithSystem(selectedItem)">
              <Icon name="external" :size="13" />
              <span>用默认程序打开</span>
            </button>
          </div>
          <div
            v-else
            class="df-image-canvas scroll-y"
            :class="{ 'is-zoom': imageFitMode === 'zoom' }"
          >
            <div class="df-image-stage">
              <img
                :src="preview.dataUrl"
                :alt="selectedItem.name"
                draggable="false"
                :style="imageFitMode === 'zoom' ? { width: `${imageZoom}%`, maxWidth: 'none', maxHeight: 'none' } : undefined"
                @load="onImageLoad"
                @error="imageFailed = true"
              />
            </div>
          </div>
        </div>

        <!-- 2. 文本 / 代码预览（等宽滚动 + 一键复制） -->
        <div v-else-if="preview.kind === 'text'" class="df-text-pane">
          <div class="df-subbar">
            <span class="df-subbar-info">
              {{ preview.truncated ? `已截取前 16 KiB（共 ${formatFileSize(preview.totalBytes, false)}）` : `全文共 ${formatFileSize(preview.totalBytes, false)}` }}
            </span>
            <div class="df-zoom-tools">
              <button
                type="button"
                class="df-chip-btn"
                :class="{ 'is-active': copied }"
                :disabled="!preview.text"
                @click="copyPreviewText"
              >
                <Icon :name="copied ? 'check' : 'copy'" :size="11" />
                <span>{{ copied ? '已复制' : '复制文本' }}</span>
              </button>
            </div>
          </div>
          <pre class="df-text-scroll scroll-y" tabindex="0">{{ preview.text ?? '' }}</pre>
        </div>

        <!-- 3. PDF 嵌入式预览 -->
        <div v-else-if="preview.kind === 'pdf'" class="df-pdf-pane">
          <div v-if="pdfBlobUrl" class="df-pdf-wrap">
            <iframe
              :key="pdfBlobUrl"
              class="df-pdf-frame"
              :src="pdfBlobUrl"
              :title="`${selectedItem.name} PDF 预览`"
            />
          </div>
          <div v-else class="df-preview-state">
            <Icon name="sticky-note" :size="26" />
            <p>{{ preview.notice || 'PDF 体积较大，建议使用系统默认程序查看' }}</p>
            <button type="button" class="df-btn is-primary" @click="openWithSystem(selectedItem)">
              <Icon name="external" :size="13" />
              <span>用默认程序打开</span>
            </button>
          </div>
        </div>

        <!-- 4. 其他文件 / 文件夹元信息卡 -->
        <div v-else class="df-other-pane">
          <div class="df-other-badge-wrap">
            <span class="df-other-icon">
              <Icon :name="iconForItem(selectedItem)" :size="24" />
            </span>
            <span class="df-ext-pill" :class="`kind-${selectedItem.previewKind}`">{{ badgeForItem(selectedItem) }}</span>
          </div>
          <strong class="df-other-name">{{ selectedItem.name }}</strong>
          <p class="df-other-notice">{{ preview.notice || '暂不支持内嵌渲染此文件格式' }}</p>
          <dl class="df-other-meta">
            <div>
              <dt>类型</dt>
              <dd>{{ selectedItem.isDir ? '桌面文件夹' : `${badgeForItem(selectedItem)} 文件` }}</dd>
            </div>
            <div>
              <dt>大小</dt>
              <dd>{{ formatFileSize(selectedItem.size, selectedItem.isDir) }}</dd>
            </div>
            <div v-if="selectedItem.modifiedMs">
              <dt>修改时间</dt>
              <dd>{{ formatExactTime(selectedItem.modifiedMs) }}</dd>
            </div>
            <div>
              <dt>路径</dt>
              <dd class="df-path-dd">{{ selectedItem.path }}</dd>
            </div>
          </dl>
          <div class="df-other-actions">
            <button
              v-gsap-press="actionTapPose"
              type="button"
              class="df-btn is-primary is-large"
              @click="openWithSystem(selectedItem)"
            >
              <Icon name="external" :size="14" />
              <span>{{ selectedItem.isDir ? '打开文件夹' : '用默认程序打开' }}</span>
            </button>
            <button
              v-gsap-press="actionTapPose"
              type="button"
              class="df-btn is-large"
              @click="revealInExplorer(selectedItem)"
            >
              <Icon name="folder" :size="14" />
              <span>定位目录</span>
            </button>
          </div>
        </div>
      </template>
    </section>

    <!-- 二、桌面文件列表视图 -->
    <template v-else>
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

      <ul v-else class="df-list scroll-y" aria-label="桌面临时文件列表">
        <li
          v-for="item in filteredFiles"
          :key="item.path"
          class="df-item"
          tabindex="0"
          role="button"
          :aria-label="`预览 ${item.name}，按住拖动超过 6 像素可拖出到外部软件`"
          @pointerdown="beginItemDrag($event, item)"
          @dragstart.prevent
          @click="onItemClick(item)"
          @keydown.enter.prevent="itemDragged = false; openPreview(item)"
          @keydown.space.prevent="itemDragged = false; openPreview(item)"
        >
          <span class="df-item-badge" :class="`kind-${item.previewKind}`">
            <Icon :name="iconForItem(item)" :size="14" />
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
              v-gsap-press="actionTapPose"
              type="button"
              class="df-row-btn"
              title="预览"
              aria-label="预览文件"
              @click="openPreview(item)"
            >
              <Icon name="eye" :size="13" />
            </button>
            <button
              v-gsap-press="actionTapPose"
              type="button"
              class="df-row-btn"
              title="用系统默认程序打开"
              aria-label="用系统默认程序打开"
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
    </template>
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

.df-list:hover,
.df-list:focus-within {
  scrollbar-color: var(--line-strong) transparent;
}

.df-list::-webkit-scrollbar,
.df-text-scroll::-webkit-scrollbar,
.df-image-canvas::-webkit-scrollbar {
  width: 6px;
  height: 6px;
}

.df-list::-webkit-scrollbar-thumb,
.df-text-scroll::-webkit-scrollbar-thumb,
.df-image-canvas::-webkit-scrollbar-thumb {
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
.df-back-btn:focus-visible,
.df-icon-btn:focus-visible,
.df-chip-btn:focus-visible,
.df-btn:focus-visible,
.df-refresh-btn:focus-visible,
.df-text-scroll:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}

.df-item-badge {
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: var(--r-chip, 6px);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  background: var(--surface-3);
  border: 1px solid var(--line);
  color: var(--text-2);
}

.df-item-badge.kind-image {
  background: color-mix(in srgb, var(--accent) 13%, var(--surface-2));
  color: var(--accent-ink, var(--accent));
}

.df-item-badge.kind-pdf {
  background: color-mix(in srgb, var(--danger, #ef4444) 12%, var(--surface-2));
  color: var(--danger, #ef4444);
}

.df-item-badge.kind-text {
  background: color-mix(in srgb, var(--success, #10b981) 12%, var(--surface-2));
  color: var(--success, #10b981);
}

.df-item-badge.kind-dir {
  background: color-mix(in srgb, var(--warning, #f59e0b) 14%, var(--surface-2));
  color: var(--warning, #f59e0b);
}

.df-item-ext {
  font-family: var(--font-mono);
  font-size: 8.5px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: 0.02em;
  max-width: 30px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  font-weight: 500;
  line-height: 1.3;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-item-meta {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  line-height: 1.2;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.df-item-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.df-row-btn {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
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
  border-color: var(--line-strong);
  color: var(--text);
}

/* ==================== 面板内轻量预览层 ==================== */
.df-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.df-preview-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--line);
}

.df-back-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 28px;
  padding: 0 8px 0 5px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--tile-rest-bg);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.df-back-btn:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.df-preview-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.df-preview-name {
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-preview-meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  color: var(--text-2);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.df-ext-pill {
  padding: 0 5px;
  height: 15px;
  display: inline-flex;
  align-items: center;
  border-radius: 4px;
  background: var(--surface-3);
  border: 1px solid var(--line);
  color: var(--text-2);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 600;
}

.df-preview-head-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.df-icon-btn {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--tile-rest-bg);
  color: var(--text-2);
  cursor: pointer;
}

.df-icon-btn:hover {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.df-esc-kbd {
  padding: 2px 5px;
  border-radius: 4px;
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-3);
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.1;
}

.df-subbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 26px;
}

.df-subbar-info {
  min-width: 0;
  font-size: 11px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-zoom-tools {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.df-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--tile-rest-bg);
  color: var(--text-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}

.df-chip-btn:hover:not(:disabled) {
  background: var(--hover);
  border-color: var(--line-strong);
  color: var(--text);
}

.df-chip-btn.is-active {
  background: var(--accent-weak);
  border-color: color-mix(in srgb, var(--accent) 45%, var(--line));
  color: var(--accent-ink, var(--accent));
  font-weight: 600;
}

.df-chip-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.df-image-pane,
.df-text-pane,
.df-pdf-pane {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.df-image-canvas {
  height: 224px;
  overflow: auto;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background-color: var(--well-bg);
  background-image: conic-gradient(var(--surface-3) 25%, transparent 0 50%, var(--surface-3) 0 75%, transparent 0);
  background-size: 16px 16px;
}

.df-image-stage {
  min-width: 100%;
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 8px;
}

.df-image-stage img {
  display: block;
  max-width: 100%;
  max-height: 206px;
  object-fit: contain;
  border-radius: 4px;
}

.df-text-scroll {
  margin: 0;
  padding: 10px 12px;
  height: 236px;
  overflow: auto;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--well-bg);
  color: var(--text);
  font: 12px / 1.6 var(--font-mono);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}

.df-pdf-wrap {
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  overflow: hidden;
  background: var(--well-bg);
}

.df-pdf-frame {
  display: block;
  width: 100%;
  height: 264px;
  border: 0;
  background: #ffffff; /* theme-safe: PDF 纸张画布白底 */
}

.df-preview-state {
  min-height: 188px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  text-align: center;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  color: var(--text-2);
  font-size: 12px;
}

.df-preview-state.is-error p {
  color: var(--danger);
}

.df-preview-state p {
  margin: 0;
  line-height: 1.5;
}

.df-state-actions {
  display: flex;
  gap: 8px;
}

.df-other-pane {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 14px 12px;
  border-radius: var(--r-tile, 8px);
  border: 1px solid var(--line);
  background: var(--surface-2);
  text-align: center;
}

.df-other-badge-wrap {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.df-other-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: var(--r-tile, 8px);
  background: var(--surface-3);
  color: var(--accent-ink, var(--accent));
}

.df-other-name {
  max-width: 100%;
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  overflow-wrap: anywhere;
}

.df-other-notice {
  margin: 0;
  font-size: 11.5px;
  color: var(--text-2);
  line-height: 1.45;
}

.df-other-meta {
  width: 100%;
  margin: 2px 0 0;
  padding: 8px 10px;
  border-radius: var(--r-chip, 6px);
  background: var(--well-bg);
  border: 1px solid var(--line);
  text-align: left;
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 11px;
}

.df-other-meta > div {
  display: grid;
  grid-template-columns: 58px minmax(0, 1fr);
  gap: 8px;
}

.df-other-meta dt {
  color: var(--text-3);
}

.df-other-meta dd {
  margin: 0;
  color: var(--text);
  overflow-wrap: anywhere;
}

.df-path-dd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  user-select: text;
}

.df-other-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
}

.df-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 12px;
  border-radius: var(--r-chip, 6px);
  border: 1px solid var(--line);
  background: var(--tile-surface);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease),
    border-color var(--dur-fast) var(--ease);
}

.df-btn:hover {
  background: var(--hover);
  border-color: var(--line-strong);
}

.df-btn.is-primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}

.df-btn.is-primary:hover {
  background: var(--accent-hover, var(--accent));
  border-color: var(--accent-hover, var(--accent));
}

.df-btn.is-large {
  min-height: 34px;
  padding: 0 14px;
}

</style>

<style>
/* ==================== 特色器物主题适配收口（非 scoped 块防 Vue :global 后置截断） ==================== */
.island.variant-pixel .desktop-files .df-item,
.island.variant-pixel .desktop-files .df-refresh-btn,
.island.variant-pixel .desktop-files .df-count,
.island.variant-pixel .desktop-files .df-item-badge,
.island.variant-pixel .desktop-files .df-back-btn,
.island.variant-pixel .desktop-files .df-icon-btn,
.island.variant-pixel .desktop-files .df-chip-btn,
.island.variant-pixel .desktop-files .df-btn,
.island.variant-pixel .desktop-files .df-text-scroll,
.island.variant-pixel .desktop-files .df-image-canvas,
.island.variant-pixel .desktop-files .df-pdf-wrap,
.island.variant-pixel .desktop-files .df-other-pane {
  border-radius: 0;
  border-width: 2px;
  border-color: #0f0d1a;
}

.island.variant-blueprint .desktop-files .df-item,
.island.variant-blueprint .desktop-files .df-refresh-btn,
.island.variant-blueprint .desktop-files .df-count,
.island.variant-blueprint .desktop-files .df-back-btn,
.island.variant-blueprint .desktop-files .df-icon-btn,
.island.variant-blueprint .desktop-files .df-chip-btn,
.island.variant-blueprint .desktop-files .df-text-scroll,
.island.variant-blueprint .desktop-files .df-image-canvas,
.island.variant-blueprint .desktop-files .df-other-pane {
  border-radius: 1px;
  border-style: dashed;
}

.island.variant-mecha .desktop-files .df-item,
.island.variant-mecha .desktop-files .df-refresh-btn,
.island.variant-mecha .desktop-files .df-back-btn,
.island.variant-mecha .desktop-files .df-icon-btn,
.island.variant-mecha .desktop-files .df-chip-btn,
.island.variant-mecha .desktop-files .df-btn {
  border-radius: 2px;
}

:root[data-theme='crystal'] .desktop-files .df-item {
  background: var(--tile-rest-bg);
}

:root[data-theme='crystal'] .desktop-files .df-item:hover {
  background: var(--tile-surface);
}
</style>
