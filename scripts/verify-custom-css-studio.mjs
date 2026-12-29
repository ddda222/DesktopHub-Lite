#!/usr/bin/env node
/**
 * 自定义 CSS 引擎、语义钩子目录、AI 语义化示例导出与跨窗元素点选吸管回归测试（Item #193）。
 *
 * 校验项：
 * 1. customCss Schema 归一化、超限截断、旧 v1/v2/v3 兼容补齐、预设 CRUD、JSON 与 .dhtheme 往返及跨窗同步；
 * 2. customCssInjector 热注入最高级联位置、主题互斥清空卸载、远程 @import 拦截、语法体检与防写坏安全护盾；
 * 3. semanticCatalog 单源目录与 src/main.tsx、src 下全部 TS/TSX 真实挂载的 data-dhl-window / data-dhl-part 零漂移对账；
 * 4. buildAiCssTemplate / buildAiPromptMarkdown 合法语法、中文语义注释、6 条红线、9 大变量分组、窗口/部位手册与增量附加当前 CSS；
 * 5. elementPicker 零静息监听、悬停/点击解析、拦截误触、生成语义 CSS 骨架、写入剪贴板、自动退出清理及 Esc/右键取消；
 * 6. UI 与 Rust 后端静态契约（安全头栏、紧急快捷键 Ctrl+Alt+Shift+R、export_theme_text_file 注册、红线零违背）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildModuleDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
    },
  })
  const tauriStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const invoke = async (cmd, args) => (globalThis.__mockTauriInvoke ? globalThis.__mockTauriInvoke(cmd, args) : null); export const emit = async (ev, payload) => { globalThis.__mockTauriEmit?.(ev, payload) }; export const listen = async (ev, cb) => { (globalThis.__mockTauriListeners ??= new Map()).set(ev, cb); return () => {}; }; export const getCurrentWindow = () => ({ label: "settings" });',
    'utf8'
  ).toString('base64')}`
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (spec.startsWith('@tauri-apps/')) {
        return `${prefix}${tauriStubUrl}${suffix}`
      }
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildModuleDataUrl(target)}${suffix}`
    }
  )
  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadTsModule(relPath) {
  return import(buildModuleDataUrl(path.join(root, relPath)))
}

function walkFiles(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, exts, out)
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

function createFakeDom() {
  const byId = new Map()
  const props = new Map()
  const dataset = { theme: 'custom', dhlWindow: 'bar' }
  const docListeners = new Map()

  const makeElement = (tagName) => {
    const attrs = new Map()
    const children = []
    const el = {
      tagName: tagName.toUpperCase(),
      id: '',
      textContent: '',
      parentNode: null,
      style: {
        cssText: '',
        display: '',
        left: '',
        top: '',
        width: '',
        height: '',
        setProperty: (k, v) => props.set(k, String(v)),
        removeProperty: (k) => props.delete(k),
        getPropertyValue: (k) => props.get(k) ?? '',
      },
      children,
      get lastElementChild() {
        return children.length > 0 ? children[children.length - 1] : null
      },
      setAttribute: (k, v) => {
        attrs.set(k, String(v))
        if (k === 'id') {
          el.id = String(v)
          byId.set(el.id, el)
        }
      },
      getAttribute: (k) => (k === 'id' ? el.id || null : attrs.get(k) ?? null),
      appendChild: (child) => {
        const oldIdx = children.indexOf(child)
        if (oldIdx >= 0) children.splice(oldIdx, 1)
        children.push(child)
        child.parentNode = el
        if (child.id) byId.set(child.id, child)
        return child
      },
      removeChild: (child) => {
        const idx = children.indexOf(child)
        if (idx >= 0) children.splice(idx, 1)
        child.parentNode = null
        if (child.id) byId.delete(child.id)
        return child
      },
      closest: () => null,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 120, height: 32 }),
    }
    return el
  }

  const head = makeElement('head')
  const body = makeElement('body')
  const documentElement = {
    dataset,
    style: {
      setProperty: (k, v) => props.set(k, String(v)),
      removeProperty: (k) => props.delete(k),
      getPropertyValue: (k) => props.get(k) ?? '',
    },
    ownerDocument: null,
  }

  const doc = {
    documentElement,
    head,
    body,
    createElement: (tag) => makeElement(tag),
    getElementById: (id) => {
      const node = byId.get(id)
      return node && node.parentNode ? node : null
    },
    addEventListener: (type, fn, capture) => {
      const key = `${type}:${Boolean(capture)}`
      if (!docListeners.has(key)) docListeners.set(key, new Set())
      docListeners.get(key).add(fn)
    },
    removeEventListener: (type, fn, capture) => {
      const key = `${type}:${Boolean(capture)}`
      docListeners.get(key)?.delete(fn)
    },
    listenerCount: () => {
      let total = 0
      for (const set of docListeners.values()) total += set.size
      return total
    },
    dispatch: (type, event, capture = true) => {
      const key = `${type}:${Boolean(capture)}`
      for (const fn of [...(docListeners.get(key) ?? [])]) {
        fn(event)
      }
    },
  }
  documentElement.ownerDocument = doc

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb) => {
      cb(0)
      return 1
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: (el) => ({
      getPropertyValue: (prop) => el?.__computedStyles?.[prop] ?? '',
    }),
  }

  return { doc, win, head, body, props, dataset }
}

test('1. customCss Schema 归一化、兼容旧预设、JSON/.dhtheme 往返与跨窗同步', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    MAX_CUSTOM_CSS_CHARS,
    MAX_CUSTOM_CSS_SNIPPETS,
    MAX_CUSTOM_CSS_TOTAL_CHARS,
    applyIncomingThemeSyncPayload,
    createDefaultCustomCssConfig,
    createDefaultThemeCustomV3,
    exportThemeCustomVarsJson,
    normalizeCustomCssConfig,
    normalizeThemeCustomV3,
    parseImportedThemeDocument,
    saveCurrentAsThemePreset,
    selectThemeCustomPreset,
    updateThemeCustomPreset,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const { hydrateThemePackImportDocument } = await loadTsModule('src/lib/themePack.ts')

  assert.deepEqual(createDefaultCustomCssConfig(), { enabled: false, css: '', snippets: [] })
  assert.deepEqual(normalizeThemeCustomV3({}).customCss, { enabled: false, css: '', snippets: [] })

  // 超限截断与片段去重
  const longCss = 'a'.repeat(MAX_CUSTOM_CSS_CHARS + 500)
  const manySnippets = Array.from({ length: MAX_CUSTOM_CSS_SNIPPETS + 5 }, (_, i) => ({
    id: i < 2 ? 'dup' : `s-${i}`,
    name: `  片段   ${i}  `.repeat(8),
    enabled: i % 2 === 0,
    css: 'b'.repeat(20_000),
  }))
  const normalized = normalizeCustomCssConfig({
    enabled: true,
    css: longCss,
    snippets: manySnippets,
  })
  assert.equal(normalized.css.length, MAX_CUSTOM_CSS_CHARS)
  assert.equal(normalized.snippets.length, MAX_CUSTOM_CSS_SNIPPETS)
  assert.equal(normalized.snippets[0].id, 'dup')
  assert.equal(normalized.snippets[1].id, 'dup-2')
  assert.ok([...normalized.snippets[0].name].length <= 32)
  const totalLen = normalized.css.length + normalized.snippets.reduce((s, x) => s + x.css.length, 0)
  assert.ok(totalLen <= MAX_CUSTOM_CSS_TOTAL_CHARS, `总长度超限: ${totalLen}`)

  // 旧 v1/v2/v3 JSON 无 customCss 自动补齐默认
  for (const legacy of [
    JSON.stringify({ bgColor: '#1e1e22' }),
    JSON.stringify({ schemaVersion: 2, params: { bgColor: '#1e1e22' } }),
    JSON.stringify({ schemaVersion: 3, params: { bgColor: '#1e1e22' }, v3: { tone: 'dark' } }),
  ]) {
    const parsed = parseImportedThemeDocument(legacy)
    assert.deepEqual(parsed.v3.customCss, { enabled: false, css: '', snippets: [] })
  }

  // JSON 导出/导入往返 & .dhtheme hydrate 往返
  const v3 = createDefaultThemeCustomV3()
  v3.customCss = {
    enabled: true,
    css: 'html[data-theme="custom"] { --accent: #f5c97b; }',
    snippets: [
      { id: 'alttab', name: 'Alt+Tab 精修', enabled: true, css: '[data-dhl-part="alttab-card"] { border-radius: 14px; }' },
      { id: 'draft', name: '草稿禁用', enabled: false, css: '[data-dhl-part="badge"] { opacity: 0.5; }' },
    ],
  }
  const exportedStr = exportThemeCustomVarsJson(
    { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true },
    { baseTheme: 'custom', presetName: '金夜', v3 }
  )
  const exportedObj = JSON.parse(exportedStr)
  const reparsed = parseImportedThemeDocument(exportedStr)
  assert.deepEqual(reparsed.v3.customCss, v3.customCss)

  const hydratedStr = await hydrateThemePackImportDocument(exportedObj, {})
  const hydratedParsed = parseImportedThemeDocument(hydratedStr)
  assert.deepEqual(hydratedParsed.v3.customCss, v3.customCss)

  // 预设 CRUD + 跨窗同步
  const storage = new Map()
  const { doc, head, dataset } = createFakeDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  globalThis.document = doc
  globalThis.window = {
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    addEventListener: () => {},
  }
  try {
    const saved = saveCurrentAsThemePreset('自定义 CSS 预设', { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3)
    assert.deepEqual(saved.preset.v3.customCss, v3.customCss)
    const updatedV3 = { ...v3, customCss: { ...v3.customCss, css: 'html[data-theme="custom"] { --accent: #34d399; }' } }
    const updated = updateThemeCustomPreset(saved.preset.id, { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, updatedV3)
    assert.equal(updated.preset.v3.customCss.css, updatedV3.customCss.css)
    selectThemeCustomPreset(saved.preset.id)
    assert.ok(doc.getElementById('dhl-custom-user-css')?.textContent.includes('#34d399'))

    // 模拟跨窗口收到同步载荷
    dataset.theme = 'custom'
    applyIncomingThemeSyncPayload({
      senderId: 'remote-window-xyz',
      vars: { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true },
      v3,
      bgImageInStorage: false,
    })
    const userStyle = doc.getElementById('dhl-custom-user-css')
    const guardStyle = doc.getElementById('dhl-custom-css-safeguard')
    assert.ok(userStyle?.textContent.includes('#f5c97b'))
    assert.equal(head.lastElementChild, guardStyle, '安全护盾必须紧跟在用户样式之后位于 head 最末位')
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
  }
})

test('2. customCssInjector 热注入、主题互斥卸载、远程 @import 拦截、语法体检与安全护盾', async () => {
  const {
    CUSTOM_CSS_SAFEGUARD_CSS,
    CUSTOM_CSS_SAFEGUARD_ID,
    CUSTOM_CSS_STYLE_ID,
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    compileCustomCss,
    createDefaultThemeCustomV3,
    sanitizeCustomCss,
    syncCustomCssInjection,
    validateCustomCss,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  // 远程 @import 拦截，合法 CSS 特性 100% 放行
  const dirty = `
@import url("https://evil.example/a.css");
@import url('//cdn.example/b.css');
@import "http://fonts.example/c.css";
@import 'https://fonts.example/d.css';
@keyframes glow { from { opacity: 0.8; } to { opacity: 1; } }
html[data-theme="custom"] [data-dhl-part="island-shell"] {
  backdrop-filter: blur(18px);
  background: linear-gradient(145deg, #211f26, #141317);
  clip-path: inset(0 round 18px);
  corner-shape: superellipse(1.25);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.45);
}`
  const sanitized = sanitizeCustomCss(dirty)
  assert.equal(sanitized.blockedImportCount, 4)
  assert.ok(!/@import\s+(?:url\(|["'])/i.test(sanitized.css))
  for (const allowed of ['@keyframes glow', 'backdrop-filter: blur(18px)', 'linear-gradient(', 'clip-path:', 'corner-shape:', 'box-shadow:']) {
    assert.ok(sanitized.css.includes(allowed), `合法特性不得被误删: ${allowed}`)
  }

  // 语法体检
  assert.equal(validateCustomCss('html[data-theme="custom"] { --a: "x}"; /* { */ }').valid, true)
  assert.equal(validateCustomCss('html[data-theme="custom"] { color: red;').issues.some((i) => i.code === 'unbalanced-braces'), true)
  assert.equal(validateCustomCss('html[data-theme="custom"] { color: red; }}').issues.some((i) => i.code === 'unbalanced-braces'), true)
  assert.equal(validateCustomCss('/* 未闭合注释').issues.some((i) => i.code === 'unclosed-comment'), true)
  assert.equal(validateCustomCss('a { content: "unclosed; }').issues.some((i) => i.code === 'unclosed-quote'), true)
  assert.equal(validateCustomCss('@import url("https://x/y.css");').issues.some((i) => i.code === 'blocked-import'), true)

  // 片段拼接 + 禁用片段过滤 + 注释逃逸防护
  const compiled = compileCustomCss({
    enabled: true,
    css: 'a { color: #fff; }',
    snippets: [
      { id: '1', name: '安全*/测试', enabled: true, css: 'b { opacity: 0.9; }' },
      { id: '2', name: '禁用片段', enabled: false, css: 'c { display: none; }' },
    ],
  })
  assert.ok(compiled.css.includes('自定义 CSS（主样式）'))
  assert.ok(compiled.css.includes('片段：安全* /测试'))
  assert.ok(!compiled.css.includes('禁用片段'))

  // 护盾规则完备性
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('[data-dhl-safe-guard="true"]'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('[data-dhl-emergency-disable="true"]'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('[data-theme-reset-safe="1"]'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('display: flex !important'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('pointer-events: auto !important'))

  // DOM 注入与内置主题严格互斥卸载
  const { doc, head, dataset } = createFakeDom()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    const v3 = createDefaultThemeCustomV3()
    v3.customCss = { enabled: true, css: 'html[data-theme="custom"] { --accent: #f5c97b; }', snippets: [] }
    dataset.theme = 'custom'
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3)
    const styleIdx = head.children.findIndex((c) => c.id === CUSTOM_CSS_STYLE_ID)
    const guardIdx = head.children.findIndex((c) => c.id === CUSTOM_CSS_SAFEGUARD_ID)
    assert.ok(styleIdx >= 0 && guardIdx === styleIdx + 1, '护盾必须紧跟用户样式节点之后')

    for (const builtin of ['dark', 'acrylic', 'lumina']) {
      dataset.theme = builtin
      applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3)
      assert.equal(doc.getElementById(CUSTOM_CSS_STYLE_ID), null, `${builtin} 主题必须清空用户样式节点`)
      assert.equal(doc.getElementById(CUSTOM_CSS_SAFEGUARD_ID), null, `${builtin} 主题必须清空护盾节点`)
    }

    // 关闭开关立即卸载
    dataset.theme = 'custom'
    syncCustomCssInjection(true, v3.customCss, doc)
    assert.ok(doc.getElementById(CUSTOM_CSS_STYLE_ID))
    syncCustomCssInjection(true, { ...v3.customCss, enabled: false }, doc)
    assert.equal(doc.getElementById(CUSTOM_CSS_STYLE_ID), null)
    assert.equal(doc.getElementById(CUSTOM_CSS_SAFEGUARD_ID), null)
  } finally {
    globalThis.document = prevDoc
  }
})

test('3. semanticCatalog 单源目录与 src 源码真实挂载的 data-dhl-window / data-dhl-part 零漂移', async () => {
  const { DHL_PART_CATALOG, DHL_WINDOW_CATALOG, resolveDhlWindowId } =
    await loadTsModule('src/lib/theme-custom/semanticCatalog.ts')

  const mainSrc = fs.readFileSync(path.join(root, 'src/main.tsx'), 'utf8')
  assert.ok(mainSrc.includes('dataset.dhlWindow = resolveDhlWindowId('))
  for (const win of DHL_WINDOW_CATALOG) {
    for (const shell of win.shellMatches) {
      assert.equal(resolveDhlWindowId(shell), win.id, `shell=${shell} 映射不符`)
    }
  }

  const allTsx = walkFiles(path.join(root, 'src'), ['.ts', '.tsx'])
    .filter((f) => !f.endsWith('semanticCatalog.ts') && !f.endsWith('aiThemeKit.ts'))
    .map((f) => fs.readFileSync(f, 'utf8'))
    .join('\n')

  const missingParts = []
  for (const meta of DHL_PART_CATALOG) {
    const exactMatch =
      allTsx.includes(`data-dhl-part="${meta.part}"`) ||
      allTsx.includes(`dataPart="${meta.part}"`) ||
      allTsx.includes(`dataPart = '${meta.part}'`)
    const dynamicBtnMatch =
      ['btn-primary', 'btn-secondary', 'btn-ghost', 'btn-danger'].includes(meta.part) &&
      allTsx.includes('`btn-${variant}`')
    const dynamicSurfaceMatch =
      meta.part === 'card' &&
      allTsx.includes("variant === 'card' ? 'card'")
    if (!exactMatch && !dynamicBtnMatch && !dynamicSurfaceMatch) {
      missingParts.push(meta.part)
    }
  }
  assert.deepEqual(missingParts, [], `以下 semanticCatalog 部件未在源码中找到真实挂载: ${missingParts.join(', ')}`)

  // 核心部位必备核验
  const catalogSet = new Set(DHL_PART_CATALOG.map((p) => p.part))
  for (const required of [
    'island-shell', 'island-collapsed', 'island-expanded', 'island-topbar', 'island-topbar-item', 'island-content', 'island-pack-strip',
    'btn-primary', 'btn-secondary', 'btn-ghost', 'btn-danger', 'input', 'textarea', 'select-trigger', 'popover', 'tabs', 'tab-item', 'segmented', 'switch', 'checkbox', 'slider', 'card', 'row', 'badge', 'chip', 'gradual-blur',
    'apps-grid', 'app-tile', 'notifications-panel', 'notification-card', 'clipboard-panel', 'clipboard-item', 'translation-panel', 'audio-mixer', 'audio-slider', 'console-panel', 'routing-panel', 'expenses-hero', 'expenses-donut', 'expenses-bars', 'sticky-panel',
    'clipboard-popup-shell', 'clipboard-popup-header', 'clipboard-popup-list', 'alttab-shell', 'alttab-card', 'alttab-caption', 'settings-shell', 'settings-sidebar', 'settings-content', 'settings-card', 'sticky-window-shell', 'preview-window-shell',
  ]) {
    assert.ok(catalogSet.has(required), `semanticCatalog 缺少必备部件: ${required}`)
  }
})

test('4. buildAiCssTemplate 与 buildAiPromptMarkdown 合法语法、中文语义、6 条红线与完整结构', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    DHL_CSS_VAR_GROUPS,
    DHL_PART_CATALOG,
    DHL_WINDOW_CATALOG,
    buildAiCssTemplate,
    buildAiPromptMarkdown,
    createDefaultThemeCustomV3,
    validateCustomCss,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const v3 = createDefaultThemeCustomV3()
  v3.customCss = {
    enabled: true,
    css: 'html[data-theme="custom"] { --accent: #f5c97b; }',
    snippets: [{ id: 's1', name: '夜幕金边', enabled: true, css: 'html[data-theme="custom"] [data-dhl-part="card"] { border-color: #f5c97b; }' }],
  }
  const cssTemplate = buildAiCssTemplate(
    { vars: { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3, presetName: '金夜' },
    { '--accent': '#f5c97b' }
  )

  const check = validateCustomCss(cssTemplate)
  assert.equal(check.valid, true, `AI CSS 模板必须语法严格合法: ${JSON.stringify(check.issues)}`)
  assert.equal(check.blockedImportCount, 0)

  for (const marker of [
    '给 AI 的阅读指南与 6 条硬红线',
    '504×456',
    'background: transparent',
    'transition: all',
    'data-dhl-safe-guard="true"',
    '全量核心 CSS 变量地图',
    '语义选择器手册',
    '特殊组件与副窗精修区',
    '当前主题已启用的自定义 CSS',
    '--accent: #f5c97b',
    '夜幕金边',
  ]) {
    assert.ok(cssTemplate.includes(marker), `AI CSS 模板缺少关键内容: ${marker}`)
  }
  for (const group of DHL_CSS_VAR_GROUPS) {
    assert.ok(cssTemplate.includes(group.label), `AI CSS 模板缺少变量分组: ${group.label}`)
  }
  for (const win of DHL_WINDOW_CATALOG) {
    assert.ok(cssTemplate.includes(`data-dhl-window="${win.id}"`), `AI CSS 模板缺少窗口: ${win.id}`)
  }
  for (const part of DHL_PART_CATALOG) {
    assert.ok(
      cssTemplate.includes(`data-dhl-part="${part.part}"`) || cssTemplate.includes(part.selector),
      `AI CSS 模板缺少部件: ${part.part}`
    )
  }

  const md = buildAiPromptMarkdown(
    { vars: { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3, presetName: '金夜' },
    { '--accent': '#f5c97b' }
  )
  assert.ok(md.includes('请把我想要的风格描述写在这里：____'))
  assert.ok(md.includes('```css'))
  assert.ok(md.includes('金夜'))
})

test('5. elementPicker 零静息监听、点击拾取生成 AI 骨架并自动退出清理、Esc 取消', async () => {
  const {
    buildPickerCssSnippet,
    initElementPicker,
    isElementPickerActive,
    setElementPickerActive,
    subscribeElementPickerResult,
  } = await loadTsModule('src/lib/theme-custom/elementPicker.ts')

  const { doc, win } = createFakeDom()
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevNav = globalThis.navigator
  let copiedText = ''
  globalThis.document = doc
  globalThis.window = win
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text) => {
          copiedText = text
        },
      },
    },
  })

  try {
    initElementPicker(doc, win)
    assert.equal(isElementPickerActive(), false)
    assert.equal(doc.listenerCount(), 0, '未激活时不得挂载任何 DOM 监听')

    const results = []
    const offRes = subscribeElementPickerResult((r) => results.push(r))

    setElementPickerActive(true, false)
    assert.equal(isElementPickerActive(), true)
    assert.ok(doc.listenerCount() > 0, '激活后应挂载捕获阶段监听')

    // 模拟点击嵌套在 [data-dhl-part="btn-primary"] 内部的子 span
    const partNode = {
      tagName: 'BUTTON',
      __computedStyles: { 'background-color': 'rgb(245, 201, 123)', color: 'rgb(25, 22, 18)', 'border-radius': '8px' },
      getAttribute: (k) => (k === 'data-dhl-part' ? 'btn-primary' : null),
      closest: (sel) => (sel === '[data-dhl-part]' ? partNode : null),
      getBoundingClientRect: () => ({ left: 100, top: 80, width: 72, height: 28 }),
    }
    const innerSpan = {
      tagName: 'SPAN',
      getAttribute: () => null,
      closest: (sel) => (sel === '[data-dhl-part]' ? partNode : null),
      parentElement: partNode,
    }
    let prevented = false
    let stopped = false
    doc.dispatch('click', {
      type: 'click',
      button: 0,
      target: innerSpan,
      preventDefault: () => { prevented = true },
      stopPropagation: () => { stopped = true },
      stopImmediatePropagation: () => {},
    })

    await new Promise((r) => setTimeout(r, 15))
    assert.equal(prevented, true, '左键拾取必须拦截原点击防止误触按钮')
    assert.equal(stopped, true)
    assert.equal(isElementPickerActive(), false, '点击后必须自动退出拾取态')
    assert.equal(doc.listenerCount(), 0, '退出后必须彻底卸载全部监听')
    assert.equal(results.length, 1)
    assert.equal(results[0].part, 'btn-primary')
    assert.equal(results[0].copied, true)
    assert.ok(copiedText.includes('拾取部位：主按钮') && copiedText.includes('data-dhl-part="btn-primary"'))

    // 再次激活后按 Escape 取消
    setElementPickerActive(true, false)
    assert.ok(doc.listenerCount() > 0)
    doc.dispatch('keydown', {
      type: 'keydown',
      key: 'Escape',
      preventDefault: () => {},
      stopPropagation: () => {},
      stopImmediatePropagation: () => {},
    })
    assert.equal(isElementPickerActive(), false)
    assert.equal(doc.listenerCount(), 0, 'Escape 取消后必须彻底卸载全部监听')
    offRes()

    const manualSnippet = buildPickerCssSnippet({
      windowId: 'bar',
      windowLabel: '顶部灵动岛主窗口',
      part: 'island-collapsed',
      label: '收起态胶囊栏',
      description: '顶部收起态胶囊交互栏',
      selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-collapsed"]',
      styles: { color: 'rgb(244, 241, 234)' },
      caution: '严禁修改 width',
    })
    assert.ok(manualSnippet.includes('避坑提醒：严禁修改 width'))
  } finally {
    setElementPickerActive(false, false)
    globalThis.document = prevDoc
    globalThis.window = prevWin
    if (prevNav === undefined) delete globalThis.navigator
    else Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNav })
  }
})

test('6. UI 集成、安全快捷键、Rust 文本导出命令与红线静态守卫', () => {
  const section = fs.readFileSync(path.join(root, 'src/features/settings/theme-custom/ThemeCustomCssSection.tsx'), 'utf8')
  for (const marker of [
    'data-dhl-safe-guard="true"',
    'data-dhl-emergency-disable="true"',
    'RbSquishSwitch',
    '点选元素',
    '复制给 AI',
    '导出示例 (.css)',
    '导出开发包 (.md)',
    '导入 .css',
    '重置 CSS',
    '+ 新建片段',
    '插入到末尾',
  ]) {
    assert.ok(section.includes(marker), `ThemeCustomCssSection.tsx 缺少必备要素: ${marker}`)
  }
  assert.ok(!/transition\s*:\s*all\b|\btransition-all\b/.test(section), 'ThemeCustomCssSection 不得使用 transition: all')
  assert.ok(!/\bTODO\b|\bFIXME\b/.test(section), 'ThemeCustomCssSection 不得含 TODO/FIXME')

  const settingsWin = fs.readFileSync(path.join(root, 'src/features/settings/SettingsWindow.tsx'), 'utf8')
  assert.ok(
    settingsWin.includes("event.ctrlKey || !event.altKey || !event.shiftKey") &&
      settingsWin.includes("dhl:custom-css-emergency-disabled"),
    'SettingsWindow 必须注册 Ctrl+Alt+Shift+R 全局紧急停用快捷键'
  )

  const transferRs = fs.readFileSync(path.join(root, 'src-tauri/src/config_transfer.rs'), 'utf8')
  const libRs = fs.readFileSync(path.join(root, 'src-tauri/src/lib.rs'), 'utf8')
  assert.ok(transferRs.includes('pub async fn export_theme_text_file'))
  assert.ok(libRs.includes('config_transfer::export_theme_text_file'))
})
