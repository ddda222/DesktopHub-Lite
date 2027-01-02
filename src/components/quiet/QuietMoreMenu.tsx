/**
 * 安静列表「···」更多菜单（全站通用，原剪贴板 ClipMoreMenu 上收）：收纳顶栏 / 行内放不下的入口。
 * DOM 类名与 data 属性沿用 clip-more-*（剪贴板、应用等探针依赖），宿主可经 className 区分。
 * - 触发钮：UiButton ghost（toolbar 28×28 / row 24×24），aria-haspopup="menu"；
 * - 菜单：createPortal 挂到 document.body，position: fixed，按触发钮或 anchorPoint 定位并做边缘翻转 / 夹紧；
 * - 支持 action（可二次确认）/ toggle / radio-group / separator；完整键盘导航；
 * - 受控模式：传 open + onOpenChange（+ anchorPoint）时由宿主控制（右键行时在指针处打开）。
 */
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
  type SyntheticEvent
} from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/Icon'
import UiButton from '@/components/UiButton'
import type { QuietMenuItem, QuietMoreMenuProps } from './types'
import './quiet-more-menu.css'

const EDGE_PAD = 6
const ANCHOR_GAP = 4
const ITEM_SELECTOR = '[data-clip-menu-item]:not([disabled])'

interface MenuPlacement {
  left: number
  top: number
  originX: number
  side: 'bottom' | 'top'
}

function stop(event: SyntheticEvent): void {
  event.stopPropagation()
}

/** 可用边界：灵动岛展开时夹在 .island 内（窗口其余区域透明不可点），否则用视口。 */
function resolveBounds(trigger: HTMLElement | null): { left: number; top: number; right: number; bottom: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const island = trigger?.closest<HTMLElement>('.island') ?? null
  if (island && island.clientHeight >= 140) {
    const r = island.getBoundingClientRect()
    return {
      left: Math.max(0, r.left) + EDGE_PAD,
      top: Math.max(0, r.top) + EDGE_PAD,
      right: Math.min(vw, r.right) - EDGE_PAD,
      bottom: Math.min(vh, r.bottom) - EDGE_PAD
    }
  }
  return { left: EDGE_PAD, top: EDGE_PAD, right: vw - EDGE_PAD, bottom: vh - EDGE_PAD }
}

function computePlacement(
  trigger: HTMLElement | null,
  menu: HTMLElement,
  anchorPoint: { x: number; y: number } | null | undefined
): MenuPlacement {
  const width = menu.offsetWidth
  const height = menu.offsetHeight
  const bounds = resolveBounds(trigger)

  let anchorLeft: number
  let anchorRight: number
  let anchorTop: number
  let anchorBottom: number
  if (anchorPoint) {
    anchorLeft = anchorPoint.x
    anchorRight = anchorPoint.x
    anchorTop = anchorPoint.y
    anchorBottom = anchorPoint.y
  } else if (trigger) {
    const r = trigger.getBoundingClientRect()
    anchorLeft = r.left
    anchorRight = r.right
    anchorTop = r.top - ANCHOR_GAP
    anchorBottom = r.bottom + ANCHOR_GAP
  } else {
    anchorLeft = bounds.left
    anchorRight = bounds.left
    anchorTop = bounds.top
    anchorBottom = bounds.top
  }

  // 水平：指针处从指针向右展开；触发钮处与触发钮右缘对齐（··· 一般在行尾 / 顶栏右侧）。放不下再翻转。
  let left = anchorPoint ? anchorLeft : anchorRight - width
  if (anchorPoint && left + width > bounds.right) left = anchorLeft - width
  if (!anchorPoint && left < bounds.left) left = anchorLeft
  left = Math.max(bounds.left, Math.min(left, bounds.right - width))

  // 垂直：优先向下，下方放不下且上方更宽裕时翻到上方；最后夹紧。
  const spaceBelow = bounds.bottom - anchorBottom
  const spaceAbove = anchorTop - bounds.top
  const side: 'bottom' | 'top' = height > spaceBelow && spaceAbove > spaceBelow ? 'top' : 'bottom'
  let top = side === 'bottom' ? anchorBottom : anchorTop - height
  top = Math.max(bounds.top, Math.min(top, bounds.bottom - height))

  const anchorX = anchorPoint ? anchorPoint.x : (anchorLeft + anchorRight) / 2
  const originX = Math.max(0, Math.min(width, anchorX - left))
  return { left: Math.round(left), top: Math.round(top), originX: Math.round(originX), side }
}

interface QuietMoreMenuPortalProps {
  menuId: string
  ariaLabel: string
  items: readonly QuietMenuItem[]
  anchorPoint?: { x: number; y: number } | null
  triggerRef: RefObject<HTMLButtonElement | null>
  onClose: (restoreFocus: boolean) => void
}

/** 仅在菜单真正打开时挂载的浮层实体：关闭态下列表每一行免去 5 个 effect/layoutEffect 与定位状态开销。 */
function QuietMoreMenuPortal({
  menuId,
  ariaLabel,
  items,
  anchorPoint,
  triggerRef,
  onClose
}: QuietMoreMenuPortalProps) {
  const menuRef = useRef<HTMLDivElement | null>(null)
  const [placement, setPlacement] = useState<MenuPlacement | null>(null)
  const [armedId, setArmedId] = useState<string | null>(null)

  // 通知灵动岛浮层生命周期，并在打开期间为所在 QuietRow 标注 data-menu-open 替代 CSS :has()
  useEffect(() => {
    const row = triggerRef.current?.closest<HTMLElement>('.quiet-row') ?? null
    row?.setAttribute('data-menu-open', 'true')
    return () => {
      row?.removeAttribute('data-menu-open')
      window.dispatchEvent(new CustomEvent('hub:island-floating-menu-closed'))
    }
  }, [triggerRef])

  // 定位（绘制前完成，避免首帧跳位）
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!menu) return
    setPlacement(computePlacement(triggerRef.current, menu, anchorPoint))
  }, [anchorPoint, items.length, triggerRef])

  // 打开后焦点进第一项
  useEffect(() => {
    if (!placement) return
    const first = menuRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)
    if (first && !menuRef.current?.contains(document.activeElement)) first.focus({ preventScroll: true })
  }, [placement])

  // 点外部 / 窗口失焦 / 滚动 / 尺寸变化关闭；Esc 全局优先（捕获阶段，抢在宿主收起面板之前）
  useEffect(() => {
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (Boolean(menuRef.current?.contains(target)) || Boolean(triggerRef.current?.contains(target)))
    const onPointerDown = (event: PointerEvent) => {
      if (inside(event.target)) return
      onClose(false)
    }
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      onClose(false)
    }
    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      onClose(false)
    }
    const onResize = () => onClose(false)
    const onBlur = () => onClose(false)
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      onClose(true)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('wheel', onWheel, { capture: true, passive: true })
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onBlur)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [onClose, triggerRef])

  const focusItem = (mode: 'next' | 'prev' | 'first' | 'last') => {
    const menu = menuRef.current
    if (!menu) return
    const list = Array.from(menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR))
    if (list.length === 0) return
    const cur = list.findIndex((el) => el === document.activeElement)
    let next = 0
    if (mode === 'last') next = list.length - 1
    else if (mode === 'next') next = cur < 0 ? 0 : (cur + 1) % list.length
    else if (mode === 'prev') next = cur < 0 ? list.length - 1 : (cur - 1 + list.length) % list.length
    list[next]?.focus({ preventScroll: true })
  }

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // 菜单内的键盘事件不外泄（宿主会把方向键 / 空格当作列表导航与预览开关）
    event.stopPropagation()
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        focusItem('next')
        return
      case 'ArrowUp':
        event.preventDefault()
        focusItem('prev')
        return
      case 'Home':
        event.preventDefault()
        focusItem('first')
        return
      case 'End':
        event.preventDefault()
        focusItem('last')
        return
      case 'Enter':
      case ' ': {
        event.preventDefault()
        const target = document.activeElement
        if (target instanceof HTMLButtonElement && menuRef.current?.contains(target) && !target.disabled) {
          target.click()
        }
        return
      }
      case 'Escape':
        event.preventDefault()
        onClose(true)
        return
      case 'Tab':
        // 焦点回到触发钮，交给浏览器把 Tab 继续移到下一个控件
        onClose(true)
        return
      default:
    }
  }

  const runAction = (item: Extract<QuietMenuItem, { type: 'action' }>) => {
    if (item.disabled) return
    if (item.confirmLabel && armedId !== item.id) {
      setArmedId(item.id)
      return
    }
    onClose(true)
    item.onSelect()
  }

  const renderItem = (item: QuietMenuItem) => {
    if (item.type === 'separator') {
      return <div key={item.id} role="separator" className="clip-more-menu-sep" />
    }
    if (item.type === 'action') {
      const armed = armedId === item.id && Boolean(item.confirmLabel)
      const cls = [
        'clip-more-menu-item',
        item.danger ? 'is-danger' : '',
        armed ? 'is-armed' : ''
      ]
        .filter(Boolean)
        .join(' ')
      return (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          tabIndex={-1}
          data-clip-menu-item=""
          data-menu-id={item.id}
          data-armed={armed ? 'true' : undefined}
          className={cls}
          disabled={item.disabled}
          onClick={(event) => {
            event.stopPropagation()
            runAction(item)
          }}
        >
          <span className="clip-more-menu-lead" aria-hidden="true">
            {item.icon ? <Icon name={item.icon} size={13} /> : null}
          </span>
          <span className="clip-more-menu-label">{armed ? item.confirmLabel : item.label}</span>
        </button>
      )
    }
    if (item.type === 'toggle') {
      return (
        <button
          key={item.id}
          type="button"
          role="menuitemcheckbox"
          aria-checked={item.checked}
          tabIndex={-1}
          data-clip-menu-item=""
          data-menu-id={item.id}
          className={item.checked ? 'clip-more-menu-item is-checked' : 'clip-more-menu-item'}
          disabled={item.disabled}
          onClick={(event) => {
            event.stopPropagation()
            item.onToggle(!item.checked)
          }}
        >
          <span className="clip-more-menu-lead" aria-hidden="true">
            {item.icon ? <Icon name={item.icon} size={13} /> : null}
          </span>
          <span className="clip-more-menu-label">{item.label}</span>
          <span className="clip-more-menu-check" aria-hidden="true">
            {item.checked ? <Icon name="check" size={13} /> : null}
          </span>
        </button>
      )
    }
    const groupLabelId = `${menuId}-${item.id}`
    return (
      <div key={item.id} role="group" aria-labelledby={groupLabelId} className="clip-more-menu-group">
        <div id={groupLabelId} className="clip-more-menu-group-label">
          {item.label}
        </div>
        {item.options.map((opt) => {
          const checked = opt.value === item.value
          return (
            <button
              key={opt.value}
              type="button"
              role="menuitemradio"
              aria-checked={checked}
              tabIndex={-1}
              data-clip-menu-item=""
              data-menu-id={`${item.id}:${opt.value}`}
              className={checked ? 'clip-more-menu-item is-checked' : 'clip-more-menu-item'}
              onClick={(event) => {
                event.stopPropagation()
                onClose(true)
                if (!checked) item.onChange(opt.value)
              }}
            >
              <span className="clip-more-menu-lead" aria-hidden="true" />
              <span className="clip-more-menu-label">{opt.label}</span>
              <span className="clip-more-menu-check" aria-hidden="true">
                {checked ? <Icon name="check" size={13} /> : null}
              </span>
            </button>
          )
        })}
      </div>
    )
  }

  const hasLead = items.some((it) => (it.type === 'action' || it.type === 'toggle') && Boolean(it.icon))
  const hasCheck = items.some((it) => it.type === 'toggle' || it.type === 'radio-group')

  const menuStyle: CSSProperties = placement
    ? {
        left: `${placement.left}px`,
        top: `${placement.top}px`,
        transformOrigin: `${placement.originX}px ${placement.side === 'bottom' ? '0%' : '100%'}`
      }
    : { left: '-9999px', top: '-9999px', visibility: 'hidden' }

  return createPortal(
    <div
      ref={menuRef}
      id={menuId}
      role="menu"
      aria-label={ariaLabel}
      data-dhl-part="clip-more-menu"
      data-island-floating-menu="true"
      data-placement={placement?.side ?? 'bottom'}
      data-state={placement ? 'open' : 'measuring'}
      className={[
        'clip-more-menu dhl-island-popover',
        hasLead ? 'has-lead' : '',
        hasCheck ? 'has-check' : ''
      ]
        .filter(Boolean)
        .join(' ')}
      style={menuStyle}
      onKeyDown={onMenuKeyDown}
      onPointerDown={stop}
      onMouseDown={stop}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
      onMouseLeave={(event) => {
        window.dispatchEvent(
          new CustomEvent('hub:island-floating-menu-leave', {
            detail: { relatedTarget: event.relatedTarget }
          })
        )
      }}
    >
      {items.map(renderItem)}
    </div>,
    document.body
  )
}

export const QuietMoreMenu = memo(function QuietMoreMenu({
  items,
  variant,
  ariaLabel,
  active = false,
  open: openProp,
  onOpenChange,
  anchorPoint,
  title,
  className = ''
}: QuietMoreMenuProps) {
  const controlled = openProp !== undefined
  const [innerOpen, setInnerOpen] = useState(false)
  const open = controlled ? Boolean(openProp) : innerOpen

  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuId = `clip-more-menu-${useId().replace(/:/g, '')}`

  const onOpenChangeRef = useRef(onOpenChange)
  onOpenChangeRef.current = onOpenChange
  const controlledRef = useRef(controlled)
  controlledRef.current = controlled

  const setOpen = useCallback((next: boolean) => {
    if (!controlledRef.current) setInnerOpen(next)
    onOpenChangeRef.current?.(next)
  }, [])

  const close = useCallback(
    (restoreFocus: boolean) => {
      setOpen(false)
      if (restoreFocus) triggerRef.current?.focus({ preventScroll: true })
    },
    [setOpen]
  )

  const onTriggerClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    setOpen(!open)
  }

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === 'ArrowDown' && !open) {
      event.preventDefault()
      event.stopPropagation()
      setOpen(true)
    } else if (event.key === 'Enter' || event.key === ' ') {
      // 只让按钮自身处理，避免宿主把空格当作「打开预览」
      event.stopPropagation()
    }
  }

  const size = variant === 'toolbar' ? 'md' : 'sm'

  return (
    <>
      <UiButton
        ref={triggerRef}
        variant="ghost"
        size={size}
        iconOnly
        active={active || open}
        data-dhl-part="clip-more"
        aria-label={ariaLabel}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        className={`clip-more-trigger is-${variant} ${className}`.trim()}
        onClick={onTriggerClick}
        onKeyDown={onTriggerKeyDown}
        onPointerDown={stop}
        onDoubleClick={stop}
      >
        <Icon name="more" size={variant === 'toolbar' ? 14 : 13} />
      </UiButton>
      {open && typeof document !== 'undefined' ? (
        <QuietMoreMenuPortal
          menuId={menuId}
          ariaLabel={ariaLabel}
          items={items}
          anchorPoint={anchorPoint}
          triggerRef={triggerRef}
          onClose={close}
        />
      ) : null}
    </>
  )
})

export default QuietMoreMenu
