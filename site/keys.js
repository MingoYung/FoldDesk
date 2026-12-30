import Key from './vendor/novnc/core/input/keysym.js';

const keys = new Map();
function define(id, label, keysym) {
    keys.set(id, {id, label, keysym});
}

for (const [id, label, symbol] of [
    ['ControlLeft', 'Ctrl', 'Control_L'], ['ShiftLeft', 'Shift', 'Shift_L'],
    ['AltLeft', 'Alt', 'Alt_L'], ['MetaLeft', 'Win', 'Super_L'],
    ['Escape', 'Esc', 'Escape'], ['Tab', 'Tab', 'Tab'], ['Enter', 'Enter', 'Return'],
    ['Space', '空格', 'space'], ['Backspace', '退格', 'BackSpace'], ['Delete', 'Del', 'Delete'],
    ['ArrowUp', '↑', 'Up'], ['ArrowLeft', '←', 'Left'], ['ArrowDown', '↓', 'Down'],
    ['ArrowRight', '→', 'Right'], ['Home', 'Home', 'Home'], ['End', 'End', 'End'],
    ['PageUp', 'PgUp', 'Page_Up'], ['PageDown', 'PgDn', 'Page_Down'],
    ['Insert', 'Ins', 'Insert'], ['PrintScreen', 'PrtSc', 'Print'],
    ['CapsLock', 'Caps Lock', 'Caps_Lock'],
]) define(id, label, Key['XK_' + symbol]);

for (const char of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') define('Key' + char, char, char.toLowerCase().charCodeAt(0));
for (const digit of '0123456789') define('Digit' + digit, digit, digit.charCodeAt(0));
for (let i = 1; i <= 12; i++) define('F' + i, 'F' + i, Key['XK_F' + i]);
for (const [id, char] of Object.entries({
    Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\',
    Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backquote: '`',
})) define(id, char, char.charCodeAt(0));

export const keyChoices = [...keys.values()].map(({id, label}) => ({id, label}));
const mouseChoices = [
    {id: 'MouseLeft', label: '鼠标左键'}, {id: 'MouseRight', label: '鼠标右键'},
    {id: 'MouseWheel', label: '鼠标滚轮'},
];
const screenActionChoices = [
    {id: 'MouseMove', label: '鼠标移动'}, {id: 'VirtualKeyboard', label: '键盘'}, {id: 'PhoneImage', label: '图片视频'}, {id: 'DesktopRecord', label: '录屏'},
];
keyChoices.push(...mouseChoices, ...screenActionChoices);
export const keyById = id =>
    keys.get(id) ||
    mouseChoices.find(item => item.id === id) ||
    screenActionChoices.find(item => item.id === id);
export const defaults = [
    {label: '复制', keys: ['ControlLeft', 'KeyC']}, {label: '粘贴', keys: ['ControlLeft', 'KeyV']},
    {label: '撤销', keys: ['ControlLeft', 'KeyZ']}, {label: '全选', keys: ['ControlLeft', 'KeyA']},
    {label: '截图', keys: ['MetaLeft', 'ShiftLeft', 'KeyS']}, {label: 'Esc', keys: ['Escape']},
    {label: 'Enter', keys: ['Enter']}, {label: '空格', keys: ['Space']},
    {label: '退格', keys: ['Backspace']}, {label: 'Del', keys: ['Delete']},
    {label: '任务管理器', keys: ['ControlLeft', 'ShiftLeft', 'Escape']},
];

export function validChord(chord) {
    if (Array.isArray(chord) && chord.length === 1 && (
        mouseChoices.some(choice => choice.id === chord[0]) ||
        screenActionChoices.some(choice => choice.id === chord[0])
    )) return true;
    return Array.isArray(chord) && chord.length >= 1 && chord.length <= 4
        && new Set(chord).size === chord.length && chord.every(id => keys.has(id));
}

export function validateLayout(layout) {
    if (!Array.isArray(layout) || layout.length > 80) throw new Error('最多可放置 80 个按键');
    return layout.map(item => {
        if (typeof item?.label !== 'string' || !item.label.trim() || item.label.trim().length > 24)
            throw new Error('键名应为 1 至 24 个字符');
        if (!validChord(item.keys)) throw new Error('每个按键可绑定 1 至 4 个不同的键');
        const key = {label: item.label.trim(), keys: [...item.keys]};
        if (Number.isFinite(item.position?.x) && Number.isFinite(item.position?.y)) {
            key.position = {
                x: Math.max(0, Math.min(1, item.position.x)),
                y: Math.max(0, Math.min(1, item.position.y)),
            };
        }
        if (Number.isFinite(item.size)) key.size = Math.max(24, Math.min(180, item.size));
        if (Number.isFinite(item.opacity)) key.opacity = Math.max(0, Math.min(1, item.opacity));
        return key;
    });
}
