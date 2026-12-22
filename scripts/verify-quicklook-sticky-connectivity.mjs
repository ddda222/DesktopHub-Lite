#!/usr/bin/env node
/**
 * 回归测试：
 * - 任务 A：QuickLook 桌面文件/中转站双源路由、路径兼容匹配与亮蓝按钮清除
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const moduleUrlCache = new Map()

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
  const tauriStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const invoke = async () => null; export const emit = async () => {}; export const listen = async () => () => {}; export const getCurrentWindow = () => ({ label: "bar", onFocusChanged: async () => () => {}, innerSize: async () => ({ width: 400, height: 40 }), scaleFactor: async () => 1 });',
    'utf8'
  ).toString('base64')}`
  const zustandStubUrl = `data:text/javascript;base64,${Buffer.from(
    'export const create = () => (initializer) => { let state; const setState = (patch) => { state = typeof patch === "function" ? { ...state, ...patch(state) } : { ...state, ...patch }; }; const getState = () => state; state = initializer(setState, getState); const store = (sel) => (typeof sel === "function" ? sel(state) : state); store.getState = getState; store.setState = setState; return store; };',
    'utf8'
  ).toString('base64')}`
  const rewritten = outputText.replace(
    /((?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"])([^'"]+)(['"])/g,
    (match, prefix, spec, suffix) => {
      if (spec.startsWith('@tauri-apps/')) {
        return `${prefix}${tauriStubUrl}${suffix}`
      }
      if (spec === 'zustand') {
        return `${prefix}${zustandStubUrl}${suffix}`
      }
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

test('QuickLook 双源路由：桌面文件全部操作均走 desktop 命令，中转条目仍走 shelf 命令', async () => {
  const {
    normalizeQuickLookEntries,
    matchesQuickLookTarget,
    resolveQuickLookTarget,
    resolveQuickLookActionCommand,
    isDesktopSourceItem
  } = await loadTsModule('src/features/files/shelf.ts')

  const rawDesktopEntries = [
    {
      id: 'C:\\Users\\Demo\\Desktop\\desktophub_lite.html',
      path: 'C:\\Users\\Demo\\Desktop\\desktophub_lite.html',
      name: 'desktophub_lite.html',
      isDir: false,
      available: true
    },
    {
      id: 'C:\\Users\\Demo\\Desktop\\notes.md',
      path: 'C:\\Users\\Demo\\Desktop\\notes.md',
      name: 'notes.md',
      isDir: false,
      available: true
    }
  ]

  // 即使旧载荷缺失 source 字段，经 normalizeQuickLookEntries 补齐后也必须按桌面来源路由
  const normalized = normalizeQuickLookEntries(rawDesktopEntries, 'desktop')
  assert.equal(isDesktopSourceItem(normalized[0]), true)
  assert.equal(isDesktopSourceItem(rawDesktopEntries[0], 'desktop'), true)
  assert.equal(isDesktopSourceItem(rawDesktopEntries[0], 'shelf'), false)

  for (const entry of normalized) {
    assert.deepEqual(resolveQuickLookActionCommand(entry, 'preview'), {
      command: 'preview_desktop_file',
      key: 'path',
      value: entry.path
    })
    assert.deepEqual(resolveQuickLookActionCommand(entry, 'editSnapshot'), {
      command: 'read_desktop_file_edit_snapshot',
      key: 'path',
      value: entry.path
    })
    assert.deepEqual(resolveQuickLookActionCommand(entry, 'saveText'), {
      command: 'save_desktop_file_text',
      key: 'path',
      value: entry.path
    })
    assert.deepEqual(resolveQuickLookActionCommand(entry, 'openSystem'), {
      command: 'open_desktop_file',
      key: 'path',
      value: entry.path
    })
    assert.deepEqual(resolveQuickLookActionCommand(entry, 'reveal'), {
      command: 'reveal_desktop_file',
      key: 'path',
      value: entry.path
    })
  }

  // Windows 路径大小写与正斜杠兼容匹配（覆盖 1/5、2/5 切项与事件复用窗口）
  assert.equal(
    matchesQuickLookTarget(normalized[0], 'c:/users/demo/desktop/desktophub_lite.html', 'desktop'),
    true
  )
  assert.equal(
    resolveQuickLookTarget(normalized, 'c:/users/demo/desktop/notes.md', 'desktop')?.name,
    'notes.md'
  )

  // 中转条目必须保持走 shelf 命令，确保真实移除报错不受影响
  const shelfEntry = {
    id: 'sha256-entry-id',
    path: 'D:\\docs\\report.pdf',
    name: 'report.pdf',
    isDir: false,
    available: true,
    source: 'shelf'
  }
  assert.deepEqual(resolveQuickLookActionCommand(shelfEntry, 'preview'), {
    command: 'preview_shelf_file',
    key: 'id',
    value: 'sha256-entry-id'
  })
  assert.deepEqual(resolveQuickLookActionCommand(shelfEntry, 'openSystem'), {
    command: 'open_shelf_file',
    key: 'id',
    value: 'sha256-entry-id'
  })
  assert.deepEqual(resolveQuickLookActionCommand(shelfEntry, 'reveal'), {
    command: 'reveal_shelf_file',
    key: 'id',
    value: 'sha256-entry-id'
  })
})

test('QuickLook 样式与组件不含亮蓝按钮硬编码色值', () => {
  const filesCss = fs.readFileSync(path.join(root, 'src/features/files/files.css'), 'utf8')
  const viewerTsx = fs.readFileSync(path.join(root, 'src/features/files/QuickLookViewer.tsx'), 'utf8')
  const windowTsx = fs.readFileSync(path.join(root, 'src/windows/QuickLookWindow.tsx'), 'utf8')
  const banned = /#0284c7|#0078d4|#0ea5e9/i
  assert.equal(banned.test(filesCss), false, 'files.css 不得残留亮蓝色色值')
  assert.equal(banned.test(viewerTsx), false, 'QuickLookViewer.tsx 不得残留亮蓝色色值')
  assert.equal(banned.test(windowTsx), false, 'QuickLookWindow.tsx 不得残留亮蓝色色值')
  assert.ok(filesCss.includes('--ql-accent: #1f2328;'), '浅色阅读模式应采用极简石墨主按钮色')
  assert.ok(filesCss.includes('--ql-accent: #f2f0eb;'), '深色阅读模式应保持高对比主按钮色')
})
