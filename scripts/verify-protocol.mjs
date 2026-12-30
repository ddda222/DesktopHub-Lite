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
    'focus_agent_window',
    'get_takeover_state',
    'set_takeover_config',
    'enable_all_takeover',
    'restore_all_takeover',
    'set_takeover_switcher_active',
    'set_takeover_switcher_pinned',
    'open_clipboard_popup',
    'hide_clipboard_popup',
    'set_clipboard_popup_pinned',
    'paste_clipboard_popup_item',
    'copy_clipboard_popup_item',
    'list_switch_windows',
    'activate_switch_window',
    'close_switch_window',
    'cancel_switch_window'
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
    'ClipboardPopupWindow.tsx',
    'AltTabSwitcherWindow.tsx',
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

function extractRustFunctionBody(source, fnHeaderRe) {
  const match = fnHeaderRe.exec(source)
  if (!match) return null
  const braceStart = source.indexOf('{', match.index)
  if (braceStart < 0) return null
  let depth = 0
  for (let i = braceStart; i < source.length; i++) {
    const ch = source[i]
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) {
        return {
          header: match[0],
          body: source.slice(braceStart, i + 1)
        }
      }
    }
  }
  return null
}

function stripRustLineComments(text) {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\/\/.*$/, '').replace(/\s+\/\/.*$/, ''))
    .join('\n')
}

test('Tauri 窗口构建与事件回调严禁主线程同步建窗及后台持锁广播防死锁守卫', () => {
  const rustFiles = walk(rustSrcDir, ['.rs'])

  // 1. 校验所有涉及动态建窗的 #[tauri::command] 必须是 async fn
  const syncWindowCmds = []
  const cmdRe = /#\[tauri::command(?:\([^\)]*\))?\]\s*(?:\r?\n\s*\/\/.*)*\r?\n\s*(?:pub(?:\([^)]*\))?\s+)?(async\s+)?fn\s+([a-zA-Z0-9_]+)\s*\(/g
  for (const file of rustFiles) {
    const raw = fs.readFileSync(file, 'utf8')
    let m
    while ((m = cmdRe.exec(raw)) !== null) {
      const isAsync = Boolean(m[1])
      const cmdName = m[2]
      const braceStart = raw.indexOf('{', m.index)
      if (braceStart < 0) continue
      let depth = 0
      let end = braceStart
      for (let i = braceStart; i < raw.length; i++) {
        if (raw[i] === '{') depth++
        else if (raw[i] === '}') {
          depth--
          if (depth === 0) {
            end = i + 1
            break
          }
        }
      }
      const codeBody = stripRustLineComments(raw.slice(braceStart, end))
      const buildsWindow =
        /WebviewWindowBuilder::new\s*\(/.test(codeBody) ||
        /\bensure_(?:settings|pop|translation|clipboard_popup|alt_tab_switcher)\s*\(/.test(codeBody)
      if (buildsWindow && !isAsync) {
        syncWindowCmds.push(`${path.relative(root, file)}::${cmdName}`)
      }
    }
  }
  assert.deepEqual(
    syncWindowCmds,
    [],
    `禁止在同步 #[tauri::command] 中创建 WebView2 窗口（会导致 Windows 主线程死锁）: ${syncWindowCmds.join(', ')}`
  )

  const libRaw = fs.readFileSync(path.join(rustSrcDir, 'lib.rs'), 'utf8')
  assert.match(
    libRaw,
    /#\[tauri::command\]\s*\r?\n\s*async\s+fn\s+open_settings\s*\(/,
    'open_settings 必须是 async fn'
  )
  assert.match(
    libRaw,
    /#\[tauri::command\]\s*\r?\n\s*async\s+fn\s+open_translation_window\s*\(/,
    'open_translation_window 必须是 async fn'
  )

  // 2. 校验 lib.rs 主线程入口（show_window / 托盘菜单 / setup）不得同步调用 open_settings(
  const showWindowFn = extractRustFunctionBody(libRaw, /pub\(crate\)\s+fn\s+show_window\s*\(/)
  assert.ok(showWindowFn, '应找到 show_window 定义')
  assert.ok(!/\bopen_settings\s*\(/.test(stripRustLineComments(showWindowFn.body)), 'show_window 不得同步调用 open_settings')
  assert.ok(showWindowFn.body.includes('spawn_open_settings('), 'show_window 应走 spawn_open_settings')

  const buildTrayFn = extractRustFunctionBody(libRaw, /fn\s+build_tray\s*\(/)
  assert.ok(buildTrayFn, '应找到 build_tray 定义')
  assert.ok(!/\bopen_settings\s*\(/.test(stripRustLineComments(buildTrayFn.body)), '托盘菜单回调不得同步调用 open_settings')
  assert.ok(buildTrayFn.body.includes('spawn_open_settings('), '托盘菜单应走 spawn_open_settings')

  const runFn = extractRustFunctionBody(libRaw, /pub\s+fn\s+run\s*\(/)
  assert.ok(runFn, '应找到 run() 定义')
  assert.ok(!/\bopen_settings\s*\(/.test(stripRustLineComments(runFn.body)), 'setup/run 不得同步调用 open_settings')
  assert.ok(runFn.body.includes('spawn_open_settings('), 'setup 兜底应走 spawn_open_settings')
  assert.ok(runFn.body.includes('windows::register_main_thread_id('), 'setup 必须登记主线程 ID 启用防呆守卫')

  // 3. 校验全部 WebviewWindowBuilder::new 建窗文件均接入主线程防呆守卫
  const guardedBuilderFiles = [
    'windows.rs',
    'image_preview.rs',
    'pin_image.rs',
    'quick_look.rs',
    'sticky_notes.rs',
    'ocr.rs'
  ]
  for (const rel of guardedBuilderFiles) {
    const content = fs.readFileSync(path.join(rustSrcDir, rel), 'utf8')
    const stripped = stripRustLineComments(content)
    const builderCount = (stripped.match(/WebviewWindowBuilder::new\s*\(/g) || []).length
    const guardCount = (stripped.match(/ensure_not_main_thread_for_webview_build\s*\(/g) || []).length
    const argsCount = (stripped.match(/\.additional_browser_args\s*\(/g) || []).length
    const lowMemCount = (stripped.match(/apply_low_memory_target\s*\(/g) || []).length
    assert.ok(
      builderCount > 0 && guardCount >= builderCount,
      `${rel} 建窗点（${builderCount}）与主线程防呆守卫（${guardCount}）数量不匹配`
    )
    assert.ok(
      argsCount >= builderCount,
      `${rel} 建窗点（${builderCount}）与 additional_browser_args（${argsCount}）数量不匹配`
    )
    assert.ok(
      lowMemCount >= builderCount,
      `${rel} 建窗点（${builderCount}）与 apply_low_memory_target（${lowMemCount}）数量不匹配`
    )
  }

  // 4. 校验关键后台/阻塞函数不在持 configuration_gate 或 PRIVACY_STATE 锁内跨 window_getter!/broadcast
  const assertNoBroadcastInsideGate = (fileRel, fnRe, label) => {
    const content = fs.readFileSync(path.join(rustSrcDir, fileRel), 'utf8')
    const fn = extractRustFunctionBody(content, fnRe)
    assert.ok(fn, `应找到 ${label}`)
    const clean = stripRustLineComments(fn.body)
    const gateIdx = clean.indexOf('configuration_gate.lock()')
    assert.ok(gateIdx >= 0, `${label} 应使用 configuration_gate.lock()`)
    const afterGate = clean.slice(gateIdx)
    const explicitDrop = afterGate.indexOf('drop(_gate)')
    // 若通过独立代码块包裹 `_gate`，以对应右括号结束为释放边界
    let scopeEnd = explicitDrop
    if (scopeEnd < 0) {
      const prefix = clean.slice(0, gateIdx)
      const openBlock = prefix.lastIndexOf('{')
      if (openBlock >= 0) {
        let depth = 0
        for (let i = openBlock; i < clean.length; i++) {
          if (clean[i] === '{') depth++
          else if (clean[i] === '}') {
            depth--
            if (depth === 0) {
              scopeEnd = i - gateIdx
              break
            }
          }
        }
      }
    }
    assert.ok(scopeEnd > 0, `${label} 必须显式限定或 drop(_gate) 释放配置锁`)
    const heldSlice = afterGate.slice(0, scopeEnd)
    assert.ok(
      !/\bbroadcast_(?:apps|ui)\s*\(/.test(heldSlice),
      `${label} 不得在持有 configuration_gate 期间调用 broadcast_apps/broadcast_ui`
    )
  }

  assertNoBroadcastInsideGate('lib.rs', /fn\s+audit_applications_sync\s*\(/, 'audit_applications_sync')
  assertNoBroadcastInsideGate('lib.rs', /fn\s+import_application_targets\s*\(/, 'import_application_targets')
  assertNoBroadcastInsideGate('config_transfer.rs', /pub\s+async\s+fn\s+apply_configuration_import\s*\(/, 'apply_configuration_import')
  const discoveryRaw = fs.readFileSync(path.join(rustSrcDir, 'app_discovery.rs'), 'utf8')
  const assertNoBroadcastInsideDiscoveryLock = (fnRe, label) => {
    const fn = extractRustFunctionBody(discoveryRaw, fnRe)
    assert.ok(fn, `应找到 ${label}`)
    const clean = stripRustLineComments(fn.body)
    const lockIdx = clean.indexOf('mgr.lock.lock()')
    assert.ok(lockIdx >= 0, `${label} 应使用 mgr.lock.lock()`)
    const prefix = clean.slice(0, lockIdx)
    const openBlock = prefix.lastIndexOf('{')
    let scopeEnd = -1
    if (openBlock >= 0) {
      let depth = 0
      for (let i = openBlock; i < clean.length; i++) {
        if (clean[i] === '{') depth++
        else if (clean[i] === '}') {
          depth--
          if (depth === 0) {
            scopeEnd = i - lockIdx
            break
          }
        }
      }
    }
    assert.ok(scopeEnd > 0, `${label} 必须显式限定作用域释放 mgr.lock`)
    const heldSlice = clean.slice(lockIdx, lockIdx + scopeEnd)
    assert.ok(
      !/\bbroadcast_discovery\s*\(/.test(heldSlice),
      `${label} 不得在持有 mgr.lock 期间调用 broadcast_discovery`
    )
  }
  const acceptFn = extractRustFunctionBody(discoveryRaw, /pub\s+async\s+fn\s+accept_discovered_app\s*\(/)
  assert.ok(acceptFn, '应找到 accept_discovered_app')
  const acceptClean = stripRustLineComments(acceptFn.body)
  const acceptGateIdx = acceptClean.search(/configuration_gate\s*\.lock\(\)/)
  assert.ok(acceptGateIdx >= 0, 'accept_discovered_app 应使用 configuration_gate.lock()')
  const acceptOpenBlock = acceptClean.slice(0, acceptGateIdx).lastIndexOf('{')
  let acceptScopeEnd = -1
  if (acceptOpenBlock >= 0) {
    let depth = 0
    for (let i = acceptOpenBlock; i < acceptClean.length; i++) {
      if (acceptClean[i] === '{') depth++
      else if (acceptClean[i] === '}') {
        depth--
        if (depth === 0) {
          acceptScopeEnd = i - acceptGateIdx
          break
        }
      }
    }
  }
  assert.ok(acceptScopeEnd > 0, 'accept_discovered_app 必须显式限定作用域释放 configuration_gate')
  assert.ok(
    !/\bbroadcast_(?:apps|ui)\s*\(/.test(acceptClean.slice(acceptGateIdx, acceptGateIdx + acceptScopeEnd)),
    'accept_discovered_app 不得在持有 configuration_gate 期间调用 broadcast_apps/broadcast_ui'
  )
  assertNoBroadcastInsideDiscoveryLock(/pub\s+async\s+fn\s+accept_discovered_app\s*\(/, 'accept_discovered_app')
  assertNoBroadcastInsideDiscoveryLock(/pub\s+async\s+fn\s+dismiss_discovered_app\s*\(/, 'dismiss_discovered_app')
  assertNoBroadcastInsideDiscoveryLock(/pub\s+async\s+fn\s+dismiss_all_discovered_apps\s*\(/, 'dismiss_all_discovered_apps')
  assertNoBroadcastInsideDiscoveryLock(/pub\s+async\s+fn\s+restore_dismissed_app\s*\(/, 'restore_dismissed_app')

  for (const rel of ['telemetry.rs', 'peripherals.rs', 'orca_accounts.rs']) {
    const clean = stripRustLineComments(fs.readFileSync(path.join(rustSrcDir, rel), 'utf8'))
    assert.ok(
      !clean.includes('.is_visible('),
      `${rel} 后台线程不得调用阻塞式 window.is_visible()，应使用 is_window_visible_fast`
    )
    assert.ok(
      clean.includes('is_window_visible_fast('),
      `${rel} 后台线程应使用无锁 is_window_visible_fast`
    )
  }

  const orcaRaw = stripRustLineComments(fs.readFileSync(path.join(rustSrcDir, 'approvals/orca.rs'), 'utf8'))
  assert.ok(/pub\(crate\)\s+async\s+fn\s+focus_orca_window\s*\(/.test(orcaRaw), 'focus_orca_window 必须为 async 避免主线程 AttachThreadInput 阻塞')
  const clipRaw = stripRustLineComments(fs.readFileSync(path.join(rustSrcDir, 'clipboard_service.rs'), 'utf8'))
  assert.ok(/pub\s+async\s+fn\s+copy_clipboard_entry\s*\(/.test(clipRaw), 'copy_clipboard_entry 必须为 async 避免主线程阻塞')
  assert.ok(/pub\s+async\s+fn\s+copy_translation_result\s*\(/.test(clipRaw), 'copy_translation_result 必须为 async 避免主线程阻塞')
  const libClean = stripRustLineComments(fs.readFileSync(path.join(rustSrcDir, 'lib.rs'), 'utf8'))
  assert.ok(/async\s+fn\s+copy_island_text\s*\(/.test(libClean), 'copy_island_text 必须为 async 避免主线程阻塞')
  assert.ok(!libClean.includes('apply_low_memory_target(&bar)'), 'lib.rs 不得对常驻 bar 窗口施加低内存限制')
  assert.ok(libClean.includes('install_bar_process_failed_guard(&bar)'), 'lib.rs 必须为 bar 注册 ProcessFailed 自愈守卫')

  const barDropRaw = stripRustLineComments(fs.readFileSync(path.join(rustSrcDir, 'bar_drop.rs'), 'utf8'))
  assert.ok(
    barDropRaw.includes('should_attach_drop_target') &&
      barDropRaw.includes('GetWindowThreadProcessId') &&
      barDropRaw.includes('GetClassNameW') &&
      barDropRaw.includes('Chrome_RenderWidgetHostHWND') &&
      barDropRaw.includes('is_webview_drop_class'),
    'bar_drop.rs 必须按进程与窗口类名白名单过滤子窗口（仅放行启用态 WebView2 渲染子窗口，屏蔽禁用/GPU/无关外部窗口）'
  )

  const barWinTsx = fs.readFileSync(path.join(srcDir, 'windows', 'BarWindow.tsx'), 'utf8')
  assert.ok(barWinTsx.includes('IslandErrorBoundary'), 'BarWindow.tsx 必须挂载 IslandErrorBoundary')
  const innerLitTsx = fs.readFileSync(path.join(srcDir, 'features', 'island', 'components', 'IslandInnerLitLayer.tsx'), 'utf8')
  assert.ok(
    innerLitTsx.includes('webglcontextlost') && innerLitTsx.includes('webglcontextrestored'),
    'IslandInnerLitLayer.tsx 必须处理 webglcontextlost 与 webglcontextrestored 恢复'
  )

  const privacyRaw = fs.readFileSync(path.join(rustSrcDir, 'capture_privacy.rs'), 'utf8')
  const syncNewFn = extractRustFunctionBody(privacyRaw, /pub\s+fn\s+sync_new_window\s*\(/)
  assert.ok(syncNewFn, '应找到 sync_new_window')
  const syncNewClean = stripRustLineComments(syncNewFn.body)
  const syncLockIdx = syncNewClean.indexOf('PRIVACY_STATE.lock()')
  assert.ok(syncLockIdx >= 0, 'sync_new_window 应读取 PRIVACY_STATE')
  assert.ok(
    !/\.hwnd\s*\(/.test(syncNewClean.slice(syncLockIdx)) &&
      !syncNewClean.slice(syncLockIdx).includes('extract_window_hwnd_raw(') &&
      !syncNewClean.slice(syncLockIdx).includes('apply_to_window('),
    'sync_new_window 不得在持有 PRIVACY_STATE 锁期间读取 window.hwnd()'
  )

  const applyGuardFn = extractRustFunctionBody(privacyRaw, /pub\s+fn\s+apply_with_guard\s*</)
  assert.ok(applyGuardFn, '应找到 apply_with_guard')
  const applyGuardClean = stripRustLineComments(applyGuardFn.body)
  const innerCallIdx = applyGuardClean.indexOf('apply_with_guard_inner(')
  assert.ok(innerCallIdx >= 0, 'apply_with_guard 应调用 apply_with_guard_inner')
  assert.ok(
    applyGuardClean.slice(0, innerCallIdx).includes('collect_window_hwnds(') &&
      !applyGuardClean.slice(innerCallIdx).includes('apply_capture_affinity_all_windows(') &&
      !/\.hwnd\s*\(/.test(applyGuardClean.slice(innerCallIdx)),
    'apply_with_guard 必须在加锁前预采集 HWND，锁内不得调用 window.hwnd()'
  )
})
