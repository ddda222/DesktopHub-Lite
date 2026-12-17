/**
 * DesktopHub-Lite 全主题自动化样式、对比度、布局与红线审计套件
 *
 * 覆盖范围：
 * - 全部 9 套内置主题模式（含跟随系统亮/暗态 = 10 渲染态；流晶另含浅/深壁纸对比）
 * - 收起态双形态（悬浮胶囊 floating + 贴顶刘海 notch）与微读数、多徽标、瞬态回执、沿边进度环
 * - 展开态全部 7 大功能分类（应用/拼音搜索/桌面文件与预览、剪贴、翻译/快问/历史追问、中转叠卡/拖入态、音频横向音量条、控制、便签）
 * - 底栏图标坞悬停原位预览、Orca 提问浮卡、设置窗口全部 7 个页签
 * - 真实合成背景对比度断言、几何溢出/裁切/重叠断言、项目红线断言、主题切换完整性与防硬编码静态检查
 * - 自动导出全主题 3×3 对比拼图到 worktree 外部目录（默认 os.tmpdir()/dhl-theme-audit）
 */

import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')

const THEME_SPECS = [
  { id: 'light', theme: 'light', label: '浅色 light', darkWallpaper: false },
  { id: 'dark', theme: 'dark', label: '深色 dark', darkWallpaper: true },
  { id: 'midnight', theme: 'midnight', label: '星舰仪表 midnight', darkWallpaper: true },
  { id: 'mecha', theme: 'mecha', label: '琥珀重工 mecha', darkWallpaper: true },
  { id: 'pixel', theme: 'pixel', label: '像素掌机 pixel', darkWallpaper: true },
  { id: 'blueprint', theme: 'blueprint', label: '蓝晒图纸 blueprint', darkWallpaper: true },
  { id: 'neon', theme: 'neon', label: '霓虹夜行 neon', darkWallpaper: true },
  { id: 'crystal', theme: 'crystal', label: '流晶玻璃(浅底) crystal', darkWallpaper: false, crystalTone: 'light' },
  { id: 'crystal-dark', theme: 'crystal', label: '流晶玻璃(深底) crystal', darkWallpaper: true, crystalTone: 'dark' },
  { id: 'ink-ghost', theme: 'ink', label: '墨融(宣白水墨) ink', darkWallpaper: false, inkPreset: 'ghost', inkTone: 'light' },
  { id: 'ink-silver', theme: 'ink', label: '墨融(纯黑银丝) ink', darkWallpaper: true, inkPreset: 'silver', inkTone: 'dark' }
]

const ALL_THEME_MODES = ['system', 'light', 'dark', 'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink']
const SETTINGS_SECTIONS = ['appearance', 'notifications', 'apps', 'clipboard', 'translation', 'system', 'pack']

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function parseArgs(argv) {
  const opts = {
    outDir: process.env.THEME_AUDIT_OUT_DIR || path.join(os.tmpdir(), 'dhl-theme-audit'),
    screenshots: true,
    themes: null,
    onlyViews: null,
    skipStatic: false
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--out-dir' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i])
    } else if (arg === '--no-screenshots') {
      opts.screenshots = false
    } else if (arg === '--themes' && argv[i + 1]) {
      opts.themes = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    } else if (arg === '--views' && argv[i + 1]) {
      opts.onlyViews = new Set(argv[++i].split(',').map(s => s.trim()).filter(Boolean))
    } else if (arg === '--skip-static') {
      opts.skipStatic = true
    }
  }
  // 严禁把截图或报告输出到 git worktree 内部
  const rel = path.relative(ROOT_DIR, opts.outDir)
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
    throw new Error(`输出目录必须位于仓库外部，当前路径落在 worktree 内：${opts.outDir}`)
  }
  return opts
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function findBrowserExecutable() {
  const candidates = []
  const pwRoot = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright')
  if (fsSync.existsSync(pwRoot)) {
    try {
      const entries = await fs.readdir(pwRoot)
      for (const name of entries.sort().reverse()) {
        if (name.startsWith('chromium-')) {
          candidates.push(path.join(pwRoot, name, 'chrome-win64', 'chrome.exe'))
          candidates.push(path.join(pwRoot, name, 'chrome-win', 'chrome.exe'))
        }
      }
    } catch { /* ignore */ }
  }
  candidates.push(
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  )
  for (const exe of candidates) {
    if (fsSync.existsSync(exe)) return exe
  }
  throw new Error('未找到可用的 Chromium / Chrome / Edge 可执行文件')
}

async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch { /* wait */ }
    await sleep(200)
  }
  throw new Error(`等待服务就绪超时：${url}`)
}

async function startViteServer(port) {
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js')
  const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: ROOT_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  try {
    await waitForHttp(`http://127.0.0.1:${port}/`, 25000)
  } catch (err) {
    child.kill()
    throw new Error(`Vite 启动失败：${err.message}\n${stderr}`)
  }
  return child
}

async function startHeadlessBrowser(exePath, debugPort, userDataDir, { enableSwiftShader = false } = {}) {
  const args = [
    '--headless=new',
    ...(enableSwiftShader
      ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
      : ['--disable-gpu']),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-sync',
    '--disable-features=TranslateUI',
    '--mute-audio',
    '--window-size=1280,860',
    '--force-device-scale-factor=1',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank'
  ]
  const child = spawn(exePath, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  })
  const listUrl = `http://127.0.0.1:${debugPort}/json/list`
  await waitForHttp(listUrl, 15000)
  let target = null
  for (let i = 0; i < 30; i++) {
    const targets = await fetch(listUrl).then(r => r.json())
    target = targets.find(t => t.type === 'page' && t.webSocketDebuggerUrl)
    if (target) break
    await sleep(150)
  }
  if (!target) {
    child.kill()
    throw new Error('无头浏览器未返回可用 page target')
  }
  return { child, wsUrl: target.webSocketDebuggerUrl }
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })
  let seq = 0
  const pending = new Map()
  ws.onmessage = event => {
    const msg = JSON.parse(event.data)
    if (!msg.id) return
    const req = pending.get(msg.id)
    if (!req) return
    pending.delete(msg.id)
    clearTimeout(req.timer)
    if (msg.error) req.reject(new Error(`CDP ${req.method} error: ${JSON.stringify(msg.error)}`))
    else req.resolve(msg.result)
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`CDP ${method} 超时`))
    }, 25000)
    pending.set(id, { resolve, reject, timer, method })
    ws.send(JSON.stringify({ id, method, params }))
  })
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    })
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text
      throw new Error(`页面执行异常: ${desc}`)
    }
    return res.result?.value
  }
  return { ws, send, evalJs }
}

/**
 * 静态源码防高风险硬编码色值回归检查：
 * 检查业务组件通用样式中（非 :root[data-theme=...] 主题块内）直接写死的纯白/纯黑文本色或纯白/纯黑不透明背景，
 * 避免再次出现浅色主题白字或深色主题黑字回归。
 */
async function runStaticHardcodeAudit() {
  const scanDirs = [
    path.join(ROOT_DIR, 'src', 'features'),
    path.join(ROOT_DIR, 'src', 'components')
  ]
  // 允许白名单：明确用于主题覆写的文件、纯流晶光学组件与测试实验室目录、SVG 图标数据、纯粒子/画布装饰
  const ignoredPathRe = /(?:bold-variants\.css|island-variants\.css|settings\.css|components[\\/]liquid[\\/]|icon-data\.ts|AppLogo\.vue|GsapShowcase\.vue|TelemetryStyleGlyph\.vue|CapsuleMorphGlyph\.vue|OrcaAccountRing\.vue|CapsuleOrbitTrack\.vue|LiquidSkin\.vue|particleFlow\.ts|edgeProgress\.ts)$/i

  const findings = []

  async function walk(dir) {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const normalizedFull = full.replace(/\\/g, '/')
      if (entry.isDirectory()) {
        if (/\/components\/liquid$/i.test(normalizedFull)) continue
        await walk(full)
      } else if (/\.(vue|css)$/.test(entry.name) && !ignoredPathRe.test(normalizedFull)) {
        const content = await fs.readFile(full, 'utf8')
        const rel = path.relative(ROOT_DIR, full).replace(/\\/g, '/')
        // 提取 <style> 块（.css 全文检查）
        let styleBlocks = []
        if (full.endsWith('.css')) {
          styleBlocks.push({ text: content, baseLine: 1, scoped: false })
        } else {
          const styleRe = /<style\b([^>]*)>([\s\S]*?)<\/style>/gi
          let m
          while ((m = styleRe.exec(content))) {
            const attrs = m[1] || ''
            const before = content.slice(0, m.index)
            const baseLine = before.split('\n').length
            styleBlocks.push({ text: m[2], baseLine, scoped: /\bscoped\b/i.test(attrs) })
          }
        }
        for (const block of styleBlocks) {
          const lines = block.text.split('\n')
          // Vue 3 <style scoped> 中 :global(A) B 会被 @vue/compiler-sfc 截断为裸选择器 A，极易污染 html 根节点或外壳
          if (block.scoped) {
            for (let idx = 0; idx < lines.length; idx++) {
              const trimmed = lines[idx].trim()
              if (/:global\([^)]+\)\s+[^\s{,]/.test(trimmed)) {
                findings.push({
                  file: rel,
                  line: block.baseLine + idx,
                  kind: 'scoped-global-truncation',
                  snippet: trimmed.slice(0, 140)
                })
              }
            }
          }
          let selectorBuf = ''
          let braceDepth = 0
          let inThemeRule = false
          let themeRuleDepth = -1
          let inComment = false
          for (let idx = 0; idx < lines.length; idx++) {
            let line = lines[idx]
            if (inComment) {
              const endIdx = line.indexOf('*/')
              if (endIdx === -1) continue
              line = line.slice(endIdx + 2)
              inComment = false
            }
            line = line.replace(/\/\*[\s\S]*?\*\//g, '')
            const openComment = line.indexOf('/*')
            if (openComment !== -1) {
              line = line.slice(0, openComment)
              inComment = true
            }
            const trimmed = line.trim()
            if (!trimmed) continue

            if (trimmed.includes('{')) {
              const selPart = trimmed.slice(0, trimmed.indexOf('{'))
              selectorBuf = (selectorBuf + ' ' + selPart).trim()
              const opens = (trimmed.match(/\{/g) || []).length
              const closes = (trimmed.match(/\}/g) || []).length
              if (!inThemeRule && /data-theme\s*=/.test(selectorBuf)) {
                inThemeRule = true
                themeRuleDepth = braceDepth
              }
              braceDepth += opens - closes
              if (inThemeRule && braceDepth <= themeRuleDepth) {
                inThemeRule = false
                themeRuleDepth = -1
              }
              if (closes >= opens) selectorBuf = ''
            } else if (trimmed.includes('}')) {
              const closes = (trimmed.match(/\}/g) || []).length
              braceDepth = Math.max(0, braceDepth - closes)
              if (inThemeRule && braceDepth <= themeRuleDepth) {
                inThemeRule = false
                themeRuleDepth = -1
              }
              selectorBuf = ''
            } else if (braceDepth === 0 || (!trimmed.includes(':') && !trimmed.endsWith(';'))) {
              selectorBuf = (selectorBuf + ' ' + trimmed).trim()
            }

            // 在非主题限定规则内检查高风险裸色值（排除 var(--xxx, #fallback) 兜底与 --var 定义）
            if (!inThemeRule && !trimmed.startsWith('--')) {
              const withoutVarFallback = trimmed.replace(/var\([^)]*\)/g, 'var()')
              // 1) 裸纯白/纯黑文字色（排除强调按钮 accent-text 等已走变量的）
              if (/(?:^|[;\s])color\s*:\s*(#fff(?:fff)?|#000(?:000)?|white|black|rgb\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*\)|rgba\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*,\s*0?\.[5-9]\d*|1\s*\))/i.test(withoutVarFallback)) {
                // 排除明确标注了 theme-safe 注释的行
                if (!/theme-safe/i.test(lines[idx])) {
                  findings.push({
                    file: rel,
                    line: block.baseLine + idx,
                    kind: 'hardcoded-text-color',
                    snippet: trimmed.slice(0, 140)
                  })
                }
              }
              // 2) 裸高不透明纯黑/纯白背景（极易导致浅色主题发黑或深色主题刺眼发白）
              if (/(?:^|[;\s])background(?:-color)?\s*:\s*(#fff(?:fff)?|#000(?:000)?|white|black|rgba\(\s*(?:255\s*,\s*255\s*,\s*255|0\s*,\s*0\s*,\s*0)\s*,\s*(?:0?\.[6-9]\d*|1(?:\.0+)?)\s*\))/i.test(withoutVarFallback)) {
                if (!/theme-safe/i.test(lines[idx])) {
                  findings.push({
                    file: rel,
                    line: block.baseLine + idx,
                    kind: 'hardcoded-bg-color',
                    snippet: trimmed.slice(0, 140)
                  })
                }
              }
            }
          }
        }
      }
    }
  }

  for (const dir of scanDirs) {
    if (fsSync.existsSync(dir)) await walk(dir)
  }
  return findings
}

/**
 * 注入到浏览器页面的完整样式、对比度、几何、溢出与红线检测器。
 */
const PAGE_AUDIT_HELPERS = `(() => {
  if (window.__dhlThemeAudit) return true

  const colorCanvas = document.createElement('canvas')
  colorCanvas.width = 1
  colorCanvas.height = 1
  const colorCtx = colorCanvas.getContext('2d', { willReadFrequently: true })

  function parseCssColor(raw) {
    if (!raw || raw === 'none' || raw === 'transparent') return [0, 0, 0, 0]
    colorCtx.clearRect(0, 0, 1, 1)
    colorCtx.fillStyle = 'rgba(0, 0, 0, 0)'
    colorCtx.fillStyle = raw
    colorCtx.fillRect(0, 0, 1, 1)
    const d = colorCtx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }

  function extractGradientRepresentativeColor(bgImage) {
    if (!bgImage || bgImage === 'none' || !bgImage.includes('gradient(')) return null
    // 抓取线性/径向渐变中的所有合法颜色词，取中位色作为近似背景层
    const matches = bgImage.match(/(?:rgba?|hsla?|oklch|oklab|color)\([^)]*\)|#[0-9a-fA-F]{3,8}\b/g)
    if (!matches || !matches.length) return null
    let r = 0, g = 0, b = 0, a = 0, count = 0
    for (const token of matches) {
      const c = parseCssColor(token)
      if (c[3] > 0.01) {
        r += c[0]; g += c[1]; b += c[2]; a += c[3]; count++
      }
    }
    if (!count) return null
    return [Math.round(r / count), Math.round(g / count), Math.round(b / count), Math.min(1, a / count)]
  }

  function alphaOver(src, dst) {
    const a = src[3]
    if (a <= 0.001) return dst
    const outA = a + dst[3] * (1 - a)
    if (outA <= 0.001) return [0, 0, 0, 0]
    return [
      (src[0] * a + dst[0] * dst[3] * (1 - a)) / outA,
      (src[1] * a + dst[1] * dst[3] * (1 - a)) / outA,
      (src[2] * a + dst[2] * dst[3] * (1 - a)) / outA,
      outA
    ]
  }

  function relativeLuminance(rgb) {
    const [r, g, b] = rgb.slice(0, 3).map(v => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }

  function contrastRatio(fg, bg) {
    const l1 = relativeLuminance(fg)
    const l2 = relativeLuminance(bg)
    const hi = Math.max(l1, l2)
    const lo = Math.min(l1, l2)
    return (hi + 0.05) / (lo + 0.05)
  }

  function rgbHex(rgba) {
    const h = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
    return '#' + h(rgba[0]) + h(rgba[1]) + h(rgba[2]) + (rgba[3] < 0.995 ? '@' + rgba[3].toFixed(2) : '')
  }

  function shortSelector(el) {
    if (!el || el.nodeType !== 1) return ''
    const tag = el.tagName.toLowerCase()
    const id = el.id ? '#' + el.id : ''
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 3).map(c => '.' + c).join('')
      : ''
    return tag + id + cls
  }

  function getWallpaperBaseColor() {
    const preview = document.querySelector('.preview')
    const isDarkWall = preview ? preview.classList.contains('dark') : false
    // 对应 liquid-wallpaper.svg 在亮/暗壁纸下的真实视觉平均基底色
    return isDarkWall ? [22, 33, 58, 1] : [224, 234, 246, 1]
  }

  function getEffectiveBackground(el) {
    const chain = []
    let cur = el
    while (cur && cur.nodeType === 1) {
      chain.push(cur)
      cur = cur.parentElement
    }
    chain.reverse()
    let bg = getWallpaperBaseColor()
    const theme = document.documentElement.dataset.theme
    for (const node of chain) {
      if (node.classList?.contains('preview') || node === document.documentElement || node === document.body) {
        continue
      }
      const style = getComputedStyle(node)
      const op = parseFloat(style.opacity)
      const nodeOpacity = Number.isFinite(op) ? op : 1
      let bgCol = parseCssColor(style.backgroundColor)
      if (bgCol[3] > 0.005) {
        bg = alphaOver([bgCol[0], bgCol[1], bgCol[2], bgCol[3] * nodeOpacity], bg)
      }
      const gradCol = extractGradientRepresentativeColor(style.backgroundImage)
      if (gradCol && gradCol[3] > 0.005) {
        bg = alphaOver([gradCol[0], gradCol[1], gradCol[2], gradCol[3] * nodeOpacity], bg)
      }
      // 流晶主题壳体按亮/暗桌面极性区分光学底色：暗底为深烟熏玻璃，亮底为高乳白折射层
      if (theme === 'crystal' && (node.classList?.contains('island') || node.classList?.contains('win') || node.classList?.contains('panel'))) {
        if (bgCol[3] < 0.72) {
          const isDarkTone = Boolean(node.closest?.('[data-crystal-backdrop-tone="dark"]'))
          bg = isDarkTone
            ? alphaOver([24, 30, 42, 0.78 * nodeOpacity], bg)
            : alphaOver([242, 246, 252, 0.72 * nodeOpacity], bg)
        }
      }
      // 流晶 WebGL2 液滴主按钮（.liquid-action-btn.is-glass-ready）：CSS 背景设为透明以展示液滴缝隙，实际底色由同级 canvas 按 --crystal-action-tint 90% 混色绘制
      if (theme === 'crystal' && node.classList?.contains('liquid-action-btn') && node.classList?.contains('is-glass-ready') && !node.disabled) {
        const tintRaw = style.getPropertyValue('--crystal-action-tint').trim()
        const tintCol = parseCssColor(tintRaw || '#155bc4')
        if (tintCol[3] > 0.05) {
          const mixRatio = node.classList.contains('is-success') ? 0.92 : 0.9
          bg = alphaOver([tintCol[0], tintCol[1], tintCol[2], mixRatio * nodeOpacity], bg)
        }
      }
      // 墨融主题壳体底色由同级 WebGL2 DecayNeuroBackdrop 承载（带中心可读性 scrim 保护），按 data-ink-tone 合成真实底色
      if (theme === 'ink' && (node.classList?.contains('island') || node.classList?.contains('island-top-shell') || node.classList?.contains('is-split-card') || node.classList?.contains('win') || node.classList?.contains('panel'))) {
        if (bgCol[3] < 0.72) {
          const isInkDark = document.documentElement.dataset.inkTone === 'dark'
          bg = isInkDark
            ? alphaOver([15, 15, 17, 0.92 * nodeOpacity], bg)
            : alphaOver([250, 250, 250, 0.92 * nodeOpacity], bg)
        }
      }
      // 检测同一容器下绝对定位的选中滑块背板（如 SegmentedControl .thumb / .seg-thumb / .mode-seg-pill / .dock-slider / .tab-glide）
      // 这些元素通过兄弟节点定位在激活按钮文字正下方提供背景色
      if (node !== el) {
        const sliders = node.querySelectorAll(':scope > .thumb, :scope > .seg-thumb, :scope > .seg-slider, :scope > .mode-seg-pill, :scope > .dock-slider, :scope > .tab-glide, :scope > .mode-slider, :scope > .nav-slider')
        if (sliders.length > 0) {
          const er = el.getBoundingClientRect()
          const cx = er.left + er.width / 2
          const cy = er.top + er.height / 2
          for (const sl of sliders) {
            const ss = getComputedStyle(sl)
            if (ss.display === 'none' || ss.visibility === 'hidden' || parseFloat(ss.opacity) < 0.05) continue
            const sr = sl.getBoundingClientRect()
            if (cx >= sr.left && cx <= sr.right && cy >= sr.top && cy <= sr.bottom) {
              const sOp = Number.isFinite(parseFloat(ss.opacity)) ? parseFloat(ss.opacity) : 1
              const sBg = parseCssColor(ss.backgroundColor)
              if (sBg[3] > 0.005) bg = alphaOver([sBg[0], sBg[1], sBg[2], sBg[3] * sOp], bg)
              const sGrad = extractGradientRepresentativeColor(ss.backgroundImage)
              if (sGrad && sGrad[3] > 0.005) bg = alphaOver([sGrad[0], sGrad[1], sGrad[2], sGrad[3] * sOp], bg)
            }
          }
        }
      }
    }
    return bg
  }

  function getAccumulatedOpacity(el) {
    let op = 1
    let cur = el
    while (cur && cur.nodeType === 1) {
      const v = parseFloat(getComputedStyle(cur).opacity)
      if (Number.isFinite(v)) op *= v
      cur = cur.parentElement
    }
    return op
  }

  function isVisiblyRendered(el) {
    if (!el || el.nodeType !== 1) return false
    if (el.closest('.corner-dock, .demo-drawer, .preview-lab, .preview-tools, [aria-hidden="true"]')) return false
    const style = getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    if (parseFloat(style.opacity) < 0.05) return false
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return false
    // 排除被裁剪到不可见的 sr-only 元素
    if (rect.width <= 2 && rect.height <= 2 && style.overflow === 'hidden') return false
    // 排除位于祖先 overflow 裁剪区完全之外的元素
    let parent = el.parentElement
    while (parent && parent !== document.body) {
      const ps = getComputedStyle(parent)
      if (ps.opacity === '0' || ps.visibility === 'hidden' || ps.display === 'none') return false
      if (ps.overflow === 'hidden' || ps.overflowY === 'auto' || ps.overflowY === 'scroll' || ps.overflowX === 'auto' || ps.overflowX === 'scroll') {
        const pr = parent.getBoundingClientRect()
        if (rect.bottom < pr.top + 1 || rect.top > pr.bottom - 1 || rect.right < pr.left + 1 || rect.left > pr.right - 1) {
          return false
        }
      }
      parent = parent.parentElement
    }
    return true
  }

  function hasDirectText(el) {
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.textContent && node.textContent.trim().length > 0) {
        return node.textContent.trim()
      }
    }
    return ''
  }

  function auditRoot(rootSelector, options = {}) {
    const root = document.querySelector(rootSelector)
    if (!root) {
      return { ok: false, missingRoot: rootSelector, contrastIssues: [], overflowIssues: [], geometryIssues: [], redlineIssues: [], stats: {} }
    }
    const rootRect = root.getBoundingClientRect()
    const contrastIssues = []
    const overflowIssues = []
    const geometryIssues = []
    const redlineIssues = []
    let checkedText = 0
    let checkedPlaceholders = 0
    let checkedBoxes = 0

    const all = [root, ...root.querySelectorAll('*')]
    for (const el of all) {
      if (!isVisiblyRendered(el)) continue
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      const tag = el.tagName.toLowerCase()
      const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true' || el.closest('[disabled],[aria-disabled="true"]'))
      const accOpacity = getAccumulatedOpacity(el)
      if (accOpacity < 0.08) continue

      // 1) 直接文本节点对比度检查（跳过被顶卡遮挡的后排非活跃叠卡装饰文字）
      const directText = hasDirectText(el)
      const valueText = (tag === 'input' || tag === 'textarea') && el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'range'
        ? (el.value || '').trim()
        : ''
      const sampleText = directText || valueText
      const isBackStackCard = Boolean(el.closest('.shelf-stack-card:not(.is-top)'))
      if (sampleText && sampleText.length > 0 && !isBackStackCard && !/^[·•|\\/\\-—–_=]+$/.test(sampleText)) {
        checkedText++
        const bg = getEffectiveBackground(el)
        const rawFg = parseCssColor(style.color)
        const fg = alphaOver([rawFg[0], rawFg[1], rawFg[2], rawFg[3] * accOpacity], bg)
        const ratio = contrastRatio(fg, bg)
        const fontSize = parseFloat(style.fontSize) || 12
        const fontWeight = parseInt(style.fontWeight, 10) || 400
        const isLarge = fontSize >= 18 || (fontSize >= 14 && fontWeight >= 700)
        const cls = typeof el.className === 'string' ? el.className : ''
        const isSecondary = /(?:sub|meta|hint|muted|desc|time|stamp|count|badge|unit|sep|label-muted|empty|placeholder|caption|note|secondary|dim|kicker|group-label)/i.test(cls)
          || tag === 'small'
        // 严格但合理的阈值：主要文字 >= 4.2（大号 >= 3.0），次级文字/徽标 >= 3.0，禁用态 >= 1.8
        const minRatio = disabled ? 1.8 : (isLarge || isSecondary ? 3.0 : 4.2)
        if (ratio < minRatio) {
          contrastIssues.push({
            selector: shortSelector(el),
            text: sampleText.slice(0, 36),
            ratio: Number(ratio.toFixed(2)),
            minRatio,
            fg: rgbHex(fg),
            bg: rgbHex(bg),
            fontSize,
            disabled
          })
        }
      }

      // 2) Placeholder 对比度检查
      if ((tag === 'input' || tag === 'textarea') && el.placeholder && !(el.value || '').trim() && el.type !== 'range' && el.type !== 'checkbox') {
        checkedPlaceholders++
        const phStyle = getComputedStyle(el, '::placeholder')
        const bg = getEffectiveBackground(el)
        const rawPh = parseCssColor(phStyle.color)
        const phOp = parseFloat(phStyle.opacity)
        const phEffOp = (Number.isFinite(phOp) ? phOp : 1) * accOpacity
        const fg = alphaOver([rawPh[0], rawPh[1], rawPh[2], rawPh[3] * phEffOp], bg)
        const ratio = contrastRatio(fg, bg)
        const minRatio = 2.6
        if (ratio < minRatio) {
          contrastIssues.push({
            selector: shortSelector(el) + '::placeholder',
            text: el.placeholder.slice(0, 36),
            ratio: Number(ratio.toFixed(2)),
            minRatio,
            fg: rgbHex(fg),
            bg: rgbHex(bg),
            fontSize: parseFloat(style.fontSize) || 12,
            disabled
          })
        }
      }

      // 2.5) 图标按钮与图标坞 SVG 图标对比度校验（含带 aria-hidden="true" 的语义图标，杜绝绿底绿图标隐身）
      if ((tag === 'button' || el.getAttribute('role') === 'tab') && !el.closest('.shelf-stack-card:not(.is-top)')) {
        const svgs = el.querySelectorAll('svg')
        for (const svg of svgs) {
          // 跳过沿边进度环等装饰性背景描边容器
          if (svg.closest('.capsule-edge-progress, .liquid-skin, .orbit-track')) continue
          const svStyle = getComputedStyle(svg)
          if (svStyle.display === 'none' || svStyle.visibility === 'hidden') continue
          const svOp = getAccumulatedOpacity(svg)
          if (svOp < 0.08) continue
          const sr = svg.getBoundingClientRect()
          if (sr.width < 8 || sr.height < 8) continue
          // 提取可见前景图形节点实际渲染的描边/填充色（跳过背景底轨 .ring-track/.edge-track）
          let rawIconColor = null
          const shapes = svg.querySelectorAll('path, rect, circle, line, polyline, polygon')
          for (const sh of shapes) {
            if (sh.classList?.contains('ring-track') || sh.classList?.contains('edge-track') || sh.classList?.contains('tel-gauge-track')) continue
            const shs = getComputedStyle(sh)
            if (shs.display === 'none' || shs.visibility === 'hidden' || parseFloat(shs.opacity) < 0.05) continue
            const st = parseCssColor(shs.stroke)
            if (shs.stroke && shs.stroke !== 'none' && st[3] > 0.05) {
              rawIconColor = st
              break
            }
            const fl = parseCssColor(shs.fill)
            if (shs.fill && shs.fill !== 'none' && fl[3] > 0.05) {
              rawIconColor = fl
              break
            }
          }
          if (!rawIconColor) rawIconColor = parseCssColor(svStyle.color)
          if (rawIconColor[3] <= 0.05) continue
          const bg = getEffectiveBackground(svg)
          const fg = alphaOver([rawIconColor[0], rawIconColor[1], rawIconColor[2], rawIconColor[3] * svOp], bg)
          const ratio = contrastRatio(fg, bg)
          const minRatio = disabled ? 1.8 : 3.0
          if (ratio < minRatio) {
            contrastIssues.push({
              selector: shortSelector(el) + ' > svg',
              text: (el.getAttribute('aria-label') || el.innerText || 'icon').trim().slice(0, 28),
              ratio: Number(ratio.toFixed(2)),
              minRatio,
              fg: rgbHex(fg),
              bg: rgbHex(bg),
              fontSize: Math.round(sr.width),
              disabled
            })
          }
        }
      }

      // 2.6) 自动撑高 textarea（如便签条目）纵向裁切检查：防止宽字体折行后因未重算高度而被 overflow-y: hidden 硬切
      if (tag === 'textarea' && style.overflowY === 'hidden' && (el.value || '').trim().length > 0) {
        if (el.scrollHeight > el.clientHeight + 3) {
          geometryIssues.push({
            kind: 'textarea-clipped-vertical',
            selector: shortSelector(el),
            text: (el.value || '').trim().slice(0, 28),
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight
          })
        }
      }

      // 3) 水平溢出检查（收起态壳体内部保留了 inert 预测量 .island-chrome 供展开前测宽，收起态仅查可见胶囊自身）
      checkedBoxes++
      const allowsXScroll = style.overflowX === 'auto' || style.overflowX === 'scroll'
      const isTruncatedText = style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap'
      const isCollapsedShellWithInertChrome = (el.classList?.contains('island') && !el.classList.contains('expanded'))
        || (el.classList?.contains('island-top-shell') && Boolean(el.closest('.island:not(.expanded)')))
      const isDecorative = tag === 'svg' || tag === 'canvas' || isCollapsedShellWithInertChrome || el.classList?.contains('shelf-stack-deck') || el.classList?.contains('shelf-stack-stage') || el.classList?.contains('capsule-edge-progress')
      if (!allowsXScroll && !isTruncatedText && !isDecorative && el.clientWidth > 20) {
        const overflowPx = Math.round(el.scrollWidth - el.clientWidth)
        if (overflowPx > 4) {
          // 忽略子元素是刻意缩放/悬浮叠卡的容器
          if (!el.closest('.shelf-stack-stage, .capsule-edge-progress')) {
            overflowIssues.push({
              selector: shortSelector(el),
              scrollWidth: el.scrollWidth,
              clientWidth: el.clientWidth,
              overflowPx
            })
          }
        }
      }

      // 4) 交互控件挤扁或越界裁切检查
      const isInteractive = tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' || el.getAttribute('role') === 'tab'
      if (isInteractive && !el.closest('.shelf-stack-card:not(.is-top)')) {
        if (el.type !== 'checkbox' && el.type !== 'radio' && el.type !== 'range' && el.type !== 'file') {
          if (rect.width < 14 || rect.height < 14) {
            geometryIssues.push({
              kind: 'squished-control',
              selector: shortSelector(el),
              text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 24),
              width: Math.round(rect.width),
              height: Math.round(rect.height)
            })
          }
          // 超出主容器左右边界
          if (rect.left < rootRect.left - 4 || rect.right > rootRect.right + 4) {
            geometryIssues.push({
              kind: 'clipped-horizontal',
              selector: shortSelector(el),
              text: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 24),
              elLeft: Math.round(rect.left),
              elRight: Math.round(rect.right),
              rootLeft: Math.round(rootRect.left),
              rootRight: Math.round(rootRect.right)
            })
          }
        }
      }
    }

    // 5) 工具栏 / 导航栏 / 分段器相邻按钮非预期重叠检查
    const barGroups = root.querySelectorAll('.toolbar, .mode-nav, .seg-group, [role="tablist"], .settings-nav')
    for (const group of barGroups) {
      if (!isVisiblyRendered(group)) continue
      const btns = Array.from(group.querySelectorAll(':scope > button, :scope > .seg-btn, :scope > label')).filter(isVisiblyRendered)
      for (let i = 0; i < btns.length - 1; i++) {
        const a = btns[i].getBoundingClientRect()
        const b = btns[i + 1].getBoundingClientRect()
        const ox = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
        const oy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
        const overlapArea = ox * oy
        const minArea = Math.min(a.width * a.height, b.width * b.height)
        if (minArea > 0 && overlapArea / minArea > 0.18) {
          geometryIssues.push({
            kind: 'control-overlap',
            group: shortSelector(group),
            first: shortSelector(btns[i]),
            second: shortSelector(btns[i + 1]),
            overlapRatio: Number((overlapArea / minArea).toFixed(2))
          })
        }
      }
    }

    // 6) 项目红线专项断言
    // 6.1 导航图标严禁 CSS ::after 文本浮层 Tooltip 气泡，严禁重复 title 属性
    const navButtons = root.querySelectorAll('.mode-nav button')
    for (const btn of navButtons) {
      if (!isVisiblyRendered(btn)) continue
      if (btn.hasAttribute('title') && btn.getAttribute('title').trim()) {
        redlineIssues.push({ kind: 'nav-has-title-attr', selector: shortSelector(btn), title: btn.getAttribute('title') })
      }
      if (!btn.getAttribute('aria-label')) {
        redlineIssues.push({ kind: 'nav-missing-aria-label', selector: shortSelector(btn) })
      }
      const afterContent = getComputedStyle(btn, '::after').content
      if (afterContent && afterContent !== 'none' && afterContent !== 'normal' && afterContent !== '""' && afterContent !== "''") {
        redlineIssues.push({ kind: 'nav-has-after-tooltip', selector: shortSelector(btn), content: afterContent })
      }
    }
    // 6.2 展开态底栏图标坞下方不显示状态/徽标
    const dockNav = root.querySelector('.mode-nav.is-dock')
    if (dockNav && isVisiblyRendered(dockNav)) {
      const dockBadges = dockNav.querySelectorAll('.badge, .status-dot, .view-title-dot')
      for (const b of dockBadges) {
        if (isVisiblyRendered(b)) {
          redlineIssues.push({ kind: 'dock-has-status-badge', selector: shortSelector(b) })
        }
      }
    }
    // 6.3 设置页严禁全局设置搜索框（不误伤「应用管理」分页内筛选用户应用列表的 #app-search）
    if (options.isSettings) {
      const searchInput = root.querySelector('.settings-search, input[placeholder*="搜索设置"], .sidebar input[type="search"], .main-head input[type="search"]')
      if (searchInput && isVisiblyRendered(searchInput)) {
        redlineIssues.push({ kind: 'settings-has-search-box', selector: shortSelector(searchInput) })
      }
    }
    // 6.4 音频面板保持横向音量条（兼容原生 range 与流晶 LiquidGlassSlider role="slider"）
    if (options.isAudio) {
      const sliders = root.querySelectorAll('input[type="range"], [role="slider"]')
      if (sliders.length === 0) {
        redlineIssues.push({ kind: 'audio-missing-sliders' })
      }
      for (const s of sliders) {
        if (!isVisiblyRendered(s)) continue
        const r = s.getBoundingClientRect()
        if (r.height >= r.width) {
          redlineIssues.push({ kind: 'audio-slider-not-horizontal', width: Math.round(r.width), height: Math.round(r.height) })
        }
      }
    }

    // 6.4b 灵动岛展开态顶栏严禁水平溢出（覆盖 8 图标坞与流晶透镜）
    const toolbarEl = root.querySelector('.toolbar')
    if (toolbarEl && isVisiblyRendered(toolbarEl)) {
      const tbOverflow = Math.round(toolbarEl.scrollWidth - toolbarEl.clientWidth)
      if (tbOverflow > 1) {
        overflowIssues.push({
          kind: 'toolbar-horizontal-overflow',
          selector: shortSelector(toolbarEl),
          overflowPx: tbOverflow,
          scrollWidth: Math.round(toolbarEl.scrollWidth),
          clientWidth: Math.round(toolbarEl.clientWidth)
        })
      }
    }

    // 6.4c FlClash 分流面板专项断言（分段器样式与间距、吸顶与唯一内部滚动区、浏览器网站/其他应用分层、每行 <=3 直达钮、域名搜索框透明）
    if (options.isRouting || options.isRoutingDomains) {
      const expandedContent = root.querySelector('.expanded-content')
      const featurePane = root.querySelector('.feature-pane')
      const stickyHeader = root.querySelector('.routing-panel .routing-sticky-header')
      const scrollArea = root.querySelector('.routing-panel .routing-scroll-area')
      if (!stickyHeader || !scrollArea) {
        redlineIssues.push({ kind: 'routing-missing-sticky-or-scroll-structure' })
      } else {
        const expOvY = expandedContent ? getComputedStyle(expandedContent).overflowY : ''
        const paneOvY = featurePane ? getComputedStyle(featurePane).overflowY : ''
        const scrollOvY = getComputedStyle(scrollArea).overflowY
        if (expOvY !== 'hidden' || paneOvY !== 'hidden') {
          redlineIssues.push({ kind: 'routing-double-scrollbar-risk', expOvY, paneOvY })
        }
        if (scrollOvY !== 'auto' && scrollOvY !== 'scroll') {
          redlineIssues.push({ kind: 'routing-scroll-area-not-scrollable', scrollOvY })
        }
        if (getComputedStyle(stickyHeader).flexShrink !== '0') {
          redlineIssues.push({ kind: 'routing-sticky-header-shrinkable' })
        }
      }
      const tabs = root.querySelector('.routing-panel .routing-tabs')
      if (!tabs || !isVisiblyRendered(tabs)) {
        redlineIssues.push({ kind: 'routing-missing-tabs' })
      } else {
        const tabItems = Array.from(tabs.querySelectorAll('.routing-tab')).filter(isVisiblyRendered)
        const activeItem = tabs.querySelector('.routing-tab.is-on')
        const afterStyle = activeItem ? getComputedStyle(activeItem, '::after') : null
        const hasUnderline = Boolean(afterStyle && afterStyle.content && afterStyle.content !== 'none' && parseFloat(afterStyle.height) >= 1)
        if (tabItems.length < 3) {
          redlineIssues.push({ kind: 'routing-tabs-incomplete', count: tabItems.length })
        }
        if (!activeItem || !hasUnderline) {
          redlineIssues.push({ kind: 'routing-tabs-missing-active-indicator' })
        }
        for (let i = 0; i < tabItems.length - 1; i++) {
          const r1 = tabItems[i].getBoundingClientRect()
          const r2 = tabItems[i + 1].getBoundingClientRect()
          if (r2.left - r1.right < 1) {
            geometryIssues.push({
              kind: 'routing-tabs-glued',
              selector: shortSelector(tabs),
              gapPx: Number((r2.left - r1.right).toFixed(1))
            })
          }
        }
      }
    }
    if (options.isRouting) {
      const groupTitles = Array.from(root.querySelectorAll('.routing-panel .routing-group-title')).map(el => (el.textContent || '').trim())
      if (!groupTitles.includes('浏览器网站') || !groupTitles.includes('其他应用')) {
        redlineIssues.push({ kind: 'routing-missing-browser-and-app-groups', groupTitles })
      }
      const targetGroups = root.querySelectorAll('.routing-panel .routing-quick-targets')
      for (const tg of targetGroups) {
        const directBtns = Array.from(tg.querySelectorAll(':scope > .routing-target-btn')).filter(isVisiblyRendered)
        if (directBtns.length > 3) {
          redlineIssues.push({ kind: 'routing-too-many-direct-targets', count: directBtns.length })
        }
      }
      const expandedDomains = root.querySelectorAll('.routing-panel .routing-app-domains')
      if (expandedDomains.length > 0) {
        redlineIssues.push({ kind: 'routing-app-domains-not-collapsed-by-default', count: expandedDomains.length })
      }
      const siteNames = root.querySelectorAll('.routing-panel .routing-row-name')
      for (const node of siteNames) {
        if (!isVisiblyRendered(node)) continue
        const ov = Math.round(node.scrollWidth - node.clientWidth)
        if (ov > 1) {
          overflowIssues.push({
            kind: 'routing-site-name-truncated',
            selector: shortSelector(node),
            text: (node.textContent || '').trim(),
            overflowPx: ov
          })
        }
      }
    }
    if (options.isRoutingDomains) {
      const searchInput = root.querySelector('.routing-panel input.routing-search-input')
      if (!searchInput || !isVisiblyRendered(searchInput)) {
        redlineIssues.push({ kind: 'routing-missing-domain-search-input' })
      } else {
        const inputBg = parseCssColor(getComputedStyle(searchInput).backgroundColor)
        if (inputBg[3] > 0.03) {
          redlineIssues.push({
            kind: 'routing-search-input-opaque-patch',
            selector: shortSelector(searchInput),
            bg: getComputedStyle(searchInput).backgroundColor
          })
        }
      }
    }

    // 6.5 根节点 <html> 严禁被组件样式污染出非预期边框（防止 Vue <style scoped> :global() 截断外溢）
    const htmlStyle = getComputedStyle(document.documentElement)
    const htmlBorderTop = parseFloat(htmlStyle.borderTopWidth) || 0
    const htmlBorderRight = parseFloat(htmlStyle.borderRightWidth) || 0
    const htmlBorderBottom = parseFloat(htmlStyle.borderBottomWidth) || 0
    const htmlBorderLeft = parseFloat(htmlStyle.borderLeftWidth) || 0
    if (htmlBorderTop > 0 || htmlBorderRight > 0 || htmlBorderBottom > 0 || htmlBorderLeft > 0) {
      geometryIssues.push({
        kind: 'html-root-border-leak',
        selector: 'html',
        border: htmlBorderTop + '/' + htmlBorderRight + '/' + htmlBorderBottom + '/' + htmlBorderLeft + 'px ' + htmlStyle.borderTopStyle + ' ' + htmlStyle.borderTopColor
      })
    }

    // 去重压缩，避免同一组件 20 条重复刷屏，但保留完整统计
    const dedupe = (arr, keyFn) => {
      const seen = new Set()
      return arr.filter(item => {
        const k = keyFn(item)
        if (seen.has(k)) return false
        seen.add(k)
        return true
      })
    }

    return {
      ok: contrastIssues.length === 0 && overflowIssues.length === 0 && geometryIssues.length === 0 && redlineIssues.length === 0,
      contrastIssues: dedupe(contrastIssues, x => x.selector + '|' + x.fg + '|' + x.bg),
      overflowIssues: dedupe(overflowIssues, x => x.selector + '|' + x.overflowPx),
      geometryIssues: dedupe(geometryIssues, x => x.kind + '|' + (x.selector || x.group)),
      redlineIssues,
      stats: {
        checkedText,
        checkedPlaceholders,
        checkedBoxes,
        totalContrastIssues: contrastIssues.length,
        totalOverflowIssues: overflowIssues.length,
        totalGeometryIssues: geometryIssues.length
      }
    }
  }

  async function stitchGridPng(tiles, title) {
    // 3 列布局拼图，每格顶部带主题标注条，零外部依赖
    const cols = Math.min(3, tiles.length)
    const rows = Math.ceil(tiles.length / cols)
    const pad = 16
    const headerH = 44
    const tileHeaderH = 28

    const imgs = await Promise.all(tiles.map(t => new Promise((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve({ ...t, img })
      img.onerror = reject
      img.src = 'data:image/png;base64,' + t.base64
    })))

    const cellW = Math.max(...imgs.map(t => t.img.width), 320)
    const cellH = Math.max(...imgs.map(t => t.img.height), 100)
    const canvas = document.createElement('canvas')
    canvas.width = pad + cols * (cellW + pad)
    canvas.height = headerH + pad + rows * (cellH + tileHeaderH + pad)
    const ctx = canvas.getContext('2d')

    // 整体棋盘暗灰底，避免纯白或纯黑隐藏边界瑕疵
    ctx.fillStyle = '#181c24'
    ctx.fillRect(0, 0, canvas.width, canvas.height)

    // 顶部大标题
    ctx.fillStyle = '#f1f5f9'
    ctx.font = 'bold 16px "Segoe UI", "Microsoft YaHei UI", sans-serif'
    ctx.fillText(title, pad, 28)

    imgs.forEach((tile, idx) => {
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const x = pad + col * (cellW + pad)
      const y = headerH + pad + row * (cellH + tileHeaderH + pad)

      // 格子标题栏
      ctx.fillStyle = tile.issueCount > 0 ? '#3b1d26' : '#242a36'
      ctx.fillRect(x, y, cellW, tileHeaderH)
      ctx.fillStyle = '#f8fafc'
      ctx.font = '600 12px "Segoe UI", "Microsoft YaHei UI", sans-serif'
      const badge = tile.issueCount > 0 ? ' [异常 ' + tile.issueCount + ']' : ' [PASS]'
      ctx.fillText(tile.label + badge, x + 8, y + 18)

      // 格子背景与图像居中绘制
      ctx.fillStyle = tile.darkWallpaper ? '#0e1628' : '#dce6f2'
      ctx.fillRect(x, y + tileHeaderH, cellW, cellH)
      const dx = x + Math.round((cellW - tile.img.width) / 2)
      const dy = y + tileHeaderH + Math.round((cellH - tile.img.height) / 2)
      ctx.drawImage(tile.img, dx, dy)

      // 边框
      ctx.strokeStyle = tile.issueCount > 0 ? '#f87171' : '#3a4254'
      ctx.lineWidth = 1
      ctx.strokeRect(x + 0.5, y + 0.5, cellW - 1, cellH + tileHeaderH - 1)
    })

    return canvas.toDataURL('image/png').replace(/^data:image\\/png;base64,/, '')
  }

  window.__dhlThemeAudit = {
    auditRoot,
    stitchGridPng,
    parseCssColor,
    extractGradientRepresentativeColor,
    alphaOver,
    relativeLuminance,
    contrastRatio,
    getEffectiveBackground,
    rgbHex
  }
  return true
})()`

/** 统一注入丰富的跨功能测试数据（确保历史、追问、剪贴、便签、中转等全部饱满可测）。 */
async function seedRichPreviewData(cdp) {
  await cdp.evalJs(`(() => {
    const hub = window.__hub
    if (!hub) throw new Error('window.__hub 未暴露（需在 Vite dev 模式运行）')
    const now = Date.now()

    // 1) 减少动画便于瞬间稳定截图和检测，不干扰最终真实样式
    hub.state.ui.islandReducedMotion = true

    // 2) 注入翻译与快问历史记录 + 当前快问多轮追问对话
    hub.state.translation.source = 'DesktopHub Lite supports multi-theme visual verification.'
    hub.state.translation.status = 'done'
    hub.state.translation.result = {
      text: 'DesktopHub Lite 支持全主题自动化视觉校验。',
      provider: 'OpenAI',
      model: 'gpt-4.1-mini',
      direction: 'en-zh',
      elapsedMs: 620
    }
    hub.state.translation.askInput = '请对比流晶与蓝晒图纸的主题变量差异'
    hub.state.translation.askStatus = 'done'
    hub.state.translation.askHistory = [
      {
        id: 'ask-turn-1',
        question: '为什么浅色主题容易出现文字发白不可见？',
        answer: '因为组件里直接写死了 #fff 或高透明白字，未通过语义变量 --text / --text-2 随主题切换。',
        provider: 'OpenAI',
        model: 'gpt-4.1-mini',
        elapsedMs: 540,
        createdAt: now - 120_000
      },
      {
        id: 'ask-turn-2',
        question: '那深色特色主题还需要注意哪些细节？',
        answer: '重点关注边框层次、输入框 placeholder 对比度、激活按钮文字反色（--accent-text）以及悬停底色。',
        provider: 'OpenAI',
        model: 'gpt-4.1-mini',
        elapsedMs: 480,
        createdAt: now - 45_000
      }
    ]
    hub.state.translation.history = [
      {
        id: 'hist-ask-1',
        mode: 'ask',
        title: '为什么浅色主题容易出现文字发白不可见？',
        sourceText: '为什么浅色主题容易出现文字发白不可见？',
        resultText: '因为组件里直接写死了 #fff 或高透明白字，未通过语义变量 --text / --text-2 随主题切换。',
        model: 'gpt-4.1-mini',
        messages: [
          { role: 'user', content: '为什么浅色主题容易出现文字发白不可见？', createdAt: now - 120_000 },
          { role: 'assistant', content: '因为组件里直接写死了 #fff 或高透明白字，未通过语义变量 --text / --text-2 随主题切换。', createdAt: now - 118_000 }
        ],
        createdAt: now - 120_000,
        updatedAt: now - 45_000
      },
      {
        id: 'hist-tr-1',
        mode: 'translate',
        title: 'DesktopHub Lite supports multi-theme...',
        sourceText: 'DesktopHub Lite supports multi-theme visual verification.',
        resultText: 'DesktopHub Lite 支持全主题自动化视觉校验。',
        direction: 'en-zh',
        model: 'gpt-4.1-mini',
        messages: [],
        createdAt: now - 300_000,
        updatedAt: now - 300_000
      }
    ]
    hub.state.translation.historyLoaded = true

    // 3) 预置便签本地存储，确保便签页有分类、待办、备注与历史记录
    const stickyKey = 'desktophub-lite-sticky-notes-v2'
    if (!localStorage.getItem(stickyKey)) {
      localStorage.setItem(stickyKey, JSON.stringify({
        version: 2,
        activeCategoryId: 'cat-audit',
        categories: [
          {
            id: 'cat-audit',
            name: '今日待办',
            cycle: { mode: 'daily', weekStartDay: 1, lastRolloverDate: '2026-12-13' },
            items: [
              { id: 'st-1', text: '全主题收起态与展开态对比度复查', done: false, note: '重点核对浅色、蓝晒与流晶玻璃', createdAt: now - 3600_000, updatedAt: now - 1200_000 },
              { id: 'st-2', text: '检查中转叠卡与拖拽高亮层次', done: true, note: '', createdAt: now - 7200_000, updatedAt: now - 600_000 },
              { id: 'st-3', text: '确认音频横向音量条与局部滚动不裁切', done: false, note: '', createdAt: now - 1800_000, updatedAt: now - 300_000 }
            ],
            archives: []
          },
          {
            id: 'cat-ideas',
            name: '灵感摘记',
            cycle: { mode: 'none', weekStartDay: 1, lastRolloverDate: '2026-12-13' },
            items: [
              { id: 'st-4', text: '特色主题保留独立轮廓与微交互节奏', done: false, note: '', createdAt: now - 5000_000, updatedAt: now - 5000_000 }
            ],
            archives: []
          }
        ]
      }))
    }
    return true
  })()`)
}

async function applyThemeSpec(cdp, spec) {
  await cdp.evalJs(`(async () => {
    const hub = window.__hub
    hub.setTheme(${JSON.stringify(spec.theme)})
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    // 切换流晶预览壁纸明暗，并通过根级 data-crystal-backdrop-tone 驱动 IslandEntry 真实响应式极性（切形态/重渲染永不丢失）
    if (${JSON.stringify(spec.theme)} === 'crystal') {
      const tone = ${JSON.stringify(spec.crystalTone === 'dark' ? 'dark' : 'light')}
      const targetText = tone === 'dark' ? '深色壁纸' : '浅色壁纸'
      const btn = Array.from(document.querySelectorAll('.wallpaper-switch button')).find(b => b.textContent?.trim() === targetText)
      if (btn) btn.click()
      document.documentElement.setAttribute('data-crystal-preview-tone', tone)
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    } else {
      document.documentElement.removeAttribute('data-crystal-preview-tone')
      document.querySelectorAll('[data-crystal-backdrop-tone]').forEach(el => {
        el.removeAttribute('data-crystal-backdrop-tone')
      })
    }
    if (${JSON.stringify(spec.theme)} === 'ink' && hub.inkDecay?.setPreset) {
      hub.inkDecay.setPreset(${JSON.stringify(spec.inkPreset || 'ghost')})
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
    }
    return document.documentElement.dataset.theme
  })()`)
  await sleep(160)
}

async function clickDemoButton(cdp, label) {
  return cdp.evalJs(`(async () => {
    const toggle = document.querySelector('.trigger-toggle')
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
      toggle.click()
      await new Promise(r => setTimeout(r, 80))
    }
    const btn = Array.from(document.querySelectorAll('.demo-drawer button')).find(b => b.textContent?.trim() === ${JSON.stringify(label)})
    if (!btn) return false
    btn.click()
    await new Promise(r => setTimeout(r, 120))
    const closeBtn = Array.from(document.querySelectorAll('.demo-drawer .drawer-link')).find(b => b.textContent?.trim() === '收起')
    if (closeBtn) closeBtn.click()
    await new Promise(r => setTimeout(r, 80))
    return true
  })()`)
}

async function setKeepOpenCheckbox(cdp, checked) {
  await cdp.evalJs(`(async () => {
    const toggle = document.querySelector('.trigger-toggle')
    if (toggle && toggle.getAttribute('aria-expanded') !== 'true') {
      toggle.click()
      await new Promise(r => setTimeout(r, 60))
    }
    const label = Array.from(document.querySelectorAll('.drawer-check')).find(l => l.textContent?.includes('保持展开'))
    const input = label?.querySelector('input[type="checkbox"]')
    if (input && input.checked !== ${JSON.stringify(checked)}) {
      input.click()
    }
    const closeBtn = Array.from(document.querySelectorAll('.demo-drawer .drawer-link')).find(b => b.textContent?.trim() === '收起')
    if (closeBtn) closeBtn.click()
    await new Promise(r => setTimeout(r, 60))
  })()`)
}

async function captureElementPng(cdp, selector, padding = 14) {
  const clip = await cdp.evalJs(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)})
    if (!el) return null
    const r = el.getBoundingClientRect()
    const pad = ${padding}
    const x = Math.max(0, Math.floor(r.left - pad))
    const y = Math.max(0, Math.floor(r.top - pad))
    const width = Math.min(window.innerWidth - x, Math.ceil(r.width + pad * 2))
    const height = Math.min(window.innerHeight - y, Math.ceil(r.height + pad * 2))
    if (width < 4 || height < 4) return null
    return { x, y, width, height, scale: 1 }
  })()`)
  if (!clip) return null
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png', clip })
  return shot.data
}

/** 校验全部 9 主题（含 system 亮/暗 2 态）切换完整性、变量差异和流晶退出零残留。 */
async function verifyThemeSwitchingIntegrity(cdp) {
  const issues = []
  const snapshots = {}

  async function readRootVars() {
    return cdp.evalJs(`(() => {
      const root = document.documentElement
      const s = getComputedStyle(root)
      return {
        dataTheme: root.dataset.theme,
        surface: s.getPropertyValue('--surface').trim(),
        text: s.getPropertyValue('--text').trim(),
        text2: s.getPropertyValue('--text-2').trim(),
        accent: s.getPropertyValue('--accent').trim(),
        line: s.getPropertyValue('--line').trim(),
        barBg: s.getPropertyValue('--bar-bg').trim(),
        hasCrystalBackdrop: Boolean(document.querySelector('.crystal-caustic-canvas, canvas.crystal-caustic, .crystal-backdrop')),
        hasInkBackdrop: Boolean(document.querySelector('.decay-neuro-backdrop canvas.decay-neuro-backdrop__canvas'))
      }
    })()`)
  }

  // 1) system 浅色偏好与深色偏好
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] })
  await cdp.evalJs(`window.__hub.setTheme('system')`)
  await cdp.evalJs(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`)
  await sleep(200)
  const sysLight = await readRootVars()
  if (sysLight.dataTheme !== 'light') {
    issues.push(`system 浅色偏好未映射到 light，实际为 ${sysLight.dataTheme}`)
  }

  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })
  await cdp.evalJs(`window.__hub.setTheme('system')`)
  await cdp.evalJs(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`)
  await sleep(200)
  const sysDark = await readRootVars()
  if (sysDark.dataTheme !== 'dark') {
    issues.push(`system 深色偏好未映射到 dark，实际为 ${sysDark.dataTheme}`)
  }
  if (sysLight.surface === sysDark.surface || sysLight.text === sysDark.text) {
    issues.push('system 亮/暗切换后核心变量 --surface / --text 未变化')
  }

  // 恢复默认深色媒体偏好
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })

  // 2) 遍历其余显式主题，切入并切出 crystal / ink 验证无残留
  const ordered = ['light', 'dark', 'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink', 'light']
  for (const mode of ordered) {
    await cdp.evalJs(`window.__hub.setTheme(${JSON.stringify(mode)})`)
    await sleep(140)
    const snap = await readRootVars()
    if (snap.dataTheme !== mode) {
      issues.push(`切换到 ${mode} 后 data-theme 异常：${snap.dataTheme}`)
    }
    for (const k of ['surface', 'text', 'text2', 'accent', 'line', 'barBg']) {
      if (!snap[k]) issues.push(`主题 ${mode} 缺少核心变量 ${k}`)
    }
    if (mode !== 'crystal' && snap.hasCrystalBackdrop) {
      issues.push(`退出 crystal 切到 ${mode} 后仍残留流晶背景/Canvas`)
    }
    if (mode === 'ink' && !snap.hasInkBackdrop) {
      issues.push('进入 ink 主题后未挂载 DecayNeuroBackdrop WebGL2 画布')
    }
    if (mode !== 'ink' && snap.hasInkBackdrop) {
      issues.push(`退出 ink 切到 ${mode} 后仍残留墨融 WebGL2 背景画布`)
    }
    snapshots[mode] = snap
  }

  // 校验全部显式主题具备独立视觉令牌（不雷同）
  const uniqueSurfaces = new Set(Object.values(snapshots).map(s => s.surface + '|' + s.accent))
  if (uniqueSurfaces.size < 8) {
    issues.push(`主题核心令牌区分度异常偏低，仅发现 ${uniqueSurfaces.size} 组不同 surface/accent`)
  }

  return { ok: issues.length === 0, issues, snapshots }
}

/** 墨融（ink）主题专项校验：独立启用 SwiftShader WebGL2 实例，验证三载体真实着色器编译挂载、零报错、4 预设零黑蓝调与 7 项特色主题单行不折行。 */
async function verifyInkThemeHealth(browserExe, vitePort) {
  const issues = []
  const glCdpPort = await getFreePort()
  const glUserDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dhl-ink-webgl-'))
  let glProc = null
  let glCdp = null
  try {
    const launched = await startHeadlessBrowser(browserExe, glCdpPort, glUserDataDir, { enableSwiftShader: true })
    glProc = launched.child
    glCdp = await createCdpClient(launched.wsUrl)
    const consoleErrors = []
    glCdp.ws.addEventListener('message', event => {
      try {
        const msg = JSON.parse(event.data)
        if (msg.method === 'Runtime.consoleAPICalled') {
          const type = msg.params?.type
          if (type === 'error' || type === 'warning') {
            const text = (msg.params?.args || []).map(a => a.value ?? a.description ?? '').join(' ')
            if (text.includes('DecayNeuroBackdrop') || type === 'error') {
              consoleErrors.push(`${type}: ${text}`)
            }
          }
        }
      } catch { /* ignore */ }
    })

    await glCdp.send('Page.enable')
    await glCdp.send('Runtime.enable')
    await glCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    })
    await glCdp.send('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` })
    for (let i = 0; i < 60; i++) {
      const ready = await glCdp.evalJs(`Boolean(window.__hub && document.querySelector('.island'))`)
      if (ready) break
      await sleep(150)
    }
    await glCdp.evalJs(PAGE_AUDIT_HELPERS)

    await glCdp.evalJs(`(async () => {
      const hub = window.__hub
      hub.setTheme('ink')
      hub.state.ui.islandShape = 'floating'
      hub.state.ui.islandExpanded = false
      hub.openSettings('appearance')
      await new Promise(r => setTimeout(r, 240))
    })()`)

    const presets = [
      { id: 'ghost', tone: 'light' },
      { id: 'ivory', tone: 'light' },
      { id: 'silver', tone: 'dark' },
      { id: 'amber', tone: 'dark' }
    ]
    for (const preset of presets) {
      const check = await glCdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.inkDecay.setPreset(${JSON.stringify(preset.id)})
        await new Promise(r => setTimeout(r, 140))
        const root = document.documentElement
        const s = getComputedStyle(root)
        const win = document.querySelector('.settings-ui .win')
        const winStyle = win ? getComputedStyle(win) : null
        const parse = window.__dhlThemeAudit.parseCssColor
        const tokens = [
          ['--accent', s.getPropertyValue('--accent').trim()],
          ['--bar-border', s.getPropertyValue('--bar-border').trim()],
          ['--island-rim', s.getPropertyValue('--island-rim').trim()],
          ['--page-bg', s.getPropertyValue('--page-bg').trim()],
          ['--surface', s.getPropertyValue('--surface').trim()],
          ['--w-accent', winStyle ? winStyle.getPropertyValue('--w-accent').trim() : '']
        ]
        const blueViolations = []
        for (const [name, raw] of tokens) {
          if (!raw) continue
          const rgba = parse(raw)
          if (rgba[3] > 0.05 && rgba[2] - Math.max(rgba[0], rgba[1]) > 18) {
            blueViolations.push(name + '=' + raw)
          }
        }
        const islandCanvas = document.querySelector('.island .decay-neuro-backdrop.is-webgl-ready canvas.decay-neuro-backdrop__canvas')
        const winCanvas = document.querySelector('.settings-ui .win .decay-neuro-backdrop.is-webgl-ready canvas.decay-neuro-backdrop__canvas')
        const islandDisp = document.querySelector('.island .decay-neuro-backdrop feDisplacementMap')
        const winDisp = document.querySelector('.settings-ui .win .decay-neuro-backdrop feDisplacementMap')
        const islandTurb = document.querySelector('.island .decay-neuro-backdrop feTurbulence')
        const winTurb = document.querySelector('.settings-ui .win .decay-neuro-backdrop feTurbulence')
        const styleSegItems = Array.from(document.querySelectorAll('.style-theme-row .seg-item'))
        const styleSegTops = new Set(styleSegItems.map(el => Math.round(el.getBoundingClientRect().top)))
        const styleSeg = document.querySelector('.style-theme-row .seg')
        const styleRow = document.querySelector('.style-theme-row')
        const segOverflow = styleSeg && styleRow
          ? styleSeg.getBoundingClientRect().right > styleRow.getBoundingClientRect().right + 2
          : false
        return {
          inkPreset: root.dataset.inkPreset,
          inkTone: root.dataset.inkTone,
          blueViolations,
          islandWebglOk: Boolean(islandCanvas && islandCanvas.width > 0 && islandCanvas.height > 0),
          winWebglOk: Boolean(winCanvas && winCanvas.width > 0 && winCanvas.height > 0),
          decaySvgFilterOk: Boolean(islandDisp && winDisp && islandTurb && winTurb),
          styleThemeCount: styleSegItems.length,
          styleThemeRows: styleSegTops.size,
          segOverflow
        }
      })()`)
      if (check.inkPreset !== preset.id || check.inkTone !== preset.tone) {
        issues.push(`墨融预设 ${preset.id} 根节点属性异常：preset=${check.inkPreset}, tone=${check.inkTone}`)
      }
      if (!check.islandWebglOk) {
        issues.push(`墨融预设 ${preset.id} 灵动岛 WebGL2 画布未成功挂载`)
      }
      if (!check.winWebglOk) {
        issues.push(`墨融预设 ${preset.id} 设置窗口 WebGL2 画布未成功挂载`)
      }
      if (!check.decaySvgFilterOk) {
        issues.push(`墨融预设 ${preset.id} 未挂载 Vue Bits DecayCard SVG feTurbulence/feDisplacementMap 滤镜`)
      }
      if (check.blueViolations.length > 0) {
        issues.push(`墨融预设 ${preset.id} 检测到黑蓝/蓝调污染：${check.blueViolations.join(', ')}`)
      }
      if (check.styleThemeCount !== 7 || check.styleThemeRows !== 1 || check.segOverflow) {
        issues.push(`特色主题行 7 项布局异常：count=${check.styleThemeCount}, rows=${check.styleThemeRows}, overflow=${check.segOverflow}`)
      }
    }

    // 校验贴顶刘海（notch）统一 buildNotchPath clipPath（根除耳翼竖直交界缝）与贴顶分层（split）双画布挂载
    const notchAndSplitCheck = await glCdp.evalJs(`(async () => {
      const hub = window.__hub
      hub.closeSettings()
      hub.inkDecay.setPreset('ghost')
      hub.state.ui.islandShape = 'notch'
      hub.state.ui.islandExpanded = false
      await new Promise(r => setTimeout(r, 220))
      const notchRoot = document.querySelector('.island .decay-neuro-backdrop--notch.is-webgl-ready')
      const notchClipD = notchRoot?.querySelector('clipPath path')?.getAttribute('d') || ''
      const notchClipStyle = notchRoot ? getComputedStyle(notchRoot).clipPath : ''
      const notchDisp = notchRoot?.querySelector('feDisplacementMap')

      hub.state.ui.islandExpanded = true
      await new Promise(r => setTimeout(r, 240))
      const notchExpandedClipD = document.querySelector('.island .decay-neuro-backdrop--notch clipPath path')?.getAttribute('d') || ''
      const burstScale = parseFloat(notchDisp?.getAttribute('scale') || '0')

      hub.state.ui.islandShape = 'split'
      hub.state.ui.islandExpanded = true
      await new Promise(r => setTimeout(r, 240))
      const topCanvas = document.querySelector('.island-top-shell .decay-neuro-backdrop.is-webgl-ready canvas')
      const topClipD = document.querySelector('.island-top-shell .decay-neuro-backdrop--notch clipPath path')?.getAttribute('d') || ''
      const cardCanvas = document.querySelector('.island-body-shell .decay-neuro-backdrop.is-webgl-ready canvas')
      return {
        notchCollapsedOk: Boolean(notchRoot && notchClipD.length > 20 && notchClipStyle.includes('url(')),
        notchExpandedOk: notchExpandedClipD.length > 20 && notchExpandedClipD !== notchClipD,
        burstActiveOk: Number.isFinite(burstScale) && burstScale > 0,
        topOk: Boolean(topCanvas && topCanvas.width > 0 && topCanvas.height > 0 && topClipD.length > 20),
        cardOk: Boolean(cardCanvas && cardCanvas.width > 0 && cardCanvas.height > 0)
      }
    })()`)
    if (!notchAndSplitCheck.notchCollapsedOk || !notchAndSplitCheck.notchExpandedOk) {
      issues.push(`墨融贴顶刘海（notch）统一 buildNotchPath clipPath 异常：${JSON.stringify(notchAndSplitCheck)}`)
    }
    if (!notchAndSplitCheck.burstActiveOk) {
      issues.push('墨融展开切换未触发 Vue Bits DecayCard feDisplacementMap 液态爆发')
    }
    if (!notchAndSplitCheck.topOk || !notchAndSplitCheck.cardOk) {
      issues.push(`墨融贴顶分层（split）双 WebGL2 画布或顶栏 clipPath 异常：top=${notchAndSplitCheck.topOk}, card=${notchAndSplitCheck.cardOk}`)
    }
    if (consoleErrors.length > 0) {
      issues.push(`墨融 WebGL2 控制台报错/警告：${consoleErrors.join(' | ')}`)
    }
  } finally {
    if (glCdp?.ws) {
      try { glCdp.ws.close() } catch { /* ignore */ }
    }
    if (glProc) {
      try { glProc.kill() } catch { /* ignore */ }
    }
    await sleep(250)
    await fs.rm(glUserDataDir, { recursive: true, force: true }).catch(() => {})
  }
  return { ok: issues.length === 0, issues }
}

const VIEW_DEFINITIONS = [
  {
    id: '01-collapsed-floating',
    title: '01 收起态 · 悬浮胶囊（微读数 + 徽标 + 沿边发丝进度环）',
    selector: '.island-shell, .island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, false)
      await cdp.evalJs(`(() => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandExpanded = false
        hub.state.ui.islandAppearance.keepCapsuleVisible = true
        hub.state.capsuleReceipt = null
      })()`)
      await clickDemoButton(cdp, 'Orca 工作中图标')
      await clickDemoButton(cdp, '模拟打包')
      await sleep(220)
    }
  },
  {
    id: '02-collapsed-notch',
    title: '02 收起态 · 贴顶刘海（轮廓 + 耳翼 + 微读数）',
    selector: '.island-shell, .island',
    prepare: async (cdp) => {
      await clickDemoButton(cdp, '结束任务')
      await setKeepOpenCheckbox(cdp, false)
      await cdp.evalJs(`(() => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'notch'
        hub.state.ui.islandExpanded = false
        hub.state.ui.islandAppearance.keepCapsuleVisible = true
        hub.state.capsuleReceipt = null
      })()`)
      await clickDemoButton(cdp, 'Orca 工作中图标')
      await sleep(200)
    }
  },
  {
    id: '03-collapsed-receipt',
    title: '03 收起态 · 瞬态回执（横向音量条 + 滚轮翻字 + 图标互换）',
    selector: '.island-hit-area, .island',
    prepare: async (cdp) => {
      await clickDemoButton(cdp, '结束任务')
      await setKeepOpenCheckbox(cdp, false)
      await cdp.evalJs(`(() => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandExpanded = false
        hub.state.ui.islandAppearance.keepCapsuleVisible = true
        hub.state.capsuleReceipt = null
        hub.livingMotion?.resetLivingPreview()
        hub.livingMotion?.triggerVolumeReceipt(68, false, 1)
      })()`)
      await sleep(220)
    }
  },
  {
    id: '03b-collapsed-living-split',
    title: '03b 收起态 · 胶囊内声波 + 紧凑 Orca 机器人（保留 CPU/内存遥测）+ 站点出口',
    selector: '.island-hit-area',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, false)
      await cdp.evalJs(`(() => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandExpanded = false
        hub.state.ui.islandAppearance.keepCapsuleVisible = true
        hub.state.ui.islandAppearance.telemetryMode = 'always'
        hub.state.capsuleReceipt = null
        hub.livingMotion?.setLivingPreview({
          audioPlaying: true,
          audioMuted: false,
          orcaQuickCardOpen: false,
          telemetry: {
            netState: 'ready',
            downBps: 128000,
            upBps: 42000,
            cpuPercent: 28,
            gpuPercent: 12,
            memoryPercent: 52
          },
          peripherals: [
            { id: 'kb-preview', name: 'Keychron K2', kind: 'keyboard', percent: 69, charging: false, transport: 'bluetooth', stale: false },
            { id: 'ms-preview', name: 'GPW 3', kind: 'mouse', percent: 74, charging: false, transport: 'logitech-hidpp', stale: false }
          ],
          wechatAttention: true,
          orcaStatus: {
            enabled: true,
            running: true,
            workingCount: 2,
            blockedCount: 0,
            waitingCount: 0,
            phase: 'working',
            label: 'Orca 思考中·2',
            tooltip: 'DesktopHub-Lite · 后台构建'
          },
          activeSiteExit: {
            domain: 'x.com',
            label: 'X',
            currentTarget: '鹿',
            configuredTarget: '鹿',
            connectionCount: 4,
            browser: 'msedge.exe',
            availableTargets: ['鹿', '三毛', 'DIRECT']
          }
        })
      })()`)
      await sleep(260)
    }
  },
  {
    id: '03c-collapsed-orca-quick-card',
    title: '03c 收起态 · Orca 任务速览微卡（内嵌机器人图标 + 操作按钮）',
    selector: '.island-hit-area',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, false)
      await cdp.evalJs(`(() => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandExpanded = false
        hub.state.ui.islandAppearance.keepCapsuleVisible = true
        hub.state.ui.islandAppearance.telemetryMode = 'smart'
        hub.state.capsuleReceipt = null
        hub.livingMotion?.setLivingPreview({
          audioPlaying: false,
          orcaQuickCardOpen: true,
          orcaStatus: {
            enabled: true,
            running: true,
            workingCount: 2,
            blockedCount: 0,
            waitingCount: 0,
            phase: 'working',
            label: 'DesktopHub-Lite · 后台干活中',
            tooltip: '正在执行多主题逐图复验与核心编译'
          }
        })
      })()`)
      await sleep(260)
    }
  },
  {
    id: '04-apps-search',
    title: '04 展开态 · 应用（拼音搜索结果与分类）',
    selector: '.island',
    prepare: async (cdp) => {
      await clickDemoButton(cdp, '结束任务')
      await cdp.evalJs(`(() => { window.__hub?.livingMotion?.resetLivingPreview() })()`)
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.capsuleReceipt = null
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'applications'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 120))
        // 确保在应用子 Tab
        const appTab = Array.from(document.querySelectorAll('.island [role="tab"]')).find(t => t.textContent?.includes('应用'))
        if (appTab) appTab.click()
        await new Promise(r => setTimeout(r, 80))
        // 输入拼音搜索 wx（命中微信）
        const input = document.querySelector('.island .app-search-box input, .island input[type="search"], .island .search-input')
        if (input) {
          input.value = 'wx'
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
      })()`)
      await sleep(180)
    }
  },
  {
    id: '05-apps-desktop-files',
    title: '05 展开态 · 应用 -> 桌面文件子 Tab 列表',
    selector: '.island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        if (document.querySelector('.ql-modal-dialog')) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          await new Promise(r => setTimeout(r, 80))
        }
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'applications'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 100))
        // 清空搜索词
        const input = document.querySelector('.island .app-search-box input, .island input[type="search"], .island .search-input')
        if (input && input.value) {
          input.value = ''
          input.dispatchEvent(new Event('input', { bubbles: true }))
        }
        const desktopTab = Array.from(document.querySelectorAll('.island [role="tab"]')).find(t => t.textContent?.includes('桌面文件'))
        if (desktopTab) desktopTab.click()
        await new Promise(r => setTimeout(r, 180))
      })()`)
      await sleep(180)
    }
  },
  {
    id: '05b-apps-desktop-files-quicklook',
    title: '05b 桌面文件复用文件中转 QuickLookViewer 预览态',
    selector: '.ql-modal-dialog',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        if (document.querySelector('.ql-modal-dialog')) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          await new Promise(r => setTimeout(r, 80))
        }
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'applications'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 100))
        const desktopTab = Array.from(document.querySelectorAll('.island [role="tab"]')).find(t => t.textContent?.includes('桌面文件'))
        if (desktopTab) desktopTab.click()
        await new Promise(r => setTimeout(r, 180))
        // 点击 Markdown 文档项触发复用 QuickLookViewer（带格式渲染/源码/编辑/切换/系统打开/关闭完整控件）
        const items = Array.from(document.querySelectorAll('.desktop-files .df-item:not(.is-dir)'))
        const mdItem = items.find(el => el.textContent?.includes('.md')) || items[0]
        if (mdItem) mdItem.click()
        await new Promise(r => setTimeout(r, 220))
      })()`)
      await sleep(180)
    },
    cleanup: async (cdp) => {
      await cdp.evalJs(`(async () => {
        if (document.querySelector('.ql-modal-dialog')) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
          await new Promise(r => setTimeout(r, 120))
        }
      })()`)
    }
  },
  {
    id: '06-clipboard',
    title: '06 展开态 · 剪贴板（历史列表、搜索与筛选）',
    selector: '.island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.clipboardView = 'history'
        hub.state.ui.query = ''
        hub.state.ui.islandPage = 'clipboard'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '07-translation-ask',
    title: '07 展开态 · 翻译与快问（追问气泡与历史按钮）',
    selector: '.island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.translation.mode = 'ask'
        hub.state.ui.islandPage = 'translation'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '08-files-shelf',
    title: '08 展开态 · 文件中转（叠卡视觉层次与操作按钮）',
    selector: '.island',
    prepare: async (cdp) => {
      await clickDemoButton(cdp, '载入多格式示例')
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'files'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(180)
    }
  },
  {
    id: '09-audio-mixer',
    title: '09 展开态 · 音频混音（横向音量条与局部滚动）',
    selector: '.island',
    auditOptions: { isAudio: true },
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'audio'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '10-pack-console',
    title: '10 展开态 · 控制（打包控制台与端口哨兵）',
    selector: '.island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'pack'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '10b-flclash-routing',
    title: '10b 展开态 · FlClash 分流管理（快捷切换与分段器）',
    selector: '.island',
    auditOptions: { isRouting: true },
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'routing'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
        const quickTab = document.querySelector('.routing-panel .routing-tab[data-tab="quick"]')
          || Array.from(document.querySelectorAll('.routing-panel .routing-tab')).find(el => (el.textContent || '').includes('快捷切换'))
        if (quickTab && !quickTab.classList.contains('is-on')) quickTab.click()
        await new Promise(r => setTimeout(r, 120))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '10c-flclash-routing-domains',
    title: '10c 展开态 · FlClash 分流管理（域名规则搜索框与 CTA）',
    selector: '.island',
    auditOptions: { isRoutingDomains: true },
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'routing'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
        const domTab = document.querySelector('.routing-panel .routing-tab[data-tab="domains"]')
          || Array.from(document.querySelectorAll('.routing-panel .routing-tab')).find(el => (el.textContent || '').includes('域名规则'))
        if (domTab && !domTab.classList.contains('is-on')) domTab.click()
        await new Promise(r => setTimeout(r, 160))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '11-sticky-notes',
    title: '11 展开态 · 便签（重构编辑区、分类与工具栏）',
    selector: '.island',
    prepare: async (cdp) => {
      await setKeepOpenCheckbox(cdp, true)
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.closeSettings()
        hub.state.ui.islandShape = 'floating'
        hub.state.ui.islandPage = 'sticky'
        hub.state.ui.islandExpanded = true
        await new Promise(r => setTimeout(r, 150))
      })()`)
      await sleep(160)
    }
  },
  {
    id: '12-orca-question-and-dock-hover',
    title: '12 展开态 · Orca 提问浮卡 + 图标坞悬停标题位预览',
    selector: '.island',
    prepare: async (cdp) => {
      await clickDemoButton(cdp, 'Orca 待确认提问')
      await sleep(160)
      // 点击收起态胶囊上的提问提醒展开直答浮卡
      await cdp.evalJs(`(async () => {
        const btn = document.querySelector('.capsule-prompt-pill, .approval-pill, .capsule-orca-prompt, .island button[aria-label*="提问"], .island button[aria-label*="回答"]')
        if (btn) btn.click()
        else {
          const cap = document.querySelector('.island-capsule, .capsule-body')
          if (cap) cap.click()
        }
        await new Promise(r => setTimeout(r, 180))
      })()`)
      await sleep(180)
    }
  },
  {
    id: '13-settings-appearance',
    title: '13 设置窗口 · 外观（双行主题选择器、分段器、滑块、开关）',
    selector: '.settings-ui .win',
    auditOptions: { isSettings: true },
    prepare: async (cdp) => {
      await clickDemoButton(cdp, '结束任务')
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.state.ui.islandExpanded = false
        hub.state.ui.settingsSection = 'appearance'
        hub.state.ui.settingsOpen = true
        await new Promise(r => setTimeout(r, 180))
      })()`)
      await sleep(180)
    }
  },
  {
    id: '14-settings-all-tabs',
    title: '14 设置窗口 · 全部 7 页签巡检（截图展示：模型与翻译）',
    selector: '.settings-ui .win',
    auditOptions: { isSettings: true },
    multiSettingsTabs: true,
    prepare: async (cdp) => {
      await cdp.evalJs(`(async () => {
        const hub = window.__hub
        hub.state.ui.islandExpanded = false
        hub.state.ui.settingsOpen = true
        hub.state.ui.settingsSection = 'translation'
        await new Promise(r => setTimeout(r, 160))
      })()`)
      await sleep(160)
    }
  }
]

/** 专门测试底栏图标坞悬停触发顶部标题位原位预览且无 Tooltip 气泡。 */
async function verifyDockHoverPreview(cdp) {
  await setKeepOpenCheckbox(cdp, true)
  await cdp.evalJs(`(async () => {
    const hub = window.__hub
    hub.closeSettings()
    hub.state.ui.islandShape = 'floating'
    hub.state.ui.islandNavLayout = 'dock'
    hub.state.ui.islandPage = 'applications'
    hub.state.ui.islandExpanded = true
    await new Promise(r => setTimeout(r, 150))
  })()`)
  await sleep(120)

  const targetInfo = await cdp.evalJs(`(() => {
    const btns = Array.from(document.querySelectorAll('.drow .d-item:not(.more-slot)'))
    const clipBtn = btns.find(b => b.getAttribute('aria-label')?.includes('剪贴'))
    const moreBtn = document.querySelector('.drow .more-slot')
    if (!clipBtn || !moreBtn) return null
    const r = clipBtn.getBoundingClientRect()
    return {
      count: btns.length,
      label: clipBtn.getAttribute('aria-label') || '',
      hasTitle: clipBtn.hasAttribute('title'),
      moreLabel: moreBtn.getAttribute('aria-label') || '',
      x: Math.round(r.left + r.width / 2),
      y: Math.round(r.top + r.height / 2)
    }
  })()`)

  if (!targetInfo) {
    return { ok: false, reason: '未找到新版单行图标坞 .drow 分类按钮或 ⋯ 触发器' }
  }

  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: targetInfo.x, y: targetInfo.y })
  await sleep(100)
  const hoverInfo = await cdp.evalJs(`(() => {
    const overlay = document.querySelectorAll('.has-nav-tip,[data-tip],[role="tooltip"]')
    return { overlayCount: overlay.length, titleCount: document.querySelectorAll('.drow [title]').length }
  })()`)
  // 移开鼠标
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 10 })
  await sleep(60)

  const menuInfo = await cdp.evalJs(`(async () => {
    const more = document.querySelector('.drow .more-slot')
    more.click()
    await new Promise(r => setTimeout(r, 80))
    const menu = document.querySelector('.more-menu')
    const items = Array.from(menu?.querySelectorAll('.more-item') || []).map(el => el.textContent?.replace(/\\s+/g, ' ').trim() || '')
    const expanded = more.getAttribute('aria-expanded')
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await new Promise(r => setTimeout(r, 80))
    return { open: Boolean(menu), itemCount: items.length, items, expanded, closed: !document.querySelector('.more-menu') }
  })()`)

  const hasTrayMenuItem = Array.isArray(menuInfo.items) && menuInfo.items.some(t => t.includes('系统托盘'))
  const ok = targetInfo.count === 8 && !targetInfo.hasTitle && hoverInfo.overlayCount === 0 && hoverInfo.titleCount === 0 &&
    menuInfo.open && menuInfo.itemCount === 5 && hasTrayMenuItem && menuInfo.expanded === 'true' && menuInfo.closed
  return {
    ok,
    beforeTitle: '',
    afterTitle: `分类${targetInfo.count} / 菜单${menuInfo.itemCount}`,
    isPreview: hoverInfo.overlayCount === 0,
    reason: ok ? '' : `新版图标坞交互异常（按钮=${targetInfo.count}, title=${targetInfo.hasTitle}, 浮层=${hoverInfo.overlayCount}/${hoverInfo.titleCount}, 菜单=${JSON.stringify(menuInfo)}）`
  }
}

/**
 * 专项回归 1：全 3 种形态（floating / notch / split）× 全主题「收起态右键菜单」可见性、
 * elementFromPoint 可点击性、暗底亮度上限（防惨白闪瞎眼）、文字图标对比度，
 * 以及展开态应用右键菜单零双滚动条/零腰斩 + 流晶应用名称放宽防 4 字早截断断言。
 */
async function verifyContextMenusAndCrystalAppLabels(cdp, activeThemes) {
  const issues = []
  const shapes = ['floating', 'notch', 'split']
  await setKeepOpenCheckbox(cdp, false)

  const pageCollapsedMenuTest = async ({ shape, isDarkScene }) => {
    const hub = window.__hub
    const audit = window.__dhlThemeAudit
    hub.closeSettings()
    hub.state.ui.islandExpanded = false
    hub.state.ui.islandShape = shape
    await new Promise(r => setTimeout(r, 120))

    const target = document.querySelector('.island-top-shell') || document.querySelector('.island')
    if (!target) return { ok: false, reason: '未找到顶壳 .island-top-shell' }
    const tr = target.getBoundingClientRect()
    const cx = Math.round(tr.left + tr.width / 2)
    const cy = Math.round(tr.top + tr.height / 2)
    target.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: cx,
      clientY: cy,
      button: 2
    }))
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

    const menu = document.querySelector('.island-ctx-menu.is-compact-top')
    if (!menu) return { ok: false, reason: '右键未唤出 .island-ctx-menu.is-compact-top' }
    const mr = menu.getBoundingClientRect()
    const hostEl = shape === 'split'
      ? document.querySelector('.island-top-shell')
      : document.querySelector('.island')
    const hr = hostEl.getBoundingClientRect()

    if (mr.width < 120 || mr.height < 22) {
      return { ok: false, reason: '菜单尺寸异常过小 ' + Math.round(mr.width) + 'x' + Math.round(mr.height) }
    }
    if (mr.top < hr.top - 1 || mr.bottom > hr.bottom + 1 || mr.left < hr.left - 1 || mr.right > hr.right + 1) {
      return {
        ok: false,
        reason: '收起态菜单超出宿主被裁切 menu=(' + Math.round(mr.left) + ',' + Math.round(mr.top) + ',' + Math.round(mr.right) + ',' + Math.round(mr.bottom) + ') host=(' + Math.round(hr.left) + ',' + Math.round(hr.top) + ',' + Math.round(hr.right) + ',' + Math.round(hr.bottom) + ')'
      }
    }

    const items = Array.from(menu.querySelectorAll('.island-ctx-item'))
    if (items.length < 2) return { ok: false, reason: '菜单按钮不足 2 项' }
    for (const btn of items) {
      const br = btn.getBoundingClientRect()
      const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2)
      if (!hit || (!btn.contains(hit) && hit !== btn)) {
        return { ok: false, reason: '菜单按钮「' + (btn.textContent || '').trim() + '」中心点被遮挡或裁切' }
      }
    }

    const menuBg = audit.getEffectiveBackground(menu)
    const bgLuma = audit.relativeLuminance(menuBg)
    if (isDarkScene && bgLuma > 0.16) {
      return { ok: false, reason: '暗底右键菜单底板过亮刺眼 bg=' + audit.rgbHex(menuBg) + ' luma=' + bgLuma.toFixed(3) }
    }
    if (!isDarkScene && bgLuma < 0.65) {
      return { ok: false, reason: '亮底右键菜单底板过暗 bg=' + audit.rgbHex(menuBg) + ' luma=' + bgLuma.toFixed(3) }
    }
    for (const btn of items) {
      const itemBg = audit.getEffectiveBackground(btn)
      const fg = audit.parseCssColor(getComputedStyle(btn).color)
      const ratio = audit.contrastRatio(fg, itemBg)
      if (ratio < 4.5) {
        return { ok: false, reason: '菜单文字「' + (btn.textContent || '').trim() + '」对比度不足 ' + ratio.toFixed(2) + ' (fg=' + audit.rgbHex(fg) + ', bg=' + audit.rgbHex(itemBg) + ')' }
      }
      const svg = btn.querySelector('svg')
      if (svg) {
        const svgFg = audit.parseCssColor(getComputedStyle(svg).color)
        const svgRatio = audit.contrastRatio(svgFg, itemBg)
        if (svgRatio < 3.0) {
          return { ok: false, reason: '菜单图标对比度不足 ' + svgRatio.toFixed(2) + ' (fg=' + audit.rgbHex(svgFg) + ', bg=' + audit.rgbHex(itemBg) + ')' }
        }
      }
    }

    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 2, clientY: 2 }))
    return { ok: true }
  }

  for (const spec of activeThemes) {
    await applyThemeSpec(cdp, spec)
    for (const shape of shapes) {
      const res = await cdp.evalJs(`(${pageCollapsedMenuTest.toString()})(${JSON.stringify({ shape, isDarkScene: Boolean(spec.darkWallpaper) })})`)
      if (!res?.ok) {
        issues.push(`[${spec.id} / ${shape}] ${res?.reason || '未知错误'}`)
      }
    }
  }

  const pageAppMenuAndLabelsTest = async () => {
    const hub = window.__hub
    hub.state.ui.islandShape = 'split'
    hub.state.ui.islandPage = 'applications'
    hub.state.ui.activeCategoryId = 'all'
    hub.state.ui.islandAppearance.showAppNames = true
    hub.state.ui.islandExpanded = true
    await new Promise(r => setTimeout(r, 280))

    if (!hub.state.apps.some(a => a.name === '任务管理器')) {
      hub.state.apps.unshift(
        { id: 'a-audit-taskmgr', name: '任务管理器', target: 'C:\\Windows\\System32\\Taskmgr.exe', categoryId: 'c-dev', color: '#E0A33E', initials: '任', hidden: false },
        { id: 'a-audit-pwsh', name: 'PowerShell', target: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', categoryId: 'c-dev', color: '#3B82F6', initials: 'PS', hidden: false }
      )
      await new Promise(r => setTimeout(r, 80))
    }
    const labels = Array.from(document.querySelectorAll('.app-grid.with-names .app-tile .app-name'))
    for (const targetName of ['任务管理器', 'PowerShell']) {
      const lbl = labels.find(el => el.textContent?.trim() === targetName)
      if (!lbl) return { ok: false, reason: '未渲染出测试应用标签：' + targetName }
      if (lbl.scrollWidth > lbl.clientWidth + 1) {
        return { ok: false, reason: '流晶应用面板「' + targetName + '」仍被过早截断 (' + lbl.scrollWidth + ' > ' + lbl.clientWidth + ')' }
      }
    }

    const tile = document.querySelector('.app-tile[data-app-id]')
    if (!tile) return { ok: false, reason: '未找到应用图标 .app-tile' }
    const tr = tile.getBoundingClientRect()
    tile.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: Math.round(tr.left + tr.width / 2),
      clientY: Math.round(tr.top + tr.height / 2),
      button: 2
    }))
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))

    const menu = document.querySelector('.island-ctx-menu.is-app-menu')
    const cats = menu?.querySelector('.island-ctx-cats')
    const grid = document.querySelector('.app-grid')
    if (!menu || !cats || !grid) return { ok: false, reason: '未找到应用右键菜单或分类容器' }

    const menuStyle = getComputedStyle(menu)
    if (menuStyle.overflowY !== 'hidden' && menu.scrollHeight > menu.clientHeight + 1) {
      return { ok: false, reason: '应用右键菜单外层产生了冗余滚动条 overflowY=' + menuStyle.overflowY }
    }
    const gridScrollbar = getComputedStyle(grid).scrollbarColor
    if (gridScrollbar && !gridScrollbar.includes('rgba(0, 0, 0, 0)') && !gridScrollbar.includes('transparent')) {
      return { ok: false, reason: '右键菜单打开期间底层应用网格未隐藏滚动条 scrollbarColor=' + gridScrollbar }
    }
    const catBtns = Array.from(cats.querySelectorAll('.island-ctx-cat-btn'))
    const cr = cats.getBoundingClientRect()
    if (catBtns.length <= 5) {
      for (const btn of catBtns) {
        const br = btn.getBoundingClientRect()
        if (br.top < cr.top - 1 || br.bottom > cr.bottom + 1) {
          return { ok: false, reason: '分类项「' + (btn.textContent || '').trim() + '」被滚动边缘腰斩' }
        }
      }
    }
    document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 2, clientY: 2 }))
    return { ok: true }
  }

  await applyThemeSpec(cdp, THEME_SPECS.find(t => t.id === 'crystal') || activeThemes[0])
  await setKeepOpenCheckbox(cdp, true)
  const appMenuCheck = await cdp.evalJs(`(${pageAppMenuAndLabelsTest.toString()})()`)
  if (!appMenuCheck?.ok) {
    issues.push(`[app-ctx-menu / crystal-labels] ${appMenuCheck?.reason || '未知错误'}`)
  }
  return { ok: issues.length === 0, issues }
}

/**
 * 专项回归 2：流晶暗底（crystal-dark）× 全 3 种形态（split / notch / floating）
 * 展开与收起动画全周期 requestAnimationFrame 逐帧采样无闪白断言。
 */
async function verifyCrystalDarkTransitionNoFlash(cdp) {
  const issues = []
  const crystalDarkSpec = THEME_SPECS.find(t => t.id === 'crystal-dark')
  if (!crystalDarkSpec) return { ok: true, issues }
  await applyThemeSpec(cdp, crystalDarkSpec)
  await setKeepOpenCheckbox(cdp, false)

  const pageTransitionSampler = async (shape) => {
    const hub = window.__hub
    const audit = window.__dhlThemeAudit
    hub.closeSettings()
    hub.state.ui.islandExpanded = false
    hub.state.ui.islandShape = shape
    hub.state.ui.islandPage = 'applications'
    await new Promise(r => setTimeout(r, 180))

    const badFrames = []
    let frameIndex = 0
    let tracking = true
    let currentPhase = 'expand'

    function sampleFrame() {
      frameIndex++
      const island = document.querySelector('.island')
      const topShell = document.querySelector('.island-top-shell')
      const splitCard = document.querySelector('.is-split-card')
      if (!island) return

      if (island.getAttribute('data-crystal-backdrop-tone') !== 'dark') {
        badFrames.push('F' + frameIndex + '(' + currentPhase + '): .island 极性丢失=' + island.getAttribute('data-crystal-backdrop-tone'))
      }
      if (shape === 'split') {
        if (topShell && topShell.getAttribute('data-crystal-backdrop-tone') !== 'dark') {
          badFrames.push('F' + frameIndex + '(' + currentPhase + '): .island-top-shell 极性丢失')
        }
        if (splitCard && !splitCard.classList.contains('is-split-hidden') && splitCard.getAttribute('data-crystal-backdrop-tone') !== 'dark') {
          badFrames.push('F' + frameIndex + '(' + currentPhase + '): .is-split-card 极性丢失')
        }
      }

      const checkNodes = [island, topShell, splitCard, ...document.querySelectorAll('.crystal-caustic-backdrop')].filter(Boolean)
      for (const el of checkNodes) {
        if (el.classList?.contains('is-split-hidden')) continue
        const st = getComputedStyle(el)
        if (st.visibility === 'hidden' || st.display === 'none' || parseFloat(st.opacity) < 0.05) continue
        const r = el.getBoundingClientRect()
        if (r.width < 8 || r.height < 8) continue
        const bg = audit.parseCssColor(st.backgroundColor)
        if (bg[3] > 0.15) {
          const luma = audit.relativeLuminance(bg)
          if (luma > 0.25) {
            badFrames.push('F' + frameIndex + '(' + currentPhase + '): ' + el.className + ' 闪现亮色背景 ' + audit.rgbHex(bg) + ' luma=' + luma.toFixed(3))
          }
        }
      }

      for (const fillEl of document.querySelectorAll('.island .liquid-skin .skin-fill')) {
        const svg = fillEl.closest('svg')
        if (!svg || getComputedStyle(svg).visibility === 'hidden' || parseFloat(getComputedStyle(svg).opacity) < 0.05) continue
        if (svg.closest('.is-split-hidden')) continue
        const st = getComputedStyle(fillEl)
        const fillOp = parseFloat(st.fillOpacity)
        if (Number.isFinite(fillOp) && fillOp < 0.05) continue
        if (st.fill && !st.fill.startsWith('url(') && st.fill !== 'none') {
          const fc = audit.parseCssColor(st.fill)
          if (fc[3] > 0.15 && audit.relativeLuminance(fc) > 0.25) {
            badFrames.push('F' + frameIndex + '(' + currentPhase + '): skin-fill 闪白 ' + audit.rgbHex(fc))
          }
        }
      }

      for (const cvs of document.querySelectorAll('.lg-card-canvas, .crystal-split-stretch-canvas')) {
        if (cvs.width < 16 || cvs.height < 16) continue
        if (cvs.closest('.is-split-hidden')) continue
        const wrap = cvs.parentElement
        if (wrap) {
          const ws = getComputedStyle(wrap)
          if (ws.visibility === 'hidden' || parseFloat(ws.opacity) < 0.08) continue
        }
        const cs = getComputedStyle(cvs)
        if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.08) continue
        const ctx2d = cvs.getContext('2d')
        if (!ctx2d) continue
        try {
          const px = ctx2d.getImageData(Math.floor(cvs.width / 2), Math.floor(cvs.height / 2), 1, 1).data
          if (px[3] > 38) {
            const luma = audit.relativeLuminance([px[0], px[1], px[2]])
            if (luma > 0.30) {
              badFrames.push('F' + frameIndex + '(' + currentPhase + '): ' + cvs.className + ' 中心像素闪白 luma=' + luma.toFixed(3))
            }
          }
        } catch { /* ignore */ }
      }
    }

    function loop() {
      if (!tracking) return
      sampleFrame()
      requestAnimationFrame(loop)
    }
    requestAnimationFrame(loop)

    hub.state.ui.islandExpanded = true
    await new Promise(r => setTimeout(r, 820))

    currentPhase = 'collapse'
    hub.state.ui.islandExpanded = false
    await new Promise(r => setTimeout(r, 680))

    tracking = false
    return { ok: badFrames.length === 0, sampledFrames: frameIndex, badFrames: badFrames.slice(0, 6) }
  }

  for (const shape of ['split', 'notch', 'floating']) {
    const res = await cdp.evalJs(`(${pageTransitionSampler.toString()})(${JSON.stringify(shape)})`)
    if (!res?.ok) {
      issues.push(`[crystal-dark / ${shape}] ${(res?.badFrames || ['未知异常']).join(' | ')}`)
    }
  }
  return { ok: issues.length === 0, issues }
}

/**
 * 专项回归 3：Orca 无头双账号面板及主面板鼠标悬停无白色径向手电筒发光层、无刺眼粗亮白框断言。
 */
async function verifyNoMouseSpotlightAndHarshRim(cdp) {
  const issues = []
  const pagePrepareHoverTarget = async () => {
    const hub = window.__hub
    hub.closeSettings()
    hub.state.ui.islandShape = 'floating'
    hub.state.ui.islandExpanded = false
    await new Promise(r => setTimeout(r, 120))
    const el = document.querySelector('.island')
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: Math.round(r.left + r.width * 0.36), y: Math.round(r.top + r.height * 0.5) }
  }

  const pageCheckNoGlowOrRim = () => {
    const audit = window.__dhlThemeAudit
    const island = document.querySelector('.island')
    if (!island) return { ok: false, reason: '未找到 .island' }

    if (document.querySelector('.crystal-pointer-sheen')) {
      return { ok: false, reason: '仍残留 .crystal-pointer-sheen 鼠标径向发光层' }
    }
    for (const node of island.querySelectorAll('*')) {
      const bgImg = getComputedStyle(node).backgroundImage
      if (bgImg && bgImg.includes('radial-gradient') && (bgImg.includes('--crystal-mx') || bgImg.includes('--mouse') || bgImg.includes('--pointer'))) {
        return { ok: false, reason: '检测到鼠标跟随径向发光渐变：' + node.className }
      }
    }

    const innerRim = island.querySelector('.liquid-skin .crystal-inner-rim')
    if (innerRim && parseFloat(getComputedStyle(innerRim).opacity) > 0.05) {
      return { ok: false, reason: '暗底下 .crystal-inner-rim 未关闭 opacity=' + getComputedStyle(innerRim).opacity }
    }
    const boxShadow = getComputedStyle(island).boxShadow
    if (boxShadow && boxShadow !== 'none') {
      const colors = boxShadow.match(/rgba?([^)]+)/g) || []
      for (const raw of colors) {
        const c = audit.parseCssColor(raw)
        if (c[3] > 0.35 && audit.relativeLuminance(c) > 0.7) {
          return { ok: false, reason: '暗底外壳存在刺眼高亮白边 box-shadow 颜色 ' + raw }
        }
      }
    }
    return { ok: true }
  }

  for (const themeId of ['crystal-dark', 'dark', 'midnight']) {
    const spec = THEME_SPECS.find(t => t.id === themeId)
    if (!spec) continue
    await applyThemeSpec(cdp, spec)
    await setKeepOpenCheckbox(cdp, false)

    const box = await cdp.evalJs(`(${pagePrepareHoverTarget.toString()})()`)
    if (box) {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y })
      await sleep(90)
    }

    const check = await cdp.evalJs(`(${pageCheckNoGlowOrRim.toString()})()`)
    if (!check?.ok) {
      issues.push(`[${themeId}] ${check?.reason || '未知错误'}`)
    }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 })
  }
  return { ok: issues.length === 0, issues }
}


async function main() {
  const opts = parseArgs(process.argv.slice(2))
  await fs.mkdir(opts.outDir, { recursive: true })

  const activeThemes = opts.themes
    ? THEME_SPECS.filter(t => opts.themes.has(t.id) || opts.themes.has(t.theme))
    : THEME_SPECS
  const activeViews = opts.onlyViews
    ? VIEW_DEFINITIONS.filter(v => opts.onlyViews.has(v.id))
    : VIEW_DEFINITIONS

  console.log(`[主题审计] 输出目录：${opts.outDir}`)
  console.log(`[主题审计] 覆盖主题：${activeThemes.map(t => t.id).join(', ')}（共 ${activeThemes.length} 组 + system 亮/暗切换校验）`)
  console.log(`[主题审计] 覆盖视图：${activeViews.length} 个核心视图（含设置窗全 7 页签）`)

  // 1) 静态硬编码回归扫描
  const staticFindings = opts.skipStatic ? [] : await runStaticHardcodeAudit()
  console.log(`[静态检查] 高风险裸硬编码色值：${staticFindings.length} 处`)

  // 2) 启动 Vite 与无头浏览器
  const vitePort = await getFreePort()
  const cdpPort = await getFreePort()
  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dhl-theme-chrome-'))
  const browserExe = await findBrowserExecutable()

  let viteProc = null
  let browserProc = null
  let cdp = null

  const report = {
    generatedAt: new Date().toISOString(),
    outDir: opts.outDir,
    staticHardcodeFindings: staticFindings,
    themeSwitchIntegrity: null,
    dockHoverPreview: null,
    views: {},
    totals: {
      contrastIssues: 0,
      overflowIssues: 0,
      geometryIssues: 0,
      redlineIssues: 0,
      staticIssues: staticFindings.length,
      switchIssues: 0
    }
  }

  try {
    viteProc = await startViteServer(vitePort)
    const launched = await startHeadlessBrowser(browserExe, cdpPort, userDataDir)
    browserProc = launched.child
    cdp = await createCdpClient(launched.wsUrl)

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 1,
      mobile: false
    })

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${vitePort}/` })
    // 等待应用挂载与 __hub 就绪
    for (let i = 0; i < 60; i++) {
      const ready = await cdp.evalJs(`Boolean(window.__hub && document.querySelector('.island'))`)
      if (ready) break
      await sleep(150)
    }
    await cdp.evalJs(PAGE_AUDIT_HELPERS)
    await seedRichPreviewData(cdp)

    // 3) 主题切换完整性与残留验证（含 system 亮/暗）
    const switchResult = await verifyThemeSwitchingIntegrity(cdp)
    report.themeSwitchIntegrity = switchResult
    report.totals.switchIssues = switchResult.issues.length
    console.log(`[切换完整性] ${switchResult.ok ? 'PASS' : 'FAIL (' + switchResult.issues.length + ' 项)'}`)
    for (const msg of switchResult.issues) console.log('  - ' + msg)

    // 4) 底栏图标坞悬停原位预览验证
    await applyThemeSpec(cdp, THEME_SPECS[1]) // dark
    const dockHover = await verifyDockHoverPreview(cdp)
    report.dockHoverPreview = dockHover
    if (!dockHover.ok) report.totals.redlineIssues++
    console.log(`[图标坞悬停预览] ${dockHover.ok ? 'PASS' : 'FAIL: ' + dockHover.reason}`)

    // 4b) 全 3 种形态 × 全主题收起态右键菜单 & 应用右键菜单无双滚动条/无腰斩 & 流晶名称不早截断验证
    const ctxMenuAudit = await verifyContextMenusAndCrystalAppLabels(cdp, activeThemes)
    report.contextMenuAndAppLabels = ctxMenuAudit
    if (!ctxMenuAudit.ok) {
      report.totals.geometryIssues += ctxMenuAudit.issues.length
      for (const msg of ctxMenuAudit.issues) console.log('  - ' + msg)
    }
    console.log(`[右键菜单与流晶应用标签] ${ctxMenuAudit.ok ? 'PASS' : 'FAIL (' + ctxMenuAudit.issues.length + ' 项)'}`)

    // 4c) 流晶暗底 × 全 3 种形态（split / notch / floating）展开与收起逐帧无闪白验证
    const flashAudit = await verifyCrystalDarkTransitionNoFlash(cdp)
    report.crystalDarkTransitionNoFlash = flashAudit
    if (!flashAudit.ok) {
      report.totals.contrastIssues += flashAudit.issues.length
      for (const msg of flashAudit.issues) console.log('  - ' + msg)
    }
    console.log(`[流晶暗底开合逐帧无闪白] ${flashAudit.ok ? 'PASS' : 'FAIL (' + flashAudit.issues.length + ' 项)'}`)

    // 4d) 无鼠标跟随手电筒白光斑 & 无暗底刺眼粗白框验证
    const spotlightAudit = await verifyNoMouseSpotlightAndHarshRim(cdp)
    report.noMouseSpotlightAndHarshRim = spotlightAudit
    if (!spotlightAudit.ok) {
      report.totals.redlineIssues += spotlightAudit.issues.length
      for (const msg of spotlightAudit.issues) console.log('  - ' + msg)
    }
    console.log(`[无鼠标发光光斑与刺眼白边] ${spotlightAudit.ok ? 'PASS' : 'FAIL (' + spotlightAudit.issues.length + ' 项)'}`)

    // 4e) 墨融（ink）主题专项校验：WebGL2 画布挂载、4 预设零黑蓝调与 7 项特色主题单行不折行
    const inkAudit = await verifyInkThemeHealth(browserExe, vitePort)
    report.inkThemeHealth = inkAudit
    if (!inkAudit.ok) {
      report.totals.redlineIssues += inkAudit.issues.length
      for (const msg of inkAudit.issues) console.log('  - ' + msg)
    }
    console.log(`[墨融 WebGL2 与零蓝调校验] ${inkAudit.ok ? 'PASS' : 'FAIL (' + inkAudit.issues.length + ' 项)'}`)

    // 5) 全视图 × 全主题审计与拼图采集
    for (const view of activeViews) {
      report.views[view.id] = { title: view.title, byTheme: {} }
      const gridTiles = []
      let viewIssues = 0

      for (const spec of activeThemes) {
        await applyThemeSpec(cdp, spec)
        await view.prepare(cdp)

        let combinedAudit
        if (view.multiSettingsTabs) {
          // 巡检设置窗口全部 7 个页签
          const tabResults = {}
          const merged = {
            ok: true,
            contrastIssues: [],
            overflowIssues: [],
            geometryIssues: [],
            redlineIssues: [],
            tabs: tabResults
          }
          for (const sec of SETTINGS_SECTIONS) {
            await cdp.evalJs(`(async () => {
              window.__hub.state.ui.settingsSection = ${JSON.stringify(sec)}
              await new Promise(r => setTimeout(r, 110))
            })()`)
            const res = await cdp.evalJs(`window.__dhlThemeAudit.auditRoot(${JSON.stringify(view.selector)}, ${JSON.stringify(view.auditOptions || {})})`)
            tabResults[sec] = {
              ok: res.ok,
              contrast: res.contrastIssues.length,
              overflow: res.overflowIssues.length,
              geometry: res.geometryIssues.length,
              redline: res.redlineIssues.length
            }
            if (!res.ok) merged.ok = false
            for (const item of res.contrastIssues) merged.contrastIssues.push({ tab: sec, ...item })
            for (const item of res.overflowIssues) merged.overflowIssues.push({ tab: sec, ...item })
            for (const item of res.geometryIssues) merged.geometryIssues.push({ tab: sec, ...item })
            for (const item of res.redlineIssues) merged.redlineIssues.push({ tab: sec, ...item })
          }
          // 截图停留在「模型与翻译」页签，直观展示输入框、分段/下拉、开关与提示条
          await cdp.evalJs(`(async () => {
            window.__hub.state.ui.settingsSection = 'translation'
            await new Promise(r => setTimeout(r, 110))
          })()`)
          combinedAudit = merged
        } else {
          combinedAudit = await cdp.evalJs(`window.__dhlThemeAudit.auditRoot(${JSON.stringify(view.selector)}, ${JSON.stringify(view.auditOptions || {})})`)
        }

        // 生命感防回归硬断言 1：音量回执后弹簧归零不得擦除 GSAP 内联宽高导致灵动岛爆框
        if (view.id === '03-collapsed-receipt') {
          await sleep(520)
          const volCheck = await cdp.evalJs(`(() => {
            const island = document.querySelector('.island')
            if (!island) return { error: 'missing-island' }
            const r = island.getBoundingClientRect()
            return { width: Math.round(r.width), height: Math.round(r.height) }
          })()`)
          if (volCheck?.error || volCheck.height > 44 || volCheck.width > 700) {
            combinedAudit.geometryIssues.push({
              subview: 'living-volume-receipt-bounds',
              kind: 'island-shell-exploded-after-spring-settle',
              ...volCheck
            })
            combinedAudit.ok = false
          }
        }

        // 生命感防回归硬断言 2：零外置小圆球 + 胶囊内紧凑声波无溢出 + Ctrl+C 复制锁宽不跳动（<= 1px）+ notch 收敛不爆框
        if (view.id === '03b-collapsed-living-split') {
          await sleep(320)
          const inlineCheck = await cdp.evalJs(`(async () => {
            const issues = []
            const island = document.querySelector('.island')
            if (!island) return [{ kind: 'missing-island' }]
            const r = island.getBoundingClientRect()
            if (r.height > 44 || r.width > 760) {
              issues.push({ kind: 'floating-inline-shell-exploded', width: Math.round(r.width), height: Math.round(r.height) })
            }
            // 1. 断言绝不渲染任何外置分裂小圆球、底缘 2px 蓝线、裸绿点 .attention-dot 或文件中转数量角标
            const externalSats = document.querySelectorAll('.living-sat, .living-satellites-layer, .living-shared-bot')
            if (externalSats.length > 0) {
              issues.push({ kind: 'unexpected-external-satellite-dom', count: externalSats.length })
            }
            if (document.querySelector('.capsule-rim-glow')) {
              issues.push({ kind: 'forbidden-capsule-rim-glow-present' })
            }
            if (document.querySelector('.attention-dot')) {
              issues.push({ kind: 'forbidden-attention-dot-present' })
            }
            const fileBadges = Array.from(island.querySelectorAll('.capsule-badge')).filter(el => (el.getAttribute('title') || '').includes('暂存'))
            if (fileBadges.length > 0) {
              issues.push({ kind: 'forbidden-files-shelf-badge-present', count: fileBadges.length })
            }
            // 1b. 断言新键鼠微电槽 .periph-battery-chip 正确渲染且无溢出，同时收起常态存在紧凑翠绿微信 wx 按钮
            const periphChips = island.querySelectorAll('.periph-battery-chip')
            if (periphChips.length < 2) {
              issues.push({ kind: 'missing-periph-battery-chips', count: periphChips.length })
            } else {
              for (const chip of periphChips) {
                const pcr = chip.getBoundingClientRect()
                if (pcr.width < 20 || pcr.right > r.right + 1.5 || pcr.left < r.left - 1.5) {
                  issues.push({ kind: 'periph-battery-chip-out-of-bounds', width: Math.round(pcr.width) })
                }
              }
            }
            const inlineWechatBtn = island.querySelector('.living-inline-wechat-btn')
            if (!inlineWechatBtn) {
              issues.push({ kind: 'missing-inline-wechat-btn' })
            }
            // 2. 断言主胶囊内部紧凑声波小图标、紧凑 Orca 小机器人与原有 CPU/内存遥测三者共存且无溢出，绝不出现「跑着」遮挡文案
            const eqBtn = island.querySelector('.living-inline-eq-btn')
            if (!eqBtn) {
              issues.push({ kind: 'missing-inline-audio-eq' })
            } else {
              const er = eqBtn.getBoundingClientRect()
              if (er.width < 12 || er.height < 12 || er.left < r.left - 1 || er.right > r.right + 1 || er.top < r.top - 1 || er.bottom > r.bottom + 1) {
                issues.push({ kind: 'inline-audio-eq-out-of-bounds', eq: { w: Math.round(er.width), h: Math.round(er.height) }, island: { w: Math.round(r.width), h: Math.round(r.height) } })
              }
            }
            const orcaBtn = island.querySelector('.living-inline-orca-btn')
            if (!orcaBtn) {
              issues.push({ kind: 'missing-inline-orca-bot' })
            } else {
              const obr = orcaBtn.getBoundingClientRect()
              if (obr.width < 14 || obr.height < 14 || obr.left < r.left - 1 || obr.right > r.right + 1) {
                issues.push({ kind: 'inline-orca-bot-out-of-bounds', bot: { w: Math.round(obr.width), h: Math.round(obr.height) } })
              }
            }
            const telWrap = island.querySelector('.telemetry-readout-wrap')
            if (!telWrap || telWrap.getBoundingClientRect().width < 30) {
              issues.push({ kind: 'telemetry-hidden-during-orca-working' })
            }
            const capsuleText = island.querySelector('.capsule-text')?.textContent || ''
            if (capsuleText.includes('跑着')) {
              issues.push({ kind: 'forbidden-orca-running-text-in-capsule', text: capsuleText })
            }
            // 3. 断言全场景收起态严格 0px 锁宽：安静日常 / 音乐播放 / Orca 工作+站点出口 / 复制回执 / 音量回执 五态宽度差均 <= 1px，
            //    并验证复制回执启用同槽双层重叠景深过渡（.capsule-resting-layer.is-recessed + .capsule-receipt-layer + .living-receipt-timer）且退场零重影残留
            const fullOrcaSnap = {
              enabled: true,
              running: true,
              workingCount: 2,
              blockedCount: 0,
              waitingCount: 0,
              phase: 'working',
              label: 'Orca 思考中·2',
              tooltip: 'DesktopHub-Lite · 后台构建'
            }
            const fullSiteExit = {
              domain: 'x.com',
              label: 'X',
              currentTarget: '鹿',
              configuredTarget: '鹿',
              connectionCount: 4,
              browser: 'msedge.exe',
              availableTargets: ['鹿', '三毛', 'DIRECT']
            }
            const wFull = island.getBoundingClientRect().width
            // 3a. 切回安静日常（停音乐、Orca 空闲、无站点出口、无微信待关注，并清掉 Orca 归零自动回执）测基准宽 baseW
            window.__hub.livingMotion?.setLivingPreview({ audioPlaying: false, orcaStatus: null, activeSiteExit: null, wechatAttention: false })
            await new Promise(res => setTimeout(res, 40))
            window.__hub.livingMotion?.clearLivingReceipt?.()
            await new Promise(res => setTimeout(res, 220))
            const baseW = island.getBoundingClientRect().width
            // 3b. 仅音乐播放
            window.__hub.livingMotion?.setLivingPreview({ audioPlaying: true, orcaStatus: null, activeSiteExit: null, wechatAttention: false })
            await new Promise(res => setTimeout(res, 180))
            const wMusic = island.getBoundingClientRect().width
            // 3c. 仅微信 wx 常驻待关注图标
            window.__hub.livingMotion?.setLivingPreview({ audioPlaying: false, orcaStatus: null, activeSiteExit: null, wechatAttention: true })
            await new Promise(res => setTimeout(res, 180))
            const wWechatWx = island.getBoundingClientRect().width
            // 3d. 恢复 Orca 工作 + 音乐 + 站点出口 + 微信 wx
            window.__hub.livingMotion?.setLivingPreview({ audioPlaying: true, orcaStatus: fullOrcaSnap, activeSiteExit: fullSiteExit, wechatAttention: true })
            await new Promise(res => setTimeout(res, 180))
            const wOrca = island.getBoundingClientRect().width
            // 3e. Ctrl+C 复制回执 + 双层景深结构校验
            window.__hub.livingMotion?.triggerCopyReceipt('流体物理与纵深景深双层重叠切场测试文案，验证零跳宽与零溢出')
            await new Promise(res => setTimeout(res, 220))
            const afterCopyRect = island.getBoundingClientRect()
            const wCopy = afterCopyRect.width
            const restingRecessed = island.querySelector('.capsule-resting-layer.is-recessed')
            const receiptLayer = island.querySelector('.capsule-receipt-layer.kind-copy')
            const receiptTimer = island.querySelector('.living-receipt-timer.kind-copy')
            if (!restingRecessed || !receiptLayer || !receiptTimer) {
              issues.push({
                kind: 'missing-depth-crossfade-layers',
                hasRestingRecessed: Boolean(restingRecessed),
                hasReceiptLayer: Boolean(receiptLayer),
                hasReceiptTimer: Boolean(receiptTimer)
              })
            }
            const copyRow = island.querySelector('.living-receipt-row.kind-copy')
            if (!copyRow) {
              issues.push({ kind: 'missing-copy-receipt-row' })
            } else {
              const cr = copyRow.getBoundingClientRect()
              if (cr.right > afterCopyRect.right + 1.5 || cr.left < afterCopyRect.left - 1.5) {
                issues.push({ kind: 'copy-receipt-overflow-island', rowWidth: Math.round(cr.width), islandWidth: Math.round(afterCopyRect.width) })
              }
            }
            // 3f. 系统音量回执锁宽校验
            window.__hub.livingMotion?.triggerVolumeReceipt(68, false, 1)
            await new Promise(res => setTimeout(res, 220))
            const afterVolRect = island.getBoundingClientRect()
            const wVol = afterVolRect.width
            const volRow = island.querySelector('.living-receipt-row.kind-volume')
            if (volRow) {
              const vr = volRow.getBoundingClientRect()
              if (vr.right > afterVolRect.right + 1.5 || vr.left < afterVolRect.left - 1.5) {
                issues.push({ kind: 'volume-receipt-overflow-island', rowWidth: Math.round(vr.width), islandWidth: Math.round(afterVolRect.width) })
              }
            }
            window.__hub.livingMotion?.clearLivingReceipt?.()
            await new Promise(res => setTimeout(res, 320))
            if (island.querySelector('.capsule-receipt-layer') || island.querySelector('.capsule-resting-layer.is-recessed')) {
              issues.push({ kind: 'depth-crossfade-ghost-remained-after-exit' })
            }
            // 3g. 多态单主角互斥 + 微信专属翠绿图标 + 微信脉冲锁宽 + 整岛外轮廓进度线（notch 形态覆盖 >= 92% 顶壳宽）
            window.__hub.livingMotion?.setLivingPreview({ quickOcr: true, triggerWechatPulse: true, wechatAttention: true })
            await new Promise(res => setTimeout(res, 220))
            const wWechatPulse = island.getBoundingClientRect().width
            if (island.querySelector('.capsule-ocr-actions')) {
              issues.push({ kind: 'quick-ocr-not-suppressed-during-wechat-pulse' })
            }
            if (document.querySelector('.attention-dot')) {
              issues.push({ kind: 'attention-dot-present-during-wechat-pulse' })
            }
            const wechatPulseGlyph = island.querySelector('.capsule-wechat-pulse-glyph[data-pulse-icon="wechat"]')
            if (!wechatPulseGlyph) {
              issues.push({ kind: 'missing-wechat-pulse-icon' })
            }
            // 汇总核验 7 态全场景宽度相对 baseW 严格 <= 1px
            for (const [label, w] of [['full', wFull], ['music', wMusic], ['wechat-wx', wWechatWx], ['orca', wOrca], ['copy', wCopy], ['volume', wVol], ['wechat-pulse', wWechatPulse]]) {
              const delta = Math.abs(w - baseW)
              if (delta > 1) {
                issues.push({
                  kind: 'collapsed-width-changed',
                  state: label,
                  baseW: Number(baseW.toFixed(1)),
                  width: Number(w.toFixed(1)),
                  delta: Number(delta.toFixed(1))
                })
              }
            }
            // 4. 在微信脉冲激活期间切至 notch 形态：断言不爆框，且外移后的 CapsuleEdgeProgress 贴合整岛外轮廓（渲染 <path> 且宽 >= 92% 顶壳宽）
            window.__hub.state.ui.islandShape = 'notch'
            await new Promise(res => setTimeout(res, 340))
            const nr = island.getBoundingClientRect()
            if (nr.height > 44 || nr.width > 760) {
              issues.push({ kind: 'notch-inline-shell-exploded', width: Math.round(nr.width), height: Math.round(nr.height) })
            }
            const isInkTheme = document.documentElement.dataset.theme === 'ink'
            const edgeSvg = island.querySelector(':scope > .capsule-edge-progress')
            const edgePath = edgeSvg?.querySelector('path.edge-arc')
            if (isInkTheme) {
              // 墨融主题严禁在老鼠啃毛边外侧绘制光滑亮灰轮廓描边或贴边白条
              if (edgeSvg) {
                issues.push({ kind: 'ink-should-not-render-smooth-edge-progress-outline' })
              }
            } else if (!edgeSvg || !edgePath) {
              issues.push({ kind: 'missing-outer-notch-edge-progress-path', hasSvg: Boolean(edgeSvg), hasPath: Boolean(edgePath) })
            } else {
              const er = edgeSvg.getBoundingClientRect()
              if (er.width < nr.width * 0.92) {
                issues.push({ kind: 'notch-edge-progress-not-full-island', edgeWidth: Math.round(er.width), islandWidth: Math.round(nr.width) })
              }
            }
            if (island.querySelector('.capsule .capsule-edge-progress')) {
              issues.push({ kind: 'edge-progress-still-inside-inner-capsule' })
            }
            // 清理脉冲与 QuickOcr，恢复 03b 常态（floating + wechatAttention + peripherals）
            window.__hub.livingMotion?.setLivingPreview({ quickOcr: false, wechatAttention: false })
            await new Promise(res => setTimeout(res, 60))
            window.__hub.state.ui.islandShape = 'floating'
            window.__hub.livingMotion?.setLivingPreview({ audioPlaying: true, orcaStatus: fullOrcaSnap, activeSiteExit: fullSiteExit, wechatAttention: true })
            await new Promise(res => setTimeout(res, 220))
            // 5. 防真实指针交互劫持回归：点击胶囊内小机器人后，小机器人与声波不卸载、不左移，且即使触发邻近双账号环 pointerenter 260ms 后仍稳态保持 OrcaQuickCard（绝不被双账号卡反向顶掉）
            const botBeforeEl = island.querySelector('.living-inline-orca-btn')
            if (botBeforeEl) {
              const botBeforeRect = botBeforeEl.getBoundingClientRect()
              botBeforeEl.click()
              await new Promise(res => setTimeout(res, 40))
              const ringTrigger = island.querySelector('.orca-ring-trigger')
              if (ringTrigger) {
                ringTrigger.dispatchEvent(new PointerEvent('pointerenter', { bubbles: false, pointerType: 'mouse' }))
              }
              await new Promise(res => setTimeout(res, 260))
              const botAfterEl = island.querySelector('.living-inline-orca-btn')
              const eqAfterEl = island.querySelector('.living-inline-eq-btn')
              const quickCardEl = island.querySelector('.orca-quick-card')
              const accountCardEl = island.querySelector('.capsule-orca-accounts')
              if (!botAfterEl || !botAfterEl.classList.contains('is-active')) {
                issues.push({ kind: 'inline-orca-bot-unmounted-or-inactive-on-quick-card' })
              } else {
                const shiftX = Math.abs(botAfterEl.getBoundingClientRect().left - botBeforeRect.left)
                if (shiftX > 4) {
                  issues.push({ kind: 'inline-orca-bot-shifted-under-cursor', shiftPx: Number(shiftX.toFixed(1)) })
                }
              }
              if (!eqAfterEl) {
                issues.push({ kind: 'inline-eq-unmounted-on-quick-card' })
              }
              if (!quickCardEl) {
                issues.push({ kind: 'orca-quick-card-hijacked-after-click' })
              }
              if (accountCardEl) {
                issues.push({ kind: 'orca-account-card-hijacked-quick-card' })
              }
              if (ringTrigger) {
                ringTrigger.dispatchEvent(new PointerEvent('pointerleave', { bubbles: false, pointerType: 'mouse' }))
              }
              // 再次点击小机器人应干净收起微卡，恢复 03b 截图常态
              botAfterEl?.click()
              await new Promise(res => setTimeout(res, 180))
              if (island.querySelector('.orca-quick-card')) {
                issues.push({ kind: 'orca-quick-card-failed-to-close-on-second-click' })
              }
            }
            return issues
          })()`)
          if (Array.isArray(inlineCheck) && inlineCheck.length) {
            for (const item of inlineCheck) {
              combinedAudit.geometryIssues.push({ subview: 'living-inline', ...item })
            }
            combinedAudit.ok = false
          }
        }

        // 生命感防回归硬断言 3：OrcaQuickCard 展开时外壳高度 >= 100px、微卡真实可见不遭裁切、标题内嵌机器人对齐
        if (view.id === '03c-collapsed-orca-quick-card') {
          await sleep(360)
          const cardCheck = await cdp.evalJs(`(() => {
            const issues = []
            const island = document.querySelector('.island')
            const card = document.querySelector('.orca-quick-card')
            if (!island || !card) return [{ kind: 'missing-orca-quick-card-or-island' }]
            const ir = island.getBoundingClientRect()
            const cr = card.getBoundingClientRect()
            if (ir.height < 100) {
              issues.push({ kind: 'orca-quick-card-island-height-stuck', islandHeight: Math.round(ir.height) })
            }
            if (cr.height < 60 || cr.bottom > ir.bottom + 2) {
              issues.push({
                kind: 'orca-quick-card-clipped',
                cardHeight: Math.round(cr.height),
                cardBottom: Math.round(cr.bottom),
                islandBottom: Math.round(ir.bottom)
              })
            }
            const titleEl = card.querySelector('.orca-quick-title')
            const botIcon = titleEl?.querySelector('.morph-icon-slot')
            if (!titleEl || !botIcon) {
              issues.push({ kind: 'missing-orca-quick-card-inline-bot' })
            } else {
              const tr = titleEl.getBoundingClientRect()
              const br = botIcon.getBoundingClientRect()
              const dy = Math.abs((br.top + br.height / 2) - (tr.top + tr.height / 2))
              if (dy > 2.0) {
                issues.push({ kind: 'orca-quick-card-bot-misaligned', dy: Number(dy.toFixed(2)) })
              }
            }
            return issues
          })()`)
          if (Array.isArray(cardCheck) && cardCheck.length) {
            for (const item of cardCheck) {
              combinedAudit.geometryIssues.push({ subview: 'orca-quick-card', ...item })
            }
            combinedAudit.ok = false
          }
        }

        // 若是翻译视图，也额外切到历史视图跑一遍审计再切回快问视图截图
        if (view.id === '07-translation-ask') {
          const histAudit = await cdp.evalJs(`(async () => {
            const btn = document.querySelector('.history-toggle-btn')
            if (!btn) return null
            btn.click()
            await new Promise(r => setTimeout(r, 120))
            const res = window.__dhlThemeAudit.auditRoot('.island', {})
            btn.click()
            await new Promise(r => setTimeout(r, 100))
            return res
          })()`)
          if (histAudit) {
            for (const item of histAudit.contrastIssues) combinedAudit.contrastIssues.push({ subview: 'history', ...item })
            for (const item of histAudit.overflowIssues) combinedAudit.overflowIssues.push({ subview: 'history', ...item })
            for (const item of histAudit.geometryIssues) combinedAudit.geometryIssues.push({ subview: 'history', ...item })
            for (const item of histAudit.redlineIssues) combinedAudit.redlineIssues.push({ subview: 'history', ...item })
            if (!histAudit.ok) combinedAudit.ok = false
          }
        }

        // 若是桌面文件视图，点开首个可预览文件核验复用的 QuickLookViewer 模态层对比度与 Esc 关闭回归行为
        if (view.id === '05-apps-desktop-files') {
          const previewCheck = await cdp.evalJs(`(async () => {
            const firstFile = document.querySelector('.desktop-files .df-item:not(.is-dir)')
            if (!firstFile) return { error: 'missing-desktop-file-item' }
            firstFile.click()
            await new Promise(r => setTimeout(r, 200))
            const backdrop = document.querySelector('.ql-modal-backdrop[data-ql-source="desktop"]')
            const shell = document.querySelector('.ql-modal-dialog .ql-shell')
            if (!backdrop || !shell) return { error: 'quicklook-modal-not-opened' }
            const audit = window.__dhlThemeAudit.auditRoot('.ql-modal-dialog', {})
            // 按 Esc 关闭预览后，必须回到桌面文件列表且灵动岛不误收起、不跳回应用 Tab
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
            await new Promise(r => setTimeout(r, 140))
            const closedCleanly = !document.querySelector('.ql-modal-dialog')
            const stillExpanded = Boolean(window.__hub?.state?.ui?.islandExpanded)
            const stillDesktopTab = Boolean(document.querySelector('.desktop-files .df-list'))
            return { audit, closedCleanly, stillExpanded, stillDesktopTab }
          })()`)
          if (!previewCheck || previewCheck.error) {
            combinedAudit.geometryIssues.push({ subview: 'quicklook-preview', kind: previewCheck?.error || 'preview-check-failed' })
            combinedAudit.ok = false
          } else {
            const previewAudit = previewCheck.audit
            if (previewAudit) {
              for (const item of previewAudit.contrastIssues) combinedAudit.contrastIssues.push({ subview: 'quicklook-preview', ...item })
              for (const item of previewAudit.overflowIssues) combinedAudit.overflowIssues.push({ subview: 'quicklook-preview', ...item })
              for (const item of previewAudit.geometryIssues) combinedAudit.geometryIssues.push({ subview: 'quicklook-preview', ...item })
              if (!previewAudit.ok) combinedAudit.ok = false
            }
            if (!previewCheck.closedCleanly) {
              combinedAudit.geometryIssues.push({ subview: 'quicklook-preview', kind: 'esc-did-not-close-quicklook' })
              combinedAudit.ok = false
            }
            if (!previewCheck.stillExpanded) {
              combinedAudit.geometryIssues.push({ subview: 'quicklook-preview', kind: 'esc-collapsed-island-by-mistake' })
              combinedAudit.ok = false
            }
            if (!previewCheck.stillDesktopTab) {
              combinedAudit.geometryIssues.push({ subview: 'quicklook-preview', kind: 'esc-lost-desktop-files-tab' })
              combinedAudit.ok = false
            }
          }
        }

        if (combinedAudit.missingRoot) {
          combinedAudit.geometryIssues.push({
            kind: 'missing-root',
            selector: combinedAudit.missingRoot
          })
        }

        const issueCount =
          combinedAudit.contrastIssues.length +
          combinedAudit.overflowIssues.length +
          combinedAudit.geometryIssues.length +
          combinedAudit.redlineIssues.length

        report.views[view.id].byTheme[spec.id] = combinedAudit
        report.totals.contrastIssues += combinedAudit.contrastIssues.length
        report.totals.overflowIssues += combinedAudit.overflowIssues.length
        report.totals.geometryIssues += combinedAudit.geometryIssues.length
        report.totals.redlineIssues += combinedAudit.redlineIssues.length
        viewIssues += issueCount

        if (opts.screenshots) {
          const pngBase64 = await captureElementPng(cdp, view.selector, 14)
          if (pngBase64) {
            gridTiles.push({
              id: spec.id,
              label: spec.label,
              darkWallpaper: spec.darkWallpaper,
              issueCount,
              base64: pngBase64
            })
          }
        }

        if (typeof view.cleanup === 'function') {
          await view.cleanup(cdp)
        }
      }

      if (opts.screenshots && gridTiles.length > 0) {
        const stitchedBase64 = await cdp.evalJs(
          `window.__dhlThemeAudit.stitchGridPng(${JSON.stringify(gridTiles)}, ${JSON.stringify(view.title)})`
        )
        const outPng = path.join(opts.outDir, `${view.id}.png`)
        await fs.writeFile(outPng, Buffer.from(stitchedBase64, 'base64'))
      }

      console.log(`[视图] ${view.id} — ${viewIssues === 0 ? 'PASS' : `发现 ${viewIssues} 处问题`}`)
    }

    // 写入结构化报告与可读摘要
    await fs.writeFile(path.join(opts.outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8')

    const totalIssues =
      report.totals.contrastIssues +
      report.totals.overflowIssues +
      report.totals.geometryIssues +
      report.totals.redlineIssues +
      report.totals.staticIssues +
      report.totals.switchIssues

    console.log('\n========== 全主题审计汇总 ==========')
    console.log(`对比度异常：${report.totals.contrastIssues}`)
    console.log(`水平溢出：  ${report.totals.overflowIssues}`)
    console.log(`几何/重叠： ${report.totals.geometryIssues}`)
    console.log(`红线违规：  ${report.totals.redlineIssues}`)
    console.log(`切换完整性：${report.totals.switchIssues}`)
    console.log(`静态硬编码：${report.totals.staticIssues}`)
    console.log(`报告路径：  ${path.join(opts.outDir, 'report.json')}`)

    if (totalIssues > 0) {
      process.exitCode = 1
    }
  } finally {
    if (cdp?.ws) {
      try { cdp.ws.close() } catch { /* ignore */ }
    }
    if (browserProc) {
      try { browserProc.kill() } catch { /* ignore */ }
    }
    if (viteProc) {
      try { viteProc.kill() } catch { /* ignore */ }
    }
    await sleep(300)
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {})
  }
}

main().catch(err => {
  console.error('[主题审计致命错误]', err)
  process.exitCode = 1
})
