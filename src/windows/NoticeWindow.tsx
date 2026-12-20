/**
 * 系统通知气泡独立窗口根组件（notice 窗口）。
 */
import { useEffect } from 'react'
import HubMotionConfig from '@/components/HubMotionConfig'
import NoticeBubble from '@/features/systemBay/NoticeBubble'
import { onUiState, readUiState } from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import './windows.css'

export function NoticeWindow() {
  useEffect(() => {
    let active = true
    let off: (() => void) | null = null

    const syncReduced = (reduced: boolean) => {
      useHubStore.setState((prev) =>
        prev.ui.islandReducedMotion === reduced
          ? prev
          : { ui: { ...prev.ui, islandReducedMotion: reduced } }
      )
    }

    void readUiState()
      .then((ui) => {
        if (!active || !ui) return
        syncReduced(Boolean(ui.islandReducedMotion))
      })
      .catch(() => {})

    void onUiState((ui) => {
      if (!active || !ui) return
      syncReduced(Boolean(ui.islandReducedMotion))
    })
      .then((unsub) => {
        if (!active) unsub()
        else off = unsub
      })
      .catch(() => {})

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
