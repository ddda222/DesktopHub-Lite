/**
 * 一体式系统舱前端状态仓库：输入法状态、托盘项、隐藏溢出区、通知快照与未读红点。
 *
 * 多窗口注意：bar / pop / notice 各自是独立 WebView，本仓库为每个窗口内的镜像；
 * 权威状态在 Rust 侧（托盘枚举、WinRT 通知监听 → 广播事件）。
 */
import { reactive, watch } from 'vue'
import {
  clearNotifications,
  contextMenuTrayItem,
  dismissNotification,
  getDndStatus,
  getImeStatus,
  getNotifications,
  invokeTrayItem,
  isDesktop,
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
import { state } from '@/store'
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

export const systemBay = reactive({
  /** 当前时间（HH:MM 与日期文案，按秒刷新）。 */
  clockText: formatBayClock(new Date()),
  clockDate: formatBayDate(new Date()),
  /** 输入法状态。 */
  ime: { zh: true, language: 'zh' } as ImeStatus,
  /** 可见托盘项。 */
  trayItems: [] as TrayItem[],
  trayLoaded: false,
  trayLoading: false,
  trayCached: false,
  trayAutoHideTaskbar: false,
  /** 隐藏溢出区托盘项。 */
  hiddenItems: [] as TrayItem[],
  hiddenLoaded: false,
  hiddenLoading: false,
  hiddenOpen: false,
  hiddenCached: false,
  hiddenAutoHideTaskbar: false,
  /** 通知快照。 */
  notifications: { ...EMPTY_SNAPSHOT } as NotificationsSnapshot,
  /** 未读红点（抽屉关闭时收到新通知才点亮）。 */
  unread: false,
  /** 铃铛摆动触发计数。 */
  bellPulse: 0,
  /** 最近一条通知气泡事件（用于 notice 窗口）。 */
  lastToast: null as NotificationItem | null,
  toastSeq: 0,
  /** 一体式系统舱总开关镜像（关闭时不弹气泡、不点未读）。 */
  showSystemBay: true
})

let started = false
let readyPromise: Promise<void> | null = null
let unlisteners: Array<() => void> = []
let clockTimer: ReturnType<typeof setInterval> | null = null

function applySnapshot(snapshot: NotificationsSnapshot): void {
  systemBay.notifications = snapshot
  systemBay.unread = unreadAfterSnapshot(systemBay.unread, snapshot.items.length, state.ui.panel === 'tray')
}

function applyIme(status: ImeStatus | null): void {
  if (!status) return
  systemBay.ime = status
}

function handleToast(item: NotificationItem): void {
  if (state.ui.showSystemBay === false) return
  systemBay.lastToast = item
  systemBay.toastSeq += 1
  systemBay.unread = unreadAfterToast(state.ui.panel === 'tray')
  if (systemBay.unread) systemBay.bellPulse += 1
}

function tickClock(): void {
  const now = new Date()
  const nextClock = formatBayClock(now)
  if (nextClock !== systemBay.clockText) systemBay.clockText = nextClock
  const nextDate = formatBayDate(now)
  if (nextDate !== systemBay.clockDate) systemBay.clockDate = nextDate
}

let panelWatcherStarted = false
function startPanelWatcher(): void {
  if (panelWatcherStarted) return
  panelWatcherStarted = true
  watch(
    () => state.ui.panel,
    (panel) => {
      if (panel === 'tray') systemBay.unread = false
    }
  )
  watch(
    () => state.ui.showSystemBay,
    (enabled) => {
      systemBay.showSystemBay = enabled !== false
    },
    { immediate: true }
  )
}

/**
 * 初始化系统舱状态（幂等；可在 bar / pop / notice 各窗口内分别调用）。
 * 返回的 Promise 在所有实时事件监听（含 `notification-toast`）真正注册完成、且初始快照拉取结束后才 resolve，
 * 调用方须先 `await ensureSystemBayReady()` 再调用 `takePendingToast()`，杜绝事件订阅竞态漏弹。
 */
export function ensureSystemBayReady(): Promise<void> {
  startPanelWatcher()
  if (readyPromise) return readyPromise
  started = true
  tickClock()
  if (clockTimer === null && typeof window !== 'undefined') {
    clockTimer = setInterval(tickClock, 1000)
  }
  if (!isDesktop) {
    readyPromise = Promise.resolve()
    return readyPromise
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

/** 释放监听（仅测试 / 热重载使用）。 */
export function disposeSystemBay(): void {
  for (const off of unlisteners) {
    try {
      off()
    } catch {
      /* noop */
    }
  }
  unlisteners = []
  started = false
  readyPromise = null
}

export async function refreshTray(): Promise<void> {
  if (systemBay.trayLoading) return
  systemBay.trayLoading = true
  try {
    const list = await listTrayItems()
    systemBay.trayItems = list.items
    systemBay.trayCached = list.cached
    systemBay.trayAutoHideTaskbar = list.autoHideTaskbar
    systemBay.trayLoaded = true
  } finally {
    systemBay.trayLoading = false
  }
}

export async function refreshHiddenTray(force = false): Promise<void> {
  if (systemBay.hiddenLoading) return
  systemBay.hiddenLoading = true
  try {
    const list = await listHiddenTrayItems(force)
    systemBay.hiddenItems = list.items
    systemBay.hiddenCached = list.cached
    systemBay.hiddenAutoHideTaskbar = list.autoHideTaskbar
    systemBay.hiddenLoaded = true
  } finally {
    systemBay.hiddenLoading = false
  }
}

/** 展开 / 收起隐藏溢出区；展开时按需枚举（20 秒缓存，自动隐藏任务栏时不强行打开溢出区）。 */
export function toggleHiddenTray(): void {
  if (systemBay.hiddenOpen) {
    systemBay.hiddenOpen = false
    return
  }
  systemBay.hiddenOpen = true
  void refreshHiddenTray(false)
}

export async function invokeTray(id: string): Promise<void> {
  try {
    await invokeTrayItem(id)
  } catch {
    /* 静默：托盘项可能已退出 */
  }
}

export async function openTrayContextMenu(id: string): Promise<void> {
  try {
    await contextMenuTrayItem(id)
  } catch {
    /* 静默：托盘项可能已退出或任务栏已开启自动隐藏 */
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
  if (systemBay.ime.language === language) return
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
    systemBay.notifications = {
      ...systemBay.notifications,
      dnd: status.active,
      dndSupported: status.supported
    }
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
  systemBay.unread = false
}

/** 点击通知卡片：唤起对应应用并从 Hub 列表与 Windows 通知中心双端清除。 */
export async function openNotifyItem(id: number): Promise<void> {
  systemBay.notifications = {
    ...systemBay.notifications,
    items: removeNotificationById(systemBay.notifications.items, id)
  }
  try {
    await openNotification(id)
  } catch {
    /* noop */
  }
}

/** 单条清除（仅从 Windows 通知中心移除）。 */
export async function dismissNotifyItem(id: number): Promise<void> {
  systemBay.notifications = {
    ...systemBay.notifications,
    items: removeNotificationById(systemBay.notifications.items, id)
  }
  try {
    await dismissNotification(id)
  } catch {
    /* noop */
  }
}

/** 全部清除。 */
export async function clearAllNotifyItems(): Promise<void> {
  systemBay.notifications = { ...systemBay.notifications, items: [] }
  systemBay.unread = false
  try {
    await clearNotifications()
  } catch {
    /* noop */
  }
}
