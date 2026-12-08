const { app, BrowserWindow, ipcMain, Menu, shell, session, clipboard, dialog, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { randomUUID } = require('crypto');
const { writeJsonAtomic, stopWorkers, visit } = require('./runtime');
if (process.env.ELECTRON_BROWSER_TEST_DATA) app.setPath('userData', path.resolve(process.env.ELECTRON_BROWSER_TEST_DATA));
else {
  // Reuse the previous profile in place: no expensive cache copy and no lost logins.
  for(const legacy of ['Electron','electron-browser','Nova']) {
    const folder=path.join(app.getPath('appData'),legacy);
    if(fs.existsSync(path.join(folder,'nova-data.json'))) {app.setPath('userData',folder);if(process.platform==='darwin')app.setName(legacy);break;}
  }
}
app.whenReady().then(()=>{ if(process.platform==='darwin')app.dock?.setIcon(path.join(__dirname,'../assets/icon.png')); app.setAboutPanelOptions({applicationName:'MRX',applicationVersion:app.getVersion()}); });
const { Vpn } = require('./vpn');
const { Shield } = require('./shield');
const { Downloader } = require('./ytdl');
const { Updater } = require('./updater');
const importer = require('./import');
const { Passwords } = require('./passwords');

// Перенос данных со старого имени (Nova) при первом запуске переименованного браузера:
// закладки, история, ключи VPN, пароли, настройки и скачанные списки фильтров.
function migrateFromNova() {
  if (process.env.ELECTRON_BROWSER_TEST_DATA || process.argv.includes('--nova-selftest')) return;
  try {
    const newDir = app.getPath('userData');
    const oldDir = path.join(path.dirname(newDir), 'Nova');
    if (path.resolve(oldDir) === path.resolve(newDir)) return;
    if (!fs.existsSync(oldDir)) return;
    if (fs.existsSync(path.join(newDir, 'nova-data.json'))) return; // свои данные уже есть
    fs.mkdirSync(newDir, { recursive: true });
    for (const name of fs.readdirSync(oldDir)) {
      const src = path.join(oldDir, name), dst = path.join(newDir, name);
      if (fs.existsSync(dst)) continue;
      try { fs.cpSync(src, dst, { recursive: true }); } catch {}
    }
  } catch {}
}
migrateFromNova();

const dataFile = () => path.join(app.getPath('userData'), 'nova-data.json');

function normalizeData(value = {}) {
  if (!value || typeof value !== 'object') value = {};
  const items = (list, limit) => Array.isArray(list) ? list.filter(x => x && typeof x.url === 'string' && /^https?:\/\//i.test(x.url)).slice(0, limit).map(x => ({ url:x.url.slice(0,32768), title:String(x.title || x.url).slice(0,1024), ...(Number.isFinite(x.time) ? {time:x.time} : {}) })) : [];
  return { bookmarks: items(value.bookmarks, 2000), history: items(value.history, 8000),
    searchEngine: ['google','yandex','duckduckgo','bing'].includes(value.searchEngine) ? value.searchEngine : 'google',
    theme: ['light','dark','red'].includes(value.theme) ? value.theme : 'red', hideBookmarksBar: value.hideBookmarksBar === true,
    dial: Array.isArray(value.dial) ? items(value.dial,24) : null };
}
function loadData() {
  try { return normalizeData(JSON.parse(fs.readFileSync(dataFile(), 'utf8'))); }
  catch { return normalizeData({bookmarks:[{title:'Google',url:'https://www.google.com'},{title:'YouTube',url:'https://www.youtube.com'},{title:'Wikipedia',url:'https://ru.wikipedia.org'},{title:'GitHub',url:'https://github.com'}]}); }
}

let _saveTimer = null;
function flushData() {
  if (!_saveTimer) return;
  clearTimeout(_saveTimer); _saveTimer = null;
  try {
    fs.mkdirSync(path.dirname(dataFile()), { recursive: true });
    writeJsonAtomic(dataFile(), data);
  } catch (e) { console.error('Не удалось сохранить данные:', e); }
}
function saveData() {
  if (_saveTimer) clearTimeout(_saveTimer);
  _saveTimer = setTimeout(() => { _saveTimer = 1; flushData(); }, 800);
}

let data;

// Сайты (WhatsApp Web, Google и др.) должны видеть обычный Chrome, а не «Nova/Electron»
const CHROME_MAJOR = String(process.versions.chrome || '140').split('.')[0];
const UA_PLATFORM = {
  win32: 'Windows NT 10.0; Win64; x64',
  darwin: 'Macintosh; Intel Mac OS X 10_15_7',
  linux: 'X11; Linux x86_64'
}[process.platform] || 'Windows NT 10.0; Win64; x64';
const CHROME_UA = `Mozilla/5.0 (${UA_PLATFORM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_MAJOR}.0.0.0 Safari/537.36`;
app.userAgentFallback = CHROME_UA;

// Ключи VPN храним отдельно от остальных данных и не отдаём их интерфейсу
const vpnFile = () => path.join(app.getPath('userData'), 'nova-vpn.json');
const vpn = new Vpn({
  load: () => { try { return JSON.parse(fs.readFileSync(vpnFile(), 'utf8')); } catch { return null; } },
  save: (cfg) => {
    fs.mkdirSync(path.dirname(vpnFile()), { recursive: true });
    writeJsonAtomic(vpnFile(), cfg);
  }
});
vpn.on('state', (view) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send('vpn:state', view);
});

const sendAll = (ch, payload) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send(ch, payload); };

// Блокировка рекламы и защита от опасных сайтов
const jsonStore = (name, mode) => ({
  load: () => { try { return JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), name), 'utf8')); } catch { return null; } },
  save: (cfg) => {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    writeJsonAtomic(path.join(app.getPath('userData'), name), cfg, mode || 0o600);
  }
});
const shield = new Shield({ ...jsonStore('nova-shield.json'), fetchText: (u) => vpn.fetchText(u) });
shield.on('stats', (s) => sendAll('shield:stats', s));
shield.on('view', (v) => sendAll('shield:view', v));
shield.on('danger', (d) => sendAll('shield:danger', d));

// Скачивание видео
const downloader = new Downloader({ vpn, fetchSession: () => vpn.fetchSession() });
downloader.on('update', (j) => sendAll('ytdl:update', j));
const updater=new Updater({fetchSession:()=>vpn.fetchSession()});
updater.on('state',state=>sendAll('update:state',state));

// Пароли (отдельный зашифрованный файл)
const passwords = new Passwords({ file: path.join(app.getPath('userData'), 'nova-passwords.dat') });

// Слияние импортированных данных из другого браузера
function mergeImport(res, what) {
  const added = { bookmarks: 0, history: 0 };
  if (what.bookmarks && res.bookmarks) {
    const have = new Set(data.bookmarks.map((b) => b.url));
    for (const b of res.bookmarks) if (b.url && !have.has(b.url)) { have.add(b.url); data.bookmarks.push({ title: b.title || b.url, url: b.url }); added.bookmarks++; }
  }
  if (what.history && res.history) {
    const byUrl = new Map(data.history.map((h) => [h.url, h]));
    for (const h of res.history) {
      const ex = byUrl.get(h.url);
      if (ex) { if ((h.time || 0) > (ex.time || 0)) ex.time = h.time; }
      else { const e = { title: h.title || h.url, url: h.url, time: h.time || Date.now() }; data.history.push(e); byUrl.set(h.url, e); added.history++; }
    }
    data.history.sort((a, b) => (b.time || 0) - (a.time || 0));
    data.history = data.history.slice(0, 8000);
  }
  saveData();
  return added;
}

function topSites(n) {
  const score = new Map();
  for (const h of data.history || []) {
    try { const u = new URL(h.url); const key = u.origin; const s = score.get(key) || { url: key, title: u.hostname.replace(/^www\./, ''), n: 0 }; s.n++; score.set(key, s); } catch {}
  }
  return [...score.values()].sort((a, b) => b.n - a.n).slice(0, n);
}


function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 640,
    minHeight: 420,
    title: 'MRX',
    backgroundColor: '#0f1117',
    frame: process.platform === 'darwin' ? true : false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      sandbox: true
    }
  });

  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({action:'deny'}));
  win.loadFile(path.join(__dirname, 'index.html'));

  // Ссылки target=_blank и window.open внутри страниц открываем новой вкладкой Nova
  win.webContents.on('did-attach-webview', (_e, wc) => {
    vpn.applyWebRTC(wc);
    wc.setWindowOpenHandler(({ url }) => {
      win.webContents.send('open-tab', url);
      return { action: 'deny' };
    });

    // Горячие клавиши работают, даже когда фокус внутри страницы
    const MOD_KEYS = new Set(['t', 'n', 'w', 'l', 'r', 'd', 'f', 'h', 'j', 'b', '=', '+', '-', '0', 'tab',
      '1', '2', '3', '4', '5', '6', '7', '8', '9']);
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const key = input.key.toLowerCase();
      const mod = input.control || input.meta;
      const hit =
        (mod && MOD_KEYS.has(key) && !(key === 'b' && !input.shift)) ||
        input.key === 'F5' || input.key === 'F12' ||
        (input.alt && (input.key === 'ArrowLeft' || input.key === 'ArrowRight'));
      if (!hit) return;
      event.preventDefault();
      win.webContents.send('shortcut', {
        key: input.key, ctrlKey: input.control, metaKey: input.meta,
        shiftKey: input.shift, altKey: input.alt
      });
    });
  });

  win.webContents.once('did-finish-load',()=>updater.maybeCheck());
  win.on('minimize',()=>{if(BrowserWindow.getAllWindows().every(w=>w.isMinimized()))updater.pause();});
  win.on('restore',()=>updater.maybeCheck());
  return win;
}

// Безопасность: запрещаем webview включать node и подгружать чужие preload
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (_ev, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.sandbox = true;
    webPreferences.contextIsolation = true;
    webPreferences.backgroundThrottling = true;   // неактивные вкладки экономят процессор и батарею
    webPreferences.v8CacheOptions = 'code';       // кэш скомпилированного JS — быстрее повторные загрузки
  });
});

const uiURL = pathToFileURL(path.join(__dirname, 'index.html')).href;
const tabURL = pathToFileURL(path.join(__dirname, 'newtab.html')).href;
function authorized(event, channel) {
  const url = event.senderFrame?.url?.split('#')[0];
  if (event.senderFrame !== event.sender.mainFrame) return false;
  if (channel === 'autofill:page') return event.sender.getType() === 'webview';
  if (channel.startsWith('tab:')) return event.sender.getType() === 'webview' && url === tabURL;
  return event.sender.getType() === 'window' && url === uiURL;
}
const originalHandle = ipcMain.handle.bind(ipcMain), originalOn = ipcMain.on.bind(ipcMain);
ipcMain.handle = (channel, handler) => originalHandle(channel, (event, ...args) => {
  if (!channel.startsWith('@ghostery/') && !authorized(event, channel)) throw new Error('Недоступный вызов');
  return handler(event, ...args);
});
ipcMain.on = (channel, handler) => originalOn(channel, (event, ...args) => {
  if (channel.startsWith('@ghostery/') || authorized(event, channel)) handler(event, ...args);
});
const downloadItems = new Map(), downloadedFiles = new Set();
function rememberFile(file) { if (file) { downloadedFiles.add(file); if (downloadedFiles.size > 200) downloadedFiles.delete(downloadedFiles.values().next().value); } }
downloader.on('update', job => { if (job.status === 'done') rememberFile(job.file); });

// Самопроверка собранного Nova:  Nova.exe --nova-selftest  (пишет nova-selftest.json рядом с данными)
if (process.argv.includes('--nova-selftest')) {
  app.whenReady().then(async () => {
    const { compileInWorker, PRELOAD_PATH } = require('./shield');
    const out = { electron: process.versions.electron, chrome: process.versions.chrome, packaged: require('./paths').isBundled(), isPackagedFlag: app.isPackaged };
    out.ua = CHROME_UA;
    out.xray = fs.existsSync(vpn.xrayPath());
    out.ytdlp = fs.existsSync(downloader.ytdlpPath());
    out.ffmpeg = !!downloader.ffmpegLocation();
    out.preload = fs.existsSync(PRELOAD_PATH);
    shield.loadEngines();
    out.adsEngine = !!shield.ads;
    out.badwareEngine = !!shield.badware;
    try {
      const dir = path.join(app.getPath('temp'), 'nova-selftest');
      const r = await compileInWorker({ adText: '||ads.example^\n##.banner', resources: null, badware: null, outDir: dir });
      out.worker = r.adsBytes > 0;
    } catch (e) { out.worker = 'ERROR ' + e.message; }
    try {
      const initSqlJs = require('sql.js');
      const SQL = await initSqlJs({ wasmBinary: fs.readFileSync(path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm')) });
      const db = new SQL.Database(); db.run('CREATE TABLE t(a)'); db.close();
      out.sqljs = true;
    } catch (e) { out.sqljs = 'ERROR ' + e.message; }
    try {
      const { Passwords } = require('./passwords');
      const pw = new Passwords({ file: path.join(app.getPath('temp'), 'nova-selftest-pw.dat') });
      pw.importCsv('url,username,password\nhttps://x.test,u,p\n');
      out.passwords = pw.reveal(pw.list().items[0].id) === 'p';
    } catch (e) { out.passwords = 'ERROR ' + e.message; }
    try { require('./import'); require('./import-worker.js') || true; out.importMod = true; } catch (e) { out.importMod = 'ERROR ' + e.message; }
    const file = path.join(app.getPath('userData'), 'nova-selftest.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out));
    app.exit(0);
  });
} else if (!app.requestSingleInstanceLock()) { app.quit(); } else app.whenReady().then(async () => {
  app.on('second-instance', () => { const w = BrowserWindow.getAllWindows()[0]; if (w) { if (w.isMinimized()) w.restore(); w.focus(); } });
  passwords.migrateLegacy();
  data = loadData();
  session.defaultSession.setUserAgent(CHROME_UA);
  shield.init(session.defaultSession);
  try { session.defaultSession.setSpellCheckerEnabled(false); } catch {}
  try {
    session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'autofill-preload.js') });
    session.defaultSession.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'newtab-preload.js') });
  } catch (e) { console.error('preload register', e.message); }
  await vpn.beforeWindow();
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { label: 'MRX', role: 'appMenu' },
    { label: 'Правка', submenu: [
      { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
    ] },
    { role: 'windowMenu' }
  ]) : null);

  // Загрузки: показываем прогресс в интерфейсе
  session.defaultSession.on('will-download', (_e, item, source) => {
    const id = randomUUID(), name = item.getFilename();
    const win = source?.hostWebContents ? BrowserWindow.fromWebContents(source.hostWebContents) : BrowserWindow.getAllWindows()[0];
    downloadItems.set(id, item);
    let lastUpdate = 0;
    const send = (state) => { if (win && !win.isDestroyed()) { const total = item.getTotalBytes(), received = item.getReceivedBytes(); win.webContents.send('download', {id, name, state, total, received, pct:total ? received/total*100 : 0, path:state === 'completed' ? item.getSavePath() : undefined}); } };
    send('progress');
    item.on('updated', () => { if (Date.now() - lastUpdate < 180) return; lastUpdate = Date.now(); send('progress'); });
    item.once('done', (_ev, state) => { downloadItems.delete(id); if (state === 'completed') rememberFile(item.getSavePath()); send(state); });
  });
  ipcMain.on('download:cancel', (_e, id) => downloadItems.get(id)?.cancel());
  ipcMain.handle('download:open', (_e, file) => downloadedFiles.has(file) ? shell.openPath(file) : 'Файл недоступен');

  ipcMain.handle('update:get',()=>updater.view());
  ipcMain.handle('update:check',()=>updater.check(true));
  ipcMain.handle('update:download',()=>updater.download());
  ipcMain.handle('update:install',()=>updater.install());
  ipcMain.handle('update:dismiss',()=>updater.dismiss());
  ipcMain.handle('update:cancel',()=>{updater.pause();return updater.view();});
  ipcMain.on('update:release',()=>updater.openRelease());
  ipcMain.handle('data:get', () => data);
  ipcMain.handle('data:set', (_e, patch) => {
    data = normalizeData({ ...data, ...patch });
    saveData();
    return data;
  });
  ipcMain.on('history:add', (_e, entry) => {
    if (!entry?.url || entry.url.startsWith('file:')) return;
    data.history = visit(data.history, entry);
    saveData();
  });
  ipcMain.on('history:title', (_e, entry) => { const item=data.history.find(h=>h.url===entry?.url); if(item && item.title!==entry.title){ item.title=String(entry.title||item.url).slice(0,1024);saveData(); } });
  ipcMain.on('win:minimize', (e) => BrowserWindow.fromWebContents(e.sender)?.minimize());
  ipcMain.on('win:maximize', (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w) return;
    w.isMaximized() ? w.unmaximize() : w.maximize();
  });
  ipcMain.on('win:close', (e) => BrowserWindow.fromWebContents(e.sender)?.close());
  ipcMain.on('open-external', (_e, p) => { if (downloadedFiles.has(p)) shell.showItemInFolder(p); });
  ipcMain.on('new-window', () => createWindow());

  // VPN
  const wrap = (fn) => async (_e, ...args) => {
    try { return { ok: true, ...(await fn(...args)), view: vpn.publicView() }; }
    catch (err) { return { ok: false, error: err.message, view: vpn.publicView() }; }
  };
  ipcMain.handle('vpn:get', () => vpn.publicView());
  ipcMain.handle('vpn:add', wrap((text) => vpn.addFromText(text)));
  ipcMain.handle('vpn:connect', wrap(async (id) => { await vpn.connectManual(id); }));
  ipcMain.handle('vpn:turn-on', wrap(async () => { await vpn.turnOn(); }));
  ipcMain.handle('vpn:check-all', wrap(async () => { await vpn.checkAll(); }));
  ipcMain.handle('vpn:disconnect', wrap(async () => { await vpn.disconnect(); }));
  ipcMain.handle('vpn:check', wrap(async () => { await vpn.check(); }));
  ipcMain.handle('vpn:remove', wrap(async (id) => { vpn.remove(id); }));
  ipcMain.handle('vpn:remove-sub', wrap(async (id) => { vpn.removeSub(id); }));
  ipcMain.handle('vpn:refresh-subs', wrap(() => vpn.refreshSubs()));
  ipcMain.handle('vpn:options', wrap(async (opts) => { vpn.setOptions(opts); }));
  ipcMain.handle('vpn:clipboard', () => clipboard.readText());
  ipcMain.handle('vpn:export', async (e) => {
    const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Сохранить список серверов',
      defaultPath: path.join(app.getPath('documents'), 'nova-vpn-servers.txt'),
      filters: [{ name: 'Текст', extensions: ['txt'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, vpn.exportList(), 'utf8');
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('vpn:import', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Загрузить список серверов', properties: ['openFile'],
      filters: [{ name: 'Текст', extensions: ['txt'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, view: vpn.publicView() };
    try { return { ok: true, ...(await vpn.importList(fs.readFileSync(r.filePaths[0], 'utf8'))), view: vpn.publicView() }; }
    catch (err) { return { ok: false, error: err.message, view: vpn.publicView() }; }
  });

  // Защита
  ipcMain.handle('shield:get', () => shield.view());
  ipcMain.handle('shield:options', (_e, o) => { shield.setOptions(o); return shield.view(); });
  ipcMain.handle('shield:site', (_e, host, allowAds) => { shield.toggleSite(host, allowAds); return shield.view(); });
  ipcMain.handle('shield:allow-danger', (_e, url) => { shield.allowDanger(url); });
  ipcMain.handle('shield:update', async () => {
    try { const r = await shield.update({ force: true }); return { ok: true, ...r, view: shield.view() }; }
    catch (e) { return { ok: false, error: e.message, view: shield.view() }; }
  });

  // YouTube
  ipcMain.handle('ytdl:info', (_e, url) => downloader.info(url));
  ipcMain.handle('ytdl:start', (_e, url, mode) => downloader.start(url, mode));
  ipcMain.handle('ytdl:cancel', (_e, id) => downloader.cancel(id));
  ipcMain.handle('ytdl:list', () => downloader.list());
  ipcMain.handle('vot:subs', async (_e, url) => {
    try { return { ok: true, ...(await downloader.translationSubs(url)) }; }
    catch (e) { return { ok: false, error: e.message }; }
  });
  ipcMain.on('ytdl:show', (_e, p) => {
    if (p && fs.existsSync(p)) shell.showItemInFolder(p);
    else { fs.mkdirSync(downloader.outDir(), { recursive: true }); shell.openPath(downloader.outDir()); }
  });

  // Импорт из других браузеров
  ipcMain.handle('import:detect', () => importer.detect());
  ipcMain.handle('import:run', async (_e, id, what) => {
    try {
      const src = importer.detect().find((b) => b.id === id);
      if (!src) throw new Error('Браузер не найден');
      const res = await importer.read(src, what);
      const added = mergeImport(res, what);
      return { ok: true, added };
    } catch (err) { return { ok: false, error: err.message }; }
  });

  // Пароли
  ipcMain.handle('pw:list', () => passwords.list());
  ipcMain.handle('pw:reveal', (_e, id) => passwords.reveal(id));
  ipcMain.handle('pw:add', (_e, entry) => { try { return { ok: true, list: passwords.add(entry) }; } catch (e) { return { ok: false, error: e.message }; } });
  ipcMain.handle('pw:remove', (_e, id) => passwords.remove(id));
  ipcMain.handle('pw:import-csv', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Выберите CSV с паролями из другого браузера', properties: ['openFile'],
      filters: [{ name: 'CSV', extensions: ['csv', 'txt'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false, canceled: true };
    try { const res = passwords.importCsv(fs.readFileSync(r.filePaths[0], 'utf8')); return { ok: true, ...res, list: passwords.list() }; }
    catch (err) { return { ok: false, error: err.message }; }
  });
  ipcMain.handle('pw:export-csv', async (e) => {
    const r = await dialog.showSaveDialog(BrowserWindow.fromWebContents(e.sender), {
      title: 'Сохранить пароли в CSV', defaultPath: path.join(app.getPath('documents'), 'nova-passwords.csv'),
      filters: [{ name: 'CSV', extensions: ['csv'] }]
    });
    if (r.canceled || !r.filePath) return { ok: false };
    fs.writeFileSync(r.filePath, passwords.exportCsv(), 'utf8');
    return { ok: true, path: r.filePath };
  });
  ipcMain.handle('pw:fill', (_e, wcId, id) => {
    const target = webContents.fromId(wcId);
    if (!target || target.getType() !== 'webview') return { ok: false };
    const cred = passwords.fill(id, target.getURL());
    if (cred) target.send('autofill:do', cred);
    return { ok: !!cred };
  });

  // Автозаполнение: страница сообщает о форме входа
  ipcMain.on('autofill:page', (e, { hasLogin } = {}) => {
    if (e.sender.getType() !== 'webview' || e.senderFrame !== e.sender.mainFrame) return;
    const url = e.sender.getURL();
    let host = ''; try { host = new URL(url).hostname; } catch {}
    const matches = hasLogin ? passwords.matches(url) : [];
    sendAll('autofill:avail', { wcId: e.sender.id, host, matches });
  });

  // Табло (стартовая страница)
  ipcMain.handle('tab:get', () => ({ dial: data.dial || null, bookmarks: (data.bookmarks || []).slice(0, 16), engine: data.searchEngine || 'google', top: topSites(12), theme: data.theme || 'light' }));
  ipcMain.handle('tab:save-dial', (_e, dial) => { data.dial = normalizeData({dial}).dial; saveData(); return true; });
  ipcMain.on('tab:open', (_e, url) => { if (typeof url === 'string' && /^https?:\/\//i.test(url)) sendAll('open-tab', url); });

  createWindow();
  vpn.restore();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => { updater.close(); for (const item of downloadItems.values()) item.cancel(); flushData(); vpn.killNow(); downloader.killAll(); shield.destroy(); stopWorkers(); });
app.on('window-all-closed', () => {
  app.quit(); // closing the last window exits on Mac as well as Windows
});

module.exports = { vpn, shield, downloader };
