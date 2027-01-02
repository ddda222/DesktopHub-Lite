/**
 * DesktopHub-Lite 一键性能扫描 & Trace 自动归因主引擎（scripts/perf-audit.mjs）。
 *
 * 支持双模式：
 * 1. 无头高压快速扫（默认）：`pnpm run perf:audit`
 *    - 复用本机 Edge/Chrome + 4x CPU Throttling + 高压大数据夹具；
 *    - 串行跑完 10 大高频场景矩阵，逐场景抓取 Chrome Trace + V8 CPU Profile + LoAF + INP + rAF + IPC + 内存趋势；
 *    - 自动解析归因并排出最卡 Top 10 红榜。
 * 2. 实机 WebView2 真实后端剖析：`node scripts/perf-audit.mjs --mode=desktop --port=<CDP端口> [--pid=<EXE_PID>]`
 *    - 直连真实 WebView2 CDP 端口，量化真实 Rust IPC 耗时、WebView2 渲染管线与静息 CPU/内存。
 *
 * 零 C 盘写入：在动态导入 playwright-core 之前把 TEMP/TMP/TMPDIR 与浏览器缓存重定向到 D:\codex\DesktopHub-work\temp。
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

// 必须在 import('playwright-core') 之前重定向临时目录，杜绝写入 C 盘
const WORK_ROOT = 'D:\\codex\\DesktopHub-work'
const WORK_TEMP_DIR = path.join(WORK_ROOT, 'temp', `perf-audit-${process.pid}`)
const BROWSER_CACHE_DIR = path.join(WORK_TEMP_DIR, 'cache')
const BROWSER_CRASH_DIR = path.join(WORK_TEMP_DIR, 'crash')
const BROWSER_DL_DIR = path.join(WORK_TEMP_DIR, 'downloads')
fs.mkdirSync(BROWSER_CACHE_DIR, { recursive: true })
fs.mkdirSync(BROWSER_CRASH_DIR, { recursive: true })
fs.mkdirSync(BROWSER_DL_DIR, { recursive: true })
process.env.TEMP = WORK_TEMP_DIR
process.env.TMP = WORK_TEMP_DIR
process.env.TMPDIR = WORK_TEMP_DIR
process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(WORK_ROOT, 'cache', 'pw-browsers')

const { startAppServer } = await import('./lib/staticDistServer.mjs')
const { buildTauriMockInitScript } = await import('./lib/tauriMockBridge.mjs')
const { createStressFixtures } = await import('./lib/perfStressFixtures.mjs')
const { PERF_PROBE_INIT_SCRIPT } = await import('./lib/perfProbeRuntime.mjs')
const {
  analyzeChromeTrace,
  analyzeCpuProfile,
  classifyWebViewProcessRole,
  evaluateFatigueTrend,
  summarizeAttribution
} = await import('./lib/perfTraceAnalyzer.mjs')

const ALL_PAGES = [
  'applications',
  'notifications',
  'clipboard',
  'translation',
  'audio',
  'pack',
  'routing',
  'sticky',
  'expenses'
]

const PAGE_LABELS = {
  applications: '应用',
  notifications: '通知',
  clipboard: '剪贴板',
  translation: '翻译',
  audio: '音频',
  pack: '控制台',
  routing: '分流',
  sticky: '便签',
  expenses: '消费'
}

const TRACE_CATEGORIES = [
  'devtools.timeline',
  'blink.user_timing',
  'disabled-by-default-devtools.timeline',
  'v8.execute'
].join(',')

const MAX_TRACE_BYTES = 50 * 1024 * 1024
const TRACE_COMPLETE_TIMEOUT_MS = 12_000

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function round2(n) {
  const v = Number(n)
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0
}

function makeDateStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return {
    dateDir: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
    timeDir: `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`,
    timeText: `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }
}

function findLocalBrowserExecutable() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ]
  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }
  return null
}

function parseArgs(argv) {
  const opts = {
    mode: 'headless',
    cpuThrottle: null,
    dataScale: 'heavy',
    dataMode: '',
    exePath: '',
    scenarios: null,
    port: 0,
    pid: 0,
    reportDir: '',
    saveTraces: false,
    compare: '',
    useVite: false,
    failOn: '',
    keepTemp: false
  }
  for (const arg of argv) {
    if (arg.startsWith('--mode=')) opts.mode = arg.slice(7).trim().toLowerCase()
    else if (arg.startsWith('--cpu-throttle=')) opts.cpuThrottle = Math.max(1, Number(arg.slice(15)) || 1)
    else if (arg.startsWith('--data-scale=')) opts.dataScale = arg.slice(13).trim().toLowerCase()
    else if (arg.startsWith('--data-mode=')) opts.dataMode = arg.slice(12).trim().toLowerCase()
    else if (arg.startsWith('--exe-path=')) opts.exePath = arg.slice(11).trim()
    else if (arg.startsWith('--scenarios=')) {
      const raw = arg.slice(12).trim()
      if (raw && raw.toLowerCase() !== 'all') {
        opts.scenarios = raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
      }
    } else if (arg.startsWith('--port=')) opts.port = Number(arg.slice(7)) || 0
    else if (arg.startsWith('--pid=')) opts.pid = Number(arg.slice(6)) || 0
    else if (arg.startsWith('--report-dir=')) opts.reportDir = arg.slice(13).trim()
    else if (arg === '--save-traces') opts.saveTraces = true
    else if (arg.startsWith('--compare=')) opts.compare = arg.slice(10).trim()
    else if (arg === '--vite') opts.useVite = true
    else if (arg.startsWith('--fail-on=')) opts.failOn = arg.slice(10).trim().toUpperCase()
    else if (arg === '--keep-temp') opts.keepTemp = true
  }
  if (opts.cpuThrottle === null) {
    opts.cpuThrottle = opts.mode === 'headless' ? 4 : 1
  }
  return opts
}

/** 采集被测版本元信息（Git 提交、前端 dist 与实机 exe 修改时间） */
async function collectVersionInfo(opts) {
  let gitCommit = 'unknown'
  try {
    const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%h %s'], { timeout: 4000 })
    gitCommit = stdout.trim() || 'unknown'
  } catch {}
  const readMtime = (p) => {
    try {
      if (!p || !fs.existsSync(p)) return ''
      return fs.statSync(p).mtime.toLocaleString('zh-CN', { hour12: false })
    } catch {
      return ''
    }
  }
  const distIndex = path.join(process.env.HUB_LITE_OUT_DIR || path.join(WORK_ROOT, 'desktophub-lite-dist'), 'index.html')
  return {
    gitCommit,
    distIndexPath: distIndex,
    distBuildTime: readMtime(distIndex),
    exePath: opts.exePath || '',
    exeBuildTime: opts.exePath ? readMtime(opts.exePath) : '',
    dataMode: opts.dataMode || (opts.mode === 'headless' ? opts.dataScale : 'real')
  }
}

function shouldRunScenario(opts, id) {
  if (!opts.scenarios || opts.scenarios.length === 0) return true
  const upper = id.toUpperCase()
  return opts.scenarios.some((prefix) => upper === prefix || upper.startsWith(prefix))
}

/* ---------------- 统一 CDP 适配器（兼容 Playwright CDPSession 与原生 WebSocket） ---------------- */

class PlaywrightCdpAdapter {
  constructor(session) {
    this.session = session
    this.listeners = new Map()
  }
  send(method, params = {}) {
    return this.session.send(method, params)
  }
  on(event, handler) {
    this.session.on(event, handler)
  }
  off(event, handler) {
    if (typeof this.session.off === 'function') this.session.off(event, handler)
  }
  async detach() {
    try { await this.session.detach() } catch {}
  }
}

class NativeWebSocketCdpSession {
  constructor(target) {
    this.target = target
    this.ws = null
    this.seq = 0
    this.pending = new Map()
    this.listeners = new Map()
  }
  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.target.webSocketDebuggerUrl)
      this.ws = ws
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 6000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() })
      ws.addEventListener('error', (err) => { clearTimeout(timer); reject(new Error(`CDP WebSocket 错误: ${err.message || 'unknown'}`)) })
      ws.addEventListener('message', (ev) => {
        try {
          const msg = JSON.parse(String(ev.data))
          if (msg.id) {
            const p = this.pending.get(msg.id)
            if (p) {
              this.pending.delete(msg.id)
              if (msg.error) p.reject(new Error(msg.error.message || JSON.stringify(msg.error)))
              else p.resolve(msg.result)
            }
            return
          }
          if (msg.method) {
            const set = this.listeners.get(msg.method)
            if (set) {
              for (const fn of [...set]) {
                try { fn(msg.params || {}) } catch {}
              }
            }
          }
        } catch {}
      })
      ws.addEventListener('close', () => {
        for (const [, p] of this.pending) p.reject(new Error('CDP 会话已关闭'))
        this.pending.clear()
      })
    })
    await this.send('Runtime.enable')
    return this
  }
  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set())
    this.listeners.get(method).add(handler)
  }
  off(method, handler) {
    this.listeners.get(method)?.delete(handler)
  }
  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket 未连接'))
    }
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }
  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
    if (res.exceptionDetails) {
      const ex = res.exceptionDetails.exception
      const detail = ex?.description || (ex?.value !== undefined ? String(ex.value) : '') || res.exceptionDetails.text || '页面脚本异常'
      throw new Error(detail)
    }
    return res.result?.value
  }
  async detach() {
    try { this.ws?.close() } catch {}
  }
}

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`)
  return res.json()
}

async function findDesktopBarSession(port, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  const opened = []
  while (Date.now() < deadline) {
    try {
      const list = await listCdpTargets(port)
      for (const t of list) {
        if (t.type !== 'page' || !t.webSocketDebuggerUrl) continue
        const s = new NativeWebSocketCdpSession(t)
        try {
          await s.connect()
          const label = await s.eval(`(() => {
            try { return String(window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label || '') } catch { return '' }
          })()`, false)
          if (label === 'bar') {
            for (const other of opened) await other.detach()
            return s
          }
          opened.push(s)
        } catch (err) {
          lastErr = err
          await s.detach()
        }
      }
      for (const other of opened.splice(0)) await other.detach()
    } catch (err) {
      lastErr = err
    }
    await sleep(250)
  }
  throw new Error(`等待实机 WebView2 bar 窗口 CDP 超时 (port=${port}): ${lastErr?.message || '未发现 bar 窗口'}`)
}

/* ---------------- 通用 Trace / Profile 采集封装 ---------------- */

function metricsArrayToMap(metricsList) {
  const out = {}
  for (const m of metricsList || []) {
    if (m && typeof m.name === 'string') out[m.name] = Number(m.value) || 0
  }
  return out
}

function diffPerfMetrics(pm0, pm1) {
  if (!pm0 || !pm1) return {}
  const secDeltaMs = (k) => round2(((pm1[k] || 0) - (pm0[k] || 0)) * 1000)
  const numDelta = (k) => Math.round((pm1[k] || 0) - (pm0[k] || 0))
  return {
    LayoutDurationMs: secDeltaMs('LayoutDuration'),
    RecalcStyleDurationMs: secDeltaMs('RecalcStyleDuration'),
    ScriptDurationMs: secDeltaMs('ScriptDuration'),
    TaskDurationMs: secDeltaMs('TaskDuration'),
    LayoutCount: numDelta('LayoutCount'),
    RecalcStyleCount: numDelta('RecalcStyleCount'),
    NodesEnd: Math.round(pm1.Nodes || 0),
    NodesDelta: numDelta('Nodes'),
    ListenersEnd: Math.round(pm1.JSEventListeners || 0),
    ListenersDelta: numDelta('JSEventListeners'),
    JSHeapUsedMbEnd: round2((pm1.JSHeapUsedSize || 0) / (1024 * 1024)),
    JSHeapUsedMbDelta: round2(((pm1.JSHeapUsedSize || 0) - (pm0.JSHeapUsedSize || 0)) / (1024 * 1024))
  }
}

async function readTraceStream(cdp, streamHandle) {
  let bytes = 0
  const chunks = []
  let truncated = false
  while (true) {
    const res = await cdp.send('IO.read', { handle: streamHandle }).catch(() => null)
    if (!res) break
    const data = res.data || ''
    bytes += Buffer.byteLength(data, 'utf8')
    if (bytes > MAX_TRACE_BYTES) {
      truncated = true
      break
    }
    chunks.push(data)
    if (res.eof) break
  }
  try { await cdp.send('IO.close', { handle: streamHandle }) } catch {}
  return { text: chunks.join(''), bytes, truncated }
}

/**
 * 串行采集单个场景的全维度性能数据。
 */
async function measureScenario(cdp, pageEval, meta, actionFn, options = {}) {
  const enableTrace = options.enableTrace !== false
  const observeMutations = options.observeMutations !== false
  const traceWarnings = []

  await cdp.send('Performance.enable').catch(() => {})
  if (enableTrace) {
    await cdp.send('Profiler.enable').catch(() => {})
    await cdp.send('Profiler.setSamplingInterval', { interval: 200 }).catch(() => {})
    await cdp.send('Profiler.start').catch((err) => traceWarnings.push(`Profiler.start 失败: ${err.message}`))
    try {
      await cdp.send('Tracing.start', {
        categories: TRACE_CATEGORIES,
        transferMode: 'ReturnAsStream'
      })
    } catch (err) {
      traceWarnings.push(`Tracing.start 失败: ${err.message}`)
    }
  }

  let pm0 = null
  try {
    const r0 = await cdp.send('Performance.getMetrics')
    pm0 = metricsArrayToMap(r0?.metrics)
  } catch {}

  let actionMeta = null
  let actionError = null

  await pageEval(`window.__PERF_AUDIT__.start(${JSON.stringify(meta.id)}, { observeMutations: ${observeMutations} })`)
  const wallStart = Date.now()
  try {
    actionMeta = await actionFn()
  } catch (err) {
    actionError = err instanceof Error ? err.message : String(err)
  }
  const wallMs = Date.now() - wallStart
  const probe = await pageEval(`window.__PERF_AUDIT__.stop()`).catch(() => null)

  let pm1 = null
  try {
    const r1 = await cdp.send('Performance.getMetrics')
    pm1 = metricsArrayToMap(r1?.metrics)
  } catch {}
  const perfDelta = diffPerfMetrics(pm0, pm1)

  let rawProfile = null
  let rawTraceText = ''
  let traceBytes = 0
  let traceReport = {
    ok: false, eventCount: 0, spanCount: 0,
    bucketsMs: { script: 0, recalcStyle: 0, layout: 0, paint: 0, composite: 0, gc: 0, other: 0 },
    taskOverheadMs: 0, busyTotalMs: 0, layoutEvents: 0, recalcStyleEvents: 0, paintEvents: 0,
    gcEvents: 0, gcTotalMs: 0,
    forcedReflow: { count: 0, totalMs: 0, maxMs: 0, topStacks: [] },
    longTasks: { count: 0, totalBlockingMs: 0, maxTaskMs: 0, topTasks: [] }
  }
  let cpuReport = { ok: false, totalActiveMs: 0, gcMs: 0, topSelf: [], topTotal: [] }

  if (enableTrace) {
    // 停止 CPU Profile
    try {
      const profRes = await cdp.send('Profiler.stop')
      rawProfile = profRes?.profile || profRes
      cpuReport = analyzeCpuProfile(rawProfile)
    } catch (err) {
      traceWarnings.push(`Profiler.stop 失败: ${err.message}`)
    }

    // 必须在 Tracing.end() 之前注册监听，避免事件先到导致死等超时
    let traceCompleteHandler = null
    const completePromise = new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), TRACE_COMPLETE_TIMEOUT_MS)
      traceCompleteHandler = (params) => {
        clearTimeout(timer)
        resolve(params || null)
      }
      cdp.on('Tracing.tracingComplete', traceCompleteHandler)
    })

    try {
      await cdp.send('Tracing.end')
      const completeParams = await completePromise
      const stream = completeParams?.stream
      if (stream) {
        const readRes = await readTraceStream(cdp, stream)
        rawTraceText = readRes.text
        traceBytes = readRes.bytes
        if (readRes.truncated) {
          traceWarnings.push('Trace 超过 50MB 安全上限，已截断')
        } else if (rawTraceText) {
          const parsed = JSON.parse(rawTraceText)
          traceReport = analyzeChromeTrace(parsed)
        }
      } else {
        traceWarnings.push('未收到 Tracing.tracingComplete 流句柄')
      }
    } catch (err) {
      traceWarnings.push(`Tracing.end/解析失败: ${err.message}`)
    } finally {
      if (traceCompleteHandler) cdp.off('Tracing.tracingComplete', traceCompleteHandler)
    }
  }

  const attribution = summarizeAttribution(traceReport, cpuReport, probe, perfDelta, probe?.ipc)

  return {
    id: meta.id,
    group: meta.group,
    title: meta.title,
    wallMs,
    actionMeta: actionMeta || null,
    actionError,
    traceWarnings,
    traceBytes,
    attribution,
    probe,
    perfDelta,
    trace: traceReport,
    cpu: cpuReport,
    _rawTraceText: rawTraceText,
    _rawProfile: rawProfile
  }
}

async function waitRafs(pageEval, count = 3) {
  await pageEval(`new Promise((resolve) => {
    let i = 0;
    const step = () => { if (++i >= ${count}) resolve(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  })`)
}

/* ---------------- 进程 CPU / 内存采样（实机模式） ---------------- */

async function sampleProcessStats(pid, sampleMs = 3000) {
  if (!pid || pid <= 0) return null
  const psScript = `
    $rootId = ${pid}
    $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
    $byId = @{}
    $childrenMap = @{}
    foreach ($row in $all) {
      $id = [int]$row.ProcessId
      $ppid = [int]$row.ParentProcessId
      $byId[$id] = $row
      if (-not $childrenMap.ContainsKey($ppid)) { $childrenMap[$ppid] = @() }
      $childrenMap[$ppid] += $id
    }
    $treeIds = New-Object System.Collections.Generic.HashSet[int]
    $queue = New-Object System.Collections.Generic.Queue[int]
    [void]$treeIds.Add($rootId)
    $queue.Enqueue($rootId)
    while ($queue.Count -gt 0) {
      $cur = $queue.Dequeue()
      if ($childrenMap.ContainsKey($cur)) {
        foreach ($cid in $childrenMap[$cur]) {
          if ($treeIds.Add($cid)) { $queue.Enqueue($cid) }
        }
      }
    }
    $snap0 = @{}
    foreach ($id in $treeIds) {
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($p) {
        $snap0[$id] = @{ name = $p.ProcessName; cpu = $p.TotalProcessorTime.TotalMilliseconds; ws = $p.WorkingSet64; priv = $p.PrivateMemorySize64 }
      }
    }
    if (-not $snap0.ContainsKey($rootId)) { Write-Output '{}'; exit 0 }
    Start-Sleep -Milliseconds ${sampleMs}
    $cores = [Environment]::ProcessorCount
    $hostCpuMs = 0; $hostWs = 0; $hostPriv = 0
    $wvCpuMs = 0; $wvWs = 0; $wvPriv = 0; $wvCount = 0
    $rows = @()
    foreach ($id in $treeIds) {
      $p = Get-Process -Id $id -ErrorAction SilentlyContinue
      if (-not $p) { continue }
      $dCpu = 0
      if ($snap0.ContainsKey($id)) { $dCpu = [math]::Max(0, $p.TotalProcessorTime.TotalMilliseconds - $snap0[$id].cpu) }
      $cmd = ''
      $ppid = 0
      if ($byId.ContainsKey($id)) {
        $ppid = [int]$byId[$id].ParentProcessId
        if ($byId[$id].CommandLine) { $cmd = [string]$byId[$id].CommandLine }
      }
      if ($id -eq $rootId) {
        $hostCpuMs += $dCpu; $hostWs += $p.WorkingSet64; $hostPriv += $p.PrivateMemorySize64
      } else {
        $wvCount += 1; $wvCpuMs += $dCpu; $wvWs += $p.WorkingSet64; $wvPriv += $p.PrivateMemorySize64
      }
      $rows += @{
        pid = $id
        ppid = $ppid
        name = $p.ProcessName
        commandLine = $cmd
        cpuMs = [math]::Round($dCpu, 2)
        cpuPercentTotal = [math]::Round(($dCpu / ${sampleMs}) * 100 / $cores, 2)
        cpuPercentSingleCore = [math]::Round(($dCpu / ${sampleMs}) * 100, 2)
        workingSetMb = [math]::Round($p.WorkingSet64 / 1MB, 2)
        privateMemoryMb = [math]::Round($p.PrivateMemorySize64 / 1MB, 2)
      }
    }
    $totCpuMs = $hostCpuMs + $wvCpuMs
    $totWs = $hostWs + $wvWs
    $totPriv = $hostPriv + $wvPriv
    $out = @{
      pid = $rootId
      sampleMs = ${sampleMs}
      cores = $cores
      host = @{
        cpuPercentTotal = [math]::Round(($hostCpuMs / ${sampleMs}) * 100 / $cores, 2)
        cpuPercentSingleCore = [math]::Round(($hostCpuMs / ${sampleMs}) * 100, 2)
        workingSetMb = [math]::Round($hostWs / 1MB, 2)
        privateMemoryMb = [math]::Round($hostPriv / 1MB, 2)
      }
      webview = @{
        processCount = $wvCount
        cpuPercentTotal = [math]::Round(($wvCpuMs / ${sampleMs}) * 100 / $cores, 2)
        cpuPercentSingleCore = [math]::Round(($wvCpuMs / ${sampleMs}) * 100, 2)
        workingSetMb = [math]::Round($wvWs / 1MB, 2)
        privateMemoryMb = [math]::Round($wvPriv / 1MB, 2)
      }
      total = @{
        cpuPercentTotal = [math]::Round(($totCpuMs / ${sampleMs}) * 100 / $cores, 2)
        cpuPercentSingleCore = [math]::Round(($totCpuMs / ${sampleMs}) * 100, 2)
        workingSetMb = [math]::Round($totWs / 1MB, 2)
        privateMemoryMb = [math]::Round($totPriv / 1MB, 2)
      }
      cpuPercentTotal = [math]::Round(($totCpuMs / ${sampleMs}) * 100 / $cores, 2)
      workingSetMb = [math]::Round($totWs / 1MB, 2)
      privateMemoryMb = [math]::Round($totPriv / 1MB, 2)
      rawProcesses = $rows
    }
    $out | ConvertTo-Json -Depth 5 -Compress
  `
  try {
    const { stdout } = await execFileAsync('pwsh', ['-NoProfile', '-Command', psScript], { timeout: sampleMs + 8000 })
    const txt = stdout.trim()
    if (!txt) return null
    const parsed = JSON.parse(txt)
    if (!parsed || !parsed.total) return parsed
    const rawList = Array.isArray(parsed.rawProcesses) ? parsed.rawProcesses : []
    const processes = rawList
      .map((row) => ({
        pid: row.pid,
        ppid: row.ppid,
        name: row.name,
        role: classifyWebViewProcessRole(row.commandLine, row.pid === parsed.pid),
        cpuMs: round2(row.cpuMs),
        cpuPercentTotal: round2(row.cpuPercentTotal),
        cpuPercentSingleCore: round2(row.cpuPercentSingleCore),
        workingSetMb: round2(row.workingSetMb),
        privateMemoryMb: round2(row.privateMemoryMb)
      }))
      .sort((a, b) => b.cpuPercentSingleCore - a.cpuPercentSingleCore || b.privateMemoryMb - a.privateMemoryMb)

    const roleMap = new Map()
    for (const p of processes) {
      const agg = roleMap.get(p.role) || {
        role: p.role,
        processCount: 0,
        cpuPercentTotal: 0,
        cpuPercentSingleCore: 0,
        workingSetMb: 0,
        privateMemoryMb: 0
      }
      agg.processCount += 1
      agg.cpuPercentTotal = round2(agg.cpuPercentTotal + p.cpuPercentTotal)
      agg.cpuPercentSingleCore = round2(agg.cpuPercentSingleCore + p.cpuPercentSingleCore)
      agg.workingSetMb = round2(agg.workingSetMb + p.workingSetMb)
      agg.privateMemoryMb = round2(agg.privateMemoryMb + p.privateMemoryMb)
      roleMap.set(p.role, agg)
    }
    const byRole = Array.from(roleMap.values())
      .sort((a, b) => b.cpuPercentSingleCore - a.cpuPercentSingleCore || b.privateMemoryMb - a.privateMemoryMb)

    delete parsed.rawProcesses
    parsed.processes = processes
    parsed.byRole = byRole
    return parsed
  } catch {
    return null
  }
}

/* ---------------- 无头窗口打开辅助 ---------------- */

async function openHeadlessWindow(browser, baseUrl, fixtures, options = {}) {
  const label = options.windowLabel || 'bar'
  const vp = options.viewport || (label === 'settings' ? { width: 788, height: 628 } : label === 'clipboard-popup' ? { width: 420, height: 520 } : { width: 1920, height: 900 })
  const context = await browser.newContext({
    viewport: vp,
    deviceScaleFactor: 1,
    colorScheme: 'dark',
    reducedMotion: 'no-preference'
  })
  const page = await context.newPage()
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  await page.addInitScript(
    buildTauriMockInitScript({
      windowLabel: label,
      fixtures,
      asyncDelayMs: options.asyncDelayMs || 0,
      screenWidth: 1920,
      screenHeight: 1040,
      uiOverrides: options.uiOverrides || null
    })
  )
  await page.addInitScript(PERF_PROBE_INIT_SCRIPT)
  await page.goto(`${baseUrl}/?window=${encodeURIComponent(label)}`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#app > *', { timeout: 12_000 })
  await page.waitForTimeout(options.settleMs ?? 250)
  await page.evaluate(() => {
    window.__PERF_AUDIT__?.installIpcHook?.()
    window.__TAURI_MOCK__?.pushInitialLiveSignals?.()
  })
  await page.waitForTimeout(options.afterSignalMs ?? 220)

  const rawCdp = await context.newCDPSession(page)
  const cdp = new PlaywrightCdpAdapter(rawCdp)
  const pageEval = (expr) => page.evaluate((e) => (0, eval)(e), expr)

  return { context, page, cdp, pageEval, pageErrors }
}

async function applyCpuThrottle(cdp, rate) {
  if (rate > 1) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate }).catch(() => {})
  }
}

async function clickNavPage(page, pageKey) {
  const clicked = await page.evaluate((key) => {
    const btn = document.querySelector(`nav[aria-label="灵动岛功能"] button[data-page="${key}"]`)
    if (btn) { btn.click(); return true }
    return false
  }, pageKey)
  if (!clicked) {
    await page.evaluate((key) => {
      window.__TAURI_MOCK__?.setUiState?.({ islandExpanded: true, islandPage: key })
    }, pageKey)
  }
  return clicked
}

async function dispatchWheelOver(page, selector, steps, deltaY, intervalMs = 28) {
  const box = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    if (r.width < 10 || r.height < 10) return null
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(r.height / 2, 160)) }
  }, selector)
  if (!box) return { ok: false, reason: `未命中容器 ${selector}` }
  await page.mouse.move(box.x, box.y)
  for (let i = 0; i < steps; i++) {
    await page.mouse.wheel(0, deltaY)
    if (intervalMs > 0) await page.waitForTimeout(intervalMs)
  }
  const scrollTop = await page.evaluate((sel) => Math.round(document.querySelector(sel)?.scrollTop ?? -1), selector)
  return { ok: true, box, scrollTop }
}

/* ---------------- 无头高压 10 大场景矩阵 ---------------- */

async function runHeadlessSuite(browser, baseUrl, fixtures, opts) {
  const results = []
  let fatigueTrend = null
  const logDone = (r) => {
    const f = r.probe?.frames || {}
    const sev = r.attribution.severity.padEnd(8)
    const sc = String(r.attribution.score).padStart(3)
    console.log(`  [${sev} ${sc}] ${r.id.padEnd(28)} max=${String(f.maxMs || 0).padStart(6)}ms p95=${String(f.p95Ms || 0).padStart(5)}ms loaf=${String(r.probe?.loaf?.maxMs || 0).padStart(5)}ms reflow=${r.trace.forcedReflow.count} (${r.wallMs}ms)`)
  }

  // 主 bar 窗口（复用同一窗口跑 P01–P07 与 P09–P10，贴近真实常驻运行态）
  const win = await openHeadlessWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    settleMs: 320,
    afterSignalMs: 250,
    uiOverrides: {
      islandExpanded: false,
      islandShape: 'notch',
      islandPage: 'applications',
      theme: 'dark',
      islandReducedMotion: false,
      islandAppearance: {
        scale: 100,
        telemetryMode: 'always',
        telemetryStyle: 'gauge',
        telemetryNet: true,
        telemetryCpu: true,
        telemetryGpu: true,
        telemetryMemory: true,
        telemetryPeripherals: true,
        showAppNames: true,
        showWeather: true,
        showClock: true
      }
    }
  })

  try {
    const { page, cdp, pageEval } = win
    await applyCpuThrottle(cdp, opts.cpuThrottle)

    // P01：展开/收起（应用、剪贴板、消费、分流 4 页，保留真实动画）
    if (shouldRunScenario(opts, 'P01')) {
      for (const pKey of ['applications', 'clipboard', 'expenses', 'routing']) {
        const id = `P01_expand_collapse_${pKey}`
        await page.evaluate((k) => window.__TAURI_MOCK__.setUiState({ islandExpanded: false, islandPage: k }), pKey)
        await page.waitForTimeout(300)
        const res = await measureScenario(cdp, pageEval, {
          id,
          group: 'P01 展开与收起',
          title: `展开/收起 · ${PAGE_LABELS[pKey]}`
        }, async () => {
          await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
          await page.waitForTimeout(480)
          await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: false }))
          await page.waitForTimeout(360)
          return { page: pKey }
        })
        results.push(res)
        logDone(res)
      }
    }

    // P02：顶栏全部 9 个功能页冷切（第 1 轮）+ 热切（第 2 轮）逐页打点
    if (shouldRunScenario(opts, 'P02')) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'applications' }))
      await page.waitForTimeout(450)

      for (const round of ['cold', 'warm']) {
        for (const pKey of ALL_PAGES) {
          if (round === 'cold' && pKey === 'applications') continue
          const id = `P02_tab_${round}_${pKey}`
          const res = await measureScenario(cdp, pageEval, {
            id,
            group: round === 'cold' ? 'P02 切页(冷)' : 'P02 切页(热)',
            title: `${round === 'cold' ? '冷切' : '热切'} → ${PAGE_LABELS[pKey]}`
          }, async () => {
            const clicked = await clickNavPage(page, pKey)
            await page.waitForTimeout(420)
            return { page: pKey, round, clicked }
          })
          results.push(res)
          logDone(res)
        }
      }
    }

    // P03：剪贴板 360 条滚动 + 键盘连按 + 预览抽屉开合切换
    if (shouldRunScenario(opts, 'P03')) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'clipboard' }))
      await page.waitForTimeout(500)
      const res = await measureScenario(cdp, pageEval, {
        id: 'P03_clipboard_scroll_preview',
        group: 'P03 剪贴板高压',
        title: '剪贴板 360 条滚动 + 方向键 + 预览抽屉'
      }, async () => {
        const scrollDown = await dispatchWheelOver(page, '[data-dhl-part="clipboard-panel"] .clip-list, [data-dhl-part="clipboard-panel"] [data-quiet-focus-root]', 14, 320, 22)
        const scrollUp = await dispatchWheelOver(page, '[data-dhl-part="clipboard-panel"] .clip-list, [data-dhl-part="clipboard-panel"] [data-quiet-focus-root]', 6, -320, 22)
        const focused = await page.evaluate(() => {
          const el = document.querySelector('[data-dhl-part="clipboard-panel"] [data-quiet-focus-root]') ||
            document.querySelector('[data-dhl-part="clipboard-panel"] .clip-list')
          if (el) { el.focus(); return true }
          return false
        })
        for (let i = 0; i < 15; i++) {
          await page.keyboard.press('ArrowDown')
          await page.waitForTimeout(18)
        }
        await page.keyboard.press('Space')
        await page.waitForTimeout(260)
        for (let i = 0; i < 5; i++) {
          await page.keyboard.press('ArrowDown')
          await page.waitForTimeout(45)
        }
        await page.keyboard.press('Escape')
        await page.waitForTimeout(220)
        return { scrollDown, scrollUp, focused }
      })
      results.push(res)
      logDone(res)
    }

    // P04：搜索框连续键入/退格清空（剪贴板 + 应用页 INP 压测）
    if (shouldRunScenario(opts, 'P04')) {
      // 剪贴板搜索
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'clipboard' }))
      await page.waitForTimeout(400)
      const resClip = await measureScenario(cdp, pageEval, {
        id: 'P04a_search_clipboard_inp',
        group: 'P04 搜索输入',
        title: '剪贴板 360 条搜索框连打 + 退格清空'
      }, async () => {
        const inp = page.locator('.clip-search-box input').first()
        if (!(await inp.count())) return { skippedAction: '未命中 .clip-search-box input' }
        await inp.click()
        await page.keyboard.type('perf-sample1', { delay: 25 })
        await page.waitForTimeout(120)
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Backspace')
          await page.waitForTimeout(25)
        }
        await page.waitForTimeout(180)
        return { typed: 12 }
      })
      results.push(resClip)
      logDone(resClip)

      // 应用页搜索
      await clickNavPage(page, 'applications')
      await page.waitForTimeout(420)
      const resApp = await measureScenario(cdp, pageEval, {
        id: 'P04b_search_apps_inp',
        group: 'P04 搜索输入',
        title: '应用 96 项搜索框连打 + 退格清空'
      }, async () => {
        const inp = page.locator('.applications input[aria-label="筛选应用"], .applications input[placeholder*="搜索"]').first()
        if (!(await inp.count())) return { skippedAction: '未命中应用搜索框' }
        await inp.click()
        await page.keyboard.type('vscode123456', { delay: 25 })
        await page.waitForTimeout(120)
        for (let i = 0; i < 12; i++) {
          await page.keyboard.press('Backspace')
          await page.waitForTimeout(25)
        }
        await page.waitForTimeout(180)
        return { typed: 12 }
      })
      results.push(resApp)
      logDone(resApp)
    }

    // P05：消费 320 条流水滚轮折叠图表 + 回顶展开 + 页签切换
    if (shouldRunScenario(opts, 'P05')) {
      await clickNavPage(page, 'expenses')
      await page.waitForTimeout(550)
      const res = await measureScenario(cdp, pageEval, {
        id: 'P05_expenses_scroll_collapse',
        group: 'P05 消费高压',
        title: '消费 320 条滚轮折图 + 回顶 + 切换月/周/订阅'
      }, async () => {
        const down = await dispatchWheelOver(page, '.expenses-scroll-area', 16, 280, 22)
        const collapsedAfterDown = await page.evaluate(() => Boolean(document.querySelector('.expenses-chart-collapsible.is-collapsed')))
        const up = await dispatchWheelOver(page, '.expenses-scroll-area', 18, -320, 20)
        const tabsClicked = []
        for (const label of ['月', '周', '订阅', '月']) {
          const ok = await page.evaluate((lbl) => {
            const btn = Array.from(document.querySelectorAll('.expenses-panel button, .expenses-panel [role="tab"]'))
              .find((b) => (b.textContent || '').trim() === lbl)
            if (btn) { btn.click(); return true }
            return false
          }, label)
          if (ok) tabsClicked.push(label)
          await page.waitForTimeout(240)
        }
        return { down, collapsedAfterDown, up, tabsClicked }
      })
      results.push(res)
      logDone(res)
    }

    // P06：应用分类切换 + 桌面文件 120 项快滚 + 文件中转 90 项快滚
    if (shouldRunScenario(opts, 'P06')) {
      await clickNavPage(page, 'applications')
      await page.waitForTimeout(450)
      const res = await measureScenario(cdp, pageEval, {
        id: 'P06_apps_desktop_shelf_scroll',
        group: 'P06 应用与文件',
        title: '分类切换 + 桌面文件 120 项 + 中转 90 项快滚'
      }, async () => {
        // 切换两个分类
        await page.evaluate(() => {
          const btns = Array.from(document.querySelectorAll('.categories button:not([data-measure-chip])'))
          btns[1]?.click()
        })
        await page.waitForTimeout(160)
        // 切到桌面文件 Tab
        const dfTabOk = await page.evaluate(() => {
          const tabs = document.querySelectorAll('.launcher-mode-btn[role="tab"]')
          if (tabs[1]) { tabs[1].click(); return true }
          return false
        })
        await page.waitForTimeout(300)
        const dfScroll = await dispatchWheelOver(page, '.desktop-files [data-quiet-focus-root], .desktop-files', 14, 300, 22)
        // 切到文件中转 Tab
        const shelfTabOk = await page.evaluate(() => {
          const tabs = document.querySelectorAll('.launcher-mode-btn[role="tab"]')
          if (tabs[2]) { tabs[2].click(); return true }
          return false
        })
        await page.waitForTimeout(300)
        const shelfScroll = await dispatchWheelOver(page, '.file-shelf .shelf-list, .file-shelf', 14, 300, 22)
        // 切回应用 Tab
        await page.evaluate(() => {
          const tabs = document.querySelectorAll('.launcher-mode-btn[role="tab"]')
          tabs[0]?.click()
        })
        return { dfTabOk, dfScroll, shelfTabOk, shelfScroll }
      })
      results.push(res)
      logDone(res)
    }

    // P07：分流 120 条域名规则快滚 + 编辑侧板开合 + 级联选择器开合
    if (shouldRunScenario(opts, 'P07')) {
      await clickNavPage(page, 'routing')
      await page.waitForTimeout(500)
      const res = await measureScenario(cdp, pageEval, {
        id: 'P07_routing_and_overlays',
        group: 'P07 分流与浮层',
        title: '分流 120 规则快滚 + 编辑侧板 + 级联选择器'
      }, async () => {
        const rulesTabOk = await page.evaluate(() => {
          const btn = document.querySelector('.routing-panel .routing-tab[data-tab="rules"]')
          if (btn) { btn.click(); return true }
          return false
        })
        await page.waitForTimeout(300)
        const rulesScroll = await dispatchWheelOver(page, '.routing-panel [data-quiet-focus-root], .routing-panel', 14, 300, 22)
        const openedEditor = await page.evaluate(() => {
          const row = document.querySelector('.routing-panel .quiet-row[data-quiet-row]')
          if (row) { row.click(); return true }
          return false
        })
        await page.waitForTimeout(260)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(200)
        // 切回快捷页尝试打开首个出口级联
        await page.evaluate(() => {
          document.querySelector('.routing-panel .routing-tab[data-tab="quick"]')?.click()
        })
        await page.waitForTimeout(260)
        const openedCascade = await page.evaluate(() => {
          const row = document.querySelector('.routing-panel .quiet-row[data-quiet-row]')
          if (row) { row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true }
          return false
        })
        await page.waitForTimeout(260)
        await page.keyboard.press('Escape')
        await page.waitForTimeout(180)
        return { rulesTabOk, rulesScroll, openedEditor, openedCascade }
      })
      results.push(res)
      logDone(res)
    }

    // P09：静息空转审计（收起态满载遥测波动 + 展开态静息 3s）
    if (shouldRunScenario(opts, 'P09')) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: false }))
      await page.waitForTimeout(450)
      const resCollapsed = await measureScenario(cdp, pageEval, {
        id: 'P09a_idle_collapsed_3s',
        group: 'P09 静息空转',
        title: '收起态静息 3s（每 500ms 推遥测波动）'
      }, async () => {
        for (let i = 0; i < 6; i++) {
          await page.evaluate((step) => {
            window.__TAURI_MOCK__.emitTelemetry({
              cpuPercent: 25 + (step * 9) % 50,
              gpuPercent: 40 + (step * 11) % 45,
              memoryPercent: 60 + (step % 5),
              downBps: (2 + step * 3) * 1024 * 1024
            })
          }, i)
          await page.waitForTimeout(500)
        }
        return { telemetryPushes: 6 }
      })
      results.push(resCollapsed)
      logDone(resCollapsed)

      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'expenses' }))
      await page.waitForTimeout(550)
      const resExpanded = await measureScenario(cdp, pageEval, {
        id: 'P09b_idle_expanded_3s',
        group: 'P09 静息空转',
        title: '展开态消费页静息 3s（查 rAF/Mutation 空转）'
      }, async () => {
        await page.waitForTimeout(3000)
        return { idleMs: 3000 }
      })
      results.push(resExpanded)
      logDone(resExpanded)
    }

    // P10：疲劳与内存泄漏趋势（3 轮全 9 页切换 + 展开收起，每轮 GC 后采样）
    if (shouldRunScenario(opts, 'P10')) {
      await cdp.send('HeapProfiler.enable').catch(() => {})
      const samples = []
      const takeSample = async (round) => {
        await cdp.send('HeapProfiler.collectGarbage').catch(() => {})
        await page.waitForTimeout(160)
        const m = metricsArrayToMap((await cdp.send('Performance.getMetrics')).metrics)
        samples.push({
          round,
          jsHeapMb: round2((m.JSHeapUsedSize || 0) / (1024 * 1024)),
          nodes: Math.round(m.Nodes || 0),
          listeners: Math.round(m.JSEventListeners || 0)
        })
      }

      const res = await measureScenario(cdp, pageEval, {
        id: 'P10_fatigue_leak_3rounds',
        group: 'P10 内存疲劳',
        title: '连续 3 轮全 9 页切换 + 开关岛（GC 后采样）'
      }, async () => {
        await takeSample(0)
        for (let r = 1; r <= 3; r++) {
          await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
          await page.waitForTimeout(220)
          for (const pKey of ALL_PAGES) {
            await clickNavPage(page, pKey)
            await page.waitForTimeout(90)
          }
          await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: false }))
          await page.waitForTimeout(220)
          await takeSample(r)
        }
        return { samples }
      }, { enableTrace: false })

      fatigueTrend = evaluateFatigueTrend(samples)
      const { heapGrowthMb, nodesGrowth, listenersGrowth, leakSuspected } = fatigueTrend
      if (leakSuspected) {
        res.attribution.reasons = [
          `跨轮资源持续增长（第 ${fatigueTrend.baselineRound}→${fatigueTrend.endRound} 轮）：JS Heap ${heapGrowthMb >= 0 ? '+' : ''}${heapGrowthMb}MB，Nodes ${nodesGrowth >= 0 ? '+' : ''}${nodesGrowth}，Listeners ${listenersGrowth >= 0 ? '+' : ''}${listenersGrowth}`
        ]
        res.attribution.score = Math.max(res.attribution.score, 45)
        if (res.attribution.severity === 'OK' || res.attribution.severity === 'MEDIUM') {
          res.attribution.severity = 'HIGH'
        }
      }
      results.push(res)
      logDone(res)
    }
  } finally {
    await win.cdp.detach()
    await win.context.close()
  }

  // P08：独立副窗（Win+V 剪贴板弹窗 & 设置窗 7 分区）
  if (shouldRunScenario(opts, 'P08')) {
    const popupWin = await openHeadlessWindow(browser, baseUrl, fixtures, {
      windowLabel: 'clipboard-popup',
      settleMs: 280,
      afterSignalMs: 200
    })
    try {
      await applyCpuThrottle(popupWin.cdp, opts.cpuThrottle)
      const resPop = await measureScenario(popupWin.cdp, popupWin.pageEval, {
        id: 'P08a_clipboard_popup_360',
        group: 'P08 独立副窗',
        title: 'Win+V 剪贴板副窗（360 条滚动 + 覆盖预览）'
      }, async () => {
        const scrollRes = await dispatchWheelOver(popupWin.page, '.clip-popup-root .clip-list, .clip-popup-root [data-quiet-focus-root], .clip-popup-root', 12, 300, 22)
        await popupWin.page.keyboard.press('ArrowDown')
        await popupWin.page.keyboard.press('Space')
        await popupWin.page.waitForTimeout(260)
        await popupWin.page.keyboard.press('Escape')
        await popupWin.page.waitForTimeout(200)
        return { scrollRes }
      })
      results.push(resPop)
      logDone(resPop)
    } finally {
      await popupWin.cdp.detach()
      await popupWin.context.close()
    }

    const setWin = await openHeadlessWindow(browser, baseUrl, fixtures, {
      windowLabel: 'settings',
      settleMs: 320,
      afterSignalMs: 200
    })
    try {
      await applyCpuThrottle(setWin.cdp, opts.cpuThrottle)
      const resSet = await measureScenario(setWin.cdp, setWin.pageEval, {
        id: 'P08b_settings_all_sections',
        group: 'P08 独立副窗',
        title: '设置窗口依次切换全部 7 个分区'
      }, async () => {
        const count = await setWin.page.evaluate(() => document.querySelectorAll('nav[aria-label="设置分区"] .nav-item').length)
        const clicked = []
        for (let i = 0; i < count; i++) {
          const lbl = await setWin.page.evaluate((idx) => {
            const btns = document.querySelectorAll('nav[aria-label="设置分区"] .nav-item')
            const b = btns[idx]
            if (!b) return ''
            b.click()
            return (b.textContent || '').trim()
          }, i)
          if (lbl) clicked.push(lbl)
          await setWin.page.waitForTimeout(300)
        }
        return { count, clicked }
      })
      results.push(resSet)
      logDone(resSet)
    } finally {
      await setWin.cdp.detach()
      await setWin.context.close()
    }
  }

  return { results, fatigueTrend }
}

/* ---------------- 实机 WebView2 剖析模式 ---------------- */

async function runDesktopSuite(opts) {
  if (!opts.port) throw new Error('--mode=desktop 必须传入 --port=<WebView2 CDP 端口>')
  const session = await findDesktopBarSession(opts.port)
  const results = []
  let fatigueTrend = null
  let desktopCpuStats = null
  const pageEval = (expr) => session.eval(expr, true)

  const logDone = (r) => {
    const f = r.probe?.frames || {}
    const b = r.trace?.bucketsMs || {}
    console.log(`  [${r.attribution.severity.padEnd(8)} ${String(r.attribution.score).padStart(3)}] ${r.id.padEnd(32)} max=${String(f.maxMs || 0).padStart(6)}ms p95=${String(f.p95Ms || 0).padStart(5)}ms St=${String(b.recalcStyle || 0).padStart(6)}ms rf=${String(r.trace?.forcedReflow?.count || 0).padStart(3)} ipc=${r.probe?.ipc?.totalCalls || 0}次/${r.probe?.ipc?.totalMs || 0}ms (${r.wallMs}ms)`)
  }

  try {
    // 等待 React 根节点渲染完毕再注入探针
    const readyDeadline = Date.now() + 12_000
    while (Date.now() < readyDeadline) {
      const hasRoot = await pageEval(`Boolean(document.querySelector('#app > *'))`).catch(() => false)
      if (hasRoot) break
      await sleep(200)
    }
    await sleep(900)
    await pageEval(PERF_PROBE_INIT_SCRIPT)
    await pageEval(`window.__PERF_AUDIT__.installIpcHook()`)
    const hooked = await pageEval(`window.__PERF_AUDIT__.isIpcHooked()`)
    const hookMode = await pageEval(`window.__PERF_AUDIT__.getIpcHookMode ? window.__PERF_AUDIT__.getIpcHookMode() : 'unknown'`).catch(() => 'unknown')
    console.log(`[perf:audit] 已直连实机 WebView2 bar 窗口 (port=${opts.port}) | IPC 拦截=${hooked} (${hookMode})`)

    // D01：展开/收起（应用、剪贴板、消费、分流 4 页，先停在目标页收起态）
    if (shouldRunScenario(opts, 'D01')) {
      for (const pKey of ['applications', 'clipboard', 'expenses', 'routing']) {
        await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pKey)}, focus: false })`)
        await sleep(350)
        await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false })`)
        await sleep(380)
        const res = await measureScenario(session, pageEval, {
          id: `D01_expand_collapse_${pKey}`,
          group: 'D01 实机展开收起',
          title: `实机展开/收起 · ${PAGE_LABELS[pKey]}`
        }, async () => {
          await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true })`)
          await sleep(520)
          await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false })`)
          await sleep(400)
          return { page: pKey }
        })
        results.push(res)
        logDone(res)
      }
    }

    // D02：展开态下连续切换全部 9 个功能页，逐页采集 Trace 与真实 Rust IPC 账单
    if (shouldRunScenario(opts, 'D02')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true })`)
      await sleep(520)
      for (const pKey of ALL_PAGES) {
        const res = await measureScenario(session, pageEval, {
          id: `D02_tab_${pKey}`,
          group: 'D02 实机切页',
          title: `实机切换 → ${PAGE_LABELS[pKey]}`
        }, async () => {
          await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pKey)}, focus: false })`)
          await sleep(480)
          return { page: pKey }
        })
        results.push(res)
        logDone(res)
      }
    }

    // D03：剪贴板渐进滚动 + 空格开预览抽屉 + Esc 关闭
    if (shouldRunScenario(opts, 'D03')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'clipboard', focus: false })`)
      await sleep(520)
      const res = await measureScenario(session, pageEval, {
        id: 'D03_clipboard_scroll_preview',
        group: 'D03 实机剪贴板',
        title: '实机剪贴板渐进滚动 + 预览抽屉开合'
      }, async () => {
        await pageEval(`(async () => {
          const el = document.querySelector('[data-dhl-part="clipboard-panel"] .clip-list, [data-dhl-part="clipboard-panel"] [data-quiet-focus-root]');
          if (el) {
            el.focus();
            for (let i = 1; i <= 10; i++) {
              el.scrollTop = i * 110;
              el.dispatchEvent(new WheelEvent('wheel', { deltaY: 160, bubbles: true, cancelable: true }));
              el.dispatchEvent(new Event('scroll', { bubbles: false }));
              await new Promise((r) => setTimeout(r, 24));
            }
            el.scrollTop = 0;
            el.dispatchEvent(new Event('scroll', { bubbles: false }));
            await new Promise((r) => setTimeout(r, 80));
            el.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }));
            await new Promise((r) => setTimeout(r, 260));
            el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
            await new Promise((r) => setTimeout(r, 200));
          }
        })()`)
        await waitRafs(pageEval, 4)
      })
      results.push(res)
      logDone(res)
    }

    // D04：消费明细 12 步 WheelEvent 下滑触发图表折叠 + 回顶展开
    if (shouldRunScenario(opts, 'D04')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'expenses', focus: false })`)
      await sleep(580)
      const res = await measureScenario(session, pageEval, {
        id: 'D04_expenses_scroll_collapse',
        group: 'D04 实机消费',
        title: '实机消费列表滚动折叠图表 + 回顶'
      }, async () => {
        const info = await pageEval(`(async () => {
          const el = document.querySelector('.expenses-scroll-area');
          if (!el) return { ok: false };
          for (let i = 1; i <= 12; i++) {
            el.scrollTop = i * 95;
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: 180, bubbles: true, cancelable: true }));
            el.dispatchEvent(new Event('scroll', { bubbles: false }));
            await new Promise((r) => setTimeout(r, 24));
          }
          const collapsed = Boolean(document.querySelector('.expenses-chart-collapsible.is-collapsed'));
          for (let i = 11; i >= 0; i--) {
            el.scrollTop = i * 95;
            el.dispatchEvent(new WheelEvent('wheel', { deltaY: -180, bubbles: true, cancelable: true }));
            el.dispatchEvent(new Event('scroll', { bubbles: false }));
            await new Promise((r) => setTimeout(r, 20));
          }
          return { ok: true, collapsed, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
        })()`)
        await waitRafs(pageEval, 4)
        return info
      })
      results.push(res)
      logDone(res)
    }

    // D05：应用页切「桌面文件」和「文件中转」并分步滚动
    if (shouldRunScenario(opts, 'D05')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
      await sleep(500)
      const res = await measureScenario(session, pageEval, {
        id: 'D05_apps_desktop_shelf',
        group: 'D05 实机应用与文件',
        title: '实机桌面文件 + 文件中转切换与滚动'
      }, async () => {
        await pageEval(`(async () => {
          const tabs = document.querySelectorAll('.launcher-mode-btn[role="tab"]');
          if (tabs[1]) {
            tabs[1].click();
            await new Promise((r) => setTimeout(r, 340));
            const df = document.querySelector('.desktop-files [data-quiet-focus-root], .desktop-files');
            if (df) {
              for (let i = 1; i <= 8; i++) {
                df.scrollTop = i * 120;
                df.dispatchEvent(new Event('scroll', { bubbles: false }));
                await new Promise((r) => setTimeout(r, 24));
              }
            }
          }
          if (tabs[2]) {
            tabs[2].click();
            await new Promise((r) => setTimeout(r, 340));
            const sh = document.querySelector('.file-shelf .shelf-list, .file-shelf');
            if (sh) {
              for (let i = 1; i <= 8; i++) {
                sh.scrollTop = i * 120;
                sh.dispatchEvent(new Event('scroll', { bubbles: false }));
                await new Promise((r) => setTimeout(r, 24));
              }
            }
          }
          if (tabs[0]) tabs[0].click();
          await new Promise((r) => setTimeout(r, 200));
        })()`)
        await waitRafs(pageEval, 3)
      })
      results.push(res)
      logDone(res)
    }

    // D06：分流页「规则」Tab 切换与分步滚动
    if (shouldRunScenario(opts, 'D06')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'routing', focus: false })`)
      await sleep(520)
      const res = await measureScenario(session, pageEval, {
        id: 'D06_routing_rules',
        group: 'D06 实机分流',
        title: '实机分流规则页切换与滚动'
      }, async () => {
        await pageEval(`(async () => {
          const btn = document.querySelector('.routing-panel .routing-tab[data-tab="rules"]');
          if (btn) btn.click();
          await new Promise((r) => setTimeout(r, 340));
          const list = document.querySelector('.routing-panel [data-quiet-focus-root], .routing-panel');
          if (list) {
            for (let i = 1; i <= 8; i++) {
              list.scrollTop = i * 120;
              list.dispatchEvent(new Event('scroll', { bubbles: false }));
              await new Promise((r) => setTimeout(r, 24));
            }
          }
        })()`)
        await waitRafs(pageEval, 3)
      })
      results.push(res)
      logDone(res)
    }

    // D07：收起态静息 3s（先在零探针/零 Tracing 干扰下采真实 OS 进程树静息 CPU 与内存，再执行 3s 渲染管线与 DOM 变更检查）
    if (shouldRunScenario(opts, 'D07')) {
      await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false })`)
      await sleep(800)
      desktopCpuStats = opts.pid ? await sampleProcessStats(opts.pid, 3000) : null
      const res = await measureScenario(session, pageEval, {
        id: 'D07_idle_3s',
        group: 'D07 实机静息',
        title: '实机收起态静息 3s（含进程树 CPU 与内存）'
      }, async () => {
        await sleep(3000)
      })
      results.push(res)
      logDone(res)
    }

    // D08：连续 2 轮全 9 页切换 + 展开收起（GC 后内存与监听器疲劳趋势，与无头 P10 一致对比第 1 轮→最后轮）
    if (shouldRunScenario(opts, 'D08')) {
      await session.send('HeapProfiler.enable').catch(() => {})
      const samples = []
      const takeSample = async (round) => {
        await session.send('HeapProfiler.collectGarbage').catch(() => {})
        await sleep(160)
        const m = metricsArrayToMap((await session.send('Performance.getMetrics')).metrics)
        samples.push({
          round,
          jsHeapMb: round2((m.JSHeapUsedSize || 0) / (1024 * 1024)),
          nodes: Math.round(m.Nodes || 0),
          listeners: Math.round(m.JSEventListeners || 0)
        })
      }
      const res = await measureScenario(session, pageEval, {
        id: 'D08_fatigue_leak',
        group: 'D08 实机疲劳',
        title: '实机 2 轮全 9 页切换内存采样'
      }, async () => {
        await takeSample(0)
        for (let r = 1; r <= 2; r++) {
          await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true })`)
          await sleep(220)
          for (const pKey of ALL_PAGES) {
            await pageEval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pKey)}, focus: false })`)
            await sleep(140)
          }
          await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false })`)
          await sleep(220)
          await takeSample(r)
        }
        return { samples }
      }, { enableTrace: false })
      fatigueTrend = evaluateFatigueTrend(samples)
      const { heapGrowthMb, nodesGrowth, listenersGrowth, leakSuspected } = fatigueTrend
      if (leakSuspected) {
        res.attribution.reasons = [
          `跨轮资源持续增长（第 ${fatigueTrend.baselineRound}→${fatigueTrend.endRound} 轮）：JS Heap ${heapGrowthMb >= 0 ? '+' : ''}${heapGrowthMb}MB，Nodes ${nodesGrowth >= 0 ? '+' : ''}${nodesGrowth}，Listeners ${listenersGrowth >= 0 ? '+' : ''}${listenersGrowth}`
        ]
        res.attribution.score = Math.max(res.attribution.score, 45)
        if (res.attribution.severity === 'OK' || res.attribution.severity === 'MEDIUM') {
          res.attribution.severity = 'HIGH'
        }
      }
      results.push(res)
      logDone(res)
    }

    // 结束前把灵动岛收起
    await pageEval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false })`).catch(() => {})
  } finally {
    await session.detach()
  }

  return { results, fatigueTrend, desktopCpuStats }
}

/* ---------------- 聚合与 Markdown 报告生成 ---------------- */

function aggregateHotFunctions(results) {
  const map = new Map()
  for (const r of results) {
    for (const fn of r.cpu?.topSelf || []) {
      const key = `${fn.functionName}|${fn.url}|${fn.lineNumber}`
      const rec = map.get(key) || {
        functionName: fn.functionName,
        url: fn.url,
        lineNumber: fn.lineNumber,
        selfMs: 0,
        totalMs: 0,
        scenarios: new Set()
      }
      rec.selfMs += fn.selfMs
      rec.totalMs += fn.totalMs
      rec.scenarios.add(r.id)
      map.set(key, rec)
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, 15)
    .map((x) => ({
      functionName: x.functionName,
      url: x.url,
      lineNumber: x.lineNumber,
      selfMs: round2(x.selfMs),
      totalMs: round2(x.totalMs),
      scenarioCount: x.scenarios.size,
      scenarios: Array.from(x.scenarios).slice(0, 3)
    }))
}

function aggregateReflows(results) {
  const map = new Map()
  for (const r of results) {
    for (const st of r.trace?.forcedReflow?.topStacks || []) {
      const rec = map.get(st.stack) || { stack: st.stack, count: 0, totalMs: 0, maxMs: 0, scenarios: new Set() }
      rec.count += st.count
      rec.totalMs += st.totalMs
      if (st.maxMs > rec.maxMs) rec.maxMs = st.maxMs
      rec.scenarios.add(r.id)
      map.set(st.stack, rec)
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.totalMs - a.totalMs)
    .slice(0, 12)
    .map((x) => ({
      stack: x.stack,
      count: x.count,
      totalMs: round2(x.totalMs),
      maxMs: round2(x.maxMs),
      scenarios: Array.from(x.scenarios).slice(0, 4)
    }))
}

function aggregateIpc(results) {
  const map = new Map()
  for (const r of results) {
    for (const cmd of r.probe?.ipc?.byCommandTop10 || []) {
      const rec = map.get(cmd.cmd) || { cmd: cmd.cmd, count: 0, totalMs: 0, maxMs: 0, failCount: 0 }
      rec.count += cmd.count
      rec.totalMs += cmd.totalMs
      if (cmd.maxMs > rec.maxMs) rec.maxMs = cmd.maxMs
      rec.failCount += cmd.failCount
      map.set(cmd.cmd, rec)
    }
  }
  return Array.from(map.values())
    .sort((a, b) => b.totalMs - a.totalMs || b.count - a.count)
    .slice(0, 15)
    .map((x) => ({
      cmd: x.cmd,
      count: x.count,
      totalMs: round2(x.totalMs),
      maxMs: round2(x.maxMs),
      avgMs: round2(x.count > 0 ? x.totalMs / x.count : 0),
      failCount: x.failCount
    }))
}

function buildCompareSection(comparePath, results) {
  if (!comparePath || !fs.existsSync(comparePath)) return null
  try {
    const base = JSON.parse(fs.readFileSync(comparePath, 'utf8'))
    const baseMap = new Map((base.scenarios || []).map((s) => [s.id, s]))
    const rows = []
    for (const cur of results) {
      const old = baseMap.get(cur.id)
      if (!old) continue
      const oldMax = old.probe?.frames?.maxMs || 0
      const newMax = cur.probe?.frames?.maxMs || 0
      const oldLoaf = old.probe?.loaf?.maxMs || 0
      const newLoaf = cur.probe?.loaf?.maxMs || 0
      const oldScore = old.attribution?.score || 0
      const newScore = cur.attribution?.score || 0
      rows.push({
        id: cur.id,
        oldScore, newScore, deltaScore: newScore - oldScore,
        oldMax, newMax, deltaMax: round2(newMax - oldMax),
        oldLoaf, newLoaf, deltaLoaf: round2(newLoaf - oldLoaf)
      })
    }
    return { baselinePath: comparePath, rows }
  } catch {
    return null
  }
}

function renderMarkdownReport(report) {
  const lines = []
  lines.push('# DesktopHub-Lite 性能体检与 Trace 自动归因报告')
  lines.push('')
  lines.push(`- **时间**：${report.timestamp}`)
  if (report.version) {
    lines.push(`- **代码版本**：\`${report.version.gitCommit}\``)
    if (report.version.distBuildTime) lines.push(`- **前端 dist 时间**：\`${report.version.distBuildTime}\`（\`${report.version.distIndexPath}\`）`)
    if (report.version.exeBuildTime) lines.push(`- **实机 exe 时间**：\`${report.version.exeBuildTime}\`（\`${report.version.exePath}\`）`)
  }
  lines.push(`- **模式**：\`${report.mode}\` | **CPU 节流**：\`${report.cpuThrottle}x\` | **数据来源**：\`${report.version?.dataMode || report.dataScale}\``)
  lines.push(`- **场景数**：${report.summary.totalScenarios} | **严重(CRITICAL)**：${report.summary.critical} | **偏高(HIGH)**：${report.summary.high} | **轻微(MEDIUM)**：${report.summary.medium}`)
  lines.push(`- **总耗时**：${(report.totalMs / 1000).toFixed(2)}s`)
  if (report.desktopCpuStats?.total) {
    const h = report.desktopCpuStats.host || {}
    const w = report.desktopCpuStats.webview || {}
    const t = report.desktopCpuStats.total || {}
    lines.push('')
    lines.push('### 实机进程树静息 3s 采样')
    lines.push('')
    lines.push('| 层级 | 进程数 | 总 CPU% | 单核等效 CPU% | WorkingSet (MB) | Private (MB) |')
    lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |')
    lines.push(`| Rust 宿主 (\`desktophub-lite.exe\`) | 1 | ${h.cpuPercentTotal ?? 0}% | ${h.cpuPercentSingleCore ?? 0}% | ${h.workingSetMb ?? 0} | ${h.privateMemoryMb ?? 0} |`)
    lines.push(`| WebView2 子进程 (\`msedgewebview2.exe\`) | ${w.processCount ?? 0} | ${w.cpuPercentTotal ?? 0}% | ${w.cpuPercentSingleCore ?? 0}% | ${w.workingSetMb ?? 0} | ${w.privateMemoryMb ?? 0} |`)
    lines.push(`| **整应用合计** | **${(w.processCount ?? 0) + 1}** | **${t.cpuPercentTotal ?? 0}%** | **${t.cpuPercentSingleCore ?? 0}%** | **${t.workingSetMb ?? 0}** | **${t.privateMemoryMb ?? 0}** |`)
    const procDetails = Array.isArray(report.desktopCpuStats.processes) ? report.desktopCpuStats.processes : []
    if (procDetails.length > 0) {
      lines.push('')
      lines.push('#### 子进程按角色 Top CPU 与内存明细')
      lines.push('')
      lines.push('| PID | 进程名 | 角色 (`--type`) | 单核等效 CPU% | 总 CPU% | WorkingSet (MB) | Private (MB) |')
      lines.push('| :---: | :--- | :--- | :---: | :---: | :---: | :---: |')
      for (const p of procDetails.slice(0, 12)) {
        lines.push(`| ${p.pid} | \`${p.name}\` | \`${p.role}\` | ${p.cpuPercentSingleCore ?? 0}% | ${p.cpuPercentTotal ?? 0}% | ${p.workingSetMb ?? 0} | ${p.privateMemoryMb ?? 0} |`)
      }
    }
  } else if (report.desktopCpuStats) {
    lines.push(`- **实机进程静息采样**：总 CPU \`${report.desktopCpuStats.cpuPercentTotal}%\`，WorkingSet \`${report.desktopCpuStats.workingSetMb}MB\`，Private \`${report.desktopCpuStats.privateMemoryMb}MB\``)
  }
  lines.push('')

  lines.push('## 一、最卡 Top 10 红榜')
  lines.push('')
  lines.push('| 排名 | 严重度 | 评分 | 场景 | MaxFrame / p95 | LoAF / LongTask | 管线拆账 (Script/Style/Layout/Paint ms) | 归因摘要 |')
  lines.push('| :---: | :---: | :---: | :--- | :---: | :---: | :---: | :--- |')
  report.top10.forEach((s, idx) => {
    const f = s.probe?.frames || {}
    const b = s.trace?.bucketsMs || {}
    const loafMax = s.probe?.loaf?.maxMs || 0
    const ltCnt = s.trace?.longTasks?.count || 0
    lines.push(`| ${idx + 1} | **${s.attribution.severity}** | ${s.attribution.score} | \`${s.id}\` (${s.title}) | ${f.maxMs || 0} / ${f.p95 || f.p95Ms || 0}ms | ${loafMax}ms / ${ltCnt}次 | ${b.script || 0} / ${b.recalcStyle || 0} / ${b.layout || 0} / ${b.paint || 0} | ${s.attribution.reasons.join('；')} |`)
  })
  lines.push('')

  if (report.compare && report.compare.rows.length > 0) {
    lines.push('## 基线对比（Before vs After）')
    lines.push('')
    lines.push(`基线文件：\`${report.compare.baselinePath}\``)
    lines.push('')
    lines.push('| 场景 | 评分 (旧→新) | MaxFrame (旧→新) | LoAF (旧→新) |')
    lines.push('| :--- | :---: | :---: | :---: |')
    for (const r of report.compare.rows) {
      lines.push(`| \`${r.id}\` | ${r.oldScore} → ${r.newScore} (${r.deltaScore >= 0 ? '+' : ''}${r.deltaScore}) | ${r.oldMax} → ${r.newMax}ms (${r.deltaMax >= 0 ? '+' : ''}${r.deltaMax}) | ${r.oldLoaf} → ${r.newLoaf}ms (${r.deltaLoaf >= 0 ? '+' : ''}${r.deltaLoaf}) |`)
    }
    lines.push('')
  }

  lines.push('## 二、全场景指标总表')
  lines.push('')
  lines.push('| 场景 | 耗时 | MaxFrame | p95 | >33.3ms | LoAF max | INP max | Reflow | Script | Style | Layout | Paint | GC | Mutation | IPC (次/ms) |')
  lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |')
  for (const s of report.scenarios) {
    const f = s.probe?.frames || {}
    const b = s.trace?.bucketsMs || {}
    const ipc = s.probe?.ipc || {}
    lines.push(`| \`${s.id}\` | ${s.wallMs}ms | ${f.maxMs || 0} | ${f.p95Ms || 0} | ${f.severeHitches || 0} | ${s.probe?.loaf?.maxMs || 0} | ${s.probe?.inp?.maxEventMs || 0} | ${s.trace?.forcedReflow?.count || 0}(${s.trace?.forcedReflow?.totalMs || 0}ms) | ${b.script || 0} | ${b.recalcStyle || 0} | ${b.layout || 0} | ${b.paint || 0} | ${b.gc || 0} | ${s.probe?.mutations?.total || 0} | ${ipc.totalCalls || 0}/${ipc.totalMs || 0} |`)
  }
  lines.push('')

  lines.push('## 三、Forced Reflow（强制同步布局）热点汇总')
  lines.push('')
  if (report.reflowHotspots.length === 0) {
    lines.push('未检测到显著的强制同步布局回流热点。')
  } else {
    lines.push('| 调用点 | 触发次数 | 累计耗时 | 单次峰值 | 出现场景 |')
    lines.push('| :--- | :---: | :---: | :---: | :--- |')
    for (const r of report.reflowHotspots) {
      lines.push(`| \`${r.stack}\` | ${r.count} | ${r.totalMs}ms | ${r.maxMs}ms | ${r.scenarios.join(', ')} |`)
    }
  }
  lines.push('')

  lines.push('## 四、V8 CPU 热点函数 Top 15（跨场景聚合）')
  lines.push('')
  if (report.hotFunctions.length === 0) {
    lines.push('未采集到 CPU Profile 样本。')
  } else {
    lines.push('| 函数 | 位置 | 累计 Self | 累计 Total | 涉及场景数 |')
    lines.push('| :--- | :--- | :---: | :---: | :---: |')
    for (const fn of report.hotFunctions) {
      lines.push(`| \`${fn.functionName}\` | \`${fn.url}${fn.lineNumber ? ':' + fn.lineNumber : ''}\` | ${fn.selfMs}ms | ${fn.totalMs}ms | ${fn.scenarioCount} (${fn.scenarios.join(', ')}) |`)
    }
  }
  lines.push('')

  lines.push('## 五、IPC 调用账单 Top 15')
  lines.push('')
  if (report.ipcSummary.length === 0) {
    lines.push('未记录到 IPC 调用。')
  } else {
    lines.push('| 命令 | 次数 | 累计耗时 | 平均耗时 | 单次峰值 | 失败 |')
    lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |')
    for (const cmd of report.ipcSummary) {
      lines.push(`| \`${cmd.cmd}\` | ${cmd.count} | ${cmd.totalMs}ms | ${cmd.avgMs}ms | ${cmd.maxMs}ms | ${cmd.failCount} |`)
    }
  }
  lines.push('')

  lines.push('## 六、内存与 DOM 疲劳趋势')
  lines.push('')
  if (!report.fatigueTrend) {
    lines.push('未运行疲劳压测场景。')
  } else {
    const baseRound = report.fatigueTrend.baselineRound ?? 0
    const endRound = report.fatigueTrend.endRound ?? (report.fatigueTrend.samples?.length ? report.fatigueTrend.samples[report.fatigueTrend.samples.length - 1].round : 0)
    const rangeNote = baseRound >= 1 ? `（第 ${baseRound}→${endRound} 轮，已排除第 0→1 轮冷启动懒挂载）` : ''
    lines.push(`- 跨轮增量${rangeNote}：JS Heap \`${report.fatigueTrend.heapGrowthMb >= 0 ? '+' : ''}${report.fatigueTrend.heapGrowthMb}MB\` | Nodes \`${report.fatigueTrend.nodesGrowth >= 0 ? '+' : ''}${report.fatigueTrend.nodesGrowth}\` | Listeners \`${report.fatigueTrend.listenersGrowth >= 0 ? '+' : ''}${report.fatigueTrend.listenersGrowth}\` | 泄漏嫌疑：\`${report.fatigueTrend.leakSuspected ? '是' : '否'}\``)
    lines.push('')
    lines.push('| 轮次 | JS Heap (MB) | DOM Nodes | Event Listeners |')
    lines.push('| :---: | :---: | :---: | :---: |')
    for (const s of report.fatigueTrend.samples) {
      lines.push(`| ${s.round} | ${s.jsHeapMb} | ${s.nodes} | ${s.listeners} |`)
    }
  }
  lines.push('')

  lines.push('## 七、已保存的 Trace 与 Profile 文件（可拖入 Chrome DevTools 复查）')
  lines.push('')
  if (report.savedTraces.length === 0) {
    lines.push('无。')
  } else {
    for (const t of report.savedTraces) {
      lines.push(`- \`${t.scenarioId}\`：trace \`${t.traceFile || '-'}\` | profile \`${t.profileFile || '-'}\``)
    }
  }
  lines.push('')
  return lines.join('\n')
}

function appendIndexEntry(indexPath, stamp, opts, summary, relMdPath) {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true })
  if (!fs.existsSync(indexPath)) {
    const header = [
      '# DesktopHub-Lite 性能体检归档索引',
      '',
      '| 日期 | 时间 | 模式 | 节流 | 数据规模 | 场景数 | CRITICAL | HIGH | MEDIUM | 报告路径 |',
      '| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |',
      ''
    ].join('\n')
    fs.writeFileSync(indexPath, header, 'utf8')
  }
  const row = `| ${stamp.dateDir} | ${stamp.timeText} | ${opts.mode} | ${opts.cpuThrottle}x | ${opts.dataScale} | ${summary.totalScenarios} | ${summary.critical} | ${summary.high} | ${summary.medium} | [${relMdPath}](${relMdPath}) |\n`
  fs.appendFileSync(indexPath, row, 'utf8')
}

async function main() {
  const wallStart = Date.now()
  const opts = parseArgs(process.argv.slice(2))
  const stamp = makeDateStamp()
  const reportRoot = path.join(WORK_ROOT, 'qa-reports', 'perf-audit')
  const reportDir = opts.reportDir || path.join(reportRoot, stamp.dateDir, stamp.timeDir)
  const tracesDir = path.join(reportDir, 'traces')
  fs.mkdirSync(tracesDir, { recursive: true })

  const version = await collectVersionInfo(opts)
  console.log(`[perf:audit] 启动 | 模式=${opts.mode} | CPU节流=${opts.cpuThrottle}x | 数据=${version.dataMode} | 版本=${version.gitCommit}`)
  if (version.distBuildTime) console.log(`[perf:audit] 前端 dist=${version.distBuildTime}`)
  if (version.exeBuildTime) console.log(`[perf:audit] 实机 exe=${version.exeBuildTime}`)
  let server = null
  let browser = null
  let results = []
  let fatigueTrend = null
  let desktopCpuStats = null

  try {
    if (opts.mode === 'headless') {
      const executablePath = findLocalBrowserExecutable()
      if (!executablePath) throw new Error('未找到本地 Edge 或 Chrome 可执行文件')
      const { chromium } = await import('playwright-core')
      server = await startAppServer({ useVite: opts.useVite })
      browser = await chromium.launch({
        headless: true,
        executablePath,
        downloadsPath: BROWSER_DL_DIR,
        args: [
          '--headless=new',
          '--disable-gpu-sandbox',
          '--no-sandbox',
          '--disable-dev-shm-usage',
          '--disable-extensions',
          '--disable-background-networking',
          '--disable-sync',
          '--no-first-run',
          `--disk-cache-dir=${BROWSER_CACHE_DIR}`,
          `--crash-dumps-dir=${BROWSER_CRASH_DIR}`
        ]
      })
      const fixtures = createStressFixtures(opts.dataScale)
      console.log(`[perf:audit] 服务就绪(${server.mode}) | 浏览器=${path.basename(executablePath)} | 开始串行压测...`)
      const out = await runHeadlessSuite(browser, server.url, fixtures, opts)
      results = out.results
      fatigueTrend = out.fatigueTrend
    } else if (opts.mode === 'desktop') {
      const out = await runDesktopSuite(opts)
      results = out.results
      fatigueTrend = out.fatigueTrend
      desktopCpuStats = out.desktopCpuStats
    } else {
      throw new Error(`不支持的模式：${opts.mode}（可选 headless / desktop）`)
    }

    // 排序生成 Top 10 红榜
    const ranked = [...results].sort((a, b) => {
      if (b.attribution.score !== a.attribution.score) return b.attribution.score - a.attribution.score
      return (b.probe?.frames?.maxMs || 0) - (a.probe?.frames?.maxMs || 0)
    })
    const top10 = ranked.slice(0, 10)

    // 仅保存 Top 5 或命中的告警场景 Trace（--save-traces 则全量保存）
    const saveSet = new Set(opts.saveTraces ? results.map((r) => r.id) : top10.slice(0, 5).map((r) => r.id))
    const savedTraces = []
    for (const r of results) {
      if (!saveSet.has(r.id)) continue
      if (r.attribution.severity === 'OK' && !opts.saveTraces && !top10.slice(0, 5).some((x) => x.id === r.id)) continue
      let traceFile = ''
      let profileFile = ''
      if (r._rawTraceText) {
        traceFile = path.join(tracesDir, `trace_${r.id}.json`)
        fs.writeFileSync(traceFile, r._rawTraceText, 'utf8')
      }
      if (r._rawProfile) {
        profileFile = path.join(tracesDir, `profile_${r.id}.json`)
        fs.writeFileSync(profileFile, JSON.stringify(r._rawProfile), 'utf8')
      }
      if (traceFile || profileFile) {
        savedTraces.push({ scenarioId: r.id, traceFile, profileFile })
      }
    }

    // 剔除巨大原始字符串再落盘 JSON
    const cleanScenarios = results.map(({ _rawTraceText, _rawProfile, ...rest }) => rest)
    const cleanTop10 = top10.map(({ _rawTraceText, _rawProfile, ...rest }) => rest)

    const summary = {
      totalScenarios: results.length,
      critical: results.filter((r) => r.attribution.severity === 'CRITICAL').length,
      high: results.filter((r) => r.attribution.severity === 'HIGH').length,
      medium: results.filter((r) => r.attribution.severity === 'MEDIUM').length,
      ok: results.filter((r) => r.attribution.severity === 'OK').length
    }

    const report = {
      timestamp: new Date().toISOString(),
      version,
      mode: opts.mode,
      cpuThrottle: opts.cpuThrottle,
      dataScale: opts.dataScale,
      totalMs: Date.now() - wallStart,
      summary,
      desktopCpuStats,
      fatigueTrend,
      hotFunctions: aggregateHotFunctions(results),
      reflowHotspots: aggregateReflows(results),
      ipcSummary: aggregateIpc(results),
      compare: buildCompareSection(opts.compare, cleanScenarios),
      savedTraces,
      top10: cleanTop10,
      scenarios: cleanScenarios
    }

    const reportJsonPath = path.join(reportDir, 'perf-report.json')
    const reportMdPath = path.join(reportDir, 'perf-report.md')
    fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2), 'utf8')
    fs.writeFileSync(reportMdPath, renderMarkdownReport(report), 'utf8')
    appendIndexEntry(path.join(reportRoot, 'INDEX.md'), stamp, opts, summary, `${stamp.dateDir}/${stamp.timeDir}/perf-report.md`)

    console.log('\n==================== 最卡 Top 10 红榜 ====================')
    cleanTop10.forEach((s, i) => {
      const f = s.probe?.frames || {}
      const b = s.trace?.bucketsMs || {}
      console.log(
        `#${String(i + 1).padEnd(2)} [${s.attribution.severity.padEnd(8)} ${String(s.attribution.score).padStart(3)}] ${s.id.padEnd(28)} max=${f.maxMs || 0}ms p95=${f.p95Ms || 0}ms | S=${b.script || 0} St=${b.recalcStyle || 0} L=${b.layout || 0} P=${b.paint || 0} | ${s.attribution.reasons[0] || ''}`
      )
    })
    console.log(`\n[perf:audit] 总耗时: ${(report.totalMs / 1000).toFixed(2)}s | CRITICAL=${summary.critical} HIGH=${summary.high} MEDIUM=${summary.medium} OK=${summary.ok}`)
    console.log(`[perf:audit] Markdown 报告: ${reportMdPath}`)
    console.log(`[perf:audit] JSON 报告:     ${reportJsonPath}`)

    if (opts.failOn === 'CRITICAL' && summary.critical > 0) process.exitCode = 1
    else if (opts.failOn === 'HIGH' && (summary.critical > 0 || summary.high > 0)) process.exitCode = 1
    else process.exitCode = 0
  } finally {
    try { await browser?.close() } catch {}
    try { await server?.close() } catch {}
    if (!opts.keepTemp) {
      try { fs.rmSync(WORK_TEMP_DIR, { recursive: true, force: true }) } catch {}
    }
  }
}

main().catch((err) => {
  console.error('[perf:audit] 致命错误:', err)
  process.exit(1)
})
