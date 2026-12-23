/**
 * 流光内照（Lumina）第三主题的参数配置、6 套表面材质预设、6 套撞色方案、触发模式与跨窗口实时同步。
 * 数值 1:1 对齐 inner_lit_card_webgl2_shader.html 参考原型，默认启用烟熏磨砂（smoked-frost）与 Aurora 蓝紫配色。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'

export type InnerLitDotType = 0 | 1 | 2 | 3

export type InnerLitPaletteId = 'lagoon' | 'aurora' | 'halo' | 'spark' | 'frost' | 'citrus'

export type InnerLitSurfaceId =
  | 'smoked-frost'
  | 'cool-slate'
  | 'pearl-frost'
  | 'dark-acrylic'
  | 'obsidian'
  | 'clear-crystal'

export type InnerLitTone = 'dark' | 'light'

export type InnerLitTriggerMode = 'hover' | 'always'

export interface InnerLitPalette {
  id: InnerLitPaletteId
  name: string
  dotName: 'Rings' | 'Lattice' | 'Waves' | 'Arms'
  dotType: InnerLitDotType
  stain: string
  hueA: string
  hueB: string
  bright: string
}

export interface InnerLitSurface {
  id: InnerLitSurfaceId
  name: string
  recommended: boolean
  theme: InnerLitTone
  blur: number
  sat: number
  baseAlpha: number
  baseTop: string
  baseBot: string
  acrylicBg: string
  acrylicBorder: string
  outerShadow: string
}

export const INNER_LIT_PALETTES: readonly InnerLitPalette[] = [
  {
    id: 'lagoon',
    name: 'Lagoon',
    dotName: 'Lattice',
    dotType: 1,
    stain: '#082f55',
    hueA: '#28c8ff',
    hueB: '#ff785a',
    bright: '#ffdcb4',
  },
  {
    id: 'aurora',
    name: 'Aurora',
    dotName: 'Rings',
    dotType: 0,
    stain: '#16236e',
    hueA: '#508cff',
    hueB: '#ff6eb4',
    bright: '#ffbe8c',
  },
  {
    id: 'halo',
    name: 'Halo',
    dotName: 'Arms',
    dotType: 3,
    stain: '#47160a',
    hueA: '#ff963c',
    hueB: '#ff4f8f',
    bright: '#ffe178',
  },
  {
    id: 'spark',
    name: 'Spark',
    dotName: 'Lattice',
    dotType: 1,
    stain: '#26106e',
    hueA: '#8c64ff',
    hueB: '#ffc86e',
    bright: '#ffebaa',
  },
  {
    id: 'frost',
    name: 'Frost',
    dotName: 'Waves',
    dotType: 2,
    stain: '#063c3a',
    hueA: '#50dcaf',
    hueB: '#4a8cff',
    bright: '#b4f096',
  },
  {
    id: 'citrus',
    name: 'Citrus',
    dotName: 'Arms',
    dotType: 3,
    stain: '#2b0f5c',
    hueA: '#aa5aff',
    hueB: '#beff5a',
    bright: '#f0ffbe',
  },
] as const

export const INNER_LIT_SURFACES: readonly InnerLitSurface[] = [
  {
    id: 'smoked-frost',
    name: '烟熏磨砂',
    recommended: true,
    theme: 'dark',
    blur: 28,
    sat: 1.7,
    baseAlpha: 0.56,
    baseTop: '#1c1d2b',
    baseBot: '#131420',
    acrylicBg: 'rgba(28, 29, 44, 0.46)',
    acrylicBorder: 'rgba(255, 255, 255, 0.13)',
    outerShadow: '0 24px 60px rgba(0, 0, 0, 0.42)',
  },
  {
    id: 'cool-slate',
    name: '冷灰冰雾',
    recommended: true,
    theme: 'dark',
    blur: 24,
    sat: 1.8,
    baseAlpha: 0.46,
    baseTop: '#243144',
    baseBot: '#17202e',
    acrylicBg: 'rgba(32, 44, 62, 0.42)',
    acrylicBorder: 'rgba(186, 214, 245, 0.22)',
    outerShadow: '0 24px 58px rgba(4, 12, 24, 0.42)',
  },
  {
    id: 'pearl-frost',
    name: '珠光白磨砂',
    recommended: true,
    theme: 'light',
    blur: 28,
    sat: 1.85,
    baseAlpha: 0.72,
    baseTop: '#ffffff',
    baseBot: '#f4f6fb',
    acrylicBg: 'rgba(255, 255, 255, 0.62)',
    acrylicBorder: 'rgba(255, 255, 255, 0.75)',
    outerShadow: '0 20px 48px rgba(20, 26, 48, 0.14)',
  },
  {
    id: 'dark-acrylic',
    name: '深空哑光',
    recommended: false,
    theme: 'dark',
    blur: 0,
    sat: 1.0,
    baseAlpha: 1.0,
    baseTop: '#191823',
    baseBot: '#13121c',
    acrylicBg: 'rgba(34, 33, 47, 0.72)',
    acrylicBorder: 'rgba(255, 255, 255, 0.085)',
    outerShadow: '0 24px 60px rgba(0, 0, 0, 0.5)',
  },
  {
    id: 'obsidian',
    name: '黑曜镜面',
    recommended: false,
    theme: 'dark',
    blur: 0,
    sat: 1.0,
    baseAlpha: 1.0,
    baseTop: '#0c0c13',
    baseBot: '#07070c',
    acrylicBg: 'rgba(15, 15, 24, 0.84)',
    acrylicBorder: 'rgba(255, 255, 255, 0.1)',
    outerShadow: '0 28px 66px rgba(0, 0, 0, 0.62)',
  },
  {
    id: 'clear-crystal',
    name: '高透水晶',
    recommended: false,
    theme: 'dark',
    blur: 16,
    sat: 1.95,
    baseAlpha: 0.28,
    baseTop: '#1e2234',
    baseBot: '#151828',
    acrylicBg: 'rgba(24, 26, 40, 0.30)',
    acrylicBorder: 'rgba(255, 255, 255, 0.18)',
    outerShadow: '0 22px 54px rgba(0, 0, 0, 0.36)',
  },
] as const

export interface InnerLitConfig {
  surfaceId: InnerLitSurfaceId
  paletteId: InnerLitPaletteId
  tone: InnerLitTone
  triggerMode: InnerLitTriggerMode
  intensity: number
  hueW: number
  reach: number
  flow: number
  guard: number
  cornerExp: number
}

export const INNER_LIT_DEFAULTS: Readonly<InnerLitConfig> = {
  surfaceId: 'smoked-frost',
  paletteId: 'aurora',
  tone: 'dark',
  triggerMode: 'always',
  intensity: 75,
  hueW: 60,
  reach: 150,
  flow: 100,
  guard: 55,
  cornerExp: 2.38,
}

const STORAGE_KEY = 'desktophub.innerLitConfig.v1'
const SYNC_EVENT = 'inner-lit-config-updated'
const SENDER_ID = `il-${Math.random().toString(36).slice(2, 10)}`

interface SyncPayload {
  senderId: string
  config: InnerLitConfig
}

type Listener = (config: InnerLitConfig) => void
const listeners = new Set<Listener>()

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.round(Math.min(max, Math.max(min, n)))
}

export function findInnerLitSurface(id: InnerLitSurfaceId | string | null | undefined): InnerLitSurface {
  const found = INNER_LIT_SURFACES.find((s) => s.id === id)
  return found ?? INNER_LIT_SURFACES[0]
}

export function normalizeInnerLitConfig(raw: Partial<InnerLitConfig> | null | undefined): InnerLitConfig {
  const surfaceValid = INNER_LIT_SURFACES.some((s) => s.id === raw?.surfaceId)
  const surfaceId: InnerLitSurfaceId = surfaceValid
    ? (raw!.surfaceId as InnerLitSurfaceId)
    : raw?.tone === 'light'
      ? 'pearl-frost'
      : INNER_LIT_DEFAULTS.surfaceId
  const surface = findInnerLitSurface(surfaceId)
  const paletteValid = INNER_LIT_PALETTES.some((p) => p.id === raw?.paletteId)
  const triggerMode: InnerLitTriggerMode =
    raw?.triggerMode === 'hover' || raw?.triggerMode === 'always'
      ? raw.triggerMode
      : INNER_LIT_DEFAULTS.triggerMode
  const cornerExp = raw?.cornerExp === 2.0 ? 2.0 : 2.38
  return {
    surfaceId: surface.id,
    paletteId: paletteValid ? (raw!.paletteId as InnerLitPaletteId) : INNER_LIT_DEFAULTS.paletteId,
    tone: surface.theme,
    triggerMode,
    intensity: clampInt(raw?.intensity, 0, 100, INNER_LIT_DEFAULTS.intensity),
    hueW: clampInt(raw?.hueW, 20, 120, INNER_LIT_DEFAULTS.hueW),
    reach: clampInt(raw?.reach, 40, 260, INNER_LIT_DEFAULTS.reach),
    flow: clampInt(raw?.flow, 0, 200, INNER_LIT_DEFAULTS.flow),
    guard: clampInt(raw?.guard, 0, 100, INNER_LIT_DEFAULTS.guard),
    cornerExp,
  }
}

export function findInnerLitPaletteIndex(id: InnerLitPaletteId): number {
  const idx = INNER_LIT_PALETTES.findIndex((p) => p.id === id)
  return idx >= 0 ? idx : 0
}

export function isInnerLitSlidersModified(config: InnerLitConfig): boolean {
  return (
    config.intensity !== INNER_LIT_DEFAULTS.intensity ||
    config.hueW !== INNER_LIT_DEFAULTS.hueW ||
    config.reach !== INNER_LIT_DEFAULTS.reach ||
    config.flow !== INNER_LIT_DEFAULTS.flow ||
    config.guard !== INNER_LIT_DEFAULTS.guard
  )
}

export function syncLuminaToneAttribute(tone: InnerLitTone): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.luminaTone = tone
}

/** 同步当前材质预设的 DOM 属性与 --lumina-* CSS 变量，驱动外壳与内嵌烟熏磨砂玻璃片。 */
export function syncLuminaSurfaceState(config: InnerLitConfig): void {
  if (typeof document === 'undefined') return
  const surface = findInnerLitSurface(config.surfaceId)
  const root = document.documentElement
  root.dataset.luminaTone = surface.theme
  root.dataset.luminaSurface = surface.id
  root.style.setProperty('--lumina-acrylic-bg', surface.acrylicBg)
  root.style.setProperty('--lumina-acrylic-border', surface.acrylicBorder)
  root.style.setProperty(
    '--lumina-shell-blur',
    surface.blur > 0 ? `blur(${surface.blur}px) saturate(${Math.round(surface.sat * 100)}%)` : 'none',
  )
  root.style.setProperty('--lumina-outer-shadow', surface.outerShadow)
}

let cachedConfig: InnerLitConfig | null = null
let syncInitialized = false

function readStoredConfig(): InnerLitConfig {
  let parsed: Partial<InnerLitConfig> | null = null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) parsed = JSON.parse(raw) as Partial<InnerLitConfig>
  } catch {
    // 忽略存储读取失败
  }
  return normalizeInnerLitConfig(parsed)
}

function applyIncomingConfig(next: InnerLitConfig): void {
  cachedConfig = next
  syncLuminaSurfaceState(next)
  listeners.forEach((fn) => fn(next))
}

export function loadInnerLitConfig(): InnerLitConfig {
  if (cachedConfig) return cachedConfig
  cachedConfig = readStoredConfig()
  syncLuminaSurfaceState(cachedConfig)
  return cachedConfig
}

export function updateInnerLitConfig(patch: Partial<InnerLitConfig>): InnerLitConfig {
  const current = loadInnerLitConfig()
  const merged: Partial<InnerLitConfig> = { ...current, ...patch }

  if (patch.surfaceId !== undefined) {
    // 切换表面材质时同步推导 tone
    merged.tone = findInnerLitSurface(patch.surfaceId).theme
  } else if (patch.tone !== undefined) {
    // 兼容旧调用方仅传 tone：若与当前材质不匹配则切回对应默认磨砂材质
    const currentSurface = findInnerLitSurface(current.surfaceId)
    if (currentSurface.theme !== patch.tone) {
      merged.surfaceId = patch.tone === 'light' ? 'pearl-frost' : 'smoked-frost'
    }
  }

  const next = normalizeInnerLitConfig(merged)
  cachedConfig = next
  syncLuminaSurfaceState(next)
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // 忽略存储写入失败
  }
  listeners.forEach((fn) => fn(next))
  void emitHost(SYNC_EVENT, { senderId: SENDER_ID, config: next } satisfies SyncPayload).catch(() => {})
  return next
}

export function resetInnerLitSliders(): InnerLitConfig {
  return updateInnerLitConfig({
    intensity: INNER_LIT_DEFAULTS.intensity,
    hueW: INNER_LIT_DEFAULTS.hueW,
    reach: INNER_LIT_DEFAULTS.reach,
    flow: INNER_LIT_DEFAULTS.flow,
    guard: INNER_LIT_DEFAULTS.guard,
  })
}

export function subscribeInnerLitConfig(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function initInnerLitConfigSync(): void {
  if (typeof window === 'undefined') return
  loadInnerLitConfig()
  if (syncInitialized) return
  syncInitialized = true

  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      applyIncomingConfig(readStoredConfig())
    }
  })

  void listenHost<SyncPayload | Partial<InnerLitConfig>>(SYNC_EVENT, (payload) => {
    if (payload && typeof payload === 'object' && 'senderId' in payload && 'config' in payload) {
      if (payload.senderId === SENDER_ID) return
      applyIncomingConfig(normalizeInnerLitConfig(payload.config))
      return
    }
    applyIncomingConfig(normalizeInnerLitConfig(payload))
  }).catch(() => {})
}

export function hexToRgbTuple(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16)
  return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255]
}
