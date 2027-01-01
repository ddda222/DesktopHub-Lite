/**
 * 探针 notifications：通知页改版（安静列表 + 分栏/覆盖预览 + 空状态）真实浏览器交互验收。
 *
 * DOM 契约（src/features/notifications/NotificationsCenter.tsx）：
 * - 根 .notifications-center；三个滚动容器 .scroll-y[data-quiet-focus-root]
 * - 行 .quiet-row[data-notif-kind="auth|system|code|feed|wechat|mail|mail-code"][data-index][data-selected]，
 *   可删行带 [data-delete-id] 与 data-dhl-part="notification-card"；Orca 账号行 [data-orca-account]
 * - 行尾主动作 .quiet-row-go；预览容器 .quiet-pv-layout[data-open]；侧板 section.quiet-pv[data-notif-preview][data-state]
 * - 空状态 .quiet-empty[data-notif-empty="system|system-off|agent|mail"]；待答块 .notif-approval
 *
 * 断言：
 * A 系统通知：行数 = fixture 条数（账实）、验证码行识别、默认选中与 ↵ 文案、Enter 复制原位换「已复制」、
 *   空格开分栏预览（侧板 data-state=open、行变紧凑）、Esc 先关预览且岛仍展开、行内「···」清除后行数减 1
 * B 空状态：无通知 / 系统通知关闭（带「开启」）
 * C 智能体：动态行数 = fixture、Orca 账号行、覆盖式预览；待答块出现时 Orca 看板默认折叠、队列 1 / N；Orca 错误行
 * D 微信与邮件：邮件行数 = fixture、微信提醒行、验证码邮件 Enter 复制、预览「在浏览器打开」、空状态
 * E 75%–125% 缩放：行尾不越出行框、滚动容器无横向溢出（含预览打开的紧凑态）
 * F 预览开合、切页前后灵动岛外框宽高不变
 *
 * 注册（由协调者合并进 uiProbes.mjs）：
 *   import { runProbeNotifications } from './uiProbeNotifications.mjs'
 *   { key: 'notifications', title: '通知页安静列表与预览', run: runProbeNotifications }
 */
import { getIslandClip, makeIssue, openMockWindow, saveShot, waitRafs } from './uiProbes.mjs'

const ROOT = '.notifications-center'
const SCALES = [75, 85, 100, 110, 115, 120, 125]

const SYS_CODE_CONTEXT_RE = /(验证码|校验码|动态码|安全码|口令|verification\s*code|one-time\s*code|\botp\b|passcode)/i

function cloneFx(fixtures) {
  return JSON.parse(JSON.stringify(fixtures))
}

function makeApprovalItems() {
  return [
    {
      id: 'appr-1',
      source: 'Codex',
      tool: 'shell',
      title: '运行 pnpm run test:ui',
      details: JSON.stringify({ command: 'pnpm run test:ui -- --only=notifications', description: '跑通知页探针' }),
      context: '工作区：DesktopHub-Lite / react',
      kind: 'approval',
      projectName: 'DesktopHub-Lite',
      replyMode: 'direct',
      worktreeSelector: 'react'
    },
    {
      id: 'appr-2',
      source: 'Orca',
      tool: 'ask',
      title: '选择通知页预览模式',
      details: '',
      context: '',
      kind: 'questions',
      projectName: 'DesktopHub-Lite',
      roleLabel: '主会话',
      replyMode: 'jump-confirm',
      questions: [
        {
          id: 'q1',
          header: '预览',
          question: '智能体段的预览用哪种打开方式？',
          detail: '',
          options: [
            { label: '覆盖式（推荐）', description: '待答块保持整宽', recommended: true },
            { label: '分栏', description: '列表收窄到 206px' }
          ],
          multiSelect: false,
          fixed: false
        }
      ]
    }
  ]
}

async function settle(page, ms = 180) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 3)
}

async function openNotif(browser, baseUrl, fx, extra = {}) {
  const win = await openMockWindow(browser, baseUrl, fx, {
    windowLabel: 'bar',
    reducedMotion: true,
    asyncDelayMs: extra.asyncDelayMs || 0,
    settleMs: 160,
    afterSignalMs: 140,
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'notifications',
      islandShape: 'notch',
      theme: 'dark',
      islandReducedMotion: true,
      ...(extra.ui || {})
    }
  })
  try {
    await win.page.waitForSelector(ROOT, { timeout: 5000 })
  } catch {
    /* 由调用方报告缺失 */
  }
  await settle(win.page, extra.asyncDelayMs ? 60 : 260)
  return win
}

/** 页面内读取当前段状态 */
function readState(rootSel) {
  const root = document.querySelector(rootSel)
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
  if (!root) return { present: false }
  const rows = Array.from(root.querySelectorAll('.quiet-row')).filter((r) => r.getBoundingClientRect().height > 0)
  const rowInfo = rows.map((r) => {
    const go = r.querySelector('.quiet-row-go')
    const hoverPrimary = r.querySelector('.quiet-row-actions .calm-primary')
    const goShown = visible(go)
    const hoverShown = visible(hoverPrimary)
    const primary = hoverShown ? hoverPrimary : go
    return {
      kind: r.getAttribute('data-notif-kind') || (r.hasAttribute('data-orca-account') ? 'orca' : ''),
      index: r.getAttribute('data-index'),
      selected: r.getAttribute('data-selected') === 'true',
      compact: r.getAttribute('data-compact') === 'true',
      deleteId: r.getAttribute('data-delete-id'),
      part: r.getAttribute('data-dhl-part'),
      goText: primary ? (primary.textContent || '').trim() : null,
      goVisible: goShown || hoverShown,
      goDone: Boolean(
        (go && go.getAttribute('data-done') === 'true') ||
        (hoverPrimary && hoverPrimary.getAttribute('data-done') === 'true')
      ),
      text: (r.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80)
    }
  })
  const layout = root.querySelector('.quiet-pv-layout')
  const sheet = root.querySelector('section.quiet-pv')
  const tabs = Array.from(root.querySelectorAll('[role="tab"]'))
  const island = document.querySelector('.island')
  const empty = root.querySelector('.quiet-empty')
  return {
    present: true,
    activeTab: (tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.textContent || '').trim(),
    rows: rowInfo,
    layoutOpen: layout ? layout.getAttribute('data-open') : null,
    layoutMode: layout ? layout.getAttribute('data-preview-mode') : null,
    sheet: sheet
      ? {
          state: sheet.getAttribute('data-state'),
          kind: sheet.getAttribute('data-notif-preview'),
          visible: visible(sheet),
          text: (sheet.innerText || '').replace(/\s+/g, ' ').slice(0, 400),
          hasCodeSlots: Boolean(sheet.querySelector('.rb-code-slots'))
        }
      : null,
    empty: empty ? { kind: empty.getAttribute('data-notif-empty'), text: (empty.innerText || '').trim() } : null,
    approval: (() => {
      const a = root.querySelector('.notif-approval')
      if (!a) return null
      return {
        visible: visible(a),
        queue: (a.querySelector('.queue-counter')?.textContent || '').trim(),
        part: a.parentElement?.getAttribute('data-dhl-part') || null
      }
    })(),
    orcaRows: root.querySelectorAll('[data-orca-account]').length,
    orcaError: Boolean(root.querySelector('.orca-board .notif-inline-error')),
    statusText: (root.querySelector('.notif-agent-status-text')?.textContent || '').trim(),
    island: island ? rectOf(island) : null
  }
}

async function state(page) {
  return page.evaluate(readState, ROOT)
}

async function clickTab(page, re) {
  await page.evaluate(
    ({ root, src }) => {
      const r = new RegExp(src)
      Array.from(document.querySelectorAll(`${root} [role="tab"]`))
        .find((b) => r.test(b.textContent || ''))
        ?.click()
    },
    { root: ROOT, src: re }
  )
  await settle(page, 320)
}

async function focusList(page) {
  await page.evaluate((root) => {
    const lists = Array.from(document.querySelectorAll(`${root} [data-quiet-focus-root]`))
    const el = lists.find((l) => l.getBoundingClientRect().height > 0)
    el?.focus({ preventScroll: true })
  }, ROOT)
  await waitRafs(page, 2)
}

function sizeDrift(a, b) {
  if (!a || !b) return null
  return Math.max(Math.abs(a.width - b.width), Math.abs(a.height - b.height))
}

/** 行尾不越出行框、滚动容器无横向溢出 */
function measureFit(rootSel) {
  const root = document.querySelector(rootSel)
  if (!root) return { problems: ['根节点缺失'] }
  const problems = []
  for (const sc of Array.from(root.querySelectorAll('[data-quiet-focus-root]'))) {
    if (sc.getBoundingClientRect().height <= 0) continue
    if (sc.scrollWidth > sc.clientWidth + 1) problems.push(`滚动容器横向溢出 ${sc.scrollWidth}>${sc.clientWidth}`)
  }
  for (const row of Array.from(root.querySelectorAll('.quiet-row'))) {
    const rr = row.getBoundingClientRect()
    if (rr.height <= 0) continue
    const end = row.querySelector('.quiet-row-end')
    const label = (row.getAttribute('data-notif-kind') || 'orca') + '#' + row.getAttribute('data-index')
    if (end) {
      const er = end.getBoundingClientRect()
      if (er.right > rr.right + 0.5) problems.push(`${label} 行尾越出 ${(er.right - rr.right).toFixed(1)}px`)
    }
    const main = row.querySelector('.quiet-row-main')
    if (main && end) {
      const mr = main.getBoundingClientRect()
      const er = end.getBoundingClientRect()
      if (er.width > 0 && mr.right > er.left + 0.5) problems.push(`${label} 主体压住行尾 ${(mr.right - er.left).toFixed(1)}px`)
    }
    for (const sel of ['.quiet-row-t', '.notif-otp']) {
      const t = row.querySelector(sel)
      if (t && t.getBoundingClientRect().right > rr.right + 0.5) problems.push(`${label} ${sel} 越出行框`)
    }
  }
  return { problems }
}

export async function runProbeNotifications(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const checks = []
  const unhandled = new Set()
  const shots = {}
  const add = (sev, id, title, detail, extra) => issues.push(makeIssue('notifications', sev, `notif-${id}`, title, detail, extra))
  const pass = (id, detail) => checks.push({ id, ok: true, detail })
  const shot = async (page, name) => {
    const p = await saveShot(page, ctx, `NOTIF_${name}`, await getIslandClip(page))
    if (p) shots[name] = p
    return p
  }
  const collect = async (win) => {
    for (const c of await win.readUnhandled()) unhandled.add(c)
    for (const e of win.errors) add('L2', `err-${issues.length}`, '运行时错误', e)
  }

  /* ---------------- A 系统通知 ---------------- */
  {
    const fx = cloneFx(fixtures)
    const items = fx.notifications.items
    const expectCode = items.filter((it) => SYS_CODE_CONTEXT_RE.test(`${it.title} ${it.body}`)).length
    const win = await openNotif(browser, baseUrl, fx)
    const { page } = win
    try {
      let s = await state(page)
      if (!s.present) {
        add('L1', 'sys-missing', '通知页未渲染', '.notifications-center 缺失')
      } else {
        const sysRows = s.rows.filter((r) => r.kind === 'system' || r.kind === 'code')
        if (sysRows.length !== items.length) add('L1', 'sys-count', '系统通知行数与 fixture 不符', `行=${sysRows.length} fixture=${items.length}`)
        else pass('sys-count', `${sysRows.length}`)
        const codeRows = s.rows.filter((r) => r.kind === 'code').length
        if (codeRows !== expectCode) add('L2', 'sys-code', '验证码通知识别数不符', `验证码行=${codeRows} 预期=${expectCode}`)
        else pass('sys-code', `${codeRows}`)
        if (sysRows.some((r) => r.part !== 'notification-card' || !r.deleteId)) add('L2', 'sys-hooks', '系统通知行缺少 data-dhl-part / data-delete-id 钩子', JSON.stringify(sysRows.map((r) => [r.part, r.deleteId])))
        const first = s.rows[0]
        if (!first?.selected) add('L2', 'sys-default-sel', '默认未选中首行', JSON.stringify(first))
        else if (!first.goVisible || !/打开|复制/.test(first.goText || '')) add('L2', 'sys-go', '选中行行尾主动作缺失', JSON.stringify(first))
        else pass('sys-default', first.goText)
        await shot(page, 'system_rows')

        const island0 = s.island
        await focusList(page)
        const codeIdx = s.rows.findIndex((r) => r.kind === 'code')
        for (let i = 0; i < codeIdx; i++) await page.keyboard.press('ArrowDown')
        await settle(page, 120)
        s = await state(page)
        const sel = s.rows.find((r) => r.selected)
        if (codeIdx >= 0 && (sel?.kind !== 'code' || !/复制/.test(sel.goText || ''))) add('L2', 'sys-code-go', '验证码行主动作不是「复制」', JSON.stringify(sel))
        await page.keyboard.press('Enter')
        await settle(page, 220)
        s = await state(page)
        const selDone = s.rows.find((r) => r.selected)
        if (codeIdx >= 0 && !(selDone?.goDone && /已复制/.test(selDone.goText || ''))) add('L2', 'sys-copy-done', 'Enter 复制验证码后行尾未原位换「已复制」', JSON.stringify(selDone))
        else pass('sys-copy-done', selDone?.goText)

        await page.keyboard.press('Space')
        await settle(page, 380)
        s = await state(page)
        if (s.layoutOpen !== 'true' || s.sheet?.state !== 'open' || !s.sheet.visible) add('L1', 'sys-preview-open', '空格未打开分栏预览', JSON.stringify({ layout: s.layoutOpen, sheet: s.sheet }))
        else {
          pass('sys-preview-open', s.sheet.kind)
          if (s.layoutMode !== 'split') add('L3', 'sys-preview-mode', '系统通知预览应为分栏', s.layoutMode)
          if (codeIdx >= 0 && !s.sheet.hasCodeSlots) add('L2', 'sys-preview-code', '验证码通知预览缺少分格验证码', s.sheet.text)
          if (!s.rows.every((r) => r.compact)) add('L3', 'sys-compact', '分栏预览打开后列表行未切紧凑档', '')
        }
        const drift = sizeDrift(island0, s.island)
        if (drift !== null && drift > 0.5) add('L1', 'sys-island-size', '打开预览后灵动岛外框尺寸变化', `${drift.toFixed(1)}px`)
        await shot(page, 'system_preview')
        await page.keyboard.press('Escape')
        await settle(page, 380)
        s = await state(page)
        const expanded = await page.evaluate(() => window.__TAURI_MOCK__?.getUiState?.().islandExpanded)
        if (s.layoutOpen === 'true' || s.sheet?.state === 'open') add('L1', 'sys-esc', 'Esc 未先关闭预览', JSON.stringify(s.sheet))
        else if (!s.present || expanded === false) add('L1', 'sys-esc-collapse', 'Esc 关预览时把灵动岛也收起了', '')
        else pass('sys-esc', 'ok')

        const before = s.rows.filter((r) => r.deleteId).length
        const sysRow = page.locator(`${ROOT} .quiet-row[data-notif-kind="system"]`).first()
        await sysRow.hover({ timeout: 3000 }).catch(() => {})
        await settle(page, 120)
        await sysRow.locator('.clip-more-trigger').click({ timeout: 3000 }).catch(() => {})
        await settle(page, 160)
        await page.locator('[data-menu-id="dismiss"]').click({ timeout: 3000 }).catch(() => {})
        await settle(page, 700)
        s = await state(page)
        const after = s.rows.filter((r) => r.deleteId).length
        if (after !== before - 1) add('L2', 'sys-delete', '清除通知后行数未减 1', `${before} → ${after}`)
        else pass('sys-delete', `${before}→${after}`)

        /* E 缩放 */
        for (const scale of SCALES) {
          await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
          await settle(page, 220)
          const fit = await page.evaluate(measureFit, ROOT)
          if (fit.problems.length) {
            const p = await shot(page, `scale_${scale}`)
            add('L2', `scale-${scale}`, `${scale}% 缩放下系统通知行裁切或溢出`, fit.problems.slice(0, 6).join('；'), { shot: p })
          } else pass(`scale-${scale}`, 'ok')
        }
        await focusList(page)
        await page.keyboard.press('Space')
        await settle(page, 380)
        const fitCompact = await page.evaluate(measureFit, ROOT)
        if (fitCompact.problems.length) add('L2', 'scale-125-compact', '125% 缩放分栏预览打开时行裁切', fitCompact.problems.slice(0, 6).join('；'), { shot: await shot(page, 'scale_125_preview') })
        else pass('scale-125-compact', 'ok')
        await shot(page, 'system_preview_125')
      }
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* ---------------- B 空状态 ---------------- */
  {
    const fx = cloneFx(fixtures)
    fx.notifications.items = []
    const win = await openNotif(browser, baseUrl, fx)
    try {
      const s = await state(win.page)
      if (s.empty?.kind !== 'system' || !/没有新通知/.test(s.empty.text)) add('L2', 'empty-system', '无通知时空状态缺失', JSON.stringify(s.empty))
      else pass('empty-system', s.empty.text)
      await shot(win.page, 'system_empty')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    const win = await openNotif(browser, baseUrl, fx, { ui: { enableSystemNotifications: false } })
    try {
      const s = await state(win.page)
      const hasEnable = await win.page.evaluate((root) => Boolean(Array.from(document.querySelectorAll(`${root} .quiet-empty-action`)).find((b) => /开启/.test(b.textContent || ''))), ROOT)
      if (s.empty?.kind !== 'system-off' || !hasEnable) add('L2', 'empty-off', '系统通知关闭空状态缺少「开启」', JSON.stringify(s.empty))
      else pass('empty-off', 'ok')
      await shot(win.page, 'system_off')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* ---------------- C 智能体 ---------------- */
  {
    const fx = cloneFx(fixtures)
    const win = await openNotif(browser, baseUrl, fx)
    const { page } = win
    try {
      const island0 = (await state(page)).island
      await clickTab(page, '智能体')
      await settle(page, 300)
      let s = await state(page)
      const feedRows = s.rows.filter((r) => r.kind === 'feed')
      if (feedRows.length !== fx.agentFeed.length) add('L1', 'agent-count', '智能体动态行数与 fixture 不符', `行=${feedRows.length} fixture=${fx.agentFeed.length}`)
      else pass('agent-count', `${feedRows.length}`)
      if (s.orcaRows < 1) add('L2', 'agent-orca', 'Orca 账号行未渲染', `${s.orcaRows}`)
      const drift = sizeDrift(island0, s.island)
      if (drift !== null && drift > 0.5) add('L1', 'agent-island-size', '切到智能体后灵动岛外框尺寸变化', `${drift.toFixed(1)}px`)
      await shot(page, 'agent_rows')
      await focusList(page)
      const firstFeed = s.rows.findIndex((r) => r.kind === 'feed')
      for (let i = 0; i < firstFeed; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Space')
      await settle(page, 380)
      s = await state(page)
      if (s.sheet?.state !== 'open' || s.sheet.kind !== 'feed') add('L2', 'agent-preview', '智能体动态预览未打开', JSON.stringify(s.sheet))
      else if (s.layoutMode !== 'overlay') add('L3', 'agent-preview-mode', '智能体预览应为覆盖式', s.layoutMode)
      else pass('agent-preview', 'overlay')
      await shot(page, 'agent_preview')
      await page.keyboard.press('Escape')
      await settle(page, 300)
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    const items = makeApprovalItems()
    fx.approvalSnapshot = { revision: 2, count: items.length, current: items[0], items }
    const win = await openNotif(browser, baseUrl, fx)
    const { page } = win
    try {
      await clickTab(page, '智能体')
      await settle(page, 300)
      const s = await state(page)
      if (!s.approval?.visible) add('L1', 'approval-visible', '待答块未显示', JSON.stringify(s.approval))
      else {
        if (s.approval.queue !== `1 / ${items.length}`) add('L3', 'approval-queue', '待答队列计数不符', s.approval.queue)
        if (s.approval.part !== 'notification-card') add('L3', 'approval-part', '待答块缺 data-dhl-part="notification-card"', String(s.approval.part))
        if (s.orcaRows !== 0) add('L3', 'approval-board', '有待答时 Orca 看板未默认折叠', `${s.orcaRows}`)
        pass('approval', s.approval.queue)
      }
      await shot(page, 'agent_approval')
      await page.evaluate((root) => document.querySelector(`${root} .queue-nav button[aria-label="下一条请求"]`)?.click(), ROOT)
      await settle(page, 260)
      await shot(page, 'agent_question')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    fx.orcaAccounts.error = 'Orca 未运行（连接被拒绝）'
    const win = await openNotif(browser, baseUrl, fx)
    const { page } = win
    try {
      await clickTab(page, '智能体')
      await settle(page, 300)
      const s = await state(page)
      if (!s.orcaError || !/连接异常/.test(s.statusText)) add('L2', 'agent-error', 'Orca 错误未在状态行与看板就近显示', JSON.stringify({ e: s.orcaError, t: s.statusText }))
      else pass('agent-error', s.statusText)
      await shot(page, 'agent_error')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    fx.agentFeed = []
    const win = await openNotif(browser, baseUrl, fx)
    try {
      await clickTab(win.page, '智能体')
      const s = await state(win.page)
      if (s.empty?.kind !== 'agent') add('L2', 'agent-empty', '智能体空状态缺失', JSON.stringify(s.empty))
      else pass('agent-empty', s.empty.text)
      await shot(win.page, 'agent_empty')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    // 数据异步到达（800ms）：首帧即最终布局，不出现错位
    const fx = cloneFx(fixtures)
    const win = await openNotif(browser, baseUrl, fx, { asyncDelayMs: 800 })
    try {
      await clickTab(win.page, '智能体')
      await shot(win.page, 'agent_loading')
      await win.page.waitForTimeout(1200)
      await settle(win.page, 200)
      const s = await state(win.page)
      const feedRows = s.rows.filter((r) => r.kind === 'feed').length
      if (feedRows !== fx.agentFeed.length) add('L2', 'agent-async', '异步到达后动态行数不符', `${feedRows}/${fx.agentFeed.length}`)
      else pass('agent-async', `${feedRows}`)
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* ---------------- D 微信与邮件 ---------------- */
  {
    const fx = cloneFx(fixtures)
    const win = await openNotif(browser, baseUrl, fx, { ui: { wechatAttention: true } })
    const { page } = win
    try {
      await clickTab(page, '微信|邮件')
      let s = await state(page)
      const mailRows = s.rows.filter((r) => r.kind === 'mail' || r.kind === 'mail-code')
      if (mailRows.length !== fx.mailNotices.length) add('L1', 'mail-count', '邮件行数与 fixture 不符', `行=${mailRows.length} fixture=${fx.mailNotices.length}`)
      else pass('mail-count', `${mailRows.length}`)
      const codeMails = fx.mailNotices.filter((m) => m.code).length
      if (s.rows.filter((r) => r.kind === 'mail-code').length !== codeMails) add('L2', 'mail-code', '验证码邮件识别数不符', '')
      if (!s.rows.some((r) => r.kind === 'wechat')) add('L2', 'mail-wechat', '微信提醒行缺失', '')
      if (mailRows.some((r) => r.part !== 'notification-card')) add('L3', 'mail-part', '邮件行缺 data-dhl-part="notification-card"', '')
      await shot(page, 'messages_rows')
      await focusList(page)
      const codeIdx = s.rows.findIndex((r) => r.kind === 'mail-code')
      for (let i = 0; i < codeIdx; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Enter')
      await settle(page, 260)
      s = await state(page)
      const sel = s.rows.find((r) => r.selected)
      if (codeIdx >= 0 && !(sel?.goDone && /已复制/.test(sel.goText || ''))) add('L2', 'mail-copy', '验证码邮件 Enter 后未原位换「已复制」', JSON.stringify(sel))
      else pass('mail-copy', sel?.goText)
      await page.keyboard.press('Space')
      await settle(page, 380)
      s = await state(page)
      if (s.sheet?.state !== 'open' || !/在浏览器打开/.test(s.sheet.text)) add('L2', 'mail-preview', '邮件预览未打开或缺少「在浏览器打开」', JSON.stringify(s.sheet))
      else pass('mail-preview', 'ok')
      await shot(page, 'messages_preview')
      await page.keyboard.press('Escape')
      await settle(page, 300)
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    fx.mailNotices = []
    const win = await openNotif(browser, baseUrl, fx, { ui: { wechatAttention: false } })
    try {
      await clickTab(win.page, '微信|邮件')
      const s = await state(win.page)
      if (s.empty?.kind !== 'mail') add('L2', 'mail-empty', '邮件空状态缺失', JSON.stringify(s.empty))
      else pass('mail-empty', s.empty.text)
      await shot(win.page, 'messages_empty')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* ---------------- G 审查回归（review-notifications-gemini.md 阻断 1–4、建议 5–6） ---------------- */
  await runReviewRegressions(browser, baseUrl, fixtures, { add, pass, shot, collect })

  return {
    name: 'notifications',
    title: '通知页安静列表与预览',
    elapsedMs: Date.now() - t0,
    checked: checks.length + issues.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandled),
    data: { checks, shots }
  }
}

export default runProbeNotifications

/* ------------------------------------------------------------------ */
/* 审查回归                                                            */
/* ------------------------------------------------------------------ */

/** 焦点现在落在哪：list（本页列表容器）/ approval / body / other */
function readFocus(rootSel) {
  const el = document.activeElement
  if (!el || el === document.body) return { where: 'body' }
  const root = document.querySelector(rootSel)
  if (root && el.matches('[data-quiet-focus-root]') && root.contains(el)) return { where: 'list' }
  if (el.closest('.notif-approval')) return { where: 'approval', label: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 20) }
  return { where: 'other', tag: el.tagName.toLowerCase(), label: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 20) }
}

async function focusState(page) {
  return page.evaluate(readFocus, ROOT)
}

function selIndex(s) {
  return s.rows.findIndex((r) => r.selected)
}

async function tabLocator(page, text) {
  return page.locator(`${ROOT} [role="tab"]`, { hasText: text }).first()
}

/** 鼠标点行首（行首是透明点击层之上的非交互内容，点击落到 .quiet-row-hit） */
async function clickRowLead(page, kind) {
  const row = page.locator(`${ROOT} .quiet-row[data-notif-kind="${kind}"]`).first()
  const box = await row.boundingBox()
  if (!box) return false
  await page.mouse.click(box.x + 24, box.y + box.height / 2)
  return true
}

/** 点击不到（元素缺失 / 被移除）时返回 false，交给断言报告，不让整个探针崩溃 */
async function tryClick(locator) {
  try {
    await locator.first().click({ timeout: 3000 })
    return true
  } catch {
    return false
  }
}
async function runReviewRegressions(browser, baseUrl, fixtures, { add, pass, shot, collect }) {
  /* 阻断 1：关闭预览（收起钮 / 返回钮 / 侧板内复制后 Esc）后焦点回到列表，方向键与 Esc 仍可用 */
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures))
    const { page } = win
    try {
      await focusList(page)
      await page.keyboard.press('Space')
      await settle(page, 380)
      await tryClick(page.locator(`${ROOT} .quiet-pv-close`))
      await settle(page, 420)
      let f = await focusState(page)
      let s = await state(page)
      if (f.where !== 'list') add('L1', 'r1-close-focus', '点「收起预览」后焦点未回到列表', JSON.stringify(f))
      else {
        const before = selIndex(s)
        await page.keyboard.press('ArrowDown')
        await settle(page, 120)
        s = await state(page)
        if (selIndex(s) !== before + 1) add('L1', 'r1-close-nav', '收起预览后方向键失灵', `${before} → ${selIndex(s)}`)
        else pass('r1-close-focus', 'ok')
      }
      // 选中验证码行 → 开预览 → 点侧板内分格验证码复制 → Esc
      s = await state(page)
      const codeIdx = s.rows.findIndex((r) => r.kind === 'code')
      const cur = selIndex(s)
      for (let i = cur; i < codeIdx; i++) await page.keyboard.press('ArrowDown')
      for (let i = cur; i > codeIdx; i--) await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Space')
      await settle(page, 380)
      await tryClick(page.locator(`${ROOT} .quiet-pv .rb-code-slots`))
      await settle(page, 200)
      await page.keyboard.press('Escape')
      await settle(page, 420)
      f = await focusState(page)
      s = await state(page)
      const expanded = await page.evaluate(() => window.__TAURI_MOCK__?.getUiState?.().islandExpanded)
      if (s.sheet?.state === 'open') add('L1', 'r1-esc-close', '侧板内复制后 Esc 未关闭预览', JSON.stringify(s.sheet))
      else if (f.where !== 'list') add('L1', 'r1-esc-focus', '侧板内复制后 Esc 关预览，焦点未回到列表', JSON.stringify(f))
      else if (expanded === false) add('L1', 'r1-esc-collapse', 'Esc 关预览时收起了灵动岛', '')
      else {
        await page.keyboard.press('Escape')
        await settle(page, 300)
        const collapsed = await page.evaluate(() => window.__TAURI_MOCK__?.getUiState?.().islandExpanded)
        const stillHere = (await state(page)).present
        // 预览已关，再按 Esc 应交还给灵动岛（收起）；收起后通知页不再可见即算生效
        if (collapsed !== false && stillHere) add('L2', 'r1-esc-island', '关预览后再按 Esc 未交还灵动岛', '')
        else pass('r1-esc', 'ok')
      }
      // 智能体覆盖式预览「返回」
      await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'notifications' }))
      await settle(page, 300)
      await tryClick(await tabLocator(page, '智能体'))
      await settle(page, 320)
      await focusList(page)
      s = await state(page)
      const feedIdx = s.rows.findIndex((r) => r.kind === 'feed')
      for (let i = selIndex(s); i < feedIdx; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Space')
      await settle(page, 380)
      await tryClick(page.locator(`${ROOT} .quiet-pv-back`))
      await settle(page, 420)
      f = await focusState(page)
      if (f.where !== 'list') add('L1', 'r1-back-focus', '覆盖预览点「返回」后焦点未回到列表', JSON.stringify(f))
      else pass('r1-back-focus', 'ok')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* 阻断 2：页签上按方向键不劫持且 Enter/Space 正常切页；行内预览钮上按方向键把焦点交给列表；待答块内方向键不动列表 */
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures), { ui: { wechatAttention: true } })
    const { page } = win
    try {
      await tryClick(await tabLocator(page, '微信与邮件'))
      await settle(page, 320)
      const before = await state(page)
      const beforeSel = selIndex(before)
      await page.evaluate(() => {
        window.__notifTabArrowPrevented = 0
        window.__notifTabArrowSpy = (e) => {
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.defaultPrevented) window.__notifTabArrowPrevented += 1
        }
        window.addEventListener('keydown', window.__notifTabArrowSpy)
      })
      await page.keyboard.press('ArrowDown')
      await settle(page, 120)
      const afterArrow = await state(page)
      const f = await focusState(page)
      const focusOnTab = await page.evaluate(() => document.activeElement?.getAttribute('role') === 'tab')
      const prevented = await page.evaluate(() => {
        window.removeEventListener('keydown', window.__notifTabArrowSpy)
        return window.__notifTabArrowPrevented
      })
      // Enter 触发「系统通知」页签切页（不误激活列表行），Space 触发「微信与邮件」页签切回（不误开预览）
      await (await tabLocator(page, '系统通知')).focus()
      await page.keyboard.press('Enter')
      await settle(page, 260)
      const afterEnter = await state(page)
      await (await tabLocator(page, '微信与邮件')).focus()
      await page.keyboard.press('Space')
      await settle(page, 260)
      const afterSpace = await state(page)
      if (selIndex(afterArrow) !== beforeSel || prevented > 0 || !focusOnTab || f.where === 'list') {
        add('L1', 'r2-tab-arrow', '页签上按方向键被列表导航拦截或强行移入列表', JSON.stringify({ sel: [beforeSel, selIndex(afterArrow)], prevented, focusOnTab, f }))
      } else if (afterEnter.activeTab.indexOf('系统通知') !== 0 || afterEnter.rows.some((r) => r.goDone)) {
        add('L1', 'r2-tab-enter', '页签上按 Enter 未正常切页或误激活了列表行', JSON.stringify({ tab: afterEnter.activeTab, goDone: afterEnter.rows.some((r) => r.goDone) }))
      } else if (afterSpace.activeTab.indexOf('微信与邮件') !== 0 || afterSpace.sheet?.state === 'open') {
        add('L1', 'r2-tab-space', '页签上按 Space 未正常切页或误开了预览', JSON.stringify({ tab: afterSpace.activeTab, sheet: afterSpace.sheet }))
      } else {
        pass('r2-tab', 'ok')
      }
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures))
    const { page } = win
    try {
      await focusList(page)
      await page.keyboard.press('Space')
      await settle(page, 380)
      await page.keyboard.press('ArrowDown')
      await settle(page, 200)
      let s = await state(page)
      const id1 = s.rows[1]?.deleteId
      await page.keyboard.press('Enter')
      await settle(page, 300)
      s = await state(page)
      const pvId = await page.evaluate((root) => document.querySelector(`${root} section.quiet-pv`)?.getAttribute('data-preview-id'), ROOT)
      if (selIndex(s) !== 1 || !s.rows[1].goDone) add('L1', 'r2-eye-enter', '预览钮上方向键后 Enter 未激活新选中行', JSON.stringify({ sel: selIndex(s), row: s.rows[1] }))
      else if (pvId !== id1) add('L1', 'r2-eye-preview', 'Enter 误触前一行预览钮，侧板切回旧行', `${pvId} != ${id1}`)
      else pass('r2-eye', 'ok')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
  {
    const fx = cloneFx(fixtures)
    const items = makeApprovalItems()
    fx.approvalSnapshot = { revision: 2, count: items.length, current: items[0], items }
    const win = await openNotif(browser, baseUrl, fx)
    const { page } = win
    try {
      await tryClick(await tabLocator(page, '智能体'))
      await settle(page, 400)
      const before = await state(page)
      await page.locator(`${ROOT} .notif-approval .rb-agent-gate-actions .allow`).first().focus()
      await settle(page, 120)
      // 记录方向键是否被列表导航 preventDefault（浏览器原生的容器滚动不算拦截）
      await page.evaluate(() => {
        window.__notifArrowPrevented = 0
        window.__notifArrowSpy = (e) => {
          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && e.defaultPrevented) window.__notifArrowPrevented += 1
        }
        window.addEventListener('keydown', window.__notifArrowSpy)
      })
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('ArrowDown')
      await settle(page, 200)
      const after = await state(page)
      const f = await focusState(page)
      const prevented = await page.evaluate(() => {
        window.removeEventListener('keydown', window.__notifArrowSpy)
        return window.__notifArrowPrevented
      })
      if (selIndex(after) !== selIndex(before) || prevented > 0) add('L1', 'r2-approval', '待答块内按方向键被列表导航拦截', JSON.stringify({ sel: [selIndex(before), selIndex(after)], prevented }))
      else if (f.where !== 'approval') add('L2', 'r2-approval-focus', '待答块内按方向键后焦点被移走', JSON.stringify(f))
      else pass('r2-approval', 'ok')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* 阻断 3：鼠标直点未选中的验证码行 → 该行选中且行尾「已复制」可见 */
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures), { ui: { wechatAttention: true } })
    const { page } = win
    try {
      let s = await state(page)
      const codeRow = s.rows.find((r) => r.kind === 'code')
      if (codeRow?.selected) add('L3', 'r3-precondition', '默认选中行就是验证码行，测不到直点未选中行', '')
      await clickRowLead(page, 'code')
      await settle(page, 320)
      s = await state(page)
      let sel = s.rows.find((r) => r.kind === 'code')
      if (!(sel?.selected && sel.goDone && sel.goVisible && /已复制/.test(sel.goText || ''))) add('L1', 'r3-sys', '鼠标直点未选中验证码通知后「已复制」不可见', JSON.stringify(sel))
      else pass('r3-sys', sel.goText)
      await shot(page, 'review_click_copy_system')
      await tryClick(await tabLocator(page, '微信与邮件'))
      await settle(page, 320)
      await clickRowLead(page, 'mail-code')
      await settle(page, 320)
      s = await state(page)
      sel = s.rows.find((r) => r.kind === 'mail-code')
      if (!(sel?.selected && sel.goDone && sel.goVisible && /已复制/.test(sel.goText || ''))) add('L1', 'r3-mail', '鼠标直点未选中验证码邮件后「已复制」不可见', JSON.stringify(sel))
      else pass('r3-mail', sel.goText)
      await shot(page, 'review_click_copy_mail')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* 阻断 4：微信提醒「清除」仍可从行内或本页「···」到达；分栏预览打开后本页菜单仍可清除 */
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures), { ui: { wechatAttention: true } })
    const { page } = win
    try {
      await tryClick(await tabLocator(page, '微信与邮件'))
      await settle(page, 320)
      await focusList(page)
      let reached = false
      for (let i = 0; i < 8 && !reached; i++) {
        await page.keyboard.press('Tab')
        reached = await page.evaluate(() => {
          const label = document.activeElement?.getAttribute('aria-label') || ''
          return label === '微信提醒更多操作' || label === '微信与邮件更多操作'
        })
      }
      if (!reached) add('L1', 'r4-tab', '微信提醒「清除」用 Tab 无法到达', '')
      else pass('r4-tab', 'ok')
      await focusList(page)
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Space')
      await settle(page, 400)
      const s = await state(page)
      if (s.layoutOpen !== 'true') add('L2', 'r4-split-open', '邮件分栏预览未打开，无法验证清除入口', '')
      else {
        await shot(page, 'review_wechat_split')
        await tryClick(page.locator(`${ROOT} .calm-head .clip-more-trigger`))
        await settle(page, 160)
        const menuHasClear = await page.evaluate(() => Boolean(document.querySelector('[data-menu-id="clear-wechat"]')))
        if (!menuHasClear) add('L1', 'r4-split', '分栏预览打开后本页「···」里找不到「清除微信提醒」', '')
        else {
          await tryClick(page.locator('[data-menu-id="clear-wechat"]'))
          await settle(page, 400)
          const gone = !(await state(page)).rows.some((r) => r.kind === 'wechat')
          if (!gone) add('L1', 'r4-clear', '点击「清除」后微信提醒行仍在', '')
          else pass('r4-split', 'ok')
        }
      }
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* 建议 5：选中移到不可预览行后预览请求复位；切页签不闪现侧板 */
  {
    const win = await openNotif(browser, baseUrl, cloneFx(fixtures))
    const { page } = win
    try {
      await tryClick(await tabLocator(page, '智能体'))
      await settle(page, 320)
      await focusList(page)
      let s = await state(page)
      const feedIdx = s.rows.findIndex((r) => r.kind === 'feed')
      for (let i = selIndex(s); i < feedIdx; i++) await page.keyboard.press('ArrowDown')
      await page.keyboard.press('Space')
      await settle(page, 380)
      await page.keyboard.press('ArrowUp')
      await settle(page, 300)
      await page.keyboard.press('ArrowDown')
      await settle(page, 380)
      s = await state(page)
      if (s.sheet?.state === 'open') add('L2', 'r5-ghost', '移到 Orca 行再回来，预览自己重新弹出', JSON.stringify(s.sheet))
      else pass('r5-ghost', 'ok')

      await tryClick(await tabLocator(page, '系统通知'))
      await settle(page, 320)
      await focusList(page)
      await page.keyboard.press('Space')
      await settle(page, 380)
      await page.evaluate((root) => {
        window.__notifPvFlash = 0
        const mark = () => {
          const lay = document.querySelector(`${root} .quiet-pv-layout`)
          if (lay && lay.getAttribute('data-notif-tab') === 'messages' && (lay.getAttribute('data-open') === 'true' || lay.querySelector('.quiet-pv-pane'))) window.__notifPvFlash += 1
        }
        const mo = new MutationObserver(mark)
        mo.observe(document.querySelector(root), { subtree: true, childList: true, attributes: true, attributeFilter: ['data-open', 'data-notif-tab'] })
        window.__notifPvMo = mo
      }, ROOT)
      await tryClick(await tabLocator(page, '微信与邮件'))
      await settle(page, 400)
      const flashes = await page.evaluate(() => {
        window.__notifPvMo?.disconnect()
        return window.__notifPvFlash
      })
      if (flashes > 0) add('L3', 'r5-flash', '切页签时新页签侧板闪现', `${flashes} 次`)
      else pass('r5-flash', 'ok')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }

  /* 建议 6：未授权且暂无通知 → 授权行 + 「没有新通知」同屏 */
  {
    const fx = cloneFx(fixtures)
    fx.notifications = { ...fx.notifications, access: 'unspecified', source: 'wpndb', items: [] }
    const win = await openNotif(browser, baseUrl, fx)
    try {
      const s = await state(win.page)
      const auth = s.rows.some((r) => r.kind === 'auth')
      if (!auth || s.empty?.kind !== 'system') add('L2', 'r6-auth-empty', '未授权且无通知时缺少授权行或空状态', JSON.stringify({ auth, empty: s.empty }))
      else pass('r6-auth-empty', 'ok')
      await shot(win.page, 'review_auth_empty')
    } finally {
      await collect(win)
      await win.context.close()
    }
  }
}
