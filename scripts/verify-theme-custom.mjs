#!/usr/bin/env node
/**
 * 主题自定义参数（Schema v3 + v1/v2 兼容）全量回归测试：
 * - 69 项基础注册表、默认值与导出 v3 JSON 字段一致性
 * - P0：贴顶刘海裁剪层与 syncGeometry、dark-only 规则补齐、tint 全量接管、透底保护与外壳关闭 blur、图片模式 bgOpacity 生效
 * - P1：5 分区背景覆盖、高级渐变（线性/径向/锥形/网格）、按钮四类四态与 7 档阴影、文字阴影（含预设与三层自定义）、立体层次/内衬片、全控件、图标 10 分类、图表 3 模式接管
 * - 资产安全：导出 assets 去重不双写、SHA-256 完整性校验、魔数拦截 SVG/HTML、超体积拦截、v1/v2 平滑升格、Rust theme_assets.rs 静态契约校验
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
    'export const invoke = async (cmd, args) => (globalThis.__mockTauriInvoke ? globalThis.__mockTauriInvoke(cmd, args) : null); export const emit = async (ev, payload) => { globalThis.__mockTauriEmit?.(ev, payload) }; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ label: "settings" });',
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

function extractInterfaceKeys(fileRel, interfaceName) {
  const source = fs.readFileSync(path.join(root, fileRel), 'utf8')
  const re = new RegExp(`export\\s+interface\\s+${interfaceName}\\s*\\{([\\s\\S]*?)\\n\\}`)
  const match = source.match(re)
  assert.ok(match, `应找到 interface ${interfaceName}`)
  const body = match[1]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
  const keys = []
  for (const m of body.matchAll(/^\s*([a-zA-Z0-9_]+)\s*\??:/gm)) {
    keys.push(m[1])
  }
  return keys
}

function createFakeDocument() {
  const inlineProps = new Map()
  const injectedProps = new Map()
  const dataset = {}
  const byId = new Map()
  const makeStyleNode = (tag) => {
    let text = ''
    const node = {
      tagName: tag.toUpperCase(),
      id: '',
      parentNode: null,
      attributes: new Map(),
      children: [],
      setAttribute: (k, v) => {
        node.attributes.set(k, String(v))
        if (k === 'id') {
          node.id = String(v)
          byId.set(node.id, node)
        }
      },
      getAttribute: (k) => (k === 'id' ? node.id || null : node.attributes.get(k) ?? null),
      get textContent() {
        return text
      },
      set textContent(v) {
        text = String(v)
        if (node.id === 'dhl-custom-theme-vars') {
          injectedProps.clear()
          for (const m of text.matchAll(/^\s*(--[a-z0-9-]+)\s*:\s*(.+);\s*$/gm)) {
            injectedProps.set(m[1], m[2].trim())
          }
        }
      },
      getContext: () => null,
      appendChild: (child) => {
        const idx = node.children.indexOf(child)
        if (idx >= 0) node.children.splice(idx, 1)
        node.children.push(child)
        child.parentNode = node
        if (child.id) byId.set(child.id, child)
        return child
      },
      insertBefore: (child, ref) => {
        const oldIdx = node.children.indexOf(child)
        if (oldIdx >= 0) node.children.splice(oldIdx, 1)
        const refIdx = ref ? node.children.indexOf(ref) : -1
        if (refIdx >= 0) node.children.splice(refIdx, 0, child)
        else node.children.push(child)
        child.parentNode = node
        if (child.id) byId.set(child.id, child)
        return child
      },
      removeChild: (child) => {
        const idx = node.children.indexOf(child)
        if (idx >= 0) node.children.splice(idx, 1)
        child.parentNode = null
        if (child.id) byId.delete(child.id)
        if (child.id === 'dhl-custom-theme-vars') injectedProps.clear()
        return child
      },
      get lastElementChild() {
        return node.children.length > 0 ? node.children[node.children.length - 1] : null
      },
    }
    return node
  }
  const head = makeStyleNode('head')
  const props = {
    get: (k) => injectedProps.get(k) ?? inlineProps.get(k),
    has: (k) => injectedProps.has(k) || inlineProps.has(k),
    keys: () => new Set([...injectedProps.keys(), ...inlineProps.keys()]).keys(),
    clear: () => {
      inlineProps.clear()
      injectedProps.clear()
    },
    get size() {
      return new Set([...injectedProps.keys(), ...inlineProps.keys()]).size
    },
  }
  const rootEl = {
    dataset,
    ownerDocument: null,
    style: {
      setProperty: (k, v) => inlineProps.set(k, String(v)),
      removeProperty: (k) => inlineProps.delete(k),
      getPropertyValue: (k) => inlineProps.get(k) ?? '',
    },
  }
  const doc = {
    head,
    documentElement: rootEl,
    createElement: (tag) => makeStyleNode(tag),
    getElementById: (id) => {
      const node = byId.get(id)
      return node && node.parentNode ? node : null
    },
  }
  rootEl.ownerDocument = doc
  return { doc, head, props, inlineProps, injectedProps, dataset }
}

// 合法 16 字节最小 PNG 头与 WebP 头，供资产校验与去重测试使用
const SAMPLE_PNG_B64 = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]).toString('base64')
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_B64}`

const SAMPLE_WEBP_B64 = Buffer.from('RIFF\x24\x00\x00\x00WEBPVP8L\x00\x00\x00\x00', 'binary').toString('base64')
const SAMPLE_WEBP_DATA_URL = `data:image/webp;base64,${SAMPLE_WEBP_B64}`

const SAMPLE_JPEG_B64 = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
]).toString('base64')
const SAMPLE_JPEG_DATA_URL = `data:image/jpeg;base64,${SAMPLE_JPEG_B64}`

test('THEME_PARAM_REGISTRY、ThemeCustomVars、默认值与导出 v3 JSON 字段 100% 一一对应', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_BASE_TEMPLATES,
    THEME_PARAM_GROUPS,
    THEME_PARAM_REGISTRY,
    exportThemeCustomVarsJson,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const interfaceKeys = extractInterfaceKeys('src/lib/theme-custom/types.ts', 'ThemeCustomVars').sort()
  const defaultKeys = Object.keys(DEFAULT_THEME_CUSTOM_VARS).sort()
  const registryKeys = Object.keys(THEME_PARAM_REGISTRY).sort()

  assert.equal(interfaceKeys.length, 69, `预期共 69 项基础参数，实际 ${interfaceKeys.length}`)
  assert.deepEqual(registryKeys, interfaceKeys, 'THEME_PARAM_REGISTRY 与 ThemeCustomVars 字段必须一一对应')
  assert.deepEqual(defaultKeys, interfaceKeys, 'DEFAULT_THEME_CUSTOM_VARS 与 ThemeCustomVars 字段必须一一对应')

  for (const tplKey of ['graphite', 'acrylic']) {
    const patch = THEME_BASE_TEMPLATES[tplKey].patch
    assert.ok(typeof patch.radiusPop === 'number', `${tplKey} 模板应包含圆角参数`)
    assert.ok(typeof patch.capsuleTrackOpacity === 'number', `${tplKey} 模板应包含胶囊微件参数`)
    assert.ok(typeof patch.durMs === 'number', `${tplKey} 模板应包含动效参数`)
    assert.ok(typeof patch.volumeFillColor === 'string', `${tplKey} 模板应包含音量条填充色`)
  }
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.bgColor, '#19191d')
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.pageBgColor, '#131316')
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.accentColor, '#d4d4d8')

  const doc = JSON.parse(
    exportThemeCustomVarsJson(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true },
      { baseTheme: 'dark', now: new Date('2026-12-25T09:00:00+08:00') }
    )
  )
  assert.equal(doc.schemaVersion, 3)
  assert.equal(doc.app, 'DesktopHub-Lite')
  assert.equal(doc.baseTheme, 'dark')
  assert.equal(doc.origin, 'dark')
  assert.equal(doc.baseTemplate, 'graphite')
  assert.equal(Object.keys(doc.groups).length, THEME_PARAM_GROUPS.length)
  assert.ok(doc.v3 && typeof doc.v3 === 'object')
  assert.ok(doc.assets && typeof doc.assets === 'object')

  const groupedKeys = []
  for (const group of Object.values(doc.groups)) {
    assert.ok(typeof group.label === 'string' && group.label.trim().length > 0)
    for (const [k, item] of Object.entries(group.items)) {
      groupedKeys.push(k)
      assert.ok(typeof item.label === 'string' && /[\u4e00-\u9fa5]/.test(item.label), `${k} 应包含中文 label`)
      assert.ok(typeof item.usedIn === 'string' && /[\u4e00-\u9fa5]/.test(item.usedIn), `${k} 应包含中文 usedIn`)
      assert.ok(Array.isArray(item.cssVars) && item.cssVars.length > 0, `${k} 应包含非空 cssVars`)
      for (const cv of item.cssVars) {
        assert.match(cv, /^--[a-z0-9-]+$/, `${k} 的 CSS 变量名不合法: ${cv}`)
      }
    }
  }
  assert.deepEqual(groupedKeys.sort(), interfaceKeys, '导出 groups 必须 100% 覆盖全部基础参数且零冗余')
  assert.deepEqual(Object.keys(doc.params).sort(), interfaceKeys, '导出 params 必须 100% 覆盖全部基础参数')
})

test('applyThemeCustomVars 真实写入全部注册变量与 P0 护栏（关闭外壳 blur/透底保护/图片不透明度/tint 补齐）', async () => {
  const {
    CUSTOM_CSS_KEYS,
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_PARAM_REGISTRY,
    applyThemeCustomVars,
    createDefaultThemeCustomV3,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    const writtenUnion = new Set()
    for (const bgMode of ['solid', 'gradient', 'image']) {
      props.clear()
      applyThemeCustomVars({
        ...DEFAULT_THEME_CUSTOM_VARS,
        enabled: true,
        bgMode,
        blur: 22,
        bgOpacity: 40,
        gradientOpacity: 40,
        bgImageDataUrl: bgMode === 'image' ? SAMPLE_PNG_DATA_URL : '',
      })
      assert.equal(dataset.themeCustom, '1')
      assert.equal(dataset.themeCustomBg, bgMode)
      // P0：外壳 blur 必须强制为 none，仅页内弹层保留模糊
      assert.equal(props.get('--custom-shell-blur'), 'none', `${bgMode} 模式下外壳 blur 必须禁用`)
      assert.equal(props.get('--glass-outer-blur'), 'none')
      assert.ok(props.get('--custom-inner-blur')?.includes('blur(22px)'), '页内弹层模糊仍应保留')
      // P0：默认关闭「允许透底」时，壳体不透明度应被钳位至 >= 0.96
      const shellBg = props.get('--custom-shell-bg')
      assert.match(shellBg, /rgba\(\d+,\s*\d+,\s*\d+,\s*0\.960\)/, `${bgMode} 默认透底保护应为 0.960`)
      for (const key of props.keys()) writtenUnion.add(key)
    }

    // P0：打开「允许透底」后，图片模式下 bgOpacity 真实生效（修 S8）
    const seeThroughV3 = createDefaultThemeCustomV3()
    seeThroughV3.glass.allowSeeThrough = true
    applyThemeCustomVars(
      {
        ...DEFAULT_THEME_CUSTOM_VARS,
        enabled: true,
        bgMode: 'image',
        bgOpacity: 50,
        bgImageDataUrl: SAMPLE_PNG_DATA_URL,
      },
      seeThroughV3
    )
    assert.match(props.get('--custom-shell-bg'), /0\.500/, '允许透底时图片模式应真实响应 bgOpacity=50%')

    // P0：语义微色 4 项（sky/teal/violet/cyan）全部接管
    for (const name of ['sky', 'teal', 'violet', 'cyan']) {
      assert.ok(props.get(`--tint-${name}`), `应写入 --tint-${name}`)
      assert.ok(props.get(`--tint-${name}-weak`), `应写入 --tint-${name}-weak`)
      assert.ok(props.get(`--tint-${name}-border`), `应写入 --tint-${name}-border`)
    }

    const declaredCssVars = new Set()
    for (const meta of Object.values(THEME_PARAM_REGISTRY)) {
      for (const cv of meta.cssVars) declaredCssVars.add(cv)
    }
    const missingWritten = [...declaredCssVars].filter((cv) => !writtenUnion.has(cv))
    assert.deepEqual(missingWritten, [], `未写入的注册表 CSS 变量: ${missingWritten.join(', ')}`)

    for (const dead of ['--sb-card', '--sb-ime-bg', '--sb-ime-ink', '--sb-clear-ink']) {
      assert.equal(CUSTOM_CSS_KEYS.includes(dead), false)
    }

    // 禁用后变量与 data-* 标记零残留
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false })
    assert.equal(dataset.themeCustom, undefined)
    assert.equal(dataset.zoneCollapsed, undefined)
    assert.equal(dataset.textShadowActive, undefined)
    assert.equal(dataset.sheetActive, undefined)
    assert.equal(props.size, 0, `禁用后应清空全部 CSS 变量，残留: ${[...props.keys()].join(', ')}`)
  } finally {
    globalThis.document = prevDoc
  }
})

test('P1 全量能力：5 分区背景、高级渐变、按钮四态阴影、文字阴影、立体层次、控件、字体防注入、图标 10 分类与图表色板', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    buildAdvancedGradientCss,
    buildButtonShadowCss,
    buildTextShadowSet,
    createDefaultThemeCustomV3,
    normalizeThemeCustomV3,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const { putCachedThemeAssetSync, clearThemeAssetMemoryCache, parseImageDataUrl } =
    await loadTsModule('src/lib/themeAssets.ts')

  clearThemeAssetMemoryCache()
  const parsedWebp = parseImageDataUrl(SAMPLE_WEBP_DATA_URL)
  putCachedThemeAssetSync({
    id: parsedWebp.id,
    mime: parsedWebp.mime,
    base64: parsedWebp.base64,
    dataUrl: parsedWebp.dataUrl,
    sha256: parsedWebp.sha256,
    bytes: parsedWebp.bytes,
    width: 120,
    height: 80,
    createdAt: Date.now(),
  })

  // 高级渐变 4 种类型
  for (const type of ['linear', 'radial', 'conic', 'mesh']) {
    const css = buildAdvancedGradientCss({
      enabled: true,
      type,
      angle: 120,
      cx: 40,
      cy: 30,
      shape: 'circle',
      stops: [
        { color: '#33222f', alpha: 96, pos: 0 },
        { color: '#1f1c2e', alpha: 96, pos: 50 },
        { color: '#141216', alpha: 96, pos: 100 },
      ],
    })
    const expectedPrefix = type === 'mesh' ? 'radial-gradient(' : `${type}-gradient(`
    assert.ok(css.startsWith(expectedPrefix), `${type} 渐变应生成 ${expectedPrefix}`)
  }

  // 按钮 7 档阴影
  for (const preset of ['auto', 'none', 'soft', 'lifted', 'inset', 'neon', 'custom']) {
    const sh = buildButtonShadowCss(
      { preset, x: 2, y: 4, blur: 10, spread: 1, color: '#34d399', opacity: 50, inset: false },
      '#d4d4d8',
      '#f87171',
      'primary',
      '#ffffff',
      0.1
    )
    assert.ok(typeof sh === 'string' && sh.length > 0, `${preset} 按钮阴影应有效`)
  }

  // 文字阴影 5 档预设
  assert.equal(buildTextShadowSet({ preset: 'none', body: { x: 0, y: 1, blur: 2, color: '#000000', opacity: 50 }, headingSync: false, heading: { x: 0, y: 1, blur: 4, color: '#000000', opacity: 60 }, metricSync: true, metric: { x: 0, y: 1, blur: 2, color: '#000000', opacity: 50 } }, '#d4d4d8').active, false)
  for (const preset of ['legible', 'emboss', 'glow', 'custom']) {
    const res = buildTextShadowSet(
      {
        preset,
        body: { x: 1, y: 2, blur: 4, color: '#000000', opacity: 65 },
        headingSync: false,
        heading: { x: 0, y: 2, blur: 8, color: '#34d399', opacity: 80 },
        metricSync: false,
        metric: { x: 1, y: 1, blur: 3, color: '#111111', opacity: 70 },
      },
      '#34d399'
    )
    assert.equal(res.active, true, `${preset} 文字阴影应激活`)
    assert.notEqual(res.body, 'none')
    assert.notEqual(res.heading, 'none')
    assert.notEqual(res.metric, 'none')
  }

  // 字体白名单防 CSS 注入
  const injected = normalizeThemeCustomV3({
    typography: { fontSans: 'custom', fontSansCustom: 'Arial; background:url(javascript:1)' },
  })
  assert.equal(injected.typography.fontSansCustom, '', '非法字体字符必须被白名单清空')

  const v3 = createDefaultThemeCustomV3()
  v3.zones.collapsed.source = 'image'
  v3.zones.collapsed.assetId = parsedWebp.id
  v3.zones.collapsed.fit = 'tile'
  v3.zones.collapsed.posX = 25
  v3.zones.collapsed.posY = 75
  v3.zones.collapsed.scale = 120
  v3.zones.collapsed.tintColor = '#34d399'
  v3.zones.collapsed.tintOpacity = 20
  v3.zones.expanded.source = 'gradient'
  v3.zones.expanded.gradient.enabled = true
  v3.zones.expanded.gradient.type = 'conic'
  v3.buttons.borderWidth = 1.5
  v3.buttons.kinds.primary.hover.shadow.preset = 'neon'
  v3.typography.textShadow.preset = 'legible'
  v3.elevation.sheetInset = 8
  v3.elevation.sheetOpacity = 70
  v3.elevation.cardBorderStyle = 'dashed'
  v3.elevation.innerGlowSize = 10
  v3.elevation.innerGlowOpacity = 25
  v3.controls.scrollbarWidth = 6
  v3.icons.categoryAccentScope = 'icon+selected'
  v3.icons.categoryAccents.sticky = '#fbbf24'
  v3.icons.categoryAccents.expenses = '#34d399'
  v3.charts.mode = 'accent-ramp'

  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3)
    assert.equal(dataset.zoneCollapsed, 'image')
    assert.equal(dataset.zoneExpanded, 'gradient')
    assert.equal(props.get('--z-collapsed-img-size'), 'auto')
    assert.equal(props.get('--z-collapsed-img-repeat'), 'repeat')
    assert.equal(props.get('--z-collapsed-img-pos'), '25% 75%')
    assert.ok(props.get('--z-collapsed-img-scale')?.includes('scale(1.200)'))
    assert.ok(props.get('--z-collapsed-tint')?.includes('rgba('))
    assert.ok(props.get('--z-expanded-grad')?.startsWith('conic-gradient('))
    assert.equal(props.get('--btn-bw'), '1.5px')
    assert.ok(props.get('--btn-primary-hover-sh')?.includes('0 0 12px'))
    assert.equal(dataset.textShadowActive, '1')
    assert.notEqual(props.get('--custom-text-shadow'), 'none')
    assert.notEqual(props.get('--custom-heading-shadow'), 'none')
    assert.notEqual(props.get('--custom-metric-shadow'), 'none')
    assert.equal(dataset.sheetActive, '1')
    assert.equal(props.get('--sheet-inset'), '8px')
    assert.equal(props.get('--card-bs'), 'dashed')
    assert.ok(props.get('--inner-glow')?.includes('inset 0 0 10px'))
    assert.equal(props.get('--scrollbar-w'), '6px')
    assert.equal(dataset.catAccent, 'icon+selected')
    assert.equal(props.get('--cat-sticky'), '#fbbf24')
    assert.equal(props.get('--cat-expenses'), '#34d399')
    assert.ok(props.get('--chart-1'))
    assert.ok(props.get('--chart-ramp-1'))
  } finally {
    globalThis.document = prevDoc
    clearThemeAssetMemoryCache()
  }
})

test('导出 v3 图片去重仅存一份、校验魔数与 SHA-256 防篡改，并 100% 兼容导入 v1/v2', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    buildThemeExportFileName,
    createDefaultThemeCustomV3,
    exportThemeCustomVarsJson,
    parseImportedThemeCustomVarsJson,
    parseImportedThemeDocument,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const { parseImageDataUrl, putCachedThemeAssetSync, clearThemeAssetMemoryCache } =
    await loadTsModule('src/lib/themeAssets.ts')

  clearThemeAssetMemoryCache()
  assert.equal(
    buildThemeExportFileName(new Date('2026-12-22T17:45:09')),
    'desktophub-theme-20261222-174509.json'
  )

  const parsedPng = parseImageDataUrl(SAMPLE_PNG_DATA_URL)
  putCachedThemeAssetSync({
    id: parsedPng.id,
    mime: parsedPng.mime,
    base64: parsedPng.base64,
    dataUrl: parsedPng.dataUrl,
    sha256: parsedPng.sha256,
    bytes: parsedPng.bytes,
    width: 64,
    height: 64,
    createdAt: Date.now(),
  })
  const v3 = createDefaultThemeCustomV3()
  v3.baseTemplate = 'acrylic'
  v3.backdropAssetId = parsedPng.id
  // 多个分区复用同一张图，导出时顶层 assets 仍只应出现 1 次
  v3.zones.collapsed.source = 'image'
  v3.zones.collapsed.assetId = parsedPng.id
  v3.zones.expanded.source = 'image'
  v3.zones.expanded.assetId = parsedPng.id

  const exportedText = exportThemeCustomVarsJson(
    { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: SAMPLE_PNG_DATA_URL },
    { baseTheme: 'acrylic', v3 }
  )
  const exported = JSON.parse(exportedText)
  assert.equal(exported.schemaVersion, 3)
  assert.equal(exported.params.bgImageDataUrl, '', 'params 中不得重复内嵌 base64')
  assert.equal(exported.groups.backdrop.items.bgImageDataUrl.value, `asset:${parsedPng.id}`)
  assert.deepEqual(Object.keys(exported.assets), [parsedPng.id], '多分区复用同图只应写入 1 条资产')
  assert.equal(exportedText.split(SAMPLE_PNG_B64).length - 1, 1, '导出 JSON 中图片 base64 只能出现 1 次')

  // 历史兼容：params 优先级严格高于旧 groups（仅当 params 缺键时才回退 groups），彻底根治 AI 改了 params 被旧 groups 反杀
  exported.groups.surface.items.bgColor.value = '#ff0000'
  exported.params.bgColor = '#2a2433'
  exported.params.popBgOpacity = 72
  exported.groups.border.items.shadowStrength.value = 80
  exported.params.volumeFillColor = '#34d399'
  exported.params.radiusPop = 24
  // 删除 params 中的 shadowStrength 以验证缺键回退旧 groups
  delete exported.params.shadowStrength
  const parsedV3 = parseImportedThemeDocument(JSON.stringify(exported))
  assert.equal(parsedV3.schemaVersion, 3)
  assert.equal(parsedV3.vars.bgColor, '#2a2433', 'params 优先级必须高于旧 groups')
  assert.equal(parsedV3.vars.popBgOpacity, 72)
  assert.equal(parsedV3.vars.shadowStrength, 80, 'params 缺失某键时应回退旧 groups')
  assert.equal(parsedV3.vars.radiusPop, 24)
  assert.equal(parsedV3.vars.bgImageDataUrl, SAMPLE_PNG_DATA_URL)
  assert.equal(parsedV3.v3.backdropAssetId, parsedPng.id)

  // SHA-256 篡改必须报错（绝不静默丢图）
  const tampered = structuredClone(exported)
  tampered.assets[parsedPng.id].sha256 = '0'.repeat(64)
  assert.throws(() => parseImportedThemeDocument(JSON.stringify(tampered)), /SHA-256/)

  // 伪造 SVG 拒绝导入
  assert.throws(() =>
    parseImportedThemeDocument(
      JSON.stringify({
        bgColor: '#19191d',
        bgImageDataUrl: `data:image/svg+xml;base64,${Buffer.from('<svg></svg>').toString('base64')}`,
      })
    )
  )

  // 兼容旧版 v2（带内嵌 bgImageDataUrl 自动升格去重至 assets）
  const legacyV2 = parseImportedThemeDocument(
    JSON.stringify({
      schemaVersion: 2,
      params: { bgColor: '#251e26', bgMode: 'image', bgImageDataUrl: SAMPLE_PNG_DATA_URL },
    })
  )
  assert.equal(legacyV2.schemaVersion, 2)
  assert.equal(legacyV2.v3.backdropAssetId, parsedPng.id)
  assert.ok(parsedPng.id in legacyV2.assets)

  // 兼容旧版 v1 { theme } 与扁平对象
  const legacyWrapped = parseImportedThemeCustomVarsJson(
    JSON.stringify({
      schema: 'desktophub-lite-theme-v2',
      theme: { bgColor: '#1f1f24', bgOpacity: 88, accentColor: '#fbbf24' },
    })
  )
  assert.equal(legacyWrapped.bgColor, '#1f1f24')
  assert.equal(legacyWrapped.bgOpacity, 88)
  assert.equal(legacyWrapped.accentColor, '#fbbf24')

  const legacyFlat = parseImportedThemeCustomVarsJson(
    JSON.stringify({ bgColor: '#23201e', blur: 12, textPrimary: '#f5f0e8' })
  )
  assert.equal(legacyFlat.bgColor, '#23201e')
  assert.equal(legacyFlat.blur, 12)
  assert.throws(() => parseImportedThemeCustomVarsJson('not-json'))
  assert.throws(() => parseImportedThemeCustomVarsJson(JSON.stringify({ foo: 'bar' })))
  clearThemeAssetMemoryCache()
})

test('静态源码契约：刘海裁剪层、dark-only 补齐、图表接管、面板极简与 Rust 资产模块就位', () => {
  const skin = fs.readFileSync(path.join(root, 'src/features/island/motion/LiquidSkin.tsx'), 'utf8')
  assert.ok(skin.includes('liquid-skin-backdrop') && skin.includes('backdropRef.current.style.clipPath'), 'LiquidSkin 必须渲染并同帧同步刘海裁剪背景层')
  assert.ok(skin.includes('--custom-highlight-color') && skin.includes('--custom-top-sheen-alpha'), '刘海顶光必须接管自定义变量')

  const baseCss = fs.readFileSync(path.join(root, 'src/styles/base.css'), 'utf8')
  const deskCss = fs.readFileSync(path.join(root, 'src/styles/desk-theme.css'), 'utf8')
  const customCss = fs.readFileSync(path.join(root, 'src/styles/theme-custom.css'), 'utf8')
  assert.ok(!baseCss.includes(":root[data-theme='dark'] :focus-visible"), 'base.css 焦点环应同步覆盖 custom')
  assert.ok(!baseCss.includes(":root[data-theme='dark'] ::-webkit-scrollbar-thumb"), 'base.css 滚动条应同步覆盖 custom')
  assert.ok(deskCss.includes("[data-theme='custom']"), 'desk-theme.css 应同步覆盖 custom')
  assert.ok(!customCss.includes('.island-ctx-menu'), 'theme-custom.css 不得新增右键菜单规则')
  assert.ok(customCss.includes('backdrop-filter: none !important'), '外壳必须关闭无效 backdrop-filter')
  assert.ok(customCss.includes('--custom-inner-blur'), '页内弹层应保留 innerBlur')
  assert.ok(customCss.includes('--custom-text-shadow') && customCss.includes('--custom-heading-shadow'), '必须应用文字阴影变量')

  const expenseTypes = fs.readFileSync(path.join(root, 'src/features/expenses/types.ts'), 'utf8')
  const trafficChart = fs.readFileSync(path.join(root, 'src/features/routing/trafficChart.ts'), 'utf8')
  assert.ok(expenseTypes.includes('var(--chart-1'), '消费图表分类色应接管 --chart-*')
  assert.ok(trafficChart.includes('var(--chart-ramp-1'), '分流流量图色阶应接管 --chart-ramp-*')
  assert.ok(trafficChart.includes("DIRECT_SLICE_COLOR = 'var(--success)'"), '直连语义绿必须保留')

  const panel = fs.readFileSync(path.join(root, 'src/features/settings/ThemeCustomPanel.tsx'), 'utf8')
  assert.ok(panel.includes('data-theme-reset-safe="1"'), '必须保留独立高对比恢复默认按钮')
  assert.ok(panel.includes("invokeHost<string | null>('export_theme_custom_json'"), '导出必须优先走原生保存文件对话框命令')
  assert.ok(panel.includes('upsertImportedThemePresetAsync') && panel.includes('保存预设'))
  assert.ok(!panel.includes('hint='), 'ThemeCustomPanel 不应堆砌 hint 说明文案')

  const rustAssets = fs.readFileSync(path.join(root, 'src-tauri/src/theme_assets.rs'), 'utf8')
  for (const cmd of [
    'pub fn theme_asset_save',
    'pub fn theme_asset_load',
    'pub fn theme_asset_delete',
    'pub fn theme_asset_list',
    'pub fn theme_asset_prune',
  ]) {
    assert.ok(rustAssets.includes(cmd), `theme_assets.rs 缺少命令: ${cmd}`)
  }
  assert.ok(rustAssets.includes('detect_image_format') && rustAssets.includes('validate_asset_id') && rustAssets.includes('#[cfg(test)]'))

  // 确认核心预设不含黑蓝调残留（覆盖聚合入口与 theme-custom/ 全部子模块）
  const themeCustomDir = path.join(root, 'src/lib/theme-custom')
  const themeCustomFiles = fs
    .readdirSync(themeCustomDir)
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => path.join(themeCustomDir, f))
  const varsTs = [
    path.join(root, 'src/lib/themeCustomVars.ts'),
    ...themeCustomFiles,
  ]
    .map((p) => fs.readFileSync(p, 'utf8'))
    .join('\n')
  assert.ok(!varsTs.includes('aurora-teal'), '应移除黑蓝调预设 aurora-teal')
  assert.ok(!varsTs.includes('冰蓝白'), '应移除黑蓝调文字/描边预设冰蓝白')
})

test('主题严格互斥与 JSON 预设库（导入/多预设/切换/另存/删除/迁移）', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_CUSTOM_MIGRATED_STORAGE_KEY,
    THEME_CUSTOM_VARS_STORAGE_KEY,
    applyThemeCustomVars,
    deleteThemeCustomPreset,
    exportThemeCustomVarsJson,
    loadThemeCustomPresets,
    migrateLegacyCustomThemeIfNeeded,
    saveCurrentAsThemePreset,
    selectThemeCustomPreset,
    syncThemeCustomVarsForTheme,
    upsertImportedThemePreset,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const store = new Map()
  const fakeWindow = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    addEventListener: () => {},
  }
  const { doc, props, dataset } = createFakeDocument()
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  globalThis.window = fakeWindow
  globalThis.document = doc
  try {
    store.set(
      THEME_CUSTOM_VARS_STORAGE_KEY,
      JSON.stringify({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgColor: '#221f26' })
    )
    const mig = migrateLegacyCustomThemeIfNeeded('dark')
    assert.equal(mig.migrated, true)
    assert.equal(mig.shouldSwitchToCustom, true)
    assert.equal(store.get(THEME_CUSTOM_MIGRATED_STORAGE_KEY), '1')
    assert.equal(loadThemeCustomPresets().presets.filter((p) => p.source !== 'builtin').length, 1)
    assert.equal(loadThemeCustomPresets().presets.filter((p) => p.source === 'builtin').length, 3)

    for (const builtin of ['dark', 'lumina']) {
      dataset.theme = builtin
      syncThemeCustomVarsForTheme(builtin)
      assert.equal(dataset.themeCustom, undefined, `内置主题 ${builtin} 下不得挂 data-theme-custom`)
      assert.equal(props.size, 0, `内置主题 ${builtin} 下不得残留自定义 CSS 变量`)
    }

    dataset.theme = 'custom'
    syncThemeCustomVarsForTheme('custom')
    assert.equal(dataset.themeCustom, '1')
    assert.ok(props.size > 0)

    const v3Json = exportThemeCustomVarsJson(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, accentColor: '#f59e0b' },
      { baseTheme: 'custom', presetName: '暖金夜幕' }
    )
    const imp1 = upsertImportedThemePreset(v3Json, 'desktophub-theme-20261225.json')
    assert.equal(imp1.preset.name, '暖金夜幕')
    assert.equal(imp1.store.activePresetId, imp1.preset.id)

    const imp2 = upsertImportedThemePreset(
      JSON.stringify({ bgColor: '#1e2422', accentColor: '#34d399' }),
      'forest-moss.json'
    )
    assert.equal(imp2.preset.name, 'forest-moss')
    const imp3 = upsertImportedThemePreset(
      JSON.stringify({ bgColor: '#261e20', accentColor: '#fb7185' }),
      'forest-moss.json'
    )
    assert.equal(imp3.preset.name, 'forest-moss (2)')

    const saved = saveCurrentAsThemePreset('手调方案', { ...DEFAULT_THEME_CUSTOM_VARS, bgColor: '#2d2926' })
    assert.equal(saved.preset.source, 'saved')
    const switched = selectThemeCustomPreset(imp1.preset.id)
    assert.equal(switched.vars?.accentColor, '#f59e0b')
    const afterDel = deleteThemeCustomPreset(imp1.preset.id)
    assert.equal(afterDel.activePresetId, null)
    assert.equal(afterDel.presets.some((p) => p.id === imp1.preset.id), false)
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDoc
  }
})

test('批次1回归：fontWeightBase/Strong 永不为 NaN、导出零 null、同心圆角契约完整', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    exportThemeCustomVarsJson,
    normalizeThemeCustomV3,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const cases = [
    { input: {}, base: 400, strong: 600 },
    { input: { fontWeightBase: 300, fontWeightStrong: 500 }, base: 300, strong: 500 },
    { input: { fontWeightBase: 600, fontWeightStrong: 800 }, base: 600, strong: 800 },
    { input: { fontWeightBase: 460, fontWeightStrong: 640 }, base: 500, strong: 600 },
    { input: { fontWeightBase: 100, fontWeightStrong: 950 }, base: 300, strong: 800 },
    { input: { fontWeightBase: null, fontWeightStrong: null }, base: 400, strong: 600 },
    { input: { fontWeightBase: '', fontWeightStrong: undefined }, base: 400, strong: 600 },
    { input: { fontWeightBase: 'NaN', fontWeightStrong: Number.NaN }, base: 400, strong: 600 },
  ]
  for (const c of cases) {
    const norm = normalizeThemeCustomV3({ typography: c.input })
    assert.equal(Number.isFinite(norm.typography.fontWeightBase), true, `fontWeightBase 不应为 NaN: ${JSON.stringify(c.input)}`)
    assert.equal(Number.isFinite(norm.typography.fontWeightStrong), true, `fontWeightStrong 不应为 NaN: ${JSON.stringify(c.input)}`)
    assert.equal(norm.typography.fontWeightBase, c.base)
    assert.equal(norm.typography.fontWeightStrong, c.strong)
  }

  const exported = JSON.parse(
    exportThemeCustomVarsJson({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true })
  )
  assert.equal(typeof exported.v3.typography.fontWeightBase, 'number')
  assert.equal(typeof exported.v3.typography.fontWeightStrong, 'number')
  assert.equal(exported.v3.typography.fontWeightBase, 400)
  assert.equal(exported.v3.typography.fontWeightStrong, 600)

  const { doc, props } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    applyThemeCustomVars(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, radiusPop: 18, radiusCard: 12, radiusChip: 8 },
      normalizeThemeCustomV3({ typography: { fontWeightBase: 460, fontWeightStrong: 740 } })
    )
    assert.equal(props.get('--fw-base'), '500')
    assert.equal(props.get('--fw-strong'), '700')
    assert.equal(props.get('--r-shell'), '18px')
    assert.equal(props.get('--r-pop'), 'var(--r-shell)')
    assert.ok(props.get('--r-sheet')?.includes('max(6px, calc(var(--r-shell) -'))
    // 默认 lockConcentric=false：直接输出真实圆角值，不再强钳死在 8px/12px
    assert.equal(props.get('--r-card'), '12px')
    assert.equal(props.get('--r-menu'), '12px')
    assert.equal(props.get('--r-control'), '8px')
    assert.equal(props.get('--btn-radius'), '8px')
    assert.equal(props.get('--r-inner'), '6px')
    assert.equal(props.get('--r-badge'), '4px')
    assert.equal(props.get('--r-pill'), '9999px')
    assert.equal(props.get('--btn-press-scale'), '0.97')
    assert.equal(props.get('--btn-press-transform'), 'scale(0.97)')

    // 开启 lockConcentric=true 时仍按同心公式自动钳位
    applyThemeCustomVars(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, radiusPop: 18, radiusCard: 12, radiusChip: 18 },
      normalizeThemeCustomV3({ radius: { lockConcentric: true } })
    )
    assert.ok(props.get('--r-card')?.includes('min(var(--r-card-base, 12px), max(6px, calc(var(--r-shell) - 6px)))'))
    assert.ok(props.get('--r-control')?.includes('min(var(--btn-radius-base, 8px), max(4px, calc(var(--r-card) - 4px)))'))
    assert.equal(props.get('--btn-radius-base'), '18px')
    assert.equal(props.get('--r-inner'), 'max(4px, calc(var(--r-control) - 2px))')

    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false })
    assert.equal(props.size, 0, `禁用后同心圆角与新增变量应全部清理，残留: ${[...props.keys()].join(', ')}`)
  } finally {
    globalThis.document = prevDoc
  }
})

test('批次1回归：像素底座 Token、UiButton/ui-primitives、12项 v3 断层根治与旧覆盖清理', () => {
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
  const tokensCss = read('src/styles/tokens.css')
  const tailwindCfg = read('tailwind.config.ts')
  const globalTs = read('src/styles/global.ts')
  const lightTs = read('src/styles/light.ts')
  const uiPrimitives = read('src/styles/ui-primitives.css')
  const uiButton = read('src/components/UiButton.tsx')
  const segCtrl = read('src/components/SegmentedControl.tsx')
  const customCss = read('src/styles/theme-custom.css')
  const audioCss = read('src/features/audio/audio.css')
  const trafficChart = read('src/features/routing/TrafficChartView.tsx')

  for (const tok of [
    '--sp-1: 4px',
    '--sp-2: 8px',
    '--sp-3: 12px',
    '--sp-4: 16px',
    '--sp-5: 20px',
    '--sp-6: 24px',
    '--bar-ctrl-h: 28px',
    '--subwin-chrome-h: 36px',
    '--r-shell: 18px',
    '--r-sheet:',
    '--r-card:',
    '--r-menu:',
    '--r-control:',
    '--r-inner:',
    '--r-badge: 4px',
    '--r-pill: 9999px',
  ]) {
    assert.ok(tokensCss.includes(tok), `tokens.css 缺少令牌: ${tok}`)
  }

  for (const key of ['shell:', 'card:', 'menu:', 'control:', 'inner:', 'badge:', 'pill:']) {
    assert.ok(tailwindCfg.includes(key), `tailwind.config.ts borderRadius 缺少: ${key}`)
  }

  const stripCssComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '')
  const uiPrimitivesCode = stripCssComments(uiPrimitives)
  assert.ok(globalTs.includes('./ui-primitives.css'), 'global.ts 必须引入 ui-primitives.css')
  assert.ok(lightTs.includes('./ui-primitives.css'), 'light.ts 必须引入 ui-primitives.css')
  assert.ok(!/transition\s*:\s*all\b/i.test(uiPrimitivesCode), 'ui-primitives.css 严禁使用 transition: all')
  assert.ok(!uiPrimitivesCode.includes('@layer components'), 'ui-primitives.css 不得使用 @layer components')
  for (const cls of [
    '.dhl-btn-primary',
    '.dhl-btn-secondary',
    '.dhl-btn-ghost',
    '.dhl-btn-danger',
    '.dhl-btn-sm',
    '.dhl-btn-md',
    '.dhl-btn-lg',
    '.dhl-btn-icon',
    '.dhl-btn-pill',
    '.is-active',
    '.dhl-seg-sm',
    '.dhl-seg-md',
    '.dhl-subwin-chrome',
    '.dhl-page-toolbar',
  ]) {
    assert.ok(uiPrimitives.includes(cls), `ui-primitives.css 缺少公共类: ${cls}`)
  }
  assert.ok(uiButton.includes("export const UiButton") && uiButton.includes('UI_BUTTON_ICON_SIZE'))
  assert.ok(segCtrl.includes("size = 'md'") && segCtrl.includes('var(--r-inner, 6px)'))

  // theme-custom.css 断层核销
  for (const v of ['--custom-bg-image-pos', '--custom-bg-image-repeat', '--custom-bg-image-tint']) {
    assert.ok(customCss.includes(v), `theme-custom.css 应消费全局图片变量: ${v}`)
  }
  assert.ok(!customCss.includes('button.lg-glass-chip:not(.lg-glass-selected):not([data-theme-reset-safe'), '不应再对 button.lg-glass-chip 宽泛拍扁圆角')
  assert.ok(customCss.includes('.dhl-btn-primary') && customCss.includes('--btn-primary-rest-bg'))
  assert.ok(customCss.includes('.dhl-btn-secondary') && customCss.includes('--btn-secondary-rest-bg'))
  assert.ok(customCss.includes('.dhl-btn-ghost') && customCss.includes('--btn-ghost-rest-bg'))
  assert.ok(customCss.includes('.dhl-btn-danger') && customCss.includes('--btn-danger-rest-bg'))
  assert.ok(customCss.includes(':is(.dhl-btn-pill, .rounded-full)') && customCss.includes('var(--r-pill, 9999px) !important'))
  assert.ok(customCss.includes('acrylic-sheet .island-content') && customCss.includes('margin-left: 0;'))
  assert.ok(customCss.includes(".lg-glass-card:not([data-surface-variant='shell'])"))
  assert.ok(customCss.includes("[data-surface-variant='shell']") && customCss.includes('border-style: var(--shell-bs, solid) !important;'))
  assert.ok(customCss.includes(':is(.seg, .dhl-seg) > .glass-lens-host') && !customCss.includes('.seg:not(:has(> .glass-lens-host)) .seg-thumb'))
  for (const target of [
    '.translation-window',
    '.sticky-win-root',
    '.ql-window-root',
    '.imgprev-root',
    '.themed-select-menu',
    '.overflow-chip-menu',
    '.dhl-island-popover',
    '.row-ctx-menu',
    '.app-name-tip',
  ]) {
    assert.ok(customCss.includes(target), `theme-custom.css 应覆盖副窗/Portal: ${target}`)
  }
  assert.ok(customCss.includes(":has(> .glass-lens-host):has(:is([data-page='applications']"))

  // acrylic-theme.css 已彻底删除
  assert.equal(fs.existsSync(path.join(root, 'src/styles/acrylic-theme.css')), false, 'acrylic-theme.css 必须已删除')

  // audio.css & TrafficChartView.tsx 局部硬编码清理
  assert.ok(audioCss.includes('var(--scrollbar-w') && audioCss.includes('var(--scrollbar-thumb'))
  assert.ok(trafficChart.includes('var(--chart-track, var(--glass-chip-bg))'))
})

test('P2：textures 2 层、程序化纹理确定性、零 feTurbulence', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    createDefaultThemeCustomV3,
    normalizeThemeCustomV3,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const { renderProceduralTexturePixels } = await loadTsModule('src/lib/themeTextures.ts')

  // 归一化限制最多 2 层，超出截断、越界钳位
  const norm = normalizeThemeCustomV3({
    textures: [
      { kind: 'grain', seed: 99999, intensity: 150, scale: 10, angle: 400, blend: 'overlay', tint: '#d4c4b0', zones: ['collapsed', 'invalid', 'expanded'] },
      { kind: 'wood', seed: -5, intensity: 24, scale: 150, angle: 35, blend: 'soft-light', tint: 'auto', zones: ['settings'] },
      { kind: 'stone', seed: 77, intensity: 50 },
    ],
  })
  assert.equal(norm.textures.length, 2, '质感叠层最多保留 2 层')
  assert.equal(norm.textures[0].seed, 9999)
  assert.equal(norm.textures[0].intensity, 100)
  assert.equal(norm.textures[0].scale, 25)
  assert.equal(norm.textures[0].angle, 360)
  assert.deepEqual(norm.textures[0].zones, ['collapsed', 'expanded'])
  assert.equal(norm.textures[1].kind, 'wood')
  assert.equal(norm.textures[1].seed, 0)
  assert.deepEqual(norm.textures[1].zones, ['settings'])

  // Mulberry32 确定性验证：同 seed 像素完全一致，不同 seed 不一致，且全部 5 类纹理有非零 Alpha
  for (const kind of ['grain', 'paper', 'brushed', 'wood', 'stone']) {
    const a = renderProceduralTexturePixels(kind, 1234, 30, '#e8dfd0', 32)
    const b = renderProceduralTexturePixels(kind, 1234, 30, '#e8dfd0', 32)
    const c = renderProceduralTexturePixels(kind, 4321, 30, '#e8dfd0', 32)
    assert.deepEqual(a, b, `${kind} 同 seed 应完全可复现`)
    assert.notDeepEqual(a, c, `${kind} 不同 seed 应产生不同纹理`)
    assert.ok(a.some((v, idx) => idx % 4 === 3 && v > 0), `${kind} 纹理不应全透明`)
  }

  // 变量与分区 dataset 生成 + 禁用彻底清理
  const v3 = createDefaultThemeCustomV3()
  v3.textures[0] = { ...v3.textures[0], kind: 'paper', intensity: 22, scale: 120, blend: 'multiply', zones: ['expanded'] }
  v3.textures[1] = { ...v3.textures[1], kind: 'brushed', intensity: 14, scale: 80, angle: 45, blend: 'soft-light', zones: ['settings'] }
  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, v3)
    assert.equal(props.get('--tx-1-opacity'), '0.220')
    assert.equal(props.get('--tx-1-blend'), 'multiply')
    assert.equal(props.get('--tx-1-size'), '307px 307px')
    assert.equal(dataset.tx1Expanded, '1')
    assert.equal(dataset.tx1Collapsed, undefined)
    assert.equal(props.get('--tx-2-opacity'), '0.140')
    assert.equal(dataset.tx2Settings, '1')

    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false })
    assert.equal(dataset.tx1Expanded, undefined)
    assert.equal(dataset.tx2Settings, undefined)
    assert.equal(props.get('--tx-1-opacity'), undefined)
    assert.equal(props.get('--tx-2-opacity'), undefined)
  } finally {
    globalThis.document = prevDoc
  }

  // 静态断言：严禁运行时 SVG 噪点滤镜（剥离注释后再扫描，覆盖 theme-custom/ 全部子模块）
  const themeCustomSubRels = fs
    .readdirSync(path.join(root, 'src/lib/theme-custom'))
    .filter((f) => f.endsWith('.ts'))
    .sort()
    .map((f) => `src/lib/theme-custom/${f}`)
  for (const rel of [
    'src/lib/themeTextures.ts',
    'src/lib/themeCustomVars.ts',
    ...themeCustomSubRels,
    'src/styles/theme-custom.css',
    'src/features/island/motion/LiquidSkin.tsx',
    'src/features/settings/theme-custom/ThemeTexturesSection.tsx',
  ]) {
    const raw = fs.readFileSync(path.join(root, rel), 'utf8')
    const stripped = rel.endsWith('.css')
      ? raw.replace(/\/\*[\s\S]*?\*\//g, '')
      : raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    assert.equal(/feTurbulence/i.test(stripped), false, `${rel} 严禁使用 feTurbulence 运行时滤镜`)
  }
})

test('P2：gradients.mesh 点位合成、低功耗 flow 默认值与 reduced-motion 停动保护', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    buildAdvancedGradientCss,
    createDefaultThemeCustomV3,
    normalizeThemeCustomV3,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const defaults = createDefaultThemeCustomV3()
  assert.equal(defaults.globalGradient.flow, 'off', '高级渐变 flow 默认必须关闭')
  assert.deepEqual(defaults.globalGradient.flowZones, ['expanded'], '收起态默认不流动')
  assert.equal(defaults.globalGradient.dither, true)
  assert.ok(defaults.globalGradient.meshPoints.length >= 2 && defaults.globalGradient.meshPoints.length <= 4)

  const meshNorm = normalizeThemeCustomV3({
    globalGradient: {
      enabled: true,
      type: 'mesh',
      flow: 'drift',
      flowSeconds: 120,
      meshPoints: [
        { color: '#3b2420', alpha: 90, x: 10, y: 20, r: 10 },
        { color: '#24201c', alpha: 88, x: 90, y: 80, r: 120 },
      ],
    },
  })
  assert.equal(meshNorm.globalGradient.flowSeconds, 60, 'flowSeconds 上限应钳位至 60')
  assert.equal(meshNorm.globalGradient.meshPoints[0].r, 20, 'mesh 点半径下限应钳位至 20')
  assert.equal(meshNorm.globalGradient.meshPoints[1].r, 100, 'mesh 点半径上限应钳位至 100')

  const meshCss = buildAdvancedGradientCss(meshNorm.globalGradient)
  assert.equal((meshCss.match(/radial-gradient\(/g) ?? []).length, 2)
  assert.ok(meshCss.includes('20% 20% at 10% 20%'))
  assert.ok(meshCss.includes('100% 100% at 90% 80%'))

  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'gradient' }, meshNorm)
    assert.equal(dataset.zoneFlowExpanded, 'drift')
    assert.equal(dataset.zoneFlowCollapsed, undefined, '收起态默认不得启动流动')
    assert.equal(props.get('--z-expanded-flow-dur'), '60s')
    assert.equal(dataset.gradDither, '1')
  } finally {
    globalThis.document = prevDoc
  }

  const customCss = fs.readFileSync(path.join(root, 'src/styles/theme-custom.css'), 'utf8')
  assert.ok(customCss.includes('@keyframes dh-grad-drift'))
  assert.ok(customCss.includes('@keyframes dh-grad-breathe'))
  assert.ok(
    customCss.includes('@media (prefers-reduced-motion: reduce)') &&
      customCss.includes(":root[data-reduced-motion='1']") &&
      customCss.includes('animation: none !important;'),
    '必须包含 prefers-reduced-motion 与 data-reduced-motion 一票否决停动规则'
  )
})

test('P2：effects.edgeLight 默认 hover 低功耗、参数钳位与外壳接入契约', async () => {
  const { createDefaultThemeCustomV3, normalizeThemeCustomV3 } = await loadTsModule('src/lib/themeCustomVars.ts')
  const defaults = createDefaultThemeCustomV3()
  const el = defaults.effects.edgeLight
  assert.equal(el.enabled, false)
  assert.equal(el.trigger, 'hover', 'custom 边缘流光默认必须为 hover 省电模式')
  assert.equal(el.settingsWindow, false)
  assert.equal(el.dotType, 'Rings')
  // Halo 暖色默认方案
  assert.equal(el.stain, '#47160a')
  assert.equal(el.hueA, '#ff963c')
  assert.equal(el.hueB, '#ff4f8f')
  assert.equal(el.bright, '#ffe178')

  const clamped = normalizeThemeCustomV3({
    effects: {
      edgeLight: {
        enabled: true,
        intensity: 999,
        reach: 5,
        flow: 999,
        guard: -20,
        hueW: 500,
        dotType: 'InvalidType',
        trigger: 'always',
        settingsWindow: true,
      },
    },
  }).effects.edgeLight
  assert.equal(clamped.intensity, 100)
  assert.equal(clamped.reach, 40)
  assert.equal(clamped.flow, 200)
  assert.equal(clamped.guard, 0)
  assert.equal(clamped.hueW, 120)
  assert.equal(clamped.dotType, 'Rings')
  assert.equal(clamped.trigger, 'always')
  assert.equal(clamped.settingsWindow, true)

  const innerLit = fs.readFileSync(path.join(root, 'src/features/island/components/IslandInnerLitLayer.tsx'), 'utf8')
  const islandEntry = fs.readFileSync(path.join(root, 'src/features/island/IslandEntry.tsx'), 'utf8')
  const settingsWin = fs.readFileSync(path.join(root, 'src/features/settings/SettingsWindow.tsx'), 'utf8')
  assert.ok(innerLit.includes('customEdgeLight') && innerLit.includes('uCustomOverlay'))
  assert.ok(innerLit.includes('evalDotFormula') && innerLit.includes("startTrigger === 'always'"))
  assert.ok(islandEntry.includes('customEdgeState.edgeLight.enabled') && islandEntry.includes('custom-tx-layer-2'))
  assert.ok(settingsWin.includes('customEdgeState.edgeLight.settingsWindow') && settingsWin.includes('surfaceMode="window"'))
})

test('P2：typography.fontScale 90–115 钳位、--fs-* 梯度令牌与收起态锁宽免疫', async () => {
  const { DEFAULT_THEME_CUSTOM_VARS, applyThemeCustomVars, normalizeThemeCustomV3 } =
    await loadTsModule('src/lib/themeCustomVars.ts')

  assert.equal(normalizeThemeCustomV3({}).typography.fontScale, 100)
  assert.equal(normalizeThemeCustomV3({ typography: { fontScale: 70 } }).typography.fontScale, 90)
  assert.equal(normalizeThemeCustomV3({ typography: { fontScale: 140 } }).typography.fontScale, 115)
  assert.equal(normalizeThemeCustomV3({ typography: { fontScale: 'bad' } }).typography.fontScale, 100)

  const { doc, props } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    applyThemeCustomVars(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true },
      normalizeThemeCustomV3({ typography: { fontScale: 110 } })
    )
    assert.equal(props.get('--font-scale'), '1.10')
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false })
    assert.equal(props.get('--font-scale'), undefined)
  } finally {
    globalThis.document = prevDoc
  }

  const tokensCss = fs.readFileSync(path.join(root, 'src/styles/tokens.css'), 'utf8')
  for (const tok of ['--font-scale: 1', '--fs-2xs:', '--fs-xs:', '--fs-sm:', '--fs-md:', '--fs-lg:', '--fs-xl:']) {
    assert.ok(tokensCss.includes(tok), `tokens.css 缺少字号缩放令牌：${tok}`)
  }

  const customCss = fs.readFileSync(path.join(root, 'src/styles/theme-custom.css'), 'utf8')
  assert.match(
    customCss,
    /\.island-hit-area:not\(\.expanded\)[\s\S]*?--font-scale:\s*1\s*!important/,
    '收起态胶囊必须强制锁定 --font-scale: 1 !important'
  )
})

test('P2：.dhtheme 主题包前后端契约与 5 套 v3 + 4 套 v2 真实主题只读兼容回归', async () => {
  const { buildThemePackExportFileName } = await loadTsModule('src/lib/themePack.ts')
  const fileName = buildThemePackExportFileName('宣纸墨韵', new Date('2026-12-25T15:30:45'))
  assert.equal(fileName, 'desktophub-宣纸墨韵-20261225-153045.dhtheme')

  const rustAssets = fs.readFileSync(path.join(root, 'src-tauri/src/theme_assets.rs'), 'utf8')
  for (const sym of [
    'pub async fn theme_pack_export',
    'pub async fn theme_pack_import',
    'pub fn export_theme_pack_to_path',
    'pub fn import_theme_pack_from_path',
    'MAX_THEME_PACK_BYTES',
    'MAX_THEME_PACK_UNCOMPRESSED_BYTES',
    'MAX_THEME_PACK_ENTRIES',
    'validate_theme_pack_entry_name',
    'D:\\codex\\DesktopHub-work\\tmp\\theme-pack-rust-tests',
  ]) {
    assert.ok(rustAssets.includes(sym), `theme_assets.rs 缺少 .dhtheme 契约符号：${sym}`)
  }

  // 只读兼容回归：读取 D:\DesktopHub-Data\themes\ 下全部 v3 与 v2 JSON（严禁任何写入）
  const userThemesDir = 'D:\\DesktopHub-Data\\themes'
  if (fs.existsSync(userThemesDir)) {
    const {
      applyThemeCustomVars,
      exportThemeCustomVarsJson,
      parseImportedThemeDocument,
    } = await loadTsModule('src/lib/themeCustomVars.ts')
    const jsonFiles = fs.readdirSync(userThemesDir).filter((n) => n.endsWith('.json')).sort()
    const v3Files = jsonFiles.filter((n) => n.startsWith('desktophub-v3-'))
    assert.ok(v3Files.length >= 5, `预期至少 5 套 v3 精品主题，实际 ${v3Files.length}`)

    const { doc, props } = createFakeDocument()
    const prevDoc = globalThis.document
    globalThis.document = doc
    try {
      for (const name of jsonFiles) {
        const raw = fs.readFileSync(path.join(userThemesDir, name), 'utf8')
        const rawDoc = JSON.parse(raw)
        const parsed = parseImportedThemeDocument(raw)
        assert.equal(parsed.v3.textures.length, 2, `${name} 升格后 textures 应带默认 2 层槽位`)
        const hasExplicitFontScale =
          rawDoc?.v3?.typography &&
          Object.prototype.hasOwnProperty.call(rawDoc.v3.typography, 'fontScale') &&
          rawDoc.v3.typography.fontScale !== undefined &&
          rawDoc.v3.typography.fontScale !== null
        if (hasExplicitFontScale) {
          const declaredScale = Number(rawDoc.v3.typography.fontScale)
          const clampedScale = Number.isFinite(declaredScale)
            ? Math.min(115, Math.max(90, Math.round(declaredScale)))
            : 100
          assert.ok(
            parsed.v3.typography.fontScale >= 90 && parsed.v3.typography.fontScale <= 115,
            `${name} 显式 fontScale 应落在 90..=115 合法区间，实际 ${parsed.v3.typography.fontScale}`
          )
          assert.equal(
            parsed.v3.typography.fontScale,
            clampedScale,
            `${name} 显式 fontScale 应与归一化结果一致`
          )
        } else {
          assert.equal(parsed.v3.typography.fontScale, 100, `${name} 默认 fontScale 应为 100`)
        }
        assert.equal(parsed.v3.effects.edgeLight.trigger, 'hover', `${name} 默认 edgeLight 触发应为 hover`)
        assert.equal(parsed.v3.globalGradient.flow, 'off', `${name} 默认 flow 应为 off`)
        applyThemeCustomVars(parsed.vars, parsed.v3)
        const expectedFontScaleCss = (parsed.v3.typography.fontScale / 100).toFixed(2)
        assert.equal(
          props.get('--font-scale'),
          expectedFontScaleCss,
          `${name} 应写入 --font-scale: ${expectedFontScaleCss}`
        )
        const reExported = JSON.parse(exportThemeCustomVarsJson(parsed.vars, { v3: parsed.v3 }))
        assert.equal(reExported.schemaVersion, 3, `${name} 重导出应为 v3`)
        assert.equal(Object.keys(reExported.params).length, 69, `${name} 必须保留 69 项兼容 params`)
      }
    } finally {
      globalThis.document = prevDoc
    }
  }
})

test('换图与更新预设回归：玄焰青烬分区覆写联动、全渐变主题换图、参数实时同步与清图', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    countOverriddenZones,
    createDefaultThemeCustomV3,
    resetAllZonesToInherit,
    syncImageZonesWithGlobalParam,
    syncZonesForGlobalImageClear,
    syncZonesForGlobalImageReplace,
    syncZonesForGlobalModeSwitch,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const { clearThemeAssetMemoryCache, parseImageDataUrl, putCachedThemeAssetSync } =
    await loadTsModule('src/lib/themeAssets.ts')

  clearThemeAssetMemoryCache()
  const makeRec = (dataUrl) => {
    const p = parseImageDataUrl(dataUrl)
    const rec = {
      id: p.id,
      mime: p.mime,
      base64: p.base64,
      dataUrl: p.dataUrl,
      sha256: p.sha256,
      bytes: p.bytes,
      width: 64,
      height: 64,
      createdAt: Date.now(),
    }
    putCachedThemeAssetSync(rec)
    return rec
  }
  const oldA = makeRec(SAMPLE_PNG_DATA_URL)
  const oldB = makeRec(SAMPLE_WEBP_DATA_URL)
  const newImg = makeRec(SAMPLE_JPEG_DATA_URL)

  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  dataset.theme = 'custom'
  try {
    // 复刻「玄焰青烬」5 分区结构
    const v3 = createDefaultThemeCustomV3()
    v3.backdropAssetId = oldA.id
    v3.zones.collapsed.source = 'gradient'
    v3.zones.popover.source = 'solid'
    v3.zones.expanded = { ...v3.zones.expanded, source: 'image', assetId: oldA.id, imageOpacity: 92, dim: 18, imageBlur: 0 }
    v3.zones.settings = { ...v3.zones.settings, source: 'image', assetId: oldB.id, posY: 46, imageOpacity: 88, dim: 28, imageBlur: 0 }
    v3.zones.windows = { ...v3.zones.windows, source: 'image', assetId: oldB.id, posY: 46, imageOpacity: 84, dim: 34, imageBlur: 0 }

    const baseVars = { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: oldA.dataUrl }
    assert.equal(countOverriddenZones(v3.zones), 5)

    // 1) 不换图直接调整全局图片参数：同步写入各图片分区且保留各自独立 assetId
    const patchedZones = syncImageZonesWithGlobalParam(v3.zones, {
      imageBlur: 'auto',
      dim: 'auto',
      imageOpacity: 'auto',
      posX: 22,
      scale: 135,
    })
    assert.equal(patchedZones.expanded.assetId, oldA.id, '调全局参数不得破坏展开态独立图片')
    assert.equal(patchedZones.settings.assetId, oldB.id, '调全局参数不得破坏设置窗独立图片')
    applyThemeCustomVars(
      { ...baseVars, bgImageBlur: 9, bgImageDim: 45, bgImageOpacity: 60 },
      { ...v3, zones: patchedZones }
    )
    assert.equal(props.get('--z-expanded-img-filter'), 'blur(9px)')
    assert.equal(props.get('--z-settings-img-dim'), '0.450')
    assert.equal(props.get('--z-windows-img-opacity'), '0.600')
    assert.equal(props.get('--z-settings-img-pos'), '22% 46%')
    assert.ok(props.get('--z-windows-img-scale')?.includes('scale(1.'))
    assert.equal(props.get('--z-expanded-img'), `url("${oldA.dataUrl}")`)
    assert.equal(props.get('--z-settings-img'), `url("${oldB.dataUrl}")`)

    // 2) 更换全局背景图：expanded/settings/windows 同步跟随新图，保留 collapsed=gradient 与 popover=solid
    const rep = syncZonesForGlobalImageReplace(v3.zones)
    assert.deepEqual([...rep.syncedZoneIds].sort(), ['expanded', 'settings', 'windows'])
    assert.equal(rep.zones.collapsed.source, 'gradient')
    assert.equal(rep.zones.popover.source, 'solid')
    applyThemeCustomVars(
      { ...baseVars, bgImageDataUrl: newImg.dataUrl },
      { ...v3, backdropAssetId: newImg.id, zones: rep.zones }
    )
    assert.equal(props.get('--custom-bg-image-url'), `url("${newImg.dataUrl}")`)
    assert.equal(props.get('--z-expanded-img'), `url("${newImg.dataUrl}")`)
    assert.equal(props.get('--z-settings-img'), `url("${newImg.dataUrl}")`)
    assert.equal(props.get('--z-windows-img'), `url("${newImg.dataUrl}")`)
    assert.equal(dataset.zoneCollapsed, 'gradient')
    assert.equal(dataset.zonePopover, 'solid')

    // 3) 若某分区原本是图片（如 collapsed），清除全局图或切离 image 模式均会解除图片覆盖
    const withCollapsedImg = structuredClone(v3.zones)
    withCollapsedImg.collapsed.source = 'image'
    withCollapsedImg.collapsed.assetId = oldA.id
    const cleared = syncZonesForGlobalImageClear(withCollapsedImg)
    assert.deepEqual([...cleared.syncedZoneIds].sort(), ['collapsed', 'expanded', 'settings', 'windows'])
    applyThemeCustomVars(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'solid', bgImageDataUrl: '' },
      { ...v3, backdropAssetId: '', zones: cleared.zones }
    )
    assert.equal(props.get('--z-expanded-img'), 'none')
    assert.equal(props.get('--z-settings-img'), 'none')
    assert.equal(props.get('--z-windows-img'), 'none')
    assert.equal(props.get('--z-collapsed-img'), 'none')

    const modeSwitched = syncZonesForGlobalModeSwitch(withCollapsedImg, 'gradient')
    assert.equal(modeSwitched.syncedZoneIds.length, 4)
    assert.equal(countOverriddenZones(resetAllZonesToInherit(v3.zones)), 0)

    // 4) 全渐变 v3 主题（5 分区皆 gradient/solid）换全局图后，expanded/settings/windows 立刻显示新图
    const gradV3 = createDefaultThemeCustomV3()
    for (const z of ['collapsed', 'expanded', 'settings', 'windows']) {
      gradV3.zones[z].source = 'gradient'
    }
    gradV3.zones.popover.source = 'solid'
    const gradRep = syncZonesForGlobalImageReplace(gradV3.zones)
    applyThemeCustomVars(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: newImg.dataUrl },
      { ...gradV3, backdropAssetId: newImg.id, zones: gradRep.zones }
    )
    assert.equal(props.get('--z-expanded-img'), `url("${newImg.dataUrl}")`)
    assert.equal(props.get('--z-settings-img'), `url("${newImg.dataUrl}")`)
    assert.equal(props.get('--z-windows-img'), `url("${newImg.dataUrl}")`)
    assert.equal(dataset.zoneCollapsed, 'gradient')
    assert.equal(dataset.zonePopover, 'solid')
  } finally {
    globalThis.document = prevDoc
    clearThemeAssetMemoryCache()
  }
})

test('跨窗口 inlineAssets 0ms 同步、localStorage 配额隔离、hydrate 异常恢复与更新预设', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
    THEME_CUSTOM_V3_STORAGE_KEY,
    THEME_CUSTOM_VARS_STORAGE_KEY,
    applyIncomingThemeSyncPayload,
    applyThemeCustomVars,
    createDefaultThemeCustomV3,
    resetThemeCustomVars,
    saveCurrentAsThemePreset,
    saveThemeCustomState,
    selectThemeCustomPreset,
    updateThemeCustomPreset,
  } = await loadTsModule('src/lib/themeCustomVars.ts')
  const {
    clearThemeAssetMemoryCache,
    getCachedThemeAssetSync,
    parseImageDataUrl,
    putCachedThemeAssetSync,
  } = await loadTsModule('src/lib/themeAssets.ts')

  clearThemeAssetMemoryCache()
  const makeRec = (dataUrl) => {
    const p = parseImageDataUrl(dataUrl)
    return {
      id: p.id,
      mime: p.mime,
      base64: p.base64,
      dataUrl: p.dataUrl,
      sha256: p.sha256,
      bytes: p.bytes,
      width: 64,
      height: 64,
      createdAt: Date.now(),
    }
  }
  const img1 = makeRec(SAMPLE_PNG_DATA_URL)
  const img2 = makeRec(SAMPLE_JPEG_DATA_URL)

  const emitted = []
  let throwBgQuota = false
  let invokeCount = 0
  let failNextInvoke = false
  const store = new Map()
  const fakeWindow = {
    __TAURI_INTERNALS__: {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        if (throwBgQuota && k === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY) {
          throw new Error('QuotaExceededError')
        }
        store.set(k, String(v))
      },
      removeItem: (k) => store.delete(k),
    },
    addEventListener: () => {},
  }
  const { doc, props, dataset } = createFakeDocument()
  const prevWindow = globalThis.window
  const prevDoc = globalThis.document
  const prevEmit = globalThis.__mockTauriEmit
  const prevInvoke = globalThis.__mockTauriInvoke
  globalThis.window = fakeWindow
  globalThis.document = doc
  globalThis.__mockTauriEmit = (_ev, payload) => emitted.push(payload)
  globalThis.__mockTauriInvoke = async (cmd, args) => {
    if (cmd === 'theme_asset_load') {
      invokeCount += 1
      if (failNextInvoke) {
        failNextInvoke = false
        throw new Error('temporary io error')
      }
      if (args?.assetId === img2.id) {
        return {
          meta: { id: img2.id, mime: img2.mime, ext: 'jpg', sha256: img2.sha256, bytes: img2.bytes, fileName: `${img2.id}.jpg` },
          dataBase64: img2.base64,
        }
      }
    }
    return null
  }
  try {
    dataset.theme = 'custom'
    resetThemeCustomVars()
    emitted.length = 0

    // 1) 换图广播携带 inlineAssets，后续滑块拖动不重复携带
    putCachedThemeAssetSync(img1)
    const v3 = createDefaultThemeCustomV3()
    v3.backdropAssetId = img1.id
    saveThemeCustomState(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: img1.dataUrl },
      v3,
      { immediate: true }
    )
    assert.equal(emitted.length, 1)
    assert.equal(emitted[0].inlineAssets?.length, 1)
    assert.equal(emitted[0].inlineAssets[0].id, img1.id)

    saveThemeCustomState(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: img1.dataUrl, bgImageBlur: 6 },
      v3,
      { immediate: true }
    )
    assert.equal(emitted.length, 2)
    assert.equal(emitted[1].inlineAssets, undefined, '资产集合未变化时滑块调整不得重复携带大图')

    // 2) 模拟另一独立 WebView（清空内存缓存），收到载荷后 0ms 刷新 CSS 变量
    const crossPayload = { ...emitted[0], senderId: 'other-window-sender' }
    clearThemeAssetMemoryCache()
    props.clear()
    applyIncomingThemeSyncPayload(crossPayload)
    assert.equal(getCachedThemeAssetSync(img1.id)?.id, img1.id)
    assert.equal(props.get('--custom-bg-image-url'), `url("${img1.dataUrl}")`)
    assert.equal(props.get('--z-expanded-img'), `url("${img1.dataUrl}")`)

    // 3) 大图触发 localStorage QuotaExceededError 时，不连坐 vars/v3 且清理旧脏图
    store.set(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY, img1.dataUrl)
    putCachedThemeAssetSync(img2)
    throwBgQuota = true
    const v3Img2 = createDefaultThemeCustomV3()
    v3Img2.backdropAssetId = img2.id
    const saveRes = saveThemeCustomState(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: img2.dataUrl, bgImageDim: 33 },
      v3Img2,
      { immediate: true }
    )
    throwBgQuota = false
    assert.equal(saveRes.storageWarning, undefined, '已有 backdropAssetId 时大图配额满应静默降级')
    assert.equal(store.get(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY), undefined, '写入失败应清理旧背景图脏数据')
    assert.equal(JSON.parse(store.get(THEME_CUSTOM_V3_STORAGE_KEY)).backdropAssetId, img2.id)
    assert.equal(JSON.parse(store.get(THEME_CUSTOM_VARS_STORAGE_KEY)).bgImageDim, 33)

    // 4) 异步 hydrateThemeAssets：失败不锁死，未设置 dataset.theme 时也能自动补水重调
    clearThemeAssetMemoryCache()
    delete dataset.theme
    props.clear()
    failNextInvoke = true
    const hydrateV3 = createDefaultThemeCustomV3()
    hydrateV3.zones.expanded.source = 'image'
    hydrateV3.zones.expanded.assetId = img2.id
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'solid' }, hydrateV3)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(invokeCount, 1)
    assert.equal(props.get('--z-expanded-img'), 'none')

    // 二次触发：未被 inFlightAssetIds 锁死，成功补水并在 dataset.theme 未设置时自动刷新
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'solid' }, hydrateV3)
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(invokeCount, 2)
    assert.equal(props.get('--z-expanded-img'), `url("${img2.dataUrl}")`)

    // 5) 更新预设：原地覆盖且切走/切回不丢新图
    dataset.theme = 'custom'
    putCachedThemeAssetSync(img1)
    putCachedThemeAssetSync(img2)
    const p1 = saveCurrentAsThemePreset(
      '玄焰测试',
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: img1.dataUrl },
      { ...createDefaultThemeCustomV3(), backdropAssetId: img1.id }
    )
    const p2 = saveCurrentAsThemePreset(
      '备用预设',
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'solid' },
      createDefaultThemeCustomV3()
    )
    const updated = updateThemeCustomPreset(
      p1.preset.id,
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true, bgMode: 'image', bgImageDataUrl: img2.dataUrl },
      { ...createDefaultThemeCustomV3(), backdropAssetId: img2.id }
    )
    assert.equal(updated.preset?.id, p1.preset.id)
    assert.equal(updated.store.activePresetId, p1.preset.id)
    assert.equal(updated.v3?.backdropAssetId, img2.id)
    selectThemeCustomPreset(p2.preset.id)
    clearThemeAssetMemoryCache()
    putCachedThemeAssetSync(img2)
    const back = selectThemeCustomPreset(p1.preset.id)
    assert.equal(back.v3?.backdropAssetId, img2.id)
    assert.equal(back.vars?.bgImageDataUrl, img2.dataUrl)
    assert.equal(props.get('--custom-bg-image-url'), `url("${img2.dataUrl}")`)

    // 6) 静态源码契约
    const panel = fs.readFileSync(path.join(root, 'src/features/settings/ThemeCustomPanel.tsx'), 'utf8')
    const zonesSection = fs.readFileSync(path.join(root, 'src/features/settings/theme-custom/ThemeZonesSection.tsx'), 'utf8')
    for (const marker of [
      '更新预设',
      '全部跟随全局',
      'syncZonesForGlobalImageReplace',
      'syncZonesForGlobalImageClear',
      'syncZonesForGlobalModeSwitch',
      'syncImageZonesWithGlobalParam',
      'varsRef.current',
      'v3Ref.current',
      'subscribeThemeCustomState',
    ]) {
      assert.ok(panel.includes(marker), `ThemeCustomPanel.tsx 缺少关键修复点：${marker}`)
    }
    assert.ok(zonesSection.includes("currentAsset ? '更换图片' : '上传图片'"))
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDoc
    globalThis.__mockTauriEmit = prevEmit
    globalThis.__mockTauriInvoke = prevInvoke
    clearThemeAssetMemoryCache()
  }
})

test('Item #196：全放开物理光影材质 + 排版布局 + 日夜双色 variants + 3 套精工凹槽预设 + Bug 1-4 防回归', async () => {
  const {
    BUILTIN_THEME_PRESETS,
    CUSTOM_CSS_SAFEGUARD_CSS,
    CUSTOM_CSS_STYLE_ID,
    CUSTOM_THEME_VARS_STYLE_ID,
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    createDefaultThemeCustomV3,
    deleteThemeCustomPreset,
    exportAiThemeJson,
    hasThemeVariants,
    normalizePaintOrAuto,
    parseFlexibleColor,
    parseImportedThemeDocument,
    resolveEffectiveThemeState,
    sanitizeCssShadowString,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  // 1) 新导出 AI JSON 无 groups 重复块、无 base64 assets、含新 _aiGuide 与完整中文 _docs
  const aiText = exportAiThemeJson(
    {
      ...DEFAULT_THEME_CUSTOM_VARS,
      enabled: true,
      bgMode: 'image',
      bgImageDataUrl: SAMPLE_PNG_DATA_URL,
    },
    { presetName: '暖砂测试', v3: createDefaultThemeCustomV3() }
  )
  const aiDoc = JSON.parse(aiText)
  assert.equal('groups' in aiDoc, false, 'AI 模板严禁双写 groups')
  assert.equal('assets' in aiDoc, false, 'AI 模板严禁内嵌 base64 assets')
  assert.equal(aiDoc.params.bgImageDataUrl, '')
  assert.ok(!aiText.includes(SAMPLE_PNG_B64), 'AI 模板不得包含图片 base64')
  assert.ok(aiDoc._aiGuide && Array.isArray(aiDoc._aiGuide.strictRules) && aiDoc._aiGuide.examples)
  assert.ok(aiDoc._aiGuide.strictRules.some((r) => r.includes('全面放开')), '_aiGuide 必须声明已全面放开排版与物理材质')
  assert.ok(aiDoc._docs && aiDoc._docs.params && aiDoc._docs.v3)
  assert.ok(aiDoc._docs.v3.listRow && aiDoc._docs.v3.badges && aiDoc._docs.v3.layout && aiDoc._docs.v3.variants)
  for (const [k, desc] of Object.entries(aiDoc._docs.params)) {
    assert.ok(/[\u4e00-\u9fa5]/.test(desc), `_docs.params.${k} 应含中文说明`)
  }
  for (const [k, desc] of Object.entries(aiDoc._docs.v3)) {
    assert.ok(/[\u4e00-\u9fa5]/.test(desc), `_docs.v3.${k} 应含中文说明`)
  }

  // 2) 宽容颜色/多段渐变/多层盒阴影校验
  assert.equal(parseFlexibleColor('#f80')?.hex, '#ff8800')
  assert.equal(parseFlexibleColor('#ff880080')?.hasAlpha, true)
  assert.equal(parseFlexibleColor('rgb(16, 32, 48)')?.hex, '#102030')
  assert.equal(parseFlexibleColor('rgba(255, 128, 0, 0.5)')?.alpha, 0.5)
  assert.equal(parseFlexibleColor('hsl(120 60% 50% / 0.5)')?.alpha, 0.5)
  assert.equal(parseFlexibleColor('transparent')?.isTransparent, true)
  assert.equal(parseFlexibleColor('#fff; background:url(x)'), null)
  const gradPaint = 'linear-gradient(180deg, #E1E4EA 0%, #E9EBF0 48%, #F0F1F5 100%)'
  assert.equal(normalizePaintOrAuto(gradPaint), gradPaint)
  assert.equal(normalizePaintOrAuto('url(javascript:alert(1))'), 'auto')
  const multiShadow = 'inset 0 1px 0 rgba(255,255,255,0.88), inset 0 -1px 0 rgba(0,0,0,0.06), 0 1px 2px rgba(15,23,42,0.08)'
  assert.equal(sanitizeCssShadowString(multiShadow), multiShadow)
  assert.equal(sanitizeCssShadowString('0 2px 4px url(javascript:x)'), null)

  // 3) 递归忽略 _* 注释键 + 12 大智能门控自动激活（含多层阴影、listRow、badges、variants、layout、motion、customCss）
  const aiEdited = structuredClone(aiDoc)
  aiEdited._note = '顶层自定义注释'
  aiEdited.params._paramComment = '参数内注释'
  aiEdited.params.bgColor = '#1c181699'
  delete aiEdited.params.bgOpacity
  aiEdited.params.textPrimary = 'rgba(245, 240, 232, 0.92)'
  aiEdited.v3.buttons.radius = 18
  aiEdited.v3.buttons.kinds.primary.rest.bg = 'linear-gradient(180deg, #5FD278 0%, #37A851 100%)'
  aiEdited.v3.buttons.kinds.primary.rest.shadow = multiShadow // 门控 9
  aiEdited.v3.buttons.kinds.primary.rest.textShadow = 'none'
  aiEdited.v3.buttons.kinds.verb.hover.bg = 'rgba(214, 180, 124, 0.22)'
  aiEdited.v3.typography.textShadow.heading.blur = 9 // 门控 3
  aiEdited.v3.elevation.cardShadowLayers = [
    { enabled: true, x: 0, y: 8, blur: 20, spread: 0, color: '#000000', opacity: 45, inset: false },
  ] // 门控 4
  aiEdited.v3.globalGradient.stops = [
    { color: '#2b221e', alpha: 92, pos: 0 },
    { color: '#171412', alpha: 95, pos: 100 },
  ] // 门控 5
  aiEdited.v3.zones.settings.color = '#201c19' // 门控 6
  aiEdited.v3.textures[0].kind = 'paper' // 门控 7
  aiEdited.v3.customCss.css = 'html[data-theme="custom"] { --accent: #d6b47c; }' // 门控 8
  aiEdited.v3.listRow.bg = gradPaint // 门控 10（自动升 concave）
  aiEdited.v3.listRow.shadow = multiShadow
  aiEdited.v3.listRow.accentBar.color = '#5B9DF9' // 门控 10（自动升 solid）
  aiEdited.v3.badges.default.bg = gradPaint
  aiEdited.v3.badges.default.shadow = multiShadow
  aiEdited.v3.layout.expandedWidth = 999 // 旧宽高字段应静默忽略
  aiEdited.v3.layout.expandedMaxHeight = 600
  aiEdited.v3.layout.collapsedHeight = 42
  aiEdited.v3.layout.collapsedWidthScale = 120
  aiEdited.v3.layout.listRowGap = 8
  aiEdited.v3.layout.gridColumns = 6
  aiEdited.v3.motion.durationScale = 1.2
  aiEdited.v3.controls.segTrack = gradPaint
  aiEdited.v3.controls.segTrackShadow = multiShadow
  aiEdited.v3.controls.select.bg = 'rgba(40, 34, 30, 0.9)'
  aiEdited.v3.controls.select.menuRadius = 16
  aiEdited.v3.controls.checkboxAccent = '#d6b47c'
  aiEdited.v3.elevation.shellBorderStyle = 'dashed'
  aiEdited.variants = {
    light: {
      tone: 'light',
      params: { bgColor: '#F5F6F9' },
      v3: {
        tone: 'light',
        listRow: { surfaceMode: 'concave' },
        layout: { expandedWidth: 640, expandedMaxHeight: 520, collapsedHeight: 40, collapsedWidthScale: 115 },
      },
    },
    dark: { tone: 'dark', params: { bgColor: '#25272C' }, v3: { tone: 'dark', listRow: { surfaceMode: 'convex' } } },
  } // 门控 12（自动升 variantMode=auto）

  const parsed = parseImportedThemeDocument(JSON.stringify(aiEdited))
  assert.equal(parsed.vars.bgColor, '#1c1816')
  assert.equal(parsed.vars.bgOpacity, 60)
  assert.equal(parsed.vars.textPrimary, 'rgba(245, 240, 232, 0.920)')
  assert.equal(parsed.v3.glass.allowSeeThrough, true)
  assert.equal(parsed.v3.buttons.kinds.primary.rest.shadow.preset, 'custom')
  assert.equal(parsed.v3.buttons.kinds.primary.rest.shadow.css, multiShadow)
  assert.equal(parsed.v3.typography.textShadow.preset, 'custom')
  assert.equal(parsed.v3.typography.textShadow.headingSync, false)
  assert.equal(parsed.v3.elevation.cardShadowCustom, true)
  assert.equal(parsed.v3.globalGradient.enabled, true)
  assert.equal(parsed.v3.zones.settings.source, 'solid')
  assert.equal(parsed.v3.textures[0].intensity, 18)
  assert.equal(parsed.v3.customCss.enabled, true)
  assert.equal(parsed.v3.listRow.surfaceMode, 'concave', '门控 10：listRow 填背景自动升 concave')
  assert.equal(parsed.v3.listRow.accentBar.mode, 'solid', '门控 10：accentBar 填色自动升 solid')
  for (const removedKey of ['expandedWidth', 'expandedMaxHeight', 'collapsedHeight', 'collapsedWidthScale']) {
    assert.equal(removedKey in parsed.v3.layout, false, `旧宽高字段 ${removedKey} 必须被静默忽略不得写入 parsed.v3.layout`)
    assert.equal(
      removedKey in (parsed.v3.variants?.light?.v3?.layout ?? {}),
      false,
      `旧宽高字段 ${removedKey} 必须被静默忽略不得残留于 variants.light.v3.layout`
    )
  }
  assert.equal(parsed.v3.variantMode, 'auto', '门控 12：含 variants 自动升 auto')
  assert.equal(hasThemeVariants(parsed.v3), true)

  // 验证 light/dark 双色解析
  const effLight = resolveEffectiveThemeState(parsed.vars, parsed.v3, false)
  const effDark = resolveEffectiveThemeState(parsed.vars, parsed.v3, true)
  assert.equal(effLight.vars.bgColor.toUpperCase(), '#F5F6F9')
  assert.equal(effDark.vars.bgColor.toUpperCase(), '#25272C')
  assert.equal(effLight.v3.listRow.surfaceMode, 'concave')
  assert.equal(effDark.v3.listRow.surfaceMode, 'convex')

  // 4) 验证 <style id="dhl-custom-theme-vars"> 注入物理材质/排版变量与切回内置主题 0 残留
  const { doc, head, inlineProps, injectedProps, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  dataset.theme = 'custom'
  try {
    applyThemeCustomVars(parsed.vars, { ...parsed.v3, variantMode: 'light' })
    assert.equal(inlineProps.size, 0)
    const varsIdx = head.children.findIndex((c) => c.id === CUSTOM_THEME_VARS_STYLE_ID)
    const userIdx = head.children.findIndex((c) => c.id === CUSTOM_CSS_STYLE_ID)
    assert.ok(varsIdx >= 0 && userIdx > varsIdx)
    assert.equal(injectedProps.get('--btn-radius'), '18px')
    assert.equal(injectedProps.get('--btn-primary-rest-bg'), 'linear-gradient(180deg, #5FD278 0%, #37A851 100%)')
    assert.equal(injectedProps.get('--btn-primary-rest-sh'), multiShadow)
    assert.equal(injectedProps.get('--seg-track'), gradPaint)
    assert.equal(injectedProps.get('--seg-track-shadow'), multiShadow)
    assert.equal(injectedProps.get('--row-bg'), gradPaint)
    assert.equal(injectedProps.get('--layout-row-gap'), '8px')
    assert.equal(injectedProps.get('--layout-grid-cols'), '6')
    assert.equal(dataset.dhlRowSurface, 'concave')
    assert.equal(dataset.badgesV2, '1')
    assert.equal(dataset.layoutCustom, '1')
    applyThemeCustomVars(parsed.vars, { ...parsed.v3, variantMode: 'dark' })
    assert.equal(dataset.dhlRowSurface, 'convex')

    // 切回内置主题 0 残留
    for (const builtin of ['dark', 'lumina']) {
      dataset.theme = builtin
      applyThemeCustomVars(parsed.vars, parsed.v3)
      assert.equal(dataset.dhlRowSurface, undefined)
      assert.equal(dataset.badgesV2, undefined)
      assert.equal(dataset.layoutCustom, undefined)
      assert.equal(injectedProps.size, 0)
    }
  } finally {
    globalThis.document = prevDoc
  }

  // 5) 3 套内置「精工凹槽」预设与落盘 JSON 完整性校验
  assert.equal(BUILTIN_THEME_PRESETS.length, 3)
  assert.equal(deleteThemeCustomPreset(BUILTIN_THEME_PRESETS[0].id).presets.length, 3, '内置预设不可被删除')
  const presetFiles = [
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-porcelain-light.json'),
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-obsidian-dark.json'),
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-dual-day-night.json'),
  ]
  for (const file of presetFiles) {
    assert.equal(fs.existsSync(file), true, `缺少示范 JSON 文件：${file}`)
    const reParsed = parseImportedThemeDocument(fs.readFileSync(file, 'utf8'))
    assert.equal(reParsed.v3.listRow.surfaceMode, 'concave')
    assert.ok(reParsed.v3.listRow.shadow.includes('inset'))
  }
  const dualParsed = parseImportedThemeDocument(fs.readFileSync(presetFiles[2], 'utf8'))
  assert.equal(dualParsed.v3.variantMode, 'auto')
  assert.equal(hasThemeVariants(dualParsed.v3), true)

  // 6) Bug 1-4 与贴顶刘海/复合搜索框/Alt+Tab 护盾静态防回归
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('.island.shape-notch'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('[data-dhl-part="input"]'))
  assert.ok(CUSTOM_CSS_SAFEGUARD_CSS.includes('.alttab-cf-card'))
  assert.ok(read('src-tauri/src/windows.rs').includes('disable_transparent_window_dwm_frame(&window);'))
  assert.ok(read('src/features/island/styles/island-base.css').includes('border: 0 !important; outline: none !important;'))
  assert.ok(read('src/features/island/motion/motion.css').includes('stroke-linecap: butt'))
  assert.ok(read('src/styles/theme-custom.css').includes('[data-topbar-surface=\'1\']'))
})

test('Item #198：收起态均匀分布 + 移除 4 项灵动岛宽高参数 + 旧 JSON 静默忽略 + 示范 JSON 同步', async () => {
  const {
    CUSTOM_THEME_VARS_STYLE_ID,
    DEFAULT_THEME_CUSTOM_VARS,
    applyThemeCustomVars,
    createDefaultLayoutV3,
    createDefaultThemeCustomV3,
    exportAiThemeJson,
    normalizeThemeCustomV3,
    parseImportedThemeDocument,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const removedKeys = ['expandedWidth', 'expandedMaxHeight', 'collapsedHeight', 'collapsedWidthScale']
  const ifaceKeys = extractInterfaceKeys('src/lib/themeCustomV3.ts', 'ThemeLayoutV3')
  const defaultLayout = createDefaultLayoutV3()
  for (const k of removedKeys) {
    assert.equal(ifaceKeys.includes(k), false, `ThemeLayoutV3 不得包含 ${k}`)
    assert.equal(k in defaultLayout, false, `createDefaultLayoutV3() 不得包含 ${k}`)
  }
  assert.equal(defaultLayout.collapsedAlign, 'auto')
  assert.equal(defaultLayout.collapsedGap, 'auto')
  assert.equal(defaultLayout.collapsedPaddingX, 'auto')

  // 归一化 clamp 与非法值回退
  const normA = normalizeThemeCustomV3({
    layout: {
      collapsedAlign: 'space-between',
      collapsedGap: 2,
      collapsedPaddingX: 30,
      expandedWidth: 666,
      expandedMaxHeight: 555,
      collapsedHeight: 44,
      collapsedWidthScale: 120,
    },
  })
  assert.equal(normA.layout.collapsedAlign, 'space-between')
  assert.equal(normA.layout.collapsedGap, 4, 'collapsedGap 应 clamp 下限至 4')
  assert.equal(normA.layout.collapsedPaddingX, 24, 'collapsedPaddingX 应 clamp 上限至 24')
  for (const k of removedKeys) {
    assert.equal(k in normA.layout, false, `normalizeThemeCustomV3 必须忽略 ${k}`)
  }

  const normFallback = normalizeThemeCustomV3({
    layout: {
      collapsedAlign: 'invalid-mode',
      collapsedGap: 99,
      collapsedPaddingX: 2,
    },
  })
  assert.equal(normFallback.layout.collapsedAlign, 'auto')
  assert.equal(normFallback.layout.collapsedGap, 24, 'collapsedGap 应 clamp 上限至 24')
  assert.equal(normFallback.layout.collapsedPaddingX, 8, 'collapsedPaddingX 应 clamp 下限至 8')

  // 导出 _aiGuide 说明与往返注入校验
  const customV3 = createDefaultThemeCustomV3()
  customV3.layout.collapsedAlign = 'center'
  customV3.layout.collapsedGap = 12
  customV3.layout.collapsedPaddingX = 16
  const exported = exportAiThemeJson({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, { v3: customV3 })
  const exportedDoc = JSON.parse(exported)
  assert.ok(
    exportedDoc._aiGuide.strictRules.some((r) => r.includes('显示缩放')),
    '_aiGuide 必须明确告知灵动岛宽高由「显示缩放」统一管控'
  )
  for (const k of removedKeys) {
    assert.equal(exported.includes(`"${k}"`), false, `新导出 AI JSON 不得再出现 ${k}`)
  }
  const reImported = parseImportedThemeDocument(exported)
  assert.equal(reImported.v3.layout.collapsedAlign, 'center')
  assert.equal(reImported.v3.layout.collapsedGap, 12)
  assert.equal(reImported.v3.layout.collapsedPaddingX, 16)

  const { doc, injectedProps, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  dataset.theme = 'custom'
  try {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, reImported.v3)
    assert.equal(injectedProps.get('--layout-collapsed-align'), 'center')
    assert.equal(injectedProps.get('--layout-collapsed-gap'), '12px')
    assert.equal(injectedProps.get('--layout-collapsed-px'), '16px')
    assert.equal(injectedProps.has('--layout-expanded-w'), false)
    assert.equal(injectedProps.has('--layout-expanded-max-h'), false)
    assert.equal(injectedProps.has('--layout-collapsed-h'), false)
    assert.equal(injectedProps.has('--layout-collapsed-scale'), false)
    assert.equal(dataset.layoutCustom, '1')

    for (const builtin of ['dark', 'lumina']) {
      dataset.theme = builtin
      applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, reImported.v3)
      assert.equal(dataset.layoutCustom, undefined)
      assert.equal(injectedProps.size, 0)
      assert.equal(doc.getElementById(CUSTOM_THEME_VARS_STYLE_ID), null)
    }
  } finally {
    globalThis.document = prevDoc
  }

  // 静态契约防回归（useIslandLayout 自身仍计算内部 expandedWidth，但严禁再接收或读取自定义主题 customLayout / cl.*）
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
  const layoutHook = read('src/features/island/composables/useIslandLayout.ts')
  assert.equal(layoutHook.includes('customLayout'), false, 'useIslandLayout.ts 不得再接收 customLayout 参数')
  for (const k of removedKeys) {
    assert.equal(layoutHook.includes(`cl.${k}`), false, `useIslandLayout.ts 不得再读取 cl.${k}`)
  }
  const panel = read('src/features/settings/ThemeCustomPanel.tsx')
  assert.equal(panel.includes('layout-expanded-w'), false)
  assert.equal(panel.includes('layout-expanded-h'), false)
  assert.ok(panel.includes('theme-collapsed-align'))
  assert.ok(panel.includes('layout-collapsed-px'))
  assert.ok(panel.includes('layout-collapsed-gap'))

  const subCss = read('src/features/island/styles/island-subcomponents.css')
  assert.ok(subCss.includes('justify-content: var(--layout-collapsed-align, space-evenly)'))
  assert.match(subCss, /\.capsule-zone-right\s*\{[^}]*\}/)
  const rightRule = subCss.match(/\.capsule-zone-right\s*\{[^}]*\}/)?.[0] ?? ''
  assert.equal(rightRule.includes('margin-left: auto'), false, '.capsule-zone-right 严禁保留 margin-left: auto')

  const customCss = read('src/styles/theme-custom.css')
  assert.ok(customCss.includes('--capsule-pad-x: var(--layout-collapsed-px, 12px)'))
  assert.ok(customCss.includes('--capsule-pad-x: var(--layout-collapsed-px, 14px)'))
  assert.equal(customCss.includes('padding-left: var(--layout-collapsed-px'), false)

  // 3 份示范 JSON 必须同步移除 4 项宽高字段并带新字段
  const presetFiles = [
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-porcelain-light.json'),
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-obsidian-dark.json'),
    path.join(root, 'scripts/fixtures/theme-presets/tactile-groove-dual-day-night.json'),
  ]
  for (const file of presetFiles) {
    const raw = fs.readFileSync(file, 'utf8')
    for (const k of removedKeys) {
      assert.equal(raw.includes(`"${k}"`), false, `${path.basename(file)} 不得包含旧字段 ${k}`)
    }
    const parsedPreset = parseImportedThemeDocument(raw)
    assert.equal(parsedPreset.v3.layout.collapsedAlign, 'auto')
    assert.equal(parsedPreset.v3.layout.collapsedGap, 'auto')
  }
})
