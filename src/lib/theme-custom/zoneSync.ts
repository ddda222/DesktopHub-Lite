/**
 * 全局背景操作与 5 大分区（collapsed / expanded / settings / popover / windows）的纯函数联动工具。
 *
 * 严格处于 theme-custom 子模块 DAG 底层（仅依赖 themeCustomV3 与 ./types），
 * 用于解决预设对分区写死独立背景图/参数后，用户在「背景与图片」换图、清图、切模式或调参时被遮蔽的问题。
 */
import {
  THEME_ZONE_IDS,
  type ThemeCustomV3,
  type ThemeZoneId,
  type ThemeZoneSpec,
} from '@/lib/themeCustomV3'
import type { ThemeBgMode } from './types'

/** 替换全局背景图时同步解除覆写的主壁纸承载分区（保留 collapsed 与 popover 的非图片风格）。 */
const PRIMARY_BACKDROP_ZONES: readonly ThemeZoneId[] = ['expanded', 'settings', 'windows']

export type ZoneGlobalParamPatch = Partial<
  Pick<
    ThemeZoneSpec,
    | 'fit'
    | 'posX'
    | 'posY'
    | 'scale'
    | 'imageOpacity'
    | 'dim'
    | 'imageBlur'
    | 'tintColor'
    | 'tintOpacity'
  >
>

export interface ZoneSyncResult {
  zones: ThemeCustomV3['zones']
  syncedZoneIds: ThemeZoneId[]
}

/** 统计当前启用了独立覆盖（source !== 'inherit'）的分区数量。 */
export function countOverriddenZones(zones: ThemeCustomV3['zones']): number {
  let count = 0
  for (const id of THEME_ZONE_IDS) {
    if (zones[id].source !== 'inherit') count += 1
  }
  return count
}

/**
 * 更换全局背景图时联动同步分区：
 * - 所有当前为 `source === 'image'` 的分区一律回退为 `inherit` 并清空旧 `assetId`；
 * - 主壁纸承载分区（expanded / settings / windows）若当前非 `inherit`，也同步回退为 `inherit` 以立刻显现新图；
 * - 保留 collapsed（如渐变/纯色）与 popover（如纯色/渐变）的非图片风格不被意外冲掉。
 */
export function syncZonesForGlobalImageReplace(zones: ThemeCustomV3['zones']): ZoneSyncResult {
  const nextZones = { ...zones }
  const syncedZoneIds: ThemeZoneId[] = []
  for (const id of THEME_ZONE_IDS) {
    const spec = zones[id]
    const shouldSync =
      spec.source === 'image' ||
      (PRIMARY_BACKDROP_ZONES.includes(id) && spec.source !== 'inherit')
    if (shouldSync) {
      nextZones[id] = { ...spec, source: 'inherit', assetId: '' }
      syncedZoneIds.push(id)
    }
  }
  return { zones: nextZones, syncedZoneIds }
}

/** 清除全局背景图时，同步清空所有图片型分区覆盖，防止旧图残留霸屏。 */
export function syncZonesForGlobalImageClear(zones: ThemeCustomV3['zones']): ZoneSyncResult {
  const nextZones = { ...zones }
  const syncedZoneIds: ThemeZoneId[] = []
  for (const id of THEME_ZONE_IDS) {
    const spec = zones[id]
    if (spec.source === 'image') {
      nextZones[id] = { ...spec, source: 'inherit', assetId: '' }
      syncedZoneIds.push(id)
    }
  }
  return { zones: nextZones, syncedZoneIds }
}

/** 切换全局背景模式时，若切离 image，则解除所有图片型分区覆盖以立即生效。 */
export function syncZonesForGlobalModeSwitch(
  zones: ThemeCustomV3['zones'],
  nextMode: ThemeBgMode
): ZoneSyncResult {
  if (nextMode === 'image') {
    return { zones, syncedZoneIds: [] }
  }
  return syncZonesForGlobalImageClear(zones)
}

/**
 * 调节全局图片参数（填充、位置、缩放、不透明度、暗化、模糊、调色罩）时，
 * 同步写入全部当前为 `source === 'image'` 的分区，同时保留各分区自身独立的 `assetId`。
 */
export function syncImageZonesWithGlobalParam(
  zones: ThemeCustomV3['zones'],
  patch: ZoneGlobalParamPatch
): ThemeCustomV3['zones'] {
  let changed = false
  const nextZones = { ...zones }
  for (const id of THEME_ZONE_IDS) {
    const spec = zones[id]
    if (spec.source === 'image') {
      nextZones[id] = { ...spec, ...patch }
      changed = true
    }
  }
  return changed ? nextZones : zones
}

/** 将全部 5 个分区一键恢复为跟随全局（source = 'inherit' 并清空 assetId）。 */
export function resetAllZonesToInherit(zones: ThemeCustomV3['zones']): ThemeCustomV3['zones'] {
  const nextZones = { ...zones }
  for (const id of THEME_ZONE_IDS) {
    nextZones[id] = { ...zones[id], source: 'inherit', assetId: '' }
  }
  return nextZones
}
