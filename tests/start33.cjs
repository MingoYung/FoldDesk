'use strict';
// Run the packaged app with an isolated Android bridge and a controllable peer.
const {setup}=require('./voice20.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
async function test(browser,mode) {
    const {ctx,p,errors}=await setup(browser,false,'manualPending');
    try{
        const action=p.locator('#fdl-conn-action-btn');
        await p.locator('#fdl-drawer-close').click();
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-connect').click();
        await action.click();
        await p.waitForFunction(()=>log.includes('stopAuto'));
        await p.evaluate(mode=>{
            log.length=0;
            const proto=window.RTCPeerConnection.prototype;
            const succeed=proto.setRemoteDescription;
            window.handshakes=0;
            proto.setRemoteDescription=async function(...args) {
                if(++handshakes===1||mode==='twice'){
                    window.stalled=this;
                    if(mode!=='timeout')setTimeout(()=>{
                        this.connectionState='failed';
                        this.onconnectionstatechange?.();
                    },80);
                    return;
                }
                return await succeed.apply(this,args);
            };
        },mode);
        const t0=Date.now();
        await action.click();
        await p.waitForFunction(()=>window.stalled?.dc.readyState==='closed',null,{timeout:18500,polling:20});
        const elapsed=Date.now()-t0;
        if(mode==='cancel'){
            assert.equal(await action.getAttribute('data-fdl-action'),'disconnect');
            await action.click({timeout:900});
            await delay(1200);
            assert.deepEqual(await p.evaluate(()=>[handshakes,log.includes('stopAuto'),document.querySelector('#app').dataset.status]),[1,true,'disconnected']);
        }else{
            const expect=mode==='twice'?'error':'connected';
            await p.waitForFunction(expect=>document.querySelector('#app').dataset.status===expect,expect,{timeout:3000});
            await delay(850);
            assert.deepEqual(await p.evaluate(()=>[handshakes,log.filter(x=>x==='offer').length,log.includes('wake')]),[2,2,false]);
            if(mode==='timeout')assert(elapsed>=14300&&elapsed<17800);
        }
        assert.deepEqual(errors,[]);
        console.log('PASS handshake',mode,elapsed,'ms to close abandoned peer');
    }finally {await ctx.close();}
}
(async()=>{
    const browser=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try{
        const results=await Promise.allSettled(['twice','cancel','timeout','failed'].map(mode=>test(browser,mode)));
        const failures=results.filter(r=>r.status==='rejected');
        if(failures.length)throw new AggregateError(failures.map(r=>r.reason));
    }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
