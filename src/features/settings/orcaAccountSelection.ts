import type { OrcaAccountItem } from '@/lib/desktop/desktop'

/** 灵动岛胶囊最多同屏对比的 Orca 账号数量 */
export const MAX_TRACKED_ORCA_ACCOUNTS = 2

/**
 * 规范化置顶账号 ID 列表：去除空白项、去重，并截断至最多 2 项。
 */
export function normalizeTrackedAccountIds(ids: readonly string[] | undefined): string[] {
  if (!ids?.length) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length >= MAX_TRACKED_ORCA_ACCOUNTS) break
  }
  return result
}

/**
 * 解析灵动岛实际展示的 Orca 账号列表（最多 2 个）：
 * 1. 优先按置顶顺序保留仍然存在于当前快照中的已勾选账号；
 * 2. 若不足 2 个且存在其他托管账号，按原列表顺序自动补足；
 * 3. 无账号时返回空数组。
 */
export function resolveDisplayedOrcaAccounts(
  accounts: readonly OrcaAccountItem[],
  trackedIds: readonly string[] | undefined
): OrcaAccountItem[] {
  if (!accounts.length) return []
  const byId = new Map<string, OrcaAccountItem>()
  for (const account of accounts) {
    if (account.id && !byId.has(account.id)) {
      byId.set(account.id, account)
    }
  }
  const result: OrcaAccountItem[] = []
  const used = new Set<string>()
  for (const id of normalizeTrackedAccountIds(trackedIds)) {
    const matched = byId.get(id)
    if (matched && !used.has(matched.id)) {
      result.push(matched)
      used.add(matched.id)
    }
  }
  for (const account of accounts) {
    if (result.length >= MAX_TRACKED_ORCA_ACCOUNTS) break
    if (!used.has(account.id)) {
      result.push(account)
      used.add(account.id)
    }
  }
  return result
}

/**
 * 切换某账号的置顶勾选状态：
 * - 若已在置顶列表中，则取消勾选；
 * - 若未勾选且当前不足 2 个，则直接追加；
 * - 若已有 2 个置顶账号，则按先进先出替换最早勾选的一项，并返回 replacedOldest: true。
 */
export function toggleTrackedAccountId(
  currentTracked: readonly string[],
  targetId: string,
  allAccountIds: readonly string[]
): { nextIds: string[]; replacedOldest: boolean } {
  const validIds = new Set(
    allAccountIds.map(id => (typeof id === 'string' ? id.trim() : '')).filter(Boolean)
  )
  // 剔除已不存在于本机快照的失效 ID，防止占满置顶名额
  const current = normalizeTrackedAccountIds(currentTracked).filter(
    id => validIds.size === 0 || validIds.has(id)
  )
  const target = typeof targetId === 'string' ? targetId.trim() : ''
  if (!target || (validIds.size > 0 && !validIds.has(target))) {
    return { nextIds: current, replacedOldest: false }
  }
  if (current.includes(target)) {
    return {
      nextIds: current.filter(id => id !== target),
      replacedOldest: false
    }
  }
  if (current.length < MAX_TRACKED_ORCA_ACCOUNTS) {
    return {
      nextIds: [...current, target],
      replacedOldest: false
    }
  }
  return {
    nextIds: [...current.slice(1), target],
    replacedOldest: true
  }
}
