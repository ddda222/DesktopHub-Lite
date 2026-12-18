#!/usr/bin/env node
/**
 * DesktopHub-Lite 单浅色主题（Light）与 Tailwind CSS v3 令牌校验脚本
 * - 验证 Tailwind CSS v3 指令（@tailwind base/components/utilities）与配置文件
 * - 验证单浅色主题语义 CSS 变量完整性
 * - 验证旧多主题样式与 WebGL/Mock 残留已彻底清除
 * - 验证全局样式入口与 HTML 根节点单浅色挂载
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
let passed = 0
let failed = 0

function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  [PASS] ${label}`)
    passed++
  } else {
    console.error(`  [FAIL] ${label}${detail ? ` — ${detail}` : ''}`)
    failed++
  }
}

console.log('=== DesktopHub-Lite 单浅色主题与 Tailwind v3 令牌校验 ===')

const tokensPath = path.join(ROOT, 'src/styles/tokens.css')
const tailwindCfgPath = path.join(ROOT, 'tailwind.config.ts')
const postcssCfgPath = path.join(ROOT, 'postcss.config.cjs')
const themesTsPath = path.join(ROOT, 'src/lib/themes.ts')
const globalTsPath = path.join(ROOT, 'src/styles/global.ts')
const indexHtmlPath = path.join(ROOT, 'index.html')

check('src/styles/tokens.css 存在', fs.existsSync(tokensPath))
const tokensCss = fs.existsSync(tokensPath) ? fs.readFileSync(tokensPath, 'utf8') : ''

check(
  'tokens.css 启用 Tailwind CSS v3 指令 (@tailwind base/components/utilities)',
  tokensCss.includes('@tailwind base;') &&
    tokensCss.includes('@tailwind components;') &&
    tokensCss.includes('@tailwind utilities;')
)

const tailwindCfg = fs.existsSync(tailwindCfgPath) ? fs.readFileSync(tailwindCfgPath, 'utf8') : ''
check(
  'tailwind.config.ts 与 postcss.config.cjs 存在且完成语义令牌映射',
  fs.existsSync(tailwindCfgPath) &&
    fs.existsSync(postcssCfgPath) &&
    tailwindCfg.includes('var(--page-bg)') &&
    tailwindCfg.includes('var(--accent)')
)

const requiredVars = [
  '--page-bg',
  '--surface',
  '--surface-2',
  '--text',
  '--text-2',
  '--line',
  '--accent',
  '--danger',
  '--success',
  '--warning',
  '--r-bar',
  '--r-card'
]
const missingVars = requiredVars.filter((v) => !tokensCss.includes(v))
check('浅色主题核心语义 CSS 变量完整', missingVars.length === 0, `缺失: ${missingVars.join(', ')}`)

const themesTs = fs.existsSync(themesTsPath) ? fs.readFileSync(themesTsPath, 'utf8') : ''
check('src/lib/themes.ts 定义 light 主题', themesTs.includes("'light'") && themesTs.includes('THEME_MODES'))

const legacyThemes = [
  'dark',
  'macaron',
  'aurora',
  'liquid',
  'ink',
  'pixel',
  'neon',
  'paper',
  'cyber'
]
const leakedThemes = legacyThemes.filter((t) => new RegExp(`['"]${t}['"]`).test(themesTs))
check('src/lib/themes.ts 无旧多主题 ID 残留', leakedThemes.length === 0, `残留: ${leakedThemes.join(', ')}`)

const removedPaths = [
  'src/styles/theme-dark.css',
  'src/styles/theme-macaron.css',
  'src/styles/theme-aurora.css',
  'src/styles/theme-liquid.css',
  'src/styles/theme-ink.css',
  'src/styles/bold-variants.css',
  'src/components/liquid',
  'src/lib/liquidGlass',
  'src/mock'
]
const stillExists = removedPaths.filter((p) => fs.existsSync(path.join(ROOT, p)))
check('所有旧非浅色主题样式与 WebGL/Mock 目录已彻底移除', stillExists.length === 0, `残留: ${stillExists.join(', ')}`)

function walkCss(dir) {
  let out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out = out.concat(walkCss(full))
    else if (entry.name.endsWith('.css')) out.push(full)
  }
  return out
}
const allCssFiles = walkCss(path.join(ROOT, 'src'))
const nonLightOverrides = []
for (const file of allCssFiles) {
  const txt = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const matches = txt.match(/:root\[data-theme=['"](?!light['"])[^'"]+['"]\]/g)
  if (matches && matches.length > 0) {
    nonLightOverrides.push(`${path.relative(ROOT, file)} (${matches.join(', ')})`)
  }
}
check(
  `全部 ${allCssFiles.length} 份 CSS 文件均无旧多主题 :root[data-theme=...] 覆写`,
  nonLightOverrides.length === 0,
  nonLightOverrides.join('; ')
)

const globalTs = fs.existsSync(globalTsPath) ? fs.readFileSync(globalTsPath, 'utf8') : ''
const indexHtml = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : ''
check(
  'src/styles/global.ts 加载 tokens.css 且 index.html 默认挂载 data-theme="light"',
  globalTs.includes('./tokens.css') && indexHtml.includes('data-theme="light"')
)

console.log(`\n主题校验汇总：${passed} 项通过，${failed} 项失败`)
if (failed > 0) process.exit(1)
