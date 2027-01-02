/**
 * 探针 translation：翻译页改版（安静列表历史 + 预览侧板 + 面板内复制反馈）。
 *
 * 断言：
 * - 历史行 .history-list .quiet-row[data-quiet-row]：行高 44–58px（quiet-calm 两行实测约 47–54px）且各行一致、不横向越出列表；
 * - 历史为滚动列表（与剪贴板一致）：无页码条、条目多于一屏时可滚动、首屏完整可见行数不少于改版前分页每页行数（主岛 4、独立窗 6）；
 *   ↓ 到底时选中行滚进可见区，PageDown 按一屏移动选中；
 * - 焦点：收起预览 / 删除 / 退出历史后焦点不掉到 body（探针不手动重聚焦）；顶栏按钮、预览内控件与正文上的方向键 / PageDown / 空格不被列表劫持；
 * - Esc：语种下拉打开时只收下拉（主岛与独立窗都不关面板 / 关窗）；
 * - 快问历史预览里的 Markdown 链接走 open_external_url、页面不导航；切换筛选 / 搜索后旧预览收起；
 * - PopWindow（不定高宿主）里历史列表不塌；复制写入（mock getCopiedTexts）与保存历史（mock db.translationHistory）落地；
 * - 点翻译行打开预览 section.quiet-pv[data-state="open"]：主岛 split、独立窗最小宽 overlay，侧板不越出面板；
 * - 键盘：↓ 移动选中、空格开合预览、Esc 逐级（先收预览，再退出历史）；
 * - 复制：侧板内复制钮原位换对勾（data-done="true"）；
 * - 顶栏控件同高 28px、面板无横向溢出；加载 / 错误 / 完成 / 快问对话 / 空态各状态截图。
 *
 * 注册：在 uiProbes.mjs 顶部 import { runProbeTranslation } from './uiProbeTranslation.mjs'，
 *   ALL_PROBES 追加 { key: 'translation', title: '翻译页改版', run: runProbeTranslation }
 */
import { openMockWindow, waitIslandWidthStable, waitRafs, makeIssue, saveShot, getIslandClip, clickIslandNav } from './uiProbes.mjs'

const PANEL = '.translation-panel'
const ROW = '.history-list .quiet-row[data-quiet-row]'
const SHEET = 'section.quiet-pv'
const SCALES = [75, 100, 125]

/** 在页面内接管 translate_text：ok 返回固定译文 / error 抛错 / hang 永不返回（加载态） */
function installTranslateStub() {
  const internals = window.__TAURI_INTERNALS__
  if (!internals || internals.__trStub) return
  const raw = internals.invoke.bind(internals)
  window.__TR_STUB__ = { mode: 'ok' }
  internals.invoke = async (cmd, args = {}) => {
    if (cmd === 'translate_text') {
      const mode = window.__TR_STUB__.mode
      if (mode === 'hang') return new Promise(() => {})
      if (mode === 'error') throw new Error('模型服务暂不可用（HTTP 503），请稍后重试')
      const ask = args.mode === 'ask'
      return {
        text: ask
          ? '可以。先按 **从底到顶** 的顺序做 Alpha 合成，再对渐变取最差色标：\n\n- 背景层逐层合成\n- 取最暗 / 最亮两端分别计算\n- 低于 4.5:1 时加深文字色'
          : '在动画帧内读取布局属性会触发强制同步回流，应先批量读取再统一写入。',
        provider: 'openai-compat',
        model: 'gpt-4o-mini',
        elapsedMs: 1260,
        direction: ask ? 'auto' : 'en-zh'
      }
    }
    return raw(cmd, args)
  }
  internals.__trStub = true
}

const activeInfo = (page) =>
  page.evaluate(() => {
    const ae = document.activeElement
    if (!ae || ae === document.body || ae === document.documentElement) return 'body'
    if (ae.closest('.history-list')) return 'list'
    if (ae.matches('input[aria-label="搜索历史"]')) return 'search'
    if (ae.closest('.translation-panel')) return `panel:${ae.tagName.toLowerCase()}${ae.getAttribute('aria-label') ? '[' + ae.getAttribute('aria-label') + ']' : ''}`
    return `outside:${ae.tagName.toLowerCase()}`
  })

const previewState = (page) =>
  page.evaluate(() => {
    const s = document.querySelector('section.quiet-pv')
    return {
      state: s?.getAttribute('data-state') ?? 'none',
      text: s?.querySelector('.tr-pv-text')?.textContent ?? '',
      selected: document.querySelector('.history-list .quiet-row[data-selected="true"]')?.getAttribute('data-index') ?? null
    }
  })

async function checkLangEsc(page, tag, issues) {
  await page.click('button[aria-label="选择目标语言"]')
  await settle(page, 200)
  const opened = await page.evaluate(() => document.querySelector('button[aria-label="选择目标语言"]')?.getAttribute('aria-expanded'))
  await page.keyboard.press('Escape')
  await settle(page, 260)
  const after = await page.evaluate(() => ({
    panel: Boolean(document.querySelector('.translation-panel')),
    expanded: document.querySelector('button[aria-label="选择目标语言"]')?.getAttribute('aria-expanded') ?? null,
    focusOnTrigger: document.activeElement?.getAttribute('aria-label') === '选择目标语言',
    closeCalls: window.__TAURI_MOCK__?.getInvokeCount('close_translation_window') ?? 0
  }))
  if (opened !== 'true' || !after.panel || after.expanded !== 'false' || !after.focusOnTrigger || after.closeCalls > 0) {
    issues.push(makeIssue('translation', 'L1', `tr-lang-esc-${tag}`, `[${tag}] 语种下拉打开时 Esc 未只收起下拉`, JSON.stringify({ opened, ...after })))
  }
}

async function settle(page, ms = 260) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 3)
}

async function openHistory(page) {
  const pressed = await page.evaluate(() => document.querySelector('button[aria-label="翻译与快问历史记录"]')?.getAttribute('aria-pressed'))
  if (pressed !== 'true') await page.click('button[aria-label="翻译与快问历史记录"]')
  try {
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length > 0, ROW, { timeout: 4000 })
  } catch {
    /* 由断言报告 */
  }
  await settle(page, 320)
}

async function measureHistory(page) {
  return page.evaluate(({ rowSel, sheetSel, panelSel }) => {
    const panel = document.querySelector(panelSel)
    const list = document.querySelector('.history-list')
    const rows = Array.from(document.querySelectorAll(rowSel))
    const lr = list?.getBoundingClientRect()
    const pr = panel?.getBoundingClientRect()
    const sheet = document.querySelector(sheetSel)
    const sr = sheet?.getBoundingClientRect()
    return {
      panelW: pr?.width ?? 0,
      panelScrollW: panel?.scrollWidth ?? 0,
      panelClientW: panel?.clientWidth ?? 0,
      listW: lr?.width ?? 0,
      listScrollH: list?.scrollHeight ?? 0,
      listClientH: list?.clientHeight ?? 0,
      listScrollTop: list?.scrollTop ?? 0,
      hasPager: Boolean(document.querySelector(`${panelSel} [aria-label="历史记录分页导航"]`)),
      rows: rows.map((r) => {
        const b = r.getBoundingClientRect()
        return {
          h: b.height,
          top: b.top,
          bottom: b.bottom,
          left: b.left,
          right: b.right,
          selected: r.getAttribute('data-selected') === 'true',
          index: Number(r.getAttribute('data-index'))
        }
      }),
      listTop: lr?.top ?? 0,
      listBottom: lr?.bottom ?? 0,
      listLeft: lr?.left ?? 0,
      listRight: lr?.right ?? 0,
      sheet: sheet
        ? {
            state: sheet.getAttribute('data-state'),
            mode: sheet.getAttribute('data-preview-mode'),
            left: sr.left,
            right: sr.right,
            top: sr.top,
            bottom: sr.bottom
          }
        : null,
      panelLeft: pr?.left ?? 0,
      panelRight: pr?.right ?? 0,
      panelBottom: pr?.bottom ?? 0
    }
  }, { rowSel: ROW, sheetSel: SHEET, panelSel: PANEL })
}

function visibleRows(m) {
  return m.rows.filter((r) => r.top >= m.listTop - 0.5 && r.bottom <= m.listBottom + 0.5)
}

function checkRows(m, tag, minRows, issues, { expectScroll = true } = {}) {
  const problems = []
  const vis = visibleRows(m)
  if (vis.length < minRows) problems.push(`首屏完整可见行数 ${vis.length} < 改版前每页 ${minRows} 行`)
  if (m.hasPager) problems.push('仍有页码条')
  if (expectScroll && m.rows.length > vis.length && m.listScrollH <= m.listClientH + 1) {
    problems.push(`共 ${m.rows.length} 行超出一屏却不可滚动（scrollHeight=${m.listScrollH} clientHeight=${m.listClientH}）`)
  }
  for (const r of m.rows) {
    if (r.h < 43.5 || r.h > 58) problems.push(`行 ${r.index} 高 ${r.h.toFixed(1)}px 不在 44–58px`)
    if (Math.abs(r.h - m.rows[0].h) > 1) problems.push(`行 ${r.index} 高 ${r.h.toFixed(1)}px 与首行不一致`)
    if (r.left < m.listLeft - 0.5 || r.right > m.listRight + 0.5) problems.push(`行 ${r.index} 横向越出列表`)
  }
  if (m.panelScrollW > m.panelClientW + 1) problems.push(`面板横向溢出 scrollWidth=${m.panelScrollW} > ${m.panelClientW}`)
  if (problems.length) issues.push(makeIssue('translation', 'L2', `tr-rows-${tag}`, `[${tag}] 历史行量尺不通过`, problems.slice(0, 6).join('；')))
}

/** 历史条目扩到 14 条（原 6 条 × 复制），保证主岛与独立窗都超出一屏 */
function withLongHistory(fixtures) {
  const base = fixtures.translationHistory || []
  const extra = []
  for (let k = 1; k <= 2 && base.length; k += 1) {
    for (const item of base) {
      const offset = k * 3 * 24 * 3600 * 1000
      extra.push({ ...item, id: `${item.id}-x${k}`, createdAt: item.createdAt - offset, updatedAt: item.updatedAt - offset })
    }
  }
  const LINK_ANSWER = '详见 [WCAG 对比度说明](https://example.com/wcag)，按 Alpha 合成后再计算。'
  const withLink = base.map((item) =>
    item.mode === 'ask'
      ? {
          ...item,
          resultText: LINK_ANSWER,
          messages: item.messages.map((msg) => (msg.role === 'assistant' ? { ...msg, content: LINK_ANSWER } : msg))
        }
      : item
  )
  return { ...fixtures, translationHistory: [...withLink, ...extra].slice(0, 14) }
}

export async function runProbeTranslation(browser, baseUrl, rawFixtures, ctx) {
  const t0 = Date.now()
  const fixtures = withLongHistory(rawFixtures)
  const issues = []
  const records = []
  const shots = []
  const errorsAll = []
  let unhandled = []

  const shot = async (page, name, clip) => {
    const p = await saveShot(page, ctx, `TR_${name}`, clip ?? (await getIslandClip(page)))
    if (p) shots.push(p)
    return p
  }

  /* ---------------- 主岛 ---------------- */
  const island = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    uiOverrides: { islandExpanded: true, islandPage: 'translation', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
  })
  try {
    const { page } = island
    page.setDefaultTimeout(8000)
    if (!(await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL))) {
      await clickIslandNav(page, 'translation')
    }
    await page.waitForSelector(PANEL, { timeout: 6000 })
    await page.evaluate(installTranslateStub)
    await settle(page, 400)
    await shot(page, '01_translate_empty')

    // 顶栏同高：页签与其它页共用 32px 点击高度，其余控件 28px，全部同一中线
    const head = await page.evaluate((panelSel) => {
      const header = document.querySelector(`${panelSel} > header`)
      if (!header) return null
      const els = Array.from(header.querySelectorAll('button')).filter((b) => b.getBoundingClientRect().width > 0)
      return els.map((b) => {
        const r = b.getBoundingClientRect()
        return { label: b.getAttribute('aria-label') || b.textContent?.trim() || '', tab: b.getAttribute('role') === 'tab', h: r.height, cy: r.top + r.height / 2 }
      })
    }, PANEL)
    if (!head || head.length === 0) {
      issues.push(makeIssue('translation', 'L1', 'tr-head-missing', '翻译顶栏未渲染', '未找到 header 按钮'))
    } else {
      const bad = head.filter((b) => Math.abs(b.h - (b.tab ? 32 : 28)) > 0.5)
      const cy0 = head[0].cy
      const off = head.filter((b) => Math.abs(b.cy - cy0) > 1)
      if (bad.length || off.length) {
        issues.push(makeIssue('translation', 'L3', 'tr-head-align', '顶栏控件不同高或不同中线', [...bad.map((b) => `${b.label} 高 ${b.h}px`), ...off.map((b) => `${b.label} 中线偏 ${(b.cy - cy0).toFixed(1)}px`)].join('；')))
      }
      records.push({ check: 'head', head })
    }

    // 翻译：错误 → 重试完成 → 复制 → 加载
    await page.fill(`${PANEL} textarea[aria-label="要翻译的原文"]`, 'Avoid forced synchronous layout inside animation frames.')
    await page.evaluate(() => { window.__TR_STUB__.mode = 'error' })
    await page.keyboard.press('Control+Enter')
    await settle(page, 400)
    await shot(page, '03_translate_error')
    const errVisible = await page.evaluate((s) => Boolean(document.querySelector(`${s} .error-text`)?.textContent), PANEL)
    if (!errVisible) issues.push(makeIssue('translation', 'L2', 'tr-error-missing', '翻译失败时未在面板内显示错误', '.error-text 为空'))
    await page.evaluate(() => { window.__TR_STUB__.mode = 'ok' })
    await page.click(`${PANEL} .error button`)
    await settle(page, 500)
    await shot(page, '04_translate_done')
    // 复制译文：按钮原位换对勾
    await page.click(`${PANEL} .result-foot button.copy`)
    await settle(page, 120)
    const copyDone = await page.evaluate((s) => document.querySelector(`${s} .result-foot button.copy`)?.getAttribute('data-done'), PANEL)
    if (copyDone !== 'true') issues.push(makeIssue('translation', 'L2', 'tr-copy-inline', '复制译文后按钮未原位显示已复制', `data-done=${copyDone}`))
    {
      const written = await page.evaluate(() => {
        const texts = window.__TAURI_MOCK__.getCopiedTexts()
        return { last: texts[texts.length - 1] ?? null, result: document.querySelector('.translation-panel .result-text')?.textContent ?? '' }
      })
      if (!written.last || written.last !== written.result) issues.push(makeIssue('translation', 'L2', 'tr-copy-write', '复制译文未把译文写入剪贴板', JSON.stringify(written)))
      const saved = await page.evaluate(() =>
        window.__TAURI_MOCK__.getDb().translationHistory.some(
          (e) => e.mode === 'translate' && e.sourceText === 'Avoid forced synchronous layout inside animation frames.' && e.resultText.includes('强制同步回流')
        )
      )
      if (!saved) issues.push(makeIssue('translation', 'L2', 'tr-save-translate', '翻译完成后未保存历史记录', 'db.translationHistory 无本次翻译'))
    }
    await shot(page, '05_translate_copied')
    await checkLangEsc(page, 'island', issues)
    await page.click(`${PANEL} .source-collapsed-bar`)
    await settle(page, 200)
    await page.evaluate(() => { window.__TR_STUB__.mode = 'hang' })
    await page.keyboard.press('Control+Enter')
    await settle(page, 700)
    await shot(page, '02_translate_loading')
    await page.evaluate(() => { window.__TR_STUB__.mode = 'ok' })

    // 快问：空态 → 对话 → 错误
    await page.click(`${PANEL} [aria-label="翻译与快问模式切换"] [role="tab"]:nth-child(2)`)
    await settle(page, 300)
    await shot(page, '06_ask_empty')
    await page.fill(`${PANEL} textarea[aria-label="输入快问问题"]`, '半透明背景叠加渐变色标时如何算对比度？')
    await page.keyboard.press('Control+Enter')
    await settle(page, 800)
    await page.fill(`${PANEL} textarea[aria-label="输入快问问题"]`, '那暗色主题呢？')
    await page.keyboard.press('Control+Enter')
    await settle(page, 800)
    await shot(page, '07_ask_thread')
    {
      const saved = await page.evaluate(() =>
        window.__TAURI_MOCK__.getDb().translationHistory.some(
          (e) => e.mode === 'ask' && e.messages.length === 4 && e.messages[0].content === '半透明背景叠加渐变色标时如何算对比度？'
        )
      )
      if (!saved) issues.push(makeIssue('translation', 'L2', 'tr-save-ask', '快问两轮后未保存（或未原地更新）同一条历史', 'db.translationHistory 无 4 条消息的快问记录'))
      await page.click(`${PANEL} .tr-turn-foot button[aria-label="复制回答"]`)
      await settle(page, 120)
      const last = await page.evaluate(() => window.__TAURI_MOCK__.getCopiedTexts().slice(-1)[0] ?? '')
      if (!last.includes('Alpha 合成')) issues.push(makeIssue('translation', 'L2', 'tr-copy-ask-write', '复制回答未写入剪贴板', last))
    }
    await page.evaluate(() => { window.__TR_STUB__.mode = 'error' })
    await page.fill(`${PANEL} textarea[aria-label="输入快问问题"]`, '再追问一次')
    await page.keyboard.press('Control+Enter')
    await settle(page, 500)
    await shot(page, '08_ask_error')
    await page.evaluate(() => { window.__TR_STUB__.mode = 'ok' })

    // 历史：列表 / 预览 / 键盘 / 复制 / 空态
    await openHistory(page)
    let m = await measureHistory(page)
    checkRows(m, 'island-100', 4, issues)
    records.push({ check: 'history-100', rows: m.rows.length, listW: m.listW })
    await shot(page, '09_history_list')

    await page.locator(`${ROW}[data-tr-mode="translate"]`).first().click({ position: { x: 64, y: 14 } })
    await settle(page, 360)
    m = await measureHistory(page)
    if (!m.sheet || m.sheet.state !== 'open') {
      issues.push(makeIssue('translation', 'L1', 'tr-preview-open', '点击翻译行未打开预览侧板', JSON.stringify(m.sheet)))
    } else {
      if (m.sheet.mode !== 'overlay') issues.push(makeIssue('translation', 'L3', 'tr-preview-mode', '主岛预览应统一为全覆盖详情页', `mode=${m.sheet.mode}`))
      if (m.sheet.right > m.panelRight + 0.5 || m.sheet.bottom > m.panelBottom + 0.5) {
        issues.push(makeIssue('translation', 'L2', 'tr-preview-bounds', '预览侧板越出面板', JSON.stringify(m.sheet)))
      }
    }
    checkRows(m, 'island-preview', 4, issues)
    await shot(page, '10_history_preview')
    await page.click(`${SHEET} button[aria-label="复制译文"]`)
    await settle(page, 120)
    const pvDone = await page.evaluate((s) => document.querySelector(`${s} button[aria-label="复制译文"]`)?.getAttribute('data-done'), SHEET)
    if (pvDone !== 'true') issues.push(makeIssue('translation', 'L2', 'tr-pv-copy', '侧板复制钮未原位换对勾', `data-done=${pvDone}`))
    {
      const w = await page.evaluate(() => ({
        last: window.__TAURI_MOCK__.getCopiedTexts().slice(-1)[0] ?? null,
        shown: document.querySelectorAll('section.quiet-pv .tr-pv-text')[1]?.textContent ?? ''
      }))
      if (!w.last || w.last !== w.shown) issues.push(makeIssue('translation', 'L2', 'tr-pv-copy-write', '侧板复制译文未写入剪贴板', JSON.stringify(w)))
    }
    await shot(page, '11_history_preview_copied')

    // 键盘作用域：焦点在预览内按钮 / 预览正文 / 顶栏按钮时，方向键、PageDown、空格不移动列表选中、不切换或关闭预览
    {
      const p0 = await previewState(page)
      for (const key of ['ArrowDown', 'PageDown', 'ArrowUp']) await page.keyboard.press(key)
      await settle(page, 200)
      const p1 = await previewState(page)
      if (p1.state !== 'open' || p1.text !== p0.text || p1.selected !== p0.selected) {
        issues.push(makeIssue('translation', 'L1', 'tr-scope-pv-btn', '预览内按钮上的方向键 / PageDown 被列表导航劫持', JSON.stringify({ p0, p1 })))
      }
      await page.click('section.quiet-pv .tr-pv-text')
      await settle(page, 120)
      for (const key of [' ', 'ArrowDown', 'PageDown']) await page.keyboard.press(key)
      await settle(page, 260)
      const p2 = await previewState(page)
      if (p2.state !== 'open' || p2.text !== p0.text || p2.selected !== p0.selected) {
        issues.push(makeIssue('translation', 'L1', 'tr-scope-pv-text', '预览正文上的空格 / 方向键关闭或切换了预览', JSON.stringify({ p0, p2 })))
      }
      await page.focus('button[aria-label="翻译与快问历史记录"]')
      for (const key of ['ArrowDown', 'PageDown']) await page.keyboard.press(key)
      await settle(page, 200)
      const p3 = await previewState(page)
      if (p3.state !== 'open' || p3.text !== p0.text || p3.selected !== p0.selected) {
        issues.push(makeIssue('translation', 'L1', 'tr-scope-head', '顶栏按钮上的方向键 / PageDown 被列表导航劫持', JSON.stringify({ p0, p3 })))
      }
      // 收起钮：点完焦点回列表，不掉 body
      const reopen = async () => {
        if ((await previewState(page)).state === 'open') return
        await page.locator(`${ROW}[data-tr-mode="translate"]`).first().click({ position: { x: 64, y: 14 } })
        await settle(page, 360)
      }
      await reopen()
      await page.locator('section.quiet-pv .quiet-pv-back, section.quiet-pv button[aria-label="收起预览"]').first().click()
      await settle(page, 420)
      const f1 = await activeInfo(page)
      if (f1 !== 'list') issues.push(makeIssue('translation', 'L1', 'tr-focus-close-btn', '点收起预览后焦点未回到列表', `activeElement=${f1}`))
      await page.keyboard.press(' ')
      await settle(page, 300)
      // 预览内按钮聚焦时 Esc：收预览且焦点回列表
      await reopen()
      await page.focus('section.quiet-pv button[aria-label="复制原文"]')
      await page.keyboard.press('Escape')
      await settle(page, 420)
      const f2 = await activeInfo(page)
      const s2 = (await previewState(page)).state
      if (s2 === 'open' || f2 !== 'list') issues.push(makeIssue('translation', 'L1', 'tr-focus-esc', '预览内 Esc 后预览未收或焦点掉出列表', `state=${s2} activeElement=${f2}`))
    }

    // 键盘：焦点在列表 → ↓ 选中下移 → ↓ 到底 → PageDown / PageUp → 空格开 / Esc 收 → Esc 退出历史（全程不手动重聚焦）
    const before = (await measureHistory(page)).rows.find((r) => r.selected)?.index ?? -1
    await page.keyboard.press('ArrowDown')
    await settle(page, 200)
    const after = (await measureHistory(page)).rows.find((r) => r.selected)?.index ?? -1
    if (after !== before + 1) issues.push(makeIssue('translation', 'L2', 'tr-kbd-down', '↓ 未移动历史选中', `before=${before} after=${after}`))
    // ↓ 一路到底：选中行始终完整落在列表可见区（让开底部渐隐 16px）
    for (let i = 0; i < 20; i += 1) await page.keyboard.press('ArrowDown')
    await settle(page, 300)
    {
      const mm = await measureHistory(page)
      const sel = mm.rows.find((r) => r.selected)
      if (!sel || sel.index !== mm.rows.length - 1) issues.push(makeIssue('translation', 'L2', 'tr-kbd-end', '↓ 到底未选中最后一行', `selected=${sel?.index}`))
      else if (sel.top < mm.listTop - 0.5 || sel.bottom > mm.listBottom + 0.5) {
        issues.push(makeIssue('translation', 'L2', 'tr-kbd-scroll', '↓ 移动后选中行未滚进可见区', `row ${sel.top.toFixed(1)}–${sel.bottom.toFixed(1)} list ${mm.listTop.toFixed(1)}–${mm.listBottom.toFixed(1)}`))
      }
      if (mm.listScrollTop <= 0) issues.push(makeIssue('translation', 'L2', 'tr-scroll-follow', '选中到底后列表未滚动', `scrollTop=${mm.listScrollTop}`))
      await shot(page, '09b_history_scrolled_end')
    }
    await page.keyboard.press('Home')
    for (let i = 0; i < 20; i += 1) await page.keyboard.press('ArrowUp')
    await settle(page, 200)
    {
      const m0 = await measureHistory(page)
      const pitch = (m0.rows[0]?.h ?? 54) + 2
      const vis = Math.floor((m0.listClientH - 18) / pitch)
      await page.keyboard.press('PageDown')
      await settle(page, 300)
      const mm = await measureHistory(page)
      const sel = mm.rows.find((r) => r.selected)
      const want = Math.max(1, vis - 1)
      if (!sel || sel.index !== want) issues.push(makeIssue('translation', 'L2', 'tr-kbd-pagedown', 'PageDown 未按一屏移动选中', `visible=${vis} selected=${sel?.index} want=${want}`))
      else if (sel.bottom > mm.listBottom + 0.5) issues.push(makeIssue('translation', 'L2', 'tr-kbd-pagedown-scroll', 'PageDown 后选中行不在可见区', ''))
      await page.keyboard.press('PageUp')
      await settle(page, 300)
      const back = (await measureHistory(page)).rows.find((r) => r.selected)?.index
      if (back !== 0) issues.push(makeIssue('translation', 'L2', 'tr-kbd-pageup', 'PageUp 未回到首行', `selected=${back}`))
    }
    await page.keyboard.press(' ')
    await settle(page, 300)
    await page.keyboard.press('Escape')
    await settle(page, 300)
    const sheetAfterEsc = await page.evaluate((s) => document.querySelector(s)?.getAttribute('data-state') ?? 'none', SHEET)
    if (sheetAfterEsc === 'open') issues.push(makeIssue('translation', 'L2', 'tr-kbd-esc1', 'Esc 未先收起预览', sheetAfterEsc))
    await page.keyboard.press(' ')
    await settle(page, 300)
    const sheetAfterSpace = await page.evaluate((s) => document.querySelector(s)?.getAttribute('data-state') ?? 'none', SHEET)
    if (sheetAfterSpace !== 'open') issues.push(makeIssue('translation', 'L2', 'tr-kbd-space', '空格未打开预览', sheetAfterSpace))
    await page.keyboard.press('Escape')
    await settle(page, 200)
    await page.keyboard.press('Escape')
    await settle(page, 300)
    const pressed = await page.evaluate(() => document.querySelector('button[aria-label="翻译与快问历史记录"]')?.getAttribute('aria-pressed'))
    if (pressed !== 'false') issues.push(makeIssue('translation', 'L2', 'tr-kbd-esc2', '第二次 Esc 未退出历史', `aria-pressed=${pressed}`))
    {
      const f3 = await activeInfo(page)
      const alive = await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL)
      if (!alive || f3 === 'body') issues.push(makeIssue('translation', 'L1', 'tr-focus-exit-history', '退出历史后焦点掉到 body 或面板被关', `panel=${alive} activeElement=${f3}`))
    }

    // 快问行预览
    await openHistory(page)
    const askRow = page.locator(`${ROW}[data-tr-mode="ask"]`).filter({ hasText: '对比度为什么会误判' }).first()
    if (await askRow.count()) {
      await askRow.hover()
      await askRow.locator('button[aria-haspopup="menu"]').click()
      await page.locator('[data-menu-id="preview"]').click()
      await settle(page, 360)
      await shot(page, '12_history_ask_preview')
      const urlBefore = page.url()
      const ext0 = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('open_external_url'))
      const link = page.locator('section.quiet-pv a[href^="https://"]').first()
      if (!(await link.count())) {
        issues.push(makeIssue('translation', 'L2', 'tr-pv-link-missing', '快问历史预览未渲染 Markdown 链接', ''))
      } else {
        await link.click()
        await settle(page, 200)
        const ext1 = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('open_external_url'))
        if (ext1 !== ext0 + 1 || page.url() !== urlBefore || page.context().pages().length !== 1) {
          issues.push(makeIssue('translation', 'L1', 'tr-pv-link', '快问历史预览链接未走 open_external_url 或发生了页面导航', JSON.stringify({ ext0, ext1, url: page.url(), pages: page.context().pages().length })))
        }
      }
      // 切筛选：旧预览收起
      await page.click(`${PANEL} [aria-label="筛选历史类型"] [role="tab"]:nth-child(2)`)
      await settle(page, 420)
      if ((await previewState(page)).state === 'open') issues.push(makeIssue('translation', 'L1', 'tr-filter-stale-pv', '切换筛选后旧预览仍打开', ''))
      await page.click(`${PANEL} [aria-label="筛选历史类型"] [role="tab"]:nth-child(1)`)
      await settle(page, 300)
    }

    // 搜索：旧预览收起
    await page.locator(`${ROW}[data-tr-mode="translate"]`).first().click({ position: { x: 64, y: 14 } })
    await settle(page, 360)
    await page.fill(`${PANEL} input[aria-label="搜索历史"]`, 'zzzz')
    await settle(page, 420)
    if ((await previewState(page)).state === 'open') issues.push(makeIssue('translation', 'L1', 'tr-search-stale-pv', '输入搜索后旧预览仍打开', ''))
    await page.fill(`${PANEL} input[aria-label="搜索历史"]`, '')
    await settle(page, 300)

    // 预览内删除：焦点回列表
    {
      const n0 = (await measureHistory(page)).rows.length
      await page.locator(`${ROW}[data-tr-mode="translate"]`).last().click({ position: { x: 64, y: 14 } })
      await settle(page, 360)
      await page.click('section.quiet-pv .quiet-pill:has-text("删除")')
      await settle(page, 460)
      const f4 = await activeInfo(page)
      const n1 = (await measureHistory(page)).rows.length
      if (n1 !== n0 - 1) issues.push(makeIssue('translation', 'L2', 'tr-pv-delete', '预览内删除未删掉该条', `${n0} → ${n1}`))
      if (f4 !== 'list') issues.push(makeIssue('translation', 'L1', 'tr-focus-delete', '预览内删除后焦点未回到列表', `activeElement=${f4}`))
    }

    // 无匹配空态
    await page.fill(`${PANEL} input[aria-label="搜索历史"]`, 'zzzz-无匹配')
    await settle(page, 300)
    await shot(page, '13_history_no_match')
    await page.fill(`${PANEL} input[aria-label="搜索历史"]`, '')
    await settle(page, 200)

    // 全缩放：主岛历史行仍满足量尺
    for (const scale of SCALES) {
      await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
      await waitIslandWidthStable(page, 700)
      await settle(page, 300)
      m = await measureHistory(page)
      checkRows(m, `island-${scale}`, 4, issues)
      records.push({ check: `history-${scale}`, rows: m.rows.length })
      await shot(page, `14_history_scale_${scale}`)
    }
    await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: 100 } }))
    errorsAll.push(...island.errors)
    unhandled = unhandled.concat(await island.readUnhandled())
  } finally {
    await island.context.close()
  }

  /* ---------------- 空历史 ---------------- */
  const emptyFixtures = { ...rawFixtures, translationHistory: [] }
  const emptyWin = await openMockWindow(browser, baseUrl, emptyFixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    uiOverrides: { islandExpanded: true, islandPage: 'translation', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
  })
  try {
    const { page } = emptyWin
    if (!(await page.evaluate((s) => Boolean(document.querySelector(s)), PANEL))) await clickIslandNav(page, 'translation')
    await page.waitForSelector(PANEL, { timeout: 6000 })
    await settle(page, 300)
    await page.click('button[aria-label="翻译与快问历史记录"]')
    await settle(page, 400)
    const empty = await page.evaluate(() => Boolean(document.querySelector('[data-dhl-part="translation-history-empty"]')))
    if (!empty) issues.push(makeIssue('translation', 'L2', 'tr-empty', '无历史时未显示空状态', ''))
    await shot(page, '15_history_empty')
    errorsAll.push(...emptyWin.errors)
  } finally {
    await emptyWin.context.close()
  }

  /* ---------------- 独立窗：默认 520×620 与最小 360×420 ---------------- */
  for (const vp of [{ width: 520, height: 620, tag: 'default', mode: 'overlay' }, { width: 360, height: 420, tag: 'min', mode: 'overlay' }]) {
    const win = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'translation',
      viewport: { width: vp.width, height: vp.height },
      reducedMotion: true,
      uiOverrides: { theme: 'dark', islandReducedMotion: true }
    })
    try {
      const { page } = win
      page.setDefaultTimeout(8000)
      await page.waitForSelector(PANEL, { timeout: 6000 })
      await settle(page, 300)
      await checkLangEsc(page, `window-${vp.tag}`, issues)
      await openHistory(page)
      let m = await measureHistory(page)
      checkRows(m, `window-${vp.tag}`, vp.tag === 'default' ? 6 : 2, issues)
      await shot(page, `16_window_${vp.tag}_history`, { x: 0, y: 0, width: vp.width, height: vp.height })
      await page.locator(`${ROW}[data-tr-mode="translate"]`).first().click({ position: { x: 64, y: 14 } })
      await settle(page, 360)
      m = await measureHistory(page)
      if (!m.sheet || m.sheet.state !== 'open' || m.sheet.mode !== vp.mode) {
        issues.push(makeIssue('translation', 'L2', `tr-window-${vp.tag}-pv`, `独立窗 ${vp.width}px 预览模式应为 ${vp.mode}`, JSON.stringify(m.sheet)))
      } else if (m.sheet.right > m.panelRight + 0.5 || m.sheet.left < m.panelLeft - 0.5) {
        issues.push(makeIssue('translation', 'L2', `tr-window-${vp.tag}-bounds`, '独立窗预览越出面板', JSON.stringify(m.sheet)))
      }
      await shot(page, `17_window_${vp.tag}_preview`, { x: 0, y: 0, width: vp.width, height: vp.height })
      await page.click(`${PANEL} [aria-label="筛选历史类型"] [role="tab"]:nth-child(3)`)
      await settle(page, 420)
      if ((await previewState(page)).state === 'open') {
        issues.push(makeIssue('translation', 'L1', `tr-window-${vp.tag}-stale-pv`, `独立窗 ${vp.width}px 切换筛选后旧预览仍覆盖列表`, ''))
      }
      errorsAll.push(...win.errors)
      unhandled = unhandled.concat(await win.readUnhandled())
    } finally {
      await win.context.close()
    }
  }

  /* ---------------- PopWindow（岛收起时，宿主不定高） ---------------- */
  const pop = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'pop',
    viewport: { width: 700, height: 700 },
    reducedMotion: true,
    uiOverrides: { islandExpanded: false, panel: 'translation', theme: 'dark', islandReducedMotion: true }
  })
  try {
    const { page } = pop
    page.setDefaultTimeout(8000)
    await page.waitForSelector(PANEL, { timeout: 6000 })
    await settle(page, 400)
    await openHistory(page)
    const m = await measureHistory(page)
    if (m.listClientH < 200 || visibleRows(m).length < 4) {
      issues.push(makeIssue('translation', 'L1', 'tr-pop-collapse', 'PopWindow 里历史列表高度塌陷', `listH=${m.listClientH} visible=${visibleRows(m).length}`))
    }
    await shot(page, '18_pop_history', { x: 0, y: 0, width: 700, height: 700 })
    errorsAll.push(...pop.errors)
    unhandled = unhandled.concat(await pop.readUnhandled())
  } finally {
    await pop.context.close()
  }

  for (const e of errorsAll) issues.push(makeIssue('translation', 'L2', `tr-err-${issues.length}`, '运行时报错', e))

  return {
    name: 'translation',
    title: '翻译页改版',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: errorsAll,
    unhandledCommands: Array.from(new Set(unhandled)),
    data: { records, shots }
  }
}
