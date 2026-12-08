#!/usr/bin/env node
/**
 * Скачивает yt-dlp (github.com/yt-dlp/yt-dlp) для скачивания видео в Nova.
 *   node scripts/fetch-ytdlp.js                 — для текущей системы
 *   node scripts/fetch-ytdlp.js win-x64 mac-arm64 …   [--force]
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const VERSION = process.env.YTDLP_VERSION || 'latest';
const ASSETS = {
  'win-x64': ['yt-dlp.exe', 'yt-dlp.exe'],
  'mac-x64': ['yt-dlp_macos', 'yt-dlp'],
  'mac-arm64': ['yt-dlp_macos', 'yt-dlp'],
  'linux-x64': ['yt-dlp_linux', 'yt-dlp'],
  'linux-arm64': ['yt-dlp_linux_aarch64', 'yt-dlp']
};

const args = process.argv.slice(2);
const force = args.includes('--force');
let targets = args.filter((a) => !a.startsWith('--'));
if (!targets.length) {
  targets = [`${{ win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform]}-${process.arch}`];
}

async function download(url, dest) {
  try {
    const r = await fetch(url, { redirect: 'follow' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    console.log(`  fetch не удался (${e.message}), пробую curl…`);
    execFileSync('curl', ['-fsSL', '--retry', '3', '-o', dest, url], { stdio: 'inherit' });
  }
}

(async () => {
  for (const t of targets) {
    const a = ASSETS[t];
    if (!a) { console.error(`✖ Неизвестная платформа «${t}»`); process.exit(1); }
    const dir = path.join(__dirname, '..', 'bin', `ytdlp-${t}`);
    const dest = path.join(dir, a[1]);
    if (fs.existsSync(dest) && !force) { console.log(`✦ yt-dlp для ${t} уже есть`); continue; }
    fs.mkdirSync(dir, { recursive: true });
    const base = VERSION === 'latest'
      ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download'
      : `https://github.com/yt-dlp/yt-dlp/releases/download/${VERSION}`;
    console.log(`✦ Скачиваю yt-dlp для ${t}…`);
    await download(`${base}/${a[0]}`, dest);
    fs.chmodSync(dest, 0o755);
    console.log(`  ✔ ${path.relative(process.cwd(), dest)} (${(fs.statSync(dest).size / 2 ** 20).toFixed(1)} МБ)`);
  }
})().catch((e) => { console.error('✖ Не удалось скачать yt-dlp:', e.message); process.exit(1); });
