/**
 * 主题外观全量自定义参数（单一权威元数据注册表 + 跨窗口实时同步 + 自说明 JSON 导出/导入）。
 *
 * 设计要点：
 * 1. THEME_PARAM_REGISTRY 是全部 69 个基础参数的唯一事实源，统一驱动默认值、范围归一化、UI 控件元数据与导出 JSON 标注。
 * 2. 100% 向后兼容旧版 v1 / v2 字段名与存储键，并扩展至 schemaVersion: 3（分区背景、按钮四态阴影、文字阴影、立体层次、控件、图标、图表、透底保护）。
 * 3. 图片资产经 themeAssets.ts 统一校验魔数与 SHA-256 去重：导出 JSON 的 assets 表仅存一份 base64，彻底消除体积翻倍与静默丢图。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'
import {
  MAX_THEME_JSON_CHARS,
  getCachedThemeAssetSync,
  hydrateThemeAssets,
  isValidThemeAssetId,
  parseImageDataUrl,
  putCachedThemeAssetSync,
  saveThemeAssetFromDataUrl,
  saveThemeAssetFromExportEntry,
  toThemeAssetExportEntry,
  type ThemeAssetExportEntry,
} from '@/lib/themeAssets'
import {
  DEFAULT_EXPENSE_CHART_COLORS,
  DEFAULT_GRAPHITE_CHART_RAMP,
  DEFAULT_THEME_CUSTOM_V3,
  DEFAULT_TINT_SEMANTIC_HEX,
  THEME_BUTTON_KINDS,
  THEME_BUTTON_STATES,
  THEME_CATEGORY_IDS,
  THEME_ZONE_IDS,
  V3_CUSTOM_CSS_KEYS,
  V3_CUSTOM_DATASET_KEYS,
  buildAccentChartRamp,
  buildAdvancedGradientCss,
  buildButtonShadowCss,
  buildMultiLayerShadowCss,
  buildTextShadowSet,
  collectReferencedAssetIds,
  createDefaultThemeCustomV3,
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

export * from '@/lib/themeCustomV3'
export type { ThemeAssetExportEntry } from '@/lib/themeAssets'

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

export interface ThemeExportDocumentV3 {
  schemaVersion: 3
  app: 'DesktopHub-Lite'
  exportedAt: string
  baseTheme: string
  origin: string
  baseTemplate: 'graphite' | 'acrylic'
  tone: 'dark' | 'light'
  presetName?: string
  groups: Record<ThemeParamGroupId, ThemeExportGroup>
  params: ThemeCustomVars
  v3: ThemeCustomV3
  assets: Record<string, ThemeAssetExportEntry>
}

export type ThemeExportDocumentV2 = ThemeExportDocumentV3

export const THEME_PARAM_GROUPS: readonly ThemeParamGroupMeta[] = [
  { id: 'surface', label: '表面与材质' },
  { id: 'border', label: '边框、描边与高光阴影' },
  { id: 'typography', label: '文字与排版层级' },
  { id: 'semantic', label: '强调色与语义状态' },
  { id: 'radius', label: '圆角几何体系' },
  { id: 'capsule', label: '收起态胶囊微件' },
  { id: 'motion', label: '交互动效手感' },
  { id: 'backdrop', label: '背景与氛围' },
] as const

/** 单一权威参数元数据注册表：编译期强制覆盖 ThemeCustomVars 的每一个字段 */
export const THEME_PARAM_REGISTRY: { [K in keyof ThemeCustomVars]: ThemeParamMeta<K> } = {
  /* ---------- 1. 表面与材质 ---------- */
  enabled: {
    key: 'enabled',
    group: 'surface',
    label: '启用自定义外观',
    format: 'boolean',
    cssVars: ['--custom-shell-bg', '--custom-shell-blur'],
    usedIn: '全局自定义主题总开关，控制是否向全部窗口根节点挂载 data-theme-custom 覆盖变量',
  },
  bgColor: {
    key: 'bgColor',
    group: 'surface',
    label: '壳体主背景色',
    format: 'hex',
    cssVars: [
      '--custom-shell-bg',
      '--custom-shell-grad',
      '--custom-shell-pop-bg',
      '--custom-shell-pop-grad',
      '--bar-bg',
      '--surface',
      '--surface-glass',
      '--glass-outer-bg',
      '--glass-ear-bridge-bg',
    ],
    usedIn: '灵动岛收起态与展开态主外壳、贴顶刘海 SVG 填充底色、右键菜单、设置窗口主区及独立弹出/翻译/便签/快速预览/图片预览窗口外框',
  },
  bgOpacity: {
    key: 'bgOpacity',
    group: 'surface',
    label: '壳体不透明度',
    format: 'number',
    unit: '%',
    range: [10, 100],
    step: 1,
    cssVars: [
      '--custom-shell-bg',
      '--custom-shell-grad',
      '--custom-shell-pop-bg',
      '--custom-shell-pop-grad',
      '--bar-bg',
      '--surface',
      '--surface-glass',
      '--glass-outer-bg',
      '--glass-ear-bridge-bg',
    ],
    usedIn: '纯色模式下控制灵动岛外壳、刘海 SVG 填充层及各独立窗口主外壳的透光程度',
  },
  blur: {
    key: 'blur',
    group: 'surface',
    label: '背景模糊度',
    format: 'number',
    unit: 'px',
    range: [0, 32],
    step: 1,
    cssVars: ['--custom-shell-blur', '--glass-backdrop', '--glass-outer-blur', '--glass-blur'],
    usedIn: '悬浮灵动岛、设置窗口、弹出菜单、右键菜单及全部独立窗口的 backdrop-filter 磨砂模糊半径',
  },
  saturate: {
    key: 'saturate',
    group: 'surface',
    label: '背景饱和度',
    format: 'number',
    unit: '%',
    range: [100, 220],
    step: 5,
    cssVars: ['--custom-shell-blur', '--glass-backdrop', '--glass-outer-blur', '--glass-saturate'],
    usedIn: '与背景模糊度组合写入 backdrop-filter 的 saturate()，增强透出背景色彩鲜艳度（模糊度 > 0 时生效）',
  },
  pageBgColor: {
    key: 'pageBgColor',
    group: 'surface',
    label: '页面基础底色',
    format: 'hex',
    cssVars: ['--page-bg', '--stage-1', '--stage-2'],
    usedIn: '文档 body 默认底色、设置窗口底层舞台变量 --w-bg 以及独立窗口焦点环内圈隔离底色',
  },
  cardColor: {
    key: 'cardColor',
    group: 'surface',
    label: '卡片层底色',
    format: 'hex',
    cssVars: [
      '--custom-card-bg',
      '--surface-2',
      '--tile-rest-bg',
      '--glass-surface-bg',
      '--glass-bg',
      '--glass-bg-strong',
    ],
    usedIn: '应用磁贴静息底色、剪贴板/通知/邮件/控制台/调音台卡片容器、设置页列表盒卡片与折叠面板底色',
  },
  cardOpacity: {
    key: 'cardOpacity',
    group: 'surface',
    label: '卡片层不透明度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 1,
    cssVars: [
      '--custom-card-bg',
      '--surface-2',
      '--tile-rest-bg',
      '--glass-surface-bg',
      '--glass-bg',
      '--glass-bg-strong',
    ],
    usedIn: '控制应用磁贴、各类功能面板卡片容器及设置页列表盒卡片的底色不透明度',
  },
  wellColor: {
    key: 'wellColor',
    group: 'surface',
    label: '内凹槽底色',
    format: 'hex',
    cssVars: ['--custom-well-bg', '--well-bg'],
    usedIn: '搜索框、顶部分段导航凹槽、分段选择器底槽、设置窗口左侧边栏、音量滑块底槽及滑动确认条背景',
  },
  wellOpacity: {
    key: 'wellOpacity',
    group: 'surface',
    label: '内凹槽不透明度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 1,
    cssVars: ['--custom-well-bg', '--well-bg'],
    usedIn: '控制搜索框、分段导航槽、设置侧边栏及快捷键录制槽的内凹底色不透明度',
  },
  chipColor: {
    key: 'chipColor',
    group: 'surface',
    label: '芯片与次级按钮底色',
    format: 'hex',
    cssVars: [
      '--custom-chip-bg',
      '--surface-3',
      '--tile-surface',
      '--glass-chip-bg',
      '--glass-bg-subtle',
      '--fill-1',
      '--fill-2',
      '--fill-3',
    ],
    usedIn: '分类筛选芯片、次级按钮、下拉选择器触发器与菜单、键帽徽章及轻量微件标签底色',
  },
  chipOpacity: {
    key: 'chipOpacity',
    group: 'surface',
    label: '芯片不透明度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 1,
    cssVars: [
      '--custom-chip-bg',
      '--surface-3',
      '--tile-surface',
      '--glass-chip-bg',
      '--glass-bg-subtle',
      '--fill-1',
      '--fill-2',
      '--fill-3',
    ],
    usedIn: '控制分类芯片、次级按钮、下拉选择器触发器及键帽徽章的底色不透明度',
  },
  hoverColor: {
    key: 'hoverColor',
    group: 'surface',
    label: '悬停态底色',
    format: 'hex',
    cssVars: ['--custom-chip-hover-bg', '--hover', '--glass-hover-bg', '--glass-chip-hover-bg'],
    usedIn: '指针悬停于应用磁贴、工具栏按钮、设置导航项、分类芯片及列表条目时的反馈底色',
  },
  hoverOpacity: {
    key: 'hoverOpacity',
    group: 'surface',
    label: '悬停态不透明度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 1,
    cssVars: ['--custom-chip-hover-bg', '--hover', '--glass-hover-bg', '--glass-chip-hover-bg'],
    usedIn: '控制全站按钮、卡片、芯片及列表项悬停高亮底色的不透明度',
  },
  selectedColor: {
    key: 'selectedColor',
    group: 'surface',
    label: '选中态底色',
    format: 'hex',
    cssVars: [
      '--custom-selected-bg',
      '--custom-selected-border',
      '--active',
      '--glass-selected-bg',
      '--glass-selected-border',
    ],
    usedIn: '分段滑块透镜、设置侧边栏当前激活项、分类与筛选项激活态、下拉已选项及工具栏按下态底色',
  },
  selectedOpacity: {
    key: 'selectedOpacity',
    group: 'surface',
    label: '选中态不透明度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 1,
    cssVars: [
      '--custom-selected-bg',
      '--custom-selected-border',
      '--active',
      '--glass-selected-bg',
      '--glass-selected-border',
    ],
    usedIn: '控制分段滑块透镜、设置侧边栏激活项及各处选中态胶囊的不透明度与边缘描边强度',
  },
  popBgColor: {
    key: 'popBgColor',
    group: 'surface',
    label: '弹层菜单底色',
    format: 'hex',
    cssVars: ['--pop-bg'],
    usedIn: '灵动岛更多操作菜单、分类溢出菜单、调音台无线/显示项抽屉、分流脚本抽屉及反馈条背景',
  },
  popBgOpacity: {
    key: 'popBgOpacity',
    group: 'surface',
    label: '弹层菜单不透明度',
    format: 'number',
    unit: '%',
    range: [30, 100],
    step: 1,
    cssVars: ['--pop-bg'],
    usedIn: '控制更多菜单、溢出菜单、调音台抽屉与分流面板浮层背景的不透明度',
  },

  /* ---------- 2. 边框、描边与高光阴影 ---------- */
  borderColor: {
    key: 'borderColor',
    group: 'border',
    label: '边框与描边基础色',
    format: 'hex',
    cssVars: [
      '--custom-shell-border',
      '--custom-shell-border-collapsed',
      '--pop-border',
      '--bar-border',
      '--island-rim',
      '--glass-outer-border',
      '--line',
      '--glass-surface-border',
      '--glass-chip-border',
      '--glass-border',
      '--glass-outline',
      '--line-strong',
      '--island-hem-a',
      '--island-hem-b',
      '--thumb-bg',
    ],
    usedIn: '灵动岛外框与贴顶刘海 SVG 描边、设置窗与各独立窗口边框、卡片分割线、输入框边线及滚动条滑块底色',
  },
  borderOpacity: {
    key: 'borderOpacity',
    group: 'border',
    label: '外壳描边强度',
    format: 'number',
    unit: '%',
    range: [0, 60],
    step: 1,
    cssVars: [
      '--custom-shell-border',
      '--custom-shell-border-collapsed',
      '--pop-border',
      '--bar-border',
      '--island-rim',
      '--glass-outer-border',
      '--island-hem-a',
      '--island-hem-b',
    ],
    usedIn: '控制灵动岛收起/展开外壳、贴顶刘海轮廓、弹层菜单与独立窗口外框 1px 描边透明度',
  },
  lineOpacity: {
    key: 'lineOpacity',
    group: 'border',
    label: '主分割线强度',
    format: 'number',
    unit: '%',
    range: [0, 50],
    step: 1,
    cssVars: ['--line', '--glass-surface-border', '--glass-chip-border', '--glass-border', '--glass-outline'],
    usedIn: '控制卡片边框、芯片描边、列表行间横线及设置窗口分区细分割线的透明度',
  },
  lineStrongOpacity: {
    key: 'lineStrongOpacity',
    group: 'border',
    label: '强描边强度',
    format: 'number',
    unit: '%',
    range: [0, 80],
    step: 1,
    cssVars: ['--line-strong', '--thumb-bg'],
    usedIn: '控制次级按钮强调边框、聚焦态外框、滑块边框、键帽描边及滚动条滑块透明度',
  },
  highlightColor: {
    key: 'highlightColor',
    group: 'border',
    label: '顶部内高光颜色',
    format: 'hex',
    cssVars: [
      '--custom-shell-highlight',
      '--island-top-sheen',
      '--glass-outer-highlight',
      '--card-shadow',
      '--glass-surface-shadow',
      '--glass-selected-shadow',
      '--seg-thumb-shadow',
    ],
    usedIn: '灵动岛外壳、设置窗、独立窗口、卡片容器与选中胶囊顶缘 1px 内高光反射色',
  },
  highlightOpacity: {
    key: 'highlightOpacity',
    group: 'border',
    label: '顶部内高光强度',
    format: 'number',
    unit: '%',
    range: [0, 50],
    step: 1,
    cssVars: [
      '--custom-shell-highlight',
      '--island-top-sheen',
      '--glass-outer-highlight',
      '--card-shadow',
      '--glass-surface-shadow',
      '--glass-selected-shadow',
      '--seg-thumb-shadow',
    ],
    usedIn: '控制壳体、卡片与选中滑块顶部 1px 内高光线条的可见亮度',
  },
  shadowStrength: {
    key: 'shadowStrength',
    group: 'border',
    label: '外投影强度',
    format: 'number',
    unit: '%',
    range: [0, 100],
    step: 5,
    cssVars: [
      '--custom-shell-shadow',
      '--custom-shell-shadow-collapsed',
      '--glass-outer-shadow',
      '--island-drop-shadow',
      '--bar-shadow',
      '--pop-shadow',
    ],
    usedIn: '控制悬浮灵动岛、设置窗口、弹出菜单、右键菜单及各独立窗口的外层投影浓淡与立体感',
  },

  /* ---------- 3. 文字与排版层级 ---------- */
  textPrimary: {
    key: 'textPrimary',
    group: 'typography',
    label: '主文字色',
    format: 'hex',
    cssVars: ['--text', '--glass-text-1'],
    usedIn: '全局正文、窗口标题、应用名称、按钮主文字、输入值及胶囊核心读数',
  },
  textSecondary: {
    key: 'textSecondary',
    group: 'typography',
    label: '次级文字色',
    format: 'hex',
    cssVars: ['--text-2', '--glass-text-2'],
    usedIn: '未激活导航与分类文字、表单标签、数值单位、卡片副信息及天气/时间辅助读数',
  },
  textTertiary: {
    key: 'textTertiary',
    group: 'typography',
    label: '弱提示文字色',
    format: 'hex',
    cssVars: ['--text-3', '--glass-text-3'],
    usedIn: '输入框占位符、分区小标题、时间戳、图标次要描边及不可用提示文字',
  },

  /* ---------- 4. 强调色与语义状态 ---------- */
  accentColor: {
    key: 'accentColor',
    group: 'semantic',
    label: '主强调色',
    format: 'hex',
    cssVars: [
      '--custom-accent',
      '--custom-accent-hover',
      '--custom-accent-weak',
      '--custom-accent-ring',
      '--accent',
      '--accent-hover',
      '--accent-ink',
      '--accent-weak',
      '--accent-ring',
      '--accent-text',
      '--glass-focus-ring',
    ],
    usedIn: '开关激活轨道、主按钮背景（并自动计算高对比前景色 --accent-text）、选中分类、拖拽插入线、键盘焦点环与呼吸边光',
  },
  successColor: {
    key: 'successColor',
    group: 'semantic',
    label: '成功与直连色',
    format: 'hex',
    cssVars: [
      '--success',
      '--ok',
      '--success-weak',
      '--wechat-brand',
      '--tint-emerald',
      '--tint-emerald-weak',
      '--tint-emerald-border',
    ],
    usedIn: '已完成/在线/会议隐身状态点、下载指示箭头、微信消息呼吸点、成功回执图标及直连标签',
  },
  warningColor: {
    key: 'warningColor',
    group: 'semantic',
    label: '警示与等待色',
    format: 'hex',
    cssVars: ['--warning', '--warning-weak', '--tint-amber', '--tint-amber-weak', '--tint-amber-border'],
    usedIn: '待确认审批呼吸点、中载阈值读数、警告回执图标及等待状态徽章',
  },
  dangerColor: {
    key: 'dangerColor',
    group: 'semantic',
    label: '危险与报错色',
    format: 'hex',
    cssVars: [
      '--danger',
      '--danger-weak',
      '--danger-text',
      '--danger-solid',
      '--danger-solid-text',
      '--tint-coral',
      '--tint-coral-weak',
      '--tint-coral-border',
    ],
    usedIn: '删除按钮、错误提示文字与底色、邮件未读红点、高负载告警读数及滑动确认危险态',
  },
  volumeFillColor: {
    key: 'volumeFillColor',
    group: 'semantic',
    label: '音量条填充色',
    format: 'hex',
    cssVars: ['--volume-fill', '--volume-progress', '--custom-volume-fill'],
    usedIn: '调音台主音量/应用音轨进度填充与收起态音量瞬态回执进度条',
  },

  /* ---------- 5. 圆角几何体系 ---------- */
  radiusPop: {
    key: 'radiusPop',
    group: 'radius',
    label: '展开面板外框圆角',
    format: 'number',
    unit: 'px',
    range: [8, 28],
    step: 1,
    cssVars: ['--r-shell', '--r-pop', '--glass-radius-panel', '--desk-expanded-radius', '--custom-r-pop'],
    usedIn: '展开态悬浮灵动岛外框、设置窗口、弹出窗口、右键菜单、溢出菜单及独立翻译/便签/预览窗口外框圆角',
  },
  radiusBar: {
    key: 'radiusBar',
    group: 'radius',
    label: '收起胶囊圆角',
    format: 'number',
    unit: 'px',
    range: [6, 24],
    step: 1,
    cssVars: ['--r-bar', '--custom-r-bar'],
    usedIn: '静止收起态悬浮胶囊外壳圆角（贴顶刘海模式保持顶部平直，由路径几何接管）',
  },
  radiusCard: {
    key: 'radiusCard',
    group: 'radius',
    label: '卡片圆角',
    format: 'number',
    unit: 'px',
    range: [4, 20],
    step: 1,
    cssVars: ['--r-card-base', '--r-card', '--r-menu', '--glass-radius-card', '--custom-r-card'],
    usedIn: '设置页分组列表盒、折叠面板、功能页卡片容器、空态引导卡、下拉浮层菜单与恢复预览框圆角',
  },
  radiusTile: {
    key: 'radiusTile',
    group: 'radius',
    label: '磁贴与列表项圆角',
    format: 'number',
    unit: 'px',
    range: [2, 16],
    step: 1,
    cssVars: ['--r-tile', '--custom-r-tile'],
    usedIn: '应用磁贴、搜索框、分类菜单项、音轨通道行、设置操作按钮及导航滑块竖轨透镜圆角',
  },
  radiusChip: {
    key: 'radiusChip',
    group: 'radius',
    label: '芯片与控件圆角',
    format: 'number',
    unit: 'px',
    range: [2, 16],
    step: 1,
    cssVars: ['--r-control', '--custom-r-control', '--r-chip', '--r-inner', '--r-badge', '--r-pill', '--glass-radius-chip', '--glass-radius-tag', '--custom-r-chip'],
    usedIn: '工具栏图标按钮、下拉触发器、次级标签、轻提示条、色值输入框及 GlassLens 默认胶囊透镜圆角',
  },

  /* ---------- 6. 收起态胶囊微件 ---------- */
  capsuleTrackColor: {
    key: 'capsuleTrackColor',
    group: 'capsule',
    label: '胶囊轨道底色',
    format: 'hex',
    cssVars: ['--capsule-track'],
    usedIn: '收起态音量回执底轨、硬件遥测条/圆环/点阵/仪表底轨、开关关闭态轨道及设置页遥测缩略图底轨',
  },
  capsuleTrackOpacity: {
    key: 'capsuleTrackOpacity',
    group: 'capsule',
    label: '胶囊轨道不透明度',
    format: 'number',
    unit: '%',
    range: [4, 60],
    step: 1,
    cssVars: ['--capsule-track'],
    usedIn: '控制收起态进度轨道、遥测底轨及开关关闭态底轨的不透明度',
  },
  capsuleChipColor: {
    key: 'capsuleChipColor',
    group: 'capsule',
    label: '胶囊微芯片底色',
    format: 'hex',
    cssVars: ['--capsule-chip-bg', '--capsule-chip-border', '--capsule-chip-shadow'],
    usedIn: '收起态 Orca 按钮、下载速度徽章、通知状态小药丸、验证码直拷按钮及拖放图标圆底背景',
  },
  capsuleChipOpacity: {
    key: 'capsuleChipOpacity',
    group: 'capsule',
    label: '胶囊微芯片不透明度',
    format: 'number',
    unit: '%',
    range: [0, 60],
    step: 1,
    cssVars: ['--capsule-chip-bg', '--capsule-chip-border', '--capsule-chip-shadow'],
    usedIn: '控制收起态微芯片、通知小药丸及快捷操作按钮底色与边框透明度',
  },
  capsuleDividerColor: {
    key: 'capsuleDividerColor',
    group: 'capsule',
    label: '胶囊分隔线颜色',
    format: 'hex',
    cssVars: ['--capsule-divider'],
    usedIn: '收起态时钟与硬件遥测读数之间、以及外设电量条各设备之间的竖向细分隔线',
  },
  capsuleDividerOpacity: {
    key: 'capsuleDividerOpacity',
    group: 'capsule',
    label: '胶囊分隔线不透明度',
    format: 'number',
    unit: '%',
    range: [4, 60],
    step: 1,
    cssVars: ['--capsule-divider'],
    usedIn: '控制收起态各模块竖向分隔线的透明强度',
  },
  capsuleGripColor: {
    key: 'capsuleGripColor',
    group: 'capsule',
    label: '底缘拉条颜色',
    format: 'hex',
    cssVars: ['--capsule-grip'],
    usedIn: '收起态胶囊底部居中拖动拉条及瞬态回执底部倒计时细进度线颜色',
  },
  capsuleGripOpacity: {
    key: 'capsuleGripOpacity',
    group: 'capsule',
    label: '底缘拉条不透明度',
    format: 'number',
    unit: '%',
    range: [5, 70],
    step: 1,
    cssVars: ['--capsule-grip'],
    usedIn: '控制收起态底缘拉条与回执倒计时细线的可见度',
  },
  capsuleSheenColor: {
    key: 'capsuleSheenColor',
    group: 'capsule',
    label: '扫光微辉颜色',
    format: 'hex',
    cssVars: ['--capsule-sheen'],
    usedIn: '复制、音量调节、节点切换等瞬态回执触发时掠过胶囊表面的斜向微辉高光色',
  },
  capsuleSheenOpacity: {
    key: 'capsuleSheenOpacity',
    group: 'capsule',
    label: '扫光微辉不透明度',
    format: 'number',
    unit: '%',
    range: [0, 60],
    step: 1,
    cssVars: ['--capsule-sheen'],
    usedIn: '控制收起态瞬态回执斜向扫光的亮度',
  },
  capsuleDropColor: {
    key: 'capsuleDropColor',
    group: 'capsule',
    label: '投放舱底色',
    format: 'hex',
    cssVars: ['--capsule-drop-bg', '--capsule-drop-bg-active'],
    usedIn: '拖拽文件靠近收起胶囊时张开的暂存投放舱底色及文件中转站拖入激活底色',
  },
  capsuleDropOpacity: {
    key: 'capsuleDropOpacity',
    group: 'capsule',
    label: '投放舱底色不透明度',
    format: 'number',
    unit: '%',
    range: [0, 50],
    step: 1,
    cssVars: ['--capsule-drop-bg', '--capsule-drop-bg-active'],
    usedIn: '控制拖拽投放舱待机与悬停激活状态底色的透明度',
  },
  capsuleDropBorderColor: {
    key: 'capsuleDropBorderColor',
    group: 'capsule',
    label: '投放舱边框色',
    format: 'hex',
    cssVars: ['--capsule-drop-border'],
    usedIn: '收起态文件投放舱虚线框及文件中转站拖放横幅虚线描边色',
  },
  capsuleDropBorderOpacity: {
    key: 'capsuleDropBorderOpacity',
    group: 'capsule',
    label: '投放舱边框不透明度',
    format: 'number',
    unit: '%',
    range: [5, 80],
    step: 1,
    cssVars: ['--capsule-drop-border'],
    usedIn: '控制投放舱虚线框与中转站拖放横幅描边透明度',
  },

  /* ---------- 7. 交互动效手感 ---------- */
  durFastMs: {
    key: 'durFastMs',
    group: 'motion',
    label: '快速过渡时长',
    format: 'number',
    unit: 'ms',
    range: [40, 300],
    step: 10,
    cssVars: ['--dur-fast'],
    usedIn: '悬停变色、开关轨道切换、下拉箭头旋转、按钮反馈与分段标签微交互过渡时长',
  },
  durMs: {
    key: 'durMs',
    group: 'motion',
    label: '常规过渡时长',
    format: 'number',
    unit: 'ms',
    range: [80, 450],
    step: 10,
    cssVars: ['--dur'],
    usedIn: '玻璃卡片、输入框、芯片、选中态底色及常用面板组件的状态过渡时长',
  },
  segDurMs: {
    key: 'segDurMs',
    group: 'motion',
    label: '分段滑块时长',
    format: 'number',
    unit: 'ms',
    range: [80, 450],
    step: 10,
    cssVars: ['--seg-dur'],
    usedIn: '分段选择器与 GlassLens 滑动选中透镜在选项之间位移和缩放的动画时长',
  },
  panelEnterDurMs: {
    key: 'panelEnterDurMs',
    group: 'motion',
    label: '面板入场时长',
    format: 'number',
    unit: 'ms',
    range: [60, 360],
    step: 10,
    cssVars: ['--panel-enter-dur'],
    usedIn: '灵动岛展开后各功能页（应用/剪贴板/音频/分流/便签等）切换入场的淡入上浮时长',
  },
  btnPressScale: {
    key: 'btnPressScale',
    group: 'motion',
    label: '按钮按压缩放',
    format: 'number',
    unit: '%',
    range: [90, 100],
    step: 1,
    cssVars: ['--btn-press-scale', '--btn-press-transform'],
    usedIn: '全站常用按钮、芯片与操作条目按下时的缩放手感（100% 表示关闭缩放）',
  },

  /* ---------- 8. 背景与氛围 ---------- */
  bgMode: {
    key: 'bgMode',
    group: 'backdrop',
    label: '背景模式',
    format: 'enum',
    options: ['solid', 'gradient', 'image'],
    cssVars: ['--custom-shell-bg', '--custom-shell-grad', '--custom-bg-image-url'],
    usedIn: '切换外壳与独立窗口的背景渲染模式：solid 纯色、gradient 渐变、image 本地背景图',
  },
  gradientStart: {
    key: 'gradientStart',
    group: 'backdrop',
    label: '渐变起始色',
    format: 'hex',
    cssVars: ['--custom-shell-bg', '--custom-shell-grad', '--custom-shell-pop-grad', '--surface-glass'],
    usedIn: '渐变模式下灵动岛外壳、设置窗口、弹出菜单及独立窗口主背景线性渐变起始色',
  },
  gradientUseMid: {
    key: 'gradientUseMid',
    group: 'backdrop',
    label: '启用渐变中间色',
    format: 'boolean',
    cssVars: ['--custom-shell-grad', '--custom-shell-pop-grad', '--surface-glass'],
    usedIn: '控制线性渐变采用双色过渡或三色过渡（开启时插入 gradientMid）',
  },
  gradientMid: {
    key: 'gradientMid',
    group: 'backdrop',
    label: '渐变中间色',
    format: 'hex',
    cssVars: ['--custom-shell-grad', '--custom-shell-pop-grad', '--surface-glass'],
    usedIn: '启用渐变中间色后，线性渐变 50% 节点处的过渡颜色',
  },
  gradientEnd: {
    key: 'gradientEnd',
    group: 'backdrop',
    label: '渐变结束色',
    format: 'hex',
    cssVars: ['--custom-shell-grad', '--custom-shell-pop-bg', '--custom-shell-pop-grad', '--surface-glass'],
    usedIn: '渐变模式下灵动岛外壳、设置窗口、弹出菜单及独立窗口线性渐变结束色',
  },
  gradientAngle: {
    key: 'gradientAngle',
    group: 'backdrop',
    label: '渐变角度',
    format: 'number',
    unit: '°',
    range: [0, 360],
    step: 5,
    cssVars: ['--custom-shell-grad', '--custom-shell-pop-grad', '--surface-glass'],
    usedIn: '控制外壳与独立窗口线性渐变色带的方向角度',
  },
  gradientOpacity: {
    key: 'gradientOpacity',
    group: 'backdrop',
    label: '渐变不透明度',
    format: 'number',
    unit: '%',
    range: [10, 100],
    step: 1,
    cssVars: ['--custom-shell-bg', '--custom-shell-grad', '--custom-shell-pop-bg', '--custom-shell-pop-grad'],
    usedIn: '控制渐变模式下壳体背景的整体透光程度（弹层窗口自动微增以保文字可读）',
  },
  bgImageDataUrl: {
    key: 'bgImageDataUrl',
    group: 'backdrop',
    label: '自定义背景图',
    format: 'dataUrl',
    cssVars: ['--custom-bg-image-url'],
    usedIn: '独立存储于 localStorage 的背景图 Data URL，图片模式下通过 ::before 隔离伪元素渲染到灵动岛与各独立窗口壳体底层',
  },
  bgImageFit: {
    key: 'bgImageFit',
    group: 'backdrop',
    label: '背景图填充方式',
    format: 'enum',
    options: ['cover', 'contain'],
    cssVars: ['--custom-bg-image-fit'],
    usedIn: '图片模式下控制背景图按 cover（铺满裁切）或 contain（完整留边）适配壳体尺寸',
  },
  bgImageOpacity: {
    key: 'bgImageOpacity',
    group: 'backdrop',
    label: '背景图不透明度',
    format: 'number',
    unit: '%',
    range: [10, 100],
    step: 1,
    cssVars: ['--custom-bg-image-opacity'],
    usedIn: '图片模式下控制背景图伪元素整体可见度，不影响前景文字与控件',
  },
  bgImageDim: {
    key: 'bgImageDim',
    group: 'backdrop',
    label: '背景图暗化遮罩',
    format: 'number',
    unit: '%',
    range: [0, 85],
    step: 1,
    cssVars: ['--custom-bg-image-dim', '--custom-bg-image-base'],
    usedIn: '图片模式下叠加于图片之上的黑色渐变蒙层浓度，保障前景文字对比清晰',
  },
  bgImageBlur: {
    key: 'bgImageBlur',
    group: 'backdrop',
    label: '背景图独立模糊',
    format: 'number',
    unit: 'px',
    range: [0, 24],
    step: 1,
    cssVars: ['--custom-bg-image-filter', '--custom-bg-image-scale'],
    usedIn: '图片模式下仅对背景图本身应用高斯模糊并自动轻微放大防黑边露白',
  },
}

export const THEME_CUSTOM_VARS_STORAGE_KEY = 'dh-theme-custom-vars-v1'
export const THEME_CUSTOM_V3_STORAGE_KEY = 'dh-theme-custom-v3-v1'
export const THEME_CUSTOM_BG_IMAGE_STORAGE_KEY = 'dh-theme-custom-bg-image-v1'
export const THEME_CUSTOM_PRESETS_STORAGE_KEY = 'desktophub-lite-theme-custom-presets-v1'
export const THEME_CUSTOM_PRESET_BG_PREFIX = 'desktophub-lite-theme-custom-preset-bg-v1:'
export const THEME_CUSTOM_MIGRATED_STORAGE_KEY = 'desktophub-lite-theme-custom-migrated-v1'
export const THEME_CUSTOM_SYNC_DEBOUNCE_MS = 120
const THEME_CUSTOM_VARS_EVENT = 'theme-custom-vars-changed'
const WINDOW_SYNC_SENDER_ID = `theme-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

export type ThemeCustomPresetSource = 'imported' | 'saved' | 'migrated'

export interface ThemeCustomPreset {
  id: string
  name: string
  vars: ThemeCustomVars
  v3?: ThemeCustomV3
  updatedAt: number
  source: ThemeCustomPresetSource
}

export interface ThemeCustomPresetStore {
  activePresetId: string | null
  presets: ThemeCustomPreset[]
}

interface ThemeCustomSyncPayload {
  senderId: string
  vars: ThemeCustomVars
  v3?: ThemeCustomV3
  bgImageInStorage: boolean
}

let lastPersistedBgImage: string | null = null
let lastAppliedBgImageDataUrl: string | null = null
let lastAppliedRoot: HTMLElement | null = null
let lastActiveVars: ThemeCustomVars | null = null
let lastActiveV3: ThemeCustomV3 | null = null
let pendingPersistVars: ThemeCustomVars | null = null
let pendingPersistV3: ThemeCustomV3 | null = null
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null
let pendingStorageWarningHandler: ((warning: string) => void) | undefined
let pageHideBound = false
let hydratingKey = ''

function readStoredBgImage(): string {
  if (typeof window === 'undefined') return ''
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    return normalizeImageDataUrl(raw)
  } catch {
    return ''
  }
}

function clearPendingPersistTimer(): void {
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
    pendingPersistTimer = null
  }
  pendingPersistVars = null
  pendingPersistV3 = null
  pendingStorageWarningHandler = undefined
}

/** 极简石墨中性基线（零黑蓝调，与 tokens.css 严格一致） */
export const DEFAULT_THEME_CUSTOM_VARS: ThemeCustomVars = {
  enabled: false,
  bgColor: '#19191d',
  bgOpacity: 94,
  blur: 0,
  saturate: 100,
  pageBgColor: '#131316',
  cardColor: '#212126',
  cardOpacity: 100,
  wellColor: '#141418',
  wellOpacity: 100,
  chipColor: '#27272d',
  chipOpacity: 100,
  hoverColor: '#2f2f37',
  hoverOpacity: 100,
  selectedColor: '#34343c',
  selectedOpacity: 100,
  popBgColor: '#212126',
  popBgOpacity: 98,

  borderColor: '#ffffff',
  borderOpacity: 11,
  lineOpacity: 8,
  lineStrongOpacity: 14,
  highlightColor: '#ffffff',
  highlightOpacity: 9,
  shadowStrength: 54,

  textPrimary: '#ededf0',
  textSecondary: '#a1a1aa',
  textTertiary: '#71717a',

  accentColor: '#d4d4d8',
  successColor: '#34d399',
  warningColor: '#fbbf24',
  dangerColor: '#f87171',
  volumeFillColor: '#d4d4d8',

  radiusPop: 18,
  radiusBar: 17,
  radiusCard: 12,
  radiusTile: 8,
  radiusChip: 8,

  capsuleTrackColor: '#ffffff',
  capsuleTrackOpacity: 14,
  capsuleChipColor: '#ffffff',
  capsuleChipOpacity: 7,
  capsuleDividerColor: '#ffffff',
  capsuleDividerOpacity: 14,
  capsuleGripColor: '#ffffff',
  capsuleGripOpacity: 24,
  capsuleSheenColor: '#ffffff',
  capsuleSheenOpacity: 16,
  capsuleDropColor: '#ffffff',
  capsuleDropOpacity: 4,
  capsuleDropBorderColor: '#ffffff',
  capsuleDropBorderOpacity: 20,

  durFastMs: 120,
  durMs: 200,
  segDurMs: 260,
  panelEnterDurMs: 140,
  btnPressScale: 97,

  bgMode: 'solid',
  gradientStart: '#232329',
  gradientUseMid: true,
  gradientMid: '#19191d',
  gradientEnd: '#111115',
  gradientAngle: 145,
  gradientOpacity: 94,

  bgImageDataUrl: '',
  bgImageFit: 'cover',
  bgImageOpacity: 85,
  bgImageDim: 35,
  bgImageBlur: 0,
}

/** 一键基础风格模板（套用时保留启用状态与已上传背景图） */
export const THEME_BASE_TEMPLATES: Record<
  'acrylic' | 'graphite',
  { label: string; patch: Partial<ThemeCustomVars> }
> = {
  acrylic: {
    label: '冷灰亚克力基准',
    patch: {
      bgMode: 'solid',
      bgColor: '#222c3c',
      bgOpacity: 30,
      blur: 18,
      saturate: 165,
      pageBgColor: '#0e131b',
      cardColor: '#ffffff',
      cardOpacity: 7,
      wellColor: '#020617',
      wellOpacity: 22,
      chipColor: '#e2e8f0',
      chipOpacity: 10,
      hoverColor: '#e2e8f0',
      hoverOpacity: 18,
      selectedColor: '#7dd3fc',
      selectedOpacity: 22,
      popBgColor: '#222c3c',
      popBgOpacity: 84,

      borderColor: '#bacee8',
      borderOpacity: 38,
      lineOpacity: 15,
      lineStrongOpacity: 34,
      highlightColor: '#ffffff',
      highlightOpacity: 28,
      shadowStrength: 45,

      textPrimary: '#f1f5f9',
      textSecondary: '#cbd5e1',
      textTertiary: '#94a3b8',

      accentColor: '#38bdf8',
      successColor: '#34d399',
      warningColor: '#fbbf24',
      dangerColor: '#f87171',
      volumeFillColor: '#38bdf8',

      radiusPop: 18,
      radiusBar: 17,
      radiusCard: 12,
      radiusTile: 8,
      radiusChip: 8,

      capsuleTrackColor: '#cbd5e1',
      capsuleTrackOpacity: 16,
      capsuleChipColor: '#e2e8f0',
      capsuleChipOpacity: 10,
      capsuleDividerColor: '#cbd5e1',
      capsuleDividerOpacity: 22,
      capsuleGripColor: '#cbd5e1',
      capsuleGripOpacity: 34,
      capsuleSheenColor: '#ffffff',
      capsuleSheenOpacity: 26,
      capsuleDropColor: '#38bdf8',
      capsuleDropOpacity: 8,
      capsuleDropBorderColor: '#7dd3fc',
      capsuleDropBorderOpacity: 42,

      durFastMs: 120,
      durMs: 180,
      segDurMs: 260,
      panelEnterDurMs: 140,
      btnPressScale: 97,
    },
  },
  graphite: {
    label: '极简石墨基准',
    patch: {
      bgMode: 'solid',
      bgColor: '#19191d',
      bgOpacity: 94,
      blur: 0,
      saturate: 100,
      pageBgColor: '#131316',
      cardColor: '#212126',
      cardOpacity: 100,
      wellColor: '#141418',
      wellOpacity: 100,
      chipColor: '#27272d',
      chipOpacity: 100,
      hoverColor: '#2f2f37',
      hoverOpacity: 100,
      selectedColor: '#34343c',
      selectedOpacity: 100,
      popBgColor: '#212126',
      popBgOpacity: 98,

      borderColor: '#ffffff',
      borderOpacity: 11,
      lineOpacity: 8,
      lineStrongOpacity: 14,
      highlightColor: '#ffffff',
      highlightOpacity: 9,
      shadowStrength: 54,

      textPrimary: '#ededf0',
      textSecondary: '#a1a1aa',
      textTertiary: '#71717a',

      accentColor: '#d4d4d8',
      successColor: '#34d399',
      warningColor: '#fbbf24',
      dangerColor: '#f87171',
      volumeFillColor: '#d4d4d8',

      radiusPop: 18,
      radiusBar: 17,
      radiusCard: 12,
      radiusTile: 8,
      radiusChip: 8,

      capsuleTrackColor: '#ffffff',
      capsuleTrackOpacity: 14,
      capsuleChipColor: '#ffffff',
      capsuleChipOpacity: 7,
      capsuleDividerColor: '#ffffff',
      capsuleDividerOpacity: 14,
      capsuleGripColor: '#ffffff',
      capsuleGripOpacity: 24,
      capsuleSheenColor: '#ffffff',
      capsuleSheenOpacity: 16,
      capsuleDropColor: '#ffffff',
      capsuleDropOpacity: 4,
      capsuleDropBorderColor: '#ffffff',
      capsuleDropBorderOpacity: 20,

      durFastMs: 120,
      durMs: 200,
      segDurMs: 260,
      panelEnterDurMs: 140,
      btnPressScale: 97,
    },
  },
}

export const THEME_BG_PRESETS = [
  { label: '极简石墨', color: '#19191d' },
  { label: '烟灰岩', color: '#242528' },
  { label: '苔藓深绿', color: '#1c2420' },
  { label: '梅烟紫', color: '#251e26' },
  { label: '暖炭灰', color: '#23201e' },
] as const

export interface ThemeGradientPreset {
  id: string
  label: string
  start: string
  mid?: string
  end: string
  angle: number
  opacity: number
}

export const THEME_GRADIENT_PRESETS: readonly ThemeGradientPreset[] = [
  {
    id: 'graphite-silk',
    label: '石墨丝绸',
    start: '#232329',
    mid: '#19191d',
    end: '#111115',
    angle: 145,
    opacity: 96,
  },
  {
    id: 'moss-ink',
    label: '青苔墨林',
    start: '#24332b',
    mid: '#1c2421',
    end: '#121514',
    angle: 135,
    opacity: 96,
  },
  {
    id: 'graphite-dusk',
    label: '乌梅暮影',
    start: '#33222f',
    mid: '#231b24',
    end: '#141216',
    angle: 145,
    opacity: 96,
  },
  {
    id: 'warm-amber',
    label: '暖炭琥珀',
    start: '#3b2514',
    mid: '#261d19',
    end: '#181615',
    angle: 135,
    opacity: 96,
  },
  {
    id: 'emerald-pine',
    label: '翡翠深林',
    start: '#0d3328',
    mid: '#142e2a',
    end: '#0d1717',
    angle: 140,
    opacity: 96,
  },
  {
    id: 'crimson-twilight',
    label: '陶土暮红',
    start: '#3f1e24',
    mid: '#281a1d',
    end: '#151213',
    angle: 145,
    opacity: 96,
  },
] as const

export const THEME_ACCENT_PRESETS = [
  { label: '磨砂银', color: '#d4d4d8' },
  { label: '暖沙金', color: '#d6b47c' },
  { label: '翠绿', color: '#34d399' },
  { label: '淡紫', color: '#a78bfa' },
  { label: '琥珀', color: '#fbbf24' },
  { label: '珊瑚', color: '#fb7185' },
] as const

export const THEME_TEXT_PRESETS = [
  { label: '石墨白', primary: '#ededf0', secondary: '#a1a1aa', tertiary: '#71717a' },
  { label: '象牙白', primary: '#f2f1ed', secondary: '#b9b6ad', tertiary: '#827f77' },
  { label: '暖米白', primary: '#f5f0e8', secondary: '#d6cdc0', tertiary: '#a89f91' },
  { label: '青瓷灰', primary: '#e6ece9', secondary: '#aebab4', tertiary: '#76837d' },
] as const

export const THEME_BORDER_PRESETS = [
  { label: '纯白', color: '#ffffff' },
  { label: '烟银灰', color: '#c8cbd0' },
  { label: '苔灰', color: '#b7c2bc' },
  { label: '暖金白', color: '#fde68a' },
  { label: '陶雾灰', color: '#cfc3be' },
] as const

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

export function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed.toLowerCase()}`
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase()
  }
  return fallback
}

function normalizeBgMode(value: unknown): ThemeBgMode {
  return value === 'gradient' || value === 'image' ? value : 'solid'
}

function normalizeImageFit(value: unknown): ThemeBgImageFit {
  return value === 'contain' ? 'contain' : 'cover'
}

function normalizeImageDataUrl(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed) return ''
  if (/^data:image\/(webp|jpeg|jpg|png|avif);base64,[A-Za-z0-9+/=]+$/.test(trimmed)) {
    return trimmed
  }
  return ''
}

function clampByRegistry(
  key: keyof ThemeCustomVars,
  rawVal: unknown,
  fallback: number
): number {
  const meta = THEME_PARAM_REGISTRY[key]
  const [min, max] = meta.range ?? [0, 100]
  return clamp(Number(rawVal), min, max, fallback)
}

/** 根据注册表元数据统一归一化所有自定义外观参数，缺失字段自动回落到默认值 */
export function normalizeThemeCustomVars(raw: unknown): ThemeCustomVars {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const d = DEFAULT_THEME_CUSTOM_VARS
  const next: Record<string, unknown> = {}

  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    const meta = THEME_PARAM_REGISTRY[key]
    const rawValue = src[key]
    const fallback = d[key]
    if (key === 'bgMode') {
      next[key] = normalizeBgMode(rawValue)
    } else if (key === 'bgImageFit') {
      next[key] = normalizeImageFit(rawValue)
    } else if (meta.format === 'boolean') {
      next[key] = typeof rawValue === 'boolean' ? rawValue : fallback
    } else if (meta.format === 'hex') {
      next[key] = normalizeHex(rawValue, fallback as string)
    } else if (meta.format === 'number') {
      next[key] = clampByRegistry(key, rawValue, fallback as number)
    } else if (meta.format === 'dataUrl') {
      next[key] = normalizeImageDataUrl(rawValue)
    } else {
      next[key] = fallback
    }
  }

  return next as unknown as ThemeCustomVars
}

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

export function loadThemeCustomV3(): ThemeCustomV3 {
  if (typeof window === 'undefined') return createDefaultThemeCustomV3()
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_V3_STORAGE_KEY)
    if (!raw) return createDefaultThemeCustomV3()
    return normalizeThemeCustomV3(JSON.parse(raw))
  } catch {
    return createDefaultThemeCustomV3()
  }
}

export function loadThemeCustomVars(): ThemeCustomVars {
  if (typeof window === 'undefined') return DEFAULT_THEME_CUSTOM_VARS
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_VARS_STORAGE_KEY)
    if (!raw) return DEFAULT_THEME_CUSTOM_VARS
    const normalized = normalizeThemeCustomVars(JSON.parse(raw))
    if (!normalized.bgImageDataUrl) {
      const storedBgImage = readStoredBgImage()
      lastPersistedBgImage = storedBgImage
      if (storedBgImage) {
        return { ...normalized, bgImageDataUrl: storedBgImage }
      }
      const v3 = loadThemeCustomV3()
      if (v3.backdropAssetId) {
        const cached = getCachedThemeAssetSync(v3.backdropAssetId)
        if (cached) return { ...normalized, bgImageDataUrl: cached.dataUrl }
      }
      return normalized
    }
    lastPersistedBgImage = normalized.bgImageDataUrl
    return normalized
  } catch {
    return DEFAULT_THEME_CUSTOM_VARS
  }
}

export const CUSTOM_CSS_KEYS = [
  /* 壳体与背景 */
  '--custom-shell-bg',
  '--custom-shell-grad',
  '--custom-shell-pop-bg',
  '--custom-shell-pop-grad',
  '--custom-shell-blur',
  '--glass-backdrop',
  '--glass-outer-blur',
  '--glass-blur',
  '--glass-saturate',
  '--bar-bg',
  '--surface',
  '--surface-glass',
  '--glass-outer-bg',
  '--glass-ear-bridge-bg',
  '--page-bg',
  '--stage-1',
  '--stage-2',
  '--custom-bg-image-url',
  '--custom-bg-image-fit',
  '--custom-bg-image-opacity',
  '--custom-bg-image-dim',
  '--custom-bg-image-filter',
  '--custom-bg-image-scale',
  '--custom-bg-image-base',
  /* 表面层级 */
  '--custom-card-bg',
  '--surface-2',
  '--tile-rest-bg',
  '--glass-surface-bg',
  '--glass-bg',
  '--glass-bg-strong',
  '--custom-well-bg',
  '--well-bg',
  '--custom-chip-bg',
  '--surface-3',
  '--tile-surface',
  '--glass-chip-bg',
  '--glass-bg-subtle',
  '--fill-1',
  '--fill-2',
  '--fill-3',
  '--custom-chip-hover-bg',
  '--hover',
  '--glass-hover-bg',
  '--glass-chip-hover-bg',
  '--custom-selected-bg',
  '--custom-selected-border',
  '--active',
  '--glass-selected-bg',
  '--glass-selected-border',
  '--pop-bg',
  /* 边框、描边、高光与阴影 */
  '--custom-shell-border',
  '--custom-shell-border-collapsed',
  '--pop-border',
  '--bar-border',
  '--island-rim',
  '--glass-outer-border',
  '--line',
  '--glass-surface-border',
  '--glass-chip-border',
  '--glass-border',
  '--glass-outline',
  '--line-strong',
  '--island-hem-a',
  '--island-hem-b',
  '--thumb-bg',
  '--custom-shell-highlight',
  '--island-top-sheen',
  '--glass-outer-highlight',
  '--card-shadow',
  '--glass-surface-shadow',
  '--glass-selected-shadow',
  '--seg-thumb-shadow',
  '--custom-shell-shadow',
  '--custom-shell-shadow-collapsed',
  '--glass-outer-shadow',
  '--island-drop-shadow',
  '--bar-shadow',
  '--pop-shadow',
  /* 文字层级 */
  '--text',
  '--text-2',
  '--text-3',
  '--glass-text-1',
  '--glass-text-2',
  '--glass-text-3',
  /* 强调与语义色 */
  '--custom-accent',
  '--custom-accent-hover',
  '--custom-accent-weak',
  '--custom-accent-ring',
  '--accent',
  '--accent-hover',
  '--accent-ink',
  '--accent-weak',
  '--accent-ring',
  '--accent-text',
  '--glass-focus-ring',
  '--volume-fill',
  '--volume-progress',
  '--custom-volume-fill',
  '--success',
  '--ok',
  '--success-weak',
  '--wechat-brand',
  '--tint-emerald',
  '--tint-emerald-weak',
  '--tint-emerald-border',
  '--warning',
  '--warning-weak',
  '--tint-amber',
  '--tint-amber-weak',
  '--tint-amber-border',
  '--danger',
  '--danger-weak',
  '--danger-text',
  '--danger-solid',
  '--danger-solid-text',
  '--tint-coral',
  '--tint-coral-weak',
  '--tint-coral-border',
  /* 圆角几何体系（同心单一事实源） */
  '--r-shell',
  '--r-pop',
  '--r-sheet',
  '--glass-radius-panel',
  '--desk-expanded-radius',
  '--custom-r-pop',
  '--r-bar',
  '--custom-r-bar',
  '--r-card-base',
  '--r-card',
  '--r-menu',
  '--glass-radius-card',
  '--custom-r-card',
  '--btn-radius-base',
  '--r-control',
  '--custom-r-control',
  '--r-tile',
  '--custom-r-tile',
  '--r-chip',
  '--glass-radius-chip',
  '--custom-r-chip',
  '--r-inner',
  '--glass-radius-tag',
  '--r-badge',
  '--r-pill',
  /* 收起态胶囊微件 */
  '--capsule-track',
  '--capsule-chip-bg',
  '--capsule-chip-border',
  '--capsule-chip-shadow',
  '--capsule-divider',
  '--capsule-grip',
  '--capsule-sheen',
  '--capsule-drop-bg',
  '--capsule-drop-bg-active',
  '--capsule-drop-border',
  /* 交互动效手感 */
  '--dur-fast',
  '--dur',
  '--seg-dur',
  '--panel-enter-dur',
  '--btn-press-scale',
  '--btn-press-transform',
  /* Schema v3 全量扩展 CSS 变量 */
  ...V3_CUSTOM_CSS_KEYS,
] as const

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
  // danger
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

const stateListeners = new Set<(vars: ThemeCustomVars, v3: ThemeCustomV3) => void>()

/** 订阅自定义主题变量与 v3 扩展状态变化（供边缘流光等运行期组件实时响应，含跨窗口同步）。 */
export function subscribeThemeCustomState(
  listener: (vars: ThemeCustomVars, v3: ThemeCustomV3) => void
): () => void {
  stateListeners.add(listener)
  return () => {
    stateListeners.delete(listener)
  }
}

function notifyThemeCustomState(vars: ThemeCustomVars, v3: ThemeCustomV3): void {
  for (const listener of stateListeners) {
    try {
      listener(vars, v3)
    } catch {
      // 隔离单个订阅方异常，避免影响其他监听器与变量应用
    }
  }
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
  notifyThemeCustomState({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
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

  const v3 = v3Override ? normalizeThemeCustomV3(v3Override) : lastActiveV3 ?? loadThemeCustomV3()
  lastActiveVars = vars
  lastActiveV3 = v3

  // 透底保护：关闭「允许透底」时将外壳不透明度下限钳在 opacityFloor（默认 96%）
  const applyOpacityFloor = (rawPct: number): number => {
    if (v3.glass.allowSeeThrough) return Math.max(6, Math.min(100, rawPct))
    return Math.max(v3.glass.opacityFloor, Math.min(100, rawPct))
  }

  const globalImageUrl = resolveAssetDataUrl(v3.backdropAssetId, vars.bgImageDataUrl)
  const effectiveMode: ThemeBgMode =
    vars.bgMode === 'image' && !globalImageUrl ? 'solid' : vars.bgMode

  // 外壳 backdrop-filter 对透明桌面完全无效，强制 none 省 GPU；仅页内弹层保留 innerBlur
  const resolvedInnerBlurPx =
    v3.glass.innerBlur === 'auto' ? Math.min(24, vars.blur) : v3.glass.innerBlur
  const innerBlurCss =
    resolvedInnerBlurPx > 0
      ? `blur(${resolvedInnerBlurPx}px) saturate(${vars.saturate}%)`
      : 'none'
  const borderAlpha = vars.borderOpacity / 100
  const collapsedBorderAlpha = Math.min(0.28, borderAlpha * 0.55)
  const lineAlpha = vars.lineOpacity / 100
  const lineStrongAlpha = vars.lineStrongOpacity / 100
  const highlightAlpha = vars.highlightOpacity / 100
  const shadowAlpha = vars.shadowStrength / 100

  root.dataset.themeCustom = '1'
  root.dataset.themeCustomBg = effectiveMode
  root.dataset.customTone = v3.tone

  /* ---------- 1. 壳体背景层与材质（含 P0 透底保护与 S8 图片模式不透明度修复） ---------- */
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
    // 修复 S8：图片模式下外壳基础底色真实响应 bgOpacity 与透底保护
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
    if (lastAppliedRoot !== root || lastAppliedBgImageDataUrl !== globalImageUrl) {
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
    const alphaBottom = v3.glass.allowSeeThrough ? Math.max(0.06, alpha - 0.03) : Math.max(v3.glass.opacityFloor / 100, alpha - 0.02)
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

  // 外壳模糊强制 none（修 S7），仅页内叠层使用 --custom-inner-blur / --glass-backdrop
  root.style.setProperty('--custom-shell-blur', 'none')
  root.style.setProperty('--glass-outer-blur', 'none')
  root.style.setProperty('--custom-inner-blur', innerBlurCss)
  root.style.setProperty('--glass-backdrop', innerBlurCss)
  root.style.setProperty('--glass-blur', `${vars.blur}px`)
  root.style.setProperty('--glass-saturate', `${vars.saturate}%`)

  root.style.setProperty('--page-bg', vars.pageBgColor)
  root.style.setProperty('--stage-1', shiftRgb(vars.pageBgColor, 6))
  root.style.setProperty('--stage-2', shiftRgb(vars.pageBgColor, -5))

  /* ---------- 1b. 五大分区的独立背景解析 ---------- */
  const resolvedZoneMode: Record<ThemeZoneId, ThemeBgMode> = {
    collapsed: effectiveMode,
    expanded: effectiveMode,
    settings: effectiveMode,
    popover: effectiveMode,
    windows: effectiveMode,
  }
  const missingAssetIds: string[] = []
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
    let zBg = zoneId === 'popover' ? globalPopBgCss : globalShellBgCss
    let zGrad = zoneId === 'popover' ? globalPopGradCss : globalShellGradCss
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

  /* ---------- 1c. 质感叠层（最多 2 层，离屏 Canvas 缓存复用，零 feTurbulence） ---------- */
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

  if (missingAssetIds.length > 0 && typeof window !== 'undefined') {
    const key = [...new Set(missingAssetIds)].sort().join(',')
    if (key !== hydratingKey) {
      hydratingKey = key
      void hydrateThemeAssets(missingAssetIds).then((loadedAny) => {
        hydratingKey = ''
        if (loadedAny && document.documentElement.dataset.theme === 'custom' && lastActiveVars?.enabled) {
          applyThemeCustomVars(lastActiveVars, lastActiveV3 ?? undefined)
        }
      })
    }
  }
  void resolvedZoneMode

  /* ---------- 2. 表面层级 ---------- */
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

  /* ---------- 3. 边框、描边、高光、多层阴影、内发光与内衬片 ---------- */
  const elev = v3.elevation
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

  /* ---------- 4. 文字层级、字体栈与文字阴影 ---------- */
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

  /* ---------- 5. 强调与语义色（含 P0 补齐 sky / teal / violet / cyan） ---------- */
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

  // P0 修复 S4：补齐剩余 4 个语义微色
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

  /* ---------- 6. 同心圆角几何体系（写入基准变量，由 calc 自动推导派生圆角） ---------- */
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

  /* ---------- 6b. 按钮四类四态与独立阴影 ---------- */
  root.style.setProperty('--btn-bw', `${v3.buttons.borderWidth}px`)
  root.style.setProperty('--btn-radius', 'var(--r-control)')
  for (const kind of THEME_BUTTON_KINDS) {
    for (const state of THEME_BUTTON_STATES) {
      const spec = v3.buttons.kinds[kind][state]
      const fallback = resolveButtonBg(kind, state, vars, accentHover, accentText, vars.cardColor)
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

  /* ---------- 6c. 全控件精细定制 ---------- */
  const ctrl = v3.controls
  const focusRingColor =
    ctrl.focusRingColor === 'auto' ? accentRing : rgba(ctrl.focusRingColor, 0.55)
  root.style.setProperty('--focus-ring', focusRingColor)
  root.style.setProperty('--focus-ring-w', `${ctrl.focusRingWidth}px`)
  root.style.setProperty('--focus-ring-offset', `${ctrl.focusRingOffset}px`)
  root.style.setProperty(
    '--glass-focus-ring',
    `0 0 0 2px ${vars.pageBgColor}, 0 0 0 ${(2 + ctrl.focusRingWidth).toFixed(1)}px ${focusRingColor}`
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
  root.style.setProperty('--switch-knob-on', resolveZoneColor(ctrl.switchKnobOn, accentText))
  root.style.setProperty(
    '--switch-glow',
    ctrl.switchGlow > 0
      ? `0 0 10px ${rgba(resolveZoneColor(ctrl.switchTrackOn, vars.accentColor), ctrl.switchGlow / 100)}`
      : 'none'
  )
  root.style.setProperty('--slider-track', resolveZoneColor(ctrl.sliderTrack, wellBg))
  root.style.setProperty('--slider-fill', resolveZoneColor(ctrl.sliderFill, vars.volumeFillColor))
  root.style.setProperty('--slider-knob-bg', resolveZoneColor(ctrl.sliderThumbBg, '#e4e4e7'))
  root.style.setProperty('--slider-knob-border', resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor))
  root.style.setProperty(
    '--slider-glow',
    ctrl.sliderGlow > 0
      ? `0 0 8px ${rgba(resolveZoneColor(ctrl.sliderThumbBorder, vars.accentColor), ctrl.sliderGlow / 100)}, 0 2px 6px rgba(0, 0, 0, 0.45)`
      : '0 1px 4px rgba(0, 0, 0, 0.35)'
  )
  root.style.setProperty('--seg-track', resolveZoneColor(ctrl.segTrack, wellBg))
  root.style.setProperty('--seg-thumb', resolveZoneColor(ctrl.segThumb, selectedBg))
  root.style.setProperty('--seg-thumb-fg', resolveZoneColor(ctrl.segThumbText, vars.textPrimary))
  root.style.setProperty('--input-bg', resolveZoneColor(ctrl.inputBg, wellBg))
  root.style.setProperty('--input-bd', resolveZoneColor(ctrl.inputBorder, softLine))
  root.style.setProperty('--input-bd-focus', resolveZoneColor(ctrl.inputBorderFocus, vars.accentColor))
  root.style.setProperty('--placeholder', resolveZoneColor(ctrl.placeholderColor, vars.textTertiary))
  root.style.setProperty('--caret-color', resolveZoneColor(ctrl.caretColor, vars.accentColor))
  root.style.setProperty('--checkbox-accent', resolveZoneColor(ctrl.checkboxAccent, vars.accentColor))
  root.style.setProperty(
    '--scrollbar-thumb',
    ctrl.scrollbarThumb === 'auto'
      ? rgba(vars.borderColor, Math.min(0.85, Math.max(0.12, lineStrongAlpha * 1.2)))
      : rgba(
          ctrl.scrollbarThumb,
          (ctrl.scrollbarThumbOpacity === 'auto' ? 42 : ctrl.scrollbarThumbOpacity) / 100
        )
  )
  root.style.setProperty(
    '--scrollbar-thumb-hover',
    ctrl.scrollbarThumbHover === 'auto'
      ? rgba(vars.borderColor, Math.min(0.95, Math.max(0.24, lineStrongAlpha * 1.8)))
      : rgba(
          ctrl.scrollbarThumbHover,
          (ctrl.scrollbarThumbHoverOpacity === 'auto' ? 68 : ctrl.scrollbarThumbHoverOpacity) / 100
        )
  )
  root.style.setProperty('--scrollbar-w', `${ctrl.scrollbarWidth}px`)
  root.style.setProperty(
    '--selection-bg',
    ctrl.selectionBg === 'auto'
      ? accentWeak
      : rgba(ctrl.selectionBg, (ctrl.selectionBgOpacity === 'auto' ? 28 : ctrl.selectionBgOpacity) / 100)
  )
  root.style.setProperty('--selection-fg', resolveZoneColor(ctrl.selectionFg, 'inherit'))

  /* ---------- 6d. 图标与 10 分类强调色 ---------- */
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

  /* ---------- 6e. 图表色板接管 ---------- */
  const charts = v3.charts
  const semanticDefaults = [
    vars.warningColor,
    tintPairs[1][1],
    vars.dangerColor,
    tintPairs[2][1],
    vars.successColor,
    vars.accentColor,
    tintPairs[3][1],
    vars.textSecondary,
    vars.textTertiary,
    strongLine,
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
  root.style.setProperty('--chart-track', resolveZoneColor(charts.track, chipBg))
  root.style.setProperty('--chart-grid', resolveZoneColor(charts.grid, strongLine))
  root.style.setProperty('--chart-bar', resolveZoneColor(charts.bar, vars.accentColor))
  root.style.setProperty('--chart-bar-dim', resolveZoneColor(charts.barDim, rgba(vars.accentColor, 0.52)))

  /* ---------- 7. 收起态胶囊微件 ---------- */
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

  /* ---------- 8. 交互动效手感与边缘流光标记 ---------- */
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

  notifyThemeCustomState(vars, v3)
}

export interface SaveThemeCustomResult {
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
}

export interface SaveThemeCustomOptions {
  /** 为 true 时立即持久化并跨窗广播（用于开关、模板、图片上传、导入等离散操作） */
  immediate?: boolean
  /** 同步写入的 v3 扩展状态（缺省沿用当前内存态） */
  v3?: ThemeCustomV3
  /** 延迟防抖落盘时若触发存储配额警告的回调 */
  onStorageWarning?: (warning: string) => void
}

function persistAndBroadcastNow(normalized: ThemeCustomVars, normalizedV3: ThemeCustomV3): SaveThemeCustomResult {
  let storageWarning: string | undefined
  let bgImageInStorage = false
  if (typeof window !== 'undefined') {
    try {
      // 背景图独立落盘且仅在内容变化时写入，拖动滑块/改色时全程零序列化大图
      if (normalized.bgImageDataUrl !== lastPersistedBgImage) {
        if (normalized.bgImageDataUrl) {
          window.localStorage.setItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY, normalized.bgImageDataUrl)
        } else {
          window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
        }
        lastPersistedBgImage = normalized.bgImageDataUrl
      }
      const lightVars: ThemeCustomVars = { ...normalized, bgImageDataUrl: '' }
      window.localStorage.setItem(THEME_CUSTOM_VARS_STORAGE_KEY, JSON.stringify(lightVars))
      window.localStorage.setItem(THEME_CUSTOM_V3_STORAGE_KEY, JSON.stringify(normalizedV3))
      bgImageInStorage = true
    } catch {
      storageWarning = '本地存储空间不足，已仅应用于当前窗口'
    }
  }
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: bgImageInStorage ? { ...normalized, bgImageDataUrl: '' } : normalized,
    v3: normalizedV3,
    bgImageInStorage,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return { vars: normalized, v3: normalizedV3, storageWarning }
}

/** 立即冲刷待防抖的持久化与跨窗广播（关窗或组件卸载前调用防丢改动）。 */
export function flushPendingThemeCustomVars(): void {
  if (!pendingPersistVars) return
  const next = pendingPersistVars
  const nextV3 = pendingPersistV3 ?? lastActiveV3 ?? createDefaultThemeCustomV3()
  const warnCb = pendingStorageWarningHandler
  clearPendingPersistTimer()
  const res = persistAndBroadcastNow(next, nextV3)
  if (res.storageWarning && warnCb) {
    warnCb(res.storageWarning)
  }
}

function ensurePageHideFlush(): void {
  if (pageHideBound || typeof window === 'undefined') return
  pageHideBound = true
  window.addEventListener('pagehide', () => flushPendingThemeCustomVars())
}

export function saveAndBroadcastThemeCustomVars(vars: ThemeCustomVars, v3?: ThemeCustomV3): ThemeCustomVars {
  return saveThemeCustomVarsWithStatus(vars, { immediate: true, v3 }).vars
}

export function saveThemeCustomVarsWithStatus(
  vars: ThemeCustomVars,
  options?: SaveThemeCustomOptions
): SaveThemeCustomResult {
  const normalized = normalizeThemeCustomVars(vars)
  const normalizedV3 = options?.v3
    ? normalizeThemeCustomV3(options.v3)
    : lastActiveV3 ?? loadThemeCustomV3()
  // 当前窗口立即应用 CSS 变量保证跟手，持久化与跨窗广播支持 120ms 尾触发合并防抖
  applyThemeCustomVars(normalized, normalizedV3)

  if (options?.immediate) {
    clearPendingPersistTimer()
    return persistAndBroadcastNow(normalized, normalizedV3)
  }

  ensurePageHideFlush()
  pendingPersistVars = normalized
  pendingPersistV3 = normalizedV3
  pendingStorageWarningHandler = options?.onStorageWarning
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
  }
  pendingPersistTimer = setTimeout(() => {
    flushPendingThemeCustomVars()
  }, THEME_CUSTOM_SYNC_DEBOUNCE_MS)

  return { vars: normalized, v3: normalizedV3 }
}

export function saveThemeCustomState(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  options?: Omit<SaveThemeCustomOptions, 'v3'>
): SaveThemeCustomResult {
  return saveThemeCustomVarsWithStatus(vars, { ...options, v3 })
}

export function resetThemeCustomVars(): ThemeCustomVars {
  clearPendingPersistTimer()
  lastPersistedBgImage = ''
  const defaultV3 = createDefaultThemeCustomV3()
  lastActiveVars = DEFAULT_THEME_CUSTOM_VARS
  lastActiveV3 = defaultV3
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(THEME_CUSTOM_VARS_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_V3_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    } catch {
      // 忽略清理异常
    }
  }
  applyThemeCustomVars(DEFAULT_THEME_CUSTOM_VARS, defaultV3)
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: DEFAULT_THEME_CUSTOM_VARS,
    v3: defaultV3,
    bgImageInStorage: true,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return DEFAULT_THEME_CUSTOM_VARS
}

/** 格式化带本地时区偏移的 ISO 时间戳（如 2026-12-22T17:45:00+08:00） */
function formatLocalIsoTimestamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const offsetMin = -date.getTimezoneOffset()
  const sign = offsetMin >= 0 ? '+' : '-'
  const absMin = Math.abs(offsetMin)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`
  )
}

/** 生成默认主题导出文件名：desktophub-theme-YYYYMMDD-HHmmss.json */
export function buildThemeExportFileName(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp =
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  return `desktophub-theme-${stamp}.json`
}

export interface ExportThemeJsonOptions {
  baseTheme?: string
  presetName?: string
  now?: Date
  v3?: ThemeCustomV3
  assets?: Record<string, ThemeAssetExportEntry>
}

/** 构造导出文档的去重 assets 表，确保任意图片 base64 仅出现一次。 */
function buildExportAssetsMap(
  vars: ThemeCustomVars,
  v3: ThemeCustomV3,
  extraAssets?: Record<string, ThemeAssetExportEntry>
): { assets: Record<string, ThemeAssetExportEntry>; mainAssetId: string } {
  const assets: Record<string, ThemeAssetExportEntry> = {}
  const registerEntry = (id: string, entry: ThemeAssetExportEntry) => {
    if (isValidThemeAssetId(id) && !(id in assets)) {
      assets[id] = entry
    }
  }
  if (extraAssets) {
    for (const [id, entry] of Object.entries(extraAssets)) {
      registerEntry(id, entry)
    }
  }

  let mainAssetId = isValidThemeAssetId(v3.backdropAssetId) ? v3.backdropAssetId : ''
  if (vars.bgImageDataUrl) {
    try {
      const parsed = parseImageDataUrl(vars.bgImageDataUrl)
      mainAssetId = parsed.id
      registerEntry(parsed.id, {
        mime: parsed.mime,
        width: 0,
        height: 0,
        bytes: parsed.bytes,
        sha256: parsed.sha256,
        data: parsed.base64,
      })
    } catch {
      // 忽略异常无效数据 URL
    }
  }

  for (const assetId of collectReferencedAssetIds(v3)) {
    if (assetId in assets) continue
    const cached = getCachedThemeAssetSync(assetId)
    if (cached) {
      registerEntry(cached.id, toThemeAssetExportEntry(cached))
    }
  }
  return { assets, mainAssetId }
}

/**
 * 导出自说明 v3 JSON：
 * - 保留顶层平铺 params（69 项，兼容旧版导入忽略新字段）；
 * - 图片统一去重存入顶层 assets 表（每张图仅出现 1 次，彻底消除双写体积翻倍）；
 * - 完整携带 v3 分区背景、按钮四态阴影、文字阴影、立体层次、控件、图标与图表配置。
 */
export function exportThemeCustomVarsDocument(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): ThemeExportDocumentV3 {
  const normalized = normalizeThemeCustomVars(vars)
  const rawV3 = options?.v3 ? normalizeThemeCustomV3(options.v3) : lastActiveV3 ?? loadThemeCustomV3()
  const { assets, mainAssetId } = buildExportAssetsMap(normalized, rawV3, options?.assets)
  const exportV3: ThemeCustomV3 = {
    ...rawV3,
    backdropAssetId: mainAssetId || rawV3.backdropAssetId,
  }
  const exportParams: ThemeCustomVars = {
    ...normalized,
    bgImageDataUrl: '',
  }

  const baseTheme =
    options?.baseTheme === 'acrylic'
      ? 'acrylic'
      : options?.baseTheme === 'lumina'
        ? 'lumina'
        : options?.baseTheme === 'custom'
          ? 'custom'
          : 'dark'
  const groups = {} as Record<ThemeParamGroupId, ThemeExportGroup>

  for (const groupMeta of THEME_PARAM_GROUPS) {
    groups[groupMeta.id] = {
      label: groupMeta.label,
      items: {},
    }
  }

  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    const meta = THEME_PARAM_REGISTRY[key]
    const value = key === 'bgImageDataUrl' ? (mainAssetId ? `asset:${mainAssetId}` : '') : exportParams[key]
    const item: ThemeExportItem = {
      label: meta.label,
      value,
      cssVars: meta.cssVars,
      usedIn: meta.usedIn,
      format: meta.format,
    }
    if (meta.unit) item.unit = meta.unit
    if (meta.range) item.range = meta.range
    if (meta.options) item.options = meta.options
    if (key === 'bgImageDataUrl' && mainAssetId) {
      const entry = assets[mainAssetId]
      const kb = entry ? Math.max(1, Math.round(entry.bytes / 1024)) : 0
      item.note = `已去重存入顶层 assets['${mainAssetId}']（约 ${kb} KB），仅内嵌一份`
    }
    groups[meta.group].items[key] = item
  }

  const doc: ThemeExportDocumentV3 = {
    schemaVersion: 3,
    app: 'DesktopHub-Lite',
    exportedAt: formatLocalIsoTimestamp(options?.now),
    baseTheme,
    origin: baseTheme,
    baseTemplate: exportV3.baseTemplate,
    tone: exportV3.tone,
    groups,
    params: exportParams,
    v3: exportV3,
    assets,
  }
  const cleanName = typeof options?.presetName === 'string' ? options.presetName.trim() : ''
  if (cleanName) {
    doc.presetName = cleanName
  }
  return doc
}

export function exportThemeCustomVarsJson(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): string {
  return JSON.stringify(exportThemeCustomVarsDocument(vars, options), null, 2)
}

export interface ParsedThemeImportDocument {
  schemaVersion: 1 | 2 | 3
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  assets: Record<string, ThemeAssetExportEntry>
}

/**
 * 解析并严格校验导入的主题 JSON（支持 v3 / v2 / v1）：
 * - 校验 JSON 文本体积上限（4.5 MB），防止恶意超大文件卡死；
 * - 校验所有 assets 条目与内嵌 bgImageDataUrl 的魔数、体积上限（1.5 MB）与 SHA-256 完整性，拒绝静默丢图；
 * - v2 / v1 带图 JSON 自动去重升格至 v3.backdropAssetId + assets 表；
 * - v3 文档优先按 baseTemplate 叠加基础模板再应用参数覆盖。
 */
export function parseImportedThemeDocument(
  rawText: string,
  externalAssets?: Record<string, ThemeAssetExportEntry>
): ParsedThemeImportDocument {
  if (rawText.length > MAX_THEME_JSON_CHARS) {
    throw new Error('主题文件体积超过上限（最大 4.5 MB）')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    throw new Error('JSON 语法无效，请检查文件内容')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('无效的 JSON 配置格式')
  }

  const obj = parsed as Record<string, unknown>
  const versionRaw = obj.schemaVersion
  const schemaVersion: 1 | 2 | 3 = versionRaw === 3 ? 3 : versionRaw === 2 ? 2 : 1
  const knownKeys = new Set<string>(Object.keys(THEME_PARAM_REGISTRY))
  const merged: Record<string, unknown> = {}
  let matchedCount = 0

  // v3 支持基于 baseTemplate（graphite / acrylic）铺设底座
  const baseTplKey =
    obj.baseTemplate === 'acrylic'
      ? 'acrylic'
      : obj.baseTemplate === 'graphite'
        ? 'graphite'
        : null
  if (schemaVersion === 3 && baseTplKey) {
    Object.assign(merged, THEME_BASE_TEMPLATES[baseTplKey].patch)
  }

  const applyRecord = (source: Record<string, unknown>) => {
    for (const [key, val] of Object.entries(source)) {
      if (knownKeys.has(key) && val !== undefined) {
        merged[key] = val
        matchedCount++
      }
    }
  }

  // ③ 旧版 v1：优先兼容 { theme: { ... } }，否则兼容顶层扁平对象
  if (obj.theme && typeof obj.theme === 'object' && !Array.isArray(obj.theme)) {
    applyRecord(obj.theme as Record<string, unknown>)
  } else {
    applyRecord(obj)
  }

  // ② v2/v3 顶层 params
  if (obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)) {
    applyRecord(obj.params as Record<string, unknown>)
  }

  // ① v2/v3 groups.*.items.*.value（最高优先级，支持手工修改标注区 value）
  let assetRefFromGroup = ''
  if (obj.groups && typeof obj.groups === 'object' && !Array.isArray(obj.groups)) {
    for (const groupVal of Object.values(obj.groups as Record<string, unknown>)) {
      if (!groupVal || typeof groupVal !== 'object' || Array.isArray(groupVal)) continue
      const items = (groupVal as Record<string, unknown>).items
      if (!items || typeof items !== 'object' || Array.isArray(items)) continue
      for (const [key, entry] of Object.entries(items as Record<string, unknown>)) {
        if (!knownKeys.has(key)) continue
        if (entry && typeof entry === 'object' && !Array.isArray(entry) && 'value' in entry) {
          const val = (entry as Record<string, unknown>).value
          if (val !== undefined) {
            if (key === 'bgImageDataUrl' && typeof val === 'string' && val.startsWith('asset:')) {
              const id = val.slice(6).trim()
              if (isValidThemeAssetId(id)) assetRefFromGroup = id
              matchedCount++
            } else {
              merged[key] = val
              matchedCount++
            }
          }
        }
      }
    }
  }

  if (matchedCount === 0 && !obj.v3) {
    throw new Error('未在 JSON 中找到有效的主题外观参数')
  }

  // 解析并校验顶层 assets 表（若有）；.dhtheme 包通过 externalAssets 合并包内文件条目
  const assets: Record<string, ThemeAssetExportEntry> = {}
  if (externalAssets) {
    for (const [assetId, entry] of Object.entries(externalAssets)) {
      if (isValidThemeAssetId(assetId)) {
        assets[assetId] = entry
      }
    }
  }
  if (obj.assets && typeof obj.assets === 'object' && !Array.isArray(obj.assets)) {
    for (const [assetId, rawEntry] of Object.entries(obj.assets as Record<string, unknown>)) {
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
        throw new Error(`图片资产条目 ${assetId} 格式无效`)
      }
      const entry = rawEntry as Record<string, unknown>
      if (typeof entry.data !== 'string' || typeof entry.mime !== 'string') {
        // .dhtheme 包模式允许条目携带 file 路径并由 externalAssets / 缓存提供数据
        if (typeof entry.file === 'string' && entry.file.startsWith('assets/')) {
          const hitExternal =
            (isValidThemeAssetId(assetId) && assets[assetId]) ||
            (isValidThemeAssetId(assetId) ? (() => {
              const cached = getCachedThemeAssetSync(assetId)
              return cached ? toThemeAssetExportEntry(cached) : undefined
            })() : undefined)
          if (hitExternal) {
            assets[hitExternal.sha256.slice(0, 16)] = hitExternal
            continue
          }
        }
        throw new Error(`图片资产 ${assetId} 缺少 data 或 mime`)
      }
      const expectedSha = typeof entry.sha256 === 'string' ? entry.sha256 : undefined
      const dataUrl = `data:${entry.mime};base64,${entry.data}`
      const verified = parseImageDataUrl(dataUrl)
      if (expectedSha && expectedSha.trim().toLowerCase() !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 完整性校验失败（SHA-256 不一致）`)
      }
      if (isValidThemeAssetId(assetId) && assetId !== verified.id && assetId !== verified.sha256) {
        throw new Error(`图片资产 ${assetId} 与内容哈希不匹配`)
      }
      assets[verified.id] = {
        mime: verified.mime,
        width: typeof entry.width === 'number' && Number.isFinite(entry.width) ? Math.max(0, Math.round(entry.width)) : 0,
        height: typeof entry.height === 'number' && Number.isFinite(entry.height) ? Math.max(0, Math.round(entry.height)) : 0,
        bytes: verified.bytes,
        sha256: verified.sha256,
        data: verified.base64,
      }
    }
  }

  const normalizedV3 = normalizeThemeCustomV3(obj.v3)
  if (baseTplKey) normalizedV3.baseTemplate = baseTplKey
  if (obj.tone === 'light' || obj.tone === 'dark') normalizedV3.tone = obj.tone

  // 若旧 v1/v2 内嵌了 bgImageDataUrl，严格校验魔数并自动去重升格至 assets
  let inlineDataUrl = ''
  if (typeof merged.bgImageDataUrl === 'string' && merged.bgImageDataUrl.trim()) {
    const rawBg = merged.bgImageDataUrl.trim()
    if (rawBg.startsWith('asset:')) {
      const id = rawBg.slice(6).trim()
      if (isValidThemeAssetId(id)) normalizedV3.backdropAssetId = id
      merged.bgImageDataUrl = ''
    } else {
      const verified = parseImageDataUrl(rawBg)
      inlineDataUrl = verified.dataUrl
      normalizedV3.backdropAssetId = verified.id
      if (!(verified.id in assets)) {
        assets[verified.id] = {
          mime: verified.mime,
          width: 0,
          height: 0,
          bytes: verified.bytes,
          sha256: verified.sha256,
          data: verified.base64,
        }
      }
      merged.bgImageDataUrl = inlineDataUrl
    }
  }

  if (!normalizedV3.backdropAssetId && assetRefFromGroup) {
    normalizedV3.backdropAssetId = assetRefFromGroup
  }

  const normalizedVars = normalizeThemeCustomVars({ ...merged, enabled: true })
  if (!normalizedVars.bgImageDataUrl && normalizedV3.backdropAssetId) {
    const hit = assets[normalizedV3.backdropAssetId]
    if (hit) {
      normalizedVars.bgImageDataUrl = `data:${hit.mime};base64,${hit.data}`
    }
  }

  return {
    schemaVersion,
    vars: normalizedVars,
    v3: normalizedV3,
    assets,
  }
}

/** 解析并规范化导入的 JSON 配置（返回兼容的 ThemeCustomVars）。 */
export function parseImportedThemeCustomVarsJson(rawText: string): ThemeCustomVars {
  return parseImportedThemeDocument(rawText).vars
}

export interface CompressedBgImage {
  dataUrl: string
  width: number
  height: number
  bytes: number
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('无法解码图片文件'))
    }
    img.src = objectUrl
  })
}

function renderToDataUrl(
  img: HTMLImageElement,
  maxEdge: number,
  quality: number
): { dataUrl: string; width: number; height: number } {
  const srcW = img.naturalWidth || img.width
  const srcH = img.naturalHeight || img.height
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH, 1))
  const width = Math.max(1, Math.round(srcW * scale))
  const height = Math.max(1, Math.round(srcH * scale))

  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持 Canvas 压缩')
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, width, height)

  let dataUrl = canvas.toDataURL('image/webp', quality)
  if (!dataUrl.startsWith('data:image/webp')) {
    dataUrl = canvas.toDataURL('image/jpeg', quality)
  }
  return { dataUrl, width, height }
}

/**
 * 使用离屏 Canvas 将本地图片压缩至适配 WebView2 localStorage 配额的尺寸与体积。
 * 默认限制长边 <= 1280px，WebP/JPEG 质量 0.84；若结果仍偏大则自动二阶压缩。
 */
export async function compressBackgroundImageFile(file: File): Promise<CompressedBgImage> {
  if (!file.type.startsWith('image/')) {
    throw new Error('请选择图片文件（PNG / JPG / WebP）')
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('图片体积超过 25 MB，请先裁剪或压缩后再导入')
  }

  const img = await loadImageElement(file)
  let result = renderToDataUrl(img, 1280, 0.84)
  if (result.dataUrl.length > 900_000) {
    result = renderToDataUrl(img, 960, 0.74)
  }
  if (result.dataUrl.length > 1_400_000) {
    result = renderToDataUrl(img, 768, 0.68)
  }

  const base64Part = result.dataUrl.split(',')[1] ?? ''
  const bytes = Math.round((base64Part.length * 3) / 4)
  return { ...result, bytes }
}

export function estimateDataUrlBytes(dataUrl: string): number {
  if (!dataUrl) return 0
  const base64Part = dataUrl.split(',')[1] ?? ''
  return Math.round((base64Part.length * 3) / 4)
}

function sanitizePresetName(raw: string, fallback = '导入预设'): string {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned) return fallback
  const chars = [...cleaned]
  return chars.length > 24 ? chars.slice(0, 24).join('') : cleaned
}

function makeUniquePresetName(baseName: string, existing: readonly ThemeCustomPreset[]): string {
  const taken = new Set(existing.map((p) => p.name))
  if (!taken.has(baseName)) return baseName
  for (let i = 2; i < 999; i++) {
    const suffix = ` (${i})`
    const maxBase = Math.max(1, 24 - suffix.length)
    const truncated = [...baseName].slice(0, maxBase).join('')
    const candidate = `${truncated}${suffix}`
    if (!taken.has(candidate)) return candidate
  }
  return `${[...baseName].slice(0, 18).join('')}-${Date.now().toString(36)}`
}

/** 从导入 JSON 或文件名推导预设名称（优先 JSON 内 presetName / name）。 */
export function extractImportedPresetName(rawText: string, fileName?: string): string {
  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (typeof parsed.presetName === 'string' && parsed.presetName.trim()) {
        return sanitizePresetName(parsed.presetName)
      }
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        return sanitizePresetName(parsed.name)
      }
    }
  } catch {
    // 交由后续解析器抛错
  }
  if (fileName && fileName.trim()) {
    const stripped = fileName
      .trim()
      .replace(/^.*[\\/]/, '')
      .replace(/\.json$/i, '')
      .replace(/^desktophub-theme-/i, '')
    if (stripped.trim()) return sanitizePresetName(stripped)
  }
  return '导入预设'
}

function readPresetBgImage(presetId: string): string {
  if (typeof window === 'undefined') return ''
  try {
    return window.localStorage.getItem(`${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`) ?? ''
  } catch {
    return ''
  }
}

function writePresetBgImage(presetId: string, dataUrl: string): void {
  if (typeof window === 'undefined') return
  try {
    const key = `${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`
    if (dataUrl) window.localStorage.setItem(key, dataUrl)
    else window.localStorage.removeItem(key)
  } catch {
    // 忽略存储空间不足
  }
}

function removePresetBgImage(presetId: string): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.removeItem(`${THEME_CUSTOM_PRESET_BG_PREFIX}${presetId}`)
  } catch {
    // 忽略清理异常
  }
}

/** 读取本地保存的「自定义」主题预设库（自动按独立 key 或去重资产缓存拼装背景图）。 */
export function loadThemeCustomPresets(): ThemeCustomPresetStore {
  if (typeof window === 'undefined') return { activePresetId: null, presets: [] }
  try {
    const raw = window.localStorage.getItem(THEME_CUSTOM_PRESETS_STORAGE_KEY)
    if (!raw) return { activePresetId: null, presets: [] }
    const parsed = JSON.parse(raw) as Partial<ThemeCustomPresetStore>
    const rawList = Array.isArray(parsed?.presets) ? parsed.presets : []
    const presets: ThemeCustomPreset[] = []
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : ''
      if (!id) continue
      const name = sanitizePresetName(typeof entry.name === 'string' ? entry.name : '未命名预设', '未命名预设')
      const normalized = normalizeThemeCustomVars(entry.vars)
      const v3 = entry.v3 ? normalizeThemeCustomV3(entry.v3) : createDefaultThemeCustomV3()
      const cachedAsset = v3.backdropAssetId ? getCachedThemeAssetSync(v3.backdropAssetId) : null
      const bgImageDataUrl = normalized.bgImageDataUrl || cachedAsset?.dataUrl || readPresetBgImage(id)
      const source: ThemeCustomPresetSource =
        entry.source === 'imported' || entry.source === 'migrated' ? entry.source : 'saved'
      presets.push({
        id,
        name,
        vars: { ...normalized, enabled: true, bgImageDataUrl },
        v3,
        updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
        source,
      })
    }
    const activePresetId =
      typeof parsed?.activePresetId === 'string' && presets.some((p) => p.id === parsed.activePresetId)
        ? parsed.activePresetId
        : null
    return { activePresetId, presets }
  } catch {
    return { activePresetId: null, presets: [] }
  }
}

/** 持久化「自定义」主题预设库（若已通过 assetId 去重入库，不再往 localStorage 重复塞大图）。 */
export function saveThemeCustomPresets(store: ThemeCustomPresetStore): { store: ThemeCustomPresetStore; storageWarning?: string } {
  let storageWarning: string | undefined
  if (typeof window !== 'undefined') {
    try {
      const lightPresets: ThemeCustomPreset[] = store.presets.map((preset) => {
        const hasAssetId = Boolean(preset.v3?.backdropAssetId)
        if (!hasAssetId && preset.vars.bgImageDataUrl) {
          writePresetBgImage(preset.id, preset.vars.bgImageDataUrl)
        } else if (hasAssetId) {
          removePresetBgImage(preset.id)
        }
        return {
          ...preset,
          vars: { ...preset.vars, bgImageDataUrl: '' },
        }
      })
      window.localStorage.setItem(
        THEME_CUSTOM_PRESETS_STORAGE_KEY,
        JSON.stringify({
          activePresetId: store.activePresetId,
          presets: lightPresets,
        })
      )
    } catch {
      storageWarning = '本地存储空间不足，预设未能完整保存'
    }
  }
  return { store, storageWarning }
}

/** 仅更新当前激活预设 ID（用于恢复默认或手动另存后同步高亮态）。 */
export function setActiveThemeCustomPresetId(activePresetId: string | null): ThemeCustomPresetStore {
  const current = loadThemeCustomPresets()
  const nextActive =
    activePresetId && current.presets.some((p) => p.id === activePresetId) ? activePresetId : null
  const nextStore: ThemeCustomPresetStore = { ...current, activePresetId: nextActive }
  saveThemeCustomPresets(nextStore)
  return nextStore
}

/** 生成不冲突的预设 ID。 */
function createPresetId(): string {
  return `preset-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

/** 导入 JSON（兼容 v3/v2/v1）并同步写入内存资产缓存、保存为新预设、立刻激活并跨窗口同步。 */
export function upsertImportedThemePreset(
  rawText: string,
  fileName?: string
): {
  preset: ThemeCustomPreset
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
} {
  const imported = parseImportedThemeDocument(rawText)
  for (const [assetId, entry] of Object.entries(imported.assets)) {
    putCachedThemeAssetSync({
      id: assetId,
      mime: entry.mime,
      base64: entry.data,
      dataUrl: `data:${entry.mime};base64,${entry.data}`,
      sha256: entry.sha256,
      bytes: entry.bytes,
      width: entry.width,
      height: entry.height,
      createdAt: Date.now(),
    })
  }
  const current = loadThemeCustomPresets()
  const rawName = extractImportedPresetName(rawText, fileName)
  const uniqueName = makeUniquePresetName(rawName, current.presets)
  const preset: ThemeCustomPreset = {
    id: createPresetId(),
    name: uniqueName,
    vars: { ...imported.vars, enabled: true },
    v3: imported.v3,
    updatedAt: Date.now(),
    source: 'imported',
  }
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: preset.id,
    presets: [preset, ...current.presets],
  }
  const savedPresets = saveThemeCustomPresets(nextStore)
  const savedVars = saveThemeCustomVarsWithStatus(preset.vars, { immediate: true, v3: imported.v3 })
  return {
    preset,
    store: savedPresets.store,
    vars: savedVars.vars,
    v3: savedVars.v3,
    storageWarning: savedVars.storageWarning ?? savedPresets.storageWarning,
  }
}

/** 异步导入主题 JSON：在同步入库基础上等待 Rust 文件/IndexedDB 完整落盘并反馈任何配额/写入警告。 */
export async function upsertImportedThemePresetAsync(
  rawText: string,
  fileName?: string
): Promise<{
  preset: ThemeCustomPreset
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars
  v3: ThemeCustomV3
  storageWarning?: string
}> {
  const imported = parseImportedThemeDocument(rawText)
  const warnings: string[] = []
  for (const [assetId, entry] of Object.entries(imported.assets)) {
    const res = await saveThemeAssetFromExportEntry(entry, assetId)
    if (res.storageWarning) warnings.push(res.storageWarning)
  }
  const syncRes = upsertImportedThemePreset(rawText, fileName)
  if (syncRes.storageWarning) warnings.push(syncRes.storageWarning)
  return {
    ...syncRes,
    storageWarning: warnings.length > 0 ? warnings[0] : undefined,
  }
}

/** 将当前参数另存为命名预设并设为激活。 */
export function saveCurrentAsThemePreset(
  name: string,
  vars: ThemeCustomVars,
  v3?: ThemeCustomV3
): { preset: ThemeCustomPreset; store: ThemeCustomPresetStore; storageWarning?: string } {
  const current = loadThemeCustomPresets()
  const baseName = sanitizePresetName(name, '我的预设')
  const uniqueName = makeUniquePresetName(baseName, current.presets)
  const normalized = normalizeThemeCustomVars({ ...vars, enabled: true })
  const normalizedV3 = v3 ? normalizeThemeCustomV3(v3) : lastActiveV3 ?? loadThemeCustomV3()
  const preset: ThemeCustomPreset = {
    id: createPresetId(),
    name: uniqueName,
    vars: normalized,
    v3: normalizedV3,
    updatedAt: Date.now(),
    source: 'saved',
  }
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: preset.id,
    presets: [preset, ...current.presets],
  }
  const saved = saveThemeCustomPresets(nextStore)
  return { preset, store: saved.store, storageWarning: saved.storageWarning }
}

/** 切换并立即应用指定预设，广播给全部窗口。 */
export function selectThemeCustomPreset(
  presetId: string
): {
  preset: ThemeCustomPreset | null
  store: ThemeCustomPresetStore
  vars: ThemeCustomVars | null
  v3: ThemeCustomV3 | null
} {
  const current = loadThemeCustomPresets()
  const found = current.presets.find((p) => p.id === presetId) ?? null
  if (!found) return { preset: null, store: current, vars: null, v3: null }
  const nextStore: ThemeCustomPresetStore = {
    ...current,
    activePresetId: found.id,
  }
  saveThemeCustomPresets(nextStore)
  const nextV3 = found.v3 ? normalizeThemeCustomV3(found.v3) : createDefaultThemeCustomV3()
  const res = saveThemeCustomVarsWithStatus({ ...found.vars, enabled: true }, { immediate: true, v3: nextV3 })
  return { preset: found, store: nextStore, vars: res.vars, v3: res.v3 }
}

/** 删除指定预设并清理对应旧版背景图 key（删除当前激活预设时仅取消选中，保留当前渲染参数）。 */
export function deleteThemeCustomPreset(presetId: string): ThemeCustomPresetStore {
  const current = loadThemeCustomPresets()
  const nextPresets = current.presets.filter((p) => p.id !== presetId)
  removePresetBgImage(presetId)
  const nextStore: ThemeCustomPresetStore = {
    activePresetId: current.activePresetId === presetId ? null : current.activePresetId,
    presets: nextPresets,
  }
  saveThemeCustomPresets(nextStore)
  return nextStore
}

/** 老用户一次性平滑迁移：此前已开启旧版 customVars 时沉淀为「我的自定义」预设并提示切换到 custom 主题。 */
export function migrateLegacyCustomThemeIfNeeded(
  currentTheme: string
): { migrated: boolean; shouldSwitchToCustom: boolean } {
  if (typeof window === 'undefined') return { migrated: false, shouldSwitchToCustom: false }
  try {
    if (window.localStorage.getItem(THEME_CUSTOM_MIGRATED_STORAGE_KEY) === '1') {
      return { migrated: false, shouldSwitchToCustom: false }
    }
    window.localStorage.setItem(THEME_CUSTOM_MIGRATED_STORAGE_KEY, '1')
    const raw = window.localStorage.getItem(THEME_CUSTOM_VARS_STORAGE_KEY)
    if (!raw) return { migrated: false, shouldSwitchToCustom: false }
    const legacyVars = loadThemeCustomVars()
    if (!legacyVars.enabled) return { migrated: false, shouldSwitchToCustom: false }
    const currentPresets = loadThemeCustomPresets()
    if (currentPresets.presets.length === 0) {
      const preset: ThemeCustomPreset = {
        id: createPresetId(),
        name: '我的自定义',
        vars: { ...legacyVars, enabled: true },
        v3: loadThemeCustomV3(),
        updatedAt: Date.now(),
        source: 'migrated',
      }
      saveThemeCustomPresets({
        activePresetId: preset.id,
        presets: [preset],
      })
    }
    return { migrated: true, shouldSwitchToCustom: currentTheme !== 'custom' }
  } catch {
    return { migrated: false, shouldSwitchToCustom: false }
  }
}

/** 按当前主题严格互斥同步自定义变量（非 custom 主题一律彻底剥离，绝不删除已保存预设与参数）。 */
export function syncThemeCustomVarsForTheme(theme: string): void {
  if (typeof document === 'undefined') return
  if (theme === 'custom') {
    const loaded = loadThemeCustomVars()
    const loadedV3 = loadThemeCustomV3()
    applyThemeCustomVars({ ...loaded, enabled: true }, loadedV3)
  } else {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
  }
}

let syncInitialized = false

export function initThemeCustomVarsSync(): void {
  if (typeof window === 'undefined') return
  const domTheme = document.documentElement.dataset.theme
  if (domTheme && domTheme !== 'custom') {
    applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
  } else {
    applyThemeCustomVars(loadThemeCustomVars(), loadThemeCustomV3())
  }
  if (syncInitialized) return
  syncInitialized = true

  window.addEventListener('storage', (e) => {
    if (
      e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
      e.key === THEME_CUSTOM_V3_STORAGE_KEY ||
      e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY ||
      e.key === THEME_CUSTOM_PRESETS_STORAGE_KEY
    ) {
      const curTheme = document.documentElement.dataset.theme
      if (curTheme && curTheme !== 'custom') {
        applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
        return
      }
      const loaded = loadThemeCustomVars()
      const loadedV3 = loadThemeCustomV3()
      applyThemeCustomVars(curTheme === 'custom' ? { ...loaded, enabled: true } : loaded, loadedV3)
    }
  })

  void listenHost<ThemeCustomSyncPayload | ThemeCustomVars>(THEME_CUSTOM_VARS_EVENT, (payload) => {
    const curTheme = document.documentElement.dataset.theme
    if (curTheme && curTheme !== 'custom') {
      applyThemeCustomVars({ ...DEFAULT_THEME_CUSTOM_VARS, enabled: false }, DEFAULT_THEME_CUSTOM_V3)
      return
    }
    if (payload && typeof payload === 'object' && 'senderId' in payload && 'vars' in payload) {
      if (payload.senderId === WINDOW_SYNC_SENDER_ID) return
      const normalized = normalizeThemeCustomVars(payload.vars)
      const nextV3 = payload.v3 ? normalizeThemeCustomV3(payload.v3) : loadThemeCustomV3()
      const bgImageDataUrl =
        payload.bgImageInStorage && !normalized.bgImageDataUrl
          ? readStoredBgImage()
          : normalized.bgImageDataUrl
      applyThemeCustomVars(
        {
          ...normalized,
          enabled: curTheme === 'custom' ? true : normalized.enabled,
          bgImageDataUrl,
        },
        nextV3
      )
      return
    }
    const normalized = normalizeThemeCustomVars(payload)
    applyThemeCustomVars(curTheme === 'custom' ? { ...normalized, enabled: true } : normalized, loadThemeCustomV3())
  }).catch(() => {})
}
