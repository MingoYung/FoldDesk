'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const {open,ready,waiting,talking}=require('./phone21.cjs');
const dir=path.dirname(path.resolve(process.argv[2]));
async function desktop(b,w,h){
    const p=await b.newPage({viewport:{width:w,height:h}});
    const errors=[];
    p.on('pageerror',e=>errors.push(e.message));
    await p.addInitScript(()=>{
        const handlers=[];
        window.msgs=[];
        window.feed=e=>handlers.forEach(fn=>fn(e));
        window.chrome.webview={postMessage(m){msgs.push(m)},addEventListener(type,fn){if(type==='message')handlers.push(fn)}};
    });
    await p.goto(require('node:url').pathToFileURL(path.join(dir,'payload/ui/index.html')).href);
    const feed=state=>p.evaluate(extra=>feed({data:{type:'state',status:'connected',paired:true,deviceName:'折叠屏手机',name:'测试电脑',...extra}}),state);
    const send=p.locator('#live-send-file-btn');
    await feed({});
    await send.waitFor();
    await p.screenshot({path:path.join(dir,'send-'+w+'.png')});
    const box=await send.boundingBox();
    assert.ok(box.x>=0&&box.y>=0&&box.x+box.width<=w&&box.y+box.height<=h,JSON.stringify(box));
    assert.ok(await send.evaluate(e=>e.scrollWidth<=e.clientWidth+1 && e.scrollHeight<=e.clientHeight+1));
    await send.click();
    assert.ok(await send.isDisabled());
    assert.equal(await send.getAttribute('aria-busy'),'true');
    await send.evaluate(el=>el.click());
    assert.deepEqual(await p.evaluate(()=>msgs.filter(m=>m.action==='sendFile')),[{action:'sendFile'}]);
    for(const state of [{standby:true},{fileStage:'choosing'},{fileStage:'confirming'},{fileStage:'sending'}]){
        await feed(state);
        assert.ok(await send.isDisabled());
    }
    for(const [fileStage,remark] of [['sent','尚未'],['saved','确认保存'],['error','未完成'],['cancelled','取消']]){
        await feed({fileStage});
        assert.ok(await send.isEnabled());
        assert.ok((await p.locator('#live-banner-desc').textContent()).includes(remark));
    }
    await feed({status:'ready',paired:false});
    assert.ok(!await send.isVisible()&&await send.isDisabled());
    assert.deepEqual(errors,[]);
    await p.close();
    console.log('PASS desktop send, standby, busy, receipt, unpaired',w,h);
}

async function mobile(b){
    const {p,ctx,errors}=await open(b,360,780);
    try{
        await ready(p);
        await p.evaluate(()=>{
            stat(false,{fileReceive:true});
            const old=FoldDeskNative.call;
            window.ops=[];
            FoldDeskNative.call=(id,op,args)=>{
                if(op!=='receiveFile')return old(id,op,args);
                const a=JSON.parse(args);
                ops.push(a.op);
                if(a.op==='end'){window.finish=err=>foldDeskNativeReply(id,{},err);return;}
                setTimeout(()=>foldDeskNativeReply(id,{at:(a.at||0)+(a.data?atob(a.data).length:0)},null),3);
            };
            window.down=fields=>foldDeskTurboMessage({type:'download',id:'d'.repeat(32),...fields});
        });
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-sound').click();
        await p.locator('#fd-voice-auto').click();await waiting(p);
        await p.locator('#fdl-drawer-close').click();
        await p.evaluate(()=>{sent.length=0;log.length=0;});
        const n=200;
        const result=await p.evaluate(async n=>{
            const pause=()=>new Promise(r=>setTimeout(r,15));
            for(let i=0;i<n;i++){
                stat(true);stat(true);await pause();
                stat(false);stat(false);await pause();
            }
            return {enable:sent.filter(x=>x.type==='microphone'&&x.enabled).length,
                   disable:sent.filter(x=>x.type==='microphone'&&!x.enabled).length,
                   bridge:count('turboTalk'),disarm:count('micDisarm')};
        },n);
        assert.deepEqual(result,{enable:n,disable:n,bridge:n*2,disarm:0});
        console.log('PASS',n,'back-to-back demands, exact stop/start count, no duplicate or reopen');
        await p.evaluate(()=>stat(true));await talking(p);
        await p.evaluate(()=>stat(true,{microphone:'error'}));
        await p.waitForFunction(()=>count('micDisarm')===1);
        await p.evaluate(()=>stat(true));await talking(p);
        assert.equal(await p.evaluate(()=>count('turboLead')),1);
        for(const fail of [false,true]){
            await p.evaluate(()=>{
                ops.length=0;sent.length=0;window.finish=null;
                down({op:'choosing'});down({op:'offer',name:'第 2 段，测试.bin',size:3});
            });
            const accept=p.getByText('接收并保存',{exact:true});
            await accept.waitFor({timeout:3000});
            await delay(350);
            if(!fail)await p.screenshot({path:path.join(dir,'receive-360.png')});
            assert.deepEqual(await p.evaluate(()=>[ops.length,sent.some(m=>m.type==='download')]),[0,false]);
            await accept.click();
            await p.waitForFunction(()=>sent.some(m=>m.op==='next'&&m.at===0));
            await p.evaluate(()=>down({op:'part',at:0,data:'AQID',wait:true}));
            await p.waitForFunction(()=>sent.some(m=>m.op==='next'&&m.at===3));
            await p.evaluate(()=>down({op:'end',size:3,sha:'e'.repeat(64)}));
            await p.waitForFunction(()=>!!window.finish);
            assert.equal(await p.evaluate(()=>sent.some(m=>m.op==='saved')),false);
            await p.evaluate(fail=>finish(fail?'校验失败':null),fail);
            await p.waitForFunction(()=>sent.some(m=>m.op==='saved'||m.op==='cancel'));
            assert.deepEqual(await p.evaluate(()=>sent.filter(m=>m.type==='download').map(m=>m.op)),['next','next',fail?'cancel':'saved']);
            await talking(p);
        }
        await p.evaluate(()=>{bg(true);stat(true);});
        await p.waitForFunction(()=>count('micDisarm')===2);
        assert.deepEqual(errors,[]);
        console.log('PASS re-arm after sink error, simultaneous voice and desktop offers, explicit consent, withheld receipt, rejected digest, background stop');
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
    try{
        for(const size of [[940,635],[590,440]])await desktop(b,...size);
        await mobile(b);
    }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
