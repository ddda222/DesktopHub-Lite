/**
 * 主题自定义参数运行时共享状态、CSS 变量键清单与本地读取函数。
 *
 * 集中托管跨子模块共享的内存态（lastPersistedBgImage / lastActiveVars / lastActiveV3），
 * 确保 applyVars、importExport、presetStore 严格保持单向 DAG 且读写同一份状态。
 */
import { getCachedThemeAssetSync } from '@/lib/themeAssets'
import {
  V3_CUSTOM_CSS_KEYS,
  createDefaultThemeCustomV3,
  normalizeThemeCustomV3,
  type ThemeCustomV3,
} from '@/lib/themeCustomV3'
import { DEFAULT_THEME_CUSTOM_VARS } from './presetsData'
import { normalizeImageDataUrl, normalizeThemeCustomVars } from './registry'
import {
  THEME_CUSTOM_BG_IMAGE_STORAGE_KEY,
  THEME_CUSTOM_V3_STORAGE_KEY,
  THEME_CUSTOM_VARS_STORAGE_KEY,
  type ThemeCustomVars,
} from './types'

export const CUSTOM_CSS_KEYS = [
  /* 壳体与背景 */
  '--custom-shell-bg',
  '--custom-shell-grad',
  '--custom-shell-pop-bg',
  '--custom-shell-pop-grad',
  '--custom-shell-blur',
  '--glass-backdrop',
  '--glass-outer-blur',
  '--glass-blur',
  '--glass-saturate',
  '--bar-bg',
  '--surface',
  '--surface-glass',
  '--glass-outer-bg',
  '--glass-ear-bridge-bg',
  '--page-bg',
  '--stage-1',
  '--stage-2',
  '--custom-bg-image-url',
  '--custom-bg-image-fit',
  '--custom-bg-image-opacity',
  '--custom-bg-image-dim',
  '--custom-bg-image-filter',
  '--custom-bg-image-scale',
  '--custom-bg-image-base',
  /* 表面层级 */
  '--custom-card-bg',
  '--surface-2',
  '--tile-rest-bg',
  '--glass-surface-bg',
  '--glass-bg',
  '--glass-bg-strong',
  '--custom-well-bg',
  '--well-bg',
  '--custom-chip-bg',
  '--surface-3',
  '--tile-surface',
  '--glass-chip-bg',
  '--glass-bg-subtle',
  '--fill-1',
  '--fill-2',
  '--fill-3',
  '--custom-chip-hover-bg',
  '--hover',
  '--glass-hover-bg',
  '--glass-chip-hover-bg',
  '--custom-selected-bg',
  '--custom-selected-border',
  '--active',
  '--glass-selected-bg',
  '--glass-selected-border',
  '--pop-bg',
  /* 边框、描边、高光与阴影 */
  '--custom-shell-border',
  '--custom-shell-border-collapsed',
  '--pop-border',
  '--bar-border',
  '--island-rim',
  '--glass-outer-border',
  '--line',
  '--glass-surface-border',
  '--glass-chip-border',
  '--glass-border',
  '--glass-outline',
  '--line-strong',
  '--island-hem-a',
  '--island-hem-b',
  '--thumb-bg',
  '--custom-shell-highlight',
  '--island-top-sheen',
  '--glass-outer-highlight',
  '--card-shadow',
  '--glass-surface-shadow',
  '--glass-selected-shadow',
  '--seg-thumb-shadow',
  '--custom-shell-shadow',
  '--custom-shell-shadow-collapsed',
  '--glass-outer-shadow',
  '--subwin-outer-shadow',
  '--island-drop-shadow',
  '--bar-shadow',
  '--pop-shadow',
  /* 文字层级 */
  '--text',
  '--text-2',
  '--text-3',
  '--glass-text-1',
  '--glass-text-2',
  '--glass-text-3',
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
  '--glass-focus-ring',
  '--volume-fill',
  '--volume-progress',
  '--custom-volume-fill',
  '--success',
  '--ok',
  '--success-weak',
  '--wechat-brand',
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
  '--danger-solid',
  '--danger-solid-text',
  '--tint-coral',
  '--tint-coral-weak',
  '--tint-coral-border',
  /* 圆角几何体系（同心单一事实源） */
  '--r-shell',
  '--r-pop',
  '--r-sheet',
  '--glass-radius-panel',
  '--desk-expanded-radius',
  '--custom-r-pop',
  '--r-bar',
  '--custom-r-bar',
  '--r-card-base',
  '--r-card',
  '--r-menu',
  '--glass-radius-card',
  '--custom-r-card',
  '--btn-radius-base',
  '--r-control',
  '--custom-r-control',
  '--r-tile',
  '--custom-r-tile',
  '--r-chip',
  '--glass-radius-chip',
  '--custom-r-chip',
  '--r-inner',
  '--glass-radius-tag',
  '--r-badge',
  '--r-pill',
  /* 收起态胶囊微件 */
  '--capsule-track',
  '--capsule-chip-bg',
  '--capsule-chip-border',
  '--capsule-chip-shadow',
  '--capsule-divider',
  '--capsule-grip',
  '--capsule-sheen',
  '--capsule-drop-bg',
  '--capsule-drop-bg-active',
  '--capsule-drop-border',
  /* 交互动效手感 */
  '--dur-fast',
  '--dur',
  '--seg-dur',
  '--panel-enter-dur',
  '--btn-press-scale',
  '--btn-press-transform',
  /* Schema v3 全量扩展 CSS 变量 */
  ...V3_CUSTOM_CSS_KEYS,
] as const

let lastPersistedBgImage: string | null = null
let lastActiveVars: ThemeCustomVars | null = null
let lastActiveV3: ThemeCustomV3 | null = null

export function getLastPersistedBgImage(): string | null {
  return lastPersistedBgImage
}

export function setLastPersistedBgImage(value: string | null): void {
  lastPersistedBgImage = value
}

export function getLastActiveVars(): ThemeCustomVars | null {
  return lastActiveVars
}

export function setLastActiveVars(value: ThemeCustomVars | null): void {
  lastActiveVars = value
}

export function getLastActiveV3(): ThemeCustomV3 | null {
  return lastActiveV3
}

export function setLastActiveV3(value: ThemeCustomV3 | null): void {
  lastActiveV3 = value
}

const stateListeners = new Set<(vars: ThemeCustomVars, v3: ThemeCustomV3) => void>()

/** 订阅自定义主题变量与 v3 扩展状态变化（供边缘流光等运行期组件实时响应，含跨窗口同步）。 */
export function subscribeThemeCustomState(
  listener: (vars: ThemeCustomVars, v3: ThemeCustomV3) => void
): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

/** 内部广播内存状态变化给全部订阅方。 */
export function notifyThemeCustomState(vars: ThemeCustomVars, v3: ThemeCustomV3): void {
  for (const listener of stateListeners) {
    try {
      listener(vars, v3)
    } catch {
      // 隔离单个订阅方异常，避免影响其他监听器与变量应用
    }
  }
}

/** 内部复用：从独立存储键读取背景图 Data URL。 */
export function readStoredBgImage(): string {
  if (typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    return normalizeImageDataUrl(raw)
  } catch {
    return ''
  }
}

export function loadThemeCustomV3(): ThemeCustomV3 {
  if (typeof window === 'undefined') return createDefaultThemeCustomV3()
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_V3_STORAGE_KEY)
    if (!raw) return createDefaultThemeCustomV3()
    return normalizeThemeCustomV3(JSON.parse(raw))
  } catch {
    return createDefaultThemeCustomV3()
  }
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
      const v3 = loadThemeCustomV3()
      if (v3.backdropAssetId) {
        const cached = getCachedThemeAssetSync(v3.backdropAssetId)
        if (cached) return { ...normalized, bgImageDataUrl: cached.dataUrl }
      }
      return normalized
    }
    lastPersistedBgImage = normalized.bgImageDataUrl
    return normalized
  } catch {
    return DEFAULT_THEME_CUSTOM_VARS
  }
}
