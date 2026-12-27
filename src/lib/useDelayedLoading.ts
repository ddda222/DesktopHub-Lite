/**
 * 300ms 等待防闪烁法则 Hook：
 * - 300ms 内完成的快速请求绝不闪出加载圈；
 * - 一旦露出加载态，至少保持 minVisibleMs（默认 500ms）完整转完再柔和收起。
 */
import { useEffect, useRef, useState } from 'react'

export interface DelayedLoadingOptions {
  /** 延迟露出阈值（毫秒，默认 300） */
  delayMs?: number
  /** 一旦露出后的最短驻留时长（毫秒，默认 500） */
  minVisibleMs?: number
}

/** 计算加载态在 active 变为 false 后还需保持显示的毫秒数（纯函数，供单测验证）。 */
export function computeDelayedLoadingHideDelay(
  shownAtMs: number,
  nowMs: number,
  minVisibleMs = 500
): number {
  if (!Number.isFinite(shownAtMs) || shownAtMs <= 0) return 0
  const elapsed = Math.max(0, nowMs - shownAtMs)
  return Math.max(0, Math.round(minVisibleMs - elapsed))
}

export function useDelayedLoading(
  active: boolean,
  options: DelayedLoadingOptions = {}
): boolean {
  const delayMs = options.delayMs ?? 300
  const minVisibleMs = options.minVisibleMs ?? 500
  const [visible, setVisible] = useState(false)
  const shownAtRef = useRef<number>(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }

    if (active) {
      if (visible) return undefined
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        shownAtRef.current = Date.now()
        setVisible(true)
      }, delayMs)
    } else if (visible) {
      const remain = computeDelayedLoadingHideDelay(shownAtRef.current, Date.now(), minVisibleMs)
      if (remain <= 0) {
        shownAtRef.current = 0
        setVisible(false)
      } else {
        timerRef.current = setTimeout(() => {
          timerRef.current = null
          shownAtRef.current = 0
          setVisible(false)
        }, remain)
      }
    }

    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [active, delayMs, minVisibleMs, visible])

  return visible
}

export default useDelayedLoading
