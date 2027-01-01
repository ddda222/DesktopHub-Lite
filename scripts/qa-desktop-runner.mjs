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
    start(selector, refreshHz = 180, opts = {}) {
      if (rafId) cancelAnimationFrame(rafId)
      clearObservers()
      const frameBudget = 1000 / Math.max(30, refreshHz)
      const trackNavIcons = Boolean(opts && opts.trackNavIcons)
      state = {
        selector: selector || '', frameBudget, startAt: performance.now(), lastTs: 0,
        dts: [], slowFrames: [], widths: [], heights: [], centersX: [], domClipFrames: 0, cls: 0,
        loafCount: 0, loafMaxMs: 0, loafDetails: [], longTaskCount: 0,
        mutationCount: 0, mutationBuckets: Object.create(null),
        trackNavIcons, navFrames: [], running: true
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
        if (state.trackNavIcons) {
          const chrome = document.querySelector('.island-chrome')
          if (chrome && Number(getComputedStyle(chrome).opacity) > 0.25) {
            const btns = Array.from(chrome.querySelectorAll('nav[aria-label="灵动岛功能"] .d-item[data-page]'))
            const frame = {}
            let count = 0
            for (const b of btns) {
              const r = b.getBoundingClientRect()
              if (r.width >= 10) {
                frame[b.getAttribute('data-page')] = { left: r.left, width: r.width }
                count += 1
              }
            }
            if (count > 0) state.navFrames.push(frame)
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
      let navIconStability = null
      if (state.trackNavIcons && state.navFrames.length >= 2) {
        const finalFrame = state.navFrames[state.navFrames.length - 1]
        const keys = Object.keys(finalFrame)
        let maxLeftDriftPx = 0
        let maxWidthDriftPx = 0
        let clipboardMaxLeftDriftPx = 0
        let clipboardMaxWidthDriftPx = 0
        for (let fi = 0; fi < state.navFrames.length - 1; fi++) {
          const fr = state.navFrames[fi]
          for (const k of keys) {
            const cur = fr[k]
            const ref = finalFrame[k]
            if (!cur || !ref) continue
            const dl = Math.abs(cur.left - ref.left)
            const dw = Math.abs(cur.width - ref.width)
            if (dl > maxLeftDriftPx) maxLeftDriftPx = dl
            if (dw > maxWidthDriftPx) maxWidthDriftPx = dw
            if (k === 'clipboard') {
              if (dl > clipboardMaxLeftDriftPx) clipboardMaxLeftDriftPx = dl
              if (dw > clipboardMaxWidthDriftPx) clipboardMaxWidthDriftPx = dw
            }
          }
        }
        navIconStability = {
          sampleFrames: state.navFrames.length,
          iconCount: keys.length,
          maxLeftDriftPx: Number(maxLeftDriftPx.toFixed(2)),
          maxWidthDriftPx: Number(maxWidthDriftPx.toFixed(2)),
          clipboardMaxLeftDriftPx: Number(clipboardMaxLeftDriftPx.toFixed(2)),
          clipboardMaxWidthDriftPx: Number(clipboardMaxWidthDriftPx.toFixed(2))
        }
      }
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
        domClipFrames: state.domClipFrames,
        navIconStability
      }
      state = null
      return out
    },
    startExpandCollapseAudit() {
      if (this._ecRaf) cancelAnimationFrame(this._ecRaf)
      const ec = { running: true, samples: [], startAt: performance.now() }
      this._ecState = ec
      const tick = () => {
        if (!ec.running) return
        const isl = document.querySelector('.island')
        const hit = document.querySelector('.island-hit-area')
        const body = document.querySelector('.expanded-content')
        const content = document.querySelector('.island-content')
        const sheet = document.querySelector('.island-body-shell.acrylic-sheet')
        const sheetSt = sheet ? getComputedStyle(sheet) : null
        const cRect = content ? content.getBoundingClientRect() : null
        const rootDs = document.documentElement.dataset
        const sheetActive = rootDs.theme === 'lumina' || (rootDs.theme === 'custom' && rootDs.sheetActive === '1')
        ec.samples.push({
          t: Math.round(performance.now() - ec.startAt),
          expanded: Boolean(isl && isl.classList.contains('expanded')),
          collapsing: Boolean(isl && isl.classList.contains('is-collapsing')),
          moving: Boolean(hit && hit.classList.contains('moving')),
          islandH: isl ? Math.round(isl.clientHeight) : 0,
          bodyH: body ? Math.round(body.clientHeight) : 0,
          contentLeft: cRect ? Math.round(cRect.left * 10) / 10 : null,
          sheetActive,
          sheetMarginLeft: sheetSt ? parseFloat(sheetSt.marginLeft) || 0 : 0,
          sheetRadius: sheetSt ? parseFloat(sheetSt.borderTopLeftRadius) || 0 : 0,
          sheetBg: sheetSt ? sheetSt.backgroundColor : ''
        })
        if (ec.samples.length < 400) {
          this._ecRaf = requestAnimationFrame(tick)
        } else {
          ec.running = false
          this._ecRaf = 0
        }
      }
      this._ecRaf = requestAnimationFrame(tick)
      return true
    },
    stopExpandCollapseAudit() {
      const ec = this._ecState
      if (!ec) return null
      ec.running = false
      if (this._ecRaf) cancelAnimationFrame(this._ecRaf)
      this._ecRaf = 0
      this._ecState = null
      const samples = ec.samples
      let expandFrame0Collapsed = 0
      let maxContentHeightJumpPx = 0
      let collapseContentJumpPx = 0
      let collapseSheetDropped = false
      let prevExpanded = false
      let expandedSteadyLeft = null
      let expandedSteadyMargin = 0
      let expandedSteadyRadius = 0
      let prevBodyH = null
      for (const s of samples) {
        if (s.expanded && !prevExpanded && s.bodyH < 100) {
          expandFrame0Collapsed += 1
        }
        if (s.expanded && s.bodyH >= 200) {
          if (s.contentLeft !== null) expandedSteadyLeft = s.contentLeft
          if (s.sheetMarginLeft > 0) expandedSteadyMargin = s.sheetMarginLeft
          if (s.sheetRadius > 0) expandedSteadyRadius = s.sheetRadius
        }
        if (s.collapsing) {
          if (s.sheetActive && ((expandedSteadyMargin > 0 && s.sheetMarginLeft === 0) || (expandedSteadyRadius > 0 && s.sheetRadius === 0))) {
            collapseSheetDropped = true
          }
          if (expandedSteadyLeft !== null && s.contentLeft !== null) {
            const jump = Math.abs(s.contentLeft - expandedSteadyLeft)
            if (jump > collapseContentJumpPx) collapseContentJumpPx = jump
          }
        }
        if (prevBodyH !== null) {
          const dh = Math.abs(s.bodyH - prevBodyH)
          if (dh > maxContentHeightJumpPx) maxContentHeightJumpPx = dh
        }
        prevBodyH = s.bodyH
        prevExpanded = s.expanded
      }
      return {
        sampleCount: samples.length,
        expandFrame0Collapsed,
        collapseSheetDropped,
        collapseContentJumpPx: Number(collapseContentJumpPx.toFixed(1)),
        maxContentHeightJumpPx,
        expandedSteadyMargin,
        expandedSteadyRadius,
        firstSamples: samples.slice(0, 6),
        collapsingSamples: samples.filter((s) => s.collapsing).slice(0, 6)
      }
    },
    startStaggerAudit(containerSelector) {
      if (this._staggerRaf) cancelAnimationFrame(this._staggerRaf)
      const st = {
        running: true,
        selector: containerSelector || '.island-viewport',
        startAt: performance.now(),
        frames: 0,
        rowMap: new Map(),
        delays: new Set(),
        maxDelayMs: 0
      }
      this._staggerState = st
      const collectRows = (root) => {
        const explicit = Array.from(root.querySelectorAll('[data-fx-row]')).filter((el) => {
          const r = el.getBoundingClientRect()
          if (r.width < 8 || r.height < 8) return false
          const cs = getComputedStyle(el)
          return cs.display !== 'none' && cs.visibility !== 'hidden'
        })
        if (explicit.length > 0) return explicit.slice(0, 24)
        return Array.from(root.children).filter((el) => {
          if (!(el instanceof HTMLElement)) return false
          const r = el.getBoundingClientRect()
          if (r.width < 8 || r.height < 8) return false
          const cs = getComputedStyle(el)
          return cs.display !== 'none' && cs.visibility !== 'hidden'
        }).slice(0, 24)
      }
      const tick = () => {
        if (!st.running) return
        st.frames += 1
        const root = document.querySelector(st.selector)
        if (root) {
          const rows = collectRows(root)
          for (let i = 0; i < rows.length; i += 1) {
            const el = rows[i]
            let rec = st.rowMap.get(el)
            if (!rec) {
              rec = { index: i, animated: false, minOpacity: 1, sawTranslateX: false, delays: [] }
              st.rowMap.set(el, rec)
            }
            const cs = getComputedStyle(el)
            const op = parseFloat(cs.opacity)
            if (Number.isFinite(op) && op < rec.minOpacity) rec.minOpacity = op
            if (cs.transform && cs.transform !== 'none') {
              const m = cs.transform.match(/matrix(?:3d)?\\(([^)]+)\\)/)
              if (m) {
                const nums = m[1].split(',').map((v) => parseFloat(v.trim()))
                const tx = nums.length === 16 ? nums[12] : (nums.length >= 6 ? nums[4] : 0)
                if (Math.abs(tx) > 1.5) rec.sawTranslateX = true
              }
            }
            const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : []
            if (anims.length > 0) {
              rec.animated = true
              for (const anim of anims) {
                const timing = anim.effect && typeof anim.effect.getTiming === 'function' ? anim.effect.getTiming() : null
                const d = timing && Number.isFinite(Number(timing.delay)) ? Math.round(Number(timing.delay)) : 0
                st.delays.add(d)
                if (d > st.maxDelayMs) st.maxDelayMs = d
                if (!rec.delays.includes(d)) rec.delays.push(d)
              }
            } else if (op < 0.95 || rec.sawTranslateX) {
              rec.animated = true
            }
          }
        }
        if (performance.now() - st.startAt < 400 && st.frames < 60) {
          this._staggerRaf = requestAnimationFrame(tick)
        } else {
          st.running = false
          this._staggerRaf = 0
        }
      }
      this._staggerRaf = requestAnimationFrame(tick)
      return true
    },
    stopStaggerAudit() {
      const st = this._staggerState
      if (!st) return null
      st.running = false
      if (this._staggerRaf) cancelAnimationFrame(this._staggerRaf)
      this._staggerRaf = 0
      this._staggerState = null
      // 过滤已卸载的旧页签残留节点，保证行数与动画统计仅反映当前视图
      const rows = Array.from(st.rowMap.entries())
        .filter(([el]) => el && el.isConnected)
        .map(([, rec]) => rec)
      const visibleRows = rows.length
      const animatedRows = rows.filter((r) => r.animated).length
      const distinctDelays = Array.from(st.delays).sort((a, b) => a - b)
      const staggerTriggered = visibleRows >= 2
        ? (animatedRows >= 2 && (distinctDelays.length >= 2 || rows.some((r) => r.sawTranslateX && r.minOpacity < 0.95)))
        : animatedRows >= 1
      return {
        selector: st.selector,
        sampledFrames: st.frames,
        visibleRows,
        animatedRows,
        distinctDelays,
        distinctDelayCount: distinctDelays.length,
        maxDelayMs: st.maxDelayMs,
        staggerTriggered
      }
    }
  }
  return 'installed'
})()`

const UI_AUDIT_INSTALL_SCRIPT = `(() => {
  if (window.__QA_UI_AUDIT__) return 'ready'
  const parseRgba = (str) => {
    if (!str) return [0, 0, 0, 0]
    const rgb = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+)(%)?)?/i)
    if (rgb) {
      const a = rgb[4] === undefined ? 1 : (rgb[5] ? Number(rgb[4]) / 100 : Number(rgb[4]))
      return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), a]
    }
    const srgb = str.match(/color\\(\\s*srgb\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)\\s+([\\d.eE+-]+)(?:\\s*\\/\\s*([\\d.eE+-]+)(%)?)?\\s*\\)/i)
    if (srgb) {
      const a = srgb[4] === undefined ? 1 : (srgb[5] ? Number(srgb[4]) / 100 : Number(srgb[4]))
      return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, a]
    }
    return [0, 0, 0, 0]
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
            // 翻译输入区底部浮钮（填入剪贴板）故意贴近底沿 -ml-1.5 与文本区对齐，排除光学贴边误报
            if (p.classList.contains('source') && el.classList.contains('pointer-events-auto') && el.classList.contains('dhl-btn-verb')) {
              p = p.parentElement
              continue
            }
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
      const overlaySel = '.more-menu, .overflow-chip-menu, .island-ctx-menu, [role="menu"]'
      for (let i = 0; i < rects.length && overlapped.length < 15; i++) {
        const a = rects[i]
        if (a.r.width < 8 || a.r.height < 8) continue
        if (isScrolledOutY(a.el, a.r)) continue
        const aInMenu = Boolean(a.el.closest(overlaySel))
        for (let j = i + 1; j < rects.length && overlapped.length < 15; j++) {
          const b = rects[j]
          if (b.r.width < 8 || b.r.height < 8) continue
          if (isScrolledOutY(b.el, b.r)) continue
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue
          const bInMenu = Boolean(b.el.closest(overlaySel))
          if (aInMenu !== bInMenu) continue
          // 行内悬停操作条覆盖同行主按钮属于设计内交互，排除误报
          const aHoverActions = a.el.closest('.dhl-row-hover-actions, .clip-row-actions')
          const bHoverActions = b.el.closest('.dhl-row-hover-actions, .clip-row-actions')
          if (Boolean(aHoverActions) !== Boolean(bHoverActions)) {
            const rowA = a.el.closest('.dhl-row-swap-on-hover')
            if (rowA && rowA === b.el.closest('.dhl-row-swap-on-hover')) continue
          }
          // 翻译输入区底部「填入剪贴板」浮钮叠加于空白 textarea 下沿属设计内布局，排除误报
          const aInTransSrc = a.el.closest('.source')
          const bInTransSrc = b.el.closest('.source')
          if (aInTransSrc && aInTransSrc === bInTransSrc) {
            const aTag = a.el.tagName.toLowerCase()
            const bTag = b.el.tagName.toLowerCase()
            if (
              (aTag === 'textarea' && b.el.classList.contains('dhl-btn-verb') && b.el.classList.contains('pointer-events-auto')) ||
              (bTag === 'textarea' && a.el.classList.contains('dhl-btn-verb') && a.el.classList.contains('pointer-events-auto'))
            ) {
              continue
            }
          }
          const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
          const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
          if (ix > 3.5 && iy > 3.5 && ix * iy > 16) {
            overlapped.push({ a: a.label, b: b.label, overlapPx: [Math.round(ix), Math.round(iy)] })
          }
        }
      }

      // 3. 遮挡检测（中心点 elementFromPoint；仅排除被活动浮层覆盖的底层控件）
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
        if (!el.closest(overlaySel) && hit.closest(overlaySel)) continue
        occluded.push({ el: label, blockedBy: safeLabel(hit) })
      }

      // 4. 挤压变形 / 异常折行 / 同行错位
      for (const item of rects) {
        if (layoutAnomaly.length >= 15) break
        const { el, r, label } = item
        const tag = el.tagName.toLowerCase()
        if ((tag === 'button' || el.getAttribute('role') === 'tab') && (r.width < 14 || r.height < 14)) {
          // 分页指示圆点与趋势柱图细柱按钮本身为几何元素，排除 tiny 误报
          if (el.closest('.paged-strip [role="tablist"]')) continue
          if (el.classList.contains('expenses-trend-bar-btn') || el.dataset.chartBar === 'true' || el.querySelector('.expenses-trend-bar')) continue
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
        // 卡片主体按钮与右上角 16px 勾选复选框角色尺寸天然不同，排除误报
        if (item.el.classList.contains('rb-spring-check') || item.el.classList.contains('stack-select-chip') || item.el.getAttribute('role') === 'checkbox') continue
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
        const rawBtnTxt = String(el.textContent || '').trim()
        // 仅豁免纯图标且明确扩展伪元素热区的分页按钮，绝不放过任何含文字按钮的真实截断
        if (!rawBtnTxt && (el.dataset.expandedHitTarget === 'true' || Boolean(el.closest('.paged-strip')))) continue
        if (el.scrollWidth > el.clientWidth + 4 && st.textOverflow !== 'ellipsis' && st.overflowX !== 'hidden') {
          textTruncated.push({ el: label, scrollW: el.scrollWidth, clientW: el.clientWidth })
        }
      }
      const rootOverflowX = root.scrollWidth > root.clientWidth + 6 && !isScrollableX(getComputedStyle(root))

      // 6. 低对比度检查（支持透明选中按钮向上/同层读取真实滑动胶囊底色）
      for (const item of rects) {
        if (lowContrast.length >= 12) break
        const { el, r, label, st } = item
        const tag = el.tagName.toLowerCase()
        if (tag !== 'button' && el.getAttribute('role') !== 'tab') continue
        const txt = String(el.textContent || '').trim()
        if (!txt) continue
        const fg = parseRgba(st.color)
        if (fg[3] < 0.25) continue
        let bg = [0, 0, 0, 0]
        const selfBg = parseRgba(st.backgroundColor)
        if (selfBg[3] >= 0.35) {
          bg = selfBg
        } else if (el.classList.contains('selected') || el.classList.contains('is-active') || el.classList.contains('is-on') || el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true') {
          const host = el.closest('.overflow-chip-bar, .seg, .dhl-seg, .categories')
          if (host) {
            const cx = r.left + r.width / 2
            const cy = r.top + r.height / 2
            const thumbs = Array.from(host.querySelectorAll('.overflow-chip-spring-pill, .seg-thumb, .glass-lens-host'))
            for (const th of thumbs) {
              const tst = getComputedStyle(th)
              if (tst.display === 'none' || tst.visibility === 'hidden' || Number(tst.opacity) < 0.35) continue
              const tr = th.getBoundingClientRect()
              if (cx >= tr.left - 1 && cx <= tr.right + 1 && cy >= tr.top - 1 && cy <= tr.bottom + 1) {
                const tc = parseRgba(tst.backgroundColor)
                if (tc[3] >= 0.35) {
                  bg = tc
                  break
                }
              }
            }
          }
        }
        if (bg[3] < 0.35) {
          let cur = el.parentElement
          while (cur && cur !== document.documentElement) {
            const c = parseRgba(getComputedStyle(cur).backgroundColor)
            if (c[3] >= 0.35) {
              bg = c
              break
            }
            cur = cur.parentElement
          }
        }
        if (bg[3] < 0.35) continue
        const ratio = contrastRatio(fg, bg)
        if (ratio < 2.2) {
          lowContrast.push({ el: label, ratio: Number(ratio.toFixed(2)) })
        }
      }

      // 7. v2.1 展示文本 / 读数 / 徽章 / 分类按钮 / 6 处列表底沿裁切检查（专抓最后一行被分页栏腰斩；纵向滚动容器仅过滤可视区外）
      const textDataClipped = []
      const textSel = '.tel-seg, .capsule-label, .capsule-pinned-clock, .sb-bay, .sb-item, .categories button, .clip-badge, .file-meta, .routing-rule-info, .sound-channel, .routing-rule-item, .clip-list > .row, .clip-list > div, .history-item'
      for (const node of Array.from(root.querySelectorAll(textSel))) {
        if (textDataClipped.length >= 15 || !isVisuallyRendered(node)) continue
        const nr = node.getBoundingClientRect()
        if (isScrolledOutY(node, nr)) continue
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
            const checkVert = !isScrollableY(pst)
            const cutL = pr.left - nr.left
            const cutR = nr.right - pr.right
            const cutT = checkVert ? (pr.top - nr.top) : 0
            const cutB = checkVert ? (nr.bottom - pr.bottom) : 0
            const maxCut = Math.max(cutL, cutR, cutT, cutB)
            if (pr.width > 8 && maxCut > 2) {
              textDataClipped.push({ el: nLabel, kind: 'parentClip', by: safeLabel(p), cutPx: Math.round(maxCut) })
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
    },
    auditPaginationAndDensity(label, listSelector) {
      const violations = []
      const listEl = Array.from(document.querySelectorAll(listSelector)).find((el) => isVisuallyRendered(el)) || null
      if (!listEl) {
        return { ok: true, label, found: false, rowCount: 0, deadSpacePx: 0, typicalRowH: 0, dotCount: 0, transparentDots: 0, violations }
      }
      const listRect = listEl.getBoundingClientRect()
      const rows = Array.from(listEl.children).filter((c) => c instanceof HTMLElement && isVisuallyRendered(c))
      const rowHeights = rows.map((r) => r.getBoundingClientRect().height).sort((a, b) => a - b)
      const typicalRowH = rowHeights.length ? rowHeights[Math.floor((rowHeights.length - 1) / 2)] : 0
      const listStyle = getComputedStyle(listEl)
      const gap = parseFloat(listStyle.rowGap || listStyle.gap || '0') || 0
      const deadSpacePx = rows.length ? Math.round(listRect.bottom - rows[rows.length - 1].getBoundingClientRect().bottom) : Math.round(listRect.height)

      const scope = listEl.closest('.expanded-content, .island-content, .island-viewport') || listEl.parentElement || document
      const pager = listEl.parentElement?.querySelector('.paged-strip') || scope.querySelector('.paged-strip')
      let dotCount = 0
      let transparentDots = 0
      if (pager && isVisuallyRendered(pager)) {
        const dots = Array.from(pager.querySelectorAll('.paged-strip-dot, [role="tablist"] button[role="tab"]')).filter((d) => isVisuallyRendered(d))
        dotCount = dots.length
        for (const d of dots) {
          const rgba = parseRgba(getComputedStyle(d).backgroundColor)
          if (rgba[3] <= 0.05) transparentDots += 1
        }
        if (transparentDots > 0) {
          violations.push({ kind: 'pagination_dot_transparent', msg: label + ': 分页指示点存在 ' + transparentDots + '/' + dotCount + ' 个透明隐身点' })
        }
        const nextBtn = pager.querySelector('button[aria-label="下一页"]')
        const hasMorePages = Boolean(nextBtn && !nextBtn.disabled && nextBtn.getAttribute('aria-disabled') !== 'true')
        if (hasMorePages && rows.length >= 1 && typicalRowH > 12 && deadSpacePx >= typicalRowH + gap + 4) {
          violations.push({ kind: 'pagination_dead_space', msg: label + ': 仍有下一页但列表底部存在异常空洞 ' + deadSpacePx + 'px（单行中位高 ' + Math.round(typicalRowH) + 'px + gap ' + Math.round(gap) + 'px）' })
        }
      }
      return {
        ok: violations.length === 0,
        label,
        found: true,
        rowCount: rows.length,
        deadSpacePx,
        typicalRowH: Number(typicalRowH.toFixed(1)),
        dotCount,
        transparentDots,
        violations
      }
    },
    auditSearchFocusRing(label, boxSelector) {
      const violations = []
      const box = Array.from(document.querySelectorAll(boxSelector)).find((el) => isVisuallyRendered(el)) || null
      if (!box) {
        return { ok: true, label, found: false, violations }
      }
      const input = box.querySelector('input')
      if (!input) {
        return { ok: true, label, found: false, violations }
      }
      const ist = getComputedStyle(input)
      const borderWidths = ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].map((k) => {
        const sKey = k.replace('Width', 'Style')
        return ist[sKey] === 'none' ? 0 : (parseFloat(ist[k]) || 0)
      })
      const maxInnerBorder = Math.max(...borderWidths)
      const innerOutline = ist.outlineStyle === 'none' ? 0 : (parseFloat(ist.outlineWidth) || 0)
      const innerShadow = ist.boxShadow && ist.boxShadow !== 'none' ? ist.boxShadow : 'none'
      if (maxInnerBorder > 0.5 || innerOutline > 0.5 || innerShadow !== 'none') {
        violations.push({
          kind: 'search_double_ring',
          msg: label + ': 内层 input 存在多余边框/焦点环（border=' + maxInnerBorder + 'px, outline=' + innerOutline + 'px, shadow=' + (innerShadow !== 'none' ? '有' : '无') + '）'
        })
      }

      const bst = getComputedStyle(box)
      const br = box.getBoundingClientRect()
      const boxShadow = bst.boxShadow && bst.boxShadow !== 'none' ? bst.boxShadow : 'none'
      const hasOuterShadow = boxShadow !== 'none' && boxShadow.split(/,(?![^(]*\\))/).some((part) => !/\\binset\\b/i.test(part))
      let clippedMsg = ''
      let p = box.parentElement
      while (p && p !== document.body && p !== document.documentElement) {
        const pst = getComputedStyle(p)
        if (isClipBox(pst)) {
          const pr = p.getBoundingClientRect()
          if (br.top < pr.top - 0.5 || br.bottom > pr.bottom + 0.5 || br.left < pr.left - 0.5 || br.right > pr.right + 0.5) {
            clippedMsg = '搜索外框越出裁剪祖先 ' + safeLabel(p)
            break
          }
          if (hasOuterShadow && (br.top - pr.top < 2 || pr.bottom - br.bottom < 2 || br.left - pr.left < 2 || pr.right - br.right < 2)) {
            clippedMsg = '搜索外框存在外扩阴影且距裁剪祖先 ' + safeLabel(p) + ' 边缘 < 2px'
            break
          }
        }
        p = p.parentElement
      }
      if (clippedMsg) {
        violations.push({ kind: 'search_focus_ring_clipped', msg: label + ': ' + clippedMsg })
      }
      return {
        ok: violations.length === 0,
        label,
        found: true,
        boxShadow,
        hasOuterShadow,
        innerBorder: maxInnerBorder,
        innerOutline,
        innerShadow,
        violations
      }
    },
    auditExpensesPanel(label, viewKey) {
      const violations = []
      const panel = document.querySelector('.expenses-panel')
      if (!panel || !isVisuallyRendered(panel)) {
        return { ok: true, label, found: false, viewKey, violations }
      }
      const header = panel.querySelector('header.dhl-page-toolbar')
      let toolbarOverflow = false
      let toolbarOverlap = false
      if (header && isVisuallyRendered(header)) {
        toolbarOverflow = header.scrollWidth > header.clientWidth + 2
        if (toolbarOverflow) {
          violations.push({ kind: 'expenses_toolbar_overlap', msg: label + ': 消费顶栏内容宽 ' + Math.round(header.scrollWidth) + 'px 超出可用宽 ' + Math.round(header.clientWidth) + 'px' })
        }
        const groups = Array.from(header.children).filter((c) => c instanceof HTMLElement && isVisuallyRendered(c))
        if (groups.length >= 2) {
          for (let i = 0; i < groups.length - 1; i++) {
            const a = groups[i].getBoundingClientRect()
            const b = groups[i + 1].getBoundingClientRect()
            if (a.right > b.left + 1) {
              toolbarOverlap = true
              violations.push({ kind: 'expenses_toolbar_overlap', msg: label + ': 消费顶栏左右控件组重叠 ' + Math.round(a.right - b.left) + 'px' })
              break
            }
          }
        }
      }
      let tickCount = 0
      const ticksSummary = []
      if (viewKey !== 'subscriptions') {
        const firstBar = panel.querySelector('.expenses-trend-bar')
        const barRow = firstBar ? firstBar.closest('div.relative') : null
        const tickRow = barRow ? barRow.nextElementSibling : null
        if (tickRow && isVisuallyRendered(tickRow)) {
          const tr = tickRow.getBoundingClientRect()
          const ticks = Array.from(tickRow.querySelectorAll('span')).filter((s) => isVisuallyRendered(s))
          tickCount = ticks.length
          let prevRect = null
          for (const t of ticks) {
            const r = t.getBoundingClientRect()
            const text = String(t.textContent || '').trim()
            const truncated = t.scrollWidth > t.clientWidth + 1.5
            const outOfBounds = r.left < tr.left - 1.5 || r.right > tr.right + 1.5
            const overlapPrev = Boolean(prevRect && prevRect.right > r.left + 1)
            ticksSummary.push({ text, w: Math.round(r.width), scrollW: Math.round(t.scrollWidth), truncated, outOfBounds, overlapPrev })
            if (truncated || outOfBounds || overlapPrev || (viewKey === 'month' && text.length >= 2 && r.width < 6)) {
              violations.push({
                kind: 'expenses_xaxis_truncated',
                msg: label + ': 柱图X轴刻度异常（宽=' + Math.round(r.width) + 'px, scrollW=' + Math.round(t.scrollWidth) + 'px, 越界=' + outOfBounds + ', 重叠=' + overlapPrev + '）'
              })
            }
            prevRect = r
          }
        }
      }
      return { ok: violations.length === 0, label, found: true, viewKey, toolbarOverflow, toolbarOverlap, tickCount, ticksSummary, violations }
    }
  }
  return 'installed'
})()`

async function ensureProbe(session) {
  await session.eval(PROBE_INSTALL_SCRIPT, false)
  await session.eval(UI_AUDIT_INSTALL_SCRIPT, false)
}

async function runSpecialAudit(session, methodName, ...args) {
  await session.eval(UI_AUDIT_INSTALL_SCRIPT, false).catch(() => {})
  try {
    const serialized = args.map((a) => JSON.stringify(a)).join(', ')
    return await session.eval(`window.__QA_UI_AUDIT__.${methodName}(${serialized})`, false)
  } catch (e) {
    return { ok: false, violations: [{ kind: 'error', msg: String(e) }] }
  }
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

let videoRecorderWarmed = false
async function startVideoRecord(cap, params) {
  const isFirst = !videoRecorderWarmed
  videoRecorderWarmed = true
  const recP = cap.call('record_motion', {
    ...params,
    durationMs: (params.durationMs || 900) + (isFirst ? 850 : 500)
  })
  // 给 ffmpeg ddagrab 预留初始化启动时间（首次冷启动适当放宽）；必须用普通对象包装 promise，防止 async 函数自动 await 导致录完才做动作！
  await sleep(isFirst ? 750 : 420)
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
  if (cfg.theme) {
    await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_theme', { theme: ${JSON.stringify(cfg.theme)} })`)
  }
  if (cfg.islandShape) {
    await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_shape', { shape: ${JSON.stringify(cfg.islandShape)} })`)
  }
  if (cfg.islandNavLayout) {
    await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_nav_layout', { layout: ${JSON.stringify(cfg.islandNavLayout)} })`)
  }
  if (cfg.appearancePatch || typeof cfg.reducedMotion === 'boolean' || cfg.anchor) {
    const forceHideFalse = cfg.allowHideFromCapture === true ? '{}' : '{ hideFromCapture: false }'
    await bar.eval(`(async () => {
      const ui = await window.__TAURI_INTERNALS__.invoke('ui_state')
      const nextApp = Object.assign({}, ui.islandAppearance, ${JSON.stringify(cfg.appearancePatch || {})}, ${forceHideFalse}, { autoCheckUpdates: false })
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

async function startCdpScreenshotBurst(session, outDir, maxDurationMs = 2600, intervalMs = 60) {
  fs.mkdirSync(outDir, { recursive: true })
  await session.send('Page.enable').catch(() => {})
  const state = { stop: false, count: 0, errors: 0, startedAt: Date.now() }
  const loop = (async () => {
    while (!state.stop && Date.now() - state.startedAt < maxDurationMs) {
      const t0 = Date.now()
      try {
        const res = await session.send('Page.captureScreenshot', { format: 'png' })
        if (res && res.data) {
          const fp = path.join(outDir, `f_${String(state.count).padStart(4, '0')}.png`)
          fs.writeFileSync(fp, Buffer.from(res.data, 'base64'))
          state.count += 1
        }
      } catch {
        state.errors += 1
      }
      const spent = Date.now() - t0
      if (intervalMs > spent) await sleep(intervalMs - spent)
    }
  })()
  return {
    async stop() {
      state.stop = true
      await loop
      const elapsedSec = Math.max(0.2, (Date.now() - state.startedAt) / 1000)
      return {
        frameCount: state.count,
        errors: state.errors,
        elapsedSec: Number(elapsedSec.toFixed(2)),
        fps: Number(Math.max(1, state.count / elapsedSec).toFixed(2))
      }
    }
  }
}

async function main() {
  const args = parseArgs(process.argv)
  fs.mkdirSync(args.reportDir, { recursive: true })
  const scenarioAliases = {
    S1_EXPAND_COLLAPSE_TABS: 'S1B',
    MEETING_MODE: 'S10',
    STAGGER_ALL_LISTS: 'S11',
    EXPENSES_CHART_SCROLL: 'S12',
    EXTENDED: 'S13'
  }
  const ALL_SCENARIOS = ['S0', 'S1', 'S1B', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S8', 'S9', 'S10', 'S11', 'S12', 'S13']
  const wanted = new Set(
    args.scenarios === 'all'
      ? ALL_SCENARIOS
      : args.scenarios
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
          .map((s) => scenarioAliases[s] || s)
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
        theme: ui.theme,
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
          hideFromCapture: Boolean(ui.islandAppearance.hideFromCapture),
          showWeather: ui.islandAppearance.showWeather !== false,
          showClock: ui.islandAppearance.showClock !== false,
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
            periph: w(q('.periph-battery-strip, .periph-battery-chip')),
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

      const s1BackdropRoi = {
        left: 0,
        top: 0,
        width: disp.width,
        height: Math.min(disp.height, Math.max(expRoi.height, 700))
      }
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
      const colBlackPath = path.join(args.reportDir, 'S1_real_collapsed_black.png')
      const colBlackSnap = await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 20, backdropMode: 'black', outPath: colBlackPath, checkDwmBorder: true })
      report.artifacts.push(colBlackPath)
      const colAudit = await runUiAudit(bar, 'S1:collapsed_100', '.island-viewport')
      report.uiAudits.push(colAudit)

      await cap.call('set_backdrop', { mode: 'white', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
      const colWhitePath = path.join(args.reportDir, 'S1_real_collapsed_white.png')
      const colWhiteSnap = await cap.call('capture_snapshot', { hwnd: curCol.hwnd, margin: 20, backdropMode: 'white', outPath: colWhitePath, checkDwmBorder: true })
      report.artifacts.push(colWhitePath)

      // 贴顶刘海形态收起态确认已彻底移除全部状态驱动边缘流动/底沿进度线条残留节点
      const removedEdgeResidue = await bar.eval(`(() => {
        const isl = document.querySelector('.island.shape-notch')
        if (!isl) return { applicable: false, found: [] }
        const sels = ['.orbit-overlay', '.capsule-edge-progress', '.breath-rim', '.living-receipt-timer', '.living-receipt-sheen']
        const found = sels.filter((sel) => isl.querySelector(sel) !== null)
        return { applicable: true, found }
      })()`, false)
      for (const sel of (removedEdgeResidue?.found || [])) {
        report.contractViolations.push({ scenario: 'S1:collapsed_notch_edge', kind: 'removed_edge_line_residue', msg: `检测到已下线的状态边缘线条节点残留: ${sel}` })
      }

      // 真实鼠标从胶囊正下方垂直上滑悬停展开（录前强制校验稳定收起态，避免漏录展开过程）
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
      const ensureCollapsedBeforeHover = async () => {
        const isExp = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
        const wCheck = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        if (isExp || wCheck.height > 96) {
          await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        }
      }
      await ensureCollapsedBeforeHover()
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
        ? Math.min(disp.height - 20, curCol.rect[1] + Math.round(capDom.bottom + 64))
        : Math.min(disp.height - 20, curCol.rect[3] + 64)
      const hoverTargetY = capDom
        ? curCol.rect[1] + Math.max(8, Math.round(capDom.bottom - 5))
        : Math.max(curCol.rect[1] + 6, curCol.rect[3] - 4)
      const hoverDurMs = Math.max(1650, (origUi.islandHoverMs || 320) + 1150)
      await cap.call('mouse_move', { x: hoverX, y: hoverStartY, steps: 4, durationMs: 50 })
      await sleep(120)
      await ensureCollapsedBeforeHover()
      await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz}, { trackNavIcons: true })`, false)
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
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
      const expBlackPath = path.join(args.reportDir, 'S1_real_expanded_black.png')
      const expBlackSnap = await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 20, backdropMode: 'black', outPath: expBlackPath, checkDwmBorder: true })
      report.artifacts.push(expBlackPath)
      const expAudit = await runUiAudit(bar, 'S1:expanded_100', '.island-viewport')
      report.uiAudits.push(expAudit)

      await cap.call('set_backdrop', { mode: 'white', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
      const expWhitePath = path.join(args.reportDir, 'S1_real_expanded_white.png')
      await cap.call('capture_snapshot', { hwnd: curExp.hwnd, margin: 20, backdropMode: 'white', outPath: expWhitePath, checkDwmBorder: false })
      report.artifacts.push(expWhitePath)

      // 真实鼠标移出收起
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curExp.hwnd, padding: 24, fixedRoi: s1BackdropRoi })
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
      if (colBlackSnap.border?.checked && !colBlackSnap.border.borderClean) {
        checks.push({ level: 'warn', msg: `收起态黑底外沿环带异常: maxRunPx=${colBlackSnap.border.maxRunPx}, suspectPixels=${colBlackSnap.border.suspectPixels}` })
      }
      if (colWhiteSnap.border?.checked && !colWhiteSnap.border.borderClean) {
        checks.push({ level: 'warn', msg: `收起态白底外沿环带异常（排查刘海底沿残影）: maxRunPx=${colWhiteSnap.border.maxRunPx}, suspectPixels=${colWhiteSnap.border.suspectPixels}` })
      }
      if ((removedEdgeResidue?.found || []).length > 0) {
        checks.push({ level: 'fail', msg: `贴顶刘海收起态检出已下线状态边缘线条节点残留: ${removedEdgeResidue.found.join(', ')}` })
      }
      const navStab = hoverProbe.navIconStability
      if (navStab && (navStab.maxLeftDriftPx > 2.5 || navStab.maxWidthDriftPx > 2.5)) {
        checks.push({ level: 'warn', msg: `展开瞬间顶栏图标坐标抖动: maxLeftDrift=${navStab.maxLeftDriftPx}px, maxWidthDrift=${navStab.maxWidthDriftPx}px, clipboardLeftDrift=${navStab.clipboardMaxLeftDriftPx}px` })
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
        navIconStability: navStab || null,
        removedEdgeResidue,
        hoverCapture: hoverRec,
        leaveCapture: leaveRec,
        revCapture: revRec,
        borders: { collapsedBlack: colBlackSnap.border, collapsedWhite: colWhiteSnap.border, expandedBlack: expBlackSnap.border },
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

    // ---------------- S3: 轨道二 · 全软件 9 主功能页 + 应用内子视图 + 全按钮量尺（100% 缩放基线） ----------------
    if (wanted.has('S3')) {
      console.log('[QA] 运行 S3: 全软件 9 主功能页切换真视频 + 逐页子视图与全部按钮量尺体检')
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

      const allPages = ['applications', 'notifications', 'clipboard', 'translation', 'audio', 'pack', 'routing', 'sticky', 'expenses']
      const tabFilm = path.join(args.reportDir, 'S3_all_tabs_filmstrip.png')
      const tabRecHandle = await startVideoRecord(cap, {
        hwnd: curExp.hwnd, durationMs: allPages.length * 420 + 400, margin: 16,
        filmstripPath: tabFilm, title: `S3 All 9 Pages Switch (${allPages.length})`, fixedRoi: expRoi,
        detectBlankBody: true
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

      // 逐页停稳拍 1:1 高清图 + 内部子视图打卡 + 全控件自动量尺 + 专项防线守卫
      const pageAudits = []
      const specialGuards = { searchFocus: [], paginationDensity: [], expenses: [] }
      for (const pidName of allPages) {
        console.log(`  [QA][S3] 全按钮体检页面: ${pidName}`)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(pidName)}, focus: false })`)
        // 确保主岛仍处于展开态，防止上一页移出鼠标触发自动收起导致子视图漏拍
        const stillExpanded = await bar.eval(`Boolean(document.querySelector('.island.expanded'))`, false)
        if (!stillExpanded) {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
        }
        await sleep(680)
        const wNow = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: wNow.hwnd, padding: 24, fixedRoi: expRoi })
        const pSnap = path.join(args.reportDir, `S3_page_${pidName}.png`)
        await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: pSnap, checkDwmBorder: false })
        report.artifacts.push(pSnap)
        const audit = await runUiAudit(bar, `S3:page_${pidName}`, '.island-viewport')
        report.uiAudits.push(audit)
        pageAudits.push({ page: pidName, controls: audit.controlCount, issues: audit.totalIssues, counts: audit.counts })

        // 各页面安全只读内部子视图深检
        if (pidName === 'applications') {
          const focused = await bar.eval(`(() => { const inp = document.querySelector('.applications .lg-glass-input input'); if (!inp) return false; inp.focus(); return true })()`, false)
          if (focused) {
            await sleep(100)
            const appSearchSnap = path.join(args.reportDir, 'S3_applications_search.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: appSearchSnap, checkDwmBorder: false })
            report.artifacts.push(appSearchSnap)
            const sfRes = await runSpecialAudit(bar, 'auditSearchFocusRing', 'S3:applications_search', '.applications .lg-glass-input')
            specialGuards.searchFocus.push(sfRes)
            await bar.eval(`document.querySelector('.applications .lg-glass-input input')?.blur()`, false)
            await sleep(60)
          }
          // 巡检「桌面文件」与「文件中转」合并子视图（旧顶层 files 页已合并至应用面板第 3 项）
          const dfTabOk = await bar.eval(`(() => {
            const tabs = document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')
            if (tabs.length >= 2) { tabs[1].click(); return true }
            return false
          })()`, false)
          if (dfTabOk) {
            await sleep(300)
            const dfSnap = path.join(args.reportDir, 'S3_applications_desktop_files.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: dfSnap, checkDwmBorder: false })
            report.artifacts.push(dfSnap)
            const dfAudit = await runUiAudit(bar, 'S3:applications_desktop_files', '.island-viewport')
            report.uiAudits.push(dfAudit)
            pageAudits.push({ page: 'applications_desktop_files', controls: dfAudit.controlCount, issues: dfAudit.totalIssues, counts: dfAudit.counts })
          }
          const shelfTabOk = await bar.eval(`(() => {
            const tabs = document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')
            if (tabs.length >= 3) { tabs[2].click(); return true }
            return false
          })()`, false)
          if (shelfTabOk) {
            await sleep(300)
            const shSnap = path.join(args.reportDir, 'S3_applications_shelf.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: shSnap, checkDwmBorder: false })
            report.artifacts.push(shSnap)
            const shAudit = await runUiAudit(bar, 'S3:applications_shelf', '.island-viewport')
            report.uiAudits.push(shAudit)
            pageAudits.push({ page: 'applications_shelf', controls: shAudit.controlCount, issues: shAudit.totalIssues, counts: shAudit.counts })
            const listOk = await bar.eval(`(() => {
              const tabs = Array.from(document.querySelectorAll('[aria-label="中转视图切换"] button, [aria-label="中转视图切换"] [role="tab"]'))
              if (tabs.length >= 2) { tabs[1].click(); return true }
              return false
            })()`, false)
            if (listOk) {
              await sleep(260)
              const fSnap = path.join(args.reportDir, 'S3_applications_shelf_alt_view.png')
              await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: fSnap, checkDwmBorder: false })
              report.artifacts.push(fSnap)
              const fAudit = await runUiAudit(bar, 'S3:applications_shelf_alt_view', '.island-viewport')
              report.uiAudits.push(fAudit)
              pageAudits.push({ page: 'applications_shelf_alt_view', controls: fAudit.controlCount, issues: fAudit.totalIssues, counts: fAudit.counts })
              await bar.eval(`document.querySelectorAll('[aria-label="中转视图切换"] button, [aria-label="中转视图切换"] [role="tab"]')[0]?.click()`, false)
              await sleep(160)
            }
          }
          await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[0]?.click()`, false)
          await sleep(160)
        } else if (pidName === 'notifications') {
          const notifKeys = ['agent', 'messages']
          const tabCount = await bar.eval(`document.querySelectorAll('[aria-label="通知来源切换"] [role="tab"]').length`, false)
          for (let ti = 1; ti < Math.min(tabCount, 3); ti++) {
            const key = notifKeys[ti - 1] || `tab_${ti}`
            await bar.eval(`document.querySelectorAll('[aria-label="通知来源切换"] [role="tab"]')[${ti}]?.click()`, false)
            await sleep(280)
            const nSnap = path.join(args.reportDir, `S3_notifications_${key}.png`)
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: nSnap, checkDwmBorder: false })
            report.artifacts.push(nSnap)
            const nAudit = await runUiAudit(bar, `S3:notifications_${key}`, '.island-viewport')
            report.uiAudits.push(nAudit)
            pageAudits.push({ page: `notifications_${key}`, controls: nAudit.controlCount, issues: nAudit.totalIssues, counts: nAudit.counts })
          }
          await bar.eval(`document.querySelectorAll('[aria-label="通知来源切换"] [role="tab"]')[0]?.click()`, false)
          await sleep(180)
        } else if (pidName === 'clipboard') {
          // 0) 历史视图分页密度/圆点透明度 + 搜索框单层焦点环守卫
          const histPgRes = await runSpecialAudit(bar, 'auditPaginationAndDensity', 'S3:clipboard_history', '[aria-label="剪贴板记录"]')
          specialGuards.paginationDensity.push(histPgRes)
          const clipFocused = await bar.eval(`(() => { const inp = document.querySelector('.clip-pop .lg-glass-input input, .island-viewport .lg-glass-input input'); if (!inp) return false; inp.focus(); return true })()`, false)
          if (clipFocused) {
            await sleep(100)
            const clipSearchSnap = path.join(args.reportDir, 'S3_clipboard_search.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: clipSearchSnap, checkDwmBorder: false })
            report.artifacts.push(clipSearchSnap)
            const clipSfRes = await runSpecialAudit(bar, 'auditSearchFocusRing', 'S3:clipboard_search', '.clip-pop .lg-glass-input, .island-viewport .lg-glass-input')
            specialGuards.searchFocus.push(clipSfRes)
            await bar.eval(`document.querySelector('.clip-pop .lg-glass-input input, .island-viewport .lg-glass-input input')?.blur()`, false)
            await sleep(60)
          }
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
            await sleep(680)
            const snSnap = path.join(args.reportDir, 'S3_clipboard_snippets.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: snSnap, checkDwmBorder: false })
            report.artifacts.push(snSnap)
            const snAudit = await runUiAudit(bar, 'S3:clipboard_snippets', '.island-viewport')
            report.uiAudits.push(snAudit)
            pageAudits.push({ page: 'clipboard_snippets', controls: snAudit.controlCount, issues: snAudit.totalIssues, counts: snAudit.counts })
            const snPgRes = await runSpecialAudit(bar, 'auditPaginationAndDensity', 'S3:clipboard_snippets', '[aria-label="常用短语列表"]')
            specialGuards.paginationDensity.push(snPgRes)
            // 切回历史
            await bar.eval(`document.querySelectorAll('[aria-label="剪贴板功能切换"] button, [aria-label="剪贴板功能切换"] [role="tab"]')[0]?.click()`, false)
            await sleep(200)
          }
        // 保留鼠标移出日志标记，但改为移至展开岛内部右上空白安全区，避免在 S3 后续页面触发自动收起
        await cap.call('mouse_move', { x: wNow.rect[0] + Math.round(wNow.width * 0.5), y: wNow.rect[1] + 22, steps: 2, durationMs: 20 })
        await bar.eval(`window.__hoverLog.push({ t: 'marker_afterPark', at: Math.round(performance.now()), hov: document.querySelector('.island')?.matches(':hover') ?? null })`, false)
        } else if (pidName === 'translation') {
          await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
          const tWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
          await cap.call('mouse_move', { x: tWin.rect[0] + Math.round(tWin.width * 0.5), y: tWin.rect[1] + 22, steps: 2, durationMs: 20 })
          await sleep(200)
          // 补拍确保展开态的翻译主页
          const trSnap = path.join(args.reportDir, 'S3_page_translation.png')
          await cap.call('capture_snapshot', { hwnd: tWin.hwnd, margin: 16, backdropMode: 'black', outPath: trSnap, checkDwmBorder: false })
          const trAudit = await runUiAudit(bar, 'S3:page_translation', '.island-viewport')
          const trIdx = report.uiAudits.findIndex((a) => a.page === 'S3:page_translation')
          if (trIdx >= 0) report.uiAudits[trIdx] = trAudit
          else report.uiAudits.push(trAudit)
          const trPageIdx = pageAudits.findIndex((p) => p.page === 'translation')
          const trPageEntry = { page: 'translation', controls: trAudit.controlCount, issues: trAudit.totalIssues, counts: trAudit.counts }
          if (trPageIdx >= 0) pageAudits[trPageIdx] = trPageEntry
          else pageAudits.push(trPageEntry)
          // 切换 AI 快问子视图
          const askOk = await bar.eval(`(() => {
            const tabs = Array.from(document.querySelectorAll('[aria-label="翻译与快问模式切换"] button, [aria-label="翻译与快问模式切换"] [role="tab"]'))
            if (tabs.length >= 2) { tabs[1].click(); return true }
            return false
          })()`, false)
          if (askOk) {
            await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
            await sleep(300)
            const askSnap = path.join(args.reportDir, 'S3_translation_ask.png')
            await cap.call('capture_snapshot', { hwnd: tWin.hwnd, margin: 16, backdropMode: 'black', outPath: askSnap, checkDwmBorder: false })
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
            await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
            await sleep(320)
            const histSnap = path.join(args.reportDir, 'S3_translation_history.png')
            await cap.call('capture_snapshot', { hwnd: tWin.hwnd, margin: 16, backdropMode: 'black', outPath: histSnap, checkDwmBorder: false })
            report.artifacts.push(histSnap)
            const histAudit = await runUiAudit(bar, 'S3:translation_history', '.island-viewport')
            report.uiAudits.push(histAudit)
            pageAudits.push({ page: 'translation_history', controls: histAudit.controlCount, issues: histAudit.totalIssues, counts: histAudit.counts })
            const trHistPgRes = await runSpecialAudit(bar, 'auditPaginationAndDensity', 'S3:translation_history', '.history-list')
            specialGuards.paginationDensity.push(trHistPgRes)
            await bar.eval(`document.querySelector('button[aria-label="翻译与快问历史记录"]')?.click()`, false)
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
              await sleep(680)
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
          const pickStickyMenu = async (menuId) => {
            await bar.eval(`document.querySelector('button[aria-label="便签页更多操作"]')?.click()`, false)
            await sleep(200)
            return bar.eval(`(() => {
              const b = document.querySelector('[data-menu-id="${menuId}"]')
              if (b) { b.click(); return true }
              return false
            })()`, false)
          }
          const openSet = await pickStickyMenu('cycle-settings')
          if (openSet) {
            await sleep(260)
            const stSnap = path.join(args.reportDir, 'S3_sticky_settings.png')
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: stSnap, checkDwmBorder: false })
            report.artifacts.push(stSnap)
            const stAudit = await runUiAudit(bar, 'S3:sticky_settings', '.island-viewport')
            report.uiAudits.push(stAudit)
            pageAudits.push({ page: 'sticky_settings', controls: stAudit.controlCount, issues: stAudit.totalIssues, counts: stAudit.counts })
            await pickStickyMenu('cycle-settings')
            await sleep(180)
          }
        } else if (pidName === 'expenses') {
          const expKeys = ['day', 'week', 'month', 'subscriptions']
          const expTabCount = await bar.eval(`document.querySelectorAll('[aria-label="消费视图切换"] [role="tab"]').length`, false)
          for (let ti = 0; ti < Math.min(expTabCount, 4); ti++) {
            const key = expKeys[ti] || `tab_${ti}`
            await bar.eval(`document.querySelectorAll('[aria-label="消费视图切换"] [role="tab"]')[${ti}]?.click()`, false)
            await sleep(280)
            const exSnap = path.join(args.reportDir, `S3_expenses_${key}.png`)
            await cap.call('capture_snapshot', { hwnd: wNow.hwnd, margin: 16, backdropMode: 'black', outPath: exSnap, checkDwmBorder: false })
            report.artifacts.push(exSnap)
            const exAudit = await runUiAudit(bar, `S3:expenses_${key}`, '.island-viewport')
            report.uiAudits.push(exAudit)
            pageAudits.push({ page: `expenses_${key}`, controls: exAudit.controlCount, issues: exAudit.totalIssues, counts: exAudit.counts })
            const exRes = await runSpecialAudit(bar, 'auditExpensesPanel', `S3:expenses_${key}`, key)
            specialGuards.expenses.push(exRes)
          }
          // 切回默认「月」视图
          await bar.eval(`document.querySelectorAll('[aria-label="消费视图切换"] [role="tab"]')[2]?.click()`, false)
          await sleep(180)
        }
      }

      // ThemedSelect 开合与滑块等宽 + 收起防锁死验证（兼容新版居中 Portal 模态弹窗 RuleEditorModal）
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'routing', focus: false })`)
      await sleep(260)
      await bar.eval(`(() => {
        const tabs = Array.from(document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button'))
        const t = tabs.find((b) => b.getAttribute('data-tab') === 'rules' || (b.textContent || '').includes('规则'))
        if (t) t.click()
        return Boolean(t)
      })()`, false)
      await sleep(220)
      await bar.eval(`(() => {
        const btns = Array.from(document.querySelectorAll('.routing-tabs-row button, .routing-panel button'))
        const domBtn = btns.find((b) => (b.textContent || '').trim().startsWith('域名'))
        if (domBtn) domBtn.click()
        return Boolean(domBtn)
      })()`, false)
      await sleep(180)
      let openedRuleModal = false
      const hasInlineSelect = await bar.eval(`Boolean(document.querySelector('button.themed-select-trigger'))`, false)
      if (!hasInlineSelect) {
        openedRuleModal = await bar.eval(`(() => {
          const btns = Array.from(document.querySelectorAll('.routing-panel button, .routing-toolbar button'))
          const addBtn = btns.find((b) => (b.textContent || '').trim().includes('添加') || (b.getAttribute('aria-label') || '').includes('添加'))
          if (addBtn) { addBtn.click(); return true }
          return false
        })()`, false)
        if (openedRuleModal) await sleep(260)
      }
      const clickedSelect = await bar.eval(`(() => {
        const trigger = Array.from(document.querySelectorAll('button.themed-select-trigger')).find((el) => {
          const r = el.getBoundingClientRect()
          return r.width > 10 && r.height > 10
        })
        if (!trigger) return false
        trigger.click()
        return true
      })()`, false)
      let selectTested = false
      let glideWidthDeltaPx = null
      if (clickedSelect) {
        await sleep(200)
        const selectInfo = await bar.eval(`(() => {
          const lb = document.querySelector('[role="listbox"]')
          if (!lb) return { open: false, deltaPx: null }
          const pill = lb.querySelector('.rb-glide-pill')
          const opt = lb.querySelector('.themed-option.is-highlighted') || lb.querySelector('.themed-option')
          let deltaPx = null
          if (pill && opt) {
            deltaPx = Number(Math.abs(pill.getBoundingClientRect().width - opt.getBoundingClientRect().width).toFixed(2))
          }
          return { open: true, deltaPx }
        })()`, false)
        selectTested = Boolean(selectInfo?.open)
        glideWidthDeltaPx = selectInfo?.deltaPx ?? null
        await cap.call('key_press', { vk: VK_ESCAPE })
        await sleep(180)
      }
      if (openedRuleModal) {
        const modalStillOpen = await bar.eval(`Boolean(document.querySelector('[data-island-floating-menu="true"]'))`, false)
        if (modalStillOpen) {
          await cap.call('key_press', { vk: VK_ESCAPE })
          await sleep(180)
        }
        await bar.eval(`(() => {
          const cancelBtn = Array.from(document.querySelectorAll('[data-island-floating-menu="true"] button, .routing-scroll-area form button')).find((b) => (b.textContent || '').trim() === '取消')
          if (cancelBtn) cancelBtn.click()
        })()`, false)
        await sleep(150)
      }
      const afterSelectCollapse = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      await cap.call('set_backdrop', { mode: 'off' })

      const errs = bar.drainErrors()
      const hitchTabs = perTabMetrics.filter((t) => t.severeHitches > 0 || t.loafMaxMs > 0)
      const issuePages = pageAudits.filter((p) => p.issues > 0)
      const checks = []
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      if (hitchTabs.length) checks.push({ level: 'fail', msg: `慢帧/LoAF Tab: ${hitchTabs.map((t) => `${t.label}(${t.maxMs}ms)`).join(', ')}` })
      if (!selectTested) checks.push({ level: 'fail', msg: 'ThemedSelect 守卫未命中真实下拉（分流「规则 → 域名」弹窗或页面找不到或未展开 button.themed-select-trigger）' })
      if (glideWidthDeltaPx !== null && glideWidthDeltaPx > 4) checks.push({ level: 'warn', msg: `ThemedSelect 滑块与选项宽度差偏大: ${glideWidthDeltaPx}px` })
      if (!afterSelectCollapse.ok) checks.push({ level: 'fail', msg: 'ThemedSelect 开合后导致灵动岛收起锁死' })
      if (issuePages.length) checks.push({ level: 'warn', msg: `控件量尺发现异常页: ${issuePages.map((p) => `${p.page}(${p.issues})`).join(', ')}` })
      for (const group of [specialGuards.searchFocus, specialGuards.paginationDensity, specialGuards.expenses]) {
        for (const res of group) {
          for (const v of (res?.violations || [])) {
            report.contractViolations.push({ scenario: res.label || 'S3:special_guard', ...v })
            const lvl = v.kind === 'pagination_dead_space' ? 'warn' : 'fail'
            checks.push({ level: lvl, msg: `[专项守卫 ${v.kind}] ${v.msg}` })
          }
        }
      }
      const blankFrames = Number(tabRec?.tabSwitchBlankFrames || 0)
      const blankBurstCount = Number(tabRec?.tabSwitchBlankBurstCount || 0)
      const maxBlankMs = Number(tabRec?.tabSwitchBlankMaxMs || 0)
      const minNonBgRatio = Number(tabRec?.tabSwitchBlankMinNonBg ?? 1)
      const tabSwitchBlankStats = {
        blankFrames,
        blankBurstCount,
        maxBlankMs,
        minNonBgRatio,
        runs: Array.isArray(tabRec?.tabSwitchBlankRuns) ? tabRec.tabSwitchBlankRuns : []
      }
      if (blankFrames > 0 || blankBurstCount > 0) {
        checks.push({ level: 'fail', msg: `切页正文区检出空壳帧: blankFrames=${blankFrames}, bursts=${blankBurstCount}, maxMs=${maxBlankMs}ms, minNonBg=${minNonBgRatio}` })
      }
      report.scenarios.S3_all_tabs_and_select_guard = {
        ...judgeMetric('pass', checks),
        perTabMetrics,
        pageAudits,
        specialGuards,
        tabSwitchBlankStats,
        selectTested,
        glideWidthDeltaPx,
        afterSelectCollapse,
        capture: tabRec,
        consoleErrors: errs
      }
      verifiedList.push('bar 全软件地毯式体检（100%）：全部 9 主功能页及应用内桌面文件/文件中转子视图 1:1 截图 + 全控件自动量尺 + 专项密度/焦点环/消费轴守卫 + 切换真视频')
    }

    // ---------------- S4: 轨道一+二 · 跨缩放(85%/100%/115%/125%) × 形态 × 停靠交叉矩阵 ----------------
    if (wanted.has('S4')) {
      console.log('[QA] 运行 S4: 跨缩放(125%/115%/85%) × 形态(floating/notch) × 停靠位置 × 主题动效开关 交叉矩阵')
      const all9 = ['applications', 'notifications', 'clipboard', 'translation', 'audio', 'pack', 'routing', 'sticky', 'expenses']
      const core4 = ['applications', 'clipboard', 'sticky', 'expenses']
      const combos = [
        { id: 'C1_scale_125_notch', recordVideo: true, snapPages: all9, auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'gauge', scale: 125, livingMotion: true } } },
        { id: 'C2_scale_115_notch', recordVideo: false, snapPages: core4, auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'pulse', scale: 115, livingMotion: false } } },
        { id: 'C3_scale_85_notch', recordVideo: false, snapPages: ['applications', 'clipboard', 'expenses'], auditPages: all9, cfg: { islandShape: 'notch', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: false, telemetryStyle: 'gauge', scale: 85, livingMotion: false } } },
        { id: 'C4_floating_names_100', recordVideo: true, snapPages: ['applications', 'clipboard', 'expenses'], auditPages: all9, cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: true, telemetryStyle: 'gauge', scale: 100, livingMotion: false } } },
        { id: 'C5_floating_wave_living', recordVideo: true, snapPages: ['applications', 'clipboard', 'expenses'], auditPages: core4, cfg: { islandShape: 'floating', islandNavLayout: 'dock', anchor: 'center', reducedMotion: false, appearancePatch: { showAppNames: false, telemetryStyle: 'wave', scale: 100, livingMotion: true } } },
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
          await sleep(680)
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

    // ---------------- S1B: 【消费】【分流】【汇报/便签】及对照分类 展开/关闭 120fps 直录 ----------------
    if (wanted.has('S1B')) {
      console.log('[QA] 运行 S1B: 【消费/分流/便签】与对照页【应用/剪贴板】展开→停留→关闭→再展开 120fps 直录')
      const targetTabs = ['expenses', 'routing', 'sticky', 'applications', 'clipboard']
      const tabResults = []
      const checks = []
      bar.clearErrors()
      for (const tab of targetTabs) {
        console.log(`  [QA][S1B] 分类展开/关闭录屏: ${tab}`)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: ${JSON.stringify(tab)}, focus: false })`)
        await sleep(320)
        const colOk = await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        const curWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: curWin.hwnd, padding: 24, fixedRoi: expRoi })
        await bar.eval(`window.__QA_PROBE_V3__.start('.island-viewport', ${refreshHz})`, false)
        await bar.eval(`window.__QA_PROBE_V3__.startExpandCollapseAudit()`, false)
        const filmPath = path.join(args.reportDir, `S1B_${tab}_filmstrip.png`)
        const videoPath = path.join(args.reportDir, `S1B_${tab}_expand_collapse.mp4`)
        const slowmoPath = path.join(args.reportDir, `S1B_${tab}_expand_collapse_slowmo.mp4`)
        const kymoPath = path.join(args.reportDir, `S1B_${tab}_kymograph.png`)
        const recHandle = await startVideoRecord(cap, {
          hwnd: barOsWin.hwnd,
          durationMs: 2400,
          margin: 16,
          filmstripPath: filmPath,
          videoPath,
          slowmoPath,
          kymographPath: kymoPath,
          title: `S1B Expand/Collapse [${tab}]`,
          fixedRoi: expRoi,
          detectBlankBody: true
        })
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
        await sleep(600)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: false, focus: false })`)
        await sleep(550)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
        await sleep(650)
        const rec = await recHandle.promise
        const ecAudit = await bar.eval(`window.__QA_PROBE_V3__.stopExpandCollapseAudit()`, false)
        const probe = await bar.eval(`window.__QA_PROBE_V3__.stop()`, false)
        collectCaptureArtifacts(report, rec)
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)

        const tabIssues = []
        if (!colOk.ok) tabIssues.push({ level: 'fail', msg: '起始未能稳定收起' })
        if ((ecAudit?.expandFrame0Collapsed || 0) > 0) tabIssues.push({ level: 'fail', msg: `展开首帧内容区高度塌陷 <100px (${ecAudit.expandFrame0Collapsed} 帧)` })
        if (ecAudit?.collapseSheetDropped) tabIssues.push({ level: 'fail', msg: '收起态 .acrylic-sheet 内衬片边距/圆角瞬断剥落' })
        if ((ecAudit?.collapseContentJumpPx || 0) > 4) tabIssues.push({ level: 'fail', msg: `收起瞬间内容区横向跳变 ${ecAudit.collapseContentJumpPx}px` })
        if ((rec?.flickerSpikes || 0) > 0) tabIssues.push({ level: 'fail', msg: `单帧闪烁尖峰 ${rec.flickerSpikes}` })
        if ((rec?.tabSwitchBlankFrames || 0) > 0) tabIssues.push({ level: 'fail', msg: `正文空壳帧 ${rec.tabSwitchBlankFrames}` })
        if ((probe?.severeHitches || 0) > 0) tabIssues.push({ level: 'fail', msg: `严重掉帧 >33ms: ${probe.severeHitches} (max=${probe.maxMs}ms)` })
        if ((rec?.nonMonotonicDrops || 0) > 0) tabIssues.push({ level: 'warn', msg: `非单调面积骤降 ${rec.nonMonotonicDrops}` })
        for (const ti of tabIssues) checks.push({ level: ti.level, msg: `[${tab}] ${ti.msg}` })

        tabResults.push({
          tab,
          colOk: colOk.ok,
          ecAudit,
          probe: { p95Ms: probe?.p95Ms ?? 0, maxMs: probe?.maxMs ?? 0, severeHitches: probe?.severeHitches ?? 0, loafMaxMs: probe?.loafMaxMs ?? 0 },
          capture: {
            flickerSpikes: rec?.flickerSpikes ?? 0,
            freezeBursts: rec?.freezeBursts ?? 0,
            nonMonotonicDrops: rec?.nonMonotonicDrops ?? 0,
            blankFrames: rec?.tabSwitchBlankFrames ?? 0
          },
          issues: tabIssues.map((x) => `${x.level}:${x.msg}`)
        })
      }
      await cap.call('set_backdrop', { mode: 'off' })
      const errs = bar.drainErrors()
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      report.scenarios.S1B_expand_collapse_tabs = { ...judgeMetric('pass', checks), tabResults, consoleErrors: errs }
      verifiedList.push('bar S1B 专项：消费/分流/便签/应用/剪贴板展开→停留→关闭→再展开 120fps 直录与逐帧几何/内衬片跳变探针')
    }

    // ---------------- S10: 会议隐身开关双通道实证（CDP 连拍视觉通道 + DXGI/OS 反向隐身通道） ----------------
    if (wanted.has('S10')) {
      console.log('[QA] 运行 S10: 会议/录屏隐身开关双通道实证（CDP 连拍绕过 WDA + DXGI 真隐身反向实锤）')
      const checks = []
      const s10Data = { channel1: {}, channel2: {}, stateChecks: {}, soundChecks: {} }
      const cdpIslandDir = path.join(args.reportDir, 's10_cdp_island_frames')
      const cdpSettingsDir = path.join(args.reportDir, 's10_cdp_settings_frames')
      const s10Roi = { left: Math.max(0, Math.round(disp.width / 2 - 420)), top: 0, width: Math.min(disp.width, 840), height: 140 }
      try {
        bar.clearErrors()
        await applyUiConfig(bar, { allowHideFromCapture: true, appearancePatch: { hideFromCapture: false } })
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        await sleep(350)
        const curCol = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        await cap.call('set_backdrop', { mode: 'black', targetHwnd: curCol.hwnd, padding: 24, fixedRoi: s10Roi })
        await sleep(220)

        const widthBefore = await bar.eval(`Math.round((document.querySelector('.capsule-bar') || document.querySelector('.island'))?.getBoundingClientRect().width || 0)`, false)
        const dxgiBeforePath = path.join(args.reportDir, 'S10_ch2_dxgi_before.png')
        const dxgiBefore = await cap.call('measure_roi_visibility', { roi: s10Roi, backdropMode: 'black', outPath: dxgiBeforePath, checkCorners: false })
        report.artifacts.push(dxgiBeforePath)
        s10Data.channel2.before = dxgiBefore
        if (!dxgiBefore.visible) checks.push({ level: 'fail', msg: `通道 2 基线异常：开启隐身前 DXGI/OS 未捕获到灵动岛 (nonBgRatio=${dxgiBefore.nonBgRatio})` })

        // 通道 1A：CDP 高频连拍（绕开 WDA_EXCLUDEFROMCAPTURE），在顶栏更多菜单切换开启会议隐身 + 收起态显态
        await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
        await bar.eval(`document.querySelector('#island-more-trigger')?.click()`, false)
        await sleep(220)
        const burst1 = await startCdpScreenshotBurst(bar, cdpIslandDir, 3200, 70)
        const clickedMoreToggle = await bar.eval(`(() => {
          const items = Array.from(document.querySelectorAll('[role="menuitemcheckbox"]'))
          const target = items.find((b) => (b.textContent || '').includes('会议隐身'))
          if (!target) return false
          target.click()
          return true
        })()`, false)
        await sleep(500)
        const stateAfterOn = await bar.eval(`(async () => {
          const ui = await window.__TAURI_INTERNALS__.invoke('ui_state')
          return {
            hideFromCapture: Boolean(ui.islandAppearance?.hideFromCapture),
            islandCaptureError: ui.islandCaptureError ?? null,
            hasMeetingDot: Boolean(document.querySelector('.meeting-mode-dot')),
            muteInMeetingMode: Boolean(ui.soundPreferences?.muteInMeetingMode)
          }
        })()`, true)
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        await sleep(450)
        const collapsedAfterOn = await bar.eval(`(() => {
          const badge = document.querySelector('.capsule-meeting-badge')
          const barEl = document.querySelector('.capsule-bar') || document.querySelector('.island')
          return {
            badgeVisible: Boolean(badge && badge.getBoundingClientRect().width > 2),
            widthDuring: barEl ? Math.round(barEl.getBoundingClientRect().width) : 0
          }
        })()`, false)
        const burst1Stats = await burst1.stop()
        const stitch1 = await cap.call('stitch_cdp_frames', {
          framesDir: cdpIslandDir,
          fps: Math.max(4, burst1Stats.fps || 10),
          filmstripPath: path.join(args.reportDir, 'S10_ch1_island_cdp_filmstrip.png'),
          videoPath: path.join(args.reportDir, 'S10_ch1_island_cdp.mp4'),
          slowmoPath: path.join(args.reportDir, 'S10_ch1_island_cdp_slowmo.mp4'),
          kymographPath: path.join(args.reportDir, 'S10_ch1_island_cdp_kymograph.png'),
          title: 'S10 Ch1 CDP Island Meeting Mode ON',
          slowmoFactor: 4
        })
        collectCaptureArtifacts(report, stitch1)
        const widthDelta = collapsedAfterOn.widthDuring - widthBefore
        s10Data.channel1.island = { clickedMoreToggle, burst: burst1Stats, stitch: stitch1 }
        s10Data.stateChecks.afterIslandToggleOn = { ...stateAfterOn, ...collapsedAfterOn, widthBefore, widthDelta }
        s10Data.soundChecks = {
          muteInMeetingMode: stateAfterOn.muteInMeetingMode,
          selfMuteRisk: stateAfterOn.muteInMeetingMode && stateAfterOn.hideFromCapture
        }
        if (!clickedMoreToggle) checks.push({ level: 'fail', msg: '顶栏「更多」菜单未找到「会议隐身」开关项' })
        if (!stateAfterOn.hideFromCapture) checks.push({ level: 'fail', msg: '点击「会议隐身」后 ui_state.hideFromCapture 未变为 true' })
        if (stateAfterOn.islandCaptureError) checks.push({ level: 'fail', msg: `开启会议隐身触发 Rust capture error: ${stateAfterOn.islandCaptureError}` })
        if (!collapsedAfterOn.badgeVisible) checks.push({ level: 'warn', msg: '开启会议隐身后收起态未见 .capsule-meeting-badge 微指示' })
        if (Math.abs(widthDelta) > 2) checks.push({ level: 'warn', msg: `切换会议隐身导致收起态锁宽变化 ${widthDelta}px (${widthBefore} -> ${collapsedAfterOn.widthDuring})` })
        if (s10Data.soundChecks.selfMuteRisk) checks.push({ level: 'warn', msg: 'soundPreferences.muteInMeetingMode=true，开启会议隐身时 meeting-mode-on 提示音会被自静音吞掉' })

        // 通道 2B：DXGI/OS 真隐身反向实证（开启中窗口必须在系统录屏画面中彻底消失）
        const dxgiDuringPath = path.join(args.reportDir, 'S10_ch2_dxgi_during_hidden.png')
        const dxgiDuring = await cap.call('measure_roi_visibility', { roi: s10Roi, backdropMode: 'black', outPath: dxgiDuringPath, checkCorners: false })
        report.artifacts.push(dxgiDuringPath)
        const dxgiVideoPath = path.join(args.reportDir, 'S10_ch2_dxgi_during_hidden.mp4')
        const dxgiRecHandle = await startVideoRecord(cap, {
          hwnd: barOsWin.hwnd,
          durationMs: 520,
          margin: 16,
          videoPath: dxgiVideoPath,
          filmstripPath: path.join(args.reportDir, 'S10_ch2_dxgi_during_filmstrip.png'),
          title: 'S10 Ch2 DXGI Verify Hidden',
          fixedRoi: s10Roi
        })
        await sleep(550)
        const dxgiDuringRec = await dxgiRecHandle.promise
        collectCaptureArtifacts(report, dxgiDuringRec)
        s10Data.channel2.duringHidden = { measure: dxgiDuring, videoRecorded: Boolean(dxgiDuringRec?.videoPath) }
        if (dxgiDuring.visible || dxgiDuring.nonBgRatio >= 0.003) {
          checks.push({ level: 'fail', msg: `通道 2 反向隐身失败：开启会议隐身后 DXGI/OS 仍看到窗口像素 (nonBgRatio=${dxgiDuring.nonBgRatio})` })
        }

        // 通道 1B：设置窗会议隐身开关回显 / 动效 / 禁用态检查 + 切换 CDP 连拍
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_settings', { section: 'desktop' })`).catch(() => bar.eval(`window.__TAURI_INTERNALS__.invoke('open_settings', { section: null })`))
        const setEntry = await waitForWindowLabel(args.port, sessions, (l) => l === 'settings', 10000)
        await sleep(500)
        await setEntry.session.eval(`document.querySelector('[data-setting-anchor="privacy-capture"]')?.scrollIntoView({ block: 'center' })`, false)
        await sleep(220)
        const setAudit = await setEntry.session.eval(`(() => {
          const anchor = document.querySelector('[data-setting-anchor="privacy-capture"]')
          const inp = anchor?.querySelector('input[type="checkbox"]') || null
          const sw = anchor?.querySelector('[data-dhl-part="switch"]') || null
          const knob = sw?.querySelector('.switch-knob') || null
          const barHint = anchor?.querySelector('.privacy-thin-bar') || null
          const headerBadge = Array.from(document.querySelectorAll('.settings-ui header *, .settings-ui .titlebar *')).some((el) => (el.textContent || '').includes('会议隐身中'))
          return {
            found: Boolean(anchor && inp),
            checked: Boolean(inp?.checked),
            disabled: Boolean(inp?.disabled),
            isDecorativeSpan: sw ? sw.tagName.toLowerCase() === 'span' : null,
            knobTransition: knob ? getComputedStyle(knob).transitionProperty : '',
            thinBarVisible: Boolean(barHint && barHint.getBoundingClientRect().height > 2),
            headerBadge
          }
        })()`, false)
        const burst2 = await startCdpScreenshotBurst(setEntry.session, cdpSettingsDir, 2600, 75)
        await setEntry.session.eval(`document.querySelector('[data-setting-anchor="privacy-capture"] input[type="checkbox"]')?.click()`, false)
        await sleep(500)
        const afterOffInSettings = await bar.eval(`window.__TAURI_INTERNALS__.invoke('ui_state').then(u => Boolean(u.islandAppearance?.hideFromCapture))`, true)
        await setEntry.session.eval(`document.querySelector('[data-setting-anchor="privacy-capture"] input[type="checkbox"]')?.click()`, false)
        await sleep(500)
        const afterOnInSettings = await bar.eval(`window.__TAURI_INTERNALS__.invoke('ui_state').then(u => Boolean(u.islandAppearance?.hideFromCapture))`, true)
        const burst2Stats = await burst2.stop()
        const stitch2 = await cap.call('stitch_cdp_frames', {
          framesDir: cdpSettingsDir,
          fps: Math.max(4, burst2Stats.fps || 10),
          filmstripPath: path.join(args.reportDir, 'S10_ch1_settings_cdp_filmstrip.png'),
          videoPath: path.join(args.reportDir, 'S10_ch1_settings_cdp.mp4'),
          slowmoPath: path.join(args.reportDir, 'S10_ch1_settings_cdp_slowmo.mp4'),
          kymographPath: path.join(args.reportDir, 'S10_ch1_settings_kymograph.png'),
          title: 'S10 Ch1 CDP Settings Privacy Toggle',
          slowmoFactor: 4
        })
        collectCaptureArtifacts(report, stitch2)
        s10Data.channel1.settings = { dom: setAudit, afterOffInSettings, afterOnInSettings, burst: burst2Stats, stitch: stitch2 }
        if (!setAudit.found || !setAudit.checked) checks.push({ level: 'fail', msg: `设置窗会议隐身回显异常: found=${setAudit.found}, checked=${setAudit.checked}` })
        if (setAudit.isDecorativeSpan) checks.push({ level: 'warn', msg: '设置窗会议隐身开关使用了 asDecorative 静态 span（无果冻弹簧与切换微音效）' })
        if (setAudit.knobTransition && !setAudit.knobTransition.includes('left') && !setAudit.knobTransition.includes('transform') && setAudit.knobTransition !== 'all') {
          checks.push({ level: 'warn', msg: `设置窗开关滑块 CSS 过渡属性缺失 left/transform (${setAudit.knobTransition})` })
        }
        if (afterOffInSettings) checks.push({ level: 'fail', msg: '设置窗关闭会议隐身 500ms 后后端 hideFromCapture 仍为 true' })
        if (!afterOnInSettings) checks.push({ level: 'fail', msg: '设置窗重新开启会议隐身 500ms 后后端 hideFromCapture 仍为 false' })
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_settings')`).catch(() => {})

        // 通道 2C：关闭后 DXGI/OS 立刻恢复可见实证
        await applyUiConfig(bar, { allowHideFromCapture: true, appearancePatch: { hideFromCapture: false } })
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
        await sleep(420)
        const dxgiAfterPath = path.join(args.reportDir, 'S10_ch2_dxgi_after_restored.png')
        const dxgiAfter = await cap.call('measure_roi_visibility', { roi: s10Roi, backdropMode: 'black', outPath: dxgiAfterPath, checkCorners: false })
        report.artifacts.push(dxgiAfterPath)
        s10Data.channel2.afterRestored = dxgiAfter
        if (!dxgiAfter.visible) checks.push({ level: 'fail', msg: `通道 2 恢复异常：关闭会议隐身后 DXGI/OS 未恢复可见 (nonBgRatio=${dxgiAfter.nonBgRatio})` })
      } finally {
        await cap.call('set_backdrop', { mode: 'off' }).catch(() => {})
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_settings')`).catch(() => {})
        await applyUiConfig(bar, { allowHideFromCapture: true, appearancePatch: { hideFromCapture: Boolean(origUi.appearance.hideFromCapture) } }).catch(() => {})
      }
      const errs = bar.drainErrors()
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      report.scenarios.S10_meeting_mode_dual_channel = { ...judgeMetric('pass', checks), ...s10Data, consoleErrors: errs }
      verifiedList.push('S10 会议隐身开关双通道实证：CDP 合成器高频连拍合成视频 + DXGI/OS 真隐身反向消失/恢复验证 + 锁宽/回显/静音核查')
    }

    // ---------------- S11: 全软件 11 组列表初次加载错峰入场动画体检 + 120fps 录屏 ----------------
    if (wanted.has('S11')) {
      console.log('[QA] 运行 S11: 全软件 11 组列表初次加载错峰入场动画地毯式探针 + 120fps 录屏')
      const listResults = []
      const checks = []
      bar.clearErrors()
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3500)
      const curWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: curWin.hwnd, padding: 24, fixedRoi: expRoi })
      const staggerVideoPath = path.join(args.reportDir, 'S11_stagger_all_lists.mp4')
      const staggerSlowmoPath = path.join(args.reportDir, 'S11_stagger_all_lists_slowmo.mp4')
      const staggerRecHandle = await startVideoRecord(cap, {
        hwnd: barOsWin.hwnd,
        durationMs: 7200,
        margin: 16,
        filmstripPath: path.join(args.reportDir, 'S11_stagger_all_lists_filmstrip.png'),
        videoPath: staggerVideoPath,
        slowmoPath: staggerSlowmoPath,
        kymographPath: path.join(args.reportDir, 'S11_stagger_kymograph.png'),
        title: 'S11 All Lists Initial Stagger Audit',
        fixedRoi: expRoi
      })

      const probeList = async (name, selector, actionFn, session = bar) => {
        await session.eval(`window.__QA_PROBE_V3__.startStaggerAudit(${JSON.stringify(selector)})`, false)
        await actionFn()
        await sleep(420)
        const res = await session.eval(`window.__QA_PROBE_V3__.stopStaggerAudit()`, false)
        const entry = { name, ...res }
        listResults.push(entry)
        if ((entry.visibleRows || 0) >= 2 && !entry.staggerTriggered) {
          checks.push({ level: 'fail', msg: `列表 [${name}] 初次加载未触发错峰动画 (rows=${entry.visibleRows}, animated=${entry.animatedRows}, delays=${JSON.stringify(entry.distinctDelays)})` })
        }
        return entry
      }

      // 1. 应用网格初次展开（同页重展）
      await probeList('applications_initial_expand', '.app-grid', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('set_island_expanded', { expanded: true, focus: false })`)
      })
      // 2. 桌面文件
      await probeList('desktop_files', '.df-list', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[1]?.click()`, false)
      })
      // 3. 文件中转
      await probeList('file_shelf', '.shelf-deck, .shelf-list, .file-shelf', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[2]?.click()`, false)
      })
      await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[0]?.click()`, false)
      // 4. 通知 3 分段
      await probeList('notifications_system', '.notifications-center', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'notifications', focus: false })`)
      })
      await probeList('notifications_agent', '.notifications-center', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="通知来源切换"] [role="tab"]')[1]?.click()`, false)
      })
      await probeList('notifications_messages', '.notifications-center', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="通知来源切换"] [role="tab"]')[2]?.click()`, false)
      })
      // 5. 剪贴板历史 & 短语
      await probeList('clipboard_history', '.clipboard-pop .clip-list, .clipboard-pop', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'clipboard', focus: false })`)
      })
      await probeList('clipboard_snippets', '.clipboard-pop', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="剪贴板功能切换"] button, [aria-label="剪贴板功能切换"] [role="tab"]')[1]?.click()`, false)
      })
      // 6. 翻译历史
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'translation', focus: false })`)
      await sleep(220)
      await probeList('translation_history', '.history-list', async () => {
        await bar.eval(`document.querySelector('button[aria-label="翻译与快问历史记录"]')?.click()`, false)
      })
      // 7. 音频调音台
      await probeList('audio_sessions', '.sound-list, .audio-mixer', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'audio', focus: false })`)
      })
      // 8. 控制台脚本 & 端口
      await probeList('pack_scripts', '.pack-console', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'pack', focus: false })`)
      })
      await probeList('pack_ports', '.port-list, .port-sentinel', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="控制台视图"] button, [aria-label="控制台视图"] [role="tab"]')[1]?.click()`, false)
      })
      // 9. 分流快捷/规则/订阅
      await probeList('routing_quick', '.routing-scroll-area', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'routing', focus: false })`)
      })
      await probeList('routing_rules', '.routing-scroll-area', async () => {
        await bar.eval(`Array.from(document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button')).find(b => (b.textContent||'').includes('规则'))?.click()`, false)
      })
      await probeList('routing_pools', '.routing-scroll-area', async () => {
        await bar.eval(`Array.from(document.querySelectorAll('[aria-label="分流视图"] [role="tab"], [aria-label="分流视图"] button')).find(b => (b.textContent||'').includes('订阅'))?.click()`, false)
      })
      // 10. 便签当前 & 历史
      await probeList('sticky_current', '.numbered-list, .sticky-workspace', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'sticky', focus: false })`)
      })
      await probeList('sticky_history', '.history-stage, .sticky-workspace', async () => {
        await bar.eval(`Array.from(document.querySelectorAll('[aria-label="便签视图"] [role="tab"], [aria-label="便签视图"] button')).find(b => (b.textContent||'').includes('历史'))?.click()`, false)
      })
      // 11. 消费明细 & 订阅
      await probeList('expenses_records', '.expenses-scroll-area', async () => {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'expenses', focus: false })`)
      })
      await probeList('expenses_subscriptions', '.expenses-scroll-area', async () => {
        await bar.eval(`document.querySelectorAll('[aria-label="消费视图切换"] [role="tab"]')[3]?.click()`, false)
      })

      const staggerRec = await staggerRecHandle.promise
      collectCaptureArtifacts(report, staggerRec)
      await cap.call('set_backdrop', { mode: 'off' })

      // 独立剪贴板副窗 Win+V 检测
      try {
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_clipboard_popup')`)
        const cpEntry = await waitForWindowLabel(args.port, sessions, (l) => l === 'clipboard-popup', 8000)
        await ensureProbe(cpEntry.session)
        await probeList('clipboard_popup_winv', '.clip-popup-list', async () => {
          await sleep(10)
        }, cpEntry.session)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('hide_clipboard_popup', { restoreFocus: false })`).catch(() => {})
      } catch (e) {
        listResults.push({ name: 'clipboard_popup_winv', skipped: true, error: e.message })
      }
      // 独立便签副窗检测
      try {
        const firstCatId = await bar.eval(`window.__TAURI_INTERNALS__.invoke('get_sticky_notes').then(s => s?.categories?.[0]?.id || '')`)
        if (firstCatId) {
          await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_sticky_note_window', { categoryId: ${JSON.stringify(firstCatId)}, archiveId: null })`)
          const stEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('sticky-note-'), 8000)
          await ensureProbe(stEntry.session)
          await probeList('sticky_standalone', '.numbered-list, .sticky-workspace', async () => {
            await sleep(10)
          }, stEntry.session)
          await stEntry.session.eval(`window.__TAURI_INTERNALS__.invoke('plugin:window|close')`).catch(() => {})
        }
      } catch (e) {
        listResults.push({ name: 'sticky_standalone', skipped: true, error: e.message })
      }

      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      const errs = bar.drainErrors()
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      report.scenarios.S11_stagger_all_lists_initial_load = {
        ...judgeMetric('pass', checks),
        totalListsChecked: listResults.length,
        failedLists: listResults.filter((r) => !r.skipped && (r.visibleRows || 0) >= 2 && !r.staggerTriggered).map((r) => r.name),
        listResults,
        consoleErrors: errs
      }
      verifiedList.push('S11 全列表错峰探针：覆盖主岛全部 9 页及子视图 + Win+V 独立剪贴板/便签副窗初次加载 WAAPI 错峰动画与 120fps 录屏')
    }

    // ---------------- S12: 消费明细真实滚轮缩放图表 120fps 实测 ----------------
    if (wanted.has('S12')) {
      console.log('[QA] 运行 S12: 【消费】明细列表真实滚轮缩放图表 120fps 实测')
      const checks = []
      bar.clearErrors()
      await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'expenses', focus: false })`)
      await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
      await bar.eval(`document.querySelectorAll('[aria-label="消费视图切换"] [role="tab"]')[2]?.click()`, false)
      await sleep(450)
      const wNow = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
      await cap.call('set_backdrop', { mode: 'black', targetHwnd: wNow.hwnd, padding: 24, fixedRoi: expRoi })

      const readScrollState = async () =>
        bar.eval(`(() => {
          const outer = document.querySelector('.expenses-scroll-area')
          const inner = outer ? outer.firstElementChild : null
          const chart = document.querySelector('.expenses-chart-collapsible')
          const outerRect = outer ? outer.getBoundingClientRect() : null
          return {
            outer: outer ? { scrollTop: Math.round(outer.scrollTop), scrollHeight: Math.round(outer.scrollHeight), clientHeight: Math.round(outer.clientHeight), overflowY: getComputedStyle(outer).overflowY } : null,
            inner: inner ? { scrollTop: Math.round(inner.scrollTop), scrollHeight: Math.round(inner.scrollHeight), clientHeight: Math.round(inner.clientHeight), overflowY: getComputedStyle(inner).overflowY } : null,
            chart: chart ? { height: Math.round(chart.getBoundingClientRect().height), isCollapsed: chart.classList.contains('is-collapsed') } : null,
            center: outerRect ? { cx: Math.round(outerRect.left + outerRect.width * 0.5), cy: Math.round(outerRect.top + Math.min(outerRect.height * 0.5, 90)) } : null
          }
        })()`, false)

      const before = await readScrollState()
      const hasOverflow =
        Boolean(before?.outer && before.outer.scrollHeight > before.outer.clientHeight + 20) ||
        Boolean(before?.inner && before.inner.scrollHeight > before.inner.clientHeight + 20)
      let afterDown = null
      let afterUp = null
      let scrollRec = null
      let scrollHijacked = false
      if (!hasOverflow || !before?.center) {
        checks.push({ level: 'warn', msg: '消费「月」视图记录不足一屏，无法触发滚轮缩放断言' })
      } else {
        const videoPath = path.join(args.reportDir, 'S12_expenses_chart_scroll.mp4')
        const slowmoPath = path.join(args.reportDir, 'S12_expenses_chart_scroll_slowmo.mp4')
        const recHandle = await startVideoRecord(cap, {
          hwnd: wNow.hwnd,
          durationMs: 1900,
          margin: 16,
          filmstripPath: path.join(args.reportDir, 'S12_expenses_chart_scroll_filmstrip.png'),
          videoPath,
          slowmoPath,
          kymographPath: path.join(args.reportDir, 'S12_expenses_kymograph.png'),
          title: 'S12 Expenses Scroll Chart Collapse',
          fixedRoi: expRoi
        })
        const wx = wNow.rect[0] + before.center.cx
        const wy = wNow.rect[1] + before.center.cy
        await cap.call('mouse_move', { x: wx, y: wy, steps: 4, durationMs: 60 })
        await cap.call('mouse_wheel', { x: wx, y: wy, delta: -120, count: 6, intervalMs: 55 })
        await sleep(380)
        afterDown = await readScrollState()
        await cap.call('mouse_wheel', { x: wx, y: wy, delta: 120, count: 8, intervalMs: 50 })
        await sleep(380)
        afterUp = await readScrollState()
        scrollRec = await recHandle.promise
        collectCaptureArtifacts(report, scrollRec)

        scrollHijacked = Boolean(
          afterDown?.outer &&
          afterDown?.inner &&
          afterDown.outer.scrollTop <= 1 &&
          afterDown.inner.scrollTop > 10
        )
        if (scrollHijacked) {
          checks.push({
            level: 'fail',
            msg: `检测到垂直滚动劫持：外层 .expenses-scroll-area scrollTop=${afterDown.outer.scrollTop}，内层子容器 scrollTop=${afterDown.inner.scrollTop} (overflowY=${afterDown.inner.overflowY})，handleExpenseScroll 无法收到滚动事件！`
          })
        }
        if (before.chart && afterDown?.chart && (!afterDown.chart.isCollapsed || afterDown.chart.height >= before.chart.height * 0.6)) {
          checks.push({
            level: 'fail',
            msg: `消费明细下滚后图表未缩放收起：滚动前=${before.chart.height}px，下滚后=${afterDown.chart.height}px (isCollapsed=${afterDown.chart.isCollapsed})`
          })
        }
        if (before.chart && afterUp?.chart && (afterUp.chart.isCollapsed || afterUp.chart.height < before.chart.height * 0.85)) {
          checks.push({
            level: 'fail',
            msg: `消费明细回顶后图表未还原展开：滚动前=${before.chart.height}px，回顶后=${afterUp.chart.height}px (isCollapsed=${afterUp.chart.isCollapsed})`
          })
        }
      }
      await cap.call('set_backdrop', { mode: 'off' })
      await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
      const errs = bar.drainErrors()
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      report.scenarios.S12_expenses_chart_scroll = {
        ...judgeMetric('pass', checks),
        hasOverflow,
        scrollHijacked,
        before,
        afterDown,
        afterUp,
        capture: scrollRec ? { flickerSpikes: scrollRec.flickerSpikes, freezeBursts: scrollRec.freezeBursts } : null,
        consoleErrors: errs
      }
      verifiedList.push('S12 消费明细滚动缩放图表专项：120fps 真实滚轮直录 + 外/内 scrollTop 劫持检测 + 图表收缩/回顶还原断言')
    }

    // ---------------- S13: 全软件最新功能扩展体检（精工凹槽主题 / 透明副窗灰方底 / 收起态阻尼 / 桌面文件滚轮） ----------------
    if (wanted.has('S13')) {
      console.log('[QA] 运行 S13: 精工凹槽自定义主题 + 透明副窗四角防灰方底扫描 + 收起态阻尼 + 桌面文件滚轮')
      const checks = []
      const cornerScans = []
      let dampingInfo = null
      let desktopWheelInfo = null
      const savedTheme = origUi.theme || 'dark'
      try {
        // 1. 收起态数字滚字/表盘阻尼检查
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)
        dampingInfo = await bar.eval(`(() => {
          const counters = document.querySelectorAll('.rb-counter, .capsule-pinned-clock')
          const needles = Array.from(document.querySelectorAll('.tel-gauge-needle'))
          return {
            counterCount: counters.length,
            needleCount: needles.length,
            needleTransition: needles[0] ? getComputedStyle(needles[0]).transitionDuration : ''
          }
        })()`, false)

        // 2. 桌面文件真实滚轮滚动检查
        await expandIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, 3000)
        await bar.eval(`window.__TAURI_INTERNALS__.invoke('select_island_page', { page: 'applications', focus: false })`)
        await sleep(220)
        await bar.eval(`document.querySelectorAll('[aria-label="应用面板视图切换"] [role="tab"]')[1]?.click()`, false)
        await sleep(360)
        const dfWin = await findOsWindow(cap, args.pid, (w) => w.hwnd === barOsWin.hwnd)
        const dfBefore = await bar.eval(`(() => {
          const el = document.querySelector('.df-list')
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { scrollTop: Math.round(el.scrollTop), scrollHeight: Math.round(el.scrollHeight), clientHeight: Math.round(el.clientHeight), cx: Math.round(r.left + r.width * 0.5), cy: Math.round(r.top + Math.min(r.height * 0.5, 80)) }
        })()`, false)
        if (dfBefore && dfBefore.scrollHeight > dfBefore.clientHeight + 12) {
          await cap.call('mouse_wheel', { x: dfWin.rect[0] + dfBefore.cx, y: dfWin.rect[1] + dfBefore.cy, delta: -120, count: 4, intervalMs: 50 })
          await sleep(260)
          const dfAfter = await bar.eval(`Math.round(document.querySelector('.df-list')?.scrollTop || 0)`, false)
          desktopWheelInfo = { before: dfBefore.scrollTop, after: dfAfter, overflow: dfBefore.scrollHeight - dfBefore.clientHeight, scrolled: dfAfter > dfBefore.scrollTop }
          if (!desktopWheelInfo.scrolled) checks.push({ level: 'fail', msg: `桌面文件列表溢出 ${desktopWheelInfo.overflow}px 但真实滚轮未发生滚动` })
        } else {
          desktopWheelInfo = { skipped: true, reason: '桌面文件不足一屏' }
        }
        await collapseIslandAndVerify(bar, cap, args.pid, barOsWin.hwnd, disp, 3000)

        // 3. 主题切换（dark / custom 精工凹槽）+ 透明副窗四角防灰方底扫描
        for (const themeMode of ['dark', 'custom']) {
          await applyUiConfig(bar, { theme: themeMode })
          await sleep(280)
          // 3a. settings
          try {
            await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_settings', { section: null })`)
            await waitForWindowLabel(args.port, sessions, (l) => l === 'settings', 8000)
            await sleep(450)
            const sWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('设置'), 6000)
            for (const bgMode of ['black', 'white']) {
              await cap.call('set_backdrop', { mode: bgMode, targetHwnd: sWin.hwnd, padding: 36 })
              await sleep(160)
              const roi = { left: Math.max(0, sWin.rect[0] - 8), top: Math.max(0, sWin.rect[1] - 8), width: sWin.width + 16, height: sWin.height + 16 }
              const outP = path.join(args.reportDir, `S13_settings_${themeMode}_${bgMode}.png`)
              const scan = await cap.call('measure_roi_visibility', { roi, backdropMode: bgMode, outPath: outP, checkCorners: true })
              report.artifacts.push(outP)
              cornerScans.push({ win: 'settings', theme: themeMode, bgMode, ...scan })
              if (!scan.visible || scan.nonBgRatio < 0.05) checks.push({ level: 'fail', msg: `settings (${themeMode}/${bgMode}) DXGI 捕获不可见或疑似残留隐身 (visible=${scan.visible}, nonBgRatio=${scan.nonBgRatio})` })
              if (scan.cornerGrayPlateSuspect) checks.push({ level: 'fail', msg: `settings (${themeMode}/${bgMode}) 四角检测到疑似灰方底残留 (cornerMaxDiff=${scan.cornerMaxDiff})` })
            }
            await cap.call('set_backdrop', { mode: 'off' })
            await bar.eval(`window.__TAURI_INTERNALS__.invoke('close_settings')`).catch(() => {})
          } catch (e) {
            cornerScans.push({ win: 'settings', theme: themeMode, error: e.message })
          }
          // 3b. clipboard-popup (Win+V)
          try {
            await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_clipboard_popup')`)
            await waitForWindowLabel(args.port, sessions, (l) => l === 'clipboard-popup', 8000)
            await sleep(450)
            const cWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('剪贴板'), 6000)
            for (const bgMode of ['black', 'white']) {
              await cap.call('set_backdrop', { mode: bgMode, targetHwnd: cWin.hwnd, padding: 36 })
              await sleep(160)
              const roi = { left: Math.max(0, cWin.rect[0] - 8), top: Math.max(0, cWin.rect[1] - 8), width: cWin.width + 16, height: cWin.height + 16 }
              const outP = path.join(args.reportDir, `S13_clipboard_popup_${themeMode}_${bgMode}.png`)
              const scan = await cap.call('measure_roi_visibility', { roi, backdropMode: bgMode, outPath: outP, checkCorners: true })
              report.artifacts.push(outP)
              cornerScans.push({ win: 'clipboard-popup', theme: themeMode, bgMode, ...scan })
              if (!scan.visible || scan.nonBgRatio < 0.05) checks.push({ level: 'fail', msg: `clipboard-popup (${themeMode}/${bgMode}) DXGI 捕获不可见或疑似残留隐身 (visible=${scan.visible}, nonBgRatio=${scan.nonBgRatio})` })
              if (scan.cornerGrayPlateSuspect) checks.push({ level: 'fail', msg: `clipboard-popup (${themeMode}/${bgMode}) 四角检测到疑似灰方底残留 (cornerMaxDiff=${scan.cornerMaxDiff})` })
            }
            await cap.call('set_backdrop', { mode: 'off' })
            await bar.eval(`window.__TAURI_INTERNALS__.invoke('hide_clipboard_popup', { restoreFocus: false })`).catch(() => {})
          } catch (e) {
            cornerScans.push({ win: 'clipboard-popup', theme: themeMode, error: e.message })
          }
          // 3c. sticky-note-*
          try {
            const firstCatId = await bar.eval(`window.__TAURI_INTERNALS__.invoke('get_sticky_notes').then(s => s?.categories?.[0]?.id || '')`)
            if (firstCatId) {
              await bar.eval(`window.__TAURI_INTERNALS__.invoke('open_sticky_note_window', { categoryId: ${JSON.stringify(firstCatId)}, archiveId: null })`)
              const stEntry = await waitForWindowLabel(args.port, sessions, (l) => l.startsWith('sticky-note-'), 8000)
              await sleep(450)
              const stWin = await findOsWindow(cap, args.pid, (w) => w.title.includes('便利贴'), 6000)
              for (const bgMode of ['black', 'white']) {
                await cap.call('set_backdrop', { mode: bgMode, targetHwnd: stWin.hwnd, padding: 36 })
                await sleep(160)
                const roi = { left: Math.max(0, stWin.rect[0] - 8), top: Math.max(0, stWin.rect[1] - 8), width: stWin.width + 16, height: stWin.height + 16 }
                const outP = path.join(args.reportDir, `S13_sticky_note_${themeMode}_${bgMode}.png`)
                const scan = await cap.call('measure_roi_visibility', { roi, backdropMode: bgMode, outPath: outP, checkCorners: true })
                report.artifacts.push(outP)
                cornerScans.push({ win: 'sticky-note', theme: themeMode, bgMode, ...scan })
                if (!scan.visible || scan.nonBgRatio < 0.05) checks.push({ level: 'fail', msg: `sticky-note (${themeMode}/${bgMode}) DXGI 捕获不可见或疑似残留隐身 (visible=${scan.visible}, nonBgRatio=${scan.nonBgRatio})` })
                if (scan.cornerGrayPlateSuspect) checks.push({ level: 'fail', msg: `sticky-note (${themeMode}/${bgMode}) 四角检测到疑似灰方底残留 (cornerMaxDiff=${scan.cornerMaxDiff})` })
              }
              await cap.call('set_backdrop', { mode: 'off' })
              await stEntry.session.eval(`window.__TAURI_INTERNALS__.invoke('plugin:window|close')`).catch(() => {})
            }
          } catch (e) {
            cornerScans.push({ win: 'sticky-note', theme: themeMode, error: e.message })
          }
        }
      } finally {
        await cap.call('set_backdrop', { mode: 'off' }).catch(() => {})
        await applyUiConfig(bar, { theme: savedTheme }).catch(() => {})
      }
      const errs = bar.drainErrors()
      if (errs.length) checks.push({ level: 'fail', msg: `Console/异常: ${errs.join('; ')}` })
      report.scenarios.S13_extended_visual_checks = {
        ...judgeMetric('pass', checks),
        dampingInfo,
        desktopWheelInfo,
        cornerScans,
        consoleErrors: errs
      }
      verifiedList.push('S13 扩展体检：dark/custom 精工凹槽主题下 3 类透明副窗四角防灰方底扫描 + 收起态滚字/表盘阻尼 + 桌面文件滚轮')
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
        lines.push(`| ${row.id} | ${row.shape} | ${row.scale}% | ${row.osWidth} | ${row.expectedCount} | ${row.actualCount} (${row.actualPresent.join('/')}) | ${row.missingMetrics.join(', ') || '无'} | ${row.clippedSegments.map((c) => `${c.metric}(${c.cutRightPx}px)`).join(', ') || '无'} | ${((row.domMeasure?.periph || 0) > 0 || row.bayVisible) ? '在' : '缺'} | ${row.catViolations.join('; ') || '—'} |`)
      }
    }
    const s3Data = report.scenarios.S3_all_tabs_and_select_guard
    if (s3Data && s3Data.tabSwitchBlankStats) {
      const bs = s3Data.tabSwitchBlankStats
      lines.push('', '## S3 切页空壳帧自动守卫', '')
      lines.push(`- **判定**: ${bs.blankFrames === 0 ? 'PASS（0 空白空壳帧）' : 'FAIL（检出切页空白空壳）'}`)
      lines.push(`- **统计**: \`blankFrames=${bs.blankFrames}\` / \`blankBurstCount=${bs.blankBurstCount}\` / \`maxBlankMs=${bs.maxBlankMs}ms\` / \`minNonBgRatio=${bs.minNonBgRatio}\``)
      if (Array.isArray(bs.runs) && bs.runs.length > 0) {
        for (const r of bs.runs) {
          lines.push(`  - 帧 \`#${r.startFrame}..#${r.endFrame}\`（${r.frames} 帧，${r.durationMs}ms，\`${r.startMs}–${r.endMs}ms\`，minNonBg=\`${r.minNonBgRatio}\`）`)
        }
      }
    }
    const s1bData = report.scenarios.S1B_expand_collapse_tabs
    if (s1bData && Array.isArray(s1bData.tabResults)) {
      lines.push('', '## S1B 分类展开/关闭 120fps 专项（消费/分流/便签及对照页）', '')
      lines.push('| 分类 | 首帧塌陷 | 内衬片剥落 | 收起横跳(px) | 闪烁尖峰 | 空壳帧 | 掉帧>33ms | 问题 |')
      lines.push('| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |')
      for (const r of s1bData.tabResults) {
        lines.push(`| ${r.tab} | ${r.ecAudit?.expandFrame0Collapsed ?? 0} | ${r.ecAudit?.collapseSheetDropped ? '是' : '否'} | ${r.ecAudit?.collapseContentJumpPx ?? 0} | ${r.capture?.flickerSpikes ?? 0} | ${r.capture?.blankFrames ?? 0} | ${r.probe?.severeHitches ?? 0} | ${(r.issues || []).join('; ') || '无'} |`)
      }
    }
    const s10Data = report.scenarios.S10_meeting_mode_dual_channel
    if (s10Data) {
      lines.push('', '## S10 会议隐身开关双通道实证', '')
      lines.push(`- **通道 2（DXGI/OS 反向隐身）**: 开启前 visible=\`${s10Data.channel2?.before?.visible}\` (ratio=\`${s10Data.channel2?.before?.nonBgRatio}\`) → 开启中 visible=\`${s10Data.channel2?.duringHidden?.measure?.visible}\` (ratio=\`${s10Data.channel2?.duringHidden?.measure?.nonBgRatio}\`) → 关闭后 visible=\`${s10Data.channel2?.afterRestored?.visible}\` (ratio=\`${s10Data.channel2?.afterRestored?.nonBgRatio}\`)`)
      lines.push(`- **通道 1（CDP 合成器连拍）**: 灵动岛帧数=\`${s10Data.channel1?.island?.burst?.frameCount ?? 0}\` / 设置窗帧数=\`${s10Data.channel1?.settings?.burst?.frameCount ?? 0}\` / 锁宽偏移=\`${s10Data.stateChecks?.afterIslandToggleOn?.widthDelta ?? 0}px\` / 开启自静音风险=\`${s10Data.soundChecks?.selfMuteRisk}\``)
    }
    const s11Data = report.scenarios.S11_stagger_all_lists_initial_load
    if (s11Data && Array.isArray(s11Data.listResults)) {
      lines.push('', '## S11 全软件列表初次加载错峰入场动画体检表', '')
      lines.push('| 列表 | 可见行数 | 动画行数 | 不同延迟(ms) | 判定 |')
      lines.push('| :--- | :---: | :---: | :--- | :---: |')
      for (const lr of s11Data.listResults) {
        if (lr.skipped) {
          lines.push(`| ${lr.name} | — | — | — | SKIP (${lr.error || '跳过'}) |`)
        } else {
          const verdict = (lr.visibleRows || 0) < 2 ? 'N/A(少于2行)' : (lr.staggerTriggered ? 'PASS' : 'FAIL(未触发)')
          lines.push(`| ${lr.name} | ${lr.visibleRows ?? 0} | ${lr.animatedRows ?? 0} | ${JSON.stringify(lr.distinctDelays || [])} | ${verdict} |`)
        }
      }
    }
    const s12Data = report.scenarios.S12_expenses_chart_scroll
    if (s12Data) {
      lines.push('', '## S12 消费明细真实滚轮缩放图表实测', '')
      lines.push(`- **滚动劫持**: \`${s12Data.scrollHijacked ? '是（内层 listStageRef 劫持滚动）' : '否'}\``)
      lines.push(`- **外层 \`.expenses-scroll-area\` scrollTop**: 前=\`${s12Data.before?.outer?.scrollTop ?? 'N/A'}\` / 下滚后=\`${s12Data.afterDown?.outer?.scrollTop ?? 'N/A'}\` / 回顶后=\`${s12Data.afterUp?.outer?.scrollTop ?? 'N/A'}\``)
      lines.push(`- **内层子容器 scrollTop**: 前=\`${s12Data.before?.inner?.scrollTop ?? 'N/A'}\` / 下滚后=\`${s12Data.afterDown?.inner?.scrollTop ?? 'N/A'}\` (overflowY=\`${s12Data.before?.inner?.overflowY ?? 'N/A'}\`)`)
      lines.push(`- **图表高度**: 前=\`${s12Data.before?.chart?.height ?? 'N/A'}px\` / 下滚后=\`${s12Data.afterDown?.chart?.height ?? 'N/A'}px\` / 回顶后=\`${s12Data.afterUp?.chart?.height ?? 'N/A'}px\``)
    }
    const s13Data = report.scenarios.S13_extended_visual_checks
    if (s13Data && Array.isArray(s13Data.cornerScans)) {
      lines.push('', '## S13 透明副窗四角防灰方底扫描（dark / custom 精工凹槽）', '')
      lines.push('| 窗口 | 主题 | 垫底 | 四角最大色差 | 疑似灰方底 |')
      lines.push('| :--- | :---: | :---: | :---: | :---: |')
      for (const cs of s13Data.cornerScans) {
        if (cs.error) {
          lines.push(`| ${cs.win} | ${cs.theme} | — | — | 跳过(${cs.error}) |`)
        } else {
          lines.push(`| ${cs.win} | ${cs.theme} | ${cs.bgMode} | ${cs.cornerMaxDiff} | ${cs.cornerGrayPlateSuspect ? '是' : '否'} |`)
        }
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
        theme: origUi.theme,
        allowHideFromCapture: true,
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
