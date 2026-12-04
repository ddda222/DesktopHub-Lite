import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require('typescript')

/**
 * 离线转译并加载 src/lib/themes.ts，避免依赖构建产物或浏览器 DOM 环境。
 */
function loadThemesModule() {
  const source = fs.readFileSync(new URL('../src/lib/themes.ts', import.meta.url), 'utf8')
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  }).outputText
  const context = { exports: {} }
  vm.runInNewContext(output, context)
  return context.exports
}

const themes = loadThemesModule()
let failed = 0

function test(name, run) {
  try {
    run()
    console.log('通过：' + name)
  } catch (error) {
    failed++
    console.error('失败：' + name + ' — ' + error.message)
  }
}

test('BASE_THEME_MODES 与 STYLE_THEME_MODES 互不相交且并集严格等于 THEME_MODES', () => {
  const baseSet = new Set(themes.BASE_THEME_MODES)
  const styleSet = new Set(themes.STYLE_THEME_MODES)
  const allSet = new Set(themes.THEME_MODES)

  // 无重复项
  assert.equal(baseSet.size, themes.BASE_THEME_MODES.length)
  assert.equal(styleSet.size, themes.STYLE_THEME_MODES.length)
  assert.equal(allSet.size, themes.THEME_MODES.length)

  // 互不相交
  for (const mode of baseSet) {
    assert.equal(styleSet.has(mode), false, `基础行与特色行不应同时包含 ${mode}`)
  }

  // 并集按集合严格等于 THEME_MODES
  const unionSet = new Set([...baseSet, ...styleSet])
  assert.equal(unionSet.size, allSet.size)
  for (const mode of allSet) {
    assert.equal(unionSet.has(mode), true, `并集缺少主题 ${mode}`)
  }
  assert.deepEqual([...themes.BASE_THEME_MODES], ['system', 'light', 'dark'])
  assert.deepEqual([...themes.STYLE_THEME_MODES], [
    'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'liquid-glass',
    'letterpress', 'clay', 'cassette', 'bamboo', 'racing'
  ])
})

test('liquid-glass 归属特色与材质主题行，且具备深色与独立材质语义', () => {
  assert.equal(themes.STYLE_THEME_MODES.includes('liquid-glass'), true)
  assert.equal(themes.BASE_THEME_MODES.includes('liquid-glass'), false)
  assert.equal(themes.isStyleThemeMode('liquid-glass'), true)
  assert.equal(themes.isBaseThemeMode('liquid-glass'), false)
  assert.equal(themes.isDarkThemeMode('liquid-glass'), true)
  assert.equal(themes.isMaterialThemeMode('liquid-glass'), true)
  assert.equal(themes.getThemeRow('liquid-glass'), 'style')

  const glassMeta = themes.THEME_META['liquid-glass']
  assert.equal(glassMeta.category, 'material')
  assert.equal(glassMeta.isMaterial, true)
  assert.equal(glassMeta.badge, '材质')
  assert.equal(glassMeta.row, 'style')

  // 非材质主题均应标记 isMaterial === false
  for (const mode of themes.THEME_MODES) {
    const meta = themes.THEME_META[mode]
    assert.ok(meta, `缺少 THEME_META[${mode}]`)
    if (mode !== 'liquid-glass') {
      assert.equal(themes.isMaterialThemeMode(mode), false)
      assert.equal(meta.isMaterial, false)
    }
  }
})

test('resolveActiveRowTheme 对全部 9 个主题严格单选互斥', () => {
  for (const mode of themes.THEME_MODES) {
    const baseVal = themes.resolveActiveRowTheme(mode, 'base')
    const styleVal = themes.resolveActiveRowTheme(mode, 'style')
    const activeCount = Number(baseVal !== null) + Number(styleVal !== null)
    assert.equal(activeCount, 1, `主题 ${mode} 必须且只能激活其中一行`)

    if (themes.isBaseThemeMode(mode)) {
      assert.equal(baseVal, mode)
      assert.equal(styleVal, null)
    } else {
      assert.equal(baseVal, null)
      assert.equal(styleVal, mode)
    }
  }

  // 关键边界显式校验
  assert.equal(themes.resolveActiveRowTheme('liquid-glass', 'base'), null)
  assert.equal(themes.resolveActiveRowTheme('liquid-glass', 'style'), 'liquid-glass')
  assert.equal(themes.resolveActiveRowTheme('system', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('light', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('dark', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('dark', 'base'), 'dark')
})

test('向后兼容校验：normalizeThemeMode 与 isThemeMode 保持既有行为', () => {
  assert.equal(themes.isThemeMode('liquid-glass'), true)
  assert.equal(themes.isThemeMode('unknown-theme'), false)
  assert.equal(themes.normalizeThemeMode('liquid'), 'dark')
  assert.equal(themes.normalizeThemeMode('scroll'), 'light')
  // 第十二轮：clay 已回归为正式主题，不再降级为浅色
  assert.equal(themes.normalizeThemeMode('clay'), 'clay')
  assert.equal(themes.isThemeMode('clay'), true)
  assert.equal(themes.normalizeThemeMode('liquid-glass'), 'liquid-glass')
  assert.equal(themes.normalizeThemeMode(null), 'dark')
})

test('源码回归检查：设置窗、液态实验台与浏览器预览均采用两行互斥结构', () => {
  const settingsVue = fs.readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  const labVue = fs.readFileSync(new URL('../src/windows/InteractiveSettingsLab.vue', import.meta.url), 'utf8')
  const previewVue = fs.readFileSync(new URL('../src/windows/BrowserPreview.vue', import.meta.url), 'utf8')
  const segVue = fs.readFileSync(new URL('../src/components/SegmentedControl.vue', import.meta.url), 'utf8')

  for (const [fileName, source] of [
    ['SettingsWindow.vue', settingsVue],
    ['InteractiveSettingsLab.vue', labVue],
    ['BrowserPreview.vue', previewVue]
  ]) {
    assert.equal(source.includes('BASE_THEME_MODES'), true, `${fileName} 未使用 BASE_THEME_MODES`)
    assert.equal(source.includes('STYLE_THEME_MODES'), true, `${fileName} 未使用 STYLE_THEME_MODES`)
    assert.equal(source.includes('resolveActiveRowTheme'), true, `${fileName} 未使用 resolveActiveRowTheme`)
  }

  // SettingsWindow.vue 需具备共享 radio name、两行语义标签及材质分隔线配置
  assert.equal(settingsVue.includes('label="基础深浅色"'), true)
  assert.equal(settingsVue.includes('label="特色与材质主题"'), true)
  assert.equal((settingsVue.match(/name="settings-theme"/g) ?? []).length, 2)
  assert.equal(settingsVue.includes("resolveActiveRowTheme(state.settings.theme, 'base')"), true)
  assert.equal(settingsVue.includes("resolveActiveRowTheme(state.settings.theme, 'style')"), true)

  // SegmentedControl.vue 需支持可空 modelValue、分隔线、玻璃色调点与微徽标
  assert.equal(segVue.includes('modelValue?: T | null'), true)
  assert.equal(segVue.includes('seg-divider'), true)
  assert.equal(segVue.includes('is-glass-option'), true)
  assert.equal(segVue.includes('seg-glass-dot'), true)
  assert.equal(segVue.includes('seg-badge'), true)
})

if (failed > 0) {
  process.exitCode = 1
}
