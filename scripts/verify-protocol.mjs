#!/usr/bin/env node
/**
 * 前后端 Tauri 协议、多窗口路由、导入完整度与纯净度校验（React 迁移版）
 *
 * 校验项：
 * 1. 前端调用的全部 Tauri `invokeHost`/`invoke` 命令在 `src-tauri/src/` 中均有对应 `fn <cmd>(` 实现，且全部在 `lib.rs` 的 `tauri::generate_handler![...]` 中显式注册；
 * 2. 全部 10 个 Tauri 桌面窗口（bar / pop / settings / capture / preview / pin / translation / sticky / notice / quicklook）在 `src/main.tsx` 均有路由且对应 `src/windows/*.tsx` 存在；
 * 3. 全量 `.ts`/`.tsx` 内部相对路径与 `@/` 别名导入 100% 可解析；
 * 4. 零 `.vue` 运行时引用、零 `BrowserPreview` / `MockHost` / `src/mock/` 残留、零 `TODO`/`FIXME`。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const srcDir = path.join(root, 'src')
const rustSrcDir = path.join(root, 'src-tauri', 'src')

function walk(dir, exts, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, exts, out)
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full)
  }
  return out
}

const tsFiles = walk(srcDir, ['.ts', '.tsx'])

test('Tauri invoke 命令与 Rust 后端 100% 对齐', () => {
  const rustFiles = walk(rustSrcDir, ['.rs'])
  const rustAll = rustFiles.map((f) => fs.readFileSync(f, 'utf8')).join('\n')

  const invokeRe = /(?:invokeHost|invoke)\s*(?:<[^>]*>)?\s*\(\s*['"]([a-zA-Z0-9_]+)['"]/g
  const invoked = new Set()
  for (const file of tsFiles) {
    const txt = fs.readFileSync(file, 'utf8')
    let m
    while ((m = invokeRe.exec(txt)) !== null) {
      invoked.add(m[1])
    }
  }

  assert.ok(invoked.size >= 150, `预期前端调用大量 Tauri 命令，实际检测到 ${invoked.size}`)
  const missing = [...invoked].filter((cmd) => !rustAll.includes(`fn ${cmd}(`)).sort()
  assert.deepEqual(missing, [], `以下前端 invoke 命令未在 src-tauri/src 中找到定义: ${missing.join(', ')}`)

  const libRsPath = path.join(rustSrcDir, 'lib.rs')
  const libRs = fs.readFileSync(libRsPath, 'utf8')
  const handlerMatch = libRs.match(/tauri::generate_handler!\s*\[([\s\S]*?)\]/)
  assert.ok(handlerMatch, 'src-tauri/src/lib.rs 应包含 tauri::generate_handler![...]')
  const registered = new Set(
    handlerMatch[1]
      .split(/\r?\n/)
      .map((line) => line.replace(/\/\/.*$/, '').trim())
      .join(' ')
      .split(',')
      .map((token) => token.trim())
      .filter(Boolean)
      .map((token) => {
        const parts = token.split('::')
        return parts[parts.length - 1].trim()
      })
  )
  const unregistered = [...invoked].filter((cmd) => !registered.has(cmd)).sort()
  assert.deepEqual(
    unregistered,
    [],
    `以下前端 invoke 命令未在 src-tauri/src/lib.rs generate_handler![] 中注册: ${unregistered.join(', ')}`
  )

  const requiredStageCommands = [
    'get_weather_snapshot',
    'get_connectivity_state',
    'get_notifications',
    'open_dnd_settings',
    'set_enable_system_notifications',
    'set_agent_notify_prefs',
    'get_agent_feed',
    'mark_agent_feed_read',
    'mark_all_agent_feed_read',
    'dismiss_agent_feed_item',
    'clear_agent_feed',
    'focus_agent_window'
  ]
  const missingStageCommands = requiredStageCommands.filter((cmd) => !registered.has(cmd))
  assert.deepEqual(
    missingStageCommands,
    [],
    `缺少阶段 1-3 核心 Tauri 命令注册: ${missingStageCommands.join(', ')}`
  )
  assert.ok(!registered.has('set_show_system_bay'), '已废弃命令 set_show_system_bay 不得继续注册')
})

test('多窗口入口 src/main.tsx 与 9 个 Tauri 窗口根组件齐全且无已下线窗口残留', () => {
  const mainPath = path.join(srcDir, 'main.tsx')
  assert.ok(fs.existsSync(mainPath), 'src/main.tsx 必须存在')
  const mainTsx = fs.readFileSync(mainPath, 'utf8')

  const expectedWindows = [
    'BarWindow.tsx',
    'PopWindow.tsx',
    'SettingsWindowRoot.tsx',
    'CaptureOverlay.tsx',
    'ImagePreviewWindow.tsx',
    'PinImageWindow.tsx',
    'TranslationWindow.tsx',
    'StickyNoteWindow.tsx',
    'QuickLookWindow.tsx'
  ]
  for (const winFile of expectedWindows) {
    assert.ok(
      fs.existsSync(path.join(srcDir, 'windows', winFile)),
      `缺少窗口根组件 src/windows/${winFile}`
    )
  }
  assert.ok(!fs.existsSync(path.join(srcDir, 'windows', 'NoticeWindow.tsx')), 'NoticeWindow.tsx 应已下线删除')
  assert.ok(!mainTsx.includes('NoticeWindow'), 'src/main.tsx 不应包含 NoticeWindow 分支')
  assert.ok(!fs.existsSync(path.join(srcDir, 'windows', 'SplashWindow.tsx')), 'SplashWindow.tsx 应已下线删除')
  assert.ok(!mainTsx.includes('SplashWindow'), 'src/main.tsx 不应包含 SplashWindow 分支')
  assert.ok(!fs.existsSync(path.join(srcDir, 'components', 'GlassLight.tsx')), 'GlassLight.tsx 应已移除')
  assert.ok(!fs.existsSync(path.join(srcDir, 'features', 'island', 'motion', 'glassRenderer.ts')), 'glassRenderer.ts 应已移除')
  assert.ok(!fs.existsSync(path.join(srcDir, 'components', 'components.css')), 'components.css 孤立样式表应已移除')
  assert.ok(!/from\s+['"]@\/store['"]/.test(mainTsx), 'src/main.tsx 顶层不得静态导入 @/store')
  assert.ok(mainTsx.includes("import('@/store')"), 'src/main.tsx 应按需动态导入 @/store')
  assert.ok(mainTsx.includes("import('./styles/light')"), 'src/main.tsx 应为轻量窗口提供精简样式入口')
  assert.ok(!fs.existsSync(path.join(srcDir, 'windows', 'BrowserPreview.vue')), 'BrowserPreview.vue 应已删除')
  assert.ok(!fs.existsSync(path.join(srcDir, 'windows', 'BrowserPreview.tsx')), 'BrowserPreview.tsx 不应存在')
  assert.ok(!mainTsx.includes('BrowserPreview'), 'src/main.tsx 不应包含 BrowserPreview 分支')
  assert.ok(!fs.existsSync(path.join(srcDir, 'mock')), 'src/mock 目录应已彻底移除')
})

test('全量 TS/TSX 相对与 @/ 导入路径均存在', () => {
  const importRe = /(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g
  const broken = []

  for (const file of tsFiles) {
    const txt = fs.readFileSync(file, 'utf8')
    let m
    while ((m = importRe.exec(txt)) !== null) {
      const spec = m[1]
      let base
      if (spec.startsWith('@/')) {
        base = path.join(srcDir, spec.slice(2))
      } else if (spec.startsWith('.')) {
        base = path.resolve(path.dirname(file), spec)
      } else {
        continue
      }
      const candidates = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.css`,
        `${base}.json`,
        path.join(base, 'index.ts'),
        path.join(base, 'index.tsx')
      ]
      if (!candidates.some((c) => fs.existsSync(c) && fs.statSync(c).isFile())) {
        broken.push(`${path.relative(root, file)} -> ${spec}`)
      }
    }
  }
  assert.deepEqual(broken, [], `存在无法解析的导入路径:\n${broken.join('\n')}`)
})

test('零 Vue 运行时、Mock、实验组件与 TODO 残留', () => {
  const vueCodeRe = /\.vue\b|from\s+['"]vue['"]|defineProps|defineEmits|v-if=|v-for=/
  const bannedRe = /BrowserPreview|MockHost|LiquidGlassCard|DecayNeuroBackdrop|CrystalCausticBackdrop|bold-variants|glassOptics|inkDecayState|QuickLookModal|features\/audio\/mock|\bshowSystemBay\b|\bMailLink\b|set_show_system_bay/
  const todoRe = /\bTODO\b|\bFIXME\b/

  const issues = []
  for (const file of tsFiles) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    lines.forEach((line, idx) => {
      const trimmed = line.trim()
      const isComment = trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')
      if (!isComment && vueCodeRe.test(line)) {
        issues.push(`VUE ${path.relative(root, file)}:${idx + 1}: ${trimmed.slice(0, 80)}`)
      }
      if (!isComment && bannedRe.test(line)) {
        issues.push(`BANNED ${path.relative(root, file)}:${idx + 1}: ${trimmed.slice(0, 80)}`)
      }
      if (todoRe.test(line)) {
        issues.push(`TODO ${path.relative(root, file)}:${idx + 1}: ${trimmed.slice(0, 80)}`)
      }
    })
  }
  assert.deepEqual(issues, [], `发现残留问题:\n${issues.join('\n')}`)
})
