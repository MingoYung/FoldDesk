const storageKey = 'FoldDesk.orientation.v1';
let currentDirection;
export function getOrientation() {
    try {
        const stored = localStorage.getItem(storageKey);
        if (stored === 'portrait' || stored === 'landscape') return stored;
    } catch { /* Session preference still works without persistent storage. */ }
    if (!currentDirection) {
        const view = window.parent === window ? window : window.parent;
        currentDirection = view.innerWidth > view.innerHeight ? 'landscape' : 'portrait';
        try { localStorage.setItem(storageKey, currentDirection); } catch { /* Use session value. */ }
    }
    return currentDirection;
}
export function setOrientation(mode) {
    if (!['portrait', 'landscape'].includes(mode)) throw new Error('请选择横屏或竖屏');
    currentDirection = mode;
    try { localStorage.setItem(storageKey, mode); } catch { /* Keep the choice for this session. */ }
    if (window.parent !== window) {
        window.parent.postMessage({type: 'FoldDesk.orientation', mode}, window.location.origin);
    }
}
