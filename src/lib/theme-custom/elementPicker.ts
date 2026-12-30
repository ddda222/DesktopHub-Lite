/**
 * 跨窗口「点选元素吸管（Element Picker）」运行时。
 *
 * 性能与洁净约束：
 * - 未激活时 0 个 pointer/mouse/key 事件监听、0 个高亮 DOM 节点、0 个 rAF；
 * - 激活后任意窗口悬停实时框选最近 `[data-dhl-part]`（无则回退简洁语义类名）；
 * - 左键点击拦截原默认动作，提取窗口 ID、语义字典说明、精确选择器与当前关键计算样式快照，
 *   生成外部 AI 一眼秒懂的 CSS 骨架并写入剪贴板、回传设置窗，同时立即广播全窗自动退出清理；
 * - 按 `Escape` 或右键随时取消退出拾取态。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'
import { copyThemeTextToClipboard } from './aiThemeKit'
import { getPartMeta, getWindowMeta } from './semanticCatalog'

export const DHL_CSS_PICKER_STATE_EVENT = 'dhl-css-picker-state'
export const DHL_CSS_PICKER_RESULT_EVENT = 'dhl-css-picker-result'

export interface ElementPickerStatePayload {
  active: boolean
  senderWindow?: string
}

export interface ElementPickerStyleSnapshot {
  backgroundColor?: string
  color?: string
  border?: string
  borderRadius?: string
  boxShadow?: string
  fontSize?: string
  padding?: string
}

export interface ElementPickerResult {
  windowId: string
  windowLabel: string
  part: string | null
  label: string
  description: string
  selector: string
  styles: ElementPickerStyleSnapshot
  snippet: string
  copied: boolean
  pickedAt: number
}

const TAILWIND_NOISE_RE =
  /^(?:!?(?:flex|inline-flex|grid|block|inline-block|hidden|relative|absolute|fixed|sticky|inset|top|right|bottom|left|z-|w-|h-|min-|max-|p-|px-|py-|pt-|pr-|pb-|pl-|m-|mx-|my-|mt-|mr-|mb-|ml-|gap-|space-|text-|font-|leading-|tracking-|bg-|border-|rounded-|shadow-|opacity-|overflow-|items-|justify-|content-|self-|place-|shrink|grow|flex-|basis-|cursor-|select-|pointer-events-|transition|duration-|ease-|hover:|focus:|active:|disabled:|dark:|before:|after:|group|tabular-nums|truncate|whitespace-|break-|box-border|antialiased|sr-only|col-|row-))/

let pickerActive = false
let pickerInitialized = false
let highlightEl: HTMLDivElement | null = null
let tooltipEl: HTMLDivElement | null = null
let hoverRafId = 0
let lastPointerEvent: PointerEvent | null = null
let activeDoc: Document | null = null
let activeWin: Window | null = null
let listenersBound = false

const stateListeners = new Set<(active: boolean) => void>()
const resultListeners = new Set<(result: ElementPickerResult) => void>()

function notifyState(active: boolean): void {
  for (const fn of stateListeners) {
    try {
      fn(active)
    } catch {
      // 隔离单个监听器异常
    }
  }
}

function notifyResult(result: ElementPickerResult): void {
  for (const fn of resultListeners) {
    try {
      fn(result)
    } catch {
      // 隔离单个监听器异常
    }
  }
}

function isPickerOverlayNode(el: Element | null): boolean {
  if (!el) return false
  if (el.getAttribute('data-dhl-picker-overlay') === 'true') return true
  return typeof el.closest === 'function' && Boolean(el.closest('[data-dhl-picker-overlay="true"]'))
}

function pickCleanSemanticClass(el: Element): string | null {
  const raw = el.getAttribute('class')
  if (!raw) return null
  const tokens = raw.split(/\s+/).filter(Boolean)
  for (const token of tokens) {
    if (token.includes('[') || token.includes(']') || token.includes(':')) continue
    if (TAILWIND_NOISE_RE.test(token)) continue
    if (/^[a-zA-Z_-][a-zA-Z0-9_-]{2,}$/.test(token)) return token
  }
  return null
}

/** 从悬停/点击节点向上定位最近的 `[data-dhl-part]`，无则回退到最简洁语义选择器。 */
export function resolvePickerTarget(rawTarget: EventTarget | null): {
  element: Element
  part: string | null
  fallbackSelector: string
} | null {
  if (!rawTarget || typeof (rawTarget as Element).getAttribute !== 'function') return null
  const start = rawTarget as Element
  if (isPickerOverlayNode(start)) return null

  const withPart =
    typeof start.closest === 'function' ? start.closest('[data-dhl-part]') : null
  if (withPart && !isPickerOverlayNode(withPart)) {
    const part = withPart.getAttribute('data-dhl-part')
    if (part) {
      return {
        element: withPart,
        part,
        fallbackSelector: `[data-dhl-part="${part}"]`,
      }
    }
  }

  let cur: Element | null = start
  while (cur) {
    if (isPickerOverlayNode(cur)) break
    const id = cur.getAttribute('id')
    if (id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(id) && id !== 'app' && id !== 'root') {
      return { element: cur, part: null, fallbackSelector: `#${id}` }
    }
    const semClass = pickCleanSemanticClass(cur)
    if (semClass) {
      return { element: cur, part: null, fallbackSelector: `.${semClass}` }
    }
    cur = cur.parentElement
  }

  const tag = (start.tagName || 'div').toLowerCase()
  return { element: start, part: null, fallbackSelector: tag }
}

/** 根据拾取到的元素元数据与计算样式快照，生成适合直接给外部 AI 阅读的 CSS 骨架。 */
export function buildPickerCssSnippet(input: {
  windowId: string
  windowLabel: string
  part: string | null
  label: string
  description: string
  selector: string
  styles: ElementPickerStyleSnapshot
  caution?: string
}): string {
  const lines: string[] = [
    `/* 拾取部位：${input.label}${input.part ? `（data-dhl-part="${input.part}"）` : ''}`,
    ` * 所属窗口：${input.windowLabel}（${input.windowId}）`,
    ` * 语义说明：${input.description}`,
  ]
  if (input.caution) {
    lines.push(` * 避坑提醒：${input.caution}`)
  }
  lines.push(` */`)
  lines.push(`${input.selector} {`)
  const entries: Array<[string, string | undefined]> = [
    ['background-color', input.styles.backgroundColor],
    ['color', input.styles.color],
    ['border', input.styles.border],
    ['border-radius', input.styles.borderRadius],
    ['box-shadow', input.styles.boxShadow],
    ['font-size', input.styles.fontSize],
    ['padding', input.styles.padding],
  ]
  let wroteAny = false
  for (const [prop, val] of entries) {
    if (val && val !== 'none' && val !== '0px') {
      lines.push(`  /* 当前值：${prop}: ${val}; */`)
      wroteAny = true
    }
  }
  if (!wroteAny) {
    lines.push('  /* 在此填写自定义 CSS 属性 */')
  }
  lines.push('}')
  return lines.join('\n')
}

function readStyleSnapshot(win: Window | null, el: Element): ElementPickerStyleSnapshot {
  if (!win || typeof win.getComputedStyle !== 'function') return {}
  try {
    const cs = win.getComputedStyle(el)
    return {
      backgroundColor: cs.getPropertyValue('background-color').trim() || undefined,
      color: cs.getPropertyValue('color').trim() || undefined,
      border: cs.getPropertyValue('border').trim() || undefined,
      borderRadius: cs.getPropertyValue('border-radius').trim() || undefined,
      boxShadow: cs.getPropertyValue('box-shadow').trim() || undefined,
      fontSize: cs.getPropertyValue('font-size').trim() || undefined,
      padding: cs.getPropertyValue('padding').trim() || undefined,
    }
  } catch {
    return {}
  }
}

function resolveWindowIdFromDoc(doc: Document): string {
  return doc.documentElement?.dataset?.dhlWindow || doc.documentElement?.dataset?.shell || 'bar'
}

function ensureOverlayNodes(doc: Document): void {
  if (!doc.body) return
  if (!highlightEl) {
    const box = doc.createElement('div')
    box.setAttribute('data-dhl-picker-overlay', 'true')
    box.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483646;display:none;box-sizing:border-box;border:1.5px dashed #f5c97b;background:rgba(245,201,123,0.12);border-radius:6px;box-shadow:0 0 0 1px rgba(18,18,22,0.85);'
    doc.body.appendChild(box)
    highlightEl = box
  }
  if (!tooltipEl) {
    const tip = doc.createElement('div')
    tip.setAttribute('data-dhl-picker-overlay', 'true')
    tip.style.cssText =
      'position:fixed;pointer-events:none;z-index:2147483647;display:none;padding:3px 8px;border-radius:6px;background:#18181b;color:#f8fafc;border:1px solid rgba(245,201,123,0.82);font-size:11px;font-weight:600;font-family:"Segoe UI",system-ui,sans-serif;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,0.5);'
    doc.body.appendChild(tip)
    tooltipEl = tip
  }
}

function removeOverlayNodes(): void {
  if (hoverRafId && activeWin && typeof activeWin.cancelAnimationFrame === 'function') {
    activeWin.cancelAnimationFrame(hoverRafId)
    hoverRafId = 0
  }
  lastPointerEvent = null
  if (highlightEl?.parentNode) highlightEl.parentNode.removeChild(highlightEl)
  if (tooltipEl?.parentNode) tooltipEl.parentNode.removeChild(tooltipEl)
  highlightEl = null
  tooltipEl = null
}

function paintHighlight(doc: Document, win: Window, target: Element, part: string | null, fallbackSelector: string): void {
  ensureOverlayNodes(doc)
  if (!highlightEl || !tooltipEl) return
  if (typeof target.getBoundingClientRect !== 'function') return
  const rect = target.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) {
    highlightEl.style.display = 'none'
    tooltipEl.style.display = 'none'
    return
  }
  const partMeta = getPartMeta(part)
  const labelText = partMeta ? `${partMeta.label} · [data-dhl-part="${partMeta.part}"]` : `元素 · ${fallbackSelector}`

  highlightEl.style.display = 'block'
  highlightEl.style.left = `${Math.round(rect.left)}px`
  highlightEl.style.top = `${Math.round(rect.top)}px`
  highlightEl.style.width = `${Math.round(rect.width)}px`
  highlightEl.style.height = `${Math.round(rect.height)}px`

  tooltipEl.textContent = labelText
  tooltipEl.style.display = 'block'
  const vw = win.innerWidth || 1280
  const vh = win.innerHeight || 720
  const preferredTop = rect.top >= 28 ? rect.top - 26 : Math.min(vh - 28, rect.bottom + 6)
  const preferredLeft = Math.max(6, Math.min(vw - 260, rect.left))
  tooltipEl.style.top = `${Math.round(preferredTop)}px`
  tooltipEl.style.left = `${Math.round(preferredLeft)}px`
}

function handlePointerMove(event: Event): void {
  if (!pickerActive || !activeDoc || !activeWin) return
  lastPointerEvent = event as PointerEvent
  if (hoverRafId) return
  const run = () => {
    hoverRafId = 0
    if (!pickerActive || !activeDoc || !activeWin || !lastPointerEvent) return
    const ev = lastPointerEvent
    const resolved = resolvePickerTarget(ev.target)
    if (!resolved) {
      if (highlightEl) highlightEl.style.display = 'none'
      if (tooltipEl) tooltipEl.style.display = 'none'
      return
    }
    paintHighlight(activeDoc, activeWin, resolved.element, resolved.part, resolved.fallbackSelector)
  }
  if (typeof activeWin.requestAnimationFrame === 'function') {
    hoverRafId = activeWin.requestAnimationFrame(run)
  } else {
    run()
  }
}

function interceptAndPick(event: Event): void {
  if (!pickerActive || !activeDoc) return
  const pe = event as MouseEvent
  if (pe.button === 2) {
    event.preventDefault()
    event.stopPropagation()
    ;(event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.()
    setElementPickerActive(false)
    return
  }
  if (event.type === 'pointerdown') {
    // 阻断原按钮的按下/拖拽/焦点行为，真正拾取留到 click 阶段并立即退出
    event.preventDefault()
    event.stopPropagation()
    ;(event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.()
    return
  }

  event.preventDefault()
  event.stopPropagation()
  ;(event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.()

  const resolved = resolvePickerTarget(event.target)
  if (!resolved) {
    setElementPickerActive(false)
    return
  }

  const windowId = resolveWindowIdFromDoc(activeDoc)
  const winMeta = getWindowMeta(windowId)
  const partMeta = getPartMeta(resolved.part)
  const selector = partMeta
    ? partMeta.selector
    : `html[data-theme="custom"][data-dhl-window="${windowId}"] ${resolved.fallbackSelector}`
  const label = partMeta?.label ?? resolved.fallbackSelector
  const description = partMeta?.description ?? `未登记的临时元素（${resolved.fallbackSelector}）`
  const styles = readStyleSnapshot(activeWin, resolved.element)
  const snippet = buildPickerCssSnippet({
    windowId,
    windowLabel: winMeta?.label ?? windowId,
    part: resolved.part,
    label,
    description,
    selector,
    styles,
    caution: partMeta?.caution,
  })

  void copyThemeTextToClipboard(snippet).then((copied) => {
    const result: ElementPickerResult = {
      windowId,
      windowLabel: winMeta?.label ?? windowId,
      part: resolved.part,
      label,
      description,
      selector,
      styles,
      snippet,
      copied,
      pickedAt: Date.now(),
    }
    notifyResult(result)
    void emitHost(DHL_CSS_PICKER_RESULT_EVENT, result).catch(() => {})
  })

  setElementPickerActive(false)
}

function handleContextMenu(event: Event): void {
  if (!pickerActive) return
  event.preventDefault()
  event.stopPropagation()
  ;(event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.()
  setElementPickerActive(false)
}

function handleKeyDown(event: Event): void {
  if (!pickerActive) return
  const ke = event as KeyboardEvent
  if (ke.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    ;(event as Event & { stopImmediatePropagation?: () => void }).stopImmediatePropagation?.()
    setElementPickerActive(false)
  }
}

function attachListeners(doc: Document): void {
  if (listenersBound) return
  listenersBound = true
  doc.addEventListener('pointermove', handlePointerMove, true)
  doc.addEventListener('pointerdown', interceptAndPick, true)
  doc.addEventListener('click', interceptAndPick, true)
  doc.addEventListener('contextmenu', handleContextMenu, true)
  doc.addEventListener('keydown', handleKeyDown, true)
}

function detachListeners(doc: Document | null): void {
  if (!listenersBound || !doc) {
    listenersBound = false
    return
  }
  listenersBound = false
  doc.removeEventListener('pointermove', handlePointerMove, true)
  doc.removeEventListener('pointerdown', interceptAndPick, true)
  doc.removeEventListener('click', interceptAndPick, true)
  doc.removeEventListener('contextmenu', handleContextMenu, true)
  doc.removeEventListener('keydown', handleKeyDown, true)
}

function applyLocalPickerState(active: boolean, doc?: Document | null, win?: Window | null): void {
  const targetDoc = doc ?? activeDoc ?? (typeof document !== 'undefined' ? document : null)
  const targetWin = win ?? activeWin ?? (typeof window !== 'undefined' ? window : null)
  activeDoc = targetDoc
  activeWin = targetWin
  if (pickerActive === active) return
  pickerActive = active
  if (active && targetDoc) {
    ensureOverlayNodes(targetDoc)
    attachListeners(targetDoc)
  } else {
    detachListeners(targetDoc)
    removeOverlayNodes()
  }
  notifyState(active)
}

/** 查询当前窗口是否处于点选元素吸管激活态。 */
export function isElementPickerActive(): boolean {
  return pickerActive
}

/** 开启或关闭全软件所有窗口的元素点选吸管态。 */
export function setElementPickerActive(active: boolean, broadcast = true): void {
  // 发起拾取的窗口（通常是设置窗）必须先挂上结果监听，才能收到其它窗口回传的拾取结果
  if (!pickerInitialized) initElementPicker()
  applyLocalPickerState(active)
  if (broadcast && typeof window !== 'undefined') {
    const payload: ElementPickerStatePayload = {
      active,
      senderWindow: typeof document !== 'undefined' ? document.documentElement?.dataset?.dhlWindow : undefined,
    }
    void emitHost(DHL_CSS_PICKER_STATE_EVENT, payload).catch(() => {})
  }
}

/** 订阅拾取态激活/退出变化。 */
export function subscribeElementPickerState(listener: (active: boolean) => void): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

/** 订阅元素拾取结果（设置窗用于展示「已复制」行内提示与一键插入）。 */
export function subscribeElementPickerResult(listener: (result: ElementPickerResult) => void): () => void {
  resultListeners.add(listener)
  return () => {
    resultListeners.delete(listener)
  }
}

/**
 * 初始化跨窗口点选吸管监听（每个窗口调用一次）。
 * 未激活态下绝不挂载任何 pointer/mouse/key 监听或 DOM 节点，静息零开销。
 */
export function initElementPicker(doc?: Document | null, win?: Window | null): void {
  activeDoc = doc ?? (typeof document !== 'undefined' ? document : null)
  activeWin = win ?? (typeof window !== 'undefined' ? window : null)
  if (pickerInitialized) return
  pickerInitialized = true

  void listenHost<ElementPickerStatePayload>(DHL_CSS_PICKER_STATE_EVENT, (payload) => {
    applyLocalPickerState(Boolean(payload?.active))
  }).catch(() => {})

  void listenHost<ElementPickerResult>(DHL_CSS_PICKER_RESULT_EVENT, (result) => {
    if (result && typeof result === 'object' && typeof result.selector === 'string') {
      notifyResult(result)
    }
  }).catch(() => {})
}
