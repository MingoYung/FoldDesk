'use strict';
const {open,ready,shot}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
async function test(browser,w,h){
 const {p,ctx,errors}=await open(browser,w,h);
 try{
  await ready(p);
  await p.evaluate(()=>{
    const peer=window.FoldDeskNative;
    window.physical='outer';peer.screenForm=()=>physical;
    window.ph=shape=>{window.physical=shape;window.dispatchEvent(new Event('folddesk:display'));};
    window.msg=p=>window.foldDeskTurboMessage(p);
    window.adv=()=>stat(false,{standbyV:1,harnessV:1,readerAllowed:true});
    window.rev=1;window.transport=[];
    const sessions=['调整手机输入法，处理断线后的草稿恢复与确认','部署前检查与测试记录'].map((title,i)=>({
      title,stage:i?'done':'progress',key:(i?'B':'A').repeat(24),source:i?'Antigravity':'Codex',code:i?'B62300E4':'A3123E46'
    }));
    peer.turboSend=raw=>{
      const m=JSON.parse(raw);sent.push(m);
      if(m.type==='standby')setTimeout(()=>msg({type:'standbyAck',id:m.id,paused:true,reader:m.reader}),10);
      if(m.type==='resume')setTimeout(()=>{msg({type:'standbyAck',id:m.id,paused:false});adv()},10);
      if(m.type==='harness'){
        transport.push(m);
        const item=sessions.find(s=>s.key===m.key);
        const a=item===sessions[0];
        const rows=Array.from({length:6},(_,i)=>({role:'assistant',text:'已完成第 '+(i+1)+' 项验证。\n\n恢复时先核对会话，避免把上一条回复显示到这里。'}));
        rows.push({role:'user',text:'横竖屏切换后，输入框里的草稿还在吗？'});
        rows.push({role:'assistant',text:'### 确认结果\n\n**草稿跟随会话保存**，旋转时保留阅读位置。\n\n| 屏幕 | 已验证 |\n|---|---|\n| 外屏 | 竖屏和横屏 |\n| 内屏 | 竖屏和横屏 |\n\n\x60\x60\x60\n<img src=x onerror=alert(1)>\n\x60\x60\x60\n版本 '+rev});
        const out=m.op==='list'?{sessions}:m.op==='part'?{next:m.seq+1}:m.op==='send'?{result:window.result||'sent'}:
          {session:item,revision:String(rev),messages:m.revision===String(rev)?undefined:a?rows:[{role:'assistant',text:'第二条独立回复'}]};
        const encoded=btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(out))));
        setTimeout(()=>{for(let i=0;i<encoded.length;i+=100)msg({type:'harness',id:m.id,req:m.req,offset:i,data:encoded.slice(i,i+100),end:i+100>=encoded.length});},window.late&&m.op==='view'?240:18);
      }
      return true;
    };
    ph('outer');adv();
  });
  await p.waitForSelector('.rd-item');
  await p.click('.rd-item');
  const wait=txt=>p.waitForFunction(txt=>document.querySelector('.rd-view').innerText.includes(txt),txt);
  await wait('版本 1');
  assert.equal(await p.locator('.rd-view img').count(),0);
  assert.ok(await p.isVisible('.rd-view table'));
  await delay(260);await shot(p,'reader-'+w);
  const overflow=await p.evaluate(()=>[...document.querySelectorAll('#fd-reader,.rd-bar,.rd-form,.rd-view')].map(n=>n.scrollWidth-n.clientWidth));
  assert.ok(overflow.every(v=>v<2),JSON.stringify(overflow));
  await p.fill('.rd-input','只给甲，不能串到乙');
  await p.evaluate(()=>{document.querySelector('.rd-view').scrollTop=70;rev++;});
  await wait('版本 2');
  assert.ok(await p.evaluate(()=>document.querySelector('.rd-view').scrollTop<180));
  const pick=async n=>{if(!await p.isVisible('.rd-item'))await p.click('.rd-choose');await p.locator('.rd-item').nth(n).click();};
  await pick(1);await wait('第二条独立回复');
  assert.equal(await p.inputValue('.rd-input'),'');
  await p.evaluate(()=>{window.late=true;});
  await pick(0);await pick(1);await wait('第二条独立回复');await delay(280);
  assert.equal(await p.locator('.rd-view').innerText().then(t=>t.includes('版本 2')),false);
  await pick(0);await wait('版本 2');assert.equal(await p.inputValue('.rd-input'),'只给甲，不能串到乙');
  await p.evaluate(()=>{window.late=false;window.result='target';});
  await p.click('.rd-send');await p.waitForSelector('.rd-copy');
  assert.equal(await p.inputValue('.rd-input'),'只给甲，不能串到乙');
  await p.evaluate(()=>{window.result='sent';});
  await p.fill('.rd-input','分段长句。'.repeat(95));
  await p.evaluate(()=>{const s=document.querySelector('.rd-send');s.click();s.click();});
  await p.waitForFunction(()=>document.querySelector('.rd-input').value==='');
  assert.equal(await p.evaluate(()=>transport.filter(m=>m.op==='send').length),2);
  assert.ok(await p.evaluate(()=>transport.some(m=>m.op==='part')&&transport.every(m=>JSON.stringify(m).length<=1024)));
  await p.fill('.rd-input','短暂离开后保留');
  await p.evaluate(()=>{bg(true);rev++;});
  await delay(90);
  assert.ok(await p.isHidden('#fd-reader'));
  const holds=await p.evaluate(()=>sent.filter(m=>m.type==='standby'));
  assert.equal(holds.length,2);assert.equal(holds[1].seconds,300);assert.ok(!holds[1].reader);
  await p.evaluate(()=>bg(false));await wait('版本 3');
  assert.equal(await p.inputValue('.rd-input'),'短暂离开后保留');
  assert.ok(await p.evaluate(()=>!sent.some(m=>['pointer','pointerDelta','key','text','keys'].includes(m.type))));
  await p.click('.rd-exit');
  await p.waitForFunction(()=>sent.filter(m=>m.type==='resume').length>=2);
  await delay(100);assert.ok(await p.isHidden('#fd-reader'));
  await p.evaluate(()=>ph('inner'));await delay(80);
  await p.click('#fdl-entry-btn');await p.waitForSelector('#fd-reader-open');
  await p.click('#fd-reader-open');await wait('版本 3');
  await p.click('.rd-stop');
  await p.waitForFunction(()=>window.stopped);
  await p.evaluate(()=>{bg(true);bg(false)});await delay(100);
  assert.ok(await p.isHidden('#fd-reader'));
  assert.ok(await p.evaluate(()=>!JSON.stringify(localStorage).includes('短暂离开')));
  assert.deepEqual(errors,[]);
  console.log('PASS reader, delayed switch, text safety, scroll anchoring, IME draft, double tap, media, resume, stop',w);
 }catch(e){console.error(await p.evaluate(()=>({app:document.getElementById('app').dataset.status,form:document.getElementById('app').dataset.form,reader:document.querySelector('#fd-reader')?.hidden,last:sent.slice(-5).map(v=>[v.type,v.op,v.seconds]),hint:document.querySelector('.rd-hint')?.textContent})));await shot(p,'failreader-'+w);throw e;}
 finally{await ctx.close();}
}
(async()=>{const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
 try{for(const [w,h] of [[360,790],[820,895],[720,782],[320,679]])await test(b,w,h);}
 finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
