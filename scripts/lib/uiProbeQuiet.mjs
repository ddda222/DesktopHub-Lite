/**
 * 安静列表通用组件（src/components/quiet）真实渲染体检：
 * - Q1 空状态说明文字：按句读切成的短句各自不拆行，「截图后」不被拆到两行（75% / 100% / 125% 显示缩放，深色 + 浅色）；
 * - Q2 行内图标按钮：短语页悬停行的「···」与预览眼睛在行悬停、按钮自身悬停时都没有底色 / 描边 / 投影，
 *   静息时比悬停暗（只靠颜色提亮）。
 */
import { clickIslandNav, getIslandClip, makeIssue, openMockWindow, saveShot } from './uiProbes.mjs'

const PANEL_SEL = '[data-dhl-part="clipboard-panel"]'

async function openClipboard(browser, baseUrl, fixtures, { scale = 100, colorScheme = 'dark' } = {}) {
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    colorScheme,
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'clipboard',
      islandShape: 'notch',
      theme: 'dark',
      islandReducedMotion: true,
      islandAppearance: { scale }
    }
  })
  await clickIslandNav(win.page, 'clipboard')
  await win.page.waitForTimeout(200)
  return win
}

export async function runProbeQuiet(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const checks = []
  const record = (name, pass, data) => {
    checks.push({ name, pass, ...data })
    return pass
  }

  const emptyFixtures = {
    ...fixtures,
    clipboardEntries: [],
    clipboardStatus: { ...(fixtures.clipboardStatus || {}), count: 0 }
  }

  const emptyJob = async (scale, colorScheme) => {
    const win = await openClipboard(browser, baseUrl, emptyFixtures, { scale, colorScheme })
    try {
      await win.page.waitForSelector(`${PANEL_SEL} .quiet-empty-desc`, { timeout: 3000 }).catch(() => {})
      const res = await win.page.evaluate((sel) => {
        const desc = document.querySelector(`${sel} .quiet-empty-desc`)
        if (!desc) return { found: false }
        const lineTops = (node, start, end) => {
          const range = document.createRange()
          range.setStart(node, start)
          range.setEnd(node, end)
          return Array.from(range.getClientRects()).map((r) => Math.round(r.top))
        }
        const segs = Array.from(desc.querySelectorAll('.quiet-empty-seg'))
        const broken = segs
          .filter((s) => s.getClientRects().length > 1)
          .map((s) => s.textContent || '')
        // 「截图后」整体在同一行
        let wordSplit = false
        for (const s of segs) {
          const node = s.firstChild
          const text = node?.nodeValue || ''
          const at = text.indexOf('截图后')
          if (node && at >= 0) {
            const tops = new Set(lineTops(node, at, at + 3))
            wordSplit = tops.size > 1
          }
        }
        const r = desc.getBoundingClientRect()
        return {
          found: true,
          text: (desc.textContent || '').trim(),
          segs: segs.map((s) => s.textContent || ''),
          broken,
          wordSplit,
          lines: Math.round(r.height / parseFloat(getComputedStyle(desc).lineHeight || '19'))
        }
      }, PANEL_SEL)
      const key = `Q1_empty_desc_${scale}_${colorScheme}`
      const pass = res.found && res.segs.length >= 2 && res.broken.length === 0 && !res.wordSplit
      if (!record(key, pass, res)) {
        const shot = await saveShot(win.page, ctx, `Q_${key}`, await getIslandClip(win.page))
        issues.push(makeIssue('quiet', 'L3', `quiet-${key}`, `空状态说明文字断行拆开了词语（${scale}% ${colorScheme}）`, JSON.stringify(res), { shot }))
      }
    } finally {
      await win.context.close()
    }
  }

  const iconJob = async (colorScheme) => {
    const win = await openClipboard(browser, baseUrl, fixtures, { colorScheme })
    try {
      await win.page.locator(`${PANEL_SEL} [role="tab"]`, { hasText: '短语' }).first().click()
      await win.page.waitForTimeout(220)
      const rows = win.page.locator(`${PANEL_SEL} .quiet-row`)
      const n = await rows.count()
      // 第 2 行（未选中）悬停：行 ··· 出现
      const row = rows.nth(Math.min(1, n - 1))
      await row.hover()
      await win.page.waitForTimeout(220)
      const readBtns = () =>
        row.evaluate((el) => {
          const pick = (b) => {
            if (!b) return null
            const st = getComputedStyle(b)
            const before = getComputedStyle(b, '::before')
            const svg = b.querySelector('svg')
            const isClear = (c) => !c || c === 'transparent' || /rgba\([^)]*,\s*0\)$/.test(c)
            return {
              cls: b.className,
              bg: st.backgroundColor,
              bgImg: st.backgroundImage,
              border: `${st.borderTopWidth} ${st.borderTopColor}`,
              shadow: st.boxShadow,
              beforeBg: before.content === 'none' || before.display === 'none' ? 'none' : before.backgroundColor,
              beforeOpacity: before.opacity,
              color: svg ? getComputedStyle(svg).color : st.color,
              clear:
                isClear(st.backgroundColor) &&
                st.backgroundImage === 'none' &&
                (st.boxShadow === 'none' || st.boxShadow === '') &&
                (parseFloat(st.borderTopWidth) === 0 || isClear(st.borderTopColor)) &&
                (before.content === 'none' || before.display === 'none' || isClear(before.backgroundColor) || Number(before.opacity) === 0)
            }
          }
          return {
            menu: pick(el.querySelector('.quiet-row-menu button')),
            preview: pick(el.querySelector('button[data-quiet-action="preview"]'))
          }
        })
      const rowHover = await readBtns()
      let selfHover = null
      const menuBtn = row.locator('.quiet-row-menu button').first()
      if ((await menuBtn.count()) > 0) {
        await menuBtn.hover()
        await win.page.waitForTimeout(220)
        selfHover = await readBtns()
      }
      const key = `Q2_row_icon_buttons_${colorScheme}`
      const pass =
        Boolean(rowHover.menu) &&
        rowHover.menu.clear &&
        (!rowHover.preview || rowHover.preview.clear) &&
        Boolean(selfHover?.menu?.clear) &&
        selfHover.menu.color !== rowHover.menu.color
      if (!record(key, pass, { rowHover, selfHover })) {
        const shot = await saveShot(win.page, ctx, `Q_${key}`, await getIslandClip(win.page))
        issues.push(makeIssue('quiet', 'L3', `quiet-${key}`, `安静列表行内图标按钮带底色或悬停无提亮（${colorScheme}）`, JSON.stringify({ rowHover, selfHover }), { shot }))
      }
    } finally {
      await win.context.close()
    }
  }

  // Q3 减弱动效下 RbHoldButton：短按 150ms 不触发，按满蓄力时长才完成（剪贴板批量管理「长按清空」）
  const holdJob = async () => {
    const win = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      reducedMotion: true,
      uiOverrides: { islandExpanded: true, islandPage: 'clipboard', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
    })
    try {
      await clickIslandNav(win.page, 'clipboard')
      await win.page.waitForTimeout(300)
      await win.page.locator('button[aria-label="历史记录更多操作"]').first().click({ timeout: 3000 }).catch(() => {})
      await win.page.waitForTimeout(160)
      await win.page.locator('[data-menu-id="batch"]').click({ timeout: 3000 }).catch(() => {})
      await win.page.waitForTimeout(360)
      const btn = win.page.locator('button.rb-hold-btn[aria-label="长按清空全部剪贴板历史"]').first()
      if ((await btn.count()) === 0 || (await btn.isDisabled())) {
        record('Q3_hold_reduced_motion', false, { reason: 'no-enabled-hold-button' })
        issues.push(makeIssue('quiet', 'L3', 'quiet-Q3-hold-missing', '找不到可用的长按按钮（剪贴板批量管理「长按清空」）', ''))
        return
      }
      await win.page.evaluate(() => {
        window.__holdPhases = []
        const b = document.querySelector('button.rb-hold-btn[aria-label="长按清空全部剪贴板历史"]')
        new MutationObserver(() => window.__holdPhases.push(b.dataset.phase)).observe(b, { attributes: true, attributeFilter: ['data-phase'] })
      })
      const box = await btn.boundingBox()
      await win.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await win.page.mouse.down()
      await win.page.waitForTimeout(150)
      await win.page.mouse.up()
      await win.page.waitForTimeout(300)
      const shortPhases = await win.page.evaluate(() => window.__holdPhases.slice())
      await win.page.mouse.down()
      await win.page.waitForTimeout(900)
      const longPhases = await win.page.evaluate(() => window.__holdPhases.slice())
      await win.page.mouse.up()
      const pass = !shortPhases.includes('done') && longPhases.includes('done')
      if (!record('Q3_hold_reduced_motion', pass, { shortPhases, longPhases })) {
        issues.push(makeIssue('quiet', 'L1', 'quiet-Q3-hold', '减弱动效下长按按钮短按即完成或按满也不完成', JSON.stringify({ shortPhases, longPhases })))
      }
    } finally {
      await win.context.close()
    }
  }

  // Q4 Win+V：预览「返回」关闭后焦点回到列表；Q5 页签上按方向键不被列表导航拦截
  const focusJob = async () => {
    const win = await openMockWindow(browser, baseUrl, fixtures, { windowLabel: 'clipboard-popup', reducedMotion: true, uiOverrides: { theme: 'dark', islandReducedMotion: true } })
    const { page } = win
    try {
      await page.waitForSelector('.clip-popup-root .quiet-row', { timeout: 5000 })
      await page.keyboard.press('ArrowDown')
      await page.keyboard.press(' ')
      await page.waitForTimeout(300)
      const back = page.locator('.clip-popup-root .quiet-pv-back, .clip-popup-root .quiet-pv-close').first()
      let q4 = { opened: (await back.count()) > 0 }
      if (q4.opened) {
        await back.click()
        await page.waitForTimeout(400)
        q4 = {
          ...q4,
          ...(await page.evaluate(() => {
            const ae = document.activeElement
            const list = document.querySelector('.clip-popup-root [data-quiet-focus-root]')
            return { active: ae ? `${ae.tagName}.${ae.className}`.slice(0, 80) : null, inList: Boolean(list && ae && (ae === list || list.contains(ae))) }
          }))
        }
      }
      if (!record('Q4_focus_back_to_list', Boolean(q4.opened && q4.inList), q4)) {
        issues.push(makeIssue('quiet', 'L1', 'quiet-Q4-focus', 'Win+V 关闭预览后焦点没有回到列表', JSON.stringify(q4)))
      }

      const before = await page.evaluate(() => document.querySelector('.clip-popup-root .quiet-row[data-selected="true"]')?.getAttribute('data-index') ?? null)
      const tab = page.locator('.clip-popup-root [role="tab"][aria-selected="true"]').first()
      await tab.focus()
      await page.keyboard.press('ArrowDown')
      await page.waitForTimeout(150)
      const q5 = await page.evaluate((prev) => {
        const ae = document.activeElement
        const sel = document.querySelector('.clip-popup-root .quiet-row[data-selected="true"]')?.getAttribute('data-index') ?? null
        return { prev, sel, focusOnTab: ae?.getAttribute('role') === 'tab' }
      }, before)
      if (!record('Q5_tab_arrow_not_hijacked', q5.sel === q5.prev && q5.focusOnTab, q5)) {
        issues.push(makeIssue('quiet', 'L2', 'quiet-Q5-tab-arrow', 'Win+V 页签上按方向键被列表导航拦截', JSON.stringify(q5)))
      }
    } finally {
      await win.context.close()
    }
  }

  // Q6 QuietRow 内容层 pointer-events: none 下截断文本悬停提示同步与复位；Q7 QuietPreviewLayout data-host="auto" 不塌成 0
  const titleAndAutoHostJob = async () => {
    const win = await openClipboard(browser, baseUrl, fixtures, { colorScheme: 'dark' })
    try {
      const { page } = win
      await page.waitForSelector(`${PANEL_SEL} .quiet-row`, { timeout: 5000 })
      const row = page.locator(`${PANEL_SEL} .quiet-row`).first()
      const hitMeta = await row.evaluate((el) => {
        const t = el.querySelector('.quiet-row-t') || el.querySelector('.quiet-row-clamp') || el.querySelector('.quiet-row-s')
        if (!t) return null
        t.setAttribute('title', '完整标题悬停测试')
        const r = t.getBoundingClientRect()
        return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 }
      })
      let q6 = { found: Boolean(hitMeta) }
      if (hitMeta) {
        await page.mouse.move(hitMeta.x, hitMeta.y)
        await page.waitForTimeout(80)
        const onHover = await row.evaluate((el) => el.querySelector('.quiet-row-hit')?.getAttribute('title') ?? null)
        await page.mouse.click(hitMeta.x, hitMeta.y)
        await page.waitForTimeout(80)
        const selectedAfterClick = await row.getAttribute('data-selected')
        const outside = await page.evaluate(() => {
          const r = document.querySelector('[data-dhl-part="clipboard-panel"]')?.getBoundingClientRect()
          return r ? { x: Math.max(4, r.left - 24), y: Math.max(4, r.top + 20) } : { x: 4, y: 4 }
        })
        await page.mouse.move(outside.x, outside.y)
        await page.waitForTimeout(80)
        const onLeave = await row.evaluate((el) => el.querySelector('.quiet-row-hit')?.getAttribute('title') ?? null)
        q6 = { found: true, onHover, selectedAfterClick, onLeave }
      }
      const q6Pass = q6.found && q6.onHover === '完整标题悬停测试' && q6.selectedAfterClick === 'true' && q6.onLeave === null
      if (!record('Q6_row_truncated_title_tooltip', q6Pass, q6)) {
        issues.push(makeIssue('quiet', 'L2', 'quiet-Q6-title', 'QuietRow 内容层悬停提示同步、点击或移出复位异常', JSON.stringify(q6)))
      }

      // 在剪贴板面板的 QuietPreviewLayout 上临时构造不定高父容器验证 data-host="auto"
      const q7 = await page.evaluate(() => {
        const layout = document.querySelector('[data-dhl-part="clipboard-panel"] .quiet-pv-layout')
        if (!layout || !layout.parentElement) return { found: false }
        const parent = layout.parentElement
        const prevParentStyle = parent.getAttribute('style')
        const prevHost = layout.getAttribute('data-host')
        const prevLayoutStyle = layout.getAttribute('style')
        parent.style.height = 'auto'
        parent.style.minHeight = '0'
        parent.style.flex = '0 0 auto'
        parent.style.display = 'flex'
        parent.style.flexDirection = 'column'
        layout.setAttribute('data-host', 'auto')
        const cs = getComputedStyle(layout)
        const h = Math.round(layout.getBoundingClientRect().height)
        const res = { found: true, flexBasis: cs.flexBasis, flexGrow: cs.flexGrow, flexShrink: cs.flexShrink, height: h }
        if (prevHost === null) layout.removeAttribute('data-host')
        else layout.setAttribute('data-host', prevHost)
        if (prevLayoutStyle === null) layout.removeAttribute('style')
        else layout.setAttribute('style', prevLayoutStyle)
        if (prevParentStyle === null) parent.removeAttribute('style')
        else parent.setAttribute('style', prevParentStyle)
        return res
      })
      const q7Pass = q7.found && q7.flexBasis === 'auto' && q7.height >= 240
      if (!record('Q7_preview_layout_auto_host', q7Pass, q7)) {
        issues.push(makeIssue('quiet', 'L2', 'quiet-Q7-auto-host', 'QuietPreviewLayout data-host="auto" 在不定高宿主下高度塌陷或 flex 不符', JSON.stringify(q7)))
      }
    } finally {
      await win.context.close()
    }
  }

  // Q8 默认 split 必须保留 shrink：仅剪贴板抽屉使用 drawer，其他共享页面的列表行尾不能被 pane 覆盖
  const shrinkSplitJob = async () => {
    const win = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      reducedMotion: true,
      uiOverrides: { islandExpanded: true, islandPage: 'expenses', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
    })
    const { page } = win
    const pageKeys = ['expenses', 'files', 'notifications', 'translation', 'pack', 'sticky']
    try {
      for (const key of pageKeys) {
        if (key === 'files') {
          await clickIslandNav(page, 'applications')
          await page.waitForTimeout(260)
          await page.locator('button[role="tab"]', { hasText: '桌面文件' }).first().click()
        } else {
          await clickIslandNav(page, key)
          if (key === 'translation') {
            await page.locator('button[aria-label="翻译与快问历史记录"]').first().click().catch(() => {})
          } else if (key === 'sticky') {
            await page.locator('[role="tab"]', { hasText: '历史' }).last().click().catch(() => {})
          }
        }
        await page.waitForTimeout(420)
        const layout = page.locator('.quiet-pv-layout[data-preview-mode="split"]').first()
        const found = (await layout.count()) > 0
        if (!found) {
          const data = { page: key, found: false, reason: 'split-layout-missing' }
          record(`Q8_${key}_shrink_split`, false, data)
          issues.push(makeIssue('quiet', 'L1', `quiet-Q8-${key}-missing`, `${key} 页面找不到 split 预览布局`, JSON.stringify(data)))
          continue
        }
        const trigger = layout.locator('button[data-quiet-action="preview"], .quiet-row-hit').first()
        if ((await trigger.count()) === 0) {
          const data = { page: key, found: true, trigger: false, reason: 'preview-trigger-missing' }
          record(`Q8_${key}_shrink_split`, false, data)
          issues.push(makeIssue('quiet', 'L1', `quiet-Q8-${key}-trigger`, `${key} 页面找不到预览触发按钮`, JSON.stringify(data)))
          continue
        }
        const before = await layout.evaluate((el) => {
          const list = el.querySelector('.quiet-pv-list')
          const r = list?.getBoundingClientRect()
          return { behavior: el.getAttribute('data-split-behavior'), targetWidth: parseFloat(getComputedStyle(el).getPropertyValue('--quiet-pv-list-w')) || 206, width: r?.width ?? 0, right: r?.right ?? 0 }
        })
        await trigger.click({ force: true })
        await page.waitForTimeout(120)
        if ((await layout.getAttribute('data-open')) !== 'true') {
          await layout.locator('.quiet-row-hit, .quiet-row').first().click({ force: true }).catch(() => {})
        }
        if ((await layout.getAttribute('data-open')) !== 'true') {
          const focusRoot = layout.locator('[data-quiet-focus-root]').first()
          if ((await focusRoot.count()) > 0) {
            await focusRoot.focus()
            await page.keyboard.press('Space')
          }
        }
        await page.waitForTimeout(180)
        const after = await layout.evaluate((el) => {
          const list = el.querySelector('.quiet-pv-list')
          const pane = el.querySelector('.quiet-pv-pane[data-state="open"]')
          const row = el.querySelector('.quiet-row')
          const action = row?.querySelector('.quiet-row-go, .quiet-row-time, button')
          const lr = list?.getBoundingClientRect()
          const pr = pane?.getBoundingClientRect()
          const ar = action?.getBoundingClientRect()
          const vis = action ? getComputedStyle(action).display !== 'none' && getComputedStyle(action).visibility !== 'hidden' && Number(getComputedStyle(action).opacity) > 0.05 : false
          return { behavior: el.getAttribute('data-split-behavior'), targetWidth: parseFloat(getComputedStyle(el).getPropertyValue('--quiet-pv-list-w')) || 206, width: lr?.width ?? 0, right: lr?.right ?? 0, paneLeft: pr?.left ?? 0, layoutLeft: el.getBoundingClientRect().left, actionRight: ar?.right ?? 0, actionVisible: vis }
        })
        const shrink = before.behavior === 'shrink' && after.behavior === 'shrink' && Math.abs(after.width - after.targetWidth) <= 1 && after.paneLeft >= after.layoutLeft + after.targetWidth - 1
        const rowEndVisible = !after.actionVisible || after.actionRight <= after.right + 1
        const pass = shrink && rowEndVisible
        const data = { page: key, before, after, shrink, rowEndVisible }
        if (!record(`Q8_${key}_shrink_split`, pass, data)) {
          issues.push(makeIssue('quiet', 'L1', `quiet-Q8-${key}-shrink`, `${key} 页面 split 预览没有恢复 shrink，行尾可能被抽屉覆盖`, JSON.stringify(data)))
        }
        const close = layout.locator('.quiet-pv-close, .quiet-pv-back').first()
        if ((await close.count()) > 0) {
          await close.click({ force: true }).catch(() => {})
          await page.waitForTimeout(220)
        }
      }
    } finally {
      await win.context.close()
    }
  }

  await Promise.all([
    emptyJob(75, 'dark'),
    emptyJob(100, 'dark'),
    emptyJob(125, 'dark'),
    emptyJob(100, 'light'),
    iconJob('dark'),
    iconJob('light'),
    holdJob(),
    focusJob(),
    titleAndAutoHostJob(),
    shrinkSplitJob()
  ])

  return {
    name: 'quiet',
    title: '安静列表通用组件：空状态断行与行内图标按钮',
    elapsedMs: Date.now() - t0,
    checked: checks.length,
    issues,
    errors: [],
    unhandledCommands: [],
    data: checks
  }
}
