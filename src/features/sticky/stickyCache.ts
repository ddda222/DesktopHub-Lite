/**
 * 便利贴快照内存缓存与闲时预热模块：
 * - 切入「便签」页时 0ms 同步命中最近一次快照，杜绝首帧闪现「读取中…」加载占位；
 * - 独立于 StickyNotesView.tsx，便于灵动岛主入口在不拉起便签页 chunk 的前提下静默预热。
 */
import { invokeHost } from '@/lib/desktop/desktop'
import type { StickyCategory, StickyNotesStore } from './stickyTypes'

let cachedStickyStore: StickyNotesStore | null = null
let inflightStickyStore: Promise<StickyNotesStore | null> | null = null

function cloneStickyCategory(cat: StickyCategory): StickyCategory {
  return {
    ...cat,
    items: cat.items.map((item) => ({ ...item })),
    archives: cat.archives.map((arch) => ({
      ...arch,
      items: arch.items.map((item) => ({ ...item }))
    }))
  }
}

function cloneStickyStore(store: StickyNotesStore): StickyNotesStore {
  return {
    schemaVersion: store.schemaVersion,
    activeCategoryId: store.activeCategoryId,
    categories: store.categories.map(cloneStickyCategory)
  }
}

/** 读取当前内存中的便利贴快照深拷贝（冷启动未加载时返回 null）。 */
export function getCachedStickyStore(): StickyNotesStore | null {
  return cachedStickyStore ? cloneStickyStore(cachedStickyStore) : null
}

/** 写入便利贴快照内存缓存。 */
export function setCachedStickyStore(store: StickyNotesStore): void {
  cachedStickyStore = cloneStickyStore(store)
}

/** 并发去重地静默预热便利贴快照缓存。 */
export function preloadStickyNotes(): Promise<StickyNotesStore | null> {
  if (inflightStickyStore) return inflightStickyStore
  inflightStickyStore = invokeHost<StickyNotesStore>('get_sticky_notes')
    .then((remote) => {
      if (remote) {
        setCachedStickyStore(remote)
        return cloneStickyStore(remote)
      }
      return getCachedStickyStore()
    })
    .catch(() => getCachedStickyStore())
    .finally(() => {
      inflightStickyStore = null
    })
  return inflightStickyStore
}
