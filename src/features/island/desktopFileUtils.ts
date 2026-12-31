/**
 * 桌面文件 / 文件中转共用辅助：视图模式校验持久化、HTML 文件识别（纯函数），
 * 以及岛内预览侧板用的轻量预览读取 useFilePeek（缩略图 / 文本摘要，带小缓存）。
 */
import { useEffect, useState } from 'react'
import { detectPreviewCategory } from '@/features/files/filePreviewFormat'
import { loadShelfPreview, type ShelfItem } from '@/features/files/shelf'

export type DesktopFilesViewMode = 'list' | 'grid'

export const DESKTOP_FILES_VIEW_STORAGE_KEY = 'dhl.desktopFiles.viewMode'

/** 校验并归一化桌面文件视图模式，非法值安全回退为 list。 */
export function normalizeDesktopFilesViewMode(raw: unknown): DesktopFilesViewMode {
  return raw === 'grid' ? 'grid' : 'list'
}

/** 识别本地 HTML 文件（.html / .htm，大小写不敏感；文件夹永不视为 HTML）。 */
export function isHtmlDesktopFile(item: { name: string; ext?: string; isDir?: boolean }): boolean {
  if (!item || item.isDir) return false
  const ext = typeof item.ext === 'string' ? item.ext.trim().replace(/^\./, '').toLowerCase() : ''
  if (ext === 'html' || ext === 'htm') return true
  const name = typeof item.name === 'string' ? item.name.trim().toLowerCase() : ''
  return name.endsWith('.html') || name.endsWith('.htm')
}

/** 侧板分类名（文件夹 / 图片 / PDF 文档…），桌面文件与文件中转共用。 */
export function fileKindLabel(name: string, isDir: boolean): string {
  if (isDir) return '文件夹'
  const detected = detectPreviewCategory(name, false)
  switch (detected.kind) {
    case 'image':
      return '图片'
    case 'pdf':
      return 'PDF 文档'
    case 'spreadsheet':
      return '数据表格'
    case 'docx':
    case 'legacy-office':
      return '办公文档'
    case 'text':
      return '文档 / 代码'
    case 'audio':
      return '音频'
    case 'video':
      return '视频'
    default:
      return '文件'
  }
}

/** 按面板实际宽度选分栏 / 覆盖式预览（宽度不足 minWidth 时侧板改为覆盖式） */
export function useQuietPreviewMode(
  ref: { current: HTMLElement | null },
  minWidth = 440
): 'split' | 'overlay' {
  const [mode, setMode] = useState<'split' | 'overlay'>('split')
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const apply = () => {
      const next = el.clientWidth >= minWidth ? 'split' : 'overlay'
      setMode((prev) => (prev === next ? prev : next))
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, minWidth])
  return mode
}

/* ---------------- 列表焦点：键盘导航只接收列表内事件，侧板关闭 / 撤销后把焦点交还列表 ---------------- */

/** 键盘事件目标是否在列表容器内（列表本身、行、行内按钮）；侧板、状态行、顶栏按钮不算 */
export function isInsideQuietList(target: EventTarget | null, list: HTMLElement | null): boolean {
  if (!list || !(target instanceof Node)) return false
  return target === list || list.contains(target)
}

/**
 * 下一帧检查焦点：落在 body、或仍停在宿主内即将 inert / 卸载的侧板与状态行按钮上时，交还列表容器。
 * 焦点已被用户移到宿主外的其它控件（如搜索框）时不抢。
 */
export function restoreQuietListFocus(
  list: { current: HTMLElement | null },
  root: { current: HTMLElement | null }
): void {
  const run = () => {
    const el = list.current
    if (!el || !el.isConnected) return
    const active = document.activeElement
    const lost =
      !active || active === document.body || active === document.documentElement || !active.isConnected
    const strandedInRoot =
      active instanceof HTMLElement &&
      Boolean(root.current?.contains(active)) &&
      !el.contains(active) &&
      Boolean(active.closest('.quiet-pv-pane, .shelf-status'))
    if (lost || strandedInRoot) el.focus({ preventScroll: true })
  }
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run)
  else run()
}

/* ---------------- 侧板轻预览 ---------------- */

export interface FilePeek {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** 图片缩略图 data URI */
  thumb: string | null
  /** 文本摘要（前若干行） */
  text: string | null
  size: number | null
}

const IDLE_PEEK: FilePeek = { status: 'idle', thumb: null, text: null, size: null }
const PEEK_TEXT_MAX = 600
const PEEK_CACHE_MAX = 24
const peekCache = new Map<string, FilePeek>()

function peekKey(item: ShelfItem, version: string): string {
  return `${item.source ?? 'shelf'}:${item.id}:${item.path}:${version}`
}

/** 只为图片与文本类文件读取侧板预览；文件夹、失效项与其它类型直接显示图标。 */
export function shouldPeekFile(item: Pick<ShelfItem, 'name' | 'isDir' | 'available'>): boolean {
  if (item.isDir || !item.available) return false
  const kind = detectPreviewCategory(item.name, false).kind
  return kind === 'image' || kind === 'text'
}

/**
 * 侧板轻预览：打开时读一次 loadShelfPreview（桌面 / 中转双源由 item.source 决定），
 * 同一文件同一版本（version，如修改时间 + 大小）命中缓存不再请求；切换文件时不沿用上一文件的结果。
 */
export function useFilePeek(item: ShelfItem | null, enabled: boolean, version = ''): FilePeek {
  const key = item && enabled && shouldPeekFile(item) ? peekKey(item, version) : ''
  const [state, setState] = useState<{ key: string; peek: FilePeek }>({ key: '', peek: IDLE_PEEK })

  useEffect(() => {
    if (!key || !item) return
    if (peekCache.has(key)) return
    let disposed = false
    setState({ key, peek: { ...IDLE_PEEK, status: 'loading' } })
    loadShelfPreview(item)
      .then((data) => {
        const next: FilePeek = {
          status: 'ready',
          thumb: data.kind === 'image' && data.dataUri ? data.dataUri : null,
          text: typeof data.text === 'string' && data.text ? data.text.slice(0, PEEK_TEXT_MAX) : null,
          size: typeof data.size === 'number' ? data.size : null
        }
        if (peekCache.size >= PEEK_CACHE_MAX) {
          const oldest = peekCache.keys().next().value
          if (oldest !== undefined) peekCache.delete(oldest)
        }
        peekCache.set(key, next)
        if (!disposed) setState({ key, peek: next })
      })
      .catch(() => {
        if (!disposed) setState({ key, peek: { ...IDLE_PEEK, status: 'error' } })
      })
    return () => {
      disposed = true
    }
    // item 以 key 为准，避免父级每次渲染新建对象导致重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  if (!key) return IDLE_PEEK
  const cached = peekCache.get(key)
  if (cached) return cached
  return state.key === key ? state.peek : { ...IDLE_PEEK, status: 'loading' }
}
