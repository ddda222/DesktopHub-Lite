/**
 * 灵动岛调音台显隐条目管理纯逻辑：
 * 原先散落在设置页空壳「调音台」Tab 中，现下沉到灵动岛展开态调音台面板右上角「管理显示项」抽屉，
 * 实现“用在哪就在哪管”，并保留跨设备/跨应用显隐与重名消歧逻辑的离线单测能力。
 */
import type { AudioDevice, AudioSession, AudioSnapshot, MixerVisibility } from '@/lib/desktop/types'

export interface VisibleAudioSessionEntry {
  session: AudioSession
  /** 仅当同名非系统应用同时出现在多个输出设备上时填充设备短名以作区分。 */
  deviceHint?: string
}

function normalizeAudioDeviceLabel(name: string): string {
  return name.replace(/\s+/g, ' ').replace(/\s+\)/g, ')').trim()
}

/**
 * 应用显隐字典的键：有 appKey 用 appKey；后端拿不到进程标识（appKey 为 null）时退回按名称归档（`name:<名称>`），
 * 否则这类会话既永远显示、又进不了管理抽屉。名称也为空时返回 null（无法管理，始终显示）。
 */
export function resolveMixerAppKey(row: Pick<AudioSession, 'appKey' | 'name'>): string | null {
  const key = (row.appKey ?? '').trim()
  if (key) return key
  const name = row.name.trim()
  return name ? `name:${name}` : null
}

function isSystemSoundsSession(row: AudioSession): boolean {
  const key = (row.appKey ?? '').trim().toLowerCase()
  const name = row.name.trim()
  return key === 'system-sounds' || name === '系统声音'
}

function pickPreferredSession(
  candidate: AudioSession,
  current: AudioSession,
  defaultDeviceId: string | null
): AudioSession {
  const candDefault = defaultDeviceId !== null && candidate.deviceId === defaultDeviceId
  const currDefault = defaultDeviceId !== null && current.deviceId === defaultDeviceId
  if (candDefault !== currDefault) return candDefault ? candidate : current
  if (Boolean(candidate.active) !== Boolean(current.active)) {
    return candidate.active ? candidate : current
  }
  if (Boolean(candidate.muted) !== Boolean(current.muted)) {
    return !candidate.muted ? candidate : current
  }
  return current
}

/**
 * 过滤并去重调音台可见会话：
 * - 先剔除已隐藏的设备与应用；
 * - 跨所有激活设备将「系统声音」折叠为最多 1 行（默认输出设备 > 活跃发声 > 未静音 > 首条）；
 * - 同一输出设备内同一应用重复会话折叠为 1 行；
 * - 若同一非系统应用同时出现在多个输出设备上，保留各自滑轨并标注简洁设备短名。
 */
export function selectVisibleAudioSessions(
  sessions: readonly AudioSession[],
  devices: readonly AudioDevice[],
  visibility: MixerVisibility
): VisibleAudioSessionEntry[] {
  const hiddenDevices = visibility.devices ?? {}
  const hiddenApps = visibility.apps ?? {}
  const filtered = sessions.filter((row) => {
    if (Object.hasOwn(hiddenDevices, row.deviceId)) return false
    const appKey = resolveMixerAppKey(row)
    return appKey === null || !Object.hasOwn(hiddenApps, appKey)
  })

  const defaultDeviceId = devices.find((dev) => dev.isDefault)?.id ?? null
  let preferredSystemSession: AudioSession | null = null
  const byDeviceApp = new Map<string, AudioSession>()
  const appOrder: string[] = []

  for (const row of filtered) {
    if (isSystemSoundsSession(row)) {
      preferredSystemSession = preferredSystemSession
        ? pickPreferredSession(row, preferredSystemSession, defaultDeviceId)
        : row
      continue
    }
    const appIdentity = (row.appKey ?? '').trim().toLowerCase() || row.name.trim().toLowerCase()
    const dedupKey = `${row.deviceId}\n${appIdentity}`
    const existing = byDeviceApp.get(dedupKey)
    if (existing) {
      byDeviceApp.set(dedupKey, pickPreferredSession(row, existing, defaultDeviceId))
    } else {
      byDeviceApp.set(dedupKey, row)
      appOrder.push(dedupKey)
    }
  }

  const dedupedApps = appOrder.map((key) => byDeviceApp.get(key)!)
  const deviceCountsByApp = new Map<string, Set<string>>()
  for (const row of dedupedApps) {
    const appIdentity = (row.appKey ?? '').trim().toLowerCase() || row.name.trim().toLowerCase()
    let devSet = deviceCountsByApp.get(appIdentity)
    if (!devSet) {
      devSet = new Set()
      deviceCountsByApp.set(appIdentity, devSet)
    }
    devSet.add(row.deviceId)
  }

  const result: VisibleAudioSessionEntry[] = dedupedApps.map((session) => {
    const appIdentity = (session.appKey ?? '').trim().toLowerCase() || session.name.trim().toLowerCase()
    const multiDevice = (deviceCountsByApp.get(appIdentity)?.size ?? 0) > 1
    if (!multiDevice) return { session }
    const shortDev = normalizeAudioDeviceLabel(session.deviceName)
      .replace(/\s*\([^)]*\)\s*$/g, '')
      .trim()
    return {
      session,
      deviceHint: shortDev || normalizeAudioDeviceLabel(session.deviceName)
    }
  })

  if (preferredSystemSession) {
    result.push({ session: preferredSystemSession })
  }
  return result
}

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
  const detectedApps = (snapshot?.sessions ?? []).flatMap(row => {
    const id = resolveMixerAppKey(row)
    return id ? [{ id, name: row.name }] : []
  })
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
