/**
 * Chrome Trace 与 V8 CPU Profile 自动归因解析器（scripts/lib/perfTraceAnalyzer.mjs）。
 *
 * 导出纯函数：
 * - analyzeChromeTrace(traceInput)
 * - analyzeCpuProfile(profile)
 * - summarizeAttribution(traceReport, cpuReport, probeReport, perfDelta, ipcReport)
 *
 * 也支持作为离线 CLI 直接运行：
 *   node scripts/lib/perfTraceAnalyzer.mjs <trace.json> [profile.json]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 四舍五入保留 2 位小数 */
function round2(n) {
  const v = Number(n)
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0
}

/** 微秒转毫秒（保留 2 位小数） */
function usToMs(us) {
  return round2((Number(us) || 0) / 1000)
}

/** 缩短 URL 便于报告阅读（去除本机回环前缀） */
export function shortenSourceUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  let s = rawUrl.trim()
  s = s.replace(/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i, '')
  s = s.replace(/^file:\/\/\/[A-Za-z]:\/[^/]+\/[^/]+\//i, '')
  s = s.split('?')[0]
  if (s.length > 64) {
    const parts = s.split('/')
    s = parts.slice(-2).join('/')
  }
  return s
}

/** 取 URL 基名 */
function baseNameOfUrl(rawUrl) {
  const s = shortenSourceUrl(rawUrl)
  if (!s) return 'unknown'
  const parts = s.split(/[\\/]/)
  return parts[parts.length - 1] || s
}

/** 顶层事件循环容器名（其自身未分配的子开销单独计入 taskOverheadMs，不混入 other） */
const TOP_LEVEL_TASK_NAMES = new Set([
  'RunTask',
  'ThreadControllerImpl::RunTask',
  'ThreadPool_RunTask'
])

/** 会触发 JS 执行的外层事件（用于辅助判断 Forced Reflow 是否发生在脚本执行期内） */
const JS_EXECUTION_NAMES = new Set([
  'EvaluateScript',
  'FunctionCall',
  'v8.callFunction',
  'V8.Execute',
  'FireAnimationFrame',
  'TimerFire',
  'EventDispatch',
  'RunMicrotasks',
  'RequestAnimationFrame'
])

/**
 * 将事件名称映射到 7 大渲染管线桶。
 * @param {string} name
 * @returns {'script'|'recalcStyle'|'layout'|'paint'|'composite'|'gc'|'taskContainer'|'other'}
 */
function classifyEventBucket(name) {
  if (!name) return 'other'
  if (TOP_LEVEL_TASK_NAMES.has(name)) return 'taskContainer'
  if (
    name === 'MinorGC' ||
    name === 'MajorGC' ||
    name === 'V8.GCFinalizeMC' ||
    name.startsWith('V8.GC') ||
    name.startsWith('BlinkGC.') ||
    name === 'BlinkGC.AtomicPhase' ||
    name === 'CppGC.IncrementalMark'
  ) {
    return 'gc'
  }
  if (
    name === 'UpdateLayoutTree' ||
    name === 'RecalculateStyles' ||
    name === 'ScheduleStyleRecalculation'
  ) {
    return 'recalcStyle'
  }
  if (name === 'Layout' || name === 'LayoutShift') {
    return 'layout'
  }
  if (
    name === 'CompositeLayers' ||
    name === 'Commit' ||
    name === 'Layerize'
  ) {
    return 'composite'
  }
  if (
    name === 'Paint' ||
    name === 'PrePaint' ||
    name === 'UpdateLayerTree' ||
    name === 'PaintImage' ||
    name === 'Decode Image' ||
    name === 'RasterTask' ||
    name === 'PaintSetup'
  ) {
    return 'paint'
  }
  if (
    name === 'EvaluateScript' ||
    name === 'FunctionCall' ||
    name === 'v8.callFunction' ||
    name === 'V8.Execute' ||
    name === 'FireAnimationFrame' ||
    name === 'TimerFire' ||
    name === 'EventDispatch' ||
    name === 'RunMicrotasks' ||
    name === 'v8.run'
  ) {
    return 'script'
  }
  return 'other'
}

/** 仅纳入关心的渲染管线事件或有实际 dur 的主线程耗时事件，过滤无意义的瞬时标记 */
const TRACKED_OTHER_NAMES = new Set([
  'ParseHTML',
  'ParseAuthorStyleSheet',
  'HitTest',
  'ScrollLayer',
  'V8.CompileScript',
  'V8.Compile',
  'CompileScript',
  'XHRLoad',
  'XHRReadyStateChange',
  'ResourceFinish',
  'ResourceReceiveResponse',
  'IntersectionObserverController::computeIntersections',
  'ResizeObserverController::notify',
  'AnimationFrame::Presentation'
])

/** 规范化输入为事件数组 */
function extractTraceEventsArray(traceInput) {
  if (Array.isArray(traceInput)) return traceInput
  if (traceInput && Array.isArray(traceInput.traceEvents)) return traceInput.traceEvents
  return []
}

/** 定位主渲染线程 (pid, tid) */
function findRendererMainThread(events) {
  const candidates = []
  for (const ev of events) {
    if (ev && ev.ph === 'M' && ev.name === 'thread_name' && ev.args?.name === 'CrRendererMain') {
      candidates.push({ pid: ev.pid, tid: ev.tid })
    }
  }
  if (candidates.length === 1) return candidates[0]

  // 若存在多个 CrRendererMain 或未找到元数据，则按核心主线程事件密度选最活跃线程
  const scoreByThread = new Map()
  const allowedKeys = candidates.length > 0
    ? new Set(candidates.map((c) => `${c.pid}:${c.tid}`))
    : null

  for (const ev of events) {
    if (!ev || (ev.ph !== 'X' && ev.ph !== 'B')) continue
    const key = `${ev.pid}:${ev.tid}`
    if (allowedKeys && !allowedKeys.has(key)) continue
    let weight = 0
    if (TOP_LEVEL_TASK_NAMES.has(ev.name)) weight = 1
    else if (ev.name === 'FunctionCall' || ev.name === 'Layout' || ev.name === 'UpdateLayoutTree') weight = 3
    if (weight > 0) {
      const prev = scoreByThread.get(key) || { pid: ev.pid, tid: ev.tid, score: 0 }
      prev.score += weight
      scoreByThread.set(key, prev)
    }
  }

  let best = null
  for (const item of scoreByThread.values()) {
    if (!best || item.score > best.score) best = item
  }
  if (best) return { pid: best.pid, tid: best.tid }
  return candidates[0] || null
}

/** 将主线程上的 X 与配对 B/E 事件转为统一区间列表 */
function buildThreadSpans(events, mainThread) {
  const spans = []
  const bStacks = new Map() // name -> stack of { ts, args, cat }

  // 先按时间戳稳定排序以正确配对 B/E
  const threadEvents = []
  for (let i = 0; i < events.length; i++) {
    const ev = events[i]
    if (!ev || ev.pid !== mainThread.pid || ev.tid !== mainThread.tid) continue
    if (ev.ph !== 'X' && ev.ph !== 'B' && ev.ph !== 'E') continue
    if (typeof ev.ts !== 'number') continue
    threadEvents.push({ ev, idx: i })
  }
  threadEvents.sort((a, b) => a.ev.ts - b.ev.ts || a.idx - b.idx)

  for (const { ev } of threadEvents) {
    if (ev.ph === 'X') {
      const dur = Number(ev.dur) || 0
      if (dur <= 0) continue
      const bucket = classifyEventBucket(ev.name)
      if (bucket === 'other' && !TRACKED_OTHER_NAMES.has(ev.name)) continue
      spans.push({
        name: ev.name,
        bucket,
        start: ev.ts,
        end: ev.ts + dur,
        dur,
        args: ev.args || null
      })
    } else if (ev.ph === 'B') {
      const key = ev.name || ''
      if (!bStacks.has(key)) bStacks.set(key, [])
      bStacks.get(key).push({ ts: ev.ts, args: ev.args || null })
    } else if (ev.ph === 'E') {
      const key = ev.name || ''
      const stack = bStacks.get(key)
      if (stack && stack.length > 0) {
        const startRec = stack.pop()
        const dur = ev.ts - startRec.ts
        if (dur > 0) {
          const bucket = classifyEventBucket(key)
          if (bucket !== 'other' || TRACKED_OTHER_NAMES.has(key)) {
            spans.push({
              name: key,
              bucket,
              start: startRec.ts,
              end: ev.ts,
              dur,
              args: startRec.args || ev.args || null
            })
          }
        }
      }
    }
  }

  // 按起点升序，同起点长区间优先，确保父事件先于子事件入栈
  spans.sort((a, b) => a.start - b.start || b.dur - a.dur)
  return spans
}

/** 格式化 Forced Reflow 栈顶调用点 */
function formatReflowTopFrame(span) {
  const stackTrace = span.args?.beginData?.stackTrace
  if (Array.isArray(stackTrace) && stackTrace.length > 0) {
    const f = stackTrace[0]
    const fn = f.functionName || '(anonymous)'
    const file = baseNameOfUrl(f.url || '')
    const line = typeof f.lineNumber === 'number' ? f.lineNumber : '?'
    const col = typeof f.columnNumber === 'number' ? f.columnNumber : '?'
    return `${fn} @ ${file}:${line}:${col}`
  }
  return `${span.name}（JS 调用栈内触发）`
}

/**
 * 解析 Chrome Trace，返回渲染管线拆账、Forced Reflow 与 Long Task 分析报告。
 * @param {Array<any>|{traceEvents: Array<any>}} traceInput
 */
export function analyzeChromeTrace(traceInput) {
  const events = extractTraceEventsArray(traceInput)
  const mainThread = findRendererMainThread(events)

  const emptyBreakdown = {
    script: 0,
    recalcStyle: 0,
    layout: 0,
    paint: 0,
    composite: 0,
    gc: 0,
    other: 0
  }

  if (!mainThread) {
    return {
      ok: false,
      eventCount: events.length,
      mainThread: null,
      bucketsMs: { ...emptyBreakdown },
      taskOverheadMs: 0,
      busyTotalMs: 0,
      layoutEvents: 0,
      recalcStyleEvents: 0,
      paintEvents: 0,
      gcEvents: 0,
      gcTotalMs: 0,
      forcedReflow: { count: 0, totalMs: 0, maxMs: 0, topStacks: [] },
      longTasks: { count: 0, totalBlockingMs: 0, maxTaskMs: 0, topTasks: [] }
    }
  }

  const spans = buildThreadSpans(events, mainThread)
  const minTs = spans.length > 0 ? spans[0].start : 0

  const bucketSelfUs = {
    script: 0,
    recalcStyle: 0,
    layout: 0,
    paint: 0,
    composite: 0,
    gc: 0,
    other: 0
  }
  let taskOverheadUs = 0
  let layoutEvents = 0
  let recalcStyleEvents = 0
  let paintEvents = 0
  let gcEvents = 0
  let gcTotalUs = 0

  const forcedReflowMap = new Map()
  let forcedReflowCount = 0
  let forcedReflowTotalUs = 0
  let forcedReflowMaxUs = 0

  const topLevelTasks = []
  const stack = [] // { span, childUs, inJs, taskRef }

  const closeTop = () => {
    const node = stack.pop()
    const selfUs = Math.max(0, node.span.dur - node.childUs)

    // 将本事件总时长计入父节点的 childUs（避免父子重叠重复计算）
    if (stack.length > 0) {
      stack[stack.length - 1].childUs += node.span.dur
    }

    if (node.span.bucket === 'taskContainer') {
      taskOverheadUs += selfUs
    } else {
      bucketSelfUs[node.span.bucket] = (bucketSelfUs[node.span.bucket] || 0) + selfUs
      if (node.taskRef) {
        node.taskRef.breakdownUs[node.span.bucket] = (node.taskRef.breakdownUs[node.span.bucket] || 0) + selfUs
      }
    }
  }

  for (const span of spans) {
    // 弹出已结束的祖先事件
    while (stack.length > 0 && stack[stack.length - 1].span.end <= span.start) {
      closeTop()
    }

    // 处理边界轻微越界的异常区间：把子区间 end 夹紧到当前栈顶 end
    const parent = stack.length > 0 ? stack[stack.length - 1] : null
    const clampedEnd = parent ? Math.min(span.end, parent.span.end) : span.end
    const clampedDur = Math.max(0, clampedEnd - span.start)
    if (clampedDur <= 0) continue
    const adjSpan = clampedEnd === span.end ? span : { ...span, end: clampedEnd, dur: clampedDur }

    // 记录事件计数
    if (adjSpan.name === 'Layout') layoutEvents += 1
    else if (adjSpan.name === 'UpdateLayoutTree' || adjSpan.name === 'RecalculateStyles') recalcStyleEvents += 1
    else if (adjSpan.bucket === 'paint') paintEvents += 1
    else if (adjSpan.bucket === 'gc') {
      gcEvents += 1
      gcTotalUs += adjSpan.dur
    }

    const parentInJs = parent ? parent.inJs : false
    const isJsNow = parentInJs || JS_EXECUTION_NAMES.has(adjSpan.name)

    // 强制同步布局检测：存在 JS 调用栈或发生在 JS 执行区间内
    if (adjSpan.name === 'Layout' || adjSpan.name === 'UpdateLayoutTree') {
      const hasStackTrace = Array.isArray(adjSpan.args?.beginData?.stackTrace) && adjSpan.args.beginData.stackTrace.length > 0
      if (hasStackTrace || parentInJs) {
        forcedReflowCount += 1
        forcedReflowTotalUs += adjSpan.dur
        if (adjSpan.dur > forcedReflowMaxUs) forcedReflowMaxUs = adjSpan.dur
        const key = formatReflowTopFrame(adjSpan)
        const rec = forcedReflowMap.get(key) || { stack: key, count: 0, totalUs: 0, maxUs: 0 }
        rec.count += 1
        rec.totalUs += adjSpan.dur
        if (adjSpan.dur > rec.maxUs) rec.maxUs = adjSpan.dur
        forcedReflowMap.set(key, rec)
      }
    }

    let taskRef = parent ? parent.taskRef : null
    if (adjSpan.bucket === 'taskContainer' && !taskRef) {
      taskRef = {
        startOffsetUs: Math.max(0, adjSpan.start - minTs),
        durUs: adjSpan.dur,
        breakdownUs: {
          script: 0,
          recalcStyle: 0,
          layout: 0,
          paint: 0,
          composite: 0,
          gc: 0,
          other: 0
        }
      }
      topLevelTasks.push(taskRef)
    }

    stack.push({ span: adjSpan, childUs: 0, inJs: isJsNow, taskRef })
  }

  while (stack.length > 0) {
    closeTop()
  }

  const bucketsMs = {
    script: usToMs(bucketSelfUs.script),
    recalcStyle: usToMs(bucketSelfUs.recalcStyle),
    layout: usToMs(bucketSelfUs.layout),
    paint: usToMs(bucketSelfUs.paint),
    composite: usToMs(bucketSelfUs.composite),
    gc: usToMs(bucketSelfUs.gc),
    other: usToMs(bucketSelfUs.other)
  }
  const busyTotalUs = Object.values(bucketSelfUs).reduce((a, b) => a + b, 0)

  const topStacks = Array.from(forcedReflowMap.values())
    .sort((a, b) => b.totalUs - a.totalUs)
    .slice(0, 5)
    .map((x) => ({
      stack: x.stack,
      count: x.count,
      totalMs: usToMs(x.totalUs),
      maxMs: usToMs(x.maxUs)
    }))

  const longTaskList = topLevelTasks.filter((t) => t.durUs >= 50_000)
  const totalBlockingUs = longTaskList.reduce((acc, t) => acc + Math.max(0, t.durUs - 50_000), 0)
  const maxTaskUs = topLevelTasks.reduce((m, t) => Math.max(m, t.durUs), 0)

  const topTasks = [...topLevelTasks]
    .sort((a, b) => b.durUs - a.durUs)
    .slice(0, 5)
    .map((t) => ({
      durationMs: usToMs(t.durUs),
      startOffsetMs: usToMs(t.startOffsetUs),
      breakdown: {
        script: usToMs(t.breakdownUs.script),
        recalcStyle: usToMs(t.breakdownUs.recalcStyle),
        layout: usToMs(t.breakdownUs.layout),
        paint: usToMs(t.breakdownUs.paint),
        composite: usToMs(t.breakdownUs.composite),
        gc: usToMs(t.breakdownUs.gc)
      }
    }))

  return {
    ok: true,
    eventCount: events.length,
    spanCount: spans.length,
    mainThread,
    bucketsMs,
    taskOverheadMs: usToMs(taskOverheadUs),
    busyTotalMs: usToMs(busyTotalUs),
    layoutEvents,
    recalcStyleEvents,
    paintEvents,
    gcEvents,
    gcTotalMs: usToMs(gcTotalUs),
    forcedReflow: {
      count: forcedReflowCount,
      totalMs: usToMs(forcedReflowTotalUs),
      maxMs: usToMs(forcedReflowMaxUs),
      topStacks
    },
    longTasks: {
      count: longTaskList.length,
      totalBlockingMs: usToMs(totalBlockingUs),
      maxTaskMs: usToMs(maxTaskUs),
      topTasks
    }
  }
}

const META_FUNCTION_NAMES = new Set(['(root)', '(idle)', '(program)'])

/**
 * 解析 V8 CPU Profile（CDP Profiler.stop 产物）。
 * @param {{ nodes?: Array<any>, samples?: Array<number>, timeDeltas?: Array<number> } | null} profile
 */
export function analyzeCpuProfile(profile) {
  const actual = profile?.profile || profile
  if (!actual || !Array.isArray(actual.nodes) || !Array.isArray(actual.samples)) {
    return { ok: false, totalActiveMs: 0, gcMs: 0, topSelf: [], topTotal: [] }
  }

  const nodeMap = new Map()
  const parentMap = new Map()
  for (const node of actual.nodes) {
    nodeMap.set(node.id, node)
    if (Array.isArray(node.children)) {
      for (const childId of node.children) {
        parentMap.set(childId, node.id)
      }
    }
  }

  const samples = actual.samples
  const deltas = Array.isArray(actual.timeDeltas) ? actual.timeDeltas : []
  const selfByNode = new Map()
  const totalByNode = new Map()
  let gcUs = 0
  let totalActiveUs = 0

  for (let i = 0; i < samples.length; i++) {
    const nodeId = samples[i]
    const rawDelta = Number(deltas[i]) || 0
    if (rawDelta <= 0) continue

    const leaf = nodeMap.get(nodeId)
    if (!leaf) continue
    const leafName = leaf.callFrame?.functionName || ''

    if (leafName === '(idle)') continue
    if (leafName === '(garbage collector)') {
      gcUs += rawDelta
      totalActiveUs += rawDelta
      continue
    }

    if (!META_FUNCTION_NAMES.has(leafName)) {
      totalActiveUs += rawDelta
      selfByNode.set(nodeId, (selfByNode.get(nodeId) || 0) + rawDelta)
    }

    // 沿父链去重累加 totalUs
    const seen = new Set()
    let cur = nodeId
    while (cur !== undefined && !seen.has(cur)) {
      seen.add(cur)
      const n = nodeMap.get(cur)
      const fn = n?.callFrame?.functionName || ''
      if (n && !META_FUNCTION_NAMES.has(fn) && fn !== '(garbage collector)') {
        totalByNode.set(cur, (totalByNode.get(cur) || 0) + rawDelta)
      }
      cur = parentMap.get(cur)
    }
  }

  // 按 functionName + url + lineNumber 聚合
  const agg = new Map()
  const ensureAgg = (nodeId) => {
    const n = nodeMap.get(nodeId)
    const cf = n?.callFrame || {}
    const functionName = cf.functionName || '(anonymous)'
    const shortUrl = shortenSourceUrl(cf.url || '')
    const lineNumber = typeof cf.lineNumber === 'number' && cf.lineNumber >= 0 ? cf.lineNumber + 1 : 0
    const key = `${functionName}|${shortUrl}|${lineNumber}`
    let rec = agg.get(key)
    if (!rec) {
      rec = {
        functionName,
        url: shortUrl || '(native)',
        lineNumber,
        selfUs: 0,
        totalUs: 0
      }
      agg.set(key, rec)
    }
    return rec
  }

  for (const [nodeId, us] of selfByNode.entries()) {
    ensureAgg(nodeId).selfUs += us
  }
  for (const [nodeId, us] of totalByNode.entries()) {
    ensureAgg(nodeId).totalUs += us
  }

  const all = Array.from(agg.values())
  const toRow = (x) => ({
    functionName: x.functionName,
    url: x.url,
    lineNumber: x.lineNumber,
    selfMs: usToMs(x.selfUs),
    totalMs: usToMs(x.totalUs)
  })

  return {
    ok: true,
    sampleCount: samples.length,
    totalActiveMs: usToMs(totalActiveUs),
    gcMs: usToMs(gcUs),
    topSelf: [...all].sort((a, b) => b.selfUs - a.selfUs).slice(0, 10).map(toRow),
    topTotal: [...all].sort((a, b) => b.totalUs - a.totalUs).slice(0, 10).map(toRow)
  }
}

/**
 * 基于 Trace / CPU Profile / 运行时探针 / Performance.getMetrics / IPC 账单生成中文归因与严重度评分。
 */
export function summarizeAttribution(traceReport, cpuReport, probeReport, perfDelta, ipcReport) {
  const reasons = []
  let score = 0

  const frames = probeReport?.frames || {}
  const loaf = probeReport?.loaf || {}
  const inp = probeReport?.inp || {}
  const buckets = traceReport?.bucketsMs || {}
  const busy = Number(traceReport?.busyTotalMs) || 0
  const reflow = traceReport?.forcedReflow || { count: 0, totalMs: 0, maxMs: 0, topStacks: [] }
  const longTasks = traceReport?.longTasks || { count: 0, totalBlockingMs: 0, maxTaskMs: 0 }
  const ipc = ipcReport || probeReport?.ipc || { totalCalls: 0, totalMs: 0, maxMs: 0, byCommandTop10: [], stormCommands: [] }

  // 1. 帧率与长帧惩罚
  const maxFrame = Number(frames.maxMs) || 0
  const p95Frame = Number(frames.p95Ms) || 0
  const severeHitches = Number(frames.severeHitches) || 0
  if (maxFrame >= 100) score += 28
  else if (maxFrame >= 50) score += 20
  else if (maxFrame >= 33.3) score += 12
  else if (maxFrame >= 20) score += 5

  if (p95Frame >= 33.3) score += 16
  else if (p95Frame >= 18.5) score += 9
  else if (p95Frame >= 10.5) score += 3

  score += Math.min(14, severeHitches * 2.5)

  // 2. Long Task & LoAF 惩罚
  const maxLoaf = Math.max(Number(loaf.maxMs) || 0, Number(longTasks.maxTaskMs) || 0)
  const totalBlock = Math.max(Number(loaf.totalBlockingMs) || 0, Number(longTasks.totalBlockingMs) || 0)
  if (totalBlock >= 250) score += 22
  else if (totalBlock >= 100) score += 15
  else if (totalBlock >= 40) score += 8
  else if (maxLoaf >= 50) score += 5

  // 3. Forced Reflow 规则
  if (reflow.count >= 5 || reflow.totalMs >= 25) {
    score += Math.min(16, reflow.totalMs >= 50 ? 16 : 8)
    const hot = reflow.topStacks?.[0]?.stack || '未知调用点'
    reasons.push(`强制同步布局回流：触发 ${reflow.count} 次（共 ${reflow.totalMs}ms，单次峰值 ${reflow.maxMs}ms），热点在 ${hot}`)
  }

  // 4. 脚本热点规则
  const scriptMs = Math.max(Number(buckets.script) || 0, Number(perfDelta?.ScriptDurationMs) || 0)
  const scriptShare = busy > 0 ? Math.round((Number(buckets.script) || 0) / busy * 100) : 0
  if (scriptMs >= 120 || (busy >= 80 && scriptShare >= 55)) {
    const hotFn = cpuReport?.topSelf?.[0]
    const fnDesc = hotFn ? `，热点函数 ${hotFn.functionName}（${hotFn.selfMs}ms @ ${hotFn.url}${hotFn.lineNumber ? ':' + hotFn.lineNumber : ''}）` : ''
    reasons.push(`主线程 JS 脚本过重：${round2(scriptMs)}ms${busy > 0 ? `（占忙碌时间 ${scriptShare}%）` : ''}${fnDesc}`)
  }

  // 5. 样式重算与布局规则
  const recalcMs = Math.max(Number(buckets.recalcStyle) || 0, Number(perfDelta?.RecalcStyleDurationMs) || 0)
  const recalcCount = Math.max(Number(traceReport?.recalcStyleEvents) || 0, Number(perfDelta?.RecalcStyleCount) || 0)
  if (recalcMs >= 40 || recalcCount >= 40) {
    reasons.push(`样式重算偏高：${round2(recalcMs)}ms / ${recalcCount} 次，疑似改动宽作用域 class 或继承 CSS 变量`)
  }

  const layoutMs = Math.max(Number(buckets.layout) || 0, Number(perfDelta?.LayoutDurationMs) || 0)
  const layoutCount = Math.max(Number(traceReport?.layoutEvents) || 0, Number(perfDelta?.LayoutCount) || 0)
  if (layoutMs >= 40 && reflow.count < 5) {
    reasons.push(`布局计算耗时偏高：${round2(layoutMs)}ms / ${layoutCount} 次，需检查动画是否触碰布局属性`)
  }

  // 6. GC 规则
  const gcMs = Math.max(Number(buckets.gc) || 0, Number(cpuReport?.gcMs) || 0)
  if (gcMs >= 35) {
    score += 5
    reasons.push(`GC 垃圾回收频繁：共 ${round2(gcMs)}ms，需排查大对象拷贝或循环内分配`)
  }

  // 7. 交互响应延迟 INP
  const maxInp = Number(inp.maxEventMs) || 0
  if (maxInp >= 100) {
    score += 8
    const ev = inp.worstEvents?.[0]
    reasons.push(`交互响应延迟偏高：峰值 ${maxInp}ms${ev ? `（${ev.name} -> ${ev.target}）` : ''}`)
  }

  // 8. IPC 账单
  const storm = ipc.stormCommands || []
  if (ipc.totalMs >= 150 || storm.length > 0 || ipc.totalCalls >= 50) {
    score += Math.min(10, storm.length * 4 + (ipc.totalMs >= 300 ? 6 : 2))
    const topCmd = ipc.byCommandTop10?.[0]
    const cmdDesc = topCmd ? `，热点命令 ${topCmd.cmd}（${topCmd.count} 次 / ${topCmd.totalMs}ms）` : ''
    reasons.push(`单次动作触发高频/慢速 IPC：${ipc.totalCalls} 次 / ${round2(ipc.totalMs)}ms${cmdDesc}`)
  }

  // 9. DOM 抖动 / 严重掉帧兜底
  if (reasons.length === 0) {
    if (severeHitches > 0 || maxLoaf >= 50) {
      reasons.push(`出现轻微主线程停顿：最大帧 ${maxFrame}ms，LoAF 峰值 ${maxLoaf}ms（${severeHitches} 次 >33.3ms）`)
    } else if (Number(probeReport?.mutations?.total) >= 180) {
      const topMut = probeReport.mutations.topTargets?.[0]
      reasons.push(`DOM 变更较多（${probeReport.mutations.total} 次）${topMut ? `，热点 ${topMut.target}(${topMut.count})` : ''}`)
    } else {
      reasons.push('运行平稳，未发现明显阻塞或异常回流')
    }
  }

  const finalScore = Math.min(100, Math.round(score))
  let severity = 'OK'
  if (finalScore >= 60 || maxFrame >= 120 || totalBlock >= 250) severity = 'CRITICAL'
  else if (finalScore >= 35 || maxFrame >= 50 || totalBlock >= 100) severity = 'HIGH'
  else if (finalScore >= 15 || severeHitches > 0 || reflow.count >= 5) severity = 'MEDIUM'

  return {
    severity,
    score: finalScore,
    reasons: reasons.slice(0, 3)
  }
}

/**
 * 按命令行参数将实机进程树中的成员归类为可读角色（host / browser / renderer / gpu-process / utility/<SubType> / crashpad-handler）。
 * @param {string} commandLine
 * @param {boolean} isHost
 * @returns {string}
 */
export function classifyWebViewProcessRole(commandLine, isHost = false) {
  if (isHost) return 'host'
  const cmd = String(commandLine || '')
  const typeMatch = /--type=([^\s"]+)/i.exec(cmd)
  const rawType = typeMatch ? typeMatch[1].trim() : 'browser'
  if (rawType.toLowerCase() === 'utility') {
    const subMatch = /--utility-sub-type=([^\s"]+)/i.exec(cmd)
    if (subMatch && subMatch[1]) {
      const full = subMatch[1].trim()
      const parts = full.split('.')
      const shortName = parts[parts.length - 1] || full
      return `utility/${shortName}`
    }
  }
  return rawType || 'browser'
}

/**
 * 统一评估多轮切换内存与 DOM 疲劳趋势（无头 P10 与实机 D08 共用）。
 * 以第 1 轮（首轮全页预热后）为基线对比最后一轮，避免将第 0→1 轮冷启动懒挂载误报为内存泄漏。
 * @param {Array<{ round: number, jsHeapMb: number, nodes: number, listeners: number }>} samples
 */
export function evaluateFatigueTrend(samples) {
  const list = Array.isArray(samples) ? samples : []
  const cold = list[0] || null
  const first = list[1] || list[0] || null
  const last = list[list.length - 1] || null
  const heapGrowthMb = first && last ? round2(last.jsHeapMb - first.jsHeapMb) : 0
  const nodesGrowth = first && last ? Math.round(last.nodes - first.nodes) : 0
  const listenersGrowth = first && last ? Math.round(last.listeners - first.listeners) : 0
  const leakSuspected = heapGrowthMb >= 6 || nodesGrowth >= 120 || listenersGrowth >= 40
  const coldMountDelta = cold && first && first !== cold
    ? {
        heapMb: round2(first.jsHeapMb - cold.jsHeapMb),
        nodes: Math.round(first.nodes - cold.nodes),
        listeners: Math.round(first.listeners - cold.listeners)
      }
    : null
  return {
    samples: list,
    baselineRound: first ? first.round : 0,
    endRound: last ? last.round : 0,
    heapGrowthMb,
    nodesGrowth,
    listenersGrowth,
    coldMountDelta,
    leakSuspected
  }
}

/* ---------------- 离线 CLI 入口 ---------------- */
const isMainModule = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMainModule) {
  const tracePath = process.argv[2]
  const profilePath = process.argv[3]
  if (!tracePath) {
    console.error('用法: node scripts/lib/perfTraceAnalyzer.mjs <trace.json> [profile.json]')
    process.exit(1)
  }
  const rawTrace = JSON.parse(fs.readFileSync(tracePath, 'utf8'))
  const traceReport = analyzeChromeTrace(rawTrace)
  const cpuReport = profilePath && fs.existsSync(profilePath)
    ? analyzeCpuProfile(JSON.parse(fs.readFileSync(profilePath, 'utf8')))
    : { ok: false, totalActiveMs: 0, gcMs: 0, topSelf: [], topTotal: [] }
  const summary = summarizeAttribution(traceReport, cpuReport, null, null, null)
  console.log(JSON.stringify({ summary, trace: traceReport, cpu: cpuReport }, null, 2))
}
