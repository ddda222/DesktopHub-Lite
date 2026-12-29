#!/usr/bin/env node
/**
 * 跨全订阅真带宽测速选优（Item #199）纯逻辑单测与静态防回归守卫。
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

async function importTs(rel) {
  const filePath = path.join(root, rel)
  const raw = fs.readFileSync(filePath, 'utf8')
  const { outputText } = ts.transpileModule(raw, {
    fileName: filePath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText, 'utf8').toString('base64')}`)
}

const mkNode = (overrides = {}) => ({
  profileId: 'p1',
  profileName: 'SubA',
  nodeName: 'HK 01',
  kernelName: '[SubA] HK 01',
  protocol: 'vless',
  region: 'HK',
  multiplier: null,
  latencyMs: 80,
  speedBytesPerSec: 10 * 1024 * 1024,
  ttfbMs: 120,
  downloadedBytes: 6 * 1024 * 1024,
  status: 'ok',
  error: null,
  ...overrides
})

test('1. 榜单排序、带宽格式化与速度等级语义着色', async () => {
  const mod = await importTs('src/features/routing/crossSubSpeedtest.ts')

  const sorted = mod.sortSpeedtestResults([
    mkNode({ kernelName: 'err', status: 'error', speedBytesPerSec: 0 }),
    mkNode({ kernelName: 'pending', status: 'pending', speedBytesPerSec: 0 }),
    mkNode({ kernelName: 'slow', speedBytesPerSec: 2 * 1024 * 1024, latencyMs: 60 }),
    mkNode({ kernelName: 'fast_hi_lat', speedBytesPerSec: 20 * 1024 * 1024, latencyMs: 140 }),
    mkNode({ kernelName: 'fast_lo_lat', speedBytesPerSec: 20 * 1024 * 1024, latencyMs: 55 }),
    mkNode({ kernelName: 'testing', status: 'testing', speedBytesPerSec: 0 })
  ])
  assert.deepEqual(
    sorted.map((r) => r.kernelName),
    ['fast_lo_lat', 'fast_hi_lat', 'slow', 'testing', 'pending', 'err']
  )

  assert.equal(mod.formatSpeedtestBandwidth(0), '--')
  assert.equal(mod.formatSpeedtestBandwidth(860 * 1024), '860 KB/s')
  assert.equal(mod.formatSpeedtestBandwidth(24.84 * 1024 * 1024), '24.8 MB/s')
  assert.equal(mod.formatSpeedtestBandwidth(152.3 * 1024 * 1024), '152 MB/s')

  assert.equal(mod.speedTierToneClass(12 * 1024 * 1024), 'text-success')
  assert.equal(mod.speedTierToneClass(4 * 1024 * 1024), 'text-accent')
  assert.equal(mod.speedTierToneClass(1.2 * 1024 * 1024), 'text-warning')
  assert.equal(mod.speedTierToneClass(400 * 1024), 'text-ink-2')
})

test('2. 地区快筛、去高倍过滤与订阅勾选/排除防误全关', async () => {
  const mod = await importTs('src/features/routing/crossSubSpeedtest.ts')

  const available = ['p1', 'p2', 'p3']
  // 自动清理已删除旧订阅，新增订阅默认勾选
  assert.deepEqual(mod.reconcileExcludedProfileIds(available, ['p_old', 'p2']), ['p2'])
  // 若全部被排除则自动恢复全选
  assert.deepEqual(mod.reconcileExcludedProfileIds(available, ['p1', 'p2', 'p3']), [])

  // 逐个取消勾选，尝试取消最后一个时拦截
  const t1 = mod.toggleProfileExclusion(available, [], 'p2')
  assert.equal(t1.blockedLastProfile, false)
  assert.deepEqual(t1.nextExcludedIds, ['p2'])

  const t2 = mod.toggleProfileExclusion(available, t1.nextExcludedIds, 'p3')
  assert.equal(t2.blockedLastProfile, false)
  assert.deepEqual(t2.nextExcludedIds, ['p2', 'p3'])

  const t3 = mod.toggleProfileExclusion(available, t2.nextExcludedIds, 'p1')
  assert.equal(t3.blockedLastProfile, true)
  assert.deepEqual(t3.nextExcludedIds, ['p2', 'p3'])

  // 恢复勾选
  const t4 = mod.toggleProfileExclusion(available, t2.nextExcludedIds, 'p2')
  assert.equal(t4.blockedLastProfile, false)
  assert.deepEqual(t4.nextExcludedIds, ['p3'])

  const sample = [
    mkNode({ kernelName: 'hk_a', profileId: 'p1', region: 'HK', multiplier: null, speedBytesPerSec: 18 * 1024 * 1024 }),
    mkNode({ kernelName: 'hk_b_2x', profileId: 'p2', region: 'HK', multiplier: 2, speedBytesPerSec: 30 * 1024 * 1024 }),
    mkNode({ kernelName: 'tw_c', profileId: 'p3', region: 'TW', multiplier: 1, speedBytesPerSec: 15 * 1024 * 1024 })
  ]
  assert.deepEqual(
    mod.filterVisibleSpeedtestResults(sample, { excludedProfileIds: ['p2'], regionFilter: 'HK', excludeHighMultiplier: true }).map((x) => x.kernelName),
    ['hk_a']
  )
  assert.deepEqual(
    mod.filterVisibleSpeedtestResults(sample, { excludedProfileIds: [], regionFilter: 'HK', excludeHighMultiplier: false }).map((x) => x.kernelName),
    ['hk_b_2x', 'hk_a']
  )
  assert.deepEqual(
    mod.filterVisibleSpeedtestResults(sample, { excludedProfileIds: ['p1'], regionFilter: 'ALL', excludeHighMultiplier: true }).map((x) => x.kernelName),
    ['tw_c']
  )
})

test('3. 自动切最快决策：仅实时完成切一次，缓存/取消/已排除订阅绝不误切', async () => {
  const mod = await importTs('src/features/routing/crossSubSpeedtest.ts')

  const baseProgress = {
    runId: 7,
    phase: 'completed',
    totalScannedNodes: 10,
    screenedAliveNodes: 8,
    totalCandidates: 2,
    completedCandidates: 2,
    currentNode: null,
    channelMode: 'dedicated',
    results: [
      mkNode({ kernelName: 'p2_fast', profileId: 'p2', speedBytesPerSec: 30 * 1024 * 1024 }),
      mkNode({ kernelName: 'p1_ok', profileId: 'p1', speedBytesPerSec: 12 * 1024 * 1024 })
    ],
    fromCache: false,
    updatedAtMs: Date.now(),
    regionFilter: null,
    excludeHighMultiplier: true,
    excludedProfileIds: [],
    message: '实测完成'
  }

  // 实时完成 -> 自动切至 #1
  assert.equal(mod.resolveSpeedtestCompletionAction(baseProgress, null, [])?.kernelName, 'p2_fast')
  // 同一个 runId 已切过 -> 不重复触发
  assert.equal(mod.resolveSpeedtestCompletionAction(baseProgress, 7, []), null)
  // 缓存命中 -> 不自动切
  assert.equal(mod.resolveSpeedtestCompletionAction({ ...baseProgress, fromCache: true }, null, []), null)
  // 取消/进行中 -> 不自动切
  assert.equal(mod.resolveSpeedtestCompletionAction({ ...baseProgress, phase: 'cancelled' }, null, []), null)
  assert.equal(mod.resolveSpeedtestCompletionAction({ ...baseProgress, phase: 'bandwidth_testing' }, null, []), null)
  // 已排除 p2 -> 绝不切到 p2，改为切至剩余最优 p1
  assert.equal(mod.resolveSpeedtestCompletionAction(baseProgress, null, ['p2'])?.kernelName, 'p1_ok')
})

test('4. 静态防回归守卫：浮层保护、取消测速、悬停不跳出、无 ::after 与无 transition: all', () => {
  const pickerSrc = read('src/features/routing/OutletCascadePicker.tsx')
  const paneSrc = read('src/features/routing/CrossSubSpeedtestPane.tsx')
  const panelSrc = read('src/features/routing/FlClashRoutingPanel.tsx')
  const cssSrc = read('src/features/routing/routing.css')

  assert.ok(pickerSrc.includes('data-island-floating-menu="true"'), 'OutletCascadePicker 必须标记 data-island-floating-menu="true"')
  assert.ok(pickerSrc.includes('全订阅找最快'), 'OutletCascadePicker 必须包含「全订阅找最快」入口')
  assert.ok(pickerSrc.includes('flclash_cancel_cross_sub_speedtest'), '关闭面板/提前点选时必须取消测速')
  assert.ok(pickerSrc.includes('if (speedtestView) return'), '实测榜视图下左栏悬停不得跳出测速榜')
  assert.ok(pickerSrc.includes('SPEEDTEST_PROGRESS_EVENT'), 'OutletCascadePicker 必须监听实时进度事件')
  assert.ok(pickerSrc.includes('resolveSpeedtestCompletionAction'), '完成时必须经由自动切最快决策')
  assert.ok(panelSrc.includes('setPickerState((prev) => (prev ? { ...prev, current: chosen } : prev))'), 'FlClashRoutingPanel 必须实时同步选择器 current')

  for (const [name, src] of [
    ['OutletCascadePicker.tsx', pickerSrc],
    ['CrossSubSpeedtestPane.tsx', paneSrc],
    ['routing.css', cssSrc]
  ]) {
    assert.ok(!src.includes('::after'), `${name} 严禁使用 ::after`)
    assert.ok(!/transition\s*:\s*all\b|\btransition-all\b/.test(src), `${name} 严禁使用 transition: all`)
    assert.ok(!/\b(?:showToast|toast\s*\(|<Toast\b|from\s+['"][^'"]*toast)/i.test(src), `${name} 严禁引入外部 Toast`)
  }
})
