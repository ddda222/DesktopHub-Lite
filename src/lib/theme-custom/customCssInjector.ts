/**
 * 原生自定义 CSS 实时热注入引擎与防写坏安全护盾。
 *
 * 设计原则：
 * - 每个窗口维护唯一 `<style id="dhl-custom-user-css">` 挂载于 `document.head` 末尾；
 * - 紧随其后挂载不可覆盖护盾 `<style id="dhl-custom-css-safeguard">`，保障 `[data-dhl-safe-guard="true"]`
 *   及设置窗祖先链始终可见、可点击，杜绝 `* { display: none !important; }` 把软件玩废锁死；
 * - 拦截外部远程 `@import`（防网络阻塞/外泄），其余合法 CSS 特性 100% 放行；
 * - 仅在 `custom` 主题且开关开启、编译内容非空时注入，切换其他内置主题瞬间清空卸载。
 */
import {
  MAX_CUSTOM_CSS_TOTAL_CHARS,
  type ThemeCustomCssConfig,
} from '@/lib/themeCustomV3'

export const CUSTOM_CSS_STYLE_ID = 'dhl-custom-user-css'
export const CUSTOM_CSS_SAFEGUARD_ID = 'dhl-custom-css-safeguard'

export interface CustomCssIssue {
  level: 'error' | 'warning'
  code: 'unclosed-comment' | 'unclosed-quote' | 'unbalanced-braces' | 'blocked-import' | 'too-large'
  message: string
}

export interface CustomCssValidationResult {
  valid: boolean
  issues: CustomCssIssue[]
  blockedImportCount: number
}

export interface SanitizedCssResult {
  css: string
  blockedImportCount: number
}

export interface CompiledCustomCssResult {
  css: string
  blockedImportCount: number
}

/**
 * 防写坏绝对安全护盾 CSS：
 * 永远挂载在 `#dhl-custom-user-css` 之后，高优先级保护紧急停用栏、恢复默认按钮与设置窗祖先交互链。
 */
export const CUSTOM_CSS_SAFEGUARD_CSS = `/* DesktopHub-Lite 防写坏安全护盾：禁止被用户 CSS 隐藏或禁用交互 */
html:has([data-dhl-safe-guard="true"]),
body:has([data-dhl-safe-guard="true"]),
#app:has([data-dhl-safe-guard="true"]) {
  display: block !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
}
.settings-ui:has([data-dhl-safe-guard="true"]),
.settings-ui .win:has([data-dhl-safe-guard="true"]),
.settings-ui .win > .liquid-surface:has([data-dhl-safe-guard="true"]) {
  display: grid !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
}
.settings-ui .main:has([data-dhl-safe-guard="true"]),
[data-dhl-safe-guard-chain="true"]:has([data-dhl-safe-guard="true"]) {
  display: flex !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
}
.settings-ui .content:has([data-dhl-safe-guard="true"]) {
  display: block !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
}
[data-dhl-safe-guard="true"] {
  display: flex !important;
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
  position: relative !important;
  z-index: 2147483640 !important;
  min-height: 36px !important;
  background: #18181b !important;
  color: #f8fafc !important;
  border: 1px solid rgba(248, 250, 252, 0.72) !important;
}
[data-dhl-safe-guard="true"] :is(button, [role="switch"], span, svg),
[data-theme-reset-safe="1"] {
  visibility: visible !important;
  opacity: 1 !important;
  pointer-events: auto !important;
}
[data-dhl-safe-guard="true"] [data-dhl-emergency-disable="true"],
[data-theme-reset-safe="1"] {
  display: inline-flex !important;
  background: #18181b !important;
  color: #f8fafc !important;
  border: 1px solid rgba(248, 250, 252, 0.78) !important;
  box-shadow: 0 0 0 1px rgba(9, 9, 11, 0.8), 0 1px 4px rgba(0, 0, 0, 0.4) !important;
  filter: none !important;
  transform: none !important;
  clip-path: none !important;
}
/* 贴顶刘海几何护盾：严禁外部 CSS 给外层矩形画边框/阴影，防止耳朵外侧出现竖线与底沿亮缝 */
html[data-theme="custom"] .island.shape-notch,
html[data-theme="custom"] [data-dhl-part="island-shell"][data-shape="notch"] {
  background: transparent !important;
  background-image: none !important;
  border: 0 !important;
  outline: none !important;
  box-shadow: none !important;
  border-radius: 0 !important;
}
/* 复合搜索框内层输入框透明护盾：高权重锁死，杜绝外圆胶囊内部套直角方框或绿框 */
:root:root #app :is(.lg-glass-input, .lg-glass-trough, .clip-popup-search, .ql-sheet-search-box, [data-dhl-part="input"]) :is(input, textarea, select, input.dhl-bare-input),
:root:root #app :is(.lg-glass-input, .lg-glass-trough, .clip-popup-search, .ql-sheet-search-box, [data-dhl-part="input"]) :is(input, textarea, select, input.dhl-bare-input):is(:hover, :focus, :focus-visible, :active) {
  appearance: none !important;
  -webkit-appearance: none !important;
  border: 0 !important;
  border-width: 0 !important;
  outline: none !important;
  outline-offset: 0 !important;
  box-shadow: none !important;
  background: transparent !important;
  background-color: transparent !important;
  background-image: none !important;
  border-radius: 0 !important;
}
/* 独立透明副窗根容器透明护盾：严禁外部 CSS 给透明窗根层涂实底或加外扩阴影导致矩形切齐灰方底 */
html, body, #app,
html[data-theme="custom"] :is(.clip-popup-root, .sticky-win-root, .settings-ui.is-standalone, .translation-window, .ql-window-root, .imgprev-root, .pin-root, .pop-root, .alttab-switcher-root) {
  background: transparent !important;
  background-image: none !important;
  box-shadow: none !important;
}
/* Alt+Tab 外层透视容器透明护盾：仅允许内部圆角画框描边与阴影，杜绝直角外框穿帮 */
html[data-theme="custom"] .alttab-switcher-root :is(.alttab-cf-card, .alttab-sp-item) {
  background: transparent !important;
  border: 0 !important;
  outline: none !important;
  box-shadow: none !important;
}`

const REMOTE_IMPORT_RE =
  /@import\s+(?:url\(\s*(?:"(?:https?:|ftp:|wss?:)?\/\/[^"]*"|'(?:https?:|ftp:|wss?:)?\/\/[^']*'|[^)"']*(?:https?:|ftp:|wss?:)?\/\/[^)"']*)\s*\)|"(?:https?:|ftp:|wss?:)?\/\/[^"]*"|'(?:https?:|ftp:|wss?:)?\/\/[^']*')[^;]*;?/gi

function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * 过滤拦截外部远程 `@import`（防止外部网络阻塞、字体泄露或挂起渲染），
 * 100% 放行其余合法 CSS 规则（变量覆写、@keyframes、backdrop-filter、clip-path、corner-shape 等）。
 * 注释中的说明性 `@import` 不会被误判为实际规则。
 */
export function sanitizeCustomCss(css: string): SanitizedCssResult {
  if (!css) return { css: '', blockedImportCount: 0 }
  let blockedImportCount = 0
  let out = ''
  let i = 0
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end < 0) {
        out += css.slice(i)
        break
      }
      out += css.slice(i, end + 2)
      i = end + 2
      continue
    }
    const nextComment = css.indexOf('/*', i)
    const chunk = nextComment < 0 ? css.slice(i) : css.slice(i, nextComment)
    out += chunk.replace(REMOTE_IMPORT_RE, () => {
      blockedImportCount += 1
      return '/* [已拦截外部 @import] */'
    })
    if (nextComment < 0) break
    i = nextComment
  }
  return { css: out, blockedImportCount }
}

/** 统计未处于注释内的远程 @import（与 sanitizeCustomCss 同口径）。 */
export function countBlockedImports(css: string): number {
  return sanitizeCustomCss(stripCssComments(css)).blockedImportCount
}

/**
 * 轻量 CSS 语法体检：逐字符识别注释、引号字符串与转义字符，
 * 检测花括号/注释/引号不闭合、远程 `@import` 与体积提醒。
 */
export function validateCustomCss(css: string): CustomCssValidationResult {
  const issues: CustomCssIssue[] = []
  const source = typeof css === 'string' ? css : ''
  const { blockedImportCount } = sanitizeCustomCss(source)

  let inComment = false
  let quote: '"' | "'" | null = null
  let braceDepth = 0
  let unbalanced = false

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]
    const next = source[i + 1]

    if (inComment) {
      if (ch === '*' && next === '/') {
        inComment = false
        i += 1
      }
      continue
    }

    if (quote) {
      if (ch === '\\') {
        i += 1
        continue
      }
      if (ch === quote) {
        quote = null
      }
      continue
    }

    if (ch === '/' && next === '*') {
      inComment = true
      i += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (ch === '{') {
      braceDepth += 1
      continue
    }
    if (ch === '}') {
      braceDepth -= 1
      if (braceDepth < 0) {
        unbalanced = true
        braceDepth = 0
      }
    }
  }

  if (inComment) {
    issues.push({
      level: 'error',
      code: 'unclosed-comment',
      message: '存在未闭合的注释 /* … */',
    })
  }
  if (quote) {
    issues.push({
      level: 'error',
      code: 'unclosed-quote',
      message: `存在未闭合的引号（${quote}）`,
    })
  }
  if (unbalanced || braceDepth !== 0) {
    issues.push({
      level: 'error',
      code: 'unbalanced-braces',
      message: '存在未闭合或多余的花括号 { }',
    })
  }
  if (blockedImportCount > 0) {
    issues.push({
      level: 'warning',
      code: 'blocked-import',
      message: `已拦截 ${blockedImportCount} 条外部远程 @import（仅允许本地 CSS）`,
    })
  }
  if (source.length > MAX_CUSTOM_CSS_TOTAL_CHARS) {
    issues.push({
      level: 'warning',
      code: 'too-large',
      message: `样式总长度超过 ${MAX_CUSTOM_CSS_TOTAL_CHARS} 字符，可能影响保存`,
    })
  }

  return {
    valid: !issues.some((it) => it.level === 'error'),
    issues,
    blockedImportCount,
  }
}

function escapeCommentTitle(raw: string): string {
  return raw.replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ').trim()
}

/** 拼接主 CSS 与已启用的全部片段（每段附注释头并拦截远程 `@import`）。 */
export function compileCustomCss(config: ThemeCustomCssConfig | null | undefined): CompiledCustomCssResult {
  if (!config || !config.enabled) {
    return { css: '', blockedImportCount: 0 }
  }
  const blocks: string[] = []
  let blockedImportCount = 0

  if (typeof config.css === 'string' && config.css.trim()) {
    const res = sanitizeCustomCss(config.css)
    blockedImportCount += res.blockedImportCount
    blocks.push(`/* === 自定义 CSS（主样式） === */\n${res.css}`)
  }

  if (Array.isArray(config.snippets)) {
    for (const snippet of config.snippets) {
      if (!snippet || !snippet.enabled || typeof snippet.css !== 'string' || !snippet.css.trim()) {
        continue
      }
      const res = sanitizeCustomCss(snippet.css)
      blockedImportCount += res.blockedImportCount
      const safeName = escapeCommentTitle(snippet.name || snippet.id || '未命名片段')
      blocks.push(`/* === 片段：${safeName} === */\n${res.css}`)
    }
  }

  return {
    css: blocks.join('\n\n'),
    blockedImportCount,
  }
}

function removeStyleNode(doc: Document, id: string): void {
  const existing = doc.getElementById?.(id)
  if (!existing) return
  existing.textContent = ''
  existing.parentNode?.removeChild?.(existing)
}

function ensureStyleAtHeadEnd(doc: Document, head: HTMLElement, id: string, cssText: string): HTMLStyleElement {
  let node = doc.getElementById?.(id) as HTMLStyleElement | null
  if (!node) {
    node = doc.createElement('style')
    node.id = id
    node.setAttribute('data-dhl-injected', 'true')
    head.appendChild(node)
  } else if (head.lastElementChild !== node) {
    // 始终保持位于 document.head 末尾以取得最高级联优先级
    head.appendChild(node)
  }
  if (node.textContent !== cssText) {
    node.textContent = cssText
  }
  return node
}

/**
 * 将自定义 CSS 与防写坏安全护盾同步至当前窗口的 `document.head` 末尾。
 * - 非 `custom` 主题、关闭总开关或编译内容为空时立即清空并移除两个 `<style>` 节点，0 残留。
 * - 兼容 Node 单测中的精简 mock Document（无 `head` / `createElement` 时安全返回）。
 */
export function syncCustomCssInjection(
  activeForCustomTheme: boolean,
  config: ThemeCustomCssConfig | null | undefined,
  doc?: Document | null
): CompiledCustomCssResult {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null)
  const compiled = activeForCustomTheme ? compileCustomCss(config) : { css: '', blockedImportCount: 0 }
  if (!targetDoc || !targetDoc.head || typeof targetDoc.createElement !== 'function') {
    return compiled
  }

  if (!activeForCustomTheme || !compiled.css.trim()) {
    removeStyleNode(targetDoc, CUSTOM_CSS_STYLE_ID)
    removeStyleNode(targetDoc, CUSTOM_CSS_SAFEGUARD_ID)
    return compiled
  }

  ensureStyleAtHeadEnd(targetDoc, targetDoc.head, CUSTOM_CSS_STYLE_ID, compiled.css)
  ensureStyleAtHeadEnd(targetDoc, targetDoc.head, CUSTOM_CSS_SAFEGUARD_ID, CUSTOM_CSS_SAFEGUARD_CSS)
  return compiled
}
