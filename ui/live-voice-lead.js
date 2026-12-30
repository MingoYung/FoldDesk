// Local-only foreground lookback. No recorder, files, samples in JS, or connection
// to speakers. The output track is not attached to a sender until the paired PC asks.
// Only an explicit sink failure or missing transport frames can re-arm the
// microphone. Natural pauses and a quiet meter are valid audio.
export function voiceInterrupted(owner,packet,now) {
    if (packet.microphone==='error') return true;
    if (!owner.ready || !owner.sending || !owner.session.demand ||
        owner.started==null || now-owner.started<2600) return false;
    return packet.micStalled===true ||
        (packet.micStalled===false && packet.microphone==='off');
}

export function createVoiceLead() {
    const AudioEngine=window.AudioContext || window.webkitAudioContext;
    if (!AudioEngine || !navigator.mediaDevices?.getUserMedia) throw new Error('本机不支持前台收音，可使用手动开启');
    const ctx=new AudioEngine({latencyHint:'interactive'});
    const running=ctx.resume().catch(()=>{});
    let stream=null,source=null,delay=null,dest=null,ended=false,live=false;
    let mutedTimer=0;
    function reset(){
        if(source)source.disconnect();
        if(delay)delay.disconnect();
        if(dest)dest.stream.getTracks().forEach(t=>{ t.enabled=false; t.stop(); });
        delay=null;dest=null;
    }
    function prime(){
        reset();
        if(ended)return;
        delay=ctx.createDelay(.4);
        delay.delayTime.value=.4;
        dest=ctx.createMediaStreamDestination();
        dest.channelCount=1;
        source.connect(delay).connect(dest);
    }
    function close(){
        if(ended)return;
        ended=true;live=false;ctx.onstatechange=null;
        clearTimeout(mutedTimer);
        if(stream)stream.getTracks().forEach(t=>{t.onended=t.onmute=t.onunmute=null;t.stop();});
        reset();source=null;stream=null;
        ctx.close().catch(()=>{});
    }
    return {
        async open(failed){
            const request=await navigator.mediaDevices.getUserMedia({audio:{channelCount:{ideal:1}, echoCancellation:true},video:false});
            if(ended){request.getTracks().forEach(t=>t.stop());return;}
            stream=request;
            const input=request.getAudioTracks()[0];
            if(!input)throw new Error('手机没有提供麦克风');
            input.onended=failed;
            input.onmute=()=>{
                clearTimeout(mutedTimer);
                mutedTimer=setTimeout(()=>{if(!ended && input.muted)failed();},1800);
            };
            input.onunmute=()=>clearTimeout(mutedTimer);
            if(input.muted)input.onmute();
            let timeout;
            try{
                await Promise.race([running,new Promise(resolve=>{timeout=setTimeout(resolve,1200);})]);
            }finally{clearTimeout(timeout);}
            if(ended)return;
            if(ctx.state!=='running'||input.readyState!=='live')throw new Error('开口保护未就绪，已停止本机缓存');
            source=ctx.createMediaStreamSource(request);
            prime();
            ctx.onstatechange=()=>{if(!ended && ctx.state!=='running')failed();};
        },
        start(){
            if(ended||!dest||ctx.state!=='running'||live)throw new Error('本机缓存不可用');
            // Catch up gently over the opening seconds, then carry no permanent 400 ms delay.
            const now=ctx.currentTime;
            delay.delayTime.setValueAtTime(.4,now);
            delay.delayTime.linearRampToValueAtTime(0,now+16);
            live=true;
            return dest.stream.getAudioTracks()[0];
        },
        idle(){
            if(!ended && live){live=false;prime();}
        },
        close,
    };
}
