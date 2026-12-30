/**
 * 1:1 对照参考图打造的 3 套内置「精工凹槽」示范主题预设（纯数据，无 DOM 依赖）：
 * 1) 精工凹槽 · 浅瓷白（Porcelain Light）
 * 2) 精工凹槽 · 深曜灰（Obsidian Dark，零黑蓝调）
 * 3) 精工凹槽 · 日夜双色（单文件内含 variants.light + variants.dark，默认 auto 跟随系统）
 */
import {
  createDefaultThemeCustomV3,
  normalizeThemeCustomV3,
  type ThemeCustomV3,
  type ThemeVariantOverlay,
} from '@/lib/themeCustomV3'
import { DEFAULT_THEME_CUSTOM_VARS } from './presetsData'
import type { ThemeCustomPreset, ThemeCustomVars } from './types'

const FIXED_BUILTIN_UPDATED_AT = 1798515000000

const LIGHT_SHELL_GRAD = 'linear-gradient(180deg, #F5F6F9 0%, #ECEDF2 100%)'
const LIGHT_SHELL_SHADOW =
  'inset 0 1px 0 rgba(255,255,255,0.94), 0 0 0 1px rgba(15,23,42,0.08), 0 18px 42px rgba(15,23,42,0.14), 0 4px 12px rgba(15,23,42,0.06)'
const LIGHT_COLLAPSED_SHADOW =
  'inset 0 1px 0 rgba(255,255,255,0.94), 0 0 0 1px rgba(15,23,42,0.08), 0 8px 20px rgba(15,23,42,0.12)'
const LIGHT_SEG_TRACK_BG = 'linear-gradient(180deg, #DFE2E8 0%, #E8EAEF 100%)'
const LIGHT_SEG_TRACK_SH =
  'inset 0 1.5px 3px rgba(15,23,42,0.12), inset 0 -1px 0 rgba(255,255,255,0.88)'
const LIGHT_SEG_THUMB_BG = 'linear-gradient(180deg, #FFFFFF 0%, #F4F5F8 100%)'
const LIGHT_SEG_THUMB_SH =
  'inset 0 1px 0 #FFFFFF, 0 1px 3px rgba(15,23,42,0.14), 0 0 0 0.5px rgba(15,23,42,0.06)'
const LIGHT_ROW_BG = 'linear-gradient(180deg, #E1E4EA 0%, #E9EBF0 48%, #F0F1F5 100%)'
const LIGHT_ROW_HOVER_BG = 'linear-gradient(180deg, #E6E9EF 0%, #EFF0F4 100%)'
const LIGHT_ROW_ACTIVE_BG =
  'linear-gradient(180deg, rgba(198,236,208,0.68) 0%, rgba(222,244,228,0.74) 55%, rgba(233,247,237,0.82) 100%)'
const LIGHT_ROW_SH =
  'inset 0 1.5px 3px rgba(15,23,42,0.11), inset 0 0 0 1px rgba(15,23,42,0.05), 0 1px 0 rgba(255,255,255,0.92)'
const LIGHT_ROW_ACTIVE_SH =
  'inset 0 1px 2px rgba(46,139,87,0.14), inset 0 0 0 1px rgba(57,181,106,0.28), 0 1px 0 rgba(255,255,255,0.92)'
const LIGHT_PRIMARY_BTN_BG = 'linear-gradient(180deg, #28853E 0%, #217534 55%, #1C662C 100%)'
const LIGHT_PRIMARY_BTN_HOVER = 'linear-gradient(180deg, #2B8A42 0%, #247C38 55%, #1E6D30 100%)'
const LIGHT_PRIMARY_BTN_ACTIVE = 'linear-gradient(180deg, #1E6D30 0%, #195D27 100%)'
const LIGHT_PRIMARY_BTN_SH =
  'inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(0,0,0,0.20), 0 2px 6px rgba(33,117,52,0.34), 0 1px 1px rgba(15,23,42,0.08)'
const LIGHT_SECONDARY_BTN_BG = 'linear-gradient(180deg, #FFFFFF 0%, #F1F2F6 100%)'
const LIGHT_SECONDARY_BTN_HOVER = 'linear-gradient(180deg, #FFFFFF 0%, #F6F7FA 100%)'
const LIGHT_SECONDARY_BTN_ACTIVE = 'linear-gradient(180deg, #E8EAF0 0%, #F1F2F6 100%)'
const LIGHT_SECONDARY_BTN_SH =
  'inset 0 1px 0 rgba(255,255,255,0.98), inset 0 -1px 0 rgba(15,23,42,0.06), 0 1px 2px rgba(15,23,42,0.08)'
const LIGHT_SECONDARY_BTN_PRESSED_SH =
  'inset 0 1.5px 2.5px rgba(15,23,42,0.12), inset 0 -1px 0 rgba(255,255,255,0.75)'
const LIGHT_BADGE_SOFT_SH =
  'inset 0 1px 0 rgba(255,255,255,0.85), 0 1px 2px rgba(15,23,42,0.07)'
const LIGHT_CARD_SH =
  'inset 0 1px 0 rgba(255,255,255,0.94), 0 1px 3px rgba(15,23,42,0.07), 0 0 0 1px rgba(15,23,42,0.05)'

const DARK_SHELL_GRAD = 'linear-gradient(180deg, #25272C 0%, #1E2025 100%)'
const DARK_SHELL_SHADOW =
  'inset 0 1px 0 rgba(255,255,255,0.09), 0 0 0 1px rgba(255,255,255,0.08), 0 22px 48px rgba(0,0,0,0.58), 0 6px 14px rgba(0,0,0,0.36)'
const DARK_COLLAPSED_SHADOW =
  'inset 0 1px 0 rgba(255,255,255,0.09), 0 0 0 1px rgba(255,255,255,0.09), 0 10px 26px rgba(0,0,0,0.48)'
const DARK_SEG_TRACK_BG = 'linear-gradient(180deg, #131519 0%, #191B20 100%)'
const DARK_SEG_TRACK_SH =
  'inset 0 1.5px 3.5px rgba(0,0,0,0.52), inset 0 -1px 0 rgba(255,255,255,0.06)'
const DARK_SEG_THUMB_BG = 'linear-gradient(180deg, #353841 0%, #282B32 100%)'
const DARK_SEG_THUMB_SH =
  'inset 0 1px 0 rgba(255,255,255,0.16), 0 1.5px 3px rgba(0,0,0,0.42), 0 0 0 0.5px rgba(255,255,255,0.08)'
const DARK_ROW_BG = 'linear-gradient(180deg, #15171B 0%, #1B1E24 52%, #20232A 100%)'
const DARK_ROW_HOVER_BG = 'linear-gradient(180deg, #191C22 0%, #23262E 100%)'
const DARK_ROW_ACTIVE_BG =
  'linear-gradient(180deg, rgba(24,52,37,0.92) 0%, rgba(28,60,42,0.88) 100%)'
const DARK_ROW_SH =
  'inset 0 1.5px 3.5px rgba(0,0,0,0.48), inset 0 0 0 1px rgba(255,255,255,0.04), 0 1px 0 rgba(255,255,255,0.08)'
const DARK_ROW_ACTIVE_SH =
  'inset 0 1.5px 3px rgba(0,0,0,0.34), inset 0 0 0 1px rgba(68,188,96,0.34), 0 1px 0 rgba(255,255,255,0.08)'
const DARK_SECONDARY_BTN_BG = 'linear-gradient(180deg, #33363F 0%, #262930 100%)'
const DARK_SECONDARY_BTN_HOVER = 'linear-gradient(180deg, #3C404A 0%, #2D3139 100%)'
const DARK_SECONDARY_BTN_ACTIVE = 'linear-gradient(180deg, #1D2026 0%, #262930 100%)'
const DARK_SECONDARY_BTN_SH =
  'inset 0 1px 0 rgba(255,255,255,0.14), inset 0 -1px 0 rgba(0,0,0,0.35), 0 2px 4px rgba(0,0,0,0.36)'
const DARK_SECONDARY_BTN_PRESSED_SH =
  'inset 0 1.5px 3px rgba(0,0,0,0.5), inset 0 -1px 0 rgba(255,255,255,0.05)'
const DARK_BADGE_SOFT_SH =
  'inset 0 1px 0 rgba(255,255,255,0.10), 0 1px 2px rgba(0,0,0,0.36)'
const DARK_CARD_SH =
  'inset 0 1px 0 rgba(255,255,255,0.08), 0 2px 6px rgba(0,0,0,0.34), 0 0 0 1px rgba(255,255,255,0.06)'

function buildPorcelainLightVars(): ThemeCustomVars {
  return {
    ...DEFAULT_THEME_CUSTOM_VARS,
    enabled: true,
    bgMode: 'gradient',
    bgColor: '#F2F3F7',
    bgOpacity: 99,
    blur: 0,
    saturate: 100,
    pageBgColor: '#ECEEF3',
    cardColor: '#FFFFFF',
    cardOpacity: 98,
    wellColor: '#E3E5EB',
    wellOpacity: 100,
    chipColor: '#F6F7FA',
    chipOpacity: 100,
    hoverColor: '#E8EAF0',
    hoverOpacity: 100,
    selectedColor: '#FFFFFF',
    selectedOpacity: 100,
    popBgColor: '#F5F6F9',
    popBgOpacity: 99,
    borderColor: '#0F172A',
    borderOpacity: 9,
    lineOpacity: 8,
    lineStrongOpacity: 14,
    highlightColor: '#FFFFFF',
    highlightOpacity: 92,
    shadowStrength: 28,
    textPrimary: '#1C1E24',
    textSecondary: '#5E6472',
    textTertiary: '#5C6474',
    accentColor: '#37A851',
    successColor: '#39B56A',
    warningColor: '#E89238',
    dangerColor: '#B83B3B',
    volumeFillColor: '#44BC60',
    radiusPop: 24,
    radiusBar: 18,
    radiusCard: 14,
    radiusTile: 12,
    radiusChip: 10,
    capsuleTrackColor: '#0F172A',
    capsuleTrackOpacity: 11,
    capsuleChipColor: '#FFFFFF',
    capsuleChipOpacity: 86,
    capsuleDividerColor: '#0F172A',
    capsuleDividerOpacity: 12,
    capsuleGripColor: '#0F172A',
    capsuleGripOpacity: 22,
    capsuleSheenColor: '#FFFFFF',
    capsuleSheenOpacity: 80,
    capsuleDropColor: '#44BC60',
    capsuleDropOpacity: 8,
    capsuleDropBorderColor: '#44BC60',
    capsuleDropBorderOpacity: 36,
    gradientStart: '#F5F6F9',
    gradientUseMid: false,
    gradientMid: '#F0F1F5',
    gradientEnd: '#ECEDF2',
    gradientAngle: 180,
    gradientOpacity: 99,
    bgImageDataUrl: '',
    durFastMs: 110,
    durMs: 180,
    segDurMs: 240,
    panelEnterDurMs: 140,
    btnPressScale: 97,
  }
}

function buildPorcelainLightV3(): ThemeCustomV3 {
  const v3 = createDefaultThemeCustomV3()
  v3.baseTemplate = 'graphite'
  v3.tone = 'light'
  v3.variantMode = 'single'
  v3.glass.allowSeeThrough = false
  v3.glass.opacityFloor = 96
  v3.globalGradient.enabled = true
  v3.globalGradient.type = 'linear'
  v3.globalGradient.angle = 180
  v3.globalGradient.stops = [
    { color: '#F5F6F9', alpha: 100, pos: 0 },
    { color: '#ECEDF2', alpha: 100, pos: 100 },
  ]
  v3.radius.lockConcentric = false
  v3.radius.shell = 24
  v3.radius.bar = 18
  v3.radius.card = 14
  v3.radius.tile = 12
  v3.radius.button = 11
  v3.radius.input = 11
  v3.radius.select = 10
  v3.radius.menu = 14
  v3.radius.chip = 999
  v3.radius.badge = 999
  v3.radius.segmented = 12
  v3.typography.headingColor = '#1C1E24'
  v3.typography.textOnAccent = '#FFFFFF'
  v3.typography.badgeBg = '#FCEAEA'
  v3.typography.badgeColor = '#B83B3B'
  v3.typography.inputTextColor = '#1C1E24'
  v3.typography.tabColor = '#5E6472'
  v3.typography.tabHoverColor = '#1C1E24'
  v3.typography.tabActiveColor = '#1C1E24'
  v3.typography.tabIndicatorColor = '#37A851'
  v3.elevation.shellBorderWidth = 1
  v3.elevation.shellBorderStyle = 'solid'
  v3.elevation.cardBorderWidth = 1
  v3.elevation.cardBorderStyle = 'solid'
  v3.elevation.shellShadowCss = LIGHT_SHELL_SHADOW
  v3.elevation.collapsedShadowCss = LIGHT_COLLAPSED_SHADOW
  v3.elevation.cardShadowCss = LIGHT_CARD_SH
  v3.elevation.cardHoverShadowCss =
    'inset 0 1px 0 rgba(255,255,255,0.98), 0 4px 10px rgba(15,23,42,0.10), 0 0 0 1px rgba(15,23,42,0.06)'
  v3.elevation.popShadowCss = LIGHT_SHELL_SHADOW
  v3.elevation.wellShadowCss = LIGHT_SEG_TRACK_SH
  v3.surfaces.cardBg = 'linear-gradient(180deg, #FFFFFF 0%, #F6F7FA 100%)'
  v3.surfaces.cardHoverBg = 'linear-gradient(180deg, #FFFFFF 0%, #F2F3F7 100%)'
  v3.surfaces.wellBg = LIGHT_SEG_TRACK_BG
  v3.surfaces.islandTopbarBg = 'auto'
  v3.surfaces.islandTopbarBorder = 'rgba(15,23,42,0.07)'
  v3.surfaces.settingsSidebarBg = '#EAECF1'
  v3.surfaces.settingsHeaderBg = 'rgba(245,246,249,0.92)'
  v3.surfaces.settingsHeaderBorder = 'rgba(15,23,42,0.08)'
  v3.surfaces.topbarSlotBg = 'transparent'
  v3.surfaces.topbarSlotHoverBg = 'rgba(15,23,42,0.05)'
  v3.surfaces.topbarSlotActiveBg = LIGHT_SEG_THUMB_BG
  v3.surfaces.topbarSlotActiveShadow = LIGHT_SEG_THUMB_SH
  v3.controls.segTrack = LIGHT_SEG_TRACK_BG
  v3.controls.segTrackShadow = LIGHT_SEG_TRACK_SH
  v3.controls.segThumb = LIGHT_SEG_THUMB_BG
  v3.controls.segThumbShadow = LIGHT_SEG_THUMB_SH
  v3.controls.segThumbText = '#1C1E24'
  v3.controls.inputBg = 'linear-gradient(180deg, #E2E5EB 0%, #ECEEF3 100%)'
  v3.controls.inputFocusBg = 'linear-gradient(180deg, #FFFFFF 0%, #F7F8FB 100%)'
  v3.controls.inputShadow =
    'inset 0 1.5px 3px rgba(15,23,42,0.10), inset 0 -1px 0 rgba(255,255,255,0.88)'
  v3.controls.inputFocusShadow =
    '0 0 0 2px rgba(55,168,81,0.22), inset 0 1px 0 rgba(255,255,255,0.95)'
  v3.controls.inputBorder = 'rgba(15,23,42,0.08)'
  v3.controls.inputBorderFocus = '#37A851'
  v3.controls.placeholderColor = '#5C6474'
  v3.controls.switchTrackOff = '#B8BECB'
  v3.controls.switchTrackOn = '#44BC60'
  v3.controls.switchKnobOff = '#FFFFFF'
  v3.controls.switchKnobOn = '#FFFFFF'
  v3.controls.sliderTrack = '#DFE2E8'
  v3.controls.sliderFill = '#44BC60'
  v3.controls.sliderThumbBg = '#FFFFFF'
  v3.controls.sliderThumbBorder = 'rgba(15,23,42,0.12)'
  v3.controls.select.bg = LIGHT_SECONDARY_BTN_BG
  v3.controls.select.hoverBg = LIGHT_SECONDARY_BTN_HOVER
  v3.controls.select.fg = '#1C1E24'
  v3.controls.select.border = 'rgba(15,23,42,0.09)'
  v3.controls.select.shadow = LIGHT_SECONDARY_BTN_SH
  v3.controls.select.menuBg = '#F7F8FA'
  v3.controls.select.menuBorder = 'rgba(15,23,42,0.09)'
  v3.controls.select.menuShadow = LIGHT_SHELL_SHADOW
  v3.buttons.borderWidth = 1
  v3.buttons.radius = 11
  v3.buttons.activeBg = LIGHT_PRIMARY_BTN_BG
  v3.buttons.activeFg = '#FFFFFF'
  v3.buttons.activeBorder = 'rgba(26,102,46,0.55)'
  v3.buttons.activeShadow = LIGHT_PRIMARY_BTN_SH
  v3.buttons.kinds.primary.rest = {
    bg: LIGHT_PRIMARY_BTN_BG,
    bgOpacity: 'auto',
    fg: '#FFFFFF',
    border: 'rgba(26,102,46,0.55)',
    borderOpacity: 'auto',
    shadow: { preset: 'custom', x: 0, y: 2, blur: 6, spread: 0, color: '#217534', opacity: 34, inset: false, css: LIGHT_PRIMARY_BTN_SH },
    textShadow: '0 1px 0 rgba(0,0,0,0.18)',
  }
  v3.buttons.kinds.primary.hover = {
    ...v3.buttons.kinds.primary.rest,
    bg: LIGHT_PRIMARY_BTN_HOVER,
  }
  v3.buttons.kinds.primary.active = {
    ...v3.buttons.kinds.primary.rest,
    bg: LIGHT_PRIMARY_BTN_ACTIVE,
    shadow: { preset: 'custom', x: 0, y: 1, blur: 2, spread: 0, color: '#14532D', opacity: 26, inset: true, css: 'inset 0 1.5px 3px rgba(0,0,0,0.22)' },
  }
  v3.buttons.kinds.secondary.rest = {
    bg: LIGHT_SECONDARY_BTN_BG,
    bgOpacity: 'auto',
    fg: '#1C1E24',
    border: 'rgba(15,23,42,0.09)',
    borderOpacity: 'auto',
    shadow: { preset: 'custom', x: 0, y: 1, blur: 2, spread: 0, color: '#0F172A', opacity: 8, inset: false, css: LIGHT_SECONDARY_BTN_SH },
    textShadow: 'none',
  }
  v3.buttons.kinds.secondary.hover = {
    ...v3.buttons.kinds.secondary.rest,
    bg: LIGHT_SECONDARY_BTN_HOVER,
  }
  v3.buttons.kinds.secondary.active = {
    ...v3.buttons.kinds.secondary.rest,
    bg: LIGHT_SECONDARY_BTN_ACTIVE,
    shadow: { preset: 'custom', x: 0, y: 1, blur: 2, spread: 0, color: '#0F172A', opacity: 12, inset: true, css: LIGHT_SECONDARY_BTN_PRESSED_SH },
  }
  v3.listRow = {
    surfaceMode: 'concave',
    bg: LIGHT_ROW_BG,
    hoverBg: LIGHT_ROW_HOVER_BG,
    activeBg: LIGHT_ROW_ACTIVE_BG,
    border: 'rgba(15,23,42,0.04)',
    hoverBorder: 'rgba(15,23,42,0.07)',
    activeBorder: 'rgba(57,181,106,0.32)',
    borderWidth: 1,
    radius: 13,
    shadow: LIGHT_ROW_SH,
    hoverShadow: LIGHT_ROW_SH,
    activeShadow: LIGHT_ROW_ACTIVE_SH,
    accentBar: {
      mode: 'semantic',
      width: 3,
      heightPct: 62,
      radius: 99,
      insetX: 6,
      color: '#5B9DF9',
      activeColor: '#39B56A',
    },
  }
  v3.badges = {
    default: {
      bg: 'linear-gradient(180deg, #FFFFFF 0%, #F1F2F6 100%)',
      fg: '#5E6472',
      border: 'rgba(15,23,42,0.08)',
      shadow: LIGHT_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    active: {
      bg: LIGHT_PRIMARY_BTN_BG,
      fg: '#FFFFFF',
      border: 'rgba(26,102,46,0.45)',
      shadow: LIGHT_PRIMARY_BTN_SH,
      textShadow: '0 1px 0 rgba(0,0,0,0.16)',
    },
    success: {
      bg: 'linear-gradient(180deg, #E2F6E8 0%, #CEF0D8 100%)',
      fg: '#217A3D',
      border: 'rgba(57,181,106,0.28)',
      shadow: LIGHT_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    warning: {
      bg: 'linear-gradient(180deg, #FEF3E2 0%, #FCE6C4 100%)',
      fg: '#A15C12',
      border: 'rgba(232,146,56,0.3)',
      shadow: LIGHT_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    danger: {
      bg: 'linear-gradient(180deg, #FCEAEA 0%, #F7DADA 100%)',
      fg: '#B83B3B',
      border: 'rgba(184,59,59,0.22)',
      shadow: LIGHT_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    neutral: {
      bg: 'linear-gradient(180deg, #FFFFFF 0%, #ECEEF3 100%)',
      fg: '#5E6472',
      border: 'rgba(15,23,42,0.07)',
      shadow: LIGHT_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    roundBtn: {
      bg: LIGHT_SECONDARY_BTN_BG,
      hoverBg: LIGHT_SECONDARY_BTN_HOVER,
      activeBg: LIGHT_SECONDARY_BTN_ACTIVE,
      fg: '#1C1E24',
      border: 'rgba(15,23,42,0.09)',
      shadow: LIGHT_SECONDARY_BTN_SH,
      hoverShadow: LIGHT_SECONDARY_BTN_SH,
      activeShadow: LIGHT_SECONDARY_BTN_PRESSED_SH,
      size: 'auto',
    },
    radius: 999,
    borderWidth: 1,
    paddingX: 7,
    paddingY: 2,
    fontSize: 10,
    fontWeight: 600,
  }
  v3.layout.panelPaddingX = 16
  v3.layout.listRowGap = 8
  v3.layout.listRowPaddingX = 12
  v3.layout.listRowPaddingY = 8
  v3.semantic = {
    tintSky: '#5B9DF9',
    tintTeal: '#2EA99D',
    tintViolet: '#9A5CF6',
    tintCyan: '#4FA7F5',
  }
  return normalizeThemeCustomV3(v3)
}

function buildObsidianDarkVars(): ThemeCustomVars {
  return {
    ...DEFAULT_THEME_CUSTOM_VARS,
    enabled: true,
    bgMode: 'gradient',
    bgColor: '#222429',
    bgOpacity: 99,
    blur: 0,
    saturate: 100,
    pageBgColor: '#191B20',
    cardColor: '#2B2E35',
    cardOpacity: 98,
    wellColor: '#17191E',
    wellOpacity: 100,
    chipColor: '#2E3139',
    chipOpacity: 100,
    hoverColor: '#363A44',
    hoverOpacity: 100,
    selectedColor: '#33363F',
    selectedOpacity: 100,
    popBgColor: '#25272C',
    popBgOpacity: 99,
    borderColor: '#FFFFFF',
    borderOpacity: 9,
    lineOpacity: 7,
    lineStrongOpacity: 14,
    highlightColor: '#FFFFFF',
    highlightOpacity: 12,
    shadowStrength: 58,
    textPrimary: '#F0F2F6',
    textSecondary: '#9DA3B0',
    textTertiary: '#888F9E',
    accentColor: '#44BC60',
    successColor: '#44BC60',
    warningColor: '#E89B42',
    dangerColor: '#E8928E',
    volumeFillColor: '#44BC60',
    radiusPop: 24,
    radiusBar: 18,
    radiusCard: 14,
    radiusTile: 12,
    radiusChip: 10,
    capsuleTrackColor: '#000000',
    capsuleTrackOpacity: 36,
    capsuleChipColor: '#FFFFFF',
    capsuleChipOpacity: 8,
    capsuleDividerColor: '#FFFFFF',
    capsuleDividerOpacity: 12,
    capsuleGripColor: '#FFFFFF',
    capsuleGripOpacity: 24,
    capsuleSheenColor: '#FFFFFF',
    capsuleSheenOpacity: 14,
    capsuleDropColor: '#44BC60',
    capsuleDropOpacity: 10,
    capsuleDropBorderColor: '#44BC60',
    capsuleDropBorderOpacity: 44,
    gradientStart: '#25272C',
    gradientUseMid: false,
    gradientMid: '#212328',
    gradientEnd: '#1E2025',
    gradientAngle: 180,
    gradientOpacity: 99,
    bgImageDataUrl: '',
    durFastMs: 110,
    durMs: 180,
    segDurMs: 240,
    panelEnterDurMs: 140,
    btnPressScale: 97,
  }
}

function buildObsidianDarkV3(): ThemeCustomV3 {
  const v3 = createDefaultThemeCustomV3()
  v3.baseTemplate = 'graphite'
  v3.tone = 'dark'
  v3.variantMode = 'single'
  v3.glass.allowSeeThrough = false
  v3.glass.opacityFloor = 96
  v3.globalGradient.enabled = true
  v3.globalGradient.type = 'linear'
  v3.globalGradient.angle = 180
  v3.globalGradient.stops = [
    { color: '#25272C', alpha: 100, pos: 0 },
    { color: '#1E2025', alpha: 100, pos: 100 },
  ]
  v3.radius.lockConcentric = false
  v3.radius.shell = 24
  v3.radius.bar = 18
  v3.radius.card = 14
  v3.radius.tile = 12
  v3.radius.button = 11
  v3.radius.input = 11
  v3.radius.select = 10
  v3.radius.menu = 14
  v3.radius.chip = 999
  v3.radius.badge = 999
  v3.radius.segmented = 12
  v3.typography.headingColor = '#F0F2F6'
  v3.typography.textOnAccent = '#FFFFFF'
  v3.typography.badgeBg = 'rgba(130,52,52,0.34)'
  v3.typography.badgeColor = '#E8928E'
  v3.typography.inputTextColor = '#F0F2F6'
  v3.typography.tabColor = '#9DA3B0'
  v3.typography.tabHoverColor = '#F0F2F6'
  v3.typography.tabActiveColor = '#F0F2F6'
  v3.typography.tabIndicatorColor = '#44BC60'
  v3.elevation.shellBorderWidth = 1
  v3.elevation.shellBorderStyle = 'solid'
  v3.elevation.cardBorderWidth = 1
  v3.elevation.cardBorderStyle = 'solid'
  v3.elevation.shellShadowCss = DARK_SHELL_SHADOW
  v3.elevation.collapsedShadowCss = DARK_COLLAPSED_SHADOW
  v3.elevation.cardShadowCss = DARK_CARD_SH
  v3.elevation.cardHoverShadowCss =
    'inset 0 1px 0 rgba(255,255,255,0.12), 0 4px 12px rgba(0,0,0,0.44), 0 0 0 1px rgba(255,255,255,0.08)'
  v3.elevation.popShadowCss = DARK_SHELL_SHADOW
  v3.elevation.wellShadowCss = DARK_SEG_TRACK_SH
  v3.surfaces.cardBg = 'linear-gradient(180deg, #2D3038 0%, #24262D 100%)'
  v3.surfaces.cardHoverBg = 'linear-gradient(180deg, #343842 0%, #292C34 100%)'
  v3.surfaces.wellBg = DARK_SEG_TRACK_BG
  v3.surfaces.islandTopbarBg = 'auto'
  v3.surfaces.islandTopbarBorder = 'rgba(255,255,255,0.07)'
  v3.surfaces.settingsSidebarBg = '#1B1D22'
  v3.surfaces.settingsHeaderBg = 'rgba(37,39,44,0.92)'
  v3.surfaces.settingsHeaderBorder = 'rgba(255,255,255,0.07)'
  v3.surfaces.topbarSlotBg = 'transparent'
  v3.surfaces.topbarSlotHoverBg = 'rgba(255,255,255,0.06)'
  v3.surfaces.topbarSlotActiveBg = DARK_SEG_THUMB_BG
  v3.surfaces.topbarSlotActiveShadow = DARK_SEG_THUMB_SH
  v3.controls.segTrack = DARK_SEG_TRACK_BG
  v3.controls.segTrackShadow = DARK_SEG_TRACK_SH
  v3.controls.segThumb = DARK_SEG_THUMB_BG
  v3.controls.segThumbShadow = DARK_SEG_THUMB_SH
  v3.controls.segThumbText = '#F0F2F6'
  v3.controls.inputBg = 'linear-gradient(180deg, #131519 0%, #191B20 100%)'
  v3.controls.inputFocusBg = 'linear-gradient(180deg, #1B1E24 0%, #22252C 100%)'
  v3.controls.inputShadow =
    'inset 0 1.5px 3.5px rgba(0,0,0,0.48), inset 0 -1px 0 rgba(255,255,255,0.06)'
  v3.controls.inputFocusShadow =
    '0 0 0 2px rgba(68,188,96,0.28), inset 0 1px 0 rgba(255,255,255,0.08)'
  v3.controls.inputBorder = 'rgba(255,255,255,0.08)'
  v3.controls.inputBorderFocus = '#44BC60'
  v3.controls.placeholderColor = '#888F9E'
  v3.controls.switchTrackOff = '#3C424D'
  v3.controls.switchTrackOn = '#44BC60'
  v3.controls.switchKnobOff = '#8F96A4'
  v3.controls.switchKnobOn = '#FFFFFF'
  v3.controls.sliderTrack = '#14161A'
  v3.controls.sliderFill = '#44BC60'
  v3.controls.sliderThumbBg = '#E9ECF2'
  v3.controls.sliderThumbBorder = 'rgba(255,255,255,0.22)'
  v3.controls.select.bg = DARK_SECONDARY_BTN_BG
  v3.controls.select.hoverBg = DARK_SECONDARY_BTN_HOVER
  v3.controls.select.fg = '#F0F2F6'
  v3.controls.select.border = 'rgba(255,255,255,0.09)'
  v3.controls.select.shadow = DARK_SECONDARY_BTN_SH
  v3.controls.select.menuBg = '#25272C'
  v3.controls.select.menuBorder = 'rgba(255,255,255,0.10)'
  v3.controls.select.menuShadow = DARK_SHELL_SHADOW
  v3.buttons.borderWidth = 1
  v3.buttons.radius = 11
  v3.buttons.activeBg = LIGHT_PRIMARY_BTN_BG
  v3.buttons.activeFg = '#FFFFFF'
  v3.buttons.activeBorder = 'rgba(42,136,64,0.55)'
  v3.buttons.activeShadow = LIGHT_PRIMARY_BTN_SH
  v3.buttons.kinds.primary.rest = {
    bg: LIGHT_PRIMARY_BTN_BG,
    bgOpacity: 'auto',
    fg: '#FFFFFF',
    border: 'rgba(42,136,64,0.55)',
    borderOpacity: 'auto',
    shadow: { preset: 'custom', x: 0, y: 2, blur: 8, spread: 0, color: '#217534', opacity: 38, inset: false, css: LIGHT_PRIMARY_BTN_SH },
    textShadow: '0 1px 0 rgba(0,0,0,0.28)',
  }
  v3.buttons.kinds.primary.hover = {
    ...v3.buttons.kinds.primary.rest,
    bg: LIGHT_PRIMARY_BTN_HOVER,
  }
  v3.buttons.kinds.primary.active = {
    ...v3.buttons.kinds.primary.rest,
    bg: LIGHT_PRIMARY_BTN_ACTIVE,
    shadow: { preset: 'custom', x: 0, y: 1, blur: 3, spread: 0, color: '#000000', opacity: 36, inset: true, css: 'inset 0 1.5px 3px rgba(0,0,0,0.34)' },
  }
  v3.buttons.kinds.secondary.rest = {
    bg: DARK_SECONDARY_BTN_BG,
    bgOpacity: 'auto',
    fg: '#F0F2F6',
    border: 'rgba(255,255,255,0.09)',
    borderOpacity: 'auto',
    shadow: { preset: 'custom', x: 0, y: 2, blur: 4, spread: 0, color: '#000000', opacity: 36, inset: false, css: DARK_SECONDARY_BTN_SH },
    textShadow: 'none',
  }
  v3.buttons.kinds.secondary.hover = {
    ...v3.buttons.kinds.secondary.rest,
    bg: DARK_SECONDARY_BTN_HOVER,
  }
  v3.buttons.kinds.secondary.active = {
    ...v3.buttons.kinds.secondary.rest,
    bg: DARK_SECONDARY_BTN_ACTIVE,
    shadow: { preset: 'custom', x: 0, y: 1, blur: 3, spread: 0, color: '#000000', opacity: 50, inset: true, css: DARK_SECONDARY_BTN_PRESSED_SH },
  }
  v3.listRow = {
    surfaceMode: 'concave',
    bg: DARK_ROW_BG,
    hoverBg: DARK_ROW_HOVER_BG,
    activeBg: DARK_ROW_ACTIVE_BG,
    border: 'rgba(255,255,255,0.04)',
    hoverBorder: 'rgba(255,255,255,0.08)',
    activeBorder: 'rgba(68,188,96,0.36)',
    borderWidth: 1,
    radius: 13,
    shadow: DARK_ROW_SH,
    hoverShadow: DARK_ROW_SH,
    activeShadow: DARK_ROW_ACTIVE_SH,
    accentBar: {
      mode: 'semantic',
      width: 3,
      heightPct: 62,
      radius: 99,
      insetX: 6,
      color: '#5B9DF9',
      activeColor: '#44BC60',
    },
  }
  v3.badges = {
    default: {
      bg: 'linear-gradient(180deg, #32353E 0%, #262930 100%)',
      fg: '#9DA3B0',
      border: 'rgba(255,255,255,0.08)',
      shadow: DARK_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    active: {
      bg: LIGHT_PRIMARY_BTN_BG,
      fg: '#FFFFFF',
      border: 'rgba(42,136,64,0.50)',
      shadow: LIGHT_PRIMARY_BTN_SH,
      textShadow: '0 1px 0 rgba(0,0,0,0.22)',
    },
    success: {
      bg: 'linear-gradient(180deg, rgba(35,79,52,0.88) 0%, rgba(26,61,40,0.92) 100%)',
      fg: '#6CE085',
      border: 'rgba(68,188,96,0.34)',
      shadow: DARK_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    warning: {
      bg: 'linear-gradient(180deg, rgba(96,65,24,0.82) 0%, rgba(74,49,17,0.88) 100%)',
      fg: '#F4B860',
      border: 'rgba(232,155,66,0.34)',
      shadow: DARK_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    danger: {
      bg: 'linear-gradient(180deg, rgba(102,42,42,0.82) 0%, rgba(78,30,30,0.88) 100%)',
      fg: '#E8928E',
      border: 'rgba(232,146,142,0.3)',
      shadow: DARK_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    neutral: {
      bg: 'linear-gradient(180deg, #30333C 0%, #24272E 100%)',
      fg: '#9DA3B0',
      border: 'rgba(255,255,255,0.08)',
      shadow: DARK_BADGE_SOFT_SH,
      textShadow: 'none',
    },
    roundBtn: {
      bg: DARK_SECONDARY_BTN_BG,
      hoverBg: DARK_SECONDARY_BTN_HOVER,
      activeBg: DARK_SECONDARY_BTN_ACTIVE,
      fg: '#F0F2F6',
      border: 'rgba(255,255,255,0.09)',
      shadow: DARK_SECONDARY_BTN_SH,
      hoverShadow: DARK_SECONDARY_BTN_SH,
      activeShadow: DARK_SECONDARY_BTN_PRESSED_SH,
      size: 'auto',
    },
    radius: 999,
    borderWidth: 1,
    paddingX: 7,
    paddingY: 2,
    fontSize: 10,
    fontWeight: 600,
  }
  v3.layout.panelPaddingX = 16
  v3.layout.listRowGap = 8
  v3.layout.listRowPaddingX = 12
  v3.layout.listRowPaddingY = 8
  v3.semantic = {
    tintSky: '#5B9DF9',
    tintTeal: '#2EA99D',
    tintViolet: '#9A5CF6',
    tintCyan: '#4FA7F5',
  }
  return normalizeThemeCustomV3(v3)
}

function buildDualV3(): ThemeCustomV3 {
  const lightVars = buildPorcelainLightVars()
  const lightV3 = buildPorcelainLightV3()
  const darkVars = buildObsidianDarkVars()
  const darkV3 = buildObsidianDarkV3()

  const lightOverlay: ThemeVariantOverlay = {
    tone: 'light',
    params: { ...lightVars },
    v3: {
      tone: 'light',
      glass: lightV3.glass,
      globalGradient: lightV3.globalGradient,
      typography: lightV3.typography,
      elevation: lightV3.elevation,
      surfaces: lightV3.surfaces,
      controls: lightV3.controls,
      buttons: lightV3.buttons,
      listRow: lightV3.listRow,
      badges: lightV3.badges,
      layout: lightV3.layout,
      semantic: lightV3.semantic,
    },
  }
  const darkOverlay: ThemeVariantOverlay = {
    tone: 'dark',
    params: { ...darkVars },
    v3: {
      tone: 'dark',
      glass: darkV3.glass,
      globalGradient: darkV3.globalGradient,
      typography: darkV3.typography,
      elevation: darkV3.elevation,
      surfaces: darkV3.surfaces,
      controls: darkV3.controls,
      buttons: darkV3.buttons,
      listRow: darkV3.listRow,
      badges: darkV3.badges,
      layout: darkV3.layout,
      semantic: darkV3.semantic,
    },
  }

  return normalizeThemeCustomV3({
    ...darkV3,
    variantMode: 'auto',
    variants: {
      light: lightOverlay,
      dark: darkOverlay,
    },
  })
}

export const BUILTIN_THEME_PRESETS: readonly ThemeCustomPreset[] = [
  {
    id: 'builtin-tactile-dual',
    name: '精工凹槽 · 日夜双色',
    vars: buildObsidianDarkVars(),
    v3: buildDualV3(),
    updatedAt: FIXED_BUILTIN_UPDATED_AT,
    source: 'builtin',
    badgeLabel: '日夜双色',
    swatches: ['#F5F6F9', '#25272C', '#E1E4EA', '#44BC60'],
  },
  {
    id: 'builtin-tactile-porcelain-light',
    name: '精工凹槽 · 浅瓷白',
    vars: buildPorcelainLightVars(),
    v3: buildPorcelainLightV3(),
    updatedAt: FIXED_BUILTIN_UPDATED_AT,
    source: 'builtin',
    badgeLabel: '精工凹槽',
    swatches: ['#F5F6F9', '#E1E4EA', '#FFFFFF', '#37A851'],
  },
  {
    id: 'builtin-tactile-obsidian-dark',
    name: '精工凹槽 · 深曜灰',
    vars: buildObsidianDarkVars(),
    v3: buildObsidianDarkV3(),
    updatedAt: FIXED_BUILTIN_UPDATED_AT,
    source: 'builtin',
    badgeLabel: '精工凹槽',
    swatches: ['#25272C', '#15171B', '#33363F', '#44BC60'],
  },
] as const

export function isBuiltinThemePresetId(id: string | null | undefined): boolean {
  return Boolean(id && BUILTIN_THEME_PRESETS.some((p) => p.id === id))
}
