/**
 * 智能体动态流与通知顶栏徽标纯函数（零 React / Tauri 依赖，供单测直接导入校验）。
 */

export type AgentSourceTag = 'Orca' | 'DSH' | 'Codex'

/** 规范化智能体来源徽标文字。 */
export function formatAgentSourceBadge(source: string): AgentSourceTag {
  const normalized = (source || '').trim().toLowerCase()
  if (normalized === 'dsh') return 'DSH'
  if (normalized === 'codex') return 'Codex'
  return 'Orca'
}

/** 统计未读智能体动态条目数。 */
export function countUnreadAgentFeed(items: ReadonlyArray<{ unread: boolean }>): number {
  let count = 0
  for (const item of items) {
    if (item.unread) count += 1
  }
  return count
}

/** 判定顶栏第 2 格「通知」图标右上角是否显示克制小红点。 */
export function hasNotificationsBadgeDot(input: {
  enableSystemNotifications: boolean
  systemUnread: boolean
  pendingPromptCount: number
  unreadAgentFeedCount: number
  wechatAttention?: boolean
  unreadMailCount?: number
}): boolean {
  return (
    (input.enableSystemNotifications && input.systemUnread) ||
    input.pendingPromptCount > 0 ||
    input.unreadAgentFeedCount > 0 ||
    Boolean(input.wechatAttention) ||
    (input.unreadMailCount ?? 0) > 0
  )
}

/** 将 Orca 已用百分比转为剩余百分比（0..100 整数）；缺失或非数值返回 null。 */
export function formatQuotaBarPercent(usedPercent: number | null | undefined): number | null {
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return null
  return Math.max(0, Math.min(100, Math.round(100 - usedPercent)))
}
