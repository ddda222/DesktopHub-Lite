/**
 * 主题清单的唯一来源：
 * 仅保留 `dark`（极简石墨，纯 CSS 高对比哑光暗黑，零 WebGL2 与桌面抓帧开销）。
 */
export const THEME_MODES = ['dark'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const BASE_THEME_MODES = ['dark'] as const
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
}

export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  dark: { value: 'dark', label: THEME_LABELS.dark, row: 'base', category: 'base' },
}

export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set<ThemeMode>(['dark'])

export function isThemeMode(value: string): value is ThemeMode {
  return value === 'dark'
}

export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return theme === 'dark'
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

/** WebGL2 液态玻璃主题已移除，恒定返回 false。 */
export function isGlassThemeMode(_theme: ThemeMode | string | null | undefined): boolean {
  return false
}

/** 历史主题配置统一归一化为极简石墨（dark）。 */
export function normalizeThemeMode(_value: string | null | undefined): ThemeMode {
  return 'dark'
}

export function isDarkThemeMode(_theme: ThemeMode): boolean {
  return true
}
