'use strict';
const crypto=require('crypto');
const REPOSITORY='MRX2827/mrx-browser';
const MANIFEST_URL=`https://github.com/${REPOSITORY}/releases/latest/download/update.json`;
const MAX_MANIFEST=256*1024;
const PLATFORMS={'android-arm64':'.apk','mac-x64':'.zip','win-x64':'.exe','win-portable':'.exe'};
function versionParts(value){if(typeof value!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value))throw Error('Неверная версия обновления');return value.split('.').map(Number);}
function compareVersions(a,b){const x=versionParts(a),y=versionParts(b);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]>y[i]?1:-1;return 0;}
function base64(value,max){if(typeof value!=='string'||value.length>max*2||value.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(value))throw Error('Повреждён манифест обновления');const bytes=Buffer.from(value,'base64');if(bytes.length>max)throw Error('Манифест слишком большой');return bytes;}
function verifyManifest(envelope,publicKey){
 if(typeof envelope==='string'){if(Buffer.byteLength(envelope)>MAX_MANIFEST)throw Error('Манифест слишком большой');envelope=JSON.parse(envelope);}
 if(!envelope||envelope.schema!==1)throw Error('Формат обновления не поддерживается');
 const payload=base64(envelope.payload,MAX_MANIFEST),signature=base64(envelope.signature,1024);
 if(!crypto.verify('RSA-SHA256',payload,publicKey,signature))throw Error('Подлинность обновления не подтверждена');
 const manifest=JSON.parse(payload.toString('utf8'));versionParts(manifest.version);
 if(manifest.schema!==1||manifest.repository!==REPOSITORY||!manifest.assets||typeof manifest.assets!=='object')throw Error('Неверные сведения об обновлении');
 if(!Number.isSafeInteger(manifest.androidVersionCode)||manifest.androidVersionCode<=0)throw Error('Неверная версия Android');
 if(typeof manifest.notes!=='string'||manifest.notes.length>12000)throw Error('Описание обновления слишком большое');
 for(const [platform,asset] of Object.entries(manifest.assets)){
  if(!PLATFORMS[platform]||!asset||typeof asset.name!=='string'||!/^MRX-[A-Za-z0-9.-]+$/.test(asset.name)||!asset.name.startsWith(`MRX-${manifest.version}-`)||!asset.name.endsWith(PLATFORMS[platform]))throw Error('Неверный файл обновления');
  if(!Number.isSafeInteger(asset.size)||asset.size<=0||asset.size>2*1024**3||typeof asset.sha256!=='string'||!/^[a-f0-9]{64}$/.test(asset.sha256))throw Error('Неверная контрольная сумма обновления');
  const expected=`https://github.com/${REPOSITORY}/releases/download/v${manifest.version}/${asset.name}`;
  if(asset.url!==expected)throw Error('Неверный источник обновления');
 }
 return manifest;
}
async function readLimited(response,max=MAX_MANIFEST){if(!response.ok)throw Error(`Сервер обновлений недоступен (${response.status})`);if(Number(response.headers?.get('content-length'))>max)throw Error('Ответ слишком большой');const parts=[];let length=0;for await(const part of response.body){length+=part.length;if(length>max)throw Error('Ответ слишком большой');parts.push(Buffer.from(part));}return Buffer.concat(parts).toString('utf8');}
module.exports={REPOSITORY,MANIFEST_URL,MAX_MANIFEST,compareVersions,verifyManifest,readLimited};
