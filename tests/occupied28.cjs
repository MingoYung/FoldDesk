'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');

async function test(browser,w,h){
    const {p,ctx,errors}=await open(browser,w,h,true);
    try{
        p.setDefaultTimeout(8000);
        await p.waitForFunction(()=>window.foldDeskLiveReady);
        await p.evaluate(()=>{
            const original=FoldDeskNative.call;
            window.tries=0;
            window.blocked=true;
            FoldDeskNative.call=(id,op,json)=>{
                if(op==='profile')return setTimeout(()=>foldDeskNativeReply(id,{name:'工作电脑',paired:true,
                    fingerprint:'pc1',autoConnect:true,discoveryAvailable:true,discoveryAllowed:true}),3);
                if(op==='turboConnect' && blocked)return setTimeout(()=>foldDeskNativeReply(id,{supported:false}),3);
                if(op==='offer' && blocked){
                    ++tries;
                    return setTimeout(()=>foldDeskNativeReply(id,null,'若刚从后台返回，请稍后重试。若原会话仍在使用，请先断开。','session_busy'),3);
                }
                original(id,op,json);
            };
            bg(false);
        });
        await p.waitForSelector('#app[data-status="error"]');
        await delay(700);
        assert.equal(await p.evaluate(()=>tries),1);
        const label=p.locator('#fdl-entry-btn');
        // The compact header intentionally hides the secondary text at narrow widths.
        await p.screenshot({path:path.join(path.dirname(process.argv[2]),'occupied-'+w+'.png')});
        assert.match(await label.textContent(),/在线/);
        assert.equal(await p.getByText('唤醒并连接',{exact:true}).isVisible(),false);
        assert.ok(await p.getByText('电脑已有连接',{exact:true}).isVisible());
        assert.ok(await p.getByText('会话占用',{exact:true}).isVisible());
        assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        await p.evaluate(()=>window.blocked=false);
        if(w===720){
            await label.click();
            await p.locator('#fd-open-connect').click();
            await p.locator('#fdl-conn-action-btn').click();
        }else await p.locator('#overlay-primary-btn').click();
        await ready(p);
        assert.doesNotMatch(await label.innerText(),/异常/);
        assert.deepEqual(errors,[]);
        console.log('PASS confirmed occupied, no false wake or automatic takeover, retry works',w,h);
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
    try{for(const [w,h] of [[360,780],[720,784],[820,378]])await test(b,w,h);}
    finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
