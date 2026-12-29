#!/usr/bin/env node
/**
 * DesktopHub-Lite 极简石墨单暗黑主题（Dark）与 Tailwind CSS v3 令牌校验脚本
 * - 验证 Tailwind CSS v3 指令（@tailwind base/components/utilities）与配置文件
 * - 验证暗黑主题核心语义 CSS 变量完整性
 * - 验证旧多主题样式与 WebGL/Mock 残留已彻底清除
 * - 验证全局样式入口与 HTML 根节点默认挂载 data-theme="dark"
 * - 验证全站 src 目录下全部 ts/tsx/css 不存在无 fallback 的未定义 CSS 变量引用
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

console.log('=== DesktopHub-Lite 极简石墨单暗黑主题与 Tailwind v3 令牌校验 ===')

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
check('暗黑主题核心语义 CSS 变量完整', missingVars.length === 0, `缺失: ${missingVars.join(', ')}`)

const themesTs = fs.existsSync(themesTsPath) ? fs.readFileSync(themesTsPath, 'utf8') : ''
check(
  'src/lib/themes.ts 定义 dark/lumina/custom 3 个互斥主题且已删除冷灰亚克力',
  themesTs.includes("'dark'") &&
    !themesTs.includes("'acrylic'") &&
    themesTs.includes("'lumina'") &&
    themesTs.includes("'custom'") &&
    themesTs.includes('THEME_MODES') &&
    !fs.existsSync(path.join(ROOT, 'src/styles/acrylic-theme.css'))
)

const legacyThemes = [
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
check('所有旧多主题样式与 WebGL/Mock 目录已彻底移除', stillExists.length === 0, `残留: ${stillExists.join(', ')}`)

function walkByExt(dir, exts) {
  let out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out = out.concat(walkByExt(full, exts))
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

// 允许的主题以 src/lib/themes.ts 的 THEME_MODES 声明为准（如 dark / acrylic），其余历史主题一律禁止覆写
const declaredThemes = new Set(['dark'])
const modeMatch = themesTs.match(/THEME_MODES\s*=\s*\[([^\]]*)\]/)
if (modeMatch) {
  for (const m of modeMatch[1].matchAll(/['"]([a-z0-9-]+)['"]/g)) declaredThemes.add(m[1])
}
const allCssFiles = walkByExt(path.join(ROOT, 'src'), ['.css'])
const nonDarkOverrides = []
for (const file of allCssFiles) {
  const txt = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const matches = txt.match(/:root\[data-theme=['"][^'"]+['"]\]/g) || []
  const illegal = matches.filter((sel) => {
    const name = (sel.match(/data-theme=['"]([^'"]+)['"]/) || [])[1] || ''
    return !declaredThemes.has(name)
  })
  if (illegal.length > 0) {
    nonDarkOverrides.push(`${path.relative(ROOT, file)} (${illegal.join(', ')})`)
  }
}
check(
  `全部 ${allCssFiles.length} 份 CSS 文件均无未声明主题的 :root[data-theme=...] 覆写（已声明: ${[...declaredThemes].join('/')}）`,
  nonDarkOverrides.length === 0,
  nonDarkOverrides.join('; ')
)

const globalTs = fs.existsSync(globalTsPath) ? fs.readFileSync(globalTsPath, 'utf8') : ''
const indexHtml = fs.existsSync(indexHtmlPath) ? fs.readFileSync(indexHtmlPath, 'utf8') : ''
check(
  'src/styles/global.ts 加载 tokens.css 且 index.html 默认挂载 data-theme="dark"',
  globalTs.includes('./tokens.css') && indexHtml.includes('data-theme="dark"')
)

// 硬门禁：扫描全站 src 目录下全部 ts/tsx/css 中所有无 fallback 的 var(--xxx) 引用
const allSrcFiles = walkByExt(path.join(ROOT, 'src'), ['.ts', '.tsx', '.css'])
const definedVars = new Set()
const undefinedUsages = []

for (const file of allSrcFiles) {
  const txt = fs.readFileSync(file, 'utf8')
  let m
  const defRe = /(--[a-zA-Z0-9_-]+)\s*:/g
  while ((m = defRe.exec(txt))) definedVars.add(m[1])
  const setRe = /setProperty\(\s*['"](--[a-zA-Z0-9_-]+)['"]/g
  while ((m = setRe.exec(txt))) definedVars.add(m[1])
  const styleKeyRe = /['"](--[a-zA-Z0-9_-]+)['"]\s*:/g
  while ((m = styleKeyRe.exec(txt))) definedVars.add(m[1])
}

for (const file of allSrcFiles) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
  lines.forEach((line, idx) => {
    const useRe = /var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,([^)]*))?\)/g
    let m
    while ((m = useRe.exec(line))) {
      const name = m[1]
      const hasFallback = m[2] !== undefined
      if (!name.startsWith('--tw-') && !definedVars.has(name) && !hasFallback) {
        undefinedUsages.push(`${path.relative(ROOT, file)}:${idx + 1} (${name})`)
      }
    }
  })
}
check(
  '全站 src 源码无未定义且缺 fallback 的 CSS 变量',
  undefinedUsages.length === 0,
  undefinedUsages.slice(0, 8).join('; ')
)

console.log(`\n主题校验汇总：${passed} 项通过，${failed} 项失败`)
if (failed > 0) process.exit(1)
