'use strict';

/**
 * 采集能力探测脚本（独立 Electron 入口，不参与正式应用）
 *
 * 用途：按环境变量开启指定的 Chromium 特性开关，实测 getDisplayMedia
 *       能否拿到屏幕视频轨 / loopback 音频轨，用于定位采集失败的具体开关。
 *
 * 环境变量：
 *   SR_FEATURES   enable-features 取值，逗号分隔；为空则不追加开关
 *   SR_DISABLE    disable-features 取值
 *   SR_AUDIO      '1' 时请求 loopback 音频
 *   SR_PROBE_OUT  结果 JSON 输出路径（必填）
 *   SR_FPS        期望帧率，默认 30
 */

const { app, BrowserWindow, session, desktopCapturer } = require('electron');
const fs = require('fs');
const path = require('path');

const FEATURES = process.env.SR_FEATURES || '';
const DISABLE = process.env.SR_DISABLE || '';
const AUDIO = process.env.SR_AUDIO === '1';
const FPS = Number(process.env.SR_FPS || 30);
const OUT = process.env.SR_PROBE_OUT;

if (FEATURES) app.commandLine.appendSwitch('enable-features', FEATURES);
if (DISABLE) app.commandLine.appendSwitch('disable-features', DISABLE);

const result = {
  features: FEATURES,
  disabled: DISABLE,
  audio: AUDIO,
  fps: FPS,
  ok: false,
  error: null
};

// 额外 GPU 开关（SR_GPU 为逗号分隔的 --switch 列表，或带值的 --k=v）
(process.env.SR_GPU || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
  .forEach((sw) => {
    const idx = sw.indexOf('=');
    if (idx > 0) app.commandLine.appendSwitch(sw.slice(0, idx), sw.slice(idx + 1));
    else app.commandLine.appendSwitch(sw);
  });

function writeResult() {
  try {
    fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');
  } catch (err) {
    console.error('write result failed', err);
  }
}

app.whenReady().then(async () => {
  try {
    session.defaultSession.setDisplayMediaRequestHandler(
      async (request, callback) => {
        const sources = await desktopCapturer.getSources({ types: ['screen'] });
        if (!sources.length) {
          callback({});
          return;
        }
        const payload = { video: sources[0] };
        if (AUDIO) payload.audio = 'loopback';
        callback(payload);
      },
      { useSystemPicker: false }
    );

    const win = new BrowserWindow({
      show: false,
      width: 640,
      height: 480,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });

    await win.loadFile(path.join(__dirname, 'probe.html'));

    const script = `
      (async () => {
        try {
          const stream = await navigator.mediaDevices.getDisplayMedia({
            video: { frameRate: { ideal: ${FPS}, max: ${FPS} } },
            audio: ${AUDIO}
          });
          const v = stream.getVideoTracks()[0];
          const st = v ? v.getSettings() : {};
          const out = {
            ok: true,
            videoTracks: stream.getVideoTracks().length,
            audioTracks: stream.getAudioTracks().length,
            width: st.width || null,
            height: st.height || null,
            frameRate: st.frameRate || null,
            displaySurface: st.displaySurface || null,
            label: v ? v.label : null
          };
          stream.getTracks().forEach((t) => t.stop());
          return out;
        } catch (e) {
          return { ok: false, error: (e && e.name ? e.name + ': ' : '') + (e && e.message ? e.message : String(e)) };
        }
      })()
    `;

    const ret = await win.webContents.executeJavaScript(script, true);
    Object.assign(result, ret || {});
  } catch (err) {
    result.error = 'driver: ' + (err && err.message ? err.message : String(err));
  }

  try {
    result.gpuFeatureStatus = app.getGPUFeatureStatus();
    const info = await app.getGPUInfo('basic');
    result.gpuInfo = {
      auxAttributes: info && info.auxAttributes ? info.auxAttributes : null
    };
  } catch (err) {
    result.gpuError = err && err.message;
  }

  writeResult();
  setTimeout(() => app.quit(), 300);
});
