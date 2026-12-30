import {scoped,slot} from './form.js';
const TOUCH_MOVE_SLOP = 7;
const DOUBLE_TAP_DRAG_MS = 260;
const DOUBLE_TAP_DRAG_PX = 28;
const LONG_PRESS_MS = 480;
export const MAX_TEXT_CODE_POINTS = 64;
export const MAX_TEXT_JSON_BYTES = 1024;
export const MAX_POINTER_DELTA = 512;
const NON_HOLDABLE_ACTIONS = new Set(['MouseMove', 'VirtualKeyboard', 'PhoneImage', 'DesktopRecord']);

function parseObjectPositionToken(token, outer, inner, axis) {
    const spare = outer - inner;
    if (!token) return spare * 0.5;
    const lower = String(token).trim().toLowerCase();
    if (lower === 'center') return spare * 0.5;
    if ((axis === 'x' && lower === 'left') || (axis === 'y' && lower === 'top')) return 0;
    if ((axis === 'x' && lower === 'right') || (axis === 'y' && lower === 'bottom')) return spare;
    if (lower.endsWith('%')) {
        const pct = parseFloat(lower);
        if (Number.isFinite(pct)) return spare * (pct / 100);
    }
    if (lower.endsWith('px')) {
        const px = parseFloat(lower);
        if (Number.isFinite(px)) return px;
    }
    return spare * 0.5;
}

// A single viewport for the HTML video, Android texture and inverse pointer mapping.
// Zoom is local to a session; the user's key layout and the OS page scale never change.
const viewportState = new WeakMap();
const MAX_ZOOM = 5;
const unit = n => Math.max(0, Math.min(1, n));

function fittedVideo(video) {
    if (!video || typeof video.getBoundingClientRect !== 'function') return null;
    const r = video.parentElement?.classList.contains('screen-mount')
        ? video.parentElement.getBoundingClientRect() : video.getBoundingClientRect();
    const vw = video.videoWidth || Number(video.dataset?.nativeWidth) || 0;
    const vh = video.videoHeight || Number(video.dataset?.nativeHeight) || 0;
    if (!r.width || !r.height || !vw || !vh) return null;
    const scale = Math.min(r.width / vw, r.height / vh);
    const w = scale * vw;
    const h = scale * vh;
    if (!w || !h) return null;

    let posX = '50%';
    let posY = '50%';
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
        const raw = (window.getComputedStyle(video).objectPosition || '').trim();
        if (raw) {
            const parts = raw.split(/\s+/);
            if (parts.length === 1) {
                if (parts[0] === 'top' || parts[0] === 'bottom') {
                    posX = '50%';
                    posY = parts[0];
                } else {
                    posX = parts[0];
                    posY = '50%';
                }
            } else if (parts.length >= 2) {
                posX = parts[0];
                posY = parts[1];
            }
        }
    }

    const x = parseObjectPositionToken(posX, 1, 0, 'x');
    const y = parseObjectPositionToken(posY, 1, 0, 'y');
    return {r, w, h, x: unit(x), y: unit(y)};
}

function zoomedBox(fit, view) {
    const {r, w, h} = fit;
    const width = w * view.zoom, height = h * view.zoom;
    return {
        left: r.left + (r.width - width) * view.x,
        top: r.top + (r.height - height) * view.y,
        width, height,
    };
}

export function getVideoContentRect(video) {
    const fit = fittedVideo(video);
    return fit ? zoomedBox(fit, viewportState.get(video) || {...fit, zoom: 1}) : null;
}

// Translate the *contents* only. The element behind the native texture remains an
// unscaled hit surface. For WebRTC the parent clips the translated video instead.
export function renderVideoViewport(video, native) {
    const fit = fittedVideo(video);
    const view = viewportState.get(video) || {zoom: 1, x: fit?.x ?? .5, y: fit?.y ?? .5};
    if (native || !fit || view.zoom === 1) {
        if (video.style.transform) video.style.transform = '';
    } else {
        const {r, w, h, x, y} = fit;
        const z = view.zoom;
        const dx = (r.width - w * z) * view.x - (r.width - w) * x * z;
        const dy = (r.height - h * z) * view.y - (r.height - h) * y * z;
        video.style.transformOrigin = '0 0';
        video.style.transform = `translate3d(${dx}px,${dy}px,0) scale(${z})`;
    }
    return view;
}

function createPinch(video, cancelSingle, changed) {
    const fingers = new Map();
    let base = null, consuming = false, frame = 0;
    const refresh = () => { frame = 0; changed(); };
    function setView(view) {
        if (view && view.zoom > 1) viewportState.set(video, view);
        else viewportState.delete(video);
        if (!frame) frame = requestAnimationFrame(refresh);
    }
    function pair() {
        const [a, b] = fingers.values();
        return {x: (a.x+b.x)/2, y: (a.y+b.y)/2, distance: Math.max(8, Math.hypot(a.x-b.x, a.y-b.y))};
    }
    function remember(){
        if (!slot())return;
        try {
            const v=viewportState.get(video);
            if(v)localStorage.setItem(scoped('FoldDesk.view'),JSON.stringify(v));
            else localStorage.removeItem(scoped('FoldDesk.view'));
        } catch {window.dispatchEvent(new Event('folddesk:storage-failed'));}
    }
    function restore(){
        if(!slot())return;
        cancel();
        let view;
        try {view=JSON.parse(localStorage.getItem(scoped('FoldDesk.view')));}catch {}
        const good=v=>Number.isFinite(v)&&v>=0&&v<=1;
        setView(view && Number.isFinite(view.zoom) && view.zoom>1 && view.zoom<=MAX_ZOOM &&
            good(view.x) && good(view.y)?view:null);
    }
    window.addEventListener('folddesk:form',restore);
    window.addEventListener('folddesk:save-fit',remember);
    if(slot())requestAnimationFrame(restore);
    function begin() {
        const fit = fittedVideo(video);
        if (!fit || fingers.size !== 2) { base = null; return; }
        const midpoint = pair();
        const view = viewportState.get(video) || {zoom: 1, x: fit.x, y: fit.y};
        const box = zoomedBox(fit, view);
        const u = (midpoint.x - box.left) / box.width;
        const v = (midpoint.y - box.top) / box.height;
        // In the letterbox there is no pixel to magnify. Use the existing
        // alignment on that axis, retaining translation from subsequent motion.
        const focusX = u < 0 || u > 1 ? view.x : u;
        const focusY = v < 0 || v > 1 ? view.y : v;
        base = {fit, view, distance: midpoint.distance, u: focusX, v: focusY,
            dx: (u - focusX) * box.width, dy: (v - focusY) * box.height};
    }
    function down(e) {
        if (e.pointerType !== 'touch') return false;
        fingers.set(e.pointerId, {x:e.clientX, y:e.clientY});
        if (fingers.size === 2) {
            cancelSingle();
            consuming = true;
            begin();
        }
        if (consuming) e.preventDefault();
        return consuming;
    }
    function move(e) {
        const finger = fingers.get(e.pointerId);
        if (!finger) return false;
        finger.x = e.clientX;
        finger.y = e.clientY;
        if (!consuming) return false;
        e.preventDefault();
        if (!base || fingers.size !== 2) return true;
        const {fit, view, distance, u, v} = base;
        const {r, w, h} = fit;
        const mid = pair();
        const zoom = Math.max(1, Math.min(MAX_ZOOM, view.zoom * mid.distance / distance));
        // Keep the source pixel between the fingers fixed, with no empty space
        // past either edge. Blend back to the original letterbox at fit size.
        function anchor(spare, offset, home) {
            if (Math.abs(spare) < 0.01) return home;
            const fraction = unit(offset / spare);
            return spare < 0 ? fraction : home + (fraction - home) * unit((zoom - 1) * 6);
        }
        setView({zoom,
            x: anchor(r.width - w * zoom, mid.x - base.dx - r.left - u * w * zoom, fit.x),
            y: anchor(r.height - h * zoom, mid.y - base.dy - r.top - v * h * zoom, fit.y)});
        return true;
    }
    function up(e) {
        if (!fingers.delete(e.pointerId) || !consuming) return false;
        if (fingers.size === 2) begin();
        else base = null;
        // The last remaining finger must never become a click or a trackpad swipe.
        if (!fingers.size) {
            consuming = false;
            if ((viewportState.get(video)?.zoom || 1) < 1.04) setView(null);
            remember();
        }
        return true;
    }
    function cancel() { fingers.clear(); base = null; consuming = false; }
    function reset() { cancel(); cancelSingle(); setView(null); }
    return {down, move, up, cancel, reset};
}

export function mapClientPointToVideo(video, clientX, clientY, clampToBounds = false) {
    const box = getVideoContentRect(video);
    if (!box) return null;
    const nx = (clientX - box.left) / box.width;
    const ny = (clientY - box.top) / box.height;
    if (!clampToBounds && (nx < 0 || ny < 0 || nx > 1 || ny > 1)) return null;
    return {
        type: 'pointer',
        x: Math.min(1, Math.max(0, nx)),
        y: Math.min(1, Math.max(0, ny)),
    };
}

export function utf8ByteLength(str) {
    if (typeof TextEncoder === 'function') {
        return new TextEncoder().encode(str).length;
    }
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
        const code = str.charCodeAt(i);
        if (code <= 0x7F) bytes += 1;
        else if (code <= 0x7FF) bytes += 2;
        else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < str.length) {
            bytes += 4;
            i += 1;
        } else bytes += 3;
    }
    return bytes;
}

function isForbiddenControlCodePoint(cp) {
    // Allow LF (\n = 0x0A). Reject all other C0 controls, DEL, C1 controls, and lone surrogates.
    if (cp === 0x0A) return false;
    if (cp <= 0x1F) return true;
    if (cp >= 0x7F && cp <= 0x9F) return true;
    if (cp >= 0xD800 && cp <= 0xDFFF) return true;
    return false;
}

export function validateControlText(text) {
    if (typeof text !== 'string' || text.length === 0) {
        return {ok: false, reason: '请输入要发送的文字', codePoints: 0, jsonBytes: 0, withinSingleLimit: false};
    }
    let codePoints = 0;
    for (let i = 0; i < text.length; ) {
        const cp = text.codePointAt(i);
        const step = cp > 0xFFFF ? 2 : 1;
        // Guard against unpaired high surrogate (codePointAt returns 0xD800..0xDBFF when unpaired)
        if (isForbiddenControlCodePoint(cp)) {
            return {
                ok: false,
                reason: '包含不允许的控制字符（仅允许换行，其余控制字符将被拒绝）',
                codePoints,
                jsonBytes: 0,
                withinSingleLimit: false,
            };
        }
        codePoints += 1;
        i += step;
    }
    const jsonBytes = utf8ByteLength(JSON.stringify({type: 'text', text}));
    return {
        ok: true,
        reason: '',
        codePoints,
        jsonBytes,
        withinSingleLimit: codePoints <= MAX_TEXT_CODE_POINTS && jsonBytes <= MAX_TEXT_JSON_BYTES,
    };
}

export function splitControlText(text) {
    const check = validateControlText(text);
    if (!check.ok) return {ok: false, reason: check.reason, chunks: [], codePoints: 0};
    if (check.withinSingleLimit) {
        return {ok: true, reason: '', chunks: [text], codePoints: check.codePoints};
    }
    const chunks = [];
    let chunk = '';
    let count = 0;
    for (let i = 0; i < text.length; ) {
        const cp = text.codePointAt(i);
        const step = cp > 0xFFFF ? 2 : 1;
        const unit = text.slice(i, i + step);
        const candidate = chunk + unit;
        const candidateBytes = utf8ByteLength(JSON.stringify({type: 'text', text: candidate}));
        if (count >= MAX_TEXT_CODE_POINTS || candidateBytes > MAX_TEXT_JSON_BYTES) {
            if (chunk) chunks.push(chunk);
            chunk = unit;
            count = 1;
            if (utf8ByteLength(JSON.stringify({type: 'text', text: chunk})) > MAX_TEXT_JSON_BYTES) {
                return {ok: false, reason: '单条文本消息超出 1024 字节上限', chunks: [], codePoints: check.codePoints};
            }
        } else {
            chunk = candidate;
            count += 1;
        }
        i += step;
    }
    if (chunk) chunks.push(chunk);
    return {ok: true, reason: '', chunks, codePoints: check.codePoints};
}

function hapticPulse(ms) {
    try {
        if (window.FoldDeskNative?.keyTick) { window.FoldDeskNative.keyTick(); return; }
        if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function' &&
            (!navigator.userActivation || navigator.userActivation.hasBeenActive)) {
            navigator.vibrate(ms);
        }
    } catch { /* Haptics optional. */ }
}

// Translate finger travel, not elapsed hold time. Use the same projected
// desktop for the button and the glass, including manual zoom and folding.
function motionScale(video, sensitivity) {
    const box = video && getVideoContentRect(video);
    const vw = video?.videoWidth || Number(video?.dataset?.nativeWidth) || 1920;
    const vh = video?.videoHeight || Number(video?.dataset?.nativeHeight) || 1080;
    // The low resolution startup stream should still afford a full desktop
    // sweep on a narrow phone. Lock this scale for one contact.
    const pixelRatio = box?.width > 0 && box?.height > 0
        ? Math.min(vw / box.width, vh / box.height) * Math.max(1, 960 / Math.max(vw, vh))
        : 2;
    return pixelRatio * clampJoystickSensitivity(sensitivity) / DEFAULT_JOYSTICK_SENSITIVITY;
}

function followFinger(g, e, slop, send) {
    let dx = e.clientX - g.lastX, dy = e.clientY - g.lastY;
    const length = Math.hypot(dx, dy);
    if (length <= slop) return false;
    const dt = Math.max(5, e.timeStamp - g.lastTime);
    const reversing = dx * g.prevDx + dy * g.prevDy < 0;
    // First motion consumes the tap tolerance, never pays it back as a jump.
    // A pause or reversal discards velocity immediately. No queued tail.
    const speed = Math.min(2, length / dt);
    const blend = 1 - Math.exp(-dt / 26);
    g.speed = !g.moving || reversing || dt > 70 || speed < g.speed
        ? speed : g.speed + (speed - g.speed) * blend;
    const t = unit((g.speed - .04) / .25);
    const fast = unit((g.speed - .56) / .85);
    const gain = g.scale * (.42 + .58 * t * t * (3 - 2*t) + .68 * fast * fast * (3 - 2*fast));
    g.moving = true;
    g.lastTime = e.timeStamp;
    g.lastX = e.clientX;
    g.lastY = e.clientY;
    g.prevDx = dx;
    g.prevDy = dy;
    const k = gain * (length-slop) / length;
    const x = dx*k + g.remX, y = dy*k + g.remY;
    const wholeX = Math.trunc(x), wholeY = Math.trunc(y);
    const limit = n => Math.max(-MAX_POINTER_DELTA, Math.min(MAX_POINTER_DELTA, n));
    const ok = (!wholeX && !wholeY) || send({type:'pointerDelta', dx:limit(wholeX), dy:limit(wholeY)});
    g.remX = ok ? x - wholeX : 0;
    g.remY = ok ? y - wholeY : 0;
    return true;
}

const REACH_KEY = 'FoldDesk.dragReach.v1';
let reachOverride;
export function dragReachEnabled() {
    if (reachOverride !== undefined) return reachOverride;
    try { return localStorage.getItem(scoped(REACH_KEY)) === '1'; } catch { return false; }
}
export function setDragReach(enabled) {
    reachOverride = !!enabled;
    try { localStorage.setItem(scoped(REACH_KEY), enabled ? '1' : '0'); } catch { /* session only */ }
}

export function mountVideoInput(video, send, usable, opts = {}) {
    let gesture = null;
    let lastCleanTap = null;
    let cachedSensitivity = readJoystickSensitivity();
    const ignoredPointers = new Set();

    function canRelative() {
        return typeof opts.getRelativeSupport === 'function' ? opts.getRelativeSupport() === true : false;
    }

    function currentSensitivity() {
        return typeof opts.getSensitivity === 'function'
            ? clampJoystickSensitivity(opts.getSensitivity())
            : cachedSensitivity;
    }

    function startRelative() {
        lastCleanTap = null;
        if (!gesture || gesture.kind !== 'touch' || gesture.phase !== 'pending') return;
        clearTimer(gesture);
        gesture.doubleTapDrag = false;
        gesture.clutched = true;
    }

    function clearTimer(g) {
        if (g && g.timer) {
            clearTimeout(g.timer);
            g.timer = 0;
        }
    }

    const pinch = createPinch(video, cancelSingle, opts.onViewChange || (() => {}));

    function release() {
        pinch.cancel();
        cancelSingle();
    }

    function cancelSingle() {
        ignoredPointers.clear();
        lastCleanTap = null;
        if (!gesture) return;
        const prev = gesture;
        gesture = null;
        clearTimer(prev);
        if (prev.kind === 'mouse' || prev.phase === 'dragging') {
            send({type: 'button', button: prev.button || 'left', down: false});
        }
    }

    function tryCapture(pointerId) {
        try { video.setPointerCapture(pointerId); } catch { /* Synthetic events may skip capture. */ }
    }

    video.addEventListener('pointerdown', e => {
        if (!usable()) return;
        if (e.pointerType === 'touch') tryCapture(e.pointerId);
        if (pinch.down(e)) return;
        if (gesture !== null) {
            ignoredPointers.add(e.pointerId);
            return;
        }
        const position = mapClientPointToVideo(video, e.clientX, e.clientY, false);
        if (!position) {
            // Black letterbox / pillarbox area: strictly ignore without sending any desktop input.
            ignoredPointers.add(e.pointerId);
            return;
        }

        if (e.pointerType === 'mouse') {
            const button = ['left', 'middle', 'right'][e.button];
            if (!button) {
                ignoredPointers.add(e.pointerId);
                return;
            }
            if (!send(position, {priority: true}) || !send({type: 'button', button, down: true})) return;
            gesture = {kind: 'mouse', id: e.pointerId, button};
            tryCapture(e.pointerId);
            e.preventDefault();
            return;
        }

        // Touch / Pen on real video content:
        // - Single-finger slide: relative trackpad cursor move (no cursor jump, no accidental click/drag!).
        //   Works seamlessly with 2-finger drag when holding the dedicated Left Mouse button!
        // - Clean tap (< slop): accurate pointer(x, y) -> left down -> left up.
        // - Long press (without moving): accurate pointer(x, y) -> right click.
        // - Double-tap & hold drag: classic touchpad tap-and-drag without accidental single-finger selects.
        if (e.button !== 0 && e.button !== -1) {
            ignoredPointers.add(e.pointerId);
            return;
        }
        const now = performance.now();
        const doubleTapDrag = Boolean(
            lastCleanTap &&
            (now - lastCleanTap.at) <= DOUBLE_TAP_DRAG_MS &&
            Math.hypot(e.clientX - lastCleanTap.x, e.clientY - lastCleanTap.y) <= DOUBLE_TAP_DRAG_PX
        );
        const g = {
            kind: 'touch',
            id: e.pointerId,
            phase: 'pending',
            startX: e.clientX,
            startY: e.clientY,
            lastX: e.clientX,
            lastY: e.clientY,
            remX: 0,
            remY: 0,
            startPos: position,
            lastPos: position,
            doubleTapDrag,
            lastTime: e.timeStamp,
            scale: motionScale(video, currentSensitivity()),
            timer: 0,
        };
        g.timer = setTimeout(() => {
            if (gesture !== g || g.phase !== 'pending') return;
            g.timer = 0;
            if (!usable()) {
                gesture = null;
                return;
            }
            g.phase = 'right-clicked';
            lastCleanTap = null;
            if (send(g.lastPos, {priority: true})) {
                send({type: 'button', button: 'right', down: true});
                send({type: 'button', button: 'right', down: false});
                hapticPulse(14);
            }
        }, LONG_PRESS_MS);
        gesture = g;
        if (opts.leftHeld?.()) startRelative();
        tryCapture(e.pointerId);
        e.preventDefault();
    });

    video.addEventListener('pointermove', e => {
        if (pinch.move(e)) return;
        if (ignoredPointers.has(e.pointerId)) return;
        if (!usable()) return;

        if (!gesture) {
            // Only forward hover for fine mouse pointers when inside real video bounds.
            if (e.pointerType === 'mouse') {
                const p = mapClientPointToVideo(video, e.clientX, e.clientY, false);
                if (p) send(p);
            }
            return;
        }

        if (e.pointerId !== gesture.id) return;

        if (gesture.kind === 'mouse') {
            const p = mapClientPointToVideo(video, e.clientX, e.clientY, true);
            if (p) send(p);
            return;
        }

        if (gesture.phase === 'right-clicked') return;

        if (gesture.phase === 'trackpad') {
            if (canRelative()) followFinger(gesture, e, 0, send);
            return;
        }

        const p = mapClientPointToVideo(video, e.clientX, e.clientY, true);

        if (gesture.phase === 'pending') {
            const dist = Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY);
            const slop = gesture.clutched ? 3 : TOUCH_MOVE_SLOP;
            if (dist <= slop) {
                if (p) gesture.lastPos = p;
                return;
            }
            clearTimer(gesture);
            lastCleanTap = null;
            if (gesture.doubleTapDrag && p) {
                gesture.phase = 'dragging';
                gesture.lastPos = p;
                if (!send(gesture.startPos, {priority: true}) || !send({type: 'button', button: 'left', down: true})) {
                    gesture = null;
                    return;
                }
                send(p);
                return;
            }
            // Normal single-finger slide: relative cursor glide (no cursor jump, no click/drag!).
            gesture.phase = 'trackpad';
            gesture.lastX = gesture.startX;
            gesture.lastY = gesture.startY;
            if (canRelative()) followFinger(gesture, e, slop, send);
            return;
        }

        if (gesture.phase === 'dragging' && p) {
            gesture.lastPos = p;
            send(p);
        }
    });

    video.addEventListener('pointerup', e => {
        if (pinch.up(e)) return;
        if (ignoredPointers.delete(e.pointerId)) return;
        if (!gesture || gesture.id !== e.pointerId) return;
        const prev = gesture;
        gesture = null;
        clearTimer(prev);

        if (!usable()) {
            if (prev.kind === 'mouse' || prev.phase === 'dragging') send({type: 'release'});
            return;
        }

        if (prev.kind === 'mouse') {
            const p = mapClientPointToVideo(video, e.clientX, e.clientY, true);
            if (p) send(p, {priority: true});
            send({type: 'button', button: prev.button, down: false});
            return;
        }

        if (prev.phase === 'pending') {
            if (prev.clutched || opts.leftHeld?.()) return;
            if (Math.hypot(e.clientX-prev.startX, e.clientY-prev.startY) > TOUCH_MOVE_SLOP) {
                lastCleanTap = null;
                if (canRelative()) followFinger(prev, e, TOUCH_MOVE_SLOP, send);
                return;
            }
            // Clean tap -> strictly move real host cursor to exact touch-down coordinate BEFORE left click.
            const targetPos = mapClientPointToVideo(video, prev.startX, prev.startY, false) || prev.startPos;
            if (send(targetPos, {priority: true})) {
                send({type: 'button', button: 'left', down: true});
                send({type: 'button', button: 'left', down: false});
                lastCleanTap = {at: performance.now(), x: prev.startX, y: prev.startY};
            }
        } else if (prev.phase === 'trackpad') {
            if (canRelative()) followFinger(prev, e, 0, send);
            // Relative glide finished: NEVER auto-click and NEVER release independent buttons held by another finger.
            lastCleanTap = null;
        } else if (prev.phase === 'dragging') {
            const p = mapClientPointToVideo(video, e.clientX, e.clientY, true) || prev.lastPos;
            if (p) send(p, {priority: true});
            send({type: 'button', button: 'left', down: false});
            lastCleanTap = null;
        }
    });

    video.addEventListener('pointercancel', e => {
        if (pinch.up(e)) return;
        if (ignoredPointers.delete(e.pointerId)) return;
        if (gesture && gesture.id === e.pointerId) release();
    });
    video.addEventListener('lostpointercapture', e => {
        if (pinch.up(e)) return;
        if (ignoredPointers.delete(e.pointerId)) return;
        if (gesture && gesture.id === e.pointerId) release();
    });
    video.addEventListener('contextmenu', e => e.preventDefault());
    video.addEventListener('wheel', e => {
        if (!usable() || !e.deltaY) return;
        if (!mapClientPointToVideo(video, e.clientX, e.clientY, false)) return;
        send({type: 'wheel', delta: -Math.sign(e.deltaY)});
        e.preventDefault();
    }, {passive: false});
    window.addEventListener('folddesk:sensitivity-change', e => {
        if (e?.detail && Number.isFinite(Number(e.detail.sensitivity))) {
            cachedSensitivity = clampJoystickSensitivity(e.detail.sensitivity);
        }
    });
    window.addEventListener('blur', release);
    window.addEventListener('folddesk:orientation', release);
    window.addEventListener('folddesk:session-end',slot()?release:pinch.reset);
    window.addEventListener('folddesk:form',()=>{release();cachedSensitivity=readJoystickSensitivity();});
    window.addEventListener('folddesk:fit-video', pinch.reset);
    window.addEventListener('resize', release);
    video.addEventListener('resize', release);
    window.addEventListener('folddesk:edit-mode', e => { if (e?.detail?.editing) release(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    release.startRelative = startRelative;
    return release;
}

export const JOYSTICK_DEADZONE_RATIO = 0.18;
export const JOYSTICK_MIN_DEADZONE_PX = 5;
export const JOYSTICK_HOLD_ARM_MS = 55;
export const DEFAULT_JOYSTICK_SENSITIVITY = 0.55;
export const MIN_JOYSTICK_SENSITIVITY = 0.2;
export const MAX_JOYSTICK_SENSITIVITY = 2.0;
export const JOYSTICK_SENSITIVITY_KEY = 'FoldDesk.joystickSensitivity.v1';

export function clampJoystickSensitivity(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return DEFAULT_JOYSTICK_SENSITIVITY;
    return Math.round(Math.max(MIN_JOYSTICK_SENSITIVITY, Math.min(MAX_JOYSTICK_SENSITIVITY, n)) * 100) / 100;
}

export function readJoystickSensitivity() {
    try {
        const raw = localStorage.getItem(scoped(JOYSTICK_SENSITIVITY_KEY));
        if (raw !== null && raw !== '') return clampJoystickSensitivity(raw);
    } catch { /* Storage optional. */ }
    return DEFAULT_JOYSTICK_SENSITIVITY;
}

export function saveJoystickSensitivity(value) {
    const clean = clampJoystickSensitivity(value);
    try {
        localStorage.setItem(scoped(JOYSTICK_SENSITIVITY_KEY), String(clean));
    } catch { /* Storage optional. */ }
    try {
        window.dispatchEvent(new CustomEvent('folddesk:sensitivity-change', {detail: {sensitivity: clean}}));
    } catch { /* Non-DOM test env. */ }
    return clean;
}

export function computeJoystickVelocity(
    offsetX,
    offsetY,
    maxRadius,
    videoWidth = 1920,
    deadzoneRatio = JOYSTICK_DEADZONE_RATIO,
    sensitivity = DEFAULT_JOYSTICK_SENSITIVITY
) {
    if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY) || !Number.isFinite(maxRadius) || maxRadius <= 0) {
        return {vx: 0, vy: 0, knobX: 0, knobY: 0, norm: 0, active: false};
    }
    const dist = Math.hypot(offsetX, offsetY);
    if (dist <= 0.0001) {
        return {vx: 0, vy: 0, knobX: 0, knobY: 0, norm: 0, active: false};
    }
    const clampedDist = Math.min(dist, maxRadius);
    const ux = offsetX / dist;
    const uy = offsetY / dist;
    const knobX = ux * clampedDist;
    const knobY = uy * clampedDist;

    const deadzone = Math.min(maxRadius * 0.45, Math.max(JOYSTICK_MIN_DEADZONE_PX, maxRadius * deadzoneRatio));
    if (clampedDist <= deadzone) {
        return {vx: 0, vy: 0, knobX, knobY, norm: 0, active: false};
    }

    const span = Math.max(1, maxRadius - deadzone);
    const norm = Math.max(0, Math.min(1, (clampedDist - deadzone) / span));
    const vw = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 1920;
    const sens = clampJoystickSensitivity(sensitivity);
    const minSpeed = 21 * sens;
    const maxSpeed = Math.max(780, Math.min(1900, vw * 0.76)) * sens;
    // Smooth quadratic response: surgical precision near deadzone, fast glide near outer rim.
    const speed = minSpeed + (maxSpeed - minSpeed) * (norm * norm);
    return {
        vx: ux * speed,
        vy: uy * speed,
        knobX,
        knobY,
        norm,
        active: true,
    };
}

// Circular analog thumbstick for relative mouse movement:
// - Deflecting outside the deadzone continuously streams bounded pointerDelta from the host's real cursor.
// - Farther from center = faster speed; releasing springs puck back to center and stops immediately.
// - Never sends absolute pointer jumps, never auto-clicks, and never releases buttons held by other fingers.
// - Under DataChannel backpressure, disconnect, cancel, or background, sheds stale motion with zero replay.
export function mountJoystickInput(overlay, getVideo, sendDelta, getStatus, callbacks = {}) {
    let active = null;
    const ignored = new Set();

    function isEditing() {
        return document.getElementById('app')?.dataset.editing === 'true';
    }

    function currentVideoWidth() {
        const video = typeof getVideo === 'function' ? getVideo() : null;
        const vw = video ? (video.videoWidth || Number(video.dataset?.nativeWidth) || 0) : 0;
        return vw > 0 ? vw : 1920;
    }

    function currentSensitivity() {
        return typeof callbacks.getSensitivity === 'function'
            ? clampJoystickSensitivity(callbacks.getSensitivity())
            : readJoystickSensitivity();
    }

    function applyKnobVisual(itemEl, knobX, knobY, norm) {
        itemEl.style.setProperty('--joy-x', `${knobX.toFixed(1)}px`);
        itemEl.style.setProperty('--joy-y', `${knobY.toFixed(1)}px`);
        itemEl.style.setProperty('--joy-mag', norm.toFixed(3));
    }

    function stopTracking() {
        if (!active) return;
        const prev = active;
        active = null;
        if (prev.rafId) {
            cancelAnimationFrame(prev.rafId);
            prev.rafId = 0;
        }
        prev.itemEl.classList.remove('is-tracking');
        applyKnobVisual(prev.itemEl, 0, 0, 0);
        try {
            if (prev.itemEl.hasPointerCapture(prev.pointerId)) {
                prev.itemEl.releasePointerCapture(prev.pointerId);
            }
        } catch { /* Already released. */ }
    }

    function release() {
        ignored.clear();
        stopTracking();
    }

    function updateDeflection(g, clientX, clientY, fromMove) {
        const offX = clientX - g.cx;
        const offY = clientY - g.cy;
        const v = computeJoystickVelocity(
            offX,
            offY,
            g.maxRadius,
            currentVideoWidth(),
            JOYSTICK_DEADZONE_RATIO,
            currentSensitivity()
        );
        const zoom = viewportState.get(getVideo?.())?.zoom || 1;
        g.vx = v.vx / zoom;
        g.vy = v.vy / zoom;
        g.activeZone = v.active;
        if (fromMove && v.active) {
            g.armed = true;
        }
        if (!v.active) {
            g.remX = 0;
            g.remY = 0;
        }
        applyKnobVisual(g.itemEl, v.knobX, v.knobY, v.norm);
    }

    function tick(now) {
        const g = active;
        if (!g) return;
        g.rafId = 0;
        if (isEditing()) {
            release();
            return;
        }
        if (!g.preview) {
            const status = typeof getStatus === 'function' ? getStatus() : {usable: false, relativePointer: false};
            if (!status.usable || status.relativePointer !== true) {
                release();
                return;
            }
        }

        const dt = Math.max(4, Math.min(48, now - g.lastFrame));
        g.lastFrame = now;

        if (!g.armed && g.activeZone && now - g.downAt >= JOYSTICK_HOLD_ARM_MS) {
            g.armed = true;
        }

        if (g.armed && g.activeZone && (g.vx !== 0 || g.vy !== 0)) {
            const fx = g.vx * (dt / 1000) + g.remX;
            const fy = g.vy * (dt / 1000) + g.remY;
            const stepX = Math.max(-MAX_POINTER_DELTA, Math.min(MAX_POINTER_DELTA, Math.trunc(fx)));
            const stepY = Math.max(-MAX_POINTER_DELTA, Math.min(MAX_POINTER_DELTA, Math.trunc(fy)));
            const nextRemX = fx - stepX;
            const nextRemY = fy - stepY;

            if (stepX !== 0 || stepY !== 0) {
                if (g.preview) {
                    g.remX = nextRemX;
                    g.remY = nextRemY;
                    g.totalDx += stepX;
                    g.totalDy += stepY;
                    if (typeof callbacks.onPreviewDelta === 'function') {
                        callbacks.onPreviewDelta(stepX, stepY, g.totalDx, g.totalDy);
                    }
                } else {
                    const ok = sendDelta(stepX, stepY);
                    if (ok) {
                        g.remX = nextRemX;
                        g.remY = nextRemY;
                        g.totalDx += stepX;
                        g.totalDy += stepY;
                    } else {
                        // Shed stale relative motion immediately under backpressure/drop; never queue or replay later.
                        g.remX = 0;
                        g.remY = 0;
                    }
                }
            } else {
                g.remX = nextRemX;
                g.remY = nextRemY;
            }
        } else {
            g.remX = 0;
            g.remY = 0;
        }

        if (active === g) {
            g.rafId = requestAnimationFrame(tick);
        }
    }

    overlay.addEventListener('pointerdown', e => {
        if (isEditing()) return;
        const target = e.target instanceof Element ? e.target : null;
        const itemEl = target?.closest('.pad-item[data-kind="touchpad"]');
        if (!itemEl) return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;

        const status = typeof getStatus === 'function' ? getStatus() : {usable: false, relativePointer: false, preview: false};
        if (!status.preview) {
            if (!status.usable) return;
            if (status.relativePointer !== true) {
                // Old host without relativePointer capability: never silently fall back to absolute pointer.
                e.preventDefault();
                e.stopPropagation();
                if (typeof callbacks.onUnsupported === 'function') {
                    callbacks.onUnsupported(status.relativePointer);
                }
                return;
            }
        }

        if (active !== null) {
            // Secondary finger landing on the joystick must not jump or hijack active tracking.
            ignored.add(e.pointerId);
            e.preventDefault();
            e.stopPropagation();
            return;
        }

        const rect = itemEl.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const maxRadius = Math.max(12, Math.min(rect.width, rect.height) * 0.34);
        const now = performance.now();

        const g = {
            pointerId: e.pointerId,
            itemEl,
            cx,
            cy,
            maxRadius,
            downAt: now,
            lastFrame: now,
            vx: 0,
            vy: 0,
            activeZone: false,
            armed: false,
            remX: 0,
            remY: 0,
            totalDx: 0,
            totalDy: 0,
            rafId: 0,
            preview: Boolean(status.preview),
        };
        active = g;
        itemEl.classList.add('is-tracking');
        updateDeflection(g, e.clientX, e.clientY, false);
        try { itemEl.setPointerCapture(e.pointerId); } catch { /* Synthetic event. */ }
        g.rafId = requestAnimationFrame(tick);
        e.preventDefault();
        e.stopPropagation();
    });

    window.addEventListener('pointermove', e => {
        if (ignored.has(e.pointerId)) {
            e.preventDefault();
            return;
        }
        if (!active || e.pointerId !== active.pointerId) return;
        if (isEditing()) {
            release();
            return;
        }
        updateDeflection(active, e.clientX, e.clientY, true);
        e.preventDefault();
    });

    function onEnd(e) {
        if (ignored.delete(e.pointerId)) return;
        if (!active || e.pointerId !== active.pointerId) return;
        stopTracking();
    }

    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
        window.addEventListener(ev, onEnd, true);
    }
    window.addEventListener('blur', release);
    window.addEventListener('folddesk:orientation', release);
    window.addEventListener('folddesk:session-end', release);
    window.addEventListener('folddesk:edit-mode', e => { if (e?.detail?.editing) release(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) release(); });
    return release;
}

// Pointer input holds individual overlay keys until lift.
// Left stays down while the thumb drags or a second finger glides.
// A dedicated wheel separates scroll from right click without changing old layouts.
export function holdOverlayKeys(layout, send, usable, opts = {}) {
    const overlay = document.getElementById('key-overlay'), held = new Map(), counts = new Map(), suppress = new WeakMap();
    const LEFT_DRAG_DEADZONE_PX = 5;
    const LEFT_DRAG_MAX_RADIUS = 114;
    const RIGHT_WHEEL_DEADZONE_PX = 15;
    const RIGHT_WHEEL_REPEAT_PX = 54;
    const WHEEL_PITCH = 23;
    const scrollKey = code => code === 'MouseRight' || code === 'MouseWheel';

    function transmit(code, down) {
        const m = {MouseLeft: 'left', MouseRight: 'right'}[code];
        return send(m ? {type: 'button', button: m, down} : {type: 'key', code, down});
    }

    function currentVideoWidth() {
        const video = typeof opts.getVideo === 'function' ? opts.getVideo() : null;
        const vw = video ? (video.videoWidth || Number(video.dataset?.nativeWidth) || 0) : 0;
        return vw > 0 ? vw : 1920;
    }

    function canRelative() {
        return typeof opts.getRelativeSupport === 'function' ? opts.getRelativeSupport() === true : false;
    }

    function currentSensitivity() {
        return typeof opts.getSensitivity === 'function'
            ? clampJoystickSensitivity(opts.getSensitivity())
            : readJoystickSensitivity();
    }

    function applyMousePuck(itemEl, x, y) {
        if (!itemEl) return;
        itemEl.style.setProperty('--puck-x', `${x.toFixed(1)}px`);
        itemEl.style.setProperty('--puck-y', `${y.toFixed(1)}px`);
    }

    function stopItemLoop(item) {
        if (item.rafId) {
            cancelAnimationFrame(item.rafId);
            item.rafId = 0;
        }
        if (item.itemEl) {
            delete item.itemEl.dataset.mouseGesture;
            delete item.itemEl.dataset.reaching;
            item.itemEl.classList.remove('is-puck-moving', 'is-pressed');
            applyMousePuck(item.itemEl, 0, 0);
        }
    }

    // Optional continuation only after a deliberate pause beyond the rim.
    function dragBy(item, x, y) {
        const fx = x + item.remX, fy = y + item.remY;
        const dx = Math.max(-MAX_POINTER_DELTA, Math.min(MAX_POINTER_DELTA, Math.trunc(fx)));
        const dy = Math.max(-MAX_POINTER_DELTA, Math.min(MAX_POINTER_DELTA, Math.trunc(fy)));
        const ok = (!dx && !dy) || send({type: 'pointerDelta', dx, dy});
        item.remX = ok ? fx - Math.trunc(fx) : 0;
        item.remY = ok ? fy - Math.trunc(fy) : 0;
    }

    function tickLeftDrag(pointerId) {
        const item = held.get(pointerId);
        if (!item || item.code !== 'MouseLeft') return;
        item.rafId = 0;
        if (!usable() || document.getElementById('app').dataset.editing === 'true' || !canRelative()) {
            stopItemLoop(item);
            return;
        }
        const now = performance.now();
        const dt = Math.max(0, Math.min(36, now - item.lastFrame));
        item.lastFrame = now;
        if (now < item.reachAt && (item.vx || item.vy)) {
            item.rafId = requestAnimationFrame(() => tickLeftDrag(pointerId));
            return;
        }
        if (item.dragging && (item.vx !== 0 || item.vy !== 0)) {
            if (item.itemEl) item.itemEl.dataset.reaching = 'true';
            dragBy(item, item.vx * dt / 1000, item.vy * dt / 1000);
            item.rafId = requestAnimationFrame(() => tickLeftDrag(pointerId));
        }
    }

    function tickRightWheel(pointerId) {
        const item = held.get(pointerId);
        if (!item || item.code !== 'MouseRight') return;
        item.rafId = 0;
        if (!usable() || document.getElementById('app').dataset.editing === 'true') {
            stopItemLoop(item);
            return;
        }
        if (item.dir !== 0 && item.rateHz > 0) {
            const now = performance.now();
            if (now >= item.nextTickAt) {
                send({type: 'wheel', delta: item.dir});
                item.nextTickAt = now + (1000 / item.rateHz);
            }
            item.rafId = requestAnimationFrame(() => tickRightWheel(pointerId));
        }
    }

    function up(e) {
        const item = held.get(e.pointerId);
        if (!item) return;
        const normal = e.type === 'pointerup' && usable() &&
            document.getElementById('app').dataset.editing !== 'true';
        if (normal && item.code === 'MouseLeft' && item.dragging && canRelative()) {
            followFinger(item, e, 0, send);
        }
        held.delete(e.pointerId);
        stopItemLoop(item);
        suppress.set(item.button, e.type === 'pointerup' ? performance.now() + 600 : Infinity);

        if (scrollKey(item.code)) {
            if (!normal || item.scrolled || item.cancelled ||
                Math.abs(e.clientX - item.startX) >= item.cancelX ||
                Math.abs(e.clientY - item.startY) >= item.threshold) return;
            if (item.code === 'MouseWheel') {
                const direction = Math.sign(item.centerY - item.startY);
                if (direction && Math.abs(item.centerY - item.startY) > item.tapCenter) {
                    if (send({type:'wheel', delta:direction})) hapticPulse(4);
                }
            } else if (transmit('MouseRight', true)) {
                transmit('MouseRight', false);
                window.dispatchEvent(new CustomEvent('folddesk:key-sent', {detail: {index: item.index}}));
            }
            return;
        }

        const remaining = (counts.get(item.code) || 1) - 1;
        if (remaining) counts.set(item.code, remaining);
        else { counts.delete(item.code); transmit(item.code, false); }
    }

    overlay.addEventListener('pointerdown', e => {
        if (!usable() || document.getElementById('app').dataset.editing === 'true') return;
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.pointerType !== 'mouse' && e.button !== 0 && e.button !== -1) return;
        const button = e.target.closest('.pad-btn');
        if (!button || button.disabled || held.has(e.pointerId)) return;
        const index = Number(button.dataset.index);
        const item = layout()[index];
        if (!item || item.keys.length !== 1) return;
        const code = item.keys[0];
        if (NON_HOLDABLE_ACTIONS.has(code)) return;
        suppress.delete(button);
        const itemEl = button.closest('.pad-item');

        if (scrollKey(code)) {
            const wheel = code === 'MouseWheel';
            const separate = wheel || layout().some(it => it.keys[0] === 'MouseWheel');
            const rect = button.getBoundingClientRect();
            held.set(e.pointerId, {
                wheel, allowScroll: wheel || !separate,
                threshold: wheel ? 8 : RIGHT_WHEEL_DEADZONE_PX,
                centerY: rect.top + rect.height/2, tapCenter: rect.height*.11,
                button, itemEl, index, code,
                startX: e.clientX, startY: e.clientY,
                scrolled: false, cancelled: false, cancelX: Math.max(17, button.offsetWidth * .42),
                rest: 0, previousY: 0, dir: 0, rateHz: 0, nextTickAt: 0, rafId: 0,
                travel: Math.max(6, (itemEl?.offsetHeight || 60) * .22),
            });
            e.preventDefault();
            try { button.setPointerCapture(e.pointerId); } catch { /* Synthetic event. */ }
            return;
        }

        const count = counts.get(code) || 0;
        if (!count && !transmit(code, true)) return;
        counts.set(code, count + 1);
        if (code === 'MouseLeft') opts.onLeftDown?.();
        held.set(e.pointerId, {
            button, itemEl, index, code,
            startX: e.clientX, startY: e.clientY,
            vx: 0, vy: 0, dragging: false, remX: 0, remY: 0, rafId: 0, lastFrame: performance.now(),
            lastTime: e.timeStamp, lastX: e.clientX, lastY: e.clientY,
            reach: code === 'MouseLeft' && dragReachEnabled(),
            scale: code === 'MouseLeft' ? motionScale(opts.getVideo?.(), currentSensitivity()) : 1,
            travel: Math.max(6, (itemEl?.offsetWidth || 60) * .22),
            sensitivity: code === 'MouseLeft' ? currentSensitivity() : 1,
            width: code === 'MouseLeft' ? currentVideoWidth() : 0,
        });
        e.preventDefault();
        try { button.setPointerCapture(e.pointerId); } catch { /* Synthetic event. */ }
        window.dispatchEvent(new CustomEvent('folddesk:key-sent', {detail: {index}}));
    });

    window.addEventListener('pointermove', e => {
        const item = held.get(e.pointerId);
        if (!item) return;
        if (!usable() || document.getElementById('app').dataset.editing === 'true') return;

        if (item.code === 'MouseLeft') {
            const offX = e.clientX - item.startX;
            const offY = e.clientY - item.startY;
            const dist = Math.hypot(offX, offY);
            if (!item.dragging && dist <= LEFT_DRAG_DEADZONE_PX) return;
            if (!canRelative()) return;
            if (!item.dragging) {
                item.dragging = true;
                if (item.itemEl) {
                    item.itemEl.dataset.mouseGesture = 'drag';
                    item.itemEl.classList.add('is-puck-moving');
                }
            }
            const factor = Math.min(.5, item.travel / Math.max(dist, 1));
            applyMousePuck(item.itemEl, offX * factor, offY * factor);
            const moved = followFinger(item, e, item.moving ? 0 : LEFT_DRAG_DEADZONE_PX, send);
            if (item.reach && moved) {
                const zoom = viewportState.get(opts.getVideo?.())?.zoom || 1;
                const v = computeJoystickVelocity(offX, offY, LEFT_DRAG_MAX_RADIUS, item.width, .4, item.sensitivity);
                // Leaving the outer zone or pulling back stops the motor immediately.
                const retreat = item.reachRadius && dist < item.reachRadius-4;
                const armed = dist >= 72 && !retreat;
                if (!armed || !item.reachRadius || Math.hypot(offX-item.reachX,offY-item.reachY)>5) {
                    item.reachX = offX;
                    item.reachY = offY;
                    item.reachRadius = armed ? dist : 0;
                    item.reachAt = performance.now() + 300;
                    if (item.itemEl) delete item.itemEl.dataset.reaching;
                }
                item.vx = armed ? v.vx / zoom : 0;
                item.vy = armed ? v.vy / zoom : 0;
                if (armed && !item.rafId) {
                    item.lastFrame = performance.now();
                    item.rafId = requestAnimationFrame(() => tickLeftDrag(e.pointerId));
                }
            }
            e.preventDefault();
            return;
        }

        if (!scrollKey(item.code) || item.cancelled) return;
        const dy = e.clientY - item.startY;
        const lateral = Math.abs(e.clientX - item.startX);
        const distance = Math.abs(dy);
        const first = !item.scrolled;
        if (first) {
            if ((lateral >= item.cancelX && lateral >= distance) ||
                (!item.allowScroll && distance >= item.threshold)) {
                item.cancelled = true;
                item.itemEl?.classList.remove('is-pressed');
                return;
            }
            if (!item.allowScroll || distance < item.threshold || distance < lateral) return;
            item.scrolled = true;
            item.previousY = Math.sign(dy)*item.threshold;
            item.rest = Math.sign(dy)*WHEEL_PITCH;
        }
        const moveY = dy - item.previousY;
        item.previousY = dy;
        // Accumulate travel, not a count of touch events. One slow stroke and
        // the same stroke sampled at 120 Hz must scroll equally far.
        if (moveY && moveY * item.rest < 0) item.rest = 0;
        item.rest += moveY;
        const steps = Math.trunc(item.rest / WHEEL_PITCH);
        if (steps) {
            const delta = Math.max(-8, Math.min(8, -steps));
            item.rest -= steps*WHEEL_PITCH;
            if (send({type:'wheel', delta}) && first) hapticPulse(4);
            item.itemEl?.classList.add('is-puck-moving');
            if (item.itemEl) item.itemEl.dataset.mouseGesture = delta > 0 ? 'wheel-up' : 'wheel-down';
        }
        applyMousePuck(item.itemEl, 0, Math.max(-item.travel, Math.min(item.travel, dy * .45)));
        // Dedicated wheel always stops with the finger. Legacy right-key
        // scrolling can still repeat on a sustained outward hold.
        const returning = moveY * dy < 0 && Math.abs(moveY)>2;
        const dir = !item.wheel && distance >= RIGHT_WHEEL_REPEAT_PX && !returning ? -Math.sign(dy) : 0;
        if (dir && (dir !== item.dir || Math.abs(moveY)>2)) item.nextTickAt = performance.now() + 330;
        item.dir = dir;
        item.rateHz = 3 + 6 * unit((distance - RIGHT_WHEEL_REPEAT_PX) / 72);
        if (dir && !item.rafId) item.rafId = requestAnimationFrame(() => tickRightWheel(e.pointerId));
        e.preventDefault();
    }, true);

    overlay.addEventListener('click', e => {
        const button = e.target.closest('.pad-btn');
        if (e.isTrusted && e.detail === 0 && !e.pointerType && !e.sourceCapabilities?.firesTouchEvents) return;
        if (button && (suppress.get(button) || 0) >= performance.now()) {
            suppress.delete(button); e.stopImmediatePropagation(); e.preventDefault();
        }
    }, true);
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) window.addEventListener(event, up, true);
    function clear() {
        for (const item of held.values()) {
            stopItemLoop(item);
            suppress.set(item.button, Infinity);
        }
        if (counts.size) send({type: 'release'});
        held.clear(); counts.clear();
    }
    window.addEventListener('blur', clear);
    window.addEventListener('resize', clear);
    window.addEventListener('folddesk:session-end', clear);
    window.addEventListener('folddesk:orientation', clear);
    window.addEventListener('folddesk:edit-mode', e => { if (e?.detail?.editing) clear(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
    clear.leftHeld = () => counts.has('MouseLeft');
    return clear;
}
