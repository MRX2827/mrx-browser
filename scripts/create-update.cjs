#!/usr/bin/env node
// Signs a release manifest from final artifacts. Private keys are supplied locally, never committed.
const fs=require('fs'),path=require('path'),crypto=require('crypto');const {REPOSITORY,verifyManifest}=require('../src/update-core');
const directory=path.resolve(process.argv[2]||'release');const version=require('../package.json').version;
const code=Number(fs.readFileSync(path.join(__dirname,'../android/app/build.gradle'),'utf8').match(/versionCode\s+(\d+)/)?.[1]);
const files={'android-arm64':`MRX-${version}-android-arm64.apk`,'mac-x64':`MRX-${version}-mac-x64.zip`,'win-x64':`MRX-${version}-win-x64.exe`,'win-portable':`MRX-${version}-portable.exe`};
const privateFile=process.env.MRX_OTA_PRIVATE_KEY_FILE,passFile=process.env.MRX_OTA_PASSWORD_FILE;
if(!privateFile||!passFile)throw Error('Укажите MRX_OTA_PRIVATE_KEY_FILE и MRX_OTA_PASSWORD_FILE из приватной резервной копии');
const publicKey=fs.readFileSync(path.join(__dirname,'../src/ota-public.pem'),'utf8');
const privateKey=crypto.createPrivateKey({key:fs.readFileSync(privateFile),passphrase:fs.readFileSync(passFile,'utf8').trim()});
const derived=crypto.createPublicKey(privateKey).export({type:'spki',format:'der'});if(!derived.equals(crypto.createPublicKey(publicKey).export({type:'spki',format:'der'})))throw Error('Этот приватный ключ не соответствует ключу установленного MRX');
(async()=>{
 const assets={};for(const [platform,name] of Object.entries(files)){const file=path.join(directory,name);const size=fs.statSync(file).size;const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);assets[platform]={name,url:`https://github.com/${REPOSITORY}/releases/download/v${version}/${name}`,size,sha256:hash.digest('hex')};}
 const notes=fs.readFileSync(path.join(directory,'RELEASE-NOTES.txt'),'utf8').trim();
 const manifest={schema:1,repository:REPOSITORY,version,androidVersionCode:code,publishedAt:new Date().toISOString(),notes,assets};
 const payload=Buffer.from(JSON.stringify(manifest));const envelope={schema:1,payload:payload.toString('base64'),signature:crypto.sign('RSA-SHA256',payload,privateKey).toString('base64')};verifyManifest(envelope,publicKey);
 fs.writeFileSync(path.join(directory,'update.json'),JSON.stringify(envelope,null,2)+'\n');
 const names=[...Object.values(files),`MRX-${version}-mac-x64.dmg`,`MRX-${version}-sources.zip`].filter(name=>fs.existsSync(path.join(directory,name)));names.push('update.json');
 const lines=[];for(const name of names){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(path.join(directory,name)))hash.update(chunk);lines.push(hash.digest('hex')+'  '+name);}
 fs.writeFileSync(path.join(directory,'SHA256SUMS.txt'),lines.join('\n')+'\n');console.log(`Signed MRX ${version}: ${Object.keys(assets).length} OTA platforms, ${names.length} checksums`);
})().catch(error=>{console.error(error.message);process.exitCode=1;});
