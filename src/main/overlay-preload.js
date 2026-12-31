'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayApi', {
  onFrame: (cb) => {
    ipcRenderer.on('overlay:frame', (_event, payload) => cb(payload));
  }
});
