param(
  # 一键自测：启动程序 -> 录一小段 -> 停止 -> 转码，然后打印关键日志行。
  [string]$Source  = "screen",              # screen | window
  [string]$Audio   = "none",                # none | system | mic | mix
  [string]$Pattern = "rec_{date}_{time}",
  [int]$WaitSeconds = 16,
  # 录制中直接请求关闭窗口，验证「关窗保护」能否把录制收尾成可播放文件
  [switch]$Close,
  [string]$LogPath = "$env:TEMP\sr-selftest.log"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$packaged = ".\build\ScreenRecorder\ScreenRecorder.exe"
if (Test-Path $packaged) {
  $exe = $packaged
  $exeArgs = @()
} else {
  $exe = ".\node_modules\electron\dist\electron.exe"
  if (-not (Test-Path $exe)) { throw "electron not installed. run: npm install" }
  $exeArgs = @(".")
}

$env:SR_SELFTEST         = "1"
$env:SR_SELFTEST_SOURCE  = $Source
$env:SR_SELFTEST_AUDIO   = $Audio
$env:SR_SELFTEST_PATTERN = $Pattern
$env:SR_LOG              = $LogPath
if ($Close) { $env:SR_SELFTEST_CLOSE = "1" } else { Remove-Item Env:\SR_SELFTEST_CLOSE -ErrorAction SilentlyContinue }

if (Test-Path $LogPath) { Remove-Item $LogPath -Force }

Write-Host "using : $exe"
Write-Host "log   : $LogPath"
$proc = Start-Process -FilePath $exe -ArgumentList $exeArgs -PassThru -WindowStyle Hidden
Start-Sleep -Seconds $WaitSeconds

Get-Process electron -ErrorAction SilentlyContinue | Stop-Process -Force
if (-not $proc.HasExited) { $proc | Stop-Process -Force }

if (-not (Test-Path $LogPath)) { throw "no log produced, program failed to start" }

Write-Host "`n--- key lines ---"
Get-Content $LogPath | Where-Object {
  $_ -match "recording started|recording stopped|converted|preview ok|filenamePattern|write stream error|ERROR"
} | ForEach-Object { $_ }

Write-Host "`n--- recent outputs ---"
Get-ChildItem output -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 5 Name, Length, LastWriteTime
