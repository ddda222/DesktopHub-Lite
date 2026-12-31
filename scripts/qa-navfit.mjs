/**
 * 单独运行 navfit 探针（顶栏导航 75%–125% × 贴顶/悬浮零溢出）。后台无头，零 C 盘写入。
 * 用法：node scripts/qa-navfit.mjs [--vite]
 */
import fs from 'node:fs'
import path from 'node:path'

const WORK_TEMP_DIR = path.join('D:\\codex\\DesktopHub-work\\temp', `navfit-${process.pid}`)
fs.mkdirSync(path.join(WORK_TEMP_DIR, 'cache'), { recursive: true })
process.env.TEMP = WORK_TEMP_DIR
process.env.TMP = WORK_TEMP_DIR
process.env.TMPDIR = WORK_TEMP_DIR
process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codex\\DesktopHub-work\\cache\\pw-browsers'

const { chromium } = await import('playwright-core')
const { startAppServer } = await import('./lib/staticDistServer.mjs')
const { createAllFixtures } = await import('./lib/uiFixtures.mjs')
const { runProbeNavFit } = await import('./lib/uiProbeNavFit.mjs')

const exe = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].find((p) => fs.existsSync(p))
const shotDir = path.join('D:\\codex\\DesktopHub-work\\tmp\\navfit-shots', String(Date.now()))
fs.mkdirSync(shotDir, { recursive: true })

const server = await startAppServer({ useVite: process.argv.includes('--vite') })
const browser = await chromium.launch({
  headless: true,
  executablePath: exe,
  args: ['--headless=new', '--no-first-run', '--disable-extensions', `--disk-cache-dir=${path.join(WORK_TEMP_DIR, 'cache')}`]
})
try {
  const res = await runProbeNavFit(browser, server.url, createAllFixtures(), { shotDir })
  for (const r of res.data) console.log(`${r.loadout.padEnd(8)} ${r.shape.padEnd(8)} ${String(r.scale).padStart(3)}%  chrome=${r.chromeW.toFixed(1)}  btn=${r.btnW.join('/')}`)
  for (const it of res.issues) console.log(`  [${it.severity}] ${it.title} :: ${it.detail}`)
  console.log(`navfit 体检项=${res.checked} 问题=${res.issues.length}`)
  process.exitCode = res.issues.length > 0 ? 1 : 0
} finally {
  await browser.close()
  await server.close()
  try { fs.rmSync(WORK_TEMP_DIR, { recursive: true, force: true }) } catch {}
}
