/**
 * 极简石墨浅色（data-theme='dark' + data-tone='light'）全窗口体检，由主题探针 F 调用。
 *
 * - 明暗开关：设置窗「外观」选中极简石墨时出现「浅色 / 深色 / 跟随系统」三档，默认跟随系统；
 *   切换写入 localStorage 并即时改写根元素 data-tone；跟随系统时实时响应 prefers-color-scheme 变化；
 * - 灵动岛收起态（悬浮 / 刘海）、展开态 9 个分类页、设置窗全部分区、Win+V / 翻译 / 便签 / 切换器副窗：
 *   逐个可见文字节点按真实 Alpha 合成背景算 WCAG 对比度（>= 3:1），并复用几何量尺抓裁切、越界、溢出；
 * - 背景色只认不透明度 >= 0.1 的文字颜色，透明占位副本（如 rb-counter 测宽副本）不计入。
 */

export const GRAPHITE_LIGHT_THEME = {
  id: 'dark-light',
  label: '极简石墨浅色 (dark · 跟随系统浅色)',
  kind: 'builtin',
  themeMode: 'dark',
  colorScheme: 'light'
}

const GRAPHITE_TONE_KEY = 'desktophub.graphiteTone.v1'
const ISLAND_PAGES = ['applications', 'notifications', 'clipboard', 'translation', 'audio', 'pack', 'routing', 'sticky', 'expenses']
const SUB_WINDOWS = [
  'clipboard-popup',
  'translation',
  'sticky-note-1',
  'alt-tab-switcher',
  'quick-look',
  'image-preview-1',
  'pin-image-1',
  'pop'
]
const MIN_TEXT_RATIO = 3

/** 为独立图片/快看副窗注入轻量 mock IPC，避免修改共享 tauriMockBridge.mjs。 */
function installExtraSubWindowMock() {
  const internals = window.__TAURI_INTERNALS__
  if (!internals || internals.__lightSubwinStub) return
  const raw = internals.invoke.bind(internals)
  const sampleSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
    '<rect width="320" height="200" rx="16" fill="#0b62d6"/><rect x="24" y="24" width="272" height="152" rx="10" fill="#ffffff" fill-opacity="0.18"/>' +
    '<text x="160" y="108" text-anchor="middle" font-family="system-ui,sans-serif" font-size="22" font-weight="600" fill="#ffffff">Preview</text></svg>'
  const sampleDataUri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(sampleSvg)
  internals.invoke = async (cmd, args = {}) => {
    if (cmd === 'quick_look_get_initial') return { source: 'shelf', targetId: null, alwaysOnTop: false }
    if (cmd === 'image_preview_content') return { dataUri: sampleDataUri, name: '浅色审查示例图.svg' }
    if (cmd === 'get_pin_image_content') return { dataUri: sampleDataUri, name: '浅色贴图示例.svg', width: 320, height: 200 }
    if (cmd === 'set_pin_window_bounds' || cmd === 'pin_image_preview' || cmd === 'set_quick_look_always_on_top') return null
    return raw(cmd, args)
  }
  internals.__lightSubwinStub = true
}

/** 页面内执行：返回低于阈值的可见文字与图标按钮。 */
function scanContrastInPage({ rootSel, minRatio }) {
  const parseColor = (str) => {
    if (!str || str === 'transparent') return null
    const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+)(%)?)?/i)
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4]]
    const s = str.match(/color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+)(%)?)?\s*\)/i)
    if (s) return [s[1] * 255, s[2] * 255, s[3] * 255, s[4] === undefined ? 1 : s[5] ? +s[4] / 100 : +s[4]]
    return null
  }
  const extractBg = (st) => {
    const solid = parseColor(st.backgroundColor)
    if (solid && solid[3] > 0.02) return solid
    const img = st.backgroundImage || ''
    if (img.includes('gradient')) {
      const cs = (img.match(/rgba?\([^)]+\)|color\([^)]+\)/gi) || []).map(parseColor).filter((c) => c && c[3] > 0.02)
      if (cs.length) return cs[Math.floor(cs.length / 2)]
    }
    return null
  }
  const blend = (t, b) => [t[0] * t[3] + b[0] * (1 - t[3]), t[1] * t[3] + b[1] * (1 - t[3]), t[2] * t[3] + b[2] * (1 - t[3]), 1]
  const probe = document.createElement('span')
  probe.style.backgroundColor = getComputedStyle(document.documentElement).getPropertyValue('--surface').trim()
  document.body.appendChild(probe)
  const rootBg = parseColor(getComputedStyle(probe).backgroundColor) || [247, 247, 249, 1]
  probe.remove()
  const effBg = (el) => {
    const layers = []
    let cur = el
    while (cur && cur !== document.documentElement) {
      const st = getComputedStyle(cur)
      const c = extractBg(st)
      if (c) {
        const op = Number(st.opacity)
        layers.push(op < 1 ? [c[0], c[1], c[2], c[3] * op] : c)
        if (c[3] >= 0.99 && op >= 0.99) break
      }
      cur = cur.parentElement
    }
    let base = rootBg
    for (let i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base)
    return base
  }
  const lum = (c) => {
    const f = (v) => {
      const x = v / 255
      return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4)
    }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
  }
  const contrast = (a, b) => {
    const x = lum(a)
    const y = lum(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  const visible = (el) => {
    const r = el.getBoundingClientRect()
    if (r.width < 2 || r.height < 2) return false
    if (r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) return false
    if (el.closest('[inert], [hidden]')) return false
    let cur = el
    while (cur && cur !== document.documentElement) {
      const st = getComputedStyle(cur)
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.3) return false
      cur = cur.parentElement
    }
    return true
  }
  const describe = (el) => {
    const parts = []
    let cur = el
    for (let i = 0; i < 3 && cur && cur !== document.body; i++) {
      const raw = typeof cur.className === 'string' ? cur.className : cur.getAttribute('class') || ''
      const cls = raw.trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.')
      parts.unshift(cur.tagName.toLowerCase() + (cls ? '.' + cls : ''))
      cur = cur.parentElement
    }
    return parts.join(' > ')
  }
  const measure = (el) => {
    const fgRaw = parseColor(getComputedStyle(el).color)
    if (!fgRaw || fgRaw[3] < 0.1) return null
    const bg = effBg(el)
    const fg = fgRaw[3] < 0.99 ? blend(fgRaw, bg) : fgRaw
    return { ratio: Number(contrast(fg, bg).toFixed(2)), fg: fg.slice(0, 3).map(Math.round), bg: bg.slice(0, 3).map(Math.round) }
  }
  const root = document.querySelector(rootSel) || document.body
  const out = []
  let checked = 0
  const seen = new Set()
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node
  while ((node = walker.nextNode())) {
    const text = (node.nodeValue || '').trim()
    const el = node.parentElement
    if (!text || !el || seen.has(el)) continue
    seen.add(el)
    if (!visible(el)) continue
    const m = measure(el)
    if (!m) continue
    checked++
    if (m.ratio < minRatio) out.push({ text: text.slice(0, 24), el: describe(el), ...m })
  }
  for (const svg of root.querySelectorAll('button svg, [role="tab"] svg')) {
    if (!visible(svg)) continue
    const m = measure(svg)
    if (!m) continue
    checked++
    if (m.ratio < 2) out.push({ text: '[icon]', el: describe(svg), ...m })
  }
  return { checked, failures: out.sort((a, b) => a.ratio - b.ratio) }
}

export async function runGraphiteLightChecks(browser, baseUrl, fixtures, ctx, deps) {
  const { openMockWindow, clickIslandNav, getIslandClip, saveShot, makeIssue, runPageGeometryAudit } = deps
  const issues = []
  const checks = []
  const open = (label, ui = {}, extra = {}) =>
    openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: label,
      colorScheme: 'light',
      uiOverrides: { theme: 'dark', islandReducedMotion: true, ...ui },
      ...extra
    })

  const auditContrast = async (page, key, rootSel, clip) => {
    const res = await page.evaluate(scanContrastInPage, { rootSel, minRatio: MIN_TEXT_RATIO })
    checks.push({ window: key, name: 'graphite_light_contrast', pass: res.failures.length === 0, checked: res.checked })
    if (res.failures.length > 0) {
      const shot = await saveShot(page, ctx, `F_theme_graphite_light_${key}_contrast`, clip)
      const detail = res.failures.slice(0, 6).map((f) => `${f.ratio}:1「${f.text}」${f.el} fg=${f.fg} bg=${f.bg}`).join('；')
      issues.push(makeIssue('theme', 'L2', `theme-graphite-light-${key}-contrast`, `[极简石墨浅色] ${key} 有 ${res.failures.length} 处文字对比度低于 ${MIN_TEXT_RATIO}:1`, detail, { shot }))
    }
  }
  const auditGeometry = async (page, key, rootSel, clip, opts = {}) => {
    const res = await runPageGeometryAudit(page, `graphite_light_${key}`, rootSel, opts)
    const groups = [
      ['clipped', '裁切/越界'],
      ['overlapped', '控件重叠'],
      ['toolbarWrap', '工具栏折行/溢出'],
      ['textCut', '文本/数字硬切']
    ]
    let failed = 0
    for (const [k, desc] of groups) {
      const list = res[k]
      if (!list || list.length === 0) continue
      failed += list.length
      const shot = await saveShot(page, ctx, `F_theme_graphite_light_${key}_${k}`, clip)
      issues.push(makeIssue('theme', 'L2', `theme-graphite-light-${key}-${k}`, `[极简石墨浅色] ${key}：${desc}（${list.length} 处）`, list.slice(0, 5).join('；'), { shot }))
    }
    checks.push({ window: key, name: 'graphite_light_geometry', pass: failed === 0 })
  }
  const expectTone = async (page, key, want) => {
    const tone = await page.evaluate(() => document.documentElement.dataset.tone || null)
    const pass = tone === want
    checks.push({ window: key, name: 'graphite_tone_attr', pass, tone, want })
    if (!pass) issues.push(makeIssue('theme', 'L1', `theme-graphite-light-${key}-tone`, `[极简石墨浅色] ${key} 根元素 data-tone=${tone}，期望 ${want}`, ''))
  }

  const collapsedJob = async () => {
    for (const shape of ['floating', 'notch']) {
      const w = await open('bar', { islandExpanded: false, islandShape: shape })
      try {
        await w.page.waitForTimeout(240)
        await expectTone(w.page, `collapsed_${shape}`, 'light')
        const clip = await getIslandClip(w.page)
        await auditContrast(w.page, `collapsed_${shape}`, '.island-hit-area', clip)
        // 收起态胶囊与浅色壁纸的区分：扫描全部颜色值取与白底最大色差，避免耦合 box-shadow 声明顺序
        const rim = await w.page.evaluate((shape) => {
          const isl = document.querySelector('.island')
          if (!isl) return null
          const st = getComputedStyle(isl)
          const stroke = document.querySelector('.island .liquid-skin .skin-stroke')
          const src = shape === 'notch' && stroke ? getComputedStyle(stroke).stroke : st.boxShadow
          const colorTokens = String(src).match(/rgba?\([^)]+\)|color\(\s*srgb\s+[^)]+\)/gi) || []
          const parse = (token) => {
            const m = token.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+)(%)?)?/i)
            if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : m[5] ? +m[4] / 100 : +m[4]]
            const s = token.match(/color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+)(%)?)?\s*\)/i)
            if (s) return [s[1] * 255, s[2] * 255, s[3] * 255, s[4] === undefined ? 1 : s[5] ? +s[4] / 100 : +s[4]]
            return null
          }
          let maxDist = 0
          for (const token of colorTokens) {
            const c = parse(token)
            if (!c) continue
            const a = c[3]
            const mix = [0, 1, 2].map((i) => c[i] * a + 255 * (1 - a))
            const dist = Math.round(Math.hypot(...mix.map((v) => 255 - v)))
            if (dist > maxDist) maxDist = dist
          }
          return { src: String(src).slice(0, 120), colorCount: colorTokens.length, dist: maxDist }
        }, shape).catch(() => null)
        if (rim) {
          const pass = rim.dist >= 26
          checks.push({ window: `collapsed_${shape}`, name: 'graphite_light_capsule_rim', pass, ...rim })
          if (!pass) {
            const shot = await saveShot(w.page, ctx, `F_theme_graphite_light_collapsed_${shape}_rim`, clip)
            issues.push(makeIssue('theme', 'L2', `theme-graphite-light-collapsed-${shape}-rim`, `[极简石墨浅色] 收起态${shape}胶囊轮廓过浅，和浅色壁纸分不开`, JSON.stringify(rim), { shot }))
          }
        }
        // 悬浮形态下验证 tucked 贴顶细线态不会残余外阴影
        if (shape === 'floating') {
          const tuckedShadow = await w.page.evaluate(() => {
            const isl = document.querySelector('.island')
            if (!isl) return null
            const had = isl.classList.contains('tucked')
            isl.classList.add('tucked')
            const shadow = getComputedStyle(isl).boxShadow
            if (!had) isl.classList.remove('tucked')
            return shadow
          })
          const tuckedPass = tuckedShadow === 'none'
          checks.push({ window: 'collapsed_floating', name: 'graphite_light_tucked_no_shadow', pass: tuckedPass, boxShadow: tuckedShadow })
          if (!tuckedPass) {
            const shot = await saveShot(w.page, ctx, 'F_theme_graphite_light_collapsed_floating_tucked', clip)
            issues.push(makeIssue('theme', 'L2', 'theme-graphite-light-tucked-shadow', '[极简石墨浅色] 贴顶细线态（tucked）仍残留外阴影', `boxShadow=${tuckedShadow}`, { shot }))
          }
        }
      } finally {
        await w.context.close()
      }
    }
  }

  const pagesJob = async () => {
    for (const p of ISLAND_PAGES) {
      const w = await open('bar', { islandExpanded: true, islandPage: p, islandShape: 'floating' })
      try {
        await clickIslandNav(w.page, p)
        await w.page.waitForTimeout(220)
        const clip = await getIslandClip(w.page)
        await auditContrast(w.page, `page_${p}`, '.island', clip)
        await auditGeometry(w.page, `page_${p}`, '.island', clip)
      } finally {
        await w.context.close()
      }
    }
  }

  const settingsJob = async () => {
    const w = await open('settings')
    try {
      await expectTone(w.page, 'settings', 'light')
      const secs = await w.page.evaluate(() =>
        Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item')).map((b) => (b.textContent || '').trim())
      )
      for (const [i, sec] of secs.entries()) {
        await w.page.evaluate((n) => {
          Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item')).find((x) => (x.textContent || '').trim() === n)?.click()
        }, sec)
        await w.page.waitForTimeout(160)
        await auditContrast(w.page, `settings_${i}`, 'body')
        await auditGeometry(w.page, `settings_${i}`, '.win, body')
      }

      // 明暗开关：极简石墨下出现三档，默认跟随系统；切换即时生效并持久化；跟随系统实时响应系统浅深色
      await w.page.evaluate(() => {
        Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item')).find((x) => (x.textContent || '').trim() === '外观')?.click()
      })
      await w.page.waitForTimeout(160)
      const readSeg = () =>
        w.page.evaluate(() => {
          const group = document.querySelector('[data-setting-anchor="graphite-tone"]')
          if (!group) return null
          const opts = Array.from(group.querySelectorAll('[role="radio"], [role="tab"], button'))
          return {
            labels: opts.map((o) => (o.textContent || '').trim()).filter(Boolean),
            selected: opts.filter((o) => o.getAttribute('aria-checked') === 'true' || o.getAttribute('aria-selected') === 'true' || o.getAttribute('aria-pressed') === 'true').map((o) => (o.textContent || '').trim())
          }
        })
      const seg = await readSeg()
      const segPass = Boolean(seg) && ['浅色', '深色', '跟随系统'].every((l) => seg.labels.includes(l)) && seg.selected.includes('跟随系统')
      checks.push({ window: 'settings', name: 'graphite_tone_switch', pass: segPass, seg })
      if (!segPass) {
        const shot = await saveShot(w.page, ctx, 'F_theme_graphite_light_settings_tone_switch')
        issues.push(makeIssue('theme', 'L1', 'theme-graphite-light-tone-switch', '[极简石墨浅色] 设置窗缺少「浅色 / 深色 / 跟随系统」三档或默认不是跟随系统', JSON.stringify(seg), { shot }))
      } else {
        await w.page.emulateMedia({ colorScheme: 'dark' })
        await w.page.waitForTimeout(80)
        await expectTone(w.page, 'settings_system_to_dark', 'dark')
        await w.page.emulateMedia({ colorScheme: 'light' })
        await w.page.waitForTimeout(80)
        await expectTone(w.page, 'settings_system_to_light', 'light')
        const clickOpt = (label) =>
          w.page.evaluate((l) => {
            const group = document.querySelector('[data-setting-anchor="graphite-tone"]')
            const opt = Array.from(group?.querySelectorAll('[role="radio"], [role="tab"], button') || []).find((o) => (o.textContent || '').trim() === l)
            opt?.click()
          }, label)
        await clickOpt('深色')
        await w.page.waitForTimeout(80)
        await expectTone(w.page, 'settings_pref_dark', 'dark')
        const stored = await w.page.evaluate((k) => window.localStorage.getItem(k), GRAPHITE_TONE_KEY)
        const storedPass = stored === 'dark'
        checks.push({ window: 'settings', name: 'graphite_tone_persist', pass: storedPass, stored })
        if (!storedPass) issues.push(makeIssue('theme', 'L1', 'theme-graphite-light-tone-persist', '[极简石墨浅色] 明暗选择没有写入配置', `localStorage=${stored}`))
        await clickOpt('跟随系统')
        await w.page.waitForTimeout(80)
        await expectTone(w.page, 'settings_pref_system', 'light')

        // 切换至流光内照 / 自定义主题时必须移除 data-tone 并隐藏明暗设置行，切回极简石墨后恢复
        const clickTheme = (label) =>
          w.page.evaluate((l) => {
            const seg = document.querySelector('[role="radiogroup"][aria-label="界面主题"]') || document.querySelector('.set-row')
            const opt = Array.from(seg?.querySelectorAll('[role="radio"], [role="tab"], button') || []).find((o) => (o.textContent || '').trim() === l)
            opt?.click()
          }, label)
        for (const [key, themeLabel] of [['lumina', '流光内照'], ['custom', '自定义主题']]) {
          await clickTheme(themeLabel)
          await w.page.waitForTimeout(100)
          await expectTone(w.page, `settings_theme_${key}_clears_tone`, null)
          const rowHidden = await w.page.evaluate(() => !document.querySelector('[data-setting-anchor="graphite-tone"]'))
          checks.push({ window: `settings_theme_${key}`, name: 'graphite_tone_row_hidden', pass: rowHidden })
          if (!rowHidden) {
            issues.push(makeIssue('theme', 'L2', `theme-graphite-light-row-visible-${key}`, `[极简石墨浅色] 切到${themeLabel}后「明暗」设置行未隐藏`, ''))
          }
        }
        await clickTheme('极简石墨')
        await w.page.waitForTimeout(100)
        await expectTone(w.page, 'settings_theme_back_to_dark', 'light')
        const rowRestored = await w.page.evaluate(() => Boolean(document.querySelector('[data-setting-anchor="graphite-tone"]')))
        checks.push({ window: 'settings_theme_dark', name: 'graphite_tone_row_restored', pass: rowRestored })
        if (!rowRestored) {
          issues.push(makeIssue('theme', 'L2', 'theme-graphite-light-row-not-restored', '[极简石墨浅色] 切回极简石墨后「明暗」设置行未恢复显示', ''))
        }
      }
    } finally {
      await w.context.close()
    }
  }

  const subJob = async () => {
    for (const label of SUB_WINDOWS) {
      const isPop = label === 'pop'
      const needsExtraStub = label === 'quick-look' || label === 'image-preview-1' || label === 'pin-image-1'
      const ui = isPop ? { islandExpanded: false, panel: 'clipboard' } : {}
      const extra = {
        settleMs: 180,
        ...(needsExtraStub ? { afterInitScript: installExtraSubWindowMock } : {})
      }
      const w = await open(label, ui, extra)
      try {
        await expectTone(w.page, label, 'light')
        if (label === 'pin-image-1') {
          const pinRoot = w.page.locator('.pin-root').first()
          if ((await pinRoot.count()) > 0) {
            await pinRoot.hover()
            await w.page.waitForTimeout(200)
          }
        }
        const rootSel = isPop ? '.pop-shell' : 'body'
        await auditContrast(w.page, label, rootSel)
        await auditGeometry(w.page, label, rootSel, undefined, { isCoverFlow: label === 'alt-tab-switcher' })
      } finally {
        await w.context.close()
      }
    }
  }

  // 旧配置（存储里没有该键）按跟随系统处理；显式选择深色时即使系统浅色也保持深色
  const explicitDarkJob = async () => {
    const w = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'clipboard-popup',
      colorScheme: 'light',
      uiOverrides: { theme: 'dark', islandReducedMotion: true },
      settleMs: 120
    })
    try {
      await w.page.evaluate((k) => window.localStorage.setItem(k, 'dark'), GRAPHITE_TONE_KEY)
      await w.page.reload({ waitUntil: 'domcontentloaded' })
      await w.page.waitForSelector('#app > *', { timeout: 10_000 })
      await expectTone(w.page, 'explicit_dark_pref', 'dark')
    } finally {
      await w.context.close()
    }
  }

  await Promise.all([collapsedJob(), pagesJob(), settingsJob(), subJob(), explicitDarkJob()])
  return { issues, checks }
}
