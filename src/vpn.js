/**
 * Nova VPN — управление ядром Xray и прокси сессии Chromium.
 * Автовыбор лучшего сервера, слежение за связью и переключение при сбое.
 */
const { app, session, webContents } = require('electron');
const { spawn } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const nodeNet = require('net');
const crypto = require('crypto');
const {
  parseLink, parseSubscriptionText, isSubscriptionUrl, buildXrayConfig,
  extractLinksFromHtml, keyPageLinks, paginationLinks, titleFromHtml
} = require('./vpn-links');
const { probeRobust } = require('./vpn-probe');
const { resourceDir } = require('./paths');
const { configStore } = require('./runtime');

const OS = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] || process.platform;
const BLOCK_PROXY = 'socks5://127.0.0.1:9'; // «в никуда» — для kill switch
const CHECK_URL = 'https://www.gstatic.com/generate_204';

const WATCH_EVERY_MS = 30 * 1000;        // проверка связи
const WATCH_FAILS_TO_SWITCH = 2;         // столько неудач подряд → переключение
const SOURCE_REFRESH_MS = 2 * 60 * 60 * 1000; // обновление источников ключей
const RETRY_NO_SERVERS_MS = 60 * 1000;   // если рабочих нет — пробуем снова
const MAX_KEY_PAGES = 100;               // сколько страниц ключей обходить на сайте (самые свежие)
const MAX_LIST_PAGES = 5;                // страниц списка (по 20 ключей)
const BROWSER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/** Источники серверов, которые Nova добавляет сам при первом запуске на любом компьютере */
const DEFAULT_SOURCES = ['https://vlesska.com/protocol/vless'];

const DEFAULTS = {
  profiles: [], subs: [], activeId: null, enabled: false,
  killSwitch: true, bypassLan: true, auto: true
};

function flagEmoji(cc) {
  if (!cc || cc.length !== 2) return '🌐';
  return String.fromCodePoint(...cc.toUpperCase().split('').map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = nodeNet.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function waitPort(port, timeoutMs, isAlive) {
  const until = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (!isAlive()) return reject(new Error('Ядро Xray остановилось при запуске'));
      const sock = nodeNet.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > until) reject(new Error('Ядро Xray не ответило вовремя'));
        else setTimeout(attempt, 150);
      });
    };
    attempt();
  });
}

async function mapLimit(list, limit, fn) {
  const out = new Array(list.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (i < list.length) { const idx = i++; out[idx] = await fn(list[idx], idx); }
  });
  await Promise.all(workers);
  return out;
}

class Vpn extends EventEmitter {
  constructor({ load, save }) {
    super();
    this.store = configStore(DEFAULTS, load, save);
    const config=this.store.get();
    config.profiles=config.profiles.filter(p=>p && typeof p.id==='string' && typeof p.link==='string');
    config.subs=config.subs.filter(s=>s && typeof s.id==='string' && typeof s.url==='string');
    this._save = (cfg) => this.store.save(cfg);
    this.requests = new Set();
    this.probeAbort = new AbortController();
    this.destroyed = false;
    this.proc = null;
    this.stopping = false;
    this.log = [];
    this.state = { status: 'off' };
    this.pings = {};          // id → { ms | null, at }
    this.checking = false;    // идёт проверка всех серверов
    this.switching = null;    // промис текущего автопереключения
    this.watchTimer = null;
    this.watchFails = 0;
    this.retryTimer = null;
    this.refreshTimer = null;
    // можно переопределить (тесты)
    this.probeTarget = undefined;
    this.checkUrl = CHECK_URL;
    this.watchEveryMs = WATCH_EVERY_MS;
  }

  get cfg() { return structuredClone(this.store.get()); }
  saveCfg(patch) { this._save({ ...this.cfg, ...patch }); }

  isOn() { return this.state.status === 'on'; }

  publicView() {
    const c = this.cfg;
    return {
      state: this.state,
      activeId: c.activeId,
      killSwitch: c.killSwitch,
      bypassLan: c.bypassLan,
      auto: c.auto,
      autoConnect: c.enabled,
      checking: this.checking,
      subs: c.subs.map((s) => ({ id: s.id, url: s.url, kind: s.kind, updated: s.updated, count: c.profiles.filter((p) => p.subId === s.id).length })),
      profiles: c.profiles.map(({ id, name, protocol, host, subId }) => ({ id, name, protocol, host, subId, ping: this.pings[id] })),
      coreAvailable: fs.existsSync(this.xrayPath())
    };
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emitView();
  }
  emitView() { this.emit('state', this.publicView()); }

  xrayPath() {
    const exe = process.platform === 'win32' ? 'xray.exe' : 'xray';
    const dir = resourceDir('xray', path.join(__dirname, '..', 'bin', `xray-${OS}-${process.arch}`));
    return path.join(dir, exe);
  }

  /* ---------- Профили и источники ---------- */

  makeProfile(link, subId, title) {
    const p = parseLink(link);
    const host = p.outbound.settings?.vnext?.[0]?.address || p.outbound.settings?.servers?.[0]?.address || '';
    // безликие имена («Ключ», «host:port») заменяем названием со страницы сайта
    const generic = !p.name || /^(ключ|key|vless|vmess|trojan)$/i.test(p.name.trim()) || p.name.includes(host);
    const name = title && generic ? title : p.name;
    return { id: crypto.randomUUID(), name, protocol: p.protocol, host, link: link.trim(), subId: subId || null };
  }

  /** Сессия для загрузки источников: через VPN, если он работает, иначе напрямую */
  fetchSession() {
    return this.cfg.enabled ? session.defaultSession : session.fromPartition('nova-direct');
  }

  async request(ses,url,options={},read=async response=>response) {
    if(this.destroyed)throw new Error('Браузер закрыт');
    const controller=new AbortController();this.requests.add(controller);
    try { return await read(await ses.fetch(url,{...options,signal:AbortSignal.any([controller.signal,options.signal || AbortSignal.timeout(20000)])})); }
    finally { this.requests.delete(controller); }
  }
  async fetchText(url) {
    return this.request(this.fetchSession(),url,{headers:{'User-Agent':BROWSER_UA,'Accept-Language':'ru,en;q=0.8'},cache:'no-store'},async res=>{
      if(!res.ok)throw new Error(`${new URL(url).host} ответил ${res.status}`);
      const text=await res.text();if(text.length>16*1024*1024)throw new Error('Ответ слишком большой');return text;
    });
  }

  async addFromText(text) {
    const items = String(text || '').split(/\s+/).map((s) => s.trim()).filter(Boolean);
    const cfg = this.cfg;
    const added = [];
    const errors = [];
    for (const item of items) {
      try {
        if (isSubscriptionUrl(item)) {
          if (cfg.subs.some((s) => s.url === item)) { errors.push('этот источник уже добавлен'); continue; }
          const sub = { id: crypto.randomUUID(), url: item, updated: null };
          const list = await this.fetchSub(sub, cfg.profiles);
          cfg.subs.push(sub);
          cfg.profiles.push(...list);
          added.push(...list);
        } else {
          const prof = this.makeProfile(item);
          if (cfg.profiles.some((p) => p.link === prof.link)) continue;
          cfg.profiles.push(prof);
          added.push(prof);
        }
      } catch (e) {
        errors.push(`${item.slice(0, 40)}${item.length > 40 ? '…' : ''}: ${e.message}`);
      }
    }
    if (!cfg.activeId && added[0]) cfg.activeId = added[0].id;
    this._save(cfg);
    this.emitView();
    this.scheduleRefresh();
    // Adding a list does not start dozens of tunnels; probing is on demand.
    return { added: added.length, errors };
  }

  /**
   * Источник ключей: подписка (base64 / список) или обычная веб-страница.
   * Со страницы берём ключи прямо из HTML, а если их там нет — обходим страницы
   * отдельных ключей (ссылки вида /keys/123 на том же сайте).
   */
  async fetchSub(sub, existing = []) {
    const text = await this.fetchText(sub.url);
    let links = parseSubscriptionText(text);
    const titles = new Map();
    sub.kind = 'subscription';
    if (!links.length && /<html|<a\s/i.test(text)) {
      sub.kind = 'page';
      links = extractLinksFromHtml(text);
      if (!links.length) {
        // список ключей: первая страница + следующие (?page=2, 3)
        let pages = keyPageLinks(text, sub.url, MAX_KEY_PAGES);
        for (const lp of paginationLinks(text, sub.url, MAX_LIST_PAGES)) {
          if (pages.length >= MAX_KEY_PAGES) break;
          try {
            for (const k of keyPageLinks(await this.fetchText(lp), sub.url, MAX_KEY_PAGES)) {
              if (!pages.includes(k) && pages.length < MAX_KEY_PAGES) pages.push(k);
            }
          } catch {}
        }
        if (!pages.length) throw new Error('на странице не найдено ни ключей, ни ссылок на них');
        const found = await mapLimit(pages, 4, async (u) => {
          try {
            const html = await this.fetchText(u);
            const keys = extractLinksFromHtml(html);
            const title = titleFromHtml(html);
            if (title) keys.forEach((k) => titles.set(k, title));
            return keys;
          } catch { return []; }
        });
        links = [...new Set(found.flat())];
      }
    }
    const list = [];
    const seen = new Set(existing.filter((p) => p.subId !== sub.id).map((p) => p.link));
    for (const l of links) {
      if (seen.has(l)) continue;
      seen.add(l);
      try { list.push(this.makeProfile(l, sub.id, titles.get(l))); } catch {}
    }
    if (!list.length) throw new Error('не найдено поддерживаемых ключей');
    sub.updated = Date.now();
    return list;
  }

  async refreshSubs() {
    const cfg = this.cfg;
    const errors = [];
    for (const sub of cfg.subs) {
      try {
        const fresh = await this.fetchSub(sub, cfg.profiles);
        const activeOld = cfg.profiles.find((p) => p.id === cfg.activeId);
        // сохраняем id у ключей, которые остались — чтобы не терять пинг и выбор
        const oldByLink = new Map(cfg.profiles.filter((p) => p.subId === sub.id).map((p) => [p.link, p]));
        for (const p of fresh) { const old = oldByLink.get(p.link); if (old) p.id = old.id; }
        cfg.profiles = cfg.profiles.filter((p) => p.subId !== sub.id).concat(fresh);
        if (activeOld?.subId === sub.id && !fresh.some((p) => p.id === activeOld.id)) {
          cfg.activeId = fresh[0].id;
        }
      } catch (e) { errors.push(e.message); }
    }
    this._save(cfg);
    const ids = new Set(cfg.profiles.map((p) => p.id));
    for (const id of Object.keys(this.pings)) if (!ids.has(id)) delete this.pings[id];
    this.emitView();
    return { errors };
  }

  scheduleRefresh() {
    clearInterval(this.refreshTimer);
    this.refreshTimer = null; // subscriptions refresh only from the explicit UI action
  }

  async backgroundRefresh() {
    await this.refreshSubs().catch(() => {});
    const cfg = this.cfg;
    const active = cfg.profiles.find((p) => p.id === cfg.activeId);
    // сервер, на котором сидим, пропал из источника → переключиться
    if (this.isOn() && cfg.auto && (!active || this.state.profileId !== active.id)) {
      this.failover('Список серверов обновился').catch(() => {});
    } else {
      this.checkAll().catch(() => {});
    }
  }

  remove(id) {
    const cfg = this.cfg;
    cfg.profiles = cfg.profiles.filter((p) => p.id !== id);
    if (cfg.activeId === id) cfg.activeId = cfg.profiles[0]?.id || null;
    delete this.pings[id];
    this._save(cfg);
    this.emitView();
  }

  removeSub(subId) {
    const cfg = this.cfg;
    cfg.subs = cfg.subs.filter((s) => s.id !== subId);
    cfg.profiles = cfg.profiles.filter((p) => p.subId !== subId);
    if (!cfg.profiles.some((p) => p.id === cfg.activeId)) cfg.activeId = cfg.profiles[0]?.id || null;
    this._save(cfg);
    this.scheduleRefresh();
    this.emitView();
  }

  setOptions(opts) {
    const patch = {};
    for (const k of ['killSwitch', 'bypassLan', 'auto']) if (k in opts) patch[k] = !!opts[k];
    this.saveCfg(patch);
    this.emitView();
  }

  /* ---------- Проверка серверов ---------- */

  /** Проверить все (или указанные) серверы через настоящий туннель. Возвращает их по скорости. */
  async checkAll(ids) {
    const bin = this.xrayPath();
    if (!fs.existsSync(bin)) return [];
    if (this.destroyed)throw new Error("Браузер закрыт");
    if (this.checking) return [];
    if (this.probeAbort.signal.aborted) this.probeAbort = new AbortController();
    const cfg = this.cfg;
    const list = cfg.profiles.filter((p) => !ids || ids.includes(p.id));
    const items = [];
    for (const p of list) {
      try { items.push({ id: p.id, outbound: parseLink(p.link).outbound }); }
      catch { this.pings[p.id] = { ms: null, at: Date.now() }; }
    }
    this.checking = true;
    this.emitView();
    try {
      const res = await probeRobust(bin, items, { target: this.probeTarget, workDir: app.getPath('userData'), signal: this.probeAbort.signal });
      const at = Date.now();
      for (const [id, ms] of res) this.pings[id] = { ms, at };
    } finally {
      this.checking = false;
      this.emitView();
    }
    return list
      .filter((p) => this.pings[p.id]?.ms != null)
      .sort((a, b) => this.pings[a.id].ms - this.pings[b.id].ms);
  }

  /** Проверка связи через текущее подключение браузера */
  async verify() {
    try {
      const r = await this.request(session.defaultSession,this.checkUrl, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      return r.status < 400;
    } catch { return false; }
  }

  /** Подключиться к самому быстрому живому серверу (кроме исключённых) */
  async connectBest({ exclude = [], reason } = {}) {
    if(this.destroyed)throw new Error("Браузер закрыт");
    if (this.switching) return this.switching;
    this.saveCfg({ enabled: true });
    if (this.cfg.killSwitch) {
      this.setWebRTC(true);
      await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
    }
    this.switching = (async () => {
      this.setState({ status: 'connecting', error: null, note: reason ? `${reason}. Ищу рабочий сервер…` : 'Проверяю серверы…' });
      let alive = (await this.checkAll()).filter((p) => !exclude.includes(p.id));

      // рабочих нет, а есть источники — обновить список и проверить заново
      if (!alive.length && this.cfg.subs.length) {
        this.setState({ note: 'Рабочих серверов нет, обновляю список ключей…' });
        await this.refreshSubs().catch(() => {});
        alive = (await this.checkAll()).filter((p) => !exclude.includes(p.id));
      }

      for (const p of alive.slice(0, 5)) {
        if(this.destroyed || !this.cfg.enabled)throw new Error("Операция отменена");
        this.setState({ note: `Подключаюсь: ${p.name}` });
        try {
          await this.connect(p.id, { fromAuto: true });
          if (await this.verify()) return p;
          this.pings[p.id] = { ms: null, at: Date.now() };
        } catch {}
      }
      throw new Error('Нет рабочих серверов');
    })();
    try {
      return await this.switching;
    } catch (e) {
      await this.stopCore();
      if(this.destroyed || !this.cfg.enabled)throw e;
      if (this.cfg.killSwitch) await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
      else await this.applyProxy({ mode: 'direct' });
      this.saveCfg({ enabled: true });
      this.setState({
        status: 'error', note: null,
        error: 'Ни один сервер сейчас не отвечает. Повторю через минуту' + (this.cfg.killSwitch ? '; пока интернет в Electron заблокирован (kill switch).' : '.')
      });
      clearTimeout(this.retryTimer);
      this.retryTimer = setTimeout(() => { if (this.cfg.enabled && this.cfg.auto) this.connectBest({ reason: 'Повторная попытка' }).catch(() => {}); }, RETRY_NO_SERVERS_MS);
      throw e;
    } finally {
      this.switching = null;
    }
  }

  /** Текущий сервер перестал работать → на следующий */
  async failover(reason) {
    const dead = this.state.profileId;
    if (dead) this.pings[dead] = { ms: null, at: Date.now() };
    if (this.cfg.killSwitch) await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
    return this.connectBest({ exclude: dead ? [dead] : [], reason });
  }

  /** Сторож: раз в 30 секунд проверяет связь */
  startWatch() {
    this.stopWatch();
    this.watchFails = 0;
    this.watchTimer = setInterval(async () => {
      if (!this.isOn() || this.switching) return;
      if (await this.verify()) { this.watchFails = 0; return; }
      this.watchFails++;
      if (this.watchFails >= WATCH_FAILS_TO_SWITCH && this.cfg.auto) {
        this.watchFails = 0;
        this.failover('Сервер перестал отвечать').catch(() => {});
      }
    }, this.watchEveryMs);
  }
  stopWatch() { clearInterval(this.watchTimer); this.watchTimer = null; }

  /* ---------- Подключение ---------- */

  /** Пользователь выбрал сервер сам: подключаемся и проверяем, что он реально работает */
  async connectManual(id) {
    await this.connect(id);
    if (await this.verify()) return;
    this.pings[id] = { ms: null, at: Date.now() };
    if (this.cfg.auto) {
      await this.failover('Выбранный сервер не отвечает');
      throw new Error('Выбранный сервер не отвечает — переключился на рабочий');
    }
    this.setState({ error: 'Сервер подключён, но не отвечает. Выберите другой или включите автовыбор.' });
    throw new Error('Сервер не отвечает');
  }

  /** Кнопка включения: в авторежиме — лучший сервер, иначе выбранный */
  async turnOn() {
    if (this.cfg.auto) return this.connectBest();
    return this.connect(this.cfg.activeId);
  }

  async connect(profileId, { fromAuto = false } = {}) {
    if(this.destroyed)throw new Error("Браузер закрыт");
    const cfg = this.cfg;
    const prof = cfg.profiles.find((p) => p.id === (profileId || cfg.activeId));
    if (!prof) throw new Error('Сначала добавьте сервер (ключ, подписку или страницу с ключами)');
    if (!fromAuto) clearTimeout(this.retryTimer);
    this.saveCfg({ enabled: true });
    if (cfg.killSwitch) {
      this.setWebRTC(true);
      await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
    }
    await this.stopCore();
    this.setState({ status: 'connecting', profileId: prof.id, error: null, ip: null, country: null, flag: null, ping: null, ...(fromAuto ? {} : { note: null }) });
    this.saveCfg({ activeId: prof.id, enabled: true });

    try {
      if (cfg.killSwitch) {
        this.setWebRTC(true);
        await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
      }
      const parsed = parseLink(prof.link);
      const bin = this.xrayPath();
      let proxyRules;

      if (fs.existsSync(bin)) {
        const port = await freePort();
        const conf = buildXrayConfig(parsed.outbound, { socksPort: port, bypassLan: cfg.bypassLan });
        const confPath = path.join(app.getPath('userData'), 'xray-config.json');
        fs.writeFileSync(confPath, JSON.stringify(conf, null, 2), { mode: 0o600 });

        this.log = [];
        const proc = spawn(bin, ['run', '-c', confPath], { windowsHide: true, cwd: path.dirname(bin) });
        this.proc = proc;
        const onData = (d) => { this.log.push(...String(d).split(/\r?\n/).filter(Boolean)); this.log = this.log.slice(-60); };
        proc.stdout.on('data', onData);
        proc.stderr.on('data', onData);
        proc.on('error', (e) => this.log.push('spawn: ' + e.message));
        proc.on('exit', (code) => this.onCoreExit(proc, code));

        await waitPort(port, 8000, () => this.proc === proc && proc.exitCode === null);
        proxyRules = `socks5://127.0.0.1:${port}`;
      } else if (parsed.direct) {
        proxyRules = parsed.direct;
      } else {
        throw new Error('Ядро Xray не найдено. Выполните «npm run xray» или пересоберите Nova.');
      }

      if(this.destroyed || !this.cfg.enabled)throw new Error('Операция отменена');
      await this.applyProxy({ proxyRules, proxyBypassRules: '<local>' });
      this.proxyRules = proxyRules;
      this.setWebRTC(true);
      this.saveCfg({ enabled: true });
      this.setState({ status: 'on', since: Date.now(), note: null });
      this.startWatch();
      this.check();
    } catch (e) {
      const tail = this.log.filter((l) => /fail|error|invalid|unknown/i.test(l)).slice(-2).join(' · ');
      await this.stopCore();
      if (cfg.killSwitch) await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
      else await this.applyProxy({ mode: 'direct' });
      if (!fromAuto) this.setState({ status: 'error', error: e.message + (tail ? ` (${tail.slice(0, 220)})` : '') });
      throw e;
    }
  }

  async disconnect() {
    this.probeAbort.abort();
    for(const controller of this.requests)controller.abort();
    this.saveCfg({enabled:false});
    this.proxyRules = null;
    clearTimeout(this.retryTimer);
    this.stopWatch();
    await this.stopCore();
    await this.applyProxy({ mode: 'direct' });
    this.setWebRTC(false);
    this.saveCfg({ enabled: false });
    this.setState({ status: 'off', error: null, note: null, ip: null, country: null, flag: null, ping: null });
  }

  async onCoreExit(proc, code) {
    if (this.destroyed || this.proc !== proc) return;
    this.proc = null;
    if (this.stopping || this.state.status !== 'on') return;
    const errLine = this.log.filter((l) => /fail|error|panic/i.test(l)).slice(-1)[0];
    const reason = errLine ? errLine.replace(/^\S+ \S+ /, '').slice(0, 160) : 'ядро Xray остановилось';
    if (this.cfg.auto) {
      this.failover('Соединение оборвалось').catch(() => {});
      return;
    }
    this.stopWatch();
    if (this.cfg.killSwitch) {
      await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
      this.setState({ status: 'error', error: `VPN отключился (${reason}). Трафик заблокирован, чтобы не раскрыть ваш IP.` });
    } else {
      await this.applyProxy({ mode: 'direct' });
      this.setWebRTC(false);
      this.setState({ status: 'error', error: `VPN отключился (${reason}). Сайты открываются напрямую.` });
    }
  }

  stopCore() {
    this.proxyRules = null;
    const proc = this.proc;
    if (!proc) return Promise.resolve();
    this.stopping = true;
    this.proc = null;
    return new Promise((resolve) => {
      let timer;
      const done = () => { clearTimeout(timer); this.stopping = false; resolve(); };
      if (proc.exitCode !== null) return done();
      proc.once('exit', done);
      proc.kill();
      timer=setTimeout(() => { try { proc.kill('SIGKILL'); } catch {} done(); }, 2000);
      timer.unref?.();
    });
  }

  killNow() {
    this.destroyed = true;
    this.probeAbort.abort();
    for (const controller of this.requests) controller.abort();
    this.requests.clear();
    this.stopWatch();
    clearTimeout(this.retryTimer);
    clearInterval(this.refreshTimer);
    try { this.proc?.kill(); } catch {}
  }

  async applyProxy(cfg) {
    const ses = session.defaultSession;
    await ses.setProxy(cfg);
    await ses.closeAllConnections();
  }

  /** WebRTC не должен ходить мимо VPN и раскрывать настоящий IP */
  setWebRTC(on) {
    for (const wc of webContents.getAllWebContents()) {
      if (wc.getType() === 'webview') this.applyWebRTC(wc, on);
    }
  }
  applyWebRTC(wc, on = this.isOn() || (this.cfg.enabled && this.cfg.killSwitch)) {
    try { wc.setWebRTCIPHandlingPolicy(on ? 'disable_non_proxied_udp' : 'default'); } catch {}
  }

  /** IP, страна и задержка через текущее подключение */
  async check() {
    const ses = session.defaultSession;
    const t0 = Date.now();
    try {
      const r = await this.request(ses,CHECK_URL, { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (r.status >= 400) throw new Error();
      this.setState({ ping: Date.now() - t0 });
    } catch {
      this.setState({ ping: null });
    }
    try {
      const r = await this.request(ses,'https://ipwho.is/?fields=ip,country,country_code,success', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      const j = await r.json();
      if (j.success === false) throw new Error();
      this.setState({ ip: j.ip, country: j.country, flag: flagEmoji(j.country_code) });
    } catch {
      try {
        const r = await this.request(ses,'https://api.ipify.org?format=json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        const j = await r.json();
        this.setState({ ip: j.ip, country: null, flag: '🌐' });
      } catch {
        this.setState({ ip: null, country: null, flag: null });
      }
    }
    return this.state;
  }

  /** Перед открытием окна: если VPN был включён — ничего не выпускать напрямую */
  async beforeWindow() {
    const cfg = this.cfg;
    if (cfg.enabled && cfg.activeId && cfg.killSwitch) {
      await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
    }
  }

  /* ---------- Перенос на другой компьютер ---------- */

  /** Все ключи и источники одним текстом (по строке) */
  exportList() {
    const c = this.cfg;
    const lines = ['# Electron VPN — список серверов. Импорт: VPN → «Импорт» или просто вставьте в поле «Добавить».'];
    for (const s of c.subs) lines.push(s.url);
    for (const p of c.profiles) if (!p.subId) lines.push(p.link);
    return lines.join('\n') + '\n';
  }

  async importList(text) {
    const clean = String(text || '').split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n');
    return this.addFromText(clean);
  }

  /** Первый запуск на этом компьютере — сразу добавить встроенные источники серверов */
  async seedDefaults() {
    const cfg = this.cfg;
    if (cfg.seeded) return;
    const missing = DEFAULT_SOURCES.filter((u) => !cfg.subs.some((s) => s.url === u));
    if (missing.length) await this.addFromText(missing.join('\n')).catch(() => {});
    // отметить только при успехе — иначе (нет интернета) попробуем при следующем запуске
    if (this.cfg.subs.length) this.saveCfg({ seeded: true });
  }

  /** При запуске Nova: обновить источники и переподключиться, если VPN был включён */
  async restore() {
    this.scheduleRefresh();
    // No unsolicited scraping of public VPN keys at startup.
    const cfg = this.cfg;
    if (!(cfg.enabled && cfg.activeId)) return;
    try {
      if (cfg.auto) await this.connectBest();
      else await this.connect(cfg.activeId);
    } catch {
      if (cfg.killSwitch) {
        await this.applyProxy({ proxyRules: BLOCK_PROXY, proxyBypassRules: '<-loopback>' });
        this.saveCfg({ enabled: true });
      }
    }
  }
}

module.exports = { Vpn };
