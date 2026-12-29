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
  buildMultiLayerShadowCss,
  buildTextShadowSet,
  normalizeThemeCustomV3,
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
import { syncCustomCssInjection } from './customCssInjector'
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

let lastAppliedBgImageDataUrl: string | null = null
let lastAppliedRoot: HTMLElement | null = null
const inFlightAssetIds = new Set<string>()

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '')
  const r = parseInt(clean.slice(0, 2), 16)
  const g = parseInt(clean.slice(2, 4), 16)
  const b = parseInt(clean.slice(4, 6), 16)
  return [r, g, b]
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
  if (kind === 'ghost') {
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

function clearAllCustomState(root: HTMLElement): void {
  delete root.dataset.themeCustom
  delete root.dataset.themeCustomBg
  for (const dsKey of V3_CUSTOM_DATASET_KEYS) {
    delete root.dataset[dsKey]
  }
  lastAppliedBgImageDataUrl = null
  lastAppliedRoot = root
  for (const key of CUSTOM_CSS_KEYS) {
    root.style.removeProperty(key)
  }
  syncCustomCssInjection(false, null, root.ownerDocument ?? document)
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
  root: HTMLElement,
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
    root.style.setProperty('--custom-shell-bg', globalShellBgCss)
    root.style.setProperty('--custom-shell-grad', globalShellGradCss)
    root.style.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    root.style.setProperty('--custom-shell-pop-grad', globalPopGradCss)
    root.style.setProperty('--bar-bg', globalShellBgCss)
    root.style.setProperty('--surface', globalShellBgCss)
    root.style.setProperty('--surface-glass', globalShellGradCss)
    root.style.setProperty('--glass-outer-bg', globalShellBgCss)
    root.style.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
  } else if (effectiveMode === 'image') {
    const imgOpacity = vars.bgImageOpacity / 100
    const imgDim = vars.bgImageDim / 100
    // 图片模式下外壳基础底色真实响应 bgOpacity 与透底保护
    const shellAlpha = applyOpacityFloor(vars.bgOpacity) / 100
    const popAlpha = v3.glass.allowSeeThrough
      ? Math.min(0.98, Math.max(0.72, shellAlpha))
      : Math.max(v3.glass.opacityFloor / 100, shellAlpha)
    globalShellBgCss = rgba(vars.bgColor, shellAlpha)
    globalPopBgCss = rgba(vars.bgColor, popAlpha)
    globalShellGradCss = 'none'
    globalPopGradCss = 'none'
    root.style.setProperty('--custom-shell-bg', globalShellBgCss)
    root.style.setProperty('--custom-shell-grad', 'none')
    root.style.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    root.style.setProperty('--custom-shell-pop-grad', 'none')
    root.style.setProperty('--bar-bg', globalShellBgCss)
    root.style.setProperty('--surface', globalShellBgCss)
    root.style.setProperty('--surface-glass', globalShellBgCss)
    root.style.setProperty('--glass-outer-bg', globalShellBgCss)
    root.style.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
    if (
      lastAppliedRoot !== root ||
      lastAppliedBgImageDataUrl !== globalImageUrl ||
      !root.style.getPropertyValue('--custom-bg-image-url')
    ) {
      root.style.setProperty('--custom-bg-image-url', `url("${globalImageUrl}")`)
      lastAppliedBgImageDataUrl = globalImageUrl
      lastAppliedRoot = root
    }
    const giFit = resolveImageFitCss(v3.globalImage.fit || vars.bgImageFit)
    const giBlur = vars.bgImageBlur
    const giScale = (v3.globalImage.scale / 100) * (giBlur > 0 ? 1 + Math.min(0.16, giBlur * 0.008) : 1)
    const giTint =
      v3.globalImage.tintOpacity > 0
        ? rgba(resolveZoneColor(v3.globalImage.tintColor, vars.accentColor), v3.globalImage.tintOpacity / 100)
        : 'transparent'
    root.style.setProperty('--custom-bg-image-fit', giFit.size)
    root.style.setProperty('--custom-bg-image-repeat', giFit.repeat)
    root.style.setProperty('--custom-bg-image-pos', `${v3.globalImage.posX}% ${v3.globalImage.posY}%`)
    root.style.setProperty('--custom-bg-image-opacity', imgOpacity.toFixed(3))
    root.style.setProperty('--custom-bg-image-dim', imgDim.toFixed(3))
    root.style.setProperty('--custom-bg-image-filter', giBlur > 0 ? `blur(${giBlur}px)` : 'none')
    root.style.setProperty('--custom-bg-image-scale', giScale > 1.001 ? `scale(${giScale.toFixed(3)})` : 'none')
    root.style.setProperty('--custom-bg-image-tint', giTint)
    root.style.setProperty('--custom-bg-image-base', globalShellBgCss)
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
    root.style.setProperty('--custom-shell-bg', globalShellBgCss)
    root.style.setProperty('--custom-shell-grad', globalShellGradCss)
    root.style.setProperty('--custom-shell-pop-bg', globalPopBgCss)
    root.style.setProperty('--custom-shell-pop-grad', globalPopGradCss)
    root.style.setProperty('--bar-bg', globalShellBgCss)
    root.style.setProperty('--surface', globalShellBgCss)
    root.style.setProperty('--surface-glass', globalShellGradCss)
    root.style.setProperty('--glass-outer-bg', globalShellBgCss)
    root.style.setProperty('--glass-ear-bridge-bg', globalShellBgCss)
  }

  if (effectiveMode !== 'image') {
    lastAppliedBgImageDataUrl = null
    lastAppliedRoot = root
    root.style.removeProperty('--custom-bg-image-url')
    root.style.removeProperty('--custom-bg-image-fit')
    root.style.removeProperty('--custom-bg-image-repeat')
    root.style.removeProperty('--custom-bg-image-pos')
    root.style.removeProperty('--custom-bg-image-opacity')
    root.style.removeProperty('--custom-bg-image-dim')
    root.style.removeProperty('--custom-bg-image-filter')
    root.style.removeProperty('--custom-bg-image-scale')
    root.style.removeProperty('--custom-bg-image-tint')
    root.style.removeProperty('--custom-bg-image-base')
  }

  // 外壳模糊强制 none，仅页内叠层使用 --custom-inner-blur / --glass-backdrop
  root.style.setProperty('--custom-shell-blur', 'none')
  root.style.setProperty('--glass-outer-blur', 'none')
  root.style.setProperty('--custom-inner-blur', innerBlurCss)
  root.style.setProperty('--glass-backdrop', innerBlurCss)
  root.style.setProperty('--glass-blur', `${vars.blur}px`)
  root.style.setProperty('--glass-saturate', `${vars.saturate}%`)

  root.style.setProperty('--page-bg', vars.pageBgColor)
  root.style.setProperty('--stage-1', shiftRgb(vars.pageBgColor, 6))
  root.style.setProperty('--stage-2', shiftRgb(vars.pageBgColor, -5))

  return { globalShellBgCss, globalShellGradCss, globalPopBgCss, globalPopGradCss }
}

/** 1b. 五大分区的独立背景解析与渐变抖动标记。 */
function applyZoneBackdrops(
  root: HTMLElement,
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
    root.style.setProperty(`--z-${zoneId}-bg`, zBg)
    root.style.setProperty(`--z-${zoneId}-grad`, zGrad)
    root.style.setProperty(`--z-${zoneId}-img`, zImg)
    root.style.setProperty(`--z-${zoneId}-img-size`, zFit.size)
    root.style.setProperty(`--z-${zoneId}-img-pos`, zPos)
    root.style.setProperty(`--z-${zoneId}-img-repeat`, zFit.repeat)
    root.style.setProperty(`--z-${zoneId}-img-opacity`, zOpacity)
    root.style.setProperty(`--z-${zoneId}-img-dim`, zDim)
    root.style.setProperty(`--z-${zoneId}-img-filter`, zBlur > 0 ? `blur(${zBlur}px)` : 'none')
    root.style.setProperty(`--z-${zoneId}-img-scale`, zScale > 1.001 ? `scale(${zScale.toFixed(3)})` : 'none')
    root.style.setProperty(`--z-${zoneId}-tint`, zTint)

    // 高级渐变低功耗微动（仅 gradient 分区且命中 flowZones 时生效，收起态默认不流动）
    if (
      activeGrad &&
      zMode === 'gradient' &&
      activeGrad.flow !== 'off' &&
      activeGrad.flowZones.includes(zoneId)
    ) {
      root.dataset[`zoneFlow${zoneCap}`] = activeGrad.flow
      root.style.setProperty(`--z-${zoneId}-flow-dur`, `${activeGrad.flowSeconds}s`)
    } else {
      delete root.dataset[`zoneFlow${zoneCap}`]
      root.style.removeProperty(`--z-${zoneId}-flow-dur`)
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
    root.style.setProperty('--custom-dither-img', ditherUrl ? `url("${ditherUrl}")` : 'none')
  } else {
    delete root.dataset.gradDither
    root.style.removeProperty('--custom-dither-img')
  }
  void resolvedZoneMode
}

/** 1c. 质感叠层（最多 2 层，离屏 Canvas 缓存复用，零 feTurbulence）。 */
function applyTextureLayers(
  root: HTMLElement,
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
      root.style.removeProperty(`--tx-${slot}-img`)
      root.style.removeProperty(`--tx-${slot}-opacity`)
      root.style.removeProperty(`--tx-${slot}-size`)
      root.style.removeProperty(`--tx-${slot}-blend`)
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
      const resolvedTint = resolveZoneColor(layer.tint, vars.textPrimary)
      txUrl = getProceduralTextureUrl(layer.kind, layer.seed, layer.angle, resolvedTint)
    }

    root.style.setProperty(`--tx-${slot}-img`, txUrl ? `url("${txUrl}")` : 'none')
    root.style.setProperty(`--tx-${slot}-opacity`, (layer.intensity / 100).toFixed(3))
    root.style.setProperty(`--tx-${slot}-size`, txSize)
    root.style.setProperty(`--tx-${slot}-blend`, layer.blend)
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

/** 2. 表面层级（卡片 / 内凹槽 / 芯片 / 悬停 / 选中 / 弹层）。 */
function applySurfaceHierarchy(root: HTMLElement, vars: ThemeCustomVars): SurfaceTokens {
  const cardBg = rgba(vars.cardColor, vars.cardOpacity / 100)
  const wellBg = rgba(vars.wellColor, vars.wellOpacity / 100)
  const chipBg = rgba(vars.chipColor, vars.chipOpacity / 100)
  const hoverBg = rgba(vars.hoverColor, vars.hoverOpacity / 100)
  const selectedBg = rgba(vars.selectedColor, vars.selectedOpacity / 100)
  const selectedBorder = rgba(vars.selectedColor, Math.min(0.85, vars.selectedOpacity / 100 + 0.16))
  const popSurfaceBg = rgba(vars.popBgColor, vars.popBgOpacity / 100)

  root.style.setProperty('--custom-card-bg', cardBg)
  root.style.setProperty('--surface-2', cardBg)
  root.style.setProperty('--tile-rest-bg', cardBg)
  root.style.setProperty('--glass-surface-bg', cardBg)
  root.style.setProperty('--glass-bg', cardBg)
  root.style.setProperty('--glass-bg-strong', cardBg)

  root.style.setProperty('--custom-well-bg', wellBg)
  root.style.setProperty('--well-bg', wellBg)

  root.style.setProperty('--custom-chip-bg', chipBg)
  root.style.setProperty('--surface-3', chipBg)
  root.style.setProperty('--tile-surface', chipBg)
  root.style.setProperty('--glass-chip-bg', chipBg)
  root.style.setProperty('--glass-bg-subtle', chipBg)
  root.style.setProperty('--fill-1', rgba(vars.chipColor, Math.min(1, (vars.chipOpacity / 100) * 0.48)))
  root.style.setProperty('--fill-2', chipBg)
  root.style.setProperty('--fill-3', hoverBg)

  root.style.setProperty('--custom-chip-hover-bg', hoverBg)
  root.style.setProperty('--hover', hoverBg)
  root.style.setProperty('--glass-hover-bg', hoverBg)
  root.style.setProperty('--glass-chip-hover-bg', hoverBg)

  root.style.setProperty('--custom-selected-bg', selectedBg)
  root.style.setProperty('--custom-selected-border', selectedBorder)
  root.style.setProperty('--active', selectedBg)
  root.style.setProperty('--glass-selected-bg', selectedBg)
  root.style.setProperty('--glass-selected-border', selectedBorder)

  root.style.setProperty('--pop-bg', popSurfaceBg)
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
function applyBordersAndElevation(root: HTMLElement, vars: ThemeCustomVars, v3: ThemeCustomV3): BorderTokens {
  const elev = v3.elevation
  const borderAlpha = vars.borderOpacity / 100
  const collapsedBorderAlpha = Math.min(0.28, borderAlpha * 0.55)
  const lineAlpha = vars.lineOpacity / 100
  const lineStrongAlpha = vars.lineStrongOpacity / 100
  const highlightAlpha = vars.highlightOpacity / 100
  const shadowAlpha = vars.shadowStrength / 100

  const shellBorder = rgba(vars.borderColor, borderAlpha)
  const collapsedBorder = rgba(vars.borderColor, collapsedBorderAlpha)
  const softLine = rgba(vars.borderColor, lineAlpha)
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

  root.style.setProperty('--shell-bw', `${elev.shellBorderWidth}px`)
  root.style.setProperty('--card-bw', `${elev.cardBorderWidth}px`)
  root.style.setProperty('--card-bs', elev.cardBorderStyle)
  root.style.setProperty('--inner-glow', innerGlowCss)
  root.style.setProperty('--custom-shell-border', shellBorder)
  root.style.setProperty('--custom-shell-border-collapsed', collapsedBorder)
  root.style.setProperty('--pop-border', shellBorder)
  root.style.setProperty('--bar-border', shellBorder)
  root.style.setProperty('--island-rim', shellBorder)
  root.style.setProperty('--glass-outer-border', shellBorder)
  root.style.setProperty('--island-hem-a', rgba(vars.borderColor, Math.min(1, borderAlpha * 0.35)))
  root.style.setProperty('--island-hem-b', rgba(vars.borderColor, Math.min(1, borderAlpha * 0.8)))

  root.style.setProperty('--line', softLine)
  root.style.setProperty('--glass-surface-border', softLine)
  root.style.setProperty('--glass-chip-border', softLine)
  root.style.setProperty('--glass-border', softLine)
  root.style.setProperty('--glass-outline', softLine)

  root.style.setProperty('--line-strong', strongLine)
  root.style.setProperty('--thumb-bg', rgba(vars.borderColor, Math.min(0.85, Math.max(0.08, lineStrongAlpha * 1.1))))

  root.style.setProperty('--custom-shell-highlight', highlight)
  root.style.setProperty('--custom-highlight-color', vars.highlightColor)
  root.style.setProperty('--custom-top-sheen-alpha', topSheenAlpha.toFixed(3))
  root.style.setProperty('--island-top-sheen', highlight)
  root.style.setProperty('--glass-outer-highlight', highlight)
  root.style.setProperty('--card-shadow', cardShadow)
  root.style.setProperty('--glass-surface-shadow', cardShadow)
  root.style.setProperty('--tile-shadow', tileShadow)
  root.style.setProperty('--tile-hover-shadow', tileHoverShadow)
  root.style.setProperty('--glass-selected-shadow', `inset 0 1px 0 ${selectedHighlight}`)
  root.style.setProperty('--seg-thumb-shadow', `inset 0 1px 0 ${selectedHighlight}`)

  root.style.setProperty('--custom-shell-shadow', outerShadow)
  root.style.setProperty('--custom-shell-shadow-collapsed', collapsedShadow)
  root.style.setProperty('--glass-outer-shadow', outerShadow)
  root.style.setProperty('--island-drop-shadow', outerShadow)
  root.style.setProperty('--bar-shadow', outerShadow)
  root.style.setProperty('--pop-shadow', popShadow)

  const sheetActive = elev.sheetInset > 0 && elev.sheetOpacity > 0
  if (sheetActive) {
    root.dataset.sheetActive = '1'
  } else {
    delete root.dataset.sheetActive
  }
  const effectiveSheetInset = sheetActive ? elev.sheetInset : 6
  root.style.setProperty('--sheet-inset', `${elev.sheetInset}px`)
  root.style.setProperty(
    '--sheet-bg',
    sheetActive
      ? rgba(resolveZoneColor(elev.sheetColor, vars.cardColor), elev.sheetOpacity / 100)
      : 'transparent'
  )
  root.style.setProperty('--r-sheet', `max(6px, calc(var(--r-shell) - ${effectiveSheetInset}px))`)
  root.style.setProperty('--sheet-radius', 'var(--r-sheet)')

  return { softLine, strongLine, highlightAlpha, cardHighlight, lineStrongAlpha }
}

interface SemanticTokens {
  accentHover: string
  accentWeak: string
  accentRing: string
  accentText: string
  tintPairs: Array<['sky' | 'teal' | 'violet' | 'cyan', string]>
}

/** 4 & 5. 文字层级、字体栈、文字阴影、强调色与语义色（补齐 sky / teal / violet / cyan）。 */
function applyTypographyAndSemantics(
  root: HTMLElement,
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

  root.style.setProperty('--text', vars.textPrimary)
  root.style.setProperty('--text-2', vars.textSecondary)
  root.style.setProperty('--text-3', vars.textTertiary)
  root.style.setProperty('--glass-text-1', vars.textPrimary)
  root.style.setProperty('--glass-text-2', vars.textSecondary)
  root.style.setProperty('--glass-text-3', vars.textTertiary)
  root.style.setProperty('--font-sans', resolveFontSansStack(typo.fontSans, typo.fontSansCustom))
  root.style.setProperty('--font-mono', resolveFontMonoStack(typo.fontMono))
  root.style.setProperty('--fw-base', String(typo.fontWeightBase))
  root.style.setProperty('--fw-strong', String(typo.fontWeightStrong))
  root.style.setProperty('--tracking', `${(typo.letterSpacing * 0.01).toFixed(3)}em`)
  root.style.setProperty('--font-scale', (typo.fontScale / 100).toFixed(2))
  root.style.setProperty('--text-link', resolveZoneColor(typo.textLink, accentInk))
  root.style.setProperty('--custom-text-shadow', textShadowSet.body)
  root.style.setProperty('--custom-heading-shadow', textShadowSet.heading)
  root.style.setProperty('--custom-metric-shadow', textShadowSet.metric)
  if (textShadowSet.active) {
    root.dataset.textShadowActive = '1'
  } else {
    delete root.dataset.textShadowActive
  }
  root.dataset.tabularNums = typo.numericTabular ? '1' : '0'

  root.style.setProperty('--custom-accent', vars.accentColor)
  root.style.setProperty('--custom-accent-hover', accentHover)
  root.style.setProperty('--custom-accent-weak', accentWeak)
  root.style.setProperty('--custom-accent-ring', accentRing)
  root.style.setProperty('--accent', vars.accentColor)
  root.style.setProperty('--accent-hover', accentHover)
  root.style.setProperty('--accent-ink', accentInk)
  root.style.setProperty('--accent-weak', accentWeak)
  root.style.setProperty('--accent-ring', accentRing)
  root.style.setProperty('--accent-text', accentText)

  root.style.setProperty('--volume-fill', vars.volumeFillColor)
  root.style.setProperty('--volume-progress', vars.volumeFillColor)
  root.style.setProperty('--custom-volume-fill', vars.volumeFillColor)

  root.style.setProperty('--success', vars.successColor)
  root.style.setProperty('--ok', vars.successColor)
  root.style.setProperty('--success-weak', rgba(vars.successColor, 0.16))
  root.style.setProperty('--wechat-brand', vars.successColor)
  root.style.setProperty('--tint-emerald', vars.successColor)
  root.style.setProperty('--tint-emerald-weak', rgba(vars.successColor, 0.16))
  root.style.setProperty('--tint-emerald-border', rgba(vars.successColor, 0.34))

  root.style.setProperty('--warning', vars.warningColor)
  root.style.setProperty('--warning-weak', rgba(vars.warningColor, 0.16))
  root.style.setProperty('--tint-amber', vars.warningColor)
  root.style.setProperty('--tint-amber-weak', rgba(vars.warningColor, 0.16))
  root.style.setProperty('--tint-amber-border', rgba(vars.warningColor, 0.34))

  root.style.setProperty('--danger', vars.dangerColor)
  root.style.setProperty('--danger-weak', rgba(vars.dangerColor, 0.16))
  root.style.setProperty('--danger-text', shiftRgb(vars.dangerColor, 40))
  root.style.setProperty('--danger-solid', `color-mix(in srgb, ${vars.dangerColor} 66%, ${vars.pageBgColor})`)
  root.style.setProperty('--danger-solid-text', '#fef2f2')
  root.style.setProperty('--tint-coral', vars.dangerColor)
  root.style.setProperty('--tint-coral-weak', rgba(vars.dangerColor, 0.16))
  root.style.setProperty('--tint-coral-border', rgba(vars.dangerColor, 0.34))

  const tintPairs: Array<['sky' | 'teal' | 'violet' | 'cyan', string]> = [
    ['sky', resolveZoneColor(v3.semantic.tintSky, DEFAULT_TINT_SEMANTIC_HEX.tintSky)],
    ['teal', resolveZoneColor(v3.semantic.tintTeal, DEFAULT_TINT_SEMANTIC_HEX.tintTeal)],
    ['violet', resolveZoneColor(v3.semantic.tintViolet, DEFAULT_TINT_SEMANTIC_HEX.tintViolet)],
    ['cyan', resolveZoneColor(v3.semantic.tintCyan, DEFAULT_TINT_SEMANTIC_HEX.tintCyan)],
  ]
  for (const [name, hex] of tintPairs) {
    root.style.setProperty(`--tint-${name}`, hex)
    root.style.setProperty(`--tint-${name}-weak`, rgba(hex, 0.16))
    root.style.setProperty(`--tint-${name}-border`, rgba(hex, 0.34))
  }

  return { accentHover, accentWeak, accentRing, accentText, tintPairs }
}

/** 6. 同心圆角几何体系（写入基准变量，由 calc 自动推导派生圆角）。 */
function applyConcentricRadius(root: HTMLElement, vars: ThemeCustomVars, v3: ThemeCustomV3): void {
  const rShell = `${vars.radiusPop}px`
  const rBar = `${vars.radiusBar}px`
  const rCardBase = `${vars.radiusCard}px`
  const btnRadiusBase = v3.buttons.radius === 'auto' ? `${vars.radiusChip}px` : `${v3.buttons.radius}px`

  root.style.setProperty('--r-shell', rShell)
  root.style.setProperty('--r-pop', 'var(--r-shell)')
  root.style.setProperty('--glass-radius-panel', 'var(--r-shell)')
  root.style.setProperty('--desk-expanded-radius', 'var(--r-shell)')
  root.style.setProperty('--custom-r-pop', 'var(--r-shell)')

  root.style.setProperty('--r-bar', rBar)
  root.style.setProperty('--custom-r-bar', rBar)

  root.style.setProperty('--r-card-base', rCardBase)
  root.style.setProperty('--r-card', 'min(var(--r-card-base, 12px), max(6px, calc(var(--r-shell) - 6px)))')
  root.style.setProperty('--r-menu', 'var(--r-card)')
  root.style.setProperty('--glass-radius-card', 'var(--r-card)')
  root.style.setProperty('--custom-r-card', 'var(--r-card)')

  root.style.setProperty('--btn-radius-base', btnRadiusBase)
  root.style.setProperty('--r-control', 'min(var(--btn-radius-base, 8px), max(4px, calc(var(--r-card) - 4px)))')
  root.style.setProperty('--custom-r-control', 'var(--r-control)')

  root.style.setProperty('--r-tile', `min(${vars.radiusTile}px, max(4px, calc(var(--r-card) - 2px)))`)
  root.style.setProperty('--custom-r-tile', 'var(--r-tile)')

  root.style.setProperty('--r-chip', `min(${vars.radiusChip}px, max(4px, calc(var(--r-card) - 4px)))`)
  root.style.setProperty('--glass-radius-chip', 'var(--r-chip)')
  root.style.setProperty('--custom-r-chip', 'var(--r-chip)')

  root.style.setProperty('--r-inner', 'max(4px, calc(var(--r-control) - 2px))')
  root.style.setProperty('--glass-radius-tag', 'var(--r-inner)')
  root.style.setProperty('--r-badge', '4px')
  root.style.setProperty('--r-pill', '9999px')
}

/** 6b. 按钮四类四态与独立阴影。 */
function applyButtonMatrix(
  root: HTMLElement,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  sem: SemanticTokens,
  highlightAlpha: number
): void {
  root.style.setProperty('--btn-bw', `${v3.buttons.borderWidth}px`)
  root.style.setProperty('--btn-radius', 'var(--r-control)')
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
      root.style.setProperty(`--btn-${kind}-${state}-bg`, bgCss)
      root.style.setProperty(`--btn-${kind}-${state}-fg`, fgCss)
      root.style.setProperty(`--btn-${kind}-${state}-bd`, bdCss)
      root.style.setProperty(`--btn-${kind}-${state}-sh`, shCss)
    }
  }
}

/** 6c. 全控件精细定制（焦点环、开关、滑块、分段、输入框、滚动条、选区）。 */
function applyControls(
  root: HTMLElement,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  surface: SurfaceTokens,
  border: BorderTokens,
  sem: SemanticTokens
): void {
  const ctrl = v3.controls
  const focusRingColor =
    ctrl.focusRingColor === 'auto' ? sem.accentRing : rgba(ctrl.focusRingColor, 0.55)
  root.style.setProperty('--focus-ring', focusRingColor)
  root.style.setProperty('--focus-ring-w', `${ctrl.focusRingWidth}px`)
  root.style.setProperty('--focus-ring-offset', `${ctrl.focusRingOffset}px`)
  root.style.setProperty(
    '--glass-focus-ring',
    `0 0 0 ${Math.max(1, ctrl.focusRingWidth).toFixed(1)}px ${focusRingColor}`
  )
  root.style.setProperty(
    '--switch-track-off',
    ctrl.switchTrackOff === 'auto'
      ? rgba(vars.capsuleTrackColor, vars.capsuleTrackOpacity / 100)
      : rgba(
          ctrl.switchTrackOff,
          (ctrl.switchTrackOffOpacity === 'auto' ? 100 : ctrl.switchTrackOffOpacity) / 100
        )
  )
  root.style.setProperty('--switch-track-on', resolveZoneColor(ctrl.switchTrackOn, vars.accentColor))
  root.style.setProperty('--switch-knob-off', resolveZoneColor(ctrl.switchKnobOff, vars.textSecondary))
  root.style.setProperty('--switch-knob-on', resolveZoneColor(ctrl.switchKnobOn, sem.accentText))
  root.style.setProperty(
    '--switch-glow',
    ctrl.switchGlow > 0
      ? `0 0 10px ${rgba(resolveZoneColor(ctrl.switchTrackOn, vars.accentColor), ctrl.switchGlow / 100)}`
      : 'none'
  )
  root.style.setProperty('--slider-track', resolveZoneColor(ctrl.sliderTrack, surface.wellBg))
  root.style.setProperty('--slider-fill', resolveZoneColor(ctrl.sliderFill, vars.volumeFillColor))
  root.style.setProperty('--slider-knob-bg', resolveZoneColor(ctrl.sliderThumbBg, '#e4e4e7'))
  root.style.setProperty('--slider-knob-border', resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor))
  root.style.setProperty(
    '--slider-glow',
    ctrl.sliderGlow > 0
      ? `0 0 8px ${rgba(resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor), ctrl.sliderGlow / 100)}, 0 2px 6px rgba(0, 0, 0, 0.45)`
      : '0 1px 4px rgba(0, 0, 0, 0.35)'
  )
  root.style.setProperty('--seg-track', resolveZoneColor(ctrl.segTrack, surface.wellBg))
  root.style.setProperty('--seg-thumb', resolveZoneColor(ctrl.segThumb, surface.selectedBg))
  root.style.setProperty('--seg-thumb-fg', resolveZoneColor(ctrl.segThumbText, vars.textPrimary))
  root.style.setProperty('--input-bg', resolveZoneColor(ctrl.inputBg, surface.wellBg))
  root.style.setProperty('--input-bd', resolveZoneColor(ctrl.inputBorder, border.softLine))
  root.style.setProperty('--input-bd-focus', resolveZoneColor(ctrl.inputBorderFocus, vars.accentColor))
  root.style.setProperty('--placeholder', resolveZoneColor(ctrl.placeholderColor, vars.textTertiary))
  root.style.setProperty('--caret-color', resolveZoneColor(ctrl.caretColor, vars.accentColor))
  root.style.setProperty('--checkbox-accent', resolveZoneColor(ctrl.checkboxAccent, vars.accentColor))
  root.style.setProperty(
    '--scrollbar-thumb',
    ctrl.scrollbarThumb === 'auto'
      ? rgba(vars.borderColor, Math.min(0.85, Math.max(0.12, border.lineStrongAlpha * 1.2)))
      : rgba(
          ctrl.scrollbarThumb,
          (ctrl.scrollbarThumbOpacity === 'auto' ? 42 : ctrl.scrollbarThumbOpacity) / 100
        )
  )
  root.style.setProperty(
    '--scrollbar-thumb-hover',
    ctrl.scrollbarThumbHover === 'auto'
      ? rgba(vars.borderColor, Math.min(0.95, Math.max(0.24, border.lineStrongAlpha * 1.8)))
      : rgba(
          ctrl.scrollbarThumbHover,
          (ctrl.scrollbarThumbHoverOpacity === 'auto' ? 68 : ctrl.scrollbarThumbHoverOpacity) / 100
        )
  )
  root.style.setProperty('--scrollbar-w', `${ctrl.scrollbarWidth}px`)
  root.style.setProperty(
    '--selection-bg',
    ctrl.selectionBg === 'auto'
      ? sem.accentWeak
      : rgba(ctrl.selectionBg, (ctrl.selectionBgOpacity === 'auto' ? 28 : ctrl.selectionBgOpacity) / 100)
  )
  root.style.setProperty('--selection-fg', resolveZoneColor(ctrl.selectionFg, 'inherit'))
}

/** 6d & 6e. 图标、10 分类强调色与图表色板接管。 */
function applyIconsAndCharts(
  root: HTMLElement,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  surface: SurfaceTokens,
  border: BorderTokens,
  sem: SemanticTokens
): void {
  const icons = v3.icons
  root.style.setProperty('--icon', resolveZoneColor(icons.color, 'currentColor'))
  root.style.setProperty('--icon-active', resolveZoneColor(icons.activeColor, vars.textPrimary))
  root.style.setProperty('--icon-stroke-scale', (icons.strokeScale / 100).toFixed(3))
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
    root.style.setProperty(`--cat-${catId}`, catHex)
    root.style.setProperty(`--cat-${catId}-weak`, rgba(catHex, 0.16))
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
    root.style.setProperty(`--chart-${i + 1}`, colorVal)
  }
  for (let i = 0; i < 5; i++) {
    const rampVal =
      charts.mode === 'accent-ramp'
        ? accentRamp10[i * 2]
        : charts.mode === 'custom'
          ? charts.ramp[i] ?? DEFAULT_GRAPHITE_CHART_RAMP[i]
          : DEFAULT_GRAPHITE_CHART_RAMP[i]
    root.style.setProperty(`--chart-ramp-${i + 1}`, rampVal)
  }
  root.style.setProperty('--chart-track', resolveZoneColor(charts.track, surface.chipBg))
  root.style.setProperty('--chart-grid', resolveZoneColor(charts.grid, border.strongLine))
  root.style.setProperty('--chart-bar', resolveZoneColor(charts.bar, vars.accentColor))
  root.style.setProperty('--chart-bar-dim', resolveZoneColor(charts.barDim, rgba(vars.accentColor, 0.52)))
}

/** 7 & 8. 收起态胶囊微件、交互动效手感与边缘流光标记。 */
function applyCapsuleAndMotion(
  root: HTMLElement,
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  cardHighlight: string
): void {
  const capChipAlpha = vars.capsuleChipOpacity / 100
  const capDropAlpha = vars.capsuleDropOpacity / 100
  root.style.setProperty('--capsule-track', rgba(vars.capsuleTrackColor, vars.capsuleTrackOpacity / 100))
  root.style.setProperty('--capsule-chip-bg', rgba(vars.capsuleChipColor, capChipAlpha))
  root.style.setProperty('--capsule-chip-border', rgba(vars.capsuleChipColor, Math.min(0.85, capChipAlpha + 0.04)))
  root.style.setProperty('--capsule-chip-shadow', `inset 0 1px 0 ${cardHighlight}`)
  root.style.setProperty('--capsule-divider', rgba(vars.capsuleDividerColor, vars.capsuleDividerOpacity / 100))
  root.style.setProperty('--capsule-grip', rgba(vars.capsuleGripColor, vars.capsuleGripOpacity / 100))
  root.style.setProperty('--capsule-sheen', rgba(vars.capsuleSheenColor, vars.capsuleSheenOpacity / 100))
  root.style.setProperty('--capsule-drop-bg', rgba(vars.capsuleDropColor, capDropAlpha))
  root.style.setProperty('--capsule-drop-bg-active', rgba(vars.capsuleDropColor, Math.min(0.85, capDropAlpha + 0.08)))
  root.style.setProperty(
    '--capsule-drop-border',
    rgba(vars.capsuleDropBorderColor, vars.capsuleDropBorderOpacity / 100)
  )

  root.style.setProperty('--dur-fast', `${vars.durFastMs}ms`)
  root.style.setProperty('--dur', `${vars.durMs}ms`)
  root.style.setProperty('--seg-dur', `${vars.segDurMs}ms`)
  root.style.setProperty('--panel-enter-dur', `${vars.panelEnterDurMs}ms`)
  root.style.setProperty('--btn-press-scale', (vars.btnPressScale / 100).toFixed(2))
  root.style.setProperty('--btn-press-transform', `scale(${(vars.btnPressScale / 100).toFixed(2)})`)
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

  const backdrop = applyGlobalBackdrop(root, vars, v3, effectiveMode, globalImageUrl, applyOpacityFloor)
  const missingAssetIds: string[] = []
  applyZoneBackdrops(root, vars, v3, effectiveMode, globalImageUrl, backdrop, applyOpacityFloor, missingAssetIds)
  applyTextureLayers(root, vars, v3, missingAssetIds)

  if (missingAssetIds.length > 0 && typeof window !== 'undefined') {
    const toHydrate = [...new Set(missingAssetIds)].filter((id) => !inFlightAssetIds.has(id))
    if (toHydrate.length > 0) {
      for (const id of toHydrate) inFlightAssetIds.add(id)
      void hydrateThemeAssets(toHydrate)
        .then((loadedAny) => {
          // 重调前先释放本批在途 ID，确保后续若仍缺新资产能正常补水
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

  const surface = applySurfaceHierarchy(root, vars)
  const border = applyBordersAndElevation(root, vars, v3)
  const sem = applyTypographyAndSemantics(root, vars, v3)
  applyConcentricRadius(root, vars, v3)
  applyButtonMatrix(root, vars, v3, sem, border.highlightAlpha)
  applyControls(root, vars, v3, surface, border, sem)
  applyIconsAndCharts(root, vars, v3, surface, border, sem)
  applyCapsuleAndMotion(root, vars, v3, border.cardHighlight)
  syncCustomCssInjection(true, v3.customCss, root.ownerDocument ?? document)

  notifyThemeCustomState(vars, v3)
}
