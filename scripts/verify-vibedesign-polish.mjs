#!/usr/bin/env node
/**
 * Vibe Design Tips 精选 8 项质感打磨回归单测（零外部依赖）：
 * 1. 悬浮细滚动条 + 窄容器 40% 限长 / 32px 底限 + 分组日期气泡
 * 2. 504px 智能文本省略 + 按需热启动 Tooltip（350ms / 0ms / 400ms）+ 行尾渐隐遮罩
 * 3. 分流级联安全三角区（左右双方向）+ 浮层原点/滚动即收 + 柱状图 24px 回差
 * 4. 翻译「快问」流式缓冲 + 未闭合 Markdown 预处理 + 不抢滚动与回到底部按钮
 * 5. 现代中英混排 4 细节 + superellipse 连续曲率圆角渐进增强
 * 6. 5 条语义缓动 Token + 300ms 防闪法则 + 单条删除弹性补位
 * 7. RbCounter 纯值复制保护与占位淡切 + 状态按钮宽度锁定
 * 8. RbAgentCurveLoader 单色闭合数学曲线与弧长重采样 + 完成停帧
 * 9. 全局红线防回潮（无 TODO/FIXME、无 transition:all、无 line-break:anywhere、无顶栏 ::after）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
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

async function importTs(rel, stubMap = {}, cutBeforeMarker = null) {
  let raw = read(rel)
  if (cutBeforeMarker) {
    const idx = raw.indexOf(cutBeforeMarker)
    assert.ok(idx > 0, `${rel} 未找到纯函数截断标记：${cutBeforeMarker}`)
    raw = raw.slice(0, idx)
  }
  let jsCode = stripTypeScriptTypes(raw, { mode: 'transform' })
  for (const [spec, code] of Object.entries(stubMap)) {
    const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`
    const re = new RegExp(`['"]${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"]`, 'g')
    jsCode = jsCode.replace(re, JSON.stringify(dataUrl))
  }
  const modUrl = `data:text/javascript;base64,${Buffer.from(jsCode, 'utf8').toString('base64')}`
  return await import(modUrl)
}

const REACT_STUB = `
export function useEffect() {}
export function useLayoutEffect() {}
export function useRef(v) { return { current: v } }
export function useState(v) { return [typeof v === 'function' ? v() : v, () => {}] }
export function useCallback(fn) { return fn }
export function useMemo(fn) { return fn() }
export function createElement() { return null }
export const Fragment = Symbol('Fragment')
export default {}
`

const REDUCED_MOTION_STUB = `
export const isRbReducedMotionNow = () => false
export const useRbReducedMotion = () => false
`

test('1. 悬浮细滚动条限长算法、日期分组气泡与高对比度回退', async () => {
  const { computeOverlayThumbMetrics } = await importTs(
    'src/components/OverlayScrollbar.tsx',
    { react: REACT_STUB },
    'export interface OverlayScrollbarRailProps'
  )
  // 不可滚动时隐藏
  assert.equal(computeOverlayThumbMetrics(200, 200, 0, 196, { maxThumbRatio: 0.4, minThumbPx: 32 }).visible, false)
  // 窄容器仅多出一小截：最长不超过轨道 40%
  const slightlyOverflow = computeOverlayThumbMetrics(240, 220, 0, 200, { maxThumbRatio: 0.4, minThumbPx: 32 })
  assert.equal(slightlyOverflow.visible, true)
  assert.equal(slightlyOverflow.thumbHeight, 80)
  // 超长内容：最短不低于 32px
  const hugeList = computeOverlayThumbMetrics(10000, 200, 5000, 200, { maxThumbRatio: 0.4, minThumbPx: 32 })
  assert.equal(hugeList.thumbHeight, 32)
  assert.ok(hugeList.thumbTop > 0 && hugeList.thumbTop < 168)

  const { formatScrollDateGroup } = await importTs(
    'src/components/ScrollGroupBubble.tsx',
    { react: REACT_STUB },
    'export interface ScrollGroupBubbleProps'
  )
  const now = new Date(2026, 11, 27, 15, 0, 0).getTime()
  assert.equal(formatScrollDateGroup(new Date(2026, 11, 27, 9, 0, 0).getTime(), now), '今天')
  assert.equal(formatScrollDateGroup(new Date(2026, 11, 26, 22, 0, 0).getTime(), now), '昨天')
  assert.equal(formatScrollDateGroup(new Date(2026, 11, 20, 12, 0, 0).getTime(), now), '12月20日')
  assert.equal(formatScrollDateGroup(new Date(2025, 11, 20, 12, 0, 0).getTime(), now), '2025年12月')

  const baseCss = read('src/styles/base.css')
  assert.ok(baseCss.includes('@media (forced-colors: active)'), '必须支持 Windows 高对比度模式恢复原生滚动条')
  assert.ok(baseCss.includes('dhl-overlay-scroll-hide'), '必须提供原生滚动条隐藏类')
  assert.ok(read('src/features/expenses/ExpensesPanel.tsx').includes('ScrollGroupBubble'))
  assert.ok(read('src/features/notifications/NotificationsCenter.tsx').includes('ScrollGroupBubble'))
  assert.ok(read('src/features/clipboard/ClipboardPopover.tsx').includes('ScrollGroupBubble'))
})

test('2. 智能省略、按需热启动 Tooltip 与下拉行尾渐隐遮罩', async () => {
  const {
    middleEllipsis,
    smartTruncateFilename,
    smartTruncatePath,
    smartTruncateNodeName,
    isFilePathLike
  } = await importTs('src/lib/smartTruncate.ts')

  assert.equal(middleEllipsis('short', 12), 'short')
  const fileA = smartTruncateFilename('quarterly_financial_report_final_v2.pdf', 22)
  const fileB = smartTruncateFilename('quarterly_financial_report_final_v3.pdf', 22)
  assert.ok(fileA.includes('…') && fileA.endsWith('v2.pdf'), `应保留版本号与扩展名：${fileA}`)
  assert.ok(fileB.endsWith('v3.pdf'), `应保留版本号与扩展名：${fileB}`)
  assert.notEqual(fileA, fileB, '同类前缀文件省略后仍必须可区分')

  assert.equal(isFilePathLike('D:\\codex\\DesktopHub-Lite\\src\\index.ts'), true)
  assert.equal(isFilePathLike('普通剪贴板文本'), false)
  const p = smartTruncatePath('D:\\codex\\very\\deep\\folder\\structure\\DesktopHub-Lite\\release-notes.md', 36)
  assert.ok(p.startsWith('D:\\…\\') && p.endsWith('release-notes.md'), `路径应保留盘符与末尾文件：${p}`)

  const peers = [
    '香港特别行政区-专线高速-BGP-01',
    '香港特别行政区-专线高速-BGP-02'
  ]
  const n1 = smartTruncateNodeName(peers[0], peers, 14)
  const n2 = smartTruncateNodeName(peers[1], peers, 14)
  assert.notEqual(n1, n2, '相似长节点名必须保留尾部差异')

  const { createTooltipWarmupController } = await importTs(
    'src/components/OverflowTooltip.tsx',
    { react: REACT_STUB, 'react-dom': 'export const createPortal = () => null;' },
    'function resolveTooltipBounds'
  )
  const ctrl = createTooltipWarmupController({ openDelayMs: 350, cooldownMs: 400 })
  assert.equal(ctrl.getDelayMs('g1', 1000), 350, '首次悬停需等待 350ms')
  ctrl.markOpened('g1', 1350)
  assert.equal(ctrl.getDelayMs('g1', 1400), 0, '同组热态切换必须 0ms 瞬切')
  ctrl.markClosed('g1', 1500)
  assert.equal(ctrl.getDelayMs('g1', 1800), 0, '400ms 冷却窗内应继续 0ms 热切')
  assert.equal(ctrl.getDelayMs('g1', 2000), 350, '超过 400ms 冷却后恢复 350ms')

  const tipSrc = read('src/components/OverflowTooltip.tsx')
  assert.ok(tipSrc.includes('scrollWidth > el.clientWidth'), 'OverflowTooltip 必须仅在真实溢出时启用')
  assert.ok(tipSrc.includes('createPortal'), 'OverflowTooltip 必须走 Portal 防 HRGN 裁切')
  const selectSrc = read('src/components/ThemedSelect.tsx')
  assert.ok(selectSrc.includes('dhl-fade-ellipsis'), 'ThemedSelect 必须使用行尾柔和渐隐遮罩')
})

test('3. 级联安全三角区（双方向）、浮层收口与柱状图 24px 回差', async () => {
  const { isCursorMovingTowardSubmenu, CASCADE_SWITCH_DELAY_MS, CASCADE_STALE_TIMEOUT_MS } =
    await importTs('src/features/routing/cascadeSafeTriangle.ts')
  assert.equal(CASCADE_SWITCH_DELAY_MS, 220)
  assert.equal(CASCADE_STALE_TIMEOUT_MS, 1200)

  const rightSub = { left: 200, right: 420, top: 80, bottom: 320 }
  assert.equal(isCursorMovingTowardSubmenu({ x: 80, y: 120 }, { x: 140, y: 170 }, rightSub, 'right'), true)
  assert.equal(isCursorMovingTowardSubmenu({ x: 80, y: 120 }, { x: 80, y: 180 }, rightSub, 'right'), false)
  assert.equal(isCursorMovingTowardSubmenu({ x: 80, y: 120 }, { x: 240, y: 180 }, rightSub, 'right'), false)

  const leftSub = { left: 20, right: 200, top: 80, bottom: 320 }
  assert.equal(isCursorMovingTowardSubmenu({ x: 300, y: 120 }, { x: 250, y: 170 }, leftSub, 'left'), true)
  assert.equal(isCursorMovingTowardSubmenu({ x: 300, y: 120 }, { x: 320, y: 170 }, leftSub, 'left'), false)

  const cascadeSrc = read('src/features/routing/OutletCascadePicker.tsx')
  assert.ok(cascadeSrc.includes('isCursorMovingTowardSubmenu') && cascadeSrc.includes('hoveredProfileId'))

  for (const rel of ['src/components/IslandPopover.tsx', 'src/components/ThemedSelect.tsx']) {
    const src = read(rel)
    assert.ok(src.includes('wheel') && src.includes('scroll'), `${rel} 必须在外部滚动/滚轮时收起`)
    assert.ok(src.includes('relOriginX'), `${rel} 必须按触发器中心动态锚定 transform-origin`)
  }

  const { resolveRibbonFlipSide } = await importTs(
    'src/components/rb/RbDailyBarRibbon.tsx',
    { react: REACT_STUB, './reducedMotion': REDUCED_MOTION_STUB },
    'interface ReadoutRollState'
  )
  // 容器宽 200，浮标宽 60，间距 8，临界点 132
  assert.equal(resolveRibbonFlipSide(130, 200, 60, 'right', 24, 8), 'right')
  assert.equal(resolveRibbonFlipSide(134, 200, 60, 'right', 24, 8), 'left')
  assert.equal(resolveRibbonFlipSide(120, 200, 60, 'left', 24, 8), 'left', '未退回 24px 回差内不得翻回右侧')
  assert.equal(resolveRibbonFlipSide(108, 200, 60, 'left', 24, 8), 'right', '退回 >= 24px 后允许翻回右侧')
})

test('4. 翻译快问流式缓冲、未闭合 Markdown 预处理与不抢滚动', async () => {
  const { preprocessStreamingMarkdown } = await importTs('src/features/translation/streamingMarkdown.ts')
  assert.equal(preprocessStreamingMarkdown('这是**加粗文字'), '这是**加粗文字**')
  assert.equal(preprocessStreamingMarkdown('代码 `const a = 1'), '代码 `const a = 1`')
  assert.equal(preprocessStreamingMarkdown('```ts\nconst x = 1'), '```ts\nconst x = 1\n```')
  assert.equal(preprocessStreamingMarkdown('详见 [官方文档](https://exa'), '详见 官方文档')
  assert.equal(preprocessStreamingMarkdown('孤立**'), '孤立')

  const { advanceStreamCursor } = await importTs('src/features/translation/useBufferedStream.ts', {
    react: REACT_STUB
  })
  const chars = Array.from('你好，世界。')
  assert.equal(advanceStreamCursor(chars, 0, 2), 3, '后置逗号应随前字一起吐出')

  const transSrc = read('src/features/translation/TranslationPanel.tsx')
  assert.ok(transSrc.includes('useBufferedStream') && transSrc.includes('preprocessStreamingMarkdown'))
  assert.ok(transSrc.includes('dhl-jump-bottom-btn') && transSrc.includes('回到底部'))
  assert.ok(transSrc.includes('isPinnedToBottomRef'), '必须具备不抢滚动跟底判断')
})

test('5. 现代中英混排 4 细节与 superellipse 超椭圆圆角渐进增强', () => {
  const baseCss = stripComments(read('src/styles/base.css'), '.css')
  assert.ok(baseCss.includes('text-autospace: normal'))
  assert.ok(baseCss.includes('text-spacing-trim: trim-start'))
  assert.ok(baseCss.includes('text-wrap: balance'))
  assert.ok(baseCss.includes('text-wrap: pretty'))
  assert.ok(baseCss.includes('superellipse(1.25)'))
  assert.ok(baseCss.includes('.island.shape-floating.expanded'))
  assert.equal(baseCss.includes('.island.shape-notch {') && baseCss.includes('corner-shape'), false, '严禁给刘海形态加超椭圆')
})

test('6. 5 条语义缓动 Token、300ms 防闪法则与单条删除弹性补位', async () => {
  const tokensCss = read('src/styles/tokens.css')
  for (const tok of ['--ease-enter:', '--ease-exit:', '--ease-move:', '--ease-confirm:', '--ease-spring:']) {
    assert.ok(tokensCss.includes(tok), `tokens.css 缺少语义曲线：${tok}`)
  }

  const { computeDelayedLoadingHideDelay } = await importTs('src/lib/useDelayedLoading.ts', {
    react: REACT_STUB
  })
  assert.equal(computeDelayedLoadingHideDelay(1000, 1120, 500), 380)
  assert.equal(computeDelayedLoadingHideDelay(1000, 1600, 500), 0)
  assert.equal(computeDelayedLoadingHideDelay(0, 1600, 500), 0)

  for (const rel of [
    'src/features/clipboard/ClipboardPopover.tsx',
    'src/features/sticky/StickyNotesView.tsx',
    'src/features/expenses/ExpensesPanel.tsx',
    'src/features/notifications/NotificationsCenter.tsx'
  ]) {
    assert.ok(read(rel).includes('useElasticDelete'), `${rel} 应接入单条删除弹性补位`)
  }
})

test('7. RbCounter 纯值复制保护与占位淡切 + 状态按钮宽度锁定', () => {
  const counterSrc = read('src/components/rb/RbCounter.tsx')
  assert.ok(counterSrc.includes('rb-counter__copy') && counterSrc.includes('aria-hidden="true"'))
  assert.ok(counterSrc.includes('placeholder') && counterSrc.includes('is-morphing'))
  const rbCss = read('src/styles/rb-primitives.css')
  assert.ok(rbCss.includes('user-select: none') && rbCss.includes('user-select: text'))
  assert.ok(read('src/components/UiButton.tsx').includes('lockWidthOnLoading'))
  assert.ok(read('src/features/routing/RoutingHeaderAndModals.tsx').includes('placeholder="--"'))
})

test('8. RbAgentCurveLoader 单色数学曲线、弧长重采样与通知中心接入', async () => {
  const {
    sampleLemniscatePoints,
    sampleSuperellipsePoints,
    sampleCirclePoints,
    resampleByArcLength
  } = await importTs(
    'src/components/rb/RbAgentCurveLoader.tsx',
    { react: REACT_STUB, './reducedMotion': REDUCED_MOTION_STUB },
    'export interface RbAgentCurveLoaderProps'
  )

  const lem = sampleLemniscatePoints(48)
  const sup = sampleSuperellipsePoints(48)
  const cir = sampleCirclePoints(48)
  assert.equal(lem.length, 48)
  assert.equal(sup.length, 48)
  assert.equal(cir.length, 48)
  const resampled = resampleByArcLength(lem, 64)
  assert.equal(resampled.length, 64)
  assert.ok(resampled.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))

  const loaderSrc = read('src/components/rb/RbAgentCurveLoader.tsx')
  assert.ok(loaderSrc.includes('color-mix(in srgb, var(--rb-acl-ink)'), '必须使用不透明混色避免圆帽叠加黑点')
  assert.ok(loaderSrc.includes('visibilitychange') && loaderSrc.includes('cancelAnimationFrame'))
  assert.ok(read('src/features/notifications/NotificationsCenter.tsx').includes('RbAgentCurveLoader'))
  assert.ok(read('src/features/island/IslandEntry.tsx').includes('orcaStatus={capsule.orcaStatus}'))
})

test('9. 全仓红线防回潮（无 line-break:anywhere、无 TODO/FIXME、无 transition:all）', () => {
  const scanDirs = ['src/components', 'src/lib', 'src/features', 'src/styles']
  const badHits = []

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx|css)$/.test(entry.name)) {
        const rel = path.relative(root, full).replace(/\\/g, '/')
        const clean = stripComments(fs.readFileSync(full, 'utf8'), path.extname(full))
        if (/line-break\s*:\s*anywhere/i.test(clean)) badHits.push(`${rel}: line-break: anywhere`)
        if (/\b(?:TODO|FIXME)\b/.test(clean) && !full.endsWith('.css')) badHits.push(`${rel}: TODO/FIXME`)
        if (/transition\s*:\s*all\b|\btransition-all\b/.test(clean)) badHits.push(`${rel}: transition: all`)
      }
    }
  }
  for (const d of scanDirs) walk(path.join(root, d))
  assert.deepEqual(badHits, [], `发现违反工程红线的代码：\n${badHits.join('\n')}`)
})
