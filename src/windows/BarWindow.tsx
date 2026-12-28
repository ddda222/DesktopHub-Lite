/**
 * 悬浮导航条独立窗口根组件（bar 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import IslandErrorBoundary from '@/components/IslandErrorBoundary'
import IslandEntry from '@/features/island/IslandEntry'
import { subscribeHostEvents } from '@/store'
import './windows.css'

export function BarWindow() {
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
        <IslandErrorBoundary>
          <IslandEntry />
        </IslandErrorBoundary>
      </div>
    </HubMotionConfig>
  )
}

export default BarWindow
