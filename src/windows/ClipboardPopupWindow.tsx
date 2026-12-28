/**
 * Win+V 独立剪贴板副窗根组件（clipboard-popup 窗口）。
 * 外层包裹错误边界与动效配置，保证任何异常都不会出现空白卡死。
 */
import HubMotionConfig from '@/components/HubMotionConfig'
import IslandErrorBoundary from '@/components/IslandErrorBoundary'
import ClipboardPopupView from '@/features/clipboard/ClipboardPopupWindow'

export function ClipboardPopupWindow() {
  return (
    <IslandErrorBoundary>
      <HubMotionConfig>
        <ClipboardPopupView />
      </HubMotionConfig>
    </IslandErrorBoundary>
  )
}

export default ClipboardPopupWindow
