/**
 * 探针 navfit：灵动岛展开态顶栏 9 分类 + ··· 在全缩放梯度 × 贴顶/悬浮两种形态下零溢出、零裁切。
 *
 * 断言（每个 scale × shape）：
 * - nav 内 10 枚按钮全部落在 .island-chrome 与 .island 可视边界内（±0.5px）；
 * - 按钮之间不重叠，宽度 ≥ 24px（WCAG 2.5.8 热区下限）；
 * - 宽度足够时（chrome ≥ 360px）按钮保持原型 34px 定宽。
 *
 * 注册：在 uiProbes.mjs 的 ALL_PROBES 中追加
 *   { key: 'navfit', title: '顶栏导航全缩放零溢出', run: runProbeNavFit }
 */
import { openMockWindow, waitIslandWidthStable, waitRafs, makeIssue, saveShot, getIslandClip } from './uiProbes.mjs'

export const NAV_FIT_SCALES = [75, 85, 100, 110, 115, 120, 125]
export const NAV_FIT_SHAPES = ['notch', 'floating']
/** 满载遥测会撑宽展开岛；最窄的是「遥测关 + 无天气/时钟」的极简胶囊，两档都要量。 */
export const NAV_FIT_LOADOUTS = {
  full: { telemetryMode: 'always', telemetryNet: true, telemetryCpu: true, telemetryGpu: true, telemetryMemory: true, showWeather: true, showClock: true },
  minimal: { telemetryMode: 'off', showWeather: false, showClock: false }
}

export async function runProbeNavFit(browser, baseUrl, fixtures, ctx) {
  const t0 = Date.now()
  const issues = []
  const records = []
  const { context, page, errors, readUnhandled } = await openMockWindow(browser, baseUrl, fixtures, {
    windowLabel: 'bar',
    settleMs: 140,
    afterSignalMs: 120,
    uiOverrides: {
      islandExpanded: true,
      islandPage: 'clipboard',
      islandShape: 'notch',
      theme: 'dark',
      islandReducedMotion: true,
      islandAppearance: {
        scale: 100,
        telemetryMode: 'always',
        telemetryNet: true,
        telemetryCpu: true,
        telemetryGpu: true,
        telemetryMemory: true,
        showWeather: true,
        showClock: true
      }
    }
  })
  try {
    for (const [loadout, prefs] of Object.entries(NAV_FIT_LOADOUTS)) {
    for (const shape of NAV_FIT_SHAPES) {
      for (const scale of NAV_FIT_SCALES) {
        await page.evaluate(
          ({ sh, sc, pf }) => {
            window.__TAURI_MOCK__.setUiState({ islandExpanded: true, islandShape: sh, islandAppearance: { ...pf, scale: sc } })
          },
          { sh: shape, sc: scale, pf: prefs }
        )
        await page.waitForTimeout(80)
        await waitIslandWidthStable(page, 700)
        await waitRafs(page, 3)
        const m = await page.evaluate(() => {
          const nav = document.querySelector('nav[aria-label="灵动岛功能"]')
          const chrome = document.querySelector('.island-chrome')
          const isl = document.querySelector('.island')
          if (!nav || !chrome || !isl) return null
          const cR = chrome.getBoundingClientRect()
          const iR = isl.getBoundingClientRect()
          const btns = Array.from(nav.querySelectorAll(':scope > button')).map((b) => {
            const r = b.getBoundingClientRect()
            return { label: b.getAttribute('aria-label') || '', left: r.left, right: r.right, width: r.width }
          })
          return {
            chromeW: cR.width,
            chromeL: cR.left,
            chromeR: cR.right,
            islL: iR.left,
            islR: iR.right,
            navScrollW: nav.scrollWidth,
            navClientW: nav.clientWidth,
            btns
          }
        })
        const tag = `${loadout}-${shape}-${scale}`
        if (!m) {
          issues.push(makeIssue('navfit', 'L1', `navfit-missing-${tag}`, `[${tag}] 展开态顶栏导航未渲染`, '未找到 nav / .island-chrome / .island'))
          continue
        }
        const problems = []
        if (m.btns.length !== 10) problems.push(`按钮数=${m.btns.length}/10`)
        const limL = Math.max(m.chromeL, m.islL) - 0.5
        const limR = Math.min(m.chromeR, m.islR) + 0.5
        m.btns.forEach((b, i) => {
          if (b.left < limL) problems.push(`${b.label} 左溢 ${(limL - b.left).toFixed(1)}px`)
          if (b.right > limR) problems.push(`${b.label} 右溢 ${(b.right - limR).toFixed(1)}px`)
          if (b.width < 23.5) problems.push(`${b.label} 宽 ${b.width.toFixed(1)}px < 24px`)
          const prev = m.btns[i - 1]
          if (prev && b.left < prev.right - 0.5) problems.push(`${b.label} 与 ${prev.label} 重叠`)
        })
        if (m.navScrollW > m.navClientW + 1) problems.push(`nav 内容溢出 scrollWidth=${m.navScrollW} > ${m.navClientW}`)
        if (m.chromeW >= 360 && m.btns.some((b) => Math.abs(b.width - 34) > 0.5)) {
          problems.push(`chrome=${m.chromeW.toFixed(1)}px 足够却未保持 34px 定宽`)
        }
        records.push({ loadout, shape, scale, chromeW: m.chromeW, btnW: m.btns.map((b) => +b.width.toFixed(1)), problems })
        if (problems.length > 0) {
          const shot = await saveShot(page, ctx, `NAVFIT_${tag}`, await getIslandClip(page))
          issues.push(makeIssue('navfit', 'L1', `navfit-overflow-${tag}`, `[${tag}] 顶栏导航溢出或裁切`, `chrome=${m.chromeW.toFixed(1)}px；${problems.slice(0, 6).join('；')}`, { shot }))
        }
      }
    }
    }
    for (const e of errors) issues.push(makeIssue('navfit', 'L2', `navfit-err-${issues.length}`, '运行时错误', e))
    return {
      name: 'navfit',
      title: '顶栏导航全缩放零溢出',
      elapsedMs: Date.now() - t0,
      checked: records.length,
      issues,
      errors,
      unhandledCommands: await readUnhandled(),
      data: records
    }
  } finally {
    await context.close()
  }
}
