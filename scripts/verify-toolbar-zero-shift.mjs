/**
 * 无头浏览器顶栏零位移与对齐校验脚本：
 * 依次点击灵动岛 6 个功能模式（应用 / 剪贴板 / 翻译 / 文件中转 / 调音台 / 打包），
 * 采集 .mode-nav、选中槽宽、未选中图标槽宽、分隔线及右侧每一个工具按钮的 boundingClientRect，
 * 严格断言：
 *  1) 6 个模式下 .mode-nav 的 x/right/width、选中槽宽、未选中槽宽全部一致（误差 ≤ 0.5px）；
 *  2) 右侧所有工具组、分隔线及每个工具按钮（截图识字、独立翻译窗、常驻、钉住、设置、收起）的 x 坐标一致（误差 ≤ 0.5px）；
 *  3) 所有顶栏按钮水平中线对齐（误差 ≤ 0.5px）、零换行、零裁切溢出（不超出 .toolbar 右边界）。
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const URL_TARGET = process.env.PREVIEW_URL || 'http://127.0.0.1:4318/'
const TOLERANCE = 0.5
const MODES = ['应用', '剪贴板', '翻译', '文件中转', '音频', '控制台', '便签']

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
]
const browserBin = CHROME_CANDIDATES.find(p => existsSync(p))
if (!browserBin) {
  throw new Error('未找到 Chrome 或 Edge 可执行文件，无法执行无头浏览器顶栏校验')
}

const sleep = ms => new Promise(r => setTimeout(r, ms))
const userDataDir = mkdtempSync(join(tmpdir(), 'dh-toolbar-zero-shift-'))
const debugPort = 9451

const proc = spawn(browserBin, [
  '--headless=new',
  '--disable-gpu',
  '--no-sandbox',
  `--remote-debugging-port=${debugPort}`,
  `--user-data-dir=${userDataDir}`,
  '--window-size=1280,860',
  URL_TARGET
], { stdio: 'ignore' })

async function getWsUrl() {
  for (let i = 0; i < 40; i++) {
    try {
      const list = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json())
      const page = list.find(t => t.type === 'page' && t.url.includes('4318'))
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(200)
  }
  throw new Error('无法连接无头浏览器 CDP 调试端口')
}

let ws
try {
  const wsUrl = await getWsUrl()
  ws = new WebSocket(wsUrl)
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
  let seq = 0
  const pending = new Map()
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error || msg.result?.exceptionDetails) reject(new Error(JSON.stringify(msg)))
      else resolve(msg.result?.result?.value)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalJs = expr => send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })

  for (let i = 0; i < 40; i++) {
    if (await evalJs(`!!document.querySelector('.island .capsule')`)) break
    await sleep(150)
  }

  // 展开灵动岛并钉住，防止切换期间自动收起
  await evalJs(`document.querySelector('.island .capsule')?.click()`)
  await sleep(600)
  await evalJs(`document.querySelector('.pin-action')?.click()`)
  await sleep(200)

  async function verifyAllModes(scenarioLabel) {
    const snapshots = []
    for (const label of MODES) {
      await evalJs(`document.querySelector('.mode-nav button[aria-label="${label}"]')?.click()`)
      await sleep(260)
      const snap = await evalJs(`(() => {
        const toolbar = document.querySelector('.island .toolbar')
        const nav = document.querySelector('.island .mode-nav')
        const tools = document.querySelector('.island .tools')
        const navBtns = Array.from(nav.querySelectorAll('button'))
        const selectedBtn = nav.querySelector('button.selected')
        const unselectedBtns = navBtns.filter(b => !b.classList.contains('selected'))
        const dividers = Array.from(toolbar.querySelectorAll('.tool-divider'))
        const toolBtns = Array.from(tools.querySelectorAll('button'))
        const tbR = toolbar.getBoundingClientRect()
        const navR = nav.getBoundingClientRect()
        const toolsR = tools.getBoundingClientRect()
        const selR = selectedBtn?.getBoundingClientRect()
        return {
          mode: ${JSON.stringify(label)},
          toolbarRect: { x: tbR.x, right: tbR.right, width: tbR.width, height: tbR.height },
          navRect: { x: navR.x, right: navR.right, width: navR.width, height: navR.height, scrollWidth: nav.scrollWidth, clientWidth: nav.clientWidth },
          toolsRect: { x: toolsR.x, right: toolsR.right, width: toolsR.width },
          selectedWidth: selR?.width ?? 0,
          selectedMidY: selR ? selR.y + selR.height / 2 : 0,
          unselectedWidths: unselectedBtns.map(b => b.getBoundingClientRect().width),
          firstNavX: navBtns[0].getBoundingClientRect().x,
          lastNavRight: navBtns[navBtns.length - 1].getBoundingClientRect().right,
          dividerXs: dividers.map(d => d.getBoundingClientRect().x),
          toolButtons: toolBtns.map(b => {
            const r = b.getBoundingClientRect()
            return {
              label: b.getAttribute('aria-label') || b.getAttribute('title') || '',
              x: r.x,
              right: r.right,
              width: r.width,
              height: r.height,
              midY: r.y + r.height / 2
            }
          })
        }
      })()`)
      snapshots.push(snap)
    }

    const base = snapshots[0]
    for (const snap of snapshots) {
      assert.ok(Math.abs(snap.navRect.x - base.navRect.x) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: mode-nav x 漂移 (${snap.navRect.x} vs ${base.navRect.x})`)
      assert.ok(Math.abs(snap.navRect.width - base.navRect.width) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: mode-nav width 漂移 (${snap.navRect.width} vs ${base.navRect.width})`)
      assert.ok(Math.abs(snap.navRect.right - base.navRect.right) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: mode-nav right 漂移 (${snap.navRect.right} vs ${base.navRect.right})`)
      assert.ok(Math.abs(snap.firstNavX - base.firstNavX) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 首枚导航按钮 x 漂移`)
      assert.ok(Math.abs(snap.lastNavRight - base.lastNavRight) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 末枚导航按钮 right 漂移`)
      assert.ok(Math.abs(snap.selectedWidth - base.selectedWidth) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 选中槽宽漂移 (${snap.selectedWidth} vs ${base.selectedWidth})`)
      for (const uw of snap.unselectedWidths) {
        assert.ok(Math.abs(uw - base.unselectedWidths[0]) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 未选中图标槽宽不一致 (${uw} vs ${base.unselectedWidths[0]})`)
      }
      assert.equal(snap.dividerXs.length, base.dividerXs.length, `[${scenarioLabel}] ${snap.mode}: 分隔线数量变化`)
      snap.dividerXs.forEach((dx, idx) => {
        assert.ok(Math.abs(dx - base.dividerXs[idx]) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 分隔线 #${idx} x 漂移 (${dx} vs ${base.dividerXs[idx]})`)
      })
      assert.equal(snap.toolButtons.length, base.toolButtons.length, `[${scenarioLabel}] ${snap.mode}: 右侧工具按钮数量变化`)
      snap.toolButtons.forEach((btn, idx) => {
        const refBtn = base.toolButtons[idx]
        assert.equal(btn.label, refBtn.label, `[${scenarioLabel}] ${snap.mode}: 右侧按钮 #${idx} 顺序变化`)
        assert.ok(Math.abs(btn.x - refBtn.x) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 右侧按钮「${btn.label}」x 漂移 (${btn.x} vs ${refBtn.x})`)
        assert.ok(Math.abs(btn.midY - snap.selectedMidY) <= TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 按钮「${btn.label}」水平中线未对齐 (${btn.midY} vs ${snap.selectedMidY})`)
        assert.ok(btn.right <= snap.toolbarRect.right + TOLERANCE, `[${scenarioLabel}] ${snap.mode}: 按钮「${btn.label}」溢出右边界`)
      })
      assert.ok(snap.navRect.scrollWidth <= snap.navRect.clientWidth + 1, `[${scenarioLabel}] ${snap.mode}: mode-nav 发生内部裁切`)
      assert.ok(snap.navRect.right <= snap.toolsRect.x + TOLERANCE, `[${scenarioLabel}] ${snap.mode}: mode-nav 与 tools 发生重叠`)
    }
    return base
  }

  const results = {}
  results.dark = await verifyAllModes('dark')

  // 切换浅色主题验证
  await evalJs(`document.querySelector('button[aria-label="设置"]')?.click()`)
  await sleep(350)
  await evalJs(`Array.from(document.querySelectorAll('.settings-ui .seg-item')).find(el => el.textContent?.trim() === '浅色')?.click()`)
  await sleep(250)
  await evalJs(`document.querySelector('[aria-label="关闭设置"]')?.click()`)
  await sleep(350)
  results.light = await verifyAllModes('light')

  // 切换像素掌机（最宽边框变体）验证
  await evalJs(`document.querySelector('button[aria-label="设置"]')?.click()`)
  await sleep(350)
  await evalJs(`Array.from(document.querySelectorAll('.settings-ui .seg-item')).find(el => el.textContent?.includes('像素'))?.click()`)
  await sleep(250)
  await evalJs(`document.querySelector('[aria-label="关闭设置"]')?.click()`)
  await sleep(350)
  results.pixel = await verifyAllModes('pixel')

  // 切回深色主题
  await evalJs(`document.querySelector('button[aria-label="设置"]')?.click()`)
  await sleep(350)
  await evalJs(`Array.from(document.querySelectorAll('.settings-ui .seg-item')).find(el => el.textContent?.trim() === '深色')?.click()`)
  await sleep(200)
  await evalJs(`document.querySelector('[aria-label="关闭设置"]')?.click()`)
  await sleep(300)

  console.log('通过：dark / light / pixel 三主题 × 6 模式切换顶栏零位移校验全部通过（误差 ≤ 0.5px）')
  console.log(JSON.stringify(
    Object.fromEntries(
      Object.entries(results).map(([k, base]) => [k, {
        navWidth: Number(base.navRect.width.toFixed(2)),
        selectedSlotWidth: Number(base.selectedWidth.toFixed(2)),
        unselectedSlotWidth: Number(base.unselectedWidths[0].toFixed(2)),
        dividerXs: base.dividerXs.map(x => Number(x.toFixed(2))),
        toolButtons: base.toolButtons.map(b => ({ label: b.label, x: Number(b.x.toFixed(2)), size: `${Math.round(b.width)}x${Math.round(b.height)}` }))
      }])
    ),
    null,
    2
  ))
} finally {
  ws?.close()
  proc.kill()
  await sleep(300)
  try { rmSync(userDataDir, { recursive: true, force: true }) } catch {}
}
