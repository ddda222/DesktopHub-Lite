/**
 * `.dhtheme` 带图单文件主题包前端导入/导出与安全桥接。
 *
 * 约定：
 * - 直接通过 `@tauri-apps/api/core` 的 `invoke` 调用 Rust 命令，不改动 `src/lib/desktop/*`；
 * - 导出时复用 `exportThemeCustomVarsDocument` 与 `collectReferencedAssetIds`；
 * - 导入时将 Rust 校验落盘后的 `assetMap` 回填内存缓存，再交给 `upsertImportedThemePreset`
 *   无缝注册为预设并立即生效。
 */
import { invoke } from '@tauri-apps/api/core'
import {
  isValidThemeAssetId,
  loadThemeAsset,
  toThemeAssetExportEntry,
  type ThemeAssetExportEntry,
} from '@/lib/themeAssets'
import {
  collectReferencedAssetIds,
  exportThemeCustomVarsDocument,
  upsertImportedThemePreset,
  type ThemeCustomPreset,
  type ThemeCustomPresetStore,
  type ThemeCustomV3,
  type ThemeCustomVars,
} from '@/lib/themeCustomVars'

export interface ThemePackAssetMeta {
  id: string
  mime: string
  ext?: string
  sha256: string
  bytes: number
  fileName?: string
}

export interface ThemePackExportResult {
  cancelled: boolean
  packPath: string | null
  fileSize: number
  assetCount: number
}

export interface ThemePackImportResult {
  cancelled: boolean
  packPath: string | null
  fileName: string | null
  themeJson: Record<string, unknown> | null
  assetMap: Record<string, ThemePackAssetMeta>
  assetCount: number
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 生成默认 `.dhtheme` 导出文件名：`desktophub-theme-YYYYMMDD-HHmmss.dhtheme`。 */
export function buildThemePackExportFileName(presetName?: string, date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  const safeName = (presetName ?? '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '')
    .slice(0, 24)
  return safeName ? `desktophub-${safeName}-${stamp}.dhtheme` : `desktophub-theme-${stamp}.dhtheme`
}

/**
 * 将 `.dhtheme` 解包后的 `theme.json`（含 `file: "assets/..."` 引用）与本地落盘资产表
 * 还原为带完整 `data` 的标准 v3 JSON 字符串，供 `upsertImportedThemePreset` 校验入库。
 */
export async function hydrateThemePackImportDocument(
  themeJson: Record<string, unknown>,
  assetMap: Record<string, ThemePackAssetMeta>
): Promise<string> {
  const cloned: Record<string, unknown> = structuredClone(themeJson)
  const rawAssets =
    cloned.assets && typeof cloned.assets === 'object' && !Array.isArray(cloned.assets)
      ? (cloned.assets as Record<string, Record<string, unknown>>)
      : {}
  const hydratedAssets: Record<string, ThemeAssetExportEntry> = {}

  const ids = new Set<string>([...Object.keys(assetMap), ...Object.keys(rawAssets)])
  for (const id of ids) {
    if (!isValidThemeAssetId(id)) continue
    const loaded = await loadThemeAsset(id)
    if (!loaded) {
      throw new Error(`未能加载主题包图片资产：${id}`)
    }
    const meta = rawAssets[id]
    const width =
      meta && typeof meta.width === 'number' && Number.isFinite(meta.width)
        ? Math.max(0, Math.round(meta.width))
        : loaded.width
    const height =
      meta && typeof meta.height === 'number' && Number.isFinite(meta.height)
        ? Math.max(0, Math.round(meta.height))
        : loaded.height
    hydratedAssets[loaded.id] = {
      ...toThemeAssetExportEntry(loaded),
      width,
      height,
    }
  }

  cloned.assets = hydratedAssets
  delete cloned.assetFiles
  return JSON.stringify(cloned)
}

/** 导出当前自定义主题及全部引用图片为 `.dhtheme` 单文件主题包。 */
export async function exportThemePack(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  options?: { baseTheme?: string; presetName?: string; targetPath?: string }
): Promise<ThemePackExportResult> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面端支持导出 .dhtheme 主题包')
  }
  const doc = exportThemeCustomVarsDocument(vars, {
    baseTheme: options?.baseTheme,
    presetName: options?.presetName,
    v3,
  })
  const assetIds = collectReferencedAssetIds(doc.v3)
  const defaultName = buildThemePackExportFileName(options?.presetName)
  return invoke<ThemePackExportResult>('theme_pack_export', {
    themeJson: doc,
    assetIds,
    defaultName,
    targetPath: options?.targetPath ?? null,
  })
}

/** 导入 `.dhtheme` 主题包：校验落盘后自动注册为新预设并立即生效。 */
export async function importThemePack(
  packPath?: string
): Promise<
  | { cancelled: true }
  | {
      cancelled: false
      preset: ThemeCustomPreset
      store: ThemeCustomPresetStore
      vars: ThemeCustomVars
      v3: ThemeCustomV3
      assetCount: number
      storageWarning?: string
    }
> {
  if (!isTauriRuntime()) {
    throw new Error('仅桌面端支持导入 .dhtheme 主题包')
  }
  const result = await invoke<ThemePackImportResult>('theme_pack_import', {
    packPath: packPath ?? null,
  })
  if (result.cancelled || !result.themeJson) {
    return { cancelled: true }
  }
  const rawText = await hydrateThemePackImportDocument(result.themeJson, result.assetMap ?? {})
  const imported = upsertImportedThemePreset(rawText, result.fileName ?? 'theme.dhtheme')
  return {
    cancelled: false,
    ...imported,
    assetCount: result.assetCount,
  }
}
