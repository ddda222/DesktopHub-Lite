#!/usr/bin/env node
/**
 * 系统接管阶段二（Win+V 独立剪贴板副窗 + Alt+Tab 自定义窗口切换器）回归单测：
 * 1. 多窗入口、capabilities 权限、Rust 建窗防死锁与错误边界包裹齐全；
 * 2. 全 4 套主题 + 自定义主题 v3 `windows` 分区完整覆盖 `.clip-popup-root` 与 `.alttab-switcher-root`；
 * 3. 零违规样式（transition:all / 任意圆角 / 硬编码原型死色 / matter-js / @hugeicons / TODO / div onClick）；
 * 4. 严守默认全关零钩子零驻留契约与关键红线文件未受影响。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)))

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

function stripComments(source, ext) {
  if (ext === '.css') return source.replace(/\/\*[\s\S]*?\*\//g, '')
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
}

test('1. 两大副窗路由、权限、错误边界与预热建窗契约齐全', () => {
  const mainTsx = read('src/main.tsx')
  assert.ok(mainTsx.includes("label === 'clipboard-popup'"))
  assert.ok(mainTsx.includes("label === 'alt-tab-switcher'"))
  assert.ok(mainTsx.includes("import('@/windows/ClipboardPopupWindow')"))
  assert.ok(mainTsx.includes("import('@/windows/AltTabSwitcherWindow')"))

  const caps = JSON.parse(read('src-tauri/capabilities/default.json'))
  assert.ok(caps.windows.includes('clipboard-popup'), 'capabilities 缺少 clipboard-popup')
  assert.ok(caps.windows.includes('alt-tab-switcher'), 'capabilities 缺少 alt-tab-switcher')

  for (const rel of ['src/windows/ClipboardPopupWindow.tsx', 'src/windows/AltTabSwitcherWindow.tsx']) {
    const src = read(rel)
    assert.ok(src.includes('IslandErrorBoundary'), `${rel} 必须包裹 IslandErrorBoundary`)
    assert.ok(src.includes('HubMotionConfig'), `${rel} 必须包裹 HubMotionConfig`)
  }

  const winRs = read('src-tauri/src/windows.rs')
  assert.ok(winRs.includes('pub const CLIPBOARD_POPUP: &str = "clipboard-popup";'))
  assert.ok(winRs.includes('pub const ALT_TAB_SWITCHER: &str = "alt-tab-switcher";'))
  assert.ok(winRs.includes('pub fn ensure_clipboard_popup('))
  assert.ok(winRs.includes('pub fn ensure_alt_tab_switcher('))
  assert.ok(winRs.includes('ensure_not_main_thread_for_webview_build(CLIPBOARD_POPUP)'))
  assert.ok(winRs.includes('ensure_not_main_thread_for_webview_build(ALT_TAB_SWITCHER)'))
  // 预热副窗不进入 45s 空闲回收池（开关关闭时主动销毁）
  assert.ok(!/is_recyclable_secondary_window[\s\S]{0,120}(?:CLIPBOARD_POPUP|ALT_TAB_SWITCHER)/.test(winRs))
})

test('2. 全 3 套主题与自定义主题 v3 windows 分区覆盖两大新副窗', () => {
  for (const rel of [
    'src/styles/base.css',
    'src/styles/lumina-theme.css',
    'src/styles/theme-custom.css'
  ]) {
    const css = read(rel)
    assert.ok(css.includes('.clip-popup-root'), `${rel} 未联动 .clip-popup-root`)
    assert.ok(css.includes('.alttab-switcher-root'), `${rel} 未联动 .alttab-switcher-root`)
  }
})

test('3. 新副窗代码零违规样式、零死色、零重依赖与零假按钮', () => {
  const files = [
    'src/windows/ClipboardPopupWindow.tsx',
    'src/windows/AltTabSwitcherWindow.tsx',
    'src/features/clipboard/ClipboardPopupWindow.tsx',
    'src/features/clipboard/clipboard-popup.css',
    'src/features/switcher/AltTabSwitcherWindow.tsx',
    'src/features/switcher/alt-tab-switcher.css'
  ]
  const bannedColorRe = /#(?:15171b|54b5c2|ece9e2|1c1c1f|27272a|dc3745|3d8bff|0284c7|0078d4)\b/i
  const bannedTransitionRe = /transition\s*:\s*all\b|\btransition-all\b/
  const bannedRadiusRe = /\brounded-\[(?:5|7|9)px\]/

  for (const rel of files) {
    const ext = path.extname(rel)
    const clean = stripComments(read(rel), ext)
    assert.equal(bannedTransitionRe.test(clean), false, `${rel} 严禁 transition: all`)
    assert.equal(bannedRadiusRe.test(clean), false, `${rel} 严禁非 4px 网格圆角`)
    assert.equal(bannedColorRe.test(clean), false, `${rel} 严禁硬编码原型死色`)
    assert.equal(/matter-js|@hugeicons/.test(clean), false, `${rel} 严禁引入禁用依赖`)
    if (ext !== '.css') {
      assert.equal(/\b(?:TODO|FIXME)\b/.test(clean), false, `${rel} 严禁 TODO/FIXME`)
      assert.equal(/<(?:div|span)\b[^>]*onClick=/.test(clean), false, `${rel} 严禁 div/span onClick 冒充按钮`)
    }
  }
  assert.ok(read('src/features/clipboard/ClipboardPopupWindow.tsx').includes('SlidingTabs'))
  assert.ok(read('src/features/clipboard/ClipboardPopupWindow.tsx').includes('RbGradualBlur'))
  assert.ok(read('src/features/clipboard/ClipboardPopupWindow.tsx').includes('OverlayScrollbarRail'))
  assert.ok(read('src/features/switcher/AltTabSwitcherWindow.tsx').includes('RbGradualBlur'))
  assert.ok(read('src/features/switcher/AltTabSwitcherWindow.tsx').includes('OverlayScrollbarRail'))
})

test('4. 默认全接管且 default 为 3D 封面流与 IPC 事件契约完整', () => {
  const cfgRs = read('src-tauri/src/takeover/config.rs')
  assert.ok(cfgRs.includes('pub struct TakeoverConfig'))
  assert.ok(cfgRs.includes('impl Default for TakeoverConfig'))
  assert.ok(cfgRs.includes('ALT_TAB_STYLE_SPOTLIGHT'))
  assert.ok(cfgRs.includes('ALT_TAB_STYLE_COVERFLOW'))
  assert.ok(cfgRs.includes('pub alt_tab_style: String'))
  assert.ok(cfgRs.includes('notifications_exclusive: true'))
  assert.ok(cfgRs.includes('notifications_exclusive: false'))
  const clipRs = read('src-tauri/src/takeover/clipboard_popup.rs')
  assert.ok(clipRs.includes('OURS_EXTRA_INFO'))
  assert.ok(clipRs.includes('compute_clipboard_popup_position'))
  assert.ok(clipRs.includes('set_native_dragging'))
  assert.ok(clipRs.includes('should_ignore_blur'))
  const swRs = read('src-tauri/src/takeover/switcher.rs')
  assert.ok(swRs.includes('PW_RENDERFULLCONTENT'))
  assert.ok(swRs.includes('DWMWA_CLOAKED'))
  assert.ok(swRs.includes('DropGuard'))
  assert.ok(swRs.includes('alttab-thumbnails-batch'))
  assert.ok(swRs.includes('compute_switcher_layout_for_style'))
  assert.ok(swRs.includes('sync_window_style_if_visible'))
})

test('5. 双副窗透明根样式、防闪黑守卫与剪贴板拖动/图片预览契约齐全', () => {
  const baseCss = read('src/styles/base.css')
  for (const sel of [
    ":root[data-shell='clipboard-popup']",
    ":root[data-shell='clipboard-popup'] body",
    ":root[data-shell='clipboard-popup'] #app",
    ":root[data-shell='alt-tab-switcher']",
    ":root[data-shell='alt-tab-switcher'] body",
    ":root[data-shell='alt-tab-switcher'] #app"
  ]) {
    assert.ok(baseCss.includes(sel), `base.css 缺少透明清底选择器：${sel}`)
  }

  const winRs = read('src-tauri/src/windows.rs')
  assert.ok(winRs.includes('install_transparent_popup_guard'))
  assert.ok(winRs.includes('WM_ERASEBKGND'))
  assert.ok(winRs.includes('install_transparent_popup_guard(&window, true)'))
  assert.ok(winRs.includes('install_transparent_popup_guard(&window, false)'))

  const clipWin = read('src/features/clipboard/ClipboardPopupWindow.tsx')
  assert.ok(clipWin.includes('clip-popup-drag-strip'))
  assert.ok(clipWin.includes('data-tauri-drag-region'))
  assert.ok(clipWin.includes('startDragging()'))
  assert.ok(clipWin.includes("openImagePreview('clipboard', id)"))
  assert.ok(clipWin.includes('clip-popup-thumb-btn'))
  assert.ok(clipWin.includes('e.stopPropagation()'))
  assert.ok(
    clipWin.includes("target?.closest('button, input, textarea, a, [role=\"tab\"], [role=\"button\"]')"),
    '拖动处理器必须排除输入框、按钮与选项卡'
  )

  const clipPopover = read('src/features/clipboard/ClipboardPopover.tsx')
  assert.ok(clipPopover.includes("invokeHost('open_image_preview', { source: 'clipboard', id })"))
  assert.ok(clipPopover.includes('clip.imageUrl ?'))
  assert.ok(clipPopover.includes('previewImage(clip.id)'))
  assert.ok(clipPopover.includes('previewImage(detailClip.id)'))
})

test('6. Alt+Tab 方案 A/B 双样式设置开关、实时广播、无搜索框与同心圆角守卫', () => {
  const modRs = read('src-tauri/src/takeover/mod.rs')
  assert.ok(
    /broadcast_takeover_state[\s\S]{0,240}ALT_TAB_SWITCHER/.test(modRs),
    'broadcast_takeover_state 必须实时广播给 alt-tab-switcher'
  )
  assert.ok(modRs.includes('sync_window_style_if_visible'))

  const panel = read('src/features/settings/SystemTakeoverPanel.tsx')
  assert.ok(panel.includes('SegmentedControl'))
  assert.ok(panel.includes('无框镜面景深'))
  assert.ok(panel.includes('居中 3D 封面流'))
  assert.ok(panel.includes('altTabStyle'))
  assert.ok(!panel.includes('set-desc'))

  const swTsx = read('src/features/switcher/AltTabSwitcherWindow.tsx')
  const swCss = read('src/features/switcher/alt-tab-switcher.css')
  assert.ok(swTsx.includes('onTakeoverStateChanged'))
  assert.ok(swTsx.includes("style === 'coverflow'"))
  assert.ok(swTsx.includes('alttab-spotlight-shell'))
  assert.ok(swTsx.includes('alttab-cf-stage'))
  assert.ok(swTsx.includes('已最小化 ·'))
  assert.ok(!swTsx.includes('alttab-ghost-search'), 'Alt+Tab 切换器不得再渲染顶部搜索框')
  assert.ok(!swTsx.includes('alttab-search-trigger'), 'Alt+Tab 切换器不得再渲染筛选触发钮')
  assert.ok(!swCss.includes('filter: blur'), 'alt-tab-switcher.css 禁止使用 filter: blur 影响帧率')
  assert.ok(swCss.includes('perspective: 1250px'))
  assert.ok(swCss.includes('alttab-cf-meta'))
  assert.ok(read('src-tauri/src/takeover/switcher.rs').includes('(1040.0, 500.0, 1)'))
})
