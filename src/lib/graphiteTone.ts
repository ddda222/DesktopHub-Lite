/**
 * 极简石墨（data-theme='dark'）的浅色 / 深色 / 跟随系统偏好。
 *
 * - 偏好与流光内照材质一样存在 localStorage，并通过 storage 事件与宿主广播同步到所有窗口；
 * - 旧配置没有该键时按「跟随系统」处理；
 * - 跟随系统时读取 WebView 的 prefers-color-scheme（WebView2 跟随 Windows 应用浅深色），实时响应切换；
 * - 只在极简石墨下给根元素写 data-tone，流光内照与自定义主题不受影响。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'

export type GraphiteTonePref = 'light' | 'dark' | 'system'
export type GraphiteTone = 'light' | 'dark'

export const GRAPHITE_TONE_STORAGE_KEY = 'desktophub.graphiteTone.v1'
const SYNC_EVENT = 'graphite-tone-updated'
const SENDER_ID = `gt-${Math.random().toString(36).slice(2, 10)}`
const LIGHT_QUERY = '(prefers-color-scheme: light)'

interface SyncPayload {
  senderId: string
  pref: GraphiteTonePref
}

type Listener = (pref: GraphiteTonePref) => void
const listeners = new Set<Listener>()

let cachedPref: GraphiteTonePref | null = null
let syncInitialized = false
let lightMediaQuery: MediaQueryList | null = null

export function normalizeGraphiteTonePref(value: unknown): GraphiteTonePref {
  return value === 'light' || value === 'dark' ? value : 'system'
}

function readRawStoredPref(): string | null {
  try {
    return window.localStorage.getItem(GRAPHITE_TONE_STORAGE_KEY)
  } catch {
    return null
  }
}

function readStoredPref(): GraphiteTonePref {
  return normalizeGraphiteTonePref(readRawStoredPref())
}

function getLightMediaQuery(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
  if (!lightMediaQuery) lightMediaQuery = window.matchMedia(LIGHT_QUERY)
  return lightMediaQuery
}

function systemPrefersLight(): boolean {
  return Boolean(getLightMediaQuery()?.matches)
}

export function resolveGraphiteTone(pref: GraphiteTonePref, prefersLight = systemPrefersLight()): GraphiteTone {
  if (pref === 'system') return prefersLight ? 'light' : 'dark'
  return pref
}

export function loadGraphiteTonePref(): GraphiteTonePref {
  if (cachedPref) return cachedPref
  cachedPref = typeof window === 'undefined' ? 'system' : readStoredPref()
  return cachedPref
}

/** 按当前主题与偏好同步根元素 data-tone：只有极简石墨写入，其它主题移除。 */
export function syncGraphiteToneAttribute(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if ((root.dataset.theme || 'dark') !== 'dark') {
    if ('tone' in root.dataset) delete root.dataset.tone
    return
  }
  const tone = resolveGraphiteTone(loadGraphiteTonePref())
  if (root.dataset.tone !== tone) root.dataset.tone = tone
}

function applyIncomingPref(pref: GraphiteTonePref): void {
  if (pref === cachedPref) return
  cachedPref = pref
  syncGraphiteToneAttribute()
  listeners.forEach((fn) => fn(pref))
}

export function setGraphiteTonePref(next: GraphiteTonePref): void {
  const pref = normalizeGraphiteTonePref(next)
  cachedPref = pref
  try {
    window.localStorage.setItem(GRAPHITE_TONE_STORAGE_KEY, pref)
  } catch {
    // 忽略存储写入失败，本窗口仍即时生效
  }
  syncGraphiteToneAttribute()
  listeners.forEach((fn) => fn(pref))
  void emitHost(SYNC_EVENT, { senderId: SENDER_ID, pref } satisfies SyncPayload).catch(() => {})
}

export function subscribeGraphiteTonePref(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** 完整迁移包还原后重新读取存储值，必要时归一化写回并向其他窗口广播。 */
export function reloadGraphiteTonePref(options: { broadcast?: boolean } = {}): GraphiteTonePref {
  if (typeof window === 'undefined') return 'system'
  const raw = readRawStoredPref()
  const pref = normalizeGraphiteTonePref(raw)
  if (raw !== null && raw !== pref) {
    try {
      window.localStorage.setItem(GRAPHITE_TONE_STORAGE_KEY, pref)
    } catch {
      // 忽略存储写回失败，内存与属性仍即时生效
    }
  }
  const changed = pref !== cachedPref
  cachedPref = pref
  syncGraphiteToneAttribute()
  if (changed) listeners.forEach((fn) => fn(pref))
  if (options.broadcast) {
    void emitHost(SYNC_EVENT, { senderId: SENDER_ID, pref } satisfies SyncPayload).catch(() => {})
  }
  return pref
}

export function initGraphiteToneSync(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return
  loadGraphiteTonePref()
  syncGraphiteToneAttribute()
  if (syncInitialized) return
  syncInitialized = true

  // 各窗口自行写 data-theme，这里统一跟随，不必改动每个窗口的主题同步代码
  new MutationObserver(syncGraphiteToneAttribute).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  })

  getLightMediaQuery()?.addEventListener('change', syncGraphiteToneAttribute)

  window.addEventListener('storage', (e) => {
    if (e.key === null || e.key === GRAPHITE_TONE_STORAGE_KEY) applyIncomingPref(readStoredPref())
  })

  void listenHost<SyncPayload>(SYNC_EVENT, (payload) => {
    if (!payload || typeof payload !== 'object' || payload.senderId === SENDER_ID) return
    applyIncomingPref(normalizeGraphiteTonePref(payload.pref))
  }).catch(() => {})
}
