/**
 * 灵动岛与独立副窗共享防裁切浮层（React Portal 版）：
 * - 统一挂载至 document.body 并标记 data-island-floating-menu="true"，避免触发灵动岛失焦误收起；
 * - 复用 ThemedSelect 的边界夹紧策略：优先按 .island 盒边界内缩 6px 夹紧，空间不足自动向上翻转；
 * - 支持按钮 anchorRef 或右键坐标 anchorPoint 两种锚点；
 * - 接入 useEscapeLayer，按 Esc 优先关闭自身而不收起灵动岛；
 * - 入场使用纯合成层 opacity + transform（尊重 prefers-reduced-motion 与 data-reduced-motion="1"）。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import type { IconName } from '@/components/icon-data'
import { useEscapeLayer } from '@/lib/escapeLayers'
import { gsap } from '@/lib/gsapMotion'

export interface IslandPopoverProps {
  open: boolean
  onClose: () => void
  anchorRef?: RefObject<HTMLElement | null>
  anchorPoint?: { x: number; y: number } | null
  align?: 'start' | 'end'
  preferredPlacement?: 'bottom' | 'top'
  gap?: number
  minWidth?: number
  maxWidth?: number
  maxHeight?: number
  restoreFocusOnEscape?: boolean
  role?: 'menu' | 'dialog' | 'listbox'
  ariaLabel: string
  className?: string
  children: ReactNode
}

interface PopoverBounds {
  minLeft: number
  maxRight: number
  topBound: number
  bottomBound: number
  clampToShell: boolean
}

function isReducedMotion(): boolean {
  if (typeof document === 'undefined') return false
  return (
    document.documentElement.dataset.reducedMotion === '1' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function resolvePopoverBounds(anchorEl: HTMLElement | null): PopoverBounds {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const islandSurface =
    anchorEl?.closest<HTMLElement>('.island') ??
    document.querySelector<HTMLElement>('.island.expanded')
  if (islandSurface && islandSurface.clientHeight >= 140) {
    const r = islandSurface.getBoundingClientRect()
    const pad = 6
    return {
      minLeft: r.left + pad,
      maxRight: r.right - pad,
      topBound: r.top + pad,
      // 严守 Win32 HRGN 并给底缘保留安全边距
      bottomBound: r.bottom - pad,
      clampToShell: true
    }
  }
  const subWin =
    anchorEl?.closest<HTMLElement>('.sticky-win-root, .translation-window') ?? null
  if (subWin && subWin.clientHeight >= 120) {
    const r = subWin.getBoundingClientRect()
    const pad = 6
    return {
      minLeft: r.left + pad,
      maxRight: r.right - pad,
      topBound: r.top + pad,
      bottomBound: r.bottom - pad,
      clampToShell: true
    }
  }
  const pad = 8
  return {
    minLeft: pad,
    maxRight: vw - pad,
    topBound: pad,
    bottomBound: vh - pad,
    clampToShell: false
  }
}

export function IslandPopover({
  open,
  onClose,
  anchorRef,
  anchorPoint = null,
  align = 'end',
  preferredPlacement = 'bottom',
  gap = 5,
  minWidth = 148,
  maxWidth = 240,
  maxHeight = 260,
  restoreFocusOnEscape = true,
  role = 'menu',
  ariaLabel,
  className = '',
  children
}: IslandPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const scrollInnerRef = useRef<HTMLDivElement | null>(null)
  const [mounted, setMounted] = useState(false)
  const [stylePos, setStylePos] = useState<CSSProperties>({})
  const [placement, setPlacement] = useState<'bottom' | 'top'>(preferredPlacement)
  const openRef = useRef(open)
  openRef.current = open
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  const computeAndApplyPosition = useCallback(
    (measureNode: HTMLDivElement | null): 'bottom' | 'top' => {
      const anchorEl = anchorRef?.current ?? null
      const bounds = resolvePopoverBounds(anchorEl)
      const availW = Math.max(96, bounds.maxRight - bounds.minLeft)
      const effMinW = Math.min(availW, Math.max(96, minWidth))
      const effMaxW = Math.min(availW, Math.max(effMinW, maxWidth))

      const nodeW = measureNode?.offsetWidth || effMinW
      const estW = Math.max(effMinW, Math.min(effMaxW, nodeW))
      const estH = Math.min(
        maxHeight,
        measureNode?.offsetHeight && measureNode.offsetHeight > 0
          ? measureNode.offsetHeight
          : 156
      )

      let anchorLeft = bounds.minLeft
      let anchorRight = bounds.minLeft
      let anchorTop = bounds.topBound
      let anchorBottom = bounds.topBound

      if (anchorPoint) {
        anchorLeft = anchorPoint.x
        anchorRight = anchorPoint.x
        anchorTop = anchorPoint.y
        anchorBottom = anchorPoint.y
      } else if (anchorEl) {
        const rect = anchorEl.getBoundingClientRect()
        anchorLeft = rect.left
        anchorRight = rect.right
        anchorTop = rect.top
        anchorBottom = rect.bottom
      }

      const spaceBelow = bounds.bottomBound - anchorBottom - gap
      const spaceAbove = anchorTop - gap - bounds.topBound
      const flipThreshold = bounds.clampToShell ? 140 : 168
      const needHeight = Math.min(estH + 4, flipThreshold)

      let showTop = preferredPlacement === 'top'
      if (preferredPlacement === 'bottom') {
        if (spaceBelow < needHeight && spaceAbove > spaceBelow) showTop = true
      } else {
        if (spaceAbove < needHeight && spaceBelow > spaceAbove) showTop = false
      }

      const nextPlacement: 'bottom' | 'top' = showTop ? 'top' : 'bottom'
      const availH = Math.max(84, Math.min(maxHeight, showTop ? spaceAbove : spaceBelow))

      let rawLeft: number
      if (anchorPoint) {
        // 右键坐标优先向右展开，右侧放不下则自动向左翻
        rawLeft =
          anchorPoint.x + estW <= bounds.maxRight
            ? anchorPoint.x
            : anchorPoint.x - estW
      } else if (align === 'start') {
        rawLeft = anchorLeft
      } else {
        rawLeft = anchorRight - estW
      }
      const clampedLeft = Math.max(bounds.minLeft, Math.min(rawLeft, bounds.maxRight - estW))

      const triggerCenterX = anchorPoint
        ? anchorPoint.x
        : (anchorLeft + anchorRight) / 2
      const relOriginX = Math.max(0, Math.min(estW, triggerCenterX - clampedLeft))
      const originY = showTop ? '100%' : '0%'
      const nextOrigin = `${Math.round(relOriginX)}px ${originY}`

      setPlacement(nextPlacement)
      if (showTop) {
        const bottomPx = Math.round(window.innerHeight - anchorTop + gap)
        setStylePos({
          left: `${Math.round(clampedLeft)}px`,
          bottom: `${bottomPx}px`,
          top: 'auto',
          minWidth: `${Math.round(effMinW)}px`,
          maxWidth: `${Math.round(effMaxW)}px`,
          maxHeight: `${Math.round(availH)}px`,
          transformOrigin: nextOrigin
        })
      } else {
        const clampedTop = Math.max(
          bounds.topBound,
          Math.min(anchorBottom + gap, Math.max(bounds.topBound, bounds.bottomBound - availH))
        )
        setStylePos({
          left: `${Math.round(clampedLeft)}px`,
          top: `${Math.round(clampedTop)}px`,
          bottom: 'auto',
          minWidth: `${Math.round(effMinW)}px`,
          maxWidth: `${Math.round(effMaxW)}px`,
          maxHeight: `${Math.round(availH)}px`,
          transformOrigin: nextOrigin
        })
      }
      return nextPlacement
    },
    [anchorRef, anchorPoint, align, preferredPlacement, gap, minWidth, maxWidth, maxHeight]
  )

  const handleEscape = useCallback(() => {
    onCloseRef.current()
    if (restoreFocusOnEscape) {
      anchorRef?.current?.focus({ preventScroll: true })
    }
  }, [anchorRef, restoreFocusOnEscape])

  useEscapeLayer(open, handleEscape)

  useEffect(() => {
    if (open) {
      setMounted(true)
    } else if (isReducedMotion() || !popoverRef.current) {
      setMounted(false)
    }
  }, [open])

  useLayoutEffect(() => {
    if (!mounted) return
    const el = popoverRef.current
    if (!el) return
    if (open) {
      const nextPlacement = computeAndApplyPosition(el)
      const offsetY = nextPlacement === 'bottom' ? -4 : 4
      gsap.killTweensOf(el)
      if (!isReducedMotion()) {
        // 透明度先于形变完成（0.095s vs 0.17s），沿触发器方向轻微舒展、大面板零过冲
        gsap.fromTo(
          el,
          { opacity: 0 },
          { opacity: 1, duration: 0.095, ease: 'power2.out', clearProps: 'opacity' }
        )
        gsap.fromTo(
          el,
          { scaleX: 0.99, scaleY: 0.94, y: offsetY },
          {
            scaleX: 1,
            scaleY: 1,
            y: 0,
            duration: 0.17,
            ease: 'power3.out',
            clearProps: 'transform'
          }
        )
      } else {
        gsap.set(el, { opacity: 1, scaleX: 1, scaleY: 1, y: 0, clearProps: 'transform' })
      }
    } else {
      gsap.killTweensOf(el)
      if (isReducedMotion()) {
        setMounted(false)
      } else {
        const offsetY = placement === 'bottom' ? -3 : 3
        gsap.to(el, {
          opacity: 0,
          scaleY: 0.96,
          y: offsetY,
          duration: 0.1,
          ease: 'power2.in',
          onComplete: () => {
            if (!openRef.current) setMounted(false)
          }
        })
      }
    }
    return () => {
      gsap.killTweensOf(el)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mounted, anchorPoint?.x, anchorPoint?.y])

  const prevOpenRef = useRef(open)
  useEffect(() => {
    const wasOpen = prevOpenRef.current
    prevOpenRef.current = open
    if (wasOpen && !open) {
      window.dispatchEvent(new CustomEvent('hub:island-floating-menu-closed'))
    }
  }, [open])

  useEffect(() => () => {
    if (prevOpenRef.current) {
      window.dispatchEvent(new CustomEvent('hub:island-floating-menu-closed'))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (popoverRef.current?.contains(target)) return
      if (anchorRef?.current && anchorRef.current.contains(target)) return
      onCloseRef.current()
    }
    const onScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      onCloseRef.current()
    }
    const onWheel = (event: WheelEvent) => {
      const target = event.target as Node | null
      if (target && popoverRef.current?.contains(target)) return
      onCloseRef.current()
    }
    const onResize = () => onCloseRef.current()
    const onBlur = () => onCloseRef.current()

    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('wheel', onWheel, { capture: true, passive: true })
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', onBlur)
    }
  }, [open, anchorRef])

  if (!mounted || typeof document === 'undefined') return null

  return createPortal(
    <div
      ref={popoverRef}
      data-island-floating-menu="true"
      data-dhl-part="popover"
      data-placement={placement}
      role={role}
      aria-label={ariaLabel}
      style={{
        ...stylePos,
        pointerEvents: open ? undefined : 'none'
      }}
      className={`dhl-island-popover fixed z-[140] flex flex-col overflow-hidden rounded-[var(--select-menu-radius,var(--r-menu))] border-[length:var(--select-menu-bw,var(--menu-bw,1px))] border-[var(--select-menu-bd,var(--menu-bd,var(--pop-border)))] bg-[var(--select-menu-bg,var(--pop-bg))] text-ink shadow-[var(--select-menu-shadow,var(--pop-shadow))] font-sans ${className}`}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onMouseLeave={(e) => {
        window.dispatchEvent(
          new CustomEvent('hub:island-floating-menu-leave', {
            detail: { relatedTarget: e.relatedTarget }
          })
        )
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <div
        ref={scrollInnerRef}
        className="scroll-y dhl-overlay-scroll-hide flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overflow-x-hidden p-1 pr-2.5"
      >
        {children}
      </div>
      <OverlayScrollbarRail scrollRef={scrollInnerRef} compact />
    </div>,
    document.body
  )
}

export interface IslandPopoverItemProps {
  icon?: IconName
  leading?: ReactNode
  hint?: string
  active?: boolean
  danger?: boolean
  disabled?: boolean
  role?: 'menuitem' | 'menuitemradio'
  onClick: () => void
  children: ReactNode
}

export function IslandPopoverItem({
  icon,
  leading,
  hint,
  active = false,
  danger = false,
  disabled = false,
  role = 'menuitem',
  onClick,
  children
}: IslandPopoverItemProps) {
  return (
    <button
      type="button"
      role={role}
      aria-checked={role === 'menuitemradio' ? active : undefined}
      disabled={disabled}
      className={`dhl-popover-item flex h-7 min-h-7 w-full flex-none items-center justify-between gap-2 rounded-control border-0 px-2 text-left text-ctrl transition-colors cursor-pointer disabled:opacity-45 disabled:pointer-events-none ${
        danger
          ? active
            ? 'is-danger is-active bg-danger-weak text-[var(--danger-text,var(--danger))] font-medium'
            : 'is-danger bg-transparent text-[var(--danger-text,var(--danger))] hover:bg-danger-weak'
          : active
            ? 'is-active bg-[var(--select-opt-selected-bg,var(--glass-selected-bg))] text-[var(--select-opt-selected-fg,var(--text))] font-medium'
            : 'bg-transparent text-ink-2 hover:bg-[var(--select-opt-hover-bg,var(--hover))] hover:text-ink'
      }`}
      onClick={onClick}
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {leading ? (
          <span className="flex-none inline-flex items-center">{leading}</span>
        ) : icon ? (
          <Icon name={icon} size={13} className="flex-none opacity-80" />
        ) : null}
        <span className="min-w-0 truncate">{children}</span>
      </span>
      {hint ? (
        <span className="flex-none font-mono text-meta text-ink-3 tabular-nums">{hint}</span>
      ) : active && role === 'menuitemradio' ? (
        <Icon name="check" size={12} className="flex-none text-accent" />
      ) : null}
    </button>
  )
}

export function IslandPopoverSeparator() {
  return <div className="dhl-popover-sep my-0.5 h-px flex-none bg-line" aria-hidden="true" />
}

export default IslandPopover
