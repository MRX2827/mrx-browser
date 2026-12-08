/**
 * Сборка движков фильтрации в отдельном потоке (используется и при сборке Nova,
 * и при ежедневном обновлении списков внутри браузера).
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const path = require('path');
const { FiltersEngine } = require('@ghostery/adblocker');

function build({ adText, resources, badware, outDir }) {
  fs.mkdirSync(outDir, { recursive: true });
  const result = {};
  if (adText) {
    const ads = FiltersEngine.parse(adText, {
      loadCosmeticFilters: true,
      loadNetworkFilters: true,
      enableMutationObserver: true,
      loadExtendedSelectors: false,
      enableHtmlFiltering: false
    });
    if (resources) ads.updateResources(resources, String(resources.length));
    const bin = ads.serialize();
    fs.writeFileSync(path.join(outDir, 'ads.bin'), bin);
    result.adsBytes = bin.length;
  }
  if (badware) {
    const eng = FiltersEngine.parse(badware, { loadCosmeticFilters: false, loadNetworkFilters: true });
    const bin = eng.serialize();
    fs.writeFileSync(path.join(outDir, 'badware.bin'), bin);
    result.badwareBytes = bin.length;
  }
  return result;
}

if (parentPort) {
  try { parentPort.postMessage(build(workerData)); }
  catch (e) { parentPort.postMessage({ error: e.message }); }
}

module.exports = { build };
