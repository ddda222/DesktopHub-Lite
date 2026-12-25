/**
 * Windows 系统通知前端状态仓库（Zustand，供阶段 3「通知」分类直接挂载复用）。
 */
import { create } from 'zustand'
import {
  clearNotifications,
  dismissNotification,
  getDndStatus,
  getNotifications,
  onNotificationToast,
  onNotificationsChanged,
  openNotification,
  openNotificationSettings,
  openDndSettings,
  refreshNotifications,
  requestNotificationAccess,
  type NotificationItem,
  type NotificationsSnapshot
} from '@/lib/desktop/desktop'
import { pushToast, useHubStore } from '@/store'
import {
  removeNotificationById,
  unreadAfterSnapshot,
  unreadAfterToast
} from './notificationFormat'

const EMPTY_SNAPSHOT: NotificationsSnapshot = {
  access: 'unspecified',
  dnd: false,
  dndSupported: false,
  items: []
}

export interface NotificationsState {
  notifications: NotificationsSnapshot
  unread: boolean
  lastToast: NotificationItem | null
  toastSeq: number
  enabled: boolean
}

export const useNotificationsStore = create<NotificationsState>()(() => ({
  notifications: { ...EMPTY_SNAPSHOT },
  unread: false,
  lastToast: null,
  toastSeq: 0,
  enabled: true
}))

let readyPromise: Promise<void> | null = null
let unlisteners: Array<() => void> = []
let hubUnsub: (() => void) | null = null

function isNotificationsPanelOpen(): boolean {
  const ui = useHubStore.getState().ui
  return ui.islandExpanded && ui.islandPage === 'notifications'
}

function applySnapshot(snapshot: NotificationsSnapshot): void {
  useNotificationsStore.setState((prev) => ({
    notifications: snapshot,
    unread: unreadAfterSnapshot(prev.unread, snapshot.items.length, isNotificationsPanelOpen())
  }))
}

function handleToast(item: NotificationItem): void {
  const hubUi = useHubStore.getState().ui
  if (hubUi.enableSystemNotifications === false) return
  const nextUnread = unreadAfterToast(isNotificationsPanelOpen())
  useNotificationsStore.setState((prev) => ({
    lastToast: item,
    toastSeq: prev.toastSeq + 1,
    unread: nextUnread
  }))
}

function startHubSubscription(): void {
  if (hubUnsub) return
  useNotificationsStore.setState({
    enabled: useHubStore.getState().ui.enableSystemNotifications !== false
  })
  hubUnsub = useHubStore.subscribe((next, prev) => {
    const nextIsNotif = next.ui.islandExpanded && next.ui.islandPage === 'notifications'
    const prevIsNotif = prev.ui.islandExpanded && prev.ui.islandPage === 'notifications'
    if (nextIsNotif && !prevIsNotif) {
      useNotificationsStore.setState({ unread: false })
    }
    if (next.ui.enableSystemNotifications !== prev.ui.enableSystemNotifications) {
      useNotificationsStore.setState({ enabled: next.ui.enableSystemNotifications !== false })
    }
  })
}

export function ensureNotificationsReady(): Promise<void> {
  startHubSubscription()
  if (readyPromise) return readyPromise
  readyPromise = (async () => {
    await Promise.allSettled([
      onNotificationsChanged((snapshot) => applySnapshot(snapshot)).then((off) => unlisteners.push(off)),
      onNotificationToast((item) => handleToast(item)).then((off) => unlisteners.push(off))
    ])
    await Promise.allSettled([getNotifications().then(applySnapshot)])
  })().catch(() => {})
  return readyPromise
}

export function disposeNotifications(): void {
  for (const off of unlisteners) {
    try {
      off()
    } catch {
      /* 忽略取消订阅异常 */
    }
  }
  unlisteners = []
  hubUnsub?.()
  hubUnsub = null
  readyPromise = null
}

export async function refreshNotificationList(): Promise<void> {
  try {
    applySnapshot(await refreshNotifications())
  } catch {
    /* 静默保留上次快照 */
  }
}

export async function refreshDnd(): Promise<void> {
  try {
    const status = await getDndStatus()
    useNotificationsStore.setState((prev) => ({
      notifications: {
        ...prev.notifications,
        dnd: status.active,
        dndSupported: status.supported
      }
    }))
  } catch {
    /* 静默保留上次状态 */
  }
}

export async function requestNotifyAccess(): Promise<void> {
  try {
    const snapshot = await requestNotificationAccess()
    if (snapshot) applySnapshot(snapshot)
  } catch {
    /* 静默忽略授权请求失败 */
  }
}

export function openNotifySettings(): void {
  void openNotificationSettings().catch(() => {})
}

export function openSysDndSettings(): void {
  void openDndSettings().catch(() => {})
}

export function clearNotificationUnread(): void {
  useNotificationsStore.setState({ unread: false })
}

export async function openNotifyItem(id: number): Promise<void> {
  useNotificationsStore.setState((prev) => ({
    notifications: {
      ...prev.notifications,
      items: removeNotificationById(prev.notifications.items, id)
    }
  }))
  try {
    await openNotification(id)
  } catch {
    /* 唤起失败时由下次快照自动校正 */
  }
}

export async function dismissNotifyItem(id: number): Promise<void> {
  useNotificationsStore.setState((prev) => ({
    notifications: {
      ...prev.notifications,
      items: removeNotificationById(prev.notifications.items, id)
    }
  }))
  try {
    const snapshot = await dismissNotification(id)
    if (snapshot) {
      applySnapshot(snapshot)
      if (snapshot.lastSyncWarning) {
        pushToast(snapshot.lastSyncWarning, 'info')
      }
    }
  } catch {
    await refreshNotificationList()
  }
}

export async function clearAllNotifyItems(): Promise<void> {
  useNotificationsStore.setState((prev) => ({
    notifications: { ...prev.notifications, items: [] },
    unread: false
  }))
  try {
    const snapshot = await clearNotifications()
    if (snapshot) {
      applySnapshot(snapshot)
      if (snapshot.lastSyncWarning) {
        pushToast(snapshot.lastSyncWarning, 'info')
      }
    }
  } catch {
    await refreshNotificationList()
  }
}
