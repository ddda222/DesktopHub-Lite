/**
 * 设置中控台单元测试：
 * 覆盖 3 分组 6+1 导航结构、旧分区归一化、设置搜索框已移除契约、
 * 调音台显隐下沉纯逻辑以及 SettingsDisclosure 折叠摘要组件的真实 Vue 渲染行为。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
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

const sectionsMod = loadTsModule('../src/features/settings/settingsSections.ts')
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

test('6+1 三分组结构：清爽「常规 / 工具」分组，打包与联调分隔置底且去中二命名', () => {
  const groups = sectionsMod.SETTINGS_NAV_GROUPS
  const items = sectionsMod.SETTINGS_NAV_ITEMS
  assert.equal(groups.length, 3)
  assert.equal(items.length, 7)
  assert.deepEqual(
    Array.from(groups, g => g.label),
    ['常规', '工具', '']
  )
  assert.equal(groups[2].secondary, true)
  assert.equal(items[0].label, '外观')
  assert.deepEqual(
    Array.from(items, i => i.id),
    ['appearance', 'notifications', 'apps', 'clipboard', 'translation', 'system', 'pack']
  )
  assert.equal(items.some(i => i.id === 'audio'), false, '独立调音台 Tab 应已移除')
})

test('normalizeSettingsSection 向后兼容旧分区调用', () => {
  assert.equal(sectionsMod.normalizeSettingsSection('general'), 'appearance')
  assert.equal(sectionsMod.normalizeSettingsSection('audio'), 'appearance')
  assert.equal(sectionsMod.normalizeSettingsSection('mail'), 'notifications')
  assert.equal(sectionsMod.normalizeSettingsSection('approvals'), 'notifications')
  assert.equal(sectionsMod.normalizeSettingsSection('apps'), 'apps')
  assert.equal(sectionsMod.normalizeSettingsSection('clipboard'), 'clipboard')
  assert.equal(sectionsMod.normalizeSettingsSection('translation'), 'translation')
  assert.equal(sectionsMod.normalizeSettingsSection('system'), 'system')
  assert.equal(sectionsMod.normalizeSettingsSection('pack'), 'pack')
  assert.equal(sectionsMod.normalizeSettingsSection('unknown'), 'appearance')
  assert.equal(sectionsMod.normalizeSettingsSection(null), 'appearance')
})

test('设置页搜索框与旧搜索索引模块已彻底移除', () => {
  assert.equal(
    existsSync(new URL('../src/features/settings/settingsSearchIndex.ts', import.meta.url)),
    false,
    '废弃的 settingsSearchIndex.ts 应已删除'
  )
  const settingsWindowSrc = readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  assert.equal(settingsWindowSrc.includes('search-trigger'), false, '顶栏不应再包含设置搜索框')
  assert.equal(settingsWindowSrc.includes('search-palette'), false, '不应再渲染设置搜索面板')
  assert.equal(settingsWindowSrc.includes('searchSettingsIndex'), false, '不应再引用 searchSettingsIndex')
  assert.equal(settingsWindowSrc.includes('welcome-guide-strip'), false, '不应再保留装饰性欢迎引导条')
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

  // P1-4 & P1-1：恢复外观默认值仅重置外观与微调，严禁跨区误重置 motion / keepCapsuleVisible / autoCheckUpdates / Orca 账号
  const reset = appearanceSyncMod.buildScopedAppearanceReset(
    { ...latestStore, scale: 120, hideFromCapture: true, webgl: false, keepCapsuleVisible: true },
    defaults
  )
  assert.equal(reset.scale, 100)
  assert.equal(reset.hideFromCapture, false)
  assert.equal(reset.webgl, true)
  assert.equal(reset.motion, 'bounce')
  assert.equal(reset.keepCapsuleVisible, true)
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

test('P0-3 / P1-3 / P2-6 回归：快捷键清空恢复冲突拦截、窗口聚焦与 Toast 契约', () => {
  const settingsWindowSrc = readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  assert.ok(settingsWindowSrc.includes('shortcutsHasConflict'))
  assert.ok(settingsWindowSrc.includes('handleCloseSettings'))
  assert.ok(settingsWindowSrc.includes('focusSettingsWindow'))
  assert.equal(settingsWindowSrc.includes('v-if="props.standalone || isDesktop"'), false, '非 standalone 网页预览也应渲染 InlineToastBar')

  // P1-3：ShortcutDeck 冲突检测与默认热键契约
  const shortcutSrc = readFileSync(new URL('../src/features/settings/ShortcutDeck.vue', import.meta.url), 'utf8')
  assert.ok(shortcutSrc.includes('export interface ShortcutModel'))
  assert.equal(shortcutSrc.includes('ShortcutRecorder'), false)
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
})

test('P0-4 & P1-5 回归：浅色模式 --success 满足 WCAG AA >= 4.5:1，皮肤语义按钮不压制', () => {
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

  const orcaSrc = readFileSync(new URL('../src/features/settings/OrcaWechatPanel.vue', import.meta.url), 'utf8')
  assert.equal(orcaSrc.includes('#10b981'), false, 'OrcaWechatPanel 不应硬编码低对比度亮绿')

  const structuralCss = readFileSync(new URL('../src/styles/structural-themes.css', import.meta.url), 'utf8')
  const boldCss = readFileSync(new URL('../src/styles/bold-themes.css', import.meta.url), 'utf8')
  const settingsCss = readFileSync(new URL('../src/features/settings/settings.css', import.meta.url), 'utf8')
  const themedSelectSrc = readFileSync(new URL('../src/components/ThemedSelect.vue', import.meta.url), 'utf8')
  const audioMixerSrc = readFileSync(new URL('../src/features/audio/AudioMixer.vue', import.meta.url), 'utf8')

  assert.ok(structuralCss.includes(":root[data-theme='pixel'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(boldCss.includes(":root[data-theme='blueprint'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(settingsCss.includes(":root[data-theme='midnight'] .settings-ui .btn:not(.btn-danger):not(.btn-quiet-danger):not(.btn-primary):not(.btn-accent)"))
  assert.ok(themedSelectSrc.includes('var(--pane-surface, var(--surface))'))
  assert.ok(audioMixerSrc.includes('var(--pane-surface, var(--surface-2))'))
})

test('应用网格显示名称开关：整行可点、即时生效、隐藏名称不渲染占位并保持紧凑居中', async () => {
  const desktopFeaturesSrc = readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const appNameRowMatch = desktopFeaturesSrc.match(/<label class="set-row switch-row">(?:(?!<\/label>)[\s\S])*?应用网格显示名称(?:(?!<\/label>)[\s\S])*?<\/label>/)
  assert.ok(appNameRowMatch, '应用网格显示名称开关应采用整行可点的 label.switch-row')
  assert.ok(appNameRowMatch[0].includes('@change="onToggleShowAppNames'), '应用网格显示名称开关应直连即时同步函数 onToggleShowAppNames')
  assert.equal(appNameRowMatch[0].includes('set-desc'), false, '应用名开关行不应新增冗余说明文字')

  const controlsCss = readFileSync(new URL('../src/features/island/styles/island-controls.css', import.meta.url), 'utf8')
  assert.ok(
    controlsCss.includes('grid-template-columns: repeat(auto-fill, minmax(var(--app-cell-size), 1fr))'),
    '紧凑无字态网格应使用 minmax(var(--app-cell-size), 1fr) 均匀铺满行宽'
  )
  assert.ok(
    /\.island\s+\.app-grid:not\(\.with-names\)\s+\.app-tile\s*\{[\s\S]*?gap:\s*0;[\s\S]*?padding:\s*0;/.test(controlsCss),
    '无字态磁贴应清除 gap 与内边距以保证图标严格居中不留白'
  )

  const overflowSrc = readFileSync(new URL('../src/features/applications/OverflowGrid.vue', import.meta.url), 'utf8')
  assert.ok(overflowSrc.includes('state.ui.islandAppearance.showAppNames !== false'), '溢出网格应读取 showAppNames 状态')
  assert.ok(overflowSrc.includes("'is-icon-only': !showAppNames"), '溢出网格无字态应切换紧凑图标样式')

  // 真实 Vue 渲染验证 IslandAppLauncher 在 showAppNames 开/关时的 DOM 行为
  const launcherSrc = readFileSync(new URL('../src/features/island/components/IslandAppLauncher.vue', import.meta.url), 'utf8')
  const compiled = compileScript(parse(launcherSrc).descriptor, { id: 'island-app-launcher', inlineTemplate: true })
  const { outputText } = ts.transpileModule(compiled.content, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS }
  })
  const StubIcon = defineComponent({ props: ['name', 'size'], render: () => h('span', { class: 'stub-icon' }) })
  const noopDir = {}
  const exports = {}
  runInNewContext(outputText, {
    exports,
    require: id => {
      if (id === '@/components/Icon.vue') return { default: StubIcon }
      if (id === '@/lib/gsapMotion') return { vGsapHover: noopDir, vGsapPress: noopDir }
      if (id === '@/store') return { iconFor: () => '' }
      return require(id)
    }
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

  const showNames = ref(true)
  const root = node('root')
  const app = renderer.createApp({
    render: () =>
      h(exports.default, {
        modelValue: '',
        categories: [{ id: 'all', name: '全部' }],
        activeCategoryId: 'all',
        filteredApps: [{ id: 'a1', name: 'Chromium', target: 'chrome.exe', categoryId: 'all', color: '#3b82f6', initials: 'CR' }],
        showAppNames: showNames.value,
        canDragApps: true,
        appDrag: { active: false, tracking: false, appId: '', appName: '', appTarget: '', appColor: '', appInitials: '', overId: '', overEdge: 'before', ghostX: 0, ghostY: 0 },
        expanded: true,
        ghostTarget: null,
        getDismissSurface: () => null,
        bindAppSearchEl: () => {},
        bindAppGridEl: () => {}
      })
  })
  app.mount(root)
  try {
    await nextTick()
    let all = descendants(root)
    let grid = all.find(n => typeof n.props.class === 'string' && n.props.class.includes('app-grid'))
    assert.ok(grid && grid.props.class.includes('with-names'), '开启时应包含 with-names 类')
    assert.ok(all.some(n => typeof n.props.class === 'string' && n.props.class.includes('app-name')), '开启时应渲染应用名称节点')

    showNames.value = false
    await nextTick()
    all = descendants(root)
    grid = all.find(n => typeof n.props.class === 'string' && n.props.class.includes('app-grid'))
    assert.ok(grid && !grid.props.class.includes('with-names'), '关闭时应移除 with-names 类')
    assert.equal(all.some(n => typeof n.props.class === 'string' && n.props.class.includes('app-name')), false, '关闭时不应渲染应用名称占位节点')
  } finally {
    app.unmount()
  }
})

test('设置页极简重构守护：无中二标题、无三重蓝框、外观页无 Orca/方案 A/Bento 空盒、独立窗单层无重影', () => {
  const settingsWindowSrc = readFileSync(new URL('../src/features/settings/SettingsWindow.vue', import.meta.url), 'utf8')
  const sectionsSrc = readFileSync(new URL('../src/features/settings/settingsSections.ts', import.meta.url), 'utf8')
  const desktopFeaturesSrc = readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const orcaPanelSrc = readFileSync(new URL('../src/features/settings/OrcaWechatPanel.vue', import.meta.url), 'utf8')
  const settingsCss = readFileSync(new URL('../src/features/settings/settings.css', import.meta.url), 'utf8')
  const windowsRs = readFileSync(new URL('../src-tauri/src/windows.rs', import.meta.url), 'utf8')

  // 侧栏与标题去中二、去三重蓝框
  assert.equal(settingsWindowSrc.includes('控制中台'), false, '顶栏不应再出现「控制中台」')
  assert.equal(settingsWindowSrc.includes('nav-worm'), false, '侧栏不应再渲染左粗蓝竖条 nav-worm')
  assert.equal(sectionsSrc.includes('核心驾驶舱'), false, '侧栏分组不应再出现「核心驾驶舱」')
  assert.equal(sectionsSrc.includes('外观与仪态'), false, '侧栏项应精简为「外观」')
  assert.equal(sectionsSrc.includes('开发者'), false, '侧栏分组不应再出现「开发者」')

  // 外观页去 Bento 空盒、去方案 A、去 Orca 重复项
  assert.equal(desktopFeaturesSrc.includes('方案 A'), false, '外观页严禁再出现内部黑话「方案 A」')
  assert.equal(desktopFeaturesSrc.includes('bento-split-row'), false, '外观页不应再使用 Bento 非对称双列空盒')
  assert.equal(desktopFeaturesSrc.includes('bento-quick-specs'), false, '外观页不应再保留只读黑盒 quick-specs')
  assert.equal(desktopFeaturesSrc.includes('胶囊显示 Orca 双账号状态环'), false, '外观页不应重复出现 Orca 状态环开关')
  assert.equal(desktopFeaturesSrc.includes('前往通知与智能体'), false, '外观页不应重复出现 Orca 跳转卡片')
  assert.ok(orcaPanelSrc.includes('胶囊显示 Orca 双账号状态环'), 'Orca 状态环开关应唯一保留在通知与智能体页')

  // 方案 A 透明无边框设置窗守护：透明 HWND + 禁用 DWM 强制圆角与 1px 边框 + 非墨融保留圆角与投影
  assert.ok(
    /pub fn ensure_settings[\s\S]*?\.transparent\(true\)[\s\S]*?\.shadow\(false\)/.test(windowsRs),
    'Rust 独立设置窗应采用方案 A transparent(true) + shadow(false) 消除系统方盒边框'
  )
  assert.ok(
    windowsRs.includes('disable_transparent_window_dwm_frame') &&
      windowsRs.includes('DWMWA_WINDOW_CORNER_PREFERENCE') &&
      windowsRs.includes('DWMWA_BORDER_COLOR'),
    'Rust 独立设置窗应禁用 Windows 11 DWM 强制圆角与 1px 灰框'
  )
  assert.ok(
    /\.settings-ui\.is-standalone\s*\{[\s\S]*?background:\s*transparent/.test(settingsCss),
    '独立设置窗外层容器应保持透明底以承载方案 A 无边框圆角与墨融啃毛边'
  )
  assert.ok(
    /\.settings-ui\s+\.win\s*\{[\s\S]*?grid-template-rows:\s*minmax\(0,\s*1fr\)/.test(settingsCss),
    '设置窗主网格应限定 grid-template-rows: minmax(0, 1fr) 确保仅右侧内容区内部滚动'
  )
})

test('贴顶刘海 + 左侧竖轨下微信提醒条回归守护：强制归零 50% 偏移且不裁切右侧按钮', () => {
  const controlsCss = readFileSync(new URL('../src/features/island/styles/island-controls.css', import.meta.url), 'utf8')
  const notchRuleIdx = controlsCss.indexOf('.island.shape-notch .expanded-content .attention-strip {')
  const railResetMatch = controlsCss.match(
    /\.island\s+\.expanded-content\s+\.island-body-main\.is-rail-main\s*>\s*\.attention-strip,\s*\.island\.shape-notch\s+\.expanded-content\s+\.island-body-main\.is-rail-main\s*>\s*\.attention-strip\s*\{[\s\S]*?\}/
  )
  assert.ok(notchRuleIdx > 0, '应存在 shape-notch 微信提醒条基准规则')
  assert.ok(railResetMatch, 'island-controls.css 必须显式包含竖轨模式下微信提醒条归零偏移规则')
  assert.ok(
    controlsCss.indexOf(railResetMatch[0]) > notchRuleIdx,
    '竖轨归零偏移规则必须位于 shape-notch 规则之后，确保覆盖生效'
  )
  assert.ok(railResetMatch[0].includes('left: 0;'), '必须显式重置 left: 0')
  assert.ok(railResetMatch[0].includes('margin-left: 0;'), '必须显式重置 margin-left: 0')
  assert.ok(railResetMatch[0].includes('translate: none;'), '必须显式重置 translate: none')
  assert.ok(railResetMatch[0].includes('width: 100%;'), '必须显式铺满 100% 宽度')
})

test('设置页「导航形态」极简控件：无搜索框、无说明文字、三档分段直连 setIslandNavLayout', () => {
  const desktopFeaturesSrc = readFileSync(new URL('../src/features/settings/DesktopFeatures.vue', import.meta.url), 'utf8')
  const navBlockMatch = desktopFeaturesSrc.match(/data-setting-anchor="nav-layout-selector"[\s\S]*?<\/div>/)
  assert.ok(navBlockMatch, '外观板块应包含 nav-layout-selector 导航形态切换块')
  assert.ok(navBlockMatch[0].includes('导航形态'), '应包含极简标签「导航形态」')
  assert.ok(navBlockMatch[0].includes('islandNavLayoutOptions'), '应绑定三档导航形态选项')
  assert.equal(navBlockMatch[0].includes('set-desc'), false, '严禁堆砌说明文字/副标题/科普提示')
  assert.ok(desktopFeaturesSrc.includes('setIslandNavLayout'), '应直连 setIslandNavLayout 持久化')
})
