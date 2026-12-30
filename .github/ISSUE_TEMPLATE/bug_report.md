---
name: Bug 报告
about: 录制异常、崩溃、画面/声音问题
title: "[bug] "
labels: bug
---

## 现象

<!-- 一句话描述发生了什么 -->

## 复现步骤

1.
2.
3.

## 期望结果

## 环境

- Windows 版本（`winver`）：
- 是否在远程桌面 / 远程控制中运行：是 / 否（是什么工具）
- 显卡与驱动版本：
- 采集源：整个屏幕 / 单个窗口（哪个程序）
- 音频模式：系统声 / 麦克风 / 混音 / 静音
- 是否已安装 ffmpeg（`ffmpeg -version` 能否输出）：
- 使用的版本：免安装包 / 源码运行（commit）

## 诊断日志（重要）

按下面的方式生成日志后贴上来，没有日志的录屏类问题基本无法定位：

```powershell
$env:SR_LOG="D:\tmp\sr.log"
$env:SR_SELFTEST="1"
$env:SR_SELFTEST_SOURCE="screen"
$env:SR_SELFTEST_AUDIO="none"
.\node_modules\electron\dist\electron.exe .
# 或免安装包：$env:SR_LOG="D:\tmp\sr.log"; .\ScreenRecorder.exe
```

```
<!-- 贴 sr.log 内容，注意不要包含私人内容 -->
```

## 附加信息

<!-- 截图、录屏、ffprobe 输出等 -->
