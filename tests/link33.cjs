'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
async function guardCases(){
 const {linkHealth}=await import('data:text/javascript;base64,'+fs.readFileSync('ui/live-health.js').toString('base64'));
 for(let n=0;n<2000;n++){
   const g=linkHealth(true,1);
   g.nativeOwner();
   for(let t=1;t<150000;t+=1000){
     g.status({repairV:1},t); g.picture(8,false,t);
     assert.equal(g.check(t),'','static native screens must stay connected');
   }
   const hold=linkHealth(true,150000,g.lastFrame());
   hold.picture(8,false,150010);
   assert.equal(hold.check(153000),'refresh');
   hold.picture(9,false,153123);
   assert.equal(hold.check(156000),'');
   const rtc=linkHealth(false,1);
   rtc.status({repairV:1},1);rtc.picture(5,true,1);rtc.picture(5,true,100);
   assert.equal(rtc.check(3000),'refresh');
   assert.equal(rtc.check(3800),'');
   assert.equal(rtc.check(6200),'decoder');
   assert.equal(rtc.check(7550),'probe');
   rtc.route(8000);rtc.status({repairV:1},8000);
   assert.equal(rtc.check(10500),'frozen');
   rtc.picture(6,true,10800);
   assert.equal(rtc.check(11600),'');
   rtc.route(23000);
   assert.equal(rtc.check(23000),'replace');
 }
 console.log('PASS 2000 foreground cycles, idle desktop, blind resume, bounded keyframes, control silence');
}

async function attempts(b){
 const {ctx,p,errors}=await open(b,720,780,true);
 try{
   await p.waitForFunction(()=>window.foldDeskLiveReady);
   await p.evaluate(()=>{
     const call=FoldDeskNative.call;
     window.owner=0;window.attempts=0;
     FoldDeskNative.call=(id,op,raw)=>{
       if(op==='turboConnect'){
         attempts++;
         const own=++owner;
         setTimeout(()=>foldDeskNativeReply(id,{supported:true,owner:own}),4);
       } else call(id,op,raw);
     };
     bg(false);
   });
   await ready(p);
   for(let i=1;i<=5;i++){
     await p.evaluate(()=>{foldDeskTurboMessage({type:'status',switch:'d'.repeat(32)},owner);foldDeskTurboClosed('broken',owner);});
     await p.waitForFunction(n=>attempts===n,i+1);await ready(p);
     await p.evaluate(()=>{foldDeskTurboClosed('old',owner-1);foldDeskTurboMessage({type:'error',message:'stale'},owner-1);});
     assert.equal(await p.locator('#app').getAttribute('data-status'),'connected');
   }
   await p.evaluate(()=>foldDeskTurboClosed('broken',owner));
   await delay(1200);
   assert.deepEqual(await p.evaluate(()=>[attempts,document.querySelector('#app').dataset.status]),[6,'error']);
   assert.deepEqual(errors,[]);
   console.log('PASS obsolete close/error ignored and early disconnect loop capped');
 }finally{await ctx.close();}
}
(async()=>{
 await guardCases();
 const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
 try{await attempts(b);}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
