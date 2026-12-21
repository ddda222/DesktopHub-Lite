/**
 * 独立划词/截图翻译窗口根组件（translation 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import InlineToastBar from '@/components/InlineToastBar'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import TranslationPanel from '@/features/translation/TranslationPanel'
import { listenHost } from '@/lib/desktop/desktop'
import { cancelTranslation, subscribeHostEvents, useHubStore } from '@/store'
import './windows.css'

export function TranslationWindow() {
  const toasts = useHubStore((s) => s.toasts)

  useEffect(() => {
    let active = true
    let offEvents: (() => void) | null = null
    let offHidden: (() => void) | null = null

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

  return (
    <HubMotionConfig>
      <main className="translation-window flex flex-col w-screen h-screen bg-transparent text-ink overflow-hidden relative p-1.5 box-border">
        <LiquidAmbientBackdrop intensity="vivid" inset={6} radius={18} />
        <LiquidSurface variant="shell" className="relative z-10 flex flex-col flex-1 min-h-0 w-full rounded-[18px] p-3 overflow-hidden">
          <TranslationPanel standalone />
        </LiquidSurface>
        <InlineToastBar fixed items={toasts} />
      </main>
    </HubMotionConfig>
  )
}

export default TranslationWindow
