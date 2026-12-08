'use strict';
const {app,BrowserWindow,shell}=require('electron');
const EventEmitter=require('events'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {spawn,execFile}=require('child_process');const {promisify}=require('util');const execute=promisify(execFile);
const {writeJsonAtomic}=require('./runtime');const {MANIFEST_URL,verifyManifest,compareVersions,readLimited}=require('./update-core');
const PUBLIC_KEY=fs.readFileSync(path.join(__dirname,'ota-public.pem'),'utf8');
const DAY=86400000;
function shellQuote(value){return "'"+String(value).replace(/'/g,"'\\''")+"'";}
function macReplacementScript({pid,target,backup,staged,opener='/usr/bin/open'}) {
 if(!Number.isInteger(pid)||pid<=0)throw Error('Invalid updater PID');
 const open=`${shellQuote(opener)} -n ${shellQuote(target)}`;
 return `#!/bin/sh\nwhile kill -0 ${pid} 2>/dev/null; do sleep 0.2; done\nif mv ${shellQuote(target)} ${shellQuote(backup)}; then\n if mv ${shellQuote(staged)} ${shellQuote(target)}; then\n  ${open}\n else\n  mv ${shellQuote(backup)} ${shellQuote(target)}\n  ${open}\n fi\nelse\n ${open}\nfi\n`;
}
function platformKey(){if(process.platform==='darwin'&&process.arch==='x64')return 'mac-x64';if(process.platform==='win32'&&process.arch==='x64')return process.env.PORTABLE_EXECUTABLE_FILE?'win-portable':'win-x64';return null;}
class Updater extends EventEmitter {
 constructor({fetchSession,currentVersion=app.getVersion(),directory=path.join(app.getPath('userData'),'updates'),publicKey=PUBLIC_KEY,platform=platformKey(),fetch:customFetch,visible}={}){
  super();this.fetchSession=fetchSession;this.fetch=customFetch;this.currentVersion=currentVersion;this.directory=directory;this.publicKey=publicKey;this.platform=platform;this.visible=visible||(()=>BrowserWindow.getAllWindows().some(w=>w.isVisible()&&!w.isMinimized()));this.state={status:'idle',currentVersion};this.controller=null;this.manifest=null;this.file=null;this.closed=false;this.autoTimer=null;this.checkPromise=null;
  try{this.settings=JSON.parse(fs.readFileSync(path.join(directory,'settings.json'),'utf8'));}catch{this.settings={};}
 }
 view(){return {...this.state,currentVersion:this.currentVersion,version:this.manifest?.version,notes:this.manifest?.notes||'',size:this.manifest?.assets[this.platform]?.size||0,supported:!!this.platform,dismissedVersion:this.settings.dismissedVersion};}
 set(patch){if(this.closed)return;this.state={...this.state,...patch};this.emit('state',this.view());}
 saveSettings(patch){this.settings={...this.settings,...patch};writeJsonAtomic(path.join(this.directory,'settings.json'),this.settings);}
 request(url,signal){return this.fetch?this.fetch(url,{signal,cache:'no-store',credentials:'omit'}):this.fetchSession().fetch(url,{signal,cache:'no-store',credentials:'omit'});}
 maybeCheck(){if(this.closed||!this.platform||!this.visible()||this.autoTimer||Date.now()-(this.settings.checkedAt||0)<DAY)return;this.autoTimer=setTimeout(()=>{this.autoTimer=null;if(this.visible())this.check(false);},5000);this.autoTimer.unref?.();}
 async check(manual=true){
  if(this.checkPromise)return this.checkPromise;if(this.controller||this.closed)return this.view();
  this.checkPromise=this._check(manual).finally(()=>{this.checkPromise=null;});return this.checkPromise;
 }
 async _check(manual){
  if(!this.platform){this.set({status:'unsupported',message:'Для этой платформы пока нет сборки OTA'});return this.view();}
  const controller=new AbortController();this.controller=controller;this.set({status:'checking',message:'Проверяем новую версию…'});
  try{
   const response=await this.request(MANIFEST_URL,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]));const text=await readLimited(response);
   const manifest=verifyManifest(text,this.publicKey);if(!manifest.assets[this.platform])throw Error('Сборка для вашей платформы ещё не готова');
   if(controller.signal.aborted||this.closed)throw Error('Проверка отменена');
   this.manifest=manifest;await this.cleanup(manifest.version);this.saveSettings({checkedAt:Date.now()});
   if(compareVersions(manifest.version,this.currentVersion)<=0){this.file=null;this.set({status:'current',message:'У вас актуальная версия MRX'});}
   else{this.file=null;this.set({status:'available',percent:0,message:'Доступно обновление MRX'});}
  }catch(error){if(!controller.signal.aborted){try{this.saveSettings({checkedAt:Date.now()});}catch{}this.set({status:manual?'error':'idle',message:'Не удалось проверить обновления. Попробуйте позже.'});}}
  finally{if(this.controller===controller)this.controller=null;}
  return this.view();
 }
 dismiss(){if(this.manifest)this.saveSettings({dismissedVersion:this.manifest.version});this.emit('state',this.view());return this.view();}
 async download(){
  if(this.controller||this.closed||!this.manifest||compareVersions(this.manifest.version,this.currentVersion)<=0)return this.view();
  const asset=this.manifest.assets[this.platform];if(!asset)return this.view();
  const controller=new AbortController();this.controller=controller;this.file=null;const part=path.join(this.directory,asset.name+'.part'),target=path.join(this.directory,asset.name);let handle;
  this.set({status:'downloading',percent:0,received:0,message:'Загружаем обновление…'});
  try{
   fs.mkdirSync(this.directory,{recursive:true});handle=await fs.promises.open(part,'w',0o600);
   const response=await this.request(asset.url,AbortSignal.any([controller.signal,AbortSignal.timeout(30*60*1000)]));if(!response.ok)throw Error('Сервер не отдал файл');
   const digest=crypto.createHash('sha256');let received=0,last=0;
   for await(const chunk of response.body){if(controller.signal.aborted)throw Error('Загрузка отменена');const data=Buffer.from(chunk);received+=data.length;if(received>asset.size)throw Error('Размер файла не совпал');digest.update(data);let offset=0;while(offset<data.length){const {bytesWritten}=await handle.write(data,offset,data.length-offset);if(!bytesWritten)throw Error('Не удалось записать файл');offset+=bytesWritten;}
    if(Date.now()-last>=180){last=Date.now();this.set({percent:Math.round(received/asset.size*100),received});}
   }
   this.set({status:'verifying',percent:100,message:'Проверяем файл…'});await handle.close();handle=null;
   if(controller.signal.aborted||received!==asset.size||digest.digest('hex')!==asset.sha256)throw Error('Проверка файла не пройдена');
   if(fs.existsSync(target))await fs.promises.unlink(target);await fs.promises.rename(part,target);this.file=target;
   this.set({status:'ready',percent:100,received,message:'Обновление готово к установке'});
  }catch(error){this.file=null;this.set({status:controller.signal.aborted?'available':'error',percent:0,message:controller.signal.aborted?'Загрузка остановлена. Её можно запустить снова.':'Не удалось получить проверенный файл. Повторите загрузку.'});}
  finally{if(handle)await handle.close().catch(()=>{});await fs.promises.unlink(part).catch(()=>{});if(this.controller===controller)this.controller=null;}
  return this.view();
 }
 pause(){clearTimeout(this.autoTimer);this.autoTimer=null;this.controller?.abort();}
 async install(){
  if(this.closed||this.controller||this.state.status!=='ready'||!this.file||!this.manifest)return this.view();
  this.set({status:'installing',message:'Устанавливаем обновление…'});
  try{
   const asset=this.manifest.assets[this.platform],hash=crypto.createHash('sha256');let size=0;
   for await(const chunk of fs.createReadStream(this.file)){size+=chunk.length;hash.update(chunk);}if(size!==asset.size||hash.digest('hex')!==asset.sha256)throw Error('Файл изменился после загрузки');
   if(!app.isPackaged)throw Error('Установка доступна в собранном MRX');
   if(this.platform==='mac-x64')await this.installMac();else if(this.platform==='win-portable')await this.installPortable();else if(this.platform==='win-x64')await this.installWindows();else throw Error('Платформа не поддерживается');
   app.quit();
  }catch(error){this.set({status:'error',message:error.message==='Установка доступна в собранном MRX'?error.message:'Не удалось установить обновление. Скачайте установщик со страницы релиза.'});}
  return this.view();
 }
 async cleanup(latestVersion){
  let names;try{names=await fs.promises.readdir(this.directory);}catch{return;}
  for(const name of names){const match=/^MRX-(\d+\.\d+\.\d+)-[A-Za-z0-9.-]+\.(zip|exe)$/.exec(name);if(match&&compareVersions(match[1],latestVersion)<0)await fs.promises.unlink(path.join(this.directory,name)).catch(()=>{});}
 }
 async installMac(){
  const target=path.resolve(path.dirname(process.execPath),'../..');if(!target.endsWith('.app'))throw Error('Не найден пакет приложения');
  await fs.promises.access(path.dirname(target),fs.constants.W_OK);
  const names=(await execute('/usr/bin/unzip',['-Z1',this.file],{maxBuffer:2*1024*1024})).stdout.split('\n').filter(Boolean);
  if(!names.length||names.some(name=>!name.startsWith('MRX.app/')||name.split('/').includes('..')))throw Error('Неверный пакет Mac');
  const stage=await fs.promises.mkdtemp(path.join(this.directory,'install-'));await execute('/usr/bin/ditto',['-x','-k',this.file,stage]);
  const next=path.join(stage,'MRX.app'),plist=path.join(next,'Contents/Info.plist');
  const bundle=(await execute('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',plist])).stdout.trim();const version=(await execute('/usr/libexec/PlistBuddy',['-c','Print :CFBundleShortVersionString',plist])).stdout.trim();
  if(bundle!=='app.electron.browser'||version!==this.manifest.version)throw Error('Другой пакет приложения');
  const backup=target+'.previous',helper=path.join(stage,'install.sh'),log=path.join(this.directory,'install.log');
  if(fs.existsSync(backup)){
    const identity=(await execute('/usr/libexec/PlistBuddy',['-c','Print :CFBundleIdentifier',path.join(backup,'Contents/Info.plist')])).stdout.trim();
    if(identity!=='app.electron.browser')throw Error('Неизвестная резервная копия');
    await fs.promises.rm(backup,{recursive:true});
  }
  // Copy to the destination volume before quitting; the final replacement is a rename.
  const adjacent=target+'.update-'+crypto.randomUUID();await execute('/usr/bin/ditto',[next,adjacent]);
  const script=macReplacementScript({pid:process.pid,target,backup,staged:adjacent});
  await fs.promises.writeFile(helper,script,{mode:0o700});const fd=fs.openSync(log,'a',0o600);try{const child=spawn('/bin/sh',[helper],{detached:true,stdio:['ignore',fd,fd]});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();}finally{fs.closeSync(fd);}
 }
 async installWindows(){const file=fs.openSync(this.file,'r');const magic=Buffer.alloc(2);fs.readSync(file,magic,0,2,0);fs.closeSync(file);if(magic.toString()!=='MZ')throw Error('Неверный установщик');const child=spawn(this.file,['--updated','--force-run','/S'],{detached:true,stdio:'ignore',windowsHide:false});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();}
 async installPortable(){
  const target=process.env.PORTABLE_EXECUTABLE_FILE;if(!target||!path.isAbsolute(target)||!target.toLowerCase().endsWith('.exe'))throw Error('Не найден переносной MRX');
  const quote=value=>"'"+String(value).replace(/'/g,"''")+"'";const backup=target+'.previous';
  const code=`Wait-Process -Id ${process.pid} -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 300; try { Copy-Item -LiteralPath ${quote(target)} -Destination ${quote(backup)} -Force; Copy-Item -LiteralPath ${quote(this.file)} -Destination ${quote(target)} -Force; Start-Process -FilePath ${quote(target)} } catch { if(Test-Path -LiteralPath ${quote(backup)}) { Copy-Item -LiteralPath ${quote(backup)} -Destination ${quote(target)} -Force; Start-Process -FilePath ${quote(target)} } }`;
  const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{detached:true,stdio:'ignore',windowsHide:true});await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();
 }
 openRelease(){if(this.manifest)shell.openExternal(`https://github.com/MRX2827/mrx-browser/releases/tag/v${this.manifest.version}`);}
 close(){this.closed=true;this.pause();this.removeAllListeners();}
}
module.exports={Updater,platformKey,shellQuote,macReplacementScript};
