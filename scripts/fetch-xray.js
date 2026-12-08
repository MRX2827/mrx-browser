#!/usr/bin/env node
/**
 * Скачивает ядро Xray (github.com/XTLS/Xray-core) для встроенного VPN Nova.
 *
 *   node scripts/fetch-xray.js                 — для текущей системы
 *   node scripts/fetch-xray.js win-x64 mac-arm64 …
 *   node scripts/fetch-xray.js --all
 *   XRAY_VERSION=v26.11.9 node scripts/fetch-xray.js --force
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const VERSION = process.env.XRAY_VERSION || 'v26.11.9';
const ASSETS = {
  'win-x64': 'Xray-windows-64.zip',
  'win-arm64': 'Xray-windows-arm64-v8a.zip',
  'mac-x64': 'Xray-macos-64.zip',
  'mac-arm64': 'Xray-macos-arm64-v8a.zip',
  'linux-x64': 'Xray-linux-64.zip',
  'linux-arm64': 'Xray-linux-arm64-v8a.zip'
};
const KEEP = ['xray', 'xray.exe', 'geoip.dat', 'geosite.dat', 'LICENSE'];

const args = process.argv.slice(2);
const force = args.includes('--force');
let targets = args.filter((a) => !a.startsWith('--'));
if (args.includes('--all')) targets = Object.keys(ASSETS);
if (!targets.length) {
  const plat = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform];
  targets = [`${plat}-${process.arch}`];
}

async function download(url, dest) {
  try {
    const res = await fetch(url, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  } catch (e) {
    // запасной путь — curl (учитывает системный прокси); есть в Windows 10+, macOS, Linux
    console.log(`  fetch не удался (${e.message}), пробую curl…`);
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', dest, url], { stdio: 'inherit' });
  }
}

(async () => {
  const AdmZip = require('adm-zip');
  for (const t of targets) {
    const asset = ASSETS[t];
    if (!asset) { console.error(`✖ Неизвестная платформа «${t}». Доступно: ${Object.keys(ASSETS).join(', ')}`); process.exit(1); }
    const dir = path.join(__dirname, '..', 'bin', `xray-${t}`);
    const exe = path.join(dir, t.startsWith('win') ? 'xray.exe' : 'xray');
    if (fs.existsSync(exe) && !force) { console.log(`✦ Xray для ${t} уже есть`); continue; }

    const url = `https://github.com/XTLS/Xray-core/releases/download/${VERSION}/${asset}`;
    console.log(`✦ Скачиваю Xray ${VERSION} для ${t}…`);
    const tmp = path.join(os.tmpdir(), `nova-${t}-${Date.now()}.zip`);
    await download(url, tmp);

    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const zip = new AdmZip(tmp);
    for (const entry of zip.getEntries()) {
      if (KEEP.includes(entry.entryName)) zip.extractEntryTo(entry, dir, false, true);
    }
    fs.rmSync(tmp, { force: true });
    if (!fs.existsSync(exe)) { console.error(`✖ В архиве ${asset} нет исполняемого файла xray`); process.exit(1); }
    fs.chmodSync(exe, 0o755);
    console.log(`  ✔ ${path.relative(process.cwd(), dir)}`);
  }
})().catch((e) => { console.error('✖ Не удалось скачать Xray:', e.message); process.exit(1); });
