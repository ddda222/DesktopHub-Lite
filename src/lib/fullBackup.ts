/**
 * 一键完整迁移包（`.zip`）前端独立桥接与 localStorage 快照采集/还原模块。
 *
 * 设计约束：
 * - 直接通过 `@tauri-apps/api/core` 的 `invoke` 调用 Rust 命令，不改动 `src/lib/desktop/*`；
 * - 仅采集和写回白名单内的主题预设与前端界面偏好键，严禁塞入临时大缓存或图片 Data URL；
 * - 采集与还原阶段均对嵌套 JSON 做敏感键脱敏过滤，避免明文密钥混入迁移包。
 */
import { invoke } from '@tauri-apps/api/core'

export const FULL_BACKUP_FRONTEND_SCHEMA_VERSION = 1

/** 前端允许随完整迁移包采集与还原的 localStorage 精确白名单键名。 */
export const FRONTEND_STORAGE_ALLOWLIST = [
  'dh-theme-custom-vars-v1',
  'dh-theme-custom-v3-v1',
  'desktophub-lite-theme-custom-presets-v1',
  'desktophub-lite-theme-custom-migrated-v1',
  'desktophub.innerLitConfig.v1',
  'desktophub.graphiteTone.v1',
  'dh-lite-ql-reader-theme',
  'dhl.desktopFiles.viewMode',
] as const

export type FrontendStorageKey = (typeof FRONTEND_STORAGE_ALLOWLIST)[number]

/** 单个 localStorage 字符串值允许采集/还原的最大字符数（256 KiB）。 */
export const MAX_FRONTEND_STORAGE_VALUE_CHARS = 256 * 1024

const FRONTEND_STORAGE_ALLOWLIST_SET = new Set<string>(FRONTEND_STORAGE_ALLOWLIST)

const SECRET_KEY_NAMES = new Set([
  'apikey',
  'secret',
  'secretkey',
  'password',
  'passwd',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'oauthtoken',
  'authorization',
  'bearer',
  'privatekey',
  'clientsecret',
  'apppassword',
])

/** 与浏览器 Storage 对齐的最小接口，方便 Node 单测注入内存桩。 */
export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface FullBackupCounts {
  configFiles: number
  themeAssets: number
  expenseRecords: number
  routingRules: number
  customThemePresets: number
}

export interface FullBackupExportResult {
  cancelled: boolean
  zipPath: string | null
  fileSize: number
  exportedAt: string
  counts: FullBackupCounts
  sanitizedSecrets: string[]
}

export interface FullBackupInspectResult {
  cancelled: boolean
  zipPath: string | null
  fileName: string | null
  fileSize: number
  exportedAt: string
  appVersion: string
  counts: FullBackupCounts
  sanitizedSecrets: string[]
  warnings: string[]
}

export interface FullBackupImportOptions {
  restoreConfigs: boolean
  restoreRouting: boolean
  restoreExpenses: boolean
  restoreThemeAssets: boolean
  restoreFrontendPreferences: boolean
}

export interface FullBackupImportResult {
  restoredConfigs: number
  restoredRouting: boolean
  restoredExpenses: boolean
  restoredThemeAssets: number
  restoredFrontendPreferences: boolean
  backupDir: string | null
  frontendPayload: unknown
  requiresRestart: boolean
  warnings: string[]
}

export interface FrontendBackupPayload {
  schemaVersion: number
  collectedAt: string
  customThemePresetCount: number
  storage: Partial<Record<FrontendStorageKey, string>>
  skippedKeys: string[]
  strippedSecretPaths: string[]
}

export interface ApplyFrontendBackupResult {
  appliedKeys: FrontendStorageKey[]
  skippedKeys: string[]
  strippedSecretPaths: string[]
}

export interface ApplyFrontendBackupOptions {
  /** 测试环境可跳过 DOM 与跨窗口事件同步。 */
  skipDomSync?: boolean
}

function normalizeKeyForSecretCheck(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase()
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 递归剥离对象/数组中的非空明文敏感字段，并返回被脱敏的路径列表。 */
export function sanitizeFrontendJsonSecrets(
  value: unknown,
  pathPrefix = ''
): { value: unknown; strippedPaths: string[] } {
  const strippedPaths: string[] = []

  function walk(node: unknown, currentPath: string): unknown {
    if (Array.isArray(node)) {
      return node.map((item, idx) => walk(item, `${currentPath}[${idx}]`))
    }
    if (!isPlainObject(node)) {
      return node
    }
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(node)) {
      const nextPath = currentPath ? `${currentPath}.${k}` : k
      if (SECRET_KEY_NAMES.has(normalizeKeyForSecretCheck(k)) && typeof v === 'string' && v.trim()) {
        out[k] = ''
        strippedPaths.push(nextPath)
        continue
      }
      out[k] = walk(v, nextPath)
    }
    return out
  }

  return { value: walk(value, pathPrefix), strippedPaths }
}

function countPresetsFromRawJson(raw: string | undefined): number {
  if (!raw) return 0
  try {
    const parsed = JSON.parse(raw) as unknown
    if (isPlainObject(parsed) && Array.isArray(parsed.presets)) {
      return parsed.presets.length
    }
  } catch {
    return 0
  }
  return 0
}

function sanitizeStorageValueIfJson(
  key: FrontendStorageKey,
  raw: string
): { value: string; strippedPaths: string[] } {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    return { value: raw, strippedPaths: [] }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    const sanitized = sanitizeFrontendJsonSecrets(parsed, key)
    if (sanitized.strippedPaths.length === 0) {
      return { value: raw, strippedPaths: [] }
    }
    return {
      value: JSON.stringify(sanitized.value),
      strippedPaths: sanitized.strippedPaths,
    }
  } catch {
    return { value: raw, strippedPaths: [] }
  }
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage
    }
  } catch {
    return null
  }
  return null
}

/** 构造默认全选的还原选项。 */
export function createDefaultImportOptions(): FullBackupImportOptions {
  return {
    restoreConfigs: true,
    restoreRouting: true,
    restoreExpenses: true,
    restoreThemeAssets: true,
    restoreFrontendPreferences: true,
  }
}

/** 检查是否至少勾选了一项还原内容。 */
export function hasAnyImportOptionSelected(options: FullBackupImportOptions): boolean {
  return (
    options.restoreConfigs ||
    options.restoreRouting ||
    options.restoreExpenses ||
    options.restoreThemeAssets ||
    options.restoreFrontendPreferences
  )
}

/** 格式化备份包字节体积（B / KiB / MiB）。 */
export function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MiB`
}

/** 将 ISO8601 时间戳格式化为简洁本地时间文本。 */
export function formatBackupTimestamp(iso: string): string {
  if (!iso) return '未知时间'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/**
 * 采集前端白名单 `localStorage` 偏好与自定义主题预设快照。
 * 自动过滤非白名单键、超大值缓存（>256 KiB）以及内联明文敏感字段。
 */
export function collectFrontendBackupPayload(
  storage: StorageLike | null = getDefaultStorage()
): FrontendBackupPayload {
  const collected: Partial<Record<FrontendStorageKey, string>> = {}
  const skippedKeys: string[] = []
  const strippedSecretPaths: string[] = []

  if (storage) {
    for (const key of FRONTEND_STORAGE_ALLOWLIST) {
      let raw: string | null = null
      try {
        raw = storage.getItem(key)
      } catch {
        skippedKeys.push(key)
        continue
      }
      if (raw === null) continue
      if (raw.length > MAX_FRONTEND_STORAGE_VALUE_CHARS) {
        skippedKeys.push(key)
        continue
      }
      const sanitized = sanitizeStorageValueIfJson(key, raw)
      if (sanitized.strippedPaths.length > 0) {
        strippedSecretPaths.push(...sanitized.strippedPaths)
      }
      collected[key] = sanitized.value
    }
  }

  return {
    schemaVersion: FULL_BACKUP_FRONTEND_SCHEMA_VERSION,
    collectedAt: new Date().toISOString(),
    customThemePresetCount: countPresetsFromRawJson(
      collected['desktophub-lite-theme-custom-presets-v1']
    ),
    storage: collected,
    skippedKeys,
    strippedSecretPaths,
  }
}

async function syncRestoredFrontendRuntime(appliedKeys: readonly FrontendStorageKey[]): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  const keySet = new Set<string>(appliedKeys)

  const touchedTheme =
    keySet.has('dh-theme-custom-vars-v1') ||
    keySet.has('dh-theme-custom-v3-v1') ||
    keySet.has('desktophub-lite-theme-custom-presets-v1')

  if (touchedTheme) {
    try {
      const [themeMod, assetMod] = await Promise.all([
        import('@/lib/themeCustomVars'),
        import('@/lib/themeAssets'),
      ])
      const presetsStore = themeMod.loadThemeCustomPresets()
      const assetIds: string[] = []
      const loadedV3 = themeMod.loadThemeCustomV3()
      if (loadedV3.backdropAssetId) assetIds.push(loadedV3.backdropAssetId)
      for (const preset of presetsStore.presets) {
        if (preset.v3?.backdropAssetId) assetIds.push(preset.v3.backdropAssetId)
      }
      if (assetIds.length > 0) {
        await assetMod.hydrateThemeAssets(assetIds)
      }
      const currentTheme = document.documentElement.dataset.theme ?? 'dark'
      themeMod.syncThemeCustomVarsForTheme(currentTheme)
      if (currentTheme === 'custom') {
        themeMod.saveAndBroadcastThemeCustomVars(
          themeMod.loadThemeCustomVars(),
          themeMod.loadThemeCustomV3()
        )
      }
    } catch {
      // 界面提示用户刷新生效，不因同步异常中断还原主流程
    }
  }

  if (keySet.has('desktophub.innerLitConfig.v1')) {
    try {
      const innerMod = await import('@/lib/innerLitConfig')
      const raw = window.localStorage.getItem('desktophub.innerLitConfig.v1')
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        innerMod.updateInnerLitConfig(parsed)
      } else {
        innerMod.loadInnerLitConfig()
      }
    } catch {
      // 忽略同步异常，保留已写入 localStorage 的数据
    }
  }

  if (keySet.has('desktophub.graphiteTone.v1')) {
    try {
      const toneMod = await import('@/lib/graphiteTone')
      toneMod.reloadGraphiteTonePref({ broadcast: true })
    } catch {
      // 忽略同步异常，保留已写入 localStorage 的数据
    }
  }
}

/**
 * 将迁移包内的前端偏好快照安全写回白名单 `localStorage` 键，并按需触发跨窗口主题同步。
 */
export function applyFrontendBackupPayload(
  payload: unknown,
  storage: StorageLike | null = getDefaultStorage(),
  options: ApplyFrontendBackupOptions = {}
): ApplyFrontendBackupResult {
  const appliedKeys: FrontendStorageKey[] = []
  const skippedKeys: string[] = []
  const strippedSecretPaths: string[] = []

  if (!storage || !isPlainObject(payload)) {
    return { appliedKeys, skippedKeys, strippedSecretPaths }
  }
  const rawStorage = payload.storage
  if (!isPlainObject(rawStorage)) {
    return { appliedKeys, skippedKeys, strippedSecretPaths }
  }

  for (const [key, rawValue] of Object.entries(rawStorage)) {
    if (!FRONTEND_STORAGE_ALLOWLIST_SET.has(key) || typeof rawValue !== 'string') {
      skippedKeys.push(key)
      continue
    }
    if (rawValue.length > MAX_FRONTEND_STORAGE_VALUE_CHARS) {
      skippedKeys.push(key)
      continue
    }
    const typedKey = key as FrontendStorageKey
    const sanitized = sanitizeStorageValueIfJson(typedKey, rawValue)
    if (sanitized.strippedPaths.length > 0) {
      strippedSecretPaths.push(...sanitized.strippedPaths)
    }
    try {
      storage.setItem(typedKey, sanitized.value)
      appliedKeys.push(typedKey)
    } catch {
      skippedKeys.push(key)
    }
  }

  if (!options.skipDomSync && appliedKeys.length > 0) {
    void syncRestoredFrontendRuntime(appliedKeys)
  }

  return { appliedKeys, skippedKeys, strippedSecretPaths }
}

/** 导出完整迁移包（`.zip`），未传路径时由后端弹出原生保存文件对话框。 */
export async function exportFullBackupZip(targetPath?: string): Promise<FullBackupExportResult> {
  const frontendPayload = collectFrontendBackupPayload()
  return invoke<FullBackupExportResult>('full_backup_export_zip', {
    frontendPayload,
    targetPath: targetPath ?? null,
  })
}

/** 选择并预检完整迁移包（`.zip`），未传路径时由后端弹出原生打开文件对话框。 */
export async function inspectFullBackupZip(zipPath?: string): Promise<FullBackupInspectResult> {
  return invoke<FullBackupInspectResult>('full_backup_inspect_zip', {
    zipPath: zipPath ?? null,
  })
}

/** 按选项还原完整迁移包（`.zip`），若勾选前端偏好则自动写回白名单 `localStorage`。 */
export async function importFullBackupZip(
  zipPath: string,
  options: FullBackupImportOptions
): Promise<FullBackupImportResult> {
  const result = await invoke<FullBackupImportResult>('full_backup_import_zip', {
    zipPath,
    options,
  })
  if (options.restoreFrontendPreferences && result.frontendPayload) {
    applyFrontendBackupPayload(result.frontendPayload)
  }
  return result
}
