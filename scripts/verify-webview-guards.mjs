#!/usr/bin/env node
/**
 * 全窗口 WebView2 原生右键菜单/快捷键屏蔽与 6 项操作稳定性根治回归单测。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function resolveTsFile(fromFile, specifier) {
  let base
  if (specifier.startsWith('@/')) {
    base = path.join(root, 'src', specifier.slice(2))
  } else if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier)
  } else {
    return null
  }
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

function buildModuleDataUrl(fullPath) {
  if (moduleUrlCache.has(fullPath)) return moduleUrlCache.get(fullPath)
  const source = fs.readFileSync(fullPath, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022
    }
  })
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      const target = resolveTsFile(fullPath, spec)
      if (!target) return match
      return `${prefix}${buildModuleDataUrl(target)}${suffix}`
    }
  )
  const url = `data:text/javascript;base64,${Buffer.from(rewritten, 'utf8').toString('base64')}`
  moduleUrlCache.set(fullPath, url)
  return url
}

async function loadTsModule(relPath) {
  return import(buildModuleDataUrl(path.join(root, relPath)))
}

test('1. webviewGuards 精确放行可编辑文本输入区并阻断非编辑区默认右键菜单', async () => {
  const { isTextEditableTarget, shouldBlockContextMenu } = await loadTsModule('src/lib/webviewGuards.ts')

  const makeEl = (tagName, extra = {}) => ({
    tagName,
    getAttribute: (k) => (extra.attrs && Object.hasOwn(extra.attrs, k) ? extra.attrs[k] : null),
    closest: extra.closest ?? (() => null),
    ...extra
  })

  // 放行：常规文本类 input、textarea、contenteditable、以及其内部文本节点
  assert.equal(isTextEditableTarget(makeEl('TEXTAREA')), true)
  for (const t of ['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number']) {
    assert.equal(shouldBlockContextMenu(makeEl('INPUT', { type: t })), false, `type=${t} 应放行`)
  }
  assert.equal(shouldBlockContextMenu(makeEl('DIV', { isContentEditable: true })), false)
  assert.equal(
    shouldBlockContextMenu({ nodeType: 3, parentElement: makeEl('TEXTAREA') }),
    false,
    '文本子节点应沿 parentElement 放行'
  )
  assert.equal(
    shouldBlockContextMenu(
      makeEl('SPAN', {
        closest: () => makeEl('DIV', { attrs: { contenteditable: 'true' } })
      })
    ),
    false
  )

  // 阻断：非文本 input、readonly/disabled、select、普通按钮与容器、contenteditable=false
  for (const t of ['checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'file', 'color', 'hidden', 'image']) {
    assert.equal(shouldBlockContextMenu(makeEl('INPUT', { type: t })), true, `type=${t} 应阻断`)
  }
  assert.equal(shouldBlockContextMenu(makeEl('INPUT', { type: 'text', disabled: true })), true)
  assert.equal(shouldBlockContextMenu(makeEl('INPUT', { type: 'text', readOnly: true })), true)
  assert.equal(shouldBlockContextMenu(makeEl('TEXTAREA', { readOnly: true })), true)
  assert.equal(shouldBlockContextMenu(makeEl('SELECT')), true)
  assert.equal(shouldBlockContextMenu(makeEl('BUTTON')), true)
  assert.equal(shouldBlockContextMenu(makeEl('DIV')), true)
  assert.equal(
    shouldBlockContextMenu(
      makeEl('SPAN', {
        closest: () => makeEl('DIV', { attrs: { contenteditable: 'false' } })
      })
    ),
    true
  )
})

test('2. webviewGuards 阻断浏览器误触快捷键且尊重 Dev 重载与输入区 ContextMenu', async () => {
  const { shouldBlockBrowserShortcut, installWebviewInputGuards } = await loadTsModule('src/lib/webviewGuards.ts')

  const editable = { tagName: 'INPUT', type: 'text', getAttribute: () => null, closest: () => null }
  const div = { tagName: 'DIV', getAttribute: () => null, closest: () => null }

  assert.equal(shouldBlockBrowserShortcut({ key: 'F5' }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'F5' }, { allowDevReload: true }), false)
  assert.equal(shouldBlockBrowserShortcut({ key: 'r', ctrlKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'R', ctrlKey: true, shiftKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'r', ctrlKey: true }, { allowDevReload: true }), false)
  assert.equal(shouldBlockBrowserShortcut({ key: 'p', ctrlKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 's', ctrlKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'ArrowLeft', altKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'ArrowRight', altKey: true }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'BrowserBack' }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'BrowserForward' }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'BrowserRefresh' }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'ContextMenu', target: div }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'F10', shiftKey: true, target: div }), true)
  assert.equal(shouldBlockBrowserShortcut({ key: 'ContextMenu', target: editable }), false)
  assert.equal(shouldBlockBrowserShortcut({ key: 'F10', shiftKey: true, target: editable }), false)
  assert.equal(shouldBlockBrowserShortcut({ key: 'c', ctrlKey: true, target: editable }), false)
  assert.equal(shouldBlockBrowserShortcut({ key: 'Escape', target: div }), false)

  // 验证幂等安装、捕获/冒泡相位与不调 stopPropagation（保留业务右键菜单）
  const calls = []
  const listeners = new Map()
  const fakeWin = {
    addEventListener(type, fn, capture) {
      calls.push({ op: 'add', type, capture })
      listeners.set(type, fn)
    },
    removeEventListener(type, _fn, capture) {
      calls.push({ op: 'remove', type, capture })
    }
  }
  const off = installWebviewInputGuards(fakeWin, { allowDevReload: false })
  installWebviewInputGuards(fakeWin, { allowDevReload: false })
  assert.equal(calls.length, 2, '重复挂载必须幂等')
  assert.deepEqual(calls[0], { op: 'add', type: 'contextmenu', capture: true })
  assert.deepEqual(calls[1], { op: 'add', type: 'keydown', capture: false })

  let prevented = false
  let stopped = false
  listeners.get('contextmenu')({
    target: div,
    preventDefault() { prevented = true },
    stopPropagation() { stopped = true }
  })
  assert.equal(prevented, true)
  assert.equal(stopped, false, '严禁调用 stopPropagation 以免误杀业务右键菜单')

  prevented = false
  listeners.get('contextmenu')({
    target: editable,
    preventDefault() { prevented = true },
    stopPropagation() { stopped = true }
  })
  assert.equal(prevented, false, '文本框右键菜单必须放行')

  off()
  assert.equal(calls.filter((c) => c.op === 'remove').length, 2)
})

test('3. shouldAbortHoverExpandOnLeave 在 staging 细条阶段严禁暴力撤回展开', async () => {
  const { shouldAbortHoverExpandOnLeave } = await loadTsModule('src/features/island/islandInteractionFsm.ts')

  assert.equal(
    shouldAbortHoverExpandOnLeave({
      openSource: 'hover',
      hoverExpanding: true,
      hostExpanded: true,
      expandStaging: true,
      pointerY: 42,
      capsuleBottomY: 38
    }),
    false
  )
  assert.equal(
    shouldAbortHoverExpandOnLeave({
      openSource: 'hover',
      hoverExpanding: true,
      hostExpanded: false,
      expandStaging: true,
      pointerY: 10,
      capsuleBottomY: 38
    }),
    false
  )
  assert.equal(
    shouldAbortHoverExpandOnLeave({
      openSource: 'hover',
      hoverExpanding: true,
      hostExpanded: false,
      expandStaging: false,
      pointerY: 10,
      capsuleBottomY: 38
    }),
    true
  )
  assert.equal(
    shouldAbortHoverExpandOnLeave({
      openSource: 'click',
      hoverExpanding: false,
      hostExpanded: false,
      expandStaging: false,
      pointerY: 10,
      capsuleBottomY: 38
    }),
    false
  )
})

test('4. main.tsx 与核心稳定性修复契约断言', () => {
  const mainTsx = read('src/main.tsx')
  assert.ok(mainTsx.includes('installWebviewInputGuards(window,'), 'main.tsx 必须首行挂载 WebView2 守卫')

  const selectTsx = read('src/components/ThemedSelect.tsx')
  assert.ok(selectTsx.includes('data-island-floating-menu="true"'), 'ThemedSelect 菜单必须标记 floating menu')
  assert.ok(selectTsx.includes('onContextMenu='), 'ThemedSelect 菜单必须阻止默认右键菜单')
  assert.ok(selectTsx.includes('hub:island-floating-menu-leave'), 'ThemedSelect 必须通知离菜单事件')

  const popoverTsx = read('src/components/IslandPopover.tsx')
  assert.ok(popoverTsx.includes('hub:island-floating-menu-closed'), 'IslandPopover 必须通知菜单关闭事件')
  assert.ok(popoverTsx.includes('hub:island-floating-menu-leave'), 'IslandPopover 必须通知离菜单事件')

  const storeTs = read('src/store.ts')
  assert.ok(storeTs.includes('lastSyncedThemeMode'), 'store.ts syncDomAttributes 必须缓存主题避免重复重算')

  const presetStoreTs = read('src/lib/theme-custom/presetStore.ts')
  const initIdx = presetStoreTs.indexOf('export function initThemeCustomVarsSync()')
  const guardIdx = presetStoreTs.indexOf('if (syncInitialized) return', initIdx)
  const applyIdx = presetStoreTs.indexOf('applyThemeCustomVars(', initIdx)
  assert.ok(initIdx > 0 && guardIdx > initIdx && guardIdx < applyIdx, 'initThemeCustomVarsSync 必须在重算前早返回')

  const altTabTsx = read('src/features/switcher/AltTabSwitcherWindow.tsx')
  assert.ok(altTabTsx.includes('syncSwitchWindowSelection'), 'AltTabSwitcherWindow 必须将选卡索引同步给 Rust 会话')

  const windowsRs = read('src-tauri/src/windows.rs')
  assert.ok(windowsRs.includes('should_dispatch_subclass_to_main_thread'), '透明副窗 subclass 必须校验主线程')
  const enforceIdx = windowsRs.indexOf('pub fn enforce_bar_frameless(')
  const earlyReturnIdx = windowsRs.indexOf('if frameless as u32 == style as u32 { return; }', enforceIdx)
  const dwmCallIdx = windowsRs.indexOf('disable_transparent_window_dwm_frame(&window);', enforceIdx)
  assert.ok(enforceIdx > 0 && earlyReturnIdx > enforceIdx && dwmCallIdx > earlyReturnIdx, 'enforce_bar_frameless 必须在样式无变更早返回之后才写 DWM 属性')

  const libRs = read('src-tauri/src/lib.rs')
  assert.ok(libRs.includes('if was_expanded && expanded {'), 'set_island_expanded 已展开态必须走轻量聚焦快路径')
})
