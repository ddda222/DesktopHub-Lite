# UI 精修第一轮：灵动岛 / 展开面板 / 设置页

分支：`ddda222/ui-round12-racing-only`。本文档先于编码完成，列出本轮要改的问题（P0/P1/P2），改动过程中发现的新问题在末尾「新增问题」里补记。

## A. 删除：胶囊右键快捷菜单

- 目标：删除 `IslandEntry.vue` 中 `quickMenuOpen && !expanded && !tucked` 的 `.capsule-quick-menu` 整块（模板 ~5737–5783 行，含 `quick-actions-row` 五个按钮与 `quick-audio-row` 输出设备行）。
- 功能覆盖确认（删除前核对，全部已有替代入口，不丢功能）：
  - 暂停/恢复剪贴板 → 展开面板「剪贴板」页顶部已有暂停按钮（`ClipboardPopover.vue` `.pause` 按钮 + `onTogglePause`）。
  - 截图识字 → 展开态工具簇常驻圆形按钮 `round-action`（`handleOcrToolbarClick` / 右键重新截图），胶囊收起态还有既有的「新截图一键识字」浮卡（`showQuickOcr`），独立于本次删除范围。
  - 钉住展开 → 展开态工具簇「钉住」`round-action pin-action` 按钮已存在同等语义。
  - 调音台 → 顶部功能 Tab「声音」页（`page === 'audio'`）直达，比胶囊内二级操作更直接。
  - 设置 → 展开态工具簇「设置」`round-action` 按钮已存在。
  - 输出设备快切行（`quick-audio-row` / `visibleQuickAudioDevices` / `switchQuickAudioDevice`）→ 「声音」面板本身的 `.output-devices` 行已提供等价点击切换（`AudioMixer.vue`），信息更完整（含音量条）。
- 需要清理的专属状态/方法（仅被该菜单使用，无其它引用后方可删）：
  - 模板块：`.capsule-quick-menu` 整个 `GsapPresence` 包裹块。
  - `toggleQuickMenu()`、`quickMenuOpen` ref 及其在几何/防误收起逻辑里的引用——**保留** `quickMenuOpen` 状态位本身，因为它仍参与 HRGN 高度计算 (`menuFloor`/`quickMenuExtra`)、防误收起判断与右键菜单互斥；菜单模板删除后这些分支随 `quickMenuOpen` 恒为 `false` 自然收窄，但代码里相关 `quickMenuExtra` 几何加算、`hoveringQuickAction` 互斥判断本轮一并清理成死分支。
  - `runQuickAction()`：删除函数（仅被该菜单按钮调用）。
  - `showQuickAudioRow` / `visibleQuickAudioDevices` / `switchQuickAudioDevice` / `quickAudioDevices` / `switchingQuickDeviceId` / `refreshQuickAudioDevices`：仅服务于该菜单，整段删除。
  - 右键菜单触发：`@contextmenu.prevent="toggleQuickMenu"` → 改为 `@contextmenu.prevent`（阻止系统菜单但不再做任何事，避免右键出现系统菜单又不留死代码调用）。
  - 样式：`.capsule-quick-menu` 及其主题变体选择器（`.shape-notch`、`.variant-pixel`、`.variant-mecha` 下的同名规则）整段删除。
- 风险点：
  - `quickMenuOpen` 参与的宽度/高度预算计算（`menuFloor`、`quickMenuExtra`）与「B+C 8px 缝隙防误收起」判断必须确认改动后不回归（检查 `hovering`/`quickMenuOpen`/`orcaAccountCardOpen` 三态互斥条件，删除后这些条件分支恒假，不应引发 TS 未使用变量或逻辑错误）。
  - `fromInlineCard: quickMenuOpen.value || orcaAccountCardOpen.value` 等埋点/统计语义保留 `orcaAccountCardOpen` 分支即可。

## B. 删除：设置页「实时实体仪态模型」整块

- 目标：删除 `IslandInstrumentBench.vue` 整个组件的引用与渲染（蓝图虚线预览 `model-assembly`/`replica-svg`、解剖热区按钮「↓2.4M 86% 浅色 Orca」、「方案 A · 横向滑开避让 常驻」rail 行、四个 `zone-tabs` 概要卡），以及 `SettingsWindow.vue` 中标题右侧提示「点击上方模型任一部位即可聚焦对应调校」。
- 保留项：材质表面 / 左右翼舱 / 底部磁轨 / Orca 环 四组的**真实设置项**（主题选择、形态选择、遥测开关、停靠锚点、Orca 账号环开关等），它们本来就在 `DesktopFeatures.vue` 的 `zone-panel`（`v-show="activeZone === 'xxx'"`）里，与拆解台是分离的，不随拆解台删除而丢失。
- 联动调整：
  - `activeZone` / `InstrumentZoneId` 机制本身保留（搜索索引 `settingsSearchIndex.ts` 的 `zone: 'wings' | 'rail' | ...` 仍用于 Ctrl+K 直达定位），只是不再有可点击的拆解台模型来切换它——改为用一个轻量分区切换（见 3.1 重排方案：不再做「点哪调哪」实体模型，改为显示主题大卡置顶 + 四个设置分区常规展开，不需要再维护一个单独的 `activeZone` 选择态，正文内按内容顺序纵向排列即可，拆解台原本的意义（可视化联动）随之一起移除）。
  - `DesktopFeatures.vue` 顶部 `<IslandInstrumentBench .../>` 整块移除；原 4 个 `zone-panel` 从「按 activeZone 显示其中一个」改为「全部纵向常显」（不再隐藏其它三组），因为没有模型可点选了，用户需要能直接看到并编辑全部设置分组。
  - `IslandInstrumentBench.vue` 文件整体删除（确认全项目内无其它引用）。
  - `SettingsWindow.vue` 中 `panel-head-inline` 内的 `panel-subtitle`「点击上方模型任一部位即可聚焦对应调校」一并删除，标题区不留孤行。

## 设计问题清单

### 1. 灵动岛折叠态胶囊

- **[P0] 信息密度与节奏**：微读数（`TelemetryCapsuleReadout`）与状态/电量/Orca 环 pill 挤在约 36–40px 高的胶囊里；`tel-sep` 分隔符透明度不统一、`tel-pre` 图标很小。
  → 统一 8px 间距体系（`capsule-label` / `telemetry-readout-wrap` gap 对齐到 8px 基准下的 4/8 倍数）；数字已有 `tabular-nums`（`.telemetry-readout-wrap`、`.capsule-prompt-tail` 等），补齐到遗漏处；分隔符统一为 1px 圆点样式。
- **[P1] Chip 尺寸不统一**：`signal-pill`（26px 高）、`toolbar-pack-pill`（26px 高，但 padding/圆角写法不同）、`orca-ring-badge`（16×16 独立于 pill 体系）三者在展开态工具簇里高度已经一致（26px），但 Orca 环在收起态胶囊内是裸 SVG 徽标，没有「Orca 配额 56%」这类可读文案，仅靠 tooltip。
  → 为 `orca-ring-trigger` 补充 `aria-label`/可视 tooltip 的配额百分比说明（代码里 `title` 已经写了账号邮箱，但缺百分比语义，需要增强）。
- **[P1] 状态文案撑宽胶囊**：`capsule-status-text` 已有 `overflow: hidden; text-overflow: ellipsis; white-space: nowrap`，但没有显式 `max-width`，宽度变化时整条胶囊会跳动。
  → 给 `.capsule-label` 增加 `max-width` 约束 + `transition: max-width`，削弱整条胶囊宽度跳变。
- **约束**：收紧间距/统一 chip 高度时，不改变 HRGN 几何计算依赖的类名结构（`capsule-text`/`capsule-label` 外框尺寺），只调内部 padding/gap，避免影响裁切与多徽标安全区、`sendGeometry`、B+C 8px 缝隙判定。

### 2. 展开面板

- **[P0] 顶栏图标尺寸混用**：`mode-nav` 功能 tab 图标已统一 19px（`<Icon :size="19">`），但右侧工具簇 `round-action` 内图标多为 15px（截图识字/常�instant/钉住/设置/收起）。
  → 功能 tab 维持 19–20px；工具簇统一到 18px 并保证命中区 32–36px（当前 `round-action` 是 28×28px，略小）。
  → 功能 tab 与工具簇之间已有 `tool-divider`，保留并确认视觉粗细足够。
- **[P0] 应用网格缺名称/白底图标不可见**：`app-tile` 默认模式下 `showAppNames` 控制是否显示 `app-name`；用户关闭「显示应用名称」时图标无文字兜底，且没有 hover tooltip（只有 `title` 属性，MacOS/Win 下延迟才出现）。白底图标在卡片背景上对比度不足，`app-tile` 没有描边保护。
  → 默认开启应用名称显示并缩小单行省略字号到 11px；给图标容器加 1px 中性描边（`box-shadow: inset 0 0 0 1px var(--line)` 或浅底色块），统一图标槠位尺寸（图标 28→保持，容器 46/62px 两态已存在，不需要新增尺寸，只加描边）。
- **[P1] 搜索框与分类 chips 不一致**：`app-search-box` 高度 31px、圆角 10px；`categories button` 最小高度 26px、圆角 20px（胶囊形）——两者刻意不同形态（输入框 vs chip），但选中态 `categories .selected` 已经是填充色块 + 阴影，并非仅描边，这一条问题在当前代码里基本已满足，只需把两者高度统一到 32px 基准微调（31→32，26→32）。
- **[P1] 底部拉条不可发现**：`dismiss-pill` 默认 `opacity: .22`、`height: 3.5px`，确实偏弱。
  → 提升默认可见度并统一尺寸到 36×4px 圆角手柄，加大默认 opacity，保留 hover/dragging/ready 态的既有层级。
- 删除右键快捷菜单后检查面板不留空白：`capsule-quick-menu` 是收起态浮层，不在展开面板 DOM 树内，删除后展开面板本身不受影响，仅需确认胶囊收起态在 `quickMenuOpen` 恒 false 后不出现残留空容器。

### 3. 设置页

- **[P0] 删除拆解台后重排「外观与仪态」**：
  - 显示主题卡提到首屏最上方（当前已经紧跟拆解台之后，是第二位；删除拆解台后它自然成为首屏第一张卡）。
  - 10 个主题选项（基础 3 + 特色材质 7）用 `SegmentedControl` 两行渲染，在当前 `theme-rows` 结构下已是两行（基础深浅色一行、特色与材质主题一行），需要验证 760×560 窗口下特色主题行（7 个选项+1 个材质 divider）是否换行/截断，必要时允许该行换行而不横向滚动。
  - 「基础深浅色」与「特色与材质主题」目前已经是同一张 `card` 内的两段（`theme-row` × 2），用 `theme-row-head` 小标题分组，这部分已经符合「合并为一张卡的两段+分隔线分组」的要求，保留现状，只需确认视觉分隔线存在（当前靠 `theme-rows` 的 gap 分组，补一条 1px 分隔线更明确）。
  - 统一卡片间距与内边距、标题层级：`panel-title` 19px、`set-label` 13.5px——与目标的「页标题 24/28、卡片标题 15/16、正文 12/13」有差距，需要上调 `panel-title` 到 24px，`set-label` 上调到 15px 左右，同时核对其它分区标题跟随统一变量，不是孤立改一处。
- **[P1] segmented 命中区过小**：`SegmentedControl`/`seg-item` 用 `label` 包裹 `input.sr-only`，理论上整个 `label` 都可点，当前 `.seg-item` 已有 `min-height: 30px`；用户反馈的「2×2px」问题更像是旧版残留或特定主题下的回归（例如某些主题覆盖了 `min-height`），需要在实机复现后针对命中区做显式 `min-height: 32px` + `padding` 兜底，确保跨主题一致。
- **[P1] 侧栏分组标题与可点项视觉接近**：`nav-group-label` 当前是 11px + `color: var(--text-3)`，与 `nav-item`（13px + `--text-2`/`--text`）已经有层级差，但缺少 letter-spacing/大写处理，选中态确实是 `border-color: var(--line-strong)` 描边 + `box-shadow` 双重强调，没有左侧蓝条。
  → 分组标题加 `letter-spacing` 与更强的 muted 色，保留非大写（遵循项目不强制 ALL CAPS 的既有克制调性，若要大写需先确认是否与整体气质冲突，倾向只调字距/粗细/颜色，不引入 ALL CAPS）；选中态改为柔和填充 + 左侧 2px 蓝条，移除黑描边。
- **[P1] 顶部标题/提示/搜索框基线**：删除 `panel-subtitle` 提示句后，`panel-head-inline` 需要确认标题区不留右侧空白孤行（原先 subtitle 和 title 走 `justify-content: space-between`，去掉 subtitle 后改为单独 `h3`，不再需要 flex 两端对齐）。

## 实施记录（第一轮已完成）

### A. 胶囊右键快捷菜单（commit `4fabeb0`）

- 删除 `.capsule-quick-menu` 模板、`quickMenuOpen` 状态（连同其全部条件分支与赋值）、`runQuickAction`、`quickAudioDevices` / `visibleQuickAudioDevices` / `showQuickAudioRow` / `switchQuickAudioDevice` / `refreshQuickAudioDevices` / `stopAudioDevices`、`compactAudioDeviceName`。
- 删除 `has-quick-menu` 根类与 `bold-variants.css` 中 blueprint 变体及 reduced-motion 下的快捷菜单样式。
- `menuFloor` / `quickMenuExtra` 几何加算已移除；Orca 双账号微卡的宽度与高度预算保留不变；HRGN、`sendGeometry`、B+C 8px 缝隙桥接逻辑未改动。
- 胶囊 `@contextmenu.prevent` 保留、不再触发任何逻辑；`title` 与 `aria-description` 同步去掉「右键快操」文案。
- 回归脚本 `verify-state.mjs` 改为断言 `runQuickAction` / `quickMenuOpen` / `capsule-quick-menu` 不应回流。

### B. 展开面板（commit `74fa2b0`）

- 顶栏工具簇图标由 15px 统一为 18px，`round-action` 命中区 28→32px；在 `mode-nav` 与工具簇之间新增 1px 分隔线（窄态/紧凑打包态自动隐藏）。
- 应用网格图标叠加浅色底块与 1px 中性描边，白底图标在浅色卡片上可辨；名称保持默认开启、11px 单行省略。
- 搜索框 31→32px；分类 chips 26→32px、圆角胶囊、6px 间距，选中态改为 `--accent` 实心填充 + `--accent-text` 文字。
- 底部拉手改为 36×4px，默认 opacity .22→.36，hover/dragging/ready 层级保留。

### C. 设置页（commit `9c510cb`）

- 删除 `IslandInstrumentBench.vue` 整文件、`DesktopFeatures` 中的挂载与专属同步反馈 computed/方法，以及标题旁提示句；`panel-head-inline` / `panel-subtitle` 样式一并删除。
- 四个 `zone-panel` 去掉 `v-show`，改为 `role="region"` 纵向常显；「停靠与避让」快捷卡改为滚动定位并重设锚点拖拽。
- 显示主题卡保持首屏第一张，两组主题之间补 1px 分隔线；主题行标题 12→14px、提示 11→12px。
- 页标题 19→24px，行标题 `set-label` 13.5→15px；卡片间距统一 20px，卡片内边距 16–18px。
- SegmentedControl `seg-item` 命中区补到 32px（padding 5px 12px），跨主题兜底。
- 侧栏分组标题缩小到 10.5px、字距 .08em、缩进 12px；选中态改为 `--accent-weak` 柔和填充 + 2px `--accent` 左条，去黑描边（racing 主题覆盖同步调整）。

## 第二轮实机复核修正

- **应用网格名称**：主人的 `ui-preferences.json` 中 `showAppNames:false` 保留不动；纯图标模式下改为 hover / 键盘 focus 时用 Teleport 到 body 的固定定位浮层显示 12px 名称，位置按图标 rect 计算并夹紧屏幕边缘，避免被 `app-grid` 滚动容器裁切；`title` 保留。
- **主题行**：移除 `dividerBefore`，删除 `.is-glass-option` 未选中态的浅色描边伪装；所有选中项统一为 accent 实心滑块 + accent-text，材质标签仍作小徽标。
- **侧栏焦点**：黑色 2px 描边确认来自 `settings.css` 的 `:focus-visible { outline: var(--text) }` 叠加挂载时的程序化聚焦。改为聚焦对话框容器；焦点环加输入模态门控，仅键盘导航时以 accent 出现。
- **文案**：「显示主题（一机五魂）」→「显示主题与材质」，说明压缩为「基础色与特色主题互斥，改动即时同步。」
- **分类 chips**：选中态由 accent 实心改为 accent-weak 底 + accent 文字，与侧栏选中态同语言。
- **顶栏分隔线**：20px 高、上下居中、左右 8px。
- **胶囊微读数**：圆环与数字统一 line-height 1 并垂直居中，描边 2.1→2.5、底色对比 18%→32%；分组分隔两侧各 4px，间距统一 8px。
- **底部拖手**：hover opacity .58→.70，dragging .78。
- **主题行标签**：13px/600，说明 12px muted。

## 新增问题（改动中发现，下一轮处理）

- **[P2] 应用图标底块策略**：当前对所有图标统一加浅色底块 + 1px 描边。全彩不透明图标（VS Code、Discord）边框会被图标覆盖，视觉基本无副作用；透明 Logo 会多出一个浅色圆角底块，若后续觉得过重，可按图标主色亮度只给浅色图标生效。
- **[P2] 顶栏工具簇 32px 命中区**：多信号并存 + 窄缩放时仍依赖 `is-dense-signals`（28px）与 `narrow`（24px）降级；在这两态下命中区低于 32px 目标，属于空间换可用性的折中，建议下一轮用外围透明热区而非缩小按钮解决。
- **[P2] 设置页四组常显后的长度**：外观页内容明显变长，760×560 窗口需要滚动阅读；已保持 `content` 独立滚动与锚点跳转，后续可考虑折叠低频组（翼舱/磁轨）或加组内导航。
- **[P2] 搜索索引 zone 元数据**：`zone` 字段保留但不再控制分区显隐，仅作为锚点滚动辅助；下一轮可清理或改名为 `anchorGroup` 以免误导。
