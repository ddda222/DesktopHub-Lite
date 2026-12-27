import { useRef, type PointerEvent } from 'react'
import { isRbReducedMotionNow } from './reducedMotion'

export interface RbFolderItem {
  id: string
  name: string
  badge?: string
}

export interface RbFolderProps {
  items: ReadonlyArray<RbFolderItem>
  size?: 'sm' | 'md'
  open?: boolean
  onClick?: () => void
  ariaLabel?: string
  className?: string
}

/**
 * 纯 React + CSS 弹纸交互文件夹（零 WebGL、零 matter-js）：
 * - 悬停、点击或拖拽经过（open=true）时弹开最多 3 张文件纸片；
 * - 仅在本地 pointermove 时微调倾角，移出立即归零，绝不拦截外部原生文件拖放。
 */
export function RbFolder({
  items,
  size = 'sm',
  open = false,
  onClick,
  ariaLabel = '打开文件中转',
  className = ''
}: RbFolderProps) {
  const btnRef = useRef<HTMLButtonElement | null>(null)
  const papers = items.slice(0, 3)

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const el = btnRef.current
    if (!el || isRbReducedMotionNow()) return
    const rect = el.getBoundingClientRect()
    if (!rect.width) return
    const ratio = (event.clientX - rect.left) / rect.width - 0.5
    el.style.setProperty('--rb-folder-tilt', `${(ratio * 8).toFixed(2)}deg`)
  }

  const handlePointerLeave = () => {
    btnRef.current?.style.setProperty('--rb-folder-tilt', '0deg')
  }

  return (
    <button
      ref={btnRef}
      type="button"
      aria-label={ariaLabel}
      className={`rb-folder is-${size}${open ? ' is-open' : ''} ${className}`.trim()}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onClick={onClick}
    >
      <span className="rb-folder__tab" aria-hidden="true" />
      <span className="rb-folder__back" aria-hidden="true" />
      <span className="rb-folder__papers" aria-hidden="true">
        {(papers.length ? papers : [{ id: 'p0', name: '', badge: '' }, { id: 'p1', name: '', badge: '' }, { id: 'p2', name: '', badge: '' }]).map(
          (item) => (
            <span key={item.id} className="rb-folder__paper" title={item.name || undefined}>
              {item.badge ? <span>{item.badge.slice(0, 4)}</span> : null}
              <span className="rb-folder__paper-line" />
              <span className="rb-folder__paper-line" style={{ width: '48%' }} />
            </span>
          )
        )}
      </span>
      <span className="rb-folder__front" aria-hidden="true" />
    </button>
  )
}

export default RbFolder
