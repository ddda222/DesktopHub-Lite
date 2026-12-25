/**
 * 主题级动效覆盖表（框架无关版）。
 * 当前收口为单主题（dark 极简石墨）+ 单动效（glide 丝滑流体）。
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

/** 极简石墨克制动效覆盖：展开/直跳/收起干脆无过冲，磁贴微浮 + 轻按压。 */
const CRISP_DARK_MOTION: ThemeMotionOverride = {
  preset: {
    tileHover: { scale: 1, y: -0.5 },
    buttonTap: { scale: 0.97 },
    tileTap: { scale: 0.97 },
  },
  threeStageSpring: {
    expand: { duration: 0.22, ease: 'power3.out', overshoot: false },
    collapse: { duration: 0.17, ease: 'power3.out', overshoot: false },
    'direct-jump': { duration: 0.19, ease: 'power3.out', overshoot: false },
  },
}

export const THEME_MOTION_OVERRIDES: Partial<Record<ThemeMode, ThemeMotionOverride>> = {
  dark: CRISP_DARK_MOTION,
  acrylic: CRISP_DARK_MOTION,
  lumina: CRISP_DARK_MOTION,
  custom: CRISP_DARK_MOTION,
}

let currentThemeMode: ThemeMode = 'dark'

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
  if (!override?.preset) return base
  return { ...base, ...override.preset }
}

export function readThemeThreeStageSpring(
  stage: 'expand' | 'collapse' | 'pulse' | 'direct-jump',
  override?: ThemeMotionOverride,
): ThemeThreeStageSpringOverride | undefined {
  return override?.threeStageSpring?.[stage]
}
