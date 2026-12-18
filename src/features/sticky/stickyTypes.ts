/**
 * 周期汇报便利贴 / 灵动草稿纸前后端共享数据结构定义。
 */
export type CycleMode = 'weekly' | 'daily' | 'biweekly' | 'none'

export interface StickyNoteItem {
  id: string
  text: string
  done: boolean
  note: string
  createdAt: number
  updatedAt: number
}

export interface CycleMilestone {
  id: string
  /** 星期几：1 = 周一 ... 7 = 周日 */
  weekday: number
  /** 24 小时制时间，如 "20:00" */
  time: string
  /** 节点名称，如 "小会" / "大会" */
  label: string
}

export interface CycleConfig {
  mode: CycleMode
  /** 周期归档截止星期（1 = 周一 ... 7 = 周日） */
  archiveWeekday: number
  /** 周期归档截止时间（HH:MM） */
  archiveTime: string
  milestones: CycleMilestone[]
}

export interface StickyArchiveRecord {
  id: string
  title: string
  rangeLabel: string
  archivedAt: number
  items: StickyNoteItem[]
}

export interface StickyCategory {
  id: string
  name: string
  cycle: CycleConfig
  periodStartedAt: number
  items: StickyNoteItem[]
  archives: StickyArchiveRecord[]
}

export interface StickyNotesStore {
  schemaVersion: number
  activeCategoryId: string
  categories: StickyCategory[]
}

export interface StickyWindowTarget {
  categoryId: string
  archiveId: string | null
}
