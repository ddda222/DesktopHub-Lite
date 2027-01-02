#!/usr/bin/env node
/**
 * 翻页视角方向联动 + 逐行 85ms 错峰滑入 + 共享滑动页签底线指示器单测（零外部依赖）：
 * - 方向计算（carousel：左→右 +1 / +52px，右→左 -1 / -52px）
 * - 错峰延迟（前 6 项 0/85/170/255/340/425ms，第 7 项起温和压缩并严格封顶 <= 450ms）
 * - 多列网格按 offsetTop 同排合波
 * - reduced-motion 降级零过渡、首帧挂载 0ms 瞬落、切 tab 显式过渡属性（禁 transition: all）
 * - 全仓接入契约与红线守卫（一级 9 分类 + 9 大页内切换 + 零模糊 + 零 TODO/FIXME）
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

  const sections = ['applications', 'notifications', 'clipboard', 'translation', 'audio']
  assert.equal(mod.resolveDirectionalNavDir(sections, 'applications', 'notifications'), 1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'notifications', 'applications'), -1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'translation', 'translation', -1), -1)
  assert.equal(mod.resolveDirectionalNavDir(sections, 'unknown', 'audio', 1), 1)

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

test('全软件接入契约：一级 9 分类 + 9 大页内切换 + 红线零违反', () => {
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

test('横向抖动 P0/P1 回归守卫：零字重挤跳、SlidingTabs 防打断、OverflowChipBar 纯 transform、滚动区防溢出与壳体对齐', async () => {
  const { SLIDING_TAB_SLIDE_WINDOW_MS, resolveSlidingIndicatorAnimate } = await loadTsModule(
    'src/lib/slidingTabIndicator.ts'
  )
  assert.ok(SLIDING_TAB_SLIDE_WINDOW_MS >= 220, '滑行保护窗口应覆盖完整底线过渡时长')
  // 切换同帧即便 measureKey 变更也不得打断滑动
  assert.equal(
    resolveSlidingIndicatorAnimate({
      prevKey: 'system',
      nextKey: 'messages',
      reducedMotion: false,
      withinSlideWindow: false
    }),
    true
  )
  // 滑行窗口内角标变化或 RO 回调不得瞬移
  assert.equal(
    resolveSlidingIndicatorAnimate({
      prevKey: 'messages',
      nextKey: 'messages',
      reducedMotion: false,
      withinSlideWindow: true,
      isResizeEvent: true,
      containerWidthDelta: 3
    }),
    true
  )
  // 稳态缩放或静态微抖返回 false（0ms 贴齐）
  assert.equal(
    resolveSlidingIndicatorAnimate({
      prevKey: 'messages',
      nextKey: 'messages',
      reducedMotion: false,
      withinSlideWindow: false,
      isResizeEvent: true,
      containerWidthDelta: 1
    }),
    false
  )
  // 减弱动效恒为 false
  assert.equal(
    resolveSlidingIndicatorAnimate({
      prevKey: 'system',
      nextKey: 'messages',
      reducedMotion: true,
      withinSlideWindow: true
    }),
    false
  )

  // 字重零挤跳守卫
  const uiPrim = read('src/styles/ui-primitives.css')
  assert.match(uiPrim, /\.dhl-seg \.dhl-seg-item\.is-on\s*\{[^}]*font-weight:\s*500;/s)
  assert.match(
    uiPrim,
    /\.dhl-tab-text:is\(\.is-active,\s*\.is-on,\s*\[aria-selected='true'\]\)\s*\{[^}]*font-weight:\s*500;/s
  )
  assert.match(uiPrim, /\.dhl-tab-count\s*\{[^}]*min-width:\s*18px;/s)

  const baseCss = read('src/styles/base.css')
  assert.match(baseCss, /\.seg-item\.is-on\s*\{[^}]*font-weight:\s*500;/s)
  const settingsCss = read('src/features/settings/settings.css')
  assert.match(settingsCss, /\.settings-ui \.seg-item\.is-on\s*\{[^}]*font-weight:\s*500;/s)
  const islandControlsCss = read('src/features/island/styles/island-controls.css')
  // 分类按钮常态与选中必须同字重（2027-01 起统一为 400），否则切换时整排会被挤动
  assert.match(islandControlsCss, /\.island \.categories button\s*\{[^}]*font-weight:\s*400;/s)
  assert.match(islandControlsCss, /\.island \.categories button\.selected\s*\{[^}]*font-weight:\s*400;/s)
  assert.match(islandControlsCss, /\.island \.categories\.overflow-chip-bar button\.selected\s*\{[^}]*font-weight:\s*400;/s)

  const qlViewer = read('src/features/files/QuickLookViewer.tsx')
  assert.ok(qlViewer.includes('ql-counter min-w-[48px]'))
  assert.ok(qlViewer.includes('ql-zoom-val inline-block min-w-[42px]'))
  assert.ok(qlViewer.includes('ql-sheet-tab h-6 px-2.5 rounded-chip text-xs font-medium'))
  assert.ok(!qlViewer.includes('bg-[var(--ql-accent)] text-[var(--ql-accent-text)] font-semibold'))

  const innerLitCard = read('src/features/settings/InnerLitSettingsCard.tsx')
  assert.ok(!innerLitCard.includes('bg-[var(--accent)] text-[var(--accent-text)] font-semibold'))

  const themePanel = read('src/features/settings/ThemeCustomPanel.tsx')
  assert.ok(!themePanel.includes('bg-[var(--accent-weak)] text-ink font-semibold'))

  // OverflowChipBar 纯 transform 滑块与低过冲守卫
  const chipBar = read('src/components/OverflowChipBar.tsx')
  assert.ok(!chipBar.includes('pill.style.width'), 'OverflowChipBar 不得在 rAF 或同步路径写入 pill.style.width')
  assert.ok(chipBar.includes('scaleX(') && chipBar.includes('PILL_BASE_WIDTH'))
  assert.ok(chipBar.includes('createAppleSpring(0, 0.28, 0.03)'))

  // 滚动容器 overflow-x-hidden 与 scrollbar-gutter: stable 守卫
  const notifCss = read('src/features/notifications/notifications.css')
  assert.ok(!notifCss.includes('scrollbar-gutter'), 'notifications.css 不得在外层 overflow-hidden 声明无效 scrollbar-gutter')
  const notifTsx = read('src/features/notifications/NotificationsCenter.tsx')
  assert.equal(
    (notifTsx.match(/overflow-x-hidden overflow-y-auto \[scrollbar-gutter:stable\]/g) ?? []).length,
    3,
    'NotificationsCenter 3 个滚动容器必须齐备 overflow-x-hidden 与 [scrollbar-gutter:stable]'
  )
  const expensesTsx = read('src/features/expenses/ExpensesPanel.tsx')
  assert.ok(expensesTsx.includes('expenses-scroll-area flex flex-1 min-h-0 flex-col gap-2 overflow-x-hidden overflow-y-auto'))
  const chartView = read('src/features/routing/TrafficChartView.tsx')
  assert.ok(chartView.includes('overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable]'))
  assert.ok(chartView.includes('w-[42px] text-right text-ink-3'))
  assert.ok(chartView.includes('min-w-[74px] text-right text-success tabular-nums'))
  const packConsole = read('src/features/pack/PackConsole.tsx')
  assert.ok(packConsole.includes('overflow-x-hidden overflow-y-auto scroll-y [scrollbar-gutter:stable]'))
  assert.ok(packConsole.includes('pack-run-time tnum min-w-[92px] text-right whitespace-nowrap'))
  const settingsWin = read('src/features/settings/SettingsWindow.tsx')
  assert.equal(
    (settingsWin.match(/\[scrollbar-gutter:stable\]/g) ?? []).length,
    2,
    'SettingsWindow 侧栏与主滚动区必须齐备 [scrollbar-gutter:stable]'
  )
  const stickyView = read('src/features/sticky/StickyNotesView.tsx')
  assert.equal((stickyView.match(/\[scrollbar-gutter:stable\]/g) ?? []).length, 2)
  const transPanel = read('src/features/translation/TranslationPanel.tsx')
  assert.equal((transPanel.match(/\[scrollbar-gutter:stable\]/g) ?? []).length, 2, '翻译页译文、快问对话两个原生滚动区必须齐备 [scrollbar-gutter:stable]；历史列表与剪贴板一致改用悬浮细滚动条（不占行宽）')
  assert.ok(
    transPanel.includes('result-body flex flex-col flex-1 min-h-0 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]') &&
      transPanel.includes('ask-thread scroll-y flex-1 flex flex-col min-h-0 gap-3 overflow-y-auto overflow-x-hidden [scrollbar-gutter:stable]'),
    '翻译页译文区与快问对话区必须各自带 [scrollbar-gutter:stable]'
  )
  assert.ok(!/history-content[^"]*overflow-y-auto/.test(transPanel), '翻译历史视图外层不得再嵌套滚动容器（只由 .history-list 滚动）')
  assert.ok(
    transPanel.includes('history-list quiet-list dhl-overlay-scroll-hide') && transPanel.includes('<OverlayScrollbarRail scrollRef={historyListRef}'),
    '翻译历史列表必须为隐藏原生条 + OverlayScrollbarRail 悬浮细滚动条的滚动列表'
  )
  const cascadePicker = read('src/features/routing/OutletCascadePicker.tsx')
  assert.equal((cascadePicker.match(/overflow-x-hidden overflow-y-auto scroll-y \[scrollbar-gutter:stable\]/g) ?? []).length, 2)

  // 分流抬头、副窗百分比与 AudioMixer 百分比定宽守卫
  const routingHeader = read('src/features/routing/RoutingHeaderAndModals.tsx')
  // 页头只剩延迟一个跳动读数；实时网速与峰值移到流量视图（上方已守卫其定宽）
  assert.ok(routingHeader.includes('min-w-[40px] flex-none text-right tabular-nums'))
  const pinWin = read('src/windows/PinImageWindow.tsx')
  assert.ok(pinWin.includes('min-w-[42px] px-1 text-center'))
  const stickyWin = read('src/windows/StickyNoteWindow.tsx')
  assert.ok(stickyWin.includes('min-w-[42px] px-1.5 text-center tabular-nums'))
  const audioMixer = read('src/features/audio/AudioMixer.tsx')
  // 主音量与分应用两处百分比：定宽 + 等宽数字（字体随全站 Segoe UI，不再单独用等宽字体）
  assert.equal((audioMixer.match(/audio-num (?:mr-1 )?w-9 flex-none text-right text-ctrl font-medium tabular-nums/g) ?? []).length, 2)

  // 壳体偶数宽度对齐、低过冲、顶栏整数格宽与 livingMotion 零 setShiftX / 零 CSS 变量守卫
  const geom = read('src/features/island/composables/useIslandGeometry.ts')
  assert.ok(geom.includes('Math.round(rawW / 2) * 2'))
  assert.ok(geom.includes('createAppleSpring(options.topShellWidth, 0.34, 0.04)'))
  assert.ok(geom.includes('retuneAppleSpring(rt.shellSpringW, directJump ? 0.3 : 0.34, 0.04)'))
  assert.ok(geom.includes('retuneAppleSpring(rt.shellSpringW, 0.28, 0.03)'))

  const toolbar = read('src/features/island/components/IslandToolbar.tsx')
  assert.ok(toolbar.includes('justify-between') && toolbar.includes('d-item more-slot') && !toolbar.includes('d-item more-slot ml-auto'))
  assert.ok(!toolbar.includes('GlassLens'))

  const living = read('src/features/island/composables/useIslandLivingMotion.ts')
  assert.ok(!living.includes('setShiftX') && !living.includes('shiftX') && !living.includes('--living-shift-x'))
  assert.ok(!living.includes('hasMainMotion,'))
  assert.ok(living.includes('el.style.transform = `translate3d(${sx.toFixed(2)}px, 0, 0)`'))
})

test('PagedStrip 翻页方向状态机：正反翻页递增 turnSeq，原地/边界/搜索重置/缩容绝不误触发', async () => {
  const pagedSrc = read('src/components/PagedStrip.tsx')
  const fnMatch = pagedSrc.match(
    /export function computePagedNavTransition\([\s\S]*?\n\}/
  )
  assert.ok(fnMatch, 'PagedStrip.tsx 必须导出纯函数 computePagedNavTransition')
  const { outputText } = ts.transpileModule(
    `export type DirectionalNavDir = 1 | -1\nexport interface PagedNavState { rawPage: number; turnSeq: number; turnDir: DirectionalNavDir }\n${fnMatch[0]}`,
    {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022
      }
    }
  )
  const { computePagedNavTransition } = await import(
    `data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`
  )
  const start = { rawPage: 0, turnSeq: 0, turnDir: 1 }

  const p1 = computePagedNavTransition(start, 1, 4)
  assert.deepEqual(p1, { rawPage: 1, turnSeq: 1, turnDir: 1 })

  const p3 = computePagedNavTransition(p1, 3, 4)
  assert.deepEqual(p3, { rawPage: 3, turnSeq: 2, turnDir: 1 })

  // 边界原地点击不递增 turnSeq
  const sameTop = computePagedNavTransition(p3, 99, 4)
  assert.equal(sameTop.rawPage, 3)
  assert.equal(sameTop.turnSeq, 2)

  // 向左翻页 direction = -1
  const back = computePagedNavTransition(p3, 2, 4)
  assert.deepEqual(back, { rawPage: 2, turnSeq: 3, turnDir: -1 })

  // 左侧边界夹紧到 0 不递增
  const atZero = computePagedNavTransition({ rawPage: 0, turnSeq: 3, turnDir: -1 }, -5, 4)
  assert.equal(atZero.rawPage, 0)
  assert.equal(atZero.turnSeq, 3)

  // 列表缩容超出总页数时夹紧，不递增 turnSeq
  const shrunk = computePagedNavTransition({ rawPage: 3, turnSeq: 5, turnDir: 1 }, 1, 2)
  assert.equal(shrunk.rawPage, 1)
  assert.equal(shrunk.turnSeq, 5)

  // resetKey 重置与缩容 effect 仅改 rawPage 不递增 turnSeq
  assert.ok(pagedSrc.includes('prev.rawPage === 0 ? prev : { ...prev, rawPage: 0 }'))
  assert.ok(pagedSrc.includes('prev.rawPage === page ? prev : { ...prev, rawPage: page }'))
})

test('OverflowChipBar 无框选中态统一与全仓九大页逐行错峰查缺补漏守卫', () => {
  const chipStyleFiles = [
    ['src/features/island/styles/island-controls.css', /overflow-chip-bar button\.selected\s*\{[^}]*background:\s*transparent;/s],
    ['src/styles/lumina-theme.css', /overflow-chip-bar button\.selected\s*\{[^}]*background:\s*transparent;/s],
    ['src/styles/theme-custom.css', /overflow-chip-bar button\.selected\s*\{[^}]*background:\s*transparent\s*!important;/s]
  ]
  for (const [rel, pattern] of chipStyleFiles) {
    assert.match(read(rel), pattern, `${rel} 的 OverflowChipBar 选中态必须为无框透明底`)
  }

  // 剪贴板：历史分组/收藏 + 短语分组/置顶错峰（滚动列表无翻页信号），且不含搜索词 query / snippetQuery
  const clipSrc = read('src/features/clipboard/ClipboardPopover.tsx')
  assert.ok(
    clipSrc.includes('clipStageRef') &&
      clipSrc.includes('snippetStageRef') &&
      clipSrc.includes('prevClipFavRef') &&
      clipSrc.includes('prevSnippetPinRef')
  )
  assert.match(
    clipSrc,
    /useDirectionalStagger\(clipStageRef,\s*\{\s*activeKey:\s*clipScopeSignal\.activeKey,\s*dir:\s*clipScopeSignal\.dir/,
    '历史列表错峰入场必须绑定 clipScopeSignal（分组 / 收藏筛选）'
  )
  assert.match(
    clipSrc,
    /useDirectionalStagger\(snippetStageRef,\s*\{\s*activeKey:\s*snippetScopeSignal\.activeKey,\s*dir:\s*snippetScopeSignal\.dir/,
    '短语列表错峰入场必须绑定 snippetScopeSignal（分组 / 置顶筛选）'
  )
  assert.ok(
    !/(clipPager|snippetPager)\.pageTurnSeq/.test(clipSrc),
    '剪贴板改为滚动列表后不得再接翻页信号 pageTurnSeq'
  )
  assert.ok(!/useDirectionalStagger\([^)]*(query|snippetQuery)/s.test(clipSrc))

  // 应用页与桌面文件与文件中转
  const appSrc = read('src/features/island/components/IslandAppLauncher.tsx')
  assert.ok(appSrc.includes('appStageRef') && appSrc.includes('appPager.pageTurnSeq') && appSrc.includes('categoryDir'))
  const dfSrc = read('src/features/island/components/DesktopFilesTab.tsx')
  assert.ok(
    dfSrc.includes('useDirectionalStagger') &&
      dfSrc.includes('useDirectionalTabDir') &&
      dfSrc.includes('OverlayScrollbarRail') &&
      dfSrc.includes('overflow-y-auto')
  )
  const shelfSrc = read('src/features/files/FileShelf.tsx')
  assert.ok(
    shelfSrc.includes('stackGridRef') &&
      shelfSrc.includes('useDirectionalStagger(bodyRef') &&
      shelfSrc.includes('data-fx-row="grid-cell"')
  )

  // 分流级联节点面板：左侧切订阅右侧逐行错峰
  const cascadeSrc = read('src/features/routing/OutletCascadePicker.tsx')
  assert.ok(
    cascadeSrc.includes('<DirectionalPane') &&
      cascadeSrc.includes('activeKey={selectedProfile.profileId}') &&
      cascadeSrc.includes('profileDir') &&
      cascadeSrc.includes('data-fx-row="item"')
  )

  // 消费页：周期翻页 + 环图/柱图筛选 + 日抬头 data-fx-row
  const expSrc = read('src/features/expenses/ExpensesPanel.tsx')
  assert.ok(
    expSrc.includes('periodTurn') &&
      expSrc.includes('filterTurn') &&
      expSrc.includes('listStageRef') &&
      expSrc.includes('<div data-fx-row="item" className="flex h-[22px] items-center justify-between')
  )

  const transSrc = read('src/features/translation/TranslationPanel.tsx')
  // 翻译页：历史详情（预览侧板视图键）与历史错峰（滚动列表无翻页，改由筛选切换 / 进入历史触发）
  assert.ok(transSrc.includes("'history-detail'") && transSrc.includes('useListDirectionalSignal(historyFilter, historyFilterDir)'))
  assert.ok(!transSrc.includes('<PagedStrip') && !transSrc.includes('usePagedItems'), '翻译历史改为滚动列表后不得残留页码条与分页 Hook')
  assert.ok(transSrc.includes("event.key === 'PageDown' || event.key === 'PageUp'"), '翻译历史滚动列表必须支持 PageUp/PageDown 按一屏移动选中')

  // 便签页：切换类别触发错峰
  const stickySrc = read('src/features/sticky/StickyNotesView.tsx')
  assert.ok(stickySrc.includes('categoryTurn') && stickySrc.includes('useListDirectionalSignal'))

  // 控制台：脚本列表进场错峰 + 空态标注 + 端口范围切换错峰（两个列表都已改为滚动，无翻页信号）
  const packSrc = read('src/features/pack/PackConsole.tsx')
  assert.ok(
    /useDirectionalStagger\(scriptListRef,\s*\{\s*activeKey:\s*'scripts'/.test(packSrc) &&
      (() => {
        // 空态改为 QuietEmptyState：文案「暂无脚本」不变，且仍是错峰行（data-fx-row="item"）
        const at = packSrc.indexOf('title="暂无脚本"')
        if (at < 0) return false
        const head = packSrc.lastIndexOf('<QuietEmptyState', at)
        const tail = packSrc.indexOf('/>', packSrc.indexOf('dataAttrs=', at))
        return head >= 0 && at - head < 200 && tail > at && packSrc.slice(at, tail).includes("'data-fx-row': 'item'")
      })()
  )
  const portSrc = read('src/features/pack/PortSentinel.tsx')
  assert.match(portSrc, /useDirectionalStagger\(portBodyRef,\s*\{\s*activeKey:\s*scopeKey,\s*dir:\s*scopeDir/)

  // 音频页：单应用混音滚动列表（固定键，应用数量变化不得重播整列滑入）+ 3 抽屉 DirectionalPane 列表进场
  const audioSrc = read('src/features/audio/AudioMixer.tsx')
  assert.ok(
    /useDirectionalStagger\(soundListRef,\s*\{[^}]*activeKey:\s*'sessions'/.test(audioSrc) &&
      audioSrc.includes('activeKey="visibility-list"') &&
      audioSrc.includes('activeKey={connStageKey}') &&
      audioSrc.includes('data-fx-row="item"')
  )
  assert.ok(!audioSrc.includes('opacity: 0, y: 8'), 'AudioMixer 抽屉进场应改为纯透明度过渡配合横向错峰')
})

test('ClipboardPopover 内嵌态使用 region 语义，全 9 大展开页均不被 EXCLUDED_CONTAINER_SELECTOR 拦杀', () => {
  const clipSrc = read('src/features/clipboard/ClipboardPopover.tsx')
  assert.ok(
    clipSrc.includes("role={embedded ? 'region' : 'dialog'}"),
    'ClipboardPopover 内嵌态不得硬编码 role="dialog"，否则会被错峰动效排除选择器整页拦截'
  )
  const entrySrc = read('src/features/island/IslandEntry.tsx')
  assert.ok(
    entrySrc.includes('<ResolvedClipboardPopover embedded'),
    'IslandEntry 必须向 ResolvedClipboardPopover 传入 embedded'
  )
  const sectionRoots = [
    'src/features/island/components/IslandAppLauncher.tsx',
    'src/features/notifications/NotificationsCenter.tsx',
    'src/features/translation/TranslationPanel.tsx',
    'src/features/audio/AudioMixer.tsx',
    'src/features/pack/PackConsole.tsx',
    'src/features/routing/FlClashRoutingPanel.tsx',
    'src/features/sticky/StickyNotesView.tsx',
    'src/features/expenses/ExpensesPanel.tsx'
  ]
  for (const rel of sectionRoots) {
    const src = read(rel)
    assert.ok(!/^\s*role=["']dialog["']/m.test(src), `${rel} 一级根容器不得声明 role="dialog"`)
  }
  const staggerHostFiles = [
    'src/features/island/components/IslandAppLauncher.tsx',
    'src/features/notifications/NotificationsCenter.tsx',
    'src/features/clipboard/ClipboardPopover.tsx',
    'src/features/translation/TranslationPanel.tsx',
    'src/features/audio/AudioMixer.tsx',
    'src/features/pack/PackConsole.tsx',
    'src/features/routing/TrafficChartView.tsx',
    'src/features/sticky/StickyNotesView.tsx',
    'src/features/expenses/ExpensesPanel.tsx'
  ]
  for (const rel of staggerHostFiles) {
    assert.ok(read(rel).includes('data-fx-row='), `${rel} 必须具备真实 data-fx-row 错峰目标`)
  }
  // 分流三个列表改用 QuietRow：错峰目标经 dataAttrs 透传到每一行根节点
  for (const rel of ['src/features/routing/QuickRoutingTab.tsx', 'src/features/routing/RulesManagementTab.tsx', 'src/features/routing/ProxyPoolsTab.tsx']) {
    const src = read(rel)
    assert.ok(src.includes('<QuietRow') && /dataAttrs=\{\{[^}]*'data-fx-row': 'item'/.test(src), `${rel} 的 QuietRow 行必须经 dataAttrs 带上 data-fx-row="item" 错峰目标`)
  }
})
