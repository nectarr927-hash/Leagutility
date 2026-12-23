const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('leagutilityDesktop', {
  isElectron: true,
  platform: process.platform,
  openExternal: (url) => {
    if (typeof url === 'string' && (url.startsWith('https://') || url.startsWith('http://'))) {
      ipcRenderer.send('leagutility:open-external', url);
    }
  },
});
