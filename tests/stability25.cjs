'use strict';
// Use unmodified assets extracted from the APK. Native bridge and peer are local fakes.
const {setup}=require('./voice20.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const baseline=process.argv.includes('--baseline');

async function check(browser,scenario) {
    const {ctx,p,errors}=await setup(browser,false,'manualPending');
    try {
        await p.evaluate(()=>{
            const pc=window.original=fixturePeer;
            const stats=pc.getStats.bind(pc);
            const tx=channel.send.bind(channel);
            window.sent=[];
            channel.send=raw=>{sent.push(JSON.parse(raw).type);tx(raw);};
            pc.iceConnectionState=pc.connectionState='connected';
            window.mode='ok';
            pc.getStats=async()=>{
                const rows=await stats();
                if(mode==='reject')throw Error('stats unavailable');
                if(mode==='missing')rows.delete('b');
                if(mode==='empty')rows.clear();
                if(mode==='blocked') {
                    rows.delete('a');
                    rows.get('b').candidateType='relay';
                }
                return rows;
            };
            window.change=val=>{
                pc.connectionState=pc.iceConnectionState=val;
                pc.oniceconnectionstatechange?.();
                pc.onconnectionstatechange?.();
            };
        });
        if(scenario==='controls'){
            await p.evaluate(()=>sendStatus(false,{fileReceive:true}));
            await p.locator('#fdl-drawer-close').click();
            await p.locator('#fdl-entry-btn').click();
            await p.locator('#fd-open-share').click();
            const button=p.locator('.fd-inbox > button');
            assert.ok(await button.isEnabled());
            await p.evaluate(()=>change('disconnected'));
            await p.waitForFunction(()=>document.querySelector('#status-label').textContent==='恢复中');
            assert.ok(await button.isDisabled());
            assert.equal(await p.locator('.fd-latency').textContent(),'');
            assert.ok(await p.locator('.fdl-link-progress').isVisible());
            await p.evaluate(()=>{change('connected');original.dc.onopen();});
            await p.waitForFunction(()=>document.querySelector('#status-label').textContent==='已连接');
            assert.ok(await button.isEnabled());
            assert.ok(await p.locator('.fdl-link-progress').isHidden());
            console.log('PASS short interruption keeps canvas, masks stale RTT and prevents file action until recovery');
        }else if(scenario==='blips'){
            const state=await p.evaluate(async()=>{
                const tick=ms=>new Promise(r=>setTimeout(r,ms));
                for(let i=0;i<30;i++){
                    if(i%4===0)change('disconnected');
                    else {window.mode=['ok','empty','missing','reject'][i%4];original.dc.onopen();}
                    await tick(20);
                    if(original.dc.readyState!=='open')return {closed:true,i};
                    mode='ok';change('connected');original.dc.onopen();
                    await tick(45);
                }
                return {same:original===fixturePeer,connected:original.dc.readyState==='open',
                    closes:log.filter(x=>x==='close'||x==='offer').length,
                    releases:sent.filter(x=>x==='release').length,pings:sent.filter(x=>x==='ping').length};
            });
            if (baseline) assert.equal(state.closed,true);
            else assert.ok(state.same&&state.connected&&state.closes===0&&state.releases>=29&&state.pings>=29,JSON.stringify(state));
            console.log(baseline?'REPRO old peer closed':'PASS 30 network and statistics interruptions on the same peer',state);
        } else if (scenario==='blocked'||scenario==='vpn') {
            await p.evaluate(s=>{
                change('disconnected');
                if(s==='vpn')foldDeskUnsafeRoute();
                else{mode='blocked';original.dc.onopen();}
            },scenario);
            await p.waitForFunction(()=>original.dc.readyState==='closed');
            await delay(800);
            assert.ok(await p.evaluate(()=>!log.includes('offer') && document.querySelector('#app').dataset.status==='error'));
            console.log('PASS stops on',scenario,'even with incomplete stats or pending grace');
        } else if (scenario==='manual'){
            await p.locator('#fdl-drawer-close').click();
            await p.locator('#fdl-entry-btn').click();
            await p.locator('#fd-open-connect').click();
            await p.evaluate(()=>change('disconnected'));
            await p.locator('#fdl-conn-action-btn').click();
            await delay(6800);
            assert.ok(await p.evaluate(()=>original.dc.readyState==='closed'&&!log.includes('offer')));
            console.log('PASS manual disconnect cancels recovery');
        } else {
            const then=Date.now();
            await p.evaluate(s=>change(s==='hard'?'failed':'disconnected'),scenario);
            if(scenario==='timeout'){
                await delay(3500);
                assert.ok(await p.evaluate(()=>original.dc.readyState==='open'));
                await p.evaluate(()=>change('disconnected'));
            }
            await p.waitForFunction(()=>fixturePeer!==original&&channel.readyState==='open',null,{timeout:5200});
            const elapsed=Date.now()-then;
            if(scenario==='timeout')assert.ok(elapsed>=5900&&elapsed<8500);
            else assert.ok(elapsed<4000);
            await delay(400);
            assert.equal(await p.evaluate(()=>log.filter(x=>x==='offer').length),1);
            console.log('PASS one reconnect',scenario,elapsed,'ms');
        }
        assert.deepEqual(errors,[]);
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--mute-audio']});
    try {
        await check(b,'blips');
        if(!baseline)await Promise.all(['hard','timeout','blocked','vpn','manual','controls'].map(k=>check(b,k)));
    }finally{await b.close();}
})().catch(err=>{console.error(err);process.exitCode=1});
