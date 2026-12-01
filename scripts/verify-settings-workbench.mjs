/**
 * 第九轮设置中控台单元测试：
 * 覆盖 3 分组 6+1 导航结构、旧分区归一化、Ctrl+K 静态搜索索引、
 * 调音台显隐下沉纯逻辑以及 SettingsDisclosure 折叠摘要组件的真实 Vue 渲染行为。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, parse } from 'vue/compiler-sfc'
import ts from 'typescript'
import { createRenderer, defineComponent, h, nextTick, ref } from 'vue'

const require = createRequire(import.meta.url)

function loadTsModule(relativePath) {
  const source = readFileSync(new URL(relativePath, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  })
  const exports = {}
  runInNewContext(outputText, { exports, require })
  return exports
}

const searchMod = loadTsModule('../src/features/settings/settingsSearchIndex.ts')
const mixerMod = loadTsModule('../src/features/audio/mixerVisibility.ts')

test('6+1 三分组结构：移除空壳调音台 Tab，打包与联调降级置底', () => {
  const groups = searchMod.SETTINGS_NAV_GROUPS
  const items = searchMod.SETTINGS_NAV_ITEMS
  assert.equal(groups.length, 3)
  assert.equal(items.length, 7)
  assert.deepEqual(
    Array.from(groups, g => g.label),
    ['核心驾驶舱', '工具与数据', '开发者']
  )
  assert.equal(groups[2].secondary, true)
  assert.deepEqual(
    Array.from(items, i => i.id),
    ['appearance', 'notifications', 'apps', 'clipboard', 'translation', 'system', 'pack']
  )
  assert.equal(items.some(i => i.id === 'audio'), false, '独立调音台 Tab 应已移除')
})

test('normalizeSettingsSection 向后兼容旧分区调用', () => {
  assert.equal(searchMod.normalizeSettingsSection('general'), 'appearance')
  assert.equal(searchMod.normalizeSettingsSection('audio'), 'appearance')
  assert.equal(searchMod.normalizeSettingsSection('mail'), 'notifications')
  assert.equal(searchMod.normalizeSettingsSection('approvals'), 'notifications')
  assert.equal(searchMod.normalizeSettingsSection('apps'), 'apps')
  assert.equal(searchMod.normalizeSettingsSection('clipboard'), 'clipboard')
  assert.equal(searchMod.normalizeSettingsSection('translation'), 'translation')
  assert.equal(searchMod.normalizeSettingsSection('system'), 'system')
  assert.equal(searchMod.normalizeSettingsSection('pack'), 'pack')
  assert.equal(searchMod.normalizeSettingsSection('unknown'), 'appearance')
  assert.equal(searchMod.normalizeSettingsSection(null), 'appearance')
})

test('Ctrl+K 静态设置索引搜索命中高频关键词并携带直达热区/折叠定位', () => {
  const defaults = searchMod.searchSettingsIndex('')
  assert.equal(defaults.length, 6)

  const glass = searchMod.searchSettingsIndex('玻璃')
  assert.equal(glass[0].id, 'theme-liquid-glass')
  assert.equal(glass[0].section, 'appearance')
  assert.equal(glass[0].zone, 'surface')

  const dodge = searchMod.searchSettingsIndex('避让')
  assert.equal(dodge[0].section, 'appearance')
  assert.equal(dodge[0].zone, 'rail')

  const startup = searchMod.searchSettingsIndex('自启')
  assert.equal(startup[0].section, 'system')

  const privacy = searchMod.searchSettingsIndex('隐私')
  assert.equal(privacy[0].id, 'privacy-capture')

  const shortcut = searchMod.searchSettingsIndex('快捷键')
  assert.equal(shortcut[0].section, 'apps')

  const blueprint = searchMod.searchSettingsIndex('蓝晒')
  assert.equal(blueprint[0].section, 'appearance')

  const orca = searchMod.searchSettingsIndex('Orca')
  assert.equal(orca[0].section, 'notifications')

  const tuning = searchMod.searchSettingsIndex('缩放')
  assert.equal(tuning[0].disclosure, 'appearance-tuning')

  const none = searchMod.searchSettingsIndex('不存在的火星关键词xyz')
  assert.equal(none.length, 0)
})

test('调音台显隐下沉纯逻辑：汇总可见/隐藏项、缺失标记、重名消歧与本地切换', () => {
  const snapshot = {
    devices: [
      { id: 'dev-1', name: '耳机', isDefault: true },
      { id: 'dev-2', name: '耳机', isDefault: false }
    ],
    sessions: [
      { id: 's1', appKey: 'chrome.exe', name: 'Chrome', deviceId: 'dev-1', deviceName: '耳机', volume: 80, muted: false, active: true },
      { id: 's2', appKey: null, name: '系统提示音', deviceId: 'dev-1', deviceName: '耳机', volume: 50, muted: false, active: false }
    ],
    warnings: []
  }
  const visibility = {
    devices: { 'dev-2': '耳机', 'dev-old': '旧音箱' },
    apps: { 'music.exe': '音乐' }
  }
  const summary = mixerMod.buildMixerVisibilitySummary(snapshot, visibility)
  assert.equal(summary.hiddenDeviceCount, 2)
  assert.equal(summary.hiddenAppCount, 1)
  assert.equal(summary.totalHiddenCount, 3)
  assert.equal(summary.hasUnidentifiedSessions, true)

  const dev1 = summary.devices.find(d => d.id === 'dev-1')
  const dev2 = summary.devices.find(d => d.id === 'dev-2')
  const devOld = summary.devices.find(d => d.id === 'dev-old')
  assert.equal(dev1.visible, true)
  assert.equal(dev1.sameName, true)
  assert.equal(dev2.visible, false)
  assert.equal(devOld.missing, true)

  const toggled = mixerMod.applyLocalMixerVisibilityToggle(visibility, 'devices', { id: 'dev-2', name: '耳机' }, true)
  assert.equal(Object.hasOwn(toggled.devices, 'dev-2'), false)
  const hiddenAgain = mixerMod.applyLocalMixerVisibilityToggle(toggled, 'apps', { id: 'chrome.exe', name: 'Chrome' }, false)
  assert.equal(hiddenAgain.apps['chrome.exe'], 'Chrome')
})

test('SettingsDisclosure 组件渲染实时摘要并支持展开/折叠与受控模式', async () => {
  const source = readFileSync(new URL('../src/features/settings/SettingsDisclosure.vue', import.meta.url), 'utf8')
  const script = compileScript(parse(source).descriptor, { id: 'settings-disclosure', inlineTemplate: true })
  const { outputText } = ts.transpileModule(script.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  const StubIcon = defineComponent({ props: ['name', 'size'], render: () => h('span', { class: 'stub-icon' }) })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    require: id => (id === '@/components/Icon.vue' ? { default: StubIcon } : require(id))
  })

  function node(type, text = '') {
    return { type, text, props: {}, children: [], parent: null, style: {} }
  }
  function remove(child) {
    if (child.parent) child.parent.children.splice(child.parent.children.indexOf(child), 1)
    child.parent = null
  }
  function insert(child, parent, anchor = null) {
    remove(child)
    const index = anchor ? parent.children.indexOf(anchor) : parent.children.length
    parent.children.splice(index, 0, child)
    child.parent = parent
  }
  const renderer = createRenderer({
    createElement: tag => node(tag),
    createText: text => node('text', text),
    createComment: () => node('comment'),
    remove,
    insert,
    setText: (n, text) => { n.text = text },
    setElementText: (n, text) => { n.text = text; n.children = [] },
    parentNode: n => n.parent,
    nextSibling: n => n.parent?.children[n.parent.children.indexOf(n) + 1],
    patchProp: (n, key, _prev, value) => { n.props[key] = value },
    insertStaticContent(content, parent, anchor) {
      const n = node('static', content)
      insert(n, parent, anchor)
      return [n, n]
    }
  })
  const descendants = n => [n, ...n.children.flatMap(descendants)]

  const open = ref(false)
  const root = node('root')
  const app = renderer.createApp({
    render: () =>
      h(
        exports.default,
        {
          title: '缩放与延时',
          summary: '100% · 320/450ms',
          modelValue: open.value,
          'onUpdate:modelValue': val => { open.value = val }
        },
        { default: () => h('div', { class: 'inner-body' }, '隐藏内容') }
      )
  })
  app.mount(root)
  try {
    await nextTick()
    const all = descendants(root)
    const trigger = all.find(n => n.type === 'button')
    assert.ok(trigger)
    assert.equal(trigger.props['aria-expanded'], false)
    assert.ok(all.some(n => n.text === '100% · 320/450ms'))

    trigger.props.onClick()
    await nextTick()
    assert.equal(open.value, true)
    assert.equal(trigger.props['aria-expanded'], true)
  } finally {
    app.unmount()
  }
})
