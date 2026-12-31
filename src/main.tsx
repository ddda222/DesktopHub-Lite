/**
 * DesktopHub-Lite React 19 纯 Tauri 多窗口前端入口。
 *
 * 按当前 WebView 窗口 label 动态路由至对应的独立窗口根组件：
 * - bar              -> BarWindow
 * - pop              -> PopWindow
 * - settings         -> SettingsWindowRoot
 * - translation      -> TranslationWindow
 * - clipboard-popup  -> ClipboardPopupWindow
 * - alt-tab-switcher -> AltTabSwitcherWindow
 * - capture          -> CaptureOverlay
 * - image-preview-*  -> ImagePreviewWindow
 * - pin-image-*      -> PinImageWindow
 * - sticky-note-*    -> StickyNoteWindow
 * - quick-look*      -> QuickLookWindow
 */
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { readUiState, resolveWindowLabel, windowLabel } from '@/lib/desktop/desktop'
// 入口只直连启动时同步应用主题所需的子模块，不经 themeCustomVars 聚合入口，
// 避免把 AI 模板套件、元素拾取、导入导出等仅设置窗口使用的模块打进每个窗口的入口包。
import { initThemeCustomVarsSync, syncThemeCustomVarsForTheme } from '@/lib/theme-custom/presetStore'
import { resolveDhlWindowId } from '@/lib/theme-custom/windowId'
import { initInnerLitConfigSync } from '@/lib/innerLitConfig'
import { initGraphiteToneSync } from '@/lib/graphiteTone'
import { normalizeThemeMode } from '@/lib/themes'
import { installWebviewInputGuards } from '@/lib/webviewGuards'

type ShellKind =
  | 'bar'
  | 'pop'
  | 'settings'
  | 'translation'
  | 'clipboard-popup'
  | 'alt-tab-switcher'
  | 'capture'
  | 'image-preview'
  | 'pin-image'
  | 'sticky-note'
  | 'quick-look'

interface RouteTarget {
  shell: ShellKind
  loader: () => Promise<{ default: ComponentType }>
  bootstrapMode: 'full' | 'light' | 'none'
}

function pickRoot(label: string): RouteTarget {
  if (label.startsWith('image-preview-')) {
    return {
      shell: 'image-preview',
      loader: () => import('@/windows/ImagePreviewWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label.startsWith('pin-image-')) {
    return {
      shell: 'pin-image',
      loader: () => import('@/windows/PinImageWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label.startsWith('sticky-note-')) {
    return {
      shell: 'sticky-note',
      loader: () => import('@/windows/StickyNoteWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label === 'quick-look' || label.startsWith('quick-look-')) {
    return {
      shell: 'quick-look',
      loader: () => import('@/windows/QuickLookWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label === 'pop') {
    return {
      shell: 'pop',
      loader: () => import('@/windows/PopWindow'),
      bootstrapMode: 'full',
    }
  }
  if (label === 'settings') {
    return {
      shell: 'settings',
      loader: () => import('@/windows/SettingsWindowRoot'),
      bootstrapMode: 'full',
    }
  }
  if (label === 'translation') {
    return {
      shell: 'translation',
      loader: () => import('@/windows/TranslationWindow'),
      bootstrapMode: 'full',
    }
  }
  if (label === 'clipboard-popup') {
    return {
      shell: 'clipboard-popup',
      loader: () => import('@/windows/ClipboardPopupWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label === 'alt-tab-switcher') {
    return {
      shell: 'alt-tab-switcher',
      loader: () => import('@/windows/AltTabSwitcherWindow'),
      bootstrapMode: 'light',
    }
  }
  if (label === 'capture') {
    return {
      shell: 'capture',
      loader: () => import('@/windows/CaptureOverlay'),
      bootstrapMode: 'none',
    }
  }
  return {
    shell: 'bar',
    loader: () => import('@/windows/BarWindow'),
    bootstrapMode: 'full',
  }
}

async function syncLightUiState(): Promise<void> {
  try {
    const [ui, { useHubStore }] = await Promise.all([
      readUiState(),
      import('@/store'),
    ])
    if (!ui) return
    const nextTheme = normalizeThemeMode(ui.theme)
    document.documentElement.dataset.theme = nextTheme
    syncThemeCustomVarsForTheme(nextTheme)
    useHubStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        theme: nextTheme,
      },
      ui: {
        ...prev.ui,
        islandReducedMotion: Boolean(ui.islandReducedMotion),
        enableSystemNotifications: ui.enableSystemNotifications !== false,
      },
    }))
  } catch {
    // 忽略轻量窗口初始化读取失败
  }
}

async function mountApp(): Promise<void> {
  // 最先挂载全窗口 WebView2 输入守卫：阻断非编辑区原生右键菜单与误触浏览器快捷键
  installWebviewInputGuards(window, { allowDevReload: Boolean(import.meta.env?.DEV) })
  // 先用同步初始 label 立即写入 shell、data-dhl-window 与默认 dark 主题，避免异步 IPC 前出现浅色/白屏闪烁。
  const initialTarget = pickRoot(windowLabel)
  document.documentElement.dataset.shell = initialTarget.shell
  document.documentElement.dataset.dhlWindow = resolveDhlWindowId(initialTarget.shell)
  document.documentElement.dataset.theme = document.documentElement.dataset.theme || 'dark'
  initGraphiteToneSync()

  let target = initialTarget
  try {
    await resolveWindowLabel()
    target = pickRoot(windowLabel)
    document.documentElement.dataset.shell = target.shell
    document.documentElement.dataset.dhlWindow = resolveDhlWindowId(target.shell)
  } catch {
    // 窗口 label 探测失败时保留同步回退路由
  }

  const styleLoader =
    target.bootstrapMode === 'none'
      ? import('./styles/light')
      : import('./styles/global')

  // 轻量独立副窗在首帧挂载前并行同步真实主题与自定义主题 v3 变量，避免首帧闪黑
  const [{ default: RootComponent }] =
    target.bootstrapMode === 'light'
      ? await Promise.all([target.loader(), styleLoader, syncLightUiState()])
      : await Promise.all([target.loader(), styleLoader])

  initThemeCustomVarsSync()
  initInnerLitConfigSync()

  if (target.bootstrapMode === 'full') {
    void import('@/store').then(({ bootstrap }) => bootstrap())
  }

  const container = document.getElementById('app')
  if (!container) {
    throw new Error('Missing #app mount container')
  }
  createRoot(container).render(<RootComponent />)
}

void mountApp().catch((err) => {
  const container = document.getElementById('app')
  if (container) {
    container.textContent = `界面初始化失败：${err instanceof Error ? err.message : String(err)}`
    container.setAttribute('style', 'padding:16px;color:#f87171;font-family:system-ui,sans-serif;font-size:13px;')
  }
})
