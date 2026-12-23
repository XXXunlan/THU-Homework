param(
    [string]$SourceDir,
    [string]$TargetDir,
    [string]$TodoFlySdk,
    [switch]$Uninstall,
    [switch]$Quiet
)
$ErrorActionPreference = 'Stop'

$pluginId = 'thu-homework'
if (!$TargetDir) {
    $TargetDir = Join-Path $env:LOCALAPPDATA "TodoFly\plugins\$pluginId"
}

if ($Uninstall) {
    if (Test-Path -LiteralPath $TargetDir) {
        Remove-Item -LiteralPath $TargetDir -Recurse -Force
        if (!$Quiet) { Write-Host "已卸载 TodoFly 插件：$TargetDir" }
    } elseif (!$Quiet) {
        Write-Host "未找到已安装的 TodoFly 插件：$TargetDir"
    }
    return
}

$resolvedSource = $null
if ($SourceDir) {
    if (!(Test-Path -LiteralPath $SourceDir)) {
        throw "未找到指定的插件目录：$SourceDir"
    }
    $resolvedSource = (Resolve-Path -LiteralPath $SourceDir).ProviderPath
} else {
    $candidates = @(
        (Join-Path $PSScriptRoot $pluginId),
        $PSScriptRoot
    )
    foreach ($candidate in $candidates) {
        $manifestCandidate = Join-Path $candidate 'plugin.json'
        $dllCandidate = Join-Path $candidate 'TodoFly.Plugin.ThuHomework.dll'
        if ((Test-Path -LiteralPath $manifestCandidate) -and (Test-Path -LiteralPath $dllCandidate)) {
            $resolvedSource = (Resolve-Path -LiteralPath $candidate).ProviderPath
            break
        }
    }
}

$manifestVersion = $null
if ($resolvedSource) {
    $manifestPath = Join-Path $resolvedSource 'plugin.json'
    if (!(Test-Path -LiteralPath $manifestPath)) {
        throw "插件目录缺少 plugin.json：$resolvedSource"
    }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.id -cne $pluginId) {
        throw "plugin.json 中的 id 不匹配（期望 $pluginId，实际 $($manifest.id)）。"
    }
    $entryName = [string]$manifest.entry
    if ([string]::IsNullOrWhiteSpace($entryName) -or $entryName.Contains('/') -or $entryName.Contains('\') -or $entryName.Contains('..')) {
        throw "plugin.json 中的 entry 文件名无效：$entryName"
    }
    $entryPath = Join-Path $resolvedSource $entryName
    if (!(Test-Path -LiteralPath $entryPath)) {
        throw "插件目录缺少入口文件：$entryPath"
    }
    $manifestVersion = [string]$manifest.version
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
    Copy-Item -LiteralPath $manifestPath -Destination (Join-Path $TargetDir 'plugin.json') -Force
    Copy-Item -LiteralPath $entryPath -Destination (Join-Path $TargetDir $entryName) -Force
} else {
    $projPath = Join-Path $PSScriptRoot 'TodoFly.Plugin.ThuHomework.csproj'
    if (!(Test-Path -LiteralPath $projPath)) {
        throw '未找到预编译插件（thu-homework\plugin.json 与 TodoFly.Plugin.ThuHomework.dll）或插件源码工程。请下载 Release 中的 TodoFly-Plugin-ThuHomework-1.2.0.zip。'
    }
    $privateSdk = Join-Path $env:LOCALAPPDATA 'TodoFlyBuild\dotnet.exe'
    $dotnet = if (Test-Path -LiteralPath $privateSdk) { $privateSdk } elseif (Get-Command dotnet -ErrorAction SilentlyContinue) { 'dotnet' } else { $null }
    $sdkCandidates = @(
        $TodoFlySdk,
        (Join-Path $PSScriptRoot '..\..\TodoFly\sdk\TodoFly.Plugins\bin\Release\net10.0\TodoFly.Plugins.dll'),
        (Join-Path $env:LOCALAPPDATA 'Programs\TodoFly\sdk\TodoFly.Plugins.dll'),
        (Join-Path $PSScriptRoot '..\..\TodoFly\sdk\TodoFly.Plugins\bin\Debug\net10.0\TodoFly.Plugins.dll')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
    $sdkPath = $sdkCandidates | Select-Object -First 1
    if (!$dotnet -or !$sdkPath) {
        throw '当前目录仅含插件源码，编译需要 .NET 10 SDK 与 TodoFly.Plugins.dll。免编译安装请下载 Release 中的 TodoFly-Plugin-ThuHomework-1.2.0.zip 或 THU-Homework-Edge.zip。'
    }
    New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
    & $dotnet build $projPath -c Release "-p:TodoFlySdk=$sdkPath" -o $TargetDir --nologo -v quiet
    if ($LASTEXITCODE -ne 0) { throw 'TodoFly 插件编译失败。' }
    Get-ChildItem -LiteralPath $TargetDir -Filter '*.deps.json' | Remove-Item -Force
    Get-ChildItem -LiteralPath $TargetDir -Filter '*.pdb' | Remove-Item -Force
    $installedManifest = Join-Path $TargetDir 'plugin.json'
    if (Test-Path -LiteralPath $installedManifest) {
        $manifestVersion = [string](Get-Content -LiteralPath $installedManifest -Raw -Encoding UTF8 | ConvertFrom-Json).version
    }
}

if (!$Quiet) {
    $verLabel = if ($manifestVersion) { " v$manifestVersion" } else { '' }
    Write-Host "已安装 TodoFly 插件「清华作业适配」$verLabel：$TargetDir"
    $todoFlyExe = Join-Path $env:LOCALAPPDATA 'Programs\TodoFly\TodoFly.exe'
    if (Test-Path -LiteralPath $todoFlyExe) {
        Write-Host 'TodoFly 无需重启；重新展开面板或在「设置 › 插件」点击「重新扫描插件与本地索引」即可生效。'
    } else {
        Write-Host '提示：未在默认路径检测到 TodoFly，请先安装 TodoFly 1.4.1+（https://github.com/XXXunlan/TodoFly/releases/latest）。'
    }
    $hostExe = Join-Path $env:LOCALAPPDATA 'THU-Homework\host\ThuHomework.exe'
    if (!(Test-Path -LiteralPath $hostExe)) {
        Write-Host '提示：尚未检测到本机同步程序 ThuHomework.exe。如需直达具体提交页与 F5 联动刷新，请从 Edge 整合包或源码包运行 .\native\install.ps1 -ProjectId "<你的私人项目ID>"。'
    }
}
