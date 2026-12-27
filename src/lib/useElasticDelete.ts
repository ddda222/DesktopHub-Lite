/**
 * 单条删除弹性补位 Hook：
 * - 先让被删条目进入 `.dhl-row-deleting` 离场淡出态；
 * - 尚未完全结束（85ms）即拍下兄弟行 Flip 快照并执行删除，让下方条目提前弹性上移补位；
 * - reducedMotion 或批量删除自动降级为无特效直接执行。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { captureFlipSnapshot, Flip } from '@/lib/gsapMotion'

export interface UseElasticDeleteResult {
  deletingIds: ReadonlySet<string>
  isDeleting: (id: string) => boolean
  runElasticDelete: (
    id: string,
    performDelete: () => Promise<unknown> | unknown
  ) => Promise<void>
}

export function useElasticDelete(
  containerRef: RefObject<HTMLElement | null>,
  itemSelector: string,
  reducedMotion: boolean,
  listSignature: string | number
): UseElasticDeleteResult {
  const [deletingIds, setDeletingIds] = useState<Set<string>>(() => new Set())
  const pendingFlipRef = useRef<Flip.FlipState | null>(null)
  const timersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set())

  useEffect(() => {
    const timers = timersRef.current
    return () => {
      for (const t of timers) clearTimeout(t)
      timers.clear()
    }
  }, [])

  useLayoutEffect(() => {
    const snap = pendingFlipRef.current
    if (!snap) return
    pendingFlipRef.current = null
    if (reducedMotion) return
    try {
      Flip.from(snap, {
        duration: 0.24,
        ease: 'back.out(1.15)',
        stagger: 0.012,
        absolute: false,
        simple: true,
        clearProps: 'transform'
      })
    } catch {
      // 节点已卸载时忽略
    }
  }, [listSignature, reducedMotion])

  const isDeleting = useCallback((id: string) => deletingIds.has(id), [deletingIds])

  const runElasticDelete = useCallback(
    async (id: string, performDelete: () => Promise<unknown> | unknown) => {
      if (reducedMotion || !containerRef.current) {
        await performDelete()
        return
      }
      setDeletingIds((prev) => {
        if (prev.has(id)) return prev
        const next = new Set(prev)
        next.add(id)
        return next
      })

      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          timersRef.current.delete(timer)
          resolve()
        }, 85)
        timersRef.current.add(timer)
      })

      pendingFlipRef.current = captureFlipSnapshot(
        containerRef.current,
        itemSelector,
        reducedMotion,
        36
      )

      try {
        await performDelete()
      } catch (err) {
        pendingFlipRef.current = null
        throw err
      } finally {
        setDeletingIds((prev) => {
          if (!prev.has(id)) return prev
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }
    },
    [containerRef, itemSelector, reducedMotion]
  )

  return { deletingIds, isDeleting, runElasticDelete }
}

export default useElasticDelete
