'use strict';
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const {spawn}=require('node:child_process');
const {createInterface}=require('node:readline');
const assert=require('node:assert/strict');
const path=require('node:path');
const crypto=require('node:crypto'),zlib=require('node:zlib');
const web=path.resolve(process.argv[2]);
const origin='https://appassets.androidplatform.net/live.html';
(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--allow-loopback-in-peer-connection','--mute-audio']});
  const proc=spawn(process.argv[3],['-B','-X','utf8','-u',path.join(__dirname,'rtc_picture22.py')],{windowsHide:true,stdio:['pipe','pipe','inherit']});
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]();
  async function command(op,extra={}){
    proc.stdin.write(JSON.stringify({op,...extra})+'\n');
    const res=await lines.next();
    if(res.done)throw Error('host exited');
    return JSON.parse(res.value);
  }
  const p=await b.newPage({viewport:{width:384,height:792},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const errors=[];
  p.setDefaultTimeout(9500);
  p.on('pageerror',e=>errors.push(e.message));
  try{
    await p.route('**/*',r=>r.request().url()===origin?r.fulfill({path:web,contentType:'text/html;charset=utf-8'}):r.abort());
    await p.exposeFunction('testOffer',sdp=>command('offer',{sdp}));
    const data=zlib.deflateSync(crypto.randomBytes(768*540*3),{level:2});
    const meta={width:768,height:540,bytes:data.length,digest:crypto.createHash('sha256').update(data).digest('hex')};
    const blocks=[];
    for(let i=0;i<data.length;i+=49152)blocks.push(data.subarray(i,i+49152).toString('base64'));
    await p.addInitScript(({meta,blocks})=>{
        const Original=window.RTCPeerConnection;
        window.RTCPeerConnection=class extends Original{
            constructor(){super({iceServers:[],bundlePolicy:'max-bundle'});window.rtc=this;}
        };
        window.log=[];
        window.FoldDeskNative={
            async call(id,op,raw){
                const a=JSON.parse(raw);
                log.push(op);
                let reply={};
                if(op==='route')reply={discoverIce:true};
                if(op==='profile')reply={autoConnect:true,paired:true,name:'合成电脑',fingerprint:'fixture'};
                if(op==='offer')reply=await testOffer(a.sdp);
                if(op==='imageClip')reply={id:'chosen',width:768,height:540,thumb:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='};
                if(op==='imagePack')reply={...meta,digest:window.bad?'a'.repeat(64):meta.digest,action:a.action};
                if(op==='imageBlock'){
                    if(window.halt && a.offset>=49152){
                        window.halt=false;window.saved=foldDeskStandby(300);
                    }
                    reply={data:blocks[a.offset/49152]};
                }
                setTimeout(()=>foldDeskNativeReply(id,reply,null),2);
            }
        };
    },{meta,blocks});
    await p.goto(origin);
    await p.waitForFunction(()=>document.getElementById('app').dataset.status==='connected' && log.includes('standbyLimit'));
    const click=sel=>p.locator(sel).click();
    await click('#fdl-entry-btn');await click('#fd-open-share');
    await click('#fd-clip');await click('[data-image=paste]');
    await p.waitForFunction(()=>log.includes('imageFree'));
    assert.deepEqual((await command('state')).delivered,['paste']);
    await delay(900);
    await click('#fdl-entry-btn');
    if(!await p.locator('#fd-clip').isVisible())await click('#fd-open-share');
    await click('#fd-clip');await p.evaluate(()=>window.bad=true);
    await click('[data-image=copy]');
    await p.waitForFunction(()=>document.querySelector('.fd-image-msg').textContent.includes('校验失败'));
    assert.deepEqual((await command('state')).delivered,['paste']);
    await delay(950);await p.evaluate(()=>{window.bad=false;window.halt=true;});
    await click('[data-image=copy]');
    await p.waitForFunction(()=>window.saved);
    await delay(240);
    const idle=await command('state');assert.ok(idle.paused&&!idle.active);
    await delay(900);assert.equal((await command('state')).frames,idle.frames);
    await p.evaluate(()=>foldDeskForeground(true,true,true));
    await p.waitForFunction(()=>document.querySelector('.fdl-resume-cover').hidden);
    await delay(300);
    assert.ok((await command('state')).frames>idle.frames);
    await click('[data-image=copy]');await p.waitForFunction(()=>document.querySelector('.fd-image-msg').textContent.includes('已复制到电脑'));
    await delay(950);await click('#fd-clip');await click('[data-image=save]');
    await p.waitForFunction(()=>document.querySelector('.fd-image-msg').textContent.includes('已保存'));
    assert.deepEqual((await command('state')).delivered,['paste','copy','save']);
    assert.ok(await p.evaluate(()=>log.filter(x=>x==='offer').length===1&&!log.includes('imageSend')));
    assert.deepEqual(errors,[]);
    console.log('PASS Chromium WebRTC to aiortc, packaged UI, '+data.length+' bytes, paste/copy/save, bad digest rejected, suspend cancels partial picture, same connection resumes');
  }catch(e){
    console.error(await p.evaluate(()=>[document.querySelector('#app')?.dataset.status,window.rtc?.connectionState,document.querySelector('.fd-image-msg')?.textContent,window.log?.slice(-10)]),errors);
    throw e;
  }finally{
    proc.stdin.end('{"op":"stop"}\n');await b.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
