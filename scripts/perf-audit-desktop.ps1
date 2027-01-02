param(
    [ValidateSet('release', 'debug')][string]$Profile = 'release',
    [ValidateSet('real', 'synthetic')][string]$DataMode = 'real',
    [string]$RealDataDir = '',
    [switch]$SkipBuild,
    [switch]$SkipFrontendBuild,
    [int]$Port = 0,
    [string]$Scenarios = 'all',
    [switch]$SaveTraces,
    [string]$WorkRoot = 'D:\codex\DesktopHub-work'
)
$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$nativeDir = Join-Path $projectRoot 'src-tauri'
$env:CARGO_HOME = Join-Path $WorkRoot 'rust\cargo'
$env:RUSTUP_HOME = Join-Path $WorkRoot 'rust\rustup'
$env:CARGO_TARGET_DIR = Join-Path $WorkRoot 'rust\target'

# 定位本地 Rust 工具链（优先 GNU，其次 MSVC，与 scripts/qa-desktop.ps1 保持一致）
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
    Push-Location $projectRoot
    try {
        if (-not $SkipFrontendBuild) {
            Write-Output "[perf-desktop] 构建前端产物..."
            & pnpm run build
            if ($LASTEXITCODE -ne 0) { throw '前端构建失败' }
        } else {
            Write-Output "[perf-desktop] 跳过前端构建，直接复用现有 dist..."
        }
        $distDir = if ($env:HUB_LITE_OUT_DIR) { (Resolve-Path -LiteralPath $env:HUB_LITE_OUT_DIR).Path } else { Join-Path $WorkRoot 'desktophub-lite-dist' }
        # 兼容跨盘符 worktree（如 C:\ worktree 引用 D:\ dist）：
        # Tauri 对包含盘符的绝对路径 frontendDist 会误当作 URL/file:// 而不嵌入为 http://tauri.localhost/ 资产；
        # 若跨盘符导致 GetRelativePath 返回绝对路径，则把 dist 镜像到 $nativeDir 下临时目录再以纯相对路径嵌入。
        $rawRelDist = [System.IO.Path]::GetRelativePath($nativeDir, $distDir).Replace('\', '/')
        $stageDistDir = ''
        if ([System.IO.Path]::IsPathRooted($rawRelDist)) {
            $stageDistDir = Join-Path $nativeDir '.perf-dist-stage'
            if (Test-Path -LiteralPath $stageDistDir) {
                Remove-Item -LiteralPath $stageDistDir -Recurse -Force -ErrorAction SilentlyContinue
            }
            Copy-Item -LiteralPath $distDir -Destination $stageDistDir -Recurse -Force
            $relativeDist = '.perf-dist-stage'
        } else {
            $relativeDist = $rawRelDist
        }
        $env:TAURI_CONFIG = @{ build = @{ frontendDist = $relativeDist } } | ConvertTo-Json -Compress
        Write-Output "[perf-desktop] 编译 Rust 可执行文件（$Profile），嵌入 frontendDist=$relativeDist..."
        $cargoArgs = @('build', '--offline', '--locked', '--manifest-path', (Join-Path $nativeDir 'Cargo.toml'))
        if ($Profile -eq 'release') { $cargoArgs += '--release' }
        try {
            & $cargoExe @cargoArgs
            if ($LASTEXITCODE -ne 0) { throw 'Rust 编译失败' }
        } finally {
            if ($stageDistDir -and (Test-Path -LiteralPath $stageDistDir)) {
                Remove-Item -LiteralPath $stageDistDir -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    } finally {
        Pop-Location
    }
}

if (!(Test-Path -LiteralPath $exePath)) {
    throw "未找到可执行文件：$exePath（请移除 -SkipBuild 重新编译）"
}

if ($Port -le 0) {
    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $Port = ([System.Net.IPEndPoint]$listener.LocalEndpoint).Port
    $listener.Stop()
}

# 准备完全隔离的沙箱数据目录与 WebView2 用户数据目录（严禁修改 D:\DesktopHub-Data）
$sandboxRoot = Join-Path $WorkRoot 'qa-sandbox'
$sandboxWebView = Join-Path $sandboxRoot 'ebwebview-perf'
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
    Write-Output "[perf-desktop] 真实数据安全镜像已就绪（源目录零写入）: $mirrorRes"
} else {
    $sandboxData = Join-Path $sandboxRoot 'data'
    New-Item -ItemType Directory -Path $sandboxData -Force | Out-Null
    $fixtureReq = @{ id = 1; cmd = 'generate_fixtures'; params = @{ dataDir = $sandboxData } } | ConvertTo-Json -Compress
    $fixtureRes = ($fixtureReq + "`n" + '{"id":2,"cmd":"quit"}' + "`n") | & python -u $capturePy | Select-Object -First 1
    Write-Output "[perf-desktop] 合成夹具已就绪: $fixtureRes"
}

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
    Write-Output "[perf-desktop] 启动隔离 QA 进程（CDP 端口 $Port）: $exePath"
    $qaProc = Start-Process -FilePath $exePath -PassThru -WorkingDirectory (Split-Path -Parent $exePath)
    Write-Output "[perf-desktop] 进程 PID=$($qaProc.Id)"

    $nodeArgs = @(
        (Join-Path $PSScriptRoot 'perf-audit.mjs'),
        '--mode=desktop',
        "--port=$Port",
        "--pid=$($qaProc.Id)",
        "--scenarios=$Scenarios",
        "--exe-path=$exePath",
        "--data-mode=$DataMode"
    )
    if ($SaveTraces) { $nodeArgs += '--save-traces' }

    & node @nodeArgs
    exit $LASTEXITCODE
} finally {
    $env:DESKTOPHUB_LITE_QA = $prevQa
    $env:DESKTOPHUB_LITE_DATA = $prevData
    $env:WEBVIEW2_USER_DATA_FOLDER = $prevWv2Data
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $prevWv2Args
    if ($qaProc -and -not $qaProc.HasExited) {
        Write-Output "[perf-desktop] 清理隔离进程 PID=$($qaProc.Id)"
        Stop-Process -Id $qaProc.Id -Force -ErrorAction SilentlyContinue
    }
}
