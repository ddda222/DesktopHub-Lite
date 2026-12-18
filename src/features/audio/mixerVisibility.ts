/**
 * 灵动岛调音台显隐条目管理纯逻辑：
 * 原先散落在设置页空壳「调音台」Tab 中，现下沉到灵动岛展开态调音台面板右上角「管理显示项」抽屉，
 * 实现“用在哪就在哪管”，并保留跨设备/跨应用显隐与重名消歧逻辑的离线单测能力。
 */
import type { AudioDevice, AudioSnapshot, MixerVisibility } from '@/lib/desktop/types'

export type MixerVisibilityGroup = keyof MixerVisibility

export interface MixerVisibilityRow {
  id: string
  name: string
  visible: boolean
  missing: boolean
  sameName: boolean
}

export interface MixerVisibilitySummary {
  devices: MixerVisibilityRow[]
  apps: MixerVisibilityRow[]
  hiddenDeviceCount: number
  hiddenAppCount: number
  totalHiddenCount: number
  hasUnidentifiedSessions: boolean
}

function buildRows(
  group: MixerVisibilityGroup,
  detected: AudioDevice[],
  visibility: MixerVisibility,
  hasSnapshot: boolean
): MixerVisibilityRow[] {
  const hidden = visibility[group] ?? {}
  const available = new Map(detected.map(item => [item.id, item.name]))
  const names = new Map([...Object.entries(hidden), ...available])
  const counts = new Map<string, number>()
  for (const name of names.values()) {
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return Array.from(names, ([id, name]) => ({
    id,
    name,
    visible: !Object.hasOwn(hidden, id),
    missing: hasSnapshot && !available.has(id),
    sameName: (counts.get(name) ?? 0) > 1
  })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id))
}

/** 汇总当前快照与隐藏字典，输出调音台右上角管理抽屉所需的完整条目清单与隐藏计数。 */
export function buildMixerVisibilitySummary(
  snapshot: AudioSnapshot | null,
  visibility: MixerVisibility
): MixerVisibilitySummary {
  const detectedDevices = snapshot?.devices ?? []
  const detectedApps = (snapshot?.sessions ?? []).flatMap(row =>
    row.appKey ? [{ id: row.appKey, name: row.name }] : []
  )
  const hasSnapshot = snapshot !== null
  const devices = buildRows('devices', detectedDevices, visibility, hasSnapshot)
  const apps = buildRows('apps', detectedApps, visibility, hasSnapshot)
  const hiddenDeviceCount = Object.keys(visibility.devices ?? {}).length
  const hiddenAppCount = Object.keys(visibility.apps ?? {}).length
  return {
    devices,
    apps,
    hiddenDeviceCount,
    hiddenAppCount,
    totalHiddenCount: hiddenDeviceCount + hiddenAppCount,
    hasUnidentifiedSessions: Boolean(snapshot?.sessions.some(row => !row.appKey))
  }
}

/** 计算本地（非桌面预览模式）切换单个条目显隐后的新字典。 */
export function applyLocalMixerVisibilityToggle(
  current: MixerVisibility,
  group: MixerVisibilityGroup,
  item: Pick<AudioDevice, 'id' | 'name'>,
  visible: boolean
): MixerVisibility {
  const nextGroup = { ...(current[group] ?? {}) }
  if (visible) {
    delete nextGroup[item.id]
  } else {
    nextGroup[item.id] = item.name
  }
  return {
    ...current,
    [group]: nextGroup
  }
}
