/**
 * 探针 console：控制台页改版（脚本安静列表 + 任务侧板 + 端口哨兵安静列表）。
 *
 * 断言：
 * - 脚本行 .script-list .quiet-row[data-quiet-row]：dense 44px，首屏 ≥ 4 行完整可见，其余可滚动到达；正式远程行带 data-env="remote"；
 * - 单击行主体只选中，不调用 start_pack_task；Enter 才运行；正式远程云打包 Enter 先打开确认侧板（计数仍为 0）；
 * - 运行中：该行 data-run-stage="running"，行内进度发丝线 + 行尾读数；其它行「运行」禁用；任务侧板含 4 步流水线、
 *   role="progressbar"、role="log"；云打包「停止」第一次只进入确认（cancel 计数 0），再点才停止；
 * - 端口行 .port-list .quiet-row：mini 32px，每页 ≥ 7 行（改版前 36px 行约 8 行，允许 -1）；受保护行无结束按钮；
 *   行尾 ··· 里的「结束进程」「删除」都要点两次才执行；端口侧板的结束按钮仍为长按，减弱动效下短按不得触发；
 * - 页头只留页签 / 一个主入口 / 本页 ···：重新检测、自动装机、打包配置、端口范围、刷新都在 ··· 里；页脚与页码条不再出现；
 * - 页面内无独立 toast 节点；75% / 100% / 125% 缩放下行尾读数、主动作不截断，面板无横向溢出。
 * 截图（极简石墨深色）：有数据 / 空 / 加载 / 错误 / 运行中侧板 / 完成 / 出错 / 确认 / 编辑 / 端口列表 / 端口侧板 / 端口空。
 *
 * 注册：在 uiProbes.mjs 顶部加 import { runProbeConsole } from './uiProbeConsole.mjs'，
 *   ALL_PROBES 追加 { key: 'console', title: '控制台页改版', run: runProbeConsole }
 */
import { openMockWindow, waitRafs, makeIssue, saveShot, getIslandClip, clickIslandNav } from './uiProbes.mjs'

const PANEL = '.pack-console'
const SCRIPT_ROW = '.script-list .quiet-row[data-quiet-row]'
const PORT_ROW = '.port-list .quiet-row[data-quiet-row]'
const SHEET = 'section.quiet-pv'
const MENU = '[data-dhl-part="clip-more-menu"]'
const SCALES = [75, 100, 125]

/** 页内接管控制台相关 IPC：计数、任务态推送、可切换的脚本清单返回方式 */
function installPackStub() {
  const internals = window.__TAURI_INTERNALS__
  if (!internals || internals.__packStub) return
  const raw = internals.invoke.bind(internals)
  const S = {
    counts: {},
    scriptsMode: 'ok',
    scriptsOverride: null,
    scripts: [],
    task: null,
    log: []
  }
  window.__PACK_STUB__ = S
  const emitTask = () => setTimeout(() => window.__TAURI_MOCK__.emit('task-state', JSON.parse(JSON.stringify(S.task))), 20)
  S.pushTask = (patch) => {
    S.task = { ...S.task, ...patch }
    emitTask()
  }
  internals.invoke = async (cmd, args = {}) => {
    S.counts[cmd] = (S.counts[cmd] || 0) + 1
    if (cmd === 'list_pack_scripts') {
      if (S.scriptsMode === 'hang') return new Promise(() => {})
      if (S.scriptsMode === 'error') throw new Error('脚本清单读取失败：pack_scripts.json 被其它进程占用')
      const list = S.scriptsOverride ?? (await raw(cmd, args))
      S.scripts = list
      return JSON.parse(JSON.stringify(list))
    }
    if (cmd === 'start_pack_task') {
      const pool = S.scripts && S.scripts.length ? S.scripts : await raw('list_pack_scripts', {})
      const sc = (pool || []).find((s) => s.id === args.id) || { id: args.id, name: '任务', env: 'local', kind: 'command' }
      S.task = {
        stage: 'running',
        scriptId: sc.id,
        name: sc.name,
        env: sc.env,
        kind: sc.kind,
        message: sc.kind === 'pack' ? '上传代码到云端' : '在执行',
        detail: '',
        startedAt: Date.now() - 74_000,
        elapsedMs: 0,
        estimateSec: 180,
        apkPath: '',
        cancelable: true,
        queuePosition: null,
        queueEtaSec: null,
        queueEtaUpdatedAt: null
      }
      S.log = [
        '[12:00:01] 准备工作区…',
        '[12:00:03] 校验 manifest.json',
        '[12:00:09] 编译完成，共 214 个文件',
        '[12:00:12] 压缩产物 18.4 MB',
        '[12:00:15] 上传代码到云端（42%）'
      ]
      emitTask()
      setTimeout(() => window.__TAURI_MOCK__.emit('task-log', S.log), 40)
      return null
    }
    if (cmd === 'task_state' && S.task) return JSON.parse(JSON.stringify(S.task))
    if (cmd === 'task_log' && S.task) return S.log.slice()
    if (cmd === 'cancel_pack_task') {
      if (S.task) S.pushTask({ stage: 'cancelled', elapsedMs: 80_000, message: '已取消' })
      return null
    }
    if (cmd === 'kill_port_process') return '已结束进程'
    if (cmd === 'save_pack_script') {
      const pool = (S.scripts && S.scripts.length ? S.scripts : await raw('list_pack_scripts', {})).slice()
      const next = JSON.parse(JSON.stringify(args.script || {}))
      const idx = pool.findIndex((s) => s.id === next.id)
      if (idx >= 0) pool[idx] = next
      else pool.push({ ...next, id: next.id || `sc-mock-${Date.now()}` })
      S.scripts = pool
      S.scriptsOverride = pool
      return JSON.parse(JSON.stringify(pool))
    }
    if (cmd === 'delete_pack_script') {
      const pool = (S.scripts && S.scripts.length ? S.scripts : await raw('list_pack_scripts', {})).filter((s) => s.id !== args.id)
      S.scripts = pool
      S.scriptsOverride = pool
      return JSON.parse(JSON.stringify(pool))
    }
    if (cmd === 'copy_island_text' || cmd === 'open_external_url' || cmd === 'install_pack_apk') {
      if (cmd === 'install_pack_apk') return { device: 'Pixel_8_API_35', reversedPort: 11034, adb: await raw('adb_status', {}) }
      return null
    }
    return raw(cmd, args)
  }
  internals.__packStub = true
}

async function settle(page, ms = 260) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 3)
}

async function counts(page) {
  return page.evaluate(() => ({ ...(window.__PACK_STUB__?.counts || {}) }))
}

async function remount(page) {
  await clickIslandNav(page, 'clipboard')
  await settle(page, 300)
  await clickIslandNav(page, 'pack')
  await page.waitForSelector(PANEL, { timeout: 6000 })
  await settle(page, 500)
}

async function measure(page, rowSel, listSel) {
  return page.evaluate(
    ({ rowSel, listSel, panelSel, sheetSel }) => {
      const panel = document.querySelector(panelSel)
      const list = document.querySelector(listSel)
      const lr = list?.getBoundingClientRect()
      const sheet = document.querySelector(sheetSel)
      const sr = sheet?.getBoundingClientRect()
      const pr = panel?.getBoundingClientRect()
      const clipped = []
      for (const el of Array.from(document.querySelectorAll(`${rowSel} :is(.quiet-row-t, .pack-run-time, .quiet-row-go, .quiet-row-time)`))) {
        const r = el.getBoundingClientRect()
        if (r.width === 0) continue
        if (el.matches('.pack-run-time, .quiet-row-go') && el.scrollWidth > el.clientWidth + 1) {
          clipped.push(`${el.className.split(' ')[0]}「${el.textContent?.trim()}」${el.scrollWidth}>${el.clientWidth}`)
        }
      }
      return {
        rows: Array.from(document.querySelectorAll(rowSel)).map((r) => {
          const b = r.getBoundingClientRect()
          return {
            h: b.height,
            top: b.top,
            bottom: b.bottom,
            left: b.left,
            right: b.right,
            index: Number(r.getAttribute('data-index')),
            selected: r.getAttribute('data-selected') === 'true',
            env: r.getAttribute('data-env'),
            kind: r.getAttribute('data-kind'),
            stage: r.getAttribute('data-run-stage'),
            protected: r.getAttribute('data-protected') === 'true',
            goDisabled: Boolean(r.querySelector('.quiet-row-go')?.disabled)
          }
        }),
        list: lr ? { top: lr.top, bottom: lr.bottom, left: lr.left, right: lr.right, scrollable: list.scrollHeight > list.clientHeight + 1, overflowY: getComputedStyle(list).overflowY } : null,
        sheet: sheet
          ? { state: sheet.getAttribute('data-state'), mode: sheet.getAttribute('data-preview-mode'), part: sheet.getAttribute('data-dhl-part'), right: sr.right, bottom: sr.bottom }
          : null,
        panel: pr ? { right: pr.right, bottom: pr.bottom, scrollW: panel.scrollWidth, clientW: panel.clientWidth } : null,
        clipped,
        toasts: document.querySelectorAll('.toast, [data-toast], .toast-stack, .dhl-toast').length
      }
    },
    { rowSel, listSel, panelSel: PANEL, sheetSel: SHEET }
  )
}

function checkRows(m, tag, { height, minRows }, issues) {
  const problems = []
  if (!m.list) problems.push('列表容器缺失')
  const visible = m.list ? m.rows.filter((r) => r.top >= m.list.top - 0.5 && r.bottom <= m.list.bottom + 0.5) : []
  if (visible.length < minRows) problems.push(`首屏仅 ${visible.length} 行完整可见 < ${minRows}`)
  if (m.list && visible.length < m.rows.length && !(m.list.scrollable && m.list.overflowY === 'auto')) {
    problems.push(`${m.rows.length - visible.length} 行在首屏外但列表不可滚动`)
  }
  for (const r of m.rows) {
    if (Math.abs(r.h - height) > 1) problems.push(`行 ${r.index} 高 ${r.h.toFixed(1)}px ≠ ${height}px`)
    if (m.list && (r.left < m.list.left - 0.5 || r.right > m.list.right + 0.5)) problems.push(`行 ${r.index} 横向越出列表`)
  }
  if (m.panel && m.panel.scrollW > m.panel.clientW + 1) problems.push(`面板横向溢出 scrollWidth=${m.panel.scrollW} > ${m.panel.clientW}`)
  if (m.clipped.length) problems.push(`截断：${m.clipped.slice(0, 3).join('；')}`)
  if (m.toasts) problems.push(`出现 ${m.toasts} 个独立 toast 节点`)
  if (problems.length) issues.push(makeIssue('console', 'L2', `console-rows-${tag}`, `[${tag}] 列表量尺不通过`, problems.slice(0, 6).join('；')))
}

async function clickRowBody(page, rowSel) {
  const box = await page.locator(`${rowSel} .quiet-row-main`).first().boundingBox()
  if (!box) return false
  await page.mouse.click(box.x + Math.min(40, box.width / 2), box.y + box.height / 2)
  return true
}

async function isIslandExpanded(page) {
  return page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded')))
}

async function focusInfo(page, withinSel = null) {
  return page.evaluate((sel) => {
    const a = document.activeElement
    const root = document.querySelector('.pack-console')
    return {
      tag: a ? a.tagName.toLowerCase() + (a.className && typeof a.className === 'string' ? '.' + a.className.split(' ').slice(0, 2).join('.') : '') : 'null',
      body: !a || a === document.body || a === document.documentElement,
      inConsole: Boolean(a && root?.contains(a)),
      inPane: Boolean(a?.closest?.('.quiet-pv-pane')),
      within: sel ? Boolean(a?.closest?.(sel)) : null
    }
  }, withinSel)
}

/** 悬停某行并打开它的 ··· 菜单 */
async function openRowMenu(page, rowSel) {
  await page.hover(`${rowSel} .quiet-row-main`, { force: true })
  await settle(page, 150)
  await page.locator(`${rowSel} .clip-more-trigger`).first().click({ timeout: 2000 })
  await settle(page, 150)
}

/** 打开页头 ··· 菜单 */
async function openPageMenu(page) {
  await page.locator(`${PANEL} .calm-head .clip-more-trigger`).click({ timeout: 2000 })
  await settle(page, 150)
}

async function menuLabels(page) {
  return page.evaluate((s) => Array.from(document.querySelectorAll(`${s} [data-clip-menu-item]`)).map((b) => (b.textContent || '').trim()), MENU)
}

async function holdOn(page, selector, ms) {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) return false
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(ms)
  await page.mouse.up()
  return true
}

export async function runProbeConsole(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const shots = []
  const errorsAll = []
  let unhandled = []

  const shot = async (page, name) => {
    const p = await saveShot(page, ctx, `CONSOLE_${name}`, await getIslandClip(page))
    if (p) shots.push(p)
    return p
  }

  const island = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: false,
    uiOverrides: { islandExpanded: true, islandPage: 'pack', islandShape: 'notch', theme: 'dark', islandReducedMotion: false }
  })
  try {
    const { page } = island
    await page.evaluate(installPackStub)
    if (!(await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL))) {
      await clickIslandNav(page, 'pack')
    }
    await page.waitForSelector(PANEL, { timeout: 6000 })
    // 先挂桩再重新挂载，保证首轮 list_pack_scripts 也经过桩
    await remount(page)
    await page.waitForSelector(SCRIPT_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 400)

    /* ---------- 脚本列表：量尺 ---------- */
    let m = await measure(page, SCRIPT_ROW, '.script-list')
    checkRows(m, 'scripts-100', { height: 44, minRows: 4 }, issues)
    if (!m.rows.some((r) => r.env === 'remote')) {
      issues.push(makeIssue('console', 'L3', 'console-remote-attr', '正式远程行缺 data-env="remote"', JSON.stringify(m.rows.map((r) => r.env))))
    }
    records.push({ check: 'scripts-100', rows: m.rows.length })
    await shot(page, '01_scripts_list')

    /* ---------- 页头 ··· 与行尾收纳 ---------- */
    await openPageMenu(page)
    const pageMenu = await menuLabels(page)
    for (const need of [/重新检测手机/, /自动装机/, /打包配置/]) {
      if (!pageMenu.some((l) => need.test(l))) issues.push(makeIssue('console', 'L2', 'console-page-menu', '脚本页 ··· 菜单缺少入口', `${need}；现有 ${pageMenu.join(' | ')}`))
    }
    await shot(page, '01b_page_menu')
    const adb0 = (await counts(page)).adb_status || 0
    await page.click(`${MENU} [data-menu-id="adb-refresh"]`)
    await settle(page, 300)
    const adb1 = (await counts(page)).adb_status || 0
    if (adb1 !== adb0 + 1) issues.push(makeIssue('console', 'L2', 'console-page-menu-adb', '「重新检测手机」没有触发检测', `${adb0} → ${adb1}`))
    const leftovers = await page.evaluate((p) => document.querySelectorAll(`${p} :is(.pack-footer, .paged-strip, .filter-pills)`).length, PANEL)
    if (leftovers) issues.push(makeIssue('console', 'L3', 'console-leftovers', '控制台仍残留页脚 / 页码条 / 筛选按钮', `×${leftovers}`))
    const trail0 = await page.evaluate((s) => document.querySelector(`${s} .quiet-row-main`)?.getBoundingClientRect().width, SCRIPT_ROW)
    await page.hover(`${SCRIPT_ROW} .quiet-row-main`, { force: true })
    await settle(page, 260)
    const trail1 = await page.evaluate((s) => {
      const r = document.querySelector(s)
      const vis = Array.from(r.querySelectorAll('.quiet-row-actions button')).filter((b) => b.getBoundingClientRect().width > 0)
      return { width: r.querySelector('.quiet-row-main').getBoundingClientRect().width, buttons: vis.map((b) => b.getAttribute('aria-label')) }
    }, SCRIPT_ROW)
    if (Math.abs(trail1.width - trail0) > 0.5) issues.push(makeIssue('console', 'L3', 'console-hover-reflow', '悬停脚本行时文字区宽度跳变', `${trail0} → ${trail1.width}`))
    if (trail1.buttons.length !== 2) issues.push(makeIssue('console', 'L3', 'console-hover-buttons', '悬停脚本行应只露主动作和 ···', trail1.buttons.join(' | ')))
    await shot(page, '01c_row_hover')
    await openRowMenu(page, SCRIPT_ROW)
    await shot(page, '01d_row_menu')
    await page.keyboard.press('Escape')
    await settle(page, 150)
    await page.mouse.move(2, 2)

    /* ---------- 单击只选中 ---------- */
    const localCmd = `${SCRIPT_ROW}[data-env="local"][data-kind="command"]`
    const before = await counts(page)
    await clickRowBody(page, localCmd)
    await settle(page, 200)
    let c = await counts(page)
    const selectedLocal = await page.evaluate((s) => document.querySelector(s)?.getAttribute('data-selected'), localCmd)
    if ((c.start_pack_task || 0) !== (before.start_pack_task || 0)) {
      issues.push(makeIssue('console', 'L1', 'console-click-runs', '单击脚本行直接启动了任务', `start_pack_task 计数 ${c.start_pack_task}`))
    }
    if (selectedLocal !== 'true') issues.push(makeIssue('console', 'L2', 'console-click-select', '单击脚本行未选中该行', `data-selected=${selectedLocal}`))

    /* ---------- 正式远程云打包：Enter 先确认 ---------- */
    const remotePack = `${SCRIPT_ROW}[data-env="remote"][data-kind="pack"]`
    await clickRowBody(page, remotePack)
    await settle(page, 150)
    await page.keyboard.press('Enter')
    await settle(page, 400)
    c = await counts(page)
    m = await measure(page, SCRIPT_ROW, '.script-list')
    if ((c.start_pack_task || 0) !== 0) {
      issues.push(makeIssue('console', 'L1', 'console-remote-noconfirm', '正式远程云打包 Enter 后未经确认就启动', `start_pack_task=${c.start_pack_task}`))
    }
    if (!m.sheet || m.sheet.part !== 'console-script-preview' || m.sheet.state !== 'open') {
      issues.push(makeIssue('console', 'L1', 'console-remote-sheet', '正式远程云打包 Enter 后未打开确认侧板', JSON.stringify(m.sheet)))
    }
    await shot(page, '02_remote_confirm_sheet')
    // 阻断 2 + 3 + 4：侧板外按钮不劫持、正文按键不误触发、顶栏 Esc 先关侧板不收岛、收起预览焦点回列表
    const selBeforeRemote = await page.evaluate(() => document.querySelector('.script-list .quiet-row[data-selected="true"]')?.getAttribute('data-script-id'))
    await page.locator(`${SHEET} .pack-pv-actions button`).filter({ hasText: '编辑' }).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 180)
    const selAfterBtnArrow = await page.evaluate(() => document.querySelector('.script-list .quiet-row[data-selected="true"]')?.getAttribute('data-script-id'))
    if (selAfterBtnArrow !== selBeforeRemote) {
      issues.push(makeIssue('console', 'L1', 'console-sheet-btn-arrow', '脚本侧板按钮上按 ↓ 切走了当前脚本', `${selBeforeRemote} → ${selAfterBtnArrow}`))
    }
    const startBeforeSheetKey = (await counts(page)).start_pack_task || 0
    await page.locator(`${SHEET} .pack-pv-head`).click()
    await page.keyboard.press(' ')
    await settle(page, 180)
    await page.keyboard.press('Enter')
    await settle(page, 200)
    const startAfterSheetKey = (await counts(page)).start_pack_task || 0
    if (startAfterSheetKey !== startBeforeSheetKey) {
      issues.push(makeIssue('console', 'L1', 'console-sheet-body-enter', '脚本侧板正文按 Enter 误启动任务', `${startBeforeSheetKey} → ${startAfterSheetKey}`))
    }
    if (!(await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-state="open"]'))))) {
      issues.push(makeIssue('console', 'L1', 'console-sheet-body-space', '脚本侧板正文按 Space 误关侧板', ''))
      await clickRowBody(page, remotePack)
      await settle(page, 150)
      await page.keyboard.press('Enter')
      await settle(page, 300)
    }
    await page.locator(`${PANEL} [role="tab"]`).filter({ hasText: '脚本任务' }).focus()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    if (!(await isIslandExpanded(page))) {
      issues.push(makeIssue('console', 'L1', 'console-sheet-head-esc-collapse', '脚本侧板打开时在页签按 Esc 收起了灵动岛', ''))
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 400)
    }
    if (await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-state="open"]')))) {
      issues.push(makeIssue('console', 'L1', 'console-sheet-head-esc', '脚本侧板打开时在页签按 Esc 未先关侧板', ''))
      await page.keyboard.press('Escape')
      await settle(page, 250)
    }
    // 重开侧板点「收起预览」：焦点回 .script-list，紧接 ↓ 可用
    await clickRowBody(page, remotePack)
    await settle(page, 120)
    await page.keyboard.press(' ')
    await settle(page, 350)
    await page.locator(`${SHEET} .quiet-pv-back, ${SHEET} button[aria-label="收起预览"]`).first().click()
    await settle(page, 350)
    let fi = await focusInfo(page, '.script-list')
    if (fi.body || !fi.within) issues.push(makeIssue('console', 'L1', 'console-sheet-close-focus', '收起脚本侧板后焦点未回到脚本列表', JSON.stringify(fi)))
    const selBeforeDown = await page.evaluate(() => document.querySelector('.script-list .quiet-row[data-selected="true"]')?.getAttribute('data-index'))
    await page.keyboard.press('ArrowDown')
    await settle(page, 180)
    const selAfterDown = await page.evaluate(() => document.querySelector('.script-list .quiet-row[data-selected="true"]')?.getAttribute('data-index'))
    if (selBeforeDown === selAfterDown) issues.push(makeIssue('console', 'L2', 'console-sheet-close-arrow', '收起脚本侧板后 ↓ 未移动选中行', `${selBeforeDown} → ${selAfterDown}`))

    /* ---------- 编辑侧板（覆盖式） + 阻断 2/4 ---------- */
    await page.click(`${PANEL} button.add-script`)
    await settle(page, 400)
    m = await measure(page, SCRIPT_ROW, '.script-list')
    if (!m.sheet || m.sheet.part !== 'console-script-editor' || m.sheet.mode !== 'overlay') {
      issues.push(makeIssue('console', 'L2', 'console-editor', '新增脚本未以覆盖式侧板打开', JSON.stringify(m.sheet)))
    }
    const scriptInert = await page.evaluate(() => Boolean(document.querySelector('.script-list')?.closest('[inert]')))
    if (!scriptInert) issues.push(makeIssue('console', 'L1', 'console-editor-inert', '编辑侧板打开时底层脚本列表未设 inert', ''))
    await shot(page, '03_editor_new')
    await page.locator(`${PANEL} [role="tab"]`).filter({ hasText: '脚本任务' }).focus()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    if (!(await isIslandExpanded(page))) {
      issues.push(makeIssue('console', 'L1', 'console-editor-head-esc-collapse', '编辑侧板打开时在页签按 Esc 收起了灵动岛', ''))
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 400)
    }
    if (await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-state="open"]')))) {
      issues.push(makeIssue('console', 'L1', 'console-editor-head-esc', '编辑侧板打开时在页签按 Esc 未关闭编辑侧板', ''))
    }
    // 编辑现有脚本：长按删除蓄力中按 Esc 不关侧板、不删脚本；保存后焦点交还 .script-list
    await clickRowBody(page, localCmd)
    await settle(page, 120)
    await page.keyboard.press(' ')
    await settle(page, 300)
    await page.locator(`${SHEET} .pack-pv-actions button`).filter({ hasText: '编辑' }).click()
    await settle(page, 350)
    const delBeforeHoldEsc = (await counts(page)).delete_pack_script || 0
    await page.locator(`${SHEET} .script-delete-sheet`).focus()
    await page.keyboard.down('Space')
    await page.waitForTimeout(120)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(120)
    await page.keyboard.up('Space')
    await settle(page, 250)
    const delAfterHoldEsc = (await counts(page)).delete_pack_script || 0
    const editorStillOpen = await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-dhl-part="console-script-editor"][data-state="open"]')))
    if (!editorStillOpen) issues.push(makeIssue('console', 'L1', 'console-hold-esc-close', '编辑侧板长按删除蓄力中按 Esc 连带关闭了侧板', ''))
    if (delAfterHoldEsc !== delBeforeHoldEsc) issues.push(makeIssue('console', 'L1', 'console-hold-esc-del', '编辑侧板长按删除蓄力中按 Esc 触发了删除', `${delBeforeHoldEsc} → ${delAfterHoldEsc}`))
    if (!(await isIslandExpanded(page))) {
      issues.push(makeIssue('console', 'L1', 'console-hold-esc-collapse', '长按删除蓄力中按 Esc 收起了灵动岛', ''))
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 400)
    }
    if (editorStillOpen) {
      await page.click(`${SHEET} .quiet-primary`)
      await settle(page, 350)
      const pvStillOpen = await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-state="open"]')))
      fi = await focusInfo(page, '.script-list')
      if (pvStillOpen) {
        if (fi.body || !fi.inConsole) {
          issues.push(makeIssue('console', 'L1', 'console-save-focus', '保存脚本回到详情侧板后焦点丢失', JSON.stringify(fi)))
        }
        await page.keyboard.press('Escape')
        await settle(page, 300)
        fi = await focusInfo(page, '.script-list')
      }
      if (fi.body || !fi.within) {
        issues.push(makeIssue('console', 'L1', 'console-save-focus', '保存脚本并关掉侧板后焦点未回到脚本列表', JSON.stringify(fi)))
      }
    }
    records.push({ check: 'scripts-focus-esc', fi })

    /* ---------- Enter 运行本地短命令 ---------- */
    await clickRowBody(page, localCmd)
    await settle(page, 120)
    await page.keyboard.press('Enter')
    await settle(page, 700)
    c = await counts(page)
    if ((c.start_pack_task || 0) !== 1) {
      issues.push(makeIssue('console', 'L1', 'console-enter-run', 'Enter 未启动本地短命令（或启动多次）', `start_pack_task=${c.start_pack_task}`))
    }
    m = await measure(page, SCRIPT_ROW, '.script-list')
    const runRow = m.rows.find((r) => r.stage === 'running')
    if (!runRow) issues.push(makeIssue('console', 'L1', 'console-run-row', '运行中脚本行缺 data-run-stage="running"', JSON.stringify(m.rows.map((r) => r.stage))))
    const othersEnabled = m.rows.filter((r) => r.stage !== 'running' && !r.goDisabled)
    if (othersEnabled.length) issues.push(makeIssue('console', 'L2', 'console-run-disable', '运行中其它行「运行」未禁用', `${othersEnabled.length} 行仍可运行`))
    const runDom = await page.evaluate(() => ({
      line: Boolean(document.querySelector('.script-list .quiet-row[data-run-stage="running"] .pack-run-line')),
      readout: document.querySelector('.script-list .quiet-row[data-run-stage="running"] .pack-run-time')?.textContent?.trim() ?? '',
      progress: Boolean(document.querySelector('section.quiet-pv [role="progressbar"]')),
      log: Boolean(document.querySelector('section.quiet-pv [role="log"]')),
      part: document.querySelector('section.quiet-pv')?.getAttribute('data-dhl-part')
    }))
    if (!runDom.line) issues.push(makeIssue('console', 'L2', 'console-run-inline', '运行中行缺进度发丝线', JSON.stringify(runDom)))
    // 侧板收起后（整宽列表）行尾常驻读数 + 停止
    await page.keyboard.press('Escape')
    await settle(page, 400)
    const fullRow = await page.evaluate(() => {
      const rt = document.querySelector('.script-list .quiet-row[data-run-stage="running"] .pack-run-time')
      const rr = rt?.getBoundingClientRect()
      return {
        readout: rt?.textContent?.trim() ?? '',
        width: rr ? rr.width : 0,
        stop: Boolean(document.querySelector('.script-list .quiet-row[data-run-stage="running"] .pack-row-stop'))
      }
    })
    if (!fullRow.readout || !fullRow.stop) issues.push(makeIssue('console', 'L2', 'console-run-trail', '运行中行尾缺读数或停止按钮', JSON.stringify(fullRow)))
    if (fullRow.width < 91.5) issues.push(makeIssue('console', 'L2', 'console-run-time-minw', '运行中读数最小宽不足 92px', JSON.stringify(fullRow)))
    await shot(page, '04b_running_row_full')
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await settle(page, 400)
      const rm = await measure(page, SCRIPT_ROW, '.script-list')
      if (rm.clipped.length || (rm.panel && rm.panel.scrollW > rm.panel.clientW + 1)) {
        issues.push(makeIssue('console', 'L2', `console-running-scale-${scale}`, `[${scale}%] 运行态读数截断或面板溢出`, JSON.stringify({ clipped: rm.clipped, panel: rm.panel })))
      }
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    await settle(page, 350)
    await page.locator('.script-list').focus()
    await page.keyboard.press(' ')
    await settle(page, 400)
    if (runDom.part !== 'console-task-preview' || !runDom.progress || !runDom.log) {
      issues.push(makeIssue('console', 'L2', 'console-task-sheet', '任务开始后未自动打开任务侧板（进度条 / 日志）', JSON.stringify(runDom)))
    }
    await shot(page, '04_running_command')

    // 短命令停止：单击即停
    await page.click(`${SHEET} .quiet-primary`)
    await settle(page, 400)
    c = await counts(page)
    if ((c.cancel_pack_task || 0) !== 1) issues.push(makeIssue('console', 'L2', 'console-stop-command', '短命令「停止」未单击即停', `cancel=${c.cancel_pack_task}`))
    await shot(page, '05_cancelled_result')
    await page.keyboard.press('Escape')
    await settle(page, 300)

    /* ---------- 云打包：流水线 + 二次确认停止 ---------- */
    const localPack = `${SCRIPT_ROW}[data-env="local"][data-kind="pack"]`
    await clickRowBody(page, localPack)
    await settle(page, 120)
    await page.keyboard.press('Enter')
    await settle(page, 700)
    const steps = await page.evaluate(() => document.querySelectorAll('section.quiet-pv .pack-steps > li').length)
    if (steps !== 4) issues.push(makeIssue('console', 'L2', 'console-steps', '云打包任务侧板流水线不是 4 步', `steps=${steps}`))
    // 建议 9：100% 分栏窄宽下 4 步流水线无重叠、不横向溢出
    const stepGeom = await page.evaluate(() => {
      const box = document.querySelector('section.quiet-pv .pack-steps')
      if (!box) return null
      const items = Array.from(box.children).map((el) => {
        const r = el.getBoundingClientRect()
        return { text: (el.textContent || '').trim(), left: r.left, right: r.right }
      })
      const overlaps = []
      for (let i = 1; i < items.length; i += 1) {
        if (items[i - 1].right > items[i].left + 0.5) overlaps.push(`${items[i - 1].text}/${items[i].text}`)
      }
      return { overflowX: box.scrollWidth - box.clientWidth, overlaps, items }
    })
    records.push({ check: 'pack-steps-100', stepGeom })
    if (!stepGeom || stepGeom.overlaps.length || stepGeom.overflowX > 1) {
      issues.push(makeIssue('console', 'L2', 'console-steps-overlap', '云打包 4 步流水线在分栏窄宽下重叠或溢出', JSON.stringify(stepGeom)))
    }
    await shot(page, '06_running_pack')
    const cancelBefore = (await counts(page)).cancel_pack_task || 0
    await page.click(`${SHEET} .quiet-primary`)
    await settle(page, 200)
    const armed = await page.evaluate(() => ({
      label: document.querySelector('section.quiet-pv .quiet-primary')?.textContent?.trim(),
      attr: document.querySelector('section.quiet-pv')?.getAttribute('data-stop-armed')
    }))
    c = await counts(page)
    if ((c.cancel_pack_task || 0) !== cancelBefore || armed.attr !== 'true') {
      issues.push(makeIssue('console', 'L1', 'console-stop-confirm', '云打包第一次点「停止」就停止了（应先进入二次确认）', JSON.stringify({ cancel: c.cancel_pack_task, armed })))
    }
    await shot(page, '07_stop_armed')
    // 建议 10：超过 3s 未再点自动复位，随后再连点两次确实调用 cancel_pack_task
    await page.waitForTimeout(3250)
    const unarmed = await page.evaluate(() => document.querySelector('section.quiet-pv')?.getAttribute('data-stop-armed'))
    if (unarmed === 'true') issues.push(makeIssue('console', 'L2', 'console-stop-reset', '云打包停止二次确认超时 3s 后未自动复位', unarmed))
    await page.click(`${SHEET} .quiet-primary`)
    await settle(page, 120)
    await page.click(`${SHEET} .quiet-primary`)
    await settle(page, 350)
    const cancelAfter2 = (await counts(page)).cancel_pack_task || 0
    if (cancelAfter2 !== cancelBefore + 1) {
      issues.push(makeIssue('console', 'L1', 'console-stop-second-click', '云打包 3s 内第二次点「停止」未调用 cancel_pack_task', `${cancelBefore} → ${cancelAfter2}`))
    }
    // 重新启动一次云打包，继续验证 error / done / split 缩放
    await page.keyboard.press('Escape')
    await settle(page, 260)
    await clickRowBody(page, localPack)
    await settle(page, 120)
    await page.keyboard.press('Enter')
    await settle(page, 700)
    // 出错态：失败步骤高亮
    await page.evaluate(() => window.__PACK_STUB__.pushTask({ stage: 'error', message: '云端打包失败', detail: '签名证书过期', elapsedMs: 96_000 }))
    await settle(page, 400)
    const errStep = await page.evaluate(() => document.querySelectorAll('section.quiet-pv .pack-step[data-state="error"]').length)
    if (errStep !== 1) issues.push(makeIssue('console', 'L2', 'console-step-error', '出错时没有唯一的失败步骤高亮', `error steps=${errStep}`))
    await shot(page, '08_pack_error')
    // 完成态：装到手机
    await page.evaluate(() => window.__PACK_STUB__.pushTask({ stage: 'done', message: '打包完成', detail: '', elapsedMs: 182_000, apkPath: 'D:\\work\\mobile\\dist\\demo-1.4.2.apk' }))
    await settle(page, 400)
    const donePrimary = await page.evaluate(() => document.querySelector('section.quiet-pv .quiet-primary')?.textContent?.trim())
    if (!/装到手机/.test(donePrimary || '')) issues.push(makeIssue('console', 'L2', 'console-done-install', '完成且有 APK 时侧板主动作不是「装到手机」', `primary=${donePrimary}`))
    await shot(page, '09_pack_done')

    /* ---------- 缩放梯度：脚本列表（完成态 + 侧板分栏） ---------- */
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await settle(page, 500)
      m = await measure(page, SCRIPT_ROW, '.script-list')
      checkRows(m, `scripts-split-${scale}`, { height: 44, minRows: 3 }, issues)
      if (m.sheet && m.panel && (m.sheet.right > m.panel.right + 0.5 || m.sheet.bottom > m.panel.bottom + 0.5)) {
        issues.push(makeIssue('console', 'L2', `console-sheet-bounds-${scale}`, `[${scale}%] 侧板越出面板`, JSON.stringify(m.sheet)))
      }
      await shot(page, `10_scripts_split_${scale}`)
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    await page.keyboard.press('Escape')
    await settle(page, 400)

    /* ---------- 空 / 加载 / 错误 ---------- */
    await page.evaluate(() => {
      window.__PACK_STUB__.task = null
      window.__PACK_STUB__.scriptsOverride = []
    })
    await remount(page)
    const emptyOk = await page.evaluate(() => document.querySelector('.pack-console [data-dhl-part="console-empty"]')?.textContent || '')
    if (!/暂无脚本/.test(emptyOk)) issues.push(makeIssue('console', 'L2', 'console-empty', '0 条脚本时未显示空状态', emptyOk))
    await shot(page, '11_scripts_empty')
    await page.evaluate(() => {
      window.__PACK_STUB__.scriptsOverride = null
      window.__PACK_STUB__.scriptsMode = 'hang'
    })
    await remount(page)
    await shot(page, '12_scripts_loading')
    await page.evaluate(() => {
      window.__PACK_STUB__.scriptsMode = 'error'
    })
    await remount(page)
    const errLine = await page.evaluate(() => document.querySelector('.pack-console .pack-inline-status')?.textContent || '')
    if (!/读取失败/.test(errLine)) issues.push(makeIssue('console', 'L2', 'console-load-error', '脚本清单读取失败时面板内无错误提示', errLine))
    await shot(page, '13_scripts_error')
    await page.evaluate(() => {
      window.__PACK_STUB__.scriptsMode = 'ok'
    })
    await remount(page)

    /* ---------- 端口哨兵 ---------- */
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.pack-console [role="tab"]')).find((b) => /端口/.test(b.textContent || ''))?.click()
    })
    await page.waitForSelector(PORT_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 400)
    // ··· 菜单切到「全部端口」看满载
    await openPageMenu(page)
    const portMenu = await menuLabels(page)
    if (!portMenu.some((l) => /刷新列表/.test(l))) issues.push(makeIssue('console', 'L2', 'console-port-menu', '端口页 ··· 菜单缺少「刷新列表」', portMenu.join(' | ')))
    await page.click(`${MENU} [data-menu-id="scope:all"]`, { timeout: 2000 })
    await settle(page, 1000)
    m = await measure(page, PORT_ROW, '.port-list')
    checkRows(m, 'ports-100', { height: 32, minRows: 7 }, issues)
    const protectedRow = `${PORT_ROW}[data-protected="true"]`
    if (await page.locator(protectedRow).count()) {
      await page.locator(protectedRow).first().scrollIntoViewIfNeeded()
      await openRowMenu(page, protectedRow)
      const protectedMenu = await menuLabels(page)
      if (!protectedMenu.length || protectedMenu.some((l) => /结束/.test(l))) {
        issues.push(makeIssue('console', 'L1', 'console-protected-kill', '受保护端口行的菜单里仍能结束进程', protectedMenu.join(' | ') || '菜单未打开'))
      }
      await page.keyboard.press('Escape')
      await settle(page, 150)
      await page.evaluate(() => { document.querySelector('.port-list').scrollTop = 0 })
    } else {
      issues.push(makeIssue('console', 'L2', 'console-protected-missing', '全部端口里没有受保护行，无法核对保护逻辑', ''))
    }
    await shot(page, '14_ports_all')

    const killRow = `${PORT_ROW}:not([data-protected="true"])`
    await page.hover(`${killRow} .quiet-row-main`, { force: true })
    await settle(page, 150)
    // 建议 8：悬停非受保护端口行时，mini 行高仍须保持 32px（不被 28px 按钮撑高 4px）
    const hoverRowH = await page.locator(killRow).first().evaluate((el) => el.getBoundingClientRect().height)
    if (Math.abs(hoverRowH - 32) > 1) {
      issues.push(makeIssue('console', 'L2', 'console-port-hover-height', '悬停端口行后行高跳变（超过 32px）', `height=${hoverRowH}`))
    }
    const k0 = (await counts(page)).kill_port_process || 0
    await openRowMenu(page, killRow)
    await page.click(`${MENU} [data-menu-id="kill"]`, { timeout: 2000 })
    await settle(page, 200)
    let k1 = (await counts(page)).kill_port_process || 0
    const killArmed = await page.evaluate((s) => document.querySelector(`${s} [data-menu-id="kill"]`)?.getAttribute('data-armed'), MENU)
    if (k1 !== k0 || killArmed !== 'true') issues.push(makeIssue('console', 'L1', 'console-kill-short', '「结束进程」点一次就执行了（应先要求再点一次）', `kill=${k1 - k0}，armed=${killArmed}`))
    await page.click(`${MENU} [data-menu-id="kill"]`, { timeout: 2000 })
    await settle(page, 500)
    k1 = (await counts(page)).kill_port_process || 0
    if (k1 !== k0 + 1) issues.push(makeIssue('console', 'L2', 'console-kill-long', '再点一次确认后未结束进程（或调用多次）', `kill=${k1 - k0}`))
    const fiKill = await focusInfo(page)
    if (fiKill.body || !fiKill.inConsole) issues.push(makeIssue('console', 'L1', 'console-kill-focus', '结束进程后焦点掉到 body', JSON.stringify(fiKill)))
    await shot(page, '15_ports_killed_status')

    // 空格开端口详情
    await clickRowBody(page, PORT_ROW)
    await settle(page, 150)
    await page.keyboard.press(' ')
    await settle(page, 400)
    m = await measure(page, PORT_ROW, '.port-list')
    if (!m.sheet || m.sheet.part !== 'port-preview' || m.sheet.state !== 'open') {
      issues.push(makeIssue('console', 'L2', 'console-port-sheet', '空格未打开端口详情侧板', JSON.stringify(m.sheet)))
    }
    await shot(page, '16_port_preview')
    // 阻断 2 + 3 + 4：端口侧板按钮与正文按键不进列表导航、顶栏 Esc 不收岛、收起预览焦点回列表
    const portBeforeArrow = await page.evaluate(() => document.querySelector('.port-list .quiet-row[data-selected="true"]')?.getAttribute('data-port'))
    await page.locator(`${SHEET} .quiet-primary`).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 180)
    const portAfterBtnArrow = await page.evaluate(() => document.querySelector('.port-list .quiet-row[data-selected="true"]')?.getAttribute('data-port'))
    if (portAfterBtnArrow !== portBeforeArrow) {
      issues.push(makeIssue('console', 'L1', 'console-port-btn-arrow', '端口侧板按钮上按 ↓ 切走了选中端口', `${portBeforeArrow} → ${portAfterBtnArrow}`))
    }
    const openBeforePre = (await counts(page)).open_external_url || 0
    await page.locator(`${SHEET} pre.pack-mono-well`).click()
    await page.keyboard.press('Enter')
    await page.keyboard.press('/')
    await settle(page, 180)
    const openAfterPre = (await counts(page)).open_external_url || 0
    const searchFocused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '筛选端口或进程')
    if (openAfterPre !== openBeforePre) issues.push(makeIssue('console', 'L1', 'console-port-pre-enter', '端口命令行区按 Enter 误打开浏览器', `${openBeforePre} → ${openAfterPre}`))
    if (searchFocused) issues.push(makeIssue('console', 'L2', 'console-port-pre-slash', '端口命令行区按 / 误跳搜索框', ''))
    await page.locator('.pack-console .calm-head .clip-more-trigger').focus()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    if (!(await isIslandExpanded(page))) {
      issues.push(makeIssue('console', 'L1', 'console-port-head-esc-collapse', '端口详情打开时在顶栏按钮按 Esc 收起了灵动岛', ''))
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 400)
    }
    if (await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-state="open"]')))) {
      issues.push(makeIssue('console', 'L1', 'console-port-head-esc', '端口详情打开时在顶栏按钮按 Esc 未关闭详情', ''))
      await page.keyboard.press('Escape')
      await settle(page, 260)
    }
    await clickRowBody(page, PORT_ROW)
    await settle(page, 120)
    await page.keyboard.press(' ')
    await settle(page, 350)
    await page.locator(`${SHEET} .quiet-pv-back, ${SHEET} button[aria-label="收起预览"]`).first().click()
    await settle(page, 350)
    const fiPortClose = await focusInfo(page, '.port-list')
    if (fiPortClose.body || !fiPortClose.within) issues.push(makeIssue('console', 'L1', 'console-port-close-focus', '收起端口详情后焦点未回到端口列表', JSON.stringify(fiPortClose)))
    const pIdx0 = await page.evaluate(() => document.querySelector('.port-list .quiet-row[data-selected="true"]')?.getAttribute('data-index'))
    await page.keyboard.press('ArrowDown')
    await settle(page, 180)
    const pIdx1 = await page.evaluate(() => document.querySelector('.port-list .quiet-row[data-selected="true"]')?.getAttribute('data-index'))
    if (pIdx0 === pIdx1) issues.push(makeIssue('console', 'L2', 'console-port-close-arrow', '收起端口详情后 ↓ 未移动选中行', `${pIdx0} → ${pIdx1}`))
    // 重开详情测 split 缩放与清空搜索不重弹
    await page.keyboard.press(' ')
    await settle(page, 350)
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await settle(page, 500)
      m = await measure(page, PORT_ROW, '.port-list')
      checkRows(m, `ports-split-${scale}`, { height: 32, minRows: 4 }, issues)
      await shot(page, `17_ports_split_${scale}`)
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    await settle(page, 300)
    await page.fill('.pack-console input[aria-label="筛选端口或进程"]', 'zzz-no-match')
    await settle(page, 400)
    await shot(page, '18_ports_no_match')
    await page.fill('.pack-console input[aria-label="筛选端口或进程"]', '')
    await settle(page, 300)
    if (await page.evaluate(() => Boolean(document.querySelector('section.quiet-pv[data-dhl-part="port-preview"][data-state="open"]')))) {
      issues.push(makeIssue('console', 'L2', 'console-port-reopen', '清空端口搜索后旧详情侧板自行重弹', ''))
      await page.keyboard.press('Escape')
      await settle(page, 260)
    }

    // 阻断 7：从端口切回脚本后，usePanePreviewMode 仍响应 75% ↔ 100% 缩放
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.pack-console [role="tab"]')).find((b) => /脚本/.test(b.textContent || ''))?.click()
    })
    await page.waitForSelector(SCRIPT_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 350)
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: 75 } }))
    await settle(page, 450)
    await clickRowBody(page, SCRIPT_ROW)
    await settle(page, 120)
    await page.keyboard.press(' ')
    await settle(page, 350)
    const mode75 = await page.evaluate(() => document.querySelector('section.quiet-pv')?.getAttribute('data-preview-mode'))
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: 100 } }))
    await settle(page, 450)
    const mode100 = await page.evaluate(() => document.querySelector('section.quiet-pv')?.getAttribute('data-preview-mode'))
    records.push({ check: 'pane-mode-rebind', mode75, mode100 })
    if (mode75 !== 'overlay' || mode100 !== 'overlay') {
      issues.push(makeIssue('console', 'L1', 'console-pane-mode-stale', '脚本预览模式应统一为全覆盖详情页 overlay', JSON.stringify({ mode75, mode100 })))
    }

    errorsAll.push(...island.errors)
    unhandled = await island.readUnhandled()
  } finally {
    await island.context.close().catch(() => {})
  }

  /* ---------- 减弱动效：长按仍不能被短按触发 ---------- */
  const rm = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    uiOverrides: { islandExpanded: true, islandPage: 'pack', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
  })
  try {
    const { page } = rm
    await page.evaluate(installPackStub)
    if (!(await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL))) await clickIslandNav(page, 'pack')
    await page.waitForSelector(PANEL, { timeout: 6000 })
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.pack-console [role="tab"]')).find((b) => /端口/.test(b.textContent || ''))?.click()
    })
    await page.waitForSelector(PORT_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 300)
    const killRow = `${PORT_ROW}:not([data-protected="true"])`
    await openRowMenu(page, killRow)
    await page.click(`${MENU} [data-menu-id="preview"]`, { timeout: 2000 })
    await settle(page, 350)
    const fiPv = await focusInfo(page)
    if (fiPv.body || !fiPv.inConsole) issues.push(makeIssue('console', 'L1', 'console-menu-preview-focus', '从 ··· 打开端口详情后焦点掉到 body', JSON.stringify(fiPv)))
    await page.locator(`${SHEET} .port-kill-sheet`).scrollIntoViewIfNeeded()
    const pressed = await holdOn(page, `${SHEET} .port-kill-sheet`, 150)
    if (!pressed) issues.push(makeIssue('console', 'L2', 'console-kill-reduced-missing', '减弱动效下未找到侧板结束按钮', killRow))
    await settle(page, 300)
    const k = (await counts(page)).kill_port_process || 0
    records.push({ check: 'reduced-motion-short-press', kill: k })
    if (k !== 0) {
      issues.push(
        makeIssue(
          'console',
          'L1',
          'console-kill-short-reduced',
          '减弱动效下短按 150ms 就结束了进程（RbHoldButton 在减弱动效时按下即完成）',
          `kill_port_process=${k}`
        )
      )
    } else {
      await holdOn(page, `${SHEET} .port-kill-sheet`, 1000)
      await settle(page, 400)
      const kLong = (await counts(page)).kill_port_process || 0
      records.push({ check: 'reduced-motion-long-press', kill: kLong })
      if (kLong !== 1) issues.push(makeIssue('console', 'L2', 'console-kill-long-reduced', '减弱动效下长按 1s 未结束进程', `kill=${kLong}`))
    }
    await page.keyboard.press('Escape')
    await settle(page, 250)
    // 脚本行 ··· 的「删除」：点一次只进入确认，再点才真正删除
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.pack-console [role="tab"]')).find((b) => /脚本/.test(b.textContent || ''))?.click()
    })
    await page.waitForSelector(SCRIPT_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 250)
    await openRowMenu(page, SCRIPT_ROW)
    await page.click(`${MENU} [data-menu-id="delete"]`, { timeout: 2000 })
    await settle(page, 250)
    const dShort = (await counts(page)).delete_pack_script || 0
    const delLabel = await page.evaluate((s) => document.querySelector(`${s} [data-menu-id="delete"]`)?.textContent?.trim() ?? '', MENU)
    records.push({ check: 'script-delete-first-click', del: dShort, delLabel })
    if (dShort !== 0 || !/再点一次/.test(delLabel)) issues.push(makeIssue('console', 'L1', 'console-script-del-first', '「删除」点一次就删除了脚本（应先要求再点一次）', `delete_pack_script=${dShort}，文案「${delLabel}」`))
    await page.click(`${MENU} [data-menu-id="delete"]`, { timeout: 2000 })
    await settle(page, 400)
    const dLong = (await counts(page)).delete_pack_script || 0
    const fiDel = await focusInfo(page)
    records.push({ check: 'script-delete-confirm', del: dLong })
    if (dLong !== 1) issues.push(makeIssue('console', 'L2', 'console-script-del-confirm', '确认后未删除脚本（或调用多次）', `delete_pack_script=${dLong}`))
    if (fiDel.body || !fiDel.inConsole) issues.push(makeIssue('console', 'L1', 'console-script-del-focus', '删除脚本后焦点掉到 body', JSON.stringify(fiDel)))
    await shot(page, '19_reduced_motion_ports')
    errorsAll.push(...rm.errors)
  } finally {
    await rm.context.close().catch(() => {})
  }

  for (const e of errorsAll) {
    if (/pageerror/.test(e)) issues.push(makeIssue('console', 'L2', 'console-pageerror', '控制台页运行时报错', e))
  }

  return {
    name: 'console',
    title: '控制台页改版',
    elapsedMs: Date.now() - t0,
    checked: records.length + 20,
    issues,
    errors: errorsAll,
    unhandledCommands: unhandled,
    data: { records, shots }
  }
}
