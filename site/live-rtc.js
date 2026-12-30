// Public discovery uses a STUN Binding request only when the paired host has opted in.
const directKinds = new Set(['host', 'prflx', 'srflx']);
export function udpSdp(sdp) {
    const lines = sdp.split(/\r?\n/);
    if (lines.some(l => /^a=candidate:.*\styp relay(?:\s|$)/i.test(l))) throw new Error('已拒绝中继候选地址');
    return lines.filter(l => !/^a=candidate:/i.test(l) || /^a=candidate:\S+\s+\d+\s+udp\s/i.test(l)).join('\r\n');
}

export function readRoute(stats) {
    const pairs = new Set();
    stats.forEach(row => {
        if (row.type === 'transport' && row.selectedCandidatePairId) pairs.add(row.selectedCandidatePairId);
    });
    if (!pairs.size) stats.forEach(row => {
        if (row.type === 'candidate-pair' && row.state === 'succeeded' && (row.selected || row.nominated)) pairs.add(row.id);
    });
    let sent = 0, received = 0, rttMs = null, missing = false;
    for (const id of pairs) {
        const row = stats.get(id);
        if (!row) {missing=true; continue;}
        for (const cid of [row.localCandidateId, row.remoteCandidateId]) {
            const c = stats.get(cid);
            if ((c?.candidateType && !directKinds.has(c.candidateType)) ||
                (c?.protocol && String(c.protocol).toLowerCase() !== 'udp')) return {route:'blocked'};
            if (!c?.candidateType || !c?.protocol) missing=true;
        }
        sent += row.bytesSent || 0;
        received += row.bytesReceived || 0;
        if (typeof row.currentRoundTripTime === 'number' && Number.isFinite(row.currentRoundTripTime) && row.currentRoundTripTime >= 0) {
            rttMs = Math.round(row.currentRoundTripTime * 1000);
        }
    }
    return {route: missing ? 'unknown' : pairs.size ? 'direct' : 'pending', sent, received, rttMs, id: [...pairs].sort().join(',')};
}

export function readVideoInbound(stats) {
    if (!stats || typeof stats.forEach !== 'function') return null;
    let bytes = 0;
    let timestamp = 0;
    let fps = null;
    let decoded = null;
    let jitterMs = null;
    let found = false;
    const ids = [];
    stats.forEach(row => {
        if (!row || row.type !== 'inbound-rtp') return;
        const kind = row.kind || row.mediaType;
        if (kind !== 'video') return;
        if (typeof row.bytesReceived !== 'number' || !Number.isFinite(row.bytesReceived) || row.bytesReceived < 0) return;
        found = true;
        bytes += row.bytesReceived;
        if (Number.isFinite(row.framesDecoded) && row.framesDecoded>=0) decoded=(decoded || 0)+row.framesDecoded;
        if (typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) && row.timestamp > timestamp) {
            timestamp = row.timestamp;
        }
        if (typeof row.framesPerSecond === 'number' && Number.isFinite(row.framesPerSecond) && row.framesPerSecond >= 0) {
            fps = Math.round(row.framesPerSecond);
        }
        if (typeof row.jitterBufferDelay === 'number' && typeof row.jitterBufferEmittedCount === 'number' && row.jitterBufferEmittedCount > 0) {
            jitterMs = Math.round((row.jitterBufferDelay / row.jitterBufferEmittedCount) * 1000);
        }
        if (row.id) ids.push(String(row.id));
    });
    if (!found) return null;
    return {bytes, timestamp, fps, jitterMs, decoded, id: ids.sort().join(',')};
}

function prefer(codec, kind, transceiver) {
    if (!transceiver.setCodecPreferences || !window.RTCRtpReceiver || !RTCRtpReceiver.getCapabilities) return;
    const supported = RTCRtpReceiver.getCapabilities(kind).codecs.filter(c => c.mimeType.toLowerCase() === codec);
    if (!supported.length) throw new Error('系统网页组件缺少 ' + codec.split('/')[1] + ' 编解码器');
    transceiver.setCodecPreferences(supported);
}

function preferVideo(transceiver) {
    if (!transceiver.setCodecPreferences || !window.RTCRtpReceiver || !RTCRtpReceiver.getCapabilities) return;
    const all = RTCRtpReceiver.getCapabilities('video').codecs || [];
    const h264 = all
        .filter(c =>
            c.mimeType.toLowerCase() === 'video/h264' &&
            /packetization-mode=1/i.test(c.sdpFmtpLine || '') &&
            /profile-level-id=42(?:e0|00)/i.test(c.sdpFmtpLine || '')
        )
        .sort((a, b) => {
            const ae = /42e0/i.test(a.sdpFmtpLine || '') ? 0 : 1;
            const be = /42e0/i.test(b.sdpFmtpLine || '') ? 0 : 1;
            return ae - be;
        });
    const vp8 = all.filter(c => c.mimeType.toLowerCase() === 'video/vp8');
    const rtx = all.filter(c => c.mimeType.toLowerCase() === 'video/rtx');
    const base = [...h264, ...vp8];
    if (!base.length) throw new Error('系统网页组件缺少 H264/VP8 编解码器');
    try {
        transceiver.setCodecPreferences([...base, ...rtx]);
    } catch {
        transceiver.setCodecPreferences(base);
    }
}

export async function offerFor(pc) {
    await pc.setLocalDescription(await pc.createOffer());
    if (pc.iceGatheringState !== 'complete') {
        await new Promise((resolve,reject) => {
            const done = () => {
                clearTimeout(timer);
                pc.removeEventListener('icegatheringstatechange', check);
                pc.removeEventListener('signalingstatechange', check);
            };
            const check = () => {
                if (pc.signalingState === 'closed') {done(); reject(new Error('会话已取消')); }
                else if (pc.iceGatheringState === 'complete') {done(); resolve();}
            };
            const timer = setTimeout(() => {done(); reject(new Error('未能完整收集本地网络地址'));},9000);
            pc.addEventListener('icegatheringstatechange',check);
            pc.addEventListener('signalingstatechange',check);
            check();
        });
    }
    const sdp=udpSdp(pc.localDescription.sdp);
    if (!/^a=candidate:/m.test(sdp)) throw new Error('没有可用于直连的 UDP 网络地址');
    return {type:'offer',sdp};
}

export function mediaPeer(video, onMessage, onOpen, onLost, discoverIce=false) {
    if (typeof RTCPeerConnection !== 'function' || !RTCPeerConnection.prototype.addTransceiver || !RTCPeerConnection.prototype.getStats) {
        throw new Error('系统网页组件未提供所需的 WebRTC 音视频功能，请更新系统网页组件。');
    }
    const iceServers=discoverIce ? [{urls:'stun:eu-0.turn.peerjs.com:3478'}] : [];
    const pc = new RTCPeerConnection({iceServers,bundlePolicy:'max-bundle'});
    try {
        const speaker = new Audio();
        const audio = pc.addTransceiver('audio',{direction:'sendrecv'});
        const picture = pc.addTransceiver('video',{direction:'recvonly'});
        prefer('audio/opus','audio',audio);
        preferVideo(picture);
        const dc=pc.createDataChannel('control',{ordered:true});
        dc.onopen=onOpen;
        dc.onclose=()=>onLost('closed');
        dc.onmessage = event => {
            if (typeof event.data !== 'string' || event.data.length > 8192) return;
            try {onMessage(JSON.parse(event.data));} catch { /* Ignore unexpected peer status. */ }
        };
        pc.ontrack=e => {
            if (e.track.kind === 'audio') { speaker.srcObject = new MediaStream([e.track]); return; }
            if (e.track.kind !== 'video') return;
            if (e.receiver) {
                try { if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0; } catch {}
                try { if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0; } catch {}
            }
            video.srcObject=new MediaStream([e.track]);
            video.play().catch(() => {});
        };
        const inspect = state => {
            if (['failed','closed','disconnected'].includes(state)) onLost(state);
            else if (state==='connected' || state==='completed') onOpen();
        };
        pc.oniceconnectionstatechange = () => inspect(pc.iceConnectionState);
        pc.onconnectionstatechange = () => inspect(pc.connectionState);
        return {pc,dc,audio,speaker};
    } catch (e) {pc.close(); throw e;}
}
