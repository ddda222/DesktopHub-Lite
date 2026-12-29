/**
 * 设置中控台外观与仪态同步辅助纯函数：
 * - 明确划定「外观与仪态（DesktopFeatures）」面板专属管辖字段，杜绝跨面板整包覆盖
 *   `motion` / `keepCapsuleVisible` / `autoCheckUpdates` / `showOrcaAccounts` / `orcaTrackedAccountIds`；
 * - 提供作用域内「恢复外观默认值」、最新快照局部 patch 合并与隐藏/重开保护判定。
 */
import type { IslandAppearance } from '@/lib/desktop/desktop'
import { normalizeTrackedAccountIds } from './orcaAccountSelection'

/** 外观与仪态面板（DesktopFeatures）独立管辖的 appearance 字段集合。 */
export const DESKTOP_APPEARANCE_OWNED_KEYS = [
  'scale',
  'opacity',
  'tint',
  'preset',
  'avoidFullscreen',
  'webgl',
  'hideFromCapture',
  'telemetryMode',
  'telemetryStyle',
  'telemetryNet',
  'telemetryCpu',
  'telemetryGpu',
  'telemetryMemory',
  'telemetryPeripherals',
  'showAppNames',
  'livingMotion',
  'particleEffects',
  'startupSplash',
  'showWeather',
  'showClock',
  'weatherCity',
  'weatherLat',
  'weatherLon'
] as const

export type DesktopOwnedAppearanceKey = (typeof DESKTOP_APPEARANCE_OWNED_KEYS)[number]

/** 从草稿中仅提取外观与仪态面板管辖的局部 patch，避免覆盖其他面板的独立字段。 */
export function pickDesktopOwnedAppearancePatch(
  draft: IslandAppearance
): Pick<IslandAppearance, DesktopOwnedAppearanceKey> {
  return {
    scale: draft.scale,
    opacity: draft.opacity,
    tint: draft.tint,
    preset: draft.preset,
    avoidFullscreen: draft.avoidFullscreen,
    webgl: draft.webgl,
    hideFromCapture: draft.hideFromCapture,
    telemetryMode: draft.telemetryMode,
    telemetryStyle: draft.telemetryStyle,
    telemetryNet: draft.telemetryNet,
    telemetryCpu: draft.telemetryCpu,
    telemetryGpu: draft.telemetryGpu,
    telemetryMemory: draft.telemetryMemory,
    telemetryPeripherals: draft.telemetryPeripherals,
    showAppNames: draft.showAppNames,
    livingMotion: draft.livingMotion !== false,
    particleEffects: draft.particleEffects === true,
    startupSplash: draft.startupSplash !== false,
    showWeather: draft.showWeather !== false,
    showClock: draft.showClock !== false,
    weatherCity: typeof draft.weatherCity === 'string' ? draft.weatherCity : '',
    weatherLat: typeof draft.weatherLat === 'number' && Number.isFinite(draft.weatherLat) ? draft.weatherLat : null,
    weatherLon: typeof draft.weatherLon === 'number' && Number.isFinite(draft.weatherLon) ? draft.weatherLon : null
  }
}

/** 计算外观与仪态面板自身管辖字段的变更签名（独立通道字段变更不污染本面板 dirty）。 */
export function buildDesktopAppearanceSignature(
  draft: IslandAppearance,
  anchor: string,
  hoverMs: number,
  leaveMs: number,
  reducedMotion: boolean
): string {
  return JSON.stringify([
    pickDesktopOwnedAppearancePatch(draft),
    anchor,
    hoverMs,
    leaveMs,
    reducedMotion
  ])
}

/** 基于最新 store 快照与默认值合并局部 patch，确保并发跨区修改互不覆写。 */
export function mergeAppearancePatch(
  defaults: IslandAppearance,
  latest: Partial<IslandAppearance> | null | undefined,
  patch: Partial<IslandAppearance>
): IslandAppearance {
  const merged: IslandAppearance = {
    ...defaults,
    ...(latest ?? {}),
    ...patch
  }
  merged.orcaTrackedAccountIds = normalizeTrackedAccountIds(merged.orcaTrackedAccountIds)
  merged.showOrcaAccounts = merged.showOrcaAccounts ?? true
  merged.particleEffects = merged.particleEffects === true
  merged.startupSplash = merged.startupSplash !== false
  return merged
}

/**
 * 作用域受限的「恢复外观默认值」：
 * 仅重置外观与微调字段，严格保留其他面板或独立通道的 `motion`、`keepCapsuleVisible`、
 * `autoCheckUpdates`、`showOrcaAccounts` 与 `orcaTrackedAccountIds`。
 */
export function buildScopedAppearanceReset(
  current: Partial<IslandAppearance>,
  defaults: IslandAppearance
): IslandAppearance {
  return {
    ...defaults,
    motion: current.motion ?? defaults.motion,
    keepCapsuleVisible: current.keepCapsuleVisible ?? defaults.keepCapsuleVisible,
    autoCheckUpdates: current.autoCheckUpdates ?? defaults.autoCheckUpdates,
    showOrcaAccounts: current.showOrcaAccounts ?? defaults.showOrcaAccounts,
    orcaTrackedAccountIds: normalizeTrackedAccountIds(
      current.orcaTrackedAccountIds ?? defaults.orcaTrackedAccountIds
    )
  }
}

/**
 * 独立设置窗隐藏后短时间重开时，若存在未落盘防抖任务、正在保存或合法脏草稿，
 * 必须跳过 `syncFromStore()`，避免用尚未刷新的旧 store 快照覆盖用户刚改的草稿。
 */
export function shouldSkipStoreResyncOnOpen(params: {
  hasPendingTimer: boolean
  saving: boolean
  dirty: boolean
  validSettings: boolean
}): boolean {
  return Boolean(params.hasPendingTimer || params.saving || (params.dirty && params.validSettings))
}
