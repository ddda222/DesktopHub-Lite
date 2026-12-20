/**
 * 弹出层独立窗口根组件（pop 窗口）：承载剪贴板、翻译、分类菜单、溢出应用网与托盘抽屉。
 */
import { useCallback, useEffect, useMemo, useRef } from 'react'
import GsapPresence from '@/components/GsapPresence'
import HubMotionConfig from '@/components/HubMotionConfig'
import { LiquidAmbientBackdrop, LiquidSurface } from '@/components/liquid-glass'
import CategoryMenu from '@/features/applications/CategoryMenu'
import OverflowGrid from '@/features/applications/OverflowGrid'
import ClipboardPopover from '@/features/clipboard/ClipboardPopover'
import TrayDrawer from '@/features/systemBay/TrayDrawer'
import TranslationPanel from '@/features/translation/TranslationPanel'
import { resizePop } from '@/lib/desktop/desktop'
import { subscribeHostEvents, useActiveMotionPreset, useHubStore } from '@/store'
import './windows.css'

export function PopWindow() {
  const panel = useHubStore((s) => s.ui.panel)
  const islandExpanded = useHubStore((s) => s.ui.islandExpanded)
  const motionPreset = useActiveMotionPreset()
  // 灵动岛展开态下由主窗承载面板，隐藏态 pop 仅在需要时挂载，避免重复渲染与尺寸 IPC。
  const effectivePanel = islandExpanded ? null : panel

  const shellRef = useRef<HTMLDivElement | null>(null)
  const lastSizeRef = useRef<{ w: number; h: number }>({ w: 0, h: 0 })
  const rafRef = useRef(0)

  const syncSize = useCallback(() => {
    if (rafRef.current) return
    rafRef.current = window.requestAnimationFrame(() => {
      rafRef.current = 0
      const el = shellRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      const w = Math.ceil(rect.width)
      const h = Math.ceil(rect.height)
      if (w <= 0 || h <= 0) return
      if (w === lastSizeRef.current.w && h === lastSizeRef.current.h) return
      lastSizeRef.current = { w, h }
      void resizePop(w, h)
    })
  }, [])

  useEffect(() => {
    let active = true
    let offEvents: (() => void) | null = null
    void subscribeHostEvents().then((unsub) => {
      if (!active) {
        unsub()
      } else {
        offEvents = unsub
      }
    })

    const el = shellRef.current
    const ro = new ResizeObserver(() => syncSize())
    if (el) {
      ro.observe(el)
      syncSize()
    }

    return () => {
      active = false
      offEvents?.()
      ro.disconnect()
      if (rafRef.current) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = 0
      }
    }
  }, [syncSize])

  useEffect(() => {
    const id = window.requestAnimationFrame(() => syncSize())
    return () => window.cancelAnimationFrame(id)
  }, [effectivePanel, syncSize])

  const popInitial = motionPreset.popExit
  const popAnimate = useMemo(() => ({ opacity: 1, y: 0, scale: 1 }), [])
  const popExit = motionPreset.popExit
  const popTransition = motionPreset.popTransition

  const activeContent = useMemo(() => {
    switch (effectivePanel) {
      case 'clipboard':
        return <ClipboardPopover key="clipboard" />
      case 'translation':
        return <TranslationPanel key="translation" />
      case 'category':
        return <CategoryMenu key="category" />
      case 'overflow':
        return <OverflowGrid key="overflow" />
      case 'tray':
        return <TrayDrawer key="tray" />
      default:
        return null
    }
  }, [effectivePanel])

  return (
    <HubMotionConfig>
      <div className="pop-root relative w-full h-full flex items-start justify-center bg-transparent overflow-visible">
        {effectivePanel ? <LiquidAmbientBackdrop radius={20} /> : null}
        <div ref={shellRef} className="pop-shell relative z-10 w-fit max-w-full inline-flex flex-col">
          <LiquidSurface
            variant="shell"
            className={effectivePanel ? 'w-fit max-w-full rounded-[20px]' : 'w-fit max-w-full rounded-[20px] !border-0 !bg-transparent'}
          >
            <GsapPresence
              presentKey={effectivePanel ?? 'empty'}
              mode="out-in"
              initial={popInitial}
              animate={popAnimate}
              exit={popExit}
              transition={popTransition}
              onAnimationComplete={syncSize}
            >
              {activeContent}
            </GsapPresence>
          </LiquidSurface>
        </div>
      </div>
    </HubMotionConfig>
  )
}

export default PopWindow
