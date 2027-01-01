/**
 * 探针 routing：分流页安静列表改版的结构、账实、键盘、浮层层级与缩放回归。
 *
 * 断言：
 * 1. 账实核对：网站 / 应用 / 域名规则 / 应用规则 / 订阅 5 个列表的 .quiet-row[data-quiet-row] 行数 = 夹具条数；
 *    页签计数（规则 = 域名 + 应用、订阅 = 订阅数）与子切换计数 = 行数；
 * 2. 键盘：列表聚焦后 ↓ 移动选中；网站 ↵ 打开级联；级联内 ↓ 移动节点光标、← 切到订阅栏、Esc 关闭；
 *    应用行空格打开子域名侧板、Esc 关闭；规则行 ↵ 打开编辑侧板，侧板内点出口打开级联且级联压在侧板之上，
 *    Esc 先关级联再关侧板；
 * 3. 状态入口打开状态侧板、更多菜单打开脚本侧板；
 * 4. 空 / 加载 / 错误：未连接（含错误文案 + 重试）、首读骨架、无规则、筛选无果、无订阅、无流量各自出现对应空状态；
 * 5. 75%–125% 缩放 × 4 页签：页头两行控件互不重叠、不被截断、不横向溢出；列表行主体不压行尾控件；
 * 各状态截图存到 ctx.shotDir（routing_*.png）。
 *
 * 注册（由协调者合并进 uiProbes.mjs）：
 *   import { runProbeRouting } from './uiProbeRouting.mjs'
 *   { key: 'routing', title: '分流页安静列表与账实核对', run: runProbeRouting }
 */
import { openMockWindow, waitIslandWidthStable, waitRafs, makeIssue, saveShot, getIslandClip } from './uiProbes.mjs'

export const ROUTING_SCALES = [75, 85, 100, 110, 115, 120, 125]

function cloneFixtures(fixtures) {
  return JSON.parse(JSON.stringify(fixtures))
}

async function openRouting(browser, baseUrl, fixtures, extra = {}) {
  return openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    settleMs: 200,
    afterSignalMs: 160,
    asyncDelayMs: extra.asyncDelayMs || 0,
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'routing',
      islandShape: extra.shape || 'notch',
      theme: 'dark',
      islandReducedMotion: true,
      islandAppearance: { scale: extra.scale || 100 }
    }
  })
}

async function settle(page, ms = 220) {
  await page.waitForTimeout(ms)
  await waitIslandWidthStable(page, 700)
  await waitRafs(page, 3)
}

async function clickTab(page, tab) {
  await page.evaluate((t) => document.querySelector(`.routing-panel .routing-tab[data-tab="${t}"]`)?.click(), tab)
  await settle(page, 260)
}

async function clickSubTab(page, label) {
  await page.evaluate((l) => {
    const btn = Array.from(document.querySelectorAll('.routing-panel .routing-live .routing-subtab')).find((b) =>
      (b.textContent || '').includes(l)
    )
    btn?.click()
  }, label)
  await settle(page, 220)
}

function readList(page) {
  return page.evaluate(() => {
    const rows = Array.from(document.querySelectorAll('.routing-panel .quiet-row[data-quiet-row][data-dhl-part="routing-row"]'))
    const subCounts = Array.from(document.querySelectorAll('.routing-panel .routing-live .routing-subtab')).map((b) => ({
      label: b.querySelector('span')?.textContent?.trim() || '',
      count: Number(b.querySelector('.dhl-tab-count')?.textContent || NaN),
      active: b.getAttribute('aria-selected') === 'true'
    }))
    const tabCounts = Object.fromEntries(
      Array.from(document.querySelectorAll('.routing-panel .routing-tab')).map((b) => [
        b.getAttribute('data-tab'),
        b.querySelector('.dhl-tab-count')?.textContent?.trim() || ''
      ])
    )
    const overlaps = []
    for (const row of rows) {
      const main = row.querySelector('.quiet-row-main')?.getBoundingClientRect()
      const end = row.querySelector('.quiet-row-end')?.getBoundingClientRect()
      if (main && end && end.width > 0 && main.right > end.left + 0.5) {
        overlaps.push(`${row.getAttribute('aria-label')} 主体压行尾 ${(main.right - end.left).toFixed(1)}px`)
      }
      const t = row.querySelector('.quiet-row-t')
      if (t && t.clientWidth === 0) overlaps.push(`${row.getAttribute('aria-label')} 标题宽度为 0`)
    }
    const selected = rows.findIndex((r) => r.getAttribute('data-selected') === 'true')
    return { count: rows.length, kinds: rows.map((r) => r.getAttribute('data-row-kind')), subCounts, tabCounts, overlaps, selected }
  })
}

/** 页头两行：子项互不重叠、文字不被截断、行内不横向溢出、行高 44 / 32。 */
function readHeader(page) {
  return page.evaluate(() => {
    const out = []
    const rows = [
      ['Row1', document.querySelector('.routing-panel .routing-head-row')],
      ['Row2', document.querySelector('.routing-panel .routing-live')]
    ]
    for (const [name, row] of rows) {
      if (!row) {
        out.push(`${name} 缺失`)
        continue
      }
      const rr = row.getBoundingClientRect()
      if (row.scrollWidth > row.clientWidth + 1) out.push(`${name} 横向溢出 ${row.scrollWidth - row.clientWidth}px`)
      const kids = Array.from(row.children).filter((c) => c.getBoundingClientRect().width > 0)
      for (let i = 1; i < kids.length; i++) {
        const a = kids[i - 1].getBoundingClientRect()
        const b = kids[i].getBoundingClientRect()
        if (a.right > b.left + 0.5) out.push(`${name} 第 ${i} / ${i + 1} 块重叠 ${(a.right - b.left).toFixed(1)}px`)
      }
      for (const k of kids) {
        const r = k.getBoundingClientRect()
        if (r.right > rr.right + 0.5 || r.left < rr.left - 0.5) out.push(`${name} 子块越界`)
      }
      // 文字截断：页签、计数、读数、触发器
      const texts = row.querySelectorAll(
        '.routing-tab, .dhl-tab-count, .routing-subtab, .dhl-live-trigger > span:not(.min-w-0), .routing-status-pill, .dhl-hero-sub, [class*="min-w-[52px]"], [class*="min-w-[88px]"], [class*="min-w-[74px]"]'
      )
      for (const el of texts) {
        if (el.getBoundingClientRect().width === 0) continue
        // RbCounter 滚字轮本身 scrollWidth 恒大于可视宽，改看可视文字是否越出元素盒
        if (el.querySelector('.rb-counter')) {
          const box = el.getBoundingClientRect()
          const c = el.querySelector('.rb-counter').getBoundingClientRect()
          if (c.right > box.right + 1 && getComputedStyle(el).overflow !== 'visible') out.push(`${name} 读数越出「${(el.getAttribute('title') || '').slice(0, 16)}」`)
          continue
        }
        if (el.scrollWidth > el.clientWidth + 1) out.push(`${name} 文本被截「${(el.textContent || '').trim().slice(0, 16)}」`)
      }
    }
    return out
  })
}

async function pressKey(page, key) {
  await page.keyboard.press(key)
  await settle(page, 200)
}

async function focusList(page) {
  await page.evaluate(() => document.querySelector('.routing-panel [data-quiet-focus-root]')?.focus())
  await waitRafs(page, 2)
}

/** 页内局部桩：补齐脚本预览 mock、延迟测速与规则写入记录（不改共享 tauriMockBridge） */
function installRoutingStub() {
  const internals = window.__TAURI_INTERNALS__
  if (!internals || internals.__routingStub) return
  const raw = internals.invoke.bind(internals)
  const S = { upserts: [], assigns: [] }
  window.__ROUTING_STUB__ = S
  internals.invoke = async (cmd, args = {}) => {
    if (cmd === 'flclash_preview_script_import') {
      return {
        scriptPath: 'C:\\Users\\demo\\flclash\\script.js',
        profileLabel: 'Alpha 专线',
        alreadyHooked: true,
        backupExists: true,
        domainRules: [{ id: 's-dom-1', label: 'GitHub', pattern: 'github.com', matchType: 'DOMAIN-SUFFIX', extraDomains: [], target: 'DIRECT', enabled: true }],
        appRules: [{ id: 's-app-1', label: 'VS Code', processName: 'Code.exe', target: 'DIRECT', enabled: true }],
        corrections: [{ original: 'PROXY', corrected: '主出口', reason: '统一出口槽位' }],
        rawRuleCount: 2
      }
    }
    if (cmd === 'flclash_test_profile_delay') {
      await new Promise((r) => setTimeout(r, 260))
      return { testedCount: 6, aliveCount: 6, failedCount: 0, message: '测速完成（6/6 可用）' }
    }
    if (cmd === 'flclash_quick_assign_domain' || cmd === 'flclash_quick_assign_app') {
      S.assigns.push({ cmd, ...args })
      const snap = await raw('flclash_get_snapshot', {})
      return { config: snap.config, needsFlclashReload: false, message: '已切换出口' }
    }
    if (cmd === 'flclash_upsert_domain_rule') {
      S.upserts.push(args.rule || args)
      const snap = await raw('flclash_get_snapshot', {})
      return { config: snap.config, needsFlclashReload: false, message: '已保存' }
    }
    return raw(cmd, args)
  }
  internals.__routingStub = true
}

const has = (page, sel) => page.evaluate((s) => Boolean(document.querySelector(s)), sel)

async function isIslandExpanded(page) {
  return page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded')))
}

async function focusInfo(page, withinSel = null) {
  return page.evaluate((sel) => {
    const a = document.activeElement
    return {
      tag: a ? a.tagName.toLowerCase() + (a.className && typeof a.className === 'string' ? '.' + a.className.split(' ').slice(0, 2).join('.') : '') : 'null',
      body: !a || a === document.body || a === document.documentElement,
      inPanel: Boolean(a?.closest?.('.routing-panel')),
      inSheet: Boolean(a?.closest?.('.quiet-pv-pane')),
      within: sel ? Boolean(a?.closest?.(sel)) : null
    }
  }, withinSel)
}

export async function runProbeRouting(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const allErrors = []
  const unhandled = new Set()
  const push = (sev, id, title, detail, extra) => issues.push(makeIssue('routing', sev, id, title, detail, extra))
  const track = async (win) => {
    allErrors.push(...win.errors)
    for (const c of await win.readUnhandled()) unhandled.add(c)
    await win.context.close()
  }
  const snap = fixtures.flclashSnapshot
  const expected = {
    sites: snap.browserSites.length,
    apps: snap.otherApps.length,
    domains: snap.config.domainRules.length,
    appRules: snap.config.appRules.length,
    pools: snap.profiles.length
  }

  /* ---------- 1 + 2 + 3：账实、键盘、浮层 ---------- */
  {
    const win = await openRouting(browser, baseUrl, cloneFixtures(fixtures))
    const { page } = win
    try {
      await page.evaluate(installRoutingStub)
      await settle(page, 500)
      const problems = []

      // 快捷 · 网站
      let l = await readList(page)
      records.push({ check: 'sites', ...l })
      if (l.count !== expected.sites) problems.push(`网站行 ${l.count} ≠ 夹具 ${expected.sites}`)
      if (l.subCounts[0]?.count !== l.count) problems.push(`「网站」计数 ${l.subCounts[0]?.count} ≠ 行数 ${l.count}`)
      if (l.selected !== 0) problems.push(`默认未选中首行（${l.selected}）`)
      problems.push(...l.overlaps)
      await saveShot(page, ctx, 'routing_quick_sites', await getIslandClip(page))

      await focusList(page)
      await pressKey(page, 'ArrowDown')
      l = await readList(page)
      if (l.selected !== 1) problems.push(`↓ 后选中 ${l.selected}，应为 1`)
      await pressKey(page, 'Enter')
      if (!(await has(page, '.routing-outlet-sheet'))) problems.push('网站行 ↵ 未打开级联')
      else {
        await saveShot(page, ctx, 'routing_cascade', await getIslandClip(page))
        const before = await page.evaluate(() => document.querySelector('.routing-outlet-sheet [data-cas-node-index][data-selected="true"]')?.getAttribute('data-cas-node-index'))
        await pressKey(page, 'ArrowDown')
        const after = await page.evaluate(() => document.querySelector('.routing-outlet-sheet [data-cas-node-index][data-selected="true"]')?.getAttribute('data-cas-node-index'))
        if (Number(after) !== Math.min(Number(before) + 1, 99)) problems.push(`级联 ↓ 光标 ${before} → ${after}`)
        await pressKey(page, 'ArrowLeft')
        const profKbd = await has(page, '.routing-outlet-sheet .routing-cas-col[data-quiet-kbd="true"]')
        if (!profKbd) problems.push('级联 ← 未切到订阅栏')
        await pressKey(page, 'ArrowDown')
        const pickedProfile = await page.evaluate(() => document.querySelector('.routing-outlet-sheet .routing-cas-col .quiet-row[data-selected="true"]')?.getAttribute('data-profile-id'))
        if (pickedProfile !== snap.profiles[1].profileId) problems.push(`级联订阅栏 ↓ 后选中 ${pickedProfile}`)
        await pressKey(page, 'Escape')
        if (await has(page, '.routing-outlet-sheet')) problems.push('级联 Esc 未关闭')
      }

      // 阻断 4：级联内按钮聚焦后按 ↓ 移交焦点给容器，紧接 Enter 不得误触「拒绝」
      await pressKey(page, 'Enter')
      if (await has(page, '.routing-outlet-sheet')) {
        await page.evaluate(() => { window.__ROUTING_STUB__.upserts = []; window.__ROUTING_STUB__.assigns = [] })
        await page.locator('.routing-outlet-sheet .routing-cas-quick button').filter({ hasText: '拒绝' }).focus()
        await page.keyboard.press('ArrowDown')
        await settle(page, 180)
        const fiCasBtn = await focusInfo(page, '.routing-outlet-sheet')
        if (fiCasBtn.body || !fiCasBtn.within || /^button\b/.test(fiCasBtn.tag)) {
          problems.push(`级联按钮上按 ↓ 未把焦点移回容器（${fiCasBtn.tag}）`)
        }
        await page.keyboard.press('Enter')
        await settle(page, 260)
        if (await has(page, '.routing-outlet-sheet')) problems.push('级联按钮 ↓ 后按 Enter 未关闭选择器')
        const assigns = await page.evaluate(() => window.__ROUTING_STUB__.assigns.slice())
        if (assigns.some((a) => a?.outlet?.kind === 'reject' || a?.target === 'REJECT')) {
          problems.push(`级联按钮 ↓ 后按 Enter 误触发「拒绝」：${JSON.stringify(assigns)}`)
        }
      }

      // 快捷 · 应用
      await clickSubTab(page, '应用')
      l = await readList(page)
      records.push({ check: 'apps', ...l })
      if (l.count !== expected.apps) problems.push(`应用行 ${l.count} ≠ 夹具 ${expected.apps}`)
      if (l.subCounts[1]?.count !== l.count) problems.push(`「应用」计数 ${l.subCounts[1]?.count} ≠ 行数 ${l.count}`)
      problems.push(...l.overlaps)
      await saveShot(page, ctx, 'routing_quick_apps', await getIslandClip(page))
      await focusList(page)
      await pressKey(page, 'Space')
      if (!(await has(page, '[data-dhl-part="routing-app-domains"]'))) problems.push('应用行空格未打开子域名侧板')
      else {
        const n = await page.evaluate(() => document.querySelectorAll('[data-dhl-part="routing-app-domains"] .routing-domain-row').length)
        if (n !== snap.otherApps[0].domains.length) problems.push(`子域名侧板行 ${n} ≠ ${snap.otherApps[0].domains.length}`)
        await saveShot(page, ctx, 'routing_app_domains_sheet', await getIslandClip(page))
        // 阻断 2：overlay 侧板打开时底层 inert、焦点入侧板，↓ + Enter 不穿透底层列表
        const listInert = await page.evaluate(() => Boolean(document.querySelector('.routing-scroll-area')?.closest('[inert]')))
        if (!listInert) problems.push('子域名侧板打开时底层列表未设 inert')
        const fiAppSheet = await focusInfo(page, '[data-dhl-part="routing-app-domains"]')
        if (fiAppSheet.body || !fiAppSheet.inSheet) problems.push(`子域名侧板打开后焦点未移入侧板（${JSON.stringify(fiAppSheet)}）`)
        await pressKey(page, 'ArrowDown')
        await pressKey(page, 'Enter')
        if (await has(page, '.routing-outlet-sheet')) problems.push('子域名侧板打开时 ↓+Enter 穿透弹出底层出口选择器')
        await pressKey(page, 'Escape')
        await settle(page, 260)
        if (await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-app-domains"]')) problems.push('子域名侧板 Esc 未关闭')
        const fiAfterAppClose = await focusInfo(page, '[data-quiet-focus-root]')
        if (fiAfterAppClose.body || !fiAfterAppClose.within) problems.push(`关闭子域名侧板后焦点未回列表（${JSON.stringify(fiAfterAppClose)}）`)
        // 阻断 1：应用侧板打开后切页签再切回，旧侧板不应自行重弹
        await focusList(page)
        await pressKey(page, 'Space')
        await clickTab(page, 'rules')
        await clickTab(page, 'quick')
        await clickSubTab(page, '应用')
        if (await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-app-domains"]')) {
          problems.push('切走页签再切回后旧子域名侧板自动重弹')
        }
      }

      // 规则
      await clickTab(page, 'rules')
      l = await readList(page)
      records.push({ check: 'domain-rules', ...l })
      if (l.count !== expected.domains) problems.push(`域名规则行 ${l.count} ≠ 夹具 ${expected.domains}`)
      if (l.tabCounts.rules !== String(expected.domains + expected.appRules)) problems.push(`规则页签计数 ${l.tabCounts.rules}`)
      if (l.subCounts[0]?.count !== expected.domains) problems.push(`「域名」计数 ${l.subCounts[0]?.count}`)
      problems.push(...l.overlaps)
      await saveShot(page, ctx, 'routing_rules_domains', await getIslandClip(page))
      await focusList(page)
      await pressKey(page, 'Enter')
      if (!(await has(page, '[data-dhl-part="routing-rule-editor"]'))) problems.push('规则行 ↵ 未打开编辑侧板')
      else {
        await settle(page, 260)
        await saveShot(page, ctx, 'routing_rule_editor', await getIslandClip(page))
        await page.evaluate(() => document.querySelector('[data-dhl-part="routing-rule-editor"] .outlet-trigger')?.click())
        await settle(page, 220)
        const onTop = await page.evaluate(() => {
          const sheet = document.querySelector('.routing-outlet-sheet')
          if (!sheet) return false
          const r = sheet.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return Boolean(hit && sheet.contains(hit))
        })
        if (!onTop) problems.push('编辑侧板内打开的级联未压在侧板之上')
        await pressKey(page, 'Escape')
        const stillEditor = await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-rule-editor"]')
        if (await has(page, '.routing-outlet-sheet')) problems.push('Esc 未先关闭级联')
        if (!stillEditor) problems.push('第一次 Esc 不应关闭编辑侧板')
        await pressKey(page, 'Escape')
        await settle(page, 260)
        if (await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-rule-editor"]')) problems.push('第二次 Esc 未关闭编辑侧板')

        // 阻断 1：编辑侧板打开时点页头状态入口须切换至状态侧板，且单次 Esc 立即关闭
        await focusList(page)
        await pressKey(page, 'Enter')
        await settle(page, 240)
        await page.evaluate(() => document.querySelector('.routing-panel .routing-live-right > button:last-child')?.click())
        await settle(page, 260)
        if (!(await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-status-sheet"]'))) {
          problems.push('编辑侧板打开时点页头状态入口未切至状态侧板')
        }
        await pressKey(page, 'Escape')
        await settle(page, 260)
        if (await has(page, '.quiet-pv-layout[data-open="true"]')) problems.push('状态侧板单次 Esc 未关闭')
        if (!(await isIslandExpanded(page))) problems.push('关闭状态侧板误收起了灵动岛')

        // 阻断 1：编辑侧板打开时点「更多 → 脚本导入与接管」须切换至脚本侧板并渲染预览，单次 Esc 关闭
        await focusList(page)
        await pressKey(page, 'Enter')
        await settle(page, 240)
        await page.evaluate(() => document.querySelector('.routing-panel button[aria-label="更多操作"]')?.click())
        await settle(page, 180)
        await page.evaluate(() => {
          Array.from(document.querySelectorAll('[role="menuitem"], .island-popover-item, button'))
            .find((b) => (b.textContent || '').includes('脚本导入与接管'))?.click()
        })
        await settle(page, 300)
        const scriptOk = await page.evaluate(() => {
          const el = document.querySelector('.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-script-sheet"]')
          return Boolean(el && /1 域名/.test(el.textContent || '') && /PROXY → 主出口/.test(el.textContent || ''))
        })
        if (!scriptOk) problems.push('编辑侧板打开时切至脚本侧板失败或预览字段缺失')
        await pressKey(page, 'Escape')
        await settle(page, 260)
        if (await has(page, '.quiet-pv-layout[data-open="true"]')) problems.push('脚本侧板单次 Esc 未关闭')
      }
      await clickSubTab(page, '应用')
      l = await readList(page)
      records.push({ check: 'app-rules', ...l })
      if (l.count !== expected.appRules) problems.push(`应用规则行 ${l.count} ≠ 夹具 ${expected.appRules}`)
      problems.push(...l.overlaps)
      await saveShot(page, ctx, 'routing_rules_apps', await getIslandClip(page))

      // 筛选无果
      await page.fill('.routing-panel .routing-head-input', 'zzzz-no-match')
      await settle(page, 220)
      if (!(await has(page, '[data-dhl-part="routing-empty-filter"]'))) problems.push('筛选无果未显示空状态')
      await saveShot(page, ctx, 'routing_rules_filter_empty', await getIslandClip(page))
      await page.fill('.routing-panel .routing-head-input', '')
      await settle(page, 160)

      // 订阅
      await clickTab(page, 'pools')
      l = await readList(page)
      records.push({ check: 'pools', ...l })
      if (l.count !== expected.pools) problems.push(`订阅行 ${l.count} ≠ 夹具 ${expected.pools}`)
      if (l.tabCounts.pools !== String(expected.pools)) problems.push(`订阅页签计数 ${l.tabCounts.pools}`)
      const slotRows = await page.evaluate(() => document.querySelectorAll('.routing-panel .routing-slot-row').length)
      if (slotRows !== snap.slotAssignments.length) problems.push(`槽位行 ${slotRows} ≠ ${snap.slotAssignments.length}`)
      problems.push(...l.overlaps)
      await saveShot(page, ctx, 'routing_pools', await getIslandClip(page))
      await focusList(page)
      await pressKey(page, 'Enter')
      const pickedFromPool = await page.evaluate(() => document.querySelector('.routing-outlet-sheet .routing-cas-col .quiet-row[data-selected="true"]')?.getAttribute('data-profile-id'))
      if (pickedFromPool !== snap.profiles[0].profileId) problems.push(`订阅行 ↵ 未定位到该订阅（${pickedFromPool}）`)
      await pressKey(page, 'Escape')
      // 建议 6：键盘导航选中行后行内动作簇应可见可达
      await focusList(page)
      await pressKey(page, 'ArrowDown')
      const kbdActionVisible = await page.evaluate(() => {
        const btn = document.querySelector('.routing-list[data-quiet-kbd="true"] .quiet-row[data-selected="true"] .quiet-row-actions button')
        return Boolean(btn && btn.offsetParent !== null)
      })
      if (!kbdActionVisible) problems.push('订阅页键盘选中行时行尾动作按钮仍不可见')

      // 流量
      await clickTab(page, 'traffic')
      await saveShot(page, ctx, 'routing_traffic', await getIslandClip(page))
      const legend = await page.evaluate(() => document.querySelectorAll('.routing-panel .traffic-legend-row').length)
      if (legend === 0 && !(await has(page, '[data-dhl-part="routing-empty-traffic"]'))) problems.push('流量页既无图例也无空状态')
      await page.evaluate(() => document.querySelector('.routing-panel button[aria-label="更多操作"]')?.click())
      await settle(page, 220)
      const menuReach = await page.evaluate(() => {
        const menu = document.querySelector('.clip-more-menu[data-state="open"]')
        if (!menu) return '流量页 ··· 未打开'
        const island = document.querySelector('.island')
        const mr = menu.getBoundingClientRect()
        const ir = island?.getBoundingClientRect()
        const items = Array.from(menu.querySelectorAll('[data-clip-menu-item], [role="menuitemradio"], [role="menuitem"]'))
        const last = items[items.length - 1]
        if (!last) return '流量页 ··· 没有菜单项'
        const canScroll = menu.scrollHeight > menu.clientHeight + 1
        if (canScroll) menu.scrollTop = menu.scrollHeight
        const lr = last.getBoundingClientRect()
        const clipped = ir && (lr.bottom > ir.bottom + 1 || lr.top < ir.top - 1 || mr.bottom > ir.bottom + 1)
        if (clipped) return `流量页 ··· 底部被裁，末项「${(last.textContent || '').trim()}」`
        if (canScroll) menu.scrollTop = 0
        return ''
      })
      if (menuReach) problems.push(menuReach)
      await page.locator('.routing-panel .calm-head .clip-more-trigger').hover()
      await pressKey(page, 'Escape')
      await settle(page, 180)
      if (await has(page, '.clip-more-menu[data-state="open"]')) problems.push('流量页 ··· Esc 未关闭')
      if (!(await isIslandExpanded(page))) problems.push('关闭流量页 ··· 后误收起了灵动岛')

      // 阻断 3：流量页（无列表容器）状态侧板 Esc 关闭后焦点仍在面板内，紧接第二次 Esc 才收起灵动岛
      await page.evaluate(() => document.querySelector('.routing-panel .routing-live-right > button:last-child')?.click())
      await settle(page, 300)
      if (!(await has(page, '[data-dhl-part="routing-status-sheet"]'))) problems.push('状态入口未打开状态侧板')
      else await saveShot(page, ctx, 'routing_status_sheet', await getIslandClip(page))
      await pressKey(page, 'Escape')
      await settle(page, 260)
      if (await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-status-sheet"]')) {
        problems.push('流量页状态侧板 Esc 未关闭')
      }
      const fiTrafficClose = await focusInfo(page)
      if (fiTrafficClose.body || !fiTrafficClose.inPanel) {
        problems.push(`流量页关闭状态侧板后焦点掉到 body（${JSON.stringify(fiTrafficClose)}）`)
      }
      await pressKey(page, 'Escape')
      await settle(page, 400)
      if (await isIslandExpanded(page)) problems.push('流量页关闭状态侧板后紧接再按 Esc 未收起灵动岛')
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
      await settle(page, 400)

      await page.evaluate(() => document.querySelector('.routing-panel button[aria-label="更多操作"]')?.click())
      await settle(page, 200)
      await page.evaluate(() => {
        const item = Array.from(document.querySelectorAll('[role="menuitem"], .island-popover-item, button')).find((b) =>
          (b.textContent || '').includes('脚本导入与接管')
        )
        item?.click()
      })
      await settle(page, 360)
      if (!(await has(page, '[data-dhl-part="routing-script-sheet"]'))) problems.push('更多菜单未打开脚本侧板')
      else await saveShot(page, ctx, 'routing_script_sheet', await getIslandClip(page))
      await pressKey(page, 'Escape')
      await settle(page, 260)
      if (await has(page, '.quiet-pv-layout[data-open="true"] [data-dhl-part="routing-script-sheet"]')) {
        problems.push('脚本侧板 Esc 未关闭')
      }

      records.push({ check: 'flow', problems })
      if (problems.length) {
        const shot = await saveShot(page, ctx, 'routing_flow_fail', await getIslandClip(page))
        push('L2', 'routing-flow', '分流列表账实 / 键盘 / 浮层异常', problems.slice(0, 12).join('；'), { shot })
      }
    } finally {
      await track(win)
    }
  }

  /* ---------- 阻断 3 专项：级联搜索框卸载与测速按钮禁用不掉焦点 ---------- */
  {
    const casFixtures = cloneFixtures(fixtures)
    const alpha = casFixtures.flclashSnapshot.profiles[0]
    alpha.nodes = Array.from({ length: 10 }, (_, i) => ({
      name: `节点 ${String(i + 1).padStart(2, '0')}`,
      kernelName: `[A] 节点 ${String(i + 1).padStart(2, '0')}`,
      protocol: i % 2 === 0 ? 'ss' : 'vless',
      alive: true,
      delayMs: 30 + i * 8
    }))
    alpha.totalNodes = 10
    alpha.aliveNodes = 10
    const win = await openRouting(browser, baseUrl, casFixtures)
    const { page } = win
    try {
      await page.evaluate(installRoutingStub)
      await settle(page, 500)
      const problems = []
      await focusList(page)
      await pressKey(page, 'Enter')
      if (!(await has(page, '.routing-outlet-sheet .routing-cas-search input'))) {
        problems.push('10 节点订阅未显示级联搜索框')
      } else {
        await page.locator('.routing-outlet-sheet .routing-cas-search input').click()
        await settle(page, 120)
        // 点击节点数 <= 8 的 Beta 订阅，卸载搜索框后焦点不得落到 body
        await page.locator('.routing-outlet-sheet [data-profile-id="prof-beta"]').click()
        await settle(page, 240)
        const fiUnmount = await focusInfo(page, '.routing-outlet-sheet')
        if (fiUnmount.body || !fiUnmount.within) {
          problems.push(`级联搜索框卸载后焦点掉出容器（${JSON.stringify(fiUnmount)}）`)
        }
        // 点击测速按钮触发 disabled，忙碌期与结束后焦点仍留在级联内，Esc 可关
        await page.locator('.routing-outlet-sheet .routing-sec-trail button').filter({ hasText: '测速' }).click()
        await settle(page, 100)
        const fiBusy = await focusInfo(page, '.routing-outlet-sheet')
        if (fiBusy.body || !fiBusy.within) problems.push(`级联测速禁用期间焦点掉出容器（${JSON.stringify(fiBusy)}）`)
        await settle(page, 380)
        const fiAfter = await focusInfo(page, '.routing-outlet-sheet')
        if (fiAfter.body || !fiAfter.within) problems.push(`级联测速完成后焦点掉出容器（${JSON.stringify(fiAfter)}）`)
        await pressKey(page, 'Escape')
        if (await has(page, '.routing-outlet-sheet')) problems.push('测速后按 Esc 未能关闭级联')
      }
      records.push({ check: 'cascade-focus', problems })
      if (problems.length) push('L1', 'routing-cascade-focus', '级联搜索框卸载 / 按钮禁用丢焦点', problems.join('；'))
    } finally {
      await track(win)
    }
  }

  /* ---------- 4：空 / 加载 / 错误 ---------- */
  const variants = [
    {
      kind: 'disconnected',
      sel: '[data-dhl-part="routing-empty-disconnected"]',
      mutate: (f) => {
        f.flclashSnapshot.connected = false
        f.flclashSnapshot.error = '无法连接 Mihomo 控制端口 127.0.0.1:9090'
        f.flclashSnapshot.browserSites = []
        f.flclashSnapshot.otherApps = []
        f.flclashSnapshot.activeDomains = []
        f.flclashSnapshot.activeApps = []
      }
    },
    {
      kind: 'loading',
      sel: '[data-dhl-part="routing-loading"]',
      asyncDelayMs: 4000,
      mutate: () => {}
    },
    {
      kind: 'no-rules',
      tab: 'rules',
      sel: '[data-dhl-part="routing-empty-domain-rules"]',
      mutate: (f) => {
        f.flclashSnapshot.config.domainRules = []
        f.flclashSnapshot.config.appRules = []
      }
    },
    {
      kind: 'no-pools',
      tab: 'pools',
      sel: '[data-dhl-part="routing-empty-pools"]',
      mutate: (f) => {
        f.flclashSnapshot.profiles = []
        f.flclashSnapshot.slotAssignments = []
      }
    },
    {
      kind: 'no-traffic',
      tab: 'traffic',
      sel: '[data-dhl-part="routing-empty-traffic"]',
      mutate: (f) => {
        f.flclashTraffic = { ...f.flclashTraffic, recording: false, outlets: [], topDomains: [], topApps: [], totalBytes: 0, totalUploadBytes: 0, totalDownloadBytes: 0, totalConnections: 0, sampleCount: 0 }
      }
    }
  ]
  for (const v of variants) {
    const f = cloneFixtures(fixtures)
    v.mutate(f)
    const win = await openRouting(browser, baseUrl, f, { asyncDelayMs: v.asyncDelayMs })
    const { page } = win
    try {
      await settle(page, v.asyncDelayMs ? 600 : 500)
      if (v.asyncDelayMs) await page.waitForSelector('.routing-panel', { timeout: v.asyncDelayMs * 3 }).catch(() => {})
      if (v.asyncDelayMs) await waitRafs(page, 3)
      if (v.tab) await clickTab(page, v.tab)
      const ok = await has(page, v.sel)
      const overflow = await page.evaluate(() => {
        const el = document.querySelector('.routing-panel .quiet-empty')
        const area = document.querySelector('.routing-panel .routing-scroll-area')
        if (!el || !area) return null
        const r = el.getBoundingClientRect()
        const a = area.getBoundingClientRect()
        return r.bottom > a.bottom + 0.5 || r.top < a.top - 0.5 ? `${(r.bottom - a.bottom).toFixed(1)}px` : null
      })
      const shot = await saveShot(page, ctx, `routing_state_${v.kind}`, await getIslandClip(page))
      records.push({ check: `state-${v.kind}`, ok, overflow, shot })
      if (!ok) push('L2', `routing-state-${v.kind}`, `分流 ${v.kind} 态缺少对应空状态 / 骨架`, v.sel, { shot })
      if (overflow) push('L3', `routing-state-${v.kind}-clip`, `分流 ${v.kind} 空状态超出滚动区`, overflow, { shot })
    } finally {
      await track(win)
    }
  }

  /* ---------- 5：全缩放梯度 × 4 页签 ---------- */
  {
    const win = await openRouting(browser, baseUrl, cloneFixtures(fixtures))
    const { page } = win
    try {
      await settle(page, 400)
      for (const scale of ROUTING_SCALES) {
        await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
        await settle(page, 260)
        const problems = []
        for (const tab of ['quick', 'rules', 'pools', 'traffic']) {
          await clickTab(page, tab)
          const head = await readHeader(page)
          problems.push(...head.map((h) => `${tab} ${h}`))
          if (tab !== 'traffic') {
            const l = await readList(page)
            problems.push(...l.overlaps.map((o) => `${tab} ${o}`))
          }
        }
        records.push({ check: 'scale', scale, problems })
        if (problems.length) {
          const shot = await saveShot(page, ctx, `routing_scale_${scale}`, await getIslandClip(page))
          push('L2', `routing-scale-${scale}`, `[${scale}%] 分流页头 / 行重叠或截断`, problems.slice(0, 10).join('；'), { shot })
        }
      }
      await clickTab(page, 'quick')
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: 125 } }))
      await settle(page, 300)
      await saveShot(page, ctx, 'routing_scale_125_quick', await getIslandClip(page))
    } finally {
      await track(win)
    }
  }

  for (const e of allErrors) push('L2', `routing-err-${issues.length}`, '运行时报错', e)
  return {
    name: 'routing',
    title: '分流页安静列表与账实核对',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: allErrors,
    unhandledCommands: Array.from(unhandled),
    data: records
  }
}
