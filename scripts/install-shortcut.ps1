#
# Create desktop shortcuts for the local app.
#   - Silent  : VBS launcher, no console window
#   - Debug   : BAT launcher, visible console with pause on exit
#
# Usage: powershell -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1
#
# CRITICAL: this file is kept fully ASCII (no Chinese, no special chars in comments).
# Windows PowerShell 5.1 reads .ps1 files without BOM using the system ANSI codepage
# (CP936 on Chinese Windows). Any UTF-8 multibyte sequence in this file would be
# mis-tokenized and corrupt nearby lines, including variable assignments.
#
# Chinese display names are built via [char] unicode escapes at runtime instead.
#

$ErrorActionPreference = 'Stop'

# Project root = parent of this scripts/ folder
$scriptDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectDir = Split-Path -Parent $scriptDir

$vbsPath = Join-Path $projectDir 'scripts\start-app.vbs'
$batPath = Join-Path $projectDir 'scripts\start-app-debug.bat'

# Build Chinese display name "AI <wolf><person><kill>" via unicode escapes.
# 0x72FC=wolf, 0x4EBA=person, 0x6740=kill, 0x8C03=adjust, 0x8BD5=try
$wolfWord  = [char]0x72FC + [char]0x4EBA + [char]0x6740
$debugWord = [char]0x8C03 + [char]0x8BD5

$desktop    = [Environment]::GetFolderPath('Desktop')
$silentLnk  = Join-Path $desktop ('AI ' + $wolfWord + '.lnk')
$debugLnk   = Join-Path $desktop ('AI ' + $wolfWord + ' (' + $debugWord + ').lnk')

$descSilent = 'AI ' + $wolfWord + ' (local launcher)'
$descDebug  = 'AI ' + $wolfWord + ' (debug, visible console)'

$customIcon  = Join-Path $projectDir 'assets\icon.ico'
$electronBin = Join-Path $projectDir 'node_modules\electron\dist\electron.exe'

if (-not (Test-Path $vbsPath)) { throw "Start script not found: $vbsPath" }
if (-not (Test-Path $batPath)) { throw "Debug script not found: $batPath" }

Write-Host "Project dir   : $projectDir"
Write-Host "VBS launcher  : $vbsPath"
Write-Host "BAT launcher  : $batPath"
Write-Host "Silent shortcut: $silentLnk"
Write-Host "Debug shortcut : $debugLnk"

# Force-refresh: delete old .lnk so Windows reloads icons
foreach ($p in @($silentLnk, $debugLnk)) {
    if (Test-Path $p) { Remove-Item $p -Force }
}

$WshShell = New-Object -ComObject WScript.Shell

function New-AppShortcut {
    param(
        [string]$LnkPath,
        [string]$Target,
        [string]$Description,
        [string]$IconPath
    )
    $sc = $WshShell.CreateShortcut($LnkPath)
    $sc.TargetPath       = $Target
    $sc.WorkingDirectory = $projectDir
    $sc.Description      = $Description
    if ($IconPath -and (Test-Path $IconPath)) {
        $sc.IconLocation = "$IconPath,0"
    }
    $sc.Save()
}

# Pick best available icon
$iconForUse = $null
if (Test-Path $customIcon) {
    $iconForUse = $customIcon
} elseif (Test-Path $electronBin) {
    $iconForUse = $electronBin
    Write-Warning 'Custom icon missing. Using electron.exe icon.'
}

New-AppShortcut -LnkPath $silentLnk -Target $vbsPath -Description $descSilent -IconPath $iconForUse
New-AppShortcut -LnkPath $debugLnk  -Target $batPath -Description $descDebug  -IconPath $iconForUse

Write-Host ''
Write-Host '[OK] Two shortcuts created on Desktop.' -ForegroundColor Green
Write-Host '     1. Silent  - normal use'
Write-Host '     2. Debug   - double-click if silent does nothing'
