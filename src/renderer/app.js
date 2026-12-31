'use strict';

/* ==========================================================================
   Screen Recorder — renderer
   采集：getDisplayMedia（Windows 上走 Windows Graphics Capture）
   音频：主进程注入 loopback 轨道 / 麦克风 / AudioContext 混音
   编码：MediaRecorder，优先 MP4(H.264+AAC) → WebM(VP9/VP8)
   落盘：分片经 IPC 流式写盘，不驻留内存
   ========================================================================== */

/* ------------------------------------------------------------------ 常量 */
// WebM 优先：Chromium 的 MP4 muxer 不支持分段输出，整段素材会缓存在渲染进程内存里，
// 只有停止时才一次性落盘（实测 5 秒录制首片延迟 4.5 秒，即全程缓冲）。
// 长录会吃满内存；WebM（VP9/VP8）按 timeslice 每秒真实写盘，实测首片延迟约 1 秒。
const MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4'
];

const CHUNK_INTERVAL_MS = 1000;
const SEEK_DELAY_MS = 420;

// 与主进程 DEFAULT_FILENAME_PATTERN 保持一致；「重置」按钮回到这里
const DEFAULT_FILENAME_PATTERN_UI = 'rec_{date}_{time}';

/* ------------------------------------------------------------------ 状态 */
const state = {
  settings: null,
  sources: [],
  selectedId: null,
  displayStream: null,
  previewStream: null,
  previewSourceId: null,
  previewBusy: false,
  micStream: null,
  audioCtx: null,
  recorder: null,
  recording: false,
  startedAt: 0,
  timerHandle: null,
  totalBytes: 0,
  lastResult: null,
  busy: false,

  // ---- P2：分段录制 ----
  // 当前录制的输出流：切段时复用它重开 MediaRecorder，采集链路不中断
  outStream: null,
  effectiveMime: '',
  currentBitrateMbps: 0,
  segment: { index: 0, rotating: false, pendingBitrate: 0 },
  // 上次异常中断残留的 .part
  recoveryParts: []
};

/* ------------------------------------------------------------------ DOM */
const $ = (id) => document.getElementById(id);

const el = {
  sources: $('sources'),
  sourceHint: $('source-hint'),
  btnRefresh: $('btn-refresh'),
  engineBadge: $('engine-badge'),
  codecBadge: $('codec-badge'),
  brandVer: $('brand-ver'),

  fps: $('fps'),
  bitrate: $('bitrate'),
  audioMode: $('audio-mode'),
  countdown: $('countdown'),
  micField: $('mic-field'),
  micDevice: $('mic-device'),

  outputDir: $('output-dir'),
  btnChooseDir: $('btn-choose-dir'),
  btnOpenDir: $('btn-open-dir'),
  optMinimize: $('opt-minimize'),
  optAutoConvert: $('opt-autoconvert'),

  // P2：分段 / 原件保留 / 崩溃恢复
  segmentMinutes: $('segment-minutes'),
  segmentSize: $('segment-size'),
  keepOriginal: $('keep-original'),
  optAdaptive: $('opt-adaptive'),
  recoveryBar: $('recovery-bar'),
  recoveryText: $('recovery-text'),
  btnRepair: $('btn-repair'),

  resultBar: $('result-bar'),
  resultName: $('result-name'),
  resultMeta: $('result-meta'),
  btnOpenFile: $('btn-open-file'),
  btnConvert: $('btn-convert'),

  // P3：语言 / 快捷键 / 一键分享 / 转码进度
  uiLang: $('ui-lang'),
  btnHotkey: $('btn-hotkey'),
  btnHotkeyReset: $('btn-hotkey-reset'),
  btnCopyFile: $('btn-copy-file'),
  btnCopyPath: $('btn-copy-path'),
  btnOpenDirResult: $('btn-open-dir-result'),
  convertProgress: $('convert-progress'),
  convertProgressFill: $('convert-progress-fill'),
  convertProgressText: $('convert-progress-text'),

  recDot: $('rec-dot'),
  timer: $('timer'),
  statusText: $('status-text'),
  btnStart: $('btn-start'),
  btnStop: $('btn-stop'),

  countdownOverlay: $('countdown-overlay'),
  countdownNum: $('countdown-num'),
  toast: $('toast'),

  previewWrap: $('preview-wrap'),
  previewVideo: $('preview-video'),
  previewPlaceholder: $('preview-placeholder'),
  previewHint: $('preview-hint'),
  previewDims: $('preview-dims'),
  btnPreview: $('btn-preview'),
  optPreview: $('opt-preview'),

  filenamePattern: $('filename-pattern'),
  filenamePreview: $('filename-preview'),
  btnResetPattern: $('btn-reset-pattern')
};

/* ------------------------------------------------------------------ 工具 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 诊断日志：同时打到 devtools 与主进程日志文件 */
function dlog(message, level = 'info') {
  const text = `[app] ${message}`;
  if (level === 'error') console.error(text);
  else if (level === 'warn') console.warn(text);
  else console.log(text);
  try {
    window.api.log(message, level);
  } catch {
    /* ignore */
  }
}

function formatBytes(n) {
  if (!n || n < 1024) return `${n || 0} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
}

function formatDuration(ms) {
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return [h, m, s].map((v) => String(v).padStart(2, '0')).join(':');
}

let toastHandle = null;
function toast(message, isError = false) {
  if (toastHandle) clearTimeout(toastHandle);
  el.toast.textContent = window.I18N ? window.I18N.tr(message) : message;
  el.toast.classList.toggle('err', !!isError);
  el.toast.hidden = false;
  requestAnimationFrame(() => el.toast.classList.add('show'));
  toastHandle = setTimeout(() => {
    el.toast.classList.remove('show');
    setTimeout(() => {
      el.toast.hidden = true;
    }, 220);
  }, isError ? 5200 : 3000);
}

/** 最近一次状态文案的中文原文，切语言时据此重绘 */
let statusZh = '';

function setStatus(text) {
  statusZh = text;
  el.statusText.textContent = window.I18N ? window.I18N.tr(text) : text;
}

/* ------------------------------------------------------------------ 屏幕源 */
async function refreshSources() {
  el.sourceHint.textContent = '正在枚举…';
  try {
    const sources = await window.api.listSources();
    state.sources = sources || [];

    if (!state.sources.length) {
      el.sources.innerHTML = '';
      el.sourceHint.textContent = '未检测到可录制的屏幕';
      return;
    }

    // 保持原选择；否则选主屏
    const exists = state.sources.some((s) => s.id === state.selectedId);
    if (!exists) {
      const primary = state.sources.find((s) => s.primary);
      state.selectedId = (primary || state.sources[0]).id;
    }

    renderSources();

    const screenCount = state.sources.filter((s) => (s.kind || 'screen') === 'screen').length;
    const windowCount = state.sources.length - screenCount;
    updateSourceHint();
  } catch (err) {
    console.error(err);
    el.sourceHint.textContent = '枚举失败';
    toast('枚举屏幕失败：' + (err?.message || err), true);
  }
}

function updateSourceHint() {
  if (!state.sources.length) return;
  const sel = state.sources.find((s) => s.id === state.selectedId);
  const screenCount = state.sources.filter((s) => (s.kind || 'screen') === 'screen').length;
  const windowCount = state.sources.length - screenCount;

  let picked = '未选择';
  if (sel) {
    picked = sel.kind === 'window'
      ? `窗口「${sel.name || '未命名窗口'}」`
      : `整个屏幕「${sel.name || '显示器'}」`;
  }
  el.sourceHint.textContent = `${screenCount} 个屏幕 · ${windowCount} 个窗口 · 已选：${picked}`;
}

function renderSources() {
  el.sources.innerHTML = '';

  const groups = [
    { key: 'screen', label: '整个屏幕' },
    { key: 'window', label: '单个窗口' }
  ];

  groups.forEach((group) => {
    const items = state.sources.filter((s) => (s.kind || 'screen') === group.key);
    if (!items.length) return;

    // 分组标题横跨整行，避免被 grid 挤成一张卡片
    const title = document.createElement('div');
    title.className = 'source-group-title';
    title.textContent = `${group.label} · ${items.length}`;
    el.sources.appendChild(title);

    items.forEach((src, index) => {
      const card = document.createElement('div');
      card.className = 'source-card' + (src.id === state.selectedId ? ' selected' : '');
      card.dataset.id = src.id;

      if (src.thumbnail) {
        const img = document.createElement('img');
        img.className = 'source-thumb';
        img.src = src.thumbnail;
        img.alt = src.name;
        img.draggable = false;
        card.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'source-thumb empty';
        ph.textContent = '无预览';
        card.appendChild(ph);
      }

      if (src.primary) {
        const tag = document.createElement('span');
        tag.className = 'source-tag';
        tag.textContent = '主屏';
        card.appendChild(tag);
      }

      const idx = document.createElement('span');
      idx.className = 'source-index';
      idx.textContent = String(index + 1);
      card.appendChild(idx);

      const meta = document.createElement('div');
      meta.className = 'source-meta';

      const name = document.createElement('span');
      name.className = 'source-name';
      name.textContent = src.name || `${group.label} ${index + 1}`;
      name.title = src.name || '';

      const res = document.createElement('span');
      res.className = 'source-res';
      if (src.width && src.height) res.textContent = `${src.width}×${src.height}`;
      else res.textContent = src.kind === 'window' ? '跟随窗口' : '—';

      meta.append(name, res);
      card.appendChild(meta);

      card.addEventListener('click', () => {
        if (state.recording) return;
        state.selectedId = src.id;
        renderSources();
        // 选中即预览：让用户在按录制前就知道自己点的是哪块屏
        startPreview({ silent: true });
        scheduleFilenamePreview();
      });

      el.sources.appendChild(card);
    });
  });

  updateSourceHint();
}

/* ------------------------------------------------------------------ 画面预览 */
// 预览是独立的一条 getDisplayMedia 流：低帧率、无音频，只为了让用户在按下录制前
// 就确认「选中的到底是哪块屏 / 哪个窗口」。真正录制时先停预览再重新取流，
// 避免两条采集会话同时挂在同一个源上（DXGI 下会出现互相抢帧）。
//
// previewToken 用来作废「在途请求」：getDisplayMedia 是异步的，用户完全可能在它
// 兑现之前就点了录制。那时 stopPreview() 还看不到流（state.previewStream 仍是 null），
// 请求一旦兑现就会变成一条没人管的孤儿流，继续霸占 GPU 拷贝并拖慢录制。
// 令牌一变，迟到的那条流立即自我停止。
let previewToken = 0;

function setPreviewPlaceholder(text, isError = false) {
  el.previewPlaceholder.hidden = !text;
  el.previewPlaceholder.textContent = text || '';
  el.previewPlaceholder.classList.toggle('err', !!isError);
}

async function stopPreview() {
  previewToken++; // 作废所有在途的预览请求
  if (state.previewStream) {
    state.previewStream.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        /* ignore */
      }
    });
    state.previewStream = null;
  }
  state.previewSourceId = null;
  try {
    el.previewVideo.srcObject = null;
  } catch {
    /* ignore */
  }
  el.previewVideo.classList.remove('live');
}

async function startPreview({ silent = false } = {}) {
  if (state.recording || state.busy || state.previewBusy) return;

  if (!state.settings || state.settings.previewEnabled === false) {
    setPreviewPlaceholder('自动预览已关闭');
    el.previewHint.textContent = '已关闭';
    return;
  }

  const source = state.sources.find((s) => s.id === state.selectedId);
  if (!source) {
    setPreviewPlaceholder('尚未选中采集源');
    el.previewHint.textContent = '选中源后自动预览';
    return;
  }

  if (state.previewSourceId === source.id && state.previewStream) return;

  state.previewBusy = true;
  el.previewHint.textContent = '正在抓取画面…';
  await stopPreview();
  const token = ++previewToken;

  try {
    // 音频置 none：不要为了一次预览额外拉起 WASAPI loopback
    await window.api.setTargetSource(source.id, 'none');

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 8, max: 15 } },
      audio: false
    });

    // 请求兑现得太晚：期间已经开始录制或切了源，这条流当场作废
    if (token !== previewToken) {
      stream.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {
          /* ignore */
        }
      });
      return;
    }

    state.previewStream = stream;
    state.previewSourceId = source.id;

    el.previewVideo.srcObject = stream;
    el.previewVideo.classList.add('live');
    setPreviewPlaceholder('');

    const track = stream.getVideoTracks()[0];
    const st = track && track.getSettings ? track.getSettings() : {};
    el.previewDims.textContent =
      st.width && st.height
        ? `${st.width}×${st.height}${st.frameRate ? ` · ${Math.round(st.frameRate)}fps` : ''}`
        : '预览中';

    el.previewHint.textContent = '实时预览 · 低帧率取样，不影响录制画质';
    dlog(`preview ok: ${source.id} ${st.width || '?'}x${st.height || '?'}`);

    track.addEventListener('ended', () => {
      if (state.previewStream !== stream) return;
      stopPreview();
      setPreviewPlaceholder('预览已结束，可点「刷新预览」重试');
      el.previewHint.textContent = '预览已结束';
    });
  } catch (err) {
    const raw = err?.message || String(err);
    dlog(`preview failed: ${raw}`, 'warn');
    // 预览失败不阻断流程：窗口源在部分环境下就抓不到，直接录还是能录的
    setPreviewPlaceholder(
      `该源暂时无法预览（${raw.slice(0, 70)}）。不影响录制，可直接开始。`,
      true
    );
    el.previewHint.textContent = '预览不可用';
    if (!silent) toast('预览失败：' + raw, true);
  } finally {
    state.previewBusy = false;
  }
}

/* ------------------------------------------------------------------ 文件名模板 */
let filenamePreviewTimer = null;

async function refreshFilenamePreview() {
  const pattern = el.filenamePattern.value.trim();
  const source = state.sources.find((s) => s.id === state.selectedId);

  try {
    const res = await window.api.previewFilename({
      pattern,
      sourceName: source ? source.name : ''
    });
    if (res && res.ok) {
      el.filenamePreview.textContent = `${res.name}.webm`;
      el.filenamePreview.classList.remove('bad');
    }
  } catch (err) {
    el.filenamePreview.textContent = '模板无效：' + (err?.message || err);
    el.filenamePreview.classList.add('bad');
  }
}

function scheduleFilenamePreview(immediate = false) {
  if (filenamePreviewTimer) clearTimeout(filenamePreviewTimer);
  if (immediate) {
    refreshFilenamePreview();
    return;
  }
  filenamePreviewTimer = setTimeout(refreshFilenamePreview, 280);
}

/* ------------------------------------------------------------------ 编码能力 */
function pickMimeType() {
  if (state.settings && state.settings.forceMime) return state.settings.forceMime;
  for (const mime of MIME_CANDIDATES) {
    try {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported(mime)) return mime;
    } catch {
      /* ignore */
    }
  }
  return '';
}

function detectEncoding() {
  const mime = pickMimeType();
  if (!mime) {
    el.codecBadge.textContent = '无可用编码器';
    return;
  }
  const isMp4 = mime.includes('mp4');
  el.codecBadge.textContent = isMp4 ? 'H.264 / MP4' : mime.includes('vp9') ? 'VP9 / WebM' : 'VP8 / WebM';
  el.codecBadge.title = mime;
}

/* ------------------------------------------------------------------ 麦克风设备 */
async function populateMicDevices() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const mics = devices.filter((d) => d.kind === 'audioinput');

    el.micDevice.innerHTML = '<option value="">系统默认</option>';
    mics.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `麦克风 ${i + 1}`;
      el.micDevice.appendChild(opt);
    });

    if (state.settings?.micDeviceId) {
      el.micDevice.value = state.settings.micDeviceId;
    }
  } catch (err) {
    console.warn('enumerateDevices failed', err);
  }
}

function micConstraints() {
  const base = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: true
  };
  const id = state.settings?.micDeviceId;
  if (id) base.deviceId = { exact: id };
  return base;
}

/* ------------------------------------------------------------------ 设置读写 */
function applySettingsToUI() {
  const s = state.settings;
  el.fps.value = String(s.fps);
  el.bitrate.value = String(s.bitrateMbps);
  el.audioMode.value = s.audioMode;
  el.countdown.value = String(s.countdown);
  el.optMinimize.checked = !!s.minimizeOnStart;
  el.optAutoConvert.checked = !!s.autoConvertMp4;
  el.outputDir.value = s.outputDir || '';
  el.micField.hidden = !(s.audioMode === 'mic' || s.audioMode === 'mix');
  el.optPreview.checked = s.previewEnabled !== false;

  // P2：分段阈值 / 原件保留 / 写盘压力自适应
  el.segmentMinutes.value = String(s.segmentMinutes || 0);
  el.segmentSize.value = String(s.segmentSizeMB || 0);
  el.keepOriginal.value = s.keepOriginalAfterConvert || 'keep';
  el.optAdaptive.checked = s.adaptiveBitrate !== false;

  // 输入框正在编辑时不要被回填覆盖，否则光标会跳
  if (document.activeElement !== el.filenamePattern) {
    el.filenamePattern.value = s.filenamePattern || '';
  }
}

async function patchSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  applySettingsToUI();
  await window.api.saveSettings(patch);
}

/* ------------------------------------------------------------------ 提示音 */
// 倒计时的"滴"与开始录制的"叮"都用 WebAudio 现场合成，不依赖外部音频文件，
// 打包时也不用多带资源；音频设备缺失时静默降级，绝不因为发声失败卡住录制。
let toneCtx = null;

function playTone(freq, duration = 0.12, volume = 0.06) {
  try {
    if (!toneCtx) toneCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (toneCtx.state === 'suspended') toneCtx.resume();
    const osc = toneCtx.createOscillator();
    const gain = toneCtx.createGain();
    const now = toneCtx.currentTime;
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain).connect(toneCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  } catch {
    /* 音频不可用时静默 */
  }
}

/* ------------------------------------------------------------------ 倒计时 */
function runCountdown(seconds) {
  return new Promise((resolve) => {
    if (seconds <= 0) return resolve();

    el.countdownOverlay.hidden = false;
    let remain = seconds;
    el.countdownNum.textContent = String(remain);
    playTone(660, 0.1);

    const tick = setInterval(() => {
      remain -= 1;
      if (remain <= 0) {
        clearInterval(tick);
        el.countdownOverlay.hidden = true;
        // 开录瞬间给一个上扬双音，明确"已经在录了"
        playTone(1046, 0.14);
        setTimeout(() => playTone(1318, 0.16), 130);
        resolve();
      } else {
        el.countdownNum.textContent = String(remain);
        // 最后 3 秒换更高的音高，制造"马上开始"的紧迫感
        playTone(remain <= 3 ? 920 : 660, 0.1);
      }
    }, 1000);
  });
}

/* ------------------------------------------------------------------ 计时器 */
function startTimer() {
  stopTimer();
  const tick = () => {
    const elapsed = Date.now() - state.startedAt;
    el.timer.textContent = formatDuration(elapsed);
  };
  tick();
  state.timerHandle = setInterval(tick, 500);
}

function stopTimer() {
  if (state.timerHandle) {
    clearInterval(state.timerHandle);
    state.timerHandle = null;
  }
}

/* ------------------------------------------------------------------ 采集 */
async function buildOutputStream(displayStream) {
  const mode = state.settings.audioMode;
  const tracks = [];

  const videoTrack = displayStream.getVideoTracks()[0];
  if (!videoTrack) throw new Error('未取得视频轨道');

  // 尽量贴合设定的帧率
  try {
    await videoTrack.applyConstraints({
      frameRate: { ideal: state.settings.fps, max: state.settings.fps }
    });
  } catch {
    /* 部分显卡不支持动态调整，忽略 */
  }
  tracks.push(videoTrack);

  const sysTrack = displayStream.getAudioTracks()[0] || null;
  let audioTrack = null;
  dlog(`audio mode=${mode} sysTrack=${sysTrack ? 'yes' : 'no'}`);

  if (mode === 'system') {
    audioTrack = sysTrack;
    if (!audioTrack) toast('未取得系统音频，将静音录制', true);
  } else if (mode === 'mic') {
    state.micStream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
    audioTrack = state.micStream.getAudioTracks()[0] || null;
  } else if (mode === 'mix') {
    state.micStream = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
    state.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const dest = state.audioCtx.createMediaStreamDestination();

    if (sysTrack) {
      const sysSrc = state.audioCtx.createMediaStreamSource(new MediaStream([sysTrack]));
      sysSrc.connect(dest);
    }
    const micSrc = state.audioCtx.createMediaStreamSource(state.micStream);
    micSrc.connect(dest);

    audioTrack = dest.stream.getAudioTracks()[0] || null;
    if (!sysTrack) toast('系统音频不可用，仅录制麦克风', true);
  }

  if (audioTrack) tracks.push(audioTrack);

  // 未使用的原始系统音频轨要停掉，避免占用
  if (mode !== 'system' && mode !== 'mix' && sysTrack) {
    try { sysTrack.stop(); } catch { /* ignore */ }
  }

  return new MediaStream(tracks);
}

/* ------------------------------------------------------------------ 编码器 */
/** 按码率建一个 MediaRecorder 并挂好分片回传；返回实际生效的 mime */
function createRecorderForSession(stream, bitrateMbps, tag = 'seg#1') {
  const mimeType = pickMimeType();
  const videoBitsPerSecond = Math.round(bitrateMbps * 1_000_000);

  const options = { videoBitsPerSecond, audioBitsPerSecond: 192_000 };
  if (mimeType) options.mimeType = mimeType;

  dlog(`creating MediaRecorder (${tag}): requested=${mimeType || 'default'} vbps=${videoBitsPerSecond}`);

  let recorder;
  try {
    recorder = new MediaRecorder(stream, options);
    dlog(`MediaRecorder ok (${tag}): ${recorder.mimeType}`);
  } catch (err) {
    dlog(`MediaRecorder primary failed (${tag}): ${err?.name} ${err?.message}`, 'warn');
    recorder = new MediaRecorder(stream, { videoBitsPerSecond });
    dlog(`MediaRecorder fallback ok (${tag}): ${recorder.mimeType}`, 'warn');
  }

  // 分片流式回传：累计字节跨段保留，用于显示录了多大
  let chunkCount = 0;
  recorder.ondataavailable = async (ev) => {
    if (!ev.data || ev.data.size === 0) return;
    state.totalBytes += ev.data.size;
    chunkCount += 1;
    if (chunkCount <= 3 || chunkCount % 5 === 0) {
      dlog(`${tag} chunk#${chunkCount}: ${ev.data.size} bytes (cumulative ${state.totalBytes})`);
    }
    try {
      const buf = await ev.data.arrayBuffer();
      window.api.pushChunk(new Uint8Array(buf));
    } catch (err) {
      dlog('chunk push failed: ' + (err?.message || err), 'error');
    }
  };

  recorder.onerror = (ev) => {
    console.error('recorder error', ev);
    toast('录制异常：' + (ev.error?.message || '未知错误'), true);
  };

  state.recorder = recorder;
  return recorder.mimeType || mimeType || 'video/webm';
}

/** 停掉一个 recorder 实例，并等它把最后一批分片吐出来 */
function stopRecorderInstance(recorder) {
  return new Promise((resolve) => {
    if (!recorder) return resolve();
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    recorder.addEventListener('stop', done, { once: true });
    try { recorder.requestData(); } catch { /* ignore */ }
    try { recorder.stop(); } catch { done(); }
    setTimeout(done, 3000);
  });
}

/**
 * 切到下一段。
 * 必须在渲染进程这边停掉并重建 MediaRecorder：WebM 每段都要有自己的 EBML 头，
 * 只在主进程换个写流的话，第 2 段之后是无法播放的裸数据。
 * 输出流（屏幕采集 + 音频混音）保持不动，所以切段不黑屏、不重新申请采集权限。
 */
async function rotateSegment(reason = 'time') {
  if (!state.recording || !state.recorder || state.segment.rotating || !state.outStream) {
    return null;
  }

  state.segment.rotating = true;
  const prev = state.recorder;
  state.recorder = null;

  try {
    await stopRecorderInstance(prev);
    // 等最后一批分片抵达主进程，否则这一段结尾会缺数据
    await sleep(SEEK_DELAY_MS);

    const res = await window.api.nextSegment({ reason });
    if (!res || !res.ok) {
      dlog('next-segment failed: ' + JSON.stringify(res), 'error');
      await finalizeSessionAfterError('切段失败，已停止录制并保存已有内容');
      return null;
    }

    state.segment.index = res.segmentIndex;

    const nextBitrate =
      state.segment.pendingBitrate > 0 ? state.segment.pendingBitrate : state.currentBitrateMbps;
    state.segment.pendingBitrate = 0;
    state.currentBitrateMbps = nextBitrate;

    const mime = createRecorderForSession(state.outStream, nextBitrate, `seg#${res.segmentIndex}`);
    state.effectiveMime = mime;
    state.recorder.start(CHUNK_INTERVAL_MS);

    dlog(
      `segment #${res.segmentIndex} opened → ${res.fileName} @ ${nextBitrate}Mbps (reason=${reason})`
    );
    toast(
      reason === 'pressure'
        ? `磁盘写入跟不上，已降码率至 ${nextBitrate}Mbps 并切到第 ${res.segmentIndex} 段`
        : `已切到第 ${res.segmentIndex} 段（${reason === 'size' ? '单文件达到大小上限' : '单段达到时长上限'}）`
    );
    return res;
  } catch (err) {
    dlog('rotateSegment failed: ' + (err?.message || err), 'error');
    await finalizeSessionAfterError('切段异常，已停止录制并保存已有内容');
    return null;
  } finally {
    state.segment.rotating = false;
  }
}

/** 切段链路出错时的兜底：把已写进磁盘的部分正常收尾，别把整场录制一起丢掉 */
async function finalizeSessionAfterError(message) {
  if (!state.recording && !state.recorder) {
    if (message) toast(message, true);
    return;
  }
  state.recording = false;
  try {
    const result = await window.api.endRecording();
    if (result && result.filePath) await showResult(result);
  } catch (err) {
    dlog('end after error failed: ' + (err?.message || err), 'error');
  }
  // 记下本次录制时长：WebM 没有 Duration 元数据，转码进度条要拿它当分母
  if (state.startedAt) state.lastDurationMs = Math.max(0, Date.now() - state.startedAt);
  stopTimer();
  await cleanupMedia();
  resetControls();
  setStatus('已保存（异常收尾）');
  setTimeout(() => startPreview({ silent: true }), 400);
  if (message) toast(message, true);
}

/* ------------------------------------------------------------------ 开始 */
async function startRecording() {
  if (state.recording || state.busy) return;

  const source =
    state.sources.find((s) => s.id === state.selectedId) || state.sources[0];
  if (!source) {
    toast('未检测到可录制的屏幕', true);
    return;
  }

  state.busy = true;
  el.btnStart.disabled = true;
  // 先收掉预览流：同源上并行两条采集会让 DXGI 抢帧，且预览会白占一份 GPU 拷贝
  await stopPreview();
  setStatus('准备中…');
  dlog(
    `start requested: source=${source.id} audio=${state.settings.audioMode} fps=${state.settings.fps} bitrate=${state.settings.bitrateMbps}Mbps`
  );

  try {
    if (state.settings.countdown > 0) {
      setStatus('倒计时…');
      await runCountdown(state.settings.countdown);
    }

    await window.api.setTargetSource(source.id, state.settings.audioMode);

    const wantAudio = state.settings.audioMode !== 'none';

    setStatus('请求采集权限…');
    let displayStream;
    try {
      displayStream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: state.settings.fps, max: state.settings.fps }
        },
        // loopback 系统音频必须关掉回声消除/降噪/自动增益，
        // 否则系统声音会被当成"回声"抵消掉，录出来近乎静音。
        audio: wantAudio
          ? {
              channelCount: 2,
              echoCancellation: false,
              noiseSuppression: false,
              autoGainControl: false
            }
          : false
      });
    } catch (err) {
      const isWindow = String(state.selectedId || '').startsWith('window:');
      const raw = err?.message || String(err);
      const notReadable = err?.name === 'NotReadableError' || /Could not start video source/i.test(raw);

      // 窗口级采集依赖 WGC（GraphicsCaptureItem）。远程桌面会话、部分显卡驱动或
      // 受保护窗口中 WGC 起不来，会报 NotReadableError；此时给出可操作的出路。
      if (isWindow && notReadable) {
        throw new Error(
          '该窗口无法采集（WGC 启动失败）。远程桌面会话、受保护窗口或显卡驱动限制时常见，' +
            '请改选「整个屏幕」再录。原始错误：' +
            raw
        );
      }
      throw new Error('屏幕采集被拒绝或失败：' + raw);
    }

    state.displayStream = displayStream;
    dlog(
      `displayStream ok: video=${displayStream.getVideoTracks().length} audio=${displayStream.getAudioTracks().length}`
    );

    setStatus('组装轨道…');
    const outStream = await buildOutputStream(displayStream);
    dlog(
      `outStream ready: video=${outStream.getVideoTracks().length} audio=${outStream.getAudioTracks().length}`
    );

    // 编码器 + 建写流
    state.totalBytes = 0;
    state.currentBitrateMbps = state.settings.bitrateMbps;
    // 每场录制从第 1 段起算；rotating 标记防止并发切段
    state.segment = { index: 1, rotating: false, pendingBitrate: 0 };

    const effectiveMime = createRecorderForSession(outStream, state.currentBitrateMbps, 'seg#1');
    state.outStream = outStream;
    state.effectiveMime = effectiveMime;

    const session = await window.api.beginRecording({
      mimeType: effectiveMime,
      outputDir: state.settings.outputDir,
      // 文件名由主进程按模板生成，这里只提供 {source} 占位符所需的上下文
      sourceName: source.name || ''
    });
    dlog('session begun: ' + JSON.stringify(session));

    // 采集被外部终止（切显示器布局、拔掉外接屏、被录窗口关闭）：轨道会直接 ended，
    // 此时不主动收尾，MediaRecorder 会停在最后一帧，用户以为还在录。
    const videoTrack = outStream.getVideoTracks()[0];
    videoTrack.addEventListener('ended', () => {
      if (state.recording) {
        dlog('video track ended → 自动停止并保存', 'warn');
        toast('采集源已断开（显示器或窗口已关闭），正在保存…');
        stopRecording();
      }
    });

    // mute ≠ ended：锁屏、显示器休眠、切到受保护内容时画面会静下来，但录制并不会停，
    // 用户可能半小时后才发现录了一整段静帧。这里给出明确提示并落日志。
    let mutedSince = 0;
    videoTrack.addEventListener('mute', () => {
      mutedSince = Date.now();
      dlog('video track muted（锁屏 / 显示器休眠 / 受保护内容）', 'warn');
      if (state.recording) toast('采集画面已暂停（锁屏或显示器休眠），录制仍在继续');
    });
    videoTrack.addEventListener('unmute', () => {
      if (mutedSince) {
        dlog(`video track unmuted，暂停时长 ${Math.round((Date.now() - mutedSince) / 1000)}s`, 'warn');
        mutedSince = 0;
      }
      if (state.recording) toast('采集画面已恢复');
    });

    // 分辨率/帧率被系统改动（拖到不同缩放比的显示器、切换显示模式）不会中断录制，
    // MediaRecorder 会沿用首个分片的参数，成片尺寸未必等于当前屏幕。只记录，不打断。
    let lastSize = '';
    const noteTrackSize = () => {
      const s = videoTrack.getSettings ? videoTrack.getSettings() : {};
      const sig = `${s.width || '?'}x${s.height || '?'}@${s.frameRate ? Math.round(s.frameRate) : '?'}`;
      if (sig !== lastSize) {
        if (lastSize) dlog(`采集参数变化: ${lastSize} → ${sig}`, 'warn');
        else dlog(`采集参数: ${sig}`);
        lastSize = sig;
      }
    };
    noteTrackSize();
    state.sizeWatch = setInterval(() => {
      if (!state.recording) return;
      noteTrackSize();
    }, 2000);

    state.recorder.start(CHUNK_INTERVAL_MS);

    state.recording = true;
    state.startedAt = Date.now();

    el.recDot.classList.add('recording');
    el.timer.classList.add('active');
    el.btnPreview.disabled = true;
    el.previewWrap.classList.add('disabled');
    el.btnStart.disabled = true;
    el.btnStop.disabled = false;
    el.resultBar.hidden = true;

    startTimer();
    setStatus(
      `录制中 · ${effectiveMime.includes('mp4') ? 'MP4' : 'WebM'} · ${state.settings.fps}fps · ${state.settings.bitrateMbps}Mbps`
    );

    if (state.settings.minimizeOnStart) {
      setTimeout(() => window.api.minimizeWindow(), 350);
    }
  } catch (err) {
    dlog(`start failed: ${err?.name || ''} ${err?.message || err}`, 'error');
    toast(err?.message || String(err), true);
    await cleanupMedia();
    resetControls();
  } finally {
    state.busy = false;
  }
}

/* ------------------------------------------------------------------ 停止 */
async function stopRecording(options = {}) {
  // 切段正在进行：等它落定再收尾，否则两边会抢同一个 recorder
  if (state.segment.rotating) {
    for (let i = 0; i < 20 && state.segment.rotating; i += 1) await sleep(250);
  }
  if (!state.recording || !state.recorder) return;

  const recorder = state.recorder;
  state.recording = false;
  el.btnStop.disabled = true;
  setStatus('正在保存…');

  window.api.restoreWindow();

  try {
    await stopRecorderInstance(recorder);
  } catch (err) {
    console.warn('stop error', err);
  }

  // 等最后一批分片抵达主进程
  await sleep(SEEK_DELAY_MS);

  let result = null;
  try {
    result = await window.api.endRecording();
  } catch (err) {
    console.error(err);
    toast('保存失败：' + (err?.message || err), true);
  }

  // 记下本次录制时长：WebM 没有 Duration 元数据，转码进度条要拿它当分母
  if (state.startedAt) state.lastDurationMs = Math.max(0, Date.now() - state.startedAt);
  stopTimer();
  await cleanupMedia();
  resetControls();

  // 停录后自动恢复预览，方便接着录下一条
  setTimeout(() => startPreview({ silent: true }), 400);

  // 写盘中途出错（磁盘满、目录被删、U 盘拔出）：文件确实存在但不可信，
  // 必须明说，不能让用户以为录成功了。
  if (result && result.filePath && !result.ok) {
    const info = await showResult(result);
    toast(
      `录制已停止，但写入磁盘时出错：${result.reason || '未知原因'}。文件可能不完整：${result.filePath}`,
      true
    );
    setStatus('保存异常');
    return info;
  }

  if (result && result.ok && result.filePath) {
    const info = await showResult(result);
    setStatus('已保存');

    if (
      options.convert !== false &&
      state.settings.autoConvertMp4 &&
      !result.filePath.toLowerCase().endsWith('.mp4')
    ) {
      await convertToMp4(result.filePath);
    }
    return info;
  }

  setStatus('就绪');
  return null;
}

/* ------------------------------------------------------------------ 清理 */
async function cleanupMedia() {
  if (state.sizeWatch) {
    clearInterval(state.sizeWatch);
    state.sizeWatch = null;
  }
  await stopPreview();

  if (state.displayStream) {
    state.displayStream.getTracks().forEach((t) => {
      try { t.stop(); } catch { /* ignore */ }
    });
    state.displayStream = null;
  }
  if (state.micStream) {
    state.micStream.getTracks().forEach((t) => {
      try { t.stop(); } catch { /* ignore */ }
    });
    state.micStream = null;
  }
  if (state.audioCtx) {
    try { await state.audioCtx.close(); } catch { /* ignore */ }
    state.audioCtx = null;
  }
  state.recorder = null;
  state.totalBytes = 0;
  state.outStream = null;
  state.effectiveMime = '';
  state.currentBitrateMbps = 0;
  state.segment = { index: 0, rotating: false, pendingBitrate: 0 };
}

function resetControls() {
  el.recDot.classList.remove('recording');
  el.timer.classList.remove('active');
  el.timer.textContent = '00:00:00';
  el.btnStart.disabled = false;
  el.btnStop.disabled = true;
  el.btnPreview.disabled = false;
  el.previewWrap.classList.remove('disabled');
}

/* ------------------------------------------------------------------ 崩溃恢复 */
/** 启动时扫描上次异常中断留下的 .part；只提示，不自动改名，避免误动正在写入的文件 */
async function checkRecoveryParts() {
  try {
    const res = await window.api.listRecoveryParts();
    const parts = (res && res.parts) || [];
    if (!parts.length) {
      el.recoveryBar.hidden = true;
      return;
    }

    state.recoveryParts = parts;
    const total = parts.reduce((sum, p) => sum + (p.size || 0), 0);
    el.recoveryText.textContent =
      parts.length === 1
        ? `检测到上次未正常收尾的录制：${parts[0].fileName}（${formatBytes(total)}）`
        : `检测到 ${parts.length} 个上次未正常收尾的录制文件，共 ${formatBytes(total)}`;
    el.recoveryBar.hidden = false;
    dlog(`recovery parts found: ${parts.length}, ${total} bytes`, 'warn');
  } catch (err) {
    dlog('recovery scan failed: ' + (err?.message || err), 'warn');
  }
}

/** 把残留 .part 恢复成可播放文件；修不了的如实报出来，不假装成功 */
async function repairRecoveryParts() {
  const parts = state.recoveryParts || [];
  if (!parts.length) {
    el.recoveryBar.hidden = true;
    return;
  }

  el.btnRepair.disabled = true;
  const original = el.btnRepair.textContent;
  el.btnRepair.textContent = '修复中…';
  setStatus('正在修复残留录制…');

  const ok = [];
  const failed = [];

  try {
    for (let i = 0; i < parts.length; i += 1) {
      el.btnRepair.textContent = `修复中 ${i + 1}/${parts.length}`;
      let res = null;
      try {
        res = await window.api.repairPart(parts[i].filePath);
      } catch (err) {
        res = { ok: false, reason: err?.message || String(err) };
      }
      if (res && res.ok) ok.push(res);
      else failed.push({ fileName: parts[i].fileName, reason: res?.reason || '未知原因' });
    }

    if (ok.length) {
      const first = ok[0];
      toast(
        ok.length > 1
          ? `已恢复 ${ok.length} 个文件，均在输出目录`
          : `已恢复：${first.fileName}${first.fixedPath ? '（已重封装补齐索引）' : ''}`
      );
      await showResult({
        filePath: first.filePath,
        fileName: first.fileName,
        size: first.size || 0,
        segments:
          ok.length > 1
            ? ok.map((r) => ({
                filePath: r.filePath,
                fileName: r.fileName,
                size: r.size || 0
              }))
            : undefined
      });
      setStatus('已保存');
    }

    if (failed.length) {
      dlog(
        `repair failed: ${failed.map((f) => `${f.fileName}:${f.reason}`).join(', ')}`,
        'warn'
      );
      toast(`有 ${failed.length} 个文件无法恢复：${failed[0].reason}`, true);
    }

    state.recoveryParts = [];
    el.recoveryBar.hidden = true;
  } finally {
    el.btnRepair.disabled = false;
    el.btnRepair.textContent = original;
  }
}

/* ------------------------------------------------------------------ 结果 */
const I18N_TR = (text) => (window.I18N ? window.I18N.tr(text) : text);

/** 结果栏两行文本单独成函数：切换界面语言时要能重绘 */
function renderResultText(result) {
  if (!result) return;
  const segs =
    Array.isArray(result.segments) && result.segments.length > 1 ? result.segments : null;
  const first = segs ? segs[0] : result;
  const totalSize = segs
    ? segs.reduce((sum, s) => sum + (s.size || 0), 0)
    : result.size || 0;

  const name = segs
    ? `${segs.length} 段 · ${first.fileName || first.filePath}`
    : first.fileName || first.filePath;
  const meta = segs
    ? `共 ${segs.length} 段 · ${formatBytes(totalSize)} · 末段 ${segs[segs.length - 1].fileName || ''}`
    : `${formatBytes(totalSize)} · ${first.filePath}`;

  el.resultName.textContent = I18N_TR(name);
  el.resultMeta.textContent = I18N_TR(meta);
}

async function showResult(result) {
  state.lastResult = result;

  const segs = Array.isArray(result.segments) ? result.segments : [];
  const multi = segs.length > 1;
  const first = multi ? segs[0] : result;

  renderResultText(result);
  el.resultBar.hidden = false;

  // 多段时按钮以首段为入口，其余同名 _partN 文件就在同一目录
  const isWebm = /\.(webm|mkv)$/i.test(first.filePath);
  el.btnConvert.hidden = !isWebm;

  await window.api.notifyDone({ filePath: first.filePath });
  return result;
}

async function convertToMp4(targetPath) {
  const current = state.lastResult || {};
  const segs =
    Array.isArray(current.segments) && current.segments.length > 1 ? current.segments : null;
  const list = (
    segs ? segs.map((s) => s.filePath) : [targetPath || current.filePath]
  ).filter(Boolean);
  if (!list.length) return;

  el.btnConvert.disabled = true;
  const original = el.btnConvert.textContent;
  el.btnConvert.textContent = segs ? `转码中 1/${list.length}` : '转码中…';
  setStatus(segs ? `ffmpeg 转码中…（1/${list.length}）` : 'ffmpeg 转码中…');
  convertView.begin(list.length);

  const converted = [];
  const failed = [];

  try {
    for (let i = 0; i < list.length; i += 1) {
      convertView.setIndex(i);
      if (segs) {
        el.btnConvert.textContent = `转码中 ${i + 1}/${list.length}`;
        setStatus(`ffmpeg 转码中…（${i + 1}/${list.length}）`);
      }

      let res = null;
      try {
        // 多段时按时长均摊，单段直接用总时长
        const perSegUs = Math.round(((state.lastDurationMs || 0) * 1000) / Math.max(1, list.length));
        res = await window.api.convertToMp4(list[i], perSegUs);
      } catch (err) {
        res = { ok: false, reason: err?.message || String(err) };
      }

      if (res && res.ok) converted.push(res);
      // 单段失败不影响其余段：原件已经保留，用户可点「重试转码」补
      else failed.push({ filePath: list[i], reason: res?.reason || '未知原因' });
    }

    if (!failed.length) {
      const firstOk = converted[0];
      const totalSize = converted.reduce((sum, r) => sum + (r.size || 0), 0);
      const allSkipped = converted.every((r) => r.skipped);

      if (allSkipped && converted.length === 1) {
        toast('已是 MP4，无需转换');
      } else {
        toast(
          converted.length > 1
            ? `已转码 ${converted.length} 段`
            : '已转码：' + firstOk.fileName
        );
        await showResult({
          filePath: firstOk.filePath,
          fileName: firstOk.fileName,
          size: totalSize,
          segments:
            converted.length > 1
              ? converted.map((r) => ({
                  filePath: r.filePath,
                  fileName: r.fileName,
                  size: r.size || 0
                }))
              : undefined
        });
      }
      setStatus('已保存');
    } else {
      const first = failed[0];
      dlog(`convert failed (${failed.length}/${list.length}): ${first.reason}`, 'warn');
      toast(
        first.reason === 'ffmpeg-not-found'
          ? '未找到 ffmpeg，请先安装或加入 PATH'
          : `转码失败：${first.reason}（原件已保留，可点「重试转码」）`,
        true
      );
      setStatus(
        segs ? `转码完成 ${converted.length}/${list.length}，失败段的原件已保留` : '就绪'
      );
    }
  } catch (err) {
    toast('转码失败：' + (err?.message || err), true);
  } finally {
    el.btnConvert.disabled = false;
    el.btnConvert.textContent = original;
    convertView.finish();
  }
}

/* ------------------------------------------------------------------ 事件 */
/* ==================================================================== P3 */
/** 转码进度条：主进程推来单文件百分比，这里按段数折算成整体进度 */
const convertView = {
  index: 0,
  total: 1,
  visible: false,
  begin(total) {
    this.total = Math.max(1, Number(total) || 1);
    this.index = 0;
    this.visible = true;
    el.convertProgress.hidden = false;
    this.render(0);
  },
  setIndex(i) {
    this.index = Math.max(0, Number(i) || 0);
    this.render(0);
  },
  onProgress(percent) {
    this.render(Number(percent) || 0);
  },
  render(percent) {
    if (!this.visible) return;
    const one = Math.max(0, Math.min(100, percent));
    const overall = ((this.index + one / 100) / this.total) * 100;
    el.convertProgressFill.style.width = `${Math.max(0, Math.min(100, overall)).toFixed(1)}%`;
    el.convertProgressText.textContent = `${Math.round(overall)}%`;
  },
  finish() {
    this.render(100);
    setTimeout(() => {
      this.visible = false;
      el.convertProgress.hidden = true;
      el.convertProgressFill.style.width = '0%';
      el.convertProgressText.textContent = '0%';
    }, 900);
  }
};

/* -------------------------------------------------- 快捷键（可自定义） */
const DEFAULT_HOTKEY = 'CommandOrControl+Shift+F9';
let hotkeyAccel = DEFAULT_HOTKEY;
let hotkeyCapturing = false;

function accelLabel(accel) {
  return String(accel || '')
    .replace('CommandOrControl', 'Ctrl')
    .replace('Control', 'Ctrl');
}

function renderHotkey() {
  const text = hotkeyCapturing ? '请按下新的组合键…' : accelLabel(hotkeyAccel);
  el.btnHotkey.textContent = I18N_TR(text);
  el.btnHotkey.classList.toggle('capturing', hotkeyCapturing);
  const hint = document.querySelector('.hotkey-hint');
  if (hint) hint.textContent = accelLabel(hotkeyAccel);
}

function keyFromEvent(e) {
  const code = e.code || '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^F\d{1,2}$/.test(code)) return code;
  const named = {
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']',
    Semicolon: ';', Quote: "'", Backslash: '\\', Comma: ',',
    Period: '.', Slash: '/', Backquote: '`', Space: 'Space',
    Enter: 'Enter', Tab: 'Tab', Home: 'Home', End: 'End',
    PageUp: 'PageUp', PageDown: 'PageDown', Insert: 'Insert', Delete: 'Delete',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right'
  };
  return named[code] || '';
}

function accelFromEvent(e) {
  const key = keyFromEvent(e);
  if (!key) return '';
  // 至少要有一个 Ctrl / Alt，否则会跟普通打字抢键
  if (!e.ctrlKey && !e.altKey) return '';
  const parts = [];
  if (e.ctrlKey) parts.push('CommandOrControl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

async function applyHotkey(accel) {
  const res = await window.api.setHotkey(accel);
  if (res && res.ok) {
    hotkeyAccel = res.hotkey;
    toast('快捷键已更新');
  } else {
    hotkeyAccel = (res && res.hotkey) || hotkeyAccel;
    toast('快捷键注册失败：' + ((res && res.reason) || ''), true);
  }
  renderHotkey();
}

function bindHotkeyCapture() {
  el.btnHotkey.addEventListener('click', () => {
    hotkeyCapturing = true;
    renderHotkey();
  });

  // 捕获阶段拦下按键，避免在录制组合键时触发页面本身的快捷键
  document.addEventListener('keydown', async (e) => {
    if (!hotkeyCapturing) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      hotkeyCapturing = false;
      renderHotkey();
      return;
    }
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
    const accel = accelFromEvent(e);
    if (!accel) {
      toast('组合键至少要带 Ctrl 或 Alt', true);
      return;
    }
    hotkeyCapturing = false;
    await applyHotkey(accel);
  }, true);

  el.btnHotkeyReset.addEventListener('click', async () => {
    hotkeyCapturing = false;
    await applyHotkey(DEFAULT_HOTKEY);
    toast('已恢复默认快捷键');
  });
}

/* -------------------------------------------------- 一键分享 */
function bindShare() {
  const currentPath = () => (state.lastResult && state.lastResult.filePath) || '';

  el.btnCopyFile.addEventListener('click', async () => {
    const filePath = currentPath();
    if (!filePath) return;
    const res = await window.api.copyFileToClipboard(filePath);
    if (res && res.ok) toast('已复制文件');
    else toast('复制失败' + ((res && res.reason) ? `：${res.reason}` : ''), true);
  });

  el.btnCopyPath.addEventListener('click', async () => {
    const filePath = currentPath();
    if (!filePath) return;
    const res = await window.api.copyText(filePath);
    if (res && res.ok) toast('已复制路径');
    else toast('复制失败', true);
  });

  el.btnOpenDirResult.addEventListener('click', () => {
    window.api.revealOutput(currentPath() || null);
  });
}

/* -------------------------------------------------- 界面语言 */
function initLanguage() {
  const systemLang = String(navigator.language || '').toLowerCase().startsWith('zh')
    ? 'zh'
    : 'en';
  const pref = state.settings.language;
  const effective = pref === 'zh' || pref === 'en' ? pref : systemLang;

  el.uiLang.value = pref === 'zh' || pref === 'en' ? pref : 'auto';

  if (window.I18N) {
    window.I18N.init(effective);
    // 切语言后，动态生成过的文本（状态、结果栏、快捷键）要按新语言重绘一次
    window.I18N.onApply(() => {
      renderHotkey();
      if (statusZh) el.statusText.textContent = window.I18N.tr(statusZh);
      renderResultText(state.lastResult);
    });
  }

  el.uiLang.addEventListener('change', () => {
    const next = el.uiLang.value;
    const target = next === 'zh' || next === 'en' ? next : systemLang;
    if (window.I18N) window.I18N.setLang(target);
    // 存空串表示"跟随系统"，下次启动重新按系统语言决定
    patchSettings({ language: next === 'auto' ? '' : next });
  });
}

/* -------------------------------------------------- P3 统一初始化 */
function initP3() {
  hotkeyAccel = state.settings.hotkey || DEFAULT_HOTKEY;

  initLanguage();
  renderHotkey();
  bindHotkeyCapture();
  bindShare();

  window.api.onConvertProgress((payload) => {
    convertView.onProgress(payload && payload.percent);
  });
}

function bindEvents() {
  el.btnRefresh.addEventListener('click', () => {
    if (state.recording) return toast('录制中无法刷新屏幕列表', true);
    refreshSources();
  });

  el.fps.addEventListener('change', () => patchSettings({ fps: Number(el.fps.value) }));
  el.bitrate.addEventListener('change', () =>
    patchSettings({ bitrateMbps: Number(el.bitrate.value) })
  );
  el.countdown.addEventListener('change', () =>
    patchSettings({ countdown: Number(el.countdown.value) })
  );

  el.audioMode.addEventListener('change', () => {
    const mode = el.audioMode.value;
    patchSettings({ audioMode: mode });
    el.micField.hidden = !(mode === 'mic' || mode === 'mix');
    if (mode === 'mic' || mode === 'mix') populateMicDevices();
  });

  el.micDevice.addEventListener('change', () =>
    patchSettings({ micDeviceId: el.micDevice.value })
  );

  el.optMinimize.addEventListener('change', () =>
    patchSettings({ minimizeOnStart: el.optMinimize.checked })
  );
  el.optAutoConvert.addEventListener('change', () =>
    patchSettings({ autoConvertMp4: el.optAutoConvert.checked })
  );

  // P2：分段阈值（0 = 不限制）、原件保留策略、写盘压力自适应
  el.segmentMinutes.addEventListener('change', () =>
    patchSettings({ segmentMinutes: Number(el.segmentMinutes.value) })
  );
  el.segmentSize.addEventListener('change', () =>
    patchSettings({ segmentSizeMB: Number(el.segmentSize.value) })
  );
  el.keepOriginal.addEventListener('change', () =>
    patchSettings({ keepOriginalAfterConvert: el.keepOriginal.value })
  );
  el.optAdaptive.addEventListener('change', () =>
    patchSettings({ adaptiveBitrate: el.optAdaptive.checked })
  );

  el.btnRepair.addEventListener('click', repairRecoveryParts);

  // 到点/到大小：主进程只负责判定，真正切段必须由这里重开 MediaRecorder
  window.api.onSegmentReached((payload) => {
    if (!state.recording) return;
    rotateSegment(payload.reason || 'time');
  });

  // 写盘持续 backpressure：降一档码率并切新段，别等写失败才报错
  window.api.onPressure((payload) => {
    if (!state.recording || !state.recorder) return;
    if (state.settings.adaptiveBitrate === false) {
      toast('磁盘写入跟不上，建议降低码率或换用更快的磁盘', true);
      return;
    }
    const target = Math.max(4, Math.round(state.currentBitrateMbps / 2));
    if (target >= state.currentBitrateMbps) {
      toast('磁盘写入跟不上，已是最低码率，建议更换输出目录', true);
      return;
    }
    dlog(
      `pressure: queued=${payload?.queued ?? '?'} bytes → 降码率 ${state.currentBitrateMbps} → ${target}Mbps`,
      'warn'
    );
    state.segment.pendingBitrate = target;
    rotateSegment('pressure');
  });

  // 磁盘快满：先把已录内容完整收尾，再提示，不能让写流写着写着断掉
  window.api.onLowDisk((payload) => {
    if (!state.recording) return;
    dlog(`low disk: free=${payload?.free ?? '?'} dir=${payload?.dir || '?'}`, 'warn');
    toast(
      `磁盘剩余空间不足（${formatBytes(payload?.free || 0)}），正在保存并停止录制`,
      true
    );
    stopRecording();
  });

  el.btnChooseDir.addEventListener('click', async () => {
    const res = await window.api.chooseOutputDir();
    if (res && res.ok) {
      state.settings.outputDir = res.outputDir;
      el.outputDir.value = res.outputDir;
    }
  });

  el.btnOpenDir.addEventListener('click', () => {
    window.api.revealOutput(
      state.lastResult ? state.lastResult.filePath : null
    );
  });

  el.btnOpenFile.addEventListener('click', () => {
    if (state.lastResult?.filePath) window.api.revealOutput(state.lastResult.filePath);
  });

  el.btnConvert.addEventListener('click', () => {
    if (state.lastResult?.filePath) convertToMp4(state.lastResult.filePath);
  });

  el.btnStart.addEventListener('click', startRecording);
  el.btnStop.addEventListener('click', stopRecording);

  // 预览
  el.btnPreview.addEventListener('click', () => {
    if (state.recording) return;
    startPreview();
  });
  el.optPreview.addEventListener('change', () => {
    const on = el.optPreview.checked;
    patchSettings({ previewEnabled: on });
    if (on) startPreview({ silent: true });
    else {
      stopPreview();
      setPreviewPlaceholder('自动预览已关闭');
      el.previewHint.textContent = '已关闭';
    }
  });

  // 文件名模板
  el.filenamePattern.addEventListener('input', () => {
    scheduleFilenamePreview();
    patchSettings({ filenamePattern: el.filenamePattern.value });
  });
  el.btnResetPattern.addEventListener('click', () => {
    el.filenamePattern.value = DEFAULT_FILENAME_PATTERN_UI;
    patchSettings({ filenamePattern: DEFAULT_FILENAME_PATTERN_UI });
    scheduleFilenamePreview(true);
  });

  // 全局快捷键
  window.api.onHotkeyToggle(() => {
    if (state.recording) stopRecording();
    else startRecording();
  });

  // 关窗收尾：主进程在录制中会拦下 close 动作，等这里把流完整收完再放行。
  // 不能只靠 beforeunload 的 recorder.stop()——那只是把最后一批数据排进事件队列，
  // 进程随即退出，分片来不及回传、主进程写流也没 end，留下的就是打不开的半截文件。
  window.api.onCloseRequest(async () => {
    dlog('close-request received', 'warn');
    setStatus('正在保存并退出…');
    try {
      // 关闭流程里不转码：1080p 转码可能要几十秒，用户会以为窗口卡死。
      // 保留 WebM 原件，下次启动照样能在结果栏里补转。
      await stopRecording({ convert: false });
    } catch (err) {
      dlog('close 收尾失败: ' + (err?.message || err), 'error');
    }
    window.api.confirmClose();
  });

  // 兜底：非正常卸载路径（Ctrl+R 重载、渲染进程异常）也让录制停一下
  window.addEventListener('beforeunload', () => {
    if (state.recording) {
      try { state.recorder?.stop(); } catch { /* ignore */ }
      window.api.confirmClose();
    }
  });
}

/* ------------------------------------------------------------------ 自测入口 */
// 供自动化端到端验证调用，不参与正常 UI 流程
window.__sr = {
  start: () => startRecording(),
  stop: () => stopRecording(),
  setSetting: (key, value) => {
    state.settings = { ...state.settings, [key]: value };
    applySettingsToUI();
    return state.settings[key];
  },
  // 与 setSetting 的区别：同时落盘。主进程侧的决策（如文件名模板）读的是磁盘设置，
  // 只改内存不会生效，自测必须用这个。
  setPersistentSetting: async (key, value) => {
    await window.api.saveSettings({ [key]: value });
    state.settings = { ...state.settings, [key]: value };
    applySettingsToUI();
    return state.settings[key];
  },
  // 自测/调试用：按 id 前缀选中采集源（如 "window" 选第一个窗口）
  pickSource: (prefix) => {
    const hit = (state.sources || []).find((s) => String(s.id).startsWith(prefix));
    if (!hit) return null;
    state.selectedId = hit.id;
    renderSources();
    return hit.id;
  },
  snapshot: () => ({
    recording: state.recording,
    busy: state.busy,
    totalBytes: state.totalBytes,
    selectedId: state.selectedId,
    lastResult: state.lastResult,
    settings: state.settings,
    sources: (state.sources || []).map((s) => ({ id: s.id, name: s.name }))
  })
};

/* ------------------------------------------------------------------ 启动 */
async function init() {
  state.settings = await window.api.getSettings();
  applySettingsToUI();

  detectEncoding();
  bindEvents();

  await refreshSources();
  await populateMicDevices();

  // P3：语言、快捷键、分享、转码进度。放在屏幕源枚举之后，语言快照才能带上最新提示语
  initP3();

  // 版本号以 package.json 为准，便于一眼判断当前跑的是不是最新构建
  if (window.api.getVersion) {
    window.api.getVersion().then((v) => {
      if (v && el.brandVer) el.brandVer.textContent = 'v' + v;
    }).catch(() => {});
  }

  el.timer.textContent = '00:00:00';
  setStatus('就绪');

  // 文件名输入框的占位符提示随模板常驻，避免用户不知道能用哪些变量
  if (!el.filenamePattern.value.trim()) {
    el.filenamePattern.value = DEFAULT_FILENAME_PATTERN_UI;
  }

  scheduleFilenamePreview(true);
  startPreview({ silent: true });

  // P2 崩溃恢复：上次若异常退出（断电、强杀进程），这里会把残留 .part 摆出来
  await checkRecoveryParts();

  console.log('[renderer] ready, mime =', pickMimeType());
}

init().catch((err) => {
  console.error(err);
  toast('初始化失败：' + (err?.message || err), true);
});
