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

test('StickyNotes 条目菜单定位：顶部下弹、底部上翻、极矮容器钳制与右键双轴翻转', async () => {
  const { computeStickyMenuPosition } = await loadTsModule(
    'src/features/sticky/stickyMenuPosition.ts'
  )
  const bounds = { left: 100, top: 40, right: 628, bottom: 396 }

  // 顶部条目：下方空间充足，向下展开，transformOrigin 为 top right
  const topPos = computeStickyMenuPosition({
    anchorRect: { left: 580, top: 100, right: 600, bottom: 120 },
    clientX: 590,
    clientY: 110,
    menuWidth: 136,
    menuHeight: 152,
    bounds,
    gap: 4,
    margin: 8
  })
  assert.equal(topPos.placement, 'bottom')
  assert.equal(topPos.transformOrigin, 'top right')
  assert.equal(topPos.left, 464)
  assert.equal(topPos.top, 124)

  // 最底部条目：下方空间不足，自动向上翻转，底边不越过下边界、红色删除项 100% 露出
  const bottomPos = computeStickyMenuPosition({
    anchorRect: { left: 580, top: 340, right: 600, bottom: 360 },
    clientX: 590,
    clientY: 350,
    menuWidth: 136,
    menuHeight: 152,
    bounds,
    gap: 4,
    margin: 8
  })
  assert.equal(bottomPos.placement, 'top')
  assert.equal(bottomPos.transformOrigin, 'bottom right')
  assert.equal(bottomPos.top, 184)
  assert.ok(bottomPos.top + 152 <= bounds.bottom - 8)
  assert.ok(bottomPos.top >= bounds.top + 8)

  // 极矮容器：上下都不够时仍严格钳制在 bounds 顶部安全边距内
  const tightPos = computeStickyMenuPosition({
    anchorRect: { left: 580, top: 110, right: 600, bottom: 130 },
    clientX: 590,
    clientY: 120,
    menuWidth: 136,
    menuHeight: 152,
    bounds: { left: 100, top: 40, right: 628, bottom: 180 },
    gap: 4,
    margin: 8
  })
  assert.equal(tightPos.top, 48)

  // 右键靠近右下角：左翻 + 上翻
  const ctxPos = computeStickyMenuPosition({
    anchorRect: null,
    clientX: 600,
    clientY: 370,
    menuWidth: 136,
    menuHeight: 152,
    bounds,
    gap: 4,
    margin: 8
  })
  assert.equal(ctxPos.placement, 'top')
  assert.equal(ctxPos.transformOrigin, 'bottom right')
  assert.equal(ctxPos.left, 460)
  assert.equal(ctxPos.top, 214)

  // 456px 统一展开高度下底部条目自动上翻防裁切
  const bounds456 = { left: 100, top: 40, right: 628, bottom: 456 }
  const bottomPos456 = computeStickyMenuPosition({
    anchorRect: { left: 580, top: 400, right: 600, bottom: 420 },
    clientX: 590,
    clientY: 410,
    menuWidth: 136,
    menuHeight: 152,
    bounds: bounds456,
    gap: 4,
    margin: 8
  })
  assert.equal(bottomPos456.placement, 'top')
  assert.equal(bottomPos456.transformOrigin, 'bottom right')
  assert.ok(bottomPos456.top + 152 <= bounds456.bottom - 8)
  assert.ok(bottomPos456.top >= bounds456.top + 8)
})

test('StickyNotes 样式与交互保护契约：Flex 滚动链与防误收起属性就位', () => {
  const stickyTsx = fs.readFileSync(path.join(root, 'src/features/sticky/StickyNotesView.tsx'), 'utf8')
  const popoverTsx = fs.readFileSync(path.join(root, 'src/components/IslandPopover.tsx'), 'utf8')
  const stickyCss = fs.readFileSync(path.join(root, 'src/features/sticky/sticky.css'), 'utf8')
  const interactionTs = fs.readFileSync(
    path.join(root, 'src/features/island/composables/useIslandInteraction.ts'),
    'utf8'
  )
  assert.ok(
    stickyTsx.includes('IslandPopover') && popoverTsx.includes('data-island-floating-menu="true"'),
    '行菜单需统一迁移至带防误收起标记的 IslandPopover Portal'
  )
  assert.ok(
    popoverTsx.includes('useEscapeLayer(open, handleEscape)'),
    'IslandPopover 需接入 Esc 分层关闭'
  )
  assert.ok(stickyTsx.includes('items-card scroll-y flex flex-1 min-h-0 flex-col overflow-y-auto'), '待办列表区应独立滚动')
  assert.ok(stickyTsx.includes('addrow sticky-quick-add flex-none') && stickyTsx.includes('data-dhl-part="sticky-quick-add"'), '新建条目栏应固定贴底（flex-none）、带精确探针钩子 data-dhl-part="sticky-quick-add"，不得移出')
  assert.ok(!stickyTsx.includes('usePagedItems'), '便签页应改用内部平滑滚动而非硬分页截断')
  assert.ok(stickyCss.includes('height: 100%;'), 'sticky.css 需锁定 Flex 高度链')
  assert.ok(interactionTs.includes('[data-island-floating-menu="true"]'), 'useIslandInteraction 应识别 Portal 浮层菜单')
  assert.ok(interactionTs.includes('[data-island-keep-open="true"]'), 'useIslandInteraction 应识别岛内交互抽屉防误收起')
})

test('AudioMixer 岛内直连契约：Wi-Fi/蓝牙不再跳设置且密码判断与图标映射正确', async () => {
  const { needsWifiPasswordPrompt, resolveBluetoothCategoryIcon } = await loadTsModule(
    'src/features/audio/connectivityFormat.ts'
  )
  assert.equal(needsWifiPasswordPrompt({ connected: false, secured: true, known: false }), true)
  assert.equal(needsWifiPasswordPrompt({ connected: false, secured: true, known: true }), false)
  assert.equal(needsWifiPasswordPrompt({ connected: false, secured: false, known: false }), false)
  assert.equal(needsWifiPasswordPrompt({ connected: true, secured: true, known: false }), false)

  assert.equal(resolveBluetoothCategoryIcon('audio'), 'headphones')
  assert.equal(resolveBluetoothCategoryIcon('keyboard'), 'keyboard')
  assert.equal(resolveBluetoothCategoryIcon('mouse'), 'mouse')
  assert.equal(resolveBluetoothCategoryIcon('other'), 'bluetooth')

  const mixerTsx = fs.readFileSync(path.join(root, 'src/features/audio/AudioMixer.tsx'), 'utf8')
  assert.ok(!mixerTsx.includes("openConnectivitySettings('wifi')"), 'Wi-Fi 按钮不得再跳系统设置')
  assert.ok(!mixerTsx.includes("openConnectivitySettings('bluetooth')"), '蓝牙按钮不得再跳系统设置')
  assert.ok(mixerTsx.includes("openConnDrawer('wifi')"), 'Wi-Fi 按钮应展开岛内列表')
  assert.ok(mixerTsx.includes("openConnDrawer('bluetooth')"), '蓝牙按钮应展开岛内列表')
  assert.ok(mixerTsx.includes('data-island-keep-open="true"'), '无线连接抽屉应标记防误收起')
  assert.ok(!/#0284c7|#0078d4|#0ea5e9/i.test(mixerTsx), '调音台不得引入亮蓝按钮')
})
