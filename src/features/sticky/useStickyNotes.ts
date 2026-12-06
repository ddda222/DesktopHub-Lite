/**
 * 便利贴跨窗口实时双向同步 Composable：
 * - 桌面端通过 Rust `sticky-notes.json` 持久化，监听 `sticky-notes-changed` 事件实现灵动岛与全部独立便利贴窗秒级同步；
 * - 编辑输入自动 320ms 防抖保存，不弹保存确认框，组件卸载前立即刷盘；
 * - 网页预览模式自动回退到 localStorage 持久化，方便无桌面环境体验。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { createDefaultBrowserStickyStore } from './stickyCycle'
import type { StickyNotesStore } from './stickyTypes'

const BROWSER_STORAGE_KEY = 'desktophub-lite-sticky-notes-v1'

function cloneStore(store: StickyNotesStore): StickyNotesStore {
  return JSON.parse(JSON.stringify(store)) as StickyNotesStore
}

function readBrowserStore(): StickyNotesStore {
  try {
    const raw = localStorage.getItem(BROWSER_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as StickyNotesStore
      if (parsed && Array.isArray(parsed.categories) && parsed.categories.length > 0) {
        return parsed
      }
    }
  } catch {
    // 忽略损坏缓存，回退默认种子
  }
  return createDefaultBrowserStickyStore()
}

export function useStickyNotes() {
  const store = ref<StickyNotesStore>(createDefaultBrowserStickyStore())
  const loading = ref(true)
  const saving = ref(false)
  const syncError = ref('')

  let disposed = false
  let dirty = false
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stopListen: (() => void) | undefined
  let saveSeq = 0

  async function persistNow(): Promise<void> {
    clearTimeout(saveTimer)
    saveTimer = undefined
    if (!dirty) return
    dirty = false
    const snapshot = cloneStore(store.value)
    const seq = ++saveSeq
    saving.value = true
    syncError.value = ''
    try {
      if (!isDesktop) {
        localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(snapshot))
        return
      }
      const saved = await invokeHost<StickyNotesStore>('save_sticky_notes', { notes: snapshot })
      if (!disposed && seq === saveSeq && !dirty) {
        store.value = saved
      }
    } catch (error) {
      if (!disposed) {
        syncError.value = error instanceof Error ? error.message : String(error)
      }
    } finally {
      if (!disposed && seq === saveSeq) {
        saving.value = false
      }
    }
  }

  function scheduleSave(immediate = false): void {
    dirty = true
    clearTimeout(saveTimer)
    if (immediate) {
      void persistNow()
      return
    }
    saveTimer = setTimeout(() => {
      void persistNow()
    }, 320)
  }

  async function reload(): Promise<void> {
    loading.value = true
    syncError.value = ''
    try {
      if (!isDesktop) {
        store.value = readBrowserStore()
        return
      }
      const remote = await invokeHost<StickyNotesStore>('get_sticky_notes')
      if (!disposed) {
        store.value = remote
      }
    } catch (error) {
      if (!disposed) {
        syncError.value = error instanceof Error ? error.message : String(error)
      }
    } finally {
      if (!disposed) loading.value = false
    }
  }

  async function archiveCategory(params: {
    categoryId: string
    title?: string
    rangeLabel?: string
    keepUnfinished: boolean
  }): Promise<boolean> {
    // 归档前先落盘未提交的防抖编辑，防止漏掉刚敲完的最后一句
    if (dirty) await persistNow()
    syncError.value = ''
    try {
      if (!isDesktop) {
        const cat = store.value.categories.find(c => c.id === params.categoryId)
        if (!cat) return false
        const nonEmpty = cat.items.filter(i => i.text.trim().length > 0)
        if (!nonEmpty.length) {
          syncError.value = '当前期暂无可归档的记录内容'
          return false
        }
        const now = Date.now()
        cat.archives.unshift({
          id: `arc-${now}`,
          title: params.title?.trim() || `${cat.name} · ${params.rangeLabel || '本期记录'}`,
          rangeLabel: params.rangeLabel || '本期记录',
          archivedAt: now,
          items: cloneStore(store.value).categories.find(c => c.id === params.categoryId)!.items.filter(i => i.text.trim())
        })
        cat.items = params.keepUnfinished ? cat.items.filter(i => !i.done && i.text.trim()) : []
        cat.periodStartedAt = now
        localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(store.value))
        return true
      }
      const updated = await invokeHost<StickyNotesStore>('archive_sticky_category', {
        categoryId: params.categoryId,
        title: params.title?.trim() || null,
        rangeLabel: params.rangeLabel?.trim() || null,
        keepUnfinished: params.keepUnfinished
      })
      if (!disposed) store.value = updated
      return true
    } catch (error) {
      if (!disposed) {
        syncError.value = error instanceof Error ? error.message : String(error)
      }
      return false
    }
  }

  async function deleteArchive(categoryId: string, archiveId: string): Promise<void> {
    syncError.value = ''
    try {
      if (!isDesktop) {
        const cat = store.value.categories.find(c => c.id === categoryId)
        if (cat) {
          cat.archives = cat.archives.filter(a => a.id !== archiveId)
          localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(store.value))
        }
        return
      }
      const updated = await invokeHost<StickyNotesStore>('delete_sticky_archive', {
        categoryId,
        archiveId
      })
      if (!disposed) store.value = updated
    } catch (error) {
      if (!disposed) {
        syncError.value = error instanceof Error ? error.message : String(error)
      }
    }
  }

  async function openPinnedWindow(categoryId: string, archiveId?: string | null): Promise<void> {
    if (dirty) await persistNow()
    if (!isDesktop) return
    try {
      await invokeHost<string>('open_sticky_note_window', {
        categoryId,
        archiveId: archiveId || null
      })
    } catch (error) {
      syncError.value = error instanceof Error ? error.message : String(error)
    }
  }

  onMounted(async () => {
    if (isDesktop) {
      const off = await listenHost<StickyNotesStore>('sticky-notes-changed', next => {
        // 若当前窗口存在本地未落盘编辑，等待本次防抖落盘结束后再收敛，避免覆盖正在输入中的字符
        if (!disposed && !dirty) {
          store.value = next
        }
      }).catch(() => undefined)
      if (disposed) {
        off?.()
        return
      }
      stopListen = off
    }
    await reload()
  })

  onBeforeUnmount(() => {
    if (dirty) {
      void persistNow()
    }
    disposed = true
    clearTimeout(saveTimer)
    stopListen?.()
  })

  return {
    store,
    loading,
    saving,
    syncError,
    scheduleSave,
    persistNow,
    reload,
    archiveCategory,
    deleteArchive,
    openPinnedWindow
  }
}
