/**
 * Nova Shield — блокировка рекламы и трекеров + защита от опасных сайтов.
 *
 * Реклама: движок Ghostery (@ghostery/adblocker) со списками EasyList, EasyPrivacy,
 *   uBlock filters, RU AdList. Готовый движок встроен в Nova (assets/filters/ads.bin)
 *   и раз в сутки обновляется из интернета.
 * Опасные сайты: список uBlock «Badware risks» (встроен) + URLhaus (вредоносные сайты)
 *   и Phishing Filter (фишинг), которые докачиваются при запуске.
 *
 * Electron разрешает только один обработчик webRequest на сессию,
 * поэтому реклама и защита обрабатываются здесь вместе.
 */
const { app, ipcMain, webContents } = require('electron');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const { configStore, runWorker } = require('./runtime');
const { resourceDir } = require('./paths');
const { ElectronBlocker, FiltersEngine, Request } = require('@ghostery/adblocker-electron');
// Скрипт косметической фильтрации Ghostery (в собранном Nova лежит вне asar)
// (ищем относительно adblocker-electron: в сборке модуль лежит внутри его node_modules)
const PRELOAD_PATH = require.resolve('@ghostery/adblocker-electron-preload', {
  paths: [path.dirname(require.resolve('@ghostery/adblocker-electron'))]
}).replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');

const DAY = 24 * 60 * 60 * 1000;
const RAW = 'https://raw.githubusercontent.com';

/** Списки рекламы (те же, что при сборке — scripts/fetch-filters.js) */
const AD_LISTS = [
  `${RAW}/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/thirdparties/easylist/easyprivacy.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/filters/filters.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/filters/quick-fixes.txt`,
  `${RAW}/dimisa-RUAdList/RUAdListCDN/main/lists/ruadlist.ubo.min.txt`
];
const AD_RESOURCES = `${RAW}/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/resources.json`;
const BADWARE_LIST = `${RAW}/uBlockOrigin/uAssets/master/filters/badware.txt`;

/** Списки опасных доменов (по одному домену в строке); у каждого несколько зеркал */
const DANGER_HOST_LISTS = [
  {
    name: 'URLhaus',
    reason: 'Сайт распространяет вирусы или вредоносные программы',
    urls: [
      'https://malware-filter.gitlab.io/malware-filter/urlhaus-filter-domains-online.txt',
      'https://curbengh.github.io/malware-filter/urlhaus-filter-domains-online.txt',
      'https://malware-filter.pages.dev/urlhaus-filter-domains-online.txt'
    ]
  },
  {
    name: 'Phishing',
    reason: 'Фишинговый сайт: может украсть пароли или данные карты',
    urls: [
      'https://malware-filter.gitlab.io/malware-filter/phishing-filter-domains.txt',
      'https://curbengh.github.io/phishing-filter/phishing-filter-domains.txt',
      'https://phishing-filter.pages.dev/phishing-filter-domains.txt'
    ]
  }
];

const DEFAULTS = { adblock: true, protect: true, adsAllowed: [], updated: null };

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; }
}

/** Скомпилировать списки в движок в отдельном потоке, чтобы окно не подвисало */
function compileInWorker(job, options) {
  const file = path.join(__dirname, 'shield-worker.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return runWorker(file, job, options);
}

class Shield extends EventEmitter {
  constructor({ load, save, fetchText }) {
    super();
    this.store = configStore(DEFAULTS, load, save);
    this._save = (cfg) => this.store.save(cfg);
    this.abort = new AbortController();
    this.fetchText = fetchText;          // загрузка через сессию Nova (идёт через VPN, если он включён)
    this.ads = null;                     // ElectronBlocker
    this.badware = null;                 // FiltersEngine (документные фильтры uBlock Badware)
    this.dangerHosts = new Map();        // домен → причина
    this.allowedDanger = new Set();      // «всё равно перейти» — до перезапуска Nova
    this.stats = new Map();              // webContentsId → заблокировано на странице
    this.total = 0;
    this.statTimer = null;
  }

  get cfg() { return this.store.get(); }
  saveCfg(patch) { this._save({ ...this.cfg, ...patch }); }

  dir() { return path.join(app.getPath('userData'), 'filters'); }
  bundledDir() {
    return resourceDir('filters', path.join(__dirname, '..', 'assets', 'filters'));
  }

  /** Самая свежая копия файла: скачанная (в папке данных) или встроенная в Nova */
  pickFile(name) {
    const own = path.join(this.dir(), name);
    const bundled = path.join(this.bundledDir(), name);
    const t = (p) => { try { return fs.statSync(p).mtimeMs; } catch { return -1; } };
    return t(own) >= t(bundled) && t(own) > 0 ? own : (t(bundled) > 0 ? bundled : null);
  }

  loadEngines() {
    const adsFile = this.pickFile('ads.bin');
    if (adsFile) {
      try { this.ads = ElectronBlocker.deserialize(new Uint8Array(fs.readFileSync(adsFile))); }
      catch (e) { console.error('Nova Shield: ads.bin', e.message); }
    }
    const badFile = this.pickFile('badware.bin');
    if (badFile) {
      try { this.badware = FiltersEngine.deserialize(new Uint8Array(fs.readFileSync(badFile))); }
      catch (e) { console.error('Nova Shield: badware.bin', e.message); }
    }
    const hostsFile = this.pickFile('danger-hosts.json');
    if (hostsFile) {
      try {
        const lists = JSON.parse(fs.readFileSync(hostsFile, 'utf8'));
        this.dangerHosts = new Map();
        for (const l of lists) for (const h of l.hosts) this.dangerHosts.set(h, l.reason);
      } catch (e) { console.error('Nova Shield: danger-hosts', e.message); }
    }
  }

  init(ses) {
    this.ses = ses;
    this.loadEngines();

    // Косметическая фильтрация (скрытие рекламных блоков) и скриптлеты uBlock
    ses.registerPreloadScript({ type: 'frame', filePath: PRELOAD_PATH });
    ipcMain.handle('@ghostery/adblocker/inject-cosmetic-filters', (event, url, msg) => {
      if (!this.ads || !this.adsActiveFor(event.sender, url)) return;
      return this.ads.onInjectCosmeticFilters(event, url, msg);
    });
    ipcMain.handle('@ghostery/adblocker/is-mutation-observer-enabled', () => true);

    ses.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => {
      try { this.onBeforeRequest(d, cb); } catch (e) { cb({}); }
    });
    ses.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, (d, cb) => {
      if (this.ads && this.adsActiveFor(d.webContents, d.url) && d.webContents?.getType() === 'webview') {
        try { return this.ads.onHeadersReceived(d, cb); } catch {}
      }
      cb({});
    });

    // Bundled/cached lists work immediately. Updates are explicit user actions.
    // There is no periodic network task while the browser is idle.
  }

  /** Реклама блокируется на этой странице? */
  adsActiveFor(wc, url) {
    if (!this.cfg.adblock) return false;
    if (wc && wc.getType && wc.getType() !== 'webview') return false;
    const top = (wc && wc.getURL && wc.getURL()) || url;
    return !this.cfg.adsAllowed.includes(hostOf(top));
  }

  /** Причина, по которой адрес опасен, или null */
  dangerReason(url, type) {
    const host = hostOf(url);
    if (!host || this.allowedDanger.has(host)) return null;
    // домен и все родительские (evil.example.com → example.com)
    const parts = host.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
      const r = this.dangerHosts.get(parts.slice(i).join('.'));
      if (r) return r;
    }
    if (this.badware) {
      const req = Request.fromRawDetails({ url, type: type || 'main_frame', sourceUrl: url });
      const { match } = this.badware.match(req);
      if (match) return 'Мошеннический или опасный сайт (список uBlock «Badware risks»)';
    }
    return null;
  }

  onBeforeRequest(d, cb) {
    const wc = d.webContents;
    // Фильтруем только сами сайты; служебные запросы Nova (VPN, обновления) не трогаем
    if (!wc || wc.getType() !== 'webview' || !/^(https?|wss?):/i.test(d.url)) return cb({});
    const cfg = this.cfg;
    const isMain = d.resourceType === 'mainFrame';
    const isFrame = isMain || d.resourceType === 'subFrame';

    if (isMain) this.resetStats(wc.id);

    if (cfg.protect && isFrame) {
      const reason = this.dangerReason(d.url, isMain ? 'main_frame' : 'sub_frame');
      if (reason) {
        if (isMain) this.emit('danger', { webContentsId: wc.id, url: d.url, reason });
        return cb({ cancel: true });
      }
    }
    if (isMain || !this.ads || !this.adsActiveFor(wc, d.url)) return cb({});

    const req = Request.fromRawDetails({
      requestId: `${d.id}`,
      sourceUrl: d.referrer || wc.getURL(),
      tabId: wc.id,
      type: d.resourceType || 'other',
      url: d.url
    });
    if (req.type === 'other') req.guessTypeOfRequest();
    const { redirect, match } = this.ads.match(req);
    if (redirect || match) {
      this.count(wc.id);
      return cb(redirect ? { redirectURL: redirect.dataUrl } : { cancel: true });
    }
    cb({});
  }

  /* ---------- Счётчик ---------- */
  resetStats(id) { this.stats.set(id, 0); this.pushStats(); }
  count(id) {
    this.stats.set(id, (this.stats.get(id) || 0) + 1);
    this.total++;
    this.pushStats();
  }
  pushStats() {
    if (this.statTimer) return;
    this.statTimer = setTimeout(() => {
      this.statTimer = null;
      this.emit('stats', { perTab: Object.fromEntries(this.stats), total: this.total });
    }, 400);
  }

  /* ---------- Настройки ---------- */
  view() {
    const c = this.cfg;
    return {
      adblock: c.adblock, protect: c.protect, adsAllowed: c.adsAllowed, updated: c.updated,
      adsReady: !!this.ads, dangerCount: this.dangerHosts.size + (this.badware ? 1 : 0),
      total: this.total, updating: !!this.updating
    };
  }
  setOptions(o) {
    const patch = {};
    if ('adblock' in o) patch.adblock = !!o.adblock;
    if ('protect' in o) patch.protect = !!o.protect;
    this.saveCfg(patch);
    this.emit('view', this.view());
  }
  toggleSite(host, allowAds) {
    const list = new Set(this.cfg.adsAllowed);
    allowAds ? list.add(host) : list.delete(host);
    this.saveCfg({ adsAllowed: [...list] });
    this.emit('view', this.view());
  }
  allowDanger(url) { const h = hostOf(url); if (h) this.allowedDanger.add(h); }

  destroy() {
    this.abort.abort();
    clearTimeout(this.statTimer);
    this.statTimer = null;
    this.stats.clear();
    this.removeAllListeners();
  }

  /* ---------- Обновление списков ---------- */
  async update({ force = false } = {}) {
    if (this.updating) return this.updating;
    if (!force && this.cfg.updated && Date.now() - this.cfg.updated < DAY) {
      // реклама свежая; списки опасных доменов всё равно подкачиваем при запуске, если их нет
      if (this.dangerHosts.size) return;
    }
    this.updating = (async () => {
      this.emit('view', this.view());
      fs.mkdirSync(this.dir(), { recursive: true });
      const errors = [];

      // 1) опасные домены
      const lists = [];
      for (const l of DANGER_HOST_LISTS) {
        let text = null;
        for (const u of l.urls) { try { text = await this.fetchText(u); break; } catch {} }
        if (!text) { errors.push(l.name); continue; }
        const hosts = text.split(/\r?\n/).map((s) => s.trim().toLowerCase())
          .filter((s) => s && !s.startsWith('#') && !s.startsWith('!') && !s.includes('/') && s.includes('.'));
        lists.push({ name: l.name, reason: l.reason, hosts });
      }
      if (lists.length) {
        fs.writeFileSync(path.join(this.dir(), 'danger-hosts.json'), JSON.stringify(lists));
      }

      // 2) реклама и badware — скачать и собрать в отдельном потоке
      if (force || !this.cfg.updated || Date.now() - this.cfg.updated >= DAY) {
        try {
          const texts = await Promise.all(AD_LISTS.map((u) => this.fetchText(u)));
          const resources = await this.fetchText(AD_RESOURCES).catch(() => null);
          const badware = await this.fetchText(BADWARE_LIST).catch(() => null);
          await compileInWorker({ adText: texts.join('\n'), resources, badware, outDir: this.dir() }, { signal: this.abort.signal });
          this.saveCfg({ updated: Date.now() });
        } catch (e) { errors.push('реклама: ' + e.message); }
      }

      this.loadEngines();
      return { errors };
    })();
    try { return await this.updating; }
    finally { this.updating = null; this.emit('view', this.view()); }
  }
}

module.exports = { Shield, hostOf, compileInWorker, PRELOAD_PATH };
