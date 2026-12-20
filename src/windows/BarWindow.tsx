/**
 * 悬浮导航条独立窗口根组件（bar 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import { DesktopGlassBackdrop } from '@/components/liquid-glass'
import IslandEntry from '@/features/island/IslandEntry'
import { isGlassThemeMode } from '@/lib/themes'
import { subscribeHostEvents, useHubStore } from '@/store'
import './windows.css'

export function BarWindow() {
  const theme = useHubStore((s) => s.settings.theme)
  const glassEnabled = isGlassThemeMode(theme)

  useEffect(() => {
    let active = true
    let off: (() => void) | null = null
    void subscribeHostEvents().then((unsub) => {
      if (!active) {
        unsub()
      } else {
        off = unsub
      }
    })
    return () => {
      active = false
      off?.()
    }
  }, [])

  return (
    <HubMotionConfig>
      <div className="bar-root relative w-full h-full flex items-start justify-center bg-transparent overflow-visible">
        {glassEnabled && <DesktopGlassBackdrop />}
        <IslandEntry />
      </div>
    </HubMotionConfig>
  )
}

export default BarWindow
