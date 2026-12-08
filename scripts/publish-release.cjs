#!/usr/bin/env node
// Publish a complete draft atomically, after local signing/validation has succeeded.
const fs=require('fs'),path=require('path'),crypto=require('crypto'),{spawnSync}=require('child_process');
const {REPOSITORY,verifyManifest}=require('../src/update-core');const version=require('../package.json').version,tag='v'+version;
const directory=path.resolve(process.argv[2]||'release');const manifest=verifyManifest(fs.readFileSync(path.join(directory,'update.json'),'utf8'),fs.readFileSync(path.join(__dirname,'../src/ota-public.pem'),'utf8'));
if(manifest.version!==version)throw Error('Версия манифеста и исходников не совпала');
function gh(args){const result=spawnSync('gh',args,{encoding:'utf8',maxBuffer:2*1024*1024});if(result.status!==0)throw Error(result.stderr||'GitHub command failed');return result.stdout;}
(async()=>{
 for(const asset of Object.values(manifest.assets)){const file=path.join(directory,asset.name);if(fs.statSync(file).size!==asset.size)throw Error('Размер файла изменился: '+asset.name);const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);if(hash.digest('hex')!==asset.sha256)throw Error('Контрольная сумма изменилась: '+asset.name);}
 const files=[...Object.values(manifest.assets).map(asset=>asset.name),`MRX-${version}-mac-x64.dmg`,`MRX-${version}-sources.zip`,'update.json','SHA256SUMS.txt'].filter(name=>fs.existsSync(path.join(directory,name))); 
 gh(['release','create',tag,'--repo',REPOSITORY,'--draft','--verify-tag','--title','MRX '+version,'--notes-file',path.join(directory,'RELEASE-NOTES.txt')]);
 try{
  gh(['release','upload',tag,'--repo',REPOSITORY,...files.map(name=>path.join(directory,name))]);
  const release=JSON.parse(gh(['release','view',tag,'--repo',REPOSITORY,'--json','databaseId']));
  const remote=JSON.parse(gh(['api',`repos/${REPOSITORY}/releases/${release.databaseId}`]));
  for(const name of files){const asset=remote.assets.find(asset=>asset.name===name&&asset.state==='uploaded');if(!asset||asset.size!==fs.statSync(path.join(directory,name)).size)throw Error('GitHub upload incomplete: '+name);if(asset.digest){const hash=crypto.createHash('sha256');for await(const chunk of fs.createReadStream(path.join(directory,name)))hash.update(chunk);if(asset.digest!=='sha256:'+hash.digest('hex'))throw Error('GitHub digest mismatch: '+name);}}
  gh(['release','edit',tag,'--repo',REPOSITORY,'--draft=false','--latest']);console.log(`Published https://github.com/${REPOSITORY}/releases/tag/${tag}`);
 }catch(error){console.error('Release remains a draft; incomplete artifacts were not promoted to latest.');throw error;}
})().catch(error=>{console.error(error.message);process.exitCode=1;});
