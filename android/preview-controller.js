// Android's standalone preview has no transport or credential implementation.
// Keyboard definitions and persisted layout formats are shared with the web app.
import {defaults, keyChoices, keyById, validChord} from './keys.js';
import {readLayout, saveLayout, getOrientation, setOrientation as persistOrientation} from './preferences.js';

export function createController(screen, onState) {
    function notify(message) {
        onState({status: 'preview', message});
        window.foldDeskPreviewReady = true;
    }
    function connect() { notify('点一个常用键，在这里核对组合键。'); }
    function setOrientation(mode) {
        persistOrientation(mode);
        document.title = 'FoldDesk/2/ready/' + mode;
    }
    function sendKeys(keys) {
        if (!validChord(keys)) return false;
        if (keys[0] === 'MouseMove' || keys[0] === 'VirtualKeyboard' || keys[0] === 'PhoneImage' || keys[0] === 'DesktopRecord') return false;
        notify(keys.map(id => keyById(id).label).join(' + '));
        return true;
    }
    function sendRelative(dx, dy) {
        if (!Number.isInteger(dx) || !Number.isInteger(dy)) return false;
        const sx = dx >= 0 ? `+${dx}` : `${dx}`;
        const sy = dy >= 0 ? `+${dy}` : `${dy}`;
        notify(`鼠标移动 · 相对 ΔX ${sx}, ΔY ${sy}`);
        return true;
    }
    function toggleKeyboard() {
        notify('键盘（连接电脑后唤出中文输入法与组合键）');
        return true;
    }
    function mouse(button) {
        if (button !== 'left' && button !== 'right') return false;
        notify(button === 'left' ? '鼠标左键' : '鼠标右键');
        return true;
    }
    Promise.resolve().then(connect);
    return {connect, disconnect: connect, credential: () => false, sendKeys, sendRelative,
        getRelativeSupport: () => true, toggleKeyboard, isKeyboardOpen: () => false, mouse, readLayout,
        saveLayout, getOrientation, setOrientation, keyChoices, defaults};
}
