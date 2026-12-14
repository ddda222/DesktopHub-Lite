/**
 * 墨融（ink）主题全套参数、自定义模板固定与跨窗口持久化单例。
 *
 * 职责：
 * 1. 保留 4 套彻底零黑蓝调的内置只读基准模板（宣白水墨 / 暖素米金 / 纯黑银丝 / 黑曜暖金）；
 * 2. 放开全套 19 项可调参数（配色与明暗字色、Neuro Noise 4 项、Vue Bits DecayCard 9 项、可读性层次 2 项），
 *    全部执行严格边界钳位与等宽数值展示；
 * 3. 支持随时「固定为模板 / 更新模板 / 切换 / 重置 / 删除」，并经由 localStorage + Tauri 后端原子落盘
 *    `ink-decay-config.json` + 全局事件 `ink-decay-changed` 实现灵动岛 ↔ 设置窗口毫秒级同步与重启持久化。
 */
import { computed, reactive, ref, watch } from 'vue'
import { emitHost, invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { activeThemeMode } from '@/lib/themeMotion'

export type BuiltinInkPresetId = 'ghost' | 'ivory' | 'silver' | 'amber'
export type InkDecayPresetId = BuiltinInkPresetId
export type InkDecayTone = 'light' | 'dark'
export type InkDecayToneMode = 'auto' | 'light' | 'dark'
export type InkDecayTarget = 'backdrop' | 'shell'
export type InkRgba = readonly [number, number, number, number]

export interface InkDecayParams {
  /** 墨丝前景色（hex #rrggbb） */
  colorFront: string
  /** 墨丝中调色（hex #rrggbb） */
  colorMid: string
  /** 画布底色（hex #rrggbb） */
  colorBack: string
  /** 明暗字色模式：auto 按底色亮度自动判别 / light 浅底深字 / dark 深底浅字 */
  toneMode: InkDecayToneMode
  /** Neuro Noise 流速（0.00 ~ 2.50） */
  speed: number
  /** Neuro Noise 纹理缩放（0.30 ~ 3.00） */
  scale: number
  /** Neuro Noise 亮度偏移（0.00 ~ 1.00） */
  brightness: number
  /** Neuro Noise 对比度系数（0.00 ~ 1.00） */
  contrast: number
  /** Vue Bits DecayCard 最大液态扭曲幅度（0 ~ 120） */
  decayScale: number
  /** Vue Bits DecayCard 静息液态底量（0 ~ 40） */
  restDecay: number
  /** feTurbulence 基础频率（0.005 ~ 0.080） */
  turbulenceFreq: number
  /** feTurbulence 噪点层级（1 ~ 8 整数） */
  turbulenceOctaves: number
  /** 液态回弹阻尼系数（0.03 ~ 0.35） */
  lerpSpeed: number
  /** 鼠标移动速度灵敏度（0.20 ~ 3.00） */
  mouseSensitivity: number
  /** 展开/收起/切分类液态冲击倍率（0.00 ~ 2.00） */
  transitionBurst: number
  /** 啃边范围/深度（0.00 ~ 2.00，0 恢复光滑边缘，越高啃咬越深邃大胆） */
  edgeDecay: number
  /** 毛边碎度/锯齿细密度（0.00 ~ 2.00） */
  edgeJagged: number
  /** 咬边锐利度（0.20 ~ 1.00，低值柔墨晕染、高值硬朗老鼠咬痕） */
  edgeSharpness: number
  /** 浸墨边宽（0.00 ~ 1.00，控制咬痕内缘浸墨深边宽度与浓度） */
  edgeInkRim: number
  /** 飞墨密度（0.00 ~ 1.00，控制咬边外侧离散碎墨飞溅疏密） */
  splatterDensity: number
  /** 飞墨大小（0.30 ~ 2.00，控制离散飞墨颗粒粗细） */
  splatterSize: number
  /** 作用范围：backdrop 仅底纹 / shell 底纹+瞬态过渡联动 */
  decayTarget: InkDecayTarget
  /** 底纹浓度不透明度（0.15 ~ 1.00） */
  backdropOpacity: number
  /** 护眼衬底遮罩不透明度（0.00 ~ 0.90） */
  scrimOpacity: number
}

export type InkDecayNumericKey =
  | 'speed'
  | 'scale'
  | 'brightness'
  | 'contrast'
  | 'decayScale'
  | 'restDecay'
  | 'turbulenceFreq'
  | 'turbulenceOctaves'
  | 'lerpSpeed'
  | 'mouseSensitivity'
  | 'transitionBurst'
  | 'edgeDecay'
  | 'edgeJagged'
  | 'edgeSharpness'
  | 'edgeInkRim'
  | 'splatterDensity'
  | 'splatterSize'
  | 'backdropOpacity'
  | 'scrimOpacity'

export interface InkDecayTemplate {
  id: string
  name: string
  builtin?: boolean
  swatch: string
  params: InkDecayParams
  createdAt: number
  updatedAt: number
}

export interface InkDecayPresetSpec {
  id: BuiltinInkPresetId
  label: string
  swatch: string
  tone: InkDecayTone
  params: Readonly<InkDecayParams>
  front: InkRgba
  mid: InkRgba
  back: InkRgba
  bright: number
  contrast: number
  scale: number
  scrim: readonly [number, number, number]
}

export interface InkDecayPersistedState {
  version: 2
  activeTemplateId: string
  params: InkDecayParams
  templates: InkDecayTemplate[]
}

export interface InkDecaySliderSpec {
  key: InkDecayNumericKey
  label: string
  min: number
  max: number
  step: number
  digits: number
  unit?: string
  integer?: boolean
  group: 'neuro' | 'decay' | 'readability'
}

export const INK_DECAY_SLIDERS: readonly InkDecaySliderSpec[] = [
  // Neuro Noise 引擎（4 项）
  { key: 'speed', label: '流速', min: 0.0, max: 2.5, step: 0.05, digits: 2, unit: '×', group: 'neuro' },
  { key: 'scale', label: '缩放', min: 0.3, max: 3.0, step: 0.05, digits: 2, group: 'neuro' },
  { key: 'brightness', label: '亮度', min: 0.0, max: 1.0, step: 0.02, digits: 2, group: 'neuro' },
  { key: 'contrast', label: '对比度', min: 0.0, max: 1.0, step: 0.02, digits: 2, group: 'neuro' },
  // Vue Bits DecayCard 引擎（8 项）
  { key: 'decayScale', label: '扭曲幅度', min: 0, max: 120, step: 1, digits: 0, group: 'decay' },
  { key: 'restDecay', label: '静息啃边', min: 0, max: 40, step: 1, digits: 0, group: 'decay' },
  { key: 'turbulenceFreq', label: '噪点频率', min: 0.005, max: 0.08, step: 0.001, digits: 3, group: 'decay' },
  { key: 'turbulenceOctaves', label: '噪点层级', min: 1, max: 8, step: 1, digits: 0, integer: true, group: 'decay' },
  { key: 'lerpSpeed', label: '回弹阻尼', min: 0.03, max: 0.35, step: 0.01, digits: 2, group: 'decay' },
  { key: 'mouseSensitivity', label: '鼠标灵敏', min: 0.2, max: 3.0, step: 0.05, digits: 2, unit: '×', group: 'decay' },
  { key: 'transitionBurst', label: '开合冲击', min: 0.0, max: 2.0, step: 0.05, digits: 2, unit: '×', group: 'decay' },
  { key: 'edgeDecay', label: '啃边深度', min: 0.0, max: 2.0, step: 0.05, digits: 2, group: 'decay' },
  { key: 'edgeJagged', label: '毛边碎度', min: 0.0, max: 2.0, step: 0.05, digits: 2, group: 'decay' },
  { key: 'edgeSharpness', label: '咬边锐度', min: 0.2, max: 1.0, step: 0.02, digits: 2, group: 'decay' },
  { key: 'edgeInkRim', label: '浸墨边宽', min: 0.0, max: 1.0, step: 0.02, digits: 2, group: 'decay' },
  { key: 'splatterDensity', label: '飞墨密度', min: 0.0, max: 1.0, step: 0.02, digits: 2, group: 'decay' },
  { key: 'splatterSize', label: '飞墨大小', min: 0.3, max: 2.0, step: 0.05, digits: 2, group: 'decay' },
  // 可读性与层次（2 项）
  { key: 'backdropOpacity', label: '底纹浓度', min: 0.15, max: 1.0, step: 0.02, digits: 2, group: 'readability' },
  { key: 'scrimOpacity', label: '护眼衬底', min: 0.0, max: 0.9, step: 0.02, digits: 2, group: 'readability' },
] as const

const SLIDER_SPEC_MAP: Readonly<Record<InkDecayNumericKey, InkDecaySliderSpec>> = Object.fromEntries(
  INK_DECAY_SLIDERS.map((s) => [s.key, s]),
) as Record<InkDecayNumericKey, InkDecaySliderSpec>

export const INK_DECAY_INTENSITY_RANGE = { min: 0.25, max: 1.5, step: 0.05 } as const
export const INK_DECAY_SPEED_RANGE = { min: 0.0, max: 2.5, step: 0.05 } as const
export const MAX_CUSTOM_TEMPLATES = 24

const HEX_COLOR_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 归一化 hex 颜色为标准 6 位小写 `#rrggbb`，非法输入回退到 fallback。 */
export function normalizeHexColor(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!HEX_COLOR_RE.test(trimmed)) return fallback
  if (trimmed.length === 4) {
    const r = trimmed[1]
    const g = trimmed[2]
    const b = trimmed[3]
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return trimmed.toLowerCase()
}

/** 将 `#rrggbb` 解析为 `[r, g, b, 1]`（0..1 归一化浮点）。 */
export function hexToRgba01(hex: string, fallback: InkRgba = [1, 1, 1, 1]): InkRgba {
  const clean = normalizeHexColor(hex, '')
  if (!clean) return fallback
  const r = parseInt(clean.slice(1, 3), 16) / 255
  const g = parseInt(clean.slice(3, 5), 16) / 255
  const b = parseInt(clean.slice(5, 7), 16) / 255
  return [r, g, b, 1]
}

/** 计算 `#rrggbb` 的 WCAG 相对亮度（0..1）。 */
export function hexLuminance(hex: string): number {
  const [r, g, b] = hexToRgba01(hex, [1, 1, 1, 1])
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

/** 根据完整参数解析生效的浅/深字色极性（auto 时按底色亮度自动判别）。 */
export function resolveInkTone(params: Pick<InkDecayParams, 'colorBack' | 'toneMode'>): InkDecayTone {
  if (params.toneMode === 'light' || params.toneMode === 'dark') return params.toneMode
  return hexLuminance(params.colorBack) >= 0.36 ? 'light' : 'dark'
}

/** 4 套彻底零黑蓝调内置基准模板（不可删除）。 */
const BUILTIN_PARAMS: Readonly<Record<BuiltinInkPresetId, InkDecayParams>> = {
  ghost: {
    colorFront: '#ffffff',
    colorMid: '#000000',
    colorBack: '#ffffff',
    toneMode: 'auto',
    speed: 0.75,
    scale: 0.55,
    brightness: 0.0,
    contrast: 1.0,
    decayScale: 52,
    restDecay: 10,
    turbulenceFreq: 0.022,
    turbulenceOctaves: 4,
    lerpSpeed: 0.11,
    mouseSensitivity: 1.35,
    transitionBurst: 1.15,
    edgeDecay: 0.96,
    edgeJagged: 0.96,
    edgeSharpness: 0.84,
    edgeInkRim: 0.58,
    splatterDensity: 0.66,
    splatterSize: 1.05,
    decayTarget: 'backdrop',
    backdropOpacity: 1.0,
    scrimOpacity: 0.44,
  },
  ivory: {
    colorFront: '#fffdf9',
    colorMid: '#a37d52',
    colorBack: '#f8f4ed',
    toneMode: 'auto',
    speed: 0.7,
    scale: 0.65,
    brightness: 0.02,
    contrast: 0.78,
    decayScale: 50,
    restDecay: 9,
    turbulenceFreq: 0.021,
    turbulenceOctaves: 4,
    lerpSpeed: 0.11,
    mouseSensitivity: 1.3,
    transitionBurst: 1.1,
    edgeDecay: 0.92,
    edgeJagged: 0.92,
    edgeSharpness: 0.82,
    edgeInkRim: 0.56,
    splatterDensity: 0.62,
    splatterSize: 1.0,
    decayTarget: 'backdrop',
    backdropOpacity: 1.0,
    scrimOpacity: 0.44,
  },
  silver: {
    colorFront: '#ffffff',
    colorMid: '#85878f',
    colorBack: '#0b0b0d',
    toneMode: 'auto',
    speed: 0.75,
    scale: 0.85,
    brightness: 0.04,
    contrast: 0.45,
    decayScale: 56,
    restDecay: 10,
    turbulenceFreq: 0.023,
    turbulenceOctaves: 4,
    lerpSpeed: 0.11,
    mouseSensitivity: 1.35,
    transitionBurst: 1.15,
    edgeDecay: 1.02,
    edgeJagged: 1.0,
    edgeSharpness: 0.86,
    edgeInkRim: 0.6,
    splatterDensity: 0.7,
    splatterSize: 1.08,
    decayTarget: 'backdrop',
    backdropOpacity: 1.0,
    scrimOpacity: 0.42,
  },
  amber: {
    colorFront: '#fff5e6',
    colorMid: '#c78745',
    colorBack: '#0d0b09',
    toneMode: 'auto',
    speed: 0.75,
    scale: 0.88,
    brightness: 0.04,
    contrast: 0.48,
    decayScale: 56,
    restDecay: 10,
    turbulenceFreq: 0.023,
    turbulenceOctaves: 4,
    lerpSpeed: 0.11,
    mouseSensitivity: 1.35,
    transitionBurst: 1.15,
    edgeDecay: 1.0,
    edgeJagged: 0.98,
    edgeSharpness: 0.85,
    edgeInkRim: 0.6,
    splatterDensity: 0.68,
    splatterSize: 1.08,
    decayTarget: 'backdrop',
    backdropOpacity: 1.0,
    scrimOpacity: 0.42,
  },
}

function makePresetSpec(
  id: BuiltinInkPresetId,
  label: string,
  swatch: string,
  scrim: readonly [number, number, number],
): InkDecayPresetSpec {
  const params = BUILTIN_PARAMS[id]
  return {
    id,
    label,
    swatch,
    tone: resolveInkTone(params),
    params,
    front: hexToRgba01(params.colorFront),
    mid: hexToRgba01(params.colorMid),
    back: hexToRgba01(params.colorBack),
    bright: params.brightness,
    contrast: params.contrast,
    scale: params.scale,
    scrim,
  }
}

export const INK_DECAY_PRESETS: readonly InkDecayPresetSpec[] = [
  makePresetSpec('ghost', '宣白水墨', '#f4f4f5', [0.992, 0.992, 0.992]),
  makePresetSpec('ivory', '暖素米金', '#c8a27a', [0.978, 0.964, 0.938]),
  makePresetSpec('silver', '纯黑银丝', '#8e9096', [0.058, 0.058, 0.064]),
  makePresetSpec('amber', '黑曜暖金', '#c78745', [0.068, 0.056, 0.048]),
] as const

export const BUILTIN_INK_TEMPLATES: readonly InkDecayTemplate[] = INK_DECAY_PRESETS.map((p) => ({
  id: p.id,
  name: p.label,
  builtin: true,
  swatch: p.swatch,
  params: { ...p.params },
  createdAt: 0,
  updatedAt: 0,
}))

const PRESET_MAP: Readonly<Record<BuiltinInkPresetId, InkDecayPresetSpec>> = {
  ghost: INK_DECAY_PRESETS[0],
  ivory: INK_DECAY_PRESETS[1],
  silver: INK_DECAY_PRESETS[2],
  amber: INK_DECAY_PRESETS[3],
}

export const DEFAULT_INK_DECAY_PARAMS: Readonly<InkDecayParams> = { ...BUILTIN_PARAMS.ghost }

export const DEFAULT_INK_DECAY_STATE: Readonly<InkDecayPersistedState> = {
  version: 2,
  activeTemplateId: 'ghost',
  params: { ...DEFAULT_INK_DECAY_PARAMS },
  templates: [],
}

const STORAGE_KEY = 'desktophub.inkDecay.v2'
const LEGACY_STORAGE_KEY = 'desktophub.inkDecay.v1'
const INK_SYNC_EVENT = 'ink-decay-changed'

export function isInkDecayPresetId(value: unknown): value is BuiltinInkPresetId {
  return value === 'ghost' || value === 'ivory' || value === 'silver' || value === 'amber'
}

export function getInkDecayPresetSpec(id: BuiltinInkPresetId): InkDecayPresetSpec {
  return PRESET_MAP[id] ?? PRESET_MAP.ghost
}

export function getInkPresetTone(id: BuiltinInkPresetId): InkDecayTone {
  return getInkDecayPresetSpec(id).tone
}

/** 对任意外部参数对象执行严格边界钳位与合法化，缺省项回退到 fallback。 */
export function sanitizeInkDecayParams(
  input?: Partial<InkDecayParams> | null,
  fallback: Readonly<InkDecayParams> = DEFAULT_INK_DECAY_PARAMS,
): InkDecayParams {
  const src = input ?? {}
  const num = (key: InkDecayNumericKey): number => {
    const spec = SLIDER_SPEC_MAP[key]
    const raw = src[key]
    const base = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback[key]
    const clamped = clamp(base, spec.min, spec.max)
    if (spec.integer) return Math.round(clamped)
    const factor = Math.pow(10, spec.digits)
    return Math.round(clamped * factor) / factor
  }
  const toneMode: InkDecayToneMode =
    src.toneMode === 'auto' || src.toneMode === 'light' || src.toneMode === 'dark'
      ? src.toneMode
      : fallback.toneMode
  const decayTarget: InkDecayTarget =
    src.decayTarget === 'backdrop' || src.decayTarget === 'shell'
      ? src.decayTarget
      : fallback.decayTarget
  return {
    colorFront: normalizeHexColor(src.colorFront, fallback.colorFront),
    colorMid: normalizeHexColor(src.colorMid, fallback.colorMid),
    colorBack: normalizeHexColor(src.colorBack, fallback.colorBack),
    toneMode,
    speed: num('speed'),
    scale: num('scale'),
    brightness: num('brightness'),
    contrast: num('contrast'),
    decayScale: num('decayScale'),
    restDecay: num('restDecay'),
    turbulenceFreq: num('turbulenceFreq'),
    turbulenceOctaves: num('turbulenceOctaves'),
    lerpSpeed: num('lerpSpeed'),
    mouseSensitivity: num('mouseSensitivity'),
    transitionBurst: num('transitionBurst'),
    edgeDecay: num('edgeDecay'),
    edgeJagged: num('edgeJagged'),
    edgeSharpness: num('edgeSharpness'),
    edgeInkRim: num('edgeInkRim'),
    splatterDensity: num('splatterDensity'),
    splatterSize: num('splatterSize'),
    decayTarget,
    backdropOpacity: num('backdropOpacity'),
    scrimOpacity: num('scrimOpacity'),
  }
}

export function areInkDecayParamsEqual(a: Readonly<InkDecayParams>, b: Readonly<InkDecayParams>): boolean {
  if (
    a.colorFront !== b.colorFront ||
    a.colorMid !== b.colorMid ||
    a.colorBack !== b.colorBack ||
    a.toneMode !== b.toneMode ||
    a.decayTarget !== b.decayTarget
  ) {
    return false
  }
  for (const spec of INK_DECAY_SLIDERS) {
    if (Math.abs(a[spec.key] - b[spec.key]) > 1e-4) return false
  }
  return true
}

function sanitizeTemplateName(name: unknown, existingNames: ReadonlySet<string>): string {
  const cleaned = typeof name === 'string' ? name.trim().replace(/\s+/g, ' ').slice(0, 24) : ''
  if (cleaned) return cleaned
  let index = 1
  while (existingNames.has(`墨融模板 ${index}`)) index++
  return `墨融模板 ${index}`
}

function deriveTemplateSwatch(params: InkDecayParams): string {
  // 浅底取墨丝色或前景色，深底取墨丝色，确保预览小圆点具有辨识度
  return params.colorMid !== params.colorBack ? params.colorMid : params.colorFront
}

function sanitizeCustomTemplates(raw: unknown): InkDecayTemplate[] {
  if (!Array.isArray(raw)) return []
  const seenIds = new Set<string>(BUILTIN_INK_TEMPLATES.map((t) => t.id))
  const seenNames = new Set<string>()
  const out: InkDecayTemplate[] = []
  for (const item of raw) {
    if (out.length >= MAX_CUSTOM_TEMPLATES) break
    if (!item || typeof item !== 'object') continue
    const rec = item as Partial<InkDecayTemplate>
    const rawId = typeof rec.id === 'string' ? rec.id.trim() : ''
    if (!rawId || seenIds.has(rawId)) continue
    seenIds.add(rawId)
    const params = sanitizeInkDecayParams(rec.params)
    const name = sanitizeTemplateName(rec.name, seenNames)
    seenNames.add(name)
    const createdAt = typeof rec.createdAt === 'number' && Number.isFinite(rec.createdAt) ? rec.createdAt : Date.now()
    const updatedAt = typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt
    out.push({
      id: rawId,
      name,
      builtin: false,
      swatch: normalizeHexColor(rec.swatch, deriveTemplateSwatch(params)),
      params,
      createdAt,
      updatedAt,
    })
  }
  return out
}

/** 将任意外部/持久化负载（兼容 v1 与 v2）归一化为完整合法的 `InkDecayPersistedState`。 */
export function sanitizeInkDecayState(input?: unknown): InkDecayPersistedState {
  if (!input || typeof input !== 'object') {
    return {
      version: 2,
      activeTemplateId: 'ghost',
      params: { ...DEFAULT_INK_DECAY_PARAMS },
      templates: [],
    }
  }
  const rec = input as Record<string, unknown>

  // 兼容 v1 旧格式：{ preset, decayIntensity, speed }
  if (rec.version !== 2 && !rec.params && isInkDecayPresetId(rec.preset)) {
    const base = BUILTIN_PARAMS[rec.preset]
    const legacyIntensity =
      typeof rec.decayIntensity === 'number' && Number.isFinite(rec.decayIntensity)
        ? clamp(rec.decayIntensity, 0.25, 1.5)
        : 0.85
    const params = sanitizeInkDecayParams(
      {
        ...base,
        speed: typeof rec.speed === 'number' ? rec.speed : base.speed,
        decayScale: Math.round(clamp(legacyIntensity * 56, 0, 120)),
        edgeDecay: Number(clamp(legacyIntensity * 0.56, 0, 1).toFixed(2)),
      },
      base,
    )
    return {
      version: 2,
      activeTemplateId: rec.preset,
      params,
      templates: [],
    }
  }

  const templates = sanitizeCustomTemplates(rec.templates)
  const allTemplates = [...BUILTIN_INK_TEMPLATES, ...templates]
  const rawActiveId = typeof rec.activeTemplateId === 'string' ? rec.activeTemplateId.trim() : ''
  const matched = allTemplates.find((t) => t.id === rawActiveId)
  const activeTemplateId = matched ? matched.id : 'ghost'
  const fallbackParams = matched ? matched.params : DEFAULT_INK_DECAY_PARAMS
  const params = sanitizeInkDecayParams(rec.params as Partial<InkDecayParams> | undefined, fallbackParams)

  return {
    version: 2,
    activeTemplateId,
    params,
    templates,
  }
}

export function serializeInkDecayState(state: InkDecayPersistedState): string {
  return JSON.stringify(sanitizeInkDecayState(state))
}

export function deserializeInkDecayState(raw: string | null | undefined): InkDecayPersistedState {
  if (!raw) return sanitizeInkDecayState(null)
  try {
    return sanitizeInkDecayState(JSON.parse(raw))
  } catch {
    return sanitizeInkDecayState(null)
  }
}

function clonePersistedState(state: InkDecayPersistedState): InkDecayPersistedState {
  return {
    version: 2,
    activeTemplateId: state.activeTemplateId,
    params: { ...state.params },
    templates: state.templates.map((t) => ({ ...t, params: { ...t.params } })),
  }
}

function loadStoredInkDecayState(): InkDecayPersistedState {
  if (typeof window === 'undefined') return sanitizeInkDecayState(null)
  try {
    const v2 = window.localStorage.getItem(STORAGE_KEY)
    if (v2) return deserializeInkDecayState(v2)
    const v1 = window.localStorage.getItem(LEGACY_STORAGE_KEY)
    if (v1) return deserializeInkDecayState(v1)
  } catch {
    // 忽略隐私模式或配额异常
  }
  return sanitizeInkDecayState(null)
}

/** 跨窗口共享的墨融完整状态单例（含 19 项可调参数与用户固定模板列表）。 */
export const inkDecayState = reactive<InkDecayPersistedState>(loadStoredInkDecayState())

/**
 * 兼容轻量只读/读写访问入口（供既有组件、测试脚本与 `window.__hub.inkDecay` 消费）。
 * 读写 `preset`/`speed`/`decayIntensity` 均直接映射到底层 `inkDecayState`。
 */
export const inkDecayConfig = reactive({
  get preset(): BuiltinInkPresetId {
    return isInkDecayPresetId(inkDecayState.activeTemplateId) ? inkDecayState.activeTemplateId : 'ghost'
  },
  set preset(id: BuiltinInkPresetId) {
    applyInkDecayTemplate(id)
  },
  get speed(): number {
    return inkDecayState.params.speed
  },
  set speed(v: number) {
    setInkDecayParam('speed', v)
  },
  get decayIntensity(): number {
    return Number(clamp(inkDecayState.params.decayScale / 56, 0.25, 1.5).toFixed(2))
  },
  set decayIntensity(v: number) {
    if (!Number.isFinite(v)) return
    const clamped = clamp(v, 0.25, 1.5)
    inkDecayState.params.decayScale = Math.round(clamp(clamped * 56, 0, 120))
    inkDecayState.params.edgeDecay = Number(clamp(clamped * 0.56, 0, 1).toFixed(2))
  },
})

/** 模板/预设切换或外部显式触发时递增的脉冲序号，供各窗口 DecayNeuroBackdrop 自动液态爆发。 */
export const inkPresetBurstSeq = ref(0)

/** 所有可选模板列表（内置 4 套在前 + 用户自定义模板在后）。 */
export const allInkDecayTemplates = computed<readonly InkDecayTemplate[]>(() => [
  ...BUILTIN_INK_TEMPLATES,
  ...inkDecayState.templates,
])

/** 当前激活模板对象。 */
export const activeInkTemplate = computed<InkDecayTemplate>(() => {
  return (
    allInkDecayTemplates.value.find((t) => t.id === inkDecayState.activeTemplateId) ??
    BUILTIN_INK_TEMPLATES[0]
  )
})

/** 当前参数相对已选模板是否存在未保存改动。 */
export const isActiveInkTemplateDirty = computed<boolean>(() => {
  return !areInkDecayParamsEqual(inkDecayState.params, activeInkTemplate.value.params)
})

/** 当前生效的浅/深字色极性（自动按底色亮度或用户手动强制）。 */
export const activeInkTone = computed<InkDecayTone>(() => resolveInkTone(inkDecayState.params))

/** 兼容既有只读规格计算属性。 */
export const activeInkPresetSpec = computed<InkDecayPresetSpec>(() => {
  const builtinId = isInkDecayPresetId(inkDecayState.activeTemplateId)
    ? inkDecayState.activeTemplateId
    : 'ghost'
  const p = inkDecayState.params
  const tone = resolveInkTone(p)
  const backRgb = hexToRgba01(p.colorBack)
  return {
    id: builtinId,
    label: activeInkTemplate.value.name,
    swatch: activeInkTemplate.value.swatch,
    tone,
    params: { ...p },
    front: hexToRgba01(p.colorFront),
    mid: hexToRgba01(p.colorMid),
    back: backRgb,
    bright: p.brightness,
    contrast: p.contrast,
    scale: p.scale,
    scrim: [backRgb[0], backRgb[1], backRgb[2]],
  }
})

/** 同步 `data-ink-preset` 与 `data-ink-tone` 到根元素，确保 CSS 双色调令牌与真实明暗状态毫秒级一致。 */
export function syncInkDecayDomAttrs(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const builtinId = isInkDecayPresetId(inkDecayState.activeTemplateId)
    ? inkDecayState.activeTemplateId
    : 'custom'
  root.dataset.inkPreset = builtinId
  root.dataset.inkTone = resolveInkTone(inkDecayState.params)
}

/** 响应式判断当前是否处于墨融（ink）主题。 */
export function useInkThemeActive() {
  return computed(() => {
    if (activeThemeMode.value) return activeThemeMode.value === 'ink'
    if (typeof document !== 'undefined') {
      return document.documentElement.dataset.theme === 'ink'
    }
    return false
  })
}

let applyingRemoteSync = false
let diskSaveTimer: number | null = null

function writeLocalStorage(snapshot: InkDecayPersistedState): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // 忽略存储配额异常
  }
}

function persistInkDecayToHost(snapshot: InkDecayPersistedState, immediate: boolean): void {
  writeLocalStorage(snapshot)
  if (!isDesktop) return
  // 即时广播给所有 WebView2 窗口（灵动岛 0ms 响应滑块拖动）
  void invokeHost('broadcast_ink_decay', { payload: snapshot }).catch(() => {
    void emitHost(INK_SYNC_EVENT, snapshot).catch(() => {})
  })
  if (diskSaveTimer !== null) {
    window.clearTimeout(diskSaveTimer)
    diskSaveTimer = null
  }
  const writeDisk = () => {
    diskSaveTimer = null
    void invokeHost('save_ink_decay_config', { payload: snapshot }).catch(() => {
      // 忽略预览/无后端写入异常
    })
  }
  if (immediate) {
    writeDisk()
  } else {
    diskSaveTimer = window.setTimeout(writeDisk, 200)
  }
}

function applyRemoteInkState(payload: unknown): void {
  if (!payload || typeof payload !== 'object') return
  const next = sanitizeInkDecayState(payload)
  const templateChanged = inkDecayState.activeTemplateId !== next.activeTemplateId
  const prevSerialized = JSON.stringify(clonePersistedState(inkDecayState))
  const nextSerialized = JSON.stringify(next)
  if (prevSerialized === nextSerialized) {
    syncInkDecayDomAttrs()
    return
  }
  applyingRemoteSync = true
  inkDecayState.activeTemplateId = next.activeTemplateId
  Object.assign(inkDecayState.params, next.params)
  inkDecayState.templates.splice(0, inkDecayState.templates.length, ...next.templates)
  syncInkDecayDomAttrs()
  writeLocalStorage(next)
  if (templateChanged) {
    inkPresetBurstSeq.value++
  }
  queueMicrotask(() => {
    applyingRemoteSync = false
  })
}

if (typeof window !== 'undefined') {
  syncInkDecayDomAttrs()

  watch(
    () => [inkDecayState.activeTemplateId, inkDecayState.params.colorBack, inkDecayState.params.toneMode] as const,
    () => syncInkDecayDomAttrs(),
    { flush: 'sync' },
  )

  watch(
    () => clonePersistedState(inkDecayState),
    (snapshot) => {
      if (applyingRemoteSync) return
      persistInkDecayToHost(snapshot, false)
    },
    { flush: 'post' },
  )

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      applyRemoteInkState(JSON.parse(event.newValue))
    } catch {
      // 忽略非法负载
    }
  })

  if (isDesktop) {
    // 桌面启动时从后端原子配置文件回填（确保重开软件后完整恢复参数与自定义模板）
    void invokeHost<InkDecayPersistedState | null>('read_ink_decay_config')
      .then((persisted) => {
        if (persisted) {
          applyRemoteInkState(persisted)
        }
      })
      .catch(() => {
        // 忽略读取异常，沿用本地缓存/默认值
      })

    void listenHost<InkDecayPersistedState>(INK_SYNC_EVENT, (payload) => {
      applyRemoteInkState(payload)
    }).catch(() => {
      // 忽略监听初始化异常
    })
  }
}

/** 更新单项参数并自动边界钳位。 */
export function setInkDecayParam<K extends keyof InkDecayParams>(key: K, value: InkDecayParams[K]): void {
  const next = sanitizeInkDecayParams({ ...inkDecayState.params, [key]: value }, inkDecayState.params)
  Object.assign(inkDecayState.params, next)
}

/** 应用内置或自定义模板并立即触发液态爆发与跨窗口落盘。 */
export function applyInkDecayTemplate(id: string): boolean {
  const target = allInkDecayTemplates.value.find((t) => t.id === id)
  if (!target) return false
  inkDecayState.activeTemplateId = target.id
  Object.assign(inkDecayState.params, sanitizeInkDecayParams(target.params))
  syncInkDecayDomAttrs()
  inkPresetBurstSeq.value++
  persistInkDecayToHost(clonePersistedState(inkDecayState), true)
  return true
}

/** 将当前全套参数固定保存为新自定义模板（留空自动命名「墨融模板 1 / 2 …」）。 */
export function pinInkDecayTemplate(name?: string): InkDecayTemplate | null {
  if (inkDecayState.templates.length >= MAX_CUSTOM_TEMPLATES) return null
  const existingNames = new Set(allInkDecayTemplates.value.map((t) => t.name))
  const finalName = sanitizeTemplateName(name, existingNames)
  const now = Date.now()
  const params = sanitizeInkDecayParams(inkDecayState.params)
  const template: InkDecayTemplate = {
    id: `custom-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: finalName,
    builtin: false,
    swatch: deriveTemplateSwatch(params),
    params,
    createdAt: now,
    updatedAt: now,
  }
  inkDecayState.templates.push(template)
  inkDecayState.activeTemplateId = template.id
  syncInkDecayDomAttrs()
  inkPresetBurstSeq.value++
  persistInkDecayToHost(clonePersistedState(inkDecayState), true)
  return template
}

/** 用当前参数覆写更新指定（或当前激活的）自定义模板（内置模板不可修改）。 */
export function updateInkDecayTemplate(id: string = inkDecayState.activeTemplateId): boolean {
  const target = inkDecayState.templates.find((t) => t.id === id)
  if (!target) return false
  const params = sanitizeInkDecayParams(inkDecayState.params)
  target.params = params
  target.swatch = deriveTemplateSwatch(params)
  target.updatedAt = Date.now()
  persistInkDecayToHost(clonePersistedState(inkDecayState), true)
  return true
}

/** 删除指定自定义模板（内置 4 套基准模板受保护不可删除）。 */
export function deleteInkDecayTemplate(id: string): boolean {
  const idx = inkDecayState.templates.findIndex((t) => t.id === id)
  if (idx === -1) return false
  inkDecayState.templates.splice(idx, 1)
  if (inkDecayState.activeTemplateId === id) {
    const fallback = inkDecayState.templates[Math.max(0, idx - 1)] ?? BUILTIN_INK_TEMPLATES[0]
    inkDecayState.activeTemplateId = fallback.id
    Object.assign(inkDecayState.params, sanitizeInkDecayParams(fallback.params))
    syncInkDecayDomAttrs()
    inkPresetBurstSeq.value++
  }
  persistInkDecayToHost(clonePersistedState(inkDecayState), true)
  return true
}

/** 将当前参数重置为当前激活模板的保存原值。 */
export function resetActiveInkTemplate(): void {
  const tpl = activeInkTemplate.value
  Object.assign(inkDecayState.params, sanitizeInkDecayParams(tpl.params))
  syncInkDecayDomAttrs()
  inkPresetBurstSeq.value++
  persistInkDecayToHost(clonePersistedState(inkDecayState), true)
}

/* ---- 兼容旧签名便捷函数 ---- */
export function setInkDecayPreset(preset: BuiltinInkPresetId): void {
  if (!isInkDecayPresetId(preset)) return
  applyInkDecayTemplate(preset)
}

export function setInkDecayIntensity(value: number): void {
  inkDecayConfig.decayIntensity = value
}

export function setInkDecaySpeed(value: number): void {
  setInkDecayParam('speed', value)
}

export function resetInkDecayConfig(): void {
  applyInkDecayTemplate('ghost')
}
