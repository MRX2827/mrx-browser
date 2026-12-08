#!/usr/bin/env node
// Static FFmpeg/FFprobe, packaged with macOS so HD/MP3 does not need Homebrew.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const BASE = 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/';
const targets = process.argv.slice(2).length ? process.argv.slice(2) : [`mac-${process.arch}`];
(async () => {
  for (const target of targets) {
    if (!/^mac-(x64|arm64)$/.test(target)) throw new Error('Unsupported FFmpeg target: ' + target);
    const arch = target.slice(4);
    const dir = path.join(__dirname, '..', 'bin', 'ffmpeg-' + target);
    fs.mkdirSync(dir, { recursive: true });
    for (const name of ['ffmpeg', 'ffprobe']) {
      const dest = path.join(dir, name);
      if (fs.existsSync(dest)) continue;
      const response = await fetch(BASE + name + '-darwin-' + arch + '.gz');
      if (!response.ok) throw new Error('FFmpeg HTTP ' + response.status);
      fs.writeFileSync(dest, zlib.gunzipSync(Buffer.from(await response.arrayBuffer())), { mode: 0o755 });
    }
    for (const name of ['LICENSE', 'README']) {
      const response = await fetch(BASE + 'darwin-' + arch + '.' + name);
      if (!response.ok) throw new Error('FFmpeg notice HTTP ' + response.status);
      fs.writeFileSync(path.join(dir, name), Buffer.from(await response.arrayBuffer()));
    }
    console.log('FFmpeg ready: ' + target);
  }
})().catch(error => { console.error(error.message); process.exit(1); });
