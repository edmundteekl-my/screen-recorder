'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * 渲染进程只能通过这层访问主进程能力。
 * contextIsolation 开启，nodeIntegration 关闭。
 */
contextBridge.exposeInMainWorld('api', {
  // 屏幕源
  listSources: () => ipcRenderer.invoke('sources:list'),

  // 录制会话
  setTargetSource: (sourceId, audioMode) =>
    ipcRenderer.invoke('recording:target', { sourceId, audioMode }),
  beginRecording: (payload) => ipcRenderer.invoke('recording:begin', payload),
  pushChunk: (typedArray) => ipcRenderer.send('recording:chunk', typedArray),
  endRecording: () => ipcRenderer.invoke('recording:end'),
  convertToMp4: (filePath, durationUs) =>
    ipcRenderer.invoke('recording:convert', { filePath, durationUs: Number(durationUs) || 0 }),

  // 文件名模板
  previewFilename: (payload) => ipcRenderer.invoke('filename:preview', payload),

  // 输出目录
  revealOutput: (filePath) => ipcRenderer.invoke('output:reveal', filePath),
  chooseOutputDir: () => ipcRenderer.invoke('output:choose'),

  // 设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getVersion: () => ipcRenderer.invoke('app:version'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:set', patch),

  // 窗口
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  restoreWindow: () => ipcRenderer.invoke('window:restore'),

  // 通知
  notifyDone: (payload) => ipcRenderer.invoke('notify:done', payload),

  // 全局快捷键回调
  onHotkeyToggle: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('hotkey:toggle', handler);
    return () => ipcRenderer.removeListener('hotkey:toggle', handler);
  },

  // 关窗保护：主进程在录制中拦下关闭动作，通知渲染进程先收尾
  onCloseRequest: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('app:close-request', handler);
    return () => ipcRenderer.removeListener('app:close-request', handler);
  },
  confirmClose: () => ipcRenderer.send('app:close-confirmed'),

  // 分段录制：主进程判定到点/到大小后通知，渲染进程停旧段、开新段
  nextSegment: (payload) => ipcRenderer.invoke('recording:next-segment', payload || {}),
  onSegmentReached: (cb) => {
    const handler = (_e, payload) => cb(payload || {});
    ipcRenderer.on('recording:segment-reached', handler);
    return () => ipcRenderer.removeListener('recording:segment-reached', handler);
  },

  // 写盘持续 backpressure：降码率重开一段
  onPressure: (cb) => {
    const handler = (_e, payload) => cb(payload || {});
    ipcRenderer.on('recording:pressure', handler);
    return () => ipcRenderer.removeListener('recording:pressure', handler);
  },

  // 录制中磁盘剩余空间不足
  onLowDisk: (cb) => {
    const handler = (_e, payload) => cb(payload || {});
    ipcRenderer.on('recording:low-disk', handler);
    return () => ipcRenderer.removeListener('recording:low-disk', handler);
  },

  // 崩溃恢复：扫描 / 修复上次没正常收尾的 .part
  listRecoveryParts: () => ipcRenderer.invoke('recovery:list'),
  repairPart: (filePath) => ipcRenderer.invoke('recovery:repair', filePath),

  // P3：转码进度（主进程解析 ffmpeg -progress 后推送，percent 为 0-100）
  onConvertProgress: (cb) => {
    const handler = (_e, payload) => cb(payload || {});
    ipcRenderer.on('convert:progress', handler);
    return () => ipcRenderer.removeListener('convert:progress', handler);
  },

  // P3：一键分享
  copyText: (text) => ipcRenderer.invoke('share:copy-text', String(text || '')),
  copyFileToClipboard: (filePath) => ipcRenderer.invoke('share:copy-file', filePath),

  // P3：全局快捷键自定义
  setHotkey: (accelerator) => ipcRenderer.invoke('hotkey:set', accelerator),

  // 诊断日志（渲染进程 → 主进程）
  log: (message, level = 'info') => ipcRenderer.send('diag:log', { message: String(message), level })
});
