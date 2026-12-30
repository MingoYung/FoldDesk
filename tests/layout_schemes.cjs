// Offline UI tests, using a simulated transport, document picker and paired computer.
// Run against the actual assets/live.html. No desktop, photo or clipboard access.
'use strict';
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium}=require('playwright-core');
if(!process.argv[2]) throw Error('Supply the extracted live.html file');
const web=path.resolve(process.argv[2]);
const browserPath=process.env.FOLDDESK_TEST_BROWSER||'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function customLayout(){
 const items=[];
 const key=(label,k,size,x,y,opacity=.92)=>{
  const height=k==='MouseLeft'?size:k==='MouseRight'?Math.round(size*1.16):k.startsWith('Arrow')?Math.round(size*.88):Math.round(size*.6);
  const width=k==='MouseRight'?Math.round(size*.8):size;
  items.push({label,keys:k.split(' '),size,position:{x:x/(720-width),y:1-y/(687-height)},opacity});
 };
 // An example saved layout. Positioning is tied to the available travel of each key.
 ['截图','全选','复制','粘贴'].forEach((l,i)=>key(l,['MetaLeft ShiftLeft KeyS','ControlLeft KeyA','ControlLeft KeyC','ControlLeft KeyV'][i],55,21,135-40*i));
 key('↑','ArrowUp',54,153,93);key('←','ArrowLeft',54,91,37);key('↓','ArrowDown',54,153,37);key('→','ArrowRight',54,215,37);
 key('撤销','ControlLeft KeyZ',63,289,119);key('退格','Backspace',63,360,119);
 key('空格','Space',63,289,72);key('Enter','Enter',63,360,72);
 key('键盘','VirtualKeyboard',63,289,25);key('Tab','Tab',63,360,25);
 key('左键','MouseLeft',68,448,57);key('右键','MouseRight',68,537,52);
 key('Esc','Escape',74,623,122);key('Del','Delete',74,623,69);key('任务管理器','ControlLeft ShiftLeft Escape',74,623,16);
 return items;
}
async function open(browser,width,height,layout=[],dpr=1) {
 const ctx=await browser.newContext({viewport:{width,height},deviceScaleFactor:dpr,isMobile:true,hasTouch:true,serviceWorkers:'block'});
 const page=await ctx.newPage(),errors=[];
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await ctx.route('**/*',r=>r.request().url()==='https://appassets.androidplatform.net/live.html'?r.fulfill({status:200,path:web,contentType:'text/html;charset=utf-8'}):r.abort());
 await page.addInitScript(({layout})=>{
  if(layout!==null)localStorage.setItem('FoldDesk.layout.v1',JSON.stringify(layout));
  window.sent=[];window.ticks=0;window.rects=[];
  window.FoldDeskNative={
    call(id,op){const data=op==='profile'?{paired:true,autoConnect:true,name:'工作电脑',fingerprint:'paired-synthetic'}:op==='turboConnect'?{supported:true}:{};setTimeout(()=>foldDeskNativeReply(id,data,null),1)},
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
 const shot=async ()=>delay(70);
 return {ctx,page,errors,down,move,up,cancel,get,rect,shot};
}
async function run(b,w,h) {
  const p=await open(b,w,h,customLayout());
  const {page,ctx,shot,get,errors}=p;
  page.setDefaultTimeout(2600);
  const el=s=>page.locator(s);
  const click=async s=>{await el(s).tap();await delay(180)};
  const saved=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('FoldDesk.layout.v1')));
  const more=()=>click('.scheme-entry:first-child .scheme-line button:last-child');
  const start=async()=>{
    await page.evaluate(()=>{
      const orig=window.FoldDeskNative.call;
      window.ops=[];
      window.FoldDeskNative.call=(id,op,raw)=>{
        const a=JSON.parse(raw||'{}');
        if (op.startsWith('image')||op==='layouts'||op==='layoutFile') ops.push([op,a.op]);
        if(op!=='layouts'&&op!=='layoutFile')return orig(id,op,raw);
        let data={},error=null;
        if(op==='layoutFile') {
          if(a.doc){window.file=JSON.stringify(a.doc);}
          else data={data:window.file};
        } else if(window.fakeOffline) error='暂时离线';
        else {
          const mem=JSON.parse(sessionStorage.getItem('simPC')||'{}');
          if(a.op==='put'){mem[a.doc.id]=a.doc;data={saved:a.doc.id};}
          if(a.op==='list')data={items:Object.values(mem).map(({name,id,time,keys})=>({name,id,time,count:keys.length}))};
          if(a.op==='get')data={doc:mem[a.id]};
          if(a.op==='delete'){delete mem[a.id];data={deleted:a.id};}
          sessionStorage.setItem('simPC',JSON.stringify(mem));
        }
        setTimeout(()=>window.foldDeskNativeReply(id,data,error),8);
      };
      localStorage.setItem('FoldDesk.desktop-placement.v1.portrait',JSON.stringify({x:.5,y:.28}));
      localStorage.setItem('FoldDesk.desktop-placement.v1.landscape',JSON.stringify({x:.71,y:.66}));
    });
  };
  try{
    await start();
    await click('#edit-mode-btn');
    await shot('scheme-dock-'+w);
    await click('#quick-add-btn');await click('#tab-action');
    await click('#add-record-btn');
    assert.equal((await saved()).at(-1).keys[0],'DesktopRecord');
    await click('#quick-add-btn');await click('#tab-action');
    await el('#add-image-btn').scrollIntoViewIfNeeded();
    await shot('scheme-add-'+w);
    await click('#add-image-btn');
    if (w===720) {
      const old=(await saved()).at(-1);
      const item=el('[data-kind=image]');
      const box=await item.boundingBox();
      await p.down(1,box.x+box.width/2,box.y+box.height/2);
      await p.move(1,box.x+box.width/2+18,box.y+40);
      await p.move(1,610,108);
      await p.up(1);await delay(220);
      const moved=(await saved()).at(-1);
      assert.notDeepEqual(moved.position,old.position);
      assert.equal(moved.size,old.size);
      await click('[data-kind=image] .pad-btn');
      for (const [selector,n] of [['#size-slider',102],['#opacity-slider',90]]) {
        await el(selector).evaluate((node,v)=>{
          node.value=v;
          for (const event of ['input','change'])node.dispatchEvent(new Event(event,{bubbles:true}));
        },n);
      }
      await click('#insp-close-btn');
      assert.equal((await saved()).at(-1).size,102);
      assert.equal((await saved()).at(-1).opacity,.9);
    }
    const data=await saved();
    assert.equal(data.at(-1).keys[0],'PhoneImage');
    assert.deepEqual(await get(),[]);
    await click('#edit-done-btn');
    if(w===720)await delay(1900);
    await shot('scheme-image-'+w);
    await click('[data-kind="image"] .pad-btn');
    await el('#fd-photo').waitFor({state:'visible'});
    assert.equal(await el('#fdl-drawer .fdl-drawer-body > :visible').count(),1);
    await shot('scheme-photo-'+w);
    assert.deepEqual(await get(),[]);
    assert.equal(await page.evaluate(()=>ops.filter(([op])=>['imageClip','imageChoose','imageSend'].includes(op)).length),0);
    await click('#fdl-drawer-close');
    await click('#fdl-entry-btn');
    assert.ok(await el('#fdl-drawer .fdl-drawer-body > :visible').count()>1);
    await click('#fdl-drawer-close');
    await click('#edit-mode-btn');await click('#dock-layouts');
    await shot('scheme-empty-'+w);
    await el('#layouts-name').fill('展开屏 · 日常办公');
    await click('#layouts-save button');
    assert.match(await el('#layouts-feedback').textContent(),/已保存在手机和电脑/);
    await more();
    await shot('scheme-save-'+w);
    await click('.scheme-buttons:visible button:has-text("导出文件")');
    await click('#layouts-yes');
    const exp=await page.evaluate(()=>JSON.parse(window.file));
    assert.deepEqual(exp.keys,data);
    assert.deepEqual(exp.portrait,{x:.5,y:.28});assert.deepEqual(exp.landscape,{x:.71,y:.66});
    assert.deepEqual(Object.keys(exp).sort(),['dock','id','keys','landscape','name','portrait','time','version']);
    await page.evaluate(()=>{window.fakeOffline=true;});
    await el('#layouts-name').fill('窄屏 · 单手操作');
    await click('#layouts-save button');
    assert.match(await el('#layouts-feedback').textContent(),/已存手机/);
    await page.evaluate(()=>{window.fakeOffline=false;});
    await click('#layouts-close');
    await click('#dock-reset-btn');await click('#reset-confirm-btn');
    assert.notDeepEqual(await saved(),data);
    await click('#dock-layouts');
    assert.equal(await el('.scheme-entry').count(),3);
    await shot('scheme-library-'+w);
    await click('.scheme-entry:last-child .scheme-line button:first-of-type');
    await click('#layouts-yes');
    assert.deepEqual(await saved(),data);
    await click('#dock-layouts');
    await more();
    await click('.scheme-buttons:visible button:has-text("删除")');
    await click('#layouts-cancel');
    assert.equal(await el('.scheme-entry').count(),3);
    await more();
    await more();
    await click('.scheme-buttons:visible button:has-text("删除")');
    await click('#layouts-yes');
    assert.equal(await el('.scheme-entry').count(),2);
    await page.evaluate(()=>{localStorage.removeItem('FoldDesk.schemes.v1');});
    await click('#layouts-import');await click('#layouts-yes');
    assert.match(await el('#layouts-feedback').textContent(),/已加入手机方案/);
    await page.evaluate(()=>{const doc=JSON.parse(file);doc.keys[0].keys=['PhoneImage','KeyC'];window.file=JSON.stringify(doc);});
    await click('#layouts-import');await click('#layouts-yes');
    assert.equal(await el('#layouts-feedback').evaluate(e=>e.classList.contains('is-error')),true);
    assert.deepEqual(await saved(),data);
    await click('#layouts-close');
    await click('#dock-reset-btn');await click('#reset-confirm-btn');
    await page.evaluate(()=>{localStorage.clear()});
    await page.reload();await page.waitForSelector('#app[data-status="connected"]');
    await page.evaluate(()=>{window.foldDeskTurboTelemetry({videoWidth:1920,videoHeight:1080});window.sent=[]});
    await delay(360);
    await start();
    await page.evaluate(()=>['portrait','landscape'].forEach(n=>localStorage.removeItem('FoldDesk.desktop-placement.v1.'+n)));
    await click('#edit-mode-btn');await click('#keys-list-btn');await click('#list-layouts');await click('#layouts-pc');
    assert.equal(await el('.scheme-entry').count(),1);
    await shot('scheme-pc-'+w);
    await click('.scheme-entry .scheme-line button:first-of-type');
    await shot('scheme-use-'+w);
    await click('#layouts-yes');
    assert.deepEqual(await saved(),data);
    assert.deepEqual(await page.evaluate(()=>JSON.parse(localStorage.getItem('FoldDesk.desktop-placement.v1.landscape'))),{x:.71,y:.66});
    assert.equal(await el('.pad-item[data-kind="image"]').count(),1);
    assert.equal(await el('.pad-item[data-kind="record"]').count(),1);
    assert.deepEqual(await get(),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS transfer button, no automatic reads, save/offline, reset/recover, import guard, simulated replacement and PC restore',w);
  }catch(err){await shot('problem-'+w);console.error('step',w,(await page.locator('dialog[open]').allTextContents()).map(t=>t.trim().slice(-125)));throw err}
  finally{await ctx.close()}
}
module.exports={chromium,browserPath,open,delay,customLayout};
if (require.main===module) (async()=>{
 const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
 try{for(const [w,h] of [[720,744],[320,700],[844,370]]) await run(b,w,h)}
 finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
