/**
 * 设置页「通知与智能体」第 1 分组卡片：Windows 系统通知开关与授权状态。
 */
import { useEffect } from 'react'
import MotionSwitch from '@/components/MotionSwitch'
import UiButton from '@/components/UiButton'
import { formatSystemAuthStatus } from '@/features/notifications/notificationFormat'
import {
  ensureNotificationsReady,
  openNotifySettings,
  refreshNotificationList,
  useNotificationsStore
} from '@/features/notifications/notificationsStore'
import { setEnableSystemNotifications, useHubStore } from '@/store'

export function SystemNotificationSettings() {
  const enabled = useHubStore((s) => s.ui.enableSystemNotifications !== false)
  const notifications = useNotificationsStore((s) => s.notifications)

  useEffect(() => {
    void ensureNotificationsReady().then(() => refreshNotificationList())
  }, [])

  const authLabel = formatSystemAuthStatus(notifications)

  return (
    <section
      data-setting-anchor="system-notifications"
      className="sec-group flex flex-col"
      aria-label="系统通知"
    >
      <div className="sec-title flex items-baseline justify-between gap-2 text-sm font-semibold text-ink-3 mb-2 ml-1 tracking-[0.01em]">
        系统通知
      </div>
      <div className="list-box lg-glass-card rounded-card overflow-hidden">
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">系统通知</span>
          <MotionSwitch
            checked={enabled}
            label="系统通知"
            onToggle={() => void setEnableSystemNotifications(!enabled)}
          />
        </div>
        <div className="set-row relative min-h-[44px] py-2 px-3 flex items-center justify-between gap-3">
          <span className="set-label text-base font-medium text-ink whitespace-nowrap">系统权限</span>
          <div className="flex items-center gap-2">
            <span
              className={`tag border border-transparent rounded-full py-1 px-2 shrink-0 text-xs font-medium text-ink-2 bg-[var(--glass-chip-bg)]${notifications.access === 'allowed' ? ' !bg-success-weak !text-success' : ''}`}
              role="status"
            >
              {authLabel}
            </span>
            <UiButton variant="secondary" size="md" onClick={() => openNotifySettings()}>
              授权设置
            </UiButton>
          </div>
        </div>
      </div>
    </section>
  )
}

export default SystemNotificationSettings
