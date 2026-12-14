/** 主题清单的唯一来源：设置项、配置恢复、预览页与图片窗都从这里读取，避免各处列表漏改。 */
export const THEME_MODES = [
  'system', 'light', 'dark', 'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink'
] as const

export type ThemeMode = typeof THEME_MODES[number]

/** 基础深浅色分组（与特色主题严格单选互斥）。 */
export const BASE_THEME_MODES = ['system', 'light', 'dark'] as const
export type BaseThemeMode = typeof BASE_THEME_MODES[number]

/** 特色器物主题分组。 */
export const STYLE_THEME_MODES = [
  'midnight', 'mecha', 'pixel', 'blueprint', 'neon', 'crystal', 'ink'
] as const
export type StyleThemeMode = typeof STYLE_THEME_MODES[number]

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
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
  midnight: '星舰仪表',
  mecha: '琥珀重工',
  pixel: '像素掌机',
  blueprint: '蓝晒图纸',
  neon: '霓虹夜行',
  crystal: '流晶玻璃',
  ink: '墨融'
}

/** 主题语义元数据表：统一描述所属行与分类。 */
export const THEME_META: Record<ThemeMode, ThemeMeta> = {
  system: { value: 'system', label: THEME_LABELS.system, row: 'base', category: 'base' },
  light: { value: 'light', label: THEME_LABELS.light, row: 'base', category: 'base' },
  dark: { value: 'dark', label: THEME_LABELS.dark, row: 'base', category: 'base' },
  midnight: { value: 'midnight', label: THEME_LABELS.midnight, row: 'style', category: 'style' },
  mecha: { value: 'mecha', label: THEME_LABELS.mecha, row: 'style', category: 'style' },
  pixel: { value: 'pixel', label: THEME_LABELS.pixel, row: 'style', category: 'style' },
  blueprint: { value: 'blueprint', label: THEME_LABELS.blueprint, row: 'style', category: 'style' },
  neon: { value: 'neon', label: THEME_LABELS.neon, row: 'style', category: 'style' },
  crystal: { value: 'crystal', label: THEME_LABELS.crystal, row: 'style', category: 'style' },
  ink: { value: 'ink', label: THEME_LABELS.ink, row: 'style', category: 'style' }
}

/** 深色底的具体主题；「跟随系统」由调用方按系统偏好判断，「流晶玻璃」与默认「墨融（宣白水墨）」为明亮浅色基底。 */
export const DARK_THEMES: ReadonlySet<ThemeMode> = new Set([
  'dark',
  'midnight',
  'mecha',
  'pixel',
  'blueprint',
  'neon'
])

const BASE_THEME_SET: ReadonlySet<string> = new Set(BASE_THEME_MODES)
const STYLE_THEME_SET: ReadonlySet<string> = new Set(STYLE_THEME_MODES)

export function isThemeMode(value: string): value is ThemeMode {
  return (THEME_MODES as readonly string[]).includes(value)
}

/** 判断主题是否属于基础深浅色行。 */
export function isBaseThemeMode(theme: ThemeMode): theme is BaseThemeMode {
  return BASE_THEME_SET.has(theme)
}

/** 判断主题是否属于特色主题行。 */
export function isStyleThemeMode(theme: ThemeMode): theme is StyleThemeMode {
  return STYLE_THEME_SET.has(theme)
}

/** 获取主题所属的互斥分组行。 */
export function getThemeRow(theme: ThemeMode): ThemeRow {
  return THEME_META[theme]?.row ?? (isStyleThemeMode(theme) ? 'style' : 'base')
}

/**
 * 解析指定分组行当前应激活的主题（严格单选互斥）：
 * 当前主题属于该行时返回该主题，否则返回 null（不渲染高亮滑块）。
 */
export function resolveActiveRowTheme(theme: ThemeMode, row: ThemeRow): ThemeMode | null {
  return getThemeRow(theme) === row ? theme : null
}

/** 将历史已移除主题（琉璃、书卷、液态玻璃、疾速赛车等）平滑映射到明/暗默认主题，确保旧配置与旧备份无痛降级。 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  if (value === 'liquid' || value === 'liquid-glass' || value === 'racing') return 'dark'
  if (value === 'scroll') return 'light'
  if (value && isThemeMode(value)) return value
  return 'dark'
}

export function isDarkThemeMode(theme: ThemeMode): boolean {
  return DARK_THEMES.has(theme)
}
