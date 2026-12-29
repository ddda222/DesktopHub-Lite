/**
 * 主题自定义参数 69 项权威注册表与纯归一化校验函数。
 *
 * 依赖：./types、./presetsData。
 */
import {
  formatNormalizedColor,
  normalizeHexStrict,
  parseFlexibleColor,
} from '@/lib/themeCustomV3'
import { DEFAULT_THEME_CUSTOM_VARS } from './presetsData'
import type {
  ThemeBgImageFit,
  ThemeBgMode,
  ThemeCustomVars,
  ThemeParamGroupMeta,
  ThemeParamMeta,
} from './types'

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
      '--custom-shell-bg', '--custom-shell-grad', '--custom-shell-pop-bg',
      '--custom-shell-pop-grad', '--bar-bg', '--surface',
      '--surface-glass', '--glass-outer-bg', '--glass-ear-bridge-bg',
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
      '--custom-shell-bg', '--custom-shell-grad', '--custom-shell-pop-bg',
      '--custom-shell-pop-grad', '--bar-bg', '--surface',
      '--surface-glass', '--glass-outer-bg', '--glass-ear-bridge-bg',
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
      '--custom-card-bg', '--surface-2', '--tile-rest-bg',
      '--glass-surface-bg', '--glass-bg', '--glass-bg-strong',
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
      '--custom-card-bg', '--surface-2', '--tile-rest-bg',
      '--glass-surface-bg', '--glass-bg', '--glass-bg-strong',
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
      '--custom-chip-bg', '--surface-3', '--tile-surface', '--glass-chip-bg',
      '--glass-bg-subtle', '--fill-1', '--fill-2', '--fill-3',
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
      '--custom-chip-bg', '--surface-3', '--tile-surface', '--glass-chip-bg',
      '--glass-bg-subtle', '--fill-1', '--fill-2', '--fill-3',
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
      '--custom-selected-bg', '--custom-selected-border', '--active',
      '--glass-selected-bg', '--glass-selected-border',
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
      '--custom-selected-bg', '--custom-selected-border', '--active',
      '--glass-selected-bg', '--glass-selected-border',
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
      '--custom-shell-border', '--custom-shell-border-collapsed', '--pop-border',
      '--bar-border', '--island-rim', '--glass-outer-border', '--line',
      '--glass-surface-border', '--glass-chip-border', '--glass-border',
      '--glass-outline', '--line-strong', '--island-hem-a', '--island-hem-b', '--thumb-bg',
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
      '--custom-shell-border', '--custom-shell-border-collapsed', '--pop-border',
      '--bar-border', '--island-rim', '--glass-outer-border', '--island-hem-a', '--island-hem-b',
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
      '--custom-shell-highlight', '--island-top-sheen', '--glass-outer-highlight',
      '--card-shadow', '--glass-surface-shadow', '--glass-selected-shadow', '--seg-thumb-shadow',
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
      '--custom-shell-highlight', '--island-top-sheen', '--glass-outer-highlight',
      '--card-shadow', '--glass-surface-shadow', '--glass-selected-shadow', '--seg-thumb-shadow',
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
      '--custom-shell-shadow', '--custom-shell-shadow-collapsed', '--glass-outer-shadow',
      '--subwin-outer-shadow',
      '--island-drop-shadow', '--bar-shadow', '--pop-shadow',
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
      '--custom-accent', '--custom-accent-hover', '--custom-accent-weak',
      '--custom-accent-ring', '--accent', '--accent-hover', '--accent-ink',
      '--accent-weak', '--accent-ring', '--accent-text', '--glass-focus-ring',
    ],
    usedIn: '开关激活轨道、主按钮背景（并自动计算高对比前景色 --accent-text）、选中分类、拖拽插入线、键盘焦点环与呼吸边光',
  },
  successColor: {
    key: 'successColor',
    group: 'semantic',
    label: '成功与直连色',
    format: 'hex',
    cssVars: [
      '--success', '--ok', '--success-weak', '--wechat-brand',
      '--tint-emerald', '--tint-emerald-weak', '--tint-emerald-border',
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
      '--danger', '--danger-weak', '--danger-text', '--danger-solid',
      '--danger-solid-text', '--tint-coral', '--tint-coral-weak', '--tint-coral-border',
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
    cssVars: [
      '--r-control', '--custom-r-control', '--r-chip', '--r-inner', '--r-badge',
      '--r-pill', '--glass-radius-chip', '--glass-radius-tag', '--custom-r-chip',
    ],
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

function clamp(n: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

export function normalizeHex(value: unknown, fallback: string): string {
  return normalizeHexStrict(value, fallback)
}

export const COLOR_OPACITY_PAIRS: ReadonlyArray<readonly [keyof ThemeCustomVars, keyof ThemeCustomVars]> = [
  ['bgColor', 'bgOpacity'],
  ['cardColor', 'cardOpacity'],
  ['wellColor', 'wellOpacity'],
  ['chipColor', 'chipOpacity'],
  ['hoverColor', 'hoverOpacity'],
  ['selectedColor', 'selectedOpacity'],
  ['popBgColor', 'popBgOpacity'],
  ['borderColor', 'borderOpacity'],
  ['highlightColor', 'highlightOpacity'],
  ['capsuleTrackColor', 'capsuleTrackOpacity'],
  ['capsuleChipColor', 'capsuleChipOpacity'],
  ['capsuleDividerColor', 'capsuleDividerOpacity'],
  ['capsuleGripColor', 'capsuleGripOpacity'],
  ['capsuleSheenColor', 'capsuleSheenOpacity'],
  ['capsuleDropColor', 'capsuleDropOpacity'],
  ['capsuleDropBorderColor', 'capsuleDropBorderOpacity'],
]

const TEXT_ALPHA_KEYS = new Set<keyof ThemeCustomVars>([
  'textPrimary',
  'textSecondary',
  'textTertiary',
])

function normalizeBgMode(value: unknown): ThemeBgMode {
  return value === 'gradient' || value === 'image' ? value : 'solid'
}

function normalizeImageFit(value: unknown): ThemeBgImageFit {
  return value === 'contain' ? 'contain' : 'cover'
}

/** 内部复用：校验本地背景图 Data URL 白名单格式 */
export function normalizeImageDataUrl(value: unknown): string {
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

/** 根据注册表元数据统一归一化所有自定义外观参数，缺失字段自动回落到默认值；带透明色自动拆出 opacity 或保留 rgba。 */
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
      if (TEXT_ALPHA_KEYS.has(key)) {
        const parsed = parseFlexibleColor(rawValue)
        next[key] = parsed ? formatNormalizedColor(parsed, false) : fallback
      } else {
        next[key] = normalizeHex(rawValue, fallback as string)
      }
    } else if (meta.format === 'number') {
      next[key] = clampByRegistry(key, rawValue, fallback as number)
    } else if (meta.format === 'dataUrl') {
      next[key] = normalizeImageDataUrl(rawValue)
    } else {
      next[key] = fallback
    }
  }

  // 智能拆分带透明色（#RRGGBBAA / #RGBA / rgba() / transparent）至成对 opacity 槽位
  for (const [colorKey, opacityKey] of COLOR_OPACITY_PAIRS) {
    const parsed = parseFlexibleColor(src[colorKey])
    if (!parsed) continue
    if (parsed.isTransparent) {
      next[colorKey] = d[colorKey]
      const rawOpacity = src[opacityKey]
      if (rawOpacity === undefined || rawOpacity === null || rawOpacity === '') {
        next[opacityKey] = clampByRegistry(opacityKey, 0, d[opacityKey] as number)
      }
    } else if (parsed.hasAlpha) {
      next[colorKey] = parsed.hex
      const rawOpacity = src[opacityKey]
      if (rawOpacity === undefined || rawOpacity === null || rawOpacity === '') {
        next[opacityKey] = clampByRegistry(
          opacityKey,
          Math.round(parsed.alpha * 100),
          d[opacityKey] as number
        )
      }
    }
  }

  return next as unknown as ThemeCustomVars
}
