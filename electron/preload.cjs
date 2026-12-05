const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('omniposDesktop', {
  isElectron: true,
  platform: process.platform,
  getTourProgress: () => ipcRenderer.invoke('omnipos:tour-get'),
  saveTourProgress: (data) => ipcRenderer.invoke('omnipos:tour-set', data),
  relaunchApp: () => ipcRenderer.invoke('omnipos:relaunch'),
});
