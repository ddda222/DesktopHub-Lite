import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const ts = require('typescript')

// Round 13 Layer 2：对 modeNavBudget.ts 的确定性宽度预算公式做纯算术级验证（formula-level，非 live-DOM 测量——
// 本仓库 devDependencies 不含 Playwright/Puppeteer/Vitest/jsdom，无法做真实浏览器几何测量）。
// 本脚本额外复刻了 IslandEntry.vue 中 is-compact-nav / is-tight-pack 两档降级态下 .mode-nav 按钮与
// .tools 内各元素的真实最终 CSS 尺寸（26px/22px 按钮、23px 信号徽标、26px 窗口控制钮等），
// 而不是直接复用 computeToolsWidth 内部用于"预降级决策"的保守估算——那套估算刻意偏保守以保证
// 决策不会少触发降级，但并不代表降级生效后的真实最终占用宽度，直接拿它当"是否溢出"的裁判会误报。
const source = fs.readFileSync(new URL('../src/features/island/modeNavBudget.ts', import.meta.url), 'utf8')
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const ctx = { exports: {} }
vm.runInNewContext(transpiled, ctx)
const { computeModeNavBudget, computeNavExpandedNeed, MODE_NAV_BUDGET_CONSTANTS } = ctx.exports

let failed = 0
const risks = []
function test(name, run) {
  try { run(); console.log('通过：' + name) } catch (e) { failed++; console.error('失败：' + name + ' — ' + e.message) }
}

const VARIANTS = ['standard', 'telemetry', 'mecha', 'pixel', 'blueprint', 'neon']
const ZOOM_WIDTHS = [0.75, 0.85, 1, 1.15, 1.25].map(z => Math.round(528 * z))

// Testing/Verification 要求 #2 指定的四种代表态（严格对齐规划书：4 字最长标签「文件中转」、翻译页 0 信号、1 打包信号、3+ 多信号）。
const REQUIRED_STATES = [
  { label: '0 信号·文件中转页选中', toolbarSignalCount: 0, hasLongPackSignal: false, showTranslateWindowButton: false, selectedSectionLabel: '文件中转' },
  { label: '0 信号·翻译页选中', toolbarSignalCount: 0, hasLongPackSignal: false, showTranslateWindowButton: true, selectedSectionLabel: '翻译' },
  { label: '1 枚打包信号', toolbarSignalCount: 1, hasLongPackSignal: true, showTranslateWindowButton: false, selectedSectionLabel: '应用' },
  { label: '3+ 信号同框', toolbarSignalCount: 3, hasLongPackSignal: false, showTranslateWindowButton: false, selectedSectionLabel: '剪贴板' }
]

/**
 * 复刻 .tools 区域在"降级决策已生效后"的真实最终占用宽度（而非 modeNavBudget.ts 内部用于决策的保守估算）。
 * 对应实际 CSS（常量与 modeNavBudget.ts 的 MODE_NAV_BUDGET_CONSTANTS 100% 对齐）：
 *  - 非 tight-pack：round-action 30px（Layer1），signal-pill 紧凑态 25px，长打包胶囊 70px，分隔线保留；
 *  - tight-pack：round-action 22px、组内 gap 1px、.tools 组间 gap 2px，signal-pill/打包胶囊统一收为 20px（文字隐藏），分隔线全部隐藏。
 */
function computeActualToolsWidth(input, isTightPack) {
  const c = MODE_NAV_BUDGET_CONSTANTS
  const { toolbarSignalCount, hasLongPackSignal, showTranslateWindowButton } = input
  const DIVIDER = isTightPack ? 0 : 3
  const GROUP_GAP = isTightPack ? c.TIGHT_TOOLS_GROUP_GAP : 0
  const CONTROL = isTightPack ? c.TIGHT_CONTROL_SIZE : 30
  const CONTROL_GAP = isTightPack ? c.TIGHT_CONTROL_GAP : 4
  const SIGNAL = isTightPack ? c.TIGHT_SIGNAL_SIZE : 25
  const SIGNAL_GAP = isTightPack ? c.TIGHT_SIGNAL_GAP : 2
  const PACK_LONG = isTightPack ? c.TIGHT_SIGNAL_SIZE : 70
  let width = 0
  if (toolbarSignalCount > 0) {
    const packCount = hasLongPackSignal ? 1 : 0
    const otherSignals = Math.max(0, toolbarSignalCount - packCount)
    if (packCount > 0) width += PACK_LONG
    width += otherSignals * SIGNAL
    width += Math.max(0, toolbarSignalCount - 1) * SIGNAL_GAP
    width += DIVIDER + GROUP_GAP
  }
  const actionsCount = 1 + (showTranslateWindowButton ? 1 : 0)
  width += actionsCount * CONTROL + Math.max(0, actionsCount - 1) * CONTROL_GAP
  width += DIVIDER + GROUP_GAP
  width += 4 * CONTROL + 3 * CONTROL_GAP
  return width
}

/** 复刻 .mode-nav 在已生效降级态下的真实最终占用宽度。 */
function computeActualNavWidth(input, compactModeNavLabels, isTightPack) {
  const c = MODE_NAV_BUDGET_CONSTANTS
  const pixelExtra = input.variant === 'pixel' ? c.PIXEL_VARIANT_EXTRA : 0
  if (!compactModeNavLabels) {
    return computeNavExpandedNeed(input.selectedSectionLabel, input.variant)
  }
  const btn = isTightPack ? c.TIGHT_NAV_BTN : 26
  const gap = isTightPack ? c.TIGHT_NAV_GAP : c.NAV_BUTTON_GAP
  const padX2 = isTightPack ? c.TIGHT_NAV_PADDING_X2 : c.NAV_PADDING_X2
  return c.NAV_SECTION_COUNT * btn + (c.NAV_SECTION_COUNT - 1) * gap + padX2 + pixelExtra
}

for (const variant of VARIANTS) {
  for (const expandedWidth of ZOOM_WIDTHS) {
    for (const stateCase of REQUIRED_STATES) {
      const label = `variant=${variant} width=${expandedWidth} 状态=${stateCase.label}`
      test(`降级后不溢出：${label}`, () => {
        for (const isSplit of [false, true]) {
          const gutter = expandedWidth < 440 ? 14 : 18
          const input = { expandedWidth, isSplit, gutter, variant, ...stateCase }
          const result = computeModeNavBudget(input)
          const actualTools = computeActualToolsWidth(input, result.isTightPack)
          const actualNav = computeActualNavWidth(input, result.compactModeNavLabels, result.isTightPack)
          const remaining = result.toolbarBudget - actualTools
          const fits = remaining >= actualNav
          if (!fits) {
            risks.push(`${label} isSplit=${isSplit}：真实最终几何仍溢出（预算=${result.toolbarBudget}, 实际tools=${actualTools}, 实际nav=${actualNav}, 短缺=${actualNav - remaining}px）`)
          }
          assert.ok(fits, `${label} isSplit=${isSplit}：真实最终几何溢出（remaining=${remaining}, navNeed=${actualNav}）`)
        }
      })
    }
  }
}

test('长文案打包信号始终提前收敛信号组为紧凑角标钮', () => {
  const result = computeModeNavBudget({
    expandedWidth: 528, isSplit: false, gutter: 18, toolbarSignalCount: 1,
    hasLongPackSignal: true, showTranslateWindowButton: false, selectedSectionLabel: '应用', variant: 'standard'
  })
  assert.equal(result.compactToolbarSignals, true)
})

test('极窄 + 3 信号同框触发 is-tight-pack', () => {
  const result = computeModeNavBudget({
    expandedWidth: Math.round(528 * 0.75), isSplit: false, gutter: 14, toolbarSignalCount: 3,
    hasLongPackSignal: false, showTranslateWindowButton: false, selectedSectionLabel: '应用', variant: 'standard'
  })
  assert.equal(result.isTightPack, true)
})

test('宽裕态（125% 缩放、0 信号）不触发任何降级', () => {
  const result = computeModeNavBudget({
    expandedWidth: Math.round(528 * 1.25), isSplit: false, gutter: 18, toolbarSignalCount: 0,
    hasLongPackSignal: false, showTranslateWindowButton: false, selectedSectionLabel: '应用', variant: 'standard'
  })
  assert.equal(result.compactToolbarSignals, false)
  assert.equal(result.compactModeNavLabels, false)
  assert.equal(result.isTightPack, false)
})

test('pixel 变体展开所需宽度始终比其余变体多出 PIXEL_VARIANT_EXTRA', () => {
  const base = computeNavExpandedNeed('应用', 'standard')
  const pixel = computeNavExpandedNeed('应用', 'pixel')
  assert.equal(pixel - base, MODE_NAV_BUDGET_CONSTANTS.PIXEL_VARIANT_EXTRA)
})

if (risks.length) {
  console.error(`\n⚠ 发现 ${risks.length} 处真实几何仍溢出的组合（formula-level，详见上方失败项）：`)
  for (const r of risks.slice(0, 20)) console.error('  - ' + r)
}

if (failed > 0) {
  console.error(`\n宽度预算公式验证：${failed} 项失败`)
  process.exit(1)
} else {
  console.log('\n宽度预算公式验证：全部通过（注：formula-level 算术验证，复刻了已生效降级态的真实最终 CSS 尺寸；非 Playwright/jsdom 实测 DOM 几何）')
}
