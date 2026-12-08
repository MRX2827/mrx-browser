const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let encryption = true, backend = 'keychain', dir, proxyCalls;
const originalLoad = Module._load;
Module._load = function (id) {
  if (id === 'electron') return {
    app: { getPath: () => dir },
    safeStorage: {
      isEncryptionAvailable: () => encryption,
      getSelectedStorageBackend: () => backend,
      encryptString: s => Buffer.from('encrypted:' + s),
      decryptString: b => b.toString().slice(10)
    },
    session: { defaultSession: { setProxy: async c => proxyCalls.push(c), closeAllConnections: async () => {} } },
    webContents: { getAllWebContents: () => [] }
  };
  return originalLoad.apply(this, arguments);
};
const { Passwords } = require('../src/passwords');
const { Vpn } = require('../src/vpn');
Module._load = originalLoad;
beforeEach(() => { encryption = true; backend = 'keychain'; proxyCalls = []; dir = fs.mkdtempSync(path.join(os.tmpdir(), 'electron-regression-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
const store = () => new Passwords({ file: path.join(dir, 'pw.json') });
test('password selection and filling require the saved origin', () => {
  const pw = store(); pw.add({url:'https://account-one.co.uk',username:'user',password:'secret'});
  const id = pw.matches('https://account-one.co.uk')[0].id;
  for (const url of ['https://other.co.uk','http://account-one.co.uk','https://account-one.co.uk:444','https://sub.account-one.co.uk']) {
    assert.deepEqual(pw.matches(url), []); assert.equal(pw.fill(id,url),null);
  }
  assert.equal(pw.fill(id,'https://account-one.co.uk/login').password,'secret');
  assert.equal(pw.fill(id),null);
});
test('CSV roundtrip preserves password and username whitespace and quotes', () => {
  const pw = store(); pw.importCsv('url,username,password\nhttps://example.test," user ","  p,""a""ss  "');
  const id = pw.list().items[0].id;
  assert.equal(pw.reveal(id),'  p,"a"ss  ');
  assert.equal(pw.list().items[0].username,' user ');
  assert.match(pw.exportCsv(),/  p,""a""ss  /);
});
test('no plaintext fallback when encryption is unavailable or basic_text', () => {
  const pw=store(); encryption=false;
  assert.throws(()=>pw.add({url:'https://a.test',username:'u',password:'p'}),/шифрование/);
  assert.throws(()=>pw.importCsv('url,username,password\nhttps://a.test,u,p'),/шифрование/);
  assert.equal(fs.existsSync(pw.file),false);
  encryption=true; backend='basic_text'; assert.equal(pw.available(),false);
});
test('legacy base64 is upgraded without losing its secret', () => {
  const file=path.join(dir,'pw.json'); fs.writeFileSync(file,JSON.stringify({items:[{id:'old',url:'https://a.test',host:'a.test',username:'u',plain:true,enc:Buffer.from(' p ').toString('base64')}]}));
  encryption=false; const locked=store(); assert.equal(locked.reveal('old'),''); assert.equal(JSON.parse(fs.readFileSync(file)).items[0].plain,true);
  encryption=true; locked.migrateLegacy(); assert.equal(locked.reveal('old'),' p '); assert.equal(JSON.parse(fs.readFileSync(file)).items[0].plain,false);
});
function vpnWith(killSwitch) {
  let cfg={enabled:true,killSwitch,auto:false,activeId:'p',profiles:[{id:'p',link:'vless://u@example.test:443?security=reality'}],subs:[]};
  const vpn=new Vpn({load:()=>cfg,save:c=>{cfg=c;}}); vpn.xrayPath=()=>path.join(dir,'missing-xray'); return vpn;
}
test('failed manual VPN connection retains kill switch from the start', async()=>{
  const vpn=vpnWith(true); await assert.rejects(vpn.connect('p'));
  assert.ok(proxyCalls.length>=2); assert.ok(proxyCalls.every(c=>c.mode!=='direct'));
  assert.equal(proxyCalls.at(-1).proxyRules,'socks5://127.0.0.1:9'); assert.equal(vpn.cfg.enabled,true);
});
test('direct traffic is permitted when kill switch is deliberately disabled',async()=>{
  const vpn=vpnWith(false); await assert.rejects(vpn.connect('p')); assert.equal(proxyCalls.at(-1).mode,'direct');
});
test('explicit VPN disconnect restores direct traffic',async()=>{
  const vpn=vpnWith(true); await vpn.disconnect(); assert.equal(vpn.cfg.enabled,false); assert.equal(proxyCalls.at(-1).mode,'direct');
});
test('invalid CSV row rolls back the entire import',()=>{
 const pw=store();pw.add({url:'https://a.test',username:'u',password:'original'});
 assert.throws(()=>pw.importCsv('url,username,password\nhttps://a.test,u,changed\njavascript:bad,u,invalid'));
 assert.equal(pw.reveal(pw.list().items[0].id),'original');
 assert.equal(JSON.parse(fs.readFileSync(pw.file)).items.length,1);
});
test('partial password document does not crash startup',()=>{
 fs.writeFileSync(path.join(dir,'pw.json'),'{}');assert.deepEqual(store().list().items,[]);
});
