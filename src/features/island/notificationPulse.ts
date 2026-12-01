/**
 * 灵动岛「6.18 秒黄金通知脉冲 → 坍缩静默角标」纯状态机模块。
 *
 * 设计红线：
 * - 零独立 Toast 窗口、零强行展开大面板；
 * - 通知到达时先进入 6180ms 黄金脉冲态（在收起胶囊内平滑延展展示来源图标与单行精简摘要）；
 * - 指针悬停在脉冲胶囊上时暂停倒计时，移开后继续；
 * - 到点无人操作则平滑坍缩回标准收起宽，仅保留克制的静默未读角标（潜伏细线态仅留极简微光点）；
 * - 同源连续到达的通知就地刷新文案并重置 6.18s 计时，绝不反复抽搐弹跳。
 */

export const GOLDEN_PULSE_MS = 6180

export type PulseSource = 'orca' | 'wechat' | 'mail' | 'notice'
export type PulseTone = 'success' | 'warning' | 'accent'
export type PulseAction =
  | 'focus-orca'
  | 'open-orca-activity'
  | 'open-wechat'
  | 'open-mail'
  | 'open-panel'

export interface NotificationPulseInput {
  id: string
  source: PulseSource
  summary: string
  tooltip?: string
  tone?: PulseTone
  action: PulseAction
  /** 初始是否处于悬停暂停状态（例如胶囊已悬停时新到达或跨源覆盖脉冲），默认 false。 */
  paused?: boolean
  /** 分层展示的项目名（可选） */
  projectName?: string
  /** 分层展示的状态短标签（可选） */
  statusLabel?: string
  /** 清洗后的单行精炼摘要（可选） */
  oneLineSummary?: string
  /** 关联的 Orca 动态历史条目 ID（可选） */
  activityId?: string
}

export interface NotificationPulseItem {
  id: string
  source: PulseSource
  phase: 'pulse' | 'badge'
  summary: string
  tooltip: string
  tone: PulseTone
  action: PulseAction
  count: number
  remainingMs: number
  paused: boolean
  updatedAt: number
  /** 分层展示的项目名（可选） */
  projectName?: string
  /** 分层展示的状态短标签（可选） */
  statusLabel?: string
  /** 清洗后的单行精炼摘要（可选） */
  oneLineSummary?: string
  /** 关联的 Orca 动态历史条目 ID（可选） */
  activityId?: string
}

/** 触发或刷新一条 6.18 秒黄金通知脉冲。同源到达时就地更新文案并重置倒计时，避免反复收放抖动。 */
export function triggerNotificationPulse(
  current: NotificationPulseItem | null,
  incoming: NotificationPulseInput,
  now = Date.now(),
  paused?: boolean
): { next: NotificationPulseItem; refreshedInPlace: boolean } {
  const cleanSummary = incoming.summary.trim()
  const tooltip = (incoming.tooltip ?? cleanSummary).trim()
  const tone: PulseTone = incoming.tone ?? (incoming.source === 'orca' ? 'success' : 'accent')
  // 支持通过参数或输入字段显式指定初始暂停态，避免悬停期间新脉冲或跨源覆盖脉冲丢失暂停语义。
  const requestedPaused = paused ?? incoming.paused
  const projectName = incoming.projectName?.trim() || undefined
  const statusLabel = incoming.statusLabel?.trim() || undefined
  const oneLineSummary = incoming.oneLineSummary?.trim() || undefined
  const activityId = incoming.activityId?.trim() || undefined

  if (current && current.source === incoming.source) {
    const sameId = current.id === incoming.id
    return {
      refreshedInPlace: true,
      next: {
        ...current,
        id: incoming.id,
        phase: 'pulse',
        summary: cleanSummary || current.summary,
        tooltip: tooltip || current.tooltip,
        tone,
        action: incoming.action,
        count: sameId ? current.count : Math.min(99, current.count + 1),
        remainingMs: GOLDEN_PULSE_MS,
        paused: requestedPaused !== undefined ? Boolean(requestedPaused) : current.paused,
        updatedAt: now,
        projectName,
        statusLabel,
        oneLineSummary,
        activityId
      }
    }
  }

  return {
    refreshedInPlace: false,
    next: {
      id: incoming.id,
      source: incoming.source,
      phase: 'pulse',
      summary: cleanSummary,
      tooltip,
      tone,
      action: incoming.action,
      count: 1,
      remainingMs: GOLDEN_PULSE_MS,
      paused: Boolean(requestedPaused ?? false),
      updatedAt: now,
      projectName,
      statusLabel,
      oneLineSummary,
      activityId
    }
  }
}

/** 指针悬停脉冲胶囊时暂停倒计时，移开后恢复。 */
export function setNotificationPulsePaused(
  current: NotificationPulseItem | null,
  paused: boolean
): NotificationPulseItem | null {
  if (!current || current.phase !== 'pulse' || current.paused === paused) return current
  return { ...current, paused }
}

/** 推进脉冲倒计时；若未暂停且剩余时间归零，则无声坍缩为静默未读角标态。 */
export function advanceNotificationPulse(
  current: NotificationPulseItem | null,
  elapsedMs: number
): NotificationPulseItem | null {
  if (!current || current.phase !== 'pulse' || current.paused) return current
  const step = Math.max(0, Math.round(elapsedMs))
  if (step === 0) return current
  const left = current.remainingMs - step
  if (left > 0) {
    return { ...current, remainingMs: left }
  }
  return {
    ...current,
    phase: 'badge',
    remainingMs: 0,
    paused: false
  }
}

/** 清除通知脉冲与静默角标（支持按来源局部清除或全清）。 */
export function clearNotificationPulse(
  current: NotificationPulseItem | null,
  source?: PulseSource
): NotificationPulseItem | null {
  if (!current) return null
  if (source && current.source !== source) return current
  return null
}

/** 脉冲展示阶段需要在「潜伏细线」模式下临时轻柔浮出胶囊，坍缩为角标后即刻归位细线。 */
export function shouldRevealCapsuleForPulse(current: NotificationPulseItem | null): boolean {
  return current?.phase === 'pulse'
}

/** 是否在收起态胶囊右侧展示坍缩后的静默角标（或潜伏细线微光点）。 */
export function shouldShowSilentPulseBadge(
  current: NotificationPulseItem | null,
  expanded: boolean
): boolean {
  return !expanded && current?.phase === 'badge'
}

/** 估算黄金脉冲胶囊扩展宽度，按偶数像素取整避免高 DPI 亚像素模糊与 HRGN 裁切。 */
export function estimatePulseCapsuleWidth(
  summary: string,
  scale = 1,
  variantExtra = 76
): number {
  let textPx = 0
  for (const ch of summary) {
    textPx += ch.charCodeAt(0) > 127 ? 12.6 : 7.4
  }
  const raw = (textPx + variantExtra) * Math.max(0.75, Math.min(1.25, scale))
  return Math.ceil(raw / 2) * 2
}
