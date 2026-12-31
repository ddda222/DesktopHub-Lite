/**
 * 分流面板列表键盘导航：在 useQuietListNav 之上补齐「选中下标 + 列表容器 + 滚动跟随 + 键盘态」。
 * ↑↓ 移动选中，↵ 执行行主动作，空格交给 onPreview（应用行开子域名侧板、规则行开编辑侧板）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import { useQuietListNav } from '@/components/quiet/useQuietListNav'

export interface RoutingListNavOptions {
  count: number
  /** 变化时选中回到第一行（切子视图、筛选词变化） */
  resetKey: string
  onActivate: (index: number) => void
  onPreview?: (index: number) => void
  canActivate?: (index: number) => boolean
  disabled?: boolean
}

export function useRoutingListNav({
  count,
  resetKey,
  onActivate,
  onPreview,
  canActivate,
  disabled = false
}: RoutingListNavOptions) {
  const [rawIndex, setRawIndex] = useState(0)
  const [kbd, setKbd] = useState(false)
  const listRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    setRawIndex(0)
  }, [resetKey])

  const index = count > 0 ? Math.min(Math.max(0, rawIndex), count - 1) : 0

  const nav = useQuietListNav({
    count,
    index,
    setIndex: setRawIndex,
    onActivate: (i) => onActivate(i),
    previewOpen: false,
    setPreviewOpen: (open) => {
      if (open && count > 0) onPreview?.(index)
    },
    listRef,
    canActivate,
    disabled,
    onIndexChangeByKey: (next) => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-quiet-row][data-index="${next}"]`)
      row?.scrollIntoView({ block: 'nearest' })
    }
  })

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (nav.handleKeyDown(event)) setKbd(true)
    },
    [nav]
  )

  const onPointerMove = useCallback(() => {
    setKbd((prev) => (prev ? false : prev))
  }, [])

  return { index, setIndex: setRawIndex, listRef, onKeyDown, onPointerMove, kbd }
}
