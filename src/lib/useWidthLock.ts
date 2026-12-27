/**
 * 状态按钮宽度锁定 Hook：
 * - 进入加载/切换态瞬间锁定元素当前渲染宽度，杜绝文案变长/变短挤动相邻按钮；
 * - 解除锁定后释放固定宽度，交回自然排版。
 */
import { useLayoutEffect, useRef, useState } from 'react'

export function useWidthLock<T extends HTMLElement = HTMLButtonElement>(locked: boolean) {
  const ref = useRef<T | null>(null)
  const [lockedWidth, setLockedWidth] = useState<number | null>(null)
  const prevLockedRef = useRef(false)

  useLayoutEffect(() => {
    const el = ref.current
    if (locked && !prevLockedRef.current && el) {
      const w = Math.ceil(el.getBoundingClientRect().width)
      if (w > 0) setLockedWidth(w)
    } else if (!locked && prevLockedRef.current) {
      setLockedWidth(null)
    }
    prevLockedRef.current = locked
  }, [locked])

  return {
    ref,
    style: lockedWidth !== null ? { minWidth: `${lockedWidth}px` } : undefined,
    lockedWidth
  }
}

export default useWidthLock
