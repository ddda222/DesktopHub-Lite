/**
 * 窗口路由：同一个 index.html 被多个 Tauri 窗口加载，按窗口标签决定挂哪个根组件。
 *
 * 为什么要按窗口拆分：
 * - 图标条窗口的尺寸必须等于图标条本身，透明区域才不会挡住桌面点击；
 *   如果把它做成全屏透明覆盖层，桌面就整块点不动了。
 * - 弹层、设置、提示各有自己的尺寸与焦点行为，放同一个窗口里只能互相迁就。
 *
 * 浏览器里没有这些窗口，`windowLabel` 是 'browser'，退回单页样稿。
 */
import { createApp, type Component } from 'vue'
import { isDesktop, readUiState, windowLabel, resolveWindowLabel } from '@/lib/desktop/desktop'
import { normalizeThemeMode } from '@/lib/themes'
import * as store from './store'

type RootLoader = () => Promise<{ default: Component }>

function pickRoot(): { load: RootLoader; shell: string } {
  if (!isDesktop) {
    const preview = new URLSearchParams(location.search).get('preview')
    if (preview === 'capture') return { load: () => import('./windows/CaptureOverlay.vue'), shell: 'capture' }
    return { load: () => import('./windows/BrowserPreview.vue'), shell: 'browser' }
  }
  if (windowLabel.startsWith('image-preview-')) return { load: () => import('./windows/ImagePreviewWindow.vue'), shell: 'image-preview' }
  if (windowLabel.startsWith('pin-image-')) return { load: () => import('./windows/PinImageWindow.vue'), shell: 'pin-image' }
  if (windowLabel.startsWith('sticky-note-')) return { load: () => import('./windows/StickyNoteWindow.vue'), shell: 'sticky-note' }
  if (windowLabel === 'quick-look' || windowLabel.startsWith('quick-look-')) {
    return { load: () => import('./windows/QuickLookWindow.vue'), shell: 'quick-look' }
  }
  switch (windowLabel) {
    case 'bar':
      return { load: () => import('./windows/BarWindow.vue'), shell: 'bar' }
    case 'pop':
      return { load: () => import('./windows/PopWindow.vue'), shell: 'pop' }
    case 'settings':
      return { load: () => import('./windows/SettingsWindowRoot.vue'), shell: 'settings' }
    case 'translation':
      return { load: () => import('./windows/TranslationWindow.vue'), shell: 'translation' }
    case 'capture':
      return { load: () => import('./windows/CaptureOverlay.vue'), shell: 'capture' }
    case 'notice':
      return { load: () => import('./windows/NoticeWindow.vue'), shell: 'notice' }
    default:
      return { load: () => import('./windows/BrowserPreview.vue'), shell: 'browser' }
  }
}

async function mountWindow(): Promise<void> {
  await resolveWindowLabel()
  const { load, shell } = pickRoot()
  document.documentElement.dataset.shell = shell
  if (isDesktop) document.documentElement.dataset.theme = 'dark'
  // 先拉取根组件再拉取全局主题样式：主题里的 `:root[data-theme] *` 等规则
  // 与组件 scoped 样式特异性相同，必须排在后面才能保持原有覆盖关系。
  const loading = load().then(async (module) => {
    await import('./styles/global')
    return module.default
  })
  try {
    if (shell === 'quick-look' || shell === 'pin-image' || shell === 'sticky-note' || shell === 'notice') {
      // 独立预览/贴图/便利贴/通知气泡窗口只需同步主题、减少动画偏好与系统舱开关，
      // 避免通知气泡冷启动等待全量 bootstrap 拉取而造成首个气泡延迟或漏弹。
      const ui = await readUiState()
      store.state.settings.theme = normalizeThemeMode(ui.theme)
      store.state.ui.islandReducedMotion = Boolean(ui.islandReducedMotion)
      store.state.ui.showSystemBay = ui.showSystemBay !== false
    } else if (shell !== 'image-preview' && shell !== 'capture') {
      await store.bootstrap()
    }
  } finally {
    createApp(await loading).mount('#app')
  }
}
void mountWindow().catch(error => {
  document.getElementById('app')!.textContent = `窗口加载失败，请关闭后重新打开：${String(error)}`
})

// 仅开发环境：把 store 暴露到 window，方便用控制台核对各状态
if (import.meta.env.DEV) {
  ;(window as unknown as { __hub: typeof store }).__hub = store
}
