/**
 * Electron — плеер закадрового перевода. Функция целиком вставляется в страницу
 * видео (YouTube) через webview.executeJavaScript и работает там сама:
 * озвучивает фразы русским голосом Windows синхронно с видео, приглушает оригинал,
 * показывает субтитры. Управление снаружи — через window.__electronVOT.
 */
window.VOT_PLAYER = function votPlayer(cues, opts) {
  const W = window;
  if (W.__electronVOT) W.__electronVOT.stop();
  opts = Object.assign({ duck: 0.25, subs: true, voice: true }, opts || {});
  const synth = W.speechSynthesis;

  const video = () => document.querySelector('video.html5-main-video') || document.querySelector('video');
  const isAd = () => !!document.querySelector('#movie_player.ad-showing, .ad-showing');

  // ---------- голос ----------
  function pickVoice() {
    const vs = (synth ? synth.getVoices() : []).filter((v) => /^ru/i.test(v.lang));
    for (const re of [/natural|online|neural/i, /svetlana|dmitry|dariya|irina|pavel|milena|yuri|katya/i]) {
      const v = vs.find((x) => re.test(x.name));
      if (v) return v;
    }
    return vs[0] || null;
  }
  let voice = pickVoice();
  const onVoices=()=>{if(!voice)voice=pickVoice();};
  if(synth)synth.addEventListener?.('voiceschanged',onVoices);

  // ---------- субтитры поверх видео ----------
  const host = document.querySelector('#movie_player') || (video() && video().parentElement) || document.body;
  const box = document.createElement('div');
  box.id = 'electron-vot-sub';
  Object.assign(box.style, {
    position: 'absolute', left: '50%', bottom: '11%', transform: 'translateX(-50%)', zIndex: 60,
    maxWidth: '82%', padding: '6px 14px', borderRadius: '8px', background: 'rgba(8,10,20,.78)',
    color: '#fff', font: '600 clamp(14px, 2.1vw, 26px)/1.35 system-ui, "Segoe UI", sans-serif',
    textAlign: 'center', pointerEvents: 'none', display: 'none', textShadow: '0 1px 2px #000'
  });
  host.appendChild(box);

  const badge = document.createElement('div');
  badge.textContent = 'Перевод';
  Object.assign(badge.style, {
    position: 'absolute', top: '12px', left: '12px', zIndex: 61, padding: '4px 10px', borderRadius: '14px',
    background: 'rgba(109,92,255,.9)', color: '#fff', font: '600 12px system-ui, sans-serif', pointerEvents: 'none'
  });
  host.appendChild(badge);

  // ---------- приглушение оригинала ----------
  const st = { spoken: new Set(), base: null, ducked: false, ownChange: false, timer: null, stopped: false, current: null };
  function setVol(v) { const el = video(); if (!el) return; st.ownChange = true; el.volume = Math.max(0, Math.min(1, v)); setTimeout(() => { st.ownChange = false; }, 0); }
  function duck(on) {
    const el = video(); if (!el) return;
    if (st.base == null) st.base = el.volume;
    if (on && !st.ducked) { st.ducked = true; setVol(st.base * opts.duck); }
    else if (!on && st.ducked) { st.ducked = false; setVol(st.base); }
  }
  function onVolume() { const el = video(); if (!st.ownChange && !st.ducked && el) st.base = el.volume; }

  // ---------- речь ----------
  function fitRate(text, seconds) {
    const need = text.length / 14;
    return Math.min(1.9, Math.max(1, need / (Math.max(seconds, 0.4) * 0.95)));
  }
  function speak(c) {
    if (!opts.voice || !voice || !synth) return;
    const el = video();
    if (synth.speaking) {
      // предыдущая фраза сильно отстала — обрываем, чтобы не копилось отставание
      if (st.current && el && el.currentTime - st.current.end > 1.2) synth.cancel(); else if (synth.pending) synth.cancel();
    }
    const u = new SpeechSynthesisUtterance(c.text);
    u.voice = voice; u.lang = voice.lang;
    u.rate = Math.min(2.4, fitRate(c.text, c.end - c.start) * ((el && el.playbackRate) || 1));
    u.volume = 1;
    u.onstart = () => duck(true);
    u.onend = u.onerror = () => { if (!synth.speaking && !synth.pending) duck(false); };
    st.current = c;
    synth.speak(u);
  }

  function tick() {
    if (st.stopped || document.hidden) return;
    const el = video(); if (!el) return;
    if (isAd()) { box.style.display = 'none'; if (synth && synth.speaking) synth.cancel(); duck(false); return; }
    const t = el.currentTime;
    const c = cues.find((x) => t >= x.start - 0.15 && t < x.end);
    if (opts.subs && c) { if (box.textContent !== c.text) box.textContent = c.text; box.style.display = 'block'; }
    else box.style.display = 'none';
    if (c && !el.paused && !st.spoken.has(c.id)) { st.spoken.add(c.id); speak(c); }
  }
  function onSeek() {
    if (synth) synth.cancel(); duck(false);
    const t = (video() || {}).currentTime || 0;
    for (const c of cues) if (c.start >= t - 0.2) st.spoken.delete(c.id);
  }
  function onPause() { if (synth && synth.speaking) synth.pause(); }
  function onPlay() { if (synth && synth.paused) synth.resume(); }

  const el0 = video();
  const evs = { seeking: onSeek, pause: onPause, play: onPlay, volumechange: onVolume, timeupdate: tick };
  for (const [k, f] of Object.entries(evs)) el0 && el0.addEventListener(k, f);
  function visibility(){ clearInterval(st.timer);st.timer=null;if(document.hidden){synth?.cancel();duck(false);}else{tick();st.timer=setInterval(tick,150);} }
  document.addEventListener('visibilitychange',visibility);visibility();
  // начать с текущего места, не проговаривая уже прошедшее
  if (el0) for (const c of cues) if (c.end < el0.currentTime) st.spoken.add(c.id);

  W.__electronVOT = {
    stop() {
      st.stopped = true; clearInterval(st.timer);
      document.removeEventListener('visibilitychange',visibility);synth?.removeEventListener?.('voiceschanged',onVoices);
      for (const [k, f] of Object.entries(evs)) el0 && el0.removeEventListener(k, f);
      if (synth) synth.cancel(); duck(false);
      box.remove(); badge.remove();
      delete W.__electronVOT;
    },
    setOpts(o) { Object.assign(opts, o || {}); if (!opts.voice && synth) { synth.cancel(); duck(false); } tick(); },
    status() { return { voice: voice ? voice.name : null, cues: cues.length, spoken: st.spoken.size }; }
  };
  return { voice: voice ? voice.name : null, cues: cues.length };
};
