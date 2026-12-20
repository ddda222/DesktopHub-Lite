/**
 * 主题清单的唯一来源：
 * - `light`：液态玻璃（官方 WebGL2 实时折射 + 桌面深浅自适应）
 * - `dark`：极简石墨（纯色高对比哑光暗黑，关闭 WebGL2 与桌面抓帧，零额外 GPU 开销）
 */
export const THEME_MODES = ['light', 'dark'] as const

export type ThemeMode = (typeof THEME_MODES)[number]

export const BASE_THEME_MODES = ['light', 'dark'] as const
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
  light: '液态玻璃',
  dark: '极简石墨'
}

export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  light: { value: 'light', label: THEME_LABELS.light, row: 'base', category: 'base' },
  dark: { value: 'dark', label: THEME_LABELS.dark, row: 'base', category: 'base' }
}

/** 深色主题集合 */
export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set<ThemeMode>(['dark'])

export function isThemeMode(value: string): value is ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value)
}

export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return theme === 'light' || theme === 'dark'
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

/** 是否启用液态玻璃 WebGL2 与桌面抓帧（普通纯色主题返回 false）。 */
export function isGlassThemeMode(theme: ThemeMode | string | null | undefined): boolean {
  return normalizeThemeMode(theme) === 'light'
}

/** 将历史多主题配置平滑归一化：保留 dark/graphite -> 极简石墨，其余统一回退到液态玻璃。 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  if (value === 'dark' || value === 'graphite') return 'dark'
  return 'light'
}

export function isDarkThemeMode(theme: ThemeMode): boolean {
  return DARK_THEMES.has(theme)
}
