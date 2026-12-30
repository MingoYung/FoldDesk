'use strict';
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const path=require('node:path');
const dir=path.dirname(path.resolve(process.argv[2]));

async function panel(browser,w,h,available=true){
    const {p,ctx,errors}=await open(browser,w,h);
    try{
        await ready(p);
        await p.evaluate(has=>{
            stat(false,{standbyV:1});
            Object.assign(pref,{pushAvailable:has,pushOn:false,pushState:'off'});
            const old=FoldDeskNative.call;
            FoldDeskNative.call=(id,op,args)=>{
                if(op!=='noticePrefs')return old(id,op,args);
                const changes=JSON.parse(args);
                log.push({op,...changes});
                if('push' in changes)Object.assign(pref,{pushOn:changes.push,pushState:'not_configured'});
                setTimeout(()=>foldDeskNativeReply(id,pref,null),3);
            };
            foldDeskForeground(false,true);
        },available);
        await delay(160);
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-notice').click();
        const toggle=p.getByRole('switch',{name:/华为系统推送/});
        await p.getByText(/外网状态提醒/).first().waitFor();
        if(!available){
            assert.equal(await toggle.count(),0);
            console.log('PASS standard variant hides HMS option');
            return;
        }
        await toggle.waitFor();
        await toggle.scrollIntoViewIfNeeded();
        assert.equal(await toggle.getAttribute('aria-checked'),'false');
        await p.getByText(/不含会话标题、短号和聊天正文/).waitFor();
        await p.screenshot({path:path.join(dir,'push-off-'+w+'.png')});
        await toggle.click();
        await p.getByText(/电脑端尚未配置华为推送/).waitFor();
        assert.equal(await toggle.getAttribute('aria-checked'),'true');
        assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
        await p.screenshot({path:path.join(dir,'push-on-'+w+'.png')});
        await toggle.click();
        await p.getByText(/不含会话标题、短号和聊天正文/).waitFor();
        const prefs=await p.evaluate(()=>log.filter(m=>m.op==='noticePrefs'));
        assert.deepEqual(prefs,[true,false].map(push=>({op:'noticePrefs',events:['ask','done'],away:true,push})));
        assert.deepEqual(errors,[]);
        console.log('PASS HMS opt-in, missing host, opt-out, preserved filters and away',w,h);
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try {
        await panel(b,360,780,false);
        for(const wh of [[360,780],[720,784],[820,378]])await panel(b,...wh);
    }finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
