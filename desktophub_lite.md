# DesktopHub-Lite 全量测试执行指令书（测试 Agent 严格 SOP）

你现在担任 **DesktopHub-Lite（Tauri + Rust + Vue 3 + TypeScript Windows 桌面应用）** 的专职 QA 测试工程师。你的任务是对当前仓库执行一次**完整、逐项、零遗漏**的自动化验证、灵动岛动画验证、实机窗口验证与代码级审计，并输出结构化测试报告。

> 本文档的设计目标：**无论以后新增什么功能，都能用本文档测到**。因此所有测试对象一律以“阶段一动态清单”的实际扫描结果为准；文末附录里的文件名与数量只是 2026-12 的基线快照，用于对比发现新增/删除，**不是**测试范围的上限。

---

## 零、授权与执行铁律（必须严格遵守，违反即判定任务失败）

### 0.1 授权范围

- **主人同意“按本文档测试”即视为授权执行本文档全部阶段**，包括：浏览器层动画测试、`winapp` 窗口层实机测试、生产打包、便携版隔离运行。执行过程中不再逐项征求同意。
- 以下操作**不在本文档授权范围内**，需要主人另行明确授权：修改业务源码/配置/测试脚本/截图基线、替换或启动 `D:\apply\DesktopHub-Lite`（正式安装目录）、提交/合并/推送 git、发布或上传产物、修改 PR/评论/标签。

### 0.2 只测不改与允许写入的位置

1. **严禁修改任何业务源码、配置文件、测试脚本、`pnpm-lock.yaml` 或已提交的截图基线**去“强行让测试通过”。
2. 允许写入的位置仅限：
   - **审计目录 `$AUDIT`**（仓库外，见 1.1，日志、截图、临时测试脚本、隔离数据目录全部放这里）；
   - **构建/依赖产物目录**：`node_modules/`、`dist/`、`src-tauri/target/`、打包脚本声明的产物目录（必须确认它们已在 `.gitignore` 中；若不在，记录为发现项）。
3. 测试前后各执行一次 `git status --porcelain` 并保存，两次结果必须一致；不一致即为测试污染，必须在报告中逐条列出。

### 0.3 证据与判定

1. **严禁脑补与造假**：每一项必须真实执行命令，并依据真实退出码（`$LASTEXITCODE` / `$?`）与真实输出判定。没跑就写 `PASS` 即任务失败。
2. **代码审计类结论必须附证据**：`文件路径:行号` + 原文片段。没有证据的结论只能写“未核实”。报告中“实测结论”与“代码审计结论”必须分栏，不得混写。
3. **统一使用以下 6 种状态码**：
   - `PASS`：真实执行，退出码为 0，且输出未命中 0.4 的错误关键词。
   - `FAIL`：退出码非 0，或输出命中错误关键词，或断言失败/崩溃/白屏。
   - `FLAKY`：同一命令按 0.5 重跑后结果不一致（不得记为 PASS）。
   - `BLOCKED`：前置依赖缺失（工具链缺失、编译失败、端口被系统占用等）无法运行，必须写明阻塞原因与原始报错。
   - `SKIPPED_WITH_REASON`：已被更高层总控脚本完整调用且输出已验证（必须注明被谁调用、引用对应日志行）。
   - `MANUAL_REQUIRED`：只有真实人类才能完成（物理插拔设备、真实全屏游戏、主观视觉评审等）。**能用 Playwright / winapp / PowerShell 自动完成的，禁止标 MANUAL_REQUIRED**。必须给出逐步人工操作与预期结果。
4. 没有执行的项目一律写 `未执行` + 原因，**禁止推断为通过**。

### 0.4 错误关键词（输出命中即判 FAIL，除非能证明是预期断言）

`error`（排除 `0 errors`、`error_count=0` 等计数行）、`panicked`、`thread 'main'`、`Unhandled`、`UnhandledPromiseRejection`、`TypeError`、`ReferenceError`、`[Vue warn]`、`Uncaught`、`FAILED`、`AssertionError`、`not ok`、`Segmentation`、`STATUS_ACCESS_VIOLATION`。命中后必须在报告中引用原始输出行。

### 0.5 超时、重跑与不中断

1. **每条命令必须设超时**：静态/单测默认 300 s；`verify-state.mjs` 等大型脚本至少 600 s；`cargo` 首次编译至少 1200 s；打包至少 1800 s。超时记 `FAIL（TIMEOUT）` 并保存已有输出。
2. **失败重跑规则**：动态测试（Playwright、runtime、winapp）失败后原样重跑 1 次；两次都失败记 `FAIL`，一次通过一次失败记 `FLAKY`。静态检查与单测不重跑。
3. **遇错不中断**：任何阶段失败都必须记录完整日志后继续执行剩余全部测试项。只有阶段二编译失败导致依赖它的后续项无法运行时，后续项记 `BLOCKED` 并注明“因 X 编译失败”。

### 0.6 宿主机保护（严禁污染用户真实环境）

1. **数据隔离**：任何启动应用的测试（runtime、浏览器层、窗口层、便携运行）前，必须先读 `PORTABLE.md` 和 `src-tauri/src/data_location.rs`，确定数据目录的决定方式，并把数据目录指向 `$AUDIT\data\<测试名>`。同时设置独立的 `WEBVIEW2_USER_DATA_FOLDER=$AUDIT\webview2\<测试名>`。无法确认隔离方式时，该类测试记 `BLOCKED`，**禁止**用宿主机真实 `%APPDATA%` 配置运行。
2. **会改动系统状态的测试必须“先记录、后恢复”**：
   - 剪贴板：测试前用 `Get-Clipboard` 备份文本内容，测试后恢复；
   - 音频：测试前记录默认输出/输入设备与各会话音量，测试后恢复；
   - 端口哨兵/杀进程：只允许杀**测试自己拉起**的进程，禁止对系统或用户进程执行 kill；
   - 截图/防截屏/贴图：生成的图片只能写入 `$AUDIT`。
3. **禁止**触碰 `D:\apply\DesktopHub-Lite`，禁止修改注册表自启动项、全局快捷键配置以外的系统设置。

### 0.7 进程清理

1. 维护进程台账 `$AUDIT\pids.txt`：每拉起一个后台进程（Vite、Node、Tauri、DesktopHub-Lite 实例），立即记录 PID、命令、端口。
2. 每个阶段结束后按台账逐个确认并结束进程，再检查端口是否已释放（`Get-NetTCPConnection -LocalPort <port>`）。
3. **只按台账结束进程**，禁止按进程名批量 `Stop-Process`，以免误杀主人正在使用的实例。
4. 拉起 Vite/调试端口前先检查端口是否已被占用；被占用时换用空闲端口（通过环境变量或脚本参数），不得结束占用者。

### 0.8 必须使用 pnpm

仓库锁文件为 `pnpm-lock.yaml`，禁止使用 `npm install` 或 `yarn`。需要仓库未安装的临时工具（如 Playwright）时，安装到 `$AUDIT\tools\` 独立目录，**不得**改动仓库 `package.json` 与锁文件。

---

## 阶段一：环境体检、元信息读取与动态清单（Preflight & Inventory）

### 1.1 终端初始化与工具链检查

在项目根目录打开 PowerShell，执行并记录全部输出：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "Continue"
$TS = Get-Date -Format "yyyyMMdd-HHmmss"
$AUDIT = Join-Path $env:TEMP "desktophub-audit\$TS"
New-Item -ItemType Directory -Force -Path $AUDIT, "$AUDIT\logs", "$AUDIT\shots", "$AUDIT\data", "$AUDIT\webview2", "$AUDIT\adhoc" | Out-Null
"AUDIT=$AUDIT"

"=== Working Directory ==="; Get-Location
"=== Git ==="
git rev-parse --abbrev-ref HEAD
git rev-parse HEAD
git log -1 --format="%h %ci %s"
git status --porcelain | Tee-Object "$AUDIT\git-status-before.txt"
"=== Toolchains ==="
node -v; pnpm -v; rustc -V; cargo -V
cargo clippy -V; cargo fmt --version
$PSVersionTable.PSVersion
"=== Optional tools ==="
foreach ($t in "winapp","cargo-audit","npx") { "{0}: {1}" -f $t, [bool](Get-Command $t -ErrorAction SilentlyContinue) }
"=== System ==="
Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
Get-CimInstance Win32_VideoController | Select-Object Name, CurrentHorizontalResolution, CurrentVerticalResolution
Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Screen]::AllScreens | Select-Object DeviceName, Bounds, Primary
```

报告必须写明：分支、完整 commit、工作区是否干净、显示器数量与分辨率（决定窗口层多屏/DPI 项能否自动化）。

### 1.2 必读文件清单（先完整读取，禁止跳过）

- `package.json`：列出所有 `scripts`、`dependencies`、`devDependencies`（特别确认是否有 `vue-tsc`、`eslint`、`playwright`/`@playwright/test`、`vitest`）。
- `vite.config.ts`、`tsconfig*.json`：开发端口、路径别名、构建输出目录、多页面入口、是否排除测试目录。
- `src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`：应用名、版本、窗口列表、`devUrl`/`frontendDist`、CSP、打包目标、是否单实例插件。
- `src-tauri/capabilities/*.json`：全部已开启权限。
- `PORTABLE.md`、`src-tauri/src/data_location.rs`：便携模式触发方式与数据目录规则。
- `integrations/*/package.json`：每个集成子包的依赖与入口。
- `.gitignore`：确认 `dist/`、`target/`、构建产物目录已忽略。
- 根目录及 `docs/` 下的其他测试/动效说明文档（如有）：作为补充参考，与本文档冲突时以本文档为准并在报告中注明冲突。

### 1.3 依赖完整性检查

- `node_modules` 缺失时执行 `pnpm install --frozen-lockfile`；锁文件不一致导致失败则记 `BLOCKED`，**禁止**去掉 `--frozen-lockfile` 重装。
- 对每个 `integrations/*/` 子包单独检查 `node_modules`，缺失则单独记录。

### 1.4 动态清单（本文档覆盖新功能的核心，必须执行）

用以下命令扫描仓库实际内容，结果保存到 `$AUDIT\inventory.json`，并与**附录 A 基线**逐类对比，输出“新增 / 删除 / 未变”三栏：

```powershell
$inv = [ordered]@{}
$inv.scripts         = Get-ChildItem scripts -File | ForEach-Object Name
$inv.verifyMjs       = Get-ChildItem scripts -Filter "verify-*.mjs" | ForEach-Object Name
$inv.runtimeMjs      = Get-ChildItem scripts -Filter "runtime-*.mjs" | ForEach-Object Name
$inv.ps1             = Get-ChildItem -Recurse -Filter *.ps1 -File | Where-Object { $_.FullName -notmatch '\\(node_modules|target|dist)\\' } | Resolve-Path -Relative
$inv.windows         = Get-ChildItem src/windows -Filter *.vue | ForEach-Object Name
$inv.features        = Get-ChildItem src/features -Directory | ForEach-Object Name
$inv.logicTs         = Get-ChildItem src -Recurse -Include *.ts -File | Where-Object { $_.FullName -notmatch '\\(mock|test|__tests__)\\' -and $_.Name -notmatch '\.(d|test|spec)\.ts$' } | Resolve-Path -Relative
$inv.testFiles       = Get-ChildItem -Recurse -Include *.test.*,*.spec.* -File | Where-Object { $_.FullName -notmatch '\\(node_modules|target)\\' } | Resolve-Path -Relative
$inv.rustModules     = Get-ChildItem src-tauri/src -Recurse -Filter *.rs | Resolve-Path -Relative
$inv.devOnlyCandidates = Get-ChildItem -Recurse -File | Where-Object { $_.FullName -notmatch '\\(node_modules|target|dist)\\' -and $_.FullName -match '(\\test\\|\\mock\\|Lab\.vue$|Demo\.vue$|Showcase\.vue$|Test\.vue$|Preview\.vue$|study\.html$)' } | Resolve-Path -Relative
$inv | ConvertTo-Json -Depth 4 | Set-Content "$AUDIT\inventory.json" -Encoding UTF8
```

另外必须从源码中提取（附 `文件:行号` 证据）：

1. **Tauri 命令**：`src-tauri/src/lib.rs` 中 `generate_handler![...]` 的全部命令名；前端全部 `invoke("...")` / `invoke<...>("...")` 调用。
2. **Tauri 事件**：Rust 端 `emit`/`emit_to`/`emit_all` 的事件名；前端 `listen`/`once` 的事件名。
3. **Tauri 窗口**：`tauri.conf.json` 与 Rust 中 `WebviewWindowBuilder` 动态创建的全部窗口 label 与入口。
4. **灵动岛形态**：在 `src/features/island/` 与设置相关代码中搜索形态配置（关键词如 `floating`、`capsule`、`notch`、`split`、`layered`、`形态`），列出全部形态枚举值。基线为 3 种：悬浮胶囊、贴顶刘海、贴顶分层。
5. **灵动岛状态**：列出岛的全部状态枚举（收起、展开、思考态、通知脉冲、审批、错误等）。
6. **灵动岛分类/模式**：从模式导航（`modeNav` 等）源码中列出全部分类。基线为 7 个：应用、剪贴、翻译、中转、音频、控制、便签。
7. **主题**：列出全部主题。基线为 Midnight / Crystal / Bold / Structural。
8. **设置分区**：列出设置工作台全部分区。
9. **全局快捷键与托盘菜单项**。

**规则**：清单中任何一项“新增”都必须按**阶段十二（新功能接入规则）**生成对应测试项并执行；任何一项“删除”都要确认对应测试/脚本是否同步删除，未同步则记为发现项。

---

## 阶段二：静态分析、语法检查与双端构建门禁

逐条记录**命令、耗时、`$LASTEXITCODE`、关键警告/错误**，日志落盘 `$AUDIT\logs\stage2-*.log`。

### 2.1 前端类型、规范与构建

1. **类型检查（必须覆盖 .vue）**：优先运行 `package.json` 中的 `typecheck` 脚本；否则若已安装 `vue-tsc` 运行 `pnpm exec vue-tsc --noEmit`；两者都没有才运行 `pnpm exec tsc --noEmit`，并在报告中注明“.vue 文件未做类型检查”为覆盖缺口。
2. **Lint**：若有 `lint` 脚本或已安装 `eslint`，运行（只读模式，**禁止** `--fix`）；没有则记为覆盖缺口。
3. **前端生产构建**：运行 `package.json` 中的前端构建命令，记录退出码、耗时、各 chunk 体积；单个 chunk 超过 500 KB 记为 P3 发现项。
4. **生产包洁净度审计**：以 1.4 的 `devOnlyCandidates` 清单（而不是写死的列表）为准，逐个检查其文件名、组件名或独特字符串是否出现在 `dist/` 产物中：
   ```powershell
   Get-ChildItem dist -Recurse -File | Select-String -Pattern "<组件名或独特字符串>" -SimpleMatch | Select-Object Path, LineNumber
   ```
   附录 A.2 的已知开发/实验文件必须全部检查。混入生产包的记录文件名、体积与风险等级。

### 2.2 Rust 后端格式、静态与编译

```powershell
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check; "CARGO_FMT_EXIT=$LASTEXITCODE"
cargo check --manifest-path src-tauri/Cargo.toml --all-targets; "CARGO_CHECK_EXIT=$LASTEXITCODE"
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings; "CARGO_CLIPPY_EXIT=$LASTEXITCODE"
```

- `clippy -D warnings` 非 0 时，再跑一次不带 `-D warnings` 的版本，分别统计 Error 与 Warning 数量，按模块归类高频警告。
- `cargo fmt --check` 只报告差异，**禁止**执行 `cargo fmt` 改写代码。

### 2.3 脚本与集成文件语法校验

对 1.4 清单中**全部** `.ps1` 文件做纯语法解析，对 `scripts/`、`integrations/` 下**全部** `.js`/`.mjs`/`.cjs` 做 `node --check`：

```powershell
foreach ($f in $inv.ps1) {
  $tokens = $null; $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $f), [ref]$tokens, [ref]$errors)
  "$f -> ParseErrors=$($errors.Count)"
  if ($errors.Count -gt 0) { $errors | ForEach-Object { "  $_" } }
}
Get-ChildItem scripts, integrations -Recurse -Include *.js,*.mjs,*.cjs -File |
  Where-Object { $_.FullName -notmatch '\\node_modules\\' } |
  ForEach-Object { node --check $_.FullName; "{0} EXIT={1}" -f $_.Name, $LASTEXITCODE }
```

### 2.4 依赖安全与权限配置审计

1. `pnpm audit --prod`（记录 high/critical 数量；网络不可用记 `BLOCKED`）。
2. 若已安装 `cargo-audit`：`cargo audit --file src-tauri/Cargo.lock`；未安装记为覆盖缺口，**不得**为此全局安装工具。
3. **Tauri 权限最小化**：逐条审查 `capabilities/*.json`，标出 `fs`/`shell`/`process`/`http` 等高风险权限是否限定了作用域；对照 1.4 的命令清单，找出开启了却没有使用的权限。
4. **CSP**：检查 `tauri.conf.json` 的 `security.csp`；为 `null` 或含 `unsafe-eval` 时记为发现项，并说明理由是否成立。

---

## 阶段三：单元测试（前端 + Rust 后端）

### 3.1 前端单元测试

1. 以 1.4 的 `testFiles` 为准，按文件类型选择对应运行器：`.test.mjs`/`.test.js` 用 `node --test <file>`；若仓库配置了 `vitest`，运行 `pnpm exec vitest run`；其他运行器先读配置再执行。每个测试文件在报告中各占一行结果。
2. **覆盖缺口审计（动态）**：对 1.4 的 `logicTs` 中每个**不依赖 DOM/Vue 的纯逻辑模块**，检查是否存在对应测试文件，或被某个 `verify-*.mjs` 导入测试（搜索导入语句为证）。两者都没有的列入“覆盖缺口”。附录 A.4 为已知基线。
3. 允许在 `$AUDIT\adhoc\` 编写**临时**测试脚本对缺口模块做冒烟验证（不提交、不放进仓库），结果单独标注“临时测试”。

### 3.2 Rust 单元测试

```powershell
cargo test --manifest-path src-tauri/Cargo.toml --all-targets -- --nocapture 2>&1 | Tee-Object "$AUDIT\logs\cargo-test.log"
"CARGO_TEST_EXIT=$LASTEXITCODE"
```

必须如实记录：

- 总测试数（passed / failed / ignored / filtered out）。
- 以 1.4 的 `rustModules` 为准，列出哪些模块含 `#[cfg(test)]`，哪些不含；附录 A.5 列出的核心模块必须逐一说明。

---

## 阶段四：PowerShell 核心与原生脚本套件

以 1.4 清单中 `scripts/` 下全部 `.ps1` 和 `.rs` 为准（附录 A.1 为基线）。**执行前必须完整阅读每个脚本**，列出：内部步骤、调用了哪些 `.mjs`/`.rs`、需要的参数/环境变量、是否会启动应用或改动系统状态（若会，按 0.6 先隔离/备份）。

| 文件 | 执行要求 |
| :--- | :--- |
| `scripts/verify-core.ps1` | `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-core.ps1`，日志落盘 `$AUDIT\logs\verify-core.log` |
| `scripts/verify-native-tools.ps1` | 先确认依赖的 Windows 原生工具与权限，再执行；需要管理员权限的部分记 `BLOCKED` 并说明 |
| `scripts/verify-motion-runtime.ps1` | 确认它如何编译/运行 `verify-motion-runtime.rs` 及是否联动 `verify-motion-runtime.mjs`，按正确方式执行 |
| `scripts/verify-motion-runtime.rs` | 若未被上一项自动执行，按文件顶部注释单独编译运行；若已被调用，标 `SKIPPED_WITH_REASON` 并引用实际输出 |
| `scripts/package.ps1` | 本阶段**只读不执行**，留到阶段十一 |
| 清单中新增的其他 `.ps1`/`.rs` | 按同样规则读、执行、记录 |

被这些脚本内部调用过的 `.mjs`，在阶段五仍需出现在结果表中，状态可写 `SKIPPED_WITH_REASON`（注明调用者和日志行）。

---

## 阶段五：全部 `verify-*.mjs` 专项守卫脚本（禁止漏跑任何一个）

以 1.4 的 `verifyMjs` 清单为准（附录 A.1 列出 2026-12 基线 14 个及其领域）。对每个脚本：

1. 读取前 80 行（若入口逻辑在后面，读到能确定启动方式为止），判断是**纯 Node 静态/逻辑校验**，还是**需要 Vite / 浏览器 / Playwright / Tauri** 的动态校验。
2. 需要 Vite 时：按 0.7 检查端口，后台拉起开发服务并登记 PID，等待端口就绪后再跑，阶段结束关闭。
3. 按 0.5 设超时，日志落盘 `$AUDIT\logs\<脚本名>.log`。
4. 每个脚本在最终报告中占**独立结果行**，并记录子用例通过/失败明细与耗时（脚本有输出时）。
5. 新增的 `verify-*.mjs` 无需等待文档更新，直接按本流程执行；无法判断用途时，根据源码概括“负责领域”。

---

## 阶段六：运行时冒烟与多窗口渲染验证

1. 以 1.4 的 `runtimeMjs` 清单为准（基线 3 个：`runtime-smoke.mjs`、`runtime-island.mjs`、`runtime-view.mjs`），完整阅读源码，明确启动方式、参数与预期行为后逐一运行。
2. **窗口入口全覆盖**：以 1.4 的 `windows` 清单与 Tauri 窗口 label 清单为准（基线 10 个，见附录 A.3），逐一确认每个窗口在加载时是否存在 Console Error、Vue Warning、Unhandled Promise Rejection、白屏（`document.body` 可见文本为空且无 canvas/svg）。
3. runtime 脚本没覆盖到的窗口，用阶段七的 CDP 方式自行打开并检查，结果标注“补测”。仍无法打开的窗口记 `BLOCKED` 并说明原因。

---

## 阶段七：灵动岛动画专项 —— 浏览器层（Playwright + WebView2 CDP）

### 7.1 连接方式

1. 每个测试用例使用独立数据目录（0.6）。启动开发版 Tauri 前设置：
   ```powershell
   $port = 9222   # 先确认空闲，被占用则递增
   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$port"
   $env:WEBVIEW2_USER_DATA_FOLDER = "$AUDIT\webview2\<用例名>"
   # 再按 package.json 中的 tauri dev 脚本启动，并登记 PID
   ```
2. Playwright 使用 `chromium.connectOverCDP("http://127.0.0.1:$port")` 连接，按 URL/标题定位岛窗口与其他窗口。
3. 仓库未安装 Playwright 时，按 0.8 安装到 `$AUDIT\tools\`；临时测试脚本写在 `$AUDIT\adhoc\`。
4. 若仓库已有 `toHaveScreenshot` 基线，使用仓库基线比对；没有基线时，本次截图存为 `$AUDIT\shots\baseline-candidate\`，并在报告中注明“本次为首轮基线，未做差异比对”。

### 7.2 形态 × 状态矩阵（必须全部执行）

形态以 1.4 提取的形态清单为准（基线：悬浮胶囊、贴顶刘海、贴顶分层），**按此顺序**逐一测试。每种形态测试以下状态（以 1.4 提取的状态清单为准，至少包括）：

| 状态/操作 | 检查内容 |
| :--- | :--- |
| 收起 | 画布尺寸、岛外形边界、圆角/肩部是否完整 |
| 展开 | 最终尺寸、内容是否完整可见、无裁切/溢出 |
| 思考态 | 墨流是否按 7.3 正确裁切，信息文字是否清晰 |
| 收起→展开、展开→收起 | 动画期间每 16 ms 采样一次外形尺寸（`getBoundingClientRect` 或 SVG path 包围盒），检查是否有尺寸跳变（相邻两帧变化超过总变化量 30% 记为跳变）或反向回弹异常 |
| 快速重复切换 | 300 ms 内连续触发展开/收起 10 次，最终状态必须与最后一次操作一致，无卡死、无残影、无尺寸错乱 |
| 其他状态（通知脉冲、审批、错误等） | 进入与退出各一次，检查外形与内容 |

每个单元格记录：画布尺寸（宽×高）、最终状态、裁切边界、文字对比度（取前景色/背景色计算 WCAG 对比度，正文不低于 4.5:1，大字不低于 3:1）、按钮是否可点击（`elementFromPoint` 命中自身）、新增控制台错误数、截图路径。

### 7.3 思考态墨流检查

- **悬浮胶囊**：墨流不应被裁切出胶囊边界以外，也不应被错误截断。
- **贴顶刘海、贴顶分层**：必须使用 `#island-ink-notch-clip` 约束肩部和底角。检查方式：确认 DOM 中存在该 clipPath 且被墨流元素引用；截取左肩、右肩、底部（分层为左右底角）局部截图，确认墨流不越界。
- 网速、CPU、GPU、内存、徽标等信息必须渲染在墨流之上（比较 z-index/绘制顺序），且对比度满足 7.2 的要求。
- 记录具体尺寸与每张局部截图的路径。

### 7.4 分类矩阵

以 1.4 提取的分类清单为准（基线 7 个：应用、剪贴、翻译、中转、音频、控制、便签）。在**每种形态**的展开态下逐一切换分类：

- 检查切换后标题、内容区、焦点位置是否正确；
- 每个分类至少点击一个按钮，确认有响应（状态变化、事件发出或弹出对应窗口）；
- 切换过程中工具栏无布局偏移（对照 `verify-toolbar-zero-shift.mjs` 的容差）；
- 禁止只用一个 work fixture 代表全部分类。

### 7.5 主题、减弱动效与异常态

1. **主题**：以 1.4 提取的主题清单为准，每个主题至少在一种形态下完成收起/展开/思考态截图，检查 CSS 变量是否串台。
2. **减弱动效**：用 Playwright `page.emulateMedia({ reducedMotion: "reduce" })` 模拟系统 `prefers-reduced-motion`，并切换应用内的减弱动效开关，两者分别验证：动画时长缩短或取消、最终状态正确、无功能缺失。
3. **拖放与错误态**：模拟文件拖入岛（`DataTransfer` 派发 dragenter/dragover/drop），检查接收态、非法文件错误态、取消拖放的恢复。
4. **降级**：模拟 WebGL/backdrop-filter 不可用或数据源报错，检查降级渲染不报错。

### 7.6 浏览器层通过条件

所有形态都能完成收起/展开；无形状跳变、错误裁切、对比度不达标、按钮失效或新增页面错误；每一处截图基线差异都已逐条解释并标明“预期改动/疑似缺陷”。**不得以“看起来差不多”代替记录。**

---

## 阶段八：灵动岛与窗口层实机测试（winapp，已由 0.1 授权）

浏览器截图**不能**代替真实 DWM 窗口验收，本阶段必须执行。

1. 先运行 `winapp --help` 与 `winapp ui --help`，确认当前版本的参数，**以实际帮助为准**。
2. 用开发版或阶段十一产出的隔离便携版启动应用（数据目录按 0.6 隔离，**禁止**启动 `D:\apply\DesktopHub-Lite`），确保目标窗口在前台。
3. 使用 `winapp ui record --frames`（Windows.Graphics.Capture）逐帧录制，帧图保存到 `$AUDIT\shots\winapp\<形态>-<操作>\`。窗口外的浮层（菜单、弹窗、提示）使用 `--capture-screen`。
4. 检查项（三种形态各一轮）：
   - 展开→收起、收起→展开的外形连续性（逐帧比对外形，无跳帧、无闪烁、无黑底/白底帧）；
   - 真实透明窗口：岛外区域确实透明，无灰边、无阴影残留；
   - 原生裁切：窗口实际区域与视觉外形一致；
   - 鼠标命中区：在外形内、外形边缘外 2 px、透明区域分别发送点击/悬停，确认透明区域点击穿透、外形内可点击；
   - 外部拖放：从资源管理器拖文件到岛上，检查接收与错误态；
   - 光标躲避：鼠标移入时躲避行为与 `verify-cursor-dodge.mjs` 预期一致；
   - 高 DPI/多显示器：若 1.1 显示有多块屏或可调整缩放，在 100%/125%/150% 各验证一次形态与位置；只有一块屏且不可调整时，该项记 `MANUAL_REQUIRED` 并写明步骤。
5. 每项记录：帧图目录、异常帧编号、尺寸、结论。帧图难以判断时（边界形变、裁切越界、对比度），在报告中标记“需复核”，交由复核模型或主人确认，不得自行判 PASS。

---

## 阶段九：前后端契约与业务模块核查

### 9.1 Tauri 命令契约（双向）

以 1.4 提取的命令清单为准：

- **前端调用了但 Rust 未注册**的死命令：P0。
- **参数名不匹配**（Tauri 默认把 Rust 的 snake_case 参数映射为前端 camelCase；若命令使用了 `rename_all` 以其声明为准）：P0/P1。
- **Rust 注册了但前端从未调用**的孤儿命令：代码清理项（排除被集成脚本/外部进程调用的，需证据）。

### 9.2 Tauri 事件契约（双向）

- 前端 `listen` 了但 Rust 从未 `emit` 的事件：P1。
- Rust `emit` 了但无人监听的事件：清理项。
- 事件 payload 字段名在两端是否一致（抽查每个事件的结构体与 TS 类型）。

### 9.3 业务模块逐项清单

以 1.4 的 `features` 目录与 Rust 模块清单为准，**每个功能域都必须出现在报告中**。下列为基线功能域及必查点；新增功能域按阶段十二补充。每条结论附 `文件:行号` 证据，能用临时脚本或运行中的应用实测的必须实测。

1. **AI Agent 审批流 & Orca 生态**：`approvals/pipe.rs` 命名管道名与协议格式，与 `integrations/Connect-Approvals.ps1`、`integrations/codex.ps1`、`integrations/dsh-approvals/index.js`、`questions.js` 是否一致；用临时脚本向隔离实例的管道发送一条合法消息和一条畸形消息，检查审批弹窗（`ApprovalPrompt.vue`）、提问表单（`QuestionForm.vue`）的响应与容错；Orca 账号额度环与活动卡片（`orca_accounts.rs`、`OrcaAccountRing.vue`、`OrcaActivityCard.vue`、`wechat.rs`、`OrcaWechatPanel.vue`）在无网络、无本地 Orca 进程、空配置时是否会 panic 或卡死。
2. **音频混音与设备切换**：`audio.rs`、`AudioMixer.vue`、`mixerVisibility.ts`；设备轮询/变更监听、隐藏设备列表、配置档保存、音量边界（0 / 100）、无输出设备兜底。实测前按 0.6 备份音频状态，测试后恢复。物理拔插蓝牙耳机记 `MANUAL_REQUIRED`。
3. **剪贴板中心**：`clipboard.rs`、`clipboard_service.rs`、`ClipboardPopover.vue`、`format-json.ts`、`error-explanation.ts`；空文本、超大文本（≥5 MB）、非法 JSON、图片剪贴板、防循环监听。实测前备份剪贴板，测试后恢复。
4. **文件暂存架 & QuickLook**：`bar_drop.rs`、`file_shelf.rs`、`file_preview.rs`、`quick_look.rs`、`FileShelf.vue`、`QuickLookViewer.vue`；文件被删除/移动后的悬空路径、大文件预览截断、DOCX/代码/图片预览兜底（测试文件放在 `$AUDIT`）。
5. **OCR、翻译与桌面贴图**：`ocr.rs`、`translation.rs`、`pin_image.rs`、`image_preview.rs`、`capture_privacy.rs` 及对应窗口；空选区截图、断网翻译的错误提示、贴图缩放边界（`pinImageZoom.ts`）、防截屏标志位开关（winapp 截图验证是否真的被排除）。
6. **邮件验证码、便签与应用启动器**：`mail/`、`sticky_notes.rs`、`applications.rs`、`app_discovery.rs`、`launcher.rs`、`system_apps.rs`、`icons.rs`；未配置邮箱、便签多窗口持久化（隔离数据目录下创建→重启→恢复）、应用路径失效时的图标与启动错误处理。
7. **开发者与系统工具箱**：`port_sentinel.rs`、`task_runner.rs`、`app_pack.rs`、`pack_scripts.rs`、`adb.rs`、`peripherals.rs`、`telemetry.rs`、`exec.rs`；无 ADB 环境、对无权限端口的处理（只对测试自己拉起的进程测试结束功能）、子进程退出清理、遥测高频轮询的资源泄漏（结合阶段十的数据）。
8. **数据位置、配置迁移与便携模式**：`PORTABLE.md`、`data_location.rs`、`config_format.rs`、`config_transfer.rs`、`storage.rs`；在隔离目录中分别放入：旧版本配置样本（从 git 历史中取历史版本的默认配置或测试样本）、损坏 JSON、空文件，启动后检查迁移结果、回滚保护与错误提示；便携/普通模式切换。
9. **设置工作台**：以 1.4 提取的设置分区为准，每个分区修改一项→保存→重启隔离实例→确认生效；非法输入是否被拦截。
10. **全局快捷键、托盘、单实例与自启动**：快捷键注册冲突时的提示；托盘菜单每一项可用；重复启动时是否单实例；自启动开关只核查代码与注册逻辑，**不得**真的写入宿主机自启动项（若无法隔离，记 `MANUAL_REQUIRED`）。

---

## 阶段十：性能与稳定性

对隔离数据目录下运行的开发版或便携版实例自动采样：

1. **启动耗时**：从启动进程到岛窗口可见（winapp 或 CDP 检测到首帧），重复 3 次取中位数。
2. **静置资源**：静置 15 分钟，每 30 秒记录一次进程（含 WebView2 子进程）的 CPU、`WorkingSet64`、`HandleCount`、线程数：
   ```powershell
   Get-Process -Id <pids> | Select-Object Id, ProcessName, CPU, WorkingSet64, HandleCount, @{n='Threads';e={$_.Threads.Count}}
   ```
   内存或句柄数单调增长且 15 分钟增幅超过 20% 记为疑似泄漏（P1）。
3. **动画压力**：连续展开/收起 200 次后，再次采样资源，并确认岛的外形与状态仍然正确。
4. **强杀恢复**：在便签/设置写入过程中 `Stop-Process`（只针对台账内实例），重启后检查数据是否完整、配置是否损坏。
5. 结果写入报告“性能与稳定性”表，附原始采样 CSV 路径。

---

## 阶段十一：打包与便携运行（已由 0.1 授权）

1. **阅读 `scripts/package.ps1`**，列出完整打包步骤、参数、产物路径，确认**不会**自动上传、发版、签名推送或写入 `D:\apply\DesktopHub-Lite`；若会，跳过对应步骤或整体记 `BLOCKED`，并说明原因。
2. 确认磁盘剩余空间 ≥ 10 GB 后执行打包，记录耗时、退出码、产物文件列表与大小。
3. **便携独立运行**：把产物复制到 `$AUDIT\portable-smoke\`，按 `PORTABLE.md` 启动，确认配置在该目录内初始化、不写入宿主机 `%APPDATA%`（运行前后对比 `%APPDATA%` 下应用目录的修改时间）、岛窗口正常显示、无崩溃。随后可在此实例上执行阶段八、阶段十。
4. 测试完成后按台账结束进程，删除 `$AUDIT\portable-smoke\`（日志保留）。

---

## 阶段十二：新功能接入规则（保证以后任何新功能都能被本文档测到）

每次测试时，以 1.4 动态清单相对附录 A 基线（或上一次报告的清单）的“新增”项为输入，按下表**自动生成并执行**测试项。新增项无法套用下表任何一行时，必须读其源码判断类型，按最接近的一行执行，并在报告中说明归类理由。

| 新增类型 | 必须执行的测试 |
| :--- | :--- |
| 新 Tauri 命令 | 9.1 契约比对；用临时脚本或在应用中触发一次，分别传入正常参数与非法参数，确认不 panic、返回可读错误 |
| 新 Tauri 事件 | 9.2 契约比对；触发一次，确认前端收到且 payload 字段一致 |
| 新窗口（`src/windows/*.vue` 或新窗口 label） | 阶段六的加载检查；打开→操作→关闭→再打开；winapp 截图检查透明/裁切（若为透明窗口） |
| 新灵动岛形态 | 阶段七 7.2–7.6 全矩阵 + 阶段八全部检查项，与原有形态同等对待 |
| 新灵动岛状态 | 在每种形态下执行进入/退出、与相邻状态互相切换、快速重复切换；思考类状态执行 7.3 |
| 新灵动岛分类/模式 | 加入 7.4 分类矩阵；检查模式导航宽度预算（对照 `verify-modenav-width-budget.mjs`） |
| 新主题 | 加入 7.5 主题检查与 `verify-theme-separation.mjs` 的覆盖确认 |
| 新动画/过渡 | 7.2 逐帧尺寸采样、7.5 减弱动效、阶段八逐帧录制；检查只动画 transform/opacity 等合成属性（读样式源码为证） |
| 新设置项/分区 | 9.3 第 9 条：修改→保存→重启→生效；非法输入；配置迁移兼容（旧配置无此字段时的默认值） |
| 新 `features/` 功能域 | 在 9.3 增加一条：列出其 Rust 模块与 Vue 组件，覆盖空数据、无网络、权限不足、超大输入、依赖外部进程不存在五类异常 |
| 新 Rust 模块 | 3.2 单测有无统计；含外部 IO 的模块检查错误传播（无 `unwrap()`/`expect()` 落在用户可触达路径，附行号） |
| 新纯逻辑 TS 模块 | 3.1 覆盖缺口审计；用 `$AUDIT\adhoc\` 临时脚本做边界值冒烟 |
| 新 `scripts/` 脚本 | 阶段二语法校验 + 阶段四或阶段五执行 + 报告独立结果行 |
| 新集成（`integrations/*`） | 1.3 依赖检查、2.3 语法校验、与 Rust 端协议一致性核对 |
| 新 Tauri 权限 | 2.4 权限最小化审计 |
| 新外部依赖 | 2.4 依赖安全审计；检查是否混入生产包体积异常 |

报告中必须有“新功能覆盖”一节，逐个列出新增项、归类、执行的测试与结果。**新增项一律不得以“文档未提及”为由跳过。**

---

## 阶段十三：判定标准

| 判定 | 条件 |
| :--- | :--- |
| `NO-GO（禁止发布）` | 存在任一 P0；或类型检查/前端构建/`cargo check`/`cargo test`/打包任一 FAIL；或浏览器层任一形态无法完成收起/展开；或测试造成了宿主机数据污染 |
| `CONDITIONAL GO（带条件通过）` | 无 P0，但存在 P1、FLAKY，或存在未完成的 MANUAL_REQUIRED / BLOCKED 项；必须列出放行前需完成的条件 |
| `GO（可发布）` | 无 P0/P1；全部自动化项为 PASS 或有据可查的 SKIPPED_WITH_REASON；阶段七、阶段八无未解释差异 |

缺陷级别：

- **P0**：崩溃/panic、死命令、数据丢失或损坏、污染用户数据、核心功能（岛展开/收起、审批）不可用。
- **P1**：功能错误、参数/事件不匹配、资源泄漏、形状跳变/错误裁切、按钮失效、对比度不达标。
- **P2**：降级体验差、错误提示不清晰、clippy 警告、生产包混入开发文件。
- **P3**：代码清理项、体积优化、文档过期。

---

## 阶段十四：强制测试报告输出格式（必须严格按此模板交付）

报告保存为 `$AUDIT\report.md`，并在回复中给出完整内容。不允许省略任何表格，不允许用“其余正常”敷衍。

```markdown
# DesktopHub-Lite 全量测试报告

## 1. 测试结论与总览
- **测试时间**：YYYY-MM-DD HH:MM ~ HH:MM
- **分支 / Commit**：`<branch>` / `<full hash>`（工作区是否干净：是/否）
- **工具链版本**：Node / pnpm / rustc / cargo / PowerShell / winapp
- **测试环境**：Windows 版本、显示器数量与分辨率/缩放
- **审计目录**：`$AUDIT` 实际路径
- **总体判定**：`GO` / `CONDITIONAL GO` / `NO-GO`（附判定依据，对照阶段十三）
- **统计汇总**：PASS X / FAIL X / FLAKY X / BLOCKED X / SKIPPED_WITH_REASON X / MANUAL_REQUIRED X / 未执行 X

## 2. 缺陷清单（按 P0 > P1 > P2 > P3 排序）
> 每条：编号、级别、模块/脚本、复现命令或步骤、原始关键报错输出（禁止改写）、截图/帧图路径、疑似根因 `文件:行号`、修复建议。

## 3. 动态清单对比
| 类别 | 基线数量 | 实际数量 | 新增 | 删除 |
| :--- | :--- | :--- | :--- | :--- |

## 4. 新功能覆盖（阶段十二）
| 新增项 | 归类 | 执行的测试 | 状态 | 证据/日志 |
| :--- | :--- | :--- | :--- | :--- |

## 5. 全量脚本与门禁执行明细表（必须包含 1.4 清单中全部 scripts/ 文件 + 静态检查 + 单测）
| 阶段 | 检查项 / 文件路径 | 实际执行命令 | 退出码 | 耗时 | 状态 | 关键输出摘要 / 日志路径 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |

## 6. 灵动岛浏览器层结果（阶段七）
### 6.1 形态 × 状态矩阵
| 形态 | 状态/操作 | 画布尺寸 | 最终状态 | 裁切边界 | 最低对比度 | 按钮可点 | 新增错误 | 截图 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
### 6.2 思考态墨流（含 `#island-ink-notch-clip` 检查与局部截图路径）
### 6.3 分类矩阵（形态 × 分类：标题/内容/焦点/按钮响应/零偏移）
### 6.4 主题、减弱动效、拖放与降级
### 6.5 截图基线差异（逐条：差异位置、像素比例、解释、预期改动/疑似缺陷）

## 7. 实机窗口层结果（阶段八）
| 形态 | 检查项 | 帧图目录 | 异常帧 | 尺寸 | 结论 |
| :--- | :--- | :--- | :--- | :--- | :--- |

## 8. 契约与业务模块
- **命令契约**：死命令 / 参数不匹配 / 孤儿命令
- **事件契约**：无发送者事件 / 无监听者事件 / payload 不一致
- **业务模块**：每个功能域一行，分“实测结论”“代码审计结论（附 文件:行号）”两栏

## 9. 静态、安全与洁净度
- 类型检查是否覆盖 .vue、Lint、`cargo fmt`、clippy 统计
- 依赖安全（pnpm audit / cargo audit）、Tauri 权限最小化、CSP
- 生产包洁净度（逐个开发/实验文件的检查结果）
- 测试覆盖缺口：未覆盖的纯逻辑 TS 模块、无单测的 Rust 模块

## 10. 性能与稳定性（阶段十）
启动耗时中位数、静置 15 分钟资源曲线摘要（附 CSV 路径）、动画压力前后对比、强杀恢复结果

## 11. 打包与便携运行（阶段十一）
产物列表与大小、便携运行结果、`%APPDATA%` 是否被写入

## 12. 待人工验收清单（MANUAL_REQUIRED）
> 只列确实无法自动化的项（物理设备拔插、真实全屏游戏不抢焦点、单屏环境下的多屏/多 DPI、主观视觉评审等），每项写明操作步骤与预期结果。

## 13. 未执行项与需复核项
逐项列出未执行原因；列出需复核模型或主人确认的截图/帧图。

## 14. 环境清理确认
- 进程台账中的进程是否全部结束：是/否（列出 PID）
- 端口是否全部释放：是/否
- 剪贴板、音频状态是否已恢复：是/否
- `git status --porcelain` 前后是否一致：是/否（附差异）
- 宿主机 `%APPDATA%` 是否未被写入：是/否
- 审计目录：`$AUDIT` 实际路径
```

---

## 阶段十五：环境清理

1. 按进程台账结束全部测试进程，确认端口释放。
2. 恢复剪贴板与音频状态。
3. 执行 `git status --porcelain > "$AUDIT\git-status-after.txt"`，与测试前对比。
4. 删除 `$AUDIT\portable-smoke\` 等临时运行目录与隔离数据目录；保留日志、截图、报告。
5. 清除本次设置的环境变量（`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS`、`WEBVIEW2_USER_DATA_FOLDER` 及数据目录相关变量）。

---

## 附录 A：2026-12 基线快照（仅用于对比新增/删除，测试范围以动态清单为准）

### A.1 `scripts/` 基线（22 个）

- PowerShell / Rust（5）：`package.ps1`、`verify-core.ps1`、`verify-native-tools.ps1`、`verify-motion-runtime.ps1`、`verify-motion-runtime.rs`
- `verify-*.mjs`（14）：

| 脚本 | 负责领域 | 特别注意 |
| :--- | :--- | :--- |
| `verify-state.mjs` | 全局状态机与核心状态流转（约 150 KB） | 记录子用例明细与耗时，超时至少 600 s |
| `verify-island-physics.mjs` | 灵动岛物理引擎与弹簧参数 | 数值稳定性与边界态 |
| `verify-island-workflows.mjs` | 灵动岛核心交互工作流 | 各模式展开/收起链路 |
| `verify-island-fallbacks.mjs` | 灵动岛异常与降级兜底 | 降级渲染是否报错 |
| `verify-cursor-dodge.mjs` | 光标躲避算法与边界 | 对照 `cursorDodge.ts` 与 `cursor_dodge.rs` |
| `verify-notch-svg.mjs` | 刘海/胶囊 SVG 路径几何 | 路径闭合与尺寸断点 |
| `verify-toolbar-zero-shift.mjs` | 工具栏切换零布局偏移 | 像素偏移容差 |
| `verify-modenav-width-budget.mjs` | 模式导航宽度预算 | 超宽截断/溢出 |
| `verify-motion-runtime.mjs` | 动效运行时约束 | 是否与 `.ps1` 联动 |
| `verify-crystal-backdrop-tone.mjs` | 液态玻璃背景采样与明暗对比 | 深浅背景切换一致性 |
| `verify-theme-separation.mjs` | 主题样式隔离 | CSS 变量串台 |
| `verify-settings-workbench.mjs` | 设置工作台交互与配置项 | 各分区渲染与保存 |
| `verify-agent-settings.mjs` | AI Agent / 审批 / Orca 设置 | 审批与账号配置联动 |
| `verify-sticky-quicklook.mjs` | 便签与 QuickLook | 多窗口状态与关闭逻辑 |

- `runtime-*.mjs`（3）：`runtime-smoke.mjs`、`runtime-island.mjs`、`runtime-view.mjs`

### A.2 已知开发/实验文件（必须确认未混入生产包）

- `src/components/liquid/test/` 下的 15 个测试组件（如 `LiquidGlassTestLab`、`GlassCardPopupLab`、`CausticBackdropTest`、`IslandLiquidChargeDemo` 等）
- `src/components/GsapShowcase.vue`
- `motion-study.html`
- `src/mock/` 下的测试数据和图标
- `src/windows/BrowserPreview.vue`

### A.3 窗口入口基线（10 个）

`BarWindow.vue`、`BrowserPreview.vue`、`CaptureOverlay.vue`、`ImagePreviewWindow.vue`、`PinImageWindow.vue`、`PopWindow.vue`、`QuickLookWindow.vue`、`SettingsWindowRoot.vue`、`StickyNoteWindow.vue`、`TranslationWindow.vue`

### A.4 已知缺少单测的纯逻辑 TS 模块

- `src/features/island/`：`notchPath.ts`、`cursorDodge.ts`、`modeNavBudget.ts`、`motionEnvelope.ts`、`dismissGesture.ts`、`capsuleLayoutRules.ts`、`capsuleVisibility.ts`、`contextMenuPosition.ts`、`notificationPulse.ts`、`orcaActivity.ts`、`telemetryReadout.ts`
- `src/features/audio/mixerVisibility.ts`
- `src/features/clipboard/format-json.ts`、`error-explanation.ts`
- `src/features/files/fileDropState.ts`、`filePreviewFormat.ts`、`shelf.ts`
- `src/features/pack/portSentinelLogic.ts`
- `src/features/sticky/stickyCycle.ts`
- `src/features/translation/languageDetect.ts`
- `src/windows/pinImageZoom.ts`
- 已有测试：`src/features/pack/useTaskRunner.test.mjs`

### A.5 必须说明单测情况的核心 Rust 模块

`approvals/orca.rs`、`approvals/pipe.rs`、`data_location.rs`、`config_format.rs`、`cursor_dodge.rs`、`clipboard_service.rs`、`audio.rs`、`mail/`、`ocr.rs`、`port_sentinel.rs`、`telemetry.rs`

### A.6 灵动岛基线

- 形态（3）：悬浮胶囊、贴顶刘海、贴顶分层
- 分类（7）：应用、剪贴、翻译、中转、音频、控制、便签
- 主题（4）：Midnight、Crystal、Bold、Structural
- 墨流裁切：贴顶刘海与贴顶分层使用 `#island-ink-notch-clip`

> 每次完整测试结束后，若动态清单与本附录不一致，在报告第 3 节列出差异，供主人决定是否更新本附录。附录过期不影响测试范围。
