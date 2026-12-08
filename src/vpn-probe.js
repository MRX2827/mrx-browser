/**
 * Nova VPN — проверка серверов.
 * Один процесс Xray поднимает по SOCKS-входу на каждый сервер; через каждый вход
 * делаем настоящий HTTP-запрос и меряем время ответа. Модуль без Electron.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

const DEFAULT_TARGET = { host: 'www.gstatic.com', port: 80, path: '/generate_204', expect: /^HTTP\/1\.[01] 204/ };

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.unref();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

function waitPort(port, timeoutMs, isAlive) {
  const until = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = () => {
      if (!isAlive()) return reject(new Error('Xray остановился'));
      const sock = net.connect(port, '127.0.0.1');
      sock.once('connect', () => { sock.destroy(); resolve(); });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > until) reject(new Error('Xray не ответил'));
        else setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

/** HTTP-запрос через SOCKS5 (адрес отдаём доменом — DNS резолвит сервер). Возвращает мс или null. */
function socksProbe(socksPort, target = DEFAULT_TARGET, timeoutMs = 8000, signal) {
  return new Promise((resolve) => {
    if(signal?.aborted)return resolve(null);
    const t0 = Date.now();
    const s = net.connect(socksPort, '127.0.0.1');
    let stage = 0;
    let buf = Buffer.alloc(0);
    let settled=false;
    const abort=()=>done(null);
    const done = (v) => { if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener("abort",abort);s.destroy();resolve(v); };
    const timer = setTimeout(() => done(null), timeoutMs);
    signal?.addEventListener("abort",abort,{once:true});
    s.on('error', () => done(null));
    s.on('close', () => done(null));
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      if(buf.length+d.length>16384)return done(null);
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        if (buf[0] !== 5 || buf[1] !== 0) return done(null);
        stage = 1; buf = buf.subarray(2);
        const host = Buffer.from(target.host);
        const port = Buffer.alloc(2); port.writeUInt16BE(target.port);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, port]));
      }
      if (stage === 1 && buf.length >= 4) {
        if(buf[0]!==5 || buf[1]!==0)return done(null);
        const size=buf[3]===1?10:buf[3]===4?22:buf[3]===3?(buf.length>=5?7+buf[4]:Infinity):0;
        if(!size)return done(null);if(buf.length<size)return;
        stage = 2; buf = buf.subarray(size);
        s.write(`GET ${target.path} HTTP/1.1\r\nHost: ${target.host}\r\nUser-Agent: Nova\r\nConnection: close\r\n\r\n`);
      }
      if (stage === 2 && buf.length) {
        const line = buf.toString('latin1').split('\r\n')[0];
        if (line.length >= 12) done((target.expect || /^HTTP\/1\.[01] [23]\d\d/).test(line) ? Date.now() - t0 : null);
      }
    });
  });
}

/**
 * Проверить много серверов сразу.
 * items: [{ id, outbound }]  →  Map(id → мс | null)
 */
async function probeAll(xrayBin, items, { target = DEFAULT_TARGET, timeoutMs = 8000, workDir = os.tmpdir(), signal } = {}) {
  if(signal?.aborted)throw new Error("Операция отменена");
  const result = new Map();
  if (!items.length) return result;
  const ports = [];
  for (let i = 0; i < items.length; i++) ports.push(await freePort());

  const conf = {
    log: { loglevel: 'none', access: 'none' },
    inbounds: items.map((it, i) => ({
      tag: `in${i}`, listen: '127.0.0.1', port: ports[i], protocol: 'socks', settings: { auth: 'noauth', udp: false }
    })),
    outbounds: [
      ...items.map((it, i) => ({ ...it.outbound, tag: `out${i}` })),
      { protocol: 'blackhole', tag: 'block' }
    ],
    routing: { rules: items.map((it, i) => ({ type: 'field', inboundTag: [`in${i}`], outboundTag: `out${i}` })) }
  };
  const confPath = path.join(workDir, `nova-probe-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(confPath, JSON.stringify(conf), { mode: 0o600 });

  const bin = path.resolve(xrayBin);
  const proc = spawn(bin, ['run', '-c', confPath], { windowsHide: true, cwd: path.dirname(bin) });
  let log = '', spawnError=null;
  const abort=()=>{try{proc.kill();}catch{}};
  signal?.addEventListener('abort',abort,{once:true});
  if(signal?.aborted)abort();
  proc.on('error', (e) => { spawnError=e; log += 'spawn: ' + e.message; });
  proc.stdout.on('data', (d) => { log = (log + d).slice(-8192); });
  proc.stderr.on('data', (d) => { log = (log + d).slice(-8192); });
  try {
    await waitPort(ports[ports.length - 1], 8000, () => !spawnError && !signal?.aborted && proc.exitCode === null);
    const times = await Promise.all(ports.map((p) => socksProbe(p, target, timeoutMs, signal)));
    if(signal?.aborted)throw new Error("Операция отменена");
    items.forEach((it, i) => result.set(it.id, times[i]));
  } catch (e) {
    e.message += log ? ` (${log.trim().split('\n').slice(-1)[0].slice(0, 200)})` : '';
    throw e;
  } finally {
    signal?.removeEventListener("abort",abort);
    try { proc.kill(); } catch {}
    fs.rmSync(confPath, { force: true });
  }
  return result;
}

/** То же, но битый ключ не роняет проверку остальных: делим список пополам, пока не найдём его */
async function probeRobust(xrayBin, items, opts = {}) {
  try {
    return await probeAll(xrayBin, items, opts);
  } catch (e) {
    if(opts.signal?.aborted)throw e;
    if (items.length <= 1) return new Map([[items[0].id, null]]);
    const mid = Math.ceil(items.length / 2);
    const a = await probeRobust(xrayBin, items.slice(0, mid), opts);
    const b = await probeRobust(xrayBin, items.slice(mid), opts);
    return new Map([...a, ...b]);
  }
}

module.exports = { probeAll, probeRobust, socksProbe, DEFAULT_TARGET };
