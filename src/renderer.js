/* Nova — логика интерфейса браузера */
const $ = (id) => document.getElementById(id);

const ENGINES = {
  google: 'https://www.google.com/search?q=',
  yandex: 'https://yandex.ru/search/?text=',
  duckduckgo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q='
};

const state = { tabs: [], activeId: null, nextId: 1, data: null };

if (nova.platform === 'darwin') document.body.classList.add('mac');

/* ---------- Утилиты ---------- */
function isNewTab(url) {
  return !url || url.startsWith(nova.newTabUrl.split('#')[0]);
}

function newTabUrl() {
  const payload = {
    bookmarks: state.data.bookmarks.slice(0, 12),
    engine: state.data.searchEngine,
    theme: state.data.theme || 'light'
  };
  return nova.newTabUrl + '#' + encodeURIComponent(JSON.stringify(payload));
}

function toUrl(input) {
  const text = input.trim();
  if (!text) return null;
  if (/^(https?|file|about|data|view-source):/i.test(text)) return text;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(text)) return 'http://' + text;
  if (/^[^\s]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(text) || /^\d{1,3}(\.\d{1,3}){3}/.test(text)) {
    return 'https://' + text;
  }
  return (ENGINES[state.data.searchEngine] || ENGINES.google) + encodeURIComponent(text);
}

function faviconFor(url) { return 'icons/public.svg'; }

function toast(html, ms = 3500) {
  const t = $('toast');
  t.innerHTML = icon("check") + `<span>${html.trim()}</span>`;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
  return t;
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Вкладки ---------- */
function createTab(url, activate = true) {
  const id = state.nextId++;
  const view = document.createElement('webview');
  view.setAttribute('allowpopups', '');
  const target = url || newTabUrl();
  // Фоновые вкладки не грузим, пока их не откроют — экономим память и процессор
  if (activate) view.setAttribute('src', target);
  $('views').appendChild(view);

  const titleText = activate ? 'Новая вкладка' : (hostOfUrl(target) || 'Новая вкладка');
  const el = document.createElement('div');
  el.className = 'tab';
  el.innerHTML = `<img class="fav-fallback" src="logo.png" alt="" /><span class="title"></span>
                  <button class="close" title="Закрыть (Ctrl+W)">${icon("close")}</button>`;
  el.querySelector('.title').textContent = titleText;
  if (!activate) el.title = titleText;
  $('tabs').appendChild(el);

  const tab = { id, view, el, title: titleText, url: '', favicon: '', loading: false, zoom: 1, pending: activate ? null : target };
  state.tabs.push(tab);

  el.addEventListener('mousedown', (e) => {
    if (e.button === 1) { e.preventDefault(); closeTab(id); }
  });
  el.addEventListener('click', (e) => {
    if (e.target.closest('.close')) closeTab(id);
    else activateTab(id);
  });

  bindView(tab);
  if (activate) activateTab(id);
  return tab;
}

function bindView(tab) {
  const v = tab.view;
  const update = () => { if (tab.id === state.activeId) refreshToolbar(); };

  v.addEventListener('did-start-loading', () => {
    tab.loading = true; tab.el.classList.add('loading');
    if (tab.id === state.activeId) setProgress(30);
  });
  v.addEventListener('did-stop-loading', () => {
    tab.loading = false; tab.el.classList.remove('loading');
    if (tab.id === state.activeId) setProgress(100);
    update();
  });
  v.addEventListener('did-navigate', (e) => { tab.url = e.url; nova.addHistory({url:tab.url,title:tab.title}); votOnNavigate(tab, true); update(); });
  v.addEventListener('did-navigate-in-page', (e) => { if (e.isMainFrame) { tab.url = e.url; nova.addHistory({url:tab.url,title:tab.title}); votOnNavigate(tab, false); update(); } });
  v.addEventListener('page-title-updated', (e) => {
    tab.title = isNewTab(tab.url) ? 'Новая вкладка' : e.title;
    tab.el.querySelector('.title').textContent = tab.title;
    tab.el.title = tab.title;
    if (tab.id === state.activeId) document.title = `${tab.title} — MRX`;
    if (!isNewTab(tab.url)) nova.updateHistoryTitle({ title: e.title, url: tab.url });
  });
  v.addEventListener('page-favicon-updated', (e) => {
    const src = e.favicons && e.favicons[0];
    if (!src) return;
    tab.favicon = src;
    const old = tab.el.firstElementChild;
    const img = document.createElement('img');
    img.src = src;
    img.onerror = () => { img.replaceWith(Object.assign(document.createElement('img'), { className: 'fav-fallback', src: 'logo.png' })); };
    old.replaceWith(img);
  });
  v.addEventListener('did-attach', () => { try { tab.wcId = v.getWebContentsId(); } catch {} });
  v.addEventListener('console-message', (e) => {
    const msg = e.message || '';
    if (!tab.url.startsWith(nova.blockedUrl.split('#')[0])) return;
    if (msg.startsWith('NOVA_ALLOW_DANGER ')) {
      const url = msg.slice('NOVA_ALLOW_DANGER '.length);
      nova.shield.allowDanger(url).then(() => v.loadURL(url).catch(() => {}));
    } else if (msg === 'NOVA_GO_BACK') {
      if (canNav(() => v.canGoBack())) v.goBack(); else v.loadURL(newTabUrl()).catch(() => {});
    }
  });
  v.addEventListener('did-fail-load', (e) => {
    // -3 = отменено, -20 = заблокировано защитой Nova (покажем своё предупреждение)
    if (!e.isMainFrame || e.errorCode === -3 || e.errorCode === -20) return;
    const html = `<html><body style="font-family:system-ui;background:#0f1117;color:#e8eaf0;display:grid;place-items:center;height:100vh;margin:0">
      <div style="text-align:center;max-width:480px"><div style="font-size:56px"></div>
      <h2>Не удалось открыть страницу</h2><p style="color:#8b90a0">${escapeHtml(e.validatedURL)}<br>${escapeHtml(e.errorDescription)} (${e.errorCode})</p></div></body></html>`;
    v.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html)).catch(() => {});
  });
  v.addEventListener('found-in-page', (e) => {
    const r = e.result;
    if (r.finalUpdate) $('find-count').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : '0/0';
  });
  v.addEventListener('dom-ready', () => {
    try { tab.wcId = v.getWebContentsId(); } catch {}
    v.setZoomFactor(tab.zoom);
    update();
  });
}

function activateTab(id) {
  const tab = state.tabs.find((t) => t.id === id);
  if (!tab) return;
  state.activeId = id;
  if (tab.pending) { tab.view.setAttribute('src', tab.pending); tab.pending = null; }
  state.tabs.forEach((t) => {
    t.el.classList.toggle('active', t.id === id);
    t.view.classList.toggle('active', t.id === id);
  });
  tab.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  document.title = `${tab.title} — MRX`;
  refreshToolbar();
  closeFind();
  if (isNewTab(tab.url) || !tab.url) setTimeout(() => $('address').focus(), 50);
}

function closeTab(id) {
  const idx = state.tabs.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const [tab] = state.tabs.splice(idx, 1);
  tab.view.remove(); tab.el.remove();
  if (state.tabs.length === 0) { nova.close(); return; }
  if (state.activeId === id) {
    activateTab(state.tabs[Math.min(idx, state.tabs.length - 1)].id);
  }
}

const active = () => state.tabs.find((t) => t.id === state.activeId);

function cycleTab(dir) {
  const idx = state.tabs.findIndex((t) => t.id === state.activeId);
  const next = (idx + dir + state.tabs.length) % state.tabs.length;
  activateTab(state.tabs[next].id);
}

/* ---------- Панель инструментов ---------- */
function canNav(fn) { try { return fn(); } catch { return false; } }

function isBlockedPage(url) { return !!url && url.startsWith(nova.blockedUrl.split('#')[0]); }
const YT_RE = /^https?:\/\/((www|m|music)\.)?(youtube\.com\/(watch|shorts\/|live\/)|youtu\.be\/)/i;

function refreshToolbar() {
  const t0 = active();
  if (t0) {
    $('ytdl-btn').classList.toggle('hidden', !YT_RE.test(t0.url || ''));
    $('vot-btn').classList.toggle('hidden', !YT_RE.test(t0.url || ''));
    renderVotBtn();
    renderShieldBadge();
    renderAutofillKey();
  }
  const tab = active();
  if (!tab) return;
  const v = tab.view;
  $('back').disabled = !canNav(() => v.canGoBack());
  $('forward').disabled = !canNav(() => v.canGoForward());
  if (document.activeElement !== $('address')) {
    $('address').value = isBlockedPage(tab.url) ? (tab.dangerUrl || '') : (isNewTab(tab.url) || tab.url.startsWith('data:') ? '' : tab.url);
  }
  $('secure').classList.toggle('insecure', !tab.url.startsWith('https:'));
  $('secure').innerHTML = icon(tab.url.startsWith('https:') ? 'lock' : 'public');
  $('bookmark').classList.toggle('on', isBookmarked(tab.url));
  $('bookmark').innerHTML = icon(isBookmarked(tab.url) ? 'bookmark_on' : 'bookmark');
  $('zoom-level').textContent = Math.round(tab.zoom * 100) + '%';
  $('reload').innerHTML = icon(tab.loading ? 'close' : 'refresh');
  $('reload').title = tab.loading ? 'Остановить' : 'Обновить (F5)';
}

function setProgress(p) {
  const bar = $('progress');
  bar.classList.add('active');
  bar.style.width = p + '%';
  if (p >= 100) setTimeout(() => { bar.classList.remove('active'); bar.style.width = '0'; }, 400);
}

function navigate(input) {
  const url = toUrl(input);
  const tab = active();
  if (!url || !tab) return;
  tab.view.loadURL(url);
  tab.view.focus();
}

function setZoom(delta) {
  const tab = active();
  if (!tab) return;
  tab.zoom = delta === 0 ? 1 : Math.min(3, Math.max(0.3, +(tab.zoom + delta).toFixed(2)));
  tab.view.setZoomFactor(tab.zoom);
  refreshToolbar();
}

$('back').onclick = () => active()?.view.goBack();
$('forward').onclick = () => active()?.view.goForward();
$('reload').onclick = () => { const t = active(); t && (t.loading ? t.view.stop() : t.view.reload()); };
$('home').onclick = () => active()?.view.loadURL(newTabUrl());
$('new-tab').onclick = () => createTab();
$('zoom-in').onclick = () => setZoom(0.1);
$('zoom-out').onclick = () => setZoom(-0.1);
$('zoom-level').onclick = () => setZoom(0);
$('win-min').onclick = () => nova.minimize();
$('win-max').onclick = () => nova.maximize();
$('win-close').onclick = () => nova.close();
$('titlebar').addEventListener('dblclick', (e) => { if (e.target.classList.contains('drag-space')) nova.maximize(); });

$('address').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') navigate($('address').value);
  if (e.key === 'Escape') { refreshToolbar(); active()?.view.focus(); }
});
$('address').addEventListener('focus', () => $('address').select());
$('address').addEventListener('blur', () => setTimeout(refreshToolbar, 100));

/* ---------- Закладки ---------- */
function isBookmarked(url) { return !!url && state.data.bookmarks.some((b) => b.url === url); }

async function toggleBookmark() {
  const tab = active();
  if (!tab || !tab.url || isNewTab(tab.url) || tab.url.startsWith('data:')) return;
  let list = state.data.bookmarks;
  if (isBookmarked(tab.url)) {
    list = list.filter((b) => b.url !== tab.url);
    toast('Закладка удалена');
  } else {
    list = [...list, { title: tab.title || tab.url, url: tab.url }];
    toast('Добавлено в закладки');
  }
  state.data = await nova.setData({ bookmarks: list });
  renderBookmarks(); refreshToolbar();
}

function renderBookmarks() {
  const bar = $('bookmarks-bar');
  bar.innerHTML = '';
  bar.classList.toggle('hidden', state.data.hideBookmarksBar === true);
  state.data.bookmarks.forEach((b) => {
    const btn = document.createElement('button');
    btn.title = b.url;
    btn.innerHTML = `<img src="${faviconFor(b.url)}"><span>${escapeHtml(b.title)}</span>`;
    btn.querySelector('img').onerror = function () { this.style.display = 'none'; };
    btn.onclick = (e) => (e.ctrlKey || e.metaKey) ? createTab(b.url, false) : active()?.view.loadURL(b.url);
    btn.onauxclick = (e) => { if (e.button === 1) createTab(b.url, false); };
    bar.appendChild(btn);
  });
}
$('bookmark').onclick = toggleBookmark;

/* ---------- Меню ---------- */
$('menu-btn').onclick = (e) => { e.stopPropagation(); $('menu').classList.toggle('hidden'); };
document.addEventListener('click', (e) => { if (!$('menu').contains(e.target)) $('menu').classList.add('hidden'); });
$('menu').addEventListener('click', (e) => {
  const action = e.target.closest('button')?.dataset.action;
  if (!action) return;
  $('menu').classList.add('hidden');
  runAction(action);
});
$('engine').onchange = async (e) => { state.data = await nova.setData({ searchEngine: e.target.value }); };

async function runAction(action) {
  switch (action) {
    case 'new-tab': createTab(); break;
    case 'new-window': nova.newWindow(); break;
    case 'history': openPanel('history'); break;
    case 'bookmarks': openPanel('bookmarks'); break;
    case 'find': openFind(); break;
    case 'devtools': active()?.view.openDevTools(); break;
    case 'ytdl': openDownloads(); break;
    case 'passwords': openPasswords(); break;
    case 'import': openImport(); break;
    case 'updates': window.mrxOpenUpdates(); break;
    case 'dial': createTab(); break;
    case 'toggle-bar':
      state.data = await nova.setData({ hideBookmarksBar: !state.data.hideBookmarksBar });
      renderBookmarks(); break;
  }
}

/* ---------- Поиск на странице ---------- */
function openFind() {
  $('findbar').classList.remove('hidden');
  $('find-input').focus(); $('find-input').select();
}
function closeFind() {
  if ($('findbar').classList.contains('hidden')) return;
  $('findbar').classList.add('hidden');
  $('find-count').textContent = '';
  try { active()?.view.stopFindInPage('clearSelection'); } catch {}
}
function find(forward = true, findNext = true) {
  const q = $('find-input').value;
  const v = active()?.view;
  if (!v) return;
  if (!q) { v.stopFindInPage('clearSelection'); $('find-count').textContent = ''; return; }
  v.findInPage(q, { forward, findNext });
}
$('find-input').addEventListener('input', () => find(true, false));
$('find-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') find(!e.shiftKey);
  if (e.key === 'Escape') closeFind();
});
$('find-next').onclick = () => find(true);
$('find-prev').onclick = () => find(false);
$('find-close').onclick = closeFind;

/* ---------- Панель истории/закладок ---------- */
let panelMode = null;
async function openPanel(mode) {
  panelMode = mode;
  state.data = await nova.getData();
  $('downloads-panel').classList.add('hidden');$('side-downloads').classList.remove('active');
  $('panel-title').textContent = mode === 'history' ? 'История' : 'Закладки';
  $('panel-search').value = '';
  $('panel-clear').hidden = mode !== 'history';
  $('vpn-panel').classList.add('hidden');
  $('panel').classList.remove('hidden');
  renderPanel();
  $('panel-search').focus();
}
function renderPanel() {
  const q = $('panel-search').value.toLowerCase();
  const items = (panelMode === 'history' ? state.data.history : state.data.bookmarks)
    .filter((i) => (i.title + i.url).toLowerCase().includes(q));
  const list = $('panel-list');
  list.innerHTML = '';
  if (!items.length) { list.innerHTML = '<li style="color:var(--muted);cursor:default">Пусто</li>'; return; }
  let previousDay = '';
  items.forEach((item) => {
    if (panelMode === 'history') {
      const date = new Date(item.time || 0);
      const today = new Date(); const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
      const day = date.toDateString() === today.toDateString() ? 'Сегодня' : date.toDateString() === yesterday.toDateString() ? 'Вчера' : date.toLocaleDateString('ru-RU', {day:'numeric', month:'long', year:'numeric'});
      if (day !== previousDay) { const heading = document.createElement('li'); heading.className = 'history-day'; heading.textContent = day; list.appendChild(heading); previousDay = day; }
    }
    const li = document.createElement('li');
    const when = item.time ? new Date(item.time).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' }) : '';
    let host = item.url;
    try { host = new URL(item.url).hostname; } catch {}
    li.innerHTML = `<img src="${faviconFor(item.url)}" width="16" height="16">
      <div class="meta"><div>${escapeHtml(item.title || item.url)}</div><small>${escapeHtml(when ? when + ' · ' : '')}${escapeHtml(host)}</small></div>
      <button class="icon-btn small del" title="Удалить">${icon("close")}</button>`;
    li.querySelector('img').onerror = function () { this.style.visibility = 'hidden'; };
    li.onclick = async (e) => {
      if (e.target.closest('.del')) {
        e.stopPropagation();
        const key = panelMode === 'history' ? 'history' : 'bookmarks';
        state.data = await nova.setData({ [key]: state.data[key].filter((x) => x !== item && !(x.url === item.url && x.time === item.time)) });
        if (key === 'bookmarks') renderBookmarks();
        renderPanel(); refreshToolbar();
        return;
      }
      active()?.view.loadURL(item.url);
      $('panel').classList.add('hidden');
    };
    list.appendChild(li);
  });
}
$('panel-search').addEventListener('input', renderPanel);
$('panel-clear').onclick = async () => { if (!confirm('Удалить всю историю посещений?')) return; state.data = await nova.setData({history: []}); renderPanel(); };
$('panel-close').onclick = () => $('panel').classList.add('hidden');

/* ---------- Загрузки ---------- */
const fileDownloads = new Map();
let currentDownload = null, dismissedDownload=null;
function showDownload(d) {
  currentDownload = d;
  if(dismissedDownload===d.id && d.state==='progress')return;
  const card = $('download-card');
  const complete = d.state === 'completed', failed = ['cancelled', 'interrupted', 'error'].includes(d.state);
  card.classList.remove('hidden'); card.classList.toggle('complete', complete); card.classList.toggle('failed', failed);
  card.querySelector('.download-symbol').innerHTML = icon(complete ? 'check' : failed ? 'error' : 'download');
  $('download-dismiss').innerHTML = icon('close');
  $('download-status').textContent = complete ? 'Файл готов' : failed ? 'Загрузка остановлена' : 'Скачивание';
  $('download-name').textContent = d.name;
  $('download-detail').textContent = d.detail || (complete ? 'Сохранено в загрузках' : failed ? (d.error || 'Можно повторить загрузку на странице') : d.total ? `${Math.round(d.pct || 0)}% · ${formatBytes(d.received)} из ${formatBytes(d.total)}` : `${formatBytes(d.received)} · Получение файла`);
  $('download-track').classList.toggle('indeterminate', !d.total && !complete && !failed);
  $('download-fill').style.transform = `scaleX(${complete ? 1 : Math.min(1, Math.max(0, (d.pct || 0) / 100))})`;
  $('download-track').hidden = failed;
  $('download-open').hidden = $('download-folder').hidden = !complete;
  $('download-cancel').hidden = complete || failed;
  $('download-open').onclick = () => nova.openDownloaded(d.path);
  $('download-folder').onclick = () => nova.showInFolder(d.path);
  $('download-cancel').onclick = () => d.media ? nova.ytdl.cancel(d.id) : nova.cancelDownload(d.id);
}
function formatBytes(bytes = 0) {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / 1048576).toFixed(1)} МБ`;
}
$('download-dismiss').onclick = () => { dismissedDownload=currentDownload?.id; $('download-card').classList.add('hidden'); };
nova.onDownload((d) => {
  d.created=fileDownloads.get(d.id)?.created || Date.now();
  fileDownloads.set(d.id, d);
  if (fileDownloads.size > 100) fileDownloads.delete(fileDownloads.keys().next().value);
  showDownload(d);
  if (!$('ytdl-pop').classList.contains('hidden')) renderYtdl();
  if (!$('downloads-panel').classList.contains('hidden')) renderDownloads();
});

for(const [id,name] of [['side-home','home'],['side-history','history'],['side-bookmarks','bookmark'],['side-downloads','download'],['side-settings','settings']])$(id).innerHTML=icon(name);
$('side-downloads').innerHTML=icon('download')+'<span>Загрузки</span>';
$('side-home').onclick=()=>createTab();$('side-history').onclick=()=>openPanel('history');$('side-bookmarks').onclick=()=>openPanel('bookmarks');
$('side-downloads').onclick=()=>{if(!$('downloads-panel').classList.contains('hidden'))closeDownloads();else openDownloads();};
$('side-settings').onclick=e=>{e.stopPropagation();$('menu').classList.toggle('hidden');};
$('downloads-close').innerHTML=icon('close');$('downloads-close').onclick=closeDownloads;
$('downloads-folder').onclick=()=>nova.ytdl.show();
$('downloads-clear').onclick=()=>{for(const [id,d] of fileDownloads)if(d.state!=='progress')fileDownloads.delete(id);for(const [id,j] of ytdlUi.jobs)if(['done','error','canceled'].includes(j.status))ytdlUi.jobs.delete(id);renderDownloads();};
function closeDownloads(){$('downloads-panel').classList.add('hidden');$('side-downloads').classList.remove('active');}
async function openDownloads(){
  for(const id of ['panel','vpn-panel','import-panel','pw-panel','ytdl-pop','update-panel'])$(id).classList.add('hidden');
  $('downloads-panel').classList.remove('hidden');$('side-downloads').classList.add('active');
  for(const job of await nova.ytdl.list())ytdlUi.jobs.set(job.id,job);renderDownloads();
}
function renderDownloads(){
  const list=$('downloads-list');list.innerHTML='';
  const entries=[...[...fileDownloads.values()].map(d=>({...d,media:false})),...[...ytdlUi.jobs.values()].map(j=>({id:j.id,media:true,name:j.title||j.url,state:j.status==='done'?'completed':j.status==='error'?'error':j.status==='canceled'?'cancelled':'progress',pct:j.pct,path:j.file,created:j.created,detail:j.status==='processing'?'Обработка видео…':j.error||j.modeLabel}))].sort((a,b)=>b.created-a.created);
  if(!entries.length){const empty=document.createElement('li');empty.className='empty';empty.textContent='Пока нет загрузок. Здесь появятся файлы и видео, которые вы скачаете.';list.append(empty);return;}
  for(const d of entries){const busy=d.state==='progress',done=d.state==='completed';const row=document.createElement('li');
    row.innerHTML=`<div class="download-row-head">${icon(done?'check':busy?'download':'error')}<div class="jt" title="${escapeHtml(d.name)}">${escapeHtml(d.name)}</div></div><div class="jm">${done?'Файл готов':busy?Math.round(d.pct||0)+'% · '+escapeHtml(d.detail||'Скачивание'):'Загрузка остановлена'}</div>${busy?'<div class="bar"><i></i></div>':''}<div class="download-row-actions"></div>`;
    if(busy)row.querySelector('.bar i').style.transform=`scaleX(${Math.min(1,Math.max(0,(d.pct||0)/100))})`;
    const actions=row.querySelector('.download-row-actions');
    const button=(label,action)=>{const b=document.createElement('button');b.className='link-btn';b.textContent=label;b.onclick=action;actions.append(b);};
    if(done){button('Открыть',()=>nova.openDownloaded(d.path));button('Показать в папке',()=>nova.showInFolder(d.path));}
    else if(busy)button('Отменить',()=>d.media?nova.ytdl.cancel(d.id):nova.cancelDownload(d.id));
    else button('Подробнее',()=>showDownload(d));list.append(row);
  }
}

nova.onOpenTab((url) => createTab(url));

/* ---------- Горячие клавиши ---------- */
document.addEventListener('keydown', handleKey);
nova.onShortcut((k) => handleKey({ ...k, preventDefault() {} }));

function handleKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (mod && k === 't') { e.preventDefault(); createTab(); }
  else if (mod && k === 'n') { e.preventDefault(); nova.newWindow(); }
  else if (mod && k === 'w') { e.preventDefault(); closeTab(state.activeId); }
  else if (mod && k === 'l') { e.preventDefault(); $('address').focus(); }
  else if (mod && k === 'r' || e.key === 'F5') { e.preventDefault(); active()?.view.reload(); }
  else if (mod && k === 'd') { e.preventDefault(); toggleBookmark(); }
  else if (mod && k === 'f') { e.preventDefault(); openFind(); }
  else if (mod && k === 'j') {e.preventDefault();openDownloads();}
  else if (mod && k === 'h') { e.preventDefault(); openPanel('history'); }
  else if (mod && e.shiftKey && k === 'b') { e.preventDefault(); runAction('toggle-bar'); }
  else if (mod && (k === '=' || k === '+')) { e.preventDefault(); setZoom(0.1); }
  else if (mod && k === '-') { e.preventDefault(); setZoom(-0.1); }
  else if (mod && k === '0') { e.preventDefault(); setZoom(0); }
  else if (mod && k === 'tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); }
  else if (mod && /^[1-9]$/.test(k)) {
    e.preventDefault();
    const t = k === '9' ? state.tabs[state.tabs.length - 1] : state.tabs[+k - 1];
    if (t) activateTab(t.id);
  }
  else if (e.altKey && e.key === 'ArrowLeft') active()?.view.goBack();
  else if (e.altKey && e.key === 'ArrowRight') active()?.view.goForward();
  else if (e.key === 'F12') active()?.view.openDevTools();
  else if (e.key === 'Escape') { $('update-panel').classList.add('hidden');closeDownloads();closeFind(); $('menu').classList.add('hidden'); $('panel').classList.add('hidden'); $('vpn-panel').classList.add('hidden'); $('import-panel').classList.add('hidden'); $('pw-panel').classList.add('hidden'); $('autofill-pop').classList.add('hidden'); closePops(); }
}

/* ---------- VPN ---------- */
// Windows не рисует флаги-эмодзи (показывает буквы US, RU) — подставляем картинку флага
function withFlags(html) {
  return String(html).replace(/🌐/gu, icon('public')).replace(/([\u{1F1E6}-\u{1F1FF}])([\u{1F1E6}-\u{1F1FF}])/gu, (_, a, b) => {
    const cc = String.fromCharCode(a.codePointAt(0) - 0x1F1E6 + 97, b.codePointAt(0) - 0x1F1E6 + 97);
    return `<img class="flag" src="flags/${cc}.svg" alt="${cc.toUpperCase()}">`;
  });
}

const vpnUi = { view: null, busy: false, showDead: false };
const STATUS_TEXT = { off: 'Отключено', connecting: 'Подключение…', on: 'Защищено', error: 'Ошибка' };

function renderVpn(view) {
  if (!view) return;
  vpnUi.view = view;
  const st = view.state.status;
  const active = view.profiles.find((p) => p.id === view.activeId);

  const btn = $('vpn-btn');
  btn.className = 'vpn-btn ' + st;
  $('vpn-btn-label').innerHTML = st === 'on' && view.state.flag ? withFlags(`${view.state.flag} VPN`) : 'VPN';
  btn.title = st === 'on' ? `VPN включён: ${active?.name || ''}` : 'VPN';

  $('vpn-card').className = st;
  $('vpn-status').textContent = STATUS_TEXT[st] || st;

  const info = [];
  if (st === 'on') {
    if (view.state.ip) info.push(`${withFlags(view.state.flag || '')} <b>${escapeHtml(view.state.country || '')}</b> · IP <b>${escapeHtml(view.state.ip)}</b>`);
    else info.push('Проверяю IP…');
    if (view.state.ping) info.push(`Задержка ${view.state.ping} мс · <a id="vpn-recheck">проверить</a>`);
    else if (view.state.ip) info.push('<a id="vpn-recheck">проверить</a>');
  } else if (st === 'connecting') {
    info.push(escapeHtml(view.state.note || active?.name || ''));
  } else if (active) {
    info.push(`Сервер: <b>${withFlags(escapeHtml(active.name))}</b>`);
  } else {
    info.push('Добавьте ключ ниже, чтобы начать');
  }
  $('vpn-info').innerHTML = info.join('<br>');
  const re = $('vpn-recheck');
  if (re) re.onclick = () => nova.vpn.check();

  const err = view.state.error || (!view.coreAvailable ? 'Ядро Xray не найдено. В режиме разработки выполните «npm run xray». В собранном MRX оно встроено.' : '');
  $('vpn-error').textContent = err;
  $('vpn-error').classList.toggle('hidden', !err);

  $('vpn-killswitch').checked = view.killSwitch;
  $('vpn-auto').checked = view.auto;
  $('vpn-checkall').disabled = view.checking || !view.profiles.length;
  $('vpn-checkall').textContent = view.checking ? ' Проверяю…' : ' Проверить все';
  $('vpn-bypass').checked = view.bypassLan;
  $('vpn-refresh').classList.toggle('hidden', !view.subs.length);

  const list = $('vpn-list');
  list.innerHTML = '';
  if (!view.profiles.length) {
    list.innerHTML = '<li class="empty">Серверов пока нет. Вставьте ключ от своего VPN-сервера или ссылку на подписку — их выдаёт ваш VPN-провайдер или панель (3x-ui, Marzban, Outline).</li>';
    return;
  }
  const groups = [{ sub: null, items: view.profiles.filter((p) => !p.subId) }]
    .concat(view.subs.map((s) => ({ sub: s, items: view.profiles.filter((p) => p.subId === s.id) })));
  for (const g of groups) {
    if (!g.items.length && !g.sub) continue;
    if (g.sub) {
      const head = document.createElement('li');
      head.className = 'sub-row';
      let host = g.sub.url; try { host = new URL(g.sub.url).hostname; } catch {}
      head.innerHTML = `<span style="flex:1">${g.sub.kind === 'page' ? 'Сайт' : 'Подписка'} · ${escapeHtml(host)} (${g.sub.count})</span><button class="icon-btn small del" title="Удалить подписку">${icon("close")}</button>`;
      head.querySelector('.del').onclick = () => nova.vpn.removeSub(g.sub.id).then((r) => renderVpn(r.view));
      list.appendChild(head);
    }
    const sorted = [...g.items].sort((a, b) => pingSort(a) - pingSort(b));
    const deadList = sorted.filter((p) => p.ping && p.ping.ms == null && p.id !== view.activeId);
    const items = vpnUi.showDead ? sorted : sorted.filter((p) => !deadList.includes(p));
    for (const p of items) {
      const li = document.createElement('li');
      const dead = p.ping && p.ping.ms == null;
      li.className = (p.id === view.activeId ? 'active' : '') + (p.id === view.activeId && st === 'on' ? ' live' : '') + (dead ? ' dead' : '');
      const ms = p.ping?.ms;
      const pingCls = !p.ping ? 'none' : ms == null ? 'bad' : ms < 300 ? 'good' : ms < 800 ? 'mid' : 'bad';
      const pingTxt = !p.ping ? '—' : ms == null ? 'нет связи' : `${ms} мс`;
      li.innerHTML = `<span class="dot"></span>
        <div class="meta"><div>${withFlags(escapeHtml(p.name))}</div><small>${escapeHtml(p.host)}</small></div>
        <span class="ping ${pingCls}">${pingTxt}</span>
        <span class="badge">${escapeHtml(p.protocol)}</span>
        <button class="icon-btn small del" title="Удалить">${icon("close")}</button>`;
      li.onclick = async (e) => {
        if (e.target.closest('.del')) {
          e.stopPropagation();
          renderVpn((await nova.vpn.remove(p.id)).view);
          return;
        }
        vpnConnect(p.id);
      };
      list.appendChild(li);
    }
    if (deadList.length) {
      const more = document.createElement('li');
      more.className = 'sub-row toggle-dead';
      more.textContent = vpnUi.showDead ? `Скрыть неработающие (${deadList.length})` : `Не отвечают: ${deadList.length} — показать`;
      more.onclick = () => { vpnUi.showDead = !vpnUi.showDead; renderVpn(vpnUi.view); };
      list.appendChild(more);
    }
  }
}

function pingSort(p) {
  if (!p.ping) return 1e6;          // ещё не проверен
  if (p.ping.ms == null) return 1e7; // не отвечает — в конец
  return p.ping.ms;
}

async function vpnConnect(id) {
  if (vpnUi.busy) return;
  vpnUi.busy = true;
  try {
    const r = await nova.vpn.connect(id);
    renderVpn(r.view);
    if (r.ok) { toast(' VPN подключён'); active()?.view.reload(); }
    else toast(' ' + escapeHtml(r.error), 5000);
  } finally { vpnUi.busy = false; }
}

$('vpn-btn').onclick = () => {
  $('panel').classList.add('hidden');
  $('vpn-panel').classList.toggle('hidden');
};
$('vpn-close').onclick = () => $('vpn-panel').classList.add('hidden');
$('vpn-toggle').onclick = async () => {
  const st = vpnUi.view?.state.status;
  if (st === 'on' || st === 'connecting' || (st === 'error' && vpnUi.view?.autoConnect)) {
    renderVpn((await nova.vpn.disconnect()).view);
    toast('VPN отключён');
  } else {
    if (vpnUi.busy) return;
    vpnUi.busy = true;
    try {
      const r = await nova.vpn.turnOn();
      renderVpn(r.view);
      if (r.ok) { toast(' VPN подключён'); active()?.view.reload(); }
      else toast(' ' + escapeHtml(r.error), 6000);
    } finally { vpnUi.busy = false; }
  }
};
$('vpn-checkall').onclick = async () => { renderVpn((await nova.vpn.checkAll()).view); };
$('vpn-auto').onchange = (e) => nova.vpn.options({ auto: e.target.checked });
$('vpn-add').onclick = async () => {
  const text = $('vpn-input').value.trim();
  if (!text) return;
  $('vpn-add').disabled = true;
  $('vpn-add').textContent = 'Добавляю…';
  try {
    const r = await nova.vpn.add(text);
    renderVpn(r.view);
    if (r.added) { $('vpn-input').value = ''; toast(`Добавлено серверов: ${r.added}`); }
    if (r.errors?.length) toast(' ' + escapeHtml(r.errors.join(' | ')), 7000);
    else if (!r.added && r.ok) toast('Такой сервер уже есть');
    if (!r.ok) toast(' ' + escapeHtml(r.error), 7000);
  } finally {
    $('vpn-add').disabled = false;
    $('vpn-add').textContent = 'Добавить';
  }
};
$('vpn-paste').onclick = async () => {
  $('vpn-input').value = (await nova.vpn.clipboard()).trim();
  $('vpn-input').focus();
};
$('vpn-refresh').onclick = async () => {
  toast('Обновляю подписки…');
  const r = await nova.vpn.refreshSubs();
  renderVpn(r.view);
  toast(r.errors?.length ? ' ' + escapeHtml(r.errors.join(' | ')) : 'Список ключей обновлён');
  nova.vpn.checkAll();
};
$('vpn-killswitch').onchange = (e) => nova.vpn.options({ killSwitch: e.target.checked });
$('vpn-bypass').onchange = (e) => nova.vpn.options({ bypassLan: e.target.checked });
nova.vpn.onState(renderVpn);

/* ---------- Защита: реклама и опасные сайты ---------- */
const shieldUi = { view: null, perTab: {}, total: 0 };

function renderShieldBadge() {
  const tab = active();
  const v = shieldUi.view;
  const n = (tab && shieldUi.perTab[tab.wcId]) || 0;
  $('shield-count').textContent = n > 999 ? '999+' : String(n);
  const host = tab ? hostOfUrl(tab.url) : '';
  const on = v && v.adblock && !(v.adsAllowed || []).includes(host);
  $('shield-btn').className = 'tool-pill ' + (on ? 'shield-on' : 'shield-off');
  $('shield-btn').title = on ? `Заблокировано на странице: ${n}` : 'Блокировка рекламы выключена';
  if (!$('shield-pop').classList.contains('hidden')) renderShieldPop();
}

function hostOfUrl(url) {
  try { const u = new URL(url); return /^https?:$/.test(u.protocol) ? u.hostname.replace(/^www\./, '') : ''; } catch { return ''; }
}

function renderShieldPop() {
  const v = shieldUi.view || {};
  const tab = active();
  const host = tab ? hostOfUrl(tab.url) : '';
  $('sh-page').textContent = (tab && shieldUi.perTab[tab.wcId]) || 0;
  $('sh-total').textContent = shieldUi.total;
  $('sh-adblock').checked = !!v.adblock;
  $('sh-protect').checked = !!v.protect;
  $('sh-site-row').classList.toggle('hidden', !host);
  $('sh-host').textContent = host;
  $('sh-site').checked = !(v.adsAllowed || []).includes(host);
  $('sh-site').disabled = !v.adblock;
  $('sh-updated').textContent = v.updating ? 'Обновляю списки…'
    : v.updated ? 'Списки от ' + new Date(v.updated).toLocaleDateString('ru-RU') : 'Встроенные списки';
}

function closePops(except) {
  for (const id of ['shield-pop', 'ytdl-pop', 'vot-pop']) if (id !== except) $(id).classList.add('hidden');
}

$('shield-btn').onclick = (e) => {
  e.stopPropagation();
  closePops('shield-pop');
  $('shield-pop').classList.toggle('hidden');
  renderShieldPop();
};
$('sh-adblock').onchange = async (e) => { shieldUi.view = await nova.shield.options({ adblock: e.target.checked }); renderShieldBadge(); active()?.view.reload(); };
$('sh-protect').onchange = async (e) => { shieldUi.view = await nova.shield.options({ protect: e.target.checked }); renderShieldBadge(); };
$('sh-site').onchange = async (e) => {
  const host = hostOfUrl(active()?.url || '');
  if (!host) return;
  shieldUi.view = await nova.shield.site(host, !e.target.checked);
  renderShieldBadge();
  active()?.view.reload();
};
$('sh-update').onclick = async () => {
  $('sh-updated').textContent = 'Обновляю списки…';
  const r = await nova.shield.update();
  shieldUi.view = r.view;
  renderShieldPop();
  toast(r.ok && !r.errors?.length ? 'Списки защиты обновлены' : ' Часть списков не скачалась: ' + escapeHtml((r.errors || [r.error]).join(', ')), 5000);
};
nova.shield.onStats((s) => { shieldUi.perTab = s.perTab; shieldUi.total = s.total; renderShieldBadge(); });
nova.shield.onView((v) => { shieldUi.view = v; renderShieldBadge(); });
nova.shield.onDanger((d) => {
  const tab = state.tabs.find((t) => t.wcId === d.webContentsId);
  if (!tab) return;
  tab.dangerUrl = d.url;
  tab.view.loadURL(nova.blockedUrl + '#' + encodeURIComponent(JSON.stringify({ url: d.url, reason: d.reason }))).catch(() => {});
});

/* ---------- Скачивание с YouTube ---------- */
const ytdlUi = { jobs: new Map(), info: null };

async function openYtdl() {
  closePops('ytdl-pop');
  $('ytdl-pop').classList.remove('hidden');
  ytdlUi.info = await nova.ytdl.info();
  renderYtdl();
}

function renderYtdl() {
  const tab = active();
  const onVideo = tab && YT_RE.test(tab.url || '');
  $('ytdl-title').textContent = onVideo ? (tab.title || tab.url).replace(/ - YouTube$/, '') : 'Откройте видео на YouTube, чтобы скачать его';
  const info = ytdlUi.info || {};
  for (const b of $('ytdl-modes').querySelectorAll('button')) b.disabled = !onVideo || info.ready === false;
  $('ytdl-note').textContent = info.ready === false ? 'Компонент yt-dlp не найден — переустановите MRX.'
    : info.ffmpeg === false ? 'Для видео выше 360p и MP3 MRX один раз докачает компонент ffmpeg (~90 МБ).' : '';

  const list = $('ytdl-jobs');
  const jobs = [...ytdlUi.jobs.values()].sort((a, b) => b.created - a.created).slice(0, 20);
  list.innerHTML = jobs.length || fileDownloads.size ? '' : '<li class="empty">Пока ничего не скачано</li>';
  for (const j of jobs) {
    const li = document.createElement('li');
    const name = j.title || j.url;
    let meta = '';
    let cls = '';
    if (j.status === 'ffmpeg') meta = `Скачиваю компонент ffmpeg… ${Math.round(j.pct)}%`;
    else if (j.status === 'queued') meta = 'Подготовка…';
    else if (j.status === 'downloading') meta = `${j.pct.toFixed(1)}% · ${j.speed || ''} · осталось ${j.eta || '…'}`;
    else if (j.status === 'processing') meta = 'Склеиваю видео и звук…';
    else if (j.status === 'done') { meta = ' Готово'; cls = 'ok'; }
    else if (j.status === 'canceled') meta = 'Отменено';
    else if (j.status === 'error') { meta = ' ' + (j.error || 'Ошибка'); cls = 'err'; }
    const busy = ['queued', 'ffmpeg', 'downloading', 'processing'].includes(j.status);
    li.innerHTML = `<div class="jt" title="${escapeHtml(name)}">${escapeHtml(name)}</div>
      <div class="jm"><span class="${cls}">${escapeHtml(j.modeLabel)} · ${escapeHtml(meta)}</span>
        ${busy ? '<button class="link-btn act">Отмена</button>' : j.status === 'done' ? '<button class="link-btn act">Показать</button>' : ''}</div>
      ${busy ? `<div class="bar"><i style="width:${Math.max(2, j.pct)}%"></i></div>` : ''}`;
    const act = li.querySelector('.act');
    if (act) act.onclick = () => (busy ? nova.ytdl.cancel(j.id) : nova.ytdl.show(j.file));
    list.appendChild(li);
  }
  for(const d of [...fileDownloads.values()].reverse()) {
    const row=document.createElement('li');row.innerHTML=`<div class="jt">${escapeHtml(d.name)}</div><div class="jm"><span>${d.state==='completed'?'Файл готов':d.state==='progress'?Math.round(d.pct||0)+'%':'Загрузка остановлена'}</span><button class="link-btn act">${d.state==='completed'?'Показать':d.state==='progress'?'Отменить':'Подробнее'}</button></div>`;
    row.querySelector('button').onclick=()=>d.state==='completed'?nova.showInFolder(d.path):d.state==='progress'?nova.cancelDownload(d.id):showDownload(d);list.append(row);
  }
  const anyBusy = jobs.some((j) => ['queued', 'ffmpeg', 'downloading', 'processing'].includes(j.status));
  $('ytdl-btn').classList.toggle('busy', anyBusy);
}

$('ytdl-btn').onclick = (e) => {
  e.stopPropagation();
  if (!$('ytdl-pop').classList.contains('hidden')) { $('ytdl-pop').classList.add('hidden'); return; }
  openYtdl();
};
$('ytdl-modes').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-mode]');
  if (!b || b.disabled) return;
  const tab = active();
  const job = await nova.ytdl.start(tab.url, b.dataset.mode);
  ytdlUi.jobs.set(job.id, { ...job, title: job.title || (tab.title || '').replace(/ - YouTube$/, '') });
  renderYtdl();
  toast(' Скачивание началось — файл появится в папке «Загрузки\\MRX»');
});
$('ytdl-folder').onclick = () => nova.ytdl.show(null);
nova.ytdl.onUpdate((j) => {
  const prev = ytdlUi.jobs.get(j.id);
  if (prev && !j.title) j.title = prev.title;
  ytdlUi.jobs.set(j.id, j);
  if (!$('downloads-panel').classList.contains('hidden')) renderDownloads();
  showDownload({id:j.id,media:true,name:j.title || 'Видео',state:j.status === 'done'?'completed':j.status === 'error'?'error':j.status === 'canceled'?'cancelled':'progress',pct:j.pct,total:100,received:j.pct,path:j.file,error:j.error,detail:j.status==='done'?'Сохранено в загрузках':j.status==='processing'?'Обработка видео и звука…':j.status==='error'?j.error:`${Math.round(j.pct||0)}% · ${j.speed||'Подготовка файла'}`});
  if (!$('ytdl-pop').classList.contains('hidden')) renderYtdl();
  else $('ytdl-btn').classList.toggle('busy', ['queued', 'ffmpeg', 'downloading', 'processing'].includes(j.status));
});

document.addEventListener('click', (e) => {
  for (const id of ['shield-pop', 'ytdl-pop', 'autofill-pop', 'vot-pop']) {
    const pop = $(id);
    if (!pop.classList.contains('hidden') && !pop.contains(e.target) && e.target.id !== 'autofill-key') pop.classList.add('hidden');
  }
});

/* ---------- Перевод видео (закадровая озвучка) ---------- */
const votPrefs = { voice: true, subs: true, duck: 0.25 };
function videoId(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'youtu.be') return u.pathname.slice(1);
    return u.searchParams.get('v') || (u.pathname.match(/\/(shorts|live)\/([\w-]+)/) || [])[2] || '';
  } catch { return ''; }
}
// другое видео или уход со страницы — выключить перевод старого ролика
function votOnNavigate(tab, full) {
  if (!tab.vot) return;
  if (full || videoId(tab.url) !== tab.vot.vid) {
    if (!full) tab.view.executeJavaScript('window.__electronVOT && window.__electronVOT.stop()').catch(() => {});
    tab.vot = null;
    if (tab.id === state.activeId) { renderVotBtn(); renderVotPop(); }
  }
}
function renderVotBtn() {
  const tab = active();
  const v = tab && tab.vot;
  $('vot-btn').classList.toggle('on', !!(v && v.state === 'on'));
  $('vot-btn').classList.toggle('busy', !!(v && v.state === 'loading'));
  $('vot-label').textContent = v && v.state === 'on' ? 'Перевод' : v && v.state === 'loading' ? 'Перевожу…' : 'Перевод';
}
function renderVotPop() {
  if ($('vot-pop').classList.contains('hidden')) return;
  const tab = active();
  const onVideo = tab && YT_RE.test(tab.url || '');
  const v = tab && tab.vot;
  $('vot-title').textContent = onVideo ? (tab.title || '').replace(/ - YouTube$/, '') : 'Откройте видео на YouTube';
  $('vot-toggle').disabled = !onVideo || (v && v.state === 'loading');
  $('vot-toggle').textContent = v && v.state === 'on' ? ' Выключить перевод' : v && v.state === 'loading' ? 'Получаю перевод…' : ' Перевести на русский';
  $('vot-status').textContent = v ? (v.note || '') : '';
  $('vot-voice').checked = votPrefs.voice;
  $('vot-subs').checked = votPrefs.subs;
  $('vot-duck').value = Math.round(votPrefs.duck * 100);
}
async function votStart(tab) {
  const vid = videoId(tab.url);
  tab.vot = { vid, state: 'loading', note: 'Скачиваю субтитры и перевод…' };
  renderVotBtn(); renderVotPop();
  const r = await nova.vot.subs(tab.url);
  if (!tab.vot || tab.vot.vid !== vid) return;                  // пока ждали — ушли на другое видео
  if (!r.ok) { tab.vot = null; renderVotBtn(); renderVotPop(); toast(' ' + escapeHtml(r.error), 7000); return; }
  const code = `(${window.VOT_PLAYER.toString()})(${JSON.stringify(r.cues)}, ${JSON.stringify(votPrefs)})`;
  try { await tab.view.executeJavaScript(code); }
  catch (e) { tab.vot = null; renderVotBtn(); toast(' Не удалось включить перевод на этой странице', 5000); return; }
  tab.vot = { vid, state: 'on', note: `Фраз в переводе: ${r.cues.length}` };
  renderVotBtn(); renderVotPop();
  toast(' Перевод включён');
  // голоса Windows загружаются с задержкой — проверяем, нашёлся ли русский
  setTimeout(async () => {
    if (!tab.vot || tab.vot.state !== 'on') return;
    const s = await tab.view.executeJavaScript('window.__electronVOT && window.__electronVOT.status()').catch(() => null);
    if (s && !s.voice) {
      tab.vot.note = 'В Windows нет русского голоса — показываю перевод субтитрами. Добавить голос: Параметры → Время и язык → Речь → Добавить голоса → Русский.';
      toast(' Нет русского голоса в Windows — перевод показан субтитрами', 7000);
    } else if (s) tab.vot.note = `Голос: ${s.voice} · фраз: ${s.cues}`;
    renderVotPop();
  }, 1500);
}
function votStop(tab) {
  if (!tab || !tab.vot) return;
  tab.view.executeJavaScript('window.__electronVOT && window.__electronVOT.stop()').catch(() => {});
  tab.vot = null; renderVotBtn(); renderVotPop();
}
function votSetOpts() {
  const tab = active();
  if (tab && tab.vot && tab.vot.state === 'on') {
    tab.view.executeJavaScript(`window.__electronVOT && window.__electronVOT.setOpts(${JSON.stringify(votPrefs)})`).catch(() => {});
  }
  nova.setData({ votPrefs: { ...votPrefs } });
}
$('vot-btn').onclick = (e) => {
  e.stopPropagation();
  if (!$('vot-pop').classList.contains('hidden')) { $('vot-pop').classList.add('hidden'); return; }
  closePops('vot-pop'); $('vot-pop').classList.remove('hidden'); renderVotPop();
};
$('vot-toggle').onclick = () => { const t = active(); if (!t) return; t.vot && t.vot.state === 'on' ? votStop(t) : votStart(t); };
$('vot-voice').onchange = (e) => { votPrefs.voice = e.target.checked; votSetOpts(); };
$('vot-subs').onchange = (e) => { votPrefs.subs = e.target.checked; votSetOpts(); };
$('vot-duck').oninput = (e) => { votPrefs.duck = Number(e.target.value) / 100; };
$('vot-duck').onchange = () => votSetOpts();

/* ---------- Перенос списка серверов ---------- */
$('vpn-export').onclick = async () => {
  const r = await nova.vpn.exportList();
  if (r.ok) toast('Список серверов сохранён: ' + escapeHtml(r.path), 6000);
};
$('vpn-import').onclick = async () => {
  const r = await nova.vpn.importList();
  if (r.view) renderVpn(r.view);
  if (r.ok) toast(`Загружено серверов: ${r.added}` + (r.errors?.length ? ' (часть с ошибками)' : ''));
  else if (r.error) toast(' ' + escapeHtml(r.error), 6000);
};


/* ---------- Автозаполнение логинов ---------- */
function renderAutofillKey() {
  const tab = active();
  const af = tab && tab.autofill;
  const has = af && af.matches && af.matches.length > 0;
  $('autofill-key').classList.toggle('hidden', !has);
  $('autofill-key').classList.toggle('on', !!has);
  if ($('autofill-pop').classList.contains('hidden')) return;
}
nova.pw.onAvail((d) => {
  const tab = state.tabs.find((t) => t.wcId === d.wcId);
  if (!tab) return;
  tab.autofill = { host: d.host, matches: d.matches };
  if (tab.id === state.activeId) renderAutofillKey();
});
$('autofill-key').onclick = async (e) => {
  e.stopPropagation();
  const tab = active();
  const af = tab && tab.autofill;
  if (!af || !af.matches.length) return;
  if (af.matches.length === 1) { await nova.pw.fill(tab.wcId, af.matches[0].id); toast(' Данные для входа подставлены'); return; }
  const pop = $('autofill-pop');
  pop.innerHTML = '<div class="af-head">Выберите аккаунт для ' + escapeHtml(af.host) + '</div>' +
    af.matches.map((m) => `<div class="af-row" data-id="${m.id}"> <b>${escapeHtml(m.username || '(без логина)')}</b></div>`).join('');
  pop.querySelectorAll('.af-row').forEach((r) => r.onclick = async () => {
    pop.classList.add('hidden');
    await nova.pw.fill(tab.wcId, r.dataset.id);
    toast(' Данные для входа подставлены');
  });
  const rect = $('autofill-key').getBoundingClientRect();
  pop.style.top = (rect.bottom + 6) + 'px';
  pop.style.right = (window.innerWidth - rect.right) + 'px';
  pop.classList.remove('hidden');
};

/* ---------- Пароли ---------- */
let pwCache = { items: [] };
async function openPasswords() {
  $('vpn-panel').classList.add('hidden'); $('import-panel').classList.add('hidden'); closePops();
  pwCache = await nova.pw.list();
  $('pw-search').value = '';
  $('pw-warn').classList.toggle('hidden', pwCache.available);
  $('pw-warn').textContent = pwCache.available ? '' : 'Системное шифрование недоступно. Сохранение и автозаполнение паролей отключены.';
  $('pw-panel').classList.remove('hidden');
  renderPwList();
}
function renderPwList() {
  const q = $('pw-search').value.toLowerCase();
  const list = $('pw-list');
  const items = pwCache.items.filter((i) => (i.host + i.username).toLowerCase().includes(q));
  list.innerHTML = items.length ? '' : '<li class="empty">' + (pwCache.items.length ? 'Ничего не найдено' : 'Пока нет сохранённых паролей. Импортируйте их из CSV.') + '</li>';
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = `<img src="${faviconFor('https://' + it.host)}" onerror="this.style.visibility='hidden'">
      <div class="meta"><div>${escapeHtml(it.host)}</div><small>${escapeHtml(it.username || '—')}</small></div>
      <button class="pw-act" data-a="copy-user" title="Копировать логин"></button>
      <button class="pw-act" data-a="copy-pass" title="Копировать пароль"></button>
      <button class="pw-act" data-a="del" title="Удалить">${icon("close")}</button>`;
    li.querySelector('[data-a=copy-user]').onclick = () => { navigator.clipboard.writeText(it.username || ''); toast('Логин скопирован'); };
    li.querySelector('[data-a=copy-pass]').onclick = async () => { const pw = await nova.pw.reveal(it.id); navigator.clipboard.writeText(pw); toast('Пароль скопирован в буфер'); };
    li.querySelector('[data-a=del]').onclick = async () => { pwCache = await nova.pw.remove(it.id); renderPwList(); };
    list.appendChild(li);
  }
}
$('pw-close').onclick = () => $('pw-panel').classList.add('hidden');
$('pw-search').addEventListener('input', renderPwList);
$('pw-import').onclick = async () => {
  const r = await nova.pw.importCsv();
  if (r.canceled) return;
  if (!r.ok) { toast(' ' + escapeHtml(r.error), 6000); return; }
  pwCache = r.list;
  renderPwList();
  toast(`Импортировано: ${r.added}` + (r.updated ? `, обновлено: ${r.updated}` : '') + (r.encrypted ? '' : ' (без шифрования)'));
};
$('pw-export').onclick = async () => { const r = await nova.pw.exportCsv(); if (r.ok) toast('Пароли сохранены: ' + escapeHtml(r.path), 6000); };
$('pw-add-btn').onclick = async () => {
  const result=await browserForm({title:'Сохранить пароль',fields:[{name:'url',label:'Сайт',placeholder:'https://example.com',required:true},{name:'username',label:'Логин'},{name:'password',label:'Пароль',type:'password'}]});if(!result)return;
  const {url,username,password}=result;
  const r = await nova.pw.add({ url, username, password });
  if (r.ok) { pwCache = r.list; renderPwList(); toast('Добавлено'); } else toast(' ' + escapeHtml(r.error), 5000);
};

/* ---------- Импорт из другого браузера ---------- */
async function openImport() {
  $('vpn-panel').classList.add('hidden'); $('pw-panel').classList.add('hidden'); closePops();
  $('import-panel').classList.remove('hidden');
  const list = $('import-list');
  list.innerHTML = '<div class="imp-empty">Ищу установленные браузеры…</div>';
  const found = await nova.importer.detect();
  if (!found.length) { list.innerHTML = '<div class="imp-empty">Другие браузеры не найдены. Можно перенести пароли через CSV (ниже).</div>'; return; }
  list.innerHTML = '';
  const ICON = { 'Google Chrome': '', 'Microsoft Edge': '', 'Brave': '', 'Яндекс Браузер': 'Я', 'Mozilla Firefox': '', 'Vivaldi': '', 'Opera': 'O', 'Opera GX': '' };
  for (const b of found) {
    const row = document.createElement('div');
    row.className = 'imp-row';
    const parts = [b.has.bookmarks && 'закладки', b.has.history && 'история'].filter(Boolean);
    row.innerHTML = `<div class="ic">${ICON[b.browser] || icon('public')}</div>
      <div class="meta"><div>${escapeHtml(b.browser)}</div><small>${escapeHtml(b.profile)} · ${parts.join(', ')}</small></div>
      <button>Импорт</button>`;
    row.querySelector('button').onclick = async (e) => {
      const btn = e.target; btn.disabled = true; btn.textContent = 'Импорт…';
      const r = await nova.importer.run(b.id, b.has);
      if (r.ok) {
        toast(`Из ${b.browser}: +${r.added.bookmarks} закладок, +${r.added.history} в истории`, 6000);
        state.data = await nova.getData(); renderBookmarks();
        btn.textContent = 'Готово';
      } else { btn.disabled = false; btn.textContent = 'Импорт'; toast(' ' + escapeHtml(r.error), 6000); }
    };
    list.appendChild(row);
  }
}
$('import-close').onclick = () => $('import-panel').classList.add('hidden');
$('import-pw-csv').onclick = async () => {
  const r = await nova.pw.importCsv();
  if (r.canceled) return;
  if (!r.ok) { toast(' ' + escapeHtml(r.error), 6000); return; }
  toast(`Пароли импортированы: ${r.added}` + (r.encrypted ? '' : ' (без шифрования)'), 6000);
};

/* ---------- Старт ---------- */
/* ---------- Тема оформления ---------- */
function applyTheme(theme) {
  const t = ['light','dark','red'].includes(theme) ? theme : 'red';
  document.documentElement.dataset.theme = t;
  for (const b of document.querySelectorAll('#theme-seg button')) b.classList.toggle('active', b.dataset.theme === t);
}
$('theme-seg').addEventListener('click', async (e) => {
  const b = e.target.closest('button[data-theme]');
  if (!b) return;
  applyTheme(b.dataset.theme);
  state.data = await nova.setData({ theme: b.dataset.theme });
  // обновить открытые вкладки «Новая вкладка», чтобы табло сменило тему
  for (const t of state.tabs) if (isNewTab(t.url)) { try { t.view.reload(); } catch {} }
});

(async function init() {
  state.data = await nova.getData();
  applyTheme(state.data.theme || 'light');
  Object.assign(votPrefs, state.data.votPrefs || {});
  $('engine').value = state.data.searchEngine || 'google';
  renderBookmarks();
  renderVpn(await nova.vpn.get());
  shieldUi.view = await nova.shield.get();
  for (const j of await nova.ytdl.list()) ytdlUi.jobs.set(j.id, j);
  createTab();
})();
