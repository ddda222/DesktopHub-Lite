/**
 * DesktopHub-Lite React 19 纯 Tauri 多窗口前端入口。
 *
 * 按当前 WebView 窗口 label 动态路由至对应的独立窗口根组件：
 * - bar              -> BarWindow
 * - pop              -> PopWindow
 * - settings         -> SettingsWindowRoot
 * - translation      -> TranslationWindow
 * - capture          -> CaptureOverlay
 * - notice           -> NoticeWindow
 * - image-preview-*  -> ImagePreviewWindow
 * - pin-image-*      -> PinImageWindow
 * - sticky-note-*    -> StickyNoteWindow
 * - quick-look*      -> QuickLookWindow
 */
import type { ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { readUiState, resolveWindowLabel, windowLabel } from '@/lib/desktop/desktop'
import { bootstrap, useHubStore } from '@/store'

type ShellKind =
  | 'bar'
  | 'pop'
  | 'settings'
  | 'translation'
  | 'capture'
  | 'notice'
  | 'splash'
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
  if (label === 'splash') {
    return {
      shell: 'splash',
      loader: () => import('@/windows/SplashWindow'),
      bootstrapMode: 'none',
    }
  }
  if (label.startsWith('image-preview-')) {
    return {
      shell: 'image-preview',
      loader: () => import('@/windows/ImagePreviewWindow'),
      bootstrapMode: 'none',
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
  if (label === 'capture') {
    return {
      shell: 'capture',
      loader: () => import('@/windows/CaptureOverlay'),
      bootstrapMode: 'none',
    }
  }
  if (label === 'notice') {
    return {
      shell: 'notice',
      loader: () => import('@/windows/NoticeWindow'),
      bootstrapMode: 'light',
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
    const ui = await readUiState()
    if (!ui) return
    useHubStore.setState((prev) => ({
      settings: {
        ...prev.settings,
        theme: 'dark',
      },
      ui: {
        ...prev.ui,
        islandReducedMotion: Boolean(ui.islandReducedMotion),
        showSystemBay: ui.showSystemBay !== false,
      },
    }))
  } catch {
    // 忽略轻量窗口初始化读取失败
  }
}

async function mountApp(): Promise<void> {
  // 先用同步初始 label 立即写入 shell 与 dark 主题，避免异步 IPC 前出现浅色/白屏闪烁。
  const initialTarget = pickRoot(windowLabel)
  document.documentElement.dataset.shell = initialTarget.shell
  document.documentElement.dataset.theme = 'dark'

  let target = initialTarget
  try {
    await resolveWindowLabel()
    target = pickRoot(windowLabel)
    document.documentElement.dataset.shell = target.shell
  } catch {
    // 窗口 label 探测失败时保留同步回退路由
  }

  const [{ default: RootComponent }] = await Promise.all([
    target.loader(),
    import('./styles/global'),
  ])

  if (target.bootstrapMode === 'full') {
    void bootstrap()
  } else if (target.bootstrapMode === 'light') {
    void syncLightUiState()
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
