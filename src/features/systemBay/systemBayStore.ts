/**
 * 一体式系统舱前端状态仓库（Zustand + 纯 Tauri 桌面端）。
 */
import { create } from 'zustand'
import {
  clearNotifications,
  contextMenuTrayItem,
  dismissNotification,
  getDndStatus,
  getImeStatus,
  getNotifications,
  invokeTrayItem,
  listHiddenTrayItems,
  listTrayItems,
  onImeChanged,
  onNotificationToast,
  onNotificationsChanged,
  openNotification,
  openNotificationSettings,
  refreshNotifications,
  requestNotificationAccess,
  setImeMode as hostSetImeMode,
  toggleIme as hostToggleIme,
  type ImeStatus,
  type NotificationItem,
  type NotificationsSnapshot,
  type TrayItem
} from '@/lib/desktop/desktop'
import { useHubStore } from '@/store'
import {
  formatBayClock,
  formatBayDate,
  removeNotificationById,
  unreadAfterSnapshot,
  unreadAfterToast
} from './trayFormat'

const EMPTY_SNAPSHOT: NotificationsSnapshot = {
  access: 'unspecified',
  dnd: false,
  dndSupported: false,
  items: []
}

export interface SystemBayState {
  clockText: string
  clockDate: string
  ime: ImeStatus
  trayItems: TrayItem[]
  trayLoaded: boolean
  trayLoading: boolean
  trayCached: boolean
  trayAutoHideTaskbar: boolean
  hiddenItems: TrayItem[]
  hiddenLoaded: boolean
  hiddenLoading: boolean
  hiddenOpen: boolean
  hiddenCached: boolean
  hiddenAutoHideTaskbar: boolean
  notifications: NotificationsSnapshot
  unread: boolean
  bellPulse: number
  lastToast: NotificationItem | null
  toastSeq: number
  showSystemBay: boolean
}

export const useSystemBayStore = create<SystemBayState>()(() => ({
  clockText: formatBayClock(new Date()),
  clockDate: formatBayDate(new Date()),
  ime: { zh: true, language: 'zh' },
  trayItems: [],
  trayLoaded: false,
  trayLoading: false,
  trayCached: false,
  trayAutoHideTaskbar: false,
  hiddenItems: [],
  hiddenLoaded: false,
  hiddenLoading: false,
  hiddenOpen: false,
  hiddenCached: false,
  hiddenAutoHideTaskbar: false,
  notifications: { ...EMPTY_SNAPSHOT },
  unread: false,
  bellPulse: 0,
  lastToast: null,
  toastSeq: 0,
  showSystemBay: true
}))

let readyPromise: Promise<void> | null = null
let unlisteners: Array<() => void> = []
let clockTimer: ReturnType<typeof setInterval> | null = null
let hubUnsub: (() => void) | null = null

function applySnapshot(snapshot: NotificationsSnapshot): void {
  const drawerOpen = useHubStore.getState().ui.panel === 'tray'
  useSystemBayStore.setState((prev) => ({
    notifications: snapshot,
    unread: unreadAfterSnapshot(prev.unread, snapshot.items.length, drawerOpen)
  }))
}

function applyIme(status: ImeStatus | null): void {
  if (!status) return
  useSystemBayStore.setState({ ime: status })
}

function handleToast(item: NotificationItem): void {
  const hubUi = useHubStore.getState().ui
  if (hubUi.showSystemBay === false) return
  const nextUnread = unreadAfterToast(hubUi.panel === 'tray')
  useSystemBayStore.setState((prev) => ({
    lastToast: item,
    toastSeq: prev.toastSeq + 1,
    unread: nextUnread,
    bellPulse: nextUnread ? prev.bellPulse + 1 : prev.bellPulse
  }))
}

function tickClock(): void {
  const now = new Date()
  const nextClock = formatBayClock(now)
  const nextDate = formatBayDate(now)
  const cur = useSystemBayStore.getState()
  if (nextClock !== cur.clockText || nextDate !== cur.clockDate) {
    useSystemBayStore.setState({ clockText: nextClock, clockDate: nextDate })
  }
}

function startHubSubscription(): void {
  if (hubUnsub) return
  useSystemBayStore.setState({ showSystemBay: useHubStore.getState().ui.showSystemBay !== false })
  hubUnsub = useHubStore.subscribe((next, prev) => {
    if (next.ui.panel === 'tray' && prev.ui.panel !== 'tray') {
      useSystemBayStore.setState({ unread: false })
    }
    if (next.ui.showSystemBay !== prev.ui.showSystemBay) {
      useSystemBayStore.setState({ showSystemBay: next.ui.showSystemBay !== false })
    }
  })
}

export function ensureSystemBayReady(): Promise<void> {
  startHubSubscription()
  if (readyPromise) return readyPromise
  tickClock()
  if (clockTimer === null && typeof window !== 'undefined') {
    clockTimer = setInterval(tickClock, 1000)
  }
  readyPromise = (async () => {
    await Promise.allSettled([
      onImeChanged((status) => applyIme(status)).then((off) => unlisteners.push(off)),
      onNotificationsChanged((snapshot) => applySnapshot(snapshot)).then((off) => unlisteners.push(off)),
      onNotificationToast((item) => handleToast(item)).then((off) => unlisteners.push(off))
    ])
    await Promise.allSettled([getImeStatus().then(applyIme), getNotifications().then(applySnapshot)])
  })().catch(() => {})
  return readyPromise
}

export function disposeSystemBay(): void {
  for (const off of unlisteners) {
    try {
      off()
    } catch {
      /* noop */
    }
  }
  unlisteners = []
  hubUnsub?.()
  hubUnsub = null
  if (clockTimer !== null) {
    clearInterval(clockTimer)
    clockTimer = null
  }
  readyPromise = null
}

export async function refreshTray(): Promise<void> {
  if (useSystemBayStore.getState().trayLoading) return
  useSystemBayStore.setState({ trayLoading: true })
  try {
    const list = await listTrayItems()
    useSystemBayStore.setState({
      trayItems: list.items,
      trayCached: list.cached,
      trayAutoHideTaskbar: list.autoHideTaskbar,
      trayLoaded: true
    })
  } catch {
    useSystemBayStore.setState({ trayLoaded: true })
  } finally {
    useSystemBayStore.setState({ trayLoading: false })
  }
}

export async function refreshHiddenTray(force = false): Promise<void> {
  if (useSystemBayStore.getState().hiddenLoading) return
  useSystemBayStore.setState({ hiddenLoading: true })
  try {
    const list = await listHiddenTrayItems(force)
    useSystemBayStore.setState({
      hiddenItems: list.items,
      hiddenCached: list.cached,
      hiddenAutoHideTaskbar: list.autoHideTaskbar,
      hiddenLoaded: true
    })
  } catch {
    useSystemBayStore.setState({ hiddenLoaded: true })
  } finally {
    useSystemBayStore.setState({ hiddenLoading: false })
  }
}

export function toggleHiddenTray(): void {
  if (useSystemBayStore.getState().hiddenOpen) {
    useSystemBayStore.setState({ hiddenOpen: false })
    return
  }
  useSystemBayStore.setState({ hiddenOpen: true })
  void refreshHiddenTray(false)
}

export async function invokeTray(id: string): Promise<void> {
  try {
    await invokeTrayItem(id)
  } catch {
    /* noop */
  }
}

export async function openTrayContextMenu(id: string): Promise<void> {
  try {
    await contextMenuTrayItem(id)
  } catch {
    /* noop */
  }
}

export async function refreshIme(): Promise<void> {
  try {
    applyIme(await getImeStatus())
  } catch {
    /* noop */
  }
}

export async function toggleImeMode(): Promise<void> {
  try {
    applyIme(await hostToggleIme())
  } catch {
    /* noop */
  }
}

export async function setImeLanguage(language: 'zh' | 'en'): Promise<void> {
  if (useSystemBayStore.getState().ime.language === language) return
  try {
    applyIme(await hostSetImeMode(language))
  } catch {
    /* noop */
  }
}

export async function refreshNotificationList(): Promise<void> {
  try {
    applySnapshot(await refreshNotifications())
  } catch {
    /* noop */
  }
}

export async function refreshDnd(): Promise<void> {
  try {
    const status = await getDndStatus()
    useSystemBayStore.setState((prev) => ({
      notifications: {
        ...prev.notifications,
        dnd: status.active,
        dndSupported: status.supported
      }
    }))
  } catch {
    /* noop */
  }
}

export async function requestNotifyAccess(): Promise<void> {
  try {
    const snapshot = await requestNotificationAccess()
    if (snapshot) applySnapshot(snapshot)
  } catch {
    /* noop */
  }
}

export function openNotifySettings(): void {
  void openNotificationSettings().catch(() => {})
}

export function clearUnread(): void {
  useSystemBayStore.setState({ unread: false })
}

export async function openNotifyItem(id: number): Promise<void> {
  useSystemBayStore.setState((prev) => ({
    notifications: {
      ...prev.notifications,
      items: removeNotificationById(prev.notifications.items, id)
    }
  }))
  try {
    await openNotification(id)
  } catch {
    /* noop */
  }
}

export async function dismissNotifyItem(id: number): Promise<void> {
  useSystemBayStore.setState((prev) => ({
    notifications: {
      ...prev.notifications,
      items: removeNotificationById(prev.notifications.items, id)
    }
  }))
  try {
    await dismissNotification(id)
  } catch {
    await refreshNotificationList()
  }
}

export async function clearAllNotifyItems(): Promise<void> {
  useSystemBayStore.setState((prev) => ({
    notifications: { ...prev.notifications, items: [] },
    unread: false
  }))
  try {
    await clearNotifications()
  } catch {
    await refreshNotificationList()
  }
}
