/**
 * 安静列表键盘导航（全站可复用），行为对齐原型 common.js：
 * - ↑ / ↓ 移动选中（默认到头停住，loop 时循环）；
 * - Enter 执行主动作（焦点在按钮上时交给按钮自身）；
 * - 空格开合预览（焦点在搜索框时空格永远是输入字符；方向键会把焦点移进列表，之后空格归预览）；
 * - Esc 先收预览，再交给宿主 onEscape；Tab / Shift+Tab 仅在焦点位于列表且预览未开时交给宿主切页，
 *   其余情况保留浏览器原生 Tab（顶栏按钮、预览内按钮可达）；
 * - 焦点在列表时直接打字，焦点回到搜索框并输入该字符；
 * - 「/」在非输入焦点时聚焦搜索框。
 * 复杂宿主（如灵动岛剪贴板的多级 Esc 链）可只用两个纯函数 isQuietTypingTarget / shouldToggleQuietPreview。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { QuietListNav, QuietListNavOptions } from './types'

const TYPING_SELECTOR =
  'button, textarea, input, select, [role="menu"], [role="menuitem"], [role="slider"], [role="spinbutton"], [role="combobox"], [role="textbox"], [role="switch"], [contenteditable="true"], [contenteditable=""], [data-quiet-interactive]'

interface ClosestCapable {
  closest?: (selector: string) => unknown
  isContentEditable?: boolean
}

/**
 * 焦点目标是否「自己会消费按键」（按钮、输入框、菜单、可编辑区）。搜索框本身不算：
 * 方向键 / Enter / 空格在搜索框里仍归列表导航。
 */
export function isQuietTypingTarget(target: EventTarget | null, searchInput: HTMLInputElement | null): boolean {
  if (!target || target === searchInput) return false
  const el = target as ClosestCapable
  if (el.isContentEditable) return true
  if (typeof el.closest !== 'function') return false
  return Boolean(el.closest(TYPING_SELECTOR))
}

export interface QuietKeyLike {
  key: string
  code?: string
  target: EventTarget | null
  ctrlKey?: boolean
  altKey?: boolean
  metaKey?: boolean
  shiftKey?: boolean
  keyCode?: number
  nativeEvent?: { isComposing?: boolean }
  isComposing?: boolean
}

export interface QuietPreviewToggleContext {
  searchInput: HTMLInputElement | null
  /** 当前搜索词 */
  query: string
  /** 自上次在搜索框输入后是否按过方向键 */
  navSinceTyping: boolean
  previewOpen: boolean
}

function isComposingKey(event: QuietKeyLike): boolean {
  return Boolean(event.nativeEvent?.isComposing || event.isComposing || event.keyCode === 229)
}

export function isQuietSpaceKey(event: QuietKeyLike): boolean {
  return event.key === ' ' || event.key === 'Spacebar' || event.code === 'Space'
}

/**
 * 这次空格是否应当开合预览：
 * - 不是空格 / 带修饰键 / 输入法组字中 → 否；
 * - 焦点在按钮、输入框、菜单、可编辑区（搜索框除外）→ 否；
 * - 焦点在搜索框、已有搜索词、预览未开且输入后没按过方向键 → 否（空格是在打字）；
 * - 其余 → 是。
 */
export function shouldToggleQuietPreview(event: QuietKeyLike, ctx: QuietPreviewToggleContext): boolean {
  if (!isQuietSpaceKey(event)) return false
  if (event.ctrlKey || event.altKey || event.metaKey) return false
  if (isComposingKey(event)) return false
  if (isQuietTypingTarget(event.target, ctx.searchInput)) return false
  // 焦点在搜索框时空格永远是输入字符（多词检索不被打断）；要开预览先用方向键把焦点移进列表
  if (event.target === ctx.searchInput) {
    return false
  }
  return true
}

/** 焦点是否在列表容器本身或其内部（非按钮等自带交互的控件）。 */
export function isQuietListFocus(target: EventTarget | null, list: HTMLElement | null): boolean {
  if (!target || !list) return false
  const node = target as Node
  if (node !== list && !(typeof list.contains === 'function' && list.contains(node))) return false
  return node === list || !isQuietTypingTarget(target, null)
}

/**
 * 方向键是否归列表导航：焦点在列表容器或其内部、搜索框、预览侧板（.quiet-pv / .quiet-pv-pane）里。
 * 列表外的页签、顶栏按钮等返回 false，方向键保留给它们自己。
 */
export function isQuietNavScope(
  target: EventTarget | null,
  list: HTMLElement | null,
  searchInput: HTMLInputElement | null
): boolean {
  if (!target) return false
  if (target === searchInput || target === list) return true
  const node = target as Node
  if (list && typeof list.contains === 'function' && list.contains(node)) return true
  const el = target as ClosestCapable
  return Boolean(el.closest?.('.quiet-pv, .quiet-pv-pane'))
}

/** 可打印字符（不含空格与修饰组合）。 */
export function isQuietPrintableKey(event: QuietKeyLike): boolean {
  if (event.ctrlKey || event.altKey || event.metaKey) return false
  if (isComposingKey(event)) return false
  return event.key.length === 1 && event.key !== ' ' && event.key !== '/'
}

/** 方向键步进后的下标：到头停住或循环。count 为 0 时返回 0。 */
export function stepQuietIndex(index: number, delta: number, count: number, loop = false): number {
  if (count <= 0) return 0
  const next = index + delta
  if (loop) return ((next % count) + count) % count
  return Math.max(0, Math.min(count - 1, next))
}

export function useQuietListNav(options: QuietListNavOptions): QuietListNav {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const navSinceTypingRef = useRef(false)
  useQuietFocusFallback(optionsRef, Boolean(options.focusFallback))

  const notifyTyping = useCallback(() => {
    navSinceTypingRef.current = false
  }, [])

  const handleKeyDown = useCallback((event: ReactKeyboardEvent<HTMLElement>): boolean => {
    const opts = optionsRef.current
    if (opts.disabled) return false
    if (isComposingKey(event)) return false
    const searchInput = opts.searchRef?.current ?? null
    const target = event.target

    if (event.key === 'Escape') {
      if (opts.previewOpen) {
        event.preventDefault()
        opts.setPreviewOpen(false)
        return true
      }
      if (opts.onEscape?.()) {
        event.preventDefault()
        return true
      }
      return false
    }

    if (event.key === 'Tab' && !event.ctrlKey && !event.altKey && !event.metaKey) {
      if (!opts.onTab) return false
      if (!isQuietListFocus(target, opts.listRef?.current ?? null) || opts.previewOpen) return false
      event.preventDefault()
      opts.onTab(event.shiftKey ? -1 : 1)
      return true
    }

    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && !event.altKey && !event.ctrlKey && !event.metaKey) {
      const el = target as ClosestCapable
      if (el.closest?.('[role="menu"]')) return false
      if (isQuietTypingTarget(target, searchInput) && !el.closest?.('button')) return false
      // 行内展开区、待答块等宿主标记的交互区：方向键留给区内控件
      if (target !== searchInput && el.closest?.('[data-quiet-interactive]')) return false
      const list = opts.listRef?.current ?? null
      // 给了列表容器时，只在焦点位于列表、搜索框或预览侧板里处理方向键；页签等列表外按钮保留原生行为
      if (list && !isQuietNavScope(target, list, searchInput)) return false
      event.preventDefault()
      navSinceTypingRef.current = true
      if (opts.count <= 0) return true
      const next = stepQuietIndex(opts.index, event.key === 'ArrowDown' ? 1 : -1, opts.count, opts.loop)
      if (next !== opts.index) {
        opts.setIndex(next)
        opts.onIndexChangeByKey?.(next)
      }
      // 从搜索框或列表内的行按钮（预览钮等）按方向键后焦点交给列表容器，紧接着的 Enter 激活新选中行
      if (list && target !== list && (target === searchInput || (el.closest?.('button') && list.contains(target as Node)))) {
        list.focus({ preventScroll: true })
      }
      return true
    }

    if (
      shouldToggleQuietPreview(event, {
        searchInput,
        query: opts.query ?? '',
        navSinceTyping: navSinceTypingRef.current,
        previewOpen: opts.previewOpen
      })
    ) {
      if (opts.count <= 0) return false
      event.preventDefault()
      opts.setPreviewOpen(!opts.previewOpen)
      return true
    }

    if (event.key === 'Enter') {
      if (target !== searchInput && isQuietTypingTarget(target, searchInput)) return false
      if (opts.count <= 0) return false
      if (opts.canActivate && !opts.canActivate(opts.index)) return false
      event.preventDefault()
      opts.onActivate(opts.index, event)
      return true
    }

    if (isQuietPrintableKey(event) && searchInput && isQuietListFocus(target, opts.listRef?.current ?? null)) {
      // 不 preventDefault：keydown 期间换焦点，字符会落进搜索框
      searchInput.focus()
      return true
    }

    if (event.key === '/' && !event.ctrlKey && !event.altKey && !event.metaKey && searchInput) {
      if (target === searchInput || isQuietTypingTarget(target, searchInput)) return false
      event.preventDefault()
      searchInput.focus()
      return true
    }

    return false
  }, [])

  return useMemo(() => ({ handleKeyDown, notifyTyping }), [handleKeyDown, notifyTyping])
}

/** 焦点兜底：焦点从宿主根落到 body 时，下一帧还给列表（无行时还给搜索框）。 */
function useQuietFocusFallback(optionsRef: { current: QuietListNavOptions }, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return undefined
    let raf = 0
    const restore = () => {
      raf = 0
      const opts = optionsRef.current
      const fb = opts.focusFallback
      if (!fb || opts.disabled) return
      const ae = document.activeElement
      if (ae && ae !== document.body && ae !== document.documentElement) return
      if (fb.isBlocked?.()) return
      const target = (opts.count > 0 ? opts.listRef?.current : opts.searchRef?.current) ?? opts.listRef?.current ?? opts.searchRef?.current
      target?.focus({ preventScroll: true })
    }
    const onFocusOut = (event: FocusEvent) => {
      const root = optionsRef.current.focusFallback?.rootRef.current
      if (!root || !(event.target instanceof Node) || !root.contains(event.target)) return
      if (raf) cancelAnimationFrame(raf)
      raf = requestAnimationFrame(restore)
    }
    document.addEventListener('focusout', onFocusOut)
    return () => {
      document.removeEventListener('focusout', onFocusOut)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [enabled, optionsRef])
}

export default useQuietListNav
