/**
 * 墨融（ink）主题跨窗口统一配置单例（localStorage + Tauri 跨窗口实时广播）。
 *
 * 职责：
 * 1. 管理 4 套彻底零黑蓝调的 Paper Shaders × Vue Bits DecayCard 墨色预设：
 *    - `ghost`（宣白水墨，默认，浅色）
 *    - `ivory`（暖素米金，浅色）
 *    - `silver`（纯黑银丝，深色）
 *    - `amber`（黑曜暖金，深色）
 * 2. 实时同步 `document.documentElement.dataset.inkPreset` 与 `data-ink-tone="light" | "dark"`，
 *    驱动 `ink-decay-theme.css` 自动切换高对比浅/深色语义令牌；
 * 3. 支持 `decayIntensity`（0.25 ~ 1.5）与 `speed`（0.2 ~ 1.6）跨窗口实时同步。
 */
import { computed, reactive, ref, watch } from 'vue'
import { emitHost, invokeHost, isDesktop, listenHost } from '@/lib/desktop/desktop'
import { activeThemeMode } from '@/lib/themeMotion'

export type InkDecayPresetId = 'ghost' | 'ivory' | 'silver' | 'amber'
export type InkDecayTone = 'light' | 'dark'
export type InkRgba = readonly [number, number, number, number]

export interface InkDecayPresetSpec {
  id: InkDecayPresetId
  /** 设置页 4 字短标签 */
  label: string
  /** 极简预览色点 */
  swatch: string
  /** 自动映射的 CSS 高对比明暗极性 */
  tone: InkDecayTone
  /** Paper Shaders Neuro Noise 前景高光色（RGBA 0..1） */
  front: InkRgba
  /** Paper Shaders Neuro Noise 墨丝中调色（RGBA 0..1） */
  mid: InkRgba
  /** Paper Shaders Neuro Noise 基底纸/曜色（RGBA 0..1） */
  back: InkRgba
  /** Paper Shaders Neuro Noise 亮度偏移 */
  bright: number
  /** Paper Shaders Neuro Noise 对比度系数 */
  contrast: number
  /** Paper Shaders Neuro Noise 纹理缩放 */
  scale: number
  /** 中心可读性保护层基础色（RGB 0..1） */
  scrim: readonly [number, number, number]
}

export interface InkDecayConfig {
  preset: InkDecayPresetId
  decayIntensity: number
  speed: number
}

export const INK_DECAY_INTENSITY_RANGE = { min: 0.25, max: 1.5, step: 0.05 } as const
export const INK_DECAY_SPEED_RANGE = { min: 0.2, max: 1.6, step: 0.05 } as const

/** 4 套彻底零黑蓝调预设，默认选用 Paper Shaders 官方 Ghost 宣白水墨。 */
export const INK_DECAY_PRESETS: readonly InkDecayPresetSpec[] = [
  {
    id: 'ghost',
    label: '宣白水墨',
    swatch: '#f4f4f5',
    tone: 'light',
    front: [1, 1, 1, 1],
    mid: [0, 0, 0, 1],
    back: [1, 1, 1, 1],
    bright: 0.0,
    contrast: 1.0,
    scale: 0.55,
    scrim: [0.992, 0.992, 0.992],
  },
  {
    id: 'ivory',
    label: '暖素米金',
    swatch: '#c8a27a',
    tone: 'light',
    front: [1, 0.992, 0.975, 1],
    mid: [0.64, 0.49, 0.32, 1],
    back: [0.972, 0.956, 0.928, 1],
    bright: 0.02,
    contrast: 0.78,
    scale: 0.65,
    scrim: [0.978, 0.964, 0.938],
  },
  {
    id: 'silver',
    label: '纯黑银丝',
    swatch: '#8e9096',
    tone: 'dark',
    front: [1, 1, 1, 1],
    mid: [0.52, 0.53, 0.56, 1],
    back: [0.045, 0.045, 0.052, 1],
    bright: 0.04,
    contrast: 0.45,
    scale: 0.85,
    scrim: [0.058, 0.058, 0.064],
  },
  {
    id: 'amber',
    label: '黑曜暖金',
    swatch: '#c78745',
    tone: 'dark',
    front: [1, 0.96, 0.9, 1],
    mid: [0.78, 0.53, 0.27, 1],
    back: [0.052, 0.042, 0.036, 1],
    bright: 0.04,
    contrast: 0.48,
    scale: 0.88,
    scrim: [0.068, 0.056, 0.048],
  },
] as const

const PRESET_MAP: Readonly<Record<InkDecayPresetId, InkDecayPresetSpec>> = {
  ghost: INK_DECAY_PRESETS[0],
  ivory: INK_DECAY_PRESETS[1],
  silver: INK_DECAY_PRESETS[2],
  amber: INK_DECAY_PRESETS[3],
}

export const DEFAULT_INK_DECAY_CONFIG: Readonly<InkDecayConfig> = {
  preset: 'ghost',
  decayIntensity: 0.85,
  speed: 0.75,
}

const STORAGE_KEY = 'desktophub.inkDecay.v1'
const INK_SYNC_EVENT = 'ink-decay-changed'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function isInkDecayPresetId(value: unknown): value is InkDecayPresetId {
  return value === 'ghost' || value === 'ivory' || value === 'silver' || value === 'amber'
}

export function getInkDecayPresetSpec(id: InkDecayPresetId): InkDecayPresetSpec {
  return PRESET_MAP[id] ?? PRESET_MAP.ghost
}

export function getInkPresetTone(id: InkDecayPresetId): InkDecayTone {
  return getInkDecayPresetSpec(id).tone
}

export function sanitizeInkDecayConfig(input?: Partial<InkDecayConfig> | null): InkDecayConfig {
  const src = input ?? {}
  const num = (v: unknown, fallback: number, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback
  return {
    preset: isInkDecayPresetId(src.preset) ? src.preset : DEFAULT_INK_DECAY_CONFIG.preset,
    decayIntensity: num(
      src.decayIntensity,
      DEFAULT_INK_DECAY_CONFIG.decayIntensity,
      INK_DECAY_INTENSITY_RANGE.min,
      INK_DECAY_INTENSITY_RANGE.max,
    ),
    speed: num(
      src.speed,
      DEFAULT_INK_DECAY_CONFIG.speed,
      INK_DECAY_SPEED_RANGE.min,
      INK_DECAY_SPEED_RANGE.max,
    ),
  }
}

function loadStoredInkDecayConfig(): InkDecayConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_INK_DECAY_CONFIG }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_INK_DECAY_CONFIG }
    return sanitizeInkDecayConfig(JSON.parse(raw) as Partial<InkDecayConfig>)
  } catch {
    return { ...DEFAULT_INK_DECAY_CONFIG }
  }
}

/** 跨窗口共享的墨融主题响应式配置单例。 */
export const inkDecayConfig = reactive<InkDecayConfig>(loadStoredInkDecayConfig())

/** 墨色切换或外部显式触发时递增的脉冲序号，供各窗口内 DecayNeuroBackdrop 自动消融响应。 */
export const inkPresetBurstSeq = ref(0)

/** 当前墨色预设的完整着色器参数与明暗极性。 */
export const activeInkPresetSpec = computed<InkDecayPresetSpec>(() =>
  getInkDecayPresetSpec(inkDecayConfig.preset),
)

/** 当前墨色预设对应的浅/深高对比极性（ghost/ivory 为 light，silver/amber 为 dark）。 */
export const activeInkTone = computed<InkDecayTone>(() => activeInkPresetSpec.value.tone)

/** 同步 `data-ink-preset` 与 `data-ink-tone` 到根元素，确保 CSS 双色调令牌与真实明暗状态毫秒级一致。 */
export function syncInkDecayDomAttrs(preset: InkDecayPresetId = inkDecayConfig.preset): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const spec = getInkDecayPresetSpec(preset)
  root.dataset.inkPreset = spec.id
  root.dataset.inkTone = spec.tone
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

function applyRemoteInkConfig(payload: Partial<InkDecayConfig> | null | undefined): void {
  if (!payload) return
  const next = sanitizeInkDecayConfig(payload)
  const presetChanged = inkDecayConfig.preset !== next.preset
  const changed =
    presetChanged ||
    Math.abs(inkDecayConfig.decayIntensity - next.decayIntensity) > 1e-4 ||
    Math.abs(inkDecayConfig.speed - next.speed) > 1e-4
  syncInkDecayDomAttrs(next.preset)
  if (!changed) return
  applyingRemoteSync = true
  Object.assign(inkDecayConfig, next)
  if (presetChanged) {
    inkPresetBurstSeq.value++
  }
  queueMicrotask(() => {
    applyingRemoteSync = false
  })
}

if (typeof window !== 'undefined') {
  syncInkDecayDomAttrs(inkDecayConfig.preset)

  watch(
    () => inkDecayConfig.preset,
    (preset, prev) => {
      syncInkDecayDomAttrs(preset)
      if (prev && preset !== prev && !applyingRemoteSync) {
        inkPresetBurstSeq.value++
      }
    },
    { flush: 'sync' },
  )

  watch(
    () => ({ ...inkDecayConfig }),
    (next) => {
      if (applyingRemoteSync) return
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {
        // 忽略隐私模式或配额异常
      }
      if (isDesktop) {
        void invokeHost('broadcast_ink_decay', { payload: next }).catch(() => {
          void emitHost(INK_SYNC_EVENT, next).catch(() => {})
        })
      }
    },
    { flush: 'post' },
  )

  window.addEventListener('storage', (event) => {
    if (event.key !== STORAGE_KEY || !event.newValue) return
    try {
      applyRemoteInkConfig(JSON.parse(event.newValue) as Partial<InkDecayConfig>)
    } catch {
      // 忽略非法负载
    }
  })

  if (isDesktop) {
    void listenHost<Partial<InkDecayConfig>>(INK_SYNC_EVENT, (payload) => {
      applyRemoteInkConfig(payload)
    }).catch(() => {
      // 忽略桌面监听初始化异常
    })
  }
}

export function setInkDecayPreset(preset: InkDecayPresetId): void {
  if (!isInkDecayPresetId(preset) || inkDecayConfig.preset === preset) return
  inkDecayConfig.preset = preset
}

export function setInkDecayIntensity(value: number): void {
  if (!Number.isFinite(value)) return
  inkDecayConfig.decayIntensity = Number(
    clamp(value, INK_DECAY_INTENSITY_RANGE.min, INK_DECAY_INTENSITY_RANGE.max).toFixed(2),
  )
}

export function setInkDecaySpeed(value: number): void {
  if (!Number.isFinite(value)) return
  inkDecayConfig.speed = Number(
    clamp(value, INK_DECAY_SPEED_RANGE.min, INK_DECAY_SPEED_RANGE.max).toFixed(2),
  )
}

export function resetInkDecayConfig(): void {
  Object.assign(inkDecayConfig, DEFAULT_INK_DECAY_CONFIG)
}
