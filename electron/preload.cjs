const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omniposDesktop', {
  isElectron: true,
  platform: process.platform,
  getTourProgress: () => ipcRenderer.invoke('omnipos:tour-get'),
  saveTourProgress: (data) => ipcRenderer.invoke('omnipos:tour-set', data),
  getNetworkConfig: () => ipcRenderer.invoke('omnipos:network-get'),
  saveNetworkConfig: (cfg) => ipcRenderer.invoke('omnipos:network-set', cfg),
  relaunchApp: () => ipcRenderer.invoke('omnipos:relaunch'),
});
