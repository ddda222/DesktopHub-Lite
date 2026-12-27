#!/usr/bin/env node
/**
 * 翻页视角方向联动 + 逐行 85ms 错峰滑入 + 共享滑动页签底线指示器单测（零外部依赖）：
 * - 方向计算（carousel：左→右 +1 / +52px，右→左 -1 / -52px）
 * - 错峰延迟（前 6 项 0/85/170/255/340/425ms，第 7 项起温和压缩并严格封顶 <= 450ms）
 * - 多列网格按 offsetTop 同排合波
 * - reduced-motion 降级零过渡、首帧挂载 0ms 瞬落、切 tab 显式过渡属性（禁 transition: all）
 * - 全仓接入契约与红线守卫（一级 10 分类 + 9 大页内切换 + 零模糊 + 零 TODO/FIXME）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

async function loadTsModule(relPath) {
  const fullPath = path.join(root, relPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const url = `data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`
  return import(url)
}

test('翻页视角方向与起点位移计算精确匹配拍板参数', async () => {
  const mod = await loadTsModule('src/lib/directionalDeepList.ts')
  assert.equal(mod.DIRECTIONAL_STAGGER_DURATION_MS, 190)
  assert.equal(mod.DIRECTIONAL_STAGGER_DISTANCE_PX, 52)
  assert.equal(mod.DIRECTIONAL_STAGGER_STEP_MS, 85)
  assert.equal(mod.DIRECTIONAL_STAGGER_LINEAR_ITEMS, 6)
  assert.equal(mod.DIRECTIONAL_STAGGER_MAX_DELAY_MS, 450)
  assert.equal(mod.DIRECTIONAL_STAGGER_EASING, 'cubic-bezier(0.16, 1, 0.3, 1)')

  const sections = ['applications', 'notifications', 'clipboard', 'translation', 'files']
  assert.equal(mod.resolveDirectionalNavDir(sections, 'applications', 'notifications'), 1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'notifications', 'applications'), -1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'translation', 'translation', -1), -1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'unknown', 'files', 1), 1)

  // carousel 翻页视角：左切右(+1)从右侧(+52)滑入，右切左(-1)从左侧(-52)滑入
  assert.equal(mod.computeCarouselStartX(1), 52)
  assert.equal(mod.computeCarouselStartX(-1), -52)
  assert.equal(mod.computeCarouselStartX(1, 56), 56)
  assert.equal(mod.computeCarouselStartX(-1, 48), -48)
})

test('错峰延迟：前 6 项严格 85ms 等差，第 7 项起温和压缩且封顶 <= 450ms', async () => {
  const { computeDirectionalStaggerDelayMs } = await loadTsModule('src/lib/directionalDeepList.ts')
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((i) => computeDirectionalStaggerDelayMs(i)),
    [0, 85, 170, 255, 340, 425]
  )
  assert.equal(computeDirectionalStaggerDelayMs(-3), 0)
  assert.equal(computeDirectionalStaggerDelayMs(Number.NaN), 0)

  let prev = 425
  for (let i = 6; i <= 200; i += 1) {
    const delay = computeDirectionalStaggerDelayMs(i)
    assert.ok(delay >= prev, `索引 ${i} 延迟不得回退：${delay} < ${prev}`)
    assert.ok(delay <= 450, `索引 ${i} 延迟不得超过 450ms：${delay}`)
    prev = delay
  }
  assert.equal(computeDirectionalStaggerDelayMs(6), 433)
  assert.equal(computeDirectionalStaggerDelayMs(200), 450)
})

test('波次分配与减弱动效降级逻辑', async () => {
  const { assignDirectionalWaveIndices, shouldRunDirectionalMotion } = await loadTsModule(
    'src/lib/directionalDeepList.ts'
  )

  const waves = assignDirectionalWaveIndices([
    { mode: 'item', offsetTop: 0 },
    { mode: 'grid-cell', offsetTop: 40 },
    { mode: 'grid-cell', offsetTop: 41 },
    { mode: 'grid-cell', offsetTop: 40 },
    { mode: 'grid-cell', offsetTop: 98 },
    { mode: 'grid-cell', offsetTop: 99 },
    { mode: 'item', offsetTop: 180 }
  ])
  assert.deepEqual(waves, [0, 1, 1, 1, 2, 2, 3])

  assert.equal(shouldRunDirectionalMotion(true), false)
  assert.equal(shouldRunDirectionalMotion(false), true)
})

test('滑动页签指示器：首帧 0ms 瞬落、切 tab 显式过渡、降级零过渡', async () => {
  const mod = await loadTsModule('src/lib/slidingTabIndicator.ts')
  assert.equal(mod.shouldAnimateSlidingIndicator(null, 'translate', false), false)
  assert.equal(mod.shouldAnimateSlidingIndicator('translate', null, false), false)
  assert.equal(mod.shouldAnimateSlidingIndicator('translate', 'translate', false), false)
  assert.equal(mod.shouldAnimateSlidingIndicator('translate', 'ask', true), false)
  assert.equal(mod.shouldAnimateSlidingIndicator('translate', 'ask', false), true)

  const initialStyle = mod.computeSlidingIndicatorStyle(
    { left: 12, width: 32 },
    { animate: false, reducedMotion: false }
  )
  assert.equal(initialStyle.transform, 'translate3d(12px, 0, 0)')
  assert.equal(initialStyle.width, '32px')
  assert.equal(initialStyle.transition, 'none')

  const slideStyle = mod.computeSlidingIndicatorStyle(
    { left: 56, width: 40 },
    { animate: true, reducedMotion: false }
  )
  assert.equal(slideStyle.transform, 'translate3d(56px, 0, 0)')
  assert.equal(slideStyle.width, '40px')
  assert.ok(slideStyle.transition.includes('var(--tab-slide-dur, var(--seg-dur, 220ms))'))
  assert.ok(slideStyle.transition.includes('cubic-bezier(0.16, 1, 0.3, 1)'))
  assert.equal(/transition:\s*all/i.test(String(slideStyle.transition)), false)

  const reducedStyle = mod.computeSlidingIndicatorStyle(
    { left: 56, width: 40 },
    { animate: true, reducedMotion: true }
  )
  assert.equal(reducedStyle.transition, 'none')

  const hiddenStyle = mod.computeSlidingIndicatorStyle(null, { animate: true, reducedMotion: false })
  assert.equal(hiddenStyle.opacity, 0)
})

test('全软件接入契约：一级 10 分类 + 9 大页内切换 + 红线零违反', () => {
  const geom = read('src/features/island/composables/useIslandGeometry.ts')
  assert.ok(geom.includes('runDirectionalStagger') && geom.includes('cancelDirectionalStagger'))
  assert.ok(!geom.includes('PANE_SWITCH_EASE') && !geom.includes('paneTween'))

  const requiredFiles = [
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
  for (const rel of requiredFiles) {
    const src = read(rel)
    assert.ok(src.includes('SlidingTabs'), `${rel} 必须接入共享 SlidingTabs`)
    assert.ok(!/TODO|FIXME/.test(src), `${rel} 不得包含 TODO/FIXME`)
  }

  const staggerFiles = [
    'src/features/translation/TranslationPanel.tsx',
    'src/features/routing/FlClashRoutingPanel.tsx',
    'src/features/routing/RoutingHeaderAndModals.tsx',
    'src/features/routing/TrafficChartView.tsx',
    'src/features/expenses/ExpensesPanel.tsx',
    'src/features/island/components/IslandAppLauncher.tsx',
    'src/features/island/components/DesktopFilesTab.tsx',
    'src/features/clipboard/ClipboardPopover.tsx',
    'src/features/pack/PackConsole.tsx',
    'src/features/pack/PortSentinel.tsx',
    'src/features/notifications/NotificationsCenter.tsx',
    'src/features/sticky/StickyNotesView.tsx',
    'src/features/files/FileShelf.tsx'
  ]
  for (const rel of staggerFiles) {
    const src = read(rel)
    assert.ok(src.includes('useDirectionalStagger'), `${rel} 必须接入 useDirectionalStagger`)
  }

  const engineSrc = read('src/lib/directionalDeepList.ts')
  assert.ok(!/feGaussianBlur|filter\s*:|blur\(/i.test(engineSrc), '错峰引擎严禁加入 SVG/CSS 模糊')
  assert.ok(!/TODO|FIXME/.test(engineSrc), '错峰引擎不得包含 TODO/FIXME')

  const customCss = read('src/styles/theme-custom.css')
  assert.ok(customCss.includes('--tab-slide-dur: var(--seg-dur, 220ms);'))
  assert.ok(customCss.includes('.dhl-tabs-text.has-sliding-indicator'))
  assert.ok(customCss.includes('.dhl-tab-indicator'))

  const launcher = read('src/features/island/components/IslandAppLauncher.tsx')
  assert.ok(launcher.includes('resolvedDesktopFilesTab'), 'DesktopFilesTab 必须接入同步直出预热缓存')

  const translateSrc = read('src/features/translation/TranslationPanel.tsx')
  assert.ok(!translateSrc.includes('opacity: 0, y: 6'), 'TranslationPanel 必须移除外层垂直弹出动画')
})
