/**
 * 跟随主题视觉令牌的自定义下拉选择器（React Portal 版）。
 *
 * 使用 createPortal 挂载至 body 规避父容器 overflow 裁切，支持键盘上下键导航、
 * 上下空间自适应弹出以及灵动岛边界防溢出裁切。
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { createPortal } from 'react-dom'
import Icon from '@/components/Icon'
import { OverlayScrollbarRail } from '@/components/OverlayScrollbar'
import { useGlideHighlight } from '@/components/rb/useGlideHighlight'
import { gsap } from '@/lib/gsapMotion'

export interface SelectOption {
  value: string | number
  label: string
  disabled?: boolean
}

interface ActiveSelectEntry {
  close: () => void
  containsTrigger: (root?: Element | null) => boolean
}

// 跨组件共享当前展开下拉框的单例引用，便于灵动岛防误收起与全局 Esc 优先级控制。
let activeSelect: ActiveSelectEntry | null = null

export function hasOpenThemedSelect(within?: Element | null): boolean {
  if (!activeSelect) return false
  return within ? activeSelect.containsTrigger(within) : true
}

export function closeAnyOpenThemedSelect(within?: Element | null): boolean {
  if (!activeSelect) return false
  if (within && !activeSelect.containsTrigger(within)) return false
  activeSelect.close()
  return true
}

export interface ThemedSelectProps {
  value: string | number
  options: readonly SelectOption[]
  onChange: (value: string | number) => void
  ariaLabel?: string
  id?: string
  disabled?: boolean
  size?: 'default' | 'sm' | 'xs'
  variant?: 'default' | 'ghost'
  placeholder?: string
  className?: string
}

function isReducedMotion(): boolean {
  return (
    document.documentElement.dataset.reducedMotion === '1' ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

export function ThemedSelect({
  value,
  options,
  onChange,
  ariaLabel,
  id,
  disabled = false,
  size = 'default',
  variant = 'default',
  placeholder = '请选择',
  className
}: ThemedSelectProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)
  const [mounted, setMounted] = useState(false)
  const [highlightedIndex, setHighlightedIndex] = useState(-1)
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({})
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom')
  const [menuOrigin, setMenuOrigin] = useState<string>('50% 0%')
  const listboxId = `themed-listbox-${useId().replace(/:/g, '-')}`
  const glidePillRef = useGlideHighlight(
    listRef,
    highlightedIndex,
    `[data-option-index="${highlightedIndex}"]`,
    open,
    isReducedMotion()
  )

  const openRef = useRef(open)
  openRef.current = open

  const selectedOption = useMemo(
    () => options.find((opt) => opt.value === value) ?? null,
    [options, value]
  )
  const displayText = selectedOption?.label ?? placeholder

  const enabledIndices = useCallback((): number[] => {
    const indices: number[] = []
    options.forEach((opt, idx) => {
      if (!opt.disabled) indices.push(idx)
    })
    return indices
  }, [options])

  const updatePosition = useCallback((): 'bottom' | 'top' => {
    const trigger = triggerRef.current
    if (!trigger) return 'bottom'
    const rect = trigger.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const islandSurface = trigger.closest<HTMLElement>('.island')
    const clampToIsland = !!islandSurface && islandSurface.clientHeight >= 140
    const boundsRect = clampToIsland ? islandSurface.getBoundingClientRect() : null
    const gap = 5
    const pad = clampToIsland ? 6 : 8
    const minLeft = boundsRect ? boundsRect.left + pad : pad
    const maxRight = boundsRect ? boundsRect.right - pad : vw - pad
    const topBound = boundsRect ? boundsRect.top + pad : pad
    const bottomBound = boundsRect ? boundsRect.bottom - pad : vh - pad

    const spaceBelow = bottomBound - rect.bottom - gap
    const spaceAbove = rect.top - gap - topBound
    const flipThreshold = clampToIsland ? 132 : 160
    const showTop = spaceBelow < flipThreshold && spaceAbove > spaceBelow
    const nextPlacement: 'bottom' | 'top' = showTop ? 'top' : 'bottom'
    setPlacement(nextPlacement)

    const maxAvail = Math.max(
      84,
      Math.min(clampToIsland ? 210 : 240, showTop ? spaceAbove : spaceBelow)
    )
    const availW = Math.max(96, maxRight - minLeft)
    const minW = size === 'xs' ? Math.max(rect.width, 96) : Math.max(rect.width, 148)
    const width = Math.min(availW, minW)
    const left = Math.max(minLeft, Math.min(rect.left, maxRight - width))
    const relOriginX = Math.max(0, Math.min(width, rect.left + rect.width / 2 - left))
    setMenuOrigin(`${Math.round(relOriginX)}px ${showTop ? '100%' : '0%'}`)

    if (showTop) {
      setMenuStyle({
        left: `${Math.round(left)}px`,
        bottom: `${Math.round(vh - rect.top + gap)}px`,
        width: `${Math.round(width)}px`,
        maxHeight: `${Math.round(maxAvail)}px`
      })
    } else {
      setMenuStyle({
        left: `${Math.round(left)}px`,
        top: `${Math.round(rect.bottom + gap)}px`,
        width: `${Math.round(width)}px`,
        maxHeight: `${Math.round(maxAvail)}px`
      })
    }
    return nextPlacement
  }, [size])

  const entryRef = useRef<ActiveSelectEntry | null>(null)

  const close = useCallback(() => {
    if (!openRef.current) return
    openRef.current = false
    setOpen(false)
    if (activeSelect === entryRef.current) activeSelect = null
    window.dispatchEvent(
      new CustomEvent('hub:themed-select-closed', { detail: { trigger: triggerRef.current } })
    )
    if (isReducedMotion() || !menuRef.current) {
      setMounted(false)
    }
  }, [])

  // 保持单例引用稳定，避免每次重渲染创建新对象导致关闭时无法释放 activeSelect。
  if (!entryRef.current) {
    entryRef.current = {
      close,
      containsTrigger: (root?: Element | null) =>
        !!(root && triggerRef.current && root.contains(triggerRef.current))
    }
  }

  useEffect(() => {
    return () => {
      if (activeSelect === entryRef.current) {
        activeSelect = null
      }
    }
  }, [])

  const openMenu = useCallback(() => {
    if (disabled || openRef.current) return
    if (activeSelect && activeSelect !== entryRef.current) activeSelect.close()
    activeSelect = entryRef.current
    const curIdx = options.findIndex((opt) => opt.value === value && !opt.disabled)
    setHighlightedIndex(curIdx >= 0 ? curIdx : (enabledIndices()[0] ?? -1))
    updatePosition()
    setMounted(true)
    openRef.current = true
    setOpen(true)
  }, [disabled, options, value, enabledIndices, updatePosition])

  const toggle = useCallback(() => {
    if (openRef.current) close()
    else openMenu()
  }, [close, openMenu])

  const selectOption = useCallback(
    (option: SelectOption) => {
      if (option.disabled) return
      if (option.value !== value) {
        onChange(option.value)
      }
      close()
      triggerRef.current?.focus({ preventScroll: true })
    },
    [value, onChange, close]
  )

  const moveHighlight = useCallback(
    (step: 1 | -1) => {
      const enabled = enabledIndices()
      if (!enabled.length) return
      setHighlightedIndex((prev) => {
        const curPos = enabled.indexOf(prev)
        const nextPos = curPos < 0 ? 0 : (curPos + step + enabled.length) % enabled.length
        return enabled[nextPos]!
      })
    },
    [enabledIndices]
  )

  const focusOption = useCallback((index: number) => {
    const el = menuRef.current?.querySelector<HTMLElement>(`[data-option-index="${index}"]`)
    el?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (!open) return
    menuRef.current
      ?.querySelector<HTMLElement>('.themed-option.is-highlighted')
      ?.scrollIntoView({ block: 'nearest' })
  }, [open, highlightedIndex])

  // 打开菜单时把焦点交给当前选中/高亮项，方便键盘直接操作。
  useEffect(() => {
    if (!open) return
    if (highlightedIndex < 0) return
    focusOption(highlightedIndex)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useLayoutEffect(() => {
    if (!mounted) return
    const el = menuRef.current
    if (!el) return
    const offsetY = placement === 'bottom' ? -4 : 4
    gsap.killTweensOf(el)
    gsap.set(el, { transformOrigin: menuOrigin })
    if (open) {
      el.querySelector<HTMLElement>('.themed-option.is-highlighted')?.scrollIntoView({
        block: 'nearest'
      })
      // 打开后一次性标记超长选项，施加行尾柔和渐隐遮罩替代生硬省略号
      el.querySelectorAll<HTMLElement>('.themed-option-label').forEach((labelEl) => {
        if (labelEl.scrollWidth > labelEl.clientWidth + 1) {
          labelEl.dataset.overflow = 'true'
        } else {
          delete labelEl.dataset.overflow
        }
      })
      if (!isReducedMotion()) {
        // 透明度先于形变完成，沿触发器方向轻微舒展、零过冲
        gsap.fromTo(
          el,
          { opacity: 0 },
          { opacity: 1, duration: 0.09, ease: 'power2.out', clearProps: 'opacity' }
        )
        gsap.fromTo(
          el,
          { scaleX: 0.99, scaleY: 0.94, y: offsetY },
          {
            scaleX: 1,
            scaleY: 1,
            y: 0,
            duration: 0.16,
            ease: 'power3.out',
            clearProps: 'transform'
          }
        )
      } else {
        gsap.set(el, { opacity: 1, scaleX: 1, scaleY: 1, y: 0, clearProps: 'transform' })
      }
    } else {
      if (isReducedMotion()) {
        setMounted(false)
      } else {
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
  }, [open, mounted, placement, menuOrigin])

  useEffect(() => {
    if (!open) return
    const handleOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close()
    }
    const handleGlobalScroll = (event: Event) => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      close()
    }
    const handleGlobalWheel = (event: WheelEvent) => {
      const target = event.target as Node | null
      if (target && menuRef.current?.contains(target)) return
      close()
    }
    const handleWindowBlur = () => close()
    const handleGlobalEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && openRef.current) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        close()
        triggerRef.current?.focus({ preventScroll: true })
      }
    }

    document.addEventListener('pointerdown', handleOutsidePointer, true)
    window.addEventListener('keydown', handleGlobalEscape, true)
    window.addEventListener('scroll', handleGlobalScroll, true)
    window.addEventListener('wheel', handleGlobalWheel, { capture: true, passive: true })
    window.addEventListener('resize', close)
    window.addEventListener('blur', handleWindowBlur)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer, true)
      window.removeEventListener('keydown', handleGlobalEscape, true)
      window.removeEventListener('scroll', handleGlobalScroll, true)
      window.removeEventListener('wheel', handleGlobalWheel, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', handleWindowBlur)
    }
  }, [open, close])

  useEffect(() => {
    if (disabled) close()
  }, [disabled, close])

  useEffect(() => {
    return () => {
      close()
    }
  }, [close])

  function onMenuKeydown(event: ReactKeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const enabled = enabledIndices()
      if (!enabled.length) return
      const curPos = enabled.indexOf(highlightedIndex)
      const step = event.key === 'ArrowDown' ? 1 : -1
      const nextPos = curPos < 0 ? (step > 0 ? 0 : enabled.length - 1) : (curPos + step + enabled.length) % enabled.length
      const next = enabled[nextPos]!
      setHighlightedIndex(next)
      focusOption(next)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      const enabled = enabledIndices()
      if (!enabled.length) return
      const next = event.key === 'Home' ? enabled[0]! : enabled[enabled.length - 1]!
      setHighlightedIndex(next)
      focusOption(next)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const current = options[highlightedIndex]
      if (current && !current.disabled) selectOption(current)
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      triggerRef.current?.focus({ preventScroll: true })
      return
    }
    if (event.key === 'Tab') {
      close()
    }
  }

  function onTriggerKeydown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (disabled) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) {
        openMenu()
      } else {
        const enabled = enabledIndices()
        if (!enabled.length) return
        const curPos = enabled.indexOf(highlightedIndex)
        const step = event.key === 'ArrowDown' ? 1 : -1
        const nextPos =
          curPos < 0 ? (step > 0 ? 0 : enabled.length - 1) : (curPos + step + enabled.length) % enabled.length
        const next = enabled[nextPos]!
        setHighlightedIndex(next)
        focusOption(next)
      }
      return
    }
    if (event.key === 'Home' && open) {
      event.preventDefault()
      const first = enabledIndices()[0]
      if (first !== undefined) {
        setHighlightedIndex(first)
        focusOption(first)
      }
      return
    }
    if (event.key === 'End' && open) {
      event.preventDefault()
      const list = enabledIndices()
      if (list.length) {
        const last = list[list.length - 1]!
        setHighlightedIndex(last)
        focusOption(last)
      }
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (open) {
        event.preventDefault()
        const current = options[highlightedIndex]
        if (current && !current.disabled) selectOption(current)
      } else if (event.key === ' ') {
        event.preventDefault()
        openMenu()
      }
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      close()
      triggerRef.current?.focus({ preventScroll: true })
    }
  }

  const sizeClass =
    size === 'sm'
      ? 'w-full min-h-[28px] h-7 px-2 gap-2 text-ctrl'
      : size === 'xs'
        ? 'w-auto min-h-[24px] h-6 px-2 gap-1 text-ctrl'
        : 'w-full min-h-[36px] py-1 pr-2 pl-3 gap-2 text-body'

  const variantClass =
    variant === 'ghost'
      ? [
          'is-ghost border border-transparent bg-transparent shadow-none',
          'hover:enabled:border-transparent hover:enabled:bg-[var(--hover)]',
          'focus-visible:outline-none focus-visible:border-transparent focus-visible:bg-[var(--hover)] focus-visible:shadow-[var(--glass-focus-ring)]',
          open
            ? 'is-open border-transparent bg-[var(--hover)] shadow-[inset_0_0_0_1.5px_var(--select-open-bd,var(--accent))]'
            : ''
        ].join(' ')
      : [
          'lg-glass-chip',
          'focus-visible:outline-none focus-visible:shadow-[var(--glass-focus-ring)]',
          open ? 'is-open lg-glass-selected text-ink' : ''
        ].join(' ')

  const triggerClass = [
    'themed-select-trigger',
    `size-${size}`,
    'min-w-0 inline-flex items-center justify-between rounded-control text-ink font-sans text-left cursor-pointer transition-[border-color,background,box-shadow,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.97] disabled:opacity-55 disabled:cursor-not-allowed',
    sizeClass,
    variantClass,
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        data-dhl-part="select-trigger"
        data-open={open ? 'true' : 'false'}
        className={triggerClass}
        role="combobox"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined
        }
        onClick={toggle}
        onKeyDown={onTriggerKeydown}
      >
        <span
          className={
            selectedOption
              ? 'themed-select-value flex-1 min-w-0 truncate'
              : 'themed-select-value is-placeholder flex-1 min-w-0 truncate text-ink-3'
          }
        >
          {displayText}
        </span>
        <Icon
          className={`themed-select-chev shrink-0 transition-transform duration-[var(--dur-fast)] ease-[var(--ease)] ${
            open ? 'rotate-180 text-accent' : 'text-ink-2'
          }`}
          name="chevron-down"
          size={size === 'xs' ? 11 : 12}
        />
      </button>

      {mounted &&
        createPortal(
          <div
            id={listboxId}
            ref={(el) => {
              menuRef.current = el
            }}
            data-dhl-part="popover"
            data-island-floating-menu="true"
            data-placement={placement}
            className={`themed-select-menu size-${size} place-${placement} fixed z-[120] flex flex-col overflow-hidden bg-[var(--select-menu-bg,var(--glass-chip-bg))] border border-[var(--select-menu-bd,var(--glass-chip-border))] rounded-[var(--select-menu-radius,var(--r-menu))] shadow-[var(--select-menu-shadow,var(--glass-surface-shadow))] text-ink font-sans`}
            role="listbox"
            aria-label={ariaLabel}
            style={{
              ...menuStyle,
              transformOrigin: menuOrigin,
              pointerEvents: open ? undefined : 'none'
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault()
              e.stopPropagation()
            }}
            onMouseLeave={(e) => {
              window.dispatchEvent(
                new CustomEvent('hub:island-floating-menu-leave', {
                  detail: { relatedTarget: e.relatedTarget }
                })
              )
            }}
            onKeyDown={onMenuKeydown}
          >
            <div
              ref={listRef}
              className="scroll-y dhl-overlay-scroll-hide relative flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden p-1 pr-2.5"
            >
              <span ref={glidePillRef} className="rb-glide-pill" aria-hidden="true" />
              {options.map((option, index) => {
                const isSelected = option.value === value
                const isHighlighted = index === highlightedIndex
                return (
                  <button
                    key={String(option.value)}
                    id={`${listboxId}-opt-${index}`}
                    data-option-index={index}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    className={[
                      'themed-option relative z-[1] w-full flex items-center justify-between gap-2 rounded-control border border-transparent text-left cursor-pointer leading-[1.35] transition-[background,color,border-color,transform] duration-[var(--dur-fast)] ease-[var(--ease-out)] active:enabled:scale-[0.985] disabled:opacity-45 disabled:cursor-not-allowed',
                      size === 'default' ? 'p-2 text-body' : 'px-2 py-1 text-ctrl',
                      isSelected
                        ? isHighlighted && !option.disabled
                          ? 'is-selected lg-glass-selected is-highlighted text-ink font-medium ring-1 ring-inset ring-[var(--select-opt-selected-ring,var(--accent-ring))]'
                          : 'is-selected lg-glass-selected text-ink font-medium'
                        : isHighlighted && !option.disabled
                          ? 'is-highlighted bg-transparent text-ink'
                          : `bg-transparent text-ink-2${option.disabled ? '' : ' hover:text-ink'}`,
                      option.disabled ? 'is-disabled' : ''
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    disabled={option.disabled}
                    aria-selected={isSelected}
                    onMouseEnter={() => {
                      if (!option.disabled) setHighlightedIndex(index)
                    }}
                    onClick={() => selectOption(option)}
                  >
                    <span className="themed-option-label dhl-fade-ellipsis flex-1 min-w-0">
                      {option.label}
                    </span>
                    {isSelected && (
                      <Icon className="themed-option-check shrink-0 text-accent" name="check" size={12} />
                    )}
                  </button>
                )
              })}
            </div>
            <OverlayScrollbarRail scrollRef={listRef} compact />
          </div>,
          document.body
        )}
    </>
  )
}

export default ThemedSelect
