/**
 * Alt+Tab 自定义窗口切换器副窗根组件（alt-tab-switcher 窗口）。
 * 外层包裹错误边界与动效配置，保证任何异常都不会卡死键盘或呈现白屏。
 */
import HubMotionConfig from '@/components/HubMotionConfig'
import IslandErrorBoundary from '@/components/IslandErrorBoundary'
import AltTabSwitcherView from '@/features/switcher/AltTabSwitcherWindow'

export function AltTabSwitcherWindow() {
  return (
    <IslandErrorBoundary>
      <HubMotionConfig>
        <AltTabSwitcherView />
      </HubMotionConfig>
    </IslandErrorBoundary>
  )
}

export default AltTabSwitcherWindow
