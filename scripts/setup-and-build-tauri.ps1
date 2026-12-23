#requires -Version 5.1
$ErrorActionPreference = 'Stop'

# Always run from project root (parent of scripts\)
$ProjectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $ProjectRoot

function Write-Step([string]$Label, [string]$Message) {
  Write-Host ""
  Write-Host "[$Label] $Message" -ForegroundColor Cyan
}

function Write-Ok([string]$Message) {
  Write-Host "       [OK] $Message" -ForegroundColor Green
}

function Write-Warn([string]$Message) {
  Write-Host "       [WARN] $Message" -ForegroundColor Yellow
}

function Refresh-Path {
  $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  $combined = "$machinePath;$userPath"
  $cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
  $nodeDir = Join-Path $env:ProgramFiles 'nodejs'
  foreach ($extra in @($cargoBin, $nodeDir)) {
    if ((Test-Path $extra) -and ($combined -notlike "*$extra*")) {
      $combined = "$extra;$combined"
    }
  }
  $env:Path = $combined
}

function Test-Command([string]$Name) {
  return $null -ne (Get-Command $Name -ErrorAction SilentlyContinue)
}

function Test-Winget {
  if (-not (Test-Command 'winget')) {
    Write-Host ""
    Write-Host "[ERROR] Windows Package Manager (winget) was not found." -ForegroundColor Red
    Write-Host "        Install 'App Installer' from the Microsoft Store, or install manually:" -ForegroundColor Red
    Write-Host "        - Node.js 22 LTS: https://nodejs.org/"
    Write-Host "        - Rust (rustup): https://rustup.rs/"
    Write-Host "        - VS 2022 Build Tools (C++ workload): https://visualstudio.microsoft.com/visual-cpp-build-tools/"
    exit 1
  }
}

function Test-CppBuildTools {
  $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
  if (-not (Test-Path $vswhere)) {
    return $false
  }
  $found = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath 2>$null
  return [bool]($found -and $found.Trim().Length -gt 0)
}

function Get-NodeMajorVersion {
  try {
    $raw = (& node -v 2>$null).Trim()
    if ($raw -match '^v(\d+)\.') {
      return [int]$Matches[1]
    }
  } catch {
    return 0
  }
  return 0
}

Refresh-Path

Write-Step '1/5' 'Checking Node.js 22+...'
$nodeMajor = Get-NodeMajorVersion
if ($nodeMajor -ge 20) {
  Write-Ok "Node.js $(& node -v) found."
} else {
  Test-Winget
  Write-Host '       Installing Node.js LTS via winget...'
  winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to install Node.js LTS (winget exit code $LASTEXITCODE)."
  }
  Refresh-Path
  if ((Get-NodeMajorVersion) -lt 20) {
    throw 'Node.js was installed, but could not be detected in PATH. Please reboot or rerun BUILD-LEAGUTILITY.bat.'
  }
  Write-Ok "Node.js $(& node -v) installed."
}

Write-Step '2/5' 'Checking Rust toolchain (cargo)...'
if (Test-Command 'cargo') {
  Write-Ok "Rust $(& cargo --version) found."
} else {
  Test-Winget
  Write-Host '       Installing Rust (rustup) via winget...'
  winget install --id Rustlang.Rustup -e --source winget --accept-package-agreements --accept-source-agreements
  if ($LASTEXITCODE -ne 0) {
    throw "Failed to install Rustup (winget exit code $LASTEXITCODE)."
  }
  Refresh-Path
  if (Test-Command 'rustup') {
    & rustup default stable
    if ($LASTEXITCODE -ne 0) {
      Write-Warn 'rustup default stable returned a non-zero exit code; continuing.'
    }
  }
  if (-not (Test-Command 'cargo')) {
    throw 'Rust was installed, but cargo is not in PATH yet. Close this window and double-click BUILD-LEAGUTILITY.bat again.'
  }
  Write-Ok "Rust $(& cargo --version) installed."
}

Write-Step '3/5' 'Checking Visual Studio C++ Build Tools...'
if (Test-CppBuildTools) {
  Write-Ok 'Visual Studio C++ Build Tools found.'
} else {
  Test-Winget
  Write-Host '       Installing Visual Studio 2022 Build Tools (Desktop development with C++)...'
  Write-Host '       Note: This download is a few GB and may take several minutes. Accept the UAC prompt if asked.' -ForegroundColor Yellow
  winget install --id Microsoft.VisualStudio.2022.BuildTools -e --source winget --accept-package-agreements --accept-source-agreements --override "--wait --quiet --norestart --nocache --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
  if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne 3010) {
    throw "Failed to install Visual Studio 2022 Build Tools (exit code $LASTEXITCODE)."
  }
  if (-not (Test-CppBuildTools)) {
    Write-Warn 'Build Tools installer finished, continuing (if compilation fails, reboot Windows and rerun).'
  } else {
    Write-Ok 'Visual Studio C++ Build Tools installed.'
  }
}

Write-Step '4/5' 'Installing project dependencies (npm install)...'
& npm.cmd install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) {
  Write-Warn 'Standard npm install hit a conflict; retrying with --legacy-peer-deps...'
  & npm.cmd install --legacy-peer-deps --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) {
    throw "npm install failed (exit code $LASTEXITCODE)."
  }
}
Write-Ok 'Dependencies ready.'

# Optional C/C++ OBS Studio fork sidecar build
if ($env:LIBOBS_INCLUDE_DIR -and $env:LIBOBS_LIBRARY -and (Test-Command 'cmake')) {
  Write-Host '       Building optional obs-sidecar against LIBOBS_INCLUDE_DIR...'
  & cmake -S obs-sidecar -B obs-sidecar\build -DWITH_LIBOBS=ON "-DLIBOBS_INCLUDE_DIR=$env:LIBOBS_INCLUDE_DIR" "-DLIBOBS_LIBRARY=$env:LIBOBS_LIBRARY"
  if ($LASTEXITCODE -ne 0) { throw 'obs-sidecar CMake configure failed.' }
  & cmake --build obs-sidecar\build --config Release
  if ($LASTEXITCODE -ne 0) { throw 'obs-sidecar CMake build failed.' }
}

Write-Step '5/5' 'Building Leagutility Windows installer (Tauri v2 + Rust)...'
Write-Host '       First build downloads Rust crates and compiles the release .exe (~3-8 minutes).' -ForegroundColor Yellow
& npx.cmd --yes @tauri-apps/cli@2 build
if ($LASTEXITCODE -ne 0) {
  throw "Tauri build failed (exit code $LASTEXITCODE)."
}

$SidecarExe = Join-Path $ProjectRoot 'obs-sidecar\build\Release\leagutility-obs-sidecar.exe'
$ReleaseDir = Join-Path $ProjectRoot 'src-tauri\target\release'
if (Test-Path $SidecarExe) {
  Copy-Item -Path $SidecarExe -Destination $ReleaseDir -Force
  Write-Ok 'Copied obs-sidecar executable next to leagutility.exe.'
}

$NsisDir = Join-Path $ReleaseDir 'bundle\nsis'
$Installer = $null
if (Test-Path $NsisDir) {
  $Installer = Get-ChildItem -Path $NsisDir -Filter '*-setup.exe' | Sort-Object LastWriteTime -Descending | Select-Object -First 1
}

Write-Host ""
Write-Host '========================================================' -ForegroundColor Green
Write-Host '  SUCCESS! Leagutility for Windows is ready.' -ForegroundColor Green
Write-Host '========================================================' -ForegroundColor Green
if ($Installer) {
  Write-Host "  Installer : $($Installer.FullName)"
  Start-Process 'explorer.exe' -ArgumentList "/select,`"$($Installer.FullName)`""
  Write-Host ""
  $answer = Read-Host 'Run the Leagutility installer now? (Y/N)'
  if ($answer -match '^[Yy]') {
    Start-Process $Installer.FullName
  }
} else {
  $Standalone = Join-Path $ReleaseDir 'leagutility.exe'
  Write-Host "  Standalone: $Standalone"
  if (Test-Path $Standalone) {
    Start-Process 'explorer.exe' -ArgumentList "/select,`"$Standalone`""
  }
}
Write-Host ""
Write-Host 'Tip: Paste your Riot API key in Settings -> Account & API after launching.'
