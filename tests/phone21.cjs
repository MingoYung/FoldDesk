'use strict';
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=path.resolve(process.argv[2]);
const home='https://appassets.androidplatform.net/live.html';
async function open(browser,w,h,hidden=false){
  const ctx=await browser.newContext({viewport:{width:w,height:h},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const errors=[],p=await ctx.newPage();
  p.setDefaultTimeout(4300);
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  await ctx.route('**/*',r=>r.request().url()===home?r.fulfill({status:200,path:web,contentType:'text/html;charset=utf-8'}):r.abort());
  await p.addInitScript(hidden=>{
    window.log=[];window.sent=[];
    window.bg=yes=>{
      Object.defineProperty(document,'hidden',{value:yes,configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
    };
    if(hidden)bg(true);
    window.stat=(active=false,extra={})=>window.foldDeskTurboMessage({
      type:'status',audioV:1,microphone:'off',micWatch:'watching',micDemand:active,
      switch:'a'.repeat(32),relativePointer:true,...extra
    });
    window.pref={paired:true,state:'connected',running:true,wanted:true,decided:true,
      events:['ask','done'],away:true,canPostTasks:true,detail:'电脑直连正常 · 等待任务通知',lastPollOkAtMs:Date.now()};
    window.FoldDeskNative={
      call(id,op,args){
        const a=JSON.parse(args||'{}');log.push({op,...a});
        const reply=(result={},err=null)=>setTimeout(()=>foldDeskNativeReply(id,result,err),3);
        if(op==='profile')return reply({paired:true,fingerprint:window.other?'pc2':'pc1',autoConnect:!window.stopped,name:'工作电脑'});
        if(op==='stopAuto')window.stopped=true;
        if(op==='startAuto')window.stopped=false;
        if(op==='noticeStatus')return reply(pref);
        if(op==='noticeReturn' && window.reopen){window.reopen=false;return reply({reopen:true});}
        if(op==='route' && a.prepare && window.busy>0){window.busy--;return reply(null,window.reason||'正在等待手机网络就绪');}
        if(op==='turboConnect'){
          if(window.deferConnect){window.deferConnect=false;window.replyOld=()=>reply({supported:true});return;}
          return reply({supported:true});
        }
        if(op==='micPermit' && window.deny)return reply(null,'麦克风权限未获允许');
        return reply();
      },
      setVideoViewport(){},keyTick(){},
      turboSend(raw){sent.push(JSON.parse(raw));return true;}
    };
    window.count=op=>log.filter(x=>x.op===op).length;
  },hidden);
  await p.goto(home);
  return {p,ctx,errors};
}
const ready=p=>p.waitForSelector('#app[data-status="connected"]');
const waiting=p=>p.waitForFunction(()=>document.getElementById('fdl-mic-pill').title.includes('本机收音'));
const talking=p=>p.waitForFunction(()=>document.getElementById('fdl-mic-pill').title.includes('正发送'));
const shot=(p,key)=>p.screenshot({path:path.join(path.dirname(web),key+'.png')});
async function recovery(browser) {
  const {p,ctx,errors}=await open(browser,360,780,true);
  const count=op=>p.evaluate(op=>count(op),op);
  try {
    await p.waitForFunction(()=>window.foldDeskLiveReady);
    await delay(90);
    assert.equal(await count('turboConnect'),0);
    await p.evaluate(()=>bg(false));await ready(p);
    await p.evaluate(()=>stat());
    await p.locator('#fdl-entry-btn').click();
    await p.locator('#fd-open-sound').click();
    await p.locator('#fd-voice-auto').click();await waiting(p);
    await p.locator('#fdl-drawer-close').click();
    await p.evaluate(()=>{sent.length=0;log.length=0;});
    for(let i=0;i<20;i++){
      await p.evaluate(i=>{
        if(i%3!==1)foldDeskNativeStop('已切到后台',true);
        if(i%3!==0)bg(true);
      },i);
      await p.locator('#fdl-mic-pill').waitFor({state:'hidden'});
      assert.equal(await count('micDisarm'),i+1);
      await p.evaluate(i=>{
        if(i%3===2)bg(false);
        if(i%3!==1)foldDeskForeground(true,true);
        if(i%3===1)bg(false);
        foldDeskForeground(false,true);
        foldDeskNetworkReady();
      },i);
      await ready(p);
      assert.equal(await count('turboConnect'),i+1);
      assert.equal(await count('turboLead'),i);
      await p.evaluate(()=>{stat();stat()});
      await waiting(p);
      assert.equal(await count('turboLead'),i+1);
      await p.evaluate(()=>{stat(true);stat(true)});await talking(p);
      if(i%2===0){await p.evaluate(()=>stat(false));await waiting(p);}
    }
    assert.equal(await count('resumeTicket'),20);
    assert.ok(await p.evaluate(()=>log.filter(v=>v.op==='micPermit').every(v=>v.auto===true)));
    assert.ok(await p.evaluate(()=>sent.filter(v=>v.type==='microphone'&&v.enabled).length===20));
    assert.equal(await count('wake'),0);
    assert.ok(await p.evaluate(()=>!JSON.stringify(localStorage).includes('a'.repeat(32))));
    console.log('PASS 20/20 repeated pause + foreground, visibility only, mixed resume, no duplicate capture/connection; no permission prompt, wake or stored ticket');
    await p.evaluate(()=>{foldDeskNativeStop('后台',true);window.busy=2;foldDeskForeground(true,true)});
    await ready(p);
    assert.equal(await count('turboConnect'),21);
    await p.evaluate(()=>stat(true));await talking(p);
    await p.evaluate(()=>stat(true,{localSilenced:true}));await delay(70);
    assert.match(await p.locator('#fdl-mic-pill').getAttribute('aria-label'),/系统静音/);
    assert.equal(await p.evaluate(()=>sent.filter(v=>v.type==='microphone').at(-1).enabled),false);
    await p.evaluate(()=>stat(true));await talking(p);
    await p.evaluate(()=>foldDeskTurboMessage({type:'localAudioError',mic:true}));
    await p.locator('#fdl-mic-pill').waitFor({state:'hidden'});
    await talking(p);
    await p.evaluate(()=>{window.deferConnect=true;bg(true);bg(false)});
    await p.waitForFunction(()=>window.replyOld);
    await p.evaluate(()=>{bg(true);bg(false)});await ready(p);
    await p.evaluate(()=>{window.before=count('turboClose');replyOld()});await delay(90);
    assert.equal(await p.evaluate(()=>count('turboClose')-before),0);
    console.log('PASS two transient failures, system silence and unmute, input interruption during demand, obsolete connection result cannot close the replacement');
    for(let i=0;i<5;i++){
      await p.reload();
      await p.waitForFunction(()=>window.foldDeskLiveReady);
      await p.evaluate(()=>bg(false));await ready(p);await p.evaluate(()=>stat(true));await talking(p);
      assert.equal(await count('turboLead'),1);
    }
    console.log('PASS 5/5 page rebuilds with immediate demand; saved per-computer setting');
    await p.evaluate(()=>{bg(true);window.other=true;bg(false)});await ready(p);await p.evaluate(()=>stat(true));await delay(120);
    assert.equal(await count('turboLead'),1,'another PC must not inherit opt-in');
    await p.evaluate(()=>{bg(true);window.other=false;window.deny=true;bg(false)});await ready(p);await p.evaluate(()=>stat(true));await delay(200);
    await p.evaluate(()=>stat(true));await delay(120);
    assert.equal(await count('turboLead'),1);
    assert.equal(await p.locator('#fd-voice-auto').getAttribute('aria-checked'),'false');
    await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-connect').click();
    await p.locator('#fdl-conn-action-btn').click();
    await p.waitForFunction(()=>window.stopped);
    const n=await count('turboConnect');
    await p.evaluate(()=>{bg(true);foldDeskNativeStop('后台',true);bg(false);foldDeskForeground(true,false)});
    await delay(550);assert.equal(await count('turboConnect'),n);
    assert.deepEqual(errors,[]);
    console.log('PASS manual disconnect respected, changed computer and revoked permission fail closed');
  }catch(e){await shot(p,'return-failed');console.log(await p.evaluate(()=>log.slice(-10).map(v=>v.op)));throw e;}
  finally{await ctx.close();}
}
async function notices(browser,w,h){
  const {p,ctx,errors}=await open(browser,w,h);
  const set=async values=>{await p.evaluate(v=>{Object.assign(pref,v);foldDeskForeground(false,true)},values);await delay(100);};
  const fix=p.locator('#fd-notice-fix');
  p.on('dialog',d=>d.accept());
  try {
    await ready(p);await p.evaluate(()=>stat());
    await set({canPostTasks:false,permissionGranted:false,systemNotificationsEnabled:false,blockReason:'permission_denied'});
    const banner=p.locator('#fd-open-reminder');
    await banner.waitFor();await delay(100);
    assert.ok(await p.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const hint=rect('#fd-notice-reminder');
      const dot=getComputedStyle(document.querySelector('.status-pill'),'::after');
      return hint.height===34 && Math.abs(hint.top-rect('.topbar').bottom)<1 &&
        hint.bottom<=rect('.stage').top && dot.width==='8px' && dot.height==='8px' &&
        [...document.querySelectorAll('#fdl-hud-strip,#fd-stop-record')].every(e=>!e.offsetHeight||hint.bottom<=e.getBoundingClientRect().top);
    }));
    await shot(p,'hint-'+w);
    await banner.click();await fix.waitFor();await delay(140);
    assert.equal(await p.locator('.status-pill[data-notice-blocked]').count(),1);
    await shot(p,'permission-'+w);
    const jump=async target=>{
      await fix.click();await delay(50);
      assert.equal(await p.evaluate(()=>log.filter(v=>v.op==='noticeSettings').at(-1).target),target);
    };
    await jump('notifications');
    await set({permissionGranted:true,systemNotificationsEnabled:true,channelEnabled:false,blockReason:'channel_blocked'});
    await jump('channel');
    await p.locator('#fdl-drawer-close').click();
    await p.evaluate(()=>window.reopen=true);
    await set({canPostTasks:true,channelEnabled:true,blockReason:'',restricted:true});
    assert.equal(await p.locator('.status-pill[data-notice-blocked]').count(),0);
    await fix.waitFor();await jump('app');
    await set({restricted:false,limited:true,metered:true});await jump('data');
    await set({limited:false,quiet:true});await jump('channel');
    await set({quiet:false,postFailed:true});assert.match(await p.locator('#fdl-notice-perm-alert').textContent(),/未确认显示/);
    await set({postFailed:false,stalled:true});assert.match(await p.locator('#fdl-notice-badge').textContent(),/重连/);
    await set({stalled:false,huawei:true,optimized:true});
    await fix.waitFor();await shot(p,'huawei-'+w);
    await set({huawei:false,optimized:false});
    assert.ok(await fix.isHidden());
    await p.locator('#fdl-drawer-close').click();
    await set({running:false,wanted:false,state:'stopped',canPostTasks:false,blockReason:'permission_denied'});
    assert.ok(await banner.isHidden());
    assert.equal(await p.evaluate(()=>count('noticeEnable')),0);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    assert.deepEqual(errors,[]);
    console.log('PASS '+w+'x'+h+' permission, channel, activity, data, quiet, missing OS confirmation, stale, Huawei, refresh and explicit off');
  }catch(e){await shot(p,'notice-failed-'+w);throw e;}finally{await ctx.close();}
}
module.exports={open,ready,waiting,talking,shot};
if(require.main===module)(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
  try{
    await recovery(b);
    for(const [w,h] of [[360,780],[720,784],[820,378]])await notices(b,w,h);
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1;});
