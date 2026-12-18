#!/usr/bin/env node
/**
 * 前端构建产物与 Tauri 打包资源一致性校验。
 *
 * 背景：vite 输出目录、src-tauri/tauri.conf.json 的 frontendDist、build.rs 的
 * rerun-if-changed 以及 scripts/package.ps1 的 TAURI_CONFIG 覆盖共同决定最终
 * 被嵌入 exe 的资源。任意一处漂移都会让便携包加载上一轮的旧 index/assets，
 * 而旧产物本身仍然“能打开”，只靠 index.html 是否存在无法发现。
 *
 * 校验内容：
 * 1. vite.config.ts、package.ps1 与 build.rs 的默认输出目录一致；
 * 2. build.rs 监听同一目录、按项目根解析相对 HUB_LITE_OUT_DIR，并响应环境变量；
 * 3. TAURI_CONFIG 覆盖（若已注入）与 tauri.conf.json 静态 frontendDist 是否指向当前
 *    输出目录；静态 frontendDist 可省略（跨盘 worktree 由打包脚本注入），存在有效
 *    覆盖时不再对静态配置的不一致重复告警；
 * 4. 指定/默认输出目录中 index.html 引用的资源是否全部存在且非空；
 * 5. 可选：产物是否比源码新，用于确认 pnpm build 确实写到了打包读取的目录。
 *
 * 用法：
 *   node scripts/verify-build-artifacts.mjs
 *   node scripts/verify-build-artifacts.mjs --dist <dir> --require-dist --check-freshness
 *   node scripts/verify-build-artifacts.mjs --strict-config
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcTauriDir = path.join(projectRoot, 'src-tauri')
const DEFAULT_DIST = 'D:/codex/DesktopHub-work/desktophub-lite-dist'

const args = process.argv.slice(2)
function argValue(name) {
  const inline = args.find(item => item.startsWith(`${name}=`))
  if (inline) return inline.slice(name.length + 1)
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const distArg = argValue('--dist')
const requireDist = args.includes('--require-dist')
const checkFreshness = args.includes('--check-freshness')
const strictConfig = args.includes('--strict-config')

let failed = 0
function fail(message) {
  failed++
  console.error(`失败：${message}`)
}
function warn(message) {
  console.warn(`警告：${message}`)
}
function ok(message) {
  console.log(`通过：${message}`)
}
function readText(file) {
  return fs.readFileSync(file, 'utf8')
}
function samePath(a, b) {
  const na = path.resolve(a).replace(/[\\/]+$/, '')
  const nb = path.resolve(b).replace(/[\\/]+$/, '')
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}
function normalizeDirLiteral(value) {
  // 相对目录统一以项目根为基准，与 vite.config.ts 的 root 保持一致；
  // 不能依赖脚本调用时的 cwd，否则从子目录执行会产生不同的校验目标。
  return path.resolve(projectRoot, value.replace(/\\/g, '/'))
}
function resolveDistPath(value) {
  return path.isAbsolute(value) ? path.resolve(value) : path.resolve(projectRoot, value)
}
function exists(file) {
  try { return fs.statSync(file).isFile() } catch { return false }
}
function walkFiles(dir, out = []) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walkFiles(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

// 1. vite 默认目录与打包脚本默认目录必须一致。
const viteConfig = readText(path.join(projectRoot, 'vite.config.ts'))
const viteDefaultMatch = viteConfig.match(/HUB_LITE_OUT_DIR\s*\?\?\s*['"]([^'"]+)['"]/)
let viteDefault = null
if (!viteDefaultMatch) {
  fail('vite.config.ts 中找不到 HUB_LITE_OUT_DIR 的默认输出目录')
} else {
  viteDefault = normalizeDirLiteral(viteDefaultMatch[1])
  const packageScript = readText(path.join(projectRoot, 'scripts', 'package.ps1'))
  const packageDefaultMatch = packageScript.match(/else\s*\{\s*'([^']*desktophub-lite-dist[^']*)'\s*\}/)
  if (!packageDefaultMatch) {
    fail('scripts/package.ps1 中找不到默认前端产物目录')
  } else if (!samePath(viteDefault, normalizeDirLiteral(packageDefaultMatch[1]))) {
    fail(`vite 默认输出目录 ${viteDefault} 与 package.ps1 默认目录 ${normalizeDirLiteral(packageDefaultMatch[1])} 不一致`)
  } else {
    ok('vite.config.ts 与 package.ps1 默认输出目录一致')
  }
}

// 2. build.rs 必须监听实际输出目录，并响应 HUB_LITE_OUT_DIR。
const buildRsFile = path.join(srcTauriDir, 'build.rs')
if (!exists(buildRsFile)) {
  warn('未包含 src-tauri/build.rs（跳过 Rust 构建脚本校验；在完整 Rust 仓库中请保留 build.rs）')
} else {
  const buildRs = readText(buildRsFile)
  if (!buildRs.includes('rerun-if-changed')) fail('build.rs 缺少 rerun-if-changed，产物更新不会触发重新嵌入')
  if (!buildRs.includes('HUB_LITE_OUT_DIR')) fail('build.rs 未读取 HUB_LITE_OUT_DIR，覆盖输出目录后会嵌入旧资源')
  if (!buildRs.includes('rerun-if-env-changed=HUB_LITE_OUT_DIR')) warn('build.rs 未声明 rerun-if-env-changed=HUB_LITE_OUT_DIR')
  if (!buildRs.includes('CARGO_MANIFEST_DIR')) {
    fail('build.rs 未用 CARGO_MANIFEST_DIR 解析相对 HUB_LITE_OUT_DIR，基准会与 vite 的项目根不一致')
  }
  // build.rs 的默认目录也必须与 vite 的默认值一致，否则未设置环境变量时
  // 打包会静默监听/校验另一个目录，vite 默认目录漂移不会被发现。
  const buildRsDefaultMatch = buildRs.match(/PathBuf::from\(\s*["']([^"']+)["']\s*\)/)
  if (!buildRsDefaultMatch) {
    fail('build.rs 中找不到默认输出目录字面量（PathBuf::from("...")）')
  } else if (viteDefault && !samePath(normalizeDirLiteral(buildRsDefaultMatch[1]), viteDefault)) {
    fail(`build.rs 默认输出目录 ${normalizeDirLiteral(buildRsDefaultMatch[1])} 与 vite 默认目录 ${viteDefault} 不一致`)
  } else if (viteDefault) {
    ok('build.rs 默认输出目录与 vite 一致')
  }
  if (buildRs.includes('rerun-if-changed') && buildRs.includes('HUB_LITE_OUT_DIR')) {
    ok('build.rs 监听输出目录并响应 HUB_LITE_OUT_DIR')
  }
}

// 3. 解析实际打包目录、TAURI_CONFIG 覆盖与 tauri 静态 frontendDist。
const effectiveDist = resolveDistPath(distArg || process.env.HUB_LITE_OUT_DIR || DEFAULT_DIST)
const tauriConfig = JSON.parse(readText(path.join(srcTauriDir, 'tauri.conf.json')))
const staticDist = tauriConfig.build?.frontendDist

// package.ps1 在构建前注入 TAURI_CONFIG。若已注入，它才是实际被嵌入的目录；
// 这里同时校验它和本次 --dist/HUB_LITE_OUT_DIR 一致，避免“校验 A、打包 B”。
const tauriConfigOverride = process.env.TAURI_CONFIG?.trim()
let overrideDist = null
if (tauriConfigOverride) {
  try {
    const override = JSON.parse(tauriConfigOverride)
    const overrideFrontend = override?.build?.frontendDist
    // TAURI_CONFIG 也可能只覆盖其他配置；只有显式提供 frontendDist 时才作为打包目录。
    if (overrideFrontend !== undefined) {
      if (typeof overrideFrontend !== 'string' || !overrideFrontend.trim()) {
        fail('TAURI_CONFIG 的 build.frontendDist 必须是非空字符串')
      } else if (/^[a-z]+:/i.test(overrideFrontend)) {
        fail(`TAURI_CONFIG frontendDist 不能是 URL/盘符绝对地址：${overrideFrontend}`)
      } else {
        const resolvedOverride = path.resolve(srcTauriDir, overrideFrontend)
        if (!samePath(resolvedOverride, effectiveDist)) {
          fail(`TAURI_CONFIG frontendDist 解析为 ${resolvedOverride}，与实际输出目录 ${effectiveDist} 不一致`)
        } else {
          overrideDist = resolvedOverride
          ok(`TAURI_CONFIG frontendDist 指向当前输出目录：${effectiveDist}`)
        }
      }
    }
  } catch (error) {
    fail(`TAURI_CONFIG 不是合法 JSON：${error.message}`)
  }
}

let resolvedStaticDist = null
if (staticDist === undefined) {
  // 跨盘 worktree 无法用相对路径指向共享产物目录（Tauri 会把 "D:/..." 解析成 URL），
  // 所以静态配置不固定 frontendDist，改由 scripts/package.ps1 在打包前注入 TAURI_CONFIG。
  // 这样不会再有“静态配置指向旧目录”的告警；直接 tauri build 也会因为缺少
  // frontendDist 而显式失败，而不是静默嵌入上一轮产物。
  ok(
    overrideDist
      ? `tauri.conf.json 未固定静态 frontendDist，已由 TAURI_CONFIG 注入：${overrideDist}`
      : 'tauri.conf.json 未固定静态 frontendDist，打包时由 scripts/package.ps1 注入'
  )
} else if (typeof staticDist !== 'string' || !staticDist.trim()) {
  fail('tauri.conf.json build.frontendDist 必须是非空字符串或省略')
} else if (/^[a-z]+:/i.test(staticDist)) {
  fail(`tauri.conf.json frontendDist 不能是 URL/盘符绝对地址：${staticDist}`)
} else {
  resolvedStaticDist = path.resolve(srcTauriDir, staticDist)
  if (samePath(resolvedStaticDist, effectiveDist)) {
    ok(`tauri.conf.json frontendDist 指向当前输出目录：${effectiveDist}`)
  } else if (overrideDist) {
    // 正常 worktree 打包：静态配置指向共享目录，TAURI_CONFIG 已把它覆盖到
    // 当前输出目录。此时不一致是预期行为，不应再报静态配置警告。
    console.log(
      `信息：tauri.conf.json 静态 frontendDist（${resolvedStaticDist}）已由 TAURI_CONFIG 覆盖为 ${overrideDist}`
    )
  } else if (strictConfig) {
    fail(`tauri.conf.json frontendDist 解析为 ${resolvedStaticDist}，与当前输出目录 ${effectiveDist} 不一致`)
  } else {
    warn(
      `tauri.conf.json 静态 frontendDist 解析为 ${resolvedStaticDist}，与当前输出目录 ${effectiveDist} 不一致；` +
      '直接 cargo build 可能嵌入旧资源，请使用 scripts/package.ps1（会注入 TAURI_CONFIG）'
    )
    if (fs.existsSync(path.join(resolvedStaticDist, 'index.html'))) {
      warn(`旧产物目录仍存在：${resolvedStaticDist}，请确认打包时未被嵌入`)
    }
  }
}

// 4. 校验产物入口与引用资源。
const indexPath = path.join(effectiveDist, 'index.html')
if (!exists(indexPath)) {
  if (requireDist) fail(`前端入口不存在：${indexPath}`)
  else warn(`未找到前端产物（${effectiveDist}），跳过资源校验；可用 pnpm build 生成后再校验`)
} else {
  const html = readText(indexPath)
  if (html.includes('/src/main.ts')) {
    fail('index.html 仍引用开发入口 /src/main.ts，说明打包读取的是未构建目录')
  }
  const refs = [...html.matchAll(/\b(?:src|href)=["']([^"']+)["']/g)].map(match => match[1])
  const checked = new Set()
  const artifactsFailedBefore = failed
  for (const raw of refs) {
    // URL/协议引用不指向本地产物；根路径（/assets/x.js）是 Tauri 运行时
    // 的预期写法，会在下面按 dist 根目录解析。
    if (/^(?:[a-z]+:|\/\/|#|data:)/i.test(raw)) continue
    const clean = raw.split(/[?#]/)[0]
    if (!clean || clean === './') continue
    const target = clean.startsWith('/')
      ? path.join(effectiveDist, clean.slice(1))
      : path.resolve(effectiveDist, clean)
    if (checked.has(target)) continue
    checked.add(target)
    if (!exists(target)) {
      fail(`index.html 引用的资源不存在：${raw}`)
      continue
    }
    const size = fs.statSync(target).size
    if (size <= 0) fail(`index.html 引用的资源为空：${raw}`)
  }
  const assetsDir = path.join(effectiveDist, 'assets')
  const assetFiles = fs.existsSync(assetsDir)
    ? fs.readdirSync(assetsDir).filter(name => fs.statSync(path.join(assetsDir, name)).isFile())
    : []
  if (!assetFiles.some(name => name.endsWith('.js'))) {
    fail(`产物 assets 目录缺少 JS 文件：${assetsDir}`)
  }
  if (failed === artifactsFailedBefore) {
    ok(`产物入口与 ${checked.size} 个引用资源存在且非空（${effectiveDist}）`)
  } else {
    console.error(`产物入口与 ${checked.size} 个引用资源校验失败：${failed - artifactsFailedBefore} 项`)
  }

  // 5. 可选新鲜度校验：产物入口必须不早于前端源码/配置。
  if (checkFreshness) {
    const sources = [
      ...walkFiles(path.join(projectRoot, 'src')),
      ...walkFiles(path.join(projectRoot, 'public')),
      path.join(projectRoot, 'index.html'),
      path.join(projectRoot, 'vite.config.ts'),
      path.join(projectRoot, 'package.json'),
      path.join(projectRoot, 'tsconfig.json')
    ].filter(exists)
    const newest = Math.max(...sources.map(file => fs.statSync(file).mtimeMs))
    const builtAt = fs.statSync(indexPath).mtimeMs
    // 文件系统写入时间粒度为秒级，留 3 秒容差。
    if (builtAt + 3000 < newest) {
      fail(
        `前端产物早于源码（index.html: ${new Date(builtAt).toISOString()}，` +
        `最新源码: ${new Date(newest).toISOString()}）；pnpm build 可能写到了别的目录`
      )
    } else {
      ok('前端产物不早于源码（新鲜度校验通过）')
    }
  }
}

if (failed > 0) {
  console.error(`构建产物一致性校验失败：${failed} 项`)
  process.exit(1)
}
console.log('构建产物一致性校验通过')
