/**
 * 独立划词/截图翻译窗口根组件（translation 窗口）。
 */
import { useCallback, useEffect, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import HubMotionConfig from '@/components/HubMotionConfig'
import Icon from '@/components/Icon'
import InlineToastBar from '@/components/InlineToastBar'
import UiButton from '@/components/UiButton'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import TranslationPanel from '@/features/translation/TranslationPanel'
import { invokeHost, listenHost } from '@/lib/desktop/desktop'
import { cancelTranslation, subscribeHostEvents, useHubStore } from '@/store'
import './windows.css'

export function TranslationWindow() {
  const toasts = useHubStore((s) => s.toasts)
  const [alwaysOnTop, setAlwaysOnTop] = useState(false)

  useEffect(() => {
    let active = true
    let offEvents: (() => void) | null = null
    let offHidden: (() => void) | null = null

    void getCurrentWindow()
      .isAlwaysOnTop()
      .then((val) => {
        if (active) setAlwaysOnTop(Boolean(val))
      })
      .catch(() => {})

    void subscribeHostEvents().then((unsub) => {
      if (!active) {
        unsub()
      } else {
        offEvents = unsub
      }
    })

    void listenHost('translation-window-hidden', () => {
      cancelTranslation()
    }).then((unsub) => {
      if (!active) {
        unsub()
      } else {
        offHidden = unsub
      }
    })

    return () => {
      active = false
      offEvents?.()
      offHidden?.()
    }
  }, [])

  const handleToggleAlwaysOnTop = useCallback(async () => {
    const next = !alwaysOnTop
    setAlwaysOnTop(next)
    try {
      await getCurrentWindow().setAlwaysOnTop(next)
    } catch {
      setAlwaysOnTop(!next)
    }
  }, [alwaysOnTop])

  const handleMinimize = useCallback(async () => {
    try {
      await getCurrentWindow().minimize()
    } catch {
      // 忽略最小化异常
    }
  }, [])

  const handleClose = useCallback(() => {
    cancelTranslation()
    void invokeHost('close_translation_window')
  }, [])

  const handleStartDrag = useCallback((e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return
    const target = e.target as HTMLElement | null
    if (target?.closest('button, input, select, a')) return
    void getCurrentWindow().startDragging()
  }, [])

  return (
    <HubMotionConfig>
      <main className="translation-window flex flex-col w-screen h-screen bg-transparent text-ink overflow-hidden relative p-1.5 box-border">
        <LiquidAmbientBackdrop intensity="vivid" inset={6} radius={18} />
        <LiquidSurface variant="shell" data-dhl-part="translation-window-shell" className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-shell overflow-hidden">
          <header
            className="translation-win-chrome dhl-subwin-chrome bg-transparent"
            onPointerDown={handleStartDrag}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              <Icon name="translate" size={14} className="shrink-0 text-ink-2" />
              <span className="dhl-subwin-title">翻译与快问</span>
            </div>
            <div className="dhl-subwin-actions">
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                active={alwaysOnTop}
                aria-pressed={alwaysOnTop}
                title={alwaysOnTop ? '取消置顶' : '窗口置顶'}
                aria-label={alwaysOnTop ? '取消置顶' : '窗口置顶'}
                onClick={() => void handleToggleAlwaysOnTop()}
              >
                <Icon name="pin" size={14} />
              </UiButton>
              <span className="h-4 w-px bg-line mx-0.5 shrink-0" aria-hidden="true" />
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                title="最小化"
                aria-label="最小化窗口"
                onClick={() => void handleMinimize()}
              >
                <Icon name="minimize" size={14} />
              </UiButton>
              <UiButton
                variant="ghost"
                size="md"
                iconOnly
                className="hover:!bg-[var(--danger-solid)] hover:!text-[var(--danger-solid-text)]"
                title="关闭窗口"
                aria-label="关闭窗口"
                onClick={handleClose}
              >
                <Icon name="close" size={14} />
              </UiButton>
            </div>
          </header>
          <div className="flex-1 min-h-0 flex flex-col overflow-hidden p-3 [&_.translation-panel_.panel-close-btn]:hidden">
            <TranslationPanel standalone />
          </div>
        </LiquidSurface>
        <InlineToastBar fixed items={toasts} />
      </main>
    </HubMotionConfig>
  )
}

export default TranslationWindow
