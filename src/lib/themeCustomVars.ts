/**
 * 主题外观全量自定义参数（单一权威元数据注册表 + 跨窗口实时同步 + 自说明 JSON 导出/导入）。
 *
 * 设计要点：
 * 1. THEME_PARAM_REGISTRY 是全部 69 个参数的唯一事实源，统一驱动默认值、范围归一化、UI 控件元数据与导出 JSON 标注。
 * 2. 100% 向后兼容旧版 35 个字段名与 localStorage 存储键（背景图独立存 key 防止拖动滑块卡顿）。
 * 3. 导出格式升级为 schemaVersion: 2 自说明 JSON：groups 按 8 大分组标注每个参数的中文名、当前值、真实写入的 CSS 变量列表与落点说明，并保留顶层平铺 params。
 */
import { emitHost, listenHost } from '@/lib/desktop/desktop'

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

export interface ThemeExportDocumentV2 {
  schemaVersion: 2
  app: 'DesktopHub-Lite'
  exportedAt: string
  baseTheme: string
  groups: Record<ThemeParamGroupId, ThemeExportGroup>
  params: ThemeCustomVars
}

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
    cssVars: ['--r-pop', '--glass-radius-panel', '--desk-expanded-radius', '--custom-r-pop'],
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
    cssVars: ['--r-card', '--glass-radius-card', '--custom-r-card'],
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
    cssVars: ['--r-chip', '--glass-radius-chip', '--glass-radius-tag', '--custom-r-chip'],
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
    cssVars: ['--btn-press-transform'],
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
export const THEME_CUSTOM_BG_IMAGE_STORAGE_KEY = 'dh-theme-custom-bg-image-v1'
export const THEME_CUSTOM_SYNC_DEBOUNCE_MS = 120
const THEME_CUSTOM_VARS_EVENT = 'theme-custom-vars-changed'
const WINDOW_SYNC_SENDER_ID = `theme-sync-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

interface ThemeCustomSyncPayload {
  senderId: string
  vars: ThemeCustomVars
  bgImageInStorage: boolean
}

let lastPersistedBgImage: string | null = null
let lastAppliedBgImageDataUrl: string | null = null
let lastAppliedRoot: HTMLElement | null = null
let pendingPersistVars: ThemeCustomVars | null = null
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null
let pendingStorageWarningHandler: ((warning: string) => void) | undefined
let pageHideBound = false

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

  radiusPop: 20,
  radiusBar: 17,
  radiusCard: 12,
  radiusTile: 10,
  radiusChip: 10,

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

      radiusPop: 20,
      radiusBar: 17,
      radiusCard: 12,
      radiusTile: 10,
      radiusChip: 10,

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

      radiusPop: 20,
      radiusBar: 17,
      radiusCard: 12,
      radiusTile: 10,
      radiusChip: 10,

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
  { label: '冷灰蓝', color: '#222c3c' },
  { label: '午夜青', color: '#132229' },
  { label: '深海紫', color: '#211c2e' },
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
    opacity: 94,
  },
  {
    id: 'aurora-teal',
    label: '极光蓝青',
    start: '#0f3d56',
    mid: '#115e59',
    end: '#0b192c',
    angle: 135,
    opacity: 52,
  },
  {
    id: 'graphite-dusk',
    label: '石墨暮紫',
    start: '#2b1e3f',
    mid: '#1f1c2e',
    end: '#141418',
    angle: 145,
    opacity: 68,
  },
  {
    id: 'warm-amber',
    label: '暖炭琥珀',
    start: '#3b2514',
    mid: '#261d19',
    end: '#181615',
    angle: 135,
    opacity: 66,
  },
  {
    id: 'emerald-pine',
    label: '翡翠深林',
    start: '#0d3328',
    mid: '#142e2a',
    end: '#0d1717',
    angle: 140,
    opacity: 58,
  },
  {
    id: 'crimson-twilight',
    label: '暮光绯红',
    start: '#3f1828',
    mid: '#28192a',
    end: '#15131c',
    angle: 145,
    opacity: 64,
  },
] as const

export const THEME_ACCENT_PRESETS = [
  { label: '磨砂银', color: '#d4d4d8' },
  { label: '天蓝', color: '#38bdf8' },
  { label: '翠绿', color: '#34d399' },
  { label: '淡紫', color: '#a78bfa' },
  { label: '琥珀', color: '#fbbf24' },
  { label: '珊瑚', color: '#fb7185' },
] as const

export const THEME_TEXT_PRESETS = [
  { label: '石墨白', primary: '#ededf0', secondary: '#a1a1aa', tertiary: '#71717a' },
  { label: '冷白', primary: '#f1f5f9', secondary: '#cbd5e1', tertiary: '#94a3b8' },
  { label: '暖米白', primary: '#f5f0e8', secondary: '#d6cdc0', tertiary: '#a89f91' },
  { label: '冰蓝白', primary: '#e0f2fe', secondary: '#bae6fd', tertiary: '#7dd3fc' },
] as const

export const THEME_BORDER_PRESETS = [
  { label: '纯白', color: '#ffffff' },
  { label: '冰蓝白', color: '#bacee8' },
  { label: '冷银灰', color: '#cbd5e1' },
  { label: '天蓝光', color: '#7dd3fc' },
  { label: '暖金白', color: '#fde68a' },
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
  /* 圆角几何体系 */
  '--r-pop',
  '--glass-radius-panel',
  '--desk-expanded-radius',
  '--custom-r-pop',
  '--r-bar',
  '--custom-r-bar',
  '--r-card',
  '--glass-radius-card',
  '--custom-r-card',
  '--r-tile',
  '--custom-r-tile',
  '--r-chip',
  '--glass-radius-chip',
  '--glass-radius-tag',
  '--custom-r-chip',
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
  '--btn-press-transform',
] as const

export function applyThemeCustomVars(vars: ThemeCustomVars): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (!vars.enabled) {
    delete root.dataset.themeCustom
    delete root.dataset.themeCustomBg
    lastAppliedBgImageDataUrl = null
    lastAppliedRoot = root
    for (const key of CUSTOM_CSS_KEYS) {
      root.style.removeProperty(key)
    }
    return
  }

  const effectiveMode: ThemeBgMode =
    vars.bgMode === 'image' && !vars.bgImageDataUrl ? 'solid' : vars.bgMode

  const blurCss = vars.blur > 0 ? `blur(${vars.blur}px) saturate(${vars.saturate}%)` : 'none'
  const borderAlpha = vars.borderOpacity / 100
  const collapsedBorderAlpha = Math.min(0.22, borderAlpha * 0.45)
  const lineAlpha = vars.lineOpacity / 100
  const lineStrongAlpha = vars.lineStrongOpacity / 100
  const highlightAlpha = vars.highlightOpacity / 100
  const shadowAlpha = vars.shadowStrength / 100

  root.dataset.themeCustom = '1'
  root.dataset.themeCustomBg = effectiveMode

  /* ---------- 1. 壳体背景层与材质 ---------- */
  if (effectiveMode === 'gradient') {
    const gAlpha = vars.gradientOpacity / 100
    const popAlpha = Math.min(0.98, Math.max(0.68, gAlpha + 0.18))
    const shellBg = rgba(vars.gradientStart, gAlpha)
    const shellGrad = buildGradientCss(vars, gAlpha)
    const popBg = rgba(vars.gradientEnd, popAlpha)
    const popGrad = buildGradientCss(vars, popAlpha)
    root.style.setProperty('--custom-shell-bg', shellBg)
    root.style.setProperty('--custom-shell-grad', shellGrad)
    root.style.setProperty('--custom-shell-pop-bg', popBg)
    root.style.setProperty('--custom-shell-pop-grad', popGrad)
    root.style.setProperty('--bar-bg', shellBg)
    root.style.setProperty('--surface', shellBg)
    root.style.setProperty('--surface-glass', shellGrad)
    root.style.setProperty('--glass-outer-bg', shellBg)
    root.style.setProperty('--glass-ear-bridge-bg', shellBg)
  } else if (effectiveMode === 'image') {
    const imgOpacity = vars.bgImageOpacity / 100
    const imgDim = vars.bgImageDim / 100
    const baseAlpha = Math.max(0.18, Math.min(0.86, 0.26 + imgDim * 0.45))
    const shellBg = rgba(vars.bgColor, Math.min(0.94, baseAlpha + 0.24))
    const imgBase = rgba(vars.bgColor, baseAlpha)
    root.style.setProperty('--custom-shell-bg', shellBg)
    root.style.setProperty('--custom-shell-grad', 'none')
    root.style.setProperty('--custom-shell-pop-bg', rgba(vars.bgColor, 0.78))
    root.style.setProperty('--custom-shell-pop-grad', 'none')
    root.style.setProperty('--bar-bg', shellBg)
    root.style.setProperty('--surface', imgBase)
    root.style.setProperty('--surface-glass', shellBg)
    root.style.setProperty('--glass-outer-bg', shellBg)
    root.style.setProperty('--glass-ear-bridge-bg', shellBg)
    if (lastAppliedRoot !== root || lastAppliedBgImageDataUrl !== vars.bgImageDataUrl) {
      root.style.setProperty('--custom-bg-image-url', `url("${vars.bgImageDataUrl}")`)
      lastAppliedBgImageDataUrl = vars.bgImageDataUrl
      lastAppliedRoot = root
    }
    root.style.setProperty('--custom-bg-image-fit', vars.bgImageFit)
    root.style.setProperty('--custom-bg-image-opacity', imgOpacity.toFixed(3))
    root.style.setProperty('--custom-bg-image-dim', imgDim.toFixed(3))
    root.style.setProperty(
      '--custom-bg-image-filter',
      vars.bgImageBlur > 0 ? `blur(${vars.bgImageBlur}px)` : 'none'
    )
    root.style.setProperty(
      '--custom-bg-image-scale',
      vars.bgImageBlur > 0 ? `scale(${(1 + Math.min(0.16, vars.bgImageBlur * 0.008)).toFixed(3)})` : 'none'
    )
    root.style.setProperty('--custom-bg-image-base', imgBase)
  } else {
    const alpha = vars.bgOpacity / 100
    const alphaTop = Math.min(1, alpha + 0.03)
    const alphaBottom = Math.max(0.06, alpha - 0.03)
    const popAlpha = Math.min(0.98, Math.max(0.58, alpha + 0.24))
    const shellBg = rgba(vars.bgColor, alpha)
    const solidGrad = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 6, alphaTop)} 0%, ${shiftRgb(vars.bgColor, -5, alphaBottom)} 100%)`
    const popGrad = `linear-gradient(145deg, ${shiftRgb(vars.bgColor, 5, popAlpha)} 0%, ${shiftRgb(vars.bgColor, -5, Math.max(0.52, popAlpha - 0.05))} 100%)`
    root.style.setProperty('--custom-shell-bg', shellBg)
    root.style.setProperty('--custom-shell-grad', solidGrad)
    root.style.setProperty('--custom-shell-pop-bg', rgba(vars.bgColor, popAlpha))
    root.style.setProperty('--custom-shell-pop-grad', popGrad)
    root.style.setProperty('--bar-bg', shellBg)
    root.style.setProperty('--surface', shellBg)
    root.style.setProperty('--surface-glass', solidGrad)
    root.style.setProperty('--glass-outer-bg', shellBg)
    root.style.setProperty('--glass-ear-bridge-bg', shellBg)
  }

  if (effectiveMode !== 'image') {
    lastAppliedBgImageDataUrl = null
    lastAppliedRoot = root
    root.style.removeProperty('--custom-bg-image-url')
    root.style.removeProperty('--custom-bg-image-fit')
    root.style.removeProperty('--custom-bg-image-opacity')
    root.style.removeProperty('--custom-bg-image-dim')
    root.style.removeProperty('--custom-bg-image-filter')
    root.style.removeProperty('--custom-bg-image-scale')
    root.style.removeProperty('--custom-bg-image-base')
  }

  root.style.setProperty('--custom-shell-blur', blurCss)
  root.style.setProperty('--glass-backdrop', blurCss)
  root.style.setProperty('--glass-outer-blur', blurCss)
  root.style.setProperty('--glass-blur', `${vars.blur}px`)
  root.style.setProperty('--glass-saturate', `${vars.saturate}%`)

  root.style.setProperty('--page-bg', vars.pageBgColor)
  root.style.setProperty('--stage-1', shiftRgb(vars.pageBgColor, 6))
  root.style.setProperty('--stage-2', shiftRgb(vars.pageBgColor, -5))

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

  /* ---------- 3. 边框、描边、高光与阴影 ---------- */
  const shellBorder = rgba(vars.borderColor, borderAlpha)
  const collapsedBorder = rgba(vars.borderColor, collapsedBorderAlpha)
  const softLine = rgba(vars.borderColor, lineAlpha)
  const strongLine = rgba(vars.borderColor, lineStrongAlpha)
  const highlight = rgba(vars.highlightColor, highlightAlpha)
  const cardHighlight = rgba(vars.highlightColor, Math.min(1, highlightAlpha * 0.65))
  const selectedHighlight = rgba(vars.highlightColor, Math.min(1, highlightAlpha * 1.15))

  const outerShadow = `inset 0 1px 0 ${highlight}, 0 0 0 1px ${shellBorder}, 0 22px 48px rgba(0, 0, 0, ${shadowAlpha.toFixed(3)}), 0 6px 16px rgba(0, 0, 0, ${(shadowAlpha * 0.62).toFixed(3)})`
  const collapsedShadow = `inset 0 1px 0 ${highlight}, inset 0 0 0 1px ${collapsedBorder}, 0 12px 28px rgba(0, 0, 0, ${(shadowAlpha * 0.68).toFixed(3)})`
  const popShadow = `inset 0 1px 0 ${highlight}, 0 16px 38px rgba(0, 0, 0, ${Math.min(0.95, shadowAlpha * 1.05).toFixed(3)})`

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
  root.style.setProperty('--island-top-sheen', highlight)
  root.style.setProperty('--glass-outer-highlight', highlight)
  root.style.setProperty('--card-shadow', `inset 0 1px 0 ${cardHighlight}`)
  root.style.setProperty('--glass-surface-shadow', `inset 0 1px 0 ${cardHighlight}`)
  root.style.setProperty('--glass-selected-shadow', `inset 0 1px 0 ${selectedHighlight}`)
  root.style.setProperty('--seg-thumb-shadow', `inset 0 1px 0 ${selectedHighlight}`)

  root.style.setProperty('--custom-shell-shadow', outerShadow)
  root.style.setProperty('--custom-shell-shadow-collapsed', collapsedShadow)
  root.style.setProperty('--glass-outer-shadow', outerShadow)
  root.style.setProperty('--island-drop-shadow', outerShadow)
  root.style.setProperty('--bar-shadow', outerShadow)
  root.style.setProperty('--pop-shadow', popShadow)

  /* ---------- 4. 文字层级 ---------- */
  root.style.setProperty('--text', vars.textPrimary)
  root.style.setProperty('--text-2', vars.textSecondary)
  root.style.setProperty('--text-3', vars.textTertiary)
  root.style.setProperty('--glass-text-1', vars.textPrimary)
  root.style.setProperty('--glass-text-2', vars.textSecondary)
  root.style.setProperty('--glass-text-3', vars.textTertiary)

  /* ---------- 5. 强调与语义色 ---------- */
  const accentHover = shiftRgb(vars.accentColor, 20)
  const accentInk = shiftRgb(vars.accentColor, 36)
  const accentWeak = rgba(vars.accentColor, 0.16)
  const accentRing = rgba(vars.accentColor, 0.38)
  const accentText = relativeLuminance(vars.accentColor) > 0.52 ? '#141417' : '#f8fafc'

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
  root.style.setProperty('--glass-focus-ring', `0 0 0 2px ${vars.pageBgColor}, 0 0 0 3.5px ${accentRing}`)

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

  /* ---------- 6. 圆角几何体系 ---------- */
  const rPop = `${vars.radiusPop}px`
  const rBar = `${vars.radiusBar}px`
  const rCard = `${vars.radiusCard}px`
  const rTile = `${vars.radiusTile}px`
  const rChip = `${vars.radiusChip}px`
  const rTag = `${Math.max(2, Math.round(vars.radiusChip * 0.6))}px`

  root.style.setProperty('--r-pop', rPop)
  root.style.setProperty('--glass-radius-panel', rPop)
  root.style.setProperty('--desk-expanded-radius', rPop)
  root.style.setProperty('--custom-r-pop', rPop)

  root.style.setProperty('--r-bar', rBar)
  root.style.setProperty('--custom-r-bar', rBar)

  root.style.setProperty('--r-card', rCard)
  root.style.setProperty('--glass-radius-card', rCard)
  root.style.setProperty('--custom-r-card', rCard)

  root.style.setProperty('--r-tile', rTile)
  root.style.setProperty('--custom-r-tile', rTile)

  root.style.setProperty('--r-chip', rChip)
  root.style.setProperty('--glass-radius-chip', rChip)
  root.style.setProperty('--glass-radius-tag', rTag)
  root.style.setProperty('--custom-r-chip', rChip)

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

  /* ---------- 8. 交互动效手感 ---------- */
  root.style.setProperty('--dur-fast', `${vars.durFastMs}ms`)
  root.style.setProperty('--dur', `${vars.durMs}ms`)
  root.style.setProperty('--seg-dur', `${vars.segDurMs}ms`)
  root.style.setProperty('--panel-enter-dur', `${vars.panelEnterDurMs}ms`)
  root.style.setProperty('--btn-press-transform', `scale(${(vars.btnPressScale / 100).toFixed(2)})`)
}

export interface SaveThemeCustomResult {
  vars: ThemeCustomVars
  storageWarning?: string
}

export interface SaveThemeCustomOptions {
  /** 为 true 时立即持久化并跨窗广播（用于开关、模板、图片上传、导入等离散操作） */
  immediate?: boolean
  /** 延迟防抖落盘时若触发存储配额警告的回调 */
  onStorageWarning?: (warning: string) => void
}

function persistAndBroadcastNow(normalized: ThemeCustomVars): SaveThemeCustomResult {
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
      bgImageInStorage = true
    } catch {
      storageWarning = '本地存储空间不足，已仅应用于当前窗口'
    }
  }
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: bgImageInStorage ? { ...normalized, bgImageDataUrl: '' } : normalized,
    bgImageInStorage,
  }
  void emitHost(THEME_CUSTOM_VARS_EVENT, payload).catch(() => {})
  return { vars: normalized, storageWarning }
}

/** 立即冲刷待防抖的持久化与跨窗广播（关窗或组件卸载前调用防丢改动）。 */
export function flushPendingThemeCustomVars(): void {
  if (!pendingPersistVars) return
  const next = pendingPersistVars
  const warnCb = pendingStorageWarningHandler
  clearPendingPersistTimer()
  const res = persistAndBroadcastNow(next)
  if (res.storageWarning && warnCb) {
    warnCb(res.storageWarning)
  }
}

function ensurePageHideFlush(): void {
  if (pageHideBound || typeof window === 'undefined') return
  pageHideBound = true
  window.addEventListener('pagehide', () => flushPendingThemeCustomVars())
}

export function saveAndBroadcastThemeCustomVars(vars: ThemeCustomVars): ThemeCustomVars {
  return saveThemeCustomVarsWithStatus(vars, { immediate: true }).vars
}

export function saveThemeCustomVarsWithStatus(
  vars: ThemeCustomVars,
  options?: SaveThemeCustomOptions
): SaveThemeCustomResult {
  const normalized = normalizeThemeCustomVars(vars)
  // 当前窗口立即应用 CSS 变量保证跟手，持久化与跨窗广播支持 120ms 尾触发合并防抖
  applyThemeCustomVars(normalized)

  if (options?.immediate) {
    clearPendingPersistTimer()
    return persistAndBroadcastNow(normalized)
  }

  ensurePageHideFlush()
  pendingPersistVars = normalized
  pendingStorageWarningHandler = options?.onStorageWarning
  if (pendingPersistTimer !== null) {
    clearTimeout(pendingPersistTimer)
  }
  pendingPersistTimer = setTimeout(() => {
    flushPendingThemeCustomVars()
  }, THEME_CUSTOM_SYNC_DEBOUNCE_MS)

  return { vars: normalized }
}

export function resetThemeCustomVars(): ThemeCustomVars {
  clearPendingPersistTimer()
  lastPersistedBgImage = ''
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(THEME_CUSTOM_VARS_STORAGE_KEY)
      window.localStorage.removeItem(THEME_CUSTOM_BG_IMAGE_STORAGE_KEY)
    } catch {
      // 忽略清理异常
    }
  }
  applyThemeCustomVars(DEFAULT_THEME_CUSTOM_VARS)
  const payload: ThemeCustomSyncPayload = {
    senderId: WINDOW_SYNC_SENDER_ID,
    vars: DEFAULT_THEME_CUSTOM_VARS,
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
  now?: Date
}

/** 导出自说明 v2 JSON（按 8 大分组逐项标注中文名、当前值、真实写入的 CSS 变量与落点，并保留顶层平铺 params） */
export function exportThemeCustomVarsDocument(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): ThemeExportDocumentV2 {
  const normalized = normalizeThemeCustomVars(vars)
  const baseTheme = options?.baseTheme === 'acrylic' ? 'acrylic' : 'dark'
  const groups = {} as Record<ThemeParamGroupId, ThemeExportGroup>

  for (const groupMeta of THEME_PARAM_GROUPS) {
    groups[groupMeta.id] = {
      label: groupMeta.label,
      items: {},
    }
  }

  for (const key of Object.keys(THEME_PARAM_REGISTRY) as Array<keyof ThemeCustomVars>) {
    const meta = THEME_PARAM_REGISTRY[key]
    const value = normalized[key]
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
    if (key === 'bgImageDataUrl' && typeof value === 'string' && value) {
      const bytes = estimateDataUrlBytes(value)
      item.note = `已内嵌压缩图片 Data URL（约 ${Math.max(1, Math.round(bytes / 1024))} KB），可直接随 JSON 迁移复现`
    }
    groups[meta.group].items[key] = item
  }

  return {
    schemaVersion: 2,
    app: 'DesktopHub-Lite',
    exportedAt: formatLocalIsoTimestamp(options?.now),
    baseTheme,
    groups,
    params: normalized,
  }
}

export function exportThemeCustomVarsJson(
  vars: ThemeCustomVars,
  options?: ExportThemeJsonOptions
): string {
  return JSON.stringify(exportThemeCustomVarsDocument(vars, options), null, 2)
}

/**
 * 解析并规范化导入的 JSON 配置。
 * 优先级：① v2 groups.*.items.*.value（支持手工只改标注区 value）
 *        > ② v2 顶层 params.*
 *        > ③ 旧版 v1 theme.* 或纯扁平键值对 JSON
 */
export function parseImportedThemeCustomVarsJson(rawText: string): ThemeCustomVars {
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
  const knownKeys = new Set<string>(Object.keys(THEME_PARAM_REGISTRY))
  const merged: Record<string, unknown> = {}
  let matchedCount = 0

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

  // ② v2 顶层 params
  if (obj.params && typeof obj.params === 'object' && !Array.isArray(obj.params)) {
    applyRecord(obj.params as Record<string, unknown>)
  }

  // ① v2 groups.*.items.*.value（最高优先级，支持用户只修改标注区里的 value）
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
            merged[key] = val
            matchedCount++
          }
        }
      }
    }
  }

  if (matchedCount === 0) {
    throw new Error('未在 JSON 中找到有效的主题外观参数')
  }

  return normalizeThemeCustomVars({ ...merged, enabled: true })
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

let syncInitialized = false

export function initThemeCustomVarsSync(): void {
  if (typeof window === 'undefined') return
  applyThemeCustomVars(loadThemeCustomVars())
  if (syncInitialized) return
  syncInitialized = true

  window.addEventListener('storage', (e) => {
    if (
      e.key === THEME_CUSTOM_VARS_STORAGE_KEY ||
      e.key === THEME_CUSTOM_BG_IMAGE_STORAGE_KEY
    ) {
      applyThemeCustomVars(loadThemeCustomVars())
    }
  })

  void listenHost<ThemeCustomSyncPayload | ThemeCustomVars>(THEME_CUSTOM_VARS_EVENT, (payload) => {
    if (payload && typeof payload === 'object' && 'senderId' in payload && 'vars' in payload) {
      if (payload.senderId === WINDOW_SYNC_SENDER_ID) return
      const normalized = normalizeThemeCustomVars(payload.vars)
      const bgImageDataUrl =
        payload.bgImageInStorage && !normalized.bgImageDataUrl
          ? readStoredBgImage()
          : normalized.bgImageDataUrl
      applyThemeCustomVars({ ...normalized, bgImageDataUrl })
      return
    }
    const normalized = normalizeThemeCustomVars(payload)
    applyThemeCustomVars(normalized)
  }).catch(() => {})
}
