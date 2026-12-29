/**
 * 主题自定义参数公共类型与存储常量。
 *
 * 本文件处于 theme-custom 子模块的依赖底层（零内部依赖），
 * 仅引用外部类型模块，供 registry、presetsData、runtimeState、applyVars、importExport、presetStore 单向依赖。
 */
import type { ThemeAssetExportEntry, ThemeAssetRecord } from '@/lib/themeAssets'
import type { ThemeCustomV3 } from '@/lib/themeCustomV3'

export type ThemeBgMode = 'solid' | 'gradient' | 'image'
export type ThemeBgImageFit = 'cover' | 'contain'

export type ThemeParamGroupId =
  | 'surface'
  | 'border'
  | 'typography'
  | 'semantic'
  | 'radius'
  | 'capsule'
  | 'motion'
  | 'backdrop'

export type ThemeParamFormat = 'boolean' | 'hex' | 'number' | 'enum' | 'dataUrl'

export interface ThemeCustomVars {
  /* ---------- 1. 表面与材质（Surface & Material） ---------- */
  /** 是否启用自定义参数覆盖 */
  enabled: boolean
  /** 纯色模式：壳体背景主色（#RRGGBB） */
  bgColor: string
  /** 纯色模式：壳体不透明度（10–100%） */
  bgOpacity: number
  /** 磨砂模糊半径（0–32px） */
  blur: number
  /** 背景饱和度（100–220%） */
  saturate: number
  /** 页面/全局基础底色 */
  pageBgColor: string
  /** 卡片层底色（第二层） */
  cardColor: string
  /** 卡片层不透明度（0–100%） */
  cardOpacity: number
  /** 内凹槽/搜索框/侧栏底色 */
  wellColor: string
  /** 内凹槽不透明度（0–100%） */
  wellOpacity: number
  /** 芯片/次级按钮底色（第三层） */
  chipColor: string
  /** 芯片不透明度（0–100%） */
  chipOpacity: number
  /** 悬停态底色 */
  hoverColor: string
  /** 悬停态不透明度（0–100%） */
  hoverOpacity: number
  /** 选中态底色 */
  selectedColor: string
  /** 选中态不透明度（0–100%） */
  selectedOpacity: number
  /** 弹层菜单与抽屉底色 */
  popBgColor: string
  /** 弹层菜单不透明度（30–100%） */
  popBgOpacity: number

  /* ---------- 2. 边框、描边与高光阴影（Border, Rim & Elevation） ---------- */
  /** 边框与外壳描边基础色 */
  borderColor: string
  /** 外壳描边 / 刘海描边透明度（0–60%） */
  borderOpacity: number
  /** 主分割线透明度（0–50%） */
  lineOpacity: number
  /** 强描边透明度（0–80%） */
  lineStrongOpacity: number
  /** 顶部内高光颜色 */
  highlightColor: string
  /** 顶部内高光强度（0–50%） */
  highlightOpacity: number
  /** 外投影强度（0–100%） */
  shadowStrength: number

  /* ---------- 3. 文字与排版层级（Typography & Ink） ---------- */
  /** 主文字色 */
  textPrimary: string
  /** 次级文字色 */
  textSecondary: string
  /** 弱提示文字色 */
  textTertiary: string

  /* ---------- 4. 强调色与语义状态（Accent & Semantic） ---------- */
  /** 主强调色 */
  accentColor: string
  /** 成功/直连绿 */
  successColor: string
  /** 警示/等待琥珀 */
  warningColor: string
  /** 危险/报错红 */
  dangerColor: string
  /** 音量条填充色 */
  volumeFillColor: string

  /* ---------- 5. 圆角几何体系（Radius） ---------- */
  /** 展开面板与窗口外框圆角（8–28px） */
  radiusPop: number
  /** 收起态悬浮胶囊圆角（6–24px） */
  radiusBar: number
  /** 卡片容器圆角（4–20px） */
  radiusCard: number
  /** 磁贴与列表项圆角（2–16px） */
  radiusTile: number
  /** 芯片与小控件圆角（2–16px） */
  radiusChip: number

  /* ---------- 6. 收起态胶囊微件（Collapsed Capsule） ---------- */
  /** 胶囊进度/开关轨道底色 */
  capsuleTrackColor: string
  /** 胶囊轨道不透明度（4–60%） */
  capsuleTrackOpacity: number
  /** 胶囊内微芯片底色 */
  capsuleChipColor: string
  /** 胶囊微芯片不透明度（0–60%） */
  capsuleChipOpacity: number
  /** 胶囊分隔线颜色 */
  capsuleDividerColor: string
  /** 胶囊分隔线不透明度（4–60%） */
  capsuleDividerOpacity: number
  /** 胶囊底缘拉条颜色 */
  capsuleGripColor: string
  /** 胶囊底缘拉条不透明度（5–70%） */
  capsuleGripOpacity: number
  /** 胶囊瞬态回执扫光色 */
  capsuleSheenColor: string
  /** 胶囊扫光不透明度（0–60%） */
  capsuleSheenOpacity: number
  /** 拖放投放舱底色 */
  capsuleDropColor: string
  /** 拖放投放舱底色不透明度（0–50%） */
  capsuleDropOpacity: number
  /** 拖放投放舱虚线边框色 */
  capsuleDropBorderColor: string
  /** 拖放投放舱边框不透明度（5–80%） */
  capsuleDropBorderOpacity: number

  /* ---------- 7. 交互动效手感（Motion & Tactile） ---------- */
  /** 快速过渡时长（40–300ms） */
  durFastMs: number
  /** 常规过渡时长（80–450ms） */
  durMs: number
  /** 分段滑块切换时长（80–450ms） */
  segDurMs: number
  /** 面板入场时长（60–360ms） */
  panelEnterDurMs: number
  /** 按钮按压缩放比例（90–100%） */
  btnPressScale: number

  /* ---------- 8. 背景与氛围（Backdrop & Mood） ---------- */
  /** 背景模式：纯色 / 渐变 / 图片 */
  bgMode: ThemeBgMode
  /** 渐变起始色 */
  gradientStart: string
  /** 是否启用渐变中间色 */
  gradientUseMid: boolean
  /** 渐变中间色 */
  gradientMid: string
  /** 渐变结束色 */
  gradientEnd: string
  /** 渐变角度（0–360°） */
  gradientAngle: number
  /** 渐变不透明度（10–100%） */
  gradientOpacity: number
  /** 图片模式压缩后的 Data URL */
  bgImageDataUrl: string
  /** 背景图填充方式 */
  bgImageFit: ThemeBgImageFit
  /** 图片不透明度（10–100%） */
  bgImageOpacity: number
  /** 图片暗化遮罩（0–85%） */
  bgImageDim: number
  /** 图片独立模糊半径（0–24px） */
  bgImageBlur: number
}

export interface ThemeParamGroupMeta {
  id: ThemeParamGroupId
  label: string
}

export interface ThemeParamMeta<K extends keyof ThemeCustomVars = keyof ThemeCustomVars> {
  key: K
  group: ThemeParamGroupId
  label: string
  format: ThemeParamFormat
  cssVars: readonly string[]
  usedIn: string
  unit?: string
  range?: readonly [number, number]
  step?: number
  options?: readonly string[]
}

export interface ThemeExportItem {
  label: string
  value: string | number | boolean
  cssVars: readonly string[]
  usedIn: string
  format: ThemeParamFormat
  unit?: string
  range?: readonly [number, number]
  options?: readonly string[]
  note?: string
}

export interface ThemeExportGroup {
  label: string
  items: Record<string, ThemeExportItem>
}

export interface ThemeAiExportDocument {
  _aiGuide: {
    purpose: string
    strictRules: readonly string[]
    colorFormats: string
    autoActivateHint: string
    examples: Record<string, unknown>
    outputFormat: string
  }
  _docs: {
    params: Record<string, string>
    v3: Record<string, string>
  }
  schemaVersion: 3
  app: 'DesktopHub-Lite'
  exportedAt: string
  baseTemplate: 'graphite' | 'acrylic'
  tone: 'dark' | 'light'
  variantMode?: ThemeCustomV3['variantMode']
  presetName?: string
  params: ThemeCustomVars
  v3: Omit<ThemeCustomV3, 'customCss'> & {
    customCss: {
      enabled?: boolean
      css: string
      snippets: ThemeCustomV3['customCss']['snippets']
    }
  }
}

export interface ThemeExportDocumentV3 {
  schemaVersion: 3
  app: 'DesktopHub-Lite'
  exportedAt: string
  baseTheme: string
  origin: string
  baseTemplate: 'graphite' | 'acrylic'
  tone: 'dark' | 'light'
  variantMode?: ThemeCustomV3['variantMode']
  variants?: ThemeCustomV3['variants']
  presetName?: string
  groups: Record<ThemeParamGroupId, ThemeExportGroup>
  params: ThemeCustomVars
  v3: ThemeCustomV3
  assets: Record<string, ThemeAssetExportEntry>
}

export type ThemeExportDocumentV2 = ThemeExportDocumentV3

export const THEME_CUSTOM_VARS_STORAGE_KEY = 'dh-theme-custom-vars-v1'
export const THEME_CUSTOM_V3_STORAGE_KEY = 'dh-theme-custom-v3-v1'
export const THEME_CUSTOM_BG_IMAGE_STORAGE_KEY = 'dh-theme-custom-bg-image-v1'
export const THEME_CUSTOM_PRESETS_STORAGE_KEY = 'desktophub-lite-theme-custom-presets-v1'
export const THEME_CUSTOM_PRESET_BG_PREFIX = 'desktophub-lite-theme-custom-preset-bg-v1:'
export const THEME_CUSTOM_MIGRATED_STORAGE_KEY = 'desktophub-lite-theme-custom-migrated-v1'
export const THEME_CUSTOM_SYNC_DEBOUNCE_MS = 120

/** 内部跨窗口同步事件名与发送端唯一标识（不从聚合入口向外暴露） */
export const THEME_CUSTOM_VARS_EVENT = 'theme-custom-vars-changed'
export const WINDOW_SYNC_SENDER_ID = `theme-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export type ThemeCustomPresetSource = 'imported' | 'saved' | 'migrated' | 'builtin'

export interface ThemeCustomPreset {
  id: string
  name: string
  vars: ThemeCustomVars
  v3?: ThemeCustomV3
  updatedAt: number
  source: ThemeCustomPresetSource
  /** 预设卡片可选形态标签（如「精工凹槽」「浅/深双色」） */
  badgeLabel?: string
  /** 预设四色预览条：[底板, 凹槽/卡片, 凸起按键, 强调色] */
  swatches?: readonly [string, string, string, string]
}

export interface ThemeCustomPresetStore {
  activePresetId: string | null
  presets: ThemeCustomPreset[]
}

/** 内部跨窗口同步载荷类型（不从聚合入口向外暴露） */
export interface ThemeCustomSyncPayload {
  senderId: string
  vars: ThemeCustomVars
  v3?: ThemeCustomV3
  bgImageInStorage: boolean
  /** 仅在引用资产集合变化或离散切图/切预设/更新预设时附带，用于跨 WebView 零延迟同步 */
  inlineAssets?: ThemeAssetRecord[]
}

export interface ThemeGradientPreset {
  id: string
  label: string
  start: string
  mid?: string
  end: string
  angle: number
  opacity: number
}

export interface SaveThemeCustomResult {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
}

export interface SaveThemeCustomOptions {
  /** 为 true 时立即持久化并跨窗广播（用于开关、模板、图片上传、导入等离散操作） */
  immediate?: boolean
  /** 为 true 时强制在跨窗广播载荷中附带当前引用的图片资产记录 */
  forceInlineAssets?: boolean
  /** 同步写入的 v3 扩展状态（缺省沿用当前内存态） */
  v3?: ThemeCustomV3
  /** 延迟防抖落盘时若触发存储配额警告的回调 */
  onStorageWarning?: (warning: string) => void
}

export interface ExportThemeJsonOptions {
  baseTheme?: string
  presetName?: string
  now?: Date
  v3?: ThemeCustomV3
  assets?: Record<string, ThemeAssetExportEntry>
}

export interface ParsedThemeImportDocument {
  schemaVersion: 1 | 2 | 3
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  assets: Record<string, ThemeAssetExportEntry>
}

export interface CompressedBgImage {
  dataUrl: string
  width: number
  height: number
  bytes: number
}
