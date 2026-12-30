'use strict';
// Offline Android bridge fixture. Use a separate screenshot folder for this test.
const {open,ready,waiting,talking}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const path=require('node:path'),assert=require('node:assert/strict'),fs=require('node:fs'),dir=path.dirname(process.argv[2]);
const shot=(p,name)=>p.screenshot({path:path.join(dir,name+'.png')});
(async()=>{const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
try{
await Promise.all([320,360,400,560,720,820].map(async w=>{
 const {p,ctx,errors}=await open(b,w,w===820?378:780);await ready(p); await p.evaluate(()=>stat(false,{standbyV:1}));
 await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-sound').click();await p.locator('#fd-voice-auto').click();await waiting(p);await p.locator('#fdl-drawer-close').click();await delay(230);
 let bar=p.locator('.topbar'),pill=p.locator('#fdl-mic-pill');
 assert.equal(await pill.getAttribute('data-mic'),'armed');
 const checkBar=async suffix=>{
   const rects=await bar.locator('.topbar-left>*,.topbar-actions>*').evaluateAll(nodes=>nodes.filter(el=>el.offsetWidth).map(el=>{
     const r=el.getBoundingClientRect();return [el.id||el.className,r.left,r.right,r.y+r.height/2,r.height];
   }));
   assert.equal(rects[0][0],'status-pill');assert.equal(rects[1][0],'fdl-mic-pill');assert.ok(rects[1][4]>=40);
   assert.ok(rects.every(([id,l,r,y],i)=>l>=0&&r<=w&&Math.abs(y-rects[0][3])<2&&(!i||rects[i-1][2]<=l)));
   await bar.screenshot({path:path.join(dir,'mic-'+w+suffix+'.png')});
 };
 await checkBar('');
 assert.equal(await pill.locator('.fdl-mic-pill-action').isVisible(),w>340);
 await p.evaluate(()=>stat(true,{standbyV:1}));await talking(p);
 await delay(1120);assert.match(await p.locator('.fdl-mic-clock').innerText(),/0:0[1-9]/);
 assert.equal(await p.locator('.fdl-mic-clock').isVisible(),w>=560);
 assert.equal(await p.locator('.fdl-mic-eq-bar:visible').count(),3);
 await checkBar('-sending');
 await p.emulateMedia({reducedMotion:'reduce'});
 await delay(160);
 assert.deepEqual(await p.evaluate(()=>document.getAnimations().filter(a=>a.effect.getTiming().iterations===Infinity).map(a=>a.animationName)),[]);
 await p.evaluate(()=>stat(false,{standbyV:1,localSilenced:true}));
 await p.waitForSelector('#fdl-mic-pill[data-mic="muted"]');await delay(110);
 await checkBar('-muted');
 assert.equal(await p.locator('#fdl-toast').isVisible(),false);
 assert.equal(await p.locator('.fdl-mic-clock').textContent(),'');
 await pill.click();await pill.waitFor({state:'hidden'});
 await p.evaluate(()=>{Object.assign(pref,{canPostTasks:false,permissionGranted:false,systemNotificationsEnabled:false,blockReason:'permission_denied'});foldDeskForeground(false,true)});
 await p.locator('#fd-notice-reminder button+button').click();await p.locator('#fd-notice-reminder').waitFor({state:'hidden'});
 assert.equal(await p.locator('.status-pill[data-notice-blocked]').count(),1);
 await p.evaluate(()=>{Object.assign(pref,{canPostTasks:true,permissionGranted:true,systemNotificationsEnabled:true,blockReason:''});foldDeskForeground(false,true)});
 await p.locator('.status-pill[data-notice-blocked]').waitFor({state:'detached'});
 assert.deepEqual(errors,[]);await ctx.close();console.log(w,'PASS mute, timing, stop, reduced motion, dismiss + restore');}));
}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1});
