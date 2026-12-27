import { forwardRef, useRef, type PointerEvent } from 'react'
import { UiButton, type UiButtonProps } from '@/components/UiButton'
import { isRbReducedMotionNow } from './reducedMotion'

export type RbSpecularButtonProps = UiButtonProps

/**
 * 精工镜面微光主按钮（纯 React + CSS，零 WebGL，零全局 window 监听）：
 * - 仅在按钮自身 pointermove 期间更新无子叶节点 .rb-specular-sheen 的光标坐标；
 * - 离开立即归零隐去，100% 沿用 .dhl-btn-* 与自定义主题 v3 --btn-primary-* Token。
 */
export const RbSpecularButton = forwardRef<HTMLButtonElement, RbSpecularButtonProps>(
  function RbSpecularButton(
    {
      variant = 'primary',
      className = '',
      children,
      disabled,
      onPointerMove,
      onPointerLeave,
      ...rest
    },
    ref
  ) {
    const sheenRef = useRef<HTMLSpanElement | null>(null)

    const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
      onPointerMove?.(e)
      if (disabled || isRbReducedMotionNow()) return
      const sheen = sheenRef.current
      if (!sheen) return
      const rect = e.currentTarget.getBoundingClientRect()
      sheen.style.setProperty('--rb-sx', `${(e.clientX - rect.left).toFixed(1)}px`)
      sheen.style.setProperty('--rb-sy', `${(e.clientY - rect.top).toFixed(1)}px`)
      e.currentTarget.dataset.hot = '1'
    }

    const handlePointerLeave = (e: PointerEvent<HTMLButtonElement>) => {
      onPointerLeave?.(e)
      delete e.currentTarget.dataset.hot
    }

    return (
      <UiButton
        ref={ref}
        variant={variant}
        disabled={disabled}
        className={`rb-specular-btn ${className}`.trim()}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
        {...rest}
      >
        <span ref={sheenRef} className="rb-specular-sheen" aria-hidden="true" />
        <span className="rb-specular-btn__content">{children}</span>
      </UiButton>
    )
  }
)

export default RbSpecularButton
