import {scoped} from './form.js';
// A layout belongs to the user's chosen orientation. Save the fraction of
// free space, so folding, different aspect ratios and the IME never crop it.
import {getVideoContentRect} from './live-input.js';

export function mountDesktopPlacement(video, refresh) {
    const screen = video.parentElement;
    const app = document.getElementById('app');
    const mode = () => app.dataset.orientation === 'landscape' ? 'landscape' : 'portrait';
    const key = () => scoped('FoldDesk.desktop-placement.v1.' + mode());
    const valid = n => Number.isFinite(n) && n >= 0 && n <= 1;
    const read = () => {
        try {
            const p = JSON.parse(localStorage.getItem(key()));
            if (p && valid(p.x) && valid(p.y)) return p;
        } catch {}
        return null;
    };
    const region = document.createElement('div');
    region.className = 'fd-place';
    region.hidden = true;
    region.innerHTML = `<div class="fd-place-frame">
        <div class="fd-place-tools" role="group" aria-label="桌面位置">
          <button type="button" class="fd-place-grab" aria-label="拖动桌面，方向键微调" title="拖动画面，方向键微调">
            <svg class="fd-icon" width="18" height="18" viewBox="0 0 20 20" aria-hidden="true" focusable="false"><use href="#fd-i-arrows"></use></svg>
            <span>拖动画面</span>
          </button>
          <button type="button" data-place="center">居中</button>
          <button type="button" data-place="reset" title="恢复当前方向的默认位置">还原</button>
        </div>
        <span class="fd-place-readout" role="status" aria-live="polite" hidden></span>
    </div>`;
    screen.appendChild(region);
    const frame = region.firstElementChild, handle = frame.querySelector('.fd-place-grab');
    const label = handle.querySelector('span'), output = frame.querySelector('.fd-place-readout');
    let drag = null, noteTimer = 0;
    function show(text, wait = 1150) {
        clearTimeout(noteTimer);
        output.textContent = text;
        output.hidden = !text;
        if (text && wait) noteTimer = setTimeout(() => {output.hidden = true;}, wait);
    }
    function apply(p) {
        if (p) video.style.objectPosition = (100*p.x) + '% ' + (100*p.y) + '%';
        else video.style.removeProperty('object-position');
        refresh();
    }
    function save(p, action) {
        try {
            if (p) localStorage.setItem(key(), JSON.stringify(p));
            else localStorage.removeItem(key());
            show((mode() === 'landscape' ? '横屏' : '竖屏') + action);
        } catch { show('存储不可用，仅本次生效'); }
    }
    function measure() {
        const r = screen.getBoundingClientRect(), b = getVideoContentRect(video);
        if (!b || !r.width || !r.height) return null;
        const w = Math.max(0,r.width-b.width), h = Math.max(0,r.height-b.height);
        const [x,y] = getComputedStyle(video).objectPosition.split(/\s+/).map(n => parseFloat(n)/100);
        return {r,b,w,h,x:valid(x)?x:.5,y:valid(y)?y:.5};
    }
    function update() {
        const editing = app.dataset.editing === 'true' && app.dataset.batch !== 'true'
            && app.dataset.hasSelection !== 'true' && app.dataset.status === 'connected';
        const m = editing ? measure() : null;
        const movable = !!m && (m.w > 1 || m.h > 1);
        if (region.hidden === movable) region.hidden = !movable;
        if (app.hasAttribute('data-positioner') !== movable) app.toggleAttribute('data-positioner',movable);
        if (!movable) { if (drag) end(null, true); return; }
        const {r,b,w} = m;
        const axis = w>1 ? 'x' : 'y';
        frame.dataset.axis = axis;
        label.textContent = axis === 'x' ? '左右拖动' : '上下拖动';
        Object.assign(frame.style,{left:(b.left-r.left)+'px',top:(b.top-r.top)+'px',
            width:b.width+'px',height:b.height+'px'});
    }
    function offset(p,delta,free,snap) {
        if (free <= 1) return p;
        let px = Math.max(0,Math.min(free,p*free+delta));
        if (snap) for (const target of [0,free/2,free]) {
            if (Math.abs(px-target) <= Math.min(7,free/9)) {px=target;break;}
        }
        return px/free;
    }
    function end(e, cancelled) {
        if (!drag || (e && drag.id !== e.pointerId)) return;
        const g = drag;
        drag = null;
        delete region.dataset.moving;
        if (region.hasPointerCapture(g.id)) region.releasePointerCapture(g.id);
        if (!g.next) return;
        if (cancelled || g.key !== key()) {apply(read());show('');}
        else save(g.next,'位置已保存');
    }
    region.addEventListener('pointerdown',e=>{
        if (drag || e.button !== 0 || e.target.closest('[data-place]')) return;
        const m = measure();
        if (!m || e.clientX<m.b.left || e.clientX>m.b.left+m.b.width ||
            e.clientY<m.b.top || e.clientY>m.b.top+m.b.height) return;
        e.preventDefault();
        drag={...m,id:e.pointerId,cx:e.clientX,cy:e.clientY,key:key()};
        try {region.setPointerCapture(e.pointerId);} catch {}
    });
    region.addEventListener('pointermove',e=>{
        const g=drag;
        if (!g || g.id!==e.pointerId) return;
        const dx=e.clientX-g.cx, dy=e.clientY-g.cy;
        if (!g.next && Math.abs(g.w>1 ? dx : dy)<3) return;
        const x=offset(g.x,dx,g.w,true), y=offset(g.y,dy,g.h,true);
        g.next={x,y};
        region.dataset.moving='true';
        apply(g.next);
        const free=g.w>1?g.w:g.h, a=g.w>1?x:y;
        show(a===.5 ? '已居中' : (g.w>1?'左 ':'上 ') + Math.round(a*free) +
            (g.w>1?'  ·  右 ':'  ·  下 ') + Math.round((1-a)*free),0);
    });
    region.addEventListener('pointerup', e => end(e,false));
    for (const name of ['lostpointercapture','pointercancel']) region.addEventListener(name,e=>end(e,true));
    handle.addEventListener('keydown',e=>{
        const m=measure();
        if (!m || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        const n=e.shiftKey?10:1;
        const next={x:offset(m.x,({ArrowLeft:-n,ArrowRight:n})[e.key]||0,m.w,false),
            y:offset(m.y,({ArrowUp:-n,ArrowDown:n})[e.key]||0,m.h,false)};
        apply(next);save(next,'位置已保存');
    });
    region.addEventListener('click',e=>{
        const action=e.target.closest('[data-place]')?.dataset.place;
        if (!action || drag) return;
        const p=action==='center'?{x:.5,y:.5}:null;
        apply(p); save(p, p?'已居中':'已还原');
    });
    const cancel=()=>end(null,true);
    window.addEventListener('blur',cancel);
    window.addEventListener('resize',cancel);
    window.addEventListener('folddesk:session-end',cancel);
    window.addEventListener('folddesk:edit-mode',e=>{
        cancel(); show('');
        if (e.detail?.editing) window.dispatchEvent(new Event('folddesk:fit-video'));
    });
    let currentMode=mode();
    function restore(){
        cancel();show('');currentMode=mode();apply(read());
    }
    window.addEventListener('folddesk:orientation',restore);
    window.addEventListener('folddesk:layout-restored',restore);
    new MutationObserver(()=>{
        if(currentMode!==mode()) restore();
        else update();
    }).observe(app,{attributes:true,attributeFilter:['data-editing','data-batch','data-has-selection','data-status','data-orientation']});
    requestAnimationFrame(restore);
    return update;
}
