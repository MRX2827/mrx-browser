'use strict';
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const workers = new Set();

function writeJsonAtomic(file, value, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { mode });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    throw error;
  }
}

// A config is read once, rather than once for every page resource/request.
function configStore(defaults, load, save) {
  const loaded=load();
  let current = { ...structuredClone(defaults), ...(loaded && typeof loaded==='object' && !Array.isArray(loaded) ? loaded : {}) };
  for(const [key,value] of Object.entries(defaults)) {
    if(Array.isArray(value) && !Array.isArray(current[key]))current[key]=structuredClone(value);
    else if(typeof value==='boolean' && typeof current[key]!=='boolean')current[key]=value;
  }
  return {
    get: () => current,
    save(value) { save(value); current = value; },
    patch(value) { const next = { ...current, ...value }; save(next); current = next; }
  };
}

function runWorker(file, workerData, { signal, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('Операция отменена'));
    const worker = new Worker(file, { workerData });
    workers.add(worker);
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      workers.delete(worker);
      worker.terminate().catch(() => {});
      error ? reject(error) : resolve(result);
    };
    const abort = () => finish(new Error('Операция отменена'));
    const timer = setTimeout(() => finish(new Error('Операция заняла слишком много времени')), timeoutMs);
    timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    worker.once('message', result => finish(result?.error ? new Error(result.error) : null, result));
    worker.once('error', error => finish(error));
    worker.once('exit', code => { if (!settled) finish(new Error(`Рабочий поток завершился без результата (${code})`)); });
  });
}
function stopWorkers() {
  for (const worker of workers) worker.terminate().catch(() => {});
  workers.clear();
}

function visit(history, entry, now = Date.now(), limit = 1500) {
  if (!entry || typeof entry.url !== 'string' || !/^https?:\/\//i.test(entry.url)) return history;
  const item = { url: entry.url.slice(0, 32768), title: String(entry.title || entry.url).slice(0, 1024), time: now };
  // Title changes/redirect events for the same visit do not create fake visits.
  const latest = history[0];
  if (latest?.url === item.url && now - latest.time < 30000) return [{ ...latest, title: item.title, time: latest.time }, ...history.slice(1)];
  return [item, ...history].slice(0, limit);
}
module.exports = { writeJsonAtomic, configStore, runWorker, stopWorkers, visit };
