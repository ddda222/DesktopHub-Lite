/**
 * 自定义主题图片资产管理器：
 * - 优先调用 Rust 落盘命令（theme_asset_save/load/delete/list），未接线或浏览器预览时自动平滑降级到 IndexedDB；
 * - 同步执行 Base64 魔数嗅探（仅允许 PNG/JPEG/WebP/AVIF）、单图体积上限校验与真实 SHA-256 去重；
 * - 内存中维护同步缓存表，避免 applyThemeCustomVars 在渲染期频繁 await。
 */
import { invokeHost } from '@/lib/desktop/desktop'

export type ThemeAssetMime = 'image/webp' | 'image/jpeg' | 'image/png' | 'image/avif'

export interface ThemeAssetRecord {
  id: string
  mime: ThemeAssetMime
  dataUrl: string
  base64: string
  sha256: string
  bytes: number
  width: number
  height: number
  createdAt: number
}

export interface ThemeAssetExportEntry {
  mime: ThemeAssetMime
  width: number
  height: number
  bytes: number
  sha256: string
  data: string
}

export interface ThemeAssetSaveResult {
  record: ThemeAssetRecord
  storageWarning?: string
}

/** 单张图片资产体积上限（1.5 MiB）。 */
export const MAX_SINGLE_ASSET_BYTES = 1_572_864
/** 单个主题 JSON 导入文本体积上限（4.5 MB，避免恶意超大文件卡死主线程）。 */
export const MAX_THEME_JSON_CHARS = 4_500_000

const IDB_NAME = 'desktophub-theme-assets-v1'
const IDB_STORE = 'assets'
const IDB_VERSION = 1

const memoryAssets = new Map<string, ThemeAssetRecord>()
let tauriBackendState: 'unknown' | 'available' | 'unavailable' = 'unknown'
let idbPromise: Promise<IDBDatabase | null> | null = null

interface RustThemeAssetMeta {
  id: string
  mime: string
  ext: string
  sha256: string
  bytes: number
  fileName: string
}

interface RustThemeAssetPayload {
  meta: RustThemeAssetMeta
  dataBase64: string
}

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function isCommandUnavailableError(err: unknown): boolean {
  const msg = String(err instanceof Error ? err.message : err).toLowerCase()
  return (
    msg.includes('not found') ||
    msg.includes('unknown command') ||
    msg.includes('unregistered') ||
    msg.includes('no command') ||
    msg.includes('does not exist')
  )
}

function normalizeMime(raw?: string): ThemeAssetMime | null {
  if (!raw) return null
  const lower = raw.trim().toLowerCase()
  if (lower === 'image/jpg' || lower === 'image/jpeg') return 'image/jpeg'
  if (lower === 'image/png') return 'image/png'
  if (lower === 'image/webp') return 'image/webp'
  if (lower === 'image/avif') return 'image/avif'
  return null
}

/** 校验资产 ID 仅含 16–64 位小写十六进制字符，防路径穿越或键名注入。 */
export function isValidThemeAssetId(id: unknown): id is string {
  return typeof id === 'string' && /^[0-9a-f]{16,64}$/.test(id)
}

/** 兼容浏览器、WebView2 与 Node 环境的 Base64 解码。 */
export function decodeBase64Bytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '')
  if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new Error('图片 Base64 数据格式无效')
  }
  if (typeof atob === 'function') {
    const bin = atob(clean)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'))
  }
  throw new Error('当前环境不支持 Base64 解码')
}

/** 仅解码 Base64 前缀字节用于快速魔数检查。 */
function detectMimeFromMagicBytes(bytes: Uint8Array): ThemeAssetMime | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  if (
    bytes.length >= 12 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const end = Math.min(bytes.length, 32)
    let windowStr = ''
    for (let i = 8; i < end; i++) windowStr += String.fromCharCode(bytes[i])
    if (windowStr.includes('avif') || windowStr.includes('avis') || windowStr.includes('mif1')) {
      return 'image/avif'
    }
  }
  return null
}

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n))
}

/** 纯 JS 同步 SHA-256，零外部依赖，兼容 WebView2 与 Node 测试环境。 */
export function sha256HexBytes(input: Uint8Array): string {
  const len = input.length
  const bitLen = len * 8
  const paddedLen = Math.ceil((len + 9) / 64) * 64
  const padded = new Uint8Array(paddedLen)
  padded.set(input)
  padded[len] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3)
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + s1 + ch + SHA256_K[i] + w[i]) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (s0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

/** 校验 Base64 图片字节：限制体积、校验魔数并校验声明 MIME 与真实格式一致。 */
export function validateImageBase64(
  base64: string,
  expectedMime?: string,
  expectedSha256?: string
): { mime: ThemeAssetMime; base64: string; bytes: number; sha256: string; id: string } {
  const cleanB64 = base64.replace(/\s+/g, '')
  const maxB64Len = Math.ceil((MAX_SINGLE_ASSET_BYTES * 4) / 3) + 128
  if (cleanB64.length > maxB64Len) {
    throw new Error('图片体积超过上限（最大 1.5 MB）')
  }
  const decoded = decodeBase64Bytes(cleanB64)
  if (decoded.length === 0) {
    throw new Error('图片内容为空')
  }
  if (decoded.length > MAX_SINGLE_ASSET_BYTES) {
    throw new Error('图片体积超过上限（最大 1.5 MB）')
  }
  const detectedMime = detectMimeFromMagicBytes(decoded)
  if (!detectedMime) {
    throw new Error('图片格式非法，仅支持 PNG / JPEG / WebP / AVIF')
  }
  if (expectedMime) {
    const normalizedExpected = normalizeMime(expectedMime)
    if (!normalizedExpected || normalizedExpected !== detectedMime) {
      throw new Error(`图片真实格式（${detectedMime}）与声明类型（${expectedMime}）不一致`)
    }
  }
  const sha256 = sha256HexBytes(decoded)
  if (expectedSha256 && expectedSha256.trim().toLowerCase() !== sha256) {
    throw new Error('图片完整性校验失败（SHA-256 不一致）')
  }
  return {
    mime: detectedMime,
    base64: cleanB64,
    bytes: decoded.length,
    sha256,
    id: sha256.slice(0, 16),
  }
}

/** 拆分并严格校验 Data URL 图片。 */
export function parseImageDataUrl(dataUrl: string): {
  mime: ThemeAssetMime
  base64: string
  bytes: number
  sha256: string
  id: string
  dataUrl: string
} {
  const trimmed = dataUrl.trim()
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(trimmed)
  if (!match) {
    throw new Error('图片 Data URL 格式无效，仅支持 PNG / JPEG / WebP / AVIF')
  }
  const declared = match[1]
  const verified = validateImageBase64(match[2], declared)
  return {
    ...verified,
    dataUrl: `data:${verified.mime};base64,${verified.base64}`,
  }
}

/** 计算 Base64 字符串真实解码字节的 SHA-256 与去重 ID。 */
export function computeAssetIdFromBase64(base64: string): {
  id: string
  sha256: string
  bytes: number
} {
  const cleanB64 = base64.replace(/\s+/g, '')
  const decoded = decodeBase64Bytes(cleanB64)
  const sha256 = sha256HexBytes(decoded)
  return { id: sha256.slice(0, 16), sha256, bytes: decoded.length }
}

/** 同步读取内存缓存中的资产。 */
export function getCachedThemeAssetSync(id: string): ThemeAssetRecord | null {
  if (!isValidThemeAssetId(id)) return null
  return memoryAssets.get(id) ?? null
}

/** 同步写入内存缓存中的资产。 */
export function putCachedThemeAssetSync(record: ThemeAssetRecord): void {
  if (!isValidThemeAssetId(record.id)) return
  memoryAssets.set(record.id, record)
}

/** 同步列出内存缓存中的全部资产（按更新时间倒序）。 */
export function listCachedThemeAssetsSync(): ThemeAssetRecord[] {
  return [...memoryAssets.values()].sort((a, b) => b.createdAt - a.createdAt)
}

/** 清空内存缓存（主要用于测试隔离）。 */
export function clearThemeAssetMemoryCache(): void {
  memoryAssets.clear()
}

function openIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null)
  if (idbPromise) return idbPromise
  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION)
      req.onupgradeneeded = () => {
        const db = req.result
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' })
        }
      }
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
  return idbPromise
}

async function idbPut(record: ThemeAssetRecord): Promise<void> {
  const db = await openIdb()
  if (!db) throw new Error('浏览器本地资产库不可用')
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    const store = tx.objectStore(IDB_STORE)
    store.put(record)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入 IndexedDB 失败'))
  })
}

async function idbGet(id: string): Promise<ThemeAssetRecord | null> {
  const db = await openIdb()
  if (!db) return null
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).get(id)
      req.onsuccess = () => resolve((req.result as ThemeAssetRecord | undefined) ?? null)
      req.onerror = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function idbList(): Promise<ThemeAssetRecord[]> {
  const db = await openIdb()
  if (!db) return []
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly')
      const req = tx.objectStore(IDB_STORE).getAll()
      req.onsuccess = () => resolve(Array.isArray(req.result) ? (req.result as ThemeAssetRecord[]) : [])
      req.onerror = () => resolve([])
    } catch {
      resolve([])
    }
  })
}

async function idbDelete(id: string): Promise<void> {
  const db = await openIdb()
  if (!db) return
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      tx.objectStore(IDB_STORE).delete(id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => resolve()
    } catch {
      resolve()
    }
  })
}

function buildRecordFromVerified(
  verified: { id: string; mime: ThemeAssetMime; base64: string; bytes: number; sha256: string },
  dims?: { width?: number; height?: number }
): ThemeAssetRecord {
  const existing = memoryAssets.get(verified.id)
  return {
    id: verified.id,
    mime: verified.mime,
    base64: verified.base64,
    dataUrl: `data:${verified.mime};base64,${verified.base64}`,
    sha256: verified.sha256,
    bytes: verified.bytes,
    width: Math.max(0, Math.round(dims?.width ?? existing?.width ?? 0)),
    height: Math.max(0, Math.round(dims?.height ?? existing?.height ?? 0)),
    createdAt: Date.now(),
  }
}

async function persistAssetRecord(record: ThemeAssetRecord): Promise<string | undefined> {
  let tauriFailed = false
  if (isTauriRuntime() && tauriBackendState !== 'unavailable') {
    try {
      await invokeHost<RustThemeAssetMeta>('theme_asset_save', {
        dataBase64: record.base64,
        mime: record.mime,
      })
      tauriBackendState = 'available'
      return undefined
    } catch (err) {
      if (isCommandUnavailableError(err)) {
        tauriBackendState = 'unavailable'
      } else {
        tauriFailed = true
      }
    }
  }
  try {
    await idbPut(record)
    return tauriFailed ? '文件资产写入受限，已降级保存至本地数据库' : undefined
  } catch (err) {
    const detail = err instanceof Error ? err.message : '空间不足'
    return `图片资产保存失败：${detail}`
  }
}

/** 从 Data URL 校验、去重并保存主题图片资产（写入内存 + Rust 文件或 IndexedDB）。 */
export async function saveThemeAssetFromDataUrl(
  dataUrl: string,
  dims?: { width?: number; height?: number }
): Promise<ThemeAssetSaveResult> {
  const verified = parseImageDataUrl(dataUrl)
  const record = buildRecordFromVerified(verified, dims)
  memoryAssets.set(record.id, record)
  const storageWarning = await persistAssetRecord(record)
  return { record, storageWarning }
}

/** 从导出 JSON 的 assets 表条目校验（含 SHA-256 完整性）并持久化。 */
export async function saveThemeAssetFromExportEntry(
  entry: ThemeAssetExportEntry,
  hintId?: string
): Promise<ThemeAssetSaveResult> {
  const verified = validateImageBase64(entry.data, entry.mime, entry.sha256)
  if (hintId && isValidThemeAssetId(hintId) && hintId !== verified.id && hintId !== verified.sha256) {
    throw new Error(`资产 ${hintId} 与内容哈希不一致`)
  }
  const record = buildRecordFromVerified(verified, {
    width: entry.width,
    height: entry.height,
  })
  memoryAssets.set(record.id, record)
  const storageWarning = await persistAssetRecord(record)
  return { record, storageWarning }
}

/** 加载单个资产（内存 -> Tauri 文件 -> IndexedDB）。 */
export async function loadThemeAsset(id: string): Promise<ThemeAssetRecord | null> {
  if (!isValidThemeAssetId(id)) return null
  const cached = memoryAssets.get(id)
  if (cached) return cached

  if (isTauriRuntime() && tauriBackendState !== 'unavailable') {
    try {
      const payload = await invokeHost<RustThemeAssetPayload | null>('theme_asset_load', {
        assetId: id,
      })
      tauriBackendState = 'available'
      if (payload?.dataBase64) {
        const verified = validateImageBase64(payload.dataBase64, payload.meta?.mime)
        const record = buildRecordFromVerified(verified)
        memoryAssets.set(record.id, record)
        return record
      }
    } catch (err) {
      if (isCommandUnavailableError(err)) {
        tauriBackendState = 'unavailable'
      }
    }
  }

  const fromIdb = await idbGet(id)
  if (fromIdb && fromIdb.dataUrl) {
    memoryAssets.set(fromIdb.id, fromIdb)
    return fromIdb
  }
  return null
}

/** 列出全部可用图片资产并同步刷入内存缓存。 */
export async function listThemeAssets(): Promise<ThemeAssetRecord[]> {
  if (isTauriRuntime() && tauriBackendState !== 'unavailable') {
    try {
      const metas = await invokeHost<RustThemeAssetMeta[]>('theme_asset_list')
      tauriBackendState = 'available'
      if (Array.isArray(metas)) {
        for (const meta of metas) {
          if (!memoryAssets.has(meta.id) && isValidThemeAssetId(meta.id)) {
            await loadThemeAsset(meta.id)
          }
        }
      }
    } catch (err) {
      if (isCommandUnavailableError(err)) {
        tauriBackendState = 'unavailable'
      }
    }
  }
  const idbAll = await idbList()
  for (const item of idbAll) {
    if (item && isValidThemeAssetId(item.id) && !memoryAssets.has(item.id)) {
      memoryAssets.set(item.id, item)
    }
  }
  return listCachedThemeAssetsSync()
}

/** 删除指定主题图片资产。 */
export async function deleteThemeAsset(id: string): Promise<void> {
  if (!isValidThemeAssetId(id)) return
  memoryAssets.delete(id)
  if (isTauriRuntime() && tauriBackendState !== 'unavailable') {
    try {
      await invokeHost<boolean>('theme_asset_delete', { assetId: id })
      tauriBackendState = 'available'
    } catch (err) {
      if (isCommandUnavailableError(err)) {
        tauriBackendState = 'unavailable'
      }
    }
  }
  await idbDelete(id)
}

/** 批量预热内存缓存中缺失的资产，返回是否有新资产被加载。 */
export async function hydrateThemeAssets(ids: readonly string[]): Promise<boolean> {
  let loadedAny = false
  const uniqueIds = [...new Set(ids.filter((id) => isValidThemeAssetId(id)))]
  for (const id of uniqueIds) {
    if (memoryAssets.has(id)) continue
    const rec = await loadThemeAsset(id)
    if (rec) loadedAny = true
  }
  return loadedAny
}

/** 将资产记录转为导出 JSON 所需的去重条目。 */
export function toThemeAssetExportEntry(record: ThemeAssetRecord): ThemeAssetExportEntry {
  return {
    mime: record.mime,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    sha256: record.sha256,
    data: record.base64,
  }
}

function loadHtmlImage(file: File): Promise<HTMLImageElement> {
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

function renderCanvasDataUrl(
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

function estimateBase64Bytes(dataUrl: string): number {
  const b64 = dataUrl.split(',')[1] ?? ''
  return Math.round((b64.length * 3) / 4)
}

/** 按分区目标分辨率压缩上传图片（WebP 优先，逐级降质直至 <= 1.5 MB）。 */
export async function compressZoneImageFile(
  file: File,
  zone: 'global' | 'collapsed' | 'expanded' | 'settings' | 'popover' | 'windows' = 'global'
): Promise<{ dataUrl: string; width: number; height: number; bytes: number }> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('请选择 PNG / JPG / WebP / AVIF 图片文件')
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('图片体积超过 25 MB，请先裁剪或压缩后再导入')
  }
  const img = await loadHtmlImage(file)
  const targetEdge = zone === 'collapsed' || zone === 'popover' ? 1024 : 1600
  const attempts: Array<[number, number]> = [
    [targetEdge, 0.82],
    [Math.min(targetEdge, 1280), 0.76],
    [Math.min(targetEdge, 960), 0.7],
    [Math.min(targetEdge, 768), 0.64],
  ]
  let result = renderCanvasDataUrl(img, attempts[0][0], attempts[0][1])
  for (let i = 1; i < attempts.length; i++) {
    if (estimateBase64Bytes(result.dataUrl) <= MAX_SINGLE_ASSET_BYTES) break
    result = renderCanvasDataUrl(img, attempts[i][0], attempts[i][1])
  }
  const bytes = estimateBase64Bytes(result.dataUrl)
  if (bytes > MAX_SINGLE_ASSET_BYTES) {
    throw new Error('图片压缩后仍超过 1.5 MB 上限，请换用更小尺寸的图片')
  }
  return { ...result, bytes }
}
