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

function loadLocalTsModule(relativePath) {
  const targetUrl = new URL(relativePath, import.meta.url)
  const source = readFileSync(targetUrl, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022
    }
  })
  const exports = {}
  runInNewContext(outputText, {
    exports,
    require: id => {
      if (id.startsWith('./') || id.startsWith('../')) {
        const nextUrl = new URL(id.endsWith('.ts') ? id : `${id}.ts`, targetUrl)
        return loadLocalTsModule(nextUrl.href)
      }
      return require(id)
    }
  })
  return exports
}

const appearanceSyncMod = loadLocalTsModule('../src/features/settings/appearanceSync.ts')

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

test('P0-2 & P1-4 回归：局部 patch 合并防跨区覆盖、独立字段不污染签名、恢复默认仅重置外观作用域', () => {
  const defaults = {
    scale: 100,
    opacity: 96,
    tint: 'neutral',
    preset: 'classic',
    motion: 'snappy',
    avoidFullscreen: true,
    keepCapsuleVisible: true,
    autoCheckUpdates: false,
    webgl: true,
    hideFromCapture: false,
    telemetryMode: 'smart',
    telemetryStyle: 'bar',
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: false,
    telemetryMemory: false,
    telemetryPeripherals: true,
    showAppNames: true,
    orcaTrackedAccountIds: [],
    showOrcaAccounts: true
  }

  // 其他面板已更新了 autoCheckUpdates / motion / keepCapsuleVisible / orcaTrackedAccountIds
  const latestStore = {
    ...defaults,
    motion: 'bounce',
    keepCapsuleVisible: false,
    autoCheckUpdates: true,
    showOrcaAccounts: false,
    orcaTrackedAccountIds: ['acc-a', 'acc-b']
  }

  // 外观面板本地旧草稿仅修改了 scale=115 与 hideFromCapture=true
  const staleDraft = {
    ...defaults,
    scale: 115,
    hideFromCapture: true
  }

  const ownedPatch = appearanceSyncMod.pickDesktopOwnedAppearancePatch(staleDraft)
  const merged = appearanceSyncMod.mergeAppearancePatch(defaults, latestStore, ownedPatch)
  assert.equal(merged.scale, 115)
  assert.equal(merged.hideFromCapture, true)
  // 跨面板字段必须完整保留，绝不被旧草稿覆写回默认
  assert.equal(merged.motion, 'bounce')
  assert.equal(merged.keepCapsuleVisible, false)
  assert.equal(merged.autoCheckUpdates, true)
  assert.equal(merged.showOrcaAccounts, false)
  assert.deepEqual([...merged.orcaTrackedAccountIds], ['acc-a', 'acc-b'])

  // 独立字段变化不污染外观面板签名
  const sigA = appearanceSyncMod.buildDesktopAppearanceSignature(staleDraft, 'center', 320, 450, false)
  const sigB = appearanceSyncMod.buildDesktopAppearanceSignature(
    { ...staleDraft, motion: 'bounce', autoCheckUpdates: true, showOrcaAccounts: false, orcaTrackedAccountIds: ['acc-x'] },
    'center',
    320,
    450,
    false
  )
  assert.equal(sigA, sigB)

  // P1-4：恢复外观默认值仅重置外观与微调，严禁跨区误重置 motion / autoCheckUpdates / Orca 账号
  const reset = appearanceSyncMod.buildScopedAppearanceReset(
    { ...latestStore, scale: 120, hideFromCapture: true, webgl: false },
    defaults
  )
  assert.equal(reset.scale, 100)
  assert.equal(reset.hideFromCapture, false)
  assert.equal(reset.webgl, true)
  assert.equal(reset.motion, 'bounce')
  assert.equal(reset.autoCheckUpdates, true)
  assert.equal(reset.showOrcaAccounts, false)
  assert.deepEqual([...reset.orcaTrackedAccountIds], ['acc-a', 'acc-b'])

  // 隐藏后 240ms 内重开保护：有挂起 timer / saving / 合法脏值时跳过旧 store 覆盖
  assert.equal(
    appearanceSyncMod.shouldSkipStoreResyncOnOpen({ hasPendingTimer: true, saving: false, dirty: false, validSettings: true }),
    true
  )
  assert.equal(
    appearanceSyncMod.shouldSkipStoreResyncOnOpen({ hasPendingTimer: false, saving: false, dirty: true, validSettings: false }),
    false
  )

  // 验证生命周期 flush 与原子通道接入
  const desktopFeaturesSrc = readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const orcaPanelSrc = readFileSync(new URL('../src/features/settings/OrcaWechatPanel.vue', import.meta.url), 'utf8')
  const startupPanelSrc = readFileSync(new URL('../src/features/settings/SystemStartupUpdatePanel.vue', import.meta.url), 'utf8')
  assert.ok(desktopFeaturesSrc.includes('flushPendingSync'))
  assert.ok(desktopFeaturesSrc.includes("addEventListener('pagehide'"))
  assert.ok(desktopFeaturesSrc.includes("addEventListener('visibilitychange'"))
  assert.ok(desktopFeaturesSrc.includes('rollbackInvalidDraft'))
  assert.ok(orcaPanelSrc.includes('setOrcaTrackedAccounts'))
  assert.equal(orcaPanelSrc.includes("invokeHost('save_island_appearance'"), false, 'OrcaWechatPanel 不应整包写 save_island_appearance')
  assert.ok(orcaPanelSrc.includes('flushPendingSync'))
  assert.ok(startupPanelSrc.includes('saveIslandAppearancePatch'))
})

test('P0-3 / P1-3 / P2-5 / P2-6 回归：Ctrl+K 跨 Tab 跳过回顶、快捷键清空恢复冲突拦截与补齐搜索词条', () => {
  const settingsWindowSrc = readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  assert.ok(settingsWindowSrc.includes('skipNextScrollReset = true'))
  assert.ok(settingsWindowSrc.includes('if (shouldResetScroll)'))
  assert.ok(settingsWindowSrc.includes('shortcutsHasConflict'))
  assert.ok(settingsWindowSrc.includes('handleCloseSettings'))
  assert.ok(settingsWindowSrc.includes('focusSettingsWindow'))
  assert.equal(settingsWindowSrc.includes('v-if="props.standalone || isDesktop"'), false, '非 standalone 网页预览也应渲染 InlineToastBar')

  // P1-3：ShortcutDeck 冲突检测与默认热键契约
  const shortcutSrc = readFileSync(new URL('../src/features/settings/ShortcutDeck.vue', import.meta.url), 'utf8')
  assert.ok(shortcutSrc.includes('import type { ShortcutModel }'))
  assert.equal(shortcutSrc.includes('void ShortcutRecorder'), false)
  assert.ok(shortcutSrc.includes('clearShortcut'))
  assert.ok(shortcutSrc.includes('restoreDefaults'))
  assert.ok(shortcutSrc.includes("addEventListener('blur', stopRecording)"))
  assert.ok(shortcutSrc.includes("modifiers.push('Super')"))

  const scriptBlock = shortcutSrc.match(/<script lang="ts">([\s\S]*?)<\/script>/)
  assert.ok(scriptBlock)
  const { outputText } = ts.transpileModule(scriptBlock[1], {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  })
  const shortcutExports = {}
  runInNewContext(outputText, { exports: shortcutExports, require })
  assert.equal(shortcutExports.DEFAULT_SHORTCUTS.bar, 'Ctrl+Alt+Space')
  assert.equal(shortcutExports.DEFAULT_SHORTCUTS.ocr, 'Ctrl+Shift+O')
  assert.equal(shortcutExports.findDuplicateShortcuts(shortcutExports.DEFAULT_SHORTCUTS).size, 0)
  // 空串禁用不算冲突，大小写不敏感重复必须识别
  assert.equal(shortcutExports.findDuplicateShortcuts({ bar: '', clipboard: '', translation: 'Ctrl+Shift+F', ocr: '' }).size, 0)
  assert.equal(
    shortcutExports.findDuplicateShortcuts({ bar: 'Ctrl+Shift+F', clipboard: 'ctrl+shift+f', translation: '', ocr: '' }).size,
    1
  )

  // P2-5：搜索调音台/音量与动态节奏均可命中
  const mixerHits = searchMod.searchSettingsIndex('调音台')
  assert.ok(mixerHits.length > 0 && mixerHits[0].id === 'audio-mixer-guide')
  const motionHits = searchMod.searchSettingsIndex('弹跳')
  assert.ok(motionHits.length > 0 && motionHits[0].id === 'motion-style')
})

test('P0-4 & P1-5 回归：浅色模式 --success 满足 WCAG AA >= 4.5:1，皮肤语义按钮与液态玻璃浮层不压制', () => {
  const tokensCss = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8')
  const lightBlockMatch = tokensCss.match(/:root\[data-theme='light'\][\s\S]*?\n\}/)
  assert.ok(lightBlockMatch)
  const successHexMatch = lightBlockMatch[0].match(/--success:\s*(#[0-9a-fA-F]{6})/)
  assert.ok(successHexMatch, 'light 主题必须定义 6 位十六进制 --success')

  function relativeLuminance(hex) {
    const r = parseInt(hex.slice(1, 3), 16) / 255
    const g = parseInt(hex.slice(3, 5), 16) / 255
    const b = parseInt(hex.slice(5, 7), 16) / 255
    const lin = c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
  }
  const lumSuccess = relativeLuminance(successHexMatch[1])
  const contrastOnWhite = (1 + 0.05) / (lumSuccess + 0.05)
  assert.ok(contrastOnWhite >= 4.5, `light 主题 --success (${successHexMatch[1]}) 白底对比度 ${contrastOnWhite.toFixed(2)} 应 >= 4.5`)

  const benchSrc = readFileSync(new URL('../src/features/settings/IslandInstrumentBench.vue', import.meta.url), 'utf8')
  const orcaSrc = readFileSync(new URL('../src/features/settings/OrcaWechatPanel.vue', import.meta.url), 'utf8')
  assert.equal(benchSrc.includes('#34d399'), false, 'IslandInstrumentBench 不应硬编码低对比度亮绿')
  assert.equal(orcaSrc.includes('#10b981'), false, 'OrcaWechatPanel 不应硬编码低对比度亮绿')
  assert.ok(benchSrc.includes('width: min(316px, 100%)'))

  const structuralCss = readFileSync(new URL('../src/styles/structural-themes.css', import.meta.url), 'utf8')
  const boldCss = readFileSync(new URL('../src/styles/bold-themes.css', import.meta.url), 'utf8')
  const settingsCss = readFileSync(new URL('../src/features/settings/settings.css', import.meta.url), 'utf8')
  const themedSelectSrc = readFileSync(new URL('../src/components/ThemedSelect.vue', import.meta.url), 'utf8')
  const audioMixerSrc = readFileSync(new URL('../src/features/audio/AudioMixer.vue', import.meta.url), 'utf8')

  assert.ok(structuralCss.includes(":root[data-theme='pixel'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(boldCss.includes(":root[data-theme='blueprint'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(settingsCss.includes(":root[data-theme='midnight'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(settingsCss.includes(":root[data-theme='liquid-glass'] .settings-ui .switch.is-on"))
  assert.ok(settingsCss.includes(":root[data-theme='liquid-glass'] .settings-ui .btn-primary"))
  assert.ok(themedSelectSrc.includes('var(--pane-surface, var(--surface))'))
  assert.ok(audioMixerSrc.includes('var(--pane-surface, var(--surface-2))'))
})
