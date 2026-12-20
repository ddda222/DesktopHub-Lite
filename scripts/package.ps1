#requires -Version 7.0
param(
    [string]$OutputRoot = 'D:\codex\DesktopHub-work\packages',
    [string]$ReleaseNotesFile = '',
    [int]$MaxPackages = 5,
    [string]$Tag = '',
    [switch]$SkipBuild,
    [switch]$IsolatedPortable
)
$ErrorActionPreference = 'Stop'
if ($MaxPackages -lt 1) { $MaxPackages = 1 }
$projectRoot = Split-Path -Parent $PSScriptRoot

# 统一清理旧包：同一份包的“解压目录 + 同名 .zip”合计为 1 个包，正式与测试包共用 MaxPackages 上限。
function Invoke-PackageRetention {
    param(
        [Parameter(Mandatory = $true)][string]$Root,
        [Parameter(Mandatory = $true)][int]$MaxCount
    )
    if (-not (Test-Path -LiteralPath $Root)) { return }
    $items = @(Get-ChildItem -LiteralPath $Root -Force -ErrorAction SilentlyContinue | Where-Object {
        $_.PSIsContainer -or $_.Extension -ieq '.zip'
    })
    $groups = @{}
    foreach ($it in $items) {
        $baseName = if (-not $it.PSIsContainer -and $it.Extension -ieq '.zip') {
            [System.IO.Path]::GetFileNameWithoutExtension($it.Name)
        } else {
            $it.Name
        }
        if (-not $groups.ContainsKey($baseName)) {
            $groups[$baseName] = [System.Collections.Generic.List[object]]::new()
        }
        $groups[$baseName].Add($it)
    }
    $ordered = foreach ($entry in $groups.GetEnumerator()) {
        $newest = ($entry.Value | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1).LastWriteTimeUtc
        [PSCustomObject]@{
            BaseName = $entry.Key
            Newest   = $newest
            Items    = $entry.Value
        }
    }
    $sorted = @($ordered | Sort-Object Newest -Descending)
    if ($sorted.Count -gt $MaxCount) {
        $toRemove = $sorted[$MaxCount..($sorted.Count - 1)]
        foreach ($pkg in $toRemove) {
            # 先删 zip 再删目录，遇运行中进程占用则警告跳过，不中断本次打包
            $targets = @($pkg.Items | Sort-Object PSIsContainer)
            foreach ($t in $targets) {
                try {
                    Remove-Item -LiteralPath $t.FullName -Recurse -Force -ErrorAction Stop
                    Write-Output "已按保留策略清理旧包：$($t.Name)"
                } catch {
                    Write-Warning "跳过被占用的旧包项 $($t.Name)：$($_.Exception.Message)"
                }
            }
        }
    }
    $remaining = @(Get-ChildItem -LiteralPath $Root -Force -ErrorAction SilentlyContinue | Where-Object {
        $_.PSIsContainer -or $_.Extension -ieq '.zip'
    } | ForEach-Object {
        if (-not $_.PSIsContainer -and $_.Extension -ieq '.zip') {
            [System.IO.Path]::GetFileNameWithoutExtension($_.Name)
        } else {
            $_.Name
        }
    } | Select-Object -Unique)
    Write-Output "统一包目录：$Root"
    Write-Output "保留包数：$($remaining.Count) / $MaxCount"
}
if ($ReleaseNotesFile) { $ReleaseNotesFile = (Resolve-Path -LiteralPath $ReleaseNotesFile).Path }
$version = (Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '无效的便携版版本号' }
$tauriVersion = (Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version
$cargoManifest = Get-Content -LiteralPath (Join-Path $projectRoot 'src-tauri\Cargo.toml') -Raw
if ($version -ne $tauriVersion -or $cargoManifest -notmatch ('(?m)^version = "' + [regex]::Escape($version) + '"\r?$')) { throw '前端与桌面版本号不一致' }
$env:CARGO_HOME = 'D:\codex\DesktopHub-work\rust\cargo'
$env:RUSTUP_HOME = 'D:\codex\DesktopHub-work\rust\rustup'
$env:CARGO_TARGET_DIR = 'D:\codex\DesktopHub-work\rust\target'
$env:PATH = "$env:CARGO_HOME\bin;$env:PATH"
# 优先复用完整的本地工具链，避免 rustup 代理意外触发联网同步。
$llvmBin = 'D:\codex\DesktopHub-work\build-tools\llvm-mingw-20261104-msvcrt-x86_64\bin'
$gnuToolchain = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-gnu'
$cargoExe = Join-Path $env:CARGO_HOME 'bin\cargo.exe'
if ((Test-Path -LiteralPath (Join-Path $gnuToolchain 'bin\rustc.exe')) -and (Test-Path -LiteralPath "$llvmBin\x86_64-w64-mingw32-gcc.exe")) {
    $env:RUSTUP_TOOLCHAIN = 'stable-x86_64-pc-windows-gnu'
    $env:CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER = "$llvmBin\x86_64-w64-mingw32-gcc.exe"
    $env:RUSTFLAGS = '-C link-self-contained=yes'
    $env:PATH = "$llvmBin;$env:PATH"
} else {
    # GNU 工具链不完整时直连本地 MSVC 工具链，显式固定 RUSTC 与 cargo.exe
    $msvcBin = Join-Path $env:RUSTUP_HOME 'toolchains\stable-x86_64-pc-windows-msvc\bin'
    if ((Test-Path -LiteralPath (Join-Path $msvcBin 'cargo.exe')) -and (Test-Path -LiteralPath (Join-Path $msvcBin 'rustc.exe'))) {
        $env:RUSTC = Join-Path $msvcBin 'rustc.exe'
        $cargoExe = Join-Path $msvcBin 'cargo.exe'
    }
    if (-not $env:RC -and -not (Get-Command 'rc.exe' -ErrorAction SilentlyContinue)) {
        $kitsRoots = @(
            $(if ($env:WindowsSdkDir) { Join-Path $env:WindowsSdkDir 'bin' }),
            'C:\Program Files (x86)\Windows Kits\10\bin'
        ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
        $rcExe = $kitsRoots |
            ForEach-Object { Get-ChildItem -LiteralPath $_ -Directory -ErrorAction SilentlyContinue } |
            Sort-Object Name -Descending |
            ForEach-Object { Join-Path $_.FullName 'x64\rc.exe' } |
            Where-Object { Test-Path -LiteralPath $_ } |
            Select-Object -First 1
        if ($rcExe) {
            $env:PATH = "$(Split-Path -Parent $rcExe);$env:PATH"
            $env:RC = $rcExe
        }
    }
}
Push-Location $projectRoot
try {
    $nativeDirectory = Join-Path $projectRoot 'src-tauri'
    if (-not $SkipBuild) {
        & pnpm run build
        if ($LASTEXITCODE -ne 0) { throw '前端打包失败' }
        $distDirectory = if ($env:HUB_LITE_OUT_DIR) { (Resolve-Path -LiteralPath $env:HUB_LITE_OUT_DIR).Path } else { 'D:\codex\DesktopHub-work\desktophub-lite-dist' }
        if (!(Test-Path -LiteralPath (Join-Path $distDirectory 'index.html'))) { throw '前端入口文件不存在' }
        # Tauri 先按 URL 解析 frontendDist；D:/... 会变成外部地址，必须传相对路径。
        $relativeDist = [System.IO.Path]::GetRelativePath($nativeDirectory, $distDirectory).Replace('\', '/')
        if ([System.IO.Path]::IsPathRooted($relativeDist)) { throw '前端产物和项目必须位于同一磁盘' }
        $embeddedDist = [System.IO.Path]::GetFullPath((Join-Path $nativeDirectory $relativeDist))
        if ($embeddedDist -ne $distDirectory) { throw "TAURI_CONFIG 相对路径解析结果与产物目录不一致：$embeddedDist" }
        # 先注入 TAURI_CONFIG 再校验：tauri.conf.json 不再固定静态 frontendDist
        # （跨盘 worktree 无法用相对路径指向共享目录），打包目录完全由这里注入，
        # 校验器会确认注入目录与实际产物一致。
        $env:TAURI_CONFIG = @{ build = @{ frontendDist = $relativeDist } } | ConvertTo-Json -Compress
        # 校验 pnpm build 实际写入的目录就是打包要嵌入的目录，且 index.html 引用的资源齐全、产物不比源码旧。
        & node (Join-Path $projectRoot 'scripts\verify-build-artifacts.mjs') --dist $distDirectory --require-dist --check-freshness
        if ($LASTEXITCODE -ne 0) { throw '前端构建产物校验失败：请确认 pnpm build 输出目录与打包目录一致' }
        & $cargoExe build --release --offline --locked --manifest-path (Join-Path $nativeDirectory 'Cargo.toml')
        if ($LASTEXITCODE -ne 0) { throw '桌面程序编译失败' }
    } else {
        Write-Output '已启用 -SkipBuild，跳过前后端编译，直接封包现有 Release 产物。'
    }
    $releaseExe = Join-Path $env:CARGO_TARGET_DIR 'release\desktophub-lite.exe'
    $releaseDll = Join-Path $env:CARGO_TARGET_DIR 'release\WebView2Loader.dll'
    if (-not (Test-Path -LiteralPath $releaseExe)) { throw "未找到 Release 主程序：$releaseExe" }
    if (-not (Test-Path -LiteralPath $releaseDll)) { throw "未找到 WebView2Loader.dll：$releaseDll" }
    $cleanTag = ($Tag.Trim() -replace '[^a-zA-Z0-9_-]', '')
    $tagPart = if ($cleanTag) { "$cleanTag-" } else { '' }
    $packageName = "DesktopHub-Lite-$version-win-x64-$tagPart" + (Get-Date -Format 'yyyyMMdd-HHmmss')
    $packageDirectory = Join-Path $OutputRoot $packageName
    New-Item -ItemType Directory -Path $packageDirectory -Force | Out-Null
    Copy-Item -LiteralPath $releaseExe -Destination (Join-Path $packageDirectory 'DesktopHub-Lite.exe')
    Copy-Item -LiteralPath $releaseDll -Destination $packageDirectory
    if ($IsolatedPortable) {
        New-Item -ItemType File -Path (Join-Path $packageDirectory 'portable-isolated.flag') | Out-Null
    }
    Copy-Item -LiteralPath (Join-Path $projectRoot 'PORTABLE.md') -Destination (Join-Path $packageDirectory '使用说明.md')
    Copy-Item -LiteralPath (Join-Path $projectRoot 'integrations') -Destination $packageDirectory -Recurse
    $releaseNotes = if ($ReleaseNotesFile) { $ReleaseNotesFile } else { Join-Path $projectRoot "docs\releases\lite-v$version.md" }
    if (Test-Path -LiteralPath $releaseNotes) { Copy-Item -LiteralPath $releaseNotes -Destination (Join-Path $packageDirectory '更新说明.md') }
    $sourceCommit = & git -C $projectRoot rev-parse HEAD
    if ($LASTEXITCODE -ne 0) { throw '无法读取源码提交号' }
    $sourceStatus = @(& git -C $projectRoot status --porcelain --untracked-files=normal)
    if ($LASTEXITCODE -ne 0) { throw '无法读取源码修改状态' }
    [ordered]@{ Product = 'DesktopHub Lite'; Version = $version; Tag = $cleanTag; SourceCommit = $sourceCommit; SourceDirty = $sourceStatus.Count -gt 0; Platform = 'windows-x64'; BuiltAtUtc = [DateTime]::UtcNow.ToString('o') } |
        ConvertTo-Json | Set-Content -LiteralPath (Join-Path $packageDirectory 'release-metadata.json') -Encoding utf8
    $archive = Join-Path $OutputRoot "$packageName.zip"
    Compress-Archive -LiteralPath $packageDirectory -DestinationPath $archive -CompressionLevel Optimal
    Invoke-PackageRetention -Root $OutputRoot -MaxCount $MaxPackages
    Write-Output "便携包：$archive"
    Write-Output "启动程序：$(Join-Path $packageDirectory 'DesktopHub-Lite.exe')"
} finally { Pop-Location }
