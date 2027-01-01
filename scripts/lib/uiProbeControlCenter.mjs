/**
 * 探针 controlcenter：灵动岛控制中心（页 key `audio`）安静列表改版的结构、账实与缩放回归。
 *
 * 断言：
 * 1. 每个可见混音行都有滑杆 [role=slider]、静音钮 .audio-mute-btn、百分比 output，且百分比文本 = aria-valuenow；
 * 2. 账实核对：fixture 会话经 selectVisibleAudioSessions 规则算出的应显示行数 = 滚动列表 DOM 行数（无分页条）；
 * 3. 隐藏 1 个设备 + 1 个应用后：行数按同一规则减少，「管理」计数 = 隐藏字典大小，抽屉里对应开关为关；
 * 4. 全部隐藏时出现 [data-dhl-part="audio-empty"]，其中「打开管理显示项」能打开显示项抽屉；
 * 5. 三个抽屉打开后完全覆盖面板；Esc 逐层关闭（密码行 → Wi-Fi 抽屉），蓝牙 / 显示项抽屉按 Esc 与点「关闭 / 完成」都真的关闭；
 *    焦点（Playwright 真实点击）：异步扫描完成、开启 Wi-Fi 进行中与完成、密码提交、行尾连接 / 断开、显示项开关保存后都留在抽屉里，
 *    方向键 / Enter 有效；抽屉关闭后焦点还给打开它的按钮；
 * 6. 75%–125% 缩放下混音行主体与行尾控件互不重叠、百分比不截断、最后一行不被裁切；
 * 另：首帧加载骨架、读取失败态（重新读取）、无会话空态。
 *
 * 注册（由协调者合并进 uiProbes.mjs）：
 *   import { runProbeControlCenter } from './uiProbeControlCenter.mjs'
 *   { key: 'controlcenter', title: '控制中心安静列表与账实核对', run: runProbeControlCenter }
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { openMockWindow, waitIslandWidthStable, waitRafs, makeIssue, saveShot, getIslandClip, clickIslandNav } from './uiProbes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const CONTROL_CENTER_SCALES = [75, 85, 100, 110, 115, 120, 125]

/** 直接加载页面自己的显隐纯函数，探针与页面按同一规则算应显示行数。 */
async function loadMixerVisibility() {
  const src = fs.readFileSync(path.join(ROOT, 'src/features/audio/mixerVisibility.ts'), 'utf8')
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return import(`data:text/javascript;base64,${Buffer.from(out.outputText).toString('base64')}`)
}

/** 满载夹具：在默认 6 会话外补一个跨设备同名应用（出 deviceHint）与一个 appKey 为 null 的会话。 */
function buildFullFixtures(fixtures) {
  const f = JSON.parse(JSON.stringify(fixtures))
  const devs = f.audioSnapshot.devices
  f.audioSnapshot.sessions = [
    ...f.audioSnapshot.sessions,
    { id: 'ses-7', name: 'Edge 浏览器', deviceId: devs[1].id, deviceName: devs[1].name, appKey: 'msedge.exe', pid: 4100, volume: 33, muted: false, active: false },
    { id: 'ses-8', name: '未知播放器', deviceId: devs[0].id, deviceName: devs[0].name, appKey: null, pid: 9300, volume: 64, muted: false, active: true }
  ]
  f.uiState.mixerVisibility = { devices: {}, apps: {} }
  return f
}

async function openAudio(browser, baseUrl, fixtures, extra = {}) {
  return openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    settleMs: 160,
    afterSignalMs: 120,
    uiOverrides: {
      islandExpanded: true,
      islandPage: extra.page || 'audio',
      islandShape: 'notch',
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

/** 读当前页所有混音行的结构与几何。 */
function readRows(page) {
  return page.evaluate(() => {
    const list = document.querySelector('.audio-mixer .sound-list')
    const strip = document.querySelector('.audio-mixer [aria-label="音频通道分页导航"]')
    if (!list) {
      return {
        rows: [],
        total: NaN,
        hasPager: Boolean(strip),
        listTop: 0,
        listBottom: 0,
        listScrollH: 0,
        listClientH: 0
      }
    }
    const lr = list.getBoundingClientRect()
    const clipBottom = lr.top + list.clientHeight
    const rect = (el) => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }
    }
    const rows = Array.from(list.querySelectorAll(':scope > .quiet-row')).map((row) => {
      const slider = row.querySelector('[role="slider"]')
      const out = row.querySelector('.quiet-row-fixed output')
      const titleText = row.querySelector('.quiet-row-t > span') || row.querySelector('.quiet-row-t')
      return {
        id: row.getAttribute('data-session-id'),
        name: row.querySelector('.quiet-row-t')?.textContent?.trim() || '',
        hasSlider: Boolean(slider),
        hasMute: Boolean(row.querySelector('.audio-mute-btn')),
        valueNow: slider ? Number(slider.getAttribute('aria-valuenow')) : NaN,
        outText: out?.textContent?.trim() || '',
        outClipped: out ? out.scrollWidth > out.clientWidth + 0.5 : true,
        main: rect(row.querySelector('.quiet-row-main')),
        title: rect(titleText),
        bars: rect(row.querySelector('.audio-live-bars')),
        sub: rect(row.querySelector('.quiet-row-s')),
        trail: rect(row.querySelector('.quiet-row-fixed')),
        mute: rect(row.querySelector('.audio-mute-btn')),
        slider: rect(slider?.closest('.rb-elastic-slider')),
        out: rect(out),
        row: rect(row)
      }
    })
    return {
      rows,
      total: rows.length,
      hasPager: Boolean(strip),
      listTop: lr.top,
      listBottom: clipBottom,
      listScrollH: list.scrollHeight,
      listClientH: list.clientHeight
    }
  })
}

async function scrollSessionsToEnd(page) {
  await page.evaluate(() => {
    const list = document.querySelector('.audio-mixer .sound-list')
    if (list) list.scrollTop = list.scrollHeight
  })
  await settle(page, 320)
}

async function openMasterMenu(page) {
  await page
    .locator('.audio-mixer .audio-master-menu.clip-more-trigger, .audio-mixer [aria-label="输出设备更多操作"]')
    .first()
    .click({ timeout: 3000 })
  await page.locator('[data-dhl-part="clip-more-menu"][data-state="open"]').first().waitFor({ timeout: 3000 })
}

const MASTER_MENU_ITEM = '[data-dhl-part="clip-more-menu"] [data-menu-id="manage"]'

function rowProblems(row) {
  const p = []
  if (!row.hasSlider) p.push(`${row.name} 缺滑杆`)
  if (!row.hasMute) p.push(`${row.name} 缺静音钮`)
  if (row.outText !== `${row.valueNow}%`) p.push(`${row.name} 百分比「${row.outText}」≠ aria-valuenow ${row.valueNow}`)
  if (row.outClipped) p.push(`${row.name} 百分比被截断`)
  if (row.main && row.trail && row.main.r > row.trail.l + 0.5) p.push(`${row.name} 主体压到行尾控件 ${(row.main.r - row.trail.l).toFixed(1)}px`)
  for (const [k, r] of [['title', row.title], ['bars', row.bars], ['sub', row.sub]]) {
    if (r && row.trail && r.r > row.trail.l + 0.5) p.push(`${row.name} ${k} 与行尾重叠`)
  }
  if (row.mute && row.slider && row.mute.r > row.slider.l + 0.5) p.push(`${row.name} 静音钮与滑杆重叠`)
  if (row.slider && row.out && row.slider.r > row.out.l + 0.5) p.push(`${row.name} 滑杆与百分比重叠`)
  return p
}

export async function runProbeControlCenter(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const allErrors = []
  const unhandled = new Set()
  const { selectVisibleAudioSessions } = await loadMixerVisibility()
  const full = buildFullFixtures(fixtures)
  const snap = full.audioSnapshot
  const expectedAll = selectVisibleAudioSessions(snap.sessions, snap.devices, { devices: {}, apps: {} }).length

  const push = (sev, id, title, detail, extra) => issues.push(makeIssue('controlcenter', sev, id, title, detail, extra))
  const track = async (win) => {
    allErrors.push(...win.errors)
    for (const c of await win.readUnhandled()) unhandled.add(c)
    await win.context.close()
  }

  /* ---------- 1 + 2 + 6：全缩放梯度 × 满载 ---------- */
  {
    const win = await openAudio(browser, baseUrl, full)
    const { page } = win
    try {
      for (const scale of CONTROL_CENTER_SCALES) {
        await page.evaluate((sc) => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandAppearance: { scale: sc } }), scale)
        await settle(page, 260)
        await page.evaluate(() => {
          const list = document.querySelector('.audio-mixer .sound-list')
          if (list) list.scrollTop = 0
        })
        await settle(page, 120)
        let snap = await readRows(page)
        const problems = []
        if (snap.hasPager) problems.push('仍存在音频通道分页条')
        if (snap.rows.length < Math.min(expectedAll, 4)) {
          problems.push(`首屏仅 ${snap.rows.length} 行，少于改版前每页约 4 行`)
        }
        const rows = snap.rows
        for (const r of rows) problems.push(...rowProblems(r))
        if (expectedAll > snap.rows.length) {
          await scrollSessionsToEnd(page)
          snap = await readRows(page)
        }
        if (snap.rows.length !== expectedAll) problems.push(`列表行数 ${snap.rows.length} ≠ 应显示 ${expectedAll}`)
        if (expectedAll > 4 && snap.listScrollH <= snap.listClientH + 1) {
          problems.push(`共 ${expectedAll} 项却不可滚动（scrollHeight=${snap.listScrollH} clientHeight=${snap.listClientH}）`)
        }
        const lastClip = await page.evaluate(() => {
          const list = document.querySelector('.audio-mixer .sound-list')
          if (!list) return null
          list.scrollTop = Math.max(0, list.scrollHeight - list.clientHeight)
          const lr = list.getBoundingClientRect()
          const clipBottom = lr.top + list.clientHeight
          const last = list.querySelector(':scope > .quiet-row:last-child')
          if (!last) return null
          const rb = last.getBoundingClientRect()
          return rb.bottom > clipBottom + 0.5 ? rb.bottom - clipBottom : 0
        })
        if (lastClip !== null && lastClip > 0.5) {
          problems.push(`末行底被裁 ${lastClip.toFixed(1)}px`)
        }
        if (!rows.some((r) => r.sub)) problems.push('跨设备同名应用缺 deviceHint 次行')
        records.push({ check: 'scale', scale, rows: rows.length, problems })
        if (problems.length) {
          const shot = await saveShot(page, ctx, `CC_scale_${scale}`, await getIslandClip(page))
          push('L2', `cc-rows-${scale}`, `[${scale}%] 混音行结构 / 账实 / 重叠异常`, problems.slice(0, 8).join('；'), { shot })
        }
      }
    } finally {
      await track(win)
    }
  }

  /* ---------- 3 + 4 + 5：隐藏、全隐藏、抽屉覆盖、Esc 与焦点（全部用 Playwright 真实点击，焦点随点击移动） ---------- */
  {
    const win = await openAudio(browser, baseUrl, full)
    const { page } = win
    try {
      await settle(page, 400)
      const problems = []
      const coverOf = (sel) =>
        page.evaluate((s) => {
          const root = document.querySelector('.audio-mixer')?.getBoundingClientRect()
          const el = document.querySelector(s)?.getBoundingClientRect()
          if (!root || !el) return null
          return Math.max(Math.abs(root.left - el.left), Math.abs(root.top - el.top), Math.abs(root.right - el.right), Math.abs(root.bottom - el.bottom))
        }, sel)
      const realClick = async (sel) => {
        try {
          await page.locator(sel).first().click({ timeout: 3000 })
        } catch (err) {
          problems.push(`真实点击失败 ${sel}：${String(err?.message || err).split('\n')[0]}`)
        }
      }
      const exists = (sel) => page.evaluate((s) => Boolean(document.querySelector(s)), sel)
      /** 焦点描述：body / 抽屉内 / 抽屉列表 / 页面内其它控件（带 aria-label 或类名） */
      const focusInfo = () =>
        page.evaluate(() => {
          const ae = document.activeElement
          if (!ae || ae === document.body) return { where: 'body' }
          const drawer = ae.closest('.audio-drawer')
          return {
            where: drawer ? (ae.matches('[data-quiet-focus-root]') ? 'drawer-list' : 'drawer') : document.querySelector('.audio-mixer')?.contains(ae) ? 'mixer' : 'outside',
            label: ae.getAttribute('aria-label') || ae.className?.toString().slice(0, 40) || ae.tagName,
            disabled: ae.matches(':disabled')
          }
        })
      const expectFocus = async (tag, ok) => {
        const f = await focusInfo()
        if (!ok(f)) problems.push(`${tag}：焦点在 ${JSON.stringify(f)}`)
        return f
      }
      const escClosed = async (tag, sel) => {
        await page.keyboard.press('Escape')
        await settle(page, 400)
        if (await exists(sel)) problems.push(`${tag}：按 Esc 后 ${sel} 仍未关闭`)
      }

      // ---- Wi-Fi：真实点击打开 → 覆盖 → 密码行 → 两层 Esc → 焦点还给 › 按钮
      await realClick('.audio-mixer [aria-label="展开 Wi-Fi 网络列表"]')
      await settle(page, 400)
      const wifiCover = await coverOf('.audio-mixer .conn-drawer')
      if (wifiCover === null || wifiCover > 1) problems.push(`Wi-Fi 抽屉未完整覆盖面板（偏差 ${wifiCover}）`)
      await expectFocus('Wi-Fi 抽屉打开后', (f) => f.where === 'drawer-list')
      await realClick('.audio-mixer [data-ssid="Office-Guest"] .quiet-row-hit')
      await settle(page, 160)
      await realClick('.audio-mixer [data-ssid="Office-Guest"] .quiet-row-go')
      await settle(page, 260)
      if (!(await exists('.audio-mixer .audio-pwd-row input'))) problems.push('激活加密网络后未出现密码行')
      await expectFocus('密码行展开后', (f) => f.where === 'drawer' && /密码/.test(f.label))
      if ((await page.evaluate(() => document.querySelector('.audio-mixer .audio-pwd-submit')?.disabled)) !== true) problems.push('密码少于 8 位时「连接」应禁用')
      await page.keyboard.press('Escape')
      await settle(page, 260)
      if (await exists('.audio-mixer .audio-pwd-row')) problems.push('第一次 Esc 应收起密码行')
      if (!(await exists('.audio-mixer .conn-drawer'))) problems.push('第一次 Esc 不应关闭 Wi-Fi 抽屉')
      await expectFocus('收起密码行后', (f) => f.where === 'drawer-list')
      await escClosed('Wi-Fi 第二次 Esc', '.audio-mixer .conn-drawer')
      await expectFocus('关闭 Wi-Fi 抽屉后', (f) => f.where === 'mixer' && f.label === '展开 Wi-Fi 网络列表')

      // ---- Wi-Fi 密码提交：输入 ≥8 位按 Enter，连接成功后焦点仍在抽屉、Esc 能关
      await realClick('.audio-mixer [aria-label="展开 Wi-Fi 网络列表"]')
      await settle(page, 400)
      await realClick('.audio-mixer [data-ssid="Office-Guest"] .quiet-row-hit')
      await settle(page, 160)
      await page.keyboard.press('Enter')
      await settle(page, 260)
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('connect_wifi_network', 300))
      await page.keyboard.type('studio-pass-123')
      await page.keyboard.press('Enter')
      await settle(page, 120)
      await expectFocus('密码提交进行中', (f) => f.where === 'drawer' || f.where === 'drawer-list')
      await settle(page, 600)
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('connect_wifi_network', 0))
      if (await exists('.audio-mixer .audio-pwd-row')) problems.push('密码提交成功后密码行未收起')
      if (!(await exists('.audio-mixer [data-ssid="Office-Guest"].is-connected'))) problems.push('密码提交后 Office-Guest 未显示已连接')
      await expectFocus('密码提交完成后', (f) => f.where === 'drawer-list')
      // 行尾「断开」真实点击：busy 期间按钮禁用，结束后焦点仍在抽屉
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('disconnect_wifi_network', 300))
      await realClick('.audio-mixer [data-ssid="Office-Guest"] .quiet-row-hit')
      await settle(page, 120)
      await realClick('.audio-mixer [data-ssid="Office-Guest"] .quiet-row-go')
      await settle(page, 900)
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('disconnect_wifi_network', 0))
      await expectFocus('点击行尾断开完成后', (f) => f.where !== 'body' && f.where !== 'mixer' && !f.disabled)
      await escClosed('断开后 Esc', '.audio-mixer .conn-drawer')

      // ---- Wi-Fi 异步扫描：列表晚到后方向键 / Enter 仍有效
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('list_wifi_networks', 500))
      await realClick('.audio-mixer [aria-label="展开 Wi-Fi 网络列表"]')
      await settle(page, 1100)
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('list_wifi_networks', 0))
      await expectFocus('异步扫描完成后', (f) => f.where === 'drawer-list')
      await page.keyboard.press('ArrowDown')
      await settle(page, 120)
      const sel1 = await page.evaluate(() => document.querySelector('.audio-mixer .conn-drawer .quiet-row[data-selected="true"]')?.getAttribute('data-ssid'))
      if (sel1 !== 'Office-Guest') problems.push(`异步扫描后按 ↓ 未选中第 2 行（选中 ${sel1}）`)
      // Office-Guest 前面已连过（known），Enter 直接连接，无密码行
      await page.keyboard.press('Enter')
      await settle(page, 400)
      if (!(await exists('.audio-mixer [data-ssid="Office-Guest"].is-connected'))) problems.push('异步扫描后按 Enter 未触发连接')
      await expectFocus('Enter 连接完成后', (f) => f.where === 'drawer-list')
      await escClosed('异步扫描后 Esc', '.audio-mixer .conn-drawer')

      // ---- Wi-Fi 关闭态：真实点击「开启 Wi-Fi」，进行中显示「开启中…」，完成后焦点在列表、Esc 能关
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('set_wifi_enabled', 300))
      await realClick('.audio-mixer .conn-tile-main[aria-label^="关闭 Wi-Fi"]')
      await settle(page, 600)
      await realClick('.audio-mixer [aria-label="展开 Wi-Fi 网络列表"]')
      await settle(page, 400)
      if (!(await exists('.audio-mixer .conn-drawer [data-dhl-part="audio-conn-empty"]'))) problems.push('Wi-Fi 关闭后抽屉未显示关闭态')
      await realClick('.audio-mixer .conn-drawer .quiet-empty-action')
      await settle(page, 80)
      const busyLabel = await page.evaluate(() => document.querySelector('.audio-mixer .conn-drawer .quiet-empty-action')?.textContent?.trim() || '')
      if (busyLabel !== '开启中…') problems.push(`开启进行中应显示「开启中…」，实际「${busyLabel}」`)
      await expectFocus('开启 Wi-Fi 进行中', (f) => f.where === 'drawer')
      await settle(page, 900)
      await page.evaluate(() => window.__TAURI_MOCK__.setCommandDelay('set_wifi_enabled', 0))
      await expectFocus('开启 Wi-Fi 完成后', (f) => f.where === 'drawer-list')
      await escClosed('开启 Wi-Fi 后 Esc', '.audio-mixer .conn-drawer')

      // ---- 蓝牙：覆盖、行数、真实点击关闭按钮 → 焦点还给 ›
      await realClick('.audio-mixer [aria-label="展开蓝牙设备列表"]')
      await settle(page, 400)
      const btCover = await coverOf('.audio-mixer .conn-drawer')
      if (btCover === null || btCover > 1) problems.push(`蓝牙抽屉未完整覆盖面板（偏差 ${btCover}）`)
      if ((await page.evaluate(() => document.querySelectorAll('.audio-mixer .conn-drawer .quiet-row').length)) < 1) problems.push('蓝牙抽屉无设备行')
      await expectFocus('蓝牙抽屉打开后', (f) => f.where === 'drawer-list')
      await escClosed('蓝牙 Esc', '.audio-mixer .conn-drawer')
      await expectFocus('关闭蓝牙抽屉后', (f) => f.where === 'mixer' && f.label === '展开蓝牙设备列表')
      await realClick('.audio-mixer [aria-label="展开蓝牙设备列表"]')
      await settle(page, 400)
      await realClick('.audio-mixer .conn-drawer [aria-label="关闭"]')
      await settle(page, 400)
      if (await exists('.audio-mixer .conn-drawer')) problems.push('点击蓝牙抽屉「关闭」后抽屉未关闭')
      await expectFocus('点击「关闭」后', (f) => f.where === 'mixer' && f.label === '展开蓝牙设备列表')

      // ---- 显示项抽屉：真实点击开关（保存期间开关禁用）后焦点仍在抽屉，Esc 能关
      await openMasterMenu(page)
      await realClick(MASTER_MENU_ITEM)
      await settle(page, 400)
      const visCover = await coverOf('.audio-mixer .visibility-drawer')
      if (visCover === null || visCover > 1) problems.push(`显示项抽屉未完整覆盖面板（偏差 ${visCover}）`)
      if (!(await exists('.audio-mixer [data-visibility-id="name:未知播放器"]'))) problems.push('appKey 为 null 的会话未出现在显示项抽屉')
      const hideDev = snap.devices[1].id
      const hideApp = 'cloudmusic.exe'
      for (const id of [hideDev, hideApp]) {
        await realClick(`.audio-mixer [data-visibility-id="${id}"] [role="switch"]`)
        await settle(page, 300)
        await expectFocus(`切换开关 ${id} 后`, (f) => f.where !== 'body' && f.where !== 'mixer' && !f.disabled)
      }
      const switchState = await page.evaluate(
        (ids) => ids.map((id) => document.querySelector(`.audio-mixer [data-visibility-id="${id}"] [role="switch"]`)?.getAttribute('aria-checked')),
        [hideDev, hideApp]
      )
      if (switchState.some((s) => s !== 'false')) problems.push(`隐藏后抽屉开关应为关：${switchState.join('/')}`)
      await escClosed('显示项 Esc', '.audio-mixer .visibility-drawer')
      await expectFocus('关闭显示项抽屉后', (f) => f.where === 'mixer' && f.label === '输出设备更多操作')
      const hiddenVis = { devices: { [hideDev]: snap.devices[1].name }, apps: { [hideApp]: '网易云音乐' } }
      const expectedHidden = selectVisibleAudioSessions(snap.sessions, snap.devices, hiddenVis).length
      await scrollSessionsToEnd(page)
      const hiddenSnap = await readRows(page)
      const shown = hiddenSnap.rows.length
      if (shown !== expectedHidden) problems.push(`隐藏后应显示 ${expectedHidden} 行，实际 ${shown}`)
      if (hiddenSnap.rows.some((r) => r.name.includes('网易云音乐'))) problems.push('已隐藏应用仍显示')
      await openMasterMenu(page)
      const badge = await page.evaluate(() => {
        const label =
          document.querySelector('[data-dhl-part="clip-more-menu"] [data-menu-id="manage"] .clip-more-menu-label')
            ?.textContent || ''
        const m = label.match(/（(\d+) 项已隐藏）/)
        return m ? m[1] : label.includes('管理') ? '0' : null
      })
      await page.keyboard.press('Escape')
      await settle(page, 160)
      if (badge !== '2') problems.push(`「管理」计数 ${badge} ≠ 隐藏字典大小 2`)
      const shotHidden = await saveShot(page, ctx, 'CC_hidden_partial', await getIslandClip(page))

      // ---- 全部隐藏 → 空态 → 真实点击「打开管理显示项」→ 点「完成」关闭
      const allApps = Object.fromEntries(snap.sessions.map((s) => [s.appKey || `name:${s.name.trim()}`, s.name]))
      await page.evaluate((apps) => window.__TAURI_MOCK__.setUiState({ mixerVisibility: { devices: {}, apps } }), allApps)
      await settle(page, 400)
      const empty = await page.evaluate(() => {
        const el = document.querySelector('.audio-mixer [data-dhl-part="audio-empty"]')
        return el ? { kind: el.getAttribute('data-empty-kind'), action: el.querySelector('.quiet-empty-action')?.textContent?.trim() || '' } : null
      })
      if (!empty || empty.kind !== 'hidden' || empty.action !== '打开管理显示项') problems.push(`全部隐藏时空态异常：${JSON.stringify(empty)}`)
      const shotEmptyHidden = await saveShot(page, ctx, 'CC_hidden_all', await getIslandClip(page))
      await realClick('.audio-mixer [data-dhl-part="audio-empty"] .quiet-empty-action')
      await settle(page, 400)
      if (!(await exists('.audio-mixer .visibility-drawer'))) problems.push('空态「打开管理显示项」未打开显示项抽屉')
      await realClick('.audio-mixer .visibility-drawer .drawer-close')
      await settle(page, 400)
      if (await exists('.audio-mixer .visibility-drawer')) problems.push('点击「完成」后显示项抽屉未关闭')
      await expectFocus('点击「完成」后', (f) => f.where === 'mixer')
      records.push({ check: 'visibility+drawers+focus', problems })
      if (problems.length) push('L2', 'cc-visibility', '显示项 / 抽屉 / Esc / 焦点行为异常', problems.join('；'), { shot: shotHidden || shotEmptyHidden })
    } finally {
      await track(win)
    }
  }

  /* ---------- 加载 / 读取失败 / 无会话 ---------- */
  for (const kind of ['loading', 'error', 'none']) {
    const f = JSON.parse(JSON.stringify(full))
    if (kind === 'none') f.audioSnapshot.sessions = []
    const win = await openAudio(browser, baseUrl, f, { page: kind === 'none' ? 'audio' : 'clipboard' })
    const { page } = win
    try {
      if (kind === 'loading') await page.evaluate(() => window.__TAURI_MOCK__.setAsyncDelay(60_000))
      if (kind === 'error') await page.evaluate(() => window.__TAURI_MOCK__.setCommandFailure('list_audio_sessions', '拒绝访问'))
      if (kind !== 'none') await clickIslandNav(page, 'audio')
      await settle(page, 600)
      const m = await page.evaluate(() => {
        const empty = document.querySelector('.audio-mixer [data-dhl-part="audio-empty"]')
        return {
          skeleton: document.querySelectorAll('.audio-mixer .audio-skel-row').length,
          emptyKind: empty?.getAttribute('data-empty-kind') || null,
          action: empty?.querySelector('.quiet-empty-action')?.textContent?.trim() || '',
          feedbackError: Boolean(document.querySelector('.audio-mixer .audio-feedback [role="alert"]'))
        }
      })
      const shot = await saveShot(page, ctx, `CC_state_${kind}`, await getIslandClip(page))
      const problems = []
      if (kind === 'loading' && (m.skeleton !== 3 || m.emptyKind)) problems.push(`加载中应显示 3 行骨架且不闪空态（skeleton=${m.skeleton} empty=${m.emptyKind}）`)
      if (kind === 'error' && (m.emptyKind !== 'error' || m.action !== '重新读取' || !m.feedbackError)) problems.push(`读取失败态异常：${JSON.stringify(m)}`)
      if (kind === 'none' && (m.emptyKind !== 'none' || m.action)) problems.push(`无会话空态异常：${JSON.stringify(m)}`)
      records.push({ check: `state-${kind}`, ...m, shot, problems })
      if (problems.length) push('L2', `cc-state-${kind}`, `控制中心 ${kind} 态异常`, problems.join('；'), { shot })
    } finally {
      await track(win)
    }
  }

  for (const e of allErrors) push('L2', `cc-err-${issues.length}`, '运行时错误', e)
  return {
    name: 'controlcenter',
    title: '控制中心安静列表与账实核对',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: allErrors,
    unhandledCommands: Array.from(unhandled),
    data: records
  }
}
