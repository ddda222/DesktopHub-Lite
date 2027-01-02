/**
 * 探针 H（clipboard）：剪贴板改版（安静列表 + 分栏/覆盖预览 + 短语/账号 + 空状态）真实浏览器交互验收。
 *
 * 全部断言依赖 src/features/clipboard/premium/types.ts 顶部的 DOM 契约：
 * - 历史 / 短语 / 账号行 [data-dhl-part="clipboard-item"][data-clip-kind][data-index][data-selected]（可选 data-clip-id）
 * - 行尾主动作 .quiet-row-go、时间戳 .quiet-row-time、预览钮 button[data-clip-action="preview"][aria-pressed]
 * - 预览 [data-dhl-part="clip-preview"][data-preview-mode][data-preview-id][data-preview-kind][data-state]
 * - 预览容器 [data-dhl-part="clip-preview-layout"]；空状态 [data-dhl-part="clip-empty"] + button[data-clip-action="go-snippets"]
 *
 * 分组：
 * A 灵动岛剪贴板历史：默认选中 / 无类型徽标 / 七种类型 / 方向键 / Space 分栏预览 / Esc 优先关预览 / 预览钮 / 溢出 / 色值复制钮
 * B 短语页：分组标题、账号行复制钮、账号预览密码默认隐藏
 * C 空状态：空剪贴板 fixtures → 空状态文案、无多余控件、去看短语
 * D Win+V 副窗：默认选中、覆盖式预览、方向键切换、Esc 两段式、Tab 切页
 * E 全主题对比度：灵动岛 / Win+V 预览打开态下列表与预览内全部可见文本
 */
import {
  clickIslandNav,
  getIslandClip,
  makeIssue,
  openMockWindow,
  saveShot,
  waitRafs
} from './uiProbes.mjs'
import { loadAllRepresentativeThemes } from './themeLoader.mjs'

const PANEL_SEL = '[data-dhl-part="clipboard-panel"]'
const POPUP_SEL = '.clip-popup-root'
const ROW_SEL = '[data-dhl-part="clipboard-item"]'
const HISTORY_KINDS = ['color', 'otp', 'link', 'path', 'image', 'error', 'text']
/** tauriMockBridge 的 reveal_snippet_password / copy_snippet 返回值前缀（fixture 里唯一的「密码明文」） */
const MOCK_PASSWORD_MARK = 'demo-secret'

/* ------------------------------------------------------------------ */
/* 页面内辅助（注入一次，挂到 window.__clipProbe）                       */
/* ------------------------------------------------------------------ */

function installClipProbeHelpers() {
  const ROW = '[data-dhl-part="clipboard-item"]'
  const PREVIEW = '[data-dhl-part="clip-preview"]'
  const LAYOUT = '[data-dhl-part="clip-preview-layout"]'
  const rectOf = (el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  const opacityChain = (el) => {
    let o = 1
    for (let c = el; c && c.nodeType === 1; c = c.parentElement) {
      o *= Number(getComputedStyle(c).opacity)
      if (o < 0.01) return 0
    }
    return o
  }
  const isVisible = (el) => {
    if (!el) return false
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    const st = getComputedStyle(el)
    if (st.visibility === 'hidden' || st.display === 'none') return false
    return opacityChain(el) > 0.05
  }
  const scopeEl = (scope) => (scope ? document.querySelector(scope) : null) || document.body
  const rows = (scope) =>
    Array.from(scopeEl(scope).querySelectorAll(ROW)).filter((r) => {
      const b = r.getBoundingClientRect()
      return b.width > 0 && b.height > 0
    })
  const rowId = (r) =>
    r.getAttribute('data-clip-id') || r.getAttribute('data-snippet-id') || r.getAttribute('data-id') || null
  const rowInfo = (r, pos) => ({
    pos,
    index: r.getAttribute('data-index'),
    kind: r.getAttribute('data-clip-kind'),
    selected: r.getAttribute('data-selected') === 'true',
    id: rowId(r),
    text: (r.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
    rect: rectOf(r)
  })
  const openPreview = () =>
    Array.from(document.querySelectorAll(PREVIEW)).find((p) => p.getAttribute('data-state') === 'open') || null
  const previewInfo = () => {
    const all = document.querySelectorAll(PREVIEW).length
    const p = openPreview()
    if (!p) return { open: false, nodes: all }
    return {
      open: true,
      nodes: all,
      visible: isVisible(p),
      mode: p.getAttribute('data-preview-mode'),
      id: p.getAttribute('data-preview-id'),
      kind: p.getAttribute('data-preview-kind'),
      rect: rectOf(p),
      text: (p.innerText || '').slice(0, 4000),
      buttons: Array.from(p.querySelectorAll('button')).map((b) => ({
        label: b.getAttribute('aria-label') || '',
        text: (b.textContent || '').trim().slice(0, 40)
      }))
    }
  }
  /** 列表区：首行向上找到预览容器的直接子节点；没有预览容器时取行的父节点。 */
  const listRegion = (scope) => {
    const first = rows(scope)[0]
    if (!first) return null
    const layout = first.closest(LAYOUT)
    if (layout) {
      let cur = first
      while (cur.parentElement && cur.parentElement !== layout) cur = cur.parentElement
      if (cur.parentElement === layout) return cur
    }
    return first.parentElement
  }
  const state = (scope) => {
    const rs = rows(scope).map(rowInfo)
    const list = listRegion(scope)
    const layout = scopeEl(scope).querySelector(LAYOUT)
    const island = document.querySelector('.island')
    const tabs = Array.from(scopeEl(scope).querySelectorAll('[role="tab"]'))
    return {
      rows: rs,
      selected: rs.filter((r) => r.selected),
      preview: previewInfo(),
      listRect: list ? rectOf(list) : null,
      layoutRect: layout ? rectOf(layout) : null,
      layoutOpen: layout ? layout.getAttribute('data-open') : null,
      island: island ? rectOf(island) : null,
      panelPresent: Boolean(document.querySelector('[data-dhl-part="clipboard-panel"]')),
      panelVisible: isVisible(document.querySelector('[data-dhl-part="clipboard-panel"]')),
      activeTab: (tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.textContent || '').trim(),
      focus: document.activeElement ? `${document.activeElement.tagName.toLowerCase()}${document.activeElement.getAttribute('data-dhl-part') ? `[${document.activeElement.getAttribute('data-dhl-part')}]` : ''}` : null
    }
  }
  const rowParts = (scope, pos) => {
    const r = rows(scope)[pos]
    if (!r) return null
    const primary = r.querySelector('.quiet-row-go')
    const time = r.querySelector('.quiet-row-time')
    const describe = (el) => {
      if (!el) return { present: false }
      const st = getComputedStyle(el)
      return {
        present: true,
        visible: isVisible(el),
        opacity: Number(opacityChain(el).toFixed(2)),
        visibility: st.visibility,
        display: st.display
      }
    }
    const previewBtn = r.querySelector('button[data-clip-action="preview"]')
    return {
      primary: describe(primary),
      time: describe(time),
      previewBtn: previewBtn ? { present: true, pressed: previewBtn.getAttribute('aria-pressed') } : { present: false },
      buttons: Array.from(r.querySelectorAll('button')).map((b) => b.getAttribute('aria-label') || (b.textContent || '').trim())
    }
  }

  /** 横向溢出 / 越界审计：regions 内每个可见文本节点 + 每个可见元素。 */
  const auditOverflow = (regions, boundsSel) => {
    const boundsEl = boundsSel ? document.querySelector(boundsSel) : null
    const bounds = boundsEl ? rectOf(boundsEl) : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }
    const out = { spill: [], hardCut: [], escape: [], checked: 0 }
    const isClipBox = (st) => st.overflowX !== 'visible' || st.overflowY !== 'visible' || (st.contain || '').includes('paint')
    const isSoftTruncate = (el, st) =>
      st.textOverflow === 'ellipsis' ||
      (st.webkitLineClamp && st.webkitLineClamp !== 'none') ||
      (st.maskImage && st.maskImage !== 'none') ||
      (st.webkitMaskImage && st.webkitMaskImage !== 'none') ||
      el.classList.contains('dhl-fade-ellipsis')
    const describeEl = (el) => {
      const cls = typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 2).join('.') : ''
      const part = el.getAttribute('data-dhl-part')
      return `${el.tagName.toLowerCase()}${part ? `[${part}]` : ''}${cls ? `.${cls}` : ''}`
    }
    const visibleRect = (el, rect, regionRoot) => {
      let r = { ...rect }
      for (let c = el.parentElement; c && c !== document.documentElement; c = c.parentElement) {
        const st = getComputedStyle(c)
        if (isClipBox(st)) {
          const cr = c.getBoundingClientRect()
          r = { left: Math.max(r.left, cr.left), top: Math.max(r.top, cr.top), right: Math.min(r.right, cr.right), bottom: Math.min(r.bottom, cr.bottom) }
        }
        if (c === regionRoot) break
      }
      return r
    }
    for (const { name, sel, scope } of regions) {
      // '@list' = 列表区（首行向上到预览容器的直接子节点），与预览容器内部结构无关
      const root = sel === '@list' ? listRegion(scope) : document.querySelector(sel)
      if (!root || !isVisible(root)) continue
      const rootR = rectOf(root)
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      while (walker.nextNode()) {
        const tn = walker.currentNode
        if (!(tn.textContent || '').trim()) continue
        const el = tn.parentElement
        if (!el || !isVisible(el)) continue
        out.checked += 1
        const range = document.createRange()
        range.selectNodeContents(tn)
        const tr = range.getBoundingClientRect()
        if (tr.width < 1 || tr.height < 1) continue
        // 最近的裁切盒：未声明省略号 / 渐隐 / 行数截断却被横向裁掉 → 硬切
        let clipBox = null
        for (let c = el; c && c !== root.parentElement; c = c.parentElement) {
          const st = getComputedStyle(c)
          if (isClipBox(st)) { clipBox = c; break }
        }
        if (clipBox) {
          const cst = getComputedStyle(clipBox)
          const est = getComputedStyle(el)
          const soft = isSoftTruncate(clipBox, cst) || isSoftTruncate(el, est)
          const cr = clipBox.getBoundingClientRect()
          const scrollOver = clipBox.scrollWidth > clipBox.clientWidth + 1 && cst.overflowX !== 'visible'
          if (!soft && (tr.right > cr.right + 1 || tr.left < cr.left - 1) && scrollOver) {
            out.hardCut.push(`${name}:${describeEl(clipBox)} 「${tn.textContent.trim().slice(0, 24)}」 文本宽 ${Math.round(tr.width)} > 容器 ${Math.round(cr.width)}`)
          }
        }
        const vr = visibleRect(el, tr, root)
        if (vr.right - vr.left < 1 || vr.bottom - vr.top < 1) continue
        if (vr.left < rootR.left - 1 || vr.right > rootR.right + 1) {
          out.spill.push(`${name}:${describeEl(el)} 「${tn.textContent.trim().slice(0, 24)}」 越出${name}（${Math.round(vr.left)}–${Math.round(vr.right)} vs ${Math.round(rootR.left)}–${Math.round(rootR.right)}）`)
        }
        if (vr.left < bounds.left - 1 || vr.right > bounds.right + 1 || vr.top < bounds.top - 1 || vr.bottom > bounds.bottom + 1) {
          out.escape.push(`${name}:${describeEl(el)} 「${tn.textContent.trim().slice(0, 24)}」 越出外框`)
        }
      }
      for (const el of Array.from(root.querySelectorAll('*')).slice(0, 1500)) {
        if (!isVisible(el)) continue
        const vr = visibleRect(el, el.getBoundingClientRect(), root)
        if (vr.right - vr.left < 1 || vr.bottom - vr.top < 1) continue
        if (vr.left < bounds.left - 1 || vr.right > bounds.right + 1 || vr.top < bounds.top - 1 || vr.bottom > bounds.bottom + 1) {
          out.escape.push(`${name}:${describeEl(el)} 越出外框（${Math.round(vr.left)},${Math.round(vr.top)}–${Math.round(vr.right)},${Math.round(vr.bottom)}）`)
        }
      }
    }
    out.spill = Array.from(new Set(out.spill))
    out.hardCut = Array.from(new Set(out.hardCut))
    out.escape = Array.from(new Set(out.escape))
    return out
  }

  /** 找分组标题：非按钮 / 非页签 / 非行内、叶子节点、文本以 label 开头。 */
  const sectionTitles = (scope, labels) => {
    const root = scopeEl(scope)
    const found = {}
    for (const label of labels) {
      const re = new RegExp(`^${label}(?:\\s|·|\\d|（|\\(|$)`)
      found[label] = Array.from(root.querySelectorAll('*')).some(
        (el) =>
          el.children.length === 0 &&
          !el.closest('[role="tab"], button, [data-dhl-part="clipboard-item"], [data-dhl-part="clip-preview"], input, textarea') &&
          re.test((el.textContent || '').trim()) &&
          isVisible(el)
      )
    }
    return found
  }

  window.__clipProbe = { state, rowParts, auditOverflow, sectionTitles, isVisible, rows: (s) => rows(s).length }
}

/* ------------------------------------------------------------------ */
/* 对比度辅助：与 uiProbes.mjs runProbeTheme 内 measureColorsScript 同一算法（逐祖先 Alpha 合成到不透明底） */
/* ------------------------------------------------------------------ */

function clipContrastHelpers() {
  const parseColor = (str) => {
    if (!str || str === 'transparent') return null
    const rgba = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+)(%)?)?/i)
    if (rgba) {
      const a = rgba[4] === undefined ? 1 : (rgba[5] ? Number(rgba[4]) / 100 : Number(rgba[4]))
      return [Number(rgba[1]), Number(rgba[2]), Number(rgba[3]), a]
    }
    const srgb = str.match(/color\(\s*srgb\s+([\d.eE+-]+)\s+([\d.eE+-]+)\s+([\d.eE+-]+)(?:\s*\/\s*([\d.eE+-]+)(%)?)?\s*\)/i)
    if (srgb) {
      const a = srgb[4] === undefined ? 1 : (srgb[5] ? Number(srgb[4]) / 100 : Number(srgb[4]))
      return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, a]
    }
    return null
  }
  const resolveCssVarColor = (varNames) => {
    const probe = document.createElement('span')
    probe.style.display = 'none'
    document.body.appendChild(probe)
    let found = null
    for (const name of varNames) {
      const val = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
      if (!val) continue
      probe.style.backgroundColor = ''
      probe.style.backgroundImage = ''
      if (val.includes('gradient')) probe.style.backgroundImage = val
      else probe.style.backgroundColor = val
      const cs = getComputedStyle(probe)
      const c = parseColor(cs.backgroundColor)
      if (c && c[3] > 0.05) { found = c; break }
      const matches = (cs.backgroundImage || '').match(/rgba?\([^)]+\)|color\([^)]+\)/gi) || []
      const stops = matches.map(parseColor).filter((x) => x && x[3] > 0.05)
      if (stops.length > 0) { found = stops[Math.floor(stops.length / 2)]; break }
    }
    probe.remove()
    return found
  }
  const extractBg = (st) => {
    const solid = parseColor(st.backgroundColor)
    if (solid && solid[3] > 0.02) return solid
    const img = st.backgroundImage || ''
    if (img && img !== 'none' && img.includes('gradient')) {
      const matches = img.match(/rgba?\([^)]+\)|color\([^)]+\)/gi) || []
      const colors = matches.map(parseColor).filter((c) => c && c[3] > 0.02)
      if (colors.length > 0) return colors[Math.floor(colors.length / 2)]
    }
    return null
  }
  const blend = (top, bottom) => {
    const a = top[3]
    return [top[0] * a + bottom[0] * (1 - a), top[1] * a + bottom[1] * (1 - a), top[2] * a + bottom[2] * (1 - a), 1]
  }
  const rootDs = document.documentElement.dataset
  const themeBase = resolveCssVarColor(['--z-expanded-bg', '--custom-shell-bg', '--surface', '--page-bg'])
  const isLightBase = rootDs.theme === 'lumina'
    ? rootDs.luminaTone === 'light'
    : rootDs.tone === 'light'
      ? true
      : themeBase
        ? (0.2126 * themeBase[0] + 0.7152 * themeBase[1] + 0.0722 * themeBase[2]) > 140
        : false
  const fallbackBase = themeBase ? [themeBase[0], themeBase[1], themeBase[2], 1] : (isLightBase ? [242, 244, 248, 1] : [22, 23, 30, 1])
  const resolveEffectiveBg = (el) => {
    const layers = []
    const selfBg = extractBg(getComputedStyle(el))
    if (selfBg) layers.push(selfBg)
    let cur = el.parentElement
    while (cur && cur !== document.documentElement) {
      const c = extractBg(getComputedStyle(cur))
      if (c) layers.push(c)
      if (c && c[3] >= 0.99) break
      if (cur.classList.contains('island')) {
        const bf = cur.querySelector('.liquid-skin-backdrop-fill')
        const bfc = bf ? extractBg(getComputedStyle(bf)) : null
        if (bfc) { layers.push(bfc); if (bfc[3] >= 0.99) break }
        const sf = cur.querySelector('.liquid-skin .skin-fill')
        const sfc = sf ? parseColor(getComputedStyle(sf).fill) : null
        if (sfc && sfc[3] > 0.05) { layers.push(sfc); if (sfc[3] >= 0.99) break }
      }
      cur = cur.parentElement
    }
    let base = fallbackBase
    for (let i = layers.length - 1; i >= 0; i--) base = blend(layers[i], base)
    return base
  }
  const lum = (c) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
  }
  const contrast = (c1, c2) => {
    const l1 = lum(c1)
    const l2 = lum(c2)
    return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2))
  }
  const opacityChain = (el) => {
    let o = 1
    for (let c = el; c && c.nodeType === 1; c = c.parentElement) o *= Number(getComputedStyle(c).opacity)
    return o
  }
  /** 区域内全部可见文本的对比度；正文 4.5，大字（≥24px 或 ≥18.66px 且 ≥700）3.0。 */
  const auditTextContrast = (regions) => {
    const out = { checked: 0, failures: [] }
    const seen = new Set()
    for (const { name, sel } of regions) {
      for (const root of Array.from(document.querySelectorAll(sel))) {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        while (walker.nextNode()) {
          const tn = walker.currentNode
          const text = (tn.textContent || '').trim()
          if (!text) continue
          const el = tn.parentElement
          if (!el || seen.has(el)) continue
          seen.add(el)
          const r = el.getBoundingClientRect()
          if (r.width < 2 || r.height < 2) continue
          const st = getComputedStyle(el)
          if (st.visibility === 'hidden' || st.display === 'none') continue
          const op = opacityChain(el)
          if (op < 0.05) continue
          const range = document.createRange()
          range.selectNodeContents(tn)
          const tr = range.getBoundingClientRect()
          if (tr.width < 1 || tr.height < 1) continue
          const bg = resolveEffectiveBg(el)
          const fgRaw = parseColor(st.color) || (isLightBase ? [20, 20, 24, 1] : [240, 240, 242, 1])
          const fg = blend([fgRaw[0], fgRaw[1], fgRaw[2], fgRaw[3] * op], bg)
          const fontSize = parseFloat(st.fontSize) || 12
          const weight = Number(st.fontWeight) || 400
          const large = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700)
          const min = large ? 3 : 4.5
          const ratio = contrast(fg, bg)
          out.checked += 1
          if (ratio < min) {
            out.failures.push({
              region: name,
              text: text.slice(0, 28),
              ratio,
              min,
              fontSize,
              fg: fg.slice(0, 3).map(Math.round),
              bg: bg.slice(0, 3).map(Math.round)
            })
          }
        }
      }
    }
    return out
  }
  return { auditTextContrast }
}

/* ------------------------------------------------------------------ */
/* Node 侧小工具                                                        */
/* ------------------------------------------------------------------ */

async function settle(page, ms = 180) {
  await page.waitForTimeout(ms)
  await waitRafs(page, 2)
}

async function readState(page, scope) {
  return page.evaluate((s) => window.__clipProbe.state(s), scope)
}

/** 把焦点放进（空的）搜索框：宿主约定 Space 在空搜索框里开关预览。 */
async function focusSearch(page, scope) {
  return page.evaluate((s) => {
    const root = document.querySelector(s) || document.body
    const input = Array.from(root.querySelectorAll('input')).find((el) => {
      const t = (el.getAttribute('type') || 'text').toLowerCase()
      if (!['text', 'search', ''].includes(t)) return false
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    })
    if (!input) return false
    if (input.value) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      setter?.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    input.focus({ preventScroll: true })
    return document.activeElement === input
  }, scope)
}

/**
 * 把焦点放进可聚焦的列表容器（[data-quiet-focus-root]）：
 * 新键位约定——搜索框里空格永远是输入字符，空格开合预览 / Tab 切页只在焦点位于列表时生效。
 */
async function focusList(page, scope) {
  return page.evaluate((s) => {
    const root = document.querySelector(s) || document.body
    const list = Array.from(root.querySelectorAll('[data-quiet-focus-root]')).find((el) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0
    })
    if (!list) return false
    list.focus({ preventScroll: true })
    return document.activeElement === list
  }, scope)
}

function sameRect(a, b, tol = 0.5) {
  if (!a || !b) return false
  return Math.abs(a.width - b.width) <= tol && Math.abs(a.height - b.height) <= tol
}

function rectsOverlapX(a, b) {
  return a.left < b.right - 1 && b.left < a.right - 1
}

function coverRatio(cover, target) {
  if (!cover || !target) return 0
  const w = Math.max(0, Math.min(cover.right, target.right) - Math.max(cover.left, target.left))
  const h = Math.max(0, Math.min(cover.bottom, target.bottom) - Math.max(cover.top, target.top))
  const area = target.width * target.height
  return area > 0 ? (w * h) / area : 0
}

function fmtRect(r) {
  if (!r) return 'null'
  return `${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)}`
}

/** 预览是否对应选中行：行带 id 时比 id，否则比类型。 */
function previewMatchesRow(preview, row) {
  if (!preview?.open || !row) return false
  if (row.id && preview.id) return preview.id === row.id
  return preview.kind === row.kind
}

async function islandClipboardWindow(browser, baseUrl, fixtures, extra = {}) {
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    reducedMotion: true,
    initialThemeStorage: extra.initialThemeStorage || null,
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'clipboard',
      islandShape: 'notch',
      theme: extra.theme || 'dark',
      islandReducedMotion: true
    }
  })
  const present = await win.page.evaluate((sel) => Boolean(document.querySelector(sel)), PANEL_SEL)
  if (!present) {
    await clickIslandNav(win.page, 'clipboard')
    await settle(win.page, 220)
  }
  await win.page.evaluate(installClipProbeHelpers)
  return win
}

async function popupWindow(browser, baseUrl, fixtures, extra = {}) {
  const win = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'clipboard-popup',
    reducedMotion: true,
    initialThemeStorage: extra.initialThemeStorage || null,
    uiOverrides: { theme: extra.theme || 'dark', islandReducedMotion: true },
    settleMs: 140,
    afterSignalMs: 120
  })
  await win.page.evaluate(installClipProbeHelpers)
  return win
}

async function waitRows(page, scope, timeout = 4000) {
  try {
    await page.waitForFunction(
      ({ s, row }) => {
        const root = document.querySelector(s) || document.body
        return Array.from(root.querySelectorAll(row)).some((r) => r.getBoundingClientRect().height > 0)
      },
      { s: scope, row: ROW_SEL },
      { timeout }
    )
    return true
  } catch {
    return false
  }
}

/* ------------------------------------------------------------------ */
/* 探针主体                                                             */
/* ------------------------------------------------------------------ */

/** 灵动岛行的预览入口在行尾 ··· 里：悬停 → ··· → 预览 */
async function openPreviewFromRowMenu(page, row) {
  await row.hover({ timeout: 2000 })
  await row.locator('.clip-more-trigger').click({ timeout: 2000 })
  await page.locator('[data-dhl-part="clip-more-menu"] [data-menu-id="preview"]').click({ timeout: 2000 })
}

export async function runProbeClipboard(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const checks = []
  const errors = []
  const unhandledCommands = new Set()

  const record = (group, name, pass, info = {}) => {
    checks.push({ group, name, pass, ...info })
    return pass
  }

  /** 失败即截图 + 记问题（bar 截灵动岛区域，副窗截整窗）。 */
  const fail = async (page, kind, severity, id, title, detail) => {
    let clip = null
    if (kind === 'bar') clip = await getIslandClip(page).catch(() => null)
    const shot = await saveShot(page, ctx, `H_clip_${id}`, clip)
    issues.push(makeIssue('clipboard', severity, `clip-${id}`, title, detail, { shot }))
  }

  const collectRuntime = async (win, label) => {
    win.errors.forEach((e, i) => issues.push(makeIssue('clipboard', 'L2', `clip-${label}-err-${i}`, `${label} 运行时错误`, e)))
    for (const cmd of await win.readUnhandled()) unhandledCommands.add(`${label}:${cmd}`)
  }

  /* ==================== A：灵动岛剪贴板历史 ==================== */
  const islandHistoryJob = async () => {
    const win = await islandClipboardWindow(browser, baseUrl, fixtures)
    const { page } = win
    try {
      if (!(await waitRows(page, PANEL_SEL))) {
        await fail(page, 'bar', 'L1', 'A0-no-rows', '灵动岛剪贴板页没有渲染出任何历史行', `等待 ${PANEL_SEL} ${ROW_SEL} 超时（4s）；后续 A 组断言跳过`)
        return
      }
      await settle(page, 160)

      // A1 默认选中第 1 条
      let s = await readState(page, PANEL_SEL)
      const firstRow = s.rows[0]
      const a1ok = s.selected.length === 1 && firstRow?.selected === true
      if (!record('A', 'A1_default_selected', a1ok, { selected: s.selected.map((r) => r.index) })) {
        await fail(page, 'bar', 'L2', 'A1-default-select', '打开剪贴板后没有默认选中第 1 条记录', `应恰好 1 行 data-selected="true" 且为第 1 行；实际选中 ${s.selected.length} 行（data-index=${s.selected.map((r) => r.index).join(',') || '无'}），第 1 行 data-index=${firstRow?.index}`)
      }
      const parts = await page.evaluate(() => window.__clipProbe.rowParts('[data-dhl-part="clipboard-panel"]', 0))
      const primaryOk = Boolean(parts?.primary.present && parts.primary.visible)
      const timeHidden = !parts?.time.present || !parts.time.visible
      if (!record('A', 'A1_selected_primary_visible', primaryOk, { parts })) {
        await fail(page, 'bar', 'L2', 'A1-primary-hidden', '选中行的行尾主动作（复制/粘贴）没有显示', `.quiet-row-go ${JSON.stringify(parts?.primary)}`)
      }
      if (!record('A', 'A1_selected_time_hidden', timeHidden, { parts })) {
        await fail(page, 'bar', 'L3', 'A1-time-visible', '选中行的时间戳没有让位给主动作', `.quiet-row-time 应 opacity≈0 或 visibility:hidden，实际 ${JSON.stringify(parts?.time)}`)
      }

      // A2 无类型徽标 + 七种类型
      const badgeCount = await page.evaluate((p) => {
        const root = document.querySelector(p)
        return root ? root.querySelectorAll('.clip-badge, [data-dhl-part="badge"]').length : 0
      }, PANEL_SEL)
      if (!record('A', 'A2_no_badge', badgeCount === 0, { badgeCount })) {
        await fail(page, 'bar', 'L3', 'A2-badge', '历史行仍带类型小标签', `发现 ${badgeCount} 个 .clip-badge / [data-dhl-part="badge"]，改版要求按内容长相区分类型、不再贴标签`)
      }
      const kinds = new Set(s.rows.map((r) => r.kind))
      // 灵动岛改为滚动列表：全部行都在 DOM 里（rows() 含滚出可视区的行），一次读全类型
      const missingKinds = HISTORY_KINDS.filter((k) => !kinds.has(k))
      if (!record('A', 'A2_kinds', missingKinds.length === 0, { kinds: Array.from(kinds) })) {
        await fail(page, 'bar', 'L2', 'A2-kinds', '历史行缺少部分内容类型', `缺 data-clip-kind=${missingKinds.join('/')}；列表实际出现 ${Array.from(kinds).join(', ')}（fixtures 前 7 条依次为 color/otp/link/image/path/error/text）`)
      }

      // A10 滚动列表：无页码条、可滚到底再滚回、首屏 ≥ 5 行、底部 mask 渐隐
      const scrollInfo = await page.evaluate((p) => {
        const root = document.querySelector(p)
        const list = root?.querySelector('.clip-list')
        if (!root || !list) return { found: false }
        const st = getComputedStyle(list)
        const box = list.getBoundingClientRect()
        const rowEls = Array.from(list.querySelectorAll('[data-dhl-part="clipboard-item"]'))
        // 首屏可见行：整行落在列表滚动视口内（底缘允许压进 16px 渐隐区，渐隐区以下被裁切的不算）
        const firstScreen = rowEls.filter((r) => {
          const b = r.getBoundingClientRect()
          return b.height > 0 && b.top >= box.top - 0.5 && b.bottom <= box.bottom + 0.5
        }).length
        return {
          found: true,
          pagedStrips: root.querySelectorAll('.paged-strip').length,
          overflowY: st.overflowY,
          mask: st.maskImage && st.maskImage !== 'none' ? st.maskImage : st.webkitMaskImage || 'none',
          scrollHeight: list.scrollHeight,
          clientHeight: list.clientHeight,
          totalRows: rowEls.length,
          firstScreen
        }
      }, PANEL_SEL)
      if (!record('A', 'A10_list_found', scrollInfo.found, scrollInfo)) {
        await fail(page, 'bar', 'L1', 'A10-no-list', '剪贴板历史找不到滚动列表容器', `${PANEL_SEL} .clip-list 不存在`)
      } else {
        if (!record('A', 'A10_no_paged_strip', scrollInfo.pagedStrips === 0, { pagedStrips: scrollInfo.pagedStrips })) {
          await fail(page, 'bar', 'L2', 'A10-paged-strip', '剪贴板历史仍显示页码条', `面板内 .paged-strip ×${scrollInfo.pagedStrips}，改版要求滚动列表、不再分页`)
        }
        if (!record('A', 'A10_first_screen_rows', scrollInfo.firstScreen >= 5, { firstScreen: scrollInfo.firstScreen, totalRows: scrollInfo.totalRows })) {
          await fail(page, 'bar', 'L2', 'A10-few-rows', `剪贴板历史首屏只看得到 ${scrollInfo.firstScreen} 行`, `100% 缩放、合成数据 ${scrollInfo.totalRows} 条时首屏完整可见行应 ≥ 5；列表 clientHeight=${scrollInfo.clientHeight}`)
        }
        if (!record('A', 'A10_mask_gradient', /gradient/.test(scrollInfo.mask), { mask: scrollInfo.mask })) {
          await fail(page, 'bar', 'L3', 'A10-no-fade', '剪贴板历史列表底部没有渐隐', `.clip-list computed mask-image=${scrollInfo.mask}，应为 linear-gradient(#000 calc(100% - 16px), transparent)`)
        }
        const canScroll = scrollInfo.scrollHeight > scrollInfo.clientHeight
        if (!record('A', 'A10_overflows', canScroll, { scrollHeight: scrollInfo.scrollHeight, clientHeight: scrollInfo.clientHeight })) {
          await fail(page, 'bar', 'L2', 'A10-no-overflow', `${scrollInfo.totalRows} 条历史仍装在一屏里，列表不可滚动`, `scrollHeight=${scrollInfo.scrollHeight} ≤ clientHeight=${scrollInfo.clientHeight}（overflow-y=${scrollInfo.overflowY}）`)
        } else {
          // 真实滚轮滚到底，再滚回顶部
          const lb = await page.evaluate((p) => {
            const r = document.querySelector(p)?.querySelector('.clip-list')?.getBoundingClientRect()
            return r ? { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 140) } : null
          }, PANEL_SEL)
          await page.mouse.move(lb.x, lb.y)
          for (let i = 0; i < 6; i++) await page.mouse.wheel(0, 600)
          await settle(page, 200)
          const atBottom = await page.evaluate((p) => {
            const l = document.querySelector(p).querySelector('.clip-list')
            return { top: l.scrollTop, max: l.scrollHeight - l.clientHeight }
          }, PANEL_SEL)
          for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -600)
          await settle(page, 200)
          const backTop = await page.evaluate((p) => document.querySelector(p).querySelector('.clip-list').scrollTop, PANEL_SEL)
          const scrolledOk = atBottom.max > 0 && atBottom.top >= atBottom.max - 2 && backTop <= 1
          if (!record('A', 'A10_wheel_scroll_roundtrip', scrolledOk, { atBottom, backTop })) {
            await fail(page, 'bar', 'L1', 'A10-wheel-stuck', '剪贴板历史用滚轮滚不到底或滚不回顶部', `滚到底 scrollTop=${Math.round(atBottom.top)} / 最大 ${Math.round(atBottom.max)}；滚回后 scrollTop=${Math.round(backTop)}`)
          }
        }
      }

      // A11 搜索框里空格永远是输入字符（不开预览）；Tab 从搜索框走原生焦点序（到顶栏按钮），不切页
      {
        await focusSearch(page, PANEL_SEL)
        await page.keyboard.press('Space')
        await settle(page, 160)
        const typed = await page.evaluate(() => (document.activeElement instanceof HTMLInputElement ? document.activeElement.value : null))
        const sp = await readState(page, PANEL_SEL)
        if (!record('A', 'A11_space_types_in_search', typed === ' ' && !sp.preview.open, { typed, previewOpen: sp.preview.open })) {
          await fail(page, 'bar', 'L2', 'A11-space', '搜索框里按空格没有输入空格（被当成开关预览）', `输入框值「${typed ?? '非输入框'}」；预览 open=${sp.preview.open}`)
        }
        await focusSearch(page, PANEL_SEL)
        const tabBefore = sp.activeTab
        await page.keyboard.press('Tab')
        await settle(page, 160)
        const tabInfo = await page.evaluate((p) => {
          const root = document.querySelector(p)
          const ae = document.activeElement
          return {
            inPanel: Boolean(root && ae && root.contains(ae)),
            tag: ae ? `${ae.tagName.toLowerCase()}${ae.getAttribute('role') ? `[role=${ae.getAttribute('role')}]` : ''}` : 'none'
          }
        }, PANEL_SEL)
        const st = await readState(page, PANEL_SEL)
        const tabOk = tabInfo.inPanel && /^(button|a)/.test(tabInfo.tag) && st.activeTab === tabBefore
        if (!record('A', 'A11_tab_from_search_native', tabOk, { tabInfo, tabBefore, tabAfter: st.activeTab })) {
          await fail(page, 'bar', 'L2', 'A11-tab', '从搜索框按 Tab 没有把焦点移到顶栏按钮', `焦点 ${tabInfo.tag}（在面板内=${tabInfo.inPanel}）；页签 ${tabBefore} → ${st.activeTab}`)
        }
        s = await readState(page, PANEL_SEL)
      }

      // A3 ArrowDown（从搜索框按方向键，选中下移且焦点移进列表）
      const islandBefore = s.island
      const focused = await focusSearch(page, PANEL_SEL)
      if (!focused) {
        await fail(page, 'bar', 'L2', 'A3-no-search', '剪贴板页找不到可聚焦的搜索框', '键盘断言改为直接对 body 发送按键')
      }
      await page.keyboard.press('ArrowDown')
      await settle(page)
      const focusMoved = await page.evaluate(() => document.activeElement?.hasAttribute('data-quiet-focus-root') === true)
      if (!record('A', 'A3_focus_moves_to_list', focusMoved)) {
        await fail(page, 'bar', 'L2', 'A3-focus', '从搜索框按 ↓ 后焦点没有移进列表', '期望 document.activeElement 为 [data-quiet-focus-root] 列表容器')
      }
      s = await readState(page, PANEL_SEL)
      const second = s.rows[1]
      const a3ok = s.selected.length === 1 && second?.selected === true && Number(s.selected[0]?.index) > Number(firstRow?.index)
      if (!record('A', 'A3_arrow_down', a3ok, { selected: s.selected.map((r) => r.index) })) {
        await fail(page, 'bar', 'L2', 'A3-arrow', '按 ↓ 后选中没有移到第 2 条', `期望第 2 行（data-index=${second?.index}）选中；实际 ${s.selected.map((r) => r.index).join(',') || '无'}；焦点 ${s.focus}`)
      }

      // A4 Space 打开全覆盖详情页预览（盖住列表区域，列表自身几何全程不变）
      const listBefore = s.listRect
      await page.keyboard.press('Space')
      await settle(page, 240)
      s = await readState(page, PANEL_SEL)
      const sel4 = s.selected[0]
      const pv = s.preview
      const a4open = pv.open && pv.mode === 'overlay'
      if (!record('A', 'A4_space_opens_overlay', a4open, { preview: { ...pv, text: undefined } })) {
        await fail(page, 'bar', 'L1', 'A4-space-open', '焦点在列表时按空格没有打开全覆盖详情预览', `期望 [data-dhl-part="clip-preview"][data-preview-mode="overlay"][data-state="open"]；实际 ${JSON.stringify({ open: pv.open, mode: pv.mode, nodes: pv.nodes })}；焦点 ${s.focus}`)
      } else {
        if (!record('A', 'A4_preview_matches_row', previewMatchesRow(pv, sel4), { pv: [pv.id, pv.kind], row: [sel4?.id, sel4?.kind] })) {
          await fail(page, 'bar', 'L2', 'A4-preview-mismatch', '预览内容不是当前选中的那条', `预览 id=${pv.id} kind=${pv.kind}；选中行 id=${sel4?.id ?? '（行上无 data-clip-id）'} kind=${sel4?.kind}`)
        }
        if (!sel4?.id) {
          record('A', 'A4_row_has_clip_id', false)
          issues.push(makeIssue('clipboard', 'L4', 'clip-A4-no-row-id', '历史行没有 data-clip-id，只能按类型核对预览对象', '建议 ClipHistoryRow 根节点输出 data-clip-id={clipId}，便于精确比对预览 data-preview-id'))
        }
        const lr = s.listRect
        const listLocked = sameRect(listBefore, lr, 0.5)
        const placeOk = listLocked && Boolean(lr && Math.abs(pv.rect.left - lr.left) <= 1 && Math.abs(pv.rect.right - lr.right) <= 1)
        if (!record('A', 'A4_preview_covers_list', placeOk, { listBefore, list: lr, preview: pv.rect, listLocked })) {
          await fail(page, 'bar', 'L2', 'A4-preview-place', '全覆盖详情预览位置不对，或打开时改变了列表几何', `列表前 ${fmtRect(listBefore)}；列表后 ${fmtRect(lr)}；预览 ${fmtRect(pv.rect)}`)
        }
        const sizeOk = sameRect(islandBefore, s.island, 0.5)
        if (!record('A', 'A4_island_size_locked', sizeOk, { before: islandBefore, after: s.island })) {
          await fail(page, 'bar', 'L1', 'A4-island-resize', '打开预览时灵动岛外框尺寸跳变', `打开前 ${fmtRect(islandBefore)}；打开后 ${fmtRect(s.island)}（容差 0.5px）`)
        }

        const surface = await page.evaluate(() => {
          const alpha = (value) => {
            const m = String(value || '').match(/rgba?\([^)]*,\s*([0-9.]+)\s*\)$/i)
            return m ? Number(m[1]) : 1
          }
          const pane = document.querySelector('.quiet-pv-pane')
          const sheet = document.querySelector('[data-dhl-part="clip-preview"].quiet-pv')
          const paneBg = pane ? getComputedStyle(pane).backgroundColor : ''
          const sheetBg = sheet ? getComputedStyle(sheet).backgroundColor : ''
          return { paneBg, sheetBg, paneAlpha: alpha(paneBg), sheetAlpha: alpha(sheetBg), opaque: alpha(paneBg) >= 0.99 && alpha(sheetBg) >= 0.99 }
        })
        if (!record('A', 'A4_preview_surface_opaque', surface.opaque, surface)) {
          await fail(page, 'bar', 'L1', 'A4-transparent-preview', '预览表面透明，底层列表会透出', `pane=${surface.paneBg} sheet=${surface.sheetBg}`)
        }

        // A8 预览打开态溢出审计
        const audit = await page.evaluate(() =>
          window.__clipProbe.auditOverflow(
            [
              { name: '列表', sel: '@list', scope: '[data-dhl-part="clipboard-panel"]' },
              { name: '预览', sel: '[data-dhl-part="clip-preview"][data-state="open"]' }
            ],
            '.island'
          )
        )
        record('A', 'A8_overflow', audit.spill.length + audit.escape.length + audit.hardCut.length === 0, { audit })
        if (audit.spill.length > 0) {
          await fail(page, 'bar', 'L2', 'A8-spill', `预览打开时有文字横向溢出所在区域（${audit.spill.length} 处）`, audit.spill.slice(0, 6).join('；'))
        }
        if (audit.escape.length > 0) {
          await fail(page, 'bar', 'L2', 'A8-escape', `预览打开时有元素越出灵动岛外框（${audit.escape.length} 处）`, audit.escape.slice(0, 6).join('；'))
        }
        if (audit.hardCut.length > 0) {
          await fail(page, 'bar', 'L3', 'A8-hardcut', `预览打开时有文字被硬切、没有省略号（${audit.hardCut.length} 处）`, audit.hardCut.slice(0, 6).join('；'))
        }

        // A5 ArrowDown 预览跟随
        const prev = pv
        await page.keyboard.press('ArrowDown')
        await settle(page)
        s = await readState(page, PANEL_SEL)
        const follow = s.preview.open && (s.preview.id !== prev.id || s.preview.kind !== prev.kind) && previewMatchesRow(s.preview, s.selected[0])
        if (!record('A', 'A5_preview_follows', follow, { before: [prev.id, prev.kind], after: [s.preview.id, s.preview.kind] })) {
          await fail(page, 'bar', 'L2', 'A5-follow', '预览打开时按 ↓，预览内容没有跟着换', `之前 ${prev.id}/${prev.kind}；之后 ${s.preview.open ? `${s.preview.id}/${s.preview.kind}` : '预览已关闭'}；选中行 ${s.selected[0]?.id ?? '-'}/${s.selected[0]?.kind}`)
        }

        // A6 Space 关闭 → Space 打开 → Esc 关闭且面板仍在
        await page.keyboard.press('Space')
        await settle(page, 220)
        s = await readState(page, PANEL_SEL)
        if (!record('A', 'A6_space_closes', !s.preview.open)) {
          await fail(page, 'bar', 'L2', 'A6-space-close', '再按空格没有收起预览', `预览仍为 open（${s.preview.id}/${s.preview.kind}）；焦点 ${s.focus}`)
        }
        await page.keyboard.press('Space')
        await settle(page, 220)
        const reopened = (await readState(page, PANEL_SEL)).preview.open
        await page.keyboard.press('Escape')
        await settle(page, 260)
        s = await readState(page, PANEL_SEL)
        const escOk = reopened && !s.preview.open && s.panelVisible
        if (!record('A', 'A6_escape_closes_preview_first', escOk, { reopened, previewOpen: s.preview.open, panel: s.panelVisible })) {
          await fail(page, 'bar', s.panelVisible ? 'L2' : 'L1', 'A6-esc', s.panelVisible ? '按 Esc 没有先收起预览' : '按 Esc 直接关掉了剪贴板面板（应先只关预览）', `重新打开预览=${reopened}；Esc 后预览 open=${s.preview.open}；剪贴板面板可见=${s.panelVisible}`)
        }

        // A6b 退出帧点击盾：淡出期间命中仍留在 pane，不得穿透到底层行
        await page.keyboard.press('Space')
        await settle(page, 120)
        const exitShield = await page.evaluate(async () => {
          const close = document.querySelector('.quiet-pv-back, .quiet-pv-close')
          if (!(close instanceof HTMLElement)) return { found: false }
          close.click()
          await new Promise((resolve) => requestAnimationFrame(() => resolve()))
          const pane = document.querySelector('.quiet-pv-pane[data-leaving="true"]')
          if (!pane) return { found: false, leaving: false }
          const r = pane.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + Math.min(12, r.width / 2), r.top + Math.max(12, r.height / 2))
          return {
            found: true,
            leaving: true,
            pointerEvents: getComputedStyle(pane).pointerEvents,
            inert: pane.inert,
            hitInsidePane: Boolean(hit && pane.contains(hit)),
            hitBottomRow: Boolean(hit && hit.closest('[data-dhl-part="clipboard-item"]'))
          }
        })
        const shieldOk = exitShield.found && exitShield.pointerEvents !== 'none' && exitShield.inert === false && exitShield.hitInsidePane && !exitShield.hitBottomRow
        if (!record('A', 'A6b_exit_frame_click_shield', shieldOk, exitShield)) {
          await fail(page, 'bar', 'L1', 'A6b-exit-through', '预览退出淡出期间点击穿透到底层列表行', JSON.stringify(exitShield))
        }
        await settle(page, 260)
      }

      if (!s.panelVisible) {
        await page.evaluate(() => window.__TAURI_MOCK__?.setUiState({ islandExpanded: true, islandPage: 'clipboard' }))
        await settle(page, 260)
      }

      // A7 悬停第 3 行点预览钮
      const row3 = page.locator(`${PANEL_SEL} ${ROW_SEL}`).nth(2)
      try {
        await row3.hover({ timeout: 2000 })
        await settle(page, 120)
        await openPreviewFromRowMenu(page, row3)
        await settle(page, 240)
        s = await readState(page, PANEL_SEL)
        const pressed = await row3.getAttribute('data-preview-open')
        const target = s.rows[2]
        const a7open = s.preview.open && pressed === 'true' && previewMatchesRow(s.preview, target)
        if (!record('A', 'A7_preview_button_opens', a7open, { pressed, preview: [s.preview.id, s.preview.kind], row: [target?.id, target?.kind] })) {
          await fail(page, 'bar', 'L2', 'A7-btn-open', '点第 3 行 ··· 里的「预览」没有打开它的预览', `data-preview-open=${pressed}；预览 ${s.preview.open ? `${s.preview.id}/${s.preview.kind}` : '未打开'}；第 3 行 ${target?.id ?? '-'}/${target?.kind}`)
        }
        await page.locator(`${PANEL_SEL} .quiet-pv-back, ${PANEL_SEL} .quiet-pv-close`).first().click({ timeout: 2000 })
        await settle(page, 240)
        s = await readState(page, PANEL_SEL)
        const pressedAfter = await row3.getAttribute('data-preview-open')
        if (!record('A', 'A7_preview_button_closes', !s.preview.open && pressedAfter !== 'true', { pressedAfter })) {
          await fail(page, 'bar', 'L2', 'A7-btn-close', '点击抽屉关闭按钮没有收起预览', `data-preview-open=${pressedAfter}；预览 open=${s.preview.open}`)
        }
      } catch (err) {
        record('A', 'A7_preview_button', false, { err: String(err?.message || err) })
        await fail(page, 'bar', 'L2', 'A7-btn-missing', '第 3 行悬停后无法从 ··· 打开预览', `行 ··· 或菜单项「预览」不可点：${String(err?.message || err).split('\n')[0]}`)
      }

      // A12 全覆盖预览打开时在预览区内右键：不得穿透到底层列表弹出残留行菜单
      try {
        await focusList(page, PANEL_SEL)
        if (!(await readState(page, PANEL_SEL)).preview.open) {
          await page.keyboard.press('Space')
          await settle(page, 240)
        }
        const pane = page.locator(`${PANEL_SEL} .quiet-pv-pane[data-state="open"]`).first()
        // 派发右键事件（避免触发无头浏览器原生菜单吞掉后续 Escape），确认不穿透到底层列表弹出残留菜单
        await pane.evaluate((el) => {
          const r = el.getBoundingClientRect()
          el.dispatchEvent(new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: r.left + Math.min(80, r.width / 2),
            clientY: r.top + Math.min(80, r.height / 2)
          }))
        })
        await settle(page, 160)
        await focusList(page, PANEL_SEL)
        await page.keyboard.press('Escape')
        await settle(page, 320)
        const ghost = await page.evaluate(() => document.querySelectorAll('[data-dhl-part="clip-more-menu"]').length)
        const stA12 = await readState(page, PANEL_SEL)
        if (!record('A', 'A12_no_ghost_row_menu', ghost === 0 && !stA12.preview.open, { ghost, previewOpen: stA12.preview.open })) {
          await fail(page, 'bar', 'L2', 'A12-ghost-menu', '预览中右键、关闭预览后凭空弹出了行菜单', `关闭预览后 [data-dhl-part="clip-more-menu"] 数量 ${ghost}；预览 open=${stA12.preview.open}`)
        }
      } catch (err) {
        record('A', 'A12_no_ghost_row_menu', false, { err: String(err?.message || err) })
      } finally {
        if ((await readState(page, PANEL_SEL)).preview.open) {
          await page.keyboard.press('Escape')
          await settle(page, 280)
        }
      }

      // A13 列表聚焦时输入数字：落进搜索框，不触发灵动岛 1–9 切页
      // A15 列表聚焦时按 /：聚焦搜索框（不输入字符）
      // A14 焦点在分栏预览内按钮上按 Esc：预览关闭、焦点还给列表、之后键盘仍可用
      try {
        await focusSearch(page, PANEL_SEL)
        await page.keyboard.press('ArrowDown')
        await settle(page, 120)
        await focusList(page, PANEL_SEL)
        await page.keyboard.press('6')
        await settle(page, 220)
        const d = await page.evaluate((p) => {
          const root = document.querySelector(p)
          const ae = document.activeElement
          return { panel: Boolean(root && root.offsetParent !== null), value: ae instanceof HTMLInputElement ? ae.value : null }
        }, PANEL_SEL)
        if (!record('A', 'A13_digit_from_list_types', d.panel && d.value === '6', d)) {
          await fail(page, 'bar', 'L1', 'A13-digit', '列表聚焦时输入数字把灵动岛切到了别的页面（或没输入到搜索框）', `剪贴板面板仍在=${d.panel}；搜索框值「${d.value ?? '焦点不在输入框'}」`)
        }
        if (!d.panel) {
          await page.evaluate(() => window.__TAURI_MOCK__?.setUiState({ islandExpanded: true, islandPage: 'clipboard' }))
          await settle(page, 260)
        }
        await focusSearch(page, PANEL_SEL)
        await settle(page, 200)

        await focusList(page, PANEL_SEL)
        await page.keyboard.press('/')
        await settle(page, 120)
        const sl = await page.evaluate(() => {
          const ae = document.activeElement
          return { inInput: ae instanceof HTMLInputElement, value: ae instanceof HTMLInputElement ? ae.value : null }
        })
        if (!record('A', 'A15_slash_focuses_search', sl.inInput && sl.value === '', sl)) {
          await fail(page, 'bar', 'L3', 'A15-slash', '列表聚焦时按 / 没有聚焦搜索框', `焦点在输入框=${sl.inInput}；值「${sl.value ?? '-'}」`)
        }

        await focusList(page, PANEL_SEL)
        await page.keyboard.press('Space')
        await settle(page, 260)
        const focusedBtn = await page.evaluate(() => {
          const b = document.querySelector('[data-dhl-part="clip-preview"][data-state="open"] button')
          if (!b) return false
          b.focus()
          return document.activeElement === b
        })
        await page.keyboard.press('Escape')
        await settle(page, 320)
        const after = await page.evaluate((p) => {
          const root = document.querySelector(p)
          const ae = document.activeElement
          return {
            inPanel: Boolean(root && ae && root.contains(ae)),
            onList: Boolean(ae && ae.hasAttribute('data-quiet-focus-root')),
            previewOpen: Boolean(document.querySelector('[data-dhl-part="clip-preview"][data-state="open"]'))
          }
        }, PANEL_SEL)
        const before14 = (await readState(page, PANEL_SEL)).selected[0]?.index
        await page.keyboard.press('ArrowDown')
        await settle(page, 160)
        const after14 = (await readState(page, PANEL_SEL)).selected[0]?.index
        const ok14 = focusedBtn && !after.previewOpen && after.onList && Number(after14) !== Number(before14)
        if (!record('A', 'A14_escape_from_preview_button_refocuses_list', ok14, { focusedBtn, ...after, before14, after14 })) {
          await fail(page, 'bar', 'L1', 'A14-esc-focus', '在预览内按钮上按 Esc 关预览后焦点丢失、键盘失联', `聚焦到预览按钮=${focusedBtn}；Esc 后预览 open=${after.previewOpen}；焦点在列表=${after.onList}（在面板内=${after.inPanel}）；按 ↓ 选中 ${before14} → ${after14}`)
        }
      } catch (err) {
        record('A', 'A13_A15_A14', false, { err: String(err?.message || err) })
        await fail(page, 'bar', 'L2', 'A13-err', '列表焦点键位回归检查无法执行', String(err?.message || err).split('\n')[0])
      }

      // A9 色值行预览的 HEX / RGB / HSL 复制钮
      const colorPos = (await readState(page, PANEL_SEL)).rows.findIndex((r) => r.kind === 'color')
      if (colorPos < 0) {
        record('A', 'A9_color_copy_buttons', false)
        await fail(page, 'bar', 'L2', 'A9-no-color-row', '列表里找不到色值行，无法核对色值复制按钮', 'data-clip-kind="color" 行不存在')
      } else {
        try {
          if ((await readState(page, PANEL_SEL)).preview.open) {
            await page.keyboard.press('Escape')
            await settle(page, 200)
          }
          const crow = page.locator(`${PANEL_SEL} ${ROW_SEL}`).nth(colorPos)
          await openPreviewFromRowMenu(page, crow)
          await settle(page, 240)
          s = await readState(page, PANEL_SEL)
          const labels = (s.preview.buttons || []).map((b) => b.label)
          const need = ['复制 HEX', '复制 RGB', '复制 HSL']
          const missing = need.filter((n) => !labels.some((l) => l.includes(n)))
          if (!record('A', 'A9_color_copy_buttons', s.preview.open && missing.length === 0, { labels })) {
            await fail(page, 'bar', 'L2', 'A9-color-buttons', '色值预览缺少 HEX / RGB / HSL 复制按钮', `预览 open=${s.preview.open} kind=${s.preview.kind}；缺 ${missing.join('、') || '无'}；现有按钮 aria-label：${labels.filter(Boolean).join(' | ') || '无'}`)
          }
        } catch (err) {
          record('A', 'A9_color_copy_buttons', false, { err: String(err?.message || err) })
          await fail(page, 'bar', 'L2', 'A9-color-open', '无法打开色值行的预览', String(err?.message || err).split('\n')[0])
        }
      }

      await collectRuntime(win, 'bar-clipboard')
    } finally {
      await win.context.close()
    }
  }

  /* ==================== B：短语页 ==================== */
  const snippetsJob = async () => {
    const win = await islandClipboardWindow(browser, baseUrl, fixtures)
    const { page } = win
    try {
      await waitRows(page, PANEL_SEL)
      const clicked = await page.evaluate((p) => {
        const root = document.querySelector(p)
        const tab = root && Array.from(root.querySelectorAll('[role="tab"], button')).find((b) => /^短语/.test((b.textContent || '').trim()))
        if (tab) { tab.click(); return true }
        return false
      }, PANEL_SEL)
      if (!clicked) {
        await focusList(page, PANEL_SEL)
        await page.keyboard.press('Tab')
      }
      await settle(page, 260)
      await waitRows(page, PANEL_SEL, 2500)

      // 滚动列表：全部行都在 DOM，分组标题 / 账号行一次读全；再把账号行滚进可视区，后续悬停点预览
      const seenTitles = { 短语: false, 账号: false }
      const titles = await page.evaluate((p) => window.__clipProbe.sectionTitles(p, ['短语', '账号']), PANEL_SEL)
      seenTitles.短语 = titles.短语
      seenTitles.账号 = titles.账号
      const accountPos = (await readState(page, PANEL_SEL)).rows.findIndex((r) => r.kind === 'account')
      const snippetPaged = await page.evaluate((p) => document.querySelector(p)?.querySelectorAll('.paged-strip').length ?? 0, PANEL_SEL)
      if (!record('B', 'B_no_paged_strip', snippetPaged === 0, { snippetPaged })) {
        await fail(page, 'bar', 'L2', 'B-paged-strip', '短语页仍显示页码条', `面板内 .paged-strip ×${snippetPaged}`)
      }
      const snippetMask = await page.evaluate((p) => {
        const l = document.querySelector(p)?.querySelector('.clip-list')
        if (!l) return 'none'
        const st = getComputedStyle(l)
        return st.maskImage && st.maskImage !== 'none' ? st.maskImage : st.webkitMaskImage || 'none'
      }, PANEL_SEL)
      if (!record('B', 'B_mask_gradient', /gradient/.test(snippetMask), { snippetMask })) {
        await fail(page, 'bar', 'L3', 'B-no-fade', '短语列表底部没有渐隐', `.clip-list computed mask-image=${snippetMask}`)
      }
      const st0 = await readState(page, PANEL_SEL)
      record('B', 'B_tab_switched', /短语/.test(st0.activeTab) || st0.rows.some((r) => r.kind === 'phrase' || r.kind === 'account'), { activeTab: st0.activeTab })
      if (!record('B', 'B_section_titles', !seenTitles.短语 && seenTitles.账号, { seenTitles })) {
        await fail(page, 'bar', 'L3', 'B-sections', '短语页不应再显示多余的「短语」小字，但仍须保留「账号」分组标题', `短语=${seenTitles.短语}，账号=${seenTitles.账号}；当前页签 ${st0.activeTab || '未知'}`)
      }
      if (accountPos < 0) {
        record('B', 'B_account_row', false)
        await fail(page, 'bar', 'L2', 'B-no-account', '短语页找不到账号行', `[data-clip-kind="account"] 不存在（fixtures 有 3 条 credential 短语）；当前行类型：${Array.from(new Set(st0.rows.map((r) => r.kind))).join(', ')}`)
      } else {
        const parts = await page.evaluate((pos) => window.__clipProbe.rowParts('[data-dhl-part="clipboard-panel"]', pos), accountPos)
        const labels = parts?.buttons || []
        const hasAcc = labels.some((l) => l.startsWith('复制账号'))
        const hasPwd = labels.some((l) => l.startsWith('复制密码'))
        if (!record('B', 'B_account_buttons', hasAcc && hasPwd, { labels })) {
          await fail(page, 'bar', 'L2', 'B-account-buttons', '账号行缺少「复制账号 / 复制密码」按钮', `复制账号=${hasAcc}，复制密码=${hasPwd}；行内按钮：${labels.join(' | ') || '无'}`)
        }
        try {
          const arow = page.locator(`${PANEL_SEL} ${ROW_SEL}`).nth(accountPos)
          await openPreviewFromRowMenu(page, arow)
          await settle(page, 260)
          const s = await readState(page, PANEL_SEL)
          const revealCalls = await page.evaluate(() => window.__TAURI_MOCK__?.getInvokeCount('reveal_snippet_password') ?? 0)
          const leaked = s.preview.open && s.preview.text.includes(MOCK_PASSWORD_MARK)
          const hasEye = (s.preview.buttons || []).some((b) => b.label.startsWith('显示密码'))
          record('B', 'B_account_preview_open', s.preview.open, { kind: s.preview.kind })
          if (!s.preview.open) {
            await fail(page, 'bar', 'L2', 'B-account-preview', '点账号行的预览按钮没有打开预览', `预览节点 ${s.preview.nodes} 个，均非 open`)
          } else {
            if (!record('B', 'B_password_hidden', !leaked, { revealCalls })) {
              await fail(page, 'bar', 'L1', 'B-password-leak', '账号预览一打开就显示了密码明文', `预览文本包含 mock 密码「${MOCK_PASSWORD_MARK}…」`)
            }
            if (!record('B', 'B_show_password_button', hasEye, { buttons: s.preview.buttons })) {
              await fail(page, 'bar', 'L2', 'B-no-eye', '账号预览缺少「显示密码」按钮', `预览按钮 aria-label：${(s.preview.buttons || []).map((b) => b.label).filter(Boolean).join(' | ') || '无'}`)
            }
            if (!record('B', 'B_no_eager_reveal', revealCalls === 0, { revealCalls })) {
              issues.push(makeIssue('clipboard', 'L3', 'clip-B-eager-reveal', '账号预览未点「显示密码」就向后端读取了密码', `reveal_snippet_password 被调用 ${revealCalls} 次`))
            }
          }
        } catch (err) {
          record('B', 'B_account_preview_open', false, { err: String(err?.message || err) })
          await fail(page, 'bar', 'L2', 'B-account-preview-btn', '账号行悬停后找不到可点击的预览按钮', String(err?.message || err).split('\n')[0])
        }
      }
      await collectRuntime(win, 'bar-snippets')
    } finally {
      await win.context.close()
    }
  }

  /* ==================== C：空状态 ==================== */
  const emptyJob = async () => {
    const emptyFixtures = {
      ...fixtures,
      clipboardEntries: [],
      clipboardStatus: { ...(fixtures.clipboardStatus || {}), count: 0 }
    }
    const win = await islandClipboardWindow(browser, baseUrl, emptyFixtures)
    const { page } = win
    try {
      try {
        await page.waitForSelector(`${PANEL_SEL} [data-dhl-part="clip-empty"]`, { timeout: 3000 })
      } catch {
        // 下面逐项记录
      }
      const info = await page.evaluate((p) => {
        const root = document.querySelector(p)
        if (!root) return { panel: false }
        const empty = root.querySelector('[data-dhl-part="clip-empty"]')
        const extras = []
        if (root.querySelector('[aria-label="筛选记录"]')) extras.push('筛选记录')
        const batch = Array.from(root.querySelectorAll('button')).filter((b) => /批量/.test(`${b.getAttribute('aria-label') || ''}${b.textContent || ''}`))
        if (batch.length) extras.push(`批量 ×${batch.length}`)
        return {
          panel: true,
          empty: Boolean(empty),
          text: empty ? (empty.innerText || '').replace(/\s+/g, ' ').trim() : '',
          goSnippets: Boolean(empty?.querySelector('button[data-clip-action="go-snippets"]')),
          extras,
          rows: root.querySelectorAll('[data-dhl-part="clipboard-item"]').length
        }
      }, PANEL_SEL)
      const emptyOk = info.empty && info.text.includes('还没有剪贴板记录') && info.goSnippets
      if (!record('C', 'C_empty_state', emptyOk, info)) {
        await fail(page, 'bar', 'L2', 'C-empty', '剪贴板为空时没有显示新的空状态', `clip-empty=${info.empty}；文案「${info.text || '无'}」；去看短语按钮=${info.goSnippets}；面板存在=${info.panel}`)
      }
      if (!record('C', 'C_no_extra_controls', (info.extras || []).length === 0, { extras: info.extras })) {
        await fail(page, 'bar', 'L3', 'C-extras', '空剪贴板时仍显示筛选 / 批量等用不上的控件', `多余控件：${info.extras.join('、')}`)
      }
      // C2 历史为空时「暂停记录」入口仍在（顶栏 ···），且菜单里只有它
      try {
        await page.click(`${PANEL_SEL} button[data-dhl-part="clip-more"]`, { timeout: 2000 })
        await settle(page, 200)
        const menu = await page.evaluate(() => {
          const m = document.querySelector('[data-dhl-part="clip-more-menu"]')
          return m ? Array.from(m.querySelectorAll('[role^="menuitem"]')).map((el) => (el.textContent || '').trim()) : null
        })
        const pauseOk = Array.isArray(menu) && menu.some((t) => t.includes('暂停记录')) && !menu.some((t) => /批量|清空|只看收藏/.test(t))
        if (!record('C', 'C2_pause_entry_when_empty', pauseOk, { menu })) {
          await fail(page, 'bar', 'L1', 'C2-pause', '历史为空时找不到「暂停记录」入口', `顶栏 ··· 菜单项：${menu ? menu.join(' | ') : '菜单未打开'}`)
        }
        await page.keyboard.press('Escape')
        await settle(page, 160)
      } catch (err) {
        record('C', 'C2_pause_entry_when_empty', false, { err: String(err?.message || err) })
        await fail(page, 'bar', 'L1', 'C2-pause-missing', '历史为空时顶栏没有 ··· 按钮（暂停记录入口丢失）', String(err?.message || err).split('\n')[0])
      }
      if (info.goSnippets) {
        await page.click(`${PANEL_SEL} [data-dhl-part="clip-empty"] button[data-clip-action="go-snippets"]`, { timeout: 2000 }).catch(() => {})
        await settle(page, 260)
        await waitRows(page, PANEL_SEL, 2000)
        const st = await readState(page, PANEL_SEL)
        const switched = /短语/.test(st.activeTab) || st.rows.some((r) => r.kind === 'phrase' || r.kind === 'account')
        if (!record('C', 'C_go_snippets', switched, { activeTab: st.activeTab })) {
          await fail(page, 'bar', 'L2', 'C-go-snippets', '点「去看短语」没有切到短语页', `当前页签「${st.activeTab || '未知'}」；行类型 ${Array.from(new Set(st.rows.map((r) => r.kind))).join(', ') || '无'}`)
        }
      }
      await collectRuntime(win, 'bar-empty')
    } finally {
      await win.context.close()
    }
  }

  /* ==================== D：Win+V 副窗 ==================== */
  const popupJob = async () => {
    const win = await popupWindow(browser, baseUrl, fixtures)
    const { page } = win
    try {
      if (!(await waitRows(page, POPUP_SEL))) {
        await fail(page, 'popup', 'L1', 'D0-no-rows', 'Win+V 副窗没有渲染出任何历史行', `等待 ${ROW_SEL} 超时（4s）；后续 D 组断言跳过`)
        return
      }
      await settle(page, 160)
      let s = await readState(page, POPUP_SEL)
      if (!record('D', 'D1_default_selected', s.selected.length === 1 && s.rows[0]?.selected === true, { selected: s.selected.map((r) => r.index) })) {
        await fail(page, 'popup', 'L2', 'D1-default-select', 'Win+V 打开后没有默认选中第 1 条', `选中 ${s.selected.length} 行（data-index=${s.selected.map((r) => r.index).join(',') || '无'}）`)
      }
      await focusList(page, POPUP_SEL)
      await page.keyboard.press('Space')
      await settle(page, 260)
      s = await readState(page, POPUP_SEL)
      const pv = s.preview
      const overlayOk = pv.open && pv.mode === 'overlay'
      if (!record('D', 'D2_space_opens_overlay', overlayOk, { mode: pv.mode })) {
        await fail(page, 'popup', 'L1', 'D2-space-open', 'Win+V 焦点在列表时按空格没有打开覆盖式预览', `期望 data-preview-mode="overlay" data-state="open"；实际 ${JSON.stringify({ open: pv.open, mode: pv.mode, nodes: pv.nodes })}；焦点 ${s.focus}`)
      } else {
        const target = s.listRect || s.layoutRect
        const cover = coverRatio(pv.rect, target)
        const edgesOk = target && ['left', 'top', 'right', 'bottom'].every((k) => Math.abs(pv.rect[k] - target[k]) <= 8)
        if (!record('D', 'D2_overlay_covers_list', cover >= 0.9 && edgesOk, { cover, list: target, preview: pv.rect })) {
          await fail(page, 'popup', 'L2', 'D2-cover', 'Win+V 覆盖式预览没有盖住列表区', `覆盖率 ${(cover * 100).toFixed(1)}%；列表 ${fmtRect(target)}；预览 ${fmtRect(pv.rect)}（各边容差 8px）`)
        }
        if (!record('D', 'D2_matches_row', previewMatchesRow(pv, s.selected[0]), { pv: [pv.id, pv.kind], row: [s.selected[0]?.id, s.selected[0]?.kind] })) {
          await fail(page, 'popup', 'L2', 'D2-mismatch', 'Win+V 预览内容不是当前选中的那条', `预览 ${pv.id}/${pv.kind}；选中行 ${s.selected[0]?.id ?? '-'}/${s.selected[0]?.kind}`)
        }
        const hasBack = (pv.buttons || []).some((b) => /返回/.test(b.label) || /返回/.test(b.text))
        if (!record('D', 'D2_back_button', hasBack)) {
          await fail(page, 'popup', 'L3', 'D2-back', 'Win+V 覆盖式预览缺少「返回」按钮', `预览内按钮：${(pv.buttons || []).map((b) => b.label || b.text).join(' | ') || '无'}`)
        }

        const audit = await page.evaluate(() =>
          window.__clipProbe.auditOverflow(
            [{ name: '预览', sel: '[data-dhl-part="clip-preview"][data-state="open"]' }],
            '[data-dhl-part="clipboard-popup-shell"]'
          )
        )
        record('D', 'D2_overflow', audit.spill.length + audit.escape.length + audit.hardCut.length === 0, { audit })
        if (audit.spill.length + audit.escape.length > 0) {
          await fail(page, 'popup', 'L2', 'D2-overflow', `Win+V 预览内有文字或元素越界（${audit.spill.length + audit.escape.length} 处）`, [...audit.spill, ...audit.escape].slice(0, 6).join('；'))
        }
        if (audit.hardCut.length > 0) {
          await fail(page, 'popup', 'L3', 'D2-hardcut', `Win+V 预览内有文字被硬切（${audit.hardCut.length} 处）`, audit.hardCut.slice(0, 6).join('；'))
        }

        await page.keyboard.press('ArrowDown')
        await settle(page)
        const s2 = await readState(page, POPUP_SEL)
        const follow = s2.preview.open && (s2.preview.id !== pv.id || s2.preview.kind !== pv.kind)
        if (!record('D', 'D3_arrow_follows', follow, { before: [pv.id, pv.kind], after: [s2.preview.id, s2.preview.kind] })) {
          await fail(page, 'popup', 'L2', 'D3-follow', 'Win+V 预览打开时按 ↓，预览内容没有跟着换', `之前 ${pv.id}/${pv.kind}；之后 ${s2.preview.open ? `${s2.preview.id}/${s2.preview.kind}` : '预览已关闭'}`)
        }

        const hideBefore = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
        await page.keyboard.press('Escape')
        await settle(page, 240)
        const s3 = await readState(page, POPUP_SEL)
        const hideAfterFirst = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
        const firstEscOk = !s3.preview.open && hideAfterFirst === hideBefore
        if (!record('D', 'D4_first_escape_closes_preview_only', firstEscOk, { previewOpen: s3.preview.open, hideBefore, hideAfterFirst })) {
          await fail(page, 'popup', hideAfterFirst > hideBefore ? 'L1' : 'L2', 'D4-esc1', hideAfterFirst > hideBefore ? 'Win+V 预览打开时按 Esc 直接关掉了整个窗口' : 'Win+V 预览打开时按 Esc 没有收起预览', `预览 open=${s3.preview.open}；hide_clipboard_popup 调用 ${hideBefore} → ${hideAfterFirst}`)
        }
      }

      // Tab 在 历史 / 短语 间切换（在第二次 Esc 之前测，避免窗口已被宿主隐藏）
      await focusList(page, POPUP_SEL)
      const tabBefore = (await readState(page, POPUP_SEL)).activeTab
      await page.keyboard.press('Tab')
      await settle(page, 220)
      const tab1 = (await readState(page, POPUP_SEL)).activeTab
      await page.keyboard.press('Tab')
      await settle(page, 220)
      const tab2 = (await readState(page, POPUP_SEL)).activeTab
      const tabOk = /历史/.test(tabBefore) && /短语/.test(tab1) && /历史/.test(tab2)
      if (!record('D', 'D5_tab_switch', tabOk, { tabBefore, tab1, tab2 })) {
        await fail(page, 'popup', 'L2', 'D5-tab', 'Win+V 里按 Tab 没有在「历史 / 短语」之间来回切换', `页签：${tabBefore || '?'} → ${tab1 || '?'} → ${tab2 || '?'}`)
      }

      // D6 用鼠标点预览「返回」后键盘不失联；焦点被移到 body 后 Esc 仍能关窗
      try {
        await focusList(page, POPUP_SEL)
        await page.keyboard.press('Space')
        await settle(page, 260)
        const back = page.locator(`${POPUP_SEL} [data-dhl-part="clip-preview"] button`, { hasText: '返回' }).first()
        await back.click({ timeout: 2000 })
        await settle(page, 320)
        const focusInRoot = await page.evaluate((sel) => {
          const root = document.querySelector(sel)
          return Boolean(root && document.activeElement && root.contains(document.activeElement))
        }, POPUP_SEL)
        const beforeIdx = (await readState(page, POPUP_SEL)).selected[0]?.index
        await page.keyboard.press('ArrowDown')
        await settle(page, 160)
        const afterIdx = (await readState(page, POPUP_SEL)).selected[0]?.index
        const keysAlive = focusInRoot && Number(afterIdx) > Number(beforeIdx)
        if (!record('D', 'D6_keyboard_after_back', keysAlive, { focusInRoot, beforeIdx, afterIdx })) {
          await fail(page, 'popup', 'L1', 'D6-back-focus', 'Win+V 点「返回」收起预览后键盘失灵', `焦点仍在窗口内=${focusInRoot}；按 ↓ 选中 ${beforeIdx} → ${afterIdx}`)
        }
        const hideB = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
        await page.evaluate(() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
        })
        await page.keyboard.press('Escape')
        await settle(page, 200)
        const hideA = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
        if (!record('D', 'D6_escape_from_body_hides', hideA > hideB, { hideB, hideA })) {
          await fail(page, 'popup', 'L1', 'D6-esc-body', 'Win+V 焦点落到窗口外层后按 Esc 关不掉窗口', `hide_clipboard_popup 调用 ${hideB} → ${hideA}`)
        }
      } catch (err) {
        record('D', 'D6_keyboard_after_back', false, { err: String(err?.message || err) })
        await fail(page, 'popup', 'L2', 'D6-err', 'Win+V「返回」键盘回归检查无法执行', String(err?.message || err).split('\n')[0])
      }

      const hideBefore2 = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
      await focusSearch(page, POPUP_SEL)
      await page.keyboard.press('Escape')
      await settle(page, 200)
      const hideAfter2 = await page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('hide_clipboard_popup'))
      if (!record('D', 'D4_second_escape_hides_window', hideAfter2 > hideBefore2, { hideBefore2, hideAfter2 })) {
        await fail(page, 'popup', 'L2', 'D4-esc2', '预览已关时再按 Esc 没有关闭 Win+V 窗口', `hide_clipboard_popup 调用 ${hideBefore2} → ${hideAfter2}`)
      }
      await collectRuntime(win, 'clipboard-popup')
    } finally {
      await win.context.close()
    }
  }

  /* ==================== E：全主题对比度（预览打开态） ==================== */
  const themes = loadAllRepresentativeThemes()
  const contrastSrc = clipContrastHelpers.toString()
  const contrastRegions = [
    { name: '列表行', sel: '[data-dhl-part="clipboard-item"]' },
    { name: '预览', sel: '[data-dhl-part="clip-preview"][data-state="open"]' }
  ]
  const themeJob = async (theme) => {
    const themeInit = theme.kind === 'custom' ? { vars: theme.vars, v3: theme.v3 } : null
    for (const kind of ['bar', 'popup']) {
      const win = kind === 'bar'
        ? await islandClipboardWindow(browser, baseUrl, fixtures, { theme: theme.themeMode, initialThemeStorage: themeInit })
        : await popupWindow(browser, baseUrl, fixtures, { theme: theme.themeMode, initialThemeStorage: themeInit })
      const { page } = win
      const scope = kind === 'bar' ? PANEL_SEL : POPUP_SEL
      const where = kind === 'bar' ? '灵动岛剪贴板' : 'Win+V'
      try {
        if (!(await waitRows(page, scope))) {
          record('E', `E_${theme.id}_${kind}_rows`, false)
          await fail(page, kind, 'L2', `E-${theme.id}-${kind}-norows`, `[${theme.label}] ${where} 没有渲染出历史行，无法核对对比度`, `等待 ${ROW_SEL} 超时`)
          continue
        }
        await focusList(page, scope)
        await page.keyboard.press('Space')
        await settle(page, 260)
        const st = await readState(page, scope)
        const res = await page.evaluate(
          ({ src, regions }) => {
            const { auditTextContrast } = eval(`(${src})`)()
            return auditTextContrast(regions)
          },
          { src: contrastSrc, regions: contrastRegions }
        )
        const pass = res.failures.length === 0
        record('E', `E_${theme.id}_${kind}`, pass, { checked: res.checked, previewOpen: st.preview.open, failures: res.failures.slice(0, 12) })
        if (!st.preview.open) {
          issues.push(makeIssue('clipboard', 'L4', `clip-E-${theme.id}-${kind}-nopreview`, `[${theme.label}] ${where} 预览未打开，只核对了列表行`, '按空格未打开预览（见 A4 / D2）'))
        }
        if (!pass) {
          const sample = res.failures.slice(0, 8).map((f) => `${f.region}「${f.text}」${f.ratio}:1 < ${f.min}（${f.fontSize}px，fg ${f.fg.join(',')} / bg ${f.bg.join(',')}）`).join('；')
          await fail(page, kind, 'L2', `E-${theme.id}-${kind}-contrast`, `[${theme.label}] ${where} 有 ${res.failures.length} 处文字对比度不足`, sample)
        }
        await collectRuntime(win, `${kind}-${theme.id}`)
      } finally {
        await win.context.close()
      }
    }
  }

  const guarded = (label, fn) => async () => {
    try {
      await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.stack || err.message : String(err)
      errors.push(`${label}: ${msg}`)
      issues.push(makeIssue('clipboard', 'L1', `clip-${label}-crash`, `剪贴板探针 ${label} 执行异常`, msg))
    }
  }

  await Promise.all([
    guarded('A-island', islandHistoryJob)(),
    guarded('B-snippets', snippetsJob)(),
    guarded('C-empty', emptyJob)(),
    guarded('D-popup', popupJob)()
  ])
  for (let i = 0; i < themes.length; i += 3) {
    await Promise.all(themes.slice(i, i + 3).map((theme) => guarded(`E-${theme.id}`, () => themeJob(theme))()))
  }

  return {
    name: 'clipboard',
    title: '探针 H：剪贴板改版（安静列表 + 分栏/覆盖预览 + 短语账号 + 空状态 + 全主题对比度）',
    elapsedMs: Date.now() - t0,
    checked: checks.length,
    issues,
    errors,
    unhandledCommands: Array.from(unhandledCommands),
    data: {
      passed: checks.filter((c) => c.pass).length,
      failed: checks.filter((c) => !c.pass).map((c) => `${c.group}:${c.name}`),
      checks
    }
  }
}
