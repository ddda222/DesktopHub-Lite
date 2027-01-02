/**
 * 探针 sticky：便签页改版（当前期可编辑安静行 + 历史安静行 + 预览侧板 + 空状态）。
 *
 * 断言：
 * - 账实核对：当前期 .note-row[data-sticky-item-id] 行数 = fixture 条目数（满载 8 条不被静默截断），历史行数 = 归档数；
 * - 密度：主岛 100% 下完整可见行数 ≥ 改版前实测 3 行 − 1；
 * - 新建栏：精确定位 [data-dhl-part="sticky-quick-add"]，75–125% 全缩放下完整落在 .island 内（替代 uiProbes 125% 分支取到首条 textarea 的漏洞）；
 * - 行尾：悬停前后条目 textarea 宽度不变（动作簇与时间戳叠放，不挤正文）；
 * - 打字：textarea 输入后 data-sticky-passive-focus 翻为 false，岛不收起；
 * - 行菜单：从最后一条 ··· 打开，菜单整体落在岛内且「删除」完整露出；
 * - 拖拽：按住手柄下拖，li 出现 is-drop-* 且插入线 2px 可见；
 * - 历史：预览钮打开 section.quiet-pv（主岛 split / 独立窗 400px overlay），不越出面板；
 * - 空态：当前期 0 条、零类别、历史 0 条均出现 .quiet-empty[data-dhl-part="sticky-empty"]，零类别「新建类别」可用；
 * - 加载 / 错误：延迟返回时显示骨架；保存失败时面板内显示错误条（不弹 Toast）。
 * - 焦点与 Esc（审查阻断 1–5）：关闭侧板后焦点不掉 body；侧板内 / 页头控件 / 重命名框按 Esc 先收本层、不收灵动岛；
 *   列表外按钮与侧板备注上的方向键 / 空格 / 回车不进历史列表导航；归档侧板打开时底层列表 inert、Tab 不穿透；
 *   聚焦编辑（指针不在行上）时行尾 ✎ 与 ··· 成对可见可点。
 * - 归档与删除：确认归档后历史多出新一期（标题一致）；删除归档两步确认后历史少一期。
 *
 * 注册：在 uiProbes.mjs 顶部加 import { runProbeSticky } from './uiProbeSticky.mjs'，
 *   ALL_PROBES 追加 { key: 'sticky', title: '便签页改版', run: runProbeSticky }
 */
import { openMockWindow, waitIslandWidthStable, waitRafs, makeIssue, saveShot, getIslandClip, clickIslandNav } from './uiProbes.mjs'

const PANEL = '.sticky-workspace'
const ROW = '.sticky-workspace .note-row[data-sticky-item-id]'
const QUICK_ADD = '[data-dhl-part="sticky-quick-add"]'
const EMPTY = '.quiet-empty[data-dhl-part="sticky-empty"]'
const HISTORY_ROW = '.sticky-workspace .archive-list .quiet-row[data-quiet-row]'
const SHEET = 'section.quiet-pv'
const SCALES = [75, 85, 100, 110, 115, 120, 125]
const BASELINE_FULL_ROWS = 3

const ISLAND_UI = { islandExpanded: true, islandPage: 'sticky', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }

async function settle(page, ms = 260) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 3)
}

async function openIsland(browser, baseUrl, fixtures, extra = {}) {
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    uiOverrides: ISLAND_UI,
    ...extra
  })
  const { page } = win
  if (!(await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL))) {
    await clickIslandNav(page, 'sticky')
  }
  await page.waitForSelector(PANEL, { timeout: 8000 })
  return win
}

function stickyStore(fixtures, mutate) {
  const store = JSON.parse(JSON.stringify(fixtures.stickyNotes))
  mutate(store)
  return { ...fixtures, stickyNotes: store }
}

/** 在页内把指定命令改成抛错 / 挂起 / 本地处理（夹具未覆盖的归档命令在此补齐，不改共享夹具） */
function installStickyStub() {
  const internals = window.__TAURI_INTERNALS__
  if (!internals || internals.__stickyStub) return
  const raw = internals.invoke.bind(internals)
  window.__STICKY_STUB__ = { failSave: false, copied: [] }
  internals.invoke = async (cmd, args = {}) => {
    if (cmd === 'save_sticky_notes' && window.__STICKY_STUB__.failSave) throw new Error('磁盘写入失败（模拟）')
    if (cmd === 'copy_island_text') {
      window.__STICKY_STUB__.copied.push(args.text)
      return null
    }
    return raw(cmd, args)
  }
  internals.__stickyStub = true
}

/** 灵动岛内页头「···」：归档 / 周期设置 / 固定到桌面（独立窗仍是页头按钮） */
const PAGE_MORE = `${PANEL} button[aria-label="便签页更多操作"]`
const FLOAT_MENU = '[data-island-floating-menu="true"]'

async function pickPageMenu(page, label) {
  await page.click(PAGE_MORE)
  await page.locator(FLOAT_MENU).getByText(label, { exact: true }).click()
}

/** 灵动岛内历史行的预览入口在行「···」里 */
async function previewFromRowMenu(page, row) {
  await row.hover()
  await row.locator('button[aria-label="归档更多操作"]').click()
  await page.locator(FLOAT_MENU).getByText('预览', { exact: true }).click()
}

async function isIslandExpanded(page) {
  return page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded')))
}

/** 焦点位置：是否掉到 body、是否仍在便签工作区 / 侧板 / 指定容器内 */
async function focusInfo(page, withinSel = null) {
  return page.evaluate((sel) => {
    const a = document.activeElement
    const ws = document.querySelector('.sticky-workspace')
    return {
      tag: a ? a.tagName.toLowerCase() + (a.className && typeof a.className === 'string' ? '.' + a.className.split(' ').slice(0, 2).join('.') : '') : 'null',
      body: !a || a === document.body,
      inWorkspace: Boolean(a && ws?.contains(a)),
      inPane: Boolean(a?.closest?.('.quiet-pv-pane')),
      within: sel ? Boolean(a?.closest?.(sel)) : null
    }
  }, withinSel)
}

async function historySelected(page) {
  return page.evaluate((s) => document.querySelector(`${s}[data-selected="true"]`)?.getAttribute('data-index') ?? null, HISTORY_ROW)
}

async function sheetState(page, sel = SHEET) {
  return page.evaluate((s) => document.querySelector(s)?.getAttribute('data-state') ?? 'none', sel)
}

async function measureCurrent(page) {
  return page.evaluate(
    ({ panelSel, rowSel, addSel }) => {
      const island = document.querySelector('.island')?.getBoundingClientRect()
      const list = document.querySelector(`${panelSel} .items-card`)?.getBoundingClientRect()
      const rows = Array.from(document.querySelectorAll(rowSel)).map((r) => r.getBoundingClientRect())
      const add = document.querySelector(addSel)?.getBoundingClientRect()
      const full = list ? rows.filter((r) => r.top >= list.top - 0.5 && r.bottom <= list.bottom + 0.5).length : 0
      const panel = document.querySelector(panelSel)
      return {
        island: island ? { top: island.top, bottom: island.bottom, left: island.left, right: island.right } : null,
        add: add ? { top: add.top, bottom: add.bottom, left: add.left, right: add.right, h: add.height } : null,
        rows: rows.length,
        full,
        heights: rows.map((r) => Math.round(r.height)),
        overflowX: panel ? panel.scrollWidth - panel.clientWidth : 0
      }
    },
    { panelSel: PANEL, rowSel: ROW, addSel: QUICK_ADD }
  )
}

export async function runProbeSticky(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const shots = []
  const errorsAll = []
  let unhandled = []
  const expectItems = fixtures.stickyNotes.categories.find((c) => c.id === fixtures.stickyNotes.activeCategoryId)?.items.length ?? 0
  const expectArchives = fixtures.stickyNotes.categories.find((c) => c.id === fixtures.stickyNotes.activeCategoryId)?.archives.length ?? 0

  const shot = async (page, name, clip) => {
    const p = await saveShot(page, ctx, `ST_${name}`, clip ?? (await getIslandClip(page)))
    if (p) shots.push(p)
    return p
  }

  /* ---------------- 主岛：满载 ---------------- */
  const island = await openIsland(browser, baseUrl, fixtures)
  try {
    const { page } = island
    await page.evaluate(installStickyStub)
    await page.waitForSelector(ROW, { timeout: 6000 })
    await settle(page, 400)
    await shot(page, '01_current_full')

    let m = await measureCurrent(page)
    records.push({ check: 'current-100', ...m })
    if (m.rows !== expectItems) {
      issues.push(makeIssue('sticky', 'L1', 'st-rows-count', '当前期行数与数据条目数不符', `DOM ${m.rows} 行，数据 ${expectItems} 条`))
    }
    if (m.full < BASELINE_FULL_ROWS - 1) {
      issues.push(makeIssue('sticky', 'L2', 'st-density', '当前期完整可见行数少于改版前 − 1', `完整可见 ${m.full} 行，改版前 ${BASELINE_FULL_ROWS} 行`))
    }

    // 全缩放：新建栏完整落在岛内、面板无横向溢出
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await waitIslandWidthStable(page, 700)
      await settle(page, 300)
      m = await measureCurrent(page)
      records.push({ check: `current-${scale}`, rows: m.rows, full: m.full, add: m.add })
      if (!m.add || !m.island) {
        issues.push(makeIssue('sticky', 'L1', `st-quickadd-missing-${scale}`, `${scale}% 新建栏未渲染`, JSON.stringify(m.add)))
      } else if (m.add.bottom > m.island.bottom + 0.5 || m.add.top < m.island.top - 0.5 || m.add.right > m.island.right + 0.5) {
        const p = await shot(page, `02_quickadd_clipped_${scale}`)
        issues.push(makeIssue('sticky', 'L2', `st-quickadd-clipped-${scale}`, `${scale}% 新建栏越出灵动岛`, JSON.stringify({ add: m.add, island: m.island }), { shot: p }))
      }
      if (m.overflowX > 1) issues.push(makeIssue('sticky', 'L2', `st-overflow-x-${scale}`, `${scale}% 面板横向溢出`, `${m.overflowX}px`))
      if (m.full < 1) issues.push(makeIssue('sticky', 'L2', `st-density-${scale}`, `${scale}% 一行都没有完整露出`, JSON.stringify(m.heights)))
      if (scale === 75 || scale === 125) await shot(page, `03_current_scale_${scale}`)
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    await waitIslandWidthStable(page, 700)
    await settle(page, 300)

    // 行尾动作簇与时间戳叠放：悬停前后正文宽度不变
    const firstRow = page.locator(ROW).nth(1)
    const wBefore = await firstRow.locator('textarea.item-input').evaluate((el) => el.getBoundingClientRect().width)
    await firstRow.hover()
    await settle(page, 220)
    const wAfter = await firstRow.locator('textarea.item-input').evaluate((el) => el.getBoundingClientRect().width)
    if (Math.abs(wAfter - wBefore) > 0.5) {
      issues.push(makeIssue('sticky', 'L2', 'st-hover-reflow', '悬停行时正文宽度变化（动作簇挤压正文）', `${wBefore} → ${wAfter}`))
    }
    await shot(page, '04_row_hover')

    // 打字：passive-focus 翻转
    const ta = firstRow.locator('textarea.item-input')
    await ta.click()
    await page.keyboard.press('End')
    await page.keyboard.type(' ok')
    const passive = await ta.evaluate((el) => el.dataset.stickyPassiveFocus)
    if (passive !== 'false') issues.push(makeIssue('sticky', 'L1', 'st-passive-focus', '打字时 data-sticky-passive-focus 未置为 false', `值=${passive}`))
    const expanded = await page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded, .island.expanded')))
    records.push({ check: 'typing', passive, expanded })
    if (!expanded) issues.push(makeIssue('sticky', 'L1', 'st-typing-collapse', '打字时灵动岛被收起', ''))
    await shot(page, '05_row_editing')

    // 阻断 5：聚焦编辑态（指针移到别的行）时 ✎ 与 ··· 成对可见、可点
    await page.locator(ROW).first().hover()
    await settle(page, 200)
    const trail = await firstRow.evaluate((li) => {
      const read = (el) => {
        if (!el) return null
        let op = 1
        for (let n = el; n && n !== li; n = n.parentElement) op *= Number(getComputedStyle(n).opacity)
        return { op: Math.round(op * 100) / 100, pe: getComputedStyle(el).pointerEvents }
      }
      return { focused: li.contains(document.activeElement), edit: read(li.querySelector('.note-remark-btn')), more: read(li.querySelector('button.row-more-btn')) }
    })
    records.push({ check: 'focus-trail', ...trail })
    if (!trail.focused || !trail.more || trail.more.op < 0.99 || trail.more.pe === 'none' || !trail.edit || trail.edit.op < 0.99) {
      issues.push(makeIssue('sticky', 'L1', 'st-focus-more-hidden', '聚焦编辑态（非悬停）行尾 ··· 不可见或不可点', JSON.stringify(trail)))
    }
    await shot(page, '05b_focus_trail')
    // 反向：未聚焦未悬停的行，行尾隐藏的按钮不可点（避免看不见的按钮被误点）
    const ghost = await page.locator(ROW).nth(3).evaluate((li) => getComputedStyle(li.querySelector('button.row-more-btn')).pointerEvents)
    if (ghost !== 'none') issues.push(makeIssue('sticky', 'L2', 'st-ghost-button', '隐藏态的行尾 ··· 仍可被点击', ghost))
    await ta.focus()

    // Enter 新建下一条 → Backspace 删空条
    await page.keyboard.press('Enter')
    await settle(page, 200)
    let count = await page.locator(ROW).count()
    if (count !== expectItems + 1) issues.push(makeIssue('sticky', 'L1', 'st-enter-new', 'Enter 未在下方新建条目', `行数 ${count}`))
    await page.keyboard.press('Backspace')
    await settle(page, 500)
    count = await page.locator(ROW).count()
    if (count !== expectItems) issues.push(makeIssue('sticky', 'L1', 'st-backspace-del', 'Backspace 未删除空条目', `行数 ${count}`))

    // 行菜单：最后一条 ··· 打开
    const lastRow = page.locator(ROW).last()
    await lastRow.scrollIntoViewIfNeeded()
    await lastRow.hover()
    await settle(page, 200)
    await lastRow.locator('button.row-more-btn').click()
    await settle(page, 260)
    const menu = await page.evaluate(() => {
      const el = document.querySelector('.row-ctx-menu')
      const island = document.querySelector('.island')?.getBoundingClientRect()
      if (!el || !island) return null
      const r = el.getBoundingClientRect()
      const del = Array.from(el.querySelectorAll('[role="menuitem"], button')).find((b) => /删除/.test(b.textContent || ''))
      const dr = del?.getBoundingClientRect()
      return { r: { top: r.top, bottom: r.bottom, left: r.left, right: r.right }, island: { top: island.top, bottom: island.bottom, left: island.left, right: island.right }, del: dr ? { top: dr.top, bottom: dr.bottom } : null }
    })
    if (!menu) {
      issues.push(makeIssue('sticky', 'L1', 'st-row-menu', '最后一条 ··· 未打开行菜单', ''))
    } else {
      const out = menu.r.bottom > menu.island.bottom + 0.5 || menu.r.top < menu.island.top - 0.5 || menu.r.right > menu.island.right + 0.5 || menu.r.left < menu.island.left - 0.5
      if (out || !menu.del || menu.del.bottom > menu.r.bottom + 0.5) {
        issues.push(makeIssue('sticky', 'L2', 'st-row-menu-bounds', '行菜单越出灵动岛或「删除」未完整露出', JSON.stringify(menu)))
      }
    }
    await shot(page, '06_row_menu_last')
    await page.keyboard.press('Escape')
    await settle(page, 200)

    // 拖拽：第 1 条手柄拖到第 3 条下半
    await page.locator(ROW).first().scrollIntoViewIfNeeded()
    const handle = page.locator(`${ROW} .drag-handle`).first()
    await page.locator(ROW).first().hover()
    const hb = await handle.boundingBox()
    const tb = await page.locator(ROW).nth(2).boundingBox()
    if (hb && tb) {
      await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
      await page.mouse.down()
      await page.mouse.move(hb.x + hb.width / 2, tb.y + tb.height * 0.8, { steps: 6 })
      await settle(page, 120)
      const drop = await page.evaluate((rowSel) => {
        const li = document.querySelector(`${rowSel}.is-drop-after, ${rowSel}.is-drop-before`)
        if (!li) return null
        const pseudo = getComputedStyle(li, li.classList.contains('is-drop-after') ? '::after' : '::before')
        return { cls: li.className, content: pseudo.content, h: pseudo.height, bg: pseudo.backgroundColor }
      }, ROW)
      await shot(page, '07_drag_indicator')
      await page.mouse.up()
      await settle(page, 200)
      if (!drop || drop.content === 'none' || drop.h !== '2px') {
        issues.push(makeIssue('sticky', 'L2', 'st-drag-indicator', '拖拽时插入线不可见', JSON.stringify(drop)))
      }
      records.push({ check: 'drag', drop })
    }

    // 错误态：保存失败 → 面板内错误条
    await page.evaluate(() => { window.__STICKY_STUB__.failSave = true })
    await page.locator(`${ROW} [role="checkbox"]`).nth(1).click()
    await settle(page, 600)
    const errBanner = await page.evaluate((s) => document.querySelector(`${s} .banner-strip.is-error`)?.textContent || '', PANEL)
    if (!errBanner) issues.push(makeIssue('sticky', 'L2', 'st-error-banner', '保存失败时未在面板内显示错误', ''))
    await shot(page, '08_save_error')
    await page.evaluate(() => { window.__STICKY_STUB__.failSave = false })
    await page.locator(`${ROW} [role="checkbox"]`).nth(1).click()
    await settle(page, 600)

    // 复制汇报：按钮原位换字
    await page.click(`${PANEL} button[aria-label="复制汇报要点"]`)
    await settle(page, 120)
    const copied = await page.evaluate((s) => document.querySelector(`${s} button[aria-label="复制汇报要点"]`)?.classList.contains('is-copied'), PANEL)
    if (!copied) issues.push(makeIssue('sticky', 'L3', 'st-copy-inline', '复制汇报后按钮未原位显示已复制', ''))

    // 归档：overlay 侧板
    const ARCHIVE_SHEET = '[data-dhl-part="sticky-archive-sheet"]'
    await settle(page, 1600)
    await pickPageMenu(page, '归档本期')
    await settle(page, 400)
    const archiveSheet = await sheetState(page, ARCHIVE_SHEET)
    if (archiveSheet !== 'open') issues.push(makeIssue('sticky', 'L2', 'st-archive-sheet', '归档本期未打开侧板', `${archiveSheet}`))
    await shot(page, '09_archive_sheet')

    // 阻断 4：底层可编辑列表 inert，Shift+Tab / Tab 不穿透到遮罩下的 textarea / 新建栏
    const inertList = await page.evaluate((s) => Boolean(document.querySelector(`${s} .items-stage`)?.closest('[inert]')), PANEL)
    if (!inertList) issues.push(makeIssue('sticky', 'L1', 'st-archive-inert', '归档侧板打开时底层当期列表未设 inert', ''))
    const leaks = []
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      const fi = await focusInfo(page, '.items-stage')
      if (fi.within) leaks.push(`${key}→${fi.tag}`)
    }
    if (leaks.length) issues.push(makeIssue('sticky', 'L1', 'st-archive-tab-leak', '归档侧板打开时 Tab 穿透到遮罩下的当期列表', leaks.join('；')))

    // 阻断 1 + 2：焦点在侧板复选框上按 Esc → 只收侧板、不收灵动岛，焦点交还工作区
    await page.locator(`${ARCHIVE_SHEET} [role="checkbox"]`).first().click()
    await settle(page, 120)
    await page.keyboard.press('Escape')
    await settle(page, 400)
    let st = await sheetState(page, ARCHIVE_SHEET)
    let exp = await isIslandExpanded(page)
    let fi = await focusInfo(page)
    records.push({ check: 'archive-esc', st, exp, fi })
    if (st === 'open') issues.push(makeIssue('sticky', 'L1', 'st-archive-esc-layer', '归档侧板内（复选框）按 Esc 未收起侧板', st))
    if (!exp) issues.push(makeIssue('sticky', 'L1', 'st-archive-esc-collapse', '归档侧板内按 Esc 直接收起了灵动岛', ''))
    if (fi.body || !fi.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-archive-focus-lost', '关闭归档侧板后焦点掉出便签工作区', JSON.stringify(fi)))
    if (!exp) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
    }

    // 「返回」关闭同样交还焦点
    await pickPageMenu(page, '归档本期')
    await settle(page, 400)
    await page.click(`${ARCHIVE_SHEET} .quiet-pv-back`)
    await settle(page, 400)
    fi = await focusInfo(page)
    if (fi.body || !fi.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-archive-back-focus', '点「返回」关闭归档侧板后焦点掉出工作区', JSON.stringify(fi)))

    // 确认归档：历史出现新一期
    const ARCHIVE_TITLE = '探针归档期-01'
    await pickPageMenu(page, '归档本期')
    await settle(page, 400)
    await page.fill(`${ARCHIVE_SHEET} input[aria-label="归档标题"]`, ARCHIVE_TITLE)
    await page.click(`${ARCHIVE_SHEET} .quiet-primary`)
    await settle(page, 700)
    st = await sheetState(page, ARCHIVE_SHEET)
    fi = await focusInfo(page)
    if (st === 'open') issues.push(makeIssue('sticky', 'L1', 'st-archive-confirm', '确认归档后侧板未关闭', st))
    if (fi.body || !fi.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-archive-confirm-focus', '确认归档后焦点掉出工作区', JSON.stringify(fi)))
    await shot(page, '09b_archive_confirmed')

    // 阻断 2 + 二审 B1：重命名类别取消/确认后焦点交还工作区，后续 Esc 与 Alt+方向键均可用
    const openRenameBar = async () => {
      await page.click(`${PANEL} button[aria-label="切换或管理便签类别"]`)
      await settle(page, 250)
      await page.locator('[data-island-floating-menu="true"]').getByText('重命名当前类别').click()
      await page.waitForSelector(`${PANEL} .sticky-rename-input`, { timeout: 4000 })
      await settle(page, 200)
    }

    // 场景 A：输入框真实按 Esc → 不收灵动岛、焦点交还类别按钮、不点击直接 Alt+ArrowRight 可切页
    await openRenameBar()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    exp = await isIslandExpanded(page)
    const renameGone = !(await page.$(`${PANEL} .sticky-rename-input`))
    fi = await focusInfo(page, 'button.sticky-cat-trigger')
    records.push({ check: 'rename-esc', exp, renameGone, fi })
    if (!exp) issues.push(makeIssue('sticky', 'L1', 'st-rename-esc-collapse', '重命名类别输入框按 Esc 收起了灵动岛', ''))
    if (!renameGone) issues.push(makeIssue('sticky', 'L2', 'st-rename-esc', '重命名类别输入框按 Esc 未取消', ''))
    if (fi.body || !fi.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-rename-esc-focus', '重命名类别输入框按 Esc 后焦点掉出工作区', JSON.stringify(fi)))
    await page.keyboard.press('Alt+ArrowRight')
    await settle(page, 350)
    const leftSticky = !(await page.$(PANEL))
    records.push({ check: 'rename-esc-arrow', leftSticky })
    if (!leftSticky) issues.push(makeIssue('sticky', 'L1', 'st-rename-esc-arrow', '重命名取消后直接按 Alt+ArrowRight 未能切离便签页', ''))
    if (leftSticky) {
      await clickIslandNav(page, 'sticky')
      await page.waitForSelector(PANEL, { timeout: 6000 })
      await settle(page, 300)
    }
    if (!(await isIslandExpanded(page))) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
    }

    // 场景 B：取消按钮、Enter 确认、确定按钮均交还焦点
    await openRenameBar()
    await page.locator(`${PANEL} .inline-bar button`).filter({ hasText: '取消' }).click()
    await settle(page, 250)
    const fiCancelBtn = await focusInfo(page, 'button.sticky-cat-trigger')
    if ((await page.$(`${PANEL} .sticky-rename-input`)) || fiCancelBtn.body || !fiCancelBtn.inWorkspace) {
      issues.push(makeIssue('sticky', 'L1', 'st-rename-cancel-btn-focus', '点「取消」关闭重命名后焦点掉出工作区或未关闭', JSON.stringify(fiCancelBtn)))
    }
    await openRenameBar()
    await page.keyboard.press('Enter')
    await settle(page, 250)
    const fiEnter = await focusInfo(page, 'button.sticky-cat-trigger')
    if ((await page.$(`${PANEL} .sticky-rename-input`)) || fiEnter.body || !fiEnter.inWorkspace) {
      issues.push(makeIssue('sticky', 'L1', 'st-rename-enter-focus', '重命名按 Enter 确认后焦点掉出工作区或未关闭', JSON.stringify(fiEnter)))
    }
    await openRenameBar()
    await page.locator(`${PANEL} .inline-bar button`).filter({ hasText: '确定' }).click()
    await settle(page, 250)
    const fiConfirmBtn = await focusInfo(page, 'button.sticky-cat-trigger')
    if ((await page.$(`${PANEL} .sticky-rename-input`)) || fiConfirmBtn.body || !fiConfirmBtn.inWorkspace) {
      issues.push(makeIssue('sticky', 'L1', 'st-rename-confirm-btn-focus', '点「确定」确认重命名后焦点掉出工作区或未关闭', JSON.stringify(fiConfirmBtn)))
    }
    records.push({ check: 'rename-close-focus', fiCancelBtn, fiEnter, fiConfirmBtn })

    // 场景 C：焦点在重命名条按钮上按 Esc
    await openRenameBar()
    await page.locator(`${PANEL} .inline-bar button`).filter({ hasText: '取消' }).focus()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    const btnEscExp = await isIslandExpanded(page)
    const btnEscGone = !(await page.$(`${PANEL} .sticky-rename-input`))
    const fiBtnEsc = await focusInfo(page, 'button.sticky-cat-trigger')
    records.push({ check: 'rename-btn-esc', btnEscExp, btnEscGone, fiBtnEsc })
    if (!btnEscExp) issues.push(makeIssue('sticky', 'L1', 'st-rename-btn-esc-collapse', '重命名条按钮上按 Esc 收起了灵动岛', ''))
    if (!btnEscGone) issues.push(makeIssue('sticky', 'L2', 'st-rename-btn-esc', '重命名条按钮上按 Esc 未取消重命名', ''))
    if (fiBtnEsc.body || !fiBtnEsc.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-rename-btn-esc-focus', '重命名条按钮上按 Esc 后焦点掉出工作区', JSON.stringify(fiBtnEsc)))
    if (!btnEscExp) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
    }

    // 场景 D：真实按 Esc 取消重命名后，紧接再按一次 Esc 能正常收起灵动岛
    await openRenameBar()
    await page.keyboard.press('Escape')
    await settle(page, 300)
    const d1Exp = await isIslandExpanded(page)
    const d1Fi = await focusInfo(page, 'button.sticky-cat-trigger')
    if (!d1Exp || d1Fi.body || !d1Fi.inWorkspace) {
      issues.push(makeIssue('sticky', 'L1', 'st-rename-first-esc', '二次 Esc 测试中首次 Esc 状态异常', JSON.stringify({ d1Exp, d1Fi })))
    }
    await page.keyboard.press('Escape')
    await settle(page, 480)
    const d2Exp = await isIslandExpanded(page)
    records.push({ check: 'rename-second-esc', d1Exp, d1Fi, d2Exp })
    if (d2Exp) issues.push(makeIssue('sticky', 'L1', 'st-rename-second-esc', '取消重命名后紧接再按 Esc 未能收起灵动岛', ''))
    if (!d2Exp) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
      await page.waitForSelector(PAGE_MORE, { timeout: 6000 })
    }

    // 设置折叠区
    await page.click(PAGE_MORE)
    await settle(page, 260)
    const menuText = await page.locator(FLOAT_MENU).innerText()
    for (const label of ['归档本期', '周期与类别设置', '固定到桌面']) {
      if (!menuText.includes(label)) issues.push(makeIssue('sticky', 'L1', `st-page-menu-${label}`, `页头 ··· 缺少「${label}」`, menuText))
    }
    await shot(page, '09c_page_menu')
    await page.keyboard.press('Escape')
    await settle(page, 200)
    await pickPageMenu(page, '周期与类别设置')
    await settle(page, 300)
    if (!(await page.$(`${PANEL} .cycle-editor`))) issues.push(makeIssue('sticky', 'L1', 'st-cycle-open', '页头 ··· 未打开周期与类别设置', ''))
    await shot(page, '10_cycle_editor')
    await pickPageMenu(page, '收起周期与类别设置')
    await settle(page, 200)
    if (await page.$(`${PANEL} .cycle-editor`)) issues.push(makeIssue('sticky', 'L2', 'st-cycle-close', '页头 ··· 未收起周期与类别设置', ''))

    /* 历史 */
    await page.evaluate((s) => Array.from(document.querySelectorAll(`${s} [role="tab"]`)).find((b) => /历史/.test(b.textContent || ''))?.click(), PANEL)
    await page.waitForSelector(HISTORY_ROW, { timeout: 4000 })
    await settle(page, 400)
    const hCount = await page.locator(HISTORY_ROW).count()
    if (hCount !== expectArchives + 1) issues.push(makeIssue('sticky', 'L1', 'st-history-count', '确认归档后历史行数不是原归档数 + 1', `DOM ${hCount}，期望 ${expectArchives + 1}`))
    const firstTitle = await page.locator(`${HISTORY_ROW} .quiet-row-t`).first().textContent()
    if (firstTitle?.trim() !== '探针归档期-01') issues.push(makeIssue('sticky', 'L1', 'st-history-new-period', '确认归档后历史首行不是新一期', `首行=${firstTitle}`))
    await shot(page, '11_history_list')
    const hRow = page.locator(HISTORY_ROW).first()
    await previewFromRowMenu(page, hRow)
    await settle(page, 420)
    const pv = await page.evaluate(({ sheetSel, panelSel }) => {
      const el = document.querySelector(sheetSel)
      const panel = document.querySelector(panelSel)?.getBoundingClientRect()
      if (!el || !panel) return null
      const r = el.getBoundingClientRect()
      return { state: el.getAttribute('data-state'), mode: el.getAttribute('data-preview-mode'), right: r.right, bottom: r.bottom, pr: panel.right, pb: panel.bottom }
    }, { sheetSel: SHEET, panelSel: PANEL })
    if (!pv || pv.state !== 'open' || pv.mode !== 'overlay') {
      issues.push(makeIssue('sticky', 'L1', 'st-history-preview', '主岛历史预览未以全覆盖详情页打开', JSON.stringify(pv)))
    } else if (pv.right > pv.pr + 0.5 || pv.bottom > pv.pb + 0.5) {
      issues.push(makeIssue('sticky', 'L2', 'st-history-preview-bounds', '历史预览越出面板', JSON.stringify(pv)))
    }
    await shot(page, '12_history_preview')
    // 阻断 1：点「返回」后焦点回到列表，↓ 直接可用（不手动 focus）
    await page.locator(`${SHEET} .quiet-pv-back, ${SHEET} button[aria-label="收起预览"]`).first().click()
    await settle(page, 400)
    fi = await focusInfo(page, '.archive-list')
    if (fi.body || !fi.within) issues.push(makeIssue('sticky', 'L1', 'st-history-close-focus', '收起历史预览后焦点未回到归档列表', JSON.stringify(fi)))
    await page.keyboard.press('ArrowDown')
    await settle(page, 300)
    let selIdx = await historySelected(page)
    if (selIdx !== '1') issues.push(makeIssue('sticky', 'L2', 'st-history-kbd', '收起预览后 ↓ 未移动历史选中', `index=${selIdx}`))
    // 空格开预览、Esc 收起（焦点在列表）
    await page.keyboard.press(' ')
    await settle(page, 400)
    if ((await sheetState(page)) !== 'open') issues.push(makeIssue('sticky', 'L2', 'st-history-space', '列表焦点下空格未打开预览', ''))
    await page.keyboard.press('Escape')
    await settle(page, 400)
    if ((await sheetState(page)) === 'open') issues.push(makeIssue('sticky', 'L2', 'st-history-esc', 'Esc 未收起历史预览', ''))
    fi = await focusInfo(page, '.archive-list')
    if (fi.body || !fi.within) issues.push(makeIssue('sticky', 'L1', 'st-history-esc-focus', 'Esc 收起历史预览后焦点未留在列表', JSON.stringify(fi)))

    // 阻断 2：焦点在页头页签上按 Esc → 先收预览，不收灵动岛
    const openFirstPreview = async () => {
      await previewFromRowMenu(page, page.locator(HISTORY_ROW).first())
      await settle(page, 420)
    }
    await openFirstPreview()
    await page.locator(`${PANEL} [role="tab"]`).filter({ hasText: '历史' }).first().focus()
    await page.keyboard.press('Escape')
    await settle(page, 400)
    exp = await isIslandExpanded(page)
    if (!exp) issues.push(makeIssue('sticky', 'L1', 'st-history-head-esc-collapse', '预览打开时在页头按 Esc 直接收起了灵动岛', ''))
    if ((await sheetState(page)) === 'open') issues.push(makeIssue('sticky', 'L1', 'st-history-head-esc', '预览打开时在页头按 Esc 未先收起预览', ''))
    if (!exp) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
    }

    // 阻断 3：侧板内备注上的空格 / 回车 / 方向键、侧板按钮上的方向键不进列表导航
    await openFirstPreview()
    const selBefore = await historySelected(page)
    const copiedBefore = await page.evaluate(() => window.__STICKY_STUB__.copied.length)
    const note = page.locator(`${SHEET} .history-item-note`).first()
    if (await note.count()) {
      await note.focus()
      await page.keyboard.press(' ')
      await settle(page, 300)
      if ((await sheetState(page)) !== 'open') {
        issues.push(makeIssue('sticky', 'L1', 'st-note-space-close', '在侧板备注上按空格关闭了预览侧板', ''))
        await openFirstPreview()
        await note.focus()
      } else {
        const expandedNote = await note.getAttribute('aria-expanded')
        if (expandedNote !== 'true') issues.push(makeIssue('sticky', 'L2', 'st-note-space-toggle', '在侧板备注上按空格未展开备注', `${expandedNote}`))
      }
      await page.keyboard.press('Enter')
      await settle(page, 200)
      const copiedAfter = await page.evaluate(() => window.__STICKY_STUB__.copied.length)
      if (copiedAfter !== copiedBefore) issues.push(makeIssue('sticky', 'L1', 'st-note-enter-copy', '在侧板备注上按回车误触发复制', `复制次数 ${copiedBefore}→${copiedAfter}`))
      await page.keyboard.press('ArrowDown')
      await settle(page, 200)
      if ((await historySelected(page)) !== selBefore) issues.push(makeIssue('sticky', 'L1', 'st-note-arrow', '在侧板备注上按 ↓ 切换了预览的归档', ''))
    } else {
      issues.push(makeIssue('sticky', 'L3', 'st-note-missing', '预览侧板内没有带备注的条目，未能验证备注按键', ''))
    }
    if ((await sheetState(page)) !== 'open') await openFirstPreview()
    await page.locator(`${SHEET} .quiet-primary`).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 200)
    if ((await historySelected(page)) !== selBefore) issues.push(makeIssue('sticky', 'L1', 'st-sheet-btn-arrow', '在侧板「复制要点」按钮上按 ↓ 切换了预览的归档', ''))
    // 焦点在侧板按钮上 Esc：收侧板、焦点回列表
    await page.keyboard.press('Escape')
    await settle(page, 400)
    exp = await isIslandExpanded(page)
    fi = await focusInfo(page)
    if (!exp) issues.push(makeIssue('sticky', 'L1', 'st-sheet-btn-esc-collapse', '侧板按钮上按 Esc 收起了灵动岛', ''))
    if ((await sheetState(page)) === 'open') issues.push(makeIssue('sticky', 'L1', 'st-sheet-btn-esc', '侧板按钮上按 Esc 未收起预览', ''))
    if (fi.body || fi.inPane) issues.push(makeIssue('sticky', 'L1', 'st-sheet-btn-esc-focus', '侧板按钮上按 Esc 后焦点丢失', JSON.stringify(fi)))
    if (!exp) {
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 500)
    }

    // 删除归档：行 ··· → 删除该条归档 → 再次点击确认删除 → 历史少一期
    if ((await sheetState(page)) === 'open') {
      await page.locator(`${SHEET} .quiet-pv-back, ${SHEET} button[aria-label="收起预览"]`).first().click()
      await settle(page, 400)
    }
    const delRow = page.locator(HISTORY_ROW).first()
    await delRow.hover()
    await delRow.locator('button[aria-label="归档更多操作"]').click()
    await settle(page, 250)
    const menuEl = page.locator('[data-island-floating-menu="true"]')
    await menuEl.getByText('删除该条归档').click()
    await settle(page, 150)
    const stillCount = await page.locator(HISTORY_ROW).count()
    if (stillCount !== expectArchives + 1) issues.push(makeIssue('sticky', 'L1', 'st-archive-delete-oneclick', '删除归档未做两步确认', `行数 ${stillCount}`))
    await menuEl.getByText('再次点击确认删除').click()
    await settle(page, 500)
    const afterDel = await page.locator(HISTORY_ROW).count()
    const firstAfterDel = await page.locator(`${HISTORY_ROW} .quiet-row-t`).first().textContent()
    if (afterDel !== expectArchives || firstAfterDel?.trim() === '探针归档期-01') {
      issues.push(makeIssue('sticky', 'L1', 'st-archive-delete', '删除归档后历史未少一期', `行数 ${afterDel}，首行 ${firstAfterDel}`))
    }
    await shot(page, '12b_history_after_delete')

    // 建议 6：预览打开 → 搜索无匹配 → 清空搜索，预览不应自己弹出
    await openFirstPreview()
    // 无匹配
    await page.fill(`${PANEL} input[aria-label="搜索归档"]`, 'zzzz-无匹配')
    await settle(page, 300)
    if (!(await page.$(EMPTY))) issues.push(makeIssue('sticky', 'L2', 'st-history-nomatch', '搜索无匹配时未显示空状态', ''))
    await shot(page, '13_history_no_match')
    await page.locator(`${EMPTY} .quiet-empty-action`).click()
    await settle(page, 400)
    if ((await sheetState(page)) === 'open') issues.push(makeIssue('sticky', 'L3', 'st-preview-reopen', '清空搜索后预览侧板自行弹出', ''))

    errorsAll.push(...island.errors)
    unhandled = unhandled.concat(await island.readUnhandled())
  } finally {
    await island.context.close()
  }

  /* ---------------- 空态：当前期 0 条 + 历史 0 条 ---------------- */
  const emptyCat = stickyStore(fixtures, (s) => {
    const cat = s.categories.find((c) => c.id === s.activeCategoryId)
    cat.items = []
    cat.archives = []
  })
  const emptyWin = await openIsland(browser, baseUrl, emptyCat)
  try {
    const { page } = emptyWin
    await settle(page, 500)
    if (!(await page.$(`.items-card ${EMPTY}`))) issues.push(makeIssue('sticky', 'L2', 'st-empty-current', '当前期 0 条时未显示空状态', ''))
    if (!(await page.$(QUICK_ADD))) issues.push(makeIssue('sticky', 'L1', 'st-empty-quickadd', '当前期 0 条时新建栏消失', ''))
    await shot(page, '14_empty_current')
    await page.evaluate((s) => Array.from(document.querySelectorAll(`${s} [role="tab"]`)).find((b) => /历史/.test(b.textContent || ''))?.click(), PANEL)
    await settle(page, 400)
    if (!(await page.$(`.history-stage ${EMPTY}`))) issues.push(makeIssue('sticky', 'L2', 'st-empty-history', '历史 0 条时未显示空状态', ''))
    await shot(page, '15_empty_history')
    errorsAll.push(...emptyWin.errors)
  } finally {
    await emptyWin.context.close()
  }

  /* ---------------- 零类别 ---------------- */
  const zero = stickyStore(fixtures, (s) => {
    s.categories = []
    s.activeCategoryId = ''
  })
  const zeroWin = await openIsland(browser, baseUrl, zero)
  try {
    const { page } = zeroWin
    await settle(page, 500)
    const action = page.locator(`${EMPTY} .quiet-empty-action`)
    if (!(await action.count())) {
      issues.push(makeIssue('sticky', 'L1', 'st-zero-category', '零类别时没有「新建类别」入口', ''))
    } else {
      await shot(page, '16_zero_category')
      await action.click()
      await settle(page, 200)
      const focused = await page.evaluate(() => document.activeElement?.classList.contains('sticky-cat-input'))
      if (!focused) issues.push(makeIssue('sticky', 'L2', 'st-zero-add', '点「新建类别」后未出现并聚焦类别输入框', ''))
    }
    errorsAll.push(...zeroWin.errors)
  } finally {
    await zeroWin.context.close()
  }

  /* ---------------- 加载态 ---------------- */
  const loadWin = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    asyncDelayMs: 4000,
    uiOverrides: ISLAND_UI
  })
  try {
    const { page } = loadWin
    await page.waitForSelector(PANEL, { timeout: 8000 }).catch(() => {})
    await settle(page, 700)
    const sk = await page.$(`${PANEL} .sticky-skeleton`)
    records.push({ check: 'loading', skeleton: Boolean(sk) })
    if (!sk) issues.push(makeIssue('sticky', 'L2', 'st-loading-skeleton', '数据延迟返回时未显示加载骨架', ''))
    await shot(page, '17_loading')
  } finally {
    await loadWin.context.close()
  }

  /* ---------------- 独立便签窗 400×520 ---------------- */
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'sticky-note-1',
    reducedMotion: true,
    uiOverrides: { theme: 'dark', islandReducedMotion: true }
  })
  try {
    const { page } = win
    await page.waitForSelector(ROW, { timeout: 8000 })
    await settle(page, 400)
    const vp = page.viewportSize() || { width: 400, height: 520 }
    const full = { x: 0, y: 0, width: vp.width, height: vp.height }
    await shot(page, '18_window_current', full)
    const wm = await page.evaluate(({ rowSel, addSel }) => {
      const add = document.querySelector(addSel)?.getBoundingClientRect()
      return { rows: document.querySelectorAll(rowSel).length, addBottom: add?.bottom ?? -1, vh: window.innerHeight, sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }
    }, { rowSel: ROW, addSel: QUICK_ADD })
    records.push({ check: 'window', ...wm })
    if (wm.rows !== expectItems) issues.push(makeIssue('sticky', 'L1', 'st-window-rows', '独立窗行数与数据不符', JSON.stringify(wm)))
    if (wm.addBottom < 0 || wm.addBottom > wm.vh + 0.5) issues.push(makeIssue('sticky', 'L2', 'st-window-quickadd', '独立窗新建栏越出窗口', JSON.stringify(wm)))
    if (wm.sw > wm.cw + 1) issues.push(makeIssue('sticky', 'L2', 'st-window-overflow', '独立窗横向溢出', JSON.stringify(wm)))
    await page.evaluate((s) => Array.from(document.querySelectorAll(`${s} [role="tab"]`)).find((b) => /历史/.test(b.textContent || ''))?.click(), PANEL)
    await page.waitForSelector(HISTORY_ROW, { timeout: 4000 })
    await settle(page, 400)
    await shot(page, '19_window_history', full)
    const r0 = page.locator(HISTORY_ROW).first()
    await r0.hover()
    await r0.locator('button[data-quiet-action="preview"]').click()
    await settle(page, 420)
    const mode = await page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { state: el.getAttribute('data-state'), mode: el.getAttribute('data-preview-mode'), right: r.right, vw: window.innerWidth }
    }, SHEET)
    if (!mode || mode.state !== 'open' || mode.mode !== 'overlay' || mode.right > mode.vw + 0.5) {
      issues.push(makeIssue('sticky', 'L2', 'st-window-preview', '独立窗 400px 预览应为 overlay 且不越界', JSON.stringify(mode)))
    }
    await shot(page, '20_window_preview', full)
    const winInert = await page.evaluate(() => Boolean(document.querySelector('.sticky-workspace .archive-list')?.closest('[inert]')))
    if (!winInert) issues.push(makeIssue('sticky', 'L2', 'st-window-overlay-inert', '独立窗 overlay 预览打开时底层列表未设 inert', ''))
    await page.locator(`${SHEET} .quiet-primary`).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 200)
    const winSel = await historySelected(page)
    if (winSel !== '0') issues.push(makeIssue('sticky', 'L1', 'st-window-sheet-arrow', '独立窗侧板按钮上按 ↓ 切走了当前预览', `index=${winSel}`))
    await page.keyboard.press('Escape')
    await settle(page, 400)
    const winSt = await sheetState(page)
    const winFi = await focusInfo(page)
    if (winSt === 'open') issues.push(makeIssue('sticky', 'L1', 'st-window-esc', '独立窗侧板内按 Esc 未收起预览', winSt))
    if (winFi.body || !winFi.inWorkspace) issues.push(makeIssue('sticky', 'L1', 'st-window-esc-focus', '独立窗收起预览后焦点掉到 body', JSON.stringify(winFi)))
    // 独立窗归档侧板 Esc（焦点在复选框）
    await page.evaluate((s) => Array.from(document.querySelectorAll(`${s} [role="tab"]`)).find((b) => /当前/.test(b.textContent || ''))?.click(), PANEL)
    await settle(page, 400)
    await page.click(`${PANEL} button[aria-label="归档本期"]`)
    await settle(page, 400)
    await page.locator('[data-dhl-part="sticky-archive-sheet"] [role="checkbox"]').first().click()
    await page.keyboard.press('Escape')
    await settle(page, 400)
    if ((await sheetState(page, '[data-dhl-part="sticky-archive-sheet"]')) === 'open') {
      issues.push(makeIssue('sticky', 'L1', 'st-window-archive-esc', '独立窗归档侧板内按 Esc 无反应', ''))
    }
    // 独立窗重命名类别 Esc 焦点回归
    await page.locator(`${PANEL} .cat-tab.is-active`).dblclick()
    await page.waitForSelector(`${PANEL} .sticky-rename-input`, { timeout: 4000 })
    await settle(page, 180)
    await page.keyboard.press('Escape')
    await settle(page, 260)
    const winRenameGone = !(await page.$(`${PANEL} .sticky-rename-input`))
    const winRenameFi = await focusInfo(page, '.cat-tab')
    records.push({ check: 'window-rename-esc', winRenameGone, winRenameFi })
    if (!winRenameGone || winRenameFi.body || !winRenameFi.inWorkspace) {
      issues.push(makeIssue('sticky', 'L1', 'st-window-rename-esc-focus', '独立窗重命名按 Esc 后未关闭或焦点掉出工作区', JSON.stringify({ winRenameGone, winRenameFi })))
    }
    errorsAll.push(...win.errors)
    unhandled = unhandled.concat(await win.readUnhandled())
  } finally {
    await win.context.close()
  }

  for (const e of errorsAll) {
    if (/磁盘写入失败（模拟）/.test(e)) continue
    issues.push(makeIssue('sticky', 'L2', `st-err-${issues.length}`, '运行时报错', e))
  }

  return {
    name: 'sticky',
    title: '便签页改版',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: errorsAll,
    unhandledCommands: Array.from(new Set(unhandled)),
    data: { records, shots }
  }
}
