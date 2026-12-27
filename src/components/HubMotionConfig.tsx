import { useEffect, type ReactNode } from 'react'
import { MotionConfig } from 'motion/react'
import { gsap } from '@/lib/gsapMotion'
import { useReducedMotion } from '@/store'

export interface HubMotionConfigProps {
  children?: ReactNode
}

/**
 * 全局 GSAP + Motion 动效上下文根包装：
 * - 将软件内「减少动画」状态实时同步给 GSAP DOM 标记与 MotionConfig；
 * - 统一保持页面挂载根接口不变。
 */
export function HubMotionConfig({ children }: HubMotionConfigProps) {
  const reduced = useReducedMotion()

  useEffect(() => {
    // 禁止通过 globalTimeline.timeScale(100) 加速无限循环动画，仅同步 DOM 标记由各组件收敛。
    gsap.globalTimeline.timeScale(1)
    document.documentElement.dataset.reducedMotion = reduced ? '1' : '0'
  }, [reduced])

  return (
    <MotionConfig reducedMotion={reduced ? 'always' : 'user'}>
      {children}
    </MotionConfig>
  )
}

export default HubMotionConfig
