// Run with the bundled live.html from an APK. Uses only a simulated native bridge.
const {open,chromium,browserPath,delay,customLayout}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
// Check what the SVG actually paints, including the icon-only layout.
async function checkGlyph(icons, recording) {
 const shapes=await icons.evaluateAll((svgs,stop)=>svgs.map(svg=>{
    const start=svg.querySelector('.record-start'), end=svg.querySelector('.record-stop');
    const active=stop?end:start, other=stop?start:end;
    if (!active.getBoundingClientRect().width || getComputedStyle(other).display!=='none') return 'visibility';
    // Current artwork uses SVG <use> with a 20x20 symbol. Resolve the
    // visible instance and inspect the filled geometry in symbol coordinates.
    const ref=active.getAttribute('href');
    if(ref!==(stop?'#fd-i-stop':'#fd-i-record'))return 'wrong symbol';
    const root=document.querySelector(ref);
    if(active.getBoundingClientRect().width<4)return 'too small';
    if(stop) {
        const square=root.querySelector('rect');
        return square && [[5,5],[15,5],[5,15],[15,15],[10,10]].every(([x,y])=>
            square.isPointInFill(new DOMPoint(x,y))) ? 'stop':'not square';
    }
    const [rim,dot]=root.querySelectorAll('circle');
    return rim && dot && rim.isPointInStroke(new DOMPoint(10,2.6)) &&
        dot.isPointInFill(new DOMPoint(10,10)) && !dot.isPointInFill(new DOMPoint(10,6))
        && dot.getAttribute('fill')==='currentColor' ? 'record':'not concentric';
 }),recording);
 assert(shapes.length>0);
 assert.deepEqual(shapes,shapes.map(()=>recording?'stop':'record'));
}
async function run(b,w,h) {
 const initial=w===720 ? customLayout().filter(key=>key.label!=='Tab') : [];
 const f=await open(b,w,h,initial),{page:p,ctx,shot,errors,get}=f;
 p.setDefaultTimeout(3500);
 const click=async s=>{await p.locator(s).tap();await delay(205)};
 const saved=()=>p.evaluate(()=>JSON.parse(localStorage.getItem('FoldDesk.layout.v1')));
 const op=()=>p.evaluate(()=>ops.filter(x=>x.startsWith('rec')));
 const btn='[data-kind=record] .pad-btn';
 const selected=()=>p.locator('.fd-notice-option[aria-pressed=true]').evaluateAll(arr=>arr.map(x=>x.dataset.event));
 try{
   await p.evaluate(()=>{
    let old=window.FoldDeskNative.call;
    window.ops=[]; window.enabled=true;window.events=['done'];window.failFilter=false;
    window.FoldDeskNative.call=(id,op,raw)=>{
       const a=JSON.parse(raw||'{}');
       if(!/^(rec|notice)/.test(op))return old(id,op,raw);
       ops.push(op);
       let data={},error=null;
       if(op==='recStart'){if(!a.mp4)throw Error('not turbo');data={id:'test'};setTimeout(()=>foldDeskRecordState('test','recording',''),75);}
       if(op==='recStop')setTimeout(()=>foldDeskRecordState('test','saved','已保存到手机相册'),380);
       if(op.startsWith('notice')){
          if(op==='noticePrefs'){if(window.failFilter)error='未保存';else window.events=a.events;}
          if(op==='noticeDisable')window.enabled=false;
          if(op==='noticeEnable')window.enabled=true;
          data={paired:true,running:enabled,canPostTasks:true,state:enabled?'connected':'stopped',events:events.slice(),lastPollOkAtMs:Date.now(),detail:enabled?'已连接电脑，正在等待任务通知':'已手动关闭任务通知接收。',receivedCount:2};
       }
       setTimeout(()=>foldDeskNativeReply(id,data,error),5);
    };
   });
   await click('#edit-mode-btn');await click('#quick-add-btn');await click('#tab-action');
   await p.locator('#add-record-btn').scrollIntoViewIfNeeded(); await shot('add-'+w);
   await checkGlyph(p.locator('#record-glyph'),false);
   assert.equal(await p.locator('#record-glyph .record-start').getAttribute('href'),
                await p.locator('[data-action-id=DesktopRecord] use').getAttribute('href'));
   await click('#add-record-btn');
   assert.equal((await saved()).at(-1).keys[0],'DesktopRecord');
   await delay(450);
   if(w===720){
      const old=(await saved()).at(-1);
      const box=await p.locator(btn).boundingBox();
      const x=box.x+box.width/2,y=box.y+box.height/2;
      await f.down(1,x,y);await delay(65);
      const path=[391,700];
      for(let step=1;step<=6;step++){await f.move(1,x+(path[0]-x)*step/6,y+(path[1]-y)*step/6);await delay(30)}
      await f.up(1);await delay(300);
      const now=(await saved()).at(-1);
      assert.notDeepEqual(old.position,now.position);assert.equal(old.size,now.size);
      await click(btn);
      for(const [s,n] of [['#size-slider',63],['#opacity-slider',89]])await p.locator(s).evaluate((node,v)=>{
        node.value=v;
        for(const event of ['input','change'])node.dispatchEvent(new Event(event,{bubbles:true}));
      },n);
      await click('#insp-close-btn');
      assert.equal((await saved()).at(-1).size,63);assert.equal((await saved()).at(-1).opacity,.89);
   }
   assert.deepEqual(await op(),[]);
   await click('#edit-done-btn');await delay(1650);
   await checkGlyph(p.locator(btn+' svg'),false);
   await shot('idle-'+w);
   await click(btn);await delay(260);
   assert.equal(await p.locator(btn).getAttribute('aria-pressed'),'true');
   assert.equal(await p.locator(btn+' .pad-label').textContent(),'停止');
   assert.equal((await saved()).at(-1).label,'录屏');
   assert.equal(await p.locator('#fd-stop-record').isVisible(),true);
   await checkGlyph(p.locator(btn+' svg'),true);
   await shot('quick-'+w);
   if(w===720) {
      await click('#edit-mode-btn');await click('#edit-done-btn');await delay(550);
      assert.equal(await p.locator(btn).getAttribute('aria-pressed'),'true');
   }
   await click(btn);
   assert.equal(await p.locator(btn).getAttribute('aria-busy'),'true');
   await click(btn);
   await delay(180);
   assert.equal(await p.locator(btn).getAttribute('aria-pressed'),'false');
   assert.deepEqual(await op(),['recStart','recStop']);
   assert.deepEqual((await get()).filter(x=>x.type==='key'||x.keys||x.code==='DesktopRecord'),[]);
   await click('#fdl-entry-btn');await click('#fd-open-notice');
   await p.locator('.fd-notice-options').scrollIntoViewIfNeeded();
   await shot('alerts-'+w);assert.deepEqual(await selected(),['done']);
   assert(await p.locator('.fd-notice-option').evaluateAll(items=>items.every(el=>el.scrollWidth<=el.clientWidth+1&&el.getBoundingClientRect().height>=43)));
   const layout=()=>p.locator('.fd-notice-option').evaluateAll(items=>items.map(el=>[el.offsetLeft,el.offsetTop-items[0].offsetTop,el.offsetWidth,el.offsetHeight]));
   const beforeFilterChange=await layout();
   const option=k=>click('.fd-notice-option[data-event='+k+']');
   await option('done');assert.deepEqual(await selected(),['done']);
   assert(await p.locator('#fdl-notice-error').isVisible());
   await option('fail');await option('start');await option('progress');await option('done');
   assert.deepEqual(await selected(),['fail','start','progress']);
   assert.deepEqual(await layout(),beforeFilterChange);
   await p.evaluate(()=>window.failFilter=true);await option('done');
   assert.deepEqual(await selected(),['fail','start','progress']);
   await click('#fdl-notice-toggle-btn');await click('#fdl-notice-toggle-btn');await click('#fdl-notice-refresh-btn');
   assert.deepEqual(await selected(),['fail','start','progress']);
   await p.locator('.fd-notice-help summary').tap();
   assert((await p.locator('.fd-notice-help').innerText()).includes('允许后台活动'));
   await p.locator('[data-event="start"]').focus();
   assert(await p.locator('[data-event="start"]').evaluate(b=>document.activeElement===b));
   assert.deepEqual(errors,[]);
   console.log('PASS',w,'add+save, edit, toggle, transient, taps, filter default, last selection, change, failure and refresh');
 }catch(e){await shot('error-'+w);console.error(w,await op(),errors);throw e}
 finally{await ctx.close()}
}
async function copies(b){
  const key=(label,x,opacity,size)=>({label,keys:['DesktopRecord'],position:{x,y:.78},opacity,size});
  const {page,ctx,errors,get}=await open(b,720,744,[key('录制',.23,.12,85),key('录像',.76,.52,40)]);
  try {
    page.setDefaultTimeout(3000);
    await page.evaluate(()=>{
      const old=FoldDeskNative.call;
      window.acc=[];
      FoldDeskNative.call=(id,op,args)=>{
        if(!op.startsWith('rec'))return old(id,op,args);
        acc.push(op);
        if(acc.length===1){foldDeskNativeReply(id,null,'模拟空间不足');return;}
        foldDeskNativeReply(id,{id:'qa'},null);
        setTimeout(()=>foldDeskRecordState('qa',op==='recStop'?'saved':'recording','测试'),50);
      };
    });
    const keys=page.locator('[data-kind="record"] .pad-btn');
    assert.equal(await keys.count(),2);
    const icons=keys.locator('svg');
    await checkGlyph(icons,false);
    await keys.first().tap(); await delay(380);
    assert.equal(await page.locator('#fd-record-feedback').innerText(),'模拟空间不足');
    await checkGlyph(icons,false);
    await keys.first().tap(); await delay(440);
    await checkGlyph(icons,true);
    assert.deepEqual(await keys.evaluateAll(items=>items.map(e=>e.getAttribute('aria-pressed'))),['true','true']);
    assert(await page.locator('[data-record-phase="recording"] .pad-visual').evaluateAll(nodes=>
      nodes.length===2 && nodes.every(n=>parseFloat(getComputedStyle(n).opacity)>=.84)));
    await page.evaluate(()=>window.foldDeskRecordState('other','saved','stale'));
    assert.equal(await keys.last().getAttribute('aria-pressed'),'true');
    await keys.last().tap();await delay(380);
    await checkGlyph(icons,false);
    assert.deepEqual(await keys.evaluateAll(items=>items.map(e=>e.querySelector('.pad-label').textContent)),['录制','录像']);
    await page.locator('#fdl-entry-btn').tap();await page.locator('#fd-open-share').tap();
    await page.locator('#fd-record').tap();await delay(400);
    assert.equal(await keys.first().getAttribute('aria-pressed'),'true');
    await keys.last().tap();await delay(380);
    assert.deepEqual(await page.evaluate(()=>acc),['recStart','recStart','recStop','recStart','recStop']);
    assert.deepEqual((await get()).filter(x=>x.type==='key'||x.keys||x.code==='DesktopRecord'),[]);
    assert.deepEqual(errors,[]);
    console.log('PASS record dot / square stop / record dot, duplicate and compact controls, low opacity, custom labels, errors, stale callback, menu sync');
  } finally {await ctx.close();}
}
(async()=>{const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});try{await copies(b);for(const [w,h] of [[720,744],[320,700],[844,370],[1280,800]])await run(b,w,h)}finally{await b.close()}})().catch(e=>{console.error(e);process.exitCode=1})
