/**
 * 探针（expenses）：消费页安静列表改版真实浏览器验收。
 *
 * DOM 契约（src/features/expenses/ExpensesPanel.tsx）：
 * - 面板 .expenses-panel；页头 header.dhl-page-toolbar（页签 / 补记 / 唯一的本页 ···）；抬头 [data-dhl-part="expenses-hero"]
 * - 本页与行「···」：QuietMoreMenu（.clip-more-menu [data-menu-id]）
 * - 外层唯一滚动容器 .expenses-scroll-area[data-quiet-focus-root]；图表 .expenses-chart-collapsible（收起时 .is-collapsed）
 * - 流水行 .quiet-row[data-quiet-row][data-expense-record-id]；分组 .expenses-day-group > .expenses-day-sec；金额 .expenses-row-amount
 * - 预览 [data-dhl-part="expenses-preview"][data-preview-kind][data-preview-id][data-state]；字段 .quiet-fld > .quiet-fl
 * - 空状态 .quiet-empty[data-dhl-part="expenses-empty"][data-empty-kind]
 * - 订阅行 .quiet-row[data-expense-sub-id]
 *
 * 分组：
 * A 流水：行 / 分组标题 / 常驻金额 / 可见行数 / 方向键 + 空格开预览 / 预览跟随选中 / 外层唯一滚动 / Esc 只关预览
 * B 预览字段与点击开预览；C 补记表单（字段行 + 渠道胶囊 + Esc 不关岛）
 * D 空状态（无记录 / 本周期无记录）、加载态、错误态
 * E 订阅视图：行 + 预览
 * F 75%–125% 缩放：顶栏 / 抬头 / 金额 / 预览字段零溢出
 * H 版式：页头唯一 ···、四页签抬头同位、悬停金额仍可见且动作在其左侧、行分批挂载
 */
import { clickIslandNav, getIslandClip, makeIssue, openMockWindow, saveShot, waitRafs } from './uiProbes.mjs'

const PANEL = '.expenses-panel'
const ROW = '.quiet-row[data-quiet-row][data-expense-record-id]'
const SCALES = [75, 85, 100, 110, 115, 120, 125]
const PAGE_MENU = '.expenses-panel header button[aria-label="消费更多操作"]'
const menuItem = (id) => `.clip-more-menu [data-menu-id="${id}"]`

function installExpenseProbeHelpers() {
  const rectOf = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  const visible = (el) => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    let o = 1
    for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
      const st = getComputedStyle(c)
      if (st.display === 'none' || st.visibility === 'hidden') return false
      o *= Number(st.opacity)
    }
    return o > 0.05
  }
  const overflowX = (el) => (el ? el.scrollWidth - el.clientWidth : 0)
  const preview = () =>
    Array.from(document.querySelectorAll('[data-dhl-part="expenses-preview"]')).find(
      (p) => p.getAttribute('data-state') === 'open'
    ) || null
  window.__expProbe = {
    state() {
      const panel = document.querySelector('.expenses-panel')
      const area = document.querySelector('.expenses-scroll-area')
      const chart = document.querySelector('.expenses-chart-collapsible')
      const areaRect = area ? rectOf(area) : null
      const rows = Array.from(document.querySelectorAll('.quiet-row[data-quiet-row][data-expense-record-id]')).filter(
        (r) => r.getBoundingClientRect().height > 0
      )
      const fullyVisible = areaRect
        ? rows.filter((r) => {
            const b = r.getBoundingClientRect()
            return b.top >= areaRect.top - 1 && b.bottom <= areaRect.bottom + 1
          }).length
        : 0
      const pv = preview()
      const innerHijack = area
        ? Array.from(area.querySelectorAll('*')).filter((c) => {
            const st = getComputedStyle(c)
            return (st.overflowY === 'auto' || st.overflowY === 'scroll') && c.scrollTop > 0
          }).length
        : -1
      return {
        panel: Boolean(panel),
        island: document.querySelector('.island') ? rectOf(document.querySelector('.island')) : null,
        rowCount: rows.length,
        fullyVisible,
        selected: rows.filter((r) => r.getAttribute('data-selected') === 'true').map((r) => r.getAttribute('data-expense-record-id')),
        groups: Array.from(document.querySelectorAll('.expenses-day-group')).map((g) => ({
          hasSec: Boolean(g.querySelector('.expenses-day-sec')),
          label: (g.querySelector('.expenses-day-sec')?.textContent || '').trim(),
          fxRow: Boolean(g.querySelector('[data-fx-row="item"]'))
        })),
        scrollTop: area ? Math.round(area.scrollTop) : -1,
        scrollable: area ? area.scrollHeight - area.clientHeight : 0,
        innerHijack,
        chartHeight: chart ? Math.round(chart.getBoundingClientRect().height) : -1,
        chartCollapsed: Boolean(chart?.classList.contains('is-collapsed')),
        preview: pv
          ? {
              kind: pv.getAttribute('data-preview-kind'),
              id: pv.getAttribute('data-preview-id'),
              visible: visible(pv),
              rect: rectOf(pv),
              labels: Array.from(pv.querySelectorAll('.quiet-fl')).map((l) => (l.textContent || '').trim()),
              inputs: pv.querySelectorAll('input').length,
              pills: pv.querySelectorAll('[data-expense-channel]').length,
              text: (pv.innerText || '').slice(0, 600)
            }
          : null,
        empty: Array.from(document.querySelectorAll('.quiet-empty[data-dhl-part="expenses-empty"]'))
          .filter((e) => visible(e))
          .map((e) => ({
            kind: e.getAttribute('data-empty-kind'),
            title: (e.querySelector('.quiet-empty-title')?.textContent || '').trim(),
            action: (e.querySelector('.quiet-empty-action')?.textContent || '').trim()
          })),
        heroText: (document.querySelector('[data-dhl-part="expenses-hero"]')?.innerText || '').replace(/\s+/g, ' ').trim(),
        notice: (document.querySelector('.expenses-notice')?.textContent || '').trim(),
        active: document.activeElement ? document.activeElement.className?.toString?.().slice(0, 60) : null
      }
    },
    amounts() {
      const area = document.querySelector('.expenses-scroll-area')
      const ar = area ? area.getBoundingClientRect() : null
      return Array.from(document.querySelectorAll('.quiet-row[data-expense-record-id]'))
        .filter((r) => {
          if (!ar) return false
          const b = r.getBoundingClientRect()
          return b.height > 0 && b.top >= ar.top && b.bottom <= ar.bottom
        })
        .map((r) => {
          const a = r.querySelector('.expenses-row-amount')
          const rr = r.getBoundingClientRect()
          if (!a) return { id: r.getAttribute('data-expense-record-id'), present: false }
          const b = a.getBoundingClientRect()
          return {
            id: r.getAttribute('data-expense-record-id'),
            present: true,
            visible: visible(a),
            clipped: a.scrollWidth > a.clientWidth + 1 || b.right > rr.right + 0.5 || b.left < rr.left,
            text: (a.textContent || '').trim()
          }
        })
    },
    overflow() {
      const out = []
      const check = (sel, label) => {
        for (const el of document.querySelectorAll(sel)) {
          if (!visible(el)) continue
          const ox = overflowX(el)
          if (ox > 1) out.push({ label, ox, text: (el.innerText || '').replace(/\s+/g, ' ').slice(0, 60) })
        }
      }
      check('.expenses-panel header.dhl-page-toolbar', 'toolbar')
      check('.expenses-hero-row', 'hero-row')
      check('[data-dhl-part="expenses-preview"] .quiet-fld', 'preview-field')
      check('.expenses-period', 'period')
      // 顶栏子项不得溢出顶栏
      const head = document.querySelector('.expenses-panel header.dhl-page-toolbar')
      if (head && visible(head)) {
        const hr = head.getBoundingClientRect()
        for (const child of head.querySelectorAll('button')) {
          if (!visible(child)) continue
          const b = child.getBoundingClientRect()
          if (b.right > hr.right + 1 || b.left < hr.left - 1) out.push({ label: 'toolbar-button', ox: Math.round(b.right - hr.right), text: (child.textContent || child.getAttribute('aria-label') || '').trim() })
        }
      }
      return out
    },
    clickTab(text) {
      const b = Array.from(document.querySelectorAll('.expenses-panel [role="tab"]')).find(
        (x) => (x.textContent || '').trim().startsWith(text)
      )
      b?.click()
      return Boolean(b)
    },
    focusList() {
      const el = document.querySelector('.expenses-scroll-area[data-quiet-focus-root]')
      el?.focus({ preventScroll: true })
      return document.activeElement === el
    },
    clickRow(pos) {
      const r = Array.from(document.querySelectorAll('.quiet-row[data-expense-record-id]'))[pos]
      const hit = r?.querySelector('.quiet-row-hit')
      hit?.click()
      return r?.getAttribute('data-expense-record-id') || null
    },
    clickButton(label) {
      const b = Array.from(document.querySelectorAll('.expenses-panel button')).find(
        (x) => x.getAttribute('aria-label') === label || (x.textContent || '').trim() === label
      )
      b?.click()
      return Boolean(b)
    },
    focusAmountInput() {
      const input = document.querySelector('[data-dhl-part="expenses-preview"] input[aria-label="消费金额"]')
      input?.focus()
      return document.activeElement === input
    }
  }
}

async function settle(page, ms = 160) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 2)
}

async function expensesWindow(browser, baseUrl, fixtures, extra = {}) {
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    asyncDelayMs: extra.asyncDelayMs || 0,
    colorScheme: extra.colorScheme || 'dark',
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'expenses',
      islandShape: 'notch',
      theme: 'dark',
      islandReducedMotion: true
    }
  })
  await win.page.evaluate(installExpenseProbeHelpers)
  const present = await win.page.evaluate((sel) => Boolean(document.querySelector(sel)), PANEL)
  if (!present) {
    await clickIslandNav(win.page, 'expenses')
    await settle(win.page, 240)
  }
  if (!extra.skipWait) {
    try {
      await win.page.waitForSelector(extra.waitFor || ROW, { timeout: 5000 })
    } catch {
      /* 由断言报告 */
    }
  }
  await settle(win.page, 200)
  return win
}

const readState = (page) => page.evaluate(() => window.__expProbe.state())

export async function runProbeExpenses(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const checks = []
  const unhandledCommands = new Set()
  const shots = {}

  const record = (group, name, pass, info = {}) => {
    checks.push({ group, name, pass, ...info })
    return pass
  }
  const shot = async (page, name) => {
    const p = await saveShot(page, ctx, `X_expenses_${name}`, await getIslandClip(page).catch(() => null))
    if (p) shots[name] = p
    return p
  }
  const fail = async (page, severity, id, title, detail) => {
    const p = await shot(page, `fail_${id}`)
    issues.push(makeIssue('expenses', severity, `expenses-${id}`, title, detail, { shot: p }))
  }
  const collect = async (win, label) => {
    win.errors.forEach((e, i) => issues.push(makeIssue('expenses', 'L2', `expenses-${label}-err-${i}`, `${label} 运行时错误`, e)))
    for (const cmd of await win.readUnhandled()) unhandledCommands.add(`${label}:${cmd}`)
  }

  /* ==================== A + B：流水、键盘、预览 ==================== */
  const recordsJob = async () => {
    const win = await expensesWindow(browser, baseUrl, fixtures)
    const { page } = win
    try {
      await page.evaluate(() => window.__expProbe.clickTab('月'))
      await settle(page, 260)
      let s = await readState(page)
      if (!record('A', 'A1_rows', s.rowCount > 0, { rowCount: s.rowCount })) {
        await fail(page, 'L1', 'A1-no-rows', '消费页没有渲染出任何流水行', `${ROW} 数量为 0`)
        return
      }
      await shot(page, 'records_month')
      const badGroups = s.groups.filter((g) => !g.hasSec || !g.label || !g.fxRow)
      if (!record('A', 'A1_group_labels', badGroups.length === 0, { groups: s.groups })) {
        await fail(page, 'L3', 'A1-group-label', '日分组缺少小分组标题或错峰目标', JSON.stringify(badGroups.slice(0, 3)))
      }
      const amounts = await page.evaluate(() => window.__expProbe.amounts())
      const badAmounts = amounts.filter((a) => !a.present || !a.visible || a.clipped)
      if (!record('A', 'A1_amounts', amounts.length > 0 && badAmounts.length === 0, { amounts })) {
        await fail(page, 'L2', 'A1-amount', '流水行金额缺失、不可见或被截断', JSON.stringify(badAmounts.slice(0, 4)))
      }
      if (!record('A', 'A2_visible_rows', s.fullyVisible >= 2, { fullyVisible: s.fullyVisible })) {
        await fail(page, 'L2', 'A2-density', '图表展开时列表可见完整行数不足 2 行', `完整可见 ${s.fullyVisible} 行`)
      }

      // 方向键选中 + 空格开预览
      await page.evaluate(() => window.__expProbe.focusList())
      await page.keyboard.press('ArrowDown')
      await settle(page)
      s = await readState(page)
      const firstSel = s.selected[0] || null
      if (!record('A', 'A3_arrow_select', s.selected.length === 1, { selected: s.selected })) {
        await fail(page, 'L2', 'A3-arrow', '方向键没有选中流水行', `选中 ${s.selected.length} 行`)
      }
      await page.keyboard.press(' ')
      await settle(page, 320)
      s = await readState(page)
      const pvOk = Boolean(s.preview?.visible && s.preview.kind === 'record' && s.preview.id === firstSel)
      if (!record('A', 'A4_space_preview', pvOk, { preview: s.preview })) {
        await fail(page, 'L1', 'A4-space-preview', '空格没有打开选中记录的预览侧板', JSON.stringify(s.preview))
      }
      if (!record('A', 'A4_chart_collapsed_with_preview', s.chartHeight >= 0 && s.chartHeight <= 4, { chartHeight: s.chartHeight })) {
        await fail(page, 'L3', 'A4-chart', '预览打开时图表没有收起让出高度', `chartHeight=${s.chartHeight}`)
      }
      await shot(page, 'preview_record')

      // B 预览字段
      const need = ['分类', '时间', '渠道', '来源']
      const missing = need.filter((l) => !(s.preview?.labels || []).includes(l))
      if (!record('B', 'B1_fields', missing.length === 0, { labels: s.preview?.labels })) {
        await fail(page, 'L2', 'B1-fields', '记录预览缺少字段行', `缺 ${missing.join('/')}；实际 ${(s.preview?.labels || []).join('/')}`)
      }

      // 方向键切换，预览跟随
      await page.evaluate(() => window.__expProbe.focusList())
      await page.keyboard.press('ArrowDown')
      await settle(page, 220)
      s = await readState(page)
      if (!record('A', 'A6_preview_follows', Boolean(s.preview && s.selected[0] && s.preview.id === s.selected[0] && s.preview.id !== firstSel), { preview: s.preview?.id, selected: s.selected })) {
        await fail(page, 'L2', 'A6-follow', '方向键切换后预览没有跟随选中行', `preview=${s.preview?.id} selected=${s.selected.join(',')}`)
      }

      // Esc 只关预览
      await page.keyboard.press('Escape')
      await settle(page, 300)
      s = await readState(page)
      if (!record('A', 'A7_esc', !s.preview && s.panel, { preview: s.preview, panel: s.panel })) {
        await fail(page, 'L1', 'A7-esc', 'Esc 没有先关预览，或把灵动岛也关了', `preview=${JSON.stringify(s.preview)} panel=${s.panel}`)
      }

      // 全覆盖预览关闭后校验外层列表仍唯一滚动（无内层滚轮劫持）
      const area = await page.evaluate(() => {
        const a = document.querySelector('.expenses-scroll-area')
        const r = a.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 80) }
      })
      await page.mouse.move(area.x, area.y)
      await page.mouse.wheel(0, 400)
      await settle(page, 260)
      s = await readState(page)
      if (!record('A', 'A5_single_scroll', s.innerHijack === 0 && (s.scrollable <= 0 || s.scrollTop > 0), { scrollTop: s.scrollTop, innerHijack: s.innerHijack })) {
        await fail(page, 'L1', 'A5-scroll', '列表滚轮被内层劫持或无法滚动', `scrollTop=${s.scrollTop}, scrollable=${s.scrollable}, innerHijack=${s.innerHijack}`)
      }
      await page.mouse.wheel(0, -2000)
      await settle(page, 300)

      // 单击行开预览
      const clicked = await page.evaluate(() => window.__expProbe.clickRow(0))
      await settle(page, 300)
      s = await readState(page)
      if (!record('B', 'B2_click_preview', Boolean(s.preview && s.preview.id === clicked), { clicked, preview: s.preview?.id })) {
        await fail(page, 'L2', 'B2-click', '单击流水行没有打开该记录预览', `clicked=${clicked} preview=${s.preview?.id}`)
      }
      await page.keyboard.press('Escape')
      await settle(page, 280)

      /* C 补记表单 */
      await page.evaluate(() => window.__expProbe.clickButton('手动补记一笔'))
      await settle(page, 320)
      s = await readState(page)
      const formOk = Boolean(s.preview?.kind === 'manual' && s.preview.inputs >= 4 && s.preview.pills === 5)
      if (!record('C', 'C1_manual_form', formOk, { preview: s.preview })) {
        await fail(page, 'L1', 'C1-form', '补记表单没有在预览侧板里以字段行打开', JSON.stringify(s.preview))
      }
      const fieldNeed = ['金额', '商户', '日期', '分类', '备注']
      const fieldMissing = fieldNeed.filter((l) => !(s.preview?.labels || []).includes(l))
      if (!record('C', 'C1_manual_fields', fieldMissing.length === 0, { labels: s.preview?.labels })) {
        await fail(page, 'L2', 'C1-fields', '补记表单缺少字段行', `缺 ${fieldMissing.join('/')}`)
      }
      await shot(page, 'preview_manual_form')
      const focused = await page.evaluate(() => window.__expProbe.focusAmountInput())
      await page.keyboard.press('Escape')
      await settle(page, 300)
      s = await readState(page)
      if (!record('C', 'C2_form_esc', focused && !s.preview && s.panel, { focused, preview: s.preview })) {
        await fail(page, 'L1', 'C2-esc', '补记表单里按 Esc 没有只关闭表单', `focused=${focused} preview=${JSON.stringify(s.preview)} panel=${s.panel}`)
      }

      /* F 缩放 */
      for (const sc of SCALES) {
        await page.evaluate((v) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: v } }), sc)
        await settle(page, 260)
        const of = await page.evaluate(() => window.__expProbe.overflow())
        const am = await page.evaluate(() => window.__expProbe.amounts())
        const bad = am.filter((a) => !a.present || a.clipped)
        if (sc === 75 || sc === 100 || sc === 125) await shot(page, `scale_${sc}`)
        if (!record('F', `F_scale_${sc}`, of.length === 0 && bad.length === 0, { of, bad })) {
          await fail(page, 'L2', `F-scale-${sc}`, `${sc}% 缩放下消费页出现溢出或金额截断`, `${JSON.stringify(of.slice(0, 3))} ${JSON.stringify(bad.slice(0, 2))}`)
        }
        // 预览打开态同样检查字段行
        await page.evaluate(() => window.__expProbe.clickRow(0))
        await settle(page, 260)
        const of2 = await page.evaluate(() => window.__expProbe.overflow())
        if (sc === 125) await shot(page, 'scale_125_preview')
        if (!record('F', `F_scale_${sc}_preview`, of2.length === 0, { of2 })) {
          await fail(page, 'L2', `F-scale-${sc}-pv`, `${sc}% 缩放下预览侧板字段溢出`, JSON.stringify(of2.slice(0, 3)))
        }
        await page.keyboard.press('Escape')
        await settle(page, 200)
      }
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
      await settle(page, 200)

      /* E 订阅 */
      await page.evaluate(() => window.__expProbe.clickTab('订阅'))
      await settle(page, 300)
      const subRows = await page.evaluate(() => document.querySelectorAll('.quiet-row[data-expense-sub-id]').length)
      if (!record('E', 'E1_sub_rows', subRows > 0, { subRows })) {
        await fail(page, 'L2', 'E1-subs', '订阅视图没有订阅行', 'data-expense-sub-id 行数为 0')
      }
      await shot(page, 'subscriptions')
      await page.evaluate(() => {
        document.querySelector('.quiet-row[data-expense-sub-id] .quiet-row-hit')?.click()
      })
      await settle(page, 300)
      s = await readState(page)
      if (!record('E', 'E2_sub_preview', s.preview?.kind === 'subscription' && (s.preview.labels || []).includes('周期'), { preview: s.preview })) {
        await fail(page, 'L2', 'E2-sub-preview', '点击订阅行没有打开订阅预览', JSON.stringify(s.preview))
      }
      await shot(page, 'preview_subscription')
      await page.keyboard.press('Escape')
      await settle(page, 200)

      // E3 忽略当前预览中的订阅：页内垫片拦截 expense_set_subscription_status（共享 tauriMockBridge 未实现），断言预览自动收起且方向键不再意外弹回
      await page.evaluate(() => {
        const internals = window.__TAURI_INTERNALS__
        if (!internals || internals.__expSubShimInstalled) return
        const origInvoke = internals.invoke.bind(internals)
        internals.invoke = async (cmd, args = {}) => {
          if (cmd === 'expense_set_subscription_status') {
            const snap = window.__TAURI_MOCK__.getDb().expenses
            const items = Array.isArray(snap?.subscriptions?.items)
              ? snap.subscriptions.items.map((item) =>
                  item.id === args?.id ? { ...item, status: String(args?.status || item.status) } : item
                )
              : []
            return { ...snap, subscriptions: { ...snap.subscriptions, items } }
          }
          return origInvoke(cmd, args)
        }
        internals.__expSubShimInstalled = true
      })
      await page.evaluate(() => {
        document.querySelector('.quiet-row[data-expense-sub-id] .quiet-row-hit')?.click()
      })
      await settle(page, 300)
      await page.evaluate(() => {
        document.querySelector('[data-dhl-part="expenses-preview"] button[aria-label="忽略此项"]')?.click()
      })
      await settle(page, 300)
      const afterDismissPv = (await readState(page)).preview
      await page.evaluate(() => window.__expProbe.focusList())
      await page.keyboard.press('ArrowDown')
      await settle(page, 220)
      const afterDismissArrowPv = (await readState(page)).preview
      if (!record('E', 'E3_dismiss_closes_preview', !afterDismissPv && !afterDismissArrowPv, { afterDismissPv, afterDismissArrowPv })) {
        await fail(page, 'L2', 'E3-dismiss-pv', '忽略当前预览中的订阅后侧板未收起或按方向键意外弹回', JSON.stringify({ afterDismissPv, afterDismissArrowPv }))
      }

      /* 上一周期：本周期无记录空态 */
      await page.evaluate(() => window.__expProbe.clickTab('月'))
      await settle(page, 260)
      await page.evaluate(() => window.__expProbe.clickButton('上一周期'))
      await settle(page, 320)
      s = await readState(page)
      const periodEmpty = s.empty.find((e) => e.kind === 'period' || e.kind === 'filtered')
      if (!record('D', 'D2_period_empty', Boolean(periodEmpty && periodEmpty.title), { empty: s.empty, rows: s.rowCount })) {
        await fail(page, 'L3', 'D2-period-empty', '上一周期无记录时没有显示空状态', JSON.stringify(s.empty))
      }
      await shot(page, 'empty_period')

      /* 错误态：同步失败 */
      await page.evaluate(() => window.__expProbe.clickButton('下一周期'))
      await settle(page, 200)
      const canFail = await page.evaluate(() => typeof window.__TAURI_MOCK__?.setCommandFailure === 'function')
      if (canFail) {
        await page.evaluate(() => window.__TAURI_MOCK__.setCommandFailure('expense_sync_mail', '邮箱授权已过期，请到设置重新登录'))
        await page.click(PAGE_MENU)
        await page.click(menuItem('sync'))
        await settle(page, 400)
        s = await readState(page)
        if (!record('D', 'D3_error_notice', s.notice.includes('授权'), { notice: s.notice })) {
          await fail(page, 'L2', 'D3-error', '同步失败时面板内没有错误提示', `notice="${s.notice}"`)
        }
        await shot(page, 'error_sync')
        await page.evaluate(() => window.__TAURI_MOCK__.setCommandFailure('expense_sync_mail', null))
      } else {
        record('D', 'D3_error_notice_skipped', true, { reason: 'tauriMockBridge 无 setCommandFailure' })
      }
    } finally {
      await collect(win, 'records')
      await win.context.close()
    }
  }

  /* ==================== D：无记录空状态 + 加载态 ==================== */
  const emptyJob = async () => {
    const empty = {
      ...fixtures,
      expenses: {
        ...fixtures.expenses,
        records: [],
        meta: { ...fixtures.expenses.meta, totalRecordCount: 0, uncategorizedCount: 0 }
      }
    }
    const win = await expensesWindow(browser, baseUrl, empty, { waitFor: '.quiet-empty[data-dhl-part="expenses-empty"]' })
    const { page } = win
    try {
      const s = await readState(page)
      const e = s.empty.find((x) => x.kind === 'no-records')
      if (!record('D', 'D1_no_records', Boolean(e && e.title === '还没有消费记录' && e.action), { empty: s.empty })) {
        await fail(page, 'L2', 'D1-empty', '无记录时空状态标题或动作不对', JSON.stringify(s.empty))
      }
      await shot(page, 'empty_no_records')
    } finally {
      await collect(win, 'empty')
      await win.context.close()
    }
  }

  const loadingJob = async () => {
    const win = await expensesWindow(browser, baseUrl, fixtures, { asyncDelayMs: 4000, skipWait: true })
    const { page } = win
    try {
      await settle(page, 300)
      const s = await readState(page)
      const loading = s.panel && s.rowCount === 0 && s.empty.length === 0 && /—|加载中/.test(s.heroText)
      if (!record('D', 'D4_loading', loading, { heroText: s.heroText, rows: s.rowCount, empty: s.empty })) {
        await fail(page, 'L3', 'D4-loading', '加载中没有显示占位（大数字「—」/「加载中…」），或误显示空状态', `hero="${s.heroText}" rows=${s.rowCount} empty=${JSON.stringify(s.empty)}`)
      }
      await shot(page, 'loading')
    } finally {
      await collect(win, 'loading')
      await win.context.close()
    }
  }

  /* ==================== G：增删改（补记 / 改分类 / 外币校准 / 删除）+ 键盘与 Esc 层级 ==================== */
  const crudJob = async () => {
    const win = await expensesWindow(browser, baseUrl, fixtures)
    const { page } = win
    const db = () => page.evaluate(() => window.__TAURI_MOCK__.getDb().expenses.records)
    const rowCat = (id) =>
      page.evaluate((rid) => document.querySelector(`.quiet-row[data-expense-record-id="${rid}"]`)?.getAttribute('data-expense-category') ?? null, id)
    const openRow = async (id) => {
      await page.evaluate((rid) => document.querySelector(`.quiet-row[data-expense-record-id="${rid}"] .quiet-row-hit`)?.click(), id)
      await settle(page, 300)
    }
    const clickPv = async (action) => {
      const ok = await page.evaluate((a) => {
        const b = document.querySelector(`[data-dhl-part="expenses-preview"][data-state="open"] [data-expense-action="${a}"]`)
        b?.click()
        return Boolean(b)
      }, action)
      await settle(page, 260)
      return ok
    }
    try {
      await page.evaluate(() => window.__expProbe.clickTab('月'))
      await settle(page, 260)

      // G1 补记表单内：币种/分类下拉框按方向键、渠道胶囊按方向键、空白处按空格都不切换列表选中、不销毁未保存内容
      await page.evaluate(() => window.__expProbe.clickButton('手动补记一笔'))
      await settle(page, 320)
      await page.evaluate(() => window.__expProbe.focusAmountInput())
      await page.keyboard.type('12.34')
      await page.evaluate(() => document.querySelector('[data-dhl-part="expenses-preview"] [aria-label="币种"]')?.focus())
      await page.keyboard.press('ArrowDown')
      await settle(page, 200)
      await page.keyboard.press('Escape') // 只关下拉
      await settle(page, 160)
      await page.evaluate(() => document.querySelector('[data-dhl-part="expenses-preview"] [aria-label="消费分类"]')?.focus())
      await page.keyboard.press('ArrowDown')
      await settle(page, 200)
      await page.keyboard.press('Escape') // 只关分类下拉
      await settle(page, 160)
      await page.evaluate(() => document.querySelector('[data-dhl-part="expenses-preview"] [data-expense-channel="支付宝"]')?.focus())
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowUp')
      await settle(page, 200)
      // 表单空白处按空格不销毁表单
      await page.evaluate(() => {
        const form = document.querySelector('[data-dhl-part="expenses-manual-form"]')
        form?.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
      })
      await settle(page, 180)
      let s = await readState(page)
      const amountKept = await page.evaluate(() => document.querySelector('[data-dhl-part="expenses-preview"] input[aria-label="消费金额"]')?.value ?? null)
      if (!record('G', 'G1_form_keys_isolated', s.preview?.kind === 'manual' && amountKept === '12.34' && s.selected.length === 0, { kind: s.preview?.kind, amountKept, selected: s.selected })) {
        await fail(page, 'L1', 'G1-form-keys', '补记表单里按方向键或空格切走了列表选中或销毁了未保存表单', `kind=${s.preview?.kind} amount=${amountKept} selected=${s.selected.join(',')}`)
      }

      // G1b 校验错误显示在表单内联 role="alert" 且继续输入即清除
      await page.evaluate(() => {
        const input = document.querySelector('[data-dhl-part="expenses-preview"] input[aria-label="商户或消费项目"]')
        input?.focus()
      })
      await page.keyboard.press('Enter')
      await settle(page, 220)
      const errShown = await page.evaluate(() => (document.querySelector('[data-dhl-part="expenses-manual-form"] [role="alert"]')?.textContent || '').trim())
      await page.keyboard.type('探针补记店')
      await settle(page, 180)
      const errCleared = await page.evaluate(() => !document.querySelector('[data-dhl-part="expenses-manual-form"] [role="alert"]'))
      if (!record('G', 'G1b_form_error_inline_clear', Boolean(errShown.length >= 4 && errCleared), { errShown, errCleared })) {
        await fail(page, 'L2', 'G1b-form-error', '补记表单内联校验错误未完整显示或输入后未清除', JSON.stringify({ errShown, errCleared }))
      }

      // G2 补记保存后出现新行
      await page.keyboard.press('Enter')
      await settle(page, 420)
      const recs = await db()
      const added = recs.find((r) => r.merchant === '探针补记店')
      const addedRow = added ? await page.evaluate((id) => Boolean(document.querySelector(`.quiet-row[data-expense-record-id="${id}"]`)), added.id) : false
      s = await readState(page)
      if (!record('G', 'G2_add_manual', Boolean(added && added.amountCents === 1234 && added.channel === '微信' && addedRow && !s.preview), { added, addedRow, preview: s.preview })) {
        await fail(page, 'L1', 'G2-add', '补记保存后列表里没有出现新行', `db=${JSON.stringify(added)} row=${addedRow} preview=${JSON.stringify(s.preview)}`)
      }

      // G3 改分类：未分类记录 → 餐饮美食
      await openRow('exp-uncat-1')
      await shot(page, 'preview_uncategorized')
      await clickPv('category')
      await page.evaluate(() => Array.from(document.querySelectorAll('.expenses-cat-option')).find((b) => (b.textContent || '').includes('餐饮美食'))?.click())
      await settle(page, 360)
      const uncat = (await db()).find((r) => r.id === 'exp-uncat-1')
      const catAttr = await rowCat('exp-uncat-1')
      if (!record('G', 'G3_update_category', uncat?.category === '餐饮美食' && catAttr === '餐饮美食', { category: uncat?.category, catAttr })) {
        await fail(page, 'L1', 'G3-category', '改分类后数据或列表行没有更新', `db=${uncat?.category} row=${catAttr}`)
      }
      await page.keyboard.press('Escape')
      await settle(page, 260)

      // G4 外币校准：Esc 仅退出校准（不双消费关预览），再次进入输入 150.00 并保存
      await openRow('exp-fx-1')
      s = await readState(page)
      const fxLabels = s.preview?.labels || []
      await clickPv('calibrate')
      const fxFocusedEsc = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '外币实际入账人民币金额')
      await page.keyboard.press('Escape')
      await settle(page, 240)
      const fxEscKeptPv = (await readState(page)).preview?.id === 'exp-fx-1'
      const fxInputClosed = await page.evaluate(() => !document.querySelector('[data-dhl-part="expenses-preview"] input[aria-label="外币实际入账人民币金额"]'))
      const fxEscReturnFocus = await page.evaluate(() => document.activeElement?.getAttribute('data-expense-action') === 'calibrate')
      await clickPv('calibrate')
      const fxFocused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === '外币实际入账人民币金额')
      // 焦点在校准框时按方向键不得切走记录 / 丢草稿
      await page.keyboard.type('150')
      await page.keyboard.press('ArrowDown')
      await settle(page, 160)
      const stillFx = (await readState(page)).preview?.id === 'exp-fx-1'
      await page.keyboard.press('Enter')
      await settle(page, 380)
      const fx = (await db()).find((r) => r.id === 'exp-fx-1')
      const fxRowText = await page.evaluate(() => document.querySelector('.quiet-row[data-expense-record-id="exp-fx-1"] .expenses-row-amount')?.textContent?.trim() ?? '')
      if (!record('G', 'G4_calibrate_fx', fxLabels.includes('原币') && fxLabels.includes('入账') && fxFocusedEsc && fxEscKeptPv && fxInputClosed && fxEscReturnFocus && fxFocused && stillFx && fx?.settledCnyCents === 15000 && fxRowText === '¥150.00', { fxLabels, fxFocusedEsc, fxEscKeptPv, fxInputClosed, fxEscReturnFocus, fxFocused, stillFx, settled: fx?.settledCnyCents, fxRowText })) {
        await fail(page, 'L1', 'G4-fx', '外币校准未生效、Esc 双消费或校准框被列表导航打断', JSON.stringify({ fxLabels, fxFocusedEsc, fxEscKeptPv, fxInputClosed, fxEscReturnFocus, fxFocused, stillFx, settled: fx?.settledCnyCents, fxRowText }))
      }
      await shot(page, 'preview_fx_calibrated')

      // G5 Esc 层级：焦点在顶栏按钮上时 Esc 只关预览，不收起灵动岛；月预算编辑取消钮上 Esc 只退出预算编辑
      await page.evaluate(() => document.querySelector('.expenses-panel header button[aria-label="消费更多操作"]')?.focus())
      await page.keyboard.press('Escape')
      await settle(page, 300)
      s = await readState(page)
      const expanded = await page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded')) && Boolean(document.querySelector('.expenses-panel')))
      // 打开月预算编辑，聚焦取消钮后按 Esc
      await page.evaluate(() => document.querySelector('.expenses-budget-line, .expenses-hero-budget-btn')?.click())
      await settle(page, 220)
      await page.evaluate(() => document.querySelector('button[aria-label="取消编辑月预算"]')?.focus())
      await page.keyboard.press('Escape')
      await settle(page, 220)
      const budgetClosed = await page.evaluate(() => !document.querySelector('.expenses-budget-edit') && Boolean(document.querySelector('.island-hit-area.expanded .expenses-panel')))
      if (!record('G', 'G5_esc_from_toolbar', !s.preview && expanded && budgetClosed, { preview: s.preview, expanded, budgetClosed })) {
        await fail(page, 'L1', 'G5-esc-toolbar', '预览打开焦点在顶栏或预算取消钮上按 Esc 层级错乱', JSON.stringify({ preview: s.preview, expanded, budgetClosed }))
      }

      // G6 删除：两步确认 + 焦点落到「确认删除」+ Esc 只退出确认 + 关预览不留脏状态 + 确认后行消失
      const addedId = added?.id
      if (addedId) {
        await openRow(addedId)
        await clickPv('delete')
        const focusConfirm = await page.evaluate(() => document.activeElement?.getAttribute('data-expense-action') === 'confirm-delete')
        await page.keyboard.press('Escape')
        await settle(page, 220)
        s = await readState(page)
        const confirmGone = await page.evaluate(() => !document.querySelector('[data-expense-action="confirm-delete"]'))
        const pvKept = s.preview?.id === addedId
        await clickPv('delete')
        await page.keyboard.press('Escape') // 退出确认
        await page.keyboard.press('Escape') // 关预览
        await settle(page, 300)
        const noDirty = await page.evaluate(() => !document.querySelector('[data-expense-action="confirm-delete"]'))
        await openRow(addedId)
        await clickPv('delete')
        await clickPv('confirm-delete')
        await settle(page, 600)
        const gone = !(await db()).some((r) => r.id === addedId)
        const rowGone = await page.evaluate((id) => !document.querySelector(`.quiet-row[data-expense-record-id="${id}"]`), addedId)
        const panelAlive = await page.evaluate(() => Boolean(document.querySelector('.island-hit-area.expanded .expenses-panel')))
        if (!record('G', 'G6_delete', focusConfirm && confirmGone && pvKept && noDirty && gone && rowGone && panelAlive, { focusConfirm, confirmGone, pvKept, noDirty, gone, rowGone, panelAlive })) {
          await fail(page, 'L1', 'G6-delete', '删除确认的焦点 / Esc / 脏状态或删除结果不对', JSON.stringify({ focusConfirm, confirmGone, pvKept, noDirty, gone, rowGone, panelAlive }))
        }
      } else {
        record('G', 'G6_delete', false, { reason: '补记失败，无可删记录' })
      }

      // G7 行 ··· 菜单删除：第一次只进入确认，Esc 取消且不关岛；两次点击才删除，焦点不落回 body
      const openRowMenu = async () => {
        await page.hover('.quiet-row[data-expense-record-id="exp-uncat-1"] .quiet-row-main', { force: true })
        await page.click('.quiet-row[data-expense-record-id="exp-uncat-1"] [aria-label="更多记录操作"]')
        await settle(page, 220)
      }
      const hasRecord = async () => (await db()).some((r) => r.id === 'exp-uncat-1')
      await openRowMenu()
      await page.click(menuItem('delete'))
      await settle(page, 200)
      const armed = await page.evaluate(() => document.querySelector('.clip-more-menu [data-menu-id="delete"]')?.getAttribute('data-armed') === 'true')
      const keptWhenArmed = await hasRecord()
      await page.keyboard.press('Escape')
      await settle(page, 220)
      const menuCancel = await page.evaluate(() => !document.querySelector('.clip-more-menu') && Boolean(document.querySelector('.island-hit-area.expanded .expenses-panel')))
      const keptAfterEsc = await hasRecord()
      await openRowMenu()
      await page.click(menuItem('delete'))
      await page.click(menuItem('delete'))
      await settle(page, 600)
      const deleted = !(await hasRecord())
      const focusKept = await page.evaluate(() => document.activeElement !== document.body)
      const g7 = { armed, keptWhenArmed, menuCancel, keptAfterEsc, deleted, focusKept }
      if (!record('G', 'G7_menu_delete_confirm', Object.values(g7).every(Boolean), g7)) {
        await fail(page, 'L1', 'G7-menu-delete', '行菜单删除的二次确认、Esc 取消或删除后焦点不对', JSON.stringify(g7))
      }
    } finally {
      await collect(win, 'crud')
      await win.context.close()
    }
  }

  /* ==================== H：版式 ==================== */
  const layoutJob = async () => {
    const many = {
      ...fixtures,
      expenses: {
        ...fixtures.expenses,
        records: Array.from({ length: 4 }, (_, n) =>
          fixtures.expenses.records.map((r) => ({ ...r, id: `${r.id}-${n}` }))
        ).flat()
      }
    }
    const win = await expensesWindow(browser, baseUrl, many)
    const { page } = win
    try {
      await page.evaluate(() => window.__expProbe.clickTab('月'))
      await settle(page, 300)
      const mounted = (await readState(page)).rowCount
      await page.evaluate(() => window.__expProbe.focusList())
      for (let i = 0; i < 40; i++) await page.keyboard.press('ArrowDown')
      await settle(page, 300)
      const end = await readState(page)
      const inMonth = await page.evaluate(() => Number((document.querySelector('.expenses-hero-sub')?.textContent || '').match(/(\d+) 笔/)?.[1] || 0))
      if (!record('H', 'H1_progressive_rows', mounted > 0 && mounted < inMonth && end.rowCount > 40 && end.selected.length === 1, { mounted, inMonth, afterArrows: end.rowCount, selected: end.selected })) {
        await fail(page, 'L2', 'H1-progressive', '明细没有分批挂载，或方向键下移超过首批后选中行不在页面里', JSON.stringify({ mounted, inMonth, afterArrows: end.rowCount, selected: end.selected }))
      }
      await page.evaluate(() => { document.querySelector('.expenses-scroll-area').scrollTop = 0 })
      await settle(page, 400)

      const first = page.locator(ROW).first()
      await first.locator('.quiet-row-main').hover({ force: true })
      await settle(page, 320)
      const hover = await first.evaluate((row) => {
        const box = (sel) => row.querySelector(sel)?.getBoundingClientRect()
        const amount = box('.expenses-row-amount')
        const main = box('.quiet-row-main')
        const primary = box('.quiet-row-actions .calm-primary')
        const more = box('.clip-more-trigger')
        return {
          amount: Boolean(amount && amount.width > 0),
          primaryLeftOfAmount: Boolean(primary && primary.width > 0 && amount && primary.right <= amount.left),
          moreLeftOfAmount: Boolean(more && more.width > 0 && amount && more.right <= amount.left),
          titleClear: Boolean(primary && main && main.right <= primary.left + 0.5)
        }
      })
      if (!record('H', 'H2_hover_keeps_amount', Object.values(hover).every(Boolean), hover)) {
        await fail(page, 'L2', 'H2-hover', '悬停时金额不可见，或动作盖住了标题 / 金额', JSON.stringify(hover))
      }

      const heads = []
      for (const tab of ['日', '周', '月', '订阅']) {
        await page.evaluate((t) => window.__expProbe.clickTab(t), tab)
        await settle(page, 320)
        heads.push(await page.evaluate(() => {
          const row = document.querySelector('.expenses-hero-row').getBoundingClientRect()
          return {
            top: Math.round(row.top),
            height: Math.round(row.height),
            head: Math.round(document.querySelector('.expenses-panel header').getBoundingClientRect().height),
            menus: document.querySelectorAll('.expenses-panel header .clip-more-trigger').length
          }
        }))
      }
      const same = heads.every((h) => h.top === heads[0].top && h.height === heads[0].height && h.head === 32 && h.menus === 1)
      if (!record('H', 'H3_head_stable', same, { heads })) {
        await fail(page, 'L3', 'H3-head', '页头不是单行 32px / 单个 ···，或各页签抬头行位置不一致', JSON.stringify(heads))
      }
      await page.click(PAGE_MENU)
      const ids = await page.evaluate(() => Array.from(document.querySelectorAll('.clip-more-menu [data-menu-id]')).map((el) => el.getAttribute('data-menu-id')))
      const need = ['classify', 'sync', 'scan-subs', 'budget', 'export-range', 'export-all']
      if (!record('H', 'H4_page_menu', need.every((id) => ids.includes(id)), { ids })) {
        await fail(page, 'L1', 'H4-menu', '本页 ··· 菜单缺项', ids.join(','))
      }
      await page.keyboard.press('Escape')
    } finally {
      await collect(win, 'layout')
      await win.context.close()
    }
  }

  /* ==================== L：极简石墨浅色 ==================== */
  const lightJob = async () => {
    const win = await expensesWindow(browser, baseUrl, fixtures, { colorScheme: 'light' })
    const { page } = win
    try {
      await page.evaluate(() => window.__expProbe.clickTab('月'))
      await settle(page, 260)
      const tone = await page.evaluate(() => document.documentElement.getAttribute('data-tone'))
      await shot(page, 'light_records')
      // 全部可见徽标：字母色与（合成后）底色对比度 ≥ 4.5
      const monos = await page.evaluate(() => {
        const parse = (s) => {
          const str = String(s)
          const cs = str.match(/color\(srgb\s+([^)]+)\)/)
          if (cs) {
            const p = cs[1].split(/[\s/]+/).filter(Boolean).map(Number)
            return { r: p[0] * 255, g: p[1] * 255, b: p[2] * 255, a: p.length > 3 ? p[3] : 1 }
          }
          const m = str.match(/rgba?\(([^)]+)\)/)
          if (!m) return null
          const p = m[1].split(/[,\s/]+/).filter(Boolean).map(Number)
          return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
        }
        const over = (top, bot) => ({ r: top.r * top.a + bot.r * (1 - top.a), g: top.g * top.a + bot.g * (1 - top.a), b: top.b * top.a + bot.b * (1 - top.a), a: 1 })
        const lum = (c) => {
          const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
          return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b)
        }
        const effBg = (el) => {
          const stack = []
          for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
            const st = getComputedStyle(c)
            const img = st.backgroundImage
            if (img && img.includes('gradient')) {
              const cols = img.match(/(?:rgba?|color)\([^)]+\)/g) || []
              const parsed = cols.map(parse).filter(Boolean)
              if (parsed.length) stack.push(parsed.reduce((acc, x) => ({ r: acc.r + x.r / parsed.length, g: acc.g + x.g / parsed.length, b: acc.b + x.b / parsed.length, a: acc.a + x.a / parsed.length }), { r: 0, g: 0, b: 0, a: 0 }))
            }
            const bg = parse(st.backgroundColor)
            if (bg && bg.a > 0) stack.push(bg)
            if (stack.length && stack[stack.length - 1].a >= 0.99) break
          }
          let out = { r: 247, g: 247, b: 249, a: 1 }
          for (let i = stack.length - 1; i >= 0; i--) out = over(stack[i], out)
          return out
        }
        return Array.from(document.querySelectorAll('.quiet-row[data-expense-record-id] .quiet-row-mono'))
          .filter((el) => el.getBoundingClientRect().height > 0)
          .slice(0, 12)
          .map((el) => {
            const fg = parse(getComputedStyle(el).color)
            const bg = effBg(el)
            const L1 = lum(over(fg, bg))
            const L2 = lum(bg)
            const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05)
            return { id: el.closest('[data-expense-record-id]')?.getAttribute('data-expense-record-id'), cat: el.closest('[data-expense-category]')?.getAttribute('data-expense-category'), ratio: Math.round(ratio * 100) / 100 }
          })
      })
      const low = monos.filter((m) => m.ratio < 4.5)
      const uncat = monos.find((m) => m.id === 'exp-uncat-1')
      if (!record('L', 'L1_light_mono_contrast', tone === 'light' && Boolean(uncat) && low.length === 0, { tone, monos })) {
        await fail(page, 'L1', 'L1-mono-contrast', '极简石墨浅色下首字母徽标对比度不足 4.5:1', `tone=${tone} low=${JSON.stringify(low)} uncat=${JSON.stringify(uncat)}`)
      }
      await page.evaluate(() => document.querySelector('.quiet-row[data-expense-record-id="exp-uncat-1"] .quiet-row-hit')?.click())
      await settle(page, 320)
      await shot(page, 'light_preview_uncategorized')
      await page.keyboard.press('Escape')
      await settle(page, 240)
      await page.evaluate(() => document.querySelector('.quiet-row[data-expense-record-id="exp-fx-1"] .quiet-row-hit')?.click())
      await settle(page, 320)
      await shot(page, 'light_preview_fx')
      await page.keyboard.press('Escape')
      await settle(page, 240)
      await page.evaluate(() => window.__expProbe.clickButton('手动补记一笔'))
      await settle(page, 320)
      await shot(page, 'light_manual_form')
      await page.keyboard.press('Escape')
      await settle(page, 240)
      await page.evaluate(() => window.__expProbe.clickTab('订阅'))
      await settle(page, 300)
      await shot(page, 'light_subscriptions')
    } finally {
      await collect(win, 'light')
      await win.context.close()
    }
  }

  await Promise.all([recordsJob(), emptyJob(), loadingJob(), crudJob(), layoutJob(), lightJob()])

  return {
    name: 'expenses',
    title: '探针：消费页安静列表 + 预览侧板',
    elapsedMs: Date.now() - t0,
    checked: checks.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: { checks, shots }
  }
}
