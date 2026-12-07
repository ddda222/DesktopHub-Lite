// Theme colors shared by every canvas glass control; light/dark match the hero slider.
export type GlassThemeName = 'light' | 'dark'

export type GlassTokens = {
  /** Page color the glass refracts where nothing is drawn beneath it. */
  surface: string
  track: string
  accent: string
  accentDeep: string
  frostCenter: string
  frostEdge: string
  text: string
  textMuted: string
  well: string
}

export const glassTokens: Record<GlassThemeName, GlassTokens> = {
  light: {
    surface: '#dedfe2',
    track: '#c6c5c9',
    accent: '#3291FF',
    accentDeep: '#02458f',
    frostCenter: '#f9fafc',
    frostEdge: '#e2e4e9',
    text: '#1d1d1f',
    textMuted: '#6e6e75',
    well: 'rgba(0, 0, 0, 0.055)',
  },
  dark: {
    surface: '#0d141d',
    track: '#253344',
    accent: '#67e8f9',
    accentDeep: '#0284c7',
    frostCenter: '#203144',
    frostEdge: '#111b27',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    well: 'rgba(186, 230, 253, 0.08)',
  },
}

/** 将 #hex 或 rgb()/rgba() 色值安全转为 0..1 的 RGB 三元组。 */
export function hexToRgb(color: string): [number, number, number] {
  const raw = color.trim()
  if (raw.startsWith('#')) {
    const h = raw.slice(1)
    const full = h.length === 3 ? h.replace(/./g, '$&$&') : h.slice(0, 6)
    const n = parseInt(full, 16)
    if (!Number.isNaN(n)) {
      return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
    }
  }
  const rgbMatch = raw.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i)
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(255, Number(rgbMatch[1]))) / 255,
      Math.max(0, Math.min(255, Number(rgbMatch[2]))) / 255,
      Math.max(0, Math.min(255, Number(rgbMatch[3]))) / 255,
    ]
  }
  return [0.1, 0.14, 0.2]
}

/**
 * 读取 DesktopHub-Lite 当前生效主题的 CSS 变量并生成液态玻璃控件色板。
 * 未定义专属变量时平滑回退到内置明/暗色板。
 */
export function resolveGlassTokens(el?: HTMLElement | null, theme: GlassThemeName = 'dark'): GlassTokens {
  const base = glassTokens[theme]
  if (typeof window === 'undefined' || typeof document === 'undefined') return base
  const style = getComputedStyle(el ?? document.documentElement)
  const pick = (fallback: string, ...vars: string[]): string => {
    for (const name of vars) {
      const value = style.getPropertyValue(name).trim()
      if (value) return value
    }
    return fallback
  }
  return {
    surface: pick(base.surface, '--crystal-glass-surface', '--glass-surface'),
    track: pick(base.track, '--crystal-glass-track'),
    accent: pick(base.accent, '--crystal-glass-accent', '--accent'),
    accentDeep: pick(base.accentDeep, '--crystal-glass-accent-deep'),
    frostCenter: pick(base.frostCenter, '--crystal-glass-frost-center'),
    frostEdge: pick(base.frostEdge, '--crystal-glass-frost-edge'),
    text: pick(base.text, '--crystal-glass-text', '--text'),
    textMuted: pick(base.textMuted, '--crystal-glass-text-muted', '--text-muted'),
    well: pick(base.well, '--crystal-glass-well'),
  }
}
