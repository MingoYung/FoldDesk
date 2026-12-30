import {scoped} from './form.js';
import {defaults, validateLayout} from './keys.js';

const layoutKey = 'FoldDesk.layout.v1';
export {getOrientation, setOrientation} from './orientation.js';

export function readLayout() {
    try {
        const saved = localStorage.getItem(scoped(layoutKey));
        if (saved !== null) return validateLayout(JSON.parse(saved));
    } catch { /* A damaged entry or blocked storage falls back to usable keys. */ }
    return validateLayout(defaults);
}
export function saveLayout(layout) {
    const valid = validateLayout(layout);
    localStorage.setItem(scoped(layoutKey), JSON.stringify(valid));
    return valid;
}
