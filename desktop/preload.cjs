'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const versionArg = process.argv.find((a) => a.startsWith('--app-version='));

/** @param {string} channel */
const subscribe = (channel, cb) => {
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('melvorDesktop', {
  version: versionArg ? versionArg.slice('--app-version='.length) : '',
  getLatestSave: () => ipcRenderer.invoke('save:latest'),
  onSave: (cb) => subscribe('save:event', cb),
  getWatchStatus: () => ipcRenderer.invoke('watch:status'),
  onWatchStatus: (cb) => subscribe('watch:status-event', cb),
  chooseFolder: () => ipcRenderer.invoke('watch:choose'),
  resetFolder: () => ipcRenderer.invoke('watch:reset'),
  getUpdateStatus: () => ipcRenderer.invoke('update:status'),
  onUpdateStatus: (cb) => subscribe('update:event', cb),
  checkForUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
});
