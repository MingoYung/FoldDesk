/* Fold Desk 0.6.4 — Desktop UI Harness Notice Guide Module
 * Standalone, zero edits to app.js/styles.css. Uses strictly DOM API + textContent
 * and consumes the exact Chinese instructions generated from folddesk-notify.exe.
 */
(function () {
  'use strict';

  var fallbackData = window.FOLD_DESK_HARNESS_GUIDE || {};
  var liveGuideText = typeof fallbackData.text === 'string' ? fallbackData.text : '';
  var liveCliPath = typeof fallbackData.defaultCliPath === 'string'
    ? fallbackData.defaultCliPath
    : 'C:\\Program Files\\FoldDesk\\folddesk-notify.exe';
  var previewOpen = false;
  var localToastTimer = 0;

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      var keys = Object.keys(attrs);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var val = attrs[key];
        if (val === undefined || val === null || val === false) continue;
        if (key === 'className') node.className = val;
        else if (key === 'text') node.textContent = String(val);
        else if (key === 'hidden') node.hidden = Boolean(val);
        else node.setAttribute(key, val === true ? '' : String(val));
      }
    }
    if (Array.isArray(children)) {
      for (var j = 0; j < children.length; j++) {
        var child = children[j];
        if (child === null || child === undefined || child === false) continue;
        node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    }
    return node;
  }

  function showLocalToast(message, isError) {
    var toast = document.getElementById('toast');
    if (!toast || !message) return;
    window.clearTimeout(localToastTimer);
    toast.textContent = message;
    toast.setAttribute('data-error', isError ? 'true' : 'false');
    toast.hidden = false;
    localToastTimer = window.setTimeout(function () {
      toast.hidden = true;
      toast.textContent = '';
      toast.removeAttribute('data-error');
    }, 3200);
  }

  function postNativeCopy() {
    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
      try {
        window.chrome.webview.postMessage({ action: 'copyHarnessGuide' });
        return true;
      } catch (_err) {
        return false;
      }
    }
    return false;
  }

  function copyViaDom(text) {
    if (!text) return false;
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    area.style.top = '0';
    area.style.opacity = '0';
    document.body.appendChild(area);
    var ok = false;
    try {
      area.focus();
      area.select();
      area.setSelectionRange(0, text.length);
      ok = Boolean(document.execCommand && document.execCommand('copy'));
    } catch (_err) {
      ok = false;
    } finally {
      document.body.removeChild(area);
    }
    return ok;
  }

  function copyGuide() {
    var nativeSent = postNativeCopy();
    var domCopied = copyViaDom(liveGuideText);
    if (domCopied || nativeSent) {
      showLocalToast('已复制 Harness 接入指令，可直接粘贴给新 Harness', false);
    } else {
      showLocalToast('未能自动写入剪贴板，请展开下方预览手动复制', true);
    }
  }

  function mount() {
    if (!liveGuideText) return;

    // 1) Quick action button in the PC card on 「全部设备」
    var pcCardActions = document.getElementById('pc-overflow');
    if (pcCardActions && !document.getElementById('pc-copy-harness-btn')) {
      var quickCopyBtn = el('button', {
        id: 'pc-copy-harness-btn',
        type: 'button',
        className: 'btn btn-ghost',
        text: '复制 Harness 接入指令',
      });
      quickCopyBtn.addEventListener('click', copyGuide);
      pcCardActions.appendChild(quickCopyBtn);
      var more = document.getElementById('pc-extra');
      var trigger = more.querySelector('summary');
      more.hidden = false;
      function close(returnFocus) {
        if (!more.open) return;
        more.open = false;
        if (returnFocus) trigger.focus();
      }
      quickCopyBtn.addEventListener('click', function () { close(true); });
      document.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(true); });
      function dismiss(e) { if (!more.contains(e.target)) close(false); }
      document.addEventListener('pointerdown', dismiss);
      document.addEventListener('focusin', dismiss);
    }

    // 2) Full Harness notification card inside 「网络与设置」
    var settingsStack = document.querySelector('#view-settings .settings-stack');
    if (!settingsStack || document.getElementById('harness-notice-card')) return;

    var cliPathEl = el('span', { className: 'summary-value mono', id: 'harness-cli-path', text: liveCliPath });
    var copyBtn = el('button', {
      id: 'harness-copy-guide-btn',
      type: 'button',
      className: 'btn btn-primary',
      text: '复制 Harness 接入指令',
    });
    var toggleBtn = el('button', {
      id: 'harness-toggle-preview-btn',
      type: 'button',
      className: 'btn btn-surface',
      'aria-expanded': 'false',
      'aria-controls': 'harness-guide-preview',
      text: '展开完整指令预览',
    });
    var previewCode = el('pre', {
      id: 'harness-guide-preview',
      className: 'mono',
      hidden: true,
      text: liveGuideText,
    });
    previewCode.style.margin = '12px 0 0';
    previewCode.style.padding = '12px 14px';
    previewCode.style.borderRadius = '10px';
    previewCode.style.background = 'rgba(8, 12, 20, 0.72)';
    previewCode.style.border = '1px solid rgba(255, 255, 255, 0.08)';
    previewCode.style.fontSize = '12px';
    previewCode.style.lineHeight = '1.55';
    previewCode.style.whiteSpace = 'pre-wrap';
    previewCode.style.wordBreak = 'break-word';
    previewCode.style.maxHeight = '320px';
    previewCode.style.overflow = 'auto';
    previewCode.style.userSelect = 'text';

    copyBtn.addEventListener('click', copyGuide);
    toggleBtn.addEventListener('click', function () {
      previewOpen = !previewOpen;
      previewCode.hidden = !previewOpen;
      toggleBtn.setAttribute('aria-expanded', previewOpen ? 'true' : 'false');
      toggleBtn.textContent = previewOpen ? '收起完整指令预览' : '展开完整指令预览';
    });

    var card = el('section', {
      id: 'harness-notice-card',
      className: 'panel-card',
      'aria-labelledby': 'harness-notice-title',
    }, [
      el('div', { className: 'panel-head' }, [
        el('div', { className: 'panel-head-copy' }, [
          el('h2', { id: 'harness-notice-title', className: 'panel-title', text: 'Harness 手机任务进度通知' }),
          el('p', {
            className: 'panel-desc',
            text: '供本机任何可执行命令的 Harness 通过当前登录用户受保护命名管道向已配对手机发送纯文本进度通知；免 MCP、免额外账号、不开放网络端口。',
          }),
        ]),
        el('span', { className: 'pill-badge', 'data-tone': 'sapphire' }, [
          el('span', { className: 'pill-dot', 'aria-hidden': 'true' }),
          el('span', { text: '本机 CLI' }),
        ]),
      ]),
      el('div', { className: 'summary-grid' }, [
        el('div', { className: 'summary-item' }, [
          el('div', { className: 'summary-item-head' }, [
            el('span', { className: 'summary-label', text: 'CLI 可执行文件位置' }),
          ]),
          cliPathEl,
        ]),
        el('div', { className: 'summary-item' }, [
          el('div', { className: 'summary-item-head' }, [
            el('span', { className: 'summary-label', text: '传输与权限边界' }),
          ]),
          el('span', {
            className: 'summary-value',
            text: '仅当前 Windows 用户私有管道 · 纯文本 · 复用手机固定证书通道',
          }),
        ]),
      ]),
      el('div', { className: 'setting-row' }, [
        el('div', { className: 'setting-copy' }, [
          el('span', { className: 'setting-title', text: '复制给新 Harness 的完整中文接入指令' }),
          el('p', {
            className: 'setting-desc',
            text: '内容由 folddesk-notify.exe 实现直接生成，包含实际命令路径、示例、退出码（区分 0 手机确认与 10 仅电脑入队）、阶段进度与故障排查。',
          }),
        ]),
        el('div', { className: 'setting-row-actions' }, [copyBtn, toggleBtn]),
      ]),
      previewCode,
    ]);

    settingsStack.appendChild(card);

    // Optional live refresh if DesktopWindow sends runtime harnessGuide / harnessCliPath in state.
    if (window.chrome && window.chrome.webview && typeof window.chrome.webview.addEventListener === 'function') {
      window.chrome.webview.addEventListener('message', function (event) {
        var payload = event ? event.data : null;
        if (typeof payload === 'string') {
          try { payload = JSON.parse(payload); } catch (_err) { return; }
        }
        if (!payload || typeof payload !== 'object') return;
        if (typeof payload.harnessGuide === 'string' && payload.harnessGuide.trim() && payload.harnessGuide !== liveGuideText) {
          liveGuideText = payload.harnessGuide;
          previewCode.textContent = liveGuideText;
        }
        if (typeof payload.harnessCliPath === 'string' && payload.harnessCliPath.trim() && payload.harnessCliPath.trim() !== liveCliPath) {
          liveCliPath = payload.harnessCliPath.trim();
          cliPathEl.textContent = liveCliPath;
        }
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount);
  } else {
    mount();
  }
})();
