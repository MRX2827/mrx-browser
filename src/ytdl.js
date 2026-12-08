/**
 * Nova — скачивание видео и музыки с YouTube через yt-dlp.
 *  • yt-dlp встроен в Nova (scripts/fetch-ytdlp.js);
 *  • ffmpeg (склейка видео+звука, MP3) скачивается сам при первом использовании;
 *  • JavaScript-движок для YouTube — Node, встроенный в сам Nova;
 *  • если включён VPN — скачивание идёт через него.
 */
const { app } = require('electron');
const { spawn, execFileSync } = require('child_process');
const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { resourceDir } = require('./paths');
const {Readable}=require('stream');
const {pipeline}=require('stream/promises');
function killChild(proc){
  if(!proc?.pid)return;
  try{if(process.platform==='win32'){const task=spawn('taskkill',['/pid',String(proc.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});task.on('error',()=>{try{proc.kill();}catch{}});task.unref();}
  else process.kill(-proc.pid,'SIGKILL');}catch{try{proc.kill('SIGKILL');}catch{}}
}

const OS = { win32: 'win', darwin: 'mac', linux: 'linux' }[process.platform] || process.platform;
const FFMPEG_ZIP = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip';

const MODES = {
  best: { label: 'Видео до 1080p', ffmpeg: true, args: ['-f', 'bv*[height<=1080]+ba/b[height<=1080]/b', '--merge-output-format', 'mp4'] },
  hd720: { label: 'Видео 720p', ffmpeg: true, args: ['-f', 'bv*[height<=720]+ba/b[height<=720]/b', '--merge-output-format', 'mp4'] },
  audio: { label: 'Музыка MP3', ffmpeg: true, args: ['-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0'] },
  quick: { label: 'Быстро 360p', ffmpeg: false, args: ['-f', 'b[ext=mp4]/b'] }
};

function friendlyError(text) {
  const t = String(text || '');
  if (/not a bot|Sign in to confirm/i.test(t)) return 'YouTube просит подтвердить, что вы не бот. Включите VPN или смените сервер и попробуйте снова.';
  if (/Private video|members-only|This video is private/i.test(t)) return 'Это приватное видео или только для спонсоров.';
  if (/age|confirm your age/i.test(t)) return 'Видео с ограничением по возрасту — без входа в аккаунт YouTube его не скачать.';
  if (/Unable to download|timed out|Connection|getaddrinfo|10060|10054/i.test(t)) return 'Нет связи с YouTube. Включите VPN и попробуйте ещё раз.';
  if (/Unsupported URL/i.test(t)) return 'По этой ссылке нет видео.';
  if (/ffmpeg/i.test(t)) return 'Не хватает компонента ffmpeg. Попробуйте режим «Быстро 360p».';
  const m = t.match(/ERROR:\s*(?:\[[^\]]+\]\s*)?(.+)/);
  return m ? m[1].slice(0, 220) : 'Не удалось скачать видео';
}

class Downloader extends EventEmitter {
  constructor({ vpn, fetchSession }) {
    super();
    this.vpn = vpn;
    this.fetchSession = fetchSession;
    this.jobs = new Map();
    this.procs = new Map();
    this.ffmpegJob = null;
    this.closed=false;this.downloadAbort=new AbortController();
  }

  /* ---------- Пути ---------- */
  ytdlpPath() {
    const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
    const dir = resourceDir('ytdlp', path.join(__dirname, '..', 'bin', `ytdlp-${OS}-${process.arch}`));
    return path.join(dir, exe);
  }
  ffmpegDir() { return path.join(app.getPath('userData'), 'ffmpeg'); }
  ffmpegLocation() {
    const bundled = resourceDir('ffmpeg', path.join(__dirname, '..', 'bin', `ffmpeg-${OS}-${process.arch}`));
    if (fs.existsSync(path.join(bundled, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))) return bundled;
    const own = path.join(this.ffmpegDir(), process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (fs.existsSync(own)) return this.ffmpegDir();
    if (process.platform !== 'win32') {
      try { return path.dirname(execFileSync('which', ['ffmpeg']).toString().trim()); } catch {}
    }
    return null;
  }
  outDir() { return path.join(app.getPath('downloads'), 'MRX'); }

  /* ---------- Список ---------- */
  list() { return [...this.jobs.values()].sort((a, b) => b.created - a.created); }
  update(job, patch) {
    if(this.closed || (job.status==='canceled' && patch.status!=='canceled'))return;
    Object.assign(job, patch);
    this.emit('update', { ...job });
  }

  /** Прокси для yt-dlp: через VPN, если он работает */
  proxyArgs() {
    if (this.vpn.isOn() && this.vpn.proxyRules?.startsWith('socks5://')) return ['--proxy', this.vpn.proxyRules.replace('socks5://', 'socks5h://')];
    if (this.vpn.isOn() && this.vpn.proxyRules?.startsWith('http://')) return ['--proxy', this.vpn.proxyRules];
    const c = this.vpn.cfg;
    if (c.enabled && c.killSwitch) throw new Error('VPN включён, но не подключён (kill switch). Дождитесь подключения VPN.');
    return [];
  }

  /* ---------- ffmpeg ---------- */
  async ensureFfmpeg(job) {
    if (this.ffmpegLocation()) return;
    if (process.platform !== 'win32') {
      throw new Error('Для этого режима нужен ffmpeg. Установите его (brew install ffmpeg / sudo apt install ffmpeg) или выберите «Быстро 360p».');
    }
    if (!this.ffmpegJob) {
      this.ffmpegJob = this.downloadFfmpeg((pct) => {
        for (const j of this.jobs.values()) if (j.status === 'ffmpeg') this.update(j, { pct });
      }).finally(() => { this.ffmpegJob = null; });
    }
    this.update(job, { status: 'ffmpeg', pct: 0 });
    await this.ffmpegJob;
  }

  async downloadFfmpeg(onPct) {
    const signal=AbortSignal.any([this.downloadAbort.signal,AbortSignal.timeout(15*60*1000)]);
    const res = await this.fetchSession().fetch(FFMPEG_ZIP,{signal});
    if(!res.ok)throw new Error(`Не удалось скачать ffmpeg (GitHub ответил ${res.status})`);
    const total=Number(res.headers.get('content-length'))||0;
    const archive=path.join(app.getPath('temp'),`electron-ffmpeg-${crypto.randomUUID()}.zip`);
    let got=0,last=-1,zip;
    try{
      const stream=Readable.fromWeb(res.body);
      stream.on('data',chunk=>{got+=chunk.length;const pct=total?Math.floor(got/total*100):0;if(pct!==last){last=pct;onPct(pct);}});
      await pipeline(stream,fs.createWriteStream(archive),{signal});
      const AdmZip=require('adm-zip');zip=new AdmZip(archive);
    }finally{fs.rmSync(archive,{force:true});}
    const dir = this.ffmpegDir();
    const tmp = dir + '.part';
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.mkdirSync(tmp, { recursive: true });
    for (const e of zip.getEntries()) {
      const name = e.entryName.split('/').pop();
      if (!/\/bin\//.test(e.entryName) || !name || name === 'ffplay.exe') continue;
      fs.writeFileSync(path.join(tmp, name), e.getData());
    }
    if (!fs.existsSync(path.join(tmp, 'ffmpeg.exe'))) throw new Error('В архиве ffmpeg нет ffmpeg.exe');
    fs.rmSync(dir, { recursive: true, force: true });
    fs.renameSync(tmp, dir);
  }

  /* ---------- Скачивание ---------- */
  async start(url, mode = 'best') {
    if(this.closed)throw new Error('Браузер закрыт');
    if(!/^https?:\/\//i.test(String(url)))throw new Error('Нужна ссылка HTTP(S)');
    if([...this.jobs.values()].filter(j=>['queued','ffmpeg','downloading','processing'].includes(j.status)).length>=3)throw new Error('Уже идут три загрузки. Дождитесь завершения.');
    if(this.jobs.size>=100)for(const [id,j] of this.jobs){if(['done','error','canceled'].includes(j.status)){this.jobs.delete(id);break;}}
    const m = MODES[mode] || MODES.best;
    const job = {
      id: crypto.randomUUID(), url, mode, modeLabel: m.label, title: '', status: 'queued',
      pct: 0, speed: '', eta: '', file: null, error: null, created: Date.now()
    };
    this.jobs.set(job.id, job);
    this.update(job, {});
    this.run(job, m).catch((e) => this.update(job, { status: 'error', error: e.message }));
    return { ...job };
  }

  async run(job, m) {
    const bin = this.ytdlpPath();
    if (!fs.existsSync(bin)) throw new Error('Компонент yt-dlp не найден. Переустановите Nova.');
    if (m.ffmpeg) await this.ensureFfmpeg(job);
    if (this.closed || job.status === 'canceled') return;
    const proxy=this.proxyArgs();

    fs.mkdirSync(this.outDir(), { recursive: true });
    const args = [
      ...m.args,
      ...proxy,
      '--js-runtimes', `node:${process.execPath}`,
      '--no-playlist', '--no-mtime', '--restrict-filenames', '--windows-filenames',
      '-P', this.outDir(),
      '-o', '%(title).120B [%(id)s].%(ext)s',
      '--newline', '--progress',
      '--progress-template', 'download:NOVA|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
      '--print', 'before_dl:TITLE|%(title)s',
      '--print', 'after_move:FILE|%(filepath)s',
      '--no-simulate'
    ];
    const ff = this.ffmpegLocation();
    if (ff) args.push('--ffmpeg-location', ff);
    args.push('--', job.url);

    this.update(job, { status: 'downloading', pct: 0 });
    const proc = spawn(bin, args, {
      windowsHide: true, detached:process.platform!=='win32',
      // yt-dlp запускает Nova как Node для расшифровки YouTube
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
    });
    this.procs.set(job.id, proc);
    let errText = '';
    let buf = '';
    const onLine = (line) => {
      if (line.startsWith('NOVA|')) {
        const [, pct, speed, eta] = line.split('|');
        const p = parseFloat(pct);
        this.update(job, { pct: isNaN(p) ? job.pct : p, speed: (speed || '').trim(), eta: (eta || '').trim() });
      } else if (line.startsWith('TITLE|')) {
        this.update(job, { title: line.slice(6) });
      } else if (line.startsWith('FILE|')) {
        this.update(job, { file: line.slice(5) });
      } else if (/\[(Merger|ExtractAudio|VideoConvertor)\]/.test(line)) {
        this.update(job, { status: 'processing' });
      }
    };
    proc.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop();
      lines.forEach(onLine);
    });
    proc.stderr.on('data', (d) => { errText += d.toString('utf8'); errText = errText.slice(-4000); });

    const code = await new Promise((resolve) => {
      proc.on('error', (e) => { errText += e.message; resolve(-1); });
      proc.on('exit', resolve);
    });
    if (buf) onLine(buf);
    this.procs.delete(job.id);
    if (job.status === 'canceled') return;
    if (code === 0 && job.file) this.update(job, { status: 'done', pct: 100 });
    else this.update(job, { status: 'error', error: friendlyError(errText) });
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return;
    this.update(job, { status: 'canceled' });
    const p = this.procs.get(id);
    if (p) killChild(p);
  }

  killAll() {this.closed=true;this.downloadAbort.abort();for(const p of this.procs.values())killChild(p);this.procs.clear();}

  /**
   * Русские субтитры для перевода видео: ручные, если есть, иначе автоматический
   * перевод YouTube. Возвращает { lang, cues } или бросает понятную ошибку.
   */
  async translationSubs(url, lang = 'ru') {
    if(this.closed)throw new Error('Браузер закрыт');
    const bin = this.ytdlpPath();
    if (!fs.existsSync(bin)) throw new Error('Компонент yt-dlp не найден. Переустановите Electron.');
    const { parseJson3, parseVtt, mergeCues } = require('./vot');
    const tmp = fs.mkdtempSync(path.join(app.getPath('temp'), 'electron-vot-'));
    try {
      const args = [
        ...this.proxyArgs(),
        '--js-runtimes', `node:${process.execPath}`,
        '--skip-download', '--no-playlist', '--no-simulate',
        '--write-subs', '--write-auto-subs', '--sub-langs', `${lang},${lang}-orig`, '--sub-format', 'json3/vtt/best',
        '--print', 'LANG|%(language)s',
        '-o', path.join(tmp, 's.%(ext)s'),
        '--', url
      ];
      const { code, out, err } = await new Promise((resolve) => {
        const p = spawn(bin, args, {
          windowsHide: true, detached:process.platform!=='win32',
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' }
        });
        const id=crypto.randomUUID();this.procs.set(id,p);
        const timer=setTimeout(()=>killChild(p),120000);timer.unref?.();
        p.once('close',()=>{clearTimeout(timer);this.procs.delete(id);});
        let out = '', err = '';
        p.stdout.on('data', (d) => { out=(out+d).slice(-16384); });
        p.stderr.on('data', (d) => { err += d; err = err.slice(-4000); });
        p.on('error', (e) => resolve({ code: -1, out, err: err + e.message }));
        p.on('exit', (code) => resolve({ code, out, err }));
      });
      const srcLang = ((out.match(/LANG\|(\S+)/) || [])[1] || '').toLowerCase();
      if (srcLang && srcLang !== 'na' && srcLang.startsWith(lang)) {
        throw new Error('Видео уже на русском — переводить не нужно.');
      }
      const files = fs.readdirSync(tmp).filter((f) => /\.(json3|vtt)$/.test(f));
      // ручные русские субтитры (s.ru.*) в приоритете перед автопереводом (s.ru-orig.* и т.п.)
      const file = files.find((f) => f === `s.${lang}.json3`) || files.find((f) => f === `s.${lang}.vtt`) || files[0];
      if (!file) {
        if (code !== 0) throw new Error(friendlyError(err));
        throw new Error('У этого видео нет субтитров, поэтому перевести его нельзя.');
      }
      const raw = fs.readFileSync(path.join(tmp, file), 'utf8');
      const cues = mergeCues(file.endsWith('.vtt') ? parseVtt(raw) : parseJson3(raw));
      if (!cues.length) throw new Error('Субтитры пустые — перевести видео не получится.');
      return { lang, srcLang: srcLang || null, cues };
    } finally {
      fs.rm(tmp, { recursive: true, force: true }, () => {});
    }
  }

  info() {
    return { ready: fs.existsSync(this.ytdlpPath()), ffmpeg: !!this.ffmpegLocation(), modes: Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.label])) };
  }
}

module.exports = { Downloader, MODES, friendlyError };
