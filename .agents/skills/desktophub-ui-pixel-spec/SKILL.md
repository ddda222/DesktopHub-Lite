---
name: desktophub-ui-pixel-spec
description: DesktopHub-Lite 专属像素级 UI 与自定义主题 v3 统一规范。凡涉及灵动岛 10 个展开页、设置窗口、4 个独立副窗的前端界面修改或新增，涉及间距、同心圆角、按钮、分段控件、表单、滚动条、图表样式调整，或开展自定义主题 v3 Token 联调与 UI 像素审查时，必须先加载本规范。
---

# DesktopHub-Lite 像素与自定义主题 v3 统一规范（desktophub-ui-pixel-spec）

> 本规范整合 `interface-design`、`impeccable`（`operate` / `polish` / `layout` / `extract` / `craft-floor` / `audit`）、`web-design-guidelines` 及本项目实码标尺（`desktophub-pixel-audit-and-spec.md`）。  
> **核心原则：只精修、不暗改设计；用系统 Token 替代硬编码；跨 4 套主题（默认/浅色/桌面/亚克力/流光 + 自定义 v3）共用同一套骨架。**

---

## 1. Operate 桌面美学原则与不可逾越红线

### 1.1 Operate 桌面产品原则
- **工具退后让位于任务**：可扫描性、一致性与操作确定性高于装饰性表达；同一功能在不同页面（如「保存」「关闭」「重置」）必须长相一致。
- **单一字体家族与固定字阶**：使用单一无衬线家族承载标题、按钮、标签、正文与读数；采用固定 `rem`/`px` 字阶（相邻比值 `1.125–1.2`），禁止在桌面窗口中滥用 `clamp()` 流式字号造成字号飘忽；禁止在标签、按钮、读数中混用展示型字体。
- **克制配色（60/30/10）与 4 级文字层级**：大面积中性结构色 + 次级层 + `≤10%` 强调色（强调色只用于主动作、当前选中与状态指示，严禁大面积铺在非激活态）；文字保持 `primary` / `secondary` / `tertiary` / `muted` 四级；彩色表面上的次级文字从该色相或前景色衍生调淡，禁止直接盖死灰。
- **单一深度策略（二选一）**：每个表面只声明一次层级——用边框或用阴影，禁止宽柔阴影下再叠硬 `1px` 边框；阴影必须带偏移与柔化模糊，禁止零偏移彩光晕；暗色模式优先微弱低透明边框 `rgba(255,255,255,0.06–0.12)` 或单圈细环 `0 0 0 1px rgba(255,255,255,0.08)`；输入框略暗于周围表面（内嵌感），下拉/浮层比父级高一个亮度阶（同色相仅调亮度）。
- **弹层逃逸裁切**：下拉、菜单与浮层严禁直接置于 `overflow: hidden` / `overflow: auto` 容器内导致裁切，统一通过 `<dialog>`、Popover API、`position: fixed` 或 `document.body` Portal 渲染。
- **动效克制与性能底线**：UI 过渡控制在 **`150–250ms`**（按钮按压 `100–160ms`、tooltip/popover `125–200ms`、下拉 `150–250ms`），高频快捷键操作零动画；只动画 `transform` 与 `opacity`，使用自定义缓出曲线（如 `cubic-bezier(0.23, 1, 0.32, 1)`，禁 `ease-in` 与 `scale(0)` 起点，建议从 `scale(0.95) + opacity: 0` 进入）；弹层 `transform-origin` 锚定触发源；动画必须可中途打断；尊重 `prefers-reduced-motion`（保留状态与透明度/颜色反馈，严禁全局 `0.01ms` 一刀切抹掉提示）；禁止无必要的 `will-change` 常驻与 render 内读取 `getBoundingClientRect` 造成抖动。

### 1.2 DesktopHub-Lite 六大硬红线
1. **不碰右键菜单**：严禁修改 `IslandContextMenu.tsx` 自身逻辑与样式；仅允许清除外部样式表中的历史覆盖污染（例如 `src/styles/acrylic-theme.css` 残留的旧 v2 `.island-ctx-menu` 规则）。
2. **收起态 0px 锁宽**：严禁破坏收起态胶囊宽度锁定、逻辑像素缩放预算，以及 `75%–125%` 全缩放梯度下满载 4 项遥测（网速/CPU/GPU/内存）零吞项、零碰撞契约。
3. **零黑蓝调**：严禁引入冷黑蓝或默认 SaaS 灰蓝底色，所有表面、边框、文字与强调色必须绑定主题语义 Token。
4. **零外部 Toast**：严禁引入脱离灵动岛与既有面板体系的外部浮窗 Toast；异步状态反馈使用面板内联提示并配合 `aria-live="polite"`。
5. **零 `::after` 导航 tooltip**：严禁为顶部导航图标使用 `::after` 伪元素悬浮提示。
6. **副窗业务内容区保留原貌**：便签独立窗的纸彩底业务色、快速预览窗的文档/代码/原图阅读舞台、图片预览窗的原图画布区保持原始呈现；仅统一 4 个副窗的窗框外壳、标题栏、按钮、表单、滚动条与主题 Token。

---

## 2. 4px 空间网格与全软件间距/高度标尺

### 2.1 基础网格与页面标尺

| 语义 Token / 维度 | 标准值 | 强制规则 |
| :--- | :---: | :--- |
| `--sp-1` / `--sp-2` / `--sp-3` / `--sp-4` / `--sp-5` / `--sp-6` | **`4 / 8 / 12 / 16 / 20 / 24px`** | 全软件仅用 4px 倍数；严禁新增 `5 / 7 / 9 / 11 / 13px` 等无依据硬编码 |
| 灵动岛展开页外边距 `--pad-page-x` | 壳层统一 **`16px`**（窄态 `12px`） | **10 个展开页**（应用/通知/剪贴板/翻译/文件中转/音频/控制台/分流/便签/消费）自身外层强制 **`padding: 0`**，统一由 `.expanded-content` 提供左右外边距（禁止如剪贴板重复叠 `p-3`） |
| 展开页容器高度 | `flex: 1 1 0; min-height: 0; height: 100%` | 严禁子页面硬锁 `h-[356px]` / `h-[420px]` 等固定高度（避免高度打架与底沿裁切） |
| 展开页顶栏控件行高 | **`28px`** | 顶栏左侧分段槽、搜索框、右侧动作按钮必须严格 **`28px` 同高**（0px 垂直错位） |
| 卡片 / 列表行对称缩进 | 灵动岛 **`8px 12px`**（`py-2 px-3`）；设置窗 **`12px`**（`px-3`） | 左右对称，修复 `pl-3 pr-2.5`、`pl-2 pr-2.5` 及设置窗 `.list-box (12px)` 与 `SettingsDisclosure (14px)` 错位 |
| 兄弟间距 `gap` | 同组紧密 **`4px`** / 标准列表与行内 **`8px`** / 独立区块 **`12px`** / 设置窗分区 **`16px`** | 优先用 `gap` 表达层级与亲密性，弃用散落 `my-0.5`；标题上方留白大于下方留白 |
| 4 个独立副窗标题栏 | 高 **`36px`**，左右内边距 **`12px / 8px`** | 便签 / 翻译 / 快速预览 / 图片预览统一 **`36px`**，窗口控制按钮组右侧对齐（消除 `32/36/38/40px` 四窗四数） |

### 2.2 光学微调与排版防爆
- **光学对齐**：仅在渲染截图核验后微调（例如「图标 + 文字」按钮图标侧 `padding ≈ 文字侧 - 2px`，播放三角右偏 `~2px`）。
- **分组优先靠留白**：先用间距与轻表面色阶区隔，避免把每个分组都套进孤立边框盒。
- **文本与数字防爆**：
  - 所有实时读数、金额、流量、延迟、端口、计数、时钟统一 **`font-variant-numeric: tabular-nums`** 防止抖动；
  - Flex 子项必须加 **`min-w-0`** 才能让 `truncate` / `line-clamp-*` 正常生效；
  - 标题使用 `text-wrap: balance`，正文使用 `text-wrap: pretty`；
  - 在 `75%–125%` 缩放与长文本/空态下严禁出现未预期的横向溢出或静默裁切。

---

## 3. 同心圆角硬公式与 Token 单一事实源

### 3.1 硬公式
嵌套圆角容器必须满足：

$$R_{\text{内}} = \max(\text{下限},\; R_{\text{外}} - \text{padding})$$

严禁父子元素使用相同圆角导致四角视觉厚度失衡。所有圆角必须统一归口到 `--r-*` 单一事实源，消除 `tokens.css`、`desk-theme.css`、`acrylic-theme.css`、`tailwind.config.ts`、`island-base.css`、`LiquidSkin.tsx` 多处默认值冲突。

### 3.2 六级圆角层级表（自动联动自定义主题 v3）

| 层级 | CSS Token | 默认基线 | v3 自动同心推导公式 | 适用范围 |
| :--- | :--- | :---: | :--- | :--- |
| **L0 壳** | `--r-shell`（兼容 `--r-pop`） | `18px` | 由 v3 `radiusPop` 驱动（`12–24px`） | 灵动岛展开框、设置窗、4 副窗外壳（收起态胶囊由形态控制） |
| **L1 内衬** | `--r-sheet`（兼容 `--sheet-radius`） | `12px` | `max(6px, calc(var(--r-shell) - var(--sheet-inset, 6px)))` | `lumina` 与 v3 双层内衬片（开启时必须重置 `.island-content` 的 `left: 0; margin-left: 0; width: 100%` 防裁切） |
| **L2 卡片 / 菜单** | `--r-card` / `--r-menu` | `12px` | `min(var(--r-card-base), max(6px, calc(var(--r-shell) - 6px)))` | 列表盒、卡片、下拉菜单、行操作菜单（小弹层禁套 `20px` 超大外圆角） |
| **L3 控件** | `--r-control`（兼容 `--r-chip`） | `8px` | `min(var(--btn-radius-base), max(4px, calc(var(--r-card) - 4px)))` | 4 类按钮、输入框、`ThemedSelect`、分段外槽 |
| **L4 分段内项 / 徽标** | `--r-inner` / `--r-badge` | `6px` / `4px` | `max(4px, calc(var(--r-control) - 2px))` | 分段槽（`p: 2px`）内滑块与选项、微标签、进度条 |
| **Pill 胶囊** | `--r-pill` | `9999px` | **永不被 `--btn-radius` 拍扁** | 状态徽章、圆形筛选胶囊、药丸触发器 |

> 图片边框统一使用 `1px` 纯透明中性内描边（亮色 `rgba(0,0,0,0.1)`、暗色 `rgba(255,255,255,0.1)`），避免色偏脏边。

---

## 4. 按钮 4 类 × 3 档 + 分段控件统一矩阵与状态闭环

重复使用 2–3 次且意图一致的按钮与分段控件，必须收敛至共享组件/语义类（`UiButton` / `.dhl-btn*`、`<SegmentedControl>` / `.dhl-seg`），严禁在业务页面粘贴长串一次性样式；意图不同的控件不要强行合并。

### 4.1 按钮 4 类语义

| 语义类（`variant`） | 用途 | 绑定自定义主题 v3 变量 | 特殊要求 |
| :--- | :--- | :--- | :--- |
| **`primary`**（主按钮） | 确认、保存、新建、主同步、激活主 CTA | `--btn-primary-{rest,hover,active,disabled}-{bg,fg,bd,sh}` | 同视图克制主焦点数量；提交中保持反馈 |
| **`secondary`**（次按钮） | 常规工具操作、次级切换、导出/导入、取消 | `--btn-secondary-{rest,hover,active,disabled}-{bg,fg,bd,sh}` | 禁止被普通 `.btn` 覆盖绕过 v3 |
| **`ghost`**（幽灵 / 纯图标） | 顶栏与行内图标操作、关闭、副窗标题栏按钮 | `--btn-ghost-{rest,hover,active,disabled}-{bg,fg,bd,sh}` | 必须定义显式激活态 `.is-active`（严禁被透明底洗白）；纯图标必带 `aria-label` |
| **`danger`**（危险按钮） | 删除、清空、解绑、重置（保留「恢复默认」防锁死特例） | `--btn-danger-{rest,hover,active,disabled}-{bg,fg,bd,sh}` | 破坏性动作必须带确认或撤销窗口，禁止一键无确认直删 |

全部 4 类统一承接：`--btn-bw`（描边宽度）、`--btn-radius`（控件圆角，仅作用于显式按钮语义类）与 `--btn-press-transform`（按压变换）。

### 4.2 按钮 3 档标准高度

| 尺寸档（`size`） | 高度 | 水平内边距 | 图标方钮 | 字号 | 图标尺寸 | 适用位置 |
| :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **`sm`**（紧凑档） | **`24px`** | `8px` | `24×24px` | `11px` | `13px` | 列表行内动作、消费/分流紧凑工具钮、副窗行内小钮 |
| **`md`**（标准档） | **`28px`** | `10px` | `28×28px` | `12px` | `14px` | 灵动岛 10 页顶栏按钮、搜索框、分段条、表单按钮、副窗标题栏按钮 |
| **`lg`**（主操作档） | **`32px`** | `14px` | `32×32px` | `12.5px` | `15px` | 设置窗口表单按钮、主保存/添加操作、弹窗确认钮 |

### 4.3 分段控件统一矩阵
- 全软件统一收敛到 `<SegmentedControl>` / `.dhl-seg`，仅保留两档高度：
  - **`sm`**：外槽 **`24px`** / 内项 **`20px`**（`padding: 2px`）
  - **`md`**：外槽 **`28px`** / 内项 **`24px`**（`padding: 2px`）
- 外槽圆角取 `--r-control`，内项与滑块圆角取 `--r-inner`（`max(4px, calc(var(--r-control) - 2px))`）。
- 常规滑块与 `GlassLens` 透镜滑块必须同步消费 `--seg-track`、`--seg-thumb`、`--seg-thumb-fg`、`--seg-thumb-shadow`、`--seg-dur`，严禁仅读 `--glass-selected-bg` 导致 `--seg-thumb` 失效。

### 4.4 全交互与数据状态闭环
- **交互 6 态（必填）**：`default`、`hover`（对比度明显高于静息态）、`focus-visible`（高对比可见焦点环，严禁无替代方案的 `outline-none`；复合控件用 `:focus-within`）、`active`（按压反馈 `transform: scale(0.97)`，不得低于 `0.95`）、`disabled`、`loading`（文案末尾统一用全角省略号 `…`，如「保存中…」）。
- **数据 3 态（必填）**：`loading`（优先骨架屏而非孤立转圈）、`empty`（说明现状并引导下一步操作）、`error`（说明问题原因与恢复动作）。
- **热区底线**：遵循 WCAG SC 2.5.8，交互命中区域至少 **`24×24 CSS px`** 且相邻控件热区不重叠；常规/主按钮优先靠近 `40–44px` 级舒适热区（若可见图标较小，可通过伪元素透明扩展热区）。

---

## 5. 自定义主题 v3 强制 Token 绑定清单与严禁事项

### 5.1 强制 Token 绑定清单（以 `src/lib/themeCustomVars.ts` 与 `src/styles/tokens.css` 为事实源）

| 分组 | 强制消费的 CSS 变量 | 必须覆盖的边界与防断层要点 |
| :--- | :--- | :--- |
| **按钮** | `--btn-{primary,secondary,ghost,danger}-{rest,hover,active,disabled}-{bg,fg,bd,sh}`、`--btn-bw`、`--btn-radius`、`--btn-press-transform` | 覆盖灵动岛 10 页（含 `PackConsole` 主钮）、设置窗全部 `.btn`/`.btn-sm` 及 4 副窗标题栏与操作钮；`.is-active` 显式高于 `ghost` 默认底 |
| **分段控件** | `--seg-track`、`--seg-thumb`、`--seg-thumb-fg`、`--seg-thumb-shadow`、`--seg-dur` | 包含 `<SegmentedControl>` 及 `GlassLens` 透镜滑块；清除各展开页手写绕过 `--seg-*` 的分段槽 |
| **文字阴影** | `--custom-text-shadow` | 除主界面外，必须覆盖挂载在 `body` 的 Portal 浮层（`.themed-select-menu`、`.overflow-chip-menu`、`.row-ctx-menu`、`.app-name-tip`）以及 4 个副窗标题 |
| **图标与分类色** | `--icon`、`--icon-active`、`--icon-stroke-scale`、`--cat-<id>`、`--cat-<id>-weak` | 必须覆盖 4 副窗根容器（`.translation-window`、`.sticky-win-root`、`.ql-window-root`、`.imgprev-root`）；分类强调色禁止与 `GlassLens` 产生双层叠色；统一单一描边图标库 |
| **滚动条** | `--scrollbar-w`、`--scrollbar-thumb`、`--scrollbar-thumb-hover` | 清除 `sticky.css`、`audio.css` 等处硬编码的 `4px` 宽度与固定颜色 |
| **输入框与表单** | `--input-bg`、`--input-bd`、`--input-bd-focus`、`--placeholder`、`--caret-color`、`--checkbox-accent` | 覆盖设置窗 `.control` 与各页搜索/表单输入；禁系统白底原生 `<select>`，统一用 `ThemedSelect`（确需原生时显式声明 `background-color` 与 `color`） |
| **焦点环** | `--focus-ring`、`--focus-ring-w`、`--focus-ring-offset`、`--glass-focus-ring` | 清除 `settings.css` 硬编码 `outline: 2px`；所有键盘聚焦态仅走 `:focus-visible` |
| **图表** | `--chart-1..10`、`--chart-ramp-1..5`、`--chart-track`、`--chart-grid`、`--chart-bar`、`--chart-bar-dim` | 环形图底轨（如 `TrafficChartView`）必须读 `--chart-track`，柱状/折线/渐变全走 Token |
| **壳层与字体同步** | `--sheet-inset`、`--sheet-bg`、`--sheet-radius`、`--card-bs`、`--fw-base`、`--fw-strong`、`--z-windows-grad`、`--z-windows-img` | `--card-bs`（虚线/双线等卡片线型）禁止泄露到 `<LiquidSurface variant="shell">` 窗口外框；4 副窗启动即完整同步 4 套主题与 v3 变量（禁首帧闪黑、禁不透明 `bg-surface` 盖死自定义壁纸/渐变）；`clampNum` 确保 `--fw-base` / `--fw-strong` 永不为 `NaN`；根元素随主题同步 `color-scheme: dark/light` |

### 5.2 严禁事项（审查即拦截）
- 严禁 **`transition: all`**（必须显式列出过渡属性，如 `transition: background-color 150ms ..., transform 120ms ...`）。
- 严禁 **`button.lg-glass-chip` 宽泛拍扁圆角**（严禁靠宽泛选择器强制覆写 `border-radius: var(--btn-radius) !important` 误伤 `rounded-full` 胶囊）。
- 严禁 **`<div onClick>` / `<span onClick>`** 冒充按钮或链接（必须使用原生 `<button>` / `<a>`）。
- 严禁 **Flex 子项漏 `min-w-0`** 导致 `truncate` / `line-clamp-*` 截断失效。
- 严禁 **动态数字漏 `tabular-nums`**、纯图标按钮漏 `aria-label`、装饰图标漏 `aria-hidden="true"`、表单控件漏 `<label htmlFor>` / `aria-label`。
- 严禁 **硬编码色值**（`#hex`、`gray-200`、`bg-white` 等）与非 4px 网格的随意圆角/间距（如 `rounded-[5px]` / `rounded-[7px]` / `rounded-[9px]`）。
- 严禁 **嵌套卡片、单侧粗竖条装饰框、Unicode/emoji 替代图标、正文用 `...` 替代 `…`**。
- 严禁 **阻断粘贴（`onPaste` + `preventDefault`）**、**破坏死变量清理**、或正文/占位符对比度 `< 4.5:1`（大字号 `< 3:1`）。
- 严禁 **残留旧 v2 样式污染**（如 `acrylic-theme.css` 旧自定义主题覆盖）或写入死 CSS 类（如无定义的 `.reader-light`）。
- 严禁 **在 `src/**/*.{ts,tsx}` 中写入 `TODO` 或 `FIXME` 注释**。

---

## 6. UI 改动后像素自检清单与 Before/After 审查格式

### 6.1 修复前漂移分类与优先级
1. **先分类漂移**（在最窄正确层级根治，不做表面补丁）：
   - **缺 Token**：需补入单一事实源语义变量；
   - **一次性硬编码**：应收敛到 `UiButton` / `SegmentedControl` / 共享 Token；
   - **跨区域概念不一致**：同名操作/同类控件在两处形态不一；
   - **局部缺陷**：孤立漏写 `min-w-0`、漏 `aria-label`、状态缺失或样式死类。
2. **修复优先级五档**：
   `① 功能/可访问性阻断 → ② 缺失状态（loading/empty/error/disabled） → ③ 布局/层级/缩放/设计系统漂移 → ④ 视觉与动效细微不一致 → ⑤ 死代码与重复清理`。

### 6.2 每次改动 UI 后的 10 项像素自检清单
- [ ] **红线守卫**：未触碰 `IslandContextMenu.tsx`；收起态 0px 锁宽与满载 4/4 遥测无回归；零黑蓝调；零外部 Toast；零 `::after` 导航 tooltip；副窗内容舞台区保持原貌。
- [ ] **网格与对齐**：改动范围间距严格落在 `4/8/12/16/20/24px`；展开页外层无多余外边距、顶栏控件严格 `28px` 同高、副窗标题栏严格 `36px`；卡片/列表左右对称。
- [ ] **同心圆角**：父子圆角符合 $R_{\text{内}} = \max(\text{下限}, R_{\text{外}} - \text{padding})$；无 `button.lg-glass-chip` 拍扁胶囊；无小弹层套 `20px` 大圆角。
- [ ] **按钮与分段**：所有新增/改动按钮归入 4 类语义 × 3 档高度（`24/28/32px`）；分段槽归入 `24/28px` 且滑块与 `GlassLens` 同步读 `--seg-thumb`。
- [ ] **状态闭环**：交互 6 态（含 `:focus-visible` 与 `active scale(0.97)`）与数据 3 态完整；文案省略号统一 `…`；危险动作含确认或撤销。
- [ ] **v3 Token 联动**：切换默认/浅色/自定义主题 v3 时，按钮/分段/输入/焦点环/滚动条/图表/图标/文字阴影（含 Portal 与 4 副窗）全部实时响应，无 `--fw-*: NaN`、无首帧闪黑、无 `--card-bs` 污染外框。
- [ ] **可访问性与对比度**：正文/占位符对比度 `≥ 4.5:1`（大字 `≥ 3:1`）；原生语义标签、图标 `aria-label`、表单 `label`、动态读数 `tabular-nums`、Flex `min-w-0` 全到位。
- [ ] **动效合规**：无 `transition: all`、无 `ease-in`、无 `scale(0)` 起点；`prefers-reduced-motion` 保留状态切换反馈。
- [ ] **多缩放与收起/展开双态**：结合 `desktophub-real-qa` 在 `75%/85%/100%/110%/115%/120%/125%` 缩放下无裁切、无重叠、无横向溢出；未验证项如实写入「未覆盖项」。
- [ ] **宽窄预算、密度与焦点环**：展开页单行顶栏未超 520px 横向预算（无撞车压盖），图表刻度无多位数截断；动态分页与实测行高匹配无 >1 行死白，无标题/副标题重复文案；复合输入框仅外层画单层焦点环且不被 `overflow: hidden` 削边。
- [ ] **零抖动与 WebView2 丝滑动效**：展开/收起/切页零图标横跳或亚像素抖动（无 `.expanded` 切换突变 `gutter`/宽高、无 `0.99` 缩放 SVG 顶栏、测量型滑块不读变换后 `getBoundingClientRect`）；切页走单一纯合成层 `150–180ms` 过渡且无低频 `setTimeout` 或顶层 `rAF setState`；贴顶刘海边缘叠层严格受单路径 `clip-path` 裁剪零残影。
- [ ] **Diff 洁净**：无调试代码、无孤儿死类、无顺手暗改范围外视觉。

### 6.3 审查输出模板（精简 `file:line` + Before/After 对照）

```text
## 像素扫描清单（按 P0 → P3 排序）
src/path/File.tsx:42 - [P1][按钮] 绕过 --btn-secondary-* 且高 26px → 换 <UiButton variant="secondary" size="md">
src/path/File.tsx:88 - [P2][圆角] 内外同 12px 缺缩减 → 内项改为 var(--r-inner)
src/path/Other.tsx:19 - ✓ pass

## Before / After 审查对照
| 维度 / 文件 | Before（改动前实测） | After（改动后实测） | 验证方式 |
| :--- | :--- | :--- | :--- |
| 外边距与高度 | 剪贴板 28px 双缩进；顶栏 26/30px 错位 | 统一 16px 壳层缩进；顶栏 28px 同高 | 实机量尺 / 截图对比 |
| 圆角层级 | 外 10px 内 10px；胶囊被拍扁 | 外 8px 内 6px 同心；Pill 保持 9999px | v3 调参截图 |
| 主题 v3 联动 | 缺 --seg-thumb / --icon / Portal 阴影 | 全量实时响应 | 4 主题 + 自定义 v3 |

## 审计评分与未覆盖项
- 评分（0–4 分/项，满分 20）：A11y ?/4 · Performance ?/4 · Theming ?/4 · Responsive ?/4 · Integrity ?/4
- 未覆盖项：<如某平台/某外设状态未实测，明确列出原因>
```

---

## 7. 520px 宽窄预算、空间密度、焦点环与 WebView2 零抖动丝滑动效硬条款

> 本节吸收 `animation-performance`、`fix-layout-shift`（含 `CATALOG.md`）与 `gsap-performance` 三份官方 Skill 的核心硬约束，并固化本项目 6 张实机图暴露的血泪防线。**在 180Hz 屏幕上单帧预算仅 `5.56ms`（120Hz 为 `8ms`、60Hz 为 `16.7ms`），一切布局跳变与低帧重绘都会被立即放大。**

### 7.1 520px 展开宽度横向预算铁律
- **按真实净宽做算术预算**：灵动岛展开态基准外宽 `528px`，扣除壳边差 `24px` 与左右 `--content-gutter: 16px × 2 = 32px` 后，**单页可用净宽仅 `472px`**（窄态与极端缩放会进一步收窄）。
- **单行顶栏预留安全余量**：100% 缩放下单行顶栏所有控件宽度 + `gap` 之和必须留足余量（建议 `≤ 440px`），**严禁把多组分段、周期翻页、长标题与多枚操作按钮强塞进同一 `flex` 行造成撞车压盖**（如 `ExpensesPanel` 顶栏三组控件合计 `532–550px` 导致 `+ 补记` 压盖日期与箭头）；空间紧张时必须分层（上下文信息下沉至次行/KPI 行首）或收纳次级按钮，同时保证 `75%–125%` 缩放全程零重叠、零溢出。
- **图表刻度严禁 `flex-1 truncate` 挤压裁切**：SVG/趋势图 X 轴刻度标签严禁塞进随数据量等分的窄 `flex-1 truncate` 槽位（月视图 31 天单槽仅 `~5px`，会把 `15 / 22 / 31` 静默截断为 `1 / 2 / 3`）。必须改为独立绝对定位刻度层，仅渲染有标签的刻度并配合 `whitespace-nowrap`（首项左对齐、末项右对齐、中间项按柱中心 `translateX(-50%)` 居中）。

### 7.2 空间密度与零重复信息铁律
- **动态分页按真实可用高与行高精确计算（杜绝 >1 行死白）**：`useContainerPageSize` 等自适应分页组件必须确保估算行高/间距与 CSS 实际渲染值严格一致（如 `gap-1 = 4px` 不可误传 `2`），其失败/封顶缓存（如 `rejectedRef`）**必须绑定 `clientHeight` 维度**——容器高度变化超过 `2px` 时自动失效重算，严禁在展开过渡途中被较小的临时高度永久锁死低行数。混合行高列表（如普通短语混杂账密卡片）禁止用单一极端最高项 `maxOuter` 粗暴外推拖死整页容量，杜绝底部空出 `> 1` 行空白。
- **分页指示器不得失效或隐身**：未激活指示点禁止使用 Tailwind v3 对颜色变量无效的透明度修饰写法（如 `bg-[var(--text-3)]/40` 会被丢弃为透明，造成只剩激活黑胶囊靠左、右侧空白），必须改用 `color-mix(in srgb, var(--text-3) 42%, transparent)`；总页数超过圆点上限时应提供滑动窗口指示点，避免只剩孤立 `< >` 与页码文本。
- **零机械重复信息**：严禁主标题与副标题/摘要重复输出同一段文字（如短语卡片 `title === snippetSummary(content)`、分流站点卡片 `label === domain`）。当两字段归一化后相等时，只保留单行主信息并将次行留给真实元信息（如分组、字数）或直接收紧卡高。
- **紧凑岛内禁叠双厚栏与空行占位**：禁止在 `396px` 高的紧凑展开岛内连续堆叠两整行 `28px` 重型分段工具栏挤压正文区（次级工具栏须降档为 `24px` 轻条或合并）；禁止在「未设月预算」等空态单独占一整行空白隔线只挂一个孤零零按钮（应整合进 KPI/抬头同行右侧）。

### 7.3 单层焦点环与零裁剪铁律
- **复合输入框单层统一环**：`.lg-glass-input`、`.lg-glass-trough`、`GlassSearch` 等复合输入框**只允许外容器画一层统一语义边框/焦点环**，内层 `<input>` / `<textarea>` 强制 `border: 0; outline: none; box-shadow: none; background: transparent`。
- **严禁双圈外扩硬框**：禁止将 `--glass-focus-ring` 写成「实色内黑圈 + 外灰圈」双重外扩阴影（如 `0 0 0 2px #131316, 0 0 0 3.5px ...`），避免产生生硬双层黑灰边框。
- **免疫 `overflow: hidden` 削边**：紧贴展开页顶部/左右 `overflow: hidden; padding: 0` 边界的复合输入框，其聚焦态优先采用 **单层 `border-color` 高亮 + 内嵌柔和 `inset` 微光**（`box-shadow: inset 0 0 0 1px ...`），确保在任何主题与缩放下都不会被容器边缘削平上下边框；如确需外扩阴影，容器必须预留足额 `padding-block` 安全余量。

### 7.4 零布局抖动（CLS=0）与 WebView2 丝滑动效铁律
- **先确定最终尺寸，绝不靠淡入遮掩跳变（源自 `fix-layout-shift`）**：
  - 严禁在 `.expanded` 切换瞬间突变 `--content-gutter`（如 `16px → 14px` 瞬跳导致 10 个 `flex-1` 导航图标重算宽度与亚像素取整翻转）或改变文档流中上方占位高度（如 `.capsule-bar` 展开瞬切 `36px → 8px` 把顶栏拉跳 `28px`）；
  - 展开/收起时严禁对包含 `14px` 细密平行线条 SVG（如剪贴板图标）的顶栏叠加非整数缩放（`scaleX/Y: 0.99 → 1`）与结束 `clearProps` 合成层升降级，顶栏仅允许纯 `opacity` 淡入且锚定位置全程稳定；
  - 避免在 `left: 50%` 居中公式中叠加每帧改写 CSS `width`（会在 `margin-inline: auto` 与 `left: 50%` 双重舍入下触发每帧 `±0.5–1px` 颤动，左/右锚点更会直接横移）；
  - 测量型滑块（如 `GlassLens`）**严禁在父容器 `transform: scale` 过渡态下读取 `getBoundingClientRect()` 写回本地 `translate3d/width`**，必须使用免疫 transform 的 layout 坐标（`offsetLeft/offsetTop/offsetWidth/offsetHeight`），且首次从 `null → activeKey` 展开时瞬落到位零补滑；
  - 悬停/选中状态禁止临时新增 `border-width`（始终预留透明边框）；动态数字统一 `tabular-nums`；`Suspense` 懒加载子面板配合悬停预加载避免 `fallback={null}` 闪白弹跳。
- **只动合成层属性 & 离主线程优先（源自 `animation-performance` & `gsap-performance`）**：
  - 默认只动画 **`transform` 与 `opacity`**（严禁 `transition: all`；严禁动画 `width`/`height`/`padding`/`margin`/`top`/`left`/`box-shadow`/`border-radius`；禁止在繁忙切页帧内叠加 `filter: blur()` 重绘）；
  - 分类切换必须收敛至单一事实源（禁止 CSS `@keyframes` 与 GSAP `fromTo` 双重抢写），采用轻量、可打断（`gsap.killTweensOf`）的 **`150–180ms` 纯 GPU 合成层过渡**（如 `opacity: 0 → 1`、`x: paneDir * 14 → 0`、`scale: 0.988 → 1`、缓出 `cubic-bezier(0.23, 1, 0.32, 1)`，尊重 `prefers-reduced-motion`）；固定高度页（`useUniformExpandedFrame`）切页严禁再启动 `scrollHeight` 测高 rAF 循环；
  - **Batch Reads Before Writes**：严禁在 rAF / 动效回调内交替读写 DOM 几何造成强制同步回流（layout thrashing）；高频随动优先 `gsap.quickTo()`，列表批处理优先 `stagger`，严禁在父级容器上高频改写**会继承的 CSS 变量**（触发全子树样式重算）；
  - **`will-change` 按需克制**：仅在实测存在首尾 1px 偏移或掉帧的动画元素上临时挂载，严禁常驻或撒到全局/大容器。
- **严禁低频 JS 定时器、顶层 `rAF setState` 与刘海轮廓外溢**：
  - 严禁在透明分层 WebView2 窗口上用 `setTimeout(36ms/50ms)`（~20fps）驱动边缘光粒或全壳 SVG `<path>` 呼吸（在 180Hz 屏幕上肉眼极卡），严禁在顶层根组件（如 `IslandEntry`）的 `rAF` 中每帧调用 `setState`（每秒重渲染整棵灵动岛树 180 次）；改用纯 CSS `@keyframes` 合成层动画（`transform`/`opacity`），并在展开态或不可见时立即停用/卸载边缘动画（`!expanded` 守卫）；
  - **贴顶刘海形态（`shape-notch`）严格轮廓裁剪**：因 `.island.shape-notch` 自身 `border-radius: 0; clip-path: none`，所有挂载在其上的边缘叠层（`.orbit-overlay`、`CapsuleEdgeProgress` 等）必须施加与 `LiquidSkin` 同源的 `clip-path: path(fillPath)` 且保持 `overflow: hidden`；浅色主题严禁将墨黑 `--accent`（如 `#161626`）用作围边光粒色，杜绝任何像素/阴影外溢至刘海底沿被 Win32 `HRGN` 拦腰削成深色半圆残影。
