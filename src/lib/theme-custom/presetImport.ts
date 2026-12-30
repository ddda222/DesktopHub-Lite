/**
 * 主题 JSON 导入入库（仅设置窗口使用）。
 *
 * 从 presetStore 拆出，使 importExport 解析器不进入各窗口启动时同步加载的入口包；
 * 对外仍经 `@/lib/themeCustomVars` 聚合导出，调用方无需修改。
 */
import { putCachedThemeAssetSync, saveThemeAssetFromExportEntry } from '@/lib/themeAssets'
import type { ThemeCustomV3 } from '@/lib/themeCustomV3'
import { parseImportedThemeDocument } from './importExport'
import {
  createPresetId,
  extractImportedPresetName,
  loadThemeCustomPresets,
  makeUniquePresetName,
  saveThemeCustomPresets,
  saveThemeCustomVarsWithStatus,
} from './presetStore'
import type { ThemeCustomPreset, ThemeCustomPresetStore, ThemeCustomVars } from './types'

/** 导入 JSON（兼容 v3/v2/v1）并同步写入内存资产缓存、保存为新预设、立刻激活并跨窗口同步。 */
export function upsertImportedThemePreset(
  rawText: string,
  fileName?: string
): {
  preset: ThemeCustomPreset
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
} {
  const imported = parseImportedThemeDocument(rawText)
  for (const [assetId, entry] of Object.entries(imported.assets)) {
    putCachedThemeAssetSync({
      id: assetId,
      mime: entry.mime,
      base64: entry.data,
      dataUrl: `data:${entry.mime};base64,${entry.data}`,
      sha256: entry.sha256,
      bytes: entry.bytes,
      width: entry.width,
      height: entry.height,
      createdAt: Date.now(),
    })
  }
  const current = loadThemeCustomPresets()
  const rawName = extractImportedPresetName(rawText, fileName)
  const uniqueName = makeUniquePresetName(rawName, current.presets)
  const preset: ThemeCustomPreset = {
    id: createPresetId(),
    name: uniqueName,
    vars: { ...imported.vars, enabled: true },
    v3: imported.v3,
    updatedAt: Date.now(),
    source: 'imported',
  }
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: preset.id,
    presets: [preset, ...current.presets],
  }
  const savedPresets = saveThemeCustomPresets(nextStore)
  const savedVars = saveThemeCustomVarsWithStatus(preset.vars, {
    immediate: true,
    forceInlineAssets: true,
    v3: imported.v3,
  })
  return {
    preset,
    store: savedPresets.store,
    vars: savedVars.vars,
    v3: savedVars.v3,
    storageWarning: savedVars.storageWarning ?? savedPresets.storageWarning,
  }
}

/** 异步导入主题 JSON：在同步入库基础上等待 Rust 文件/IndexedDB 完整落盘并反馈任何配额/写入警告。 */
export async function upsertImportedThemePresetAsync(
  rawText: string,
  fileName?: string
): Promise<{
  preset: ThemeCustomPreset
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
}> {
  const imported = parseImportedThemeDocument(rawText)
  const warnings: string[] = []
  for (const [assetId, entry] of Object.entries(imported.assets)) {
    const res = await saveThemeAssetFromExportEntry(entry, assetId)
    if (res.storageWarning) warnings.push(res.storageWarning)
  }
  const syncRes = upsertImportedThemePreset(rawText, fileName)
  if (syncRes.storageWarning) warnings.push(syncRes.storageWarning)
  return {
    ...syncRes,
    storageWarning: warnings.length > 0 ? warnings[0] : undefined,
  }
}
