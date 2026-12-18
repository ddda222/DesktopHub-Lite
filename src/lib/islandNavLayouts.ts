/** 灵动岛顶栏导航形态清单的唯一来源：设置页、配置恢复与灵动岛统一从这里读取。 */
export const ISLAND_NAV_LAYOUTS = ['dock', 'dual', 'rail', 'segment'] as const

export type IslandNavLayout = typeof ISLAND_NAV_LAYOUTS[number]

export const ISLAND_NAV_LAYOUT_LABELS: Record<IslandNavLayout, string> = {
  dock: '图标坞',
  dual: '双层均分',
  rail: '左侧竖轨',
  segment: '文字分段'
}

export function isIslandNavLayout(value: string): value is IslandNavLayout {
  return (ISLAND_NAV_LAYOUTS as readonly string[]).includes(value)
}

export function normalizeIslandNavLayout(value: string | null | undefined): IslandNavLayout {
  if (value && isIslandNavLayout(value)) return value
  return 'dock'
}
