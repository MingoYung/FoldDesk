import {glyph} from './glyph.js';
import {createDirectIme, committedText} from './live-ime.js';
// Fold Desk 0.6 Live Mode Panel
// Strictly independent DOM layer mounted onto desk.html; DOM API only, zero credential storage.
import {
  validateControlText,
  splitControlText,
  MAX_TEXT_CODE_POINTS,
  MAX_TEXT_JSON_BYTES,
  DEFAULT_JOYSTICK_SENSITIVITY,
  readJoystickSensitivity,
  saveJoystickSensitivity,
  dragReachEnabled,
  setDragReach,
} from './live-input.js';
import {readLayout} from './preferences.js';
import {mountNoticeCard} from './live-notice.js';
import {mountDesktopTools} from './live-desktop-tools.js';
import {mountPhoneImage} from './live-image.js';


const MIN_BITRATE_KBPS = 500;
const MAX_BITRATE_KBPS = 12000;

const VALID_STATUSES = new Set([
  'idle',
  'connecting',
  'connected',
  'error',
  'disconnected',
]);

const VALID_ROUTES = new Set([
  'pending',
  'direct',
  'blocked',
  'unknown',
]);

const BITRATE_PRESETS = [
  {kbps: 0, label: '自动', sub: '自适应'},
  {kbps: 500, label: '500', sub: '省流'},
  {kbps: 1500, label: '1500', sub: '均衡'},
  {kbps: 3000, label: '3000', sub: '清晰'},
  {kbps: 6000, label: '6000', sub: '高清'},
  {kbps: 10000, label: '10M', sub: '超清'},
  {kbps: 12000, label: '12M', sub: '极限'},
];

const IME_MODIFIERS = [
  {id: 'ControlLeft', label: 'Ctrl'},
  {id: 'ShiftLeft', label: 'Shift'},
  {id: 'AltLeft', label: 'Alt'},
  {id: 'MetaLeft', label: 'Win'},
];

const IME_QUICK_KEYS = [
  {label: 'Esc', keys: ['Escape'], combinable: true},
  {label: 'Tab', keys: ['Tab'], combinable: true},
  {label: '退格', keys: ['Backspace'], combinable: true},
  {label: '回车', keys: ['Enter'], combinable: true},
  {label: '复制', keys: ['ControlLeft', 'KeyC'], combinable: false},
  {label: '粘贴', keys: ['ControlLeft', 'KeyV'], combinable: false},
  {label: '撤销', keys: ['ControlLeft', 'KeyZ'], combinable: false},
  {label: '全选', keys: ['ControlLeft', 'KeyA'], combinable: false},
  {label: '保存', keys: ['ControlLeft', 'KeyS'], combinable: false},
  {label: '切窗', keys: ['AltLeft', 'Tab'], combinable: false},
  {label: '桌面', keys: ['MetaLeft', 'KeyD'], combinable: false},
  {label: 'Del', keys: ['Delete'], combinable: true},
  {label: '↑', keys: ['ArrowUp'], combinable: true},
  {label: '↓', keys: ['ArrowDown'], combinable: true},
  {label: '←', keys: ['ArrowLeft'], combinable: true},
  {label: '→', keys: ['ArrowRight'], combinable: true},
];

const ASCII_CHAR_TO_KEY_ID = {
  ' ': 'Space', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight',
  '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period',
  '/': 'Slash', '`': 'Backquote',
};
for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
  ASCII_CHAR_TO_KEY_ID[ch] = 'Key' + ch;
  ASCII_CHAR_TO_KEY_ID[ch.toLowerCase()] = 'Key' + ch;
}
for (const d of '0123456789') {
  ASCII_CHAR_TO_KEY_ID[d] = 'Digit' + d;
}

function isValidBitrateKbps(kbps) {
  return typeof kbps === 'number' && Number.isInteger(kbps) &&
    (kbps === 0 || (kbps >= MIN_BITRATE_KBPS && kbps <= MAX_BITRATE_KBPS));
}

const STATUS_META = {
  idle: {label: '待连接', tone: 'neutral'},
  connecting: {label: '连接中', tone: 'connecting'},
  connected: {label: '已连接', tone: 'connected'},
  disconnected: {label: '已断开', tone: 'neutral'},
  error: {label: '连接异常', tone: 'error'},
};

const ROUTE_META = {
  direct: {
    label: '已验证直连',
    short: '直连',
    tone: 'direct',
    detail: '已核验与电脑端的点对点直连，无中继转发。',
  },
  pending: {
    label: '直连核验中',
    short: '检测中',
    tone: 'pending',
    detail: '正在建立并核验点对点直连路径，不使用中继。',
  },
  blocked: {
    label: '直连受阻',
    short: '受阻',
    tone: 'blocked',
    detail: '未能建立直连（当前无中继回退），请检查网络环境或专线分流设置。',
  },
  unknown: {
    label: '路径待确认',
    short: '待确认',
    tone: 'neutral',
    detail: '无中继直连模式，连接建立后将显示已验证的直连状态。',
  },
};

// Consistent action copy shared across Landing Connection Page, Control Drawer, and Pairing Modal
const COPY_SCAN_CAMERA = '扫码连接电脑';
const COPY_SCAN_CAMERA_BUSY = '正在打开相机…';
const COPY_SCAN_IMAGE = '从图库选取二维码';
const COPY_SCAN_IMAGE_BUSY = '正在识别图片…';
const COPY_MANUAL_ENTRY = '手动输入配对信息';

const SENSITIVE_TEXT_PATTERNS = [
  /[0-9a-f]{24,}/i,
  /(?:[0-9a-f]{2}[:\s-]){8,}[0-9a-f]{2}/i,
  /[A-Za-z0-9+/_-]{32,}={0,2}/,
  /(?:token|secret|pairing[_-]?code|code|fingerprint|fp|bearer|auth|credential)\s*[:=]/i,
  /(?:folddesk:\/\/|https?:\/\/\S*[?#]\S*)/i,
];

let activeInstance = null;

// ---------------------------------------------------------------------------
// DOM & Formatting Helpers (strictly createElement / textContent only)
// ---------------------------------------------------------------------------

function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;
      if (key === 'className') {
        node.className = value;
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'hidden') {
        node.hidden = Boolean(value);
      } else if (key === 'disabled') {
        node.disabled = Boolean(value);
      } else if (key === 'value') {
        node.value = String(value);
      } else if (key === 'htmlFor') {
        node.htmlFor = String(value);
      } else {
        node.setAttribute(key, value === true ? '' : String(value));
      }
    }
  }
  if (Array.isArray(children)) {
    for (const child of children) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(
        child instanceof Node ? child : document.createTextNode(String(child))
      );
    }
  }
  return node;
}

function createLinkIcon(cls) { return glyph('wifi',cls,16); }
function createQrScanIcon(cls) { return glyph('qr',cls,18); }
function createImageIcon(cls) { return glyph('image',cls,18); }
function createChevronIcon(cls) { return glyph('chev',cls,16); }
function createCloseIcon(cls) { return glyph('x',cls,16); }
function createShieldIcon(cls) { return glyph('shield',cls,18); }
function createMicIcon(cls) { return glyph('mic',cls,18); }
function createTrafficIcon(cls) { return glyph('rates',cls,18); }
function createBitrateIcon(cls) { return glyph('speed',cls,18); }
function createHostIcon(cls) { return glyph('monitor',cls,18); }
function createFoldMarkIcon(cls) { return glyph('fold',cls,20); }
function createTouchpadIcon(cls) { return glyph('pointer',cls,18); }
function createKeyboardIcon(cls) { return glyph('kbd',cls,18); }

function safeNullableNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function safeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function safeTrim(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function containsSensitiveMaterial(text) {
  if (!text) return false;
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    if (pattern.test(text)) return true;
  }
  return false;
}

function sanitizeUiMessage(raw, fallback) {
  const text = safeTrim(raw).replace(/[\r\n\t]+/g, ' ');
  if (!text) return fallback;
  if (containsSensitiveMaterial(text)) return fallback;
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
}

function formatError(error, fallback) {
  const raw =
    error && typeof error.message === 'string'
      ? error.message
      : typeof error === 'string'
        ? error
        : '';
  return sanitizeUiMessage(raw, fallback);
}

function formatBps(bps) {
  const n = safeNullableNumber(bps);
  if (n === null) return '—';
  if (n <= 0) return '0 bps';
  if (n < 1000) return `${Math.round(n)} bps`;
  if (n < 1000000) {
    const k = n / 1000;
    return `${k < 10 ? k.toFixed(1) : Math.round(k)} Kbps`;
  }
  const m = n / 1000000;
  return `${m < 10 ? m.toFixed(2) : m.toFixed(1)} Mbps`;
}

function formatBpsCompact(bps) {
  const n = safeNullableNumber(bps);
  if (n === null) return '—';
  if (n <= 0) return '0b';
  if (n < 1000) return `${Math.round(n)}b`;
  if (n < 1000000) {
    const k = n / 1000;
    return `${k < 10 ? k.toFixed(1) : Math.round(k)}k`;
  }
  const m = n / 1000000;
  return `${m < 10 ? m.toFixed(1) : Math.round(m)}M`;
}

function formatBytes(bytes) {
  const n = safeNullableNumber(bytes);
  if (n === null) return '—';
  if (n <= 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(2) : mb.toFixed(1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function formatBytesCompact(bytes) {
  const n = safeNullableNumber(bytes);
  if (n === null) return '—';
  if (n <= 0) return '0B';
  if (n < 1024) return `${Math.round(n)}B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)}K`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)}M`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)}G`;
}

function formatKbpsCompact(kbps) {
  const n = safeNullableNumber(kbps);
  if (n === null) return '—';
  const k = Math.round(n);
  if (k === 0) return '自动';
  if (k < 1000) return `${k}k`;
  if (k % 1000 === 0) return `${k / 1000}M`;
  if (k % 100 === 0) return `${(k / 1000).toFixed(1)}M`;
  return `${k}k`;
}

function formatKbpsFull(kbps) {
  const n = safeNullableNumber(kbps);
  if (n === null) return '—';
  const k = Math.round(n);
  if (k === 0) return '自动';
  return `${k} kbps`;
}

function computeRatePercent(bps) {
  const n = safeNullableNumber(bps);
  if (n === null || n <= 0) return 0;
  const pct = ((Math.log10(n + 100) - 2) / 4.7) * 100;
  return Math.max(6, Math.min(100, Math.round(pct)));
}

function inspectFingerprint(raw) {
  const text = String(raw || '').trim();
  if (!text) {
    return {empty: true, valid: false, hex: '', invalidChars: false, length: 0};
  }
  const invalidChars = /[^0-9a-fA-F:\s-]/.test(text);
  const hex = text.replace(/[:\s-]/g, '').toLowerCase();
  const valid = !invalidChars && /^[0-9a-f]{64}$/.test(hex);
  return {empty: false, valid, hex, invalidChars, length: hex.length};
}

function formatGroupedFingerprint(hex) {
  if (!hex) return '';
  const upper = hex.toUpperCase();
  const chunks = [];
  for (let i = 0; i < upper.length; i += 4) {
    chunks.push(upper.slice(i, i + 4));
  }
  return chunks.join(' ');
}

function formatShortFingerprint(raw) {
  const info = inspectFingerprint(raw);
  if (!info.hex) return '已由原生层固定核验';
  const upper = info.hex.toUpperCase();
  if (upper.length <= 16) return formatGroupedFingerprint(upper);
  return `${upper.slice(0, 4)} ${upper.slice(4, 8)} … ${upper.slice(-8, -4)} ${upper.slice(-4)}`;
}

function validateHttpsEndpoint(raw) {
  const value = String(raw || '').trim();
  if (!value) {
    return {ok: false, message: '请输入电脑端给出的 HTTPS 地址'};
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return {ok: false, message: 'HTTPS 地址格式无效，请输入完整地址（例如 https://192.168.1.8:8443）'};
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    return {ok: false, message: '仅支持电脑端的 HTTPS 地址（必须以 https:// 开头）'};
  }
  if (parsed.username || parsed.password) {
    return {ok: false, message: '地址中请勿包含用户名或密码'};
  }
  return {ok: true, value};
}

function normalizeProfileData(raw, fallbackProfile) {
  const base = fallbackProfile || {
    endpoint: '',
    fingerprint: '',
    paired: false,
    name: '',
    lan: '',
    wan: '',
    autoConnect: true,
    hasDiscoveryAvailable: false,
    hasDiscoveryAllowed: false,
    discoveryAvailable: false,
    discoveryAllowed: true,
  };
  if (!raw || typeof raw !== 'object') {
    return {...base};
  }
  const hasAvail = 'discoveryAvailable' in raw;
  const hasAllow = 'discoveryAllowed' in raw;
  return {
    endpoint: 'endpoint' in raw ? safeTrim(raw.endpoint) : base.endpoint,
    fingerprint: 'fingerprint' in raw ? safeTrim(raw.fingerprint) : base.fingerprint,
    paired: 'paired' in raw ? Boolean(raw.paired) : base.paired,
    name: 'name' in raw ? safeTrim(raw.name) : base.name,
    lan: 'lan' in raw ? safeTrim(raw.lan) : base.lan,
    wan: 'wan' in raw ? safeTrim(raw.wan) : base.wan,
    autoConnect: 'autoConnect' in raw ? raw.autoConnect !== false : base.autoConnect,
    hasDiscoveryAvailable: hasAvail ? true : Boolean(base.hasDiscoveryAvailable),
    hasDiscoveryAllowed: hasAllow ? true : Boolean(base.hasDiscoveryAllowed),
    discoveryAvailable: hasAvail ? raw.discoveryAvailable === true : Boolean(base.discoveryAvailable),
    discoveryAllowed: hasAllow ? raw.discoveryAllowed === true : base.discoveryAllowed !== false,
  };
}

function getFocusableElements(container) {
  if (!container) return [];
  const list = container.querySelectorAll(
    'button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"])'
  );
  const visible = [];
  for (const node of list) {
    if (node instanceof HTMLElement && !node.closest('[hidden]') && node.offsetParent !== null) {
      visible.push(node);
    }
  }
  return visible;
}

function ensureDialogCompat(dialog, backdropEl) {
  if (typeof dialog.showModal === 'function') return false;
  if (!('open' in dialog)) {
    Object.defineProperty(dialog, 'open', {
      get() {
        return dialog.hasAttribute('open');
      },
    });
  }
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.showModal = function () {
    if (dialog.open) return;
    dialog.returnValue = '';
    dialog.setAttribute('open', '');
    dialog.classList.add('fdl-dialog-fallback');
    if (backdropEl) backdropEl.hidden = false;
  };
  dialog.close = function (value) {
    if (!dialog.open) return;
    if (value !== undefined) dialog.returnValue = String(value);
    dialog.removeAttribute('open');
    dialog.classList.remove('fdl-dialog-fallback');
    if (backdropEl) backdropEl.hidden = true;
    dialog.dispatchEvent(new Event('close'));
  };
  return true;
}

// ---------------------------------------------------------------------------
// Main Export: mountLivePanel(api)
// ---------------------------------------------------------------------------

export function mountLivePanel(api) {
  if (activeInstance) {
    activeInstance.destroy();
    activeInstance = null;
  }

  const safeApi = api && typeof api === 'object' ? api : {};

  // Reactive view state (NEVER stores pairing codes, QR payloads, or auth tokens)
  let state = {
    booting: false,
    status: 'idle',
    message: '',
    mic: false, voiceLead: 'off',
    upBps: null,
    downBps: null,
    upBytes: null,
    downBytes: null,
    videoBps: null,
    hasTrafficSample: false,
    hasVideoSample: false,
    bitrateKbps: 0,
    acceptedBitrateKbps: null,
    encoderKbps: null,
    videoFps: null,
    rttMs: null,
    jitterMs: null,
    videoCodec: '',
    videoEncoder: '',
    transportMode: '',
    captureKind: '',
    bitratePending: false,
    route: 'unknown',
    paired: false,
    micMessage: '',
    bitrateMessage: '',
    discoveryAvailable: false,
    discoveryAllowed: true,
  };

  let profile = {
    endpoint: '',
    fingerprint: '',
    paired: false,
    name: '',
    lan: '',
    wan: '',
    autoConnect: true,
    hasDiscoveryAvailable: false,
    hasDiscoveryAllowed: false,
    discoveryAvailable: false,
    discoveryAllowed: true,
  };

  const busy = {
    connect: false,
    mic: false,
    bitrate: false,
    pair: false,
    scan: false,
    scanMode: '',
    forget: false,
    endpoint: false,
    discovery: false,
  };

  const errors = {
    connect: '',
    mic: '',
    bitrate: '',
    profile: '',
    endpoint: '',
    pairing: '',
    scan: '',
    discovery: '',
  };

  let hasLivePairedSignal = false;
  let hasDiscoveryAvailableInfo = false;
  let hasDiscoveryAllowedInfo = false;
  let hasProfileLoaded = false;
  let manualDisconnected = false;
  let disconnectMicStopSent = false;
  let drawerOpen = false;
  let bitratePopOpen = false;
  let imeOpen = false;
  let imeCombosOpen = false;
  let imePcMode = false;
  let imeInstantMode = true;
  let imeComposing = false;
  let imeFlushScheduled = false;
  let languageOverride=null, englishDirect=false;
  const directIme=createDirectIme(submitControlText,()=>sendComboChord(['Backspace']));
  function syncEnglish() {
    let locale='';
    if (imeOpen && imeInstantMode && !imePcMode && languageOverride===null) {
      try { locale=window.FoldDeskNative?.imeLanguage?.() || ''; } catch {}
    }
    englishDirect=imeOpen && imeInstantMode && !imePcMode &&
      (languageOverride ?? /^en(?:[_-]|$)/i.test(locale));
  }
  function editorMode(refresh=false) {
    const mode=!imeOpen || !imeInstantMode || imePcMode ? 0 :
      languageOverride===null ? 1 : languageOverride ? 2 : 3;
    try { window.FoldDeskNative?.directEditor?.(mode,refresh); } catch {}
    syncEnglish();
  }
  function pushLetters(value,final=false) {
    if (!imeOpen || !imeInstantMode || imePcMode || !englishDirect || latchedModifiers.size ||
        state.status!=='connected' || document.hidden || document.activeElement!==imeTextareaEl) return false;
    return directIme.update(value,final);
  }
  function finishEcho(event) {
    if(!directIme.pending)return false;
    const value=committedText(imeValue(),event);
    if(directIme.needsUpdate(value) && !pushLetters(value,true)){
      imeComposing=false;
      imeError='英文更新未完成，请检查电脑上的文字';
      directIme.reset();
      resetImeValue();
      renderImeMeta();
      return true;
    }
    imeComposing=false;
    directIme.reset();
    resetImeValue();
    renderImeMeta();
    return true;
  }
  // Some Android IMEs never issue deleteSurroundingText at offset zero.
  // Keep one local-only character behind the caret of the hidden direct editor.
  const IME_PAD = '\u200b';
  function imeValue() {
    const value=imeTextareaEl.value;
    return imeInstantMode ? value.replace(IME_PAD,'') : value;
  }
  function resetImeValue() {
    imeTextareaEl.value=imeOpen && imeInstantMode && !imePcMode ? IME_PAD : '';
    if (imeTextareaEl.value) imeTextareaEl.setSelectionRange(1,1);
  }
  function remoteBackspace(event) {
    directIme.erase(event);
    if (!imeTextareaEl.value) resetImeValue();
  }
  let imeError = '';
  let latchedModifiers = new Set();
  let bitratePopReturnFocus = null;
  let imeReturnFocus = null;
  let layoutPresence = {hasTouchpad: false, hasKeyboard: false};
  let drawerConfirmForget = false;
  let dialogConfirmForget = false;
  let manualSectionOpen = false;
  let endpointEditorOpen = false;
  let previousEndpoint = '';
  let pairingFormDirty = {endpoint: false, fingerprint: false};
  let drawerReturnFocus = null;
  let pairingReturnFocus = null;
  let toastTimer = 0;
  let destroyed = false;
  let profileSeq = 0;
  let unsubscribe = null;

  // -------------------------------------------------------------------------
  // Build DOM Nodes (100% createElement / createElementNS / textContent)
  // -------------------------------------------------------------------------

  // 1. Live Control Entry Button (Topbar)
  const entrySubEl = el('span', {className:'fd-route'});
  const latency = el('span', {className:'fd-latency'});
  const entryBtn = el(
    'button',
    {
      id: 'fdl-entry-btn',
      type: 'button',
      className: 'fdl-entry-btn',
      'aria-expanded': 'false',
      'aria-controls': 'fdl-drawer',
      'aria-haspopup': 'dialog',
      'aria-label': '打开 Fold Desk 扫码连接电脑与联网控制面板',
      'data-fdl-tone': 'unpaired',
    },
    [
      entrySubEl, latency,
      createChevronIcon('fdl-entry-chevron'),
    ]
  );

  // 1b. Persistent Compact Top-Right Telemetry & Bitrate Strip (On Remote Stage)
  // (Chinese IME / combo keyboard is now triggered strictly by the placeable screen action in 布局→添加.)
  const hudTargetValEl = el('span', {id: 'fdl-hud-target', className: 'fdl-hud-v', text: '自动'});
  const hudEncEl = el('span', {id: 'fdl-hud-enc', className: 'fdl-hud-enc', hidden: true});
  const hudVideoValEl = el('span', {id: 'fdl-hud-video', className: 'fdl-hud-v', 'data-empty': 'true', text: '—'});
  const hudPerfEl = el('span', {id: 'fdl-hud-perf', className: 'fdl-hud-v', hidden: true});
  const hudUpValEl = el('span', {id: 'fdl-hud-up', className: 'fdl-hud-v', 'data-empty': 'true', text: '—'});
  const hudDownValEl = el('span', {id: 'fdl-hud-down', className: 'fdl-hud-v', 'data-empty': 'true', text: '—'});
  const hudTotalValEl = el('span', {id: 'fdl-hud-total', className: 'fdl-hud-v', 'data-empty': 'true', text: '—'});

  const hudStripBtn = el(
    'button',
    {
      id: 'fdl-hud-strip',
      type: 'button',
      className: 'fdl-hud-strip',
      hidden: true,
      'aria-expanded': 'false',
      'aria-controls': 'fdl-bitrate-popover',
      'aria-haspopup': 'dialog',
      'aria-label': '实时码率与流量，点击设置自动、预设或自定义码率',
    },
    [
      el('span', {className: 'fdl-hud-seg is-target'}, [
        el('span', {className: 'fdl-hud-k', text: '目标'}),
        hudTargetValEl,
        hudEncEl,
      ]),
      el('span', {className: 'fdl-hud-seg is-video'}, [
        el('span', {className: 'fdl-hud-k', text: '视频'}),
        hudVideoValEl,
        hudPerfEl,
      ]),
      el('span', {className: 'fdl-hud-seg is-rates'}, [
        glyph('up','fdl-hud-arrow is-up',16),
        hudUpValEl,
        glyph('down','fdl-hud-arrow is-down',16),
        hudDownValEl,
      ]),
      el('span', {className: 'fdl-hud-seg is-total'}, [
        el('span', {className: 'fdl-hud-k', text: '累计'}),
        hudTotalValEl,
      ]),
      createChevronIcon('fdl-hud-chevron'),
    ]
  );

  // 1d. Bitrate Quick Popover Sheet (Auto / Presets / Custom 500–12000 kbps)
  const popAcceptedValEl = el('span', {id: 'fdl-pop-accepted', className: 'fdl-tel-val', text: '自动'});
  const popAcceptedSubEl = el('span', {id: 'fdl-pop-accepted-sub', className: 'fdl-tel-sub', text: '电脑已生效的目标设置'});
  const popEncoderValEl = el('span', {id: 'fdl-pop-encoder', className: 'fdl-tel-val', 'data-empty': 'true', text: '—'});
  const popEncoderSubEl = el('span', {id: 'fdl-pop-encoder-sub', className: 'fdl-tel-sub', text: '电脑实时编码目标'});
  const popVideoValEl = el('span', {id: 'fdl-pop-video', className: 'fdl-tel-val', 'data-empty': 'true', text: '—'});
  const popSessionRatesEl = el('span', {id: 'fdl-pop-session-rates', className: 'fdl-tel-val', 'data-empty': 'true', text: '—'});
  const popSessionTotalEl = el('span', {id: 'fdl-pop-session-total', className: 'fdl-tel-sub', text: '累计 —'});

  const popBitrateBtns = new Map();
  const popBitrateGridEl = el('div', {
    className: 'fdl-bitrate-grid',
    role: 'group',
    'aria-label': '快速码率预设',
  });
  for (const preset of BITRATE_PRESETS) {
    const btn = el(
      'button',
      {
        type: 'button',
        className: 'fdl-bitrate-opt',
        'data-fdl-kbps': String(preset.kbps),
        'aria-pressed': preset.kbps === 0 ? 'true' : 'false',
        'aria-label': preset.kbps === 0 ? '目标码率 自动' : `目标码率 ${preset.kbps} kbps`,
      },
      [
        el('span', {className: 'fdl-bitrate-val', text: preset.label}),
        el('span', {className: 'fdl-bitrate-sub', text: preset.sub}),
      ]
    );
    popBitrateBtns.set(preset.kbps, btn);
    popBitrateGridEl.appendChild(btn);
  }

  const popCustomSliderEl = el('input', {
    id: 'fdl-pop-bitrate-slider',
    className: 'fdl-bitrate-slider',
    type: 'range',
    min: String(MIN_BITRATE_KBPS),
    max: String(MAX_BITRATE_KBPS),
    step: '100',
    value: '1500',
    'aria-label': '自定义目标码率滑块（500 至 12000 kbps）',
  });
  const popCustomInputEl = el('input', {
    id: 'fdl-pop-bitrate-input',
    className: 'fdl-custom-bitrate-input',
    type: 'number',
    inputmode: 'numeric',
    min: String(MIN_BITRATE_KBPS),
    max: String(MAX_BITRATE_KBPS),
    step: '1',
    placeholder: '500–12000',
    'aria-label': '输入自定义目标码率（500 至 12000 kbps 整数）',
  });
  const popCustomApplyBtn = el('button', {
    id: 'fdl-pop-bitrate-apply',
    type: 'submit',
    className: 'fdl-btn fdl-btn-primary fdl-btn-compact',
    text: '应用',
  });
  const popCustomFormEl = el('form', {className: 'fdl-custom-bitrate', autocomplete: 'off', novalidate: true}, [
    el('div', {className: 'fdl-custom-bitrate-head'}, [
      el('label', {htmlFor: 'fdl-pop-bitrate-input', text: '自定义目标码率'}),
      el('span', {className: 'fdl-custom-bitrate-range', text: '0 自动 · 500–12000 整数'}),
    ]),
    popCustomSliderEl,
    el('div', {className: 'fdl-custom-bitrate-row'}, [
      popCustomInputEl,
      el('span', {className: 'fdl-custom-bitrate-unit', text: 'kbps'}),
      popCustomApplyBtn,
    ]),
  ]);

  const popBitrateMsgEl = el('p', {className: 'fdl-inline-info', hidden: true});
  const popBitrateErrEl = el('p', {className: 'fdl-inline-alert', role: 'alert', hidden: true});
  const popBitrateCloseBtn = el(
    'button',
    {id: 'fdl-bitrate-pop-close', type: 'button', className: 'fdl-icon-btn', 'aria-label': '关闭码率设置'},
    [createCloseIcon()]
  );
  const popOpenDrawerBtn = el('button', {
    id: 'fdl-bitrate-open-drawer',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact fdl-btn-block',
    text: '打开完整联网与麦克风菜单',
  });

  const bitratePopoverEl = el(
    'section',
    {
      id: 'fdl-bitrate-popover',
      className: 'fdl-bitrate-popover',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'fdl-bitrate-pop-title',
      tabindex: '-1',
    },
    [
      el('div', {className: 'fdl-bitrate-pop-head'}, [
        el('h2', {id: 'fdl-bitrate-pop-title', className: 'fdl-bitrate-pop-title', text: '画面码率与实时速率'}),
        popBitrateCloseBtn,
      ]),
      el('div', {className: 'fdl-bitrate-pop-body'}, [
        el('div', {className: 'fdl-telemetry-summary'}, [
          el('div', {className: 'fdl-tel-cell'}, [
            el('span', {className: 'fdl-tel-label', text: '目标码率'}),
            popAcceptedValEl,
            popAcceptedSubEl,
          ]),
          el('div', {className: 'fdl-tel-cell'}, [
            el('span', {className: 'fdl-tel-label', text: '编码器目标'}),
            popEncoderValEl,
            popEncoderSubEl,
          ]),
          el('div', {className: 'fdl-tel-cell'}, [
            el('span', {className: 'fdl-tel-label', text: '实测视频速率'}),
            popVideoValEl,
            el('span', {className: 'fdl-tel-sub', text: '手机实收桌面画面速率'}),
          ]),
          el('div', {className: 'fdl-tel-cell'}, [
            el('span', {className: 'fdl-tel-label', text: '全会话上 / 下行'}),
            popSessionRatesEl,
            popSessionTotalEl,
          ]),
        ]),
        popBitrateGridEl,
        popCustomFormEl,
        popBitrateMsgEl,
        popBitrateErrEl,
        popOpenDrawerBtn,
      ]),
    ]
  );
  const bitrateScrimEl = el('div', {className: 'fdl-bitrate-scrim', 'aria-hidden': 'true'});
  const bitrateLayerEl = el(
    'div',
    {id: 'fdl-bitrate-layer', className: 'fdl-bitrate-layer', hidden: true},
    [bitrateScrimEl, bitratePopoverEl]
  );

  // 1e. Compact Direct-IME Input Strip (Real flex child of #app -> shrinks .stage proportionally)
  // Shortcut & modifier tray stays collapsed until user taps 「组合」.
  const imeModBtns = new Map();
  const imeComboStripEl = el('div', {
    className: 'fdl-ime-combo-strip',
    role: 'toolbar',
    'aria-label': '组合修饰键与快捷功能键',
  });
  for (const mod of IME_MODIFIERS) {
    const btn = el('button', {
      type: 'button',
      className: 'fdl-ime-key is-mod',
      'data-fdl-mod': mod.id,
      'aria-pressed': 'false',
      text: mod.label,
    });
    imeModBtns.set(mod.id, btn);
    imeComboStripEl.appendChild(btn);
  }
  imeComboStripEl.appendChild(el('span', {className: 'fdl-ime-divider', 'aria-hidden': 'true'}));
  for (const spec of IME_QUICK_KEYS) {
    const btn = el('button', {
      type: 'button',
      className: 'fdl-ime-key',
      'data-fdl-combo': spec.keys.join('+'),
      text: spec.label,
    });
    const dir = {ArrowUp:'up',ArrowDown:'down',ArrowLeft:'left',ArrowRight:'right'}[spec.keys[0]];
    if (dir) {
      btn.setAttribute('aria-label',spec.label);
      btn.replaceChildren(glyph(dir));
    }
    btn.addEventListener('click', () => triggerImeComboSpec(spec));
    imeComboStripEl.appendChild(btn);
  }

  const imeModeBtn = el('button', {
    id: 'fdl-ime-mode-btn',
    type: 'button',
    className: 'fdl-ime-mode-btn',
    'data-mode': 'instant',
    'aria-pressed': 'true',
    title: '直发：选字后立即发送；整句：编辑后点发送',
    text: '直发',
  });
  const imePcModeBtn = el('button', {
    id: 'fdl-ime-pc-btn',
    type: 'button',
    className: 'fdl-ime-mode-btn is-pc',
    'aria-pressed': 'false',
    title: '可选紧凑物理键区：隐藏手机大键盘，按标准物理键发往电脑焦点（兼容远端当前输入法）',
    text: '电脑输入法',
  });
  const imeNewlineBtn = el('button', {
    id: 'fdl-ime-newline-btn',
    type: 'button',
    className: 'fdl-ime-key',
    text: '换行',
  });
  const imeStatusEl = el('span', {id: 'fdl-ime-status', className: 'fdl-ime-status', text: '系统输入法直发 · 合成中不发拼音'});
  const imeCounterEl = el('span', {id: 'fdl-ime-counter', className: 'fdl-ime-counter', text: '≤64 字/条'});

  // Optional compact physical keypad for remote Windows IME / standard key entry (hidden by default).
  const PC_KEYPAD_ROWS = [
    [
      ['1', 'Digit1'], ['2', 'Digit2'], ['3', 'Digit3'], ['4', 'Digit4'], ['5', 'Digit5'],
      ['6', 'Digit6'], ['7', 'Digit7'], ['8', 'Digit8'], ['9', 'Digit9'], ['0', 'Digit0'],
      ['⌫', 'Backspace', 'wide'],
    ],
    [
      ['q', 'KeyQ'], ['w', 'KeyW'], ['e', 'KeyE'], ['r', 'KeyR'], ['t', 'KeyT'],
      ['y', 'KeyY'], ['u', 'KeyU'], ['i', 'KeyI'], ['o', 'KeyO'], ['p', 'KeyP'],
    ],
    [
      ['a', 'KeyA'], ['s', 'KeyS'], ['d', 'KeyD'], ['f', 'KeyF'], ['g', 'KeyG'],
      ['h', 'KeyH'], ['j', 'KeyJ'], ['k', 'KeyK'], ['l', 'KeyL'], ['-', 'Minus'], ['=', 'Equal'],
    ],
    [
      ['Shift', 'ShiftLeft', 'wide'],
      ['z', 'KeyZ'], ['x', 'KeyX'], ['c', 'KeyC'], ['v', 'KeyV'], ['b', 'KeyB'], ['n', 'KeyN'], ['m', 'KeyM'],
      ['空格', 'Space', 'space'], ['回车', 'Enter', 'wide'],
    ],
  ];
  const imePcKeypadEl = el('div', {
    id: 'fdl-ime-pckeypad',
    className: 'fdl-ime-pckeypad',
    hidden: true,
    role: 'group',
    'aria-label': '可选电脑输入法紧凑物理键区',
  });
  for (const row of PC_KEYPAD_ROWS) {
    const rowEl = el('div', {className: 'fdl-ime-pc-row'});
    for (const [label, keyId, span] of row) {
      const btn = el('button', {
        type: 'button',
        className: 'fdl-ime-pc-key' + (span ? ' is-' + span : ''),
        'data-fdl-key': keyId,
        text: label,
      });
      btn.addEventListener('click', () => triggerImeComboSpec({keys: [keyId], combinable: true}));
      rowEl.appendChild(btn);
    }
    imePcKeypadEl.appendChild(rowEl);
  }

  const imeExtraEl = el(
    'div',
    {
      id: 'fdl-ime-extra',
      className: 'fdl-ime-extra',
      hidden: true,
    },
    [
      imeComboStripEl,
      el('div', {className: 'fdl-ime-meta-row'}, [
        el('div', {className: 'fdl-ime-meta-tools'}, [imeModeBtn, imePcModeBtn, imeNewlineBtn]),
        imeStatusEl,
        imeCounterEl,
      ]),
    ]
  );

  const imeTextareaEl = el('textarea', {
    id: 'fdl-ime-textarea',
    className: 'fdl-ime-textarea',
    rows: '1',
    lang: 'zh-CN',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'send',
    placeholder: '输入文字直送电脑焦点…',
    'aria-label': '系统输入法文本输入框',
  });
  const imeSendBtn = el('button', {
    id: 'fdl-ime-send-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-primary fdl-ime-compact-btn',
    hidden: true,
    text: '发送',
  });
  const imeEnglishBtn = el('button',{
    id:'fdl-ime-english', type:'button', className:'fdl-ime-combos-btn',
    'aria-label':'英文逐字直发', 'aria-pressed':'false', title:'英文逐字直发', text:'ABC',
  });
  const imeCombosBtn = el('button', {
    id: 'fdl-ime-combos-btn',
    type: 'button',
    className: 'fdl-ime-combos-btn',
    'aria-expanded': 'false',
    'aria-controls': 'fdl-ime-extra',
    'aria-label': '展开或收起组合键与整句选项',
    text: '组合',
  });
  const imeCloseBtn = el('button', {
    id: 'fdl-ime-close-btn',
    type: 'button',
    className: 'fdl-ime-close-btn',
    'aria-label': '收起输入条与软键盘',
  }, [createCloseIcon()]);

  const imeErrorEl = el('p', {id: 'fdl-ime-error', className: 'fdl-inline-alert fdl-ime-error', role: 'alert', hidden: true});

  const imeHint=el('button',{type:'button',className:'fd-typing',text:'输入文字直送电脑…','aria-label':'继续输入'});
  imeHint.onclick=()=>{
    imeTextareaEl.focus({preventScroll:true});
    safeApi.requestKeyboard?.(true);
  };
  const imeDirect=el('button',{type:'button',text:'直发'});
  const imeDraft=el('button',{type:'button',text:'整句'});
  imeDirect.onclick=()=>{if(!imeInstantMode)imeModeBtn.click();};
  imeDraft.onclick=()=>{if(imeInstantMode)imeModeBtn.click();};
  const imeImage=el('button',{type:'button','aria-label':'发送图片或视频',className:'fd-attach'},[glyph('image')]);
  const imeFiles=el('button',{type:'button','aria-label':'文件互传',className:'fd-attach fd-files'},[glyph('clip')]);
  imeImage.onclick=()=>{if (!imeComposing) openImagePanel();};
  imeFiles.onclick=()=>{if(!imeComposing){openPanel();expand('share',true);}};
  for(const btn of [imeHint,imeDirect,imeDraft,imeImage,imeFiles])btn.onmousedown=e=>e.preventDefault();
  imeSendBtn.replaceChildren(glyph('send'));
  imeSendBtn.setAttribute('aria-label','发送');
  const imeDockEl = el(
    'section',
    {
      id: 'fdl-ime-bar',
      className: 'fdl-ime-bar',
      hidden: true,
      role: 'region',
      'aria-label': '紧凑文本输入与组合键',
    },
    [
      imeExtraEl,
      imePcKeypadEl,
      imeErrorEl,
      el('div', {className: 'fdl-ime-input-row'}, [
        imeEnglishBtn,
        el('div',{className:'fd-entry-mode',role:'group','aria-label':'输入方式'},[imeDirect,imeDraft]),
        imeHint,imeTextareaEl,imeCombosBtn,imeImage,imeFiles,imeSendBtn,imeCloseBtn,
      ]),
    ]
  );

  // Stage quick jump to live network settings on error / disconnected screens
  const stageNetBtn = el('button', {
    id: 'fdl-stage-net-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact fdl-stage-net-btn',
    hidden: true,
    text: '联网与电脑地址设置',
  });

  // 2. Persistent Active Microphone Capture Indicator Pill (Topbar Left)
  const micPillFullTextEl = el('span', {className: 'fdl-mic-pill-text-full', text: '麦克风采集中'});
  const micPillShortTextEl = el('span', {className: 'fdl-mic-pill-text-short', 'aria-hidden': 'true', text: '麦采集中'});
  const micPillActionEl = el('span', {className: 'fdl-mic-pill-action', 'aria-hidden': 'true'}, [createCloseIcon('fdl-mic-x')]);
  const micClock = el('span', {className: 'fdl-mic-clock', 'aria-hidden': 'true'});
  const micMuted = glyph('micoff','fdl-mic-muted',16);
  let micClockId = 0;
  function showMicTime(sending) {
    if (!sending) {
      if (micClockId) clearInterval(micClockId);
      micClockId = 0;
      micClock.textContent = '';
      return;
    }
    if (micClockId) return;
    const start = performance.now();
    const tick = () => {
      const seconds = Math.floor((performance.now() - start) / 1000);
      micClock.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
    };
    tick();
    micClockId = setInterval(tick, 1000);
  }
  const micPillBtn = el(
    'button',
    {
      id: 'fdl-mic-pill',
      type: 'button',
      className: 'fdl-mic-pill',
      hidden: true,
      'aria-label': '麦克风正在采集音频，点击立即停止采集',
      title: '麦克风正在采集，点击立即关闭',
    },
    [
      el('span', {className: 'fdl-mic-tally', 'aria-hidden': 'true'}),
      el('span', {className: 'fdl-mic-eq', 'aria-hidden': 'true'}, [
        el('span', {className: 'fdl-mic-eq-bar'}),
        el('span', {className: 'fdl-mic-eq-bar'}),
        el('span', {className: 'fdl-mic-eq-bar'}),
      ]),
      micMuted,
      micPillFullTextEl,
      micPillShortTextEl,
      micClock,
      micPillActionEl,
    ]
  );

  // 2b. Stage Overlay Scoped Quick QR Pairing Entry (visible ONLY when unpaired on landing card)
  const stageScanCameraLabelEl = el('span', {text: COPY_SCAN_CAMERA});
  const stageScanCameraBtn = el(
    'button',
    {
      id: 'fdl-stage-scan-camera-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-primary fdl-btn-scan-hero',
    },
    [createQrScanIcon('fdl-btn-icon'), stageScanCameraLabelEl]
  );
  const stageScanImageLabelEl = el('span', {text: COPY_SCAN_IMAGE});
  const stageScanImageBtn = el(
    'button',
    {
      id: 'fdl-stage-scan-image-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-surface fdl-btn-compact fdl-btn-grow',
    },
    [createImageIcon('fdl-btn-icon'), stageScanImageLabelEl]
  );
  const stageManualBtn = el('button', {
    id: 'fdl-stage-manual-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact fdl-btn-grow',
    text: COPY_MANUAL_ENTRY,
  });
  const stageScanErrorEl = el('p', {
    id: 'fdl-stage-scan-error',
    className: 'fdl-inline-alert fdl-stage-scan-error',
    role: 'alert',
    hidden: true,
  });
  const stageScanBoxEl = el(
    'div',
    {
      id: 'fdl-stage-scan',
      className: 'fdl-stage-scan',
      hidden: true,
      'aria-label': 'Fold Desk 扫码连接电脑入口',
    },
    [
      el('div', {className: 'fdl-stage-scan-head'}, [
        el('span', {className: 'fdl-stage-brand-pill'}, [
          createFoldMarkIcon('fdl-stage-brand-ico'),
          el('span', {text: 'Fold Desk'}),
        ]),
        el('span', {className: 'fdl-stage-scan-tag', text: '首次配对'}),
      ]),
      stageScanCameraBtn,
      el('div', {className: 'fdl-stage-scan-subrow'}, [
        stageScanImageBtn,
        stageManualBtn,
      ]),
      el('p', {
        className: 'fdl-stage-scan-hint',
        text: '在电脑打开 Fold Desk 显示一次性二维码，扫码后自动配对并直连。',
      }),
      stageScanErrorEl,
    ]
  );

  // 2c. Stage Overlay Paired Host Identity Chip (visible when paired on reconnect/idle screen)
  const stageHostNameEl = el('span', {className: 'fdl-stage-host-name', text: '已配对电脑'});
  const stageHostSubEl = el('span', {className: 'fdl-stage-host-sub', text: '已配对 · 可点击下方按钮连接'});
  const wakeBtn = el('button', {
    id: 'fdl-wake', type: 'button', className: 'fdl-btn fdl-wake',
    hidden: true, text: '唤醒并连接',
    'aria-label': '通过家里的 N100 唤醒并连接已配对电脑',
  });
  const stageHostPillEl = el(
    'div',
    {
      id: 'fdl-stage-host-pill',
      className: 'fdl-stage-host-pill',
      hidden: true,
    },
    [
      el('div', {className: 'fdl-stage-host-row'}, [
        createHostIcon('fdl-stage-host-ico'),
        el('span', {className: 'fdl-stage-host-brand', text: 'Fold Desk'}),
        el('span', {className: 'fdl-stage-host-sep', 'aria-hidden': 'true', text: '·'}),
        stageHostNameEl,
      ]),
      stageHostSubEl,
      wakeBtn,
    ]
  );

  // 3. Live Control Drawer (Closed by default -> zero canvas occlusion)
  const drawerStatusDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const drawerStatusTextEl = el('span', {text: '待配对'});
  const drawerStatusBadgeEl = el(
    'span',
    {className: 'fdl-badge', 'data-fdl-tone': 'champagne'},
    [drawerStatusDotEl, drawerStatusTextEl]
  );
  const drawerSubEl = el('p', {
    className: 'fdl-drawer-sub',
    text: '扫码连接电脑 · 保留悬浮按键与手动方向',
  });
  const drawerCloseBtn = el(
    'button',
    {
      id: 'fdl-drawer-close',
      type: 'button',
      className: 'fdl-icon-btn',
      'aria-label': '关闭 Fold Desk 联网控制面板',
    },
    [createCloseIcon()]
  );

  const drawerHeaderEl = el('div', {className: 'fdl-drawer-header'}, [
    el('div', {className: 'fdl-drawer-brand'}, [
      el('span', {className: 'fdl-brand-mark', 'aria-hidden': 'true'}, [createFoldMarkIcon()]),
      el('div', {className: 'fdl-drawer-titles'}, [
        el('div', {className: 'fdl-drawer-title-row'}, [
          el('h2', {id: 'fdl-drawer-title', className: 'fdl-drawer-title', text: 'Fold Desk'}),
          drawerStatusBadgeEl,
        ]),
        drawerSubEl,
      ]),
    ]),
    drawerCloseBtn,
  ]);

  // Card 1: Connection, QR Quick Entry (when unpaired) & Verified Route
  const routeBadgeDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const routeBadgeTextEl = el('span', {text: '路径待确认'});
  const routeBadgeEl = el(
    'span',
    {className: 'fdl-badge', 'data-fdl-tone': 'neutral'},
    [routeBadgeDotEl, routeBadgeTextEl]
  );
  const connCardTitleEl = el('h3', {className: 'fdl-card-title', text: '直连状态'});
  const routeDetailEl = el('p', {className: 'fdl-note', text: ROUTE_META.unknown.detail});
  const connMessageEl = el('p', {className: 'fdl-note fdl-note-strong', hidden: true});
  const connErrorEl = el('p', {className: 'fdl-inline-alert', role: 'alert', hidden: true});
  const drawerScanErrorEl = el('p', {
    id: 'fdl-drawer-scan-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });

  // Unpaired primary scan action bar inside Card 1
  const drawerScanCameraLabelEl = el('span', {text: COPY_SCAN_CAMERA});
  const drawerScanCameraBtn = el(
    'button',
    {
      id: 'fdl-drawer-scan-camera-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-primary fdl-btn-scan-hero',
    },
    [createQrScanIcon('fdl-btn-icon'), drawerScanCameraLabelEl]
  );
  const drawerScanImageLabelEl = el('span', {text: COPY_SCAN_IMAGE});
  const drawerScanImageBtn = el(
    'button',
    {
      id: 'fdl-drawer-scan-image-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-surface fdl-btn-block',
    },
    [createImageIcon('fdl-btn-icon'), drawerScanImageLabelEl]
  );
  const drawerScanBarEl = el('div', {className: 'fdl-scan-action-stack', hidden: true}, [
    drawerScanCameraBtn,
    drawerScanImageBtn,
  ]);

  // F01 Instant Mobile Consent Toggle for WAN Direct Discovery (shown for all paired phones when API exists)
  const discoveryBadgeDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const discoveryBadgeTextEl = el('span', {text: '已开启'});
  const discoveryBadgeEl = el(
    'span',
    {id: 'fdl-discovery-badge', className: 'fdl-badge', 'data-fdl-tone': 'direct'},
    [discoveryBadgeDotEl, discoveryBadgeTextEl]
  );
  const discoveryHostStateEl = el('span', {
    id: 'fdl-discovery-host-state',
    className: 'fdl-discovery-host-state',
    'data-fdl-pc-on': 'false',
    text: '电脑端上次同步：未开启',
  });
  const discoverySwitchBtn = el(
    'button',
    {
      id: 'fdl-discovery-switch',
      type: 'button',
      className: 'fdl-switch',
      role: 'switch',
      'aria-checked': 'true',
      'aria-labelledby': 'fdl-discovery-label',
      'aria-describedby': 'fdl-discovery-host-state fdl-discovery-desc',
    },
    [el('span', {className: 'fdl-switch-thumb', 'aria-hidden': 'true'})]
  );
  const discoveryDescEl = el('p', {
    id: 'fdl-discovery-desc',
    className: 'fdl-discovery-desc',
    text: '此开关仅改本手机本地偏好（已配对默认开启），需电脑与手机同时开启才会使用公共信令协助；电脑端切换后需在家直连一次才能同步。',
  });
  const discoverySyncEl = el('p', {
    id: 'fdl-discovery-sync',
    className: 'fdl-discovery-sync',
    role: 'status',
    'aria-live': 'polite',
    text: '正在等待原生层确认设置…',
    hidden: true,
  });
  const discoveryErrorEl = el('p', {
    id: 'fdl-discovery-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });
  const discoveryBoxEl = el(
    'div',
    {
      id: 'fdl-discovery-box',
      className: 'fdl-discovery-box',
      'data-fdl-allowed': 'true',
      'data-fdl-available': 'false',
      hidden: true,
    },
    [
      el('div', {className: 'fdl-discovery-row'}, [
        el('div', {className: 'fdl-discovery-head'}, [
          el('span', {id: 'fdl-discovery-label', className: 'fdl-discovery-title', text: '外网直连协助'}),
          discoveryBadgeEl,
        ]),
        discoverySwitchBtn,
      ]),
      el('div',{className:'fdl-discovery-help'},[
        el('span',{text:'双方都开启后可协助外网直连'}),
        el('details',{},[
          el('summary',{text:'说明'}),
          el('div', {className: 'fdl-discovery-meta'}, [discoveryHostStateEl]),
          discoveryDescEl,
        ]),
      ]),
      discoverySyncEl,
      discoveryErrorEl,
    ]
  );

  const connPrimaryBtn = el('button', {
    id: 'fdl-conn-action-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-primary fdl-btn-grow',
    text: '连接电脑',
  });
  const openPairFromConnBtn = el('button', {
    id: 'fdl-open-pair-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface',
    text: '手动配对',
  });

  const holdSlider = el('input', {
    id: 'fdl-hold-minutes', type: 'range', min: '0', max: '30', step: '1', value: '5',
    'aria-describedby': 'fdl-hold-help',
  });
  const holdValue = el('output', {className:'fdl-hold-value', for:holdSlider.id});
  const holdHint = el('div', {id:'fdl-hold-help'});
  const holdLess = el('button', {type:'button', text:'−', 'aria-label':'减少一分钟'});
  const holdMore = el('button', {type:'button', text:'+', 'aria-label':'增加一分钟'});
  holdSlider.addEventListener('input', () => safeApi.setStandbyMinutes?.(Number(holdSlider.value)));
  holdLess.addEventListener('click', () => safeApi.setStandbyMinutes?.(Number(holdSlider.value)-1));
  holdMore.addEventListener('click', () => safeApi.setStandbyMinutes?.(Number(holdSlider.value)+1));
  const holdBox = el('div', {className:'fdl-hold'}, [
    el('div', {className:'fdl-card-head'}, [
      el('label', {htmlFor:holdSlider.id, text:'后台保持连接'}), holdValue,
    ]),
    el('div', {className:'fdl-hold-row'}, [holdLess,holdSlider,holdMore]),
    holdHint,
  ]);

  const connCardEl = el('section', {className: 'fdl-card fdl-card-featured fdl-card-wide', 'aria-label': '连接与直连验证'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createLinkIcon('fdl-card-icon'),
        connCardTitleEl,
      ]),
      routeBadgeEl,
    ]),
    routeDetailEl,
    connMessageEl,
    drawerScanErrorEl,
    connErrorEl,
    drawerScanBarEl,
    discoveryBoxEl,
    el('div', {className: 'fdl-btn-row'}, [connPrimaryBtn, openPairFromConnBtn]),
    holdBox,
  ]);

  // Card 2: Microphone Capture
  const micBadgeDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const micBadgeTextEl = el('span', {text: '未采集'});
  const micBadgeEl = el(
    'span',
    {className: 'fdl-badge', 'data-fdl-tone': 'neutral'},
    [micBadgeDotEl, micBadgeTextEl]
  );
  const micToggleLabelEl = el('span', {text: '开启麦克风'});
  const micToggleBtn = el(
    'button',
    {
      id: 'fdl-mic-toggle-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-surface fdl-btn-grow',
      'aria-pressed': 'false',
    },
    [createMicIcon('fdl-btn-icon'), micToggleLabelEl]
  );
  const micHintEl = el('p', {
    className: 'fdl-note',
    text: '仅在手动点开后申请权限并采集，断线自动停采。',
  });
  const micStateMsgEl = el('p', {
    id: 'fdl-mic-message',
    className: 'fdl-mic-notice',
    role: 'status',
    'aria-live': 'polite',
    hidden: true,
  });
  const micErrorEl = el('p', {className: 'fdl-inline-alert', role: 'alert', hidden: true});

  const micScale=el('progress',{className:'fd-voice-level',max:'100',value:'0','aria-label':'电脑虚拟线输出电平'});
  const micRoute=el('p',{className:'fdl-note',role:'status'});
  const autoMicButton=el('button',{id:'fd-voice-auto',type:'button',className:'fdl-btn fd-sound-button',role:'switch','aria-checked':'false',text:'按需开启'});
  const leadHint=el('p',{id:'fd-voice-lead-hint',className:'fdl-note'});
  const outputButtons=[['pc','电脑'],['phone','仅手机'],['both','两端播放']].map(([mode,text])=>
    el('button',{id:'fd-sound-'+mode,type:'button',className:'fd-sound-button','aria-pressed':'false',text,'data-mode':mode}));
  const audioExplanation=el('p',{className:'fdl-note fd-sound-detail',role:'status'});
  let busySound=false;
  async function soundAction(fn) {
    if (busySound) return;
    busySound=true;errors.mic='';render();
    try {await fn();}
    catch (error) { errors.mic=formatError(error,'无法更新声音设置'); }
    finally {busySound=false;render();}
  }
  autoMicButton.addEventListener('click',()=>soundAction(()=>safeApi.setAutoMic(!safeApi.getState().autoMic)));
  for (const button of outputButtons) button.addEventListener('click',()=>soundAction(()=>safeApi.setOutput(button.dataset.mode)));
  const micCardEl = el('section', {className: 'fdl-card', 'aria-label': '麦克风采集控制'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createMicIcon('fdl-card-icon'),
        el('h3', {className: 'fdl-card-title', text: '麦克风'}),
      ]),
      micBadgeEl,
    ]),
    el('div', {className: 'fdl-btn-row fd-input-choice'}, [autoMicButton,micToggleBtn]),
    leadHint,
    micStateMsgEl,
    micErrorEl,
    micScale,
    micRoute,
    micHintEl,
    el('h3',{className:'fdl-card-title fd-playback-title',text:'电脑声音'}),
    el('div',{className:'fd-playback',role:'group','aria-label':'电脑声音播放位置'},outputButtons),
    audioExplanation,
  ]);

  // Card 3: Session Traffic & Live Rates (Strictly distinguishes inbound-rtp videoBps vs whole-session traffic)
  const trafficTotalBadgeEl = el('span', {
    className: 'fdl-badge fdl-note-mono',
    text: '本次累计 —',
  });
  const videoRateValEl = el('span', {
    id: 'fdl-drawer-video-rate',
    className: 'fdl-video-rate-val',
    'data-empty': 'true',
    text: '暂无视频样本',
  });
  const upRateEl = el('span', {className: 'fdl-meter-rate', text: '—'});
  const upTotalEl = el('span', {className: 'fdl-meter-total', text: '累计 —'});
  const upBarFillEl = el('div', {className: 'fdl-meter-fill fdl-meter-fill-up'});

  const downRateEl = el('span', {className: 'fdl-meter-rate', text: '—'});
  const downTotalEl = el('span', {className: 'fdl-meter-total', text: '累计 —'});
  const downBarFillEl = el('div', {className: 'fdl-meter-fill fdl-meter-fill-down'});

  const trafficCardEl = el('section', {className: 'fdl-card', 'aria-label': '本次会话流量与实时速率'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createTrafficIcon('fdl-card-icon'),
        el('h3', {className: 'fdl-card-title', text: '实测速率与流量'}),
      ]),
      trafficTotalBadgeEl,
    ]),
    el('div', {className: 'fdl-video-rate-row'}, [
      el('span', {className: 'fdl-video-rate-label', text: '实测视频画面速率'}),
      videoRateValEl,
    ]),
    el('div', {className: 'fdl-traffic-grid'}, [
      el('div', {className: 'fdl-meter'}, [
        el('div', {className: 'fdl-meter-top'}, [
          el('span', {className: 'fdl-meter-dir'}, [
            glyph('up','fdl-meter-arrow-up',16),
            el('span', {text: '全会话上行'}),
          ]),
        ]),
        upRateEl,
        upTotalEl,
        el('div', {className: 'fdl-meter-bar', 'aria-hidden': 'true'}, [upBarFillEl]),
      ]),
      el('div', {className: 'fdl-meter'}, [
        el('div', {className: 'fdl-meter-top'}, [
          el('span', {className: 'fdl-meter-dir'}, [
            glyph('down','fdl-meter-arrow-down',16),
            el('span', {text: '全会话下行'}),
          ]),
        ]),
        downRateEl,
        downTotalEl,
        el('div', {className: 'fdl-meter-bar', 'aria-hidden': 'true'}, [downBarFillEl]),
      ]),
    ]),
  ]);

  // Card 4: Manual Target Bitrate (Auto 0, Presets, Custom 500–12000 kbps integer)
  const bitrateCurrentBadgeEl = el('span', {
    className: 'fdl-badge fdl-note-mono',
    text: '目标 自动',
  });
  const bitrateBtns = new Map();
  const bitrateGridEl = el('div', {
    className: 'fdl-bitrate-grid',
    role: 'group',
    'aria-label': '手动目标码率选项',
  });
  for (const preset of BITRATE_PRESETS) {
    const btn = el(
      'button',
      {
        type: 'button',
        className: 'fdl-bitrate-opt',
        'data-fdl-kbps': String(preset.kbps),
        'aria-pressed': preset.kbps === 0 ? 'true' : 'false',
        'aria-label': preset.kbps === 0 ? '目标码率 自动' : `目标码率 ${preset.kbps} kbps`,
      },
      [
        el('span', {className: 'fdl-bitrate-val', text: preset.label}),
        el('span', {className: 'fdl-bitrate-sub', text: preset.sub}),
      ]
    );
    bitrateBtns.set(preset.kbps, btn);
    bitrateGridEl.appendChild(btn);
  }
  const drawerCustomInputEl = el('input', {
    id: 'fdl-drawer-bitrate-input',
    className: 'fdl-custom-bitrate-input',
    type: 'number',
    inputmode: 'numeric',
    min: String(MIN_BITRATE_KBPS),
    max: String(MAX_BITRATE_KBPS),
    step: '1',
    placeholder: '500–12000',
    'aria-label': '输入自定义码率（500 至 12000 kbps 整数）',
  });
  const drawerCustomApplyBtn = el('button', {
    id: 'fdl-drawer-bitrate-apply',
    type: 'submit',
    className: 'fdl-btn fdl-btn-primary fdl-btn-compact',
    text: '应用',
  });
  const drawerCustomFormEl = el('form', {className: 'fdl-custom-bitrate', autocomplete: 'off', novalidate: true}, [
    el('div', {className: 'fdl-custom-bitrate-head'}, [
      el('label', {htmlFor: 'fdl-drawer-bitrate-input', text: '自定义目标码率'}),
      el('span', {className: 'fdl-custom-bitrate-range', text: '0 自动 · 500–12000 整数'}),
    ]),
    el('div', {className: 'fdl-custom-bitrate-row'}, [
      drawerCustomInputEl,
      el('span', {className: 'fdl-custom-bitrate-unit', text: 'kbps'}),
      drawerCustomApplyBtn,
    ]),
  ]);
  const bitrateStateMsgEl = el('p', {className: 'fdl-inline-info', hidden: true});
  const bitrateErrorEl = el('p', {className: 'fdl-inline-alert', role: 'alert', hidden: true});

  const bitrateCardEl = el('section', {className: 'fdl-card fdl-card-wide', 'aria-label': '手动目标码率'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createBitrateIcon('fdl-card-icon'),
        el('h3', {className: 'fdl-card-title', text: '目标码率'}),
      ]),
      bitrateCurrentBadgeEl,
    ]),
    bitrateGridEl,
    drawerCustomFormEl,
    bitrateStateMsgEl,
    bitrateErrorEl,
  ]);

  // Card 5: Paired Host Profile & Forget Action (supports name / lan / wan / endpoint / fingerprint)
  const pairedBadgeDotEl = el('span', {className: 'fdl-badge-dot', 'aria-hidden': 'true'});
  const pairedBadgeTextEl = el('span', {text: '未配对'});
  const pairedBadgeEl = el(
    'span',
    {className: 'fdl-badge', 'data-fdl-tone': 'champagne'},
    [pairedBadgeDotEl, pairedBadgeTextEl]
  );

  const profileNameValEl = el('span', {className: 'fdl-profile-val fdl-profile-val-sans', text: '已配对电脑'});
  const profileNameRowEl = el('div', {className: 'fdl-profile-row'}, [
    el('span', {className: 'fdl-profile-key', text: '电脑名称'}),
    profileNameValEl,
  ]);

  const profileEndpointKeyEl = el('span', {className: 'fdl-profile-key', text: '当前地址'});
  const profileEndpointValEl = el('span', {className: 'fdl-profile-val', text: '未设置'});
  const profileEndpointRowEl = el('div', {className: 'fdl-profile-row'}, [
    profileEndpointKeyEl,
    profileEndpointValEl,
  ]);

  const profileLanValEl = el('span', {className: 'fdl-profile-val', text: ''});
  const profileLanRowEl = el('div', {className: 'fdl-profile-row', hidden: true}, [
    el('span', {className: 'fdl-profile-key', text: '局域网入口'}),
    profileLanValEl,
  ]);

  const profileWanValEl = el('span', {className: 'fdl-profile-val', text: ''});
  const profileWanRowEl = el('div', {className: 'fdl-profile-row', hidden: true}, [
    el('span', {className: 'fdl-profile-key', text: '公网入口'}),
    profileWanValEl,
  ]);

  const profileFpValEl = el('span', {className: 'fdl-profile-val', text: '未核验'});
  const profileFpRowEl = el('div', {className: 'fdl-profile-row'}, [
    el('span', {className: 'fdl-profile-key', text: '证书校验'}),
    profileFpValEl,
  ]);

  const profileBoxEl = el('div', {className: 'fdl-profile-box', hidden: true}, [
    profileNameRowEl,
    profileEndpointRowEl,
    profileLanRowEl,
    profileWanRowEl,
    profileFpRowEl,
  ]);

  const profileNoteEl = el('p', {
    className: 'fdl-note',
    text: '尚未配对电脑。使用相机扫描电脑端 Fold Desk 二维码即可自动配对并直连。',
  });
  const profileErrorEl = el('p', {className: 'fdl-inline-alert', role: 'alert', hidden: true});

  const drawerChangeEndpointBtn = el('button', {
    id: 'fdl-profile-endpoint-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-primary fdl-btn-compact fdl-btn-grow',
    text: '更换地址',
    'aria-expanded': 'false',
    'aria-controls': 'fdl-endpoint-editor',
    hidden: true,
  });
  const profileScanCameraLabelEl = el('span', {text: COPY_SCAN_CAMERA});
  const profileScanCameraBtn = el(
    'button',
    {
      id: 'fdl-profile-scan-camera-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-primary fdl-btn-compact fdl-btn-grow',
      hidden: true,
    },
    [createQrScanIcon('fdl-btn-icon'), profileScanCameraLabelEl]
  );
  const profileScanImageLabelEl = el('span', {text: COPY_SCAN_IMAGE});
  const profileScanImageBtn = el(
    'button',
    {
      id: 'fdl-profile-scan-image-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-surface fdl-btn-compact fdl-btn-grow',
      hidden: true,
    },
    [createImageIcon('fdl-btn-icon'), profileScanImageLabelEl]
  );
  const drawerPairBtn = el('button', {
    id: 'fdl-profile-pair-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface fdl-btn-compact fdl-btn-grow',
    text: COPY_MANUAL_ENTRY,
  });
  const drawerForgetBtn = el('button', {
    id: 'fdl-profile-forget-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-danger-subtle fdl-btn-compact',
    text: '解除配对',
    hidden: true,
  });

  // Inline Endpoint Switcher Form (paired + disconnected only)
  const endpointEditFpBadgeEl = el('span', {
    className: 'fdl-badge fdl-note-mono',
    'data-fdl-tone': 'champagne',
    text: '原证书不变',
  });
  const endpointEditInput = el('input', {
    id: 'fdl-endpoint-edit-input',
    className: 'fdl-input',
    type: 'url',
    inputmode: 'url',
    name: 'fdl_new_endpoint',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: '例如 https://home.example.com:8443 或局域网地址',
    required: true,
  });
  const endpointQuickChipsRowEl = el('div', {className: 'fdl-revert-row', hidden: true});
  const endpointLanQuickBtn = el('button', {
    type: 'button',
    className: 'fdl-revert-chip',
    hidden: true,
  });
  const endpointWanQuickBtn = el('button', {
    type: 'button',
    className: 'fdl-revert-chip',
    hidden: true,
  });
  const endpointRevertBtn = el('button', {
    id: 'fdl-endpoint-revert-btn',
    type: 'button',
    className: 'fdl-revert-chip',
    hidden: true,
  });
  endpointQuickChipsRowEl.appendChild(endpointLanQuickBtn);
  endpointQuickChipsRowEl.appendChild(endpointWanQuickBtn);
  endpointQuickChipsRowEl.appendChild(endpointRevertBtn);

  const endpointEditErrorEl = el('p', {
    id: 'fdl-endpoint-edit-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });
  const endpointEditCancelBtn = el('button', {
    id: 'fdl-endpoint-edit-cancel',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact',
    text: '取消',
  });
  const endpointEditSaveBtn = el('button', {
    id: 'fdl-endpoint-edit-save',
    type: 'submit',
    className: 'fdl-btn fdl-btn-primary fdl-btn-compact fdl-btn-grow',
    text: '保存新地址',
  });
  const endpointEditorFormEl = el(
    'form',
    {
      id: 'fdl-endpoint-editor',
      className: 'fdl-endpoint-editor',
      autocomplete: 'off',
      novalidate: true,
      hidden: true,
    },
    [
      el('div', {className: 'fdl-endpoint-head'}, [
        el('span', {className: 'fdl-endpoint-title', text: '更换连接地址'}),
        endpointEditFpBadgeEl,
      ]),
      el('div', {className: 'fdl-cert-keep-note'}, [
        createShieldIcon('fdl-cert-keep-icon'),
        el('span', {
          text: '仅更换 HTTPS 地址（如局域网与公网域名切换），无需重新扫码或重填指纹；后续连接会继续核对原电脑同一证书。',
        }),
      ]),
      el('div', {className: 'fdl-field'}, [
        el('label', {
          className: 'fdl-field-label',
          htmlFor: 'fdl-endpoint-edit-input',
          text: '新的 HTTPS 地址',
        }),
        endpointEditInput,
      ]),
      endpointQuickChipsRowEl,
      endpointEditErrorEl,
      el('div', {className: 'fdl-btn-row'}, [endpointEditCancelBtn, endpointEditSaveBtn]),
    ]
  );

  const drawerForgetConfirmBtn = el('button', {
    type: 'button',
    className: 'fdl-btn fdl-btn-danger-solid fdl-btn-compact',
    text: '确认解除',
  });
  const drawerForgetCancelBtn = el('button', {
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact',
    text: '取消',
  });
  const drawerConfirmStripEl = el('div', {className: 'fdl-confirm-strip', hidden: true}, [
    el('span', {className: 'fdl-confirm-text', text: '解除后需重新扫描电脑端二维码或手动配对，确认解除？'}),
    el('div', {className: 'fdl-confirm-actions'}, [drawerForgetCancelBtn, drawerForgetConfirmBtn]),
  ]);

  const profileCardEl = el('section', {className: 'fdl-card fdl-card-wide', 'aria-label': '电脑配对信息'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createHostIcon('fdl-card-icon'),
        el('h3', {className: 'fdl-card-title', text: '电脑配对'}),
      ]),
      pairedBadgeEl,
    ]),
    profileBoxEl,
    profileNoteEl,
    profileErrorEl,
    el('div', {className: 'fdl-btn-row'}, [profileScanCameraBtn, profileScanImageBtn, drawerChangeEndpointBtn, drawerPairBtn, drawerForgetBtn]),
    endpointEditorFormEl,
    drawerConfirmStripEl,
  ]);

  // Card 4b: Placeable Screen Actions Guide (Mouse Move touchpad + Keyboard IME/Combo)
  const actionsBadgeEl = el('span', {
    id: 'fdl-actions-badge',
    className: 'fdl-badge',
    'data-fdl-tone': 'champagne',
    text: '待按需添加',
  });
  const actionTouchpadBadgeEl = el('span', {
    id: 'fdl-action-touchpad-state',
    className: 'fdl-badge',
    'data-fdl-tone': 'neutral',
    text: '未加入',
  });
  const actionKeyboardBadgeEl = el('span', {
    id: 'fdl-action-keyboard-state',
    className: 'fdl-badge',
    'data-fdl-tone': 'neutral',
    text: '未加入',
  });
  const actionsHintEl = el('p', {
    id: 'fdl-actions-hint',
    className: 'fdl-note',
    text: '可在「布局 → 添加」放置「鼠标移动」和「键盘」。',
  });
  const addWheelBtn = el('button', {
    id:'fd-add-wheel', type:'button', className:'fdl-btn fdl-btn-surface fdl-btn-compact', text:'添加滚轮'
  });
  const actionsOpenLayoutBtn = el('button', {
    id: 'fdl-actions-open-layout-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface fdl-btn-compact fdl-btn-block',
    text: '前往「布局 → 添加」放置',
  });
  const actionsSensValueEl = el('span', {
    id: 'fdl-sens-value',
    className: 'fdl-badge fdl-note-mono',
    'data-fdl-tone': 'champagne',
    text: `${readJoystickSensitivity().toFixed(2)}×`,
  });
  const actionsSensResetBtn = el('button', {
    id: 'fdl-sens-reset-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact fdl-sens-reset',
    text: '默认',
    hidden: Math.abs(readJoystickSensitivity() - DEFAULT_JOYSTICK_SENSITIVITY) < 0.01,
  });
  const actionsSensSliderEl = el('input', {
    id: 'fdl-sens-slider',
    className: 'fdl-slider',
    type: 'range',
    min: '20',
    max: '200',
    step: '5',
    value: String(Math.round(readJoystickSensitivity() * 100)),
    'aria-label': '鼠标移动、摇杆和拖动灵敏度（0.2 倍至 2.0 倍）',
  });
  const actionsSensBoxEl = el('div', {className: 'fdl-sens-box'}, [
    el('div', {className: 'fdl-sens-head'}, [
      el('label', {className: 'fdl-sens-label', htmlFor: 'fdl-sens-slider', text: '鼠标灵敏度'}),
      el('div', {className: 'fdl-sens-vals'}, [actionsSensResetBtn, actionsSensValueEl]),
    ]),
    actionsSensSliderEl,
    el('div', {className: 'fdl-sens-ends', 'aria-hidden': 'true'}, [
      el('span', {text: '0.2× 精细'}),
      el('span', {text: '2.0× 疾速'}),
    ]),
  ]);

  const reachHint = () => dragReachEnabled()
    ? '按住左键拉远并停留片刻，光标会继续移动。回拉或松手停止。'
    : '手停，光标就停。按住左键时，另一根手指可以在桌面接着拖。';
  const reachHelp = el('p', {className:'fdl-note', id:'fd-reach-hint', text:reachHint()});
  const reachSwitch = el('button', {
    type:'button', role:'switch', id:'fd-reach', className:'fd-reach',
    'aria-checked': String(dragReachEnabled()), 'aria-describedby':'fd-reach-hint'
  }, [el('span', {text:'左键拉远后持续拖动'}),
      el('span', {className:'fdl-switch', 'aria-hidden':'true', 'aria-checked':String(dragReachEnabled())},
        [el('span', {className:'fdl-switch-thumb'})])]);
  reachSwitch.addEventListener('click', () => {
    setDragReach(!dragReachEnabled());
    reachSwitch.setAttribute('aria-checked', String(dragReachEnabled()));
    reachSwitch.lastElementChild.setAttribute('aria-checked', String(dragReachEnabled()));
    reachHelp.textContent = reachHint();
  });
  actionsSensBoxEl.append(reachSwitch, reachHelp);
  const actionsCardEl = el('section', {className: 'fdl-card fdl-card-wide', 'aria-label': '画面自由动作：鼠标移动与键盘'}, [
    el('div', {className: 'fdl-card-head'}, [
      el('div', {className: 'fdl-card-label-group'}, [
        createTouchpadIcon('fdl-card-icon'),
        el('h3', {className: 'fdl-card-title', text: '屏幕动作'}),
      ]),
      actionsBadgeEl,
    ]),
    el('div', {className: 'fdl-actions-status-grid'}, [
      el('div', {className: 'fdl-actions-status-item'}, [
        el('span', {className: 'fdl-actions-status-name'}, [
          createTouchpadIcon('fdl-actions-mini-icon'),
          el('span', {text: '鼠标移动'}),
        ]),
        actionTouchpadBadgeEl,
      ]),
      el('div', {className: 'fdl-actions-status-item'}, [
        el('span', {className: 'fdl-actions-status-name'}, [
          createKeyboardIcon('fdl-actions-mini-icon'),
          el('span', {text: '键盘'}),
        ]),
        actionKeyboardBadgeEl,
      ]),
    ]),
    el('p', {className: 'fdl-note', text: '单指慢滑微调，快划走远。双指缩放或平移，点左上角倍率恢复全图。'}),
    actionsSensBoxEl,
    actionsHintEl,
    el('div',{className:'fd-action-buttons'},[actionsOpenLayoutBtn,addWheelBtn]),
  ]);

  const desktopTools = mountDesktopTools(closePanel);
  const receiveButton=el('button',{type:'button',className:'fdl-btn fdl-btn-surface',text:'从电脑接收文件'});
  const incomingText=el('p',{className:'fdl-note',role:'status',text:'也可在电脑端 Fold Desk 主窗口点击「发文件到手机」。单个文件最大 512 MB。'});
  const receiveAccept=el('button',{className:'fdl-btn',type:'button',text:'接收并保存'});
  const receiveCancel=el('button',{className:'fdl-btn fdl-btn-surface',type:'button',text:'取消'});
  const incomingButtons=el('div',{className:'fdl-btn-row'},[receiveCancel,receiveAccept]);
  incomingButtons.hidden=true;
  const incomingCard=el('section',{className:'fdl-card fd-inbox'},[
    el('h3',{className:'fdl-card-title','aria-label':'电脑到手机'},['电脑',glyph('right','',16),'手机']),incomingText,receiveButton,incomingButtons]);
  receiveButton.addEventListener('click',()=>{
    try{
      if(!safeApi.getState().fileReceive)throw new Error('请连接已更新的电脑端');
      safeApi.downloads.open();closePanel();
    }catch(err){incomingText.textContent=sanitizeUiMessage(err.message,'无法接收文件，请重试');}
  });
  receiveAccept.addEventListener('click',()=>void safeApi.downloads.accept());
  receiveCancel.addEventListener('click',()=>safeApi.downloads.cancel());
  window.addEventListener('folddesk:inbox',({detail})=>{
    if(destroyed)return;
    incomingCard.setAttribute('aria-busy',String(!detail.done && !detail.offer));
    incomingText.textContent=detail.text;
    receiveAccept.hidden=!detail.offer;incomingButtons.hidden=detail.done;receiveButton.hidden=!detail.done;
    if(detail.offer){
      drawerEl.classList.remove('fdl-image-only');
      if(!drawerOpen)openPanel();
      expand('share',true);
    }else if(detail.done)announce(detail.text);
  });
  const imagePanel = mountPhoneImage(openImagePanel,closePanel,safeApi.sendPicture);
  const drawerBodyEl = el('div', {className: 'fdl-drawer-body fd-grouped'});
  const noticeCard = mountNoticeCard(drawerBodyEl,()=>{
    if (destroyed || pairingDialog.open) return;
    drawerEl.classList.remove('fdl-image-only');
    openPanel();
    expand('notice',true);
    document.getElementById('fd-open-notice')?.focus({preventScroll:true});
  });
  const noticeRoot=drawerBodyEl.querySelector('#fdl-notice-card');
  const summaries={};
  const tabs=el('div',{className:'fd-tabs',role:'tablist','aria-label':'控制面板'});
  const displayToggle=el('button',{id:'fd-open-display',type:'button',className:'fd-display-toggle','aria-expanded':'false'},
    [createBitrateIcon(),el('span',{text:'画面与流量'}),createChevronIcon()]);
  const displayDetails=el('div',{className:'fd-screen-details',id:'fd-display-options',hidden:true},
    [bitrateCardEl,trafficCardEl,desktopTools.screen]);
  displayToggle.setAttribute('aria-controls',displayDetails.id);
  displayToggle.onclick=()=>{
    displayDetails.hidden=!displayDetails.hidden;
    displayToggle.setAttribute('aria-expanded',String(!displayDetails.hidden));
  };
  const sections=[
    ['connect','连接',[hudStripBtn,connCardEl,displayToggle,displayDetails,profileCardEl]],
    ['input','输入',[actionsCardEl]],
    ['notice','通知',[noticeRoot]],
    ['sound','声音',[micCardEl]],
    ['share','传输',[incomingCard,imagePanel.card,desktopTools.record]],
  ];
  let opened='';
  function expand(id,scroll=false) {
    const changed=opened!==id;
    opened=id;
    const current=sections.findIndex(([key])=>id===key);
    tabs.style.setProperty('--tab-index',String(current));
    for (const [key,,cards,button] of sections) {
      const active=id===key;
      button.setAttribute('aria-selected',String(active));
      button.tabIndex=active?0:-1;
      for (const card of cards) card.classList.toggle('fd-shut',!active);
    }
    if (scroll || changed) drawerBodyEl.scrollTop=0;
    if (scroll && changed && !quietMotion.matches && drawerBodyEl.animate) {
      tabAnimation?.cancel();
      tabAnimation=drawerBodyEl.animate([{opacity:.6,transform:'translateY(5px)'},{opacity:1,transform:'none'}],
        {duration:155,easing:'cubic-bezier(.2,.8,.2,1)'});
    }
    if (id==='notice' && changed) void noticeCard.refresh();
    if (changed && drawerOpen && (id==='connect' || id==='sound')) renderSamples();
  }
  const quietMotion=window.matchMedia('(prefers-reduced-motion: reduce)');
  let tabAnimation, exitTimeout=0;
  for(const group of sections) {
    const [id,title,cards]=group;
    for (let i=0;i<cards.length;i++) if (!cards[i].id) cards[i].id='fd-sub-'+id+i;
    const detail=summaries[id]=el('span',{className:'sr-only'});
    const button=el('button',{id:'fd-open-'+id,type:'button',className:'fd-tab',role:'tab','aria-controls':cards.map(c=>c.id).join(' ')},
      [el('span',{text:title}),detail]);
    group.push(button);
    button.addEventListener('click',()=>expand(id,true));
    tabs.append(button);
    drawerBodyEl.append(...cards);
  }
  tabs.onkeydown=e=>{
    const i=sections.findIndex(row=>row[0]===opened);
    const next=({Home:0,End:4,ArrowLeft:(i+4)%5,ArrowRight:(i+1)%5})[e.key];
    if(!Number.isInteger(next))return;
    e.preventDefault();
    expand(sections[next][0],true);
    sections[next][3].focus({preventScroll:true});
  };
  expand('connect');
  summaries.display=el('span',{className:'fd-screen-summary'});
  displayToggle.insertBefore(summaries.display,displayToggle.lastChild);
  summaries.share.textContent='文件互传与录屏';
  summaries.input.textContent='自定义按键';
  const noticeBadge=noticeRoot.querySelector('#fdl-notice-badge');
  const noticeSummary=()=>{
    summaries.notice.textContent=noticeBadge.textContent.trim()||'已关闭';
    summaries.notice.parentElement.toggleAttribute('data-alert',noticeRoot.hasAttribute('data-attention'));
  };
  const noticeObserver=new MutationObserver(noticeSummary);
  noticeObserver.observe(noticeBadge,{subtree:true,childList:true,characterData:true});
  noticeObserver.observe(noticeRoot,{attributes:true,attributeFilter:['data-attention']});
  noticeSummary();
  let lastNoticePaired = null;

  const drawerEl = el(
    'section',
    {
      id: 'fdl-drawer',
      className: 'fdl-drawer',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-labelledby': 'fdl-drawer-title',
      tabindex: '-1',
    },
    [drawerHeaderEl, tabs, drawerBodyEl]
  );

  const drawerScrimEl = el('div', {className: 'fdl-drawer-scrim', 'aria-hidden': 'true'});
  const drawerLayerEl = el(
    'div',
    {id: 'fdl-drawer-layer', className: 'fdl-drawer-layer', hidden: true},
    [drawerScrimEl, drawerEl]
  );

  // 4. Pairing Modal Dialog (<dialog>) — QR Scan Primary Entry + Collapsible Manual Fallback
  const pairingBackdropFallbackEl = el('div', {
    className: 'fdl-dialog-backdrop-fallback',
    hidden: true,
    'aria-hidden': 'true',
  });

  const pairingCloseXBtn = el(
    'button',
    {
      id: 'fdl-pairing-close-x',
      type: 'button',
      className: 'fdl-icon-btn',
      'aria-label': '关闭配对窗口',
    },
    [createCloseIcon()]
  );

  const pairingEventNoteEl = el('p', {className: 'fdl-inline-info', hidden: true});
  const pairingSwitchEndpointTipEl = el('p', {
    className: 'fdl-inline-info',
    text: '提示：若仅因路由器/网段变化或局域网与公网切换连接同一台电脑，无需解除配对；可直接扫电脑端“同步新地址”二维码，或在断开状态下点“更换地址”粘贴新地址，后续仍会核对原电脑同一证书。',
    hidden: true,
  });

  // Hero QR Scan Section inside Pairing Modal
  const modalScanCameraLabelEl = el('span', {text: COPY_SCAN_CAMERA});
  const modalScanCameraBtn = el(
    'button',
    {
      id: 'fdl-modal-scan-camera-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-primary fdl-btn-scan-hero',
    },
    [createQrScanIcon('fdl-btn-icon'), modalScanCameraLabelEl]
  );
  const modalScanImageLabelEl = el('span', {text: COPY_SCAN_IMAGE});
  const modalScanImageBtn = el(
    'button',
    {
      id: 'fdl-modal-scan-image-btn',
      type: 'button',
      className: 'fdl-btn fdl-btn-surface fdl-btn-block',
    },
    [createImageIcon('fdl-btn-icon'), modalScanImageLabelEl]
  );
  const modalScanErrorEl = el('p', {
    id: 'fdl-modal-scan-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });
  const modalScanHeroEl = el('div', {className: 'fdl-scan-hero'}, [
    el('div', {className: 'fdl-scan-hero-head'}, [
      el('span', {className: 'fdl-scan-hero-kicker', text: '推荐方式'}),
      el('span', {className: 'fdl-scan-hero-tag', text: '扫码自动连接'}),
    ]),
    el('p', {
      className: 'fdl-scan-hero-desc',
      text: '在电脑端打开 Fold Desk 并展示一次性配对二维码，用手机扫码即可自动完成校验、配对并直连。',
    }),
    el('div', {className: 'fdl-scan-hero-actions'}, [
      modalScanCameraBtn,
      modalScanImageBtn,
    ]),
    el('p', {
      className: 'fdl-field-hint',
      text: '仅在点击扫码后请求相机或图片读取；扫码过程与配对凭据均在原生层安全处理。',
    }),
    modalScanErrorEl,
  ]);

  // Collapsible Secondary Manual Fallback Section
  const manualToggleLabelEl = el('span', {text: `${COPY_MANUAL_ENTRY}（备选）`});
  const manualToggleBtn = el(
    'button',
    {
      id: 'fdl-manual-toggle-btn',
      type: 'button',
      className: 'fdl-manual-toggle',
      'aria-expanded': 'false',
      'aria-controls': 'fdl-manual-section',
    },
    [manualToggleLabelEl, createChevronIcon('fdl-manual-chevron')]
  );

  const endpointInput = el('input', {
    id: 'fdl-pair-endpoint',
    className: 'fdl-input',
    type: 'url',
    inputmode: 'url',
    name: 'fdl_endpoint',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: '例如 https://192.168.1.8:8443',
    required: true,
  });

  const fpCounterEl = el('span', {
    id: 'fdl-pair-fp-counter',
    className: 'fdl-field-counter',
    text: '0 / 64 位',
  });

  const fpInput = el('textarea', {
    id: 'fdl-pair-fingerprint',
    className: 'fdl-textarea',
    name: 'fdl_fingerprint',
    rows: '3',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    placeholder: '粘贴或输入电脑端显示的 64 位十六进制 SHA-256 指纹',
    required: true,
  });

  const fpPreviewCodeEl = el('span', {
    className: 'fdl-fp-preview-code',
    text: '输入后将按每 4 位分段展示，方便与电脑屏幕逐段核对',
  });

  const fpPreviewBoxEl = el('div', {className: 'fdl-fp-preview'}, [
    el('span', {className: 'fdl-fp-preview-label', text: '指纹分段核对预览'}),
    fpPreviewCodeEl,
  ]);

  const codeInput = el('input', {
    id: 'fdl-pair-code',
    className: 'fdl-input',
    type: 'password',
    name: 'fdl_onetime_code',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    enterkeyhint: 'done',
    placeholder: '输入电脑端显示的一次性配对码',
    required: true,
  });

  const codeToggleBtn = el('button', {
    id: 'fdl-pair-code-toggle',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface fdl-secret-toggle',
    'aria-pressed': 'false',
    'aria-label': '显示一次性配对码',
    text: '显示',
  });

  const pairingErrorEl = el('p', {
    id: 'fdl-pair-error',
    className: 'fdl-inline-alert',
    role: 'alert',
    hidden: true,
  });

  const manualSectionEl = el('div', {id: 'fdl-manual-section', className: 'fdl-manual-section', hidden: true}, [
    el('div', {className: 'fdl-verify-callout'}, [
      createShieldIcon('fdl-verify-callout-icon'),
      el('p', {
        className: 'fdl-verify-callout-text',
        text: '手动配对时，请从电脑端屏幕上确认证书 SHA-256 指纹与 HTTPS 地址，逐段核对一致后再提交。',
      }),
    ]),
    el('div', {className: 'fdl-field'}, [
      el('div', {className: 'fdl-field-head'}, [
        el('label', {className: 'fdl-field-label', htmlFor: 'fdl-pair-endpoint', text: '电脑端 HTTPS 地址'}),
      ]),
      endpointInput,
      el('p', {className: 'fdl-field-hint', text: '由电脑端给出的完整 https:// 地址（含端口号）。'}),
    ]),
    el('div', {className: 'fdl-field'}, [
      el('div', {className: 'fdl-field-head'}, [
        el('label', {className: 'fdl-field-label', htmlFor: 'fdl-pair-fingerprint', text: '证书 SHA-256 指纹（64 位十六进制）'}),
        fpCounterEl,
      ]),
      fpInput,
      fpPreviewBoxEl,
      el('p', {className: 'fdl-field-hint', text: '支持直接粘贴带冒号或空格的指纹，提交时将自动清理分隔符；请务必在电脑端亲自核对。'}),
    ]),
    el('div', {className: 'fdl-field'}, [
      el('div', {className: 'fdl-field-head'}, [
        el('label', {className: 'fdl-field-label', htmlFor: 'fdl-pair-code', text: '一次性配对码'}),
      ]),
      el('div', {className: 'fdl-secret-row'}, [codeInput, codeToggleBtn]),
      el('p', {
        className: 'fdl-field-hint',
        text: '面板不会存储配对码或其他认证信息，配对令牌仅由原生层安全保存。',
      }),
    ]),
    pairingErrorEl,
  ]);

  const dialogForgetBtn = el('button', {
    id: 'fdl-dialog-forget-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-danger-subtle fdl-btn-compact',
    text: '解除已有配对',
    hidden: true,
  });

  const dialogForgetConfirmBtn = el('button', {
    type: 'button',
    className: 'fdl-btn fdl-btn-danger-solid fdl-btn-compact',
    text: '确认解除',
  });
  const dialogForgetCancelBtn = el('button', {
    type: 'button',
    className: 'fdl-btn fdl-btn-ghost fdl-btn-compact',
    text: '取消',
  });
  const dialogConfirmStripEl = el('div', {className: 'fdl-confirm-strip', hidden: true}, [
    el('span', {className: 'fdl-confirm-text', text: '确认清除当前电脑配对？原生令牌将被移除。'}),
    el('div', {className: 'fdl-confirm-actions'}, [dialogForgetCancelBtn, dialogForgetConfirmBtn]),
  ]);

  const pairingCancelBtn = el('button', {
    id: 'fdl-pair-cancel-btn',
    type: 'button',
    className: 'fdl-btn fdl-btn-surface',
    text: '关闭',
  });

  const pairingSubmitBtn = el('button', {
    id: 'fdl-pair-submit-btn',
    type: 'submit',
    className: 'fdl-btn fdl-btn-primary',
    text: '核对指纹并配对',
    hidden: true,
  });

  const pairingFormEl = el(
    'form',
    {
      id: 'fdl-pairing-form',
      className: 'fdl-dialog-form',
      method: 'dialog',
      autocomplete: 'off',
      novalidate: true,
    },
    [
      el('div', {className: 'fdl-dialog-header'}, [
        el('div', {className: 'fdl-drawer-brand'}, [
          el('span', {className: 'fdl-brand-mark', 'aria-hidden': 'true'}, [createFoldMarkIcon()]),
          el('div', {className: 'fdl-drawer-titles'}, [
            el('h2', {id: 'fdl-pairing-title', className: 'fdl-dialog-title', text: '连接电脑 · Fold Desk'}),
            el('p', {id: 'fdl-pairing-desc', className: 'fdl-dialog-subtitle', text: '扫码连接电脑，或选择从图库选取二维码与手动输入'}),
          ]),
        ]),
        pairingCloseXBtn,
      ]),
      el('div', {className: 'fdl-dialog-body'}, [
        pairingSwitchEndpointTipEl,
        pairingEventNoteEl,
        modalScanHeroEl,
        manualToggleBtn,
        manualSectionEl,
        dialogConfirmStripEl,
      ]),
      el('div', {className: 'fdl-dialog-footer'}, [
        dialogForgetBtn,
        pairingCancelBtn,
        pairingSubmitBtn,
      ]),
    ]
  );

  const pairingDialog = el(
    'dialog',
    {
      id: 'fdl-pairing-dialog',
      className: 'fdl-dialog',
      'aria-labelledby': 'fdl-pairing-title',
      'aria-describedby': 'fdl-pairing-desc',
    },
    [pairingFormEl]
  );

  const isFallbackDialog = ensureDialogCompat(pairingDialog, pairingBackdropFallbackEl);

  // 5. Independent Live Toast & Screen-Reader Live Region
  const toastEl = el('div', {
    id: 'fdl-toast',
    className: 'fdl-toast',
    role: 'status',
    'aria-live': 'polite',
    hidden: true,
  });

  const srLiveEl = el('div', {
    id: 'fdl-sr-live',
    className: 'fdl-sr-only',
    'aria-live': 'polite',
    'aria-atomic': 'true',
  });

  // -------------------------------------------------------------------------
  // Mount into Existing desk.html DOM (Zero Modification to Existing Elements)
  // -------------------------------------------------------------------------

  const mountedNodes = [];
  const appEl = document.getElementById('app');
  const stageEl = document.querySelector('.stage');
  const topbarLeft = document.querySelector('.topbar-left');
  const topbarActions = document.querySelector('.topbar-actions');
  const topbar = document.querySelector('.topbar');
  const stageCardEl = document.querySelector('#stage-overlay .state-card');
  const overlayActionsEl = document.getElementById('overlay-actions');
  const overlayTitleEl = document.getElementById('overlay-title');
  const overlayLayoutBtnEl = document.getElementById('overlay-layout-btn');
  const hostRoot = appEl || document.body;

  let fallbackDockEl = null;

  if (topbarActions) {
    const chip=topbarLeft?.querySelector('.status-pill');
    if (chip) {
      chip.removeAttribute('role');
      chip.removeAttribute('aria-live');
      chip.querySelector('#status-label')?.setAttribute('aria-live','polite');
      entryBtn.prepend(...chip.children);
      chip.append(entryBtn);
    } else topbarActions.prepend(entryBtn);
    mountedNodes.push(entryBtn);

    if (topbarLeft) {
      topbarLeft.appendChild(micPillBtn);
      mountedNodes.push(micPillBtn);
    } else {
      topbarActions.insertBefore(micPillBtn, entryBtn);
      mountedNodes.push(micPillBtn);
    }
  } else if (topbar) {
    topbar.appendChild(micPillBtn);
    topbar.appendChild(entryBtn);
    mountedNodes.push(micPillBtn, entryBtn);
  } else {
    fallbackDockEl = el('div', {className: 'fdl-fallback-dock'}, [micPillBtn, entryBtn]);
    hostRoot.appendChild(fallbackDockEl);
    mountedNodes.push(fallbackDockEl);
  }

  // The live counters belong to Connection. Never take pixels from the video.
  desktopTools.mount(stageEl||hostRoot);
  // Mount unpaired quick-scan entry, paired host chip, and quick settings link inside landing state card
  if (stageCardEl) {
    if (overlayTitleEl && overlayTitleEl.parentNode === stageCardEl) {
      stageCardEl.insertBefore(stageHostPillEl, overlayTitleEl);
    } else {
      stageCardEl.insertBefore(stageHostPillEl, stageCardEl.firstChild);
    }
    if (overlayActionsEl && overlayActionsEl.parentNode === stageCardEl) {
      stageCardEl.insertBefore(stageScanBoxEl, overlayActionsEl);
    } else {
      stageCardEl.appendChild(stageScanBoxEl);
    }
    if (overlayLayoutBtnEl && overlayLayoutBtnEl.parentNode === stageCardEl) {
      stageCardEl.insertBefore(stageNetBtn, overlayLayoutBtnEl);
    } else {
      stageCardEl.appendChild(stageNetBtn);
    }
    mountedNodes.push(stageHostPillEl, stageScanBoxEl, stageNetBtn);
  }

  hostRoot.appendChild(drawerLayerEl);
  hostRoot.appendChild(bitrateLayerEl);
  hostRoot.appendChild(imeDockEl);
  document.body.appendChild(pairingBackdropFallbackEl);
  document.body.appendChild(pairingDialog);
  (topbar || document.body).appendChild(toastEl);
  document.body.appendChild(srLiveEl);
  mountedNodes.push(
    drawerLayerEl,
    bitrateLayerEl,
    imeDockEl,
    pairingBackdropFallbackEl,
    pairingDialog,
    toastEl,
    srLiveEl
  );

  // -------------------------------------------------------------------------
  // Feedback, Focus & Credential Hygiene Helpers
  // -------------------------------------------------------------------------

  function announce(message) {
    const clean = sanitizeUiMessage(message, '');
    if (!clean || destroyed) return;
    srLiveEl.textContent = '';
    window.requestAnimationFrame(() => {
      if (!destroyed) srLiveEl.textContent = clean;
    });
  }

  function showErrorToast(message) {
    if (drawerOpen || pairingDialog.open) return; // Errors there have an inline destination.
    const clean = sanitizeUiMessage(message, '');
    if (!clean || destroyed) return;
    window.clearTimeout(toastTimer);
    toastEl.textContent = clean;
    toastEl.setAttribute('data-fdl-error', 'true');
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      if (destroyed) return;
      toastEl.hidden = true;
      toastEl.textContent = '';
      toastEl.removeAttribute('data-fdl-error');
    }, 3200);
  }

  function restoreFocus(target, fallback) {
    const candidate =
      target && target instanceof HTMLElement && target.isConnected && !target.disabled && !target.hidden
        ? target
        : fallback;
    if (candidate && candidate instanceof HTMLElement && candidate.isConnected && !candidate.disabled) {
      candidate.focus();
    }
  }

  function wipePairingSecrets() {
    codeInput.value = '';
    codeInput.type = 'password';
    codeToggleBtn.textContent = '显示';
    codeToggleBtn.setAttribute('aria-pressed', 'false');
    codeToggleBtn.setAttribute('aria-label', '显示一次性配对码');
  }

  function updateFingerprintPreview() {
    const info = inspectFingerprint(fpInput.value);
    if (info.empty) {
      fpCounterEl.textContent = '0 / 64 位';
      fpCounterEl.removeAttribute('data-fdl-valid');
      fpPreviewBoxEl.removeAttribute('data-fdl-valid');
      fpPreviewCodeEl.textContent = '输入后将按每 4 位分段展示，方便与电脑屏幕逐段核对';
      return;
    }
    if (info.invalidChars) {
      fpCounterEl.textContent = `含非十六进制字符（${info.length} / 64 位）`;
      fpCounterEl.setAttribute('data-fdl-valid', 'invalid');
      fpPreviewBoxEl.removeAttribute('data-fdl-valid');
      fpPreviewCodeEl.textContent = '仅允许输入 0–9、A–F 十六进制字符（可含冒号或空格分隔）';
      return;
    }
    if (info.valid) {
      fpCounterEl.textContent = '64 / 64 位 · 格式有效';
      fpCounterEl.setAttribute('data-fdl-valid', 'true');
      fpPreviewBoxEl.setAttribute('data-fdl-valid', 'true');
      fpPreviewCodeEl.textContent = formatGroupedFingerprint(info.hex);
      return;
    }
    fpCounterEl.textContent = `${info.length} / 64 位`;
    fpCounterEl.setAttribute('data-fdl-valid', info.length > 64 ? 'invalid' : 'false');
    fpPreviewBoxEl.removeAttribute('data-fdl-valid');
    fpPreviewCodeEl.textContent = formatGroupedFingerprint(info.hex);
  }

  // Native insets exclude the in-app typing bar. Preserve overlay coordinates
  // during folds, even as the combination keys change the bar height.
  const imeObserver=typeof ResizeObserver==='function' ? new ResizeObserver(()=>{
    const height=imeDockEl.offsetHeight;
    if (!destroyed && appEl) appEl.style.setProperty('--fd-ime-inset',height+'px');
  }) : null;
  imeObserver?.observe(imeDockEl);
  let imeOpenedAt = 0;
  let imePreOpenViewportH = 0;
  let imePreOpenViewportW = 0;
  let imeSawKbShrink = false;
  let systemImeVisible = null;
  let imeHideTimer = 0;
  let imeTurningUntil = 0;

  function onSystemIme(event) {
    if (typeof event.detail?.visible !== 'boolean') return;
    const wasShown = systemImeVisible;
    systemImeVisible = event.detail.visible;
    if (systemImeVisible) {
      window.clearTimeout(imeHideTimer);
    } else if (wasShown && imeOpen && !imePcMode && !imeCombosOpen) {
      // Android may briefly withdraw the IME while changing window axes.
      // A subsequent visible inset cancels the pending close.
      window.clearTimeout(imeHideTimer);
      imeHideTimer = window.setTimeout(() => {
        if (!destroyed && !systemImeVisible && imeOpen && !imePcMode && !imeCombosOpen) {
          closeImeBar({restore: false});
        }
      }, Math.max(180, imeTurningUntil - performance.now()));
    }
  }

  function onDeskOrientation() {
    if (imeOpen && !imePcMode) {
      imeTurningUntil = performance.now() + 750;
      imeSawKbShrink = false;
      if (!imeCombosOpen && document.activeElement !== imeTextareaEl) {
        try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
      }
    }
    syncAvailableViewport();
  }

  function syncSensitivityDrawerUI(sens = readJoystickSensitivity()) {
    actionsSensSliderEl.value = String(Math.round(sens * 100));
    actionsSensValueEl.textContent = `${sens.toFixed(2)}×`;
    actionsSensResetBtn.hidden = Math.abs(sens - DEFAULT_JOYSTICK_SENSITIVITY) < 0.01;
    updateBitrateSliderVisual(actionsSensSliderEl);
  }
  syncSensitivityDrawerUI();

  function syncAvailableViewport() {
    if (destroyed) return;
    const vv = window.visualViewport;
    const left = vv ? Math.round(vv.offsetLeft) : 0;
    const top = vv ? Math.round(vv.offsetTop) : 0;
    const width = Math.max(200, Math.round(vv ? vv.width : window.innerWidth));
    const height = Math.max(160, Math.round(vv ? vv.height : window.innerHeight));
    for (const node of [drawerLayerEl, bitrateLayerEl]) {
      node.style.setProperty('--fdl-vp-left', `${left}px`);
      node.style.setProperty('--fdl-vp-top', `${top}px`);
      node.style.setProperty('--fdl-vp-width', `${width}px`);
      node.style.setProperty('--fdl-vp-height', `${height}px`);
    }
    if (appEl) {
      // Shrink the real flex workspace when soft keyboard reduces visualViewport height
      // (both Android WebView adjustResize and visualViewport-only mobile engines).
      const layoutH = window.innerHeight || height;
      if (vv && height < layoutH - 4) {
        appEl.style.height = `${height}px`;
      } else {
        appEl.style.removeProperty('height');
      }
    }
    // API 30+ supplies actual IME visibility. Only older WebViews need a
    // height estimate. A fold or turn invalidates the old height baseline.
    if (systemImeVisible === null && imeOpen && !imePcMode && !imeCombosOpen && imePreOpenViewportH > 200) {
      if (Math.abs(width - imePreOpenViewportW) > 24) {
        imePreOpenViewportW = width;
        imePreOpenViewportH = height;
        imeSawKbShrink = false;
      }
      const shrink = imePreOpenViewportH - height;
      if (shrink > 110) {
        imeSawKbShrink = true;
      } else if ((imeSawKbShrink && shrink < 45 || shrink < -110)
          && performance.now() > Math.max(imeTurningUntil, imeOpenedAt + 450)) {
        imeSawKbShrink = false;
        closeImeBar({restore: false});
        return;
      }
    }

  }

  function updateBitrateSliderVisual(slider) {
    const min = Number(slider.min);
    const max = Number(slider.max);
    const val = Number(slider.value);
    const pct = max > min ? ((val - min) / (max - min)) * 100 : 0;
    slider.style.setProperty('--pct', `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`);
  }

  function syncCustomBitrateInputs(kbps, force) {
    const val = kbps >= MIN_BITRATE_KBPS && kbps <= MAX_BITRATE_KBPS ? kbps : 1500;
    popCustomSliderEl.value = String(val);
    updateBitrateSliderVisual(popCustomSliderEl);
    const displayVal = kbps >= MIN_BITRATE_KBPS && kbps <= MAX_BITRATE_KBPS ? String(kbps) : '';
    if (force || document.activeElement !== popCustomInputEl) {
      popCustomInputEl.value = displayVal;
    }
    if (force || document.activeElement !== drawerCustomInputEl) {
      drawerCustomInputEl.value = displayVal;
    }
  }

  function openBitratePopover() {
    if (destroyed || bitratePopOpen) return;
    syncAvailableViewport();
    if (drawerOpen) closePanel({restore: false});
    if (imeOpen) closeImeBar({restore: false});
    bitratePopReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : hudStripBtn;
    bitratePopOpen = true;
    bitrateLayerEl.hidden = false;
    hudStripBtn.setAttribute('aria-expanded', 'true');
    syncCustomBitrateInputs(Math.round(safeNumber(state.bitrateKbps)), true);
    render();
    popBitrateCloseBtn.focus();
  }

  function closeBitratePopover({restore = true} = {}) {
    if (!bitratePopOpen) return;
    bitratePopOpen = false;
    bitrateLayerEl.hidden = true;
    hudStripBtn.setAttribute('aria-expanded', 'false');
    render();
    if (restore) {
      const target = bitratePopReturnFocus;
      bitratePopReturnFocus = null;
      restoreFocus(entryBtn, entryBtn);
    } else {
      bitratePopReturnFocus = null;
    }
  }

  function clearLatchedModifiers() {
    if (!latchedModifiers.size) return;
    latchedModifiers.clear();
    renderImeMeta();
  }

  function renderImeMeta() {
    for (const [id, btn] of imeModBtns.entries()) {
      btn.setAttribute('aria-pressed', latchedModifiers.has(id) ? 'true' : 'false');
    }
    imeExtraEl.hidden = !imeCombosOpen;
    imePcKeypadEl.hidden = !imePcMode;
    imeCombosBtn.setAttribute('aria-expanded', imeCombosOpen ? 'true' : 'false');
    imeCombosBtn.setAttribute('data-latched', latchedModifiers.size > 0 ? 'true' : 'false');
    imeModeBtn.setAttribute('data-mode', imeInstantMode ? 'instant' : 'draft');
    imeModeBtn.setAttribute('aria-pressed', imeInstantMode ? 'true' : 'false');
    imeModeBtn.textContent = imeInstantMode ? '直发' : '整句';
    imePcModeBtn.setAttribute('aria-pressed', imePcMode ? 'true' : 'false');
    imePcModeBtn.textContent = imePcMode ? '电脑输入法·开' : '电脑输入法';

    const val = imeValue();
    if (imePcMode) {
      imeTextareaEl.placeholder = '物理键已启用（点此处切回手机输入法）';
    } else if (latchedModifiers.size > 0) {
      const names = IME_MODIFIERS.filter(m => latchedModifiers.has(m.id)).map(m => m.label).join('+');
      imeTextareaEl.placeholder = `${names} + 输入键位…`;
    } else {
      imeTextareaEl.placeholder = imeInstantMode
        ? '输入文字直送电脑焦点…'
        : '输入整句，点发送提交…';
    }

    if (imePcMode) {
      imeStatusEl.textContent = '标准物理键直发 · 由远端当前输入法组字选词';
      imeStatusEl.setAttribute('data-tone', 'mod');
    } else if (imeComposing) {
      imeStatusEl.textContent = englishDirect ? '英文逐字直发' : '正在选词，确认后发送';
      imeStatusEl.setAttribute('data-tone', 'composing');
    } else if (latchedModifiers.size > 0) {
      const names = IME_MODIFIERS.filter(m => latchedModifiers.has(m.id)).map(m => m.label).join(' + ');
      imeStatusEl.textContent = `待发组合：${names} + 下一键`;
      imeStatusEl.setAttribute('data-tone', 'mod');
    } else {
      imeStatusEl.textContent = imeInstantMode
        ? '默认直发 · 确认文字直送焦点'
        : '整句模式 · 支持换行与分段';
      imeStatusEl.removeAttribute('data-tone');
    }

    if (val) {
      const check = validateControlText(val);
      if (!check.ok) {
        imeCounterEl.textContent = '含禁用控制符';
      } else if (check.withinSingleLimit) {
        imeCounterEl.textContent = `${check.codePoints}/${MAX_TEXT_CODE_POINTS} 字 · ${check.jsonBytes}/${MAX_TEXT_JSON_BYTES}B`;
      } else {
        const split = splitControlText(val);
        imeCounterEl.textContent = `${check.codePoints} 字 · 自动分 ${split.chunks.length} 条`;
      }
    } else {
      imeCounterEl.textContent = `≤${MAX_TEXT_CODE_POINTS} 字/条`;
    }

    if (imeError) {
      imeErrorEl.textContent = imeError;
      imeErrorEl.hidden = false;
    } else {
      imeErrorEl.textContent = '';
      imeErrorEl.hidden = true;
    }

    const hasPendingDraft = Boolean(val) && !imeComposing;
    imeEnglishBtn.hidden = !imeInstantMode || imePcMode || hasPendingDraft;
    imeEnglishBtn.setAttribute('aria-pressed',String(englishDirect));
    imeEnglishBtn.title=englishDirect?'英文逐字直发已开启，轻点改为选词后发送':'开启英文逐字直发';
    const showVisibleBox = !imeInstantMode || hasPendingDraft;
    const floatingDirect = !showVisibleBox && !imeCombosOpen && !imePcMode && !imeError;

    imeHint.hidden=showVisibleBox||imePcMode;
    imeDirect.setAttribute('aria-pressed',String(imeInstantMode));
    imeDraft.setAttribute('aria-pressed',String(!imeInstantMode));
    imeFiles.disabled=imeImage.disabled=imeComposing||Boolean(imeInstantMode && hasPendingDraft);
    imeSendBtn.hidden=imePcMode;
    imeSendBtn.disabled = state.status !== 'connected' || !val || (imeInstantMode && !hasPendingDraft);
    imeNewlineBtn.disabled = imeComposing || state.status !== 'connected';

    // In default direct-send mode (no non-composing draft text), keep the full-width blue textbox hidden
    // even while Android IMEs hold English/Pinyin in setComposingText, keeping the focused 1x1 proxy alive.
    imeDockEl.setAttribute('data-fdl-stealth', showVisibleBox ? 'false' : 'true');
    imeDockEl.setAttribute('data-fdl-floating', floatingDirect ? 'true' : 'false');
    imeTextareaEl.classList.toggle('is-stealth', !showVisibleBox);
    if (!showVisibleBox && imeTextareaEl.style.height) {
      imeTextareaEl.style.removeProperty('height');
    }
  }

  function autoResizeImeTextarea() {
    if (imeTextareaEl.classList.contains('is-stealth')) {
      if (imeTextareaEl.style.height) imeTextareaEl.style.removeProperty('height');
      return;
    }
    imeTextareaEl.style.height = 'auto';
    const nextH = Math.max(32, Math.min(60, imeTextareaEl.scrollHeight));
    imeTextareaEl.style.height = `${nextH}px`;
  }

  function sendComboChord(chord) {
    imeError = '';
    if (state.status !== 'connected') {
      imeError = '请先建立直连后再发送按键';
      renderImeMeta();
      return false;
    }
    if (typeof safeApi.sendKeys !== 'function') {
      imeError = '当前环境未提供快捷键发送接口';
      renderImeMeta();
      return false;
    }
    const ok = safeApi.sendKeys(chord);
    if (!ok) {
      imeError = '发送快捷键失败，请检查连接状态';
      renderImeMeta();
      return false;
    }
    renderImeMeta();
    return true;
  }

  function triggerImeComboSpec(spec) {
    let chord = [...spec.keys];
    if (spec.combinable && latchedModifiers.size > 0) {
      const combined = [...latchedModifiers];
      for (const k of chord) {
        if (!combined.includes(k) && combined.length < 4) combined.push(k);
      }
      chord = combined;
      latchedModifiers.clear();
    }
    sendComboChord(chord);
  }

  function submitControlText(raw) {
    imeError = '';
    if (state.status !== 'connected') {
      imeError = '请先建立直连后再发送文字';
      renderImeMeta();
      return false;
    }
    const split = splitControlText(raw);
    if (!split.ok) {
      imeError = split.reason;
      renderImeMeta();
      return false;
    }
    if (typeof safeApi.sendText !== 'function') {
      imeError = '当前环境未提供文本输入控制接口';
      renderImeMeta();
      return false;
    }
    const ok = safeApi.sendText(raw);
    if (!ok) {
      imeError = '文本未能发送，请确认直连通道处于打开状态';
      renderImeMeta();
      return false;
    }
    renderImeMeta();
    return true;
  }

  function flushImeTextarea({allowComposing = false,event} = {}) {
    imeFlushScheduled = false;
    if (destroyed || (imeComposing && !allowComposing)) return false;
    const raw = (imeInstantMode ? committedText(imeValue(),event) : imeValue()).replace(/\r\n?/g, '\n');
    if (!raw) {
      if (allowComposing) imeComposing = false;
      renderImeMeta();
      return false;
    }

    // If user latched Ctrl/Alt/Win/Shift and typed a single ASCII key, send as combo via sendKeys.
    if (latchedModifiers.size > 0 && raw.length === 1 && ASCII_CHAR_TO_KEY_ID[raw]) {
      imeComposing = false;
      resetImeValue();
      autoResizeImeTextarea();
      const keyId = ASCII_CHAR_TO_KEY_ID[raw];
      const chord = [...latchedModifiers];
      if (!chord.includes(keyId) && chord.length < 4) chord.push(keyId);
      latchedModifiers.clear();
      return sendComboChord(chord);
    }

    // Validate before clearing so invalid control chars or disconnected state never silently drop draft text.
    if (state.status !== 'connected') {
      imeError = '请先建立直连后再发送文字';
      renderImeMeta();
      return false;
    }
    const split = splitControlText(raw);
    if (!split.ok) {
      imeError = split.reason;
      renderImeMeta();
      return false;
    }
    if (typeof safeApi.sendText !== 'function') {
      imeError = '当前环境未提供文本输入控制接口';
      renderImeMeta();
      return false;
    }

    // Clear BEFORE dispatching so trailing duplicate input/compositionend events never double-send.
    imeComposing = false;
    resetImeValue();
    autoResizeImeTextarea();
    return submitControlText(raw);
  }

  function scheduleImeFlush() {
    if (imeFlushScheduled) return;
    imeFlushScheduled = true;
    queueMicrotask(flushImeTextarea);
  }

  function syncLayoutPresenceFromStore(detail) {
    if (detail && typeof detail.hasTouchpad === 'boolean' && typeof detail.hasKeyboard === 'boolean') {
      layoutPresence = {
        hasTouchpad: detail.hasTouchpad,
        hasKeyboard: detail.hasKeyboard,
        hasWheel: detail.hasWheel,
        hasRight: detail.hasRight,
      };
      return;
    }
    try {
      const items = readLayout();
      layoutPresence = {
        hasTouchpad: items.some(it => Array.isArray(it.keys) && it.keys.length === 1 && it.keys[0] === 'MouseMove'),
        hasKeyboard: items.some(it => Array.isArray(it.keys) && it.keys.length === 1 && it.keys[0] === 'VirtualKeyboard'),
        hasWheel: items.some(it => it.keys[0] === 'MouseWheel'),
        hasRight: items.some(it => it.keys[0] === 'MouseRight'),
      };
    } catch {
      layoutPresence = {hasTouchpad: false, hasKeyboard: false};
    }
  }

  function dispatchImeState() {
    window.dispatchEvent(new CustomEvent('folddesk:ime-state', {detail: {open: imeOpen}}));
  }

  function openImeBar(triggerEl) {
    if (destroyed || state.status !== 'connected') return false;
    syncAvailableViewport();
    if (drawerOpen) closePanel({restore: false});
    if (bitratePopOpen) closeBitratePopover({restore: false});
    imeReturnFocus =
      triggerEl instanceof HTMLElement
        ? triggerEl
        : document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    imeOpen = true;
    directIme.reset();
    languageOverride=null;
    editorMode();
    window.clearTimeout(imeHideTimer);
    imeOpenedAt = performance.now();
    imeSawKbShrink = false;
    imePreOpenViewportW = Math.round(window.visualViewport ? window.visualViewport.width : window.innerWidth);
    imePreOpenViewportH = Math.max(
      160,
      Math.round(window.visualViewport ? window.visualViewport.height : window.innerHeight)
    );
    imeCombosOpen = false;
    imePcMode = false;
    imeError = '';
    imeComposing = false;
    if (imeInstantMode) resetImeValue();
    imeDockEl.hidden = false;
    if (appEl) appEl.setAttribute('data-fdl-ime-open', 'true');
    renderImeMeta();
    dispatchImeState();
    // Focus synchronously inside user gesture to invoke system default IME via WebView InputConnection.
    try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
    if (typeof safeApi.requestKeyboard === 'function') {
      Promise.resolve(safeApi.requestKeyboard(true)).catch(() => {});
    }
    window.requestAnimationFrame(() => {
      if (!destroyed && imeOpen && !imePcMode && document.activeElement !== imeTextareaEl) {
        try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
      }
      syncAvailableViewport();
    });
    window.setTimeout(() => {
      if (!destroyed && imeOpen && !imePcMode && document.activeElement !== imeTextareaEl) {
        try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
      }
      syncAvailableViewport();
    }, 120);
    return true;
  }

  function closeImeBar({restore = true} = {}) {
    if (!imeOpen) return false;
    window.clearTimeout(imeHideTimer);
    imeOpen = false;
    directIme.reset();
    editorMode();
    imeCombosOpen = false;
    imePcMode = false;
    imeComposing = false;
    imeFlushScheduled = false;
    imeError = '';
    latchedModifiers.clear();
    if (imeInstantMode) {
      imeTextareaEl.value = '';
    }
    imeTextareaEl.blur();
    imeDockEl.hidden = true;
    if (appEl) appEl.setAttribute('data-fdl-ime-open', 'false');
    dispatchImeState();
    if (typeof safeApi.requestKeyboard === 'function') {
      Promise.resolve(safeApi.requestKeyboard(false)).catch(() => {});
    }
    window.requestAnimationFrame(syncAvailableViewport);
    if (restore) {
      const target = imeReturnFocus;
      imeReturnFocus = null;
      restoreFocus(target, entryBtn);
    } else {
      imeReturnFocus = null;
    }
    return true;
  }

  function toggleImeBar(triggerEl) {
    if (imeOpen) {
      closeImeBar({restore: false});
      return false;
    }
    return openImeBar(triggerEl);
  }

  function isEffectivePaired() {
    return hasLivePairedSignal ? Boolean(state.paired) : Boolean(profile.paired);
  }

  function getHostDisplayName() {
    return profile.name || '已配对电脑';
  }

  function canScanPair() {
    return typeof safeApi.scanPair === 'function';
  }

  function getEffectiveDiscovery() {
    const supported = typeof safeApi.setDiscoveryAllowed === 'function';
    const available = hasDiscoveryAvailableInfo
      ? Boolean(state.discoveryAvailable)
      : profile.hasDiscoveryAvailable
        ? Boolean(profile.discoveryAvailable)
        : false;
    const allowed = hasDiscoveryAllowedInfo
      ? Boolean(state.discoveryAllowed)
      : profile.hasDiscoveryAllowed
        ? Boolean(profile.discoveryAllowed)
        : true;
    return {supported, available, allowed};
  }

  // -------------------------------------------------------------------------
  // Render View from State & Profile
  // -------------------------------------------------------------------------

  // Keep frequent samples out of the controls, focus management and permission UI.
  function changeText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }
  function changeAttr(node, key, value) {
    if (node.getAttribute(key) !== value) node.setAttribute(key, value);
  }
  function renderRates(isConnected, targetKbps, acceptedKbps) {
    const encoderKbps = state.encoderKbps;
    const hasVideoSample = Boolean(state.hasVideoSample && state.videoBps !== null);
    const hasTrafficSample = Boolean(
      state.hasTrafficSample && (state.upBps !== null || state.downBps !== null)
    );
    const hasTotalBytes =
      state.upBytes !== null && state.downBytes !== null && (hasTrafficSample || state.upBytes + state.downBytes > 0);
    const totalBytesVal = hasTotalBytes ? state.upBytes + state.downBytes : null;

    const displayTargetKbps = acceptedKbps !== null && !state.bitratePending ? acceptedKbps : targetKbps;
    const targetCompact = formatKbpsCompact(displayTargetKbps) + (state.bitratePending ? '…' : '');
    const videoCompact = hasVideoSample ? formatBpsCompact(state.videoBps) : '—';
    const upCompact = hasTrafficSample ? formatBpsCompact(state.upBps) : '—';
    const downCompact = hasTrafficSample ? formatBpsCompact(state.downBps) : '—';
    const totalCompact = hasTotalBytes ? formatBytesCompact(totalBytesVal) : '—';

    if (hudStripBtn.hidden !== !isConnected) hudStripBtn.hidden = !isConnected;

    changeAttr(hudStripBtn, 'aria-expanded', bitratePopOpen ? 'true' : 'false');
    changeText(hudTargetValEl, targetCompact);
    if (encoderKbps !== null && (displayTargetKbps === 0 || Math.abs(encoderKbps - displayTargetKbps) >= 50)) {
      changeText(hudEncEl, `(${formatKbpsCompact(encoderKbps)})`);
      if (hudEncEl.hidden !== false) hudEncEl.hidden = false;
    } else {
      changeText(hudEncEl, '');
      if (hudEncEl.hidden !== true) hudEncEl.hidden = true;
    }
    changeText(hudVideoValEl, videoCompact);
    changeAttr(hudVideoValEl, 'data-empty', hasVideoSample ? 'false' : 'true');
    const perfParts = [];
    if (state.videoFps !== null) perfParts.push(`${state.videoFps}fps`);
    if (state.rttMs !== null) perfParts.push(`${state.rttMs}ms`);
    if (perfParts.length) {
      changeText(hudPerfEl, `· ${perfParts.join(' ')}`);
      if (hudPerfEl.hidden !== false) hudPerfEl.hidden = false;
    } else {
      changeText(hudPerfEl, '');
      if (hudPerfEl.hidden !== true) hudPerfEl.hidden = true;
    }
    changeText(hudUpValEl, upCompact);
    changeAttr(hudUpValEl, 'data-empty', hasTrafficSample ? 'false' : 'true');
    changeText(hudDownValEl, downCompact);
    changeAttr(hudDownValEl, 'data-empty', hasTrafficSample ? 'false' : 'true');
    changeText(hudTotalValEl, totalCompact);
    changeAttr(hudTotalValEl, 'data-empty', hasTotalBytes ? 'false' : 'true');


    changeAttr(hudStripBtn,
      'aria-label',
      `目标码率 ${formatKbpsFull(displayTargetKbps)}，实测视频 ${hasVideoSample ? formatBps(state.videoBps) : '暂无样本'}，上行 ${hasTrafficSample ? formatBps(state.upBps) : '暂无样本'}，下行 ${hasTrafficSample ? formatBps(state.downBps) : '暂无样本'}，本次累计 ${hasTotalBytes ? formatBytes(totalBytesVal) : '暂无样本'}，点击设置码率`
    );

    // 1c. Bitrate Quick Popover Telemetry & Preset State
    if (acceptedKbps !== null) {
      changeText(popAcceptedValEl, formatKbpsFull(acceptedKbps));
      changeAttr(popAcceptedValEl, 'data-empty', 'false');
      changeText(popAcceptedSubEl, state.bitratePending
        ? `已发送 ${formatKbpsFull(targetKbps)}，等待电脑生效`
        : '电脑已生效的目标设置');
    } else {
      changeText(popAcceptedValEl, formatKbpsFull(targetKbps));
      changeAttr(popAcceptedValEl, 'data-empty', 'false');
      changeText(popAcceptedSubEl, isConnected ? '等待电脑确认目标设置' : '连接后自动下发给电脑');
    }
    changeText(popEncoderValEl, encoderKbps !== null ? `${encoderKbps} kbps` : '暂无样本');
    changeAttr(popEncoderValEl, 'data-empty', encoderKbps !== null ? 'false' : 'true');
    const encSubParts = [];
    if (state.videoCodec) {
      const detail = [state.videoEncoder, state.captureKind ? state.captureKind.toUpperCase() : '', state.transportMode === 'turbo' ? '极速' : ''].filter(Boolean).join('·');
      encSubParts.push(detail ? `${state.videoCodec.toUpperCase()} (${detail})` : state.videoCodec.toUpperCase());
    }
    if (state.videoFps !== null) encSubParts.push(`${state.videoFps}fps`);
    if (state.rttMs !== null) encSubParts.push(`RTT ${state.rttMs}ms`);
    if (state.jitterMs !== null) encSubParts.push(`缓冲 ${state.jitterMs}ms`);
    changeText(popEncoderSubEl, encSubParts.length ? encSubParts.join(' · ') : '电脑实时编码目标');
    changeText(popVideoValEl, hasVideoSample ? formatBps(state.videoBps) : '暂无样本');
    changeAttr(popVideoValEl, 'data-empty', hasVideoSample ? 'false' : 'true');
    const ratesText = hasTrafficSample ? upCompact+' · '+downCompact : '暂无样本';
    if (ratesText !== popSessionRatesEl.textContent) {
      if (hasTrafficSample) popSessionRatesEl.replaceChildren(glyph('up','',16),formatBpsCompact(state.upBps),' · ',
        glyph('down','',16),formatBpsCompact(state.downBps));
      else popSessionRatesEl.textContent = ratesText;
    }
    changeAttr(popSessionRatesEl, 'data-empty', hasTrafficSample ? 'false' : 'true');
    changeText(popSessionTotalEl, hasTotalBytes ? `累计 ${formatBytes(totalBytesVal)}` : '累计 暂无样本');

    changeText(videoRateValEl, hasVideoSample ? formatBps(state.videoBps) : '暂无视频样本');
    changeAttr(videoRateValEl, 'data-empty', hasVideoSample ? 'false' : 'true');
    changeText(trafficTotalBadgeEl, hasTotalBytes ? `本次累计 ${formatBytes(totalBytesVal)}` : '本次累计 —');

    changeText(upRateEl, hasTrafficSample ? formatBps(state.upBps) : '暂无样本');
    changeText(upTotalEl, hasTotalBytes ? `累计 ${formatBytes(state.upBytes)}` : '累计 —');
    upBarFillEl.style.transform = 'scaleX(' + (hasTrafficSample ? computeRatePercent(state.upBps) / 100 : 0) + ')';

    changeText(downRateEl, hasTrafficSample ? formatBps(state.downBps) : '暂无样本');
    changeText(downTotalEl, hasTotalBytes ? `累计 ${formatBytes(state.downBytes)}` : '累计 —');
    downBarFillEl.style.transform = 'scaleX(' + (hasTrafficSample ? computeRatePercent(state.downBps) / 100 : 0) + ')';

    const encNote = encoderKbps !== null ? `编码器目标 ${encoderKbps} kbps` : '';
    const combinedBitrateInfo = [state.bitrateMessage, encNote]
      .filter(Boolean)
      .filter((item, idx, arr) => arr.indexOf(item) === idx && !(idx > 0 && arr[0].includes(String(encoderKbps))))
      .join(' · ');
    if (combinedBitrateInfo) {
      changeText(bitrateStateMsgEl, combinedBitrateInfo);
      if (bitrateStateMsgEl.hidden !== false) bitrateStateMsgEl.hidden = false;
    } else {
      changeText(bitrateStateMsgEl, '');
      if (bitrateStateMsgEl.hidden !== true) bitrateStateMsgEl.hidden = true;
    }
  }

  function renderSamples() {
    showLatency();
    const connected=state.status==='connected';
    if (drawerOpen && connected && !state.standby && isEffectivePaired()) {
      const route=ROUTE_META[VALID_ROUTES.has(state.route) ? state.route : 'unknown'];
      changeText(drawerStatusTextEl, route.label+(state.rttMs!=null?' · '+state.rttMs+' ms':''));
    }
    if (drawerOpen && opened==='sound' && state.mic) {
      const level = Math.max(0,Math.min(100,safeApi.getState?.()?.micLevel || 0));
      if (micScale.value !== level) micScale.value=level;
    }
    if (bitratePopOpen || (drawerOpen && opened==='connect')) {
      renderRates(connected,Math.round(safeNumber(state.bitrateKbps)),state.acceptedBitrateKbps);
    }
  }

  let remainingTimer=0, holdEnd=0;
  function showLatency() {
    if (state.standby && !remainingTimer) {
      holdEnd = Date.now() + 60000*(state.standbyMinutes ?? 5);
      remainingTimer = window.setInterval(showLatency,1000);
    } else if (!state.standby && remainingTimer) {
      clearInterval(remainingTimer);
      remainingTimer=0;
    }
    const left=Math.max(0, Math.ceil((holdEnd-Date.now())/1000));
    const value=state.standby ? Math.floor(left/60)+':'+String(left%60).padStart(2,'0')
      : state.status==='connected' && state.route==='direct' && state.rttMs!=null ? state.rttMs+' ms' : '';
    if (latency.textContent!==value) latency.textContent=value;
    if (value && !state.standby && !latency.hasAttribute('data-live')) latency.setAttribute('data-live','');
    if ((!value || state.standby) && latency.hasAttribute('data-live')) latency.removeAttribute('data-live');
  }

  function render() {
    if (destroyed) return;

    const paired = isEffectivePaired();
    const statusInfo = STATUS_META[state.status] || STATUS_META.idle;
    const routeKey = VALID_ROUTES.has(state.route) ? state.route : 'unknown';
    const routeInfo = ROUTE_META[routeKey];
    const isConnected = state.status === 'connected';
    const canControl=isConnected && !state.standby && routeKey==='direct';
    desktopTools.update(canControl,paired,state.transportMode);
    imagePanel.update(canControl,profile?.name,paired);
    const fileSupport=safeApi.getState?.()?.fileReceive;
    receiveButton.disabled=!canControl || fileSupport!==true;
    changeText(receiveButton, !isConnected?'连接电脑后可接收':!canControl?'等待恢复直连':
      fileSupport===false?'需更新电脑端':fileSupport===true?'从电脑接收文件':'正在检查接收能力…');
    receiveAccept.disabled=!canControl;
    const minutes = state.standbyMinutes ?? 5;
    const duration = minutes ? minutes + ' 分钟' : '关闭';
    if (holdSlider.value !== String(minutes)) holdSlider.value = String(minutes);
    holdSlider.setAttribute('aria-valuetext', duration);
    holdSlider.disabled = !!state.standby;
    holdLess.disabled = !!state.standby || !minutes;
    holdMore.disabled = !!state.standby || minutes === 30;
    if (holdValue.textContent !== duration) holdValue.textContent = duration;
    const hint = !minutes ? '切到后台立即断开，返回时自动重连。'
      : isConnected && state.standbySupported === false ? '电脑端升级到 0.6.22 后生效。现在切到后台仍会断开。'
      : '退到后台时暂停画面、声音和操作。超时后断开，返回时自动重连。';
    if (holdHint.textContent !== hint) holdHint.textContent = hint;
    const isConnecting = state.status === 'connecting';
    const hostName = getHostDisplayName();
    const scanSupported = canScanPair();
    const scanBusy = busy.scan;
    connPrimaryBtn.setAttribute('aria-busy',String(!!(isConnecting || busy.connect)));
    pairingSubmitBtn.setAttribute('aria-busy',String(!!busy.pair));
    const scanCameraBusy = scanBusy && busy.scanMode === 'camera';
    const scanImageBusy = scanBusy && busy.scanMode === 'image';

    const guarding = state.voiceLead !== 'off';
    const collecting = state.mic || guarding;
    const preparingVoice = state.voiceLead === 'opening';
    const voiceLabel = state.micSilenced ? '系统静音' : state.mic ? '正发送给电脑' : preparingVoice ? '准备收音' : guarding ? '本机收音' : '未采集';

    // 1. Topbar Entry Button
    let entryTone = 'neutral';
    let entrySub = routeInfo.short;
    if (!paired) {
      entryTone = 'unpaired';
      entrySub = '未配对';
    } else if (state.occupied && state.status === 'error') {
      entrySub = '在线';
    } else if (state.status === 'error' || routeKey === 'blocked') {
      entryTone = 'blocked';
      entrySub = routeKey === 'blocked' ? '直连受阻' : '异常';
    } else if (state.standby) {
      entryTone = 'keep';
      entrySub = '保持';
    } else if (isConnecting || routeKey === 'pending') {
      entryTone = 'pending';
      entrySub = isConnecting ? '连接中' : '检测中';
    } else if (routeKey === 'direct' && isConnected) {
      entryTone = 'direct';
      entrySub = '直连';
    } else if (isConnected) {
      entryTone = 'direct';
      entrySub = '已连';
    } else {
      entryTone = 'neutral';
      entrySub = statusInfo.label;
    }

    entryBtn.setAttribute('data-fdl-tone', entryTone);
    const occupied = state.occupied && state.status === 'error';
    entrySubEl.textContent = occupied || (isConnected && !state.standby) ? entrySub : '';
    showLatency();
    const chip=entryBtn.parentElement;
    if (chip) chip.dataset.tone=entryTone;
    entryBtn.setAttribute(
      'aria-label',
      paired
        ? `Fold Desk 联网控制，${hostName}，当前${occupied ? '电脑在线，会话占用' : statusInfo.label}，${routeInfo.label}${collecting ? '，麦克风' + voiceLabel : ''}`
        : 'Fold Desk 扫码连接电脑与联网控制，当前未配对'
    );

    // 1b. Ensure IME bar closes cleanly when not connected
    if (!isConnected && imeOpen) {
      closeImeBar({restore: false});
    }

    // 1b-2. Placeable Screen Actions Discovery Card inside Drawer
    const hasTouchpad = Boolean(layoutPresence.hasTouchpad);
    const hasKeyboard = Boolean(layoutPresence.hasKeyboard);
    actionTouchpadBadgeEl.textContent = hasTouchpad ? '已放置' : '未加入';
    actionTouchpadBadgeEl.setAttribute('data-fdl-tone', hasTouchpad ? 'direct' : 'champagne');
    actionKeyboardBadgeEl.textContent = hasKeyboard ? '已放置' : '未加入';
    actionKeyboardBadgeEl.setAttribute('data-fdl-tone', hasKeyboard ? 'direct' : 'champagne');
    const wheelPlaced = Boolean(layoutPresence.hasWheel);
    actionsBadgeEl.textContent = wheelPlaced ? '独立滚轮' : layoutPresence.hasRight ? '右键兼滚轮' : '未放置滚轮';
    actionsBadgeEl.setAttribute('data-fdl-tone', wheelPlaced ? 'direct' : 'neutral');
    actionsHintEl.textContent = wheelPlaced
      ? '滑动滚轮翻页，轻点上下两端滚动一格。'
      : layoutPresence.hasRight ? '上下滑动右键可滚页。添加滚轮后，右键只响应点击。' : '添加滚轮后，可以单独摆放，滑动翻页。';
    addWheelBtn.hidden = wheelPlaced;
    actionsOpenLayoutBtn.textContent = hasTouchpad && hasKeyboard ? '管理布局' : '添加屏幕动作';

    // Telemetry sample resolution (strictly distinguishes real samples vs empty states)
    const targetKbps = Math.round(safeNumber(state.bitrateKbps));
    const acceptedKbps = state.acceptedBitrateKbps;
    renderRates(isConnected, targetKbps, acceptedKbps);
    for (const [kbps, btn] of popBitrateBtns.entries()) {
      btn.setAttribute('aria-pressed', kbps === targetKbps ? 'true' : 'false');
      btn.disabled = busy.bitrate;
    }
    popCustomInputEl.disabled = busy.bitrate;
    popCustomSliderEl.disabled = busy.bitrate;
    popCustomApplyBtn.disabled = busy.bitrate;
    if (state.bitrateMessage) {
      popBitrateMsgEl.textContent = state.bitrateMessage;
      popBitrateMsgEl.hidden = false;
    } else {
      popBitrateMsgEl.textContent = '';
      popBitrateMsgEl.hidden = true;
    }
    if (errors.bitrate) {
      popBitrateErrEl.textContent = errors.bitrate;
      popBitrateErrEl.hidden = false;
    } else {
      popBitrateErrEl.textContent = '';
      popBitrateErrEl.hidden = true;
    }

    if (imeOpen) renderImeMeta();
    if (lastNoticePaired !== paired) {
      lastNoticePaired = paired;
      noticeCard.setPaired(paired);
    }

    // Keep the stop control reachable during both local lookback and transmission.
    const hasMicMsg = Boolean(state.micMessage && state.micMessage.trim());
    const visibleMic = collecting && isConnected && !state.standby;
    const micMode = state.micSilenced ? 'muted' : state.mic ? 'sending' : 'armed';
    micPillBtn.hidden = !visibleMic;
    if (topbar) {
      topbar.classList.toggle('fdl-with-mic', visibleMic);
      topbar.dataset.keep = String(!!state.standby);
    }
    micPillBtn.dataset.mic = micMode;
    showMicTime(visibleMic && micMode === 'sending');
    micPillBtn.disabled = busy.mic;
    micPillFullTextEl.textContent = busy.mic ? '停止中' : state.micSilenced ? '系统静音' : state.mic ? '发送中' : preparingVoice ? '准备收音' : '待命收音';
    micPillShortTextEl.textContent = busy.mic ? '停止' : state.micSilenced ? '静音' : state.mic ? '发送' : preparingVoice ? '准备' : '待命';
    micPillBtn.title = '麦克风' + voiceLabel + '，点击关闭麦克风和按需收音';
    micPillBtn.setAttribute('aria-label',micPillBtn.title);

    // 2b. Stage Overlay Scoped Pairing Entry, Booting Flag & Paired Host Chip
    const pairStateKnown = !state.booting && (hasProfileLoaded || hasLivePairedSignal);
    const showStageScan = pairStateKnown && !paired && !isConnecting && !isConnected;
    if (appEl) {
      const prevBooting = appEl.getAttribute('data-fdl-booting');
      const nextBooting = state.booting && state.status === 'idle' ? 'true' : 'false';
      if (prevBooting !== nextBooting) {
        appEl.setAttribute('data-fdl-booting', nextBooting);
        window.dispatchEvent(new Event('folddesk:boot-change'));
      }
      appEl.setAttribute('data-fdl-unpaired', showStageScan ? 'true' : 'false');
    }
    stageScanBoxEl.hidden = !showStageScan;
    stageNetBtn.hidden = !(pairStateKnown && paired && (state.status === 'error' || state.status === 'disconnected'));
    stageScanCameraBtn.disabled = scanBusy || busy.pair;
    stageScanCameraLabelEl.textContent = scanCameraBusy ? COPY_SCAN_CAMERA_BUSY : COPY_SCAN_CAMERA;
    stageScanImageBtn.disabled = scanBusy || busy.pair;
    stageScanImageLabelEl.textContent = scanImageBusy ? COPY_SCAN_IMAGE_BUSY : COPY_SCAN_IMAGE;
    stageManualBtn.disabled = scanBusy;
    if (errors.scan && showStageScan) {
      stageScanErrorEl.textContent = errors.scan;
      stageScanErrorEl.hidden = false;
    } else {
      stageScanErrorEl.textContent = '';
      stageScanErrorEl.hidden = true;
    }

    const showStageHost = pairStateKnown && paired && !isConnected;
    const wakeRoute = getEffectiveDiscovery();
    wakeBtn.hidden = !showStageHost || state.waking || state.hostAnswered || !wakeRoute.available ||
      !wakeRoute.allowed || typeof safeApi.wakeAndConnect !== 'function';
    wakeBtn.disabled = busy.forget || busy.discovery || busy.pair || scanBusy;
    const autoConnectPaused = manualDisconnected || profile.autoConnect === false;
    stageHostPillEl.hidden = !showStageHost;
    stageHostSubEl.hidden = isConnecting && !state.waking && wakeBtn.hidden && !state.hostAnswered;
    if (showStageHost) {
      stageHostNameEl.textContent = hostName;
      if (state.waking) {
        stageHostSubEl.textContent = 'N100 · 只唤醒这台电脑';
      } else if (!wakeBtn.hidden && !isConnecting) {
        stageHostSubEl.textContent = '电脑关机或睡眠时，可由 N100 唤醒';
      } else if (isConnecting) {
        stageHostSubEl.textContent = '正在建立点对点直连…';
      } else if (state.occupied && state.status === 'error') {
        stageHostSubEl.textContent = '电脑已回应 · 无需唤醒';
      } else if (state.status === 'error') {
        stageHostSubEl.textContent = '连接失败，可点击下方按钮重试';
      } else if (state.status === 'disconnected') {
        stageHostSubEl.textContent = '已断开连接 · 不会自动重连，请点下方按钮手动恢复';
      } else if (autoConnectPaused) {
        stageHostSubEl.textContent = '已暂停自动连接 · 请点下方按钮手动恢复连接';
      } else {
        stageHostSubEl.textContent = '已授权 · 可点击下方按钮连接电脑';
      }
    }

    // 3. Drawer Header
    const drawerTone = !paired ? 'champagne' : isConnected && !canControl ? 'pending' : statusInfo.tone;
    drawerStatusBadgeEl.setAttribute('data-fdl-tone', drawerTone);
    drawerEl.querySelector('#fdl-drawer-title').textContent=paired ? hostName : '配对电脑';
    drawerStatusTextEl.textContent = !paired ? '未配对' : state.standby ? '后台保持' : isConnected
      ? routeInfo.label+(state.rttMs!=null?' · '+state.rttMs+' ms':'') : statusInfo.label;
    if (paired) {
      drawerSubEl.textContent = profile.name
        ? `${profile.name} · 点对点无中继直连`
        : profile.endpoint
          ? profile.endpoint
          : '已配对电脑 · 点对点无中继直连';
    } else {
      drawerSubEl.textContent = '扫码连接电脑 · 保留悬浮按键与手动方向';
    }

    // 4. Connection & Verified Route Card
    connCardTitleEl.textContent = paired ? `${hostName}` : COPY_SCAN_CAMERA;
    routeBadgeEl.setAttribute('data-fdl-tone', !paired ? 'champagne' : routeInfo.tone);
    routeBadgeTextEl.textContent = !paired ? '未配对' : routeInfo.label;

    if (!paired) {
      routeDetailEl.textContent =
        '尚未配对电脑。在电脑打开 Fold Desk 显示一次性二维码，点击下方“扫码连接电脑”即可完成配对并直连。';
    } else if (isConnected) {
      routeDetailEl.textContent = routeInfo.detail;
    } else if (isConnecting) {
      routeDetailEl.textContent = `正在与 ${hostName} 核验固定证书并建立点对点直连…`;
    } else if (state.status === 'error') {
      routeDetailEl.textContent = `未能连接到 ${hostName}，请确认电脑端 Fold Desk 正在运行且网络畅通后重试。`;
    } else if (state.status === 'disconnected') {
      routeDetailEl.textContent = `已断开与 ${hostName} 的连接，下次回到前台不会自动重连；如需继续使用，请点击下方“重新连接”手动恢复。`;
    } else if (autoConnectPaused) {
      routeDetailEl.textContent = `已配对 ${hostName}（已暂停自动连接）；如需恢复，请点击下方“重新连接”手动连接。`;
    } else {
      routeDetailEl.textContent = `已授权 ${hostName}，可点击下方按钮立即连接电脑。`;
    }

    const safeStateMsg = sanitizeUiMessage(state.message, '');
    if (safeStateMsg) {
      connMessageEl.textContent = safeStateMsg;
      connMessageEl.hidden = false;
    } else {
      connMessageEl.textContent = '';
      connMessageEl.hidden = true;
    }

    if (errors.scan && !paired) {
      drawerScanErrorEl.textContent = errors.scan;
      drawerScanErrorEl.hidden = false;
    } else {
      drawerScanErrorEl.textContent = '';
      drawerScanErrorEl.hidden = true;
    }

    if (errors.connect) {
      connErrorEl.textContent = errors.connect;
      connErrorEl.hidden = false;
    } else {
      connErrorEl.textContent = '';
      connErrorEl.hidden = true;
    }

    // F01 Mobile Instant Consent Toggle (shown for ALL paired phones whenever host supports setDiscoveryAllowed)
    const discovery = getEffectiveDiscovery();
    const showDiscoveryControl = paired && discovery.supported;
    discoveryBoxEl.hidden = !showDiscoveryControl;
    if (showDiscoveryControl) {
      const bothActive = discovery.available && discovery.allowed;
      discoveryBoxEl.setAttribute('data-fdl-allowed', discovery.allowed ? 'true' : 'false');
      discoveryBoxEl.setAttribute('data-fdl-available', discovery.available ? 'true' : 'false');
      discoverySwitchBtn.setAttribute('aria-checked', discovery.allowed ? 'true' : 'false');
      discoverySwitchBtn.disabled = busy.discovery || busy.forget || scanBusy;

      discoveryHostStateEl.setAttribute('data-fdl-pc-on', discovery.available ? 'true' : 'false');
      discoveryHostStateEl.textContent = discovery.available
        ? '电脑端上次同步：已开启'
        : '电脑端上次同步：未开启';

      if (busy.discovery) {
        discoveryBadgeEl.setAttribute('data-fdl-tone', 'pending');
        discoveryBadgeTextEl.textContent = '更新中…';
      } else if (bothActive) {
        discoveryBadgeEl.setAttribute('data-fdl-tone', 'neutral');
        discoveryBadgeTextEl.textContent = '已开启';
      } else if (!discovery.allowed) {
        discoveryBadgeEl.setAttribute('data-fdl-tone', 'neutral');
        discoveryBadgeTextEl.textContent = '本机已关闭';
      } else {
        discoveryBadgeEl.setAttribute('data-fdl-tone', 'neutral');
        discoveryBadgeTextEl.textContent = '待电脑开启';
      }

      if (bothActive) {
        discoveryDescEl.textContent =
          '本手机已允许，且电脑端上次同步已开启，离开局域网时将协助建立直连。此开关仅改本手机本地偏好，可随时关闭；电脑端切换后需在家直连一次才能同步。';
      } else if (!discovery.allowed && discovery.available) {
        discoveryDescEl.textContent =
          '本手机已关闭外网直连协助（仅改本手机本地偏好，将不再联系公共信令；局域网或已有直连入口仍可用）。电脑端上次同步为已开启，电脑端切换后需在家直连一次才能同步。';
      } else if (discovery.allowed && !discovery.available) {
        discoveryDescEl.textContent =
          '本手机已允许外网直连协助，但电脑端上次同步时未开启，实际联网需电脑与手机同时开启才生效（可随时在此预先开/关本机偏好）。电脑端开启后请在家直连一次同步。';
      } else {
        discoveryDescEl.textContent =
          '本手机已关闭且电脑端上次同步时未开启外网直连协助，不会通过公共信令协助连接（同一局域网或已有直连入口仍可用）。此开关仅改本手机本地偏好，电脑端切换后需在家直连一次同步。';
      }

      discoverySyncEl.hidden = !busy.discovery;
      if (errors.discovery) {
        discoveryErrorEl.textContent = errors.discovery;
        discoveryErrorEl.hidden = false;
      } else {
        discoveryErrorEl.textContent = '';
        discoveryErrorEl.hidden = true;
      }
    } else {
      discoveryErrorEl.textContent = '';
      discoveryErrorEl.hidden = true;
      discoverySyncEl.hidden = true;
    }

    // Card 1 Actions: Unpaired -> prominent QR scan stack; Paired -> connect/disconnect/retry
    drawerScanBarEl.hidden = paired;
    drawerScanCameraBtn.disabled = scanBusy || busy.pair;
    drawerScanCameraLabelEl.textContent = scanCameraBusy ? COPY_SCAN_CAMERA_BUSY : COPY_SCAN_CAMERA;
    drawerScanImageBtn.disabled = scanBusy || busy.pair;
    drawerScanImageLabelEl.textContent = scanImageBusy ? COPY_SCAN_IMAGE_BUSY : COPY_SCAN_IMAGE;

    connPrimaryBtn.hidden = !paired;
    connPrimaryBtn.disabled = (busy.connect && !(isConnecting && busy.connect==='connect')) || scanBusy;
    connPrimaryBtn.classList.remove('fdl-btn-primary', 'fdl-btn-surface', 'fdl-btn-danger-subtle');
    if (isConnected) {
      connPrimaryBtn.textContent = busy.connect ? '正在断开…' : '断开连接';
      connPrimaryBtn.classList.add('fdl-btn-danger-subtle');
      connPrimaryBtn.setAttribute('data-fdl-action', 'disconnect');
    } else if (isConnecting) {
      connPrimaryBtn.textContent = busy.connect==='disconnect' ? '正在取消…' : '取消连接';
      connPrimaryBtn.classList.add('fdl-btn-surface');
      connPrimaryBtn.setAttribute('data-fdl-action', 'disconnect');
    } else {
      const actionLabel = state.status === 'error'
        ? '重试连接'
        : state.status === 'disconnected' || autoConnectPaused
          ? '重新连接'
          : '连接电脑';
      connPrimaryBtn.textContent = busy.connect ? '正在连接…' : actionLabel;
      connPrimaryBtn.classList.add('fdl-btn-primary');
      connPrimaryBtn.setAttribute('data-fdl-action', 'connect');
    }

    openPairFromConnBtn.classList.remove('fdl-btn-primary', 'fdl-btn-surface', 'fdl-btn-ghost', 'fdl-btn-grow');
    if (paired) {
      openPairFromConnBtn.classList.add('fdl-btn-surface');
      openPairFromConnBtn.textContent = '配对设置';
    } else {
      openPairFromConnBtn.classList.add('fdl-btn-ghost', 'fdl-btn-grow');
      openPairFromConnBtn.textContent = COPY_MANUAL_ENTRY;
    }
    openPairFromConnBtn.disabled = scanBusy;

    // 5. Microphone Capture Card
    micCardEl.classList.toggle('fdl-card-mic-live', collecting);
    micBadgeEl.setAttribute('data-fdl-tone', collecting ? 'live' : 'neutral');
    micBadgeTextEl.textContent = voiceLabel;

    const voice=safeApi.getState?.()||{};
    const output=voice.output||'pc';
    const automatic=!!voice.autoMic;
    summaries.connect.textContent=!paired?'扫码配对':(isConnected?routeInfo.label:statusInfo.label);
    summaries.sound.textContent=(collecting?voiceLabel:automatic?'按需':'手动')+' · '+({phone:'手机播放',both:'两端播放',pc:'电脑播放'})[output];
    summaries.sound.classList.toggle('fd-recording',collecting);
    summaries.display.textContent=(state.bitrateKbps? Number((state.bitrateKbps/1000).toFixed(2))+' Mbps':'自动')+' · 显示设置';
    autoMicButton.disabled=busySound || busy.mic || (!automatic && (!canControl || !voice.canMic));
    autoMicButton.setAttribute('aria-checked',String(automatic));
    autoMicButton.textContent=automatic?'按需已开':'按需开启';
    leadHint.textContent = automatic ?
      '已为这台电脑记住。前台连接时持续收音，电脑应用用麦才发送。退后台、断开或关闭即停麦并清空缓存。' :
      '按需开启后，每次前台连上这台电脑就收音。本机只暂存最近约 0.4 秒，电脑应用用麦才发送。';
    micToggleBtn.setAttribute('aria-pressed', String(collecting));
    micToggleBtn.classList.toggle('fdl-btn-danger-solid',collecting);
    micToggleBtn.classList.toggle('fdl-btn-surface',!collecting);
    micToggleLabelEl.textContent=busy.mic?'请稍候':collecting?'停止采集':'手动开启';
    micToggleBtn.disabled=busy.mic || (busySound && !guarding) || (!collecting && (!canControl || !voice.canMic));
    micScale.hidden=!state.mic;micScale.value=Math.max(0,Math.min(100,voice.micLevel||0));
    micRoute.hidden=!state.mic;
    micRoute.textContent=voice.micLevel<0?'等待电脑音频输出':voice.micLevel>0?'电脑端有输入 · '+voice.micLevel+'%':'电脑端暂未检测到声音';
    micHintEl.textContent=!isConnected?'连接电脑后即可设置声音。':
      !voice.audioReady?'请确认电脑端已更新到 0.6.9。':
      !voice.canMic?'未找到虚拟麦克风，请检查电脑音频设备。':
      '电脑应用选用 CABLE Output 后即可按需调用手机麦克风。可在托盘「应用音量设置」中单独指定输入。';
    for (const b of outputButtons) {
      b.setAttribute('aria-pressed',String(output===b.dataset.mode));
      b.disabled=busySound || !isConnected || !voice.audioReady;
    }
    audioExplanation.textContent=voice.outputPending?'正在等待电脑确认播放位置…':voice.outputError?'电脑声音回传失败，已停止。请检查默认播放设备后重试。':
      output==='phone'?'临时静音电脑默认扬声器，断开后恢复。其他输出设备仍可能发声。':
      output==='both'?'手机播放电脑声音，电脑保留当前音量。建议通话时戴耳机。':
      '仅手机会临时静音电脑默认扬声器。两端播放保留电脑原音量。';

    if (hasMicMsg) {
      micStateMsgEl.textContent = state.micMessage;
      micStateMsgEl.setAttribute('data-fdl-live', collecting ? 'true' : 'false');
      micStateMsgEl.hidden = false;
    } else {
      micStateMsgEl.textContent = '';
      micStateMsgEl.removeAttribute('data-fdl-live');
      micStateMsgEl.hidden = true;
    }

    if (errors.mic) {
      micErrorEl.textContent = errors.mic;
      micErrorEl.hidden = false;
    } else {
      micErrorEl.textContent = '';
      micErrorEl.hidden = true;
    }

    // 6. Session Traffic Telemetry Card (Real empty states when unsampled; video rate kept distinct)
    // 7. Manual Target Bitrate Card (Auto / Presets / Custom 500–12000 kbps integer)
    const currentKbps = targetKbps;
    bitrateCurrentBadgeEl.textContent = acceptedKbps !== null
      ? `已接受 ${formatKbpsFull(acceptedKbps)}`
      : `目标 ${formatKbpsFull(currentKbps)}`;
    for (const [kbps, btn] of bitrateBtns.entries()) {
      btn.setAttribute('aria-pressed', kbps === currentKbps ? 'true' : 'false');
      btn.disabled = busy.bitrate;
    }
    drawerCustomInputEl.disabled = busy.bitrate;
    drawerCustomApplyBtn.disabled = busy.bitrate;
    syncCustomBitrateInputs(currentKbps, false);

    if (errors.bitrate) {
      bitrateErrorEl.textContent = errors.bitrate;
      bitrateErrorEl.hidden = false;
    } else {
      bitrateErrorEl.textContent = '';
      bitrateErrorEl.hidden = true;
    }

    // 8. Paired Host Profile Card (displays name, lan, wan, endpoint, masked fingerprint)
    const canChangeEndpoint = paired && !isConnected && !isConnecting;
    if (!canChangeEndpoint && endpointEditorOpen) {
      endpointEditorOpen = false;
      errors.endpoint = '';
    }

    pairedBadgeEl.setAttribute('data-fdl-tone', paired ? 'connected' : 'champagne');
    pairedBadgeTextEl.textContent = paired ? '已配对' : '未配对';

    if (paired) {
      profileBoxEl.hidden = false;
      profileNameValEl.textContent = hostName;

      const hasLan = Boolean(profile.lan);
      const hasWan = Boolean(profile.wan);
      const hasEp = Boolean(profile.endpoint);
      const epMatchesLan = hasEp && hasLan && profile.endpoint === profile.lan;
      const epMatchesWan = hasEp && hasWan && profile.endpoint === profile.wan;

      if (hasEp && !epMatchesLan && !epMatchesWan) {
        profileEndpointRowEl.hidden = false;
        profileEndpointKeyEl.textContent = hasLan || hasWan ? '当前地址' : 'HTTPS 地址';
        profileEndpointValEl.textContent = profile.endpoint;
      } else if (hasEp && !hasLan && !hasWan) {
        profileEndpointRowEl.hidden = false;
        profileEndpointKeyEl.textContent = 'HTTPS 地址';
        profileEndpointValEl.textContent = profile.endpoint;
      } else {
        profileEndpointRowEl.hidden = true;
      }

      profileLanRowEl.hidden = !hasLan;
      if (hasLan) {
        profileLanValEl.textContent = profile.lan;
      }

      profileWanRowEl.hidden = !hasWan;
      if (hasWan) {
        profileWanValEl.textContent = profile.wan;
      }

      profileFpValEl.textContent = profile.fingerprint
        ? formatShortFingerprint(profile.fingerprint)
        : '已由原生层固定核验';

      profileNoteEl.textContent = canChangeEndpoint
        ? '访问令牌仅由原生层安全保存。如需在局域网与公网地址间切换，可直接点“更换地址”，继续核对原电脑同一证书。'
        : '访问令牌仅由原生层安全保存；如需更换连接地址，请先断开当前连接。';

      profileScanCameraBtn.hidden = true;
      profileScanImageBtn.hidden = true;
      drawerChangeEndpointBtn.hidden = !canChangeEndpoint;
      drawerChangeEndpointBtn.disabled = busy.endpoint || busy.forget || scanBusy;
      drawerChangeEndpointBtn.setAttribute('aria-expanded', endpointEditorOpen ? 'true' : 'false');
      drawerChangeEndpointBtn.textContent = endpointEditorOpen ? '收起更换地址' : '更换地址';
      drawerChangeEndpointBtn.classList.remove('fdl-btn-primary', 'fdl-btn-surface');
      drawerChangeEndpointBtn.classList.add(endpointEditorOpen ? 'fdl-btn-surface' : 'fdl-btn-primary');
      drawerPairBtn.textContent = '重新配对';
      drawerPairBtn.classList.remove('fdl-btn-ghost');
      drawerPairBtn.classList.add('fdl-btn-surface');
      drawerPairBtn.disabled = scanBusy || busy.forget;
      drawerForgetBtn.hidden = false;
      drawerForgetBtn.disabled = busy.forget || busy.endpoint || scanBusy;
    } else {
      profileBoxEl.hidden = true;
      drawerConfirmForget = false;
      endpointEditorOpen = false;
      errors.endpoint = '';
      profileNoteEl.textContent = '尚未配对电脑。优先使用“扫码连接电脑”，也可从图库选取二维码或手动输入配对信息。';
      profileScanCameraBtn.hidden = false;
      profileScanCameraBtn.disabled = scanBusy || busy.pair;
      profileScanCameraLabelEl.textContent = scanCameraBusy ? COPY_SCAN_CAMERA_BUSY : COPY_SCAN_CAMERA;
      profileScanImageBtn.hidden = false;
      profileScanImageBtn.disabled = scanBusy || busy.pair;
      profileScanImageLabelEl.textContent = scanImageBusy ? COPY_SCAN_IMAGE_BUSY : COPY_SCAN_IMAGE;
      drawerChangeEndpointBtn.hidden = true;
      drawerChangeEndpointBtn.setAttribute('aria-expanded', 'false');
      drawerPairBtn.textContent = COPY_MANUAL_ENTRY;
      drawerPairBtn.classList.remove('fdl-btn-surface');
      drawerPairBtn.classList.add('fdl-btn-ghost');
      drawerPairBtn.disabled = scanBusy;
      drawerForgetBtn.hidden = true;
    }

    // Inline Endpoint Switcher (with quick LAN/WAN/previous chips)
    endpointEditorFormEl.hidden = !(canChangeEndpoint && endpointEditorOpen);
    endpointEditFpBadgeEl.textContent = profile.fingerprint
      ? `原证书 ${formatShortFingerprint(profile.fingerprint)}`
      : '继续核对原证书';
    endpointEditInput.disabled = busy.endpoint;
    endpointEditSaveBtn.disabled = busy.endpoint;
    endpointEditSaveBtn.textContent = busy.endpoint ? '正在保存…' : '保存新地址';
    endpointEditCancelBtn.disabled = busy.endpoint;

    const showLanChip = Boolean(profile.lan) && profile.lan !== profile.endpoint;
    const showWanChip = Boolean(profile.wan) && profile.wan !== profile.endpoint;
    const showRevert =
      Boolean(previousEndpoint) &&
      previousEndpoint !== profile.endpoint &&
      previousEndpoint !== profile.lan &&
      previousEndpoint !== profile.wan;

    endpointLanQuickBtn.hidden = !showLanChip;
    endpointLanQuickBtn.disabled = busy.endpoint;
    if (showLanChip) endpointLanQuickBtn.textContent = `使用局域网：${profile.lan}`;

    endpointWanQuickBtn.hidden = !showWanChip;
    endpointWanQuickBtn.disabled = busy.endpoint;
    if (showWanChip) endpointWanQuickBtn.textContent = `使用公网：${profile.wan}`;

    endpointRevertBtn.hidden = !showRevert;
    endpointRevertBtn.disabled = busy.endpoint;
    if (showRevert) endpointRevertBtn.textContent = `改回原地址：${previousEndpoint}`;

    endpointQuickChipsRowEl.hidden = !(canChangeEndpoint && endpointEditorOpen && (showLanChip || showWanChip || showRevert));

    if (errors.endpoint) {
      endpointEditErrorEl.textContent = errors.endpoint;
      endpointEditErrorEl.hidden = false;
    } else {
      endpointEditErrorEl.textContent = '';
      endpointEditErrorEl.hidden = true;
    }

    drawerConfirmStripEl.hidden = !paired || !drawerConfirmForget;
    drawerForgetConfirmBtn.disabled = busy.forget;
    drawerForgetConfirmBtn.textContent = busy.forget ? '正在解除…' : '确认解除';
    drawerForgetCancelBtn.disabled = busy.forget;

    if (errors.profile) {
      profileErrorEl.textContent = errors.profile;
      profileErrorEl.hidden = false;
    } else {
      profileErrorEl.textContent = '';
      profileErrorEl.hidden = true;
    }

    // 9. Pairing Modal Controls (Scan Hero + Collapsible Manual Fallback)
    pairingSwitchEndpointTipEl.hidden = !paired;
    modalScanCameraBtn.disabled = scanBusy || busy.pair || busy.forget;
    modalScanCameraLabelEl.textContent = scanCameraBusy ? COPY_SCAN_CAMERA_BUSY : COPY_SCAN_CAMERA;
    modalScanImageBtn.disabled = scanBusy || busy.pair || busy.forget;
    modalScanImageLabelEl.textContent = scanImageBusy ? COPY_SCAN_IMAGE_BUSY : COPY_SCAN_IMAGE;

    if (errors.scan) {
      modalScanErrorEl.textContent = errors.scan;
      modalScanErrorEl.hidden = false;
    } else if (!scanSupported && pairingDialog.open) {
      modalScanErrorEl.textContent = '当前环境未启用扫码接口，请使用下方手动输入完成配对。';
      modalScanErrorEl.hidden = false;
    } else {
      modalScanErrorEl.textContent = '';
      modalScanErrorEl.hidden = true;
    }

    manualToggleBtn.setAttribute('aria-expanded', manualSectionOpen ? 'true' : 'false');
    manualToggleLabelEl.textContent = manualSectionOpen
      ? `收起${COPY_MANUAL_ENTRY}`
      : `${COPY_MANUAL_ENTRY}（备选）`;
    manualSectionEl.hidden = !manualSectionOpen;

    dialogForgetBtn.hidden = !paired || dialogConfirmForget;
    dialogForgetBtn.disabled = busy.pair || busy.forget || scanBusy;
    dialogConfirmStripEl.hidden = !paired || !dialogConfirmForget;
    dialogForgetConfirmBtn.disabled = busy.forget;
    dialogForgetConfirmBtn.textContent = busy.forget ? '正在解除…' : '确认解除';
    dialogForgetCancelBtn.disabled = busy.forget;

    pairingSubmitBtn.hidden = !manualSectionOpen;
    pairingSubmitBtn.disabled = busy.pair || busy.forget || scanBusy;
    pairingSubmitBtn.textContent = busy.pair ? '正在核验配对…' : '核对指纹并配对';
    pairingCancelBtn.disabled = busy.pair || scanBusy;
    pairingCancelBtn.textContent = manualSectionOpen ? '取消' : '关闭';

    if (errors.pairing) {
      pairingErrorEl.textContent = errors.pairing;
      pairingErrorEl.hidden = false;
    } else {
      pairingErrorEl.textContent = '';
      pairingErrorEl.hidden = true;
    }
  }

  // -------------------------------------------------------------------------
  // Async API Interactions (with full error & secret isolation)
  // -------------------------------------------------------------------------

  async function refreshProfile(prefillIfOpen) {
    if (typeof safeApi.getProfile !== 'function') {
      hasProfileLoaded = true;
      render();
      return;
    }
    const seq = ++profileSeq;
    try {
      const next = await safeApi.getProfile();
      if (destroyed || seq !== profileSeq) return;
      profile = normalizeProfileData(next, {
        endpoint: '',
        fingerprint: '',
        paired: false,
        name: '',
        lan: '',
        wan: '',
        autoConnect: true,
        hasDiscoveryAvailable: false,
        hasDiscoveryAllowed: false,
        discoveryAvailable: false,
        discoveryAllowed: true,
      });
      hasProfileLoaded = true;
      errors.profile = '';
      if (prefillIfOpen && pairingDialog.open) {
        if (!pairingFormDirty.endpoint && !endpointInput.value.trim() && profile.endpoint) {
          endpointInput.value = profile.endpoint;
        }
        if (!pairingFormDirty.fingerprint && !fpInput.value.trim() && profile.fingerprint) {
          fpInput.value = profile.fingerprint;
          updateFingerprintPreview();
        }
      }
      render();
    } catch (error) {
      if (destroyed || seq !== profileSeq) return;
      hasProfileLoaded = true;
      errors.profile = formatError(error, '读取配对信息失败');
      render();
    }
  }

  async function runScanPair(mode) {
    const scanMode = mode === 'image' ? 'image' : 'camera';
    if (busy.scan || busy.pair || busy.forget) return;

    if (!canScanPair()) {
      const fallbackMsg = '当前版本未提供扫码接口，请使用手动输入完成配对。';
      errors.scan = fallbackMsg;
      manualSectionOpen = true;
      if (!pairingDialog.open) {
        openPairing({mode: 'manual', message: fallbackMsg});
      } else {
        render();
      }
      announce(fallbackMsg);
      return;
    }

    errors.scan = '';
    errors.pairing = '';
    busy.scan = true;
    busy.scanMode = scanMode;
    render();

    let scanResult = null;
    let scanError = '';
    try {
      scanResult = await safeApi.scanPair(scanMode);
    } catch (error) {
      const fallback =
        scanMode === 'image'
          ? '未能从所选图片完成配对，请确认二维码清晰且未过期后重试。'
          : '扫码配对未成功，请确认电脑端二维码未过期且网络可达后重试。';
      scanError = formatError(error, fallback);
    } finally {
      if (!destroyed) {
        busy.scan = false;
        busy.scanMode = '';
      }
    }

    if (destroyed) return;

    // User cancelled (null / undefined): silently return without displaying an error
    if (!scanError && (scanResult === null || scanResult === undefined)) {
      errors.scan = '';
      render();
      return;
    }

    if (scanError) {
      errors.scan = scanError;
      showErrorToast(scanError);
      announce(scanError);
      render();
      return;
    }

    if (typeof scanResult === 'object') {
      const prevFp = profile.fingerprint;
      profile = normalizeProfileData(scanResult, profile);
      hasProfileLoaded = true;
      if (prevFp && profile.fingerprint && prevFp !== profile.fingerprint) {
        previousEndpoint = '';
      }
      if (profile.paired) {
        hasLivePairedSignal = true;
        state = {...state, paired: true};
        errors.scan = '';
        errors.pairing = '';
        errors.connect = '';
        wipePairingSecrets();
        endpointInput.value = '';
        fpInput.value = '';
        updateFingerprintPreview();
        if (pairingDialog.open) {
          closePairing('scanned');
        }
        if (drawerOpen) {
          closePanel({restore: false});
        }
        const pairedLabel = profile.name ? `“${profile.name}”` : '电脑';
        const okMsg =
          state.status === 'connected'
            ? `已配对并连接到${pairedLabel}`
            : `已配对${pairedLabel}，正在自动建立直连…`;
        announce(okMsg);
      }
      render();
      refreshProfile(false);
    } else {
      render();
    }
  }

  let actionSerial=0;
  async function runConnectionAction(action) {
    if (busy.connect && !(action==='disconnect' && busy.connect==='connect')) return;
    const serial=++actionSerial;
    errors.connect = '';
    busy.connect = action;
    render();
    try {
      if (action === 'disconnect') {
        if (typeof safeApi.disconnect !== 'function') {
          throw new Error('当前环境未提供断开接口');
        }
        manualDisconnected = true;
        await safeApi.disconnect();
        announce('已断开连接，需手动重新连接');
      } else {
        if (typeof safeApi.connect !== 'function') {
          throw new Error('当前环境未提供连接接口');
        }
        manualDisconnected = false;
        await safeApi.connect();
        if(serial===actionSerial && state.status==='connecting') announce('已发起直连请求');
      }
    } catch (error) {
      if(serial!==actionSerial) return;
      const msg = formatError(error, action === 'disconnect' ? '断开连接失败' : '连接电脑失败');
      errors.connect = msg;
      showErrorToast(msg);
      announce(msg);
    } finally {
      if (!destroyed && serial===actionSerial) {
        busy.connect = false;
        render();
      }
    }
  }

  async function runSetDiscoveryAllowed(nextAllowed) {
    if (busy.discovery || busy.forget || busy.scan) return;
    if (!isEffectivePaired()) return;
    if (typeof safeApi.setDiscoveryAllowed !== 'function') {
      errors.discovery = '当前版本未提供外网直连偏好接口';
      render();
      return;
    }

    const target = Boolean(nextAllowed);
    errors.discovery = '';
    busy.discovery = true;
    render();

    try {
      const updated = await safeApi.setDiscoveryAllowed(target);
      if (destroyed) return;
      if (updated && typeof updated === 'object') {
        profile = normalizeProfileData(updated, profile);
        const nextState = {...state};
        if ('discoveryAvailable' in updated) {
          hasDiscoveryAvailableInfo = true;
          nextState.discoveryAvailable = updated.discoveryAvailable === true;
        }
        if ('discoveryAllowed' in updated) {
          hasDiscoveryAllowedInfo = true;
          nextState.discoveryAllowed = updated.discoveryAllowed === true;
        }
        state = nextState;
      }
      const confirmed = getEffectiveDiscovery();
      const okMsg = confirmed.allowed
        ? confirmed.available
          ? '已开启本手机外网直连协助（仅改本手机本地偏好）'
          : '已预先开启本手机偏好（待电脑开启并直连同步后生效）'
        : '已关闭本手机外网直连协助（仅本手机本地偏好生效）';
      announce(okMsg);
    } catch (error) {
      if (destroyed) return;
      const msg = formatError(
        error,
        target ? '开启本手机外网直连协助失败，请重试' : '关闭本手机外网直连协助失败，请重试'
      );
      errors.discovery = msg;
      showErrorToast(msg);
      announce(msg);
    } finally {
      if (!destroyed) {
        busy.discovery = false;
        render();
      }
    }
  }

  async function runSetMic(enable, {silent = false} = {}) {
    const target = Boolean(enable);
    if (busy.mic) return;
    if (target && state.status !== 'connected') {
      errors.mic = '请先连接电脑后再开启麦克风';
      render();
      return;
    }
    errors.mic = '';
    busy.mic = true;
    render();
    try {
      if (typeof safeApi.setMic !== 'function') {
        throw new Error('当前环境未提供麦克风控制接口');
      }
      await safeApi.setMic(target);
      if (!silent) {
        announce(target ? '已请求开启麦克风采集' : '已关闭麦克风采集');
      }
    } catch (error) {
      const msg = formatError(error, target ? '开启麦克风失败，请检查系统麦克风权限' : '关闭麦克风失败');
      if (!silent) {
        errors.mic = msg;
        showErrorToast(msg);
        announce(msg);
      }
    } finally {
      if (!destroyed) {
        busy.mic = false;
        render();
      }
    }
  }

  async function runSetBitrate(kbps) {
    if (busy.bitrate) return;
    if (!isValidBitrateKbps(kbps)) {
      errors.bitrate = `请输入 0（自动）或 ${MIN_BITRATE_KBPS} 至 ${MAX_BITRATE_KBPS} 之间的整数 kbps`;
      render();
      return;
    }
    errors.bitrate = '';
    busy.bitrate = true;
    render();
    try {
      if (typeof safeApi.setBitrate !== 'function') {
        throw new Error('当前环境未提供码率控制接口');
      }
      await safeApi.setBitrate(kbps);
      syncCustomBitrateInputs(kbps, true);
      const label = kbps === 0 ? '自动码率' : `${kbps} kbps`;
      announce(`已切换目标码率为 ${label}`);
    } catch (error) {
      const msg = formatError(error, '调整目标码率失败');
      errors.bitrate = msg;
      showErrorToast(msg);
      announce(msg);
    } finally {
      if (!destroyed) {
        busy.bitrate = false;
        render();
      }
    }
  }

  function submitCustomBitrateFromInput(inputEl) {
    const raw = String(inputEl.value || '').trim();
    if (!raw || !/^\d+$/.test(raw)) {
      errors.bitrate = `请输入 0（自动）或 ${MIN_BITRATE_KBPS} 至 ${MAX_BITRATE_KBPS} 之间的整数 kbps`;
      render();
      inputEl.focus();
      return;
    }
    const parsed = Number(raw);
    if (!isValidBitrateKbps(parsed)) {
      errors.bitrate = `码率须为 0（自动）或 ${MIN_BITRATE_KBPS} 至 ${MAX_BITRATE_KBPS} 之间的整数 kbps`;
      render();
      inputEl.focus();
      return;
    }
    runSetBitrate(parsed);
  }

  async function runForget(source) {
    if (busy.forget) return;
    errors.profile = '';
    errors.pairing = '';
    errors.scan = '';
    busy.forget = true;
    render();
    try {
      if (typeof safeApi.forget !== 'function') {
        throw new Error('当前环境未提供解除配对接口');
      }
      await safeApi.forget();
      profile = {
        endpoint: '',
        fingerprint: '',
        paired: false,
        name: '',
        lan: '',
        wan: '',
        autoConnect: true,
        hasDiscoveryAvailable: false,
        hasDiscoveryAllowed: false,
        discoveryAvailable: false,
        discoveryAllowed: true,
      };
      hasDiscoveryAvailableInfo = false;
      hasDiscoveryAllowedInfo = false;
      manualDisconnected = false;
      errors.discovery = '';
      previousEndpoint = '';
      endpointEditorOpen = false;
      errors.endpoint = '';
      drawerConfirmForget = false;
      dialogConfirmForget = false;
      wipePairingSecrets();
      endpointInput.value = '';
      fpInput.value = '';
      endpointEditInput.value = '';
      pairingFormDirty = {endpoint: false, fingerprint: false};
      updateFingerprintPreview();
      announce('已解除当前电脑配对');
      await refreshProfile(false);
    } catch (error) {
      const msg = formatError(error, '解除配对失败');
      if (source === 'dialog') {
        errors.pairing = msg;
      } else {
        errors.profile = msg;
      }
      showErrorToast(msg);
      announce(msg);
    } finally {
      if (!destroyed) {
        busy.forget = false;
        render();
      }
    }
  }

  async function runSetEndpoint(rawEndpoint) {
    if (busy.endpoint) return;
    if (!isEffectivePaired() || state.status === 'connected' || state.status === 'connecting') {
      errors.endpoint = '仅可在已配对且断开连接时更换地址';
      render();
      return;
    }

    errors.endpoint = '';
    const epCheck = validateHttpsEndpoint(rawEndpoint);
    if (!epCheck.ok) {
      errors.endpoint = epCheck.message;
      render();
      endpointEditInput.focus();
      return;
    }

    const oldEndpoint = profile.endpoint;
    busy.endpoint = true;
    render();
    try {
      if (typeof safeApi.setEndpoint !== 'function') {
        throw new Error('当前环境未提供更换地址接口');
      }
      const updated = await safeApi.setEndpoint(epCheck.value);
      if (destroyed) return;
      const merged = normalizeProfileData(updated, {
        ...profile,
        endpoint: epCheck.value,
        paired: true,
      });
      if (!merged.endpoint) {
        merged.endpoint = epCheck.value;
      }

      if (oldEndpoint && oldEndpoint !== merged.endpoint) {
        previousEndpoint = oldEndpoint;
      }
      profile = merged;
      endpointEditorOpen = false;
      errors.endpoint = '';
      announce('连接地址已更新，后续将继续核对原电脑同一证书');
    } catch (error) {
      if (destroyed) return;
      const msg = formatError(error, '更换连接地址失败，请核对新的 HTTPS 地址后重试');
      errors.endpoint = msg;
      showErrorToast(msg);
      announce(msg);
    } finally {
      if (!destroyed) {
        busy.endpoint = false;
        render();
        if (!endpointEditorOpen && drawerOpen) {
          restoreFocus(drawerChangeEndpointBtn, drawerCloseBtn);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Drawer & Pairing Dialog Open / Close Lifecycle
  // -------------------------------------------------------------------------

  function openImagePanel() {
    if (destroyed || drawerOpen) return;
    drawerEl.classList.add('fdl-image-only');
    openPanel();
    drawerBodyEl.scrollTop = 0;
    imagePanel.card.querySelector('#fd-photo').focus({preventScroll:true});
  }

  function openPanel() {
    if (destroyed || drawerOpen) return;
    syncAvailableViewport();
    if (bitratePopOpen) closeBitratePopover({restore: false});
    if (imeOpen) closeImeBar({restore: false});
    drawerReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : entryBtn;
    drawerOpen = true;
    toastEl.hidden = true;
    drawerConfirmForget = false;
    clearTimeout(exitTimeout);
    drawerLayerEl.removeAttribute('inert');
    drawerLayerEl.classList.remove('fd-exit');
    drawerLayerEl.hidden = false;
    expand(drawerEl.classList.contains('fdl-image-only')?'share':'connect');
    drawerBodyEl.scrollTop=0;
    entryBtn.setAttribute('aria-expanded', 'true');
    render();
    refreshProfile(false);
    drawerCloseBtn.focus();
  }

  function closePanel({restore = true} = {}) {
    if (!drawerOpen) return;
    drawerOpen = false;
    drawerConfirmForget = false;
    endpointEditorOpen = false;
    errors.endpoint = '';
    const hide = () => {
      if (drawerOpen) return;
      drawerLayerEl.hidden=true;
      drawerEl.classList.remove('fdl-image-only');
      drawerBodyEl.scrollTop=0;
    };
    drawerLayerEl.setAttribute('inert','');
    if (restore && !quietMotion.matches && !document.hidden) {
      drawerLayerEl.classList.add('fd-exit');
      exitTimeout=window.setTimeout(hide,145);
    } else hide();
    entryBtn.setAttribute('aria-expanded', 'false');
    render();
    if (restore) {
      const target = drawerReturnFocus;
      drawerReturnFocus = null;
      restoreFocus(target, entryBtn);
    } else {
      drawerReturnFocus = null;
    }
  }

  function openPairing(detail) {
    if (destroyed) return;
    const triggerEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (drawerOpen) {
      closePanel({restore: false});
      pairingReturnFocus = entryBtn;
    } else if (!pairingDialog.open) {
      pairingReturnFocus = triggerEl || entryBtn;
    }

    errors.pairing = '';
    errors.scan = '';
    dialogConfirmForget = false;
    pairingFormDirty = {endpoint: false, fingerprint: false};
    wipePairingSecrets();

    // Open manual section only if explicitly requested or scanPair is unavailable
    manualSectionOpen = Boolean(detail && detail.mode === 'manual') || !canScanPair();

    const noteText =
      detail && typeof detail.message === 'string'
        ? sanitizeUiMessage(detail.message, '')
        : '';
    if (noteText) {
      pairingEventNoteEl.textContent = noteText;
      pairingEventNoteEl.hidden = false;
    } else {
      pairingEventNoteEl.textContent = '';
      pairingEventNoteEl.hidden = true;
    }

    endpointInput.value = profile.endpoint || '';
    fpInput.value = profile.fingerprint || '';
    updateFingerprintPreview();
    render();

    if (!pairingDialog.open) {
      pairingDialog.showModal();
    }

    refreshProfile(true);

    if (manualSectionOpen) {
      if (!endpointInput.value.trim()) {
        endpointInput.focus();
      } else if (!fpInput.value.trim()) {
        fpInput.focus();
      } else {
        codeInput.focus();
      }
    } else {
      modalScanCameraBtn.focus();
    }
  }

  function closePairing(reason) {
    wipePairingSecrets();
    dialogConfirmForget = false;
    errors.pairing = '';
    errors.scan = '';
    if (pairingDialog.open) {
      pairingDialog.close(reason || 'close');
    }
  }

  // -------------------------------------------------------------------------
  // Subscribe Handler (Live State Updates)
  // -------------------------------------------------------------------------

  // Telemetry never changes the control tree or capture state. UI-only samples
  // share one frame, and hidden counters are filled on the next open.
  const samples=new Set(['videoFps','videoBps','upBps','downBps','upBytes','downBytes','rttMs',
    'hasTrafficSample','hasVideoSample','jitterMs','encoderKbps','micLevel']);
  let lastSignal=null,sampleFrame=0;
  function onLiveState(raw) {
    if (destroyed || !raw || typeof raw !== 'object') return;

    const prevStatus = state.status;
    const prevMic = state.mic || state.voiceLead !== 'off';
    const prevMicMessage = state.micMessage;
    const prevPaired = isEffectivePaired();

    const next = {...state};

    if ('booting' in raw) {
      next.booting = Boolean(raw.booting);
    }
    if (typeof raw.status === 'string' && VALID_STATUSES.has(raw.status)) {
      next.status = raw.status;
    }
    if ('message' in raw) {
      next.message = typeof raw.message === 'string' ? sanitizeUiMessage(raw.message, '') : '';
    }
    if ('mic' in raw) {
      next.mic = Boolean(raw.mic);
    }
    if ('standby' in raw) next.standby = !!raw.standby;
    if ('standbySupported' in raw) next.standbySupported = raw.standbySupported;
    if (Number.isInteger(raw.standbyMinutes)) next.standbyMinutes = raw.standbyMinutes;
    if ('voiceLead' in raw) next.voiceLead = raw.voiceLead;
    if ('micSilenced' in raw) next.micSilenced = !!raw.micSilenced;
    if ('upBps' in raw) {
      next.upBps = safeNullableNumber(raw.upBps);
    }
    if ('downBps' in raw) {
      next.downBps = safeNullableNumber(raw.downBps);
    }
    if ('upBytes' in raw) {
      next.upBytes = safeNullableNumber(raw.upBytes);
    }
    if ('downBytes' in raw) {
      next.downBytes = safeNullableNumber(raw.downBytes);
    }
    if ('videoBps' in raw) {
      next.videoBps = safeNullableNumber(raw.videoBps);
    }
    if ('hasTrafficSample' in raw) {
      next.hasTrafficSample = Boolean(raw.hasTrafficSample);
    } else if ('upBps' in raw || 'downBps' in raw) {
      next.hasTrafficSample =
        next.status === 'connected' &&
        ((next.upBps !== null && next.upBps > 0) || (next.downBps !== null && next.downBps > 0) ||
          (next.upBytes !== null && next.upBytes > 0) || (next.downBytes !== null && next.downBytes > 0));
    }
    if ('hasVideoSample' in raw) {
      next.hasVideoSample = Boolean(raw.hasVideoSample);
    } else if ('videoBps' in raw) {
      next.hasVideoSample = next.videoBps !== null;
    }
    if ('bitrateKbps' in raw) {
      const k = Math.round(safeNumber(raw.bitrateKbps));
      if (isValidBitrateKbps(k)) next.bitrateKbps = k;
    }
    if ('acceptedBitrateKbps' in raw) {
      const ak = safeNullableNumber(raw.acceptedBitrateKbps);
      next.acceptedBitrateKbps = ak !== null && isValidBitrateKbps(Math.round(ak)) ? Math.round(ak) : null;
    }
    if ('encoderKbps' in raw) {
      const ek = safeNullableNumber(raw.encoderKbps);
      next.encoderKbps = ek !== null ? Math.round(ek) : null;
    }
    if ('videoFps' in raw) {
      const vf = safeNullableNumber(raw.videoFps);
      next.videoFps = vf !== null ? Math.round(vf) : null;
    }
    if ('rttMs' in raw) {
      const rt = safeNullableNumber(raw.rttMs);
      next.rttMs = rt !== null ? Math.round(rt) : null;
    }
    if ('jitterMs' in raw) {
      const jm = safeNullableNumber(raw.jitterMs);
      next.jitterMs = jm !== null ? Math.round(jm) : null;
    }
    if ('videoCodec' in raw) {
      next.videoCodec = typeof raw.videoCodec === 'string' ? raw.videoCodec : '';
    }
    if ('videoEncoder' in raw) {
      next.videoEncoder = typeof raw.videoEncoder === 'string' ? raw.videoEncoder : '';
    }
    if ('transportMode' in raw) {
      next.transportMode = typeof raw.transportMode === 'string' ? raw.transportMode : '';
    }
    if ('captureKind' in raw) {
      next.captureKind = typeof raw.captureKind === 'string' ? raw.captureKind : '';
    }
    if ('bitratePending' in raw) {
      next.bitratePending = Boolean(raw.bitratePending);
    }
    if (typeof raw.route === 'string' && VALID_ROUTES.has(raw.route)) {
      next.route = raw.route;
    }
    if (typeof raw.paired === 'boolean') {
      hasLivePairedSignal = true;
      next.paired = raw.paired;
    }
    if ('micMessage' in raw) {
      next.micMessage = typeof raw.micMessage === 'string' ? sanitizeUiMessage(raw.micMessage, '') : '';
    }
    if ('bitrateMessage' in raw) {
      next.bitrateMessage = typeof raw.bitrateMessage === 'string' ? sanitizeUiMessage(raw.bitrateMessage, '') : '';
    }
    if ('discoveryAvailable' in raw) {
      hasDiscoveryAvailableInfo = true;
      next.discoveryAvailable = raw.discoveryAvailable === true;
    }
    if ('waking' in raw) next.waking = raw.waking === true;
    if ('hostAnswered' in raw) next.hostAnswered = raw.hostAnswered === true;
    if ('occupied' in raw) next.occupied = raw.occupied === true;
    if ('discoveryAllowed' in raw) {
      hasDiscoveryAllowedInfo = true;
      next.discoveryAllowed = raw.discoveryAllowed === true;
    }

    const sampleOnly=lastSignal && Object.keys(raw).every(k=>samples.has(k)||raw[k]===lastSignal[k])
      && Object.keys(lastSignal).every(k=>k in raw);
    lastSignal=raw;
    state = next;
    if(sampleOnly) {
      if (!sampleFrame) sampleFrame=requestAnimationFrame(()=>{
        sampleFrame=0;
        if (destroyed) return;
        renderSamples();
      });
      return;
    }
    if(sampleFrame){cancelAnimationFrame(sampleFrame);sampleFrame=0;}

    // Clear stale action error when state recovers cleanly
    if (state.status === 'connected' || state.status === 'connecting') {
      errors.connect = '';
      manualDisconnected = false;
    } else if (state.status === 'disconnected' && prevStatus !== 'disconnected') {
      refreshProfile(false);
    }
    const capturing = state.mic || state.voiceLead !== 'off';
    if (state.status === 'connected' || !capturing) {
      disconnectMicStopSent = false;
    }

    // Enforce stop-capture on disconnect if mic stayed true when session dropped
    if (state.status !== 'connected' && capturing && !disconnectMicStopSent) {
      disconnectMicStopSent = true;
      runSetMic(false, {silent: true});
    }

    // The pill carries capture state. Keep screen-reader announcements.
    if (!prevMic && capturing) {
      announce(state.micMessage || '手机麦克风已开启');
    } else if (prevMic && !capturing) {
      announce(
        prevStatus === 'connected' && state.status !== 'connected'
          ? '连接已断开，麦克风已自动停止采集'
          : '麦克风已停止采集'
      );
    } else if (capturing && state.micMessage && state.micMessage !== prevMicMessage) {
      announce(`麦克风状态提示：${state.micMessage}`);
    }

    if (prevPaired !== isEffectivePaired()) {
      refreshProfile(pairingDialog.open);
    }

    render();
  }

  // -------------------------------------------------------------------------
  // Event Wiring
  // -------------------------------------------------------------------------

  entryBtn.addEventListener('click', () => {
    if (drawerOpen) {
      closePanel();
    } else {
      openPanel();
    }
  });

  addWheelBtn.addEventListener('click', () => {
    closePanel({restore:false});
    window.dispatchEvent(new CustomEvent('folddesk:open-add-action',{detail:{addWheel:true}}));
  });
  actionsOpenLayoutBtn.addEventListener('click', () => {
    const bothPlaced = layoutPresence.hasTouchpad && layoutPresence.hasKeyboard;
    closePanel({restore: false});
    window.dispatchEvent(new CustomEvent('folddesk:open-add-action', {
      detail: {openDialog: !bothPlaced},
    }));
  });

  hudStripBtn.addEventListener('click', () => {
    if (bitratePopOpen) {
      closeBitratePopover({restore: false});
    } else {
      openBitratePopover();
    }
  });

  popBitrateCloseBtn.addEventListener('click', () => closeBitratePopover({restore: true}));
  bitrateScrimEl.addEventListener('click', () => closeBitratePopover({restore: true}));
  popOpenDrawerBtn.addEventListener('click', () => {
    closeBitratePopover({restore: false});
    openPanel();
  });

  wakeBtn.addEventListener('click', event => {
    if (!event.isTrusted || wakeBtn.disabled || wakeBtn.hidden || state.waking) return;
    errors.connect = '';
    manualDisconnected = false;
    void safeApi.wakeAndConnect().catch(() => showErrorToast('未能发起唤醒，请检查手机网络'));
  });
  stageNetBtn.addEventListener('click', () => openPanel());

  for (const [kbps, btn] of popBitrateBtns.entries()) {
    btn.addEventListener('click', () => {
      runSetBitrate(kbps);
    });
  }

  popCustomSliderEl.addEventListener('input', () => {
    updateBitrateSliderVisual(popCustomSliderEl);
    popCustomInputEl.value = popCustomSliderEl.value;
    if (errors.bitrate) {
      errors.bitrate = '';
      render();
    }
  });

  popCustomInputEl.addEventListener('input', () => {
    const n = Number(popCustomInputEl.value);
    if (Number.isFinite(n) && n >= MIN_BITRATE_KBPS && n <= MAX_BITRATE_KBPS) {
      popCustomSliderEl.value = String(Math.round(n));
      updateBitrateSliderVisual(popCustomSliderEl);
    }
    if (errors.bitrate) {
      errors.bitrate = '';
      render();
    }
  });

  popCustomFormEl.addEventListener('submit', event => {
    event.preventDefault();
    submitCustomBitrateFromInput(popCustomInputEl);
  });

  drawerCustomInputEl.addEventListener('input', () => {
    if (errors.bitrate) {
      errors.bitrate = '';
      render();
    }
  });

  drawerCustomFormEl.addEventListener('submit', event => {
    event.preventDefault();
    submitCustomBitrateFromInput(drawerCustomInputEl);
  });

  // Quick Chinese Keyboard & Combo Bar events
  for (const [modId, btn] of imeModBtns.entries()) {
    btn.addEventListener('click', () => {
      if (latchedModifiers.has(modId)) latchedModifiers.delete(modId);
      else latchedModifiers.add(modId);
      renderImeMeta();
      try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
    });
  }

  imeCombosBtn.addEventListener('click', () => {
    imeCombosOpen = !imeCombosOpen;
    renderImeMeta();
    window.requestAnimationFrame(syncAvailableViewport);
    if (!imePcMode) {
      try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
    }
  });

  function setImePcMode(next) {
    window.clearTimeout(imeHideTimer);
    imePcMode = Boolean(next);
    directIme.reset();
    editorMode();
    imeError = '';
    if (imePcMode) {
      imeComposing = false;
      imeTextareaEl.value = '';
      imeTextareaEl.blur();
      if (typeof safeApi.requestKeyboard === 'function') {
        Promise.resolve(safeApi.requestKeyboard(false)).catch(() => {});
      }
    } else if (imeOpen) {
      try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
      if (typeof safeApi.requestKeyboard === 'function') {
        Promise.resolve(safeApi.requestKeyboard(true)).catch(() => {});
      }
    }
    renderImeMeta();
    window.requestAnimationFrame(syncAvailableViewport);
  }

  imePcModeBtn.addEventListener('click', () => setImePcMode(!imePcMode));

  imeTextareaEl.addEventListener('focus', () => {
    if (imePcMode && imeOpen) setImePcMode(false);
    if (imeOpen && imeInstantMode && !imeComposing && !imeValue()) resetImeValue();
  });

  imeEnglishBtn.addEventListener('mousedown',e=>e.preventDefault());
  imeEnglishBtn.addEventListener('click',()=>{
    if(!imeOpen || imePcMode || !imeInstantMode)return;
    const on=!englishDirect;
    if(!on && directIme.pending)finishEcho();
    languageOverride=on;
    editorMode(!imeComposing);
    if(on && imeComposing && imeValue())pushLetters(imeValue());
    renderImeMeta();
    imeTextareaEl.focus({preventScroll:true});
  });

  imeModeBtn.addEventListener('click', () => {
    if (imePcMode) setImePcMode(false);
    if (imeComposing) return;
    if(directIme.pending)finishEcho();
    const visible=imeValue();
    imeInstantMode = !imeInstantMode;
    editorMode(!imeComposing);
    imeTextareaEl.value=visible;
    if (!visible) resetImeValue();
    imeError = '';
    renderImeMeta();
    if (imeInstantMode && !imeComposing && imeValue()) {
      scheduleImeFlush();
    }
    try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
  });

  imeTextareaEl.addEventListener('compositionstart', () => {
    if (!imeOpen || imePcMode) return;
    if (!imeComposing) { directIme.reset(); syncEnglish(); }
    imeComposing = true;
    imeError = '';
    renderImeMeta();
  });

  imeTextareaEl.addEventListener('compositionupdate', () => {
    if (!imeOpen || imePcMode) return;
    imeComposing = true;
  });

  imeTextareaEl.addEventListener('compositionend', event => {
    imeComposing = false;
    if (!imeOpen || imePcMode) {
      if (imeInstantMode) imeTextareaEl.value = '';
      return;
    }
    if (finishEcho(event)) return;
    autoResizeImeTextarea();
    if (imeInstantMode && !imeValue()) resetImeValue();
    if (imeInstantMode && imeValue()) {
      // Finish before a subsequent compositionstart.
      flushImeTextarea({event});
      return;
    }
    renderImeMeta();
  });

  imeTextareaEl.addEventListener('beforeinput', event => {
    if (event.inputType==='deleteContentBackward')directIme.noteDelete();
    if (!imeOpen || imePcMode || imeComposing || event.isComposing || !imeInstantMode) return;
    if (event.inputType === 'deleteContentBackward' && !imeValue()) remoteBackspace(event);
  });

  imeTextareaEl.addEventListener('input', event => {
    if (!imeOpen || imePcMode) {
      if (imeInstantMode) imeTextareaEl.value = '';
      return;
    }
    const inputType = typeof event.inputType === 'string' ? event.inputType : '';
    if (imeInstantMode && !imeComposing && !event.isComposing && inputType==='deleteContentBackward' && !imeTextareaEl.value) {
      remoteBackspace(event);
      return;
    }
    const composingEvent =
      event.isComposing === true ||
      inputType === 'insertCompositionText' ||
      inputType === 'deleteCompositionText';
    if (composingEvent) {
      if(!imeComposing)syncEnglish();
      imeComposing = true;
    } else if (event.isComposing === false && inputType) {
      // Native InputEvent explicitly reports composition ended (guards against OEM IMEs skipping compositionend).
      imeComposing = false;
    }
    if (imeComposing) {
      // If user explicitly latched Ctrl/Alt/Win/Shift and tapped a single ASCII hotkey letter,
      // fire the chord immediately even when an Android English IME wraps it in composing text.
      const composingVal = imeInstantMode ? committedText(imeValue(),event) : imeValue();
      if(englishDirect && !latchedModifiers.size) pushLetters(composingVal);
      if (
        imeInstantMode &&
        latchedModifiers.size > 0 &&
        composingVal.length === 1 &&
        ASCII_CHAR_TO_KEY_ID[composingVal]
      ) {
        flushImeTextarea({allowComposing: true});
        return;
      }
      autoResizeImeTextarea();
      renderImeMeta();
      return;
    }
    if (finishEcho(event)) return;
    imeError = '';
    autoResizeImeTextarea();
    if (imeInstantMode) {
      flushImeTextarea({event});
    } else {
      renderImeMeta();
    }
  });

  imeTextareaEl.addEventListener('keydown', event => {
    if (!imeOpen || imePcMode) return;
    if (imeComposing || event.isComposing) {
      if(event.key==='Backspace' || event.keyCode===8)directIme.noteDelete();
      return;
    }
    if ((event.key === 'Backspace' || event.keyCode === 8) && !imeValue()) {
      remoteBackspace(event);
      return;
    }
    if (event.keyCode === 229) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeImeBar({restore: true});
      return;
    }
    if (event.key === 'Enter' && imeInstantMode && !event.shiftKey) {
      event.preventDefault();
      if (imeValue()) flushImeTextarea();
      submitControlText('\n');
      return;
    }
    if (event.key === 'Enter' && !imeInstantMode && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      flushImeTextarea();
    }
  });

  imeNewlineBtn.addEventListener('click', () => {
    if (imeComposing) return;
    if (imeInstantMode) {
      submitControlText('\n');
    } else {
      const start = imeTextareaEl.selectionStart ?? imeTextareaEl.value.length;
      const end = imeTextareaEl.selectionEnd ?? imeTextareaEl.value.length;
      imeTextareaEl.value = imeTextareaEl.value.slice(0, start) + '\n' + imeTextareaEl.value.slice(end);
      imeTextareaEl.selectionStart = imeTextareaEl.selectionEnd = start + 1;
      autoResizeImeTextarea();
      renderImeMeta();
    }
    try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
  });

  imeSendBtn.addEventListener('click', () => {
    flushImeTextarea({allowComposing: true});
    try { imeTextareaEl.focus({preventScroll: true}); } catch { imeTextareaEl.focus(); }
  });

  imeCloseBtn.addEventListener('mousedown', event => {
    event.preventDefault();
  });
  imeCloseBtn.addEventListener('click', () => closeImeBar({restore: true}));

  micPillBtn.addEventListener('click', () => {
    runSetMic(false);
  });

  // Stage quick scan entry
  stageScanCameraBtn.addEventListener('click', () => runScanPair('camera'));
  stageScanImageBtn.addEventListener('click', () => runScanPair('image'));
  stageManualBtn.addEventListener('click', () => openPairing({mode: 'manual'}));

  // Drawer scan entry
  drawerScanCameraBtn.addEventListener('click', () => runScanPair('camera'));
  drawerScanImageBtn.addEventListener('click', () => runScanPair('image'));
  profileScanCameraBtn.addEventListener('click', () => runScanPair('camera'));
  profileScanImageBtn.addEventListener('click', () => runScanPair('image'));

  // Modal scan entry + manual toggle
  modalScanCameraBtn.addEventListener('click', () => runScanPair('camera'));
  modalScanImageBtn.addEventListener('click', () => runScanPair('image'));
  manualToggleBtn.addEventListener('click', () => {
    manualSectionOpen = !manualSectionOpen;
    render();
    if (manualSectionOpen) {
      if (!endpointInput.value.trim()) {
        endpointInput.focus();
      } else if (!fpInput.value.trim()) {
        fpInput.focus();
      } else {
        codeInput.focus();
      }
    }
  });

  drawerCloseBtn.addEventListener('click', () => closePanel({restore: true}));
  drawerScrimEl.addEventListener('click', () => closePanel({restore: true}));

  connPrimaryBtn.addEventListener('click', () => {
    const action = connPrimaryBtn.getAttribute('data-fdl-action') || 'connect';
    runConnectionAction(action);
  });

  discoverySwitchBtn.addEventListener('click', () => {
    const discovery = getEffectiveDiscovery();
    if (!isEffectivePaired() || !discovery.supported) return;
    runSetDiscoveryAllowed(!discovery.allowed);
  });

  openPairFromConnBtn.addEventListener('click', () => {
    openPairing(isEffectivePaired() ? undefined : {mode: 'manual'});
  });
  drawerPairBtn.addEventListener('click', () => {
    openPairing(isEffectivePaired() ? undefined : {mode: 'manual'});
  });

  micToggleBtn.addEventListener('click', () => {
    runSetMic(!state.mic && state.voiceLead === 'off');
  });

  for (const [kbps, btn] of bitrateBtns.entries()) {
    btn.addEventListener('click', () => {
      runSetBitrate(kbps);
    });
  }

  drawerChangeEndpointBtn.addEventListener('click', () => {
    if (!isEffectivePaired() || state.status === 'connected' || state.status === 'connecting') return;
    errors.endpoint = '';
    drawerConfirmForget = false;
    endpointEditorOpen = !endpointEditorOpen;
    if (endpointEditorOpen) {
      endpointEditInput.value = profile.endpoint || profile.lan || profile.wan || '';
    }
    render();
    if (endpointEditorOpen) {
      endpointEditInput.focus();
      endpointEditInput.select();
    }
  });

  endpointEditInput.addEventListener('input', () => {
    if (errors.endpoint) {
      errors.endpoint = '';
      render();
    }
  });

  endpointLanQuickBtn.addEventListener('click', () => {
    if (!profile.lan || busy.endpoint) return;
    endpointEditInput.value = profile.lan;
    errors.endpoint = '';
    render();
    endpointEditInput.focus();
  });

  endpointWanQuickBtn.addEventListener('click', () => {
    if (!profile.wan || busy.endpoint) return;
    endpointEditInput.value = profile.wan;
    errors.endpoint = '';
    render();
    endpointEditInput.focus();
  });

  endpointRevertBtn.addEventListener('click', () => {
    if (!previousEndpoint || busy.endpoint) return;
    endpointEditInput.value = previousEndpoint;
    errors.endpoint = '';
    render();
    endpointEditInput.focus();
  });

  endpointEditCancelBtn.addEventListener('click', () => {
    endpointEditorOpen = false;
    errors.endpoint = '';
    render();
    restoreFocus(drawerChangeEndpointBtn, drawerCloseBtn);
  });

  endpointEditorFormEl.addEventListener('submit', event => {
    event.preventDefault();
    runSetEndpoint(endpointEditInput.value);
  });

  drawerForgetBtn.addEventListener('click', () => {
    errors.profile = '';
    endpointEditorOpen = false;
    errors.endpoint = '';
    drawerConfirmForget = !drawerConfirmForget;
    render();
    if (drawerConfirmForget) drawerForgetCancelBtn.focus();
  });

  drawerForgetCancelBtn.addEventListener('click', () => {
    drawerConfirmForget = false;
    render();
    drawerForgetBtn.focus();
  });

  drawerForgetConfirmBtn.addEventListener('click', () => {
    runForget('drawer');
  });

  // Pairing dialog interactions
  endpointInput.addEventListener('input', () => {
    pairingFormDirty.endpoint = true;
    if (errors.pairing) {
      errors.pairing = '';
      render();
    }
  });

  fpInput.addEventListener('input', () => {
    pairingFormDirty.fingerprint = true;
    updateFingerprintPreview();
    if (errors.pairing) {
      errors.pairing = '';
      render();
    }
  });

  fpInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      codeInput.focus();
    }
  });

  codeInput.addEventListener('input', () => {
    if (errors.pairing) {
      errors.pairing = '';
      render();
    }
  });

  codeToggleBtn.addEventListener('click', () => {
    const showing = codeInput.type === 'text';
    codeInput.type = showing ? 'password' : 'text';
    codeToggleBtn.textContent = showing ? '显示' : '隐藏';
    codeToggleBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    codeToggleBtn.setAttribute('aria-label', showing ? '显示一次性配对码' : '隐藏一次性配对码');
  });

  dialogForgetBtn.addEventListener('click', () => {
    errors.pairing = '';
    dialogConfirmForget = true;
    render();
    dialogForgetCancelBtn.focus();
  });

  dialogForgetCancelBtn.addEventListener('click', () => {
    dialogConfirmForget = false;
    render();
    dialogForgetBtn.focus();
  });

  dialogForgetConfirmBtn.addEventListener('click', () => {
    runForget('dialog');
  });

  pairingCancelBtn.addEventListener('click', () => closePairing('cancel'));
  pairingCloseXBtn.addEventListener('click', () => closePairing('cancel'));
  pairingBackdropFallbackEl.addEventListener('click', () => closePairing('cancel'));

  pairingDialog.addEventListener('cancel', () => {
    wipePairingSecrets();
  });

  pairingDialog.addEventListener('close', () => {
    wipePairingSecrets();
    dialogConfirmForget = false;
    errors.pairing = '';
    errors.scan = '';
    if (isFallbackDialog) pairingBackdropFallbackEl.hidden = true;
    const target = pairingReturnFocus;
    pairingReturnFocus = null;
    render();
    restoreFocus(target, entryBtn);
  });

  pairingFormEl.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy.pair || busy.forget || busy.scan) return;
    if (!manualSectionOpen) return;

    errors.pairing = '';
    const epCheck = validateHttpsEndpoint(endpointInput.value);
    if (!epCheck.ok) {
      errors.pairing = epCheck.message;
      render();
      endpointInput.focus();
      return;
    }

    const fpCheck = inspectFingerprint(fpInput.value);
    if (fpCheck.empty) {
      errors.pairing = '请输入电脑端显示的 64 位 SHA-256 证书指纹，并与电脑屏幕确认一致';
      render();
      fpInput.focus();
      return;
    }
    if (fpCheck.invalidChars) {
      errors.pairing = '证书指纹仅支持 0–9 与 A–F 十六进制字符（可含冒号或空格分隔）';
      render();
      fpInput.focus();
      return;
    }
    if (!fpCheck.valid) {
      errors.pairing = `证书 SHA-256 指纹需为 64 位十六进制字符（当前为 ${fpCheck.length} 位）`;
      render();
      fpInput.focus();
      return;
    }

    const code = codeInput.value.trim();
    if (!code) {
      errors.pairing = '请输入电脑端生成的一次性配对码';
      render();
      codeInput.focus();
      return;
    }

    const payload = {
      endpoint: epCheck.value,
      fingerprint: fpCheck.hex,
      code,
    };

    busy.pair = true;
    render();
    let pairedOk = false;
    let pairResult = null;
    try {
      if (typeof safeApi.pair !== 'function') {
        throw new Error('当前环境未提供配对接口');
      }
      pairResult = await safeApi.pair(payload);
      pairedOk = true;
    } catch (error) {
      errors.pairing = formatError(error, '配对失败，请核对地址、指纹与一次性配对码后重试');
      announce(errors.pairing);
    } finally {
      payload.code = '';
      if (!destroyed) {
        busy.pair = false;
      }
    }

    if (destroyed) return;

    if (pairedOk) {
      wipePairingSecrets();
      if (profile.fingerprint && profile.fingerprint !== fpCheck.hex) {
        previousEndpoint = '';
      }
      profile = normalizeProfileData(pairResult, {
        ...profile,
        endpoint: epCheck.value,
        fingerprint: fpCheck.hex,
        paired: true,
      });
      closePairing('paired');
      announce('电脑配对成功');
      refreshProfile(false);
    } else {
      render();
    }
  });

  // Global Keyboard Navigation & Focus Trapping for Drawer / Fallback Dialog
  function handleKeydown(event) {
    if (destroyed) return;

    if (pairingDialog.open) {
      if (isFallbackDialog && event.key === 'Escape') {
        event.preventDefault();
        closePairing('cancel');
        return;
      }
      if (isFallbackDialog && event.key === 'Tab') {
        const focusables = getFocusableElements(pairingDialog);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }

    if (bitratePopOpen) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeBitratePopover({restore: true});
        return;
      }
      if (event.key === 'Tab') {
        const focusables = getFocusableElements(bitratePopoverEl);
        if (focusables.length > 0) {
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          if (event.shiftKey && (document.activeElement === first || !bitratePopoverEl.contains(document.activeElement))) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && (document.activeElement === last || !bitratePopoverEl.contains(document.activeElement))) {
            event.preventDefault();
            first.focus();
          }
        }
      }
      return;
    }

    if (imeOpen && event.key === 'Escape') {
      event.preventDefault();
      closeImeBar({restore: true});
      return;
    }

    if (!drawerOpen) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      if (endpointEditorOpen) {
        endpointEditorOpen = false;
        errors.endpoint = '';
        render();
        restoreFocus(drawerChangeEndpointBtn, drawerCloseBtn);
        return;
      }
      closePanel({restore: true});
      return;
    }

    if (event.key === 'Tab') {
      const focusables = getFocusableElements(drawerEl);
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && (document.activeElement === first || !drawerEl.contains(document.activeElement))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (document.activeElement === last || !drawerEl.contains(document.activeElement))) {
          event.preventDefault();
          first.focus();
        }
      }
    }
  }

  function handlePairingEvent(event) {
    if (destroyed) return;
    openPairing(event && event.detail ? event.detail : null);
  }

  function handlePageHide() {
    wipePairingSecrets();
    if (state.mic && !safeApi.getState?.().autoMic && typeof safeApi.setMic === 'function') {
      try {
        Promise.resolve(safeApi.setMic(false)).catch(() => {});
      } catch {
        /* Best-effort stop on pagehide. */
      }
    }
  }

  function handleEditModeEvent(event) {
    if (destroyed) return;
    if (event?.detail?.editing) {
      if (imeOpen) closeImeBar({restore: false});
      if (bitratePopOpen) closeBitratePopover({restore: false});
    }
  }

  function handleLayoutChangeEvent(event) {
    if (destroyed) return;
    syncLayoutPresenceFromStore(event?.detail);
    render();
  }

  function handleSensitivityChangeEvent(event) {
    if (destroyed) return;
    syncSensitivityDrawerUI(event?.detail?.sensitivity);
  }

  actionsSensSliderEl.addEventListener('input', () => {
    const sens = saveJoystickSensitivity(Number(actionsSensSliderEl.value) / 100);
    syncSensitivityDrawerUI(sens);
  });

  actionsSensResetBtn.addEventListener('click', () => {
    const sens = saveJoystickSensitivity(DEFAULT_JOYSTICK_SENSITIVITY);
    syncSensitivityDrawerUI(sens);
    announce(`鼠标灵敏度已恢复默认（${sens.toFixed(2)}×）`);
  });

  window.addEventListener('keydown', handleKeydown);
  window.addEventListener('folddesk:pairing', handlePairingEvent);
  window.addEventListener('folddesk:edit-mode', handleEditModeEvent);
  window.addEventListener('folddesk:layout-change', handleLayoutChangeEvent);
  window.addEventListener('folddesk:sensitivity-change', handleSensitivityChangeEvent);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('resize', syncAvailableViewport);
  window.addEventListener('folddesk:orientation', onDeskOrientation);
  window.addEventListener('folddesk:system-ime', onSystemIme);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', syncAvailableViewport);
    window.visualViewport.addEventListener('scroll', syncAvailableViewport);
  }
  syncAvailableViewport();
  syncLayoutPresenceFromStore();

  // Initial subscribe & profile fetch (NEVER requests camera permission on startup)
  if (typeof safeApi.subscribe === 'function') {
    const subResult = safeApi.subscribe(onLiveState);
    if (typeof subResult === 'function') {
      unsubscribe = subResult;
    }
  }

  render();
  refreshProfile(false);

  // -------------------------------------------------------------------------
  // Public Handle
  // -------------------------------------------------------------------------

  const instance = {
    openPanel,
    toggleRecording() {
      if (destroyed || state.status !== 'connected') return false;
      return desktopTools.toggleRecording();
    },
    openPhoneImage() {
      if (destroyed || state.status !== 'connected') return false;
      openImagePanel();
      return true;
    },
    closePanel: () => closePanel({restore: false}),
    openBitratePopover,
    closeBitratePopover: () => closeBitratePopover({restore: false}),
    openImeBar,
    closeImeBar: () => closeImeBar({restore: false}),
    toggleImeBar,
    isImeOpen: () => imeOpen,
    dismissTransient() {
      if (bitratePopOpen) {
        closeBitratePopover({restore: true});
        return true;
      }
      if (imeOpen) {
        closeImeBar({restore: true});
        return true;
      }
      return false;
    },
    openPairing,
    closePairing: () => closePairing('close'),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      window.clearTimeout(toastTimer);
      noticeObserver.disconnect();
      imeObserver?.disconnect();
      appEl?.style.removeProperty('--fd-ime-inset');
      clearInterval(remainingTimer);
      cancelAnimationFrame(sampleFrame);
      clearTimeout(exitTimeout);
      showMicTime(false);
      noticeCard.destroy();
      desktopTools.destroy();
      imagePanel.destroy();
      wipePairingSecrets();
      window.removeEventListener('keydown', handleKeydown);
      window.removeEventListener('folddesk:pairing', handlePairingEvent);
      window.removeEventListener('folddesk:edit-mode', handleEditModeEvent);
      window.removeEventListener('folddesk:layout-change', handleLayoutChangeEvent);
      window.removeEventListener('folddesk:sensitivity-change', handleSensitivityChangeEvent);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('resize', syncAvailableViewport);
      window.clearTimeout(imeHideTimer);
      window.removeEventListener('folddesk:orientation', onDeskOrientation);
      window.removeEventListener('folddesk:system-ime', onSystemIme);
      if (window.visualViewport) {
        window.visualViewport.removeEventListener('resize', syncAvailableViewport);
        window.visualViewport.removeEventListener('scroll', syncAvailableViewport);
      }
      if (typeof unsubscribe === 'function') {
        try {
          unsubscribe();
        } catch {
          /* Ignore teardown errors from host subscriber. */
        }
        unsubscribe = null;
      }
      if (pairingDialog.open) {
        try {
          pairingDialog.close('destroy');
        } catch {
          pairingDialog.removeAttribute('open');
        }
      }
      if (appEl) {
        appEl.removeAttribute('data-fdl-unpaired');
        appEl.removeAttribute('data-fdl-booting');
        appEl.removeAttribute('data-fdl-hud-active');
        appEl.removeAttribute('data-fdl-ime-open');
        appEl.style.removeProperty('height');
      }
      if (stageEl) {
        stageEl.style.removeProperty('--fdl-hud-clearance');
      }
      for (const node of mountedNodes) {
        if (node && node.parentNode) {
          node.parentNode.removeChild(node);
        }
      }
      mountedNodes.length = 0;
      if (activeInstance === instance) {
        activeInstance = null;
      }
    },
  };

  activeInstance = instance;
  return instance;
}
