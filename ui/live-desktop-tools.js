import {mountRecordTimer} from './live-record-timer.js';
import {nativeCall} from './live-native.js';

// Only the remote video source enters the recorder. No screen projection, canvas or local audio.
export function mountDesktopTools(closePanel) {
    const record=document.createElement('section'),screen=document.createElement('section');
    record.className='fdl-card fdl-card-wide fd-record';
    record.innerHTML='<div class="fd-tool-line"><div class="fdl-card-label-group"><svg class="fd-icon" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-record"></use></svg><h3 class="fdl-card-title">桌面录制</h3></div><button id="fd-record" class="fdl-btn fdl-btn-surface" type="button">开始录制</button></div><p class="fdl-note" role="status"></p>';
    screen.className='fdl-card fdl-card-wide fd-virtual';
    screen.innerHTML='<div class="fd-tool-line"><label for="fd-virtual" class="fdl-card-title">无屏显示</label><select id="fd-virtual"><option value="1080">1080p</option><option value="1440">2K · 1440p</option><option value="2160">4K · 2160p</option><option value="fit">适配手机</option><option value="off">关闭</option></select></div><p class="fdl-note" role="status"></p>';
    const button=record.querySelector('button'),note=record.querySelector('p'),choice=screen.querySelector('select');
    const explain='仅在电脑没有可用屏幕时生效。先在电脑托盘启用「无屏显示」，下次连接使用。';
    const help='只录电脑画面，静音保存到手机。断开或切到后台会停止。';
    const badge=document.createElement('button');
    badge.type='button';badge.id='fd-stop-record';badge.hidden=true;
    badge.innerHTML='<svg class="fd-icon" width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-stop"></use></svg><span>00:00</span>';
    badge.title='点按停止并保存，拖动可换位置';
    let floating=null, check=0, deadline=0;
    const toast=document.createElement('div');toast.hidden=true;toast.id='fd-record-feedback';toast.setAttribute('role','status');
    let online=false,mode='',key='',phase='idle',timer=0,flash=0,stamp=0,encoder=null,disposed=false;
    const active=()=>phase!=='idle';
    let paintedPhase='', lastToggle=-Infinity;
    function feedback(text){
        toast.textContent=text;
        clearTimeout(flash);toast.hidden=false;flash=setTimeout(()=>toast.hidden=true,4200);
    }
    function paint(){
        if(paintedPhase!==phase){
            paintedPhase=phase;
            window.dispatchEvent(new CustomEvent('folddesk:record-state',{detail:phase}));
        }
        const wasHidden=badge.hidden;
        badge.hidden=!active();
        if(wasHidden!==badge.hidden){
            if(badge.hidden)floating?.reset();else floating?.refresh();
        }
        if(phase==='starting'||phase==='armed')badge.querySelector('span').textContent='准备中';
        if(phase==='saving')badge.querySelector('span').textContent='保存中';
        const blocked=phase==='starting'||phase==='saving';
        button.disabled=!online||blocked;
        button.textContent=phase==='saving'?'保存中…':phase==='starting'?'准备中…':active()?'停止录制':'开始录制';
        badge.setAttribute('aria-disabled',String(blocked));
        badge.setAttribute('aria-label',(blocked?button.textContent:'停止并保存桌面录制')+'，可拖动或用方向键移动');
        badge.parentElement?.classList.toggle('fd-is-recording',active());
        record.classList.toggle('is-recording',active());
    }
    function status(id,next,message){
        if(!id||id!==key||disposed)return;
        if(next==='recording'){
            if(phase==='saving'||phase==='recording')return;
            phase='recording';stamp=Date.now();
            note.textContent='正在录制电脑画面。轻点红色计时器停止并保存，拖动它可以换位置。';
            const tick=()=>{
                if(id!==key||phase!=='recording')return;
                const sec=Math.floor((Date.now()-stamp)/1000);
                badge.querySelector('span').textContent=String(Math.floor(sec/60)).padStart(2,'0')+':'+String(sec%60).padStart(2,'0');
            };
            tick();clearInterval(timer);timer=setInterval(tick,500);
        }else{
            clearTimeout(check);clearTimeout(deadline);clearInterval(timer);
            if(phase==='saving')lastToggle=performance.now();
            phase='idle';key='';
            if(encoder?.state==='recording')encoder.stop();
            encoder=null;
            note.textContent=message||help;feedback(note.textContent);
        }
        paint();
    }
    window.foldDeskRecordState=status;
    function webCapture(id,stream,format){
        let pending=Promise.resolve(),seq=0,waiting=0;
        const rec=new MediaRecorder(stream,{mimeType:format,videoBitsPerSecond:5000000});
        rec.ondataavailable=evt=>{
            if(!evt.data.size||key!==id)return;
            waiting+=evt.data.size;
            if(waiting>10*1024*1024){if(rec.state==='recording')rec.stop();return;}
            pending=pending.then(async()=>{
                const data=new Uint8Array(await evt.data.arrayBuffer());
                for(let p=0;p<data.length&&key===id;p+=49152){
                    const part=data.subarray(p,p+49152);
                    let binary='';
                    for(let a=0;a<part.length;a+=8192)binary+=String.fromCharCode(...part.subarray(a,a+8192));
                    await nativeCall('recChunk',{id,seq:seq++,data:btoa(binary)});
                }
                waiting-=evt.data.size;
            }).catch(()=>{if(rec.state==='recording')rec.stop();});
        };
        rec.onerror=()=>{if(rec.state==='recording')rec.stop();};
        rec.onstop=()=>pending.then(()=>{if(key===id)finish(id);});
        rec.start(400);
        return rec;
    }
    function saving(id){
        clearInterval(timer);
        phase='saving';paint();
        // Never declare a file saved on acknowledgement alone, or block the UI forever.
        deadline=setTimeout(()=>{
            if(disposed||key!==id)return;
            if(encoder)void nativeCall('recStop',{id}).catch(()=>{});
            status(id,'error','保存结果未确认，请检查手机相册的 Fold Desk 文件夹');
        },15000);
    }
    async function finish(id){
        if(!id||id!==key)return;
        if(phase!=='saving')saving(id);
        const accept=result=>{
            if(result?.id===id && (result.state==='saved'||result.state==='error'))
                status(id,result.state,result.message);
        };
        // recStop queues the finalizer. Recover a lost event by ID, never by toggling again.
        let retried=false;
        const recover=async()=>{
            if(disposed||key!==id||phase!=='saving')return;
            try{
                const snapshot=await nativeCall('recStatus',{id});
                if(!retried && !disposed && key===id && snapshot?.id===id && snapshot.state==='active'){
                    // The first command never reached this writer. Only retry its own stop.
                    retried=true;
                    accept(await nativeCall('recStop',{id}));
                }else accept(snapshot);
            }catch{}
            if(!disposed&&key===id&&phase==='saving')check=setTimeout(recover,1600);
        };
        if(!disposed)check=setTimeout(recover,1200);
        try{accept(await nativeCall('recStop',{id}));}catch{/* reconcile through recStatus */}
    }
    function stop(){
        if(!active()||phase==='saving'||!key)return;
        saving(key);
        if(encoder?.state==='recording')encoder.stop();else finish(key);
    }
    async function start(){
        if(!online||active())return;
        phase='starting';paint();toast.hidden=true;
        try{
            const mp4=mode==='turbo';
            let stream,format;
            if(!mp4){
                const remote=document.querySelector('.fdl-remote-video')?.srcObject;
                const video=remote?.getVideoTracks().find(track=>track.readyState==='live');
                if(!video||!window.MediaRecorder)throw new Error('当前手机无法录制此通道，请切换极速直连');
                format=['video/webm;codecs=vp8','video/webm'].find(f=>MediaRecorder.isTypeSupported(f));
                if(!format)throw new Error('当前手机无法保存 WebM，请切换极速直连');
                stream=new MediaStream([video]);
            }
            const result=await nativeCall('recStart',{mp4});
            key=result.id;
            if(!key)throw new Error('请更新 Fold Desk 手机端');
            if(disposed||!online){stop();return;}
            if(!mp4)encoder=webCapture(key,stream,format);
            phase='armed';paint();closePanel();
        }catch(err){
            if(key)stop();else {phase='idle';paint();}
            note.textContent=err.message||'无法启动录制';feedback(note.textContent);
        }
    }
    function toggleRecording(){
        if(disposed||!online)return false;
        const now=performance.now();
        if(phase==='starting'||phase==='saving'||now-lastToggle<300)return true;
        lastToggle=now;
        if(active())stop();else void start();
        return true;
    }
    button.onclick=toggleRecording;
    screen.querySelector('p').textContent=explain;note.textContent=help;
    choice.onchange=async()=>{
        choice.disabled=true;
        try{
            const result=await nativeCall('screenMode',{mode:choice.value});
            choice.value=result.mode;
            screen.querySelector('p').textContent='已保存。'+explain;
        }catch(err){screen.querySelector('p').textContent=err.message;}
        finally{choice.disabled=false;}
    };
    nativeCall('screenMode').then(v=>{if(v?.mode&&!choice.disabled)choice.value=v.mode;}).catch(()=>{});
    return {record,screen,toggleRecording,
        mount(stage){
            stage.append(badge,toast);
            floating=mountRecordTimer(stage,badge,()=>{if(active())toggleRecording();});
        },
        update(connected,paired,transport){
            online=connected;mode=transport;
            record.hidden=screen.hidden=!paired;
            if(!online && active())stop();
            paint();
        },
        destroy(){
            disposed=true;stop();floating?.destroy();clearTimeout(check);clearTimeout(deadline);clearInterval(timer);clearTimeout(flash);
            delete window.foldDeskRecordState;
            window.dispatchEvent(new CustomEvent('folddesk:record-state',{detail:'idle'}));
            badge.parentElement?.classList.remove('fd-is-recording');badge.remove();toast.remove();
        }};
}
