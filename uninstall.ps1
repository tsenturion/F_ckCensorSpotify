# Удаление F_ckCensorSpotify. Python, FFmpeg и Spicetify остаются в системе.
param(
  [switch]$Force,
  [switch]$NoPause
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$AppDir = Join-Path $env:LOCALAPPDATA 'SpotifyModRepair'
$Spicetify = Join-Path $env:LOCALAPPDATA 'spicetify\spicetify.exe'
$Ini = Join-Path $env:APPDATA 'spicetify\config-xpui.ini'
$SpExtensions = Join-Path $env:APPDATA 'spicetify\Extensions'
$LiveExtensions = Join-Path $env:APPDATA 'Spotify\Apps\xpui\extensions'
$OurExtensions = @('adblock.js', 'replacements.js', 'spotify-ad-guard.js', 'unavailable-tracks.js')

function Say([string]$text) { Write-Host "== $text" -ForegroundColor Cyan }
function Warn([string]$text) { Write-Host "!! $text" -ForegroundColor Yellow }

if (-not $Force) {
  Write-Host ''
  Write-Host '  F_ckCensorSpotify — удаление' -ForegroundColor Cyan
  Write-Host ''
  Write-Host '  Будут удалены: расширения из Spicetify, ярлыки, автозапуск и компоненты приложения.'
  Write-Host '  Отметки, кэш замен и настройки приложения также будут удалены.'
  Write-Host '  Папка Storage с личной медиатекой сохранится.'
  Write-Host '  Музыка в папке music и сам Spotify не затрагиваются.'
  Write-Host ''
  $answer = Read-Host 'Удалить F_ckCensorSpotify? [y/N]'
  if ($answer -notmatch '^[yYдД]') {
    Write-Host 'Отменено.'
    exit 0
  }
}

$owned = @($OurExtensions)
$statePath = Join-Path $AppDir 'install-state.json'
if (Test-Path -LiteralPath $statePath) {
  try {
    $state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
    $saved = @($state.addedExtensions | Where-Object { $_ })
    if ($saved.Count -gt 0) { $owned = $saved }
  } catch {}
}

Say 'Останавливаю фоновые процессы…'
Get-Process SpotifyModRepair -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process rclone -ErrorAction SilentlyContinue | Where-Object {
  $_.Path -eq (Join-Path $AppDir 'Tools\rclone.exe')
} | Stop-Process -Force -ErrorAction SilentlyContinue
try {
  Get-CimInstance Win32_Process | Where-Object {
    $_.CommandLine -and (
      $_.CommandLine -match 'SpotifyModRepair\\Replacements\\service\.py' -or
      $_.CommandLine -match 'SpotifyModRepair\\SoundCloud\\download\.py')
  } | ForEach-Object {
    Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
  }
} catch {}
Start-Sleep -Seconds 2

Say 'Убираю автозапуск и ярлыки…'
foreach ($path in @(
    (Join-Path ([Environment]::GetFolderPath('Startup')) 'F_ckCensorSpotify.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Startup')) 'SoundCloud Downloads.lnk'),
    (Join-Path ([Environment]::GetFolderPath('Desktop')) 'F_ckCensorSpotify.lnk'))) {
  Remove-Item -LiteralPath $path -Force -ErrorAction SilentlyContinue
}

# После удаления помощника обычные ярлыки должны продолжить открывать Spotify.
$shell = New-Object -ComObject WScript.Shell
foreach ($folder in ([Environment]::GetFolderPath('Desktop')),([Environment]::GetFolderPath('Programs')),
         (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')) {
  $path = Join-Path $folder 'Spotify.lnk'
  if (-not (Test-Path -LiteralPath $path)) { continue }
  $link = $shell.CreateShortcut($path)
  if ($link.TargetPath -eq (Join-Path $AppDir 'SpotifyModRepair.exe') -and $link.Arguments -eq '--launch') {
    $link.TargetPath = Join-Path $env:APPDATA 'Spotify\Spotify.exe'
    $link.Arguments = ''
    $link.WorkingDirectory = Join-Path $env:APPDATA 'Spotify'
    $link.Save()
  }
}

function Set-Ini([string]$section, [string]$key, [string]$value) {
  $lines = if (Test-Path -LiteralPath $Ini) { [IO.File]::ReadAllLines($Ini) } else { @() }
  $output = New-Object 'System.Collections.Generic.List[string]'
  $currentSection = ''
  $sectionFound = $false
  $written = $false
  foreach ($line in $lines) {
    if ($line -match '^\s*\[([^\]]+)\]\s*$') {
      if ($currentSection -eq $section -and -not $written) {
        $output.Add("$key = $value")
        $written = $true
      }
      $currentSection = $Matches[1]
      if ($currentSection -eq $section) { $sectionFound = $true }
      $output.Add($line)
      continue
    }
    if ($line -match "^\s*$([regex]::Escape($key))\s*=") { continue }
    $output.Add($line)
  }
  if ($currentSection -eq $section -and -not $written) {
    $output.Add("$key = $value")
    $written = $true
  }
  if (-not $sectionFound) {
    if ($output.Count -gt 0 -and $output[$output.Count - 1] -ne '') { $output.Add('') }
    $output.Add("[$section]")
    $output.Add("$key = $value")
  }
  [IO.File]::WriteAllLines($Ini, $output.ToArray(), (New-Object Text.UTF8Encoding($false)))
}

if ((Test-Path -LiteralPath $Ini) -and (Test-Path -LiteralPath $Spicetify)) {
  Say 'Убираю расширения из Spicetify…'
  $line = (Select-String -LiteralPath $Ini -Pattern '^\s*extensions\s*=' | Select-Object -First 1).Line
  $remaining = @()
  if ($line) {
    $remaining = @(($line -replace '^\s*extensions\s*=', '').Split('|') |
      ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notin $owned })
  }
  Set-Ini 'AdditionalOptions' 'extensions' ($remaining -join '|')
  $appsLine = (Select-String -LiteralPath $Ini -Pattern '^\s*custom_apps\s*=' | Select-Object -First 1).Line
  if ($appsLine) {
    $apps = @(($appsLine -replace '^\s*custom_apps\s*=', '' -split '\|') | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -ne 'replacements' })
    Set-Ini 'AdditionalOptions' 'custom_apps' ($apps -join '|')
  }
  & $Spicetify -q -n apply
  if ($LASTEXITCODE -ne 0) {
    & $Spicetify --bypass-admin -q -n apply
  }
  if ($LASTEXITCODE -ne 0) { Warn "spicetify apply вернул код $LASTEXITCODE. Расширения убраны из конфига; перезапустите Spotify или выполните spicetify apply вручную." }
}

Say 'Удаляю файлы расширений…'
$pageDir = Join-Path $env:APPDATA 'spicetify\CustomApps\replacements'
foreach ($file in @('index.js','manifest.json')) {
  Remove-Item -LiteralPath (Join-Path $pageDir $file) -Force -ErrorAction SilentlyContinue
}
if ((Test-Path -LiteralPath $pageDir) -and -not (Get-ChildItem -LiteralPath $pageDir -Force)) {
  Remove-Item -LiteralPath $pageDir -ErrorAction SilentlyContinue
}
foreach ($name in $owned) {
  foreach ($dir in @($SpExtensions, $LiveExtensions)) {
    if ($dir) { Remove-Item -LiteralPath (Join-Path $dir $name) -Force -ErrorAction SilentlyContinue }
  }
}

if (Test-Path -LiteralPath $AppDir) {
  Say 'Удаляю компоненты приложения…'
  Get-ChildItem -LiteralPath $AppDir -Force | Where-Object { $_.Name -ne 'Storage' } | ForEach-Object {
    Remove-Item -LiteralPath $_.FullName -Recurse -Force -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath (Join-Path $AppDir 'Storage')) {
    Say "Личная медиатека сохранена в $AppDir\Storage"
  }
  if (-not (Get-ChildItem -LiteralPath $AppDir -Force)) {
    Remove-Item -LiteralPath $AppDir -Force -ErrorAction SilentlyContinue
  } elseif (Get-ChildItem -LiteralPath $AppDir -Force | Where-Object { $_.Name -ne 'Storage' }) {
    Warn 'Не все компоненты удалось удалить. Закройте Spotify и повторите удаление.'
  }
}

Write-Host ''
Write-Host '  F_ckCensorSpotify удалён.' -ForegroundColor Green
Write-Host '  Python, FFmpeg и Spicetify оставлены в системе — они могут использоваться другими программами.'
Write-Host '  Музыка в папке music и сам Spotify не изменялись.'
Write-Host ''
if (-not $NoPause) { Read-Host 'Enter — закрыть' }
