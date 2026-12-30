param(
  # 一键自测：启动程序 -> 录一小段 -> 停止 -> 转码，然后打印关键日志行。
  [string]$Source  = "screen",              # screen | window
  [string]$Audio   = "none",                # none | system | mic | mix
  [string]$Pattern = "rec_{date}_{time}",
  [int]$WaitSeconds = 16,
  # 录制中直接请求关闭窗口，验证「关窗保护」能否把录制收尾成可播放文件
  [switch]$Close,
  # 大于 0 时把分段时长阈值压到这么多秒，用来验证切段；0 = 用界面设置
  [int]$SegmentSeconds = 0,
  # 录制时长（秒），0 = 默认 4.5 秒
  [int]$RecordSeconds = 0,
  # 只做崩溃恢复：列出残留 .part 并修好第一个，不录制
  [switch]$Repair,
  # 大于 0 时把低磁盘水位抬到这么多 MB，并每 5 秒检查一次，用来验证低磁盘保护
  [int]$LowDiskMB = 0,
  # 大于 0 时把单段大小阈值压到这么多 MB，用来验证按大小切段
  [double]$SegmentMB = 0,
  # 用不存在的 ffmpeg 路径，验证转码失败时保留原件并记录日志
  [switch]$BadFfmpeg,
  # 转码成功后删除原 WebM（验证原件保留策略）
  [switch]$DeleteOriginal,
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
if ($SegmentSeconds -gt 0) { $env:SR_SEGMENT_SECONDS = "$SegmentSeconds" } else { Remove-Item Env:\SR_SEGMENT_SECONDS -ErrorAction SilentlyContinue }
if ($RecordSeconds -gt 0) { $env:SR_SELFTEST_SECONDS = "$RecordSeconds" } else { Remove-Item Env:\SR_SELFTEST_SECONDS -ErrorAction SilentlyContinue }
if ($Repair) { $env:SR_SELFTEST_REPAIR = "1" } else { Remove-Item Env:\SR_SELFTEST_REPAIR -ErrorAction SilentlyContinue }
if ($LowDiskMB -gt 0) {
  $env:SR_LOW_DISK_MB = "$LowDiskMB"
  $env:SR_LOW_DISK_SECONDS = "5"
} else {
  Remove-Item Env:\SR_LOW_DISK_MB -ErrorAction SilentlyContinue
  Remove-Item Env:\SR_LOW_DISK_SECONDS -ErrorAction SilentlyContinue
}
if ($SegmentMB -gt 0) { $env:SR_SEGMENT_MB = "$SegmentMB" } else { Remove-Item Env:\SR_SEGMENT_MB -ErrorAction SilentlyContinue }
if ($DeleteOriginal) { $env:SR_SELFTEST_DELETE_ORIGINAL = "1" } else { Remove-Item Env:\SR_SELFTEST_DELETE_ORIGINAL -ErrorAction SilentlyContinue }
if ($BadFfmpeg) { $env:SR_FFMPEG_PATH = "C:\__no_such_dir__\ffmpeg.exe" } else { Remove-Item Env:\SR_FFMPEG_PATH -ErrorAction SilentlyContinue }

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
  $_ -match "recording started|recording stopped|converted|preview ok|filenamePattern|write stream error|ERROR" -or
  $_ -match "segment|recovery|crash part|low disk|backpressure|\.part|convert"
} | ForEach-Object { $_ }

Write-Host "`n--- recent outputs ---"
Get-ChildItem output -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 8 Name, Length, LastWriteTime

