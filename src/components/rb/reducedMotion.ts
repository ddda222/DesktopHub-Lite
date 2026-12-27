import { useEffect, useState } from 'react'
import { useReducedMotion } from '@/store'

/**
 * 同步读取当前是否处于减弱动效状态（同时尊重应用内设置与系统 prefers-reduced-motion）。
 */
export function isRbReducedMotionNow(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (document.documentElement.dataset.reducedMotion === '1') return true
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

/**
 * 响应式读取当前是否处于减弱动效状态（结合全局 store 与系统媒体查询）。
 */
export function useRbReducedMotion(): boolean {
  const storeReduced = useReducedMotion()
  const [mediaReduced, setMediaReduced] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
  })

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const onChange = (event: MediaQueryListEvent) => setMediaReduced(event.matches)
    setMediaReduced(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  return storeReduced || mediaReduced
}
