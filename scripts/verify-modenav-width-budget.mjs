import fs from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const ts = require('typescript')

// 对 modeNavBudget.ts 的确定性宽度预算公式做全矩阵验证：
// 覆盖 3 种导航形态（dock / dual / rail）× 6 大外壳主题变体 × 75%~125% 缩放 × floating/split × 多信号压力，
// 严格断言 0px 溢出、0px 突变（7 项主导航 + 右侧信号/识字切换全零位移）。
const source = fs.readFileSync(new URL('../src/features/island/modeNavBudget.ts', import.meta.url), 'utf8')
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
}).outputText
const ctx = { exports: {} }
vm.runInNewContext(transpiled, ctx)
const {
  computeModeNavBudget,
  computeNavExpandedNeed,
  computeDockNavBoxWidth,
  computeToolsWidth,
  MODE_NAV_BUDGET_CONSTANTS
} = ctx.exports

let failed = 0
const risks = []
function test(name, run) {
  try { run(); console.log('通过：' + name) } catch (e) { failed++; console.error('失败：' + name + ' — ' + e.message) }
}

const LAYOUTS = ['dock', 'dual', 'rail', 'segment']
const VARIANTS = ['standard', 'telemetry', 'mecha', 'pixel', 'blueprint', 'neon']
const ZOOM_WIDTHS = [0.75, 0.85, 1, 1.15, 1.25].map(z => Math.round(528 * z))

const REQUIRED_STATES = [
  { label: '0 信号·文件中转页', toolbarSignalCount: 0, hasLongPackSignal: false, selectedSectionLabel: '文件中转' },
  { label: '0 信号·便签页', toolbarSignalCount: 0, hasLongPackSignal: false, selectedSectionLabel: '便签' },
  { label: '0 信号·右侧识字激活', toolbarSignalCount: 0, hasLongPackSignal: false, selectedSectionLabel: '' },
  { label: '1 枚打包信号', toolbarSignalCount: 1, hasLongPackSignal: true, selectedSectionLabel: '应用' },
  { label: '3 信号同框', toolbarSignalCount: 3, hasLongPackSignal: false, selectedSectionLabel: '剪贴板' },
  { label: '4 信号满载', toolbarSignalCount: 4, hasLongPackSignal: true, selectedSectionLabel: '控制台' }
]

/** 复刻各形态在降级生效后顶栏左侧导航/标题的真实最终最小占用宽度。 */
function computeActualLeftWidth(input, result) {
  const c = MODE_NAV_BUDGET_CONSTANTS
  const navLayout = input.navLayout
  if (navLayout === 'dual' || navLayout === 'rail' || navLayout === 'segment') {
    return c.DUAL_TOP_TITLE_MIN
  }
  const narrow = input.expandedWidth < 440
  if (result.isTightPack) {
    return computeDockNavBoxWidth(input.variant, false, true)
  }
  if (result.compactModeNavLabels) {
    return computeDockNavBoxWidth(input.variant, narrow, false)
  }
  return computeDockNavBoxWidth(input.variant, false, false) + c.DOCK_CURRENT_LABEL_SLOT
}

for (const navLayout of LAYOUTS) {
  for (const variant of VARIANTS) {
    for (const expandedWidth of ZOOM_WIDTHS) {
      for (const stateCase of REQUIRED_STATES) {
        const label = `layout=${navLayout} variant=${variant} width=${expandedWidth} 状态=${stateCase.label}`
        test(`降级后不溢出：${label}`, () => {
          for (const isSplit of [false, true]) {
            const gutter = expandedWidth < 440 ? 14 : 18
            const input = { expandedWidth, isSplit, gutter, variant, navLayout, ...stateCase }
            const result = computeModeNavBudget(input)
            const c = MODE_NAV_BUDGET_CONSTANTS
            const mainGap = result.isTightPack
              ? c.TIGHT_TOOLBAR_MAIN_GAP
              : (result.compactToolbarSignals ? c.DENSE_TOOLBAR_MAIN_GAP : c.TOOLBAR_MAIN_GAP)
            const actualTools = computeToolsWidth(input, result.isTightPack, result.compactToolbarSignals)
            const actualLeft = computeActualLeftWidth(input, result)
            const remaining = result.toolbarBudget - actualTools - mainGap
            const fits = remaining >= actualLeft
            if (!fits) {
              risks.push(`${label} isSplit=${isSplit}：真实几何溢出（预算=${result.toolbarBudget}, 实际tools=${actualTools}, gap=${mainGap}, 实际left=${actualLeft}, 短缺=${actualLeft - remaining}px）`)
            }
            assert.ok(fits, `${label} isSplit=${isSplit}：真实几何溢出（remaining=${remaining}, leftNeed=${actualLeft}）`)

            // 方案 B 额外断言：第二层 8 等分栏在 75% 极窄缩放下必须自动隐字，保证纯图标居中零溢出
            if (navLayout === 'dual') {
              const pixelExtra = variant === 'pixel' ? MODE_NAV_BUDGET_CONSTANTS.PIXEL_VARIANT_EXTRA : 0
              const colWidth = (result.toolbarBudget - MODE_NAV_BUDGET_CONSTANTS.DUAL_GRID_OVERHEAD - pixelExtra) / MODE_NAV_BUDGET_CONSTANTS.NAV_SECTION_COUNT
              if (!result.compactModeNavLabels) {
                assert.ok(colWidth >= MODE_NAV_BUDGET_CONSTANTS.DUAL_MIN_COL_WITH_LABEL, `${label} dual 单格列宽 ${colWidth.toFixed(1)}px 不足以显示 2 字短名`)
              } else {
                assert.ok(colWidth >= 24, `${label} dual 仅图标模式单格列宽 ${colWidth.toFixed(1)}px 过窄`)
              }
            }
            // 方案 D：文字分段始终保留 2 字短名，极窄下由按钮内省略号兜底，单格需容纳文字与内距
            if (navLayout === 'segment') {
              const pixelExtra = variant === 'pixel' ? MODE_NAV_BUDGET_CONSTANTS.PIXEL_VARIANT_EXTRA : 0
              const colWidth = (result.toolbarBudget - MODE_NAV_BUDGET_CONSTANTS.DUAL_GRID_OVERHEAD - pixelExtra) / MODE_NAV_BUDGET_CONSTANTS.NAV_SECTION_COUNT
              assert.equal(result.compactModeNavLabels, false, `${label} segment 不应隐藏文字标签`)
              assert.ok(colWidth >= 38, `${label} segment 单格列宽 ${colWidth.toFixed(1)}px 不足以显示 2 字短名`)
            }
          }
        })
      }
    }
  }
}

test('长文案打包信号在三种形态下均提前收敛信号组为紧凑角标钮', () => {
  for (const navLayout of LAYOUTS) {
    const result = computeModeNavBudget({
      expandedWidth: 528, isSplit: false, gutter: 18, toolbarSignalCount: 1,
      hasLongPackSignal: true, selectedSectionLabel: '应用', variant: 'standard', navLayout
    })
    assert.equal(result.compactToolbarSignals, true, `layout=${navLayout} 未收敛长打包信号`)
  }
})

test('极窄 75% 缩放 + 3 信号同框触发 is-tight-pack', () => {
  for (const navLayout of ['dock', 'rail']) {
    const result = computeModeNavBudget({
      expandedWidth: Math.round(528 * 0.75), isSplit: false, gutter: 14, toolbarSignalCount: 3,
      hasLongPackSignal: false, selectedSectionLabel: '应用', variant: 'standard', navLayout
    })
    assert.equal(result.isTightPack, true, `layout=${navLayout} 极窄多信号应进入 isTightPack`)
  }
})

test('宽裕态（125% 缩放、0 信号）三种形态均不触发任何降级', () => {
  for (const navLayout of LAYOUTS) {
    const result = computeModeNavBudget({
      expandedWidth: Math.round(528 * 1.25), isSplit: false, gutter: 18, toolbarSignalCount: 0,
      hasLongPackSignal: false, selectedSectionLabel: '应用', variant: 'standard', navLayout
    })
    assert.equal(result.compactToolbarSignals, false)
    assert.equal(result.compactModeNavLabels, false)
    assert.equal(result.isTightPack, false)
  }
})

test('8 项主导航 + 右侧识字/Orca/邮件来回切换时三种形态外框宽度与预算 0px 突变', () => {
  const labels = ['应用', '剪贴板', '翻译', '文件中转', '音频', '控制台', '分流', '便签', '']
  for (const navLayout of LAYOUTS) {
    for (const variant of VARIANTS) {
      const widths = labels.map(label => computeNavExpandedNeed(label, variant, navLayout))
      assert.ok(widths.every(w => w === widths[0]), `layout=${navLayout} variant=${variant} 切换后导航所需宽度发生突变：${widths.join(',')}`)
      const results = labels.map(label => computeModeNavBudget({
        expandedWidth: 528, isSplit: false, gutter: 18, toolbarSignalCount: 0,
        hasLongPackSignal: false, selectedSectionLabel: label, variant, navLayout
      }))
      assert.ok(results.every(r =>
        r.compactToolbarSignals === results[0].compactToolbarSignals &&
        r.compactModeNavLabels === results[0].compactModeNavLabels &&
        r.isTightPack === results[0].isTightPack &&
        r.toolbarBudget === results[0].toolbarBudget
      ), `layout=${navLayout} variant=${variant} 切换后降级决策不一致`)
    }
  }
})

test('防溢出回归：dock 8 图标 + 标题 + Orca 徽标 + 截图按钮 + 4 枚窗口控制按钮（含流晶胶囊外框）三形态 0px 溢出', () => {
  const c = MODE_NAV_BUDGET_CONSTANTS
  for (const isSplit of [false, true]) {
    const input = {
      expandedWidth: 528,
      isSplit,
      gutter: 18,
      toolbarSignalCount: 1,
      hasLongPackSignal: false,
      selectedSectionLabel: '应用',
      variant: 'standard',
      navLayout: 'dock'
    }
    const result = computeModeNavBudget(input)
    // 100% 缩放下（528px）含 1 枚展开 Orca 药丸（• 🤖 1）与流晶窗口控制胶囊外框（+6px）时必须收敛信号钮，
    // 确保标题「应用」完整保留且右上角 [👁 📌 ⚙ ∧] 胶囊右侧 0px 溢出、留白对称。
    assert.equal(result.compactToolbarSignals, true, `isSplit=${isSplit} 应自动收敛 Orca 信号药丸防止顶穿右边界`)
    assert.equal(result.compactModeNavLabels, false, `isSplit=${isSplit} 收敛信号后应继续保留模块标题`)
    assert.equal(result.isTightPack, false, `isSplit=${isSplit} 常规 100% 缩放不应误入 tight-pack`)

    const actualLeft = computeActualLeftWidth(input, result)
    const actualTools = computeToolsWidth(input, result.isTightPack, result.compactToolbarSignals)
    const mainGap = c.DENSE_TOOLBAR_MAIN_GAP
    const totalUsed = actualLeft + mainGap + actualTools
    assert.ok(
      totalUsed <= result.toolbarBudget,
      `isSplit=${isSplit} 顶栏真实总宽(${totalUsed}px) 超出预算(${result.toolbarBudget}px)，会导致右上角窗口控制胶囊右半圆被裁切`
    )
  }
})

test('segment 与 dual 共用同一第二层高度预算（导航所需宽度一致，split 顶栏 +28px 路径一致）', () => {
  for (const variant of VARIANTS) {
    assert.equal(
      computeNavExpandedNeed('', variant, 'segment'),
      computeNavExpandedNeed('', variant, 'dual'),
      `variant=${variant} segment 与 dual 的导航展开宽度预算不一致`
    )
  }
  const layoutSource = fs.readFileSync(new URL('../src/features/island/composables/useIslandLayout.ts', import.meta.url), 'utf8')
  assert.ok(
    layoutSource.includes("islandNavLayout.value === 'dual' || islandNavLayout.value === 'segment' ? 28 : 0"),
    'split 展开高度必须让 segment 与 dual 共用同一 +28px 计算'
  )
})

if (risks.length) {
  console.error(`\n⚠ 发现 ${risks.length} 处真实几何仍溢出的组合（详见上方失败项）：`)
  for (const r of risks.slice(0, 20)) console.error('  - ' + r)
}

if (failed > 0) {
  console.error(`\n宽度预算公式验证：${failed} 项失败`)
  process.exit(1)
} else {
  console.log('\n宽度预算公式验证：全部通过（dock / dual / rail × 6 变体 × 75%~125% × 多信号 0px 溢出、0px 突变）')
}
