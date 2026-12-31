---
AIGC:
    Label: "1"
    ContentProducer: 001191440300708461136T1XGW3
    ProduceID: 5ba25ecb08c7cc705ebb8a749ffaf277_5e632a67041911f2b7a2525400f8a581
    ReservedCode1: dPxbNFVXkWZ56xW9vJjmK4tWfca/sLtnzXJwnAe3ZejyBFFC2La5hBzFst8Zoy7BO3rFBeIjSQXUFN1Okwa6+XZt/o5sdxSpcTqDshl7TGyIER+ABlxCJW9ymfI8PUxijbCewrvKWfL3KtiBiQU3jhCeBqcqHknBA/kkXUDMHEhdWCImtCr4uyMnBJA=
    ContentPropagator: 001191440300708461136T1XGW3
    PropagateID: 5ba25ecb08c7cc705ebb8a749ffaf277_5e632a67041911f2b7a2525400f8a581
    ReservedCode2: dPxbNFVXkWZ56xW9vJjmK4tWfca/sLtnzXJwnAe3ZejyBFFC2La5hBzFst8Zoy7BO3rFBeIjSQXUFN1Okwa6+XZt/o5sdxSpcTqDshl7TGyIER+ABlxCJW9ymfI8PUxijbCewrvKWfL3KtiBiQU3jhCeBqcqHknBA/kkXUDMHEhdWCImtCr4uyMnBJA=
---

# 路线图

按「录制正确性 → 文件与磁盘 → 体验 → 仓库与发布」四条线组织。
每项标注了验收方式，避免做完不知道算不算做完。

图例：`[x]` 已落地并自测通过 · `[ ]` 待做 · ⚠️ 有已知环境限制

---

## P0 已落地（0.2.0 / 0.3.0）

### 录制正确性

- [x] **采集源断开自动收尾**：拔掉外接屏、被录窗口关闭、切换显示器布局时，视频轨道会
      直接 `ended`。此时不主动停止，MediaRecorder 会停在最后一帧而用户以为还在录。
      现在 `ended` 会触发一次完整停止 → 回传 → `end` 写流，并提示「采集源已断开」。
      验收：`selftest.ps1` 录一段后拔屏，输出文件非零且可解码。
- [x] **画面静默提示（mute）**：锁屏、显示器休眠、切到受保护内容时轨道是 `mute` 而不是
      `ended`，录制会继续但全是静帧。现在 mute/unmute 都提示，并在日志里记录暂停时长。
- [x] **采集参数变化留痕**：拖到不同缩放比的显示器、切换显示模式时，每 2 秒采样一次
      `getSettings()`，尺寸或帧率变化即落日志，便于事后解释「为什么成片尺寸和屏幕不一致」。

### 文件与磁盘

- [x] **开录前目录预检**：`accessSync(W_OK)` + `statfsSync` 剩余空间检查，低于 500 MB 直接
      拒绝开始，并说明原因与替代动作。避免「录到一半盘满」这种最伤人的失败。
- [x] **关窗保护**：录制中关闭窗口会被主进程拦下，渲染进程走完整的停止 → 回传 → `end`
      写流，完成后再放行退出；12 秒未确认则兜底强收写流，保证窗口不会关不掉。
      关闭流程中跳过转码（用户等几十秒会以为卡死），保留 WebM 原件。
      验收：`selftest.ps1 -Close` → 日志出现 `close requested while recording` 与
      `close confirmed by renderer`，产出文件 `ffmpeg -f null` 解码返回 0。

### 体验与仓库

- [x] 录制前实时预览（12fps，与录制互斥，带令牌防残留孤儿流）
- [x] 文件名模板（`{date}{time}{yy}{mm}{dd}{hh}{nn}{ss}{source}{fps}`，非法字符自动替换、重名自动加序号）
- [x] README 中英双版、LICENSE、CONTRIBUTING、SECURITY、CHANGELOG、FAQ、界面截图
- [x] CI（`.github/workflows/build.yml`）、Issue 模板、`.gitattributes` 行尾策略
- [x] 无人值守自测脚本（`npm run selftest`，支持 `-Source/-Audio/-Pattern/-WaitSeconds/-Close`）

---

## P1 录制正确性补完

- [ ] **暂停 / 续录**：MediaRecorder 不支持 pause 后无缝续写同一容器，需要设计为
      「暂停即切分片、恢复后拼接」或「暂停期间插入静态帧」，两条路都要先验证时间轴是否连续。
- [ ] **区域录制**：拖框选一块屏幕。WGC 支持 `GraphicsCaptureSession` 裁剪，DXGI 路径需要
      在合成阶段裁切（可用 `VideoFrame` + `OffscreenCanvas`）。验收：选区 800×600 录出 800×600。
- [ ] **缩放比（DPI）校正**：`getSettings()` 在 125% / 150% 缩放下返回的是 CSS 像素还是物理像素
      需实测确认，必要时按 `devicePixelRatio` 换算，保证成片分辨率等于屏幕物理分辨率。
- [ ] **loopback 音轨保活**：系统长时间无声音输出时，部分驱动会回收 WASAPI loopback 流，
      表现为「后半段没声音」。方案：静音期间持续写入极低电平稳波（-90 dB 以下）保持轨道活跃。
      验收：静音 10 分钟后播放声音，成片仍有声。
- [ ] **长录静帧压缩**：锁屏/挂机导致长时间静帧时，按「静帧超过 N 秒」自动降低关键帧密度
      或切段，避免几小时文件体积虚高。
- [ ] **多显示器单独选择**：当前「Entire screen」是合成桌面；需要能选定某一台显示器并
      跟随其分辨率。验收：双屏下选中副屏，成片只有副屏画面。

## P2 文件与磁盘加固（已落地 0.4.0）

- [x] **分段录制**：按大小或时长自动切文件，任一阈值先到就切，单个文件损坏不至于丢掉整场录制。
      第 1 段沿用模板名，后续追加 `_part{n}`。
      验收：`selftest.ps1 -SegmentSeconds 4 -RecordSeconds 12` → 4 段各自 `ffprobe` 可解析；
      `selftest.ps1 -SegmentMB 0.15 -RecordSeconds 12` → 按大小连切 7 段，7 个 MP4 全部转码成功。
- [x] **崩溃恢复**：录制开始时写 `<file>.webm.part`，正常结束才改名；启动时扫描残留 `.part`，
      顶部恢复提示栏给出「尝试修复」，修复 = 改名回正式文件 + `ffmpeg -c copy` 重封装补回索引。
      验收：录到一半强杀进程 → 重启日志 `crash parts found: 1` → 修复产出
      `crash_144945.fixed.mkv`（vp9 1920×1080，7.42s 可播放）。
- [x] **写入压力自适应**：`writeStream` 连续 3 个 chunk 排队且积压 > 8 MB、距上次提示超过 60 秒
      才判定为真实压力（避免瞬时抖动误判），随后自动把码率减半并切段重开。
      验收：`onPressure` → `rotateSegment('pressure')`，日志 `segment #2 opened @ 6Mbps (reason=pressure)`。
- [x] **转码失败可重试**：转码失败保留原 WebM，结果栏给出失败段并提供「重试转码」，
      ffmpeg stderr 尾部写入 `userData/logs/convert-error.log`。
      验收：`selftest.ps1 -BadFfmpeg` → 日志 `convert failed: -1`、原 WebM 完整保留、
      日志文件记录 `spawn C:\__no_such_dir__\ffmpeg.exe ENOENT`。
- [x] **原件保留策略**：`keep`（默认保留）| `delete`（转码成功后删除 WebM）。
      只在转码成功且产物确认存在后才删。
      验收：`selftest.ps1 -DeleteOriginal` → 目录只剩 `delorig2_150034.mp4`。
- [x] **磁盘剩余空间实时监控**：录制中每 5 秒一次轻量检查、每 30 秒一次 `statfsSync`，
      低于 500 MB 主动提示并优雅停止。自测可用 `SR_LOW_DISK_MB` / `SR_LOW_DISK_SECONDS` 抬高水位。
      验收：`selftest.ps1 -LowDiskMB 999999999` → 日志 `low disk space during recording`，
      渲染进程弹提示并自动停止，成片正常落盘并转码。

> 重启后如需复核实测：`npm run selftest` 支持 `-SegmentSeconds / -SegmentMB / -RecordSeconds /
> -Repair / -LowDiskMB / -BadFfmpeg / -DeleteOriginal`。

## P3 体验（已落地 0.5.0）

- [x] **转码进度条**：ffmpeg 加 `-progress pipe:1`，解析 `out_time_us` 换算百分比。
      MediaRecorder 产出的 WebM 无 Duration 元数据（ffmpeg 打印 `Duration: N/A`），
      故以录制时长 `state.lastDurationMs` 作为兜底分母，转码进度才能出现中间值。
- [x] **托盘与悬浮计时**：录制中最小化后托盘 tooltip 显示 `录制中 MM:SS`；桌面悬浮条
      常驻显示 `REC + 计时`，置顶、透明、鼠标穿透。
- [x] **倒计时提示音与最后 3 秒滴答**：WebAudio 现场合成，不依赖音频文件。
- [x] **鼠标高亮 / 点击波纹**：全屏透明覆盖层绘制光标光圈与左键波纹（覆盖层位于采集层
      之上，高亮会真实进入录像）。
- [x] **中英界面切换（i18n）**：界面文案抽成字典 + 正则表，跟随系统语言，手动可覆盖。
      按钮文案用全称（「开始录制」/「Start recording」），不做缩写。
- [x] **录完一键分享**：复制文件路径 / 复制文件到剪贴板 / 打开所在目录。
- [x] **快捷键自定义**：点击按钮按下组合键即改绑，拒绝无 Ctrl/Alt 的组合，可一键恢复默认。

## P4 仓库与发布

- [x] **关联远端并首次推送**：远端 `https://github.com/edmundteekl-my/screen-recorder.git`，
      分支 `main`，0.4.0 一并推送。
- [x] **打 tag + Release**：`v0.4.0` 附 `ScreenRecorder-0.4.0-win-x64.zip`（98.2 MB）与
      `SHA256SUMS.txt`，正文引用 CHANGELOG 对应段落。
- [x] **打包体积优化**：`pack.ps1` 增加 locales 裁剪（仅保留 `en-US` / `zh-CN`），
      打包目录 264.9 MB → 226.5 MB，发行 zip 98.2 MB，达成 < 120 MB 目标。
      未引入 `electron-builder`，保持打包脚本零外部依赖。
- [ ] **可选 ffmpeg 自动获取**：首次转码时提示可从官方构建下载并放到 `bin/`，
      不默认捆绑（许可证与体积双重考虑）。—— 未做，需先定「引导下载」还是「捆绑」。
- [x] **演示 GIF / 短视频**：`docs/demo.gif`（880 宽 / 10 fps / 1.1 MB，21.6 秒）
      与 `docs/demo.mp4`（0.22 MB），均已挂到 `README.md` / `README.en.md` 顶部。
      素材为窗口级采集（gdigrab 按窗口区域裁切），不含桌面其他内容。
- [x] **代码签名**：暂无证书，已在 `README.md` / `README.en.md` 给出 SmartScreen 说明替代。

---

## 已知环境限制（不是待办，是边界）

- 整屏 WGC 采集器在本机（Win11 26300 / RTX 3060）始终 `NotReadableError`，整屏固定走 DXGI。
- 窗口级采集依赖 WGC，远程桌面会话与受保护窗口下会失败，UI 已给出改选整屏的提示。
- 安全桌面（锁屏、登录界面、UAC 提权弹窗）采集不到，这是采集层边界，不通过代码绕过。
- 不支持 macOS / Linux：WASAPI loopback 与 DXGI 都是 Windows 专有路径。
*（内容由AI生成，仅供参考）*
