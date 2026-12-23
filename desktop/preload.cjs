'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nuzumDesktop', {
  isDesktopApp: true,
  platform: process.platform,
  retryConnection: () => ipcRenderer.invoke('nuzum:retry-load'),
  getLauncherState: () => ipcRenderer.invoke('nuzum:get-launcher-state'),
  activateOffline: (activationKey) => ipcRenderer.invoke('nuzum:activate-offline', activationKey),
  launchOffline: () => ipcRenderer.invoke('nuzum:launch-offline'),
  launchOnline: () => ipcRenderer.invoke('nuzum:launch-online'),
  openLauncher: () => ipcRenderer.invoke('nuzum:open-launcher'),
  getHostToken: () => ipcRenderer.invoke('nuzum:get-host-token'),
  getOfflineRuntimeInfo: () => ipcRenderer.invoke('nuzum:get-offline-runtime-info'),
});
