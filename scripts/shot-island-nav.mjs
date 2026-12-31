/**
 * 灵动岛展开态顶部导航截图对照（后台无头，零 C 盘写入）。
 * 用法：node scripts/shot-island-nav.mjs [--vite] [--theme=dark] [--page=clipboard] [--out=<dir>]
 * 输出：<out>/nav-<theme>.png（展开岛顶部 528×120 区域，2x）、<out>/nav-<theme>-hover.png、<out>/nav-<theme>-focus.png、metrics.json
 */
import fs from 'node:fs'
import path from 'node:path'

const WORK_TEMP_DIR = path.join('D:\\codex\\DesktopHub-work\\temp', `nav-shot-${process.pid}`)
fs.mkdirSync(path.join(WORK_TEMP_DIR, 'cache'), { recursive: true })
process.env.TEMP = WORK_TEMP_DIR
process.env.TMP = WORK_TEMP_DIR
process.env.TMPDIR = WORK_TEMP_DIR
process.env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'
process.env.PLAYWRIGHT_BROWSERS_PATH = 'D:\\codex\\DesktopHub-work\\cache\\pw-browsers'

const { chromium } = await import('playwright-core')
const { startAppServer } = await import('./lib/staticDistServer.mjs')
const { createAllFixtures } = await import('./lib/uiFixtures.mjs')
const { buildTauriMockInitScript } = await import('./lib/tauriMockBridge.mjs')

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=')
    return [k, v ?? true]
  })
)
const theme = String(args.theme || 'dark')
const pageKey = String(args.page || 'clipboard')
const outDir = String(args.out || path.join('D:\\codex\\DesktopHub-work\\tmp\\island-nav-shots', String(Date.now())))
fs.mkdirSync(outDir, { recursive: true })

const exe = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
].find((p) => fs.existsSync(p))

const server = await startAppServer({ useVite: Boolean(args.vite) })
const browser = await chromium.launch({
  headless: true,
  executablePath: exe,
  args: ['--headless=new', '--no-first-run', '--disable-extensions', `--disk-cache-dir=${path.join(WORK_TEMP_DIR, 'cache')}`]
})
try {
  const context = await browser.newContext({ viewport: { width: 1920, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' })
  const page = await context.newPage()
  await page.addInitScript(
    buildTauriMockInitScript({
      windowLabel: 'bar',
      fixtures: createAllFixtures(),
      asyncDelayMs: 0,
      screenWidth: 1920,
      screenHeight: 1040,
      initialThemeStorage: null,
      uiOverrides: { islandExpanded: true, islandPage: pageKey, theme, islandReducedMotion: true }
    })
  )
  await page.goto(`${server.url}/?window=bar`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#app > *', { timeout: 15000 })
  await page.waitForTimeout(300)
  await page.evaluate(() => window.__TAURI_MOCK__?.pushInitialLiveSignals())
  await page.waitForSelector('nav[aria-label="灵动岛功能"]', { timeout: 10000 })
  await page.waitForTimeout(900)

  const clip = await page.evaluate(() => {
    const el = document.querySelector('.island')
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: 120 }
  })
  const metrics = await page.evaluate(() => {
    const nav = document.querySelector('nav[aria-label="灵动岛功能"]')
    const island = document.querySelector('.island').getBoundingClientRect()
    const rel = (r) => ({ x: +(r.left - island.left).toFixed(1), y: +(r.top - island.top).toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) })
    const btns = Array.from(nav.querySelectorAll('button')).map((b) => {
      const cs = getComputedStyle(b)
      const svg = b.querySelector('svg')
      const dot = b.querySelector('.d-dot')
      return {
        label: b.getAttribute('aria-label'),
        page: b.dataset.page || null,
        box: rel(b.getBoundingClientRect()),
        icon: svg ? rel(svg.getBoundingClientRect()) : null,
        color: cs.color,
        bg: cs.backgroundColor,
        radius: cs.borderRadius,
        dot: dot ? { box: rel(dot.getBoundingClientRect()), opacity: getComputedStyle(dot).opacity } : null
      }
    })
    return { island: { w: island.width, h: island.height }, nav: rel(nav.getBoundingClientRect()), lens: Boolean(nav.querySelector('.glass-lens-host')), btns }
  })
  fs.writeFileSync(path.join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2))
  await page.screenshot({ path: path.join(outDir, `nav-${theme}.png`), clip })

  const second = await page.$('nav[aria-label="灵动岛功能"] button[data-page="notifications"]')
  const box = await second.boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.waitForTimeout(400)
  await page.screenshot({ path: path.join(outDir, `nav-${theme}-hover.png`), clip })
  await page.mouse.move(box.x + 200, box.y + 300)
  await page.waitForTimeout(300)
  await page.evaluate(() => {
    document.querySelector('nav[aria-label="灵动岛功能"] button[data-page="translation"]')?.focus({ focusVisible: true })
  })
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowLeft')
  await page.waitForTimeout(300)
  await page.screenshot({ path: path.join(outDir, `nav-${theme}-focus.png`), clip })
  console.log(outDir)
} finally {
  await browser.close()
  await server.close()
  try { fs.rmSync(WORK_TEMP_DIR, { recursive: true, force: true }) } catch {}
}
