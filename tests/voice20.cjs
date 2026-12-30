// Simulated paired WAN transport. Only Web Audio, audio tracks and the packaged UI
// run for real. No STUN, operating system microphone, speakers or desktop service.
'use strict';
const path=require('node:path');
const assert=require('node:assert/strict');
const {chromium,browserPath,delay}=require('./layout_schemes.cjs');
const web=path.resolve(process.argv[2]);

async function setup(browser,loop=false,mode="") {
  const ctx=await browser.newContext({viewport:{width:384,height:778},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const p=await ctx.newPage();
  p.setDefaultTimeout(4000);
  const errors=[];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  await ctx.route('**/*',r=>r.request().url()==='https://appassets.androidplatform.net/live.html'?
    r.fulfill({status:200,path:web,contentType:'text/html;charset=utf-8'}):r.abort());
  await p.addInitScript(realLoop=>{
    const log=window.log=[], inputs=window.inputs=[], attached=window.attached=[];
    const NativeAudio=window.AudioContext;
    window.engines=[];
    window.AudioContext=class extends NativeAudio {
      constructor(...args){super(...args);engines.push(this);}
    };
    window.FoldDeskNative={
      call(id,op,raw) {
        const args=JSON.parse(raw||'{}');
        log.push(op);
        if(realLoop && op==='offer') {
          replyOnLoop(args).then(data=>foldDeskNativeReply(id,data,null),e=>foldDeskNativeReply(id,null,e.message));
          return;
        }
        if(op==='micPermit' && window.blockPermission) {
          setTimeout(()=>foldDeskNativeReply(id,null,'麦克风权限未获允许'),5);
          return;
        }
        const data=op==='profile'?{paired:true,fingerprint:'paired-synthetic',name:'模拟电脑',autoConnect:true}:
          op==='route'?{discoverIce:true}:op==='offer'?{sdp:'v=0',id:'fixture',usedDiscovery:true}:{};
        setTimeout(()=>foldDeskNativeReply(id,data,null),5);
      },
    };
    navigator.mediaDevices.getUserMedia=async constraints=>{
      log.push('acquire');
      if(!constraints.audio||constraints.video)throw new Error('unexpected media type');
      if(!window.synth) {
        const ctx=window.synth=new NativeAudio();
        const osc=ctx.createOscillator(),gain=window.gain=ctx.createGain();
        osc.frequency.value=718;gain.gain.value=0;
        window.tone=ctx.createMediaStreamDestination();
        osc.connect(gain).connect(tone);osc.start();await ctx.resume();
      }
      const input=tone.stream.getAudioTracks()[0].clone();
      inputs.push(input);
      if(window.deferMic)await new Promise(resolve=>{window.resumeMic=resolve});
      return new MediaStream([input]);
    };
    window.sendStatus=(demand,extra={})=>{
      const state={type:'status',audioV:1,micWatch:'watching',micDemand:demand,microphone:'off',...extra};
      if(realLoop)channel.send(JSON.stringify(state));
      else channel.onmessage({data:JSON.stringify(state)});
    };
    window.toBackground=()=>{
      Object.defineProperty(document,'hidden',{configurable:true,value:true});
      document.dispatchEvent(new Event('visibilitychange'));
    };
    window.measurements=[];
    if(realLoop) {
      // Let the shipped WebRTC stack negotiate two peers inside this process.
      // No public discovery, external signaling, physical inputs or playback.
      const RTC=window.RTCPeerConnection;
      const offline={iceServers:[],bundlePolicy:'max-bundle'};
      const host=window.receiver=new RTC(offline);
      host.ondatachannel=e=>{
        window.channel=e.channel;
        channel.onmessage=evt=>{
          const packet=JSON.parse(evt.data);
          if(packet.type==='audioRoute')log.push('watch:'+packet.watch);
          if(packet.type==='microphone')log.push('pc:'+packet.enabled);
        };
      };
      host.ontrack=e=>{if(e.track.kind==='audio')window.remoteSound=e.track};
      window.RTCPeerConnection=class extends RTC {
        constructor(){super(offline);window.phone=this;}
      };
      window.replyOnLoop=async offer=>{
        await host.setRemoteDescription({type:'offer',sdp:offer.sdp});
        await host.setLocalDescription(await host.createAnswer());
        if(host.iceGatheringState!=='complete')await new Promise(resolve=>{
          host.onicegatheringstatechange=()=>{if(host.iceGatheringState==='complete')resolve()};
        });
        return {id:'offline',sdp:host.localDescription.sdp};
      };
      return;
    }
    window.RTCPeerConnection=class {
      constructor(){this.iceGatheringState='complete';window.fixturePeer=this;}
      addTransceiver(kind){
        if(kind!=='audio')return {};
        const sender={async replaceTrack(track) {
          log.push(track?'attach':'detach');
          if(!track)return;
          if(window.failAttach) throw new Error('测试音轨失败');
          const id=attached.length;
          attached.push(track);
          if(window.deferAttach)await new Promise(resolve=>{window.resumeAttach=resolve});
          if(track.readyState!=='live')return;
          const src=synth.createMediaStreamSource(new MediaStream([track]));
          const analyser=synth.createAnalyser();analyser.fftSize=2048;
          const sink=synth.createMediaStreamDestination();
          src.connect(analyser).connect(sink);
          const floats=new Float32Array(analyser.fftSize);
          const metrics={peak:0,first:null,id};
          measurements.push(metrics);
          const timer=setInterval(()=>{
            if(track.readyState!=='live'){
              clearInterval(timer);src.disconnect();analyser.disconnect();
              sink.stream.getTracks().forEach(t=>t.stop());
              return;
            }
            analyser.getFloatTimeDomainData(floats);
            for(const sample of floats)metrics.peak=Math.max(metrics.peak,Math.abs(sample));
            if(metrics.first===null&&metrics.peak>.1)metrics.first=Math.round(performance.now()-window.requestedAt);
          },8);
        }};
        return {sender,currentDirection:'sendrecv'};
      }
      createDataChannel(){
        this.dc=window.channel={readyState:'connecting',bufferedAmount:0,send(raw){
          const msg=JSON.parse(raw);
          if(msg.type==='microphone')log.push('pc:'+msg.enabled);
          if(msg.type==='audioRoute')log.push('watch:'+msg.watch);
        },close(){this.readyState='closed'}};
        return this.dc;
      }
      async createOffer(){return {sdp:'v=0\r\na=candidate:1 1 UDP 1 127.0.0.1 11111 typ host\r\n',type:'offer'};}
      async setLocalDescription(offer){this.localDescription=offer;}
      async setRemoteDescription(){this.dc.readyState='open';this.dc.onopen();}
      async getStats(){
        const rows=[{id:'pair',type:'candidate-pair',state:'succeeded',selected:true,localCandidateId:'a',remoteCandidateId:'b'},
                    {id:'a',candidateType:'host',protocol:'udp'},{id:'b',candidateType:'srflx',protocol:'udp'}];
        return new Map(rows.map(x=>[x.id,x]));
      }
      close(){this.dc.close();}
    };
  },loop);
  await p.goto('https://appassets.androidplatform.net/live.html');
  await p.waitForSelector('#app[data-status="connected"]');
  if(loop)await p.waitForFunction(()=>window.channel?.readyState==='open' && window.remoteSound);
  await p.evaluate(()=>sendStatus(false,{micWatch:'off'}));
  await p.locator('#fdl-entry-btn').click();
  await p.locator('#fd-open-sound').click();
  await p.evaluate(mode=>{
    window.deferMic=mode==='late';
    window.blockPermission=mode==='blocked';
    sendStatus(false);
    log.length=0;
  },mode);
  if(mode!=='manualPending')await p.locator('#fd-voice-auto').click();
  if(mode!=='blocked' && mode!=='manualPending')await p.waitForFunction(()=>log.includes('watch:true'));
  return {ctx,p,errors};
}
async function exercise(browser) {
  const {ctx,p,errors}=await setup(browser,false,'blocked');
  const click=async()=>p.locator('#fd-voice-auto').click();
  const quiet=async()=>p.waitForFunction(()=>document.getElementById('fdl-mic-pill').title.includes('本机收音'));
  const send=async active=>p.evaluate(active=>{window.requestedAt=performance.now();sendStatus(active)},active);
  const allOff=async()=>p.waitForFunction(()=>inputs.concat(attached).every(t=>t.readyState==='ended')&&engines.every(e=>e.state==='closed')&&document.getElementById('fdl-mic-pill').hidden);
  try {
    await p.locator('.fdl-card[aria-label="麦克风采集控制"] [role="alert"]').waitFor();
    await allOff();
    assert.match(await p.locator('.fdl-card[aria-label="麦克风采集控制"] [role="alert"]').innerText(),/权限/);
    assert.equal(await p.evaluate(()=>inputs.length),0);
    await p.evaluate(()=>{window.blockPermission=false;log.length=0;});
    await click();await quiet();await send(false);
    await delay(540);
    assert.ok(await p.evaluate(()=>log.includes('acquire')&&!log.includes('pc:true')&&!attached.length));
    // Finish the tone BEFORE demand. Only buffered samples can reach this sender.
    const timing=await p.evaluate(async()=>{
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const start=synth.currentTime;
      gain.gain.setValueAtTime(.65,start);
      gain.gain.setValueAtTime(0,start+.115);
      await wait(235);
      const elapsed=synth.currentTime-start;
      window.requestedAt=performance.now();
      sendStatus(true);sendStatus(true);
      return Math.round(elapsed*1000);
    });
    assert.ok(timing>130&&timing<350,'fixture timing '+timing);
    await delay(670);
    const result=await p.evaluate(()=>({log,measurements}));
    assert.deepEqual(result.log.filter(x=>['pc:true','attach'].includes(x)),['pc:true','attach']);
    assert.ok(result.measurements[0].peak>.25,JSON.stringify(result));
    console.log('PASS Web Audio, tone began '+timing+' ms before demand, ended before demand, measured at sender +'+result.measurements[0].first+' ms');
    await send(false);await quiet();
    assert.ok(await p.evaluate(()=>inputs[0].readyState==='live'&&attached[0].readyState==='ended'&&log.includes('pc:false')));
    await send(true);await delay(540);
    assert.ok(await p.evaluate(()=>attached.length===2&&measurements[1].peak<.01),'fresh burst must not repeat old voice');
    await send(false);await quiet();
    await p.evaluate(()=>{window.deferAttach=true});
    await send(true);await p.waitForFunction(()=>window.resumeAttach);
    await send(false);await quiet();
    await p.evaluate(()=>{window.deferAttach=false;resumeAttach()});
    await delay(80);
    assert.ok(await p.evaluate(()=>attached.every(t=>t.readyState==='ended')));
    await quiet();
    await click();await allOff();
    assert.equal(await p.locator('#fd-voice-auto').getAttribute('aria-checked'),'false');
    await p.evaluate(()=>{log.length=0});
    await send(true);await delay(150);
    assert.ok(await p.evaluate(()=>!log.includes('acquire') && !log.includes('pc:true')));
    await click();
    await send(true);
    await p.waitForFunction(()=>log.includes('attach'));
    assert.deepEqual(await p.evaluate(()=>log.filter(x=>['acquire','attach','pc:true'].includes(x))),['acquire','pc:true','attach']);
    await send(false);await quiet();
    await p.evaluate(()=>{window.failAttach=true;sendStatus(true)});
    await allOff();
    assert.equal(await p.locator('#fd-voice-auto').getAttribute('aria-checked'),'true');
    await p.evaluate(()=>{window.failAttach=false});
    await p.waitForFunction(()=>inputs.length===3 && inputs[2].readyState==='live' && attached.at(-1).readyState==='live');
    await send(false);await quiet();
    assert.deepEqual(errors,[]);
    console.log('PASS permission denied, duplicate demand, track reset, cancelled attachment, normal on-demand, failed sender cleanup and recovery');
  } catch(e) {
    console.log(await p.evaluate(()=>({log,measurements,states:engines.map(c=>c.state)})));
    await p.screenshot({path:path.join(path.dirname(web),'voice-fail.png')});throw e;
  } finally {await ctx.close()}
}
async function lifecycle(browser,scenario){
  const {ctx,p,errors}=await setup(browser,false,scenario);
  try {
    if(scenario==='manualPending'){
      await p.evaluate(()=>{window.deferAttach=true});
      await p.locator('#fdl-mic-toggle-btn').click();
      await p.waitForFunction(()=>!!window.resumeAttach);
      await p.evaluate(()=>toBackground());
      await p.waitForFunction(()=>inputs[0].readyState==='ended');
      await p.evaluate(()=>resumeAttach());
      await delay(50);
      assert.ok(await p.evaluate(()=>log.includes('pc:false')&&attached.every(t=>t.readyState==='ended')));
      assert.deepEqual(errors,[]);
      console.log('PASS manual microphone released before delayed attachment resolves');
      return;
    }
    if(scenario==='late'){
      await p.waitForFunction(()=>!!window.resumeMic);
      await p.evaluate(()=>{sendStatus(true);toBackground();resumeMic()});
    }else{
      await p.waitForFunction(()=>document.getElementById('fdl-mic-pill').title.includes('本机收音'));
      if(scenario==='switch') {
        await p.evaluate(()=>{sendStatus(true)});
        await p.waitForFunction(()=>attached.length===1);
        await p.evaluate(()=>foldDeskNetworkChanged(true));
      }else if(scenario==='ended')await p.evaluate(()=>inputs[0].dispatchEvent(new Event('ended')));
      else if(scenario==='lost')await p.evaluate(()=>sendStatus(false,{micWatch:'error'}));
      else if(scenario==='off')await p.locator('#fd-voice-auto').click();
      else if(scenario==='background')await p.evaluate(()=>toBackground());
      else if(scenario==='pagehide')await p.evaluate(()=>dispatchEvent(new Event('pagehide')));
    }
    await p.waitForFunction(()=>inputs.concat(attached).every(t=>t.readyState==='ended')&&
       engines.every(e=>e.state==='closed')&&document.getElementById('fdl-mic-pill').hidden);
    if(scenario==='switch'){
      await p.waitForFunction(()=>log.filter(x=>x==='offer').length===1 && document.getElementById('app').dataset.status==='connected');
      await p.evaluate(()=>sendStatus(false));
      await delay(100);
      assert.equal(await p.locator('#fd-voice-auto').getAttribute('aria-checked'),'true');
      await p.waitForFunction(()=>inputs.length===2 && inputs[1].readyState==='live');
    }else if(scenario==='ended'||scenario==='lost'){
      await p.evaluate(()=>sendStatus(true));
      await p.waitForFunction(()=>inputs.length===2 && inputs[1].readyState==='live' && attached.length===1);
    }else assert.equal(await p.evaluate(()=>log.includes('pc:true')||attached.length!==0),false);
    assert.deepEqual(errors,[]);
    console.log('PASS '+scenario+' released input, output and audio context');
  }finally{await ctx.close()}
}
async function foregroundReturn(browser){
  const {ctx,p,errors}=await setup(browser);
  try{
    await p.waitForFunction(()=>inputs.length===1);
    for(let i=0;i<5;i++){
      await p.evaluate(()=>{sendStatus(true)});
      await p.waitForFunction(()=>attached.some(t=>t.readyState==='live'));
      await p.evaluate(()=>{foldDeskNativeStop('后台',true);toBackground()});
      await p.waitForFunction(()=>inputs.concat(attached).every(t=>t.readyState==='ended') && engines.every(c=>c.state==='closed'));
      await p.evaluate(()=>{
        window.foldDeskForeground(true,true);
        Object.defineProperty(document,'hidden',{configurable:true,value:false});
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await p.waitForSelector('#app[data-status="connected"]');
      await p.evaluate(()=>sendStatus(false));
      await p.waitForFunction(n=>inputs.length===n && inputs.at(-1).readyState==='live',i+2);
      assert.equal(await p.evaluate(()=>attached.filter(t=>t.readyState==='live').length),0);
    }
    await p.reload();
    await p.waitForSelector('#app[data-status="connected"]');
    await p.evaluate(()=>sendStatus(true));
    await p.waitForFunction(()=>inputs.length===1 && attached.length===1 && attached[0].readyState==='live');
    assert.deepEqual(errors,[]);
    console.log('PASS five simulated WAN foreground returns, released tracks, fresh page resumes capture without another tap');
  }finally{await ctx.close()}
}
async function loopback(browser) {
  const {ctx,p,errors}=await setup(browser,true);
  try {
    await p.waitForFunction(()=>document.getElementById('fdl-mic-pill').title.includes('本机收音'));
    await delay(550);
    const result=await p.evaluate(async repeats=>{
      const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const sender=phone.getTransceivers().find(t=>t.receiver.track.kind==='audio').sender;
      if(sender.track || log.includes('pc:true'))throw Error('premature upload');
      // A muted media consumer pulls the remote decoder in headless Chromium.
      const monitor=new Audio();
      monitor.muted=true;
      monitor.srcObject=new MediaStream([remoteSound]);
      await monitor.play();
      const src=synth.createMediaStreamSource(monitor.srcObject);
      const analyser=synth.createAnalyser(),dest=synth.createMediaStreamDestination();
      src.connect(analyser).connect(dest);
      const data=new Float32Array(analyser.fftSize);
      const poll=async duration=>{
        let peak=0,first=null;
        const at=performance.now();
        while(performance.now()-at<duration){
          analyser.getFloatTimeDomainData(data);
          for(const sample of data)peak=Math.max(peak,Math.abs(sample));
          if(first===null && peak>.1)first=Math.round(performance.now()-at);
          await wait(8);
        }
        return {peak,first};
      };
      const start=synth.currentTime;
      gain.gain.setValueAtTime(.65,start);
      gain.gain.setValueAtTime(0,start+.125);
      const before=await poll(245);
      const age=Math.round((synth.currentTime-start)*1000);
      if(sender.track || log.includes('pc:true'))throw Error('pre-roll reached sender');
      sendStatus(true);
      const heard=await poll(960);
      const inbound=[...(await receiver.getStats()).values()];
      const decoded=inbound.find(s=>s.type==='inbound-rtp'&&s.kind==='audio');
      const codecs=inbound.filter(s=>s.type==='codec').map(s=>s.mimeType);
      gain.gain.setValueAtTime(.65,synth.currentTime);
      gain.gain.setValueAtTime(0,synth.currentTime+.35);
      const sustained=await poll(1020);
      sendStatus(false);await wait(230);
      if(sender.track || !log.includes('pc:false'))throw Error('sender still live');
      sendStatus(true);
      const silent=await poll(800);
      sendStatus(false);await wait(130);
      const peaks=[];
      for(let i=0;i<repeats;i++){
        if(sender.track)throw Error('old sender still attached at cycle '+i);
        sendStatus(true);
        const now=synth.currentTime;
        gain.gain.setValueAtTime(.65,now+.04);
        gain.gain.setValueAtTime(0,now+.2);
        peaks.push((await poll(860)).peak);
        sendStatus(false);await wait(140);
      }
      return {peaks,before,age,heard,sustained,silent,codecs,decoded:decoded?.totalSamplesReceived,events:log.filter(x=>x.startsWith('pc:'))};
    },process.argv.includes('--cycles')?20:0);
    assert.ok(result.age>130&&result.age<360&&result.before.peak<.01,JSON.stringify(result));
    assert.ok(result.decoded>0&&result.heard.peak>.12&&result.sustained.peak>.12&&result.silent.peak<.03,JSON.stringify(result));
    assert.ok(result.peaks.every(peak=>peak>.12),JSON.stringify(result));
    assert.deepEqual(result.events,Array.from({length:result.peaks.length+2},()=>['pc:true','pc:false']).flat());
    assert.ok(result.codecs.some(c=>/audio\/opus/i.test(c)),JSON.stringify(result));
    assert.deepEqual(errors,[]);
    console.log('PASS actual in-process WebRTC/Opus, no pre-demand transport, opening tone decoded, next request silent',JSON.stringify(result));
  }finally{await ctx.close();}
}
module.exports={setup};
if(require.main===module)(async()=>{
  const b=await chromium.launch({executablePath:browserPath,headless:true,args:['--disable-background-networking','--use-fake-device-for-media-stream','--mute-audio']});
  try{
    await loopback(b);
    if(process.argv.includes('--loop-only'))return;
    await exercise(b);
    await foregroundReturn(b);
    for(const scenario of ['background','late','switch','ended','lost','off','pagehide','manualPending'])await lifecycle(b,scenario);
  } finally {await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1});
