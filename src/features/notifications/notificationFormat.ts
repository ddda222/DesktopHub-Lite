/**
 * Windows 系统通知纯逻辑格式化与状态判定工具（不依赖 React 与 Tauri，供阶段 3 通知分类与 Node 单测直接复用）。
 */
import type { NotificationItem, NotificationsSnapshot } from '@/lib/desktop/desktop'

/** 通知相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / M月D日。 */
export function formatRelativeTime(createdAt: number, now: number = Date.now()): string {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return ''
  const diff = Math.max(0, now - createdAt)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`
  if (diff < 2 * day) return '昨天'
  const d = new Date(createdAt)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/** 清洗通知正文：折叠空白、去掉修饰符并在中英文/数字交界处补齐半角空格。 */
export function sanitizePreview(text: string, maxLength = 240): string {
  const clean = (text ?? '')
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const spaced = clean
    .replace(/([\u4e00-\u9fa5])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fa5])/g, '$1 $2')
    .replace(/(\d{1,2})\s+月\s+(\d{1,2})\s+日/g, '$1月$2日')
    .replace(/(\d{1,2}月\d{1,2}日)\s+(\d{1,2}:\d{2})/g, '$1\u00A0$2')
  if (spaced.length <= maxLength) return spaced
  return `${spaced.slice(0, maxLength - 1)}…`
}

/** 规范化通知标题：绑定中圆点与前后字符，防止 `·` 孤零零悬停在行尾。 */
export function formatNotificationTitle(title: string): string {
  return (title ?? '')
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g, '')
    .replace(/\s*·\s*/g, '\u00A0·\u00A0')
    .trim()
}

export interface NoticeView {
  appName: string
  title: string
  body: string
}

/** 通知展示字段：标题为空时回落到应用名，应用名为空时回落「通知」。 */
export function resolveNoticeView(item: NotificationItem): NoticeView {
  const appName = (item.appName || '').trim() || '通知'
  const title = (item.title || '').trim() || appName
  const body = sanitizePreview(item.body || '')
  return { appName, title, body: body === title ? '' : body }
}

/** 是否展示「未开勿扰」极简提示。 */
export function shouldShowDndHint(snapshot: NotificationsSnapshot): boolean {
  return snapshot.access === 'allowed' && snapshot.dndSupported && !snapshot.dnd
}

/** 通知读取是否尚未授权（需要显示一行授权按钮）。 */
export function shouldRequestAccess(snapshot: NotificationsSnapshot): boolean {
  return snapshot.access === 'unspecified' || snapshot.access === 'denied'
}

/** 授权按钮极简标签。 */
export function accessButtonLabel(access: NotificationsSnapshot['access']): string {
  if (access === 'denied') return '重新授权读取通知'
  if (access === 'unspecified') return '允许读取系统通知'
  return ''
}

/** 新通知到达时是否点亮未读红点（通知分类打开期间不计未读）。 */
export function unreadAfterToast(panelIsNotifications: boolean): boolean {
  return !panelIsNotifications
}

/** 收到通知快照后的未读态：通知分类打开或列表清空即清除未读，其余保持。 */
export function unreadAfterSnapshot(
  previous: boolean,
  itemCount: number,
  panelIsNotifications: boolean
): boolean {
  if (panelIsNotifications) return false
  if (itemCount <= 0) return false
  return previous
}

/** 系统通知读取是否未获得 WinRT 授权（用于展示克制非遮挡顶部提示条）。 */
export function shouldShowAuthBanner(snapshot: NotificationsSnapshot): boolean {
  return snapshot.access !== 'allowed'
}

/** 设置页极简权限状态短标签。 */
export function formatSystemAuthStatus(snapshot: NotificationsSnapshot): string {
  if (snapshot.access === 'allowed') return '已授权'
  if (snapshot.source === 'wpndb') return '只读兜底'
  if (snapshot.access === 'unavailable') return '不可用'
  return '未授权'
}

export type NotificationsTab = 'system' | 'agent' | 'messages'

/** 打开「通知」分类时解析初始子页签：外部显式请求优先，其次若有待答提问自动优先智能体。 */
export function resolveInitialNotificationsTab(
  pendingPromptCount: number,
  requestedTab?: NotificationsTab | null
): NotificationsTab {
  if (requestedTab === 'system' || requestedTab === 'agent' || requestedTab === 'messages') {
    return requestedTab
  }
  return pendingPromptCount > 0 ? 'agent' : 'system'
}

/** 单条清除 / 打开后从本地列表乐观移除。 */
export function removeNotificationById(items: NotificationItem[], id: number): NotificationItem[] {
  return items.filter((item) => item.id !== id)
}
