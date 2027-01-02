/**
 * Chrome Trace & V8 CPU Profile 解析器单元测试（scripts/verify-perf-analyzer.mjs）。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import {
  analyzeChromeTrace,
  analyzeCpuProfile,
  classifyWebViewProcessRole,
  evaluateFatigueTrend,
  summarizeAttribution
} from './lib/perfTraceAnalyzer.mjs'
import { PERF_PROBE_INIT_SCRIPT } from './lib/perfProbeRuntime.mjs'

test('X 与 B/E 嵌套事件应按互斥净耗时拆账，不重复累加父子耗时', () => {
  const events = [
    { ph: 'M', name: 'thread_name', pid: 1, tid: 10, args: { name: 'CrRendererMain' } },
    // 非主线程干扰事件应被忽略
    { ph: 'X', name: 'FunctionCall', pid: 1, tid: 99, ts: 1000, dur: 99000 },
    // 顶层 RunTask 80ms = FunctionCall 60ms (内含 Layout 15ms + UpdateLayoutTree 10ms) + Paint 12ms + 未归类 8ms
    { ph: 'X', name: 'RunTask', pid: 1, tid: 10, ts: 1000, dur: 80_000 },
    { ph: 'B', name: 'FunctionCall', pid: 1, tid: 10, ts: 2000 },
    { ph: 'X', name: 'UpdateLayoutTree', pid: 1, tid: 10, ts: 5000, dur: 10_000 },
    { ph: 'X', name: 'Layout', pid: 1, tid: 10, ts: 18_000, dur: 15_000 },
    { ph: 'E', name: 'FunctionCall', pid: 1, tid: 10, ts: 62_000 },
    { ph: 'X', name: 'Paint', pid: 1, tid: 10, ts: 65_000, dur: 12_000 }
  ]

  const res = analyzeChromeTrace({ traceEvents: events })
  assert.equal(res.ok, true)
  // FunctionCall 净耗时 = 60 - 10 - 15 = 35ms
  assert.equal(res.bucketsMs.script, 35)
  assert.equal(res.bucketsMs.recalcStyle, 10)
  assert.equal(res.bucketsMs.layout, 15)
  assert.equal(res.bucketsMs.paint, 12)
  assert.equal(res.busyTotalMs, 72)
  assert.equal(res.taskOverheadMs, 8)
  assert.equal(res.layoutEvents, 1)
  assert.equal(res.recalcStyleEvents, 1)
})

test('Forced Reflow 应精确识别并聚合 JS 调用栈', () => {
  const stackA = [{ functionName: 'measureRow', url: 'http://127.0.0.1:4317/assets/index.js', lineNumber: 42, columnNumber: 9 }]
  const stackB = [{ functionName: 'syncWidth', url: 'http://127.0.0.1:4317/assets/island.js', lineNumber: 128, columnNumber: 3 }]
  const events = [
    { ph: 'M', name: 'thread_name', pid: 2, tid: 20, args: { name: 'CrRendererMain' } },
    { ph: 'X', name: 'RunTask', pid: 2, tid: 20, ts: 0, dur: 70_000 },
    { ph: 'X', name: 'FunctionCall', pid: 2, tid: 20, ts: 1000, dur: 50_000 },
    { ph: 'X', name: 'Layout', pid: 2, tid: 20, ts: 2000, dur: 12_000, args: { beginData: { stackTrace: stackA } } },
    { ph: 'X', name: 'Layout', pid: 2, tid: 20, ts: 16_000, dur: 8_000, args: { beginData: { stackTrace: stackA } } },
    { ph: 'X', name: 'UpdateLayoutTree', pid: 2, tid: 20, ts: 26_000, dur: 5_000, args: { beginData: { stackTrace: stackB } } }
  ]

  const res = analyzeChromeTrace(events)
  assert.equal(res.forcedReflow.count, 3)
  assert.equal(res.forcedReflow.totalMs, 25)
  assert.equal(res.forcedReflow.maxMs, 12)
  assert.equal(res.forcedReflow.topStacks.length, 2)
  assert.equal(res.forcedReflow.topStacks[0].count, 2)
  assert.equal(res.forcedReflow.topStacks[0].totalMs, 20)
  assert.match(res.forcedReflow.topStacks[0].stack, /measureRow @ index\.js:42:9/)
})

test('Long Task (>=50ms) 应准确计数并输出内部管线拆分', () => {
  const events = [
    { ph: 'M', name: 'thread_name', pid: 3, tid: 30, args: { name: 'CrRendererMain' } },
    { ph: 'X', name: 'RunTask', pid: 3, tid: 30, ts: 10_000, dur: 30_000 },
    { ph: 'X', name: 'RunTask', pid: 3, tid: 30, ts: 50_000, dur: 90_000 },
    { ph: 'X', name: 'FunctionCall', pid: 3, tid: 30, ts: 52_000, dur: 55_000 },
    { ph: 'X', name: 'MinorGC', pid: 3, tid: 30, ts: 110_000, dur: 20_000 }
  ]
  const res = analyzeChromeTrace(events)
  assert.equal(res.longTasks.count, 1)
  assert.equal(res.longTasks.totalBlockingMs, 40) // 90ms - 50ms
  assert.equal(res.longTasks.maxTaskMs, 90)
  assert.equal(res.longTasks.topTasks[0].breakdown.script, 55)
  assert.equal(res.longTasks.topTasks[0].breakdown.gc, 20)
})

test('V8 CPU Profile 应过滤元节点并准确计算 selfMs 与 totalMs', () => {
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: -1 }, children: [2, 3, 4] },
      { id: 2, callFrame: { functionName: '(idle)', url: '', lineNumber: -1 } },
      { id: 3, callFrame: { functionName: '(garbage collector)', url: '', lineNumber: -1 } },
      { id: 4, callFrame: { functionName: 'renderList', url: 'http://127.0.0.1:4317/assets/app.js', lineNumber: 9 }, children: [5] },
      { id: 5, callFrame: { functionName: 'filterItems', url: 'http://127.0.0.1:4317/assets/app.js', lineNumber: 24 } }
    ],
    samples: [2, 4, 5, 5, 3],
    timeDeltas: [50_000, 10_000, 20_000, 15_000, 5_000]
  }
  const cpu = analyzeCpuProfile(profile)
  assert.equal(cpu.ok, true)
  assert.equal(cpu.gcMs, 5)
  assert.equal(cpu.totalActiveMs, 50) // 10 + 20 + 15 + 5
  assert.equal(cpu.topSelf[0].functionName, 'filterItems')
  assert.equal(cpu.topSelf[0].selfMs, 35)
  assert.equal(cpu.topSelf[0].url, 'assets/app.js')
  assert.equal(cpu.topSelf[0].lineNumber, 25)
  assert.equal(cpu.topTotal[0].functionName, 'renderList')
  assert.equal(cpu.topTotal[0].totalMs, 45)

  const summary = summarizeAttribution(
    {
      bucketsMs: { script: 150, recalcStyle: 0, layout: 0, paint: 0, composite: 0, gc: 5, other: 0 },
      busyTotalMs: 160,
      forcedReflow: { count: 0, totalMs: 0, maxMs: 0, topStacks: [] },
      longTasks: { count: 1, totalBlockingMs: 120, maxTaskMs: 170 }
    },
    cpu,
    { frames: { maxMs: 180, p95Ms: 40, severeHitches: 2 }, loaf: { maxMs: 170, totalBlockingMs: 120 }, inp: { maxEventMs: 0 }, mutations: { total: 10 }, ipc: { totalCalls: 0, totalMs: 0, byCommandTop10: [], stormCommands: [] } },
    null,
    null
  )
  assert.equal(summary.severity, 'CRITICAL')
  assert.ok(summary.reasons.some((r) => r.includes('filterItems')))
})

test('classifyWebViewProcessRole 应按命令行 --type 与 utility 子类型准确分类', () => {
  assert.equal(classifyWebViewProcessRole('desktophub-lite.exe', true), 'host')
  assert.equal(classifyWebViewProcessRole('msedgewebview2.exe --embedded-browser-webview=1'), 'browser')
  assert.equal(classifyWebViewProcessRole('msedgewebview2.exe --type=renderer --lang=zh-CN'), 'renderer')
  assert.equal(classifyWebViewProcessRole('msedgewebview2.exe --type=gpu-process --gpu-preferences=abc'), 'gpu-process')
  assert.equal(
    classifyWebViewProcessRole('msedgewebview2.exe --type=utility --utility-sub-type=audio.mojom.AudioService'),
    'utility/AudioService'
  )
  assert.equal(
    classifyWebViewProcessRole('msedgewebview2.exe --type=utility --utility-sub-type=network.mojom.NetworkService'),
    'utility/NetworkService'
  )
  assert.equal(classifyWebViewProcessRole('msedgewebview2.exe --type=crashpad-handler'), 'crashpad-handler')
})

test('evaluateFatigueTrend 应对比第 1 轮到最后一轮，避免第 0→1 轮冷启动懒挂载误报泄漏', () => {
  // 第 0→1 轮有大量冷启动懒挂载增量，但第 1→2 轮完全收敛：不应误判为泄漏
  const healthy = evaluateFatigueTrend([
    { round: 0, jsHeapMb: 14.26, nodes: 1590, listeners: 370 },
    { round: 1, jsHeapMb: 15.5, nodes: 2232, listeners: 536 },
    { round: 2, jsHeapMb: 15.93, nodes: 2154, listeners: 536 }
  ])
  assert.equal(healthy.baselineRound, 1)
  assert.equal(healthy.endRound, 2)
  assert.equal(healthy.heapGrowthMb, 0.43)
  assert.equal(healthy.nodesGrowth, -78)
  assert.equal(healthy.listenersGrowth, 0)
  assert.equal(healthy.leakSuspected, false)
  assert.deepEqual(healthy.coldMountDelta, { heapMb: 1.24, nodes: 642, listeners: 166 })

  // 第 1→2 轮持续增长超阈：应准确报泄漏嫌疑
  const leaking = evaluateFatigueTrend([
    { round: 0, jsHeapMb: 14.0, nodes: 1200, listeners: 300 },
    { round: 1, jsHeapMb: 16.0, nodes: 2000, listeners: 500 },
    { round: 2, jsHeapMb: 23.5, nodes: 2200, listeners: 560 }
  ])
  assert.equal(leaking.leakSuspected, true)
  assert.equal(leaking.heapGrowthMb, 7.5)
  assert.equal(leaking.nodesGrowth, 200)
  assert.equal(leaking.listenersGrowth, 60)
})

test('PERF_PROBE_INIT_SCRIPT 在 Tauri v2 锁死 invoke 时应通过只读 Resource Timing 与 postMessage 统计 IPC', async () => {
  let now = 100
  const resourceEntries = []
  let resourceCallback = null

  class FakePerformanceObserver {
    static supportedEntryTypes = ['resource']
    constructor(cb) { this.cb = cb }
    observe(opts) { if (opts?.type === 'resource') resourceCallback = this.cb }
    disconnect() { resourceCallback = null }
  }

  const sandbox = {
    PerformanceObserver: FakePerformanceObserver,
    performance: {
      now: () => { now += 2.5; return now },
      mark() {},
      measure() {},
      getEntriesByType: (type) => (type === 'resource' ? resourceEntries : [])
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    document: {},
    ipc: {
      postMessage() {}
    },
    __TAURI_INTERNALS__: {}
  }
  // 模拟 Tauri v2 实机 WebView2：invoke 不可写不可配置
  Object.defineProperty(sandbox.__TAURI_INTERNALS__, 'invoke', {
    value: () => Promise.resolve(null),
    writable: false,
    configurable: false
  })
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(PERF_PROBE_INIT_SCRIPT, sandbox)

  assert.equal(sandbox.__PERF_AUDIT__.isIpcHooked(), true)
  assert.equal(sandbox.__PERF_AUDIT__.getIpcHookMode(), 'resource-timing+postMessage')

  sandbox.__PERF_AUDIT__.start('ipc_test', { observeMutations: false })
  const e1 = { name: 'http://ipc.localhost/select_island_page', startTime: now + 1, duration: 3.4, responseStatus: 200 }
  const e2 = { name: 'http://ipc.localhost/fail_cmd', startTime: now + 2, duration: 1.8, responseStatus: 500 }
  const eAsset = { name: 'http://tauri.localhost/assets/app.js', startTime: now + 2, duration: 5.0, responseStatus: 200 }
  resourceEntries.push(e1, e2, eAsset)
  // e1 经观察者实时到达，e2 留在缓冲区由 stop() 兜底补采
  resourceCallback?.({ getEntries: () => [e1, eAsset] })
  // postMessage 回退通道
  sandbox.ipc.postMessage(JSON.stringify({ cmd: 'fallback_ping', callback: 1 }))

  const res = sandbox.__PERF_AUDIT__.stop()
  assert.equal(res.ipc.totalCalls, 3)
  assert.equal(res.ipc.hookMode, 'resource-timing+postMessage')
  const byCmd = Object.fromEntries(res.ipc.byCommandTop10.map((x) => [x.cmd, x]))
  assert.equal(byCmd.select_island_page.count, 1)
  assert.equal(byCmd.select_island_page.totalMs, 3.4)
  assert.equal(byCmd.select_island_page.failCount, 0)
  assert.equal(byCmd.fail_cmd.count, 1)
  assert.equal(byCmd.fail_cmd.failCount, 1)
  assert.equal(byCmd.fallback_ping.count, 1)
})
