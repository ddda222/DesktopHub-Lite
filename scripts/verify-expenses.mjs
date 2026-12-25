#!/usr/bin/env node
/**
 * 消费页个人记账管家前端纯逻辑回归单测（零浏览器 DOM 依赖）：
 * 1. 月度预算进度百分比、琥珀预警（85%–100%）、超支红线（>100%）与输入校验；
 * 2. 手动快速补记表单校验（公历日期、商户、金额整数分、币种、渠道、备注）；
 * 3. 外币入账人民币校准显示格式（已校准去掉 `≈`）与统计/图表优先使用实付人民币；
 * 4. 订阅清单汇总统计（排除 dismissed 项）与周期中文标签映射。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildModuleDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildModuleDataUrl(target)}${suffix}`
    }
  )
  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadAnalytics() {
  return import(buildModuleDataUrl(path.join(root, 'src/features/expenses/expenseAnalytics.ts')))
}

function makeRecord(over = {}) {
  return {
    id: 'exp-1',
    date: '2026-12-20',
    time: '12:00:00',
    currency: 'CNY',
    amountCents: 1000,
    cnyCents: 1000,
    cnyEstimated: false,
    isRefund: false,
    cardLast4: '',
    txType: '消费',
    merchant: '示例商户',
    rawSummary: '示例商户',
    category: '餐饮美食',
    categoryLocked: false,
    categorySource: 'ai',
    source: 'cmb_mail',
    sourceFolder: null,
    sourceUid: null,
    channel: null,
    note: null,
    settledCnyCents: null,
    fxCalibrated: false,
    createdAtMs: 1,
    ...over
  }
}

test('预算进度计算与输入校验：正常 / 琥珀预警 / 超支红线 / 清空', async () => {
  const { computeBudgetProgress, validateBudgetInput } = await loadAnalytics()

  assert.equal(computeBudgetProgress(50000, null), null)
  assert.equal(computeBudgetProgress(50000, 0), null)

  const normal = computeBudgetProgress(80000, 100000)
  assert.equal(normal.status, 'normal')
  assert.equal(normal.percent, 80)
  assert.equal(normal.remainingCents, 20000)
  assert.equal(normal.overCents, 0)

  const warn = computeBudgetProgress(85000, 100000)
  assert.equal(warn.status, 'warning')
  assert.equal(warn.percent, 85)

  const warnEdge = computeBudgetProgress(100000, 100000)
  assert.equal(warnEdge.status, 'warning')
  assert.equal(warnEdge.fillPercent, 100)

  const over = computeBudgetProgress(125000, 100000)
  assert.equal(over.status, 'over')
  assert.equal(over.percent, 125)
  assert.equal(over.fillPercent, 100)
  assert.equal(over.overCents, 25000)

  const negativeSpent = computeBudgetProgress(-5000, 100000)
  assert.equal(negativeSpent.spentCents, 0)
  assert.equal(negativeSpent.status, 'normal')

  assert.deepEqual(validateBudgetInput(''), { ok: true, cents: null })
  assert.deepEqual(validateBudgetInput(' 3,000.5 '), { ok: true, cents: 300050 })
  assert.equal(validateBudgetInput('0').ok, false)
  assert.equal(validateBudgetInput('-100').ok, false)
  assert.equal(validateBudgetInput('abc').ok, false)
  assert.equal(validateBudgetInput('99999999').ok, false)
})

test('手动快速补记校验：日期、商户、金额、币种、备注', async () => {
  const { parseYuanToCents, validateManualExpenseInput } = await loadAnalytics()

  assert.equal(parseYuanToCents('12.5'), 1250)
  assert.equal(parseYuanToCents('1,234.56'), 123456)
  assert.equal(parseYuanToCents('-15.05'), -1505)
  assert.equal(parseYuanToCents('12.345'), null)

  const ok = validateManualExpenseInput({
    date: '2026-12-25',
    time: '08:30',
    merchant: '早餐店',
    amountYuan: '18.50',
    currency: 'cny',
    channel: '微信',
    category: '餐饮美食',
    note: '豆浆包子'
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.value.amountCents, 1850)
  assert.equal(ok.value.currency, 'CNY')
  assert.equal(ok.value.time, '08:30:00')
  assert.equal(ok.value.channel, '微信')

  // 非法日期 2026-02-30
  assert.equal(
    validateManualExpenseInput({
      date: '2026-02-30',
      merchant: '测试',
      amountYuan: '10',
      currency: 'CNY',
      channel: '微信',
      category: null,
      note: ''
    }).ok,
    false
  )
  // 空商户
  assert.equal(
    validateManualExpenseInput({
      date: '2026-12-25',
      merchant: '   ',
      amountYuan: '10',
      currency: 'CNY',
      channel: '现金',
      category: null,
      note: ''
    }).ok,
    false
  )
  // 零金额
  assert.equal(
    validateManualExpenseInput({
      date: '2026-12-25',
      merchant: '测试',
      amountYuan: '0',
      currency: 'CNY',
      channel: '现金',
      category: null,
      note: ''
    }).ok,
    false
  )
  // 备注超长
  assert.equal(
    validateManualExpenseInput({
      date: '2026-12-25',
      merchant: '测试',
      amountYuan: '10',
      currency: 'USD',
      channel: '其他',
      category: null,
      note: 'a'.repeat(201)
    }).ok,
    false
  )
})

test('外币校准显示格式与汇总统计优先级（精确入账覆盖自动估算）', async () => {
  const {
    buildExpenseDayGroups,
    buildExpenseSummary,
    formatEffectiveCnyDisplay,
    getEffectiveCnyCents,
    validateFxCalibrationInput
  } = await loadAnalytics()

  const uncal = makeRecord({
    id: 'fx-1',
    currency: 'USD',
    amountCents: 1000,
    cnyCents: 7250,
    cnyEstimated: true,
    settledCnyCents: null,
    fxCalibrated: false,
    category: '数码软件'
  })
  const cal = makeRecord({
    id: 'fx-2',
    currency: 'USD',
    amountCents: 2000,
    cnyCents: 14500,
    cnyEstimated: true,
    settledCnyCents: 14188,
    fxCalibrated: true,
    category: '数码软件'
  })

  const d1 = formatEffectiveCnyDisplay(uncal)
  assert.equal(d1.isEstimated, true)
  assert.equal(d1.isCalibrated, false)
  assert.equal(d1.text, '≈¥72.50')

  const d2 = formatEffectiveCnyDisplay(cal)
  assert.equal(d2.isEstimated, false)
  assert.equal(d2.isCalibrated, true)
  assert.equal(d2.text, '¥141.88')
  assert.equal(getEffectiveCnyCents(cal), 14188)

  const summary = buildExpenseSummary([uncal, cal], 'month', '2026-12-20', '2026-12-25')
  assert.equal(summary.netTotalCents, 7250 + 14188)
  assert.equal(summary.donut.totalPositiveCents, 7250 + 14188)

  const groups = buildExpenseDayGroups([uncal, cal], 'month', '2026-12-20')
  assert.equal(groups[0].netCents, 7250 + 14188)

  assert.deepEqual(validateFxCalibrationInput(''), { ok: true, cents: null })
  assert.deepEqual(validateFxCalibrationInput('71.88', false), { ok: true, cents: 7188 })
  assert.deepEqual(validateFxCalibrationInput('71.88', true), { ok: true, cents: -7188 })
  assert.equal(validateFxCalibrationInput('0').ok, false)
})

test('订阅清单汇总统计（排除 dismissed）与周期中文标签', async () => {
  const { computeSubscriptionStats, formatSubscriptionCadence } = await loadAnalytics()

  const stats = computeSubscriptionStats([
    {
      id: 's1',
      merchantKey: 'cloud',
      serviceName: '云服务',
      rawMerchant: 'Cloud',
      cadence: 'monthly',
      avgAmountCents: 2000,
      currency: 'USD',
      monthlyCnyCents: 14200,
      avgIntervalDays: 30,
      occurrences: 4,
      lastChargeDate: '2026-12-01',
      nextExpectedDate: '2027-01-01',
      status: 'confirmed',
      source: 'ai',
      advice: '连续4个月',
      matchedRecordIds: ['r1']
    },
    {
      id: 's2',
      merchantKey: 'music',
      serviceName: '音乐会员',
      rawMerchant: 'Music',
      cadence: 'yearly',
      avgAmountCents: 12000,
      currency: 'CNY',
      monthlyCnyCents: 1000,
      avgIntervalDays: 365,
      occurrences: 2,
      lastChargeDate: '2026-12-01',
      nextExpectedDate: '2027-12-01',
      status: 'candidate',
      source: 'heuristic',
      advice: '年付',
      matchedRecordIds: ['r2']
    },
    {
      id: 's3',
      merchantKey: 'canteen',
      serviceName: '食堂',
      rawMerchant: '食堂',
      cadence: 'weekly',
      avgAmountCents: 2000,
      currency: 'CNY',
      monthlyCnyCents: 8667,
      avgIntervalDays: 7,
      occurrences: 3,
      lastChargeDate: '2026-12-10',
      nextExpectedDate: '2026-12-17',
      status: 'dismissed',
      source: 'heuristic',
      advice: '忽略',
      matchedRecordIds: ['r3']
    }
  ])

  assert.equal(stats.activeCount, 2)
  assert.equal(stats.confirmedCount, 1)
  assert.equal(stats.candidateCount, 1)
  assert.equal(stats.dismissedCount, 1)
  assert.equal(stats.monthlyTotalCents, 15200)

  assert.equal(formatSubscriptionCadence('weekly'), '每周')
  assert.equal(formatSubscriptionCadence('biweekly'), '双周')
  assert.equal(formatSubscriptionCadence('monthly'), '每月')
  assert.equal(formatSubscriptionCadence('quarterly'), '每季')
  assert.equal(formatSubscriptionCadence('yearly'), '每年')
})
