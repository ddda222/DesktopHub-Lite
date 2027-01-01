#!/usr/bin/env node
/**
 * 精选 15 个 React Bits 交互原语融合回归单测（零外部依赖）：
 * 1. 15 个组件模块与样式底座齐全并统一导出
 * 2. 依赖瘦身与性能红线（零 @hugeicons / matter-js / WebGL / 多层 backdrop-filter / 全局 mousemove / transition:all / TODO）
 * 3. 原型硬编码死色清零守卫
 * 4. 展开页保留无框 SlidingTabs（未被 RbRubberSegment 误替换）
 * 5. 全局原语与业务模块接入点校验
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function stripComments(source, ext) {
  if (ext === '.css') return source.replace(/\/\*[\s\S]*?\*\//g, '')
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

const RB_COMPONENTS = [
  'RbElasticSlider',
  'RbCounter',
  'RbStatusMark',
  'RbCodeSlots',
  'RbBellToggle',
  'RbFolder',
  'RbThoughtLine',
  'RbSpringCheck',
  'RbHoldButton',
  'RbSquishSwitch',
  'RbRubberSegment',
  'RbGlideSelect',
  'RbSpecularButton',
  'RbGradualBlur',
  'RbAgentGateAction',
  'RbContextMeterRing',
  'RbDailyBarRibbon',
  'RbAgentCurveLoader'
]

test('1. 15 个共享原语模块与样式入口齐全并统一导出', () => {
  const indexSrc = read('src/components/rb/index.ts')
  for (const name of RB_COMPONENTS) {
    assert.ok(fs.existsSync(path.join(root, `src/components/rb/${name}.tsx`)), `缺少组件文件：${name}.tsx`)
    assert.ok(indexSrc.includes(name), `src/components/rb/index.ts 未导出 ${name}`)
  }
  assert.ok(fs.existsSync(path.join(root, 'src/styles/rb-primitives.css')), '缺少 src/styles/rb-primitives.css')
  assert.ok(read('src/styles/global.ts').includes('./rb-primitives.css'), 'global.ts 未引入 rb-primitives.css')
  assert.ok(read('src/styles/light.ts').includes('./rb-primitives.css'), 'light.ts 未引入 rb-primitives.css')
  assert.ok(read('src/components/HubMotionConfig.tsx').includes('MotionConfig'), 'HubMotionConfig 未包裹 MotionConfig')
})

test('2. 依赖瘦身与零重型引擎 / 零常驻监听红线', () => {
  const pkg = JSON.parse(read('package.json'))
  const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) }
  for (const banned of ['matter-js', '@hugeicons/react', '@hugeicons/core-free-icons']) {
    assert.equal(banned in allDeps, false, `package.json 严禁安装 ${banned}`)
  }
  assert.ok('motion' in (pkg.dependencies ?? {}), 'package.json 应依赖轻量官方 motion 包')

  const rbDir = path.join(root, 'src/components/rb')
  const files = fs
    .readdirSync(rbDir)
    .filter((f) => /\.(ts|tsx)$/.test(f))
    .map((f) => `src/components/rb/${f}`)
  files.push('src/styles/rb-primitives.css')

  const bannedColorRe = /#(?:15171b|54b5c2|ece9e2|1c1c1f|27272a|dc3745|3d8bff|0284c7|0078d4)\b/i
  const bannedGlobalMoveRe = /window\.addEventListener\(\s*['"](?:mousemove|pointermove)['"]/
  const bannedWebGlRe = /webgl2|getContext\(\s*['"]webgl/i
  const bannedTransitionRe = /transition\s*:\s*all\b|\btransition-all\b/

  for (const rel of files) {
    const ext = path.extname(rel)
    const clean = stripComments(read(rel), ext)
    assert.equal(/@hugeicons|matter-js/.test(clean), false, `${rel} 不得引用 @hugeicons 或 matter-js`)
    assert.equal(bannedWebGlRe.test(clean), false, `${rel} 不得使用 WebGL`)
    assert.equal(bannedColorRe.test(clean), false, `${rel} 不得残留原型硬编码死色 Hex`)
    assert.equal(bannedGlobalMoveRe.test(clean), false, `${rel} 不得挂全局 window mousemove/pointermove`)
    assert.equal(bannedTransitionRe.test(clean), false, `${rel} 不得使用 transition: all`)
    assert.equal(/\b(?:TODO|FIXME)\b/.test(clean), false, `${rel} 不得包含 TODO/FIXME`)
  }

  // GradualBlur 严禁使用重型 backdrop-filter: blur(
  assert.equal(/backdrop-filter\s*:\s*blur\(/i.test(stripComments(read('src/components/rb/RbGradualBlur.tsx'), '.tsx')), false)
  assert.equal(/backdrop-filter\s*:\s*blur\(/i.test(stripComments(read('src/styles/rb-primitives.css'), '.css')), false)
})

test('3. 展开页主/子页签保留 SlidingTabs 且各业务模块接入契约完整', () => {
  const tabFiles = [
    'src/features/translation/TranslationPanel.tsx',
    'src/features/routing/RoutingHeaderAndModals.tsx',
    'src/features/routing/TrafficChartView.tsx',
    'src/features/expenses/ExpensesPanel.tsx',
    'src/features/island/components/IslandAppLauncher.tsx',
    'src/features/clipboard/ClipboardPopover.tsx',
    'src/features/pack/PackConsole.tsx',
    'src/features/notifications/NotificationsCenter.tsx',
    'src/features/sticky/StickyNotesView.tsx',
    'src/features/files/FileShelf.tsx'
  ]
  for (const rel of tabFiles) {
    const src = read(rel)
    assert.ok(src.includes('SlidingTabs'), `${rel} 必须继续保留无框 SlidingTabs`)
    assert.equal(src.includes('RbRubberSegment'), false, `${rel} 严禁使用 RbRubberSegment 替代展开页 SlidingTabs`)
  }

  const integrationChecks = [
    ['src/components/MotionSwitch.tsx', ['RbSquishSwitch']],
    ['src/components/SegmentedControl.tsx', ['RbRubberSegment']],
    ['src/components/ThemedSelect.tsx', ['useGlideHighlight', 'rb-glide-pill']],
    ['src/features/audio/AudioMixer.tsx', ['RbElasticSlider', 'RbSpecularButton']],
    ['src/features/expenses/ExpensesPanel.tsx', ['RbCounter', 'RbThoughtLine', 'RbSpecularButton', 'RbGradualBlur', 'RbStatusMark', 'RbContextMeterRing', 'RbDailyBarRibbon']],
    ['src/features/expenses/ExpenseSubscriptionsView.tsx', ['RbCounter', 'RbThoughtLine']],
    ['src/features/routing/RoutingHeaderAndModals.tsx', ['RbCounter', 'RbStatusMark', 'RbSpecularButton']],
    // 免打扰开关已收进订阅行 ··· 菜单，不再画行内铃铛
    ['src/features/routing/ProxyPoolsTab.tsx', ['RbStatusMark', 'QuietMoreMenu', 'onToggleProfileMuted']],
    ['src/features/routing/FlClashRoutingPanel.tsx', ['RbGradualBlur']],
    ['src/features/pack/PackConsole.tsx', ['RbStatusMark']],
    ['src/features/pack/PortSentinel.tsx', ['RbStatusMark']],
    ['src/features/notifications/NotificationsCenter.tsx', ['QuietMoreMenu', 'RbGradualBlur', 'QuietEmptyState', 'setEnableSystemNotifications(true)', 'NotificationPreview']],
    ['src/features/notifications/NotificationPreview.tsx', ['RbCodeSlots']],
    ['src/features/island/ApprovalPrompt.tsx', ['RbAgentGateAction']],
    ['src/features/files/FileShelf.tsx', ['RbFolder', 'RbSpringCheck', 'RbHoldButton', 'QuietEmptyState']],
    // 清空历史收进页 ··· 菜单，防误触由长按改为菜单内二次确认
    ['src/features/translation/TranslationPanel.tsx', ['RbThoughtLine', 'RbSpecularButton', "confirmLabel: '再点一次确认清空'", 'RbGradualBlur']],
    ['src/features/sticky/StickyNotesView.tsx', ['RbSpringCheck', 'RbGradualBlur']],
    ['src/features/clipboard/ClipboardPopover.tsx', ['RbSpringCheck', 'RbHoldButton', 'RbSpecularButton', 'RbGradualBlur']]
  ]

  for (const [rel, tokens] of integrationChecks) {
    const src = read(rel)
    for (const tok of tokens) {
      assert.ok(src.includes(tok), `${rel} 缺少接入符号：${tok}`)
    }
  }
})

test('4. Item #185 专项回归：微信开关等宽锁宽、筛选胶囊防裁切、消费双图零静息 rAF 与 Token 绑定', () => {
  const bellSrc = read('src/components/rb/RbBellToggle.tsx')
  assert.ok(
    bellSrc.includes('rb-bell-toggle__label-slot') && bellSrc.includes('rb-bell-toggle__label-sizer'),
    'RbBellToggle 带文案态必须使用等宽重叠槽位锁定外宽'
  )
  const layoutSrc = read('src/features/island/composables/useIslandLayout.ts')
  assert.ok(
    layoutSrc.includes('reserveWechat: true') && !layoutSrc.includes('reserveWechat: Boolean(ui.wechatEnabled)'),
    'useIslandLayout 必须恒定预留 reserveWechat: true，防止点击微信开关顶宽灵动岛'
  )
  const expSrc = read('src/features/expenses/ExpensesPanel.tsx')
  assert.ok(
    expSrc.includes('min-h-[28px] items-center justify-between gap-2 py-0.5 min-w-0'),
    'ExpensesPanel 筛选胶囊行必须留足 min-h-[28px] 安全余量防止顶部描边裁切'
  )
  const cmSrc = read('src/components/rb/RbContextMeterRing.tsx')
  assert.ok(
    cmSrc.includes('--chart-track') && cmSrc.includes('RbCounter') && cmSrc.includes('a.cancel()'),
    'RbContextMeterRing 必须绑定 --chart-track、复用 RbCounter 并在清理时取消入场动画'
  )
  const dbrSrc = read('src/components/rb/RbDailyBarRibbon.tsx')
  assert.ok(
    dbrSrc.includes('--chart-bar') &&
      dbrSrc.includes('--chart-grid') &&
      dbrSrc.includes('cancelAnimationFrame') &&
      dbrSrc.includes('expenses-trend-bar-btn') &&
      dbrSrc.includes('data-chart-bar="true"') &&
      !/filter\s*:\s*`?blur\(/i.test(dbrSrc),
    'RbDailyBarRibbon 必须绑定 --chart-* Token、清理 rAF、保留 QA 选择器且禁用 blur 滤镜'
  )
})

test('5. SegmentedControl 与 RbRubberSegment 多选项网格分流与克隆层对齐守卫', async () => {
  const segSrc = read('src/components/SegmentedControl.tsx')
  const rbSegSrc = read('src/components/rb/RbRubberSegment.tsx')
  const rbCss = read('src/styles/rb-primitives.css')
  const uiCss = read('src/styles/ui-primitives.css')
  const dfSrc = read('src/features/settings/DesktopFeatures.tsx')
  const zonesSrc = read('src/features/settings/theme-custom/ThemeZonesSection.tsx')

  assert.ok(segSrc.includes('export function shouldUseGridSegmented'), 'SegmentedControl 必须导出 shouldUseGridSegmented 分流函数')
  assert.ok(segSrc.includes('dhl-seg-grid'), 'SegmentedControl 必须实现多行等宽网格模式 dhl-seg-grid')
  assert.ok(
    rbCss.includes('.settings-ui .seg.rb-rubber-segment') && rbCss.includes('gap: 0;'),
    'rb-primitives.css 必须阻断 .settings-ui .seg 对 RbRubberSegment 的 inline-flex/gap 覆写'
  )
  assert.ok(
    uiCss.includes('.settings-ui .seg.dhl-seg-grid') && uiCss.includes('minmax(0, 1fr)'),
    'ui-primitives.css 必须定义高特异度 .dhl-seg-grid 等宽防挤压网格样式'
  )
  assert.ok(
    rbSegSrc.includes('copyRefs') && rbSegSrc.includes('copyEl.style.left') && rbSegSrc.includes('copyEl.style.width'),
    'RbRubberSegment 必须同步每个克隆副本的实测坐标与宽度'
  )
  assert.ok(
    dfSrc.includes('name="telemetry-style"') &&
      dfSrc.includes('layout="grid"') &&
      dfSrc.includes('columns={4}') &&
      !dfSrc.includes('!grid !h-auto w-full grid-cols-4'),
    'DesktopFeatures 仪表样式必须显式使用 layout="grid" columns={4}，严禁继续硬塞 RbRubberSegment'
  )
  assert.ok(
    zonesSrc.includes('name="theme-zone-picker"') &&
      zonesSrc.includes('layout="grid"') &&
      zonesSrc.includes('columns={5}'),
    'ThemeZonesSection 5 项分区必须显式使用网格模式'
  )

  // 运行期校验全仓所有 5+ 项 SegmentedControl 分流判定
  const { stripTypeScriptTypes } = await import('node:module')
  const match = segSrc.match(/export function shouldUseGridSegmented[\s\S]*?\n  return false\r?\n\}/)
  assert.ok(match, '未找到 shouldUseGridSegmented 源码块')
  const helperCode = stripTypeScriptTypes(
    `type SegmentedLayoutMode = 'auto' | 'row' | 'grid'\n${match[0]}`,
    { mode: 'transform' }
  )
  const modUrl = `data:text/javascript;base64,${Buffer.from(helperCode, 'utf8').toString('base64')}`
  const { shouldUseGridSegmented } = await import(modUrl)
  assert.equal(shouldUseGridSegmented({ optionsCount: 8, hasPreview: true }), true)
  assert.equal(shouldUseGridSegmented({ optionsCount: 5 }), true)
  assert.equal(shouldUseGridSegmented({ optionsCount: 4, hasPreview: true }), true)
  assert.equal(shouldUseGridSegmented({ optionsCount: 3 }), false)
  assert.equal(shouldUseGridSegmented({ optionsCount: 4 }), false)
  assert.equal(shouldUseGridSegmented({ optionsCount: 3, layout: 'grid' }), true)
  assert.equal(shouldUseGridSegmented({ optionsCount: 3, columns: 3 }), true)
})

test('RbHoldButton 减弱动效：只关填充动画，蓄力计时照常（短按不触发）', async () => {
  const ts = (await import('typescript')).default
  const src = read('src/components/rb/rbHoldTiming.ts')
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  const T = await import(`data:text/javascript;base64,${Buffer.from(out, 'utf8').toString('base64')}`)
  // 蓄力（0 → 1）：正常动画；减弱动效下不立即完成，交给计时器
  assert.equal(T.planHoldDrive(false, 0, 1), 'animate')
  assert.equal(T.planHoldDrive(true, 0, 1), 'defer')
  // 回退 / 复位（→ 0）：减弱动效下立即落位
  assert.equal(T.planHoldDrive(true, 0.4, 0), 'instant')
  assert.equal(T.planHoldDrive(true, 1, 0), 'instant')
  assert.equal(T.holdCompleteDelayMs(true, 700), 700)
  assert.equal(T.holdCompleteDelayMs(false, 700), 790)
  const btn = read('src/components/rb/RbHoldButton.tsx')
  assert.match(btn, /const plan = planHoldDrive\(isRbReducedMotionNow\(\), m\.p, to\)\s*if \(plan === 'defer'\) return/)
  assert.match(btn, /window\.setTimeout\(complete, holdCompleteDelayMs\(isRbReducedMotionNow\(\), holdDurationMs\)\)/)
  assert.doesNotMatch(btn, /if \(isRbReducedMotionNow\(\)\) \{\s*m\.p = to/, '减弱动效不得直接跳到完成')
})
