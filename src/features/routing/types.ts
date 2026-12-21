/**
 * FlClash / Mihomo 代理出口可视化分流前端类型与浏览器预览数据。
 * 所有字段与 `src-tauri/src/flclash.rs` 序列化契约一一对应，绝不包含任何控制密钥。
 */

export interface FlClashDomainRule {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN' | string
  extraDomains: string[]
  target: string
  enabled: boolean
}

export interface FlClashAppRule {
  id: string
  label: string
  processName: string
  target: string
  enabled: boolean
}

export interface FlClashRoutingConfig {
  schemaVersion: number
  listenPort: number
  flclashDataDir?: string | null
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
  presetId?: string | null
  presetExtraCount: number
}

export interface FlClashAppDomainSummary {
  domain: string
  connectionCount: number
  currentTarget: string
}

export interface FlClashActiveApp {
  processName: string
  connectionCount: number
  currentTarget: string
  matchedRule: string
  configuredTarget?: string | null
  isRecentForeground: boolean
  isBrowser: boolean
  domains: FlClashAppDomainSummary[]
}

export interface FlClashSnapshot {
  connected: boolean
  mihomoVersion?: string | null
  controller?: string | null
  activeProfileLabel?: string | null
  scriptPath?: string | null
  scriptHasHook: boolean
  backupExists: boolean
  hookMounted: boolean
  mountedProviderCount: number
  ruleServerRunning: boolean
  ruleServerPort: number
  ruleServerError?: string | null
  recentForegroundApp?: string | null
  proxyGroups: FlClashProxyGroup[]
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
  error?: string | null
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
