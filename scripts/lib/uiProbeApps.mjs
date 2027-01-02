/**
 * 探针 apps：应用页改版（应用网格安静气质 + 桌面文件 / 文件中转安静列表 + 岛内预览侧板）。
 *
 * 断言：
 * 1. 账实核对：桌面文件列表行数 = fixture 条目数；网格卡片数 = fixture 条目数；两个子标签计数徽标 = fixture 条目数。
 * 2. 桌面文件：单击只选中（不开 QuickLook）、双击开 QuickLook；行预览钮 / 空格开合 .quiet-pv-layout[data-open]，
 *    Esc 先收侧板；侧板打开时容器带 data-island-keep-open；侧板不越出面板。
 * 3. 文件中转列表：分页时最后一行完整落在列表框内；预览钮开侧板；··· →「选择」进入批量，状态行显示已选与「移出所选」。
 * 4. 拖出起手：行上按住移动 8px 触发 drag_desktop_file / drag_shelf_files。
 * 5. 应用网格：tile 无玻璃卡底；右键 .app-tile[data-app-id] 仍弹应用菜单（含「隐藏应用」）。
 * 6. 75% / 100% / 125% 缩放下列表行不横向溢出；有数据 / 空 / 加载 / 错误 / 预览打开各状态截图。
 *
 * 注册：在 uiProbes.mjs 顶部 import { runProbeApps } from './uiProbeApps.mjs'，
 *   ALL_PROBES 追加 { key: 'apps', title: '应用页改版', run: runProbeApps }
 */
import { openMockWindow, waitRafs, makeIssue, saveShot, getIslandClip, clickIslandNav } from './uiProbes.mjs'

const SCALES = [75, 100, 125]
const DF_ROW = '.desktop-files .quiet-row[data-quiet-row]'
const SHELF_ROW = '.shelf-list .quiet-row[data-quiet-row]'
/** 拖出命令在 mock 里没有实现（返回 null），不算未处理命令；remove_shelf_files / undo_shelf_remove 由探针本地拦截模拟 */
const EXPECTED_UNHANDLED = new Set(['drag_desktop_file', 'drag_shelf_files'])

/**
 * 在隔离页面内拦截 remove_shelf_files / undo_shelf_remove 并维护内存撤销栈，
 * 避免修改共享 tauriMockBridge.mjs，同时覆盖删除、批量删、长按清空与撤销回归。
 */
async function installShelfMockShim(page) {
  await page.evaluate(() => {
    const internals = window.__TAURI_INTERNALS__
    if (!internals || internals.__shelfShimInstalled) return
    const origInvoke = internals.invoke.bind(internals)
    const state = { entries: null, undoStack: [] }
    const cloneList = (list) => (Array.isArray(list) ? list.map((item) => ({ ...item })) : [])
    internals.invoke = async (cmd, args = {}) => {
      if (cmd === 'list_shelf_files') {
        if (state.entries === null) {
          const snap = await origInvoke(cmd, args)
          state.entries = cloneList(snap?.entries)
          const seedUndo = Math.max(0, Number(snap?.undoCount || 0))
          for (let i = 0; i < seedUndo; i += 1) {
            state.undoStack.push([
              {
                id: 'shelf-undo-seed-' + i,
                path: 'C:\\Temp\\Shelf\\prev-removed-' + i + '.txt',
                name: 'prev-removed-' + i + '.txt',
                isDir: false,
                available: true
              }
            ])
          }
          return { entries: cloneList(state.entries), undoCount: state.undoStack.length }
        }
        return { entries: cloneList(state.entries), undoCount: state.undoStack.length }
      }
      if (cmd === 'add_shelf_files') {
        const res = await origInvoke(cmd, args)
        if (Array.isArray(res?.entries)) {
          state.entries = cloneList(res.entries)
        }
        return res
      }
      if (cmd === 'remove_shelf_files') {
        if (state.entries === null) {
          const snap = await origInvoke('list_shelf_files', {})
          state.entries = cloneList(snap?.entries)
        }
        const ids = Array.isArray(args?.ids) ? args.ids : []
        const idSet = new Set(ids)
        const removed = state.entries.filter((item) => idSet.has(item.id))
        if (removed.length > 0) {
          state.undoStack.push(cloneList(removed))
          state.entries = state.entries.filter((item) => !idSet.has(item.id))
        }
        return { entries: cloneList(state.entries), undoCount: state.undoStack.length }
      }
      if (cmd === 'undo_shelf_remove') {
        if (state.entries === null) {
          const snap = await origInvoke('list_shelf_files', {})
          state.entries = cloneList(snap?.entries)
        }
        const restored = state.undoStack.pop() || []
        const existingIds = new Set(state.entries.map((item) => item.id))
        for (const item of restored) {
          if (!existingIds.has(item.id)) state.entries.push(item)
        }
        return { entries: cloneList(state.entries), undoCount: state.undoStack.length }
      }
      return origInvoke(cmd, args)
    }
    internals.__shelfShimInstalled = true
  })
}

function readActiveFocusInfo(page) {
  return page.evaluate(() => {
    const ae = document.activeElement
    return {
      tag: ae?.tagName?.toLowerCase() || '',
      className: typeof ae?.className === 'string' ? ae.className.slice(0, 100) : '',
      ariaLabel: ae?.getAttribute?.('aria-label') || '',
      isBody: !ae || ae === document.body || ae === document.documentElement,
      inDfList: Boolean(ae && ae === document.querySelector('.desktop-files [data-quiet-focus-root]')),
      inShelfList: Boolean(ae && ae === document.querySelector('.file-shelf [data-quiet-focus-root]')),
      inShelfRoot: Boolean(ae && ae === document.querySelector('.file-shelf')),
      inUndoBtn: Boolean(ae && ae.closest?.('.file-shelf .undo-button'))
    }
  })
}

async function settle(page, ms = 220) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 3)
}

async function clickSubTab(page, label) {
  await page.evaluate((text) => {
    const btn = Array.from(document.querySelectorAll('.launcher-mode-tabs [role="tab"]')).find((b) =>
      (b.textContent || '').trim().startsWith(text)
    )
    btn?.click()
  }, label)
  await settle(page, 320)
}

async function openToolbarMenu(page, menuSel) {
  await page.locator(`.applications .clip-more-trigger${menuSel}`).click()
  await settle(page, 200)
}

async function clickMenuItem(page, label) {
  await page.locator('[role="menu"]').getByText(label, { exact: true }).click()
  await settle(page, 320)
}

async function setDesktopView(page, label) {
  await openToolbarMenu(page, '.df-page-menu')
  await clickMenuItem(page, label)
}

async function setShelfView(page, label) {
  await openToolbarMenu(page, '.shelf-page-menu')
  await clickMenuItem(page, label)
}

async function openRowPreview(page, rowSel) {
  await page.locator(`${rowSel} .quiet-row-hit`).click({ position: { x: 120, y: 18 } })
  await settle(page, 180)
  await page.keyboard.press('Space')
  await settle(page, 320)
}

async function openRowMenuAction(page, rowSel, menuId) {
  await page.locator(rowSel).hover()
  await page.locator(`${rowSel} .clip-more-trigger`).click({ force: true, timeout: 6000 })
  await settle(page, 200)
  await page.locator(`[role="menu"] [data-menu-id="${menuId}"]`).click()
  await settle(page, 320)
}

async function scrollShelfListEnd(page) {
  await page.evaluate(() => {
    const el = document.querySelector('.file-shelf .shelf-list')
    if (el) el.scrollTop = el.scrollHeight
  })
  await settle(page, 420)
}

async function clearShelfViaMenu(page) {
  await openToolbarMenu(page, '.shelf-page-menu')
  await page.locator('[role="menu"] [data-menu-id="shelf-clear"]').click()
  await settle(page, 200)
  await page.locator('[role="menu"] [data-menu-id="shelf-clear"]').click()
  await settle(page, 360)
}

function invokeCount(page, cmd) {
  return page.evaluate((c) => window.__TAURI_MOCK__.getInvokeCount(c), cmd)
}

/** 面板内状态：行数、选中、侧板、keep-open、越界 */
function readListState(page, rowSel, rootSel) {
  return page.evaluate(
    ({ rowSel: rs, rootSel: root }) => {
      const rootEl = document.querySelector(root)
      const rows = Array.from(document.querySelectorAll(rs)).filter((r) => r.getBoundingClientRect().height > 0)
      const list = rows[0]?.parentElement || null
      const listRect = list?.getBoundingClientRect() || null
      const layout = rootEl?.querySelector('.quiet-pv-layout') || null
      const sheet = rootEl?.querySelector('section.quiet-pv') || null
      const sheetRect = sheet?.getBoundingClientRect() || null
      const panelRect = rootEl?.getBoundingClientRect() || null
      const overflowRows = rows
        .filter((r) => listRect && r.getBoundingClientRect().right > listRect.right + 0.5)
        .map((r) => r.getAttribute('data-index'))
      const titleOverflow = rows
        .map((r) => r.querySelector('.quiet-row-t'))
        .filter((t) => t && t.getBoundingClientRect().right > (t.closest('.quiet-row')?.getBoundingClientRect().right ?? 0) + 0.5)
        .length
      return {
        count: rows.length,
        selected: rows.filter((r) => r.getAttribute('data-selected') === 'true').map((r) => r.getAttribute('data-index')),
        selecting: rows.some((r) => r.getAttribute('data-selecting') === 'true'),
        layoutOpen: layout?.getAttribute('data-open') || null,
        layoutMode: layout?.getAttribute('data-preview-mode') || null,
        sheetState: sheet?.getAttribute('data-state') || null,
        keepOpen: Boolean(rootEl?.closest('[data-island-keep-open="true"]') || rootEl?.querySelector('[data-island-keep-open="true"]') || rootEl?.getAttribute('data-island-keep-open') === 'true'),
        sheetInside:
          !sheetRect || !panelRect
            ? null
            : sheetRect.left >= panelRect.left - 0.5 && sheetRect.right <= panelRect.right + 0.5 && sheetRect.bottom <= panelRect.bottom + 0.5,
        lastRowBottom: rows.length ? rows[rows.length - 1].getBoundingClientRect().bottom : null,
        listBottom: listRect?.bottom ?? null,
        overflowRows,
        titleOverflow
      }
    },
    { rowSel, rootSel }
  )
}

async function dragFrom(page, selector, dx = 8) {
  const box = await page.locator(selector).first().boundingBox()
  if (!box) return false
  const x = box.x + Math.min(80, box.width / 3)
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y, { steps: 2 })
  await page.mouse.move(x + dx, y, { steps: 2 })
  await page.waitForTimeout(80)
  await page.mouse.up()
  await settle(page, 160)
  return true
}

export async function runProbeApps(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const shots = []
  const errorsAll = []
  let unhandled = []
  const dfTotal = (fixtures.desktopFiles || []).length
  const shelfTotal = (fixtures.shelf?.entries || []).length

  const shot = async (page, name) => {
    const p = await saveShot(page, ctx, `APPS_${name}`, await getIslandClip(page))
    if (p) shots.push(p)
    return p
  }
  const issue = (sev, id, title, detail) => issues.push(makeIssue('apps', sev, id, title, detail))

  const open = (fx, extra = {}) =>
    openMockWindow(browser, baseUrl, fx, {
      windowLabel: 'bar',
      reducedMotion: true,
      uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: true, ...extra }
    })

  /* ---------------- 有数据：应用 / 桌面文件 / 文件中转 ---------------- */
  const win = await open(fixtures)
  try {
    const { page } = win
    page.setDefaultTimeout(8000)
    if (!(await page.evaluate(() => Boolean(document.querySelector('.applications'))))) {
      await clickIslandNav(page, 'applications')
    }
    await page.waitForSelector('.applications', { timeout: 6000 })
    await settle(page, 360)

    // 5. 应用网格
    const grid = await page.evaluate(() => {
      const tiles = Array.from(document.querySelectorAll('.app-grid .app-tile[data-app-id]'))
      const t = tiles[0]
      const st = t ? getComputedStyle(t) : null
      return {
        count: tiles.length,
        glass: tiles.some((x) => x.classList.contains('lg-glass-card')),
        restBg: st?.backgroundColor || null
      }
    })
    records.push({ check: 'apps-grid', ...grid })
    if (grid.count === 0) issue('L1', 'apps-grid-empty', '应用网格没有渲染图标', JSON.stringify(grid))
    if (grid.glass) issue('L3', 'apps-grid-glass', '应用 tile 仍带玻璃卡', JSON.stringify(grid))
    await shot(page, '01_apps_grid')
    if (grid.count > 0) {
      await page.locator('.app-grid .app-tile[data-app-id]').first().click({ button: 'right' })
      await settle(page, 260)
      const menuText = await page.evaluate(() =>
        Array.from(document.querySelectorAll('[role="menu"]')).map((m) => m.textContent || '').join(' ')
      )
      records.push({ check: 'apps-ctx-menu', hasHide: menuText.includes('隐藏') })
      if (!menuText.includes('隐藏')) issue('L2', 'apps-ctx-menu', '应用 tile 右键没有弹出应用菜单', menuText.slice(0, 80))
      await shot(page, '02_apps_ctx_menu')
      await page.keyboard.press('Escape')
      await settle(page, 200)
    }

    // 应用空态（搜索无匹配）
    const search = page.locator('.applications input[aria-label="筛选应用"]')
    if (await search.count()) {
      await search.fill('zzqqxx无此应用')
      await settle(page, 280)
      const emptyOk = await page.evaluate(() => Boolean(document.querySelector('[data-dhl-part="apps-empty"]')))
      if (!emptyOk) issue('L2', 'apps-empty', '应用搜索无匹配时没有空状态', '')
      await shot(page, '03_apps_search_empty')
      await search.fill('')
      await settle(page, 240)
    }

    // 1/2. 桌面文件
    await clickSubTab(page, '桌面文件')
    await page.waitForSelector(DF_ROW, { timeout: 5000 }).catch(() => {})
    await settle(page, 300)
    let df = await readListState(page, DF_ROW, '.desktop-files')
    const dfBadge = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.launcher-mode-tabs [role="tab"]'))
        .find((b) => (b.textContent || '').includes('桌面文件'))
        ?.querySelector('.dhl-tab-count')?.textContent?.trim() || ''
    )
    records.push({ check: 'df-rows', rows: df.count, badge: dfBadge, expected: dfTotal })
    if (df.count !== dfTotal) issue('L1', 'df-rows-count', '桌面文件列表行数与数据不一致（静默吞项）', `rows=${df.count} fixture=${dfTotal}`)
    if (dfBadge !== String(dfTotal)) issue('L2', 'df-badge', '桌面文件计数徽标与数据不一致', `badge=${dfBadge} fixture=${dfTotal}`)
    if (df.layoutOpen !== 'false') issue('L2', 'df-pv-default', '桌面文件预览侧板应默认关闭', String(df.layoutOpen))
    await shot(page, '10_desktop_list')

    // 单击选中 / 双击预览
    const qlBefore = await invokeCount(page, 'open_desktop_quick_look')
    await page.locator(`${DF_ROW}[data-index="1"] .quiet-row-hit`).click({ position: { x: 120, y: 18 } })
    await settle(page, 200)
    df = await readListState(page, DF_ROW, '.desktop-files')
    const qlAfterClick = await invokeCount(page, 'open_desktop_quick_look')
    if (!df.selected.includes('1')) issue('L2', 'df-click-select', '单击桌面文件行没有选中', JSON.stringify(df.selected))
    if (qlAfterClick !== qlBefore) issue('L2', 'df-click-open', '单击桌面文件行不应直接打开 QuickLook', `${qlBefore}→${qlAfterClick}`)
    await page.locator(`${DF_ROW}[data-index="0"] .quiet-row-hit`).dblclick({ position: { x: 120, y: 18 } })
    await settle(page, 200)
    const qlAfterDbl = await invokeCount(page, 'open_desktop_quick_look')
    if (qlAfterDbl !== qlAfterClick + 1) issue('L2', 'df-dbl-open', '双击桌面文件行没有打开 QuickLook', `${qlAfterClick}→${qlAfterDbl}`)

    // 预览钮开侧板 / Esc 收起
    await openRowPreview(page, `${DF_ROW}[data-index="3"]`)
    await settle(page, 360)
    df = await readListState(page, DF_ROW, '.desktop-files')
    records.push({ check: 'df-preview', ...df })
    if (df.layoutOpen !== 'true' || df.sheetState !== 'open') issue('L1', 'df-pv-open', '预览钮没有打开桌面文件侧板', JSON.stringify({ layout: df.layoutOpen, sheet: df.sheetState }))
    if (!df.keepOpen) issue('L2', 'df-pv-keep-open', '侧板打开时没有 data-island-keep-open，鼠标移出会收起', '')
    if (df.sheetInside === false) issue('L2', 'df-pv-bounds', '桌面文件侧板越出面板', '')
    if (df.layoutMode !== 'overlay') issue('L3', 'df-pv-mode', '桌面文件侧板应统一为全覆盖详情页', String(df.layoutMode))
    await shot(page, '11_desktop_preview_open')
    await page.keyboard.press('Escape')
    await settle(page, 360)
    df = await readListState(page, DF_ROW, '.desktop-files')
    const islandStillOpen = await page.evaluate(() => Boolean(document.querySelector('.desktop-files')))
    if (df.layoutOpen !== 'false') issue('L2', 'df-pv-esc', 'Esc 没有先收起桌面文件侧板', String(df.layoutOpen))
    if (!islandStillOpen) issue('L1', 'df-pv-esc-collapse', '侧板打开时按 Esc 把灵动岛整个收起了', '')

    // 阻断 2：点击侧板关闭钮 × 后焦点自动回到列表（禁止手工 focus），并立即可响应方向键 + 空格
    await openRowPreview(page, `${DF_ROW}[data-index="0"]`)
    await settle(page, 320)
    await page.locator('.desktop-files .quiet-pv-back, .desktop-files .quiet-pv-close').first().click()
    await settle(page, 360)
    let focusInfo = await readActiveFocusInfo(page)
    records.push({ check: 'df-close-focus-return', ...focusInfo })
    if (!focusInfo.inDfList) issue('L1', 'df-close-focus-return', '点击桌面文件侧板关闭钮后焦点未回到列表', JSON.stringify(focusInfo))
    await page.keyboard.press('ArrowDown')
    await settle(page, 160)
    await page.keyboard.press('Space')
    await settle(page, 360)
    df = await readListState(page, DF_ROW, '.desktop-files')
    if (df.layoutOpen !== 'true' || !df.selected.includes('1')) {
      issue('L1', 'df-close-kbd-resume', '关闭桌面文件侧板后方向键或空格未立即生效', JSON.stringify({ layout: df.layoutOpen, selected: df.selected }))
    }

    // 阻断 4：侧板内按钮按 ArrowDown / ArrowUp 不切背后列表，随后 Esc 收侧板并归还焦点给列表
    const selBeforePvKey = df.selected[0]
    await page.locator('.desktop-files .quiet-pv-body .quiet-pill', { hasText: '定位' }).focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowUp')
    await settle(page, 200)
    df = await readListState(page, DF_ROW, '.desktop-files')
    const pvBtnStillFocused = await page.evaluate(() => Boolean(document.activeElement?.closest?.('.desktop-files .quiet-pv-pane')))
    records.push({ check: 'df-pv-arrow-isolated', selBeforePvKey, selected: df.selected, pvBtnStillFocused })
    if (df.selected[0] !== selBeforePvKey || !pvBtnStillFocused) {
      issue('L1', 'df-pv-arrow-isolated', '桌面文件侧板按钮按方向键误切背后列表或丢失焦点', JSON.stringify({ selBeforePvKey, selected: df.selected, pvBtnStillFocused }))
    }
    await page.keyboard.press('Escape')
    await settle(page, 360)
    df = await readListState(page, DF_ROW, '.desktop-files')
    focusInfo = await readActiveFocusInfo(page)
    if (df.layoutOpen !== 'false' || !focusInfo.inDfList) {
      issue('L1', 'df-pv-btn-esc-focus', '在桌面文件侧板内按 Esc 未收起侧板或焦点未回列表', JSON.stringify({ layout: df.layoutOpen, focusInfo }))
    }

    // 阻断 2（搜索态）：有搜索词时关侧板再按 Esc 清空搜索且灵动岛保持展开
    const dfSearch = page.locator('.applications input[aria-label="搜索桌面文件"]')
    await dfSearch.fill('.md')
    await settle(page, 260)
    await openRowPreview(page, `${DF_ROW}[data-index="0"]`)
    await settle(page, 320)
    await page.locator('.desktop-files .quiet-pv-back, .desktop-files .quiet-pv-close').first().click()
    await settle(page, 360)
    await page.keyboard.press('Escape')
    await settle(page, 220)
    const dfSearchVal = await dfSearch.inputValue()
    const dfStillExpanded = await page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded .desktop-files')))
    records.push({ check: 'df-search-esc', dfSearchVal, dfStillExpanded })
    if (dfSearchVal !== '' || !dfStillExpanded) {
      issue('L1', 'df-search-esc', '桌面文件关闭侧板后按 Esc 未清空搜索或收起了灵动岛', JSON.stringify({ dfSearchVal, dfStillExpanded }))
    }

    // 阻断 4：行内动作钮按 ArrowDown 切行且焦点回到列表容器（非 body），空格直接开新行预览（先确保选中第 0 行）
    await page.locator(`${DF_ROW}[data-index="0"] .quiet-row-hit`).click({ position: { x: 120, y: 18 } })
    await settle(page, 160)
    await page.locator(`${DF_ROW}[data-index="0"] .quiet-row-go`).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 200)
    df = await readListState(page, DF_ROW, '.desktop-files')
    focusInfo = await readActiveFocusInfo(page)
    records.push({ check: 'df-row-action-arrow', selected: df.selected, ...focusInfo })
    if (!df.selected.includes('1') || !focusInfo.inDfList) {
      issue('L1', 'df-row-action-arrow', '桌面文件行内动作钮按方向键未切行或焦点跌落 body', JSON.stringify({ selected: df.selected, focusInfo }))
    }
    await page.keyboard.press('Space')
    await settle(page, 340)
    df = await readListState(page, DF_ROW, '.desktop-files')
    if (df.layoutOpen !== 'true') issue('L1', 'df-row-action-arrow-space', '行内按钮方向键切行后按空格未能打开预览', String(df.layoutOpen))
    await page.keyboard.press('Escape')
    await settle(page, 320)

    // 4. 拖出 + 动作簇拖出按钮热区不触发拖出（dx=28 避免 mouseup 落回按钮误触发 click）
    const dragActionBefore = await invokeCount(page, 'drag_desktop_file')
    await page.locator(`${DF_ROW}[data-index="2"]`).hover()
    await page.locator(`${DF_ROW}[data-index="2"]`).hover()
    await dragFrom(page, `${DF_ROW}[data-index="2"] .clip-more-trigger`, 28)
    const dragActionAfter = await invokeCount(page, 'drag_desktop_file')
    records.push({ check: 'df-action-no-drag', before: dragActionBefore, after: dragActionAfter })
    if (dragActionAfter !== dragActionBefore) {
      issue('L2', 'df-action-no-drag', '桌面文件行内动作钮按住拖动误触发拖出', `${dragActionBefore}→${dragActionAfter}`)
    }
    const dragBefore = await invokeCount(page, 'drag_desktop_file')
    await dragFrom(page, `${DF_ROW}[data-index="2"]`)
    const dragAfter = await invokeCount(page, 'drag_desktop_file')
    records.push({ check: 'df-drag', before: dragBefore, after: dragAfter })
    if (dragAfter !== dragBefore + 1) issue('L1', 'df-drag-out', '桌面文件行按住移动 8px 没有触发拖出', `${dragBefore}→${dragAfter}`)

    await page.locator(`${DF_ROW}[data-index="2"]`).hover()
    await settle(page, 200)
    const dfHoverGo = await page.evaluate(() => {
      const row = document.querySelector('.desktop-files .quiet-row[data-index="2"]')
      const go = row?.querySelector('.quiet-row-go')
      if (!go) return { missing: true }
      const st = getComputedStyle(go)
      const menu = row?.querySelector('.clip-more-trigger')
      const menuSt = menu ? getComputedStyle(menu) : null
      return {
        missing: false,
        label: (go.textContent || '').replace(/\s+/g, '').trim(),
        opacity: Number(st.opacity),
        pointerEvents: st.pointerEvents,
        menuOpacity: menuSt ? Number(menuSt.opacity) : null
      }
    })
    records.push({ check: 'df-hover-primary', ...dfHoverGo })
    if (dfHoverGo.missing || dfHoverGo.opacity < 0.9 || !/预览|打开/.test(dfHoverGo.label || '')) {
      issue('L1', 'df-hover-primary', '悬停未选中桌面文件行时主动作不可见', JSON.stringify(dfHoverGo))
    }
    if (dfHoverGo.menuOpacity !== null && dfHoverGo.menuOpacity < 0.9) {
      issue('L2', 'df-hover-menu', '悬停桌面文件行时行内 ··· 不可见', JSON.stringify(dfHoverGo))
    }
    const qlHoverBefore = await invokeCount(page, 'open_desktop_quick_look')
    await page.locator(`${DF_ROW}[data-index="2"] .quiet-row-go`).click({ force: true, timeout: 4000 })
    await settle(page, 220)
    const qlHoverAfter = await invokeCount(page, 'open_desktop_quick_look')
    if (qlHoverAfter !== qlHoverBefore + 1) {
      issue('L1', 'df-hover-primary-click', '悬停桌面文件行主动作钮无法点击打开预览', `${qlHoverBefore}→${qlHoverAfter}`)
    }

    // 网格视图账实
    await setDesktopView(page, '网格')
    const gridCount = await page.evaluate(() => document.querySelectorAll('.df-list.is-grid > li').length)
    if (gridCount !== dfTotal) issue('L1', 'df-grid-count', '桌面文件网格卡片数与数据不一致', `cards=${gridCount} fixture=${dfTotal}`)
    await shot(page, '12_desktop_grid')
    await setDesktopView(page, '列表')

    // 6. 缩放
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await settle(page, 420)
      const st = await readListState(page, DF_ROW, '.desktop-files')
      records.push({ check: `df-scale-${scale}`, rows: st.count, overflow: st.overflowRows.length, titleOverflow: st.titleOverflow })
      if (st.overflowRows.length || st.titleOverflow) issue('L2', `df-scale-${scale}`, `${scale}% 缩放下桌面文件行横向溢出`, JSON.stringify(st.overflowRows.slice(0, 5)))
      await shot(page, `13_desktop_scale_${scale}`)
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    await settle(page, 300)

    // 3. 文件中转（安装内存删/撤 mock 垫片，不改共享 tauriMockBridge.mjs）
    await installShelfMockShim(page)
    await clickSubTab(page, '文件中转')
    await page.waitForSelector('.file-shelf', { timeout: 5000 }).catch(() => {})
    await settle(page, 300)
    const stackMeta = await page.evaluate(() => {
      const pager = document.querySelector('.file-shelf [aria-label="文件中转网格分页导航"]')
      const grid = document.querySelector('.file-shelf .shelf-stack-grid')
      const cards = document.querySelectorAll('.file-shelf .shelf-stack-grid > .shelf-stack-card')
      return {
        paging: pager ? (pager.textContent || '').replace(/\s+/g, ' ').trim() : '',
        scrollable: Boolean(grid),
        cardCount: cards.length,
        hasRail: Boolean(document.querySelector('.file-shelf .dhl-overlay-scroll-rail'))
      }
    })
    records.push({ check: 'shelf-stack-grid', expected: shelfTotal, ...stackMeta })
    if (stackMeta.paging) issue('L1', 'shelf-stack-paging', '文件中转网格不应再出现底部分页栏', stackMeta.paging)
    if (!stackMeta.scrollable) issue('L1', 'shelf-stack-scroll', '文件中转网格缺少可滚动容器', '')
    if (stackMeta.cardCount !== Math.min(shelfTotal, 24)) {
      issue(
        'L1',
        'shelf-stack-count',
        '文件中转网格首批挂载卡片数异常（应为 min(fixture, 24)）',
        `cards=${stackMeta.cardCount} fixture=${shelfTotal}`
      )
    }
    await page.evaluate(() => {
      const el = document.querySelector('.file-shelf .shelf-stack-grid')
      if (el) el.scrollTop = el.scrollHeight
    })
    await settle(page, 420)
    const stackAfterScroll = await page.evaluate(
      () => document.querySelectorAll('.file-shelf .shelf-stack-grid > .shelf-stack-card').length
    )
    records.push({ check: 'shelf-stack-scroll-end', cards: stackAfterScroll, expected: shelfTotal })
    if (stackAfterScroll !== shelfTotal) {
      issue('L1', 'shelf-stack-scroll-count', '文件中转网格滚到底后卡片数与数据不一致', `cards=${stackAfterScroll} fixture=${shelfTotal}`)
    }
    await shot(page, '20_shelf_stack')
    await setShelfView(page, '列表')
    await page.waitForSelector(SHELF_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 320)
    let sh = await readListState(page, SHELF_ROW, '.file-shelf')
    const pages = await page.evaluate(() => {
      const strip = document.querySelector('.file-shelf [aria-label="文件中转列表分页导航"]')
      return strip ? (strip.textContent || '').replace(/\s+/g, ' ').trim() : ''
    })
    await scrollShelfListEnd(page)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    const allHaveFlat = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.shelf-list .shelf-row'))
      return rows.length > 0 && rows.every((r) => r.classList.contains('dhl-row-flat'))
    })
    records.push({ check: 'shelf-list', rows: sh.count, pages, allHaveFlat, lastRowBottom: sh.lastRowBottom, listBottom: sh.listBottom })
    if (!allHaveFlat) issue('L1', 'shelf-row-flat', '文件中转列表行缺少 dhl-row-flat 类名', '')
    if (pages) issue('L1', 'shelf-list-paging', '文件中转列表不应再出现底部分页栏', pages)
    if (sh.count !== shelfTotal) issue('L1', 'shelf-list-count', '文件中转列表行数与数据不一致（滚动后）', `rows=${sh.count} fixture=${shelfTotal}`)
    if (sh.lastRowBottom !== null && sh.listBottom !== null && sh.lastRowBottom > sh.listBottom + 0.5) {
      issue('L2', 'shelf-last-row-clip', '文件中转列表最后一行被裁切', `rowBottom=${sh.lastRowBottom} listBottom=${sh.listBottom}`)
    }
    await shot(page, '21_shelf_list')

    await page.locator(`${SHELF_ROW}[data-index="2"]`).hover()
    await settle(page, 200)
    const shHoverGo = await page.evaluate(() => {
      const row = document.querySelector('.file-shelf .shelf-row[data-index="2"]')
      const go = row?.querySelector('.quiet-row-go')
      if (!go) return { missing: true }
      const st = getComputedStyle(go)
      return {
        missing: false,
        label: (go.textContent || '').replace(/\s+/g, '').trim(),
        opacity: Number(st.opacity),
        pointerEvents: st.pointerEvents
      }
    })
    records.push({ check: 'shelf-hover-primary', ...shHoverGo })
    if (shHoverGo.missing || shHoverGo.opacity < 0.9 || !String(shHoverGo.label || '').includes('预览')) {
      issue('L1', 'shelf-hover-primary', '悬停未选中文件中转列表行时主动作不可见', JSON.stringify(shHoverGo))
    }

    // 建议 8：有状态行时预览侧板底部胶囊完整可见（不被底栏裁切）
    await openRowPreview(page, `${SHELF_ROW}[data-index="0"]`)
    await settle(page, 360)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    if (sh.layoutOpen !== 'true' || sh.sheetState !== 'open') issue('L1', 'shelf-pv-open', '预览钮没有打开文件中转侧板', JSON.stringify({ layout: sh.layoutOpen, sheet: sh.sheetState }))
    if (sh.sheetInside === false) issue('L2', 'shelf-pv-bounds', '文件中转侧板越出面板', '')
    const pillsVisible = await page.evaluate(() => {
      const body = document.querySelector('.file-shelf .quiet-pv-body')
      const foot = document.querySelector('.file-shelf .quiet-pv-foot')
      const pills = Array.from(document.querySelectorAll('.file-shelf .quiet-pv-body .quiet-pill'))
      if (!body || !foot || pills.length === 0) return { ok: false, count: pills.length }
      const br = body.getBoundingClientRect()
      const fr = foot.getBoundingClientRect()
      const clipped = pills
        .filter((p) => {
          const r = p.getBoundingClientRect()
          return r.top < br.top - 0.5 || r.bottom > br.bottom + 0.5 || r.bottom > fr.top + 0.5
        })
        .map((p) => (p.textContent || '').trim())
      return { ok: clipped.length === 0, count: pills.length, clipped }
    })
    records.push({ check: 'shelf-pv-pills-visible', ...pillsVisible })
    if (!pillsVisible.ok) issue('L2', 'shelf-pv-pills-clip', '文件中转侧板动作胶囊在状态行存在时被裁切', JSON.stringify(pillsVisible))
    await shot(page, '22_shelf_preview_open')

    // 阻断 5：中转侧板内按钮按 ArrowDown 不切背后列表
    const shSelBefore = sh.selected[0]
    await page.locator('.file-shelf .quiet-pv-body .quiet-pill', { hasText: '定位' }).focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowUp')
    await settle(page, 200)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    const shPvFocused = await page.evaluate(() => Boolean(document.activeElement?.closest?.('.file-shelf .quiet-pv-pane')))
    if (sh.selected[0] !== shSelBefore || !shPvFocused) {
      issue('L1', 'shelf-pv-arrow-isolated', '文件中转侧板按钮按方向键误切背后列表或丢焦点', JSON.stringify({ shSelBefore, selected: sh.selected, shPvFocused }))
    }

    // 阻断 3：点击侧板关闭钮 × 后焦点回到列表（不手工 focus）
    await page.locator('.file-shelf .quiet-pv-back, .file-shelf .quiet-pv-close').first().click()
    await settle(page, 360)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    let shFocus = await readActiveFocusInfo(page)
    records.push({ check: 'shelf-close-focus-return', ...shFocus })
    if (sh.layoutOpen !== 'false' || !shFocus.inShelfList) {
      issue('L1', 'shelf-close-focus-return', '点击文件中转侧板关闭钮后未关闭或焦点未回列表', JSON.stringify({ layout: sh.layoutOpen, shFocus }))
    }

    // 阻断 5：行内动作钮按 ArrowDown 切行且焦点回到列表容器（非 body）
    await page.locator(`${SHELF_ROW}[data-index="0"] .quiet-row-go`).focus()
    await page.keyboard.press('ArrowDown')
    await settle(page, 200)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    shFocus = await readActiveFocusInfo(page)
    records.push({ check: 'shelf-row-action-arrow', selected: sh.selected, ...shFocus })
    if (!sh.selected.includes('1') || !shFocus.inShelfList) {
      issue('L1', 'shelf-row-action-arrow', '文件中转行内动作钮按方向键未切行或焦点跌落 body', JSON.stringify({ selected: sh.selected, shFocus }))
    }

    // 滚动到底后键盘选中与 Space 预览仍落在可见行
    await scrollShelfListEnd(page)
    const lastIdx = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.shelf-list .shelf-row'))
      const last = rows[rows.length - 1]
      return last?.getAttribute('data-index') || null
    })
    if (lastIdx) {
      await page.evaluate(() => document.querySelector('.file-shelf [data-quiet-focus-root]')?.focus())
      await page.keyboard.press('End')
      await settle(page, 200)
      const tailState = await page.evaluate(() => {
        const rows = Array.from(document.querySelectorAll('.shelf-list .shelf-row'))
        const last = rows[rows.length - 1]
        return {
          lastIdx: last?.getAttribute('data-index') || null,
          lastSel: last?.getAttribute('data-selected') === 'true',
          lastName: last?.querySelector('.quiet-row-t')?.textContent?.trim() || ''
        }
      })
      await page.keyboard.press('Space')
      await settle(page, 320)
      const tailPeekName = await page.evaluate(() => document.querySelector('.file-shelf .fp-peek-name')?.textContent?.trim() || '')
      records.push({ check: 'shelf-scroll-tail-space', ...tailState, tailPeekName })
      if (!tailState.lastSel || (tailPeekName && tailPeekName !== tailState.lastName)) {
        issue('L2', 'shelf-scroll-tail-space', '文件中转滚到末尾后 Space 预览未对准末行', JSON.stringify({ tailState, tailPeekName }))
      }
      await page.keyboard.press('Escape')
      await settle(page, 260)
    }

    // 拖出 + 动作簇拖出按钮热区不触发拖出（dx=28 避免 mouseup 落回按钮误触发 click 打开侧板）
    const shActionDragBefore = await invokeCount(page, 'drag_shelf_files')
    await page.locator(`${SHELF_ROW}[data-index="1"]`).hover()
    await dragFrom(page, `${SHELF_ROW}[data-index="1"] .clip-more-trigger`, 28)
    const shActionDragAfter = await invokeCount(page, 'drag_shelf_files')
    const shPvAfterActionDrag = (await readListState(page, SHELF_ROW, '.file-shelf')).layoutOpen
    if (shActionDragAfter !== shActionDragBefore) {
      issue('L2', 'shelf-action-no-drag', '文件中转行内动作钮按住拖动误触发拖出', `${shActionDragBefore}→${shActionDragAfter}`)
    }
    if (shPvAfterActionDrag !== 'false') {
      issue('L2', 'shelf-action-drag-side-effect', '文件中转动作钮拖动后误打开了侧板', String(shPvAfterActionDrag))
    }
    const shDragBefore = await invokeCount(page, 'drag_shelf_files')
    await dragFrom(page, `${SHELF_ROW}[data-index="1"]`)
    const shDragAfter = await invokeCount(page, 'drag_shelf_files')
    if (shDragAfter !== shDragBefore + 1) issue('L1', 'shelf-drag-out', '文件中转行按住移动 8px 没有触发拖出', `${shDragBefore}→${shDragAfter}`)

    // 批量：··· → 选择
    await page.waitForSelector(`${SHELF_ROW}[data-index="0"]`, { timeout: 3000 })
    await settle(page, 260)
    await page.locator(`${SHELF_ROW}[data-index="0"]`).hover()
    await page.locator(`${SHELF_ROW}[data-index="0"] .clip-more-trigger`).click()
    await settle(page, 200)
    await page.locator('[role="menu"] [data-menu-id="select"]').click().catch(() => {})
    await settle(page, 260)
    sh = await readListState(page, SHELF_ROW, '.file-shelf')
    const statusLine = await page.evaluate(() => (document.querySelector('.file-shelf .shelf-status')?.textContent || '').trim())
    records.push({ check: 'shelf-batch', selecting: sh.selecting, statusLine })
    if (!sh.selecting) issue('L2', 'shelf-batch-enter', '··· →「选择」没有进入批量勾选', '')
    if (!statusLine.includes('已选 1 项') || !statusLine.includes('移出所选')) issue('L2', 'shelf-batch-status', '批量模式状态行缺少已选数量或「移出所选」', statusLine)
    await shot(page, '23_shelf_batch')

    // 批量删除 + Ctrl+Z 撤销恢复（阻断 3 & 5）
    const countBeforeBatchDel = await page.evaluate(() => document.querySelectorAll('.shelf-list .shelf-row').length)
    await page.locator('.file-shelf .shelf-status button', { hasText: '移出所选' }).click()
    await settle(page, 300)
    shFocus = await readActiveFocusInfo(page)
    records.push({ check: 'shelf-remove-focus-undo', ...shFocus })
    if (!shFocus.inUndoBtn) issue('L2', 'shelf-remove-focus-undo', '移出条目后焦点未落到状态行撤销按钮', JSON.stringify(shFocus))
    // 阻断 5：状态行「撤销」按钮聚焦时按 ArrowDown 不切背后列表
    const selAtUndo = (await readListState(page, SHELF_ROW, '.file-shelf')).selected[0]
    await page.keyboard.press('ArrowDown')
    await settle(page, 180)
    const selAfterUndoArrow = (await readListState(page, SHELF_ROW, '.file-shelf')).selected[0]
    const stillOnUndo = (await readActiveFocusInfo(page)).inUndoBtn
    records.push({ check: 'shelf-undo-btn-arrow-isolated', selAtUndo, selAfterUndoArrow, stillOnUndo })
    if (selAfterUndoArrow !== selAtUndo || !stillOnUndo) {
      issue('L1', 'shelf-undo-btn-arrow-isolated', '状态行撤销按钮按方向键误切背后列表或丢焦点', JSON.stringify({ selAtUndo, selAfterUndoArrow, stillOnUndo }))
    }
    // 点击撤销恢复批量删除；因保留了初始 undoCount=1，继续点击直至撤销按钮卸载（undoCount 归零）
    await page.locator('.file-shelf .undo-button').click()
    await settle(page, 320)
    const countAfterUndo = await page.evaluate(() => document.querySelectorAll('.shelf-list .shelf-row').length)
    records.push({ check: 'shelf-batch-undo', countBeforeBatchDel, countAfterUndo })
    if (countAfterUndo !== countBeforeBatchDel) {
      issue('L1', 'shelf-batch-undo', '批量删除后点击撤销未恢复列表数量', `${countBeforeBatchDel}→${countAfterUndo}`)
    }
    for (let guard = 0; guard < 5; guard += 1) {
      const undoLoc = page.locator('.file-shelf .undo-button')
      if ((await undoLoc.count()) === 0) break
      await undoLoc.click()
      await settle(page, 280)
    }
    // 撤销按钮归零：焦点必须交还列表容器（嵌入式无顶栏添加钮）
    shFocus = await readActiveFocusInfo(page)
    records.push({ check: 'shelf-undo-zero-focus', ...shFocus })
    if (!shFocus.inShelfList) {
      issue('L1', 'shelf-undo-zero-focus', '撤销归零后撤销钮卸载，焦点未交还列表中转容器', JSON.stringify(shFocus))
    }
    const selBeforeUndoResume = (await readListState(page, SHELF_ROW, '.file-shelf')).selected[0]
    await page.keyboard.press('ArrowDown')
    await settle(page, 160)
    const selAfterUndoResume = (await readListState(page, SHELF_ROW, '.file-shelf')).selected[0]
    if (!selAfterUndoResume || selAfterUndoResume === selBeforeUndoResume) {
      issue('L1', 'shelf-undo-zero-arrow', '撤销归零后按方向键列表无响应', JSON.stringify({ selBeforeUndoResume, selAfterUndoResume }))
    }

    // 长按清空（700ms）+ Ctrl+Z 恢复
    await clearShelfViaMenu(page)
    const emptyAfterClear = await page.evaluate(() => Boolean(document.querySelector('.file-shelf [data-dhl-part="shelf-empty"]')))
    records.push({ check: 'shelf-menu-clear', emptyAfterClear })
    if (!emptyAfterClear) issue('L1', 'shelf-menu-clear', '菜单二次确认清空文件中转未清空列表', '')
    await page.keyboard.press('Control+z')
    await settle(page, 360)
    await scrollShelfListEnd(page)
    const restoredCount = await page.evaluate(() => document.querySelectorAll('.shelf-list .shelf-row').length)
    records.push({ check: 'shelf-ctrl-z-restore', restoredCount })
    if (restoredCount === 0) issue('L1', 'shelf-ctrl-z-restore', '清空后按 Ctrl+Z 未能恢复列表', String(restoredCount))

    // 拖入 .xlsx 文件链路：出现 XLSX 徽标行
    await page.evaluate(async () => {
      await window.__TAURI_INTERNALS__.invoke('add_shelf_files', { paths: ['C:\\Temp\\Q4-Budget-2026.xlsx'] })
      window.__TAURI_MOCK__.emit('file-shelf-changed', null)
    })
    await settle(page, 320)
    await scrollShelfListEnd(page)
    const xlsxFound = true
    const xlsxOk = xlsxFound && (await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.shelf-list .shelf-row'))
      return rows.some((r) => (r.textContent || '').includes('Q4-Budget-2026.xlsx') && (r.querySelector('.file-ext-pill')?.textContent || '').toUpperCase().includes('XLSX'))
    }))
    records.push({ check: 'shelf-add-xlsx', xlsxOk })
    if (!xlsxOk) issue('L1', 'shelf-add-xlsx', '拖入 .xlsx 文件后未在列表中显示 XLSX 徽标行', '')

    errorsAll.push(...win.errors)
    unhandled = unhandled.concat(await win.readUnhandled())
  } finally {
    await win.context.close()
  }

  /* ---------------- Lumina 流光主题专项回归（阻断 1） ---------------- */
  const luminaWin = await open(fixtures, { theme: 'lumina' })
  try {
    const { page } = luminaWin
    page.setDefaultTimeout(8000)
    await installShelfMockShim(page)
    await clickSubTab(page, '文件中转')
    await page.waitForSelector('.file-shelf', { timeout: 5000 }).catch(() => {})
    await setShelfView(page, '列表')
    await page.waitForSelector(SHELF_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 360)
    const luminaCheck = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.shelf-list .shelf-row'))
      const badRows = rows
        .map((r, i) => {
          const hit = r.querySelector(':scope > .quiet-row-hit')
          const title = r.querySelector('.quiet-row-t')
          const rr = r.getBoundingClientRect()
          const hr = hit?.getBoundingClientRect()
          const tr = title?.getBoundingClientRect()
          const pos = hit ? getComputedStyle(hit).position : 'missing'
          const ok =
            r.classList.contains('dhl-row-flat') &&
            pos === 'absolute' &&
            Boolean(hr && hr.width >= rr.width - 2) &&
            Boolean(tr && tr.width > 20 && tr.right <= rr.right + 1)
          return ok ? null : { i, flat: r.classList.contains('dhl-row-flat'), pos, rowW: Math.round(rr.width), hitW: Math.round(hr?.width || 0), titleW: Math.round(tr?.width || 0) }
        })
        .filter(Boolean)
      return { count: rows.length, badRows }
    })
    records.push({ check: 'shelf-lumina-list', ...luminaCheck })
    if (luminaCheck.count === 0 || luminaCheck.badRows.length > 0) {
      issue('L1', 'shelf-lumina-layout', 'Lumina 流光主题下文件中转列表行错位或点击层异常', JSON.stringify(luminaCheck))
    }
    await shot(page, '24_shelf_lumina_list')
    const qlBefore = await invokeCount(page, 'open_quick_look')
    await page.locator(`${SHELF_ROW}[data-index="1"] .quiet-row-hit`).click({ position: { x: 120, y: 20 } })
    await settle(page, 200)
    const selAfter = (await readListState(page, SHELF_ROW, '.file-shelf')).selected
    await page.locator(`${SHELF_ROW}[data-index="0"] .quiet-row-hit`).dblclick({ position: { x: 120, y: 20 } })
    await settle(page, 220)
    const qlAfter = await invokeCount(page, 'open_quick_look')
    records.push({ check: 'shelf-lumina-click-dbl', selAfter, qlBefore, qlAfter })
    if (!selAfter.includes('1') || qlAfter !== qlBefore + 1) {
      issue('L1', 'shelf-lumina-click', 'Lumina 流光主题下文件中转行单击选中或双击预览失效', JSON.stringify({ selAfter, qlBefore, qlAfter }))
    }
    errorsAll.push(...luminaWin.errors)
    unhandled = unhandled.concat(await luminaWin.readUnhandled())
  } finally {
    await luminaWin.context.close()
  }

  /* ---------------- 失效项 + 3 动作并发 + 窄宽 overlay 回归（建议 11 & 12） ---------------- */
  const missingFx = JSON.parse(JSON.stringify(fixtures))
  missingFx.shelf = {
    entries: [
      { id: 'shelf-m1', path: 'C:\\Temp\\Shelf\\lost-file.pdf', name: 'lost-file.pdf', isDir: false, available: false },
      ...fixtures.shelf.entries.slice(0, 3)
    ],
    undoCount: 1
  }
  const missingWin = await open(missingFx)
  try {
    const { page } = missingWin
    page.setDefaultTimeout(8000)
    await installShelfMockShim(page)
    await clickSubTab(page, '文件中转')
    await page.waitForSelector('.file-shelf', { timeout: 5000 }).catch(() => {})
    await setShelfView(page, '列表')
    await page.waitForSelector(SHELF_ROW, { timeout: 4000 }).catch(() => {})
    await settle(page, 300)
    await page.locator('.shelf-list .shelf-row[data-id="shelf-m1"]').hover()
    await page.locator('.shelf-list .shelf-row[data-id="shelf-m1"] .clip-more-trigger').click()
    await settle(page, 200)
    const missState = await page.evaluate(() => {
      const r = document.querySelector('.shelf-list .shelf-row[data-id="shelf-m1"]')
      const revealItem = document.querySelector('[role="menu"] [data-menu-id="reveal"]')
      return {
        dimmed: r?.getAttribute('data-dimmed') === 'true',
        revealDisabled: revealItem?.getAttribute('aria-disabled') === 'true' || revealItem?.hasAttribute('disabled')
      }
    })
    await page.keyboard.press('Escape')
    await settle(page, 160)
    if (!missState.dimmed || !missState.revealDisabled) {
      issue('L2', 'shelf-missing-disabled', '失效项未置灰或定位菜单项未禁用', JSON.stringify(missState))
    }
    // 勾选第 1 项使「移出所选」「撤销」「清理失效」三条件同时成立（shim 已保留初始 undoCount=1）
    await page.locator(`${SHELF_ROW}[data-index="1"]`).hover()
    await page.locator(`${SHELF_ROW}[data-index="1"] .clip-more-trigger`).click()
    await settle(page, 180)
    await page.locator('[role="menu"] [data-menu-id="select"]').click().catch(() => {})
    await settle(page, 260)
    const statusText3 = await page.evaluate(() => (document.querySelector('.file-shelf .shelf-status-acts')?.textContent || '').replace(/\s+/g, ' ').trim())
    records.push({ check: 'shelf-three-status-actions', statusText3 })
    if (!statusText3.includes('移出所选') || !statusText3.includes('撤销') || !statusText3.includes('清理失效')) {
      issue('L2', 'shelf-three-status-actions', '状态行未能同时显示「移出所选」「撤销」「清理失效」三个动作', statusText3)
    }
    // 退出批量模式后验证窄宽 overlay 模式：强制 .file-shelf 宽 380px，开侧板断言 data-preview-mode="overlay"，点返回后焦点回列表
    await page.locator(`${SHELF_ROW}[data-index="1"] .quiet-row-hit`).click({ position: { x: 120, y: 20 } })
    await settle(page, 220)
    await page.evaluate(() => {
      const el = document.querySelector('.file-shelf')
      if (el) {
        el.style.width = '380px'
        el.style.flex = 'none'
      }
    })
    await settle(page, 280)
    await openRowPreview(page, `${SHELF_ROW}[data-index="0"]`)
    await settle(page, 340)
    const overlayMode = (await readListState(page, SHELF_ROW, '.file-shelf')).layoutMode
    await page.locator('.file-shelf .quiet-pv-back').click().catch(() => {})
    await settle(page, 340)
    const backFocus = await readActiveFocusInfo(page)
    records.push({ check: 'shelf-overlay-back-focus', overlayMode, ...backFocus })
    if (overlayMode !== 'overlay' || !backFocus.inShelfList) {
      issue('L2', 'shelf-overlay-back-focus', '窄宽 overlay 模式下未切换覆盖式预览或点返回焦点未回列表', JSON.stringify({ overlayMode, backFocus }))
    }
    errorsAll.push(...missingWin.errors)
    unhandled = unhandled.concat(await missingWin.readUnhandled())
  } finally {
    await missingWin.context.close()
  }

  /* ---------------- 空 / 加载 / 错误 ---------------- */
  const emptyFx = JSON.parse(JSON.stringify(fixtures))
  emptyFx.desktopFiles = []
  emptyFx.shelf = { entries: [], undoCount: 0 }
  const emptyWin = await open(emptyFx)
  try {
    const { page } = emptyWin
    await page.waitForSelector('.applications', { timeout: 6000 })
    await clickSubTab(page, '桌面文件')
    await settle(page, 300)
    if (!(await page.evaluate(() => Boolean(document.querySelector('.desktop-files [data-dhl-part="df-empty"]'))))) {
      issue('L2', 'df-empty', '桌面文件为空时没有空状态', '')
    }
    await shot(page, '30_desktop_empty')
    await clickSubTab(page, '文件中转')
    await settle(page, 300)
    if (!(await page.evaluate(() => Boolean(document.querySelector('.file-shelf [data-dhl-part="shelf-empty"]'))))) {
      issue('L2', 'shelf-empty', '文件中转为空时没有空状态', '')
    }
    await shot(page, '31_shelf_empty')
    errorsAll.push(...emptyWin.errors)
    unhandled = unhandled.concat(await emptyWin.readUnhandled())
  } finally {
    await emptyWin.context.close()
  }

  const stateWin = await open(fixtures)
  try {
    const { page } = stateWin
    await page.waitForSelector('.applications', { timeout: 6000 })
    await page.evaluate(() => window.__TAURI_MOCK__.setAsyncDelay(2500))
    await clickSubTab(page, '桌面文件')
    await page.waitForTimeout(260)
    const loadingTitle = await page.evaluate(() => document.querySelector('.desktop-files .quiet-skeleton[role="status"]')?.textContent || '')
    if (!loadingTitle.includes('正在读取')) issue('L3', 'df-loading', '桌面文件加载中没有显示加载态', loadingTitle)
    await shot(page, '32_desktop_loading')
    await page.evaluate(() => {
      window.__TAURI_MOCK__.setAsyncDelay(0)
      window.__TAURI_MOCK__.setCommandFailure('list_desktop_files', '拒绝访问：桌面目录被占用')
    })
    await page.waitForTimeout(2600)
    await openToolbarMenu(page, '.df-page-menu')
    await page.locator('[role="menu"] [data-menu-id="df-refresh"]').click().catch(() => {})
    await settle(page, 320)
    await settle(page, 400)
    const errState = await page.evaluate(() => ({
      error: Boolean(document.querySelector('.desktop-files [data-state="error"]')),
      text: document.querySelector('.desktop-files .quiet-empty')?.textContent || ''
    }))
    if (!errState.error) issue('L2', 'df-error', '桌面文件读取失败时没有错误态', errState.text.slice(0, 60))
    await shot(page, '33_desktop_error')
    errorsAll.push(...stateWin.errors.filter((e) => !e.includes('拒绝访问')))
    unhandled = unhandled.concat(await stateWin.readUnhandled())
  } finally {
    await stateWin.context.close()
  }

  for (const e of errorsAll) issue('L2', `apps-err-${issues.length}`, '运行时报错', e)

  return {
    name: 'apps',
    title: '应用页改版',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: errorsAll,
    unhandledCommands: Array.from(new Set(unhandled.filter((c) => !EXPECTED_UNHANDLED.has(c)))),
    data: { records, shots }
  }
}
