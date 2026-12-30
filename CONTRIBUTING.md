# 贡献指南

感谢愿意改进这个工具。它是单人维护的小项目，为了少走弯路，提交前请花两分钟读一下。

## 开发环境

- Windows 10 / 11（本项目不支持其他平台，见 README「已知限制」）
- Node.js 18+
- 可选：ffmpeg（否则无法验证 MP4 转码链路）

```powershell
npm install
npm start      # 开发运行
npm run pack   # 打包免安装目录
```

## 提交前自检

1. **语法**：`node --check src\main\index.js`、`node --check src\renderer\app.js`。
2. **链路仍通**：跑一次脚本化自测，确认能出文件。

   ```powershell
   $env:SR_SELFTEST="1"; $env:SR_SELFTEST_SOURCE="screen"; $env:SR_SELFTEST_AUDIO="none"
   $env:SR_SELFTEST_PATTERN="rec_{date}_{time}"; $env:SR_LOG="D:\tmp\sr.log"
   .\node_modules\electron\dist\electron.exe .
   ```

   日志里应出现 `recording started` → `recording stopped` → `converted` 三行，`output\` 下有新的 mp4。
3. **打包仍成功**：改过主进程或 `package.json` 时，跑一次 `npm run pack`。
4. **自测后清理进程**：脚本化启动的 electron 可能残留，`Get-Process electron | Stop-Process -Force`。

## 代码约定

- **`pack.ps1` 必须保持纯 ASCII**。Windows PowerShell 5.1 会把无 BOM 的 UTF-8 当 ANSI 读，中文字符会让引号配对错乱、脚本直接解析失败。注释也用英文。
- 主进程负责一切与文件系统、ffmpeg、窗口相关的操作；渲染进程只管 UI 和媒体流。**不要在渲染进程直接读写本地文件**（`contextIsolation` 开启、无 node 集成）。
- 新增设置项必须：加进 `DEFAULT_SETTINGS`（`src/main/index.js`）、在 `loadSettings` 的合并逻辑里能兜底、在渲染进程 `applySettingsToUI` 里回填。
- 注释写"为什么"，不写"做了什么"。本项目里大量注释记录的是踩坑原因（例如为什么不开 `AllowWgcScreenCapturer`），这类信息比代码本身更值钱。
- 界面文案用中文；日志与代码标识符用英文。

## 提交信息

采用简洁的 Conventional Commits 风格：

```
feat: 支持区域录制
fix: 转码失败时保留原 webm
docs: 补充窗口采集失败排查
refactor: 抽离文件名生成逻辑
```

## Pull Request

- 一个 PR 只做一件事，附上复现步骤或截图。
- 涉及采集行为变更时，请说明测试环境（是否在远程桌面里、Windows 版本、显卡）。
- 如果改动会破坏既有配置格式，请在 PR 里说明迁移方式，并更新 `CHANGELOG.md`。

## 报告 Bug

请用 [Issue 模板](.github/ISSUE_TEMPLATE/bug_report.md)，务必附上 `SR_LOG` 生成的诊断日志——没有日志的录屏类问题几乎无法定位。
