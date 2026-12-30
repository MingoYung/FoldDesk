'use strict';
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const dir=path.dirname(path.resolve(process.argv[2]));
async function panel(b,w,h,mode) {
    const {ctx,p,errors}=await open(b,w,h);
    try{
        await ready(p);
        await p.evaluate(mode=>{
            stat(false,{standbyV:1});
            Object.assign(pref,{pushAvailable:true,pushOn:true,pushState:'ready',pushAge:85,
                pushResult:'accepted',pushCode:'80000000',backgroundCheck:'在后台收到过新提醒'});
            if(mode==='disabled')Object.assign(pref,{wanted:false,running:false,state:'stopped',pushOn:false});
            if(mode==='permission')Object.assign(pref,{canPostTasks:false,channelEnabled:false});
            foldDeskForeground(false,true);
        },mode);
        await delay(170);
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-notice').click();
        const refresh=p.locator('#fdl-notice-refresh-btn');
        await refresh.waitFor();
        const count=()=>p.evaluate(()=>log.filter(m=>m.op==='noticeStatus' && m.refresh===true).length);
        assert.equal(await count(),0);
        if(mode==='active'){
            await p.locator('[aria-controls="fd-push-help"]').click();
            const r=p.locator('#fd-push-receipt');
            assert.match(await r.innerText(),/1 分钟前.*受理.*核实.*80000000/);
            await p.locator('#fd-push-help').scrollIntoViewIfNeeded();
            await delay(325);
            await p.screenshot({path:path.join(dir,'notice33-'+w+'.png')});
            await refresh.click();
            assert.equal(await count(),1);
            assert.ok(await refresh.isDisabled());
            assert.match(await refresh.innerText(),/正在刷新/);
            await p.evaluate(()=>{
                Object.assign(pref,{pushResult:'declined',pushCode:'SECRET',lastPollOkAtMs:Date.now()});
                window.dispatchEvent(new Event('folddesk:foreground'));
            });
            await p.getByText('已收到电脑的新回应。').waitFor();
            assert.match(await r.innerText(),/未受理/);
            assert.ok(!(await p.locator('body').innerText()).includes('SECRET'));
            await p.evaluate(()=>{
                Object.assign(pref,{pushState:'expired',pushResult:null,pushCode:null});
                window.dispatchEvent(new Event('folddesk:foreground'));
            });
            await p.getByText(/绑定已过期/).first().waitFor();
            assert.ok(await r.isHidden());
            assert.equal(await count(),1);
        }else{
            await refresh.click();await delay(250);
            assert.equal(await count(),0);
            assert.ok(!await p.evaluate(()=>log.some(m=>['noticeDisable','noticeEnable','noticeTest','noticePrefs'].includes(m.op))));
        }
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        assert.deepEqual(errors,[]);
        console.log('PASS notification report, recheck, no automatic consent',mode,w,h);
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try{
        for(const wh of [[360,780],[720,784],[820,378]])await panel(b,...wh,'active');
        for(const mode of ['disabled','permission'])await panel(b,360,780,mode);
    }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
