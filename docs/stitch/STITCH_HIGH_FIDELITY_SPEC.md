# DesktopHub Lite — Google Stitch 高保真 UI 设计规范与提示词手册（v2）

> **用途**：可直接上传或粘贴至 [Google Stitch](https://stitch.google.com/)，用于生成与当前最新代码结构 100% 对齐的高保真桌面端 UI 视觉稿（Graphite Dark 极简石墨单暗黑主题）。
> **同步基线**：已同步最新一轮布局与交互改造——单暗黑极简石墨体系、语义微色点缀、应用启动器高密度网格、剪贴板顶部单行分段切换与直点复制、音频调音台移除预设栏、FlClash 分流 36px 紧凑条与双行防折行流量汇总栏。

---

## 1. 产品定位与固定容器几何（Hard Constraints）

- **产品形态**：DesktopHub Lite — Windows 11 桌面顶部居中悬浮的「灵动岛」效率工具（Tauri + React 19 + Tailwind CSS v3），**不是**全屏 Web 应用、仪表盘或浏览器网页。
- **固定画布与外壳尺寸**：
  - **展开态主容器**：固定 **`528px × 396px`**，居中悬浮于柔和暗色模糊桌面壁纸之上。
  - **外壳圆角**：`20px`（`--r-pop` / `--glass-radius-panel`）。
  - **内边距**：外框内距 `12px`（左右）/ `10px`（上下），顶部导航栏高度 `34px`，内容区净高约 `342px–356px`。
- **绝对零滚动条铁律（Zero-Scrollbar Policy）**：
  - `528 × 396px` 容器内**任何区域均不得出现可见的纵向或横向滚动条**。
  - 所有多条目列表/网格均采用**滚轮静默翻页 + 底部 `18px` 极简圆点分页条（`PagedStrip`）**，页面底部严禁裁切半截卡片。
- **零重模糊 / 零霓虹光晕**：
  - 已全面移除旧版 WebGL2 液态玻璃与浅色主题；采用**纯色哑光阳极氧化石墨层级 + 1px 顶部微高光 + 极细描边**，干净克制、锐利高对比。

---

## 2. 极简石墨设计令牌（Graphite Dark Design Tokens）

### 2.1 表面层级阶梯（Surface Elevation Ladder）

| 层级角色 | Hex / RGBA | 边框 / 顶部高光 / 阴影 | 使用场景 |
| :--- | :--- | :--- | :--- |
| **底层画布（Page）** | `#131316` | — | 背景参考底色 |
| **内凹槽位（Recessed Well）** | `#141418` | `inset 0 1px 2.5px rgba(0,0,0,0.38)`, `inset 0 -1px 0 rgba(255,255,255,0.045)` | 搜索输入框、分段控件底槽 |
| **灵动岛外壳（Outer Shell）** | `#19191d` + 顶部径向微光 `radial-gradient(85% 60% at 50% 0%, rgba(255,255,255,0.055), transparent)` | 边框 `rgba(255,255,255,0.085)`；外阴影 `0 20px 48px rgba(0,0,0,0.54), 0 4px 16px rgba(0,0,0,0.36)`；顶边高光 `inset 0 1px 0 rgba(255,255,255,0.09)` | `528×396` 展开态主壳、收起态胶囊 |
| **卡片表面（Card Surface）** | `#212126` | 边框 `rgba(255,255,255,0.065)`；顶边高光 `inset 0 1px 0 rgba(255,255,255,0.045)` | 列表条、应用磁贴、音频通道、规则条、流量卡 |
| **交互胶囊（Chip / Button）** | `#27272d` | 边框 `rgba(255,255,255,0.065)` | 次按钮、分段槽容器、下拉框、徽章 |
| **悬停态（Hover）** | `#2f2f36`（卡片/胶囊） / `#2b2b32`（通用） | `inset 0 1px 0 rgba(255,255,255,0.08)` | 暗黑态悬停反馈（**严禁**泛白或浅灰闪烁） |
| **选中态（Selected）** | `#34343c` | 边框 `rgba(255,255,255,0.12)`；顶边高光 `inset 0 1px 0 rgba(255,255,255,0.16)` | 激活 Tab、激活分段滑块、选中卡片 |

### 2.2 文字与主强调色（Typography Ink & Accent）

| 角色 | 值 | 说明 |
| :--- | :--- | :--- |
| **主文字（Primary Ink）** | `#ededf0` | 标题、规则名、文件名、当前激活项 |
| **次文字（Secondary Ink）** | `#b4b4bf` | 副标题、未激活标签、次要操作文案 |
| **弱文字（Tertiary Ink）** | `#8e8e9a` | 时间戳、流量明细、占位符、统计计数 |
| **主强调色（Frosted Silver）** | `#d4d4d8`（Hover `#e4e4e7`，按钮字色 `#141417`） | 主要 CTA 按钮（如「新建」「复制原文」「导入」） |
| **聚焦环（Focus Ring）** | `0 0 0 2px #131316, 0 0 0 3.5px rgba(228,228,231,0.38)` | 仅键盘聚焦可见，鼠标点击不显示刺眼白框 |

### 2.3 语义微色令牌（Semantic Micro-Tints）

> **克制原则**：色相仅用于状态圆点、微标签底色（`14%` 透明）与细边（`32%` 透明）、音量条填充及实时电平柱，**不铺满整张卡片**。

| 语义色 | 前景色 | 弱底色（14%） | 细边色（32%） | 典型用途 |
| :--- | :--- | :--- | :--- | :--- |
| **Sky（天蓝）** | `#38bdf8` | `rgba(56,189,248,0.14)` | `rgba(56,189,248,0.32)` | 音量条填充 `--volume-fill`、默认音频输出图标、分页激活胶囊、后缀/代理标签 |
| **Emerald（翠绿）** | `#34d399` | `rgba(52,211,153,0.14)` | `rgba(52,211,153,0.32)` | 运行中/录制中状态点、直连（DIRECT）、音频电平柱、成功提示 |
| **Teal（青绿）** | `#2dd4bf` | `rgba(45,212,191,0.14)` | `rgba(45,212,191,0.32)` | 音频电平柱中段、进程规则标签 |
| **Violet（淡紫）** | `#a78bfa` | `rgba(167,139,250,0.14)` | `rgba(167,139,250,0.32)` | 精确匹配标签、AI/节点组标签 |
| **Amber（琥珀）** | `#fbbf24` | `rgba(251,191,36,0.14)` | `rgba(251,191,36,0.32)` | 暂停记录提示、警告状态、收藏星标 |
| **Coral / Danger（珊瑚红）** | `#fb7185` / `#f87171` | `rgba(248,113,113,0.14)` | `rgba(251,113,133,0.32)` | 拒绝（REJECT）、终止进程、删除确认 |

### 2.4 字体、字号与圆角体系

- **中文/UI 字体**：`'Noto Sans SC', 'Segoe UI Variable Text', 'Microsoft YaHei UI', system-ui, sans-serif`
- **等宽数据字体**：`'Cascadia Mono', 'Consolas', ui-monospace, monospace` + `font-variant-numeric: tabular-nums`（用于端口、流量字节、时间、百分比、计数、页码）
- **紧凑桌面字阶**：
  - 面板标题：`13px` Semibold (`600`)
  - 列表主文案 / 文件名：`12px–12.5px` Medium (`500`)
  - 工具栏按钮 / 分段标签 / 副文案：`11px–11.5px` Medium (`500`)
  - 微徽章（`精确` / `后缀` / `进程` / `PDF` / `500`）：`10px–10.5px` Mono Semibold
- **圆角阶梯**：外壳 `20px` · 卡片 `12px` · 磁贴/输入框/单行条 `10px` · 小按钮/内嵌胶囊 `6px–8px` · 计数/状态丸 `999px`

---

## 3. 共享组件语法（Shared Chrome & Component Patterns）

1. **顶部 8 标签导航栏（`34px` 高）**：
   - 水平排列 8 个紧凑标签：`应用` · `剪贴板` · `翻译` · `中转` · `音频` · `控制台` · `分流` · `便签` + 右侧紧凑信号/功能图标（OCR、置顶、设置齿轮）。
   - 当前激活标签使用 `#34343c` 胶囊底 + `rgba(255,255,255,0.16)` 顶部微高光，无下划线。
2. **顶部单行工具栏（Mode Segmented Control + Search）**：
   - 左侧为 `h-[30px]` 的 `#27272d` 胶囊分段槽（内部激活态 `#34343c`），右侧紧接 `flex-1` 内凹搜索框（`#141418`，`h-[30px]`）及主动作按钮，**绝不使用占满整高的左侧垂直栏**，最大化列表纵向与横向空间。
3. **36px 紧凑单行信息条（PortSentinel Strip）**：
   - 统一用于**端口哨兵**、**FlClash 域名规则 / 应用规则 / 流量统计**、**剪贴板精简行**。
   - 结构：`h-[36px]`、`#212126` 卡片、`rounded-[10px]`、左至右依次为 `[6px 状态圆点]` → `[微色类型徽章]` → `[主名称 truncate]` → `[右侧等宽元数据 + 20×20px 悬停微动作按钮]`。
4. **底部极简分页条（`PagedStrip`，`18px` 高）**：
   - 左侧弱色总数（如 `共 18 项`），居中极简圆点（激活页为 `14px × 4px` 天蓝 `#38bdf8` 胶囊，其余为暗色小点 + 左右微箭头），右侧等宽页码（如 `1 / 3`）。

---

## 4. Google Stitch 逐页高保真提示词（可直接复制使用）

> **Stitch 使用建议**：
> 1. 在 [stitch.google.com](https://stitch.google.com/) 新建 **Web / Desktop** 项目，先将本文档第 1–3 节（或整份 `.md`）作为项目上下文 / Design System 上传。
> 2. 每次生成单页时，粘贴下方对应页面的提示词；确保都在**同一个 Stitch 项目**内生成，以锁定跨页一致的质感与圆角。
> 3. 重点追求：**材质细腻度（阳极氧化暗石墨质感、1px 顶部微高光）**、**极高信息密度下的呼吸感**、**零滚动条与零文字折行/裁切**。

### 公共前缀（每次生成新页面时置于最前）

```text
Follow the DesktopHub Lite Graphite Dark Design System strictly:
- Canvas: Windows 11 floating top-center Dynamic Island utility popover, fixed 528x396px, 20px border-radius, centered over a softly blurred dark obsidian desktop wallpaper.
- Material: Anodized matte graphite dark surfaces ONLY (NO light glass, NO heavy blur, NO neon glow). Outer shell #19191d with subtle top radial sheen rgba(255,255,255,0.055) and 1px hairline border rgba(255,255,255,0.085); recessed wells #141418; cards #212126 with inset 0 1px 0 rgba(255,255,255,0.045); chips #27272d; hover #2f2f36; selected #34343c.
- Typography: Noto Sans SC / Segoe UI Variable Text + Cascadia Mono (tabular-nums). Primary #ededf0, secondary #b4b4bf, tertiary #8e8e9a. Restraint micro-tints (#38bdf8 sky, #34d399 emerald, #a78bfa violet, #fbbf24 amber, #f87171 coral) only on dots, 14%-fill badges, and sliders.
- Strict rule: ZERO scrollbars anywhere. Use a minimal 18px bottom pagination strip (PagedStrip with #38bdf8 active capsule dot and tabular page counter).
- Top chrome (34px): 8 compact tabs [应用, 剪贴板, 翻译, 中转, 音频, 控制台, 分流, 便签] + subtle right utility icons (pin, settings gear).
```

---

### S00：收起态灵动岛胶囊（Collapsed Capsule）

```text
Design the collapsed Dynamic Island capsule pill of DesktopHub Lite floating at top-center of a dark Windows 11 desktop wallpaper (approx 248x34px, full pill radius 17px, #19191d anodized matte graphite shell with crisp 1px rgba(255,255,255,0.09) rim and subtle top specular highlight).
Inside the capsule from left to right:
1. Subtle emerald status dot + compact app/system status indicator.
2. Center clean monospace clock "04:45" with weekday "周日" in #ededf0 / #b4b4bf.
3. Right micro badges: compact IME pill "中", subtle audio/network activity indicator, and soft drag grip.
Ultra-clean, crisp hardware-like precision, zero clutter.
```

---

### S01-A：应用启动器（Apps — 最新高密度网格）

```text
Design the "应用" (App Launcher) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 应用).
Layout from top to bottom (zero scrollbars):
1. Single-row top toolbar (30px height):
   - Left: compact segmented control (#27272d trough, 10px radius) with [应用 (active #34343c, grid icon) | 桌面文件 (folder icon)].
   - Middle/Right: compact recessed search input (#141418, "搜索应用…") + subtle "+" add app icon button.
2. Compact category filter strip (26px height, horizontal chips, no scrollbar): 全部 [active #34343c], 日常办公, 开发工具, AI 助手, 影音娱乐, 系统工具.
3. Main high-density app grid: 6 columns x 4 rows (24 compact app tiles, each ~52px tall, 10px radius, #212126 card with subtle top hairline highlight). Each tile has a crisp 24x24px app icon centered above a single-line truncated 11px label (VS Code, Cursor, Chrome, 微信, Terminal, Figma, Notion, Obsidian, Spotify, Docker, FlClash, Steam, Postman, GitHub, 飞书, 网易云, etc.). Hover state on one tile (#2f2f36) showing delicate elevation without white flash.
4. Bottom: 18px PagedStrip ("共 32 项" left, centered dots with #38bdf8 active capsule, "1 / 2" right).
```

---

### S01-B：桌面文件（Desktop Files）

```text
Design the "桌面文件" (Desktop Files) sub-view inside the 528x396px DesktopHub Lite floating popover (active top tab: 应用, active sub-toggle: 桌面文件).
Layout from top to bottom (zero scrollbars):
1. Top toolbar: left segmented toggle [应用 | 桌面文件 (active)], right item count "共 12 项", view switcher [列表 | 网格 (active)], and refresh icon button.
2. Compact recessed search bar (#141418, "搜索桌面文件…").
3. Main 2-column x 3-row grid (6 compact horizontal file cards, ~64px tall each, #212126, 12px radius):
   - Top row inside card: 30x30px rounded file-type badge (ZIP amber, PDF coral, TXT sky, DIR violet, HTML emerald) + 1-line truncated filename ("DesktopHub-Lite-v0.1.4.zip", "需求评审记录.pdf", "项目架构图.png").
   - Bottom row inside card: muted monospace metadata ("12-20 · 14.2 MB") on the left + subtle 20x20px micro action icons (QuickLook eye, open external, reveal folder) on the right.
4. Bottom: 18px PagedStrip ("1 / 2").
```

---

### S02-A：剪贴板历史（Clipboard — 最新顶部单行分段 + 直点复制）

```text
Design the "剪贴板" (Clipboard History) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 剪贴板).
CRITICAL: Do NOT use a vertical left sidebar rail. Use a clean top single-row toolbar so list items span the full width.
Layout from top to bottom (zero scrollbars):
1. Single-row top toolbar (30px height):
   - Left: compact horizontal segmented control (#27272d trough, 10px radius) with 2 tabs: [clipboard icon 历史 500 (active #34343c)] | [bookmark icon 短语 13]. Count pills use subtle rounded micro badges.
   - Right (flex-1): recessed search input (#141418, "搜索正文、备注、分组…") with inline pause-recording icon button on its right edge.
2. Filter chip row (26px height): left group pills [全部 (active), 未分组, 工作, 代码, 链接], right compact [收藏] toggle chip + batch-manage icon button.
3. Main list: 6–7 sleek compact single/compact-row clipboard strips (#212126, 10px radius, full width, zero scrollbar). Clicking a row copies directly:
   - Row 1 (Pinned text): subtle amber pin dot + crisp 1-line code/URL preview ("pwsh -NoProfile -ExecutionPolicy Bypass -File scripts\package.ps1") + right muted timestamp "刚刚" + subtle eye "详情" icon button.
   - Row 2 (Image): compact 24x24px rounded screenshot thumbnail + "屏幕截图 · 1920×1080" + timestamp "3分钟前" + eye "详情" icon.
   - Rows 3–6 (Text): clean Chinese/English snippets with subtle type/favorite marker, muted time ("12分钟前", "1小时前"), and hover-brightened eye "详情" icon.
4. Bottom: 18px PagedStrip ("共 500 项" · dots · "1 / 84").
```

---

### S02-B：剪贴板详情页（Clipboard Detail Overlay）

```text
Design the "剪贴板详情" (Clipboard Item Detail) view inside the 528x396px DesktopHub Lite floating popover (active top tab: 剪贴板).
Layout from top to bottom (zero scrollbars):
1. Detail header: left "← 返回列表" compact ghost button, middle metadata ("文本 · 312 字 · 刚刚"), right favorite star icon and delete icon.
2. Main content preview card (#141418 recessed well inside #212126 frame, 12px radius, generous padding): crisp readable monospace/sans text preview (e.g. a JSON snippet or English technical paragraph) with subtle "格式化 JSON" toggle pill in top-right.
3. Metadata/group strip: compact group selector pill ("未分组") + inline note input ("添加备注…").
4. Bottom action footer: right-aligned sleek button group: ghost buttons [存为短语] [翻译这条] + frosted silver primary button [复制原文] (#d4d4d8 fill, #141417 dark text).
```

---

### S03：翻译与 AI 快问（Translation & Quick Ask）

```text
Design the "翻译" (Translation & AI Quick Ask) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 翻译).
Layout from top to bottom (zero scrollbars):
1. Header toolbar (30px height):
   - Left: segmented toggle [翻译 (active #34343c) | 快问].
   - Middle: compact language direction pill ("自动检测 → 简体中文").
   - Right: "历史" pill button + pop-out standalone window icon button.
2. Main 2-column split workspace (~268px height, equal-width #212126 cards with 12px radius, 8px gap, zero scrollbar):
   - Left card ("原文"): top micro label "原文" + subtle "来自剪贴板" sky-tinted badge, clean English technical paragraph, bottom bar with monospace char count "142 / 5000" and frosted silver "翻译" button.
   - Right card ("译文"): top micro label "译文" + muted model meta ("Gemini · 0.8s"), crisp high-contrast Chinese translation, bottom compact actions [复制译文] [继续追问].
3. Bottom subtle status line with keyboard shortcut hint ("Ctrl+Enter 翻译").
```

---

### S04：文件中转架（File Shelf）

```text
Design the "中转" (File Shelf / Temporary Drag-Drop Zone) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 中转).
Layout from top to bottom (zero scrollbars):
1. Compact toolbar: left status "已暂存 6 项" + select-all checkbox pill, right view switcher [卡片 (active) | 列表], "+ 添加", and subtle "清空" button.
2. Main area: 2-column x 3-row grid (6 compact horizontal file cards, ~72px tall each, #212126, 12px radius):
   - Top row inside card: 14px circular select checkbox + 32x32px rounded thumbnail or micro-tinted type badge (PDF coral, PNG sky, ZIP amber, DOCX violet) + 1-line truncated filename ("项目提升计划方案.pdf", "界面高保真稿.png").
   - Bottom row inside card: muted metadata ("PDF · 2.4 MB") on left + 3–4 subtle 20x20px action icons (QuickLook preview, reveal folder, remove) on right.
3. Bottom: subtle hint "按住卡片可拖出到任意软件" alongside 18px PagedStrip.
```

---

### S05：音频调音台（Audio Mixer — 已移除预设栏）

```text
Design the "音频" (Audio Mixer) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 音频).
CRITICAL: Do NOT include any preset input ("预设名称"), "保存配置" button, or saved preset chips at the bottom. Use that reclaimed vertical space for audio channels.
Layout from top to bottom (zero scrollbars):
1. Header row (28px height): left title "应用声音" (13px semibold), right compact ghost buttons "管理显示项" (with subtle count badge "3") and "刷新会话".
2. Default Output Device bar (#212126 card, 10px radius, single compact row):
   - Left: 24x24px sky-tinted speaker icon badge (#38bdf8 on 14% sky bg) + muted label "默认输出".
   - Right (flex-1): sleek dark dropdown selector showing "耳机 (2- Bloody M595)" with chevron.
3. Main audio channel list: 4 sleek 2-row app volume cards (~54px tall each, #212126, 10px radius, zero scrollbar):
   - Row 1 inside card: active emerald/accent pulse dot + app name ("系统声音", "Google Chrome", "Spotify", "网易云音乐") + live 4-bar micro EQ indicator (emerald/teal/sky vertical bars) on active channels + inline truncated device subtitle ("· 耳机 (2- Bloody M595)") + right compact "静音" (or "恢复") button.
   - Row 2 inside card: smooth horizontal volume slider with sky-blue #38bdf8 fill track and clean #e4e4e7 circular thumb + right-aligned tabular mono percentage ("78%", "100%", "64%", "42%").
4. Bottom: minimal 18px PagedStrip ("共 9 项" · dots · "1 / 3"). Zero bottom preset form.
```

---

### S06：控制台与端口哨兵（Console & Port Sentinel）

```text
Design the "控制台" (Dev Console & Port Sentinel) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 控制台).
Layout from top to bottom (zero scrollbars):
1. Header row (30px height): left segmented toggle [云打包 | 本地脚本 | 端口哨兵 (active #34343c)], right compact search input ("筛选端口或进程…") and refresh icon button.
2. Port scope filter chips (24px height): [开发端口 (active) | 全部监听], right muted status "监听中 8 个端口".
3. Main list: 6 PortSentinel-style 36px single-row strips (#212126, 10px radius, 4px vertical gap, zero scrollbar):
   - Left-to-right per strip: 6px emerald running dot + sky-tinted mono port badge (":5173", ":3000", ":8080", ":5432") + crisp process name ("node.exe · vite", "python.exe · uvicorn", "postgres.exe") + muted mono PID ("PID 14820") + right compact action icons (open in browser globe, copy localhost URL, kill process subtle coral icon).
4. Bottom: 18px PagedStrip ("共 8 项" · dots · "1 / 2").
```

---

### S07-A：FlClash 分流 — 域名/应用规则（36px 紧凑条）

```text
Design the "分流" (FlClash Proxy Routing — Domain Rules) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 分流).
Layout from top to bottom (zero scrollbars):
1. Sub-tab bar: [域名规则 (active #34343c, badge 42) | 应用规则 (badge 16) | 流量统计], right subtle connection status ("已连接 · 规则模式") and sync icon.
2. Toolbar row: recessed search input ("筛选域名或出口…") + compact "+ 添加域名" ghost button.
3. Main list: 6 PortSentinel-style 36px compact single-row rule strips (#212126, 10px radius, 4px gap, zero scrollbar):
   - Left-to-right per strip: 6px tinted status dot + compact colored type badge ("精确" violet or "后缀" sky, 20px tall, 14% tint fill & 32% border) + crisp mono domain name ("api.openai.com", "github.com", "claude.ai", "googleapis.com") + right-aligned outlet pill (emerald "DIRECT", sky "日本-高速 01", coral "REJECT") + subtle edit/delete micro icons.
4. Bottom: 18px PagedStrip ("共 42 项" · dots · "1 / 7").
```

---

### S07-B：FlClash 分流 — 流量统计（最新双行防折行汇总栏）

```text
Design the "分流 — 流量统计" (FlClash Traffic Analytics) view inside the 528x396px DesktopHub Lite floating popover (active top tab: 分流, sub-tab: 流量统计).
Layout from top to bottom (zero scrollbars):
1. Sub-tab bar: [域名规则 (42) | 应用规则 (16) | 流量统计 (active #34343c)].
2. Compact Traffic Summary Card (#212126, 10px radius, ~44px tall, NO wrapping, NO truncation):
   - Left (clean 2-line vertical stack, whitespace-nowrap):
     * Line 1: 6px glowing emerald recording dot + bold mono total "145.58 MB" (#ededf0) + "·" + "206 连接" (#b4b4bf).
     * Line 2 (indented under number): muted mono "↑16.88 MB · ↓128.70 MB" (#8e8e9a, 10px).
   - Right (vertically centered): compact 3-way segmented control (#27272d trough, 8px radius) [按出口 (active #34343c) | 按域名 | 按应用].
3. Main list: 6 compact 36px single-row traffic strips (#212126, 10px radius, 4px gap, zero scrollbar):
   - Each strip: 6px tinted dot + colored outlet badge ("香港-IPLC 02" sky, "DIRECT" emerald, "美国-AI 专线" violet) + subtle inline top-domains preview ("github.com, googleapis.com") + right-aligned mono total ("84.20 MB") and proportion bar/percent ("58%").
4. Bottom: 18px PagedStrip ("共 11 项" · dots · "1 / 2").
```

---

### S08：周期汇报便利贴（Sticky Notes）

```text
Design the "便签" (Periodic Report Sticky Notes) tab inside the 528x396px DesktopHub Lite floating popover (active top tab: 便签).
Layout from top to bottom (zero scrollbars):
1. Header control bar:
   - Left: compact category tabs [本周汇报 (active #34343c) | 项目待办 | 灵感] + tiny "+" add category icon.
   - Right: segmented view toggle [当前 | 归档], copy-summary icon, archive icon, pin-to-desktop ("贴到桌面") icon.
2. Quick-add input row: single-line recessed input (#141418, "输入一条汇报要点，回车添加…").
3. Main checklist: 5 compact draggable task rows (~38px each, #212126, 10px radius, 4px gap, zero scrollbar):
   - Subtle drag handle dots + custom 14px rounded checkbox (checked state with emerald/silver tick and muted strikethrough text) + crisp 1-line Chinese task text + hover-revealed "⋯" more menu icon.
4. Bottom: subtle periodic reminder meta ("周五 17:30 归档 · 剩余 3 项") + 18px PagedStrip.
```

---

## 5. 给 Stitch 的视觉保真微调指令（Refinement Prompts）

如果 Stitch 初稿出现常见偏差，可直接粘贴以下短指令修正：
- **压低光污染与材质校正**：`Make surfaces flatter anodized matte graphite (#19191d shell, #212126 cards) with 1px subtle top-edge specular hairline only. Remove any neon glow, heavy drop shadows, or bright white borders.`
- **消除滚动条与溢出**：`Strictly enforce 528x396px bounds with zero scrollbars and zero clipped bottom cards; replace scrolling with the 18px PagedStrip dot bar at the bottom.`
- **收紧桌面密度**：`Tighten padding and row heights to compact Windows utility density (36px single-row strips, 30px toolbars, 11px-12.5px typography with tabular monospace numbers).`
