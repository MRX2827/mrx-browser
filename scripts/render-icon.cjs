const {app,BrowserWindow,nativeImage}=require('electron');const fs=require('fs'),path=require('path');
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,width:1024,height:1024,frame:false,transparent:true,backgroundColor:"#00000000",webPreferences:{offscreen:true,contextIsolation:true,sandbox:true}});
 await win.loadURL('data:text/html,'+encodeURIComponent('<style>html,body{margin:0;width:1024px;height:1024px;overflow:hidden;background:transparent}svg{width:1024px;height:1024px}</style>'+fs.readFileSync(path.join(__dirname,'../assets/mrx.svg'),'utf8')));
 await new Promise(r=>setTimeout(r,300));const picture=await win.webContents.capturePage();const full=picture.resize({width:1024,height:1024});
 if(full.toBitmap()[3]!==0)throw new Error('Icon corner is not transparent');
 fs.writeFileSync(path.join(__dirname,'../assets/icon.png'),full.toPNG());fs.writeFileSync(path.join(__dirname,'../src/logo.png'),full.resize({width:256,height:256}).toPNG());
 const sizes=[16,32,48,64,128,256],images=sizes.map(size=>full.resize({width:size,height:size}).toPNG());const header=Buffer.alloc(6+sizes.length*16);header.writeUInt16LE(1,2);header.writeUInt16LE(sizes.length,4);let offset=header.length;
 sizes.forEach((size,i)=>{const p=6+i*16;header[p]=header[p+1]=size===256?0:size;header.writeUInt16LE(1,p+4);header.writeUInt16LE(32,p+6);header.writeUInt32LE(images[i].length,p+8);header.writeUInt32LE(offset,p+12);offset+=images[i].length;});
 fs.writeFileSync(path.join(__dirname,'../build/electron.ico'),Buffer.concat([header,...images]));win.destroy();app.exit(0);
}).catch(error=>{console.error(error);app.exit(1);});
