// Node + playwright-core. Supply the assets/live.html extracted from a signed APK.
// The page, events and transport are in memory. Never opens the real desktop.
'use strict';
const path=require('node:path');
const {chromium}=require('playwright-core');
if (!process.argv[2]) throw Error('Usage: node tests/mouse_gestures.cjs path/to/live.html');
const web=path.resolve(process.argv[2]);
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const browserPath=process.env.FOLDDESK_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const assert=require('node:assert/strict');
const button=(button,down)=>({type:'button',button,down});
const delta=(a,field)=>a.reduce((sum,e)=>sum+(e[field]||0),0);
const ctl=(label,k,x,y,size=62)=>({label,keys:[k],size,position:{x,y},opacity:.96});
const mainLayout = [ctl('左键','MouseLeft',.59,.89),ctl('右键','MouseRight',.85,.9),
 ctl('鼠标移动','MouseMove',.16,.91,95),ctl('滚轮','MouseWheel',.72,.90,64),
 {...ctl('复制','KeyC',.36,.84,56),keys:['ControlLeft','KeyC']},{...ctl('粘贴','KeyV',.36,.94,56),keys:['ControlLeft','KeyV']},
 ctl('Esc','Escape',.968,.84,46),ctl('Del','Delete',.968,.94,46)];
async function open(browser,width,height,layout=[],dpr=1) {
 const ctx=await browser.newContext({viewport:{width,height},deviceScaleFactor:dpr,isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await ctx.route('**/*',r=>r.request().url()==='https://appassets.androidplatform.net/live.html'?r.fulfill({status:200,path:web,contentType:'text/html;charset=utf-8'}):r.abort());
 await page.addInitScript(({layout})=>{
  if(layout!==null)localStorage.setItem('FoldDesk.layout.v1',JSON.stringify(layout));
  window.sent=[];window.ticks=0;window.rects=[];
  window.FoldDeskNative={
    call(id,op){const data=op==='profile'?{paired:true,autoConnect:true,name:'工作电脑'}:op==='turboConnect'?{supported:true}:{};setTimeout(()=>foldDeskNativeReply(id,data,null),1)},
    turboSend(json){sent.push(JSON.parse(json));return true},
    setVideoViewport(...values){window.bridgeRect=values;rects.push(values);window.paintFrame?.(values)},
    keyTick(){window.ticks++}
  };
 },{layout});
 await page.goto('https://appassets.androidplatform.net/live.html');
 await page.waitForSelector('#app[data-status="connected"]',{timeout:4000});
 await page.evaluate(()=>{
  window.foldDeskTurboMessage({type:'status',bitrateKbps:6000,relativePointer:true,encoderKbps:6000});
  window.foldDeskTurboTelemetry({videoWidth:1920,videoHeight:1080,upBps:2600,downBps:2950000,upBytes:124000,downBytes:44550000,videoBps:2820000,hasTrafficSample:true,hasVideoSample:true,videoFps:52,rttMs:5});
  window.sent.length=0;
 });
 await delay(350);
 assert.deepEqual(errors,[]);
 const cdp=await ctx.newCDPSession(page);
 const pts=new Map();
 const touch=async(type,id,x,y)=>{
   const point={x:Math.round(x),y:Math.round(y),id,force:1};
   const up=type==='touchEnd',cancel=type==='touchCancel';
   let data;
   if(cancel){pts.clear();data=[];}
   else if(up){data=[pts.get(id)];pts.delete(id);}
   else{pts.set(id,point);data=[...pts.values()]}
   await cdp.send('Input.dispatchTouchEvent',{type,touchPoints:data});
 };
 const down=(...args)=>touch('touchStart',...args),move=(...args)=>touch('touchMove',...args),up=id=>touch('touchEnd',id),cancel=()=>touch('touchCancel');
 const get=()=>page.evaluate(()=>window.sent.splice(0));
 const rect=()=>page.evaluate(()=>window.bridgeRect);
 const shot=async()=>{await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))))};
 return {ctx,page,errors,down,move,up,cancel,get,rect,shot};
}
const rectCenter=async(page,sel)=>{const r=await page.locator(sel).boundingBox();assert.ok(r,sel+' missing');return [Math.round(r.x+r.width/2),Math.round(r.y+r.height/2)]};
const center=(page,side)=>rectCenter(page,'[data-mouse-side="'+side+'"] .pad-btn');
const click=async (p,sel)=>{await p.locator(sel).click({timeout:3000});await delay(135)};
async function tryAdding(b,width,height){
 const {ctx,page,down,move,up,get,shot,errors}=await open(b,width,height,mainLayout.slice(0,2));
 
 if(width===320 || width===860) {
    await click(page,'#fdl-entry-btn');await click(page,'#fd-open-input');
    await page.locator('#fd-add-wheel').evaluate(e=>e.scrollIntoView({block:'center'}));
    if(width===320)await shot('quick-320');
    await click(page,'#fd-add-wheel');
    assert.equal(await page.locator('[data-mouse-id=MouseWheel]').getAttribute('aria-pressed'),'true');
 } else {
    await click(page,'#edit-mode-btn');await click(page,'#quick-add-btn');await click(page,'#tab-mouse');
    await click(page,'[data-mouse-id=MouseWheel]');
 }
 assert.equal(await page.locator('#mouse-name-input').inputValue(),'滚轮');
 await shot('add-'+width);
 assert.equal(await page.locator('#panel-mouse').evaluate(p=>p.scrollWidth<=p.clientWidth+1),true);
 await click(page,'#key-save-btn');
 await page.waitForSelector('[data-mouse-side=wheel]');
 const [x,y]=await center(page,'wheel');
 await down(1,x,y);await move(1,x+16,y-6);await move(1,x<width/2?width*.72:width*.27,Math.round(height*.52));await up(1);
 await delay(160);
 await click(page,'#edit-done-btn');
 assert.equal((await get()).length,0);
 assert.equal(await page.locator('[data-mouse-side=right][data-click-only]').count(),1);
 assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('FoldDesk.layout.v1')).filter(k=>k.keys[0]==='MouseWheel').length),1);
 await click(page,'#fdl-entry-btn');await click(page,'#fd-open-input');
 assert.equal(await page.locator('#fd-add-wheel').isVisible(),false);
 await page.locator('#fd-reach').scrollIntoViewIfNeeded();
 await page.locator('#fd-reach').evaluate(e=>e.scrollIntoView({block:'center'}));
 await shot('options-'+width);
 assert.equal(await page.locator('#fd-reach').getAttribute('aria-checked'),'false');
 await click(page,'#fd-reach');
 assert.equal(await page.locator('#fd-reach').getAttribute('aria-checked'),'true');
 assert.equal(await page.evaluate(()=>localStorage.getItem('FoldDesk.dragReach.v1')),'1');
 await click(page,'#fdl-drawer-close');
 await page.reload();await page.waitForSelector('#app[data-status=connected]');await delay(190);
 await click(page,'#fdl-entry-btn');await click(page,'#fd-open-input');
 assert.equal(await page.locator('#fd-reach').getAttribute('aria-checked'),'true');
 await click(page,'#fdl-drawer-close');
 assert.deepEqual(errors,[]);await ctx.close();console.log('PASS add / place / no edit input / sensitivity setting / reload',width);
}
async function motion(b){
 const {page,ctx,down,move,up,cancel,get,shot,errors}=await open(b,720,744,mainLayout);
 await shot('mouse');
 const [x,y]=await center(page,'left'), [wx,wy]=await center(page,'wheel'),[rx,ry]=await center(page,'right');
 const tap=async(x,y)=>{await down(1,x,y);await delay(30);await up(1);await delay(55);return get()};
 assert.deepEqual(await tap(wx,wy),[]);
 assert.deepEqual(await tap(wx,wy-24),[{type:'wheel',delta:1}]);
 assert.deepEqual(await tap(wx,wy+24),[{type:'wheel',delta:-1}]);
 assert.deepEqual(await tap(rx,ry),[button('right',true),button('right',false)]);
 await down(1,rx,ry);await move(1,rx,ry-65);await up(1);assert.deepEqual(await get(),[]);
 await down(1,rx,ry);await move(1,rx+30,ry+5);await up(1);assert.deepEqual(await get(),[]);
 for(const n of [1,8,24]){
   await down(1,wx,wy);for(let i=1;i<=n;i++)await move(1,wx,wy-104*i/n);
   await delay(40);
   const events=await get();
   assert(events.every(e=>e.type==='wheel'&&e.delta>0));assert.equal(delta(events,'delta'),5);
   await delay(460);assert.deepEqual(await get(),[]);
   await move(1,wx,wy-102);await move(1,wx,wy-105);await move(1,wx,wy-100);assert.deepEqual(await get(),[]);
   await move(1,wx,wy-65);await up(1);assert.deepEqual(await get(),[{type:'wheel',delta:-1}]);
 }
 console.log('PASS wheel tap, 3 sampling rates, reverse, jitter, dwell stop, right split');
 await down(1,x,y);await move(1,x+2,y-3);await up(1);assert.deepEqual(await get(),[button('left',true),button('left',false)]);
 await down(1,x,y);await delay(70);
 for(let i=1;i<=8;i++)await move(1,x-12*i,y-5*i);
 await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
 const travel=await get();assert.deepEqual(travel[0],button('left',true));
 assert.ok(travel.length>5 && travel.slice(1).every(e=>e.type==='pointerDelta'&&e.dx<0&&e.dy<0));
 await delay(470);assert.deepEqual(await get(),[]);
 await move(1,x-90,y-40);await up(1);const retour=await get();assert.equal(retour[0].type,'pointerDelta');assert.ok(retour[0].dx>0);assert.deepEqual(retour.at(-1),button('left',false));
 await down(1,x,y);await down(2,328,342);await delay(510);await up(2);
 assert.deepEqual(await get(),[button('left',true)]);
 for(let i=0;i<2;i++){await down(2,300,324);await move(2,345,343);await up(2);const e=await get();assert.ok(e.length && e.every(item=>item.type==='pointerDelta'&&item.dx>0));}
 await up(1);assert.deepEqual(await get(),[button('left',false)]);
 await down(2,300,324);await down(1,x,y);await delay(80);await up(1);await up(2);assert.deepEqual(await get(),[button('left',true),button('left',false)]);
 await down(1,x,y);await move(1,x-50,y-25);await cancel();const end=await get();assert.deepEqual(end.at(-1),button('left',false));
 console.log('PASS precision selection, hold, reversal, clutch both orders, cancel');
 const glide=async(slow)=>{
    await down(1,250,345);
    for(let i=1;i<=10;i++){await delay(slow?82:3);await move(1,250+i*9,345)}
    await up(1);
    const e=await get();assert.ok(e.length>2&&e.every(event=>event.type==='pointerDelta'&&event.dx>=0));
    return delta(e,'dx');
 };
 const slow=await glide(true),fast=await glide(false);console.log('gain slow / fast',slow,fast);assert(fast>slow*1.25);
 await click(page,'#fdl-entry-btn');await click(page,'#fd-open-input');await click(page,'#fd-reach');await click(page,'#fdl-drawer-close');await delay(300);await get();
 await down(1,x,y);await move(1,x-94,y);await delay(70);await get();await delay(155);assert.deepEqual(await get(),[]);await delay(340);
 const cont=await get();assert.ok(cont.length>1 && cont.every(e=>e.type==='pointerDelta'&&e.dx<0));await move(1,x-30,y);await delay(50);await get();await delay(370);assert.deepEqual(await get(),[]);await up(1);assert.deepEqual(await get(),[button('left',false)]);
 console.log('PASS opt-in reach, delayed start and stop');
 assert.deepEqual(errors,[]);await ctx.close();
}
(async()=>{
 const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
 try{await motion(b);await tryAdding(b,720,744);await tryAdding(b,320,700);await tryAdding(b,860,390)}finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
