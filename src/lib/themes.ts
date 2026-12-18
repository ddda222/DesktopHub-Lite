/**
 * 主题清单的唯一来源：当前收口为单一干净浅色主题（Light），
 * 保留清晰的语义 token 与元数据接口，方便后续按需扩展新主题。
 */
export const THEME_MODES = ['light'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const BASE_THEME_MODES = ['light'] as const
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
  light: '浅色'
}

export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  light: { value: 'light', label: THEME_LABELS.light, row: 'base', category: 'base' }
}

/** 当前仅保留单浅色主题，因此深色主题集合为空；后续扩展深色主题时只需在此登记。 */
export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set()

export function isThemeMode(value: string): value is ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value)
}

export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return theme === 'light'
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

/** 将历史多主题配置平滑归一化到单一浅色主题，确保旧配置与旧备份无痛兼容。 */
export function normalizeThemeMode(_value: string | null | undefined): ThemeMode {
  return 'light'
}

export function isDarkThemeMode(theme: ThemeMode): boolean {
  return DARK_THEMES.has(theme)
}
