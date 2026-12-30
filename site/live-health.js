// One clock per foreground transport. A live socket, a completed statistics
// query and a decoded frame are independent signals. All times are monotonic.
export function linkHealth(native, now, lastFrame) {
    let reply=now, route=now, frame=lastFrame, waiting=0, requests=0, supported=false;
    let proofExpected=!native;
    return {
        status(packet,at) {
            reply=at;
            if (packet.repairV===1) supported=true;
        },
        route(at) { route=at; },
        nativeOwner() { proofExpected=true; },
        awaitingReply(at) { return proofExpected && at-reply>=7500; },
        repairing() { return requests>0; },
        lastFrame() { return frame; },
        // A static WSS desktop sends nothing. Only monitor the first picture,
        // a resume, or a decoder with new data but no output. RTC is continuous.
        picture(count,progress,at) {
            if(!Number.isFinite(count) || count<0) return;
            const changed=count>0 && count!==frame;
            frame=count;
            if(changed) { waiting=0; requests=0; }
            else if(!waiting && (!native || progress || count===0 || lastFrame===count))
                waiting=at;
            if(changed) lastFrame=undefined;
        },
        check(at) {
            const silence=Math.max(native?0:at-route,proofExpected?at-reply:0);
            if(silence>=12000) return 'replace';
            if(silence>=7500) return 'probe';
            if(!waiting || (!native && !supported)) return '';
            const age=at-waiting;
            if(age>=10000) return 'frozen';
            if(age>=6000 && requests===1){requests++;return 'decoder';}
            if(age>=2200 && !requests){requests++;return 'refresh';}
            return '';
        },
    };
}
