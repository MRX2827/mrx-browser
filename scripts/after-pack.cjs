// Apply PE resources before NSIS/portable archives are generated; no Wine required.
module.exports=async context=>{
  if(context.electronPlatformName!=='win32')return;
  const fs=require('fs');const path=require('path');const {execFileSync}=require('child_process');
  const wer=path.join(context.appOutDir,'electron_wer.dll');if(fs.existsSync(wer))fs.renameSync(wer,path.join(context.appOutDir,'MRX_wer.dll'));
  execFileSync(process.execPath,[path.join(__dirname,'set-exe-icon.js'),path.join(context.appOutDir,'MRX.exe'),path.join(__dirname,'../build/electron.ico'),context.packager.appInfo.version],{stdio:'inherit'});
};
