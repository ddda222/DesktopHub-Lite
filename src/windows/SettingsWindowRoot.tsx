/**
 * 设置独立窗口根组件（settings 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import { LiquidAmbientBackdrop } from '@/components/liquid-glass'
import SettingsWindow from '@/features/settings/SettingsWindow'
import { subscribeHostEvents } from '@/store'
import './windows.css'

export function SettingsWindowRoot() {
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
      <div className="settings-root relative w-screen h-screen overflow-hidden bg-transparent text-ink">
        <LiquidAmbientBackdrop inset={14} radius={20} />
        <div className="relative z-10 w-full h-full">
          <SettingsWindow standalone />
        </div>
      </div>
    </HubMotionConfig>
  )
}

export default SettingsWindowRoot
