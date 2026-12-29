/**
 * 桌面宿主（Tauri）受限 IPC 适配层（纯 Tauri 桌面端路径）。
 *
 * 设计约束：
 * - 所有命令名、参数结构、返回类型和事件名与 `src-tauri/` 后端严格 100% 对齐。
 * - 每个窗口是独立的 WebView，跨窗口共享的状态（当前打开哪个弹层、设置窗口是否打开等）
 *   由 Rust 持有，这里只做命令转发与事件监听。
 */
import { invoke as tauriInvoke } from '@tauri-apps/api/core'
import { emit as tauriEmit, listen as tauriListen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import type { AppConfig, MixerVisibility } from '@/lib/desktop/types'
import type { IslandShape } from '@/lib/islandShapes'
import type { IslandNavLayout } from '@/lib/islandNavLayouts'
import type { MotionMode } from '@/lib/motions'
import type { TelemetryStyle } from '@/features/island/telemetryReadout'
import type { DodgeContextPayload, DodgeStatePayload } from '@/features/island/cursorDodge'

/** 当前窗口标识（如 bar / pop / settings / translation / capture / quick-look-* 等）。 */
export let windowLabel: string =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)
    ? getCurrentWindow().label
    : 'bar'

/** 调用宿主命令。宿主返回 Err(String) 时抛出，错误文案可直接展示给用户。 */
export async function invokeHost<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return (await tauriInvoke<T>(command, args)) as T
}

/** 订阅宿主事件，返回取消订阅函数。组件卸载时必须调用，避免重复注册。 */
export async function listenHost<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  return tauriListen<T>(event, (e) => handler(e.payload))
}

/** 向同源多窗口广播轻量前端事件。 */
export async function emitHost<T>(event: string, payload: T): Promise<void> {
  await tauriEmit(event, payload)
}

import {
  defaultSoundPreferences,
  normalizeSoundPreferences,
  type SoundPreferences
} from '@/lib/cueSounds'

export { defaultSoundPreferences, type SoundPreferences }

export interface IslandAppearance {
  scale: number
  opacity: number
  tint: string
  preset: 'classic' | 'glass'
  motion: MotionMode
  avoidFullscreen: boolean
  keepCapsuleVisible: boolean
  autoCheckUpdates: boolean
  webgl: boolean
  hideFromCapture: boolean
  telemetryMode: 'off' | 'smart' | 'always'
  telemetryStyle: TelemetryStyle
  telemetryNet: boolean
  telemetryCpu: boolean
  telemetryGpu: boolean
  telemetryMemory: boolean
  telemetryPeripherals: boolean
  showAppNames: boolean
  /** 灵动岛置顶对比的 Orca 账号 ID（最多 2 个；为空时按默认顺序展示前 2 个） */
  orcaTrackedAccountIds: string[]
  /** 是否在通知分类的智能体页签顶部显示 Orca 双账号看板 */
  showOrcaAccounts: boolean
  /** 开启灵动岛日常生命感（侧翼液态分裂、原地微回执与底缘余光） */
  livingMotion: boolean
  /** 开启日常微粒动效总开关（默认关闭；开机汇聚动画由 startupSplash 独立控制） */
  particleEffects: boolean
  /** 开启开机启动粒子汇聚动画 */
  startupSplash: boolean
  /** 是否在收起态时钟前显示今日天气图标与温度 */
  showWeather: boolean
  /** 是否在收起态显示时钟 */
  showClock: boolean
  /** 手动指定的天气城市名（空串表示自动定位） */
  weatherCity: string
  /** 手动指定的天气纬度 */
  weatherLat: number | null
  /** 手动指定的天气经度 */
  weatherLon: number | null
}

export interface PeripheralBattery {
  id: string
  kind: 'keyboard' | 'mouse'
  name: string
  percent: number
  charging: boolean
  transport: 'logitech-hidpp' | 'vgn-24g' | 'bluetooth'
  stale: boolean
  updatedAtMs: number
}

export interface PeripheralBatterySnapshot {
  devices: PeripheralBattery[]
  checkedAtMs: number
}

export interface OrcaStatusSnapshot {
  enabled: boolean
  running: boolean
  workingCount: number
  blockedCount: number
  waitingCount: number
  /** 正在运行中的 Orca 子代理数量（可选，兼容旧版宿主快照） */
  subagentWorkingCount?: number
  phase: 'idle' | 'working' | 'waiting' | 'blocked'
  label: string
  tooltip: string
}

/** 单个 Orca 托管账号的用量与冷却配额快照 */
export interface OrcaAccountQuota {
  source: 'official' | 'local' | 'cooldown' | 'unknown'
  fiveHourPercent: number | null
  sevenDayPercent: number | null
  localFiveHourSteps: number
  localSevenDaySteps: number
  resetAtMs: number | null
  resetLabel: string
  rateLimited: boolean
  /** Antigravity 细分桶已用百分比（前端按 100 - usedPercent 展示剩余额度） */
  geminiFiveHourPercent?: number | null
  geminiWeeklyPercent?: number | null
  thirdPartyFiveHourPercent?: number | null
  thirdPartyWeeklyPercent?: number | null
  geminiFiveHourResetAtMs?: number | null
  geminiWeeklyResetAtMs?: number | null
  thirdPartyFiveHourResetAtMs?: number | null
  thirdPartyWeeklyResetAtMs?: number | null
  /** 官方 rateLimits 快照更新时间戳（毫秒） */
  updatedAtMs?: number | null
  /** Orca 单账号读取状态（ok / fetching / error / cooldown） */
  readingStatus?: string | null
  /** 单账号读取失败原因（仅在 readingStatus 为 error 时有值） */
  readingError?: string | null
  /** Orca 后台仍在读取该账号额度（当前可能为缓存值） */
  isFetching?: boolean
}

/** Orca 托管账号条目 */
export interface OrcaAccountItem {
  id: string
  email: string
  shortLabel: string
  authMethod: string
  active: boolean
  selected: boolean
  quota: OrcaAccountQuota
}

/** Orca 托管账号总览快照 */
export interface OrcaAccountsSnapshot {
  available: boolean
  accounts: OrcaAccountItem[]
  activeAccountId: string | null
  checkedAtMs: number
  error: string | null
}

/** Orca 会话关键状态脉冲提醒 */
export interface OrcaPulseNotice {
  id?: string
  projectName?: string
  workspaceName?: string
  worktreeSelector?: string | null
  statusLabel?: string
  oneLineSummary?: string
  fullDetails?: string
  sessionId: string
  phase: 'done' | 'waiting' | 'blocked'
  title: string
  summary: string
  tooltip: string
  timestampMs: number
}

/** 按需采集订阅信号，通知宿主仅在需要时开启对应采集器 */
export interface ProviderDemand {
  /** 前端单调递增序号，供 Rust 端丢弃乱序旧包 */
  seq?: number
  barVisible: boolean
  tucked: boolean
  expanded: boolean
  wantNet: boolean
  wantCpu: boolean
  wantGpu: boolean
  wantMemory: boolean
  wantPeripherals: boolean
  wantOrcaAccounts: boolean
  wantConnectivity?: boolean
}

export function defaultIslandAppearance(): IslandAppearance {
  return {
    scale: 100,
    opacity: 100,
    tint: '',
    preset: 'classic',
    motion: 'glide',
    avoidFullscreen: true,
    keepCapsuleVisible: false,
    autoCheckUpdates: false,
    webgl: true,
    hideFromCapture: false,
    telemetryMode: 'smart',
    telemetryStyle: 'bar',
    telemetryNet: true,
    telemetryCpu: true,
    telemetryGpu: true,
    telemetryMemory: true,
    telemetryPeripherals: true,
    showAppNames: true,
    orcaTrackedAccountIds: [],
    showOrcaAccounts: true,
    livingMotion: true,
    particleEffects: false,
    startupSplash: true,
    showWeather: true,
    showClock: true,
    weatherCity: '',
    weatherLat: null,
    weatherLon: null
  }
}

/** 宿主当前打开的弹层与设置窗口状态，由 Rust 持有并广播。 */
export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'notifications'
  | 'takeover'
  | 'apps'
  | 'clipboard'
  | 'translation'
  | 'system'
  | 'audio'
  | 'mail'
  | 'approvals'
  | 'pack'

export interface UiState {
  islandExpanded: boolean
  islandAnchor: string
  islandShape: IslandShape
  islandNavLayout: IslandNavLayout
  islandPage:
    | 'applications'
    | 'notifications'
    | 'clipboard'
    | 'translation'
    | 'files'
    | 'audio'
    | 'pack'
    | 'routing'
    | 'sticky'
    | 'expenses'
  islandHoverMs: number
  islandLeaveMs: number
  islandReducedMotion: boolean
  islandAppearance: IslandAppearance
  mixerVisibility: MixerVisibility
  islandCaptureError: string | null
  translationPending: number
  fullscreenSuppressed: boolean
  wechatEnabled: boolean
  wechatStatus: string
  wechatAttention: boolean
  wechatEvent: number
  panel:
    | 'notifications'
    | 'clipboard'
    | 'translation'
    | 'files'
    | 'audio'
    | 'pack'
    | 'routing'
    | 'sticky'
    | 'expenses'
    | 'category'
    | 'overflow'
    | null
  /** 是否启用 Windows 系统通知监听（默认开启） */
  enableSystemNotifications: boolean
  /** 是否启用智能体任务完成提醒（默认开启） */
  agentCompletionNotify: boolean
  /** 是否启用智能体提问/审批胶囊轻提示（默认开启） */
  agentQuestionNotify: boolean
  /** 跨窗共享的声音与多事件提示音偏好 */
  soundPreferences: SoundPreferences
  settingsOpen: boolean
  settingsRequest: [number, SettingsSection] | null
  paused: boolean
  /** 图标条当前分类；弹层窗口也按这个分类展示 */
  activeCategoryId: string
  /** 当前主题（单浅色收口为 light） */
  theme: string
  /** 持久化的登录自启用户意图（未显式设置时为 null/undefined） */
  launchAtLogin?: boolean | null
}

const EMPTY_UI: UiState = {
  islandExpanded: false,
  islandAnchor: 'center',
  islandShape: 'floating',
  islandNavLayout: 'dock',
  islandPage: 'applications',
  islandHoverMs: 320,
  islandLeaveMs: 450,
  islandReducedMotion: false,
  islandAppearance: defaultIslandAppearance(),
  mixerVisibility: { devices: {}, apps: {} },
  islandCaptureError: null,
  translationPending: 0,
  fullscreenSuppressed: false,
  wechatEnabled: false,
  wechatStatus: 'off',
  wechatAttention: false,
  wechatEvent: 0,
  panel: null,
  enableSystemNotifications: true,
  agentCompletionNotify: true,
  agentQuestionNotify: true,
  soundPreferences: defaultSoundPreferences(),
  settingsOpen: false,
  settingsRequest: null,
  paused: false,
  activeCategoryId: 'all',
  theme: 'light'
}

export async function readUiState(): Promise<UiState> {
  try {
    return await invokeHost<UiState>('ui_state')
  } catch {
    return { ...EMPTY_UI }
  }
}

/** 订阅宿主广播的界面状态（哪个弹层打开、设置是否打开、是否暂停）。 */
export async function onUiState(handler: (state: UiState) => void): Promise<() => void> {
  return listenHost<UiState>('ui-state', handler)
}

/** 打开/切换一个弹层窗口。同一个弹层再次点击时收起。 */
export async function requestPanel(panel: Exclude<UiState['panel'], null>): Promise<UiState | null> {
  return await invokeHost<UiState>('toggle_panel', { panel })
}

/** 收起当前弹层窗口。 */
export async function dismissPanel(): Promise<void> {
  await invokeHost('close_panel')
}

export async function requestSettings(section: SettingsSection = 'general'): Promise<void> {
  await invokeHost('open_settings', { section })
}

export async function dismissSettings(): Promise<void> {
  await invokeHost('close_settings')
}

export interface BarRegion {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

export async function resizeBar(width: number, height: number, regions?: BarRegion[]): Promise<void> {
  await invokeHost('set_bar_size', { width: Math.round(width), height: Math.round(height), regions })
}

export async function resizePop(width: number, height: number): Promise<void> {
  await invokeHost('set_pop_size', { width: Math.round(width), height: Math.round(height) })
}

export async function startBarDrag(): Promise<void> {
  await invokeHost('start_bar_drag')
}

export async function requestCategory(categoryId: string): Promise<void> {
  await invokeHost('set_category', { categoryId })
}

export async function requestTheme(theme: string): Promise<void> {
  await invokeHost('set_theme', { theme })
}

export async function requestMotion(motion: MotionMode): Promise<void> {
  await invokeHost('set_motion', { motion })
}

export async function requestIslandShape(shape: IslandShape): Promise<void> {
  await invokeHost('set_island_shape', { shape })
}

export async function requestIslandNavLayout(layout: IslandNavLayout): Promise<void> {
  await invokeHost('set_island_nav_layout', { layout })
}

export async function requestKeepCapsuleVisible(keepVisible: boolean): Promise<void> {
  await invokeHost('set_keep_capsule_visible', { keepVisible })
}

/** 窗口失焦时回调；返回取消订阅函数。 */
export function onWindowBlur(handler: () => void): () => void {
  let unlisten: (() => void) | null = null
  void getCurrentWindow()
    .onFocusChanged(({ payload: focused }) => {
      if (!focused) handler()
    })
    .then((fn) => {
      unlisten = fn
    })
  return () => unlisten?.()
}

/** 读取当前 Tauri 窗口的逻辑像素尺寸。 */
export async function currentWindowSize(): Promise<{ width: number; height: number }> {
  const size = await getCurrentWindow().innerSize()
  const scale = await getCurrentWindow().scaleFactor()
  return { width: size.width / scale, height: size.height / scale }
}

// ---------------------------------------------------------------- 应用

export async function onApplicationsChanged(
  handler: (config: AppConfig) => void
): Promise<() => void> {
  return listenHost<AppConfig>('applications-changed', handler)
}

export interface AppIconPayload {
  target: string
  dataUri: string | null
  error: string | null
}

export async function readAppIcons(targets: string[]): Promise<AppIconPayload[]> {
  if (targets.length === 0) return []
  try {
    return await invokeHost<AppIconPayload[]>('read_app_icons', { targets })
  } catch {
    return []
  }
}

export async function pickApplicationTarget(
  kind: 'file' | 'folder' = 'file'
): Promise<string | null> {
  return await invokeHost<string | null>('pick_application_target', { kind })
}

export interface ImportShortcutsResult {
  added: number
  skipped: number
  total: number
  config: AppConfig
}

export async function importDesktopShortcuts(
  categoryId?: string
): Promise<ImportShortcutsResult> {
  return await invokeHost<ImportShortcutsResult>('import_desktop_shortcuts', {
    categoryId: categoryId ?? null
  })
}

export async function revealApplicationTarget(target: string): Promise<void> {
  await invokeHost('reveal_application_target', { target })
}

export interface TargetDescription {
  kind: 'exe' | 'shortcut' | 'folder' | 'url' | 'other'
  exists: boolean
  suggestedName: string
}

export async function describeTarget(target: string): Promise<TargetDescription | null> {
  if (!target.trim()) return null
  try {
    return await invokeHost<TargetDescription>('describe_target', { target })
  } catch {
    return null
  }
}

/** 由宿主确认窗口身份，动态窗口不依赖页面初始化时的元数据快照。 */
export async function resolveWindowLabel(): Promise<void> {
  windowLabel = await invokeHost<string>('current_window_label')
}

// ---------------------------------------------------------------- Orca 账号看板与按需采集

export async function requestOrcaTrackedAccounts(
  accountIds: string[],
  showOrcaAccounts?: boolean
): Promise<UiState | null> {
  return await invokeHost<UiState>('set_orca_tracked_accounts', { accountIds, showOrcaAccounts })
}

export async function fetchOrcaAccountsSnapshot(): Promise<OrcaAccountsSnapshot | null> {
  return await invokeHost<OrcaAccountsSnapshot>('orca_accounts_snapshot')
}

export async function refreshOrcaAccounts(): Promise<OrcaAccountsSnapshot | null> {
  return await invokeHost<OrcaAccountsSnapshot>('refresh_orca_accounts')
}

export async function selectOrcaAccount(accountId: string): Promise<OrcaAccountsSnapshot | null> {
  return await invokeHost<OrcaAccountsSnapshot>('select_orca_account', { accountId })
}

export async function syncProviderDemand(demand: ProviderDemand): Promise<void> {
  try {
    await invokeHost<void>('sync_provider_demand', { demand })
  } catch {
    // 静默忽略按需采集同步异常，避免干扰界面交互
  }
}

export async function syncCursorDodgeContext(context: DodgeContextPayload): Promise<void> {
  try {
    await invokeHost<void>('sync_cursor_dodge_context', { context })
  } catch {
    // 静默忽略避让上下文同步异常
  }
}

export async function onCursorDodgeState(
  handler: (state: DodgeStatePayload) => void
): Promise<() => void> {
  return listenHost<DodgeStatePayload>('island-dodge-state', handler)
}

export async function activateOrcaWorktree(selector?: string | null): Promise<void> {
  await invokeHost('activate_orca_worktree', { selector: selector ?? null })
}

export async function copyIslandText(text: string): Promise<void> {
  await invokeHost('copy_island_text', { text })
}

// ───────────────────────────── Windows 系统通知与天气 ─────────────────────────────

export interface NotificationItem {
  id: number
  appId: string
  appName: string
  title: string
  body: string
  createdAt: number
}

export interface NotificationsSnapshot {
  access: 'allowed' | 'denied' | 'unspecified' | 'unavailable'
  source?: 'winrt' | 'wpndb' | 'none'
  dnd: boolean
  dndSupported: boolean
  items: NotificationItem[]
  /** 最近一次清除/清空未能同步移除 Windows 系统通知时的诚实提示 */
  lastSyncWarning?: string | null
}

export interface DndStatus {
  active: boolean
  supported: boolean
}

export interface WeatherSnapshot {
  available: boolean
  temperatureC: number | null
  weatherCode: number | null
  isDay: boolean
  cityName: string
  updatedAtMs: number
  stale: boolean
}

export interface WeatherCityCandidate {
  name: string
  admin1: string
  country: string
  latitude: number
  longitude: number
}

const EMPTY_NOTIFICATIONS: NotificationsSnapshot = {
  access: 'unspecified',
  dnd: false,
  dndSupported: false,
  items: []
}

export const EMPTY_WEATHER: WeatherSnapshot = {
  available: false,
  temperatureC: null,
  weatherCode: null,
  isDay: true,
  cityName: '',
  updatedAtMs: 0,
  stale: false
}

export async function getNotifications(): Promise<NotificationsSnapshot> {
  try {
    return await invokeHost<NotificationsSnapshot>('get_notifications')
  } catch {
    return { ...EMPTY_NOTIFICATIONS }
  }
}

export async function refreshNotifications(): Promise<NotificationsSnapshot> {
  try {
    return await invokeHost<NotificationsSnapshot>('refresh_notifications')
  } catch {
    return { ...EMPTY_NOTIFICATIONS }
  }
}

export async function getDndStatus(): Promise<DndStatus> {
  try {
    return await invokeHost<DndStatus>('get_dnd_status')
  } catch {
    return { active: false, supported: false }
  }
}

export async function openNotification(id: number): Promise<void> {
  await invokeHost('open_notification', { id })
}

export async function dismissNotification(id: number): Promise<NotificationsSnapshot> {
  return await invokeHost<NotificationsSnapshot>('dismiss_notification', { id })
}

export async function clearNotifications(): Promise<NotificationsSnapshot> {
  return await invokeHost<NotificationsSnapshot>('clear_notifications')
}

export async function requestNotificationAccess(): Promise<NotificationsSnapshot | null> {
  try {
    return await invokeHost<NotificationsSnapshot>('request_notification_access')
  } catch {
    return null
  }
}

export async function openNotificationSettings(): Promise<void> {
  await invokeHost('open_notification_settings')
}

export async function openDndSettings(): Promise<void> {
  await invokeHost('open_dnd_settings')
}

export async function requestEnableSystemNotifications(enabled: boolean): Promise<UiState> {
  return await invokeHost<UiState>('set_enable_system_notifications', { enabled })
}

export async function requestAgentNotifyPrefs(prefs: {
  completionNotify?: boolean
  questionNotify?: boolean
}): Promise<UiState> {
  return await invokeHost<UiState>('set_agent_notify_prefs', {
    completionNotify: prefs.completionNotify ?? null,
    questionNotify: prefs.questionNotify ?? null
  })
}

export async function requestSetSoundPreferences(prefs: SoundPreferences): Promise<UiState> {
  return await invokeHost<UiState>('set_sound_preferences', { prefs: normalizeSoundPreferences(prefs) })
}

// ───────────────────────────── 智能体动态流与通用窗口唤出 ─────────────────────────────

export interface AgentFeedItem {
  id: string
  source: 'Orca' | 'DSH' | 'Codex'
  kind: 'completion' | 'notice' | 'approval' | 'question'
  phase: 'done' | 'waiting' | 'blocked' | 'info'
  projectName: string
  workspaceName: string
  title: string
  summary: string
  details: string
  timestampMs: number
  unread: boolean
  worktreeSelector?: string | null
  pid?: number | null
  appHint?: string | null
}

export async function getAgentFeed(): Promise<AgentFeedItem[]> {
  try {
    return await invokeHost<AgentFeedItem[]>('get_agent_feed')
  } catch {
    return []
  }
}

export async function markAgentFeedRead(id: string): Promise<AgentFeedItem[]> {
  return await invokeHost<AgentFeedItem[]>('mark_agent_feed_read', { id })
}

export async function markAllAgentFeedRead(): Promise<AgentFeedItem[]> {
  return await invokeHost<AgentFeedItem[]>('mark_all_agent_feed_read')
}

export async function dismissAgentFeedItem(id: string): Promise<AgentFeedItem[]> {
  return await invokeHost<AgentFeedItem[]>('dismiss_agent_feed_item', { id })
}

export async function clearAgentFeed(): Promise<AgentFeedItem[]> {
  return await invokeHost<AgentFeedItem[]>('clear_agent_feed')
}

export async function onAgentFeedChanged(
  handler: (items: AgentFeedItem[]) => void
): Promise<() => void> {
  return listenHost<AgentFeedItem[]>('agent-feed-changed', handler)
}

export async function focusAgentWindow(params: {
  source: string
  worktreeSelector?: string | null
  projectName?: string | null
  pid?: number | null
  appHint?: string | null
}): Promise<void> {
  await invokeHost<void>('focus_agent_window', {
    source: params.source,
    worktreeSelector: params.worktreeSelector ?? null,
    projectName: params.projectName ?? null,
    pid: params.pid ?? null,
    appHint: params.appHint ?? null
  })
}

export async function onNotificationsChanged(
  handler: (snapshot: NotificationsSnapshot) => void
): Promise<() => void> {
  return listenHost<NotificationsSnapshot>('notifications-changed', handler)
}

export async function onNotificationToast(
  handler: (item: NotificationItem) => void
): Promise<() => void> {
  return listenHost<NotificationItem>('notification-toast', handler)
}

export async function getWeatherSnapshot(): Promise<WeatherSnapshot> {
  try {
    return await invokeHost<WeatherSnapshot>('get_weather_snapshot')
  } catch {
    return { ...EMPTY_WEATHER }
  }
}

export async function refreshWeather(): Promise<WeatherSnapshot> {
  try {
    return await invokeHost<WeatherSnapshot>('refresh_weather')
  } catch {
    return { ...EMPTY_WEATHER }
  }
}

export async function searchWeatherCities(query: string): Promise<WeatherCityCandidate[]> {
  if (!query.trim()) return []
  return await invokeHost<WeatherCityCandidate[]>('search_weather_cities', { query })
}

export async function onWeatherChanged(
  handler: (snapshot: WeatherSnapshot) => void
): Promise<() => void> {
  return listenHost<WeatherSnapshot>('island-weather', handler)
}

// ───────────────────────────── 无线连接（Wi-Fi / 蓝牙） ─────────────────────────────

export type ConnectivityAccessStatus =
  | 'allowed'
  | 'deniedByUser'
  | 'deniedBySystem'
  | 'unspecified'
  | 'unavailable'

export type ConnectivitySettingsKind = 'wifi' | 'bluetooth' | 'radios'

export interface WifiState {
  available: boolean
  enabled: boolean
  connected: boolean
  ssid: string | null
  signalQuality: number | null
  statusText: string
  locationRestricted: boolean
}

export interface BluetoothState {
  available: boolean
  enabled: boolean
  connectedDevices: string[]
  statusText: string
}

export interface ConnectivitySnapshot {
  wifi: WifiState
  bluetooth: BluetoothState
  accessStatus: ConnectivityAccessStatus
  updatedAtMs: number
}

export const EMPTY_CONNECTIVITY: ConnectivitySnapshot = {
  wifi: {
    available: false,
    enabled: false,
    connected: false,
    ssid: null,
    signalQuality: null,
    statusText: '读取中…',
    locationRestricted: false
  },
  bluetooth: {
    available: false,
    enabled: false,
    connectedDevices: [],
    statusText: '读取中…'
  },
  accessStatus: 'unspecified',
  updatedAtMs: 0
}

export async function getConnectivityState(): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('get_connectivity_state')
}

export async function setWifiEnabled(enabled: boolean): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('set_wifi_enabled', { enabled })
}

export async function setBluetoothEnabled(enabled: boolean): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('set_bluetooth_enabled', { enabled })
}

export interface WifiNetworkItem {
  ssid: string
  signalQuality: number
  connected: boolean
  secured: boolean
  known: boolean
  securityType: string
  profileName?: string
}

export interface BluetoothDeviceItem {
  id: string
  name: string
  category: 'audio' | 'keyboard' | 'mouse' | 'phone' | 'other' | string
  connected: boolean
  battery?: number
  transport: 'classic' | 'ble' | string
}

export async function openConnectivitySettings(kind: ConnectivitySettingsKind): Promise<void> {
  await invokeHost<void>('open_connectivity_settings', { kind })
}

export async function listWifiNetworks(rescan = true): Promise<WifiNetworkItem[]> {
  return await invokeHost<WifiNetworkItem[]>('list_wifi_networks', { rescan })
}

export async function connectWifiNetwork(
  ssid: string,
  options?: { password?: string; securityType?: string }
): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('connect_wifi_network', {
    ssid,
    password: options?.password ?? null,
    securityType: options?.securityType ?? null
  })
}

export async function disconnectWifiNetwork(): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('disconnect_wifi_network')
}

export async function listBluetoothDevices(): Promise<BluetoothDeviceItem[]> {
  return await invokeHost<BluetoothDeviceItem[]>('list_bluetooth_devices')
}

export async function connectBluetoothDevice(id: string): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('connect_bluetooth_device', { id })
}

export async function disconnectBluetoothDevice(id: string): Promise<ConnectivitySnapshot> {
  return await invokeHost<ConnectivitySnapshot>('disconnect_bluetooth_device', { id })
}

export async function onConnectivityState(
  handler: (snapshot: ConnectivitySnapshot) => void
): Promise<() => void> {
  return listenHost<ConnectivitySnapshot>('island-connectivity-state', handler)
}

// ───────────────────────────── 消费账单与记账管家 ─────────────────────────────

import type {
  ExpenseClassifyResult,
  ExpenseCsvExportResult,
  ExpenseSnapshot,
  ExpenseSubscriptionScanResult,
  ExpenseSyncResult,
  SubscriptionStatus
} from '@/features/expenses/types'

export interface ExpenseManualPayload {
  date: string
  time?: string | null
  merchant: string
  amountYuan?: number | null
  amountCents?: number | null
  currency?: string | null
  channel?: string | null
  category?: string | null
  note?: string | null
}

export async function expenseGetSnapshot(): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_get_snapshot')
}

export async function expenseSyncMail(options?: {
  autoClassify?: boolean
  forceRescan?: boolean
}): Promise<ExpenseSyncResult> {
  return await invokeHost<ExpenseSyncResult>('expense_sync_mail', {
    autoClassify: options?.autoClassify ?? false,
    forceRescan: options?.forceRescan ?? false
  })
}

export async function expenseClassifyAi(reclassifyUnlocked = false): Promise<ExpenseClassifyResult> {
  return await invokeHost<ExpenseClassifyResult>('expense_classify_ai', { reclassifyUnlocked })
}

export async function expenseUpdateCategory(
  id: string,
  category: string | null
): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_update_category', { id, category })
}

export async function expenseDeleteRecord(id: string): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_delete_record', { id })
}

export async function expenseAddManual(payload: ExpenseManualPayload): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_add_manual', {
    date: payload.date,
    time: payload.time ?? null,
    merchant: payload.merchant,
    amountYuan: payload.amountYuan ?? null,
    amountCents: payload.amountCents ?? null,
    currency: payload.currency ?? 'CNY',
    channel: payload.channel ?? null,
    category: payload.category ?? null,
    note: payload.note ?? null
  })
}

export async function expenseUpdateManual(
  id: string,
  payload: ExpenseManualPayload
): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_update_manual', {
    id,
    date: payload.date,
    time: payload.time ?? null,
    merchant: payload.merchant,
    amountYuan: payload.amountYuan ?? null,
    amountCents: payload.amountCents ?? null,
    currency: payload.currency ?? 'CNY',
    channel: payload.channel ?? null,
    category: payload.category ?? null,
    note: payload.note ?? null
  })
}

export async function expenseDeleteManual(id: string): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_delete_manual', { id })
}

export async function expenseSetMonthlyBudget(cents: number | null): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_set_monthly_budget', { cents })
}

export async function expenseScanSubscriptions(): Promise<ExpenseSubscriptionScanResult> {
  return await invokeHost<ExpenseSubscriptionScanResult>('expense_scan_subscriptions')
}

export async function expenseSetSubscriptionStatus(
  id: string,
  status: SubscriptionStatus
): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_set_subscription_status', { id, status })
}

export async function expenseExportCsv(options?: {
  scope?: 'all' | 'range' | 'default'
  dateFrom?: string | null
  dateTo?: string | null
  useDialog?: boolean
}): Promise<ExpenseCsvExportResult> {
  return await invokeHost<ExpenseCsvExportResult>('expense_export_csv', {
    scope: options?.scope ?? null,
    dateFrom: options?.dateFrom ?? null,
    dateTo: options?.dateTo ?? null,
    useDialog: options?.useDialog ?? true
  })
}

export async function expenseCalibrateFx(
  id: string,
  settledCnyCents: number | null
): Promise<ExpenseSnapshot> {
  return await invokeHost<ExpenseSnapshot>('expense_calibrate_fx', { id, settledCnyCents })
}

export async function onExpensesChanged(
  handler: (snapshot: ExpenseSnapshot) => void
): Promise<() => void> {
  return listenHost<ExpenseSnapshot>('expenses-changed', handler)
}

// ───────────────────────────── 系统接管（Takeover） ─────────────────────────────

export type AltTabStyle = 'spotlight' | 'coverflow'

export interface TakeoverConfig {
  notificationsExclusive: boolean
  winVClipboard: boolean
  islandHotkeys: boolean
  volumeKeys: boolean
  altTabSwitcher: boolean
  altTabStyle: AltTabStyle
}

export interface TakeoverState {
  config: TakeoverConfig
  anyEnabled: boolean
  allEnabled: boolean
  hookActive: boolean
  guardRunning: boolean
  notificationsSuppressed: boolean
  lastError: string | null
}

export interface TakeoverVolumeFeedbackPayload {
  volume: number
  muted: boolean
}

export interface TakeoverOpenSectionPayload {
  section: 'notifications' | 'audio'
}

export interface TakeoverHotkeyClipboardPayload {
  hwnd: number
}

export interface TakeoverAltTabStepPayload {
  reverse: boolean
}

export async function getTakeoverState(): Promise<TakeoverState> {
  return await invokeHost<TakeoverState>('get_takeover_state')
}

export async function setTakeoverConfig(config: TakeoverConfig): Promise<TakeoverState> {
  return await invokeHost<TakeoverState>('set_takeover_config', { config })
}

export async function enableAllTakeover(): Promise<TakeoverState> {
  return await invokeHost<TakeoverState>('enable_all_takeover')
}

export async function restoreAllTakeover(): Promise<TakeoverState> {
  return await invokeHost<TakeoverState>('restore_all_takeover')
}

export async function setTakeoverSwitcherActive(active: boolean): Promise<boolean> {
  return await invokeHost<boolean>('set_takeover_switcher_active', { active })
}

export async function setTakeoverSwitcherPinned(pinned: boolean): Promise<boolean> {
  return await invokeHost<boolean>('set_takeover_switcher_pinned', { pinned })
}

export interface ClipboardPopupActionRequest {
  kind: 'clip' | 'snippet' | 'text'
  id?: string
  text?: string
  snippetField?: string
}

export interface ClipboardPopupOpenedPayload {
  prevHwnd: number
  pinned: boolean
}

export async function openClipboardPopup(): Promise<void> {
  await invokeHost<void>('open_clipboard_popup')
}

export async function hideClipboardPopup(restoreFocus = true): Promise<void> {
  await invokeHost<void>('hide_clipboard_popup', { restoreFocus })
}

export async function setClipboardPopupPinned(pinned: boolean): Promise<boolean> {
  return await invokeHost<boolean>('set_clipboard_popup_pinned', { pinned })
}

export async function pasteClipboardPopupItem(request: ClipboardPopupActionRequest): Promise<void> {
  await invokeHost<void>('paste_clipboard_popup_item', { request })
}

export async function copyClipboardPopupItem(request: ClipboardPopupActionRequest): Promise<void> {
  await invokeHost<void>('copy_clipboard_popup_item', { request })
}

export async function onClipboardPopupOpened(
  handler: (payload: ClipboardPopupOpenedPayload) => void
): Promise<() => void> {
  return listenHost<ClipboardPopupOpenedPayload>('clipboard-popup-opened', handler)
}

export interface SwitchWindowItem {
  hwnd: number
  title: string
  appName: string
  exeName: string
  pid: number
  minimized: boolean
  iconDataUrl: string | null
  thumbnailDataUrl: string | null
}

export async function openImagePreview(source: 'clipboard' | 'shelf', id: string): Promise<void> {
  await invokeHost<void>('open_image_preview', { source, id })
}

export interface SwitchWindowListPayload {
  generation: number
  windows: SwitchWindowItem[]
  selectedIndex: number
  columns: number
  pinnedSearch: boolean
  style?: AltTabStyle
}

export interface SwitchWindowSelectionPayload {
  generation: number
  selectedIndex: number
}

export interface SwitchThumbnailPatchItem {
  hwnd: number
  thumbnailDataUrl: string | null
  iconDataUrl: string | null
}

export interface ThumbnailBatchPayload {
  generation: number
  items: SwitchThumbnailPatchItem[]
}

export interface SwitchWindowRemovedPayload {
  generation: number
  hwnd: number
  selectedIndex: number
}

export async function listSwitchWindows(withThumbnails = true): Promise<SwitchWindowListPayload> {
  return await invokeHost<SwitchWindowListPayload>('list_switch_windows', { withThumbnails })
}

export async function activateSwitchWindow(hwnd: number): Promise<void> {
  await invokeHost<void>('activate_switch_window', { hwnd })
}

export async function syncSwitchWindowSelection(generation: number, selectedIndex: number): Promise<void> {
  await invokeHost<void>('sync_switch_window_selection', { generation, selectedIndex })
}

export async function closeSwitchWindow(hwnd: number): Promise<void> {
  await invokeHost<void>('close_switch_window', { hwnd })
}

export async function cancelSwitchWindow(): Promise<void> {
  await invokeHost<void>('cancel_switch_window')
}

export async function onAltTabSessionOpen(
  handler: (payload: SwitchWindowListPayload) => void
): Promise<() => void> {
  return listenHost<SwitchWindowListPayload>('alttab-session-open', handler)
}

export async function onAltTabSelectionChanged(
  handler: (payload: SwitchWindowSelectionPayload) => void
): Promise<() => void> {
  return listenHost<SwitchWindowSelectionPayload>('alttab-selection-changed', handler)
}

export async function onAltTabThumbnailsBatch(
  handler: (payload: ThumbnailBatchPayload) => void
): Promise<() => void> {
  return listenHost<ThumbnailBatchPayload>('alttab-thumbnails-batch', handler)
}

export async function onAltTabWindowRemoved(
  handler: (payload: SwitchWindowRemovedPayload) => void
): Promise<() => void> {
  return listenHost<SwitchWindowRemovedPayload>('alttab-window-removed', handler)
}

export async function onAltTabFocusSearch(
  handler: (generation: number) => void
): Promise<() => void> {
  return listenHost<number>('alttab-focus-search', handler)
}

export async function onAltTabSessionClosed(handler: () => void): Promise<() => void> {
  return listenHost<void>('alttab-session-closed', handler)
}

export async function onTakeoverStateChanged(
  handler: (state: TakeoverState) => void
): Promise<() => void> {
  return listenHost<TakeoverState>('takeover-state-changed', handler)
}

export async function onTakeoverVolumeFeedback(
  handler: (payload: TakeoverVolumeFeedbackPayload) => void
): Promise<() => void> {
  return listenHost<TakeoverVolumeFeedbackPayload>('takeover-volume-feedback', handler)
}

export async function onTakeoverOpenIslandSection(
  handler: (payload: TakeoverOpenSectionPayload) => void
): Promise<() => void> {
  return listenHost<TakeoverOpenSectionPayload>('takeover-open-island-section', handler)
}

export async function onTakeoverNotificationReceived(
  handler: (item: NotificationItem) => void
): Promise<() => void> {
  return listenHost<NotificationItem>('takeover-notification-received', handler)
}

// ───────────────────────────── Gmail OAuth 443 API ─────────────────────────────

export * from './mailOAuth'
