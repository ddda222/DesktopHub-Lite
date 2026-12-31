import { useEffect, useRef, type RefObject } from 'react'

export interface RbGradualBlurProps {
  /** 目标滚动容器 Ref（未传时自动探测父级或前一个可滚动兄弟容器） */
  scrollRef?: RefObject<HTMLElement | null>
  /** 底缘羽化高度（px），默认 24 */
  height?: number
  /** 仅用于语义标记，保持与调用方兼容 */
  className?: string
}

function findScrollContainer(anchor: HTMLElement | null): HTMLElement | null {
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
 * - 仅在滚动容器仍有未显内容（剩余距离 > 4px）时渐显，滚到底或内容未满一屏自动归零无遮挡。
 */
export function RbGradualBlur({ scrollRef, height = 24, className = '' }: RbGradualBlurProps) {
  const anchorRef = useRef<HTMLSpanElement | null>(null)

  useEffect(() => {
    const target = scrollRef?.current ?? findScrollContainer(anchorRef.current)
    if (!target) return undefined

    target.style.setProperty('--rb-blur-height', `${Math.max(8, Math.round(height))}px`)
    target.setAttribute('data-dhl-gradual-blur', 'true')
    if (!target.hasAttribute('data-rb-fade-bottom')) {
      target.setAttribute('data-rb-fade-bottom', '0')
    }

    let settleTimer: ReturnType<typeof setTimeout> | undefined
    let rafId: number | null = null
    let lastFadeAttr = target.getAttribute('data-rb-fade-bottom') ?? '0'
    const update = () => {
      // 灵动岛展开/收起弹簧飞行期跳过 mask-image 状态切换，避免 WebView2 重建离屏层导致黑底闪烁穿帮
      if (target.closest('.island-hit-area.moving, .island.is-collapsing')) {
        if (settleTimer) clearTimeout(settleTimer)
        settleTimer = setTimeout(() => {
          settleTimer = undefined
          update()
        }, 220)
        return
      }
      const remaining = target.scrollHeight - target.clientHeight - target.scrollTop
      const shouldFade = target.scrollHeight > target.clientHeight + 4 && remaining > 4
      const nextAttr = shouldFade ? '1' : '0'
      if (nextAttr !== lastFadeAttr) {
        lastFadeAttr = nextAttr
        target.setAttribute('data-rb-fade-bottom', nextAttr)
      }
    }

    // 合并滚动/尺寸变更回调到下一帧，避免 scroll 事件内同步读布局属性触发样式重算
    const scheduleUpdate = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        update()
      })
    }

    update()
    target.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleUpdate) : null
    if (ro) {
      ro.observe(target)
      if (target.firstElementChild) ro.observe(target.firstElementChild)
    }
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (settleTimer) clearTimeout(settleTimer)
      target.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      ro?.disconnect()
      target.removeAttribute('data-dhl-gradual-blur')
      target.removeAttribute('data-rb-fade-bottom')
      target.style.removeProperty('--rb-blur-height')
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
