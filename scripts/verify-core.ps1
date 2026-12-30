# 隔离验证持久化和配置格式；只使用 D 盘临时样例，不启动桌面程序。
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$target = 'D:\codex\DesktopHub-work\core-check'
New-Item -ItemType Directory -Path (Join-Path $target 'src') -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $project 'src-tauri\src\storage.rs') -Destination (Join-Path $target 'src\storage.rs')
$source = '#![allow(dead_code)]' + "`n" + '#[macro_export] macro_rules! log_warn { ($($arg:tt)*) => {{ let _ = format_args!($($arg)*); }}; }' + "`npub mod storage;`n"
if (Test-Path (Join-Path $project 'src-tauri\src\config_format.rs')) {
    function Section([string]$Text, [string]$Start, [string]$End) {
        $from = $Text.IndexOf($Start, [StringComparison]::Ordinal)
        if ($from -lt 0) { throw "源码起始标记不存在：$Start" }
        $to = if ($End) { $Text.IndexOf($End, $from, [StringComparison]::Ordinal) } else { $Text.Length }
        if ($to -lt $from) { throw "源码结束标记不存在：$End" }
        $Text.Substring($from, $to - $from)
    }
    $apps = Get-Content (Join-Path $project 'src-tauri\src\applications.rs') -Raw
    $appearance = Get-Content (Join-Path $project 'src-tauri\src\desktop_features.rs') -Raw
    $source += "mod applications { use serde::{Deserialize, Serialize};`n" + (Section $apps 'pub const CONFIG_FILE' 'fn cat(') + "`n}`n"
    $source += "mod desktop_features { use serde::{Deserialize, Serialize};`n" + (Section $appearance '#[derive(Clone, Debug, Deserialize, Serialize)]' '#[tauri::command]') + "`n" + (Section $appearance '// === STARTUP_CORE_START ===' '// === STARTUP_CORE_END ===') + "`n}`n"
    Copy-Item (Join-Path $project 'src-tauri\src\state.rs') (Join-Path $target 'src\state.rs')
    Copy-Item (Join-Path $project 'src-tauri\src\config_format.rs') (Join-Path $target 'src\config_format.rs')
    $telemetry = Get-Content (Join-Path $project 'src-tauri\src\telemetry.rs') -Raw
    # 核心段里夹着一个 #[tauri::command] 读快照命令；核验工程不依赖 tauri，去掉属性后按普通函数编译。
    $telemetryCheck = ((Section $telemetry 'use serde' '/// 启动后台每秒按需遥测线程') -replace '(?m)^#\[tauri::command\]\r?\n', '') + "`n" + (Section $telemetry '// === TESTS ===' '')
    $telemetryCheck | Set-Content (Join-Path $target 'src\telemetry.rs') -Encoding utf8
    $dataLoc = Get-Content (Join-Path $project 'src-tauri\src\data_location.rs') -Raw
    $dataLocCore = (Section $dataLoc '//! 数据目录定位' '// === TAURI_COMMANDS ===') + "`n" + (Section $dataLoc '// === TESTS ===' '')
    $dataLocCore | Set-Content (Join-Path $target 'src\data_location.rs') -Encoding utf8
    $ocr = Get-Content (Join-Path $project 'src-tauri\src\ocr.rs') -Raw
    $ocrCore = (Section $ocr '//! 屏幕截图捕获' '// === TAURI_COMMANDS ===') + "`n" + (Section $ocr '// === TESTS ===' '')
    $ocrCore | Set-Content (Join-Path $target 'src\ocr.rs') -Encoding utf8
    $discovery = Get-Content (Join-Path $project 'src-tauri\src\app_discovery.rs') -Raw
    $discoveryCore = (Section $discovery '//! 新安装应用增量发现' '// === TAURI_COMMANDS ===') + "`n" + (Section $discovery '// === TESTS ===' '')
    $discoveryCore | Set-Content (Join-Path $target 'src\app_discovery.rs') -Encoding utf8
    $launcher = Get-Content (Join-Path $project 'src-tauri\src\launcher.rs') -Raw
    $launcherCore = (Section $launcher '// === EXISTS_CORE_START ===' '// === EXISTS_CORE_END ===') + "`n" + (Section $launcher '// === TESTS ===' '')
    $launcherCore | Set-Content (Join-Path $target 'src\launcher.rs') -Encoding utf8
    $orcaAccounts = Get-Content (Join-Path $project 'src-tauri\src\orca_accounts.rs') -Raw
    $orcaAccountsCore = (Section $orcaAccounts '// === CORE_START ===' '// === TAURI_COMMANDS ===') + "`n" + (Section $orcaAccounts '// === TESTS ===' '')
    $orcaAccountsCore | Set-Content (Join-Path $target 'src\orca_accounts.rs') -Encoding utf8
    $cursorDodge = Get-Content (Join-Path $project 'src-tauri\src\cursor_dodge.rs') -Raw
    $cursorDodgeCore = (Section $cursorDodge '// === CORE_START ===' '// === CORE_END ===') + "`n" + (Section $cursorDodge '// === TESTS ===' '')
    $cursorDodgeCore | Set-Content (Join-Path $target 'src\cursor_dodge.rs') -Encoding utf8
    $barDrop = Get-Content (Join-Path $project 'src-tauri\src\bar_drop.rs') -Raw
    $barDropCore = (Section $barDrop '// === CORE_START ===' '// === CORE_END ===') + "`n" + (Section $barDrop '// === TESTS ===' '')
    $barDropCore | Set-Content (Join-Path $target 'src\bar_drop.rs') -Encoding utf8
    $flclashSrcDir = Join-Path $project 'src-tauri\src\flclash'
    $flclashDstDir = Join-Path $target 'src\flclash'
    Remove-Item -LiteralPath (Join-Path $target 'src\flclash.rs') -Force -ErrorAction SilentlyContinue
    New-Item -ItemType Directory -Path $flclashDstDir -Force | Out-Null
    foreach ($file in @('model.rs', 'rules.rs', 'discovery.rs', 'pool_script.rs', 'tests.rs')) {
        Copy-Item -LiteralPath (Join-Path $flclashSrcDir $file) -Destination (Join-Path $flclashDstDir $file) -Force
    }
    $flclashMod = Get-Content -LiteralPath (Join-Path $flclashSrcDir 'mod.rs') -Raw
    $flclashModCore = "mod discovery;`nmod health;`nmod model;`nmod pool_script;`nmod rules;`nmod runtime;`n#[cfg(test)]`nmod tests;`n`npub use discovery::*;`npub use health::*;`npub use model::*;`npub use pool_script::*;`npub use rules::*;`npub use runtime::*;`n`n" + (Section $flclashMod 'pub const ROUTING_FILE' '/// 推送给主窗口的分流健康与请求报错事件名。')
    $flclashModCore | Set-Content -LiteralPath (Join-Path $flclashDstDir 'mod.rs') -Encoding utf8
    $flclashHealth = Get-Content -LiteralPath (Join-Path $flclashSrcDir 'health.rs') -Raw
    $flclashHealthCore = "use std::collections::{HashMap, HashSet, VecDeque};`nuse super::pool_script::{pick_auto_node_for_profile, sanitize_profile_prefix};`nuse super::*;`n`n" + (Section $flclashHealth '/// 兼容解析 SQLite' 'pub(super) fn emit_routing_health_if_changed(')
    $flclashHealthCore | Set-Content -LiteralPath (Join-Path $flclashDstDir 'health.rs') -Encoding utf8
    $flclashRuntime = Get-Content -LiteralPath (Join-Path $flclashSrcDir 'runtime.rs') -Raw
    $flclashRuntimeCore = "use std::collections::{HashMap, HashSet};`nuse super::*;`n`n" + (Section $flclashRuntime '/// 主流浏览器进程名白名单' '/// 启动后台本机回环 HTTP 规则源') + "`n" + (Section $flclashRuntime 'pub(super) fn parse_rule_route(' '#[cfg(windows)]')
    $flclashRuntimeCore | Set-Content -LiteralPath (Join-Path $flclashDstDir 'runtime.rs') -Encoding utf8
    $source += "mod state; mod config_format; mod telemetry; mod data_location; mod ocr; mod app_discovery; mod launcher; mod orca_accounts; mod cursor_dodge; mod bar_drop; mod flclash;`n"
}
$source | Set-Content (Join-Path $target 'src\lib.rs') -Encoding utf8
@'
[package]
name = "desktophub-core-check"
version = "0.0.0"
edition = "2021"
[dependencies]
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
'@ | Set-Content (Join-Path $target 'Cargo.toml') -Encoding utf8
$env:CARGO_HOME = 'D:\codex\DesktopHub-work\rust\cargo'
$env:RUSTUP_HOME = 'D:\codex\DesktopHub-work\rust\rustup'
$env:CARGO_TARGET_DIR = 'D:\codex\DesktopHub-work\rust\target'
$env:HUB_LITE_TEST_ROOT = Join-Path $target 'fixtures'
$gnuBin = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-gnu\bin'
$msvcBin = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-msvc\bin'
$nativeLinker = 'D:\codex\DesktopHub-work\build-tools\llvm-mingw-20261104-msvcrt-x86_64\bin'
if ((Test-Path (Join-Path $gnuBin 'rustc.exe')) -and (Test-Path (Join-Path $nativeLinker 'x86_64-w64-mingw32-gcc.exe'))) {
    $env:RUSTC = Join-Path $gnuBin 'rustc.exe'
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = Join-Path $nativeLinker 'x86_64-w64-mingw32-gcc.exe'
    $env:RUSTFLAGS = '-C link-self-contained=yes'
    $env:PATH = "$gnuBin;$nativeLinker;$env:PATH"
    $cargoExe = Join-Path $gnuBin 'cargo.exe'
} elseif (Test-Path (Join-Path $msvcBin 'rustc.exe')) {
    $env:RUSTC = Join-Path $msvcBin 'rustc.exe'
    $env:PATH = "$msvcBin;$env:PATH"
    $cargoExe = Join-Path $msvcBin 'cargo.exe'
} else {
    $env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
    $cargoExe = Join-Path $env:CARGO_HOME 'bin\cargo.exe'
}
& $cargoExe test --offline --manifest-path (Join-Path $target 'Cargo.toml')
exit $LASTEXITCODE
