'use strict';
// The same scenarios run against both signed releases. No external connections, hardware or clipboard.
const {open,ready}=require('./phone21.cjs');
const {setup}=require('./voice20.cjs');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const assert=require('node:assert/strict');
const compare=process.argv.includes('--before');
const cases=[];
const check=(name,fn)=>cases.push([name,fn]);
const turbo=async(b,fn,hidden=false)=>{
  const {ctx,p,errors}=await open(b,360,780,hidden);
  try{
    if(!hidden)await ready(p);
    else await p.waitForFunction(()=>window.foldDeskLiveReady);
    const r=await fn(p);assert.deepEqual(errors,[]);return r;
  }finally{await ctx.close();}
};
check('manual cancel during launch',b=>turbo(b,async p=>{
  await p.locator('#fdl-entry-btn').click();await p.locator('#fd-open-connect').click();
  const primary=p.locator('#fdl-conn-action-btn');
  await primary.click();await p.waitForFunction(()=>window.stopped);
  await p.evaluate(()=>{window.deferConnect=true;});await primary.click();
  await p.waitForFunction(()=>window.replyOld);
  const disabled=await primary.isDisabled();
  if(!disabled)await primary.click();
  await p.evaluate(()=>replyOld());await delay(680);
  return await p.evaluate(disabled=>({pass:!disabled&&stopped&&document.querySelector('#app').dataset.status!=='connected',
     disabled,manualStop:stopped,state:document.querySelector('#app').dataset.status}),disabled);
}));
check('WSS lost before bridge reply',b=>turbo(b,async p=>{
  await p.evaluate(()=>{
    const bridge=FoldDeskNative,call=bridge.call;
    window.starts=0;window.firstOpen=false;
    bridge.turboSend=()=>firstOpen;
    bridge.call=(id,op,arg)=>{
      if(op==='turboConnect'){
        window.firstOpen=++window.starts>1;
        if(!firstOpen)foldDeskTurboClosed('closed at startup');
      }
      call(id,op,arg);
    };
    bg(false);
  });
  await delay(2850);
  return await p.evaluate(()=>({pass:starts===2&&firstOpen&&document.querySelector('#app').dataset.status==='connected',starts,firstOpen,state:document.querySelector('#app').dataset.status}));
},true));
check('WSS rejected by policy',b=>turbo(b,async p=>{
  await p.evaluate(()=>{
    const bridge=FoldDeskNative,call=bridge.call;
    window.starts=0;window.offers=0;
    bridge.call=(id,op,arg)=>{
      if(op==='turboConnect'){window.starts++; setTimeout(()=>foldDeskNativeReply(id,null,'检测到应用可见的 VPN'),3);return;}
      if(op==='offer')window.offers++;
      call(id,op,arg);
    };
    const Orig=window.RTCPeerConnection;window.RTCPeerConnection=class extends Orig {constructor(...a){super(...a);window.offers++;}};
    bg(false);
  });await delay(2100);
  return await p.evaluate(()=>({pass:starts===1&&offers===0&&document.querySelector('#app').dataset.status==='error',starts,offers,state:document.querySelector('#app').dataset.status}));
},true));
check('after resume renders frozen',b=>turbo(b,async p=>{
  await p.evaluate(()=>{
    stat(false,{standbyV:1,repairV:1});
    foldDeskStandby(300);bg(true);foldDeskForeground(true,true,true);bg(false);
  });
  await p.waitForFunction(()=>sent.at(-1)?.type==='resume');
  await p.evaluate(()=>{
    foldDeskTurboMessage({type:'standbyAck',id:sent.at(-1).id,paused:false});
    window.beat=setInterval(()=>{stat(false,{standbyV:1,repairV:1});foldDeskTurboTelemetry({rendered:0,videoFps:0,videoBps:600000,downBytes:1024,hasVideoSample:true});},300);
  });
  await delay(4700);
  return await p.evaluate(()=>{const requests=sent.filter(m=>m.type==='keyframe').length;return {pass:requests>0&&requests<=2&&count('turboConnect')===1,requests,starts:count('turboConnect')};});
}));
async function rtc(b,mode){
  const {ctx,p,errors}=await setup(b,false,'manualPending');
  try{
    await p.evaluate(mode=>{
      const peer=window.first=fixturePeer;
      window.packets=[];window.calls=0;
      const get=peer.getStats.bind(peer),send=channel.send.bind(channel);
      peer.iceConnectionState=peer.connectionState='connected';
      channel.send=raw=>{packets.push(JSON.parse(raw).type);send(raw);};
      peer.getStats=async()=>{
        calls++;
        if(mode==='stuck')return new Promise(()=>{});
        const r=await get();
        if(mode==='frozen'||mode==='recover'){
          r.set('v',{type:'inbound-rtp',id:'v',kind:'video',timestamp:performance.now(),bytesReceived:calls*10240,
            framesDecoded:mode==='recover'&&packets.includes('keyframe')?calls+8:8});
        }
        return r;
      };
      const push=()=>sendStatus(false,{standbyV:1,repairV:1,switch:'a'.repeat(32)});
      push();if(mode!=='oneWay')window.beat=setInterval(()=>{if(channel===first.dc&&channel.readyState==='open')push();},760);
    },mode);
    await delay(mode==='recover'?8400:15200);
    assert.deepEqual(errors,[]);
    return await p.evaluate(mode=>{
      const n=packets.filter(t=>t==='keyframe').length, attempts=log.filter(x=>x==='offer').length;
      const state=document.querySelector('#app').dataset.status;
      const closed=first.dc.readyState==='closed';
      return {pass:mode==='recover'?n>0&&n<=2&&!closed&&attempts===0&&state==='connected':
        closed&&attempts===1&&(mode!=='frozen'||n>0),closed,attempts,n,calls,state};
    },mode);
  }finally{await ctx.close();}
}
for(const m of ['oneWay','stuck','frozen','recover'])check('RTC '+m,b=>rtc(b,m));
(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--use-fake-device-for-media-stream','--mute-audio']});
  try{
    const results=await Promise.allSettled(cases.map(async([name,run])=>{
      const r=await run(b);console.log(r.pass?'PASS':compare?'REPRO':'FAIL',name,JSON.stringify(r));
      if(!compare)assert.ok(r.pass,name);
    }));
    for(const r of results)if(r.status==='rejected'){console.error(r.reason);process.exitCode=1;}
  }finally{await b.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
