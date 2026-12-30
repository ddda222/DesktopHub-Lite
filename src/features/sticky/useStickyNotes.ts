/**
 * 便利贴跨窗口实时双向同步 React Hook（纯 Tauri 桌面端）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { getCachedStickyStore, setCachedStickyStore } from './stickyCache'
import type { StickyCategory, StickyNotesStore } from './stickyTypes'

export interface StickySavePatchOptions {
  immediate?: boolean
  categoryId?: string
  deletedCategoryId?: string
  activeChanged?: boolean
}

function shallowCloneStore(store: StickyNotesStore): StickyNotesStore {
  return {
    schemaVersion: store.schemaVersion,
    activeCategoryId: store.activeCategoryId,
    categories: store.categories.map((cat) => ({
      ...cat,
      items: [...cat.items],
      archives: [...cat.archives]
    }))
  }
}

function cloneCategory(cat: StickyCategory): StickyCategory {
  return {
    ...cat,
    items: cat.items.map((item) => ({ ...item })),
    archives: cat.archives.map((arch) => ({
      ...arch,
      items: arch.items.map((item) => ({ ...item }))
    }))
  }
}

function cloneStore(store: StickyNotesStore): StickyNotesStore {
  return {
    schemaVersion: store.schemaVersion,
    activeCategoryId: store.activeCategoryId,
    categories: store.categories.map(cloneCategory)
  }
}

function createEmptyDesktopStickyStore(): StickyNotesStore {
  return {
    schemaVersion: 1,
    activeCategoryId: '',
    categories: []
  }
}

export function useStickyNotes() {
  const [store, setStoreState] = useState<StickyNotesStore>(() =>
    getCachedStickyStore() ?? createEmptyDesktopStickyStore()
  )
  const [loading, setLoading] = useState(() => !getCachedStickyStore())
  const [saving, setSaving] = useState(false)
  const [hasDirty, setHasDirty] = useState(false)
  const [syncError, setSyncError] = useState('')

  const storeRef = useRef<StickyNotesStore>(store)
  storeRef.current = store

  const disposedRef = useRef(false)
  const revisionRef = useRef(0)
  const activeDirtyRevRef = useRef(0)
  const dirtyCategoryRevRef = useRef(new Map<string, number>())
  const deletedCategoryRevRef = useRef(new Map<string, number>())
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const inFlightSaveRef = useRef<Promise<boolean> | null>(null)
  const persistNowRef = useRef<() => Promise<boolean>>(async () => true)

  const hasPendingDirty = useCallback((): boolean => {
    return (
      dirtyCategoryRevRef.current.size > 0 ||
      deletedCategoryRevRef.current.size > 0 ||
      activeDirtyRevRef.current > 0
    )
  }, [])

  const refreshDirtyFlag = useCallback((): void => {
    setHasDirty(hasPendingDirty())
  }, [hasPendingDirty])

  const mergeRemoteSnapshot = useCallback(
    (remote: StickyNotesStore): void => {
      if (!hasPendingDirty()) {
        if (JSON.stringify(storeRef.current) === JSON.stringify(remote)) {
          return
        }
        const cloned = cloneStore(remote)
        setCachedStickyStore(cloned)
        storeRef.current = cloned
        setStoreState(cloned)
        return
      }
      const cur = storeRef.current
      const localCats = new Map<string, StickyCategory>(cur.categories.map((cat) => [cat.id, cat]))
      const mergedCategories: StickyCategory[] = []
      for (const remoteCat of remote.categories) {
        if (deletedCategoryRevRef.current.has(remoteCat.id)) continue
        if (dirtyCategoryRevRef.current.has(remoteCat.id)) {
          const localCat = localCats.get(remoteCat.id)
          if (localCat) {
            const kept = cloneCategory(localCat)
            kept.archives = remoteCat.archives.map((arch) => ({
              ...arch,
              items: arch.items.map((item) => ({ ...item }))
            }))
            mergedCategories.push(kept)
            continue
          }
        }
        mergedCategories.push(cloneCategory(remoteCat))
      }
      for (const dirtyId of dirtyCategoryRevRef.current.keys()) {
        if (deletedCategoryRevRef.current.has(dirtyId)) continue
        if (mergedCategories.some((c) => c.id === dirtyId)) continue
        const localNew = localCats.get(dirtyId)
        if (localNew) mergedCategories.push(cloneCategory(localNew))
      }
      const nextActive =
        activeDirtyRevRef.current > 0 && mergedCategories.some((c) => c.id === cur.activeCategoryId)
          ? cur.activeCategoryId
          : mergedCategories.some((c) => c.id === remote.activeCategoryId)
            ? remote.activeCategoryId
            : (mergedCategories[0]?.id ?? '')

      const nextStore: StickyNotesStore = {
        schemaVersion: remote.schemaVersion || 1,
        activeCategoryId: nextActive,
        categories: mergedCategories
      }
      storeRef.current = nextStore
      setCachedStickyStore(nextStore)
      setStoreState(nextStore)
    },
    [hasPendingDirty]
  )

  const executeFlushLoop = useCallback(async (): Promise<boolean> => {
    let attempts = 0
    while (hasPendingDirty() && attempts < 6) {
      attempts += 1
      const sentCatRevs = new Map(dirtyCategoryRevRef.current)
      const sentDelRevs = new Map(deletedCategoryRevRef.current)
      const sentActiveRev = activeDirtyRevRef.current
      const snapshot = cloneStore(storeRef.current)
      if (!disposedRef.current) {
        setSaving(true)
        setSyncError('')
      }
      try {
        const saved = await invokeHost<StickyNotesStore>('save_sticky_notes', {
          notes: snapshot,
          dirtyCategoryIds: Array.from(sentCatRevs.keys()),
          deletedCategoryIds: Array.from(sentDelRevs.keys()),
          updateActiveCategory: sentActiveRev > 0
        })
        for (const [id, rev] of sentCatRevs) {
          if (dirtyCategoryRevRef.current.get(id) === rev) dirtyCategoryRevRef.current.delete(id)
        }
        for (const [id, rev] of sentDelRevs) {
          if (deletedCategoryRevRef.current.get(id) === rev) deletedCategoryRevRef.current.delete(id)
        }
        if (activeDirtyRevRef.current === sentActiveRev) activeDirtyRevRef.current = 0
        refreshDirtyFlag()
        if (!disposedRef.current) mergeRemoteSnapshot(saved)
      } catch (error) {
        if (!disposedRef.current) {
          setSyncError(error instanceof Error ? error.message : String(error))
        }
        refreshDirtyFlag()
        return false
      } finally {
        if (!disposedRef.current) setSaving(false)
      }
    }
    if (hasPendingDirty() && !disposedRef.current) {
      clearTimeout(saveTimerRef.current)
      saveTimerRef.current = setTimeout(() => {
        void persistNowRef.current()
      }, 320)
    }
    return !hasPendingDirty()
  }, [hasPendingDirty, mergeRemoteSnapshot, refreshDirtyFlag])

  const persistNow = useCallback(async (): Promise<boolean> => {
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = undefined
    if (inFlightSaveRef.current) {
      const prevOk = await inFlightSaveRef.current
      if (!hasPendingDirty()) return prevOk
    }
    if (!hasPendingDirty()) return true
    const job = executeFlushLoop()
    inFlightSaveRef.current = job
    try {
      return await job
    } finally {
      if (inFlightSaveRef.current === job) inFlightSaveRef.current = null
    }
  }, [executeFlushLoop, hasPendingDirty])
  persistNowRef.current = persistNow

  const scheduleSave = useCallback(
    (options?: boolean | StickySavePatchOptions): void => {
      const immediate = typeof options === 'boolean' ? options : Boolean(options?.immediate)
      const patch = typeof options === 'object' && options !== null ? options : undefined
      let markedExplicit = false

      if (patch?.deletedCategoryId) {
        dirtyCategoryRevRef.current.delete(patch.deletedCategoryId)
        deletedCategoryRevRef.current.set(patch.deletedCategoryId, ++revisionRef.current)
        markedExplicit = true
      }
      if (patch?.categoryId) {
        deletedCategoryRevRef.current.delete(patch.categoryId)
        dirtyCategoryRevRef.current.set(patch.categoryId, ++revisionRef.current)
        markedExplicit = true
      }
      if (patch?.activeChanged) {
        activeDirtyRevRef.current = ++revisionRef.current
        markedExplicit = true
      }
      if (!markedExplicit) {
        const rev = ++revisionRef.current
        for (const cat of storeRef.current.categories) {
          dirtyCategoryRevRef.current.set(cat.id, rev)
        }
        activeDirtyRevRef.current = rev
      }

      refreshDirtyFlag()
      clearTimeout(saveTimerRef.current)
      if (immediate) {
        void persistNow()
        return
      }
      saveTimerRef.current = setTimeout(() => {
        void persistNow()
      }, 320)
    },
    [persistNow, refreshDirtyFlag]
  )

  const mutateStore = useCallback(
    (
      updater: (prev: StickyNotesStore) => StickyNotesStore,
      saveOptions?: boolean | StickySavePatchOptions
    ) => {
      const next = updater(shallowCloneStore(storeRef.current))
      storeRef.current = next
      setStoreState(next)
      if (saveOptions !== undefined) scheduleSave(saveOptions)
    },
    [scheduleSave]
  )

  const reload = useCallback(async (silent = false): Promise<void> => {
    if (!silent) setLoading(true)
    setSyncError('')
    try {
      const remote = await invokeHost<StickyNotesStore>('get_sticky_notes')
      if (!disposedRef.current) mergeRemoteSnapshot(remote)
    } catch (error) {
      if (!disposedRef.current) {
        setSyncError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (!disposedRef.current) setLoading(false)
    }
  }, [mergeRemoteSnapshot])

  const archiveCategory = useCallback(
    async (params: {
      categoryId: string
      title?: string
      rangeLabel?: string
      keepUnfinished: boolean
    }): Promise<boolean> => {
      if (hasPendingDirty() || inFlightSaveRef.current) {
        const flushed = await persistNow()
        if (!flushed) {
          setSyncError((prev) => prev || '归档前保存当前内容失败，请重试')
          return false
        }
      }
      setSyncError('')
      try {
        const updated = await invokeHost<StickyNotesStore>('archive_sticky_category', {
          categoryId: params.categoryId,
          title: params.title?.trim() || null,
          rangeLabel: params.rangeLabel?.trim() || null,
          keepUnfinished: params.keepUnfinished
        })
        if (!disposedRef.current) mergeRemoteSnapshot(updated)
        return true
      } catch (error) {
        if (!disposedRef.current) {
          setSyncError(error instanceof Error ? error.message : String(error))
        }
        return false
      }
    },
    [hasPendingDirty, mergeRemoteSnapshot, persistNow]
  )

  const deleteArchive = useCallback(
    async (categoryId: string, archiveId: string): Promise<boolean> => {
      setSyncError('')
      try {
        const updated = await invokeHost<StickyNotesStore>('delete_sticky_archive', {
          categoryId,
          archiveId
        })
        if (!disposedRef.current) mergeRemoteSnapshot(updated)
        return true
      } catch (error) {
        if (!disposedRef.current) {
          setSyncError(error instanceof Error ? error.message : String(error))
        }
        return false
      }
    },
    [mergeRemoteSnapshot]
  )

  const openPinnedWindow = useCallback(
    async (categoryId: string, archiveId?: string | null): Promise<void> => {
      if (hasPendingDirty() || inFlightSaveRef.current) {
        const flushed = await persistNow()
        if (!flushed) return
      }
      try {
        await invokeHost<string>('open_sticky_note_window', {
          categoryId,
          archiveId: archiveId || null
        })
      } catch (error) {
        setSyncError(error instanceof Error ? error.message : String(error))
      }
    },
    [hasPendingDirty, persistNow]
  )

  useEffect(() => {
    disposedRef.current = false
    let stopListen: (() => void) | undefined

    void (async () => {
      const off = await listenHost<StickyNotesStore>('sticky-notes-changed', (next) => {
        if (!disposedRef.current) mergeRemoteSnapshot(next)
      }).catch(() => undefined)
      if (disposedRef.current) {
        off?.()
        return
      }
      stopListen = off
      await reload(Boolean(getCachedStickyStore()))
    })()

    return () => {
      if (hasPendingDirty()) {
        void persistNow()
      }
      disposedRef.current = true
      clearTimeout(saveTimerRef.current)
      stopListen?.()
    }
  }, [hasPendingDirty, mergeRemoteSnapshot, persistNow, reload])

  return {
    store,
    loading,
    saving,
    hasDirty,
    syncError,
    mutateStore,
    scheduleSave,
    persistNow,
    reload,
    archiveCategory,
    deleteArchive,
    openPinnedWindow
  }
}
