/**
 * FlClash / Mihomo 代理出口可视化分流前端类型与浏览器预览数据。
 * 所有字段与 `src-tauri/src/flclash.rs` 序列化契约一一对应，绝不包含任何控制密钥。
 */

export type RouteOutletSpec =
  | { kind: 'direct' }
  | { kind: 'reject' }
  | { kind: 'default' }
  | { kind: 'profile_auto'; profileId: string; profileLabel: string }
  | { kind: 'profile_node'; profileId: string; profileLabel: string; nodeName: string }
  | { kind: 'legacy_group'; groupName: string }

export interface FlClashCatalogNode {
  name: string
  kernelName: string
  protocol: string
  alive?: boolean | null
  delayMs?: number | null
}

export interface FlClashProfileCatalogItem {
  profileId: string
  label: string
  prefix: string
  isActive: boolean
  extendType: string
  hasUniversalHook: boolean
  currentGroupName?: string | null
  selectedNode?: string | null
  lastUpdateDate?: number | null
  usedBytes: number
  totalBytes: number
  remainingBytes: number
  remainingPercent?: number | null
  expireTimestamp?: number | null
  totalNodes: number
  aliveNodes: number
  hasRemoteUrl?: boolean
  minDelayMs?: number | null
  severity: HealthSeverity
  issueCode: SubscriptionIssueCode
  reason: string
  muted?: boolean
  nodes: FlClashCatalogNode[]
}

export interface SlotAssignmentInfo {
  slotName: string
  outlet: RouteOutletSpec
  resolvedNode?: string | null
  displayNode?: string | null
  fallbackUsed: boolean
  fallbackReason?: string | null
  ruleCount: number
}

export interface RefreshPoolResult {
  profileCount: number
  nodeCount: number
  switchedSlots: number
  reloadedPool: boolean
  message: string
}

export interface ProfileDelayTestResult {
  profileId?: string | null
  testedCount: number
  aliveCount: number
  minDelayMs?: number | null
  message: string
}

export interface ProfileSubscriptionUpdateResult {
  profileId?: string | null
  updatedCount: number
  failedCount: number
  nodeCount: number
  reloadedPool: boolean
  message: string
}

export type SpeedtestRegionFilter = 'ALL' | 'HK' | 'TW' | 'SG' | 'JP' | 'US'

export type SpeedtestNodeStatus = 'pending' | 'testing' | 'ok' | 'timeout' | 'error'

export type SpeedtestPhase =
  | 'idle'
  | 'preparing'
  | 'latency_screening'
  | 'bandwidth_testing'
  | 'completed'
  | 'cancelled'
  | 'error'

export interface CrossSubSpeedtestOptions {
  regionFilter?: string | null
  excludeHighMultiplier?: boolean
  excludedProfileIds?: string[]
  maxCandidates?: number | null
  forceRefresh?: boolean
}

export interface SpeedtestNodeResult {
  profileId: string
  profileName: string
  nodeName: string
  kernelName: string
  protocol: string
  region?: string | null
  multiplier?: number | null
  latencyMs?: number | null
  speedBytesPerSec: number
  ttfbMs?: number | null
  downloadedBytes: number
  status: SpeedtestNodeStatus
  error?: string | null
}

export interface CrossSubSpeedtestProgress {
  runId: number
  phase: SpeedtestPhase
  totalScannedNodes: number
  screenedAliveNodes: number
  totalCandidates: number
  completedCandidates: number
  currentNode?: string | null
  channelMode?: string | null
  results: SpeedtestNodeResult[]
  fromCache: boolean
  updatedAtMs: number
  regionFilter?: string | null
  excludeHighMultiplier: boolean
  excludedProfileIds: string[]
  message?: string | null
}

export interface FlClashDomainRule {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN' | string
  extraDomains: string[]
  target: string
  outlet?: RouteOutletSpec | null
  enabled: boolean
}

export interface FlClashAppRule {
  id: string
  label: string
  processName: string
  target: string
  outlet?: RouteOutletSpec | null
  enabled: boolean
}

export type RoutingMode = 'single' | 'multi'

export type HealthSeverity = 'ok' | 'warning' | 'error'

export type SubscriptionIssueCode =
  | 'none'
  | 'exhausted'
  | 'low_traffic'
  | 'expired'
  | 'missing'
  | 'no_alive_nodes'
  | 'fetch_error'

export interface SubscriptionHealthItem {
  name: string
  exists: boolean
  isPrimary: boolean
  referencedRuleCount: number
  usedBytes: number
  totalBytes: number
  remainingBytes: number
  remainingPercent?: number | null
  expireTimestamp?: number | null
  totalNodes: number
  aliveNodes: number
  nowNode?: string | null
  nowAlive?: boolean | null
  severity: HealthSeverity
  issueCode: SubscriptionIssueCode
  reason: string
  muted?: boolean
}

export interface ProxyErrorRecord {
  id: number
  timestampMs: number
  source: 'proxy' | 'control' | string
  host: string
  target: string
  summary: string
}

export interface RoutingAlertItem {
  id: string
  severity: HealthSeverity
  code: string
  target?: string | null
  title: string
  detail: string
  affectedRules: number
  canMigrate: boolean
}

export interface RoutingHealthSnapshot {
  checkedAtMs: number
  connected: boolean
  overallSeverity: HealthSeverity
  hasSevereAlert: boolean
  alerts: RoutingAlertItem[]
  subscriptions: SubscriptionHealthItem[]
  recentErrors: ProxyErrorRecord[]
  recentErrorWindowCount: number
  requestErrorAlertActive: boolean
  controllerError?: string | null
}

export interface FlClashRoutingConfig {
  schemaVersion: number
  listenPort: number
  flclashDataDir?: string | null
  routingMode?: RoutingMode
  primaryGroup?: string | null
  defaultOutlet?: RouteOutletSpec | null
  slotBindings?: Record<string, string>
  mutedProfileIds?: string[]
  mutedTargets?: string[]
  domainRules: FlClashDomainRule[]
  appRules: FlClashAppRule[]
}

export interface SitePreset {
  id: string
  label: string
  primaryDomain: string
  extraDomains: string[]
}

export interface FlClashProxyGroup {
  name: string
  groupType: string
  now?: string | null
  isBuiltin: boolean
  isPreferred: boolean
  aliveNodes?: number
  totalNodes?: number
  nowAlive?: boolean | null
  isSelectableOutlet?: boolean
}

export interface FlClashActiveDomain {
  domain: string
  label: string
  connectionCount: number
  processes: string[]
  fromBrowser: boolean
  fromForeground: boolean
  currentTarget: string
  matchedRule: string
  configuredTarget?: string | null
  configuredOutlet?: RouteOutletSpec | null
  presetId?: string | null
  presetExtraCount: number
}

export interface FlClashAppDomainSummary {
  domain: string
  connectionCount: number
  currentTarget: string
  configuredTarget?: string | null
  configuredOutlet?: RouteOutletSpec | null
}

export interface FlClashActiveApp {
  processName: string
  connectionCount: number
  currentTarget: string
  matchedRule: string
  configuredTarget?: string | null
  configuredOutlet?: RouteOutletSpec | null
  isRecentForeground: boolean
  isBrowser: boolean
  domains: FlClashAppDomainSummary[]
}

export type DomainRuleTier = 'base' | 'p1' | 'p2' | 'p3' | 'exact'

export type DomainOverlapKind = 'prioritized' | 'conflict'

export interface DomainRuleOverlapInfo {
  ruleId: string
  kind: DomainOverlapKind
  domain: string
  relatedRuleIds: string[]
  relatedDomains: string[]
  tier: DomainRuleTier
}

export interface FlClashSnapshot {
  connected: boolean
  mihomoVersion?: string | null
  controller?: string | null
  activeProfileId?: string | null
  activeProfileLabel?: string | null
  activeProfileHasScript?: boolean
  scriptPath?: string | null
  scriptHasHook: boolean
  scriptHasUniversalHook?: boolean
  scriptHasTieredDomHook?: boolean
  universalPoolMounted?: boolean
  tieredDomMounted?: boolean
  hubConfigPath?: string | null
  backupExists: boolean
  hookMounted: boolean
  mountedProviderCount: number
  ruleServerRunning: boolean
  ruleServerPort: number
  ruleServerError?: string | null
  recentForegroundApp?: string | null
  proxyGroups: FlClashProxyGroup[]
  profiles?: FlClashProfileCatalogItem[]
  slotAssignments?: SlotAssignmentInfo[]
  slotCapacity?: number
  defaultResolvedNode?: string | null
  domainRuleOverlaps?: DomainRuleOverlapInfo[]
  /** 仅浏览器进程访问的有效非噪声网站列表。 */
  browserSites: FlClashActiveDomain[]
  /** 全部非浏览器进程按「一应用一行」聚合的活跃应用列表（含默认折叠的子域名摘要）。 */
  otherApps: FlClashActiveApp[]
  /** 向后兼容别名（等同 browserSites）。 */
  activeDomains: FlClashActiveDomain[]
  /** 全部活跃进程（含浏览器，供「应用规则 → 添加应用」一键点选）。 */
  activeApps: FlClashActiveApp[]
  config: FlClashRoutingConfig
  presets: SitePreset[]
  health?: RoutingHealthSnapshot
  error?: string | null
}

export interface HubConfigInfo {
  path: string
  yaml: string
}

export interface FlClashMutationResult {
  config: FlClashRoutingConfig
  reloadedProviders: string[]
  closedConnections: number
  needsFlclashReload: boolean
  message: string
}

export interface ScriptImportCorrection {
  original: string
  corrected: string
  reason: string
}

export interface ScriptImportPreview {
  scriptPath: string
  profileLabel?: string | null
  alreadyHooked: boolean
  backupExists: boolean
  domainRules: FlClashDomainRule[]
  appRules: FlClashAppRule[]
  corrections: ScriptImportCorrection[]
  rawRuleCount: number
}

export interface ScriptApplyResult {
  createdBackup: boolean
  importedDomainCount: number
  importedAppCount: number
  corrections: ScriptImportCorrection[]
  needsFlclashReload: boolean
  message: string
}

export interface FlClashTrafficOutletStat {
  target: string
  uploadBytes: number
  downloadBytes: number
  totalBytes: number
  sharePercent: number
  connectionCount: number
  topDomains: string[]
  topApps: string[]
}

export interface FlClashTrafficDomainStat {
  domain: string
  target: string
  matchedRule: string
  uploadBytes: number
  downloadBytes: number
  totalBytes: number
  connectionCount: number
  processes: string[]
}

export interface FlClashTrafficAppStat {
  processName: string
  target: string
  uploadBytes: number
  downloadBytes: number
  totalBytes: number
  connectionCount: number
  topDomains: string[]
}

export interface FlClashTrafficRuleStat {
  matchedRule: string
  target: string
  uploadBytes: number
  downloadBytes: number
  totalBytes: number
  connectionCount: number
}

export const HIGH_SPEED_DOWNLOAD_THRESHOLD_BPS = 2 * 1024 * 1024

export interface FlClashActiveDownloadApp {
  processName: string
  displayName: string
  downloadBytesPerSec: number
  uploadBytesPerSec: number
  exitTarget: string
  connectionCount: number
}

export interface FlClashActiveDownloadsSnapshot {
  thresholdBps: number
  totalDownloadBps: number
  totalUploadBps: number
  updatedAtMs: number
  apps: FlClashActiveDownloadApp[]
}

export interface FlClashTrafficSnapshot {
  schemaVersion: number
  recording: boolean
  bytesSupported: boolean
  startedAtMs?: number | null
  lastSampleAtMs?: number | null
  sampleCount: number
  totalUploadBytes: number
  totalDownloadBytes: number
  totalBytes: number
  totalConnections: number
  currentDownloadBps?: number
  currentUploadBps?: number
  activeDownloads?: FlClashActiveDownloadApp[]
  scopeNote: string
  outlets: FlClashTrafficOutletStat[]
  topDomains: FlClashTrafficDomainStat[]
  topApps: FlClashTrafficAppStat[]
  topRules: FlClashTrafficRuleStat[]
}

export interface FlClashTrafficReportExportResult {
  format: string
  markdown: string
  jsonText: string
  savedPath?: string | null
  copiedToClipboard: boolean
  message: string
}

export function formatTargetLabel(target: string): string {
  if (target === 'DIRECT') return '直连'
  if (target === 'REJECT') return '拒绝'
  return target
}

export function formatTrafficBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const kb = 1024
  const mb = kb * 1024
  const gb = mb * 1024
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)} GB`
  if (bytes >= mb) return `${(bytes / mb).toFixed(2)} MB`
  if (bytes >= kb) return `${(bytes / kb).toFixed(1)} KB`
  return `${Math.round(bytes)} B`
}

/** 环形图中心专用的紧凑流量格式（防止窄环心文字截断）。 */
export function formatCompactTrafficBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0B'
  const kb = 1024
  const mb = kb * 1024
  const gb = mb * 1024
  if (bytes >= gb) return `${(bytes / gb).toFixed(2)}G`
  if (bytes >= mb) return `${bytes >= 100 * mb ? (bytes / mb).toFixed(0) : (bytes / mb).toFixed(1)}M`
  if (bytes >= kb) return `${Math.round(bytes / kb)}K`
  return `${Math.round(bytes)}B`
}

/** 格式化下载速度（verbose: `14.6 MB/s`；compact: `14.6M/s`）。 */
export function formatDownloadSpeed(bps: number, compact = false): string {
  const safe = Number.isFinite(bps) && bps > 0 ? bps : 0
  const kb = safe / 1024
  if (kb < 1000) {
    const val = Math.round(kb)
    return compact ? `${val}K/s` : `${val} KB/s`
  }
  const mb = kb / 1024
  if (mb < 100) {
    return compact ? `${mb.toFixed(1)}M/s` : `${mb.toFixed(1)} MB/s`
  }
  if (mb < 1000) {
    const val = Math.round(mb)
    return compact ? `${val}M/s` : `${val} MB/s`
  }
  const gb = mb / 1024
  return compact ? `${gb.toFixed(1)}G/s` : `${gb.toFixed(1)} GB/s`
}

const FRIENDLY_APP_NAMES: Readonly<Record<string, string>> = {
  'chrome.exe': 'Chrome',
  'msedge.exe': 'Edge',
  'firefox.exe': 'Firefox',
  'brave.exe': 'Brave',
  'arc.exe': 'Arc',
  'opera.exe': 'Opera',
  'wechat.exe': '微信',
  'weixin.exe': '微信',
  'qq.exe': 'QQ',
  'tim.exe': 'TIM',
  'telegram.exe': 'Telegram',
  'discord.exe': 'Discord',
  'steam.exe': 'Steam',
  'steamwebhelper.exe': 'Steam',
  'epicgameslauncher.exe': 'Epic',
  'battle.net.exe': 'Battle.net',
  'code.exe': 'VS Code',
  'cursor.exe': 'Cursor',
  'windsurf.exe': 'Windsurf',
  'idea64.exe': 'IntelliJ',
  'pycharm64.exe': 'PyCharm',
  'webstorm64.exe': 'WebStorm',
  'clion64.exe': 'CLion',
  'goland64.exe': 'GoLand',
  'rider64.exe': 'Rider',
  'rustrover64.exe': 'RustRover',
  'thunder.exe': '迅雷',
  'xunlei.exe': '迅雷',
  'downloadsdkserver.exe': '迅雷',
  'baidunetdisk.exe': '百度网盘',
  'baidunetdiskhost.exe': '百度网盘',
  'aliyundrive.exe': '阿里云盘',
  'adrive.exe': '阿里云盘',
  'quarkclouddrive.exe': '夸克网盘',
  'idm.exe': 'IDM',
  'idman.exe': 'IDM',
  'aria2c.exe': 'Aria2',
  'motrix.exe': 'Motrix',
  'qbittorrent.exe': 'qBittorrent',
  'utorrent.exe': 'uTorrent',
  'ndm.exe': 'NDM',
  'neatdm.exe': 'NDM',
  'onedrive.exe': 'OneDrive',
  'dropbox.exe': 'Dropbox',
  'git.exe': 'Git',
  'git-remote-https.exe': 'Git',
  'node.exe': 'Node.js',
  'pnpm.exe': 'pnpm',
  'npm.exe': 'npm',
  'cargo.exe': 'Cargo',
  'rustup.exe': 'rustup',
  'python.exe': 'Python',
  'python3.exe': 'Python',
  'pip.exe': 'pip',
  'uv.exe': 'uv',
  'curl.exe': 'curl',
  'wget.exe': 'wget',
  'docker.exe': 'Docker',
  'com.docker.backend.exe': 'Docker',
  'bilibili.exe': '哔哩哔哩',
  'cloudmusic.exe': '网易云音乐',
  'qqmusic.exe': 'QQ音乐',
  'spotify.exe': 'Spotify',
  'obs64.exe': 'OBS',
  'orca.exe': 'Orca',
  'antigravity.exe': 'Antigravity'
}

/** 将进程路径/可执行文件名格式化为友好简称（与 Rust 后端保持一致）。 */
export function formatFriendlyAppName(raw: string): string {
  const parts = raw.trim().split(/[\\/]/)
  const clean = (parts[parts.length - 1] ?? '').trim()
  if (!clean) return '未知应用'
  const lower = clean.toLowerCase()
  const mapped = FRIENDLY_APP_NAMES[lower]
  if (mapped) return mapped
  if (lower.endsWith('.exe') && clean.length > 4) {
    return clean.slice(0, -4)
  }
  return clean
}
