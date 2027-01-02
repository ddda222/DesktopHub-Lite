import { useEffect, useRef, type RefObject } from 'react'
import {
  isInsideMovingIsland,
  scheduleDomReadWrite,
  schedulePostLayoutTask
} from '@/lib/directionalDeepList'

export interface RbGradualBlurProps {
  /** 目标滚动容器 Ref（未传时自动探测父级或前一个可滚动兄弟容器） */
  scrollRef?: RefObject<HTMLElement | null>
  /** 底缘羽化高度（px），默认 24 */
  height?: number
  /** 仅用于语义标记，保持与调用方兼容 */
  className?: string
}

function findScrollContainerFast(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null
  const parent = anchor.parentElement
  if (!parent) return null
  // 优先匹配显式滚动类名，零 getComputedStyle 探测
  const fastMatch = (el: HTMLElement) =>
    el.classList.contains('dhl-overlay-scroll-hide') ||
    el.classList.contains('calm-scroll') ||
    el.classList.contains('scroll-y') ||
    el.classList.contains('overflow-y-auto') ||
    el.classList.contains('overflow-y-scroll')
  const fastSibling = Array.from(parent.children).find(
    (node): node is HTMLElement => node !== anchor && node instanceof HTMLElement && fastMatch(node)
  )
  if (fastSibling) return fastSibling
  if (fastMatch(parent)) return parent
  return null
}

function findScrollContainerSlow(anchor: HTMLElement | null): HTMLElement | null {
  if (!anchor) return null
  const parent = anchor.parentElement
  if (!parent) return null
  const isScrollable = (el: HTMLElement) => {
    const st = getComputedStyle(el)
    return /(auto|scroll|overlay)/.test(st.overflowY)
  }
  const sibling = Array.from(parent.children).find(
    (node): node is HTMLElement => node !== anchor && node instanceof HTMLElement && isScrollable(node)
  )
  return sibling ?? (isScrollable(parent) ? parent : null)
}

/**
 * 零 GPU 税底缘渐进柔雾羽化器（无 backdrop-filter，纯 CSS mask-image 平滑羽化）：
 * - 在深色 / 亚克力 / 流光极光 / 玄焰青烬壁纸主题下均 100% 透明自然融合；
 * - 仅在滚动容器仍有未显内容（剩余距离 > 4px）时渐显，滚到底或内容未满一屏自动归零无遮挡；
 * - 挂载与尺寸变更全部通过自然 Layout 后的批调度读写，彻底消除挂载期强制同步回流。
 */
export function RbGradualBlur({ scrollRef, height = 24, className = '' }: RbGradualBlurProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    let disposed = false
    let cleanupTarget: (() => void) | null = null
    let cancelResolve: (() => void) | null = null

    const bindTarget = (target: HTMLElement) => {
      if (disposed) return
      const resolvedHeight = Math.max(8, Math.round(height))
      const customHeight = resolvedHeight !== 24
      // CSS 默认值已是 24px：默认高度不写继承 CSS 变量，避免使 360 行子树样式全量失效
      if (customHeight) {
        target.style.setProperty('--rb-blur-height', `${resolvedHeight}px`)
      }
      if (target.getAttribute('data-dhl-gradual-blur') !== 'true') {
        target.setAttribute('data-dhl-gradual-blur', 'true')
      }
      if (!target.hasAttribute('data-rb-fade-bottom')) {
        target.setAttribute('data-rb-fade-bottom', '0')
      }

      let settleTimer: ReturnType<typeof setTimeout> | undefined
      let cancelPending: (() => void) | null = null
      let lastFadeAttr = target.getAttribute('data-rb-fade-bottom') ?? '0'
      let cachedScrollHeight = 0
      let cachedClientHeight = 0
      let sizeDirty = true

      const applyFade = (nextAttr: string | null) => {
        if (nextAttr === null || nextAttr === lastFadeAttr) return
        lastFadeAttr = nextAttr
        target.setAttribute('data-rb-fade-bottom', nextAttr)
      }

      const readFadeState = (useCacheOnly: boolean): string | null => {
        // 灵动岛展开/收起弹簧飞行期跳过 mask-image 状态切换，避免 WebView2 重建离屏层导致黑底闪烁穿帮
        if (isInsideMovingIsland(target)) {
          if (!settleTimer) {
            settleTimer = setTimeout(() => {
              settleTimer = undefined
              schedulePostLayout()
            }, 220)
          }
          return null
        }
        if (!useCacheOnly || sizeDirty || cachedClientHeight <= 0 || cachedScrollHeight <= 0) {
          cachedScrollHeight = target.scrollHeight
          cachedClientHeight = target.clientHeight
          sizeDirty = false
        }
        const remaining = cachedScrollHeight - cachedClientHeight - target.scrollTop
        const shouldFade = cachedScrollHeight > cachedClientHeight + 4 && remaining > 4
        return shouldFade ? '1' : '0'
      }

      // 尺寸变更与首次挂载：严格排到 Blink 自然 Layout 之后、Paint 之前，零强制同步回流
      const schedulePostLayout = () => {
        sizeDirty = true
        if (cancelPending) return
        cancelPending = schedulePostLayoutTask(
          target,
          () => {
            cancelPending = null
            return readFadeState(false)
          },
          applyFade
        )
      }

      // 滚动期：接入同帧读写批调度，并复用已缓存的 scrollHeight/clientHeight
      const scheduleScrollUpdate = () => {
        if (cancelPending) return
        cancelPending = scheduleDomReadWrite(
          () => {
            cancelPending = null
            return readFadeState(true)
          },
          applyFade
        )
      }

      schedulePostLayout()
      target.addEventListener('scroll', scheduleScrollUpdate, { passive: true })
      window.addEventListener('resize', schedulePostLayout)
      const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(schedulePostLayout) : null
      if (ro) {
        ro.observe(target)
        if (target.firstElementChild) ro.observe(target.firstElementChild)
      }
      cleanupTarget = () => {
        cancelPending?.()
        cancelPending = null
        if (settleTimer) clearTimeout(settleTimer)
        target.removeEventListener('scroll', scheduleScrollUpdate)
        window.removeEventListener('resize', schedulePostLayout)
        ro?.disconnect()
        target.removeAttribute('data-dhl-gradual-blur')
        target.removeAttribute('data-rb-fade-bottom')
        if (customHeight) {
          target.style.removeProperty('--rb-blur-height')
        }
      }
    }

    const immediateTarget = scrollRef?.current ?? findScrollContainerFast(anchorRef.current)
    if (immediateTarget) {
      bindTarget(immediateTarget)
    } else if (anchorRef.current?.parentElement) {
      // 未传 scrollRef 且无显式滚动类时，将 getComputedStyle 探测延迟到自然 Layout 后执行，杜绝挂载期回流
      cancelResolve = schedulePostLayoutTask(
        anchorRef.current.parentElement,
        () => findScrollContainerSlow(anchorRef.current),
        (resolved) => {
          cancelResolve = null
          if (resolved) bindTarget(resolved)
        }
      )
    }

    return () => {
      disposed = true
      cancelResolve?.()
      cancelResolve = null
      cleanupTarget?.()
      cleanupTarget = null
    }
  }, [scrollRef, height])

  return (
    <span
      ref={anchorRef}
      data-dhl-part="gradual-blur"
      className={`rb-gradual-blur-anchor ${className}`.trim()}
      hidden
      aria-hidden="true"
    />
  )
}

export default RbGradualBlur
