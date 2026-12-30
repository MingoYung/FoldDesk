'use strict';
const {open,ready,waiting,talking,shot}=require('./phone21.cjs');
const {setup}=require('./voice20.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=path.resolve(process.argv[2]),dir=path.dirname(web);
async function screen(browser,w,h) {
    const {p,ctx,errors}=await open(browser,w,h);
    try{
        await ready(p);
        await p.evaluate(()=>stat(false,{standbyV:1}));
        await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-sound').click();
        await p.locator('#fd-voice-auto').click();await waiting(p);await p.locator('#fdl-drawer-close').click();
        await delay(270);
        for(const mic of [false,true]){
            await p.evaluate(mic=>stat(mic,{standbyV:1}),mic);
            await (mic?talking:waiting)(p);
            await p.locator('.topbar').screenshot({path:path.join(dir,'mic-'+w+(mic?'-sending':'')+'.png')});
            const boxes=await p.evaluate(()=>[...document.querySelectorAll('.topbar-left>*,.topbar-actions>*')].filter(e=>e.offsetWidth).map(e=>{
                const b=e.getBoundingClientRect();
                return [e.id||e.className,b.left,b.right,b.y+b.height/2,b.height];
            }));
            assert.ok(boxes.every(([id,x,right,y,size],i)=>x>=0&&right<=w&&Math.abs(y-boxes[0][3])<2&&(!i||x>=boxes[i-1][2])),JSON.stringify(boxes));
            assert.ok(boxes.find(x=>x[0]==='fdl-mic-pill')[4]>=40);
        }
        await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-connect').click();
        const slider=p.locator('#fdl-hold-minutes');
        await slider.scrollIntoViewIfNeeded();await delay(310);
        assert.equal(await slider.inputValue(),'5');
        assert.equal(await p.evaluate(()=>log.filter(x=>x.op==='standbyLimit').at(-1).seconds),300);
        await slider.focus();await slider.press('ArrowRight');
        assert.equal(await slider.inputValue(),'6');
        await p.getByRole('button',{name:'减少一分钟'}).click();
        assert.equal(await slider.inputValue(),'5');
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
        await p.locator('.fdl-hold').evaluate(e=>e.scrollIntoView({block:'center'}));await delay(350);
        await shot(p,'keep-'+w);
        await slider.press('End');
        assert.equal(await slider.inputValue(),'30');
        await slider.press('Home');
        assert.equal(await slider.inputValue(),'0');
        await p.evaluate(()=>bg(true));
        assert.equal(await p.evaluate(()=>sent.some(x=>x.type==='standby')),false);
        assert.ok(await p.evaluate(()=>count('turboClose')===1));
        await p.reload();await ready(p);
        assert.equal(await slider.inputValue(),'0');
        assert.deepEqual(errors,[]);
        console.log('PASS single row with mic and stop action, 0-30 minutes, persistence and off',w,h);
    }catch(e){await shot(p,'fail-screen-'+w);throw e;}finally{await ctx.close();}
}
async function turbo(browser) {
    const {p,ctx,errors}=await open(browser,360,800);
    try{
        await ready(p);
        await p.evaluate(()=>stat());
        await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-connect').click();
        assert.match(await p.locator('#fdl-hold-help').textContent(),/0.6.22/);
        await p.evaluate(()=>stat(false,{standbyV:1}));
        await p.locator('#fd-open-sound').click();await p.locator('#fd-voice-auto').click();await waiting(p);
        await p.locator('#fdl-drawer-close').click();
        await p.evaluate(()=>{window.fresh=active=>stat(active,{standbyV:1});fresh(true);});
        await talking(p);
        for(let i=1;i<=20;i++){
            assert.equal(await p.evaluate(i=>{
                if(i%2===1)bg(true);
                const ok=foldDeskStandby(300);
                bg(true);fresh(true);
                return ok && foldDeskStandby(300);
            },i),true);
            assert.equal(await p.evaluate(()=>sent.filter(x=>x.type==='standby').length),i);
            assert.ok(await p.evaluate(()=>sent.at(-1).seconds===300&&count('turboClose')===0&&count('micDisarm')>=1));
            await p.locator('#fdl-mic-pill').waitFor({state:'hidden'});
            await p.evaluate(i=>{
                if(i%2)bg(false);
                foldDeskForeground(true,true,true);bg(false);foldDeskForeground(false,true);
            },i);
            await p.waitForFunction(i=>sent.filter(x=>x.type==='resume').length>=i,i);
            const before=await p.evaluate(i=>{
                window.ack=(id,paused=false)=>foldDeskTurboMessage({type:'standbyAck',id,paused});
                ack(i-1);ack(i,true);fresh(true);
                return [sent.at(-1).id,count('turboLead'),document.querySelector('.fdl-resume-cover').hidden];
            },i);
            assert.deepEqual(before,[i,i,false]);
            await p.evaluate(i=>{ack(i);fresh(false);},i);await waiting(p);
            await p.evaluate(()=>fresh(true));await talking(p);
        }
        assert.equal(await p.evaluate(()=>count('turboConnect')),1);
        assert.equal(await p.evaluate(()=>sent.filter(x=>x.type==='resume').length),20);
        console.log('PASS 20/20 same transport, duplicate lifecycle, stale ACK and status, fresh microphone demand');
        await p.evaluate(()=>{foldDeskStandby(300);foldDeskForeground(true,true,true);foldDeskStandby(300);});
        await delay(90);
        assert.equal(await p.evaluate(()=>sent.filter(x=>x.type==='resume').length),20);
        await p.evaluate(()=>foldDeskForeground(true,true,true));
        await p.waitForFunction(()=>sent.at(-1).type==='resume');
        await p.evaluate(()=>{foldDeskStandby(300);foldDeskForeground(true,true,true)});
        await p.waitForFunction(()=>sent.at(-1).type==='resume'&&sent.at(-1).id===22);
        await p.evaluate(()=>{ack(21);fresh(true);});
        assert.equal(await p.evaluate(()=>count('turboLead')),21);
        await p.waitForFunction(()=>count('turboConnect')===2);
        await ready(p);
        await p.evaluate(()=>{fresh(false);foldDeskStandby(300);foldDeskForeground(true,true,false);});
        await p.waitForFunction(()=>count('turboConnect')===3);
        await ready(p);
        await p.evaluate(()=>{fresh(false);bg(true);const now=Date.now();Date.now=()=>now+301000;bg(false)});
        await p.waitForFunction(()=>count('turboConnect')===4);await ready(p);
        await p.evaluate(()=>{fresh(false);foldDeskStandby(300);foldDeskUnsafeRoute();});
        await delay(350);
        assert.equal(await p.evaluate(()=>count('turboConnect')),4);
        assert.deepEqual(errors,[]);
        console.log('PASS cancelled route check, immediate re-pause, dropped ACK, expiry, lost native owner, blocked route');
    }catch(e){console.log(await p.evaluate(()=>[sent.slice(-5).map(s=>s.type),log.slice(-8).map(m=>m.op)]));throw e;}finally{await ctx.close();}
}
async function wan(browser){
    const {ctx,p,errors}=await setup(browser);
    try{
        await waiting(p);
        await p.evaluate(()=>{
            const orig=channel.send;window.sent=[];
            channel.send=data=>{sent.push(JSON.parse(data));orig(data);};
            window.fresh=yes=>sendStatus(yes,{standbyV:1});fresh(true);
        });
        await talking(p);
        await p.evaluate(()=>{toBackground();fresh(true);});
        await p.waitForFunction(()=>inputs.concat(attached).every(t=>t.readyState==='ended')&&engines.every(e=>e.state==='closed'));
        assert.ok(await p.evaluate(()=>sent.at(-1).type==='standby'&&channel.readyState==='open'));
        await p.evaluate(()=>{
            Object.defineProperty(document,'hidden',{value:false,configurable:true});
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await p.waitForFunction(()=>sent.at(-1).type==='resume');
        await p.evaluate(()=>{channel.onmessage({data:JSON.stringify({type:'standbyAck',paused:false,id:sent.at(-1).id})});fresh(false)});
        await waiting(p);
        assert.ok(await p.evaluate(()=>inputs.length===2&&inputs[1].readyState==='live'&&attached.every(t=>t.readyState==='ended')));
        await p.evaluate(()=>fresh(true));await talking(p);
        assert.ok(await p.evaluate(()=>attached.at(-1).readyState==='live'&&!log.includes('offer')));
        await p.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
        assert.ok(await p.evaluate(()=>channel.readyState==='closed'&&inputs.every(t=>t.readyState==='ended')));
        assert.deepEqual(errors,[]);
        console.log('PASS RTC standby ends all audio tracks, only fresh demand reattaches, pagehide closes');
    }finally{await ctx.close();}
}
async function keyboard(browser){
    const {p,ctx,errors}=await open(browser,360,780);
    try{
        await ready(p);
        await p.evaluate(()=>{localStorage.setItem('FoldDesk.layout.v1',JSON.stringify([{label:'键盘',keys:['VirtualKeyboard'],size:68,position:{x:.71,y:.82},opacity:.92}]))});
        await p.reload();await ready(p);await p.evaluate(()=>stat(false,{standbyV:1}));
        await p.locator('.pad-item[data-kind="keyboard"]').tap();
        const cdp=await ctx.newCDPSession(p);
        await p.evaluate(()=>{
            window.ime=document.getElementById('fdl-ime-textarea');window.del=()=>sent.filter(m=>m.type==='keys'&&m.keys.includes('Backspace')).length;
            window.ev=(kind,props={})=>ime.dispatchEvent(new InputEvent(kind,{inputType:'deleteContentBackward',cancelable:true,bubbles:true,...props}));
            window.k=(key='Backspace')=>ime.dispatchEvent(new KeyboardEvent('keydown',{key,keyCode:229,cancelable:true,bubbles:true}));
        });
        await cdp.send('Input.insertText',{text:'中文abc'});
        await p.keyboard.press('Backspace');
        assert.equal(await p.evaluate(()=>del()),1);
        await delay(60);
        assert.equal(await p.evaluate(()=>{for(let i=0;i<12;i++){k();ev('beforeinput');ime.value='';ev('input');}return del()}),13);
        assert.equal(await p.evaluate(()=>{for(let i=0;i<8;i++)ev('beforeinput');return del()}),21);
        await delay(70);
        assert.equal(await p.evaluate(()=>{for(let i=0;i<4;i++){ime.value='';ev('input');}return del()}),25);
        await cdp.send('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
        await p.evaluate(()=>{ev('beforeinput',{isComposing:true});k()});
        await cdp.send('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
        assert.equal(await p.evaluate(()=>del()),25);
        await cdp.send('Input.insertText',{text:'下一句'});
        const texts=await p.evaluate(()=>sent.filter(m=>m.type==='text').map(m=>m.text));
        assert.deepEqual(texts,['中文abc','下一句']);
        await p.locator('#fdl-ime-combos-btn').click();
        await p.locator('#fdl-ime-mode-btn').click();
        await cdp.send('Input.insertText',{text:'整句'});
        await p.keyboard.press('Backspace');
        assert.equal(await p.evaluate(()=>ime.value),'整');
        assert.equal(await p.evaluate(()=>del()),25);
        assert.deepEqual(errors,[]);
        console.log('PASS 25 backspaces including keyCode 229, beforeinput, input-only, repeats, no duplicate or composing/draft deletion and no marker in text');
    }catch(e){await shot(p,'fail-ime');throw e;}finally{await ctx.close();}
}
async function desktop(b){
    const p=await b.newPage({viewport:{width:1000,height:750}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
        const handlers=[];
        window.feed=e=>handlers.forEach(fn=>fn(e));
        window.chrome.webview={postMessage(){},addEventListener(type,fn){if(type==='message')handlers.push(fn);}};
    });
    await p.goto(require('node:url').pathToFileURL(path.join(dir,'payload/ui/index.html')).href);
    for(const standby of [false,true,false]){
        await p.evaluate(standby=>feed({data:{type:'state',status:'connected',paired:true,deviceName:'折叠屏手机',name:'测试电脑',standby}}),standby);
        assert.equal(await p.locator('#sidebar-status-text').textContent(),'服务运行中');
        assert.equal(await p.locator('#live-status').textContent(),standby?'后台保持':'已连接');
        assert.equal(await p.locator('#live-send-file-btn').isDisabled(),standby);
        assert.equal(await p.locator('#send-hint').isVisible(),standby);
        assert.equal(await p.locator('#phone-status-text').textContent(),standby?'后台保持':'已连接');
        if(standby)await shot(p,'desktop-standby');
    }
    assert.deepEqual(errors,[]);
    await p.close();
    console.log('PASS desktop mixed states');
}
(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
  try{
    const mode=process.argv[3];
    for(const task of [keyboard,desktop,turbo,wan])if(!mode||mode===task.name)await task(b);
    if(!mode||mode==='screen')for(const [w,h] of [[360,780],[720,784],[320,690],[820,378],[560,800],[400,760]])await screen(b,w,h);
  }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1;});
