import { useCallback, useMemo, useRef, useState } from 'react'
import { invokeHost, type UiState } from '@/lib/desktop/desktop'

/** 后端返回的单窗会议/录屏隐身状态快照。 */
export interface WindowCapturePrivacyState {
  effectiveHidden: boolean
  windowHidden: boolean
  globalHidden: boolean
}

/**
 * 独立窗口（Quick Look / 贴图浮窗 / 便利贴窗）通用的单窗级「会议/录屏隐身」状态管理。
 */
export function useWindowCapturePrivacy(onError?: (message: string) => void) {
  const [windowHidden, setWindowHidden] = useState(false)
  const [globalHidden, setGlobalHidden] = useState(false)
  const [togglingPrivacy, setTogglingPrivacy] = useState(false)
  const onErrorRef = useRef(onError)
  onErrorRef.current = onError

  const effectiveHidden = globalHidden || windowHidden

  const privacyTitle = useMemo(() => {
    if (globalHidden) {
      return '全局隐身中 · 会议/录屏隐身（共享屏幕时他人不可见，可在设置中关闭全局隐身）'
    }
    if (windowHidden) {
      return '已开启会议/录屏隐身（共享屏幕时他人不可见，点击关闭）'
    }
    return '会议/录屏隐身（共享屏幕时他人不可见）'
  }, [globalHidden, windowHidden])

  const privacyAriaLabel = useMemo(() => {
    if (globalHidden) return '全局会议录屏隐身中'
    return windowHidden ? '关闭会议录屏隐身' : '开启会议录屏隐身'
  }, [globalHidden, windowHidden])

  const syncGlobalFromUi = useCallback((ui: UiState) => {
    setGlobalHidden(Boolean(ui.islandAppearance?.hideFromCapture))
  }, [])

  const refreshPrivacy = useCallback(async () => {
    try {
      const snap = await invokeHost<WindowCapturePrivacyState>('get_window_capture_privacy')
      setWindowHidden(Boolean(snap.windowHidden))
      setGlobalHidden(Boolean(snap.globalHidden))
    } catch (error) {
      onErrorRef.current?.(error instanceof Error ? error.message : String(error))
    }
  }, [])

  const togglePrivacy = useCallback(async () => {
    if (togglingPrivacy || globalHidden) return
    const next = !windowHidden
    setTogglingPrivacy(true)
    try {
      const snap = await invokeHost<WindowCapturePrivacyState>('set_window_capture_privacy', {
        enabled: next
      })
      setWindowHidden(Boolean(snap.windowHidden))
      setGlobalHidden(Boolean(snap.globalHidden))
    } catch (error) {
      onErrorRef.current?.(error instanceof Error ? error.message : String(error))
    } finally {
      setTogglingPrivacy(false)
    }
  }, [togglingPrivacy, globalHidden, windowHidden])

  return useMemo(
    () => ({
      windowHidden,
      globalHidden,
      effectiveHidden,
      togglingPrivacy,
      privacyTitle,
      privacyAriaLabel,
      syncGlobalFromUi,
      refreshPrivacy,
      togglePrivacy
    }),
    [
      windowHidden,
      globalHidden,
      effectiveHidden,
      togglingPrivacy,
      privacyTitle,
      privacyAriaLabel,
      syncGlobalFromUi,
      refreshPrivacy,
      togglePrivacy
    ]
  )
}
