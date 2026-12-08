const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {visit,configStore,writeJsonAtomic,runWorker}=require('../src/runtime');
test('config reads once and only commits successfully persisted changes',()=>{
 let reads=0;const store=configStore({enabled:true},()=>{reads++;return {n:2};},value=>{if(value.n===3)throw Error('disk');});
 for(let i=0;i<1000;i++)assert.equal(store.get().n,2);
 assert.equal(reads,1);assert.throws(()=>store.patch({n:3}));assert.equal(store.get().n,2);
});
test('history ignores internal URLs, keeps separate visits, bounds growth',()=>{
 let history=visit([],{url:'https://a.test',title:'A'},100000);
 history=visit(history,{url:'https://a.test',title:'New'},100001);assert.equal(history.length,1);assert.equal(history[0].time,100000);
 history=visit(history,{url:'https://a.test'},140000);assert.equal(history.length,2);
 assert.equal(visit(history,{url:'file:///secret'}),history);
 for(let i=0;i<1600;i++)history=visit(history,{url:`https://a.test/${i}`},150000+i);
 assert.equal(history.length,1500);
});
test('atomic JSON replaces an existing document and leaves no temp file',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browser-store-'));
 try{const file=path.join(dir,'data.json');writeJsonAtomic(file,{old:1});writeJsonAtomic(file,{new:2});assert.deepEqual(JSON.parse(fs.readFileSync(file)),{new:2});assert.deepEqual(fs.readdirSync(dir),['data.json']);}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
});
test('worker exits without a message fail promptly; pending workers can be cancelled',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'browser-worker-'));
 try{const empty=path.join(dir,'empty.cjs'),hang=path.join(dir,'hang.cjs');fs.writeFileSync(empty,'');fs.writeFileSync(hang,'setInterval(()=>{},1000)');
 await assert.rejects(runWorker(empty,{}),/без результата/);
 const abort=new AbortController();const pending=runWorker(hang,{}, {signal:abort.signal});abort.abort();await assert.rejects(pending,/отменена/);
 await assert.rejects(runWorker(hang,{}, {timeoutMs:30}),/слишком много/);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
