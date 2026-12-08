/**
 * Nova — импорт данных из других браузеров.
 * Берётся только то, что лежит в профиле в открытом виде:
 *   • закладки (сайты), • история, • адреса эл. почты для автозаполнения.
 * Пароли сюда НЕ входят — они импортируются отдельно из CSV (см. passwords.js),
 * потому что современные браузеры хранят их в зашифрованном виде и читать чужое
 * хранилище паролей — это приём вирусов-воров, а не нормального импорта.
 */
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { runWorker: runWorkerJob } = require('./runtime');

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const ROAMING = process.env.APPDATA || path.join(HOME, 'AppData', 'Roaming');

/** Корни профилей Chromium-браузеров по системам */
function chromiumRoots(winRel, macRel, linuxRel) {
  if (process.platform === 'win32') return [path.join(LOCAL, ...winRel), path.join(ROAMING, ...winRel)];
  if (process.platform === 'darwin') return [path.join(HOME, 'Library', 'Application Support', ...macRel)];
  return [path.join(HOME, '.config', ...linuxRel)];
}

const CHROMIUM = [
  { id: 'chrome', name: 'Google Chrome', roots: chromiumRoots(['Google', 'Chrome', 'User Data'], ['Google', 'Chrome'], ['google-chrome']) },
  { id: 'edge', name: 'Microsoft Edge', roots: chromiumRoots(['Microsoft', 'Edge', 'User Data'], ['Microsoft Edge'], ['microsoft-edge']) },
  { id: 'brave', name: 'Brave', roots: chromiumRoots(['BraveSoftware', 'Brave-Browser', 'User Data'], ['BraveSoftware', 'Brave-Browser'], ['BraveSoftware', 'Brave-Browser']) },
  { id: 'yandex', name: 'Яндекс Браузер', roots: chromiumRoots(['Yandex', 'YandexBrowser', 'User Data'], ['Yandex', 'YandexBrowser'], ['yandex-browser']) },
  { id: 'vivaldi', name: 'Vivaldi', roots: chromiumRoots(['Vivaldi', 'User Data'], ['Vivaldi'], ['vivaldi']) },
  { id: 'opera', name: 'Opera', roots: [process.platform === 'win32' ? path.join(ROAMING, 'Opera Software', 'Opera Stable') : process.platform === 'darwin' ? path.join(HOME, 'Library', 'Application Support', 'com.operasoftware.Opera') : path.join(HOME, '.config', 'opera')] },
  { id: 'operagx', name: 'Opera GX', roots: [process.platform === 'win32' ? path.join(ROAMING, 'Opera Software', 'Opera GX Stable') : path.join(HOME, 'Library', 'Application Support', 'com.operasoftware.OperaGX')] }
];

function firefoxProfilesDir() {
  if (process.platform === 'win32') return path.join(ROAMING, 'Mozilla', 'Firefox', 'Profiles');
  if (process.platform === 'darwin') return path.join(HOME, 'Library', 'Application Support', 'Firefox', 'Profiles');
  return path.join(HOME, '.mozilla', 'firefox');
}

function exists(p) { try { return fs.existsSync(p); } catch { return false; } }

/** Профили внутри одного Chromium-браузера (Default, Profile 1, …) */
function chromiumProfiles(root) {
  const out = [];
  if (!exists(root)) return out;
  // сам root может быть профилем (Opera) или содержать подпрофили
  const candidates = ['', 'Default', 'Profile 1', 'Profile 2', 'Profile 3'];
  let names = candidates;
  try {
    names = ['', ...fs.readdirSync(root).filter((n) => n === 'Default' || /^Profile \d+$/.test(n))];
  } catch {}
  for (const n of [...new Set(names)]) {
    const dir = n ? path.join(root, n) : root;
    if (exists(path.join(dir, 'Bookmarks')) || exists(path.join(dir, 'History'))) {
      out.push({ dir, label: n || 'Профиль' });
    }
  }
  return out;
}

/** Список браузеров, из которых есть что импортировать */
function detect() {
  const found = [];
  for (const b of CHROMIUM) {
    for (const root of b.roots) {
      const profs = chromiumProfiles(root);
      for (const p of profs) {
        found.push({
          id: `${b.id}:${p.dir}`, browser: b.name, profile: p.label, type: 'chromium', dir: p.dir,
          has: {
            bookmarks: exists(path.join(p.dir, 'Bookmarks')),
            history: exists(path.join(p.dir, 'History'))
          }
        });
      }
      if (profs.length) break; // один рабочий root на браузер
    }
  }
  // Firefox
  const fxDir = firefoxProfilesDir();
  if (exists(fxDir)) {
    try {
      for (const n of fs.readdirSync(fxDir)) {
        const dir = path.join(fxDir, n);
        if (exists(path.join(dir, 'places.sqlite'))) {
          found.push({
            id: `firefox:${dir}`, browser: 'Mozilla Firefox', profile: n.replace(/^[^.]*\./, ''), type: 'firefox', dir,
            has: { bookmarks: true, history: true }
          });
        }
      }
    } catch {}
  }
  return found;
}

/** Скопировать файл БД во временную папку (оригинал может быть занят открытым браузером) */
function stage(src, tmpDir, name) {
  if (!exists(src)) return null;
  const dst = path.join(tmpDir, name);
  try {
    fs.copyFileSync(src, dst);
    // SQLite может держать свежие данные в -wal; скопируем рядом, если есть
    for (const ext of ['-wal', '-shm']) if (exists(src + ext)) try { fs.copyFileSync(src + ext, dst + ext); } catch {}
    return dst;
  } catch { return null; }
}

/** Прочитать выбранные данные из профиля. what = {bookmarks, history} */
function read(source, what) {
  const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'nova-import-'));
  const paths = {};
  try {
    if (source.type === 'chromium') {
      if (what.bookmarks) paths.bookmarks = stage(path.join(source.dir, 'Bookmarks'), tmp, 'Bookmarks');
      if (what.history) paths.history = stage(path.join(source.dir, 'History'), tmp, 'History');
    } else {
      if (what.bookmarks || what.history) paths.places = stage(path.join(source.dir, 'places.sqlite'), tmp, 'places.sqlite');
    }
    return runWorker({ type: source.type, paths, historyLimit: 3000 }).finally(() => {
      fs.rm(tmp, { recursive: true, force: true }, () => {});
    });
  } catch (e) {
    fs.rm(tmp, { recursive: true, force: true }, () => {});
    return Promise.reject(e);
  }
}

function runWorker(job) {
  const file = path.join(__dirname, 'import-worker.js').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return runWorkerJob(file, job, { timeoutMs: 30000 });
}

module.exports = { detect, read };
