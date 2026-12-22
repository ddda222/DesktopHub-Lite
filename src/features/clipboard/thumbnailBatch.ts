/**
 * 剪贴板图片缩略图并发加载与合批写入纯逻辑（与 store/Tauri 解耦，可独立单测）。
 */
export const CLIP_THUMB_CONCURRENCY = 4

export interface ClipThumbCandidate {
  id: string
  kind: string
  imageUrl?: string
  imageMissing?: boolean
}

export interface ClipThumbPatch {
  imageUrl?: string
  imageMissing: boolean
}

export interface RunClipThumbnailBatchOptions<T extends ClipThumbCandidate> {
  items: readonly T[]
  loadingIds: Set<string>
  readThumbnail: (id: string) => Promise<string>
  applyPatches: (patches: ReadonlyMap<string, ClipThumbPatch>) => void
  concurrency?: number
}

/**
 * 以固定并发上限（默认 4）并行拉取缩略图，并按批合并提交状态更新，
 * 显著降低首屏多图剪贴板触发的 Zustand/React 重渲染次数。
 */
export async function runClipThumbnailBatch<T extends ClipThumbCandidate>({
  items,
  loadingIds,
  readThumbnail,
  applyPatches,
  concurrency = CLIP_THUMB_CONCURRENCY,
}: RunClipThumbnailBatchOptions<T>): Promise<void> {
  const queue: T[] = []
  for (const clip of items) {
    if (clip.kind !== 'image' || clip.imageUrl || clip.imageMissing || loadingIds.has(clip.id)) {
      continue
    }
    loadingIds.add(clip.id)
    queue.push(clip)
  }
  if (queue.length === 0) return

  const limit = Math.max(1, Math.min(Math.floor(concurrency) || CLIP_THUMB_CONCURRENCY, queue.length))
  const pendingPatches = new Map<string, ClipThumbPatch>()
  let cursor = 0

  const flush = () => {
    if (pendingPatches.size === 0) return
    const batch = new Map(pendingPatches)
    pendingPatches.clear()
    try {
      applyPatches(batch)
    } finally {
      for (const id of batch.keys()) {
        loadingIds.delete(id)
      }
    }
  }

  const worker = async () => {
    while (cursor < queue.length) {
      const clip = queue[cursor++]
      try {
        const url = await readThumbnail(clip.id)
        pendingPatches.set(clip.id, { imageUrl: url, imageMissing: false })
      } catch {
        pendingPatches.set(clip.id, { imageMissing: true })
      }
      if (pendingPatches.size >= limit) {
        flush()
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: limit }, () => worker()))
    flush()
  } finally {
    for (const clip of queue) {
      loadingIds.delete(clip.id)
    }
  }
}
