// The trusted bundled document can request these operations. Java owns the paired identity.
let next = 0;
const requests = new Map();
window.foldDeskNativeReply = (id, data, error, code) => {
    const entry = requests.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    requests.delete(id);
    if (!error) { entry.resolve(data); return; }
    const reason = new Error(error);
    if (code === 'session_busy' || code === 'policy') reason.code = code;
    entry.reject(reason);
};
export function nativeCall(op, args = {}) {
    return new Promise((resolve, reject) => {
        if (!window.FoldDeskNative) { reject(new Error('请在 Fold Desk 手机应用内打开')); return; }
        const id = ++next;
        // A person may spend time searching their gallery or framing the QR. The private
        // scanner returns exactly once on success, system cancellation, or camera failure.
        const timer = op === 'scan' || op === 'layoutFile' ? null : setTimeout(() => {
            requests.delete(id); reject(new Error(op === 'micPermit' ? '麦克风授权已超时' : '电脑或系统响应超时，请重新连接'));
        }, op === 'wake' ? 140000 : op === 'imageSendVideo' ? 3650000 : op === 'micPermit' ? 120000 : op === 'imageSend' ? 70000 : op === 'offer' ? 48000 : op === 'keyboard' ? 2000 : 35000);
        requests.set(id,{resolve,reject,timer});
        try { window.FoldDeskNative.call(id,op,JSON.stringify(args)); }
        catch (err) { clearTimeout(timer); requests.delete(id); reject(err); }
    });
}

// Optional native WebView IME bridge contract:
//   op: "keyboard", args: { show: boolean }
//   reply: { shown: boolean } (gracefully ignored if native side has not wired it yet)
export function requestNativeKeyboard(show) {
    if (!window.FoldDeskNative) return Promise.resolve({supported: false, shown: false});
    return nativeCall('keyboard', {show: Boolean(show)})
        .then(res => ({supported: true, shown: Boolean(res && res.shown !== false)}))
        .catch(() => ({supported: false, shown: false}));
}
