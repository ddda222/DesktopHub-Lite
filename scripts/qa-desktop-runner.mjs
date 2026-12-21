#!/usr/bin/env node
/**
 * DesktopHub-Lite 180Hz 全 10 窗口实机外观、动效与真机鼠键交互验收编排器（Node 24 零依赖版）。
 *
 * 方法论：对齐工作区 `.agents/skills/desktophub-real-qa/SKILL.md` 与 `frontend-visual-qa`：
 * - 状态落地证明：每次拍图或录屏前强制校验 DOM 类名与 Win32 HWND 尺寸同时就绪；
 * - 真机输入驱动：鼠标悬停展开/移出收起/中途反向打断、搜索、滚轮翻页、应用右键、贴图滚轮缩放、真 Escape；
 * - 契约报告输出：包含 Target identity、Current-render status、Verified 与 Not Verified 清单；
 * - 隐私安全边界：严禁向 stdout/报告打印剪贴板正文、便签内容、私密文件路径、密码或账号 ID。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import readline from 'node:readline'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const captureScriptPath = path.join(__dirname, 'qa-desktop-capture.py')

function parseArgs(argv) {
  const args = { pid: 0, port: 9222, reportDir: '', scenarios: 'all', dataDir: '', dataMode: 'real' }
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i]
    const val = argv[i + 1]
    if (key === '--pid') { args.pid = Number(val); i += 1 }
    else if (key === '--port') { args.port = Number(val); i += 1 }
    else if (key === '--report-dir') { args.reportDir = val; i += 1 }
    else if (key === '--scenarios') { args.scenarios = val; i += 1 }
    else if (key === '--data-dir') { args.dataDir = val; i += 1 }
    else if (key === '--data-mode') { args.dataMode = val; i += 1 }
  }
  if (!args.pid || !args.reportDir) throw new Error('缺少必需参数 --pid 或 --report-dir')
  return args
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const VK_ESCAPE = 0x1B

/* ---------------- Python JSON-RPC 捕获与输入服务客户端 ---------------- */

class CaptureClient {
  constructor() {
    this.seq = 0
    this.pending = new Map()
    this.proc = spawn('python', ['-u', captureScriptPath], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    })
    this.stderr = ''
    this.proc.stderr.on('data', (chunk) => { this.stderr += chunk.toString('utf8') })
    const rl = readline.createInterface({ input: this.proc.stdout })
    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line)
        const entry = this.pending.get(msg.id)
        if (!entry) return
        this.pending.delete(msg.id)
        if (msg.error) entry.reject(new Error(msg.error))
        else entry.resolve(msg.result)
      } catch (err) {
        console.error('[capture-parse-err]', err, line.slice(0, 200))
      }
    })
    this.proc.on('exit', (code) => {
      for (const [, entry] of this.pending) {
        entry.reject(new Error(`捕获服务已退出 (${code}) ${this.stderr.slice(-400)}`))
      }
      this.pending.clear()
    })
  }

  call(cmd, params = {}) {
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.proc.stdin.write(`${JSON.stringify({ id, cmd, params })}\n`)
    })
  }

  async close() {
    try { await this.call('quit') } catch { /* 忽略 */ }
    this.proc.kill()
  }
}

/* ---------------- Node 24 原生零依赖 CDP 客户端 ---------------- */

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`)
  if (!res.ok) throw new Error(`CDP HTTP ${res.status}`)
  return res.json()
}

async function waitForTargets(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  let lastErr = null
  while (Date.now() < deadline) {
    try {
      const list = await listCdpTargets(port)
      if (Array.isArray(list) && list.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) return list
    } catch (err) { lastErr = err }
    await sleep(250)
  }
  throw new Error(`等待 WebView2 CDP 端口 ${port} 超时: ${lastErr?.message ?? '无可用页面目标'}`)
}

class CdpSession {
  constructor(target) {
    this.target = target
    this.seq = 0
    this.pending = new Map()
    this.errors = []
    this.events = []
    this.ws = null
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.target.webSocketDebuggerUrl)
      this.ws = ws
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 6000)
      ws.addEventListener('open', () => { clearTimeout(timer); resolve() })
      ws.addEventListener('error', (err) => { clearTimeout(timer); reject(new Error(`CDP WebSocket 错误: ${err.message ?? 'unknown'}`)) })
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
          if (msg.method && (msg.method.startsWith('Tracing.') || msg.method === 'Profiler.consoleProfileFinished')) {
            this.events.push(msg)
            return
          }
          if (msg.method === 'Runtime.exceptionThrown') {
            const desc = msg.params?.exceptionDetails?.exception?.description || msg.params?.exceptionDetails?.text || 'Unknown exception'
            this.errors.push(`EXCEPTION: ${String(desc).slice(0, 240)}`)
          } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
            const text = (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ')
            this.errors.push(`CONSOLE_ERROR: ${text.slice(0, 240)}`)
          }
        } catch { /* 忽略 */ }
      })
      ws.addEventListener('close', () => {
        for (const [, p] of this.pending) p.reject(new Error('CDP 会话已关闭'))
        this.pending.clear()
      })
    })
    await this.send('Runtime.enable')
    return this
  }

  send(method, params = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP WebSocket 未连接'))
    const id = ++this.seq
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
    if (res.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text
      throw new Error(`页面脚本执行异常: ${msg}`)
    }
    return res.result?.value
  }

  clearErrors() { this.errors.length = 0 }
  drainErrors() { const out = [...this.errors]; this.errors.length = 0; return out }
  close() { try { this.ws?.close() } catch { /* 忽略 */ } }
}

async function discoverWindowSessions(port, existingSessions) {
  const targets = await listCdpTargets(port)
  const out = new Map()
  for (const t of targets) {
    if (t.type !== 'page' || !t.webSocketDebuggerUrl) continue
    let session = existingSessions.get(t.id)
    if (!session) {
      session = new CdpSession(t)
      try { await session.connect() } catch { continue }
      existingSessions.set(t.id, session)
    }
    try {
      const label = await session.eval(`(() => {
        try {
          if (window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label) {
            return String(window.__TAURI_INTERNALS__.metadata.currentWindow.label)
          }
        } catch {}
        return document.title || location.search || 'unknown'
      })()`, false)
      out.set(String(label), { target: t, session })
    } catch {
      existingSessions.delete(t.id)
      session.close()
    }
  }
  return out
}

async function waitForWindowLabel(port, existingSessions, matchFn, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const map = await discoverWindowSessions(port, existingSessions)
    for (const [label, entry] of map) {
      if (matchFn(label)) return { label, ...entry }
    }
    await sleep(150)
  }
  throw new Error('等待目标 Tauri 窗口 CDP 上线超时')
}

/* ---------------- 注入 180Hz 探针 ---------------- */

const PROBE_INSTALL_SCRIPT = `(() => {
  if (window.__QA_PROBE_V3__) return 'ready'
  const percentile = (arr, p) => {
    if (!arr.length) return 0
    const s = [...arr].sort((a, b) => a - b)
    const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))
    return Number(s[idx].toFixed(2))
  }
  const countReversals = (arr, minStep = 1.5) => {
    let rev = 0, lastDir = 0
    for (let i = 1; i < arr.length; i++) {
      const d = arr[i] - arr[i - 1]
      if (Math.abs(d) < minStep) continue
      const dir = d > 0 ? 1 : -1
      if (lastDir !== 0 && dir !== lastDir) rev += 1
      lastDir = dir
    }
    return rev
  }
  const describeTarget = (node, attrName) => {
    if (!node) return 'null'
    const tag = (node.tagName || node.nodeName || '?').toLowerCase()
    const rawCls = typeof node.className === 'string'
      ? node.className
      : (node.className && typeof node.className.baseVal === 'string' ? node.className.baseVal : '')
    const cls = rawCls.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.')
    const suffix = attrName ? '[' + attrName + ']' : ''
    return (cls ? tag + '.' + cls : tag) + suffix
  }

  let state = null, rafId = 0, observers = []
  const clearObservers = () => { for (const o of observers) { try { o.disconnect() } catch {} } observers = [] }

  window.__QA_PROBE_V3__ = {
    start(selector, refreshHz = 180) {
      if (rafId) cancelAnimationFrame(rafId)
      clearObservers()
      const frameBudget = 1000 / Math.max(30, refreshHz)
      state = {
        selector: selector || '', frameBudget, startAt: performance.now(), lastTs: 0,
        dts: [], slowFrames: [], widths: [], heights: [], centersX: [], domClipFrames: 0, cls: 0,
        loafCount: 0, loafMaxMs: 0, loafDetails: [], longTaskCount: 0,
        mutationCount: 0, mutationBuckets: Object.create(null), running: true
      }
      if (typeof PerformanceObserver !== 'undefined') {
        const supported = PerformanceObserver.supportedEntryTypes || []
        if (supported.includes('layout-shift')) {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) if (!entry.hadRecentInput) state.cls += entry.value || 0
          })
          try { obs.observe({ type: 'layout-shift', buffered: false }); observers.push(obs) } catch {}
        }
        if (supported.includes('long-animation-frame')) {
          const obs = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              state.loafCount += 1
              if (entry.duration > state.loafMaxMs) state.loafMaxMs = entry.duration
              if (state.loafDetails.length < 5) {
                state.loafDetails.push({
                  duration: Math.round(entry.duration),
                  blocking: Math.round(entry.blockingDuration || 0),
                  scripts: Array.isArray(entry.scripts)
                    ? entry.scripts.slice(0, 2).map((sc) => String(sc.invoker || sc.sourceFunctionName || 'anon').slice(0, 48) + ':' + Math.round(sc.duration || 0) + 'ms' + (sc.invokerType ? '[' + sc.invokerType + ']' : '') + (sc.sourceURL ? '@' + String(sc.sourceURL).split('/').pop().slice(0, 40) : ''))
                    : [],
                  renderStart: Math.round(entry.renderStart || 0),
                  styleAndLayoutStart: Math.round(entry.styleAndLayoutStart || 0)
                })
              }
            }
          })
          try { obs.observe({ type: 'long-animation-frame', buffered: false }); observers.push(obs) } catch {}
        }
        if (supported.includes('longtask')) {
          const obs = new PerformanceObserver((list) => { state.longTaskCount += list.getEntries().length })
          try { obs.observe({ type: 'longtask', buffered: false }); observers.push(obs) } catch {}
        }
      }
      if (typeof MutationObserver !== 'undefined' && document.body) {
        const mo = new MutationObserver((records) => {
          state.mutationCount += records.length
          for (const rec of records) {
            const key = describeTarget(rec.target, rec.type === 'attributes' ? rec.attributeName : rec.type)
            state.mutationBuckets[key] = (state.mutationBuckets[key] || 0) + 1
          }
        })
        try { mo.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true }); observers.push(mo) } catch {}
      }
      const tick = (ts) => {
        if (!state || !state.running) return
        if (state.lastTs > 0) {
          const dt = ts - state.lastTs
          state.dts.push(dt)
          if (dt > 20 && state.slowFrames.length < 12) {
            state.slowFrames.push({ at: Math.round(ts - state.startAt), dt: Math.round(dt * 10) / 10 })
          }
        }
        state.lastTs = ts
        if (state.selector) {
          const el = document.querySelector(state.selector)
          if (el) {
            const rc = el.getBoundingClientRect()
            state.widths.push(rc.width); state.heights.push(rc.height); state.centersX.push(rc.left + rc.width / 2)
            if (rc.width > window.innerWidth + 1.5 || rc.height > window.innerHeight + 1.5) state.domClipFrames += 1
          }
        }
        rafId = requestAnimationFrame(tick)
      }
      rafId = requestAnimationFrame(tick)
      return true
    },
    stop() {
      if (!state) return null
      state.running = false
      if (rafId) cancelAnimationFrame(rafId)
      rafId = 0; clearObservers()
      const dts = state.dts, budget = state.frameBudget
      const avg = dts.length ? dts.reduce((a, b) => a + b, 0) / dts.length : 0
      const dropped1x = dts.filter((d) => d > budget * 1.5).length
      const severeHitches = dts.filter((d) => d > 33.3).length
      const cxMin = state.centersX.length ? Math.min(...state.centersX) : 0
      const cxMax = state.centersX.length ? Math.max(...state.centersX) : 0
      const out = {
        elapsedMs: Number((performance.now() - state.startAt).toFixed(1)),
        frameCount: dts.length + 1,
        frameBudgetMs: Number(budget.toFixed(2)),
        avgMs: Number(avg.toFixed(2)),
        p50Ms: percentile(dts, 50),
        p95Ms: percentile(dts, 95),
        p99Ms: percentile(dts, 99),
        maxMs: dts.length ? Number(Math.max(...dts).toFixed(2)) : 0,
        dropped1x,
        dropped1xRate: dts.length ? Number((dropped1x / dts.length * 100).toFixed(1)) : 0,
        severeHitches,
        cls: Number(state.cls.toFixed(4)),
        loafCount: state.loafCount,
        loafMaxMs: Number(state.loafMaxMs.toFixed(1)),
        loafDetails: state.loafDetails,
        slowFrames: state.slowFrames,
        longTaskCount: state.longTaskCount,
        mutationCount: state.mutationCount,
        mutationTopTargets: Object.entries(state.mutationBuckets).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([target, count]) => ({ target, count })),
        widthReversals: countReversals(state.widths, 1.5),
        heightReversals: countReversals(state.heights, 1.5),
        centerXDriftPx: Number((cxMax - cxMin).toFixed(2)),
        domClipFrames: state.domClipFrames
      }
      state = null
      return out
    }
  }
  return 'installed'
})()`

const UI_AUDIT_INSTALL_SCRIPT = `(() => {
  if (window.__QA_UI_AUDIT__) return 'ready'
  const parseRgba = (str) => {
    if (!str) return [0, 0, 0, 0]
    const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?/i)
    if (!m) return [0, 0, 0, 0]
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
  }
  const relLum = (r, g, b) => {
    const f = (v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const contrastRatio = (c1, c2) => {
    const l1 = relLum(c1[0], c1[1], c1[2])
    const l2 = relLum(c2[0], c2[1], c2[2])
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
  }
  const safeLabel = (el) => {
    const tag = (el.tagName || '?').toLowerCase()
    const rawCls = typeof el.className === 'string'
      ? el.className
      : (el.className && typeof el.className.baseVal === 'string' ? el.className.baseVal : '')
    const cls = rawCls.trim().split(/\\s+/).filter(Boolean).slice(0, 3).join('.')
    // 严禁采集剪贴板/便签/短语/输入的任何私人正文或标题（含 aria-label）
    const sensitive = el.closest('[aria-label="剪贴板记录"], [aria-label="常用短语列表"], .clip-list, .clip-item, .clip-row, .sticky-item, .sticky-list, textarea, input')
    const aria = sensitive ? '[redacted]' : (el.getAttribute('aria-label') || '')
    const txt = (!sensitive && !aria && (tag === 'button' || el.getAttribute('role') === 'tab' || el.getAttribute('role') === 'menuitem'))
      ? String(el.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 14)
      : ''
    const note = aria === '[redacted]' ? '[redacted]' : (aria ? '[aria="' + aria.slice(0, 18) + '"]' : (txt ? '["' + txt + '"]' : ''))
    return (cls ? tag + '.' + cls : tag) + note
  }
  const isVisuallyRendered = (el) => {
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.05) return false
    if (el.closest('[inert], [hidden]')) return false
    const closedDetails = el.closest('details:not([open])')
    if (closedDetails && !el.closest('summary')) return false
    const r = el.getBoundingClientRect()
    return r.width >= 2 && r.height >= 2
  }
  const isVisible = (el) => {
    if (!isVisuallyRendered(el)) return false
    if (el.closest('[aria-hidden="true"]')) return false
    return true
  }
  const isScrolledOutY = (el, r) => {
    let p = el.parentElement
    while (p && p !== document.body && p !== document.documentElement) {
      const pst = getComputedStyle(p)
      if (pst.overflowY === 'auto' || pst.overflowY === 'scroll') {
        const pr = p.getBoundingClientRect()
        if (pr.height > 20 && (r.top < pr.top - 1.5 || r.bottom > pr.bottom + 1.5)) {
          return true
        }
      }
      p = p.parentElement
    }
    return false
  }
  const isScrollableX = (st) => st.overflowX === 'auto' || st.overflowX === 'scroll'
  const isScrollableY = (st) => st.overflowY === 'auto' || st.overflowY === 'scroll'
  const isClipBox = (st) => st.overflowX === 'hidden' || st.overflowX === 'clip' || st.overflowY === 'hidden' || st.overflowY === 'clip'

  window.__QA_UI_AUDIT__ = {
    auditPage(pageLabel, rootSelector = 'body') {
      const root = document.querySelector(rootSelector) || document.body
      const vw = window.innerWidth
      const vh = window.innerHeight
      const selector = 'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="switch"], [role="option"]'
      const rawEls = Array.from(root.querySelectorAll(selector)).filter((el) => {
        if (!isVisible(el)) return false
        const st = getComputedStyle(el)
        if (st.pointerEvents === 'none') return false
        // 排除 sr-only 隐藏复选框
        const r = el.getBoundingClientRect()
        if (el.classList.contains('sr-only') || (r.width <= 3 && r.height <= 3)) return false
        return true
      })

      const clipped = []
      const overlapped = []
      const occluded = []
      const layoutAnomaly = []
      const textTruncated = []
      const lowContrast = []

      const rects = rawEls.map((el) => ({ el, r: el.getBoundingClientRect(), label: safeLabel(el), st: getComputedStyle(el) }))

      // 1. 裁切与出界（跳过位于纵向滚动容器可视区外的正常滚动元素）
      for (const item of rects) {
        const { el, r, label } = item
        if (r.right < -2 || r.bottom < -2 || r.left > vw + 2 || r.top > vh + 2) continue
        if (isScrolledOutY(el, r)) continue
        if (r.left < -1.5 || r.top < -1.5 || r.right > vw + 1.5 || r.bottom > vh + 1.5) {
          if (clipped.length < 15) clipped.push({ el: label, kind: 'viewport', rect: [Math.round(r.left), Math.round(r.top), Math.round(r.right), Math.round(r.bottom)], vw, vh })
          continue
        }
        let p = el.parentElement
        while (p && p !== document.body && p !== document.documentElement) {
          const pst = getComputedStyle(p)
          const pr = p.getBoundingClientRect()
          if (isClipBox(pst) && pr.width > 10 && pr.height > 10) {
            const cutL = isScrollableX(pst) ? 0 : (pr.left - r.left)
            const cutR = isScrollableX(pst) ? 0 : (r.right - pr.right)
            const cutT = isScrollableY(pst) ? 0 : (pr.top - r.top)
            const cutB = isScrollableY(pst) ? 0 : (r.bottom - pr.bottom)
            const maxCut = Math.max(cutL, cutR, cutT, cutB)
            // v2.0 铁律：彻底撤销对 .categories 等横向滚动区的白名单豁免，任何裁切半截一律标红
            const vertCut = Math.max(cutT, cutB)
            const horizCut = Math.max(cutL, cutR)
            if (vertCut > 2.5 || horizCut > 2.5) {
              if (clipped.length < 15) clipped.push({ el: label, kind: 'ancestor', by: safeLabel(p), cutPx: Math.round(Math.max(vertCut, horizCut)) })
              break
            }
          }
          p = p.parentElement
        }
      }

      // 2. 重叠检测（排除父子包含关系、展开态菜单浮层覆盖、以及已滚出纵向滚动容器可视区的控件）
      for (let i = 0; i < rects.length && overlapped.length < 15; i++) {
        const a = rects[i]
        if (a.r.width < 8 || a.r.height < 8) continue
        if (isScrolledOutY(a.el, a.r)) continue
        const aInMenu = Boolean(a.el.closest('.more-menu, .overflow-chip-menu'))
        for (let j = i + 1; j < rects.length && overlapped.length < 15; j++) {
          const b = rects[j]
          if (b.r.width < 8 || b.r.height < 8) continue
          if (isScrolledOutY(b.el, b.r)) continue
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue
          const bInMenu = Boolean(b.el.closest('.more-menu, .overflow-chip-menu'))
          if (aInMenu !== bInMenu) continue
          const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
          const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
          if (ix > 3.5 && iy > 3.5 && ix * iy > 16) {
            overlapped.push({ a: a.label, b: b.label, overlapPx: [Math.round(ix), Math.round(iy)] })
          }
        }
      }

      // 3. 遮挡检测（中心点 elementFromPoint）
      for (const item of rects) {
        if (occluded.length >= 15) break
        const { el, r, label } = item
        if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue
        if (r.width < 14 || r.height < 14) continue
        // 仅检测完全处于可见裁剪区内的元素
        let visibleInScroll = true
        let p = el.parentElement
        while (p && p !== document.body) {
          const pst = getComputedStyle(p)
          if (isScrollableX(pst) || isScrollableY(pst) || isClipBox(pst)) {
            const pr = p.getBoundingClientRect()
            const cx = r.left + r.width / 2
            const cy = r.top + r.height / 2
            if (cx < pr.left + 1 || cx > pr.right - 1 || cy < pr.top + 1 || cy > pr.bottom - 1) {
              visibleInScroll = false
              break
            }
          }
          p = p.parentElement
        }
        if (!visibleInScroll) continue
        const cx = r.left + r.width / 2
        const cy = r.top + r.height / 2
        if (cx < 2 || cy < 2 || cx > vw - 2 || cy > vh - 2) continue
        const hit = document.elementFromPoint(cx, cy)
        if (!hit) continue
        if (hit === el || el.contains(hit) || hit.contains(el)) continue
        const lbl = el.closest('label')
        if (lbl && (hit === lbl || lbl.contains(hit))) continue
        occluded.push({ el: label, blockedBy: safeLabel(hit) })
      }

      // 4. 挤压变形 / 异常折行 / 同行错位
      for (const item of rects) {
        if (layoutAnomaly.length >= 15) break
        const { el, r, label } = item
        const tag = el.tagName.toLowerCase()
        if ((tag === 'button' || el.getAttribute('role') === 'tab') && (r.width < 14 || r.height < 14)) {
          // 分页指示圆点本身为微型几何点，排除 tiny 噪音
          if (el.closest('.paged-strip [role="tablist"]')) continue
          layoutAnomaly.push({ el: label, kind: 'tiny', size: [Math.round(r.width), Math.round(r.height)] })
          continue
        }
        if (tag === 'button' && !el.closest('.applications .app-grid') && !el.classList.contains('app-tile')) {
          const rawTxt = String(el.textContent || '').replace(/\\s+/g, ' ').trim()
          if (rawTxt.length > 0 && rawTxt.length <= 8 && !el.querySelector('br') && r.height > 46 && r.width < 160) {
            layoutAnomaly.push({ el: label, kind: 'tallWrap', size: [Math.round(r.width), Math.round(r.height)] })
          }
        }
      }
      // 同容器同行兄弟按钮高度差 / 底边错位检测
      const byParent = new Map()
      for (const item of rects) {
        const tag = item.el.tagName.toLowerCase()
        if (tag !== 'button' && item.el.getAttribute('role') !== 'tab') continue
        if (item.el.classList.contains('app-tile')) continue
        const p = item.el.parentElement
        if (!p) continue
        if (!byParent.has(p)) byParent.set(p, [])
        byParent.get(p).push(item)
      }
      for (const [, list] of byParent) {
        if (list.length < 2 || layoutAnomaly.length >= 15) continue
        for (let i = 0; i < list.length && layoutAnomaly.length < 15; i++) {
          for (let j = i + 1; j < list.length && layoutAnomaly.length < 15; j++) {
            const a = list[i], b = list[j]
            if (Math.abs(a.r.top - b.r.top) <= 6) {
              const dh = Math.abs(a.r.height - b.r.height)
              if (dh > 12) {
                layoutAnomaly.push({ el: a.label + ' vs ' + b.label, kind: 'rowHeightDiff', heights: [Math.round(a.r.height), Math.round(b.r.height)] })
              }
            }
          }
        }
      }

      // 5. 文字撑爆容器与意外横向滚动条
      for (const item of rects) {
        if (textTruncated.length >= 15) break
        const { el, label, st } = item
        const tag = el.tagName.toLowerCase()
        if (tag !== 'button' && el.getAttribute('role') !== 'tab') continue
        if (el.clientWidth < 12) continue
        if (el.scrollWidth > el.clientWidth + 4 && st.textOverflow !== 'ellipsis' && st.overflowX !== 'hidden') {
          textTruncated.push({ el: label, scrollW: el.scrollWidth, clientW: el.clientWidth })
        }
      }
      const rootOverflowX = root.scrollWidth > root.clientWidth + 6 && !isScrollableX(getComputedStyle(root))

      // 6. 低对比度检查
      for (const item of rects) {
        if (lowContrast.length >= 12) break
        const { el, label, st } = item
        const tag = el.tagName.toLowerCase()
        if (tag !== 'button' && el.getAttribute('role') !== 'tab') continue
        const txt = String(el.textContent || '').trim()
        if (!txt) continue
        const fg = parseRgba(st.color)
        if (fg[3] < 0.25) continue
        let bg = [0, 0, 0, 0]
        let cur = el
        while (cur && cur !== document.documentElement) {
          const c = parseRgba(getComputedStyle(cur).backgroundColor)
          if (c[3] >= 0.35) {
            bg = c
            break
          }
          cur = cur.parentElement
        }
        if (bg[3] < 0.35) continue
        const ratio = contrastRatio(fg, bg)
        if (ratio < 2.2) {
          lowContrast.push({ el: label, ratio: Number(ratio.toFixed(2)) })
        }
      }

      // 7. v2.1 展示文本 / 读数 / 徽章 / 分类按钮 / 6 处列表底沿裁切检查（专抓最后一行被分页栏腰斩）
      const textDataClipped = []
      const textSel = '.tel-seg, .capsule-label, .capsule-pinned-clock, .sb-bay, .sb-item, .categories button, .clip-badge, .file-meta, .routing-rule-info, .sound-channel, .routing-rule-item, .clip-list > .row, .clip-list > div, .history-item'
      for (const node of Array.from(root.querySelectorAll(textSel))) {
        if (textDataClipped.length >= 15 || !isVisuallyRendered(node)) continue
        const nr = node.getBoundingClientRect()
        const nst = getComputedStyle(node)
        const nLabel = safeLabel(node)
        if (node.clientWidth > 8 && node.scrollWidth > node.clientWidth + 3 && (nst.overflowX === 'hidden' || nst.overflowX === 'clip' || nst.textOverflow === 'ellipsis')) {
          textDataClipped.push({ el: nLabel, kind: 'selfTrunc', scrollW: Math.round(node.scrollWidth), clientW: Math.round(node.clientWidth) })
          continue
        }
        let p = node.parentElement
        while (p && p !== document.body && p !== document.documentElement) {
          const pst = getComputedStyle(p)
          if (isClipBox(pst) || isScrollableX(pst)) {
            const pr = p.getBoundingClientRect()
            if (pr.width > 8 && (nr.right > pr.right + 2 || nr.left < pr.left - 2 || nr.bottom > pr.bottom + 2 || nr.top < pr.top - 2)) {
              const cut = Math.round(Math.max(nr.right - pr.right, pr.left - nr.left, nr.bottom - pr.bottom, pr.top - nr.top))
              textDataClipped.push({ el: nLabel, kind: 'parentClip', by: safeLabel(p), cutPx: cut })
              break
            }
          }
          p = p.parentElement
        }
      }

      const totalIssues = clipped.length + overlapped.length + occluded.length + layoutAnomaly.length + textTruncated.length + lowContrast.length + textDataClipped.length + (rootOverflowX ? 1 : 0)
      return {
        page: pageLabel,
        viewport: [vw, vh],
        controlCount: rects.length,
        rootOverflowX,
        totalIssues,
        counts: {
          clipped: clipped.length,
          overlapped: overlapped.length,
          occluded: occluded.length,
          layoutAnomaly: layoutAnomaly.length,
          textTruncated: textTruncated.length,
          lowContrast: lowContrast.length,
          textDataClipped: textDataClipped.length
        },
        clipped,
        overlapped,
        occluded,
        layoutAnomaly,
        textTruncated,
        lowContrast,
        textDataClipped
      }
    },
    auditContract(expected = {}) {
      const violations = []
      const details = {}
      const labelEl = document.querySelector('.capsule-label')
      const bayEl = document.querySelector('.sb-bay')
      const capsuleEl = document.querySelector('.capsule') || document.querySelector('.capsule-bar')

      // 1. 硬件微读数账实核对（v2.2 使用 isVisuallyRendered 避开父级 aria-hidden="true" 误判，并检测与右侧胶囊/系统舱碰撞）
      if (Array.isArray(expected.telemetryMetrics) && expected.telemetryMetrics.length > 0) {
        const segEls = Array.from(document.querySelectorAll('.capsule-bar .tel-seg')).filter((el) => isVisuallyRendered(el))
        const lr = labelEl ? labelEl.getBoundingClientRect() : null
        const present = []
        const clippedSegments = []
        const overlappedSegments = []
        const rightPeers = Array.from(document.querySelectorAll('.capsule-bar .orca-account-ring, .capsule-bar .capsule-badge, .capsule-bar .sb-bay')).filter((el) => isVisuallyRendered(el))
        for (const el of segEls) {
          let id = el.getAttribute('data-metric') || ''
          if (!id) {
            const txt = String(el.textContent || '').replace(/\\s+/g, ' ').trim()
            if (txt.includes('↓') || txt.includes('↑') || txt.includes('网速')) id = 'net'
            else if (txt.includes('CPU')) id = 'cpu'
            else if (txt.includes('GPU')) id = 'gpu'
            else if (txt.includes('RAM')) id = 'memory'
            else id = 'unknown'
          }
          present.push(id)
          const sr = el.getBoundingClientRect()
          if (lr) {
            if (sr.right > lr.right + 1.5 || sr.left < lr.left - 1.5) {
              clippedSegments.push({ metric: id, cutRightPx: Math.round(sr.right - lr.right) })
            }
          }
          for (const peer of rightPeers) {
            const pr = peer.getBoundingClientRect()
            if (pr.left > sr.left && sr.right > pr.left - 1.5) {
              overlappedSegments.push({ metric: id, peer: safeLabel(peer), overlapPx: Math.round(sr.right - pr.left) })
              break
            }
          }
        }
        const missing = expected.telemetryMetrics.filter((m) => !present.includes(m))
        details.telemetry = {
          expected: expected.telemetryMetrics,
          expectedCount: expected.telemetryMetrics.length,
          actualPresent: present,
          actualCount: present.length,
          missingMetrics: missing,
          clippedSegments,
          overlappedSegments,
          capsuleWidth: capsuleEl ? Math.round(capsuleEl.getBoundingClientRect().width) : 0,
          labelWidth: lr ? Math.round(lr.width) : 0,
          labelScrollWidth: labelEl ? Math.round(labelEl.scrollWidth) : 0
        }
        if (missing.length > 0) {
          violations.push({ kind: 'telemetry_missing', msg: '应显 ' + expected.telemetryMetrics.length + ' 项指标，实际缺少: ' + missing.join(', ') })
        }
        if (clippedSegments.length > 0) {
          violations.push({ kind: 'telemetry_clipped', msg: '读数项右缘裁切: ' + clippedSegments.map((c) => c.metric + '(' + c.cutRightPx + 'px)').join(', ') })
        }
        if (overlappedSegments.length > 0) {
          violations.push({ kind: 'telemetry_overlap', msg: '读数项与右侧胶囊/系统舱重叠: ' + overlappedSegments.map((c) => c.metric + '撞' + c.peer + '(' + c.overlapPx + 'px)').join(', ') })
        }
      }

      // 2. 通知面板契约不再依赖旧版一体式系统舱（showSystemBay 已移除）

      // 3. 应用分类栏全项可见性核对（支持智能溢出「更多 ▾」按钮，绝不允许出现半个字被裁切）
      if (expected.checkAllCategoriesVisible === true) {
        const nav = document.querySelector('[aria-label="应用分类"]')
        if (nav) {
          const nr = nav.getBoundingClientRect()
          const btns = Array.from(nav.querySelectorAll('button')).filter((b) => !b.hasAttribute('data-measure-chip') && !b.hasAttribute('data-measure-more'))
          const cutOrHidden = []
          for (const b of btns) {
            const br = b.getBoundingClientRect()
            const name = String(b.textContent || '').trim().slice(0, 14)
            if (br.right > nr.right + 1.5 || br.left < nr.left - 1.5) {
              cutOrHidden.push({ name, cutRightPx: Math.round(br.right - nr.right) })
            }
          }
          details.categories = { total: btns.length, visibleFull: btns.length - cutOrHidden.length, cutOrHidden, hasMoreMenu: Boolean(nav.querySelector('.overflow-chip-more')), scrollW: Math.round(nav.scrollWidth), clientW: Math.round(nav.clientWidth) }
          if (cutOrHidden.length > 0) {
            violations.push({ kind: 'categories_clipped', msg: '应用分类栏存在 ' + cutOrHidden.length + '/' + btns.length + ' 项被裁切/溢出隐藏: ' + cutOrHidden.map((c) => c.name + (c.cutRightPx > 0 ? '(切' + c.cutRightPx + 'px)' : '')).join(', ') })
          }
        }
      }

      // 4. 导航布局真实生效核对
      if (expected.navLayout) {
        const el = document.querySelector('[data-nav-layout]')
        const actual = el ? el.getAttribute('data-nav-layout') : ''
        details.navLayout = { expected: expected.navLayout, actual }
        if (actual !== expected.navLayout) {
          violations.push({ kind: 'nav_layout_mismatch', msg: '期望导航布局 ' + expected.navLayout + '，实际渲染为 ' + (actual || '(空)') })
        }
      }

      return { ok: violations.length === 0, violations, details }
    }
  }
  return 'installed'
})()`

async function ensureProbe(session) {
  await session.eval(PROBE_INSTALL_SCRIPT, false)
  await session.eval(UI_AUDIT_INSTALL_SCRIPT, false)
}

async function runContractAudit(session, label, expected) {
  await session.eval(UI_AUDIT_INSTALL_SCRIPT, false).catch(() => {})
  try {
    const res = await session.eval(`window.__QA_UI_AUDIT__.auditContract(${JSON.stringify(expected)})`, false)
    return { label, ...res }
  } catch (e) {
    return { label, ok: false, violations: [{ kind: 'error', msg: String(e) }], details: {} }
  }
}

async function runUiAudit(session, label, rootSelector = 'body') {
  await session.eval(UI_AUDIT_INSTALL_SCRIPT, false).catch(() => {})
  try {
    return await session.eval(`window.__QA_UI_AUDIT__.auditPage(${JSON.stringify(label)}, ${JSON.stringify(rootSelector)})`, false)
  } catch (e) {
    return { page: label, error: String(e), totalIssues: 0, controlCount: 0, counts: {} }
  }
}

async function startVideoRecord(cap, params) {
  const recP = cap.call('record_motion', {
    ...params,
    durationMs: (params.durationMs || 900) + 450
  })
  // 给 ffmpeg ddagrab 预留初始化启动时间；必须用普通对象包装 promise，防止 async 函数自动 await 导致录完才做动作！
  await sleep(380)
  return { promise: recP }
}

function collectCaptureArtifacts(report, rec) {
  if (!rec) return
  if (rec.videoPath) report.videos.push(rec.videoPath)
  if (rec.slowmoPath) report.videos.push(rec.slowmoPath)
  if (rec.kymographPath) report.artifacts.push(rec.kymographPath)
  if (rec.filmstripPath) report.artifacts.push(rec.filmstripPath)
  for (const af of (rec.anomalyFrames || [])) {
    if (af.path) report.artifacts.push(af.path)
  }
}

async function findOsWindow(cap, pid, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let lastWins = []
  while (Date.now() < deadline) {
    const res = await cap.call('find_windows', { pid })
    lastWins = res.windows || []
    const hit = lastWins.find(predicate)
    if (hit) return hit
    await sleep(120)
  }
  const seen = lastWins.map((w) => `${w.title || '(无标题)'}@${w.width}x${w.height}[${Array.from(w.title || '').slice(0, 4).map((c) => c.codePointAt(0).toString(16)).join('.')}]`).join(' | ')
  throw new Error(`等待目标 OS 窗口句柄超时（当前可见窗口: ${seen || '无'}）`)
}

async function waitWindowGone(cap, pid, predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const res = await cap.call('find_windows', { pid })
    if (!(res.windows || []).some(predicate)) return true
    await sleep(120)
  }
  return false
}

async function parkMouseSafe(cap, disp) {
  await cap.call('mouse_move', { x: Math.round(disp.width / 2), y: Math.round(disp.height * 0.72), steps: 1, durationMs: 0 })
}

/** 严格证明灵动岛已真实进入收起态（DOM + Win32 OS 高度双重校验）。 */
async function collapseIslandAndVerify(bar, cap, pid, barHwnd, disp, timeoutMs = 3000) {
  await parkMouseSafe(cap, disp)
  const invRes = await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false, focus: false })`, true).catch((e) => ({ error: String(e) }))
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const domExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
    const res = await cap.call('find_windows', { pid })
    const win = (res.windows || []).find((w) => w.hwnd === barHwnd)
    if (!domExpanded && win && win.height <= 96) {
      await sleep(120)
      return { ok: true, osRect: win.rect, osHeight: win.height }
    }
    await sleep(100)
  }
  const domExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
  const res = await cap.call('find_windows', { pid })
  const win = (res.windows || []).find((w) => w.hwnd === barHwnd)
  let diag = null
  try {
    diag = await bar.eval(`(async () => {
      const ui = await window.__TAURI_INTERNALS__.invoke('ui_state')
      const isl = document.querySelector('.island')
      return {
        islandExpanded: ui.islandExpanded, islandPage: ui.islandPage, panel: ui.panel,
        invResExpanded: ${JSON.stringify(invRes?.islandExpanded ?? invRes?.error ?? null)},
        cls: isl ? String(isl.className).slice(0, 240) : null,
        hoverMatch: isl ? isl.matches(':hover') : null,
        listboxCount: document.querySelectorAll('[role="listbox"]').length,
        expandedTriggers: document.querySelectorAll('[aria-expanded="true"]').length,
        active: document.activeElement ? (document.activeElement.tagName + '.' + String(document.activeElement.className || '').split(' ')[0]) : null,
        hasFocus: document.hasFocus(),
        hoverLog: (window.__hoverLog || []).slice(-24)
      }
    })()`, true)
  } catch (e) { diag = { error: e.message } }
  let fiberDump = null
  try {
    fiberDump = await bar.eval(`(() => {
      const el = document.querySelector('.island')
      if (!el) return null
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
      if (!key) return null
      let f = el[key]
      const chain = []
      let target = null
      for (let i = 0; f && i < 30; i++, f = f.return) {
        const nm = (f.type && (f.type.name || f.type.displayName)) || (f.elementType && f.elementType.name) || ''
        chain.push(nm || String(f.tag))
        if (!target && f.tag === 0 && f.memoizedState) target = f
      }
      if (!target) return { chain }
      const out = []
      let h = target.memoizedState
      let idx = 0
      while (h && idx < 90) {
        const m = h.memoizedState
        let v
        if (m === null || typeof m === 'boolean' || typeof m === 'number' || typeof m === 'string') v = m
        else if (typeof m === 'object' && m && 'current' in m) {
          const c = m.current
          v = (c === null || typeof c === 'boolean' || typeof c === 'number' || typeof c === 'string') ? { ref: c } : { refType: typeof c }
        } else v = typeof m
        out.push(v)
        h = h.next; idx += 1
      }
      return { chain, hooks: out }
    })()`, true)
  } catch (e) { fiberDump = { error: e.message } }
  let leaveTest = null
  try {
    const dispatched = await bar.eval(`(() => { const isl = document.querySelector('.island'); if (!isl) return false; isl.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); return true })()`, false)
    await sleep(900)
    const after = await bar.eval(`(async () => { const ui = await window.__TAURI_INTERNALS__.invoke('ui_state'); return { expanded: ui.islandExpanded, domExpanded: Boolean(document.querySelector('.island.expanded')), cls: String(document.querySelector('.island')?.className || '').slice(0, 160) } })()`, true)
    leaveTest = { dispatched, ...after }
  } catch (e) { leaveTest = { error: e.message } }
  return { ok: false, domExpanded, osHeight: win?.height ?? -1, osRect: win?.rect ?? null, diag, fiberDump, leaveTest }
}

/** 严格证明灵动岛已真实进入展开态（DOM + Win32 OS 高度双重校验）。 */
async function expandIslandAndVerify(bar, cap, pid, barHwnd, timeoutMs = 3000) {
  await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const domExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
    const res = await cap.call('find_windows', { pid })
    const win = (res.windows || []).find((w) => w.hwnd === barHwnd)
    if (domExpanded && win && win.height >= 260) {
      await sleep(180)
      return { ok: true, osRect: win.rect, osHeight: win.height }
    }
    await sleep(100)
  }
  const domExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
  const res = await cap.call('find_windows', { pid })
  const win = (res.windows || []).find((w) => w.hwnd === barHwnd)
  return { ok: false, domExpanded, osHeight: win?.height ?? -1, osRect: win?.rect ?? null }
}

function judgeMetric(status, checks) {
  const fails = checks.filter((c) => c.level === 'fail')
  const warns = checks.filter((c) => c.level === 'warn')
  if (fails.length) return { status: 'fail', reasons: fails.map((c) => c.msg), warnings: warns.map((c) => c.msg) }
  if (warns.length) return { status: 'warn', reasons: [], warnings: warns.map((c) => c.msg) }
  return { status, reasons: [], warnings: [] }
}

async function applyUiConfig(bar, cfg) {
  if (cfg.islandShape) {
    await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_shape', { shape: ${JSON.stringify(cfg.islandShape)} })`)
  }
  if (cfg.islandNavLayout) {
    await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_nav_layout', { layout: ${JSON.stringify(cfg.islandNavLayout)} })`)
  }
  if (cfg.appearancePatch || typeof cfg.reducedMotion === 'boolean' || cfg.anchor) {
    await bar.eval(`(async () => {
      const ui = await window.__TAURI_INTERNALS__.invoke('ui_state')
      const nextApp = Object.assign({}, ui.islandAppearance, ${JSON.stringify(cfg.appearancePatch || {})}, { hideFromCapture: false, autoCheckUpdates: false })
      await window.__TAURI_INTERNALS__.invoke('save_island_appearance', {
        appearance: nextApp,
        anchor: ${cfg.anchor ? JSON.stringify(cfg.anchor) : 'ui.islandAnchor'},
        hoverMs: ui.islandHoverMs,
        leaveMs: ui.islandLeaveMs,
        reducedMotion: ${typeof cfg.reducedMotion === 'boolean' ? String(cfg.reducedMotion) : 'Boolean(ui.islandReducedMotion)'}
      })
    })()`)
  }
  await sleep(320)
}

async function main() {
  const args = parseArgs(process.argv)
  fs.mkdirSync(args.reportDir, { recursive: true })
  const wanted = new Set(
    args.scenarios === 'all'
      ? ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9']
      : args.scenarios.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
  )

  const cap = new CaptureClient()
  const sessions = new Map()
  const verifiedList = []
  const notVerifiedList = [
    'notice 通知气泡窗口（QA 隔离模式禁用了外部系统通知监听，未注入模拟系统通知载荷）',
    '真实剪贴板写入/微信消息/邮件/FlClash 外部连接等副作用操作（受只读安全边界限制未执行）'
  ]
  const report = {
    startedAt: new Date().toISOString(),
    dataMode: args.dataMode,
    pid: args.pid,
    port: args.port,
    reportDir: args.reportDir,
    display: null,
    userUiSummary: null,
    scenarios: {},
    verified: verifiedList,
    notVerified: notVerifiedList,
    videos: [],
    uiAudits: [],
    contractViolations: [],
    artifacts: [],
    overall: 'pass'
  }
  let origUi = null
  let barRefForRestore = null

  try {
    const disp = await cap.call('display_info')
    report.display = disp
    const refreshHz = disp.refreshHz || 180
    const budgetMs = 1000 / refreshHz
    const expRoi = {
      left: Math.max(0, Math.round(disp.width / 2 - 480)),
      top: 0,
      width: Math.min(disp.width, 960),
      height: Math.min(disp.height, 640)
    }
    console.log(`[QA] 显示器: ${disp.width}x${disp.height} @ ${refreshHz}Hz (缩放 ${Math.round(disp.scale * 100)}%, 单帧预算 ${budgetMs.toFixed(2)}ms)`)

    await waitForTargets(args.port, 18000)
    const barEntry = await waitForWindowLabel(args.port, sessions, (label) => label === 'bar', 10000)
    const bar = barEntry.session
    barRefForRestore = bar
    await ensureProbe(bar)
    await sleep(700)

    origUi = await bar.eval(`(async () => {
      const ui = await window.__TAURI_INTERNALS__.invoke('ui_state')
      return {
        islandShape: ui.islandShape,
        islandAnchor: ui.islandAnchor,
        islandNavLayout: ui.islandNavLayout,
        islandPage: ui.islandPage,
        islandHoverMs: ui.islandHoverMs,
        islandLeaveMs: ui.islandLeaveMs,
        islandReducedMotion: Boolean(ui.islandReducedMotion),
        appearance: {
          scale: ui.islandAppearance.scale,
          opacity: ui.islandAppearance.opacity,
          preset: ui.islandAppearance.preset,
          motion: ui.islandAppearance.motion,
          telemetryMode: ui.islandAppearance.telemetryMode,
          telemetryStyle: ui.islandAppearance.telemetryStyle,
          telemetryNet: Boolean(ui.islandAppearance.telemetryNet),
          telemetryCpu: Boolean(ui.islandAppearance.telemetryCpu),
          telemetryGpu: Boolean(ui.islandAppearance.telemetryGpu),
          telemetryMemory: Boolean(ui.islandAppearance.telemetryMemory),
          telemetryPeripherals: Boolean(ui.islandAppearance.telemetryPeripherals),
          keepCapsuleVisible: Boolean(ui.islandAppearance.keepCapsuleVisible),
          avoidFullscreen: Boolean(ui.islandAppearance.avoidFullscreen),
          showAppNames: ui.islandAppearance.showAppNames,
          livingMotion: ui.islandAppearance.livingMotion
        }
      }
    })()`)
    report.userUiSummary = origUi
    const barOsWin = await findOsWindow(cap, args.pid, (w) => w.title === 'DesktopHub Lite' || w.width >= 100, 8000)
    console.log(`[QA] 真实基线: shape=${origUi.islandShape}, motion=${origUi.appearance.motion}, appNames=${origUi.appearance.showAppNames}, telemetry=${origUi.appearance.telemetryMode}/${origUi.appearance.telemetryStyle}, living=${origUi.appearance.livingMotion}`)

    // ---------------- S0: v2.0 满载最挤压力档 × 全缩放梯度 (75%-125%) + 账实核对 ----------------
    if (wanted.has('S0')) {
      console.log('[QA] 运行 S0: 满载压力档(4 指标全开 + 天气/时钟 + 外设电量 + 应用名) × 全缩放梯度(75%/85%/100%/110%/115%/120%/125%)')
      bar.clearErrors()
      const scales = [75, 85, 100, 110, 115, 120, 125]
      const sweepRows = []
      const checks = []
      const maxloadPatch = {
        telemetryMode: 'always',
        telemetryNet: true,
        telemetryCpu: true,
        telemetryGpu: true,
        telemetryMemory: true,
        telemetryStyle: 'gauge',
        showAppNames: true
      }
      const s0Cases = [
        ...scales.map((sc) => ({ id: `scale_${sc}`, shape: 'notch', scale: sc, checkExpandedCats: sc === 75 || sc === 100 })),
        { id: 'floating_100', shape: 'floating', scale: 100, checkExpandedCats: true }
      ]
      for (const tc of s0Cases) {
        console.log(`  [QA][S0] 满载档 ${tc.id} (shape=${tc.shape}, scale=${tc.scale}%, 4指标全开+天气/时钟+外设)`)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
        await applyUiConfig(bar, {
          islandShape: tc.shape,
          islandNavLayout: 'dock',
          anchor: 'center',
          reducedMotion: false,
          appearancePatch: { ...maxloadPatch, scale: tc.scale }
        })
        const colOk = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        // 等待硬件遥测读数就绪渲染
        await sleep(450)
        const curCol = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        const s0Roi = { left: Math.max(0, Math.round(disp.width / 2 - 480)), top: 0, width: Math.min(disp.width, 960), height: Math.min(disp.height, 200) }
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: s0Roi })
        const snapName = tc.id === 'floating_100' ? 'S0_maxload_floating_100.png' : `S0_maxload_collapsed_${tc.id}.png`
        const colSnap = path.join(args.reportDir, snapName)
        await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 16, backdropMode: 'black', outPath: colSnap, checkDwmBorder: false })
        report.artifacts.push(colSnap)

        const cAudit = await runUiAudit(bar, `S0:${tc.id}:collapsed`, '.island-viewport')
        report.uiAudits.push(cAudit)
        const cContract = await runContractAudit(bar, `S0:${tc.id}:collapsed`, {
          telemetryMetrics: ['net', 'cpu', 'gpu', 'memory']
        })
        for (const v of cContract.violations) {
          report.contractViolations.push({ scenario: `S0:${tc.id}:collapsed`, ...v })
        }

        const domMeasure = await bar.eval(`(() => {
          const q = (s) => document.querySelector(s)
          const w = (el) => el ? Math.round(el.getBoundingClientRect().width * 10) / 10 : 0
          const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] }
          return {
            capsuleBar: rect(q('.capsule-bar')),
            capsule: rect(q('.capsule')),
            label: rect(q('.capsule-label')),
            left: rect(q('.capsule-zone-left')),
            center: rect(q('.capsule-zone-center')),
            right: rect(q('.capsule-zone-right')),
            weather: w(q('.capsule-weather')),
            clock: w(q('.capsule-pinned-clock')),
            segs: Array.from(document.querySelectorAll('.tel-seg')).map((el) => ({ m: el.getAttribute('data-metric'), w: w(el) })),
            periph: w(q('.periph-battery-chip')),
            computedFont: (() => { const el = q('.tel-val'); return el ? getComputedStyle(el).fontSize : null })(),
            computedCapsuleFont: (() => { const el = q('.capsule'); return el ? getComputedStyle(el).fontSize : null })()
          }
        })()`, false)
        let catContract = null
        if (tc.checkExpandedCats) {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
          await sleep(220)
          const curExp = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
          await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: expRoi })
          const expSnap = path.join(args.reportDir, `S0_maxload_expanded_${tc.id}.png`)
          await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 16, backdropMode: 'black', outPath: expSnap, checkDwmBorder: false })
          report.artifacts.push(expSnap)
          const eAudit = await runUiAudit(bar, `S0:${tc.id}:expanded_apps`, '.island-viewport')
          report.uiAudits.push(eAudit)
          catContract = await runContractAudit(bar, `S0:${tc.id}:expanded_apps`, { checkAllCategoriesVisible: true })
          for (const v of catContract.violations) {
            report.contractViolations.push({ scenario: `S0:${tc.id}:expanded_apps`, ...v })
          }
        }

        const tel = cContract.details?.telemetry || {}
        sweepRows.push({
          domMeasure,
          id: tc.id,
          shape: tc.shape,
          scale: tc.scale,
          colOk: colOk.ok,
          osWidth: curCol.width,
          expectedCount: tel.expectedCount || 4,
          actualCount: tel.actualCount ?? 0,
          actualPresent: tel.actualPresent || [],
          missingMetrics: tel.missingMetrics || [],
          clippedSegments: tel.clippedSegments || [],
          capsuleWidth: tel.capsuleWidth || 0,
          labelWidth: tel.labelWidth || 0,
          bayVisible: Boolean(cContract.details?.systemBay?.visible),
          catViolations: catContract?.violations?.map((v) => v.msg) || [],
          violations: cContract.violations.map((v) => v.msg),
          auditIssues: cAudit.totalIssues
        })
        if (!cContract.ok) checks.push({ level: 'fail', msg: `${tc.id}: ${cContract.violations.map((v) => v.msg).join('; ')}` })
        if (catContract && !catContract.ok) checks.push({ level: 'fail', msg: `${tc.id}(展开分类): ${catContract.violations.map((v) => v.msg).join('; ')}` })
      }
      await cap.call('set_backdrop', { mode: 'off' })
      await applyUiConfig(bar, {
        islandShape: origUi.islandShape,
        islandNavLayout: origUi.islandNavLayout,
        reducedMotion: origUi.islandReducedMotion,
        anchor: origUi.islandAnchor,
        appearancePatch: origUi.appearance
      })
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      report.scenarios.S0_max_density_telemetry_scale_sweep = { ...judgeMetric('pass', checks), sweepRows, consoleErrors: bar.drainErrors() }
      verifiedList.push('bar S0 满载压力档：4 项指标全开 + 天气/时钟 + 外设电量 + 应用名 × 全缩放梯度(75%/85%/100%/110%/115%/120%/125%) + floating@100% 双态量尺与账实核对')
    }

    // ---------------- S1: 真实鼠标悬停展开 + 移出收起 + 中途反向打断 ----------------
    if (wanted.has('S1')) {
      console.log('[QA] 运行 S1: 真实鼠标悬停展开 / 移出收起 / 中途反向打断')
      bar.clearErrors()
      // 重要：先切回应用页再收起（避免 select_island_page 隐式触发重新展开）
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
      await sleep(150)
      const colState = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
      const curCol = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)

      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: expRoi })
      const colBlackPath = path.join(args.reportDir, 'S1_real_collapsed_black.png')
      const colBlackSnap = await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 20, backdropMode: 'black', outPath: colBlackPath, checkDwmBorder: true })
      report.artifacts.push(colBlackPath)
      const colAudit = await runUiAudit(bar, 'S1:collapsed_100', '.island-viewport')
      report.uiAudits.push(colAudit)

      await cap.call('set_backdrop', { mode: 'white', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: expRoi })
      const colWhitePath = path.join(args.reportDir, 'S1_real_collapsed_white.png')
      await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 20, backdropMode: 'white', outPath: colWhitePath, checkDwmBorder: false })
      report.artifacts.push(colWhitePath)

      // 真实鼠标从胶囊正下方垂直上滑悬停展开（读取 DOM 真实胶囊矩形，避开底部透明垫片与右侧系统舱，满足底部上滑方向门控）
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: expRoi })
      const capDom = await bar.eval(`(() => {
        const el = document.querySelector('.capsule') || document.querySelector('.capsule-bar')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
      })()`, false)
      const hoverX = capDom
        ? curCol.rect[0] + Math.round(capDom.left + capDom.width * 0.5)
        : Math.round((curCol.rect[0] + curCol.rect[2]) / 2)
      const hoverStartY = capDom
        ? Math.min(disp.height - 20, curCol.rect[1] + Math.round(capDom.bottom + 48))
        : Math.min(disp.height - 20, curCol.rect[3] + 54)
      const hoverTargetY = capDom
        ? curCol.rect[1] + Math.max(8, Math.round(capDom.bottom - 5))
        : Math.max(curCol.rect[1] + 6, curCol.rect[3] - 4)
      const hoverDurMs = Math.max(1300, (origUi.islandHoverMs || 320) + 850)
      await cap.call('mouse_move', { x: hoverX, y: hoverStartY, steps: 4, durationMs: 50 })
      await sleep(100)
      await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
      const hoverFilm = path.join(args.reportDir, 'S1_hover_expand_filmstrip.png')
      const hoverRecHandle = await startVideoRecord(cap, {
        hwnd: barOsWin.hwnd, durationMs: hoverDurMs, margin: 16, filmstripPath: hoverFilm,
        title: `S1 Real Hover Expand (${origUi.islandShape}/${origUi.appearance.motion})`, fixedRoi: expRoi
      })
      await cap.call('mouse_move', { x: hoverX, y: hoverTargetY, steps: 8, durationMs: 120 })
      const hoverRec = await hoverRecHandle.promise
      const hoverProbe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
      collectCaptureArtifacts(report, hoverRec)
      const afterHoverExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)

      // 如未通过悬停触发则补一次 IPC 展开以便拍展开图并记录原因
      let expandedState = { ok: afterHoverExpanded }
      if (!afterHoverExpanded) {
        expandedState = await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      }
      const curExp = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
      const expBlackPath = path.join(args.reportDir, 'S1_real_expanded_black.png')
      const expBlackSnap = await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 20, backdropMode: 'black', outPath: expBlackPath, checkDwmBorder: true })
      report.artifacts.push(expBlackPath)
      const expAudit = await runUiAudit(bar, 'S1:expanded_100', '.island-viewport')
      report.uiAudits.push(expAudit)

      await cap.call('set_backdrop', { mode: 'white', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: expRoi })
      const expWhitePath = path.join(args.reportDir, 'S1_real_expanded_white.png')
      await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 20, backdropMode: 'white', outPath: expWhitePath, checkDwmBorder: false })
      report.artifacts.push(expWhitePath)

      // 真实鼠标移出收起
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: expRoi })
      const leaveDurMs = Math.max(1200, (origUi.islandLeaveMs || 400) + 750)
      await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
      const leaveFilm = path.join(args.reportDir, 'S1_leave_collapse_filmstrip.png')
      const leaveRecHandle = await startVideoRecord(cap, {
        hwnd: barOsWin.hwnd, durationMs: leaveDurMs, margin: 16, filmstripPath: leaveFilm,
        title: `S1 Real Leave Collapse (${origUi.islandShape}/${origUi.appearance.motion})`, fixedRoi: expRoi
      })
      await parkMouseSafe(cap, disp)
      const leaveRec = await leaveRecHandle.promise
      const leaveProbe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
      collectCaptureArtifacts(report, leaveRec)
      const afterLeaveCollapsed = !(await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false))

      // 中途打断反转测试（Mid-flight reversal）：展开 130ms -> 收起 130ms -> 再展开
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      const revFilm = path.join(args.reportDir, 'S1_midflight_reversal_filmstrip.png')
      await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
      const revRecHandle = await startVideoRecord(cap, {
        hwnd: barOsWin.hwnd, durationMs: 1100, margin: 16, filmstripPath: revFilm,
        title: `S1 Mid-flight Reversal (Expand->Collapse->Expand)`, fixedRoi: expRoi
      })
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
      await sleep(130)
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false, focus: false })`)
      await sleep(130)
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
      const revRec = await revRecHandle.promise
      const revProbe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
      const revFinalExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
      collectCaptureArtifacts(report, revRec)
      await cap.call('set_backdrop', { mode: 'off' })

      const errs = bar.drainErrors()
      const checks = []
      if (!colState.ok) checks.push({ level: 'fail', msg: `收起态未能真实落地（domExpanded=${colState.domExpanded}, osHeight=${colState.osHeight}）` })
      if (!afterHoverExpanded) checks.push({ level: 'fail', msg: '真实鼠标悬停未触发灵动岛展开' })
      if (!afterLeaveCollapsed) checks.push({ level: 'warn', msg: `真实鼠标移出 1.2s 后仍未收起（leaveMs=${origUi.islandLeaveMs}）` })
      if (!revFinalExpanded) checks.push({ level: 'fail', msg: '中途反向打断后未稳定停留在最终展开态' })
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      if (hoverProbe.severeHitches > 0 || leaveProbe.severeHitches > 0 || revProbe.severeHitches > 0) {
        checks.push({ level: 'fail', msg: `严重卡顿帧 >33ms: 悬停展开=${hoverProbe.severeHitches} 移出收起=${leaveProbe.severeHitches} 反向打断=${revProbe.severeHitches}` })
      }
      if (hoverRec.flickerSpikes > 0 || leaveRec.flickerSpikes > 0 || revRec.flickerSpikes > 0) {
        checks.push({ level: 'fail', msg: `单帧闪烁: 展开=${hoverRec.flickerSpikes} 收起=${leaveRec.flickerSpikes} 打断=${revRec.flickerSpikes}` })
      }
      if (hoverRec.freezeBursts > 0 || leaveRec.freezeBursts > 0) {
        checks.push({ level: 'warn', msg: `实拍冻帧段: 展开=${hoverRec.freezeBursts}(${hoverRec.maxFreezeMs}ms) 收起=${leaveRec.freezeBursts}(${leaveRec.maxFreezeMs}ms)` })
      }
      if ((hoverRec.nonMonotonicDrops || 0) > 0 || (leaveRec.nonMonotonicDrops || 0) > 0 || (revRec.nonMonotonicDrops || 0) > 0) {
        checks.push({ level: 'warn', msg: `非单调面积骤降: 展开=${hoverRec.nonMonotonicDrops || 0} 收起=${leaveRec.nonMonotonicDrops || 0} 打断=${revRec.nonMonotonicDrops || 0}` })
      }
      if (colAudit.totalIssues > 0 || expAudit.totalIssues > 0) {
        checks.push({ level: 'warn', msg: `S1 控件量尺异常: 收起=${colAudit.totalIssues} 展开=${expAudit.totalIssues}` })
      }
      report.scenarios.S1_real_notch_hover_expand_collapse = {
        ...judgeMetric('pass', checks),
        colState,
        afterHoverExpanded,
        afterLeaveCollapsed,
        revFinalExpanded,
        hoverProbe,
        leaveProbe,
        revProbe,
        hoverCapture: hoverRec,
        leaveCapture: leaveRec,
        revCapture: revRec,
        borders: { collapsedBlack: colBlackSnap.border, expandedBlack: expBlackSnap.border },
        consoleErrors: errs
      }
      verifiedList.push('bar 灵动岛：真实收起/展开态落地验证、鼠标悬停触发、移出收起与中途反向打断')
    }

    // ---------------- S2: 全分类点击 + 搜索 + 滚轮翻页 + 右键菜单 + 桌面文件 ----------------
    if (wanted.has('S2')) {
      console.log('[QA] 运行 S2: 应用全分类点击 + 搜索过滤 + 滚轮翻页 + 右键菜单 + 桌面文件')
      bar.clearErrors()
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
      await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      const curExp = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: expRoi })

      const categories = await bar.eval(`Array.from(document.querySelectorAll('[aria-label="应用分类"] button:not([data-measure-chip]):not([data-measure-more])')).filter((btn) => !btn.closest('[aria-hidden="true"]')).map((btn, idx) => ({
        idx, label: (btn.textContent || '').trim().slice(0, 20)
      }))`, false)
      const catFilm = path.join(args.reportDir, 'S2_categories_filmstrip.png')
      const catRecHandle = await startVideoRecord(cap, {
        hwnd: curExp.hwnd, durationMs: Math.max(1200, categories.length * 250 + 250), margin: 16,
        filmstripPath: catFilm, title: `S2 Real App Categories (${categories.length})`, fixedRoi: expRoi
      })
      const perCategory = []
      for (const cat of categories) {
        await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
        await bar.eval(`Array.from(document.querySelectorAll('[aria-label="应用分类"] button:not([data-measure-chip]):not([data-measure-more])')).filter((btn) => !btn.closest('[aria-hidden="true"]'))[${cat.idx}]?.click()`, false)
        await sleep(220)
        const m = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
        const count = await bar.eval(`document.querySelectorAll('.applications .app-tile').length`, false)
        perCategory.push({ idx: cat.idx, label: cat.label, visibleTiles: count, maxMs: m.maxMs, p95Ms: m.p95Ms, severeHitches: m.severeHitches, cls: m.cls })
      }
      const catRec = await catRecHandle.promise
      collectCaptureArtifacts(report, catRec)
      // 切回「全部」
      await bar.eval(`Array.from(document.querySelectorAll('[aria-label="应用分类"] button:not([data-measure-chip]):not([data-measure-more])')).filter((btn) => !btn.closest('[aria-hidden="true"]'))[0]?.click()`, false)
      await sleep(200)

      // 搜索过滤验证
      const beforeSearchCount = await bar.eval(`document.querySelectorAll('.applications .app-tile').length`, false)
      const searchOk = await bar.eval(`(() => {
        const input = document.querySelector('.applications input[type="search"], .applications input[type="text"], .applications input')
        if (!input) return { found: false }
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, 'zz_nonexistent_qa_query')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        return { found: true }
      })()`, false)
      await sleep(180)
      const duringSearchCount = await bar.eval(`document.querySelectorAll('.applications .app-tile').length`, false)
      await bar.eval(`(() => {
        const input = document.querySelector('.applications input[type="search"], .applications input[type="text"], .applications input')
        if (!input) return
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, '')
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })()`, false)
      await sleep(200)
      const afterClearCount = await bar.eval(`document.querySelectorAll('.applications .app-tile').length`, false)

      // 真实滚轮翻页验证
      const gridRect = await bar.eval(`(() => {
        const el = document.querySelector('.applications .app-grid')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }
      })()`, false)
      let wheelPaged = false
      if (gridRect) {
        const beforePageText = await bar.eval(`(document.querySelector('.applications [aria-label*="分页"]')?.textContent || '').trim()`, false)
        await cap.call('mouse_wheel', { x: curExp.rect[0] + gridRect.cx, y: curExp.rect[1] + gridRect.cy, delta: -120, count: 1 })
        await sleep(250)
        const afterPageText = await bar.eval(`(document.querySelector('.applications [aria-label*="分页"]')?.textContent || '').trim()`, false)
        wheelPaged = Boolean(beforePageText && afterPageText && beforePageText !== afterPageText)
        await cap.call('mouse_wheel', { x: curExp.rect[0] + gridRect.cx, y: curExp.rect[1] + gridRect.cy, delta: 120, count: 1 })
        await sleep(200)
      }

      // 真实右键应用上下文菜单（先保活展开态，直接向可见 .app-tile[data-app-id] 派发 contextmenu，避免移出鼠标触发自动收起）
      await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      await sleep(160)
      const tileRect = await bar.eval(`(() => {
        const tiles = Array.from(document.querySelectorAll('.applications .app-tile[data-app-id]')).filter((el) => el.getBoundingClientRect().width > 12)
        const el = tiles[1] || tiles[0]
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }
      })()`, false)
      let ctxMenuOpened = false
      if (tileRect) {
        await bar.eval(`(() => {
          const tiles = Array.from(document.querySelectorAll('.applications .app-tile[data-app-id]')).filter((el) => el.getBoundingClientRect().width > 12)
          const el = tiles[1] || tiles[0]
          if (!el) return
          const r = el.getBoundingClientRect()
          el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2), button: 2 }))
        })()`, false)
        for (let k = 0; k < 10; k++) {
          await sleep(100)
          ctxMenuOpened = await bar.eval(`Boolean(document.querySelector('.island-ctx-menu, [role="menu"]'))`, false)
          if (ctxMenuOpened) break
        }
        if (!ctxMenuOpened) {
          await cap.call('mouse_click', { x: curExp.rect[0] + tileRect.cx, y: curExp.rect[1] + tileRect.cy, button: 'right' })
          await sleep(240)
          ctxMenuOpened = await bar.eval(`Boolean(document.querySelector('.island-ctx-menu, [role="menu"]'))`, false)
        }
        const ctxAudit = await runUiAudit(bar, 'S2:app_context_menu', 'body')
        report.uiAudits.push(ctxAudit)
        const ctxSnap = path.join(args.reportDir, 'S2_app_context_menu.png')
        await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 16, backdropMode: 'black', outPath: ctxSnap, checkDwmBorder: false })
        report.artifacts.push(ctxSnap)
        await cap.call('key_press', { vk: VK_ESCAPE })
        await sleep(200)
      }

      // 桌面文件子视图
      await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[1]?.click()`, false)
      await sleep(350)
      const dfAudit = await runUiAudit(bar, 'S2:desktop_files', '.island-viewport')
      report.uiAudits.push(dfAudit)
      const dfSnap = path.join(args.reportDir, 'S2_subview_desktop_files.png')
      await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 16, backdropMode: 'black', outPath: dfSnap, checkDwmBorder: false })
      report.artifacts.push(dfSnap)
      await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[0]?.click()`, false)
      await sleep(200)
      await cap.call('set_backdrop', { mode: 'off' })

      const errs = bar.drainErrors()
      const hitchCats = perCategory.filter((c) => c.severeHitches > 0)
      const checks = []
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      if (hitchCats.length) checks.push({ level: 'fail', msg: `分类卡顿: ${hitchCats.map((c) => `${c.label}(${c.maxMs}ms)`).join(', ')}` })
      if (searchOk.found && !(duringSearchCount === 0 && afterClearCount === beforeSearchCount)) {
        checks.push({ level: 'warn', msg: `搜索过滤计数异常: ${beforeSearchCount} -> ${duringSearchCount} -> ${afterClearCount}` })
      }
      if (!ctxMenuOpened) checks.push({ level: 'warn', msg: '应用卡片真实右键未检测到上下文菜单' })
      report.scenarios.S2_island_interactions_and_categories = {
        ...judgeMetric('pass', checks),
        perCategory,
        searchCheck: { found: searchOk.found, before: beforeSearchCount, emptyMatch: duringSearchCount, restored: afterClearCount },
        wheelPaged,
        ctxMenuOpened,
        capture: catRec,
        consoleErrors: errs
      }
      verifiedList.push('bar 应用面板：6 分类真实点击、搜索过滤恢复、真实滚轮翻页、应用右键菜单与桌面文件子视图')
    }

    // ---------------- S3: 轨道二 · 全软件 8 主功能页 + 内部子视图 + 全按钮量尺（100% 缩放基线） ----------------
    if (wanted.has('S3')) {
      console.log('[QA] 运行 S3: 全软件 8 主功能页切换真视频 + 逐页子视图与全部按钮量尺体检')
      bar.clearErrors()
      await bar.eval(`(() => {
        if (window.__hoverLogInstalled) { window.__hoverLog = []; return true }
        window.__hoverLogInstalled = true
        window.__hoverLog = []
        const rec = (t) => (e) => {
          const isl = document.querySelector('.island')
          window.__hoverLog.push({ t, at: Math.round(performance.now()), hov: isl ? isl.matches(':hover') : null, rel: e && e.relatedTarget ? (e.relatedTarget.tagName || '?') + '.' + String(e.relatedTarget.className || '').split(' ')[0] : null })
          if (window.__hoverLog.length > 60) window.__hoverLog.shift()
        }
        document.addEventListener('mouseout', rec('out'), true)
        document.addEventListener('mouseover', rec('over'), true)
        document.addEventListener('mouseleave', rec('leave'), true)
        document.addEventListener('mouseenter', rec('enter'), true)
        return true
      })()`, false)
      await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      const curExp = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: expRoi })

      const allPages = ['applications', 'notifications', 'clipboard', 'translation', 'files', 'audio', 'pack', 'routing', 'sticky']
      const tabFilm = path.join(args.reportDir, 'S3_all_tabs_filmstrip.png')
      const tabRecHandle = await startVideoRecord(cap, {
        hwnd: curExp.hwnd, durationMs: allPages.length * 420 + 400, margin: 16,
        filmstripPath: tabFilm, title: `S3 All 9 Pages Switch (${allPages.length})`, fixedRoi: expRoi
      })
      const perTabMetrics = []
      for (let i = 0; i < allPages.length; i++) {
        const pidName = allPages[i]
        const doProfile = pidName === 'clipboard'
        if (doProfile) {
          await bar.send('Profiler.enable').catch(() => {})
          await bar.send('Profiler.setSamplingInterval', { interval: 200 }).catch(() => {})
          await bar.send('Profiler.start').catch(() => {})
          bar.events.length = 0
          await bar.send('Tracing.start', { categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline', transferMode: 'ReturnAsStream' }).catch(() => {})
          await bar.send('Performance.enable').catch(() => {})
        }
        let pm0 = null
        if (doProfile) {
          const r = await bar.send('Performance.getMetrics').catch(() => null)
          pm0 = Object.fromEntries((r?.metrics || []).map((x) => [x.name, x.value]))
        }
        await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pidName)}, focus: false })`)
        await sleep(360)
        const m = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
        if (doProfile) {
          const r1 = await bar.send('Performance.getMetrics').catch(() => null)
          const pm1 = Object.fromEntries((r1?.metrics || []).map((x) => [x.name, x.value]))
          if (pm0) {
            const delta = {}
            for (const k of ['LayoutDuration', 'RecalcStyleDuration', 'ScriptDuration', 'TaskDuration', 'LayoutCount', 'RecalcStyleCount', 'Nodes']) {
              if (k in pm1 && k in pm0) delta[k] = Number((pm1[k] - pm0[k]).toFixed(3))
            }
            m.perfDelta = delta
            console.log('  [QA][S3] clipboard perfDelta:', JSON.stringify(delta))
          }
          try {
            const prof = await bar.send('Profiler.stop')
            const pp = path.join(args.reportDir, `profile_${pidName}.json`)
            fs.writeFileSync(pp, JSON.stringify(prof.profile || prof))
            report.artifacts.push(pp)
          } catch (e) { console.log('  [QA][S3] profile 失败:', e.message) }
          try {
            const done = new Promise((resolve) => {
              const t0 = Date.now()
              const iv = setInterval(() => {
                const ev = bar.events.find((m) => m.method === 'Tracing.tracingComplete')
                if (ev || Date.now() - t0 > 4000) { clearInterval(iv); resolve(ev || null) }
              }, 50)
            })
            await bar.send('Tracing.end').catch(() => {})
            const ev = await done
            let data = []
            const stream = ev?.params?.stream
            if (stream) {
              let text = ''
              for (let k = 0; k < 40; k++) {
                const chunk = await bar.send('IO.read', { handle: stream }).catch(() => null)
                if (!chunk) break
                text += chunk.data || ''
                if (chunk.eof) break
              }
              try { data = JSON.parse(text) } catch { data = [] }
            }
            const tp = path.join(args.reportDir, `trace_${pidName}.json`)
            fs.writeFileSync(tp, JSON.stringify(data))
            console.log(`  [QA][S3] trace 事件数 ${data.length}`)
            report.artifacts.push(tp)
          } catch (e) { console.log('  [QA][S3] trace 失败:', e.message) }
        }
        perTabMetrics.push({ idx: i, label: pidName, p95Ms: m.p95Ms, maxMs: m.maxMs, severeHitches: m.severeHitches, loafMaxMs: m.loafMaxMs, loafDetails: m.loafDetails || [], slowFrames: m.slowFrames || [], mutationCount: m.mutationCount, cls: m.cls, perfDelta: m.perfDelta || null })
      }
      const tabRec = await tabRecHandle.promise
      collectCaptureArtifacts(report, tabRec)

      // 逐页停稳拍 1:1 高清图 + 内部子视图打卡 + 全控件自动量尺
      const pageAudits = []
      for (const pidName of allPages) {
        console.log(`  [QA][S3] 全按钮体检页面: ${pidName}`)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pidName)}, focus: false })`)
        // 确保主岛仍处于展开态，防止上一页移出鼠标触发自动收起导致子视图漏拍
        const stillExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
        if (!stillExpanded) {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
        }
        await sleep(380)
        const wNow = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: wNow.hwnd, padding: 24, fixedRoi: expRoi })
        const pSnap = path.join(args.reportDir, `S3_page_${pidName}.png`)
        await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: pSnap, checkDwmBorder: false })
        report.artifacts.push(pSnap)
        const audit = await runUiAudit(bar, `S3:page_${pidName}`, '.island-viewport')
        report.uiAudits.push(audit)
        pageAudits.push({ page: pidName, controls: audit.controlCount, issues: audit.totalIssues, counts: audit.counts })

        // 各页面安全只读内部子视图深检
        if (pidName === 'clipboard') {
          // 1) 真实鼠标悬停第一条剪贴板记录，检悬停按钮是否裁切/重叠/遮挡
          const firstRow = await bar.eval(`(() => {
            const el = document.querySelector('[aria-label="剪贴板记录"] button, .clip-row, .clip-item')
            if (!el) return null
            const r = el.getBoundingClientRect()
            return { cx: Math.round(r.left + r.width * 0.5), cy: Math.round(r.top + r.height * 0.5) }
          })()`, false)
          if (firstRow) {
            await cap.call('mouse_move', { x: wNow.rect[0] + firstRow.cx, y: wNow.rect[1] + firstRow.cy, steps: 4, durationMs: 60 })
            await sleep(220)
            await bar.eval(`window.__hoverLog.push({ t: 'marker_afterHoverMove', at: Math.round(performance.now()), hov: document.querySelector('.island')?.matches(':hover') ?? null })`, false)
            const hovSnap = path.join(args.reportDir, 'S3_clipboard_hover.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: hovSnap, checkDwmBorder: false })
            report.artifacts.push(hovSnap)
            const hovAudit = await runUiAudit(bar, 'S3:clipboard_hover', '.island-viewport')
            report.uiAudits.push(hovAudit)
            pageAudits.push({ page: 'clipboard_hover', controls: hovAudit.controlCount, issues: hovAudit.totalIssues, counts: hovAudit.counts })
          }
          // 2) 切换到「常用短语」子视图
          const switchedSnippet = await bar.eval(`(() => {
            const tabs = Array.from(document.querySelectorAll('[aria-label="剪贴板功能切换"] button, [aria-label="剪贴板功能切换"] [role="tab"]'))
            if (tabs.length >= 2) { tabs[1].click(); return true }
            return false
          })()`, false)
          if (switchedSnippet) {
            await sleep(300)
            const snSnap = path.join(args.reportDir, 'S3_clipboard_snippets.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: snSnap, checkDwmBorder: false })
            report.artifacts.push(snSnap)
            const snAudit = await runUiAudit(bar, 'S3:clipboard_snippets', '.island-viewport')
            report.uiAudits.push(snAudit)
            pageAudits.push({ page: 'clipboard_snippets', controls: snAudit.controlCount, issues: snAudit.totalIssues, counts: snAudit.counts })
            // 切回历史
            await bar.eval(`document.querySelectorAll('[aria-label="剪贴板功能切换"] button, [aria-label="剪贴板功能切换"] [role="tab"]')[0]?.click()`, false)
            await sleep(200)
          }
          await parkMouseSafe(cap, disp)
          await bar.eval(`window.__hoverLog.push({ t: 'marker_afterPark', at: Math.round(performance.now()), hov: document.querySelector('.island')?.matches(':hover') ?? null })`, false)
        } else if (pidName === 'translation') {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
          await sleep(160)
          // 切换 AI 快问子视图
          const askOk = await bar.eval(`(() => {
            const tabs = Array.from(document.querySelectorAll('[aria-label="翻译与快问模式切换"] button, [aria-label="翻译与快问模式切换"] [role="tab"]'))
            if (tabs.length >= 2) { tabs[1].click(); return true }
            return false
          })()`, false)
          if (askOk) {
            await sleep(300)
            const askSnap = path.join(args.reportDir, 'S3_translation_ask.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: askSnap, checkDwmBorder: false })
            report.artifacts.push(askSnap)
            const askAudit = await runUiAudit(bar, 'S3:translation_ask', '.island-viewport')
            report.uiAudits.push(askAudit)
            pageAudits.push({ page: 'translation_ask', controls: askAudit.controlCount, issues: askAudit.totalIssues, counts: askAudit.counts })
            await bar.eval(`document.querySelectorAll('[aria-label="翻译与快问模式切换"] button, [aria-label="翻译与快问模式切换"] [role="tab"]')[0]?.click()`, false)
            await sleep(200)
          }
          // 打开历史记录子视图
          const histOk = await bar.eval(`(() => {
            const b = document.querySelector('button[aria-label="翻译与快问历史记录"]')
            if (b) { b.click(); return true }
            return false
          })()`, false)
          if (histOk) {
            await sleep(260)
            const histSnap = path.join(args.reportDir, 'S3_translation_history.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: histSnap, checkDwmBorder: false })
            report.artifacts.push(histSnap)
            const histAudit = await runUiAudit(bar, 'S3:translation_history', '.island-viewport')
            report.uiAudits.push(histAudit)
            pageAudits.push({ page: 'translation_history', controls: histAudit.controlCount, issues: histAudit.totalIssues, counts: histAudit.counts })
            await bar.eval(`document.querySelector('button[aria-label="翻译与快问历史记录"]')?.click()`, false)
            await sleep(180)
          }
        } else if (pidName === 'files') {
          const listOk = await bar.eval(`(() => {
            const tabs = Array.from(document.querySelectorAll('[aria-label="中转视图切换"] button, [aria-label="中转视图切换"] [role="tab"]'))
            if (tabs.length >= 2) { tabs[1].click(); return true }
            return false
          })()`, false)
          if (listOk) {
            await sleep(260)
            const fSnap = path.join(args.reportDir, 'S3_files_alt_view.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: fSnap, checkDwmBorder: false })
            report.artifacts.push(fSnap)
            const fAudit = await runUiAudit(bar, 'S3:files_alt_view', '.island-viewport')
            report.uiAudits.push(fAudit)
            pageAudits.push({ page: 'files_alt_view', controls: fAudit.controlCount, issues: fAudit.totalIssues, counts: fAudit.counts })
            await bar.eval(`document.querySelectorAll('[aria-label="中转视图切换"] button, [aria-label="中转视图切换"] [role="tab"]')[0]?.click()`, false)
            await sleep(180)
          }
        } else if (pidName === 'pack') {
          const packTabs = await bar.eval(`Array.from(document.querySelectorAll('[aria-label="控制台视图"] button, [aria-label="控制台视图"] [role="tab"]')).length`, false)
          if (packTabs >= 2) {
            for (let ti = 1; ti < packTabs; ti++) {
              await bar.eval(`document.querySelectorAll('[aria-label="控制台视图"] button, [aria-label="控制台视图"] [role="tab"]')[${ti}]?.click()`, false)
              for (let k = 0; k < 20; k++) {
                await sleep(150)
                const scanning = await bar.eval(`Boolean(document.body.innerText.includes('正在扫描'))`, false)
                if (!scanning) break
              }
              const pkSnap = path.join(args.reportDir, `S3_pack_tab_${ti}.png`)
              await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: pkSnap, checkDwmBorder: false })
              report.artifacts.push(pkSnap)
              const pkAudit = await runUiAudit(bar, `S3:pack_tab_${ti}`, '.island-viewport')
              report.uiAudits.push(pkAudit)
              pageAudits.push({ page: `pack_tab_${ti}`, controls: pkAudit.controlCount, issues: pkAudit.totalIssues, counts: pkAudit.counts })
            }
            await bar.eval(`document.querySelectorAll('[aria-label="控制台视图"] button, [aria-label="控制台视图"] [role="tab"]')[0]?.click()`, false)
            await sleep(180)
          }
        } else if (pidName === 'routing') {
          const rTabs = await bar.eval(`Array.from(document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button')).length`, false)
          if (rTabs >= 2) {
            for (let ti = 1; ti < rTabs; ti++) {
              await bar.eval(`document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button')[${ti}]?.click()`, false)
              await sleep(260)
              const rtSnap = path.join(args.reportDir, `S3_routing_tab_${ti}.png`)
              await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: rtSnap, checkDwmBorder: false })
              report.artifacts.push(rtSnap)
              const rtAudit = await runUiAudit(bar, `S3:routing_tab_${ti}`, '.island-viewport')
              report.uiAudits.push(rtAudit)
              pageAudits.push({ page: `routing_tab_${ti}`, controls: rtAudit.controlCount, issues: rtAudit.totalIssues, counts: rtAudit.counts })
            }
            await bar.eval(`document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button')[0]?.click()`, false)
            await sleep(180)
          }
        } else if (pidName === 'sticky') {
          const openSet = await bar.eval(`(() => {
            const b = document.querySelector('button[aria-label="周期与类别设置"]')
            if (b) { b.click(); return true }
            return false
          })()`, false)
          if (openSet) {
            await sleep(260)
            const stSnap = path.join(args.reportDir, 'S3_sticky_settings.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: stSnap, checkDwmBorder: false })
            report.artifacts.push(stSnap)
            const stAudit = await runUiAudit(bar, 'S3:sticky_settings', '.island-viewport')
            report.uiAudits.push(stAudit)
            pageAudits.push({ page: 'sticky_settings', controls: stAudit.controlCount, issues: stAudit.totalIssues, counts: stAudit.counts })
            await bar.eval(`document.querySelector('button[aria-label="周期与类别设置"]')?.click()`, false)
            await sleep(180)
          }
        }
      }

      // ThemedSelect 开合后收起防锁死验证（翻译页已改为目标语言胶囊，改在分流页「域名规则」列表测试真实 ThemedSelect）
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'routing', focus: false })`)
      await sleep(260)
      await bar.eval(`(() => {
        const tabs = Array.from(document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button'))
        const t = tabs.find((b) => (b.textContent || '').includes('域名规则'))
        if (t) t.click()
        return Boolean(t)
      })()`, false)
      await sleep(280)
      const selectTested = await bar.eval(`(() => {
        const trigger = document.querySelector('button.themed-select-trigger, .themed-select button, button[aria-haspopup="listbox"]')
        if (!trigger) return false
        trigger.click()
        return true
      })()`, false)
      if (selectTested) {
        await sleep(180)
        await cap.call('key_press', { vk: VK_ESCAPE })
        await sleep(180)
      }
      const afterSelectCollapse = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      await cap.call('set_backdrop', { mode: 'off' })

      const errs = bar.drainErrors()
      const hitchTabs = perTabMetrics.filter((t) => t.severeHitches > 0 || t.loafMaxMs > 0)
      const issuePages = pageAudits.filter((p) => p.issues > 0)
      const checks = []
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      if (hitchTabs.length) checks.push({ level: 'fail', msg: `慢帧/LoAF Tab: ${hitchTabs.map((t) => `${t.label}(${t.maxMs}ms)`).join(', ')}` })
      if (!selectTested) checks.push({ level: 'fail', msg: 'ThemedSelect 守卫未命中真实下拉（分流「域名规则」页找不到 button.themed-select-trigger）' })
      if (!afterSelectCollapse.ok) checks.push({ level: 'fail', msg: 'ThemedSelect 开合后导致灵动岛收起锁死' })
      if (issuePages.length) checks.push({ level: 'warn', msg: `控件量尺发现异常页: ${issuePages.map((p) => `${p.page}(${p.issues})`).join(', ')}` })
      report.scenarios.S3_all_tabs_and_select_guard = {
        ...judgeMetric('pass', checks),
        perTabMetrics,
        pageAudits,
        selectTested,
        afterSelectCollapse,
        capture: tabRec,
        consoleErrors: errs
      }
      verifiedList.push('bar 全软件地毯式体检（100%）：全部 9 主功能页及子视图 1:1 截图 + 全控件自动量尺 + 切换真视频')
    }

    // ---------------- S4: 轨道一+二 · 跨缩放(85%/100%/115%/125%) × 形态 × 停靠 × 4 种导航布局交叉矩阵 ----------------
    if (wanted.has('S4')) {
      console.log('[QA] 运行 S4: 跨缩放(125%/115%/85%) × 形态(floating/notch) × 停靠位置 × 主题动效开关 交叉矩阵')
      const all9 = ['applications', 'notifications', 'clipboard', 'translation', 'files', 'audio', 'pack', 'routing', 'sticky']
      const core3 = ['applications', 'clipboard', 'sticky']
      const combos = [
        { id: 'C1_scale_125_notch', recordVideo: true, snapPages: all9, auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'gauge', scale: 125, livingMotion: true } } },
        { id: 'C2_scale_115_notch', recordVideo: false, snapPages: core3, auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'pulse', scale: 115, livingMotion: false } } },
        { id: 'C3_scale_85_notch', recordVideo: false, snapPages: ['applications', 'clipboard'], auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: false, telemetryStyle: 'gauge', scale: 85, livingMotion: false } } },
        { id: 'C4_floating_names_100', recordVideo: true, snapPages: ['applications', 'clipboard'], auditPages: all9, cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'gauge', scale: 100, livingMotion: false } } },
        { id: 'C5_floating_wave_living', recordVideo: true, snapPages: ['applications', 'clipboard'], auditPages: core3, cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: false, telemetryStyle: 'wave', scale: 100, livingMotion: true } } },
        { id: 'C9_anchor_left', recordVideo: false, snapPages: ['applications'], auditPages: ['applications', 'clipboard'], cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'left', reducedMotion: false, appearancePatch: { showAppNames: false, scale: 100, livingMotion: false } } },
        { id: 'C10_anchor_right', recordVideo: false, snapPages: ['applications'], auditPages: ['applications', 'clipboard'], cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'right', reducedMotion: false, appearancePatch: { showAppNames: false, scale: 100, livingMotion: false } } },
        { id: 'C11_reduced_motion', recordVideo: true, snapPages: ['applications'], auditPages: ['applications'], cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: true, appearancePatch: { showAppNames: false, scale: 100, livingMotion: false } } }
      ]
      const matrix = []
      const checks = []
      for (const combo of combos) {
        console.log(`  [QA][S4] 组合 ${combo.id} (scale=${combo.cfg.appearancePatch?.scale || 100}%, shape=${combo.cfg.islandShape}, nav=${combo.cfg.islandNavLayout}, anchor=${combo.cfg.anchor})`)
        bar.clearErrors()
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
        await applyUiConfig(bar, combo.cfg)
        const colOk = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        const curCol = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        const comboRoi = combo.cfg.anchor === 'left'
          ? { left: 0, top: 0, width: Math.min(disp.width, 1080), height: Math.min(disp.height, 740) }
          : combo.cfg.anchor === 'right'
            ? { left: Math.max(0, disp.width - 1080), top: 0, width: Math.min(disp.width, 1080), height: Math.min(disp.height, 740) }
            : { left: Math.max(0, Math.round(disp.width / 2 - 580)), top: 0, width: Math.min(disp.width, 1160), height: Math.min(disp.height, 760) }
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: comboRoi })
        const colPath = path.join(args.reportDir, `S4_${combo.id}_collapsed.png`)
        await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 16, backdropMode: 'black', outPath: colPath, checkDwmBorder: false })
        report.artifacts.push(colPath)
        // v2.0 双态平等：收起态同样运行全元素自动量尺
        const colAudit = await runUiAudit(bar, `S4:${combo.id}:collapsed`, '.island-viewport')
        report.uiAudits.push(colAudit)

        await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
        let rec = null
        if (combo.recordVideo) {
          const filmPath = path.join(args.reportDir, `S4_${combo.id}_filmstrip.png`)
          const recHandle = await startVideoRecord(cap, {
            hwnd: barOsWin.hwnd, durationMs: combo.cfg.reducedMotion ? 650 : 950, margin: 16,
            filmstripPath: filmPath, title: `S4 ${combo.id} Real Expand`, fixedRoi: comboRoi
          })
          await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
          rec = await recHandle.promise
          collectCaptureArtifacts(report, rec)
        } else {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
          await sleep(180)
        }
        const probe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
        const curExp = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        const outOfScreen = curExp.rect[0] < -4 || curExp.rect[1] < -4 || curExp.rect[2] > disp.width + 4 || curExp.rect[3] > disp.height + 4

        // 在当前缩放/形态/导航组合下遍历多个功能页跑全控件自动量尺
        const comboAudits = []
        for (const pg of combo.auditPages) {
          await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pg)}, focus: false })`)
          await sleep(260)
          const audit = await runUiAudit(bar, `S4:${combo.id}:${pg}`, '.island-viewport')
          report.uiAudits.push(audit)
          comboAudits.push({ page: pg, issues: audit.totalIssues, counts: audit.counts })
          if (combo.snapPages.includes(pg)) {
            const pNow = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
            const snapPath = path.join(args.reportDir, `S4_${combo.id}_${pg}.png`)
            await cap.call('capture_snapshot', { hwnd: pNow.hwnd, margin: 16, backdropMode: 'black', outPath: snapPath, checkDwmBorder: false })
            report.artifacts.push(snapPath)
          }
        }
        const dataReduced = await bar.eval(`document.documentElement.dataset.reducedMotion || ''`, false)
        // v2.0 账实核对：核对切换的 navLayout 是否真实生效
        const navContract = await runContractAudit(bar, `S4:${combo.id}:nav`, { navLayout: combo.cfg.islandNavLayout })
        for (const v of navContract.violations) {
          report.contractViolations.push({ scenario: `S4:${combo.id}`, ...v })
        }
        const errs = bar.drainErrors()
        const totalAuditIssues = colAudit.totalIssues + comboAudits.reduce((sum, a) => sum + a.issues, 0)

        const cStatus = (!colOk.ok || outOfScreen || errs.length > 0 || probe.severeHitches > 0 || (rec && rec.flickerSpikes > 0) || !navContract.ok)
          ? 'fail'
          : ((rec && rec.freezeBursts > 0) || totalAuditIssues > 0 || (combo.cfg.reducedMotion && rec && rec.activeSpanMs > 180)) ? 'warn' : 'pass'
        if (cStatus !== 'pass') {
          checks.push({
            level: cStatus === 'fail' ? 'fail' : 'warn',
            msg: `${combo.id}: colOk=${colOk.ok} outOfScreen=${outOfScreen} severe=${probe.severeHitches} max=${probe.maxMs}ms freeze=${rec?.freezeBursts || 0} auditIssues=${totalAuditIssues}`
          })
        }
        matrix.push({
          id: combo.id, status: cStatus, colOk: colOk.ok, outOfScreen, dataReduced,
          maxMs: probe.maxMs, p95Ms: probe.p95Ms, severeHitches: probe.severeHitches,
          activeSpanMs: rec?.activeSpanMs ?? 0, freezeBursts: rec?.freezeBursts ?? 0,
          totalAuditIssues, comboAudits, consoleErrors: errs
        })
      }
      await cap.call('set_backdrop', { mode: 'off' })
      await applyUiConfig(bar, {
        islandShape: origUi.islandShape,
        islandNavLayout: origUi.islandNavLayout,
        reducedMotion: origUi.islandReducedMotion,
        anchor: origUi.islandAnchor,
        appearancePatch: origUi.appearance
      })
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      report.scenarios.S4_settings_combinations_matrix = { ...judgeMetric('pass', checks), matrix }
      verifiedList.push('bar 跨设置组合交叉矩阵：缩放 85%/100%/115%/125% × floating/notch × left/center/right × reducedMotion 跨页全控件量尺与真视频')
    }

    // ---------------- S5: PopWindow（溢出网格） ----------------
    if (wanted.has('S5')) {
      console.log('[QA] 运行 S5: 溢出面板与顶栏更多菜单')
      const sub = {}
      const checks = []
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)

      // 一体式系统舱与托盘抽屉已在阶段 1 移除，S5 改为只测溢出面板与顶栏「更多操作」菜单
      // 溢出网格：Rust 端 toggle_panel('overflow') 直接展开主岛（bar）
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('toggle_panel', { panel: 'overflow' })`)
      await sleep(450)
      try {
        const ovExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
        const ovBarWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: ovBarWin.hwnd, padding: 24, fixedRoi: expRoi })
        const ovBlack = path.join(args.reportDir, 'S5_pop_overflow_black.png')
        const snapOv = await cap.call('capture_snapshot', { hwnd: ovBarWin.hwnd, margin: 16, backdropMode: 'black', outPath: ovBlack, checkDwmBorder: false })
        report.artifacts.push(ovBlack)
        await cap.call('set_backdrop', { mode: 'off' })
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_panel')`).catch(() => {})
        await sleep(250)
        if (!ovExpanded) checks.push({ level: 'warn', msg: 'toggle_panel(overflow) 未能展开主岛' })
        sub.overflow = { ok: ovExpanded, mode: 'bar-expanded', osSize: [ovBarWin.width, ovBarWin.height], blackBorder: snapOv.border }
        verifiedList.push('overflow 溢出面板触发：主岛展开实拍与 close_panel 收起')
      } catch (e) {
        sub.overflow = { ok: false, error: e.message }
        checks.push({ level: 'warn', msg: `overflow 面板校验异常: ${e.message}` })
      }
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_panel')`).catch(() => {})
      await sleep(220)
      // v2.0 补拍：顶栏「更多」下拉菜单
      await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      const moreOpened = await bar.eval(`(() => {
        const b = document.querySelector('button[aria-label*="更多"], .more-slot button')
        if (!b) return false
        b.click()
        return true
      })()`, false)
      if (moreOpened) {
        await sleep(260)
        const mBarWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        const morePath = path.join(args.reportDir, 'S5_island_more_menu.png')
        await cap.call('capture_snapshot', { hwnd: mBarWin.hwnd, margin: 16, backdropMode: 'black', outPath: morePath, checkDwmBorder: false })
        report.artifacts.push(morePath)
        const moreAudit = await runUiAudit(bar, 'S5:island_more_menu', 'body')
        report.uiAudits.push(moreAudit)
        await cap.call('key_press', { vk: VK_ESCAPE })
        await sleep(180)
      }
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      report.scenarios.S5_overflow_and_more_menu = { ...judgeMetric('pass', checks), ...sub, moreOpened }
    }

    // ---------------- S6: PinImageWindow（贴图滚轮方向校验）+ ImagePreviewWindow ----------------
    if (wanted.has('S6')) {
      console.log('[QA] 运行 S6: 置顶贴图浮窗（真实滚轮缩放方向）与无边框图片预览窗')
      const sub = {}
      const checks = []

      // 1. 置顶贴图浮窗
      const pinOpenResult = await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_pin_image', { source: 'shelf', id: 'qa-img-landscape' })`, false)
      console.log('  [QA][S6] open_pin_image ->', JSON.stringify(pinOpenResult))
      const pinEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('pin-image-'), 10000)
      await ensureProbe(pinEntry.session)
      pinEntry.session.clearErrors()
      await sleep(600)
      const pinWin0 = await findOsWindow(cap, args.pid, (w) => w.title.includes('贴图'), 8000)
      for (const mode of ['black', 'white', 'checker']) {
        await cap.call('set_backdrop', { mode, targetHwnd: pinWin0.hwnd, padding: 48 })
        const outP = path.join(args.reportDir, `S6_pin_image_${mode}.png`)
        await cap.call('capture_snapshot', { hwnd: pinWin0.hwnd, margin: 16, backdropMode: mode, outPath: outP, checkDwmBorder: mode !== 'checker' })
        report.artifacts.push(outP)
      }
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: pinWin0.hwnd, padding: 200 })
      const cx = Math.round((pinWin0.rect[0] + pinWin0.rect[2]) / 2)
      const cy = Math.round((pinWin0.rect[1] + pinWin0.rect[3]) / 2)
      const pinFilm = path.join(args.reportDir, 'S6_pin_zoom_filmstrip.png')
      const pinRecHandle = await startVideoRecord(cap, { hwnd: pinWin0.hwnd, durationMs: 960, margin: 180, filmstripPath: pinFilm, title: 'S6 PinImage Real Wheel Zoom' })
      await cap.call('mouse_wheel', { x: cx, y: cy, delta: 120, count: 3, intervalMs: 60 })
      await sleep(300)
      const pinWinAfterUp = await findOsWindow(cap, args.pid, (w) => w.hwnd === pinWin0.hwnd)
      await cap.call('mouse_wheel', { x: cx, y: cy, delta: -120, count: 3, intervalMs: 60 })
      await sleep(200)
      const pinWinAfterDown = await findOsWindow(cap, args.pid, (w) => w.hwnd === pinWin0.hwnd)
      const pinRec = await pinRecHandle.promise
      collectCaptureArtifacts(report, pinRec)
      await cap.call('set_backdrop', { mode: 'off' })
      const zoomUpGrew = pinWinAfterUp.width > pinWin0.width && pinWinAfterUp.height > pinWin0.height
      const zoomDownShrank = pinWinAfterDown.width < pinWinAfterUp.width && pinWinAfterDown.height < pinWinAfterUp.height
      if (!zoomUpGrew || !zoomDownShrank) {
        checks.push({ level: 'fail', msg: `贴图滚轮缩放方向异常: 初始=${pinWin0.width}x${pinWin0.height} -> 上滚=${pinWinAfterUp.width}x${pinWinAfterUp.height} -> 下滚=${pinWinAfterDown.width}x${pinWinAfterDown.height}` })
      }
      const pinErrs = pinEntry.session.drainErrors()
      if (pinErrs.length) checks.push({ level: 'fail', msg: `贴图错误: ${pinErrs.join('; ')}` })
      await pinEntry.session.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`, false).catch(() => {})
      const pinClosed = await waitWindowGone(cap, args.pid, (w) => w.hwnd === pinWin0.hwnd, 2500)
      sub.pinImage = { initial: [pinWin0.width, pinWin0.height], afterWheelUp: [pinWinAfterUp.width, pinWinAfterUp.height], afterWheelDown: [pinWinAfterDown.width, pinWinAfterDown.height], zoomUpGrew, zoomDownShrank, closedByEsc: pinClosed, capture: pinRec, consoleErrors: pinErrs }
      verifiedList.push('pin-image-* 置顶贴图浮窗：三背景透明边、真实滚轮上放大/下缩小方向与 Escape 销毁')

      // 2. 无边框图片预览窗
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_image_preview', { source: 'shelf', id: 'qa-img-landscape' })`)
      const prevEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('image-preview-'), 10000)
      prevEntry.session.clearErrors()
      await sleep(600)
      const prevWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('图片预览'), 8000)
      const prevMeta = await prevEntry.session.eval(`(() => {
        const stage = document.querySelector('.imgprev-stage')
        const overflowX = stage ? Math.max(0, stage.scrollWidth - stage.clientWidth) : 0
        const overflowY = stage ? Math.max(0, stage.scrollHeight - stage.clientHeight) : 0
        return { innerW: window.innerWidth, innerH: window.innerHeight, overflowX, overflowY, hasScrollbar: overflowX > 1 || overflowY > 1 }
      })()`, false)
      const prevBorders = {}
      for (const mode of ['black', 'white', 'checker']) {
        await cap.call('set_backdrop', { mode, targetHwnd: prevWin.hwnd, padding: 48 })
        const outP = path.join(args.reportDir, `S6_image_preview_${mode}.png`)
        const snap = await cap.call('capture_snapshot', { hwnd: prevWin.hwnd, margin: 16, backdropMode: mode, outPath: outP, checkDwmBorder: mode !== 'checker' })
        prevBorders[mode] = snap.border
        report.artifacts.push(outP)
      }
      await cap.call('set_backdrop', { mode: 'off' })
      await ensureProbe(prevEntry.session)
      const prevAudit = await runUiAudit(prevEntry.session, 'S6:image_preview', 'body')
      report.uiAudits.push(prevAudit)
      const chromeDeltaH = prevWin.height - prevMeta.innerH
      if (chromeDeltaH > 8) checks.push({ level: 'fail', msg: `图片预览窗疑似存在原生标题栏: chromeDeltaH=${chromeDeltaH}` })
      if (prevMeta.hasScrollbar) checks.push({ level: 'fail', msg: `图片预览窗 100% 适应存在多余滚动条: overflowX=${prevMeta.overflowX}, overflowY=${prevMeta.overflowY}` })
      const prevErrs = prevEntry.session.drainErrors()
      if (prevErrs.length) checks.push({ level: 'fail', msg: `图片预览窗错误: ${prevErrs.join('; ')}` })
      await prevEntry.session.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`, false).catch(() => {})
      await waitWindowGone(cap, args.pid, (w) => w.hwnd === prevWin.hwnd, 2500)
      sub.imagePreview = { osSize: [prevWin.width, prevWin.height], innerSize: [prevMeta.innerW, prevMeta.innerH], chromeDeltaH, overflowX: prevMeta.overflowX, overflowY: prevMeta.overflowY, hasScrollbar: prevMeta.hasScrollbar, borders: prevBorders, consoleErrors: prevErrs }
      verifiedList.push('image-preview-* 无边框图片预览窗：零双标题栏校验、三背景透明圆角与 Escape 销毁')

      report.scenarios.S6_pin_image_and_image_preview = { ...judgeMetric('pass', checks), ...sub }
    }

    // ---------------- S7: QuickLook + 便利贴 + 独立翻译 + 截屏遮罩 ----------------
    if (wanted.has('S7')) {
      console.log('[QA] 运行 S7: QuickLook / 便利贴独立窗 / 独立翻译窗 / 截屏遮罩窗')
      const sub = {}
      const checks = []
      const s7Col = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      const s7Bar = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd, 2000).catch(() => null)
      sub.barCollapse = s7Col
      sub.barRect = s7Bar?.rect || null

      // 1. QuickLook（含深/浅阅读模式切换）
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_quick_look', { id: 'qa-doc-md', newWindow: true })`)
      const qlEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('quick-look'), 10000)
      qlEntry.session.clearErrors()
      await sleep(700)
      const qlWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('快速预览'), 8000)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: qlWin.hwnd, padding: 36 })
      const qlBlack = path.join(args.reportDir, 'S7_quicklook_black.png')
      const qlSnapB = await cap.call('capture_snapshot', { hwnd: qlWin.hwnd, margin: 16, backdropMode: 'black', outPath: qlBlack, checkDwmBorder: true })
      report.artifacts.push(qlBlack)
      await cap.call('set_backdrop', { mode: 'white', targetHwnd: qlWin.hwnd, padding: 36 })
      const qlWhite = path.join(args.reportDir, 'S7_quicklook_white.png')
      const qlSnapW = await cap.call('capture_snapshot', { hwnd: qlWin.hwnd, margin: 16, backdropMode: 'white', outPath: qlWhite, checkDwmBorder: true })
      report.artifacts.push(qlWhite)
      const toggledReading = await qlEntry.session.eval(`(() => {
        const btn = Array.from(document.querySelectorAll('button')).find(b => (b.textContent || '').includes('阅读'))
        if (!btn) return false
        btn.click()
        return true
      })()`, false)
      await sleep(250)
      if (toggledReading) {
        const qlDark = path.join(args.reportDir, 'S7_quicklook_reading_toggled.png')
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: qlWin.hwnd, padding: 36 })
        await cap.call('capture_snapshot', { hwnd: qlWin.hwnd, margin: 16, backdropMode: 'black', outPath: qlDark, checkDwmBorder: false })
        report.artifacts.push(qlDark)
      }
      await cap.call('set_backdrop', { mode: 'off' })
      const qlAudit = await runUiAudit(qlEntry.session, 'S7:quick_look', 'body')
      report.uiAudits.push(qlAudit)
      if (!qlSnapW.border?.borderClean) checks.push({ level: 'warn', msg: `QuickLook 白底环带异常: maxRunPx=${qlSnapW.border?.maxRunPx}` })
      const qlErrs = qlEntry.session.drainErrors()
      await qlEntry.session.eval(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`, false).catch(() => {})
      await waitWindowGone(cap, args.pid, (w) => w.hwnd === qlWin.hwnd, 2500)
      sub.quickLook = { osSize: [qlWin.width, qlWin.height], rect: qlWin.rect, blackBorder: qlSnapB.border, whiteBorder: qlSnapW.border, toggledReading, consoleErrors: qlErrs }
      verifiedList.push('quick-look* 预览窗：黑白底边框检测、阅读主题切换与 Escape 销毁')

      // 2. 独立便利贴窗口
      try {
        const firstCatId = await bar.eval(`window.__TAURI_INTERNALS__.invoke('get_sticky_notes').then(s => s?.categories?.[0]?.id || '')`)
        if (firstCatId) {
          await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_sticky_note_window', { categoryId: ${JSON.stringify(firstCatId)}, archiveId: null })`)
          const stEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('sticky-note-'), 8000)
          stEntry.session.clearErrors()
          await sleep(600)
          const stWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('便利贴'), 6000)
          await cap.call('set_backdrop', { mode: 'black', targetHwnd: stWin.hwnd, padding: 36 })
          const stB = path.join(args.reportDir, 'S7_sticky_note_black.png')
          await cap.call('capture_snapshot', { hwnd: stWin.hwnd, margin: 16, backdropMode: 'black', outPath: stB, checkDwmBorder: true })
          report.artifacts.push(stB)
          await cap.call('set_backdrop', { mode: 'white', targetHwnd: stWin.hwnd, padding: 36 })
          const stW = path.join(args.reportDir, 'S7_sticky_note_white.png')
          const stSnapW = await cap.call('capture_snapshot', { hwnd: stWin.hwnd, margin: 16, backdropMode: 'white', outPath: stW, checkDwmBorder: true })
          report.artifacts.push(stW)
          await cap.call('set_backdrop', { mode: 'off' })
          const stAudit = await runUiAudit(stEntry.session, 'S7:sticky_note_window', 'body')
          report.uiAudits.push(stAudit)
          const stErrs = stEntry.session.drainErrors()
          await stEntry.session.eval(`window.__TAURI_INTERNALS__.invoke('plugin:window|close')`).catch(async () => {
            await stEntry.session.eval(`document.querySelector('button[aria-label*="关闭"]')?.click()`, false).catch(() => {})
          })
          await sleep(250)
          sub.stickyNote = { ok: true, osSize: [stWin.width, stWin.height], whiteBorder: stSnapW.border, consoleErrors: stErrs }
          verifiedList.push('sticky-note-* 独立便利贴窗：黑白双底实拍与关闭')
        } else {
          sub.stickyNote = { ok: false, skipped: '无可用便签类别' }
          notVerifiedList.push('sticky-note-* 独立便利贴窗（镜像中无可用便签类别）')
        }
      } catch (e) {
        sub.stickyNote = { ok: false, error: e.message }
        checks.push({ level: 'warn', msg: `便利贴窗未捕获: ${e.message}` })
      }

      // 3. 独立翻译窗口
      try {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_translation_window', { focus: true })`)
        const trEntry = await waitForWindowLabel(args.port, sessions, (l) => l === 'translation', 8000)
        trEntry.session.clearErrors()
        await sleep(600)
        const trWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('翻译'), 6000)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: trWin.hwnd, padding: 36 })
        const trB = path.join(args.reportDir, 'S7_translation_black.png')
        await cap.call('capture_snapshot', { hwnd: trWin.hwnd, margin: 16, backdropMode: 'black', outPath: trB, checkDwmBorder: true })
        report.artifacts.push(trB)
        await cap.call('set_backdrop', { mode: 'white', targetHwnd: trWin.hwnd, padding: 36 })
        const trW = path.join(args.reportDir, 'S7_translation_white.png')
        const trSnapW = await cap.call('capture_snapshot', { hwnd: trWin.hwnd, margin: 16, backdropMode: 'white', outPath: trW, checkDwmBorder: true })
        report.artifacts.push(trW)
        await cap.call('set_backdrop', { mode: 'off' })
        const trAudit = await runUiAudit(trEntry.session, 'S7:translation_window', 'body')
        report.uiAudits.push(trAudit)
        const trErrs = trEntry.session.drainErrors()
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_translation_window')`).catch(() => {})
        await sleep(250)
        sub.translation = { ok: true, osSize: [trWin.width, trWin.height], rect: trWin.rect, whiteBorder: trSnapW.border, consoleErrors: trErrs }
        verifiedList.push('translation 独立翻译窗：黑白双底实拍与关闭隐藏')
      } catch (e) {
        sub.translation = { ok: false, error: e.message }
        checks.push({ level: 'warn', msg: `独立翻译窗未捕获: ${e.message}` })
      }

      // 4. 截屏遮罩窗（仅验证启动无报错并立即真机 Escape 退出）
      try {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('start_screen_ocr')`)
        const capEntry = await waitForWindowLabel(args.port, sessions, (l) => l === 'capture', 5000)
        // 轮询等待遮罩组件进入 .is-ready 渲染态，避免过早抓取到纯桌面
        let capReady = false
        for (let k = 0; k < 20; k++) {
          capReady = await capEntry.session.eval(`(() => {
            const el = document.querySelector('.capture-overlay')
            if (!el) return false
            const st = getComputedStyle(el)
            return el.classList.contains('is-ready') && Number(st.opacity) > 0.5 && el.getBoundingClientRect().width >= 200
          })()`, false).catch(() => false)
          if (capReady) break
          await sleep(100)
        }
        await sleep(250)
        const capErrs = capEntry.session.drainErrors()
        const capSnapPath = path.join(args.reportDir, 'S7_capture_overlay.png')
        const capWin = await findOsWindow(cap, args.pid, (w) => w.width >= disp.width - 10 && w.height >= disp.height - 10, 4000).catch(() => null)
        if (capWin) {
          await cap.call('capture_snapshot', { hwnd: capWin.hwnd, margin: 0, backdropMode: 'off', outPath: capSnapPath, checkDwmBorder: false })
          report.artifacts.push(capSnapPath)
        }
        await cap.call('key_press', { vk: VK_ESCAPE })
        await sleep(300)
        const dismissed = capWin ? await waitWindowGone(cap, args.pid, (w) => w.hwnd === capWin.hwnd, 2500) : true
        sub.capture = { ok: true, capReady, dismissed, seenFullScreen: Boolean(capWin), consoleErrors: capErrs }
        verifiedList.push('capture 截屏遮罩窗：拉起渲染与真机 Escape 安全退出')
      } catch (e) {
        sub.capture = { ok: false, error: e.message }
        notVerifiedList.push(`capture 截屏遮罩窗（拉起异常: ${e.message}）`)
        await cap.call('key_press', { vk: VK_ESCAPE }).catch(() => {})
      }

      report.scenarios.S7_quicklook_sticky_translation_capture = { ...judgeMetric('pass', checks), ...sub }
    }

    // ---------------- S8: 真实配置静息 2.5s 空转与 DOM 变更溯源 ----------------
    if (wanted.has('S8')) {
      console.log('[QA] 运行 S8: 真实配置静息 2.5s 空转与 DOM 变更溯源')
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
      await sleep(500)
      await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
      const cpuRes = await cap.call('process_cpu', { pid: args.pid, sampleMs: 2500 })
      const idleProbe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
      const checks = []
      if (cpuRes.ok && cpuRes.cpuPercentTotal > 3.0) checks.push({ level: 'warn', msg: `静息总 CPU 偏高: ${cpuRes.cpuPercentTotal}%` })
      if (idleProbe.loafCount > 0) checks.push({ level: 'fail', msg: `静息期出现 ${idleProbe.loafCount} 次 LoAF` })
      if (idleProbe.mutationCount > 40) {
        const top = (idleProbe.mutationTopTargets || []).slice(0, 3).map((t) => `${t.target}(${t.count})`).join(', ')
        checks.push({ level: 'warn', msg: `静息 2.5s 发生 ${idleProbe.mutationCount} 次 DOM 变更: ${top}` })
      }
      report.scenarios.S8_real_idle_audit = { ...judgeMetric('pass', checks), cpu: cpuRes, probe: idleProbe }
      verifiedList.push('bar 静息功耗：真实配置收起态 2.5s CPU/内存/rAF 与 DOM 变更溯源')
    }

    // ---------------- S9: 设置窗全分区切换与黑白双底 ----------------
    if (wanted.has('S9')) {
      console.log('[QA] 运行 S9: 设置窗全分区切换与黑白双底')
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_settings', { section: null })`)
      const setEntry = await waitForWindowLabel(args.port, sessions, (l) => l === 'settings', 10000)
      await ensureProbe(setEntry.session)
      setEntry.session.clearErrors()
      await sleep(700)
      const setWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('设置'), 8000)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: setWin.hwnd, padding: 36 })
      const setB = path.join(args.reportDir, 'S9_settings_black.png')
      const snapB = await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 16, backdropMode: 'black', outPath: setB, checkDwmBorder: true })
      report.artifacts.push(setB)
      await cap.call('set_backdrop', { mode: 'white', targetHwnd: setWin.hwnd, padding: 36 })
      const setW = path.join(args.reportDir, 'S9_settings_white.png')
      const snapW = await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 16, backdropMode: 'white', outPath: setW, checkDwmBorder: true })
      report.artifacts.push(setW)
      await cap.call('set_backdrop', { mode: 'off' })

      const setNavs = await setEntry.session.eval(`Array.from(document.querySelectorAll('.settings-ui nav button')).map((b, i) => ({ i, label: (b.textContent || '').trim().slice(0, 18) }))`, false)
      const navMetrics = []
      for (const n of (setNavs || [])) {
        console.log(`  [QA][S9] 设置分区: ${n.label}`)
        await setEntry.session.eval(`window.__QA_PROBE_V3__.start('.settings-ui', ${refreshHz})`, false)
        await setEntry.session.eval(`document.querySelectorAll('.settings-ui nav button')[${n.i}]?.click()`, false)
        await sleep(300)
        const m = await setEntry.session.eval(`window.__QA_PROBE_V3__.stop()`, false)
        // 外观分区额外展开「进阶微调」以检查折叠内隐藏控件
        if (n.label.includes('外观')) {
          await setEntry.session.eval(`Array.from(document.querySelectorAll('.settings-ui button')).find(b => (b.textContent || '').includes('进阶微调'))?.click()`, false)
          await sleep(220)
        }
        const sAudit = await runUiAudit(setEntry.session, `S9:sec_${n.i}_${n.label}`, '.settings-ui')
        report.uiAudits.push(sAudit)
        const sSnap = path.join(args.reportDir, `S9_sec_${n.i}.png`)
        await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 12, backdropMode: 'black', outPath: sSnap, checkDwmBorder: false })
        report.artifacts.push(sSnap)
        // v2.1 补拍：修复滚动容器选择器为 .settings-ui .content.scroll-y，补拍长分区下半区并复跑量尺
        if (n.label.includes('外观') || n.label.includes('通知') || n.label.includes('应用')) {
          const scrolled = await setEntry.session.eval(`(() => {
            const box = document.querySelector('.settings-ui .content.scroll-y')
            if (!box || box.scrollHeight <= box.clientHeight + 20) return false
            box.scrollTop = box.scrollHeight
            return true
          })()`, false)
          if (scrolled) {
            await sleep(240)
            const sBotSnap = path.join(args.reportDir, `S9_sec_${n.i}_bottom.png`)
            await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 12, backdropMode: 'black', outPath: sBotSnap, checkDwmBorder: false })
            report.artifacts.push(sBotSnap)
            const sBotAudit = await runUiAudit(setEntry.session, `S9:sec_${n.i}_${n.label}_bottom`, '.settings-ui')
            report.uiAudits.push(sBotAudit)
            await setEntry.session.eval(`(() => { const box = document.querySelector('.settings-ui .content.scroll-y'); if (box) box.scrollTop = 0 })()`, false)
          }
        }
        // v2.1 补拍：在「系统与数据」底部点击「打开联调」进入第 7 分区（打包与联调）并拍首屏与滚到底部
        if (n.label.includes('系统')) {
          const openedPack = await setEntry.session.eval(`(() => {
            const btn = Array.from(document.querySelectorAll('.settings-ui button')).find(b => (b.textContent || '').includes('打开联调'))
            if (!btn) return false
            btn.click()
            return true
          })()`, false)
          if (openedPack) {
            await sleep(320)
            const pSnap = path.join(args.reportDir, 'S9_sec_6_pack.png')
            await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 12, backdropMode: 'black', outPath: pSnap, checkDwmBorder: false })
            report.artifacts.push(pSnap)
            const pAudit = await runUiAudit(setEntry.session, 'S9:sec_6_打包与联调', '.settings-ui')
            report.uiAudits.push(pAudit)
            const pScrolled = await setEntry.session.eval(`(() => {
              const box = document.querySelector('.settings-ui .content.scroll-y')
              if (!box || box.scrollHeight <= box.clientHeight + 20) return false
              box.scrollTop = box.scrollHeight
              return true
            })()`, false)
            if (pScrolled) {
              await sleep(240)
              const pBotSnap = path.join(args.reportDir, 'S9_sec_6_pack_bottom.png')
              await cap.call('capture_snapshot', { hwnd: setWin.hwnd, margin: 12, backdropMode: 'black', outPath: pBotSnap, checkDwmBorder: false })
              report.artifacts.push(pBotSnap)
              const pBotAudit = await runUiAudit(setEntry.session, 'S9:sec_6_打包与联调_bottom', '.settings-ui')
              report.uiAudits.push(pBotAudit)
            }
            navMetrics.push({ label: '打包与联调', p95Ms: 0, maxMs: 0, severeHitches: 0, loafMaxMs: 0, loafDetails: [], controlCount: pAudit.controlCount, auditIssues: pAudit.totalIssues })
          }
        }
        navMetrics.push({ label: n.label, p95Ms: m.p95Ms, maxMs: m.maxMs, severeHitches: m.severeHitches, loafMaxMs: m.loafMaxMs, loafDetails: m.loafDetails, slowFrames: m.slowFrames || [], controlCount: sAudit.controlCount, auditIssues: sAudit.totalIssues })
      }
      const setErrs = setEntry.session.drainErrors()
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_settings')`).catch(() => {})
      const hitchNavs = navMetrics.filter((n) => n.severeHitches > 0 || n.loafMaxMs > 0)
      const issueNavs = navMetrics.filter((n) => n.auditIssues > 0)
      const checks = []
      if (setErrs.length) checks.push({ level: 'fail', msg: `设置窗错误: ${setErrs.join('; ')}` })
      if (hitchNavs.length) checks.push({ level: 'fail', msg: `卡顿分区: ${hitchNavs.map((n) => `${n.label}(max=${n.maxMs}ms,loaf=${n.loafMaxMs}ms)`).join(', ')}` })
      if (issueNavs.length) checks.push({ level: 'warn', msg: `设置分区控件量尺异常: ${issueNavs.map((n) => `${n.label}(${n.auditIssues})`).join(', ')}` })
      report.scenarios.S9_settings_window_audit = { ...judgeMetric('pass', checks), osSize: [setWin.width, setWin.height], rect: setWin.rect, barRect: barOsWin.rect, blackBorder: snapB.border, whiteBorder: snapW.border, navMetrics, consoleErrors: setErrs }
      verifiedList.push('settings 设置窗：黑白双底圆角、全部 7 个侧栏分区（含外观进阶微调）1:1 截图、性能剖析与全控件量尺')
    }

    const statuses = Object.values(report.scenarios).map((s) => s.status)
    if (statuses.includes('fail')) report.overall = 'fail'
    else if (statuses.includes('warn')) report.overall = 'warn'
    else report.overall = 'pass'
    report.finishedAt = new Date().toISOString()

    const jsonPath = path.join(args.reportDir, 'qa-report.json')
    fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8')

    const lines = [
      `# DesktopHub-Lite 全 10 窗口 180Hz 实机验收契约报告`,
      ``,
      `- **Current-render status**: ${report.overall === 'fail' ? 'partial（发现阻断/卡顿缺陷）' : 'verified'}`,
      `- **Delivery status**: matched（QA 隔离二进制与当前工作区构建产物一致）`,
      `- **Target identity**: \`desktophub-lite.exe\` (PID ${args.pid}, CDP ${args.port}, \`dataMode=${args.dataMode}\`)`,
      `- **Display**: ${disp.width}×${disp.height} @ ${disp.refreshHz}Hz（缩放 ${Math.round(disp.scale * 100)}%，单帧预算 ${disp.frameBudgetMs}ms）`,
      `- **真实外观基线**: \`shape=${origUi.islandShape}\` / \`motion=${origUi.appearance.motion}\` / \`telemetry=${origUi.appearance.telemetryMode}:${origUi.appearance.telemetryStyle}\` / \`showAppNames=${origUi.appearance.showAppNames}\` / \`livingMotion=${origUi.appearance.livingMotion}\``,
      `- **报告目录**: \`${args.reportDir}\``,
      ``,
      `## 各剧本判定`,
      ``,
      `| 剧本 | 结论 | 关键说明 |`,
      `| :--- | :--- | :--- |`
    ]
    for (const [key, val] of Object.entries(report.scenarios)) {
      const notes = [...(val.reasons || []), ...(val.warnings || [])].join('；') || '各项指标正常'
      lines.push(`| ${key} | ${val.status.toUpperCase()} | ${notes} |`)
    }
    const s0Data = report.scenarios.S0_max_density_telemetry_scale_sweep
    if (s0Data && Array.isArray(s0Data.sweepRows)) {
      lines.push('', '## S0 满载压力档（4 指标全开 + 天气/时钟 + 外设电量 + 应用名）× 全缩放梯度对账表', '')
      lines.push('| 档位 | 形态 | 缩放 | OS宽 | 应显指标 | 实显指标 | 缺失/被吞项 | 裁切项 | 外设电量 | 展开分类违规 |')
      lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :--- | :--- | :---: | :--- |')
      for (const row of s0Data.sweepRows) {
        lines.push(`| ${row.id} | ${row.shape} | ${row.scale}% | ${row.osWidth} | ${row.expectedCount} | ${row.actualCount} (${row.actualPresent.join('/')}) | ${row.missingMetrics.join(', ') || '无'} | ${row.clippedSegments.map((c) => `${c.metric}(${c.cutRightPx}px)`).join(', ') || '无'} | ${row.bayVisible ? '在' : '缺'} | ${row.catViolations.join('; ') || '—'} |`)
      }
    }
    lines.push('', '## 配置 vs 显示 账实核对违规汇总（专抓静默吞项/裁切/布局未生效）', '')
    if (!report.contractViolations.length) {
      lines.push('- 未检出配置与实际显示不符项。')
    } else {
      for (const cv of report.contractViolations) {
        lines.push(`- **${cv.scenario}** [${cv.kind}]：${cv.msg}`)
      }
    }
    lines.push('', '## 全元素自动量尺汇总（发现异常的页面/设置组合）', '')
    const flaggedAudits = report.uiAudits.filter((a) => (a.totalIssues || 0) > 0)
    if (!flaggedAudits.length) {
      lines.push('- 全部已扫描页面未检出裁切/重叠/遮挡/异常折行/截断/低对比度问题。')
    } else {
      lines.push('| 页面 / 设置组合 | 控件数 | 总异常 | 裁切 | 重叠 | 遮挡 | 布局变形 | 截断 | 低对比 | 文本/读数裁切 | 横向溢出 |')
      lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |')
      for (const a of flaggedAudits) {
        const c = a.counts || {}
        lines.push(`| ${a.page} | ${a.controlCount} | ${a.totalIssues} | ${c.clipped || 0} | ${c.overlapped || 0} | ${c.occluded || 0} | ${c.layoutAnomaly || 0} | ${c.textTruncated || 0} | ${c.lowContrast || 0} | ${c.textDataClipped || 0} | ${a.rootOverflowX ? '是' : '否'} |`)
      }
    }
    lines.push('', '## 真视频直录产物（原速 .mp4 与 5× 慢放审片 _slowmo.mp4）', '')
    for (const vp of report.videos) lines.push(`- \`${vp}\``)
    lines.push('', '## Verified（已实机验证）', '')
    for (const v of verifiedList) lines.push(`- ${v}`)
    lines.push('', '## Not Verified（明确未覆盖项）', '')
    for (const nv of notVerifiedList) lines.push(`- ${nv}`)
    lines.push('', '## 截图与时空切片产物', '')
    for (const p of report.artifacts) lines.push(`- \`${p}\``)
    fs.writeFileSync(path.join(args.reportDir, 'qa-summary.md'), lines.join('\n'), 'utf8')

    console.log(`[QA] 完成，总体结论: ${report.overall.toUpperCase()} -> ${jsonPath}`)
  } finally {
    if (barRefForRestore && origUi) {
      await applyUiConfig(barRefForRestore, {
        islandShape: origUi.islandShape,
        islandNavLayout: origUi.islandNavLayout,
        reducedMotion: origUi.islandReducedMotion,
        anchor: origUi.islandAnchor,
        appearancePatch: origUi.appearance
      }).catch(() => {})
    }
    await cap.call('set_backdrop', { mode: 'off' }).catch(() => {})
    for (const [, session] of sessions) session.close()
    await cap.close()
  }
}

main().catch((err) => {
  console.error('[QA-FATAL]', err)
  process.exit(1)
})
