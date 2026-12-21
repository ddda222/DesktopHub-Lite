/**
 * 微粒动效配色解析器：
 * - 自动读取当前文档的 CSS 变量（`--accent` / `--success` / `--warning` / `--danger` / `--ink`）；
 * - 内置微信 / 邮件 / Orca 品牌微粒色；
 * - 支持从复制文本提取 `#RGB` / `#RRGGBB` 色值；
 * - 支持独立 Splash 窗口无 store 启动时直接读取自定义主题配色。
 */
import { THEME_CUSTOM_VARS_STORAGE_KEY, type ThemeCustomVars } from '@/lib/themeCustomVars'
import type { ParticleColorSlot } from './types'

const BRAND_COLORS: Record<ParticleColorSlot, string> = {
  accent: '#d4d4d8',
  success: '#34d399',
  warning: '#fbbf24',
  danger: '#f87171',
  wechat: '#22c55e',
  mail: '#dfe2e8',
  orca: '#f59e0b',
  neutral: '#e2e8f0',
}

const CSS_VAR_MAP: Partial<Record<ParticleColorSlot, string>> = {
  accent: '--accent',
  success: '--success',
  warning: '--warning',
  danger: '--danger',
  neutral: '--ink',
}

const HEX_COLOR_RE = /#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\b/

/** 从任意剪贴板预览文本中提取首个合法的 `#RRGGBB` 或 `#RGB` 色值。 */
export function extractHexColor(text: string | null | undefined): string | null {
  if (!text) return null
  const match = text.trim().match(HEX_COLOR_RE)
  if (!match) return null
  const raw = match[1]
  if (raw.length === 3) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
  }
  return `#${raw}`
}

/** 将主题槽位或自定义色值解析为可直接用于 Canvas 2D 的颜色字符串。 */
export function resolveParticleColor(
  slotOrHex?: ParticleColorSlot | string,
  fallback = BRAND_COLORS.accent
): string {
  if (!slotOrHex) return readCssVar('--accent') || fallback
  if (slotOrHex.startsWith('#') || slotOrHex.startsWith('rgb') || slotOrHex.startsWith('hsl')) {
    return slotOrHex
  }
  const slot = slotOrHex as ParticleColorSlot
  const cssVar = CSS_VAR_MAP[slot]
  if (cssVar) {
    const resolved = readCssVar(cssVar)
    if (resolved) return resolved
  }
  return BRAND_COLORS[slot] ?? fallback
}

function readCssVar(name: string): string {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return ''
  try {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  } catch {
    return ''
  }
}

/** 将 `#RGB` / `#RRGGBB` / `rgb(...)` 颜色转为带透明度的 `rgba(...)`（兜底中性钛银）。 */
export function colorWithAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha))
  const trimmed = color.trim()
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    let r = 223
    let g = 226
    let b = 232
    if (hex.length === 3) {
      r = parseInt(hex[0] + hex[0], 16)
      g = parseInt(hex[1] + hex[1], 16)
      b = parseInt(hex[2] + hex[2], 16)
    } else if (hex.length >= 6) {
      r = parseInt(hex.slice(0, 2), 16)
      g = parseInt(hex.slice(2, 4), 16)
      b = parseInt(hex.slice(4, 6), 16)
    }
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
      return `rgba(223, 226, 232, ${clamped.toFixed(3)})`
    }
    return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`
  }
  const rgbMatch = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (rgbMatch) {
    return `rgba(${rgbMatch[1]}, ${rgbMatch[2]}, ${rgbMatch[3]}, ${clamped.toFixed(3)})`
  }
  return `rgba(223, 226, 232, ${clamped.toFixed(3)})`
}

/**
 * 纳米战甲汇聚动画的克制中性金属材质调色盘：
 * - 严禁使用黑底科技蓝/极光蓝光效；
 * - 粒子与甲片熔接光泽走中性银白、钛石墨微光与暖珍珠白，或跟随当前自定义壳体主色。
 */
export interface NanoCoalescePalette {
  shellFill: string
  plateFill: string
  plateBevel: string
  primary: string
  secondary: string
  core: string
  contrastRim: string
}

/** 将 `#RGB` / `#RRGGBB` / `rgb(...)` 解析为 `[r, g, b]` 整数三元组（仅限初始化阶段调用）。 */
export function hexToRgbTuple(color: string): [number, number, number] {
  const trimmed = color.trim()
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1)
    if (hex.length === 3) {
      return [
        parseInt(hex[0] + hex[0], 16) || 220,
        parseInt(hex[1] + hex[1], 16) || 222,
        parseInt(hex[2] + hex[2], 16) || 228,
      ]
    }
    if (hex.length >= 6) {
      return [
        parseInt(hex.slice(0, 2), 16) || 0,
        parseInt(hex.slice(2, 4), 16) || 0,
        parseInt(hex.slice(4, 6), 16) || 0,
      ]
    }
  }
  const rgbMatch = trimmed.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/)
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[1])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[2])))),
      Math.max(0, Math.min(255, Math.round(Number(rgbMatch[3])))),
    ]
  }
  return [223, 226, 232]
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)))
  return (
    '#' +
    clamp(r).toString(16).padStart(2, '0') +
    clamp(g).toString(16).padStart(2, '0') +
    clamp(b).toString(16).padStart(2, '0')
  )
}

function relativeLuminance(rgb: [number, number, number]): number {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255
}

/** 读取纳米战甲汇聚动画调色盘（跟随 dark / acrylic 与自定义壳体主色，杜绝科技蓝）。 */
export function readNanoCoalescePalette(theme?: string): NanoCoalescePalette {
  const isAcrylic = theme === 'acrylic'
  const base: NanoCoalescePalette = isAcrylic
    ? {
        shellFill: '#222832',
        plateFill: '#303742',
        plateBevel: '#eef0f4',
        primary: '#e5e8ee',
        secondary: '#a3aab6',
        core: '#ffffff',
        contrastRim: '#181d25',
      }
    : {
        shellFill: '#19191d',
        plateFill: '#27272f',
        plateBevel: '#e6e7ec',
        primary: '#dfe2e8',
        secondary: '#9ea3b0',
        core: '#fffdf7',
        contrastRim: '#16161b',
      }

  try {
    const raw = localStorage.getItem(THEME_CUSTOM_VARS_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<ThemeCustomVars>
      if (parsed.enabled) {
        const shellSource =
          parsed.bgMode === 'gradient' && parsed.gradientStart
            ? parsed.gradientStart
            : parsed.bgColor
        if (shellSource) {
          const [sr, sg, sb] = hexToRgbTuple(shellSource)
          base.shellFill = rgbToHex(sr, sg, sb)
          base.plateFill = rgbToHex(
            Math.min(220, sr + 18),
            Math.min(220, sg + 18),
            Math.min(220, sb + 18)
          )
          base.contrastRim = rgbToHex(
            Math.max(10, sr - 12),
            Math.max(10, sg - 12),
            Math.max(10, sb - 12)
          )
        }
        // 粒子与熔接高光始终保持克制中性银白/暖白，不使用科技蓝 accentColor
        if (parsed.textPrimary && relativeLuminance(hexToRgbTuple(parsed.textPrimary)) >= 0.72) {
          base.primary = parsed.textPrimary
        }
        if (parsed.textSecondary && relativeLuminance(hexToRgbTuple(parsed.textSecondary)) >= 0.45) {
          base.secondary = parsed.textSecondary
        }
      }
    }
  } catch {
    // 忽略本地存储读取异常，回退主题中性金属预设
  }

  return base
}

/** 为独立 Splash 窗口读取开机微粒调色盘（复用纳米战甲中性银白/钛石墨调色盘）。 */
export function readSplashPalette(theme?: string): { primary: string; secondary: string; core: string } {
  const palette = readNanoCoalescePalette(theme)
  return {
    primary: palette.primary,
    secondary: palette.secondary,
    core: palette.core,
  }
}
