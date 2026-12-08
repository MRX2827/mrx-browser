/**
 * Небольшой API для стартовой страницы Nova (табло): получить плитки и сохранить их.
 * Работает только на собственной странице newtab.html, на обычные сайты не влияет.
 */
try {
  const { contextBridge, ipcRenderer } = require('electron');
  if (location.protocol === 'file:' && /newtab\.html$/i.test(location.pathname)) {
    contextBridge.exposeInMainWorld('novaTab', {
      get: () => ipcRenderer.invoke('tab:get'),
      saveDial: (dial) => ipcRenderer.invoke('tab:save-dial', dial),
      open: (url) => ipcRenderer.send('tab:open', url)
    });
  }
} catch {}
