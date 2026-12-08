const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('nova', {
  platform: process.platform,
  newTabUrl: new URL('newtab.html', location.href).href,
  getData: () => ipcRenderer.invoke('data:get'),
  setData: (patch) => ipcRenderer.invoke('data:set', patch),
  updateHistoryTitle: entry => ipcRenderer.send('history:title', entry),
  addHistory: (entry) => ipcRenderer.send('history:add', entry),
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  newWindow: () => ipcRenderer.send('new-window'),
  openDownloaded: (p) => ipcRenderer.invoke('download:open', p),
  cancelDownload: (id) => ipcRenderer.send('download:cancel', id),
  showInFolder: (p) => ipcRenderer.send('open-external', p),
  onOpenTab: (cb) => ipcRenderer.on('open-tab', (_e, url) => cb(url)),
  onDownload: (cb) => ipcRenderer.on('download', (_e, d) => cb(d)),
  onShortcut: (cb) => ipcRenderer.on('shortcut', (_e, k) => cb(k)),
  updates: {
    get:()=>ipcRenderer.invoke('update:get'),check:()=>ipcRenderer.invoke('update:check'),
    download:()=>ipcRenderer.invoke('update:download'),install:()=>ipcRenderer.invoke('update:install'),
    dismiss:()=>ipcRenderer.invoke('update:dismiss'),cancel:()=>ipcRenderer.invoke('update:cancel'),
    release:()=>ipcRenderer.send('update:release'),onState:cb=>ipcRenderer.on('update:state',(_e,value)=>cb(value))
  },
  vpn: {
    get: () => ipcRenderer.invoke('vpn:get'),
    add: (text) => ipcRenderer.invoke('vpn:add', text),
    connect: (id) => ipcRenderer.invoke('vpn:connect', id),
    turnOn: () => ipcRenderer.invoke('vpn:turn-on'),
    checkAll: () => ipcRenderer.invoke('vpn:check-all'),
    disconnect: () => ipcRenderer.invoke('vpn:disconnect'),
    check: () => ipcRenderer.invoke('vpn:check'),
    remove: (id) => ipcRenderer.invoke('vpn:remove', id),
    removeSub: (id) => ipcRenderer.invoke('vpn:remove-sub', id),
    refreshSubs: () => ipcRenderer.invoke('vpn:refresh-subs'),
    options: (o) => ipcRenderer.invoke('vpn:options', o),
    clipboard: () => ipcRenderer.invoke('vpn:clipboard'),
    exportList: () => ipcRenderer.invoke('vpn:export'),
    importList: () => ipcRenderer.invoke('vpn:import'),
    onState: (cb) => ipcRenderer.on('vpn:state', (_e, v) => cb(v))
  },
  blockedUrl: new URL('blocked.html', location.href).href,
  shield: {
    get: () => ipcRenderer.invoke('shield:get'),
    options: (o) => ipcRenderer.invoke('shield:options', o),
    site: (host, allowAds) => ipcRenderer.invoke('shield:site', host, allowAds),
    allowDanger: (url) => ipcRenderer.invoke('shield:allow-danger', url),
    update: () => ipcRenderer.invoke('shield:update'),
    onStats: (cb) => ipcRenderer.on('shield:stats', (_e, s) => cb(s)),
    onView: (cb) => ipcRenderer.on('shield:view', (_e, v) => cb(v)),
    onDanger: (cb) => ipcRenderer.on('shield:danger', (_e, d) => cb(d))
  },
  importer: {
    detect: () => ipcRenderer.invoke('import:detect'),
    run: (id, what) => ipcRenderer.invoke('import:run', id, what)
  },
  pw: {
    list: () => ipcRenderer.invoke('pw:list'),
    reveal: (id) => ipcRenderer.invoke('pw:reveal', id),
    add: (entry) => ipcRenderer.invoke('pw:add', entry),
    remove: (id) => ipcRenderer.invoke('pw:remove', id),
    importCsv: () => ipcRenderer.invoke('pw:import-csv'),
    exportCsv: () => ipcRenderer.invoke('pw:export-csv'),
    fill: (wcId, id) => ipcRenderer.invoke('pw:fill', wcId, id),
    onAvail: (cb) => ipcRenderer.on('autofill:avail', (_e, d) => cb(d))
  },
  vot: { subs: (url) => ipcRenderer.invoke('vot:subs', url) },
  ytdl: {
    info: (url) => ipcRenderer.invoke('ytdl:info', url),
    start: (url, mode) => ipcRenderer.invoke('ytdl:start', url, mode),
    cancel: (id) => ipcRenderer.invoke('ytdl:cancel', id),
    list: () => ipcRenderer.invoke('ytdl:list'),
    show: (p) => ipcRenderer.send('ytdl:show', p),
    onUpdate: (cb) => ipcRenderer.on('ytdl:update', (_e, j) => cb(j))
  }
});
