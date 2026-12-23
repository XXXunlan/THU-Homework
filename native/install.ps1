param([string]$ProjectId, [switch]$BuildOnly, [switch]$SkipPlugin, [string]$TodoFlySdk, [string]$PrebuiltPluginDir)
$ErrorActionPreference='Stop'
$path=(Resolve-Path (Join-Path $PSScriptRoot '..\extension')).ProviderPath
$path=$path.Substring(0,1).ToUpperInvariant()+$path.Substring(1)
$hash=[Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::Unicode.GetBytes($path))
$id=-join ($hash[0..15] | ForEach-Object { [char](97+($_ -shr 4)); [char](97+($_ -band 15)) })
$origin="chrome-extension://$id/"
$name='cn.thu.homework.todoist'
$dir=Join-Path $env:LOCALAPPDATA 'THU-Homework\host'
if($BuildOnly){$dir=Join-Path $PSScriptRoot '..\output\build'}
$key="HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name"
$file=Join-Path $dir 'host.json'
$config=Join-Path $dir 'project.txt'
if(!$ProjectId -and (Test-Path $config)){$ProjectId=(Get-Content -Raw $config).Trim()}
if($ProjectId -cnotmatch '\A[a-zA-Z0-9]+\z'){throw 'Pass -ProjectId with your private Todoist project ID'}
if(!$BuildOnly -and (Test-Path $key) -and (Get-Item $key).GetValue('') -ne $file){throw "Host name already taken"}
New-Item -ItemType Directory -Force $dir | Out-Null
$allowed=Join-Path $dir 'Allowed.cs'
('static class Allowed {public const string Origin="'+$origin+'", Project="'+$ProjectId+'";}') | Set-Content -LiteralPath $allowed -Encoding ASCII
$exe=Join-Path $dir 'ThuHomework.exe'
if(!$BuildOnly){
    try {
        $stopEvent=[Threading.EventWaitHandle]::OpenExisting('Local\THU.Homework.Bridge.Stop')
        $stopEvent.Set() | Out-Null
        $stopEvent.Dispose()
    } catch {}
    for($i=0; $i -lt 25; $i++){
        $running=Get-Process -Name 'ThuHomework' -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $exe }
        if(!$running){ break }
        Start-Sleep -Milliseconds 150
    }
}
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /nowarn:0649 /codepage:65001 /target:exe /r:System.Core.dll /r:System.Net.Http.dll /r:System.Security.dll /r:System.Web.Extensions.dll "/out:$exe" $allowed "$PSScriptRoot\Bridge.cs" "$PSScriptRoot\Host.cs" "$PSScriptRoot\LinkIndex.cs" "$PSScriptRoot\Sync.cs" "$PSScriptRoot\Todoist.cs"
if($LASTEXITCODE -ne 0){throw "Build failed"}
Set-Content -LiteralPath $config -Value $ProjectId -Encoding ASCII
$json=@{name=$name;description='THU Homework Todoist';path=$exe;type='stdio';allowed_origins=@($origin)} | ConvertTo-Json
[IO.File]::WriteAllText($file,$json,[Text.UTF8Encoding]::new($false))
if(!$BuildOnly){
    New-Item -Path $key -Force | Out-Null
    Set-Item -LiteralPath $key -Value $file
}
$exe
$origin

if(!$SkipPlugin){
    $pluginOut=if($BuildOnly){Join-Path $dir 'plugin\thu-homework'}else{Join-Path $env:LOCALAPPDATA 'TodoFly\plugins\thu-homework'}
    $pluginInstaller=Join-Path $PSScriptRoot '..\plugin\install.ps1'
    $prebuiltCandidate=if($PrebuiltPluginDir){$PrebuiltPluginDir}else{Join-Path $PSScriptRoot '..\plugin\thu-homework'}
    $hasPrebuilt=(Test-Path -LiteralPath (Join-Path $prebuiltCandidate 'plugin.json')) -and (Test-Path -LiteralPath (Join-Path $prebuiltCandidate 'TodoFly.Plugin.ThuHomework.dll'))
    $pluginProj=Join-Path $PSScriptRoot '..\plugin\TodoFly.Plugin.ThuHomework.csproj'
    function Install-PrebuiltPlugin {
        if(Test-Path -LiteralPath $pluginInstaller){
            & $pluginInstaller -SourceDir $prebuiltCandidate -TargetDir $pluginOut -Quiet
        } else {
            New-Item -ItemType Directory -Force -Path $pluginOut | Out-Null
            Copy-Item -LiteralPath (Join-Path $prebuiltCandidate 'plugin.json') -Destination (Join-Path $pluginOut 'plugin.json') -Force
            Copy-Item -LiteralPath (Join-Path $prebuiltCandidate 'TodoFly.Plugin.ThuHomework.dll') -Destination (Join-Path $pluginOut 'TodoFly.Plugin.ThuHomework.dll') -Force
        }
        $pluginOut
    }
    if($PrebuiltPluginDir){
        if(!$hasPrebuilt){throw "Prebuilt plugin not found in: $PrebuiltPluginDir"}
        Install-PrebuiltPlugin
    } elseif(Test-Path -LiteralPath $pluginProj){
        $privateSdk=Join-Path $env:LOCALAPPDATA 'TodoFlyBuild\dotnet.exe'
        $dotnet=if(Test-Path -LiteralPath $privateSdk){$privateSdk}elseif(Get-Command dotnet -ErrorAction SilentlyContinue){'dotnet'}else{$null}
        $sdkCandidates=@(
            $TodoFlySdk,
            (Join-Path $PSScriptRoot '..\..\TodoFly\sdk\TodoFly.Plugins\bin\Release\net10.0\TodoFly.Plugins.dll'),
            (Join-Path $env:LOCALAPPDATA 'Programs\TodoFly\sdk\TodoFly.Plugins.dll'),
            (Join-Path $PSScriptRoot '..\..\TodoFly\sdk\TodoFly.Plugins\bin\Debug\net10.0\TodoFly.Plugins.dll')
        ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
        $sdkPath=$sdkCandidates | Select-Object -First 1
        if($dotnet -and $sdkPath){
            New-Item -ItemType Directory -Force -Path $pluginOut | Out-Null
            & $dotnet build $pluginProj -c Release "-p:TodoFlySdk=$sdkPath" -o $pluginOut --nologo -v quiet
            if($LASTEXITCODE -ne 0){throw "TodoFly plugin build failed"}
            # Keep only the clean deployable plugin package files.
            Get-ChildItem -LiteralPath $pluginOut -Filter '*.deps.json' | Remove-Item -Force
            Get-ChildItem -LiteralPath $pluginOut -Filter '*.pdb' | Remove-Item -Force
            $pluginOut
        } elseif($hasPrebuilt) {
            Install-PrebuiltPlugin
        } else {
            Write-Warning 'Skipping TodoFly plugin install (requires .NET 10 SDK + TodoFly.Plugins.dll, or -PrebuiltPluginDir / plugin\thu-homework).'
        }
    } elseif($hasPrebuilt){
        Install-PrebuiltPlugin
    } else {
        Write-Warning 'Skipping TodoFly plugin install (no plugin source or prebuilt plugin\thu-homework found).'
    }
}
