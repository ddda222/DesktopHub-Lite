/**
 * 自定义主题 v1/v2/v3 JSON 导出、严格校验导入、兼容迁移与本地图片压缩工具。
 *
 * 依赖：./types、./presetsData、./registry、./runtimeState。
 */
import {
  MAX_THEME_JSON_CHARS,
  getCachedThemeAssetSync,
  isValidThemeAssetId,
  parseImageDataUrl,
  toThemeAssetExportEntry,
  type ThemeAssetExportEntry,
} from '@/lib/themeAssets'
import { collectReferencedAssetIds, normalizeThemeCustomV3, type ThemeCustomV3 } from '@/lib/themeCustomV3'
import { THEME_BASE_TEMPLATES } from './presetsData'
import { THEME_PARAM_GROUPS, THEME_PARAM_REGISTRY, normalizeThemeCustomVars } from './registry'
import { getLastActiveV3, loadThemeCustomV3 } from './runtimeState'
import type {
  CompressedBgImage,
  ExportThemeJsonOptions,
  ParsedThemeImportDocument,
  ThemeCustomVars,
  ThemeExportDocumentV3,
  ThemeExportGroup,
  ThemeExportItem,
  ThemeParamGroupId,
} from './types'

/** 格式化带本地时区偏移的 ISO 时间戳（如 2026-12-22T17:45:00+08:00） */
function formatLocalIsoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`
  )
}

/** 生成默认主题导出文件名：desktophub-theme-YYYYMMDD-HHmmss.json */
export function buildThemeExportFileName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `desktophub-theme-${stamp}.json`
}

/** 构造导出文档的去重 assets 表，确保任意图片 base64 仅出现一次。 */
function buildExportAssetsMap(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  extraAssets?: Record<string, ThemeAssetExportEntry>
): { assets: Record<string, ThemeAssetExportEntry>; mainAssetId: string } {
  const assets: Record<string, ThemeAssetExportEntry> = {}
  const registerEntry = (id: string, entry: ThemeAssetExportEntry) => {
    if (isValidThemeAssetId(id) && !(id in assets)) {
      assets[id] = entry
    }
  }
  if (extraAssets) {
    for (const [id, entry] of Object.entries(extraAssets)) {
      registerEntry(id, entry)
    }
  }

  let mainAssetId = isValidThemeAssetId(v3.backdropAssetId) ? v3.backdropAssetId : ''
  if (vars.bgImageDataUrl) {
    try {
      const parsed = parseImageDataUrl(vars.bgImageDataUrl)
      mainAssetId = parsed.id
      registerEntry(parsed.id, {
        mime: parsed.mime,
        width: 0,
        height: 0,
        bytes: parsed.bytes,
        sha256: parsed.sha256,
        data: parsed.base64,
      })
    } catch {
      // 忽略异常无效数据 URL
    }
  }

  for (const assetId of collectReferencedAssetIds(v3)) {
    if (assetId in assets) continue
    const cached = getCachedThemeAssetSync(assetId)
    if (cached) {
      registerEntry(cached.id, toThemeAssetExportEntry(cached))
    }
  }
  return { assets, mainAssetId }
}

/**
 * 导出自说明 v3 JSON：
 * - 保留顶层平铺 params（69 项，兼容旧版导入忽略新字段）；
 * - 图片统一去重存入顶层 assets 表（每张图仅出现 1 次，彻底消除双写体积翻倍）；
 * - 完整携带 v3 分区背景、按钮四态阴影、文字阴影、立体层次、控件、图标与图表配置。
 */
export function exportThemeCustomVarsDocument(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): ThemeExportDocumentV3 {
  const normalized = normalizeThemeCustomVars(vars)
  const rawV3 = options?.v3 ? normalizeThemeCustomV3(options.v3) : getLastActiveV3() ?? loadThemeCustomV3()
  const { assets, mainAssetId } = buildExportAssetsMap(normalized, rawV3, options?.assets)
  const exportV3: ThemeCustomV3 = {
    ...rawV3,
    backdropAssetId: mainAssetId || rawV3.backdropAssetId,
  }
  const exportParams: ThemeCustomVars = {
    ...normalized,
    bgImageDataUrl: '',
  }

  const baseTheme =
    options?.baseTheme === 'acrylic'
      ? 'acrylic'
      : options?.baseTheme === 'lumina'
        ? 'lumina'
        : options?.baseTheme === 'custom'
          ? 'custom'
          : 'dark'
  const groups = {} as Record<ThemeParamGroupId, ThemeExportGroup>

  for (const groupMeta of THEME_PARAM_GROUPS) {
    groups[groupMeta.id] = {
      label: groupMeta.label,
      items: {},
    }
  }

  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    const meta = THEME_PARAM_REGISTRY[key]
    const value = key === 'bgImageDataUrl' ? (mainAssetId ? `asset:${mainAssetId}` : '') : exportParams[key]
    const item: ThemeExportItem = {
      label: meta.label,
      value,
      cssVars: meta.cssVars,
      usedIn: meta.usedIn,
      format: meta.format,
    }
    if (meta.unit) item.unit = meta.unit
    if (meta.range) item.range = meta.range
    if (meta.options) item.options = meta.options
    if (key === 'bgImageDataUrl' && mainAssetId) {
      const entry = assets[mainAssetId]
      const kb = entry ? Math.max(1, Math.round(entry.bytes / 1024)) : 0
      item.note = `已去重存入顶层 assets['${mainAssetId}']（约 ${kb} KB），仅内嵌一份`
    }
    groups[meta.group].items[key] = item
  }

  const doc: ThemeExportDocumentV3 = {
    schemaVersion: 3,
    app: 'DesktopHub-Lite',
    exportedAt: formatLocalIsoTimestamp(options?.now),
    baseTheme,
    origin: baseTheme,
    baseTemplate: exportV3.baseTemplate,
    tone: exportV3.tone,
    groups,
    params: exportParams,
    v3: exportV3,
    assets,
  }
  const cleanName = typeof options?.presetName === 'string' ? options.presetName.trim() : ''
  if (cleanName) {
    doc.presetName = cleanName
  }
  return doc
}

export function exportThemeCustomVarsJson(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): string {
  return JSON.stringify(exportThemeCustomVarsDocument(vars, options), null, 2)
}

/**
 * 解析并严格校验导入的主题 JSON（支持 v3 / v2 / v1）：
 * - 校验 JSON 文本体积上限（4.5 MB），防止恶意超大文件卡死；
 * - 校验所有 assets 条目与内嵌 bgImageDataUrl 的魔数、体积上限（1.5 MB）与 SHA-256 完整性，拒绝静默丢图；
 * - v2 / v1 带图 JSON 自动去重升格至 v3.backdropAssetId + assets 表；
 * - v3 文档优先按 baseTemplate 叠加基础模板再应用参数覆盖。
 */
export function parseImportedThemeDocument(
  rawText: string,
  externalAssets?: Record<string, ThemeAssetExportEntry>
): ParsedThemeImportDocument {
  if (rawText.length > MAX_THEME_JSON_CHARS) {
    throw new Error('主题文件体积超过上限（最大 4.5 MB）')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error('JSON 语法无效，请检查文件内容')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('无效的 JSON 配置格式')
  }

  const obj = parsed as Record<string, unknown>
  const versionRaw = obj.schemaVersion
  const schemaVersion: 1 | 2 | 3 = versionRaw === 3 ? 3 : versionRaw === 2 ? 2 : 1
  const knownKeys = new Set<string>(Object.keys(THEME_PARAM_REGISTRY))
  const merged: Record<string, unknown> = {}
  let matchedCount = 0

  // v3 支持基于 baseTemplate（graphite / acrylic）铺设底座
  const baseTplKey =
    obj.baseTemplate === 'acrylic'
      ? 'acrylic'
      : obj.baseTemplate === 'graphite'
        ? 'graphite'
        : null
  if (schemaVersion === 3 && baseTplKey) {
    Object.assign(merged, THEME_BASE_TEMPLATES[baseTplKey].patch)
  }

  const applyRecord = (source: Record<string, unknown>) => {
    for (const [key, val] of Object.entries(source)) {
      if (knownKeys.has(key) && val !== undefined) {
        merged[key] = val
        matchedCount++
      }
    }
  }

  // ③ 旧版 v1：优先兼容 { theme: { ... } }，否则兼容顶层扁平对象
  if (obj.theme && typeof obj.theme === 'object' && !Array.isArray(obj.theme)) {
    applyRecord(obj.theme as Record<string, unknown>)
  } else {
    applyRecord(obj)
  }

  // ② v2/v3 顶层 params
  if (obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)) {
    applyRecord(obj.params as Record<string, unknown>)
  }

  // ① v2/v3 groups.*.items.*.value（最高优先级，支持手工修改标注区 value）
  let assetRefFromGroup = ''
  if (obj.groups && typeof obj.groups === 'object' && !Array.isArray(obj.groups)) {
    for (const groupVal of Object.values(obj.groups as Record<string, unknown>)) {
      if (!groupVal || typeof groupVal !== 'object' || Array.isArray(groupVal)) continue
      const items = (groupVal as Record<string, unknown>).items
      if (!items || typeof items !== 'object' || Array.isArray(items)) continue
      for (const [key, entry] of Object.entries(items as Record<string, unknown>)) {
        if (!knownKeys.has(key)) continue
        if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in entry) {
          const val = (entry as Record<string, unknown>).value
          if (val !== undefined) {
            if (key === 'bgImageDataUrl' && typeof val === 'string' && val.startsWith('asset:')) {
              const id = val.slice(6).trim()
              if (isValidThemeAssetId(id)) assetRefFromGroup = id
              matchedCount++
            } else {
              merged[key] = val
              matchedCount++
            }
          }
        }
      }
    }
  }

  if (matchedCount === 0 && !obj.v3) {
    throw new Error('未在 JSON 中找到有效的主题外观参数')
  }

  // 解析并校验顶层 assets 表（若有）；.dhtheme 包通过 externalAssets 合并包内文件条目
  const assets: Record<string, ThemeAssetExportEntry> = {}
  if (externalAssets) {
    for (const [assetId, entry] of Object.entries(externalAssets)) {
      if (isValidThemeAssetId(assetId)) {
        assets[assetId] = entry
      }
    }
  }
  if (obj.assets && typeof obj.assets === 'object' && !Array.isArray(obj.assets)) {
    for (const [assetId, rawEntry] of Object.entries(obj.assets as Record<string, unknown>)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new Error(`图片资产条目 ${assetId} 格式无效`)
      }
      const entry = rawEntry as Record<string, unknown>
      if (typeof entry.data !== 'string' || typeof entry.mime !== 'string') {
        // .dhtheme 包模式允许条目携带 file 路径并由 externalAssets / 缓存提供数据
        if (typeof entry.file === 'string' && entry.file.startsWith('assets/')) {
          const hitExternal =
            (isValidThemeAssetId(assetId) && assets[assetId]) ||
            (isValidThemeAssetId(assetId)
              ? (() => {
                  const cached = getCachedThemeAssetSync(assetId)
                  return cached ? toThemeAssetExportEntry(cached) : undefined
                })()
              : undefined)
          if (hitExternal) {
            assets[hitExternal.sha256.slice(0, 16)] = hitExternal
            continue
          }
        }
        throw new Error(`图片资产 ${assetId} 缺少 data 或 mime`)
      }
      const expectedSha = typeof entry.sha256 === 'string' ? entry.sha256 : undefined
      const dataUrl = `data:${entry.mime};base64,${entry.data}`
      const verified = parseImageDataUrl(dataUrl)
      if (expectedSha && expectedSha.trim().toLowerCase() !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 完整性校验失败（SHA-256 不一致）`)
      }
      if (isValidThemeAssetId(assetId) && assetId !== verified.id && assetId !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 与内容哈希不匹配`)
      }
      assets[verified.id] = {
        mime: verified.mime,
        width: typeof entry.width === 'number' && Number.isFinite(entry.width) ? Math.max(0, Math.round(entry.width)) : 0,
        height: typeof entry.height === 'number' && Number.isFinite(entry.height) ? Math.max(0, Math.round(entry.height)) : 0,
        bytes: verified.bytes,
        sha256: verified.sha256,
        data: verified.base64,
      }
    }
  }

  const normalizedV3 = normalizeThemeCustomV3(obj.v3)
  if (baseTplKey) normalizedV3.baseTemplate = baseTplKey
  if (obj.tone === 'light' || obj.tone === 'dark') normalizedV3.tone = obj.tone

  // 若旧 v1/v2 内嵌了 bgImageDataUrl，严格校验魔数并自动去重升格至 assets
  let inlineDataUrl = ''
  if (typeof merged.bgImageDataUrl === 'string' && merged.bgImageDataUrl.trim()) {
    const rawBg = merged.bgImageDataUrl.trim()
    if (rawBg.startsWith('asset:')) {
      const id = rawBg.slice(6).trim()
      if (isValidThemeAssetId(id)) normalizedV3.backdropAssetId = id
      merged.bgImageDataUrl = ''
    } else {
      const verified = parseImageDataUrl(rawBg)
      inlineDataUrl = verified.dataUrl
      normalizedV3.backdropAssetId = verified.id
      if (!(verified.id in assets)) {
        assets[verified.id] = {
          mime: verified.mime,
          width: 0,
          height: 0,
          bytes: verified.bytes,
          sha256: verified.sha256,
          data: verified.base64,
        }
      }
      merged.bgImageDataUrl = inlineDataUrl
    }
  }

  if (!normalizedV3.backdropAssetId && assetRefFromGroup) {
    normalizedV3.backdropAssetId = assetRefFromGroup
  }

  const normalizedVars = normalizeThemeCustomVars({ ...merged, enabled: true })
  if (!normalizedVars.bgImageDataUrl && normalizedV3.backdropAssetId) {
    const hit = assets[normalizedV3.backdropAssetId]
    if (hit) {
      normalizedVars.bgImageDataUrl = `data:${hit.mime};base64,${hit.data}`
    }
  }

  return {
    schemaVersion,
    vars: normalizedVars,
    v3: normalizedV3,
    assets,
  }
}

/** 解析并规范化导入的 JSON 配置（返回兼容的 ThemeCustomVars）。 */
export function parseImportedThemeCustomVarsJson(rawText: string): ThemeCustomVars {
  return parseImportedThemeDocument(rawText).vars
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('无法解码图片文件'))
    }
    img.src = objectUrl
  })
}

function renderToDataUrl(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const srcW = img.naturalWidth || img.width
  const srcH = img.naturalHeight || img.height
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1))
  const width = Math.max(1, Math.round(srcW * scale))
  const height = Math.max(1, Math.round(srcH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 压缩')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  let dataUrl = canvas.toDataURL('image/webp', quality)
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }
  return { dataUrl, width, height }
}

/**
 * 使用离屏 Canvas 将本地图片压缩至适配 WebView2 localStorage 配额的尺寸与体积。
 * 默认限制长边 <= 1280px，WebP/JPEG 质量 0.84；若结果仍偏大则自动二阶压缩。
 */
export async function compressBackgroundImageFile(file: File): Promise<CompressedBgImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（PNG / JPG / WebP）')
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('图片体积超过 25 MB，请先裁剪或压缩后再导入')
  }

  const img = await loadImageElement(file)
  let result = renderToDataUrl(img, 1280, 0.84)
  if (result.dataUrl.length > 900_000) {
    result = renderToDataUrl(img, 960, 0.74)
  }
  if (result.dataUrl.length > 1_400_000) {
    result = renderToDataUrl(img, 768, 0.68)
  }

  const base64Part = result.dataUrl.split(',')[1] ?? ''
  const bytes = Math.round((base64Part.length * 3) / 4)
  return { ...result, bytes }
}

export function estimateDataUrlBytes(dataUrl: string): number {
  if (!dataUrl) return 0
  const base64Part = dataUrl.split(',')[1] ?? ''
  return Math.round((base64Part.length * 3) / 4)
}
