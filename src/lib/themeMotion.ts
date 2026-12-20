/**
 * 主题级动效覆盖表（框架无关版）。
 * 当前收口为单浅色主题（light），保留扩展点以便后续增加其他主题时按主题微调动效。
 */
import type { ThemeMode } from './themes'
import type { MotionPreset } from './motionPresets'

export type ThemeThreeStageSpringOverride = Partial<{
  duration: number
  ease: string
  overshoot: boolean
}>

export interface ThemePhysicsProfileOverride {
  damping: number
  omega: number
}

export interface ThemeMotionOverride {
  preset?: Partial<Omit<MotionPreset, 'mode'>>
  threeStageSpring?: Partial<Record<'expand' | 'collapse' | 'pulse' | 'direct-jump', ThemeThreeStageSpringOverride>>
  physics?: ThemePhysicsProfileOverride
}

/** 浅色主题克制动效覆盖：展开/直跳/收起干脆无过冲，磁贴微浮 + 轻按压。 */
const CRISP_LIGHT_MOTION: ThemeMotionOverride = {
  preset: {
    tileHover: { scale: 1, y: -0.5 },
    buttonTap: { scale: 0.98 },
    tileTap: { scale: 0.98 }
  },
  threeStageSpring: {
    expand: { duration: 0.22, ease: 'power3.out', overshoot: false },
    collapse: { duration: 0.17, ease: 'power3.out', overshoot: false },
    'direct-jump': { duration: 0.19, ease: 'power3.out', overshoot: false }
  }
}

export const THEME_MOTION_OVERRIDES: Partial<Record<ThemeMode, ThemeMotionOverride>> = {
  light: CRISP_LIGHT_MOTION,
  dark: CRISP_LIGHT_MOTION
}

let currentThemeMode: ThemeMode = 'light'

export function setActiveThemeMode(theme: ThemeMode): void {
  currentThemeMode = theme
}

export function getActiveThemeMode(): ThemeMode {
  return currentThemeMode
}

export function readActiveThemeMotionOverride(): ThemeMotionOverride | undefined {
  return THEME_MOTION_OVERRIDES[currentThemeMode]
}

export function applyThemeMotionPreset(base: MotionPreset, override?: ThemeMotionOverride): MotionPreset {
  if (!override?.preset || base.mode !== 'glide') return base
  return { ...base, ...override.preset }
}

export function readThemeThreeStageSpring(
  stage: 'expand' | 'collapse' | 'pulse' | 'direct-jump',
  override?: ThemeMotionOverride
): ThemeThreeStageSpringOverride | undefined {
  return override?.threeStageSpring?.[stage]
}
