/**
 * 自定义主题 Schema v3 扩展数据模型、归一化校验与 CSS 派生纯函数。
 *
 * 设计原则：
 * - 100% 保留 v2 的 69 项平铺 ThemeCustomVars 不动；
 * - 所有新增维度默认 'auto' 或中性关闭态，旧 v2 预设升格至 v3 时除 P0 护栏外视觉零突变；
 * - 所有自定义字符串（字体、色值、资产 ID）严格白名单校验，零 CSS 注入风险。
 */
import { isValidThemeAssetId } from './themeAssets'

export type ThemeZoneId = 'collapsed' | 'expanded' | 'settings' | 'popover' | 'windows'
export type ThemeZoneSource = 'inherit' | 'solid' | 'gradient' | 'image'
export type ThemeZoneImageFit = 'cover' | 'contain' | 'tile' | 'stretch'
export type ThemeGradientType = 'linear' | 'radial' | 'conic' | 'mesh'
export type ThemeGradientShape = 'circle' | 'ellipse'
export type ThemeGradientFlow = 'off' | 'drift' | 'breathe'

export type ThemeTextureKind =
  | 'none'
  | 'grain'
  | 'paper'
  | 'brushed'
  | 'wood'
  | 'stone'
  | 'image'

export type ThemeTextureBlend =
  | 'normal'
  | 'overlay'
  | 'soft-light'
  | 'multiply'
  | 'screen'
  | 'luminosity'

export interface ThemeTextureLayerV3 {
  kind: ThemeTextureKind
  assetId: string
  seed: number
  intensity: number
  scale: number
  angle: number
  blend: ThemeTextureBlend
  tint: string
  zones: ThemeZoneId[]
}

export interface ThemeMeshPoint {
  color: string
  alpha: number
  x: number
  y: number
  r: number
}

export interface ThemeGradientStop {
  color: string
  alpha: number
  pos: number
}

export interface ThemeGradientSpec {
  enabled: boolean
  type: ThemeGradientType
  angle: number
  cx: number
  cy: number
  shape: ThemeGradientShape
  stops: ThemeGradientStop[]
  meshPoints: ThemeMeshPoint[]
  flow: ThemeGradientFlow
  flowSeconds: number
  flowZones: ThemeZoneId[]
  dither: boolean
}

export type ThemeEdgeLightDotType = 'Rings' | 'Lattice' | 'Waves' | 'Arms'
export type ThemeEdgeLightTrigger = 'hover' | 'always'

export interface ThemeEdgeLightV3 {
  enabled: boolean
  stain: string
  hueA: string
  hueB: string
  bright: string
  intensity: number
  reach: number
  flow: number
  guard: number
  hueW: number
  dotType: ThemeEdgeLightDotType
  trigger: ThemeEdgeLightTrigger
  settingsWindow: boolean
}

export interface ThemeEffectsV3 {
  edgeLight: ThemeEdgeLightV3
}

export interface ThemeZoneSpec {
  source: ThemeZoneSource
  color: string
  opacity: number | 'auto'
  gradient: ThemeGradientSpec
  assetId: string
  fit: ThemeZoneImageFit
  posX: number
  posY: number
  scale: number
  imageOpacity: number | 'auto'
  dim: number | 'auto'
  imageBlur: number | 'auto'
  tintColor: string
  tintOpacity: number
}

export type ThemeButtonKind = 'primary' | 'secondary' | 'ghost' | 'danger' | 'verb' | 'icon'
export type ThemeButtonState = 'rest' | 'hover' | 'active' | 'disabled'
export type ThemeButtonShadowPreset =
  | 'auto'
  | 'none'
  | 'soft'
  | 'lifted'
  | 'inset'
  | 'neon'
  | 'custom'

export type ThemeBorderStyle = 'solid' | 'dashed' | 'dotted' | 'double' | 'none'

export interface ThemeBorderSpec {
  color: string
  width: number | 'auto'
  style: ThemeBorderStyle | 'auto'
}

export interface ThemeBordersV3 {
  shell: ThemeBorderSpec
  card: ThemeBorderSpec
  input: ThemeBorderSpec
  select: ThemeBorderSpec
  menu: ThemeBorderSpec
  segmented: ThemeBorderSpec
}

export interface ThemeRadiusV3 {
  lockConcentric: boolean
  shell: number | 'auto'
  bar: number | 'auto'
  card: number | 'auto'
  tile: number | 'auto'
  button: number | 'auto'
  input: number | 'auto'
  select: number | 'auto'
  menu: number | 'auto'
  chip: number | 'auto'
  badge: number | 'auto'
  checkbox: number | 'auto'
  segmented: number | 'auto'
  scrollbar: number | 'auto'
}

export interface ThemeSurfacesV3 {
  islandTopbarBg: string
  islandTopbarBorder: string
  settingsSidebarBg: string
  settingsHeaderBg: string
  settingsHeaderBorder: string
  clipboardPopupBg: string
  altTabBg: string
  stickyBg: string
  previewBg: string
  cardBg: string
  cardHoverBg: string
  wellBg: string
  topbarSlotBg: string
  topbarSlotHoverBg: string
  topbarSlotActiveBg: string
  topbarSlotShadow: string
  topbarSlotActiveShadow: string
}

export interface ThemeButtonShadowSpec {
  preset: ThemeButtonShadowPreset
  x: number
  y: number
  blur: number
  spread: number
  color: string
  opacity: number
  inset?: boolean
  css?: string
}

export type ThemeButtonTextShadowSpec = 'auto' | 'none' | ThemeTextShadowLayer | string

export interface ThemeButtonStateSpec {
  bg: string
  bgOpacity: number | 'auto'
  fg: string
  border: string
  borderOpacity: number | 'auto'
  shadow: ThemeButtonShadowSpec
  textShadow: ThemeButtonTextShadowSpec
}

export interface ThemeButtonsConfig {
  borderWidth: number
  radius: number | 'auto'
  activeBg: string
  activeFg: string
  activeBorder: string
  activeShadow: string
  specularColor: string
  holdFillColor: string
  holdFillFg: string
  kinds: Record<ThemeButtonKind, Record<ThemeButtonState, ThemeButtonStateSpec>>
}

export type ThemeTextShadowPreset = 'none' | 'legible' | 'emboss' | 'glow' | 'custom'

export interface ThemeTextShadowLayer {
  x: number
  y: number
  blur: number
  color: string
  opacity: number
}

export interface ThemeTextShadowConfig {
  preset: ThemeTextShadowPreset
  body: ThemeTextShadowLayer
  headingSync: boolean
  heading: ThemeTextShadowLayer
  metricSync: boolean
  metric: ThemeTextShadowLayer
}

export type ThemeFontSansId =
  | 'system'
  | 'segoe'
  | 'noto-sans'
  | 'inter'
  | 'noto-serif'
  | 'custom'

export type ThemeFontMonoId = 'cascadia' | 'jetbrains' | 'consolas' | 'sarasa'

export interface ThemeTypographyV3 {
  fontSans: ThemeFontSansId
  fontSansCustom: string
  fontMono: ThemeFontMonoId
  fontWeightBase: number
  fontWeightStrong: number
  letterSpacing: number
  fontScale: number
  numericTabular: boolean
  textOnAccent: string
  textLink: string
  headingColor: string
  tabColor: string
  tabHoverColor: string
  tabActiveColor: string
  tabIndicatorColor: string
  tabIndicatorHeight: number | 'auto'
  badgeBg: string
  badgeColor: string
  inputTextColor: string
  textShadow: ThemeTextShadowConfig
}

export interface ThemeShadowLayer {
  enabled: boolean
  x: number
  y: number
  blur: number
  spread: number
  color: string
  opacity: number
  inset?: boolean
}

export interface ThemeElevationV3 {
  shellBorderWidth: number
  shellBorderStyle: ThemeBorderStyle
  cardBorderWidth: number
  cardBorderStyle: ThemeBorderStyle
  shellShadowCustom: boolean
  shellShadowLayers: ThemeShadowLayer[]
  cardShadowCustom: boolean
  cardShadowLayers: ThemeShadowLayer[]
  popShadowCustom: boolean
  popShadowLayers: ThemeShadowLayer[]
  shellShadowCss: string
  collapsedShadowCss: string
  cardShadowCss: string
  cardHoverShadowCss: string
  popShadowCss: string
  wellShadowCss: string
  tileShadowStrength: number | 'auto'
  innerGlowColor: string
  innerGlowSize: number
  innerGlowOpacity: number
  topSheenOpacity: number | 'auto'
  sheetInset: number
  sheetColor: string
  sheetOpacity: number
}

export interface ThemeGlassV3 {
  allowSeeThrough: boolean
  opacityFloor: number
  innerBlur: number | 'auto'
}

export interface ThemeSelectControlV3 {
  bg: string
  hoverBg: string
  openBg: string
  fg: string
  textShadow: ThemeButtonTextShadowSpec
  border: string
  openBorder: string
  borderWidth: number | 'auto'
  borderStyle: ThemeBorderStyle | 'auto'
  radius: number | 'auto'
  shadow: string
  chevronColor: string
  menuBg: string
  menuBorder: string
  menuBorderWidth: number | 'auto'
  menuBorderStyle: ThemeBorderStyle | 'auto'
  menuRadius: number | 'auto'
  menuShadow: string
  optionHoverBg: string
  optionHoverBorder: string
  optionHoverRadius: number | 'auto'
  optionSelectedBg: string
  optionSelectedFg: string
  optionSelectedRing: string
  optionCheckColor: string
}

export interface ThemeControlsV3 {
  switchTrackOff: string
  switchTrackOffOpacity: number | 'auto'
  switchTrackOn: string
  switchKnobOff: string
  switchKnobOn: string
  switchGlow: number
  sliderTrack: string
  sliderFill: string
  sliderThumbBg: string
  sliderThumbBorder: string
  sliderGlow: number
  segTrack: string
  segThumb: string
  segThumbText: string
  segTrackShadow: string
  segThumbShadow: string
  inputBg: string
  inputFocusBg: string
  inputShadow: string
  inputFocusShadow: string
  inputBorder: string
  inputBorderFocus: string
  placeholderColor: string
  caretColor: string
  checkboxAccent: string
  scrollbarThumb: string
  scrollbarThumbOpacity: number | 'auto'
  scrollbarThumbHover: string
  scrollbarThumbHoverOpacity: number | 'auto'
  scrollbarWidth: number
  focusRingColor: string
  focusRingWidth: number
  focusRingOffset: number
  selectionBg: string
  selectionBgOpacity: number | 'auto'
  selectionFg: string
  select: ThemeSelectControlV3
}

export interface ThemeSemanticV3 {
  tintSky: string
  tintTeal: string
  tintViolet: string
  tintCyan: string
}

export type ThemeCategoryId =
  | 'apps'
  | 'notifications'
  | 'clipboard'
  | 'translation'
  | 'audio'
  | 'console'
  | 'routing'
  | 'sticky'
  | 'expenses'

export interface ThemeIconsV3 {
  color: string
  activeColor: string
  strokeScale: number
  categoryAccentScope: 'off' | 'icon' | 'icon+selected'
  categoryAccents: Record<ThemeCategoryId, string>
}

export interface ThemeChartsV3 {
  mode: 'semantic' | 'accent-ramp' | 'custom'
  colors: string[]
  ramp: string[]
  track: string
  grid: string
  bar: string
  barDim: string
}

export interface ThemeGlobalImageV3 {
  fit: ThemeZoneImageFit
  posX: number
  posY: number
  scale: number
  tintColor: string
  tintOpacity: number
}

export interface ThemeCustomCssSnippet {
  id: string
  name: string
  enabled: boolean
  css: string
}

export interface ThemeCustomCssConfig {
  enabled: boolean
  css: string
  snippets: ThemeCustomCssSnippet[]
}

export const MAX_CUSTOM_CSS_CHARS = 100_000
export const MAX_CUSTOM_CSS_SNIPPETS = 24
export const MAX_CUSTOM_CSS_TOTAL_CHARS = 160_000

export type ThemeRowSurfaceMode = 'flat' | 'concave' | 'convex'
export type ThemeRowAccentBarMode = 'off' | 'solid' | 'active' | 'semantic'

export interface ThemeRowAccentBarV3 {
  mode: ThemeRowAccentBarMode
  width: number
  heightPct: number
  radius: number
  insetX: number
  color: string
  activeColor: string
}

export interface ThemeListRowV3 {
  surfaceMode: ThemeRowSurfaceMode
  bg: string
  hoverBg: string
  activeBg: string
  border: string
  hoverBorder: string
  activeBorder: string
  borderWidth: number | 'auto'
  radius: number | 'auto'
  shadow: string
  hoverShadow: string
  activeShadow: string
  accentBar: ThemeRowAccentBarV3
}

export interface ThemeBadgeToneV3 {
  bg: string
  fg: string
  border: string
  shadow: string
  textShadow: string
}

export interface ThemeRoundBtnV3 {
  bg: string
  hoverBg: string
  activeBg: string
  fg: string
  border: string
  shadow: string
  hoverShadow: string
  activeShadow: string
  size: number | 'auto'
}

export interface ThemeBadgesV3 {
  default: ThemeBadgeToneV3
  active: ThemeBadgeToneV3
  success: ThemeBadgeToneV3
  warning: ThemeBadgeToneV3
  danger: ThemeBadgeToneV3
  neutral: ThemeBadgeToneV3
  roundBtn: ThemeRoundBtnV3
  radius: number | 'auto'
  borderWidth: number | 'auto'
  paddingX: number | 'auto'
  paddingY: number | 'auto'
  fontSize: number | 'auto'
  fontWeight: number | 'auto'
}

export type ThemeTopbarAlign = 'auto' | 'space-between' | 'center' | 'flex-start' | 'space-evenly'
export type ThemeCollapsedAlign = 'auto' | 'space-evenly' | 'space-between' | 'center'

export interface ThemeLayoutV3 {
  /* 收起态胶囊内部排版（整体宽高由软件「显示缩放」统一管控） */
  collapsedAlign: ThemeCollapsedAlign
  collapsedGap: number | 'auto'
  collapsedPaddingX: number | 'auto'
  /* 顶栏图标坞 */
  topbarHeight: number | 'auto'
  topbarPaddingX: number | 'auto'
  topbarPaddingY: number | 'auto'
  topbarIconSize: number | 'auto'
  topbarGap: number | 'auto'
  topbarAlign: ThemeTopbarAlign
  topbarSlotRadius: number | 'auto'
  /* 独立副窗几何 */
  settingsSidebarWidth: number | 'auto'
  settingsContentMaxWidth: number | 'auto'
  clipboardPopupPadding: number | 'auto'
  clipboardPopupRadius: number | 'auto'
  alttabCardWidth: number | 'auto'
  alttabCardHeight: number | 'auto'
  alttabColumns: number | 'auto'
  alttabGap: number | 'auto'
  stickyPadding: number | 'auto'
  pinPadding: number | 'auto'
  /* 容器与区块间距 */
  panelPaddingX: number | 'auto'
  panelPaddingY: number | 'auto'
  sectionGap: number | 'auto'
  headingGap: number | 'auto'
  cardPaddingX: number | 'auto'
  cardPaddingY: number | 'auto'
  cardGap: number | 'auto'
  listRowGap: number | 'auto'
  listRowPaddingX: number | 'auto'
  listRowPaddingY: number | 'auto'
  listRowMinHeight: number | 'auto'
  listRowColumnGap: number | 'auto'
  /* 网格布局 */
  gridColumns: number | 'auto'
  gridMinItemWidth: number | 'auto'
  gridGap: number | 'auto'
  /* 控件尺寸 */
  btnHeightSm: number | 'auto'
  btnHeightMd: number | 'auto'
  btnHeightLg: number | 'auto'
  btnPaddingXSm: number | 'auto'
  btnPaddingXMd: number | 'auto'
  btnPaddingXLg: number | 'auto'
  btnIconSize: number | 'auto'
  btnIconGap: number | 'auto'
  inputHeight: number | 'auto'
  inputPaddingX: number | 'auto'
  selectHeight: number | 'auto'
  selectMenuPadding: number | 'auto'
  selectOptionHeight: number | 'auto'
  segHeight: number | 'auto'
  segPadding: number | 'auto'
  segThumbRadius: number | 'auto'
  segThumbPaddingX: number | 'auto'
  /* 细粒度字阶 */
  fontSizeTitle: number | 'auto'
  fontSizeSubtitle: number | 'auto'
  fontSizeBody: number | 'auto'
  fontSizeMeta: number | 'auto'
  fontSizeMono: number | 'auto'
  lineHeightBase: number | 'auto'
}

export interface ThemeMotionV3 {
  durationScale: number
  easeInteractive: string
  easeSpring: string
  pressScale: number | 'auto'
  staggerMs: number | 'auto'
}

export type ThemeVariantMode = 'single' | 'light' | 'dark' | 'auto'

export interface ThemeVariantOverlay {
  tone?: 'light' | 'dark'
  params?: Record<string, unknown>
  v3?: Record<string, unknown>
  customCss?: Partial<ThemeCustomCssConfig> | string
}

export interface ThemeVariantsV3 {
  light?: ThemeVariantOverlay
  dark?: ThemeVariantOverlay
}

export interface ThemeCustomV3 {
  baseTemplate: 'graphite' | 'acrylic'
  tone: 'dark' | 'light'
  variantMode: ThemeVariantMode
  variants?: ThemeVariantsV3
  backdropAssetId: string
  globalGradient: ThemeGradientSpec
  globalImage: ThemeGlobalImageV3
  textures: ThemeTextureLayerV3[]
  zones: Record<ThemeZoneId, ThemeZoneSpec>
  buttons: ThemeButtonsConfig
  typography: ThemeTypographyV3
  elevation: ThemeElevationV3
  radius: ThemeRadiusV3
  borders: ThemeBordersV3
  surfaces: ThemeSurfacesV3
  listRow: ThemeListRowV3
  badges: ThemeBadgesV3
  layout: ThemeLayoutV3
  motion: ThemeMotionV3
  glass: ThemeGlassV3
  controls: ThemeControlsV3
  semantic: ThemeSemanticV3
  icons: ThemeIconsV3
  charts: ThemeChartsV3
  effects: ThemeEffectsV3
  customCss: ThemeCustomCssConfig
}

export const THEME_ZONE_IDS: readonly ThemeZoneId[] = [
  'collapsed',
  'expanded',
  'settings',
  'popover',
  'windows',
] as const

export const THEME_ZONE_LABELS: Record<ThemeZoneId, string> = {
  collapsed: '收起态胶囊',
  expanded: '展开面板',
  settings: '设置窗口',
  popover: '弹层菜单',
  windows: '独立窗口',
}

export const THEME_BUTTON_KINDS: readonly ThemeButtonKind[] = [
  'primary',
  'secondary',
  'ghost',
  'danger',
  'verb',
  'icon',
] as const

export const THEME_BUTTON_KIND_LABELS: Record<ThemeButtonKind, string> = {
  primary: '主按钮',
  secondary: '次按钮',
  ghost: '幽灵/图标',
  danger: '危险按钮',
  verb: '动词轻按钮',
  icon: '纯图标按钮',
}

export const THEME_BUTTON_STATES: readonly ThemeButtonState[] = [
  'rest',
  'hover',
  'active',
  'disabled',
] as const

export const THEME_BUTTON_STATE_LABELS: Record<ThemeButtonState, string> = {
  rest: '静止',
  hover: '悬停',
  active: '按下',
  disabled: '禁用',
}

export const THEME_CATEGORY_IDS: readonly ThemeCategoryId[] = [
  'apps',
  'notifications',
  'clipboard',
  'translation',
  'audio',
  'console',
  'routing',
  'sticky',
  'expenses',
] as const

export const THEME_CATEGORY_META: Record<
  ThemeCategoryId,
  { label: string; dataPage: string; ariaLabel: string }
> = {
  apps: { label: '应用', dataPage: 'applications', ariaLabel: '应用' },
  notifications: { label: '通知', dataPage: 'notifications', ariaLabel: '通知' },
  clipboard: { label: '剪贴板', dataPage: 'clipboard', ariaLabel: '剪贴板' },
  translation: { label: '翻译', dataPage: 'translation', ariaLabel: '翻译' },
  audio: { label: '音频', dataPage: 'audio', ariaLabel: '音频' },
  console: { label: '控制台', dataPage: 'pack', ariaLabel: '控制台' },
  routing: { label: '分流', dataPage: 'routing', ariaLabel: '分流' },
  sticky: { label: '便签', dataPage: 'sticky', ariaLabel: '便签' },
  expenses: { label: '消费', dataPage: 'expenses', ariaLabel: '消费' },
}

export const FONT_SANS_OPTIONS: ReadonlyArray<{
  id: ThemeFontSansId
  label: string
  stack: string
}> = [
  {
    id: 'system',
    label: '系统默认',
    stack:
      '"Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", system-ui, sans-serif',
  },
  {
    id: 'segoe',
    label: 'Segoe UI',
    stack: "'Segoe UI Variable Text', 'Segoe UI', 'Microsoft YaHei UI', system-ui, sans-serif",
  },
  {
    id: 'noto-sans',
    label: 'Noto Sans SC',
    stack: "'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif",
  },
  {
    id: 'inter',
    label: 'Inter',
    stack: "'Inter', 'Noto Sans SC', 'Segoe UI', system-ui, sans-serif",
  },
  {
    id: 'noto-serif',
    label: '思源宋体',
    stack: "'Noto Serif SC', 'Source Han Serif SC', 'SimSun', serif",
  },
  {
    id: 'custom',
    label: '自定义字体',
    stack:
      '"Segoe UI Variable Text", "Segoe UI", "Noto Sans SC", "Microsoft YaHei UI", system-ui, sans-serif',
  },
] as const

export const FONT_MONO_OPTIONS: ReadonlyArray<{
  id: ThemeFontMonoId
  label: string
  stack: string
}> = [
  {
    id: 'cascadia',
    label: 'Cascadia Mono',
    stack: "'Cascadia Mono', 'Consolas', 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace",
  },
  {
    id: 'jetbrains',
    label: 'JetBrains Mono',
    stack: "'JetBrains Mono', 'Cascadia Mono', 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace",
  },
  {
    id: 'consolas',
    label: 'Consolas',
    stack: "'Consolas', 'Courier New', 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace",
  },
  {
    id: 'sarasa',
    label: 'Sarasa Mono',
    stack: "'Sarasa Mono SC', 'Cascadia Mono', 'Noto Sans SC', 'Microsoft YaHei UI', ui-monospace, monospace",
  },
] as const

export const DEFAULT_TINT_SEMANTIC_HEX = {
  tintSky: '#38bdf8',
  tintTeal: '#2dd4bf',
  tintViolet: '#a78bfa',
  tintCyan: '#22d3ee',
} as const

export const DEFAULT_GRAPHITE_CHART_RAMP = [
  '#e4e4e7',
  '#a1a1aa',
  '#71717a',
  '#52525b',
  '#3f3f46',
] as const

export const DEFAULT_EXPENSE_CHART_COLORS = [
  '#fbbf24',
  '#2dd4bf',
  '#fb7185',
  '#a78bfa',
  '#34d399',
  '#d4d4d8',
  '#22d3ee',
  '#a1a1aa',
  '#71717a',
  '#52525b',
] as const

const DEFAULT_MESH_ANCHORS: ReadonlyArray<readonly [number, number]> = [
  [18, 16],
  [82, 22],
  [28, 86],
  [80, 78],
]

export function createDefaultMeshPoints(): ThemeMeshPoint[] {
  return [
    { color: '#2b2624', alpha: 92, x: 18, y: 16, r: 68 },
    { color: '#242228', alpha: 90, x: 82, y: 22, r: 68 },
    { color: '#1b1a1f', alpha: 94, x: 28, y: 86, r: 68 },
  ]
}

export function createDefaultTextureLayer(seed = 1024): ThemeTextureLayerV3 {
  return {
    kind: 'none',
    assetId: '',
    seed,
    intensity: 0,
    scale: 100,
    angle: 0,
    blend: 'soft-light',
    tint: 'auto',
    zones: ['collapsed', 'expanded'],
  }
}

export function createDefaultEdgeLightV3(): ThemeEdgeLightV3 {
  // 暖雅 Halo 中性暖色默认方案，避免黑蓝调；默认 trigger='hover' 保持低功耗
  return {
    enabled: false,
    stain: '#47160a',
    hueA: '#ff963c',
    hueB: '#ff4f8f',
    bright: '#ffe178',
    intensity: 75,
    reach: 150,
    flow: 100,
    guard: 55,
    hueW: 60,
    dotType: 'Rings',
    trigger: 'hover',
    settingsWindow: false,
  }
}

export function createDefaultGradientSpec(): ThemeGradientSpec {
  return {
    enabled: false,
    type: 'linear',
    angle: 145,
    cx: 50,
    cy: 0,
    shape: 'ellipse',
    stops: [
      { color: '#232329', alpha: 96, pos: 0 },
      { color: '#19191d', alpha: 96, pos: 50 },
      { color: '#111115', alpha: 96, pos: 100 },
    ],
    meshPoints: createDefaultMeshPoints(),
    flow: 'off',
    flowSeconds: 18,
    flowZones: ['expanded'],
    dither: true,
  }
}

export function createDefaultZoneSpec(): ThemeZoneSpec {
  return {
    source: 'inherit',
    color: 'auto',
    opacity: 'auto',
    gradient: createDefaultGradientSpec(),
    assetId: '',
    fit: 'cover',
    posX: 50,
    posY: 50,
    scale: 100,
    imageOpacity: 'auto',
    dim: 'auto',
    imageBlur: 'auto',
    tintColor: 'auto',
    tintOpacity: 0,
  }
}

export function createDefaultButtonShadowSpec(): ThemeButtonShadowSpec {
  return {
    preset: 'auto',
    x: 0,
    y: 2,
    blur: 8,
    spread: 0,
    color: '#000000',
    opacity: 32,
    inset: false,
  }
}

export function createDefaultBorderSpec(): ThemeBorderSpec {
  return { color: 'auto', width: 'auto', style: 'auto' }
}

export function createDefaultBordersV3(): ThemeBordersV3 {
  return {
    shell: createDefaultBorderSpec(),
    card: createDefaultBorderSpec(),
    input: createDefaultBorderSpec(),
    select: createDefaultBorderSpec(),
    menu: createDefaultBorderSpec(),
    segmented: createDefaultBorderSpec(),
  }
}

export function createDefaultRadiusV3(): ThemeRadiusV3 {
  return {
    lockConcentric: false,
    shell: 'auto',
    bar: 'auto',
    card: 'auto',
    tile: 'auto',
    button: 'auto',
    input: 'auto',
    select: 'auto',
    menu: 'auto',
    chip: 'auto',
    badge: 'auto',
    checkbox: 'auto',
    segmented: 'auto',
    scrollbar: 'auto',
  }
}

export function createDefaultSurfacesV3(): ThemeSurfacesV3 {
  return {
    islandTopbarBg: 'auto',
    islandTopbarBorder: 'auto',
    settingsSidebarBg: 'auto',
    settingsHeaderBg: 'auto',
    settingsHeaderBorder: 'auto',
    clipboardPopupBg: 'auto',
    altTabBg: 'auto',
    stickyBg: 'auto',
    previewBg: 'auto',
    cardBg: 'auto',
    cardHoverBg: 'auto',
    wellBg: 'auto',
    topbarSlotBg: 'auto',
    topbarSlotHoverBg: 'auto',
    topbarSlotActiveBg: 'auto',
    topbarSlotShadow: 'auto',
    topbarSlotActiveShadow: 'auto',
  }
}

export function createDefaultListRowV3(): ThemeListRowV3 {
  return {
    surfaceMode: 'flat',
    bg: 'auto',
    hoverBg: 'auto',
    activeBg: 'auto',
    border: 'auto',
    hoverBorder: 'auto',
    activeBorder: 'auto',
    borderWidth: 'auto',
    radius: 'auto',
    shadow: 'auto',
    hoverShadow: 'auto',
    activeShadow: 'auto',
    accentBar: {
      mode: 'off',
      width: 3,
      heightPct: 64,
      radius: 999,
      insetX: 6,
      color: 'auto',
      activeColor: 'auto',
    },
  }
}

function createDefaultBadgeToneV3(): ThemeBadgeToneV3 {
  return {
    bg: 'auto',
    fg: 'auto',
    border: 'auto',
    shadow: 'auto',
    textShadow: 'auto',
  }
}

export function createDefaultBadgesV3(): ThemeBadgesV3 {
  return {
    default: createDefaultBadgeToneV3(),
    active: createDefaultBadgeToneV3(),
    success: createDefaultBadgeToneV3(),
    warning: createDefaultBadgeToneV3(),
    danger: createDefaultBadgeToneV3(),
    neutral: createDefaultBadgeToneV3(),
    roundBtn: {
      bg: 'auto',
      hoverBg: 'auto',
      activeBg: 'auto',
      fg: 'auto',
      border: 'auto',
      shadow: 'auto',
      hoverShadow: 'auto',
      activeShadow: 'auto',
      size: 'auto',
    },
    radius: 'auto',
    borderWidth: 'auto',
    paddingX: 'auto',
    paddingY: 'auto',
    fontSize: 'auto',
    fontWeight: 'auto',
  }
}

export function createDefaultLayoutV3(): ThemeLayoutV3 {
  return {
    collapsedAlign: 'auto',
    collapsedGap: 'auto',
    collapsedPaddingX: 'auto',
    topbarHeight: 'auto',
    topbarPaddingX: 'auto',
    topbarPaddingY: 'auto',
    topbarIconSize: 'auto',
    topbarGap: 'auto',
    topbarAlign: 'auto',
    topbarSlotRadius: 'auto',
    settingsSidebarWidth: 'auto',
    settingsContentMaxWidth: 'auto',
    clipboardPopupPadding: 'auto',
    clipboardPopupRadius: 'auto',
    alttabCardWidth: 'auto',
    alttabCardHeight: 'auto',
    alttabColumns: 'auto',
    alttabGap: 'auto',
    stickyPadding: 'auto',
    pinPadding: 'auto',
    panelPaddingX: 'auto',
    panelPaddingY: 'auto',
    sectionGap: 'auto',
    headingGap: 'auto',
    cardPaddingX: 'auto',
    cardPaddingY: 'auto',
    cardGap: 'auto',
    listRowGap: 'auto',
    listRowPaddingX: 'auto',
    listRowPaddingY: 'auto',
    listRowMinHeight: 'auto',
    listRowColumnGap: 'auto',
    gridColumns: 'auto',
    gridMinItemWidth: 'auto',
    gridGap: 'auto',
    btnHeightSm: 'auto',
    btnHeightMd: 'auto',
    btnHeightLg: 'auto',
    btnPaddingXSm: 'auto',
    btnPaddingXMd: 'auto',
    btnPaddingXLg: 'auto',
    btnIconSize: 'auto',
    btnIconGap: 'auto',
    inputHeight: 'auto',
    inputPaddingX: 'auto',
    selectHeight: 'auto',
    selectMenuPadding: 'auto',
    selectOptionHeight: 'auto',
    segHeight: 'auto',
    segPadding: 'auto',
    segThumbRadius: 'auto',
    segThumbPaddingX: 'auto',
    fontSizeTitle: 'auto',
    fontSizeSubtitle: 'auto',
    fontSizeBody: 'auto',
    fontSizeMeta: 'auto',
    fontSizeMono: 'auto',
    lineHeightBase: 'auto',
  }
}

export function createDefaultMotionV3(): ThemeMotionV3 {
  return {
    durationScale: 1,
    easeInteractive: 'auto',
    easeSpring: 'auto',
    pressScale: 'auto',
    staggerMs: 'auto',
  }
}

export function createDefaultSelectControlV3(): ThemeSelectControlV3 {
  return {
    bg: 'auto',
    hoverBg: 'auto',
    openBg: 'auto',
    fg: 'auto',
    textShadow: 'auto',
    border: 'auto',
    openBorder: 'auto',
    borderWidth: 'auto',
    borderStyle: 'auto',
    radius: 'auto',
    shadow: 'auto',
    chevronColor: 'auto',
    menuBg: 'auto',
    menuBorder: 'auto',
    menuBorderWidth: 'auto',
    menuBorderStyle: 'auto',
    menuRadius: 'auto',
    menuShadow: 'auto',
    optionHoverBg: 'auto',
    optionHoverBorder: 'auto',
    optionHoverRadius: 'auto',
    optionSelectedBg: 'auto',
    optionSelectedFg: 'auto',
    optionSelectedRing: 'auto',
    optionCheckColor: 'auto',
  }
}

function createDefaultButtonStateSpec(): ThemeButtonStateSpec {
  return {
    bg: 'auto',
    bgOpacity: 'auto',
    fg: 'auto',
    border: 'auto',
    borderOpacity: 'auto',
    shadow: createDefaultButtonShadowSpec(),
    textShadow: 'auto',
  }
}

function createDefaultButtonKindStates(): Record<ThemeButtonState, ThemeButtonStateSpec> {
  return {
    rest: createDefaultButtonStateSpec(),
    hover: createDefaultButtonStateSpec(),
    active: createDefaultButtonStateSpec(),
    disabled: createDefaultButtonStateSpec(),
  }
}

export function createDefaultShadowLayer(
  overrides: Partial<ThemeShadowLayer> = {}
): ThemeShadowLayer {
  return {
    enabled: true,
    x: 0,
    y: 12,
    blur: 28,
    spread: 0,
    color: '#000000',
    opacity: 42,
    inset: false,
    ...overrides,
  }
}

export function createDefaultCustomCssConfig(): ThemeCustomCssConfig {
  return {
    enabled: false,
    css: '',
    snippets: [],
  }
}

export function normalizeCustomCssConfig(raw: unknown): ThemeCustomCssConfig {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  const enabled = src.enabled === true
  const rawMainCss = typeof src.css === 'string' ? src.css : ''
  const css =
    rawMainCss.length > MAX_CUSTOM_CSS_CHARS
      ? rawMainCss.slice(0, MAX_CUSTOM_CSS_CHARS)
      : rawMainCss
  let usedChars = css.length

  const snippets: ThemeCustomCssSnippet[] = []
  const seenIds = new Set<string>()
  const rawSnippets = Array.isArray(src.snippets) ? src.snippets : []
  for (let idx = 0; idx < rawSnippets.length && snippets.length < MAX_CUSTOM_CSS_SNIPPETS; idx++) {
    const item = rawSnippets[idx]
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const rawId = typeof rec.id === 'string' ? rec.id.trim().replace(/\s+/g, '-') : ''
    let id = rawId || `snippet-${idx + 1}`
    if (seenIds.has(id)) {
      let suffix = 2
      while (seenIds.has(`${id}-${suffix}`)) suffix += 1
      id = `${id}-${suffix}`
    }
    seenIds.add(id)

    const rawName = typeof rec.name === 'string' ? rec.name.trim().replace(/\s+/g, ' ') : ''
    const name = rawName ? [...rawName].slice(0, 32).join('') : `片段 ${idx + 1}`
    const snippetEnabled = typeof rec.enabled === 'boolean' ? rec.enabled : true
    const rawSnippetCss = typeof rec.css === 'string' ? rec.css : ''
    const remainingBudget = Math.max(0, MAX_CUSTOM_CSS_TOTAL_CHARS - usedChars)
    const maxLen = Math.min(MAX_CUSTOM_CSS_CHARS, remainingBudget)
    const snippetCss = rawSnippetCss.length > maxLen ? rawSnippetCss.slice(0, maxLen) : rawSnippetCss
    usedChars += snippetCss.length

    snippets.push({
      id,
      name,
      enabled: snippetEnabled,
      css: snippetCss,
    })
  }

  return {
    enabled,
    css,
    snippets,
  }
}

export function createDefaultThemeCustomV3(): ThemeCustomV3 {
  const categoryAccents = {} as Record<ThemeCategoryId, string>
  for (const id of THEME_CATEGORY_IDS) {
    categoryAccents[id] = 'auto'
  }
  return {
    baseTemplate: 'graphite',
    tone: 'dark',
    variantMode: 'single',
    backdropAssetId: '',
    globalGradient: createDefaultGradientSpec(),
    globalImage: {
      fit: 'cover',
      posX: 50,
      posY: 50,
      scale: 100,
      tintColor: 'auto',
      tintOpacity: 0,
    },
    textures: [createDefaultTextureLayer(1024), createDefaultTextureLayer(4096)],
    zones: {
      collapsed: createDefaultZoneSpec(),
      expanded: createDefaultZoneSpec(),
      settings: createDefaultZoneSpec(),
      popover: createDefaultZoneSpec(),
      windows: createDefaultZoneSpec(),
    },
    buttons: {
      borderWidth: 1,
      radius: 'auto',
      activeBg: 'auto',
      activeFg: 'auto',
      activeBorder: 'auto',
      activeShadow: 'auto',
      specularColor: 'auto',
      holdFillColor: 'auto',
      holdFillFg: 'auto',
      kinds: {
        primary: createDefaultButtonKindStates(),
        secondary: createDefaultButtonKindStates(),
        ghost: createDefaultButtonKindStates(),
        danger: createDefaultButtonKindStates(),
        verb: createDefaultButtonKindStates(),
        icon: createDefaultButtonKindStates(),
      },
    },
    typography: {
      fontSans: 'system',
      fontSansCustom: '',
      fontMono: 'cascadia',
      fontWeightBase: 400,
      fontWeightStrong: 600,
      letterSpacing: 0,
      fontScale: 100,
      numericTabular: true,
      textOnAccent: 'auto',
      textLink: 'auto',
      headingColor: 'auto',
      tabColor: 'auto',
      tabHoverColor: 'auto',
      tabActiveColor: 'auto',
      tabIndicatorColor: 'auto',
      tabIndicatorHeight: 'auto',
      badgeBg: 'auto',
      badgeColor: 'auto',
      inputTextColor: 'auto',
      textShadow: {
        preset: 'none',
        body: { x: 0, y: 1, blur: 2, color: '#000000', opacity: 55 },
        headingSync: false,
        heading: { x: 0, y: 1, blur: 4, color: '#000000', opacity: 65 },
        metricSync: true,
        metric: { x: 0, y: 1, blur: 3, color: '#000000', opacity: 55 },
      },
    },
    elevation: {
      shellBorderWidth: 1,
      shellBorderStyle: 'solid',
      cardBorderWidth: 1,
      cardBorderStyle: 'solid',
      shellShadowCustom: false,
      shellShadowLayers: [
        createDefaultShadowLayer({ x: 0, y: 20, blur: 48, spread: 0, color: '#000000', opacity: 54 }),
        createDefaultShadowLayer({ x: 0, y: 6, blur: 16, spread: 0, color: '#000000', opacity: 34 }),
      ],
      cardShadowCustom: false,
      cardShadowLayers: [
        createDefaultShadowLayer({ x: 0, y: 1, blur: 0, spread: 0, color: '#ffffff', opacity: 6, inset: true }),
      ],
      popShadowCustom: false,
      popShadowLayers: [
        createDefaultShadowLayer({ x: 0, y: 16, blur: 38, spread: 0, color: '#000000', opacity: 56 }),
      ],
      shellShadowCss: 'auto',
      collapsedShadowCss: 'auto',
      cardShadowCss: 'auto',
      cardHoverShadowCss: 'auto',
      popShadowCss: 'auto',
      wellShadowCss: 'auto',
      tileShadowStrength: 'auto',
      innerGlowColor: 'auto',
      innerGlowSize: 0,
      innerGlowOpacity: 0,
      topSheenOpacity: 'auto',
      sheetInset: 0,
      sheetColor: 'auto',
      sheetOpacity: 0,
    },
    radius: createDefaultRadiusV3(),
    borders: createDefaultBordersV3(),
    surfaces: createDefaultSurfacesV3(),
    listRow: createDefaultListRowV3(),
    badges: createDefaultBadgesV3(),
    layout: createDefaultLayoutV3(),
    motion: createDefaultMotionV3(),
    glass: {
      allowSeeThrough: false,
      opacityFloor: 96,
      innerBlur: 'auto',
    },
    controls: {
      switchTrackOff: 'auto',
      switchTrackOffOpacity: 'auto',
      switchTrackOn: 'auto',
      switchKnobOff: 'auto',
      switchKnobOn: 'auto',
      switchGlow: 0,
      sliderTrack: 'auto',
      sliderFill: 'auto',
      sliderThumbBg: 'auto',
      sliderThumbBorder: 'auto',
      sliderGlow: 32,
      segTrack: 'auto',
      segThumb: 'auto',
      segThumbText: 'auto',
      segTrackShadow: 'auto',
      segThumbShadow: 'auto',
      inputBg: 'auto',
      inputFocusBg: 'auto',
      inputShadow: 'auto',
      inputFocusShadow: 'auto',
      inputBorder: 'auto',
      inputBorderFocus: 'auto',
      placeholderColor: 'auto',
      caretColor: 'auto',
      checkboxAccent: 'auto',
      scrollbarThumb: 'auto',
      scrollbarThumbOpacity: 'auto',
      scrollbarThumbHover: 'auto',
      scrollbarThumbHoverOpacity: 'auto',
      scrollbarWidth: 5,
      focusRingColor: 'auto',
      focusRingWidth: 1.5,
      focusRingOffset: 1,
      selectionBg: 'auto',
      selectionBgOpacity: 'auto',
      selectionFg: 'auto',
      select: createDefaultSelectControlV3(),
    },
    semantic: {
      tintSky: 'auto',
      tintTeal: 'auto',
      tintViolet: 'auto',
      tintCyan: 'auto',
    },
    icons: {
      color: 'auto',
      activeColor: 'auto',
      strokeScale: 100,
      categoryAccentScope: 'off',
      categoryAccents,
    },
    charts: {
      mode: 'semantic',
      colors: Array(10).fill('auto') as string[],
      ramp: [...DEFAULT_GRAPHITE_CHART_RAMP],
      track: 'auto',
      grid: 'auto',
      bar: 'auto',
      barDim: 'auto',
    },
    effects: {
      edgeLight: createDefaultEdgeLightV3(),
    },
    customCss: createDefaultCustomCssConfig(),
  }
}

export const DEFAULT_THEME_CUSTOM_V3: ThemeCustomV3 = createDefaultThemeCustomV3()

/* ---------------- 归一化与安全工具 ---------------- */

function clampNum(value: unknown, min: number, max: number, fallback: number, step = 1): number {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const clamped = Math.min(max, Math.max(min, n))
  if (!Number.isFinite(step) || step <= 0 || step === 1) {
    return Math.min(max, Math.max(min, Math.round(clamped)))
  }
  if (step > 1) {
    const snapped = Math.round(clamped / step) * step
    return Math.min(max, Math.max(min, snapped))
  }
  const inv = Math.round(1 / step)
  const snapped = inv > 0 ? Math.round(clamped * inv) / inv : clamped
  return Math.min(max, Math.max(min, snapped))
}

function clampAutoNum(
  value: unknown,
  min: number,
  max: number,
  fallback: number | 'auto',
  step = 1
): number | 'auto' {
  if (value === 'auto' || value === undefined || value === null || value === '') return fallback
  return clampNum(value, min, max, typeof fallback === 'number' ? fallback : min, step)
}

export interface ParsedFlexibleColor {
  hex: string
  alpha: number
  hasAlpha: boolean
  isTransparent: boolean
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)))
}

function rgbToHex(r: number, g: number, b: number): string {
  return `#${[clampByte(r), clampByte(g), clampByte(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

function parseAlphaToken(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (s.endsWith('%')) {
    const pct = Number(s.slice(0, -1))
    if (!Number.isFinite(pct)) return null
    return Math.max(0, Math.min(1, pct / 100))
  }
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(1, n))
}

function parseChannelToken(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (s.endsWith('%')) {
    const pct = Number(s.slice(0, -1))
    if (!Number.isFinite(pct)) return null
    return clampByte((pct / 100) * 255)
  }
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return clampByte(n)
}

function hasBalancedParens(input: string): boolean {
  let depth = 0
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth < 0) return false
    }
  }
  return depth === 0
}

function parseHueDeg(raw: string): number | null {
  const s = raw.trim().toLowerCase()
  if (!s) return null
  if (s.endsWith('deg')) {
    const n = Number(s.slice(0, -3))
    return Number.isFinite(n) ? ((n % 360) + 360) % 360 : null
  }
  if (s.endsWith('turn')) {
    const n = Number(s.slice(0, -4))
    return Number.isFinite(n) ? (((n * 360) % 360) + 360) % 360 : null
  }
  if (s.endsWith('rad')) {
    const n = Number(s.slice(0, -3))
    return Number.isFinite(n) ? ((((n * 180) / Math.PI) % 360) + 360) % 360 : null
  }
  if (s.endsWith('grad')) {
    const n = Number(s.slice(0, -4))
    return Number.isFinite(n) ? (((n * 0.9) % 360) + 360) % 360 : null
  }
  const n = Number(s)
  return Number.isFinite(n) ? ((n % 360) + 360) % 360 : null
}

function parsePercent01(raw: string): number | null {
  const s = raw.trim()
  if (!s.endsWith('%')) return null
  const n = Number(s.slice(0, -1))
  if (!Number.isFinite(n)) return null
  return Math.max(0, Math.min(1, n / 100))
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const hp = h / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  let r1 = 0
  let g1 = 0
  let b1 = 0
  if (hp >= 0 && hp < 1) {
    r1 = c; g1 = x
  } else if (hp < 2) {
    r1 = x; g1 = c
  } else if (hp < 3) {
    g1 = c; b1 = x
  } else if (hp < 4) {
    g1 = x; b1 = c
  } else if (hp < 5) {
    r1 = x; b1 = c
  } else {
    r1 = c; b1 = x
  }
  const m = l - c / 2
  return [clampByte((r1 + m) * 255), clampByte((g1 + m) * 255), clampByte((b1 + m) * 255)]
}

/** 宽容颜色解析器：完整支持 #RGB/#RGBA/#RRGGBB/RRGGBB/#RRGGBBAA、rgb()/rgba()、hsl()/hsla() 与 transparent，严格拦截 CSS 注入。 */
export function parseFlexibleColor(value: unknown): ParsedFlexibleColor | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 120) return null
  if (/[;{}<>@\\]|url\s*\(|var\s*\(|expression\s*\(|javascript\s*:/i.test(trimmed)) return null
  const lower = trimmed.toLowerCase()
  if (lower === 'transparent') {
    return { hex: '#000000', alpha: 0, hasAlpha: true, isTransparent: true }
  }
  if (/^#[0-9a-f]{6}$/.test(lower)) {
    return { hex: lower, alpha: 1, hasAlpha: false, isTransparent: false }
  }
  if (/^[0-9a-f]{6}$/.test(lower)) {
    return { hex: `#${lower}`, alpha: 1, hasAlpha: false, isTransparent: false }
  }
  if (/^#[0-9a-f]{3}$/.test(lower)) {
    const [, r, g, b] = lower
    return { hex: `#${r}${r}${g}${g}${b}${b}`, alpha: 1, hasAlpha: false, isTransparent: false }
  }
  if (/^#[0-9a-f]{4}$/.test(lower)) {
    const [, r, g, b, a] = lower
    const alpha = Math.max(0, Math.min(1, parseInt(`${a}${a}`, 16) / 255))
    return { hex: `#${r}${r}${g}${g}${b}${b}`, alpha, hasAlpha: true, isTransparent: alpha === 0 }
  }
  if (/^#[0-9a-f]{8}$/.test(lower)) {
    const hex = lower.slice(0, 7)
    const alpha = Math.max(0, Math.min(1, parseInt(lower.slice(7, 9), 16) / 255))
    return { hex, alpha, hasAlpha: true, isTransparent: alpha === 0 }
  }
  const fnMatch = lower.match(/^rgba?\(([^)]+)\)$/)
  if (fnMatch) {
    const inner = fnMatch[1].trim()
    let rgbParts: string[]
    let alphaPart: string | null = null
    if (inner.includes(',')) {
      const cols = inner.split(',').map((s) => s.trim())
      if (cols.length !== 3 && cols.length !== 4) return null
      rgbParts = cols.slice(0, 3)
      alphaPart = cols.length === 4 ? cols[3] : null
    } else {
      const slashSplit = inner.split('/')
      if (slashSplit.length > 2) return null
      rgbParts = slashSplit[0].trim().split(/\s+/)
      if (rgbParts.length !== 3) return null
      if (slashSplit.length === 2) alphaPart = slashSplit[1].trim()
    }
    const r = parseChannelToken(rgbParts[0])
    const g = parseChannelToken(rgbParts[1])
    const b = parseChannelToken(rgbParts[2])
    if (r === null || g === null || b === null) return null
    let alpha = 1
    let hasAlpha = false
    if (alphaPart !== null) {
      const parsedAlpha = parseAlphaToken(alphaPart)
      if (parsedAlpha === null) return null
      alpha = parsedAlpha
      hasAlpha = true
    }
    return { hex: rgbToHex(r, g, b), alpha, hasAlpha, isTransparent: alpha === 0 }
  }
  const hslMatch = lower.match(/^hsla?\(([^)]+)\)$/)
  if (hslMatch) {
    const inner = hslMatch[1].trim()
    let hslParts: string[]
    let alphaPart: string | null = null
    if (inner.includes(',')) {
      const cols = inner.split(',').map((s) => s.trim())
      if (cols.length !== 3 && cols.length !== 4) return null
      hslParts = cols.slice(0, 3)
      alphaPart = cols.length === 4 ? cols[3] : null
    } else {
      const slashSplit = inner.split('/')
      if (slashSplit.length > 2) return null
      hslParts = slashSplit[0].trim().split(/\s+/)
      if (hslParts.length !== 3) return null
      if (slashSplit.length === 2) alphaPart = slashSplit[1].trim()
    }
    const h = parseHueDeg(hslParts[0])
    const s = parsePercent01(hslParts[1])
    const l = parsePercent01(hslParts[2])
    if (h === null || s === null || l === null) return null
    const [r, g, b] = hslToRgb(h, s, l)
    let alpha = 1
    let hasAlpha = false
    if (alphaPart !== null) {
      const parsedAlpha = parseAlphaToken(alphaPart)
      if (parsedAlpha === null) return null
      alpha = parsedAlpha
      hasAlpha = true
    }
    return { hex: rgbToHex(r, g, b), alpha, hasAlpha, isTransparent: alpha === 0 }
  }
  return null
}

const CSS_GRADIENT_FN_RE = /(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(|color-mix\s*\(/i

/** 判断字符串是否为安全的渐变/混色表达式（非单色）。 */
export function isCssGradientPaint(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 1200) return false
  if (/[;{}<>@\\]|url\s*\(|expression\s*\(|javascript\s*:|data\s*:/i.test(trimmed)) return false
  return CSS_GRADIENT_FN_RE.test(trimmed) && hasBalancedParens(trimmed)
}

/** 从纯色或渐变表达式中提取首个颜色的 hex（用于渐变按钮文字自动对比度兜底）。 */
export function extractFirstColorHex(paint: string): string | null {
  const direct = parseFlexibleColor(paint)
  if (direct && !direct.isTransparent) return direct.hex
  const colorRe = /#[0-9a-fA-F]{3,8}\b|rgba?\([^)]+\)|hsla?\([^)]+\)/g
  let m: RegExpExecArray | null
  while ((m = colorRe.exec(paint))) {
    const parsed = parseFlexibleColor(m[0])
    if (parsed && !parsed.isTransparent) return parsed.hex
  }
  return null
}

/** 宽容表面绘制值校验器：同时放行纯色（含 hsl/rgba/transparent）与任意安全的多段 CSS 渐变/color-mix。 */
export function normalizePaintOrAuto(value: unknown, fallback = 'auto', allowTransparent = true): string {
  if (value === 'auto' || value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (!trimmed || trimmed.length > 1200) return fallback
  const lower = trimmed.toLowerCase()
  if (lower === 'auto') return 'auto'
  if (lower === 'none') return 'none'
  if (lower === 'transparent') return allowTransparent ? 'transparent' : fallback
  const parsed = parseFlexibleColor(trimmed)
  if (parsed) return formatNormalizedColor(parsed, allowTransparent)
  if (/[;{}<>@\\]|url\s*\(|expression\s*\(|javascript\s*:|data\s*:|@import/i.test(trimmed)) {
    return fallback
  }
  if (CSS_GRADIENT_FN_RE.test(trimmed) && hasBalancedParens(trimmed) && /^[0-9a-zA-Z#%(),.\s/+-]+$/.test(trimmed)) {
    return trimmed
  }
  return fallback
}

/** 安全校验动效曲线值（auto / linear / ease / ease-out / ease-in-out / cubic-bezier(...) / linear(...)）。 */
export function normalizeCssEasingOrAuto(value: unknown, fallback = 'auto'): string {
  if (value === 'auto' || value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (!trimmed || trimmed.length > 200) return fallback
  const lower = trimmed.toLowerCase()
  if (lower === 'auto') return 'auto'
  if (lower === 'linear' || lower === 'ease' || lower === 'ease-out' || lower === 'ease-in-out') {
    return lower
  }
  if (/[;{}<>@\\]|url\s*\(|expression\s*\(|javascript\s*:/i.test(trimmed)) return fallback
  if (
    /^(?:cubic-bezier|linear)\([0-9.,%\s+-]+\)$/i.test(trimmed) &&
    hasBalancedParens(trimmed)
  ) {
    return trimmed
  }
  return fallback
}

/** 将已解析颜色格式化为标准安全 CSS 颜色字符串（不透明保留 #rrggbb，带透明输出 rgba(...)）。 */
export function formatNormalizedColor(parsed: ParsedFlexibleColor, allowTransparent = true): string {
  if (parsed.isTransparent) {
    return allowTransparent ? 'transparent' : `rgba(${parseInt(parsed.hex.slice(1, 3), 16)}, ${parseInt(parsed.hex.slice(3, 5), 16)}, ${parseInt(parsed.hex.slice(5, 7), 16)}, 0.000)`
  }
  if (!parsed.hasAlpha || parsed.alpha >= 0.999) {
    return parsed.hex
  }
  const r = parseInt(parsed.hex.slice(1, 3), 16)
  const g = parseInt(parsed.hex.slice(3, 5), 16)
  const b = parseInt(parsed.hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${parsed.alpha.toFixed(3)})`
}

/** 校验并放行合法单/多层 CSS box-shadow / text-shadow 字符串（支持至 640 字符多层 inset+接触影，严格拦截注入）。 */
export function sanitizeCssShadowString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned || cleaned.length > 640) return null
  if (/[;{}<>@\\]|url\s*\(|expression\s*\(|var\s*\(|javascript\s*:/i.test(cleaned)) return null
  if (!/^[0-9a-zA-Z#%(),.\s/+-]+$/.test(cleaned)) return null
  if (!hasBalancedParens(cleaned)) return null
  return cleaned
}

export function normalizeHexStrict(value: unknown, fallback: string): string {
  const parsed = parseFlexibleColor(value)
  if (!parsed || parsed.isTransparent) return fallback
  return parsed.hex
}

export function normalizeColorOrAuto(value: unknown, fallback = 'auto', allowTransparent = true): string {
  if (value === 'auto' || value === undefined || value === null || value === '') return fallback
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim().toLowerCase()
  if (trimmed === 'auto') return 'auto'
  if (trimmed === 'transparent') return allowTransparent ? 'transparent' : fallback
  const parsed = parseFlexibleColor(trimmed)
  if (!parsed) return fallback
  return formatNormalizedColor(parsed, allowTransparent)
}

function sanitizeCustomFontFamily(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  // 严格白名单：仅允许字母、数字、汉字、空格、单双引号、逗号与连字符，彻底拦截 CSS 注入
  if (!cleaned || !/^[a-zA-Z0-9\u4e00-\u9fa5\s,'"-]{1,120}$/.test(cleaned)) return ''
  return cleaned
}

function normalizeAssetIdSafe(raw: unknown): string {
  return isValidThemeAssetId(raw) ? raw : ''
}

function normalizeZoneIdList(raw: unknown, fallback: ThemeZoneId[]): ThemeZoneId[] {
  if (!Array.isArray(raw)) return [...fallback]
  const out: ThemeZoneId[] = []
  for (const item of raw) {
    if (typeof item === 'string' && THEME_ZONE_IDS.includes(item as ThemeZoneId)) {
      if (!out.includes(item as ThemeZoneId)) out.push(item as ThemeZoneId)
    }
  }
  return out
}

function normalizeMeshPoints(
  raw: unknown,
  type: ThemeGradientType,
  stops: ThemeGradientStop[],
  fallback: ThemeMeshPoint[]
): ThemeMeshPoint[] {
  if (Array.isArray(raw)) {
    const pts: ThemeMeshPoint[] = []
    for (const item of raw.slice(0, 4)) {
      if (!item || typeof item !== 'object') continue
      const p = item as Record<string, unknown>
      pts.push({
        color: normalizeHexStrict(p.color, '#2b2624'),
        alpha: clampNum(p.alpha, 0, 100, 92),
        x: clampNum(p.x, 0, 100, 50),
        y: clampNum(p.y, 0, 100, 50),
        r: clampNum(p.r, 20, 100, 68),
      })
    }
    if (pts.length >= 2) return pts
  }
  if (type === 'mesh' && stops.length >= 2) {
    return stops.slice(0, 4).map((s, idx) => {
      const [ax, ay] = DEFAULT_MESH_ANCHORS[idx % DEFAULT_MESH_ANCHORS.length]
      return { color: s.color, alpha: s.alpha, x: ax, y: ay, r: 68 }
    })
  }
  return fallback.map((p) => ({ ...p }))
}

function normalizeTextureLayer(raw: unknown, fallback: ThemeTextureLayerV3): ThemeTextureLayerV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const kind: ThemeTextureKind =
    src.kind === 'grain' ||
    src.kind === 'paper' ||
    src.kind === 'brushed' ||
    src.kind === 'wood' ||
    src.kind === 'stone' ||
    src.kind === 'image'
      ? src.kind
      : 'none'
  const blend: ThemeTextureBlend =
    src.blend === 'normal' ||
    src.blend === 'overlay' ||
    src.blend === 'soft-light' ||
    src.blend === 'multiply' ||
    src.blend === 'screen' ||
    src.blend === 'luminosity'
      ? src.blend
      : fallback.blend
  return {
    kind,
    assetId: normalizeAssetIdSafe(src.assetId),
    seed: clampNum(src.seed, 0, 9999, fallback.seed),
    intensity: clampNum(src.intensity, 0, 100, fallback.intensity),
    scale: clampNum(src.scale, 25, 400, fallback.scale),
    angle: clampNum(src.angle, 0, 360, fallback.angle),
    blend,
    tint: normalizeColorOrAuto(src.tint, 'auto'),
    zones: normalizeZoneIdList(src.zones, fallback.zones),
  }
}

function normalizeEdgeLightV3(raw: unknown): ThemeEdgeLightV3 {
  const d = createDefaultEdgeLightV3()
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const dotType: ThemeEdgeLightDotType =
    src.dotType === 'Lattice' || src.dotType === 'Waves' || src.dotType === 'Arms'
      ? src.dotType
      : 'Rings'
  const trigger: ThemeEdgeLightTrigger = src.trigger === 'always' ? 'always' : 'hover'
  return {
    enabled: src.enabled === true,
    stain: normalizeHexStrict(src.stain, d.stain),
    hueA: normalizeHexStrict(src.hueA, d.hueA),
    hueB: normalizeHexStrict(src.hueB, d.hueB),
    bright: normalizeHexStrict(src.bright, d.bright),
    intensity: clampNum(src.intensity, 0, 100, d.intensity),
    reach: clampNum(src.reach, 40, 260, d.reach),
    flow: clampNum(src.flow, 0, 200, d.flow),
    guard: clampNum(src.guard, 0, 100, d.guard),
    hueW: clampNum(src.hueW, 20, 120, d.hueW),
    dotType,
    trigger,
    settingsWindow: src.settingsWindow === true,
  }
}

function normalizeGradientSpec(raw: unknown, fallback: ThemeGradientSpec): ThemeGradientSpec {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const type: ThemeGradientType =
    src.type === 'radial' || src.type === 'conic' || src.type === 'mesh' ? src.type : 'linear'
  const shape: ThemeGradientShape = src.shape === 'circle' ? 'circle' : 'ellipse'
  const flow: ThemeGradientFlow =
    src.flow === 'drift' || src.flow === 'breathe' ? src.flow : 'off'
  const flowSeconds = clampNum(src.flowSeconds, 6, 60, fallback.flowSeconds)
  const flowZones = normalizeZoneIdList(src.flowZones, fallback.flowZones)
  const dither = typeof src.dither === 'boolean' ? src.dither : fallback.dither
  const rawStops = Array.isArray(src.stops) ? src.stops : fallback.stops
  const stops: ThemeGradientStop[] = []
  for (const item of rawStops.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue
    const s = item as Record<string, unknown>
    stops.push({
      color: normalizeHexStrict(s.color, '#232329'),
      alpha: clampNum(s.alpha, 0, 100, 96),
      pos: clampNum(s.pos, 0, 100, 50),
    })
  }
  const effectiveStops = stops.length >= 2 ? stops : fallback.stops
  const meshPoints = normalizeMeshPoints(src.meshPoints, type, effectiveStops, fallback.meshPoints)
  if (stops.length < 2) {
    return {
      ...fallback,
      enabled: src.enabled === true,
      type,
      shape,
      meshPoints,
      flow,
      flowSeconds,
      flowZones,
      dither,
    }
  }
  return {
    enabled: src.enabled === true,
    type,
    angle: clampNum(src.angle, 0, 360, fallback.angle),
    cx: clampNum(src.cx, 0, 100, fallback.cx),
    cy: clampNum(src.cy, 0, 100, fallback.cy),
    shape,
    stops,
    meshPoints,
    flow,
    flowSeconds,
    flowZones,
    dither,
  }
}

function normalizeZoneImageFit(value: unknown, fallback: ThemeZoneImageFit = 'cover'): ThemeZoneImageFit {
  return value === 'contain' || value === 'tile' || value === 'stretch' || value === 'cover'
    ? value
    : fallback
}

function normalizeZoneSpec(raw: unknown, fallback: ThemeZoneSpec): ThemeZoneSpec {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const source: ThemeZoneSource =
    src.source === 'solid' || src.source === 'gradient' || src.source === 'image'
      ? src.source
      : 'inherit'
  return {
    source,
    color: normalizeColorOrAuto(src.color, fallback.color),
    opacity: clampAutoNum(src.opacity, 0, 100, fallback.opacity),
    gradient: normalizeGradientSpec(src.gradient, fallback.gradient),
    assetId: normalizeAssetIdSafe(src.assetId),
    fit: normalizeZoneImageFit(src.fit, fallback.fit),
    posX: clampNum(src.posX, 0, 100, fallback.posX),
    posY: clampNum(src.posY, 0, 100, fallback.posY),
    scale: clampNum(src.scale, 100, 200, fallback.scale),
    imageOpacity: clampAutoNum(src.imageOpacity, 10, 100, fallback.imageOpacity),
    dim: clampAutoNum(src.dim, 0, 85, fallback.dim),
    imageBlur: clampAutoNum(src.imageBlur, 0, 24, fallback.imageBlur),
    tintColor: normalizeColorOrAuto(src.tintColor, fallback.tintColor),
    tintOpacity: clampNum(src.tintOpacity, 0, 60, fallback.tintOpacity),
  }
}

function normalizeBorderStyle(value: unknown, fallback: ThemeBorderStyle): ThemeBorderStyle {
  return value === 'solid' ||
    value === 'dashed' ||
    value === 'dotted' ||
    value === 'double' ||
    value === 'none'
    ? value
    : fallback
}

function normalizeBorderStyleOrAuto(value: unknown): ThemeBorderStyle | 'auto' {
  if (value === 'auto' || value === undefined || value === null || value === '') return 'auto'
  return value === 'solid' ||
    value === 'dashed' ||
    value === 'dotted' ||
    value === 'double' ||
    value === 'none'
    ? value
    : 'auto'
}

function normalizeBorderSpec(raw: unknown): ThemeBorderSpec {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    color: normalizeColorOrAuto(src.color, 'auto', true),
    width: clampAutoNum(src.width, 0, 4, 'auto', 0.5),
    style: normalizeBorderStyleOrAuto(src.style),
  }
}

function normalizeShadowOrAuto(raw: unknown): string {
  if (raw === 'auto' || raw === undefined || raw === null || raw === '') return 'auto'
  if (Array.isArray(raw)) {
    const layers = normalizeShadowLayers(raw, [])
    if (layers.length === 0) return 'auto'
    return buildMultiLayerShadowCss(layers)
  }
  if (typeof raw !== 'string') return 'auto'
  const lower = raw.trim().toLowerCase()
  if (lower === 'auto') return 'auto'
  if (lower === 'none') return 'none'
  return sanitizeCssShadowString(raw) ?? 'auto'
}

function normalizeButtonTextShadowSpec(raw: unknown): ThemeButtonTextShadowSpec {
  if (raw === 'auto' || raw === undefined || raw === null || raw === '') return 'auto'
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (lower === 'auto') return 'auto'
    if (lower === 'none') return 'none'
    return sanitizeCssShadowString(raw) ?? 'auto'
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    return {
      x: clampNum(rec.x, -4, 4, 0),
      y: clampNum(rec.y, -4, 4, 1),
      blur: clampNum(rec.blur, 0, 16, 2),
      color: normalizeHexStrict(rec.color, '#000000'),
      opacity: clampNum(rec.opacity, 0, 100, 50),
    }
  }
  return 'auto'
}

function normalizeButtonShadowSpec(raw: unknown): ThemeButtonShadowSpec {
  if (Array.isArray(raw)) {
    const layers = normalizeShadowLayers(raw, [])
    if (layers.length > 0) {
      return { ...createDefaultButtonShadowSpec(), preset: 'custom', css: buildMultiLayerShadowCss(layers) }
    }
    return createDefaultButtonShadowSpec()
  }
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (lower === 'auto' || !lower) {
      return createDefaultButtonShadowSpec()
    }
    if (lower === 'none') {
      return { ...createDefaultButtonShadowSpec(), preset: 'none' }
    }
    const safeCss = sanitizeCssShadowString(raw)
    if (safeCss) {
      return { ...createDefaultButtonShadowSpec(), preset: 'custom', css: safeCss }
    }
  }
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const preset: ThemeButtonShadowPreset =
    src.preset === 'none' ||
    src.preset === 'soft' ||
    src.preset === 'lifted' ||
    src.preset === 'inset' ||
    src.preset === 'neon' ||
    src.preset === 'custom'
      ? src.preset
      : 'auto'
  const parsedColor = parseFlexibleColor(src.color)
  const rawOpacity = src.opacity
  const derivedOpacity =
    rawOpacity !== undefined && rawOpacity !== null && rawOpacity !== ''
      ? clampNum(rawOpacity, 0, 100, 32)
      : parsedColor?.hasAlpha
        ? clampNum(Math.round(parsedColor.alpha * 100), 0, 100, 32)
        : 32
  const safeCss = sanitizeCssShadowString(src.css)
  return {
    preset: safeCss && preset === 'auto' ? 'custom' : preset,
    x: clampNum(src.x, -16, 16, 0),
    y: clampNum(src.y, -16, 16, 2),
    blur: clampNum(src.blur, 0, 32, 8),
    spread: clampNum(src.spread, -8, 16, 0),
    color: normalizeHexStrict(src.color, '#000000'),
    opacity: derivedOpacity,
    inset: src.inset === true,
    ...(safeCss ? { css: safeCss } : {}),
  }
}

function normalizeButtonStateSpec(raw: unknown): ThemeButtonStateSpec {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const bgPaint = normalizePaintOrAuto(src.bg, 'auto', true)
  const bgIsGradient = isCssGradientPaint(bgPaint)
  const bgParsed = bgIsGradient ? null : parseFlexibleColor(src.bg)
  const bdParsed = parseFlexibleColor(src.border)
  const bgOpacity = bgIsGradient
    ? 'auto'
    : src.bgOpacity !== undefined && src.bgOpacity !== null && src.bgOpacity !== '' && src.bgOpacity !== 'auto'
      ? clampAutoNum(src.bgOpacity, 0, 100, 'auto')
      : bgParsed?.hasAlpha && !bgParsed.isTransparent
        ? clampNum(Math.round(bgParsed.alpha * 100), 0, 100, 100)
        : 'auto'
  const borderOpacity =
    src.borderOpacity !== undefined &&
    src.borderOpacity !== null &&
    src.borderOpacity !== '' &&
    src.borderOpacity !== 'auto'
      ? clampAutoNum(src.borderOpacity, 0, 100, 'auto')
      : bdParsed?.hasAlpha && !bdParsed.isTransparent
        ? clampNum(Math.round(bdParsed.alpha * 100), 0, 100, 100)
        : 'auto'
  return {
    bg: bgIsGradient
      ? bgPaint
      : bgParsed?.isTransparent
        ? 'transparent'
        : bgParsed
          ? bgParsed.hex
          : normalizePaintOrAuto(src.bg, 'auto', true),
    bgOpacity,
    fg: normalizeColorOrAuto(src.fg, 'auto', true),
    border:
      bdParsed?.isTransparent
        ? 'transparent'
        : bdParsed
          ? bdParsed.hex
          : normalizeColorOrAuto(src.border, 'auto', true),
    borderOpacity,
    shadow: normalizeButtonShadowSpec(src.shadow),
    textShadow: normalizeButtonTextShadowSpec(src.textShadow),
  }
}

function normalizeSelectControlV3(raw: unknown): ThemeSelectControlV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    bg: normalizePaintOrAuto(src.bg, 'auto', true),
    hoverBg: normalizePaintOrAuto(src.hoverBg, 'auto', true),
    openBg: normalizePaintOrAuto(src.openBg, 'auto', true),
    fg: normalizeColorOrAuto(src.fg, 'auto', true),
    textShadow: normalizeButtonTextShadowSpec(src.textShadow),
    border: normalizeColorOrAuto(src.border, 'auto', true),
    openBorder: normalizeColorOrAuto(src.openBorder, 'auto', true),
    borderWidth: clampAutoNum(src.borderWidth, 0, 3, 'auto', 0.5),
    borderStyle: normalizeBorderStyleOrAuto(src.borderStyle),
    radius: clampAutoNum(src.radius, 0, 999, 'auto'),
    shadow: normalizeShadowOrAuto(src.shadow),
    chevronColor: normalizeColorOrAuto(src.chevronColor, 'auto', true),
    menuBg: normalizePaintOrAuto(src.menuBg, 'auto', true),
    menuBorder: normalizeColorOrAuto(src.menuBorder, 'auto', true),
    menuBorderWidth: clampAutoNum(src.menuBorderWidth, 0, 3, 'auto', 0.5),
    menuBorderStyle: normalizeBorderStyleOrAuto(src.menuBorderStyle),
    menuRadius: clampAutoNum(src.menuRadius, 0, 28, 'auto'),
    menuShadow: normalizeShadowOrAuto(src.menuShadow),
    optionHoverBg: normalizePaintOrAuto(src.optionHoverBg, 'auto', true),
    optionHoverBorder: normalizeColorOrAuto(src.optionHoverBorder, 'auto', true),
    optionHoverRadius: clampAutoNum(src.optionHoverRadius, 0, 24, 'auto'),
    optionSelectedBg: normalizePaintOrAuto(src.optionSelectedBg, 'auto', true),
    optionSelectedFg: normalizeColorOrAuto(src.optionSelectedFg, 'auto', true),
    optionSelectedRing: normalizeColorOrAuto(src.optionSelectedRing, 'auto', true),
    optionCheckColor: normalizeColorOrAuto(src.optionCheckColor, 'auto', true),
  }
}

function normalizeRadiusV3(raw: unknown): ThemeRadiusV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    lockConcentric: src.lockConcentric === true,
    shell: clampAutoNum(src.shell, 0, 32, 'auto'),
    bar: clampAutoNum(src.bar, 0, 32, 'auto'),
    card: clampAutoNum(src.card, 0, 28, 'auto'),
    tile: clampAutoNum(src.tile, 0, 24, 'auto'),
    button: clampAutoNum(src.button, 0, 999, 'auto'),
    input: clampAutoNum(src.input, 0, 999, 'auto'),
    select: clampAutoNum(src.select, 0, 999, 'auto'),
    menu: clampAutoNum(src.menu, 0, 28, 'auto'),
    chip: clampAutoNum(src.chip, 0, 999, 'auto'),
    badge: clampAutoNum(src.badge, 0, 999, 'auto'),
    checkbox: clampAutoNum(src.checkbox, 0, 12, 'auto'),
    segmented: clampAutoNum(src.segmented, 0, 999, 'auto'),
    scrollbar: clampAutoNum(src.scrollbar, 0, 999, 'auto'),
  }
}

function normalizeBordersV3(raw: unknown): ThemeBordersV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    shell: normalizeBorderSpec(src.shell),
    card: normalizeBorderSpec(src.card),
    input: normalizeBorderSpec(src.input),
    select: normalizeBorderSpec(src.select),
    menu: normalizeBorderSpec(src.menu),
    segmented: normalizeBorderSpec(src.segmented),
  }
}

function normalizeSurfacesV3(raw: unknown): ThemeSurfacesV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    islandTopbarBg: normalizePaintOrAuto(src.islandTopbarBg, 'auto', true),
    islandTopbarBorder: normalizeColorOrAuto(src.islandTopbarBorder, 'auto', true),
    settingsSidebarBg: normalizePaintOrAuto(src.settingsSidebarBg, 'auto', true),
    settingsHeaderBg: normalizePaintOrAuto(src.settingsHeaderBg, 'auto', true),
    settingsHeaderBorder: normalizeColorOrAuto(src.settingsHeaderBorder, 'auto', true),
    clipboardPopupBg: normalizePaintOrAuto(src.clipboardPopupBg, 'auto', true),
    altTabBg: normalizePaintOrAuto(src.altTabBg, 'auto', true),
    stickyBg: normalizePaintOrAuto(src.stickyBg, 'auto', true),
    previewBg: normalizePaintOrAuto(src.previewBg, 'auto', true),
    cardBg: normalizePaintOrAuto(src.cardBg, 'auto', true),
    cardHoverBg: normalizePaintOrAuto(src.cardHoverBg, 'auto', true),
    wellBg: normalizePaintOrAuto(src.wellBg, 'auto', true),
    topbarSlotBg: normalizePaintOrAuto(src.topbarSlotBg, 'auto', true),
    topbarSlotHoverBg: normalizePaintOrAuto(src.topbarSlotHoverBg, 'auto', true),
    topbarSlotActiveBg: normalizePaintOrAuto(src.topbarSlotActiveBg, 'auto', true),
    topbarSlotShadow: normalizeShadowOrAuto(src.topbarSlotShadow),
    topbarSlotActiveShadow: normalizeShadowOrAuto(src.topbarSlotActiveShadow),
  }
}

function normalizeListRowV3(raw: unknown): ThemeListRowV3 {
  const d = createDefaultListRowV3()
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const abSrc = src.accentBar && typeof src.accentBar === 'object'
    ? (src.accentBar as Record<string, unknown>)
    : {}
  const surfaceMode: ThemeRowSurfaceMode =
    src.surfaceMode === 'concave' || src.surfaceMode === 'convex' ? src.surfaceMode : 'flat'
  const barMode: ThemeRowAccentBarMode =
    abSrc.mode === 'solid' || abSrc.mode === 'active' || abSrc.mode === 'semantic' ? abSrc.mode : 'off'
  return {
    surfaceMode,
    bg: normalizePaintOrAuto(src.bg, 'auto', true),
    hoverBg: normalizePaintOrAuto(src.hoverBg, 'auto', true),
    activeBg: normalizePaintOrAuto(src.activeBg, 'auto', true),
    border: normalizeColorOrAuto(src.border, 'auto', true),
    hoverBorder: normalizeColorOrAuto(src.hoverBorder, 'auto', true),
    activeBorder: normalizeColorOrAuto(src.activeBorder, 'auto', true),
    borderWidth: clampAutoNum(src.borderWidth, 0, 2, 'auto', 0.5),
    radius: clampAutoNum(src.radius, 0, 24, 'auto'),
    shadow: normalizeShadowOrAuto(src.shadow),
    hoverShadow: normalizeShadowOrAuto(src.hoverShadow),
    activeShadow: normalizeShadowOrAuto(src.activeShadow),
    accentBar: {
      mode: barMode,
      width: clampNum(abSrc.width, 2, 6, d.accentBar.width),
      heightPct: clampNum(abSrc.heightPct, 40, 85, d.accentBar.heightPct),
      radius: clampNum(abSrc.radius, 0, 999, d.accentBar.radius),
      insetX: clampNum(abSrc.insetX, 0, 12, d.accentBar.insetX),
      color: normalizeColorOrAuto(abSrc.color, 'auto', true),
      activeColor: normalizeColorOrAuto(abSrc.activeColor, 'auto', true),
    },
  }
}

function normalizeBadgeToneV3(raw: unknown): ThemeBadgeToneV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    bg: normalizePaintOrAuto(src.bg, 'auto', true),
    fg: normalizeColorOrAuto(src.fg, 'auto', true),
    border: normalizeColorOrAuto(src.border, 'auto', true),
    shadow: normalizeShadowOrAuto(src.shadow),
    textShadow: normalizeShadowOrAuto(src.textShadow),
  }
}

function normalizeBadgesV3(raw: unknown): ThemeBadgesV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rbSrc = src.roundBtn && typeof src.roundBtn === 'object'
    ? (src.roundBtn as Record<string, unknown>)
    : {}
  return {
    default: normalizeBadgeToneV3(src.default),
    active: normalizeBadgeToneV3(src.active),
    success: normalizeBadgeToneV3(src.success),
    warning: normalizeBadgeToneV3(src.warning),
    danger: normalizeBadgeToneV3(src.danger),
    neutral: normalizeBadgeToneV3(src.neutral),
    roundBtn: {
      bg: normalizePaintOrAuto(rbSrc.bg, 'auto', true),
      hoverBg: normalizePaintOrAuto(rbSrc.hoverBg, 'auto', true),
      activeBg: normalizePaintOrAuto(rbSrc.activeBg, 'auto', true),
      fg: normalizeColorOrAuto(rbSrc.fg, 'auto', true),
      border: normalizeColorOrAuto(rbSrc.border, 'auto', true),
      shadow: normalizeShadowOrAuto(rbSrc.shadow),
      hoverShadow: normalizeShadowOrAuto(rbSrc.hoverShadow),
      activeShadow: normalizeShadowOrAuto(rbSrc.activeShadow),
      size: clampAutoNum(rbSrc.size, 20, 32, 'auto'),
    },
    radius: clampAutoNum(src.radius, 0, 999, 'auto'),
    borderWidth: clampAutoNum(src.borderWidth, 0, 2, 'auto', 0.5),
    paddingX: clampAutoNum(src.paddingX, 2, 16, 'auto'),
    paddingY: clampAutoNum(src.paddingY, 0, 8, 'auto'),
    fontSize: clampAutoNum(src.fontSize, 9, 14, 'auto'),
    fontWeight: clampAutoNum(src.fontWeight, 400, 700, 'auto', 100),
  }
}

function normalizeLayoutV3(raw: unknown): ThemeLayoutV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const collapsedAlign: ThemeCollapsedAlign =
    src.collapsedAlign === 'space-evenly' ||
    src.collapsedAlign === 'space-between' ||
    src.collapsedAlign === 'center'
      ? src.collapsedAlign
      : 'auto'
  const topbarAlign: ThemeTopbarAlign =
    src.topbarAlign === 'space-between' ||
    src.topbarAlign === 'center' ||
    src.topbarAlign === 'flex-start' ||
    src.topbarAlign === 'space-evenly'
      ? src.topbarAlign
      : 'auto'
  return {
    // 历史 JSON 中的 expandedWidth / expandedMaxHeight / collapsedHeight / collapsedWidthScale 静默忽略，由显示缩放统一管控
    collapsedAlign,
    collapsedGap: clampAutoNum(src.collapsedGap, 4, 24, 'auto'),
    collapsedPaddingX: clampAutoNum(src.collapsedPaddingX, 8, 24, 'auto'),
    topbarHeight: clampAutoNum(src.topbarHeight, 28, 48, 'auto'),
    topbarPaddingX: clampAutoNum(src.topbarPaddingX, 0, 16, 'auto'),
    topbarPaddingY: clampAutoNum(src.topbarPaddingY, 0, 10, 'auto'),
    topbarIconSize: clampAutoNum(src.topbarIconSize, 12, 22, 'auto'),
    topbarGap: clampAutoNum(src.topbarGap, 0, 14, 'auto'),
    topbarAlign,
    topbarSlotRadius: clampAutoNum(src.topbarSlotRadius, 0, 999, 'auto'),
    settingsSidebarWidth: clampAutoNum(src.settingsSidebarWidth, 136, 260, 'auto'),
    settingsContentMaxWidth: clampAutoNum(src.settingsContentMaxWidth, 520, 1200, 'auto'),
    clipboardPopupPadding: clampAutoNum(src.clipboardPopupPadding, 4, 24, 'auto'),
    clipboardPopupRadius: clampAutoNum(src.clipboardPopupRadius, 0, 32, 'auto'),
    alttabCardWidth: clampAutoNum(src.alttabCardWidth, 140, 340, 'auto'),
    alttabCardHeight: clampAutoNum(src.alttabCardHeight, 96, 240, 'auto'),
    alttabColumns: clampAutoNum(src.alttabColumns, 2, 6, 'auto'),
    alttabGap: clampAutoNum(src.alttabGap, 4, 24, 'auto'),
    stickyPadding: clampAutoNum(src.stickyPadding, 4, 24, 'auto'),
    pinPadding: clampAutoNum(src.pinPadding, 0, 16, 'auto'),
    panelPaddingX: clampAutoNum(src.panelPaddingX, 8, 28, 'auto'),
    panelPaddingY: clampAutoNum(src.panelPaddingY, 4, 24, 'auto'),
    sectionGap: clampAutoNum(src.sectionGap, 4, 24, 'auto'),
    headingGap: clampAutoNum(src.headingGap, 2, 16, 'auto'),
    cardPaddingX: clampAutoNum(src.cardPaddingX, 6, 24, 'auto'),
    cardPaddingY: clampAutoNum(src.cardPaddingY, 4, 20, 'auto'),
    cardGap: clampAutoNum(src.cardGap, 4, 20, 'auto'),
    listRowGap: clampAutoNum(src.listRowGap, 0, 16, 'auto'),
    listRowPaddingX: clampAutoNum(src.listRowPaddingX, 4, 20, 'auto'),
    listRowPaddingY: clampAutoNum(src.listRowPaddingY, 2, 16, 'auto'),
    listRowMinHeight: clampAutoNum(src.listRowMinHeight, 28, 68, 'auto'),
    listRowColumnGap: clampAutoNum(src.listRowColumnGap, 4, 20, 'auto'),
    gridColumns: clampAutoNum(src.gridColumns, 3, 10, 'auto'),
    gridMinItemWidth: clampAutoNum(src.gridMinItemWidth, 36, 140, 'auto'),
    gridGap: clampAutoNum(src.gridGap, 2, 20, 'auto'),
    btnHeightSm: clampAutoNum(src.btnHeightSm, 20, 32, 'auto'),
    btnHeightMd: clampAutoNum(src.btnHeightMd, 24, 38, 'auto'),
    btnHeightLg: clampAutoNum(src.btnHeightLg, 28, 44, 'auto'),
    btnPaddingXSm: clampAutoNum(src.btnPaddingXSm, 4, 18, 'auto'),
    btnPaddingXMd: clampAutoNum(src.btnPaddingXMd, 6, 22, 'auto'),
    btnPaddingXLg: clampAutoNum(src.btnPaddingXLg, 8, 28, 'auto'),
    btnIconSize: clampAutoNum(src.btnIconSize, 20, 36, 'auto'),
    btnIconGap: clampAutoNum(src.btnIconGap, 2, 12, 'auto'),
    inputHeight: clampAutoNum(src.inputHeight, 24, 40, 'auto'),
    inputPaddingX: clampAutoNum(src.inputPaddingX, 6, 18, 'auto'),
    selectHeight: clampAutoNum(src.selectHeight, 24, 40, 'auto'),
    selectMenuPadding: clampAutoNum(src.selectMenuPadding, 2, 12, 'auto'),
    selectOptionHeight: clampAutoNum(src.selectOptionHeight, 24, 42, 'auto'),
    segHeight: clampAutoNum(src.segHeight, 22, 38, 'auto'),
    segPadding: clampAutoNum(src.segPadding, 1, 6, 'auto'),
    segThumbRadius: clampAutoNum(src.segThumbRadius, 0, 999, 'auto'),
    segThumbPaddingX: clampAutoNum(src.segThumbPaddingX, 4, 18, 'auto'),
    fontSizeTitle: clampAutoNum(src.fontSizeTitle, 12, 24, 'auto'),
    fontSizeSubtitle: clampAutoNum(src.fontSizeSubtitle, 11, 18, 'auto'),
    fontSizeBody: clampAutoNum(src.fontSizeBody, 11, 17, 'auto'),
    fontSizeMeta: clampAutoNum(src.fontSizeMeta, 9, 14, 'auto'),
    fontSizeMono: clampAutoNum(src.fontSizeMono, 10, 16, 'auto'),
    lineHeightBase: clampAutoNum(src.lineHeightBase, 1.15, 1.8, 'auto', 0.05),
  }
}

function normalizeMotionV3(raw: unknown): ThemeMotionV3 {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    durationScale: clampNum(src.durationScale, 0.3, 2.5, 1, 0.05),
    easeInteractive: normalizeCssEasingOrAuto(src.easeInteractive, 'auto'),
    easeSpring: normalizeCssEasingOrAuto(src.easeSpring, 'auto'),
    pressScale: clampAutoNum(src.pressScale, 0.9, 1, 'auto', 0.01),
    staggerMs: clampAutoNum(src.staggerMs, 0, 60, 'auto'),
  }
}

/** 深度合并纯对象（数组与标量直接覆盖，跳过 undefined 与原型污染键）。 */
export function deepMergePlain<T>(base: T, patch: Record<string, unknown> | undefined | null): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base
  const out: Record<string, unknown> =
    base && typeof base === 'object' && !Array.isArray(base)
      ? { ...(base as Record<string, unknown>) }
      : {}
  for (const [k, v] of Object.entries(patch)) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue
    if (v === undefined) continue
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const prev = out[k]
      out[k] = prev && typeof prev === 'object' && !Array.isArray(prev)
        ? deepMergePlain(prev, v as Record<string, unknown>)
        : deepMergePlain({}, v as Record<string, unknown>)
    } else {
      out[k] = Array.isArray(v) ? v.map((item) => (item && typeof item === 'object' && !Array.isArray(item) ? { ...(item as Record<string, unknown>) } : item)) : v
    }
  }
  return out as T
}

function sanitizeVariantOverlay(raw: unknown, fallbackTone: 'light' | 'dark'): ThemeVariantOverlay | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const overlay: ThemeVariantOverlay = {
    tone: src.tone === 'light' || src.tone === 'dark' ? src.tone : fallbackTone,
  }
  const paramsOut: Record<string, unknown> = {}
  if (src.params && typeof src.params === 'object' && !Array.isArray(src.params)) {
    Object.assign(paramsOut, src.params as Record<string, unknown>)
  }
  // 兼容扁平变体写法：把除保留字段外的顶层字段归入 params
  const reservedKeys = new Set(['tone', 'params', 'v3', 'customCss', 'variants', 'variantMode'])
  for (const [k, v] of Object.entries(src)) {
    if (!reservedKeys.has(k) && !k.startsWith('_') && v !== undefined) {
      if (!(k in paramsOut)) paramsOut[k] = v
    }
  }
  if (Object.keys(paramsOut).length > 0) {
    overlay.params = paramsOut
  }
  if (src.v3 && typeof src.v3 === 'object' && !Array.isArray(src.v3)) {
    const cleanV3 = { ...(src.v3 as Record<string, unknown>) }
    delete cleanV3.variants
    delete cleanV3.variantMode
    if (cleanV3.layout && typeof cleanV3.layout === 'object' && !Array.isArray(cleanV3.layout)) {
      const cleanLayout = { ...(cleanV3.layout as Record<string, unknown>) }
      delete cleanLayout.expandedWidth
      delete cleanLayout.expandedMaxHeight
      delete cleanLayout.collapsedHeight
      delete cleanLayout.collapsedWidthScale
      cleanV3.layout = cleanLayout
    }
    overlay.v3 = cleanV3
  }
  if (typeof src.customCss === 'string') {
    overlay.customCss = src.customCss.slice(0, MAX_CUSTOM_CSS_CHARS)
  } else if (src.customCss && typeof src.customCss === 'object' && !Array.isArray(src.customCss)) {
    const cc = src.customCss as Record<string, unknown>
    overlay.customCss = {
      ...(typeof cc.enabled === 'boolean' ? { enabled: cc.enabled } : {}),
      ...(typeof cc.css === 'string' ? { css: cc.css.slice(0, MAX_CUSTOM_CSS_CHARS) } : {}),
      ...(Array.isArray(cc.snippets) ? { snippets: normalizeCustomCssConfig({ enabled: true, css: '', snippets: cc.snippets }).snippets } : {}),
    }
  }
  if (!overlay.params && !overlay.v3 && !overlay.customCss) return undefined
  return overlay
}

function normalizeVariantsV3(raw: unknown): ThemeVariantsV3 | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const src = raw as Record<string, unknown>
  const light = sanitizeVariantOverlay(src.light, 'light')
  const dark = sanitizeVariantOverlay(src.dark, 'dark')
  if (!light && !dark) return undefined
  return {
    ...(light ? { light } : {}),
    ...(dark ? { dark } : {}),
  }
}

export function hasThemeVariants(v3: Pick<ThemeCustomV3, 'variants'> | null | undefined): boolean {
  return Boolean(v3?.variants && (v3.variants.light || v3.variants.dark))
}

export function resolveSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return true
  }
}

function normalizeShadowLayer(raw: unknown, fallback: ThemeShadowLayer): ThemeShadowLayer {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : fallback.enabled,
    x: clampNum(src.x, -24, 24, fallback.x),
    y: clampNum(src.y, -24, 48, fallback.y),
    blur: clampNum(src.blur, 0, 80, fallback.blur),
    spread: clampNum(src.spread, -12, 24, fallback.spread),
    color: normalizeHexStrict(src.color, fallback.color),
    opacity: clampNum(src.opacity, 0, 100, fallback.opacity),
    inset: typeof src.inset === 'boolean' ? src.inset : Boolean(fallback.inset),
  }
}

function normalizeShadowLayers(raw: unknown, fallback: ThemeShadowLayer[]): ThemeShadowLayer[] {
  if (!Array.isArray(raw)) return fallback.map((l) => ({ ...l }))
  return raw
    .slice(0, 6)
    .map((item, idx) => normalizeShadowLayer(item, fallback[idx] ?? createDefaultShadowLayer()))
}

function normalizeTextShadowLayer(
  raw: unknown,
  fallback: ThemeTextShadowLayer
): ThemeTextShadowLayer {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    x: clampNum(src.x, -4, 4, fallback.x),
    y: clampNum(src.y, -4, 4, fallback.y),
    blur: clampNum(src.blur, 0, 16, fallback.blur),
    color: normalizeHexStrict(src.color, fallback.color),
    opacity: clampNum(src.opacity, 0, 100, fallback.opacity),
  }
}

/** 归一化任意外部输入为安全完整的 ThemeCustomV3 结构。 */
export function normalizeThemeCustomV3(raw: unknown): ThemeCustomV3 {
  const d = createDefaultThemeCustomV3()
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}

  const zonesSrc =
    src.zones && typeof src.zones === 'object' ? (src.zones as Record<string, unknown>) : {}
  const zones = {} as Record<ThemeZoneId, ThemeZoneSpec>
  for (const id of THEME_ZONE_IDS) {
    zones[id] = normalizeZoneSpec(zonesSrc[id], d.zones[id])
  }

  const btnSrc =
    src.buttons && typeof src.buttons === 'object' ? (src.buttons as Record<string, unknown>) : {}
  const btnKindsSrc =
    btnSrc.kinds && typeof btnSrc.kinds === 'object'
      ? (btnSrc.kinds as Record<string, unknown>)
      : {}
  const kinds = {} as Record<ThemeButtonKind, Record<ThemeButtonState, ThemeButtonStateSpec>>
  for (const kind of THEME_BUTTON_KINDS) {
    const kindObj =
      btnKindsSrc[kind] && typeof btnKindsSrc[kind] === 'object'
        ? (btnKindsSrc[kind] as Record<string, unknown>)
        : {}
    kinds[kind] = {
      rest: normalizeButtonStateSpec(kindObj.rest),
      hover: normalizeButtonStateSpec(kindObj.hover),
      active: normalizeButtonStateSpec(kindObj.active),
      disabled: normalizeButtonStateSpec(kindObj.disabled),
    }
  }

  const typoSrc =
    src.typography && typeof src.typography === 'object'
      ? (src.typography as Record<string, unknown>)
      : {}
  const tsSrc =
    typoSrc.textShadow && typeof typoSrc.textShadow === 'object'
      ? (typoSrc.textShadow as Record<string, unknown>)
      : {}
  const fontSans: ThemeFontSansId = FONT_SANS_OPTIONS.some((o) => o.id === typoSrc.fontSans)
    ? (typoSrc.fontSans as ThemeFontSansId)
    : 'system'
  const fontMono: ThemeFontMonoId = FONT_MONO_OPTIONS.some((o) => o.id === typoSrc.fontMono)
    ? (typoSrc.fontMono as ThemeFontMonoId)
    : 'cascadia'
  const textShadowPreset: ThemeTextShadowPreset =
    tsSrc.preset === 'legible' ||
    tsSrc.preset === 'emboss' ||
    tsSrc.preset === 'glow' ||
    tsSrc.preset === 'custom'
      ? tsSrc.preset
      : 'none'

  const elevSrc =
    src.elevation && typeof src.elevation === 'object'
      ? (src.elevation as Record<string, unknown>)
      : {}
  const glassSrc =
    src.glass && typeof src.glass === 'object' ? (src.glass as Record<string, unknown>) : {}
  const ctrlSrc =
    src.controls && typeof src.controls === 'object'
      ? (src.controls as Record<string, unknown>)
      : {}
  const semSrc =
    src.semantic && typeof src.semantic === 'object'
      ? (src.semantic as Record<string, unknown>)
      : {}
  const iconSrc =
    src.icons && typeof src.icons === 'object' ? (src.icons as Record<string, unknown>) : {}
  const catSrc =
    iconSrc.categoryAccents && typeof iconSrc.categoryAccents === 'object'
      ? (iconSrc.categoryAccents as Record<string, unknown>)
      : {}
  const categoryAccents = {} as Record<ThemeCategoryId, string>
  for (const id of THEME_CATEGORY_IDS) {
    categoryAccents[id] = normalizeColorOrAuto(catSrc[id], 'auto')
  }

  const chartSrc =
    src.charts && typeof src.charts === 'object' ? (src.charts as Record<string, unknown>) : {}
  const rawColors = Array.isArray(chartSrc.colors) ? chartSrc.colors : []
  const colors = Array.from({ length: 10 }, (_, i) => normalizeColorOrAuto(rawColors[i], 'auto'))
  const rawRamp = Array.isArray(chartSrc.ramp) ? chartSrc.ramp : []
  const ramp = Array.from({ length: 5 }, (_, i) =>
    normalizeHexStrict(rawRamp[i], DEFAULT_GRAPHITE_CHART_RAMP[i])
  )

  const giSrc =
    src.globalImage && typeof src.globalImage === 'object'
      ? (src.globalImage as Record<string, unknown>)
      : {}
  const rawTextures = Array.isArray(src.textures) ? src.textures : []
  const textures: ThemeTextureLayerV3[] = [
    normalizeTextureLayer(rawTextures[0], d.textures[0]),
    normalizeTextureLayer(rawTextures[1], d.textures[1]),
  ]
  const effectsSrc =
    src.effects && typeof src.effects === 'object' ? (src.effects as Record<string, unknown>) : {}
  const variants = normalizeVariantsV3(src.variants)
  const variantMode: ThemeVariantMode =
    src.variantMode === 'light' ||
    src.variantMode === 'dark' ||
    src.variantMode === 'auto' ||
    src.variantMode === 'single'
      ? src.variantMode
      : variants
        ? 'auto'
        : 'single'

  return {
    baseTemplate: src.baseTemplate === 'acrylic' ? 'acrylic' : 'graphite',
    tone: src.tone === 'light' ? 'light' : 'dark',
    variantMode,
    ...(variants ? { variants } : {}),
    backdropAssetId: normalizeAssetIdSafe(src.backdropAssetId),
    globalGradient: normalizeGradientSpec(src.globalGradient, d.globalGradient),
    globalImage: {
      fit: normalizeZoneImageFit(giSrc.fit, 'cover'),
      posX: clampNum(giSrc.posX, 0, 100, 50),
      posY: clampNum(giSrc.posY, 0, 100, 50),
      scale: clampNum(giSrc.scale, 100, 200, 100),
      tintColor: normalizeColorOrAuto(giSrc.tintColor, 'auto'),
      tintOpacity: clampNum(giSrc.tintOpacity, 0, 60, 0),
    },
    textures,
    zones,
    buttons: {
      borderWidth: clampNum(btnSrc.borderWidth, 0, 2, 1, 0.5),
      radius: clampAutoNum(btnSrc.radius, 0, 999, 'auto'),
      activeBg: normalizePaintOrAuto(btnSrc.activeBg, 'auto', true),
      activeFg: normalizeColorOrAuto(btnSrc.activeFg, 'auto', true),
      activeBorder: normalizeColorOrAuto(btnSrc.activeBorder, 'auto', true),
      activeShadow: normalizeShadowOrAuto(btnSrc.activeShadow),
      specularColor: normalizeColorOrAuto(btnSrc.specularColor, 'auto', true),
      holdFillColor: normalizePaintOrAuto(btnSrc.holdFillColor, 'auto', true),
      holdFillFg: normalizeColorOrAuto(btnSrc.holdFillFg, 'auto', true),
      kinds,
    },
    typography: {
      fontSans,
      fontSansCustom: sanitizeCustomFontFamily(typoSrc.fontSansCustom),
      fontMono,
      fontWeightBase: clampNum(typoSrc.fontWeightBase, 300, 600, 400, 100),
      fontWeightStrong: clampNum(typoSrc.fontWeightStrong, 500, 800, 600, 100),
      letterSpacing: clampNum(typoSrc.letterSpacing, -2, 6, 0, 0.5),
      fontScale: clampNum(typoSrc.fontScale, 90, 115, 100, 1),
      numericTabular: typeof typoSrc.numericTabular === 'boolean' ? typoSrc.numericTabular : true,
      textOnAccent: normalizeColorOrAuto(typoSrc.textOnAccent, 'auto', true),
      textLink: normalizeColorOrAuto(typoSrc.textLink, 'auto', true),
      headingColor: normalizeColorOrAuto(typoSrc.headingColor, 'auto', true),
      tabColor: normalizeColorOrAuto(typoSrc.tabColor, 'auto', true),
      tabHoverColor: normalizeColorOrAuto(typoSrc.tabHoverColor, 'auto', true),
      tabActiveColor: normalizeColorOrAuto(typoSrc.tabActiveColor, 'auto', true),
      tabIndicatorColor: normalizeColorOrAuto(typoSrc.tabIndicatorColor, 'auto', true),
      tabIndicatorHeight: clampAutoNum(typoSrc.tabIndicatorHeight, 1, 4, 'auto'),
      badgeBg: normalizeColorOrAuto(typoSrc.badgeBg, 'auto', true),
      badgeColor: normalizeColorOrAuto(typoSrc.badgeColor, 'auto', true),
      inputTextColor: normalizeColorOrAuto(typoSrc.inputTextColor, 'auto', true),
      textShadow: {
        preset: textShadowPreset,
        body: normalizeTextShadowLayer(tsSrc.body, d.typography.textShadow.body),
        headingSync: typeof tsSrc.headingSync === 'boolean' ? tsSrc.headingSync : false,
        heading: normalizeTextShadowLayer(tsSrc.heading, d.typography.textShadow.heading),
        metricSync: typeof tsSrc.metricSync === 'boolean' ? tsSrc.metricSync : true,
        metric: normalizeTextShadowLayer(tsSrc.metric, d.typography.textShadow.metric),
      },
    },
    elevation: {
      shellBorderWidth: clampNum(elevSrc.shellBorderWidth, 0, 2, 1, 0.5),
      shellBorderStyle: normalizeBorderStyle(elevSrc.shellBorderStyle, 'solid'),
      cardBorderWidth: clampNum(elevSrc.cardBorderWidth, 0, 2, 1, 0.5),
      cardBorderStyle: normalizeBorderStyle(elevSrc.cardBorderStyle, 'solid'),
      shellShadowCustom: elevSrc.shellShadowCustom === true,
      shellShadowLayers: normalizeShadowLayers(
        elevSrc.shellShadowLayers,
        d.elevation.shellShadowLayers
      ),
      cardShadowCustom: elevSrc.cardShadowCustom === true,
      cardShadowLayers: normalizeShadowLayers(
        elevSrc.cardShadowLayers,
        d.elevation.cardShadowLayers
      ),
      popShadowCustom: elevSrc.popShadowCustom === true,
      popShadowLayers: normalizeShadowLayers(elevSrc.popShadowLayers, d.elevation.popShadowLayers),
      shellShadowCss: normalizeShadowOrAuto(elevSrc.shellShadowCss),
      collapsedShadowCss: normalizeShadowOrAuto(elevSrc.collapsedShadowCss),
      cardShadowCss: normalizeShadowOrAuto(elevSrc.cardShadowCss),
      cardHoverShadowCss: normalizeShadowOrAuto(elevSrc.cardHoverShadowCss),
      popShadowCss: normalizeShadowOrAuto(elevSrc.popShadowCss),
      wellShadowCss: normalizeShadowOrAuto(elevSrc.wellShadowCss),
      tileShadowStrength: clampAutoNum(elevSrc.tileShadowStrength, 0, 100, 'auto'),
      innerGlowColor: normalizeColorOrAuto(elevSrc.innerGlowColor, 'auto'),
      innerGlowSize: clampNum(elevSrc.innerGlowSize, 0, 24, 0),
      innerGlowOpacity: clampNum(elevSrc.innerGlowOpacity, 0, 60, 0),
      topSheenOpacity: clampAutoNum(elevSrc.topSheenOpacity, 0, 50, 'auto'),
      sheetInset: clampNum(elevSrc.sheetInset, 0, 12, 0),
      sheetColor: normalizeColorOrAuto(elevSrc.sheetColor, 'auto'),
      sheetOpacity: clampNum(elevSrc.sheetOpacity, 0, 100, 0),
    },
    radius: normalizeRadiusV3(src.radius),
    borders: normalizeBordersV3(src.borders),
    surfaces: normalizeSurfacesV3(src.surfaces),
    listRow: normalizeListRowV3(src.listRow),
    badges: normalizeBadgesV3(src.badges),
    layout: normalizeLayoutV3(src.layout),
    motion: normalizeMotionV3(src.motion),
    glass: {
      allowSeeThrough: glassSrc.allowSeeThrough === true,
      opacityFloor: clampNum(glassSrc.opacityFloor, 10, 100, 96),
      innerBlur: clampAutoNum(glassSrc.innerBlur, 0, 24, 'auto'),
    },
    controls: {
      switchTrackOff: normalizePaintOrAuto(ctrlSrc.switchTrackOff, 'auto', true),
      switchTrackOffOpacity: clampAutoNum(ctrlSrc.switchTrackOffOpacity, 0, 100, 'auto'),
      switchTrackOn: normalizePaintOrAuto(ctrlSrc.switchTrackOn, 'auto', true),
      switchKnobOff: normalizePaintOrAuto(ctrlSrc.switchKnobOff, 'auto', true),
      switchKnobOn: normalizePaintOrAuto(ctrlSrc.switchKnobOn, 'auto', true),
      switchGlow: clampNum(ctrlSrc.switchGlow, 0, 100, 0),
      sliderTrack: normalizePaintOrAuto(ctrlSrc.sliderTrack, 'auto', true),
      sliderFill: normalizePaintOrAuto(ctrlSrc.sliderFill, 'auto', true),
      sliderThumbBg: normalizePaintOrAuto(ctrlSrc.sliderThumbBg, 'auto', true),
      sliderThumbBorder: normalizeColorOrAuto(ctrlSrc.sliderThumbBorder, 'auto', true),
      sliderGlow: clampNum(ctrlSrc.sliderGlow, 0, 100, 32),
      segTrack: normalizePaintOrAuto(ctrlSrc.segTrack, 'auto', true),
      segThumb: normalizePaintOrAuto(ctrlSrc.segThumb, 'auto', true),
      segThumbText: normalizeColorOrAuto(ctrlSrc.segThumbText, 'auto', true),
      segTrackShadow: normalizeShadowOrAuto(ctrlSrc.segTrackShadow),
      segThumbShadow: normalizeShadowOrAuto(ctrlSrc.segThumbShadow),
      inputBg: normalizePaintOrAuto(ctrlSrc.inputBg, 'auto', true),
      inputFocusBg: normalizePaintOrAuto(ctrlSrc.inputFocusBg, 'auto', true),
      inputShadow: normalizeShadowOrAuto(ctrlSrc.inputShadow),
      inputFocusShadow: normalizeShadowOrAuto(ctrlSrc.inputFocusShadow),
      inputBorder: normalizeColorOrAuto(ctrlSrc.inputBorder, 'auto', true),
      inputBorderFocus: normalizeColorOrAuto(ctrlSrc.inputBorderFocus, 'auto', true),
      placeholderColor: normalizeColorOrAuto(ctrlSrc.placeholderColor, 'auto', true),
      caretColor: normalizeColorOrAuto(ctrlSrc.caretColor, 'auto', true),
      checkboxAccent: normalizeColorOrAuto(ctrlSrc.checkboxAccent, 'auto', true),
      scrollbarThumb: normalizeColorOrAuto(ctrlSrc.scrollbarThumb, 'auto', true),
      scrollbarThumbOpacity: clampAutoNum(ctrlSrc.scrollbarThumbOpacity, 5, 100, 'auto'),
      scrollbarThumbHover: normalizeColorOrAuto(ctrlSrc.scrollbarThumbHover, 'auto', true),
      scrollbarThumbHoverOpacity: clampAutoNum(ctrlSrc.scrollbarThumbHoverOpacity, 5, 100, 'auto'),
      scrollbarWidth: clampNum(ctrlSrc.scrollbarWidth, 3, 8, 5),
      focusRingColor: normalizeColorOrAuto(ctrlSrc.focusRingColor, 'auto', true),
      focusRingWidth: clampNum(ctrlSrc.focusRingWidth, 1, 3, 1.5, 0.5),
      focusRingOffset: clampNum(ctrlSrc.focusRingOffset, 0, 3, 1),
      selectionBg: normalizeColorOrAuto(ctrlSrc.selectionBg, 'auto', true),
      selectionBgOpacity: clampAutoNum(ctrlSrc.selectionBgOpacity, 5, 100, 'auto'),
      selectionFg: normalizeColorOrAuto(ctrlSrc.selectionFg, 'auto', true),
      select: normalizeSelectControlV3(ctrlSrc.select),
    },
    semantic: {
      tintSky: normalizeColorOrAuto(semSrc.tintSky, 'auto'),
      tintTeal: normalizeColorOrAuto(semSrc.tintTeal, 'auto'),
      tintViolet: normalizeColorOrAuto(semSrc.tintViolet, 'auto'),
      tintCyan: normalizeColorOrAuto(semSrc.tintCyan, 'auto'),
    },
    icons: {
      color: normalizeColorOrAuto(iconSrc.color, 'auto'),
      activeColor: normalizeColorOrAuto(iconSrc.activeColor, 'auto'),
      strokeScale: clampNum(iconSrc.strokeScale, 80, 130, 100),
      categoryAccentScope:
        iconSrc.categoryAccentScope === 'icon' || iconSrc.categoryAccentScope === 'icon+selected'
          ? iconSrc.categoryAccentScope
          : 'off',
      categoryAccents,
    },
    charts: {
      mode:
        chartSrc.mode === 'accent-ramp' || chartSrc.mode === 'custom'
          ? chartSrc.mode
          : 'semantic',
      colors,
      ramp,
      track: normalizeColorOrAuto(chartSrc.track, 'auto'),
      grid: normalizeColorOrAuto(chartSrc.grid, 'auto'),
      bar: normalizeColorOrAuto(chartSrc.bar, 'auto'),
      barDim: normalizeColorOrAuto(chartSrc.barDim, 'auto'),
    },
    effects: {
      edgeLight: normalizeEdgeLightV3(effectsSrc.edgeLight),
    },
    customCss: normalizeCustomCssConfig(src.customCss),
  }
}

/* ---------------- CSS 派生函数 ---------------- */

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexStrict(hex, '#000000').slice(1)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ]
}

function toRgba(hex: string, alpha01: number): string {
  const [r, g, b] = hexToRgbTuple(hex)
  const a = Math.max(0, Math.min(1, alpha01))
  return `rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`
}

function shiftHexLightness(hex: string, delta: number): string {
  const [r, g, b] = hexToRgbTuple(hex)
  const s = (c: number) => Math.max(0, Math.min(255, Math.round(c + delta)))
  return `#${[s(r), s(g), s(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`
}

/** 构造高级渐变 CSS（支持 linear / radial / conic / mesh 四种类型与多色标）。 */
export function buildAdvancedGradientCss(
  spec: ThemeGradientSpec,
  fallbackAlpha01?: number
): string {
  const stops = spec.stops.length >= 2 ? spec.stops : createDefaultGradientSpec().stops
  const sortedStops = [...stops].sort((a, b) => a.pos - b.pos)
  const stopText = sortedStops
    .map((s) => {
      const a = fallbackAlpha01 !== undefined ? Math.max(s.alpha / 100, fallbackAlpha01) : s.alpha / 100
      return `${toRgba(s.color, a)} ${s.pos}%`
    })
    .join(', ')

  if (spec.type === 'radial') {
    return `radial-gradient(${spec.shape} at ${spec.cx}% ${spec.cy}%, ${stopText})`
  }
  if (spec.type === 'conic') {
    const conicStops = sortedStops
      .map((s) => {
        const a = fallbackAlpha01 !== undefined ? Math.max(s.alpha / 100, fallbackAlpha01) : s.alpha / 100
        return `${toRgba(s.color, a)} ${Math.round(s.pos * 3.6)}deg`
      })
      .join(', ')
    return `conic-gradient(from ${spec.angle}deg at ${spec.cx}% ${spec.cy}%, ${conicStops})`
  }
  if (spec.type === 'mesh') {
    const pts =
      Array.isArray(spec.meshPoints) && spec.meshPoints.length >= 2
        ? spec.meshPoints.slice(0, 4)
        : sortedStops.slice(0, 4).map((s, idx) => {
            const [ax, ay] = DEFAULT_MESH_ANCHORS[idx % DEFAULT_MESH_ANCHORS.length]
            return { color: s.color, alpha: s.alpha, x: ax, y: ay, r: 68 }
          })
    return pts
      .map((pt) => {
        const a = fallbackAlpha01 !== undefined ? Math.max(pt.alpha / 100, fallbackAlpha01) : pt.alpha / 100
        return `radial-gradient(${pt.r}% ${pt.r}% at ${pt.x}% ${pt.y}%, ${toRgba(pt.color, a)} 0%, transparent 72%)`
      })
      .join(', ')
  }
  return `linear-gradient(${spec.angle}deg, ${stopText})`
}

/** 构造按钮单态阴影 CSS（支持 auto/none/soft/lifted/inset/neon/custom 7 档）。 */
export function buildButtonShadowCss(
  spec: ThemeButtonShadowSpec,
  accentHex: string,
  dangerHex: string,
  kind: ThemeButtonKind,
  highlightHex: string,
  highlightAlpha: number
): string {
  const tint = kind === 'danger' ? dangerHex : accentHex
  switch (spec.preset) {
    case 'none':
      return 'none'
    case 'soft':
      return `0 2px 8px rgba(0, 0, 0, 0.28), inset 0 1px 0 ${toRgba(highlightHex, Math.min(0.28, highlightAlpha + 0.06))}`
    case 'lifted':
      return `0 4px 14px rgba(0, 0, 0, 0.44), 0 1px 3px rgba(0, 0, 0, 0.34), inset 0 1px 0 ${toRgba(highlightHex, Math.min(0.35, highlightAlpha + 0.14))}`
    case 'inset':
      return 'inset 0 2px 4px rgba(0, 0, 0, 0.48), inset 0 -1px 0 rgba(255, 255, 255, 0.08)'
    case 'neon':
      return `0 0 12px ${toRgba(tint, 0.46)}, 0 0 4px ${toRgba(tint, 0.62)}, inset 0 1px 0 ${toRgba(highlightHex, 0.22)}`
    case 'custom': {
      if (spec.css) return spec.css
      const prefix = spec.inset ? 'inset ' : ''
      return `${prefix}${spec.x}px ${spec.y}px ${spec.blur}px ${spec.spread}px ${toRgba(spec.color, spec.opacity / 100)}`
    }
    case 'auto':
    default:
      if (kind === 'ghost' || kind === 'verb' || kind === 'icon') return 'none'
      return `inset 0 1px 0 ${toRgba(highlightHex, Math.min(0.24, highlightAlpha * 0.9))}`
  }
}

/** 构造按钮文字阴影 CSS（独立于全局文字阴影，解决浅色主按钮被全局阴影污染）。 */
export function buildButtonTextShadowCss(spec: ThemeButtonTextShadowSpec): string {
  if (!spec || spec === 'auto') return 'inherit'
  if (spec === 'none') return 'none'
  if (typeof spec === 'string') {
    const safe = sanitizeCssShadowString(spec)
    return safe ?? 'inherit'
  }
  return formatTextShadowLayer(spec)
}

function formatTextShadowLayer(layer: ThemeTextShadowLayer): string {
  if (layer.opacity <= 0) return 'none'
  return `${layer.x}px ${layer.y}px ${layer.blur}px ${toRgba(layer.color, layer.opacity / 100)}`
}

/** 构造正文 / 标题 / 数值三层文字阴影 CSS。 */
export function buildTextShadowSet(
  config: ThemeTextShadowConfig,
  accentHex: string
): { body: string; heading: string; metric: string; active: boolean } {
  switch (config.preset) {
    case 'legible':
      return {
        body: '0 1px 2px rgba(0, 0, 0, 0.68)',
        heading: '0 1px 3px rgba(0, 0, 0, 0.78), 0 0 1px rgba(0, 0, 0, 0.65)',
        metric: '0 1px 2px rgba(0, 0, 0, 0.72)',
        active: true,
      }
    case 'emboss':
      return {
        body: '0 -1px 0 rgba(0, 0, 0, 0.62), 0 1px 0 rgba(255, 255, 255, 0.14)',
        heading: '0 -1px 0 rgba(0, 0, 0, 0.72), 0 1px 0 rgba(255, 255, 255, 0.18)',
        metric: '0 -1px 0 rgba(0, 0, 0, 0.62), 0 1px 0 rgba(255, 255, 255, 0.14)',
        active: true,
      }
    case 'glow':
      return {
        body: `0 0 6px ${toRgba(accentHex, 0.35)}`,
        heading: `0 0 10px ${toRgba(accentHex, 0.55)}, 0 1px 2px rgba(0, 0, 0, 0.45)`,
        metric: `0 0 8px ${toRgba(accentHex, 0.48)}`,
        active: true,
      }
    case 'custom': {
      const body = formatTextShadowLayer(config.body)
      const heading = config.headingSync ? body : formatTextShadowLayer(config.heading)
      const metric = config.metricSync ? body : formatTextShadowLayer(config.metric)
      const active = body !== 'none' || heading !== 'none' || metric !== 'none'
      return { body, heading, metric, active }
    }
    case 'none':
    default:
      return { body: 'none', heading: 'none', metric: 'none', active: false }
  }
}

/** 将 0–6 层阴影对象数组拼装为标准 CSS box-shadow。 */
export function buildMultiLayerShadowCss(layers: readonly ThemeShadowLayer[]): string {
  const active = layers
    .filter((l) => l.enabled && l.opacity > 0)
    .slice(0, 6)
    .map((l) => {
      const prefix = l.inset ? 'inset ' : ''
      return `${prefix}${l.x}px ${l.y}px ${l.blur}px ${l.spread}px ${toRgba(l.color, l.opacity / 100)}`
    })
  return active.length > 0 ? active.join(', ') : 'none'
}

/** 解析无衬线字体栈（含自定义白名单校验）。 */
export function resolveFontSansStack(id: ThemeFontSansId, custom: string): string {
  if (id === 'custom') {
    const safe = sanitizeCustomFontFamily(custom)
    if (safe) {
      return `${safe}, 'Noto Sans SC', 'Microsoft YaHei UI', system-ui, sans-serif`
    }
  }
  const hit = FONT_SANS_OPTIONS.find((o) => o.id === id)
  return hit ? hit.stack : FONT_SANS_OPTIONS[0].stack
}

/** 解析等宽字体栈。 */
export function resolveFontMonoStack(id: ThemeFontMonoId): string {
  const hit = FONT_MONO_OPTIONS.find((o) => o.id === id)
  return hit ? hit.stack : FONT_MONO_OPTIONS[0].stack
}

/** 根据强调色生成 10 级明度阶梯（用于图表 accent-ramp 模式）。 */
export function buildAccentChartRamp(accentHex: string): string[] {
  const deltas = [54, 38, 22, 8, -4, -18, -32, -46, -60, -74]
  return deltas.map((d) => shiftHexLightness(accentHex, d))
}

/** 根据填充模式计算 CSS background-size 与 background-repeat。 */
export function resolveImageFitCss(fit: ThemeZoneImageFit): { size: string; repeat: string } {
  switch (fit) {
    case 'contain':
      return { size: 'contain', repeat: 'no-repeat' }
    case 'tile':
      return { size: 'auto', repeat: 'repeat' }
    case 'stretch':
      return { size: '100% 100%', repeat: 'no-repeat' }
    case 'cover':
    default:
      return { size: 'cover', repeat: 'no-repeat' }
  }
}

/** 收集 v3 结构中引用的全部唯一合法 assetId（含主壁纸、分区图片与图片型纹理叠层）。 */
export function collectReferencedAssetIds(v3: ThemeCustomV3): string[] {
  const ids = new Set<string>()
  if (isValidThemeAssetId(v3.backdropAssetId)) ids.add(v3.backdropAssetId)
  for (const zone of THEME_ZONE_IDS) {
    const aid = v3.zones[zone]?.assetId
    if (isValidThemeAssetId(aid)) ids.add(aid)
  }
  for (const layer of v3.textures ?? []) {
    if (layer?.kind === 'image' && isValidThemeAssetId(layer.assetId)) {
      ids.add(layer.assetId)
    }
  }
  return [...ids]
}

/** 静态枚举所有 v3 新增 CSS 自定义属性，确保禁用主题时 100% 零残留清理。 */
export const V3_CUSTOM_CSS_KEYS: readonly string[] = [
  /* 语义补齐 */
  '--tint-sky',
  '--tint-sky-weak',
  '--tint-sky-border',
  '--tint-teal',
  '--tint-teal-weak',
  '--tint-teal-border',
  '--tint-violet',
  '--tint-violet-weak',
  '--tint-violet-border',
  '--tint-cyan',
  '--tint-cyan-weak',
  '--tint-cyan-border',
  /* 玻璃与页内模糊 */
  '--custom-inner-blur',
  '--custom-highlight-color',
  '--custom-top-sheen-alpha',
  /* 全局图片增强 */
  '--custom-bg-image-pos',
  '--custom-bg-image-repeat',
  '--custom-bg-image-tint',
  /* 5 大分区独立背景变量（5 × 11 = 55 个） */
  ...THEME_ZONE_IDS.flatMap((z) => [
    `--z-${z}-bg`,
    `--z-${z}-grad`,
    `--z-${z}-img`,
    `--z-${z}-img-size`,
    `--z-${z}-img-pos`,
    `--z-${z}-img-repeat`,
    `--z-${z}-img-opacity`,
    `--z-${z}-img-dim`,
    `--z-${z}-img-filter`,
    `--z-${z}-img-scale`,
    `--z-${z}-tint`,
  ]),
  /* 按钮共享与六类四态 */
  '--btn-bw',
  '--btn-radius',
  '--btn-active-bg',
  '--btn-active-fg',
  '--btn-active-bd',
  '--btn-active-sh',
  '--btn-specular-color',
  '--btn-hold-fill',
  '--btn-hold-fill-fg',
  ...THEME_BUTTON_KINDS.flatMap((k) =>
    THEME_BUTTON_STATES.flatMap((s) => [
      `--btn-${k}-${s}-bg`,
      `--btn-${k}-${s}-fg`,
      `--btn-${k}-${s}-bd`,
      `--btn-${k}-${s}-sh`,
      `--btn-${k}-${s}-tsh`,
    ])
  ),
  /* 细粒度独立圆角 */
  '--r-input',
  '--r-select',
  '--r-checkbox',
  '--r-segmented',
  '--r-scrollbar',
  /* 细粒度独立边框与表面 */
  '--shell-bs',
  '--card-bd',
  '--input-bw',
  '--input-bs',
  '--input-fg',
  '--menu-bd',
  '--menu-bw',
  '--menu-bs',
  '--seg-bd',
  '--seg-bw',
  '--seg-bs',
  '--island-topbar-bg',
  '--island-topbar-bd',
  '--settings-sidebar-bg',
  '--settings-header-bg',
  '--settings-header-bd',
  '--win-clip-bg',
  '--win-alttab-bg',
  '--win-sticky-bg',
  '--win-preview-bg',
  '--custom-card-hover-bg',
  '--card-hover-shadow',
  '--well-shadow',
  '--topbar-slot-bg',
  '--topbar-slot-hover-bg',
  '--topbar-slot-active-bg',
  '--topbar-slot-shadow',
  '--topbar-slot-active-shadow',
  '--seg-track-shadow',
  '--input-focus-bg',
  '--input-shadow',
  '--input-focus-shadow',
  /* 列表行材质与左侧状态竖条 */
  '--row-bg',
  '--row-hover-bg',
  '--row-active-bg',
  '--row-bd',
  '--row-hover-bd',
  '--row-active-bd',
  '--row-bw',
  '--row-radius',
  '--row-shadow',
  '--row-hover-shadow',
  '--row-active-shadow',
  '--row-accent-w',
  '--row-accent-h',
  '--row-accent-r',
  '--row-accent-x',
  '--row-accent-color',
  '--row-accent-active-color',
  /* 微拟物小胶囊 / 徽章 / 圆形微按钮 */
  ...(['default', 'active', 'success', 'warning', 'danger', 'neutral'] as const).flatMap((t) => [
    `--badge-${t}-bg`,
    `--badge-${t}-fg`,
    `--badge-${t}-bd`,
    `--badge-${t}-sh`,
    `--badge-${t}-tsh`,
  ]),
  '--badge-radius',
  '--badge-bw',
  '--badge-px',
  '--badge-py',
  '--badge-fs',
  '--badge-fw',
  '--round-btn-bg',
  '--round-btn-hover-bg',
  '--round-btn-active-bg',
  '--round-btn-fg',
  '--round-btn-bd',
  '--round-btn-sh',
  '--round-btn-hover-sh',
  '--round-btn-active-sh',
  '--round-btn-size',
  /* 全放开排版布局与尺寸变量（灵动岛整体宽高由显示缩放统一管控） */
  '--layout-collapsed-align',
  '--layout-collapsed-gap',
  '--layout-collapsed-px',
  '--layout-topbar-h',
  '--layout-topbar-px',
  '--layout-topbar-py',
  '--layout-topbar-icon-size',
  '--layout-topbar-gap',
  '--layout-topbar-align',
  '--layout-topbar-slot-r',
  '--layout-settings-sidebar-w',
  '--layout-settings-content-max-w',
  '--layout-clip-popup-pad',
  '--layout-clip-popup-r',
  '--layout-alttab-card-w',
  '--layout-alttab-card-h',
  '--layout-alttab-cols',
  '--layout-alttab-gap',
  '--layout-sticky-pad',
  '--layout-pin-pad',
  '--layout-panel-px',
  '--layout-panel-py',
  '--layout-section-gap',
  '--layout-heading-gap',
  '--layout-card-px',
  '--layout-card-py',
  '--layout-card-gap',
  '--layout-row-gap',
  '--layout-row-px',
  '--layout-row-py',
  '--layout-row-min-h',
  '--layout-row-col-gap',
  '--layout-grid-cols',
  '--layout-grid-min-w',
  '--layout-grid-gap',
  '--layout-btn-h-sm',
  '--layout-btn-h-md',
  '--layout-btn-h-lg',
  '--layout-btn-px-sm',
  '--layout-btn-px-md',
  '--layout-btn-px-lg',
  '--layout-btn-icon-size',
  '--layout-btn-icon-gap',
  '--layout-input-h',
  '--layout-input-px',
  '--layout-select-h',
  '--layout-select-menu-pad',
  '--layout-select-opt-h',
  '--layout-seg-h',
  '--layout-seg-pad',
  '--layout-seg-thumb-r',
  '--layout-seg-thumb-px',
  '--layout-fs-title',
  '--layout-fs-subtitle',
  '--layout-fs-body',
  '--layout-fs-meta',
  '--layout-fs-mono',
  '--layout-line-height',
  /* 动效曲线与错峰间隔 */
  '--ease-out',
  '--ease-enter',
  '--ease',
  '--ease-spring-soft',
  '--ease-spring',
  '--seg-ease',
  '--motion-stagger-ms',
  /* 细粒度文字色与页签/徽章 */
  '--text-heading',
  '--tab-fg',
  '--tab-hover-fg',
  '--tab-active-fg',
  '--tab-indicator-color',
  '--tab-indicator-h',
  '--badge-bg',
  '--badge-fg',
  /* 下拉框 & 弹层专属令牌 */
  '--select-bg',
  '--select-hover-bg',
  '--select-open-bg',
  '--select-fg',
  '--select-tsh',
  '--select-bd',
  '--select-open-bd',
  '--select-bw',
  '--select-bs',
  '--select-radius',
  '--select-shadow',
  '--select-chev-color',
  '--select-menu-bg',
  '--select-menu-bd',
  '--select-menu-bw',
  '--select-menu-bs',
  '--select-menu-radius',
  '--select-menu-shadow',
  '--select-opt-hover-bg',
  '--select-opt-hover-bd',
  '--select-opt-hover-radius',
  '--select-opt-selected-bg',
  '--select-opt-selected-fg',
  '--select-opt-selected-ring',
  '--select-opt-check-color',
  /* 字体与文字阴影 */
  '--font-sans',
  '--font-mono',
  '--fw-base',
  '--fw-strong',
  '--tracking',
  '--text-link',
  '--custom-text-shadow',
  '--custom-heading-shadow',
  '--custom-metric-shadow',
  /* 立体层次与内衬片 */
  '--shell-bw',
  '--card-bw',
  '--card-bs',
  '--tile-shadow',
  '--tile-hover-shadow',
  '--inner-glow',
  '--sheet-inset',
  '--sheet-bg',
  '--sheet-radius',
  /* 全控件定制 */
  '--switch-track-off',
  '--switch-track-on',
  '--switch-knob-off',
  '--switch-knob-on',
  '--switch-glow',
  '--slider-track',
  '--slider-fill',
  '--slider-knob-bg',
  '--slider-knob-border',
  '--slider-glow',
  '--seg-track',
  '--seg-thumb',
  '--seg-thumb-fg',
  '--input-bg',
  '--input-bd',
  '--input-bd-focus',
  '--placeholder',
  '--caret-color',
  '--checkbox-accent',
  '--scrollbar-thumb',
  '--scrollbar-thumb-hover',
  '--scrollbar-w',
  '--focus-ring',
  '--focus-ring-w',
  '--focus-ring-offset',
  '--selection-bg',
  '--selection-fg',
  /* 图标与 10 分类强调色 */
  '--icon',
  '--icon-active',
  '--icon-stroke-scale',
  ...THEME_CATEGORY_IDS.flatMap((c) => [`--cat-${c}`, `--cat-${c}-weak`]),
  /* 图表色板 */
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--chart-6',
  '--chart-7',
  '--chart-8',
  '--chart-9',
  '--chart-10',
  '--chart-ramp-1',
  '--chart-ramp-2',
  '--chart-ramp-3',
  '--chart-ramp-4',
  '--chart-ramp-5',
  '--chart-track',
  '--chart-grid',
  '--chart-bar',
  '--chart-bar-dim',
  /* P2：全局字号缩放、质感叠层、高级渐变微动与防色带 */
  '--font-scale',
  '--tx-1-img',
  '--tx-1-opacity',
  '--tx-1-size',
  '--tx-1-blend',
  '--tx-2-img',
  '--tx-2-opacity',
  '--tx-2-size',
  '--tx-2-blend',
  '--custom-dither-img',
  ...THEME_ZONE_IDS.map((z) => `--z-${z}-flow-dur`),
] as const

/** 禁用主题时需同步清理的全部自定义 data-* 属性名（camelCase，对应 dataset）。 */
export const V3_CUSTOM_DATASET_KEYS: readonly string[] = [
  'zoneCollapsed',
  'zoneExpanded',
  'zoneSettings',
  'zonePopover',
  'zoneWindows',
  'zoneFlowCollapsed',
  'zoneFlowExpanded',
  'zoneFlowSettings',
  'zoneFlowPopover',
  'zoneFlowWindows',
  'tx1Collapsed',
  'tx1Expanded',
  'tx1Settings',
  'tx1Popover',
  'tx1Windows',
  'tx2Collapsed',
  'tx2Expanded',
  'tx2Settings',
  'tx2Popover',
  'tx2Windows',
  'gradDither',
  'customEdgeLight',
  'textShadowActive',
  'sheetActive',
  'iconColorCustom',
  'iconStrokeCustom',
  'catAccent',
  'tabularNums',
  'customTone',
  'headingColorCustom',
  'badgeCustom',
  'winClipCustom',
  'winAlttabCustom',
  'winStickyCustom',
  'winPreviewCustom',
  'customVariantMode',
  'dhlRowSurface',
  'dhlRowAccentBar',
  'badgesV2',
  'layoutCustom',
  'topbarSurface',
] as const
