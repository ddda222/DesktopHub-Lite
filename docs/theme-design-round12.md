# DesktopHub-Lite 第十二轮 · 5 套鲜明新主题设计文档

> 基线：`main` @ `6c81b46`（第十一轮收口）。本文只做设计，不含实现代码；实现从主人确认后开始。
> 红线：每套主题必须有独立的外框几何剪影、专属遥测/状态微组件、独立的开关解剖结构、专属物理动效曲线，以及按需的 SVG/GLSL 活性机关；严禁换皮；严禁独立 Toast 悬浮窗；不改动现有主题的行为。

## 目录

- [0. 现有主题盘点](#0-现有主题盘点)
- [1. 活字铅印 letterpress](#1-活字铅印-letterpress)
- [2. 陶土手作 clay](#2-陶土手作-clay)
- [3. 磁带随身听 cassette](#3-磁带随身听-cassette)
- [4. 竹简 bamboo](#4-竹简-bamboo)
- [5. 疾速赛车 racing](#5-疾速赛车-racing)
- [6. 待确认](#6-待确认)
- [7. 已自行拍板的选择与理由](#7-已自行拍板的选择与理由)
- [8. 建议实现顺序与并行拆分](#8-建议实现顺序与并行拆分)

---

## 0. 现有主题盘点

### 0.1 主题系统入口

- 主题注册表（唯一来源）：`src/lib/themes.ts` —— `THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS` / `THEME_META` / `DARK_THEMES` / `normalizeThemeMode` / `isDarkThemeMode` / `resolveActiveRowTheme`（设置页两行互斥单选）。
- Rust 镜像：`src-tauri/src/state.rs` 的 `THEME_*` 常量 + `valid_theme()` + `normalize_theme()`；`src-tauri/src/config_format.rs` 用 `valid_theme` 校验配置与备份。
- 令牌层：`src/styles/tokens.css`，每个主题一个 `:root[data-theme='…']` 块（现为 dark 73 / light 137 / midnight 201 / mecha 271 / pixel 339 / blueprint 409 / neon 476 / liquid-glass 543 行）。
- 全站结构层：`src/styles/midnight.css`、`structural-themes.css`（mecha + pixel）、`bold-themes.css`（blueprint + neon），由 `src/styles/global.ts` 依次引入（在根组件之后动态加载，保证与 scoped 样式同特异性仍后置生效）。
- 灵动岛变体：`IslandVariant` / `NotchVariant` = `standard | telemetry | mecha | pixel | blueprint | neon | liquid-glass`（`src/features/island/motion/LiquidSkin.vue`、`src/features/island/notchPath.ts`）；`IslandEntry.vue` 的 `resolveVariant()` 把主题映射到变体。
- 轮廓生成：`notchPath.ts` 的 `computeNotchEarMetrics()` / `buildNotchPath()` / `defaultStrokeInset()` / `resolveAutoEarTension()`（圆弧族耳翼已改为 G1 三次贝塞尔）；`LiquidSkin.vue` 的 `contours` 负责悬浮态面片与各变体 `extra`/`ruler` 机关。
- 外壳几何与 HRGN：`IslandEntry.vue` 的 `lineHeights` / `compactHeights` / `splitTopExpandedHeights` / 遥测宽度表（均为 `Record<IslandVariant, …>`）、`wingCompensation`、`cornerRadius`、`appendNotchRegions()`、`queueGeometry()`、`sendGeometry()`、`stageDesktopExpandGeometry()`、`computeLockedPanelRegion()`、`computeMovingEnvelopeRegion()`；原生侧 `src-tauri/src/windows.rs` 的 `BarRegion` / `set_bar_regions` / `place_bar_inner` / `regions_need_redraw`。
- 动效：`src/lib/motions.ts`（5 种 MotionMode）、`src/lib/motionPresets.ts`（`MOTION_PRESETS`）、`motionEnvelope.ts`（`resolveThreeStageSpring`）、`motion/physics.ts`（`MOTION_PROFILES` 磁吸弹簧）、`IslandEntry.vue` 的 `runShellResize()`（split / notch / sweep / default 四分支）。
- 开关：`src/components/MotionSwitch.vue`（`.motion-switch` + `.switch-knob`，Flip 补间）与设置页 `.settings-ui .switch`（`src/features/settings/settings.css`）。
- 遥测：`TelemetryCapsuleReadout.vue`（text / bar / ring / pulse 四种读数，normal / warm≥65 / hot≥85）+ `telemetryReadout.ts`。
- 活性机关：`GlassLight.vue` + `motion/glassRenderer.ts`（WebGL 边缘光，palette: cool/amber/lime/chalk/neon）、`CapsuleOrbitTrack.vue`（MotionPath 光粒）、`IslandParticles.vue`（canvas 粒子流）、`LiquidGlassBackdrop.vue` + `liquidGlassShader.ts`（液态玻璃 GLSL）、`LiquidSkin.vue` 的 `breath-rim`（展开轻扫 / working / question 呼吸描边）。
- 实验台 / 预览：`InteractiveSettingsLab.vue` 的 `themeMaterials`、`settings-lab/reactive3d.ts` 的 `THEME_PALETTES`、`settings-lab/liquidShader.ts` 的 `MATERIALS`（均为 `Record<ThemeMode, …>`）；`BrowserPreview.vue`、`IslandInstrumentBench.vue` 读 `THEME_MODES` / `THEME_LABELS`。
- 校验脚本：`scripts/verify-state.mjs`（断言 `THEME_MODES` 列表）、`verify-theme-separation.mjs`（断言 `STYLE_THEME_MODES` 列表与两行互斥）、`verify-notch-svg.mjs`（按圆弧族 / 硬边族校验轮廓）、`verify-liquid-glass-shader.mjs` 等，汇总在 `npm run test:unit`。

### 0.2 现有主题逐套一览

| 主题 | 外框剪影 | 遥测/状态微组件 | 开关结构 | 动效曲线 | 活性机关 |
|---|---|---|---|---|---|
| 深色 / 浅色（standard） | 悬浮圆角胶囊（收起 24 / 展开 18），贴顶为 S 形圆弧耳翼 | 无专属 | 圆角胶囊轨道 + 圆钮 | glide `power3.out` | 边缘光 cool、轨道光粒、粒子流 |
| 星舰仪表（midnight → telemetry） | 圆弧耳翼 + 四角准星 | `telemetry-led` 状态点、准星与标尺 | 6px 圆角轨道 + 4px 方钮 | focus `expo.out` | 准星呼吸描边 |
| 琥珀重工（mecha） | 四角 45° 倒角八边形（悬浮 clip-path 8/13px；贴顶 45° 斜肩 + 倒角） | `mecha-badge`「U·06」+ `mecha-ribs` 三肋 | 2px 方轨道 + 1px 方钮 | bounce `back.out(1.65)` | 展开态竖向导轨、细线态合拢缝、警示斜纹滑块 |
| 像素掌机（pixel） | 3px 整数阶梯锯齿 | `pixel-hp`「♥HP」+ `pixel-lv`「1UP」、暗绿液晶内屏 | 0 圆角 2px 硬边轨道 + 16px 方钮（禁用按压拉伸） | flicker `none` | 细线态卡带指示灯、`crispEdges` |
| 蓝晒图纸（blueprint） | 45° 斜肩 + 2px 直角，虚线描边 | `bp-tag`「图 01」+ `bp-scale`「1:1」、套准十字、尺寸标注、底部刻度尺 | 1px 虚线方轨道 | sweep `elastic.out(0.95,0.62)` | 24px 网格图案、展开尺寸标注 |
| 霓虹夜行（neon） | 全圆胶囊（24/20）+ 品红/青辉光 | `neon-sign` 状态字 + `neon-hours`「24H」 | 渐变灯管轨道 + 发光白钮 | sweep | 双色内灯管、渐变握把 |
| 液态玻璃（liquid-glass） | 圆角胶囊 + 1px 菲涅尔折光描边 | 无专属 | 同标准 | glide | 独立 WebGL 光学画布（折射 / 色散 / 水波涟漪）、2D 回退 |

### 0.3 每套新主题都绕不开的共享挂钩点

1. 注册表：`themes.ts`（`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS` / `THEME_META` / `DARK_THEMES`）、`state.rs`（常量 + `valid_theme`）、`config_format.rs` 的备份往返测试。
2. 变体联合类型与分发：`notchPath.ts`（`NotchVariant`、`defaultStrokeInset`、`computeNotchEarMetrics`、`buildNotchPath`）、`LiquidSkin.vue`（`IslandVariant`、`contours` 分支、模板与样式）。
3. 岛内几何：`IslandEntry.vue` 的 `resolveVariant()`、`glassPalette`、`lineHeights` / `compactHeights` / `splitTopExpandedHeights` / 遥测宽度表 / `tuckedWidth` / `wingCompensation` / `variantExtra` / `cornerRadius`、`appendNotchRegions()` 的 `bodyR`、`queueGeometry()` 的 `cardRadius`、模板里的 `GlassLight` / `LiquidGlassBackdrop` / `CapsuleOrbitTrack` 圆角入参。
4. 校验：`verify-state.mjs`、`verify-theme-separation.mjs`、`verify-notch-svg.mjs`（新轮廓要归入圆弧族或硬边族断言）。
5. 实验台三张 `Record<ThemeMode, …>` 表：`themeMaterials`、`THEME_PALETTES`、`MATERIALS`。

### 0.4 硬约束（所有新主题共用的实现风险）

- **HRGN 不裁内容**：悬浮态 HRGN 取 `getComputedStyle(...).borderTopLeftRadius` 的单圆角外包矩形；凡用 `clip-path` / SVG 画出的异形剪影，HRGN 必须保持为「不小于可见轮廓」的外包区域，且**不裁耳朵、不裁底部、不裁多徽标**。异形的点击穿透交给 CSS `clip-path` 命中裁剪，不要为了贴合轮廓而缩小 HRGN。
- **sendGeometry 防死锁**：`sendGeometry()` 是单飞队列（`sending` / `sendingPromise` / `sent` 去重键），任何新主题都不得绕过它直接调 `resizeBar`，也不得在 `expandStaging` 期间塞入新队列。
- **B+C 缝隙防误收起**：split 形态下 8px 缝隙由 `split-pointer-bridge` + 桥接 HRGN 覆盖，新主题不得给缝隙加背景或把它算进卡片高度。
- **悬停避让**：收起态横向滑开（方案 A，`cursorDodge.ts`）与全屏细线避让共用同一套包络；滑开 / 回弹期间 HRGN 用确定性并集包络，新主题的轮廓不得改变 `capsuleBaseRect` 的计算。
- **CSS 不压制语义**：主题样式一律写成 `:root[data-theme='x'] …` 或 `.variant-x …` 的增量规则；`:hover` / `:focus-visible` / `:disabled` / `[aria-pressed]` / `.is-active` 必须保留可见差异（现有 mecha 用 inset box-shadow 代替被 clip-path 裁掉的 outline，新异形主题照此办理）。
- **不弹 Toast**：反馈只走 `InlineToastBar`（岛内展开态底部 / 设置窗 / 翻译窗内），不新建窗口。
- **性能**：静默态零 rAF、零常驻 `will-change` / `filter`；活性机关只在运动期、任务期或脉冲期挂载。

---

## 1. 活字铅印 letterpress

### 1.1 名称与一句话性格

- 标识：`letterpress`（标签「活字铅印」），变体 `letterpress`。
- 性格：像一张刚从小圆盘印刷机上揭下来的湿卡片——墨色饱满、压痕清晰、边缘是手撕的毛边而不是机器切角，所有状态变化都是「压」出来的。

### 1.2 配色与字体取向

- 底：铅灰黑 `#15130f`（页面 `#100e0b`，卡片 `#1c1914`，凹槽 `#0b0a08`）。
- 纸：高白纸 `#f4efe4` 只用于微组件底片；正文 `#f1ead9`，次级 `#c9bfa9`，三级 `#9a8f7a`。
- 强调：朱砂红 `#d9432f`（hover `#ec5a43`，weak `rgba(217,67,47,.16)`，accent-text `#fff7ee`）。
- 语义：danger `#ef6a5b`、warning `#e0a030`、success `#6fae7a`（都压低饱和度，避免像霓虹）。
- 字体：正文 `'Georgia','Times New Roman','Songti SC','SimSun',serif`（衬线）；数字与徽标 `--font-mono`（Cascadia Mono）并加 `font-variant-numeric: tabular-nums`。
- 圆角：`--r-bar: 3px; --r-card: 2px; --r-tile: 2px; --r-chip: 2px; --r-pop: 3px`；`--dur-fast: 120ms; --dur: 180ms`。
- 深度策略：只靠「压痕」——内凹用 `inset 0 1px 0 rgba(0,0,0,.6)` + 底边 1px 亮线，不使用投影。

### 1.3 外框几何剪影

- **剪影**：单侧撕纸边（deckle edge）。悬浮与展开态的**底边**是一条约 5px 高的不规则锯齿撕边（6–9 个不等宽三角，幅度 2–4px，周期固定在偶数像素上）；左右与顶边保持 3px 小圆角。贴顶形态下撕边在底边，左右耳翼沿用圆弧族贝塞尔（tension 0.56→0.64），但把 `defaultStrokeInset` 设为 0.5 并在底边叠加同一条撕边。
- **尺寸变化**：收起 34px 高（`compactHeights.letterpress = 34`），展开基础 48 + 内容；细线态 7px（`lineHeights.letterpress = 7`）退化为一条带 3 个缺口的长短划。
- **生成方式**：`notchPath.ts` 新增 `buildDeckleEdge(w, seed)`（确定性伪随机，种子取自宽度，宽度不变则形状不变，避免运动期抖动），返回与底边等长的折线点列；`buildNotchPath` 在圆弧族分支的 `H rightWallX-botR` 之后插入 `L` 点列。SVG 底色与描边共用同一条路径（沿用现有单路径原则）。
- **对 HRGN 的影响**：撕边只在底边 5px 内、且所有点都在外包矩形之内，因此 `appendNotchRegions` 的 `bodyR` 取 3（最小圆角），`earBandH` 不变；HRGN 外包矩形 ≥ 可见轮廓，撕边缺口处仍属命中区（多出 ≤4px 透明命中，不会裁掉任何内容）。悬浮态不改 `borderTopLeftRadius`（保持 3px），剪影完全由 SVG 承担。

### 1.4 专属遥测/状态微组件

- 左翼：`lp-stamp`「印」字方印——10×10px 朱砂底 + 纸白字，4 个角各缺 1px（模拟印章残边）。
- 右翼：`lp-proof` 校对符号条：3 个 2px 宽的竖向「铅空」刻痕；当有徽标时隐藏（沿用现有 `!capsuleBadges.length` 规则）。
- 状态联动：胶囊状态为 telemetry 时，方印换成 `TelemetryCapsuleReadout`，并把 `.tel-bar-track` / `.tel-ring-svg` 染成朱砂；question / pulse 态时方印变成空心（仅描边），表示「待批」。
- 动法：印章不做缩放动画，只在状态切换时做 3 帧「压印」——`opacity 1 → .55 → 1`（共 90ms），配合底片 1px 下沉。

### 1.5 开关控件解剖结构

- 轨道：一块 38×22 的铅字凹槽（`#0b0a08`，inset 压痕），右侧刻 3 道 1px 刻度线（`repeating-linear-gradient`）。
- 滑块：一枚 16×16 的「铅字块」，正面是纸白 `#f4efe4`，顶边 2px 朱砂色带；`border-radius: 1px`。
- 指示件：开启时轨道内出现朱砂底色 + 滑块翻面（颜色变 `#d9432f`，字块白色）；关闭时滑块停在左侧刻度起点。
- 按压：`switchPressScale` 改为 `{ scaleX: 1, scaleY: 0.9 }`（只下沉，不横向拉伸）。
- 焦点：`:focus-visible` 用 `inset 0 0 0 2px var(--accent)`（在 clip-path 场景下不依赖 outline）。
- 禁用：`opacity .5` + 滑块去色（保留 `:disabled` 语义与 `cursor: not-allowed`）。

### 1.6 专属物理动效曲线

- 展开：320ms `CustomEase`「压印」曲线 `M0,0 C0.12,0.9 0.3,1 1,1`（瞬间落位、无回弹），配合 140ms 的 2px 下压再回弹（`y: 0 → 2 → 0`，`power2.out`）。
- 收起：200ms `power3.in`（先慢后快，像揭纸），零回弹。
- 细线 / 减弱动效：40ms `none`。
- 磁吸：`MOTION_PROFILES.letterpress = { damping: 42, omega: 5.2 }`（高阻尼，几乎不晃）。
- 三段式：`resolveThreeStageSpring` 增加 `letterpress` 分支：expand 0.32s `power4.out`（无过冲）、pulse 0.24s `power3.out`、direct-jump 0.24s `power3.out`、collapse 0.2s `power3.in`；`bounceHeadroom: 0`。

### 1.7 SVG/GLSL 活性机关

- **湿墨晕散（SVG）**：一条沿底边的 `stroke-dasharray` 墨线，触发条件为胶囊状态从 idle 变为 telemetry / question / pulse；160ms 内 `strokeDashoffset` 由满长归零，opacity .9 → .35 后保持。预算：单条 `<path>`，仅状态切换时运行 rAF，稳态零开销。
- **纸纹颗粒（CSS）**：`.island.variant-letterpress` 背景叠一层静态 SVG `feTurbulence` data-URI（`baseFrequency .9`，opacity .05），不做动画，不触发重绘（静态背景随层缓存）。
- **不使用 GLSL**：本主题刻意保持纯 SVG/CSS，避免与液态玻璃的 WebGL 画布互相干扰。

### 1.8 落地挂钩点

- 新增文件：`src/styles/letterpress.css`（全站结构层，在 `src/styles/global.ts` 末尾引入）；`src/features/island/letterpress-variants.css`（岛内样式，在 `IslandEntry.vue` 的 `<style scoped src="./bold-variants.css">` 旁再加一行 `<style scoped src="./letterpress-variants.css">`）。
- `src/lib/themes.ts`：`THEME_MODES` / `STYLE_THEME_MODES` 追加 `'letterpress'`；`THEME_LABELS` 加「活字铅印」；`THEME_META` 加 `{ row: 'style', category: 'style', isMaterial: false }`；`DARK_THEMES` 加入。
- `src-tauri/src/state.rs`：新增 `THEME_LETTERPRESS` 常量并加入 `valid_theme()`；`src-tauri/src/config_format.rs` 的往返测试数组追加 `"letterpress"`。
- `src/features/island/notchPath.ts`：`NotchVariant` 联合类型、`defaultStrokeInset()`（返回 0.5）、`computeNotchEarMetrics()`（走圆弧族 else 分支）、`buildNotchPath()`（底边插入 `buildDeckleEdge`）。
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant` 联合类型、`contours` 末尾新增 `letterpress` 分支（face 用 `roundedRect(…, 3)` 并在底边拼接撕边折线）、模板加 `<path class="lp-ink">`、样式加 `.variant-letterpress` 描边与 `.breath-rim` 颜色。
- `src/features/island/IslandEntry.vue`：`resolveVariant()`、`glassPalette`（新增 `rose` 调色或回退 `amber`）、`lineHeights` / `compactHeights` / `splitTopExpandedHeights`（34 / 34 / 48）、遥测宽度表（`[[196,174],[248,228],[300,280],[350,328]]`）、`tuckedWidth` 走 134/118 分支、`wingCompensation` 的 `leftWingPx = 36`、`variantExtra` 走 138/126/118 分支、`appendNotchRegions` 的 `bodyR = 3`、`queueGeometry` 的 `cardRadius = 3`、模板 `GlassLight` / `CapsuleOrbitTrack` 圆角入参；新增 `.lp-stamp` / `.lp-proof` 两个微组件节点（放在现有 `neon-sign` 同一组 `v-else-if` 链上）。
- 动效：`src/lib/motions.ts`（`MOTION_MODES` 追加 `letterpress`，`MOTION_TIMINGS` 320/200，`LEGACY_MOTION_MAP` 不变）、`src/lib/motionPresets.ts`（`MOTION_PRESETS.letterpress`，`switchPressScale`、各 transition）、`src/features/island/motionEnvelope.ts`（`resolveThreeStageSpring` 新分支）、`src/features/island/motion/physics.ts`（`MOTION_PROFILES.letterpress`）。
- 设置页开关：`.settings-ui .switch` / `.switch-knob` 与 `.motion-switch` 的 letterpress 规则写在 `src/styles/letterpress.css`。
- 实验台：`InteractiveSettingsLab.vue` 的 `themeMaterials`、`reactive3d.ts` 的 `THEME_PALETTES`、`liquidShader.ts` 的 `MATERIALS` 各加一条。
- 校验：`scripts/verify-state.mjs`（`THEME_MODES` 断言）、`verify-theme-separation.mjs`（`STYLE_THEME_MODES` 断言）、`verify-notch-svg.mjs`（`letterpress` 归入 `roundedVariants`）。

### 1.9 风险与难度评级

- **P1**：撕边与 HRGN 的关系——必须确认撕边只向内凹、不向外凸出外包矩形；贴顶形态下撕边与 `appendNotchRegions` 底角圆角叠加处要目测无缺口。
- **P1**：`feTurbulence` 背景在 WebView2 下首次栅格化有一次性开销（约 10–30ms），只允许在主题激活时生成一次，不得随尺寸变化重算。
- **P2**：衬线字体在 10–11px 徽标字号下偏糊，徽标一律用 `--font-mono`。
- **P2**：新增 `MotionMode` 会让设置页「动态节奏」从 5 项变 6 项，需要检查 `SegmentedControl` 在窄宽度下不换行。
- 难度：中（无 GLSL，主要工作在轮廓生成与动效表）。

---

## 2. 陶土手作 clay

### 2.1 名称与一句话性格

- 标识：`clay`（标签「陶土手作」），变体 `clay`。
- 性格：一块还没上釉的手捏陶坯——轮廓是手指按出来的，厚、软、微微不对称；所有反馈都像被拇指按了一下再慢慢回弹。
- 命名冲突处理：历史上 `clay` 曾是已移除主题，`normalizeThemeMode()` 与 Rust `normalize_theme()` 里 `scroll | clay → light` 的旧映射必须删掉 `clay`，否则旧配置会被降级成浅色、新主题永远选不上。同步改 `scripts/verify-state.mjs` 与 `verify-theme-separation.mjs` 中 `normalizeThemeMode('clay') === 'light'` 的断言。

### 2.2 配色与字体取向

- 底：窑变暖褐 `#2a1f1a`（页面 `#211814`，卡片 `#35271f`，凹槽 `#1a120f`）。
- 釉：奶油釉 `#f3e6d2`（正文 `#f6ecdc`，次级 `#d8c6ae`，三级 `#a8937b`）。
- 强调：铜绿 `#3fb79a`（hover `#5fd0b3`，weak `rgba(63,183,154,.18)`，accent-text `#0f1f1b`）。
- 语义：danger `#e8795f`、warning `#e3a84a`、success `#7fc98f`。
- 字体：正文 `'Segoe UI Variable Display','Segoe UI','PingFang SC','Microsoft YaHei UI',sans-serif`，字重 600–700，数字 `--font-mono`。
- 圆角：`--r-bar: 16px; --r-card: 18px; --r-tile: 14px; --r-chip: 12px; --r-pop: 18px`（全站最圆润的一套）。
- 深度策略：只用「厚度」——`box-shadow: 0 4px 0 <更暗的同色>` 的实心厚底 + 顶部 1px 高光，不用模糊阴影。

### 2.3 外框几何剪影

- **剪影**：手捏不规则圆（wobbly blob）。四边不是正圆角，而是 4 段半径略有差异的贝塞尔角（左上 16、右上 13、右下 17、左下 12，收起态；展开态统一 +4），外加底边中段一个 3px 的轻微下垂（像面团自重）。
- **尺寸变化**：收起 36px（`compactHeights.clay = 36`），展开基础 50 + 内容；细线态 6px（`lineHeights.clay = 6`）退化为一条 3px 粗的泥条。
- **生成方式**：`notchPath.ts` 新增 `buildClayContour(w, h, r, expandRatio)`，输出 4 段三次贝塞尔 + 底边一条二次曲线；**形状随宽度确定性生成**（不引入时间），展开过程中半径按 `expandRatio` 线性插值。贴顶形态不走圆弧族耳翼，而是用「厚耳」——耳翼宽度 16、高度 10 的二次贝塞尔肩（比现有圆弧族更饱满），并要求 `computeNotchEarMetrics` 返回 `earLeft/earRight = 16`、`bottomCorner = 14`。
- **对 HRGN 的影响**：悬浮态 CSS `border-radius` 保持 16px（HRGN 单圆角外包），SVG 轮廓全部落在该圆角矩形内；贴顶态 `appendNotchRegions` 的 `earBandH = max(12, ceil(10)+4) = 14`，`bodyR = 14`，比现有圆弧族大，需目测确认卡片底部圆角与 HRGN 一致、不裁底部拉条。

### 2.4 专属遥测/状态微组件

- 左翼：`clay-bead`「釉珠」——直径 10px 的铜绿圆珠，带 2px 高光点；状态为 working 时变成 3 颗小珠（6px）横排，轮流点亮（CSS `@keyframes`，1.2s 循环，仅任务期挂载类名）。
- 右翼：`clay-thumb`「指印」——一个 12×8px 的椭圆凹痕（inset 阴影），有徽标时隐藏。
- 遥测联动：遥测读数用 `.style-ring` 的默认环（r=5）并把环底色改为奶油釉；level-warm / level-hot 时釉珠由铜绿变琥珀 / 朱红。

### 2.5 开关控件解剖结构

- 轨道：一个 40×24 的「泥槽」（`#1a120f`，inset 2px 压痕，`border-radius: 12px`）。
- 滑块：一颗 18×18 的「釉珠」，铜绿径向渐变（`radial-gradient(circle at 35% 30%, #9be8d2, #3fb79a 60%, #2a8a73)`），`border-radius: 50%`。
- 指示件：开启时泥槽内壁亮起一圈 1.5px 铜绿描边，珠子从左滑到右；关闭时槽内无描边。
- 按压：`switchPressScale = { scaleX: 1.1, scaleY: 0.88 }`（像被手指压扁），回弹用 `elastic.out(1, 0.5)` 260ms。
- 焦点：outline 2px 奶油釉 + `outline-offset: 2px`（无 clip-path，可直接用 outline）。
- 禁用：珠子去饱和 + `opacity .5`，`:disabled` 光标保持 `not-allowed`。

### 2.6 专属物理动效曲线

- 展开：460ms `elastic.out(1, 0.55)`（一次明显回弹后迅速收敛），高度延后 60ms；`bounceHeadroom: 6`（需在 `IslandEntry` 预留 6px 弹簧过冲余量，参照现有 `motionPreset.bounceHeadroom` 用法）。
- 收起：260ms `power2.inOut`，零回弹。
- 磁吸：`MOTION_PROFILES.clay = { damping: 16, omega: 5.6 }`（低阻尼，黏手）。
- 三段式：`resolveThreeStageSpring` 的 `clay` 分支：expand 0.46s `elastic.out(1,0.55)`（`overshoot: true`）、pulse 0.3s `back.out(1.3)`、direct-jump 0.3s `back.out(1.2)`、collapse 0.26s `power2.inOut`。

### 2.7 SVG/GLSL 活性机关

- **按压凹陷（SVG 形变）**：展开态下指针按下时，SVG 轮廓在指针所在边角做 3px 的局部内凹（改写对应贝塞尔控制点，GSAP 补间 120ms），松手后 380ms `elastic.out` 回弹。触发条件：`pointerdown` 在岛内且非减弱动效；预算：仅在按下/回弹期间改写一条 `d` 属性，稳态零开销。
- **釉面流光（SVG 渐变）**：一条 1.5px 的高光描边沿轮廓走一圈，触发条件为展开瞬间 + working 态（每 2.4s 一圈）；实现用现有 `breath-rim` 同款 `strokeDashoffset` 机制，`.variant-clay .breath-rim { stroke: #f3e6d2; stroke-width: 1.5px }`。
- **不使用 GLSL**。

### 2.8 落地挂钩点

- 新增文件：`src/styles/clay.css`（全站结构层，引入 `src/styles/global.ts`）；`src/features/island/clay-variants.css`（岛内样式，在 `IslandEntry.vue` 增加一行 `<style scoped src="./clay-variants.css">`）。
- `src/lib/themes.ts`：`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS`（「陶土手作」）/ `THEME_META` / `DARK_THEMES`；`normalizeThemeMode` 去掉 `clay` 映射。
- `src-tauri/src/state.rs`：`THEME_CLAY` 常量 + `valid_theme()`；`normalize_theme()` 去掉 `"clay"`；`src-tauri/src/config_format.rs` 测试数组追加。
- `src/features/island/notchPath.ts`：`NotchVariant` 联合类型、`defaultStrokeInset`（0.5）、`computeNotchEarMetrics` 新增 `clay` 分支（ear 16 / bot 14，按 `usableH` 比例钳位）、`buildNotchPath` 新增 `clay` 分支调用 `buildClayContour`。
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant` 联合类型、`contours` 的 `clay` 分支（返回 `facePath` / `strokePath`）、模板加 `<path class="clay-glaze">`、样式。
- `src/features/island/IslandEntry.vue`：`resolveVariant()`、`glassPalette`（新增 `jade` 或回退 `cool`）、`lineHeights`（6）、`compactHeights`（36）、`splitTopExpandedHeights`（48）、遥测宽度表（`[[204,182],[258,238],[312,290],[362,340]]`）、`wingCompensation.leftWingPx = 36`、`appendNotchRegions` 的 `bodyR = 14`、`queueGeometry` 的 `cardRadius = 16`、`cornerRadius` 的 clay 分支（收起 16 / 展开 20）、模板微组件 `.clay-bead` / `.clay-thumb`。
- 动效：`motions.ts`（`MOTION_MODES` 追加 `clay`，`MOTION_TIMINGS` 460/260）、`motionPresets.ts`（`MOTION_PRESETS.clay`）、`motionEnvelope.ts`（`resolveThreeStageSpring`）、`physics.ts`（`MOTION_PROFILES.clay`）。
- 实验台三张表 + 三份校验脚本同 1.8。

### 2.9 风险与难度评级

- **P0**：`clay` 名称与历史降级映射冲突——若漏改 `normalizeThemeMode` / `normalize_theme`，主题永远无法选中。必须与注册表同一提交修改并跑 `npm run test:unit`。
- **P1**：弹性展开 + `bounceHeadroom` 在 split 形态下需确认卡片不会顶进 8px 缝隙（桥接层高度不变即可）；贴顶形态 `bodyR = 14` 大于现有值，需目测不裁底部。
- **P2**：圆润风格与 liquid-glass 的圆角胶囊在剪影上最接近，靠「不规则四段半径 + 底边下垂 + 厚底阴影」区分；实现时不要把半径做成统一值。
- **P2**：按压凹陷改写 `d` 会触发 SVG 重绘，只在按下/回弹的约 500ms 内发生。
- 难度：中（轮廓生成 + 一个新 MotionMode + 名称迁移）。

---

## 3. 磁带随身听 cassette

### 3.1 名称与一句话性格

- 标识：`cassette`（标签「磁带随身听」），变体 `cassette`。
- 性格：一台透明仓门的卡带机——看得见齿轮在转、带子在走，进度是真的「走」出来的而不是画出来的；一切反馈都带一点机械的咔哒与惯性。

### 3.2 配色与字体取向

- 底：深炭灰 `#17181c`（页面 `#101114`，卡片 `#1f2127`，凹槽 `#0c0d10`）。
- 强调：磁带橙 `#ff7a1a`（hover `#ff9440`，weak `rgba(255,122,26,.16)`，accent-text `#1a0d04`）。
- 辅色：透明仓门的青灰 `#8fd3d6`（只用于仓窗与带轴，占比 <10%）。
- 文字：`#f3f1ec`，次级 `#c9c6bd`，三级 `#95928a`。
- 语义：danger `#f0605d`、warning `#ffc145`、success `#5fd08a`。
- 字体：正文 `'Segoe UI Variable Text','Segoe UI','PingFang SC','Microsoft YaHei UI',sans-serif`；标签与数字用 `--font-mono` + `font-variant-numeric: tabular-nums`，字距 `.06em`（像卡带贴纸上的打印字）。
- 圆角：`--r-bar: 5px; --r-card: 4px; --r-tile: 4px; --r-chip: 3px; --r-pop: 6px`；`--dur-fast: 110ms; --dur: 170ms`。

### 3.3 外框几何剪影

- **剪影**：卡带仓窗——矩形主体 + **左右两侧各一个半圆「带轴耳」**（半径 6px，贴在侧壁中线，向上凸出于顶边 3px），底边是两段 5px 高的梯形凸台（中间留 14px 凹口给「磁头」）。这是现有 7 套里唯一「侧边有凸起」的轮廓。
- **尺寸变化**：收起 36px（`compactHeights.cassette = 36`，给带轴留空间），展开基础 50 + 内容；细线态 8px（`lineHeights.cassette = 8`）退化为一条 2px 磁带线 + 中间 6px 的带轴方块。
- **生成方式**：`notchPath.ts` 新增 `buildCassetteContour(w, h, expandRatio, anchor)`，全部用直线与 `A` 圆弧指令（硬边族，但带弧）；侧耳与梯形凸台的高度随 `expandRatio` 线性插值（收起 3px → 展开 5px）。贴顶形态：靠屏一侧的带轴耳必须为 0（与现有贴边规则一致），仅非贴屏侧保留。
- **对 HRGN 的影响**：侧耳向上凸出 3px，必须**在 `appendNotchRegions` 之外额外 `pushSafeRegion` 一块覆盖侧耳的矩形**（x 取侧耳包络，radius 0），否则耳朵会被裁掉——这是本套最关键的实现点。底边梯形凸台在最底 5px 内，`bodyR` 取 4。悬浮态：侧耳凸出部分位于岛体上方 3px，`queueGeometry` 的 floating 分支取的是 `panel` 的 bounding box，需确认 `panel` 元素本身含侧耳（把侧耳画在 SVG 内、SVG `overflow: visible`，同时把 `panel` 的 padding-top 设为 3px 使 bounding box 覆盖耳朵）。

### 3.4 专属遥测/状态微组件

- 左翼：`cas-reel` 双带轴——两个直径 9px 的圆环（青灰描边 1.5px + 3 根辐条），**只在非 idle 态旋转**（CSS `rotate` 动画，1.6s/圈，working 态加速到 0.7s/圈；idle 态停转并保持当前角度，零开销）。
- 右翼：`cas-counter`「000」三位机械计数器——3 个 6×9px 的数字格，数值取自当前遥测段数或运行进度百分比（`Math.floor(progress)`），数字翻动用 `translateY` 步进（每格 9px，120ms `steps(1)`），不做补间模糊。有徽标时隐藏。
- 遥测联动：遥测读数的 `.tel-bar-fill` 画成磁带（橙色实心 + 2px 走带纹理 `repeating-linear-gradient`）；level-hot 时带轴停转并变红（像卡带被拉断）。

### 3.5 开关控件解剖结构

- 轨道：一个 38×22 的「仓门槽」（`#0c0d10`，2px 内描边，`border-radius: 4px`），槽内有一条 1px 磁带线从左贯到右。
- 滑块：一个 14×16 的「带轴」——3 根辐条的橙色圆环（`border: 2px solid var(--accent); border-radius: 50%` + 内部 `conic-gradient` 辐条），滑动时自身旋转 180°（`rotate` 与位移同一条 Flip 补间）。
- 指示件：开启时槽内磁带线变为橙色实线，带轴停在右端；关闭时磁带线为青灰虚线。
- 按压：`switchPressScale = { scaleX: 0.94, scaleY: 0.94 }`（整体下压，机械键手感），回弹 90ms `power2.out`。
- 焦点：`inset 0 0 0 2px var(--accent)`；禁用：带轴去色 + `opacity .5` + `cursor: not-allowed`。

### 3.6 专属物理动效曲线

- 展开：先 140ms 宽度「弹开」（`back.out(2.2)`，机械仓门的弹射），再 240ms 高度垂落（`power3.out`），两者间隔 40ms；`bounceHeadroom: 4`。
- 收起：220ms `power2.in`（先加速后停，像按下停止键），零回弹。
- 磁吸：`MOTION_PROFILES.cassette = { damping: 24, omega: 7.4 }`（偏快偏弹）。
- 三段式：`cassette` 分支：expand 0.38s `back.out(1.4)`（`overshoot: true`）、pulse 0.26s `back.out(1.2)`、direct-jump 0.26s `back.out(1.15)`、collapse 0.22s `power2.in`。
- 旋转惯性：带轴停转时用 420ms `power3.out` 把角速度降到 0（只改 CSS 变量 `--reel-speed`，不逐帧写样式）。

### 3.7 SVG/GLSL 活性机关

- **走带（SVG）**：展开态底部一条 2px 磁带线，带上有一组 6px 间隔的短划（`stroke-dasharray: 6 6`），任务进行中持续向一个方向流动（`strokeDashoffset` 线性递减，速度与运行进度无关、由 working/question 态决定）；触发条件：runTask running 或 question 态；预算：仅在任务期运行 rAF，idle 立即停。
- **仓门反光（SVG 渐变）**：一条 14px 宽的斜向高光带从左到右扫过仓窗，触发条件为展开瞬间 + 每次状态切换，260ms `power2.out`，用 `linearGradient` 的 `gradientTransform` 平移（现有 `island-glass-rim` 渐变已用同一手法）。
- **不使用 GLSL**。

### 3.8 落地挂钩点

- 新增文件：`src/styles/cassette.css`（全站结构层）；`src/features/island/cassette-variants.css`（岛内样式）。
- `src/lib/themes.ts`：`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS`（「磁带随身听」）/ `THEME_META` / `DARK_THEMES`。
- `src-tauri/src/state.rs`：`THEME_CASSETTE` + `valid_theme()`；`config_format.rs` 测试数组追加。
- `src/features/island/notchPath.ts`：`NotchVariant`、`defaultStrokeInset`（0.6）、`computeNotchEarMetrics` 新增 `cassette` 分支（ear = 6（侧耳半径）、bot = 4）、`buildNotchPath` 新增 `buildCassetteContour`；`verify-notch-svg.mjs` 里归入 `hardVariants`（含 `A` 弧但不含 `C`）。
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant`、`contours` 的 `cassette` 分支、模板加 `<path class="cas-tape">` / `<path class="cas-glare">`、样式。
- `src/features/island/IslandEntry.vue`：`resolveVariant()`、`glassPalette`（回退 `amber` 或新增 `tangerine`）、`lineHeights`（8）、`compactHeights`（36）、`splitTopExpandedHeights`（48）、遥测宽度表（`[[204,182],[258,238],[312,290],[362,340]]`）、`wingCompensation.leftWingPx = 36`、`appendNotchRegions` 新增侧耳 `pushSafeRegion` + `bodyR = 4`、`queueGeometry` 的 `cardRadius = 4`、`cornerRadius` 的 cassette 分支（5）、模板微组件 `.cas-reel` / `.cas-counter`、`.island.variant-cassette` 预留 `padding-top: 3px`。
- 动效：`motions.ts`（`MOTION_MODES` 追加 `cassette`，`MOTION_TIMINGS` 380/220）、`motionPresets.ts`、`motionEnvelope.ts`、`physics.ts`（`MOTION_PROFILES.cassette`）。
- 实验台三张表 + 三份校验脚本同 1.8。

### 3.9 风险与难度评级

- **P0**：侧耳凸出顶边 3px，HRGN 不覆盖就会被裁掉（耳朵消失、且点击穿透）。必须在悬浮 / 贴顶 / split 三条路径都补区域，并目测三形态。
- **P1**：带轴旋转动画在收起态必须停（避免常驻合成层）；计数器翻动用 `steps()`，不要用补间以免数字糊。
- **P1**：split 形态下卡片顶部不能带侧耳（会顶进 8px 缝隙），侧耳只画在母舰顶栏。
- **P2**：橙色强调与 mecha 的琥珀色相近，靠剪影（侧耳 + 梯形凸台）与青灰仓窗区分；实现时不要复用 mecha 的斜纹元素。
- 难度：中高（唯一需要扩 HRGN 的主题）。

---

## 4. 竹简 bamboo

### 4.1 名称与一句话性格

- 标识：`bamboo`（标签「竹简」），变体 `bamboo`。
- 性格：一卷用麻绳编起来的竹简——横向的竹节、纵向的编绳，翻页像展开下一枚简片；安静、克制，但每个状态都落在「哪一枚简上」。

### 4.2 配色与字体取向

- 底：墨绿黑 `#10140f`（页面 `#0b0e0a`，卡片 `#171c14`，凹槽 `#080a07`）。
- 竹：竹青 `#b8c47a`（正文 `#e9eccf`，次级 `#bcc39a`，三级 `#8a9070`）；竹节深线 `#5d6b3a`。
- 强调：朱砂 `#c8452f`（hover `#dd5a42`，weak `rgba(200,69,47,.16)`，accent-text `#fff6ee`）——与 letterpress 的朱砂同色系，但本套只在编绳与印章上出现，面积 <8%。
- 语义：danger `#e06a55`、warning `#d9a441`、success `#7fb37a`。
- 字体：正文 `'Kaiti SC','STKaiti','KaiTi','楷体','Songti SC','SimSun',serif`（楷体优先，回退宋体）；数字 `--font-mono`。
- 圆角：`--r-bar: 0px; --r-card: 2px; --r-tile: 2px; --r-chip: 2px; --r-pop: 2px`（全站最「直」的一套）；`--dur-fast: 130ms; --dur: 200ms`。
- 深度策略：只用「竹片缝」——1px 深线 + 相邻 1px 亮线，不用阴影。

### 4.3 外框几何剪影

- **剪影**：**横向竹简卷**——上下两条边是平直的竹片（各 3px 厚），左右两端是**半圆卷轴**（半径 = 高/2，形成「卷」的圆头，收起态半径 17px）；竹片之间在宽度方向上每 26px 有一道 1px 的竖向竹缝（仅视觉，SVG 内画线）。展开态卷轴半径随高度增长到 22px 后封顶（避免大面板变成椭圆）。
- **尺寸变化**：收起 34px（`compactHeights.bamboo = 34`），展开基础 48 + 内容；细线态 6px（`lineHeights.bamboo = 6`）退化为一条 2px 竹片 + 中点一个 4px 绳结。
- **生成方式**：`notchPath.ts` 新增 `buildBambooContour(w, h, anchor, line)`：`M 0 r A r r 0 0 0 0 h-r`（左卷轴）→ 底边直线 → 右卷轴 `A` → 顶边直线；贴顶形态下顶边改为贴屏直线、无卷轴（卷轴只存在于左右两端且贴屏侧为 0），左右两端变成 2px 的「简端」斜切。全部为 `A` / `H` / `V` 指令，无 `C`。
- **对 HRGN 的影响**：卷轴圆头的外包矩形就是整个 panel，`borderTopLeftRadius` 在悬浮态取 `h/2` 会让 `queueGeometry` 的 floating 分支用单圆角覆盖左右两端（上下仍为直角，但 CSS 圆角是四边同圆角）——**不要**用 border-radius 实现卷轴，HRGN 保持 `radius: 3` 的外包矩形（卷轴两端 3px 的月牙区仍属命中区，不裁内容），剪影完全由 SVG 画。贴顶态 `bodyR = 2`。

### 4.4 专属遥测/状态微组件

- 左翼：`bm-slip`「简签」——一枚 8×14px 的竖长竹片，底部 2px 朱砂「绳结」；位置随当前页码（`page`）在 4 个槽位间移动（`transform: translateX` 步进，180ms `power2.inOut`）。
- 右翼：`bm-knot`「编绳」——两个 5px 的交叉绳结（`×` 形，1.5px 描边，朱砂色）；有徽标时隐藏。
- 遥测联动：遥测读数用 `.style-text`，前缀 `.tel-pre` 改为「竹青」，数值 `.tel-val` 改为 `#e9eccf`；level-hot 时简签的绳结由朱砂变 `#e06a55` 并加粗到 3px。

### 4.5 开关控件解剖结构

- 轨道：一段 40×20 的「竹片槽」——左右两端半圆（`border-radius: 10px`），槽面有 3 道 1px 竖向竹缝（`repeating-linear-gradient(90deg, …)`，间距 10px）。
- 滑块：一枚 16×16 的「简片」——竹青实心，右侧 1px 深线（像简的侧边），`border-radius: 0`。
- 指示件：开启时槽内底部出现一条 2px 朱砂编绳（`::after` 伪元素，`transform: scaleX` 由 0 到 1），简片停在右端；关闭时编绳不可见。
- 按压：`switchPressScale = { scaleX: 1.04, scaleY: 0.94 }`，回弹 140ms `power2.out`。
- 焦点：`inset 0 0 0 2px var(--accent)`；禁用：`opacity .5` + 编绳不出现 + `cursor: not-allowed`。
- 注意：`.settings-ui .switch` 的圆角被设为 10px，而 `.motion-switch` 设为 2px，两者可以不同（现有 midnight 就是这样）。

### 4.6 专属物理动效曲线

- 展开：宽度与高度同步 300ms `power2.inOut`（先慢后快再慢，像展开简册），无过冲；`bounceHeadroom: 0`。
- 收起：240ms `power3.out`，零回弹。
- 磁吸：`MOTION_PROFILES.bamboo = { damping: 36, omega: 4.6 }`（最「稳」的一套，几乎不跟随）。
- 三段式：`bamboo` 分支：expand 0.3s `power2.inOut`（`overshoot: false`）、pulse 0.24s `power2.out`、direct-jump 0.24s `power2.inOut`、collapse 0.24s `power3.out`。
- 简签移动：180ms `power2.inOut`，步进无回弹。

### 4.7 SVG/GLSL 活性机关

- **竹缝扫光（SVG）**：展开瞬间，一道 1px 的亮线从左到右依次点亮各条竹缝（`stroke-dasharray` 逐条延迟 24ms，共 ≤14 条，280ms 内完成），只在展开瞬间运行一次。
- **晨雾（GLSL，可选，P2）**：一个覆盖全岛的极淡噪声层（`fbm` 3 个 octave，alpha ≤ .06，缓慢横向漂移），只在展开态且非减弱动效时运行；分辨率上限 1× DPR、帧率锁 30fps；**默认关闭**，先用 CSS 静态渐变占位（`linear-gradient(180deg, rgba(184,196,122,.05), transparent 40%)`），确认剪影与控件都稳定后再评估是否加 GLSL。
- 性能预算：GLSL 版本每帧 ≤ 0.3ms（岛面积 ≤ 528×400），稳态停帧。

### 4.8 落地挂钩点

- 新增文件：`src/styles/bamboo.css`（全站结构层）；`src/features/island/bamboo-variants.css`（岛内样式）；如启用晨雾，另加 `src/features/island/motion/BambooMist.vue` + `src/features/island/motion/bambooMistShader.ts`（纯逻辑与 GLSL 分离，便于离线校验，参照 `liquidGlassShader.ts` 的结构）。
- `src/lib/themes.ts`：`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS`（「竹简」）/ `THEME_META` / `DARK_THEMES`。
- `src-tauri/src/state.rs`：`THEME_BAMBOO` + `valid_theme()`；`config_format.rs` 测试数组追加。
- `src/features/island/notchPath.ts`：`NotchVariant`、`defaultStrokeInset`（0.5）、`computeNotchEarMetrics` 新增 `bamboo` 分支（ear = 0（无耳翼）、bot = 2）、`buildNotchPath` 新增 `buildBambooContour`；`verify-notch-svg.mjs` 归入 `hardVariants`。
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant`、`contours` 的 `bamboo` 分支（返回 `facePath` + `extra`（竹缝路径））、模板加 `<path class="bm-seams">`、样式。
- `src/features/island/IslandEntry.vue`：`resolveVariant()`、`glassPalette`（回退 `lime`）、`lineHeights`（6）、`compactHeights`（34）、`splitTopExpandedHeights`（44）、遥测宽度表（`[[190,168],[240,220],[292,270],[344,322]]`）、`wingCompensation.leftWingPx = 36`、`appendNotchRegions` 的 `bodyR = 2`、`queueGeometry` 的 `cardRadius = 2`、`cornerRadius` 的 bamboo 分支（3）、模板微组件 `.bm-slip` / `.bm-knot`。
- 动效：`motions.ts`（`MOTION_MODES` 追加 `bamboo`，`MOTION_TIMINGS` 300/240）、`motionPresets.ts`、`motionEnvelope.ts`、`physics.ts`（`MOTION_PROFILES.bamboo`）。
- 实验台三张表 + 三份校验脚本同 1.8。

### 4.9 风险与难度评级

- **P1**：悬浮态卷轴圆头与 HRGN 单圆角不一致——必须确认 HRGN 用 `radius: 3` 的外包矩形（不裁任何内容），不能用 `border-radius: h/2` 去「贴合」，否则上下直边会被裁。
- **P1**：楷体在部分 Windows 机器上缺失（回退宋体），徽标字号 10–11px 时可读性下降；徽标一律 `--font-mono`，正文才用楷体。
- **P2**：竹青 + 墨绿与 pixel 的暗绿液晶内屏在配色上接近，靠剪影（半圆卷轴 + 竖缝）与楷体区分；不要引入像素阶梯元素。
- **P2**：晨雾 GLSL 属可选项，默认不做，避免与液态玻璃争 GPU。
- 难度：低到中（轮廓最简单，动效最保守）。

---

## 5. 疾速赛车 racing

### 5.1 名称与一句话性格

- 标识：`racing`（标签「疾速赛车」），变体 `racing`。
- 性格：一条贴在屏幕顶上的赛道护栏——倾斜的进气口、贯穿的拉花、永远在倒计时的起跑灯；反馈快、方向感强，展开是「冲刺」，收起是「刹车」。

### 5.2 配色与字体取向

- 底：碳纤维黑 `#0c0d10`（页面 `#08090b`，卡片 `#15171c`，凹槽 `#060709`）。
- 强调：起跑灯红 `#ff2a2a`（hover `#ff4d4d`，weak `rgba(255,42,42,.16)`，accent-text `#fff5f5`）。
- 辅色：赛道白 `#f5f7fa`（拉花与刻度，占比 ≤15%）、计时黄 `#ffd60a`（只用于计时器与警告）。
- 文字：`#f5f7fa`，次级 `#c5cad3`，三级 `#8e95a1`。
- 语义：danger `#ff5a5a`、warning `#ffd60a`、success `#3ddc84`。
- 字体：正文 `'Segoe UI Variable Text','Segoe UI','PingFang SC','Microsoft YaHei UI',sans-serif`，标题与标签统一 `font-style: italic; font-weight: 800; letter-spacing: .02em`（速度感）；数字 `--font-mono` + `tabular-nums`。
- 圆角：`--r-bar: 2px; --r-card: 3px; --r-tile: 3px; --r-chip: 2px; --r-pop: 3px`；`--dur-fast: 80ms; --dur: 130ms`（全站最快）。
- 深度策略：只用「切面」——1px 亮边 + 斜向渐变，不用阴影。

### 5.3 外框几何剪影

- **剪影**：**前倾平行四边形**——左端是垂直切口，右端是向右倾斜的「进气口」斜边（倾角 62°，收起态水平投影 14px，展开态 22px），顶边与底边平直；底边靠左有一段 4px 高的**下护板**（前唇），与进气口之间用 4px 斜切过渡。整体读作「向右冲刺」。这是现有 7 套里唯一左右不对称的轮廓。
- **尺寸变化**：收起 34px（`compactHeights.racing = 34`），展开基础 48 + 内容；细线态 6px（`lineHeights.racing = 6`）退化为一条 2px 白色拉花线，右端带 6px 斜切。
- **生成方式**：`notchPath.ts` 新增 `buildRacingContour(w, h, anchor, expandRatio, line)`，全直线（`M/L/H/V`），斜边与护板高度随 `expandRatio` 线性插值。贴顶形态：顶边贴屏为直线，左端仍垂直、右端斜边保留；靠右停靠时斜边改到左端并镜像（`anchor === 'right'` 时翻转为左倾），保证「斜边永远朝向屏幕内侧」。
- **对 HRGN 的影响**：斜边只向内收，不向外凸，因此外包矩形完整覆盖轮廓，`appendNotchRegions` 的 `bodyR = 2`、贴屏侧 strip 逻辑不变。悬浮态 `borderTopLeftRadius` 保持 2px，剪影由 SVG 承担，右侧被斜边切掉的三角区（约 14×34 的 1/3）仍属命中区——**不要**为贴合斜边而缩小 HRGN，否则会裁掉右侧徽标。

### 5.4 专属遥测/状态微组件

- 左翼：`rc-lights` 起跑灯——5 个 5px 方点横排（熄灭为 `#2a2d34`），状态映射：idle 全灭；telemetry 亮 1 盏；working 依次点亮到 3 盏（步进 120ms）；question 亮黄灯并闪烁（1Hz，CSS `steps(2)`）；pulse 5 盏全亮后 300ms 全灭。纯 CSS 类名切换，稳态零动画。
- 右翼：`rc-lap` 计时器——`0:00.0` 格式的等宽斜体数字（`--font-mono` + italic），显示当前任务已运行秒数（`runTask` 存在时）或遥测段数；数值每秒更新一次（`setInterval` 1s，仅 working 态挂载）。
- 遥测联动：遥测读数的 `.tel-bar-fill` 用红→白斜纹（`repeating-linear-gradient(-62deg, #ff2a2a 0 4px, #f5f7fa 4px 8px)`）；level-hot 时计时器变黄并加粗。

### 5.5 开关控件解剖结构

- 轨道：一个 40×20 的**平行四边形**槽（`transform: skewX(-28deg)`，内部文字/子元素反向 `skewX(28deg)` 保持内容正向），`#060709` 底 + 1px 赛道白描边。
- 滑块：一块 14×16 的「换挡拨片」——红色实心 + 右侧 2px 白色竖条，`border-radius: 0`；滑动时伴随 `skewX` 反向补偿，保持与轨道平行。
- 指示件：开启时槽内出现 3 道斜向白色拉花（`repeating-linear-gradient(-62deg, …)`，透明度 .35），拨片停在右端；关闭时拉花不可见。
- 按压：`switchPressScale = { scaleX: 1.16, scaleY: 0.86 }`（加速拉伸），回弹 70ms `power4.out`。
- 焦点：`inset 0 0 0 2px #ffd60a`（黄色，与红色强调区分）；禁用：`opacity .45` + `cursor: not-allowed`。
- 实现注意：`skewX` 会让元素超出 38×22 的原始盒（水平约 +5px），需把 `.motion-switch` 的左右 margin 设为 `-5px` 或给父容器留出余量，避免在 `.switch-row` 里挤动相邻文字；`MotionSwitch.vue` 的 Flip 补间对 transform 生效，需在补间期间保持 skew（把 skew 放在外层 wrapper，Flip 只作用于 `.switch-knob`）。

### 5.6 专属物理动效曲线

- 展开：宽度 180ms `expo.out`（瞬间冲出），高度 220ms `power4.out`，高度延后 30ms；`bounceHeadroom: 0`。
- 收起：160ms `power3.in`（急刹），零回弹。
- 磁吸：`MOTION_PROFILES.racing = { damping: 34, omega: 9 }`（高刚度，跟手但立刻停住）。
- 三段式：`racing` 分支：expand 0.2s `expo.out`（`overshoot: false`）、pulse 0.18s `expo.out`、direct-jump 0.18s `expo.out`、collapse 0.16s `power3.in`。
- 起跑灯序列：步进 `steps(1)`，每步 120ms，全序列 ≤ 600ms。

### 5.7 SVG/GLSL 活性机关

- **拉花流光（SVG）**：一条 3px 的白色斜纹带沿顶边从左向右高速掠过（`strokeDashoffset` 420px → 0，260ms `power3.out`），触发条件为展开瞬间与每次状态切换；低画质（`quality === 'low'`）时降为 2 次。
- **速度线（SVG）**：展开态左右两侧各 3 条 1px 水平短线，长度随 `expandRatio` 增长（收起 0 → 展开 18px），静止不动，只在几何变化时重算路径（由 `contours` computed 承担，零额外开销）。
- **尾焰（GLSL，可选，P2）**：右端斜边外侧 24px 内的一条热浪扭曲（domain warp，2 个 octave），只在展开瞬间 260ms 内运行；默认关闭，用 CSS 渐变占位（`linear-gradient(-62deg, rgba(255,42,42,.28), transparent 60%)`）。
- 性能预算：SVG 机关只在运动期（≤ 300ms）运行；GLSL 可选项每帧 ≤ 0.2ms，稳态停帧。

### 5.8 落地挂钩点

- 新增文件：`src/styles/racing.css`（全站结构层）；`src/features/island/racing-variants.css`（岛内样式）；如启用尾焰，另加 `src/features/island/motion/RacingHeat.vue` + `racingHeatShader.ts`。
- `src/lib/themes.ts`：`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS`（「疾速赛车」）/ `THEME_META` / `DARK_THEMES`。
- `src-tauri/src/state.rs`：`THEME_RACING` + `valid_theme()`；`config_format.rs` 测试数组追加。
- `src/features/island/notchPath.ts`：`NotchVariant`、`defaultStrokeInset`（0.5）、`computeNotchEarMetrics` 新增 `racing` 分支（ear = 0、bot = 2）、`buildNotchPath` 新增 `buildRacingContour`（含 anchor 镜像）；`verify-notch-svg.mjs` 归入 `hardVariants`。
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant`、`contours` 的 `racing` 分支（返回 `facePath`、`extra`（速度线）、`ruler`（拉花））、模板加 `<path class="rc-stripe">` / `<path class="rc-speedlines">`、样式。
- `src/features/island/IslandEntry.vue`：`resolveVariant()`、`glassPalette`（回退 `neon` 或新增 `crimson`）、`lineHeights`（6）、`compactHeights`（34）、`splitTopExpandedHeights`（48）、遥测宽度表（`[[196,174],[248,228],[300,280],[350,328]]`）、`wingCompensation.leftWingPx = 42`、`appendNotchRegions` 的 `bodyR = 2`、`queueGeometry` 的 `cardRadius = 2`、`cornerRadius` 的 racing 分支（2）、模板微组件 `.rc-lights` / `.rc-lap`、`.island.variant-racing` 的右侧内边距补偿（`--wing-pad-right` 额外 +10px，避免徽标压到斜边）。
- 动效：`motions.ts`（`MOTION_MODES` 追加 `racing`，`MOTION_TIMINGS` 220/160）、`motionPresets.ts`、`motionEnvelope.ts`、`physics.ts`（`MOTION_PROFILES.racing`）。
- 实验台三张表 + 三份校验脚本同 1.8。

### 5.9 风险与难度评级

- **P1**：右侧斜边切掉的三角区仍属 HRGN 命中区，徽标与计时器必须留出 `≥10px` 的右侧安全内边距，否则会被视觉裁切（不是被 HRGN 裁）。
- **P1**：`skewX` 开关轨道在 `.switch-row` 中会横向溢出约 5px，需目测设置页每一处开关行；`MotionSwitch.vue` 的 Flip 补间与 skew 的叠加顺序要在实现时验证。
- **P1**：红色强调与 neon 的品红 / mecha 的琥珀需区分：本套用纯红 `#ff2a2a` + 赛道白 + 计时黄，不使用辉光（`box-shadow` 模糊为 0）。
- **P2**：起跑灯闪烁用 CSS `steps(2)`，在减弱动效下必须停在常亮态（`.is-reduced` 时不做闪烁）。
- **P2**：计时器 `setInterval` 只在 working 态挂载，组件卸载时清理。
- 难度：中（斜边轮廓简单，开关 skew 与徽标安全区是主要工作量）。

---

## 6. 待确认

以下几处实现前需要一次实测确认，不影响本方案的选型：

1. **共享 `MotionMode` 表**：每套主题都新增一个 `MotionMode`（`letterpress` / `clay` / `cassette` / `bamboo` / `racing`），设置页「动态节奏」会从 5 项变 10 项。`SegmentedControl` 在 `.settings-ui` 里的宽度是否够用未实测；若不够，备选方案是 5 套共用一个 `MOTION_PROFILES` 之外的主题级覆盖（`MOTION_PRESETS` 按 `ThemeMode` 再查一次），不改 `MotionMode` 联合类型——这个备选已在第 7 节拍板为「按主题覆盖，不扩 MotionMode」。
2. **`clay` 名称复用**：历史 `normalizeThemeMode('clay') → 'light'` 的旧配置降级需要移除。旧备份里若存有 `clay`，恢复后会落到新主题而不是浅色——这是期望行为，但属于行为变更，需在发布说明里写一句。
3. **cassette 侧耳的 HRGN 补区**：三种形态（floating / notch / split）各自的补区矩形尚未在真机验证，建议实现时先写 `verify-notch-svg.mjs` 的断言（耳朵包络 ⊆ regions 并集）再写样式。
4. **楷体可用性**：`Kaiti SC` / `STKaiti` / `KaiTi` 在目标机器上的存在性未确认；缺失时回退宋体，徽标仍用等宽字体。
5. **`GlassLight` 调色板**：5 套新主题暂定复用现有 `amber` / `cool` / `lime` / `neon` 调色（`paletteMap` 无需扩），若视觉上与主题色差过大，再在 `GlassLight.vue` 的 `paletteMap` 里各加一条。

---

## 7. 已自行拍板的选择与理由

1. **5 套全部归入「特色与材质主题」行、均为深色、均非材质主题**。`THEME_META` 里 `row: 'style'`、`category: 'style'`、`isMaterial: false`；`DARK_THEMES` 全加。理由：与现有 6 套特色主题一致，不动基础深浅色行，也不新增第二个材质徽标。
2. **动效按主题覆盖，不扩展 `MotionMode`**。`MotionMode` 保持 5 项；5 套主题各自的展开 / 收起 / 弹簧参数放在一张新的 `THEME_MOTION_OVERRIDES: Partial<Record<ThemeMode, …>>`（新文件 `src/lib/themeMotion.ts`），由 `activeMotionPreset` / `resolveThreeStageSpring` / `MOTION_PROFILES` 在查到 `motionMode` 之后再按 `state.settings.theme` 覆盖。理由：设置页「动态节奏」不膨胀，主题切换就能得到专属曲线，且 5 套可并行改同一个新文件而不碰 `motions.ts`。各主题第 x.6 节给出的参数即为该表的条目。
3. **不用 GLSL 做主机关**。5 套的主活性机关全部是 SVG/CSS（撕边、凹陷、走带、竹缝扫光、拉花），GLSL 只在 bamboo（晨雾）与 racing（尾焰）里作为默认关闭的可选项。理由：液态玻璃已占用一个 WebGL 上下文，同屏多画布在 WebView2 下有上下文丢失风险；SVG 机关在静默态零开销，也更容易通过 `verify-*.mjs` 离线校验。
4. **异形剪影一律由 SVG 承担，HRGN 保持外包矩形**。除 cassette 的侧耳需要额外补一块命中区外，其余 4 套都要求 HRGN ≥ 可见轮廓（多出的透明命中区 ≤ 22×34px）。理由：这是「不裁耳朵、不裁底、不裁多徽标」最稳的做法，避免为贴合轮廓而缩小区域。
5. **反馈不弹 Toast**。5 套的状态反馈全部落在胶囊微组件（方印 / 釉珠 / 带轴 / 简签 / 起跑灯）与 `InlineToastBar`；不新建窗口、不新增通知层。
6. **CSS 一律增量**。新主题样式只写 `:root[data-theme='x'] …` 与 `.variant-x …`，不改任何现有主题规则；`:hover` / `:focus-visible` / `:disabled` / `[aria-pressed]` / `.is-active` 都有对应样式，clip-path 场景用 inset box-shadow 代替 outline（沿用 mecha 的做法）。
7. **实验台三张表各加一条最小可用配色**，不做新的 3D 材质模型；`themeMaterials` 用一个径向渐变 + 一句描述，与现有 9 条格式一致。
8. **不引入任何新依赖**。轮廓生成、伪随机撕边、弹簧参数全部是现有 TypeScript / GSAP / CSS 能力范围内的实现。

---

## 8. 建议实现顺序与并行拆分

### 8.1 第 0 步（串行，1 人，~30 分钟）：注册表与共享底座

一次性把 5 个主题登记进所有「必须串行改」的位置，避免并行时互相冲突：

- `src/lib/themes.ts`（`THEME_MODES` / `STYLE_THEME_MODES` / `THEME_LABELS` / `THEME_META` / `DARK_THEMES` / `normalizeThemeMode` 去 `clay`）
- `src-tauri/src/state.rs`（5 个常量 + `valid_theme` + `normalize_theme` 去 `clay`）、`src-tauri/src/config_format.rs` 测试数组
- `src/features/island/notchPath.ts`：`NotchVariant` 联合类型扩 5 项 + `defaultStrokeInset` 的 5 个分支
- `src/features/island/motion/LiquidSkin.vue`：`IslandVariant` 联合类型扩 5 项
- `src/features/island/IslandEntry.vue`：`resolveVariant()` 5 行 + `lineHeights` / `compactHeights` / `splitTopExpandedHeights` / 遥测宽度表 / `wingCompensation` / `cornerRadius` / `bodyR` / `cardRadius` 的 5 组数值（此时全部指向 `standard` 的轮廓，主题尚未有独立剪影）
- `src/lib/themeMotion.ts`（新文件，空表骨架）+ 三处读取点
- `src/styles/global.ts`：引入 5 个新 CSS 文件（文件此时为空）
- 三份校验脚本的断言
- 跑 `npm run test:unit` + `npm run typecheck` 确认基线绿

### 8.2 第 1 步（并行，5 人或 5 条独立任务）：每套主题各自的文件

每套只碰自己的 3–4 个文件，互不重叠：

| 主题 | 独占文件 |
|---|---|
| letterpress | `src/styles/letterpress.css`、`src/features/island/letterpress-variants.css`、`notchPath.ts` 的 `buildDeckleEdge` + `buildNotchPath` 的 letterpress 分支、`LiquidSkin.vue` 的 letterpress 分支与样式、`IslandEntry.vue` 的 `.lp-stamp` / `.lp-proof` 模板与样式 |
| clay | `src/styles/clay.css`、`src/features/island/clay-variants.css`、`notchPath.ts` 的 `buildClayContour` + clay 分支、`LiquidSkin.vue` 的 clay 分支、`IslandEntry.vue` 的 `.clay-bead` / `.clay-thumb` |
| cassette | `src/styles/cassette.css`、`src/features/island/cassette-variants.css`、`notchPath.ts` 的 `buildCassetteContour` + cassette 分支、`LiquidSkin.vue` 的 cassette 分支、`IslandEntry.vue` 的 `.cas-reel` / `.cas-counter` + `appendNotchRegions` / `queueGeometry` 的侧耳补区 |
| bamboo | `src/styles/bamboo.css`、`src/features/island/bamboo-variants.css`、`notchPath.ts` 的 `buildBambooContour` + bamboo 分支、`LiquidSkin.vue` 的 bamboo 分支、`IslandEntry.vue` 的 `.bm-slip` / `.bm-knot` |
| racing | `src/styles/racing.css`、`src/features/island/racing-variants.css`、`notchPath.ts` 的 `buildRacingContour` + racing 分支、`LiquidSkin.vue` 的 racing 分支、`IslandEntry.vue` 的 `.rc-lights` / `.rc-lap` + `--wing-pad-right` 补偿 |

共享文件的冲突点只有三处，各自的分支都写在**独立的 `if (variant === 'x')` 块**里，合并时按块解决即可：`notchPath.ts`、`LiquidSkin.vue`、`IslandEntry.vue`。`src/lib/themeMotion.ts` 按主题各写一个键，天然不冲突。

### 8.3 第 2 步（串行，1 人）：实验台与预览

`InteractiveSettingsLab.vue` 的 `themeMaterials`、`reactive3d.ts` 的 `THEME_PALETTES`、`liquidShader.ts` 的 `MATERIALS` 各补 5 条；`IslandInstrumentBench.vue` 的 `variant` computed 加 5 个 case；`BrowserPreview.vue` 无需改动（读 `STYLE_THEME_MODES`）。这 4 个文件只有 3 处在并行阶段被读过、没有被改，可放在最后统一补。

### 8.4 第 3 步（并行，按主题自检）：真机验收

每套主题各过一遍：三形态（floating / notch / split）× 三锚点（左 / 中 / 右）× 收起 / 展开 / 细线 × 有无徽标 / Orca 环；确认耳朵、底部、多徽标都不被裁；hover / focus / disabled / pressed 都有可见差异；静默态无 rAF（任务管理器看 GPU 占用回落到 0）。cassette 与 clay 额外检查 split 形态的 8px 缝隙。

### 8.5 风险最高的两套先行

若人手有限，优先做 **cassette**（唯一需要扩 HRGN，验证「不裁耳朵」的红线）与 **clay**（唯一有名称迁移的 P0 风险）；两者通过后其余三套是纯增量。bamboo 最简单，可作为第一个完成的样板来验证第 0 步的底座是否正确。






