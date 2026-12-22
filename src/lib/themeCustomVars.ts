/**
 * 主题外观全量自定义参数（跨窗口实时同步，持久化于 localStorage，无需修改 Rust 配置）。
 * 支持：
 * 1. 背景模式：纯色 / 渐变（2~3 色 + 角度 + 预设）/ 本地图片（离屏 Canvas 自动压缩 + 铺满/完整 + 暗化遮罩 + 独立模糊）
 * 2. 毛玻璃材质：模糊半径、饱和度
 * 3. 全量表面层级配色：卡片、凹槽/输入、胶囊、选中态（独立颜色 + 不透明度）
 * 4. 文字与边框：主/次/弱三级文字色、边框色与强度、顶部镜面高光强度
 * 5. 强调与语义色：主强调、成功、警告、危险
 * 6. JSON 配置导入/导出与一键恢复主题默认
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'

export type ThemeBgMode = 'solid' | 'gradient' | 'image'
export type ThemeBgImageFit = 'cover' | 'contain'

export interface ThemeCustomVars {
  /** 是否启用自定义参数覆盖 */
  enabled: boolean

  /* ---------- 背景模式 ---------- */
  bgMode: ThemeBgMode

  /** 纯色模式：壳体背景主色（#RRGGBB） */
  bgColor: string
  /** 纯色模式：壳体不透明度（10–100） */
  bgOpacity: number

  /** 渐变模式：起始色 / 中间色 / 结束色 / 角度 / 不透明度 */
  gradientStart: string
  gradientUseMid: boolean
  gradientMid: string
  gradientEnd: string
  gradientAngle: number
  gradientOpacity: number

  /** 图片模式：压缩后的 Data URL + 显示控制 */
  bgImageDataUrl: string
  bgImageFit: ThemeBgImageFit
  bgImageOpacity: number
  bgImageDim: number
  bgImageBlur: number

  /* ---------- 毛玻璃材质 ---------- */
  /** 磨砂模糊半径（0–32px） */
  blur: number
  /** 背景饱和度（100–220%） */
  saturate: number

  /* ---------- 表面层级（独立颜色 + 不透明度） ---------- */
  cardColor: string
  cardOpacity: number
  wellColor: string
  wellOpacity: number
  chipColor: string
  chipOpacity: number
  selectedColor: string
  selectedOpacity: number

  /* ---------- 文字层级 ---------- */
  textPrimary: string
  textSecondary: string
  textTertiary: string

  /* ---------- 边框与镜面高光 ---------- */
  borderColor: string
  /** 边框 / 刘海描边透明度（0–60%） */
  borderOpacity: number
  /** 顶部镜面高光强度（0–50%） */
  highlightOpacity: number

  /* ---------- 强调与语义色 ---------- */
  accentColor: string
  successColor: string
  warningColor: string
  dangerColor: string
}

export const THEME_CUSTOM_VARS_STORAGE_KEY = 'dh-theme-custom-vars-v1'
export const THEME_CUSTOM_BG_IMAGE_STORAGE_KEY = 'dh-theme-custom-bg-image-v1'
export const THEME_CUSTOM_SYNC_DEBOUNCE_MS = 120
const THEME_CUSTOM_VARS_EVENT = 'theme-custom-vars-changed'
const WINDOW_SYNC_SENDER_ID = `theme-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

interface ThemeCustomSyncPayload {
  senderId: string
  vars: ThemeCustomVars
  bgImageInStorage: boolean
}

let lastPersistedBgImage: string | null = null
let lastAppliedBgImageDataUrl: string | null = null
let lastAppliedRoot: HTMLElement | null = null
let pendingPersistVars: ThemeCustomVars | null = null
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null
let pendingStorageWarningHandler: ((warning: string) => void) | undefined
let pageHideBound = false

function readStoredBgImage(): string {
  if (typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    return normalizeImageDataUrl(raw)
  } catch {
    return ''
  }
}

function clearPendingPersistTimer(): void {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
    pendingPersistTimer = null
  }
  pendingPersistVars = null
  pendingStorageWarningHandler = undefined
}

export const DEFAULT_THEME_CUSTOM_VARS: ThemeCustomVars = {
  enabled: false,
  bgMode: 'solid',
  bgColor: '#222c3c',
  bgOpacity: 32,

  gradientStart: '#0f3d56',
  gradientUseMid: true,
  gradientMid: '#115e59',
  gradientEnd: '#0b192c',
  gradientAngle: 135,
  gradientOpacity: 48,

  bgImageDataUrl: '',
  bgImageFit: 'cover',
  bgImageOpacity: 85,
  bgImageDim: 35,
  bgImageBlur: 0,

  blur: 18,
  saturate: 165,

  cardColor: '#ffffff',
  cardOpacity: 7,
  wellColor: '#020617',
  wellOpacity: 22,
  chipColor: '#e2e8f0',
  chipOpacity: 10,
  selectedColor: '#7dd3fc',
  selectedOpacity: 22,

  textPrimary: '#f1f5f9',
  textSecondary: '#cbd5e1',
  textTertiary: '#94a3b8',

  borderColor: '#cbd5e1',
  borderOpacity: 16,
  highlightOpacity: 20,

  accentColor: '#38bdf8',
  successColor: '#34d399',
  warningColor: '#fbbf24',
  dangerColor: '#f87171',
}

/** 一键基础风格模板（点击后仅套用色彩与材质参数，保留启用状态与已上传背景图） */
export const THEME_BASE_TEMPLATES: Record<
  'acrylic' | 'graphite',
  { label: string; patch: Partial<ThemeCustomVars> }
> = {
  acrylic: {
    label: '冷灰亚克力基准',
    patch: {
      bgMode: 'solid',
      bgColor: '#222c3c',
      bgOpacity: 30,
      blur: 18,
      saturate: 165,
      cardColor: '#ffffff',
      cardOpacity: 7,
      wellColor: '#020617',
      wellOpacity: 22,
      chipColor: '#e2e8f0',
      chipOpacity: 10,
      selectedColor: '#7dd3fc',
      selectedOpacity: 22,
      textPrimary: '#f1f5f9',
      textSecondary: '#cbd5e1',
      textTertiary: '#94a3b8',
      borderColor: '#bacee8',
      borderOpacity: 22,
      highlightOpacity: 24,
      accentColor: '#38bdf8',
      successColor: '#34d399',
      warningColor: '#fbbf24',
      dangerColor: '#f87171',
    },
  },
  graphite: {
    label: '极简石墨基准',
    patch: {
      bgMode: 'solid',
      bgColor: '#19191d',
      bgOpacity: 94,
      blur: 0,
      saturate: 100,
      cardColor: '#212126',
      cardOpacity: 100,
      wellColor: '#141418',
      wellOpacity: 100,
      chipColor: '#27272d',
      chipOpacity: 100,
      selectedColor: '#34343c',
      selectedOpacity: 100,
      textPrimary: '#ededf0',
      textSecondary: '#a1a1aa',
      textTertiary: '#71717a',
      borderColor: '#ffffff',
      borderOpacity: 11,
      highlightOpacity: 9,
      accentColor: '#d4d4d8',
      successColor: '#34d399',
      warningColor: '#fbbf24',
      dangerColor: '#f87171',
    },
  },
}

export const THEME_BG_PRESETS = [
  { label: '冷灰蓝', color: '#222c3c' },
  { label: '极简石墨', color: '#19191d' },
  { label: '午夜青', color: '#132229' },
  { label: '深海紫', color: '#211c2e' },
  { label: '暖炭灰', color: '#23201e' },
] as const

export interface ThemeGradientPreset {
  id: string
  label: string
  start: string
  mid?: string
  end: string
  angle: number
  opacity: number
}

export const THEME_GRADIENT_PRESETS: readonly ThemeGradientPreset[] = [
  {
    id: 'aurora-teal',
    label: '极光蓝青',
    start: '#0f3d56',
    mid: '#115e59',
    end: '#0b192c',
    angle: 135,
    opacity: 52,
  },
  {
    id: 'graphite-dusk',
    label: '石墨暮紫',
    start: '#2b1e3f',
    mid: '#1f1c2e',
    end: '#141418',
    angle: 145,
    opacity: 68,
  },
  {
    id: 'deep-neon',
    label: '深海霓蓝',
    start: '#0c2a4d',
    mid: '#1e3a8a',
    end: '#0b132b',
    angle: 135,
    opacity: 54,
  },
  {
    id: 'warm-amber',
    label: '暖炭琥珀',
    start: '#3b2514',
    mid: '#261d19',
    end: '#181615',
    angle: 135,
    opacity: 66,
  },
  {
    id: 'emerald-pine',
    label: '翡翠深林',
    start: '#0d3328',
    mid: '#142e2a',
    end: '#0d1717',
    angle: 140,
    opacity: 58,
  },
  {
    id: 'crimson-twilight',
    label: '暮光绯红',
    start: '#3f1828',
    mid: '#28192a',
    end: '#15131c',
    angle: 145,
    opacity: 64,
  },
] as const

export const THEME_ACCENT_PRESETS = [
  { label: '天蓝', color: '#38bdf8' },
  { label: '翠绿', color: '#34d399' },
  { label: '淡紫', color: '#a78bfa' },
  { label: '琥珀', color: '#fbbf24' },
  { label: '珊瑚', color: '#fb7185' },
  { label: '磨砂银', color: '#d4d4d8' },
] as const

export const THEME_TEXT_PRESETS = [
  { label: '冷白', primary: '#f1f5f9', secondary: '#cbd5e1', tertiary: '#94a3b8' },
  { label: '石墨白', primary: '#ededf0', secondary: '#b4b4bf', tertiary: '#8e8e9a' },
  { label: '暖米白', primary: '#f5f0e8', secondary: '#d6cdc0', tertiary: '#a89f91' },
  { label: '冰蓝白', primary: '#e0f2fe', secondary: '#bae6fd', tertiary: '#7dd3fc' },
] as const

export const THEME_BORDER_PRESETS = [
  { label: '冰蓝白', color: '#bacee8' },
  { label: '冷银灰', color: '#cbd5e1' },
  { label: '纯白', color: '#ffffff' },
  { label: '天蓝光', color: '#7dd3fc' },
  { label: '暖金白', color: '#fde68a' },
] as const

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return fallback
}

function normalizeBgMode(value: unknown): ThemeBgMode {
  return value === 'gradient' || value === 'image' ? value : 'solid'
}

function normalizeImageFit(value: unknown): ThemeBgImageFit {
  return value === 'contain' ? 'contain' : 'cover'
}

function normalizeImageDataUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (/^data:image\/(webp|jpeg|jpg|png|avif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed
  }
  return ''
}

export function normalizeThemeCustomVars(raw: unknown): ThemeCustomVars {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = DEFAULT_THEME_CUSTOM_VARS
  return {
    enabled: src.enabled === true,
    bgMode: normalizeBgMode(src.bgMode),
    bgColor: normalizeHex(src.bgColor, d.bgColor),
    bgOpacity: clamp(Number(src.bgOpacity), 10, 100, d.bgOpacity),

    gradientStart: normalizeHex(src.gradientStart, d.gradientStart),
    gradientUseMid: typeof src.gradientUseMid === 'boolean' ? src.gradientUseMid : d.gradientUseMid,
    gradientMid: normalizeHex(src.gradientMid, d.gradientMid),
    gradientEnd: normalizeHex(src.gradientEnd, d.gradientEnd),
    gradientAngle: clamp(Number(src.gradientAngle), 0, 360, d.gradientAngle),
    gradientOpacity: clamp(Number(src.gradientOpacity), 10, 100, d.gradientOpacity),

    bgImageDataUrl: normalizeImageDataUrl(src.bgImageDataUrl),
    bgImageFit: normalizeImageFit(src.bgImageFit),
    bgImageOpacity: clamp(Number(src.bgImageOpacity), 10, 100, d.bgImageOpacity),
    bgImageDim: clamp(Number(src.bgImageDim), 0, 85, d.bgImageDim),
    bgImageBlur: clamp(Number(src.bgImageBlur), 0, 24, d.bgImageBlur),

    blur: clamp(Number(src.blur), 0, 32, d.blur),
    saturate: clamp(Number(src.saturate), 100, 220, d.saturate),

    cardColor: normalizeHex(src.cardColor, d.cardColor),
    cardOpacity: clamp(Number(src.cardOpacity), 0, 100, d.cardOpacity),
    wellColor: normalizeHex(src.wellColor, d.wellColor),
    wellOpacity: clamp(Number(src.wellOpacity), 0, 100, d.wellOpacity),
    chipColor: normalizeHex(src.chipColor, d.chipColor),
    chipOpacity: clamp(Number(src.chipOpacity), 0, 100, d.chipOpacity),
    selectedColor: normalizeHex(src.selectedColor, d.selectedColor),
    selectedOpacity: clamp(Number(src.selectedOpacity), 0, 100, d.selectedOpacity),

    textPrimary: normalizeHex(src.textPrimary, d.textPrimary),
    textSecondary: normalizeHex(src.textSecondary, d.textSecondary),
    textTertiary: normalizeHex(src.textTertiary, d.textTertiary),

    borderColor: normalizeHex(src.borderColor, d.borderColor),
    borderOpacity: clamp(Number(src.borderOpacity), 0, 60, d.borderOpacity),
    highlightOpacity: clamp(Number(src.highlightOpacity), 0, 50, d.highlightOpacity),

    accentColor: normalizeHex(src.accentColor, d.accentColor),
    successColor: normalizeHex(src.successColor, d.successColor),
    warningColor: normalizeHex(src.warningColor, d.warningColor),
    dangerColor: normalizeHex(src.dangerColor, d.dangerColor),
  }
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return [r, g, b]
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  const clamped = Math.max(0, Math.min(1, alpha))
  return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`
}

function shiftChannel(c: number, delta: number): number {
  return Math.max(0, Math.min(255, Math.round(c + delta)))
}

function shiftRgb(hex: string, delta: number, alpha?: number): string {
  const [r, g, b] = hexToRgb(hex)
  const nr = shiftChannel(r, delta)
  const ng = shiftChannel(g, delta)
  const nb = shiftChannel(b, delta)
  if (typeof alpha === 'number') {
    const clamped = Math.max(0, Math.min(1, alpha))
    return `rgba(${nr}, ${ng}, ${nb}, ${clamped.toFixed(3)})`
  }
  return `rgb(${nr}, ${ng}, ${nb})`
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function buildGradientCss(
  vars: Pick<ThemeCustomVars, 'gradientStart' | 'gradientUseMid' | 'gradientMid' | 'gradientEnd' | 'gradientAngle'>,
  alpha: number
): string {
  const a = Math.max(0.06, Math.min(1, alpha))
  if (vars.gradientUseMid) {
    return `linear-gradient(${vars.gradientAngle}deg, ${rgba(vars.gradientStart, a)} 0%, ${rgba(vars.gradientMid, a)} 50%, ${rgba(vars.gradientEnd, a)} 100%)`
  }
  return `linear-gradient(${vars.gradientAngle}deg, ${rgba(vars.gradientStart, a)} 0%, ${rgba(vars.gradientEnd, a)} 100%)`
}

export function loadThemeCustomVars(): ThemeCustomVars {
  if (typeof window === 'undefined') return DEFAULT_THEME_CUSTOM_VARS
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_VARS_STORAGE_KEY)
    if (!raw) return DEFAULT_THEME_CUSTOM_VARS
    const normalized = normalizeThemeCustomVars(JSON.parse(raw))
    if (!normalized.bgImageDataUrl) {
      const storedBgImage = readStoredBgImage()
      lastPersistedBgImage = storedBgImage
      if (storedBgImage) {
        return { ...normalized, bgImageDataUrl: storedBgImage }
      }
      return normalized
    }
    lastPersistedBgImage = normalized.bgImageDataUrl
    return normalized
  } catch {
    return DEFAULT_THEME_CUSTOM_VARS
  }
}

const CUSTOM_CSS_KEYS = [
  /* 壳体与背景 */
  '--custom-shell-bg',
  '--custom-shell-grad',
  '--custom-shell-pop-bg',
  '--custom-shell-pop-grad',
  '--custom-shell-blur',
  '--custom-shell-border',
  '--custom-shell-border-collapsed',
  '--custom-shell-highlight',
  '--custom-bg-image-url',
  '--custom-bg-image-fit',
  '--custom-bg-image-opacity',
  '--custom-bg-image-dim',
  '--custom-bg-image-filter',
  '--custom-bg-image-scale',
  '--custom-bg-image-base',
  /* 表面层级 */
  '--custom-card-bg',
  '--custom-well-bg',
  '--custom-chip-bg',
  '--custom-chip-hover-bg',
  '--custom-selected-bg',
  '--custom-selected-border',
  '--surface-2',
  '--well-bg',
  '--tile-rest-bg',
  '--tile-surface',
  '--glass-surface-bg',
  '--glass-chip-bg',
  '--glass-chip-hover-bg',
  '--glass-selected-bg',
  '--glass-selected-border',
  '--glass-hover-bg',
  '--hover',
  '--active',
  '--capsule-chip-bg',
  '--sb-card',
  '--sb-ime-bg',
  /* 文字层级 */
  '--text',
  '--text-2',
  '--text-3',
  '--glass-text-1',
  '--glass-text-2',
  '--glass-text-3',
  '--sb-ime-ink',
  '--sb-clear-ink',
  /* 边框与高光 */
  '--line',
  '--line-strong',
  '--pop-border',
  '--island-rim',
  '--island-top-sheen',
  '--glass-outer-border',
  '--glass-outer-highlight',
  '--glass-surface-border',
  '--glass-chip-border',
  /* 强调与语义色 */
  '--custom-accent',
  '--custom-accent-hover',
  '--custom-accent-weak',
  '--custom-accent-ring',
  '--accent',
  '--accent-hover',
  '--accent-ink',
  '--accent-weak',
  '--accent-ring',
  '--accent-text',
  '--volume-fill',
  '--volume-progress',
  '--success',
  '--ok',
  '--success-weak',
  '--tint-emerald',
  '--tint-emerald-weak',
  '--tint-emerald-border',
  '--warning',
  '--warning-weak',
  '--tint-amber',
  '--tint-amber-weak',
  '--tint-amber-border',
  '--danger',
  '--danger-weak',
  '--danger-text',
  '--tint-coral',
  '--tint-coral-weak',
  '--tint-coral-border',
] as const

export function applyThemeCustomVars(vars: ThemeCustomVars): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (!vars.enabled) {
    delete root.dataset.themeCustom
    delete root.dataset.themeCustomBg
    lastAppliedBgImageDataUrl = null
    lastAppliedRoot = root
    for (const key of CUSTOM_CSS_KEYS) {
      root.style.removeProperty(key)
    }
    return
  }

  const effectiveMode: ThemeBgMode =
    vars.bgMode === 'image' && !vars.bgImageDataUrl ? 'solid' : vars.bgMode

  const blurCss = vars.blur > 0 ? `blur(${vars.blur}px) saturate(${vars.saturate}%)` : 'none'
  const borderAlpha = vars.borderOpacity / 100
  const collapsedBorderAlpha = Math.min(0.18, borderAlpha * 0.4)
  const highlightAlpha = vars.highlightOpacity / 100

  root.dataset.themeCustom = '1'
  root.dataset.themeCustomBg = effectiveMode

  /* ---------- 壳体背景层 ---------- */
  if (effectiveMode === 'gradient') {
    const gAlpha = vars.gradientOpacity / 100
    const popAlpha = Math.min(0.96, Math.max(0.68, gAlpha + 0.28))
    root.style.setProperty('--custom-shell-bg', rgba(vars.gradientStart, gAlpha))
    root.style.setProperty('--custom-shell-grad', buildGradientCss(vars, gAlpha))
    root.style.setProperty('--custom-shell-pop-bg', rgba(vars.gradientEnd, popAlpha))
    root.style.setProperty('--custom-shell-pop-grad', buildGradientCss(vars, popAlpha))
  } else if (effectiveMode === 'image') {
    const imgOpacity = vars.bgImageOpacity / 100
    const imgDim = vars.bgImageDim / 100
    const baseAlpha = Math.max(0.18, Math.min(0.82, 0.26 + imgDim * 0.45))
    root.style.setProperty('--custom-shell-bg', rgba(vars.bgColor, Math.min(0.92, baseAlpha + 0.24)))
    root.style.setProperty('--custom-shell-grad', 'none')
    root.style.setProperty('--custom-shell-pop-bg', rgba(vars.bgColor, 0.72))
    root.style.setProperty('--custom-shell-pop-grad', 'none')
    if (lastAppliedRoot !== root || lastAppliedBgImageDataUrl !== vars.bgImageDataUrl) {
      root.style.setProperty('--custom-bg-image-url', `url("${vars.bgImageDataUrl}")`)
      lastAppliedBgImageDataUrl = vars.bgImageDataUrl
      lastAppliedRoot = root
    }
    root.style.setProperty('--custom-bg-image-fit', vars.bgImageFit)
    root.style.setProperty('--custom-bg-image-opacity', imgOpacity.toFixed(3))
    root.style.setProperty('--custom-bg-image-dim', imgDim.toFixed(3))
    root.style.setProperty(
      '--custom-bg-image-filter',
      vars.bgImageBlur > 0 ? `blur(${vars.bgImageBlur}px)` : 'none'
    )
    root.style.setProperty(
      '--custom-bg-image-scale',
      vars.bgImageBlur > 0 ? `scale(${(1 + Math.min(0.16, vars.bgImageBlur * 0.008)).toFixed(3)})` : 'none'
    )
    root.style.setProperty('--custom-bg-image-base', rgba(vars.bgColor, baseAlpha))
  } else {
    const alpha = vars.bgOpacity / 100
    const alphaTop = Math.min(1, alpha + 0.04)
    const alphaBottom = Math.max(0.06, alpha - 0.04)
    const popAlpha = Math.min(0.96, Math.max(0.58, alpha + 0.34))
    const solidGrad = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 8, alphaTop)} 0%, ${shiftRgb(vars.bgColor, -6, alphaBottom)} 100%)`
    const popGrad = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 6, popAlpha)} 0%, ${shiftRgb(vars.bgColor, -6, Math.max(0.52, popAlpha - 0.06))} 100%)`
    root.style.setProperty('--custom-shell-bg', rgba(vars.bgColor, alpha))
    root.style.setProperty('--custom-shell-grad', solidGrad)
    root.style.setProperty('--custom-shell-pop-bg', rgba(vars.bgColor, popAlpha))
    root.style.setProperty('--custom-shell-pop-grad', popGrad)
  }

  if (effectiveMode !== 'image') {
    lastAppliedBgImageDataUrl = null
    lastAppliedRoot = root
    root.style.removeProperty('--custom-bg-image-url')
    root.style.removeProperty('--custom-bg-image-fit')
    root.style.removeProperty('--custom-bg-image-opacity')
    root.style.removeProperty('--custom-bg-image-dim')
    root.style.removeProperty('--custom-bg-image-filter')
    root.style.removeProperty('--custom-bg-image-scale')
    root.style.removeProperty('--custom-bg-image-base')
  }

  root.style.setProperty('--custom-shell-blur', blurCss)

  /* ---------- 边框与镜面高光 ---------- */
  const shellBorder = rgba(vars.borderColor, borderAlpha)
  const softLine = rgba(vars.borderColor, Math.max(0.05, borderAlpha * 0.62))
  const strongLine = rgba(vars.borderColor, Math.min(0.88, borderAlpha * 1.25))
  const highlight = `rgba(255, 255, 255, ${highlightAlpha.toFixed(3)})`

  root.style.setProperty('--custom-shell-border', shellBorder)
  root.style.setProperty('--custom-shell-border-collapsed', rgba(vars.borderColor, collapsedBorderAlpha))
  root.style.setProperty('--custom-shell-highlight', highlight)
  root.style.setProperty('--line', softLine)
  root.style.setProperty('--line-strong', strongLine)
  root.style.setProperty('--pop-border', shellBorder)
  root.style.setProperty('--island-rim', shellBorder)
  root.style.setProperty('--island-top-sheen', highlight)
  root.style.setProperty('--glass-outer-border', shellBorder)
  root.style.setProperty('--glass-outer-highlight', highlight)
  root.style.setProperty('--glass-surface-border', softLine)
  root.style.setProperty('--glass-chip-border', softLine)

  /* ---------- 表面层级 ---------- */
  const cardBg = rgba(vars.cardColor, vars.cardOpacity / 100)
  const wellBg = rgba(vars.wellColor, vars.wellOpacity / 100)
  const chipBg = rgba(vars.chipColor, vars.chipOpacity / 100)
  const chipHoverBg = rgba(vars.chipColor, Math.min(1, vars.chipOpacity / 100 + 0.08))
  const selectedBg = rgba(vars.selectedColor, vars.selectedOpacity / 100)
  const selectedBorder = rgba(vars.selectedColor, Math.min(0.85, vars.selectedOpacity / 100 + 0.16))

  root.style.setProperty('--custom-card-bg', cardBg)
  root.style.setProperty('--custom-well-bg', wellBg)
  root.style.setProperty('--custom-chip-bg', chipBg)
  root.style.setProperty('--custom-chip-hover-bg', chipHoverBg)
  root.style.setProperty('--custom-selected-bg', selectedBg)
  root.style.setProperty('--custom-selected-border', selectedBorder)

  root.style.setProperty('--surface-2', cardBg)
  root.style.setProperty('--well-bg', wellBg)
  root.style.setProperty('--tile-rest-bg', cardBg)
  root.style.setProperty('--tile-surface', chipBg)
  root.style.setProperty('--glass-surface-bg', cardBg)
  root.style.setProperty('--glass-chip-bg', chipBg)
  root.style.setProperty('--glass-chip-hover-bg', chipHoverBg)
  root.style.setProperty('--glass-selected-bg', selectedBg)
  root.style.setProperty('--glass-selected-border', selectedBorder)
  root.style.setProperty('--glass-hover-bg', chipHoverBg)
  root.style.setProperty('--hover', chipHoverBg)
  root.style.setProperty('--active', selectedBg)
  root.style.setProperty('--capsule-chip-bg', chipBg)
  root.style.setProperty('--sb-card', cardBg)
  root.style.setProperty('--sb-ime-bg', chipBg)

  /* ---------- 文字层级 ---------- */
  root.style.setProperty('--text', vars.textPrimary)
  root.style.setProperty('--text-2', vars.textSecondary)
  root.style.setProperty('--text-3', vars.textTertiary)
  root.style.setProperty('--glass-text-1', vars.textPrimary)
  root.style.setProperty('--glass-text-2', vars.textSecondary)
  root.style.setProperty('--glass-text-3', vars.textTertiary)
  root.style.setProperty('--sb-ime-ink', vars.textPrimary)
  root.style.setProperty('--sb-clear-ink', vars.textSecondary)

  /* ---------- 强调与语义色 ---------- */
  const accentHover = shiftRgb(vars.accentColor, 26)
  const accentInk = shiftRgb(vars.accentColor, 48)
  const accentWeak = rgba(vars.accentColor, 0.18)
  const accentRing = rgba(vars.accentColor, 0.38)
  const accentText = relativeLuminance(vars.accentColor) > 0.52 ? '#0f172a' : '#f8fafc'

  root.style.setProperty('--custom-accent', vars.accentColor)
  root.style.setProperty('--custom-accent-hover', accentHover)
  root.style.setProperty('--custom-accent-weak', accentWeak)
  root.style.setProperty('--custom-accent-ring', accentRing)
  root.style.setProperty('--accent', vars.accentColor)
  root.style.setProperty('--accent-hover', accentHover)
  root.style.setProperty('--accent-ink', accentInk)
  root.style.setProperty('--accent-weak', accentWeak)
  root.style.setProperty('--accent-ring', accentRing)
  root.style.setProperty('--accent-text', accentText)
  root.style.setProperty('--volume-fill', vars.accentColor)
  root.style.setProperty('--volume-progress', vars.accentColor)

  root.style.setProperty('--success', vars.successColor)
  root.style.setProperty('--ok', vars.successColor)
  root.style.setProperty('--success-weak', rgba(vars.successColor, 0.16))
  root.style.setProperty('--tint-emerald', vars.successColor)
  root.style.setProperty('--tint-emerald-weak', rgba(vars.successColor, 0.16))
  root.style.setProperty('--tint-emerald-border', rgba(vars.successColor, 0.34))

  root.style.setProperty('--warning', vars.warningColor)
  root.style.setProperty('--warning-weak', rgba(vars.warningColor, 0.16))
  root.style.setProperty('--tint-amber', vars.warningColor)
  root.style.setProperty('--tint-amber-weak', rgba(vars.warningColor, 0.16))
  root.style.setProperty('--tint-amber-border', rgba(vars.warningColor, 0.34))

  root.style.setProperty('--danger', vars.dangerColor)
  root.style.setProperty('--danger-weak', rgba(vars.dangerColor, 0.16))
  root.style.setProperty('--danger-text', shiftRgb(vars.dangerColor, 46))
  root.style.setProperty('--tint-coral', vars.dangerColor)
  root.style.setProperty('--tint-coral-weak', rgba(vars.dangerColor, 0.16))
  root.style.setProperty('--tint-coral-border', rgba(vars.dangerColor, 0.34))
}

export interface SaveThemeCustomResult {
  vars: ThemeCustomVars
  storageWarning?: string
}

export interface SaveThemeCustomOptions {
  /** 为 true 时立即持久化并跨窗广播（用于开关、模板、图片上传、导入等离散操作） */
  immediate?: boolean
  /** 延迟防抖落盘时若触发存储配额警告的回调 */
  onStorageWarning?: (warning: string) => void
}

function persistAndBroadcastNow(normalized: ThemeCustomVars): SaveThemeCustomResult {
  let storageWarning: string | undefined
  let bgImageInStorage = false
  if (typeof window !== 'undefined') {
    try {
      // 背景图独立落盘且仅在内容变化时写入，拖动滑块/改色时全程零序列化大图
      if (normalized.bgImageDataUrl !== lastPersistedBgImage) {
        if (normalized.bgImageDataUrl) {
          window.localStorage.setItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY, normalized.bgImageDataUrl)
        } else {
          window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
        }
        lastPersistedBgImage = normalized.bgImageDataUrl
      }
      const lightVars: ThemeCustomVars = { ...normalized, bgImageDataUrl: '' }
      window.localStorage.setItem(THEME_CUSTOM_VARS_STORAGE_KEY, JSON.stringify(lightVars))
      bgImageInStorage = true
    } catch {
      storageWarning = '本地存储空间不足，已仅应用于当前窗口（建议更换较小背景图）'
    }
  }
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: bgImageInStorage ? { ...normalized, bgImageDataUrl: '' } : normalized,
    bgImageInStorage,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return { vars: normalized, storageWarning }
}

/** 立即冲刷待防抖的持久化与跨窗广播（关窗或组件卸载前调用防丢改动）。 */
export function flushPendingThemeCustomVars(): void {
  if (!pendingPersistVars) return
  const next = pendingPersistVars
  const warnCb = pendingStorageWarningHandler
  clearPendingPersistTimer()
  const res = persistAndBroadcastNow(next)
  if (res.storageWarning && warnCb) {
    warnCb(res.storageWarning)
  }
}

function ensurePageHideFlush(): void {
  if (pageHideBound || typeof window === 'undefined') return
  pageHideBound = true
  window.addEventListener('pagehide', () => flushPendingThemeCustomVars())
}

export function saveAndBroadcastThemeCustomVars(vars: ThemeCustomVars): ThemeCustomVars {
  return saveThemeCustomVarsWithStatus(vars, { immediate: true }).vars
}

export function saveThemeCustomVarsWithStatus(
  vars: ThemeCustomVars,
  options?: SaveThemeCustomOptions
): SaveThemeCustomResult {
  const normalized = normalizeThemeCustomVars(vars)
  // 当前窗口立即应用 CSS 变量保证跟手，持久化与跨窗广播支持 120ms 尾触发合并防抖
  applyThemeCustomVars(normalized)

  if (options?.immediate) {
    clearPendingPersistTimer()
    return persistAndBroadcastNow(normalized)
  }

  ensurePageHideFlush()
  pendingPersistVars = normalized
  pendingStorageWarningHandler = options?.onStorageWarning
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
  }
  pendingPersistTimer = setTimeout(() => {
    flushPendingThemeCustomVars()
  }, THEME_CUSTOM_SYNC_DEBOUNCE_MS)

  return { vars: normalized }
}

export function resetThemeCustomVars(): ThemeCustomVars {
  clearPendingPersistTimer()
  lastPersistedBgImage = ''
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(THEME_CUSTOM_VARS_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    } catch {
      // 忽略清理异常
    }
  }
  applyThemeCustomVars(DEFAULT_THEME_CUSTOM_VARS)
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: DEFAULT_THEME_CUSTOM_VARS,
    bgImageInStorage: true,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return DEFAULT_THEME_CUSTOM_VARS
}

/** 导出 JSON 文本（含版本头，方便分享与备份） */
export function exportThemeCustomVarsJson(vars: ThemeCustomVars): string {
  return JSON.stringify(
    {
      schema: 'desktophub-lite-theme-v2',
      exportedAt: new Date().toISOString(),
      theme: normalizeThemeCustomVars(vars),
    },
    null,
    2
  )
}

/** 解析并规范化导入的 JSON 配置 */
export function parseImportedThemeCustomVarsJson(rawText: string): ThemeCustomVars {
  const parsed = JSON.parse(rawText) as unknown
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('无效的 JSON 配置格式')
  }
  const obj = parsed as Record<string, unknown>
  const payload = obj.theme && typeof obj.theme === 'object' ? obj.theme : obj
  return normalizeThemeCustomVars({ ...(payload as Record<string, unknown>), enabled: true })
}

export interface CompressedBgImage {
  dataUrl: string
  width: number
  height: number
  bytes: number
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

let syncInitialized = false

export function initThemeCustomVarsSync(): void {
  if (typeof window === 'undefined') return
  applyThemeCustomVars(loadThemeCustomVars())
  if (syncInitialized) return
  syncInitialized = true

  window.addEventListener('storage', (e) => {
    if (
      e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
      e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY
    ) {
      applyThemeCustomVars(loadThemeCustomVars())
    }
  })

  void listenHost<ThemeCustomSyncPayload | ThemeCustomVars>(THEME_CUSTOM_VARS_EVENT, (payload) => {
    if (payload && typeof payload === 'object' && 'senderId' in payload && 'vars' in payload) {
      if (payload.senderId === WINDOW_SYNC_SENDER_ID) return
      const normalized = normalizeThemeCustomVars(payload.vars)
      const bgImageDataUrl =
        payload.bgImageInStorage && !normalized.bgImageDataUrl
          ? readStoredBgImage()
          : normalized.bgImageDataUrl
      applyThemeCustomVars({ ...normalized, bgImageDataUrl })
      return
    }
    const normalized = normalizeThemeCustomVars(payload)
    applyThemeCustomVars(normalized)
  }).catch(() => {})
}
