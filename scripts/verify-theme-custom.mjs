#!/usr/bin/env node
/**
 * 主题自定义参数注册表、全量 CSS 变量写入、自说明 v2 导出/导入兼容性与多窗口链路回归测试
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
    'export const invoke = async () => null; export const emit = async () => {}; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ label: "settings" });',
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
  const props = new Map()
  const dataset = {}
  const rootEl = {
    dataset,
    style: {
      setProperty: (k, v) => props.set(k, String(v)),
      removeProperty: (k) => props.delete(k),
      getPropertyValue: (k) => props.get(k) ?? '',
    },
  }
  return { doc: { documentElement: rootEl }, props, dataset }
}

test('THEME_PARAM_REGISTRY、ThemeCustomVars、默认值与导出 v2 JSON 字段 100% 一一对应', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_BASE_TEMPLATES,
    THEME_PARAM_GROUPS,
    THEME_PARAM_REGISTRY,
    exportThemeCustomVarsJson,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const interfaceKeys = extractInterfaceKeys('src/lib/themeCustomVars.ts', 'ThemeCustomVars').sort()
  const defaultKeys = Object.keys(DEFAULT_THEME_CUSTOM_VARS).sort()
  const registryKeys = Object.keys(THEME_PARAM_REGISTRY).sort()

  assert.equal(interfaceKeys.length, 69, `预期共 69 项参数，实际 ${interfaceKeys.length}`)
  assert.deepEqual(registryKeys, interfaceKeys, 'THEME_PARAM_REGISTRY 与 ThemeCustomVars 字段必须一一对应')
  assert.deepEqual(defaultKeys, interfaceKeys, 'DEFAULT_THEME_CUSTOM_VARS 与 ThemeCustomVars 字段必须一一对应')

  // 两套基准模板均应覆盖全部核心外观字段（除 enabled / 背景模式图片字段）
  for (const tplKey of ['graphite', 'acrylic']) {
    const patch = THEME_BASE_TEMPLATES[tplKey].patch
    assert.ok(typeof patch.radiusPop === 'number', `${tplKey} 模板应包含圆角参数`)
    assert.ok(typeof patch.capsuleTrackOpacity === 'number', `${tplKey} 模板应包含胶囊微件参数`)
    assert.ok(typeof patch.durMs === 'number', `${tplKey} 模板应包含动效参数`)
    assert.ok(typeof patch.volumeFillColor === 'string', `${tplKey} 模板应包含音量条填充色`)
  }
  // 极简石墨默认值不得带黑蓝调
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.bgColor, '#19191d')
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.pageBgColor, '#131316')
  assert.equal(DEFAULT_THEME_CUSTOM_VARS.accentColor, '#d4d4d8')

  const doc = JSON.parse(
    exportThemeCustomVarsJson(
      { ...DEFAULT_THEME_CUSTOM_VARS, enabled: true },
      { baseTheme: 'dark', now: new Date('2026-12-22T17:45:00+08:00') }
    )
  )
  assert.equal(doc.schemaVersion, 2)
  assert.equal(doc.app, 'DesktopHub-Lite')
  assert.equal(doc.baseTheme, 'dark')
  assert.equal(Object.keys(doc.groups).length, THEME_PARAM_GROUPS.length)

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
      assert.ok(
        ['boolean', 'hex', 'number', 'enum', 'dataUrl'].includes(item.format),
        `${k} 的 format 不合法: ${item.format}`
      )
    }
  }
  assert.deepEqual(groupedKeys.sort(), interfaceKeys, '导出 groups 必须 100% 覆盖全部参数且零冗余')
  assert.deepEqual(Object.keys(doc.params).sort(), interfaceKeys, '导出 params 必须 100% 覆盖全部参数')
})

test('applyThemeCustomVars 真实写入全部注册的 cssVars 并在关闭时零残留清空', async () => {
  const {
    CUSTOM_CSS_KEYS,
    DEFAULT_THEME_CUSTOM_VARS,
    THEME_PARAM_REGISTRY,
    applyThemeCustomVars,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const { doc, props, dataset } = createFakeDocument()
  const prevDoc = globalThis.document
  globalThis.document = doc
  try {
    const sampleImg = 'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA='
    const writtenUnion = new Set()

    for (const bgMode of ['solid', 'gradient', 'image']) {
      props.clear()
      applyThemeCustomVars({
        ...DEFAULT_THEME_CUSTOM_VARS,
        enabled: true,
        bgMode,
        bgImageDataUrl: bgMode === 'image' ? sampleImg : '',
      })
      assert.equal(dataset.themeCustom, '1')
      assert.equal(dataset.themeCustomBg, bgMode)
      for (const key of props.keys()) writtenUnion.add(key)
    }

    const declaredCssVars = new Set()
    for (const meta of Object.values(THEME_PARAM_REGISTRY)) {
      for (const cv of meta.cssVars) declaredCssVars.add(cv)
    }
    const missingWritten = [...declaredCssVars].filter((cv) => !writtenUnion.has(cv))
    assert.deepEqual(missingWritten, [], `以下注册表标注的 CSS 变量未在 applyThemeCustomVars 中真实写入: ${missingWritten.join(', ')}`)

    // 确认已移除废弃且无消费点的 --sb-* 变量
    for (const dead of ['--sb-card', '--sb-ime-bg', '--sb-ime-ink', '--sb-clear-ink']) {
      assert.equal(CUSTOM_CSS_KEYS.includes(dead), false, `不应残留废弃变量 ${dead}`)
    }

    // 确认禁用后零残留
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false })
    assert.equal(dataset.themeCustom, undefined)
    assert.equal(dataset.themeCustomBg, undefined)
    assert.equal(props.size, 0, `禁用自定义主题后应清空全部变量，残留: ${[...props.keys()].join(', ')}`)
  } finally {
    globalThis.document = prevDoc
  }
})

test('导出 v2 带标注 JSON 手改 groups.value 后可精确导入还原，并 100% 兼容 v1 旧格式', async () => {
  const {
    DEFAULT_THEME_CUSTOM_VARS,
    buildThemeExportFileName,
    exportThemeCustomVarsJson,
    parseImportedThemeCustomVarsJson,
  } = await loadTsModule('src/lib/themeCustomVars.ts')

  const fileName = buildThemeExportFileName(new Date('2026-12-22T17:45:09'))
  assert.equal(fileName, 'desktophub-theme-20261222-174509.json')

  const exported = JSON.parse(
    exportThemeCustomVarsJson({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: true }, { baseTheme: 'acrylic' })
  )
  // 仅修改 groups 标注区里的 value，刻意不动顶层 params
  exported.groups.surface.items.bgColor.value = '#2a2433'
  exported.groups.surface.items.popBgOpacity.value = 72
  exported.groups.border.items.shadowStrength.value = 80
  exported.groups.semantic.items.volumeFillColor.value = '#34d399'
  exported.groups.radius.items.radiusPop.value = 24
  exported.groups.radius.items.radiusBar.value = 12
  exported.groups.capsule.items.capsuleGripOpacity.value = 50
  exported.groups.motion.items.btnPressScale.value = 94

  const reimported = parseImportedThemeCustomVarsJson(JSON.stringify(exported))
  assert.equal(reimported.enabled, true)
  assert.equal(reimported.bgColor, '#2a2433')
  assert.equal(reimported.popBgOpacity, 72)
  assert.equal(reimported.shadowStrength, 80)
  assert.equal(reimported.volumeFillColor, '#34d399')
  assert.equal(reimported.radiusPop, 24)
  assert.equal(reimported.radiusBar, 12)
  assert.equal(reimported.capsuleGripOpacity, 50)
  assert.equal(reimported.btnPressScale, 94)

  // 删除顶层 params 仅保留 groups 同样可导入
  delete exported.params
  const groupsOnly = parseImportedThemeCustomVarsJson(JSON.stringify(exported))
  assert.equal(groupsOnly.radiusPop, 24)
  assert.equal(groupsOnly.volumeFillColor, '#34d399')

  // 兼容旧版 v1 { schema, theme } 格式
  const legacyWrapped = parseImportedThemeCustomVarsJson(
    JSON.stringify({
      schema: 'desktophub-lite-theme-v2',
      theme: { bgColor: '#1f1f24', bgOpacity: 88, accentColor: '#fbbf24' },
    })
  )
  assert.equal(legacyWrapped.bgColor, '#1f1f24')
  assert.equal(legacyWrapped.bgOpacity, 88)
  assert.equal(legacyWrapped.accentColor, '#fbbf24')
  assert.equal(legacyWrapped.radiusCard, DEFAULT_THEME_CUSTOM_VARS.radiusCard)

  // 兼容旧版 v1 纯扁平键值对
  const legacyFlat = parseImportedThemeCustomVarsJson(
    JSON.stringify({ bgColor: '#23201e', blur: 12, textPrimary: '#f5f0e8' })
  )
  assert.equal(legacyFlat.bgColor, '#23201e')
  assert.equal(legacyFlat.blur, 12)
  assert.equal(legacyFlat.textPrimary, '#f5f0e8')

  // 越界与无效 JSON 防御
  assert.throws(() => parseImportedThemeCustomVarsJson('not-json'))
  assert.throws(() => parseImportedThemeCustomVarsJson(JSON.stringify({ foo: 'bar' })))
})

test('设置面板极简无科普、原生导出链路与全独立窗口主题同步就位', () => {
  const panel = fs.readFileSync(path.join(root, 'src/features/settings/ThemeCustomPanel.tsx'), 'utf8')
  assert.ok(panel.includes('data-theme-reset-safe="1"'), '必须保留独立高对比恢复默认按钮')
  assert.ok(panel.includes("invokeHost<string | null>('export_theme_custom_json'"), '导出必须优先走原生保存文件对话框命令')
  assert.ok(!panel.includes('支持纯色 / 渐变 / 图片背景与全量配色，改动实时同步所有窗口'), '不得残留说明性副标题')
  assert.ok(!panel.includes('叠加暗色蒙层以保障前景文字清晰可读'), '不得残留说明性科普句子')
  assert.ok(!panel.includes('hint='), 'ThemeCustomPanel 不应堆砌 hint 说明文案')

  const globalTs = fs.readFileSync(path.join(root, 'src/styles/global.ts'), 'utf8')
  const lightTs = fs.readFileSync(path.join(root, 'src/styles/light.ts'), 'utf8')
  assert.ok(globalTs.includes("import './theme-custom.css'"), 'global.ts 必须加载 theme-custom.css')
  assert.ok(lightTs.includes("import './theme-custom.css'"), 'light.ts 必须加载 theme-custom.css')

  const liquidSurface = fs.readFileSync(path.join(root, 'src/components/liquid-glass/LiquidSurface.tsx'), 'utf8')
  assert.ok(
    liquidSurface.includes('liquid-surface') && liquidSurface.includes('data-surface-variant={variant}'),
    'LiquidSurface 必须挂载 liquid-surface 类与 data-surface-variant 属性'
  )

  for (const rel of [
    'src/main.tsx',
    'src/windows/StickyNoteWindow.tsx',
    'src/windows/QuickLookWindow.tsx',
    'src/windows/PinImageWindow.tsx',
    'src/windows/ImagePreviewWindow.tsx',
  ]) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8')
    assert.ok(content.includes('initThemeCustomVarsSync()'), `${rel} 必须接入 initThemeCustomVarsSync()`)
    assert.ok(content.includes('normalizeThemeMode('), `${rel} 必须同步真实 theme 而非写死 dark`)
  }
})
