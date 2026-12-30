'use strict';
const assert=require('node:assert/strict');
const {open,ready}=require('./phone21.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');

async function run(b){
    const {ctx,p,errors}=await open(b,360,780);
    const button=p.locator('#fdl-conn-action-btn');
    try {
        await ready(p);
        await p.evaluate(()=>stat(false,{standbyV:1}));
        for(let i=1;i<=60;i++){
            await p.evaluate(()=>{
                if(!foldDeskStandby(300))throw Error('no standby');
                bg(true);foldDeskForeground(true,true,true);bg(false);
            });
            await p.waitForFunction(()=>sent.at(-1)?.type==='resume');
            let actual=await p.evaluate(()=>{
                const id=sent.at(-1).id;
                const ack=n=>foldDeskTurboMessage({type:'standbyAck',id:n,paused:false});
                const at=count('resumeTicket');
                ack(id-1);const stale=count('resumeTicket');
                ack(id);ack(id);
                stat(false,{standbyV:1});
                return [stale-at,count('resumeTicket')-at,count('turboConnect')];
            });
            assert.deepEqual(actual,[0,1,1]);
        }
        console.log('PASS 60 same-link returns, 60 stale ACK and 60 duplicate ACK ignored, fresh handoff only on matching ACK');
        await p.evaluate(()=>{foldDeskStandby(300);bg(true);foldDeskForeground(true,true,false);bg(false);});
        await ready(p);
        await p.waitForFunction(()=>count('turboConnect')===2);
        await p.locator('#fdl-entry-btn').click();
        await p.locator('#fd-open-connect').click();
        await button.click();
        await p.waitForFunction(()=>window.stopped);
        await p.evaluate(()=>{window.busy=2;log.length=0;});
        await button.click();await ready(p);
        assert.deepEqual(await p.evaluate(()=>[log.filter(m=>m.op==='route'&&m.prepare).length,
            count('turboConnect'),count('startAuto')]),[3,1,1]);
        console.log('PASS stale transport replaced once, one manual tap recovers after two offline preparation attempts');
        await button.click();await p.waitForFunction(()=>window.stopped);
        await p.evaluate(()=>{window.busy=5;window.reason='VPN 检测到不受支持的网络';log.length=0;});
        await button.click();
        await delay(1550);
        assert.deepEqual(await p.evaluate(()=>[log.filter(m=>m.op==='route'&&m.prepare).length,
            count('turboConnect')]),[1,0]);
        assert.deepEqual(errors,[]);
        console.log('PASS policy errors do not redial');
    }finally{await ctx.close();}
}
(async()=>{
    const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking']});
    try{await run(b);}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
