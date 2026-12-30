// Local bundled page with a simulated Android recorder and video picker, no network or desktop input.
'use strict';
const {open,chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const output=path.dirname(path.resolve(process.argv[2]));
const make=(label,key,x)=>({label,keys:[key],position:{x,y:.016},opacity:.95,size:50});
const layout=[make('手机传图','PhoneImage',.037),make('录屏','DesktopRecord',.129)];
const overlaps=(a,b)=>a.x<b.x+b.width&&a.y<b.y+b.height&&a.x+a.width>b.x&&a.y+a.height>b.y;
const near=(a,b)=>Math.abs(a.x-b.x)<2&&Math.abs(a.y-b.y)<2;
async function run(browser,width,height) {
 const f=await open(browser,width,height,layout,width===720?2:1);
 const {page:p,ctx,errors}=f;
 p.setDefaultTimeout(3600);
 try {
  await p.evaluate(()=>{
    const native=window.FoldDeskNative.call;
    let current=0,done=null;
    window.commands=[];window.answer='copied';
    window.FoldDeskNative.call=(id,op,json)=>{
      const args=JSON.parse(json||'{}');
      const reply=(data,ms=5)=>setTimeout(()=>foldDeskNativeReply(id,data,null),ms);
      if(op==='recStart'){
        const key='clip-'+(++current);done=null;commands.push(op);
        reply({id:key});setTimeout(()=>foldDeskRecordState(key,'recording',''),50);
      }else if(op==='recStop'){
        commands.push(op);
        if(current===4){done={id:args.id,state:'saving'};reply({});return;}
        if(current===3&&!done){done={id:args.id,state:'active'};return;}
        done={id:args.id,state:'saved',message:'已保存到手机相册'};
        reply({});
        if(current!==2)setTimeout(()=>foldDeskRecordState(args.id,'saved',done.message),170);
      }else if(op==='recStatus'){commands.push(op);reply(done);}
      else if(op==='imageStatus')reply({id:'local',kind:'video',bytes:23500000});
      else if(op==='imageSendVideo'){
        commands.push(args.action);
        if(args.id!=='local')throw Error('wrong video id');
        reply({state:'saved',name:'Phone-test.mp4',clipboard:answer},180);
      }else return native(id,op,json);
    };
  });
  const timer=p.locator('#fd-stop-record'), recorder=p.locator('[data-kind="record"] .pad-btn');
  const file=p.locator('[data-kind="image"] .pad-btn');
  const phase=()=>p.locator('[data-kind="record"]').getAttribute('data-record-phase');
  const box=()=>timer.boundingBox();
  const openRec=async()=>{await recorder.tap();await delay(490);assert.equal(await phase(),'recording');};
  const idle=async()=>{await timer.waitFor({state:'hidden'});await delay(395);assert.equal(await phase(),'idle');};
  const check=async()=>{
    const r=await box();assert(r&&r.x>=0&&r.y>=0&&r.x+r.width<=width+1&&r.y+r.height<=height+1);
    for(const node of [file,recorder,p.locator('.fdl-hud-strip')]){
      const other=await node.boundingBox();
      assert(!other||!overlaps(r,other),JSON.stringify([r,other]));
    }
    return r;
  };
  const drag=async(dx,dy,cancel=false)=>{
    const r=await box(),x=r.x+r.width/2,y=r.y+r.height/2;
    await f.down(1,x,y);
    for(let i=1;i<=6;i++){await f.move(1,x+dx*i/6,y+dy*i/6);await delay(22);}
    if(cancel)await f.cancel();else await f.up(1);
    await delay(185);
    assert.equal(await phase(),'recording');
    return box();
  };
  await openRec();
  const initial=await check();
  if(width===720)await p.screenshot({path:path.join(output,'timer.png'),clip:{x:0,y:0,width,height:180}});
  const moved=await drag(55,Math.round(height*.27));
  assert(!near(initial,moved));
  const cancelled=await drag(25,35,true);
  assert(near(cancelled,moved));
  assert.deepEqual(await p.evaluate(()=>commands),['recStart']);
  await recorder.tap();await idle();
  await openRec();assert(near(await box(),moved));
  await p.evaluate(()=>foldDeskRecordState('clip-1','saved','stale'));
  assert.equal(await phase(),'recording');
  await timer.tap();await delay(90);
  await recorder.tap();await delay(550);
  assert.equal(await timer.textContent(),'保存中');
  assert.equal(await recorder.locator('.record-wait').isVisible(),true);
  await idle();
  assert.deepEqual(await p.evaluate(()=>commands),['recStart','recStop','recStart','recStop','recStatus']);
  assert.match(await p.locator('#fd-record-feedback').textContent(),/已保存/);
  if(width===720){
    await openRec();
    await p.evaluate(()=>{document.getElementById('app').dataset.orientation='landscape';window.dispatchEvent(new Event('folddesk:orientation'));});
    await delay(250);assert(!near(moved,await check()));
    await drag(20,110);
    await p.evaluate(()=>{document.getElementById('app').dataset.orientation='portrait';window.dispatchEvent(new Event('folddesk:orientation'));});
    await delay(250);assert(near(moved,await box()));
    await timer.tap();await idle();
    assert.deepEqual(await p.evaluate(()=>commands.slice(-4)),['recStart','recStop','recStatus','recStop']);
    await openRec();
    await recorder.tap();
    await delay(1000);
    assert.equal(await timer.textContent(),'保存中');
    await timer.waitFor({state:'hidden',timeout:18000});
    assert.equal(await phase(),'idle');
    assert.match(await p.locator('#fd-record-feedback').textContent(),/保存结果未确认/);
    await delay(410);
    await openRec();
    await p.evaluate(()=>foldDeskRecordState('clip-4','saved','late result'));
    assert.equal(await phase(),'recording');
    await timer.tap();await idle();
    console.log('PASS stop retry by ID, 15 s unconfirmed result, late completion isolated from next recording');
  }
  assert.deepEqual((await f.get()).filter(x=>x.type==='key'||x.keys||x.type==='mouse'||x.type==='pointer'),[]);
  const choose=async answer=>{
    await p.evaluate(v=>{window.answer=v;window.dispatchEvent(new Event('folddesk:image-ready'));},answer);
    await p.locator('#fd-video-preview').waitFor();await delay(260);
  };
  const send=async(action,answer,msg)=>{
    await choose(answer);
    const btn=p.locator('[data-video='+action+']');
    await btn.scrollIntoViewIfNeeded();await delay(100);
    if(width===720&&action==='copy'&&answer==='copied')await p.screenshot({path:path.join(output,'video.png')});
    await btn.tap();
    assert.equal(await p.locator('#fd-video-actions').isVisible(),false);
    await delay(300);
    assert.match(await p.locator('.fd-image-msg').textContent(),msg);
  };
  await send('copy','copied',/已复制到电脑/);
  await send('copy',null,/更新至/);
  await send('paste','copied',/手动粘贴/);
  await send('copy','unavailable',/未确认复制/);
  await send('save',null,/已保存到/);
  await send('paste','pasteRequested',/发送粘贴指令/);
  assert.deepEqual(await p.evaluate(()=>commands.slice(-6)),['copy','copy','paste','copy','save','paste']);
  assert.deepEqual(errors,[]);
  console.log('PASS',width,height,'timer avoids buttons & HUD, drag/cancel/reopen, repeated stop, stale/missing callback, video copy/paste/save + fallback');
 }finally{await ctx.close();}
}
(async()=>{
 const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
 try{for(const [w,h] of [[720,744],[320,700],[844,390]])await run(browser,w,h);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
