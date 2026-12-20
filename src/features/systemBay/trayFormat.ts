/**
 * 一体式系统舱 / 托盘抽屉 / 通知气泡的纯逻辑辅助函数（不依赖 Vue 与 Tauri，可被 Node 单测直接转译执行）。
 */
import type { NotificationItem, NotificationsSnapshot, TrayItem } from '@/lib/desktop/desktop'

/** 通知气泡自动收起时长（毫秒）。 */
export const NOTICE_AUTO_HIDE_MS = 4000
/** 鼠标移出气泡后的收起延时（毫秒）。 */
export const NOTICE_HOVER_HIDE_MS = 1500
/** 气泡淡出过渡时长（毫秒）。 */
export const NOTICE_LEAVE_MS = 200
/** 气泡尺寸约束（与 Rust 侧 set_notice_size 的钳制一致）。 */
export const NOTICE_MIN_WIDTH = 200
export const NOTICE_MAX_WIDTH = 1200
export const NOTICE_MIN_HEIGHT = 40
export const NOTICE_MAX_HEIGHT = 400

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const

function toDate(input: Date | number): Date {
  return input instanceof Date ? input : new Date(input)
}

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** 系统舱 / 抽屉大号时钟：24 小时制 HH:MM。 */
export function formatBayClock(input: Date | number): string {
  const d = toDate(input)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

/** 抽屉日期：M月D日 星期X。 */
export function formatBayDate(input: Date | number): string {
  const d = toDate(input)
  return `${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()] ?? ''}`
}

/** 通知相对时间：刚刚 / N分钟前 / N小时前 / 昨天 / M月D日。 */
export function formatRelativeTime(createdAt: number, now: number = Date.now()): string {
  if (!Number.isFinite(createdAt) || createdAt <= 0) return ''
  const diff = Math.max(0, now - createdAt)
  const minute = 60_000
  const hour = 60 * minute
  const day = 24 * hour
  if (diff < minute) return '刚刚'
  if (diff < hour) return `${Math.floor(diff / minute)}分钟前`
  if (diff < day) return `${Math.floor(diff / hour)}小时前`
  if (diff < 2 * day) return '昨天'
  const d = new Date(createdAt)
  return `${d.getMonth() + 1}月${d.getDate()}日`
}

/** 托盘图标缺失时的首字兜底：中文取首字，西文取前两位字母大写。 */
export function formatTrayGlyph(name: string): string {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return '?'
  const first = Array.from(trimmed)[0] ?? '?'
  if (/[A-Za-z0-9]/.test(first)) {
    const letters = trimmed.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase()
    return letters || first.toUpperCase()
  }
  return first
}

/** 清洗通知正文：折叠空白、去掉首尾空行，并在中英文/数字交界处补齐半角空格（保护邮箱与链接内部）。 */
export function sanitizePreview(text: string, maxLength = 240): string {
  // 剔除所有 Unicode 组合修饰符（含组合下划线/删除线等），防止部分通知正文末尾出现异常下划线
  const clean = (text ?? '')
    .replace(/[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const spaced = clean
    .replace(/([\u4e00-\u9fa5])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fa5])/g, '$1 $2')
    // 保持中文日期（如「1月1日」）紧凑，不强行插空格
    .replace(/(\d{1,2})\s+月\s+(\d{1,2})\s+日/g, '$1月$2日')
    // 日期与 HH:MM 之间使用不换行空格，避免时间信息被拆到两行
    .replace(/(\d{1,2}月\d{1,2}日)\s+(\d{1,2}:\d{2})/g, '$1\u00A0$2')
  if (spaced.length <= maxLength) return spaced
  return `${spaced.slice(0, maxLength - 1)}…`
}

/** 规范化通知标题：绑定中圆点与前后字符，防止 `·` 孤零零悬停在行尾。 */
export function formatTrayTitle(title: string): string {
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

/** 通知气泡展示字段：标题为空时回落到应用名，应用名为空时回落「通知」。 */
export function resolveNoticeView(item: NotificationItem): NoticeView {
  const appName = (item.appName || '').trim() || '通知'
  const title = (item.title || '').trim() || appName
  const body = sanitizePreview(item.body || '')
  return { appName, title, body: body === title ? '' : body }
}

/** 与 Rust 侧一致的窗口尺寸钳制，供气泡测量后上报。 */
export function clampNoticeSize(width: number, height: number): { width: number; height: number } {
  const w = Number.isFinite(width) ? Math.ceil(width) : NOTICE_MIN_WIDTH
  const h = Number.isFinite(height) ? Math.ceil(height) : NOTICE_MIN_HEIGHT
  return {
    width: Math.min(NOTICE_MAX_WIDTH, Math.max(NOTICE_MIN_WIDTH, w)),
    height: Math.min(NOTICE_MAX_HEIGHT, Math.max(NOTICE_MIN_HEIGHT, h))
  }
}

/** 托盘抽屉右侧固定标题行显示的名称：键盘焦点优先于悬停。 */
export function resolveTrayCaption(focusedName: string, hoveredName: string): string {
  return (focusedName || hoveredName || '').trim()
}

/** 是否展示「未开勿扰」极简提示。 */
export function shouldShowDndHint(snapshot: NotificationsSnapshot): boolean {
  return snapshot.access === 'allowed' && snapshot.dndSupported && !snapshot.dnd
}

/** 通知读取是否尚未授权（需要显示一行授权按钮）。 */
export function shouldRequestAccess(snapshot: NotificationsSnapshot): boolean {
  return snapshot.access === 'unspecified' || snapshot.access === 'denied'
}

/** 授权行极简标签。 */
export function accessButtonLabel(access: NotificationsSnapshot['access']): string {
  if (access === 'denied') return '重新授权读取通知'
  if (access === 'unspecified') return '允许读取系统通知'
  return ''
}

/** 新通知到达时是否点亮未读红点（抽屉打开期间不计未读）。 */
export function unreadAfterToast(panelIsTray: boolean): boolean {
  return !panelIsTray
}

/** 收到通知快照后未读态：抽屉打开或列表清空即清除未读，其余保持。 */
export function unreadAfterSnapshot(previous: boolean, itemCount: number, panelIsTray: boolean): boolean {
  if (panelIsTray) return false
  if (itemCount <= 0) return false
  return previous
}

/** 单条清除 / 打开后从本地列表乐观移除。 */
export function removeNotificationById(items: NotificationItem[], id: number): NotificationItem[] {
  return items.filter((item) => item.id !== id)
}

/** 隐藏溢出区展开但没有可枚举项时的极简提示是否显示。 */
export function hiddenEmptyHint(autoHideTaskbar: boolean, loaded: boolean, itemCount: number): boolean {
  return autoHideTaskbar && loaded && itemCount === 0
}

/** 托盘抽屉是否应只展示可见项（溢出区关闭或无隐藏项）。 */
export function visibleHiddenItems(hiddenOpen: boolean, items: TrayItem[]): TrayItem[] {
  return hiddenOpen ? items : []
}

/** 系统托盘项（网络/音量/蓝牙）的内置矢量图标名。 */
export function systemGlyphName(id: string): 'network' | 'volume' | 'bluetooth' | 'tray' {
  if (id === 'sys:network') return 'network'
  if (id === 'sys:volume') return 'volume'
  if (id === 'sys:bluetooth') return 'bluetooth'
  return 'tray'
}
