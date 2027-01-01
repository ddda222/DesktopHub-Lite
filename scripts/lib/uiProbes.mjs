/**
 * 7 大无头真浏览器 UI 硬核体检探针（scripts/lib/uiProbes.mjs）。
 *
 * 探针清单：
 * - A (scale)  : 全缩放收起态账实、GPU >80% 暖色、对称留白与 0px 锁宽
 * - B (scroll) : 全 9 页 + 副窗真实鼠标滚轮与滚动容器归属 + 消费图表折叠联动
 * - C (stagger): 全软件 20+ 组列表「同步 + 65ms 异步到达」错峰入场动画实测
 * - D (motion) : 消费/分流/便签/应用/剪贴板展开/收起关键帧确定性检测（dark + lumina）
 * - E (layout) : 全 9 主页 + 子视图(100%/125%) + 设置 7+1 分区 + 4 副窗几何量尺 / ThemedSelect / 搜索框 / 分页空洞 / Tooltip 残留
 * - F (theme)  : 5 套主题（2 内置 + 3 只读自定义 JSON）真实 Alpha 合成 WCAG 对比度与安全红线体检
 * - G (guard)  : 右键守卫 / 会议隐身同帧一致与 0px 锁宽 / 展开态 Orca 脉冲零遮挡顶栏 9 分类
 */
import { buildTauriMockInitScript } from './tauriMockBridge.mjs'
import { loadAllRepresentativeThemes } from './themeLoader.mjs'
import { runProbeClipboard } from './uiProbeClipboard.mjs'
import { runProbeNavFit } from './uiProbeNavFit.mjs'
import { GRAPHITE_LIGHT_THEME, runGraphiteLightChecks } from './uiProbeGraphiteLight.mjs'
import { runProbeNotifications } from './uiProbeNotifications.mjs'
import { runProbeControlCenter } from './uiProbeControlCenter.mjs'
import { runProbeTranslation } from './uiProbeTranslation.mjs'
import { runProbeQuiet } from './uiProbeQuiet.mjs'
import { runProbeExpenses } from './uiProbeExpenses.mjs'
import { runProbeRouting } from './uiProbeRouting.mjs'
import { runProbeSticky } from './uiProbeSticky.mjs'
import { runProbeApps } from './uiProbeApps.mjs'
import { runProbeConsole } from './uiProbeConsole.mjs'

export const WINDOW_VIEWPORTS = {
  bar: { width: 1920, height: 900 },
  settings: { width: 788, height: 628 },
  'clipboard-popup': { width: 420, height: 520 },
  'sticky-note-1': { width: 400, height: 520 },
  'alt-tab-switcher': { width: 1040, height: 500 },
  translation: { width: 520, height: 620 },
  'quick-look': { width: 920, height: 640 },
  'image-preview-1': { width: 720, height: 520 },
  'pin-image-1': { width: 380, height: 280 },
  pop: { width: 520, height: 520 }
}

export function makeIssue(probe, severity, id, title, detail, extra = {}) {
  return { probe, severity, id, title, detail, ...extra }
}

export async function openMockWindow(browser, baseUrl, fixtures, options = {}) {
  const label = options.windowLabel || 'bar'
  const vp = options.viewport || WINDOW_VIEWPORTS[label] || { width: 900, height: 640 }
  const context = await browser.newContext({
    viewport: vp,
    deviceScaleFactor: 1,
    // 极简石墨默认「跟随系统」：未指定时按深色系统渲染，保持既有探针基线；浅色覆盖由调用方传 colorScheme: 'light'
    colorScheme: options.colorScheme || 'dark',
    reducedMotion: options.reducedMotion ? 'reduce' : 'no-preference'
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
  })

  await page.addInitScript(
    buildTauriMockInitScript({
      windowLabel: label,
      fixtures,
      asyncDelayMs: options.asyncDelayMs || 0,
      screenWidth: 1920,
      screenHeight: 1040,
      initialThemeStorage: options.initialThemeStorage || null,
      uiOverrides: options.uiOverrides || null
    })
  )
  if (options.afterInitScript) {
    await page.addInitScript(options.afterInitScript)
  }

  const targetUrl = `${baseUrl}/?window=${encodeURIComponent(label)}`
  await page.goto(targetUrl, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#app > *', { timeout: 10_000 })
  await page.waitForTimeout(options.settleMs ?? 120)
  await page.evaluate(() => window.__TAURI_MOCK__?.pushInitialLiveSignals())
  await page.waitForTimeout(options.afterSignalMs ?? 100)

  const readUnhandled = () =>
    page
      .evaluate(() => (window.__TAURI_MOCK__?.getUnhandledCommands?.() || []).map((c) => c.cmd))
      .catch(() => [])

  return { context, page, errors, readUnhandled }
}

export async function waitRafs(page, count = 4) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        let i = 0
        const step = () => {
          if (++i >= n) resolve()
          else requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    count
  )
}

export async function waitIslandWidthStable(page, maxMs = 600) {
  await page.evaluate(
    (limit) =>
      new Promise((resolve) => {
        const start = performance.now()
        let prev = -1
        let stableCount = 0
        const step = () => {
          const el = document.querySelector('.island')
          const w = el ? Math.round(el.getBoundingClientRect().width * 10) / 10 : 0
          if (w > 0 && Math.abs(w - prev) < 0.25) {
            stableCount += 1
          } else {
            stableCount = 0
          }
          prev = w
          if (stableCount >= 3 || performance.now() - start >= limit) {
            resolve(w)
            return
          }
          requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      }),
    maxMs
  )
}

export async function saveShot(page, ctx, name, clip) {
  if (!ctx.shotDir) return null
  const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_') + '.png'
  const fullPath = `${ctx.shotDir}/${safeName}`
  try {
    await page.screenshot({ path: fullPath, clip: clip || undefined, timeout: 8000 })
    return fullPath
  } catch {
    return null
  }
}

export async function getIslandClip(page, pad = 24) {
  return page.evaluate((p) => {
    const el = document.querySelector('.island') || document.querySelector('.island-hit-area')
    if (!el) return null
    const r = el.getBoundingClientRect()
    const x = Math.max(0, Math.floor(r.left - p))
    const y = Math.max(0, Math.floor(r.top - 4))
    const width = Math.min(window.innerWidth - x, Math.ceil(r.width + p * 2))
    const height = Math.min(window.innerHeight - y, Math.ceil(r.height + p + 12))
    if (width < 10 || height < 10) return null
    return { x, y, width, height }
  }, pad)
}

export async function clickIslandNav(page, pageKey) {
  await page.evaluate((key) => {
    const btn = document.querySelector(`nav[aria-label="灵动岛功能"] button[data-page="${key}"]`)
    if (btn) {
      btn.click()
      return
    }
    const labels = {
      applications: '应用',
      notifications: '通知',
      clipboard: '剪贴板',
      translation: '翻译',
      audio: '音频',
      pack: '控制台',
      routing: '分流',
      sticky: '便签',
      expenses: '消费'
    }
    const lbl = labels[key]
    if (lbl) {
      document.querySelector(`nav[aria-label="灵动岛功能"] button[aria-label="${lbl}"]`)?.click()
    }
  }, pageKey)
}

/* ==================== 探针 A：全缩放收起态账实、对称留白与 0px 锁宽 ==================== */

export async function runProbeScale(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const unhandledCommands = new Set()
  const scales = [75, 85, 100, 115, 125]
  const shapes = ['notch', 'floating']

  // 克隆纯净常驻满载夹具：清空验证码邮件与微信脉冲，确保测量的是 7 项常驻满载读数而非瞬态脉冲
  const cleanFixtures = JSON.parse(JSON.stringify(fixtures))
  cleanFixtures.mailNotices = []
  cleanFixtures.uiState.wechatAttention = false
  cleanFixtures.uiState.wechatEvent = 0

  const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, cleanFixtures, {
    windowLabel: 'bar',
    settleMs: 140,
    afterSignalMs: 120,
    uiOverrides: {
      islandExpanded: false,
      islandShape: 'notch',
      theme: 'dark',
      islandReducedMotion: true,
      wechatAttention: false,
      wechatEvent: 0,
      islandAppearance: {
        scale: 100,
        telemetryMode: 'always',
        telemetryStyle: 'gauge',
        telemetryNet: true,
        telemetryCpu: true,
        telemetryGpu: true,
        telemetryMemory: true,
        telemetryPeripherals: true,
        showWeather: true,
        showClock: true,
        hideFromCapture: false
      }
    }
  })

  try {
    for (const shape of shapes) {
      for (const scale of scales) {
        await page.evaluate(
          ({ sh, sc }) => {
            window.__TAURI_MOCK__.setUiState({
              islandExpanded: false,
              islandShape: sh,
              wechatAttention: false,
              islandAppearance: { scale: sc, hideFromCapture: false }
            })
            window.__TAURI_MOCK__.pushInitialLiveSignals()
          },
          { sh: shape, sc: scale }
        )
        await page.waitForTimeout(80)
        await waitIslandWidthStable(page, 650)
        await waitRafs(page, 2)

        const metrics = await page.evaluate(() => {
          const isVis = (el) => {
            if (!el) return false
            const st = getComputedStyle(el)
            if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.05) return false
            const r = el.getBoundingClientRect()
            return r.width >= 2 && r.height >= 2
          }
          const parseColor = (s) => {
            const m = String(s || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i)
            return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
          }
          const isl = document.querySelector('.island')
          const bar = document.querySelector('.capsule-bar')
          const stage = document.querySelector('.capsule-scale-stage')
          const safeFrame = document.querySelector('.capsule-safe-frame')
          const islR = isl ? isl.getBoundingClientRect() : null
          const barR = bar ? bar.getBoundingClientRect() : null
          const sfR = safeFrame ? safeFrame.getBoundingClientRect() : null

          const weatherEl = bar?.querySelector('.weather-badge, .capsule-weather') ||
            Array.from(bar?.querySelectorAll('*') || []).find((el) => el.children.length === 0 && /18°/.test(el.textContent || '') && isVis(el))
          const clockEl = bar?.querySelector('.capsule-pinned-clock, time') ||
            Array.from(bar?.querySelectorAll('*') || []).find((el) => el.children.length === 0 && /^\d{2}:\d{2}$/.test((el.textContent || '').trim()) && isVis(el))
          const segEls = Array.from(bar?.querySelectorAll('.tel-seg') || []).filter(isVis)
          const presentMetrics = segEls.map((el) => {
            const dm = el.getAttribute('data-metric')
            if (dm) return dm
            const t = (el.textContent || '').trim()
            if (t.includes('M/s') || t.includes('K/s') || t.includes('↓') || t.includes('网速')) return 'net'
            if (t.includes('CPU')) return 'cpu'
            if (t.includes('GPU')) return 'gpu'
            if (t.includes('RAM')) return 'memory'
            return 'unknown'
          })
          const periphStrip = bar?.querySelector('.periph-battery-strip')
          const periphItems = Array.from(bar?.querySelectorAll('.periph-strip-item') || []).filter(isVis)

          const gpuEl = segEls.find((el) => el.getAttribute('data-metric') === 'gpu' || (el.textContent || '').includes('GPU'))
          const gpuHasWarm = Boolean(gpuEl && (gpuEl.classList.contains('level-warm') || gpuEl.classList.contains('level-hot')))
          const gpuValEl = gpuEl?.querySelector('.tel-val')
          const gpuValRgb = gpuValEl ? parseColor(getComputedStyle(gpuValEl).color) : null

          const checkItems = []
          if (weatherEl && isVis(weatherEl)) checkItems.push({ id: 'weather', r: weatherEl.getBoundingClientRect() })
          if (clockEl && isVis(clockEl)) checkItems.push({ id: 'clock', r: clockEl.getBoundingClientRect() })
          for (const el of segEls) {
            const t = (el.textContent || '').trim()
            const id = el.getAttribute('data-metric') || (t.includes('CPU') ? 'cpu' : t.includes('GPU') ? 'gpu' : t.includes('RAM') ? 'memory' : 'net')
            checkItems.push({ id, r: el.getBoundingClientRect() })
          }
          if (periphStrip && isVis(periphStrip)) checkItems.push({ id: 'peripherals', r: periphStrip.getBoundingClientRect() })

          const clipped = []
          const overlaps = []
          if (sfR) {
            for (const it of checkItems) {
              if (it.r.left < sfR.left - 1.5) clipped.push(`${it.id}(左切${Math.round(sfR.left - it.r.left)}px)`)
              if (it.r.right > sfR.right + 1.5) clipped.push(`${it.id}(右切${Math.round(it.r.right - sfR.right)}px)`)
              if (it.r.top < sfR.top - 1.5 || it.r.bottom > sfR.bottom + 1.5) clipped.push(`${it.id}(纵切)`)
            }
          }
          for (let i = 0; i < checkItems.length; i++) {
            for (let j = i + 1; j < checkItems.length; j++) {
              const a = checkItems[i], b = checkItems[j]
              const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
              const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
              if (ix > 1.5 && iy > 1.5) {
                overlaps.push(`${a.id}↔${b.id}(${Math.round(ix)}×${Math.round(iy)}px)`)
              }
            }
          }

          let leftPad = null, rightPad = null, padDiff = null
          if (sfR && checkItems.length > 0) {
            const extraVis = Array.from(bar?.querySelectorAll('.capsule-badge, .periph-battery-strip, .orca-account-ring, button') || []).filter((el) => isVis(el) && !el.classList.contains('capsule'))
            const allRs = [...checkItems.map((c) => c.r), ...extraVis.map((el) => el.getBoundingClientRect())]
            const minL = Math.min(...allRs.map((r) => r.left))
            const maxR = Math.max(...allRs.map((r) => r.right))
            leftPad = Number((minL - sfR.left).toFixed(1))
            rightPad = Number((sfR.right - maxR).toFixed(1))
            padDiff = Number(Math.abs(leftPad - rightPad).toFixed(1))
          }

          return {
            islandWidth: islR ? Number(islR.width.toFixed(2)) : 0,
            barWidth: barR ? Number(barR.width.toFixed(2)) : 0,
            stageWidth: stage ? Number(stage.getBoundingClientRect().width.toFixed(2)) : 0,
            safeFrameWidth: sfR ? Number(sfR.width.toFixed(2)) : 0,
            hasWeather: Boolean(weatherEl && isVis(weatherEl)),
            hasClock: Boolean(clockEl && isVis(clockEl)),
            presentMetrics,
            periphCount: periphItems.length,
            gpuHasWarm,
            gpuValRgb,
            clipped,
            overlaps,
            leftPad,
            rightPad,
            padDiff,
            barText: String(bar?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 140)
          }
        })

        // 0px 锁宽验证（仅切换会议隐身 + 剧烈变化遥测数字位数；使用 islandReducedMotion 无弹簧干扰，测纯布局锁宽）
        await page.evaluate((sc) => {
          window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: sc, hideFromCapture: true } })
          window.__TAURI_MOCK__.emitTelemetry({ downBps: 982.6 * 1024 * 1024, cpuPercent: 99, gpuPercent: 4, memoryPercent: 99 })
        }, scale)
        await waitRafs(page, 6)
        await waitIslandWidthStable(page, 600)
        const lockWidthOn = await page.evaluate(() => {
          const isl = document.querySelector('.island')
          return isl ? Number(isl.getBoundingClientRect().width.toFixed(2)) : 0
        })
        await page.evaluate((sc) => {
          window.__TAURI_MOCK__.setUiState({ islandAppearance: { scale: sc, hideFromCapture: false } })
          window.__TAURI_MOCK__.emitTelemetry({ downBps: 12.4 * 1024 * 1024, cpuPercent: 42, gpuPercent: 86, memoryPercent: 64 })
        }, scale)
        await waitRafs(page, 4)
        const widthDelta = Number(Math.abs(lockWidthOn - metrics.islandWidth).toFixed(2))

        const missing = []
        if (!metrics.hasWeather) missing.push('weather')
        if (!metrics.hasClock) missing.push('clock')
        for (const m of ['net', 'cpu', 'gpu', 'memory']) {
          if (!metrics.presentMetrics.includes(m)) missing.push(m)
        }
        if (metrics.periphCount < 2) missing.push(`peripherals(${metrics.periphCount}/2)`)

        const rec = { shape, scale, ...metrics, lockWidthOn, widthDelta, missing }
        records.push(rec)

        const key = `${shape}_${scale}`
        if (missing.length > 0 || metrics.clipped.length > 0 || metrics.overlaps.length > 0 || widthDelta > 0.5 || !metrics.gpuHasWarm || (metrics.padDiff !== null && metrics.padDiff > 6)) {
          const shot = await saveShot(page, ctx, `A_scale_${key}`, await getIslandClip(page, 28))
          if (missing.length > 0) {
            issues.push(makeIssue('scale', 'L1', `scale-missing-${key}`, `收起态 ${shape}@${scale}% 满载读数缺失`, `缺失项: ${missing.join(', ')}（外宽 ${metrics.islandWidth}px，safeFrame ${metrics.safeFrameWidth}px，文本: ${metrics.barText}）`, { shot }))
          }
          if (metrics.clipped.length > 0) {
            issues.push(makeIssue('scale', 'L2', `scale-clip-${key}`, `收起态 ${shape}@${scale}% 读数被裁切`, `裁切项: ${metrics.clipped.join(', ')}`, { shot }))
          }
          if (metrics.overlaps.length > 0) {
            issues.push(makeIssue('scale', 'L1', `scale-overlap-${key}`, `收起态 ${shape}@${scale}% 元素互撞重叠`, `重叠项: ${metrics.overlaps.join(', ')}`, { shot }))
          }
          if (widthDelta > 0.5) {
            issues.push(makeIssue('scale', 'L2', `scale-lockwidth-${key}`, `收起态 ${shape}@${scale}% 开关会议隐身/跳数字锁宽漂移`, `基准 ${metrics.islandWidth}px → 变更后 ${lockWidthOn}px（差值 ${widthDelta}px）`, { shot }))
          }
          if (!metrics.gpuHasWarm) {
            issues.push(makeIssue('scale', 'L3', `scale-gpu-warm-${key}`, `收起态 ${shape}@${scale}% GPU 86% 未命中暖色告警`, `gpuHasWarm=${metrics.gpuHasWarm}, rgb=${JSON.stringify(metrics.gpuValRgb)}`, { shot }))
          }
          if (metrics.padDiff !== null && metrics.padDiff > 6) {
            issues.push(makeIssue('scale', 'L3', `scale-asym-${key}`, `收起态 ${shape}@${scale}% 左右视觉留白不对称`, `左留白 ${metrics.leftPad}px vs 右留白 ${metrics.rightPad}px（偏差 ${metrics.padDiff}px）`, { shot }))
          }
        }
      }
    }
    for (const cmd of await readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
  } finally {
    await context.close()
  }

  return {
    name: 'scale',
    title: '探针 A：全缩放收起态账实、对称留白与 0px 锁宽',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors,
    unhandledCommands: Array.from(unhandledCommands),
    data: records
  }
}

/* ==================== 探针 B：真实鼠标滚轮与滚动容器归属检测 ==================== */

async function testWheelScrollInRegion(page, selector, wheelDeltaY = 480) {
  const target = await page.evaluate((sel) => {
    const candidates = Array.from(document.querySelectorAll(sel)).filter((el) => {
      const r = el.getBoundingClientRect()
      const st = getComputedStyle(el)
      return r.width >= 60 && r.height >= 60 && st.display !== 'none' && st.visibility !== 'hidden'
    })
    const el = candidates[0]
    if (!el) return null
    const r = el.getBoundingClientRect()
    const scrollInfo = (node) => ({
      scrollTop: Math.round(node.scrollTop),
      scrollHeight: Math.round(node.scrollHeight),
      clientHeight: Math.round(node.clientHeight),
      overflowY: getComputedStyle(node).overflowY
    })
    const innerScrollables = Array.from(el.querySelectorAll('*'))
      .filter((c) => {
        const st = getComputedStyle(c)
        return (st.overflowY === 'auto' || st.overflowY === 'scroll') && c.scrollHeight > c.clientHeight + 4
      })
      .map((c) => ({ tag: c.tagName.toLowerCase(), cls: String(c.className || '').slice(0, 50), ...scrollInfo(c) }))
    const activeDot = document.querySelector('.paged-strip [role="tab"][aria-selected="true"]')
    const activePageLabel = activeDot ? (activeDot.getAttribute('aria-label') || activeDot.textContent || '') : null
    return {
      x: r.left + r.width / 2,
      y: r.top + Math.min(r.height / 2, 160),
      outer: scrollInfo(el),
      innerScrollables,
      activePageLabel,
      hasPager: Boolean(document.querySelector('.paged-strip button[aria-label="下一页"]:not(:disabled)'))
    }
  }, selector)
  if (!target) return { found: false }

  await page.mouse.move(target.x, target.y)
  await page.mouse.wheel(0, wheelDeltaY)
  await page.waitForTimeout(200)
  await waitRafs(page, 3)

  const after = await page.evaluate((sel) => {
    const el = Array.from(document.querySelectorAll(sel)).find((node) => {
      const r = node.getBoundingClientRect()
      return r.width >= 60 && r.height >= 60
    })
    if (!el) return null
    const innerMoved = Array.from(el.querySelectorAll('*'))
      .filter((c) => {
        const st = getComputedStyle(c)
        return (st.overflowY === 'auto' || st.overflowY === 'scroll') && c.scrollTop > 0
      })
      .map((c) => ({ tag: c.tagName.toLowerCase(), cls: String(c.className || '').slice(0, 50), scrollTop: Math.round(c.scrollTop) }))
    const activeDot = document.querySelector('.paged-strip [role="tab"][aria-selected="true"]')
    const activePageLabel = activeDot ? (activeDot.getAttribute('aria-label') || activeDot.textContent || '') : null
    return {
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: Math.round(el.scrollHeight),
      clientHeight: Math.round(el.clientHeight),
      innerMoved,
      activePageLabel
    }
  }, selector)

  const outerMoved = after ? after.scrollTop > target.outer.scrollTop : false
  const innerMovedAny = after ? after.innerMoved.length > 0 : false
  const pageChanged = Boolean(after && target.activePageLabel !== null && after.activePageLabel !== target.activePageLabel)
  const needsScroll = target.outer.scrollHeight > target.outer.clientHeight + 8 || target.innerScrollables.length > 0 || target.hasPager
  return {
    found: true,
    needsScroll,
    outerMoved,
    innerMovedAny,
    pageChanged,
    before: target,
    after
  }
}

export async function runProbeScroll(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const results = []
  const unhandledCommands = new Set()
  const errorsAll = []

  const mainJob = (async () => {
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
    })
    try {
      const pages = [
        { key: 'applications', label: '应用网格', sel: '.applications .app-grid, .applications .scroll-y, .island-content' },
        { key: 'notifications', label: '通知中心', sel: '.notifications-center .scroll-y, .notifications-center, .island-content' },
        { key: 'clipboard', label: '剪贴板历史', sel: '.clip-list, .clipboard-panel .scroll-y, .island-content' },
        { key: 'translation', label: '翻译面板', sel: '.translation-panel .scroll-y, .translation-panel, .island-content' },
        { key: 'audio', label: '调音台', sel: '.audio-mixer .scroll-y, .audio-mixer, .island-content' },
        { key: 'pack', label: '控制台', sel: '.pack-console .scroll-y, .pack-console, .island-content' },
        { key: 'routing', label: '分流面板', sel: '.routing-panel .scroll-y, .routing-panel, .island-content' },
        { key: 'sticky', label: '便签当前', sel: '.sticky-workspace .items-card.scroll-y, .sticky-workspace .scroll-y, .island-content' }
      ]

      for (const p of pages) {
        await clickIslandNav(page, p.key)
        await page.waitForTimeout(160)
        await waitRafs(page, 2)

        if (p.key === 'routing') {
          await page.evaluate(() => {
            Array.from(document.querySelectorAll('.routing-panel button, .routing-panel [role="tab"]'))
              .find((b) => /规则/.test(b.textContent || ''))?.click()
          })
          await page.waitForTimeout(140)
        }
        if (p.key === 'applications') {
          const dfTab = await page.evaluate(() => {
            const btn = Array.from(document.querySelectorAll('button, [role="tab"]'))
              .find((b) => /桌面文件/.test(b.textContent || ''))
            if (btn) { btn.click(); return true }
            return false
          })
          if (dfTab) {
            await page.waitForTimeout(200)
            const dfRes = await testWheelScrollInRegion(page, '.desktop-files .scroll-y, .island-content .scroll-y, .island-content', 480)
            results.push({ target: 'desktop_files', ...dfRes })
            if (dfRes.found && dfRes.needsScroll && !dfRes.outerMoved && !dfRes.innerMovedAny && !dfRes.pageChanged) {
              const shot = await saveShot(page, ctx, 'B_scroll_desktop_files_stuck', await getIslandClip(page))
              issues.push(makeIssue('scroll', 'L2', 'scroll-stuck-desktop-files', '桌面文件列表真实滚轮无法滚动', `scrollHeight=${dfRes.before.outer.scrollHeight}, clientHeight=${dfRes.before.outer.clientHeight}, afterTop=${dfRes.after?.scrollTop}`, { shot }))
            }
            await page.evaluate(() => {
              Array.from(document.querySelectorAll('button, [role="tab"]'))
                .find((b) => (b.textContent || '').trim() === '应用')?.click()
            })
            await page.waitForTimeout(120)
          }
        }

        const r = await testWheelScrollInRegion(page, p.sel, 480)
        results.push({ target: p.key, ...r })
        if (r.found && r.needsScroll && !r.outerMoved && !r.innerMovedAny && !r.pageChanged) {
          const shot = await saveShot(page, ctx, `B_scroll_${p.key}_stuck`, await getIslandClip(page))
          issues.push(makeIssue('scroll', 'L2', `scroll-stuck-${p.key}`, `${p.label}真实滚轮无法滚动/翻页`, `outer ${r.before.outer.scrollTop}->${r.after?.scrollTop} (sh=${r.before.outer.scrollHeight}, ch=${r.before.outer.clientHeight}), hasPager=${r.before.hasPager}`, { shot }))
        }
      }

      // 消费页专项：外层 .expenses-scroll-area 下滚收缩图表 + 回顶展开
      await clickIslandNav(page, 'expenses')
      await page.waitForTimeout(200)
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.expenses-panel button, .expenses-panel [role="tab"]'))
          .find((b) => (b.textContent || '').trim() === '月')?.click()
      })
      await page.waitForTimeout(180)
      await waitRafs(page, 3)

      const expBefore = await page.evaluate(() => {
        const area = document.querySelector('.expenses-scroll-area')
        const chart = document.querySelector('.expenses-chart-collapsible')
        if (!area || !chart) return null
        const ar = area.getBoundingClientRect()
        const cr = chart.getBoundingClientRect()
        return {
          x: ar.left + ar.width / 2,
          y: ar.top + Math.min(ar.height / 2, 120),
          scrollTop: area.scrollTop,
          scrollHeight: area.scrollHeight,
          clientHeight: area.clientHeight,
          chartHeight: Math.round(cr.height)
        }
      })
      if (expBefore) {
        await page.mouse.move(expBefore.x, expBefore.y)
        await page.mouse.wheel(0, 560)
        await page.waitForTimeout(360)
        const expDown = await page.evaluate(() => {
          const area = document.querySelector('.expenses-scroll-area')
          const chart = document.querySelector('.expenses-chart-collapsible')
          const innerMoved = Array.from(area?.querySelectorAll('*') || []).filter((c) => {
            const st = getComputedStyle(c)
            return (st.overflowY === 'auto' || st.overflowY === 'scroll') && c.scrollTop > 0
          })
          return {
            scrollTop: area ? Math.round(area.scrollTop) : 0,
            chartHeight: chart ? Math.round(chart.getBoundingClientRect().height) : -1,
            collapsedClass: Boolean(chart?.classList.contains('is-collapsed')),
            innerHijackCount: innerMoved.length
          }
        })
        await page.mouse.wheel(0, -1200)
        await page.waitForTimeout(360)
        const expUp = await page.evaluate(() => {
          const area = document.querySelector('.expenses-scroll-area')
          const chart = document.querySelector('.expenses-chart-collapsible')
          return {
            scrollTop: area ? Math.round(area.scrollTop) : 0,
            chartHeight: chart ? Math.round(chart.getBoundingClientRect().height) : -1
          }
        })
        results.push({ target: 'expenses_chart_collapse', before: expBefore, down: expDown, up: expUp })
        if (expDown.scrollTop <= 0 || expDown.innerHijackCount > 0 || expBefore.chartHeight <= 80 || expDown.chartHeight > 4 || expUp.chartHeight <= 80) {
          const shot = await saveShot(page, ctx, 'B_scroll_expenses_chart_collapse', await getIslandClip(page))
          issues.push(makeIssue('scroll', 'L1', 'expenses-chart-collapse-broken', '消费页滚轮滚动或顶部图表折叠联动异常', `前 chartH=${expBefore.chartHeight}px (sh=${expBefore.scrollHeight}, ch=${expBefore.clientHeight}) → 下滚 scrollTop=${expDown.scrollTop}, chartH=${expDown.chartHeight}px, innerHijack=${expDown.innerHijackCount} → 回顶 scrollTop=${expUp.scrollTop}, chartH=${expUp.chartHeight}px`, { shot }))
        }
      } else {
        issues.push(makeIssue('scroll', 'L2', 'expenses-scroll-area-missing', '消费页未找到滚动容器或图表容器', '未匹配 .expenses-scroll-area 或 .expenses-chart-collapsible'))
      }
      errorsAll.push(...errors)
      for (const cmd of await readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await context.close()
    }
  })()

  // 副窗并发滚轮检查（含 settings section.content.scroll-y）
  const subTargets = [
    { label: 'clipboard-popup', sel: '.clip-popup-list, .scroll-y' },
    { label: 'sticky-note-1', sel: '.sticky-workspace .items-card.scroll-y, .scroll-y' },
    { label: 'settings', sel: 'section.content.scroll-y, main .content, main .overflow-y-auto' }
  ]
  const subJobs = subTargets.map(async (sub) => {
    const s = await openMockWindow(browser, baseUrl, fixtures, { windowLabel: sub.label })
    try {
      const r = await testWheelScrollInRegion(s.page, sub.sel, 480)
      results.push({ target: sub.label, ...r })
      if (!r.found) {
        issues.push(makeIssue('scroll', 'L3', `scroll-container-missing-${sub.label}`, `副窗 ${sub.label} 未匹配到滚动容器`, `选择器: ${sub.sel}`))
      } else if (r.needsScroll && !r.outerMoved && !r.innerMovedAny && !r.pageChanged) {
        const shot = await saveShot(s.page, ctx, `B_scroll_${sub.label}_stuck`)
        issues.push(makeIssue('scroll', 'L2', `scroll-stuck-${sub.label}`, `副窗 ${sub.label} 真实滚轮无法滚动`, `scrollHeight=${r.before.outer.scrollHeight}, clientHeight=${r.before.outer.clientHeight}, afterTop=${r.after?.scrollTop}`, { shot }))
      }
      errorsAll.push(...s.errors.map((e) => `[${sub.label}] ${e}`))
      for (const cmd of await s.readUnhandled()) unhandledCommands.add(`${sub.label}:${cmd}`)
    } finally {
      await s.context.close()
    }
  })

  await Promise.all([mainJob, ...subJobs])
  for (let i = 0; i < errorsAll.length; i++) {
    issues.push(makeIssue('scroll', 'L2', `scroll-err-${i}`, '滚动探针运行时错误', errorsAll[i]))
  }

  return {
    name: 'scroll',
    title: '探针 B：真实鼠标滚轮与滚动容器归属检测',
    elapsedMs: Date.now() - t0,
    checked: results.length,
    issues,
    errors: errorsAll,
    unhandledCommands: Array.from(unhandledCommands),
    data: results
  }
}

/* ==================== 探针 C：全软件 20+ 组列表「同步 + 异步到达」错峰入场动画实测 ==================== */

/**
 * 轮询等待一组行的入场动画真正结束（替代固定时长等待）：
 * 每帧检查可见行的 opacity ≥ 0.99、translate ≤ 0.5px、getAnimations() 无进行中，
 * 连续稳定 stableMs 且已过 minMs 即返回 { settled: true }；到 maxMs 仍未稳定返回 { settled: false }，由调用方照常报告卡住的元素。
 */
export async function waitRowsSettled(page, selector, { minMs = 300, stableMs = 200, maxMs = 1500 } = {}) {
  return page.evaluate(
    ({ selector, minMs, stableMs, maxMs }) =>
      new Promise((resolve) => {
        const start = performance.now()
        let stableSince = null
        const isSettled = () => {
          const rows = Array.from(document.querySelectorAll(selector)).slice(0, 48)
          for (const el of rows) {
            const st = getComputedStyle(el)
            if (st.display === 'none' || st.visibility === 'hidden') continue
            const r = el.getBoundingClientRect()
            if (r.width < 8 || r.height < 8) continue
            const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : []
            if (anims.some((a) => a.playState === 'running' || a.playState === 'pending')) return false
            const op = parseFloat(st.opacity)
            if (Number.isFinite(op) && op < 0.99) return false
            if (st.transform && st.transform !== 'none') {
              const m = st.transform.match(/matrix(?:3d)?\(([^)]+)\)/)
              if (m) {
                const nums = m[1].split(',').map((v) => parseFloat(v.trim()))
                const tx = nums.length === 16 ? nums[12] : nums.length >= 6 ? nums[4] : 0
                const ty = nums.length === 16 ? nums[13] : nums.length >= 6 ? nums[5] : 0
                if (Math.abs(tx) > 0.5 || Math.abs(ty) > 0.5) return false
              }
            }
          }
          return rows.length > 0
        }
        const tick = () => {
          const now = performance.now()
          const elapsed = now - start
          if (isSettled()) {
            if (stableSince === null) stableSince = now
            if (elapsed >= minMs && now - stableSince >= stableMs) {
              resolve({ settled: true, elapsedMs: Math.round(elapsed) })
              return
            }
          } else {
            stableSince = null
          }
          if (elapsed >= maxMs) {
            resolve({ settled: false, elapsedMs: Math.round(elapsed) })
            return
          }
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      }),
    { selector, minMs, stableMs, maxMs }
  )
}

async function installStaggerRecorder(page) {
  await page.evaluate(() => {
    window.__UI_STAGGER__ = {
      start(containerSel) {
        if (this._raf) cancelAnimationFrame(this._raf)
        const st = { running: true, sel: containerSel, startAt: performance.now(), frames: 0, rowMap: new Map(), delays: new Set() }
        this._st = st
        const collect = (root) => {
          const explicit = Array.from(root.querySelectorAll('[data-fx-row]')).filter((el) => {
            const r = el.getBoundingClientRect()
            const cs = getComputedStyle(el)
            return r.width >= 8 && r.height >= 8 && cs.display !== 'none' && cs.visibility !== 'hidden'
          })
          if (explicit.length > 0) return explicit.slice(0, 24)
          return Array.from(root.children).filter((el) => {
            if (!(el instanceof HTMLElement)) return false
            const r = el.getBoundingClientRect()
            const cs = getComputedStyle(el)
            return r.width >= 8 && r.height >= 8 && cs.display !== 'none' && cs.visibility !== 'hidden'
          }).slice(0, 24)
        }
        const tick = () => {
          if (!st.running) return
          st.frames += 1
          const root = document.querySelector(st.sel)
          if (root) {
            const rows = collect(root)
            for (const el of rows) {
              let rec = st.rowMap.get(el)
              if (!rec) { rec = { animated: false, minOpacity: 1, sawTranslate: false, delays: [] }; st.rowMap.set(el, rec); st.lastNewRowAt = performance.now() }
              const cs = getComputedStyle(el)
              const op = parseFloat(cs.opacity)
              if (Number.isFinite(op) && op < rec.minOpacity) rec.minOpacity = op
              if (cs.transform && cs.transform !== 'none') rec.sawTranslate = true
              const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : []
              if (anims.length > 0) {
                rec.animated = true
                for (const anim of anims) {
                  const t = anim.effect?.getTiming?.()
                  const d = t && Number.isFinite(Number(t.delay)) ? Math.round(Number(t.delay)) : 0
                  st.delays.add(d)
                  if (!rec.delays.includes(d)) rec.delays.push(d)
                }
              } else if (op < 0.94 || rec.sawTranslate) {
                rec.animated = true
              }
            }
          }
          // 等动画真正结束再停：已过 460ms 观察窗、已看到入场动画且所有行连续 6 帧稳定归位即停；
          // 一直没看到动画或动画未结束时最多观察 1500ms（4 并发跑满 CPU 时异步到达的数据会晚于固定窗口才渲染）。
          const elapsed = performance.now() - st.startAt
          const recs = Array.from(st.rowMap.entries()).filter(([el]) => el && el.isConnected)
          const anyAnimated = recs.some(([, r]) => r.animated)
          const allSettled =
            recs.length > 0 &&
            recs.every(([el]) => {
              const cs = getComputedStyle(el)
              const anims = typeof el.getAnimations === 'function' ? el.getAnimations() : []
              return parseFloat(cs.opacity) >= 0.99 && !anims.some((a) => a.playState === 'running') && (cs.transform === 'none' || /^matrix\(1, 0, 0, 1, 0(?:\.\d+)?, 0(?:\.\d+)?\)$/.test(cs.transform))
            })
          const nowT = performance.now()
          if (!allSettled) st.settledSince = null
          else if (st.settledSince == null) st.settledSince = nowT
          // 稳定 240ms 且最近 240ms 没有新行出现（异步到达的行可能稍后才重播错峰）才算结束
          const done =
            elapsed >= 460 &&
            anyAnimated &&
            st.settledSince != null &&
            nowT - st.settledSince >= 240 &&
            nowT - (st.lastNewRowAt || st.startAt) >= 240
          if (!done && elapsed < 1500) {
            this._raf = requestAnimationFrame(tick)
          } else {
            st.running = false
            this._raf = 0
          }
        }
        this._raf = requestAnimationFrame(tick)
      },
      stop() {
        const st = this._st
        if (!st) return null
        st.running = false
        if (this._raf) cancelAnimationFrame(this._raf)
        const rows = Array.from(st.rowMap.entries()).filter(([el]) => el && el.isConnected).map(([, rec]) => rec)
        const distinctDelays = Array.from(st.delays).sort((a, b) => a - b)
        const animatedRows = rows.filter((r) => r.animated).length
        const ok = rows.length < 2
          ? (rows.length === 0 ? null : animatedRows >= 1)
          : (animatedRows >= 2 && (distinctDelays.length >= 2 || rows.some((r) => r.sawTranslate && r.minOpacity < 0.94)))
        return {
          frames: st.frames,
          visibleRows: rows.length,
          animatedRows,
          distinctDelays,
          ok
        }
      }
    }
  })
}

async function measureListStagger(page, containerSel, triggerFn, waitMs = 360) {
  await installStaggerRecorder(page)
  await page.evaluate((sel) => window.__UI_STAGGER__.start(sel), containerSel)
  await triggerFn()
  // 至少等原固定窗口，再等录制器自己判定「动画已结束」或到 1500ms 上限
  await page.waitForTimeout(waitMs)
  await page
    .waitForFunction(() => !window.__UI_STAGGER__?._st?.running, null, { timeout: 2000, polling: 50 })
    .catch(() => {})
  return page.evaluate(() => window.__UI_STAGGER__.stop())
}

export async function runProbeStagger(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const rows = []
  const unhandledCommands = new Set()

  const runBarMode = async (mode) => {
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      asyncDelayMs: mode.delayMs,
      uiOverrides: { islandExpanded: false, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: false }
    })
    const waitMs = mode.delayMs > 0 ? 380 : 300
    try {
      const check = async (listId, sel, triggerFn) => {
        const res = await measureListStagger(page, sel, triggerFn, waitMs)
        rows.push({ mode: mode.name, list: listId, ...res })
        if (res && res.visibleRows >= 2 && res.ok === false) {
          const shot = await saveShot(page, ctx, `C_stagger_${mode.name}_${listId}`, await getIslandClip(page))
          issues.push(makeIssue(
            'stagger',
            'L3',
            `stagger-${mode.name}-${listId}`,
            `[${mode.name}] 列表「${listId}」漏播错峰入场动画`,
            `可见行 ${res.visibleRows}，动画行 ${res.animatedRows}，不同延迟=${JSON.stringify(res.distinctDelays)}`,
            { shot }
          ))
        }
      }

      await check('applications_grid', '.app-grid', () =>
        page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandPage: 'applications' }))
      )
      await check('desktop_files', '.desktop-files', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('button, [role="tab"]')).find((b) => /桌面文件/.test(b.textContent || ''))?.click()
        })
      )
      await check('file_shelf', '.file-shelf', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('button, [role="tab"]')).find((b) => /文件中转|中转站/.test(b.textContent || ''))?.click()
        })
      )
      await check('notifications_system', '.notifications-center', () => clickIslandNav(page, 'notifications'))
      await check('notifications_agent', '.notifications-center', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.notifications-center button, .notifications-center [role="tab"]')).find((b) => /智能体/.test(b.textContent || ''))?.click()
        })
      )
      await check('notifications_messages', '.notifications-center', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.notifications-center button, .notifications-center [role="tab"]')).find((b) => /微信|邮件/.test(b.textContent || ''))?.click()
        })
      )
      await check('clipboard_history', '.clipboard-pop, .clipboard-panel', () => clickIslandNav(page, 'clipboard'))
      await check('clipboard_snippets', '.clipboard-pop, .clipboard-panel', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.clipboard-pop button, .clipboard-panel button, [role="tab"]')).find((b) => /短语/.test(b.textContent || ''))?.click()
        })
      )
      await check('translation_history', '.translation-panel', async () => {
        await clickIslandNav(page, 'translation')
        await page.waitForTimeout(80)
        await page.evaluate(() => {
          Array.from(document.querySelectorAll('.translation-panel button, .translation-panel [role="tab"]')).find((b) => /历史/.test(b.textContent || ''))?.click()
        })
      })
      await check('audio_sessions', '.audio-mixer', () => clickIslandNav(page, 'audio'))
      await check('pack_scripts', '.pack-console', () => clickIslandNav(page, 'pack'))
      await check('pack_ports', '.pack-console', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.pack-console button, .pack-console [role="tab"]')).find((b) => /端口/.test(b.textContent || ''))?.click()
        })
      )
      await check('routing_quick', '.routing-panel', () => clickIslandNav(page, 'routing'))
      // 级联出口选择器：必须在包含 .outlet-trigger 的「快捷」页触发，且用关闭按钮收起避免误发 Escape 关岛
      await check('routing_cascade_picker', '.routing-outlet-sheet', () =>
        page.evaluate(() => {
          const btn = document.querySelector('.routing-panel .outlet-trigger, .routing-panel button[aria-label*="出口"], .routing-panel [data-dhl-part="outlet-trigger"]')
          btn?.click()
        })
      )
      await page.evaluate(() => {
        document.querySelector('.routing-outlet-sheet button[aria-label="关闭出口选择器"]')?.click()
      })
      if (await page.locator('.routing-outlet-sheet').count()) {
        await page.keyboard.press('Escape')
      }
      await page.waitForTimeout(80)
      await check('routing_rules', '.routing-panel', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.routing-panel button, .routing-panel [role="tab"]')).find((b) => /规则/.test(b.textContent || ''))?.click()
        })
      )
      await check('routing_pools', '.routing-panel', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.routing-panel button, .routing-panel [role="tab"]')).find((b) => /订阅|出口池|节点池/.test(b.textContent || ''))?.click()
        })
      )
      await check('sticky_current', '.sticky-workspace', () => clickIslandNav(page, 'sticky'))
      await check('sticky_history', '.sticky-workspace', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.sticky-workspace [role="tab"]')).find((b) => /历史/.test(b.textContent || ''))?.click()
        })
      )
      await check('expenses_records', '.expenses-panel', () => clickIslandNav(page, 'expenses'))
      await check('expenses_subscriptions', '.expenses-panel', () =>
        page.evaluate(() => {
          Array.from(document.querySelectorAll('.expenses-panel button, .expenses-panel [role="tab"]')).find((b) => /订阅/.test(b.textContent || ''))?.click()
        })
      )

      if (errors.length) {
        issues.push(...errors.map((e, i) => makeIssue('stagger', 'L2', `stagger-err-${mode.name}-${i}`, `[${mode.name}] 运行时错误`, e)))
      }
      for (const cmd of await readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await context.close()
    }
  }

  const runSubStagger = async (sub) => {
    const context = await browser.newContext({ viewport: WINDOW_VIEWPORTS[sub.label], colorScheme: 'dark', reducedMotion: 'no-preference' })
    const page = await context.newPage()
    await page.addInitScript(buildTauriMockInitScript({ windowLabel: sub.label, fixtures, asyncDelayMs: 65 }))
    await page.goto(`${baseUrl}/?window=${encodeURIComponent(sub.label)}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#app > *', { timeout: 10_000 })
    const res = await measureListStagger(page, sub.sel, async () => {
      await page.evaluate(() => window.__TAURI_MOCK__?.pushInitialLiveSignals())
      // sticky 独立窗的首屏数据有时在 #app 挂载前已完成 65ms IPC，录制器会错过首播；
      // 用真实分类切换触发同一 useDirectionalStagger 重播，仍要求实际观察到至少两行错峰动画。
      if (sub.label === 'sticky-note-1') {
        const tabs = page.locator('.sticky-workspace .cat-tab')
        if (await tabs.count() >= 2) {
          await tabs.nth(1).click()
        }
      }
    }, 440)
    rows.push({ mode: 'async65', list: sub.label, ...res })
    if (res && res.visibleRows >= 2 && res.ok === false) {
      const shot = await saveShot(page, ctx, `C_stagger_async65_${sub.label}`)
      issues.push(makeIssue('stagger', 'L3', `stagger-async65-${sub.label}`, `[async65] 独立副窗「${sub.label}」漏播错峰入场动画`, `可见行 ${res.visibleRows}，动画行 ${res.animatedRows}，延迟=${JSON.stringify(res.distinctDelays)}`, { shot }))
    }
    const cmds = await page.evaluate(() => (window.__TAURI_MOCK__?.getUnhandledCommands?.() || []).map((c) => c.cmd)).catch(() => [])
    for (const c of cmds) unhandledCommands.add(`${sub.label}:${c}`)
    await context.close()
  }

  await Promise.all([
    runBarMode({ name: 'sync', delayMs: 0 }),
    runBarMode({ name: 'async65', delayMs: 65 }),
    runSubStagger({ label: 'clipboard-popup', sel: '.clip-popup-list, .clip-popup-root' }),
    runSubStagger({ label: 'sticky-note-1', sel: '.sticky-workspace, .sticky-win-root' })
  ])

  return {
    name: 'stagger',
    title: '探针 C：全软件 20+ 组列表「同步 + 异步到达」错峰入场动画实测',
    elapsedMs: Date.now() - t0,
    checked: rows.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: rows
  }
}

/* ==================== 探针 D：展开/收起关键帧确定性检测 ==================== */

export async function runProbeMotion(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const unhandledCommands = new Set()
  const tabs = ['expenses', 'routing', 'sticky', 'applications', 'clipboard']

  const runThemeMotion = async (theme) => {
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: false, islandPage: 'applications', islandShape: 'notch', theme, islandReducedMotion: false }
    })
    try {
      for (const tab of tabs) {
        await page.evaluate((t) => {
          window.__TAURI_MOCK__.setUiState({ islandExpanded: false, islandPage: t, panel: t === 'applications' ? null : t })
        }, tab)
        await page.waitForTimeout(140)
        await waitRafs(page, 2)

        await page.evaluate(() => {
          if (window.__UI_MOTION_RAF__) cancelAnimationFrame(window.__UI_MOTION_RAF__)
          const state = { running: true, samples: [], startAt: performance.now() }
          window.__UI_MOTION_STATE__ = state
          const tick = () => {
            if (!state.running) return
            const isl = document.querySelector('.island')
            const body = document.querySelector('.expanded-content')
            const content = document.querySelector('.island-content')
            const sheet = document.querySelector('.island-body-shell.acrylic-sheet')
            const sheetSt = sheet ? getComputedStyle(sheet) : null
            const cR = content ? content.getBoundingClientRect() : null
            const rootDs = document.documentElement.dataset
            const sheetActive = rootDs.theme === 'lumina' || (rootDs.theme === 'custom' && rootDs.sheetActive === '1')
            state.samples.push({
              t: Math.round(performance.now() - state.startAt),
              expanded: Boolean(isl?.classList.contains('expanded')),
              collapsing: Boolean(isl?.classList.contains('is-collapsing')),
              bodyH: body ? Math.round(body.clientHeight) : 0,
              contentLeft: cR ? Number(cR.left.toFixed(1)) : null,
              sheetActive,
              sheetMarginLeft: sheetSt ? parseFloat(sheetSt.marginLeft) || 0 : 0,
              sheetRadius: sheetSt ? parseFloat(sheetSt.borderTopLeftRadius) || 0 : 0
            })
            if (state.samples.length < 480) window.__UI_MOTION_RAF__ = requestAnimationFrame(tick)
          }
          window.__UI_MOTION_RAF__ = requestAnimationFrame(tick)
        })

        // 等待错峰动画真正走完：轮询直到所有可见行稳定归位（不透明、无位移、无进行中的动画）持续 240ms，
        // 最少等 450ms（越过最大错峰延迟起点），最多 1500ms；超时后仍由下方检查把卡住的元素报出来。
        await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: true }))
        await waitRowsSettled(page, '.island-content [data-fx-row], .island-content > *', { minMs: 450, stableMs: 240, maxMs: 1500 })
        const settledCheck = await page.evaluate(() => {
          const stuckNodes = []
          const isScrolledOut = (el, r) => {
            let p = el.parentElement
            while (p && p !== document.body) {
              const st = getComputedStyle(p)
              if (st.overflowY === 'auto' || st.overflowY === 'scroll') {
                const pr = p.getBoundingClientRect()
                if (r.bottom < pr.top + 1 || r.top > pr.bottom - 1) return true
              }
              p = p.parentElement
            }
            return false
          }
          const rows = Array.from(document.querySelectorAll('.island-content [data-fx-row], .island-content > *'))
          for (const el of rows.slice(0, 32)) {
            if (el.classList.contains('is-done') || el.classList.contains('done') || el.getAttribute('data-done') === 'true') continue
            const st = getComputedStyle(el)
            if (st.display === 'none' || st.visibility === 'hidden') continue
            const r = el.getBoundingClientRect()
            if (r.width < 8 || r.height < 8 || isScrolledOut(el, r)) continue
            const op = parseFloat(st.opacity)
            if (Number.isFinite(op) && op < 0.9) {
              stuckNodes.push(`${el.tagName.toLowerCase()}.${String(el.className || '').split(/\s+/)[0]}(opacity=${op.toFixed(2)})`)
            }
            if (st.transform && st.transform !== 'none') {
              const m = st.transform.match(/matrix(?:3d)?\(([^)]+)\)/)
              if (m) {
                const nums = m[1].split(',').map((v) => parseFloat(v.trim()))
                const tx = nums.length === 16 ? nums[12] : (nums.length >= 6 ? nums[4] : 0)
                const ty = nums.length === 16 ? nums[13] : (nums.length >= 6 ? nums[5] : 0)
                if (Math.abs(tx) > 2 || Math.abs(ty) > 2) {
                  stuckNodes.push(`${el.tagName.toLowerCase()}.${String(el.className || '').split(/\s+/)[0]}(tx=${tx.toFixed(1)},ty=${ty.toFixed(1)})`)
                }
              }
            }
          }
          return { stuckNodes }
        })

        await page.evaluate(() => window.__TAURI_MOCK__.setUiState({ islandExpanded: false }))
        await page.waitForTimeout(320)

        const analysis = await page.evaluate(() => {
          const st = window.__UI_MOTION_STATE__
          if (st) st.running = false
          if (window.__UI_MOTION_RAF__) cancelAnimationFrame(window.__UI_MOTION_RAF__)
          const samples = st?.samples || []
          let maxBodyJump = 0
          let expandFrame0Collapsed = false
          let collapseSheetDropped = false
          let collapseJumpPx = 0
          let steadyLeft = null
          let steadyMargin = 0
          let steadyRadius = 0
          let prevExpanded = false
          let prevBodyH = null
          let collapseDetail = null
          for (const s of samples) {
            if (s.expanded && !prevExpanded && s.bodyH < 100) expandFrame0Collapsed = true
            if (s.expanded && s.bodyH >= 200) {
              if (s.contentLeft !== null) steadyLeft = s.contentLeft
              if (s.sheetMarginLeft > 0) steadyMargin = s.sheetMarginLeft
              if (s.sheetRadius > 0) steadyRadius = s.sheetRadius
            }
            if (s.collapsing) {
              if (s.sheetActive && ((steadyMargin > 0 && s.sheetMarginLeft === 0) || (steadyRadius > 0 && s.sheetRadius === 0))) {
                collapseSheetDropped = true
              }
              if (steadyLeft !== null && s.contentLeft !== null) {
                const jump = Math.abs(s.contentLeft - steadyLeft)
                if (jump > collapseJumpPx) {
                  collapseJumpPx = jump
                  collapseDetail = { steadyLeft, collapseLeft: s.contentLeft, steadyMargin, collapseMargin: s.sheetMarginLeft, t: s.t }
                }
              }
            }
            if (prevBodyH !== null) maxBodyJump = Math.max(maxBodyJump, Math.abs(s.bodyH - prevBodyH))
            prevExpanded = s.expanded
            prevBodyH = s.bodyH
          }
          return {
            sampleCount: samples.length,
            expandFrame0Collapsed,
            maxBodyJump,
            collapseSheetDropped,
            collapseJumpPx: Number(collapseJumpPx.toFixed(1)),
            steadyMargin,
            steadyRadius,
            collapseDetail
          }
        })

        const rec = { theme, tab, ...analysis, stuckNodes: settledCheck.stuckNodes }
        records.push(rec)

        const idPrefix = `${theme}-${tab}`
        if (analysis.expandFrame0Collapsed || analysis.maxBodyJump > 40 || analysis.collapseSheetDropped || analysis.collapseJumpPx > 2 || settledCheck.stuckNodes.length > 0) {
          const shot = await saveShot(page, ctx, `D_motion_${idPrefix}`, await getIslandClip(page))
          if (analysis.expandFrame0Collapsed || analysis.maxBodyJump > 40) {
            issues.push(makeIssue('motion', 'L2', `motion-body-jump-${idPrefix}`, `[${theme}] ${tab} 展开/收起正文高度异常跳变`, `expandFrame0Collapsed=${analysis.expandFrame0Collapsed}, maxBodyJump=${analysis.maxBodyJump}px`, { shot }))
          }
          if (analysis.collapseSheetDropped || analysis.collapseJumpPx > 2) {
            issues.push(makeIssue('motion', 'L2', `motion-collapse-shift-${idPrefix}`, `[${theme}] ${tab} 收起帧内衬片脱落或内容横跳`, `sheetDropped=${analysis.collapseSheetDropped}, collapseJumpPx=${analysis.collapseJumpPx}px (${JSON.stringify(analysis.collapseDetail)})`, { shot }))
          }
          if (settledCheck.stuckNodes.length > 0) {
            issues.push(makeIssue('motion', 'L2', `motion-stuck-${idPrefix}`, `[${theme}] ${tab} 展开稳态存在未归位透明/偏移元素`, `卡住元素: ${settledCheck.stuckNodes.slice(0, 6).join(', ')}`, { shot }))
          }
        }
      }
      errors.forEach((e, i) => issues.push(makeIssue('motion', 'L2', `motion-err-${theme}-${i}`, `[${theme}] 运行时错误`, e)))
      for (const cmd of await readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await context.close()
    }
  }

  await Promise.all([runThemeMotion('dark'), runThemeMotion('lumina')])

  return {
    name: 'motion',
    title: '探针 D：展开/收起关键帧确定性检测（dark + lumina）',
    elapsedMs: Date.now() - t0,
    checked: records.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: records
  }
}

/* ==================== 探针 E：全页面 & 全副窗真实排版几何量尺 ==================== */

export async function runPageGeometryAudit(page, label, rootSel = 'body', opts = {}) {
  return page.evaluate(({ lbl, sel, options }) => {
    const root = document.querySelector(sel) || document.body
    const vw = window.innerWidth
    const vh = window.innerHeight
    const isCoverFlow = Boolean(options.isCoverFlow)
    const isVis = (el) => {
      const st = getComputedStyle(el)
      if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.05) return false
      if (el.closest('[inert], [hidden], [aria-hidden="true"]')) return false
      const d = el.closest('details:not([open])')
      if (d && !el.closest('summary')) return false
      const r = el.getBoundingClientRect()
      return r.width >= 2 && r.height >= 2
    }
    const isScrollX = (st) => st.overflowX === 'auto' || st.overflowX === 'scroll'
    const isScrollY = (st) => st.overflowY === 'auto' || st.overflowY === 'scroll'
    const isClip = (st) => ['hidden', 'clip'].includes(st.overflowX) || ['hidden', 'clip'].includes(st.overflowY)
    const isScrolledOutY = (el, r) => {
      let p = el.parentElement
      while (p && p !== document.body) {
        const pst = getComputedStyle(p)
        if (isScrollY(pst)) {
          const pr = p.getBoundingClientRect()
          if (pr.height > 20 && (r.top < pr.top - 1.5 || r.bottom > pr.bottom + 1.5)) return true
        }
        p = p.parentElement
      }
      return false
    }
    const desc = (el) => {
      const tag = el.tagName.toLowerCase()
      const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join('.') : ''
      const aria = el.getAttribute('aria-label') || ''
      const txt = (!aria && (tag === 'button' || el.getAttribute('role') === 'tab')) ? String(el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 14) : ''
      return `${tag}${cls ? '.' + cls : ''}${aria ? `[aria="${aria.slice(0, 16)}"]` : txt ? `["${txt}"]` : ''}`
    }

    const ctrlSel = 'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="switch"]'
    const ctrls = Array.from(root.querySelectorAll(ctrlSel)).filter((el) => {
      if (!isVis(el)) return false
      if (getComputedStyle(el).pointerEvents === 'none') return false
      if (el.classList.contains('sr-only')) return false
      // CoverFlow 3D 侧翼卡片本身设计为居中层叠并可能略出两侧，仅严格校验当前激活卡、标题胶囊与圆点
      if (isCoverFlow) {
        const cfCard = el.closest('.alttab-cf-card')
        if (cfCard && !cfCard.classList.contains('is-active')) return false
      }
      const r = el.getBoundingClientRect()
      return r.width > 3 && r.height > 3
    }).map((el) => ({ el, r: el.getBoundingClientRect(), st: getComputedStyle(el), name: desc(el) }))

    const clipped = []
    const overlapped = []
    const occluded = []
    const toolbarWrap = []
    const textCut = []
    const searchIssues = []
    const paginationIssues = []

    // 1. 控件裁切与越界
    for (const it of ctrls) {
      if (clipped.length >= 10) break
      if (isScrolledOutY(it.el, it.r)) continue
      if (it.r.left < -1.5 || it.r.top < -1.5 || it.r.right > vw + 1.5 || it.r.bottom > vh + 1.5) {
        clipped.push(`${it.name} 越出视口`)
        continue
      }
      let p = it.el.parentElement
      while (p && p !== document.body) {
        const pst = getComputedStyle(p)
        if (isClip(pst)) {
          const pr = p.getBoundingClientRect()
          if (pr.width > 10 && pr.height > 10) {
            if (p.classList.contains('source') && it.el.classList.contains('dhl-btn-verb')) { p = p.parentElement; continue }
            const cutL = isScrollX(pst) ? 0 : pr.left - it.r.left
            const cutR = isScrollX(pst) ? 0 : it.r.right - pr.right
            const cutT = isScrollY(pst) ? 0 : pr.top - it.r.top
            const cutB = isScrollY(pst) ? 0 : it.r.bottom - pr.bottom
            const mc = Math.max(cutL, cutR, cutT, cutB)
            if (mc > 2.5) {
              clipped.push(`${it.name} 被 ${desc(p)} 裁切 ${Math.round(mc)}px`)
              break
            }
          }
        }
        p = p.parentElement
      }
    }

    // 2. 重叠
    const overlaySel = '.more-menu, .overflow-chip-menu, .island-ctx-menu, [role="menu"], .themed-select-menu'
    for (let i = 0; i < ctrls.length && overlapped.length < 10; i++) {
      const a = ctrls[i]
      if (a.r.width < 8 || a.r.height < 8 || isScrolledOutY(a.el, a.r)) continue
      const aInMenu = Boolean(a.el.closest(overlaySel))
      for (let j = i + 1; j < ctrls.length && overlapped.length < 10; j++) {
        const b = ctrls[j]
        if (b.r.width < 8 || b.r.height < 8 || isScrolledOutY(b.el, b.r)) continue
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue
        if (aInMenu !== Boolean(b.el.closest(overlaySel))) continue
        if (Boolean(a.el.closest('.dhl-row-hover-actions, .clip-row-actions')) !== Boolean(b.el.closest('.dhl-row-hover-actions, .clip-row-actions'))) {
          const row = a.el.closest('.dhl-row-swap-on-hover')
          if (row && row === b.el.closest('.dhl-row-swap-on-hover')) continue
        }
        const aInSrc = a.el.closest('.source')
        if (aInSrc && aInSrc === b.el.closest('.source')) {
          if ((a.el.tagName === 'TEXTAREA' && b.el.classList.contains('dhl-btn-verb')) || (b.el.tagName === 'TEXTAREA' && a.el.classList.contains('dhl-btn-verb'))) continue
        }
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left)
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
        if (ix > 3.5 && iy > 3.5 && ix * iy > 18) {
          overlapped.push(`${a.name} ↔ ${b.name} (${Math.round(ix)}×${Math.round(iy)}px)`)
        }
      }
    }

    // 3. 遮挡
    for (const it of ctrls) {
      if (occluded.length >= 10) break
      if (it.el.disabled || it.r.width < 14 || it.r.height < 14 || isScrolledOutY(it.el, it.r)) continue
      let inClip = true
      let p = it.el.parentElement
      const cx = it.r.left + it.r.width / 2
      const cy = it.r.top + it.r.height / 2
      while (p && p !== document.body) {
        const pst = getComputedStyle(p)
        if (isScrollX(pst) || isScrollY(pst) || isClip(pst)) {
          const pr = p.getBoundingClientRect()
          if (cx < pr.left + 1 || cx > pr.right - 1 || cy < pr.top + 1 || cy > pr.bottom - 1) { inClip = false; break }
        }
        p = p.parentElement
      }
      if (!inClip || cx < 2 || cy < 2 || cx > vw - 2 || cy > vh - 2) continue
      const hit = document.elementFromPoint(cx, cy)
      if (!hit || hit === it.el || it.el.contains(hit) || hit.contains(it.el)) continue
      const lblEl = it.el.closest('label')
      if (lblEl && (hit === lblEl || lblEl.contains(hit))) continue
      if (!it.el.closest(overlaySel) && hit.closest(overlaySel)) continue
      occluded.push(`${it.name} 被 ${desc(hit)} 遮挡`)
    }

    // 4. 工具栏意外折行
    for (const bar of Array.from(root.querySelectorAll('.dhl-page-toolbar'))) {
      if (!isVis(bar)) continue
      const barBtns = Array.from(bar.querySelectorAll('button, [role="tab"]')).filter((b) => isVis(b) && b.getBoundingClientRect().height >= 16)
      if (barBtns.length >= 2) {
        const tops = barBtns.map((b) => Math.round(b.getBoundingClientRect().top))
        const span = Math.max(...tops) - Math.min(...tops)
        if (span > 16) {
          toolbarWrap.push(`工具栏按钮掉入第二行（顶边差 ${span}px，宽 ${Math.round(bar.getBoundingClientRect().width)}px）`)
        }
      }
      if (bar.scrollWidth > bar.clientWidth + 2) {
        toolbarWrap.push(`工具栏横向溢出 scrollW=${Math.round(bar.scrollWidth)} > clientW=${Math.round(bar.clientWidth)}`)
      }
    }

    // 5. 文本/数字非省略号硬切
    const textNodes = Array.from(root.querySelectorAll('.categories button, .clip-badge, .file-meta, .routing-rule-info, .expenses-trend-bar-label, .dhl-hero-num, .mono-val, .expenses-panel header + div span'))
    for (const n of textNodes) {
      if (textCut.length >= 10 || !isVis(n)) continue
      const nr = n.getBoundingClientRect()
      if (isScrolledOutY(n, nr)) continue
      const nst = getComputedStyle(n)
      if (n.clientWidth > 8 && n.scrollWidth > n.clientWidth + 3 && nst.textOverflow !== 'ellipsis') {
        textCut.push(`${desc(n)} 文本硬切 (${Math.round(n.scrollWidth)}>${Math.round(n.clientWidth)}px)`)
      }
    }

    // 6. 搜索框高度 >= 24px（识别 GlassSearch 及全仓复合外框）且内层 input 零边框/阴影/轮廓
    for (const input of Array.from(root.querySelectorAll('input[type="search"], input[placeholder*="搜索"], input[placeholder*="筛选"], .glass-search-box input, .lg-glass-input input, .search-box input, .clip-popup-search input'))) {
      if (!isVis(input)) continue
      const ist = getComputedStyle(input)
      const wrapper = input.closest('.glass-search-box, .app-search-box, .lg-glass-input, .lg-glass-search, .search-box, .clip-popup-search, [data-dhl-part="input"], [data-dhl-part="search"]')
        || ((input.classList.contains('dhl-bare-input') || ist.backgroundColor === 'rgba(0, 0, 0, 0)') ? input.parentElement : null)
      const targetRect = wrapper ? wrapper.getBoundingClientRect() : input.getBoundingClientRect()
      if (targetRect.height < 24) {
        searchIssues.push(`${desc(wrapper || input)} 外框高度仅 ${Math.round(targetRect.height)}px (<24px)`)
      }
      if (wrapper) {
        const maxBd = Math.max(
          ist.borderTopStyle === 'none' ? 0 : parseFloat(ist.borderTopWidth) || 0,
          ist.borderRightStyle === 'none' ? 0 : parseFloat(ist.borderRightWidth) || 0,
          ist.borderBottomStyle === 'none' ? 0 : parseFloat(ist.borderBottomWidth) || 0,
          ist.borderLeftStyle === 'none' ? 0 : parseFloat(ist.borderLeftWidth) || 0
        )
        const hasShadow = ist.boxShadow && ist.boxShadow !== 'none'
        const hasOutline = ist.outlineStyle !== 'none' && (parseFloat(ist.outlineWidth) || 0) > 0.5
        if (maxBd > 0.5 || hasShadow || hasOutline) {
          searchIssues.push(`${desc(input)} 复合搜索框内层 input 含多余边框/阴影 (bd=${maxBd}px, sh=${hasShadow}, ol=${hasOutline})`)
        }
      }
    }

    // 7. 分页死白空洞与透明指示圆点
    for (const pager of Array.from(root.querySelectorAll('.paged-strip'))) {
      if (!isVis(pager)) continue
      const dots = Array.from(pager.querySelectorAll('.paged-strip-dot, [role="tablist"] button[role="tab"]')).filter(isVis)
      const transparentDots = dots.filter((d) => {
        const bg = getComputedStyle(d).backgroundColor
        const m = bg.match(/rgba?\([^,]+,[^,]+,[^,]+,\s*([\d.]+)/)
        return m ? Number(m[1]) <= 0.05 : false
      }).length
      if (transparentDots > 0) {
        paginationIssues.push(`分页指示点透明隐身 (${transparentDots}/${dots.length})`)
      }
      const nextBtn = pager.querySelector('button[aria-label="下一页"]')
      const hasMore = Boolean(nextBtn && !nextBtn.disabled && nextBtn.getAttribute('aria-disabled') !== 'true')
      if (hasMore && pager.previousElementSibling) {
        const listEl = pager.previousElementSibling
        const listR = listEl.getBoundingClientRect()
        const rows = Array.from(listEl.children).filter((c) => c instanceof HTMLElement && isVis(c))
        if (rows.length >= 1) {
          const hs = rows.map((x) => x.getBoundingClientRect().height).sort((a, b) => a - b)
          const med = hs[Math.floor((hs.length - 1) / 2)]
          const lst = getComputedStyle(listEl)
          const gap = parseFloat(lst.rowGap || lst.gap || '0') || 0
          const dead = Math.round(listR.bottom - rows[rows.length - 1].getBoundingClientRect().bottom)
          if (med > 12 && dead > med * 1.15 + gap) {
            paginationIssues.push(`仍有下一页但列表底部死白空洞 ${dead}px（单行中位高 ${Math.round(med)}px + gap ${Math.round(gap)}px）`)
          }
        }
      }
    }

    return {
      label: lbl,
      controlCount: ctrls.length,
      clipped,
      overlapped,
      occluded,
      toolbarWrap,
      textCut,
      searchIssues,
      paginationIssues
    }
  }, { lbl: label, sel: rootSel, options: opts })
}

export async function runProbeLayout(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const audits = []
  const unhandledCommands = new Set()

  const pushAuditIssues = async (page, res, clip) => {
    audits.push(res)
    const groups = [
      ['clipped', 'L2', '裁切/越界'],
      ['overlapped', 'L2', '控件重叠'],
      ['occluded', 'L2', '控件被遮挡'],
      ['toolbarWrap', 'L2', '工具栏折行/溢出'],
      ['textCut', 'L3', '文本/数字硬切'],
      ['searchIssues', 'L3', '搜索框规范违背'],
      ['paginationIssues', 'L3', '分页空洞/透明圆点']
    ]
    let shot = null
    for (const [key, sev, desc] of groups) {
      const list = res[key]
      if (!list || list.length === 0) continue
      if (!shot) shot = await saveShot(page, ctx, `E_layout_${res.label}`, clip)
      issues.push(makeIssue('layout', sev, `layout-${res.label}-${key}`, `${res.label}：${desc}（${list.length} 处）`, list.slice(0, 5).join('；'), { shot }))
    }
  }

  const runBarLayout = async (scale) => {
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: true, islandAppearance: { scale } }
    })
    try {
      const navPages = ['applications', 'notifications', 'clipboard', 'translation', 'audio', 'pack', 'routing', 'sticky', 'expenses']
      for (const p of navPages) {
        await clickIslandNav(page, p)
        await page.waitForTimeout(130)
        await waitRafs(page, 2)
        const clip = await getIslandClip(page)
        const res = await runPageGeometryAudit(page, `bar_${scale}_${p}`, '.island')
        await pushAuditIssues(page, res, clip)

        // 125% 缩放下核查便签主新建输入栏可见
        if (scale === 125 && p === 'sticky') {
          const newBarOk = await page.evaluate(() => {
            const isl = document.querySelector('.island')
            // 精确取新建栏（旧写法会取到首条条目的 textarea）；新建栏缺失本身也算失败
            const input = document.querySelector('[data-dhl-part="sticky-quick-add"]')
            if (!isl) return true
            if (!input) return false
            const ir = isl.getBoundingClientRect()
            const r = input.getBoundingClientRect()
            return r.bottom <= ir.bottom + 1 && r.top >= ir.top - 1
          })
          if (!newBarOk) {
            const shot = await saveShot(page, ctx, 'E_layout_bar_125_sticky_newbar', clip)
            issues.push(makeIssue('layout', 'L2', 'sticky-125-newbar-clipped', '125% 缩放下便签主新建栏掉出灵动岛可视区', '新建输入栏超出 .island 底部边界', { shot }))
          }
        }

        if (scale === 100) {
          if (p === 'clipboard') {
            await page.evaluate(() => {
              const firstRow = document.querySelector('.clip-item, .clip-row, .clip-list > *')
              if (firstRow) firstRow.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
            })
            await page.waitForTimeout(80)
            await page.evaluate(() => {
              Array.from(document.querySelectorAll('.clipboard-pop button, .clipboard-panel button, [role="tab"]')).find((b) => /短语/.test(b.textContent || ''))?.click()
            })
            await page.waitForTimeout(120)
            await pushAuditIssues(page, await runPageGeometryAudit(page, 'bar_100_clipboard_snippets', '.island'), clip)

            await clickIslandNav(page, 'applications')
            await page.waitForTimeout(120)
            const staleTips = await page.evaluate(() =>
              Array.from(document.querySelectorAll('.overflow-tooltip, [role="tooltip"], .dhl-tooltip'))
                .filter((el) => {
                  const st = getComputedStyle(el)
                  const r = el.getBoundingClientRect()
                  return st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.05 && r.width > 4 && r.height > 4
                }).length
            )
            if (staleTips > 0) {
              const shot = await saveShot(page, ctx, 'E_layout_stale_tooltip', clip)
              issues.push(makeIssue('layout', 'L2', 'stale-tooltip-after-nav', '剪贴板切页后存在残留 Tooltip', `检测到 ${staleTips} 个未销毁可见 Tooltip`, { shot }))
            }
          }
          if (p === 'routing') {
            for (const [idx, kw] of [[1, '规则'], [2, '订阅|出口池|节点池'], [3, '流量']]) {
              const clicked = await page.evaluate((pattern) => {
                const re = new RegExp(pattern)
                const b = Array.from(document.querySelectorAll('.routing-panel button, .routing-panel [role="tab"]')).find((x) => re.test(x.textContent || ''))
                if (b) { b.click(); return true }
                return false
              }, kw)
              if (clicked) {
                await page.waitForTimeout(130)
                await pushAuditIssues(page, await runPageGeometryAudit(page, `bar_100_routing_tab${idx}`, '.island'), clip)
              }
            }
          }
          if (p === 'expenses') {
            const subClicked = await page.evaluate(() => {
              const b = Array.from(document.querySelectorAll('.expenses-panel button, .expenses-panel [role="tab"]')).find((x) => /订阅/.test(x.textContent || ''))
              if (b) { b.click(); return true }
              return false
            })
            if (subClicked) {
              await page.waitForTimeout(120)
              await pushAuditIssues(page, await runPageGeometryAudit(page, 'bar_100_expenses_subs', '.island'), clip)
            }
          }
        }
      }
      errors.forEach((e, i) => issues.push(makeIssue('layout', 'L2', `layout-bar${scale}-err-${i}`, `bar@${scale}% 运行时错误`, e)))
      for (const cmd of await readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await context.close()
    }
  }

  const runSettingsLayout = async () => {
    // 设置页保持动效开启，以便验证真实的 ThemedSelect .rb-glide-pill 悬停滑块对齐
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'settings',
      uiOverrides: { islandReducedMotion: false }
    })
    try {
      const secButtons = await page.evaluate(() =>
        Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item')).map((b) => (b.textContent || '').trim())
      )
      for (const secName of secButtons) {
        await page.evaluate((n) => {
          Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item')).find((x) => (x.textContent || '').trim() === n)?.click()
        }, secName)
        await page.waitForTimeout(150)
        await waitRafs(page, 2)
        await pushAuditIssues(page, await runPageGeometryAudit(page, `settings_${secName}`, '.win, body'))

        const trigger = page.locator('[data-dhl-part="select-trigger"]:visible').first()
        if ((await trigger.count()) > 0 && !audits.some((a) => a.label === 'themed_select_check')) {
          await trigger.click()
          await page.waitForTimeout(160)
          const opts = page.locator('.themed-select-menu [role="option"]')
          if ((await opts.count()) >= 2) {
            await opts.nth(1).hover()
            await page.waitForTimeout(260)
            const diff = await page.evaluate(() => {
              const menu = document.querySelector('.themed-select-menu')
              const pill = menu?.querySelector('.rb-glide-pill')
              const opt = menu?.querySelector('[data-option-index="1"]')
              if (!pill || !opt) return null
              const pr = pill.getBoundingClientRect()
              const or = opt.getBoundingClientRect()
              return {
                dx: Number(Math.abs(pr.left - or.left).toFixed(2)),
                dw: Number(Math.abs(pr.width - or.width).toFixed(2)),
                pill: [Math.round(pr.left), Math.round(pr.width)],
                opt: [Math.round(or.left), Math.round(or.width)]
              }
            })
            audits.push({ label: 'themed_select_check', diff })
            if (diff && (diff.dx > 1.5 || diff.dw > 1.5)) {
              const shot = await saveShot(page, ctx, 'E_layout_themed_select_misalign')
              issues.push(makeIssue('layout', 'L3', 'themed-select-glide-misalign', 'ThemedSelect 悬停滑块与选项对齐偏差超标', `dx=${diff.dx}px, dw=${diff.dw}px（pill=${JSON.stringify(diff.pill)}, opt=${JSON.stringify(diff.opt)}）`, { shot }))
            }
          }
          await page.keyboard.press('Escape')
          await page.waitForTimeout(80)
        }
      }
      // 设置分区首次访问后应保留本地草稿；隐藏分区必须退出焦点顺序并停止活动副作用。
      const clickSettingsSection = async (name) => {
        await page.evaluate((label) => {
          const button = Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item'))
            .find((node) => (node.textContent || '').trim() === label)
          button?.click()
        }, name)
        await page.waitForTimeout(360)
        await waitRafs(page, 2)
      }
      await clickSettingsSection('应用与快捷键')
      await page.locator('#app-search').fill('状态保留校验')
      const addAppButton = page.getByRole('button', { name: /添加应用/ }).first()
      await addAppButton.click()
      await page.getByLabel('网址').fill('https://state-preserve.example')
      await page.getByLabel('显示名称（可选）').fill('状态保留应用')
      await clickSettingsSection('外观')
      const hiddenState = await page.evaluate(() => {
        const panel = document.querySelector('[data-section="apps"]')
        if (!(panel instanceof HTMLElement)) return null
        const focusable = Array.from(panel.querySelectorAll('button, input, select, textarea, [tabindex]'))
          .filter((node) => node instanceof HTMLElement && !node.hasAttribute('disabled') && node.tabIndex >= 0 && node.getClientRects().length > 0)
        return {
          hidden: panel.hidden,
          inert: panel.inert,
          ariaHidden: panel.getAttribute('aria-hidden'),
          focusable: focusable.length,
        }
      })
      await clickSettingsSection('应用与快捷键')
      const restoredDraft = await page.evaluate(() => ({
        query: document.querySelector('#app-search')?.value ?? null,
        linkTarget: document.querySelector('#add-app-options input[type="url"]')?.value ?? null,
        linkName: document.querySelector('#add-app-options label:nth-of-type(2) input')?.value ?? null,
        panelHidden: document.querySelector('[data-section="apps"]')?.hidden ?? null,
      }))
      const draftPass =
        hiddenState?.hidden === true &&
        hiddenState?.inert === true &&
        hiddenState?.ariaHidden === 'true' &&
        hiddenState?.focusable === 0 &&
        restoredDraft.query === '状态保留校验' &&
        restoredDraft.linkTarget === 'https://state-preserve.example' &&
        restoredDraft.linkName === '状态保留应用' &&
        restoredDraft.panelHidden === false
      audits.push({ label: 'settings_section_draft_preserved', hiddenState, restoredDraft })
      if (!draftPass) {
        const shot = await saveShot(page, ctx, 'E_layout_settings_draft_lost')
        issues.push(makeIssue('layout', 'L1', 'settings-section-draft-lost', '设置分区切换后应用搜索或添加链接草稿丢失', JSON.stringify({ hiddenState, restoredDraft }), { shot }))
      }

      errors.forEach((e, i) => issues.push(makeIssue('layout', 'L2', `layout-settings-err-${i}`, 'settings 运行时错误', e)))
      for (const cmd of await readUnhandled()) unhandledCommands.add(`settings:${cmd}`)
    } finally {
      await context.close()
    }
  }

  const runSubLayouts = ['clipboard-popup', 'sticky-note-1', 'alt-tab-switcher', 'translation'].map(async (label) => {
    const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: label,
      uiOverrides: { islandReducedMotion: true }
    })
    try {
      // 多窗口并行加载时首帧样式可能未就绪：等字体就绪且根布局连续稳定后再量，断言阈值不变
      await page.evaluate(async () => {
        await document.fonts.ready
        const read = () => Array.from(document.querySelectorAll('button, textarea')).map((el) => Math.round(el.getBoundingClientRect().bottom)).join()
        let prev = read()
        for (let i = 0, same = 0; i < 40 && same < 4; i++) {
          await new Promise((ok) => setTimeout(ok, 50))
          const next = read()
          same = next === prev ? same + 1 : 0
          prev = next
        }
      })
      const sr = await runPageGeometryAudit(page, `sub_${label}`, 'body', { isCoverFlow: label === 'alt-tab-switcher' })
      await pushAuditIssues(page, sr)
      errors.forEach((e, i) => issues.push(makeIssue('layout', 'L2', `layout-${label}-err-${i}`, `${label} 运行时错误`, e)))
      for (const cmd of await readUnhandled()) unhandledCommands.add(`${label}:${cmd}`)
    } finally {
      await context.close()
    }
  })

  await Promise.all([runBarLayout(100), runBarLayout(125), runSettingsLayout(), ...runSubLayouts])

  return {
    name: 'layout',
    title: '探针 E：全页面 & 全副窗真实排版几何量尺',
    elapsedMs: Date.now() - t0,
    checked: audits.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: { totalAudits: audits.length }
  }
}

/* ==================== 探针 F：跨 5 套主题真实渲染 WCAG 对比度与安全红线体检 ==================== */

export async function runProbeTheme(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const summary = []
  const unhandledCommands = new Set()
  const themes = [...loadAllRepresentativeThemes(), GRAPHITE_LIGHT_THEME]

  const measureColorsScript = () => {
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
      return [
        top[0] * a + bottom[0] * (1 - a),
        top[1] * a + bottom[1] * (1 - a),
        top[2] * a + bottom[2] * (1 - a),
        1
      ]
    }
    // 真实读取当前主题基底色（lumina 默认为深色！仅 data-lumina-tone="light" 才是浅色）
    const rootDs = document.documentElement.dataset
    const themeBase = resolveCssVarColor([
      '--z-expanded-bg',
      '--custom-shell-bg',
      '--surface',
      '--page-bg'
    ])
    const isLightBase = rootDs.theme === 'lumina'
      ? rootDs.luminaTone === 'light'
      : rootDs.tone === 'light'
        ? true
        : themeBase
          ? (0.2126 * themeBase[0] + 0.7152 * themeBase[1] + 0.0722 * themeBase[2]) > 140
          : false
    const fallbackBase = themeBase
      ? [themeBase[0], themeBase[1], themeBase[2], 1]
      : (isLightBase ? [242, 244, 248, 1] : [22, 23, 30, 1])

    const findGlassLensUnder = (el) => {
      const host = el.closest('nav, .drow, .seg, .categories')
      if (!host) return null
      const r = el.getBoundingClientRect()
      const cx = r.left + r.width / 2
      const cy = r.top + r.height / 2
      const lenses = Array.from(host.querySelectorAll('.glass-lens-host, .seg-thumb, .overflow-chip-spring-pill'))
      for (const ln of lenses) {
        const st = getComputedStyle(ln)
        if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) < 0.25) continue
        const lr = ln.getBoundingClientRect()
        if (cx >= lr.left - 1 && cx <= lr.right + 1 && cy >= lr.top - 1 && cy <= lr.bottom + 1) {
          const c = extractBg(st)
          if (c && c[3] > 0.05) return c
        }
      }
      return null
    }

    const resolveEffectiveBg = (el) => {
      const layers = []
      const selfBg = extractBg(getComputedStyle(el))
      if (selfBg) {
        layers.push(selfBg)
      } else {
        const lens = findGlassLensUnder(el)
        if (lens) layers.push(lens)
      }
      let cur = el.parentElement
      while (cur && cur !== document.documentElement) {
        const c = extractBg(getComputedStyle(cur))
        if (c) layers.push(c)
        if (c && c[3] >= 0.99) break
        // notch 形态背景画在 .liquid-skin-backdrop-fill 或 SVG .skin-fill 上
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
      for (let i = layers.length - 1; i >= 0; i--) {
        base = blend(layers[i], base)
      }
      return base
    }
    const lum = (c) => {
      const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4) }
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2])
    }
    const contrast = (c1, c2) => {
      const l1 = lum(c1), l2 = lum(c2)
      return Number(((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(2))
    }
    const colorDist = (c1, c2) => Math.round(Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]))

    const checkPair = (name, el, minRatio, kind = 'text') => {
      if (!el) return null
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) return null
      const st = getComputedStyle(el)
      const bg = resolveEffectiveBg(el)
      if (kind === 'switch-track') {
        const selfBg = extractBg(st) || bg
        const effTrack = blend(selfBg, resolveEffectiveBg(el.parentElement))
        const rowBg = resolveEffectiveBg(el.closest('.set-row, .row, [role="region"]') || el.parentElement)
        const bdColor = parseColor(st.borderTopColor)
        const bdW = st.borderTopStyle === 'none' ? 0 : parseFloat(st.borderTopWidth) || 0
        const trackRatio = contrast(effTrack, rowBg)
        const bdDist = bdColor && bdW > 0 ? colorDist(blend(bdColor, rowBg), rowBg) : 0
        const pass = trackRatio >= 1.35 || bdDist >= 26
        return { name, pass, trackRatio, bdDist, track: effTrack.slice(0, 3).map(Math.round), rowBg: rowBg.slice(0, 3).map(Math.round) }
      }
      const fgRaw = parseColor(st.color) || (isLightBase ? [20, 20, 24, 1] : [240, 240, 242, 1])
      const fg = fgRaw[3] < 0.99 ? blend(fgRaw, bg) : fgRaw
      const ratio = contrast(fg, bg)
      return { name, pass: ratio >= minRatio, ratio, minRatio, fg: fg.slice(0, 3).map(Math.round), bg: bg.slice(0, 3).map(Math.round) }
    }

    return { checkPair, resolveEffectiveBg, contrast, parseColor, fallbackBase, isLightBase }
  }

  const runSingleTheme = async (theme) => {
    const themeInit = theme.kind === 'custom' ? { vars: theme.vars, v3: theme.v3 } : null
    const checks = []

    const barJob = (async () => {
      const bar = await openMockWindow(browser, baseUrl, fixtures, {
        windowLabel: 'bar',
        initialThemeStorage: themeInit,
        colorScheme: theme.colorScheme,
        uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: theme.themeMode, islandReducedMotion: true }
      })
      try {
        const barRes = await bar.page.evaluate((helperSrc) => {
          const { checkPair } = eval(`(${helperSrc})`)()
          const out = []
          const notch = document.querySelector('.island.shape-notch')
          if (notch) {
            const nst = getComputedStyle(notch)
            const bw = ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].map((k) => parseFloat(nst[k]) || 0)
            const maxBw = Math.max(...bw)
            const outlineW = nst.outlineStyle === 'none' ? 0 : parseFloat(nst.outlineWidth) || 0
            const hasShadow = nst.boxShadow && nst.boxShadow !== 'none'
            out.push({ name: 'notch_shell_clean', pass: maxBw === 0 && outlineW === 0 && !hasShadow, maxBw, outlineW, boxShadow: nst.boxShadow })
          }
          const activeNav = document.querySelector('nav[aria-label="灵动岛功能"] button.selected, nav[aria-label="灵动岛功能"] [data-active="true"]')
          if (activeNav) out.push(checkPair('island_topbar_active_icon', activeNav, 3.0))
          const appName = document.querySelector('.app-tile, .app-grid button, .dhl-page-title')
          if (appName) out.push(checkPair('island_primary_text', appName, 4.5))
          return out.filter(Boolean)
        }, measureColorsScript.toString())

        checks.push(...barRes.map((c) => ({ window: 'bar', ...c })))
        for (const c of barRes) {
          if (!c.pass) {
            const shot = await saveShot(bar.page, ctx, `F_theme_${theme.id}_bar_${c.name}`, await getIslandClip(bar.page))
            issues.push(makeIssue('theme', c.name === 'notch_shell_clean' ? 'L1' : 'L2', `theme-${theme.id}-bar-${c.name}`, `[${theme.label}] 灵动岛 ${c.name} 未通过`, JSON.stringify(c), { shot }))
          }
        }
        for (const cmd of await bar.readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
      } finally {
        await bar.context.close()
      }
    })()

    const settingsJob = (async () => {
      const settings = await openMockWindow(browser, baseUrl, fixtures, {
        windowLabel: 'settings',
        initialThemeStorage: themeInit,
        colorScheme: theme.colorScheme,
        uiOverrides: { theme: theme.themeMode, islandReducedMotion: true }
      })
      try {
        await settings.page.evaluate(() => {
          Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item'))
            .find((b) => (b.textContent || '').trim() === '外观')?.click()
        })
        await settings.page.waitForTimeout(140)
        await settings.page.evaluate(() => {
          const details = Array.from(document.querySelectorAll('details, summary, button')).find((el) => /自定义外观|自定义主题|高级调色/.test(el.textContent || ''))
          if (details && details.tagName === 'SUMMARY' && !details.parentElement?.open) details.click()
          else if (details && details.tagName === 'BUTTON' && details.getAttribute('aria-expanded') === 'false') details.click()
        })
        await settings.page.waitForTimeout(140)

        const sRes = await settings.page.evaluate((helperSrc) => {
          const { checkPair } = eval(`(${helperSrc})`)()
          const out = []
          const mark = (name, el) => {
            if (el) el.setAttribute('data-theme-audit-key', name)
            return el
          }
          const titleEl = mark('settings_primary_text', document.querySelector('.main-head h2, #settings-title'))
          if (titleEl) out.push(checkPair('settings_primary_text', titleEl, 4.5))
          const subText = mark('settings_secondary_text', document.querySelector('.settings-ui .text-ink-2'))
          if (subText) out.push(checkPair('settings_secondary_text', subText, 3.0))
          const tertiaryDesc = mark('settings_tertiary_desc_text', document.querySelector('.settings-ui .set-desc, .settings-ui .nav-group-label'))
          if (tertiaryDesc) out.push(checkPair('settings_tertiary_desc_text', tertiaryDesc, 3.0))
          const activeNav = document.querySelector('nav[aria-label="设置分区"] button.is-active')
          if (activeNav) {
            mark('settings_sidebar_active_text', activeNav)
            out.push(checkPair('settings_sidebar_active_text', activeNav, 3.0))
            const activeIcon = mark('settings_sidebar_active_icon', activeNav.querySelector('svg'))
            if (activeIcon) out.push(checkPair('settings_sidebar_active_icon', activeIcon, 3.0))
          }
          const primaryBtn = mark('settings_primary_button', document.querySelector('.dhl-btn-primary, button[data-variant="primary"]'))
          if (primaryBtn) out.push(checkPair('settings_primary_button', primaryBtn, 3.0))
          const offSwitch = mark('settings_off_switch_track', Array.from(document.querySelectorAll('[role="switch"][aria-checked="false"], .motion-switch:not(.is-on), .switch:not(.is-on)'))
            .find((el) => {
              const r = el.getBoundingClientRect()
              return r.width >= 20 && r.height >= 12
            }))
          if (offSwitch) out.push(checkPair('settings_off_switch_track', offSwitch, 1.35, 'switch-track'))

          const resetBtn = document.querySelector('[data-theme-reset-safe="1"]')
          if (resetBtn) {
            resetBtn.setAttribute('data-theme-audit-key', 'theme_reset_safe_visible')
            resetBtn.scrollIntoView({ block: 'center' })
            const r = resetBtn.getBoundingClientRect()
            const st = getComputedStyle(resetBtn)
            const visible = st.display !== 'none' && st.visibility !== 'hidden' && Number(st.opacity) > 0.5 && r.width >= 24 && r.height >= 20
            const pair = checkPair('theme_reset_safe_btn', resetBtn, 3.0)
            out.push({ name: 'theme_reset_safe_visible', pass: visible && Boolean(pair?.pass), visible, size: [Math.round(r.width), Math.round(r.height)], ...(pair || {}) })
          }
          return out.filter(Boolean)
        }, measureColorsScript.toString())

        checks.push(...sRes.map((c) => ({ window: 'settings', ...c })))
        for (const c of sRes) {
          if (!c.pass) {
            // 截图前将问题控件滚入视野中央，确保证据截图直观可见真实缺陷
            await settings.page.evaluate((auditKey) => {
              const el = document.querySelector(`[data-theme-audit-key="${auditKey}"]`)
              if (el) el.scrollIntoView({ block: 'center', behavior: 'instant' })
            }, c.name)
            await settings.page.waitForTimeout(60)
            const shot = await saveShot(settings.page, ctx, `F_theme_${theme.id}_settings_${c.name}`)
            issues.push(makeIssue('theme', c.name.includes('reset_safe') ? 'L1' : 'L2', `theme-${theme.id}-settings-${c.name}`, `[${theme.label}] 设置窗 ${c.name} 未通过`, JSON.stringify(c), { shot }))
          }
        }
        for (const cmd of await settings.readUnhandled()) unhandledCommands.add(`settings:${cmd}`)
      } finally {
        await settings.context.close()
      }
    })()

    const subJobs = ['clipboard-popup', 'alt-tab-switcher', 'sticky-note-1'].map(async (subLabel) => {
      const sub = await openMockWindow(browser, baseUrl, fixtures, {
        windowLabel: subLabel,
        initialThemeStorage: themeInit,
        colorScheme: theme.colorScheme,
        uiOverrides: { theme: theme.themeMode, islandReducedMotion: true },
        settleMs: 90,
        afterSignalMs: 60
      })
      try {
        const bgCheck = await sub.page.evaluate(() => {
          const isOpaque = (el) => {
            const bg = getComputedStyle(el).backgroundColor
            const m = bg.match(/rgba?\([^,]+,[^,]+,[^,]+(?:,\s*([\d.]+))?/)
            if (!m) return { opaque: false, bg }
            const a = m[1] === undefined ? 1 : Number(m[1])
            return { opaque: a > 0.05, bg, a }
          }
          const html = isOpaque(document.documentElement)
          const body = isOpaque(document.body)
          const app = document.getElementById('app') ? isOpaque(document.getElementById('app')) : { opaque: false }
          return { html, body, app, pass: !html.opaque && !body.opaque && !app.opaque }
        })
        checks.push({ window: subLabel, name: 'transparent_root', ...bgCheck })
        if (!bgCheck.pass) {
          const shot = await saveShot(sub.page, ctx, `F_theme_${theme.id}_${subLabel}_opaque`)
          issues.push(makeIssue('theme', 'L1', `theme-${theme.id}-${subLabel}-opaque`, `[${theme.label}] 透明副窗 ${subLabel} 根节点出现实底`, JSON.stringify(bgCheck), { shot }))
        }
      } finally {
        await sub.context.close()
      }
    })

    await Promise.all([barJob, settingsJob, ...subJobs])
    summary.push({ theme: theme.label, id: theme.id, totalChecks: checks.length, failed: checks.filter((c) => !c.pass).length })
  }

  // 分两批并发（3 + 2）平衡速度与 Edge 内存
  await Promise.all(themes.slice(0, 3).map(runSingleTheme))
  await Promise.all(themes.slice(3).map(runSingleTheme))

  // 极简石墨浅色：全窗口逐字对比度、几何溢出、明暗开关与跟随系统
  const graphiteLight = await runGraphiteLightChecks(browser, baseUrl, fixtures, ctx, {
    openMockWindow,
    clickIslandNav,
    getIslandClip,
    saveShot,
    makeIssue,
    runPageGeometryAudit
  })
  issues.push(...graphiteLight.issues)
  summary.push({
    theme: '极简石墨浅色·全窗口',
    id: 'dark-light-deep',
    totalChecks: graphiteLight.checks.length,
    failed: graphiteLight.checks.filter((c) => !c.pass).length
  })

  return {
    name: 'theme',
    title: '探针 F：5 套主题真实渲染 WCAG 对比度与安全红线体检',
    elapsedMs: Date.now() - t0,
    checked: summary.reduce((a, b) => a + b.totalChecks, 0),
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: summary
  }
}

/* ==================== 探针 G：交互守卫与防误触检测 ==================== */

export async function runProbeGuard(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const checks = []
  const unhandledCommands = new Set()

  const barJob = (async () => {
    const bar = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: 'dark' }
    })
    try {
      const ctxGuard = await bar.page.evaluate(() => {
        const nonEditable = document.querySelector('.island-chrome, .island') || document.body
        const ev1 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        nonEditable.dispatchEvent(ev1)

        const tmpInput = document.createElement('input')
        tmpInput.type = 'text'
        document.body.appendChild(tmpInput)
        const ev2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        tmpInput.dispatchEvent(ev2)
        tmpInput.remove()

        const tmpArea = document.createElement('textarea')
        document.body.appendChild(tmpArea)
        const ev3 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
        tmpArea.dispatchEvent(ev3)
        tmpArea.remove()

        return {
          nonEditableBlocked: ev1.defaultPrevented,
          inputAllowed: !ev2.defaultPrevented,
          textareaAllowed: !ev3.defaultPrevented
        }
      })
      checks.push({ name: 'contextmenu_guard', ...ctxGuard })
      if (!ctxGuard.nonEditableBlocked || !ctxGuard.inputAllowed || !ctxGuard.textareaAllowed) {
        issues.push(makeIssue('guard', 'L2', 'guard-contextmenu', '右键菜单守卫行为异常', JSON.stringify(ctxGuard)))
      }

      await bar.page.evaluate(() => {
        window.__TAURI_MOCK__.emit('island-orca-pulse', {
          id: 'pulse-test-1',
          sessionId: 'sess-test-1',
          phase: 'done',
          projectName: 'DesktopHub-Lite',
          title: '测试完成脉冲',
          summary: '验证展开态零遮挡顶栏 9 分类',
          tooltip: '完成通知',
          timestampMs: Date.now()
        })
      })
      for (const ms of [50, 200, 500]) {
        await bar.page.waitForTimeout(ms === 50 ? 50 : ms === 200 ? 150 : 300)
        const navCheck = await bar.page.evaluate(() => {
          const btns = Array.from(document.querySelectorAll('nav[aria-label="灵动岛功能"] button'))
            .filter((b) => !b.classList.contains('more-slot') && (b.getAttribute('aria-label') || '') !== '更多')
          const blocked = []
          for (const b of btns) {
            const r = b.getBoundingClientRect()
            if (r.width < 12 || r.height < 12) {
              blocked.push(`${b.getAttribute('aria-label') || 'btn'}(不可见)`)
              continue
            }
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
            if (!hit || (hit !== b && !b.contains(hit))) {
              blocked.push(`${b.getAttribute('aria-label') || 'btn'}(被 ${hit?.tagName.toLowerCase()}.${String(hit?.className || '').slice(0, 24)} 遮挡)`)
            }
          }
          return { count: btns.length, blocked }
        })
        checks.push({ name: `orca_pulse_nav_${ms}ms`, ...navCheck })
        if (navCheck.count < 9 || navCheck.blocked.length > 0) {
          const shot = await saveShot(bar.page, ctx, `G_guard_orca_pulse_${ms}ms`, await getIslandClip(bar.page))
          issues.push(makeIssue('guard', 'L1', `guard-orca-pulse-${ms}ms`, `展开态触发 Orca 脉冲后(${ms}ms)顶栏分类按钮被遮挡/缺失`, `可见按钮=${navCheck.count}/9，异常=${navCheck.blocked.join('；')}`, { shot }))
          break
        }
      }
      for (const cmd of await bar.readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await bar.context.close()
    }
  })()

  const settingsJob = (async () => {
    const settings = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'settings',
      uiOverrides: { islandAppearance: { hideFromCapture: false } }
    })
    try {
      await settings.page.evaluate(() => {
        Array.from(document.querySelectorAll('nav[aria-label="设置分区"] button.nav-item'))
          .find((b) => (b.textContent || '').trim() === '外观')?.click()
      })
      await settings.page.waitForTimeout(160)

      const syncCheck = await settings.page.evaluate(async () => {
        // 精准匹配 DesktopFeatures.tsx 会议/录屏隐身开关
        const rows = Array.from(document.querySelectorAll('[role="region"][aria-label="停靠与行为"] label, [role="region"][aria-label="停靠与行为"] .set-row, .appearance-clean label, .appearance-clean .set-row'))
        const row = rows.find((el) => /会议|录屏隐身|共享屏幕/.test(el.textContent || '') && el.querySelector('input[type="checkbox"], button[role="switch"], .motion-switch'))
        const ctrl = row?.querySelector('input[type="checkbox"], button[role="switch"]') || row?.querySelector('button')
        if (!ctrl) return { found: false, rowCount: rows.length }
        const readState = () => ({
          badge: Boolean(document.querySelector('.capture-hidden-badge')),
          bar: Boolean(document.querySelector('.privacy-thin-bar')),
          checked: ctrl.getAttribute('aria-checked') === 'true' || Boolean(ctrl.checked)
        })
        const before = readState()
        ctrl.click()
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const nextFrameOn = readState()
        await new Promise((r) => setTimeout(r, 120))
        const afterOn = readState()
        ctrl.click()
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const nextFrameOff = readState()
        await new Promise((r) => setTimeout(r, 120))
        const afterOff = readState()
        return { found: true, before, nextFrameOn, afterOn, nextFrameOff, afterOff }
      })
      checks.push({ name: 'meeting_privacy_sync', ...syncCheck })
      if (!syncCheck.found) {
        issues.push(makeIssue('guard', 'L3', 'guard-meeting-privacy-not-found', '未能定位会议隐身开关控件', JSON.stringify(syncCheck)))
      } else {
        const consistent = (st) => st.badge === st.checked && st.bar === st.checked
        if (!consistent(syncCheck.afterOn) || !consistent(syncCheck.afterOff) || syncCheck.afterOn.checked === syncCheck.before.checked) {
          const shot = await saveShot(settings.page, ctx, 'G_guard_meeting_privacy_desync')
          issues.push(makeIssue('guard', 'L2', 'guard-meeting-privacy-desync', '会议隐身开关与顶栏徽标/提示条状态不同步', JSON.stringify(syncCheck), { shot }))
        }
      }
      for (const cmd of await settings.readUnhandled()) unhandledCommands.add(`settings:${cmd}`)
    } finally {
      await settings.context.close()
    }
  })()

  const fileDropExpandedJob = (async () => {
    const shelfFixtures = JSON.parse(JSON.stringify(fixtures))
    shelfFixtures.shelf = {
      entries: (fixtures.shelf?.entries || []).slice(0, 2),
      undoCount: fixtures.shelf?.undoCount || 0
    }
    const bar = await openMockWindow(browser, baseUrl, shelfFixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: true, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
    })
    try {
      await bar.page.evaluate(() => {
        Array.from(document.querySelectorAll('button, [role="tab"]')).find((b) => /文件中转|中转站/.test(b.textContent || ''))?.click()
      })
      await bar.page.waitForSelector('.file-shelf', { timeout: 4000 })
      await bar.page.waitForTimeout(120)
      const xlsxPath = 'D:\\qqDownload\\导入模板.xlsx'
      const before = await bar.page.evaluate(() => ({
        selectCount: window.__TAURI_MOCK__.getInvokeCount('select_island_page'),
        addCount: window.__TAURI_MOCK__.getInvokeCount('add_shelf_files')
      }))
      await bar.page.evaluate((p) => {
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'enter', paths: [p] })
      }, xlsxPath)
      await bar.page.waitForTimeout(90)
      const hoverState = await bar.page.evaluate(() => ({
        receiving: Boolean(document.querySelector('.file-shelf.receiving')),
        bannerText: document.querySelector('.shelf-drop-banner')?.textContent || ''
      }))
      await bar.page.evaluate((p) => {
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'over', paths: [p] })
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'drop', paths: [p] })
      }, xlsxPath)
      await bar.page.waitForTimeout(180)
      const after = await bar.page.evaluate(() => ({
        selectCount: window.__TAURI_MOCK__.getInvokeCount('select_island_page'),
        addCount: window.__TAURI_MOCK__.getInvokeCount('add_shelf_files'),
        shelfText: document.querySelector('.file-shelf')?.textContent || '',
        hasEntry: (window.__TAURI_MOCK__.getDb().shelf.entries || []).some((e) => e.name === '导入模板.xlsx')
      }))
      const ok =
        hoverState.receiving &&
        after.addCount === before.addCount + 1 &&
        after.selectCount === before.selectCount &&
        after.hasEntry &&
        after.shelfText.includes('导入模板.xlsx')
      checks.push({ name: 'filedrop_expanded_shelf_xlsx', ok, hoverState, before, after: { ...after, shelfText: after.shelfText.slice(0, 120) } })
      if (!ok) {
        const shot = await saveShot(bar.page, ctx, 'G_guard_filedrop_expanded_xlsx', await getIslandClip(bar.page))
        issues.push(makeIssue('guard', 'L1', 'guard-filedrop-expanded-xlsx', '展开态「应用 → 文件中转」拖入 .xlsx 失败或多余切页', JSON.stringify({ hoverState, before, selectAfter: after.selectCount, addAfter: after.addCount, hasEntry: after.hasEntry }), { shot }))
      }
      for (const cmd of await bar.readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await bar.context.close()
    }
  })()

  const fileDropCollapsedJob = (async () => {
    const bar = await openMockWindow(browser, baseUrl, fixtures, {
      windowLabel: 'bar',
      uiOverrides: { islandExpanded: false, islandPage: 'applications', islandShape: 'notch', theme: 'dark', islandReducedMotion: true }
    })
    try {
      const xlsxPath = 'D:\\qqDownload\\预算汇总.xlsx'
      const addBefore = await bar.page.evaluate(() => window.__TAURI_MOCK__.getInvokeCount('add_shelf_files'))
      await bar.page.evaluate((p) => {
        window.__TAURI_MOCK__.emit('island-drag-proximity', { active: true, source: 'cursor-dodge' })
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'enter', paths: [p] })
      }, xlsxPath)
      await bar.page.waitForTimeout(100)
      const podActive = await bar.page.evaluate(() => Boolean(document.querySelector('.island-top-shell.is-drop-zone-active, .drop-zone-morph')))
      await bar.page.evaluate((p) => {
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'over', paths: [p] })
        window.__TAURI_MOCK__.emit('island-file-drop', { kind: 'drop', paths: [p] })
      }, xlsxPath)
      await bar.page.waitForTimeout(200)
      const after = await bar.page.evaluate(() => ({
        addCount: window.__TAURI_MOCK__.getInvokeCount('add_shelf_files'),
        hasEntry: (window.__TAURI_MOCK__.getDb().shelf.entries || []).some((e) => e.name === '预算汇总.xlsx')
      }))
      const ok = podActive && after.addCount === addBefore + 1 && after.hasEntry
      checks.push({ name: 'filedrop_collapsed_pod_xlsx', ok, podActive, addBefore, after })
      if (!ok) {
        const shot = await saveShot(bar.page, ctx, 'G_guard_filedrop_collapsed_xlsx', await getIslandClip(bar.page))
        issues.push(makeIssue('guard', 'L1', 'guard-filedrop-collapsed-xlsx', '收起态顶部投放舱拖入 .xlsx 失败', JSON.stringify({ podActive, addBefore, after }), { shot }))
      }
      for (const cmd of await bar.readUnhandled()) unhandledCommands.add(`bar:${cmd}`)
    } finally {
      await bar.context.close()
    }
  })()

  await Promise.all([barJob, settingsJob, fileDropExpandedJob, fileDropCollapsedJob])

  return {
    name: 'guard',
    title: '探针 G：交互守卫与防误触检测',
    elapsedMs: Date.now() - t0,
    checked: checks.length,
    issues,
    errors: [],
    unhandledCommands: Array.from(unhandledCommands),
    data: checks
  }
}

export const ALL_PROBES = [
  { key: 'scale', run: runProbeScale },
  { key: 'scroll', run: runProbeScroll },
  { key: 'stagger', run: runProbeStagger },
  { key: 'motion', run: runProbeMotion },
  { key: 'layout', run: runProbeLayout },
  { key: 'theme', run: runProbeTheme },
  { key: 'guard', run: runProbeGuard },
  { key: 'clipboard', run: runProbeClipboard },
  { key: 'navfit', title: '顶栏导航全缩放零溢出', run: runProbeNavFit },
  { key: 'notifications', title: '通知页安静列表与预览', run: runProbeNotifications },
  { key: 'controlcenter', title: '控制中心安静列表与账实核对', run: runProbeControlCenter },
  { key: 'translation', title: '翻译页改版', run: runProbeTranslation },
  { key: 'quiet', title: '安静列表通用组件', run: runProbeQuiet },
  { key: 'expenses', title: '消费页安静列表 + 预览侧板', run: runProbeExpenses },
  { key: 'routing', title: '分流页安静列表与账实核对', run: runProbeRouting },
  { key: 'sticky', title: '便签页改版', run: runProbeSticky },
  { key: 'apps', title: '应用页改版', run: runProbeApps },
  { key: 'console', title: '控制台页改版', run: runProbeConsole }
]
