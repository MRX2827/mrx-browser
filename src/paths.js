/**
 * Где лежат встроенные компоненты (ядро VPN, yt-dlp, списки фильтров).
 * Не используем app.isPackaged: Electron считает приложение «не собранным»,
 * если exe называется electron.exe — а наш браузер как раз называется Electron.
 * Поэтому просто проверяем папку рядом с программой, иначе — папку разработки.
 */
const fs = require('fs');
const path = require('path');

function resourceDir(name, devDir) {
  const packed = process.resourcesPath ? path.join(process.resourcesPath, name) : null;
  if (packed && fs.existsSync(packed)) return packed;
  return devDir;
}

const isBundled = () => !!process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'xray'));

module.exports = { resourceDir, isBundled };
