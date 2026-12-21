/**
 * 主题清单的唯一来源：
 * - `dark`：极简石墨（纯 CSS 高对比哑光暗黑，默认）
 * - `acrylic`：冷灰亚克力（Cool Slate Acrylic · M4 26% 高透冰边亚克力）
 */
export const THEME_MODES = ['dark', 'acrylic'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const BASE_THEME_MODES = ['dark', 'acrylic'] as const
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
}

export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  dark: { value: 'dark', label: THEME_LABELS.dark, row: 'base', category: 'base' },
  acrylic: { value: 'acrylic', label: THEME_LABELS.acrylic, row: 'base', category: 'base', badge: 'M4' },
}

export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set<ThemeMode>(['dark', 'acrylic'])

export function isThemeMode(value: string): value is ThemeMode {
  return value === 'dark' || value === 'acrylic'
}

export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return theme === 'dark' || theme === 'acrylic'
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

/** 保留极简石墨（dark）与冷灰亚克力（acrylic），历史主题配置统一归一化为 dark。 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  return value === 'acrylic' ? 'acrylic' : 'dark'
}

export function isDarkThemeMode(_theme: ThemeMode): boolean {
  return true
}
