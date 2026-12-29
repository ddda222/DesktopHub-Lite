/**
 * AI 语义化示例文件与完整主题开发包生成器。
 *
 * 目标：
 * - 100% 从 `semanticCatalog.ts` 单源读取全部窗口、部位与变量，确保零假类名、零文档漂移；
 * - 生成的 `desktophub-theme-ai-template.css` 本身是语法严格闭合、可直接原样粘贴运行的合法 CSS，
 *   同时自带清晰中文语义注释与 6 条硬红线，任意外部 AI 一读即懂、零瞎猜类名；
 * - 提供一键复制给 AI 的 Markdown 开发包（`desktophub-theme-ai-kit.md`）与桌面端原子保存/剪贴板工具。
 */
import { invokeHost } from '@/lib/desktop/desktop'
import type { ThemeCustomV3 } from '@/lib/themeCustomV3'
import {
  DHL_CSS_VAR_GROUPS,
  DHL_PART_CATALOG,
  DHL_PART_CATEGORY_LABELS,
  DHL_WINDOW_CATALOG,
  type DhlPartCategory,
} from './semanticCatalog'
import type { ThemeCustomVars } from './types'

export interface AiThemeKitConfig {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  presetName?: string
}

/** 读取当前窗口 `:root` 上核心 CSS 变量的真实生效值（无 DOM 环境安全返回空对象）。 */
export function collectComputedThemeVars(doc?: Document | null): Record<string, string> {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null)
  if (!targetDoc || !targetDoc.documentElement || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return {}
  }
  const computed = window.getComputedStyle(targetDoc.documentElement)
  const out: Record<string, string> = {}
  for (const group of DHL_CSS_VAR_GROUPS) {
    for (const meta of group.vars) {
      const value = computed.getPropertyValue(meta.name).trim()
      if (value) out[meta.name] = value
    }
  }
  return out
}

const FORBIDDEN_ALL_TRANSITION = ['transition', 'all'].join(': ')

function escapeCssComment(text: string): string {
  return text.replace(/\*\//g, '* /')
}

function formatStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`
}

function sanitizeFileSegment(raw?: string): string {
  return (raw ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .slice(0, 20)
}

export function buildAiCssTemplateFileName(presetName?: string, date = new Date()): string {
  const seg = sanitizeFileSegment(presetName)
  return seg ? `desktophub-theme-ai-template-${seg}.css` : `desktophub-theme-ai-template.css`
}

export function buildAiKitMarkdownFileName(presetName?: string, date = new Date()): string {
  const seg = sanitizeFileSegment(presetName)
  const stamp = formatStamp(date)
  return seg ? `desktophub-theme-ai-kit-${seg}-${stamp}.md` : `desktophub-theme-ai-kit.md`
}

function resolveCurrentVarValue(
  name: string,
  fallback: string,
  computedVars: Record<string, string>
): string {
  const hit = computedVars[name]
  return hit && hit.trim() ? hit.trim() : fallback
}

function buildCurrentCustomCssSection(customCss: ThemeCustomV3['customCss']): string {
  const lines: string[] = [
    '/* =====================================================================',
    ' * 5. 当前主题已启用的自定义 CSS（便于 AI 在现有风格基础上增量迭代）',
    ' * ===================================================================== */',
  ]
  const blocks: string[] = []
  if (customCss?.css?.trim()) {
    blocks.push(
      `/* --- 来源：主样式（当前总开关：${customCss.enabled ? '已开启' : '已关闭'}） --- */\n${customCss.css.trim()}`
    )
  }
  if (Array.isArray(customCss?.snippets)) {
    for (const s of customCss.snippets) {
      if (s && s.enabled && s.css.trim()) {
        blocks.push(`/* --- 来源：已启用片段「${escapeCssComment(s.name)}」 --- */\n${s.css.trim()}`)
      }
    }
  }

  if (blocks.length === 0) {
    lines.push('/* 当前主题尚未填写自定义 CSS；请直接按上方变量地图与语义选择器生成新样式。 */')
  } else {
    lines.push(blocks.join('\n\n'))
  }
  return lines.join('\n')
}

/**
 * 构建专为外部 AI（Claude / ChatGPT / Gemini / Codex）打造的语义化 CSS 模板。
 * 保证输出本身是 100% 合法、可直接粘贴进 DesktopHub-Lite 运行的 CSS 文件。
 */
export function buildAiCssTemplate(
  config: AiThemeKitConfig,
  computedVars: Record<string, string> = {}
): string {
  const presetLabel = escapeCssComment(config.presetName?.trim() || '当前自定义主题')
  const toneLabel = config.v3.tone === 'light' ? '浅色（light）' : '深色（dark）'
  const templateLabel = config.v3.baseTemplate === 'acrylic' ? '亚克力（acrylic）' : '石墨（graphite）'
  const sections: string[] = []

  /* ---------- 段 1：给 AI 的阅读指南与 6 条硬红线 ---------- */
  sections.push(`/* =====================================================================
 * DesktopHub-Lite 自定义主题 AI 语义化 CSS 模板
 * 当前基线：${presetLabel}（基准模板：${templateLabel} · 明暗基调：${toneLabel} · 背景模式：${config.vars.bgMode}）
 * ---------------------------------------------------------------------
 * 【1. 给 AI 的阅读指南与 6 条硬红线】
 *
 * 这是什么软件：
 * - DesktopHub-Lite 是 Windows 11 Tauri / WebView2 顶部灵动岛 + 独立副窗桌面工具箱。
 * - 主灵动岛展开态内容基准尺寸约 504×456 px（外框含安全边距约 528px）；收起态自动锁宽。
 * - 全部自定义 CSS 必须以 html[data-theme="custom"] 作为作用域根选择器，切回内置主题会自动卸载零残留。
 * - 可按窗口精确作用域控制样式：html[data-theme="custom"][data-dhl-window="<windowId>"]。
 *
 * 请严守以下 6 条硬红线（违背任意一条都会造成严重破损）：
 * 1) 收起态 [data-dhl-part="island-collapsed"] 严禁修改 width / min-width / max-width，防止打破 0px 锁宽与缩放预算。
 * 2) clipboard-popup 与 alt-tab-switcher 属于透明副窗：html, body, #app, #root 必须保持 background: transparent；
 *    所有底色、渐变、背景图与阴影只能画在 [data-dhl-part="clipboard-popup-shell"] / [data-dhl-part="alttab-shell"] 圆角壳内（否则会露出黑方底）。
 * 3) 严禁使用 ${FORBIDDEN_ALL_TRANSITION} 或常驻高耗 GPU 的无限循环动画（仅动画 transform 与 opacity，列表与切换保持利落克制）。
 * 4) 严禁给顶栏导航图标 [data-dhl-part="island-topbar-item"] 添加 ::after 悬浮提示气泡。
 * 5) 必须保持高文字对比度（正文 >= 4.5:1）；背景图或复杂渐变主题请配合 --custom-text-shadow 与暗化遮罩保障清晰度。
 * 6) 严禁隐藏或禁用 [data-dhl-safe-guard="true"] 安全控制栏与 [data-theme-reset-safe="1"] 恢复默认按钮。
 *
 * 输出要求：
 * - 请直接输出纯 CSS 代码块（不要编造本文档未列出的类名，仅使用下方 CSS 变量或 data-dhl-* 语义选择器）。
 * - 禁止使用远程 @import url("https://...")（本地应用会拦截远程导入）。
 * - 我会直接把你输出的 CSS 复制粘贴进 DesktopHub-Lite「自定义 CSS」编辑器实时热生效。
 * ===================================================================== */`)

  /* ---------- 段 2：全量核心 CSS 变量地图 ---------- */
  const varLines: string[] = [
    '/* =====================================================================',
    ' * 2. 全量核心 CSS 变量地图（带中文语义注释 + 当前真实生效值）',
    ' * 用法：取消需要修改行的注释即可覆盖全局；优先改变量，再按下方语义选择器精修。',
    ' * ===================================================================== */',
    'html[data-theme="custom"] {',
  ]
  for (const group of DHL_CSS_VAR_GROUPS) {
    varLines.push(`  /* --- ${escapeCssComment(group.label)}：${escapeCssComment(group.description)} --- */`)
    for (const meta of group.vars) {
      const currentVal = escapeCssComment(resolveCurrentVarValue(meta.name, meta.fallback, computedVars))
      varLines.push(`  /* ${meta.name}: ${currentVal};  ${escapeCssComment(meta.label)} */`)
    }
    varLines.push('')
  }
  if (varLines[varLines.length - 1] === '') varLines.pop()
  varLines.push('}')
  sections.push(varLines.join('\n'))

  /* ---------- 段 3：全窗口与全部位语义选择器手册 ---------- */
  const manualLines: string[] = [
    '/* =====================================================================',
    ' * 3. 全窗口 data-dhl-window 与全部位 data-dhl-part 语义选择器手册',
    ' * ---------------------------------------------------------------------',
    ' * 【可用窗口作用域 data-dhl-window】',
  ]
  for (const win of DHL_WINDOW_CATALOG) {
    const rootNote = win.transparentRoot ? '（透明根底，仅画壳内）' : ''
    manualLines.push(
      ` * - ${win.id}：${escapeCssComment(win.label)} · ${escapeCssComment(win.dimensions)}${rootNote}`
    )
    manualLines.push(` *   选择器：${win.selector}`)
  }
  manualLines.push(' * ===================================================================== */')

  const categoryOrder: readonly DhlPartCategory[] = ['island', 'primitive', 'panel', 'subwindow']
  for (const category of categoryOrder) {
    const parts = DHL_PART_CATALOG.filter((p) => p.category === category)
    manualLines.push('')
    manualLines.push(`/* ---------- ${DHL_PART_CATEGORY_LABELS[category]}（${parts.length} 项） ---------- */`)
    for (const item of parts) {
      manualLines.push(`/*`)
      manualLines.push(` * ${escapeCssComment(item.label)}（${item.part}）`)
      manualLines.push(` * 所属窗口：${item.windows.join(', ')}`)
      manualLines.push(` * 语义说明：${escapeCssComment(item.description)}`)
      if (item.states && item.states.length > 0) {
        manualLines.push(` * 常用状态：${item.states.join('  ')}`)
      }
      manualLines.push(` * 推荐属性：${item.recommendedProps.join(', ')}`)
      if (item.caution) {
        manualLines.push(` * 避坑提醒：${escapeCssComment(item.caution)}`)
      }
      manualLines.push(` */`)
      manualLines.push(`${item.selector} {`)
      manualLines.push(`  ${item.exampleCss}`)
      manualLines.push(`}`)
    }
  }
  sections.push(manualLines.join('\n'))

  /* ---------- 段 4：特殊组件与副窗精修区 ---------- */
  sections.push(`/* =====================================================================
 * 4. 特殊组件与副窗精修区（高颜值可玩部位示范，默认注释不影响现网）
 * ===================================================================== */

/* 4.1 灵动岛形态差异：贴顶刘海（notch） vs 悬浮胶囊（floating） */
html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-shell"][data-shape="notch"] {
  /* 刘海顶部平直贴边，仅调整底部与描边观感 */
  /* box-shadow: 0 18px 40px rgba(0, 0, 0, 0.48); */
}
html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-shell"][data-shape="floating"] {
  /* 悬浮胶囊支持四周圆角与柔和外阴影 */
  /* border-radius: 20px; */
}

/* 4.2 Win+V 独立剪贴板窗口（透明根底保护示例） */
html[data-theme="custom"][data-dhl-window="clipboard-popup"] {
  /* 严禁在此写 background 色值；透明根底必须保持 transparent */
}
html[data-theme="custom"][data-dhl-window="clipboard-popup"] [data-dhl-part="clipboard-popup-shell"] {
  /* background: linear-gradient(160deg, rgba(28, 25, 32, 0.96), rgba(16, 15, 19, 0.96)); */
  /* border: 1px solid rgba(255, 255, 255, 0.14); */
  /* border-radius: 18px; */
}

/* 4.3 Alt+Tab 方案 A（镜面景深 spotlight）与方案 B（3D 封面流 coverflow） */
html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-shell"][data-style="spotlight"] {
  /* 方案 A 镜面景深圆角壳 */
  /* background: rgba(24, 22, 28, 0.94); border-radius: 20px; */
}
html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-shell"][data-style="coverflow"] {
  /* 方案 B 3D 封面流舞台（外层建议保持透明，只精修卡片与底部胶囊） */
}
html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-card"][data-active="true"] {
  /* box-shadow: 0 0 0 1.5px rgba(245, 201, 123, 0.85), 0 18px 40px rgba(0, 0, 0, 0.55); */
}

/* 4.4 消费环形图与柱状图 */
html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="expenses-donut"] {
  /* border-right-color: rgba(255, 255, 255, 0.12); */
}
html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="expenses-bars"] {
  /* --chart-bar: #e8b86d; --chart-bar-dim: rgba(232, 184, 109, 0.35); */
}

/* 4.5 调音台滑轨 */
html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="audio-slider"] {
  /* --rb-es-track: rgba(255, 255, 255, 0.12); --rb-es-fill: #e8b86d; --rb-es-knob: #fff8eb; */
}

/* 4.6 果冻开关与分段控件 */
html[data-theme="custom"] [data-dhl-part="switch"][data-active="true"] {
  /* background: #e8b86d; box-shadow: 0 0 12px rgba(232, 184, 109, 0.35); */
}
html[data-theme="custom"] [data-dhl-part="segmented"] {
  /* background: rgba(16, 15, 20, 0.72); border-radius: 9px; */
}`)

  /* ---------- 段 5：当前主题已启用的自定义 CSS ---------- */
  sections.push(buildCurrentCustomCssSection(config.v3.customCss))

  return sections.join('\n\n')
}

/**
 * 构建一键复制给外部 AI 的完整 Markdown 开发包提示词。
 * 用户直接粘贴到任何 AI 对话框，补一句想要的风格描述即可出图级 CSS。
 */
export function buildAiPromptMarkdown(
  config: AiThemeKitConfig,
  computedVars: Record<string, string> = {}
): string {
  const templateCss = buildAiCssTemplate(config, computedVars)
  const presetLabel = config.presetName?.trim() || '当前自定义主题'
  const toneLabel = config.v3.tone === 'light' ? '浅色' : '深色'
  const enabledSnippetCount = (config.v3.customCss?.snippets ?? []).filter(
    (s) => s && s.enabled && s.css.trim()
  ).length

  return `# DesktopHub-Lite 自定义主题 CSS 定制请求

请你作为资深桌面 UI 与 CSS 设计师，根据下方提供的 **DesktopHub-Lite 完整语义化 CSS 模板**，为我设计一套可直接粘贴生效的高颜值主题样式。

## 我想要的风格描述
请把我想要的风格描述写在这里：____

## 当前主题摘要
- 基线预设：${presetLabel}
- 基准模板：${config.v3.baseTemplate}（明暗基调：${toneLabel}）
- 背景模式：${config.vars.bgMode}（主强调色：${config.vars.accentColor}）
- 现有自定义 CSS：主样式 ${config.v3.customCss?.css?.trim() ? '已有' : '空'}，已启用片段 ${enabledSnippetCount} 个

## 输出硬要求
1. **只输出纯 CSS 代码块**（可直接复制粘贴进 DesktopHub-Lite 的「自定义 CSS」实时生效）。
2. **严禁瞎猜类名**：所有选择器严格取自下方模板中的 CSS 变量或 \`data-dhl-window\` / \`data-dhl-part\` 语义钩子。
3. **严守 6 条红线**：不改收起态宽度、透明副窗 \`html/body/#app\` 保持透明、不用 \`${FORBIDDEN_ALL_TRANSITION}\`、不给顶栏图标加 \`::after\` 气泡、保持文字高对比、不隐藏 \`[data-dhl-safe-guard="true"]\` 安全按钮、不用远程 \`@import\`。
4. 尽量同时兼顾：灵动岛展开态、收起态配色与文字阴影、通用按钮与控件、以及 \`clipboard-popup\` 与 \`alt-tab-switcher\` 独立副窗的整体质感统一。

## 语义化 CSS 模板（单一事实源，含全部变量与部件钩子）

\`\`\`css
${templateCss}
\`\`\`
`
}

/** 原子保存 `.css` 或 `.md` 文件（Tauri 端走原生保存对话框，浏览器预览降级 Blob 下载）。 */
export async function saveThemeTextFile(
  content: string,
  defaultFileName: string,
  kind: 'css' | 'md'
): Promise<string | null> {
  const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
  if (isTauri) {
    return invokeHost<string | null>('export_theme_text_file', {
      content,
      defaultFileName,
      fileKind: kind,
    })
  }
  const mime = kind === 'css' ? 'text/css;charset=utf-8' : 'text/markdown;charset=utf-8'
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = defaultFileName
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
  return defaultFileName
}

/** 将文本复制到系统剪贴板（优先 Clipboard API，失败回退宿主命令 `copy_island_text`）。 */
export async function copyThemeTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 忽略浏览器权限拒绝，自动降级至 Rust 剪贴板命令
  }
  try {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      await invokeHost('copy_island_text', { text })
      return true
    }
  } catch {
    // 忽略兜底失败
  }
  return false
}
