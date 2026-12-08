#!/usr/bin/env node
/**
 * Автотест VPN-модуля Nova: поднимает локальные серверы Xray
 * (VLESS, VLESS Reality, VMess WS, Trojan TLS, Shadowsocks, SOCKS5 с паролем),
 * подключается к каждому через src/vpn-links.js и проверяет, что трафик проходит.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn, execFileSync } = require('child_process');
const { parseLink, buildXrayConfig, parseSubscriptionText, extractLinksFromHtml } = require('../src/vpn-links');
const { probeRobust } = require('../src/vpn-probe');

const plat = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform];
const XRAY = path.join(__dirname, '..', 'bin', `xray-${plat}-${process.arch}`, process.platform === 'win32' ? 'xray.exe' : 'xray');
if (!fs.existsSync(XRAY)) { console.error('✖ Нет ядра Xray. Сначала: npm run xray'); process.exit(1); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nova-vpn-test-'));
const procs = [];
const xr = (...a) => execFileSync(XRAY, a, { cwd: tmp }).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function socksGet(socksPort, targetPort) {
  return new Promise((resolve, reject) => {
    const s = net.connect(socksPort, '127.0.0.1');
    let stage = 0; let buf = Buffer.alloc(0);
    const timer = setTimeout(() => { s.destroy(); reject(new Error('таймаут')); }, 6000);
    s.on('error', (e) => { clearTimeout(timer); reject(e); });
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) {
        stage = 1; buf = buf.subarray(2);
        const port = Buffer.alloc(2); port.writeUInt16BE(targetPort);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 1, 127, 0, 0, 1]), port]));
      } else if (stage === 1 && buf.length >= 10) {
        if (buf[1] !== 0) { clearTimeout(timer); s.destroy(); return reject(new Error('SOCKS отказ ' + buf[1])); }
        stage = 2; buf = buf.subarray(10);
        s.write('GET / HTTP/1.0\r\nHost: test\r\n\r\n');
      }
    });
    s.on('end', () => { clearTimeout(timer); resolve(buf.toString()); });
  });
}

(async () => {
  let failed = 0;
  try {
    const web = http.createServer((_q, r) => r.end('nova-ok')).listen(0, '127.0.0.1');
    await new Promise((r) => web.once('listening', r));
    const webPort = web.address().port;

    xr('tls', 'cert', '--domain=test.local', `--file=${path.join(tmp, 'cert')}`);
    const uuid = xr('uuid').trim();
    const keys = xr('x25519');
    const priv = keys.match(/Private\s*Key:\s*(\S+)/i)[1];
    const pub = keys.match(/(?:Password|Public\s*Key)[^:]*:\s*(\S+)/i)[1];
    const pcs = xr('tls', 'hash', '--cert', path.join(tmp, 'cert.crt')).trim().split(/\s+/).pop();
    const cert = { certificateFile: path.join(tmp, 'cert.crt'), keyFile: path.join(tmp, 'cert.key') };

    const server = {
      log: { loglevel: 'warning' },
      inbounds: [
        { port: 21001, listen: '127.0.0.1', protocol: 'vless', settings: { clients: [{ id: uuid }], decryption: 'none' } },
        { port: 21002, listen: '127.0.0.1', protocol: 'vmess', settings: { clients: [{ id: uuid }] }, streamSettings: { network: 'ws', wsSettings: { path: '/ws' } } },
        { port: 21003, listen: '127.0.0.1', protocol: 'shadowsocks', settings: { method: 'chacha20-ietf-poly1305', password: 'p@ss:w0rd', network: 'tcp,udp' } },
        { port: 21004, listen: '127.0.0.1', protocol: 'trojan', settings: { clients: [{ password: 'trojanpw' }] }, streamSettings: { security: 'tls', tlsSettings: { certificates: [cert] } } },
        { port: 21005, listen: '127.0.0.1', protocol: 'socks', settings: { auth: 'password', accounts: [{ user: 'u1', pass: 'p1' }] } },
        { port: 21006, listen: '127.0.0.1', protocol: 'vless', settings: { clients: [{ id: uuid, flow: 'xtls-rprx-vision' }], decryption: 'none' },
          streamSettings: { network: 'tcp', security: 'reality', realitySettings: { target: '127.0.0.1:21004', serverNames: ['test.local'], privateKey: priv, shortIds: ['a1b2c3d4'] } } }
      ],
      outbounds: [{ protocol: 'freedom', settings: { finalRules: [{ action: 'allow' }] } }]
    };
    fs.writeFileSync(path.join(tmp, 'server.json'), JSON.stringify(server));
    procs.push(spawn(XRAY, ['run', '-c', path.join(tmp, 'server.json')], { cwd: tmp }));
    await sleep(1500);

    const ssUser = Buffer.from('chacha20-ietf-poly1305:p@ss:w0rd').toString('base64');
    const vm = Buffer.from(JSON.stringify({ v: '2', ps: 'VMess WS', add: '127.0.0.1', port: '21002', id: uuid, aid: '0', net: 'ws', path: '/ws', tls: '' })).toString('base64');
    const links = [
      `vless://${uuid}@127.0.0.1:21001?type=tcp&security=none#VLESS`,
      `vless://${uuid}@127.0.0.1:21006?type=tcp&security=reality&sni=test.local&fp=chrome&pbk=${pub}&sid=a1b2c3d4&flow=xtls-rprx-vision#Reality`,
      `vmess://${vm}`,
      `trojan://trojanpw@127.0.0.1:21004?security=tls&sni=test.local&pcs=${pcs}#Trojan`,
      `ss://${ssUser}@127.0.0.1:21003#Shadowsocks`,
      `socks5://u1:p1@127.0.0.1:21005#SOCKS5`
    ];

    const sub = parseSubscriptionText(Buffer.from(links.join('\n')).toString('base64'));
    console.log(`${sub.length === links.length ? '✔' : '✖'} Подписка (base64): ${sub.length}/${links.length} ключей`);
    if (sub.length !== links.length) failed++;

    let port = 31000;
    for (const link of links) {
      const p = parseLink(link);
      port++;
      const cfgPath = path.join(tmp, `c${port}.json`);
      fs.writeFileSync(cfgPath, JSON.stringify(buildXrayConfig(p.outbound, { socksPort: port, bypassLan: false })));
      const c = spawn(XRAY, ['run', '-c', cfgPath], { cwd: tmp });
      procs.push(c);
      await sleep(900);
      try {
        const body = await socksGet(port, webPort);
        const ok = body.includes('nova-ok');
        if (!ok) failed++;
        console.log(`${ok ? '✔' : '✖'} ${p.protocol.padEnd(14)} ${p.name}`);
      } catch (e) {
        failed++;
        console.log(`✖ ${p.protocol.padEnd(14)} ${p.name}: ${e.message}`);
      }
      c.kill();
    }
    // Ключи со страницы сайта (HTML с &amp;)
    const html = `<div><code>${links[0].replace(/&/g, '&amp;')}</code><a href="${links[2]}">x</a></div>`;
    const fromHtml = extractLinksFromHtml(html);
    const htmlOk = fromHtml.length === 2 && fromHtml[0] === links[0];
    console.log(`${htmlOk ? '✔' : '✖'} Ключи из HTML-страницы: ${fromHtml.length}/2`);
    if (!htmlOk) failed++;

    // Проверка скорости: рабочие, мёртвый и битый ключ в одном списке
    const items = links.map((l, i) => ({ id: 'ok' + i, outbound: parseLink(l).outbound }));
    items.push({ id: 'dead', outbound: parseLink(`vless://${uuid}@127.0.0.1:21999?type=tcp#dead`).outbound });
    items.push({ id: 'broken', outbound: parseLink(`vless://${uuid}@127.0.0.1:21998?type=tcp&security=reality&pbk=BAD&sni=x#b`).outbound });
    const pr = await probeRobust(XRAY, items, { target: { host: '127.0.0.1', port: webPort, path: '/', expect: /^HTTP\/1\.[01] 200/ }, workDir: tmp });
    const aliveOk = items.filter((i) => i.id.startsWith('ok')).every((i) => pr.get(i.id) != null);
    const deadOk = pr.get('dead') == null && pr.get('broken') == null;
    console.log(`${aliveOk && deadOk ? '✔' : '✖'} Проверка серверов: живых ${[...pr.values()].filter((v) => v != null).length}, мёртвый и битый отсеяны: ${deadOk ? 'да' : 'нет'}`);
    if (!(aliveOk && deadOk)) failed++;

    web.close();
  } catch (e) {
    failed++;
    console.error('✖', e.message);
  } finally {
    procs.forEach((p) => { try { p.kill(); } catch {} });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failed ? `\n✖ Ошибок: ${failed}` : '\n✔ VPN-модуль работает');
  process.exit(failed ? 1 : 0);
})();
