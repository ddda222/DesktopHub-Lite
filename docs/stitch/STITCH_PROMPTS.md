# DesktopHub Lite — Google Stitch 8 分类提示词手册

> **使用顺序**：
> 1. 打开 `https://stitch.google.com/` 新建一个项目，选择 **Web / Desktop** 模式。
> 2. 把同目录的 `DESIGN.md` 上传或粘贴作为项目风格规范（或者先用下面的 **E05 音频** / **E04 文件中转** 生成第一张基准图，满意后再在**同一个项目**里依次新建其余 7 个页面）。
> 3. 每个页面生成后，如果局部不满意，直接用中文/英文在右侧对话微调；全部定稿后导出 **HTML/CSS（或 React/Tailwind）代码包 + 截图** 发给我即可落地。

---

## 公共头部约束（首次生成或新建项目时附上）

```text
Follow DESIGN.md strictly: compact Windows desktop floating Dynamic Island popover, fixed 528x396px centered on a softly blurred dark desktop wallpaper. Minimalist Graphite Dark (#19191d shell, #212126 cards, #27272d chips, #34343c selected, subtle rgba(255,255,255,0.065) hairline borders, #ededf0 primary text). ZERO scrollbars anywhere; use a minimal 18px pill-dot pagination strip at the bottom. Top bar shows 8 compact tabs: 应用, 剪贴板, 翻译, 中转, 音频, 控制台, 分流, 便签 + right gear icon.
```

---

## E01-A：应用启动器（Apps）

```text
Design the "应用" (App Launcher) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 应用).
Layout from top to bottom:
1. Sub-header row: left segmented pill toggle [应用 (active) | 桌面文件], right compact "+ 添加" icon button.
2. Filter row: compact search input ("搜索应用…") on the left, horizontal scrollable category pills on the right (全部 [active], 日常办公, 开发与 AI, 影音创作, 游戏) with NO visible scrollbar.
3. Main grid: 6 columns x 3 rows (18 compact square app tiles per page, 64x64px each) with crisp app icon centered and 1-line truncated label underneath (e.g., VS Code, Chrome, 微信, Terminal, Figma, Notion, Obsidian, Spotify, Cursor, Docker, Clash, Steam).
4. Bottom: minimal 18px pill-dot pagination strip (page 1 of 2).
Zero scrollbars, balanced breathing room, no bright white focus rings.
```

## E01-B：桌面文件（Desktop Files）

```text
Design the "桌面文件" (Desktop Files) sub-view inside the 528x396px DesktopHub Lite floating popover (active tab: 应用, sub-toggle: 桌面文件).
Layout from top to bottom:
1. Sub-header row: left segmented pill toggle [应用 | 桌面文件 (active)], right item count "共 9 项", view switcher [列表 | 网格 (active)], and refresh icon button.
2. Compact search bar ("搜索桌面文件…").
3. Main area: 2-column x 3-row grid (6 compact horizontal file cards, each ~68px tall). Every card has:
   - Top row: 32x32px rounded file-type badge (ZIP, PDF, TXT, DIR, HTML) on the left + 1-line truncated filename ("DesktopHub-Lite-v0.1.4.zip", "需求评审记录.pdf", "1.txt").
   - Bottom row: muted monospace metadata on the left ("12月18日 · 1.2 MiB") + subtle hover-revealed micro action icons on the right (quick-look eye, open external, reveal folder).
   - No harsh white divider lines, no empty vertical dead space.
4. Bottom: minimal 18px pill-dot pagination strip.
```

## E02：剪贴板历史（Clipboard）

```text
Design the "剪贴板" (Clipboard History) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 剪贴板).
Layout from top to bottom:
1. Header row: compact search input ("搜索剪贴板…"), filter pills [全部 (active) | 文本 | 图片 | 收藏], and right clear button.
2. Main area: 4 sleek stacked horizontal clipboard cards (~62px each, zero scrollbar):
   - Card 1 (Pinned / Active): subtle pin badge, 2-line preview of code or URL in crisp typography, right-side timestamp "刚刚" and quick copy/pin icons.
   - Card 2 (Image): compact 42x42px rounded screenshot thumbnail on the left + "屏幕截图 · 1920×1080" and timestamp "3分钟前".
   - Card 3 & 4 (Text): clean 2-line Chinese/English text snippets with character count and subtle hover actions.
3. Bottom: minimal 18px pill-dot pagination strip + subtle keyboard hint ("↑↓ 选择 · Enter 粘贴").
```

## E03：翻译与 AI 快问（Translate / Quick Ask）

```text
Design the "翻译" (Translate & Quick Ask) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 翻译).
Layout from top to bottom:
1. Header row: left segmented pill toggle [翻译 (active) | 快问], middle compact language pills (自动 → 中文), right "历史" pill button and pop-out window icon.
2. Main workspace: locked 2-column split card layout (left source input card, right translated result card, equal width, ~230px height, clean dark glass surfaces, zero scrollbar):
   - Left card: subtle top label "原文" + quick "粘贴" chip, clean text area with sample English paragraph, bottom character count "128 / 2000".
   - Right card: subtle top label "译文", crisp Chinese translation text, bottom action bar with "复制" and "继续追问" compact pill buttons.
3. Also design a dark-mode-safe hover state for the "历史" view (cards use #2f2f36 on hover, never light grey/white).
```

## E04：文件中转架（File Shelf）

```text
Design the "中转" (File Shelf / Temporary Drop Zone) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 中转).
Layout from top to bottom:
1. Compact toolbar card: left status "已暂存 4 项" + select-all toggle, right view switcher [卡片 (active) | 列表], "+ 添加", and "清空" button.
2. Main area: 2-column x 3-row grid (6 compact horizontal cards, each ~74px tall, zero dead space):
   - Top row inside card: crisp 14px circular select checkbox + 32x32px rounded thumbnail or monochrome type badge (PDF / PNG / ZIP / DOCX) + 1-line truncated filename ("项目提升计划方案.pdf", "界面截图.png").
   - Bottom row inside card: muted file type & size ("PDF 文档 · 2.4 MB") on the left + 4 compact 20x20px action icons (preview, new window, reveal folder, remove) on the right.
3. Bottom: subtle drag-out hint ("按住卡片可拖出到任意软件") + minimal 18px pill-dot pagination strip.
```

## E05：音频混音器（Audio Mixer）

```text
Design the "音频" (Audio Mixer) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 音频).
Layout from top to bottom:
1. Header row: title "应用声音" on the left, compact "管理显示项 (7)" chip and "刷新" button on the right.
2. Output device bar (single compact row, NO wrapping pills): left muted label "输出设备", right sleek full-width dark dropdown selector showing "🎧 耳机 (2- Bloody M595)" with chevron.
3. Main channel list: 3 compact 2-row app volume cards (~54px tall each, zero clipping, zero scrollbar):
   - Row 1 inside card: green active pulse dot + app name ("系统声音", "Chrome", "Spotify") + inline truncated device subtitle ("· 耳机 (2- Bloody M595)") + right "静音" button.
   - Row 2 inside card: smooth horizontal volume slider (#d4d4d8 fill, clean circular thumb) + right-aligned tabular percentage ("77%", "100%", "64%").
4. Bottom strip: minimal 18px pagination dots above a single-row preset bar (input "预设名称" + "保存配置" pill button).
```

## E06：控制台与端口哨兵（Console & Port Sentinel）

```text
Design the "控制台" (Dev Console & Port Sentinel) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 控制台).
Layout from top to bottom:
1. Header row: left segmented toggle [服务面板 | 端口哨兵 (active)], right compact search input ("筛选端口/进程…") and refresh button.
2. Main area (Port Sentinel view): 3 compact horizontal port cards (~68px tall each, zero scrollbar):
   - Each card shows: green running dot + monospace port badge (":5173", ":8080", ":3000") + process name ("node.exe · vite", "python.exe", "postgres.exe") + PID badge ("PID 14820") + right-side quick action buttons (Open URL globe icon, Copy address, Kill process subtle red icon).
3. Bottom: status summary ("监听中 6 个端口") + minimal 18px pill-dot pagination strip.
```

## E07：分流控制（FlClash Routing）

```text
Design the "分流" (Proxy Routing / FlClash) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 分流).
Layout from top to bottom:
1. Header row: left segmented toggle [常用站点 (active) | 规则列表], right proxy mode badge ("规则模式") and sync icon.
2. Quick-toggle list: 3 sleek horizontal site/app routing cards (~64px tall each, zero scrollbar):
   - Left: clean site/app icon + name ("GitHub", "OpenAI / ChatGPT", "Google Services") + domain subtitle.
   - Right: 3-way compact segmented pill [直连 | 代理 (active) | 拒绝] with crisp active state.
3. Bottom: quick-add domain input row + minimal 18px pill-dot pagination strip.
```

## E08：轻便签（Sticky Notes）

```text
Design the "便签" (Sticky Notes) tab inside the 528x396px DesktopHub Lite floating popover (active tab: 便签).
Layout from top to bottom:
1. Header row: left segmented toggle [待办清单 (active) | 归档历史], right "独立贴到桌面" pin-window icon button and "+ 新建".
2. Quick input row: single-line dark glass input ("输入待办事项，回车添加…").
3. Main list: 5 compact checklist rows (~38px each, zero scrollbar):
   - Custom rounded checkbox + crisp single-line task text (completed items show subtle strikethrough and muted ink) + hover-revealed delete/pin micro icons.
4. Bottom: counter ("剩余 3 项") + minimal 18px pill-dot pagination strip.
```
