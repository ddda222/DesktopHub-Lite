/**
 * 主题清单的唯一来源：
 * - `dark`：极简石墨（纯 CSS 高对比哑光暗黑，默认）
 * - `acrylic`：冷灰亚克力（Cool Slate Acrylic · M4 26% 高透冰边亚克力）
 * - `lumina`：流光内照（WebGL2 多层边缘光、双彗星、Bayer 像素与外部点阵）
 * - `custom`：自定义（独立互斥主题，导入的 JSON 作为该主题下的预设）
 */
export const THEME_MODES = ['dark', 'acrylic', 'lumina', 'custom'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const BASE_THEME_MODES = ['dark', 'acrylic', 'lumina', 'custom'] as const
export type BaseThemeMode = (typeof BASE_THEME_MODES)[number]

export const STYLE_THEME_MODES = [] as const
export type StyleThemeMode = never

export type ThemeRow = 'base' | 'style'
export type ThemeCategory = 'base' | 'style'

export interface ThemeMeta {
  value: ThemeMode
  label: string
  row: ThemeRow
  category: ThemeCategory
  badge?: string
}

export const THEME_LABELS: Record<ThemeMode, string> = {
  dark: '极简石墨',
  acrylic: '冷灰亚克力',
  lumina: '流光内照',
  custom: '自定义',
}

export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  dark: { value: 'dark', label: THEME_LABELS.dark, row: 'base', category: 'base' },
  acrylic: { value: 'acrylic', label: THEME_LABELS.acrylic, row: 'base', category: 'base', badge: 'M4' },
  lumina: { value: 'lumina', label: THEME_LABELS.lumina, row: 'base', category: 'base', badge: 'GL2' },
  custom: { value: 'custom', label: THEME_LABELS.custom, row: 'base', category: 'base' },
}

export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set<ThemeMode>(['dark', 'acrylic', 'lumina', 'custom'])

export function isThemeMode(value: string): value is ThemeMode {
  return value === 'dark' || value === 'acrylic' || value === 'lumina' || value === 'custom'
}

export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return theme === 'dark' || theme === 'acrylic' || theme === 'lumina' || theme === 'custom'
}

export function isStyleThemeMode(_theme: ThemeMode): _theme is StyleThemeMode {
  return false
}

export function getThemeRow(_theme: ThemeMode): ThemeRow {
  return 'base'
}

export function resolveActiveRowTheme(theme: ThemeMode, row: ThemeRow): ThemeMode | null {
  return row === 'base' ? theme : null
}

/** WebGL2 液态玻璃主题已移除，冷灰亚克力采用纯 CSS backdrop-filter，恒定返回 false。 */
export function isGlassThemeMode(_theme: ThemeMode | string | null | undefined): boolean {
  return false
}

/** 保留极简石墨（dark）、冷灰亚克力（acrylic）、流光内照（lumina）与自定义（custom），历史主题配置统一归一化为 dark。 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  if (value === 'acrylic') return 'acrylic'
  if (value === 'lumina') return 'lumina'
  if (value === 'custom') return 'custom'
  return 'dark'
}

export function isDarkThemeMode(_theme: ThemeMode): boolean {
  return true
}
