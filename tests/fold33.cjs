'use strict';
const path=require('node:path'),{pathToFileURL}=require('node:url'),assert=require('node:assert/strict');
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const dir=path.dirname(path.resolve(process.argv[2]));
const shot=(page,name)=>page.screenshot({path:path.join(dir,'layout33-'+name+'.png')});
async function phone(b){
 const {ctx,p,errors}=await open(b,360,780);
 try{
    await ready(p);
    await p.evaluate(()=>{
        Object.assign(pref,{pushAvailable:true,pushOn:true,pushState:'ready',pushCode:'80000000',pushAge:682,pushResult:'accepted',receivedCount:124,
          recent:[{id:'test',source:'Codex',event:'ask',sessionCode:'C3331258',sessionTitle:'折叠屏展开后传输面板与远程桌面重新连接问题，新的进度需要确认',receivedAtMs:Date.now()}]});
        stat(false,{standbyV:1,fileReceive:true});
        window.dispatchEvent(new Event('folddesk:foreground'));
    });
    await p.locator('#fdl-entry-btn').click();
    await delay(260);
    for(const [width,height] of [[360,780],[760,686],[820,378],[320,640],[690,672],[411,880]]){
        await p.setViewportSize({width,height});
        await delay(180);
        for(const tab of ['input','notice','sound','share','connect']){
            const t=p.locator('#fd-open-'+tab);await t.click();
            if(tab==='notice'){
                const btn=p.locator('[aria-controls="fd-push-help"]');
                if(await btn.getAttribute('aria-expanded')!=='true'){
                     // Click on the visible control without Playwright's automatic scroll during a transition.
                     await delay(190);
                     const rect=await btn.boundingBox();
                     assert.ok(rect && rect.y>0 && rect.y+rect.height<=height);
                     await p.mouse.click(rect.x+rect.width/2,rect.y+rect.height/2);
                     assert.equal(await btn.getAttribute('aria-expanded'),'true');
                 }
            }
            await delay(245);
            const data=await p.evaluate(()=>{
                const body=document.querySelector('.fdl-drawer-body'),d=document.querySelector('#fdl-drawer');
                const box=d.getBoundingClientRect();
                const errors=[];
                for(const e of document.querySelectorAll('.topbar button,#fdl-drawer button,#fdl-drawer .fdl-card,#fdl-drawer .fd-state-row')){
                    if(e.offsetWidth===0)continue;
                    const r=e.getBoundingClientRect();
                    if(r.left< -1 || r.right>innerWidth+1 || (d.contains(e)&&(r.left<box.left-1 || r.right>box.right+1)))
                        errors.push([e.id||e.className,'edge',r.left,r.right,innerWidth]);
                    if(e.matches('button')&&e.scrollWidth>e.clientWidth+3&&!e.querySelector('.sr-only'))
                        errors.push([e.id||e.className,'inside',e.clientWidth,e.scrollWidth]);
                }
                return {errors,scroll:body.scrollTop,body:body.clientHeight,top:box.top};
            });
            if(data.scroll>1||data.errors.length)console.log(width,tab,data);
            if(tab==='share'||tab==='notice')await shot(p,tab+'-'+width);
            assert.deepEqual(data.errors,[]);
            assert.ok(data.scroll<=1,'Newly selected section must start at the top');
            assert.ok(data.body>90&&data.top>=0);
            if(tab==='share')assert.ok(await p.getByRole('button',{name:'从电脑接收文件'}).isEnabled());
            if(tab==='notice')await p.locator('.fdl-drawer-body').evaluate(e=>e.scrollTop=e.scrollHeight);
        }
        await p.locator('#fd-open-connect').focus();
        await p.keyboard.press('End');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'fd-open-share');
        await p.keyboard.press('Home');
        assert.equal(await p.evaluate(()=>document.activeElement.id),'fd-open-connect');
        console.log('PASS 5 tabs, fold/rotate, focus, transfer',width,height);
    }
    assert.deepEqual(errors,[]);
 }finally{await ctx.close();}
}
async function desktop(b){
 const p=await b.newPage({viewport:{width:1040,height:700}});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 p.setDefaultTimeout(4200);
 try{
    await p.route(/^https?:/,r=>r.abort());
    await p.addInitScript(()=>{
        const handlers=[];window.calls=[];
        window.feed=state=>handlers.forEach(h=>h({data:{type:'state',status:'connected',paired:true,nativeDrag:true,lan:'https://192.0.2.16:8820',
              deviceName:'HUAWEI Mate X6 · 折叠屏手机',name:'工作站 · 家里的电脑',interfaces:[{name:'以太网',address:'192.0.2.16'}],address:'192.0.2.16',...state}}));
        window.chrome.webview={postMessage(m){calls.push(m)},addEventListener(k,h){if(k==='message')handlers.push(h)}};
    });
    await p.goto(pathToFileURL(path.join(dir,'payload/ui/index.html')).href);
    for(const [width,height] of [[1040,700],[820,600],[720,520],[610,470],[590,440]]){
       await p.setViewportSize({width,height});
       await p.evaluate(()=>feed({fileStage:''})); await delay(480);
       const btn=p.locator('#live-send-file-btn');await btn.focus();
       await p.keyboard.press('Enter');
       await p.evaluate(()=>document.querySelector('#live-send-file-btn').click());
       await delay(290);
       assert.ok(await btn.isDisabled());
       assert.equal(await p.evaluate(()=>calls.filter(c=>c.action==='sendFile').length),1);
       await p.evaluate(()=>{calls=[];feed({fileStage:'confirming'})});
       await delay(260);await shot(p,'desktop-'+width);
       const size=await btn.boundingBox();
       assert.ok(size.x>=0&&size.x+size.width<=width+1&&size.y>=0&&size.y+size.height<=height+1);
       assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
       await p.evaluate(()=>feed({fileStage:'cancelled'}));
       assert.ok(await btn.isEnabled());
       console.log('PASS keyboard activation, one request, cancelled state',width,height);
    }
    assert.deepEqual(errors,[]);
 }finally{await p.close();}
}
(async()=>{
 const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
 try{await desktop(b);await phone(b);}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
