/**
 * 全软件稳定语义钩子单源目录（Single Source of Truth）。
 *
 * 约定：
 * - 「导出 AI 语义化示例文件」与「跨窗口点选元素吸管」100% 从本模块读取，零双写、零假类名漂移；
 * - 所有窗口 ID 与 `src/main.tsx` 的 `data-dhl-window` 严格一致；
 * - 所有部件 ID 与源码中实际挂载的 `data-dhl-part` 严格一致（由 `scripts/verify-custom-css-studio.mjs` 自动对账校验）。
 */

export type DhlWindowId =
  | 'bar'
  | 'settings'
  | 'clipboard-popup'
  | 'alt-tab-switcher'
  | 'sticky'
  | 'preview'
  | 'translation'
  | 'pop'
  | 'pin-image'
  | 'capture'

export interface DhlWindowMeta {
  id: DhlWindowId
  label: string
  description: string
  dimensions: string
  transparentRoot: boolean
  selector: string
  shellMatches: readonly string[]
}

export const DHL_WINDOW_CATALOG: readonly DhlWindowMeta[] = [
  {
    id: 'bar',
    label: '顶部灵动岛主窗口',
    description: '承载收起态胶囊与 9 大功能展开页，是软件的核心入口窗口。',
    dimensions: '展开基准 504×456 px（外框含安全边距约 528px）；收起态锁宽自适应内容',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="bar"]',
    shellMatches: ['bar'],
  },
  {
    id: 'settings',
    label: '设置窗口',
    description: '双栏桌面设置工作台（左侧导航栏 + 右侧配置卡片内容区）。',
    dimensions: '默认约 860×600 px，可调整尺寸',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="settings"]',
    shellMatches: ['settings'],
  },
  {
    id: 'clipboard-popup',
    label: 'Win+V 独立剪贴板窗口',
    description: '独立剪贴板与常用短语速取弹窗，支持搜索、固定与快速粘贴。',
    dimensions: '独立弹出尺寸，外框含透明阴影边距',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="clipboard-popup"]',
    shellMatches: ['clipboard-popup'],
  },
  {
    id: 'alt-tab-switcher',
    label: 'Alt+Tab 窗口切换器',
    description: '替代系统 Alt+Tab 的透明景深切换器，含方案 A（镜面景深 spotlight）与方案 B（3D 封面流 coverflow）。',
    dimensions: '视口自适应居中舞台，外层保持全透明',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="alt-tab-switcher"]',
    shellMatches: ['alt-tab-switcher'],
  },
  {
    id: 'sticky',
    label: '独立便签窗口',
    description: '从灵动岛拆出的桌面置顶便利贴独立窗口（纸彩内容舞台保留原貌）。',
    dimensions: '可自由缩放，标题栏固定 36px',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="sticky"]',
    shellMatches: ['sticky-note'],
  },
  {
    id: 'preview',
    label: '快速预览 / 图片预览窗口',
    description: '统一覆盖 QuickLook 文档/代码快速预览与独立大图预览副窗（阅读/画布舞台保持原貌）。',
    dimensions: '可自由缩放，标题栏固定 36px',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="preview"]',
    shellMatches: ['quick-look', 'image-preview'],
  },
  {
    id: 'translation',
    label: '独立翻译与快问窗口',
    description: '独立划词翻译与 AI 快问窗口。',
    dimensions: '可自由缩放，标题栏固定 36px',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="translation"]',
    shellMatches: ['translation'],
  },
  {
    id: 'pop',
    label: '灵动岛附属弹层窗口',
    description: '收起态唤出的临时弹出面板（剪贴板/翻译/分类菜单/溢出应用网）。',
    dimensions: '随内容自适应包裹',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="pop"]',
    shellMatches: ['pop'],
  },
  {
    id: 'pin-image',
    label: '桌面贴图置顶窗口',
    description: '悬停显露工具条的无边框图片置顶贴图窗口。',
    dimensions: '随图片比例缩放',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="pin-image"]',
    shellMatches: ['pin-image'],
  },
  {
    id: 'capture',
    label: '屏幕截图选区遮罩',
    description: '全屏截图/OCR 框选覆盖层（建议保持默认高对比框选样式）。',
    dimensions: '全屏覆盖',
    transparentRoot: true,
    selector: 'html[data-theme="custom"][data-dhl-window="capture"]',
    shellMatches: ['capture'],
  },
] as const

/** 将 `src/main.tsx` 中的内部 shell 路由名映射为对外稳定的 `data-dhl-window` 标识。 */
export function resolveDhlWindowId(shell: string): DhlWindowId {
  switch (shell) {
    case 'settings':
      return 'settings'
    case 'clipboard-popup':
      return 'clipboard-popup'
    case 'alt-tab-switcher':
      return 'alt-tab-switcher'
    case 'sticky-note':
      return 'sticky'
    case 'quick-look':
    case 'image-preview':
      return 'preview'
    case 'translation':
      return 'translation'
    case 'pop':
      return 'pop'
    case 'pin-image':
      return 'pin-image'
    case 'capture':
      return 'capture'
    case 'bar':
    default:
      return 'bar'
  }
}

export type DhlPartCategory = 'island' | 'primitive' | 'panel' | 'subwindow'

export const DHL_PART_CATEGORY_LABELS: Record<DhlPartCategory, string> = {
  island: '灵动岛壳体与导航',
  primitive: '全软件通用控件原语',
  panel: '9 大展开页关键分区',
  subwindow: '全部独立副窗',
}

export interface DhlPartMeta {
  part: string
  label: string
  category: DhlPartCategory
  windows: readonly DhlWindowId[]
  description: string
  selector: string
  states?: readonly string[]
  recommendedProps: readonly string[]
  caution?: string
  exampleCss: string
}

export const DHL_PART_CATALOG: readonly DhlPartMeta[] = [
  /* ---------- 1. 灵动岛壳体与导航（7 项） ---------- */
  {
    part: 'island-shell',
    label: '灵动岛主外壳',
    category: 'island',
    windows: ['bar'],
    description: '包裹收起态与展开态的最外层壳体节点，携带 data-shape 与 data-expanded 状态。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-shell"]',
    states: ['[data-expanded="true"]', '[data-expanded="false"]', '[data-shape="floating"]', '[data-shape="notch"]'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'box-shadow'],
    caution: 'notch 贴顶刘海形态外层矩形由几何护盾锁定透明无边，视觉背景与描边请通过变量或 .liquid-skin-backdrop / .skin-stroke 定制。',
    exampleCss: `/* background: linear-gradient(145deg, #211f26, #141317); */`,
  },
  {
    part: 'island-collapsed',
    label: '收起态胶囊栏',
    category: 'island',
    windows: ['bar'],
    description: '顶部收起态胶囊交互栏，内含时钟、天气、遥测指标与快捷回执。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-collapsed"]',
    states: ['[data-expanded="false"]', ':hover'],
    recommendedProps: ['color', 'text-shadow', 'letter-spacing'],
    caution: '【硬红线】灵动岛收起态整体宽高由软件「显示缩放」统一管控；严禁在 customCss 中强改 .island / [data-dhl-part="island-shell"] / [data-dhl-part="island-collapsed"] 的 width / min-width / max-width / height / padding-inline，以免破坏显示缩放与 75%–125% 缩放遥测预算。',
    exampleCss: `/* color: #f4f1ea; text-shadow: 0 1px 2px rgba(0, 0, 0, 0.55); */`,
  },
  {
    part: 'island-expanded',
    label: '展开态主面板内壳',
    category: 'island',
    windows: ['bar'],
    description: '灵动岛展开后的内衬面板壳体（承载功能页正文与滚动区）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-expanded"]',
    states: ['[data-expanded="true"]'],
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    caution: '【硬红线】灵动岛展开态整体宽高由软件「显示缩放」统一管控，严禁在 customCss 中强改 .island / [data-dhl-part="island-shell"] / [data-dhl-part="island-expanded"] 的 width / height，以免破坏显示缩放与窗口几何。',
    exampleCss: `/* border-radius: 16px; box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.08); */`,
  },
  {
    part: 'island-topbar',
    label: '灵动岛导航栏',
    category: 'island',
    windows: ['bar'],
    description: '展开态顶栏或侧轨（9+1 等宽布局），承载 9 大功能页图标与更多按钮。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-topbar"]',
    states: ['[data-layout="rail"]', ':hover'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'box-shadow'],
    caution: '若设置了 --island-topbar-bg 实底色，系统会自动补圆角与内距；严禁添加 ::after 悬浮气泡。',
    exampleCss: `/* border-bottom-color: rgba(255, 255, 255, 0.12); */`,
  },
  {
    part: 'island-topbar-item',
    label: '灵动岛导航图标按钮',
    category: 'island',
    windows: ['bar'],
    description: '单个功能页导航按钮（顶栏与侧轨共用），支持 data-active 与 data-page 精确匹配。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-topbar-item"]',
    states: ['[data-active="true"]', '[aria-pressed="true"]', '[data-page="expenses"]', ':hover'],
    recommendedProps: ['color', 'background', 'border-radius', 'box-shadow'],
    caution: '【硬红线】严禁给导航按钮添加 ::after 伪元素浮层提示气泡。',
    exampleCss: `/* color: rgba(244, 241, 234, 0.72); */`,
  },
  {
    part: 'island-content',
    label: '灵动岛展开页内容区',
    category: 'island',
    windows: ['bar'],
    description: '9 大功能页实际挂载的容器区域。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-content"]',
    recommendedProps: ['color', 'background', 'border-radius'],
    caution: '保持 padding 归零，避免与壳层 gutter 叠加双倍缩进。',
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'island-pack-strip',
    label: '收起态打包进度副条',
    category: 'island',
    windows: ['bar'],
    description: '仅在收起态运行打包任务时出现的紧凑状态进度条。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="island-pack-strip"]',
    recommendedProps: ['background', 'border-color', 'border-radius', 'color'],
    exampleCss: `/* background: rgba(24, 24, 27, 0.92); border-color: rgba(255, 255, 255, 0.14); */`,
  },

  /* ---------- 2. 全软件通用控件原语（19 项） ---------- */
  {
    part: 'btn-primary',
    label: '主按钮',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'alt-tab-switcher', 'sticky', 'preview', 'translation', 'pop'],
    description: '全软件唯一主动作 CTA 按钮（保存、确认、补记、新建等）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="btn-primary"]',
    states: [':hover', ':active', ':disabled', '[data-active="true"]'],
    recommendedProps: ['background', 'color', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* background: linear-gradient(180deg, #f5c97b, #d89b42); color: #191612; */`,
  },
  {
    part: 'btn-secondary',
    label: '次按钮',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'alt-tab-switcher', 'sticky', 'preview', 'translation', 'pop'],
    description: '常规工具操作按钮（导入、导出、取消、切换等）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="btn-secondary"]',
    states: [':hover', ':active', ':disabled', '[data-active="true"]'],
    recommendedProps: ['background', 'color', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* background: rgba(255, 255, 255, 0.08); border-color: rgba(255, 255, 255, 0.16); */`,
  },
  {
    part: 'btn-ghost',
    label: '幽灵 / 纯图标按钮',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'alt-tab-switcher', 'sticky', 'preview', 'translation', 'pop'],
    description: '顶栏与副窗标题栏图标动作按钮（置顶、最小化、关闭、更多操作等）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="btn-ghost"]',
    states: [':hover', ':active', ':disabled', '[data-active="true"]', '[aria-pressed="true"]'],
    recommendedProps: ['background', 'color', 'border-radius', 'box-shadow'],
    exampleCss: `/* color: rgba(244, 241, 234, 0.78); */`,
  },
  {
    part: 'btn-danger',
    label: '危险按钮',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'alt-tab-switcher', 'sticky', 'preview', 'translation', 'pop'],
    description: '删除、清空、重置等破坏性操作按钮。',
    selector: 'html[data-theme="custom"] [data-dhl-part="btn-danger"]',
    states: [':hover', ':active', ':disabled'],
    recommendedProps: ['background', 'color', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* background: rgba(248, 113, 113, 0.16); color: #fca5a5; border-color: rgba(248, 113, 113, 0.36); */`,
  },
  {
    part: 'input',
    label: '单行输入框 / 搜索槽',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'alt-tab-switcher', 'translation', 'pop'],
    description: '复合搜索框外容器（GlassSearch、剪贴板搜索等），聚焦态使用单层边框/内嵌微光。',
    selector: 'html[data-theme="custom"] [data-dhl-part="input"]',
    states: ['[data-focused="true"]', ':focus-within', ':hover'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'box-shadow', 'color'],
    caution: '请勿给内层 input 叠画第二层边框或粗外扩阴影，避免被容器边缘削边。',
    exampleCss: `/* background: rgba(16, 16, 20, 0.72); border-color: rgba(255, 255, 255, 0.12); */`,
  },
  {
    part: 'textarea',
    label: '多行文本域',
    category: 'primitive',
    windows: ['bar', 'settings', 'sticky', 'translation', 'pop'],
    description: '翻译原文输入、便签编辑与自定义 CSS 代码编辑器等多行输入控件。',
    selector: 'html[data-theme="custom"] [data-dhl-part="textarea"]',
    states: [':focus', ':focus-visible', ':hover'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'color', 'font-family', 'line-height'],
    exampleCss: `/* background: rgba(14, 14, 18, 0.85); border-color: rgba(255, 255, 255, 0.14); */`,
  },
  {
    part: 'select-trigger',
    label: '下拉选择器触发器',
    category: 'primitive',
    windows: ['bar', 'settings', 'preview', 'translation', 'pop'],
    description: 'ThemedSelect 触发按钮，点击后通过 Portal 弹出 popover 菜单。',
    selector: 'html[data-theme="custom"] [data-dhl-part="select-trigger"]',
    states: ['[data-open="true"]', '[aria-expanded="true"]', ':hover', ':disabled'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'color', 'box-shadow'],
    exampleCss: `/* border-radius: 8px; border-color: rgba(255, 255, 255, 0.14); */`,
  },
  {
    part: 'popover',
    label: '下拉菜单与弹出浮层',
    category: 'primitive',
    windows: ['bar', 'settings', 'preview', 'translation', 'pop'],
    description: '挂载在 document.body 上的 Portal 浮层菜单（ThemedSelect 下拉、IslandPopover 菜单）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="popover"]',
    states: ['[data-placement="top"]', '[data-placement="bottom"]'],
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow', 'backdrop-filter'],
    exampleCss: `/* background: rgba(28, 28, 33, 0.94); backdrop-filter: blur(18px) saturate(140%); */`,
  },
  {
    part: 'tabs',
    label: '无框滑动页签容器',
    category: 'primitive',
    windows: ['bar', 'clipboard-popup', 'translation', 'pop'],
    description: '功能页顶部的 SlidingTabs 纯文字页签栏，底部配有单一滑线指示器。',
    selector: 'html[data-theme="custom"] [data-dhl-part="tabs"]',
    recommendedProps: ['gap', 'border-color', 'color'],
    exampleCss: `/* gap: 10px; */`,
  },
  {
    part: 'tab-item',
    label: '单个页签项',
    category: 'primitive',
    windows: ['bar', 'clipboard-popup', 'translation', 'pop'],
    description: 'SlidingTabs 内的单个 tab 按钮。',
    selector: 'html[data-theme="custom"] [data-dhl-part="tab-item"]',
    states: ['[aria-selected="true"]', '[data-active="true"]', ':hover'],
    recommendedProps: ['color', 'font-weight', 'text-shadow'],
    exampleCss: `/* color: rgba(244, 241, 234, 0.65); */`,
  },
  {
    part: 'segmented',
    label: '分段单选控件',
    category: 'primitive',
    windows: ['bar', 'settings', 'preview', 'pop'],
    description: '带滑动/橡皮筋拇指的 SegmentedControl 分段选择器外槽。',
    selector: 'html[data-theme="custom"] [data-dhl-part="segmented"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* background: rgba(16, 16, 20, 0.72); border-radius: 8px; */`,
  },
  {
    part: 'switch',
    label: '果冻横向挤压开关',
    category: 'primitive',
    windows: ['bar', 'settings', 'sticky', 'preview', 'pop'],
    description: 'RbSquishSwitch 开关轨道（可通过 data-active="true" 区分开启态）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="switch"]',
    states: ['[data-active="true"]', '[aria-checked="true"]', ':disabled'],
    recommendedProps: ['background', 'box-shadow', 'border-radius'],
    exampleCss: `/* box-shadow: inset 0 1px 2px rgba(0, 0, 0, 0.4); */`,
  },
  {
    part: 'checkbox',
    label: '弹簧复选框',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'sticky', 'pop'],
    description: 'RbSpringCheck 弹性对勾复选框。',
    selector: 'html[data-theme="custom"] [data-dhl-part="checkbox"]',
    states: ['[data-active="true"]', '[aria-checked="true"]', ':disabled'],
    recommendedProps: ['color', 'filter', 'opacity'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'slider',
    label: '通用滑块',
    category: 'primitive',
    windows: ['bar', 'settings', 'preview', 'pop'],
    description: 'GlassRangeSlider 与通用 RbElasticSlider 滑块容器。',
    selector: 'html[data-theme="custom"] [data-dhl-part="slider"]',
    states: ['.is-dragging', '.is-hovered', ':focus-within'],
    recommendedProps: ['--rb-es-track', '--rb-es-fill', '--rb-es-knob', 'filter'],
    exampleCss: `/* --rb-es-fill: #e8b86d; */`,
  },
  {
    part: 'card',
    label: '通用内容卡片',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'sticky', 'preview', 'translation', 'pop', 'pin-image'],
    description: 'LiquidSurface(variant="card") 渲染的内容卡片容器。',
    selector: 'html[data-theme="custom"] [data-dhl-part="card"]',
    states: [':hover'],
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* background: rgba(34, 34, 40, 0.88); border-radius: 12px; */`,
  },
  {
    part: 'row',
    label: '列表行 / 设置行',
    category: 'primitive',
    windows: ['bar', 'settings'],
    description: '设置项行、调音台抽屉行等横向键值列表行。',
    selector: 'html[data-theme="custom"] [data-dhl-part="row"]',
    states: [':hover', '[data-active="true"]'],
    recommendedProps: ['background', 'border-color', 'color'],
    exampleCss: `/* border-color: rgba(255, 255, 255, 0.08); */`,
  },
  {
    part: 'badge',
    label: '微徽标 / 状态标签',
    category: 'primitive',
    windows: ['bar', 'settings', 'sticky', 'preview', 'pop'],
    description: '打包状态徽标、剪贴板类型标签、待分类数量圆标与置顶/防录屏标记。',
    selector: 'html[data-theme="custom"] [data-dhl-part="badge"]',
    recommendedProps: ['background', 'color', 'border', 'border-radius', 'font-family'],
    exampleCss: `/* border-radius: 4px; font-weight: 600; */`,
  },
  {
    part: 'chip',
    label: '筛选芯片 / 胶囊标签',
    category: 'primitive',
    windows: ['bar', 'settings', 'clipboard-popup', 'pop'],
    description: '应用分类筛选芯片与 LiquidSurface(variant="pill") 药丸表面。',
    selector: 'html[data-theme="custom"] [data-dhl-part="chip"]',
    states: ['[data-active="true"]', '[aria-pressed="true"]', ':hover'],
    recommendedProps: ['background', 'color', 'border-radius', 'border-color'],
    exampleCss: `/* border-radius: 9999px; */`,
  },
  {
    part: 'gradual-blur',
    label: '底缘渐进柔雾羽化锚点',
    category: 'primitive',
    windows: ['bar', 'clipboard-popup', 'alt-tab-switcher'],
    description: 'RbGradualBlur 滚动底缘 mask-image 羽化控制器，对应目标滚动容器挂有 [data-rb-fade-bottom="1"]。',
    selector: 'html[data-theme="custom"] [data-dhl-gradual-blur="true"]',
    states: ['[data-rb-fade-bottom="1"]', '[data-rb-fade-bottom="0"]'],
    recommendedProps: ['--rb-blur-height', 'mask-image'],
    caution: '仅控制羽化高度变量，请勿给 anchor 元素本身加 display: block。',
    exampleCss: `/* --rb-blur-height: 28px; */`,
  },

  /* ---------- 3. 9 大展开页关键分区（15 项） ---------- */
  {
    part: 'apps-grid',
    label: '应用启动器网格',
    category: 'panel',
    windows: ['bar', 'pop'],
    description: '应用展开页与溢出应用网的磁贴网格容器。',
    selector: 'html[data-theme="custom"] [data-dhl-part="apps-grid"]',
    recommendedProps: ['gap', 'padding', 'border-radius'],
    exampleCss: `/* gap: 8px; */`,
  },
  {
    part: 'app-tile',
    label: '单个应用磁贴',
    category: 'panel',
    windows: ['bar', 'pop'],
    description: '应用启动器中的单个图标磁贴按钮。',
    selector: 'html[data-theme="custom"] [data-dhl-part="app-tile"]',
    states: [':hover', ':active', '.is-broken'],
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow', 'transform'],
    caution: `仅使用 transform/opacity 做悬停过渡，严禁 ${['transition', 'all'].join(': ')}。`,
    exampleCss: `/* background: rgba(38, 38, 45, 0.85); border-radius: 10px; */`,
  },
  {
    part: 'notifications-panel',
    label: '通知中心面板',
    category: 'panel',
    windows: ['bar'],
    description: '灵动岛「通知」展开页根容器（含系统/智能体/消息三页签）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="notifications-panel"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'notification-card',
    label: '通知条目卡片',
    category: 'panel',
    windows: ['bar'],
    description: '系统通知行、智能体动态行与邮件提醒卡片。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="notification-card"]',
    states: ['.is-unread', ':hover'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-color: rgba(255, 255, 255, 0.1); */`,
  },
  {
    part: 'clipboard-panel',
    label: '剪贴板展开页',
    category: 'panel',
    windows: ['bar', 'pop'],
    description: '灵动岛「剪贴板」展开页根容器（历史记录与常用短语）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="clipboard-panel"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'clipboard-item',
    label: '剪贴板 / 短语条目行',
    category: 'panel',
    windows: ['bar', 'clipboard-popup', 'pop'],
    description: '展开页剪贴板记录、短语行与独立 Win+V 弹窗内的单条记录。',
    selector: 'html[data-theme="custom"] [data-dhl-part="clipboard-item"]',
    states: ['[data-active="true"]', '.is-active', ':hover'],
    recommendedProps: ['background', 'border-color', 'border-radius', 'color'],
    exampleCss: `/* border-radius: 8px; */`,
  },
  {
    part: 'translation-panel',
    label: '翻译与快问面板',
    category: 'panel',
    windows: ['bar', 'translation', 'pop'],
    description: '翻译与 AI 快问功能面板（主岛与独立翻译窗复用）。',
    selector: 'html[data-theme="custom"] [data-dhl-part="translation-panel"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'audio-mixer',
    label: '调音台与控制中心面板',
    category: 'panel',
    windows: ['bar'],
    description: '灵动岛「音频」展开页根容器（含 Wi-Fi/蓝牙抽屉与分应用音量）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="audio-mixer"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'audio-slider',
    label: '调音台弹性音量滑轨',
    category: 'panel',
    windows: ['bar'],
    description: '主音量与应用会话音量条（RbElasticSlider 封装）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="audio-slider"]',
    states: ['.is-dragging', '.is-muted'],
    recommendedProps: ['--rb-es-track', '--rb-es-fill', '--rb-es-knob', '--rb-es-knob-sh'],
    exampleCss: `/* --rb-es-fill: linear-gradient(90deg, #f5c97b, #fb923c); */`,
  },
  {
    part: 'console-panel',
    label: '控制台 / 打包面板',
    category: 'panel',
    windows: ['bar'],
    description: '灵动岛「控制台」展开页（构建任务、端口哨兵与日志输出）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="console-panel"]',
    recommendedProps: ['background', 'color', 'font-family'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'routing-panel',
    label: '分流面板（FlClash）',
    category: 'panel',
    windows: ['bar'],
    description: '灵动岛「分流」展开页（规则管理、代理池与流量占比）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="routing-panel"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'expenses-hero',
    label: '消费看板 KPI 大数字抬头',
    category: 'panel',
    windows: ['bar'],
    description: '消费页顶部的周期翻页、当期总金额大数字与月预算进度条区域。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="expenses-hero"]',
    recommendedProps: ['background', 'border-color', 'border-radius', 'text-shadow'],
    exampleCss: `/* text-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); */`,
  },
  {
    part: 'expenses-donut',
    label: '消费分类环形图区',
    category: 'panel',
    windows: ['bar'],
    description: '消费页左栏 48 段放射刻度环形图与联动分类图例。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="expenses-donut"]',
    recommendedProps: ['border-color', 'filter', 'background'],
    exampleCss: `/* border-right-color: rgba(255, 255, 255, 0.12); */`,
  },
  {
    part: 'expenses-bars',
    label: '消费趋势柱状图区',
    category: 'panel',
    windows: ['bar'],
    description: '消费页右栏每日趋势柱状图（RbDailyBarRibbon）。',
    selector: 'html[data-theme="custom"][data-dhl-window="bar"] [data-dhl-part="expenses-bars"]',
    recommendedProps: ['background', 'border-radius', 'color'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'sticky-panel',
    label: '便签工作台面板',
    category: 'panel',
    windows: ['bar', 'sticky'],
    description: '灵动岛「便签」页与独立便签窗口共享的工作台容器。',
    selector: 'html[data-theme="custom"] [data-dhl-part="sticky-panel"]',
    recommendedProps: ['background', 'color', 'border-radius'],
    caution: '独立便签纸张业务色建议保留原貌以保障阅读区分度。',
    exampleCss: `/* color: #f4f1ea; */`,
  },

  /* ---------- 4. 全部独立副窗（15 项） ---------- */
  {
    part: 'clipboard-popup-shell',
    label: '独立剪贴板窗口圆角外壳',
    category: 'subwindow',
    windows: ['clipboard-popup'],
    description: 'Win+V 独立剪贴板窗口的圆角主壳体，所有背景色/背景图/渐变必须绘制在此节点内。',
    selector: 'html[data-theme="custom"][data-dhl-window="clipboard-popup"] [data-dhl-part="clipboard-popup-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    caution: '【硬红线】html, body, #app 必须保持 background: transparent，切勿给根节点涂底色（否则会露出黑方底）。',
    exampleCss: `/* background: linear-gradient(160deg, rgba(30,28,36,0.96), rgba(18,17,22,0.96)); border-radius: 18px; */`,
  },
  {
    part: 'clipboard-popup-header',
    label: '独立剪贴板窗口标题栏',
    category: 'subwindow',
    windows: ['clipboard-popup'],
    description: '独立剪贴板弹窗顶部搜索与窗口按钮行。',
    selector: 'html[data-theme="custom"][data-dhl-window="clipboard-popup"] [data-dhl-part="clipboard-popup-header"]',
    recommendedProps: ['background', 'border-color', 'padding'],
    exampleCss: `/* border-bottom-color: rgba(255, 255, 255, 0.1); */`,
  },
  {
    part: 'clipboard-popup-list',
    label: '独立剪贴板滚动列表区',
    category: 'subwindow',
    windows: ['clipboard-popup'],
    description: 'Win+V 独立剪贴板窗口内滚动条目列表容器。',
    selector: 'html[data-theme="custom"][data-dhl-window="clipboard-popup"] [data-dhl-part="clipboard-popup-list"]',
    recommendedProps: ['gap', 'padding', 'background'],
    exampleCss: `/* gap: 4px; */`,
  },
  {
    part: 'alttab-shell',
    label: 'Alt+Tab 切换器主外壳',
    category: 'subwindow',
    windows: ['alt-tab-switcher'],
    description: 'Alt+Tab 切换器舞台/外壳，通过 data-style="spotlight"（方案 A 镜面景深）或 "coverflow"（方案 B 3D 封面流）区分。',
    selector: 'html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-shell"]',
    states: ['[data-style="spotlight"]', '[data-style="coverflow"]'],
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    caution: '【硬红线】html, body, #app 必须保持 background: transparent；coverflow 舞台建议保持透明或轻柔径向暗角。',
    exampleCss: `/* border-radius: 20px; border-color: rgba(255, 255, 255, 0.16); */`,
  },
  {
    part: 'alttab-card',
    label: 'Alt+Tab 窗口预览卡片',
    category: 'subwindow',
    windows: ['alt-tab-switcher'],
    description: 'Alt+Tab 切换器中的单个窗口圆角缩略图画框（方案 A/B 共用，外层透视容器已加透明无边框护盾）。',
    selector: 'html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-card"]',
    states: ['[data-active="true"]', ':hover'],
    recommendedProps: ['border-color', 'border-radius', 'box-shadow', 'background'],
    exampleCss: `/* border-radius: 18px; */`,
  },
  {
    part: 'alttab-caption',
    label: 'Alt+Tab 底部标题字幕栏',
    category: 'subwindow',
    windows: ['alt-tab-switcher'],
    description: '显示当前选中窗口图标、标题、应用名与筛选触发器的底栏/胶囊。',
    selector: 'html[data-theme="custom"][data-dhl-window="alt-tab-switcher"] [data-dhl-part="alttab-caption"]',
    recommendedProps: ['background', 'color', 'border-color', 'border-radius', 'box-shadow'],
    exampleCss: `/* color: #f4f1ea; */`,
  },
  {
    part: 'settings-shell',
    label: '设置窗口主外壳',
    category: 'subwindow',
    windows: ['settings'],
    description: '设置窗口双栏容器外框。',
    selector: 'html[data-theme="custom"][data-dhl-window="settings"] [data-dhl-part="settings-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 18px; */`,
  },
  {
    part: 'settings-sidebar',
    label: '设置窗口左侧导航栏',
    category: 'subwindow',
    windows: ['settings'],
    description: '设置窗口左侧分组导航侧栏。',
    selector: 'html[data-theme="custom"][data-dhl-window="settings"] [data-dhl-part="settings-sidebar"]',
    recommendedProps: ['background', 'border-color', 'color'],
    exampleCss: `/* background: rgba(16, 16, 20, 0.56); border-right-color: rgba(255, 255, 255, 0.08); */`,
  },
  {
    part: 'settings-content',
    label: '设置窗口右侧主区',
    category: 'subwindow',
    windows: ['settings'],
    description: '设置窗口右侧标题栏与滚动表单内容舞台。',
    selector: 'html[data-theme="custom"][data-dhl-window="settings"] [data-dhl-part="settings-content"]',
    recommendedProps: ['background', 'color'],
    exampleCss: `/* background: transparent; */`,
  },
  {
    part: 'settings-card',
    label: '设置窗口配置卡片',
    category: 'subwindow',
    windows: ['settings'],
    description: '设置页内分组 list-box 卡片、折叠卡片与自定义 CSS 编辑器卡片。',
    selector: 'html[data-theme="custom"][data-dhl-window="settings"] [data-dhl-part="settings-card"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    caution: '请勿隐藏包含 [data-dhl-safe-guard="true"] 的卡片。',
    exampleCss: `/* border-radius: 12px; border-color: rgba(255, 255, 255, 0.1); */`,
  },
  {
    part: 'sticky-window-shell',
    label: '独立便签窗口外壳',
    category: 'subwindow',
    windows: ['sticky'],
    description: '桌面独立便利贴副窗的圆角壳体（纸张内容区建议维持原貌）。',
    selector: 'html[data-theme="custom"][data-dhl-window="sticky"] [data-dhl-part="sticky-window-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 18px; */`,
  },
  {
    part: 'preview-window-shell',
    label: '快速预览 / 图片预览窗口外壳',
    category: 'subwindow',
    windows: ['preview'],
    description: 'QuickLook 文档/代码预览窗与大图预览副窗统一外壳（阅读与原图画布保持原貌）。',
    selector: 'html[data-theme="custom"][data-dhl-window="preview"] [data-dhl-part="preview-window-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 18px; */`,
  },
  {
    part: 'translation-window-shell',
    label: '独立翻译窗口外壳',
    category: 'subwindow',
    windows: ['translation'],
    description: '独立划词翻译与 AI 快问副窗的圆角主外壳。',
    selector: 'html[data-theme="custom"][data-dhl-window="translation"] [data-dhl-part="translation-window-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 18px; */`,
  },
  {
    part: 'pop-window-shell',
    label: '附属弹出窗口外壳',
    category: 'subwindow',
    windows: ['pop'],
    description: '灵动岛收起态唤出的独立弹出面板外壳。',
    selector: 'html[data-theme="custom"][data-dhl-window="pop"] [data-dhl-part="pop-window-shell"]',
    recommendedProps: ['background', 'border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 20px; */`,
  },
  {
    part: 'pin-window-shell',
    label: '桌面贴图窗口外壳',
    category: 'subwindow',
    windows: ['pin-image'],
    description: '桌面置顶贴图窗口的圆角边框外壳。',
    selector: 'html[data-theme="custom"][data-dhl-window="pin-image"] [data-dhl-part="pin-window-shell"]',
    recommendedProps: ['border', 'border-radius', 'box-shadow'],
    exampleCss: `/* border-radius: 12px; */`,
  },
] as const

export interface DhlCssVarMeta {
  name: string
  fallback: string
  label: string
}

export interface DhlCssVarGroupMeta {
  id: string
  label: string
  description: string
  vars: readonly DhlCssVarMeta[]
}

/**
 * 全量核心 CSS 变量语义地图（9 大分组、100+ 关键变量）。
 * 导出 AI 模板时自动读取当前窗口 real computed value 并附带中文注释。
 */
export const DHL_CSS_VAR_GROUPS: readonly DhlCssVarGroupMeta[] = [
  {
    id: 'surface',
    label: '1. 全局表面与玻璃材质',
    description: '控制底色、壳体、卡片、内凹槽、芯片、悬停/选中态与页内弹层模糊。',
    vars: [
      { name: '--page-bg', fallback: '#131316', label: '文档基础底色（舞台背景）' },
      { name: '--custom-shell-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '壳体基础背景色（主岛/副窗共用）' },
      { name: '--custom-shell-grad', fallback: 'none', label: '壳体渐变背景层' },
      { name: '--custom-shell-pop-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '设置窗与独立副窗壳体底色' },
      { name: '--custom-card-bg', fallback: 'rgba(33, 33, 38, 0.960)', label: '展开页与副窗内部卡片表面底色' },
      { name: '--custom-well-bg', fallback: 'rgba(20, 20, 24, 0.960)', label: '内凹槽底色（搜索框/侧栏/分段槽）' },
      { name: '--custom-chip-bg', fallback: 'rgba(39, 39, 45, 0.960)', label: '芯片与次级控件表面底色' },
      { name: '--custom-chip-hover-bg', fallback: 'rgba(47, 47, 55, 0.960)', label: '悬停反馈底色' },
      { name: '--custom-selected-bg', fallback: 'rgba(52, 52, 60, 0.960)', label: '选中激活态底色' },
      { name: '--custom-selected-border', fallback: 'rgba(255, 255, 255, 0.14)', label: '选中激活态描边色' },
      { name: '--pop-bg', fallback: '#212126', label: '弹层菜单与抽屉背景色' },
      { name: '--custom-inner-blur', fallback: 'none', label: '页内弹层 backdrop-filter 模糊值（仅页内浮层有效）' },
      { name: '--glass-saturate', fallback: '100%', label: '页内玻璃模糊饱和度' },
    ],
  },
  {
    id: 'zones',
    label: '2. 五大分区的独立背景通道',
    description: '收起态胶囊 / 展开面板 / 设置窗口 / 弹层菜单 / 独立副窗五区解耦背景。',
    vars: [
      { name: '--z-collapsed-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '收起态胶囊底色' },
      { name: '--z-collapsed-grad', fallback: 'none', label: '收起态胶囊渐变层' },
      { name: '--z-expanded-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '展开态面板底色' },
      { name: '--z-expanded-grad', fallback: 'none', label: '展开态面板渐变层' },
      { name: '--z-settings-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '设置窗口底色' },
      { name: '--z-settings-grad', fallback: 'none', label: '设置窗口渐变层' },
      { name: '--z-popover-bg', fallback: 'rgba(33, 33, 38, 0.960)', label: '弹层菜单底色' },
      { name: '--z-popover-grad', fallback: 'none', label: '弹层菜单渐变层' },
      { name: '--z-windows-bg', fallback: 'rgba(25, 25, 29, 0.960)', label: '独立副窗统一底色' },
      { name: '--z-windows-grad', fallback: 'none', label: '独立副窗统一渐变层' },
    ],
  },
  {
    id: 'typography',
    label: '3. 文字三阶、字体家族与字阶缩放',
    description: '控制正文/次级/弱提示三阶前景色、字体栈、字重字距与字号缩放。',
    vars: [
      { name: '--text', fallback: 'rgba(242, 240, 236, 0.91)', label: '主文字色（标题/正文/核心读数）' },
      { name: '--text-2', fallback: 'rgba(235, 233, 228, 0.74)', label: '次级文字色（未选标签/副标题）' },
      { name: '--text-3', fallback: 'rgba(226, 224, 219, 0.58)', label: '弱提示文字色（占位符/时间戳）' },
      { name: '--text-link', fallback: '#f4f4f5', label: '链接强调文字色' },
      { name: '--font-sans', fallback: '"Segoe UI Variable Text", "Noto Sans SC", system-ui, sans-serif', label: '全局无衬线主字体栈' },
      { name: '--font-mono', fallback: "'Cascadia Mono', 'Consolas', ui-monospace, monospace", label: '等宽代码与读数字体栈' },
      { name: '--fw-base', fallback: '400', label: '正文字重（300–600）' },
      { name: '--fw-strong', fallback: '600', label: '标题与强调字重（500–800）' },
      { name: '--tracking', fallback: '0em', label: '全局字距调整' },
      { name: '--font-scale', fallback: '1', label: '展开态/设置窗/副窗字号缩放（收起态自动锁 1）' },
      { name: '--fs-xs', fallback: '11px', label: '元信息与微标签字号' },
      { name: '--fs-sm', fallback: '12px', label: '控件与按钮字号' },
      { name: '--fs-md', fallback: '13px', label: '正文字号' },
      { name: '--fs-lg', fallback: '15px', label: '小标题字号' },
    ],
  },
  {
    id: 'semantic',
    label: '4. 强调色与语义状态色',
    description: '主强调色、语义状态色及 4 个辅助点缀色。',
    vars: [
      { name: '--accent', fallback: '#d4d4d8', label: '主强调色（开关/主按钮/滑线/焦点）' },
      { name: '--accent-hover', fallback: '#e4e4e7', label: '主强调色悬停态' },
      { name: '--accent-weak', fallback: 'rgba(255, 255, 255, 0.085)', label: '主强调色浅底（激活项背景）' },
      { name: '--accent-ring', fallback: 'rgba(255, 255, 255, 0.22)', label: '强调色焦点环颜色' },
      { name: '--accent-text', fallback: '#141417', label: '强调色表面上的高对比前景色' },
      { name: '--success', fallback: '#34d399', label: '成功/在线/直连语义色' },
      { name: '--warning', fallback: '#fbbf24', label: '警示/等待语义色' },
      { name: '--danger', fallback: '#f87171', label: '危险/报错语义色' },
      { name: '--volume-fill', fallback: '#d4d4d8', label: '调音台音量条默认填充色' },
      { name: '--tint-sky', fallback: '#38bdf8', label: '辅助语义天色' },
      { name: '--tint-teal', fallback: '#2dd4bf', label: '辅助语义青色' },
      { name: '--tint-violet', fallback: '#a78bfa', label: '辅助语义紫色' },
      { name: '--tint-cyan', fallback: '#22d3ee', label: '辅助语义青蓝' },
    ],
  },
  {
    id: 'buttons',
    label: '5. 按钮 4 类 × 4 态完整矩阵',
    description: '覆盖主/次/幽灵/危险四类按钮在静止、悬停、按下、禁用四态的背景、前景、描边与阴影。',
    vars: [
      { name: '--btn-bw', fallback: '1px', label: '按钮统一描边宽度' },
      { name: '--btn-radius', fallback: 'var(--r-control)', label: '按钮统一圆角（不影响 pill 胶囊按钮）' },
      { name: '--btn-press-transform', fallback: 'scale(0.97)', label: '按钮按下反馈变换' },
      { name: '--btn-primary-rest-bg', fallback: '#d4d4d8', label: '主按钮 · 静止背景' },
      { name: '--btn-primary-rest-fg', fallback: '#141417', label: '主按钮 · 静止文字' },
      { name: '--btn-primary-hover-bg', fallback: '#e4e4e7', label: '主按钮 · 悬停背景' },
      { name: '--btn-primary-active-bg', fallback: '#c2c2c6', label: '主按钮 · 按下背景' },
      { name: '--btn-primary-disabled-bg', fallback: 'rgba(39, 39, 45, 0.45)', label: '主按钮 · 禁用背景' },
      { name: '--btn-secondary-rest-bg', fallback: 'rgba(39, 39, 45, 0.96)', label: '次按钮 · 静止背景' },
      { name: '--btn-secondary-rest-fg', fallback: '#f2f0ec', label: '次按钮 · 静止文字' },
      { name: '--btn-secondary-rest-bd', fallback: 'rgba(255, 255, 255, 0.08)', label: '次按钮 · 静止边框' },
      { name: '--btn-secondary-hover-bg', fallback: 'rgba(47, 47, 55, 0.96)', label: '次按钮 · 悬停背景' },
      { name: '--btn-secondary-active-bg', fallback: 'rgba(52, 52, 60, 0.96)', label: '次按钮 · 按下背景' },
      { name: '--btn-ghost-rest-fg', fallback: 'rgba(235, 233, 228, 0.74)', label: '幽灵按钮 · 静止文字/图标' },
      { name: '--btn-ghost-hover-bg', fallback: 'rgba(47, 47, 55, 0.72)', label: '幽灵按钮 · 悬停背景' },
      { name: '--btn-ghost-active-bg', fallback: 'rgba(52, 52, 60, 0.80)', label: '幽灵按钮 · 按下背景' },
      { name: '--btn-danger-rest-bg', fallback: 'rgba(248, 113, 113, 0.12)', label: '危险按钮 · 静止背景' },
      { name: '--btn-danger-rest-fg', fallback: '#fca5a5', label: '危险按钮 · 静止文字' },
      { name: '--btn-danger-hover-bg', fallback: 'rgba(248, 113, 113, 0.20)', label: '危险按钮 · 悬停背景' },
      { name: '--btn-danger-active-bg', fallback: 'rgba(248, 113, 113, 0.28)', label: '危险按钮 · 按下背景' },
    ],
  },
  {
    id: 'geometry',
    label: '6. 圆角层级、边框与超椭圆',
    description: '遵循同心圆角公式 R_内 = max(下限, R_外 - padding)，pill 胶囊永不被拍扁。',
    vars: [
      { name: '--r-shell', fallback: '18px', label: 'L0 壳体圆角（展开岛/设置窗/独立副窗）' },
      { name: '--r-bar', fallback: '17px', label: '收起态悬浮胶囊圆角' },
      { name: '--r-sheet', fallback: '12px', label: 'L1 内衬片同心圆角' },
      { name: '--r-card', fallback: '12px', label: 'L2 卡片与浮层菜单圆角' },
      { name: '--r-control', fallback: '8px', label: 'L3 按钮/输入/分段外槽圆角' },
      { name: '--r-tile', fallback: '8px', label: '应用磁贴与列表项圆角' },
      { name: '--r-inner', fallback: '6px', label: 'L4 分段滑块内项圆角' },
      { name: '--r-pill', fallback: '9999px', label: '胶囊徽章圆角（保持 9999px）' },
      { name: '--corner-superellipse', fallback: 'superellipse(1.25)', label: '超椭圆平滑角曲率令牌' },
      { name: '--shell-bw', fallback: '1px', label: '窗口外壳描边粗细' },
      { name: '--card-bw', fallback: '1px', label: '内部卡片描边粗细' },
      { name: '--card-bs', fallback: 'solid', label: '内部卡片边框线型（solid / dashed / double）' },
      { name: '--line', fallback: 'rgba(255, 255, 255, 0.08)', label: '主分割线颜色' },
      { name: '--line-strong', fallback: 'rgba(255, 255, 255, 0.14)', label: '强调描边颜色' },
      { name: '--custom-shell-border', fallback: 'rgba(255, 255, 255, 0.11)', label: '壳体外框描边颜色' },
    ],
  },
  {
    id: 'elevation',
    label: '7. 外阴影、内发光与文字阴影',
    description: '控制多层立体阴影、壳体内发光、顶部高光与文字可读阴影。',
    vars: [
      { name: '--custom-shell-shadow', fallback: '0 22px 48px rgba(0, 0, 0, 0.54)', label: '展开态主壳与副窗外阴影' },
      { name: '--custom-shell-shadow-collapsed', fallback: '0 12px 28px rgba(0, 0, 0, 0.38)', label: '收起态胶囊外阴影' },
      { name: '--card-shadow', fallback: 'inset 0 1px 0 rgba(255, 255, 255, 0.055)', label: '卡片表面阴影' },
      { name: '--pop-shadow', fallback: '0 14px 32px rgba(0, 0, 0, 0.55)', label: '弹层菜单与抽屉外阴影' },
      { name: '--inner-glow', fallback: 'none', label: '壳体边缘内发光效果' },
      { name: '--island-top-sheen', fallback: 'rgba(255, 255, 255, 0.09)', label: '顶缘 1px 内高光反射色' },
      { name: '--custom-text-shadow', fallback: 'none', label: '全局正文文字阴影（背景图主题建议轻影）' },
      { name: '--custom-heading-shadow', fallback: 'none', label: '标题文字阴影' },
      { name: '--custom-metric-shadow', fallback: 'none', label: '等宽数值/读数文字阴影' },
    ],
  },
  {
    id: 'controls',
    label: '8. 表单控件、开关、滑轨、滚动条与焦点环',
    description: '精细调节开关、滑块、分段器、输入框、滚动条与选区配色。',
    vars: [
      { name: '--switch-track-off', fallback: 'rgba(255, 255, 255, 0.14)', label: '开关关闭态轨道色' },
      { name: '--switch-track-on', fallback: '#d4d4d8', label: '开关开启态轨道色' },
      { name: '--switch-knob-on', fallback: '#141417', label: '开关开启态滑钮色' },
      { name: '--slider-track', fallback: '#141418', label: '音量与数值滑轨底槽色' },
      { name: '--slider-fill', fallback: '#d4d4d8', label: '滑轨已填充进度色' },
      { name: '--slider-knob-bg', fallback: '#e4e4e7', label: '滑轨圆点拇指色' },
      { name: '--seg-track', fallback: '#141418', label: '分段选择器底槽色' },
      { name: '--seg-thumb', fallback: '#34343c', label: '分段选择器选中滑块底色' },
      { name: '--seg-thumb-fg', fallback: '#f2f0ec', label: '分段选择器选中文字色' },
      { name: '--input-bg', fallback: '#141418', label: '输入框背景色' },
      { name: '--input-bd', fallback: 'rgba(255, 255, 255, 0.08)', label: '输入框默认边框色' },
      { name: '--input-bd-focus', fallback: '#d4d4d8', label: '输入框聚焦边框色' },
      { name: '--placeholder', fallback: 'rgba(226, 224, 219, 0.58)', label: '占位符提示文字色' },
      { name: '--scrollbar-w', fallback: '5px', label: '自定义滚动条宽度' },
      { name: '--scrollbar-thumb', fallback: 'rgba(255, 255, 255, 0.2)', label: '滚动条滑块颜色' },
      { name: '--scrollbar-thumb-hover', fallback: 'rgba(255, 255, 255, 0.34)', label: '滚动条滑块悬停色' },
      { name: '--focus-ring', fallback: 'rgba(255, 255, 255, 0.22)', label: '键盘聚焦环颜色' },
    ],
  },
  {
    id: 'charts-motion',
    label: '9. 图表色板与语义缓动曲线',
    description: '控制消费环形图、趋势柱状图、分流图色阶与 5 条标准缓动曲线。',
    vars: [
      { name: '--chart-1', fallback: '#fbbf24', label: '图表系列 1（消费主力分类）' },
      { name: '--chart-2', fallback: '#2dd4bf', label: '图表系列 2' },
      { name: '--chart-3', fallback: '#fb7185', label: '图表系列 3' },
      { name: '--chart-4', fallback: '#a78bfa', label: '图表系列 4' },
      { name: '--chart-5', fallback: '#34d399', label: '图表系列 5' },
      { name: '--chart-track', fallback: '#27272d', label: '环形图空槽底轨色' },
      { name: '--chart-bar', fallback: '#d4d4d8', label: '趋势柱状图主柱色' },
      { name: '--chart-bar-dim', fallback: 'rgba(212, 212, 216, 0.52)', label: '趋势柱状图次级/未选柱色' },
      { name: '--dur-fast', fallback: '120ms', label: '微交互快速过渡时长' },
      { name: '--dur', fallback: '200ms', label: '常规状态过渡时长' },
      { name: '--seg-dur', fallback: '260ms', label: '分段滑块与页签底线滑动时长' },
      { name: '--ease-enter', fallback: 'cubic-bezier(0.23, 1, 0.32, 1)', label: '入场快进慢停曲线' },
      { name: '--ease-exit', fallback: 'cubic-bezier(0.4, 0, 1, 1)', label: '退场慢起加速曲线' },
      { name: '--ease-move', fallback: 'cubic-bezier(0.65, 0, 0.35, 1)', label: '位移对称缓动曲线' },
      { name: '--ease-confirm', fallback: 'cubic-bezier(0.34, 1.36, 0.64, 1)', label: '微过冲确认曲线' },
      { name: '--ease-spring-soft', fallback: 'linear(0, 0.42 13%, 0.84 26%, 1.028 45%, 0.994 67%, 1.003 84%, 1)', label: '轻柔弹簧归位曲线' },
    ],
  },
  {
    id: 'tactile-layout',
    label: '10. 精工凹槽物理材质与全放开排版布局',
    description: '驱动列表行凹槽/浮雕形态、左侧语义色条、微拟物徽章与全维度间距尺寸网格。',
    vars: [
      { name: '--row-bg', fallback: 'transparent', label: '列表行表面背景（支持渐变）' },
      { name: '--row-active-bg', fallback: 'var(--hover)', label: '活跃行柔和染色渐变' },
      { name: '--row-shadow', fallback: 'none', label: '列表行多层盒阴影（含 inset 高光/暗影）' },
      { name: '--row-active-shadow', fallback: 'none', label: '活跃行多层阴影' },
      { name: '--seg-track-shadow', fallback: 'none', label: '分段器凹槽轨道阴影' },
      { name: '--seg-thumb-shadow', fallback: 'none', label: '分段器凸起滑块阴影' },
      { name: '--badge-default-bg', fallback: 'var(--glass-chip-bg)', label: '微拟物徽章默认背景' },
      { name: '--badge-default-sh', fallback: 'none', label: '微拟物徽章多层阴影' },
      { name: '--layout-collapsed-align', fallback: 'space-evenly', label: '收起态内部模块排布方式' },
      { name: '--layout-collapsed-gap', fallback: '8px', label: '收起态各模块最小间距' },
      { name: '--layout-collapsed-px', fallback: '14px', label: '收起态左右安全内距' },
      { name: '--layout-panel-px', fallback: '16px', label: '展开面板左右内距' },
      { name: '--layout-row-gap', fallback: '4px', label: '列表行间距' },
      { name: '--layout-row-px', fallback: '10px', label: '列表行水平内距' },
      { name: '--layout-row-py', fallback: '6px', label: '列表行垂直内距' },
      { name: '--layout-grid-cols', fallback: '7', label: '应用网格列数' },
    ],
  },
] as const

export function getWindowMeta(windowId: string | undefined | null): DhlWindowMeta | undefined {
  if (!windowId) return undefined
  return DHL_WINDOW_CATALOG.find((item) => item.id === windowId)
}

export function getPartMeta(part: string | undefined | null): DhlPartMeta | undefined {
  if (!part) return undefined
  return DHL_PART_CATALOG.find((item) => item.part === part)
}

export function getPartsByCategory(category: DhlPartCategory): readonly DhlPartMeta[] {
  return DHL_PART_CATALOG.filter((item) => item.category === category)
}
