#!/usr/bin/env node
/**
 * Скачивает списки блокировки рекламы и опасных сайтов и собирает из них
 * готовые движки в assets/filters/ (встраиваются в Nova при сборке).
 *
 *   node scripts/fetch-filters.js           — если файлов нет или они старше суток
 *   node scripts/fetch-filters.js --force
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { build } = require('../src/shield-worker');

const RAW = 'https://raw.githubusercontent.com';
const AD_LISTS = [
  `${RAW}/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/thirdparties/easylist/easyprivacy.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/filters/filters.txt`,
  `${RAW}/uBlockOrigin/uAssets/master/filters/quick-fixes.txt`,
  `${RAW}/dimisa-RUAdList/RUAdListCDN/main/lists/ruadlist.ubo.min.txt`
];
const RESOURCES = `${RAW}/ghostery/adblocker/master/packages/adblocker/assets/ublock-origin/resources.json`;
const BADWARE = `${RAW}/uBlockOrigin/uAssets/master/filters/badware.txt`;

const OUT = path.join(__dirname, '..', 'assets', 'filters');
const force = process.argv.includes('--force');

async function get(url) {
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.text();
  } catch (e) {
    // запасной путь — curl (учитывает системный прокси)
    return execFileSync('curl', ['-fsSL', '--retry', '3', url], { maxBuffer: 64 * 2 ** 20 }).toString();
  }
}

(async () => {
  const ads = path.join(OUT, 'ads.bin');
  if (!force && fs.existsSync(ads) && Date.now() - fs.statSync(ads).mtimeMs < 24 * 3600 * 1000) {
    console.log('✦ Списки фильтров свежие');
    return;
  }
  console.log('✦ Скачиваю списки рекламы и опасных сайтов…');
  const texts = [];
  for (const u of AD_LISTS) {
    const t = await get(u);
    console.log(`  ${u.split('/').slice(-1)[0]}: ${t.split('\n').length} строк`);
    texts.push(t);
  }
  const resources = await get(RESOURCES);
  const badware = await get(BADWARE);
  console.log('✦ Собираю движок…');
  const r = build({ adText: texts.join('\n'), resources, badware, outDir: OUT });
  console.log(`  ✔ ads.bin ${(r.adsBytes / 2 ** 20).toFixed(1)} МБ, badware.bin ${(r.badwareBytes / 1024).toFixed(0)} КБ`);
})().catch((e) => { console.error('✖ Не удалось подготовить фильтры:', e.message); process.exit(1); });
