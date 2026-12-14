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
    'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink'
  ])
})

test('已移除主题（liquid-glass / racing）不再属于有效白名单，且保留主题元数据完整', () => {
  for (const removed of ['liquid-glass', 'racing']) {
    assert.equal(themes.THEME_MODES.includes(removed), false, `THEME_MODES 不应包含已移除主题 ${removed}`)
    assert.equal(themes.STYLE_THEME_MODES.includes(removed), false, `STYLE_THEME_MODES 不应包含已移除主题 ${removed}`)
    assert.equal(themes.BASE_THEME_MODES.includes(removed), false, `BASE_THEME_MODES 不应包含已移除主题 ${removed}`)
    assert.equal(themes.isThemeMode(removed), false, `isThemeMode(${removed}) 应返回 false`)
    assert.equal(themes.THEME_META[removed], undefined, `THEME_META 不应残留 ${removed}`)
  }

  for (const mode of themes.THEME_MODES) {
    const meta = themes.THEME_META[mode]
    assert.ok(meta, `缺少 THEME_META[${mode}]`)
    assert.equal(meta.row, themes.isBaseThemeMode(mode) ? 'base' : 'style')
    assert.equal(meta.category, themes.isBaseThemeMode(mode) ? 'base' : 'style')
  }
})

test('resolveActiveRowTheme 对全部 9 个保留主题严格单选互斥', () => {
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
  assert.equal(themes.resolveActiveRowTheme('neon', 'base'), null)
  assert.equal(themes.resolveActiveRowTheme('neon', 'style'), 'neon')
  assert.equal(themes.resolveActiveRowTheme('crystal', 'base'), null)
  assert.equal(themes.resolveActiveRowTheme('crystal', 'style'), 'crystal')
  assert.equal(themes.isDarkThemeMode('crystal'), false)
  assert.equal(themes.THEME_LABELS.crystal, '流晶玻璃')
  assert.equal(themes.resolveActiveRowTheme('ink', 'base'), null)
  assert.equal(themes.resolveActiveRowTheme('ink', 'style'), 'ink')
  assert.equal(themes.isDarkThemeMode('ink'), false)
  assert.equal(themes.THEME_LABELS.ink, '墨融')
  assert.equal(themes.resolveActiveRowTheme('system', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('light', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('dark', 'style'), null)
  assert.equal(themes.resolveActiveRowTheme('dark', 'base'), 'dark')
})

test('旧配置优雅回退：已删除主题 ID 平滑回退到有效默认主题，新增 crystal 合法透传', () => {
  assert.equal(themes.isThemeMode('dark'), true)
  assert.equal(themes.isThemeMode('crystal'), true)
  assert.equal(themes.normalizeThemeMode('crystal'), 'crystal')
  assert.equal(themes.isThemeMode('ink'), true)
  assert.equal(themes.normalizeThemeMode('ink'), 'ink')
  assert.equal(themes.isThemeMode('liquid-glass'), false)
  assert.equal(themes.isThemeMode('racing'), false)
  assert.equal(themes.isThemeMode('unknown-theme'), false)
  assert.equal(themes.normalizeThemeMode('liquid'), 'dark')
  assert.equal(themes.normalizeThemeMode('liquid-glass'), 'dark')
  assert.equal(themes.normalizeThemeMode('racing'), 'dark')
  assert.equal(themes.normalizeThemeMode('scroll'), 'light')
  assert.equal(themes.normalizeThemeMode('unknown-theme'), 'dark')
  assert.equal(themes.normalizeThemeMode(null), 'dark')
  assert.equal(themes.normalizeThemeMode(undefined), 'dark')
})

test('源码回归检查：设置窗采用两行互斥结构且分段控件契约完整', () => {
  const settingsVue = fs.readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  const segVue = fs.readFileSync(new URL('../src/components/SegmentedControl.vue', import.meta.url), 'utf8')

  assert.equal(settingsVue.includes('BASE_THEME_MODES'), true, 'SettingsWindow.vue 未使用 BASE_THEME_MODES')
  assert.equal(settingsVue.includes('STYLE_THEME_MODES'), true, 'SettingsWindow.vue 未使用 STYLE_THEME_MODES')
  assert.equal(settingsVue.includes('resolveActiveRowTheme'), true, 'SettingsWindow.vue 未使用 resolveActiveRowTheme')

  // SettingsWindow.vue 需具备共享 radio name 与两行语义标签
  assert.equal(settingsVue.includes('label="基础深浅色"'), true)
  assert.equal(settingsVue.includes('label="特色主题"'), true)
  assert.equal((settingsVue.match(/name="settings-theme"/g) ?? []).length, 2)
  assert.equal(settingsVue.includes("resolveActiveRowTheme(state.settings.theme, 'base')"), true)
  assert.equal(settingsVue.includes("resolveActiveRowTheme(state.settings.theme, 'style')"), true)

  // SegmentedControl.vue 需支持可空 modelValue、分隔线与微徽标
  assert.equal(segVue.includes('modelValue?: T | null'), true)
  assert.equal(segVue.includes('seg-divider'), true)
  assert.equal(segVue.includes('seg-badge'), true)
})

if (failed > 0) {
  process.exitCode = 1
}
