/**
 * Nova — менеджер паролей.
 * Пароли приходят из CSV, экспортированного пользователем из своего браузера
 * (Chrome/Edge/Firefox → «Экспорт паролей», с подтверждением паролем Windows).
 * Хранятся зашифрованными через Electron safeStorage (на Windows это DPAPI,
 * привязанное к учётной записи, на macOS — Keychain). В файле — только шифротекст.
 */
const { app, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {writeJsonAtomic}=require('./runtime');

function hostOf(url) {
  try { return new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url).hostname.toLowerCase(); }
  catch { return String(url || '').toLowerCase(); }
}
// Credentials belong to an exact origin. Never infer registrable domains by
// splitting on dots (co.uk, github.io and other shared suffixes are not sites).
function originOf(url) {
  try {
    const u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url);
    return /^https?:$/.test(u.protocol) ? u.origin : '';
  } catch { return ''; }
}

/** Минимальный разбор CSV с кавычками, запятыми и переводами строк внутри полей */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      if (field !== '' || row.length) { row.push(field); rows.push(row); row = []; field = ''; }
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const COLS = {
  url: ['url', 'login_uri', 'website', 'hostname', 'web site', 'login url'],
  username: ['username', 'login_username', 'login', 'user', 'email', 'nickname'],
  password: ['password', 'login_password', 'pass']
};

class Passwords {
  constructor({ file }) {
    this.file = file;
    this.data = this.load();
    this.migrateLegacy();
  }

  available() {
    try {
      return safeStorage.isEncryptionAvailable() &&
        (!safeStorage.getSelectedStorageBackend || safeStorage.getSelectedStorageBackend() !== 'basic_text');
    } catch { return false; }
  }

  // Upgrade legacy Base64 records only when secure storage is available.
  // If it is unavailable, preserve the old file and refuse to use its secrets.
  migrateLegacy() {
    if (!this.data.items.some((i) => i.plain) || !this.available()) return;
    const items = this.data.items.map((i) => i.plain
      ? { ...i, ...this._enc(Buffer.from(i.enc, 'base64').toString('utf8')) }
      : i);
    const previous = this.data.items;
    this.data.items = items;
    try { this.save(); } catch (e) { this.data.items = previous; throw e; }
  }

  load() {
    try { const value=JSON.parse(fs.readFileSync(this.file,'utf8'));return {items:Array.isArray(value?.items)?value.items.filter(i=>i && typeof i.id==='string' && typeof i.enc==='string'):[]}; }
    catch { return { items: [] }; }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeJsonAtomic(this.file,this.data);
  }

  _enc(pw) {
    if (!this.available()) throw new Error('Системное шифрование недоступно. Сохранение паролей отключено.');
    return { enc: safeStorage.encryptString(String(pw)).toString('base64'), plain: false };
  }
  _dec(item) {
    try {
      const buf = Buffer.from(item.enc, 'base64');
      if (item.plain || !this.available()) return '';
      return safeStorage.decryptString(buf);
    } catch { return ''; }
  }

  _put(url, username, password) {
    const host = hostOf(url);
    const origin = originOf(url);
    if (!origin) throw new Error('Укажите корректный HTTP(S)-адрес сайта');
    const existing = this.data.items.find((i) => originOf(i.url) === origin && i.username === username);
    const { enc, plain } = this._enc(password);
    if (existing) { existing.enc = enc; existing.plain = plain; existing.url = url || existing.url; return false; }
    this.data.items.push({ id: crypto.randomUUID(), url: url || host, host, username: username || '', enc, plain });
    return true;
  }

  importCsv(text) {
    if (!this.available()) throw new Error('Системное шифрование недоступно. Импорт паролей отключён.');
    const rows = parseCsv(text).filter((r) => r.some((c) => c && c.trim()));
    if (rows.length < 2) throw new Error('В файле нет паролей или это не CSV. Экспортируйте пароли из браузера в формате CSV.');
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const idx = (keys) => header.findIndex((h) => keys.includes(h));
    const iu = idx(COLS.url), iU = idx(COLS.username), iP = idx(COLS.password);
    if (iP === -1 || iU === -1) throw new Error('Не найдены столбцы с логином и паролем. Нужен CSV-экспорт паролей из браузера.');
    const previous=this.data;this.data=structuredClone(previous);
    try {
    let added = 0, updated = 0;
    for (const r of rows.slice(1)) {
      const pw = r[iP] || '';
      const user = r[iU] || '';
      const url = (iu !== -1 ? r[iu] : '') || '';
      if (!pw && !user) continue;
      this._put(url, user, pw) ? added++ : updated++;
    }
    this.save();
    return { added, updated, total: this.data.items.length, encrypted: this.available() };
    }catch(error){this.data=previous;throw error;}
  }

  add({ url, username, password }) {
    if (!password && !username) throw new Error('Укажите логин и пароль');
    const previous=this.data;this.data=structuredClone(previous);
    try{this._put(url || '', username || '', password || '');this.save();}
    catch(error){this.data=previous;throw error;}
    return this.list();
  }
  remove(id) { this.data.items = this.data.items.filter((i) => i.id !== id); this.save(); return this.list(); }

  list() {
    return {
      available: this.available(),
      items: this.data.items
        .map(({ id, url, host, username }) => ({ id, url, host, username }))
        .sort((a, b) => a.host.localeCompare(b.host))
    };
  }
  reveal(id) { const it = this.data.items.find((i) => i.id === id); return it ? this._dec(it) : ''; }

  /** Only credentials saved for this exact scheme, hostname and port. */
  matches(url) {
    const origin = originOf(url);
    if (!origin || !this.available()) return [];
    return this.data.items
      .filter((i) => !i.plain && originOf(i.url) === origin)
      .map((i) => ({ id: i.id, username: i.username, host: hostOf(i.url), exact: true }));
  }
  fill(id, targetUrl) {
    const it = this.data.items.find((i) => i.id === id);
    if (!it || it.plain || !this.available() || !targetUrl || originOf(it.url) !== originOf(targetUrl)) return null;
    return { username: it.username, password: this._dec(it), origin: originOf(it.url) };
  }

  exportCsv() {
    if (!this.available()) throw new Error('Системное шифрование недоступно. Экспорт отключён.');
    const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
    const lines = ['name,url,username,password,note'];
    for (const it of this.data.items) lines.push([esc(it.host), esc(it.url), esc(it.username), esc(this._dec(it)), '""'].join(','));
    return lines.join('\n') + '\n';
  }
}

module.exports = { Passwords, hostOf, originOf };
