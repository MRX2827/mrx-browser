/**
 * Чтение данных другого браузера в отдельном потоке (чтобы окно Nova не подвисало).
 * Читаются только закладки (JSON) и история посещений (SQLite) — то есть список
 * сайтов. Ни пароли, ни данные автозаполнения (почта, логины) из чужого браузера
 * не читаются: это приём вирусов-воров, а не нормального импорта.
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');

const SQL_JS = require.resolve('sql.js');            // .../dist/sql-wasm.js
const initSqlJs = require(SQL_JS);
const WASM = fs.readFileSync(path.join(path.dirname(SQL_JS), 'sql-wasm.wasm'));

const webkitToMs = (t) => (t ? Math.round(t / 1000 - 11644473600000) : 0);
const ffToMs = (t) => (t ? Math.round(t / 1000) : 0);

function openDb(SQL, file) {
  if (!file || !fs.existsSync(file)) return null;
  try { return new SQL.Database(new Uint8Array(fs.readFileSync(file))); } catch { return null; }
}
function rows(db, sql) {
  try { const r = db.exec(sql); return r.length ? r[0].values : []; } catch { return []; }
}

function parseChromiumBookmarks(file) {
  const out = [];
  if (!file || !fs.existsSync(file)) return out;
  let j;
  try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return out; }
  const walk = (node) => {
    if (!node) return;
    if (node.type === 'url' && node.url) out.push({ title: node.name || node.url, url: node.url });
    if (Array.isArray(node.children)) node.children.forEach(walk);
  };
  const roots = j.roots || {};
  ['bookmark_bar', 'other', 'synced'].forEach((k) => walk(roots[k]));
  return out;
}

function run(job) {
  return initSqlJs({ wasmBinary: WASM }).then((SQL) => {
    const result = { bookmarks: [], history: [] };
    const limit = job.historyLimit || 3000;

    if (job.type === 'chromium') {
      result.bookmarks = parseChromiumBookmarks(job.paths.bookmarks);

      const h = openDb(SQL, job.paths.history);
      if (h) {
        for (const [url, title, vc, t] of rows(h,
          `SELECT url,title,visit_count,last_visit_time FROM urls WHERE url LIKE 'http%' ORDER BY last_visit_time DESC LIMIT ${limit}`)) {
          result.history.push({ url, title: title || url, visits: vc || 0, time: webkitToMs(t) });
        }
        h.close();
      }
    } else if (job.type === 'firefox') {
      const p = openDb(SQL, job.paths.places);
      if (p) {
        for (const [title, url] of rows(p,
          `SELECT b.title,pl.url FROM moz_bookmarks b JOIN moz_places pl ON b.fk=pl.id WHERE b.type=1 AND pl.url LIKE 'http%'`)) {
          result.bookmarks.push({ title: title || url, url });
        }
        for (const [title, url, vc, t] of rows(p,
          `SELECT title,url,visit_count,last_visit_date FROM moz_places WHERE url LIKE 'http%' AND last_visit_date IS NOT NULL ORDER BY last_visit_date DESC LIMIT ${limit}`)) {
          result.history.push({ url, title: title || url, visits: vc || 0, time: ffToMs(t) });
        }
        p.close();
      }
    }
    return result;
  });
}

if (parentPort) {
  run(workerData).then((r) => parentPort.postMessage(r))
    .catch((e) => parentPort.postMessage({ error: e.message }));
}
