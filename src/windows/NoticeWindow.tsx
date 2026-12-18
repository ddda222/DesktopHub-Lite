/**
 * 系统通知气泡独立窗口根组件（notice 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import NoticeBubble from '@/features/systemBay/NoticeBubble'
import { subscribeHostEvents } from '@/store'
import './windows.css'

export function NoticeWindow() {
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
      <div className="notice-window relative w-full h-full flex items-start justify-end bg-transparent overflow-visible">
        <NoticeBubble />
      </div>
    </HubMotionConfig>
  )
}

export default NoticeWindow
