/**
 * WebView2 全窗口输入安全守卫：
 * - 捕获阶段拦截非可编辑区域的浏览器默认右键菜单（不调 stopPropagation，保留所有合法业务右键菜单）；
 * - 冒泡阶段拦截非 Dev 模式下会导致白屏重载、打印、另存为、浏览器历史前进/后退等误触快捷键；
 * - 严格放行真正可编辑文本框（textarea / 文本类 input / contenteditable）的原生编辑右键菜单。
 */

export interface EditableNodeLike {
  nodeType?: number
  tagName?: string
  type?: string
  disabled?: boolean
  readOnly?: boolean
  isContentEditable?: boolean
  parentElement?: EditableNodeLike | null
  getAttribute?: (name: string) => string | null
  closest?: (selector: string) => EditableNodeLike | null
}

export interface KeyboardEventLike {
  key?: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  target?: EventTarget | null
}

export interface WebviewGuardOptions {
  /** 开发模式下允许 F5 / Ctrl+R 刷新页面，生产包默认禁用防误触白屏重载。 */
  allowDevReload?: boolean
}

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'url',
  'tel',
  'email',
  'password',
  'number',
])

const CONTENT_EDITABLE_SELECTOR =
  '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], [contenteditable="false"]'

const installedWindows = new WeakSet<Window>()

function asElementLike(target: EventTarget | null | undefined): EditableNodeLike | null {
  if (!target || typeof target !== 'object') return null
  const node = target as EditableNodeLike
  if (typeof node.tagName === 'string' && node.tagName.length > 0) {
    return node
  }
  if (node.parentElement && typeof node.parentElement.tagName === 'string') {
    return node.parentElement
  }
  return null
}

/**
 * 判断事件目标是否属于真正可编辑的文本输入控件（精确放行原生复制/粘贴/剪切右键菜单）。
 * 明确排除 checkbox / radio / range / button / file / color / hidden / select 以及 disabled / readOnly 控件。
 */
export function isTextEditableTarget(target: EventTarget | null | undefined): boolean {
  const el = asElementLike(target)
  if (!el) return false

  const tag = (el.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA') {
    return !el.disabled && !el.readOnly
  }
  if (tag === 'INPUT') {
    if (el.disabled || el.readOnly) return false
    const inputType = String(el.type ?? el.getAttribute?.('type') ?? 'text').toLowerCase()
    return TEXT_INPUT_TYPES.has(inputType)
  }

  if (el.isContentEditable === true) {
    return true
  }

  if (typeof el.closest === 'function') {
    const editableHost = el.closest(CONTENT_EDITABLE_SELECTOR)
    if (editableHost) {
      const attr = String(editableHost.getAttribute?.('contenteditable') ?? '').toLowerCase()
      return attr !== 'false'
    }
  }

  const selfAttr = el.getAttribute?.('contenteditable')
  if (selfAttr !== null && selfAttr !== undefined) {
    const lowered = String(selfAttr).toLowerCase()
    return lowered === '' || lowered === 'true' || lowered === 'plaintext-only'
  }

  return false
}

/** 是否应拦截浏览器默认右键菜单：仅对可编辑文本输入区放行，其余区域一律拦截。 */
export function shouldBlockContextMenu(target: EventTarget | null | undefined): boolean {
  return !isTextEditableTarget(target)
}

/** 是否应拦截容易误触的 WebView2 浏览器级快捷键（仅调 preventDefault，不影响业务快捷键处理）。 */
export function shouldBlockBrowserShortcut(
  event: KeyboardEventLike,
  options?: WebviewGuardOptions
): boolean {
  const key = event.key || ''
  const lower = key.toLowerCase()
  const mod = Boolean(event.ctrlKey || event.metaKey)

  if (key === 'ContextMenu' || (Boolean(event.shiftKey) && key === 'F10')) {
    return !isTextEditableTarget(event.target ?? null)
  }
  if (key === 'BrowserBack' || key === 'BrowserForward' || key === 'BrowserRefresh') {
    return true
  }
  if (event.altKey && !mod && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    return true
  }
  if (mod && !event.altKey && (lower === 'p' || lower === 's')) {
    return true
  }
  if (!options?.allowDevReload && (key === 'F5' || (mod && !event.altKey && lower === 'r'))) {
    return true
  }
  return false
}

/**
 * 在当前窗口挂载幂等的 WebView2 输入守卫：
 * - `contextmenu` 注册在捕获阶段且绝不调 `stopPropagation()`，保证所有自定义业务右键菜单正常工作；
 * - `keydown` 注册在冒泡阶段且仅调 `preventDefault()`，保证不干扰业务快捷键。
 */
export function installWebviewInputGuards(
  win?: Window,
  options?: WebviewGuardOptions
): () => void {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined)
  if (!targetWin || installedWindows.has(targetWin)) {
    return () => {}
  }
  installedWindows.add(targetWin)

  const onContextMenu = (event: MouseEvent) => {
    if (shouldBlockContextMenu(event.target)) {
      event.preventDefault()
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (shouldBlockBrowserShortcut(event, options)) {
      event.preventDefault()
    }
  }

  targetWin.addEventListener('contextmenu', onContextMenu, true)
  targetWin.addEventListener('keydown', onKeyDown, false)

  return () => {
    targetWin.removeEventListener('contextmenu', onContextMenu, true)
    targetWin.removeEventListener('keydown', onKeyDown, false)
    installedWindows.delete(targetWin)
  }
}
