---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 5ba25ecb08c7cc705ebb8a749ffaf277_23c9524a041611f2a542525400999e63
    ReservedCode1: hTvF7Vb29bdjx8MVPbR8vbNPte7HuWqV5dO8s6bIEMVeUDpSV9jL3zz1j1G2uSefs3/lqBUJAJ48NDO6HSkpyK9tczkAtiwCHExMB8MWFT81pvtfEmO8Mfjx46UeHOLIxJ6xDoSMTFopBUmGuEzCD3z/DvL1QX0D3IMMcFj7yjownaGa+DxT6x3urXU=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 5ba25ecb08c7cc705ebb8a749ffaf277_23c9524a041611f2a542525400999e63
    ReservedCode2: hTvF7Vb29bdjx8MVPbR8vbNPte7HuWqV5dO8s6bIEMVeUDpSV9jL3zz1j1G2uSefs3/lqBUJAJ48NDO6HSkpyK9tczkAtiwCHExMB8MWFT81pvtfEmO8Mfjx46UeHOLIxJ6xDoSMTFopBUmGuEzCD3z/DvL1QX0D3IMMcFj7yjownaGa+DxT6x3urXU=
---

# Screen Recorder

> 一个不用安装、不用登录、打开就能录的 Windows 桌面录屏工具。
> 整屏或单窗口采集 · 系统声音回环 + 麦克风混音 · 录制前实时预览 · 文件名模板 · 录完自动转 MP4。

[![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6?logo=windows)](https://www.microsoft.com/windows)
[![Electron](https://img.shields.io/badge/Electron-32-47848F?logo=electron)](https://www.electronjs.org/)
[![License](https://img.shields.io/badge/license-MIT-green)](LICENSE)
[![No Telemetry](https://img.shields.io/badge/telemetry-none-success)](SECURITY.md)

![演示动图](docs/demo.gif)

> 动图约 1.2 MB；想要更清晰的版本，可以看 [docs/demo.mp4](docs/demo.mp4)（0.23 MB）。

![界面截图](docs/screenshot.png)

---

## 为什么选它

市面上的录屏工具大多走向两个极端：要么像 OBS 一样功能齐全但上手成本高，要么像系统自带工具一样简单但缺功能（Xbox Game Bar 单窗口且限 4 小时，剪映录屏不能自选音频源）。这个工具只做一件事，并把这件事做扎实：

| 能力 | 说明 |
| --- | --- |
| **免安装** | 打包后是一个 `build\ScreenRecorder` 文件夹，拷到任何 Windows 机器双击即用，不写注册表、不装服务 |
| **录制前预览** | 选好源先看到真实画面再按开始，避免录完才发现抓错窗口或抓到黑屏 |
| **系统声 + 麦克风** | WASAPI Loopback 抓系统输出，与麦克风在 `AudioContext` 内混音，不用装虚拟声卡 |
| **自动转 MP4** | 录制走 WebM 流式写盘（内存恒定），停止后用 ffmpeg 转成 H.264/AAC 的 MP4，直接能发微信、能进剪辑软件 |
| **文件名模板** | 用 `{date}{time}{source}` 等占位符自定义命名，录十条也不会出现 `新建文件夹(3)` |
| **无遥测** | 不上传、不统计、不联网校验，断网可用（见 [SECURITY.md](SECURITY.md)） |

### 和 OBS / Game Bar / ShareX 的差别

| | 本工具 | OBS Studio | Xbox Game Bar | ShareX |
| --- | --- | --- | --- | --- |
| 上手成本 | 双击即用，开箱就是录屏 | 需要懂场景 / 源 / 编码器 | 最低，但绑定游戏栏 | 偏截图，配置项多 |
| 系统声 + 麦克风混音 | 内置，不需要虚拟声卡 | 需要自己搭音频源 | 一般只能二选一 | 需要虚拟声卡 |
| 单窗口采集 | 支持（依赖 WGC） | 支持 | 支持，限前台应用 | 有限 |
| 录制前预览 | 支持 | 支持 | 支持 | 弱 |
| 免安装 | 是，绿色文件夹 | 否 | 系统自带 | 否 |
| 长录内存占用 | 恒定（流式写盘） | 恒定 | 恒定 | 一般 |
| 直播 / 场景切换 | 不做 | 强项 | 否 | 否 |

定位差别一句话：**不追功能广度，只把「打开 → 录 → 发出去」这条最短路径做扎实**。
OBS 的门槛和系统工具的缺功能，两头都避开。

## 能录什么，不能录什么

采集发生在**当前登录用户的交互桌面**这一层，边界由采集器决定，不是配置问题：

| 场景 | 能否录制 | 说明 |
| --- | --- | --- |
| 整个桌面 / 多显示器合成画面 | 能 | DXGI Desktop Duplication |
| 单个应用窗口 | 视环境 | Windows Graphics Capture；远程桌面会话、受保护窗口、部分驱动下会失败，此时改选整屏 |
| 系统声音（扬声器输出） | 能 | WASAPI loopback，无需虚拟声卡 |
| 麦克风，或两者混音 | 能 | AudioContext 内混成单轨 |
| 锁屏、登录界面、UAC 提权弹窗 | 不能 | 属于安全桌面，采集器拿不到；录制会停在最后一帧，程序会给出提示 |
| 受 DRM / OPM 保护的播放内容 | 可能失败 | 可能录到黑帧，取决于播放器与保护等级 |
| 关机 / 重启 / 蓝屏过程 | 不能 | 进程已经不在 |
| 另一台机器、无本地 GUI 的会话 | 不能 | 采集的是本机会话画面 |

一句话口径：**录的是「你在自己电脑屏幕上看到的画面」，不是「系统底层发生的一切」。**

## 快速开始

### 方式一：下载即用（推荐）

到 [v0.5.0 Release](../../releases/tag/v0.5.0) 下载 `ScreenRecorder-0.5.0-win-x64.zip`（98.2 MB），解压后双击 `ScreenRecorder.exe`。

同页附 `SHA256SUMS.txt`，下载后可用 `Get-FileHash .\ScreenRecorder-0.5.0-win-x64.zip -Algorithm SHA256` 核对哈希。

免安装包内已内置 Electron 运行时，整个文件夹可以原样拷到别的 Windows 机器上使用。录制文件默认落在 exe 同级的 `output\`。

> 程序未做代码签名，首次运行时 Windows SmartScreen 可能提示"未知发布者"。点「更多信息」→「仍要运行」即可，这是所有未签名 exe 的通用提示。

### 方式二：源码运行

需要 Node.js 18+。

```powershell
git clone https://github.com/edmundteekl-my/screen-recorder.git
cd screen-recorder
npm install
npm start
```

也可以用 `启动录屏.bat` 双击启动（等效 `npm start`）。

### 方式三：自己打包

```powershell
npm run pack
```

产物固定在 `build\ScreenRecorder\ScreenRecorder.exe`。脚本是幂等的：首次会复制 Electron 运行时，之后只同步 `src` 与 `package.json`，秒级完成。

## 使用说明

1. **选源**：左栏「显示器」分组里点「整个屏幕」，或在「单个窗口」里点目标窗口的缩略图。
2. **看预览**：选中后预览区显示实时画面（约 12fps 的轻量预览流，不影响正式录制画质）。预览可随时用「预览」按钮开关。
3. **调参数**：帧率（默认 30）、码率（默认 12 Mbps）、音频模式（系统声 / 麦克风 / 混音 / 静音）、倒数秒数、是否录制时最小化窗口。
4. **命名**：在「文件名」里写模板，下方实时显示这条录制会生成的文件名。
5. **开始**：点「开始录制」或按 `Ctrl+Shift+F9`；`Esc` 可停止倒数。
6. **结束**：点「停止」（或再按一次快捷键），文件立刻落盘；若开启了自动转 MP4，会在后台转码，完成后弹出结果条可直接打开文件或所在文件夹。

### 文件名模板

默认模板 `rec_{date}_{time}`，产出形如 `rec_20261230_135013.mp4`。

| 占位符 | 含义 | 示例 |
| --- | --- | --- |
| `{date}` | 日期 | `20261230` |
| `{time}` | 时间 | `135013` |
| `{datetime}` | 日期+时间 | `20261230_135013` |
| `{yyyy}` `{yy}` | 年 / 两位年 | `2026` / `26` |
| `{mm}` `{dd}` | 月 / 日 | `12` / `30` |
| `{hh}` `{nn}` `{ss}` | 时 / 分 / 秒 | `13` / `50` / `13` |
| `{source}` | 采集源名称 | `Entire screen` |
| `{fps}` | 帧率 | `30` |

规则细节（这几条是踩过坑才定下来的）：

- **模板里没有任何时间占位符时，自动在末尾补 `_<时间戳>`**，否则连录两条会顶掉第一条或生成一堆 `_1 _2`。
- 文件名会被清洗：`\ / : * ? " < > |` 等 Windows 非法字符替换为 `_`，首尾空格与点号去掉，避免生成无法删除的怪文件。
- 完全不认识的占位符（如 `{foo}`）不报错，去掉花括号保留字面量 `foo`，方便你写 `{date}_v2` 这类混合文本。
- 同名文件不覆盖，自动加 `_1`、`_2` 后缀。

### 长录与异常中断

| 设置 | 作用 | 默认 |
| --- | --- | --- |
| 分段大小 | 单个文件到 GB 上限就切下一段，命名追加 `_part2`、`_part3` | 不分段 |
| 分段时长 | 单个文件到分钟上限就切下一段，优先于大小生效 | 不分段 |
| 写入压力自适应 | 磁盘写不过来时自动把码率减半并切段，而不是等写失败 | 开 |
| 转码后原件 | 转码成功后保留还是删除 WebM 原件 | 保留 |

- **崩溃恢复**：录制中每段始终写成 `<文件名>.webm.part`，正常停止才改成正式名。若进程被强杀、突然断电，下次启动会在顶部看到「上次录制未正常收尾」提示，点「尝试修复」即可把残留分段改回正式文件并重封装补索引，能救回大部分内容。
- **磁盘监控**：录制中每 30 秒检查一次剩余空间，低于 500 MB 主动提示并自动停止，避免写满整块盘。
- **转码失败**：失败的分段保留原 WebM，结果栏提供「重试转码」，ffmpeg 错误尾部记录在 `%APPDATA%\Screen Recorder\logs\convert-error.log`。

### 快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+Shift+F9` | 开始 / 停止录制（全局有效，窗口在后台也能用） |
| `Esc` | 取消倒数 |

> 全局快捷键注册失败（被其它软件占用）时程序会在状态栏提示，不影响按钮操作。

## 技术实现

| 环节 | 实现 |
| --- | --- |
| 采集 | Chromium 内置采集器，`desktopCapturer` 取源 + `setDisplayMediaRequestHandler` 授权 |
| 采集源 | 整屏走 DXGI Desktop Duplication；单个窗口走 WGC（`AllowWgcWindowCapturer`） |
| 编码 | `MediaRecorder`，VP9 → WebM |
| 系统音频 | `audio: 'loopback'`（WASAPI Loopback），与麦克风在 `AudioContext` 内混音 |
| 落盘 | 渲染进程每 1 秒 `requestData()`，主进程 `fs.createWriteStream` 追加写 |
| 转码 | ffmpeg `libx264 -crf 18 -preset veryfast`，`-fps_mode cfr` 补恒定帧率，`+faststart` |

## 实测结论

以下数字来自本机 Windows 11 Build 26300 / RTX 3060，脚本化自测可复现（见「诊断」）。

- 分辨率 1920×1080，编码 30fps 恒定输出，音频 AAC 48kHz 立体声。
- **系统声音回环可用**：录制期间播放 440Hz 测试音，成片 `volumedetect` 测得 max −5.8 dB，确认抓到的是系统输出而非静音轨。
- **WebM 是流式写入**：录制开始约 1.0 秒出现首个分片，之后每秒一片，内存占用恒定，适合长录。
- **MP4 无法流式写入**：Chromium 的 MP4 muxer 不支持分段，实测 5 秒录制首个分片延迟 4.5 秒（全程缓存在渲染进程内存）。长录会吃满内存，因此默认容器是 WebM，停止后再转 MP4。
- **整屏 WGC 采集器在本机不可用**：显式开启 `AllowWgcScreenCapturer`（单独或叠加 `AllowWgcZeroHz`、`disable-gpu-sandbox`、`ignore-gpu-blocklist`、`use-angle=d3d11` 等组合）一律报 `NotReadableError: Could not start video source`；GPU 加速本身正常（`gpu_compositing`、`video_decode`、`video_encode` 均 enabled），排除显卡因素。故整屏不追加任何 `enable-features`，走默认 DXGI 路径。
- **窗口级采集只能走 WGC**：DXGI 只能抓整个桌面输出，抓单个窗口必须用 WGC 的 WindowCapturer，因此只放开 `AllowWgcWindowCapturer`，不连带整屏那条。
- **窗口级采集在本机实测仍失败**：开启 `AllowWgcWindowCapturer` 后选窗口源仍报 `Could not start video source`，与整屏 WGC 的失败表现一致。远程桌面/远程控制会话与受保护窗口是已知诱因（`GraphicsCaptureItem` 建不起来）。UI 保留「整个屏幕 / 单个窗口」分组，失败时明确提示改选整屏；本地物理机直连 GUI 环境下的表现待复测。

## 已知限制

1. **受保护内容（DRM）**：DXGI Desktop Duplication 与 Windows Graphics Capture 属于不同采集层级，前者在部分受 OPM 保护的播放场景可能返回黑帧。录此类内容前先做一次短录验证；若黑屏，说明该内容在 DXGI 层被拦截。
2. 移动端不可行：Android 11+ 的 `FLAG_SECURE` 会让系统截屏返回黑帧，iOS ReplayKit 对受保护内容强制黑屏。
3. **ffmpeg 需自行安装**：转码链路可选，程序按 `PATH`、WinGet Links、`Program Files\ffmpeg\bin`、`C:\ffmpeg\bin` 顺序查找。找不到时录制本身照常可用，只是不产出 MP4（会明确提示）。本程序不捆绑 ffmpeg 二进制。
4. 窗口录制时音频仍是全系统回环（WASAPI 只能抓整机输出），不是「只录该窗口的声音」。
5. 预览与录制互斥：同一采集源并行开会抢 DXGI 帧，故开始录制前会自动停预览，停止后 400ms 自动恢复。

更多问题见 [docs/FAQ.md](docs/FAQ.md)。

## 目录结构

```
src/main/index.js       主进程：窗口、采集授权、文件名生成、分片写盘、ffmpeg 转码、全局快捷键
src/main/preload.js     contextBridge 桥接
src/renderer/index.html UI 结构
src/renderer/style.css  UI 样式（深色单主题）
src/renderer/app.js     渲染进程：源列表、预览、录制、设置
pack.ps1                打包成免安装目录（npm run pack）
启动录屏.bat             源码调试启动（双击）
test/capture-probe.js   采集能力探测（环境变量控制开关，输出 JSON）
docs/                   截图与 FAQ
build/ScreenRecorder/   打包产物：ScreenRecorder.exe + resources/app + output/（已 gitignore）
output/                 源码态录制产物（已 gitignore）
```

## 诊断

所有排障手段都靠环境变量，不需要改代码：

```powershell
# 把主进程与渲染进程日志追加落盘
$env:SR_LOG="D:\tmp\sr.log"; .\node_modules\electron\dist\electron.exe .

# 无人值守跑一遍「开始 → 录 4.5 秒 → 停止 → 转码」
$env:SR_SELFTEST="1"
$env:SR_SELFTEST_SOURCE="screen"   # screen | window
$env:SR_SELFTEST_AUDIO="none"      # none | system | mic | mix
$env:SR_SELFTEST_PATTERN="rec_{date}_{time}"
.\node_modules\electron\dist\electron.exe .

# 让 Chromium 自己出一张离屏快照，不依赖窗口是否在前台
$env:SR_CAPTURE="D:\tmp\ui.png"
```

`SR_LOG` 会同时记录渲染进程的 `console` 输出与 `render-process-gone` 事件——白屏或崩溃时这是唯一的线索来源。

## Roadmap

完整分阶段计划与验收方式见 [docs/ROADMAP.md](docs/ROADMAP.md)。当前状态：

- [x] 录制前实时预览、文件名模板
- [x] 采集源断开（拔屏 / 窗口关闭）自动收尾并保存
- [x] 录制中关窗保护：先保存再退出
- [x] 开录前输出目录可写性与剩余空间预检
- [x] **P2 文件与磁盘**：分段录制、崩溃恢复、写入压力自适应降码率、转码失败重试、原件保留策略、录制中磁盘监控
- [ ] **P1 录制正确性**：暂停续录、区域录制、DPI 校正、loopback 音轨保活、多显示器单选
- [ ] **P3 体验**：转码进度条、托盘悬浮计时、鼠标高亮、中英界面切换
- [ ] **P4 发布**：推送远端、Release + SHA256、打包体积优化、代码签名

## 贡献

欢迎 issue 与 PR，提交前请读 [CONTRIBUTING.md](CONTRIBUTING.md)。注意 `pack.ps1` 必须保持纯 ASCII——Windows PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI 读，中文字符会导致引号配对错乱、脚本解析失败。

## 许可

[MIT](LICENSE)。可自由用于商业项目，保留版权声明即可。

第三方组件：Electron（MIT）、Chromium（BSD 等）、ffmpeg（LGPL/GPL，由用户自行安装，本仓库不分发其二进制）。
*（内容由AI生成，仅供参考）*
