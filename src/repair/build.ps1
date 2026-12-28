$ErrorActionPreference = 'Stop'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$project = Join-Path $PSScriptRoot 'SpotifyModRepair.cs'
$export = Join-Path $PSScriptRoot 'PlaylistExport.cs'
$music = Join-Path $PSScriptRoot 'LocalMusic.cs'
$output = Join-Path $PSScriptRoot 'SpotifyModRepair.exe'
& $compiler /nologo /target:winexe /platform:x64 /optimize+ /codepage:65001 /reference:System.Web.Extensions.dll /reference:Microsoft.CSharp.dll "/out:$output" $project $export $music
if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $output)) { throw 'Ошибка сборки Spotify Mod Repair' }
Get-Item -LiteralPath $output | Select-Object Name,Length,LastWriteTime
