param(
  [string]$EngineDir = "$env:APPDATA\Leagutility\obs-engine",
  [string]$OutputDir = "$env:USERPROFILE\Videos\Leagutility",
  [int]$Width = 1920,
  [int]$Height = 1080,
  [int]$Fps = 60,
  [int]$ReplaySec = 30
)

$ErrorActionPreference = "Stop"

Write-Host "Configuring Leagutility Native Recording Engine..." -ForegroundColor Cyan
New-Item -ItemType Directory -Force -Path $EngineDir | Out-Null
New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $OutputDir "Clips") | Out-Null

$cfgRoot = Join-Path $EngineDir "config\obs-studio"
$profileDir = Join-Path $cfgRoot "basic\profiles\Leagutility"
$sceneDir = Join-Path $cfgRoot "basic\scenes"
$wsDir = Join-Path $cfgRoot "plugin_config\obs-websocket"

New-Item -ItemType Directory -Force -Path $profileDir, $sceneDir, $wsDir | Out-Null

$basicIni = @"
[General]
Name=Leagutility

[Video]
BaseCX=$Width
BaseCY=$Height
OutputCX=$Width
OutputCY=$Height
FPSType=0
FPSCommon=$Fps

[Output]
Mode=Simple

[SimpleOutput]
FilePath=$($OutputDir -replace '\\', '/')
RecFormat2=mp4
RecEncoder=nvenc
RecQuality=Stream
RecRB=true
RecRBTime=$ReplaySec
RecRBSize=512
"@

Set-Content -Path (Join-Path $profileDir "basic.ini") -Value $basicIni -Encoding UTF8

$wsConfig = @{
  server_enabled = $true
  server_port = 4455
  auth_required = $false
  alerts_enabled = $false
  first_load = $false
} | ConvertTo-Json -Depth 3

Set-Content -Path (Join-Path $wsDir "config.json") -Value $wsConfig -Encoding UTF8

Write-Host "Done. Engine profile created at $EngineDir" -ForegroundColor Green
Write-Host "Recordings folder: $OutputDir" -ForegroundColor Gray
