/**
 * Nova VPN — разбор ключей (vless/vmess/trojan/ss/socks/http) и сборка конфига Xray.
 * Чистый модуль без Electron, чтобы его можно было тестировать в Node.
 */

const PRIVATE_NETS = [
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '127.0.0.0/8',
  '169.254.0.0/16', '100.64.0.0/10', '::1/128', 'fc00::/7', 'fe80::/10'
];

function b64decode(s) {
  s = String(s).trim().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Buffer.from(s, 'base64').toString('utf8');
}

const isB64 = (s) => /^[A-Za-z0-9+/=_-]+$/.test(String(s).trim().replace(/\s+/g, ''));

function clean(obj) {
  for (const k of Object.keys(obj)) {
    if (obj[k] === undefined || obj[k] === '' || obj[k] === null) delete obj[k];
  }
  return obj;
}

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function stripBrackets(host) {
  return host.replace(/^\[/, '').replace(/\]$/, '');
}

/** streamSettings из параметров ссылки */
function buildStream(p, defaultSecurity = 'none') {
  let network = (p.type || p.net || 'tcp').toLowerCase();
  if (network === 'splithttp') network = 'xhttp';
  if (network === 'raw') network = 'tcp';
  const security = (p.security || defaultSecurity || 'none').toLowerCase();
  const sni = p.sni || p.peer || p.servername || '';
  const fp = p.fp || p.fingerprint || '';
  const alpn = p.alpn ? safeDecode(p.alpn).split(',').filter(Boolean) : undefined;

  const ss = { network, security: security === 'none' ? 'none' : security };

  if (security === 'tls') {
    ss.tlsSettings = clean({
      serverName: sni || p.host || undefined,
      fingerprint: fp || undefined,
      alpn,
      // allowInsecure удалён в Xray 26 — вместо него закрепление сертификата (pcs) и проверка по имени (vcn)
      pinnedPeerCertSha256: p.pcs ? safeDecode(p.pcs) : undefined,
      verifyPeerCertByName: p.vcn ? safeDecode(p.vcn) : undefined
    });
  } else if (security === 'reality') {
    if (!p.pbk) throw new Error('В ключе Reality нет параметра pbk (public key)');
    ss.realitySettings = clean({
      serverName: sni,
      fingerprint: fp || 'chrome',
      publicKey: p.pbk,
      shortId: p.sid || '',
      spiderX: p.spx ? safeDecode(p.spx) : '',
      mldsa65Verify: p.pqv
    });
    if (!ss.realitySettings.shortId) ss.realitySettings.shortId = '';
  }

  const pathVal = p.path ? safeDecode(p.path) : '';
  switch (network) {
    case 'ws':
      ss.wsSettings = clean({ path: pathVal || '/', host: p.host });
      break;
    case 'grpc':
      ss.grpcSettings = { serviceName: safeDecode(p.serviceName || p.path || ''), multiMode: p.mode === 'multi' };
      break;
    case 'httpupgrade':
      ss.httpupgradeSettings = clean({ path: pathVal || '/', host: p.host });
      break;
    case 'xhttp':
      ss.xhttpSettings = clean({ path: pathVal || '/', host: p.host, mode: p.mode || 'auto' });
      break;
    case 'tcp':
      if ((p.headerType || '').toLowerCase() === 'http') {
        ss.tcpSettings = {
          header: {
            type: 'http',
            request: { path: [pathVal || '/'], headers: p.host ? { Host: p.host.split(',') } : {} }
          }
        };
      }
      break;
    case 'kcp':
    case 'mkcp':
      ss.network = 'kcp';
      ss.kcpSettings = clean({ header: p.headerType ? { type: p.headerType } : undefined, seed: p.seed });
      break;
    default:
      throw new Error(`Транспорт «${network}» не поддерживается`);
  }
  return ss;
}

function parseUrlLike(link) {
  const u = new URL(link);
  const params = Object.fromEntries(u.searchParams.entries());
  return {
    user: safeDecode(u.username),
    pass: safeDecode(u.password),
    host: stripBrackets(u.hostname),
    port: Number(u.port),
    params,
    name: safeDecode(u.hash.replace(/^#/, '')),
    pathname: u.pathname
  };
}

function needHostPort(host, port) {
  if (!host) throw new Error('В ключе нет адреса сервера');
  if (!port || port < 1 || port > 65535) throw new Error('В ключе нет корректного порта');
}

function parseVless(link) {
  const { user, host, port, params, name } = parseUrlLike(link);
  needHostPort(host, port);
  if (!user) throw new Error('В ключе VLESS нет UUID');
  return {
    name: name || `${host}:${port}`,
    protocol: 'VLESS' + (params.security === 'reality' ? ' Reality' : ''),
    outbound: {
      protocol: 'vless',
      settings: {
        vnext: [{
          address: host, port,
          users: [clean({ id: user, encryption: params.encryption || 'none', flow: params.flow })]
        }]
      },
      streamSettings: buildStream(params)
    }
  };
}

function parseVmess(link) {
  const body = link.slice('vmess://'.length).split('#')[0];
  let j;
  try { j = JSON.parse(b64decode(body)); } catch { throw new Error('Не удалось прочитать ключ VMess'); }
  const port = Number(j.port);
  needHostPort(j.add, port);
  const net = (j.net || 'tcp').toLowerCase();
  const params = {
    type: net,
    security: j.tls && j.tls !== 'none' ? j.tls : 'none',
    sni: j.sni, host: j.host, path: j.path, headerType: j.type,
    alpn: j.alpn, fp: j.fp, pcs: j.pcs, vcn: j.vcn,
    serviceName: net === 'grpc' ? j.path : undefined,
    mode: j.mode
  };
  return {
    name: j.ps || `${j.add}:${port}`,
    protocol: 'VMess',
    outbound: {
      protocol: 'vmess',
      settings: {
        vnext: [{ address: j.add, port, users: [{ id: j.id, alterId: Number(j.aid) || 0, security: j.scy || 'auto' }] }]
      },
      streamSettings: buildStream(params)
    }
  };
}

function parseTrojan(link) {
  const { user, host, port, params, name } = parseUrlLike(link);
  needHostPort(host, port);
  if (!user) throw new Error('В ключе Trojan нет пароля');
  return {
    name: name || `${host}:${port}`,
    protocol: 'Trojan',
    outbound: {
      protocol: 'trojan',
      settings: { servers: [clean({ address: host, port, password: user, flow: params.flow })] },
      streamSettings: buildStream(params, 'tls')
    }
  };
}

function parseShadowsocks(link) {
  let rest = link.slice('ss://'.length);
  let name = '';
  const hashAt = rest.indexOf('#');
  if (hashAt !== -1) { name = safeDecode(rest.slice(hashAt + 1)); rest = rest.slice(0, hashAt); }
  rest = rest.split('?')[0].replace(/\/$/, '');

  let userinfo, hostport;
  if (rest.includes('@')) {
    const at = rest.lastIndexOf('@');
    userinfo = rest.slice(0, at);
    hostport = rest.slice(at + 1);
    const decodedUi = safeDecode(userinfo);
    userinfo = decodedUi.includes(':') ? decodedUi : b64decode(userinfo);
  } else {
    const decoded = b64decode(rest);
    const at = decoded.lastIndexOf('@');
    if (at === -1) throw new Error('Не удалось прочитать ключ Shadowsocks');
    userinfo = decoded.slice(0, at);
    hostport = decoded.slice(at + 1);
  }
  const colon = userinfo.indexOf(':');
  if (colon === -1) throw new Error('В ключе Shadowsocks нет метода шифрования или пароля');
  const method = userinfo.slice(0, colon).toLowerCase();
  const password = userinfo.slice(colon + 1);

  const pc = hostport.lastIndexOf(':');
  const host = stripBrackets(hostport.slice(0, pc));
  const port = Number(hostport.slice(pc + 1));
  needHostPort(host, port);

  return {
    name: name || `${host}:${port}`,
    protocol: 'Shadowsocks',
    outbound: {
      protocol: 'shadowsocks',
      settings: { servers: [{ address: host, port, method, password }] }
    }
  };
}

function parseProxy(link) {
  const scheme = link.split(':')[0].toLowerCase();
  const { user, pass, host, port, name } = parseUrlLike(link);
  const isHttp = scheme === 'http' || scheme === 'https';
  const finalPort = port || (scheme === 'https' ? 443 : isHttp ? 80 : 1080);
  needHostPort(host, finalPort);
  const server = clean({ address: host, port: finalPort, users: user ? [{ user, pass }] : undefined });
  return {
    name: name || `${host}:${finalPort}`,
    protocol: isHttp ? (scheme === 'https' ? 'HTTPS-прокси' : 'HTTP-прокси') : 'SOCKS5',
    outbound: {
      protocol: isHttp ? 'http' : 'socks',
      settings: { servers: [server] },
      ...(scheme === 'https' ? { streamSettings: { network: 'tcp', security: 'tls', tlsSettings: { serverName: host } } } : {})
    },
    // Прокси без пароля Chromium умеет и сам — запасной путь, если Xray недоступен
    direct: !user && scheme !== 'https' ? `${isHttp ? 'http' : 'socks5'}://${host}:${finalPort}` : null
  };
}

/** Ссылка на подписку или ключ HTTP-прокси? У подписки есть путь, у прокси — только host:port */
function isSubscriptionUrl(text) {
  if (!/^https?:\/\//i.test(text)) return false;
  try {
    const u = new URL(text);
    return (u.pathname && u.pathname !== '/') || !!u.search || !u.port;
  } catch { return false; }
}

function parseLink(raw) {
  const link = String(raw || '').trim();
  const scheme = (link.match(/^([a-z0-9+.-]+):\/\//i) || [])[1]?.toLowerCase();
  switch (scheme) {
    case 'vless': return parseVless(link);
    case 'vmess': return parseVmess(link);
    case 'trojan': return parseTrojan(link);
    case 'ss': return parseShadowsocks(link);
    case 'socks': case 'socks5': case 'http': case 'https': return parseProxy(link);
    case 'hysteria2': case 'hy2': case 'tuic': case 'wireguard': case 'wg':
      throw new Error(`Протокол ${scheme} пока не поддерживается`);
    default:
      throw new Error('Неизвестный формат ключа');
  }
}

const KEY_SCHEMES = /^(vless|vmess|trojan|ss|socks5?|hysteria2|hy2|tuic):\/\//i;

/** Текст подписки → массив ключей (base64 или просто строки) */
function parseSubscriptionText(text) {
  let body = String(text || '').trim();
  if (!body.includes('://') && isB64(body)) {
    try { body = b64decode(body); } catch {}
  }
  return body.split(/\r?\n/).map((l) => l.trim()).filter((l) => KEY_SCHEMES.test(l));
}

function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

/** Все ключи, встречающиеся в HTML-странице (в тексте, в href, в data-атрибутах) */
function extractLinksFromHtml(html) {
  const text = decodeEntities(html);
  const found = text.match(/\b(?:vless|vmess|trojan|ss):\/\/[^\s"'<>`]+/gi) || [];
  const out = [];
  for (let l of found) {
    l = l.replace(/[),.;\]]+$/, '');
    if (l.length > 20 && !out.includes(l)) out.push(l);
  }
  return out;
}

/** Ссылки на отдельные страницы ключей (тот же сайт, путь вида /keys/123) */
function keyPageLinks(html, baseUrl, limit = 20) {
  const base = new URL(baseUrl);
  const out = [];
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(html)) && out.length < limit) {
    try {
      const u = new URL(decodeEntities(m[1]), base);
      if (u.host !== base.host) continue;
      if (!/\/keys?\/[\w-]+\/?$/i.test(u.pathname)) continue;
      const href = u.href;
      if (!out.includes(href)) out.push(href);
    } catch {}
  }
  return out;
}

/** Полный конфиг Xray: локальный SOCKS-вход → выбранный сервер */
function buildXrayConfig(outbound, { socksPort, bypassLan = true, logLevel = 'warning' } = {}) {
  const rules = [];
  if (bypassLan) {
    rules.push({ type: 'field', ip: PRIVATE_NETS, outboundTag: 'direct' });
    rules.push({ type: 'field', domain: ['full:localhost'], outboundTag: 'direct' });
  }
  return {
    log: { loglevel: logLevel, access: 'none' },
    dns: { servers: ['1.1.1.1', '8.8.8.8'] },
    inbounds: [{
      tag: 'socks-in',
      listen: '127.0.0.1',
      port: socksPort,
      protocol: 'socks',
      settings: { auth: 'noauth', udp: true },
      sniffing: { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: true }
    }],
    outbounds: [
      { ...outbound, tag: 'proxy' },
      { protocol: 'freedom', tag: 'direct' },
      { protocol: 'blackhole', tag: 'block' }
    ],
    routing: { domainStrategy: 'AsIs', rules }
  };
}

/** Ссылки на следующие страницы списка (?page=2, ?page=3 …) того же раздела */
function paginationLinks(html, baseUrl, maxPage = 3) {
  const base = new URL(baseUrl);
  const out = [];
  const re = /href\s*=\s*["']([^"'#]+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const u = new URL(decodeEntities(m[1]), base);
      const n = Number(u.searchParams.get('page'));
      if (u.host !== base.host || u.pathname.replace(/\/$/, '') !== base.pathname.replace(/\/$/, '')) continue;
      if (n >= 2 && n <= maxPage && !out.includes(u.href)) out.push(u.href);
    } catch {}
  }
  return out.sort();
}

const COUNTRY_FLAGS = {
  'сша': '🇺🇸', 'германия': '🇩🇪', 'нидерланды': '🇳🇱', 'финляндия': '🇫🇮', 'франция': '🇫🇷',
  'великобритания': '🇬🇧', 'британия': '🇬🇧', 'польша': '🇵🇱', 'швеция': '🇸🇪', 'россия': '🇷🇺',
  'казахстан': '🇰🇿', 'турция': '🇹🇷', 'япония': '🇯🇵', 'сингапур': '🇸🇬', 'канада': '🇨🇦',
  'латвия': '🇱🇻', 'эстония': '🇪🇪', 'литва': '🇱🇹', 'австрия': '🇦🇹', 'швейцария': '🇨🇭',
  'гонконг': '🇭🇰', 'корея': '🇰🇷', 'индия': '🇮🇳', 'италия': '🇮🇹', 'испания': '🇪🇸',
  'чехия': '🇨🇿', 'румыния': '🇷🇴', 'болгария': '🇧🇬', 'украина': '🇺🇦', 'молдова': '🇲🇩',
  'армения': '🇦🇲', 'грузия': '🇬🇪', 'оаэ': '🇦🇪', 'израиль': '🇮🇱', 'кипр': '🇨🇾',
  'норвегия': '🇳🇴', 'дания': '🇩🇰', 'бельгия': '🇧🇪', 'венгрия': '🇭🇺', 'сербия': '🇷🇸',
  'австралия': '🇦🇺', 'бразилия': '🇧🇷', 'вьетнам': '🇻🇳', 'тайвань': '🇹🇼', 'китай': '🇨🇳'
};

/** Название ключа со страницы («VLESS ключ США #4985» → «🇺🇸 США #4985») */
function titleFromHtml(html) {
  const pick = (re) => { const m = html.match(re); return m ? decodeEntities(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : ''; };
  let t = pick(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || pick(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!t) return '';
  t = t.split(/\s[—|–]\s/)[0].replace(/^(vless|vmess|trojan|shadowsocks|ss)\s+/i, '').replace(/^ключ\s*/i, '').trim();
  if (!t || t.length > 60) return '';
  const word = t.toLowerCase().split(/[\s#,]+/).find((w) => COUNTRY_FLAGS[w]);
  return word ? `${COUNTRY_FLAGS[word]} ${t}` : t;
}

module.exports = { parseLink, paginationLinks, titleFromHtml, parseSubscriptionText, isSubscriptionUrl, buildXrayConfig, b64decode, extractLinksFromHtml, keyPageLinks };
