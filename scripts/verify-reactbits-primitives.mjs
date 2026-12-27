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
  'RbAgentGateAction'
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
    ['src/features/expenses/ExpensesPanel.tsx', ['RbCounter', 'RbThoughtLine', 'RbSpecularButton', 'RbGradualBlur', 'RbStatusMark']],
    ['src/features/expenses/ExpenseSubscriptionsView.tsx', ['RbCounter', 'RbThoughtLine']],
    ['src/features/routing/RoutingHeaderAndModals.tsx', ['RbCounter', 'RbStatusMark', 'RbSpecularButton']],
    ['src/features/routing/ProxyPoolsTab.tsx', ['RbStatusMark', 'RbBellToggle']],
    ['src/features/routing/FlClashRoutingPanel.tsx', ['RbGradualBlur']],
    ['src/features/pack/PackConsole.tsx', ['RbStatusMark']],
    ['src/features/pack/PortSentinel.tsx', ['RbStatusMark']],
    ['src/features/notifications/NotificationsCenter.tsx', ['RbCodeSlots', 'RbBellToggle', 'RbHoldButton', 'RbGradualBlur', 'RbSpecularButton']],
    ['src/features/island/ApprovalPrompt.tsx', ['RbAgentGateAction']],
    ['src/features/files/FileShelf.tsx', ['RbFolder', 'RbSpringCheck', 'RbHoldButton', 'RbSpecularButton']],
    ['src/features/translation/TranslationPanel.tsx', ['RbThoughtLine', 'RbSpecularButton', 'RbHoldButton', 'RbGradualBlur']],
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
