param(
    [ValidateSet('release', 'debug')][string]$Profile = 'release',
    [ValidateSet('real', 'synthetic')][string]$DataMode = 'real',
    [string]$RealDataDir = '',
    [switch]$SkipBuild,
    [int]$Port = 0,
    [string]$Scenarios = 'all', # 可选逗号分隔：S0,S1,S1B,S2,S3,S4,S5,S6,S7,S8,S9,S10,S11,S12,S13（也支持 S1_EXPAND_COLLAPSE_TABS,MEETING_MODE,STAGGER_ALL_LISTS,EXPENSES_CHART_SCROLL,EXTENDED）
    [string]$WorkRoot = 'D:\codex\DesktopHub-work'
)
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$nativeDir = Join-Path $projectRoot 'src-tauri'
$env:CARGO_HOME = Join-Path $WorkRoot 'rust\cargo'
$env:RUSTUP_HOME = Join-Path $WorkRoot 'rust\rustup'
$env:CARGO_TARGET_DIR = Join-Path $WorkRoot 'rust\target'

# 定位本地 Rust 工具链（优先 GNU，其次 MSVC，与 package.ps1 保持一致）
$gnuToolchain = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-gnu'
$llvmBin = Join-Path $WorkRoot 'build-tools\llvm-mingw-20261104-msvcrt-x86_64\bin'
$msvcBin = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-msvc\bin'
$cargoExe = Join-Path $env:CARGO_HOME 'bin\cargo.exe'
if ((Test-Path -LiteralPath (Join-Path $gnuToolchain 'bin\rustc.exe')) -and (Test-Path -LiteralPath "$llvmBin\x86_64-w64-mingw32-gcc.exe")) {
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$llvmBin\x86_64-w64-mingw32-gcc.exe"
    $env:RUSTFLAGS = '-C link-self-contained=yes'
    $env:PATH = "$llvmBin;$($gnuToolchain)\bin;$env:CARGO_HOME\bin;$env:PATH"
} elseif ((Test-Path -LiteralPath (Join-Path $msvcBin 'cargo.exe')) -and (Test-Path -LiteralPath (Join-Path $msvcBin 'rustc.exe'))) {
    $env:RUSTC = Join-Path $msvcBin 'rustc.exe'
    $cargoExe = Join-Path $msvcBin 'cargo.exe'
    $env:PATH = "$msvcBin;$env:CARGO_HOME\bin;$env:PATH"
    if (-not $env:RC -and -not (Get-Command 'rc.exe' -ErrorAction SilentlyContinue)) {
        $kitsBin = 'C:\Program Files (x86)\Windows Kits\10\bin'
        if (Test-Path -LiteralPath $kitsBin) {
            $rcExe = Get-ChildItem -LiteralPath $kitsBin -Directory |
                Where-Object { $_.Name -match '^10\.' } |
                Sort-Object Name -Descending |
                ForEach-Object { Join-Path $_.FullName 'x64\rc.exe' } |
                Where-Object { Test-Path -LiteralPath $_ } |
                Select-Object -First 1
            if ($rcExe) { $env:RC = $rcExe }
        }
    }
}

$exePath = Join-Path $env:CARGO_TARGET_DIR "$Profile\desktophub-lite.exe"

if (-not $SkipBuild) {
    Write-Output "[QA] 构建前端产物..."
    Push-Location $projectRoot
    try {
        & pnpm run build
        if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
        $distDir = if ($env:HUB_LITE_OUT_DIR) { (Resolve-Path -LiteralPath $env:HUB_LITE_OUT_DIR).Path } else { Join-Path $WorkRoot 'desktophub-lite-dist' }
        $relativeDist = [System.IO.Path]::GetRelativePath($nativeDir, $distDir).Replace('\', '/')
        $env:TAURI_CONFIG = @{ build = @{ frontendDist = $relativeDist } } | ConvertTo-Json -Compress
        Write-Output "[QA] 编译 Rust 可执行文件（$Profile）..."
        $cargoArgs = @('build', '--offline', '--locked', '--manifest-path', (Join-Path $nativeDir 'Cargo.toml'))
        if ($Profile -eq 'release') { $cargoArgs += '--release' }
        & $cargoExe @cargoArgs
        if ($LASTEXITCODE -ne 0) { throw 'Rust 编译失败' }
    } finally {
        Pop-Location
    }
}

if (!(Test-Path -LiteralPath $exePath)) {
    throw "未找到可执行文件：$exePath（请移除 -SkipBuild 重新编译）"
}

# 若未显式指定端口，则自动从系统分配空闲本地端口，避免与 9222 等常用调试端口冲突
if ($Port -le 0) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $Port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $listener.Stop()
}

# 准备完全隔离的沙箱数据目录与 WebView2 用户数据目录（严禁修改用户真实数据或干扰日常版）
$sandboxRoot = Join-Path $WorkRoot 'qa-sandbox'
$sandboxWebView = Join-Path $sandboxRoot 'ebwebview'
New-Item -ItemType Directory -Path $sandboxWebView -Force | Out-Null
$capturePy = Join-Path $PSScriptRoot 'qa-desktop-capture.py'

if ($DataMode -eq 'real') {
    if (-not $RealDataDir) {
        $ptrPath = Join-Path $env:LOCALAPPDATA 'com.desktophub.lite\data-location.json'
        if (Test-Path -LiteralPath $ptrPath) {
            try {
                $ptr = Get-Content -LiteralPath $ptrPath -Raw | ConvertFrom-Json
                if ($ptr.sharedDataDir) { $RealDataDir = [string]$ptr.sharedDataDir }
            } catch {}
        }
        if (-not $RealDataDir) { $RealDataDir = 'D:\DesktopHub-Data' }
    }
    $sandboxData = Join-Path $sandboxRoot 'real-data-mirror'
    $mirrorReq = @{ id = 1; cmd = 'prepare_real_mirror'; params = @{ sourceDir = $RealDataDir; mirrorDir = $sandboxData } } | ConvertTo-Json -Compress
    $mirrorRes = ($mirrorReq + "`n" + '{"id":2,"cmd":"quit"}' + "`n") | & python -u $capturePy | Select-Object -First 1
    Write-Output "[QA] 真实数据安全镜像已就绪（源目录零写入）: $mirrorRes"
} else {
    $sandboxData = Join-Path $sandboxRoot 'data'
    if (Test-Path -LiteralPath $sandboxData) { Remove-Item -LiteralPath $sandboxData -Recurse -Force }
    New-Item -ItemType Directory -Path $sandboxData -Force | Out-Null
    $fixtureReq = @{ id = 1; cmd = 'generate_fixtures'; params = @{ dataDir = $sandboxData } } | ConvertTo-Json -Compress
    $fixtureRes = ($fixtureReq + "`n" + '{"id":2,"cmd":"quit"}' + "`n") | & python -u $capturePy | Select-Object -First 1
    Write-Output "[QA] 合成夹具已就绪: $fixtureRes"
}

$dateDir = Get-Date -Format 'yyyy-MM-dd'
$timeStamp = Get-Date -Format 'HHmmss'
$reportRoot = Join-Path $WorkRoot 'qa-reports'
$reportDir = Join-Path $reportRoot "$dateDir\$timeStamp"
New-Item -ItemType Directory -Path $reportDir -Force | Out-Null

# 注入隔离 QA 环境变量并启动独立子进程
$prevQa = $env:DESKTOPHUB_LITE_QA
$prevData = $env:DESKTOPHUB_LITE_DATA
$prevWv2Data = $env:WEBVIEW2_USER_DATA_FOLDER
$prevWv2Args = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$qaProc = $null
try {
    $env:DESKTOPHUB_LITE_QA = '1'
    $env:DESKTOPHUB_LITE_DATA = $sandboxData
    $env:WEBVIEW2_USER_DATA_FOLDER = $sandboxWebView
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = "--remote-debugging-port=$Port --remote-debugging-address=127.0.0.1"
    Write-Output "[QA] 启动隔离 QA 进程（CDP 端口 $Port）: $exePath"
    $qaProc = Start-Process -FilePath $exePath -PassThru -WorkingDirectory (Split-Path -Parent $exePath)
    Write-Output "[QA] QA 进程 PID=$($qaProc.Id)（日常版完全不受影响）"

    & node (Join-Path $PSScriptRoot 'qa-desktop-runner.mjs') `
        --pid $qaProc.Id `
        --port $Port `
        --report-dir $reportDir `
        --scenarios $Scenarios `
        --data-dir $sandboxData `
        --data-mode $DataMode
    $runnerExit = $LASTEXITCODE
    Write-Output "[QA] 报告目录：$reportDir"
    # 自动登记测试结果到 qa-reports\INDEX.md，按测试日期长期留痕
    $reportJsonPath = Join-Path $reportDir 'qa-report.json'
    if (Test-Path -LiteralPath $reportJsonPath) {
        try {
            $rj = Get-Content -LiteralPath $reportJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
            $indexPath = Join-Path $reportRoot 'INDEX.md'
            if (!(Test-Path -LiteralPath $indexPath)) {
                $header = @(
                    '# DesktopHub-Lite 实机全量测试归档索引',
                    '',
                    '> 规则：所有实机测试报告统一按测试日期 `<YYYY-MM-DD>\<HHmmss>\` 归档保存；凡出现漏检问题必须先复盘更新 `SKILL.md` 进化日志与防线后再修复代码。',
                    '',
                    '| 日期 | 时间 | 模式 | 总体结论 | 账实违规数 | 量尺异常页 | 真视频数 | 报告路径 |',
                    '| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |'
                ) -join "`r`n"
                Set-Content -LiteralPath $indexPath -Value $header -Encoding UTF8
            }
            $overall = ([string]$rj.overall).ToUpper()
            $contractCount = if ($rj.contractViolations) { @($rj.contractViolations).Count } else { 0 }
            $auditFlagged = if ($rj.uiAudits) { (@($rj.uiAudits) | Where-Object { [int]$_.totalIssues -gt 0 }).Count } else { 0 }
            $videoCount = if ($rj.videos) { @($rj.videos).Count } else { 0 }
            $relPath = "$dateDir/$timeStamp/qa-summary.md"
            $row = "| $dateDir | $($timeStamp.Insert(4, ':').Insert(2, ':')) | $DataMode | $overall | $contractCount | $auditFlagged | $videoCount | [$relPath]($relPath) |"
            Add-Content -LiteralPath $indexPath -Value $row -Encoding UTF8
            Write-Output "[QA] 已登记至总索引：$indexPath"
        } catch {
            Write-Warning "[QA] 写入 INDEX.md 失败：$($_.Exception.Message)"
        }
    }
    exit $runnerExit
} finally {
    $env:DESKTOPHUB_LITE_QA = $prevQa
    $env:DESKTOPHUB_LITE_DATA = $prevData
    $env:WEBVIEW2_USER_DATA_FOLDER = $prevWv2Data
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $prevWv2Args
    if ($qaProc -and -not $qaProc.HasExited) {
        Write-Output "[QA] 清理本次启动的 QA 进程 PID=$($qaProc.Id)"
        Stop-Process -Id $qaProc.Id -Force -ErrorAction SilentlyContinue
    }
}
