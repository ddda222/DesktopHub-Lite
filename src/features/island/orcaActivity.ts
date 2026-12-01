/**
 * Orca 任务动态历史记录与提问队列纯状态/格式化模块。
 *
 * 设计约束：
 * - 零 Vue / DOM / 宿主依赖，支持直接在 Node 单测中通过 TypeScript 转译验证；
 * - 统一剥离 `"Orca · 任务已完成 · "` 等冗余来源前缀，输出分层清晰的胶囊与详情文案；
 * - 提问队列默认绝不暴力强弹大面板（`shouldAutoExpandForPrompt() === false`），先走胶囊轻提示。
 */
import type { OrcaPulseNotice } from '@/lib/desktop/desktop'

/** Orca 任务动态历史队列最大保留条数 */
export const MAX_ORCA_ACTIVITIES = 15

/** 岛内单条 Orca 任务动态记录 */
export interface OrcaActivityRecord {
  id: string
  sessionId: string
  projectName: string
  workspaceName: string
  worktreeSelector: string | null
  statusLabel: string
  oneLineSummary: string
  fullDetails: string
  phase: 'done' | 'waiting' | 'blocked'
  timestampMs: number
  unread: boolean
}

/** 胶囊收起态提问轻提示摘要 */
export interface QuestionPromptSummary {
  projectName: string
  count: number
  label: string
  ariaText: string
}

const GENERIC_STATUS_SEGMENTS = new Set([
  '任务已完成',
  '任务完成',
  '已完成',
  '等待回答',
  '等待回复',
  '等待确认',
  '等待处理',
  '待你拍板',
  '任务阻塞',
  '已阻塞',
  '状态更新',
  '需要处理'
])

/** 去除 `"Orca · 任务已完成 · "`、`"Orca · "` 等冗余来源与状态前缀。 */
export function stripRedundantOrcaPrefix(text: string): string {
  let cleaned = String(text ?? '').trim()
  if (!cleaned) return ''
  // 先剥离开头重复的 Orca 来源前缀（如 "Orca · " / "Orca:" / "Orca -"）
  cleaned = cleaned.replace(/^(?:orca\s*(?:[·•:：\-—|]+\s*|$))+/i, '').trim()
  // 再剥离紧跟分隔符的冗余状态短语，保留其后的真实业务摘要
  cleaned = cleaned
    .replace(
      /^(?:任务已完成|任务完成|已完成|等待回答|等待回复|等待确认|等待处理|待你拍板|任务阻塞|已阻塞|状态更新|需要处理)\s*(?:[·•:：\-—|]+\s*)+/,
      ''
    )
    .trim()
  return cleaned
}

/** 从历史 title / summary 字符串中尽力解析项目名（无结构化字段时的兜底）。 */
function inferProjectNameFromNotice(notice: OrcaPulseNotice): string {
  const candidates = [notice.title, notice.summary]
  for (const raw of candidates) {
    const stripped = String(raw ?? '')
      .trim()
      .replace(/^(?:orca\s*(?:[·•:：\-—|]+\s*|$))+/i, '')
      .trim()
    if (!stripped) continue
    const parts = stripped
      .split(/\s*[·•|]\s*/)
      .map(part => part.trim())
      .filter(Boolean)
    for (const part of parts) {
      if (!GENERIC_STATUS_SEGMENTS.has(part)) {
        return part
      }
    }
  }
  return 'Orca'
}

/** 将首句或多行文本收束为单行精炼摘要。 */
function extractFirstLine(text: string): string {
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
  if (!lines.length) return ''
  return lines[0].replace(/\s+/g, ' ').trim()
}

/** 格式化 Orca 脉冲通知为清晰的分层展示字段（无 `"Orca · "` 冗余前缀）。 */
export function formatOrcaPulseSegments(notice: OrcaPulseNotice): {
  projectName: string
  statusLabel: string
  oneLineSummary: string
} {
  const rawProject =
    stripRedundantOrcaPrefix(notice.projectName ?? '') ||
    stripRedundantOrcaPrefix(notice.workspaceName ?? '')
  const projectName = rawProject || inferProjectNameFromNotice(notice)

  const defaultStatus =
    notice.phase === 'blocked'
      ? '已阻塞'
      : notice.phase === 'waiting'
        ? '等待回答'
        : '已完成'
  const rawStatus = (notice.statusLabel ?? '').trim().replace(/^(?:orca\s*[·•:：\-—|]+\s*)+/i, '').trim()
  const statusLabel = rawStatus || defaultStatus

  const candidateTexts = [notice.oneLineSummary, notice.summary, notice.fullDetails, notice.tooltip, notice.title]
  let oneLineSummary = ''
  for (const candidate of candidateTexts) {
    const firstLine = extractFirstLine(candidate ?? '')
    if (!firstLine) continue
    let cleaned = stripRedundantOrcaPrefix(firstLine)
    // 若摘要头部仍重复带了项目名，剥离重复前缀避免“项目A · 已完成 · 项目A · …”
    if (projectName && projectName !== 'Orca') {
      const escapedProject = projectName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const projectPrefixRe = new RegExp(`^${escapedProject}\\s*[·•:：\\-—|]+\\s*(.+)$`)
      const matched = cleaned.match(projectPrefixRe)
      if (matched?.[1]?.trim()) {
        cleaned = stripRedundantOrcaPrefix(matched[1].trim())
      }
    }
    if (cleaned && cleaned !== projectName) {
      oneLineSummary = cleaned
      break
    }
  }

  if (!oneLineSummary) {
    oneLineSummary = statusLabel
  }

  return {
    projectName,
    statusLabel,
    oneLineSummary
  }
}

/** 插入并按 ID 去重置顶一条 Orca 任务动态，新记录默认未读且上限裁剪为 15 条。 */
export function pushOrcaActivity(
  list: OrcaActivityRecord[],
  notice: OrcaPulseNotice
): { items: OrcaActivityRecord[]; record: OrcaActivityRecord } {
  const id = notice.id?.trim() || `orca-${notice.sessionId}-${notice.timestampMs}`
  const { projectName, statusLabel, oneLineSummary } = formatOrcaPulseSegments(notice)
  const workspaceName = stripRedundantOrcaPrefix(notice.workspaceName ?? '') || projectName
  const explicitDetails = (notice.fullDetails ?? '').trim()
  const fallbackDetails = stripRedundantOrcaPrefix(notice.tooltip || notice.summary || '')
  const fullDetails = explicitDetails || fallbackDetails || oneLineSummary

  const record: OrcaActivityRecord = {
    id,
    sessionId: notice.sessionId,
    projectName,
    workspaceName,
    worktreeSelector: notice.worktreeSelector ?? null,
    statusLabel,
    oneLineSummary,
    fullDetails,
    phase: notice.phase ?? 'done',
    timestampMs: notice.timestampMs,
    unread: true
  }

  const items = [record, ...list.filter(item => item.id !== id)].slice(0, MAX_ORCA_ACTIVITIES)
  return { items, record }
}

/** 将指定 ID 的 Orca 动态标记为已读。 */
export function markOrcaActivityRead(list: OrcaActivityRecord[], id: string): OrcaActivityRecord[] {
  return list.map(item => (item.id === id && item.unread ? { ...item, unread: false } : item))
}

/** 将所有 Orca 动态标记为已读。 */
export function markAllOrcaActivitiesRead(list: OrcaActivityRecord[]): OrcaActivityRecord[] {
  return list.map(item => (item.unread ? { ...item, unread: false } : item))
}

/** 清空 Orca 任务动态历史队列。 */
export function clearOrcaActivities(): OrcaActivityRecord[] {
  return []
}

/** 统计未读 Orca 任务动态条数。 */
export function countUnreadOrcaActivities(list: OrcaActivityRecord[]): number {
  return list.reduce((count, item) => count + (item.unread ? 1 : 0), 0)
}

/** 提问队列到达时绝不强行弹开大面板，始终返回 false，由胶囊轻提示承载。 */
export function shouldAutoExpandForPrompt(): boolean {
  return false
}

/** 生成收起态胶囊上的提问轻提示文案；空队列返回 null。 */
export function formatQuestionCapsulePrompt(
  items: Array<{ projectName?: string; source?: string; title?: string }>
): QuestionPromptSummary | null {
  if (!items || items.length === 0) return null
  const first = items[0]
  const projectName = first.projectName?.trim() || first.source?.trim() || 'Orca'
  const count = items.length
  const label = `${projectName} · 等待回答 · ${count}`
  const cleanTitle = first.title?.trim()
  const ariaText = cleanTitle ? `${label}（${cleanTitle}）` : label
  return {
    projectName,
    count,
    label,
    ariaText
  }
}

/** 支持 `< 1 / N >` 的安全循环索引切换。 */
export function stepQuestionIndex(currentIndex: number, delta: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return 0
  const safeTotal = Math.trunc(total)
  const safeCurrent = Number.isFinite(currentIndex) ? Math.trunc(currentIndex) : 0
  const safeDelta = Number.isFinite(delta) ? Math.trunc(delta) : 0
  return (((safeCurrent + safeDelta) % safeTotal) + safeTotal) % safeTotal
}

/** 规范化提问卡片的回复通道模式。 */
export function resolvePromptReplyMode(card: { replyMode?: string }): 'direct' | 'jump-confirm' {
  return card?.replyMode === 'jump-confirm' ? 'jump-confirm' : 'direct'
}

/** 将用户的选项/自由文本回答格式化为剪贴板可粘贴确认文本（用于 Tier 2 跳转确认）。 */
export function formatAnswersForClipboard(
  questions: Array<{ id: string; question: string }>,
  answers: Array<{ id: string; selected: string[]; custom?: string }>
): string {
  const answerMap = new Map(answers.map(item => [item.id, item]))
  return questions
    .map((question, index) => {
      const ans = answerMap.get(question.id) ?? answers[index]
      const parts: string[] = []
      if (ans?.selected?.length) {
        parts.push(ans.selected.join('、'))
      }
      const custom = ans?.custom?.trim()
      if (custom) {
        parts.push(custom)
      }
      const value = parts.length > 0 ? parts.join('；') : '（已跳过）'
      const prefix = questions.length > 1 ? `${index + 1}. ` : ''
      return `${prefix}${question.question}\n回答：${value}`
    })
    .join('\n\n')
}
