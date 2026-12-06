/**
 * 便利贴跨窗口实时双向同步 Composable：
 * - 桌面端通过 Rust `sticky-notes.json` 持久化，按类别粒度增量合并并监听 `sticky-notes-changed` 全窗秒级同步；
 * - 仅在后端确认落盘成功且期间无新输入时才清除对应脏标记，失败保留脏态并呈现内联错误；
 * - 网页预览模式自动回退到 localStorage 持久化，桌面端冷启动保持空态不闪现演示条目。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { createDefaultBrowserStickyStore } from './stickyCycle'
import type { StickyCategory, StickyNotesStore } from './stickyTypes'

const BROWSER_STORAGE_KEY = 'desktophub-lite-sticky-notes-v1'

export interface StickySavePatchOptions {
  immediate?: boolean
  categoryId?: string
  deletedCategoryId?: string
  activeChanged?: boolean
}

function cloneStore(store: StickyNotesStore): StickyNotesStore {
  return JSON.parse(JSON.stringify(store)) as StickyNotesStore
}

function cloneCategory(cat: StickyCategory): StickyCategory {
  return JSON.parse(JSON.stringify(cat)) as StickyCategory
}

function createEmptyDesktopStickyStore(): StickyNotesStore {
  return {
    schemaVersion: 1,
    activeCategoryId: '',
    categories: []
  }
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
  // 桌面端冷启动先保持空态，避免加载真实数据前闪现浏览器演示条目
  const store = ref<StickyNotesStore>(
    isDesktop ? createEmptyDesktopStickyStore() : createDefaultBrowserStickyStore()
  )
  const loading = ref(true)
  const saving = ref(false)
  const hasDirty = ref(false)
  const syncError = ref('')

  let disposed = false
  let revision = 0
  let activeDirtyRev = 0
  const dirtyCategoryRev = new Map<string, number>()
  const deletedCategoryRev = new Map<string, number>()
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  let stopListen: (() => void) | undefined
  let inFlightSave: Promise<boolean> | null = null

  function hasPendingDirty(): boolean {
    return dirtyCategoryRev.size > 0 || deletedCategoryRev.size > 0 || activeDirtyRev > 0
  }

  function refreshDirtyFlag(): void {
    hasDirty.value = hasPendingDirty()
  }

  /** 将远端最新快照合并到当前内存态，同时保留本窗口尚未落盘的脏类别编辑，避免跨窗互相覆盖。 */
  function mergeRemoteSnapshot(remote: StickyNotesStore): void {
    if (!hasPendingDirty()) {
      store.value = cloneStore(remote)
      return
    }
    const localCats = new Map<string, StickyCategory>(
      store.value.categories.map(cat => [cat.id, cat])
    )
    const mergedCategories: StickyCategory[] = []
    for (const remoteCat of remote.categories) {
      if (deletedCategoryRev.has(remoteCat.id)) continue
      if (dirtyCategoryRev.has(remoteCat.id)) {
        const localCat = localCats.get(remoteCat.id)
        if (localCat) {
          const kept = cloneCategory(localCat)
          // 保留远端最新归档列表，避免并发归档在本地未刷新时丢失
          kept.archives = JSON.parse(JSON.stringify(remoteCat.archives))
          mergedCategories.push(kept)
          continue
        }
      }
      mergedCategories.push(cloneCategory(remoteCat))
    }
    for (const dirtyId of dirtyCategoryRev.keys()) {
      if (deletedCategoryRev.has(dirtyId)) continue
      if (mergedCategories.some(c => c.id === dirtyId)) continue
      const localNew = localCats.get(dirtyId)
      if (localNew) {
        mergedCategories.push(cloneCategory(localNew))
      }
    }

    const nextActive =
      activeDirtyRev > 0 && mergedCategories.some(c => c.id === store.value.activeCategoryId)
        ? store.value.activeCategoryId
        : mergedCategories.some(c => c.id === remote.activeCategoryId)
          ? remote.activeCategoryId
          : (mergedCategories[0]?.id ?? '')

    store.value = {
      schemaVersion: remote.schemaVersion || 1,
      activeCategoryId: nextActive,
      categories: mergedCategories
    }
  }

  async function executeFlushLoop(): Promise<boolean> {
    let attempts = 0
    while (hasPendingDirty() && attempts < 6) {
      attempts += 1
      const sentCatRevs = new Map(dirtyCategoryRev)
      const sentDelRevs = new Map(deletedCategoryRev)
      const sentActiveRev = activeDirtyRev
      const snapshot = cloneStore(store.value)
      if (!disposed) {
        saving.value = true
        syncError.value = ''
      }
      try {
        if (!isDesktop) {
          localStorage.setItem(BROWSER_STORAGE_KEY, JSON.stringify(snapshot))
          for (const [id, rev] of sentCatRevs) {
            if (dirtyCategoryRev.get(id) === rev) dirtyCategoryRev.delete(id)
          }
          for (const [id, rev] of sentDelRevs) {
            if (deletedCategoryRev.get(id) === rev) deletedCategoryRev.delete(id)
          }
          if (activeDirtyRev === sentActiveRev) activeDirtyRev = 0
          refreshDirtyFlag()
          continue
        }

        const saved = await invokeHost<StickyNotesStore>('save_sticky_notes', {
          notes: snapshot,
          dirtyCategoryIds: Array.from(sentCatRevs.keys()),
          deletedCategoryIds: Array.from(sentDelRevs.keys()),
          updateActiveCategory: sentActiveRev > 0
        })

        // 仅在后端确认落盘成功且期间该项未被继续编辑时，才清除对应脏标记
        for (const [id, rev] of sentCatRevs) {
          if (dirtyCategoryRev.get(id) === rev) dirtyCategoryRev.delete(id)
        }
        for (const [id, rev] of sentDelRevs) {
          if (deletedCategoryRev.get(id) === rev) deletedCategoryRev.delete(id)
        }
        if (activeDirtyRev === sentActiveRev) activeDirtyRev = 0
        refreshDirtyFlag()

        if (!disposed) {
          mergeRemoteSnapshot(saved)
        }
      } catch (error) {
        // 写盘失败时保留全部脏标记，不丢失用户刚输入的文字，供重试或关窗拦截感知
        if (!disposed) {
          syncError.value = error instanceof Error ? error.message : String(error)
        }
        refreshDirtyFlag()
        return false
      } finally {
        if (!disposed) {
          saving.value = false
        }
      }
    }
    return !hasPendingDirty()
  }

  async function persistNow(): Promise<boolean> {
    clearTimeout(saveTimer)
    saveTimer = undefined
    if (inFlightSave) {
      const prevOk = await inFlightSave
      if (!hasPendingDirty()) return prevOk
    }
    if (!hasPendingDirty()) return true
    const job = executeFlushLoop()
    inFlightSave = job
    try {
      return await job
    } finally {
      if (inFlightSave === job) {
        inFlightSave = null
      }
    }
  }

  function scheduleSave(options?: boolean | StickySavePatchOptions): void {
    const immediate = typeof options === 'boolean' ? options : Boolean(options?.immediate)
    const patch = typeof options === 'object' && options !== null ? options : undefined
    let markedExplicit = false

    if (patch?.deletedCategoryId) {
      dirtyCategoryRev.delete(patch.deletedCategoryId)
      deletedCategoryRev.set(patch.deletedCategoryId, ++revision)
      markedExplicit = true
    }
    if (patch?.categoryId) {
      deletedCategoryRev.delete(patch.categoryId)
      dirtyCategoryRev.set(patch.categoryId, ++revision)
      markedExplicit = true
    }
    if (patch?.activeChanged) {
      activeDirtyRev = ++revision
      markedExplicit = true
    }
    // 兼容未指定精确类别的调用：兜底标记当前全部类别与激活项
    if (!markedExplicit) {
      const rev = ++revision
      for (const cat of store.value.categories) {
        dirtyCategoryRev.set(cat.id, rev)
      }
      activeDirtyRev = rev
    }

    refreshDirtyFlag()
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
        mergeRemoteSnapshot(readBrowserStore())
        return
      }
      const remote = await invokeHost<StickyNotesStore>('get_sticky_notes')
      if (!disposed) {
        // 若存在本地未落盘脏改动，采用增量合并而非整库粗暴覆盖
        mergeRemoteSnapshot(remote)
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
    // 归档前必须确保当前未提交的防抖编辑已成功落盘，防止漏掉最后敲完的条目
    if (hasPendingDirty() || inFlightSave) {
      const flushed = await persistNow()
      if (!flushed) {
        if (!syncError.value) {
          syncError.value = '归档前保存当前内容失败，请重试'
        }
        return false
      }
    }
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
      if (!disposed) mergeRemoteSnapshot(updated)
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
      if (!disposed) mergeRemoteSnapshot(updated)
    } catch (error) {
      if (!disposed) {
        syncError.value = error instanceof Error ? error.message : String(error)
      }
    }
  }

  async function openPinnedWindow(categoryId: string, archiveId?: string | null): Promise<void> {
    if (hasPendingDirty() || inFlightSave) {
      const flushed = await persistNow()
      if (!flushed) return
    }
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
        if (!disposed) {
          mergeRemoteSnapshot(next)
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
    if (hasPendingDirty()) {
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
    hasDirty,
    syncError,
    scheduleSave,
    persistNow,
    reload,
    archiveCategory,
    deleteArchive,
    openPinnedWindow
  }
}
