import {scoped} from './form.js';
// Relative to the usable stage, independent of the video transform and the key layout.
export function mountRecordTimer(stage, badge, stop) {
    const key=()=>scoped('FoldDesk.record-timer.v1.'+
        (document.getElementById('app').dataset.orientation==='landscape'?'landscape':'portrait'));
    const clamp=(n,max)=>Math.max(0,Math.min(n,max));
    const bounds=()=>({x:Math.max(0,stage.clientWidth-badge.offsetWidth-8),
                       y:Math.max(0,stage.clientHeight-badge.offsetHeight-8)});
    let grab=null, frame=0, suppress=false, pos={x:0,y:0};
    function set(x,y,b=bounds()) {
        pos={x:clamp(x,b.x),y:clamp(y,b.y)};
        badge.style.left=(4+pos.x)+'px';
        badge.style.top=(4+pos.y)+'px';
    }
    function save() {
        const b=bounds();
        try { localStorage.setItem(key(),JSON.stringify({x:pos.x/(b.x||1),y:pos.y/(b.y||1)})); } catch {}
    }
    function restore() {
        frame=0;
        if (badge.hidden||grab||!stage.clientWidth) return;
        const b=bounds();
        let x=0,y=0,verticalWeight=16; // Prefer a free gap on the top row until manually placed.
        try {
            const p=JSON.parse(localStorage.getItem(key()));
            if (p && [p.x,p.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)) {x=p.x*b.x;y=p.y*b.y;verticalWeight=1;}
        } catch {}
        // Find the closest gap around visible controls. Never rewrite a user preference on a resize.
        const area=stage.getBoundingClientRect(), avoid=[], xs=new Set([x,0,b.x]), ys=new Set([y,0,b.y]);
        for (const node of stage.querySelectorAll('.pad-item, .fdl-hud-strip, #fd-fit-video')) {
            const r=node.getBoundingClientRect();
            if (!r.width||!r.height||getComputedStyle(node).visibility==='hidden') continue;
            const l=r.left-area.left-badge.offsetWidth-9, t=r.top-area.top-badge.offsetHeight-9;
            const h=r.right-area.left+1, v=r.bottom-area.top+1;
            avoid.push({l,t,h,v});
            xs.add(clamp(l,b.x)); xs.add(clamp(h,b.x)); ys.add(clamp(t,b.y)); ys.add(clamp(v,b.y));
        }
        let best=Infinity,bx=x,by=y;
        for (const u of xs) for (const v of ys) {
            const dist=(x-u)**2+verticalWeight*(y-v)**2;
            if (dist>=best||avoid.some(r=>u>r.l&&u<r.h&&v>r.t&&v<r.v)) continue;
            best=dist;bx=u;by=v;
        }
        set(bx,by,b);
    }
    function refresh() {
        if (!frame&&!badge.hidden) frame=requestAnimationFrame(restore);
    }
    function end(e) {
        if (!grab || (e && e.pointerId!==grab.id)) return;
        const g=grab;
        grab=null;
        badge.classList.remove('is-dragging');
        if (!e||e.type!=='pointerup'||g.key!==key()) {
            suppress=true;refresh();
        } else if (g.moved) {
            save();
            refresh();
        }
        if (badge.hasPointerCapture(g.id)) badge.releasePointerCapture(g.id);
    }
    badge.onpointerdown=e=>{
        e.stopPropagation();
        if (grab||!e.isPrimary||e.button!==0) return;
        suppress=false;
        badge.setPointerCapture(e.pointerId);
        grab={id:e.pointerId,key:key(),x:e.clientX,y:e.clientY,origin:pos,moved:false};
    };
    badge.onpointermove=e=>{
        if (!grab||e.pointerId!==grab.id) return;
        e.stopPropagation();
        const dx=e.clientX-grab.x,dy=e.clientY-grab.y;
        if (!grab.moved&&Math.hypot(dx,dy)<6) return;
        suppress=grab.moved=true;
        badge.classList.add('is-dragging');
        set(grab.origin.x+dx,grab.origin.y+dy);
    };
    badge.onpointerup=badge.onpointercancel=badge.onlostpointercapture=end;
    badge.onclick=e=>{
        e.stopPropagation();
        if ((!suppress||e.detail===0)&&!grab) stop();
    };
    badge.onkeydown=e=>{
        const delta={ArrowLeft:[-8,0],ArrowRight:[8,0],ArrowUp:[0,-8],ArrowDown:[0,8]}[e.key];
        if (!delta||grab) return;
        e.preventDefault();e.stopPropagation();
        set(pos.x+delta[0],pos.y+delta[1]);save();
    };
    const resize=()=>{end();refresh();};
    const size=typeof ResizeObserver==='function'?new ResizeObserver(refresh):null;
    size?.observe(stage);size?.observe(badge);
    const obs=new MutationObserver(refresh);
    obs.observe(stage,{attributes:true,attributeFilter:['class']});
    window.addEventListener('resize',resize);
    window.addEventListener('folddesk:orientation',resize);
    window.addEventListener('folddesk:form',resize);
    return {refresh,reset(){end();},destroy(){
        end();cancelAnimationFrame(frame);size?.disconnect();obs.disconnect();
        window.removeEventListener('resize',resize);
        window.removeEventListener('folddesk:orientation',resize);
        window.removeEventListener('folddesk:form',resize);
    }};
}
