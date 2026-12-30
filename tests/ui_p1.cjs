'use strict';
// Render the packaged Android page and the actual Windows UI against local, synthetic bridges.
const path=require('node:path'), {pathToFileURL}=require('node:url'), assert=require('node:assert/strict');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const {open,ready}=require('./phone21.cjs');
const dir=path.dirname(path.resolve(process.argv[2]));
const shot=(p,name)=>p.screenshot({path:path.join(dir,'p1-'+name+'.png')});
const anim=(p,selector,ps=null)=>p.locator(selector).evaluate((e,pseudo)=>getComputedStyle(e,pseudo).animationName,ps);
const box=(p,s)=>p.locator(s).boundingBox();
async function checkWidth(p,s) {
  const errors=await p.locator(s).evaluateAll(nodes=>nodes.filter(n=>n.offsetWidth&&n.scrollWidth>n.clientWidth+2)
    .map(n=>[n.id||n.className,n.clientWidth,n.scrollWidth]));
  assert.deepEqual(errors,[],s+' overflow '+JSON.stringify(errors));
}
async function windows(b){
  const p=await b.newPage({viewport:{width:1040,height:700}});
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(4000);
  await p.route(/^https?:/,r=>r.abort());
  await p.addInitScript(()=>{
    const handlers=[];window.calls=[];
    window.feed=extra=>handlers.forEach(h=>h({data:{type:'state',name:'工作站',deviceName:'HUAWEI Mate X6',
      paired:true,status:'connected',maximized:false,nativeDrag:true,lan:'https://192.0.2.16:8820',
      interfaces:[{name:'以太网',address:'192.0.2.16'}],address:'192.0.2.16',publicEndpoint:'',...extra}}));
    window.chrome.webview={postMessage(v){calls.push(v)},addEventListener(type,h){if(type==='message')handlers.push(h)}};
  });
  await p.goto(pathToFileURL(path.join(dir,'payload/ui/index.html')).href);
  const feed=s=>p.evaluate(state=>feed(state),s);
  assert.equal(await anim(p,'.boot-spinner'),'spin');
  await feed({microphone:true});await delay(410);await shot(p,'desktop-live');
  await feed({standby:true,standbyUntil:Date.now()+272000});
  await delay(300);await shot(p,'desktop');
  assert.equal(await p.locator('#sidebar-status-text').textContent(),'服务运行中');
  assert.equal(await p.locator('#live-status').textContent(),'后台保持');
  assert.ok(await p.locator('#send-hint').isVisible());
  assert.equal(await p.locator('#win-max-btn svg:visible').count(),1);
  const first=await p.locator('#standby-clock').textContent();assert.match(first,/4:\d\d/);
  await p.waitForFunction(prev=>document.querySelector('#standby-clock').textContent!==prev,first);
  await feed({maximized:true});assert.ok(await p.locator('#win-restore-ico').isVisible());
  assert.ok(await p.locator('#win-max-ico').isHidden());
  await feed({standby:true});assert.ok(await p.locator('#standby-clock').isHidden());
  await feed({fileStage:'confirming'});assert.equal(await anim(p,'#live-banner','::after'),'fd-travel');
  await p.emulateMedia({reducedMotion:'reduce'});
  assert.equal(await anim(p,'#live-banner','::after'),'none');
  await feed({fileStage:'saved'});assert.ok(await p.locator('#live-send-file-btn').isEnabled());
  assert.equal(await p.locator('#pc-lan-value').textContent(),'https://192.0.2.16:8820');
  await p.locator('#pc-copy-lan-btn').click();
  assert.ok(await p.evaluate(()=>calls.some(x=>x.action==='copyText'&&x.text==='https://192.0.2.16:8820')));
  await p.locator('#pc-extra summary').click();
  assert.ok(await p.locator('#pc-copy-harness-btn').isVisible());
  await p.keyboard.press('Escape');assert.ok(await p.locator('#pc-copy-harness-btn').isHidden());
  await p.locator('#entry-public').click();assert.equal(await p.evaluate(()=>document.activeElement.id),'net-wan');
  await p.locator('#nav-devices').click();await p.locator('#entry-adapter').click();
  assert.ok(await p.evaluate(()=>document.activeElement.tagName==='SELECT'));
  await p.locator('#nav-devices').click();
  await feed({status:'ready'});assert.ok(await p.locator('#phone-route-qr-btn').isVisible());
  assert.ok(await p.locator('#banner-show-qr-btn').isHidden());
  await p.locator('#phone-revoke-btn').click();assert.ok(await p.locator('#revoke-confirm').isVisible());
  assert.ok(await p.evaluate(()=>!calls.some(x=>x.action==='revoke')));
  await feed({status:'ready',paired:false});
  assert.ok(await p.locator('#banner-show-qr-btn').isVisible());assert.ok(await p.locator('#qr-card').isHidden());
  await shot(p,'unpaired');
  await feed({status:'paused'});assert.ok(await p.locator('#pc-copy-lan-btn').isDisabled());
  for (const [width,height] of [[590,440],[800,600],[1040,700],[1320,840]]) {
    await p.setViewportSize({width,height});
    await feed({status:'error',error:'无法连接到当前网络，请检查网卡设置。',deviceName:'工作手机 · 华为 Mate X6 外屏较长的设备名称',name:'DESKTOP-STUDIO-2026'});
    await checkWidth(p,'body,#main-stage,.device-card,.connection-grid,#live-banner,.sidebar,#view-devices');
    if(width===590) await shot(p,'error-narrow');
  }
  await feed({status:'starting'});await p.emulateMedia({reducedMotion:'no-preference'});
  await feed({fileStage:'sending'});assert.equal(await anim(p,'#live-banner','::after'),'fd-travel');
  await feed({fileStage:'saved'});assert.equal(await anim(p,'#live-banner','::after'),'none');
  assert.deepEqual(errors,[]);await p.close();console.log('PASS Windows custom chrome, real time, send/disabled/waiting, controls & focus, one-phone guard, 4 widths, reduce');
}
async function mobile(b,width,height,reduce=false){
  const {p,ctx,errors}=await open(b,width,height);
  try{
    await ready(p);
    if(reduce)await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>{stat(false,{standbyV:1});foldDeskTurboTelemetry({rttMs:18,videoFps:30,videoBps:510000,hasVideoSample:true})});
    await delay(220);
    const entry=p.locator('#fdl-entry-btn'),layer=p.locator('#fdl-drawer-layer'),drawer=p.locator('#fdl-drawer');
    await p.locator('#toggle-keys-btn').click();
    assert.equal(await p.locator('#key-overlay').evaluate(el=>el.inert),true);
    await p.locator('#toggle-keys-btn').click();assert.equal(await p.locator('#key-overlay').evaluate(el=>el.inert),false);
    await entry.click();await delay(270);
    assert.equal(await anim(p,'#fdl-drawer'),reduce?'none':'fd-enter');
    assert.equal(await drawer.evaluate(e=>getComputedStyle(e).backdropFilter),'none');
    const d=await box(p,'#fdl-drawer');
    if(width>=600){assert.ok(d.x>0&&d.width<=421&&d.y>=40,JSON.stringify(d))}
    else assert.ok(d.x<3&&d.y>40,JSON.stringify(d));
    await shot(p,'connection-'+width);
    for(const tab of ['input','notice','sound','share','connect']){
      const t=p.locator('#fd-open-'+tab);await t.click();
      assert.equal(await t.getAttribute('aria-selected'),'true');
      await checkWidth(p,'#app,.topbar,.fd-tabs,.fdl-drawer-body,#fdl-drawer');
      if(tab==='notice'||tab==='share'){await delay(225);await shot(p,tab+'-'+width)}
    }
    const n=await p.evaluate(async()=>{
      let writes=0;const obs=new MutationObserver(r=>writes+=r.length);
      obs.observe(document.body,{subtree:true,attributes:true,childList:true});
      for(let i=0;i<20;i++){
        foldDeskTurboTelemetry({rttMs:21+i,videoFps:30,videoBps:515000,upBytes:122,downBytes:3000000+i,hasTrafficSample:true,hasVideoSample:true});
        await new Promise(requestAnimationFrame);
      }
      await new Promise(requestAnimationFrame);obs.disconnect();return writes;
    });
    assert.ok(n<600,'drawer updates: '+n);assert.match(await drawer.textContent(),/40 ms/);
    await p.evaluate(()=>{
      for(let i=0;i<40;i++){
        document.querySelector('#fdl-drawer-close').click();
        document.querySelector('#fdl-entry-btn').click();
        document.querySelector('#fd-open-'+['sound','share','input','connect'][i%4]).click();
      }
    });
    await delay(250);
    assert.equal(await layer.evaluate(e=>e.hidden||e.inert),false);
    await p.locator('#fdl-drawer-close').click();
    assert.ok(await layer.evaluate(e=>e.inert));await layer.waitFor({state:'hidden'});
    assert.equal(await entry.getAttribute('aria-expanded'),'false');
    await p.addInitScript(()=>{window.deferConnect=true});
    await p.reload();await p.locator('#app[data-status="connecting"]').waitFor();
    await p.waitForFunction(()=>typeof replyOld==='function');
    assert.equal(await anim(p,'.state-emblem-ring'),reduce?'none':'fd-orbit');
    await delay(210);await shot(p,'connecting-'+width);
    await p.evaluate(()=>replyOld());await ready(p);
    assert.equal(await anim(p,'.state-emblem-ring'),'none');
    assert.deepEqual(errors,[]);console.log('PASS Android',width,height,'reduce',reduce,'all tabs, 40 reopen, wait/connect, telemetry writes',n);
  }finally{await ctx.close()}
}
(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
  try{
    if(process.argv[3]!=='mobile')await windows(b);
    if(process.argv[3]!=='desktop')for(const dims of [[760,686],[360,780],[320,690,true],[820,378,true]])await mobile(b,...dims);
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
