'use strict';

/**
 * 录制辅助覆盖层（P3）
 *
 * 职责：
 *   1. 全屏透明置顶窗口，绘制鼠标高亮光圈与点击波纹
 *   2. 右上角悬浮计时条（REC + 已录时长）
 *
 * 设计要点：
 *   - 窗口 setIgnoreMouseEvents(true, { forward: true })，不抢鼠标、不干扰操作
 *   - 采集端是 DXGI 整屏输出，覆盖层位于顶层，因此高亮与计时会真实进入录像
 *   - 左键按下通过常驻 PowerShell 轮询 GetAsyncKeyState(0x01) 捕获，
 *     Electron 主进程没有全局鼠标钩子，这是不引入原生模块的可行做法
 */

const { BrowserWindow, screen } = require('electron');
const path = require('path');
const { spawn } = require('child_process');

const FRAME_MS = 33;        // ~30fps，与录制帧率对齐
const CURSOR_R = 26;        // 光标光圈半径
const RIPPLE_MS = 520;      // 单次波纹寿命

let win = null;
let frameTimer = null;
let clickProc = null;
let startedAt = 0;
const ripples = [];

function ensureWindow() {
  if (win && !win.isDestroyed()) return win;

  const bounds = screen.getPrimaryDisplay().bounds;

  win = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    focusable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  win.setIgnoreMouseEvents(true, { forward: true });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));

  win.once('ready-to-show', () => {
    if (win && !win.isDestroyed()) win.showInactive();
  });

  // 显示器分辨率/缩放变化后重贴边界，避免光圈坐标整体错位
  screen.on('display-metrics-changed', relayout);
  screen.on('display-added', relayout);
  screen.on('display-removed', relayout);

  return win;
}

function relayout() {
  if (!win || win.isDestroyed()) return;
  const bounds = screen.getPrimaryDisplay().bounds;
  win.setBounds(bounds);
}

function startClickWatcher() {
  if (clickProc) return;

  const script = [
    "Add-Type -Name MU -Namespace OV -MemberDefinition '[DllImport(\"user32.dll\")] public static extern short GetAsyncKeyState(int v);'",
    'while($true){ if(([OV.MU]::GetAsyncKeyState(0x01) -band 0x8000) -ne 0){ "1" } else { "0" }; Start-Sleep -Milliseconds 16 }'
  ].join('; ');

  clickProc = spawn(
    'powershell',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
    { windowsHide: true }
  );

  let buffered = '';
  let prevDown = false;

  clickProc.stdout.on('data', (chunk) => {
    buffered += chunk.toString();
    let idx = buffered.indexOf('\n');
    while (idx >= 0) {
      const line = buffered.slice(0, idx).trim();
      buffered = buffered.slice(idx + 1);
      const down = line === '1';
      if (down && !prevDown) pushRipple();
      prevDown = down;
      idx = buffered.indexOf('\n');
    }
  });

  clickProc.on('error', () => { clickProc = null; });
  clickProc.on('exit', () => { clickProc = null; });
}

function pushRipple() {
  if (!win || win.isDestroyed()) return;
  const bounds = win.getBounds();
  const pt = screen.getCursorScreenPoint();
  ripples.push({ x: pt.x - bounds.x, y: pt.y - bounds.y, t: Date.now() });
}

function sendFrame() {
  if (!win || win.isDestroyed()) return;

  const bounds = win.getBounds();
  const pt = screen.getCursorScreenPoint();
  const now = Date.now();

  for (let i = ripples.length - 1; i >= 0; i -= 1) {
    if (now - ripples[i].t > RIPPLE_MS) ripples.splice(i, 1);
  }

  win.webContents.send('overlay:frame', {
    cursor: { x: pt.x - bounds.x, y: pt.y - bounds.y, r: CURSOR_R },
    ripples: ripples.map((r) => ({ x: r.x, y: r.y, age: now - r.t, life: RIPPLE_MS })),
    elapsed: startedAt ? now - startedAt : 0,
    recording: !!startedAt
  });
}

/** 录制开始：显示覆盖层、启动光标轮询与点击监听 */
function start() {
  const w = ensureWindow();
  startedAt = Date.now();
  ripples.length = 0;

  if (!frameTimer) frameTimer = setInterval(sendFrame, FRAME_MS);
  startClickWatcher();

  if (w && !w.isDestroyed() && !w.isVisible()) w.showInactive();
  relayout();
}

/** 录制结束：停止轮询、隐藏覆盖层（窗口保留复用，下次闪显更快） */
function stop() {
  startedAt = 0;
  ripples.length = 0;

  if (frameTimer) {
    clearInterval(frameTimer);
    frameTimer = null;
  }

  if (clickProc) {
    try { clickProc.kill(); } catch { /* 进程可能已退出 */ }
    clickProc = null;
  }

  if (win && !win.isDestroyed()) {
    sendFrame();          // 先推一帧空画面，再隐藏，避免残影
    win.hide();
  }
}

function isActive() {
  return !!startedAt;
}

function destroy() {
  stop();
  if (win && !win.isDestroyed()) {
    win.destroy();
    win = null;
  }
}

module.exports = { start, stop, isActive, destroy };
