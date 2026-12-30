# 常见问题

## 录制相关

### Q：选「单个窗口」后报错 `Could not start video source`

这是 Chromium 的 WGC（Windows Graphics Capture）在建立 `GraphicsCaptureItem` 时失败，本机复现过，与显卡性能无关。已知诱因：

1. **在远程桌面 / 远程控制会话里运行**（RDP、TeamViewer、AnyDesk、Parsec 等）。远程会话的图形栈不提供窗口级捕获，切回本地物理机直连再试。
2. **目标窗口受保护**（带 `SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)` 的窗口，常见于部分密码管理器、播放器、DD 类软件）。这类窗口从像素层面就不允许被读。
3. 目标窗口刚被最小化或正在关闭，句柄失效——刷新源列表后重选。

排查顺序：先换一个普通记事本窗口试，能录说明是目标窗口的问题；不能录则多为远程会话环境。

> 整屏录制（DXGI Desktop Duplication）不走 WGC，通常不受此影响，可用它兜底。

### Q：录出来的视频是黑屏 / 灰屏

- 播放受 DRM/OPM 保护的内容时，DXGI 层可能返回黑帧。先做 3 秒短录验证。
- HDR 显示器开启 HDR 时录制可能偏灰，可临时关掉 HDR 再录。
- 锁屏（Win+L）后采集会被系统中断，录制中断属正常现象。

### Q：录到一半没声音了

系统处于完全静音/长时间无声时，WASAPI Loopback 轨可能被系统回收。想让全程都保留音轨，可在录制期间保持有声音输出（例如播放一段低音量音乐），或改用「麦克风」模式。

### Q：为什么默认格式是 WebM 而不是 MP4

Chromium 的 MP4 muxer 不支持分段写入，只能等停止后一次性落盘，长录会吃满内存（见 README「实测结论」）。WebM 可以边录边写，内存恒定；停止后自动用 ffmpeg 转 MP4。若机器上没有 ffmpeg，会保留 WebM（可用浏览器直接播放，也能被大多数剪辑软件导入）。

### Q：视频文件损坏 / 播放器读不出时长

录制进程被强杀、断电、或写盘失败（磁盘满、U 盘被拔出）时，WebM 会缺少收尾的 duration 元数据，画面仍可播放但进度条不可拖。可尝试修复：

```powershell
ffmpeg -i broken.webm -c copy fixed.webm
```

程序在写盘出错时不会假装成功，会在结果条上明确提示「写入磁盘时出错，文件可能不完整」。

### Q：录出来的画面模糊 / 分辨率不对

程序按采集源的物理像素采集，请确认：

- Windows 显示设置里的「缩放」是否被你当成分辨率理解（缩放 150% 不代表录制分辨率变化）。
- 录制完成后是否被播放器缩放。用 `ffprobe` 确认实际分辨率：

```powershell
ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 output\rec_xxx.mp4
```

### Q：录到一半拔了外接屏 / 关掉了被录的窗口，文件还在吗

在。采集源消失时程序会立刻走正常的停止流程，把已经被录制下来的画面写成完整可播放文件，
并在界面提示「采集源已断开」。文件长度只到断开那一刻，断线之后的内容不存在。
同理，锁屏或显示器休眠属于「画面冻结」而不是断开，程序会提示静默，但录制仍在继续，
解锁后画面会恢复。

### Q：录制中不小心点了关闭窗口，会丢录像吗

不会。关闭动作会被拦下，程序先把当前录制收尾存盘，存完才真正退出；若 12 秒内没完成，
会兜底强制收尾写流，保证窗口一定能关掉。这条路径不触发 MP4 转码（避免等待让人以为卡死），
所以产出是 WebM，需要 MP4 可以下次打开程序手动转，或直接用任何支持 WebM 的播放器查看。

## 安装与环境

### Q：双击 exe 弹出「Windows 已保护你的电脑」

程序未做代码签名（个人工具，签名证书成本较高）。点「更多信息」→「仍要运行」。想彻底避免只能购买代码签名证书后重新打包。

### Q：提示未找到 ffmpeg

安装方式任选其一：

```powershell
winget install Gyan.FFmpeg          # 推荐，装完重开程序
scoop install ffmpeg
```

或手动下载后把 `ffmpeg.exe` 放到 `C:\ffmpeg\bin\`。程序会在以下位置查找：`PATH`、WinGet Links、`Program Files\ffmpeg\bin`、`C:\ffmpeg\bin`。

### Q：能录多久？有大小限制吗

没有时长限制，取决于磁盘空间。默认 12 Mbps 下约 90 MB/分钟。文件按 1 秒分片边录边写，内存占用与时长无关。

### Q：支持 macOS / Linux 吗

不支持。核心依赖的 `desktopCapturer` 音频回环（`loopback`）与 WGC 采集器是 Windows 专有实现。

## 快捷键

### Q：`Ctrl+Shift+F9` 按了没反应

该组合可能被其它软件占用（部分输入法、录屏软件、IDE 会抢占全局快捷键）。状态栏会提示注册失败；此时用界面按钮操作。修改默认快捷键需要改 `src/main/index.js` 里的 `registerGlobalShortcut` 调用后重新打包。
