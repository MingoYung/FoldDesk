'use strict';
const {open,ready,waiting}=require('./phone21.cjs');
const {setup}=require('./voice20.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const dir=path.dirname(path.resolve(process.argv[2]));
async function relay(browser) {
    const {ctx,p,errors}=await setup(browser);
    try {
        await waiting(p);
        const values=await p.evaluate(()=>{
            const sent=[],accepted=[];
            const orig=channel.send;
            channel.send=data=>{sent.push(JSON.parse(data));orig(data)};
            FoldDeskNative.noticeMask=()=>17;
            FoldDeskNative.receiveStandbyNotice=raw=>{
                const packet=JSON.parse(raw);
                accepted.push(packet.item.id);
                return packet.item.id==='posted';
            };
            sendStatus(false,{standbyV:1});
            toBackground();
            const request=sent.at(-1);
            const notice=(key,id=request.id)=>channel.onmessage({data:JSON.stringify({
                type:'standbyNotice',id,epoch:'a'.repeat(16),item:{id:key}
            })});
            notice('wrong',request.id+1);
            notice('blocked');
            notice('posted');
            return [request.type,request.noticeMask,accepted,sent.filter(m=>m.type==='noticeAck').map(m=>m.noticeId)];
        });
        assert.deepEqual(values,['standby',17,['blocked','posted'],['posted']]);
        assert.deepEqual(errors,[]);
        console.log('PASS WebRTC JS bridge filter and hold ID, ACK only after native delivery');
    }finally{await ctx.close();}
}
async function panel(browser,w,h){
    const {p,ctx,errors}=await open(browser,w,h);
    try{
        await ready(p);
        await p.evaluate(()=>{
            stat(false,{standbyV:1});
            Object.assign(pref,{permissionGranted:true,systemNotificationsEnabled:true,discovery:true,
                lastVia:'后台保持连接',backgroundCheck:'上次在后台时收到电脑回应 4 次',receivedCount:3,recent:[
                {receivedAtMs:Date.now(),event:'ask',source:'Codex',sessionCode:'572AEA90',
                  title:'Codex · 后台通知与切网验收',body:'#572AEA90 · 有问题需要你回复'},
                {receivedAtMs:Date.now(),event:'done',source:'Antigravity',sessionCode:'B881C074',
                  title:'Antigravity · 手机图片直接粘贴与输入法删除键回归检查',body:'#B881C074 · 本轮已完成'},
                {receivedAtMs:Date.now(),event:'done',source:'Codex',sessionCode:'CA975612',
                  title:'Codex · 未命名会话',body:'#CA975612 · 本轮已完成'}]});
            foldDeskForeground(false,true);
        });
        await delay(160);
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-notice').click();
        const list=p.locator('#fdl-notice-recent');
        await list.waitFor();
        await list.scrollIntoViewIfNeeded();
        await delay(360);
        await p.getByText(/上次在后台时收到电脑回应 4 次/).first().waitFor();
        const text=await list.innerText();
        for(const key of ['后台通知与切网验收','#572AEA90','#B881C074','未命名会话','#CA975612']) assert.ok(text.includes(key),text);
        assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        assert.ok(await list.evaluate(el=>[...el.querySelectorAll('.fdl-notice-code')].every(code=>code.offsetHeight<24)));
        await p.screenshot({path:path.join(dir,'notice23-'+w+'.png')});
        assert.deepEqual(errors,[]);
        console.log('PASS session history, long and unnamed titles, no horizontal overflow',w,h);
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try {
        await relay(b);
        for(const wh of [[360,780],[720,784]])await panel(b,...wh);
    }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
