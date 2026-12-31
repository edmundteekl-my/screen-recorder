'use strict';

/**
 * Screen Recorder — main process
 *
 * 职责：
 *   1. 枚举显示器（desktopCapturer, monitor 模式）
 *   2. setDisplayMediaRequestHandler 把指定的屏幕源 + 系统回环音频交给渲染进程
 *   3. 接收渲染进程推来的分片，流式写入磁盘（不占内存）
 *   4. ffmpeg 转码、打开输出目录、全局快捷键
 */

const {
  app, BrowserWindow, ipcMain, desktopCapturer, screen,
  session, shell, dialog, globalShortcut, powerSaveBlocker,
  Tray, Menu, nativeImage, clipboard
} = require('electron');
const overlay = require('./overlay');
const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');

// ---------------------------------------------------------------------------
// Chromium 特性开关
// ---------------------------------------------------------------------------
// 【重要】不要开启 AllowWgcScreenCapturer / AllowWgcZeroHz：
//   本机 Windows 11 Build 26300 实测，一旦开启 WGC 采集器，
//   getDisplayMedia 必抛 NotReadableError: Could not start video source，
//   无论是否请求音频轨。保持关闭即走默认的 DXGI Desktop Duplication 采集路径，
//   实测可正常拿到 1920x1080@30 + loopback 音频。
//
// WinLoopbackAudioForScreenShare 同为多余：实测不追加任何 enable-features
//   也能在 audio:'loopback' 下拿到系统回环音频轨。
//
// 唯一例外是窗口级采集：DXGI Desktop Duplication 只能抓整个桌面输出，
//   抓单个窗口必须走 WGC 的 WindowCapturer（GraphicsCaptureItem.CreateFromWindowId），
//   因此只放开 AllowWgcWindowCapturer，整屏那条 AllowWgcScreenCapturer 仍保持关闭。
// ---------------------------------------------------------------------------
app.commandLine.appendSwitch('enable-features', 'AllowWgcWindowCapturer');
// 录屏时避免后台节流导致掉帧
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

// ---------------------------------------------------------------------------
// 常量与状态
// ---------------------------------------------------------------------------
const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
// 开发态：产物落在项目根 output/；
// 打包后：__dirname 在 resources/app 里，若沿用同一算法会埋进 resources/app/output，
// 因此改为 exe 同级的 output/，用户一眼能找到录好的文件。
const DEFAULT_OUTPUT_DIR = app.isPackaged
  ? path.join(path.dirname(app.getPath('exe')), 'output')
  : path.join(PROJECT_ROOT, 'output');

/** 默认文件名模板：rec_20261230_143000 */
const DEFAULT_FILENAME_PATTERN = 'rec_{date}_{time}';

const DEFAULT_SETTINGS = {
  outputDir: DEFAULT_OUTPUT_DIR,
  fps: 30,
  bitrateMbps: 12,
  audioMode: 'system', // system | mic | mix | none
  micDeviceId: '',
  countdown: 3,
  minimizeOnStart: true,
  // 录制默认产出 WebM（可流式安全写盘），停止后自动转成通用 MP4
  autoConvertMp4: true,
  // 输出文件名模板，支持 {date} {time} {yyyy} {mm} {dd} {hh} {nn} {ss} {source}
  filenamePattern: DEFAULT_FILENAME_PATTERN,
  // 选中源后是否自动出实时画面预览（低端机可关，省一次抓屏）
  previewEnabled: true,
  // 空字符串表示按内置优先级自动选择；仅供自测覆盖，例如 'video/webm;codecs=vp9'
  forceMime: '',

  // ---- P2 文件与磁盘加固 ----
  // 分段录制：任一阈值先到就切文件（0 = 关闭该维度）
  segmentMinutes: 0,
  segmentSizeMB: 0,
  // 转码成功后的原件去向：keep（保留）| delete（删除 WebM 原件）
  keepOriginalAfterConvert: 'keep',
  // 写盘持续 backpressure 时自动降码率重开一段，而不是等到写失败
  adaptiveBitrate: true,

  // ---- P3 体验 ----
  // 界面语言：'' = 跟随系统，可选 'zh' / 'en'
  language: '',
  // 全局开始 / 停止快捷键（Electron accelerator）
  hotkey: 'CommandOrControl+Shift+F9'
};

let mainWindow = null;

// ---- P3 状态 ----
let tray = null;
let trayTimer = null;
let recordingStartedAt = 0;
let registerShortcutAccel = '';
// 当前界面语言，托盘文案跟随它
let uiLang = 'zh';

/** 诊断日志落盘路径（可选），设置环境变量 SR_LOG 即可启用 */
const DEBUG_LOG_FILE = process.env.SR_LOG || '';

/** 当前选中的屏幕源 id（desktopCapturer source.id） */
let targetSourceId = null;
/** 当前音频模式，决定 display-media handler 是否附带 loopback 轨道 */
let targetAudioMode = 'system';

/** 录制会话 */
let writeStream = null;
let currentFilePath = null;
let currentMimeType = null;
let bytesWritten = 0;
let isRecording = false;
/** 写盘过程中出现过的错误（磁盘满、文件被占、U 盘拔出…） */
let writeError = null;

// ---------------------------------------------------------------------------
// 分段 / 崩溃恢复 / 空间监控状态
// ---------------------------------------------------------------------------
/** 未正常收尾的临时文件后缀：正常结束时才改名去掉它 */
const PART_SUFFIX = '.part';

/** 本次录制第一段的目标路径（不带 _partN），后续段由它派生 */
let segmentBasePath = '';
/** 当前段序号，从 1 开始 */
let segmentIndex = 0;
/** 已正常收尾的段 */
let finishedSegments = [];
/** 当前正在写的 .part 临时文件 */
let currentPartPath = '';
/** 当前段的起始时间与阈值快照（录制中途改设置不影响正在录的这一场） */
let segmentStartedAt = 0;
let segmentLimitBytes = 0;
let segmentLimitMs = 0;
/** 本次录制是否已经发过切段请求（防止每秒重复发） */
let segmentRequested = false;
/** 磁盘监控定时器 */
let monitorTimer = null;
let monitorTicks = 0;
/** 低盘告警只提示一次，别每秒弹 */
let lowDiskWarned = false;
/** 写盘压力连击计数，用于判定「持续 backpressure」 */
let pressureStreak = 0;
let lastPressureAt = 0;
/** 录制期间持有的 powerSaveBlocker id，防止中途睡眠导致采集中断 */
let powerBlockerId = null;
/** 关窗放行标记：录制中收到关闭请求时不立即退出，先让渲染进程把流收尾 */
let allowClose = false;
/** 关窗收尾超时定时器（渲染进程卡死时的兜底） */
let closeFallbackTimer = null;

/** 开录前要求的最小可用空间，低于此值直接拒绝（一段 1080p 长录很容易吃掉几个 GB） */
const MIN_FREE_BYTES = 500 * 1024 * 1024;

/**
 * 取输出目录所在卷的剩余空间（字节）。取不到返回 null，由调用方跳过检查。
 * Node 20 起 fs.statfsSync 在 Windows 可用，比调 PowerShell 轻得多。
 */
function freeDiskSpace(dir) {
  try {
    const st = fs.statfsSync(dir);
    const free = Number(st.bavail) * Number(st.bsize);
    return Number.isFinite(free) ? free : null;
  } catch (err) {
    log('statfs failed:', err.message);
    return null;
  }
}


// ---------------------------------------------------------------------------
// 写盘层：分段 / .part 标记 / 空间监控 / ffmpeg
// ---------------------------------------------------------------------------
function notifyRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

/** 本次录制的段阈值快照。自测可用 SR_SEGMENT_SECONDS 把时间阈值压到几秒。 */
function resolveSegmentLimits(settings) {
  const envSeconds = Number(process.env.SR_SEGMENT_SECONDS || 0);
  const minutes = envSeconds > 0 ? envSeconds / 60 : Number(settings.segmentMinutes || 0);
  const envMb = Number(process.env.SR_SEGMENT_MB || 0);
  const mb = envMb > 0 ? envMb : Number(settings.segmentSizeMB || 0);
  return {
    ms: minutes > 0 ? Math.round(minutes * 60 * 1000) : 0,
    bytes: mb > 0 ? Math.round(mb * 1024 * 1024) : 0
  };
}

/** 第 n 段的目标路径：第 1 段沿用模板名，之后追加 _part{n} */
function segmentPathFor(index) {
  if (index <= 1) return segmentBasePath;
  const ext = path.extname(segmentBasePath);
  return `${segmentBasePath.slice(0, -ext.length)}_part${index}${ext}`;
}

/**
 * 打开一段新的写流。
 * 注意写的是 `<目标名>.part`：进程被强杀 / 断电 / 崩溃时磁盘上留下的是 .part，
 * 下次启动一眼能认出「这是没录完的东西」；只有段正常收尾才改名成正式文件。
 */
function openSegmentStream(index) {
  const filePath = segmentPathFor(index);
  currentFilePath = filePath;
  currentPartPath = filePath + PART_SUFFIX;
  bytesWritten = 0;
  segmentIndex = index;
  segmentStartedAt = Date.now();
  segmentRequested = false;
  pressureStreak = 0;

  const stream = fs.createWriteStream(currentPartPath);
  stream.on('error', (err) => {
    // 不能只写日志：磁盘满/目录被删时后续 chunk 全部写不进去，
    // 若仍然返回 ok，用户会以为录到了完整文件。记下来，结束时如实上报。
    writeError = err.message;
    log('write stream error:', err.message);
  });
  writeStream = stream;
  return filePath;
}

/** 收尾当前段：关流 → 等落盘 → .part 改名 → 登记到 finishedSegments */
async function closeSegmentStream() {
  const stream = writeStream;
  writeStream = null;

  if (stream) {
    await new Promise((resolve) => {
      try {
        stream.end(resolve);
      } catch {
        resolve();
      }
    });
    // 等文件系统落盘
    await new Promise((r) => setTimeout(r, 250));
  }

  const filePath = currentFilePath;
  const partPath = currentPartPath;
  let size = 0;
  let renamed = false;

  if (filePath && partPath && fs.existsSync(partPath)) {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      fs.renameSync(partPath, filePath);
      renamed = true;
      size = fs.statSync(filePath).size;
    } catch (err) {
      log('rename .part failed:', err.message);
    }
  } else if (filePath && fs.existsSync(filePath)) {
    try {
      size = fs.statSync(filePath).size;
    } catch {
      size = 0;
    }
  }

  if (filePath) {
    finishedSegments.push({ filePath, fileName: path.basename(filePath), size, renamed });
  }
  currentPartPath = '';
  return { filePath, size };
}

/** 大小或时长先到就请求渲染进程重开一段（重开才能真正让每段独立可播） */
function maybeRequestSegment() {
  if (!isRecording || segmentRequested || !writeStream) return;
  const overSize = segmentLimitBytes > 0 && bytesWritten >= segmentLimitBytes;
  const overTime = segmentLimitMs > 0 && Date.now() - segmentStartedAt >= segmentLimitMs;
  if (!overSize && !overTime) return;

  segmentRequested = true;
  log('segment threshold reached:', overSize ? 'size' : 'time', bytesWritten, 'bytes');
  notifyRenderer('recording:segment-reached', {
    reason: overSize ? 'size' : 'time',
    bytesWritten,
    segmentIndex
  });
}

/** 录制期间的轻量监控：段时限 + 每 30 秒一次的磁盘水位检查 */
function lowDiskCheckTicks() {
  // 自测可用 SR_LOW_DISK_SECONDS 把 30 秒的检查间隔压短
  const sec = Number(process.env.SR_LOW_DISK_SECONDS || 0);
  if (sec > 0) return Math.max(1, Math.round(sec / 5));
  return 6;
}

function minFreeBytes() {
  // 自测可用 SR_LOW_DISK_MB 把水位抬高，逼出低磁盘链路
  const mb = Number(process.env.SR_LOW_DISK_MB || 0);
  return (mb > 0 ? mb : 500) * 1024 * 1024;
}

function startMonitor() {
  stopMonitor();
  monitorTicks = 0;
  lowDiskWarned = false;
  const checkTicks = lowDiskCheckTicks();
  monitorTimer = setInterval(() => {
    if (!isRecording) return;
    maybeRequestSegment();
    monitorTicks += 1;
    if (monitorTicks % checkTicks !== 0 || lowDiskWarned) return; // 默认 5s × 6 = 30s
    const dir = segmentBasePath ? path.dirname(segmentBasePath) : null;
    if (!dir) return;
    const free = freeDiskSpace(dir);
    if (free === null) return;
    if (free < minFreeBytes()) {
      lowDiskWarned = true;
      log('low disk space during recording:', free);
      notifyRenderer('recording:low-disk', { free, dir });
    }
  }, 5000);
}

function stopMonitor() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}

/** 统一跑一次 ffmpeg，返回 { ok, code, stderr }；stderr 只留尾部，够定位问题 */
function runFfmpeg(ffmpeg, args) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-8000);
    });
    proc.on('error', (err) => resolve({ ok: false, code: -1, stderr: err.message }));
    proc.on('close', (code) => resolve({ ok: code === 0, code, stderr }));
  });
}

/**
 * 带进度的 ffmpeg 执行：args 里需带 -progress pipe:1，stdout 会周期性吐出
 * key=value 行；用 out_time_us / Duration 估算百分比推给渲染进程画进度条。
 */
function runFfmpegWithProgress(ffmpeg, args, fallbackDurationUs = 0) {
  return new Promise((resolve) => {
    const proc = spawn(ffmpeg, args, { windowsHide: true });
    let stderr = '';
    // MediaRecorder 产出的 WebM 通常没有 Duration 元数据（ffmpeg 显示 Duration: N/A），
    // 只靠 stderr 解析会让进度条永远停在 0%，所以允许调用方把录制时长当兜底。
    let durationUs = Number(fallbackDurationUs) || 0;
    let lastSent = -1;
    let pending = '';

    const emit = (percent, isEnd = false) => {
      // 非收官阶段封顶 99，避免估算时长偏短时进度条先冲到 100 再等
      const ceiling = isEnd ? 100 : 99;
      const clamped = Math.max(0, Math.min(ceiling, percent));
      const floored = Math.floor(clamped);
      if (floored === lastSent) return;
      lastSent = floored;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('convert:progress', {
          percent: Math.round(clamped * 10) / 10,
          durationUs,
          stage: 'convert'
        });
      }
    };

    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 16000) stderr = stderr.slice(-8000);
      if (!durationUs) {
        const m = stderr.match(/Duration:\s*(\d+):(\d+):(\d+)\.(\d+)/);
        if (m) {
          durationUs =
            (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1e6 +
            Math.round(Number(`0.${m[4]}`) * 1e6);
        }
      }
    });

    proc.stdout.on('data', (d) => {
      pending += d.toString();
      let idx = pending.indexOf('\n');
      while (idx >= 0) {
        const line = pending.slice(0, idx).trim();
        pending = pending.slice(idx + 1);
        const eq = line.indexOf('=');
        if (eq > 0) {
          const key = line.slice(0, eq);
          const value = line.slice(eq + 1);
          if (key === 'out_time_us' || key === 'out_time_ms') {
            // 注意：历史版本里 out_time_ms 实际就是微秒，两者按同一量级处理
            const us = Number(value);
            if (Number.isFinite(us) && us >= 0 && durationUs > 0) {
              emit((us / durationUs) * 100);
            }
          } else if (key === 'progress' && value === 'end') {
            emit(100, true);
          }
        }
        idx = pending.indexOf('\n');
      }
    });

    proc.on('error', (err) => resolve({ ok: false, code: -1, stderr: err.message }));
    proc.on('close', (code) => resolve({ ok: code === 0, code, stderr }));
  });
}

/** 转码/修复失败时把 ffmpeg stderr 尾部落到 userData/logs，便于事后查 */
function appendConvertLog(title, detail) {
  try {
    const logDir = path.join(app.getPath('userData'), 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const line = `\n===== ${new Date().toISOString()} ${title} =====\n${detail}\n`;
    fs.appendFileSync(path.join(logDir, 'convert-error.log'), line, 'utf8');
  } catch (err) {
    log('convert log append failed:', err.message);
  }
}

/** 目标路径已存在时找一个不冲突的名字，绝不覆盖用户既有文件 */
function uniquePath(target) {
  if (!fs.existsSync(target)) return target;
  const ext = path.extname(target);
  const stem = target.slice(0, -ext.length);
  let seq = 1;
  let candidate = `${stem}_${seq}${ext}`;
  while (fs.existsSync(candidate)) {
    seq += 1;
    candidate = `${stem}_${seq}${ext}`;
  }
  return candidate;
}

/** 扫描输出目录里残留的 .part —— 上次录制没正常收尾的证据 */
function listPartFiles(dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);

    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const ent of entries) {
      if (!ent.isFile() || !/\.part$/i.test(ent.name)) continue;
      const full = path.join(dir, ent.name);
      let st = null;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (!st || st.size <= 0) continue;
      out.push({
        filePath: full,
        fileName: ent.name,
        size: st.size,
        mtime: st.mtimeMs
      });
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

function acquirePowerBlocker() {
  if (powerBlockerId !== null) return;
  try {
    // prevent-app-suspension：允许屏幕关闭，但不允许系统进入睡眠。
    // 录屏中一旦睡下去，DXGI 会话会被系统回收，成片直接断在半路。
    powerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
  } catch (err) {
    log('powerSaveBlocker start failed:', err.message);
  }
}

function releasePowerBlocker() {
  if (powerBlockerId === null) return;
  try {
    powerSaveBlocker.stop(powerBlockerId);
  } catch {
    /* ignore */
  }
  powerBlockerId = null;
}

// ---------------------------------------------------------------------------
// 工具函数
// ---------------------------------------------------------------------------
function log(...args) {
  const text = args
    .map((a) => {
      if (typeof a === 'string') return a;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(' ');
  const line = `[recorder] ${text}`;
  console.log(line);
  if (DEBUG_LOG_FILE) {
    try {
      fs.appendFileSync(DEBUG_LOG_FILE, `${new Date().toISOString()} ${line}\n`);
    } catch {
      /* ignore */
    }
  }
}

function settingsPath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function loadSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8');
    const parsed = JSON.parse(raw);
    const merged = { ...DEFAULT_SETTINGS, ...parsed };

    // 整个程序目录被搬走/删掉后，旧设置里的绝对路径会失效，这里回落到默认目录，
    // 避免第一次录制才发现写不进去。
    const dir = merged.outputDir;
    const dirOk = typeof dir === 'string' && dir.trim() && (fs.existsSync(dir) || fs.existsSync(path.dirname(dir)));
    if (!dirOk) {
      log('outputDir unavailable, fallback to', DEFAULT_OUTPUT_DIR);
      merged.outputDir = DEFAULT_OUTPUT_DIR;
    }
    merged.defaultOutputDir = DEFAULT_OUTPUT_DIR;
    return merged;
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function persistSettings(patch) {
  const merged = { ...loadSettings(), ...patch };
  try {
    fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
    fs.writeFileSync(settingsPath(), JSON.stringify(merged, null, 2), 'utf8');
  } catch (err) {
    log('settings write failed', err.message);
  }
  return merged;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function timestampName() {
  const d = new Date();
  return (
    `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}` +
    `_${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`
  );
}

function sanitizeFileName(name) {
  return String(name).replace(/[\\/:*?"<>|\r\n]/g, '_').slice(0, 120);
}

/**
 * 把文件名模板渲染成实际文件名（不含扩展名）。
 * 支持 {date} {time} {datetime} {yyyy} {yy} {mm} {dd} {hh} {nn} {ss} {source} {fps}
 * 模板里若完全不含时间占位符，会自动补一个时间戳，避免连续录制互相覆盖。
 * 未知占位符剔除花括号后按字面量保留，再统一替换非法字符。
 */
function buildFileName(pattern, ctx = {}) {
  const now = ctx.now instanceof Date ? ctx.now : new Date();

  const values = {
    yyyy: String(now.getFullYear()),
    yy: String(now.getFullYear()).slice(-2),
    mm: pad2(now.getMonth() + 1),
    dd: pad2(now.getDate()),
    hh: pad2(now.getHours()),
    nn: pad2(now.getMinutes()),
    ss: pad2(now.getSeconds()),
    date: `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`,
    time: `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`,
    source: ctx.sourceName ? String(ctx.sourceName) : '',
    fps: ctx.fps ? String(ctx.fps) : ''
  };
  values.datetime = `${values.date}_${values.time}`;

  let raw = String(pattern == null ? '' : pattern).trim();
  if (!raw) raw = DEFAULT_FILENAME_PATTERN;

  let rendered = raw.replace(/\{([a-zA-Z]+)\}/g, (whole, key) => {
    const k = key.toLowerCase();
    return Object.prototype.hasOwnProperty.call(values, k) ? values[k] : whole;
  });

  const hasTimeToken = /\{(yyyy|yy|mm|dd|hh|nn|ss|date|time|datetime)\}/i.test(raw);
  if (!hasTimeToken) rendered = `${rendered}_${timestampName()}`;

  rendered = sanitizeFileName(rendered)
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');

  return rendered || `rec_${timestampName()}`;
}


function extFromMime(mime) {
  if (!mime) return 'webm';
  if (mime.includes('mp4')) return 'mp4';
  if (mime.includes('matroska')) return 'mkv';
  return 'webm';
}

/** 在 PATH 与常见安装位置里找 ffmpeg；SR_FFMPEG_PATH 可强制指定（自测也用它模拟缺失） */
function locateFfmpeg() {
  const forced = process.env.SR_FFMPEG_PATH;
  if (forced) return forced;
  const exts = process.platform === 'win32' ? ['.exe', ''] : [''];
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extra = [
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links'),
    path.join(process.env.ProgramFiles || '', 'ffmpeg', 'bin'),
    'C:\\ffmpeg\\bin'
  ];
  for (const dir of [...dirs, ...extra]) {
    for (const ext of exts) {
      const candidate = path.join(dir, `ffmpeg${ext}`);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
      } catch {
        /* ignore */
      }
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1020,
    height: 780,
    minWidth: 900,
    minHeight: 680,
    backgroundColor: '#0d1015',
    title: 'Screen Recorder',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  // Windows 有前台锁定保护：单纯 show()+focus() 常常抢不到前台，窗口会"藏"在其他
  // 窗口后面，用户以为没启动。用 setAlwaysOnTop 瞬时置顶再取消，是代价最小的抢前台手法。
  mainWindow.once('ready-to-show', () => {
    bringToFront();
    // 万一还是没抢到焦点（前台锁、或用户正全屏做别的），用任务栏闪烁兜底提示，
    // 避免用户以为双击没反应又重复启动。
    setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) {
        mainWindow.flashFrame(true);
      }
    }, 2500);
  });

  mainWindow.on('focus', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.flashFrame(false);
  });

  // 离屏自检：不依赖窗口是否在前台，直接让 Chromium 自己出一张界面快照，
  // 用于自动化验证 UI 渲染是否正常（SR_CAPTURE=<png 路径>）。
  if (process.env.SR_CAPTURE) {
    mainWindow.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const img = await mainWindow.webContents.capturePage();
        fs.writeFileSync(process.env.SR_CAPTURE, img.toPNG());
        log('capture saved →', process.env.SR_CAPTURE);
      } catch (err) {
        log('capture failed:', err.message);
      }
    });
  }

  // 渲染进程崩溃 / 控制台报错都要能在诊断日志里看到，否则白屏时毫无线索。
  // 只在开了 SR_LOG 时才落盘，避免正常使用时刷日志。
  if (DEBUG_LOG_FILE) {
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      log('RENDER PROCESS GONE:', JSON.stringify(details));
    });

    mainWindow.webContents.on('console-message', (_e, level, message, line, sourceId) => {
      const tag = ['verbose', 'info', 'warning', 'error'][level] || 'log';
      if (tag === 'verbose') return;
      log(`[renderer:${tag}] ${message} (${sourceId}:${line})`);
    });
  }

  // 编码能力探测：确认当前 Chromium 是否支持 MediaRecorder 直出 MP4
  mainWindow.webContents.on('did-finish-load', () => {
    const probe = `
      (() => {
        const candidates = [
          'video/mp4;codecs=avc1.640028,mp4a.40.2',
          'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
          'video/mp4',
          'video/webm;codecs=vp9,opus',
          'video/webm;codecs=vp8,opus',
          'video/webm'
        ];
        const hasMR = typeof MediaRecorder !== 'undefined';
        return candidates
          .map((m) => (hasMR ? MediaRecorder.isTypeSupported(m) : 'NO_MEDIARECORDER') + '  <-  ' + m)
          .join('\\n');
      })()
    `;
    mainWindow.webContents
      .executeJavaScript(probe, true)
      .then((report) => log(`MediaRecorder capability probe:\n${report}`))
      .catch((err) => log('probe failed:', err.message));

    if (process.env.SR_SELFTEST === '1') {
      runSelfTest().catch((err) => log('selftest error:', err.message));
    }
  });

  // 关窗保护：录制中被关窗，如果直接退出，渲染进程的 MediaRecorder 只来得及排队
  // 最后一批分片，主进程的写流还没 end 就被进程退出带走 —— 用户得到一个打不开的
  // 半截文件。这里拦住关闭动作，让渲染进程走完整的「停止 → 回传 → end 写流」，
  // 完成后再放行。渲染进程若卡住，超时兜底强收，避免窗口关不掉。
  mainWindow.on('close', (event) => {
    if (allowClose || !isRecording || !mainWindow || mainWindow.isDestroyed()) return;
    event.preventDefault();
    log('close requested while recording → 先收尾');
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    try {
      mainWindow.webContents.send('app:close-request');
    } catch (err) {
      log('close-request send failed:', err.message);
    }
    if (closeFallbackTimer) clearTimeout(closeFallbackTimer);
    closeFallbackTimer = setTimeout(() => {
      closeFallbackTimer = null;
      log('close fallback fired: 渲染进程未在 12s 内完成收尾，强制结束');
      forceCloseAfterTimeout();
    }, 12000);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

/**
 * 渲染进程未按时确认关闭时的兜底：自己把写流关掉，再放行退出，
 * 至少保证已写入的分片是完整可播放的 WebM 尾部。
 */
function forceCloseAfterTimeout() {
  allowClose = true;
  try {
    if (writeStream) {
      isRecording = false;
      releasePowerBlocker();
      try {
        writeStream.end();
      } catch {
        /* ignore */
      }
      writeStream = null;
    }
  } catch (err) {
    log('force close write end failed:', err.message);
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
}

/**
 * 强制把主窗口带到前台。
 * Windows 的前台锁定会让普通的 show()+focus() 静默失败，窗口虽然可见却仍被
 * 其他窗口压住；瞬时置顶再撤销可以稳定打破这一限制。
 */
function bringToFront() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setAlwaysOnTop(true, 'screen-saver');
  mainWindow.show();
  mainWindow.focus();
  mainWindow.moveTop();
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(false);
  }, 600);
}

function restoreWindow() {
  bringToFront();
}

// ---------------------------------------------------------------------------
// 端到端自测（SR_SELFTEST=1 时启动后自动跑一遍：采集 → 编码 → 落盘）
// ---------------------------------------------------------------------------
async function runSelfTest() {
  log('=== SELF TEST START ===');
  const js = (code) => mainWindow.webContents.executeJavaScript(code, true);

  await new Promise((r) => setTimeout(r, 1500));

  log('snapshot#before:', await js('JSON.stringify(window.__sr.snapshot())'));

  // 崩溃恢复验证（SR_SELFTEST_REPAIR=1）：列出残留 .part 并修好第一个
  if (process.env.SR_SELFTEST_REPAIR === '1') {
    const listed = await js(
      'window.api.listRecoveryParts().then((r) => JSON.stringify(r)).catch((e) => "ERR:" + e.message)'
    );
    log('recovery list ->', listed);
    let firstPath = '';
    try {
      firstPath = (JSON.parse(listed).parts || [])[0]?.filePath || '';
    } catch {
      firstPath = '';
    }
    if (firstPath) {
      const repaired = await js(
        `window.api.repairPart(${JSON.stringify(firstPath)}).then((r) => JSON.stringify(r)).catch((e) => "ERR:" + e.message)`
      );
      log('recovery repair ->', repaired);
    } else {
      log('recovery repair -> no .part found');
    }
    log('=== SELF TEST END (recovery only) ===');
    return;
  }

  // 验证「原件保留策略 = delete」（主进程读磁盘设置，必须用落盘接口）
  if (process.env.SR_SELFTEST_DELETE_ORIGINAL) {
    await js('window.__sr.setPersistentSetting("keepOriginalAfterConvert", "delete")');
    log('keepOriginalAfterConvert -> delete');
  }

  // 跳过倒计时，避免等待
  await js('window.__sr.setSetting("countdown", 0)');
  log('countdown forced to 0');

  if (process.env.SR_SELFTEST_MIME) {
    await js(`window.__sr.setSetting("forceMime", ${JSON.stringify(process.env.SR_SELFTEST_MIME)})`);
    log('forceMime ->', process.env.SR_SELFTEST_MIME);
  }

  // 指定采集源类型（screen / window），验证窗口级录制链路
  if (process.env.SR_SELFTEST_SOURCE) {
    const picked = await js(
      `window.__sr.pickSource(${JSON.stringify(process.env.SR_SELFTEST_SOURCE)})`
    );
    log('pickSource ->', picked);
  }

  if (process.env.SR_SELFTEST_AUDIO) {
    await js(`window.__sr.setSetting("audioMode", ${JSON.stringify(process.env.SR_SELFTEST_AUDIO)})`);
    log('audioMode ->', process.env.SR_SELFTEST_AUDIO);
  }

  // 验证文件名模板（含 {source} 占位符与非法字符清洗）
  if (process.env.SR_SELFTEST_PATTERN) {
    const pat = JSON.stringify(process.env.SR_SELFTEST_PATTERN);
    await js(
      `window.__sr.setPersistentSetting("filenamePattern", ${pat}).then((v) => "ok:" + v)`
    );
    log('filenamePattern ->', process.env.SR_SELFTEST_PATTERN);
  }

  log('calling start()');
  const startRet = await js('window.__sr.start().then(() => "started").catch((e) => "ERR:" + e.message)');
  log('start() ->', startRet);

  // 关窗保护验证（SR_SELFTEST_CLOSE=1）：录制中请求关闭窗口，期望被拦下 →
  // 渲染进程走完整收尾 → 主进程 end 写流 → 放行退出，成片可播放。
  if (process.env.SR_SELFTEST_CLOSE === '1') {
    await new Promise((r) => setTimeout(r, 4000));
    log('snapshot#before-close:', await js('JSON.stringify(window.__sr.snapshot())'));
    log('calling mainWindow.close()（验证关窗保护）');
    mainWindow.close();
    await new Promise((r) => setTimeout(r, 9000));
    log('window alive after close:', !!(mainWindow && !mainWindow.isDestroyed()));
    log('=== SELF TEST END ===');
    return;
  }

  // 默认录 4.5 秒；要验证分段时用 SR_SELFTEST_SECONDS 拉长
  const recordMs = Number(process.env.SR_SELFTEST_SECONDS || 0) * 1000 || 4500;
  await new Promise((r) => setTimeout(r, recordMs));

  log('snapshot#during:', await js('JSON.stringify(window.__sr.snapshot())'));

  log('calling stop()');
  const stopRet = await js(
    'window.__sr.stop().then((r) => JSON.stringify(r || null)).catch((e) => "ERR:" + e.message)'
  );
  log('stop() ->', stopRet);

  log('snapshot#after:', await js('JSON.stringify(window.__sr.snapshot())'));
  log('=== SELF TEST END ===');
}

// ---------------------------------------------------------------------------
// display-media handler：把指定屏幕源 + loopback 音频交给渲染进程
// ---------------------------------------------------------------------------
function installDisplayMediaHandler() {
  const ses = session.defaultSession;

  ses.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen', 'window'],
          thumbnailSize: { width: 0, height: 0 }
        });

        if (!sources.length) {
          log('no capturable source available');
          callback({});
          return;
        }

        // 目标源可能已关闭（窗口被关掉），退回到主屏，避免整次录制拿不到流
        const chosen =
          sources.find((s) => s.id === targetSourceId) ||
          sources.find((s) => s.id.startsWith('screen:')) ||
          sources[0];

        if (chosen.id !== targetSourceId) {
          log('target source missing, fallback to', chosen.id);
        }

        const payload = { video: chosen };

        // none / mic 模式不需要系统环回声轨
        if (targetAudioMode !== 'none' && targetAudioMode !== 'mic') {
          payload.audio = 'loopback';
        }

        log('granting display media:', chosen.id, 'audio=', payload.audio || 'off');
        callback(payload);
      } catch (err) {
        log('display-media handler error:', err.message);
        callback({});
      }
    },
    { useSystemPicker: false }
  );
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

// 渲染进程诊断日志
ipcMain.on('diag:log', (_e, payload) => {
  const level = (payload && payload.level) || 'info';
  log(`[renderer:${level}]`, (payload && payload.message) || '');
});

// 枚举可选采集源：屏幕 + 单个窗口（对齐浏览器 share screen 的选法）
ipcMain.handle('sources:list', async () => {
  const displays = screen.getAllDisplays();
  const primaryId = screen.getPrimaryDisplay().id;

  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 360, height: 200 },
    fetchWindowIcons: true
  });

  const selfTitle = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getTitle() : '';

  const mapped = sources.map((src, index) => {
    const isScreen = String(src.id).startsWith('screen:');

    let display = null;
    if (isScreen) {
      const byDisplayId = displays.find((d) => String(d.id) === String(src.display_id));
      display = byDisplayId || displays[index] || null;
    }

    let width = null;
    let height = null;
    let scale = 1;
    if (display) {
      scale = display.scaleFactor || 1;
      width = Math.round(display.size.width * scale);
      height = Math.round(display.size.height * scale);
    }

    return {
      id: src.id,
      kind: isScreen ? 'screen' : 'window',
      name: src.name || (isScreen ? `显示器 ${index + 1}` : '未命名窗口'),
      thumbnail: src.thumbnail && !src.thumbnail.isEmpty() ? src.thumbnail.toDataURL() : null,
      icon: src.appIcon && !src.appIcon.isEmpty() ? src.appIcon.toDataURL() : null,
      displayId: src.display_id || '',
      width,
      height,
      scale,
      primary: display ? display.id === primaryId : false,
      bounds: display ? display.bounds : null
    };
  });

  const screens = mapped.filter((m) => m.kind === 'screen');
  const windows = mapped
    .filter((m) => m.kind === 'window')
    // 排掉录屏器自己，否则会录到自己
    .filter((m) => !selfTitle || m.name !== selfTitle)
    .filter((m) => m.thumbnail)
    .sort((a, b) => a.name.localeCompare(b.name));

  return [...screens, ...windows];
});

// 指定本次录制的目标源与音频模式
ipcMain.handle('recording:target', (_e, payload) => {
  targetSourceId = payload && payload.sourceId ? payload.sourceId : null;
  targetAudioMode = (payload && payload.audioMode) || 'system';
  return { ok: true, sourceId: targetSourceId, audioMode: targetAudioMode };
});

// 文件名模板实时预览（渲染进程只负责显示，渲染逻辑归主进程，避免两套实现走偏）
ipcMain.handle('filename:preview', (_e, payload) => {
  const settings = loadSettings();
  const pattern =
    payload && typeof payload.pattern === 'string'
      ? payload.pattern
      : settings.filenamePattern;

  const name = buildFileName(pattern, {
    sourceName: payload && payload.sourceName,
    fps: settings.fps
  });

  return { ok: true, name, pattern };
});

// 开启一次录制会话（建写流）
ipcMain.handle('recording:begin', (_e, payload) => {
  if (isRecording) throw new Error('已有录制会话在进行中');

  const settings = loadSettings();
  const dir = (payload && payload.outputDir) || settings.outputDir || DEFAULT_OUTPUT_DIR;

  fs.mkdirSync(dir, { recursive: true });

  // 目录建得出来不代表写得进去：U 盘拔出、权限被收回、盘符指向只读介质都会在
  // 几十秒后才以 chunk 写入失败的形式暴露，那时用户已经白录一段。开录前先探一次。
  try {
    fs.accessSync(dir, fs.constants.W_OK);
  } catch (err) {
    throw new Error(
      `输出目录不可写：${dir}（${err.code || err.message}）。请在设置里换一个目录再开始。`
    );
  }

  const free = freeDiskSpace(dir);
  if (free !== null && free < MIN_FREE_BYTES) {
    throw new Error(
      `输出目录所在磁盘剩余空间不足：仅剩 ${(free / 1024 / 1024).toFixed(0)} MB，` +
        `至少需要 ${(MIN_FREE_BYTES / 1024 / 1024).toFixed(0)} MB。请清理磁盘或更换目录。`
    );
  }

  const mime = (payload && payload.mimeType) || 'video/webm';
  const ext = extFromMime(mime);
  const baseName =
    (payload && payload.filename) ||
    buildFileName(settings.filenamePattern, {
      sourceName: payload && payload.sourceName,
      fps: settings.fps
    });

  // 避免重名覆盖
  let filePath = path.join(dir, `${baseName}.${ext}`);
  let seq = 1;
  while (fs.existsSync(filePath)) {
    filePath = path.join(dir, `${baseName}_${seq}.${ext}`);
    seq += 1;
  }

  // 会话状态归零
  writeError = null;
  finishedSegments = [];
  segmentBasePath = filePath;
  currentMimeType = mime;
  lowDiskWarned = false;

  const limits = resolveSegmentLimits(settings);
  segmentLimitBytes = limits.bytes;
  segmentLimitMs = limits.ms;

  const firstPath = openSegmentStream(1);

  isRecording = true;
  acquirePowerBlocker();
  startMonitor();

  // P3：全屏透明覆盖层（鼠标高亮 / 点击波纹 / 悬浮计时）+ 托盘计时
  recordingStartedAt = Date.now();
  overlay.start();
  refreshTrayTooltip();

  log(
    'recording started →',
    firstPath,
    `(segment: ${segmentLimitMs ? `${Math.round(segmentLimitMs / 1000)}s` : 'off'} / ${segmentLimitBytes ? `${(segmentLimitBytes / 1024 / 1024).toFixed(1)}MB` : 'off'})`
  );
  return {
    filePath: firstPath,
    fileName: path.basename(firstPath),
    outputDir: dir,
    mimeType: mime,
    segmentIndex,
    segmentLimits: { ms: segmentLimitMs, bytes: segmentLimitBytes }
  };
});

// 分片写入（渲染进程每 N 秒推一次，走 transferable，不阻塞）
ipcMain.on('recording:chunk', (_e, chunk) => {
  if (!writeStream || !isRecording) return;
  try {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytesWritten += buf.length;

    if (!writeStream.write(buf)) {
      // write() 返回 false 只代表内核缓冲已满，数据仍在内存队列里排着、不会丢；
      // 但 4K60 这类高码率下队列涨得很快。连续多次排不下说明磁盘真的跟不上，
      // 此时主动通知渲染进程降一档码率重开一段，别等到写失败才报错。
      pressureStreak += 1;
      const queued = writeStream.writableLength;
      if (queued > 32 * 1024 * 1024) {
        log('write backpressure: queued', queued, 'bytes');
      }
      // 只有「连续排不下」且「内存队列真的积起来了」才算磁盘跟不上：
      // 单纯 write() 短暂返回 false 是内核缓冲的正常抖动，别为此降码率。
      if (pressureStreak >= 3 && queued > 8 * 1024 * 1024 && Date.now() - lastPressureAt > 60000) {
        lastPressureAt = Date.now();
        log('sustained backpressure, request bitrate downgrade', queued, 'bytes queued');
        notifyRenderer('recording:pressure', { queued, bytesWritten });
      }
    } else {
      pressureStreak = 0;
    }

    maybeRequestSegment();
  } catch (err) {
    writeError = err.message;
    log('chunk write failed:', err.message);
  }
});

// 切下一段：渲染进程收到 segment-reached 后会停掉当前 MediaRecorder 再调这里。
// 只有重开 MediaRecorder 才能让每段从 0 开始计时、独立可播；单纯在主进程切文件
// 会让后续段缺失 EBML 头，播不出来。
ipcMain.handle('recording:next-segment', async (_e, payload) => {
  if (!isRecording || !writeStream) {
    return { ok: false, reason: 'no-active-session' };
  }

  const prevIndex = segmentIndex;
  const prevWriteError = writeError;
  await closeSegmentStream();

  if (prevWriteError) {
    // 上一段写坏了，如实带出去；新段照常开，别把整场录制一起废掉
    log('segment write error carried over:', prevWriteError);
  }

  const nextPath = openSegmentStream(prevIndex + 1);
  log('segment rotated →', nextPath, payload ? `(${payload.reason || ''})` : '');

  return {
    ok: true,
    filePath: nextPath,
    fileName: path.basename(nextPath),
    segmentIndex,
    finished: finishedSegments.length,
    previousWriteError: prevWriteError || null
  };
});

// 结束录制
ipcMain.handle('recording:end', async () => {
  isRecording = false;
  releasePowerBlocker();
  stopMonitor();

  recordingStartedAt = 0;
  overlay.stop();
  refreshTrayTooltip();

  if (!writeStream) {
    return { ok: false, reason: 'no-active-session', segments: [] };
  }

  const sessionWriteError = writeError;
  await closeSegmentStream();

  const mimeType = currentMimeType;
  currentMimeType = null;

  const segments = finishedSegments.slice();
  finishedSegments = [];
  const totalSize = segments.reduce((sum, s) => sum + (s.size || 0), 0);
  const first = segments[0] || null;

  log('recording stopped →', segments.length, 'segment(s),', totalSize, 'bytes');
  for (const seg of segments) log('  segment:', seg.fileName, seg.size, 'bytes');

  return {
    ok: !sessionWriteError,
    reason: sessionWriteError ? `disk-write-failed: ${sessionWriteError}` : undefined,
    filePath: first ? first.filePath : null,
    fileName: first ? first.fileName : null,
    size: first ? first.size : 0,
    segments,
    segmentCount: segments.length,
    totalSize,
    bytesWritten,
    mimeType
  };
});

// 崩溃恢复：列出残留 .part
ipcMain.handle('recovery:list', () => {
  const settings = loadSettings();
  const parts = listPartFiles([settings.outputDir, DEFAULT_OUTPUT_DIR]);
  if (parts.length) log('crash parts found:', parts.length);
  return { ok: true, parts };
});

// 崩溃恢复：把 .part 改名成正式文件，并尽量用 ffmpeg 重封装补回索引
ipcMain.handle('recovery:repair', async (_e, filePath) => {
  if (typeof filePath !== 'string' || !/\.part$/i.test(filePath)) {
    return { ok: false, reason: 'not-part' };
  }
  if (!fs.existsSync(filePath)) return { ok: false, reason: 'missing' };

  const target = uniquePath(filePath.replace(/\.part$/i, ''));
  try {
    fs.renameSync(filePath, target);
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  let size = 0;
  try {
    size = fs.statSync(target).size;
  } catch {
    size = 0;
  }

  // 硬断电留下的 WebM 常常缺 Cues/Duration，重封装一次能补回可 seek 的索引。
  // 重封装只搬流不重编码，几秒内完成；失败就保留改名后的文件本身，不删任何东西。
  let fixedPath = null;
  const ffmpeg = locateFfmpeg();
  if (ffmpeg && /\.(webm|mkv)$/i.test(target)) {
    const outPath = target.replace(/\.(webm|mkv)$/i, '') + '.fixed.mkv';
    const res = await runFfmpeg(ffmpeg, [
      '-y',
      '-err_detect', 'ignore_err',
      '-i', target,
      '-c', 'copy',
      outPath
    ]);
    if (res.ok && fs.existsSync(outPath)) {
      fixedPath = outPath;
      log('repair remux ok →', outPath);
    } else {
      log('repair remux failed:', res.stderr);
      appendConvertLog(`repair ${path.basename(target)}`, res.stderr);
    }
  }

  log('crash part repaired →', target);
  return {
    ok: true,
    filePath: target,
    fileName: path.basename(target),
    size,
    fixedPath
  };
});

// ffmpeg 转 MP4
ipcMain.handle('recording:convert', async (_e, input) => {
  // 兼容两种入参：老版本直接传路径字符串；新版本传 { filePath, durationUs }
  const filePath = typeof input === 'string' ? input : (input && input.filePath);
  const fallbackDurationUs =
    (input && typeof input === 'object' && Number(input.durationUs)) || 0;
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, reason: 'source-missing' };
  }
  if (filePath.toLowerCase().endsWith('.mp4')) {
    return { ok: true, filePath, skipped: true };
  }

  const ffmpeg = locateFfmpeg();
  if (!ffmpeg) {
    return { ok: false, reason: 'ffmpeg-not-found' };
  }

  const settings = loadSettings();
  const outPath = uniquePath(filePath.replace(/\.(webm|mkv)$/i, '') + '.mp4');
  const targetFps = String(settings.fps || 30);

  const args = [
    '-y',
    '-i', filePath,
    '-c:v', 'libx264',
    '-preset', 'veryfast',
    '-crf', '18',
    '-pix_fmt', 'yuv420p',
    // 采集端交付的是"画面变化才出帧"的变帧率流，直接转封装会让时间轴抖动，
    // 统一补成恒定帧率，播放器 seek 与剪辑软件导入才稳。
    '-fps_mode', 'cfr',
    '-r', targetFps,
    '-c:a', 'aac',
    '-b:a', '192k',
    '-movflags', '+faststart',
    '-progress', 'pipe:1',
    '-nostats',
    outPath
  ];

  const res = await runFfmpegWithProgress(ffmpeg, args, fallbackDurationUs);

  if (!res.ok || !fs.existsSync(outPath)) {
    // 失败时：原 WebM 一律保留（不清任何东西），stderr 尾部落日志便于排查/重试
    const detail = `source: ${filePath}\nexit: ${res.code}\n${res.stderr}`;
    appendConvertLog(`convert ${path.basename(filePath)}`, detail);
    log('convert failed:', res.code);
    return {
      ok: false,
      reason: `ffmpeg exit ${res.code}`,
      stderr: res.stderr.slice(-1200),
      detail: 'ffmpeg 错误已记录到 userData/logs/convert-error.log'
    };
  }

  let size = 0;
  try {
    size = fs.statSync(outPath).size;
  } catch {
    size = 0;
  }
  log('converted →', outPath, size, 'bytes');

  // 原件去向按设置处理：默认保留。只有用户主动选了「转码成功后删除 WebM」才删，
  // 且仅在转码成功、产物确认存在之后。
  let originalRemoved = false;
  if (settings.keepOriginalAfterConvert === 'delete') {
    try {
      fs.unlinkSync(filePath);
      originalRemoved = true;
      log('original removed per settings →', filePath);
    } catch (err) {
      log('remove original failed:', err.message);
    }
  }

  return {
    ok: true,
    filePath: outPath,
    fileName: path.basename(outPath),
    size,
    sourcePath: filePath,
    originalRemoved
  };
});

// 打开输出目录 / 定位文件
ipcMain.handle('output:reveal', async (_e, filePath) => {
  if (filePath && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return true;
  }
  const dir = loadSettings().outputDir || DEFAULT_OUTPUT_DIR;
  fs.mkdirSync(dir, { recursive: true });
  await shell.openPath(dir);
  return true;
});

// 选择输出目录
ipcMain.handle('output:choose', async () => {
  const current = loadSettings().outputDir || DEFAULT_OUTPUT_DIR;
  const res = await dialog.showOpenDialog(mainWindow, {
    title: '选择录制输出目录',
    defaultPath: current,
    properties: ['openDirectory', 'createDirectory']
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  const dir = res.filePaths[0];
  persistSettings({ outputDir: dir });
  return { ok: true, outputDir: dir };
});

// 设置读写
ipcMain.handle('app:version', () => app.getVersion());

ipcMain.handle('settings:get', () => {
  const s = loadSettings();
  return { ...s, defaultOutputDir: DEFAULT_OUTPUT_DIR, ffmpeg: locateFfmpeg() };
});

ipcMain.handle('settings:set', (_e, patch) => {
  const merged = persistSettings(patch || {});
  if (patch && Object.prototype.hasOwnProperty.call(patch, 'language')) {
    uiLang = resolveUiLang(merged.language);
    updateTrayMenu();
    refreshTrayTooltip();
  }
  return merged;
});

// 渲染进程已完成收尾，放行关闭
ipcMain.on('app:close-confirmed', () => {
  if (closeFallbackTimer) {
    clearTimeout(closeFallbackTimer);
    closeFallbackTimer = null;
  }
  allowClose = true;
  log('close confirmed by renderer → 退出');
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
});

// 窗口最小化 / 还原（录制期间收进托盘区）
ipcMain.handle('window:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  return true;
});

ipcMain.handle('window:restore', () => {
  restoreWindow();
  return true;
});

// 枚举麦克风（渲染进程无权直接 listDevices 前需要一次授权）
// 系统提示：录制完成
ipcMain.handle('notify:done', (_e, payload) => {
  const p = payload || {};
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setTitle(
      p.filePath ? `Screen Recorder — ${path.basename(p.filePath)}` : 'Screen Recorder'
    );
  }
  return true;
});

// ---------------------------------------------------------------------------
// 托盘（P3）：录制中在通知区显示进度，窗口最小化后也有入口
// ---------------------------------------------------------------------------
function trayIcon() {
  const iconPath = path.join(PROJECT_ROOT, 'assets', 'tray.png');
  if (fs.existsSync(iconPath)) {
    return nativeImage.createFromPath(iconPath);
  }
  // 没有图标资源时用内置 16x16 圆点（BGRA）兜底，保证托盘一定有可见图标
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const i = (y * size + x) * 4;
      const inDot = (x - 8) ** 2 + (y - 8) ** 2 <= 30;
      buf[i] = inDot ? 0xc0 : 0;      // B
      buf[i + 1] = inDot ? 0xe6 : 0;  // G
      buf[i + 2] = inDot ? 0x2e : 0;  // R
      buf[i + 3] = inDot ? 255 : 0;   // A
    }
  }
  return nativeImage.createFromBuffer(buf, { width: size, height: size });
}

function createTray() {
  if (tray) return tray;
  tray = new Tray(trayIcon());
  tray.setToolTip('Screen Recorder');
  tray.on('click', () => bringToFront());
  updateTrayMenu();
  refreshTrayTooltip();
  if (!trayTimer) trayTimer = setInterval(refreshTrayTooltip, 1000);
  return tray;
}

function updateTrayMenu() {
  if (!tray) return;
  const en = uiLang === 'en';
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: en ? 'Show window' : '显示主窗口', click: () => bringToFront() },
    { type: 'separator' },
    { label: en ? 'Quit' : '退出', click: () => { allowClose = true; app.quit(); } }
  ]));
}

function refreshTrayTooltip() {
  if (!tray) return;
  const en = uiLang === 'en';
  if (isRecording && recordingStartedAt) {
    const sec = Math.max(0, Math.floor((Date.now() - recordingStartedAt) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    tray.setToolTip(en
      ? `Screen Recorder — recording ${mm}:${ss}`
      : `Screen Recorder — 录制中 ${mm}:${ss}`);
  } else {
    tray.setToolTip(en ? 'Screen Recorder — idle' : 'Screen Recorder — 空闲');
  }
}

/** 界面语言：设置里留空表示跟随系统 */
function resolveUiLang(pref) {
  if (pref === 'zh' || pref === 'en') return pref;
  return String(app.getLocale() || '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

// ---------------------------------------------------------------------------
// 一键分享（P3）：复制路径 / 复制文件本体到剪贴板
// ---------------------------------------------------------------------------
ipcMain.handle('share:copy-text', (_e, text) => {
  try {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
});

ipcMain.handle('share:copy-file', (_e, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) {
    return { ok: false, reason: 'file-missing' };
  }
  try {
    // Electron 没有"文件列表"级剪贴板 API，走 Windows 的 CF_HDROP：
    // 复制后可直接在资源管理器 / 聊天窗口里粘贴。
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$c = New-Object System.Collections.Specialized.StringCollection',
      `$c.Add(${JSON.stringify(filePath)}) | Out-Null`,
      '[System.Windows.Forms.Clipboard]::SetFileDropList($c)'
    ].join('; ');
    const res = spawnSync('powershell', ['-NoProfile', '-STA', '-Command', script], {
      windowsHide: true,
      encoding: 'utf8'
    });
    if (res.status !== 0) {
      return { ok: false, reason: String(res.stderr || '').trim().slice(0, 300) || 'clipboard-failed' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
});

// ---------------------------------------------------------------------------
// 全局快捷键（P3：可自定义）
// ---------------------------------------------------------------------------
function registerShortcuts(accelerator) {
  const settings = loadSettings();
  const accel = accelerator || settings.hotkey || 'CommandOrControl+Shift+F9';
  globalShortcut.unregisterAll();
  const ok = globalShortcut.register(accel, () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      restoreWindow();
      mainWindow.webContents.send('hotkey:toggle');
    }
  });
  registerShortcutAccel = ok ? accel : '';
  log('hotkey', accel, 'registered:', ok);
  return ok;
}

ipcMain.handle('hotkey:set', (_e, accelerator) => {
  if (!accelerator || typeof accelerator !== 'string') {
    return { ok: false, reason: 'invalid' };
  }
  const previous = registerShortcutAccel || loadSettings().hotkey;
  if (registerShortcuts(accelerator)) {
    persistSettings({ hotkey: accelerator });
    return { ok: true, hotkey: accelerator };
  }
  // 注册失败（被别的程序占用 / 组合键非法）时回滚到原快捷键，不让用户失手后再也按不出
  registerShortcuts(previous);
  return { ok: false, reason: 'register-failed', hotkey: registerShortcutAccel || previous };
});

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
app.disableHardwareAcceleration && void 0; // 保留硬件加速，编码走 GPU

// 单实例：用户重复双击 bat 时不应开出第二个窗口抢同一份输出目录
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    bringToFront();
  });

  app.whenReady().then(() => {
    installDisplayMediaHandler();
    uiLang = resolveUiLang(loadSettings().language);
    createWindow();
    createTray();
    registerShortcuts();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (isRecording && writeStream) {
    try {
      writeStream.end();
    } catch {
      /* ignore */
    }
  }
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  overlay.destroy();
  if (trayTimer) {
    clearInterval(trayTimer);
    trayTimer = null;
  }
  if (tray) {
    tray.destroy();
    tray = null;
  }
});
