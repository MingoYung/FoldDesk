// Run as a classic script before the app. Keep this entry point parseable by ES5 engines.
(function () {
    'use strict';
    if (!window.queueMicrotask) window.queueMicrotask = function (fn) { Promise.resolve().then(fn); };
    if (!window.globalThis) window.globalThis = window;
    if (!Object.hasOwn) Object.hasOwn = function (obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    };
    if (!Element.prototype.replaceChildren) Element.prototype.replaceChildren = function () {
        while (this.firstChild) this.removeChild(this.firstChild);
        for (var i = 0; i < arguments.length; i++) {
            var node = arguments[i];
            this.appendChild(node instanceof Node ? node : document.createTextNode(String(node)));
        }
    };
    var dialogs = document.querySelectorAll('dialog');
    Array.prototype.forEach.call(dialogs, function (dialog) {
        if (typeof dialog.showModal === 'function') return;
        if (!('open' in dialog)) Object.defineProperty(dialog, 'open', {
            get: function () { return dialog.hasAttribute('open'); }
        });
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.showModal = function () {
            if (dialog.open) return;
            dialog.returnValue = '';
            dialog.setAttribute('open', '');
            dialog.classList.add('fd-fallback-dialog');
            document.body.classList.add('fd-modal-open');
        };
        dialog.close = function (value) {
            if (!dialog.open) return;
            if (value !== undefined) dialog.returnValue = String(value);
            dialog.removeAttribute('open');
            if (!document.querySelector('dialog[open]')) document.body.classList.remove('fd-modal-open');
            dialog.dispatchEvent(new Event('close'));
        };
    });
    window.foldDeskDismissDialog = function () {
        var modal = document.querySelector('dialog[open]');
        if (!modal) return false;
        var cancel = new Event('cancel', {cancelable: true});
        if (modal.dispatchEvent(cancel)) modal.close();
        return true;
    };
    window.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && document.querySelector('.fd-fallback-dialog[open]')) {
            if (window.foldDeskDismissDialog()) event.preventDefault();
        }
    });
}());
