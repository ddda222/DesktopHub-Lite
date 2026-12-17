/**
 * 桌面宿主（Tauri）与浏览器样稿之间的最小适配层。
 *
 * 设计约束（对应实施方案第 5 节）：
 * - 只在桌面运行时才真的调用宿主命令；在浏览器里打开时全部降级为无副作用，
 *   这样同一套界面代码既能做交互样稿，也能跑真实桌面窗口。
 * - 每个窗口是独立的 WebView，各自有独立的 JS 上下文。跨窗口共享的状态
 *   （当前打开哪个弹层、设置窗口是否打开）由 Rust 持有，这里只做转发。
 * - 不在这里拼接任意 Shell 或文件路径，命令名与实施方案保持一一对应。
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

/** 是否运行在 Tauri 桌面外壳里；false 表示浏览器里的交互样稿。 */
export const isDesktop: boolean =
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in (window as unknown as Record<string, unknown>)

/** 当前窗口标识：bar / pop / settings；浏览器样稿里是 browser。 */
export let windowLabel: string = isDesktop ? getCurrentWindow().label : 'browser'

/** 调用宿主命令。宿主返回 Err(String) 时抛出，错误文案已经可直接展示给用户。 */
export async function invokeHost<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  return (await tauriInvoke<T>(command, args)) as T
}

/** 订阅宿主事件，返回取消订阅函数。页面卸载时必须调用，避免重复注册。 */
export async function listenHost<T>(
  event: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isDesktop) return () => {}
  return tauriListen<T>(event, (e) => handler(e.payload))
}

/** 向同源多窗口广播轻量前端事件（仅桌面 Tauri 环境生效，浏览器预览下静默忽略）。 */
export async function emitHost<T>(event: string, payload: T): Promise<void> {
  if (!isDesktop) return
  await tauriEmit(event, payload)
}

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
  /** 是否在灵动岛胶囊中显示 Orca 双账号状态环 */
  showOrcaAccounts: boolean
  /** 开启灵动岛日常生命感（侧翼液态分裂、原地微回执与底缘余光） */
  livingMotion: boolean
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
  /** 动态条目唯一标识（可选，缺失时由前端按 sessionId + timestampMs 生成） */
  id?: string
  /** 所属项目名称 */
  projectName?: string
  /** 工作区名称 */
  workspaceName?: string
  /** 用于切回对应 Orca 工作树的选择器 */
  worktreeSelector?: string | null
  /** 分层展示的状态短标签（如：已完成 / 等待回答 / 已阻塞） */
  statusLabel?: string
  /** 清洗后的单行精炼摘要 */
  oneLineSummary?: string
  /** 完整任务结果详情正文 */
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
    livingMotion: true
  }
}

/** 宿主当前打开的弹层与设置窗口状态，由 Rust 持有并广播。 */
export type SettingsSection =
  | 'general'
  | 'appearance'
  | 'notifications'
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
  islandPage: 'applications' | 'clipboard' | 'translation' | 'files' | 'audio' | 'pack' | 'routing' | 'sticky'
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
    | 'clipboard'
    | 'translation'
    | 'files'
    | 'audio'
    | 'pack'
    | 'routing'
    | 'sticky'
    | 'category'
    | 'overflow'
    | 'tray'
    | null
  /** 方案 A 一体式系统舱总开关（默认开启） */
  showSystemBay: boolean
  settingsOpen: boolean
  settingsRequest: [number, SettingsSection] | null
  paused: boolean
  /** 图标条当前分类；弹层窗口也按这个分类展示 */
  activeCategoryId: string
  /** dark / light / system */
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
  showSystemBay: true,
  settingsOpen: false,
  settingsRequest: null,
  paused: false,
  activeCategoryId: 'all',
  theme: 'dark',
}

export async function readUiState(): Promise<UiState> {
  if (!isDesktop) return { ...EMPTY_UI }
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

/** 打开/切换一个弹层窗口。同一个弹层再次点击时收起；返回后端处理后的界面快照（可能因自动收起去重而未改变面板）。 */
export async function requestPanel(panel: Exclude<UiState['panel'], null>): Promise<UiState | null> {
  if (!isDesktop) return null
  return await invokeHost<UiState>('toggle_panel', { panel })
}

/** 收起当前弹层窗口。 */
export async function dismissPanel(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('close_panel')
}

export async function requestSettings(section: SettingsSection = 'general'): Promise<void> {
  if (!isDesktop) return
  await invokeHost('open_settings', { section })
}

export async function dismissSettings(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('close_settings')
}

/**
 * 图标条窗口按内容自适应尺寸：窗口等于图标条本身，透明区域才不会挡住桌面点击。
 * 只在 bar 窗口调用。
 */
export interface BarRegion {
  x: number
  y: number
  width: number
  height: number
  radius: number
}

export async function resizeBar(width: number, height: number, regions?: BarRegion[]): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_bar_size', { width: Math.round(width), height: Math.round(height), regions })
}

/**
 * 弹层窗口按内容自适应尺寸，并让 Rust 重新把它对齐到图标条上方。
 * 只在 pop 窗口调用。
 */
export async function resizePop(width: number, height: number): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_pop_size', { width: Math.round(width), height: Math.round(height) })
}

/** 让图标条窗口跟随鼠标移动（原生拖动，比 CSS 位移更稳）。 */
export async function startBarDrag(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('start_bar_drag')
}

/** 切换图标条分类（跨窗口状态，Rust 广播给弹层窗口）。 */
export async function requestCategory(categoryId: string): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_category', { categoryId })
}

/** 切换主题（跨窗口状态）。 */
export async function requestTheme(theme: string): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_theme', { theme })
}

/** 切换灵动岛独立动态效果（跨窗口状态）。 */
export async function requestMotion(motion: MotionMode): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_motion', { motion })
}

/** 切换灵动岛全局形态（悬浮胶囊 / 贴顶刘海 / 贴顶分层，跨窗口状态）。 */
export async function requestIslandShape(shape: IslandShape): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_island_shape', { shape })
}

/** 切换灵动岛顶栏导航形态（图标坞 / 双层均分 / 左侧竖轨，跨窗口状态）。 */
export async function requestIslandNavLayout(layout: IslandNavLayout): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_island_nav_layout', { layout })
}

/** 切换收起态胶囊常驻显示（跨窗口即时生效）。 */
export async function requestKeepCapsuleVisible(keepVisible: boolean): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_keep_capsule_visible', { keepVisible })
}

/** 窗口失焦时回调；返回取消订阅函数。浏览器里无操作。 */
export function onWindowBlur(handler: () => void): () => void {
  if (!isDesktop) return () => {}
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

/** 把窗口尺寸报给界面，便于界面在真实窗口里按像素布局（样稿里返回窗口尺寸）。 */
export async function currentWindowSize(): Promise<{ width: number; height: number }> {
  if (!isDesktop) return { width: window.innerWidth, height: window.innerHeight }
  const size = await getCurrentWindow().innerSize()
  const scale = await getCurrentWindow().scaleFactor()
  return { width: size.width / scale, height: size.height / scale }
}

// ---------------------------------------------------------------- 应用（阶段 2）

/** 应用配置变化事件：任意窗口改了应用列表，其它窗口据此重新拉取。 */
export async function onApplicationsChanged(
  handler: (config: AppConfig) => void
): Promise<() => void> {
  return listenHost<AppConfig>('applications-changed', handler)
}

/** 单个目标的图标读取结果。`dataUri` 为空时 `error` 说明原因。 */
export interface AppIconPayload {
  target: string
  dataUri: string | null
  error: string | null
}

/**
 * 批量读取目标图标（EXE / LNK / 目录）。读不到会带 error 回来，
 * 界面据此回退到首字母色块——不伪造图标。
 */
export async function readAppIcons(targets: string[]): Promise<AppIconPayload[]> {
  if (!isDesktop || targets.length === 0) return []
  try {
    return await invokeHost<AppIconPayload[]>('read_app_icons', { targets })
  } catch {
    return []
  }
}

/** 打开系统的文件 / 文件夹选择框；用户取消时返回 null。 */
export async function pickApplicationTarget(
  kind: 'file' | 'folder' = 'file'
): Promise<string | null> {
  if (!isDesktop) return null
  return await invokeHost<string | null>('pick_application_target', { kind })
}

/** 导入结果：新增 / 跳过 / 发现的快捷方式数量，以及导入后的完整配置。 */
export interface ImportShortcutsResult {
  added: number
  skipped: number
  total: number
  config: AppConfig
}

/** 从当前用户桌面与公共桌面导入快捷方式（只读这两个目录）。 */
export async function importDesktopShortcuts(
  categoryId?: string
): Promise<ImportShortcutsResult> {
  if (!isDesktop) {
    return { added: 0, skipped: 0, total: 0, config: { schemaVersion: 1, categories: [], apps: [] } }
  }
  return await invokeHost<ImportShortcutsResult>('import_desktop_shortcuts', {
    categoryId: categoryId ?? null,
  })
}

/** 在资源管理器里定位目标，便于用户确认路径是否还有效。 */
export async function revealApplicationTarget(target: string): Promise<void> {
  if (!isDesktop) return
  await invokeHost('reveal_application_target', { target })
}

/** 目标信息：类型、是否存在、可用的默认名称。 */
export interface TargetDescription {
  kind: 'exe' | 'shortcut' | 'folder' | 'url' | 'other'
  exists: boolean
  suggestedName: string
}

export async function describeTarget(target: string): Promise<TargetDescription | null> {
  if (!isDesktop || !target.trim()) return null
  try {
    return await invokeHost<TargetDescription>('describe_target', { target })
  } catch {
    return null
  }
}

/** 由宿主确认窗口身份，动态窗口不依赖页面初始化时的元数据快照。 */
export async function resolveWindowLabel(): Promise<void> {
  if (isDesktop) windowLabel = await invokeHost<string>("current_window_label")
}

// ---------------------------------------------------------------- Orca 账号看板与按需采集

/** 设置灵动岛置顶对比的 Orca 账号列表与显示开关（跨窗口即时同步）。 */
export async function requestOrcaTrackedAccounts(
  accountIds: string[],
  showOrcaAccounts?: boolean
): Promise<UiState | null> {
  if (!isDesktop) return null
  return await invokeHost<UiState>('set_orca_tracked_accounts', { accountIds, showOrcaAccounts })
}

/** 读取当前缓存的 Orca 托管账号快照。 */
export async function fetchOrcaAccountsSnapshot(): Promise<OrcaAccountsSnapshot | null> {
  if (!isDesktop) return null
  return await invokeHost<OrcaAccountsSnapshot>('orca_accounts_snapshot')
}

/** 主动通过本地 Orca CLI 无头通道刷新账号列表与用量。 */
export async function refreshOrcaAccounts(): Promise<OrcaAccountsSnapshot | null> {
  if (!isDesktop) return null
  return await invokeHost<OrcaAccountsSnapshot>('refresh_orca_accounts')
}

/** 切换当前激活的 Orca 托管账号。 */
export async function selectOrcaAccount(accountId: string): Promise<OrcaAccountsSnapshot | null> {
  if (!isDesktop) return null
  return await invokeHost<OrcaAccountsSnapshot>('select_orca_account', { accountId })
}

/** 向宿主同步前端当前可见状态与指标订阅需求（失败静默忽略）。 */
export async function syncProviderDemand(demand: ProviderDemand): Promise<void> {
  if (!isDesktop) return
  try {
    await invokeHost<void>('sync_provider_demand', { demand })
  } catch {
    // 静默忽略按需采集同步异常，避免干扰界面交互
  }
}

/** 向宿主同步灵动岛光标避让上下文（逻辑像素基准矩形与启用门控）；失败静默忽略避免干扰界面。 */
export async function syncCursorDodgeContext(context: DodgeContextPayload): Promise<void> {
  if (!isDesktop) return
  try {
    await invokeHost<void>('sync_cursor_dodge_context', { context })
  } catch {
    // 静默忽略避让上下文同步异常
  }
}

/** 订阅宿主广播的灵动岛光标避让状态（SlideAway / Passthrough / BottomHoverAllowed / Idle）。 */
export async function onCursorDodgeState(
  handler: (state: DodgeStatePayload) => void
): Promise<() => void> {
  return listenHost<DodgeStatePayload>('island-dodge-state', handler)
}

/** 激活并切至指定的 Orca 工作树项目；浏览器预览模式下安全降级无副作用。 */
export async function activateOrcaWorktree(selector?: string | null): Promise<void> {
  if (!isDesktop) return
  await invokeHost('activate_orca_worktree', { selector: selector ?? null })
}

/** 复制灵动岛内文本到系统剪贴板；桌面端走宿主通道，浏览器端安全降级调用 Clipboard API。 */
export async function copyIslandText(text: string): Promise<void> {
  if (isDesktop) {
    await invokeHost('copy_island_text', { text })
    return
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      // 浏览器预览未授予剪贴板权限时静默降级，避免抛出未捕获异常
    }
  }
}


// ───────────────────────────── 一体式系统舱 / 托盘 / 通知 / 输入法 ─────────────────────────────

export interface TrayItem {
  id: string
  name: string
  icon: string
  kind: 'app' | 'system'
  hidden: boolean
  tooltip: string
}

export interface TrayList {
  items: TrayItem[]
  cached: boolean
  autoHideTaskbar: boolean
}

export interface ImeStatus {
  zh: boolean
  language: 'zh' | 'en'
}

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
  dnd: boolean
  dndSupported: boolean
  items: NotificationItem[]
}

export interface DndStatus {
  active: boolean
  supported: boolean
}

const EMPTY_TRAY: TrayList = { items: [], cached: false, autoHideTaskbar: false }
const EMPTY_IME: ImeStatus = { zh: true, language: 'zh' }
const EMPTY_NOTIFICATIONS: NotificationsSnapshot = {
  access: 'unspecified',
  dnd: false,
  dndSupported: false,
  items: []
}

/** 切换一体式系统舱总开关；返回最新 UiState。 */
export async function requestShowSystemBay(enabled: boolean): Promise<UiState | null> {
  if (!isDesktop) return null
  return invokeHost<UiState>('set_show_system_bay', { enabled })
}

/** 设置弹层锚点与展开方向（托盘抽屉用 align "end" + placement "below"）。 */
export async function setPopAnchor(
  align?: 'left' | 'center' | 'right' | 'end' | null,
  placement?: 'auto' | 'above' | 'below' | null
): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_pop_anchor', { align: align ?? null, placement: placement ?? null })
}

export async function listTrayItems(): Promise<TrayList> {
  if (!isDesktop) return { ...EMPTY_TRAY }
  try {
    return await invokeHost<TrayList>('list_tray_items')
  } catch {
    return { ...EMPTY_TRAY }
  }
}

export async function listHiddenTrayItems(force = false): Promise<TrayList> {
  if (!isDesktop) return { ...EMPTY_TRAY }
  try {
    return await invokeHost<TrayList>('list_hidden_tray_items', { force })
  } catch {
    return { ...EMPTY_TRAY }
  }
}

export async function invokeTrayItem(id: string): Promise<void> {
  if (!isDesktop) return
  await invokeHost('invoke_tray_item', { id })
}

export async function contextMenuTrayItem(id: string): Promise<void> {
  if (!isDesktop) return
  await invokeHost('context_menu_tray_item', { id })
}

export async function getImeStatus(): Promise<ImeStatus> {
  if (!isDesktop) return { ...EMPTY_IME }
  try {
    return await invokeHost<ImeStatus>('get_ime_status')
  } catch {
    return { ...EMPTY_IME }
  }
}

export async function setImeMode(language: 'zh' | 'en'): Promise<ImeStatus | null> {
  if (!isDesktop) return null
  try {
    return await invokeHost<ImeStatus>('set_ime_mode', { language })
  } catch {
    return null
  }
}

export async function toggleIme(): Promise<ImeStatus | null> {
  if (!isDesktop) return null
  try {
    return await invokeHost<ImeStatus>('toggle_ime')
  } catch {
    return null
  }
}

export async function onImeChanged(handler: (status: ImeStatus) => void): Promise<() => void> {
  return listenHost<ImeStatus>('ime-changed', handler)
}

export async function getNotifications(): Promise<NotificationsSnapshot> {
  if (!isDesktop) return { ...EMPTY_NOTIFICATIONS }
  try {
    return await invokeHost<NotificationsSnapshot>('get_notifications')
  } catch {
    return { ...EMPTY_NOTIFICATIONS }
  }
}

export async function refreshNotifications(): Promise<NotificationsSnapshot> {
  if (!isDesktop) return { ...EMPTY_NOTIFICATIONS }
  try {
    return await invokeHost<NotificationsSnapshot>('refresh_notifications')
  } catch {
    return { ...EMPTY_NOTIFICATIONS }
  }
}

export async function takePendingToast(): Promise<NotificationItem | null> {
  if (!isDesktop) return null
  try {
    return (await invokeHost<NotificationItem | null>('take_pending_toast')) ?? null
  } catch {
    return null
  }
}

export async function getDndStatus(): Promise<DndStatus> {
  if (!isDesktop) return { active: false, supported: false }
  try {
    return await invokeHost<DndStatus>('get_dnd_status')
  } catch {
    return { active: false, supported: false }
  }
}

export async function openNotification(id: number): Promise<void> {
  if (!isDesktop) return
  await invokeHost('open_notification', { id })
}

export async function dismissNotification(id: number): Promise<void> {
  if (!isDesktop) return
  await invokeHost('dismiss_notification', { id })
}

export async function clearNotifications(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('clear_notifications')
}

export async function requestNotificationAccess(): Promise<NotificationsSnapshot | null> {
  if (!isDesktop) return null
  try {
    return await invokeHost<NotificationsSnapshot>('request_notification_access')
  } catch {
    return null
  }
}

export async function openNotificationSettings(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('open_notification_settings')
}

export async function showNoticeBubble(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('show_notice_bubble')
}

export async function hideNoticeBubble(): Promise<void> {
  if (!isDesktop) return
  await invokeHost('hide_notice_bubble')
}

export async function setNoticeSize(width: number, height: number): Promise<void> {
  if (!isDesktop) return
  await invokeHost('set_notice_size', { width: Math.round(width), height: Math.round(height) })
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
