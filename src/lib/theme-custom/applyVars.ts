/**
 * 自定义主题 CSS 变量计算与写入引擎（applyThemeCustomVars）。
 *
 * 将原先 824 行的巨型写入函数拆分为职责清晰的 11 个内部子函数，
 * 保持写入顺序、数值精度、dataset 标记与异步资产补水行为 100% 一致。
 */
import { getCachedThemeAssetSync, hydrateThemeAssets, isValidThemeAssetId } from '@/lib/themeAssets'
import {
  DEFAULT_EXPENSE_CHART_COLORS,
  DEFAULT_GRAPHITE_CHART_RAMP,
  DEFAULT_THEME_CUSTOM_V3,
  DEFAULT_TINT_SEMANTIC_HEX,
  THEME_BUTTON_KINDS,
  THEME_BUTTON_STATES,
  THEME_CATEGORY_IDS,
  THEME_ZONE_IDS,
  V3_CUSTOM_DATASET_KEYS,
  buildAccentChartRamp,
  buildAdvancedGradientCss,
  buildButtonShadowCss,
  buildButtonTextShadowCss,
  buildMultiLayerShadowCss,
  buildTextShadowSet,
  normalizeThemeCustomV3,
  parseFlexibleColor,
  resolveFontMonoStack,
  resolveFontSansStack,
  resolveImageFitCss,
  type ThemeButtonKind,
  type ThemeButtonState,
  type ThemeCustomV3,
  type ThemeGradientSpec,
  type ThemeZoneId,
} from '@/lib/themeCustomV3'
import { getGradientDitherUrl, getProceduralTextureUrl } from '@/lib/themeTextures'
import { CUSTOM_CSS_STYLE_ID, syncCustomCssInjection } from './customCssInjector'
import { DEFAULT_THEME_CUSTOM_VARS } from './presetsData'
import {
  CUSTOM_CSS_KEYS,
  getLastActiveV3,
  getLastActiveVars,
  loadThemeCustomV3,
  notifyThemeCustomState,
  setLastActiveV3,
  setLastActiveVars,
} from './runtimeState'
import type { ThemeBgMode, ThemeCustomVars } from './types'

export const CUSTOM_THEME_VARS_STYLE_ID = 'dhl-custom-theme-vars'

/** 内部 CSS 变量收集器：替代直接写 root.style 内联样式，统一生成 <style id="dhl-custom-theme-vars">。 */
interface CssVarSink {
  setProperty: (key: string, value: string) => void
  removeProperty: (key: string) => void
  getPropertyValue: (key: string) => string
}

function createVarCollector(): CssVarSink & { toCssText: () => string } {
  const map = new Map<string, string>()
  return {
    setProperty: (k: string, v: string) => {
      map.set(k, String(v))
    },
    removeProperty: (k: string) => {
      map.delete(k)
    },
    getPropertyValue: (k: string) => map.get(k) ?? '',
    toCssText: () => {
      if (map.size === 0) return ''
      const lines: string[] = []
      for (const [k, v] of map.entries()) {
        lines.push(`  ${k}: ${v};`)
      }
      return `html[data-theme="custom"] {\n${lines.join('\n')}\n}`
    },
  }
}

function removeThemeVarsStyleNode(doc: Document | null | undefined): void {
  const existing = doc?.getElementById?.(CUSTOM_THEME_VARS_STYLE_ID)
  if (!existing) return
  existing.textContent = ''
  existing.parentNode?.removeChild?.(existing)
}

function syncThemeVarsStyleNode(doc: Document | null | undefined, cssText: string): boolean {
  if (!doc || !doc.head || typeof doc.createElement !== 'function') {
    return false
  }
  if (!cssText.trim()) {
    removeThemeVarsStyleNode(doc)
    return true
  }
  let node = doc.getElementById?.(CUSTOM_THEME_VARS_STYLE_ID) as HTMLStyleElement | null
  if (!node) {
    node = doc.createElement('style')
    node.id = CUSTOM_THEME_VARS_STYLE_ID
    node.setAttribute('data-dhl-injected', 'true')
    const userCssNode = doc.getElementById?.(CUSTOM_CSS_STYLE_ID)
    if (userCssNode && userCssNode.parentNode === doc.head && typeof doc.head.insertBefore === 'function') {
      doc.head.insertBefore(node, userCssNode)
    } else {
      doc.head.appendChild(node)
    }
  } else {
    const userCssNode = doc.getElementById?.(CUSTOM_CSS_STYLE_ID)
    if (
      userCssNode &&
      userCssNode.parentNode === doc.head &&
      typeof doc.head.insertBefore === 'function'
    ) {
      const children = Array.from(doc.head.children ?? [])
      const selfIdx = children.indexOf(node)
      const userIdx = children.indexOf(userCssNode)
      if (selfIdx < 0 || selfIdx > userIdx) {
        doc.head.insertBefore(node, userCssNode)
      }
    }
  }
  if (node.textContent !== cssText) {
    node.textContent = cssText
  }
  return true
}

const inFlightAssetIds = new Set<string>()

function hexToRgb(color: string): [number, number, number] {
  const parsed = parseFlexibleColor(color)
  const hex = parsed && !parsed.isTransparent ? parsed.hex : '#000000'
  const clean = hex.slice(1)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function rgba(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex)
  const clamped = Math.max(0, Math.min(1, alpha))
  return `rgba(${r}, ${g}, ${b}, ${clamped.toFixed(3)})`
}

function shiftChannel(c: number, delta: number): number {
  return Math.max(0, Math.min(255, Math.round(c + delta)))
}

function shiftRgb(hex: string, delta: number, alpha?: number): string {
  const [r, g, b] = hexToRgb(hex)
  const nr = shiftChannel(r, delta)
  const ng = shiftChannel(g, delta)
  const nb = shiftChannel(b, delta)
  if (typeof alpha === 'number') {
    const clamped = Math.max(0, Math.min(1, alpha))
    return `rgba(${nr}, ${ng}, ${nb}, ${clamped.toFixed(3)})`
  }
  return `rgb(${nr}, ${ng}, ${nb})`
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function buildGradientCss(
  vars: Pick<ThemeCustomVars, 'gradientStart' | 'gradientUseMid' | 'gradientMid' | 'gradientEnd' | 'gradientAngle'>,
  alpha: number
): string {
  const a = Math.max(0.06, Math.min(1, alpha))
  if (vars.gradientUseMid) {
    return `linear-gradient(${vars.gradientAngle}deg, ${rgba(vars.gradientStart, a)} 0%, ${rgba(vars.gradientMid, a)} 50%, ${rgba(vars.gradientEnd, a)} 100%)`
  }
  return `linear-gradient(${vars.gradientAngle}deg, ${rgba(vars.gradientStart, a)} 0%, ${rgba(vars.gradientEnd, a)} 100%)`
}

function resolveZoneColor(val: string, fallback: string): string {
  return val && val !== 'auto' ? val : fallback
}

function resolveButtonBg(
  kind: ThemeButtonKind,
  state: ThemeButtonState,
  vars: ThemeCustomVars,
  accentHover: string,
  accentText: string,
  cardColor: string
): { bg: string; fg: string; bd: string } {
  const accent = vars.accentColor
  const danger = vars.dangerColor
  const chip = vars.chipColor
  const hover = vars.hoverColor
  const text = vars.textPrimary
  const line = rgba(vars.borderColor, vars.lineOpacity / 100)
  const lineStrong = rgba(vars.borderColor, vars.lineStrongOpacity / 100)
  if (kind === 'primary') {
    if (state === 'hover') return { bg: accentHover, fg: accentText, bd: 'transparent' }
    if (state === 'active') return { bg: shiftRgb(accent, -18), fg: accentText, bd: 'transparent' }
    if (state === 'disabled') return { bg: rgba(chip, 0.45), fg: vars.textTertiary, bd: line }
    return { bg: accent, fg: accentText, bd: 'transparent' }
  }
  if (kind === 'secondary') {
    if (state === 'hover') return { bg: rgba(hover, Math.min(1, vars.hoverOpacity / 100)), fg: text, bd: lineStrong }
    if (state === 'active') return { bg: rgba(vars.selectedColor, Math.min(1, vars.selectedOpacity / 100)), fg: text, bd: lineStrong }
    if (state === 'disabled') return { bg: rgba(chip, 0.35), fg: vars.textTertiary, bd: line }
    return { bg: rgba(chip, Math.min(1, vars.chipOpacity / 100)), fg: text, bd: line }
  }
  if (kind === 'ghost' || kind === 'verb' || kind === 'icon') {
    if (state === 'hover') return { bg: rgba(hover, 0.72), fg: text, bd: 'transparent' }
    if (state === 'active') return { bg: rgba(vars.selectedColor, 0.8), fg: text, bd: 'transparent' }
    if (state === 'disabled') return { bg: 'transparent', fg: vars.textTertiary, bd: 'transparent' }
    return { bg: 'transparent', fg: vars.textSecondary, bd: 'transparent' }
  }
  // 危险按钮语义
  if (state === 'hover') return { bg: rgba(danger, 0.2), fg: shiftRgb(danger, 40), bd: rgba(danger, 0.45) }
  if (state === 'active') return { bg: rgba(danger, 0.28), fg: '#fef2f2', bd: rgba(danger, 0.55) }
  if (state === 'disabled') return { bg: rgba(cardColor, 0.3), fg: vars.textTertiary, bd: line }
  return { bg: rgba(danger, 0.12), fg: shiftRgb(danger, 36), bd: rgba(danger, 0.34) }
}

function resolveAssetDataUrl(assetId: string, fallbackDataUrl: string): string {
  if (assetId && isValidThemeAssetId(assetId)) {
    const cached = getCachedThemeAssetSync(assetId)
    if (cached?.dataUrl) return cached.dataUrl
  }
  return fallbackDataUrl
}

function capitalizeZone(id: ThemeZoneId): string {
  return id.charAt(0).toUpperCase() + id.slice(1)
}

function clearInlineVars(root: HTMLElement): void {
  for (const key of CUSTOM_CSS_KEYS) {
    root.style.removeProperty(key)
  }
}

function clearAllCustomState(root: HTMLElement): void {
  delete root.dataset.themeCustom
  delete root.dataset.themeCustomBg
  for (const dsKey of V3_CUSTOM_DATASET_KEYS) {
    delete root.dataset[dsKey]
  }
  clearInlineVars(root)
  const targetDoc = root.ownerDocument ?? document
  removeThemeVarsStyleNode(targetDoc)
  syncCustomCssInjection(false, null, targetDoc)
  notifyThemeCustomState({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
}

interface BackdropApplyResult {
  globalShellBgCss: string
  globalShellGradCss: string
  globalPopBgCss: string
  globalPopGradCss: string
}

/** 1. 壳体背景层与材质（含透底保护与图片模式不透明度修复）。 */
function applyGlobalBackdrop(
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  effectiveMode: ThemeBgMode,
  globalImageUrl: string,
  applyOpacityFloor: (rawPct: number) => number
): BackdropApplyResult {
  // 外壳 backdrop-filter 对透明桌面完全无效，强制 none 省 GPU；仅页内弹层保留 innerBlur
  const resolvedInnerBlurPx =
    v3.glass.innerBlur === 'auto' ? Math.min(24, vars.blur) : v3.glass.innerBlur
  const innerBlurCss =
    resolvedInnerBlurPx > 0
      ? `blur(${resolvedInnerBlurPx}px) saturate(${vars.saturate}%)`
      : 'none'

  let globalShellBgCss = rgba(vars.bgColor, applyOpacityFloor(vars.bgOpacity) / 100)
  let globalShellGradCss = 'none'
  let globalPopBgCss = rgba(vars.bgColor, applyOpacityFloor(Math.max(vars.popBgOpacity, vars.bgOpacity)) / 100)
  let globalPopGradCss = 'none'

  if (effectiveMode === 'gradient') {
    const gAlpha = applyOpacityFloor(vars.gradientOpacity) / 100
    const popAlpha = v3.glass.allowSeeThrough
      ? Math.min(0.98, Math.max(0.68, gAlpha + 0.18))
      : Math.max(Math.min(1, v3.glass.opacityFloor / 100 + 0.02), gAlpha)
    globalShellBgCss = rgba(vars.gradientStart, gAlpha)
    globalShellGradCss = v3.globalGradient.enabled
      ? buildAdvancedGradientCss(v3.globalGradient, v3.glass.allowSeeThrough ? undefined : gAlpha)
      : buildGradientCss(vars, gAlpha)
    globalPopBgCss = rgba(vars.gradientEnd, popAlpha)
    globalPopGradCss = v3.globalGradient.enabled
      ? buildAdvancedGradientCss(v3.globalGradient, v3.glass.allowSeeThrough ? undefined : popAlpha)
      : buildGradientCss(vars, popAlpha)
    sink.setProperty('--custom-shell-bg', globalShellBgCss)
    sink.setProperty('--custom-shell-grad', globalShellGradCss)
    sink.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    sink.setProperty('--custom-shell-pop-grad', globalPopGradCss)
    sink.setProperty('--bar-bg', globalShellBgCss)
    sink.setProperty('--surface', globalShellBgCss)
    sink.setProperty('--surface-glass', globalShellGradCss)
    sink.setProperty('--glass-outer-bg', globalShellBgCss)
    sink.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
  } else if (effectiveMode === 'image') {
    const imgOpacity = vars.bgImageOpacity / 100
    const imgDim = vars.bgImageDim / 100
    const shellAlpha = applyOpacityFloor(vars.bgOpacity) / 100
    const popAlpha = v3.glass.allowSeeThrough
      ? Math.min(0.98, Math.max(0.72, shellAlpha))
      : Math.max(v3.glass.opacityFloor / 100, shellAlpha)
    globalShellBgCss = rgba(vars.bgColor, shellAlpha)
    globalPopBgCss = rgba(vars.bgColor, popAlpha)
    globalShellGradCss = 'none'
    globalPopGradCss = 'none'
    sink.setProperty('--custom-shell-bg', globalShellBgCss)
    sink.setProperty('--custom-shell-grad', 'none')
    sink.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    sink.setProperty('--custom-shell-pop-grad', 'none')
    sink.setProperty('--bar-bg', globalShellBgCss)
    sink.setProperty('--surface', globalShellBgCss)
    sink.setProperty('--surface-glass', globalShellBgCss)
    sink.setProperty('--glass-outer-bg', globalShellBgCss)
    sink.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
    sink.setProperty('--custom-bg-image-url', `url("${globalImageUrl}")`)
    const giFit = resolveImageFitCss(v3.globalImage.fit || vars.bgImageFit)
    const giBlur = vars.bgImageBlur
    const giScale = (v3.globalImage.scale / 100) * (giBlur > 0 ? 1 + Math.min(0.16, giBlur * 0.008) : 1)
    const giTint =
      v3.globalImage.tintOpacity > 0
        ? rgba(resolveZoneColor(v3.globalImage.tintColor, vars.accentColor), v3.globalImage.tintOpacity / 100)
        : 'transparent'
    sink.setProperty('--custom-bg-image-fit', giFit.size)
    sink.setProperty('--custom-bg-image-repeat', giFit.repeat)
    sink.setProperty('--custom-bg-image-pos', `${v3.globalImage.posX}% ${v3.globalImage.posY}%`)
    sink.setProperty('--custom-bg-image-opacity', imgOpacity.toFixed(3))
    sink.setProperty('--custom-bg-image-dim', imgDim.toFixed(3))
    sink.setProperty('--custom-bg-image-filter', giBlur > 0 ? `blur(${giBlur}px)` : 'none')
    sink.setProperty('--custom-bg-image-scale', giScale > 1.001 ? `scale(${giScale.toFixed(3)})` : 'none')
    sink.setProperty('--custom-bg-image-tint', giTint)
    sink.setProperty('--custom-bg-image-base', globalShellBgCss)
  } else {
    const alpha = applyOpacityFloor(vars.bgOpacity) / 100
    const alphaTop = Math.min(1, alpha + 0.03)
    const alphaBottom = v3.glass.allowSeeThrough
      ? Math.max(0.06, alpha - 0.03)
      : Math.max(v3.glass.opacityFloor / 100, alpha - 0.02)
    const popAlpha = v3.glass.allowSeeThrough
      ? Math.min(0.98, Math.max(0.58, alpha + 0.24))
      : Math.max(Math.min(1, v3.glass.opacityFloor / 100 + 0.02), alpha)
    globalShellBgCss = rgba(vars.bgColor, alpha)
    globalShellGradCss = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 6, alphaTop)} 0%, ${shiftRgb(vars.bgColor, -5, alphaBottom)} 100%)`
    globalPopBgCss = rgba(vars.bgColor, popAlpha)
    globalPopGradCss = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 5, popAlpha)} 0%, ${shiftRgb(vars.bgColor, -5, Math.max(0.52, popAlpha - 0.04))} 100%)`
    sink.setProperty('--custom-shell-bg', globalShellBgCss)
    sink.setProperty('--custom-shell-grad', globalShellGradCss)
    sink.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    sink.setProperty('--custom-shell-pop-grad', globalPopGradCss)
    sink.setProperty('--bar-bg', globalShellBgCss)
    sink.setProperty('--surface', globalShellBgCss)
    sink.setProperty('--surface-glass', globalShellGradCss)
    sink.setProperty('--glass-outer-bg', globalShellBgCss)
    sink.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
  }

  if (effectiveMode !== 'image') {
    sink.removeProperty('--custom-bg-image-url')
    sink.removeProperty('--custom-bg-image-fit')
    sink.removeProperty('--custom-bg-image-repeat')
    sink.removeProperty('--custom-bg-image-pos')
    sink.removeProperty('--custom-bg-image-opacity')
    sink.removeProperty('--custom-bg-image-dim')
    sink.removeProperty('--custom-bg-image-filter')
    sink.removeProperty('--custom-bg-image-scale')
    sink.removeProperty('--custom-bg-image-tint')
    sink.removeProperty('--custom-bg-image-base')
  }

  // 外壳模糊强制 none，仅页内叠层使用 --custom-inner-blur / --glass-backdrop
  sink.setProperty('--custom-shell-blur', 'none')
  sink.setProperty('--glass-outer-blur', 'none')
  sink.setProperty('--custom-inner-blur', innerBlurCss)
  sink.setProperty('--glass-backdrop', innerBlurCss)
  sink.setProperty('--glass-blur', `${vars.blur}px`)
  sink.setProperty('--glass-saturate', `${vars.saturate}%`)

  sink.setProperty('--page-bg', vars.pageBgColor)
  sink.setProperty('--stage-1', shiftRgb(vars.pageBgColor, 6))
  sink.setProperty('--stage-2', shiftRgb(vars.pageBgColor, -5))

  return { globalShellBgCss, globalShellGradCss, globalPopBgCss, globalPopGradCss }
}

/** 1b. 五大分区的独立背景解析与渐变抖动标记。 */
function applyZoneBackdrops(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  effectiveMode: ThemeBgMode,
  globalImageUrl: string,
  backdrop: BackdropApplyResult,
  applyOpacityFloor: (rawPct: number) => number,
  missingAssetIds: string[]
): void {
  const resolvedZoneMode: Record<ThemeZoneId, ThemeBgMode> = {
    collapsed: effectiveMode,
    expanded: effectiveMode,
    settings: effectiveMode,
    popover: effectiveMode,
    windows: effectiveMode,
  }
  if (v3.backdropAssetId && !getCachedThemeAssetSync(v3.backdropAssetId)) {
    missingAssetIds.push(v3.backdropAssetId)
  }

  const resolveZoneEntry = (zoneId: ThemeZoneId) => {
    const spec = v3.zones[zoneId]
    // 继承链：popover / windows -> expanded -> global；其余 -> global
    const parentId: ThemeZoneId | null =
      zoneId === 'popover' || zoneId === 'windows' ? 'expanded' : null
    const useSelf = spec.source !== 'inherit'
    const effSpec = useSelf
      ? spec
      : parentId && v3.zones[parentId].source !== 'inherit'
        ? v3.zones[parentId]
        : null

    let zMode: ThemeBgMode = effectiveMode
    let zBg = zoneId === 'popover' ? backdrop.globalPopBgCss : backdrop.globalShellBgCss
    let zGrad = zoneId === 'popover' ? backdrop.globalPopGradCss : backdrop.globalShellGradCss
    let zImg = effectiveMode === 'image' ? `url("${globalImageUrl}")` : 'none'
    let zFit = resolveImageFitCss(v3.globalImage.fit || vars.bgImageFit)
    let zPos = `${v3.globalImage.posX}% ${v3.globalImage.posY}%`
    let zOpacity = (vars.bgImageOpacity / 100).toFixed(3)
    let zDim = (vars.bgImageDim / 100).toFixed(3)
    let zBlur = vars.bgImageBlur
    let zScale =
      (v3.globalImage.scale / 100) * (zBlur > 0 ? 1 + Math.min(0.16, zBlur * 0.008) : 1)
    let zTint =
      v3.globalImage.tintOpacity > 0
        ? rgba(resolveZoneColor(v3.globalImage.tintColor, vars.accentColor), v3.globalImage.tintOpacity / 100)
        : 'transparent'
    let activeGrad: ThemeGradientSpec | null = effectiveMode === 'gradient' ? v3.globalGradient : null

    if (effSpec) {
      const zHex = resolveZoneColor(effSpec.color, vars.bgColor)
      const zAlphaPct = effSpec.opacity === 'auto' ? vars.bgOpacity : effSpec.opacity
      const zAlpha = applyOpacityFloor(zAlphaPct) / 100

      if (effSpec.source === 'solid') {
        zMode = 'solid'
        zBg = rgba(zHex, zAlpha)
        zGrad = `linear-gradient(145deg, ${shiftRgb(zHex, 5, Math.min(1, zAlpha + 0.02))} 0%, ${shiftRgb(zHex, -5, zAlpha)} 100%)`
        zImg = 'none'
        activeGrad = null
      } else if (effSpec.source === 'gradient') {
        zMode = 'gradient'
        zBg = rgba(effSpec.gradient.stops[0]?.color ?? zHex, zAlpha)
        zGrad = buildAdvancedGradientCss(effSpec.gradient, v3.glass.allowSeeThrough ? undefined : zAlpha)
        zImg = 'none'
        activeGrad = effSpec.gradient
      } else if (effSpec.source === 'image') {
        activeGrad = null
        if (effSpec.assetId && !getCachedThemeAssetSync(effSpec.assetId)) {
          missingAssetIds.push(effSpec.assetId)
        }
        const imgUrl = resolveAssetDataUrl(effSpec.assetId, globalImageUrl)
        if (imgUrl) {
          zMode = 'image'
          zBg = rgba(zHex, zAlpha)
          zGrad = 'none'
          zImg = `url("${imgUrl}")`
          zFit = resolveImageFitCss(effSpec.fit)
          zPos = `${effSpec.posX}% ${effSpec.posY}%`
          zOpacity = ((effSpec.imageOpacity === 'auto' ? vars.bgImageOpacity : effSpec.imageOpacity) / 100).toFixed(3)
          zDim = ((effSpec.dim === 'auto' ? vars.bgImageDim : effSpec.dim) / 100).toFixed(3)
          zBlur = effSpec.imageBlur === 'auto' ? vars.bgImageBlur : effSpec.imageBlur
          zScale = (effSpec.scale / 100) * (zBlur > 0 ? 1 + Math.min(0.16, zBlur * 0.008) : 1)
          zTint =
            effSpec.tintOpacity > 0
              ? rgba(resolveZoneColor(effSpec.tintColor, vars.accentColor), effSpec.tintOpacity / 100)
              : 'transparent'
        } else {
          zMode = 'solid'
          zBg = rgba(zHex, zAlpha)
          zGrad = 'none'
          zImg = 'none'
        }
      }
    }

    resolvedZoneMode[zoneId] = zMode
    const zoneCap = capitalizeZone(zoneId)
    root.dataset[`zone${zoneCap}`] = zMode
    sink.setProperty(`--z-${zoneId}-bg`, zBg)
    sink.setProperty(`--z-${zoneId}-grad`, zGrad)
    sink.setProperty(`--z-${zoneId}-img`, zImg)
    sink.setProperty(`--z-${zoneId}-img-size`, zFit.size)
    sink.setProperty(`--z-${zoneId}-img-pos`, zPos)
    sink.setProperty(`--z-${zoneId}-img-repeat`, zFit.repeat)
    sink.setProperty(`--z-${zoneId}-img-opacity`, zOpacity)
    sink.setProperty(`--z-${zoneId}-img-dim`, zDim)
    sink.setProperty(`--z-${zoneId}-img-filter`, zBlur > 0 ? `blur(${zBlur}px)` : 'none')
    sink.setProperty(`--z-${zoneId}-img-scale`, zScale > 1.001 ? `scale(${zScale.toFixed(3)})` : 'none')
    sink.setProperty(`--z-${zoneId}-tint`, zTint)

    // 高级渐变低功耗微动（仅 gradient 分区且命中 flowZones 时生效，收起态默认不流动）
    if (
      activeGrad &&
      zMode === 'gradient' &&
      activeGrad.flow !== 'off' &&
      activeGrad.flowZones.includes(zoneId)
    ) {
      root.dataset[`zoneFlow${zoneCap}`] = activeGrad.flow
      sink.setProperty(`--z-${zoneId}-flow-dur`, `${activeGrad.flowSeconds}s`)
    } else {
      delete root.dataset[`zoneFlow${zoneCap}`]
      sink.removeProperty(`--z-${zoneId}-flow-dur`)
    }
    return Boolean(activeGrad && zMode === 'gradient' && activeGrad.dither)
  }

  let anyGradDither = false
  for (const zoneId of THEME_ZONE_IDS) {
    if (resolveZoneEntry(zoneId)) anyGradDither = true
  }
  if (anyGradDither) {
    root.dataset.gradDither = '1'
    const ditherUrl = getGradientDitherUrl()
    sink.setProperty('--custom-dither-img', ditherUrl ? `url("${ditherUrl}")` : 'none')
  } else {
    delete root.dataset.gradDither
    sink.removeProperty('--custom-dither-img')
  }
  void resolvedZoneMode
}

/** 1c. 质感叠层（最多 2 层，离屏 Canvas 缓存复用，零 feTurbulence）。 */
function applyTextureLayers(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  missingAssetIds: string[]
): void {
  for (let i = 0; i < 2; i++) {
    const slot = i + 1
    const layer = v3.textures[i]
    const active =
      layer && layer.kind !== 'none' && layer.intensity > 0 && layer.zones.length > 0
    if (!active) {
      sink.removeProperty(`--tx-${slot}-img`)
      sink.removeProperty(`--tx-${slot}-opacity`)
      sink.removeProperty(`--tx-${slot}-size`)
      sink.removeProperty(`--tx-${slot}-blend`)
      for (const zId of THEME_ZONE_IDS) {
        delete root.dataset[`tx${slot}${capitalizeZone(zId)}`]
      }
      continue
    }

    let txUrl: string | null = null
    let txSize = `${Math.round((256 * layer.scale) / 100)}px ${Math.round((256 * layer.scale) / 100)}px`
    if (layer.kind === 'image') {
      txSize = `${layer.scale}%`
      if (layer.assetId && isValidThemeAssetId(layer.assetId)) {
        const cached = getCachedThemeAssetSync(layer.assetId)
        if (cached?.dataUrl) {
          txUrl = cached.dataUrl
        } else {
          missingAssetIds.push(layer.assetId)
        }
      }
    } else if (layer.kind !== 'none') {
      const rawTint = resolveZoneColor(layer.tint, vars.textPrimary)
      const parsedTint = parseFlexibleColor(rawTint)
      const resolvedTint = parsedTint && !parsedTint.isTransparent ? parsedTint.hex : '#e3e1dd'
      txUrl = getProceduralTextureUrl(layer.kind, layer.seed, layer.angle, resolvedTint)
    }

    sink.setProperty(`--tx-${slot}-img`, txUrl ? `url("${txUrl}")` : 'none')
    sink.setProperty(`--tx-${slot}-opacity`, (layer.intensity / 100).toFixed(3))
    sink.setProperty(`--tx-${slot}-size`, txSize)
    sink.setProperty(`--tx-${slot}-blend`, layer.blend)
    for (const zId of THEME_ZONE_IDS) {
      if (layer.zones.includes(zId)) {
        root.dataset[`tx${slot}${capitalizeZone(zId)}`] = '1'
      } else {
        delete root.dataset[`tx${slot}${capitalizeZone(zId)}`]
      }
    }
  }
}

interface SurfaceTokens {
  cardBg: string
  wellBg: string
  chipBg: string
  selectedBg: string
}

/** 2. 表面层级（卡片 / 内凹槽 / 芯片 / 悬停 / 选中 / 弹层 / 细粒度区域与副窗覆盖）。 */
function applySurfaceHierarchy(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3
): SurfaceTokens {
  const cardBg = rgba(vars.cardColor, vars.cardOpacity / 100)
  const wellBg = rgba(vars.wellColor, vars.wellOpacity / 100)
  const chipBg = rgba(vars.chipColor, vars.chipOpacity / 100)
  const hoverBg = rgba(vars.hoverColor, vars.hoverOpacity / 100)
  const selectedBg = rgba(vars.selectedColor, vars.selectedOpacity / 100)
  const selectedBorder = rgba(vars.selectedColor, Math.min(0.85, vars.selectedOpacity / 100 + 0.16))
  const popSurfaceBg = rgba(vars.popBgColor, vars.popBgOpacity / 100)

  sink.setProperty('--custom-card-bg', cardBg)
  sink.setProperty('--surface-2', cardBg)
  sink.setProperty('--tile-rest-bg', cardBg)
  sink.setProperty('--glass-surface-bg', cardBg)
  sink.setProperty('--glass-bg', cardBg)
  sink.setProperty('--glass-bg-strong', cardBg)

  sink.setProperty('--custom-well-bg', wellBg)
  sink.setProperty('--well-bg', wellBg)

  sink.setProperty('--custom-chip-bg', chipBg)
  sink.setProperty('--surface-3', chipBg)
  sink.setProperty('--tile-surface', chipBg)
  sink.setProperty('--glass-chip-bg', chipBg)
  sink.setProperty('--glass-bg-subtle', chipBg)
  sink.setProperty('--fill-1', rgba(vars.chipColor, Math.min(1, (vars.chipOpacity / 100) * 0.48)))
  sink.setProperty('--fill-2', chipBg)
  sink.setProperty('--fill-3', hoverBg)

  sink.setProperty('--custom-chip-hover-bg', hoverBg)
  sink.setProperty('--hover', hoverBg)
  sink.setProperty('--glass-hover-bg', hoverBg)
  sink.setProperty('--glass-chip-hover-bg', hoverBg)

  sink.setProperty('--custom-selected-bg', selectedBg)
  sink.setProperty('--custom-selected-border', selectedBorder)
  sink.setProperty('--active', selectedBg)
  sink.setProperty('--glass-selected-bg', selectedBg)
  sink.setProperty('--glass-selected-border', selectedBorder)

  sink.setProperty('--pop-bg', popSurfaceBg)

  // 细粒度区域背景与 4 副窗独立覆盖（默认继承全局/windows 分区）
  const sf = v3.surfaces
  sink.setProperty('--island-topbar-bg', resolveZoneColor(sf.islandTopbarBg, 'transparent'))
  sink.setProperty('--island-topbar-bd', resolveZoneColor(sf.islandTopbarBorder, rgba(vars.borderColor, vars.lineOpacity / 100)))
  sink.setProperty('--settings-sidebar-bg', resolveZoneColor(sf.settingsSidebarBg, wellBg))
  sink.setProperty('--settings-header-bg', resolveZoneColor(sf.settingsHeaderBg, 'transparent'))
  sink.setProperty('--settings-header-bd', resolveZoneColor(sf.settingsHeaderBorder, rgba(vars.borderColor, vars.lineOpacity / 100)))

  const subwinOverrides: Array<[string, string, string]> = [
    ['winClipCustom', '--win-clip-bg', sf.clipboardPopupBg],
    ['winAlttabCustom', '--win-alttab-bg', sf.altTabBg],
    ['winStickyCustom', '--win-sticky-bg', sf.stickyBg],
    ['winPreviewCustom', '--win-preview-bg', sf.previewBg],
  ]
  for (const [dsKey, cssKey, rawVal] of subwinOverrides) {
    if (rawVal && rawVal !== 'auto') {
      root.dataset[dsKey] = '1'
      sink.setProperty(cssKey, rawVal)
    } else {
      delete root.dataset[dsKey]
      sink.removeProperty(cssKey)
    }
  }
  return { cardBg, wellBg, chipBg, selectedBg }
}

interface BorderTokens {
  softLine: string
  strongLine: string
  highlightAlpha: number
  cardHighlight: string
  lineStrongAlpha: number
}

/** 3. 边框、描边、高光、多层阴影、内发光与内衬片。 */
function applyBordersAndElevation(root: HTMLElement, sink: CssVarSink, vars: ThemeCustomVars, v3: ThemeCustomV3): BorderTokens {
  const elev = v3.elevation
  const bdr = v3.borders
  const borderAlpha = vars.borderOpacity / 100
  const collapsedBorderAlpha = Math.min(0.28, borderAlpha * 0.55)
  const lineAlpha = vars.lineOpacity / 100
  const lineStrongAlpha = vars.lineStrongOpacity / 100
  const highlightAlpha = vars.highlightOpacity / 100
  const shadowAlpha = vars.shadowStrength / 100

  const shellBorder = resolveZoneColor(bdr.shell.color, rgba(vars.borderColor, borderAlpha))
  const shellBorderWidth = bdr.shell.width === 'auto' ? elev.shellBorderWidth : bdr.shell.width
  const shellBorderStyle = bdr.shell.style === 'auto' ? elev.shellBorderStyle : bdr.shell.style
  const collapsedBorder = rgba(vars.borderColor, collapsedBorderAlpha)
  const softLine = rgba(vars.borderColor, lineAlpha)
  const cardBorder = resolveZoneColor(bdr.card.color, softLine)
  const cardBorderWidth = bdr.card.width === 'auto' ? elev.cardBorderWidth : bdr.card.width
  const cardBorderStyle = bdr.card.style === 'auto' ? elev.cardBorderStyle : bdr.card.style
  const strongLine = rgba(vars.borderColor, lineStrongAlpha)
  const topSheenAlpha =
    elev.topSheenOpacity === 'auto' ? highlightAlpha : elev.topSheenOpacity / 100
  const highlight = rgba(vars.highlightColor, topSheenAlpha)
  const cardHighlight = rgba(vars.highlightColor, Math.min(1, highlightAlpha * 0.65))
  const selectedHighlight = rgba(vars.highlightColor, Math.min(1, highlightAlpha * 1.15))

  const innerGlowCss =
    elev.innerGlowSize > 0 && elev.innerGlowOpacity > 0
      ? `inset 0 0 ${elev.innerGlowSize}px ${rgba(resolveZoneColor(elev.innerGlowColor, vars.accentColor), elev.innerGlowOpacity / 100)}`
      : 'none'
  const glowPrefix = innerGlowCss !== 'none' ? `${innerGlowCss}, ` : ''

  const baseOuterShadow = `${glowPrefix}inset 0 1px 0 ${highlight}, 0 0 0 1px ${shellBorder}, 0 22px 48px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)}), 0 6px 16px rgba(0, 0, 0, ${(shadowAlpha * 0.62).toFixed(3)})`
  const outerShadow = elev.shellShadowCustom
    ? [innerGlowCss !== 'none' ? innerGlowCss : '', buildMultiLayerShadowCss(elev.shellShadowLayers)]
        .filter((s) => s && s !== 'none')
        .join(', ') || 'none'
    : baseOuterShadow
  const collapsedShadow = `${glowPrefix}inset 0 1px 0 ${highlight}, inset 0 0 0 1px ${collapsedBorder}, 0 12px 28px rgba(0, 0, 0, ${(shadowAlpha * 0.68).toFixed(3)})`
  const popShadow = elev.popShadowCustom
    ? buildMultiLayerShadowCss(elev.popShadowLayers)
    : `inset 0 1px 0 ${highlight}, 0 16px 38px rgba(0, 0, 0, ${Math.min(0.95, shadowAlpha * 1.05).toFixed(3)})`
  const cardShadow = elev.cardShadowCustom
    ? buildMultiLayerShadowCss(elev.cardShadowLayers)
    : `inset 0 1px 0 ${cardHighlight}`
  const tileStrength =
    elev.tileShadowStrength === 'auto' ? Math.min(1, shadowAlpha * 0.25) : elev.tileShadowStrength / 100
  const tileShadow = `inset 0 1px 0 ${cardHighlight}, 0 4px 12px rgba(0, 0, 0, ${(tileStrength * 0.5).toFixed(3)})`
  const tileHoverShadow = `inset 0 1px 0 ${selectedHighlight}, 0 8px 20px rgba(0, 0, 0, ${(tileStrength * 0.72).toFixed(3)})`

  sink.setProperty('--shell-bw', `${shellBorderWidth}px`)
  sink.setProperty('--shell-bs', shellBorderStyle)
  sink.setProperty('--card-bw', `${cardBorderWidth}px`)
  sink.setProperty('--card-bs', cardBorderStyle)
  sink.setProperty('--card-bd', cardBorder)
  sink.setProperty('--inner-glow', innerGlowCss)
  sink.setProperty('--custom-shell-border', shellBorder)
  sink.setProperty('--custom-shell-border-collapsed', collapsedBorder)
  sink.setProperty('--pop-border', resolveZoneColor(bdr.menu.color, shellBorder))
  sink.setProperty('--menu-bd', resolveZoneColor(bdr.menu.color, shellBorder))
  sink.setProperty('--menu-bw', `${bdr.menu.width === 'auto' ? 1 : bdr.menu.width}px`)
  sink.setProperty('--menu-bs', bdr.menu.style === 'auto' ? 'solid' : bdr.menu.style)
  sink.setProperty('--input-bw', `${bdr.input.width === 'auto' ? 1 : bdr.input.width}px`)
  sink.setProperty('--input-bs', bdr.input.style === 'auto' ? 'solid' : bdr.input.style)
  sink.setProperty('--seg-bd', resolveZoneColor(bdr.segmented.color, softLine))
  sink.setProperty('--seg-bw', `${bdr.segmented.width === 'auto' ? 1 : bdr.segmented.width}px`)
  sink.setProperty('--seg-bs', bdr.segmented.style === 'auto' ? 'solid' : bdr.segmented.style)
  sink.setProperty('--bar-border', shellBorder)
  sink.setProperty('--island-rim', shellBorder)
  sink.setProperty('--glass-outer-border', shellBorder)
  sink.setProperty('--island-hem-a', rgba(vars.borderColor, Math.min(1, borderAlpha * 0.35)))
  sink.setProperty('--island-hem-b', rgba(vars.borderColor, Math.min(1, borderAlpha * 0.8)))

  sink.setProperty('--line', softLine)
  sink.setProperty('--glass-surface-border', cardBorder)
  sink.setProperty('--glass-chip-border', softLine)
  sink.setProperty('--glass-border', softLine)
  sink.setProperty('--glass-outline', softLine)

  sink.setProperty('--line-strong', strongLine)
  sink.setProperty('--thumb-bg', rgba(vars.borderColor, Math.min(0.85, Math.max(0.08, lineStrongAlpha * 1.1))))

  sink.setProperty('--custom-shell-highlight', highlight)
  sink.setProperty('--custom-highlight-color', vars.highlightColor)
  sink.setProperty('--custom-top-sheen-alpha', topSheenAlpha.toFixed(3))
  sink.setProperty('--island-top-sheen', highlight)
  sink.setProperty('--glass-outer-highlight', highlight)
  sink.setProperty('--card-shadow', cardShadow)
  sink.setProperty('--glass-surface-shadow', cardShadow)
  sink.setProperty('--tile-shadow', tileShadow)
  sink.setProperty('--tile-hover-shadow', tileHoverShadow)
  sink.setProperty('--glass-selected-shadow', `inset 0 1px 0 ${selectedHighlight}`)
  sink.setProperty('--seg-thumb-shadow', `inset 0 1px 0 ${selectedHighlight}`)

  sink.setProperty('--custom-shell-shadow', outerShadow)
  sink.setProperty('--custom-shell-shadow-collapsed', collapsedShadow)
  sink.setProperty('--glass-outer-shadow', outerShadow)
  sink.setProperty('--island-drop-shadow', outerShadow)
  sink.setProperty('--bar-shadow', outerShadow)
  sink.setProperty('--pop-shadow', popShadow)

  const sheetActive = elev.sheetInset > 0 && elev.sheetOpacity > 0
  if (sheetActive) {
    root.dataset.sheetActive = '1'
  } else {
    delete root.dataset.sheetActive
  }
  const effectiveSheetInset = sheetActive ? elev.sheetInset : 6
  sink.setProperty('--sheet-inset', `${elev.sheetInset}px`)
  sink.setProperty(
    '--sheet-bg',
    sheetActive
      ? rgba(resolveZoneColor(elev.sheetColor, vars.cardColor), elev.sheetOpacity / 100)
      : 'transparent'
  )
  sink.setProperty('--r-sheet', `max(6px, calc(var(--r-shell) - ${effectiveSheetInset}px))`)
  sink.setProperty('--sheet-radius', 'var(--r-sheet)')

  return { softLine, strongLine, highlightAlpha, cardHighlight, lineStrongAlpha }
}

interface SemanticTokens {
  accentHover: string
  accentWeak: string
  accentRing: string
  accentText: string
  tintPairs: Array<['sky' | 'teal' | 'violet' | 'cyan', string]>
}

/** 4 & 5. 文字层级、字体栈、文字阴影、强调色与语义色（补齐标题/页签/徽章/输入字色与 sky/teal/violet/cyan）。 */
function applyTypographyAndSemantics(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3
): SemanticTokens {
  const typo = v3.typography
  const accentHover = shiftRgb(vars.accentColor, 20)
  const accentInk = shiftRgb(vars.accentColor, 36)
  const accentWeak = rgba(vars.accentColor, 0.16)
  const accentRing = rgba(vars.accentColor, 0.38)
  const autoAccentText = relativeLuminance(vars.accentColor) > 0.52 ? '#141417' : '#f8fafc'
  const accentText = resolveZoneColor(typo.textOnAccent, autoAccentText)
  const textShadowSet = buildTextShadowSet(typo.textShadow, vars.accentColor)

  sink.setProperty('--text', vars.textPrimary)
  sink.setProperty('--text-2', vars.textSecondary)
  sink.setProperty('--text-3', vars.textTertiary)
  sink.setProperty('--glass-text-1', vars.textPrimary)
  sink.setProperty('--glass-text-2', vars.textSecondary)
  sink.setProperty('--glass-text-3', vars.textTertiary)
  sink.setProperty('--font-sans', resolveFontSansStack(typo.fontSans, typo.fontSansCustom))
  sink.setProperty('--font-mono', resolveFontMonoStack(typo.fontMono))
  sink.setProperty('--fw-base', String(typo.fontWeightBase))
  sink.setProperty('--fw-strong', String(typo.fontWeightStrong))
  sink.setProperty('--tracking', `${(typo.letterSpacing * 0.01).toFixed(3)}em`)
  sink.setProperty('--font-scale', (typo.fontScale / 100).toFixed(2))
  sink.setProperty('--text-link', resolveZoneColor(typo.textLink, accentInk))
  sink.setProperty('--custom-text-shadow', textShadowSet.body)
  sink.setProperty('--custom-heading-shadow', textShadowSet.heading)
  sink.setProperty('--custom-metric-shadow', textShadowSet.metric)

  // 细粒度文字色与页签 / 徽章
  if (typo.headingColor && typo.headingColor !== 'auto') {
    root.dataset.headingColorCustom = '1'
    sink.setProperty('--text-heading', typo.headingColor)
  } else {
    delete root.dataset.headingColorCustom
    sink.setProperty('--text-heading', vars.textPrimary)
  }
  sink.setProperty('--tab-fg', resolveZoneColor(typo.tabColor, vars.textSecondary))
  sink.setProperty('--tab-hover-fg', resolveZoneColor(typo.tabHoverColor, vars.textPrimary))
  sink.setProperty('--tab-active-fg', resolveZoneColor(typo.tabActiveColor, vars.textPrimary))
  sink.setProperty('--tab-indicator-color', resolveZoneColor(typo.tabIndicatorColor, vars.accentColor))
  sink.setProperty('--tab-indicator-h', `${typo.tabIndicatorHeight === 'auto' ? 2 : typo.tabIndicatorHeight}px`)

  if ((typo.badgeBg && typo.badgeBg !== 'auto') || (typo.badgeColor && typo.badgeColor !== 'auto')) {
    root.dataset.badgeCustom = '1'
    sink.setProperty('--badge-bg', resolveZoneColor(typo.badgeBg, accentWeak))
    sink.setProperty('--badge-fg', resolveZoneColor(typo.badgeColor, vars.textPrimary))
  } else {
    delete root.dataset.badgeCustom
    sink.removeProperty('--badge-bg')
    sink.removeProperty('--badge-fg')
  }

  if (textShadowSet.active) {
    root.dataset.textShadowActive = '1'
  } else {
    delete root.dataset.textShadowActive
  }
  root.dataset.tabularNums = typo.numericTabular ? '1' : '0'

  sink.setProperty('--custom-accent', vars.accentColor)
  sink.setProperty('--custom-accent-hover', accentHover)
  sink.setProperty('--custom-accent-weak', accentWeak)
  sink.setProperty('--custom-accent-ring', accentRing)
  sink.setProperty('--accent', vars.accentColor)
  sink.setProperty('--accent-hover', accentHover)
  sink.setProperty('--accent-ink', accentInk)
  sink.setProperty('--accent-weak', accentWeak)
  sink.setProperty('--accent-ring', accentRing)
  sink.setProperty('--accent-text', accentText)

  sink.setProperty('--volume-fill', vars.volumeFillColor)
  sink.setProperty('--volume-progress', vars.volumeFillColor)
  sink.setProperty('--custom-volume-fill', vars.volumeFillColor)

  sink.setProperty('--success', vars.successColor)
  sink.setProperty('--ok', vars.successColor)
  sink.setProperty('--success-weak', rgba(vars.successColor, 0.16))
  sink.setProperty('--wechat-brand', vars.successColor)
  sink.setProperty('--tint-emerald', vars.successColor)
  sink.setProperty('--tint-emerald-weak', rgba(vars.successColor, 0.16))
  sink.setProperty('--tint-emerald-border', rgba(vars.successColor, 0.34))

  sink.setProperty('--warning', vars.warningColor)
  sink.setProperty('--warning-weak', rgba(vars.warningColor, 0.16))
  sink.setProperty('--tint-amber', vars.warningColor)
  sink.setProperty('--tint-amber-weak', rgba(vars.warningColor, 0.16))
  sink.setProperty('--tint-amber-border', rgba(vars.warningColor, 0.34))

  sink.setProperty('--danger', vars.dangerColor)
  sink.setProperty('--danger-weak', rgba(vars.dangerColor, 0.16))
  sink.setProperty('--danger-text', shiftRgb(vars.dangerColor, 40))
  sink.setProperty('--danger-solid', `color-mix(in srgb, ${vars.dangerColor} 66%, ${vars.pageBgColor})`)
  sink.setProperty('--danger-solid-text', '#fef2f2')
  sink.setProperty('--tint-coral', vars.dangerColor)
  sink.setProperty('--tint-coral-weak', rgba(vars.dangerColor, 0.16))
  sink.setProperty('--tint-coral-border', rgba(vars.dangerColor, 0.34))

  const tintPairs: Array<['sky' | 'teal' | 'violet' | 'cyan', string]> = [
    ['sky', resolveZoneColor(v3.semantic.tintSky, DEFAULT_TINT_SEMANTIC_HEX.tintSky)],
    ['teal', resolveZoneColor(v3.semantic.tintTeal, DEFAULT_TINT_SEMANTIC_HEX.tintTeal)],
    ['violet', resolveZoneColor(v3.semantic.tintViolet, DEFAULT_TINT_SEMANTIC_HEX.tintViolet)],
    ['cyan', resolveZoneColor(v3.semantic.tintCyan, DEFAULT_TINT_SEMANTIC_HEX.tintCyan)],
  ]
  for (const [name, hex] of tintPairs) {
    sink.setProperty(`--tint-${name}`, hex)
    sink.setProperty(`--tint-${name}-weak`, rgba(hex, 0.16))
    sink.setProperty(`--tint-${name}-border`, rgba(hex, 0.34))
  }

  return { accentHover, accentWeak, accentRing, accentText, tintPairs }
}

/** 6. 独立圆角体系（默认 lockConcentric=false 真实响应设定值；开启时按同心公式自动钳位）。 */
function applyConcentricRadius(sink: CssVarSink, vars: ThemeCustomVars, v3: ThemeCustomV3): void {
  const rad = v3.radius
  const shellPx = rad.shell === 'auto' ? vars.radiusPop : rad.shell
  const barPx = rad.bar === 'auto' ? vars.radiusBar : rad.bar
  const cardPx = rad.card === 'auto' ? vars.radiusCard : rad.card
  const tilePx = rad.tile === 'auto' ? vars.radiusTile : rad.tile
  const chipPx = rad.chip === 'auto' ? vars.radiusChip : rad.chip
  const btnPx =
    rad.button !== 'auto'
      ? rad.button
      : v3.buttons.radius !== 'auto'
        ? v3.buttons.radius
        : chipPx
  const inputPx = rad.input === 'auto' ? btnPx : rad.input
  const selectPx = rad.select === 'auto' ? inputPx : rad.select
  const menuPx = rad.menu === 'auto' ? cardPx : rad.menu
  const badgePx = rad.badge === 'auto' ? 4 : rad.badge
  const checkboxPx = rad.checkbox === 'auto' ? badgePx : rad.checkbox
  const segPx = rad.segmented === 'auto' ? btnPx : rad.segmented
  const scrollbarPx = rad.scrollbar === 'auto' ? 9999 : rad.scrollbar

  sink.setProperty('--r-shell', `${shellPx}px`)
  sink.setProperty('--r-pop', 'var(--r-shell)')
  sink.setProperty('--glass-radius-panel', 'var(--r-shell)')
  sink.setProperty('--desk-expanded-radius', 'var(--r-shell)')
  sink.setProperty('--custom-r-pop', 'var(--r-shell)')

  sink.setProperty('--r-bar', `${barPx}px`)
  sink.setProperty('--custom-r-bar', `${barPx}px`)

  sink.setProperty('--r-card-base', `${cardPx}px`)
  sink.setProperty('--btn-radius-base', `${btnPx}px`)

  if (rad.lockConcentric) {
    sink.setProperty('--r-card', 'min(var(--r-card-base, 12px), max(6px, calc(var(--r-shell) - 6px)))')
    sink.setProperty('--r-menu', 'var(--r-card)')
    sink.setProperty('--r-control', 'min(var(--btn-radius-base, 8px), max(4px, calc(var(--r-card) - 4px)))')
    sink.setProperty('--btn-radius', 'var(--r-control)')
    sink.setProperty('--r-tile', `min(${tilePx}px, max(4px, calc(var(--r-card) - 2px)))`)
    sink.setProperty('--r-chip', `min(${chipPx}px, max(4px, calc(var(--r-card) - 4px)))`)
    sink.setProperty('--r-input', 'var(--r-control)')
    sink.setProperty('--r-select', 'var(--r-control)')
    sink.setProperty('--r-segmented', 'var(--r-control)')
    sink.setProperty('--r-inner', 'max(4px, calc(var(--r-control) - 2px))')
  } else {
    sink.setProperty('--r-card', `${cardPx}px`)
    sink.setProperty('--r-menu', `${menuPx}px`)
    sink.setProperty('--r-control', `${btnPx}px`)
    sink.setProperty('--btn-radius', `${btnPx}px`)
    sink.setProperty('--r-tile', `${tilePx}px`)
    sink.setProperty('--r-chip', `${chipPx}px`)
    sink.setProperty('--r-input', `${inputPx}px`)
    sink.setProperty('--r-select', `${selectPx}px`)
    sink.setProperty('--r-segmented', `${segPx}px`)
    sink.setProperty('--r-inner', `${Math.max(0, Math.min(btnPx, Math.max(4, segPx - 2)))}px`)
  }

  sink.setProperty('--glass-radius-card', 'var(--r-card)')
  sink.setProperty('--custom-r-card', 'var(--r-card)')
  sink.setProperty('--custom-r-control', 'var(--r-control)')
  sink.setProperty('--custom-r-tile', 'var(--r-tile)')
  sink.setProperty('--glass-radius-chip', 'var(--r-chip)')
  sink.setProperty('--custom-r-chip', 'var(--r-chip)')
  sink.setProperty('--glass-radius-tag', 'var(--r-inner)')
  sink.setProperty('--r-badge', `${badgePx}px`)
  sink.setProperty('--r-checkbox', `${checkboxPx}px`)
  sink.setProperty('--r-scrollbar', `${scrollbarPx}px`)
  sink.setProperty('--r-pill', '9999px')
}

/** 6b. 按钮六类四态（含动词轻按钮/纯图标按钮/独立文字阴影/激活态/镜面微光/长按蓄力）。 */
function applyButtonMatrix(
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  sem: SemanticTokens,
  highlightAlpha: number
): void {
  sink.setProperty('--btn-bw', `${v3.buttons.borderWidth}px`)
  sink.setProperty('--btn-active-bg', resolveZoneColor(v3.buttons.activeBg, sem.accentWeak))
  sink.setProperty('--btn-active-fg', resolveZoneColor(v3.buttons.activeFg, vars.textPrimary))
  sink.setProperty(
    '--btn-active-bd',
    resolveZoneColor(v3.buttons.activeBorder, `color-mix(in srgb, ${vars.accentColor} 44%, ${rgba(vars.borderColor, vars.lineOpacity / 100)})`)
  )
  sink.setProperty('--btn-specular-color', resolveZoneColor(v3.buttons.specularColor, vars.highlightColor))
  sink.setProperty('--btn-hold-fill', resolveZoneColor(v3.buttons.holdFillColor, `color-mix(in srgb, ${vars.dangerColor} 66%, ${vars.pageBgColor})`))
  sink.setProperty('--btn-hold-fill-fg', resolveZoneColor(v3.buttons.holdFillFg, '#fef2f2'))

  for (const kind of THEME_BUTTON_KINDS) {
    for (const state of THEME_BUTTON_STATES) {
      const spec = v3.buttons.kinds[kind][state]
      const fallback = resolveButtonBg(kind, state, vars, sem.accentHover, sem.accentText, vars.cardColor)
      const bgCss =
        spec.bg === 'auto'
          ? fallback.bg
          : spec.bg === 'transparent'
            ? 'transparent'
            : rgba(spec.bg, (spec.bgOpacity === 'auto' ? 100 : spec.bgOpacity) / 100)
      const fgCss =
        spec.fg === 'auto'
          ? spec.bg !== 'auto' && spec.bg !== 'transparent'
            ? relativeLuminance(spec.bg) > 0.52
              ? '#141417'
              : '#f8fafc'
            : fallback.fg
          : spec.fg
      const bdCss =
        spec.border === 'auto'
          ? fallback.bd
          : spec.border === 'transparent'
            ? 'transparent'
            : rgba(spec.border, (spec.borderOpacity === 'auto' ? 100 : spec.borderOpacity) / 100)
      const shCss = buildButtonShadowCss(
        spec.shadow,
        vars.accentColor,
        vars.dangerColor,
        kind,
        vars.highlightColor,
        highlightAlpha
      )
      const tshCss = buildButtonTextShadowCss(spec.textShadow)
      sink.setProperty(`--btn-${kind}-${state}-bg`, bgCss)
      sink.setProperty(`--btn-${kind}-${state}-fg`, fgCss)
      sink.setProperty(`--btn-${kind}-${state}-bd`, bdCss)
      sink.setProperty(`--btn-${kind}-${state}-sh`, shCss)
      sink.setProperty(`--btn-${kind}-${state}-tsh`, tshCss)
    }
  }
}

/** 6c. 全控件精细定制（焦点环、开关、滑块、分段、输入框、下拉框弹层、滚动条、选区）。 */
function applyControls(
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  surface: SurfaceTokens,
  border: BorderTokens,
  sem: SemanticTokens
): void {
  const ctrl = v3.controls
  const sel = ctrl.select
  const bdr = v3.borders
  const focusRingColor =
    ctrl.focusRingColor === 'auto' ? sem.accentRing : rgba(ctrl.focusRingColor, 0.55)
  sink.setProperty('--focus-ring', focusRingColor)
  sink.setProperty('--focus-ring-w', `${ctrl.focusRingWidth}px`)
  sink.setProperty('--focus-ring-offset', `${ctrl.focusRingOffset}px`)
  sink.setProperty(
    '--glass-focus-ring',
    `0 0 0 ${Math.max(1, ctrl.focusRingWidth).toFixed(1)}px ${focusRingColor}`
  )
  sink.setProperty(
    '--switch-track-off',
    ctrl.switchTrackOff === 'auto'
      ? rgba(vars.capsuleTrackColor, vars.capsuleTrackOpacity / 100)
      : rgba(
          ctrl.switchTrackOff,
          (ctrl.switchTrackOffOpacity === 'auto' ? 100 : ctrl.switchTrackOffOpacity) / 100
        )
  )
  sink.setProperty('--switch-track-on', resolveZoneColor(ctrl.switchTrackOn, vars.accentColor))
  sink.setProperty('--switch-knob-off', resolveZoneColor(ctrl.switchKnobOff, vars.textSecondary))
  sink.setProperty('--switch-knob-on', resolveZoneColor(ctrl.switchKnobOn, sem.accentText))
  sink.setProperty(
    '--switch-glow',
    ctrl.switchGlow > 0
      ? `0 0 10px ${rgba(resolveZoneColor(ctrl.switchTrackOn, vars.accentColor), ctrl.switchGlow / 100)}`
      : 'none'
  )
  sink.setProperty('--slider-track', resolveZoneColor(ctrl.sliderTrack, surface.wellBg))
  sink.setProperty('--slider-fill', resolveZoneColor(ctrl.sliderFill, vars.volumeFillColor))
  sink.setProperty('--slider-knob-bg', resolveZoneColor(ctrl.sliderThumbBg, '#e4e4e7'))
  sink.setProperty('--slider-knob-border', resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor))
  sink.setProperty(
    '--slider-glow',
    ctrl.sliderGlow > 0
      ? `0 0 8px ${rgba(resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor), ctrl.sliderGlow / 100)}, 0 2px 6px rgba(0, 0, 0, 0.45)`
      : '0 1px 4px rgba(0, 0, 0, 0.35)'
  )
  sink.setProperty('--seg-track', resolveZoneColor(ctrl.segTrack, surface.wellBg))
  sink.setProperty('--seg-thumb', resolveZoneColor(ctrl.segThumb, surface.selectedBg))
  sink.setProperty('--seg-thumb-fg', resolveZoneColor(ctrl.segThumbText, vars.textPrimary))
  const inputBorderFallback = resolveZoneColor(bdr.input.color, border.softLine)
  sink.setProperty('--input-bg', resolveZoneColor(ctrl.inputBg, surface.wellBg))
  sink.setProperty('--input-bd', resolveZoneColor(ctrl.inputBorder, inputBorderFallback))
  sink.setProperty('--input-bd-focus', resolveZoneColor(ctrl.inputBorderFocus, vars.accentColor))
  sink.setProperty('--input-fg', resolveZoneColor(v3.typography.inputTextColor, vars.textPrimary))
  sink.setProperty('--placeholder', resolveZoneColor(ctrl.placeholderColor, vars.textTertiary))
  sink.setProperty('--caret-color', resolveZoneColor(ctrl.caretColor, vars.accentColor))
  sink.setProperty('--checkbox-accent', resolveZoneColor(ctrl.checkboxAccent, vars.accentColor))
  sink.setProperty(
    '--scrollbar-thumb',
    ctrl.scrollbarThumb === 'auto'
      ? rgba(vars.borderColor, Math.min(0.85, Math.max(0.12, border.lineStrongAlpha * 1.2)))
      : rgba(
          ctrl.scrollbarThumb,
          (ctrl.scrollbarThumbOpacity === 'auto' ? 42 : ctrl.scrollbarThumbOpacity) / 100
        )
  )
  sink.setProperty(
    '--scrollbar-thumb-hover',
    ctrl.scrollbarThumbHover === 'auto'
      ? rgba(vars.borderColor, Math.min(0.95, Math.max(0.24, border.lineStrongAlpha * 1.8)))
      : rgba(
          ctrl.scrollbarThumbHover,
          (ctrl.scrollbarThumbHoverOpacity === 'auto' ? 68 : ctrl.scrollbarThumbHoverOpacity) / 100
        )
  )
  sink.setProperty('--scrollbar-w', `${ctrl.scrollbarWidth}px`)
  sink.setProperty(
    '--selection-bg',
    ctrl.selectionBg === 'auto'
      ? sem.accentWeak
      : rgba(ctrl.selectionBg, (ctrl.selectionBgOpacity === 'auto' ? 28 : ctrl.selectionBgOpacity) / 100)
  )
  sink.setProperty('--selection-fg', resolveZoneColor(ctrl.selectionFg, 'inherit'))

  // 下拉框 & 弹出菜单专属令牌
  const popFallbackBg = rgba(vars.popBgColor, vars.popBgOpacity / 100)
  const selectBorderFallback = resolveZoneColor(bdr.select.color, border.softLine)
  const selectBw = sel.borderWidth !== 'auto' ? sel.borderWidth : bdr.select.width !== 'auto' ? bdr.select.width : 1
  const selectBs = sel.borderStyle !== 'auto' ? sel.borderStyle : bdr.select.style !== 'auto' ? bdr.select.style : 'solid'
  const menuBorderFallback = resolveZoneColor(bdr.menu.color, sink.getPropertyValue('--pop-border') || border.strongLine)
  const menuBw = sel.menuBorderWidth !== 'auto' ? sel.menuBorderWidth : bdr.menu.width !== 'auto' ? bdr.menu.width : 1
  const menuBs = sel.menuBorderStyle !== 'auto' ? sel.menuBorderStyle : bdr.menu.style !== 'auto' ? bdr.menu.style : 'solid'

  sink.setProperty('--select-bg', resolveZoneColor(sel.bg, surface.chipBg))
  sink.setProperty('--select-hover-bg', resolveZoneColor(sel.hoverBg, rgba(vars.hoverColor, vars.hoverOpacity / 100)))
  sink.setProperty('--select-open-bg', resolveZoneColor(sel.openBg, surface.selectedBg))
  sink.setProperty('--select-fg', resolveZoneColor(sel.fg, vars.textPrimary))
  sink.setProperty('--select-tsh', buildButtonTextShadowCss(sel.textShadow))
  sink.setProperty('--select-bd', resolveZoneColor(sel.border, selectBorderFallback))
  sink.setProperty('--select-open-bd', resolveZoneColor(sel.openBorder, vars.accentColor))
  sink.setProperty('--select-bw', `${selectBw}px`)
  sink.setProperty('--select-bs', selectBs)
  sink.setProperty('--select-radius', sel.radius === 'auto' ? 'var(--r-select)' : `${sel.radius}px`)
  sink.setProperty('--select-shadow', sel.shadow === 'auto' ? 'none' : sel.shadow)
  sink.setProperty('--select-chev-color', resolveZoneColor(sel.chevronColor, vars.textSecondary))
  sink.setProperty('--select-menu-bg', resolveZoneColor(sel.menuBg, popFallbackBg))
  sink.setProperty('--select-menu-bd', resolveZoneColor(sel.menuBorder, menuBorderFallback))
  sink.setProperty('--select-menu-bw', `${menuBw}px`)
  sink.setProperty('--select-menu-bs', menuBs)
  sink.setProperty('--select-menu-radius', sel.menuRadius === 'auto' ? 'var(--r-menu)' : `${sel.menuRadius}px`)
  sink.setProperty('--select-menu-shadow', sel.menuShadow === 'auto' ? 'var(--pop-shadow)' : sel.menuShadow)
  sink.setProperty('--select-opt-hover-bg', resolveZoneColor(sel.optionHoverBg, rgba(vars.hoverColor, vars.hoverOpacity / 100)))
  sink.setProperty('--select-opt-hover-bd', resolveZoneColor(sel.optionHoverBorder, border.softLine))
  sink.setProperty('--select-opt-hover-radius', sel.optionHoverRadius === 'auto' ? 'var(--r-control)' : `${sel.optionHoverRadius}px`)
  sink.setProperty('--select-opt-selected-bg', resolveZoneColor(sel.optionSelectedBg, surface.selectedBg))
  sink.setProperty('--select-opt-selected-fg', resolveZoneColor(sel.optionSelectedFg, vars.textPrimary))
  sink.setProperty('--select-opt-selected-ring', resolveZoneColor(sel.optionSelectedRing, sem.accentRing))
  sink.setProperty('--select-opt-check-color', resolveZoneColor(sel.optionCheckColor, vars.accentColor))
}

/** 6d & 6e. 图标、10 分类强调色与图表色板接管。 */
function applyIconsAndCharts(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  surface: SurfaceTokens,
  border: BorderTokens,
  sem: SemanticTokens
): void {
  const icons = v3.icons
  sink.setProperty('--icon', resolveZoneColor(icons.color, 'currentColor'))
  sink.setProperty('--icon-active', resolveZoneColor(icons.activeColor, vars.textPrimary))
  sink.setProperty('--icon-stroke-scale', (icons.strokeScale / 100).toFixed(3))
  if (icons.color !== 'auto' || icons.activeColor !== 'auto') {
    root.dataset.iconColorCustom = '1'
  } else {
    delete root.dataset.iconColorCustom
  }
  if (icons.strokeScale !== 100) {
    root.dataset.iconStrokeCustom = '1'
  } else {
    delete root.dataset.iconStrokeCustom
  }
  root.dataset.catAccent = icons.categoryAccentScope
  for (const catId of THEME_CATEGORY_IDS) {
    const catHex = resolveZoneColor(icons.categoryAccents[catId], vars.accentColor)
    sink.setProperty(`--cat-${catId}`, catHex)
    sink.setProperty(`--cat-${catId}-weak`, rgba(catHex, 0.16))
  }

  const charts = v3.charts
  const semanticDefaults = [
    vars.warningColor,
    sem.tintPairs[1][1],
    vars.dangerColor,
    sem.tintPairs[2][1],
    vars.successColor,
    vars.accentColor,
    sem.tintPairs[3][1],
    vars.textSecondary,
    vars.textTertiary,
    border.strongLine,
  ]
  const accentRamp10 = buildAccentChartRamp(vars.accentColor)
  for (let i = 0; i < 10; i++) {
    let colorVal: string
    if (charts.mode === 'accent-ramp') {
      colorVal = accentRamp10[i]
    } else if (charts.mode === 'custom') {
      colorVal = resolveZoneColor(charts.colors[i] ?? 'auto', DEFAULT_EXPENSE_CHART_COLORS[i])
    } else {
      colorVal = resolveZoneColor(charts.colors[i] ?? 'auto', semanticDefaults[i])
    }
    sink.setProperty(`--chart-${i + 1}`, colorVal)
  }
  for (let i = 0; i < 5; i++) {
    const rampVal =
      charts.mode === 'accent-ramp'
        ? accentRamp10[i * 2]
        : charts.mode === 'custom'
          ? charts.ramp[i] ?? DEFAULT_GRAPHITE_CHART_RAMP[i]
          : DEFAULT_GRAPHITE_CHART_RAMP[i]
    sink.setProperty(`--chart-ramp-${i + 1}`, rampVal)
  }
  sink.setProperty('--chart-track', resolveZoneColor(charts.track, surface.chipBg))
  sink.setProperty('--chart-grid', resolveZoneColor(charts.grid, border.strongLine))
  sink.setProperty('--chart-bar', resolveZoneColor(charts.bar, vars.accentColor))
  sink.setProperty('--chart-bar-dim', resolveZoneColor(charts.barDim, rgba(vars.accentColor, 0.52)))
}

/** 7 & 8. 收起态胶囊微件、交互动效手感与边缘流光标记。 */
function applyCapsuleAndMotion(
  root: HTMLElement,
  sink: CssVarSink,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  cardHighlight: string
): void {
  const capChipAlpha = vars.capsuleChipOpacity / 100
  const capDropAlpha = vars.capsuleDropOpacity / 100
  sink.setProperty('--capsule-track', rgba(vars.capsuleTrackColor, vars.capsuleTrackOpacity / 100))
  sink.setProperty('--capsule-chip-bg', rgba(vars.capsuleChipColor, capChipAlpha))
  sink.setProperty('--capsule-chip-border', rgba(vars.capsuleChipColor, Math.min(0.85, capChipAlpha + 0.04)))
  sink.setProperty('--capsule-chip-shadow', `inset 0 1px 0 ${cardHighlight}`)
  sink.setProperty('--capsule-divider', rgba(vars.capsuleDividerColor, vars.capsuleDividerOpacity / 100))
  sink.setProperty('--capsule-grip', rgba(vars.capsuleGripColor, vars.capsuleGripOpacity / 100))
  sink.setProperty('--capsule-sheen', rgba(vars.capsuleSheenColor, vars.capsuleSheenOpacity / 100))
  sink.setProperty('--capsule-drop-bg', rgba(vars.capsuleDropColor, capDropAlpha))
  sink.setProperty('--capsule-drop-bg-active', rgba(vars.capsuleDropColor, Math.min(0.85, capDropAlpha + 0.08)))
  sink.setProperty(
    '--capsule-drop-border',
    rgba(vars.capsuleDropBorderColor, vars.capsuleDropBorderOpacity / 100)
  )

  sink.setProperty('--dur-fast', `${vars.durFastMs}ms`)
  sink.setProperty('--dur', `${vars.durMs}ms`)
  sink.setProperty('--seg-dur', `${vars.segDurMs}ms`)
  sink.setProperty('--panel-enter-dur', `${vars.panelEnterDurMs}ms`)
  sink.setProperty('--btn-press-scale', (vars.btnPressScale / 100).toFixed(2))
  sink.setProperty('--btn-press-transform', `scale(${(vars.btnPressScale / 100).toFixed(2)})`)
  if (v3.effects.edgeLight.enabled) {
    root.dataset.customEdgeLight = '1'
  } else {
    delete root.dataset.customEdgeLight
  }
}

export function applyThemeCustomVars(vars: ThemeCustomVars, v3Override?: ThemeCustomV3): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const domTheme = root.dataset.theme
  // 与内置主题严格互斥：只要当前文档主题已声明且不是 custom，一律剥离全部自定义覆盖变量与标记。
  const blockedByBuiltInTheme = typeof domTheme === 'string' && domTheme.length > 0 && domTheme !== 'custom'
  if (blockedByBuiltInTheme || !vars.enabled) {
    clearAllCustomState(root)
    return
  }

  const v3 = v3Override ? normalizeThemeCustomV3(v3Override) : getLastActiveV3() ?? loadThemeCustomV3()
  setLastActiveVars(vars)
  setLastActiveV3(v3)

  // 透底保护：关闭「允许透底」时将外壳不透明度下限钳在 opacityFloor（默认 96%）
  const applyOpacityFloor = (rawPct: number): number => {
    if (v3.glass.allowSeeThrough) return Math.max(6, Math.min(100, rawPct))
    return Math.max(v3.glass.opacityFloor, Math.min(100, rawPct))
  }

  const globalImageUrl = resolveAssetDataUrl(v3.backdropAssetId, vars.bgImageDataUrl)
  const effectiveMode: ThemeBgMode =
    vars.bgMode === 'image' && !globalImageUrl ? 'solid' : vars.bgMode

  root.dataset.themeCustom = '1'
  root.dataset.themeCustomBg = effectiveMode
  root.dataset.customTone = v3.tone

  const targetDoc = root.ownerDocument ?? document
  const hasStyleHost = Boolean(targetDoc && targetDoc.head && typeof targetDoc.createElement === 'function')
  const collector = createVarCollector()
  const sink: CssVarSink = hasStyleHost ? collector : root.style

  const backdrop = applyGlobalBackdrop(sink, vars, v3, effectiveMode, globalImageUrl, applyOpacityFloor)
  const missingAssetIds: string[] = []
  applyZoneBackdrops(root, sink, vars, v3, effectiveMode, globalImageUrl, backdrop, applyOpacityFloor, missingAssetIds)
  applyTextureLayers(root, sink, vars, v3, missingAssetIds)

  if (missingAssetIds.length > 0 && typeof window !== 'undefined') {
    const toHydrate = [...new Set(missingAssetIds)].filter((id) => !inFlightAssetIds.has(id))
    if (toHydrate.length > 0) {
      for (const id of toHydrate) inFlightAssetIds.add(id)
      void hydrateThemeAssets(toHydrate)
        .then((loadedAny) => {
          for (const id of toHydrate) inFlightAssetIds.delete(id)
          const latestVars = getLastActiveVars()
          const latestV3 = getLastActiveV3()
          const curDomTheme = document.documentElement.dataset.theme
          const blocked =
            typeof curDomTheme === 'string' && curDomTheme.length > 0 && curDomTheme !== 'custom'
          if (loadedAny && !blocked && latestVars?.enabled) {
            applyThemeCustomVars(latestVars, latestV3 ?? undefined)
          }
        })
        .catch(() => {
          for (const id of toHydrate) inFlightAssetIds.delete(id)
        })
        .finally(() => {
          for (const id of toHydrate) inFlightAssetIds.delete(id)
        })
    }
  }

  const surface = applySurfaceHierarchy(root, sink, vars, v3)
  const border = applyBordersAndElevation(root, sink, vars, v3)
  const sem = applyTypographyAndSemantics(root, sink, vars, v3)
  applyConcentricRadius(sink, vars, v3)
  applyButtonMatrix(sink, vars, v3, sem, border.highlightAlpha)
  applyControls(sink, vars, v3, surface, border, sem)
  applyIconsAndCharts(root, sink, vars, v3, surface, border, sem)
  applyCapsuleAndMotion(root, sink, vars, v3, border.cardHighlight)

  if (hasStyleHost) {
    // 清除 html 上残留的任何内联主题变量，彻底根治内联压死样式表变量覆写的问题
    clearInlineVars(root)
    syncThemeVarsStyleNode(targetDoc, collector.toCssText())
  }
  syncCustomCssInjection(true, v3.customCss, targetDoc)

  notifyThemeCustomState(vars, v3)
}
