# F_ckCensorSpotify — установщик для Windows 10/11 x64.
# Запускается из INSTALL.bat в обычной учётной записи (без прав администратора).
param(
  [switch]$SkipSpotify,
  [switch]$SkipSpicetify,
  [switch]$SkipPython,
  [switch]$SkipFFmpeg,
  [switch]$WithSoundCloud,
  [switch]$NoApply,
  [switch]$NoLaunch,
  [switch]$NoPause,
  [string]$SourceRoot = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}

$Repo = 'tsenturion/F_ckCensorSpotify'
$AppDir = Join-Path $env:LOCALAPPDATA 'SpotifyModRepair'
$SpicetifyDir = Join-Path $env:LOCALAPPDATA 'spicetify'
$Spicetify = Join-Path $SpicetifyDir 'spicetify.exe'
$Ini = Join-Path $env:APPDATA 'spicetify\config-xpui.ini'
$SpExtensions = Join-Path $env:APPDATA 'spicetify\Extensions'
$LiveExtensions = Join-Path $env:APPDATA 'Spotify\Apps\xpui\extensions'
$OurExtensions = @('adblock.js', 'replacements.js', 'spotify-ad-guard.js', 'unavailable-tracks.js')
$ProjectVersion = '1.7.0'
$BootstrapDir = $null

function Say([string]$text) { Write-Host "== $text" -ForegroundColor Cyan }
function Warn([string]$text) { Write-Host "!! $text" -ForegroundColor Yellow }
function Die([string]$text) {
  Write-Host ''
  Write-Host "!! $text" -ForegroundColor Red
  if (-not $NoPause) { Read-Host 'Enter — закрыть' }
  exit 1
}

function Download-File([string]$url, [string]$out) {
  $parent = Split-Path -Parent $out
  if ($parent) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue }
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    & $curl.Source -L --fail --silent --show-error --retry 3 --retry-delay 2 --output $out $url
    if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $out) -and (Get-Item -LiteralPath $out).Length -gt 0) { return }
    Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
  }
  try {
    Invoke-WebRequest -Uri $url -OutFile $out -UseBasicParsing -ErrorAction Stop
  } catch {
    Die "Не удалось скачать $url. $($_.Exception.Message)"
  }
  if (-not (Test-Path -LiteralPath $out)) { Die "Не удалось скачать $url." }
}

function Find-Spotify {
  foreach ($path in @(
      (Join-Path $env:APPDATA 'Spotify\Spotify.exe'),
      (Join-Path $env:ProgramFiles 'Spotify\Spotify.exe'),
      (Join-Path ${env:ProgramFiles(x86)} 'Spotify\Spotify.exe'))) {
    if ($path -and (Test-Path -LiteralPath $path)) { return $path }
  }
  return $null
}

function Find-Python {
  foreach ($version in '314', '313', '312', '311', '310') {
    $candidate = Join-Path $env:LOCALAPPDATA "Programs\Python\Python$version\python.exe"
    if (Test-Path -LiteralPath $candidate) { return $candidate }
  }
  $cmd = Get-Command python.exe -ErrorAction SilentlyContinue
  if ($cmd) {
    & $cmd.Source -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 3)" 2>$null
    if ($LASTEXITCODE -eq 0) { return $cmd.Source }
  }
  return $null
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

function New-Shortcut([string]$path, [string]$target, [string]$arguments, [string]$workDir, [string]$description) {
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($path)
  $shortcut.TargetPath = $target
  $shortcut.Arguments = $arguments
  $shortcut.WorkingDirectory = $workDir
  $shortcut.Description = $description
  $shortcut.WindowStyle = 7
  $shortcut.Save()
}

try {
  if (-not [Environment]::Is64BitOperatingSystem) { Die 'Нужна 64-битная Windows 10 или 11.' }

  Write-Host ''
  Write-Host '  F_ckCensorSpotify' -ForegroundColor Green
  Write-Host '  Оригинальный звук. Твоя музыка. Без цензуры.' -ForegroundColor White
  Write-Host ''

  Write-Host '  Установка закроет и заново откроет Spotify.' -ForegroundColor DarkGray
  Write-Host ''

  # --- исходники ---
  if (-not $SourceRoot) {
    if ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'src\repair\SpotifyModRepair.exe'))) {
      $SourceRoot = $PSScriptRoot
    } else {
      Say 'Скачиваю исходники F_ckCensorSpotify…'
      $BootstrapDir = Join-Path $env:TEMP ('fkcensor-spotify-' + [Guid]::NewGuid().ToString('N'))
      New-Item -ItemType Directory -Path $BootstrapDir -Force | Out-Null
      $zip = Join-Path $BootstrapDir 'source.zip'
      Download-File "https://codeload.github.com/$Repo/zip/refs/heads/main" $zip
      Expand-Archive -LiteralPath $zip -DestinationPath $BootstrapDir -Force
      $folder = Get-ChildItem -LiteralPath $BootstrapDir -Directory | Select-Object -First 1
      if (-not $folder) { Die 'Не удалось распаковать исходники.' }
      $SourceRoot = $folder.FullName
    }
  }

  foreach ($file in @(
      'src\repair\SpotifyModRepair.exe',
      'src\repair\deploy-replacements.py',
      'src\repair\replacements\app\index.js',
      'src\repair\replacements\app\manifest.json',
      'src\repair\replacements\service.py',
      'src\repair\replacements\local_s3.py',
      'src\repair\replacements\fill_local_s3.py',
      'src\repair\replacements\reference_audio.py',
      'src\repair\replacements\replacements.js',
      'src\repair\unavailable-tracks.js',
      'src\extensions\adblock.js',
      'src\extensions\spotify-ad-guard.js')) {
    if (-not (Test-Path -LiteralPath (Join-Path $SourceRoot $file))) {
      Die "Неполный набор файлов: отсутствует $file"
    }
  }
  Say "Исходники: $SourceRoot"

  $isAdmin = $false
  try {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole(
      [Security.Principal.WindowsBuiltInRole]::Administrator)
  } catch {}
  if ($isAdmin) { Warn 'Запуск от администратора не требуется. Если Spicetify откажется работать, запустите установщик обычным пользователем.' }

  # --- Spotify ---
  $spot = Find-Spotify
  $storeSpotify = $null
  try { $storeSpotify = Get-AppxPackage -Name '*Spotify*' -ErrorAction SilentlyContinue } catch {}
  if ($spot) {
    Say "Spotify уже установлен: $spot"
  } elseif (-not $SkipSpotify) {
    Say 'Spotify не найден. Скачиваю обычную версию с сайта Spotify…'
    $setup = Join-Path $env:TEMP ('SpotifySetup-' + [Guid]::NewGuid().ToString('N') + '.exe')
    Download-File 'https://download.scdn.co/SpotifySetup.exe' $setup
    try {
      $signature = Get-AuthenticodeSignature -FilePath $setup
      if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid -or
          $signature.SignerCertificate.Subject -notmatch '(?i)Spotify') {
        throw 'Подпись установщика недействительна или принадлежит неизвестному издателю.'
      }
      Say 'Ставлю Spotify (тихий режим, это может занять пару минут)…'
      $installer = Start-Process -FilePath $setup -ArgumentList '/silent' -Wait -PassThru
      if ($installer.ExitCode -ne 0) { Warn "Установщик Spotify вернул код $($installer.ExitCode)." }
      $spot = Find-Spotify
      if (-not $spot) { throw 'Обычный Spotify не установился.' }
      if ($storeSpotify) {
        Warn 'Удаляю версию Spotify из Microsoft Store, чтобы Spicetify работал с обычной версией.'
        try { Get-AppxPackage -Name '*Spotify*' | Remove-AppxPackage -ErrorAction Stop }
        catch { Warn "Не удалось удалить Store-версию: $($_.Exception.Message)" }
      }
    } catch {
      Die "Не удалось установить Spotify: $($_.Exception.Message)"
    } finally {
      Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
    }
  } else {
    Warn 'Spotify не найден (-SkipSpotify).'
  }

  if ($spot -and -not (Test-Path -LiteralPath (Join-Path $env:APPDATA 'Spotify\Apps'))) {
    Say 'Первый запуск Spotify, чтобы он создал файлы клиента…'
    Start-Process -FilePath $spot | Out-Null
    for ($i = 0; $i -lt 60; $i++) {
      if (Test-Path -LiteralPath (Join-Path $env:APPDATA 'Spotify\Apps')) { break }
      Start-Sleep -Seconds 2
    }
  }

  # --- Python ---
  $python = Find-Python
  if (-not $python -and -not $SkipPython) {
    Say 'Python не найден. Устанавливаю Python 3.14…'
    $pyDir = Join-Path $env:LOCALAPPDATA 'Programs\Python\Python314'
    $setup = Join-Path $env:TEMP ('python-3.14.0-amd64-' + [Guid]::NewGuid().ToString('N') + '.exe')
    Download-File 'https://www.python.org/ftp/python/3.14.0/python-3.14.0-amd64.exe' $setup
    $arguments = "/quiet InstallAllUsers=0 PrependPath=0 Include_pip=1 Include_test=0 Include_launcher=0 Include_doc=0 TargetDir=""$pyDir"""
    $installer = Start-Process -FilePath $setup -ArgumentList $arguments -Wait -PassThru
    Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
    if (-not (Test-Path -LiteralPath (Join-Path $pyDir 'python.exe'))) {
      Die "Python не установился (код $($installer.ExitCode)). Установите Python 3.10+ с python.org и повторите."
    }
    $python = Join-Path $pyDir 'python.exe'
  } elseif (-not $python) {
    Warn 'Python не найден (-SkipPython). Замены не смогут запускаться.'
  }
  if ($python) {
    & $python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 4)" 2>$null
    if ($LASTEXITCODE -ne 0) { Die "Нужен Python 3.10 или новее: $python" }
    Say "Python: $python"
  }

  # --- FFmpeg ---
  $ffDir = Join-Path $AppDir 'Tools\ffmpeg'
  $localFFmpeg = Join-Path $ffDir 'ffmpeg.exe'
  $localFFprobe = Join-Path $ffDir 'ffprobe.exe'
  if ((Test-Path -LiteralPath $localFFmpeg) -and (Test-Path -LiteralPath $localFFprobe)) {
    Say 'FFmpeg уже установлен в папке программы.'
  } else {
    $systemFFmpeg = Get-Command ffmpeg.exe -ErrorAction SilentlyContinue
    $systemFFprobe = Get-Command ffprobe.exe -ErrorAction SilentlyContinue
    $wingetFFmpeg = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\ffmpeg.exe'
    $wingetFFprobe = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links\ffprobe.exe'
    if (($systemFFmpeg -and $systemFFprobe) -or
        ((Test-Path -LiteralPath $wingetFFmpeg) -and (Test-Path -LiteralPath $wingetFFprobe)) -or
        ((Test-Path -LiteralPath 'C:\ffmpeg\bin\ffmpeg.exe') -and (Test-Path -LiteralPath 'C:\ffmpeg\bin\ffprobe.exe'))) {
      Say 'Использую FFmpeg из системы.'
    } elseif (-not $SkipFFmpeg) {
      Say 'FFmpeg не найден. Скачиваю сборку (около 120 МБ)…'
      $zip = Join-Path $env:TEMP ('ffmpeg-' + [Guid]::NewGuid().ToString('N') + '.zip')
      $unpack = Join-Path $env:TEMP ('ffmpeg-' + [Guid]::NewGuid().ToString('N'))
      Download-File 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip' $zip
      try {
        Expand-Archive -LiteralPath $zip -DestinationPath $unpack -Force
        $ffmpegFile = Get-ChildItem -LiteralPath $unpack -Recurse -Filter 'ffmpeg.exe' | Select-Object -First 1
        $ffprobeFile = Get-ChildItem -LiteralPath $unpack -Recurse -Filter 'ffprobe.exe' | Select-Object -First 1
        if (-not $ffmpegFile -or -not $ffprobeFile) { throw 'В архиве FFmpeg не найдены ffmpeg.exe и ffprobe.exe.' }
        New-Item -ItemType Directory -Path $ffDir -Force | Out-Null
        Copy-Item -LiteralPath $ffmpegFile.FullName -Destination $localFFmpeg -Force
        Copy-Item -LiteralPath $ffprobeFile.FullName -Destination $localFFprobe -Force
        Say 'FFmpeg установлен в папку программы.'
      } catch {
        Die "Не удалось установить FFmpeg: $($_.Exception.Message)"
      } finally {
        Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $unpack -Recurse -Force -ErrorAction SilentlyContinue
      }
    } else {
      Warn 'FFmpeg не найден (-SkipFFmpeg). Воспроизведение замен работать не будет.'
    }
  }

  # --- Spicetify ---
  $spicetify = $Spicetify
  if (-not (Test-Path -LiteralPath $spicetify)) {
    $cmd = Get-Command spicetify.exe -ErrorAction SilentlyContinue
    if ($cmd) { $spicetify = $cmd.Source } else { $spicetify = $null }
  }
  if (-not $spicetify -and -not $SkipSpicetify) {
    Say 'Устанавливаю Spicetify…'
    $installerScript = Join-Path $env:TEMP ('spicetify-install-' + [Guid]::NewGuid().ToString('N') + '.ps1')
    try {
      Download-File 'https://raw.githubusercontent.com/spicetify/cli/main/install.ps1' $installerScript
      Unblock-File -LiteralPath $installerScript -ErrorAction SilentlyContinue
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installerScript
      if ($LASTEXITCODE -ne 0) { throw "Официальный установщик Spicetify вернул код $LASTEXITCODE." }
    } catch {
      Warn "Официальный установщик Spicetify не сработал: $($_.Exception.Message). Пробую winget…"
      $winget = Get-Command winget.exe -ErrorAction SilentlyContinue
      if ($winget) {
        & $winget.Source install --id Spicetify.Spicetify -e --source winget --accept-package-agreements --accept-source-agreements --silent
      }
      if ($LASTEXITCODE -ne 0 -and -not (Test-Path -LiteralPath $Spicetify)) {
        Die 'Spicetify не установился. Установите его с spicetify.app и запустите INSTALL.bat снова.'
      }
    } finally {
      Remove-Item -LiteralPath $installerScript -Force -ErrorAction SilentlyContinue
    }
    if (Test-Path -LiteralPath $Spicetify) { $spicetify = $Spicetify }
    else {
      $cmd = Get-Command spicetify.exe -ErrorAction SilentlyContinue
      if ($cmd) { $spicetify = $cmd.Source }
    }
    if (-not $spicetify) { Die 'Spicetify не установился.' }
  } elseif (-not $spicetify) {
    Warn 'Spicetify не найден (-SkipSpicetify).'
  }
  if ($spicetify) { $env:Path = "$SpicetifyDir;$env:Path" }

  # --- конфигурация Spicetify ---
  if ($spicetify -and -not $SkipSpicetify) {
    Say 'Готовлю Spicetify: останавливаю Spotify и сохраняю конфигурацию…'
    Get-Process SpotifyModRepair -ErrorAction SilentlyContinue | Stop-Process -Force
    Get-Process Spotify -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 3

    if (-not (Test-Path -LiteralPath $Ini)) {
      New-Item -ItemType Directory -Path (Split-Path -Parent $Ini) -Force | Out-Null
      [IO.File]::WriteAllLines($Ini, @('[Setting]', ''), (New-Object Text.UTF8Encoding($false)))
    }
    $backupBase = if (Test-Path -LiteralPath $Ini) { "$Ini.bak-fkcensor-" + (Get-Date -Format 'yyyyMMdd-HHmmss') } else { $null }
    if ($backupBase) { Copy-Item -LiteralPath $Ini -Destination $backupBase -Force }

    $spotDir = if ($spot) { Split-Path -Parent $spot } else { Join-Path $env:APPDATA 'Spotify' }
    Set-Ini 'Setting' 'spotify_path' $spotDir
    Set-Ini 'Setting' 'prefs_path' (Join-Path $env:APPDATA 'Spotify\prefs')

    $current = @()
    $line = (Select-String -LiteralPath $Ini -Pattern '^\s*extensions\s*=' | Select-Object -First 1).Line
    if ($line) {
      $current = @(($line -replace '^\s*extensions\s*=', '').Split('|') |
        ForEach-Object { $_.Trim() } | Where-Object { $_ })
    }
    $newList = New-Object 'System.Collections.Generic.List[string]'
    foreach ($name in $current) { if (-not $newList.Contains($name)) { $newList.Add($name) } }
    $added = @()
    foreach ($name in $OurExtensions) {
      if (-not $newList.Contains($name)) {
        $newList.Add($name)
        $added += $name
      }
    }
    Set-Ini 'AdditionalOptions' 'extensions' ($newList -join '|')
    $appsLine = (Select-String -LiteralPath $Ini -Pattern '^\s*custom_apps\s*=' | Select-Object -First 1).Line
    $apps = @(($appsLine -replace '^\s*custom_apps\s*=', '' -split '\|') | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($apps -notcontains 'replacements') { $apps += 'replacements' }
    Set-Ini 'AdditionalOptions' 'custom_apps' ($apps -join '|')
    Say ("Расширения: " + ($newList -join '|'))

    New-Item -ItemType Directory -Path $AppDir -Force | Out-Null
    $statePath = Join-Path $AppDir 'install-state.json'
    $previousOwned = @()
    if (Test-Path -LiteralPath $statePath) {
      try {
        $previousState = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
        $previousOwned = @($previousState.addedExtensions)
      } catch {}
    } elseif (Test-Path -LiteralPath (Join-Path $AppDir 'SpotifyModRepair.exe')) {
      # Обновление установки предыдущей версии, где файла состояния ещё не было.
      $previousOwned = @($OurExtensions)
    }
    $owned = @($previousOwned + $added | Where-Object { $_ } | Select-Object -Unique)
    $state = @{
      version = $ProjectVersion
      installedAt = (Get-Date).ToString('o')
      addedExtensions = $owned
      configBackup = $backupBase
    }
    $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $statePath -Encoding UTF8
  } else {
    Get-Process SpotifyModRepair -ErrorAction SilentlyContinue | Stop-Process -Force
    Start-Sleep -Seconds 1
  }

  # Локальный S3 работает вместе с модулем замен. Содержимое бакета не меняем.
  $s3Exe = Join-Path $AppDir 'Tools\rclone.exe'
  if (!(Test-Path -LiteralPath $s3Exe)) {
    $package = Join-Path $env:TEMP ('spotify-s3-'+[guid]::NewGuid().ToString()+'.zip')
    try {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      New-Item -ItemType Directory -Force -Path (Split-Path $s3Exe) | Out-Null
      Download-File 'https://downloads.rclone.org/v1.76.1/rclone-v1.76.1-windows-amd64.zip' $package
      $archive = [IO.Compression.ZipFile]::OpenRead($package)
      try {
        $item = $archive.GetEntry('rclone-v1.76.1-windows-amd64/rclone.exe')
        [IO.Compression.ZipFileExtensions]::ExtractToFile($item,$s3Exe,$false)
      } finally { $archive.Dispose() }
    } catch { Write-Warning "Локальный S3 не установлен. Импорт через папку доступен. $_" }
    finally { if (Test-Path -LiteralPath $package) { Remove-Item -LiteralPath $package } }
  }

  # --- файлы приложения и расширения ---
  if (-not $python) { Die 'Без Python установка замен невозможна.' }
  Say 'Устанавливаю F_ckCensorSpotify…'
  $deploy = Join-Path $SourceRoot 'src\repair\deploy-replacements.py'
  & $python -X utf8 $deploy
  if ($LASTEXITCODE -ne 0) { Die "Не удалось подготовить модуль замен (код $LASTEXITCODE)." }

  New-Item -ItemType Directory -Path $SpExtensions -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $SourceRoot 'src\extensions\adblock.js') -Destination (Join-Path $SpExtensions 'adblock.js') -Force
  Copy-Item -LiteralPath (Join-Path $SourceRoot 'src\extensions\spotify-ad-guard.js') -Destination (Join-Path $SpExtensions 'spotify-ad-guard.js') -Force
  if (Test-Path -LiteralPath $LiveExtensions) {
    foreach ($name in $OurExtensions) {
      $generated = Join-Path $SpExtensions $name
      if (Test-Path -LiteralPath $generated) {
        Copy-Item -LiteralPath $generated -Destination (Join-Path $LiveExtensions $name) -Force
      }
    }
  }

  if ($spicetify -and -not $SkipSpicetify -and -not $NoApply) {
    Say 'Применяю расширения Spicetify…'
    & $spicetify -q -n apply
    if ($LASTEXITCODE -ne 0) {
      & $spicetify --bypass-admin -q -n apply
    }
    if ($LASTEXITCODE -ne 0) {
      if ($backupBase -and (Test-Path -LiteralPath $backupBase)) { Copy-Item -LiteralPath $backupBase -Destination $Ini -Force }
      Die "spicetify apply завершился с ошибкой ($LASTEXITCODE). Конфигурация Spicetify восстановлена из резервной копии."
    }
    Say 'Расширения подключены.'
  }

  # --- запуск помощника вместе с Spotify ---
  $exe = Join-Path $AppDir 'SpotifyModRepair.exe'
  if (-not (Test-Path -LiteralPath $exe)) { Die "Не найден $exe после установки." }
  $startup = [Environment]::GetFolderPath('Startup')
  $desktop = [Environment]::GetFolderPath('Desktop')
  $shell = New-Object -ComObject WScript.Shell
  foreach ($name in 'F_ckCensorSpotify.lnk','SoundCloud Downloads.lnk') {
    $oldLink = Join-Path $startup $name
    if (-not (Test-Path -LiteralPath $oldLink)) { continue }
    $link = $shell.CreateShortcut($oldLink)
    if ($link.TargetPath -eq $exe -or $link.Arguments.Contains((Join-Path $AppDir 'SoundCloud\download.py'))) {
      Remove-Item -LiteralPath $oldLink
    }
  }
  New-Shortcut (Join-Path $desktop 'F_ckCensorSpotify.lnk') $exe '--launch' $AppDir 'Открыть Spotify с F_ckCensorSpotify'
  $spotifyPath = Join-Path $env:APPDATA 'Spotify\Spotify.exe'
  foreach ($folder in $desktop,([Environment]::GetFolderPath('Programs')),
           (Join-Path $env:APPDATA 'Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar')) {
    $path = Join-Path $folder 'Spotify.lnk'
    if (-not (Test-Path -LiteralPath $path)) { continue }
    $link = $shell.CreateShortcut($path)
    if ($link.TargetPath -eq $spotifyPath -and -not $link.Arguments) {
      $link.TargetPath = $exe
      $link.Arguments = '--launch'
      $link.WorkingDirectory = $AppDir
      $link.IconLocation = "$spotifyPath,0"
      $link.Save()
    }
  }
  Say 'Помощник работает вместе со Spotify, в том числе в трее.'

  # --- дополнительный модуль SoundCloud ---
  if ($WithSoundCloud) {
    Say 'Устанавливаю дополнительный модуль SoundCloud…'
    $scSource = Join-Path $SourceRoot 'src\soundcloud'
    $scDir = Join-Path $AppDir 'SoundCloud'
    if (-not (Test-Path -LiteralPath $scSource)) {
      Warn 'В архиве нет папки SoundCloud. Модуль пропущен.'
    } else {
      New-Item -ItemType Directory -Path $scDir -Force | Out-Null
      & $python -m pip install --disable-pip-version-check --no-warn-script-location --target (Join-Path $scDir 'packages') -r (Join-Path $scSource 'requirements.txt')
      if ($LASTEXITCODE -ne 0) {
        Warn 'Не удалось установить зависимости SoundCloud. Модуль не установлен.'
      } else {
        foreach ($name in @('download.py', 'match.py', 'catalog.py', 'other-sources-report.py', 'test_download.py', 'report.html')) {
          Copy-Item -LiteralPath (Join-Path $scSource $name) -Destination (Join-Path $scDir $name) -Force
        }
        $examples = @{
          'choices.example.json' = 'choices.json'
          'external-choices.example.json' = 'external-choices.json'
          'fallbacks.example.json' = 'fallbacks.json'
        }
        foreach ($from in $examples.Keys) {
          $to = Join-Path $scDir $examples[$from]
          if (-not (Test-Path -LiteralPath $to)) {
            Copy-Item -LiteralPath (Join-Path $scSource $from) -Destination $to -Force
          }
        }
        Say 'Модуль SoundCloud установлен.'
      }
    }
  }

  # --- запуск ---
  if (Get-Process Spotify -ErrorAction SilentlyContinue) {
    Start-Process -FilePath $exe -WorkingDirectory $AppDir -WindowStyle Hidden
  } elseif (-not $NoLaunch -and $spot) {
    Say 'Запускаю Spotify вместе с помощником…'
    Start-Process -FilePath $exe -ArgumentList '--launch' -WorkingDirectory $AppDir -WindowStyle Hidden
  }

  Write-Host ''
  Write-Host '  Готово!' -ForegroundColor Green
  Write-Host ''
  Write-Host '  Откройте Spotify: в боковой панели появится раздел «Замены».'
  Write-Host '  Отмечайте подозрительные треки флажком в проигрывателе.'
  Write-Host ''
  Write-Host "  Установлено в: $AppDir" -ForegroundColor DarkGray
  Write-Host '  Удалить: UNINSTALL.bat из папки репозитория.' -ForegroundColor DarkGray
  Write-Host ''
  if (-not $NoPause) { Read-Host 'Установка завершена. Enter — закрыть' }
} catch {
  Die $_.Exception.Message
} finally {
  if ($BootstrapDir -and (Test-Path -LiteralPath $BootstrapDir)) {
    Remove-Item -LiteralPath $BootstrapDir -Recurse -Force -ErrorAction SilentlyContinue
  }
}
