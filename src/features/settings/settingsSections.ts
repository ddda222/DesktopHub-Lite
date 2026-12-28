/**
 * 设置窗口 6+1 分组定义与旧分区向后兼容归一化。
 */
import type { IconName } from '@/components/icon-data'
import type { SettingsSection } from '@/lib/desktop/desktop'

/** 新版 6+1 主控分区 ID */
export type WorkbenchSectionId =
  | 'appearance'
  | 'notifications'
  | 'takeover'
  | 'apps'
  | 'clipboard'
  | 'translation'
  | 'system'
  | 'pack'

/** 外观热区标识（保持导出以兼容旧引用） */
export type InstrumentZoneId = 'surface' | 'wings' | 'rail' | 'orca'

/** 导航栏三大分组 ID */
export type NavGroupId = 'cockpit' | 'tools' | 'developer'

export interface SettingsNavItem {
  id: WorkbenchSectionId
  label: string
  icon: IconName
  group: NavGroupId
}

export interface SettingsNavGroup {
  id: NavGroupId
  label: string
  secondary?: boolean
  items: SettingsNavItem[]
}

/** 极简 6+1 导航结构：常规 / 工具 / 底部分隔置底项（打包与联调） */
export const SETTINGS_NAV_GROUPS: readonly SettingsNavGroup[] = [
  {
    id: 'cockpit',
    label: '常规',
    items: [
      { id: 'appearance', label: '外观', icon: 'appearance', group: 'cockpit' },
      { id: 'notifications', label: '通知与智能体', icon: 'bell', group: 'cockpit' },
      { id: 'takeover', label: '系统接管', icon: 'sliders', group: 'cockpit' },
      { id: 'apps', label: '应用与快捷键', icon: 'grid', group: 'cockpit' }
    ]
  },
  {
    id: 'tools',
    label: '工具',
    items: [
      { id: 'clipboard', label: '剪贴板与短语', icon: 'clipboard', group: 'tools' },
      { id: 'translation', label: '模型与翻译', icon: 'translate', group: 'tools' },
      { id: 'system', label: '系统与数据', icon: 'settings', group: 'tools' }
    ]
  },
  {
    id: 'developer',
    label: '',
    secondary: true,
    items: [
      { id: 'pack', label: '打包与联调', icon: 'terminal', group: 'developer' }
    ]
  }
] as const

export const SETTINGS_NAV_ITEMS: readonly SettingsNavItem[] = SETTINGS_NAV_GROUPS.flatMap(g => g.items)

/** 将历史或外部传入的 SettingsSection 归一化到新版 6+1 分区 ID。 */
export function normalizeSettingsSection(section: SettingsSection | string | null | undefined): WorkbenchSectionId {
  switch (section) {
    case 'appearance':
    case 'general':
    case 'audio':
      return 'appearance'
    case 'notifications':
    case 'approvals':
    case 'mail':
      return 'notifications'
    case 'takeover':
      return 'takeover'
    case 'apps':
      return 'apps'
    case 'clipboard':
      return 'clipboard'
    case 'translation':
      return 'translation'
    case 'system':
      return 'system'
    case 'pack':
      return 'pack'
    default:
      return 'appearance'
  }
}
