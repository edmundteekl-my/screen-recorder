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
  convertToMp4: (filePath) => ipcRenderer.invoke('recording:convert', filePath),

  // 文件名模板
  previewFilename: (payload) => ipcRenderer.invoke('filename:preview', payload),

  // 输出目录
  revealOutput: (filePath) => ipcRenderer.invoke('output:reveal', filePath),
  chooseOutputDir: () => ipcRenderer.invoke('output:choose'),

  // 设置
  getSettings: () => ipcRenderer.invoke('settings:get'),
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

  // 诊断日志（渲染进程 → 主进程）
  log: (message, level = 'info') => ipcRenderer.send('diag:log', { message: String(message), level })
});
