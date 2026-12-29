/**
 * 跨全订阅真下载带宽测速纯逻辑模块（零 React / Tauri 依赖，供 Node 单测直接覆盖）。
 */
import type {
  CrossSubSpeedtestProgress,
  SpeedtestNodeResult,
  SpeedtestNodeStatus,
  SpeedtestPhase,
  SpeedtestRegionFilter
} from './types'

export const SPEEDTEST_PROGRESS_EVENT = 'routing:speedtest-progress'
export const SPEEDTEST_EXCLUDED_PROFILES_STORAGE_KEY = 'dhl:routing:speedtest-excluded-profiles'

export interface SpeedtestRegionOption {
  value: SpeedtestRegionFilter
  label: string
}

export const SPEEDTEST_REGION_OPTIONS: readonly SpeedtestRegionOption[] = [
  { value: 'ALL', label: '全部' },
  { value: 'HK', label: '港' },
  { value: 'TW', label: '台' },
  { value: 'SG', label: '新' },
  { value: 'JP', label: '日' },
  { value: 'US', label: '美' }
]

/** 判断当前测速阶段是否仍在后台活跃执行中。 */
export function isSpeedtestRunningPhase(phase: SpeedtestPhase | null | undefined): boolean {
  return phase === 'preparing' || phase === 'latency_screening' || phase === 'bandwidth_testing'
}

/** 清理已删除旧订阅的排除记录，并保证至少保留 1 个已勾选订阅（新加订阅默认勾选）。 */
export function reconcileExcludedProfileIds(
  availableProfileIds: readonly string[],
  rawExcludedIds: readonly string[]
): string[] {
  const validSet = new Set(availableProfileIds.map((id) => id.trim()).filter(Boolean))
  if (validSet.size <= 1) return []

  const cleaned: string[] = []
  const seen = new Set<string>()
  for (const raw of rawExcludedIds) {
    const id = raw.trim()
    if (!id || !validSet.has(id) || seen.has(id)) continue
    seen.add(id)
    cleaned.push(id)
  }

  // 防误全关：若排除集合覆盖了全部可用订阅，则自动清空恢复全选
  if (cleaned.length >= validSet.size) {
    return []
  }
  return cleaned
}

export interface ToggleProfileExclusionResult {
  nextExcludedIds: string[]
  blockedLastProfile: boolean
}

/** 一键切换某份订阅是否参与测速（至少保留 1 个已选订阅防误全关）。 */
export function toggleProfileExclusion(
  availableProfileIds: readonly string[],
  currentExcludedIds: readonly string[],
  targetProfileId: string
): ToggleProfileExclusionResult {
  const target = targetProfileId.trim()
  const reconciled = reconcileExcludedProfileIds(availableProfileIds, currentExcludedIds)
  if (!target || !availableProfileIds.includes(target)) {
    return { nextExcludedIds: reconciled, blockedLastProfile: false }
  }
  const excludedSet = new Set(reconciled)
  if (excludedSet.has(target)) {
    excludedSet.delete(target)
    return { nextExcludedIds: [...excludedSet], blockedLastProfile: false }
  }
  const includedCount = availableProfileIds.filter((id) => !excludedSet.has(id)).length
  if (includedCount <= 1) {
    return { nextExcludedIds: reconciled, blockedLastProfile: true }
  }
  excludedSet.add(target)
  return { nextExcludedIds: [...excludedSet], blockedLastProfile: false }
}

/** 从轻量前端存储读取已排除订阅 ID 列表（无污染核心配置，异常静默回退为空数组）。 */
export function loadPersistedExcludedProfileIds(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return []
    const raw = window.localStorage.getItem(SPEEDTEST_EXCLUDED_PROFILES_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
  } catch {
    return []
  }
}

/** 轻量持久化已排除订阅 ID 列表（失败静默忽略）。 */
export function savePersistedExcludedProfileIds(excludedIds: readonly string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    if (excludedIds.length === 0) {
      window.localStorage.removeItem(SPEEDTEST_EXCLUDED_PROFILES_STORAGE_KEY)
    } else {
      window.localStorage.setItem(
        SPEEDTEST_EXCLUDED_PROFILES_STORAGE_KEY,
        JSON.stringify([...new Set(excludedIds.map((s) => s.trim()).filter(Boolean))])
      )
    }
  } catch {
    // 无存储权限时仅保持内存态
  }
}

function statusSortRank(status: SpeedtestNodeStatus): number {
  switch (status) {
    case 'ok':
      return 0
    case 'testing':
      return 1
    case 'pending':
      return 2
    case 'timeout':
      return 3
    case 'error':
      return 4
  }
}

/** 按实测带宽降序排列测速榜（同速按延迟升序，未完成/失败置后）。 */
export function sortSpeedtestResults(
  results: readonly SpeedtestNodeResult[]
): SpeedtestNodeResult[] {
  return [...results].sort((a, b) => {
    const rankDiff = statusSortRank(a.status) - statusSortRank(b.status)
    if (rankDiff !== 0) return rankDiff
    const speedDiff = (b.speedBytesPerSec || 0) - (a.speedBytesPerSec || 0)
    if (speedDiff !== 0) return speedDiff
    const latDiff = (a.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.latencyMs ?? Number.MAX_SAFE_INTEGER)
    if (latDiff !== 0) return latDiff
    return a.nodeName.localeCompare(b.nodeName)
  })
}

/** 结合当前勾选订阅与可选的地区/去高倍过滤，返回前端可见榜单并重排。 */
export function filterVisibleSpeedtestResults(
  results: readonly SpeedtestNodeResult[],
  options: {
    excludedProfileIds?: readonly string[]
    regionFilter?: SpeedtestRegionFilter
    excludeHighMultiplier?: boolean
  } = {}
): SpeedtestNodeResult[] {
  const excludedSet = new Set(
    (options.excludedProfileIds ?? []).map((id) => id.trim()).filter(Boolean)
  )
  const region = options.regionFilter && options.regionFilter !== 'ALL' ? options.regionFilter : null
  const excludeHigh = options.excludeHighMultiplier === true

  const filtered = results.filter((item) => {
    if (excludedSet.has(item.profileId)) return false
    if (region && item.region !== region) return false
    if (excludeHigh && typeof item.multiplier === 'number' && item.multiplier > 1.01) return false
    return true
  })
  return sortSpeedtestResults(filtered)
}

/** 从榜单中挑选最快且未被排除的有效节点。 */
export function pickBestSpeedtestNode(
  results: readonly SpeedtestNodeResult[],
  excludedProfileIds: readonly string[] = []
): SpeedtestNodeResult | null {
  const excludedSet = new Set(excludedProfileIds.map((id) => id.trim()).filter(Boolean))
  const sorted = sortSpeedtestResults(
    results.filter((item) => !excludedSet.has(item.profileId))
  )
  return sorted.find((item) => item.status === 'ok' && item.speedBytesPerSec > 0) ?? null
}

/** 格式化实测下载带宽（如 `24.8 MB/s` / `860 KB/s`）。 */
export function formatSpeedtestBandwidth(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '--'
  const kb = bytesPerSec / 1024
  if (kb < 1000) {
    return `${Math.max(1, Math.round(kb))} KB/s`
  }
  const mb = kb / 1024
  if (mb < 100) {
    return `${mb.toFixed(1)} MB/s`
  }
  return `${Math.round(mb)} MB/s`
}

/** 按带宽档位返回语义文字颜色类名。 */
export function speedTierToneClass(bytesPerSec: number): string {
  const mb = bytesPerSec / (1024 * 1024)
  if (mb >= 8) return 'text-success'
  if (mb >= 2.5) return 'text-accent'
  if (mb >= 0.8) return 'text-warning'
  return 'text-ink-2'
}

/** 计算单行底层微弱速度条的 scaleX 比例（0..1）。 */
export function computeSpeedBarRatio(bytesPerSec: number, maxBytesPerSec: number): number {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return 0
  if (!Number.isFinite(maxBytesPerSec) || maxBytesPerSec <= 0) return 0
  return Math.max(0.06, Math.min(1, bytesPerSec / maxBytesPerSec))
}

/** 计算顶部 2px 细进度条比例（0..1）。 */
export function computeProgressRatio(progress: CrossSubSpeedtestProgress | null): number {
  if (!progress) return 0
  if (progress.phase === 'preparing') return 0.08
  if (progress.phase === 'latency_screening') return 0.24
  if (progress.phase === 'bandwidth_testing') {
    const total = Math.max(1, progress.totalCandidates)
    const done = Math.min(total, Math.max(0, progress.completedCandidates))
    return 0.28 + (done / total) * 0.7
  }
  if (progress.phase === 'completed') return 1
  return 0
}

/** 将缓存时间戳格式化为极简相对时间标签。 */
export function formatRelativeCacheAge(updatedAtMs: number, nowMs = Date.now()): string {
  if (!Number.isFinite(updatedAtMs) || updatedAtMs <= 0) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - updatedAtMs) / 1000))
  if (diffSec < 60) return '刚刚'
  const mins = Math.floor(diffSec / 60)
  return `${mins} 分钟前`
}

/**
 * 决策一轮测速结束后是否应自动将当前出口切至最快节点：
 * - 仅在真实完成（非缓存、非取消、非错误）且该 runId 未自动切过时返回 `#1` 有效节点；
 * - 严格跳过已排除订阅节点。
 */
export function resolveSpeedtestCompletionAction(
  progress: CrossSubSpeedtestProgress | null,
  autoSwitchedRunId: number | null,
  excludedProfileIds: readonly string[] = []
): SpeedtestNodeResult | null {
  if (!progress) return null
  if (progress.phase !== 'completed') return null
  if (progress.fromCache) return null
  if (progress.runId <= 0 || autoSwitchedRunId === progress.runId) return null
  return pickBestSpeedtestNode(progress.results, excludedProfileIds)
}
