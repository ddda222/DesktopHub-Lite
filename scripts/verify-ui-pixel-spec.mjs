#!/usr/bin/env node
/**
 * DesktopHub-Lite 像素规范与自定义主题 v3 自动化守卫测试（零外部依赖）：
 * 1. 底座与 Token 单一事实源守卫（tokens.css + global.ts/light.ts）
 * 2. clampNum 字重归一化零 NaN 守卫（Node 内置 stripTypeScriptTypes 实测 themeCustomV3.ts）
 * 3. 同心圆角、防拍扁胶囊、外壳实线边框、4 副窗与旧覆盖清理守卫
 * 4. 4 副窗与设置窗硬红线守卫（36px 标题栏 / rounded-shell / 无裸启动闪黑 / 无 mx-[-14px] / 保留恢复默认防锁死）
 * 5a. 反回潮扫描守卫（底座 + 设置窗 + 4 副窗 + 快速预览）
 * 5b. 反回潮扫描守卫（灵动岛 10 个展开页，双线合流后必须全绿）
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function stripComments(source, ext) {
  if (ext === '.css') {
    return source.replace(/\/\*[\s\S]*?\*\//g, '')
  }
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts))
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full)
    }
  }
  return out
}

function scanAntiRegression(relPaths) {
  const hits = []
  const exts = ['.ts', '.tsx', '.css']
  const bannedTransitionRe = /transition\s*:\s*all\b|\btransition-all\b/
  const bannedRadiusRe = /\brounded-\[(?:5|7|9)px\]/

  const fileSet = new Set()
  for (const rel of relPaths) {
    const full = path.join(root, rel)
    if (!fs.existsSync(full)) continue
    const stat = fs.statSync(full)
    if (stat.isDirectory()) {
      for (const f of walkFiles(full, exts)) fileSet.add(f)
    } else if (exts.some((ext) => full.endsWith(ext))) {
      fileSet.add(full)
    }
  }

  for (const full of [...fileSet].sort()) {
    const rel = path.relative(root, full).replace(/\\/g, '/')
    const ext = path.extname(full)
    const lines = stripComments(fs.readFileSync(full, 'utf8'), ext).split(/\r?\n/)
    lines.forEach((line, idx) => {
      if (bannedTransitionRe.test(line)) {
        hits.push(`${rel}:${idx + 1} [transition:all] ${line.trim().slice(0, 90)}`)
      }
      if (bannedRadiusRe.test(line)) {
        hits.push(`${rel}:${idx + 1} [违规圆角] ${line.trim().slice(0, 90)}`)
      }
    })
  }
  return hits
}

test('1. 底座与 Token 单一事实源守卫', () => {
  const tokensCss = read('src/styles/tokens.css')
  const globalTs = read('src/styles/global.ts')
  const lightTs = read('src/styles/light.ts')

  for (const token of [
    '--sp-1: 4px',
    '--sp-2: 8px',
    '--sp-3: 12px',
    '--sp-4: 16px',
    '--sp-5: 20px',
    '--sp-6: 24px',
    '--r-shell:',
    '--r-sheet:',
    '--r-card:',
    '--r-menu:',
    '--r-control:',
    '--r-inner:',
    '--r-badge:',
    '--r-pill:',
    '--bar-ctrl-h: 28px',
    '--subwin-chrome-h: 36px',
  ]) {
    assert.ok(tokensCss.includes(token), `tokens.css 缺少核心令牌：${token}`)
  }

  assert.ok(globalTs.includes('./ui-primitives.css'), 'global.ts 必须引入 ./ui-primitives.css')
  assert.ok(lightTs.includes('./ui-primitives.css'), 'light.ts 必须引入 ./ui-primitives.css')
})

test('2. clampNum 字重归一化零 NaN 守卫', async () => {
  const rawTs = read('src/lib/themeCustomV3.ts')
  const jsCode = stripTypeScriptTypes(rawTs, { mode: 'transform' })
  // 用内联桩替代 ./themeAssets 导入，保证零外部依赖直接运行
  const assetStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const isValidThemeAssetId = () => true;',
    'utf8'
  ).toString('base64')}`
  const patched = jsCode.replace(/['"]\.\/themeAssets['"]/g, JSON.stringify(assetStubUrl))
  const modUrl = `data:text/javascript;base64,${Buffer.from(patched, 'utf8').toString('base64')}`
  const { normalizeThemeCustomV3 } = await import(modUrl)

  const cases = [
    { input: { fontWeightBase: 500, fontWeightStrong: 700 }, base: 500, strong: 700 },
    { input: { fontWeightBase: 460, fontWeightStrong: 640 }, base: 500, strong: 600 },
    { input: { fontWeightBase: 100, fontWeightStrong: 950 }, base: 300, strong: 800 },
    { input: { fontWeightBase: null, fontWeightStrong: null }, base: 400, strong: 600 },
    { input: { fontWeightBase: '', fontWeightStrong: undefined }, base: 400, strong: 600 },
    { input: { fontWeightBase: 'NaN', fontWeightStrong: Number.NaN }, base: 400, strong: 600 },
  ]

  for (const item of cases) {
    const res = normalizeThemeCustomV3({ typography: item.input })
    const b = res.typography.fontWeightBase
    const s = res.typography.fontWeightStrong
    assert.equal(Number.isFinite(b) && Number.isInteger(b), true, `fontWeightBase 非有限整数：${String(b)}`)
    assert.equal(Number.isFinite(s) && Number.isInteger(s), true, `fontWeightStrong 非有限整数：${String(s)}`)
    assert.equal(b, item.base, `fontWeightBase 归一化不符：${JSON.stringify(item.input)}`)
    assert.equal(s, item.strong, `fontWeightStrong 归一化不符：${JSON.stringify(item.input)}`)
  }
})

test('3. 同心圆角、防拍扁胶囊、4 副窗 v3 覆盖与旧污染清理守卫', () => {
  const customCss = read('src/styles/theme-custom.css')
  const acrylicCss = read('src/styles/acrylic-theme.css')

  assert.equal(
    customCss.includes('button.lg-glass-chip:not(.lg-glass-selected):not([data-theme-reset-safe'),
    false,
    'theme-custom.css 严禁无差别拍扁 button.lg-glass-chip 圆角'
  )
  assert.ok(
    customCss.includes('.dhl-btn-pill') && customCss.includes('.rounded-full'),
    'theme-custom.css 必须显式保护胶囊圆角'
  )
  assert.match(
    customCss,
    /\[data-surface-variant='shell'\]\s*\{[^}]*border-style:\s*var\(--shell-bs,\s*solid\)\s*!important/s,
    'theme-custom.css 必须锁定 shell 外框受 --shell-bs（默认 solid）控制，严禁 --card-bs 泄露'
  )
  assert.ok(customCss.includes('var(--icon)') && customCss.includes('var(--icon-stroke-scale'), '必须绑定 --icon 与 --icon-stroke-scale')
  assert.ok(customCss.includes('--custom-text-shadow') && customCss.includes('--custom-heading-shadow'), '必须绑定文字阴影与标题阴影')
  assert.ok(customCss.includes('.dhl-subwin-title'), '标题阴影必须覆盖 .dhl-subwin-title')

  for (const winSel of ['.translation-window', '.sticky-win-root', '.ql-window-root', '.imgprev-root']) {
    assert.ok(customCss.includes(winSel), `theme-custom.css 缺少副窗覆盖：${winSel}`)
  }

  assert.equal(acrylicCss.includes("[data-theme-custom='1']"), false, 'acrylic-theme.css 不得残留旧版 data-theme-custom 覆写')
  assert.equal(/data-theme-custom[\s\S]*\.island-ctx-menu/.test(acrylicCss), false, 'acrylic-theme.css 不得残留旧版自定义右键菜单覆写')
})

test('4. 4 副窗与设置窗硬红线守卫', () => {
  const subwins = [
    'src/windows/StickyNoteWindow.tsx',
    'src/windows/TranslationWindow.tsx',
    'src/windows/QuickLookWindow.tsx',
    'src/windows/ImagePreviewWindow.tsx',
  ]
  for (const rel of subwins) {
    const src = read(rel)
    assert.ok(src.includes('dhl-subwin-chrome'), `${rel} 必须使用统一 36px 标题栏 .dhl-subwin-chrome`)
    assert.ok(src.includes('rounded-shell'), `${rel} 外壳必须使用 rounded-shell`)
    assert.equal(src.includes('rounded-[18px]'), false, `${rel} 不得硬编码 rounded-[18px]`)
  }

  const mainTsx = read('src/main.tsx')
  const imgPrevIdx = mainTsx.indexOf("label.startsWith('image-preview-')")
  assert.ok(imgPrevIdx >= 0)
  const imgPrevBlock = mainTsx.slice(imgPrevIdx, imgPrevIdx + 220)
  assert.equal(imgPrevBlock.includes("bootstrapMode: 'none'"), false, 'image-preview 窗口不得再走缺主题表的裸启动')

  const imgPrevWin = read('src/windows/ImagePreviewWindow.tsx')
  assert.ok(imgPrevWin.includes('HubMotionConfig'), 'ImagePreviewWindow 必须包裹 HubMotionConfig')

  const stickyWin = read('src/windows/StickyNoteWindow.tsx')
  assert.equal(stickyWin.includes('reader-light'), false, 'StickyNoteWindow 不得残留死类 reader-light')
  assert.equal(stickyWin.includes('READER_THEME_KEY'), false, 'StickyNoteWindow 不得残留无效 READER_THEME_KEY')

  const qlViewer = read('src/features/files/QuickLookViewer.tsx')
  assert.ok(qlViewer.includes('ThemedSelect'), 'QuickLookViewer 文件切换必须使用 ThemedSelect')
  assert.equal(/<select\b/.test(qlViewer), false, 'QuickLookViewer 不得残留原生 <select>')
  assert.equal(/ql-footer[^"]*\bbg-surface\b/.test(qlViewer), false, 'QuickLookViewer 底栏不得硬编码不透明 bg-surface')

  const disclosure = read('src/features/settings/SettingsDisclosure.tsx')
  assert.ok(disclosure.includes('px-3'), 'SettingsDisclosure 必须统一使用 px-3')
  assert.equal(disclosure.includes('px-3.5'), false, 'SettingsDisclosure 不得残留 px-3.5')
  assert.equal(disclosure.includes('mx-[-14px]'), false, 'SettingsDisclosure 不得残留 mx-[-14px]')

  const settingsWin = read('src/features/settings/SettingsWindow.tsx')
  assert.equal(settingsWin.includes('mx-[-14px]'), false, 'SettingsWindow 不得残留 mx-[-14px]')

  const settingsCss = read('src/features/settings/settings.css')
  assert.equal(/outline:\s*2px\s+solid\b/.test(stripComments(settingsCss, '.css')), false, 'settings.css 不得写死 outline: 2px solid')
  assert.ok(settingsCss.includes('var(--input-bg') && settingsCss.includes('var(--focus-ring'), 'settings.css 必须消费 --input-bg 与 --focus-ring')

  const themePanel = read('src/features/settings/ThemeCustomPanel.tsx')
  assert.ok(themePanel.includes('data-theme-reset-safe="1"'), 'ThemeCustomPanel 必须保留恢复默认按钮防锁死标记')
})

test('5a. 反回潮扫描守卫（底座 + 设置窗 + 4 副窗 + 快速预览）', () => {
  const hits = scanAntiRegression([
    'src/styles/ui-primitives.css',
    'src/features/settings',
    'src/windows/StickyNoteWindow.tsx',
    'src/windows/TranslationWindow.tsx',
    'src/windows/QuickLookWindow.tsx',
    'src/windows/ImagePreviewWindow.tsx',
    'src/features/files/QuickLookViewer.tsx',
    'src/features/files/files.css',
  ])
  assert.deepEqual(hits, [], `批次 3 负责范围检测到违规 transition:all 或任意圆角:\n${hits.join('\n')}`)
})

test('5b. 反回潮扫描守卫（灵动岛 10 个展开页）', () => {
  const hits = scanAntiRegression([
    'src/features/island',
    'src/features/notifications',
    'src/features/clipboard',
    'src/features/translation',
    'src/features/files/FileShelf.tsx',
    'src/features/audio',
    'src/features/pack',
    'src/features/routing',
    'src/features/sticky',
    'src/features/expenses',
  ])
  assert.deepEqual(hits, [], `灵动岛展开页检测到违规 transition:all 或任意圆角:\n${hits.join('\n')}`)
})

test('6. P2 守卫：响应式字号令牌、收起态 --font-scale 免疫与零 feTurbulence', () => {
  const tokensCss = read('src/styles/tokens.css')
  const customCss = read('src/styles/theme-custom.css')
  const texturesCode = stripComments(read('src/lib/themeTextures.ts'), '.ts')

  for (const tok of ['--font-scale: 1', '--fs-2xs:', '--fs-xs:', '--fs-sm:', '--fs-md:', '--fs-lg:', '--fs-xl:']) {
    assert.ok(tokensCss.includes(tok), `tokens.css 缺少 P2 字号令牌：${tok}`)
  }
  assert.match(
    customCss,
    /\.island-hit-area:not\(\.expanded\)[\s\S]*?--font-scale:\s*1\s*!important/,
    '收起态胶囊必须强制免疫 --font-scale'
  )
  assert.equal(/feTurbulence/i.test(texturesCode), false, 'themeTextures.ts 严禁使用 feTurbulence')
})
