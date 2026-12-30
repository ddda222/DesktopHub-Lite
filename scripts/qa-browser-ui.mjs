/**
 * DesktopHub-Lite 后台无头真浏览器 UI 集成体检入口（`pnpm run test:ui`）。
 *
 * 特性：
 * - 100% 后台无头（headless: true），零抢占鼠键屏幕，复用本机已装 Edge / Chrome；
 * - 零 C 盘写入：在动态导入 playwright-core 之前强制把 TEMP/TMP/TMPDIR 及浏览器缓存重定向至 D:\codex\DesktopHub-work\temp；
 * - 秒级并发运行 7 大真浏览器探针（支持 `--only=scroll,stagger,theme` 与 `--vite`）。
 */
import fs from 'node:fs'
import path from 'node:path'

// 必须在 import('playwright-core') 之前将临时目录重定向到 D 盘！
const WORK_TEMP_DIR = path.join('D:\\codex\\DesktopHub-work\\temp', `browser-ui-${process.pid}`)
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
process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codex\\DesktopHub-work\\cache\\pw-browsers'

const { chromium } = await import('playwright-core')
const { startAppServer } = await import('./lib/staticDistServer.mjs')
const { createAllFixtures } = await import('./lib/uiFixtures.mjs')
const { ALL_PROBES } = await import('./lib/uiProbes.mjs')

function parseArgs(argv) {
  let only = null
  let useVite = false
  let concurrency = 4
  let keepTemp = false
  const pushOnlyTokens = (raw) => {
    const tokens = String(raw || '').split(/[,\s]+/).map((s) => s.trim().toLowerCase()).filter(Boolean)
    if (tokens.length === 0) return
    if (!only) only = []
    for (const t of tokens) {
      if (!only.includes(t)) only.push(t)
    }
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--only=')) {
      pushOnlyTokens(arg.slice(7))
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        pushOnlyTokens(argv[++i])
      }
    } else if (arg === '--only') {
      if (!only) only = []
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        pushOnlyTokens(argv[++i])
      }
    } else if (arg === '--vite') {
      useVite = true
    } else if (arg.startsWith('--concurrency=')) {
      concurrency = Math.max(1, Math.min(6, Number(arg.slice(14)) || 3))
    } else if (arg === '--keep-temp') {
      keepTemp = true
    }
  }
  return { only, useVite, concurrency, keepTemp }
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

function makeReportStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function runWithConcurrency(items, limit, worker) {
  const out = new Array(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++
      if (idx >= items.length) break
      out[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return out
}

async function main() {
  const wallStart = Date.now()
  const opts = parseArgs(process.argv.slice(2))
  const selectedProbes = opts.only
    ? ALL_PROBES.filter((p) => opts.only.includes(p.key))
    : ALL_PROBES

  if (selectedProbes.length === 0) {
    console.error(`未匹配到任何探针：${opts.only?.join(', ')}（可选：${ALL_PROBES.map((p) => p.key).join(', ')}）`)
    process.exit(1)
  }

  const executablePath = findLocalBrowserExecutable()
  if (!executablePath) {
    console.error('未找到本地已安装的 Edge 或 Chrome 可执行文件，禁止联网下载浏览器')
    process.exit(1)
  }

  const reportDir = path.join('D:\\codex\\DesktopHub-work\\qa-reports\\headless-ui', makeReportStamp())
  const shotDir = path.join(reportDir, 'screenshots')
  fs.mkdirSync(shotDir, { recursive: true })

  let server = null
  let browser = null
  const unhandledSummary = new Set()

  try {
    const tServer = Date.now()
    server = await startAppServer({ useVite: opts.useVite })
    const serverMs = Date.now() - tServer

    const tLaunch = Date.now()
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
    const launchMs = Date.now() - tLaunch

    const fixtures = createAllFixtures()
    const probeCtx = { reportDir, shotDir }

    console.log(`[test:ui] 服务就绪(${server.mode}, ${serverMs}ms) | 浏览器启动(${path.basename(executablePath)}, ${launchMs}ms) | 探针=${selectedProbes.map((p) => p.key).join(',')} | 并发=${opts.concurrency}`)

    const results = await runWithConcurrency(selectedProbes, opts.concurrency, async (probe) => {
      try {
        const res = await probe.run(browser, server.url, fixtures, probeCtx)
        for (const cmd of res.unhandledCommands || []) unhandledSummary.add(cmd)
        const icon = res.issues.length === 0 ? 'PASS' : 'FAIL'
        console.log(`  [${icon}] ${probe.key.padEnd(8)} (${String(res.elapsedMs).padStart(5)}ms) 体检项=${res.checked} 发现问题=${res.issues.length}`)
        return res
      } catch (err) {
        console.log(`  [ERR ] ${probe.key.padEnd(8)} 崩溃: ${err instanceof Error ? err.message : String(err)}`)
        return {
          name: probe.key,
          title: probe.key,
          elapsedMs: 0,
          checked: 0,
          issues: [{ probe: probe.key, severity: 'L1', id: `${probe.key}-crash`, title: `探针 ${probe.key} 执行异常`, detail: err instanceof Error ? err.stack || err.message : String(err) }],
          errors: [String(err)],
          unhandledCommands: [],
          data: null
        }
      }
    })

    const totalMs = Date.now() - wallStart
    const allIssues = results.flatMap((r) => r.issues || [])
    const sevOrder = { L1: 1, L2: 2, L3: 3, L4: 4 }
    allIssues.sort((a, b) => (sevOrder[a.severity] || 9) - (sevOrder[b.severity] || 9))

    const report = {
      timestamp: new Date().toISOString(),
      mode: server.mode,
      distDir: server.distDir,
      executablePath,
      serverMs,
      launchMs,
      totalMs,
      concurrency: opts.concurrency,
      selectedProbes: selectedProbes.map((p) => p.key),
      unhandledCommands: Array.from(unhandledSummary),
      issueCount: allIssues.length,
      countsBySeverity: {
        L1: allIssues.filter((i) => i.severity === 'L1').length,
        L2: allIssues.filter((i) => i.severity === 'L2').length,
        L3: allIssues.filter((i) => i.severity === 'L3').length,
        L4: allIssues.filter((i) => i.severity === 'L4').length
      },
      results,
      issues: allIssues
    }

    const reportJsonPath = path.join(reportDir, 'report.json')
    fs.writeFileSync(reportJsonPath, JSON.stringify(report, null, 2), 'utf8')

    console.log(`\n[test:ui] 完成总耗时: ${(totalMs / 1000).toFixed(2)}s | 问题总数: ${allIssues.length} (L1=${report.countsBySeverity.L1}, L2=${report.countsBySeverity.L2}, L3=${report.countsBySeverity.L3}, L4=${report.countsBySeverity.L4})`)
    if (unhandledSummary.size > 0) {
      console.log(`[test:ui] 未处理 IPC 命令(${unhandledSummary.size}): ${Array.from(unhandledSummary).join(', ')}`)
    }
    console.log(`[test:ui] 报告已保存: ${reportJsonPath}`)

    if (allIssues.length > 0) {
      console.log('\n--- 问题摘要（按 L1 → L4）---')
      for (const it of allIssues.slice(0, 40)) {
        console.log(`  [${it.severity}] (${it.probe}) ${it.title} :: ${String(it.detail).slice(0, 140)}`)
      }
      if (allIssues.length > 40) {
        console.log(`  ... 其余 ${allIssues.length - 40} 条见 report.json`)
      }
    }

    process.exitCode = allIssues.length > 0 ? 1 : 0
  } finally {
    try { await browser?.close() } catch {}
    try { await server?.close() } catch {}
    if (!opts.keepTemp) {
      try { fs.rmSync(WORK_TEMP_DIR, { recursive: true, force: true }) } catch {}
    }
  }
}

main().catch((err) => {
  console.error('[test:ui] 致命错误:', err)
  process.exit(1)
})
