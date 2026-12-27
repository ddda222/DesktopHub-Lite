/**
 * FlClash 分流面板内部共享类型、常量与空状态快照。
 *
 * 位于 routing 面板子模块的依赖底层（仅引用 ./types 与 ThemedSelect 类型），
 * 供 useFlClashRouting 与各视图子组件单向复用。
 */
import type { SelectOption } from '@/components/ThemedSelect'
import type { FlClashSnapshot, FlClashTrafficSnapshot, RouteOutletSpec } from './types'

export type RoutingTopTab = 'quick' | 'rules' | 'pools' | 'traffic'
export type QuickSection = 'sites' | 'apps'
export type RulesKind = 'domains' | 'apps'
export type TrafficDimension = 'outlets' | 'domains' | 'apps'

export interface RoutingFeedback {
  text: string
  tone: 'ok' | 'warn' | 'err'
}

export interface CascadePickerState {
  title: string
  current: RouteOutletSpec
  initialProfileId?: string | null
  allowDefault: boolean
  allowDirect: boolean
  allowReject: boolean
  onSelect: (outlet: RouteOutletSpec) => void
}

export interface DomainDraft {
  id: string
  label: string
  pattern: string
  matchType: 'DOMAIN-SUFFIX' | 'DOMAIN'
  extraText: string
  target: string
  outlet: RouteOutletSpec
  enabled: boolean
}

export interface AppDraft {
  id: string
  label: string
  processName: string
  target: string
  outlet: RouteOutletSpec
  enabled: boolean
}

export const MATCH_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: 'DOMAIN-SUFFIX', label: '域名后缀' },
  { value: 'DOMAIN', label: '精确域名' }
]

export const ROUTING_INPUT_CLS =
  'routing-input lg-glass-input w-full h-7 px-2 rounded-control text-ink text-xs placeholder:text-ink-3 transition-shadow'

export const EMPTY_SNAPSHOT: FlClashSnapshot = {
  connected: false,
  mihomoVersion: null,
  controller: null,
  activeProfileId: null,
  activeProfileLabel: null,
  activeProfileHasScript: false,
  scriptPath: null,
  scriptHasHook: false,
  scriptHasUniversalHook: false,
  universalPoolMounted: false,
  hubConfigPath: null,
  backupExists: false,
  hookMounted: false,
  mountedProviderCount: 0,
  ruleServerRunning: false,
  ruleServerPort: 0,
  ruleServerError: null,
  recentForegroundApp: null,
  proxyGroups: [],
  profiles: [],
  slotAssignments: [],
  slotCapacity: 16,
  defaultResolvedNode: null,
  browserSites: [],
  otherApps: [],
  activeDomains: [],
  activeApps: [],
  config: {
    schemaVersion: 1,
    listenPort: 0,
    flclashDataDir: null,
    routingMode: 'multi',
    primaryGroup: null,
    defaultOutlet: null,
    slotBindings: {},
    mutedProfileIds: [],
    mutedTargets: [],
    domainRules: [],
    appRules: []
  },
  presets: [],
  error: null
}

export const EMPTY_TRAFFIC: FlClashTrafficSnapshot = {
  schemaVersion: 1,
  recording: true,
  bytesSupported: false,
  startedAtMs: null,
  lastSampleAtMs: null,
  sampleCount: 0,
  totalUploadBytes: 0,
  totalDownloadBytes: 0,
  totalBytes: 0,
  totalConnections: 0,
  currentDownloadBps: 0,
  currentUploadBps: 0,
  activeDownloads: [],
  scopeNote: '仅统计经过 FlClash / Mihomo 代理引擎的连接，已脱敏',
  outlets: [],
  topDomains: [],
  topApps: [],
  topRules: []
}

export function isProfileIdLike(raw: string, profiles: FlClashSnapshot['profiles']): boolean {
  return Boolean(profiles?.some((p) => p.profileId === raw))
}
