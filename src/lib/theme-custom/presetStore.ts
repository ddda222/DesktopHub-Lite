/**
 * 自定义主题防抖落盘、预设库 CRUD、迁移与跨窗口实时同步。
 *
 * 依赖：./types、./presetsData、./registry、./runtimeState、./applyVars、./importExport。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'
import {
  getCachedThemeAssetSync,
  isValidThemeAssetId,
  putCachedThemeAssetSync,
  saveThemeAssetFromExportEntry,
  type ThemeAssetRecord,
} from '@/lib/themeAssets'
import {
  DEFAULT_THEME_CUSTOM_V3,
  collectReferencedAssetIds,
  createDefaultThemeCustomV3,
  hasThemeVariants,
  normalizeThemeCustomV3,
  type ThemeCustomV3,
} from '@/lib/themeCustomV3'
import { applyThemeCustomVars } from './applyVars'
import { BUILTIN_THEME_PRESETS, isBuiltinThemePresetId } from './builtinPresets'
import { initElementPicker } from './elementPicker'
import { parseImportedThemeDocument } from './importExport'
import { DEFAULT_THEME_CUSTOM_VARS } from './presetsData'
import { normalizeImageDataUrl, normalizeThemeCustomVars } from './registry'
import {
  getLastActiveV3,
  getLastPersistedBgImage,
  loadThemeCustomV3,
  loadThemeCustomVars,
  readStoredBgImage,
  setLastActiveV3,
  setLastActiveVars,
  setLastPersistedBgImage,
} from './runtimeState'
import {
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_MIGRATED_STORAGE_KEY,
  THEME_CUSTOM_PRESETS_STORAGE_KEY,
  THEME_CUSTOM_PRESET_BG_PREFIX,
  THEME_CUSTOM_SYNC_DEBOUNCE_MS,
  THEME_CUSTOM_V3_STORAGE_KEY,
  THEME_CUSTOM_VARS_EVENT,
  THEME_CUSTOM_VARS_STORAGE_KEY,
  WINDOW_SYNC_SENDER_ID,
  type SaveThemeCustomOptions,
  type SaveThemeCustomResult,
  type ThemeCustomPreset,
  type ThemeCustomPresetSource,
  type ThemeCustomPresetStore,
  type ThemeCustomSyncPayload,
  type ThemeCustomVars,
} from './types'

const MAX_INLINE_SYNC_ASSET_BYTES = 3 * 1024 * 1024

let pendingPersistVars: ThemeCustomVars | null = null
let pendingPersistV3: ThemeCustomV3 | null = null
let pendingForceInlineAssets = false
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null
let pendingStorageWarningHandler: ((warning: string) => void) | undefined
let lastBroadcastAssetSignature = ''
let pageHideBound = false
let syncInitialized = false

function clearPendingPersistTimer(): void {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
    pendingPersistTimer = null
  }
  pendingPersistVars = null
  pendingPersistV3 = null
  pendingForceInlineAssets = false
  pendingStorageWarningHandler = undefined
}

function collectInlineAssetsForBroadcast(
  v3: ThemeCustomV3,
  forceInlineAssets: boolean
): ThemeAssetRecord[] | undefined {
  const refIds = collectReferencedAssetIds(v3)
  if (refIds.length === 0) {
    lastBroadcastAssetSignature = ''
    return undefined
  }
  const sig = [...refIds].sort().join(',')
  if (!forceInlineAssets && sig === lastBroadcastAssetSignature) {
    return undefined
  }
  const collected: ThemeAssetRecord[] = []
  let totalBytes = 0
  for (const id of refIds) {
    const rec = getCachedThemeAssetSync(id)
    if (!rec) continue
    if (totalBytes + rec.bytes > MAX_INLINE_SYNC_ASSET_BYTES) break
    collected.push(rec)
    totalBytes += rec.bytes
  }
  if (collected.length === refIds.length) {
    lastBroadcastAssetSignature = sig
  }
  return collected.length > 0 ? collected : undefined
}

function persistAndBroadcastNow(
  normalized: ThemeCustomVars,
  normalizedV3: ThemeCustomV3,
  forceInlineAssets = false
): SaveThemeCustomResult {
  let storageWarning: string | undefined
  let bgImageInStorage = false
  if (typeof window !== 'undefined') {
    // 1) 背景大图独立 try/catch，触及 localStorage 配额时绝不连坐轻量 vars/v3 写入，并清理残留脏图
    if (normalized.bgImageDataUrl !== getLastPersistedBgImage()) {
      try {
        if (normalized.bgImageDataUrl) {
          window.localStorage.setItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY, normalized.bgImageDataUrl)
        } else {
          window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
        }
        setLastPersistedBgImage(normalized.bgImageDataUrl)
        bgImageInStorage = true
      } catch {
        try {
          window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
        } catch {
          // 忽略清理异常
        }
        setLastPersistedBgImage('')
        bgImageInStorage = false
        if (!normalizedV3.backdropAssetId) {
          storageWarning = '本地存储空间不足，已仅应用于当前窗口'
        }
      }
    } else {
      bgImageInStorage = true
    }

    // 2) 轻量参数单独落盘（先写 v3 再写 vars，降低 storage 事件读到撕裂态的概率）
    try {
      const lightVars: ThemeCustomVars = { ...normalized, bgImageDataUrl: '' }
      window.localStorage.setItem(THEME_CUSTOM_V3_STORAGE_KEY, JSON.stringify(normalizedV3))
      window.localStorage.setItem(THEME_CUSTOM_VARS_STORAGE_KEY, JSON.stringify(lightVars))
    } catch {
      storageWarning = '本地存储空间不足，已仅应用于当前窗口'
    }
  }
  const inlineAssets = collectInlineAssetsForBroadcast(normalizedV3, forceInlineAssets)
  const backdropCoveredByInline = Boolean(
    normalizedV3.backdropAssetId &&
      inlineAssets?.some((asset) => asset.id === normalizedV3.backdropAssetId)
  )
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: bgImageInStorage || backdropCoveredByInline ? { ...normalized, bgImageDataUrl: '' } : normalized,
    v3: normalizedV3,
    bgImageInStorage,
    ...(inlineAssets ? { inlineAssets } : {}),
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return { vars: normalized, v3: normalizedV3, storageWarning }
}

/** 立即冲刷待防抖的持久化与跨窗广播（关窗或组件卸载前调用防丢改动）。 */
export function flushPendingThemeCustomVars(): void {
  if (!pendingPersistVars) return
  const next = pendingPersistVars
  const nextV3 = pendingPersistV3 ?? getLastActiveV3() ?? createDefaultThemeCustomV3()
  const forceInline = pendingForceInlineAssets
  const warnCb = pendingStorageWarningHandler
  clearPendingPersistTimer()
  const res = persistAndBroadcastNow(next, nextV3, forceInline)
  if (res.storageWarning && warnCb) {
    warnCb(res.storageWarning)
  }
}

function ensurePageHideFlush(): void {
  if (pageHideBound || typeof window === 'undefined') return
  pageHideBound = true
  window.addEventListener('pagehide', () => flushPendingThemeCustomVars())
}

export function saveAndBroadcastThemeCustomVars(vars: ThemeCustomVars, v3?: ThemeCustomV3): ThemeCustomVars {
  return saveThemeCustomVarsWithStatus(vars, { immediate: true, v3 }).vars
}

export function saveThemeCustomVarsWithStatus(
  vars: ThemeCustomVars,
  options?: SaveThemeCustomOptions
): SaveThemeCustomResult {
  const normalized = normalizeThemeCustomVars(vars)
  const normalizedV3 = options?.v3
    ? normalizeThemeCustomV3(options.v3)
    : getLastActiveV3() ?? loadThemeCustomV3()
  // 当前窗口立即应用 CSS 变量保证跟手，持久化与跨窗广播支持 120ms 尾触发合并防抖
  applyThemeCustomVars(normalized, normalizedV3)

  if (options?.immediate) {
    clearPendingPersistTimer()
    return persistAndBroadcastNow(normalized, normalizedV3, Boolean(options.forceInlineAssets))
  }

  ensurePageHideFlush()
  pendingPersistVars = normalized
  pendingPersistV3 = normalizedV3
  pendingForceInlineAssets = pendingForceInlineAssets || Boolean(options?.forceInlineAssets)
  pendingStorageWarningHandler = options?.onStorageWarning
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
  }
  pendingPersistTimer = setTimeout(() => {
    flushPendingThemeCustomVars()
  }, THEME_CUSTOM_SYNC_DEBOUNCE_MS)

  return { vars: normalized, v3: normalizedV3 }
}

export function saveThemeCustomState(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  options?: Omit<SaveThemeCustomOptions, 'v3'>
): SaveThemeCustomResult {
  return saveThemeCustomVarsWithStatus(vars, { ...options, v3 })
}

export function resetThemeCustomVars(): ThemeCustomVars {
  clearPendingPersistTimer()
  lastBroadcastAssetSignature = ''
  setLastPersistedBgImage('')
  const defaultV3 = createDefaultThemeCustomV3()
  setLastActiveVars(DEFAULT_THEME_CUSTOM_VARS)
  setLastActiveV3(defaultV3)
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(THEME_CUSTOM_VARS_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_V3_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    } catch {
      // 忽略清理异常
    }
  }
  applyThemeCustomVars(DEFAULT_THEME_CUSTOM_VARS, defaultV3)
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: DEFAULT_THEME_CUSTOM_VARS,
    v3: defaultV3,
    bgImageInStorage: true,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return DEFAULT_THEME_CUSTOM_VARS
}

function sanitizePresetName(raw: string, fallback = '导入预设'): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned) return fallback
  const chars = [...cleaned]
  return chars.length > 24 ? chars.slice(0, 24).join('') : cleaned
}

function makeUniquePresetName(baseName: string, existing: readonly ThemeCustomPreset[]): string {
  const taken = new Set(existing.map((p) => p.name))
  if (!taken.has(baseName)) return baseName
  for (let i = 2; i < 999; i++) {
    const suffix = ` (${i})`
    const maxBase = Math.max(1, 24 - suffix.length)
    const truncated = [...baseName].slice(0, maxBase).join('')
    const candidate = `${truncated}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return `${[...baseName].slice(0, 18).join('')}-${Date.now().toString(36)}`
}

/** 从导入 JSON 或文件名推导预设名称（优先 JSON 内 presetName / name）。 */
export function extractImportedPresetName(rawText: string, fileName?: string): string {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (typeof parsed.presetName === 'string' && parsed.presetName.trim()) {
        return sanitizePresetName(parsed.presetName)
      }
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        return sanitizePresetName(parsed.name)
      }
    }
  } catch {
    // 交由后续解析器抛错
  }
  if (fileName && fileName.trim()) {
    const stripped = fileName
      .trim()
      .replace(/^.*[\\/]/, '')
      .replace(/\.json$/i, '')
      .replace(/^desktophub-theme-/i, '')
    if (stripped.trim()) return sanitizePresetName(stripped)
  }
  return '导入预设'
}

function readPresetBgImage(presetId: string): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.localStorage.getItem(`${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`) ?? ''
  } catch {
    return ''
  }
}

function writePresetBgImage(presetId: string, dataUrl: string): void {
  if (typeof window === 'undefined') return
  try {
    const key = `${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`
    if (dataUrl) window.localStorage.setItem(key, dataUrl)
    else window.localStorage.removeItem(key)
  } catch {
    // 忽略存储空间不足
  }
}

function removePresetBgImage(presetId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(`${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`)
  } catch {
    // 忽略清理异常
  }
}

/** 读取本地保存的「自定义」主题预设库（内置 3 套精选示范预设置顶不可误删，用户预设保留原顺序）。 */
export function loadThemeCustomPresets(): ThemeCustomPresetStore {
  const builtins: ThemeCustomPreset[] = BUILTIN_THEME_PRESETS.map((p) => ({
    ...p,
    vars: { ...p.vars },
    v3: normalizeThemeCustomV3(p.v3),
  }))
  if (typeof window === 'undefined') return { activePresetId: null, presets: builtins }
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_PRESETS_STORAGE_KEY)
    if (!raw) return { activePresetId: null, presets: builtins }
    const parsed = JSON.parse(raw) as Partial<ThemeCustomPresetStore>
    const rawList = Array.isArray(parsed?.presets) ? parsed.presets : []
    const userPresets: ThemeCustomPreset[] = []
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : ''
      if (!id || isBuiltinThemePresetId(id)) continue
      const name = sanitizePresetName(typeof entry.name === 'string' ? entry.name : '未命名预设', '未命名预设')
      const normalized = normalizeThemeCustomVars(entry.vars)
      const v3 = entry.v3 ? normalizeThemeCustomV3(entry.v3) : createDefaultThemeCustomV3()
      const cachedAsset = v3.backdropAssetId ? getCachedThemeAssetSync(v3.backdropAssetId) : null
      const bgImageDataUrl = normalized.bgImageDataUrl || cachedAsset?.dataUrl || readPresetBgImage(id)
      const source: ThemeCustomPresetSource =
        entry.source === 'imported' || entry.source === 'migrated' ? entry.source : 'saved'
      userPresets.push({
        id,
        name,
        vars: { ...normalized, enabled: true, bgImageDataUrl },
        v3,
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        source,
      })
    }
    const presets = [...userPresets, ...builtins]
    const activePresetId =
      typeof parsed?.activePresetId === 'string' && presets.some((p) => p.id === parsed.activePresetId)
        ? parsed.activePresetId
        : null
    return { activePresetId, presets }
  } catch {
    return { activePresetId: null, presets: builtins }
  }
}

/** 持久化「自定义」主题预设库（仅持久化用户预设，避免内置示范重复占用 localStorage）。 */
export function saveThemeCustomPresets(store: ThemeCustomPresetStore): { store: ThemeCustomPresetStore; storageWarning?: string } {
  let storageWarning: string | undefined
  if (typeof window !== 'undefined') {
    try {
      const lightPresets: ThemeCustomPreset[] = store.presets
        .filter((preset) => preset.source !== 'builtin' && !isBuiltinThemePresetId(preset.id))
        .map((preset) => {
          const hasAssetId = Boolean(preset.v3?.backdropAssetId)
          if (!hasAssetId && preset.vars.bgImageDataUrl) {
            writePresetBgImage(preset.id, preset.vars.bgImageDataUrl)
          } else if (hasAssetId) {
            removePresetBgImage(preset.id)
          }
          return {
            ...preset,
            vars: { ...preset.vars, bgImageDataUrl: '' },
          }
        })
      window.localStorage.setItem(
        THEME_CUSTOM_PRESETS_STORAGE_KEY,
        JSON.stringify({
          activePresetId: store.activePresetId,
          presets: lightPresets,
        })
      )
    } catch {
      storageWarning = '本地存储空间不足，预设未能完整保存'
    }
  }
  return { store, storageWarning }
}

/** 仅更新当前激活预设 ID（用于恢复默认或手动另存后同步高亮态）。 */
export function setActiveThemeCustomPresetId(activePresetId: string | null): ThemeCustomPresetStore {
  const current = loadThemeCustomPresets()
  const nextActive =
    activePresetId && current.presets.some((p) => p.id === activePresetId) ? activePresetId : null
  const nextStore: ThemeCustomPresetStore = { ...current, activePresetId: nextActive }
  saveThemeCustomPresets(nextStore)
  return nextStore
}

/** 生成不冲突的预设 ID。 */
function createPresetId(): string {
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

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

/** 将当前参数另存为命名预设并设为激活。 */
export function saveCurrentAsThemePreset(
  name: string,
  vars: ThemeCustomVars,
  v3?: ThemeCustomV3
): { preset: ThemeCustomPreset; store: ThemeCustomPresetStore; storageWarning?: string } {
  const current = loadThemeCustomPresets()
  const baseName = sanitizePresetName(name, '我的预设')
  const uniqueName = makeUniquePresetName(baseName, current.presets)
  const normalized = normalizeThemeCustomVars({ ...vars, enabled: true })
  const normalizedV3 = v3 ? normalizeThemeCustomV3(v3) : getLastActiveV3() ?? loadThemeCustomV3()
  const preset: ThemeCustomPreset = {
    id: createPresetId(),
    name: uniqueName,
    vars: normalized,
    v3: normalizedV3,
    updatedAt: Date.now(),
    source: 'saved',
  }
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: preset.id,
    presets: [preset, ...current.presets],
  }
  const saved = saveThemeCustomPresets(nextStore)
  return { preset, store: saved.store, storageWarning: saved.storageWarning }
}

/** 将当前参数原地覆盖更新至指定预设，并立即跨窗口广播同步（含引用图片资产）。 */
export function updateThemeCustomPreset(
  presetId: string,
  vars: ThemeCustomVars,
  v3?: ThemeCustomV3
): {
  preset: ThemeCustomPreset | null
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars | null
  v3: ThemeCustomV3 | null
  storageWarning?: string
} {
  const current = loadThemeCustomPresets()
  const idx = current.presets.findIndex((p) => p.id === presetId)
  if (idx < 0) return { preset: null, store: current, vars: null, v3: null }
  const normalized = normalizeThemeCustomVars({ ...vars, enabled: true })
  const normalizedV3 = v3 ? normalizeThemeCustomV3(v3) : getLastActiveV3() ?? loadThemeCustomV3()
  const updatedPreset: ThemeCustomPreset = {
    ...current.presets[idx],
    vars: normalized,
    v3: normalizedV3,
    updatedAt: Date.now(),
  }
  const nextPresets = current.presets.map((item, i) => (i === idx ? updatedPreset : item))
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: updatedPreset.id,
    presets: nextPresets,
  }
  const savedPresets = saveThemeCustomPresets(nextStore)
  const savedVars = saveThemeCustomVarsWithStatus(normalized, {
    immediate: true,
    forceInlineAssets: true,
    v3: normalizedV3,
  })
  return {
    preset: updatedPreset,
    store: savedPresets.store,
    vars: savedVars.vars,
    v3: savedVars.v3,
    storageWarning: savedVars.storageWarning ?? savedPresets.storageWarning,
  }
}

/** 切换并立即应用指定预设，广播给全部窗口。 */
export function selectThemeCustomPreset(
  presetId: string
): {
  preset: ThemeCustomPreset | null
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars | null
  v3: ThemeCustomV3 | null
} {
  const current = loadThemeCustomPresets()
  const found = current.presets.find((p) => p.id === presetId) ?? null
  if (!found) return { preset: null, store: current, vars: null, v3: null }
  const nextStore: ThemeCustomPresetStore = {
    ...current,
    activePresetId: found.id,
  }
  saveThemeCustomPresets(nextStore)
  const nextV3 = found.v3 ? normalizeThemeCustomV3(found.v3) : createDefaultThemeCustomV3()
  const cachedBackdrop = nextV3.backdropAssetId ? getCachedThemeAssetSync(nextV3.backdropAssetId) : null
  const bgImageDataUrl = found.vars.bgImageDataUrl || cachedBackdrop?.dataUrl || ''
  const res = saveThemeCustomVarsWithStatus(
    { ...found.vars, enabled: true, bgImageDataUrl },
    { immediate: true, forceInlineAssets: true, v3: nextV3 }
  )
  return { preset: found, store: nextStore, vars: res.vars, v3: res.v3 }
}

/** 删除指定预设并清理对应旧版背景图 key（内置示范预设不可删除）。 */
export function deleteThemeCustomPreset(presetId: string): ThemeCustomPresetStore {
  const current = loadThemeCustomPresets()
  if (isBuiltinThemePresetId(presetId)) return current
  const nextPresets = current.presets.filter((p) => p.id !== presetId)
  removePresetBgImage(presetId)
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: current.activePresetId === presetId ? null : current.activePresetId,
    presets: nextPresets,
  }
  saveThemeCustomPresets(nextStore)
  return nextStore
}

/** 老用户一次性平滑迁移：此前已开启旧版 customVars 时沉淀为「我的自定义」预设并提示切换到 custom 主题。 */
export function migrateLegacyCustomThemeIfNeeded(
  currentTheme: string
): { migrated: boolean; shouldSwitchToCustom: boolean } {
  if (typeof window === 'undefined') return { migrated: false, shouldSwitchToCustom: false }
  try {
    if (window.localStorage.getItem(THEME_CUSTOM_MIGRATED_STORAGE_KEY) === '1') {
      return { migrated: false, shouldSwitchToCustom: false }
    }
    window.localStorage.setItem(THEME_CUSTOM_MIGRATED_STORAGE_KEY, '1')
    const raw = window.localStorage.getItem(THEME_CUSTOM_VARS_STORAGE_KEY)
    if (!raw) return { migrated: false, shouldSwitchToCustom: false }
    const legacyVars = loadThemeCustomVars()
    if (!legacyVars.enabled) return { migrated: false, shouldSwitchToCustom: false }
    const currentPresets = loadThemeCustomPresets()
    if (currentPresets.presets.filter((p) => p.source !== 'builtin' && !isBuiltinThemePresetId(p.id)).length === 0) {
      const preset: ThemeCustomPreset = {
        id: createPresetId(),
        name: '我的自定义',
        vars: { ...legacyVars, enabled: true },
        v3: loadThemeCustomV3(),
        updatedAt: Date.now(),
        source: 'migrated',
      }
      saveThemeCustomPresets({
        activePresetId: preset.id,
        presets: [preset],
      })
    }
    return { migrated: true, shouldSwitchToCustom: currentTheme !== 'custom' }
  } catch {
    return { migrated: false, shouldSwitchToCustom: false }
  }
}

/** 按当前主题严格互斥同步自定义变量（非 custom 主题一律彻底剥离，绝不删除已保存预设与参数）。 */
export function syncThemeCustomVarsForTheme(theme: string): void {
  if (typeof document === 'undefined') return
  if (theme === 'custom') {
    const loaded = loadThemeCustomVars()
    const loadedV3 = loadThemeCustomV3()
    applyThemeCustomVars({ ...loaded, enabled: true }, loadedV3)
  } else {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
  }
}

/** 应用来自其他 WebView 窗口的主题同步载荷（优先将 inlineAssets 写入本窗口内存缓存以 0ms 刷新图片）。 */
export function applyIncomingThemeSyncPayload(payload: ThemeCustomSyncPayload | ThemeCustomVars): void {
  if (typeof document === 'undefined') return
  const curTheme = document.documentElement.dataset.theme
  if (curTheme && curTheme !== 'custom') {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
    return
  }
  if (payload && typeof payload === 'object' && 'senderId' in payload && 'vars' in payload) {
    if (payload.senderId === WINDOW_SYNC_SENDER_ID) return
    if (Array.isArray(payload.inlineAssets)) {
      for (const rec of payload.inlineAssets) {
        if (
          rec &&
          typeof rec === 'object' &&
          isValidThemeAssetId(rec.id) &&
          typeof rec.dataUrl === 'string'
        ) {
          const safeUrl = normalizeImageDataUrl(rec.dataUrl)
          if (safeUrl) {
            putCachedThemeAssetSync({ ...rec, dataUrl: safeUrl })
          }
        }
      }
    }
    const normalized = normalizeThemeCustomVars(payload.vars)
    const nextV3 = payload.v3 ? normalizeThemeCustomV3(payload.v3) : loadThemeCustomV3()
    const cachedBackdrop = nextV3.backdropAssetId
      ? getCachedThemeAssetSync(nextV3.backdropAssetId)
      : null
    const storedBgImage = payload.bgImageInStorage ? readStoredBgImage() : ''
    if (payload.bgImageInStorage) {
      setLastPersistedBgImage(storedBgImage)
    }
    const bgImageDataUrl = normalized.bgImageDataUrl || cachedBackdrop?.dataUrl || storedBgImage
    applyThemeCustomVars(
      {
        ...normalized,
        enabled: curTheme === 'custom' ? true : normalized.enabled,
        bgImageDataUrl,
      },
      nextV3
    )
    return
  }
  const normalized = normalizeThemeCustomVars(payload)
  applyThemeCustomVars(
    curTheme === 'custom' ? { ...normalized, enabled: true } : normalized,
    loadThemeCustomV3()
  )
}

export function initThemeCustomVarsSync(): void {
  if (typeof window === 'undefined') return
  const domTheme = document.documentElement.dataset.theme
  if (domTheme && domTheme !== 'custom') {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
  } else {
    applyThemeCustomVars(loadThemeCustomVars(), loadThemeCustomV3())
  }
  if (syncInitialized) return
  syncInitialized = true

  window.addEventListener('storage', (e) => {
    if (
      e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
      e.key === THEME_CUSTOM_V3_STORAGE_KEY ||
      e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY ||
      e.key === THEME_CUSTOM_PRESETS_STORAGE_KEY
    ) {
      const curTheme = document.documentElement.dataset.theme
      if (curTheme && curTheme !== 'custom') {
        applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
        return
      }
      const loaded = loadThemeCustomVars()
      const loadedV3 = loadThemeCustomV3()
      applyThemeCustomVars(curTheme === 'custom' ? { ...loaded, enabled: true } : loaded, loadedV3)
    }
  })

  void listenHost<ThemeCustomSyncPayload | ThemeCustomVars>(
    THEME_CUSTOM_VARS_EVENT,
    applyIncomingThemeSyncPayload
  ).catch(() => {})

  // 跟随系统浅/深偏好热切双色变体主题（零轮询事件驱动）
  if (typeof window.matchMedia === 'function') {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onSchemeChange = () => {
      if (document.documentElement.dataset.theme !== 'custom') return
      const curVars = loadThemeCustomVars()
      const curV3 = loadThemeCustomV3()
      if (curV3.variantMode === 'auto' && hasThemeVariants(curV3)) {
        applyThemeCustomVars({ ...curVars, enabled: true }, curV3)
      }
    }
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onSchemeChange)
    } else if (typeof mq.addListener === 'function') {
      mq.addListener(onSchemeChange)
    }
  }

  initElementPicker()
}
