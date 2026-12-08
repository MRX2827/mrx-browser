/**
 * Electron — перевод видео: разбор субтитров YouTube (json3) в фразы для озвучки.
 * Модуль без Electron, чтобы его можно было тестировать в Node.
 */

/** «[Музыка]», «[Аплодисменты]», «♪♪» — не озвучиваем */
const NOISE = /^[\s[\](){}♪♫\-–—.…*]*(музыка|аплодисменты|смех|music|applause|laughter|звук|шум|неразборчиво)?[\s[\](){}♪♫\-–—.…*]*$/i;

function cleanText(t) {
  return String(t || '')
    .replace(/\[[^\]]*\]/g, ' ')        // [Музыка]
    .replace(/[♪♫]/g, ' ')
    .replace(/>>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** json3 → [{start, end, text}] (секунды) */
function parseJson3(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  const out = [];
  let prev = '';
  for (const ev of j.events || []) {
    if (!ev.segs || ev.tStartMs == null) continue;
    const raw = ev.segs.map((s) => s.utf8 || '').join('');
    const text = cleanText(raw);
    if (!text || NOISE.test(raw) || NOISE.test(text)) continue;
    if (text === prev) continue;                      // повторы в автосубтитрах
    const start = ev.tStartMs / 1000;
    const end = (ev.tStartMs + (ev.dDurationMs || 2000)) / 1000;
    out.push({ start, end, text });
    prev = text;
  }
  // перекрывающиеся строки: конец не позже начала следующей
  for (let i = 0; i < out.length - 1; i++) {
    if (out[i].end > out[i + 1].start) out[i].end = Math.max(out[i].start + 0.3, out[i + 1].start);
  }
  return out;
}

/** WebVTT → [{start, end, text}] (запасной формат, если нет json3) */
function parseVtt(text) {
  const ts = (s) => { const p = s.trim().split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
  const out = [];
  let prev = '';
  for (const block of String(text).replace(/\r/g, '').split(/\n\n+/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i === -1) continue;
    const [a, b] = lines[i].split('-->');
    const raw = lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '');
    const t = cleanText(raw);
    if (!t || NOISE.test(raw) || t === prev) continue;
    out.push({ start: ts(a), end: ts(b.trim().split(' ')[0]), text: t });
    prev = t;
  }
  return out;
}

/**
 * Склеить обрывки в фразы: так голос звучит естественно, а не по слову.
 * Склеиваем, пока нет конца предложения, паузы > 0.6 с и фраза не длиннее 12 с / 220 символов.
 */
function mergeCues(cues, { maxDur = 12, maxChars = 220, gap = 0.6 } = {}) {
  const out = [];
  let cur = null;
  for (const c of cues) {
    if (cur && c.start - cur.end <= gap && !/[.!?…»"]$/.test(cur.text) &&
        c.end - cur.start <= maxDur && (cur.text + ' ' + c.text).length <= maxChars) {
      cur.text += ' ' + c.text;
      cur.end = c.end;
    } else {
      if (cur) out.push(cur);
      cur = { ...c };
    }
  }
  if (cur) out.push(cur);
  return out.map((c, i) => ({ ...c, id: i }));
}

/** Скорость речи, чтобы фраза уложилась в своё окно (≈ 14 символов в секунду при rate=1) */
function fitRate(text, seconds, { cps = 14, min = 1, max = 1.9 } = {}) {
  const need = text.length / cps;
  if (!seconds || seconds <= 0) return max;
  return Math.min(max, Math.max(min, need / (seconds * 0.95)));
}

module.exports = { parseJson3, parseVtt, mergeCues, fitRate, cleanText };
