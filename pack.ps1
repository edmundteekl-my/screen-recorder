# Build a portable, double-clickable program (no node/npm/bat needed).
# Usage: powershell -ExecutionPolicy Bypass -File .\pack.ps1
# Output: build\ScreenRecorder\ScreenRecorder.exe
# NOTE: keep this file ASCII-only -- Windows PowerShell 5.1 reads BOM-less
# files as ANSI and mangles non-ASCII text, which breaks parsing.

$ErrorActionPreference = 'Stop'

$root    = $PSScriptRoot
$distDir = Join-Path $root 'node_modules\electron\dist'
$outDir  = Join-Path $root 'build\ScreenRecorder'
$appDir  = Join-Path $outDir 'resources\app'
$targetExe = Join-Path $outDir 'ScreenRecorder.exe'

if (-not (Test-Path $distDir)) {
    throw "Electron runtime not found: $distDir. Run 'npm install' first."
}

# the running app locks its own files
Get-Process -Name 'ScreenRecorder' -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Milliseconds 800

if (-not (Test-Path (Join-Path $outDir 'resources'))) {
    Write-Host "[1/3] first build: copying Electron runtime -> $outDir"
    New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    # /XF electron.exe: never bring back the original exe name
    robocopy $distDir $outDir /E /XF electron.exe /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null
} else {
    Write-Host "[1/3] reusing existing runtime, syncing sources only"
}

if (-not (Test-Path $targetExe)) {
    $srcExe = Join-Path $outDir 'electron.exe'
    if (-not (Test-Path $srcExe)) { throw "runtime has no electron.exe; delete $outDir and rebuild" }
    Move-Item $srcExe $targetExe
    Write-Host "      renamed main binary -> ScreenRecorder.exe"
}

Write-Host "[2/3] syncing app code -> resources\app"
New-Item -ItemType Directory -Force -Path $appDir | Out-Null
Copy-Item (Join-Path $root 'package.json') $appDir -Force
robocopy (Join-Path $root 'src') (Join-Path $appDir 'src') /E /NFL /NDL /NJH /NJS /NP /R:1 /W:1 | Out-Null

Write-Host "[3/3] done"
$size = (Get-ChildItem $outDir -Recurse -File | Measure-Object -Property Length -Sum).Sum / 1MB
Write-Host ("      exe : {0}" -f $targetExe)
Write-Host ("      size: {0:N0} MB" -f $size)
Write-Host ("      recordings: {0}" -f (Join-Path $outDir 'output'))
