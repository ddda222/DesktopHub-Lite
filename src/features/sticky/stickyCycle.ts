/**
 * 周期汇报便利贴纯逻辑：周期范围计算、会议节点倒推、超期归档判定、汇报文本格式化与历史检索。
 */
import type {
  CycleConfig,
  CycleMode,
  StickyArchiveRecord,
  StickyCategory,
  StickyNoteItem,
  StickyNotesStore
} from './stickyTypes'

export const WEEKDAY_OPTIONS = [
  { value: 1, short: '周一' },
  { value: 2, short: '周二' },
  { value: 3, short: '周三' },
  { value: 4, short: '周四' },
  { value: 5, short: '周五' },
  { value: 6, short: '周六' },
  { value: 7, short: '周日' }
] as const

export const CYCLE_MODE_OPTIONS: Array<{ value: CycleMode; label: string }> = [
  { value: 'weekly', label: '每周' },
  { value: 'daily', label: '每日' },
  { value: 'biweekly', label: '每两周' },
  { value: 'none', label: '无固定周期' }
]

export interface CycleStatusSummary {
  rangeLabel: string
  nextMilestoneLabel: string
  deadlineLabel: string
  isOverdue: boolean
  periodEndMs: number | null
}

/** 将 JS `Date.getDay()` (0=周日..6=周六) 转为 ISO 星期 (1=周一..7=周日)。 */
export function toIsoWeekday(date: Date): number {
  const day = date.getDay()
  return day === 0 ? 7 : day
}

/** 格式化为紧凑的 MM/DD。 */
export function formatMonthDay(date: Date): string {
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${m}/${d}`
}

/** 格式化为紧凑的 YYYY/MM/DD HH:MM。 */
export function formatArchiveTime(ts: number): string {
  const d = new Date(ts)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  return `${y}/${m}/${day} ${hh}:${mm}`
}

export function weekdayShort(weekday: number): string {
  return WEEKDAY_OPTIONS.find(w => w.value === weekday)?.short ?? '周二'
}

function parseHhmm(raw: string): { hour: number; minute: number } {
  const parts = (raw || '22:00').trim().split(':')
  const hour = Math.max(0, Math.min(23, Number.parseInt(parts[0] ?? '22', 10) || 0))
  const minute = Math.max(0, Math.min(59, Number.parseInt(parts[1] ?? '0', 10) || 0))
  return { hour, minute }
}

/** 查找从 `fromMs` 之后（至少延后 60 秒）首次到达指定 `(weekday, time)` 的本地时间点。 */
export function computeNextOccurrence(fromMs: number, weekday: number, time: string): Date {
  const { hour, minute } = parseHhmm(time)
  const base = new Date(fromMs)
  const candidate = new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, minute, 0, 0)
  const targetIso = Math.max(1, Math.min(7, Math.trunc(weekday) || 2))
  const currentIso = toIsoWeekday(candidate)
  let deltaDays = (targetIso - currentIso + 7) % 7
  candidate.setDate(candidate.getDate() + deltaDays)
  if (candidate.getTime() <= fromMs + 60_000) {
    candidate.setDate(candidate.getDate() + 7)
  }
  return candidate
}

/** 计算给定类别在 `nowDate` 时刻的当前周期标签、下一会议节点、截止描述与超期归档提示态。 */
export function computeCycleStatus(
  category: Pick<StickyCategory, 'cycle' | 'periodStartedAt' | 'items'>,
  nowDate: Date = new Date()
): CycleStatusSummary {
  const cycle: CycleConfig = category.cycle
  const nowMs = nowDate.getTime()
  const startedMs = category.periodStartedAt > 0 ? category.periodStartedAt : nowMs
  const hasContent = category.items.some(item => item.text.trim().length > 0)

  if (cycle.mode === 'none') {
    return {
      rangeLabel: '随手记',
      nextMilestoneLabel: '',
      deadlineLabel: '不限周期',
      isOverdue: false,
      periodEndMs: null
    }
  }

  let periodEnd: Date
  let rangeStart: Date
  let prefix: string
  let deadlineLabel: string

  if (cycle.mode === 'daily') {
    const { hour, minute } = parseHhmm(cycle.archiveTime)
    const startDate = new Date(startedMs)
    periodEnd = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate(), hour, minute, 0, 0)
    if (periodEnd.getTime() <= startedMs + 60_000) {
      periodEnd.setDate(periodEnd.getDate() + 1)
    }
    rangeStart = periodEnd
    prefix = '今日'
    deadlineLabel = `每日 ${cycle.archiveTime}`
  } else {
    periodEnd = computeNextOccurrence(startedMs, cycle.archiveWeekday, cycle.archiveTime)
    if (cycle.mode === 'biweekly') {
      const spanDays = (periodEnd.getTime() - startedMs) / 86_400_000
      if (spanDays < 7) {
        periodEnd = new Date(periodEnd.getTime() + 7 * 86_400_000)
      }
      rangeStart = new Date(periodEnd.getTime() - 13 * 86_400_000)
      prefix = '双周'
      deadlineLabel = `每两周${weekdayShort(cycle.archiveWeekday)} ${cycle.archiveTime}`
    } else {
      rangeStart = new Date(periodEnd.getTime() - 6 * 86_400_000)
      prefix = '本周'
      deadlineLabel = `每${weekdayShort(cycle.archiveWeekday)} ${cycle.archiveTime}`
    }
  }

  const rangeLabel =
    cycle.mode === 'daily'
      ? `${prefix} · ${formatMonthDay(periodEnd)}`
      : `${prefix} · ${formatMonthDay(rangeStart)}–${formatMonthDay(periodEnd)}`

  // 找出距离当前最近的下一个会议/里程碑节点
  let nextMilestoneLabel = ''
  if (cycle.milestones.length > 0) {
    let nearest: { at: number; text: string } | null = null
    for (const ms of cycle.milestones) {
      const nextAt = computeNextOccurrence(nowMs - 60_000, ms.weekday, ms.time).getTime()
      const shortDay = weekdayShort(ms.weekday)
      const label = ms.label.trim() || '节点'
      const text = `${shortDay}${ms.time} ${label}`
      if (!nearest || nextAt < nearest.at) {
        nearest = { at: nextAt, text }
      }
    }
    nextMilestoneLabel = nearest?.text ?? ''
  }

  return {
    rangeLabel,
    nextMilestoneLabel,
    deadlineLabel,
    isOverdue: nowMs > periodEnd.getTime() && hasContent,
    periodEndMs: periodEnd.getTime()
  }
}

/** 将条目整理为干净的 `1. ... \n2. ...` 汇报纯文本，方便开会直接复制粘贴或照读。 */
export function formatStickyReportText(items: ReadonlyArray<StickyNoteItem>): string {
  const nonEmpty = items.filter(item => item.text.trim().length > 0)
  return nonEmpty
    .map((item, idx) => {
      const main = item.text.trim()
      const note = item.note.trim()
      return note ? `${idx + 1}. ${main}\n   备注：${note}` : `${idx + 1}. ${main}`
    })
    .join('\n')
}

/** 按关键词过滤历史归档记录（匹配标题、周期范围或任意条目的正文与备注）。 */
export function filterStickyArchives(
  archives: ReadonlyArray<StickyArchiveRecord>,
  query: string
): StickyArchiveRecord[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...archives]
  return archives.filter(arc => {
    if (arc.title.toLowerCase().includes(q) || arc.rangeLabel.toLowerCase().includes(q)) {
      return true
    }
    return arc.items.some(
      item => item.text.toLowerCase().includes(q) || item.note.toLowerCase().includes(q)
    )
  })
}

/** 网页预览兜底种子数据。 */
export function createDefaultBrowserStickyStore(now = Date.now()): StickyNotesStore {
  return {
    schemaVersion: 1,
    activeCategoryId: 'meeting-report',
    categories: [
      {
        id: 'meeting-report',
        name: '会议汇报',
        cycle: {
          mode: 'weekly',
          archiveWeekday: 2,
          archiveTime: '22:00',
          milestones: [
            { id: 'ms-small', weekday: 1, time: '20:00', label: '小会' },
            { id: 'ms-big', weekday: 2, time: '20:00', label: '大会' }
          ]
        },
        periodStartedAt: now - 2 * 86_400_000,
        items: [
          {
            id: 'demo-1',
            text: '完成截屏贴图浮窗与单窗级会议隐身开关',
            done: true,
            note: '',
            createdAt: now - 3600_000,
            updatedAt: now - 3600_000
          },
          {
            id: 'demo-2',
            text: '上线控制台本地端口哨兵，支持一键打开与安全结束进程',
            done: false,
            note: '待周二大会演示',
            createdAt: now - 1800_000,
            updatedAt: now - 1800_000
          }
        ],
        archives: []
      }
    ]
  }
}
