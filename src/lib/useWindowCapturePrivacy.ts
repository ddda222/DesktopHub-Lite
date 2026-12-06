import { computed, ref } from 'vue'
import { invokeHost, isDesktop, type UiState } from '@/lib/desktop/desktop'

/** 后端返回的单窗会议/录屏隐身状态快照。 */
export interface WindowCapturePrivacyState {
  effectiveHidden: boolean
  windowHidden: boolean
  globalHidden: boolean
}

/**
 * 独立窗口（Quick Look / 贴图浮窗 / 便利贴窗）通用的单窗级「会议/录屏隐身」状态管理。
 * - 全局会议隐身开启时：本窗强制处于隐身保护态，按钮高亮并提示「全局隐身中」；
 * - 全局会议隐身关闭时：单窗独立开关 `WDA_EXCLUDEFROMCAPTURE`，互不冲突。
 */
export function useWindowCapturePrivacy(onError?: (message: string) => void) {
  const windowHidden = ref(false)
  const globalHidden = ref(false)
  const togglingPrivacy = ref(false)

  const effectiveHidden = computed(() => globalHidden.value || windowHidden.value)

  const privacyTitle = computed(() => {
    if (globalHidden.value) {
      return '全局隐身中 · 会议/录屏隐身（共享屏幕时他人不可见，可在设置中关闭全局隐身）'
    }
    if (windowHidden.value) {
      return '已开启会议/录屏隐身（共享屏幕时他人不可见，点击关闭）'
    }
    return '会议/录屏隐身（共享屏幕时他人不可见）'
  })

  const privacyAriaLabel = computed(() => {
    if (globalHidden.value) return '全局会议录屏隐身中'
    return windowHidden.value ? '关闭会议录屏隐身' : '开启会议录屏隐身'
  })

  function syncGlobalFromUi(ui: UiState): void {
    globalHidden.value = Boolean(ui.islandAppearance?.hideFromCapture)
  }

  async function refreshPrivacy(): Promise<void> {
    if (!isDesktop) return
    try {
      const snap = await invokeHost<WindowCapturePrivacyState>('get_window_capture_privacy')
      windowHidden.value = Boolean(snap.windowHidden)
      globalHidden.value = Boolean(snap.globalHidden)
    } catch (error) {
      onError?.(error instanceof Error ? error.message : String(error))
    }
  }

  async function togglePrivacy(): Promise<void> {
    if (togglingPrivacy.value || globalHidden.value) return
    const next = !windowHidden.value
    if (!isDesktop) {
      windowHidden.value = next
      return
    }
    togglingPrivacy.value = true
    try {
      const snap = await invokeHost<WindowCapturePrivacyState>('set_window_capture_privacy', {
        enabled: next
      })
      windowHidden.value = Boolean(snap.windowHidden)
      globalHidden.value = Boolean(snap.globalHidden)
    } catch (error) {
      onError?.(error instanceof Error ? error.message : String(error))
    } finally {
      togglingPrivacy.value = false
    }
  }

  return {
    windowHidden,
    globalHidden,
    effectiveHidden,
    togglingPrivacy,
    privacyTitle,
    privacyAriaLabel,
    syncGlobalFromUi,
    refreshPrivacy,
    togglePrivacy
  }
}
