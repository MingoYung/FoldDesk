import {mountReader} from './reader.js';
import {linkHealth} from './live-health.js';
import {defaults, keyChoices, validChord} from './keys.js';
import {readLayout, saveLayout, getOrientation, setOrientation as persistOrientation} from './preferences.js';
import {nativeCall, requestNativeKeyboard} from './live-native.js';
import {mediaPeer, offerFor, readRoute, readVideoInbound, udpSdp} from './live-rtc.js';
import {mountVideoInput, holdOverlayKeys, splitControlText, renderVideoViewport, MAX_POINTER_DELTA} from './live-input.js';
import {inbox} from './live-receive.js';
import {createVoiceLead, voiceInterrupted} from './live-voice-lead.js';
import {mountLivePanel} from './live-panel.js';
import {mountDesktopPlacement} from './live-placement.js';

export const MIN_BITRATE_KBPS = 500;
export const MAX_BITRATE_KBPS = 12000;

export function isValidBitrateKbps(kbps) {
    return typeof kbps === 'number' && Number.isInteger(kbps) &&
        (kbps === 0 || (kbps >= MIN_BITRATE_KBPS && kbps <= MAX_BITRATE_KBPS));
}

export function createController(screen, onState) {
    const video = document.createElement('video');
    video.className = 'fdl-remote-video';
    video.autoplay = true; video.muted = true; video.playsInline = true;
    video.setAttribute('aria-label', '远程电脑画面');
    Object.assign(video.style, {width: '100%', height: '100%', objectFit: 'contain', touchAction: 'none'});
    screen.appendChild(video);

    const listeners = new Set();
    let info = {
        booting: true,
        standby:false, standbyMinutes:5, standbySupported:null,
        status: 'idle',
        message: '正在读取已配对设备与工作台状态…',
        mic: false, voiceLead: 'off',
        paired: false,
        route: 'pending',
        upBps: null,
        downBps: null,
        upBytes: null,
        downBytes: null,
        videoBps: null,
        hasTrafficSample: false,
        hasVideoSample: false,
        bitrateKbps: 0,
        acceptedBitrateKbps: null,
        encoderKbps: null,
        bitratePending: false,
        micMessage: '麦克风已关闭',
        audioReady: false, canMic: false, autoMic: false, micWatch: 'off',
        output: 'pc', outputError: false,
        bitrateMessage: '自动',
        relativePointer: null,
    };
    let current = null, generation = 0, micSeq = 0, track = null, startingMic = false;
    let nativePaused = false, userStopped = false;
    let scanning = false, connectWhenVisible = false, preparingAttempt = 0, panelRef = null, reader = null;
    let turboRetryTimer = 0;

    const HOLD_KEY='FoldDesk.live.standby.minutes.v1';
    let holdSerial=0;
    try {
        const value=localStorage.getItem(HOLD_KEY);
        if (/^(?:[0-9]|[12][0-9]|30)$/.test(value)) info.standbyMinutes=Number(value);
    } catch {}
    const cover=document.createElement('div');
    cover.className='fdl-resume-cover';
    cover.setAttribute('role','status');
    cover.textContent='正在恢复直连…';
    cover.hidden=true;
    screen.appendChild(cover);

    let storedRate;
    try {
        const rawStored = localStorage.getItem('FoldDesk.live.bitrate');
        if (rawStored !== null && rawStored !== '') storedRate = Number(rawStored);
    } catch {}
    if (isValidBitrateKbps(storedRate)) {
        info.bitrateKbps = storedRate;
        info.bitrateMessage = storedRate ? '目标 ' + storedRate + ' kbps' : '自动';
    }

    function publish(part, desk = false) {
        const prevRel = info.relativePointer;
        info = {...info, ...part};
        if (desk) onState({status: info.status, message: info.message, waking: info.waking === true,
            occupied: info.occupied === true, recovering: !!current?.interruption});
        if (info.relativePointer !== prevRel) {
            window.dispatchEvent(new CustomEvent('folddesk:relative-support', {detail: {supported: info.relativePointer}}));
        }
        for (const cb of listeners) cb({...info});
        reader?.sync();
    }

    function setNativeVideoMode(on) {
        document.documentElement.classList.toggle('fd-native-video', Boolean(on));
        const app = document.getElementById('app');
        if (app) app.dataset.nativeVideo = on ? 'true' : 'false';
        if (!on) {
            delete video.dataset.nativeWidth;
            delete video.dataset.nativeHeight;
        } else {
            syncNativeVideoRect();
        }
    }

    const fitButton = document.createElement('button');
    fitButton.type = 'button';
    fitButton.id = 'fd-fit-video';
    fitButton.hidden = true;
    fitButton.title = '恢复完整桌面';
    fitButton.innerHTML = '<svg class="fd-icon" width="16" height="16" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-fit"></use></svg><span></span>';
    const fitLabel = fitButton.querySelector('span');
    fitButton.addEventListener('click', () => {
        window.dispatchEvent(new Event('folddesk:fit-video'));
        window.dispatchEvent(new Event('folddesk:save-fit'));
    });
    const stage = screen.parentElement;
    stage.appendChild(fitButton);
    const updatePosition = mountDesktopPlacement(video, syncNativeVideoRect);
    function syncNativeVideoRect() {
        const {zoom, x, y} = renderVideoViewport(video, current?.turbo);
        updatePosition();
        const zoomed = zoom > 1;
        if (fitButton.hidden === zoomed) {
            fitButton.hidden = !zoomed;
            stage.classList.toggle('is-zoomed', zoomed);
        }
        if (zoomed) {
            const value = Math.round(zoom * 100) + '%';
            if (fitLabel.textContent !== value) {
                fitLabel.textContent = value;
                fitButton.setAttribute('aria-label', '当前放大至' + value + '，点按恢复全图');
            }
        }
        if (!current?.turbo || typeof window.FoldDeskNative?.setVideoViewport !== 'function') return;
        const r = screen.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return;
        const dpr = window.devicePixelRatio || 1;
        const left = Math.round(r.left * dpr), top = Math.round(r.top * dpr);
        window.FoldDeskNative.setVideoViewport(left, top,
            Math.round(r.right * dpr) - left, Math.round(r.bottom * dpr) - top, zoom, x, y);
    }

    video.addEventListener('resize', syncNativeVideoRect);
    if (typeof ResizeObserver === 'function') {
        const videoRo = new ResizeObserver(() => syncNativeVideoRect());
        videoRo.observe(video);
    }
    window.addEventListener('resize', syncNativeVideoRect);
    window.addEventListener('folddesk:orientation', () => requestAnimationFrame(syncNativeVideoRect));
    window.addEventListener('folddesk:ime-state', () => {
        syncNativeVideoRect();
        setTimeout(syncNativeVideoRect, 120);
        setTimeout(syncNativeVideoRect, 280);
    });

    function send(msg, opts) {
        if (current?.interruption && !['release','disconnect','ping'].includes(msg.type) &&
                !(msg.type==='microphone' && msg.enabled===false)) return false;
        if (current?.hold && !['standby','resume','ping','disconnect','noticeAck'].includes(msg.type) &&
                !(msg.type==='harness' && current.hold.reader && !current.hold.sent &&
                !document.hidden && !nativePaused && !userStopped && current.hold.id===msg.id)) return false;
        if (current?.turbo) {
            if (typeof window.FoldDeskNative?.turboSend !== 'function') return false;
            try { return Boolean(window.FoldDeskNative.turboSend(JSON.stringify(msg))); } catch { return false; }
        }
        const dc = current?.dc;
        if (!dc || dc.readyState !== 'open') return false;
        if (msg.type === 'pointerDelta' && dc.bufferedAmount > 65536) return false;
        if (msg.type === 'pointer' && !(opts && opts.priority) && dc.bufferedAmount > 262144) return false;
        try { dc.send(JSON.stringify(msg)); return true; } catch { return false; }
    }

    const usable = () => !current?.interruption && !current?.hold && !nativePaused && !document.hidden && info.status === 'connected' && info.route === 'direct';
    const releasePointer = mountVideoInput(video, send, usable, {
        onViewChange: syncNativeVideoRect,
        getRelativeSupport: () => info.relativePointer,
        leftHeld: () => releaseOverlay.leftHeld(),
    });
    const releaseOverlay = holdOverlayKeys(readLayout, send, usable, {
        getVideo: () => video,
        getRelativeSupport: () => info.relativePointer,
        onLeftDown: () => releasePointer.startRelative(),
    });

    function control(m) { return usable() && send(m); }

    // Discovery WebRTC sessions have no HTTPS endpoint. Reuse their authenticated
    // ordered channel, keeping only four blocks in flight to leave room for input.
    let imageSerial=0;
    async function sendPicture(args, progress) {
        const s=current;
        if (!s || !usable()) throw new Error('正在恢复画面，请稍后再发送图片');
        if (s.turbo || (!s.imageChannel && !s.usingDiscovery)) return nativeCall('imageSend',args);
        if (!s.imageChannel) throw new Error('当前直连传图需要电脑端 0.6.22 或更新版本');
        if (s.upload) throw new Error('上张图片正在发送');
        const id=++imageSerial;
        const job=s.upload={id,received:0,until:Date.now()+175000};
        const valid=()=>s===current && job===s.upload && usable() && s.dc.readyState==='open';
        const guard=()=>{
            if(!valid())throw new Error('连接或前台状态已变化，已停止传图');
            if(job.error)throw new Error(job.error);
            if(Date.now()>job.until)throw new Error('传图超时，请先检查电脑');
        };
        const command=(op,meta)=>{
            guard();
            if(!send({type:'image',op,id,meta}))throw new Error('传图通道已关闭');
        };
        const wait=async test=>{
            while(!test()){
                guard();
                await new Promise(resolve=>setTimeout(resolve,12));
            }
            guard();
        };
        let done=false;
        try {
            const meta=await nativeCall('imagePack',args);
            if(!Number.isInteger(meta?.bytes) || meta.bytes<1 || meta.bytes>25*1024*1024)throw new Error('图片过大');
            command('start',meta);
            await wait(()=>job.op==='start');
            let last=-1;
            for(let at=0;at<meta.bytes;at+=49152){
                await wait(()=>at-job.received<196608 && s.dc.bufferedAmount<131072);
                const part=await nativeCall('imageBlock',{id:args.id,offset:at});
                guard();
                const data=Uint8Array.from(atob(part.data),c=>c.charCodeAt(0));
                if(data.length!==Math.min(49152,meta.bytes-at))throw new Error('图片读取不完整');
                for(let i=0;i<data.length;i+=16384)s.dc.send(data.subarray(i,i+16384));
                const pct=Math.floor((at+data.length)*100/meta.bytes);
                if(last!==pct)progress(pct);
                last=pct;
            }
            command('end');
            await wait(()=>job.op==='ready');
            const [_,stats]=await Promise.all([nativeCall('route',{returning:true}),s.pc.getStats()]);
            if(readRoute(stats).route!=='direct')throw new Error('直连已变化，请查看电脑');
            command('commit');
            await wait(()=>job.op==='done');
            if(!['saved','copied','pasteRequested'].includes(job.result?.state))throw new Error('图片未确认，请先检查电脑');
            done=true;
            return job.result;
        } finally {
            if(valid()){
                if(!done)send({type:'image',op:'cancel',id});
                nativeCall('imageFree',{id:args.id,done}).catch(()=>{});
            }
            if(s.upload===job)s.upload=null;
        }
    }
    function imageReply(packet) {
        const job=current.upload;
        if(!job || job.id!==packet.id)return;
        if(packet.op==='error')job.error=String(packet.message||'电脑未能处理图片').slice(0,120);
        else if(packet.op==='progress') {
            if(Number.isInteger(packet.received))job.received=packet.received;
        } else {
            job.op=packet.op;
            job.result=packet.result;
        }
    }

    function mouse(button) {
        return ['left', 'right', 'middle'].includes(button) &&
            control({type: 'button', button, down: true}) &&
            control({type: 'button', button, down: false});
    }

    function sendKeys(keys) {
        if (!validChord(keys)) return false;
        if (keys[0] === 'MouseMove' || keys[0] === 'VirtualKeyboard' || keys[0] === 'PhoneImage' || keys[0] === 'DesktopRecord') return false;
        if (keys[0] === 'MouseWheel') return control({type: 'wheel', delta: -1});
        if (keys[0] === 'MouseLeft' || keys[0] === 'MouseRight') return mouse(keys[0] === 'MouseLeft' ? 'left' : 'right');
        return control({type: 'keys', keys});
    }

    function sendRelative(dx, dy) {
        if (!usable() || info.relativePointer !== true) return false;
        if (!Number.isInteger(dx) || !Number.isInteger(dy)) return false;
        if (dx < -MAX_POINTER_DELTA || dx > MAX_POINTER_DELTA || dy < -MAX_POINTER_DELTA || dy > MAX_POINTER_DELTA) return false;
        if (dx === 0 && dy === 0) return true;
        return send({type: 'pointerDelta', dx, dy});
    }

    function toggleKeyboard(triggerEl) {
        if (!usable() || !panelRef || typeof panelRef.toggleImeBar !== 'function') return false;
        return panelRef.toggleImeBar(triggerEl);
    }

    function sendText(text) {
        if (!usable()) return false;
        const split = splitControlText(text);
        if (!split.ok || !split.chunks.length) return false;
        for (const chunk of split.chunks) {
            if (!control({type: 'text', text: chunk})) return false;
        }
        return true;
    }

    // The preference is per paired computer. Capture, audio and demand never
    // survive a connection or visibility change.
    let retryVoice = 0, voiceFailures = 0, steadyVoice = 0;
    let lead = null;
    const waitingVoice = '前台收音中，电脑应用用麦时才发送';
    const mutedVoice = '系统已将麦克风静音，请检查麦克风开关或正在通话的应用';
    function micOff(message = '麦克风已关闭') {
        ++micSeq; startingMic = false;
        clearTimeout(retryVoice); retryVoice=0;
        clearTimeout(steadyVoice);
        const previous = lead;
        lead = null;
        previous?.engine?.close();
        if (track) { track.onended = null; track.stop(); track = null; }
        if (current?.audio) current.audio.sender.replaceTrack(null).catch(() => {});
        send({type: 'microphone', enabled: false});
        nativeCall('micDisarm').catch(() => {});
        const wasManual=info.mic&&!autoWanted;
        publish({mic:false, voiceLead:'off', micSilenced:false, micMessage:message, micLevel:-1, micConsumer:false});
        if(wasManual) audioRoute();
    }

    function voiceLive(owner) {
        return owner === lead && current === owner.session && usable() && !document.hidden &&
            autoWanted && !nativePaused && info.canMic && info.audioReady &&
            info.micWatch!=='error' && owner.session.audioFresh;
    }

    // Only a fresh demand from this connection may attach the delayed track.
    // An idle transition cancels even a replaceTrack / bridge call still in flight.
    async function updateVoiceLead(owner) {
        if (!voiceLive(owner) || !owner.ready || owner.sending === owner.session.demand) return;
        const s = owner.session;
        const seq = ++micSeq;
        owner.sending = s.demand;
        owner.started = owner.sending ? performance.now() : null;
        try {
            if (owner.sending) {
                if (!send({type:'microphone',enabled:true})) throw new Error('未能开启电脑麦克风输入');
                if (s.turbo) await nativeCall('turboTalk',{enabled:true});
                else await s.audio.sender.replaceTrack(owner.engine.start());
                if (seq === micSeq && voiceLive(owner) && s.demand)
                    publish({mic:true, micMessage:'正在向电脑发送声音，等待电脑确认'});
            } else {
                // Cut off the remote consumer immediately, even if the platform
                // takes time to acknowledge detaching its sender.
                send({type:'microphone',enabled:false});
                if (s.turbo) {
                    await nativeCall('turboTalk',{enabled:false});
                } else {
                    owner.engine.idle();
                    await s.audio.sender.replaceTrack(null);
                }
                if (seq !== micSeq || !voiceLive(owner)) return;
                publish({mic:false,micMessage:s.silenced?mutedVoice:waitingVoice,micLevel:-1,micConsumer:false});
            }
        } catch (err) {
            if (seq === micSeq && lead === owner)
                recoverVoice(owner,err);
        }
    }

    function recoverVoice(owner,error) {
        if(!owner || owner!==lead || current!==owner.session)return;
        if(error?.name==='NotAllowedError' || /权限未获|拒绝授权|未获允许/.test(error?.message||'')){
            stopAuto('请在系统设置中允许麦克风，再开启按需收音');
            return;
        }
        micOff('收音暂时中断，正在重新打开麦克风…');
        if(!autoWanted || document.hidden || nativePaused || !usable())return;
        const delay=[450,1100,2500,5000,10000][Math.min(4,voiceFailures++)];
        retryVoice=setTimeout(()=>{
            retryVoice=0;
            if(current===owner.session)void prepareVoice();
        },delay);
    }
    async function prepareVoice() {
        const s=current;
        if(!s || !s.audioFresh || !autoWanted || lead || retryVoice || startingMic || info.mic ||
                !usable() || nativePaused || document.hidden || !info.canMic || info.micWatch==='error')return;
        if(!s.turbo && !['sendonly','sendrecv'].includes(s.audio?.currentDirection)){
            publish({micMessage:'电脑端未协商麦克风音轨，请重新连接'});
            return;
        }
        const owner={session:s,engine:null,ready:false,sending:false};
        lead=owner;
        ++micSeq;
        publish({voiceLead:'opening',micMessage:'正在准备手机麦克风…'});
        try {
            if(!s.turbo)owner.engine=createVoiceLead();
            // Returning to the foreground is never permission to display a system prompt.
            await nativeCall('micPermit',{auto:true});
            if(!voiceLive(owner))return;
            if(s.turbo)await nativeCall('turboLead');
            else await owner.engine.open(()=>recoverVoice(owner));
            if(!voiceLive(owner))return;
            owner.ready=true;
            steadyVoice=setTimeout(()=>{if(lead===owner)voiceFailures=0;},12000);
            publish({voiceLead:'ready',micMessage:waitingVoice});
            await updateVoiceLead(owner);
        } catch(err) {recoverVoice(owner,err);}
        finally {if(lead===owner && !voiceLive(owner))micOff();}
    }

    // Earlier opt-in only covered acquisition at the moment of demand.
    const AUTO_KEY = 'FoldDesk.live.voice.foreground.v2';
    let autoHost = '', autoWanted = false, outputWanted = 'pc', routeTimer = 0;
    function rememberAuto(on) {
        autoWanted = on;
        try {
            if (on && autoHost) localStorage.setItem(AUTO_KEY, autoHost);
            else localStorage.removeItem(AUTO_KEY);
        } catch {}
        publish({autoMic:on});
    }
    function audioRoute() {
        return !!(usable() && info.audioReady &&
            send({type:'audioRoute', watch:autoWanted || !!info.mic, output:outputWanted}));
    }
    async function setAutoMic(on) {
        const owner=current;
        if (on) {
            if (!owner || !usable() || !info.canMic || document.hidden) throw new Error('请检查电脑的虚拟麦克风');
            if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error('请点按授权');
            if (info.mic || startingMic || lead) micOff();
            const seq = ++micSeq;
            await nativeCall('micPermit', {auto:false});
            if (seq !== micSeq || current !== owner) return;
            await nativeCall('micDisarm');
            if (seq !== micSeq || current!==owner || !usable() || document.hidden) return;
        }
        rememberAuto(on);
        if (!on) micOff();
        voiceFailures=0;
        publish({micWatch:on?'starting':'off',micMessage:on?'正在连接电脑麦克风':'麦克风已关闭'});
        audioRoute();
        if (on) void prepareVoice();
    }
    async function setOutput(mode) {
        const s=current;
        if (!s || !usable() || !info.audioReady || !['pc','both','phone'].includes(mode))
            throw new Error('请连接新版电脑端');
        if (s.turbo) await nativeCall('audioPlayback',{enabled:mode!=='pc'});
        else if (mode==='pc') s.speaker.pause();
        else {
            if (!s.speaker?.srcObject) throw new Error('未协商电脑音轨，请重新连接');
            s.speaker.play().catch(()=>{
                if (current===s && outputWanted!=='pc') audioFailed();
            });
        }
        if (current!==s || !usable()) return;
        outputWanted=mode;
        publish({output:mode,outputError:false,outputPending:mode!=='pc'});
        if (!audioRoute()) audioFailed();
    }
    function audioFailed() {
        outputWanted='pc';
        if (current?.turbo) nativeCall('audioPlayback',{enabled:false}).catch(()=>{});
        current?.speaker?.pause();
        publish({output:'pc',outputError:true,outputPending:false});
        audioRoute();
    }
    function stopAuto(msg) {
        rememberAuto(false);
        micOff(msg);
        audioRoute();
    }
    function acceptAudio(packet) {
        if (packet.audioV!==1 || !usable()) return;
        const s=current, first=!info.audioReady;
        const canMic=packet.microphone!=='unavailable';
        const wasSilenced=s.silenced;
        s.silenced=!!(s.turbo && packet.localSilenced && (lead || info.mic));
        s.demand = canMic && !s.silenced && packet.micWatch === 'watching' && packet.micDemand === true;
        if(s.silenced)publish({micSilenced:true,micMessage:mutedVoice});
        else if(wasSilenced)publish({micSilenced:false,micMessage:lead?waitingVoice:'手机麦克风已恢复'});
        s.audioFresh=true;
        publish({audioReady:true,canMic,micWatch:packet.micWatch,autoMic:autoWanted});
        if (autoWanted && canMic && (first || (['off','error'].includes(packet.micWatch) && Date.now() >= (s.nextWatch||0)))) {
            s.nextWatch=Date.now()+2500;
            audioRoute();
        }
        if (packet.outputMode===outputWanted && info.outputPending) publish({outputPending:false});
        if (packet.outputError && outputWanted!=='pc') audioFailed();
        clearTimeout(routeTimer);
        routeTimer=setTimeout(()=>{
            if (current!==s) return;
            s.audioFresh=false;
            s.demand=false;
            if (info.mic || startingMic || lead || retryVoice) micOff('电脑状态超时，已停止收音，正在等待恢复');
            publish({micWatch:'off'});
            if (outputWanted!=='pc') audioFailed();
            if(autoWanted)send({type:'ping'});
        }, s.turbo?4400:8500);
        if (autoWanted && lead && canMic && packet.micWatch==='watching' &&
                voiceInterrupted(lead,packet,performance.now())) {
            // A stopped Windows sink can outlive a demand edge. Clear that
            // attempt and retry from a new status, without waiting for another tap.
            s.audioFresh=s.demand=false;
            recoverVoice(lead);
            return;
        }
        if (!canMic || packet.microphone==='error' || (autoWanted && packet.micWatch==='error')) {
            s.audioFresh=false;
            if (info.mic || startingMic || lead)
                micOff('电脑麦克风暂不可用，请检查虚拟音频设备');
            return;
        }
        if (!autoWanted) return;
        if (lead) {
            if (!voiceLive(lead)) micOff();
            else void updateVoiceLead(lead);
        } else void prepareVoice();
    }

    async function setMic(on) {
        if (autoWanted) {
            rememberAuto(false);
            if (lead && on) micOff();
            audioRoute();
        }
        if (!on) { micOff(); return; }
        if (!usable() || document.hidden) throw new Error('请先建立已验证的直连');
        if (current?.turbo ? !info.canMic :
            current.audio.currentDirection === 'inactive' || current.audio.currentDirection === 'recvonly')
            throw new Error('请检查电脑是否已启用虚拟麦克风');
        if (navigator.userActivation && !navigator.userActivation.isActive) throw new Error('请点击麦克风开关授权采集');
        if (info.mic || startingMic) return;
        if (!current?.turbo && !navigator.mediaDevices?.getUserMedia) throw new Error('系统网页组件无法开启麦克风');
        const s = current, seq = ++micSeq;
        startingMic = true;
        let pending = null;
        try {
            await nativeCall('micPermit',{auto:false});
            if (seq !== micSeq || current !== s) return;
            if (!usable() || document.hidden) { micOff(); return; }
            if (s.turbo) {
                if (!send({type:'microphone',enabled:true})) throw new Error('未能连接电脑的声音设备');
                await nativeCall('turboMic',{auto:false});
                if (seq!==micSeq || current!==s) return;
                if (!usable() || document.hidden) { micOff(); return; }
                publish({mic:true,micMessage:'手机麦克风已开启，等待电脑接收'});
                if(!autoWanted)audioRoute();
                return;
            }
            const stream = await navigator.mediaDevices.getUserMedia({audio: true, video: false});
            pending = stream.getAudioTracks()[0];
            if (!pending) throw new Error('手机未提供麦克风音轨');
            if (seq !== micSeq || current !== s || !usable() || document.hidden) { pending.stop(); return; }
            if(!send({type:'microphone', enabled:true}))throw new Error('未能开启电脑麦克风输入');
            // Register ownership before awaiting the sender, so backgrounding
            // can stop the input even while replaceTrack is still pending.
            track = pending;
            track.onended = () => { if (seq === micSeq && current === s) micOff('麦克风采集已结束'); };
            await s.audio.sender.replaceTrack(pending);
            if (seq !== micSeq || current !== s) { pending.stop(); return; }
            publish({mic: true, micMessage: '手机采集中，正在等待电脑确认'});
            if(!autoWanted)audioRoute();
        } catch (e) {
            if (pending) pending.stop();
            if (seq !== micSeq || s !== current) return;
            micOff(e.name === 'NotAllowedError' ? '麦克风权限未获允许' : e.message || '麦克风未能开启');
            throw e;
        } finally { if (seq === micSeq) startingMic = false; }
    }

    // Hold just the old session's one-use proof, never any input or files.
    let handover = null;
    let drops=[];
    function cancelSwitch() {
        handover = null;
        clearTurboRetry();
    }
    function switchNetwork(ready=true, retry=false) {
        if (document.hidden || nativePaused || userStopped || scanning || info.waking ||
            (!handover && (!current || info.status !== 'connected'))) return;
        const plan = handover || {proof:current?.proof || '', tries:0, until:Date.now()+45000};
        if (retry && !handover && current && !current.hold) {
            const now=performance.now();
            drops=drops.filter(at=>now-at<45000);
            if(drops.length>=5){
                finish('连接反复中断，已暂停重试。请检查网络后手动连接。','error');
                return;
            }
            drops.push(now);
        }
        if (plan.tries>=(plan.maxTries ?? 7) || Date.now()>plan.until) {
            cancelSwitch();
            finish('网络尚未恢复，请检查电脑与网络后重试', 'error');
            return;
        }
        finish(ready?(plan.resume?'正在恢复直连…':'正在切换网络，恢复直连…'):'等待手机网络恢复…', 'connecting');
        handover=plan;
        const delay=ready ? (retry?[400,900,1700,3000,5000,7500,10000][plan.tries]:220) : 1500;
        plan.waiting=!ready;
        turboRetryTimer=setTimeout(()=>{
            turboRetryTimer=0;
            if(handover!==plan || document.hidden || nativePaused || userStopped || current || scanning)return;
            if(Date.now()>plan.until){cancelSwitch();finish('网络未恢复，请手动重试','error');return;}
            plan.tries++;
            void connect(false,false,plan);
        },delay);
    }
    // A single missing getStats row or ICE 'disconnected' can be transient.
    // Suspend input and capture until the same peer passes both checks again.
    function interrupted(s) {
        if (s!==current || s.interruption) return;
        if (s.hold || info.status!=='connected' || document.hidden || nativePaused) {
            if (!s.hold) linkLost(s);
            return;
        }
        const issue=s.interruption={};
        issue.timeout=setTimeout(()=>{
            if (s===current && s.interruption===issue) linkLost(s);
        },6000);
        releasePointer(); releaseOverlay(); send({type:'release'});
        clearTimeout(routeTimer);
        s.audioFresh=s.demand=false;
        if (info.mic || startingMic || lead || retryVoice) micOff('正在核对直连，收音已暂停');
        repairing.textContent='正在恢复连接 · 输入和收音已暂停';
        repairing.hidden=false;
        publish({route:'pending',rttMs:null,message:'正在核对直连，暂时停止输入…'},true);
    }
    function clearInterruption(s) {
        if (!s?.interruption) return;
        clearTimeout(s.interruption.timeout);
        s.interruption=null;
        repairing.hidden=true;
    }
    // A WebRTC connectionstate can stay "connected" while either direction
    // is dead. This timer must not share the asynchronous getStats/route lock.
    const repairing=document.createElement('div');
    repairing.className='fdl-link-progress';
    repairing.setAttribute('role','status');
    repairing.hidden=true;
    screen.appendChild(repairing);
    function stopHealth(s) {
        if (!s) return;
        clearInterval(s.watch);
        s.sampling=null;
        s.watch=0;
        repairing.hidden=true;
    }
    function watchLink(s) {
        clearInterval(s.watch);
        const health=s.health=linkHealth(!!s.turbo,performance.now(),s.health?.lastFrame());
        if (s.nativeOwner) health.nativeOwner();
        if (s.repairV) health.status({repairV:1},performance.now());
        s.watch=setInterval(()=>{
            if (current!==s || s.hold || nativePaused || document.hidden || s.health!==health) return;
            const action=health.check(performance.now());
            if (action==='replace' || action==='frozen') {
                s.frozen=action==='frozen';
                linkLost(s);
            } else if (action==='probe') {
                if (!s.interruption) interrupted(s);
                send({type:'ping',t:Math.floor(performance.now())});
            } else if (action==='refresh' || action==='decoder') {
                repairing.textContent='正在恢复画面…';
                repairing.hidden=false;
                if (s.turbo && action==='decoder' && s.nativeOwner) {
                    nativeCall('videoRepair',{owner:s.nativeOwner,rendered:health.lastFrame()}).catch(()=>{});
                } else send({type:'keyframe'});
                if(!s.turbo) video.play().catch(()=>{});
            } else if(!s.interruption && !health.repairing()) repairing.hidden=true;
        },750);
    }

    function linkLost(s) {
        if(s!==current)return;
        if(s.hold && (document.hidden || nativePaused)) {suspend(); return;}
        // One fresh negotiation after a verified answer but no usable peer.
        // The old session is closed by id before the retry. Never replay a wake.
        if(!handover && info.status==='connecting' && s.id && !s.wake && !userStopped &&
                !nativePaused && !document.hidden && !scanning && !info.waking)
            handover={proof:s.proof||'',tries:0,maxTries:1,until:Date.now()+18000,resume:true};
        if(info.status==='connected' || handover) {
            if (s.turbo && s.frozen && !handover)
                handover={proof:s.proof || '',tries:0,until:Date.now()+45000,skipTurbo:true};
            switchNetwork(true,true);
        }
        else finish('网络已断开，请检查直连网络', 'error');
    }
    window.foldDeskNetworkChanged=ready=>switchNetwork(ready);
    window.foldDeskNetworkReady=()=>{if(handover?.waiting && turboRetryTimer && !current) switchNetwork(true);};
    window.foldDeskUnsafeRoute=()=>{connectWhenVisible=false; if(handover || current || info.status==='connecting')finish('检测到不受支持的网络，已停止直连','error','blocked');};

    function clearTurboRetry() {
        if (turboRetryTimer) {
            clearTimeout(turboRetryTimer);
            turboRetryTimer = 0;
        }
    }

    function finish(message = '已断开与电脑的直连', status = 'disconnected', route, occupied = false) {
        ++generation;
        cancelSwitch();
        const s = current;
        reader?.hide(userStopped);
        if (preparingAttempt) {
            nativeCall('cancelPrepare', {attempt: preparingAttempt}).catch(() => {});
            preparingAttempt = 0;
        }
        window.dispatchEvent(new Event('folddesk:session-end'));
        releasePointer(); releaseOverlay(); send({type: 'release'}); micOff(); send({type: 'disconnect'});
        clearTimeout(routeTimer); voiceFailures=0;
        outputWanted='pc';
        stopHealth(s);
        clearHold(s);
        clearInterruption(s);
        current=null;
        if (s?.speaker) {s.speaker.pause();s.speaker.srcObject=null;}
        publish({audioReady:false,canMic:false,output:'pc',outputError:false,outputPending:false,micWatch:'off'});
        setNativeVideoMode(false);
        if (s) {
            if (s.turbo) {
                nativeCall('turboClose',{owner:s.nativeOwner}).catch(() => {});
            } else {
                clearInterval(s.timer); clearTimeout(s.limit);
                s.dc.onmessage = s.dc.onopen = s.dc.onclose = null;
                s.pc.ontrack = s.pc.onconnectionstatechange = null; s.pc.oniceconnectionstatechange = null;
                s.dc.close(); s.pc.close();
                if (s.id) nativeCall('close', {id: s.id}).catch(() => {});
            }
        }
        if (video.srcObject) { video.srcObject.getTracks().forEach(t => t.stop()); video.srcObject = null; }
        publish({
            booting: false,
            status,
            standby:false, standbySupported:null, fileReceive:null,
            waking: false,
            hostAnswered: occupied,
            occupied,
            message,
            route: route || 'pending',
            upBps: null,
            downBps: null,
            videoBps: null,
            videoFps: null,
            rttMs: null,
            jitterMs: null,
            videoCodec: '',
            videoEncoder: '',
            transportMode: '',
            captureKind: '',
            hasTrafficSample: false,
            hasVideoSample: false,
            acceptedBitrateKbps: null,
            encoderKbps: null,
            bitratePending: false,
            relativePointer: null,
        }, true);
    }

    const downloads=inbox(send,usable);
    function peerStatus(packet) {
        if (!packet || !current) return;
        if (current.hold) {
            const h=current.hold;
            if (h.reader && packet.id===h.id && !h.sent && !document.hidden && !nativePaused) {
                if(packet.type==='harness') { reader?.receive(packet); return; }
                if(packet.type==='standbyAck'){
                    if(packet.paused && packet.reader===1) {
                        clearTimeout(h.wait);
                        reader?.ready(h.id);
                        return;
                    }
                    if(packet.denied && packet.paused===false){
                        current.readerAllowed=false;
                        reader?.revoked();
                        h.sent=true;
                    }
                }
            }
            if (!current.turbo && packet.type==='standbyNotice' && packet.id===h.id &&
                    !h.sent && Date.now()<h.until && (nativePaused || document.hidden)) {
                try {
                    if (window.FoldDeskNative?.receiveStandbyNotice?.(JSON.stringify(packet)))
                        send({type:'noticeAck',id:h.id,noticeId:packet.item.id});
                } catch {}
            } else acceptReturn(current,packet);
            return;
        }
        if (packet.type==='imageAck') { imageReply(packet); return; }
        if (packet.type==='download') { downloads.receive(packet); return; }
        if (packet.type==='localAudioError') {
            if (!packet.mic) audioFailed();
            else if(lead) recoverVoice(lead);
            else if(!autoWanted && (info.mic || startingMic)) micOff('手机收音中断，请重新开启');
            return;
        }
        if (packet.type === 'error' && typeof packet.message === 'string') {
            const msg = packet.message.slice(0, 180);
            const code = typeof packet.code === 'string' ? packet.code : '';
            if (current?.turbo && !code) {
                current.fatalError = msg;
            }
            if (code === 'bitrate' || info.bitratePending) {
                publish({bitrateMessage: msg, bitratePending: false});
            }
            if (code !== 'bitrate') {
                window.dispatchEvent(new CustomEvent('folddesk:control-error', {detail: {code: code || 'error', message: msg}}));
            }
            return;
        }
        if (packet.type !== 'status') return;
        current.repairV=packet.repairV===1;
        current.health?.status(packet,performance.now());
        if(current.turbo && current.interruption){
            clearInterruption(current);
            publish({route:'direct',message:'已验证极速硬件直连'},true);
            send({type:'ping',t:Math.floor(performance.now())});
        }
        if (/^[0-9a-f]{32}$/.test(packet.switch || '') && current.proof!==packet.switch) {
            current.proof=packet.switch;
            nativeCall('resumeTicket',{value:current.proof}).catch(()=>{});
        }
        current.canHold=packet.standbyV===1;
        current.canRead=packet.harnessV===1 && current.canHold;
        current.readerAllowed=current.canRead && packet.readerAllowed===true;
        current.imageChannel=packet.imageV===1;
        syncStandby();
        const parts = {
            standbySupported:current.canHold,
            relativePointer: packet.relativePointer === true,
        };
        if (isValidBitrateKbps(packet.bitrateKbps)) {
            parts.acceptedBitrateKbps = packet.bitrateKbps;
            parts.bitrateKbps = packet.bitrateKbps;
            parts.bitratePending = false;
        }
        if (Number.isFinite(packet.encoderKbps) && packet.encoderKbps >= 0) {
            parts.encoderKbps = Math.round(packet.encoderKbps);
            parts.bitrateMessage = '编码器目标 ' + parts.encoderKbps + ' kbps';
        }
        if (typeof packet.videoCodec === 'string' && packet.videoCodec) {
            parts.videoCodec = packet.videoCodec.slice(0, 16);
        }
        if (typeof packet.videoEncoder === 'string' && packet.videoEncoder) {
            parts.videoEncoder = packet.videoEncoder.slice(0, 24);
        }
        if (typeof packet.transport === 'string' && packet.transport) {
            parts.transportMode = packet.transport.slice(0, 16);
        }
        if (typeof packet.capture === 'string' && packet.capture) {
            parts.captureKind = packet.capture.slice(0, 16);
        }
        if (!info.mic && packet.microphone === 'unavailable') {
            parts.micMessage = '电脑未配置可用虚拟音频线；手机麦克风已关闭，桌面仍可使用。';
        }
        if (info.mic) {
            const meanings = {
                off: '手机采集中，等待电脑接收',
                receiving: '电脑正在接收手机麦克风',
                unavailable: '手机采集中，电脑未配置可用虚拟音频线',
                error: '手机采集中，电脑音频输出失败',
            };
            if (meanings[packet.microphone]) parts.micMessage = meanings[packet.microphone];
        }
        parts.micLevel=info.mic && Number.isInteger(packet.micLevel)?packet.micLevel:-1;
        parts.micConsumer=packet.micDemand===true && packet.micWatch==='watching';
        if(info.mic && packet.microphone==='receiving' && parts.micLevel>=0) {
            parts.micMessage=parts.micConsumer?'电脑应用正在使用虚拟麦克风':
                packet.micWatch==='watching'?'电脑已接收，暂时没有应用使用 CABLE Output':'声音已送入虚拟线，未确认应用是否在用';
        }
        parts.fileReceive=packet.fileReceive===true;
        publish(parts);
        acceptAudio(packet);
    }

    async function sample(s) {
        if (current !== s || s.hold || s.sampling) return;
        const sampleOwner=s.sampling={};
        const stale=()=>s.sampling!==sampleOwner || current!==s || !!s.hold;
        try {
            const issue=s.interruption;
            let stats;
            try { stats=await s.pc.getStats(); }
            catch(err) {
                if (stale()) return;
                if (info.status!=='connected') throw err;
                interrupted(s); return;
            }
            const route = readRoute(stats);
            if (stale()) return;
            if (route.route === 'blocked') { finish('检测到不允许的中继或传输，已断开', 'error', 'blocked'); return; }
            const states=[s.pc.connectionState,s.pc.iceConnectionState];
            if (states.some(x=>x==='closed'||x==='failed')) {linkLost(s);return;}
            if (route.route !== 'direct' || states.includes('disconnected')) {
                if (info.status === 'connected') interrupted(s);
                else publish({route: route.route});
                return;
            }
            if (s.interruption) {
                if (issue!==s.interruption || s.dc.readyState!=='open' ||
                    states.some(x=>x && x!=='connected' && x!=='completed')) return;
                await nativeCall('route');
                if (stale() || issue!==s.interruption || s.dc.readyState!=='open' ||
                    [s.pc.connectionState,s.pc.iceConnectionState].some(x=>x && x!=='connected' && x!=='completed')) return;
                if(s.health?.awaitingReply(performance.now())){send({type:'ping'});return;}
                clearInterruption(s);
                publish({route:'direct',message:'已验证 UDP 直连'},true);
                s.lastPing=performance.now();
                send({type:'ping'});
            }
            const now = performance.now();
            s.health?.route(now);
            const updates = {route: 'direct', rttMs: route.rttMs ?? null};

            // 1) Whole-session candidate-pair traffic (up/down live rate + session totals)
            const last = s.counters.get(route.id);
            if (!last) {
                s.counters.set(route.id, {sent: route.sent, received: route.received, at: now});
                updates.upBytes = (info.upBytes || 0) + route.sent;
                updates.downBytes = (info.downBytes || 0) + route.received;
            } else {
                const elapsed = (now - last.at) / 1000;
                if (elapsed >= 0.1) {
                    const up = Math.max(0, route.sent - last.sent);
                    const down = Math.max(0, route.received - last.received);
                    s.counters.set(route.id, {sent: route.sent, received: route.received, at: now});
                    updates.upBps = (up * 8) / elapsed;
                    updates.downBps = (down * 8) / elapsed;
                    updates.upBytes = (info.upBytes || 0) + up;
                    updates.downBytes = (info.downBytes || 0) + down;
                    updates.hasTrafficSample = true;
                }
            }

            // 2) Actual video bitrate strictly from inbound-rtp video.bytesReceived time difference
            const videoIn = readVideoInbound(stats);
            if (videoIn) {
                s.health?.picture(videoIn.decoded,true,now);
                updates.videoFps = videoIn.fps;
                updates.jitterMs = videoIn.jitterMs;
                if (!s.lastVideo || s.lastVideo.id !== videoIn.id || videoIn.bytes < s.lastVideo.bytes) {
                    s.lastVideo = {bytes: videoIn.bytes, timestamp: videoIn.timestamp, at: now, id: videoIn.id};
                    updates.videoBps = null;
                    updates.hasVideoSample = false;
                } else {
                    const vElapsed = (videoIn.timestamp > 0 && s.lastVideo.timestamp > 0 && videoIn.timestamp > s.lastVideo.timestamp)
                        ? (videoIn.timestamp - s.lastVideo.timestamp) / 1000
                        : (now - s.lastVideo.at) / 1000;
                    if (vElapsed >= 0.1) {
                        const vDelta = videoIn.bytes - s.lastVideo.bytes;
                        s.lastVideo = {bytes: videoIn.bytes, timestamp: videoIn.timestamp, at: now, id: videoIn.id};
                        updates.videoBps = (vDelta * 8) / vElapsed;
                        updates.hasVideoSample = true;
                    }
                }
            } else {
                if(s.repairV && s.pc.getReceivers?.().some(r=>r.track?.kind==='video')) s.health?.picture(0,false,now);
                s.lastVideo = null;
                updates.videoBps = null;
                updates.hasVideoSample = false;
            }

            publish(updates);

            if (s.dc.readyState === 'open' && info.status !== 'connected') {
                clearTimeout(s.limit);
                cancelSwitch();
                watchLink(s);
                publish({booting: false, status: 'connected', message: '已验证 UDP 直连'}, true);
                syncStandby();
                send({type: 'bitrate', kbps: info.bitrateKbps});
                send({type: 'ping'});
            }
            if (now - s.lastPing >= (info.mic?900:autoWanted?1500:3000)) {
                s.lastPing = now;
                await nativeCall('route');
                if (!stale()) send({type: 'ping'});
            }
        } catch (e) {
            if (stale()) return;
            if(/等待手机网络就绪|网络发生变化/.test(e.message||'') && !/VPN|证书|指纹|身份|授权|撤销|不允许|中继/.test(e.message||'')) interrupted(s);
            else finish(e.message || '无法检查当前直连路径', 'error');
        }
        finally { if(s.sampling===sampleOwner) s.sampling=null; }
    }

    async function profile() {
        const p = await nativeCall('profile');
        if (!current || !info.audioReady) {
            autoHost=p.paired && p.fingerprint || '';
            try {autoWanted=Boolean(autoHost && localStorage.getItem(AUTO_KEY)===autoHost);} catch {autoWanted=false;}
        }
        publish({
            booting: false,
            paired: p.paired, autoMic:autoWanted,
            name: p.name || '',
            discoveryAvailable: p.discoveryAvailable === true,
            discoveryAllowed: p.discoveryAllowed === true,
        });
        return p;
    }

    window.foldDeskWakeProgress = (attempt, state) => {
        if (attempt !== generation || !info.waking || document.hidden) return;
        const messages = {
            sent: 'N100 已发出唤醒包，正在等待电脑端 Fold Desk 上线。',
            pending: '刚刚已请求唤醒，正在等待电脑上线，不会重复发包。',
            awake: '电脑已响应，正在等待 Fold Desk 启动。'
        };
        if (messages[state]) publish({message: messages[state]}, true);
    };

    async function wakeAndConnect() {
        if (info.waking || info.hostAnswered || current?.id || current?.turbo || !info.paired || document.hidden ||
                scanning || info.status === 'connected') return;
        if (info.status === 'connecting') finish('正在切换到唤醒连接');
        return connect(true, true);
    }

    async function connect(manual = true, waking = false, retryPlan = null) {
        if (document.hidden || nativePaused || scanning || (!manual && userStopped) ||
                info.status === 'connected' || (info.status === 'connecting' &&
                    (!retryPlan || handover !== retryPlan || current))) return;
        if(manual) {userStopped=false;drops=[];}
        clearTurboRetry();
        if (manual) cancelSwitch();
        const proof=handover?.proof || undefined;
        const skipTurbo=handover?.skipTurbo;
        let preparing=false;
        connectWhenVisible = false;
        const gen = ++generation;
        publish({
            booting: false,
            status: 'connecting',
            waking,
            hostAnswered: false,
            occupied: false,
            message: waking ? '正在联系家里的 N100，核对这台电脑是否在线。' : '正在核对配对和直连网络',
            route: 'pending',
            upBytes: null,
            downBytes: null,
            upBps: null,
            downBps: null,
            videoBps: null,
            hasTrafficSample: false,
            hasVideoSample: false,
            acceptedBitrateKbps: null,
            encoderKbps: null,
            bitratePending: false,
            relativePointer: null,
        }, true);
        try {
            if (manual) await nativeCall('startAuto');
            if (gen !== generation || document.hidden) return;
            const p = await profile();
            if (gen !== generation) return;
            if (!manual && p.autoConnect===false) {
                userStopped=true;
                finish('已暂停自动连接，可手动连接电脑');
                return;
            }
            if (!p.paired) {
                cancelSwitch();
                publish({status: 'idle', message: '扫描电脑上的二维码配对，也可以手动填写。'}, true);
                window.dispatchEvent(new Event('folddesk:pairing')); return;
            }
            if (waking) {
                if (!p.discoveryAvailable || !p.discoveryAllowed) throw new Error('请先启用外网直连');
                // Pre-ICE only. No captured tracks, local candidates, or remote input.
                const invitation = new RTCPeerConnection({iceServers: []});
                let sdp;
                try {
                    invitation.createDataChannel('Fold Desk');
                    sdp = (await invitation.createOffer()).sdp;
                } finally { invitation.close(); }
                if (gen !== generation || document.hidden) return;
                preparingAttempt = gen;
                const result = await nativeCall('wake', {attempt: gen, sdp});
                if (gen !== generation || document.hidden) return;
                if (result?.ready !== true) throw new Error('电脑还没有上线，请稍后直接连接');
                publish({waking: false, hostAnswered: true, message: '已核对电脑身份，正在建立直连。'}, true);
            }
            preparingAttempt = gen;
            preparing=true;
            const network = await nativeCall('route', {prepare: true, attempt: gen});
            preparing=false;
            if (gen !== generation) return;
            if (handover?.initial) cancelSwitch();
            if (!network?.discoverIce && !skipTurbo && typeof window.FoldDeskNative?.turboSend === 'function') {
                publish({message: '正在建立极速硬件直连通道…'}, true);
                // The bridge returns supported:false only for transport fallback.
                // A rejected policy / stale generation must never start an offer.
                const turboRes = await nativeCall('turboConnect', {attempt: gen, switch:proof});
                // cancelPrepare/abort already closed that attempt. A late result must
                // never send an unscoped close to a newer connection.
                if (gen !== generation) return;
                if (turboRes && turboRes.supported === true) {
                    const ts = {turbo: true, usingDiscovery: false, connectedAt: performance.now(), fatalError: ''};
                    current = ts;
                    ts.nativeOwner=turboRes.owner;
                    // An early onClosed can win the race with the WebView result.
                    if(!send({type:'ping',t:Math.floor(performance.now())})) {
                        if(!handover) handover={proof:proof||'',tries:0,until:Date.now()+15000,maxTries:2};
                        switchNetwork(true,true);
                        return;
                    }
                    watchLink(ts);
                    cancelSwitch();
                    preparingAttempt = 0;
                    setNativeVideoMode(true);
                    publish({
                        booting: false,
                        status: 'connected',
                        route: 'direct',
                        transportMode: 'turbo',
                        relativePointer: true,
                        message: '已验证极速硬件直连',
                    }, true);
                    syncNativeVideoRect();
                    setTimeout(syncNativeVideoRect, 60);
                    send({type: 'bitrate', kbps: info.bitrateKbps});
                    void profile().catch(() => {});
                    return;
                }
            }
            publish({message: '正在通过电脑的固定证书协商视频和控制通道…'}, true);
            const s = mediaPeer(
                video,
                pkt => { if(current === s) peerStatus(pkt); },
                () => sample(s),
                reason => reason==='disconnected' && (info.status==='connected'||s.hold) ? interrupted(s) : linkLost(s),
                network?.discoverIce === true
            );
            current = s; s.wake = waking; s.usingDiscovery = network?.discoverIce === true;
            s.sampledAt = performance.now(); s.lastPing = s.sampledAt; s.counters = new Map(); s.lastVideo = null;
            s.limit = setTimeout(() => {
                if (current === s) linkLost(s);
            }, network?.discoverIce ? 60000 : 45000);
            const offer = await offerFor(s.pc);
            if (gen !== generation) return;
            const answer = await nativeCall('offer', {...offer, switch:proof});
            if (gen !== generation) { nativeCall('close', {id: answer.id}).catch(() => {}); return; }
            s.id = answer.id; s.usingDiscovery ||= answer.usedDiscovery === true;
            // The host reserves a negotiated RTC slot for 15 s. Do not spend
            // the much longer signaling budget waiting on an expired slot.
            clearTimeout(s.limit);
            s.limit=setTimeout(()=>{
                if(current===s && info.status==='connecting')linkLost(s);
            },14500);
            publish({hostAnswered:true});
            preparingAttempt = 0;
            await s.pc.setRemoteDescription({sdp: udpSdp(answer.sdp), type: 'answer'});
            if (gen !== generation) return;
            publish({message: '正在验证到电脑的 UDP 直连路径…'}, true);
            void profile().catch(() => {});
            s.timer = setInterval(() => sample(s), 1000);
        } catch (e) {
            if(gen!==generation)return;
            const message=e.message||'无法连接电脑';
            if(e.code==='session_busy'){
                finish(message,'error','pending',true);
                return;
            }
            const blocked=e.code==='policy' || /VPN|证书|指纹|身份|授权|配对(?!电脑的回应)|撤销|不允许|中继|拒绝|限速|频繁|其他设备|另一台|会话已取消/.test(message);
            // A manual tap can land just before Android publishes its new default
            // network. Retry only preparation. Never replay a wake or an offer.
            if(!handover && !waking && !blocked && preparing && !current &&
                    /等待手机网络|手机网络发生变化|等待上一次连接检查/.test(message) &&
                    !document.hidden && !nativePaused && !userStopped){
                handover={proof:'',tries:0,maxTries:2,until:Date.now()+6000,resume:true,initial:true};
            }
            if(handover && !blocked && (!handover.initial || preparing))switchNetwork(true,true);
            else finish(message,'error');
        }
    }

    function paired(p) {
        userStopped=false;
        publish({booting: false, paired: p.paired, name: p.name || '', message: '电脑已配对，正在准备连接'}, true);
        if (document.hidden || nativePaused) connectWhenVisible = 'paired';
        else void connect();
        return p;
    }

    async function pair(fields) { return paired(await nativeCall('pair', fields)); }

    async function scanPair(mode = 'camera') {
        if (mode !== 'camera' && mode !== 'image') throw new Error('无法识别扫码方式');
        if (scanning || info.status === 'connecting' || current) throw new Error('请先断开当前会话，再扫描电脑二维码');
        scanning = true;
        let p;
        try { p = await nativeCall('scan', {mode}); }
        finally { scanning = false; }
        return p ? paired(p) : null;
    }

    function disconnect() {
        userStopped = true;
        connectWhenVisible = false;
        clearTurboRetry();
        finish();
        return nativeCall('stopAuto').catch(() => {});
    }

    async function forget() {
        await disconnect();
        await nativeCall('forget');
        rememberAuto(false);autoHost='';
        publish({
            booting: false,
            paired: false,
            name: '',
            discoveryAvailable: false,
            discoveryAllowed: false,
            status: 'idle',
            message: '此手机已移除配对',
        }, true);
    }

    function setBitrate(kbps) {
        if (!isValidBitrateKbps(kbps)) {
            throw new Error('码率须为自动（0）或 500 至 12000 kbps 的整数');
        }
        try { localStorage.setItem('FoldDesk.live.bitrate', String(kbps)); } catch {}
        const sent = control({type: 'bitrate', kbps});
        publish({
            bitrateKbps: kbps,
            bitratePending: Boolean(sent),
            bitrateMessage: kbps
                ? (sent ? '目标 ' + kbps + ' kbps（已发送）' : '目标 ' + kbps + ' kbps（连接后生效）')
                : (sent ? '自动（已发送）' : '自动'),
        });
    }

    async function setEndpoint(endpoint) {
        if (current || info.status === 'connecting') throw new Error('请先断开，再更换电脑地址');
        const p = await nativeCall('endpoint', {endpoint});
        publish({message: '已更新地址，下次连接仍核对原电脑证书'}, true);
        return p;
    }

    async function setDiscoveryAllowed(allow) {
        if (typeof allow !== 'boolean') throw new Error('无效的外网直连设置');
        if (!allow && (handover || info.status === 'connecting' || current?.usingDiscovery)) {
            finish('当前连接已结束，正在保存本手机的外网直连设置');
        }
        const p = await nativeCall('discoverPref', {allow});
        publish({discoveryAvailable: p.discoveryAvailable === true, discoveryAllowed: p.discoveryAllowed === true});
        return p;
    }

    const api = {
        downloads,
        getProfile: profile,
        pair,
        scanPair,
        forget,
        setEndpoint,
        setDiscoveryAllowed,
        wakeAndConnect,
        connect: () => connect(),
        disconnect,
        setMic, setAutoMic, setOutput,
        setBitrate, setStandbyMinutes, sendPicture,
        sendKeys,
        sendText,
        requestKeyboard: requestNativeKeyboard,
        getState: () => ({...info}),
        subscribe(fn) { listeners.add(fn); fn({...info}); return () => listeners.delete(fn); },
    };

    function syncStandby() {
        if (!current || current.hold || !usable()) return;
        const seconds = current.canHold ? info.standbyMinutes * 60 : 0;
        if (current.limitSent === seconds) return;
        const s = current;
        s.limitSent = seconds;
        nativeCall('standbyLimit', {seconds}).catch(() => {
            if (current === s && s.limitSent === seconds) s.limitSent = undefined;
        });
    }
    function setStandbyMinutes(minutes) {
        if (!Number.isInteger(minutes) || minutes < 0 || minutes > 30 || current?.hold) return;
        try { localStorage.setItem(HOLD_KEY, String(minutes)); } catch {}
        publish({standbyMinutes:minutes});
        syncStandby();
    }
    function clearHold(s) {
        const h = s?.hold;
        if (!h) return;
        clearTimeout(h.expiry);
        clearTimeout(h.wait);
        clearInterval(h.beat);
        s.hold = null;
        cover.hidden = true;
    }
    function lostHold(s,h) {
        if (s !== current || s.hold !== h) return;
        if (document.hidden || nativePaused) suspend();
        else switchNetwork(true);
    }
    function tryHold(seconds,reading=false) {
        const s=current;
        if (!s?.canHold || s.interruption || userStopped || info.status!=='connected' || info.route!=='direct' ||
                !Number.isInteger(seconds) || seconds<=0 || (!reading && seconds!==info.standbyMinutes*60) ||
                (reading ? (!s.readerAllowed || !!s.hold || document.hidden || nativePaused || s.upload ||
                    downloads.busy() || panelRef?.isImeOpen() || startingMic) : (startingMic || (lead && !lead.ready)))) return false;
        if (s.hold?.reader) {
            reader?.hide(false);
            clearHold(s);
        }
        if (s.hold) {
            if (Date.now() >= s.hold.until) return false;
            // A second lifecycle callback (or a cancelled route probe) cannot renew the lease.
            if (!s.hold.sent) {
                s.hold.probe=null;
                clearTimeout(s.hold.wait);
                return true;
            }
            clearHold(s); // ordered channel already has resume, so send a new pause
        }
        window.dispatchEvent(new Event('folddesk:session-end'));
        releasePointer(); releaseOverlay(); send({type:'release'});
        micOff();
        clearTimeout(routeTimer);
        voiceFailures=0;
        outputWanted='pc';
        s.speaker?.pause();
        s.audioFresh=s.demand=s.silenced=false;
        s.nextWatch=0;
        clearInterval(s.timer);
        stopHealth(s);
        s.upload=null;
        const h=s.hold={id:++holdSerial, reader:reading, until:reading?Infinity:Date.now()+seconds*1000};
        cover.hidden=false;
        const request={type:'standby', id:h.id, seconds};
        if(reading) request.reader=1;
        else try {
            const mask=window.FoldDeskNative?.noticeMask?.();
            if (Number.isInteger(mask) && mask>0 && mask<=31) request.noticeMask=mask;
        } catch {}
        if (!send(request)) {clearHold(s);if(reading)switchNetwork(true);return false;}
        if (reading) h.wait=setTimeout(()=>lostHold(s,h),5000);
        else h.expiry=setTimeout(()=>lostHold(s,h), seconds*1000);
        if (!s.turbo) h.beat=setInterval(()=>{
            if (s===current && s.hold===h && !h.sent && !send({type:'ping'})) lostHold(s,h);
        },12000);
        publish({standby:true,audioReady:false,canMic:false,output:'pc',outputError:false,outputPending:false,
            micWatch:'off',upBps:null,downBps:null,videoBps:null,hasTrafficSample:false,hasVideoSample:false});
        return true;
    }
    async function returnFromHold(s) {
        const h=s.hold;
        if (h.probe) return;
        if (Date.now() >= h.until) {lostHold(s,h); return;}
        const probe=h.probe={};
        const valid=()=>current===s && s.hold===h && h.probe===probe && !document.hidden && !nativePaused && !userStopped;
        h.wait=setTimeout(()=>{if(valid())lostHold(s,h);},1800);
        try {
            const [_,stats]=await Promise.all([nativeCall('route',{returning:true}),s.turbo?null:s.pc.getStats()]);
            if (!valid()) return;
            const route=s.turbo?'direct':readRoute(stats).route;
            if (route==='blocked') {window.foldDeskUnsafeRoute();return;}
            if (route!=='direct' || Date.now()>=h.until) {lostHold(s,h);return;}
            h.sent=true;
            if (!send({type:'resume',id:h.id})) lostHold(s,h);
        } catch(err) {
            if (!valid()) return;
            if (/VPN|证书|指纹|身份|授权|撤销|不允许|中继/.test(err.message||'')) window.foldDeskUnsafeRoute();
            else lostHold(s,h);
        }
    }
    function acceptReturn(s,packet) {
        const h=s.hold;
        if (packet.type!=='standbyAck' || packet.id!==h.id || packet.paused!==false ||
                !h.sent || document.hidden || nativePaused || userStopped) return;
        if (Date.now()>=h.until) {lostHold(s,h); return;}
        clearHold(s);
        connectWhenVisible=false;
        // Only a matching resume ACK re-arms a future short handoff. A second
        // background callback alone must not stretch a previous deadline.
        if(s.proof)nativeCall('resumeTicket',{value:s.proof}).catch(()=>{});
        watchLink(s);
        if (s.turbo) syncNativeVideoRect();
        else {
            s.lastPing=performance.now();
            s.lastVideo=null;
            s.timer=setInterval(()=>sample(s),1000);
            video.play().catch(()=>{});
        }
        publish({standby:false});
        send({type:'ping'});
    }
    window.foldDeskStandby=seconds=>{
        nativePaused=true;
        const kept=tryHold(seconds);
        if(!kept) suspend();
        return kept;
    };

    function suspend(msg) {
        if(current || handover || info.status==='connecting') {
            if(!userStopped && info.paired && !info.waking) connectWhenVisible=true;
            finish(msg || '已切到后台，麦克风和远控已关闭');
        }
    }
    function resume() {
        if(document.hidden || nativePaused || userStopped || scanning) return;
        if(current?.hold) { if(!current.hold.reader) void returnFromHold(current); return; }
        if(current ||
                !connectWhenVisible || info.status==='connecting' || turboRetryTimer)return;
        const pairedNow=connectWhenVisible==='paired';
        connectWhenVisible=false;
        if(!pairedNow) handover={proof:'',tries:0,until:Date.now()+45000,resume:true};
        void connect(pairedNow);
    }
    window.foldDeskNativeStop = (msg,paused) => {
        if (paused) { nativePaused=true; suspend(msg); }
        else if(current || handover || info.status==='connecting') finish(msg,'disconnected');
    };
    window.foldDeskForeground = (resumed,allow,reuse) => {
        nativePaused=false;
        if (resumed && reuse===false && current?.hold) suspend();
        window.dispatchEvent(new Event('folddesk:foreground'));
        if(resumed && allow && !userStopped && !current && !handover && !scanning &&
                info.status!=='connecting' && (info.paired || info.booting || info.status==='idle'))
            connectWhenVisible=connectWhenVisible || true;
        resume();
    };
    const ownsTurbo=owner=>current?.turbo && (owner==null || current.nativeOwner===owner);
    window.foldDeskTurboMessage = (pkt,owner) => { if (ownsTurbo(owner)) peerStatus(pkt); };
    window.foldDeskTurboTelemetry = (stats,owner) => {
        if (!ownsTurbo(owner) || current.hold || !stats || typeof stats !== 'object') return;
        current.health?.picture(stats.rendered,stats.videoBps>0,performance.now());
        if (stats.videoWidth > 0 && stats.videoHeight > 0) {
            video.dataset.nativeWidth = String(stats.videoWidth);
            video.dataset.nativeHeight = String(stats.videoHeight);
        }
        syncNativeVideoRect();
        publish({
            route: 'direct',
            upBps: stats.upBps ?? null,
            downBps: stats.downBps ?? null,
            upBytes: stats.upBytes ?? null,
            downBytes: stats.downBytes ?? null,
            videoBps: stats.videoBps ?? null,
            hasTrafficSample: Boolean(stats.hasTrafficSample),
            hasVideoSample: Boolean(stats.hasVideoSample),
            videoFps: stats.videoFps ?? null,
            rttMs: stats.rttMs ?? null,
            jitterMs: stats.jitterMs ?? 0,
        });
    };
    window.foldDeskTurboClosed = (msg,owner) => {
        const s = current;
        if (!ownsTurbo(owner)) return;
        if (s.fatalError) {
            finish(s.fatalError, 'error');
            return;
        }
        linkLost(s);
    };
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) { if (!tryHold(info.standbyMinutes*60)) suspend(); }
        else resume();
    });
    window.addEventListener('folddesk:image-return', () => {
        if(!current && !userStopped && info.status!=='connecting') { connectWhenVisible=true; resume(); }
    });
    window.addEventListener('pagehide', () => suspend());
    window.addEventListener('pageshow', resume);

    Promise.resolve().then(() => {
        const panel = mountLivePanel(api);
        panelRef = panel;
        reader = mountReader({
            state:()=>({
                owner:autoHost, available:!!current?.canRead, allowed:!!current?.readerAllowed,
                active:usable() && !userStopped,
                blocked:!!(current?.upload || downloads.busy() || startingMic || panel.isImeOpen() ||
                    document.querySelector('dialog[open],#app[data-editing="true"]')),
            }),
            begin:()=>{panel.closePanel(); return tryHold(30,true) && current?.hold?.id;},
            stop:(revoked=false)=>{
                const s=current,h=s?.hold;
                if(!h?.reader || h.sent || nativePaused || document.hidden) return;
                if(revoked)s.readerAllowed=false;
                h.sent=true;
                clearTimeout(h.wait);
                h.wait=setTimeout(()=>lostHold(s,h),3500);
                if(!send({type:'resume',id:h.id}))lostHold(s,h);
            },
            send, disconnect,
        });
        const dismiss = window.foldDeskDismissDialog;
        window.foldDeskDismissDialog = () => {
            if(reader?.back()) return true;
            if (dismiss && dismiss()) return true;
            if (panel && typeof panel.dismissTransient === 'function' && panel.dismissTransient()) return true;
            const drawer = document.getElementById('fdl-drawer-layer');
            if (!drawer || drawer.hidden) return false;
            window.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true, cancelable: true}));
            return true;
        };
        publish({}, true);
        window.foldDeskLiveReady = true;
        const initial = generation;
        profile().then(p => {
            if (generation !== initial || info.status !== 'idle' || scanning) return;
            if (!p.paired) {
                cancelSwitch();
                publish({booting: false, message: '扫描电脑上显示的 Fold Desk 二维码，即可配对。'}, true);
                return;
            }
            userStopped=p.autoConnect===false;
            if (!userStopped) { connectWhenVisible=true; resume(); }
            else publish({booting: false, message: '已配对，可手动连接电脑。'}, true);
        }).catch(e => {
            if (generation!==initial) return;
            if(document.hidden || nativePaused || /前台/.test(e.message))connectWhenVisible=true;
            publish({booting: false, message: e.message}, true);
        });
    });

    function setOrientation(mode) {
        persistOrientation(mode);
        document.title = 'Fold Desk/4/ready/' + mode;
    }

    return {
        connect: api.connect,
        disconnect,
        sendKeys,
        sendText,
        sendRelative,
        getRelativeSupport: () => info.relativePointer,
        toggleKeyboard,
        toggleRecording: () => usable() && panelRef?.toggleRecording(),
        openPhoneImage: () => usable() && panelRef?.openPhoneImage(),
        isKeyboardOpen: () => Boolean(panelRef && typeof panelRef.isImeOpen === 'function' && panelRef.isImeOpen()),
        mouse,
        credential: () => false,
        setOrientation,
        getOrientation,
        readLayout,
        saveLayout,
        keyChoices,
        defaults,
    };
}
