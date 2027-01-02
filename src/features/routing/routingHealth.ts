/**
 * 分流单/多订阅动态解析、订阅健康格式化与收起态告警跃迁冷却仲裁（纯函数，零 React/Tauri 依赖）。
 */
import type {
  DomainRuleOverlapInfo,
  DomainRuleTier,
  FlClashCatalogNode,
  FlClashDomainRule,
  FlClashProfileCatalogItem,
  FlClashProxyGroup,
  FlClashRoutingConfig,
  FlClashSnapshot,
  HealthSeverity,
  RouteOutletSpec,
  RoutingAlertItem,
  RoutingHealthSnapshot,
  SubscriptionHealthItem
} from './types'

export const CAPSULE_ALERT_COOLDOWN_MS = 300_000

export interface CapsuleRoutingAlertPayload {
  signature: string
  title: string
  subtitle: string
  severity: 'warning' | 'error'
}

/** 判断出口名是否属于系统内置非订阅出口。 */
export function isBuiltinOutletName(name: string): boolean {
  const upper = name.trim().toUpperCase()
  return upper === 'DIRECT' || upper === 'REJECT' || upper === 'GLOBAL'
}

/** 动态提取所有真实存在的非内置可选订阅组（自定义 Selector 优先）。 */
export function resolveSelectableSubscriptions(
  groups: readonly FlClashProxyGroup[]
): FlClashProxyGroup[] {
  const filtered = groups.filter((g) => {
    if (g.isBuiltin || isBuiltinOutletName(g.name)) return false
    if (g.isSelectableOutlet === false) return false
    return true
  })
  return [...filtered].sort((a, b) => {
    const aPref = a.isPreferred ? 1 : 0
    const bPref = b.isPreferred ? 1 : 0
    if (aPref !== bPref) return bPref - aPref
    const lenDiff = a.name.length - b.name.length
    if (lenDiff !== 0) return lenDiff
    return a.name.localeCompare(b.name)
  })
}

/** 构造订阅健康索引表。 */
export function buildSubscriptionHealthMap(
  health: RoutingHealthSnapshot | null | undefined
): Map<string, SubscriptionHealthItem> {
  const map = new Map<string, SubscriptionHealthItem>()
  if (!health) return map
  for (const item of health.subscriptions) {
    map.set(item.name, item)
  }
  return map
}

/** 解析当前生效的主订阅名（优先配置中存在的项，其次首个健康可选订阅）。 */
export function resolveEffectivePrimaryGroup(
  config: FlClashRoutingConfig,
  groups: readonly FlClashProxyGroup[],
  health?: RoutingHealthSnapshot | null
): string {
  const selectable = resolveSelectableSubscriptions(groups)
  const configured = (config.primaryGroup ?? '').trim()
  if (configured && selectable.some((g) => g.name === configured)) {
    return configured
  }
  const healthMap = buildSubscriptionHealthMap(health)
  const healthy = selectable.find((g) => {
    const h = healthMap.get(g.name)
    return !h || (h.exists && h.severity === 'ok')
  })
  return healthy?.name ?? selectable[0]?.name ?? configured
}

/**
 * 动态计算快捷出口按钮列表：
 * - 单订阅模式（或仅 1 个可用订阅）：简化为 `[主订阅, DIRECT]`；
 * - 多订阅模式：最多 2 个首选/健康订阅 + `DIRECT`（≤3 个）。
 */
export function resolveQuickTargets(
  config: FlClashRoutingConfig,
  groups: readonly FlClashProxyGroup[],
  health?: RoutingHealthSnapshot | null
): FlClashProxyGroup[] {
  const selectable = resolveSelectableSubscriptions(groups)
  const direct = groups.find((g) => g.name === 'DIRECT')
  const mode = config.routingMode === 'single' ? 'single' : 'multi'

  if (mode === 'single' || selectable.length <= 1) {
    const primaryName = resolveEffectivePrimaryGroup(config, groups, health)
    const primaryGroup =
      selectable.find((g) => g.name === primaryName) ?? selectable[0] ?? null
    const picked: FlClashProxyGroup[] = []
    if (primaryGroup) picked.push(primaryGroup)
    if (direct) picked.push(direct)
    if (picked.length === 0) {
      for (const g of groups) {
        if (picked.length >= 2) break
        if (g.name !== 'GLOBAL' && !picked.some((p) => p.name === g.name)) {
          picked.push(g)
        }
      }
    }
    return picked
  }

  const healthMap = buildSubscriptionHealthMap(health)
  const ordered = [...selectable].sort((a, b) => {
    const ha = healthMap.get(a.name)?.severity ?? 'ok'
    const hb = healthMap.get(b.name)?.severity ?? 'ok'
    const rank = (s: HealthSeverity) => (s === 'ok' ? 0 : s === 'warning' ? 1 : 2)
    return rank(ha) - rank(hb)
  })
  const picked = ordered.slice(0, 2)
  if (direct) picked.push(direct)
  if (picked.length < 3) {
    for (const g of groups) {
      if (picked.length >= 3) break
      if (g.name !== 'GLOBAL' && !picked.some((p) => p.name === g.name)) {
        picked.push(g)
      }
    }
  }
  return picked.slice(0, 3)
}

/** 格式化订阅剩余流量摘要（如 `已耗尽`、`剩 112.9 GB`）。 */
export function formatRemainingTraffic(item?: SubscriptionHealthItem | null): string {
  if (!item) return ''
  if (item.issueCode === 'missing') return '已失效'
  if (item.issueCode === 'exhausted') return '已耗尽'
  if (item.totalBytes > 0) {
    const rem = Math.max(0, item.remainingBytes)
    if (rem <= 0) return '已耗尽'
    const gb = rem / (1024 * 1024 * 1024)
    if (gb >= 1) return `剩 ${gb.toFixed(gb >= 100 ? 0 : 1)} GB`
    const mb = rem / (1024 * 1024)
    if (mb >= 1) return `剩 ${Math.round(mb)} MB`
    return `剩 ${Math.max(0, item.remainingPercent ?? 0).toFixed(1)}%`
  }
  if (item.totalNodes > 0) {
    return `${item.aliveNodes}/${item.totalNodes} 节点`
  }
  return ''
}

/** 格式化订阅到期状态（如 `已过期`、`今日到期`、`剩 3 天`）。 */
export function formatExpiryBadge(
  expireTimestamp?: number | null,
  nowSec = Math.floor(Date.now() / 1000)
): string {
  if (!expireTimestamp || !Number.isFinite(expireTimestamp) || expireTimestamp <= 0) {
    return ''
  }
  const diff = expireTimestamp - nowSec
  if (diff <= 0) return '已过期'
  const days = Math.ceil(diff / 86_400)
  if (days <= 1) return '今日到期'
  if (days <= 30) return `剩 ${days} 天`
  const dt = new Date(expireTimestamp * 1000)
  const y = dt.getFullYear()
  const m = String(dt.getMonth() + 1).padStart(2, '0')
  const d = String(dt.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 生成下拉选项中的订阅紧凑标签。 */
export function formatSubscriptionSelectLabel(
  group: FlClashProxyGroup,
  healthMap: Map<string, SubscriptionHealthItem>
): string {
  const h = healthMap.get(group.name)
  if (!h) return group.name
  if (h.issueCode === 'exhausted') return `${group.name} · 已耗尽`
  if (h.issueCode === 'expired') return `${group.name} · 已过期`
  if (h.issueCode === 'missing') return `${group.name} · 已失效`
  if (h.issueCode === 'no_alive_nodes') return `${group.name} · 无节点`
  if (h.issueCode === 'low_traffic' && h.remainingPercent != null) {
    return `${group.name} · 剩 ${h.remainingPercent.toFixed(1)}%`
  }
  const rem = formatRemainingTraffic(h)
  return rem && h.totalBytes > 0 ? `${group.name} · ${rem}` : group.name
}

/** 判断顶栏「分流」图标是否应亮起告警小红点。 */
export function hasRoutingAlertDot(health: RoutingHealthSnapshot | null | undefined): boolean {
  return Boolean(health?.hasSevereAlert)
}

/** 为一键迁移挑选最佳健康目标订阅。 */
export function pickBestHealthyMigrationTarget(
  groups: readonly FlClashProxyGroup[],
  health: RoutingHealthSnapshot | null | undefined,
  excludeTargets: readonly string[]
): string | null {
  const excluded = new Set(excludeTargets.map((t) => t.trim()))
  const healthMap = buildSubscriptionHealthMap(health)
  const candidates = resolveSelectableSubscriptions(groups).filter(
    (g) => !excluded.has(g.name)
  )
  if (!candidates.length) return null

  const sorted = [...candidates].sort((a, b) => {
    const ha = healthMap.get(a.name)
    const hb = healthMap.get(b.name)
    const score = (g: FlClashProxyGroup, h?: SubscriptionHealthItem) => {
      if (h?.severity === 'error' || h?.exists === false) return 0
      if (h?.isPrimary && h.severity === 'ok') return 4
      if (h?.severity === 'ok' || !h) return g.isPreferred ? 3 : 2
      return 1
    }
    const diff = score(b, hb) - score(a, ha)
    if (diff !== 0) return diff
    return (hb?.aliveNodes ?? b.aliveNodes ?? 0) - (ha?.aliveNodes ?? a.aliveNodes ?? 0)
  })
  const best = sorted[0]
  const bestHealth = healthMap.get(best.name)
  if (bestHealth?.severity === 'error') return null
  return best.name
}

/**
 * 收起态锁宽告警微回执仲裁（仅在严重异常跃迁且不在 5 分钟冷却期时触发一次）。
 */
export function evaluateCapsuleRoutingAlert(
  prevHealth: RoutingHealthSnapshot | null,
  nextHealth: RoutingHealthSnapshot | null,
  cooldownMap: Map<string, number>,
  nowMs: number,
  cooldownMs = CAPSULE_ALERT_COOLDOWN_MS
): CapsuleRoutingAlertPayload | null {
  if (!nextHealth || !nextHealth.hasSevereAlert) return null
  const prevIds = new Set(
    (prevHealth?.alerts ?? [])
      .filter((a) => a.severity === 'error')
      .map((a) => a.id)
  )
  const freshSevere = nextHealth.alerts.filter(
    (a) => a.severity === 'error' && !prevIds.has(a.id)
  )
  if (freshSevere.length === 0) return null

  const target = freshSevere[0]
  const signature = target.id
  const lastShown = cooldownMap.get(signature) ?? 0
  if (lastShown > 0 && nowMs - lastShown < cooldownMs) {
    return null
  }
  cooldownMap.set(signature, nowMs)

  let title = '分流异常'
  let subtitle = target.target ?? ''
  if (target.code === 'exhausted') {
    title = '订阅流量耗尽'
  } else if (target.code === 'expired') {
    title = '订阅已过期'
  } else if (target.code === 'missing') {
    title = '订阅已失效'
    if (target.affectedRules > 0 && target.target) {
      subtitle = `${target.target} · ${target.affectedRules}条`
    }
  } else if (target.code === 'no_alive_nodes') {
    title = '节点全部不可用'
  } else if (target.code === 'request_errors') {
    title = '代理请求报错'
    subtitle = `最近 ${Math.max(1, nextHealth.recentErrorWindowCount)} 次`
  } else if (target.code === 'fetch_error') {
    title = 'FlClash 未连接'
    subtitle = ''
  }

  return {
    signature,
    title,
    subtitle,
    severity: 'error'
  }
}

/** 格式化报错时间 `HH:mm:ss`。 */
export function formatErrorClock(timestampMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return '--:--:--'
  const dt = new Date(timestampMs)
  const hh = String(dt.getHours()).padStart(2, '0')
  const mm = String(dt.getMinutes()).padStart(2, '0')
  const ss = String(dt.getSeconds()).padStart(2, '0')
  return `${hh}:${mm}:${ss}`
}

export type OutletHealthKind = 'ok' | 'profile_missing' | 'node_missing' | 'profile_error'

/** 从规则（优先结构化 `outlet`，缺失时兼容旧 `target`）解析出口规格。 */
export function resolveRuleOutlet(rule: {
  outlet?: RouteOutletSpec | null
  target?: string | null
}): RouteOutletSpec {
  if (rule.outlet) return rule.outlet
  const t = (rule.target ?? '').trim()
  if (t.toUpperCase() === 'DIRECT') return { kind: 'direct' }
  if (t.toUpperCase() === 'REJECT') return { kind: 'reject' }
  if (!t || t === 'dhl_default' || t.toUpperCase() === 'DEFAULT') return { kind: 'default' }
  return { kind: 'legacy_group', groupName: t }
}

/** 构造供后端镜像存储使用的可读 `target` 字符串。 */
export function outletToTargetMirror(outlet: RouteOutletSpec): string {
  switch (outlet.kind) {
    case 'direct':
      return 'DIRECT'
    case 'reject':
      return 'REJECT'
    case 'default':
      return 'dhl_default'
    case 'profile_auto':
      return `${outlet.profileLabel || outlet.profileId} · 自动`
    case 'profile_node':
      return `${outlet.profileLabel || outlet.profileId} · ${outlet.nodeName}`
    case 'legacy_group':
      return outlet.groupName
  }
}

/** 判断两个结构化出口是否等价。 */
export function isSameOutlet(
  a?: RouteOutletSpec | null,
  b?: RouteOutletSpec | null
): boolean {
  if (!a || !b) return false
  if (a.kind !== b.kind) return false
  if (a.kind === 'profile_auto' && b.kind === 'profile_auto') {
    return a.profileId === b.profileId
  }
  if (a.kind === 'profile_node' && b.kind === 'profile_node') {
    return a.profileId === b.profileId && a.nodeName === b.nodeName
  }
  if (a.kind === 'legacy_group' && b.kind === 'legacy_group') {
    return a.groupName === b.groupName
  }
  return true
}

/** 语义配色归类（直连保留语义绿，拒绝保留语义红）。 */
export function outletToneKind(outlet: RouteOutletSpec): 'direct' | 'reject' | 'neutral' {
  if (outlet.kind === 'direct') return 'direct'
  if (outlet.kind === 'reject') return 'reject'
  return 'neutral'
}

/** 按 profiles 数组引用缓存 profileId -> 配置项 映射与节点名集合，把列表行 O(P+N) 线性查找降为 O(1)。 */
const profileLookupCache = new WeakMap<
  readonly FlClashProfileCatalogItem[],
  Map<string, FlClashProfileCatalogItem>
>()
const profileNodeNameSetCache = new WeakMap<FlClashProfileCatalogItem, Set<string>>()

function findProfileById(
  profiles: readonly FlClashProfileCatalogItem[],
  profileId: string
): FlClashProfileCatalogItem | undefined {
  if (profiles.length === 0) return undefined
  let map = profileLookupCache.get(profiles)
  if (!map) {
    map = new Map<string, FlClashProfileCatalogItem>()
    for (const p of profiles) map.set(p.profileId, p)
    profileLookupCache.set(profiles, map)
  }
  return map.get(profileId)
}

function hasProfileNode(profile: FlClashProfileCatalogItem, nodeName: string): boolean {
  let set = profileNodeNameSetCache.get(profile)
  if (!set) {
    set = new Set<string>()
    for (const n of profile.nodes) set.add(n.name)
    profileNodeNameSetCache.set(profile, set)
  }
  return set.has(nodeName)
}

/** 格式化完整出口标签（如 `直连`、`跟随默认`、`配置名 · 自动`、`配置名 · 节点名`）。 */
export function formatOutletLabel(
  outlet: RouteOutletSpec | null | undefined,
  profiles: readonly FlClashProfileCatalogItem[] = [],
  fallbackTarget?: string | null
): string {
  if (!outlet) {
    const fb = (fallbackTarget ?? '').trim()
    if (fb.toUpperCase() === 'DIRECT') return '直连'
    if (fb.toUpperCase() === 'REJECT') return '拒绝'
    if (fb === 'dhl_default' || fb.toUpperCase() === 'DEFAULT') return '默认'
    return fb || '默认'
  }
  switch (outlet.kind) {
    case 'direct':
      return '直连'
    case 'reject':
      return '拒绝'
    case 'default':
      return '跟随默认'
    case 'profile_auto': {
      const prof = findProfileById(profiles, outlet.profileId)
      const label = prof?.label || outlet.profileLabel || outlet.profileId
      return `${label} · 自动`
    }
    case 'profile_node': {
      const prof = findProfileById(profiles, outlet.profileId)
      const label = prof?.label || outlet.profileLabel || outlet.profileId
      return `${label} · ${outlet.nodeName}`
    }
    case 'legacy_group':
      return outlet.groupName
  }
}

/** 格式化药丸按钮用的紧凑出口文案。 */
export function formatOutletShortLabel(
  outlet: RouteOutletSpec | null | undefined,
  profiles: readonly FlClashProfileCatalogItem[] = [],
  fallbackTarget?: string | null
): string {
  const full = formatOutletLabel(outlet, profiles, fallbackTarget)
  if (full === '跟随默认') return '默认'
  return full
}

/** 按关键词（名称或协议）过滤指定配置下的节点列表。 */
export function filterProfileNodes(
  nodes: readonly FlClashCatalogNode[],
  query: string
): FlClashCatalogNode[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...nodes]
  return nodes.filter(
    (n) =>
      n.name.toLowerCase().includes(q) ||
      n.protocol.toLowerCase().includes(q)
  )
}

/** 判定某出口在当前全配置目录中的健康状态。 */
export function resolveOutletStatus(
  outlet: RouteOutletSpec | null | undefined,
  profiles: readonly FlClashProfileCatalogItem[]
): { kind: OutletHealthKind; label: string } {
  if (!outlet || profiles.length === 0) return { kind: 'ok', label: '' }
  if (outlet.kind === 'profile_auto' || outlet.kind === 'profile_node') {
    const prof = findProfileById(profiles, outlet.profileId)
    if (!prof) {
      return { kind: 'profile_missing', label: '配置已删' }
    }
    if (outlet.kind === 'profile_node') {
      if (!hasProfileNode(prof, outlet.nodeName)) {
        return { kind: 'node_missing', label: '节点下线' }
      }
    }
    if (prof.severity === 'error') {
      return { kind: 'profile_error', label: prof.reason || '异常' }
    }
  }
  return { kind: 'ok', label: '' }
}

/** 为迁移或默认回退挑选最佳健康配置出口。 */
export function pickBestHealthyOutlet(
  profiles: readonly FlClashProfileCatalogItem[],
  excludeProfileId?: string | null
): RouteOutletSpec | null {
  const excluded = (excludeProfileId ?? '').trim()
  const candidates = profiles.filter((p) => p.profileId !== excluded && p.totalNodes > 0)
  if (!candidates.length) return null
  const rank = (p: FlClashProfileCatalogItem) => {
    if (p.severity === 'ok') return p.isActive ? 4 : 3
    if (p.severity === 'warning') return 2
    return 0
  }
  const sorted = [...candidates].sort((a, b) => {
    const diff = rank(b) - rank(a)
    if (diff !== 0) return diff
    return b.aliveNodes - a.aliveNodes
  })
  const best = sorted[0]
  if (best.severity === 'error') return null
  return {
    kind: 'profile_auto',
    profileId: best.profileId,
    profileLabel: best.label
  }
}

/** 格式化配置卡片剩余流量文字。 */
export function formatProfileRemaining(profile: FlClashProfileCatalogItem): string {
  if (profile.issueCode === 'exhausted') return '已耗尽'
  if (profile.issueCode === 'expired') return '已过期'
  if (profile.totalBytes > 0) {
    const rem = Math.max(0, profile.remainingBytes)
    if (rem <= 0) return '已耗尽'
    const gb = rem / (1024 * 1024 * 1024)
    if (gb >= 1) return `剩 ${gb.toFixed(gb >= 100 ? 0 : 1)} GB`
    const mb = rem / (1024 * 1024)
    if (mb >= 1) return `剩 ${Math.round(mb)} MB`
    return `剩 ${Math.max(0, profile.remainingPercent ?? 0).toFixed(1)}%`
  }
  return `${profile.aliveNodes}/${profile.totalNodes} 节点`
}

/** 紧凑协议徽标文案。 */
export function formatProtocolTag(protocol: string): string {
  const p = protocol.trim().toLowerCase()
  if (!p) return ''
  if (p === 'hysteria2' || p === 'hy2') return 'HY2'
  if (p === 'shadowsocks') return 'SS'
  return p.toUpperCase()
}

export type RoutingStatusIssueKind =
  | 'disconnected'
  | 'unmanaged'
  | 'subscription'
  | 'request_error'

export interface RoutingStatusIssue {
  id: string
  kind: RoutingStatusIssueKind
  severity: 'warning' | 'error'
  shortLabel: string
  title: string
  detail: string
  target?: string | null
  alert?: RoutingAlertItem
}

export interface RoutingStatusPillSummary {
  severity: 'warning' | 'error'
  label: string
  count: number
  issues: RoutingStatusIssue[]
}

/** 判定告警目标是否命中免打扰列表（兼容 profileId / 显示名 / `[配置名] 节点名` 前缀）。 */
function isTargetMutedInConfig(
  target: string | null | undefined,
  config: FlClashRoutingConfig | null | undefined,
  profiles: readonly FlClashProfileCatalogItem[] = []
): boolean {
  const raw = (target ?? '').trim()
  if (!raw) return false
  const ids = (config?.mutedProfileIds ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
  const names = (config?.mutedTargets ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean)
  const lower = raw.toLowerCase()
  if (ids.includes(lower) || names.includes(lower)) return true
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']')
    if (end > 1) {
      const prefix = raw.slice(1, end).trim().toLowerCase()
      if (prefix && (ids.includes(prefix) || names.includes(prefix))) return true
    }
  }
  return profiles.some(
    (p) =>
      p.muted &&
      (p.profileId.toLowerCase() === lower || p.label.toLowerCase() === lower)
  )
}

/** 按提醒原因给出短标：流量或到期问题直接说明，其余才笼统称「订阅异常」。 */
function subscriptionAlertLabel(title: string): string {
  if (/过期|到期/.test(title)) return '订阅到期'
  if (/耗尽/.test(title)) return '流量耗尽'
  if (/流量|余量/.test(title)) return '流量不足'
  return '订阅异常'
}

/**
 * 将「未连 FlClash / 未接管 / 在用订阅异常 / 代理请求报错」合并为顶栏唯一的紧凑状态小标签。
 * - 全正常时返回 `null`（隐藏）；
 * - 1 项异常时返回对应紧凑短标（`未连 FlClash` / `未接管` / `订阅异常` / `请求报错`）；
 * - 多项异常时合并为 `N 项提醒`。
 */
export function summarizeRoutingStatusPill(
  snapshot: Pick<
    FlClashSnapshot,
    | 'connected'
    | 'hookMounted'
    | 'activeProfileHasScript'
    | 'activeProfileLabel'
    | 'universalPoolMounted'
    | 'scriptHasHook'
    | 'scriptHasUniversalHook'
    | 'scriptHasTieredDomHook'
    | 'tieredDomMounted'
    | 'config'
    | 'profiles'
  >,
  health: RoutingHealthSnapshot | null | undefined
): RoutingStatusPillSummary | null {
  const issues: RoutingStatusIssue[] = []
  const profiles = snapshot.profiles ?? []

  if (!snapshot.connected) {
    issues.push({
      id: 'disconnected',
      kind: 'disconnected',
      severity: 'error',
      shortLabel: '未连 FlClash',
      title: 'FlClash 未连接',
      detail: health?.controllerError || '请确认 FlClash 正在运行'
    })
  } else {
    const unmanaged =
      !snapshot.universalPoolMounted ||
      !snapshot.activeProfileHasScript ||
      !snapshot.hookMounted
    if (unmanaged) {
      const name = snapshot.activeProfileLabel?.trim() || '当前配置'
      const title = !snapshot.activeProfileHasScript
        ? `当前配置「${name}」未接管`
        : !snapshot.scriptHasUniversalHook
          ? `当前配置「${name}」待升级接管脚本`
          : `当前配置「${name}」待重载接管`
      issues.push({
        id: 'unmanaged',
        kind: 'unmanaged',
        severity: 'warning',
        shortLabel: '未接管',
        title,
        detail: '导入固定总控配置或绑定通用脚本后自动接管'
      })
    } else if (
      snapshot.scriptHasTieredDomHook === false ||
      snapshot.tieredDomMounted === false
    ) {
      const name = snapshot.activeProfileLabel?.trim() || '当前配置'
      const needsUpgrade = snapshot.scriptHasTieredDomHook === false
      issues.push({
        id: 'tiered-script-upgrade',
        kind: 'unmanaged',
        severity: 'warning',
        shortLabel: needsUpgrade ? '待升级' : '待重载',
        title: needsUpgrade
          ? `当前配置「${name}」待升级防截胡分层脚本`
          : `当前配置「${name}」待重载防截胡分层规则`,
        detail: needsUpgrade
          ? '升级通用脚本并重载后，子域名规则将永久优先于父域名'
          : '在 FlClash 重载一次配置以激活子域名优先分层'
      })
    }
  }

  for (const alert of health?.alerts ?? []) {
    if (
      alert.code === 'fetch_error' ||
      alert.code === 'script_unmounted' ||
      alert.code === 'tiered_script_upgrade'
    ) {
      continue
    }
    if (alert.code === 'request_errors') {
      const errs = health?.recentErrors ?? []
      const allMuted =
        errs.length > 0 &&
        errs.every(
          (e) =>
            Boolean(e.target?.trim()) &&
            isTargetMutedInConfig(e.target, snapshot.config, profiles)
        )
      if (allMuted) continue
      issues.push({
        id: alert.id,
        kind: 'request_error',
        severity: alert.severity === 'error' ? 'error' : 'warning',
        shortLabel: '请求报错',
        title: alert.title,
        detail: alert.detail,
        target: alert.target,
        alert
      })
      continue
    }
    if (alert.target && isTargetMutedInConfig(alert.target, snapshot.config, profiles)) {
      continue
    }
    issues.push({
      id: alert.id,
      kind: 'subscription',
      severity: alert.severity === 'error' ? 'error' : 'warning',
      shortLabel: subscriptionAlertLabel(alert.title),
      title: alert.title,
      detail: alert.detail,
      target: alert.target,
      alert
    })
  }

  if (issues.length === 0) return null
  const severity: 'warning' | 'error' = issues.some((i) => i.severity === 'error')
    ? 'error'
    : 'warning'
  const label = issues.length === 1 ? issues[0].shortLabel : `${issues.length} 项提醒`
  return {
    severity,
    label,
    count: issues.length,
    issues
  }
}

/** 规范化域名输入（与 Rust 后端 `normalize_domain` 保持一致）。 */
export function normalizeDomainPattern(raw: string): string {
  let s = raw.trim().toLowerCase()
  for (const prefix of ['https://', 'http://', 'wss://', 'ws://']) {
    if (s.startsWith(prefix)) {
      s = s.slice(prefix.length)
    }
  }
  const slashIdx = s.indexOf('/')
  if (slashIdx >= 0) s = s.slice(0, slashIdx)
  const queryIdx = s.indexOf('?')
  if (queryIdx >= 0) s = s.slice(0, queryIdx)
  const portIdx = s.indexOf(':')
  if (portIdx >= 0) s = s.slice(0, portIdx)
  s = s.replace(/^\.+|\.+$/g, '')
  if (s.startsWith('www.')) {
    const rest = s.slice(4)
    if (rest.includes('.')) s = rest
  }
  return s
}

/** 规范化匹配类型（仅允许 `DOMAIN` 或 `DOMAIN-SUFFIX`）。 */
export function normalizeDomainMatchType(raw: string): 'DOMAIN' | 'DOMAIN-SUFFIX' {
  return raw.trim().toUpperCase() === 'DOMAIN' ? 'DOMAIN' : 'DOMAIN-SUFFIX'
}

function effectiveDomainOutletIdentity(
  config: FlClashRoutingConfig,
  rule: FlClashDomainRule
): string {
  const outlet = resolveRuleOutlet(rule)
  if (outlet.kind === 'direct') return 'direct'
  if (outlet.kind === 'reject') return 'reject'
  if (config.routingMode === 'single') {
    if (outlet.kind === 'legacy_group') {
      const primary = (config.primaryGroup ?? '').trim()
      return primary ? `legacy:${primary}` : 'default'
    }
    return 'default'
  }
  switch (outlet.kind) {
    case 'default':
      return 'default'
    case 'profile_auto':
      return `auto:${outlet.profileId.trim()}`
    case 'profile_node':
      return `node:${outlet.profileId.trim()}:${outlet.nodeName.trim()}`
    case 'legacy_group':
      return `legacy:${outlet.groupName.trim()}`
  }
}

function entryStrictlyMoreSpecific(
  aType: 'DOMAIN' | 'DOMAIN-SUFFIX',
  aDom: string,
  bType: 'DOMAIN' | 'DOMAIN-SUFFIX',
  bDom: string
): boolean {
  if (bType !== 'DOMAIN-SUFFIX') return false
  if (aType === 'DOMAIN') {
    return aDom === bDom || aDom.endsWith(`.${bDom}`)
  }
  return aDom.endsWith(`.${bDom}`)
}

function tierRank(tier: DomainRuleTier): number {
  switch (tier) {
    case 'exact':
      return 4
    case 'p3':
      return 3
    case 'p2':
      return 2
    case 'p1':
      return 1
    default:
      return 0
  }
}

function depthToTier(depth: number): DomainRuleTier {
  if (depth >= 3) return 'p3'
  if (depth === 2) return 'p2'
  if (depth === 1) return 'p1'
  return 'base'
}

interface ExpandedDomainEntry {
  ruleId: string
  matchType: 'DOMAIN' | 'DOMAIN-SUFFIX'
  domain: string
  outletIdentity: string
  isExtra: boolean
  ruleIndex: number
}

/**
 * 分析启用域名规则之间的真实冲突（同域异出口）与父子覆盖提权保护关系（子域自动优先于父域）。
 * 与 Rust 后端 `analyze_domain_rule_overlaps` 算法严格一致，禁用规则与同出口重复不误报。
 */
export function analyzeDomainRuleOverlaps(
  config: FlClashRoutingConfig
): Map<string, DomainRuleOverlapInfo> {
  const expanded: ExpandedDomainEntry[] = []
  config.domainRules.forEach((rule, ruleIndex) => {
    if (!rule.enabled) return
    const outletIdentity = effectiveDomainOutletIdentity(config, rule)
    const primary = normalizeDomainPattern(rule.pattern)
    const seenInRule = new Set<string>()
    if (primary) {
      const mtype = normalizeDomainMatchType(rule.matchType)
      expanded.push({
        ruleId: rule.id,
        matchType: mtype,
        domain: primary,
        outletIdentity,
        isExtra: false,
        ruleIndex
      })
      seenInRule.add(primary)
    }
    for (const extra of rule.extraDomains ?? []) {
      const d = normalizeDomainPattern(extra)
      if (!d || seenInRule.has(d)) continue
      seenInRule.add(d)
      expanded.push({
        ruleId: rule.id,
        matchType: 'DOMAIN-SUFFIX',
        domain: d,
        outletIdentity,
        isExtra: true,
        ruleIndex
      })
    }
  })

  // 计算胜出 DOMAIN-SUFFIX 集合的祖先覆盖深度，用于确定准确的优先级层级
  const winners = new Map<string, ExpandedDomainEntry>()
  for (const item of expanded) {
    const key = `${item.matchType}:${item.domain}`
    const prev = winners.get(key)
    if (!prev) {
      winners.set(key, item)
      continue
    }
    const replace =
      (prev.isExtra && !item.isExtra) ||
      (prev.isExtra === item.isExtra && item.ruleIndex < prev.ruleIndex)
    if (replace) {
      winners.set(key, item)
    }
  }

  const suffixList: string[] = []
  const suffixSet = new Set<string>()
  for (const item of winners.values()) {
    if (item.matchType === 'DOMAIN-SUFFIX' && !suffixSet.has(item.domain)) {
      suffixSet.add(item.domain)
      suffixList.push(item.domain)
    }
  }
  suffixList.sort((a, b) => a.length - b.length || a.localeCompare(b))
  const depthMap = new Map<string, number>()
  for (const dom of suffixList) {
    let maxParentDepth = -1
    let dotIdx = dom.indexOf('.')
    while (dotIdx >= 0) {
      const parent = dom.slice(dotIdx + 1)
      const pd = depthMap.get(parent)
      if (pd !== undefined && pd > maxParentDepth) {
        maxParentDepth = pd
      }
      dotIdx = dom.indexOf('.', dotIdx + 1)
    }
    depthMap.set(dom, maxParentDepth + 1)
  }

  const byRule = new Map<string, ExpandedDomainEntry[]>()
  const byExactKey = new Map<string, ExpandedDomainEntry[]>()
  const suffixByDomain = new Map<string, ExpandedDomainEntry[]>()
  for (const item of expanded) {
    let arr = byRule.get(item.ruleId)
    if (!arr) {
      arr = []
      byRule.set(item.ruleId, arr)
    }
    arr.push(item)

    const exactKey = `${item.matchType}:${item.domain}`
    let exactArr = byExactKey.get(exactKey)
    if (!exactArr) {
      exactArr = []
      byExactKey.set(exactKey, exactArr)
    }
    exactArr.push(item)

    if (item.matchType === 'DOMAIN-SUFFIX') {
      let sufArr = suffixByDomain.get(item.domain)
      if (!sufArr) {
        sufArr = []
        suffixByDomain.set(item.domain, sufArr)
      }
      sufArr.push(item)
    }
  }

  const result = new Map<string, DomainRuleOverlapInfo>()
  for (const rule of config.domainRules) {
    if (!rule.enabled) continue
    const myEntries = byRule.get(rule.id)
    if (!myEntries?.length) continue

    const conflictRuleIds = new Set<string>()
    const conflictDomains = new Set<string>()
    let conflictTier: DomainRuleTier = 'base'

    const prioRuleIds = new Set<string>()
    const prioParentDomains = new Set<string>()
    let prioDomain = ''
    let prioTier: DomainRuleTier = 'base'

    const checkPrioCandidates = (
      a: ExpandedDomainEntry,
      aTier: DomainRuleTier,
      candidates: ExpandedDomainEntry[] | undefined
    ) => {
      if (!candidates) return
      for (const b of candidates) {
        if (b.ruleId === a.ruleId || b.outletIdentity === a.outletIdentity) continue
        if (entryStrictlyMoreSpecific(a.matchType, a.domain, b.matchType, b.domain)) {
          const effTier: DomainRuleTier =
            a.matchType === 'DOMAIN' ? 'exact' : tierRank(aTier) >= 1 ? aTier : 'p1'
          prioRuleIds.add(b.ruleId)
          prioParentDomains.add(b.domain)
          if (!prioDomain || tierRank(effTier) > tierRank(prioTier)) {
            prioDomain = a.domain
            prioTier = effTier
          }
        }
      }
    }

    for (const a of myEntries) {
      const aTier: DomainRuleTier =
        a.matchType === 'DOMAIN' ? 'exact' : depthToTier(depthMap.get(a.domain) ?? 0)

      // 1. 同类型同域冲突：O(1) 哈希直查
      const exactPeers = byExactKey.get(`${a.matchType}:${a.domain}`)
      if (exactPeers) {
        for (const b of exactPeers) {
          if (b.ruleId === a.ruleId || b.outletIdentity === a.outletIdentity) continue
          conflictRuleIds.add(b.ruleId)
          conflictDomains.add(a.domain)
          if (tierRank(aTier) > tierRank(conflictTier)) {
            conflictTier = aTier
          }
        }
      }

      // 2. 父子域提权检测：按域名标签逐级上溯后缀哈希表，O(labels) 替代 O(N^2)
      if (a.matchType === 'DOMAIN') {
        checkPrioCandidates(a, aTier, suffixByDomain.get(a.domain))
      }
      let dotIdx = a.domain.indexOf('.')
      while (dotIdx >= 0) {
        const parent = a.domain.slice(dotIdx + 1)
        checkPrioCandidates(a, aTier, suffixByDomain.get(parent))
        dotIdx = a.domain.indexOf('.', dotIdx + 1)
      }
    }

    if (conflictDomains.size > 0) {
      const domains = [...conflictDomains].sort()
      result.set(rule.id, {
        ruleId: rule.id,
        kind: 'conflict',
        domain: domains[0],
        relatedRuleIds: [...conflictRuleIds].sort(),
        relatedDomains: domains,
        tier: conflictTier
      })
    } else if (prioParentDomains.size > 0) {
      result.set(rule.id, {
        ruleId: rule.id,
        kind: 'prioritized',
        domain: prioDomain,
        relatedRuleIds: [...prioRuleIds].sort(),
        relatedDomains: [...prioParentDomains].sort(),
        tier: prioTier
      })
    }
  }

  return result
}
